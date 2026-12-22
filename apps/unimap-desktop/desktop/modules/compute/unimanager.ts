import type { AnyDocument, MindMapDocument } from '@/types'
import { createDeskOperationManager, type DeskJobRecord, type DeskOperationManager } from '@/workflow/desk'
import {
  CrossWindowRevisionCoordinator,
  OfflineDocumentMirror,
  RevisionConflictError,
} from '@/services/offlineMigration'
import {
  sanitizeWorkbenchData,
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

export type UniManagerStateGroup = 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled'
export type UniManagerMilestoneStatus = 'planned' | 'in-progress' | 'completed' | 'missed'
export type UniManagerPriority = 'urgent' | 'high' | 'medium' | 'low' | 'none'

export interface UniManagerTask {
  readonly id: string
  readonly projectId: string
  readonly projectKey: string
  readonly identifier: string
  readonly title: string
  readonly descriptionMd: string
  readonly stateGroup: UniManagerStateGroup
  readonly stateName: string
  readonly priority: UniManagerPriority
  readonly milestoneId: string | null
  readonly version: number
  readonly canonicalHash: string
  readonly updatedAt: number
}

export interface UniManagerMilestone {
  readonly id: string
  readonly projectId: string
  readonly projectKey: string
  readonly name: string
  readonly description: string
  readonly status: UniManagerMilestoneStatus
  readonly targetDate: string | null
  readonly gateCriteria: string
  readonly version: number
  readonly canonicalHash: string
  readonly updatedAt: number
}

export interface UniManagerHistoryEntry {
  readonly id: string
  readonly entityKind: 'task' | 'milestone' | 'sync'
  readonly entityId: string
  readonly action: string
  readonly summary: string
  readonly fromState?: string
  readonly toState?: string
  readonly version?: number
  readonly operationId?: string
  readonly actorWindowId: string
  readonly recordedAt: number
}

export interface UniManagerPreservedDraft {
  readonly entityKind: 'task' | 'milestone'
  readonly entityId: string
  readonly baseVersion: number
  readonly baseHash: string
  readonly patch: Record<string, unknown>
  readonly savedAt: number
  readonly windowId: string
}

export interface UniManagerOfflineSnapshot {
  readonly workspaceId: string
  readonly instanceKey: string
  readonly connected: boolean
  readonly offlineReadOnly: boolean
  readonly projectId: string | null
  readonly projectKey: string | null
  readonly tasks: readonly UniManagerTask[]
  readonly milestones: readonly UniManagerMilestone[]
  readonly history: readonly UniManagerHistoryEntry[]
  readonly updatedAt: number
}

export interface UniManagerGatewayClient {
  isConnected?: () => boolean
  syncSnapshot(params: { readonly workspaceId: string; readonly projectId?: string }): Promise<{
    readonly projectId: string
    readonly projectKey: string
    readonly tasks: readonly UniManagerTask[]
    readonly milestones: readonly UniManagerMilestone[]
    readonly history?: readonly UniManagerHistoryEntry[]
    readonly syncedAt: number
  }>
  getTask?(taskId: string): Promise<UniManagerTask | null>
  getMilestone?(milestoneId: string): Promise<UniManagerMilestone | null>
  updateTask?(params: {
    readonly taskId: string
    readonly expectedVersion: number
    readonly expectedHash: string
    readonly patch: {
      readonly title?: string
      readonly descriptionMd?: string
      readonly stateGroup?: UniManagerStateGroup
      readonly stateName?: string
      readonly priority?: UniManagerPriority
      readonly milestoneId?: string | null
    }
  }): Promise<UniManagerTask>
  updateMilestone?(params: {
    readonly milestoneId: string
    readonly expectedVersion: number
    readonly expectedHash: string
    readonly patch: {
      readonly name?: string
      readonly description?: string
      readonly status?: UniManagerMilestoneStatus
      readonly targetDate?: string | null
      readonly gateCriteria?: string
    }
  }): Promise<UniManagerMilestone>
  createTask?(params: {
    readonly operationId: string
    readonly projectId: string
    readonly projectKey: string
    readonly flowId: string
    readonly title: string
    readonly targetVersion: string
  }): Promise<{
    readonly operationId: string
    readonly status: 'committed' | 'stale' | 'unknown'
    readonly task?: UniManagerTask
    readonly replayed?: boolean
  }>
  getCreateTaskStatus?(operationId: string): Promise<{
    readonly operationId: string
    readonly status: 'committed' | 'stale' | 'unknown' | 'not_found'
    readonly task?: UniManagerTask
  }>
}

export interface UniManagerRuntimeOptions {
  readonly windowId?: string
  readonly storage?: StorageLike | null
  readonly mirror?: OfflineDocumentMirror
  readonly revisionCoordinator?: CrossWindowRevisionCoordinator
  readonly session?: WorkbenchBusinessSession | null
  readonly scope?: Partial<ComputeWorkspaceScope>
  readonly gatewayClient?: UniManagerGatewayClient | null
  readonly now?: () => number
}

const SNAPSHOT_KEY = 'snapshot:v1'
const DRAFTS_KEY = 'conflict-drafts:v1'

function toRevisionDoc(
  entityKind: 'task' | 'milestone',
  entity: UniManagerTask | UniManagerMilestone,
): AnyDocument {
  const name = entityKind === 'task' ? (entity as UniManagerTask).title : (entity as UniManagerMilestone).name
  return {
    id: `unimanager:${entityKind}:${entity.id}`,
    name,
    type: 'mindmap',
    version: '1.0.0',
    layout: 'mind',
    theme: 'light',
    connectionStyle: 'curve',
    root: {
      id: `unimanager:${entityKind}:${entity.id}:root`,
      text: name,
      isExpanded: true,
      data: {
        note: JSON.stringify({
          version: entity.version,
          canonicalHash: entity.canonicalHash,
          state:
            entityKind === 'task'
              ? (entity as UniManagerTask).stateName
              : (entity as UniManagerMilestone).status,
        }),
      },
      children: [],
    },
    createdAt: entity.updatedAt,
    updatedAt: entity.updatedAt,
  } satisfies MindMapDocument
}

export function computeTaskHash(task: Omit<UniManagerTask, 'canonicalHash'>): string {
  return computePayloadDigest({
    id: task.id,
    projectId: task.projectId,
    title: task.title,
    descriptionMd: task.descriptionMd,
    stateGroup: task.stateGroup,
    stateName: task.stateName,
    priority: task.priority,
    milestoneId: task.milestoneId,
    version: task.version,
  })
}

export function computeMilestoneHash(ms: Omit<UniManagerMilestone, 'canonicalHash'>): string {
  return computePayloadDigest({
    id: ms.id,
    projectId: ms.projectId,
    name: ms.name,
    description: ms.description,
    status: ms.status,
    targetDate: ms.targetDate,
    gateCriteria: ms.gateCriteria,
    version: ms.version,
  })
}

export class UniManagerRuntime {
  public readonly moduleId = 'unimanager' as const
  public readonly windowId: string
  private readonly scope: ComputeWorkspaceScope
  private readonly scopedStorage: StorageLike
  private readonly mirror: OfflineDocumentMirror
  private readonly revisionCoordinator: CrossWindowRevisionCoordinator
  private readonly session: WorkbenchBusinessSession | null
  private gatewayClient: UniManagerGatewayClient | null
  private readonly nowFn: () => number
  private readonly deskManager: DeskOperationManager
  private readonly loadedTasks = new Map<string, { version: number; hash: string }>()
  private readonly loadedMilestones = new Map<string, { version: number; hash: string }>()
  private disposed = false

  constructor(options: UniManagerRuntimeOptions = {}) {
    this.session = options.session ?? null
    this.scope = resolveComputeScope(this.session, options.scope)
    this.windowId = options.windowId ?? `win-${generateComputeOperationId('um').slice(0, 8)}`
    this.scopedStorage = createWorkspaceScopedStorage(options.storage, this.scope, 'unimanager')
    this.mirror = options.mirror ?? new OfflineDocumentMirror(this.scopedStorage)
    this.revisionCoordinator =
      options.revisionCoordinator ??
      new CrossWindowRevisionCoordinator({
        storage: this.scopedStorage,
        windowId: this.windowId,
        enableBroadcast: false,
      })
    this.gatewayClient = options.gatewayClient ?? null
    this.nowFn = options.now ?? (() => Date.now())

    this.deskManager = createDeskOperationManager({
      storage: this.scopedStorage,
      callFn: async <T>(action: string, input: object = {}): Promise<T> => {
        return this.handleDeskAction(action, input as Record<string, unknown>) as Promise<T>
      },
    })
  }

  public getScope(): ComputeWorkspaceScope {
    return this.scope
  }

  public setGatewayClient(client: UniManagerGatewayClient | null): void {
    this.gatewayClient = client
  }

  public isGatewayConnected(): boolean {
    if (!this.gatewayClient) return false
    if (typeof this.gatewayClient.isConnected === 'function') {
      try {
        if (!this.gatewayClient.isConnected()) return false
      } catch {
        return false
      }
    }
    if (this.session) {
      const st = this.session.getStatus()
      if (st === 'disconnected' || st === 'revoked' || st === 'logged_out') return false
    }
    return true
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new ComputeModuleError('UNAVAILABLE', 'unimanager', 'UniManager 视图实例已关闭')
    }
    assertComputeSessionAuthorized('unimanager', this.session)
  }

  private defaultSnapshot(): UniManagerOfflineSnapshot {
    return {
      workspaceId: this.scope.workspaceId,
      instanceKey: this.scope.instanceKey,
      connected: this.isGatewayConnected(),
      offlineReadOnly: !this.isGatewayConnected(),
      projectId: null,
      projectKey: null,
      tasks: [],
      milestones: [],
      history: [],
      updatedAt: this.nowFn(),
    }
  }

  private readSnapshot(): UniManagerOfflineSnapshot {
    const raw = this.scopedStorage.getItem(SNAPSHOT_KEY)
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as UniManagerOfflineSnapshot
        if (parsed && parsed.workspaceId === this.scope.workspaceId) {
          return parsed
        }
      } catch {
        // fallback to mirror
      }
    }
    const mirrored = readComputeMirrorDocument<UniManagerOfflineSnapshot>(
      this.mirror.getCachedDocument(computeMirrorDocId('unimanager', this.scope.workspaceId), this.scope.instanceKey),
    )
    if (mirrored && mirrored.workspaceId === this.scope.workspaceId) {
      return mirrored
    }
    return this.defaultSnapshot()
  }

  private writeSnapshot(snapshot: UniManagerOfflineSnapshot): UniManagerOfflineSnapshot {
    const clean = sanitizeWorkbenchData(snapshot) as UniManagerOfflineSnapshot
    this.scopedStorage.setItem(SNAPSHOT_KEY, JSON.stringify(clean))
    this.mirror.cacheDocument(
      buildComputeMirrorDocument({
        moduleId: 'unimanager',
        workspaceId: this.scope.workspaceId,
        title: `UniManager 任务与里程碑离线镜像 (${this.scope.workspaceId})`,
        payload: clean as unknown as Record<string, unknown>,
        updatedAt: clean.updatedAt,
      }),
      this.scope.instanceKey,
      this.scope.workspaceId,
    )
    return clean
  }

  private revScope() {
    return {
      instanceKey: this.scope.instanceKey,
      workspaceId: this.scope.workspaceId,
    }
  }

  public getSnapshot(): UniManagerOfflineSnapshot {
    const snap = this.readSnapshot()
    const connected = this.isGatewayConnected()
    return {
      ...snap,
      connected,
      offlineReadOnly: !connected,
    }
  }

  public listTasks(): readonly UniManagerTask[] {
    return this.readSnapshot().tasks
  }

  public listMilestones(): readonly UniManagerMilestone[] {
    return this.readSnapshot().milestones
  }

  public listOfflineHistory(): readonly UniManagerHistoryEntry[] {
    return this.readSnapshot().history
  }

  private readDrafts(): Record<string, UniManagerPreservedDraft> {
    const raw = this.scopedStorage.getItem(DRAFTS_KEY)
    if (!raw) return {}
    try {
      const parsed = JSON.parse(raw) as Record<string, UniManagerPreservedDraft>
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  private saveDraft(draft: UniManagerPreservedDraft): void {
    const drafts = this.readDrafts()
    drafts[`${draft.entityKind}:${draft.entityId}`] = draft
    this.scopedStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts))
  }

  public getPreservedDraft(entityKind: 'task' | 'milestone', entityId: string): UniManagerPreservedDraft | null {
    return this.readDrafts()[`${entityKind}:${entityId}`] ?? null
  }

  public discardPreservedDraft(entityKind: 'task' | 'milestone', entityId: string): void {
    const drafts = this.readDrafts()
    delete drafts[`${entityKind}:${entityId}`]
    this.scopedStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts))
    this.revisionCoordinator.discardDraft(`unimanager:${entityKind}:${entityId}`, this.revScope())
  }

  /**
   * 同步工作区任务与里程碑；网关断开时自动返回 OfflineDocumentMirror 中保存的可读历史，不丢失先前记录
   */
  public async syncState(projectId?: string): Promise<UniManagerOfflineSnapshot> {
    this.assertNotDisposed()
    const current = this.readSnapshot()
    if (!this.isGatewayConnected() || !this.gatewayClient) {
      return {
        ...current,
        connected: false,
        offlineReadOnly: true,
      }
    }

    const remote = await this.gatewayClient.syncSnapshot({
      workspaceId: this.scope.workspaceId,
      projectId,
    })
    const now = remote.syncedAt ?? this.nowFn()

    for (const task of remote.tasks) {
      this.loadedTasks.set(task.id, { version: task.version, hash: task.canonicalHash })
      this.revisionCoordinator.recordLoad(toRevisionDoc('task', task), this.revScope())
    }
    for (const ms of remote.milestones) {
      this.loadedMilestones.set(ms.id, { version: ms.version, hash: ms.canonicalHash })
      this.revisionCoordinator.recordLoad(toRevisionDoc('milestone', ms), this.revScope())
    }

    const mergedHistory: UniManagerHistoryEntry[] = [...(remote.history ?? [])]
    const seenHistory = new Set(mergedHistory.map(h => h.id))
    for (const old of current.history) {
      if (!seenHistory.has(old.id)) {
        mergedHistory.push(old)
        seenHistory.add(old.id)
      }
    }
    mergedHistory.unshift({
      id: `sync-${now}-${Math.random().toString(16).slice(2, 6)}`,
      entityKind: 'sync',
      entityId: remote.projectId,
      action: 'sync',
      summary: `已同步 ${remote.tasks.length} 项任务与 ${remote.milestones.length} 个里程碑`,
      actorWindowId: this.windowId,
      recordedAt: now,
    })
    mergedHistory.sort((a, b) => b.recordedAt - a.recordedAt)

    return this.writeSnapshot({
      workspaceId: this.scope.workspaceId,
      instanceKey: this.scope.instanceKey,
      connected: true,
      offlineReadOnly: false,
      projectId: remote.projectId,
      projectKey: remote.projectKey,
      tasks: remote.tasks,
      milestones: remote.milestones,
      history: mergedHistory.slice(0, 200),
      updatedAt: now,
    })
  }

  public openTask(task: UniManagerTask): UniManagerTask {
    this.assertNotDisposed()
    this.loadedTasks.set(task.id, { version: task.version, hash: task.canonicalHash })
    this.revisionCoordinator.recordLoad(toRevisionDoc('task', task), this.revScope())
    return task
  }

  public openMilestone(ms: UniManagerMilestone): UniManagerMilestone {
    this.assertNotDisposed()
    this.loadedMilestones.set(ms.id, { version: ms.version, hash: ms.canonicalHash })
    this.revisionCoordinator.recordLoad(toRevisionDoc('milestone', ms), this.revScope())
    return ms
  }

  /**
   * 更新任务状态/字段（带跨窗口与远端陈旧版本冲突检测，冲突时拒绝覆盖并保留草稿）
   */
  public async updateTaskState(params: {
    readonly taskId: string
    readonly patch: {
      readonly title?: string
      readonly descriptionMd?: string
      readonly stateGroup?: UniManagerStateGroup
      readonly stateName?: string
      readonly priority?: UniManagerPriority
      readonly milestoneId?: string | null
    }
    readonly expectedVersion?: number
    readonly overwriteVersion?: number
  }): Promise<UniManagerTask> {
    this.assertNotDisposed()
    assertSafeComputeInput('unimanager', params, 'unimanager.updateTaskState')

    const snap = this.readSnapshot()
    const cached = snap.tasks.find(t => t.id === params.taskId)
    const loaded = this.loadedTasks.get(params.taskId)
    const baseVersion = params.expectedVersion ?? loaded?.version ?? cached?.version ?? 1
    const baseHash = loaded?.hash ?? cached?.canonicalHash ?? ''

    if (!this.isGatewayConnected() || !this.gatewayClient?.updateTask) {
      this.saveDraft({
        entityKind: 'task',
        entityId: params.taskId,
        baseVersion,
        baseHash,
        patch: params.patch as Record<string, unknown>,
        savedAt: this.nowFn(),
        windowId: this.windowId,
      })
      throw new ComputeModuleError(
        'OFFLINE_READ_ONLY',
        'unimanager',
        'Gateway 已断开，离线模式下任务与里程碑历史只读；未提交修改已保留为本地草稿',
        { details: { entityKind: 'task', entityId: params.taskId, baseVersion } },
      )
    }

    // 1. Check live Gateway state if getTask is available
    const remote = this.gatewayClient.getTask ? await this.gatewayClient.getTask(params.taskId) : cached ?? null
    if (!remote) {
      throw new ComputeModuleError('NOT_FOUND', 'unimanager', `未找到任务 ${params.taskId}`)
    }

    const effectiveVersion = params.overwriteVersion ?? baseVersion
    if (
      remote.version !== effectiveVersion ||
      (params.overwriteVersion === undefined && baseHash && remote.canonicalHash !== baseHash)
    ) {
      this.saveDraft({
        entityKind: 'task',
        entityId: params.taskId,
        baseVersion,
        baseHash,
        patch: params.patch as Record<string, unknown>,
        savedAt: this.nowFn(),
        windowId: this.windowId,
      })
      throw new ComputeModuleError(
        'STALE_EDIT_CONFLICT',
        'unimanager',
        `检测到任务 ${remote.identifier} 存在陈旧编辑冲突（本地基于 v${baseVersion}，远端当前为 v${remote.version}），已拒绝静默覆盖并保留草稿`,
        {
          details: {
            entityKind: 'task',
            entityId: params.taskId,
            identifier: remote.identifier,
            baseVersion,
            currentVersion: remote.version,
            remoteHash: remote.canonicalHash,
            preservedDraft: true,
          },
        },
      )
    }

    // 2. Coordinate cross-window revision check via #126 CrossWindowRevisionCoordinator
    const draftDoc = toRevisionDoc('task', {
      ...remote,
      ...params.patch,
      title: params.patch.title ?? remote.title,
      stateName: params.patch.stateName ?? remote.stateName,
      version: remote.version,
      canonicalHash: remote.canonicalHash,
    })

    let updatedTask: UniManagerTask
    try {
      const saved = await this.revisionCoordinator.saveWithConflictCheck(
        draftDoc,
        async () => {
          return this.gatewayClient!.updateTask!({
            taskId: params.taskId,
            expectedVersion: remote.version,
            expectedHash: remote.canonicalHash,
            patch: params.patch,
          })
        },
        {
          scope: this.revScope(),
          ...(params.overwriteVersion !== undefined ? { overwriteRevision: params.overwriteVersion } : {}),
        },
      )
      updatedTask = saved.result
    } catch (err) {
      if (err instanceof RevisionConflictError) {
        this.saveDraft({
          entityKind: 'task',
          entityId: params.taskId,
          baseVersion: err.baseRevision,
          baseHash,
          patch: params.patch as Record<string, unknown>,
          savedAt: this.nowFn(),
          windowId: this.windowId,
        })
        throw new ComputeModuleError(
          'STALE_EDIT_CONFLICT',
          'unimanager',
          `跨窗口修订冲突：任务 ${remote.identifier} 已被其他窗口修改，已拒绝覆盖并保留草稿`,
          {
            details: {
              entityKind: 'task',
              entityId: params.taskId,
              baseVersion: err.baseRevision,
              currentVersion: err.currentRevision,
              preservedDraft: true,
            },
          },
        )
      }
      throw err
    }

    this.loadedTasks.set(updatedTask.id, { version: updatedTask.version, hash: updatedTask.canonicalHash })
    this.discardPreservedDraft('task', params.taskId)

    const now = this.nowFn()
    const historyEntry: UniManagerHistoryEntry = {
      id: `task-upd-${now}-${Math.random().toString(16).slice(2, 6)}`,
      entityKind: 'task',
      entityId: updatedTask.id,
      action: 'updateState',
      summary: `${updatedTask.identifier} 状态更新为 ${updatedTask.stateName} (v${updatedTask.version})`,
      fromState: remote.stateName,
      toState: updatedTask.stateName,
      version: updatedTask.version,
      actorWindowId: this.windowId,
      recordedAt: now,
    }

    const latestSnap = this.readSnapshot()
    this.writeSnapshot({
      ...latestSnap,
      connected: true,
      offlineReadOnly: false,
      tasks: [updatedTask, ...latestSnap.tasks.filter(t => t.id !== updatedTask.id)],
      history: [historyEntry, ...latestSnap.history].slice(0, 200),
      updatedAt: now,
    })

    return updatedTask
  }

  /**
   * 更新里程碑状态/门禁条件（带陈旧编辑冲突检测与草稿保留）
   */
  public async updateMilestone(params: {
    readonly milestoneId: string
    readonly patch: {
      readonly name?: string
      readonly description?: string
      readonly status?: UniManagerMilestoneStatus
      readonly targetDate?: string | null
      readonly gateCriteria?: string
    }
    readonly expectedVersion?: number
    readonly overwriteVersion?: number
  }): Promise<UniManagerMilestone> {
    this.assertNotDisposed()
    assertSafeComputeInput('unimanager', params, 'unimanager.updateMilestone')

    const snap = this.readSnapshot()
    const cached = snap.milestones.find(m => m.id === params.milestoneId)
    const loaded = this.loadedMilestones.get(params.milestoneId)
    const baseVersion = params.expectedVersion ?? loaded?.version ?? cached?.version ?? 1
    const baseHash = loaded?.hash ?? cached?.canonicalHash ?? ''

    if (!this.isGatewayConnected() || !this.gatewayClient?.updateMilestone) {
      this.saveDraft({
        entityKind: 'milestone',
        entityId: params.milestoneId,
        baseVersion,
        baseHash,
        patch: params.patch as Record<string, unknown>,
        savedAt: this.nowFn(),
        windowId: this.windowId,
      })
      throw new ComputeModuleError(
        'OFFLINE_READ_ONLY',
        'unimanager',
        'Gateway 已断开，离线模式下里程碑历史只读；本地修改已保留为草稿',
        { details: { entityKind: 'milestone', entityId: params.milestoneId, baseVersion } },
      )
    }

    const remote = this.gatewayClient.getMilestone
      ? await this.gatewayClient.getMilestone(params.milestoneId)
      : cached ?? null
    if (!remote) {
      throw new ComputeModuleError('NOT_FOUND', 'unimanager', `未找到里程碑 ${params.milestoneId}`)
    }

    const effectiveVersion = params.overwriteVersion ?? baseVersion
    if (
      remote.version !== effectiveVersion ||
      (params.overwriteVersion === undefined && baseHash && remote.canonicalHash !== baseHash)
    ) {
      this.saveDraft({
        entityKind: 'milestone',
        entityId: params.milestoneId,
        baseVersion,
        baseHash,
        patch: params.patch as Record<string, unknown>,
        savedAt: this.nowFn(),
        windowId: this.windowId,
      })
      throw new ComputeModuleError(
        'STALE_EDIT_CONFLICT',
        'unimanager',
        `检测到里程碑「${remote.name}」存在陈旧编辑冲突（本地基于 v${baseVersion}，远端当前为 v${remote.version}），已拒绝静默覆盖并保留草稿`,
        {
          details: {
            entityKind: 'milestone',
            entityId: params.milestoneId,
            baseVersion,
            currentVersion: remote.version,
            remoteHash: remote.canonicalHash,
            preservedDraft: true,
          },
        },
      )
    }

    const draftDoc = toRevisionDoc('milestone', {
      ...remote,
      ...params.patch,
      name: params.patch.name ?? remote.name,
      status: params.patch.status ?? remote.status,
      version: remote.version,
      canonicalHash: remote.canonicalHash,
    })

    let updatedMs: UniManagerMilestone
    try {
      const saved = await this.revisionCoordinator.saveWithConflictCheck(
        draftDoc,
        async () => {
          return this.gatewayClient!.updateMilestone!({
            milestoneId: params.milestoneId,
            expectedVersion: remote.version,
            expectedHash: remote.canonicalHash,
            patch: params.patch,
          })
        },
        {
          scope: this.revScope(),
          ...(params.overwriteVersion !== undefined ? { overwriteRevision: params.overwriteVersion } : {}),
        },
      )
      updatedMs = saved.result
    } catch (err) {
      if (err instanceof RevisionConflictError) {
        this.saveDraft({
          entityKind: 'milestone',
          entityId: params.milestoneId,
          baseVersion: err.baseRevision,
          baseHash,
          patch: params.patch as Record<string, unknown>,
          savedAt: this.nowFn(),
          windowId: this.windowId,
        })
        throw new ComputeModuleError(
          'STALE_EDIT_CONFLICT',
          'unimanager',
          `跨窗口修订冲突：里程碑「${remote.name}」已被其他窗口修改，已拒绝覆盖并保留草稿`,
          {
            details: {
              entityKind: 'milestone',
              entityId: params.milestoneId,
              baseVersion: err.baseRevision,
              currentVersion: err.currentRevision,
              preservedDraft: true,
            },
          },
        )
      }
      throw err
    }

    this.loadedMilestones.set(updatedMs.id, { version: updatedMs.version, hash: updatedMs.canonicalHash })
    this.discardPreservedDraft('milestone', params.milestoneId)

    const now = this.nowFn()
    const historyEntry: UniManagerHistoryEntry = {
      id: `ms-upd-${now}-${Math.random().toString(16).slice(2, 6)}`,
      entityKind: 'milestone',
      entityId: updatedMs.id,
      action: 'updateMilestone',
      summary: `里程碑「${updatedMs.name}」更新为 ${updatedMs.status} (v${updatedMs.version})`,
      fromState: remote.status,
      toState: updatedMs.status,
      version: updatedMs.version,
      actorWindowId: this.windowId,
      recordedAt: now,
    }

    const latestSnap = this.readSnapshot()
    this.writeSnapshot({
      ...latestSnap,
      connected: true,
      offlineReadOnly: false,
      milestones: [updatedMs, ...latestSnap.milestones.filter(m => m.id !== updatedMs.id)],
      history: [historyEntry, ...latestSnap.history].slice(0, 200),
      updatedAt: now,
    })

    return updatedMs
  }

  private async handleDeskAction(action: string, input: Record<string, unknown>): Promise<DeskJobRecord> {
    const opId = String(input.operation ?? '')
    if (!this.isGatewayConnected() || !this.gatewayClient) {
      throw new ComputeModuleError('GATEWAY_DISCONNECTED', 'unimanager', 'UniGateway 未连接，无法执行建单或对账')
    }

    if (action === 'submit') {
      if (!this.gatewayClient.createTask) {
        throw new ComputeModuleError('UNAVAILABLE', 'unimanager', '网关未提供 createTask 能力')
      }
      const res = await this.gatewayClient.createTask({
        operationId: opId,
        projectId: String(input.projectId ?? ''),
        projectKey: String(input.projectKey ?? ''),
        flowId: String(input.flowId ?? 'workbench'),
        title: sanitizeWorkbenchText(String(input.title ?? '')),
        targetVersion: String(input.targetVersion ?? ''),
      })
      const now = this.nowFn()
      return {
        operation: opId,
        kind: 'manager',
        status: res.status === 'committed' ? 'succeeded' : 'failed',
        progress: 100,
        error: res.status === 'stale' ? 'STALE_TARGET' : null,
        input,
        createdAt: now,
        updatedAt: now,
        result: {
          workflowStatus: res.status,
          ...(res.task ? { task: res.task } : {}),
        },
      }
    }

    if (action === 'status') {
      if (!this.gatewayClient.getCreateTaskStatus) {
        const snap = this.readSnapshot()
        const found = snap.history.find(h => h.operationId === opId)
        if (!found) throw new ComputeModuleError('NOT_FOUND', 'unimanager', '未找到操作记录')
        return {
          operation: opId,
          kind: 'manager',
          status: 'succeeded',
          progress: 100,
          error: null,
          input,
          createdAt: found.recordedAt,
          updatedAt: found.recordedAt,
          result: { workflowStatus: 'committed' },
        }
      }
      const st = await this.gatewayClient.getCreateTaskStatus(opId)
      if (st.status === 'not_found') {
        throw new ComputeModuleError('NOT_FOUND', 'unimanager', '未找到操作回执')
      }
      return {
        operation: opId,
        kind: 'manager',
        status: st.status === 'committed' ? 'succeeded' : 'failed',
        progress: 100,
        error: st.status === 'stale' ? 'STALE_TARGET' : null,
        input,
        createdAt: this.nowFn(),
        updatedAt: this.nowFn(),
        result: {
          workflowStatus: st.status,
          ...(st.task ? { task: st.task } : {}),
        },
      }
    }

    throw new ComputeModuleError('INVALID_INPUT', 'unimanager', `不支持的操作: ${action}`)
  }

  public async createTaskIdempotent(params: {
    readonly operationId?: string
    readonly projectId: string
    readonly projectKey: string
    readonly flowId?: string
    readonly title: string
    readonly targetVersion: string
  }): Promise<{
    readonly operationId: string
    readonly deduplicated: boolean
    readonly status: 'committed' | 'stale' | 'unknown'
    readonly task?: UniManagerTask
  }> {
    this.assertNotDisposed()
    assertSafeComputeInput('unimanager', params, 'unimanager.createTaskIdempotent')
    if (!this.isGatewayConnected()) {
      throw new ComputeModuleError('OFFLINE_READ_ONLY', 'unimanager', 'Gateway 已断开，离线模式不允许创建远端任务')
    }
    const cleanTitle = params.title.trim()
    if (!cleanTitle) {
      throw new ComputeModuleError('INVALID_INPUT', 'unimanager', '任务标题不能为空')
    }
    const operationId = (params.operationId ?? generateComputeOperationId('mgr')).trim()
    const { job, deduplicated } = await this.deskManager.submitOperation({
      operation: operationId,
      kind: 'manager',
      input: {
        projectId: params.projectId,
        projectKey: params.projectKey,
        flowId: params.flowId ?? 'workbench',
        title: cleanTitle,
        targetVersion: params.targetVersion,
        workspaceId: this.scope.workspaceId,
      },
    })
    const res = (job.result ?? {}) as { workflowStatus?: 'committed' | 'stale' | 'unknown'; task?: UniManagerTask }
    if (res.task) {
      const snap = this.readSnapshot()
      const now = this.nowFn()
      this.loadedTasks.set(res.task.id, { version: res.task.version, hash: res.task.canonicalHash })
      this.revisionCoordinator.recordLoad(toRevisionDoc('task', res.task), this.revScope())
      const createdEntry: UniManagerHistoryEntry = {
        id: `create-${operationId}`,
        entityKind: 'task',
        entityId: res.task.id,
        action: 'createTask',
        summary: `创建任务 ${res.task.identifier}: ${res.task.title}`,
        toState: res.task.stateName,
        version: res.task.version,
        operationId,
        actorWindowId: this.windowId,
        recordedAt: now,
      }
      this.writeSnapshot({
        ...snap,
        tasks: [res.task, ...snap.tasks.filter(t => t.id !== res.task!.id)],
        history: [createdEntry, ...snap.history].slice(0, 200),
        updatedAt: now,
      })
    }
    return {
      operationId,
      deduplicated,
      status: res.workflowStatus ?? 'unknown',
      ...(res.task ? { task: res.task } : {}),
    }
  }

  public async reconcileOperation(operationId: string): Promise<DeskJobRecord> {
    this.assertNotDisposed()
    return this.deskManager.reconcileOperation(operationId)
  }

  public dispose(): void {
    this.disposed = true
    this.deskManager.dispose()
    this.revisionCoordinator.dispose()
  }
}

