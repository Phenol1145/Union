import {
  BUILTIN_CAPABILITIES,
  DYNAMIC_CAPABILITIES,
  type FrontendHost,
  type SubpluginBoundary,
  type SubpluginCapability,
  type SubpluginLoadStats,
  type SubpluginManifest,
  type SubpluginState,
} from '@uni/subplugin-sdk'
import type { FrontendHostServicesBundle } from '../services/frontendServices.js'
import {
  sanitizeServiceMessage,
  type DisableImpactReport,
  type StaticContributionLimitation,
} from '../services/types.js'
import { normalizeModuleId } from '../host/migrationHooks.js'
import type {
  CoexistenceWarning,
  ManifestModuleRegistryEntry,
  ManifestReport,
} from '../host/types.js'

export type SourceKind = 'builtin' | 'standalone' | 'dynamic'
export type ModuleLoadStatus = 'unloaded' | 'active' | 'disabled' | 'failed'
export type BackendAvailability = 'online' | 'offline' | 'degraded' | 'unknown'

export interface ManagerSourceMetadata {
  readonly installedVersion?: string
  readonly publisher?: string
  readonly sourceLabel?: string
  readonly membership?: 'member' | 'standalone' | 'dynamic'
  readonly displayName?: string
  readonly staticLimitations?: readonly StaticContributionLimitation[]
}

export interface BackendStatusInfo {
  readonly status: BackendAvailability
  readonly reason?: string
  readonly checkedAt?: string
}

export interface RunningOperationRecord {
  readonly operationId: string
  readonly moduleId: string
  readonly label: string
  readonly startedAt: string
}

export interface ManagerModuleEntry {
  readonly moduleId: string
  readonly canonicalId: string
  readonly displayName: string
  readonly version: string
  readonly sourceKind: SourceKind
  readonly membership: 'member' | 'standalone' | 'dynamic'
  readonly boundary: SubpluginBoundary
  readonly publisher: string
  readonly sourceLabel: string
  readonly directory: string
  readonly resourceRoot: string
  readonly sha256?: string
  readonly installed: boolean
  readonly enabled: boolean
  readonly loaded: boolean
  readonly loadState: ModuleLoadStatus
  readonly rawSdkState: SubpluginState
  readonly loadCount: number
  readonly setupCount: number
  readonly disposeCount: number
  readonly dependencies: Readonly<Record<string, string>>
  readonly dependencyIds: readonly string[]
  readonly dependents: readonly string[]
  readonly missingDependencies: readonly string[]
  readonly disabledDependencies: readonly string[]
  readonly permissions: Readonly<{
    readonly required: readonly SubpluginCapability[]
    readonly optional: readonly SubpluginCapability[]
    readonly grantedOptional: readonly SubpluginCapability[]
    readonly degraded: readonly SubpluginCapability[]
    readonly boundaryMax: readonly SubpluginCapability[]
    readonly autoEscalatePermissions: false
  }>
  readonly backendStatus: BackendAvailability
  readonly backendNote?: string
  readonly coexistenceWarning?: CoexistenceWarning
  readonly lastError?: Readonly<{
    readonly code?: string
    readonly message: string
  }>
  readonly contributions: Readonly<{
    readonly commands: readonly string[]
    readonly views: readonly string[]
    readonly customEditors: readonly string[]
    readonly languages: readonly string[]
    readonly keybindingCommands: readonly string[]
    readonly configurationKeys: readonly string[]
  }>
  readonly activeMetrics: Readonly<{
    readonly activeListeners: number
    readonly registeredCommands: number
    readonly registeredKeybindings: number
    readonly activePanels: number
    readonly dirtyDocuments: number
    readonly inflightOperations: number
    readonly recoverableDrafts: number
  }>
  readonly staticLimitations: readonly StaticContributionLimitation[]
}

export interface StaticLimitationsOverview {
  readonly summary: string
  readonly controllableHiddenViaWhen: readonly string[]
  readonly runtimeCommandInterception: string
  readonly staticEntriesRemainingRegistered: readonly string[]
  readonly fallbackOpeners: ReadonlyArray<{
    readonly mechanism: string
    readonly examples?: readonly string[]
    readonly whenModuleDisabled: string
  }>
}

export interface ManagerActionNotice {
  readonly timestamp: string
  readonly kind: 'info' | 'warning' | 'error'
  readonly moduleId?: string
  readonly code: string
  readonly message: string
}

export interface ManagerSnapshot {
  readonly schemaVersion: 1
  readonly hostKind: 'single-host'
  readonly extensionId: string
  readonly version: string
  readonly workspaceId: string
  readonly workspaceLabel: string
  readonly manifestSha256: string
  readonly generatedAt: string
  readonly summary: Readonly<{
    readonly total: number
    readonly builtinCount: number
    readonly standaloneCount: number
    readonly dynamicCount: number
    readonly enabledCount: number
    readonly disabledCount: number
    readonly activeCount: number
    readonly unloadedCount: number
    readonly failedCount: number
  }>
  readonly modules: readonly ManagerModuleEntry[]
  readonly coexistenceWarnings: readonly CoexistenceWarning[]
  readonly staticLimitations: StaticLimitationsOverview
  readonly recentActions: readonly ManagerActionNotice[]
}

export interface DisableSafetyReport {
  readonly moduleId: string
  readonly canonicalId: string
  readonly displayName: string
  readonly sourceKind: SourceKind
  readonly state: ModuleLoadStatus
  readonly dirtyDocuments: readonly string[]
  readonly dirtyWorkspaceFiles: readonly string[]
  readonly recoverableDrafts: number
  readonly inflightOperations: number
  readonly runningOperations: readonly RunningOperationRecord[]
  readonly activeDependents: readonly string[]
  readonly enabledDependents: readonly string[]
  readonly activeListeners: number
  readonly registeredCommands: number
  readonly registeredKeybindings: number
  readonly activePanels: number
  readonly requiresConfirmation: boolean
  readonly blockReasons: readonly string[]
  readonly staticLimitations: readonly StaticContributionLimitation[]
  readonly fallbackOpeners: readonly string[]
  readonly reloadRequiredFor: readonly string[]
  readonly frontendImpact: DisableImpactReport | null
}

export interface EnableImpactReport {
  readonly moduleId: string
  readonly canonicalId: string
  readonly displayName: string
  readonly sourceKind: SourceKind
  readonly dependencies: readonly string[]
  readonly missingDependencies: readonly string[]
  readonly disabledDependencies: readonly string[]
  readonly requiredPermissions: readonly SubpluginCapability[]
  readonly optionalPermissions: readonly SubpluginCapability[]
  readonly degradedPermissions: readonly SubpluginCapability[]
  readonly autoEscalatePermissions: false
  readonly requiresDependencyConfirmation: boolean
  readonly blockedByMissingDependency: boolean
  readonly impactSummary: string
}

