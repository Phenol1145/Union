import * as path from 'node:path'
import * as vscode from 'vscode'
import { SingleHostKernel } from './host/kernel.js'
import type { SingleHostPublicApi, VscodeHostAdapter } from './host/types.js'

let activeKernel: SingleHostKernel | undefined

function createRealVscodeAdapter(context: vscode.ExtensionContext): VscodeHostAdapter {
  const pkgJson = (context.extension.packageJSON ?? {}) as { readonly version?: string }
  return {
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
      return vscode.window.createTreeView(viewId, {
        treeDataProvider: options.treeDataProvider as unknown as vscode.TreeDataProvider<unknown>,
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
      return { dispose() { update?.dispose(); save?.dispose() } }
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
  const adapter = createRealVscodeAdapter(context)
  const envDynamicRoot = process.env.UNION_DYNAMIC_VIEWS_ROOT?.trim()
  const dynamicViewsRoot =
    envDynamicRoot ||
    (context.globalStorageUri?.fsPath
      ? path.join(context.globalStorageUri.fsPath, 'dynamic-views')
      : undefined)
  const kernel = new SingleHostKernel({ adapter, dynamicViewsRoot })
  activeKernel = kernel

  await kernel.start()
  context.subscriptions.push({
    dispose: () => {
      void kernel.dispose()
    },
  })

  return kernel.getPublicApi()
}

export async function deactivate(): Promise<void> {
  if (activeKernel) {
    const kernel = activeKernel
    activeKernel = undefined
    await kernel.dispose()
  }
}