export function createUniManagerRuntime(options: UniManagerRuntimeOptions = {}): UniManagerRuntime {
  return new UniManagerRuntime(options)
}

export interface UniManagerSubpluginOptions extends UniManagerRuntimeOptions {
  readonly onCreated?: (runtime: UniManagerRuntime) => void
}

export function createUniManagerSubpluginModule(options: UniManagerSubpluginOptions = {}): SubpluginModule {
  return {
    setup(api: SubpluginApi) {
      const runtime = createUniManagerRuntime(options)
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

      const tryEmitSelection = (taskId: string) => {
        try {
          const selectionSvc = api.hostService<WorkbenchSelectionAdapter>('union.selection')
          selectionSvc.emitSelection({
            moduleId: 'unimanager',
            kind: 'manager-task',
            itemIds: [taskId],
            primaryId: taskId,
          })
        } catch {
          // selection.emit is optional
        }
      }

      regCmd('unimanager.open', () => {
        const snap = runtime.getSnapshot()
        if (!snap.connected && hasOpt('ui.notify')) {
          windowSvc?.notify('warning', 'UniGateway 已断开，UniManager 正以只读离线历史模式展示缓存快照')
        }
        return snap
      })

      regCmd('unimanager.sync', (projectId: unknown) => {
        if (!hasOpt('gateway.client')) {
          return runtime.getSnapshot()
        }
        return runtime.syncState(typeof projectId === 'string' ? projectId : undefined)
      })

      regCmd('unimanager.updateTask', async (params: unknown) => {
        const updated = await runtime.updateTaskState(
          params as Parameters<UniManagerRuntime['updateTaskState']>[0],
        )
        tryEmitSelection(updated.id)
        return updated
      })

      regCmd('unimanager.updateMilestone', (params: unknown) =>
        runtime.updateMilestone(params as Parameters<UniManagerRuntime['updateMilestone']>[0]),
      )

      regCmd('unimanager.createTask', (params: unknown) =>
        runtime.createTaskIdempotent(params as Parameters<UniManagerRuntime['createTaskIdempotent']>[0]),
      )

      regCmd('unimanager.history', () => runtime.listOfflineHistory())

      api.registerContribution('view', 'unimanager.main', () => runtime.getSnapshot())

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
