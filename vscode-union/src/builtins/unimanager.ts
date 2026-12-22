import { createHash, randomBytes, randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import { buildSidebarHtml } from '../../../vscode-unimanager/src/sidebarHtml'
import { buildWorkbenchHtml } from '../../../vscode-unimanager/src/workbenchHtml'
import {
  buildFolderMountModeItems,
  filterIssues,
  formatProfileFileName,
  groupIssuesByWorkflowState,
  resolveUniStorageHostAvailability,
  type UniStorageAvailabilityResult,
} from '../../../vscode-unimanager/src/managerHelpers'
import type {
  ManifestModuleRegistryEntry,
  VscodeDisposable,
  VscodeWebviewPanelLike,
  VscodeWebviewViewLike,
} from '../host/types.js'

export const moduleId = 'unimanager'
export const canonicalId = 'union.unimanager'
export const WORKBENCH_VIEW_TYPE = 'unimanager.workbench'
export const SIDEBAR_VIEW_TYPE = 'unimanager.sidebar'

interface VscodeUiHostFacade {
  getModuleMetadata(moduleId: string): {
    readonly registry: ManifestModuleRegistryEntry
    readonly viewTypes: Readonly<Record<string, 'tree' | 'webview'>>
  }
  openSkeletonPanel(opts: {
    readonly moduleId: string
    readonly viewType: string
    readonly title: string
    readonly html: string
  }): VscodeWebviewPanelLike
  showNotification(message: string): Promise<void>
}

interface ContextBusFacade {
  getActiveWorkspace(): { readonly workspaceId: string; readonly workspaceRoot?: string } | undefined
  subscribeWorkspace?(moduleId: string, fn: (ws: { readonly workspaceId: string }) => void): { dispose(): void }
}

interface CapabilitiesFacade {
  discoverModules(filter?: { readonly state?: string }): ReadonlyArray<{
    readonly id: string
    readonly state: string
    readonly capabilities: readonly string[]
  }>
  getModule(moduleId: string): { readonly id: string; readonly state: string; readonly capabilities: readonly string[] } | undefined
  hasCapability(moduleId: string, cap: string): boolean
}

interface SelectionFacade {
  emitSelection(input: {
    readonly moduleId: string
    readonly kind: string
    readonly itemIds: readonly string[]
    readonly primaryId?: string
  }): void
}

interface SessionBridgeFacade {
  openSession(input: { readonly moduleId: string; readonly workspaceId: string }): unknown
}

export type UniManagerStateGroup = 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled'
export type UniManagerMilestoneStatus = 'planned' | 'in-progress' | 'completed' | 'missed'
export type UniManagerPriority = 'urgent' | 'high' | 'medium' | 'low' | 'none'

export interface UniManagerTask {
  readonly id: string
  readonly workspaceId?: string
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
  readonly workspaceId?: string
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
  readonly userId: string
  readonly connected: boolean
  readonly offlineReadOnly: boolean
  readonly projectId: string | null
  readonly projectKey: string | null
  readonly tasks: readonly UniManagerTask[]
  readonly milestones: readonly UniManagerMilestone[]
  readonly history: readonly UniManagerHistoryEntry[]
  readonly updatedAt: number
}

export interface UniManagerGatewayAdapter {
  isConnected?: () => boolean
  syncSnapshot(params: { readonly workspaceId: string; readonly userId?: string; readonly projectId?: string }): Promise<{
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
    readonly projectId: string
    readonly projectKey: string
    readonly title: string
    readonly priority?: UniManagerPriority
    readonly milestoneId?: string | null
  }): Promise<UniManagerTask>
}

export interface UniManagerStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export class UniManagerModuleError extends Error {
  public readonly code: string
  public readonly moduleId = moduleId
  public readonly details?: Record<string, unknown>

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(sanitizeManagerText(message))
    this.name = 'UniManagerModuleError'
    this.code = code
    this.details = details
  }
}

const FORBIDDEN_KEYS = new Set([
  'adminToken',
  'admin_token',
  'managementToken',
  'managementSession',
  'planeApiKey',
  'plane_api_key',
  'backendEngine',
  'engineHost',
  'cordisContext',
  'secrets',
  'rawSecrets',
  'password',
  'token',
])

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{4,}\b/gi,
  /\b(?:access[_-]?token|auth[_-]?token|admin[_-]?token|plane[_-]?api[_-]?key|api[_-]?key|secret|password|passwd|credential)\s*[:=]\s*['"]?[^\s'",;}{)\]]+/gi,
  /\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|pat|mgmt|admin|plane)[_-][A-Za-z0-9_-]{4,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
]

