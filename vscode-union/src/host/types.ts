import type {
  ContributionKind,
  FrontendHost,
  SubpluginBoundary,
  SubpluginCapability,
  SubpluginDescriptor,
  SubpluginLoadStats,
  SubpluginManifest,
  SubpluginModule,
} from '@uni/subplugin-sdk'
import type { FrontendHostServicesBundle } from '../services/frontendServices.js'

export interface ManifestModuleRegistryEntry {
  readonly moduleId: string
  readonly sdkManifestId: string
  readonly legacyExtensionId: string
  readonly directory: string
  readonly membership: 'member' | 'standalone'
  readonly resourceRoot: string
  readonly commands: readonly string[]
  readonly views: readonly string[]
  readonly viewContainers: readonly string[]
  readonly customEditors: readonly string[]
  readonly languages: readonly string[]
  readonly configurationKeys: readonly string[]
  readonly keybindingCommands: readonly string[]
  readonly activationTriggers: readonly string[]
  readonly contextDisableKey: string
  readonly main: string | null
}

export interface CommandOwnershipEntry {
  readonly kind: 'declared' | 'runtime-alias' | 'runtime-undeclared'
  readonly moduleId: string
  readonly legacyExtensionId?: string
  readonly targetCommand?: string
  readonly conditional?: boolean
  readonly guardExtensionId?: string | null
  readonly file?: string
  readonly line?: number
}

export interface ViewMetadataEntry {
  readonly id: string
  readonly name: string
  readonly containerId: string
  readonly type: 'tree' | 'webview'
  readonly moduleId: string
}

export interface CustomEditorMetadataEntry {
  readonly viewType: string
  readonly displayName: string
  readonly priority: string
  readonly patterns: readonly string[]
  readonly moduleId: string
}

export interface LanguageMetadataEntry {
  readonly id: string
  readonly moduleId: string
  readonly extensions: readonly string[]
  readonly filenames: readonly string[]
}

export interface ManifestReport {
  readonly manifestSha256: string
  readonly ok: boolean
  readonly moduleRegistry: readonly ManifestModuleRegistryEntry[]
  readonly commandOwnership: Readonly<Record<string, CommandOwnershipEntry>>
  readonly provenance?: {
    readonly views?: ReadonlyArray<{
      readonly id: string
      readonly containerId: string
      readonly moduleId: string
    }>
    readonly customEditors?: ReadonlyArray<{
      readonly viewType: string
      readonly moduleId: string
      readonly patterns?: readonly string[]
      readonly priority?: string
    }>
    readonly languages?: ReadonlyArray<{
      readonly id: string
      readonly moduleId: string
    }>
  }
}

export type LoadTraceAction =
  | 'host-started'
  | 'load-start'
  | 'activated'
  | 'activate-failed'
  | 'deactivated'
  | 'intercepted-disabled'
  | 'command-dispatched'
  | 'view-resolved'
  | 'custom-editor-resolved'
  | 'language-triggered'
  | 'retried'

export interface LoadTraceEntry {
  readonly seq: number
  readonly timestamp: string
  readonly trigger: string
  readonly moduleId: string
  readonly canonicalId: string
  readonly action: LoadTraceAction
  readonly durationMs: number
  readonly loadCount: number
  readonly setupCount: number
  readonly dependenciesLoaded?: readonly string[]
  readonly errorCode?: string
  readonly errorMessage?: string
}

export interface CoexistenceWarning {
  readonly extensionId: string
  readonly canonicalId: string
  readonly moduleId: string
  readonly isActive: boolean
  readonly version: string
  readonly reason: string
}

export interface HostDiagnosticsSnapshot {
  readonly extensionId: string
  readonly version: string
  readonly hostKind: 'single-host'
  readonly manifestSha256: string
  readonly workspaceId: string
  readonly startupMs: number
  readonly activatedModules: readonly string[]
  readonly registeredModules: readonly string[]
  readonly disabledModules: readonly string[]
  readonly failedModules: readonly string[]
  readonly loadedBuiltinFiles: readonly string[]
  readonly loadTrace: readonly LoadTraceEntry[]
  readonly coexistenceWarnings: readonly CoexistenceWarning[]
  readonly startupSecretProbeCount: number
  readonly totalLoadCount: number
  readonly totalSetupCount: number
}

