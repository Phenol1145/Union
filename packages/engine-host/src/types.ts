import type { OperationDefinition, OperationRequest, PackageManifest, Permission } from '@uni/platform-contracts'

export type EngineId = 'unidataengine' | 'uniflowengine'

export interface OperationContext {
  readonly userId: string
  readonly traceId: string
  readonly workspaceId?: string
  readonly taskId?: string
  readonly idempotencyKey?: string
  readonly signal: AbortSignal
  call(request: OperationRequest, permissions: readonly Permission[]): Promise<unknown>
  publish(event: unknown): unknown
}

export type OperationHandler = (
  operation: OperationDefinition, params: Record<string, unknown>, context: OperationContext,
) => unknown

export interface Gateway {
  register(manifest: PackageManifest, handler: OperationHandler): () => void
}

export interface PluginApi {
  readonly hostId: EngineId
  readonly signal: AbortSignal
  provide(value: unknown): void
  service(packageId: string): unknown
  onDispose(cleanup: () => unknown): void
}

export interface EnginePlugin {
  manifest: PackageManifest
  setup(api: PluginApi): void | OperationHandler | Promise<void | OperationHandler>
}

export interface HostOptions {
  id: EngineId
  gateway: Gateway
  /** Manifests from an independent host-controlled approval source. */
  approved: readonly PackageManifest[]
  platform?: string
  version?: string
  drainTimeoutMs?: number
}

export interface EngineHost {
  readonly id: EngineId
  start(plugins?: readonly EnginePlugin[]): Promise<void>
  mount(plugins: readonly EnginePlugin[]): Promise<void>
  unload(id: string): Promise<void>
  reload(plugin: EnginePlugin): Promise<void>
  stop(): Promise<void>
  list(): PackageManifest[]
}
