import {
  GatewaySessionBridge,
  type OperationCapabilitySpec,
  type SessionPermission,
  type WebviewSessionSnapshot,
} from '@uni/gateway-client'
import type { HostServiceRegistration } from '../services/types.js'
import { normalizeModuleId } from './migrationHooks.js'

export interface OpenModuleSessionInput {
  readonly moduleId: string
  readonly workspaceId: string
  readonly userId?: string
  readonly taskId?: string
  readonly serverUrl?: string
  readonly gatewayUrl?: string
  readonly grants?: Readonly<Record<string, readonly SessionPermission[]>> | readonly string[]
  readonly operations?: readonly OperationCapabilitySpec[]
}

/**
 * #82 (OPEN-2.b) UniGateway business session bridge wrapped behind a capability-gated
 * `@uni/subplugin-sdk` host service (`requiredCapability: 'gateway.client'`, `builtin` only).
 *
 * IMPORTANT:
 * - Zero bridges are instantiated on empty-window startup.
 * - Exposes ONLY sanitized method/property names (no forbidden admin/engine/secret keys)
 *   so `@uni/subplugin-sdk`'s `validateHostServices` guard passes cleanly.
 */
export function createSessionBridgeHostService(options: {
  readonly resolveEndpoint?: (moduleShortId: string) => string | undefined
  readonly fetchFn?: typeof fetch
}): {
  readonly registration: HostServiceRegistration
  invalidateWorkspace(workspaceId: string, reason?: string): void
  disposeModule(moduleId: string): void
  disposeAll(): void
  getActiveBridgeCount(): number
} {
  const bridges = new Map<string, GatewaySessionBridge>()

  const getKey = (userId: string, workspaceId: string, shortId: string): string =>
    `${userId}::${workspaceId}::${shortId}`

  const getOrCreateBridge = (input: OpenModuleSessionInput): GatewaySessionBridge => {
    const { shortId } = normalizeModuleId(input.moduleId)
    const userId = (input.userId || 'local-user').trim()
    const workspaceId = input.workspaceId.trim()
    const key = getKey(userId, workspaceId, shortId)

    const existing = bridges.get(key)
    if (existing) {
      return existing
    }

    const configuredServerUrl =
      input.serverUrl ?? options.resolveEndpoint?.(shortId) ?? 'auto'

    const bridge = new GatewaySessionBridge({
      entry: 'vscode',
      scope: {
        userId,
        workspaceId,
        moduleId: shortId,
        ...(input.taskId ? { taskId: input.taskId } : {}),
      },
      gatewayUrl: input.gatewayUrl,
      serverUrl: configuredServerUrl,
      grants: input.grants,
      operations: input.operations,
      fetchFn: options.fetchFn,
    })
    bridges.set(key, bridge)
    return bridge
  }

  const serviceFacade = Object.freeze({
    openSession(input: OpenModuleSessionInput): WebviewSessionSnapshot {
      const bridge = getOrCreateBridge(input)
      return bridge.toWebviewSnapshot()
    },
    getSnapshot(moduleId: string, workspaceId: string, userId = 'local-user'): WebviewSessionSnapshot | undefined {
      const { shortId } = normalizeModuleId(moduleId)
      const bridge = bridges.get(getKey(userId, workspaceId, shortId))
      return bridge?.toWebviewSnapshot()
    },
    revokeModuleSession(moduleId: string, workspaceId: string, userId = 'local-user', reason?: string): boolean {
      const { shortId } = normalizeModuleId(moduleId)
      const key = getKey(userId, workspaceId, shortId)
      const bridge = bridges.get(key)
      if (!bridge) return false
      bridge.revoke(reason)
      bridges.delete(key)
      return true
    },
  })

  const registration: HostServiceRegistration = Object.freeze({
    requiredCapability: 'gateway.client',
    allowedBoundaries: ['builtin'] as const,
    service: serviceFacade,
  })

  return {
    registration,
    invalidateWorkspace(workspaceId: string, reason = '工作区已切换'): void {
      for (const [key, bridge] of [...bridges.entries()]) {
        if (key.includes(`::${workspaceId}::`)) {
          bridge.revoke(reason)
          bridge.dispose()
          bridges.delete(key)
        }
      }
    },
    disposeModule(moduleId: string): void {
      const { shortId } = normalizeModuleId(moduleId)
      for (const [key, bridge] of [...bridges.entries()]) {
        if (key.endsWith(`::${shortId}`)) {
          bridge.dispose()
          bridges.delete(key)
        }
      }
    },
    disposeAll(): void {
      for (const bridge of bridges.values()) {
        bridge.dispose()
      }
      bridges.clear()
    },
    getActiveBridgeCount(): number {
      return bridges.size
    },
  }
}
