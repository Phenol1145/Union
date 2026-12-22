import type { DeskJobRecord, DeskJobStatus } from '@/workflow/desk'
import { createDeskOperationManager, type DeskOperationManager } from '@/workflow/desk'
import { OfflineDocumentMirror } from '@/services/offlineMigration'
import {
  sanitizeWorkbenchText,
  type StorageLike,
  type WorkbenchBusinessSession,
} from '@/services/workbenchSession'
import type {
  SubpluginApi,
  SubpluginModule,
  WorkbenchCommandAdapter,
  WorkbenchSelectionAdapter,
  WorkbenchWindowAdapter,
} from '../../adapters/types'
import {
  assertComputeSessionAuthorized,
  assertSafeComputeInput,
  buildComputeMirrorDocument,
  computeMirrorDocId,
  ComputeModuleError,
  computePayloadDigest,
  createWorkspaceScopedStorage,
  generateComputeOperationId,
  readComputeMirrorDocument,
  resolveComputeScope,
  type ComputeWorkspaceScope,
} from './types'

export type UniLabCellFormatKind = 'code' | 'markdown' | 'raw'
export type UniLabExecutionStatus =
  | 'queued'
  | 'running'
  | 'unknown'
  | 'committed'
  | 'rejected'
  | 'cancelled'
  | 'failed'

export interface UniLabCellDescriptor {
  readonly projectId: string
  readonly tensorId: string
  readonly elementId: string
  readonly revision: number | string
  readonly formatKind: UniLabCellFormatKind | string
  readonly language?: string
  readonly sourcePreview?: string
  readonly label?: string
}

export interface UniLabPreviewResult {
  readonly projectId: string
  readonly tensorId: string
  readonly elementId: string
  readonly revision: number | string
  readonly formatKind: string
  readonly language: string
  readonly sourcePreview: string
  readonly executableCandidate: boolean
  readonly validationReason?: string
  readonly executed: false
}

export interface UniLabFlowSubmitInput {
  readonly projectId: string
  readonly flowId: string
  readonly inputRef: string
  readonly revision: string
  readonly operationId: string
}

export interface UniLabFlowTaskSnapshot {
  readonly jobId: string
  readonly operationId: string
  readonly status: UniLabExecutionStatus
  readonly progress: number
  readonly reason?: string
  readonly receiptId?: string
  readonly resultRef?: string
}

export interface UniLabExecutionOutput {
  readonly status: 'committed' | 'rejected' | 'unknown' | 'cancelled'
  readonly tensorId?: string
  readonly elementId?: string
  readonly revision?: number
  readonly receiptId?: string
  readonly reason?: string
  readonly stdout?: string
  readonly stderr?: string
  readonly exitCode?: number
}

export interface UniLabFlowEngineClient {
  isAvailable?: () => boolean
  submit(input: UniLabFlowSubmitInput): Promise<UniLabFlowTaskSnapshot>
  runCell?(operationId: string): Promise<UniLabFlowTaskSnapshot>
  status(operationId: string): Promise<UniLabFlowTaskSnapshot>
  cancel(operationId: string): Promise<UniLabFlowTaskSnapshot>
  reconcile?(operationId: string): Promise<UniLabFlowTaskSnapshot>
  findResult?(params: { readonly projectId: string; readonly operationId: string }): Promise<UniLabExecutionOutput>
}

export interface UniLabHistoryRecord {
  readonly operationId: string
  readonly workspaceId: string
  readonly instanceKey: string
  readonly projectId: string
  readonly tensorId: string
  readonly elementId: string
  readonly revision: number
  readonly language: string
  readonly status: UniLabExecutionStatus
  readonly progress: number
  readonly receiptId?: string
  readonly reason?: string
  readonly stdout?: string
  readonly stderr?: string
  readonly exitCode?: number
  readonly error?: string | null
  readonly updatedAt: number
  readonly createdAt: number
}

export interface UniLabSubmitOptions {
  readonly cell: UniLabCellDescriptor
  readonly operationId?: string
  readonly triggerRunCell?: boolean
}

export interface UniLabSubmitOutcome {
  readonly operationId: string
  readonly deduplicated: boolean
  readonly task: UniLabFlowTaskSnapshot
  readonly output?: UniLabExecutionOutput
  readonly record: UniLabHistoryRecord
}

