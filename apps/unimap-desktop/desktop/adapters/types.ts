import type {
  ActivationTrigger,
  CapabilityPolicy,
  ContributionHandler,
  ContributionInfo,
  ContributionKind,
  DeactivateOptions,
  DisposableLike,
  FrontendHost,
  FrontendHostOptions,
  HostServiceRegistration,
  SubpluginApi,
  SubpluginBoundary,
  SubpluginCapability,
  SubpluginDescriptor,
  SubpluginErrorCode,
  SubpluginErrorPhase,
  SubpluginLoadStats,
  SubpluginManifest,
  SubpluginManifestInput,
  SubpluginModule,
  SubpluginState,
} from '../../../../packages/subplugin-sdk/dist/index.js'

export type {
  ActivationTrigger,
  CapabilityPolicy,
  ContributionHandler,
  ContributionInfo,
  ContributionKind,
  DeactivateOptions,
  DisposableLike,
  FrontendHost,
  FrontendHostOptions,
  HostServiceRegistration,
  SubpluginApi,
  SubpluginBoundary,
  SubpluginCapability,
  SubpluginDescriptor,
  SubpluginErrorCode,
  SubpluginErrorPhase,
  SubpluginLoadStats,
  SubpluginManifest,
  SubpluginManifestInput,
  SubpluginModule,
  SubpluginState,
}

export type WorkbenchHostKind = 'vscode-frontend' | 'standalone-workbench'

export type WorkbenchPanelSurface = 'document' | 'panel' | 'adapter-slot'

export type WorkbenchRegistryPanelId = 'pointer' | 'cards' | 'quote' | 'agents' | 'views'

export type WorkbenchDocumentKind = 'mindmap' | 'table' | 'literature'

export interface WorkbenchHostDifference {
  readonly id: string
  readonly vscodeSurface: string
  readonly availableInStandalone: false
  readonly standaloneFallback: string
  readonly limitationNote: string
}

export interface WorkbenchOptionalCapabilitySpec {
  readonly capability: SubpluginCapability
  readonly whenGranted: string
  readonly whenDegraded: string
}

export interface WorkbenchBusinessEntryDescriptor {
  readonly moduleId: string
  readonly extensionId: string
  readonly legacyDirectory: string
  readonly legacyExtensionId: string
  readonly membership: 'member' | 'standalone'
  readonly displayName: string
  readonly category: 'creation' | 'data' | 'literature' | 'compute' | 'agents'
  readonly workbenchSurface: WorkbenchPanelSurface
  readonly registryPanelId?: WorkbenchRegistryPanelId
  readonly documentKind?: WorkbenchDocumentKind
  readonly manifest: SubpluginManifestInput
  readonly optionalCapabilitySpecs: readonly WorkbenchOptionalCapabilitySpec[]
  readonly hostDifferences: readonly WorkbenchHostDifference[]
  readonly fallbackPath: {
    readonly actionLabel: string
    readonly targetNavId: string
    readonly offlineSupported: boolean
  }
}

export interface PortableHostBridge {
  readonly hostKind: 'vscode-webview' | 'standalone-workbench' | 'browser'
  readonly supportsEditorLocate: boolean
  readonly supportsSecretStorage: boolean
  readonly supportsWorkspaceFs: boolean
  readonly capabilities: readonly string[]
  readonly unavailableFeatures: readonly string[]
  readonly hostMessage: string
  readonly fallbackHint: string
}

export interface WorkbenchVirtualFile {
  readonly path: string
  readonly content: string
  readonly updatedAt: number
}

export interface WorkbenchFileAdapter {
  listFiles(): readonly string[]
  readFile(virtualPath: string): string | null
  writeFile(virtualPath: string, content: string): WorkbenchVirtualFile
  deleteFile(virtualPath: string): boolean
}

export interface WorkbenchDocumentRecord {
  readonly docId: string
  readonly kind: WorkbenchDocumentKind | 'note'
  readonly title: string
  readonly content: string
  readonly revision: number
  readonly updatedAt: number
}

