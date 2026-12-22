import type { UniMcpPolicyConfig } from '../../../../../packages/uni-mcp/dist/policy.js'
import {
  createWorkbenchBusinessSession,
  type WorkbenchBusinessSession,
} from '@/services/workbenchSession'
import {
  createWorkbenchHostServices,
  type WorkbenchHostServicesBundle,
} from '../../adapters/hostServices'
import { createStandaloneWorkbenchHost } from '../../adapters/standaloneHost'
import type { FrontendHost, SubpluginModule } from '../../adapters/types'
import {
  AuthorizationGrantLedger,
  assertNoManagementOrSecretBypass,
  type AgentExecutionPermission,
  type AuditLogEntry,
  type AuthorizationGrant,
} from './security'
import { UniIdentityWorkbenchAdapter, type IdentityUiSnapshot } from './uniidentity'
import { UniSkillsWorkbenchAdapter, type SkillsUiSnapshot } from './uniskills'
import {
  UniAgentsWorkbenchAdapter,
  type AgentGatewayDispatchFn,
  type AgentsUiSnapshot,
} from './uniagents'
import {
  UniMcpWorkbenchAdapter,
  type McpGatewayBridgeFn,
  type McpUiSnapshot,
} from './unimcp'

export interface AgentsBatchUiSnapshot {
  readonly batchId: '132'
  readonly workspaceId: string
  readonly activeIdentityId: string | null
  readonly generation: number
  readonly startupCredentialProbes: number
  readonly managementUiRequired: false
  readonly modules: {
    readonly uniidentity: IdentityUiSnapshot
    readonly uniskills: SkillsUiSnapshot
    readonly uniagents: AgentsUiSnapshot
    readonly unimcp: McpUiSnapshot
  }
  readonly activeGrants: readonly AuthorizationGrant[]
  readonly auditLogs: readonly AuditLogEntry[]
}

export interface AgentsBatchDiagnosticsExport {
  readonly snapshot: AgentsBatchUiSnapshot
  readonly sessionSnapshot: ReturnType<WorkbenchBusinessSession['toViewSnapshot']> | null
  readonly logs: readonly AuditLogEntry[]
}

export interface AuthorizeBatchInput {
  readonly workspaceId?: string
  readonly identityId: string
  readonly explicitUserConsent: boolean
  readonly permissions: readonly AgentExecutionPermission[]
  readonly allowedSkills?: readonly string[]
  readonly allowedNamespaces?: readonly string[]
  readonly deniedTools?: readonly string[]
  readonly readOnly?: boolean
  readonly ttlMs?: number
  readonly reason?: string
}

export interface CreateAgentsBatchRuntimeOptions {
  readonly workspaceId?: string
  readonly services?: WorkbenchHostServicesBundle
  readonly businessSession?: WorkbenchBusinessSession
  readonly mcpPolicy?: UniMcpPolicyConfig
  readonly gatewayDispatchFn?: AgentGatewayDispatchFn
  readonly mcpGatewayBridgeFn?: McpGatewayBridgeFn
  readonly nowFn?: () => number
  readonly [key: string]: unknown
}

export interface AgentsWorkbenchBatchRuntime {
  readonly ledger: AuthorizationGrantLedger
  readonly services: WorkbenchHostServicesBundle
  readonly businessSession: WorkbenchBusinessSession
  readonly uniidentity: UniIdentityWorkbenchAdapter
  readonly uniskills: UniSkillsWorkbenchAdapter
  readonly uniagents: UniAgentsWorkbenchAdapter
  readonly unimcp: UniMcpWorkbenchAdapter
  authorize(input: AuthorizeBatchInput): AuthorizationGrant
  revokeGrant(grantId: string, reason?: string): boolean
  revokeSession(reason?: string): number
  switchWorkspace(nextWorkspaceId: string): void
  switchIdentity(nextIdentityId: string | null): void
  getUiSnapshot(): AgentsBatchUiSnapshot
  exportDiagnostics(): AgentsBatchDiagnosticsExport
  createSubpluginModules(): Readonly<Record<'uniidentity' | 'uniskills' | 'uniagents' | 'unimcp', SubpluginModule>>
  registerIntoHost(host?: FrontendHost): FrontendHost
  dispose(): Promise<void>
}