const PERSONAL_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/\/(?:Users|home)\/[^\s'"`,;)}\]]+/gi,
  /(?:^|(?<=[\s'"`(=,:]))\/(?:Users|home)\/[^\s'"`,;)}\]]+/g,
  /(?:^|(?<=[\s'"`(=,:]))[A-Za-z]:\\Users\\[^\s'"`,;)}\]]+/gi,
]

export function sanitizeManagerText(raw: string, maxLen = 500): string {
  let clean = String(raw ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
  for (const pat of PERSONAL_PATH_PATTERNS) {
    clean = clean.replace(pat, '<redacted-path>')
  }
  for (const pat of SECRET_PATTERNS) {
    clean = clean.replace(pat, '[REDACTED]')
  }
  if (clean.length > maxLen) {
    return `${clean.slice(0, maxLen - 3)}...`
  }
  return clean
}

function assertSafeManagerInput(value: unknown, label = 'input'): void {
  if (!value || typeof value !== 'object') return
  const seen = new Set<unknown>()
  const walk = (node: unknown, curPath: string): void => {
    if (!node || typeof node !== 'object' || seen.has(node)) return
    seen.add(node)
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walk(node[i], `${curPath}[${i}]`)
      }
      return
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k)) {
        throw new UniManagerModuleError(
          'FORBIDDEN',
          `UniManager 严禁注入凭据或特权管理字段: ${curPath}.${k}`,
        )
      }
      walk(v, `${curPath}.${k}`)
    }
  }
  walk(value, label)
}

export function computeTaskCanonicalHash(task: Omit<UniManagerTask, 'canonicalHash'>): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        id: task.id,
        projectId: task.projectId,
        title: task.title,
        descriptionMd: task.descriptionMd,
        stateGroup: task.stateGroup,
        stateName: task.stateName,
        priority: task.priority,
        milestoneId: task.milestoneId,
        version: task.version,
      }),
      'utf8',
    )
    .digest('hex')
}

export function computeMilestoneCanonicalHash(ms: Omit<UniManagerMilestone, 'canonicalHash'>): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        id: ms.id,
        projectId: ms.projectId,
        name: ms.name,
        description: ms.description,
        status: ms.status,
        targetDate: ms.targetDate,
        gateCriteria: ms.gateCriteria,
        version: ms.version,
      }),
      'utf8',
    )
    .digest('hex')
}

function getVscodeApi(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('vscode') as typeof import('vscode')
  } catch {
    return null
  }
}

function createScopedStore(opts: {
  readonly workspaceId: string
  readonly userId: string
  readonly stateDir?: string
  readonly storage?: UniManagerStorageLike | null
  readonly fallbackMemory: Map<string, string>
}) {
  const scopeDigest = createHash('sha256')
    .update(JSON.stringify([opts.userId, opts.workspaceId, moduleId]), 'utf8')
    .digest('hex')
    .slice(0, 24)

  const baseDir = opts.stateDir || process.env.UNI_STATE_DIR?.trim() || ''
  const dir = baseDir ? path.join(baseDir, 'unimanager', scopeDigest) : ''

  return {
    scopeDigest,
    readJson<T>(key: string, defaultValue: T): T {
      const scopedKey = `union:unimanager:${scopeDigest}:${key}`
      if (opts.storage) {
        const raw = opts.storage.getItem(scopedKey)
        if (raw) {
          try {
            return JSON.parse(raw) as T
          } catch {
            return defaultValue
          }
        }
      }
      if (dir) {
        const file = path.join(dir, `${key}.json`)
        if (fs.existsSync(file)) {
          try {
            return JSON.parse(fs.readFileSync(file, 'utf8')) as T
          } catch {
            return defaultValue
          }
        }
      }
      const mem = opts.fallbackMemory.get(scopedKey)
      if (mem) {
        try {
          return JSON.parse(mem) as T
        } catch {
          return defaultValue
        }
      }
      return defaultValue
    },
    writeJson(key: string, value: unknown): void {
      const scopedKey = `union:unimanager:${scopeDigest}:${key}`
      const serialized = JSON.stringify(value)
      opts.fallbackMemory.set(scopedKey, serialized)
      if (opts.storage) {
        opts.storage.setItem(scopedKey, serialized)
      }
      if (dir) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        const file = path.join(dir, `${key}.json`)
        const tmp = `${file}.${randomUUID()}.tmp`
        const fd = fs.openSync(tmp, 'wx', 0o600)
        try {
          fs.writeFileSync(fd, serialized, 'utf8')
        } finally {
          fs.closeSync(fd)
        }
        fs.renameSync(tmp, file)
      }
    },
  }
}

export class UniManagerHostController {
  public readonly windowId: string
  #workspaceId: string
  #userId: string
  #stateDir?: string
  #storage?: UniManagerStorageLike | null
  #gatewayClient: UniManagerGatewayAdapter | null = null
  #nowFn: () => number = () => Date.now()
  #sessionAuthorized = true
  #disposed = false
  readonly #loadedTasks = new Map<string, { version: number; hash: string }>()
  readonly #loadedMilestones = new Map<string, { version: number; hash: string }>()
  readonly #memoryStore = new Map<string, string>()