export interface UniLabReconcileOutcome {
  readonly operationId: string
  readonly source: 'flow-engine' | 'offline-mirror'
  readonly offline: boolean
  readonly task: UniLabFlowTaskSnapshot
  readonly output?: UniLabExecutionOutput
  readonly record: UniLabHistoryRecord | null
}

export interface UniLabRuntimeOptions {
  readonly storage?: StorageLike | null
  readonly mirror?: OfflineDocumentMirror
  readonly session?: WorkbenchBusinessSession | null
  readonly scope?: Partial<ComputeWorkspaceScope>
  readonly flowClient?: UniLabFlowEngineClient | null
  readonly autoTriggerRunCell?: boolean
}

const HISTORY_LEDGER_KEY = 'history-ledger:v1'
const PREVIEW_DRAFTS_KEY = 'preview-drafts:v1'

function mapFlowStatusToDeskStatus(status: UniLabExecutionStatus): DeskJobStatus {
  switch (status) {
    case 'committed':
      return 'succeeded'
    case 'cancelled':
      return 'cancelled'
    case 'rejected':
    case 'failed':
      return 'failed'
    case 'queued':
    case 'running':
    case 'unknown':
    default:
      return 'running'
  }
}

function mapDeskStatusToFlowStatus(status: DeskJobStatus): UniLabExecutionStatus {
  switch (status) {
    case 'succeeded':
      return 'committed'
    case 'cancelled':
      return 'cancelled'
    case 'failed':
      return 'rejected'
    case 'running':
    default:
      return 'running'
  }
}

export class UniLabRuntime {
  public readonly moduleId = 'unilab' as const
  private readonly scope: ComputeWorkspaceScope
  private readonly scopedStorage: StorageLike
  private readonly mirror: OfflineDocumentMirror
  private readonly session: WorkbenchBusinessSession | null
  private flowClient: UniLabFlowEngineClient | null
  private readonly autoTriggerRunCell: boolean
  private readonly deskManager: DeskOperationManager
  private readonly triggerRunCellOps = new Set<string>()
  private disposed = false

  constructor(options: UniLabRuntimeOptions = {}) {
    this.session = options.session ?? null
    this.scope = resolveComputeScope(this.session, options.scope)
    this.scopedStorage = createWorkspaceScopedStorage(options.storage, this.scope, 'unilab')
    this.mirror = options.mirror ?? new OfflineDocumentMirror(this.scopedStorage)
    this.flowClient = options.flowClient ?? null
    this.autoTriggerRunCell = options.autoTriggerRunCell ?? false

    this.deskManager = createDeskOperationManager({
      storage: this.scopedStorage,
      callFn: async <T>(action: string, input: object = {}): Promise<T> => {
        return this.dispatchDeskAction(action, input as Record<string, unknown>) as Promise<T>
      },
    })
  }

  public getScope(): ComputeWorkspaceScope {
    return this.scope
  }

  public setFlowClient(client: UniLabFlowEngineClient | null): void {
    this.flowClient = client
  }