export interface WorkbenchDocumentAdapter {
  openDocument(input: {
    readonly docId: string
    readonly kind?: WorkbenchDocumentKind | 'note'
    readonly title: string
    readonly content?: string
  }): WorkbenchDocumentRecord
  getDocument(docId: string): WorkbenchDocumentRecord | null
  updateDocument(docId: string, content: string, expectedRevision?: number): WorkbenchDocumentRecord
  listDocuments(): readonly WorkbenchDocumentRecord[]
  getActiveDocument(): WorkbenchDocumentRecord | null
  subscribeDocument(listener: (doc: WorkbenchDocumentRecord | null) => void): () => void
}

export interface WorkbenchTabSnapshot {
  readonly tabId: string
  readonly kind: WorkbenchDocumentKind
  readonly docId: string
  readonly title: string
}

export interface WorkbenchHostCapabilitiesSnapshot {
  readonly hostKind: 'standalone-workbench'
  readonly hasVsCodeApi: false
  readonly hasEditorGroups: false
  readonly hasSecretStorage: false
  readonly hasArbitraryLocalFs: false
  readonly unavailableFeatures: readonly string[]
  readonly fallbacks: readonly WorkbenchHostDifference[]
}

export interface WorkbenchWindowAdapter {
  openPanel(panelId: WorkbenchRegistryPanelId): void
  getActivePanel(): WorkbenchRegistryPanelId | null
  openDocumentTab(kind: WorkbenchDocumentKind, docId: string, title: string): WorkbenchTabSnapshot
  closeDocumentTab(tabId: string): boolean
  listTabs(): readonly WorkbenchTabSnapshot[]
  notify(level: 'info' | 'warning' | 'error', message: string): void
  getNotifications(): readonly { readonly level: 'info' | 'warning' | 'error'; readonly message: string }[]
  getHostCapabilities(): WorkbenchHostCapabilitiesSnapshot
}

export interface WorkbenchSelectionSnapshot {
  readonly moduleId: string
  readonly kind: string
  readonly itemIds: readonly string[]
  readonly primaryId?: string
}

export interface WorkbenchSelectionAdapter {
  emitSelection(selection: WorkbenchSelectionSnapshot): void
  getSelection(): WorkbenchSelectionSnapshot | null
  subscribeSelection(listener: (selection: WorkbenchSelectionSnapshot) => void): () => void
}

export interface WorkbenchStorageAdapter {
  get(workspaceId: string, moduleId: string, key: string): string | null
  set(workspaceId: string, moduleId: string, key: string, value: string): void
  delete(workspaceId: string, moduleId: string, key: string): boolean
  listKeys(workspaceId: string, moduleId: string): readonly string[]
}

export interface WorkbenchCapabilityDiscoveryAdapter {
  listBusinessEntries(): readonly WorkbenchBusinessEntryDescriptor[]
  getBusinessEntry(idOrModuleId: string): WorkbenchBusinessEntryDescriptor | undefined
  getHostDifferences(): readonly WorkbenchHostDifference[]
}

export interface WorkbenchCommandAdapter {
  registerCommand(id: string, handler: (...args: unknown[]) => unknown): () => void
  executeCommand<T = unknown>(id: string, ...args: unknown[]): Promise<T>
  hasCommand(id: string): boolean
}

export interface WorkbenchAdapterRuntime {
  readonly host: FrontendHost
  readonly entries: readonly WorkbenchBusinessEntryDescriptor[]
  readonly hostDifferences: readonly WorkbenchHostDifference[]
  readonly disabledModules: ReadonlySet<string>
  registerAllEntries(loaderFactory?: (entry: WorkbenchBusinessEntryDescriptor) => () => Promise<SubpluginModule>): readonly SubpluginManifest[]
  activateModule(idOrModuleId: string): Promise<void>
  trigger(trigger: string): Promise<readonly string[]>
  disableModule(idOrModuleId: string, options?: DeactivateOptions): Promise<readonly string[]>
  enableModule(idOrModuleId: string): Promise<void>
  remountModule(idOrModuleId: string): Promise<void>
  getModuleEntry(idOrModuleId: string): WorkbenchBusinessEntryDescriptor | undefined
  getModuleStats(idOrModuleId: string): SubpluginLoadStats
  dispose(): Promise<void>
}
