export type SubpluginBoundary = 'builtin' | 'dynamic'

export type DynamicCapability =
  | 'view.render'
  | 'selection.emit'
  | 'edit.propose'
  | 'proposal.emit'
  | 'task.observe'
  | 'ui.notify'

export type BuiltinOnlyCapability =
  | 'command.register'
  | 'command.override'
  | 'customEditor.register'
  | 'language.register'
  | 'workspace.fs'
  | 'service.export'
  | 'gateway.client'
  | 'storage.state'

export type SubpluginCapability = DynamicCapability | BuiltinOnlyCapability

export interface HostServiceRegistration<T = unknown> {
  readonly service: T
  readonly requiredCapability: SubpluginCapability
  readonly allowedBoundaries?: readonly SubpluginBoundary[]
}

export type FrontendServiceErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'FORBIDDEN'
  | 'OWNER_INACTIVE'
  | 'STALE_WORKSPACE'
  | 'STALE_DOCUMENT'
  | 'STALE_EPOCH'
  | 'STALE_VERSION'
  | 'STALE_FOCUS'
  | 'STALE_PANEL'
  | 'CANCELLED'
  | 'DISPOSED'
  | 'COMMAND_UNAVAILABLE'
  | 'SAVE_FAILED'
  | 'DRAFT_CORRUPT'

export type FrontendServicePhase =
  | 'bus'
  | 'fence'
  | 'draft'
  | 'keybinding'
  | 'module'
  | 'command'
  | 'type-editor'
  | 'document'