  public isFlowEngineAvailable(): boolean {
    if (!this.flowClient) return false
    if (typeof this.flowClient.isAvailable === 'function') {
      try {
        if (!this.flowClient.isAvailable()) return false
      } catch {
        return false
      }
    }
    if (this.session) {
      const status = this.session.getStatus()
      if (status === 'disconnected' || status === 'revoked' || status === 'logged_out') {
        return false
      }
      const snapshot = this.session.toViewSnapshot()
      if (snapshot.engines.uniflowengine.status === 'unavailable') {
        return false
      }
    }
    return true
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new ComputeModuleError('UNAVAILABLE', 'unilab', 'UniLab 工作台视图已关闭，请重开后按操作号对账')
    }
  }

  private assertFlowReady(): UniLabFlowEngineClient {
    this.assertNotDisposed()
    assertComputeSessionAuthorized('unilab', this.session)
    if (!this.flowClient || !this.isFlowEngineAvailable()) {
      throw new ComputeModuleError(
        'FLOW_ENGINE_UNAVAILABLE',
        'unilab',
        'UniFlowEngine 不可用或未连接；代码单元格保持只读状态，严禁绕过网关调用本机终端执行',
      )
    }
    return this.flowClient
  }

  /**
   * 显式拦截任何试图在前端绕过 FlowEngine 的本地 shell / terminal / MatrixRunner 调用
   */
  public executeLocalShellBypass(command?: string): never {
    const label = sanitizeWorkbenchText(String(command ?? 'local-shell'))
    throw new ComputeModuleError(
      'FORBIDDEN',
      'unilab',
      `独立工作台禁止使用本机终端或 MatrixRunner 绕过 UniFlowEngine 执行代码 (${label})`,
    )
  }

  private validatePinnedCell(cell: UniLabCellDescriptor): {
    projectId: string
    tensorId: string
    elementId: string
    revision: number
    language: string
  } {
    assertSafeComputeInput('unilab', cell, 'unilab.cell')
    const projectId = String(cell.projectId ?? '').trim()
    const tensorId = String(cell.tensorId ?? '').trim()
    const elementId = String(cell.elementId ?? '').trim()
    if (!projectId || !tensorId || !elementId) {
      throw new ComputeModuleError('INVALID_INPUT', 'unilab', '代码格缺少 projectId、tensorId 或 elementId')
    }
    if (cell.formatKind !== 'code') {
      throw new ComputeModuleError('INVALID_INPUT', 'unilab', `仅允许提交 formatKind=code 的代码格，收到: ${cell.formatKind}`)
    }
    if (typeof cell.revision !== 'number' || !Number.isSafeInteger(cell.revision) || cell.revision < 1) {
      throw new ComputeModuleError(
        'PINNED_REVISION_REQUIRED',
        'unilab',
        'UniLab 仅允许按固定正整数修订号提交代码格，禁止使用 live 或未固定修订',
      )
    }
    const language = String(cell.language ?? 'javascript').trim().toLowerCase() || 'javascript'
    return { projectId, tensorId, elementId, revision: cell.revision, language }
  }

  /**
   * 仅预览代码格与编辑本地草稿，绝不触发任何后端执行或提交流程
   */
  public previewCell(cell: UniLabCellDescriptor): UniLabPreviewResult {
    this.assertNotDisposed()
    assertSafeComputeInput('unilab', cell, 'unilab.previewCell')
    const language = String(cell.language ?? 'javascript').trim().toLowerCase() || 'javascript'
    const sourcePreview = sanitizeWorkbenchText(cell.sourcePreview ?? '', [], [], 2000)
    let executableCandidate = true
    let validationReason: string | undefined

    if (cell.formatKind !== 'code') {
      executableCandidate = false
      validationReason = `非代码单元 (${String(cell.formatKind)}) 仅支持预览`
    } else if (typeof cell.revision !== 'number' || !Number.isSafeInteger(cell.revision) || cell.revision < 1) {
      executableCandidate = false
      validationReason = '修订号未固定为正整数，无法提交执行'
    } else if (!this.isFlowEngineAvailable()) {
      executableCandidate = false
      validationReason = 'UniFlowEngine 离线或未连接，仅展示只读预览'
    }

    const drafts = this.readDrafts()
    drafts[`${cell.projectId}:${cell.tensorId}:${cell.elementId}`] = {
      projectId: cell.projectId,
      tensorId: cell.tensorId,
      elementId: cell.elementId,
      revision: cell.revision,
      language,
      sourcePreview,
      updatedAt: Date.now(),
    }
    this.writeDrafts(drafts)

    return Object.freeze({
      projectId: String(cell.projectId ?? ''),
      tensorId: String(cell.tensorId ?? ''),
      elementId: String(cell.elementId ?? ''),
      revision: cell.revision,
      formatKind: String(cell.formatKind ?? ''),
      language,
      sourcePreview,
      executableCandidate,
      ...(validationReason ? { validationReason } : {}),
      executed: false as const,
    })
  }

  private readDrafts(): Record<string, Record<string, unknown>> {
    const raw = this.scopedStorage.getItem(PREVIEW_DRAFTS_KEY)
    if (!raw) return {}
    try {
      const parsed = JSON.parse(raw) as Record<string, Record<string, unknown>>
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  private writeDrafts(drafts: Record<string, Record<string, unknown>>): void {
    this.scopedStorage.setItem(PREVIEW_DRAFTS_KEY, JSON.stringify(drafts))
  }

  private readHistoryMap(): Record<string, UniLabHistoryRecord> {
    const raw = this.scopedStorage.getItem(HISTORY_LEDGER_KEY)
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Record<string, UniLabHistoryRecord>
        if (parsed && typeof parsed === 'object') return parsed
      } catch {
        // fall through to mirror
      }
    }
    const mirrored = readComputeMirrorDocument<{ records?: Record<string, UniLabHistoryRecord> }>(
      this.mirror.getCachedDocument(computeMirrorDocId('unilab', this.scope.workspaceId), this.scope.instanceKey),
    )
    return mirrored?.records ?? {}
  }

  private sanitizeLabOutput(raw: string, maxLength = 4000): string {
    const lines = String(raw ?? '')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
      .split('\n')
    const sanitizedLines = lines.map(line => {
      if (line === '') return ''
      const clean = sanitizeWorkbenchText(
        line,
        this.session?.getSecretsForRedaction(),
        this.session?.getPersonalPathsForRedaction(),
        maxLength,
      )
      return clean === '会话操作未完成' ? '' : clean
    })
    const joined = sanitizedLines.join('\n')
    return joined.length > maxLength ? `${joined.slice(0, maxLength - 3)}...` : joined
  }

  private saveHistoryRecord(record: UniLabHistoryRecord): void {
    const map = this.readHistoryMap()
    const clean: UniLabHistoryRecord = {
      ...record,
      ...(record.stdout !== undefined ? { stdout: this.sanitizeLabOutput(record.stdout) } : {}),
      ...(record.stderr !== undefined ? { stderr: this.sanitizeLabOutput(record.stderr) } : {}),
      ...(record.error !== undefined && record.error !== null
        ? { error: sanitizeWorkbenchText(record.error, this.session?.getSecretsForRedaction(), this.session?.getPersonalPathsForRedaction(), 400) }
        : {}),
    }
    map[clean.operationId] = clean
    this.scopedStorage.setItem(HISTORY_LEDGER_KEY, JSON.stringify(map))
    const mirrorDoc = buildComputeMirrorDocument({
      moduleId: 'unilab',
      workspaceId: this.scope.workspaceId,
      title: `UniLab 离线执行历史 (${this.scope.workspaceId})`,
      payload: { records: map },
      updatedAt: clean.updatedAt,
    })
    this.mirror.cacheDocument(mirrorDoc, this.scope.instanceKey, this.scope.workspaceId)
  }

  private async dispatchDeskAction(action: string, input: Record<string, unknown>): Promise<DeskJobRecord> {
    if (action === 'submit') {
      const client = this.assertFlowReady()
      const opId = String(input.operation ?? '')
      const projectId = String(input.projectId ?? '')
      const tensorId = String(input.tensorId ?? '')
      const elementId = String(input.elementId ?? '')
      const revision = Number(input.revision)
      const triggerRun = this.triggerRunCellOps.has(opId)

      // Store the pinned identity before dispatch, including when a tab closes
      // or a transport failure obscures the submit response.
      const now = Date.now()
      this.saveHistoryRecord({
        operationId: opId, workspaceId: this.scope.workspaceId, instanceKey: this.scope.instanceKey,
        projectId, tensorId, elementId, revision, language: String(input.language ?? 'javascript'),
        status: 'unknown', progress: 0, createdAt: now, updatedAt: now,
      })
      const submitted = await client.submit({
        projectId,
        flowId: `cell.${tensorId}`,
        inputRef: elementId,
        revision: String(revision),
        operationId: opId,
      })

      let latestTask = submitted
      if (triggerRun && typeof client.runCell === 'function' && submitted.status === 'queued') {
        latestTask = await client.runCell(opId)
      }

      let output: UniLabExecutionOutput | undefined
      if ((latestTask.status === 'committed' || latestTask.status === 'rejected' || latestTask.status === 'unknown') && client.findResult) {
        output = await client.findResult({ projectId, operationId: opId }).catch(() => undefined)
      }

      return {
        operation: opId,
        kind: 'lab',
        status: mapFlowStatusToDeskStatus(latestTask.status),
        progress: latestTask.progress,
        error: latestTask.reason ?? null,
        input: {
          projectId,
          tensorId,
          elementId,
          revision,
          workspaceId: this.scope.workspaceId,
        },
        createdAt: Date.now(),
        updatedAt: Date.now(),
        result: {
          flowStatus: latestTask.status,
          jobId: latestTask.jobId,
          ...(latestTask.receiptId ? { receiptId: latestTask.receiptId } : {}),
          ...(latestTask.reason ? { reason: latestTask.reason } : {}),
          ...(output ? { output } : {}),
        },
      }
    }

    if (action === 'status') {
      const client = this.assertFlowReady()
      const opId = String(input.operation ?? '')
      let task = await client.status(opId)
      if (task.status === 'unknown' && typeof client.reconcile === 'function') {
        task = await client.reconcile(opId).catch(() => task)
      }
      const prev = this.readHistoryMap()[opId]
      let output: UniLabExecutionOutput | undefined
      if (prev && client.findResult && (task.status === 'committed' || task.status === 'unknown' || task.status === 'rejected')) {
        output = await client.findResult({ projectId: prev.projectId, operationId: opId }).catch(() => undefined)
      }
      return {
        operation: opId,
        kind: 'lab',
        status: mapFlowStatusToDeskStatus(task.status),
        progress: task.progress,
        error: task.reason ?? null,
        input: prev
          ? {
              projectId: prev.projectId,
              tensorId: prev.tensorId,
              elementId: prev.elementId,
              revision: prev.revision,
              workspaceId: this.scope.workspaceId,
            }
          : {},
        createdAt: prev?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
        result: {
          flowStatus: task.status,
          jobId: task.jobId,
          ...(task.receiptId ? { receiptId: task.receiptId } : {}),
          ...(task.reason ? { reason: task.reason } : {}),
          ...(output ? { output } : {}),
        },
      }
    }

    if (action === 'cancel') {
      const client = this.assertFlowReady()
      const opId = String(input.operation ?? '')
      const cancelled = await client.cancel(opId)
      const prev = this.readHistoryMap()[opId]
      return {
        operation: opId,
        kind: 'lab',
        status: mapFlowStatusToDeskStatus(cancelled.status),
        progress: cancelled.progress,
        error: cancelled.reason ?? null,
        input: prev
          ? {
              projectId: prev.projectId,
              tensorId: prev.tensorId,
              elementId: prev.elementId,
              revision: prev.revision,
              workspaceId: this.scope.workspaceId,
            }
          : {},
        createdAt: prev?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
        result: {
          flowStatus: cancelled.status,
          jobId: cancelled.jobId,
          ...(cancelled.reason ? { reason: cancelled.reason } : {}),
        },
      }
    }

    throw new ComputeModuleError('INVALID_INPUT', 'unilab', `不支持的操作: ${action}`)
  }

  /**
   * 通过受控 UniFlowEngine 按固定修订提交代码格执行（绝不发送源码或调用本机 shell）
   */
  public async submitCell(options: UniLabSubmitOptions): Promise<UniLabSubmitOutcome> {
    this.assertFlowReady()
    const validated = this.validatePinnedCell(options.cell)
    const operationId = (options.operationId ?? generateComputeOperationId('unilab')).trim()
    const triggerRunCell = options.triggerRunCell ?? this.autoTriggerRunCell

    if (triggerRunCell) {
      this.triggerRunCellOps.add(operationId)
    }
    let job: DeskJobRecord
    let deduplicated: boolean
    try {
      const submitted = await this.deskManager.submitOperation({
        operation: operationId,
        kind: 'lab',
        input: {
          projectId: validated.projectId,
          tensorId: validated.tensorId,
          elementId: validated.elementId,
          revision: validated.revision,
          language: validated.language,
          workspaceId: this.scope.workspaceId,
          // Never include raw sourcePreview or dispatch flags in Flow submission input hash/payload; pin by revision digest only
          cellRefDigest: computePayloadDigest({
            projectId: validated.projectId,
            tensorId: validated.tensorId,
            elementId: validated.elementId,
            revision: validated.revision,
          }),
        },
      })
      job = submitted.job
      deduplicated = submitted.deduplicated
    } finally {
      this.triggerRunCellOps.delete(operationId)
    }

    const resData = (job.result ?? {}) as Record<string, unknown>
    const flowStatus = (resData.flowStatus as UniLabExecutionStatus | undefined) ?? mapDeskStatusToFlowStatus(job.status)
    const output = resData.output as UniLabExecutionOutput | undefined

    const record: UniLabHistoryRecord = {
      operationId,
      workspaceId: this.scope.workspaceId,
      instanceKey: this.scope.instanceKey,
      projectId: validated.projectId,
      tensorId: validated.tensorId,
      elementId: validated.elementId,
      revision: validated.revision,
      language: validated.language,
      status: flowStatus,
      progress: job.progress,
      ...(typeof resData.receiptId === 'string'
        ? { receiptId: resData.receiptId }
        : output?.receiptId
          ? { receiptId: output.receiptId }
          : {}),
      ...(typeof resData.reason === 'string' ? { reason: resData.reason } : output?.reason ? { reason: output.reason } : {}),
      ...(output?.stdout !== undefined ? { stdout: output.stdout } : {}),
      ...(output?.stderr !== undefined ? { stderr: output.stderr } : {}),
      ...(output?.exitCode !== undefined ? { exitCode: output.exitCode } : {}),
      error: job.error,
      createdAt: job.createdAt,
      updatedAt: Date.now(),
    }
    this.saveHistoryRecord(record)

    return {
      operationId,
      deduplicated,
      task: {
        jobId: typeof resData.jobId === 'string' ? resData.jobId : operationId,
        operationId,
        status: flowStatus,
        progress: job.progress,
        ...(record.reason ? { reason: record.reason } : {}),
        ...(record.receiptId ? { receiptId: record.receiptId } : {}),
      },
      ...(output ? { output } : {}),
      record,
    }
  }

  /**
   * 按 operationId 查询对账（FlowEngine 在线查实，离线自动回退只读历史镜像，绝不重复提交）
   */
  public async reconcileOperation(operationId: string): Promise<UniLabReconcileOutcome> {
    this.assertNotDisposed()
    const cleanId = String(operationId ?? '').trim()
    if (!cleanId) {
      throw new ComputeModuleError('INVALID_INPUT', 'unilab', 'operationId 不能为空')
    }

    const prev = this.readHistoryMap()[cleanId] ?? null

    if (!this.isFlowEngineAvailable()) {
      if (!prev) {
        throw new ComputeModuleError('FLOW_ENGINE_UNAVAILABLE', 'unilab', 'UniFlowEngine 离线且本地无该操作号历史记录')
      }
      const task: UniLabFlowTaskSnapshot = {
        jobId: prev.operationId,
        operationId: prev.operationId,
        status: prev.status,
        progress: prev.progress,
        ...(prev.reason ? { reason: prev.reason } : {}),
        ...(prev.receiptId ? { receiptId: prev.receiptId } : {}),
      }
      const output: UniLabExecutionOutput | undefined =
        prev.receiptId || prev.stdout !== undefined || prev.stderr !== undefined
          ? {
              status: prev.status === 'committed' ? 'committed' : prev.status === 'rejected' ? 'rejected' : 'unknown',
              tensorId: prev.tensorId,
              elementId: prev.elementId,
              revision: prev.revision,
              ...(prev.receiptId ? { receiptId: prev.receiptId } : {}),
              ...(prev.reason ? { reason: prev.reason } : {}),
              ...(prev.stdout !== undefined ? { stdout: prev.stdout } : {}),
              ...(prev.stderr !== undefined ? { stderr: prev.stderr } : {}),
              ...(prev.exitCode !== undefined ? { exitCode: prev.exitCode } : {}),
            }
          : undefined
      return {
        operationId: cleanId,
        source: 'offline-mirror',
        offline: true,
        task,
        ...(output ? { output } : {}),
        record: prev,
      }
    }

    const job = await this.deskManager.reconcileOperation(cleanId)
    const resData = (job.result ?? {}) as Record<string, unknown>
    const flowStatus = (resData.flowStatus as UniLabExecutionStatus | undefined) ?? mapDeskStatusToFlowStatus(job.status)
    const output = resData.output as UniLabExecutionOutput | undefined

    const record: UniLabHistoryRecord = {
      operationId: cleanId,
      workspaceId: this.scope.workspaceId,
      instanceKey: this.scope.instanceKey,
      projectId: prev?.projectId ?? String((job.input as Record<string, unknown>)?.projectId ?? ''),
      tensorId: prev?.tensorId ?? String((job.input as Record<string, unknown>)?.tensorId ?? ''),
      elementId: prev?.elementId ?? String((job.input as Record<string, unknown>)?.elementId ?? ''),
      revision: prev?.revision ?? Number((job.input as Record<string, unknown>)?.revision ?? 0),
      language: prev?.language ?? String((job.input as Record<string, unknown>)?.language ?? 'javascript'),
      status: flowStatus,
      progress: job.progress,
      ...(typeof resData.receiptId === 'string'
        ? { receiptId: resData.receiptId }
        : output?.receiptId
          ? { receiptId: output.receiptId }
          : prev?.receiptId
            ? { receiptId: prev.receiptId }
            : {}),
      ...(typeof resData.reason === 'string'
        ? { reason: resData.reason }
        : output?.reason
          ? { reason: output.reason }
          : {}),
      ...(output?.stdout !== undefined ? { stdout: output.stdout } : prev?.stdout !== undefined ? { stdout: prev.stdout } : {}),
      ...(output?.stderr !== undefined ? { stderr: output.stderr } : prev?.stderr !== undefined ? { stderr: prev.stderr } : {}),
      ...(output?.exitCode !== undefined ? { exitCode: output.exitCode } : prev?.exitCode !== undefined ? { exitCode: prev.exitCode } : {}),
      error: job.error,
      createdAt: prev?.createdAt ?? job.createdAt,
      updatedAt: Date.now(),
    }
    this.saveHistoryRecord(record)

    return {
      operationId: cleanId,
      source: 'flow-engine',
      offline: false,
      task: {
        jobId: typeof resData.jobId === 'string' ? resData.jobId : cleanId,
        operationId: cleanId,
        status: flowStatus,
        progress: job.progress,
        ...(record.reason ? { reason: record.reason } : {}),
        ...(record.receiptId ? { receiptId: record.receiptId } : {}),
      },
      ...(output ? { output } : {}),
      record,
    }
  }

  /**
   * 退出后重开工作台：遍历全部未终结或待确认操作，仅通过 operationId 查询对账
   */
  public async reopenAndReconcileAll(): Promise<{
    readonly reconciled: readonly UniLabReconcileOutcome[]
    readonly unconfirmed: readonly string[]
    readonly offline: boolean
  }> {
    this.assertNotDisposed()
    if (!this.isFlowEngineAvailable()) {
      const history = this.listHistory()
      const results = await Promise.all(history.map(item => this.reconcileOperation(item.operationId)))
      return { reconciled: results, unconfirmed: [], offline: true }
    }
    const reconciled: UniLabReconcileOutcome[] = []
    const unconfirmed: string[] = []
    for (const job of this.deskManager.listTrackedOperations()) {
      if (!['pending-submit', 'running', 'unconfirmed'].includes(job.state)) continue
      try {
        reconciled.push(await this.reconcileOperation(job.operation))
      } catch (err) {
        if ((err as { code?: string }).code !== 'NOT_FOUND') throw err
        unconfirmed.push(job.operation)
      }
    }
    return { reconciled, unconfirmed, offline: false }
  }

  public async cancelOperation(operationId: string): Promise<UniLabReconcileOutcome> {
    this.assertFlowReady()
    const cleanId = String(operationId ?? '').trim()
    if (!cleanId) {
      throw new ComputeModuleError('INVALID_INPUT', 'unilab', 'operationId 不能为空')
    }
    const job = await this.deskManager.cancelOperation(cleanId)
    const resData = (job.result ?? {}) as Record<string, unknown>
    const flowStatus = (resData.flowStatus as UniLabExecutionStatus | undefined) ?? mapDeskStatusToFlowStatus(job.status)
    const prev = this.readHistoryMap()[cleanId]
    const record: UniLabHistoryRecord = {
      operationId: cleanId,
      workspaceId: this.scope.workspaceId,
      instanceKey: this.scope.instanceKey,
      projectId: prev?.projectId ?? '',
      tensorId: prev?.tensorId ?? '',
      elementId: prev?.elementId ?? '',
      revision: prev?.revision ?? 0,
      language: prev?.language ?? 'javascript',
      status: flowStatus,
      progress: job.progress,
      ...(typeof resData.reason === 'string' ? { reason: resData.reason } : { reason: 'cancelled' }),
      error: job.error,
      createdAt: prev?.createdAt ?? job.createdAt,
      updatedAt: Date.now(),
    }
    this.saveHistoryRecord(record)
    return {
      operationId: cleanId,
      source: 'flow-engine',
      offline: false,
      task: {
        jobId: typeof resData.jobId === 'string' ? resData.jobId : cleanId,
        operationId: cleanId,
        status: flowStatus,
        progress: job.progress,
        reason: record.reason,
      },
      record,
    }
  }

  public listHistory(): readonly UniLabHistoryRecord[] {
    return Object.values(this.readHistoryMap()).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  public getHistoryEntry(operationId: string): UniLabHistoryRecord | null {
    return this.readHistoryMap()[operationId] ?? null
  }

  /**
   * 仅释放工作台本地视图与管理器，绝不取消后端 FlowEngine 正在运行的任务
   */
  public dispose(): void {
    this.disposed = true
    this.deskManager.dispose()
  }
}

