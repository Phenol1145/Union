import {
  AgentCoordinator,
  AgentTaskManager,
  CommunicationMemoryEngine,
  EntityEngine,
  PiAgentCoreRuntime,
  TelemetryCollector,
  type AgentEntityInstance,
  type AgentTaskRecord,
  type AgentTypeDeclaration,
  type GlobalTelemetryStats,
  type WorkerType,
} from '../../../../../packages/uniagents/dist/src/index.js'
import type { WorkbenchBusinessSession } from '@/services/workbenchSession'
import type { WorkbenchHostServicesBundle } from '../../adapters/hostServices'
import {
  AgentsBatchError,
  AuthorizationGrantLedger,
  assertNoManagementOrSecretBypass,
  sanitizeAgentsText,
} from './security'
import type { UniSkillsWorkbenchAdapter } from './uniskills'

export interface AgentTaskDispatchInput {
  readonly worker: WorkerType
  readonly objective: string
  readonly agentTypeName?: string
  readonly modelOverrides?: Partial<AgentTypeDeclaration['model']>
  readonly allowedSkills?: readonly string[]
  readonly enabledExtensions?: readonly string[]
  readonly contextPointers?: readonly string[]
  readonly grantId?: string | null
  readonly workspaceId?: string
  readonly identityId?: string
  readonly blocking?: boolean
  readonly operationId?: string
  readonly [key: string]: unknown
}

export interface AgentTaskReceipt {
  readonly receiptId: string
  readonly taskId: string
  readonly taskPointer: string
  readonly operationId: string
  readonly workspaceId: string
  readonly identityId: string
  readonly grantId: string
  readonly generation: number
  readonly agentId: string
  readonly agentTypeName: string
  readonly worker: WorkerType
  readonly model: AgentTypeDeclaration['model']
  readonly status: AgentTaskRecord['status']
  readonly summary: string
  readonly outputPointers: readonly string[]
  readonly routedVia: 'workbench-local-runtime' | 'gateway-business-session'
  readonly createdAt: number
}

export interface AgentsUiSnapshot {
  readonly moduleId: 'uniagents'
  readonly workspaceId: string
  readonly activeIdentityId: string | null
  readonly startupCredentialProbes: number
  readonly managementUiRequired: false
  readonly agentTypes: readonly AgentTypeDeclaration[]
  readonly telemetry: GlobalTelemetryStats
  readonly receipts: readonly AgentTaskReceipt[]
  readonly memoriesCount: number
  readonly permissionNotice: string
}

export type AgentGatewayDispatchFn = (payload: {
  readonly worker: WorkerType
  readonly typeName: string
  readonly objective: string
  readonly workspaceId: string
  readonly identityId: string
  readonly operationId: string
}) => Promise<{
  readonly taskId?: string
  readonly agentId?: string
  readonly summary: string
  readonly outputPointers?: readonly string[]
  readonly status?: AgentTaskRecord['status']
}>

export class UniAgentsWorkbenchAdapter {
  private readonly ledger: AuthorizationGrantLedger
  private readonly skillsAdapter?: UniSkillsWorkbenchAdapter
  private readonly services?: WorkbenchHostServicesBundle
  private readonly businessSession?: WorkbenchBusinessSession
  private readonly gatewayDispatchFn?: AgentGatewayDispatchFn

  private readonly entityEngine: EntityEngine
  private readonly taskManager: AgentTaskManager
  private readonly commMemoryEngine: CommunicationMemoryEngine
  private readonly telemetry: TelemetryCollector
  private readonly coordinator: AgentCoordinator

  private readonly receipts = new Map<string, AgentTaskReceipt>()
  private readonly receiptByTaskId = new Map<string, string>()