export interface ManagerToggleOptions {
  readonly confirm?: boolean
  readonly cascade?: boolean
  readonly cancel?: boolean
  readonly enableDependencies?: boolean
  readonly preserveDrafts?: boolean
}

export interface ManagerToggleResult {
  readonly ok: boolean
  readonly action: 'enable' | 'disable' | 'retry'
  readonly status:
    | 'enabled'
    | 'disabled'
    | 'retried'
    | 'cancelled'
    | 'confirmation-required'
    | 'dependency-confirmation-required'
    | 'blocked'
    | 'failed'
  readonly code: string
  readonly message: string
  readonly moduleId: string
  readonly canonicalId: string
  readonly affectedModules: readonly string[]
  readonly preservedDraftsCount: number
  readonly cleanedSubscriptions: number
  readonly cancelledOperations: number
  readonly disableImpact?: DisableSafetyReport
  readonly enableImpact?: EnableImpactReport
  readonly reloadNotice?: string
  readonly fallbackOpeners?: readonly string[]
  readonly snapshot: ManagerSnapshot
}

export interface ManagerServiceHostAdapter {
  readonly extensionId: string
  readonly version: string
  readonly workspaceId: string
  readonly workspaceLabel: string
  readonly manifestReport: ManifestReport
  readonly frontendHost: FrontendHost
  readonly frontendServices: FrontendHostServicesBundle
  readonly getModuleEntries: () => ReadonlyMap<string, ManifestModuleRegistryEntry>
  readonly isModuleDisabled: (shortId: string) => boolean
  readonly getCoexistenceWarnings: () => readonly CoexistenceWarning[]
  readonly getTextDocuments: () => ReadonlyArray<{
    readonly languageId: string
    readonly isDirty?: boolean
    readonly uri: { readonly fsPath: string; readonly scheme: string; toString(): string }
    readonly getText?: () => string
  }>
  readonly performSetModuleEnabled: (
    moduleId: string,
    enabled: boolean,
    options?: { readonly cascade?: boolean },
  ) => Promise<void>
  readonly performRetryModule: (moduleId: string, trigger?: string) => Promise<void>
  readonly getBackendStatus?: (moduleShortId: string) => BackendStatusInfo | undefined
  readonly onModuleCleanedUp?: (moduleId: string) => void
}

const DEFAULT_STATIC_LIMITATIONS: StaticLimitationsOverview = Object.freeze({
  summary:
    'VS Code static manifest contributions (customEditors, languages, grammars, configuration) and user keybindings.json overrides remain registered in the extension host until reload even when a module is disabled.',
  controllableHiddenViaWhen: Object.freeze([
    'contributes.views (gated by !union.module.<id>.disabled; containers collapse automatically when all child views are hidden)',
    'contributes.menus & commandPalette (gated by !union.module.<id>.disabled)',
    'contributes.keybindings (default bindings gated by !union.module.<id>.disabled while preserving user overrides)',
  ]),
  runtimeCommandInterception:
    'Commands invoked via user keybindings.json overrides, quick-open, executeCommand, or runtime aliases are intercepted by the host guard with a disabled prompt and one-click re-enable.',
  staticEntriesRemainingRegistered: Object.freeze([
    'contributes.customEditors (8 editors, no VS Code when support)',
    'contributes.languages (14 languages, no VS Code when support)',
    'contributes.grammars (11 grammars, no VS Code when support)',
    'contributes.configuration (61 settings retained so user settings survive disable/re-enable)',
  ]),
  fallbackOpeners: Object.freeze([
    {
      mechanism: 'vscode.openWith (default text editor)',
      whenModuleDisabled:
        'Use "Open with Built-in Text Editor" (`vscode.openWith`, viewType: "default") or choose an alternate editor manually.',
    },
    {
      mechanism: 'Plain-text / native editor fallback',
      examples: ['unimap.openAsPlainText', 'unimap.openAsText', 'unidoc.openResourceFile'],
      whenModuleDisabled:
        'Text-backed formats (*.um, *.olook, *.mmd, *.md, *.cif, *.xyz, *.vasp) can be opened directly in VS Code standard text editor.',
    },
  ]),
})

const DISPLAY_NAMES: Readonly<Record<string, string>> = Object.freeze({
  uniagents: 'UniAgents',
  unianki: 'UniAnki',
  unichem: 'UniChem',
  unidata: 'UniData',
  unidesign: 'UniDesign',
  unidit: 'UniDit',
  uniidentity: 'UniIdentity',
  unikeys: 'UniKeys',
  unilab: 'UniLab',
  unimanager: 'UniManager',
  unimap: 'UniMap',
  unimcp: 'UniMCP',
  unioffice: 'UniOffice',
  unipapers: 'UniPapers',
  unisearch: 'UniSearch',
  uniskills: 'UniSkills',
  unistorage: 'UniStorage',
  unitime: 'UniTime',
})

function safeGetLoadStats(host: FrontendHost, canonicalId: string): SubpluginLoadStats {
  try {
    return host.getLoadStats(canonicalId)
  } catch {
    return {
      id: canonicalId,
      state: 'registered',
      loadCount: 0,
      setupCount: 0,
      disposeCount: 0,
      grantedOptionalCapabilities: Object.freeze([]),
      degradedOptionalCapabilities: Object.freeze([]),
    }
  }
}

function buildModuleStaticLimitations(
  registry: ManifestModuleRegistryEntry | undefined,
  extra: readonly StaticContributionLimitation[] | undefined,
): readonly StaticContributionLimitation[] {
  const list: StaticContributionLimitation[] = [...(extra ?? [])]
  if (registry) {
    for (const ce of registry.customEditors) {
      list.push({
        kind: 'customEditor',
        id: ce,
        note: `CustomEditor "${ce}" remains registered in VS Code static contributes until reload; opening files while disabled shows fallback with "Open with Built-in Text Editor" (vscode.openWith -> default).`,
      })
    }
    for (const lang of registry.languages) {
      list.push({
        kind: 'language',
        id: lang,
        note: `Language "${lang}" and associated grammars remain statically registered until reload; runtime listeners are cleared immediately on disable.`,
      })
    }
    if (registry.keybindingCommands.length > 0) {
      list.push({
        kind: 'keybinding',
        id: `${registry.moduleId}.keybindings`,
        note: `Default keybindings hide via !union.module.${registry.moduleId}.disabled, while user overrides in keybindings.json remain active and are intercepted with a disabled prompt.`,
      })
    }
  }
  return Object.freeze(list)
}