export interface FrontendServiceErrorOptions {
  readonly moduleId?: string
  readonly phase: FrontendServicePhase
  readonly path: string
  readonly message: string
  readonly cause?: unknown
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{4,}\b/gi,
  /\b(?:access[_-]?token|auth[_-]?token|admin[_-]?token|management[_-]?token|api[_-]?key|secret|password|passwd|credential|authorization|session[_-]?id|private[_-]?key)\s*[:=]\s*['"]?[^\s'",;}{)\]]+/gi,
  /\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|pat|xox[baprs])-[A-Za-z0-9_-]{6,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
]

export function sanitizeServiceMessage(raw: string): string {
  let clean = String(raw ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim()
  for (const pattern of SECRET_PATTERNS) {
    clean = clean.replace(pattern, '[REDACTED]')
  }
  if (clean.length > 240) {
    clean = clean.slice(0, 237) + '...'
  }
  return clean || '前端宿主服务错误'
}

export class FrontendServiceError extends Error {
  readonly code: FrontendServiceErrorCode
  readonly moduleId?: string
  readonly phase: FrontendServicePhase
  readonly path: string
  readonly details: Readonly<{
    readonly code: FrontendServiceErrorCode
    readonly phase: FrontendServicePhase
    readonly path: string
    readonly moduleId?: string
  }>

  constructor(code: FrontendServiceErrorCode, options: FrontendServiceErrorOptions) {
    const safe = sanitizeServiceMessage(options.message)
    const loc = options.moduleId ? `${options.moduleId}@${options.path}` : options.path
    super(`${safe} (${loc})`, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'FrontendServiceError'
    this.code = code
    this.moduleId = options.moduleId
    this.phase = options.phase
    this.path = options.path
    this.details = Object.freeze({
      code,
      phase: options.phase,
      path: options.path,
      ...(options.moduleId !== undefined ? { moduleId: options.moduleId } : {}),
    })
  }
}

export interface DisposableHandle {
  dispose(): void
}

export interface WorkspaceInput {
  readonly workspaceId: string
  readonly workspaceRoot: string
  readonly vaultRoot?: string
  readonly endpoint?: string
  readonly label?: string
}

export interface WorkspaceSnapshot {
  readonly workspaceId: string
  readonly workspaceRoot: string
  readonly vaultRoot?: string
  readonly endpoint?: string
  readonly label?: string
  readonly epoch: number
}

export interface DocumentIdentityInput {
  readonly workspaceId?: string
  readonly uri?: string
  readonly fsPath?: string
  readonly scheme?: string
  readonly query?: string
}

export interface DocumentOpenInput extends DocumentIdentityInput {
  readonly viewType?: string
  readonly languageId?: string
  readonly content?: string
  readonly revision?: string
  readonly ownerModuleId?: string
  readonly activate?: boolean
}

export interface DocumentSnapshot {
  readonly docKey: string
  readonly workspaceId: string
  readonly uri: string
  readonly fsPath: string
  readonly scheme: string
  readonly query: string
  readonly fileName: string
  readonly viewType: string
  readonly languageId: string
  readonly version: number
  readonly revision: string
  readonly dirty: boolean
  readonly content: string
  readonly ownerModuleId?: string
  readonly lastSaveError?: string
}

export type SelectionKind =
  | 'none'
  | 'text'
  | 'node'
  | 'cell'
  | 'atom'
  | 'type'
  | 'pdf-annotation'
  | 'custom'

export interface SelectionInput {
  readonly docKey?: string
  readonly kind: SelectionKind
  readonly itemIds?: readonly string[]
  readonly primaryId?: string
  readonly range?: Readonly<{
    readonly startLine: number
    readonly startChar: number
    readonly endLine: number
    readonly endChar: number
  }>
  readonly cell?: Readonly<{
    readonly rowId: string
    readonly colId: string
  }>
  readonly typeId?: string
  readonly role?: string
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface SelectionSnapshot {
  readonly workspaceId: string
  readonly workspaceEpoch: number
  readonly docKey: string
  readonly docVersion: number
  readonly activeEpoch: number
  readonly selectionEpoch: number
  readonly kind: SelectionKind
  readonly itemIds: readonly string[]
  readonly primaryId?: string
  readonly range?: Readonly<{
    readonly startLine: number
    readonly startChar: number
    readonly endLine: number
    readonly endChar: number
  }>
  readonly cell?: Readonly<{
    readonly rowId: string
    readonly colId: string
  }>
  readonly typeId?: string
  readonly role?: string
  readonly metadata?: Readonly<Record<string, unknown>>
}

export type FocusTarget =
  | 'none'
  | 'editor'
  | 'webview'
  | 'webview-canvas'
  | 'input'
  | 'textarea'
  | 'contenteditable'
  | 'table-cell-editing'
  | 'table-cell-nav'
  | 'sidebar'
  | 'terminal'

export interface FocusInput {
  readonly target: FocusTarget
  readonly panelId?: string
  readonly docKey?: string
  readonly isComposing?: boolean
  readonly unikeysMode?: 'normal' | 'insert' | 'disabled'
  readonly activeViewType?: string
}

export interface FocusSnapshot {
  readonly target: FocusTarget
  readonly panelId?: string
  readonly docKey?: string
  readonly isComposing: boolean
  readonly unikeysMode: 'normal' | 'insert' | 'disabled'
  readonly activeViewType?: string
  readonly focusEpoch: number
}

export interface PanelOpenInput {
  readonly panelId: string
  readonly viewType: string
  readonly ownerModuleId: string
  readonly docKey?: string
  readonly visible?: boolean
  readonly active?: boolean
}

export interface PanelSnapshot {
  readonly panelId: string
  readonly viewType: string
  readonly ownerModuleId: string
  readonly workspaceId: string
  readonly workspaceEpoch: number
  readonly docKey?: string
  readonly docVersion?: number
  readonly docRevision?: string
  readonly generation: number
  readonly visible: boolean
  readonly active: boolean
  readonly disposed: boolean
}

export interface PanelRestoreResult {
  readonly panel: PanelSnapshot
  readonly needsResync: boolean
  readonly reasons: readonly string[]
  readonly hasUnsavedDraft: boolean
}

export type FenceRejectionReason =
  | 'CANCELLED'
  | 'DISPOSED'
  | 'OWNER_INACTIVE'
  | 'STALE_WORKSPACE'
  | 'STALE_DOCUMENT'
  | 'STALE_EPOCH'
  | 'STALE_VERSION'
  | 'STALE_PANEL'
  | 'STALE_FOCUS'

export interface FenceToken {
  readonly requestId: string
  readonly moduleId: string
  readonly workspaceId: string
  readonly workspaceEpoch: number
  readonly docKey?: string
  readonly docVersion?: number
  readonly activeEpoch: number
  readonly panelId?: string
  readonly panelGeneration?: number
  readonly focusTarget?: FocusTarget
  readonly focusEpoch?: number
  readonly selectionEpoch: number
  readonly signal: AbortSignal
  readonly createdAt: number
}

export interface FenceCheckOptions {
  readonly requireActiveDocument?: boolean
  readonly requireActivePanel?: boolean
  readonly requireVisiblePanel?: boolean
  readonly requireSameFocus?: boolean
  readonly requireSameSelection?: boolean
}

export interface FenceDecision {
  readonly accepted: boolean
  readonly reason?: FenceRejectionReason
  readonly message?: string
}

export interface DraftScope {
  readonly workspaceId: string
  readonly docKey: string
  readonly moduleId: string
  readonly kind?: string
}

export interface DraftRecord<T = unknown> {
  readonly schemaVersion: 1
  readonly scopeKey: string
  readonly workspaceId: string
  readonly docKey: string
  readonly moduleId: string
  readonly kind: string
  readonly draftVersion: number
  readonly baseDocVersion?: number
  readonly baseRevision?: string
  readonly contentDigest: string
  readonly updatedAt: string
  readonly payload: T
  readonly lastSaveError?: string
}

export type ModuleLifecycleState =
  | 'registered'
  | 'activating'
  | 'active'
  | 'disabled'
  | 'failed'

export interface StaticContributionLimitation {
  readonly kind: 'command' | 'menu' | 'keybinding' | 'customEditor' | 'language' | 'grammar'
  readonly id: string
  readonly note: string
}

export interface ModuleManifestDescriptor {
  readonly id: string
  readonly displayName?: string
  readonly version: string
  readonly boundary: SubpluginBoundary
  readonly dependencies?: Readonly<Record<string, string>>
  readonly capabilities: readonly SubpluginCapability[]
  readonly optionalCapabilities?: readonly SubpluginCapability[]
  readonly grantedOptionalCapabilities?: readonly SubpluginCapability[]
  readonly degradedOptionalCapabilities?: readonly SubpluginCapability[]
  readonly activationTriggers?: readonly string[]
  readonly staticLimitations?: readonly StaticContributionLimitation[]
}

export interface ModuleRuntimeSnapshot {
  readonly id: string
  readonly displayName: string
  readonly version: string
  readonly boundary: SubpluginBoundary
  readonly state: ModuleLifecycleState
  readonly enabled: boolean
  readonly dependencies: Readonly<Record<string, string>>
  readonly capabilities: readonly SubpluginCapability[]
  readonly optionalCapabilities: readonly SubpluginCapability[]
  readonly grantedOptionalCapabilities: readonly SubpluginCapability[]
  readonly degradedOptionalCapabilities: readonly SubpluginCapability[]
  readonly activationTriggers: readonly string[]
  readonly staticLimitations: readonly StaticContributionLimitation[]
  readonly activeListeners: number
  readonly registeredCommands: number
  readonly registeredKeybindings: number
  readonly activePanels: number
}

export interface DisableImpactReport {
  readonly moduleId: string
  readonly state: ModuleLifecycleState
  readonly activeListeners: number
  readonly registeredCommands: number
  readonly registeredKeybindings: number
  readonly activePanels: number
  readonly dirtyDocuments: readonly string[]
  readonly recoverableDrafts: number
  readonly inflightOperations: number
  readonly activeDependents: readonly string[]
  readonly staticLimitations: readonly StaticContributionLimitation[]
}

export interface CommandRegistrationInput {
  readonly id: string
  readonly ownerModuleId: string
  readonly requiredCapability?: SubpluginCapability
  readonly allowDynamicCallers?: boolean
  readonly handler: (...args: unknown[]) => unknown | Promise<unknown>
  readonly fallbackHandler?: (reason: string, ...args: unknown[]) => unknown | Promise<unknown>
}

export interface CommandForwardResult<T = unknown> {
  readonly ok: boolean
  readonly commandId: string
  readonly targetModuleId?: string
  readonly usedFallback: boolean
  readonly value?: T
  readonly error?: FrontendServiceError
}

export type KeyLayer =
  | 'ime'
  | 'terminal'
  | 'input'
  | 'table-cell-editing'
  | 'table-cell-nav'
  | 'module'

export interface KeyPressInput {
  readonly key: string
  readonly code?: string
  readonly ctrl?: boolean
  readonly meta?: boolean
  readonly alt?: boolean
  readonly shift?: boolean
}

export interface KeybindingContext {
  readonly panelId?: string
  readonly docKey?: string
  readonly focusTarget: FocusTarget
  readonly isComposing: boolean
  readonly unikeysMode: 'normal' | 'insert' | 'disabled'
  readonly activeViewType?: string
  readonly activeModuleId?: string
  readonly customContexts?: Readonly<Record<string, boolean | string | number>>
}

export interface KeybindingRegistrationInput {
  readonly id: string
  readonly ownerModuleId: string
  readonly key: string
  readonly priority?: number
  readonly allowInInput?: boolean
  readonly allowInTableEditing?: boolean
  readonly when?: (ctx: KeybindingContext) => boolean
  readonly commandId?: string
  readonly handler: (ctx: KeybindingContext, key: KeyPressInput) => boolean | void | Promise<boolean | void>
}

export interface KeyResolutionResult {
  readonly handled: boolean
  readonly layer: KeyLayer | 'passthrough'
  readonly bindingId?: string
  readonly ownerModuleId?: string
  readonly commandId?: string
  readonly action?: string
  readonly reason: string
}

export type TypeValueConstraint = 'text' | 'integer' | 'number' | 'date' | 'boolean' | 'null'

export interface TypeSlot {
  readonly role: string
  readonly label?: string
  readonly targetType?: string
  readonly valueType?: TypeValueConstraint
  readonly multiplicity?: 'one' | 'many' | 'optional'
}

export interface TypeSchema {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly slots: readonly TypeSlot[]
  readonly component?: Readonly<{ readonly id: string; readonly version: string }> | null
  readonly template?: unknown
}

export interface TypeCatalogSnapshot {
  readonly workspaceId: string
  readonly endpoint: string
  readonly filePath: string
  readonly types: readonly TypeSchema[]
  readonly revisions: Readonly<Record<string, string>>
  readonly pending: readonly string[]
  readonly diagnostics: Readonly<Record<string, string>>
  readonly providerMode: 'shared-gateway' | 'local-fallback'
}

export interface SharedTypeSaveReceipt {
  readonly status: 'saved' | 'pending' | 'conflict'
  readonly workspaceId: string
  readonly endpoint: string
  readonly typeId: string
  readonly requestId: string
  readonly generation: number
  readonly revision: string
  readonly catalog: TypeCatalogSnapshot
  readonly compileMessage?: string
  readonly message?: string
}

export interface SharedTypeBackend {
  getCatalog(workspaceId: string, endpoint: string): Promise<TypeCatalogSnapshot>
  saveType(params: {
    readonly workspaceId: string
    readonly endpoint: string
    readonly typeId: string
    readonly requestId: string
    readonly generation: number
    readonly revision: string
    readonly type?: TypeSchema
    readonly retry?: boolean
  }): Promise<SharedTypeSaveReceipt>
}