  constructor(options: {
    readonly ledger: AuthorizationGrantLedger
    readonly skillsAdapter?: UniSkillsWorkbenchAdapter
    readonly services?: WorkbenchHostServicesBundle
    readonly businessSession?: WorkbenchBusinessSession
    readonly gatewayDispatchFn?: AgentGatewayDispatchFn
    readonly entityEngine?: EntityEngine
    readonly telemetry?: TelemetryCollector
  }) {
    this.ledger = options.ledger
    this.skillsAdapter = options.skillsAdapter
    this.services = options.services
    this.businessSession = options.businessSession
    this.gatewayDispatchFn = options.gatewayDispatchFn

    this.entityEngine = options.entityEngine ?? new EntityEngine()
    this.taskManager = new AgentTaskManager()
    this.commMemoryEngine = new CommunicationMemoryEngine()
    this.telemetry = options.telemetry ?? new TelemetryCollector()
    this.coordinator = new AgentCoordinator({
      taskManager: this.taskManager,
      entityEngine: this.entityEngine,
      skillEngine: this.skillsAdapter?.getSkillEngine(),
      commMemoryEngine: this.commMemoryEngine,
      piRuntime: new PiAgentCoreRuntime(),
    })
  }

  listAgentTypes(): readonly AgentTypeDeclaration[] {
    return Object.freeze(this.entityEngine.listAgentTypes().map(t => this.ledger.sanitizeValue(t)))
  }

  declareAgentType(decl: AgentTypeDeclaration): void {
    assertNoManagementOrSecretBypass(decl as unknown as Record<string, unknown>, 'uniagents', this.ledger.getCanarySecrets())
    this.entityEngine.declareAgentType(decl)
  }

  instantiateScopedAgent(options: {
    readonly typeName: string
    readonly workspaceId?: string
    readonly overrides?: Partial<AgentTypeDeclaration>
  }): AgentEntityInstance {
    const ws = options.workspaceId ?? this.ledger.getActiveScope().workspaceId
    const instance = this.entityEngine.instantiateAgent(options.typeName, {
      ...options.overrides,
      metadata: {
        ...(options.overrides?.metadata ?? {}),
        workspaceId: ws,
      },
    })
    return instance
  }