  constructor(options: {
    readonly workspaceId: string
    readonly userId?: string
    readonly windowId?: string
    readonly stateDir?: string
    readonly storage?: UniManagerStorageLike | null
  }) {
    this.#workspaceId = options.workspaceId || 'empty-window'
    this.#userId = options.userId || 'local-user'
    this.windowId = options.windowId || `win-${randomUUID().slice(0, 8)}`
    this.#stateDir = options.stateDir
    this.#storage = options.storage
  }

  configure(options: {
    readonly gatewayClient?: UniManagerGatewayAdapter | null
    readonly stateDir?: string
    readonly storage?: UniManagerStorageLike | null
    readonly userId?: string
    readonly workspaceId?: string
    readonly now?: () => number
    readonly sessionAuthorized?: boolean
  }): void {
    if (options.gatewayClient !== undefined) this.#gatewayClient = options.gatewayClient
    if (options.stateDir !== undefined) this.#stateDir = options.stateDir
    if (options.storage !== undefined) this.#storage = options.storage
    if (options.userId !== undefined && options.userId.trim()) this.#userId = options.userId.trim()
    if (options.workspaceId !== undefined && options.workspaceId.trim()) this.#workspaceId = options.workspaceId.trim()
    if (options.now) this.#nowFn = options.now
    if (options.sessionAuthorized !== undefined) this.#sessionAuthorized = options.sessionAuthorized
  }

  switchWorkspace(workspaceId: string): UniManagerOfflineSnapshot {
    const next = String(workspaceId || '').trim() || 'empty-window'
    if (next !== this.#workspaceId) {
      this.#workspaceId = next
      this.#loadedTasks.clear()
      this.#loadedMilestones.clear()
    }
    return this.readSnapshot()
  }

  revokeSession(): void {
    this.#sessionAuthorized = false
  }

  dispose(): void {
    this.#disposed = true
  }

