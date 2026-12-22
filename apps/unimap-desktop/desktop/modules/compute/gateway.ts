import { gatewayBusinessSession, gatewayConnected, gatewayEngineHealth, gatewayVol } from '@/services/gatewayVol'
import type { UniLabFlowEngineClient, UniLabFlowTaskSnapshot } from './unilab'
import type { UniManagerGatewayClient, UniManagerMilestone, UniManagerTask } from './unimanager'
import type { UniTimeEntry } from './unitime'

/** Only the business session can issue RPCs. Execution stays with the subscribed Flow worker. */
export function createComputeGateway(workspaceId: string) {
  const session = gatewayBusinessSession
  const instanceKey = session.getInstanceKey()
  const inScope = () => gatewayConnected.value && session.getScope().workspaceId === workspaceId
    && session.getInstanceKey() === instanceKey && !['revoked', 'logged_out', 'disconnected'].includes(session.getStatus())
  const flowAvailable = () => inScope() && gatewayEngineHealth.value.uniflowengine.available
  const dataAvailable = () => inScope() && gatewayEngineHealth.value.unidataengine.available

  async function callFlow(method: string, params: { operationId: string }) {
    if (!flowAvailable()) throw new Error('UniFlowEngine 连接已失效')
    const result = await gatewayVol.rpc<UniLabFlowTaskSnapshot>('flow', method, { ...params }, {
      operationId: `flow.${method}.v1`,
    })
    if (!result?.jobId || result.operationId !== params.operationId || !Number.isFinite(result.progress)
      || !['queued', 'running', 'unknown', 'committed', 'rejected', 'cancelled', 'failed'].includes(result.status)
      || (result.status === 'committed' && !result.receiptId)) {
      throw new Error('执行端回执无效，请按原操作号对账')
    }
    return result
  }

  const flowClient: UniLabFlowEngineClient = {
    isAvailable: flowAvailable,
    submit: request => callFlow('submit', request),
    status: operationId => callFlow('status', { operationId }),
    cancel: operationId => callFlow('cancel', { operationId }),
    reconcile: operationId => callFlow('reconcile', { operationId }),
    findResult: params => gatewayVol.rpc('lab', 'findResult', { ...params }, { operationId: 'lab.findResult.v1' }),
  }

  const managerClient: UniManagerGatewayClient = {
    isConnected: dataAvailable,
    async syncSnapshot({ projectId }) {
      if (!dataAvailable()) throw new Error('UniDataEngine 连接已失效')
      const projects = await gatewayVol.rpc<{ id: string; key: string }[]>('manager', 'projectList')
      if (!Array.isArray(projects)) throw new Error('项目列表格式无效，保留本地历史')
      const project = projectId ? projects.find(p => p.id === projectId || p.key === projectId) : projects[0]
      if (!project?.id || !project.key) throw new Error('未找到可访问的项目')
      const params = { projectKey: project.key }
      const [tasks, milestones] = await Promise.all([
        gatewayVol.rpc<UniManagerTask[]>('manager', 'issueList', params),
        gatewayVol.rpc<UniManagerMilestone[]>('manager', 'milestoneList', params),
      ])
      if (!Array.isArray(tasks) || !Array.isArray(milestones)) throw new Error('任务或里程碑格式无效')
      return { projectId: project.id, projectKey: project.key, tasks, milestones, syncedAt: Date.now() }
    },
  }

  // The legacy remote clock has no session or settlement idempotency key.
  // Never replace an ongoing local timer with it or send its stop command.
  async function readTimeEntries() {
    if (!dataAvailable()) throw new Error('UniDataEngine 连接已失效')
    const rows = await gatewayVol.rpc<Pick<UniTimeEntry, 'id' | 'durationSec' | 'activityId'>[]>('time', 'entries.list', { limit: 50 })
    if (!Array.isArray(rows)) throw new Error('计时历史格式无效')
    return rows
  }
  return { session, flowClient, managerClient, dataAvailable, readTimeEntries }
}