  async dispatchTask(input: AgentTaskDispatchInput): Promise<AgentTaskReceipt> {
    assertNoManagementOrSecretBypass(input, 'uniagents', this.ledger.getCanarySecrets())

    const objective = sanitizeAgentsText(
      String(input.objective ?? '').trim(),
      this.ledger.getCanarySecrets(),
      this.ledger.getCanaryPaths(),
      1000,
    )
    if (!objective) {
      throw new AgentsBatchError('INVALID_PARAMS', 'uniagents', '模型任务目标 (objective) 不能为空')
    }

    const grant = this.ledger.verifyGrant({
      grantId: input.grantId,
      moduleId: 'uniagents',
      workspaceId: input.workspaceId,
      identityId: input.identityId,
      requiredPermission: 'agent.dispatch',
    })

    if (this.businessSession) {
      const sessStatus = this.businessSession.getStatus()
      if (sessStatus === 'revoked') {
        throw new AgentsBatchError('REVOKED', 'uniagents', '业务会话已撤销，禁止派发模型任务')
      }
      if (sessStatus === 'switched') {
        throw new AgentsBatchError('WORKSPACE_MISMATCH', 'uniagents', '业务会话工作区已切换，请重新建立当前工作区授权')
      }
    }

    const typeNameMap: Record<WorkerType, string> = {
      union: 'UnionAgent',
      design: 'DesignWorker',
      verification: 'VerificationWorker',
    }
    const agentTypeName = input.agentTypeName || typeNameMap[input.worker] || 'UnionAgent'
    const baseDecl = this.entityEngine.getAgentType(agentTypeName)
    if (!baseDecl) {
      throw new AgentsBatchError('NOT_FOUND', 'uniagents', `未声明的 Agent 规格: ${agentTypeName}`)
    }

    const operationId =
      input.operationId?.trim() ||
      `op_${this.ledger.digest({ w: input.worker, o: objective, ws: grant.workspaceId, t: this.ledger.now() }).slice(0, 16)}`

    const agentInstance = this.instantiateScopedAgent({
      typeName: agentTypeName,
      workspaceId: grant.workspaceId,
      overrides: {
        ...(input.modelOverrides ? { model: { ...baseDecl.model, ...input.modelOverrides } } : {}),
        ...(input.allowedSkills ? { allowedSkills: [...input.allowedSkills] } : {}),
        ...(input.enabledExtensions ? { enabledExtensions: [...input.enabledExtensions] } : {}),
      },
    })

    this.telemetry.registerSession({
      agentId: agentInstance.id,
      agentTypeName: agentInstance.declaration.typeName,
      displayName: agentInstance.declaration.displayName,
      currentObjective: objective,
    })

    let taskRecord: AgentTaskRecord
    let routedVia: AgentTaskReceipt['routedVia'] = 'workbench-local-runtime'

    if (this.gatewayDispatchFn) {
      routedVia = 'gateway-business-session'
      taskRecord = this.taskManager.createTask({
        worker: input.worker,
        objective,
        contextPointers: input.contextPointers ? [...input.contextPointers] : [],
      })
      this.taskManager.updateStatus(taskRecord.id, 'RUNNING')
      try {
        const remote = await this.gatewayDispatchFn({
          worker: input.worker,
          typeName: agentTypeName,
          objective,
          workspaceId: grant.workspaceId,
          identityId: grant.identityId,
          operationId,
        })
        // Re-verify grant after async network boundary to block in-flight results on revoke/switch!
        this.ledger.verifyGrant({
          grantId: grant.grantId,
          moduleId: 'uniagents',
          workspaceId: grant.workspaceId,
          identityId: grant.identityId,
          requiredPermission: 'agent.dispatch',
        })
        taskRecord = this.taskManager.updateStatus(taskRecord.id, remote.status ?? 'COMPLETED', {
          summary: remote.summary,
          outputPointers: [...(remote.outputPointers ?? []), agentInstance.pointer.uri],
          progressPercent: 100,
        })!
      } catch (err) {
        if (err instanceof AgentsBatchError) throw err
        this.taskManager.updateStatus(taskRecord.id, 'FAILED', {
          error: sanitizeAgentsText(
            err instanceof Error ? err.message : String(err),
            this.ledger.getCanarySecrets(),
            this.ledger.getCanaryPaths(),
          ),
        })
        throw new AgentsBatchError(
          'FORBIDDEN',
          'uniagents',
          err instanceof Error ? err.message : '远端网关派发失败',
          { secrets: this.ledger.getCanarySecrets(), personalPaths: this.ledger.getCanaryPaths() },
        )
      }
    } else {
      taskRecord = await this.coordinator.dispatch({
        worker: input.worker,
        objective,
        contextPointers: input.contextPointers ? [...input.contextPointers] : [],
        blocking: input.blocking ?? true,
      })
      // Re-verify grant after execution completes
      this.ledger.verifyGrant({
        grantId: grant.grantId,
        moduleId: 'uniagents',
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        requiredPermission: 'agent.dispatch',
      })
    }

    this.telemetry.recordTokens(agentInstance.id, 180, 95)
    this.telemetry.appendLog(agentInstance.id, `完成工作台受控任务 ${taskRecord.id}`)
    await this.commMemoryEngine.writeEntry({
      sender: agentInstance,
      topic: `workbench:${grant.workspaceId}:${agentTypeName}`,
      content: sanitizeAgentsText(
        taskRecord.summary || objective,
        this.ledger.getCanarySecrets(),
        this.ledger.getCanaryPaths(),
      ),
      visibility: 'private',
      expectation: { required: false },
      metadata: {
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        taskId: taskRecord.id,
      },
    })

    const receiptId = `agent_rcpt_${this.ledger.digest({ taskId: taskRecord.id, grantId: grant.grantId }).slice(0, 16)}`
    const receipt: AgentTaskReceipt = this.ledger.sanitizeValue(
      Object.freeze({
        receiptId,
        taskId: taskRecord.id,
        taskPointer: taskRecord.pointer,
        operationId,
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        grantId: grant.grantId,
        generation: grant.generation,
        agentId: agentInstance.id,
        agentTypeName: agentInstance.declaration.typeName,
        worker: input.worker,
        model: Object.freeze({ ...agentInstance.declaration.model }),
        status: taskRecord.status,
        summary: sanitizeAgentsText(
          taskRecord.summary || `已派发 ${agentTypeName} 任务`,
          this.ledger.getCanarySecrets(),
          this.ledger.getCanaryPaths(),
        ),
        outputPointers: Object.freeze([...taskRecord.outputPointers]),
        routedVia,
        createdAt: taskRecord.createdAt,
      }),
    )

    this.receipts.set(receiptId, receipt)
    this.receiptByTaskId.set(taskRecord.id, receiptId)

    if (this.services) {
      this.services.selection.emitSelection({
        moduleId: 'uniagents',
        kind: 'agent-task',
        itemIds: [taskRecord.id],
        primaryId: taskRecord.id,
      })
    }

    this.ledger.recordAudit({
      moduleId: 'uniagents',
      event: 'task-dispatched',
      workspaceId: grant.workspaceId,
      identityId: grant.identityId,
      outcome: 'allowed',
      message: `已派发 ${agentTypeName} 任务 ${taskRecord.id} (receipt=${receiptId})`,
    })

    return receipt
  }