  #assertNotDisposed(): void {
    if (this.#disposed) {
      throw new UniManagerModuleError('UNAVAILABLE', 'UniManager 视图实例已释放')
    }
  }

  #assertAuthorized(targetWorkspaceId?: string): void {
    this.#assertNotDisposed()
    if (!this.#sessionAuthorized) {
      throw new UniManagerModuleError('FORBIDDEN', 'UniManager 会话未授权或已撤销，禁止访问或修改项目数据')
    }
    if (targetWorkspaceId && targetWorkspaceId !== this.#workspaceId) {
      throw new UniManagerModuleError(
        'FORBIDDEN',
        `禁止跨工作区访问：当前会话仅限 ${this.#workspaceId}，拒绝访问 ${targetWorkspaceId}`,
      )
    }
  }

  isGatewayConnected(): boolean {
    if (this.#disposed || !this.#sessionAuthorized || !this.#gatewayClient) return false
    if (typeof this.#gatewayClient.isConnected === 'function') {
      try {
        return Boolean(this.#gatewayClient.isConnected())
      } catch {
        return false
      }
    }
    return true
  }

  #store() {
    return createScopedStore({
      workspaceId: this.#workspaceId,
      userId: this.#userId,
      stateDir: this.#stateDir,
      storage: this.#storage,
      fallbackMemory: this.#memoryStore,
    })
  }

  readSnapshot(): UniManagerOfflineSnapshot {
    this.#assertAuthorized()
    const fallback: UniManagerOfflineSnapshot = {
      workspaceId: this.#workspaceId,
      userId: this.#userId,
      connected: this.isGatewayConnected(),
      offlineReadOnly: !this.isGatewayConnected(),
      projectId: null,
      projectKey: null,
      tasks: [],
      milestones: [],
      history: [],
      updatedAt: this.#nowFn(),
    }
    const stored = this.#store().readJson<UniManagerOfflineSnapshot>('snapshot', fallback)
    return {
      ...stored,
      workspaceId: this.#workspaceId,
      userId: this.#userId,
      connected: this.isGatewayConnected(),
      offlineReadOnly: !this.isGatewayConnected(),
    }
  }

  #writeSnapshot(snapshot: UniManagerOfflineSnapshot): void {
    this.#store().writeJson('snapshot', snapshot)
  }

  #readDrafts(): Record<string, UniManagerPreservedDraft> {
    return this.#store().readJson<Record<string, UniManagerPreservedDraft>>('conflict-drafts', {})
  }

  #saveDraft(draft: UniManagerPreservedDraft): void {
    const drafts = this.#readDrafts()
    drafts[`${draft.entityKind}:${draft.entityId}`] = draft
    this.#store().writeJson('conflict-drafts', drafts)
  }

  #discardDraft(entityKind: 'task' | 'milestone', entityId: string): void {
    const drafts = this.#readDrafts()
    const key = `${entityKind}:${entityId}`
    if (key in drafts) {
      delete drafts[key]
      this.#store().writeJson('conflict-drafts', drafts)
    }
  }

  getPreservedDraft(entityKind: 'task' | 'milestone', entityId: string): UniManagerPreservedDraft | null {
    this.#assertAuthorized()
    return this.#readDrafts()[`${entityKind}:${entityId}`] ?? null
  }

  listPreservedDrafts(): readonly UniManagerPreservedDraft[] {
    this.#assertAuthorized()
    return Object.values(this.#readDrafts())
  }

  listOfflineHistory(): readonly UniManagerHistoryEntry[] {
    return this.readSnapshot().history
  }

  async syncState(projectId?: string): Promise<UniManagerOfflineSnapshot> {
    this.#assertAuthorized()
    const prev = this.readSnapshot()
    if (!this.isGatewayConnected() || !this.#gatewayClient) {
      return {
        ...prev,
        connected: false,
        offlineReadOnly: true,
      }
    }

    const remote = await this.#gatewayClient.syncSnapshot({
      workspaceId: this.#workspaceId,
      userId: this.#userId,
      projectId,
    })

    for (const t of remote.tasks) {
      if (t.workspaceId && t.workspaceId !== this.#workspaceId) {
        throw new UniManagerModuleError('FORBIDDEN', '远端任务归属工作区与当前会话不匹配')
      }
      this.#loadedTasks.set(t.id, { version: t.version, hash: t.canonicalHash })
    }
    for (const m of remote.milestones) {
      if (m.workspaceId && m.workspaceId !== this.#workspaceId) {
        throw new UniManagerModuleError('FORBIDDEN', '远端里程碑归属工作区与当前会话不匹配')
      }
      this.#loadedMilestones.set(m.id, { version: m.version, hash: m.canonicalHash })
    }

    const historyEntry: UniManagerHistoryEntry = {
      id: `sync-${remote.syncedAt}`,
      entityKind: 'sync',
      entityId: remote.projectId,
      action: 'syncSnapshot',
      summary: `同步项目 ${remote.projectKey} (${remote.tasks.length} 任务 / ${remote.milestones.length} 里程碑)`,
      actorWindowId: this.windowId,
      recordedAt: remote.syncedAt,
    }
    const mergedHistory = [...(remote.history ?? []), historyEntry, ...prev.history]
      .filter((item, idx, arr) => arr.findIndex((x) => x.id === item.id) === idx)
      .slice(0, 200)

    const nextSnap: UniManagerOfflineSnapshot = {
      workspaceId: this.#workspaceId,
      userId: this.#userId,
      connected: true,
      offlineReadOnly: false,
      projectId: remote.projectId,
      projectKey: remote.projectKey,
      tasks: [...remote.tasks],
      milestones: [...remote.milestones],
      history: mergedHistory,
      updatedAt: remote.syncedAt,
    }
    this.#writeSnapshot(nextSnap)
    return nextSnap
  }

  async updateTaskState(params: {
    readonly taskId: string
    readonly targetWorkspaceId?: string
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
    assertSafeManagerInput(params, 'unimanager.updateTaskState')
    this.#assertAuthorized(params.targetWorkspaceId)

    const snap = this.readSnapshot()
    const cached = snap.tasks.find((t) => t.id === params.taskId)
    const loaded = this.#loadedTasks.get(params.taskId)
    const baseVersion = params.expectedVersion ?? loaded?.version ?? cached?.version ?? 1
    const baseHash = loaded?.hash ?? cached?.canonicalHash ?? ''

    if (!this.isGatewayConnected() || !this.#gatewayClient?.updateTask) {
      this.#saveDraft({
        entityKind: 'task',
        entityId: params.taskId,
        baseVersion,
        baseHash,
        patch: params.patch as Record<string, unknown>,
        savedAt: this.#nowFn(),
        windowId: this.windowId,
      })
      throw new UniManagerModuleError(
        'OFFLINE_READ_ONLY',
        'UniGateway 未连接，离线状态下历史记录只读；本地修改已保留为恢复草稿',
        { entityKind: 'task', entityId: params.taskId, preservedDraft: true },
      )
    }

    const remote = this.#gatewayClient.getTask ? await this.#gatewayClient.getTask(params.taskId) : (cached ?? null)
    if (!remote) {
      throw new UniManagerModuleError('NOT_FOUND', `未找到任务 ${params.taskId}`)
    }
    if (remote.workspaceId && remote.workspaceId !== this.#workspaceId) {
      throw new UniManagerModuleError('FORBIDDEN', `禁止跨工作区修改任务 ${params.taskId}`)
    }

    // Validate milestone link if milestoneId is being changed to a non-null ID
    if (params.patch.milestoneId) {
      const targetMs = this.#gatewayClient.getMilestone
        ? await this.#gatewayClient.getMilestone(params.patch.milestoneId)
        : snap.milestones.find((m) => m.id === params.patch.milestoneId) ?? null
      if (!targetMs) {
        throw new UniManagerModuleError('NOT_FOUND', `关联里程碑不存在: ${params.patch.milestoneId}`)
      }
      if (targetMs.workspaceId && targetMs.workspaceId !== this.#workspaceId) {
        throw new UniManagerModuleError('FORBIDDEN', '禁止关联其他工作区的里程碑')
      }
      if (targetMs.projectId !== remote.projectId) {
        throw new UniManagerModuleError('CONFLICT', '禁止将任务关联到不同项目的里程碑')
      }
    }

    const effectiveVersion = params.overwriteVersion ?? baseVersion
    if (
      remote.version !== effectiveVersion ||
      (params.overwriteVersion === undefined && baseHash && remote.canonicalHash !== baseHash)
    ) {
      this.#saveDraft({
        entityKind: 'task',
        entityId: params.taskId,
        baseVersion,
        baseHash,
        patch: params.patch as Record<string, unknown>,
        savedAt: this.#nowFn(),
        windowId: this.windowId,
      })
      throw new UniManagerModuleError(
        'STALE_EDIT_CONFLICT',
        `检测到任务 ${remote.identifier} 存在并发更新冲突（本地基于 v${baseVersion}，远端当前为 v${remote.version}），已拒绝静默覆盖并保留草稿`,
        {
          entityKind: 'task',
          entityId: params.taskId,
          baseVersion,
          currentVersion: remote.version,
          preservedDraft: true,
        },
      )
    }

    const updated = await this.#gatewayClient.updateTask({
      taskId: params.taskId,
      expectedVersion: remote.version,
      expectedHash: remote.canonicalHash,
      patch: params.patch,
    })

    this.#loadedTasks.set(updated.id, { version: updated.version, hash: updated.canonicalHash })
    this.#discardDraft('task', params.taskId)

    const now = this.#nowFn()
    const historyEntry: UniManagerHistoryEntry = {
      id: `task-upd-${now}-${randomUUID().slice(0, 6)}`,
      entityKind: 'task',
      entityId: updated.id,
      action: 'updateState',
      summary: `${updated.identifier} 更新为 ${updated.stateName} (v${updated.version})`,
      fromState: remote.stateName,
      toState: updated.stateName,
      version: updated.version,
      actorWindowId: this.windowId,
      recordedAt: now,
    }
    const latestSnap = this.readSnapshot()
    this.#writeSnapshot({
      ...latestSnap,
      connected: true,
      offlineReadOnly: false,
      tasks: [updated, ...latestSnap.tasks.filter((t) => t.id !== updated.id)],
      history: [historyEntry, ...latestSnap.history].slice(0, 200),
      updatedAt: now,
    })

    return updated
  }

  async updateMilestone(params: {
    readonly milestoneId: string
    readonly targetWorkspaceId?: string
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
    assertSafeManagerInput(params, 'unimanager.updateMilestone')
    this.#assertAuthorized(params.targetWorkspaceId)

    const snap = this.readSnapshot()
    const cached = snap.milestones.find((m) => m.id === params.milestoneId)
    const loaded = this.#loadedMilestones.get(params.milestoneId)
    const baseVersion = params.expectedVersion ?? loaded?.version ?? cached?.version ?? 1
    const baseHash = loaded?.hash ?? cached?.canonicalHash ?? ''

    if (!this.isGatewayConnected() || !this.#gatewayClient?.updateMilestone) {
      this.#saveDraft({
        entityKind: 'milestone',
        entityId: params.milestoneId,
        baseVersion,
        baseHash,
        patch: params.patch as Record<string, unknown>,
        savedAt: this.#nowFn(),
        windowId: this.windowId,
      })
      throw new UniManagerModuleError(
        'OFFLINE_READ_ONLY',
        'UniGateway 未连接，离线状态下里程碑历史只读；本地修改已保留为恢复草稿',
        { entityKind: 'milestone', entityId: params.milestoneId, preservedDraft: true },
      )
    }

    const remote = this.#gatewayClient.getMilestone
      ? await this.#gatewayClient.getMilestone(params.milestoneId)
      : (cached ?? null)
    if (!remote) {
      throw new UniManagerModuleError('NOT_FOUND', `未找到里程碑 ${params.milestoneId}`)
    }
    if (remote.workspaceId && remote.workspaceId !== this.#workspaceId) {
      throw new UniManagerModuleError('FORBIDDEN', `禁止跨工作区修改里程碑 ${params.milestoneId}`)
    }

    const effectiveVersion = params.overwriteVersion ?? baseVersion
    if (
      remote.version !== effectiveVersion ||
      (params.overwriteVersion === undefined && baseHash && remote.canonicalHash !== baseHash)
    ) {
      this.#saveDraft({
        entityKind: 'milestone',
        entityId: params.milestoneId,
        baseVersion,
        baseHash,
        patch: params.patch as Record<string, unknown>,
        savedAt: this.#nowFn(),
        windowId: this.windowId,
      })
      throw new UniManagerModuleError(
        'STALE_EDIT_CONFLICT',
        `检测到里程碑「${remote.name}」存在并发更新冲突（本地基于 v${baseVersion}，远端当前为 v${remote.version}），已拒绝静默覆盖并保留草稿`,
        {
          entityKind: 'milestone',
          entityId: params.milestoneId,
          baseVersion,
          currentVersion: remote.version,
          preservedDraft: true,
        },
      )
    }

    const updated = await this.#gatewayClient.updateMilestone({
      milestoneId: params.milestoneId,
      expectedVersion: remote.version,
      expectedHash: remote.canonicalHash,
      patch: params.patch,
    })

    this.#loadedMilestones.set(updated.id, { version: updated.version, hash: updated.canonicalHash })
    this.#discardDraft('milestone', params.milestoneId)

    const now = this.#nowFn()
    const historyEntry: UniManagerHistoryEntry = {
      id: `ms-upd-${now}-${randomUUID().slice(0, 6)}`,
      entityKind: 'milestone',
      entityId: updated.id,
      action: 'updateMilestone',
      summary: `里程碑「${updated.name}」更新为 ${updated.status} (v${updated.version})`,
      fromState: remote.status,
      toState: updated.status,
      version: updated.version,
      actorWindowId: this.windowId,
      recordedAt: now,
    }
    const latestSnap = this.readSnapshot()
    this.#writeSnapshot({
      ...latestSnap,
      connected: true,
      offlineReadOnly: false,
      milestones: [updated, ...latestSnap.milestones.filter((m) => m.id !== updated.id)],
      history: [historyEntry, ...latestSnap.history].slice(0, 200),
      updatedAt: now,
    })

    return updated
  }

  async linkTaskToMilestone(params: {
    readonly taskId: string
    readonly milestoneId: string | null
    readonly expectedVersion?: number
  }): Promise<UniManagerTask> {
    return this.updateTaskState({
      taskId: params.taskId,
      patch: { milestoneId: params.milestoneId },
      expectedVersion: params.expectedVersion,
    })
  }
}