export interface CommandDispatchResult<T = unknown> {
  readonly ok: boolean
  readonly commandId: string
  readonly moduleId?: string
  readonly canonicalId?: string
  readonly intercepted?: boolean
  readonly reason?: string
  readonly value?: T
  readonly errorCode?: string
  readonly errorMessage?: string
}

export interface BuiltinModuleSpec {
  readonly shortId: string
  readonly canonicalId: string
  readonly displayName: string
  readonly version: string
  readonly boundary: SubpluginBoundary
  readonly dependencies: Readonly<Record<string, string>>
  readonly capabilities: readonly SubpluginCapability[]
  readonly optionalCapabilities: readonly SubpluginCapability[]
  readonly resourceRoot: string
  readonly builtinEntryFile: string
}

export interface VscodeDisposable {
  dispose(): unknown
}

export interface VscodeMemento {
  get<T>(key: string, defaultValue?: T): T
  update(key: string, value: unknown): PromiseLike<void> | Promise<void>
}

export interface VscodeExtensionLike {
  readonly id: string
  readonly isActive: boolean
  readonly packageJSON?: {
    readonly version?: string
    readonly contributes?: Record<string, unknown>
  }
}

export interface VscodeWebviewLike {
  html: string
  options: { enableScripts?: boolean } & object
  onDidReceiveMessage?: (listener: (msg: unknown) => unknown) => VscodeDisposable
  postMessage?: (msg: unknown) => PromiseLike<boolean> | Promise<boolean>
}

export interface VscodeWebviewPanelLike {
  readonly viewType: string
  title: string
  readonly webview: VscodeWebviewLike
  onDidDispose: (listener: () => unknown) => VscodeDisposable
  reveal?: (column?: number, preserveFocus?: boolean) => void
  dispose(): void
}

export interface VscodeWebviewViewLike {
  readonly viewType: string
  readonly webview: VscodeWebviewLike
  readonly visible?: boolean
  onDidDispose?: (listener: () => unknown) => VscodeDisposable
}

export interface VscodeTreeDataProviderLike<T = unknown> {
  readonly onDidChangeTreeData?: (listener: (e?: T) => unknown) => VscodeDisposable
  getTreeItem(element: T): unknown
  getChildren(element?: T): unknown[] | Promise<unknown[]>
}

export interface VscodeFileSystemProxy extends VscodeDisposable {
  bind(provider: import('vscode').FileSystemProvider): VscodeDisposable
}