  /**
   * Replaying or querying a privileged task receipt enforces workspace, identity,
   * and grant revocation/expiry isolation so stale replays cannot cross boundaries.
   */
  verifyAndGetReceipt(receiptId: string, options: { readonly workspaceId?: string; readonly identityId?: string } = {}): AgentTaskReceipt {
    const receipt = this.receipts.get(receiptId)
    if (!receipt) {
      throw new AgentsBatchError('NOT_FOUND', 'uniagents', `任务回执 ${receiptId} 不存在`)
    }
    this.ledger.verifyGrant({
      grantId: receipt.grantId,
      moduleId: 'uniagents',
      workspaceId: options.workspaceId ?? receipt.workspaceId,
      identityId: options.identityId ?? receipt.identityId,
      requiredPermission: 'agent.dispatch',
    })
    return this.ledger.sanitizeValue(receipt)
  }

  listReceipts(workspaceId?: string): readonly AgentTaskReceipt[] {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    return Object.freeze(
      Array.from(this.receipts.values())
        .filter(r => r.workspaceId === ws)
        .map(r => this.ledger.sanitizeValue(r)),
    )
  }

  queryMemories(workspaceId?: string, textSearch?: string): readonly Record<string, unknown>[] {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    const matches = this.commMemoryEngine.query({
      ...(textSearch?.trim() ? { textSearch: textSearch.trim() } : {}),
      filter: { status: 'ACTIVE' },
    })
    const scoped = matches.filter(entry => {
      const entryWs = entry.metadata?.workspaceId
      return entryWs === undefined || entryWs === ws
    })
    return Object.freeze(
      scoped.map(entry =>
        this.ledger.sanitizeValue({
          id: entry.id,
          pointer: entry.pointer.uri,
          senderId: entry.senderId,
          topic: entry.topic,
          content: entry.content,
          createdAt: entry.createdAt,
        }),
      ),
    )
  }

  getUiSnapshot(workspaceId?: string): AgentsUiSnapshot {
    const scope = this.ledger.getActiveScope()
    const ws = workspaceId ?? scope.workspaceId
    const receipts = this.listReceipts(ws)
    const memories = this.queryMemories(ws)

    return this.ledger.sanitizeValue(
      Object.freeze({
        moduleId: 'uniagents' as const,
        workspaceId: ws,
        activeIdentityId: scope.identityId,
        startupCredentialProbes: this.ledger.getStartupCredentialProbes(),
        managementUiRequired: false as const,
        agentTypes: this.listAgentTypes(),
        telemetry: this.telemetry.getGlobalStats(),
        receipts,
        memoriesCount: memories.length,
        permissionNotice: '仅经用户显式授权的当前身份与工作区作用域可派发模型任务，无管理 UI 代签依赖。',
      }),
    )
  }
}