export function createAgentsWorkbenchBatchRuntime(
  options: CreateAgentsBatchRuntimeOptions = {},
): AgentsWorkbenchBatchRuntime {
  assertNoManagementOrSecretBypass(options as Record<string, unknown>, 'agents-batch')

  const workspaceId = (options.workspaceId ?? 'ws-local-default').trim() || 'ws-local-default'
  const ledger = new AuthorizationGrantLedger({
    workspaceId,
    nowFn: options.nowFn,
  })

  const services = options.services ?? createWorkbenchHostServices({ activeWorkspaceId: workspaceId })
  const businessSession = options.businessSession ?? createWorkbenchBusinessSession({ workspaceId })

  const uniidentity = new UniIdentityWorkbenchAdapter({
    ledger,
    services,
  })
  const uniskills = new UniSkillsWorkbenchAdapter({
    ledger,
    services,
  })
  const uniagents = new UniAgentsWorkbenchAdapter({
    ledger,
    skillsAdapter: uniskills,
    services,
    businessSession,
    gatewayDispatchFn: options.gatewayDispatchFn,
  })
  const unimcp = new UniMcpWorkbenchAdapter({
    ledger,
    services,
    policy: options.mcpPolicy,
    gatewayBridgeFn: options.mcpGatewayBridgeFn,
  })

  function authorize(input: AuthorizeBatchInput): AuthorizationGrant {
    return ledger.grantAuthorization({
      ...input,
      workspaceId: input.workspaceId ?? ledger.getActiveScope().workspaceId,
    })
  }

  function revokeGrant(grantId: string, reason?: string): boolean {
    return ledger.revokeGrant(grantId, reason)
  }

  function revokeSession(reason = '用户撤回工作台会话授权'): number {
    const count = ledger.revokeAllActiveGrants(reason)
    businessSession.revoke(reason)
    return count
  }

  function switchWorkspace(nextWorkspaceId: string): void {
    const switched = ledger.switchWorkspace(nextWorkspaceId)
    uniidentity.seedDefaultSyntheticIdentities(switched.workspaceId)
    businessSession.switchWorkspace({ workspaceId: switched.workspaceId, persist: false })
  }

  function switchIdentity(nextIdentityId: string | null): void {
    if (nextIdentityId === null) {
      ledger.switchIdentity(null)
      return
    }
    uniidentity.selectIdentity(nextIdentityId)
  }

  function getUiSnapshot(): AgentsBatchUiSnapshot {
    const scope = ledger.getActiveScope()
    const snapshot: AgentsBatchUiSnapshot = {
      batchId: '132',
      workspaceId: scope.workspaceId,
      activeIdentityId: scope.identityId,
      generation: scope.generation,
      startupCredentialProbes: ledger.getStartupCredentialProbes(),
      managementUiRequired: false,
      modules: {
        uniidentity: uniidentity.getUiSnapshot(scope.workspaceId),
        uniskills: uniskills.getUiSnapshot(scope.workspaceId),
        uniagents: uniagents.getUiSnapshot(scope.workspaceId),
        unimcp: unimcp.getUiSnapshot(scope.workspaceId),
      },
      activeGrants: ledger.listGrants(scope.workspaceId).filter(g => g.revokedAt === null),
      auditLogs: ledger.getAuditLogs(50),
    }
    return ledger.sanitizeValue(Object.freeze(snapshot))
  }

  function exportDiagnostics(): AgentsBatchDiagnosticsExport {
    const snapshot = getUiSnapshot()
    const sessionSnapshot = ledger.sanitizeValue(businessSession.toViewSnapshot())
    const logs = ledger.getAuditLogs(200)
    return ledger.sanitizeValue(
      Object.freeze({
        snapshot,
        sessionSnapshot,
        logs,
      }),
    )
  }

  function createSubpluginModules(): Readonly<
    Record<'uniidentity' | 'uniskills' | 'uniagents' | 'unimcp', SubpluginModule>
  > {
    const uniidentityModule: SubpluginModule = {
      setup(api) {
        api.registerContribution('command', 'uniidentity.open', () => uniidentity.getUiSnapshot())
        api.registerContribution('command', 'uniidentity.select', (identityId: unknown) =>
          uniidentity.selectIdentity(String(identityId ?? '')),
        )
        api.registerContribution('command', 'uniidentity.compose', (identityId: unknown) =>
          uniidentity.composeIdentityPrompt(String(identityId ?? '')),
        )
        api.registerContribution('view', 'uniidentity.main', () => uniidentity.getUiSnapshot())
      },
    }

    const uniskillsModule: SubpluginModule = {
      setup(api) {
        api.registerContribution('command', 'uniskills.open', () => uniskills.getUiSnapshot())
        api.registerContribution('command', 'uniskills.order', (ids: unknown) =>
          uniskills.orderSkills(Array.isArray(ids) ? ids.map(String) : []),
        )
        api.registerContribution('view', 'uniskills.main', () => uniskills.getUiSnapshot())
      },
    }

    const uniagentsModule: SubpluginModule = {
      setup(api) {
        api.registerContribution('command', 'uniagents.open', () => uniagents.getUiSnapshot())
        api.registerContribution('command', 'uniagents.dispatch', (req: unknown) =>
          uniagents.dispatchTask((req ?? {}) as Parameters<UniAgentsWorkbenchAdapter['dispatchTask']>[0]),
        )
        api.registerContribution('view', 'uniagents.main', () => uniagents.getUiSnapshot())
      },
    }

    const unimcpModule: SubpluginModule = {
      setup(api) {
        api.registerContribution('command', 'unimcp.open', () => unimcp.getUiSnapshot())
        api.registerContribution('command', 'unimcp.callTool', (req: unknown) =>
          unimcp.authorizeAndCallTool(
            (req ?? {}) as Parameters<UniMcpWorkbenchAdapter['authorizeAndCallTool']>[0],
          ),
        )
        api.registerContribution('view', 'unimcp.main', () => unimcp.getUiSnapshot())
      },
    }

    return Object.freeze({
      uniidentity: uniidentityModule,
      uniskills: uniskillsModule,
      uniagents: uniagentsModule,
      unimcp: unimcpModule,
    })
  }

  function registerIntoHost(existingHost?: FrontendHost): FrontendHost {
    const host =
      existingHost ??
      createStandaloneWorkbenchHost({
        hostServices: services.toSubpluginHostServices(),
      })

    const mods = createSubpluginModules()
    const entries = services.capabilities.listBusinessEntries()
    const targetIds: Array<'uniidentity' | 'uniskills' | 'uniagents' | 'unimcp'> = [
      'uniidentity',
      'uniskills',
      'uniagents',
      'unimcp',
    ]

    for (const moduleId of targetIds) {
      const entry = entries.find(e => e.moduleId === moduleId)
      if (!entry) continue
      host.register({
        manifest: entry.manifest,
        load: async () => mods[moduleId],
      })
    }

    return host
  }

  async function dispose(): Promise<void> {
    ledger.revokeAllActiveGrants('工作台运行时已关闭')
    businessSession.logout('工作台运行时已关闭')
    services.dispose()
  }

  return Object.freeze({
    ledger,
    services,
    businessSession,
    uniidentity,
    uniskills,
    uniagents,
    unimcp,
    authorize,
    revokeGrant,
    revokeSession,
    switchWorkspace,
    switchIdentity,
    getUiSnapshot,
    exportDiagnostics,
    createSubpluginModules,
    registerIntoHost,
    dispose,
  })
}
