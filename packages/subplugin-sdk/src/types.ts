import type { SubpluginError } from './errors.js'

export const FRONTEND_SDK_API_VERSION = 1 as const
export const FRONTEND_SDK_API_SEMVER = '1.0.0' as const

export type SubpluginBoundary = 'builtin' | 'dynamic'

export const DYNAMIC_CAPABILITIES = Object.freeze([
  'view.render',
  'selection.emit',
  'edit.propose',
  'proposal.emit',
  'task.observe',
  'ui.notify',
] as const)

export const BUILTIN_ONLY_CAPABILITIES = Object.freeze([
  'command.register',
  'command.override',
  'customEditor.register',
  'language.register',
  'workspace.fs',
  'service.export',
  'gateway.client',
  'storage.state',
] as const)

export const BUILTIN_CAPABILITIES = Object.freeze([
  ...DYNAMIC_CAPABILITIES,
  ...BUILTIN_ONLY_CAPABILITIES,
] as const)

export const FORBIDDEN_CAPABILITIES = Object.freeze([
  'local-admin',
  'admin.session',
  'backend.engine',
  'engine.host',
  'cordis.root',
  'secrets.read',
  'credentials.read',
  'process.exec',
  'shell.exec',
] as const)

export type DynamicCapability = (typeof DYNAMIC_CAPABILITIES)[number]
export type BuiltinOnlyCapability = (typeof BUILTIN_ONLY_CAPABILITIES)[number]
export type SubpluginCapability = DynamicCapability | BuiltinOnlyCapability
export type ForbiddenCapability = (typeof FORBIDDEN_CAPABILITIES)[number]

export type ActivationTrigger =
  | `command:${string}`
  | `view:${string}`
  | `customEditor:${string}`
  | `language:${string}`
  | `event:${string}`
  | 'explicit'

export type ContributionKind = 'command' | 'view' | 'customEditor' | 'language' | 'event'

export type ContributionHandler = (...args: unknown[]) => unknown

export interface ContributionInfo {
  readonly kind: ContributionKind
  readonly id: string
  readonly subpluginId: string
}

export type DisposableLike =
  | (() => void | Promise<void>)
  | { dispose(): void | Promise<void> }

export type SubpluginState =
  | 'registered'
  | 'activating'
  | 'active'
  | 'deactivating'
  | 'failed'
  | 'deactivated'

export interface SubpluginManifest {
  readonly schemaVersion: 1
  readonly id: string
  readonly version: string
  readonly apiVersion: number | string
  readonly boundary: SubpluginBoundary
  readonly dependencies: Readonly<Record<string, string>>
  readonly capabilities: readonly SubpluginCapability[]
  readonly optionalCapabilities: readonly SubpluginCapability[]
  readonly resourceRoot: string
  readonly activationTriggers: readonly ActivationTrigger[]
  readonly sha256?: string
}

export interface SubpluginManifestInput {
  schemaVersion: 1
  id: string
  version: string
  apiVersion: number | string
  boundary: SubpluginBoundary
  dependencies: Record<string, string>
  capabilities: readonly SubpluginCapability[]
  optionalCapabilities?: readonly SubpluginCapability[]
  resourceRoot: string
  activationTriggers: readonly ActivationTrigger[]
  sha256?: string
}

export interface SubpluginApi {
  readonly id: string
  readonly boundary: SubpluginBoundary
  readonly apiVersion: number
  readonly resourceRoot: string
  readonly signal: AbortSignal
  readonly grantedOptionalCapabilities: readonly SubpluginCapability[]
  resolveResource(relPath: string): string
  registerDisposable(disposable: DisposableLike): void
  onDispose(cleanup: () => void | Promise<void>): void
  registerContribution(kind: ContributionKind, id: string, handler: ContributionHandler): void
  provide<T>(serviceValue: T): void
  service<T = unknown>(depId: string): T
  hostService<T = unknown>(name: string): T
}

export interface SubpluginModule {
  readonly setup: (api: SubpluginApi) => void | Promise<void>
  readonly source?: string | Uint8Array
}

export interface SubpluginDescriptor {
  readonly manifest: SubpluginManifestInput | SubpluginManifest
  readonly load: () => Promise<SubpluginModule>
}

export interface SubpluginLoadStats {
  readonly id: string
  readonly state: SubpluginState
  readonly loadCount: number
  readonly setupCount: number
  readonly disposeCount: number
  readonly grantedOptionalCapabilities: readonly SubpluginCapability[]
  readonly degradedOptionalCapabilities: readonly SubpluginCapability[]
  readonly lastError?: SubpluginError
}

export interface HostServiceRegistration<T = unknown> {
  readonly service: T
  readonly requiredCapability: SubpluginCapability
  readonly allowedBoundaries?: readonly SubpluginBoundary[]
}

export type CapabilityPolicy =
  | readonly SubpluginCapability[]
  | ((manifest: SubpluginManifest) => readonly SubpluginCapability[])

export interface FrontendHostOptions {
  readonly apiVersion?: number | string
  readonly resourceBaseDir?: string
  readonly dynamicResourceBaseDir?: string
  readonly hostServices?: Readonly<Record<string, HostServiceRegistration>>
  readonly capabilityPolicy?: CapabilityPolicy
  readonly allowDynamicProvide?: boolean
  readonly allowBuiltinDependOnDynamic?: boolean
}

export interface ValidateManifestOptions {
  readonly hostApiVersion?: number | string
}

export interface PlanGraphOptions {
  readonly hostApiVersion?: number | string
  readonly allowBuiltinDependOnDynamic?: boolean
}

export interface DeactivateOptions {
  readonly cascade?: boolean
}

export interface FrontendHost {
  readonly apiVersion: number
  readonly resourceBaseDir: string
  register(descriptor: SubpluginDescriptor): SubpluginManifest
  plan(targetIds?: readonly string[]): readonly SubpluginManifest[]
  activate(id: string): Promise<void>
  trigger(trigger: string): Promise<readonly string[]>
  deactivate(id: string, options?: DeactivateOptions): Promise<readonly string[]>
  isActive(id: string): boolean
  getState(id: string): SubpluginState
  listRegistered(): readonly SubpluginManifest[]
  listActive(): readonly SubpluginManifest[]
  getLoadStats(id: string): SubpluginLoadStats
  listContributions(kind?: ContributionKind): readonly ContributionInfo[]
  invokeContribution<T = unknown>(kind: ContributionKind, id: string, ...args: unknown[]): Promise<T>
  dispose(): Promise<void>
}
