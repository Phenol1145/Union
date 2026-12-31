import * as vscode from 'vscode'
import {
  getActiveDynamicGatewayProcessCount,
  shutdownDynamicGateway,
} from './host/dynamicGateway.js'
import { SingleHostKernel } from './host/kernel.js'
import type { SingleHostPublicApi, VscodeHostAdapter } from './host/types.js'

export { getActiveDynamicGatewayProcessCount }
export const DEFAULT_DEACTIVATE_TIMEOUT_MS = 3_500
const MIN_DEACTIVATE_TIMEOUT_MS = 50
const MAX_DEACTIVATE_TIMEOUT_MS = 10_000

let activeKernel: SingleHostKernel | undefined
let activeTeardown: Promise<void> | undefined

function safeDispose(disposable: { dispose(): unknown } | undefined): void {
  if (!disposable) return
  try {
    disposable.dispose()
  } catch {
    // Never allow a single VS Code listener disposal error to abort teardown.
  }
}

function clampDeactivateTimeout(timeoutMs?: number): number {
  const raw = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)
    ? timeoutMs
    : DEFAULT_DEACTIVATE_TIMEOUT_MS
  return Math.min(MAX_DEACTIVATE_TIMEOUT_MS, Math.max(MIN_DEACTIVATE_TIMEOUT_MS, Math.trunc(raw)))
}

function flushDirtyDocumentDrafts(kernel: SingleHostKernel): number {
  let flushed = 0
  try {
    const { bus, drafts } = kernel.getPublicApi().frontendServices
    for (const doc of bus.listDocuments()) {
      if (!doc.dirty) continue
      try {
        const scope = {
          workspaceId: doc.workspaceId,
          docKey: doc.docKey,
          moduleId: doc.ownerModuleId || 'union.host',
          kind: 'document' as const,
        }
        const existing = drafts.readDraft<{ readonly content?: string }>(scope)
        if (
          !existing ||
          existing.payload?.content !== doc.content ||
          existing.baseDocVersion !== doc.version
        ) {
          drafts.saveDraft(
            scope,
            { content: doc.content, uri: doc.uri },
            { baseDocVersion: doc.version, baseRevision: doc.revision },
          )
          flushed += 1
        }
      } catch {
        // Best-effort draft preservation per document; never block host exit.
      }
    }
  } catch {
    // Kernel or frontendServices may already be partially torn down.
  }
  return flushed
}