export interface VscodeHostAdapter {
  registerFileSystemProxy?(scheme: string, activate: () => Promise<void>): VscodeFileSystemProxy
  readonly extensionId: string
  readonly version: string
  readonly extensionPath: string
  readonly globalStoragePath?: string
  readonly workspaceState: VscodeMemento
  readonly globalState: VscodeMemento
  readonly workspaceFolders: readonly { readonly name: string; readonly uri: { readonly fsPath: string; toString(): string } }[]
  readonly textDocuments: readonly { readonly languageId: string; readonly uri: { readonly scheme: string; readonly fsPath: string; toString(): string }; getText?(): string }[]
  readonly activeTextEditor?: { readonly document: { readonly languageId: string; readonly uri: { readonly scheme: string; readonly fsPath: string; toString(): string }; getText?(): string } }
  readonly extensionsAll: readonly VscodeExtensionLike[]
  writeClipboardText?(text: string): PromiseLike<void>
  registerCommand(commandId: string, handler: (...args: unknown[]) => unknown): VscodeDisposable
  executeCommand<T = unknown>(commandId: string, ...args: unknown[]): Promise<T>
  registerWebviewViewProvider(
    viewId: string,
    provider: { resolveWebviewView(webviewView: VscodeWebviewViewLike, context: unknown, token: unknown): void | Promise<void> },
  ): VscodeDisposable
  registerTreeDataProvider(
    viewId: string,
    provider: VscodeTreeDataProviderLike,
  ): VscodeDisposable
  createTreeView?(
    viewId: string,
    options: {
      treeDataProvider: VscodeTreeDataProviderLike
      drop?: (source: unknown, target?: unknown) => Promise<unknown>
    },
  ): VscodeDisposable & {
    readonly visible: boolean
    readonly selection?: readonly unknown[]
    readonly onDidChangeVisibility: (listener: (e: { visible: boolean }) => unknown) => VscodeDisposable
  }
  registerCustomEditorProvider(
    viewType: string,
    provider: {
      openCustomDocument(uri: { readonly fsPath: string; readonly scheme: string; toString(): string }, openContext: unknown, token: unknown): { uri: { readonly fsPath: string; readonly scheme: string; toString(): string }; dispose(): void } | Promise<{ uri: { readonly fsPath: string; readonly scheme: string; toString(): string }; dispose(): void }>
      resolveCustomEditor(document: { readonly uri: { readonly fsPath: string; readonly scheme: string; toString(): string } }, webviewPanel: VscodeWebviewPanelLike, token: unknown): void | Promise<void>
    },
  ): VscodeDisposable
  createWebviewPanel(
    viewType: string,
    title: string,
    options?: Record<string, unknown>,
  ): VscodeWebviewPanelLike
  onDidOpenTextDocument(listener: (doc: { readonly languageId: string; readonly uri: { readonly scheme: string; readonly fsPath: string; toString(): string }; getText?(): string }) => unknown): VscodeDisposable
  onDidChangeDocument?(listener: (doc: VscodeHostAdapter['textDocuments'][number] & {readonly isDirty: boolean}) => void): VscodeDisposable
  onDidCloseDocument?(listener: (doc: VscodeHostAdapter['textDocuments'][number]) => void): VscodeDisposable
  onDidChangeActiveTextEditor(listener: (editor: { readonly document: { readonly languageId: string; readonly uri: { readonly scheme: string; readonly fsPath: string; toString(): string }; getText?(): string } } | undefined) => unknown): VscodeDisposable
  onDidChangeWorkspaceFolders(listener: (evt: unknown) => unknown): VscodeDisposable
  showInformationMessage(message: string, ...items: string[]): Promise<string | undefined>
  showWarningMessage(message: string, ...items: string[]): Promise<string | undefined>
  showErrorMessage(message: string, ...items: string[]): Promise<string | undefined>
  getConfiguration?(section: string): { get<T>(key: string, defaultValue?: T): T | undefined }
  parseUri?(raw: string): { readonly fsPath: string; readonly scheme: string; toString(): string }
}

export interface SingleHostPublicApi {
  readonly hostKind: 'single-host'
  readonly extensionId: string
  readonly version: string
  readonly frontendHost: FrontendHost
  readonly frontendServices: FrontendHostServicesBundle
  getDiagnostics(): HostDiagnosticsSnapshot
  getLoadStats(moduleId: string): SubpluginLoadStats
  isModuleEnabled(moduleId: string): boolean
  isModuleActive(moduleId: string): boolean
  setModuleEnabled(moduleId: string, enabled: boolean, options?: { readonly cascade?: boolean }): Promise<void>
  activateModule(moduleId: string, trigger?: string): Promise<void>
  deactivateModule(moduleId: string, options?: { readonly cascade?: boolean }): Promise<readonly string[]>
  retryModule(moduleId: string, trigger?: string): Promise<void>
  trigger(trigger: string): Promise<readonly string[]>
  dispatchCommand<T = unknown>(commandId: string, ...args: unknown[]): Promise<CommandDispatchResult<T>>
  registerSubplugin(descriptor: SubpluginDescriptor): SubpluginManifest
  invokeContribution<T = unknown>(kind: ContributionKind, id: string, ...args: unknown[]): Promise<T>
  dispose(): Promise<void>
}

export type BuiltinLoaderFactory = (shortId: string) => Promise<SubpluginModule>
