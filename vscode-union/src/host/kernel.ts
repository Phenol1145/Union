import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  FRONTEND_SDK_API_VERSION,
  SubpluginError,
  createFrontendHost,
  type ContributionKind,
  type FrontendHost,
  type SubpluginDescriptor,
  type SubpluginLoadStats,
  type SubpluginManifest,
  type SubpluginModule,
} from '@uni/subplugin-sdk'
import {
  createFrontendServices,
  type FrontendHostServicesBundle,
} from '../services/frontendServices.js'
import { sanitizeServiceMessage } from '../services/types.js'
import {
  buildBuiltinSubpluginManifest,
  createBuiltinModuleLoader,
} from './builtinRegistry.js'
import {
  IsolatedSubpluginStateRouter,
  WorkspaceModuleStateStore,
  detectCoexistingLegacyExtensions,
  normalizeModuleId,
} from './migrationHooks.js'
import { createSessionBridgeHostService } from './sessionHostService.js'
import {
  DynamicViewHostManager,
  type DynamicCatalogInput,
  type InstallDynamicViewOptions,
  type UpdateDynamicViewOptions,
  type MountDynamicViewOptions,
} from './dynamicViews.js'
import {
  SubpluginManagerService,
  type ManagerToggleOptions,
} from '../manager/managerService.js'
import { ManagerWebviewController } from '../manager/managerView.js'
import type {
  CoexistenceWarning,
  CommandDispatchResult,
  CommandOwnershipEntry,
  HostDiagnosticsSnapshot,
  LoadTraceEntry,
  ManifestModuleRegistryEntry,
  ManifestReport,
  SingleHostPublicApi,
  VscodeDisposable,
  VscodeHostAdapter,
  VscodeWebviewPanelLike,
  VscodeWebviewViewLike,
} from './types.js'

const RESERVED_VSCODE_BUILTIN_COMMANDS = new Set(['type'])

function isReservedVscodeBuiltinCommand(commandId: string): boolean {
  if (!commandId) return false
  return (
    RESERVED_VSCODE_BUILTIN_COMMANDS.has(commandId) ||
    commandId.startsWith('default:') ||
    commandId.startsWith('vscode.')
  )
}

const RESERVED_HOST_COMMAND_IDS: readonly string[] = [
  'union.host.getDiagnostics',
  'union.host.trigger',
  'union.host.setModuleEnabled',
  'union.host.deactivateModule',
  'union.host.inspectDisableImpact',
  'union.manager.open',
  'union.manager.getStatus',
  'union.manager.listModules',
  'union.manager.inspectDisable',
  'union.manager.inspectEnable',
  'union.manager.setModuleEnabled',
  'union.manager.retryModule',
  'union.dynamicViews.list',
  'union.dynamicViews.installOffline',
  'union.dynamicViews.mount',
  'union.dynamicViews.unmount',
  'union.dynamicViews.uninstall',
  'union.dynamicViews.recover',
]

type ResolvedCommandOwner = CommandOwnershipEntry & { readonly canonicalId: string }

interface CommandOwnershipManifestEntry extends CommandOwnershipEntry {
  readonly fallbackOwners?: readonly CommandOwnershipEntry[]
}

export interface CreateSingleHostKernelOptions {
  readonly adapter: VscodeHostAdapter
  readonly manifestReport?: ManifestReport
  readonly packageManifest?: Record<string, unknown>
  readonly builtinBaseDir?: string
  readonly customBuiltinLoader?: (shortId: string) => Promise<SubpluginModule>
  readonly draftStorageDir?: string
  readonly dynamicViewsRoot?: string
  readonly fetchFn?: typeof fetch
  readonly traceFilePath?: string
}