export class SubpluginManagerService {
  readonly #host: ManagerServiceHostAdapter
  readonly #removedDynamic = new Set<string>()
  readonly #sourceMeta = new Map<string, ManagerSourceMetadata>()
  readonly #backendStatuses = new Map<string, BackendStatusInfo>()
  readonly #runningOps = new Map<string, RunningOperationRecord>()
  readonly #recentActions: ManagerActionNotice[] = []
  readonly #listeners = new Set<(snapshot: ManagerSnapshot) => void>()

  constructor(host: ManagerServiceHostAdapter) {
    this.#host = host
  }

  registerSourceMetadata(moduleId: string, metadata: ManagerSourceMetadata): void {
    const { canonicalId } = normalizeModuleId(moduleId)
    this.#sourceMeta.set(canonicalId, metadata)
    this.#removedDynamic.delete(canonicalId)
    this.#emitSnapshot()
  }

  removeDynamicSource(moduleId: string): void {
    const { canonicalId } = normalizeModuleId(moduleId)
    this.#removedDynamic.add(canonicalId)
    this.#sourceMeta.delete(canonicalId)
    this.#emitSnapshot()
  }

  setBackendStatus(moduleId: string, status: BackendStatusInfo): void {
    const { shortId } = normalizeModuleId(moduleId)
    this.#backendStatuses.set(shortId, {
      status: status.status,
      reason: status.reason ? sanitizeServiceMessage(status.reason) : undefined,
      checkedAt: status.checkedAt ?? new Date().toISOString(),
    })
    this.#emitSnapshot()
  }

  registerRunningOperation(op: {
    readonly operationId: string
    readonly moduleId: string
    readonly label: string
  }): () => void {
    const { canonicalId } = normalizeModuleId(op.moduleId)
    const rec: RunningOperationRecord = Object.freeze({
      operationId: op.operationId,
      moduleId: canonicalId,
      label: sanitizeServiceMessage(op.label),
      startedAt: new Date().toISOString(),
    })
    this.#runningOps.set(op.operationId, rec)
    return () => {
      this.#runningOps.delete(op.operationId)
    }
  }

  subscribe(listener: (snapshot: ManagerSnapshot) => void): { dispose(): void } {
    this.#listeners.add(listener)
    return {
      dispose: () => {
        this.#listeners.delete(listener)
      },
    }
  }

  #pushAction(notice: Omit<ManagerActionNotice, 'timestamp'>): void {
    this.#recentActions.unshift(
      Object.freeze({
        timestamp: new Date().toISOString(),
        ...notice,
        message: sanitizeServiceMessage(notice.message),
      }),
    )
    if (this.#recentActions.length > 20) {
      this.#recentActions.length = 20
    }
  }

  #emitSnapshot(): void {
    if (this.#listeners.size === 0) return
    const snap = this.getSnapshot()
    for (const listener of [...this.#listeners]) {
      try {
        listener(snap)
      } catch {
        // Ignore subscriber UI errors
      }
    }
  }

  #getStaticLimitationsOverview(): StaticLimitationsOverview {
    const raw = (this.#host.manifestReport as { staticLimitations?: Partial<StaticLimitationsOverview> })
      .staticLimitations
    if (!raw || typeof raw !== 'object') {
      return DEFAULT_STATIC_LIMITATIONS
    }
    const beh = (raw as { disablementBehavior?: Record<string, unknown> }).disablementBehavior
    return Object.freeze({
      summary: typeof raw.summary === 'string' ? raw.summary : DEFAULT_STATIC_LIMITATIONS.summary,
      controllableHiddenViaWhen: Array.isArray(beh?.controllableHiddenViaWhen)
        ? Object.freeze(beh.controllableHiddenViaWhen.map(String))
        : DEFAULT_STATIC_LIMITATIONS.controllableHiddenViaWhen,
      runtimeCommandInterception:
        typeof beh?.runtimeCommandInterception === 'string'
          ? beh.runtimeCommandInterception
          : DEFAULT_STATIC_LIMITATIONS.runtimeCommandInterception,
      staticEntriesRemainingRegistered: Array.isArray(beh?.staticEntriesRemainingRegistered)
        ? Object.freeze(beh.staticEntriesRemainingRegistered.map(String))
        : DEFAULT_STATIC_LIMITATIONS.staticEntriesRemainingRegistered,
      fallbackOpeners: Array.isArray(raw.fallbackOpeners)
        ? Object.freeze(raw.fallbackOpeners)
        : DEFAULT_STATIC_LIMITATIONS.fallbackOpeners,
    })
  }

  #resolveRegisteredManifests(): Map<string, SubpluginManifest> {
    const map = new Map<string, SubpluginManifest>()
    for (const m of this.#host.frontendHost.listRegistered()) {
      // Registrations are stable for the life of this host. Installation state
      // follows the verified Gateway slot, including reinstall and rollback.
      if (m.boundary === 'dynamic' && this.#removedDynamic.has(m.id)) continue
      map.set(m.id, m)
    }
    return map
  }

  #resolveDependentsMap(manifests: Map<string, SubpluginManifest>): Map<string, string[]> {
    const dependents = new Map<string, string[]>()
    for (const m of manifests.values()) {
      for (const rawDep of Object.keys(m.dependencies ?? {})) {
        const depCanonical = manifests.has(rawDep) ? rawDep : normalizeModuleId(rawDep).canonicalId
        const list = dependents.get(depCanonical) ?? []
        if (!list.includes(m.id)) {
          list.push(m.id)
        }
        dependents.set(depCanonical, list)
      }
    }
    return dependents
  }

  #resolveMatchesModule(ownerModuleId: string | undefined, shortId: string, canonicalId: string): boolean {
    if (!ownerModuleId) return false
    if (ownerModuleId === shortId || ownerModuleId === canonicalId) return true
    try {
      const norm = normalizeModuleId(ownerModuleId)
      return norm.shortId === shortId || norm.canonicalId === canonicalId
    } catch {
      return false
    }
  }

  #resolveDirtyDocumentsForModule(
    shortId: string,
    canonicalId: string,
    registry: ManifestModuleRegistryEntry | undefined,
  ): { readonly busDirtyDocs: readonly string[]; readonly workspaceDirtyDocs: readonly string[] } {
    const busDirtyDocs = this.#host.frontendServices.bus
      .listDocuments()
      .filter((doc) => doc.dirty && this.#resolveMatchesModule(doc.ownerModuleId, shortId, canonicalId))
      .map((doc) => doc.docKey)

    const workspaceDirtyDocs: string[] = []
    if (registry) {
      const langSet = new Set(registry.languages)
      for (const td of this.#host.getTextDocuments()) {
        if (td.isDirty && langSet.has(td.languageId)) {
          workspaceDirtyDocs.push(td.uri.fsPath || td.uri.toString())
        }
      }
    }
    return {
      busDirtyDocs: Object.freeze(busDirtyDocs),
      workspaceDirtyDocs: Object.freeze(workspaceDirtyDocs),
    }
  }

  #resolveRunningOpsForModule(shortId: string, canonicalId: string): {
    readonly fenceInflight: number
    readonly trackedOps: readonly RunningOperationRecord[]
  } {
    const fence = this.#host.frontendServices.fence
    const fenceInflight =
      shortId === canonicalId
        ? fence.inflightCountForModule(canonicalId)
        : fence.inflightCountForModule(canonicalId) + fence.inflightCountForModule(shortId)

    const trackedOps: RunningOperationRecord[] = []
    for (const op of this.#runningOps.values()) {
      if (this.#resolveMatchesModule(op.moduleId, shortId, canonicalId)) {
        trackedOps.push(op)
      }
    }
    return {
      fenceInflight,
      trackedOps: Object.freeze(trackedOps),
    }
  }

  #buildEntry(
    manifest: SubpluginManifest,
    allManifests: Map<string, SubpluginManifest>,
    dependentsMap: Map<string, string[]>,
    registryMap: ReadonlyMap<string, ManifestModuleRegistryEntry>,
    warningsMap: ReadonlyMap<string, CoexistenceWarning>,
  ): ManagerModuleEntry {
    const { shortId } = normalizeModuleId(manifest.id)
    const registry = registryMap.get(shortId)
    const meta = this.#sourceMeta.get(manifest.id)
    const stats = safeGetLoadStats(this.#host.frontendHost, manifest.id)
    const runtimeMod = this.#host.frontendServices.modules.getModule(manifest.id)
    const disabled = this.#host.isModuleDisabled(shortId)
    const enabled = !disabled

    let sourceKind: SourceKind
    let membership: 'member' | 'standalone' | 'dynamic'
    if (manifest.boundary === 'dynamic') {
      sourceKind = 'dynamic'
      membership = 'dynamic'
    } else if (meta?.membership === 'standalone' || registry?.membership === 'standalone') {
      sourceKind = 'standalone'
      membership = 'standalone'
    } else {
      sourceKind = 'builtin'
      membership = 'member'
    }

    const publisher =
      meta?.publisher ?? (manifest.boundary === 'dynamic' ? 'external-dynamic' : 'union')
    const sourceLabel =
      meta?.sourceLabel ??
      (sourceKind === 'builtin'
        ? '内置于 union.union (Extension Pack 成员)'
        : sourceKind === 'standalone'
          ? '独立扩展模块 (Standalone / 单宿主内建兼容)'
          : '动态安装视图包 (UniGateway Dynamic View)')

    let loadState: ModuleLoadStatus
    if (disabled) {
      loadState = 'disabled'
    } else if (stats.state === 'failed') {
      loadState = 'failed'
    } else if (stats.state === 'active' || stats.state === 'activating') {
      loadState = 'active'
    } else {
      loadState = 'unloaded'
    }

    const dependencyIds = Object.keys(manifest.dependencies ?? {})
    const missingDependencies: string[] = []
    const disabledDependencies: string[] = []
    const missingSeen = new Set<string>()
    const disabledSeen = new Set<string>()
    const visitedDeps = new Set<string>([manifest.id])
    const collectTransitiveDeps = (curManifest: SubpluginManifest): void => {
      for (const depRaw of Object.keys(curManifest.dependencies ?? {})) {
        const depCanonical = allManifests.has(depRaw)
          ? depRaw
          : normalizeModuleId(depRaw).canonicalId
        if (!allManifests.has(depCanonical)) {
          if (!missingSeen.has(depRaw)) {
            missingSeen.add(depRaw)
            missingDependencies.push(depRaw)
          }
          continue
        }
        if (visitedDeps.has(depCanonical)) continue
        visitedDeps.add(depCanonical)
        collectTransitiveDeps(allManifests.get(depCanonical)!)
        const depShort = normalizeModuleId(depCanonical).shortId
        if (this.#host.isModuleDisabled(depShort) && !disabledSeen.has(depCanonical)) {
          disabledSeen.add(depCanonical)
          disabledDependencies.push(depCanonical)
        }
      }
    }
    collectTransitiveDeps(manifest)

    const dependents = [...(dependentsMap.get(manifest.id) ?? [])].sort()

    const boundaryMax =
      manifest.boundary === 'dynamic' ? DYNAMIC_CAPABILITIES : BUILTIN_CAPABILITIES
    const degradedSet = new Set<SubpluginCapability>([
      ...(stats.degradedOptionalCapabilities ?? []),
      ...(runtimeMod?.degradedOptionalCapabilities ?? []),
    ])
    const grantedSet = new Set<SubpluginCapability>([
      ...(stats.grantedOptionalCapabilities ?? []),
      ...(runtimeMod?.grantedOptionalCapabilities ?? []),
    ])

    const backendInfo =
      this.#backendStatuses.get(shortId) ?? this.#host.getBackendStatus?.(shortId)
    const backendStatus: BackendAvailability = backendInfo?.status ?? 'unknown'

    const lastError = stats.lastError
      ? Object.freeze({
          code: stats.lastError.code,
          message: sanitizeServiceMessage(stats.lastError.message),
        })
      : undefined

    const dirty = this.#resolveDirtyDocumentsForModule(shortId, manifest.id, registry)
    const ops = this.#resolveRunningOpsForModule(shortId, manifest.id)
    const draftsCount =
      this.#host.frontendServices.drafts.listRecoverableDrafts({ moduleId: manifest.id }).length +
      (shortId !== manifest.id
        ? this.#host.frontendServices.drafts.listRecoverableDrafts({ moduleId: shortId }).length
        : 0)

    const coexistenceWarning = warningsMap.get(shortId)
    const staticLimitations = buildModuleStaticLimitations(
      registry,
      meta?.staticLimitations ?? runtimeMod?.staticLimitations,
    )

    return Object.freeze({
      moduleId: shortId,
      canonicalId: manifest.id,
      displayName: meta?.displayName ?? DISPLAY_NAMES[shortId] ?? shortId,
      version: sourceKind === 'dynamic' ? meta?.installedVersion ?? manifest.version : manifest.version,
      sourceKind,
      membership,
      boundary: manifest.boundary,
      publisher,
      sourceLabel,
      directory: registry?.directory ?? (manifest.boundary === 'dynamic' ? manifest.resourceRoot : `vscode-${shortId}`),
      resourceRoot: manifest.resourceRoot,
      ...(manifest.sha256 ? { sha256: manifest.sha256 } : {}),
      installed: true,
      enabled,
      loaded: stats.state === 'active' || (stats.loadCount > 0 && stats.state !== 'deactivated'),
      loadState,
      rawSdkState: stats.state,
      loadCount: stats.loadCount,
      setupCount: stats.setupCount,
      disposeCount: stats.disposeCount,
      dependencies: manifest.dependencies,
      dependencyIds: Object.freeze(dependencyIds),
      dependents: Object.freeze(dependents),
      missingDependencies: Object.freeze(missingDependencies),
      disabledDependencies: Object.freeze(disabledDependencies),
      permissions: Object.freeze({
        required: manifest.capabilities,
        optional: manifest.optionalCapabilities,
        grantedOptional: Object.freeze([...grantedSet]),
        degraded: Object.freeze([...degradedSet]),
        boundaryMax,
        autoEscalatePermissions: false as const,
      }),
      backendStatus,
      ...(backendInfo?.reason ? { backendNote: backendInfo.reason } : {}),
      ...(coexistenceWarning ? { coexistenceWarning } : {}),
      ...(lastError ? { lastError } : {}),
      contributions: Object.freeze({
        commands: registry?.commands ?? Object.freeze([]),
        views: registry?.views ?? Object.freeze([]),
        customEditors: registry?.customEditors ?? Object.freeze([]),
        languages: registry?.languages ?? Object.freeze([]),
        keybindingCommands: registry?.keybindingCommands ?? Object.freeze([]),
        configurationKeys: registry?.configurationKeys ?? Object.freeze([]),
      }),
      activeMetrics: Object.freeze({
        activeListeners: runtimeMod?.activeListeners ?? 0,
        registeredCommands: runtimeMod?.registeredCommands ?? 0,
        registeredKeybindings: runtimeMod?.registeredKeybindings ?? 0,
        activePanels: runtimeMod?.activePanels ?? 0,
        dirtyDocuments: dirty.busDirtyDocs.length + dirty.workspaceDirtyDocs.length,
        inflightOperations: ops.fenceInflight + ops.trackedOps.length,
        recoverableDrafts: draftsCount,
      }),
      staticLimitations,
    })
  }

  /**
   * Enumerate all builtin, standalone, and dynamic modules WITHOUT activating or loading any module.
   */
  listModules(): readonly ManagerModuleEntry[] {
    const allManifests = this.#resolveRegisteredManifests()
    const dependentsMap = this.#resolveDependentsMap(allManifests)
    const registryMap = this.#host.getModuleEntries()
    const warnings = this.#host.getCoexistenceWarnings()
    const warningsMap = new Map<string, CoexistenceWarning>()
    for (const w of warnings) {
      warningsMap.set(w.moduleId, w)
    }

    const entries: ManagerModuleEntry[] = []
    for (const manifest of allManifests.values()) {
      entries.push(this.#buildEntry(manifest, allManifests, dependentsMap, registryMap, warningsMap))
    }

    entries.sort((a, b) => {
      const order: Record<SourceKind, number> = { builtin: 0, standalone: 1, dynamic: 2 }
      if (order[a.sourceKind] !== order[b.sourceKind]) {
        return order[a.sourceKind] - order[b.sourceKind]
      }
      return a.moduleId < b.moduleId ? -1 : a.moduleId > b.moduleId ? 1 : 0
    })

    return Object.freeze(entries)
  }

  getModule(moduleId: string): ManagerModuleEntry | undefined {
    const { shortId, canonicalId } = normalizeModuleId(moduleId)
    return this.listModules().find((m) => m.canonicalId === canonicalId || m.moduleId === shortId)
  }

  getSnapshot(): ManagerSnapshot {
    const modules = this.listModules()
    let builtinCount = 0
    let standaloneCount = 0
    let dynamicCount = 0
    let enabledCount = 0
    let disabledCount = 0
    let activeCount = 0
    let unloadedCount = 0
    let failedCount = 0

    for (const m of modules) {
      if (m.sourceKind === 'builtin') builtinCount++
      else if (m.sourceKind === 'standalone') standaloneCount++
      else dynamicCount++

      if (m.enabled) enabledCount++
      else disabledCount++

      if (m.loadState === 'active') activeCount++
      else if (m.loadState === 'unloaded') unloadedCount++
      else if (m.loadState === 'failed') failedCount++
    }

    return Object.freeze({
      schemaVersion: 1,
      hostKind: 'single-host',
      extensionId: this.#host.extensionId,
      version: this.#host.version,
      workspaceId: this.#host.workspaceId,
      workspaceLabel: this.#host.workspaceLabel,
      manifestSha256: this.#host.manifestReport.manifestSha256,
      generatedAt: new Date().toISOString(),
      summary: Object.freeze({
        total: modules.length,
        builtinCount,
        standaloneCount,
        dynamicCount,
        enabledCount,
        disabledCount,
        activeCount,
        unloadedCount,
        failedCount,
      }),
      modules,
      coexistenceWarnings: this.#host.getCoexistenceWarnings(),
      staticLimitations: this.#getStaticLimitationsOverview(),
      recentActions: Object.freeze([...this.#recentActions]),
    })
  }

  inspectEnableImpact(moduleId: string): EnableImpactReport {
    const entry = this.getModule(moduleId)
    if (!entry) {
      throw new Error(`Unknown module: ${moduleId}`)
    }
    const requiresDependencyConfirmation = entry.disabledDependencies.length > 0
    const blockedByMissingDependency = entry.missingDependencies.length > 0
    const parts: string[] = []
    if (blockedByMissingDependency) {
      parts.push(`缺少必需依赖: ${entry.missingDependencies.join(', ')}`)
    }
    if (requiresDependencyConfirmation) {
      parts.push(`以下依赖模块当前在工作区已停用，需一并启用才可激活: ${entry.disabledDependencies.join(', ')}`)
    }
    if (entry.permissions.degraded.length > 0) {
      parts.push(`可选权限处于降级状态 (不会自动扩权): ${entry.permissions.degraded.join(', ')}`)
    }
    if (parts.length === 0) {
      parts.push('启用后将在首次触发命令、视图或文件关联时按需加载，不自动扩大权限。')
    }

    return Object.freeze({
      moduleId: entry.moduleId,
      canonicalId: entry.canonicalId,
      displayName: entry.displayName,
      sourceKind: entry.sourceKind,
      dependencies: entry.dependencyIds,
      missingDependencies: entry.missingDependencies,
      disabledDependencies: entry.disabledDependencies,
      requiredPermissions: entry.permissions.required,
      optionalPermissions: entry.permissions.optional,
      degradedPermissions: entry.permissions.degraded,
      autoEscalatePermissions: false,
      requiresDependencyConfirmation,
      blockedByMissingDependency,
      impactSummary: parts.join('；'),
    })
  }

  inspectDisableImpact(moduleId: string): DisableSafetyReport {
    const entry = this.getModule(moduleId)
    if (!entry) {
      throw new Error(`Unknown module: ${moduleId}`)
    }

    const registry = this.#host.getModuleEntries().get(entry.moduleId)
    let frontendImpact: DisableImpactReport | null = null
    try {
      if (this.#host.frontendServices.modules.getModule(entry.canonicalId)) {
        frontendImpact = this.#host.frontendServices.modules.inspectDisableImpact(entry.canonicalId)
      }
    } catch {
      frontendImpact = null
    }

    const dirty = this.#resolveDirtyDocumentsForModule(entry.moduleId, entry.canonicalId, registry)
    const ops = this.#resolveRunningOpsForModule(entry.moduleId, entry.canonicalId)

    const allModules = this.listModules()
    const byCanonical = new Map<string, ManagerModuleEntry>(allModules.map((m) => [m.canonicalId, m]))
    const directDependentsMap = new Map<string, ManagerModuleEntry[]>()
    for (const candidate of allModules) {
      for (const depRaw of candidate.dependencyIds) {
        let depCanonical = depRaw
        if (!byCanonical.has(depCanonical)) {
          try {
            depCanonical = normalizeModuleId(depRaw).canonicalId
          } catch {
            continue
          }
        }
        const list = directDependentsMap.get(depCanonical) ?? []
        list.push(candidate)
        directDependentsMap.set(depCanonical, list)
      }
    }

    const activeDependents: string[] = []
    const enabledDependents: string[] = []
    const visitedDependents = new Set<string>([entry.canonicalId])
    // Post-order traversal produces leaf-first order (e.g. probe.c before probe.b)
    const collectTransitiveDependents = (curCanonical: string): void => {
      for (const candidate of directDependentsMap.get(curCanonical) ?? []) {
        if (visitedDependents.has(candidate.canonicalId)) continue
        visitedDependents.add(candidate.canonicalId)
        collectTransitiveDependents(candidate.canonicalId)
        if (candidate.loadState === 'active' || candidate.rawSdkState === 'activating') {
          activeDependents.push(candidate.canonicalId)
        }
        if (candidate.enabled) {
          enabledDependents.push(candidate.canonicalId)
        }
      }
    }
    collectTransitiveDependents(entry.canonicalId)

    const blockReasons: string[] = []
    const totalDirty = dirty.busDirtyDocs.length + dirty.workspaceDirtyDocs.length
    if (totalDirty > 0) {
      blockReasons.push(`存在 ${totalDirty} 个未保存的脏文档，停用前需确认并保留草稿`)
    }
    const totalOps = ops.fenceInflight + ops.trackedOps.length
    if (totalOps > 0) {
      blockReasons.push(`存在 ${totalOps} 个正在进行的后台/异步操作`)
    }
    if (activeDependents.length > 0) {
      blockReasons.push(`存在活跃依赖方 (${activeDependents.join(', ')})`)
    } else if (enabledDependents.length > 0) {
      blockReasons.push(`存在已启用的依赖方 (${enabledDependents.join(', ')})`)
    }

    const reloadRequiredFor: string[] = []
    if (entry.contributions.customEditors.length > 0) {
      reloadRequiredFor.push(`自定义编辑器 (${entry.contributions.customEditors.join(', ')})`)
    }
    if (entry.contributions.languages.length > 0) {
      reloadRequiredFor.push(`语言与语法声明 (${entry.contributions.languages.join(', ')})`)
    }
    if (entry.contributions.configurationKeys.length > 0) {
      reloadRequiredFor.push(`配置项 (${entry.contributions.configurationKeys.length} 项保留用户设置)`)
    }
    if (entry.contributions.keybindingCommands.length > 0) {
      reloadRequiredFor.push('用户 keybindings.json 自定义键位覆盖')
    }

    const fallbackOpeners: string[] = []
    if (entry.contributions.customEditors.length > 0) {
      fallbackOpeners.push('使用「使用内置文本编辑器打开 (vscode.openWith -> default)」或手动选择其他编辑器打开文件')
    }
    if (entry.contributions.commands.length > 0) {
      fallbackOpeners.push('命令已由宿主拦截，触发时将提示停用状态并提供一键重新启用')
    }

    return Object.freeze({
      moduleId: entry.moduleId,
      canonicalId: entry.canonicalId,
      displayName: entry.displayName,
      sourceKind: entry.sourceKind,
      state: entry.loadState,
      dirtyDocuments: dirty.busDirtyDocs,
      dirtyWorkspaceFiles: dirty.workspaceDirtyDocs,
      recoverableDrafts: entry.activeMetrics.recoverableDrafts,
      inflightOperations: totalOps,
      runningOperations: ops.trackedOps,
      activeDependents: Object.freeze(activeDependents),
      enabledDependents: Object.freeze(enabledDependents),
      activeListeners: frontendImpact?.activeListeners ?? entry.activeMetrics.activeListeners,
      registeredCommands: frontendImpact?.registeredCommands ?? entry.activeMetrics.registeredCommands,
      registeredKeybindings: frontendImpact?.registeredKeybindings ?? entry.activeMetrics.registeredKeybindings,
      activePanels: frontendImpact?.activePanels ?? entry.activeMetrics.activePanels,
      requiresConfirmation: blockReasons.length > 0,
      blockReasons: Object.freeze(blockReasons),
      staticLimitations: entry.staticLimitations,
      fallbackOpeners: Object.freeze(fallbackOpeners),
      reloadRequiredFor: Object.freeze(reloadRequiredFor),
      frontendImpact,
    })
  }

  #preserveDirtyDocumentsToDrafts(shortId: string, canonicalId: string): number {
    const docs = this.#host.frontendServices.bus.listDocuments()
    let preserved = 0
    for (const doc of docs) {
      if (!doc.dirty) continue
      if (!this.#resolveMatchesModule(doc.ownerModuleId, shortId, canonicalId)) continue
      try {
        this.#host.frontendServices.drafts.saveDraft(
          {
            workspaceId: doc.workspaceId,
            docKey: doc.docKey,
            moduleId: canonicalId,
            kind: 'pre-disable-backup',
          },
          {
            uri: doc.uri,
            fsPath: doc.fsPath,
            content: doc.content,
            version: doc.version,
            revision: doc.revision,
          },
          { baseDocVersion: doc.version, baseRevision: doc.revision },
        )
        preserved++
      } catch {
        // Best-effort draft backup; never throw away dirty document state
      }
    }
    return preserved
  }

  async setModuleEnabled(
    moduleId: string,
    enabled: boolean,
    options: ManagerToggleOptions = {},
  ): Promise<ManagerToggleResult> {
    const entry = this.getModule(moduleId)
    if (!entry) {
      throw new Error(`Unknown module: ${moduleId}`)
    }

    if (options.cancel === true) {
      this.#pushAction({
        kind: 'info',
        moduleId: entry.moduleId,
        code: 'CANCELLED',
        message: `已取消对 ${entry.displayName} 的${enabled ? '启用' : '停用'}操作，状态与草稿保持不变`,
      })
      const snapshot = this.getSnapshot()
      this.#emitSnapshot()
      return {
        ok: false,
        action: enabled ? 'enable' : 'disable',
        status: 'cancelled',
        code: 'CANCELLED',
        message: `已取消对 ${entry.displayName} 的操作，状态与未保存草稿已保留`,
        moduleId: entry.moduleId,
        canonicalId: entry.canonicalId,
        affectedModules: Object.freeze([]),
        preservedDraftsCount: entry.activeMetrics.recoverableDrafts + entry.activeMetrics.dirtyDocuments,
        cleanedSubscriptions: 0,
        cancelledOperations: 0,
        snapshot,
      }
    }

    if (enabled) {
      const impact = this.inspectEnableImpact(entry.canonicalId)
      if (impact.blockedByMissingDependency) {
        this.#pushAction({
          kind: 'error',
          moduleId: entry.moduleId,
          code: 'MISSING_DEPENDENCY',
          message: `无法启用 ${entry.displayName}：缺少依赖 ${impact.missingDependencies.join(', ')}`,
        })
        const snapshot = this.getSnapshot()
        this.#emitSnapshot()
        return {
          ok: false,
          action: 'enable',
          status: 'blocked',
          code: 'MISSING_DEPENDENCY',
          message: impact.impactSummary,
          moduleId: entry.moduleId,
          canonicalId: entry.canonicalId,
          affectedModules: Object.freeze([]),
          preservedDraftsCount: 0,
          cleanedSubscriptions: 0,
          cancelledOperations: 0,
          enableImpact: impact,
          snapshot,
        }
      }

      if (impact.requiresDependencyConfirmation && options.enableDependencies !== true) {
        this.#pushAction({
          kind: 'warning',
          moduleId: entry.moduleId,
          code: 'DEPENDENCY_DISABLED',
          message: `${entry.displayName} 依赖已停用模块 (${impact.disabledDependencies.join(', ')})，等待确认且不自动扩权`,
        })
        const snapshot = this.getSnapshot()
        this.#emitSnapshot()
        return {
          ok: false,
          action: 'enable',
          status: 'dependency-confirmation-required',
          code: 'DEPENDENCY_DISABLED',
          message: impact.impactSummary,
          moduleId: entry.moduleId,
          canonicalId: entry.canonicalId,
          affectedModules: Object.freeze([]),
          preservedDraftsCount: 0,
          cleanedSubscriptions: 0,
          cancelledOperations: 0,
          enableImpact: impact,
          snapshot,
        }
      }

      const toEnable = [...impact.disabledDependencies, entry.canonicalId]
      const uniqueTargets = [...new Set(toEnable)]
      for (const target of uniqueTargets) {
        await this.#host.performSetModuleEnabled(target, true)
      }
      this.#pushAction({
        kind: 'info',
        moduleId: entry.moduleId,
        code: 'ENABLED',
        message:
          uniqueTargets.length > 1
            ? `已启用 ${uniqueTargets.join(', ')}（按需懒加载，未自动扩权）`
            : `已在当前工作区启用 ${entry.displayName}（按需懒加载，未自动扩权）`,
      })
      const snapshot = this.getSnapshot()
      this.#emitSnapshot()
      return {
        ok: true,
        action: 'enable',
        status: 'enabled',
        code: 'ENABLED',
        message:
          uniqueTargets.length > 1
            ? `已启用 ${entry.displayName} 及依赖 (${impact.disabledDependencies.join(', ')})，权限维持声明边界未扩权`
            : `已在当前工作区启用 ${entry.displayName}`,
        moduleId: entry.moduleId,
        canonicalId: entry.canonicalId,
        affectedModules: Object.freeze(uniqueTargets),
        preservedDraftsCount: 0,
        cleanedSubscriptions: 0,
        cancelledOperations: 0,
        enableImpact: impact,
        snapshot,
      }
    }

    // Disable path with pre-disable safety checks
    const impact = this.inspectDisableImpact(entry.canonicalId)
    const hasDirtyOrOps =
      impact.dirtyDocuments.length > 0 ||
      impact.dirtyWorkspaceFiles.length > 0 ||
      impact.inflightOperations > 0
    const hasDependents = impact.activeDependents.length > 0 || impact.enabledDependents.length > 0

    if (hasDependents && options.cascade === false) {
      this.#pushAction({
        kind: 'warning',
        moduleId: entry.moduleId,
        code: 'DEPENDENTS_CONFLICT',
        message: `停用 ${entry.displayName} 受阻：存在依赖方 (${[...new Set([...impact.activeDependents, ...impact.enabledDependents])].join(', ')})`,
      })
      const snapshot = this.getSnapshot()
      this.#emitSnapshot()
      return {
        ok: false,
        action: 'disable',
        status: 'confirmation-required',
        code: 'DEPENDENTS_CONFLICT',
        message: `存在依赖模块 (${[...new Set([...impact.activeDependents, ...impact.enabledDependents])].join(', ')})，请选择级联停用或先停用依赖方`,
        moduleId: entry.moduleId,
        canonicalId: entry.canonicalId,
        affectedModules: Object.freeze([]),
        preservedDraftsCount: impact.recoverableDrafts + impact.dirtyDocuments.length,
        cleanedSubscriptions: 0,
        cancelledOperations: 0,
        disableImpact: impact,
        snapshot,
      }
    }

    if ((hasDirtyOrOps || hasDependents) && options.confirm !== true) {
      const code = hasDirtyOrOps ? 'CONFIRMATION_REQUIRED' : 'DEPENDENTS_CONFLICT'
      this.#pushAction({
        kind: 'warning',
        moduleId: entry.moduleId,
        code,
        message: `停用 ${entry.displayName} 前需确认：${impact.blockReasons.join('；')}`,
      })
      const snapshot = this.getSnapshot()
      this.#emitSnapshot()
      return {
        ok: false,
        action: 'disable',
        status: 'confirmation-required',
        code,
        message: `停用前核对发现：${impact.blockReasons.join('；')}。请确认继续或取消。`,
        moduleId: entry.moduleId,
        canonicalId: entry.canonicalId,
        affectedModules: Object.freeze([]),
        preservedDraftsCount: impact.recoverableDrafts + impact.dirtyDocuments.length,
        cleanedSubscriptions: 0,
        cancelledOperations: 0,
        disableImpact: impact,
        snapshot,
      }
    }

    // Confirmed disable: preserve dirty documents into drafts, clean up subscriptions & cascade if requested
    const cascade = options.cascade ?? true
    const targetsToDisable: string[] = []
    if (cascade) {
      for (const depId of [...new Set([...impact.activeDependents, ...impact.enabledDependents])]) {
        if (!targetsToDisable.includes(depId)) {
          targetsToDisable.push(depId)
        }
      }
    }
    targetsToDisable.push(entry.canonicalId)

    let cleanedSubscriptions = 0
    let cancelledOperations = 0
    for (const target of targetsToDisable) {
      const targetShort = normalizeModuleId(target).shortId
      if (options.preserveDrafts !== false) {
        this.#preserveDirtyDocumentsToDrafts(targetShort, target)
      }
      cleanedSubscriptions += this.#host.frontendServices.bus.getListenerCount(target)
      cancelledOperations += this.#host.frontendServices.fence.inflightCountForModule(target)
      if (targetShort !== target) {
        cleanedSubscriptions += this.#host.frontendServices.bus.getListenerCount(targetShort)
        cancelledOperations += this.#host.frontendServices.fence.inflightCountForModule(targetShort)
      }
    }

    await this.#host.performSetModuleEnabled(entry.canonicalId, false, { cascade })
    let totalDraftsPreserved = 0
    for (const target of targetsToDisable) {
      const targetShort = normalizeModuleId(target).shortId
      if (target !== entry.canonicalId && !this.#host.isModuleDisabled(targetShort)) {
        await this.#host.performSetModuleEnabled(target, false, { cascade: true })
      }
      this.#host.frontendServices.bus.disposeByModule(targetShort)
      this.#host.frontendServices.keybindings.disposeByModule(targetShort)
      this.#host.frontendServices.fence.cancelByModule(targetShort, `模块 ${targetShort} 已停用`)
      this.#host.onModuleCleanedUp?.(target)
      totalDraftsPreserved +=
        this.#host.frontendServices.drafts.listRecoverableDrafts({ moduleId: target }).length
      if (targetShort !== target) {
        totalDraftsPreserved +=
          this.#host.frontendServices.drafts.listRecoverableDrafts({ moduleId: targetShort }).length
      }
    }

    const reloadNotice =
      impact.reloadRequiredFor.length > 0
        ? `已停用 ${entry.displayName} 并清理活动订阅。以下 VS Code 静态声明在重载窗口前仍保持注册：${impact.reloadRequiredFor.join('、')}；打开相关文件时可手动选择内置文本编辑器 (vscode.openWith -> default)。`
        : `已停用 ${entry.displayName} 并清理活动订阅、键位与异步围栏，视图与菜单项已通过上下文键隐藏。`

    this.#pushAction({
      kind: 'info',
      moduleId: entry.moduleId,
      code: 'DISABLED',
      message: reloadNotice,
    })

    const snapshot = this.getSnapshot()
    this.#emitSnapshot()
    return {
      ok: true,
      action: 'disable',
      status: 'disabled',
      code: 'DISABLED',
      message: reloadNotice,
      moduleId: entry.moduleId,
      canonicalId: entry.canonicalId,
      affectedModules: Object.freeze(targetsToDisable),
      preservedDraftsCount: totalDraftsPreserved,
      cleanedSubscriptions,
      cancelledOperations,
      disableImpact: impact,
      reloadNotice,
      fallbackOpeners: impact.fallbackOpeners,
      snapshot,
    }
  }

  async retryModule(moduleId: string, trigger = 'manager:retry'): Promise<ManagerToggleResult> {
    const entry = this.getModule(moduleId)
    if (!entry) {
      throw new Error(`Unknown module: ${moduleId}`)
    }
    if (!entry.enabled) {
      const snapshot = this.getSnapshot()
      return {
        ok: false,
        action: 'retry',
        status: 'blocked',
        code: 'MODULE_DISABLED',
        message: `模块 ${entry.displayName} 当前处于停用状态，请先启用后再重试加载`,
        moduleId: entry.moduleId,
        canonicalId: entry.canonicalId,
        affectedModules: Object.freeze([]),
        preservedDraftsCount: 0,
        cleanedSubscriptions: 0,
        cancelledOperations: 0,
        snapshot,
      }
    }

    try {
      await this.#host.performRetryModule(entry.canonicalId, trigger)
      this.#pushAction({
        kind: 'info',
        moduleId: entry.moduleId,
        code: 'RETRIED',
        message: `模块 ${entry.displayName} 重试恢复成功`,
      })
      const snapshot = this.getSnapshot()
      this.#emitSnapshot()
      return {
        ok: true,
        action: 'retry',
        status: 'retried',
        code: 'RETRIED',
        message: `模块 ${entry.displayName} 已恢复并激活`,
        moduleId: entry.moduleId,
        canonicalId: entry.canonicalId,
        affectedModules: Object.freeze([entry.canonicalId]),
        preservedDraftsCount: 0,
        cleanedSubscriptions: 0,
        cancelledOperations: 0,
        snapshot,
      }
    } catch (err) {
      const cleanMsg = sanitizeServiceMessage(err instanceof Error ? err.message : String(err))
      this.#pushAction({
        kind: 'error',
        moduleId: entry.moduleId,
        code: 'RETRY_FAILED',
        message: `模块 ${entry.displayName} 重试失败：${cleanMsg}`,
      })
      const snapshot = this.getSnapshot()
      this.#emitSnapshot()
      return {
        ok: false,
        action: 'retry',
        status: 'failed',
        code: 'RETRY_FAILED',
        message: cleanMsg,
        moduleId: entry.moduleId,
        canonicalId: entry.canonicalId,
        affectedModules: Object.freeze([]),
        preservedDraftsCount: 0,
        cleanedSubscriptions: 0,
        cancelledOperations: 0,
        snapshot,
      }
    }
  }
}