async function withBoundedTimeout(work: Promise<void>, timeoutMs: number): Promise<void> {
  const settledWork = work.catch(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      settledWork,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function teardownKernel(kernel: SingleHostKernel, timeoutMs: number): Promise<void> {
  flushDirtyDocumentDrafts(kernel)
  const gatewayGraceMs = Math.min(500, timeoutMs)
  const work = Promise.allSettled([
    shutdownDynamicGateway({ timeoutMs: gatewayGraceMs }),
    kernel.dispose(),
  ]).then(() => undefined)
  await withBoundedTimeout(work, timeoutMs)
}

// Register the scheme at startup without importing the map editor or contacting a server.
const registerFileSystemProxy: NonNullable<VscodeHostAdapter['registerFileSystemProxy']> = (scheme, activate) => {
  const change = new vscode.EventEmitter<vscode.FileChangeEvent[]>()
  let target: vscode.FileSystemProvider | undefined
  let relay: vscode.Disposable | undefined
  let closed = false
  async function ready() {
    if (!target && !closed) await activate()
    if (!target || closed) throw vscode.FileSystemError.Unavailable()
    return target
  }
  const registration = vscode.workspace.registerFileSystemProvider(scheme, {
    onDidChangeFile: change.event,
    watch(uri, options) {
      let cancelled = false
      let watch: vscode.Disposable | undefined
      void ready().then(provider => {
        if (!cancelled && !closed) watch = provider.watch(uri, options)
      }).catch(() => { /* stat/read report a disabled or unavailable module */ })
      return { dispose() { cancelled = true; watch?.dispose() } }
    },
    async stat(uri) { return (await ready()).stat(uri) },
    async readDirectory(uri) { return (await ready()).readDirectory(uri) },
    async readFile(uri) { return (await ready()).readFile(uri) },
    async writeFile(uri, data, options) { return (await ready()).writeFile(uri, data, options) },
    async createDirectory(uri) { return (await ready()).createDirectory(uri) },
    async delete(uri, options) { return (await ready()).delete(uri, options) },
    async rename(from, to, options) { return (await ready()).rename(from, to, options) },
  }, { isCaseSensitive: true })
  return {
    bind(provider) {
      relay?.dispose()
      target = provider
      relay = provider.onDidChangeFile(events => change.fire(events))
      return { dispose() {
        if (target !== provider) return
        target = undefined
        relay?.dispose()
      } }
    },
    dispose() {
      closed = true
      target = undefined
      relay?.dispose()
      registration.dispose()
      change.dispose()
    },
  }
}

function createRealVscodeAdapter(context: vscode.ExtensionContext): VscodeHostAdapter {
  const pkgJson = (context.extension.packageJSON ?? {}) as { readonly version?: string }
  return {
    registerFileSystemProxy: typeof vscode.workspace.registerFileSystemProvider === 'function' ? registerFileSystemProxy : undefined,
    extensionId: context.extension.id || 'union.union',
    version: String(pkgJson.version ?? '2.1.0'),
    extensionPath: context.extensionPath,
    globalStoragePath: context.globalStorageUri?.fsPath,
    workspaceState: context.workspaceState,
    globalState: context.globalState,
    get workspaceFolders() {
      return vscode.workspace.workspaceFolders ?? []
    },
    get textDocuments() {
      return vscode.workspace.textDocuments
    },
    get activeTextEditor() {
      return vscode.window.activeTextEditor
    },
    get extensionsAll() {
      return vscode.extensions.all
    },
    registerCommand(commandId, handler) {
      return vscode.commands.registerCommand(commandId, handler)
    },
    executeCommand<T = unknown>(commandId: string, ...args: unknown[]) {
      return Promise.resolve(vscode.commands.executeCommand<T>(commandId, ...args))
    },
    registerWebviewViewProvider(viewId, provider) {
      return vscode.window.registerWebviewViewProvider(
        viewId,
        provider as unknown as vscode.WebviewViewProvider,
      )
    },
    registerTreeDataProvider(viewId, provider) {
      return vscode.window.registerTreeDataProvider(
        viewId,
        provider as unknown as vscode.TreeDataProvider<unknown>,
      )
    },
    createTreeView(viewId, options) {
      const { drop } = options
      const mime = 'application/vnd.code.tree.' + viewId.toLowerCase()
      return vscode.window.createTreeView(viewId, {
        treeDataProvider: options.treeDataProvider as unknown as vscode.TreeDataProvider<unknown>,
        dragAndDropController: drop ? {
          dragMimeTypes: [mime],
          dropMimeTypes: [mime],
          handleDrag(source, transfer, token) {
            const row = source[0] as { viewId?: string; id?: string; kind?: string; scope?: string } | undefined
            if (token.isCancellationRequested || source.length !== 1 || !row?.id || !row.scope) return
            // Original UniMap rows have no view yet. Only the map tree may offer to
            // organise those references, and never via a physical filesystem move.
            if (row.viewId ? row.kind !== 'file' && row.kind !== 'folder'
              : viewId !== 'unimap.maps' || (row.kind !== 'map' && row.kind !== 'folder')) return
            transfer.set(mime, new vscode.DataTransferItem(row))
          },
          async handleDrop(target, transfer, token) {
            const row = transfer.get(mime)?.value
            if (!token.isCancellationRequested && row && typeof row === 'object') await drop(row, target)
          },
        } : undefined,
      })
    },
    registerCustomEditorProvider(viewType, provider) {
      if (viewType === 'unimap.editor' || viewType === 'unimap.mermaidEditor') {
        return vscode.window.registerCustomEditorProvider(viewType, {
          resolveCustomTextEditor: (document, panel, token) =>
            provider.resolveCustomEditor(document, panel as unknown as Parameters<typeof provider.resolveCustomEditor>[1], token),
        } satisfies vscode.CustomTextEditorProvider, { webviewOptions: { retainContextWhenHidden: true } })
      }
      return vscode.window.registerCustomEditorProvider(
        viewType,
        provider as unknown as vscode.CustomReadonlyEditorProvider,
      )
    },
    createWebviewPanel(viewType, title, options) {
      return vscode.window.createWebviewPanel(
        viewType,
        title,
        vscode.ViewColumn.Active,
        options as vscode.WebviewOptions & vscode.WebviewPanelOptions,
      )
    },
    onDidOpenTextDocument(listener) {
      return vscode.workspace.onDidOpenTextDocument(listener)
    },
    onDidChangeDocument(listener) {
      const update = vscode.workspace.onDidChangeTextDocument?.(({ document }) => listener(document))
      const save = vscode.workspace.onDidSaveTextDocument?.(listener)
      return {
        dispose() {
          safeDispose(update)
          safeDispose(save)
        },
      }
    },
    onDidCloseDocument(listener) {
      return vscode.workspace.onDidCloseTextDocument?.(listener) ?? { dispose() {} }
    },
    onDidChangeActiveTextEditor(listener) {
      return vscode.window.onDidChangeActiveTextEditor(listener)
    },
    onDidChangeWorkspaceFolders(listener) {
      return vscode.workspace.onDidChangeWorkspaceFolders(listener)
    },
    async showInformationMessage(message, ...items) {
      return vscode.window.showInformationMessage(message, ...items)
    },
    async showWarningMessage(message, ...items) {
      return vscode.window.showWarningMessage(message, ...items)
    },
    async showErrorMessage(message, ...items) {
      return vscode.window.showErrorMessage(message, ...items)
    },
    getConfiguration(section) {
      return vscode.workspace.getConfiguration(section)
    },
    parseUri(raw) {
      return vscode.Uri.parse(raw)
    },
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<SingleHostPublicApi> {
  if (activeKernel || activeTeardown) {
    await deactivate()
  }

  const adapter = createRealVscodeAdapter(context)
  // The kernel derives the default from globalStoragePath and only opens an
  // existing registry. Passing it explicitly would create SQLite on activation.
  const kernel = new SingleHostKernel({ adapter })
  activeKernel = kernel

  try {
    await kernel.start()
  } catch (err) {
    if (activeKernel === kernel) {
      await deactivate()
    }
    throw err
  }

  context.subscriptions.push({
    dispose: () => {
      if (activeKernel === kernel) {
        void deactivate().catch(() => {})
      }
    },
  })

  return kernel.getPublicApi()
}

export async function deactivate(options?: { readonly timeoutMs?: number }): Promise<void> {
  if (activeTeardown) {
    return activeTeardown
  }

  const timeoutMs = clampDeactivateTimeout(options?.timeoutMs)
  if (!activeKernel) {
    await withBoundedTimeout(
      shutdownDynamicGateway({ timeoutMs: Math.min(500, timeoutMs) }),
      timeoutMs,
    )
    return
  }

  const kernel = activeKernel
  activeKernel = undefined
  const teardown = teardownKernel(kernel, timeoutMs).finally(() => {
    if (activeTeardown === teardown) {
      activeTeardown = undefined
    }
  })
  activeTeardown = teardown
  return teardown
}