function escapeHtml(text: string): string {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function renderDisabledFallbackHtml(options: {
  readonly moduleId: string
  readonly title: string
  readonly targetId: string
  readonly uri?: string
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>${escapeHtml(options.title)}</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 16px;">
  <h3>Module "${escapeHtml(options.moduleId)}" is disabled in this workspace</h3>
  <p>Target: <code>${escapeHtml(options.targetId)}</code></p>
  ${options.uri ? `<p>Resource: <code>${escapeHtml(options.uri)}</code></p>` : ''}
  <p>VS Code static declarations remain registered while the module is disabled. Re-enable <strong>${escapeHtml(options.moduleId)}</strong> or open text files with the built-in default editor.</p>
</body>
</html>`
}

function renderErrorFallbackHtml(options: {
  readonly moduleId: string
  readonly targetId: string
  readonly message: string
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Module Error</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 16px;">
  <h3>Module "${escapeHtml(options.moduleId)}" failed to initialize</h3>
  <p>Target: <code>${escapeHtml(options.targetId)}</code></p>
  <pre>${escapeHtml(options.message)}</pre>
  <p>Other Union modules remain isolated and operational.</p>
</body>
</html>`
}

const NAVIGATION_TARGETS = new Set([
  'list.focusDown', 'list.focusUp', 'list.collapse', 'list.select',
  'unimap.navLeft', 'unimap.navRight', 'unimap.navUp', 'unimap.navDown',
  'unimap.addChildNode', 'unimap.addSiblingNode', 'unimap.editNode',
  'workbench.action.focusFirstEditorGroup', 'workbench.action.focusSecondEditorGroup',
  'workbench.action.focusSideBar', 'workbench.action.focusAuxiliaryBar',
  'workbench.action.terminal.focus', 'workbench.action.toggleSidebarVisibility',
  'workbench.action.togglePanel', 'workbench.action.toggleAuxiliaryBar', 'workbench.action.toggleZenMode',
])

export class SingleHostKernel {
  readonly #adapter: VscodeHostAdapter
  readonly #manifestReport: ManifestReport
  readonly #packageManifest: Record<string, unknown>
  readonly #builtinBaseDir: string
  readonly #customBuiltinLoader?: (shortId: string) => Promise<SubpluginModule>
  readonly #traceFilePath?: string
  readonly #dynamicViewsRoot?: string
  readonly #hasExplicitDynamicViewsRoot: boolean

  readonly #disposables: VscodeDisposable[] = []
  readonly #moduleEntries = new Map<string, ManifestModuleRegistryEntry>()
  readonly #registeredIds: string[] = []
  readonly #commandToOwner = new Map<string, ResolvedCommandOwner>()
  readonly #commandFallbacks = new Map<string, ResolvedCommandOwner[]>()
  readonly #reservedHostCommands = new Set<string>(RESERVED_HOST_COMMAND_IDS)
  #mapFs?: import('./types.js').VscodeFileSystemProxy
  #datasetDrop?: (source: unknown, target?: unknown) => Promise<unknown>
  #mapDrop?: (source: unknown, target?: unknown) => Promise<unknown>
  readonly #treeRefresh = new Map<string, () => void>()
  readonly #treeSelection = new Map<string, () => unknown>()
  readonly #viewToOwner = new Map<string, { readonly shortId: string; readonly canonicalId: string; readonly type: 'tree' | 'webview' }>()
  readonly #customEditorToOwner = new Map<string, { readonly shortId: string; readonly canonicalId: string }>()
  readonly #languageToOwner = new Map<string, { readonly shortId: string; readonly canonicalId: string }>()
  readonly #inflightActivations = new Map<string, Promise<void>>()
  readonly #loadedBuiltinFiles: string[] = []
  readonly #loadTrace: LoadTraceEntry[] = []

  #frontendServices!: FrontendHostServicesBundle
  #frontendHost!: FrontendHost
  #stateStore!: WorkspaceModuleStateStore
  #stateRouter!: IsolatedSubpluginStateRouter
  #sessionBridgeService!: ReturnType<typeof createSessionBridgeHostService>
  #managerService!: SubpluginManagerService
  #managerView!: ManagerWebviewController
  #dynamicViewManager?: DynamicViewHostManager
  #dynamicViewManagerPromise?: Promise<DynamicViewHostManager | undefined>
  #coexistenceWarnings: readonly CoexistenceWarning[] = []
  #startupMs = 0
  #traceSeq = 0
  #started = false
  #disposed = false

  constructor(options: CreateSingleHostKernelOptions) {
    this.#adapter = options.adapter
    this.#builtinBaseDir =
      options.builtinBaseDir ?? path.join(options.adapter.extensionPath, 'dist')
    this.#customBuiltinLoader = options.customBuiltinLoader
    this.#traceFilePath = options.traceFilePath ?? process.env.UNION_HOST_TRACE_FILE
    const envDynamicRoot = process.env.UNION_DYNAMIC_VIEWS_ROOT?.trim()
    this.#hasExplicitDynamicViewsRoot = Boolean(options.dynamicViewsRoot || envDynamicRoot)
    this.#dynamicViewsRoot =
      options.dynamicViewsRoot ??
      (envDynamicRoot ||
        (options.adapter.globalStoragePath
          ? path.join(options.adapter.globalStoragePath, 'dynamic-views')
          : undefined))

    if (options.manifestReport) {
      this.#manifestReport = options.manifestReport
    } else {
      const reportPath = path.join(options.adapter.extensionPath, 'dist', 'manifest-report.json')
      this.#manifestReport = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as ManifestReport
    }

    if (options.packageManifest) {
      this.#packageManifest = options.packageManifest
    } else {
      const pkgPath = path.join(options.adapter.extensionPath, 'package.json')
      this.#packageManifest = fs.existsSync(pkgPath)
        ? (JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>)
        : {}
    }

    const activeWorkspace = this.#resolveWorkspaceInput()
    const draftDir =
      options.draftStorageDir ??
      path.join(
        options.adapter.globalStoragePath ?? path.join(os.tmpdir(), `union-host-${process.pid}`),
        'drafts',
      )

    this.#frontendServices = createFrontendServices({
      initialWorkspace: activeWorkspace,
      draftStorageDir: draftDir,
    })

    this.#sessionBridgeService = createSessionBridgeHostService({
      fetchFn: options.fetchFn,
      resolveEndpoint: (shortId) => {
        const cfg = this.#adapter.getConfiguration?.(shortId)
        const own = cfg?.get<string>('serverUrl')
        if (own && own.trim() && own !== 'auto') return own.trim()
        const shared = this.#adapter.getConfiguration?.('unimap')?.get<string>('serverUrl')
        if (shared && shared.trim() && shared !== 'auto') return shared.trim()
        return 'auto'
      },
    })

    this.#stateStore = new WorkspaceModuleStateStore({
      workspaceState: this.#adapter.workspaceState,
      globalStoragePath: this.#adapter.globalStoragePath,
    })
    this.#stateRouter = new IsolatedSubpluginStateRouter({
      workspaceState: this.#adapter.workspaceState,
      globalState: this.#adapter.globalState,
    })

    const viewTypeByViewId = this.#extractViewTypesFromPackageManifest()
    for (const entry of this.#manifestReport.moduleRegistry) {
      this.#moduleEntries.set(entry.moduleId, entry)
      for (const cmd of entry.commands) {
        if (isReservedVscodeBuiltinCommand(cmd) || this.#reservedHostCommands.has(cmd)) continue
        this.#commandToOwner.set(cmd, {
          kind: 'declared',
          moduleId: entry.moduleId,
          canonicalId: entry.sdkManifestId || `union.${entry.moduleId}`,
          legacyExtensionId: entry.legacyExtensionId,
        })
      }
      for (const viewId of entry.views) {
        this.#viewToOwner.set(viewId, {
          shortId: entry.moduleId,
          canonicalId: entry.sdkManifestId || `union.${entry.moduleId}`,
          type: viewTypeByViewId.get(viewId) ?? 'tree',
        })
      }
      for (const viewType of entry.customEditors) {
        this.#customEditorToOwner.set(viewType, {
          shortId: entry.moduleId,
          canonicalId: entry.sdkManifestId || `union.${entry.moduleId}`,
        })
      }
      for (const langId of entry.languages) {
        this.#languageToOwner.set(langId, {
          shortId: entry.moduleId,
          canonicalId: entry.sdkManifestId || `union.${entry.moduleId}`,
        })
      }
    }

    // Include runtime aliases & undeclared commands (e.g., unidataset.*) and multi-owner fallbacks
    const addCommandFallback = (cmdId: string, owner: CommandOwnershipEntry) => {
      if (isReservedVscodeBuiltinCommand(cmdId) || this.#reservedHostCommands.has(cmdId)) return
      const resolved: ResolvedCommandOwner = {
        ...owner,
        canonicalId: `union.${owner.moduleId}`,
      }
      const list = this.#commandFallbacks.get(cmdId) ?? []
      if (!list.some((x) => x.moduleId === resolved.moduleId && x.targetCommand === resolved.targetCommand)) {
        list.push(resolved)
        this.#commandFallbacks.set(cmdId, list)
      }
    }

    for (const [cmdId, rawOwn] of Object.entries(this.#manifestReport.commandOwnership ?? {})) {
      if (isReservedVscodeBuiltinCommand(cmdId) || this.#reservedHostCommands.has(cmdId)) continue
      const own = rawOwn as CommandOwnershipManifestEntry
      const primary = this.#commandToOwner.get(cmdId)
      if (!primary) {
        this.#commandToOwner.set(cmdId, {
          ...own,
          canonicalId: `union.${own.moduleId}`,
        })
      } else if (own.moduleId !== primary.moduleId) {
        addCommandFallback(cmdId, own)
      }
      if (Array.isArray(own.fallbackOwners)) {
        for (const fb of own.fallbackOwners) {
          addCommandFallback(cmdId, fb)
        }
      }
    }

    const uiFacade = Object.freeze({
      getDatasetView: () => this.#adapter.workspaceState.get('union.unistorage.logicalView'),
      setDatasetView: (value?: { viewId: string; scope: string }) =>
        this.#adapter.workspaceState.update('union.unistorage.logicalView', value),
      bindDatasetDrop: (drop: (source: unknown, target?: unknown) => Promise<unknown>) => {
        this.#datasetDrop = drop
        return { dispose: () => { if (this.#datasetDrop === drop) this.#datasetDrop = undefined } }
      },
      getMapView: () => this.#adapter.workspaceState.get('union.unimap.logicalView'),
      setMapView: (value?: { viewId: string; scope: string }) =>
        this.#adapter.workspaceState.update('union.unimap.logicalView', value),
      bindMapDrop: (drop: (source: unknown, target?: unknown) => Promise<unknown>) => {
        this.#mapDrop = drop
        return { dispose: () => { if (this.#mapDrop === drop) this.#mapDrop = undefined } }
      },
      bindMapFileSystem: (provider: import('vscode').FileSystemProvider) => this.#mapFs?.bind(provider),
      refreshTreeView: (id: string) => this.#treeRefresh.get(id)?.(),
      selectedTreeItem: (id: string) => this.#treeSelection.get(id)?.(),
      extensionPath: this.#adapter.extensionPath,
      getModuleMetadata: (rawId: string) => {
        const { shortId } = normalizeModuleId(rawId)
        const registry = this.#moduleEntries.get(shortId)
        if (!registry) {
          throw new Error(`Unknown builtin module metadata: ${rawId}`)
        }
        const viewTypes: Record<string, 'tree' | 'webview'> = {}
        for (const vId of registry.views) {
          viewTypes[vId] = this.#viewToOwner.get(vId)?.type ?? 'tree'
        }
        return Object.freeze({ registry, viewTypes: Object.freeze(viewTypes) })
      },
      openSkeletonPanel: (opts: {
        readonly moduleId: string
        readonly viewType: string
        readonly title: string
        readonly html: string
      }): VscodeWebviewPanelLike => {
        const panel = this.#adapter.createWebviewPanel(opts.viewType, opts.title, {
          enableScripts: false,
          ...(['unistorage.dataset-editor', 'unidataset.dataset-editor', 'unistorage.dynamics', 'unidata.dynamics'].includes(opts.viewType)
            ? { retainContextWhenHidden: true } : {}),
        })
        panel.webview.options = { enableScripts: false }
        panel.webview.html = opts.html
        return panel
      },
      forwardNavigation: async (id: string) => {
        // Keep this adapter restricted to the existing navigation targets.
        if (!NAVIGATION_TARGETS.has(id)) throw new Error('Unsupported navigation target')
        return this.#adapter.executeCommand(id)
      },
      // Expose only a fixed, credential-free snippet, never arbitrary clipboard access.
      copyMcpStdioConfig: async () => {
        if (!this.#adapter.writeClipboardText) return false
        const entry = path.join(this.#adapter.extensionPath, 'modules', 'unimcp', 'bin', 'unimcp-mcp-server.js')
        const servers = { unimcp: { type: 'stdio', command: 'node', args: [entry] } }
        await this.#adapter.writeClipboardText(JSON.stringify({servers}, null, 2))
        return true
      },
      showNotification: async (message: string): Promise<void> => {
        await this.#adapter.showInformationMessage(message)
      },
      openWithDefaultEditor: async (uri: string): Promise<void> => {
        const parsed = this.#adapter.parseUri ? this.#adapter.parseUri(uri) : uri
        await this.#adapter.executeCommand('vscode.openWith', parsed, 'default')
      },
    })

    const baseHostServices = this.#frontendServices.toSubpluginHostServices()
    const combinedHostServices = Object.freeze({
      ...baseHostServices,
      'union.sessionBridge': this.#sessionBridgeService.registration,
      'union.vscodeUi': Object.freeze({
        requiredCapability: 'view.render' as const,
        allowedBoundaries: ['builtin'] as const,
        service: uiFacade,
      }),
    })

    this.#frontendHost = createFrontendHost({
      apiVersion: FRONTEND_SDK_API_VERSION,
      resourceBaseDir: this.#adapter.extensionPath,
      hostServices: combinedHostServices,
    })

    const frontendServices = this.#frontendServices
    this.#managerService = new SubpluginManagerService({
      extensionId: this.#adapter.extensionId,
      version: this.#adapter.version,
      get workspaceId() {
        return frontendServices.bus.activeWorkspace.workspaceId
      },
      get workspaceLabel() {
        return (
          frontendServices.bus.activeWorkspace.label ||
          frontendServices.bus.activeWorkspace.workspaceId
        )
      },
      manifestReport: this.#manifestReport,
      frontendHost: this.#frontendHost,
      frontendServices: this.#frontendServices,
      getModuleEntries: () => this.#moduleEntries,
      isModuleDisabled: (shortId) => this.#stateStore.isDisabled(shortId),
      getCoexistenceWarnings: () => this.#coexistenceWarnings,
      getTextDocuments: () => this.#adapter.textDocuments,
      performSetModuleEnabled: (modId, enabled, opts) =>
        this.setModuleEnabled(modId, enabled, opts),
      performRetryModule: (modId, trigger) => this.retryModule(modId, trigger),
      onModuleCleanedUp: (modId) => {
        this.#sessionBridgeService.disposeModule(modId)
      },
    })
    this.#managerView = new ManagerWebviewController({
      service: this.#managerService,
      onFallbackOpenRequested: async () => {
        const activeDoc = this.#adapter.activeTextEditor?.document
        if (activeDoc) {
          await this.#adapter.executeCommand('vscode.openWith', activeDoc.uri, 'default')
        }
      },
    })
  }

  #extractViewTypesFromPackageManifest(): Map<string, 'tree' | 'webview'> {
    const out = new Map<string, 'tree' | 'webview'>()
    const contributes = this.#packageManifest.contributes as
      | { views?: Record<string, Array<{ id?: string; type?: string }>> }
      | undefined
    const views = contributes?.views
    if (views && typeof views === 'object') {
      for (const arr of Object.values(views)) {
        if (!Array.isArray(arr)) continue
        for (const item of arr) {
          if (item?.id) {
            out.set(item.id, item.type === 'webview' ? 'webview' : 'tree')
          }
        }
      }
    }
    return out
  }

  #resolveWorkspaceInput(): {
    readonly workspaceId: string
    readonly workspaceRoot: string
    readonly label?: string
  } {
    const first = this.#adapter.workspaceFolders[0]
    if (!first) {
      return {
        workspaceId: 'empty-window',
        workspaceRoot: this.#adapter.extensionPath,
        label: 'Empty Window',
      }
    }
    return {
      workspaceId: first.uri.fsPath || first.name || 'workspace',
      workspaceRoot: first.uri.fsPath,
      label: first.name,
    }
  }

  #recordTrace(entry: Omit<LoadTraceEntry, 'seq' | 'timestamp'>): void {
    const full: LoadTraceEntry = Object.freeze({
      seq: ++this.#traceSeq,
      timestamp: new Date().toISOString(),
      ...entry,
    })
    this.#loadTrace.push(full)
    if (this.#traceFilePath) {
      try {
        fs.mkdirSync(path.dirname(this.#traceFilePath), { recursive: true })
        fs.appendFileSync(this.#traceFilePath, `${JSON.stringify(full)}\n`, 'utf8')
      } catch {
        // Trace logging must never break host execution.
      }
    }
  }

  #safeGetLoadStats(canonicalId: string): { loadCount: number; setupCount: number } {
    try {
      const s = this.#frontendHost.getLoadStats(canonicalId)
      return { loadCount: s.loadCount, setupCount: s.setupCount }
    } catch {
      return { loadCount: 0, setupCount: 0 }
    }
  }

  /**
   * Lightweight startup:
   * - Registers all 18 builtin module descriptors with lazy `load()` factories (0 loaded).
   * - Syncs per-workspace disabled context keys.
   * - Detects coexisting legacy extensions without modifying/uninstalling them.
   * - Installs lightweight command/view/customEditor/language proxies without loading any feature module.
   */
  async start(): Promise<void> {
    if (this.#started) return
    const startedAt = Date.now()
    this.#started = true

    for (const entry of this.#manifestReport.moduleRegistry) {
      const manifest = buildBuiltinSubpluginManifest(entry, {
        version: this.#adapter.version,
      })
      const load = createBuiltinModuleLoader({
        baseDir: this.#builtinBaseDir,
        shortId: entry.moduleId,
        customLoader: this.#customBuiltinLoader,
        onFileLoaded: (relPath) => {
          if (!this.#loadedBuiltinFiles.includes(relPath)) {
            this.#loadedBuiltinFiles.push(relPath)
          }
        },
      })
      this.#registerDescriptorInternal({ manifest, load })
    }

    await this.#stateStore.syncContextKeys(
      (cmd, ...args) => this.#adapter.executeCommand(cmd, ...args),
      this.#manifestReport.moduleRegistry.map((m) => m.moduleId),
    )

    this.#coexistenceWarnings = detectCoexistingLegacyExtensions(
      this.#adapter.extensionsAll,
      this.#manifestReport.moduleRegistry.map((m) => m.moduleId),
      this.#adapter.extensionId,
    )

    // Register lightweight command proxies (0 feature modules loaded, never hijacking VS Code built-ins like `type`)
    for (const cmdId of this.#commandToOwner.keys()) {
      if (isReservedVscodeBuiltinCommand(cmdId) || this.#reservedHostCommands.has(cmdId)) continue
      this.#disposables.push(
        this.#adapter.registerCommand(cmdId, (...args: unknown[]) =>
          this.dispatchCommand(cmdId, ...args),
        ),
      )
    }

    // Restored Vault documents can be requested before the first view or command.
    if (this.#viewToOwner.has('unimap.maps') && this.#adapter.registerFileSystemProxy) {
      try {
        this.#mapFs = this.#adapter.registerFileSystemProxy('unimap-vault',
          () => this.ensureModuleActivated('union.unimap', 'fileSystem:unimap-vault'))
        this.#disposables.push(this.#mapFs)
      } catch {
        // A coexisting legacy provider must not prevent other modules from starting.
        this.#mapFs = undefined
      }
    }

    // Register lightweight view proxies (0 feature modules loaded)
    for (const [viewId, meta] of this.#viewToOwner.entries()) {
      if (meta.type === 'webview') {
        this.#disposables.push(
          this.#adapter.registerWebviewViewProvider(viewId, {
            resolveWebviewView: (webviewView, context, token) =>
              this.#handleWebviewView(meta.canonicalId, viewId, webviewView, context, token),
          }),
        )
      } else {
        const listeners = new Set<(e?: unknown) => unknown>()
        const fireChange = (e?: unknown) => {
          for (const listener of listeners) {
            try {
              listener(e)
            } catch {
              // ignore listener errors
            }
          }
        }
        this.#treeRefresh.set(viewId, () => fireChange())
        this.#disposables.push({ dispose: () => {
          this.#treeRefresh.delete(viewId)
          this.#treeSelection.delete(viewId)
          listeners.clear()
        } })
        const treeProvider = {
          onDidChangeTreeData: (listener: (e?: unknown) => unknown): VscodeDisposable => {
            listeners.add(listener)
            return { dispose: () => listeners.delete(listener) }
          },
          getTreeItem: (element: unknown) => element,
          getChildren: async (element?: unknown) =>
            this.#handleTreeViewChildren(meta.canonicalId, viewId, element),
        }

        if (this.#adapter.createTreeView) {
          const tv = this.#adapter.createTreeView(viewId, {
            treeDataProvider: treeProvider,
            drop: viewId === 'unimap.maps'
              ? async (source, target) => this.#mapDrop?.(source, target)
              : viewId === 'unistorage.datasets'
                ? async (source, target) => this.#datasetDrop?.(source, target)
                : undefined,
          })
          this.#treeSelection.set(viewId, () => tv.selection?.[0])
          this.#disposables.push(tv)
          this.#disposables.push(
            tv.onDidChangeVisibility((e) => {
              if (e.visible && !this.#stateStore.isDisabled(meta.shortId) && !this.#frontendHost.isActive(meta.canonicalId)) {
                void this.ensureModuleActivated(meta.canonicalId, `view:${viewId}`)
                  .then(() => fireChange(undefined))
                  .catch(() => fireChange(undefined))
              }
            }),
          )
        } else {
          this.#disposables.push(
            this.#adapter.registerTreeDataProvider(viewId, treeProvider),
          )
        }
      }
    }

    // Register lightweight CustomEditor proxies (0 feature modules loaded)
    for (const [viewType, meta] of this.#customEditorToOwner.entries()) {
      this.#disposables.push(
        this.#adapter.registerCustomEditorProvider(viewType, {
          openCustomDocument: (uri) => ({
            uri,
            dispose: () => {},
          }),
          resolveCustomEditor: (document, webviewPanel, token) =>
            this.#handleCustomEditor(meta.canonicalId, viewType, document, webviewPanel, token),
        }),
      )
    }

    // Register lightweight document/language listeners (0 feature modules loaded on empty window)
    this.#disposables.push(
      this.#adapter.onDidOpenTextDocument((doc) => this.#handleTextDocumentOpened(doc)),
    )
    const bus = this.#frontendServices.bus
    if (this.#adapter.onDidChangeDocument) {
      this.#disposables.push(this.#adapter.onDidChangeDocument(doc => {
        const current = bus.getDocument({ uri: doc.uri.toString(), fsPath: doc.uri.fsPath, scheme: doc.uri.scheme })
        if (!current || !doc.getText) return
        const content = doc.getText()
        if (content !== current.content || current.dirty !== doc.isDirty) {
          bus.updateDocument(current.docKey, { content, dirty: doc.isDirty })
        }
      }))
    }
    if (this.#adapter.onDidCloseDocument) {
      this.#disposables.push(this.#adapter.onDidCloseDocument(doc => {
        const current = bus.getDocument({ uri: doc.uri.toString(), fsPath: doc.uri.fsPath, scheme: doc.uri.scheme })
        if (current) bus.closeDocument(current.docKey)
      }))
    }
    this.#disposables.push(
      this.#adapter.onDidChangeActiveTextEditor((editor) => {
        if (bus.activeDocument?.uri !== editor?.document.uri.toString()) bus.clearActiveDocument()
        if (editor?.document) return this.#handleTextDocumentOpened(editor.document)
      }),
    )
    this.#disposables.push(
      this.#adapter.onDidChangeWorkspaceFolders(() => {
        const prevWs = this.#frontendServices.bus.activeWorkspace
        const nextWs = this.#resolveWorkspaceInput()
        if (prevWs && prevWs.workspaceId !== nextWs.workspaceId) {
          this.#sessionBridgeService.invalidateWorkspace(prevWs.workspaceId)
        }
        this.#frontendServices.bus.switchWorkspace(nextWs)
      }),
    )

    // Register runtime-only host management/diagnostic commands (not declared in contributes.commands)
    const hostCommands: Array<[string, (...args: unknown[]) => unknown]> = [
      ['union.host.getDiagnostics', () => this.getDiagnostics()],
      ['union.host.trigger', (trigger: unknown) => this.trigger(String(trigger ?? ''))],
      [
        'union.host.setModuleEnabled',
        (moduleId: unknown, enabled: unknown, opts?: unknown) =>
          this.setModuleEnabled(
            String(moduleId ?? ''),
            Boolean(enabled),
            (opts as { cascade?: boolean } | undefined) ?? undefined,
          ),
      ],
      [
        'union.host.deactivateModule',
        (moduleId: unknown, opts?: unknown) =>
          this.deactivateModule(
            String(moduleId ?? ''),
            (opts as { cascade?: boolean } | undefined) ?? undefined,
          ),
      ],
      [
        'union.host.inspectDisableImpact',
        (moduleId: unknown) => {
          const { canonicalId } = normalizeModuleId(String(moduleId ?? ''))
          return this.#frontendServices.modules.inspectDisableImpact(canonicalId)
        },
      ],
      ['union.manager.open', (opts?: unknown) => this.openManager((opts as { initialSelectedId?: string } | undefined) ?? undefined)],
      ['union.manager.getStatus', () => this.#managerService.getSnapshot()],
      ['union.manager.listModules', () => this.#managerService.listModules()],
      [
        'union.manager.inspectDisable',
        (moduleId: unknown) => this.#managerService.inspectDisableImpact(String(moduleId ?? '')),
      ],
      [
        'union.manager.inspectEnable',
        (moduleId: unknown) => this.#managerService.inspectEnableImpact(String(moduleId ?? '')),
      ],
      [
        'union.manager.setModuleEnabled',
        (moduleId: unknown, enabled: unknown, opts?: unknown) =>
          this.#managerService.setModuleEnabled(
            String(moduleId ?? ''),
            Boolean(enabled),
            (opts as ManagerToggleOptions | undefined) ?? undefined,
          ),
      ],
      [
        'union.manager.retryModule',
        (moduleId: unknown, trigger?: unknown) =>
          this.#managerService.retryModule(
            String(moduleId ?? ''),
            typeof trigger === 'string' ? trigger : undefined,
          ),
      ],
      [
        'union.dynamicViews.list',
        async () => {
          const mgr = await this.getOrLoadExistingDynamicViewManager()
          await mgr?.refresh()
          return mgr ? mgr.listViews() : []
        },
      ],
      [
        'union.dynamicViews.installOffline',
        async (req?: unknown) => {
          const opts = (req && typeof req === 'object' ? req : {}) as {
            readonly catalog: DynamicCatalogInput
            readonly install: InstallDynamicViewOptions
          }
          const mgr = await this.ensureDynamicViewManager()
          if (!mgr) {
            throw new Error('DynamicViewHostManager unavailable (no dynamicViewsRoot configured)')
          }
          return mgr.installFromCatalog(opts.catalog, opts.install)
        },
      ],
      [
        'union.dynamicViews.updateOffline',
        async (request: unknown) => {
          const { catalog, update } = (request ?? {}) as { catalog?: DynamicCatalogInput; update?: UpdateDynamicViewOptions }
          if (catalog?.kind !== 'offline' || !update?.packageId) throw new Error('Expected an offline update bundle and packageId')
          const mgr = await this.getOrLoadExistingDynamicViewManager()
          if (!mgr) throw new Error('No installed dynamic views')
          return mgr.updateFromCatalog(catalog, update)
        },
      ],
      [
        'union.dynamicViews.rollback',
        async (packageId: unknown) => {
          const mgr = await this.getOrLoadExistingDynamicViewManager()
          if (!mgr) throw new Error('No installed dynamic views')
          return mgr.rollbackView(String(packageId ?? ''))
        },
      ],
      [
        'union.dynamicViews.mount',
        async (req?: unknown) => {
          const opts = (req && typeof req === 'object' ? req : {}) as MountDynamicViewOptions & {
            readonly packageId: string
          }
          const mgr = await this.ensureDynamicViewManager()
          if (!mgr) {
            throw new Error('DynamicViewHostManager unavailable (no dynamicViewsRoot configured)')
          }
          return mgr.mountView(opts.packageId, {
            ...opts,
            onSelection:
              opts.onSelection ??
              ((payload) => {
                this.#frontendServices.bus.setSelection({
                  kind: 'custom',
                  itemIds: [payload.id],
                  primaryId: payload.id,
                  metadata: { viewId: payload.viewId },
                })
              }),
            onNotify:
              opts.onNotify ??
              ((payload) => {
                void this.#adapter.showInformationMessage(payload.message)
              }),
          })
        },
      ],
      [
        'union.dynamicViews.unmount',
        (packageId: unknown) => this.#dynamicViewManager?.unmountView(String(packageId ?? '')) ?? false,
      ],
      [
        'union.dynamicViews.uninstall',
        async (packageId: unknown) => {
          const mgr = await this.getOrLoadExistingDynamicViewManager()
          if (!mgr) return { ok: false, action: 'uninstall', packageId: String(packageId ?? ''), retained: [] }
          return mgr.uninstallView(String(packageId ?? ''))
        },
      ],
      [
        'union.dynamicViews.recover',
        async () => {
          const mgr = await this.getOrLoadExistingDynamicViewManager()
          return mgr ? mgr.recover() : { restored: false }
        },
      ],
    ]
    for (const [cmdId, fn] of hostCommands) {
      this.#reservedHostCommands.add(cmdId)
      this.#disposables.push(this.#adapter.registerCommand(cmdId, fn))
    }

    // Attach DynamicViewHostManager automatically if dynamic view packages root already exists on disk
    if (
      this.#dynamicViewsRoot &&
      (this.#hasExplicitDynamicViewsRoot || fs.existsSync(this.#dynamicViewsRoot))
    ) {
      await this.ensureDynamicViewManager().catch((error: unknown) => {
        if ((error as { code?: string })?.code === 'DYNAMIC_RUNTIME_UNAVAILABLE' && error instanceof Error) {
          void this.#adapter.showWarningMessage(error.message)
        }
      })
    }

    // Handle pre-opened matching files ONLY if a file-restore actually opened documents at launch
    for (const doc of this.#adapter.textDocuments) {
      if (doc.uri.scheme === 'file' && this.#languageToOwner.has(doc.languageId)) {
        await this.#handleTextDocumentOpened(doc)
      }
    }
    if (
      this.#adapter.activeTextEditor?.document &&
      this.#adapter.activeTextEditor.document.uri.scheme === 'file' &&
      this.#languageToOwner.has(this.#adapter.activeTextEditor.document.languageId)
    ) {
      await this.#handleTextDocumentOpened(this.#adapter.activeTextEditor.document)
    }

    this.#startupMs = Date.now() - startedAt
    this.#recordTrace({
      trigger: 'startup',
      moduleId: 'union',
      canonicalId: this.#adapter.extensionId,
      action: 'host-started',
      durationMs: this.#startupMs,
      loadCount: 0,
      setupCount: 0,
    })
  }

  #registerDescriptorInternal(descriptor: SubpluginDescriptor): SubpluginManifest {
    const manifest = this.#frontendHost.register(descriptor)
    const { shortId } = normalizeModuleId(manifest.id)
    if (!this.#registeredIds.includes(manifest.id)) {
      this.#registeredIds.push(manifest.id)
    }
    const disabled = this.#stateStore.isDisabled(shortId)
    this.#frontendServices.modules.registerModule(
      {
        id: manifest.id,
        displayName: shortId,
        version: manifest.version,
        boundary: manifest.boundary,
        dependencies: manifest.dependencies,
        capabilities: manifest.capabilities,
        optionalCapabilities: manifest.optionalCapabilities,
        activationTriggers: manifest.activationTriggers,
      },
      {
        initialState: disabled ? 'disabled' : 'registered',
      },
    )
    return manifest
  }

  registerSubplugin(descriptor: SubpluginDescriptor): SubpluginManifest {
    if (this.#disposed) {
      throw new SubpluginError('CONFLICT', {
        phase: 'register',
        path: 'host',
        message: 'Single host is disposed',
      })
    }
    for (const trig of descriptor.manifest?.activationTriggers ?? []) {
      if (typeof trig === 'string' && trig.startsWith('command:')) {
        const cmdId = trig.slice('command:'.length)
        if (this.#reservedHostCommands.has(cmdId) || this.#commandToOwner.has(cmdId)) {
          throw new SubpluginError('DUPLICATE_REGISTRATION', {
            subpluginId: descriptor.manifest.id,
            phase: 'register',
            path: `activationTriggers.command.${cmdId}`,
            message: `Command "${cmdId}" is already registered by ${
              this.#reservedHostCommands.has(cmdId)
                ? 'union.host'
                : this.#commandToOwner.get(cmdId)!.canonicalId
            }`,
          })
        }
        if (isReservedVscodeBuiltinCommand(cmdId)) {
          throw new SubpluginError('FORBIDDEN', {
            subpluginId: descriptor.manifest.id,
            phase: 'register',
            path: `activationTriggers.command.${cmdId}`,
            message: `Command "${cmdId}" is a reserved VS Code built-in command`,
          })
        }
      }
    }
    const manifest = this.#registerDescriptorInternal(descriptor)
    const { shortId } = normalizeModuleId(manifest.id)
    for (const trig of manifest.activationTriggers) {
      if (trig.startsWith('command:')) {
        const cmdId = trig.slice('command:'.length)
        if (isReservedVscodeBuiltinCommand(cmdId) || this.#reservedHostCommands.has(cmdId)) continue
        if (!this.#commandToOwner.has(cmdId)) {
          this.#commandToOwner.set(cmdId, {
            kind: 'declared',
            moduleId: shortId,
            canonicalId: manifest.id,
          })
          this.#disposables.push(
            this.#adapter.registerCommand(cmdId, (...args: unknown[]) =>
              this.dispatchCommand(cmdId, ...args),
            ),
          )
        }
      } else if (trig.startsWith('language:')) {
        const langId = trig.slice('language:'.length)
        if (!this.#languageToOwner.has(langId)) {
          this.#languageToOwner.set(langId, { shortId, canonicalId: manifest.id })
        }
      }
    }
    return manifest
  }

  isModuleEnabled(moduleId: string): boolean {
    return !this.#stateStore.isDisabled(moduleId)
  }

  isModuleActive(moduleId: string): boolean {
    const { canonicalId } = normalizeModuleId(moduleId)
    return this.#frontendHost.isActive(canonicalId)
  }

  getLoadStats(moduleId: string): SubpluginLoadStats {
    const { canonicalId } = normalizeModuleId(moduleId)
    return this.#frontendHost.getLoadStats(canonicalId)
  }

  async ensureModuleActivated(moduleId: string, trigger = 'explicit'): Promise<void> {
    const { shortId, canonicalId } = normalizeModuleId(moduleId)
    if (this.#stateStore.isDisabled(shortId)) {
      const stats = this.#safeGetLoadStats(canonicalId)
      this.#recordTrace({
        trigger,
        moduleId: shortId,
        canonicalId,
        action: 'intercepted-disabled',
        durationMs: 0,
        loadCount: stats.loadCount,
        setupCount: stats.setupCount,
        errorCode: 'MODULE_DISABLED',
      })
      throw new SubpluginError('FORBIDDEN', {
        subpluginId: canonicalId,
        phase: 'activate',
        path: 'disabled',
        message: `模块 ${shortId} 已在当前工作区停用`,
      })
    }

    if (this.#frontendHost.isActive(canonicalId)) {
      return
    }

    const inflight = this.#inflightActivations.get(canonicalId)
    if (inflight) {
      return inflight
    }

    const planned = this.#frontendHost.plan([canonicalId])
    for (const depManifest of planned) {
      const depShort = normalizeModuleId(depManifest.id).shortId
      if (this.#stateStore.isDisabled(depShort)) {
        throw new SubpluginError('FORBIDDEN', {
          subpluginId: canonicalId,
          phase: 'activate',
          path: `dependencies.${depManifest.id}`,
          message: `依赖模块 ${depShort} 已在当前工作区停用`,
        })
      }
    }

    const preActive = new Set(this.#frontendHost.listActive().map((m) => m.id))
    const startedAt = Date.now()

    const task = (async () => {
      this.#recordTrace({
        trigger,
        moduleId: shortId,
        canonicalId,
        action: 'load-start',
        durationMs: 0,
        loadCount: this.#safeGetLoadStats(canonicalId).loadCount,
        setupCount: this.#safeGetLoadStats(canonicalId).setupCount,
      })

      try {
        await this.#frontendHost.activate(canonicalId)
        await this.#syncActiveModulesToServices(planned)

        const depsLoaded = planned
          .map((m) => m.id)
          .filter((id) => id !== canonicalId && !preActive.has(id))
        const stats = this.#safeGetLoadStats(canonicalId)
        this.#recordTrace({
          trigger,
          moduleId: shortId,
          canonicalId,
          action: 'activated',
          durationMs: Date.now() - startedAt,
          loadCount: stats.loadCount,
          setupCount: stats.setupCount,
          dependenciesLoaded: depsLoaded,
        })
      } catch (err) {
        // Ensure any dependency in `planned` that already became active in `#frontendHost`
        // before the target threw in `setup()` is synced to `frontendServices.modules`.
        await this.#syncActiveModulesToServices(planned)
        const stats = this.#safeGetLoadStats(canonicalId)
        const errorCode = err instanceof SubpluginError ? err.code : 'ACTIVATION_FAILED'
        const errorMessage = sanitizeServiceMessage(
          err instanceof Error ? err.message : String(err),
        )
        this.#recordTrace({
          trigger,
          moduleId: shortId,
          canonicalId,
          action: 'activate-failed',
          durationMs: Date.now() - startedAt,
          loadCount: stats.loadCount,
          setupCount: stats.setupCount,
          errorCode,
          errorMessage,
        })
        throw err
      } finally {
        this.#inflightActivations.delete(canonicalId)
      }
    })()

    this.#inflightActivations.set(canonicalId, task)
    return task
  }

  async #syncActiveModulesToServices(planned: readonly SubpluginManifest[]): Promise<void> {
    for (const m of planned) {
      if (this.#frontendHost.isActive(m.id) && !this.#frontendServices.modules.isModuleActive(m.id)) {
        this.#frontendServices.modules.enableModule(m.id)
        await this.#frontendServices.modules.activateModule(m.id).catch(() => {})
      }
    }
  }

  async ensureDynamicViewManager(): Promise<DynamicViewHostManager | undefined> {
    if (this.#disposed || !this.#dynamicViewsRoot) return undefined
    if (this.#dynamicViewManager) return this.#dynamicViewManager
    if (!this.#dynamicViewManagerPromise) {
      const root = this.#dynamicViewsRoot
      this.#dynamicViewManagerPromise = DynamicViewHostManager.create({
        gatewayRoot: root,
        kernel: this,
      })
        .then((mgr) => {
          if (this.#disposed) {
            mgr.dispose()
            return undefined
          }
          this.#dynamicViewManager = mgr
          return mgr
        })
        .finally(() => {
          this.#dynamicViewManagerPromise = undefined
        })
    }
    return this.#dynamicViewManagerPromise
  }

  async getOrLoadExistingDynamicViewManager(): Promise<DynamicViewHostManager | undefined> {
    if (this.#dynamicViewManager) return this.#dynamicViewManager
    if (!this.#dynamicViewsRoot) return undefined
    if (!this.#hasExplicitDynamicViewsRoot && !fs.existsSync(this.#dynamicViewsRoot)) {
      return undefined
    }
    return this.ensureDynamicViewManager()
  }

  getDynamicViewManager(): DynamicViewHostManager | undefined {
    return this.#dynamicViewManager
  }

  async activateModule(moduleId: string, trigger = 'explicit'): Promise<void> {
    await this.ensureModuleActivated(moduleId, trigger)
  }

  async retryModule(moduleId: string, trigger = 'explicit'): Promise<void> {
    const { shortId, canonicalId } = normalizeModuleId(moduleId)
    this.#frontendServices.modules.enableModule(canonicalId)
    await this.ensureModuleActivated(canonicalId, trigger)
    const stats = this.#safeGetLoadStats(canonicalId)
    this.#recordTrace({
      trigger,
      moduleId: shortId,
      canonicalId,
      action: 'retried',
      durationMs: 0,
      loadCount: stats.loadCount,
      setupCount: stats.setupCount,
    })
  }

  async deactivateModule(
    moduleId: string,
    options: { readonly cascade?: boolean } = {},
  ): Promise<readonly string[]> {
    const { shortId, canonicalId } = normalizeModuleId(moduleId)
    const deactivated = await this.#frontendHost.deactivate(canonicalId, options)
    this.#sessionBridgeService.disposeModule(canonicalId)
    for (const decId of deactivated) {
      if (this.#frontendServices.modules.getModule(decId)) {
        await this.#frontendServices.modules.disableModule(decId, { cascade: true }).catch(() => {})
      }
      const decShort = normalizeModuleId(decId).shortId
      const stats = this.#safeGetLoadStats(decId)
      this.#recordTrace({
        trigger: 'deactivate',
        moduleId: decShort,
        canonicalId: decId,
        action: 'deactivated',
        durationMs: 0,
        loadCount: stats.loadCount,
        setupCount: stats.setupCount,
      })
    }
    if (deactivated.length === 0) {
      const stats = this.#safeGetLoadStats(canonicalId)
      this.#recordTrace({
        trigger: 'deactivate',
        moduleId: shortId,
        canonicalId,
        action: 'deactivated',
        durationMs: 0,
        loadCount: stats.loadCount,
        setupCount: stats.setupCount,
      })
    }
    return deactivated
  }

  async setModuleEnabled(
    moduleId: string,
    enabled: boolean,
    options: { readonly cascade?: boolean } = {},
  ): Promise<void> {
    const { shortId, canonicalId } = normalizeModuleId(moduleId)

    if (!enabled) {
      const cascade = options.cascade ?? true
      const deactivated = await this.deactivateModule(canonicalId, { cascade })
      const disabledTargets = new Set<string>([shortId])
      for (const decId of deactivated) {
        disabledTargets.add(normalizeModuleId(decId).shortId)
      }
      // If the module (or its dependents) was still 'registered' / 'failed' (never activated),
      // `deactivateModule` returns `[]`; ensure `frontendServices.modules` still transitions
      // to `state: 'disabled'` (`enabled: false`) so `union.capabilities.getModule(...)`
      // reflects disablement immediately without requiring prior activation (#89/#90/#91/#96).
      const modEntry = this.#frontendServices.modules.getModule(canonicalId)
      if (modEntry && modEntry.state !== 'disabled') {
        const disabledIds = await this.#frontendServices.modules.disableModule(canonicalId, { cascade })
        for (const dId of disabledIds) {
          disabledTargets.add(normalizeModuleId(dId).shortId)
        }
      }
      for (const targetShort of disabledTargets) {
        const targetCanonical = normalizeModuleId(targetShort).canonicalId
        const targetMod = this.#frontendServices.modules.getModule(targetCanonical)
        if (targetMod && targetMod.state !== 'disabled') {
          await this.#frontendServices.modules.disableModule(targetCanonical, { cascade })
        }
        await this.#stateStore.setDisabled(targetShort, true)
        await this.#adapter.executeCommand('setContext', `union.module.${targetShort}.disabled`, true)
      }
    } else {
      await this.#stateStore.setDisabled(shortId, false)
      await this.#adapter.executeCommand('setContext', `union.module.${shortId}.disabled`, false)
      if (this.#frontendServices.modules.getModule(canonicalId)) {
        this.#frontendServices.modules.enableModule(canonicalId)
      }
    }
  }

  async trigger(triggerStr: string): Promise<readonly string[]> {
    const targets: string[] = []
    for (const manifest of this.#frontendHost.listRegistered()) {
      if (manifest.activationTriggers.includes(triggerStr as SubpluginManifest['activationTriggers'][number])) {
        targets.push(manifest.id)
      }
    }
    if (targets.length === 0) return Object.freeze([])
    await Promise.all(targets.map((id) => this.ensureModuleActivated(id, triggerStr)))
    return Object.freeze(targets)
  }

  async dispatchCommand<T = unknown>(
    commandId: string,
    ...args: unknown[]
  ): Promise<CommandDispatchResult<T>> {
    const primaryOwner = this.#commandToOwner.get(commandId)
    if (!primaryOwner) {
      return {
        ok: false,
        commandId,
        reason: 'UNKNOWN_COMMAND',
        errorCode: 'NOT_FOUND',
        errorMessage: `Command "${commandId}" is not registered in Union single-host`,
      }
    }

    let ownership: ResolvedCommandOwner = primaryOwner
    if (this.#stateStore.isDisabled(primaryOwner.moduleId)) {
      const fallbacks = this.#commandFallbacks.get(commandId) ?? []
      const enabledFallback = fallbacks.find((fb) => !this.#stateStore.isDisabled(fb.moduleId))
      if (enabledFallback) {
        ownership = enabledFallback
      }
    }

    const { moduleId: shortId, canonicalId } = ownership
    if (this.#stateStore.isDisabled(shortId)) {
      const stats = this.#safeGetLoadStats(canonicalId)
      this.#recordTrace({
        trigger: `command:${commandId}`,
        moduleId: shortId,
        canonicalId,
        action: 'intercepted-disabled',
        durationMs: 0,
        loadCount: stats.loadCount,
        setupCount: stats.setupCount,
        errorCode: 'MODULE_DISABLED',
      })
      void this.#adapter
        .showWarningMessage(
          `模块 "${shortId}" 在当前工作区已停用，无法执行命令 "${commandId}"。`,
          '重新启用',
          '取消',
        )
        .then(async (choice) => {
          if (choice === '重新启用') {
            await this.setModuleEnabled(shortId, true)
            await this.dispatchCommand(commandId, ...args)
          }
        })
      return {
        ok: false,
        commandId,
        moduleId: shortId,
        canonicalId,
        intercepted: true,
        reason: 'MODULE_DISABLED',
        errorCode: 'MODULE_DISABLED',
        errorMessage: `Module "${shortId}" is disabled in this workspace`,
      }
    }

    try {
      await this.ensureModuleActivated(canonicalId, `command:${commandId}`)
    } catch (err) {
      const errorCode = err instanceof SubpluginError ? err.code : 'ACTIVATION_FAILED'
      const errorMessage = sanitizeServiceMessage(err instanceof Error ? err.message : String(err))
      void this.#adapter.showErrorMessage(`模块 "${shortId}" 加载失败：${errorMessage}`)
      return {
        ok: false,
        commandId,
        moduleId: shortId,
        canonicalId,
        reason: 'ACTIVATION_FAILED',
        errorCode,
        errorMessage,
      }
    }

    const targetCommandId =
      ownership.kind === 'runtime-alias' && ownership.targetCommand
        ? ownership.targetCommand
        : commandId

    const contributions = this.#frontendHost.listContributions('command')
    const hasContrib = contributions.some((c) => c.id === targetCommandId)
    if (!hasContrib) {
      // Fallback if alias/undeclared command isn't directly registered by skeleton
      const stats = this.#safeGetLoadStats(canonicalId)
      this.#recordTrace({
        trigger: `command:${commandId}`,
        moduleId: shortId,
        canonicalId,
        action: 'command-dispatched',
        durationMs: 0,
        loadCount: stats.loadCount,
        setupCount: stats.setupCount,
      })
      return {
        ok: true,
        commandId,
        moduleId: shortId,
        canonicalId,
        value: { ok: true, commandId, targetCommandId, moduleId: shortId } as T,
      }
    }

    const value = await this.#frontendHost.invokeContribution<T>('command', targetCommandId, ...args)
    const stats = this.#safeGetLoadStats(canonicalId)
    this.#recordTrace({
      trigger: `command:${commandId}`,
      moduleId: shortId,
      canonicalId,
      action: 'command-dispatched',
      durationMs: 0,
      loadCount: stats.loadCount,
      setupCount: stats.setupCount,
    })
    return {
      ok: true,
      commandId,
      moduleId: shortId,
      canonicalId,
      value,
    }
  }

  async #handleTreeViewChildren(
    canonicalId: string,
    viewId: string,
    element?: unknown,
  ): Promise<unknown[]> {
    const { shortId } = normalizeModuleId(canonicalId)
    if (this.#stateStore.isDisabled(shortId)) {
      const stats = this.#safeGetLoadStats(canonicalId)
      this.#recordTrace({
        trigger: `view:${viewId}`,
        moduleId: shortId,
        canonicalId,
        action: 'intercepted-disabled',
        durationMs: 0,
        loadCount: stats.loadCount,
        setupCount: stats.setupCount,
        errorCode: 'MODULE_DISABLED',
      })
      return [
        {
          id: `${viewId}:disabled`,
          label: `${shortId} 已在当前工作区停用`,
          description: 'Disabled',
        },
      ]
    }

    try {
      await this.ensureModuleActivated(canonicalId, `view:${viewId}`)
      const stats = this.#safeGetLoadStats(canonicalId)
      this.#recordTrace({
        trigger: `view:${viewId}`,
        moduleId: shortId,
        canonicalId,
        action: 'view-resolved',
        durationMs: 0,
        loadCount: stats.loadCount,
        setupCount: stats.setupCount,
      })
      const hasView = this.#frontendHost
        .listContributions('view')
        .some((c) => c.id === viewId)
      if (!hasView) return []
      const res = await this.#frontendHost.invokeContribution<unknown[]>('view', viewId, element)
      return Array.isArray(res) ? res : []
    } catch (err) {
      const msg = sanitizeServiceMessage(err instanceof Error ? err.message : String(err))
      return [
        {
          id: `${viewId}:error`,
          label: `${shortId} 加载失败`,
          description: msg,
        },
      ]
    }
  }

  async #handleWebviewView(
    canonicalId: string,
    viewId: string,
    webviewView: VscodeWebviewViewLike,
    context: unknown,
    token: unknown,
  ): Promise<void> {
    const { shortId } = normalizeModuleId(canonicalId)
    if (this.#stateStore.isDisabled(shortId)) {
      const stats = this.#safeGetLoadStats(canonicalId)
      this.#recordTrace({
        trigger: `view:${viewId}`,
        moduleId: shortId,
        canonicalId,
        action: 'intercepted-disabled',
        durationMs: 0,
        loadCount: stats.loadCount,
        setupCount: stats.setupCount,
        errorCode: 'MODULE_DISABLED',
      })
      webviewView.webview.options = { enableScripts: false }
      webviewView.webview.html = renderDisabledFallbackHtml({
        moduleId: shortId,
        title: `${shortId} Disabled`,
        targetId: viewId,
      })
      return
    }

    try {
      await this.ensureModuleActivated(canonicalId, `view:${viewId}`)
      const stats = this.#safeGetLoadStats(canonicalId)
      this.#recordTrace({
        trigger: `view:${viewId}`,
        moduleId: shortId,
        canonicalId,
        action: 'view-resolved',
        durationMs: 0,
        loadCount: stats.loadCount,
        setupCount: stats.setupCount,
      })
      const hasView = this.#frontendHost
        .listContributions('view')
        .some((c) => c.id === viewId)
      if (hasView) {
        await this.#frontendHost.invokeContribution('view', viewId, webviewView, context, token)
      }
    } catch (err) {
      const msg = sanitizeServiceMessage(err instanceof Error ? err.message : String(err))
      webviewView.webview.options = { enableScripts: false }
      webviewView.webview.html = renderErrorFallbackHtml({
        moduleId: shortId,
        targetId: viewId,
        message: msg,
      })
    }
  }

  async #handleCustomEditor(
    canonicalId: string,
    viewType: string,
    document: { readonly uri: { readonly fsPath: string; readonly scheme: string; toString(): string } },
    webviewPanel: VscodeWebviewPanelLike,
    token: unknown,
  ): Promise<void> {
    const { shortId } = normalizeModuleId(canonicalId)
    const uriStr = document.uri.toString()

    if (this.#stateStore.isDisabled(shortId)) {
      const stats = this.#safeGetLoadStats(canonicalId)
      this.#recordTrace({
        trigger: `customEditor:${viewType}`,
        moduleId: shortId,
        canonicalId,
        action: 'intercepted-disabled',
        durationMs: 0,
        loadCount: stats.loadCount,
        setupCount: stats.setupCount,
        errorCode: 'MODULE_DISABLED',
      })
      webviewPanel.webview.options = { enableScripts: false }
      webviewPanel.webview.html = renderDisabledFallbackHtml({
        moduleId: shortId,
        title: `${shortId} Disabled`,
        targetId: viewType,
        uri: uriStr,
      })
      return
    }

    try {
      await this.ensureModuleActivated(canonicalId, `customEditor:${viewType}`)
      this.#frontendServices.bus.openDocument({
        uri: uriStr,
        fsPath: document.uri.fsPath,
        scheme: document.uri.scheme,
        viewType,
        ownerModuleId: canonicalId,
      })
      const stats = this.#safeGetLoadStats(canonicalId)
      this.#recordTrace({
        trigger: `customEditor:${viewType}`,
        moduleId: shortId,
        canonicalId,
        action: 'custom-editor-resolved',
        durationMs: 0,
        loadCount: stats.loadCount,
        setupCount: stats.setupCount,
      })
      const hasCe = this.#frontendHost
        .listContributions('customEditor')
        .some((c) => c.id === viewType)
      if (hasCe) {
        await this.#frontendHost.invokeContribution('customEditor', viewType, {
          uri: uriStr,
          fsPath: document.uri.fsPath,
          extensionPath: this.#adapter.extensionPath,
          document,
          webviewPanel,
          token,
        })
      }
    } catch (err) {
      const msg = sanitizeServiceMessage(err instanceof Error ? err.message : String(err))
      webviewPanel.webview.options = { enableScripts: false }
      webviewPanel.webview.html = renderErrorFallbackHtml({
        moduleId: shortId,
        targetId: viewType,
        message: msg,
      })
    }
  }

  async #handleTextDocumentOpened(doc: {
    readonly isDirty?: boolean
    readonly isClosed?: boolean
    readonly languageId: string
    readonly uri: { readonly scheme: string; readonly fsPath: string; toString(): string }
    getText?: () => string
  }): Promise<void> {
    if (doc.uri.scheme !== 'file' && doc.uri.scheme !== 'untitled') return
    const owner = this.#languageToOwner.get(doc.languageId)
    if (!owner) return

    if (this.#stateStore.isDisabled(owner.shortId)) {
      const stats = this.#safeGetLoadStats(owner.canonicalId)
      this.#recordTrace({
        trigger: `language:${doc.languageId}`,
        moduleId: owner.shortId,
        canonicalId: owner.canonicalId,
        action: 'intercepted-disabled',
        durationMs: 0,
        loadCount: stats.loadCount,
        setupCount: stats.setupCount,
        errorCode: 'MODULE_DISABLED',
      })
      return
    }

    try {
      const bus = this.#frontendServices.bus
      const epoch = bus.activeWorkspace.epoch
      await this.ensureModuleActivated(owner.canonicalId, `language:${doc.languageId}`)
      if (doc.isClosed || epoch !== bus.activeWorkspace.epoch || this.#stateStore.isDisabled(owner.shortId)) return
      const identity = { uri: doc.uri.toString(), fsPath: doc.uri.fsPath, scheme: doc.uri.scheme }
      const current = bus.getDocument(identity)
      const content = doc.getText?.()
      // Read focus after activation. A background open or late load must never
      // steal selection from a newer foreground editor.
      const activate = this.#adapter.activeTextEditor?.document === doc
      if (!current) {
        const opened = bus.openDocument({ ...identity, languageId: doc.languageId,
          ownerModuleId: owner.canonicalId, content, activate })
        if (doc.isDirty) bus.updateDocument(opened.docKey, { dirty: true })
      } else {
        if (content !== undefined && (content !== current.content || current.dirty !== !!doc.isDirty)) {
          bus.updateDocument(current.docKey, { content, dirty: !!doc.isDirty })
        }
        if (activate && bus.activeDocument?.docKey !== current.docKey) bus.setActiveDocument(current.docKey)
      }
      const stats = this.#safeGetLoadStats(owner.canonicalId)
      this.#recordTrace({
        trigger: `language:${doc.languageId}`,
        moduleId: owner.shortId,
        canonicalId: owner.canonicalId,
        action: 'language-triggered',
        durationMs: 0,
        loadCount: stats.loadCount,
        setupCount: stats.setupCount,
      })
      const hasLang = this.#frontendHost
        .listContributions('language')
        .some((c) => c.id === doc.languageId)
      if (hasLang) {
        await this.#frontendHost.invokeContribution('language', doc.languageId, doc.uri.toString())
      }
    } catch {
      // Isolated failure already traced in ensureModuleActivated.
    }
  }

  getManagerService(): SubpluginManagerService {
    return this.#managerService
  }

  openManager(options: { readonly initialSelectedId?: string } = {}): VscodeWebviewPanelLike {
    return this.#managerView.open(
      (viewType, title, panelOpts) => this.#adapter.createWebviewPanel(viewType, title, panelOpts),
      options,
    )
  }

  getIsolatedState(scope: {
    readonly userId: string
    readonly workspaceId: string
    readonly moduleId: string
  }) {
    return this.#stateRouter.bindModuleState(scope)
  }

  getDiagnostics(): HostDiagnosticsSnapshot {
    const active = this.#frontendHost.listActive().map((m) => m.id)
    const registered = this.#frontendHost.listRegistered().map((m) => m.id)
    const failed: string[] = []
    let totalLoadCount = 0
    let totalSetupCount = 0

    for (const id of registered) {
      const stats = this.#frontendHost.getLoadStats(id)
      totalLoadCount += stats.loadCount
      totalSetupCount += stats.setupCount
      if (stats.state === 'failed') {
        failed.push(id)
      }
    }

    return Object.freeze({
      extensionId: this.#adapter.extensionId,
      version: this.#adapter.version,
      hostKind: 'single-host',
      manifestSha256: this.#manifestReport.manifestSha256,
      workspaceId: this.#frontendServices.bus.activeWorkspace?.workspaceId ?? 'empty-window',
      startupMs: this.#startupMs,
      activatedModules: Object.freeze(active),
      registeredModules: Object.freeze(registered),
      disabledModules: this.#stateStore.getDisabledModules(),
      failedModules: Object.freeze(failed),
      loadedBuiltinFiles: Object.freeze([...this.#loadedBuiltinFiles]),
      loadTrace: Object.freeze([...this.#loadTrace]),
      coexistenceWarnings: this.#coexistenceWarnings,
      startupSecretProbeCount: this.#stateRouter.startupSecretProbeCount,
      totalLoadCount,
      totalSetupCount,
    })
  }

  getPublicApi(): SingleHostPublicApi {
    return Object.freeze({
      hostKind: 'single-host',
      extensionId: this.#adapter.extensionId,
      version: this.#adapter.version,
      frontendHost: this.#frontendHost,
      frontendServices: this.#frontendServices,
      getDiagnostics: () => this.getDiagnostics(),
      getLoadStats: (moduleId: string) => this.getLoadStats(moduleId),
      isModuleEnabled: (moduleId: string) => this.isModuleEnabled(moduleId),
      isModuleActive: (moduleId: string) => this.isModuleActive(moduleId),
      setModuleEnabled: (
        moduleId: string,
        enabled: boolean,
        opts?: { readonly cascade?: boolean },
      ) => this.setModuleEnabled(moduleId, enabled, opts),
      activateModule: (moduleId: string, trigger?: string) => this.activateModule(moduleId, trigger),
      deactivateModule: (moduleId: string, opts?: { readonly cascade?: boolean }) =>
        this.deactivateModule(moduleId, opts),
      retryModule: (moduleId: string, trigger?: string) => this.retryModule(moduleId, trigger),
      trigger: (triggerStr: string) => this.trigger(triggerStr),
      dispatchCommand: <T = unknown>(commandId: string, ...args: unknown[]) =>
        this.dispatchCommand<T>(commandId, ...args),
      registerSubplugin: (descriptor: SubpluginDescriptor) => this.registerSubplugin(descriptor),
      invokeContribution: <T = unknown>(kind: ContributionKind, id: string, ...args: unknown[]) =>
        this.#frontendHost.invokeContribution<T>(kind, id, ...args),
      dispose: () => this.dispose(),
    })
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return
    this.#disposed = true
    for (const d of this.#disposables.splice(0).reverse()) {
      try {
        d.dispose()
      } catch {
        // ignore dispose errors
      }
    }
    this.#dynamicViewManager?.dispose()
    this.#dynamicViewManager = undefined
    this.#managerView.dispose()
    this.#sessionBridgeService.disposeAll()
    await this.#frontendHost.dispose().catch(() => {})
    await this.#frontendServices.dispose().catch(() => {})
  }
}