export async function setup(api: SubpluginApi): Promise<void> {
  const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
  const bus = api.hostService<ContextBusFacade>('union.contextBus')
  const caps = api.hostService<CapabilitiesFacade>('union.capabilities')
  ui.getModuleMetadata(moduleId)

  const initialWs = bus.getActiveWorkspace()?.workspaceId || 'empty-window'
  const controller = new UniManagerHostController({ workspaceId: initialWs })
  const vscodeApi = getVscodeApi()

  try {
    const sessionBridge = api.hostService<SessionBridgeFacade>('union.sessionBridge')
    sessionBridge.openSession({ moduleId, workspaceId: initialWs })
  } catch {
    // gateway.client may be withheld
  }

  const openPanels = new Set<VscodeWebviewPanelLike>()
  const disposables: VscodeDisposable[] = []

  if (bus.subscribeWorkspace) {
    disposables.push(
      bus.subscribeWorkspace(moduleId, (ws) => {
        controller.switchWorkspace(ws.workspaceId)
      }),
    )
  }

  api.onDispose(() => {
    controller.dispose()
    for (const d of disposables.splice(0).reverse()) {
      try {
        d.dispose()
      } catch {
        // ignore
      }
    }
    for (const panel of openPanels) {
      try {
        panel.dispose()
      } catch {
        // ignore
      }
    }
    openPanels.clear()
  })

  const tryEmitSelection = (taskId: string): void => {
    try {
      const sel = api.hostService<SelectionFacade>('union.selection')
      sel.emitSelection({
        moduleId,
        kind: 'manager-task',
        itemIds: [taskId],
        primaryId: taskId,
      })
    } catch {
      // optional selection.emit
    }
  }

  const resolveUniStorageAvailability = (): UniStorageAvailabilityResult => {
    return resolveUniStorageHostAvailability({
      hasModule: (id) => Boolean(caps.getModule(id)),
      isModuleEnabled: (id) => {
        const mod = caps.getModule(id)
        return Boolean(mod && mod.state !== 'disabled' && mod.state !== 'failed')
      },
      hasCapability: (id, cap) => caps.hasCapability(id, cap),
      getExtension: vscodeApi?.extensions ? (id) => vscodeApi.extensions.getExtension(id) : undefined,
    })
  }

  const openWorkbenchPanel = (tab: 'kanban' | 'list' | 'cycles' | 'roadmap' = 'kanban'): VscodeWebviewPanelLike => {
    const nonce = randomBytes(16).toString('hex')
    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: WORKBENCH_VIEW_TYPE,
      title: 'UniManager Workbench',
      html: buildWorkbenchHtml(nonce, "'self'", 'UniManager Workbench'),
    })
    panel.webview.options = { enableScripts: true }
    openPanels.add(panel)
    if (panel.webview.onDidReceiveMessage) {
      const sub = panel.webview.onDidReceiveMessage(async (raw: unknown) => {
        const msg = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
        const type = typeof msg.type === 'string' ? msg.type : ''
        try {
          if (type === 'ready' || type === 'refresh') {
            const snap = await controller.syncState()
            await panel.webview.postMessage?.({
              type: 'state',
              connected: snap.connected,
              offlineReadOnly: snap.offlineReadOnly,
              tab,
              activeProjectId: snap.projectId ?? '',
              activeProjectKey: snap.projectKey ?? '',
              issues: snap.tasks,
              milestones: snap.milestones,
              history: snap.history,
            })
          }
        } catch (err) {
          await ui.showNotification(`UniManager: ${sanitizeManagerText(err instanceof Error ? err.message : String(err))}`)
        }
      })
      disposables.push(sub)
    }
    panel.onDidDispose(() => {
      openPanels.delete(panel)
    })
    return panel
  }

  // ---------- Declared VS Code Commands ----------
  api.registerContribution('command', 'unimanager.openWorkbench', async (arg?: unknown) => {
    const tab =
      arg === 'kanban' || arg === 'list' || arg === 'cycles' || arg === 'roadmap'
        ? arg
        : arg && typeof arg === 'object' && 'tab' in arg
          ? ((arg as { tab?: 'kanban' | 'list' | 'cycles' | 'roadmap' }).tab ?? 'kanban')
          : 'kanban'
    openWorkbenchPanel(tab)
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'unimanager.openWorkbench', tab }
  })

  api.registerContribution('command', 'unimanager.refresh', async () => {
    const snapshot = await controller.syncState()
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'unimanager.refresh', snapshot }
  })

  api.registerContribution('command', 'unimanager.createProject', async () => {
    if (!controller.isGatewayConnected()) {
      throw new UniManagerModuleError('OFFLINE_READ_ONLY', 'UniGateway 未连接，离线模式禁止创建项目')
    }
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'unimanager.createProject' }
  })

  api.registerContribution('command', 'unimanager.createIssue', async () => {
    if (!controller.isGatewayConnected()) {
      throw new UniManagerModuleError('OFFLINE_READ_ONLY', 'UniGateway 未连接，离线模式禁止创建任务')
    }
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'unimanager.createIssue' }
  })

  api.registerContribution('command', 'unimanager.bakeProduct', async () => {
    const snap = controller.readSnapshot()
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unimanager.bakeProduct',
      offlineReadOnly: snap.offlineReadOnly,
      historyCount: snap.history.length,
    }
  })

  api.registerContribution('command', 'unimanager.openProfileFile', async (arg?: unknown) => {
    const key =
      arg && typeof arg === 'object' && 'projectKey' in arg
        ? String((arg as { projectKey?: unknown }).projectKey ?? '')
        : controller.readSnapshot().projectKey ?? ''
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unimanager.openProfileFile',
      profileFileName: formatProfileFileName(null, key),
    }
  })

  api.registerContribution('command', 'unimanager.linkWorkspaceFolder', async (arg?: unknown) => {
    const availability = resolveUniStorageAvailability()
    if (!availability.available) {
      await ui.showNotification(availability.prompt)
    }
    const requestedMode =
      arg && typeof arg === 'object' && 'mode' in arg ? String((arg as { mode?: unknown }).mode ?? '') : ''
    if (requestedMode === 'unistorage' && !availability.available) {
      return {
        ok: false,
        moduleId,
        canonicalId: api.id,
        commandId: 'unimanager.linkWorkspaceFolder',
        errorCode: 'UNISTORAGE_UNAVAILABLE',
        uniStorageAvailable: false,
        reasonCode: availability.reasonCode,
        prompt: availability.prompt,
        fallbackModes: buildFolderMountModeItems(false),
      }
    }
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unimanager.linkWorkspaceFolder',
      uniStorageAvailable: availability.available,
      reasonCode: availability.reasonCode,
      prompt: availability.prompt,
      mountModes: availability.mountModes,
    }
  })

  api.registerContribution('command', 'unimanager.setServerUrl', async () => {
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'unimanager.setServerUrl' }
  })

  api.registerContribution('command', 'unimanager.checkServer', async () => {
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unimanager.checkServer',
      connected: controller.isGatewayConnected(),
    }
  })

  // ---------- Additional Compute Commands ----------
  api.registerContribution('command', 'unimanager.sync', (projectId?: unknown) =>
    controller.syncState(typeof projectId === 'string' ? projectId : undefined),
  )

  api.registerContribution('command', 'unimanager.updateTask', async (params: unknown) => {
    const updated = await controller.updateTaskState(
      params as Parameters<UniManagerHostController['updateTaskState']>[0],
    )
    tryEmitSelection(updated.id)
    return updated
  })

  api.registerContribution('command', 'unimanager.updateMilestone', (params: unknown) =>
    controller.updateMilestone(params as Parameters<UniManagerHostController['updateMilestone']>[0]),
  )

  api.registerContribution('command', 'unimanager.linkMilestone', async (params: unknown) => {
    const updated = await controller.linkTaskToMilestone(
      params as Parameters<UniManagerHostController['linkTaskToMilestone']>[0],
    )
    tryEmitSelection(updated.id)
    return updated
  })

  api.registerContribution('command', 'unimanager.history', () => controller.listOfflineHistory())

  // ---------- Sidebar WebviewView ----------
  api.registerContribution('view', SIDEBAR_VIEW_TYPE, (rawView: unknown) => {
    const webviewView = rawView as VscodeWebviewViewLike
    const nonce = randomBytes(16).toString('hex')
    webviewView.webview.options = { enableScripts: true }
    webviewView.webview.html = buildSidebarHtml(nonce, "'self'", 'UniManager')
    if (webviewView.webview.onDidReceiveMessage) {
      const sub = webviewView.webview.onDidReceiveMessage(async (raw: unknown) => {
        const msg = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
        if (msg.type === 'ready' || msg.type === 'refresh') {
          const snap = controller.readSnapshot()
          await webviewView.webview.postMessage?.({
            type: 'overview',
            connected: snap.connected,
            offlineReadOnly: snap.offlineReadOnly,
            activeProjectKey: snap.projectKey ?? '',
            issuesCount: snap.tasks.length,
            milestonesCount: snap.milestones.length,
          })
        } else if (msg.type === 'openWorkbench') {
          openWorkbenchPanel('kanban')
        }
      })
      disposables.push(sub)
    }
    return { ok: true, viewId: SIDEBAR_VIEW_TYPE, type: 'webview' }
  })

  // ---------- Language (.umpp) ----------
  api.registerContribution('language', 'unimanager-profile', (docUri?: unknown) => ({
    ok: true,
    moduleId,
    languageId: 'unimanager-profile',
    uri: typeof docUri === 'string' ? docUri : null,
  }))

  // ---------- Structured Session Event Bridge ----------
  api.registerContribution('event', 'unimanager.session', async (rawAction?: unknown) => {
    const req = (rawAction && typeof rawAction === 'object' ? rawAction : { action: 'getSnapshot' }) as Record<
      string,
      unknown
    >
    switch (req.action) {
      case 'configure':
        assertSafeManagerInput(req, 'unimanager.configure')
        controller.configure({
          gatewayClient: req.gatewayClient as UniManagerGatewayAdapter | null | undefined,
          stateDir: typeof req.stateDir === 'string' ? req.stateDir : undefined,
          storage: req.storage as UniManagerStorageLike | null | undefined,
          userId: typeof req.userId === 'string' ? req.userId : undefined,
          workspaceId: typeof req.workspaceId === 'string' ? req.workspaceId : undefined,
          now: typeof req.now === 'function' ? (req.now as () => number) : undefined,
          sessionAuthorized: typeof req.sessionAuthorized === 'boolean' ? req.sessionAuthorized : undefined,
        })
        return controller.readSnapshot()
      case 'sync':
        return controller.syncState(typeof req.projectId === 'string' ? req.projectId : undefined)
      case 'updateTask': {
        const updated = await controller.updateTaskState(
          req as unknown as Parameters<UniManagerHostController['updateTaskState']>[0],
        )
        tryEmitSelection(updated.id)
        return updated
      }
      case 'updateMilestone':
        return controller.updateMilestone(
          req as unknown as Parameters<UniManagerHostController['updateMilestone']>[0],
        )
      case 'linkMilestone': {
        const updated = await controller.linkTaskToMilestone(
          req as unknown as Parameters<UniManagerHostController['linkTaskToMilestone']>[0],
        )
        tryEmitSelection(updated.id)
        return updated
      }
      case 'getPreservedDraft':
        return controller.getPreservedDraft(
          req.entityKind === 'milestone' ? 'milestone' : 'task',
          String(req.entityId ?? ''),
        )
      case 'listPreservedDrafts':
        return controller.listPreservedDrafts()
      case 'listHistory':
        return controller.listOfflineHistory()
      case 'checkUniStorage':
        return resolveUniStorageAvailability()
      case 'groupIssues':
        return groupIssuesByWorkflowState(null, (req.issues as never[]) ?? [])
      case 'filterIssues':
        return filterIssues((req.issues as never[]) ?? [], (req.filter as Record<string, unknown>) ?? {})
      case 'revokeSession':
        controller.revokeSession()
        return { revoked: true }
      case 'switchWorkspace':
        return controller.switchWorkspace(String(req.workspaceId ?? ''))
      case 'getSnapshot':
      default:
        return controller.readSnapshot()
    }
  })
}