export function createUniLabRuntime(options: UniLabRuntimeOptions = {}): UniLabRuntime {
  return new UniLabRuntime(options)
}

export interface UniLabSubpluginOptions extends UniLabRuntimeOptions {
  readonly onCreated?: (runtime: UniLabRuntime) => void
}

export function createUniLabSubpluginModule(options: UniLabSubpluginOptions = {}): SubpluginModule {
  return {
    setup(api: SubpluginApi) {
      const runtime = createUniLabRuntime(options)
      options.onCreated?.(runtime)

      const hasOpt = (cap: SubpluginApi['grantedOptionalCapabilities'][number]): boolean =>
        api.grantedOptionalCapabilities.includes(cap)

      let windowSvc: WorkbenchWindowAdapter | undefined
      try {
        windowSvc = api.hostService<WorkbenchWindowAdapter>('union.workbench.window')
      } catch {
        windowSvc = undefined
      }

      let cmdSvc: WorkbenchCommandAdapter | undefined
      try {
        cmdSvc = api.hostService<WorkbenchCommandAdapter>('union.workbench.commands')
      } catch {
        cmdSvc = undefined
      }

      const cleanups: Array<() => void> = []
      const regCmd = (id: string, handler: (...args: unknown[]) => unknown) => {
        if (cmdSvc) {
          cleanups.push(cmdSvc.registerCommand(id, handler))
        }
        api.registerContribution('command', id, handler)
      }

      const tryEmitSelection = (operationId: string) => {
        try {
          const selectionSvc = api.hostService<WorkbenchSelectionAdapter>('union.selection')
          selectionSvc.emitSelection({
            moduleId: 'unilab',
            kind: 'lab-operation',
            itemIds: [operationId],
            primaryId: operationId,
          })
        } catch {
          // selection.emit is optional
        }
      }

      regCmd('unilab.open', () => {
        const available = runtime.isFlowEngineAvailable()
        if (!available && hasOpt('ui.notify')) {
          windowSvc?.notify('warning', 'UniFlowEngine 未连接，UniLab 以只读预览与离线历史模式打开')
        }
        return {
          moduleId: 'unilab',
          flowAvailable: available,
          historyCount: runtime.listHistory().length,
        }
      })

      regCmd('unilab.previewCell', (cell: unknown) => {
        return runtime.previewCell(cell as UniLabCellDescriptor)
      })

      regCmd('unilab.runCell', async (input: unknown) => {
        if (!hasOpt('gateway.client')) {
          throw new ComputeModuleError('FLOW_ENGINE_UNAVAILABLE', 'unilab', '当前策略未授予 gateway.client 能力，禁止执行代码格')
        }
        const req = input as UniLabSubmitOptions
        const outcome = await runtime.submitCell(req)
        tryEmitSelection(outcome.operationId)
        return outcome
      })

      regCmd('unilab.reconcile', async (operationId: unknown) => {
        return runtime.reconcileOperation(String(operationId ?? ''))
      })

      regCmd('unilab.cancel', async (operationId: unknown) => {
        return runtime.cancelOperation(String(operationId ?? ''))
      })

      regCmd('unilab.history', () => {
        return runtime.listHistory()
      })

      regCmd('unilab.localTerminal', (cmd: unknown) => {
        return runtime.executeLocalShellBypass(typeof cmd === 'string' ? cmd : 'terminal')
      })

      api.registerContribution('view', 'unilab.main', () => ({
        moduleId: 'unilab',
        flowAvailable: runtime.isFlowEngineAvailable(),
        history: runtime.listHistory(),
      }))

      api.onDispose(() => {
        for (let i = cleanups.length - 1; i >= 0; i--) {
          try {
            cleanups[i]()
          } catch {
            // ignore cleanup errors
          }
        }
        runtime.dispose()
      })
    },
  }
}
