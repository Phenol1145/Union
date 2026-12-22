import { createHash, randomBytes, randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import {
  buildTraceFilter,
  createEmptyNotebook,
  normalizeNotebookDocument,
  normalizeNotebookRelPath,
  pinnedCell,
  rejectLocalShellBypass,
  validatePinnedLabCell,
  type RawTraceFilterInput,
} from '../../../vscode-unilab/src/labHelpers'
import { buildSidebarHtml } from '../../../vscode-unilab/src/sidebarHtml'
import { buildWorkbenchHtml } from '../../../vscode-unilab/src/workbenchHtml'
import type {
  ManifestModuleRegistryEntry,
  VscodeDisposable,
  VscodeWebviewPanelLike,
  VscodeWebviewViewLike,
} from '../host/types.js'

export const moduleId = 'unilab'
export const canonicalId = 'union.unilab'
export const WORKBENCH_VIEW_TYPE = 'unilab.workbench'
export const SIDEBAR_VIEW_TYPE = 'unilab.sidebar'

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
  readonly formatKind: string
  readonly language?: string
  readonly sourcePreview?: string
  readonly label?: string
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
  resolveTensor?: (params: {
    readonly tensorId: string
    readonly elementId: string
    readonly revision: number
  }) => Promise<{ readonly valueJson: string } | null>
  submit(input: {
    readonly projectId: string
    readonly flowId: string
    readonly inputRef: string
    readonly revision: string
    readonly operationId: string
  }): Promise<UniLabFlowTaskSnapshot>
  runCell?(operationId: string): Promise<UniLabFlowTaskSnapshot>
  status(operationId: string): Promise<UniLabFlowTaskSnapshot>
  cancel(operationId: string): Promise<UniLabFlowTaskSnapshot>
  reconcile?(operationId: string): Promise<UniLabFlowTaskSnapshot>
  findResult?(params: {
    readonly projectId: string
    readonly operationId: string
  }): Promise<UniLabExecutionOutput>
}

export interface UniLabHistoryRecord {
  readonly operationId: string
  readonly workspaceId: string
  readonly userId: string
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
  readonly inputDigest: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface UniLabStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export class UniLabModuleError extends Error {
  public readonly code: string
  public readonly moduleId = moduleId
  public readonly details?: Record<string, unknown>

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(sanitizeLabText(message))
    this.name = 'UniLabModuleError'
    this.code = code
    this.details = details
  }
}

const FORBIDDEN_KEYS = new Set([
  'adminToken',
  'admin_token',
  'managementToken',
  'managementSession',
  'backendEngine',
  'engineHost',
  'cordisContext',
  'secrets',
  'rawSecrets',
])

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{4,}\b/gi,
  /\b(?:access[_-]?token|auth[_-]?token|admin[_-]?token|api[_-]?key|secret|password|passwd|credential)\s*[:=]\s*['"]?[^\s'",;}{)\]]+/gi,
  /\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|pat|mgmt|admin)[_-][A-Za-z0-9_-]{4,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
]

const PERSONAL_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/\/(?:Users|home)\/[^\s'"`,;)}\]]+/gi,
  /(?:^|(?<=[\s'"`(=,:]))\/(?:Users|home)\/[^\s'"`,;)}\]]+/g,
  /(?:^|(?<=[\s'"`(=,:]))[A-Za-z]:\\Users\\[^\s'"`,;)}\]]+/gi,
]

export function sanitizeLabText(raw: string, maxLen = 4000): string {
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

function assertSafeLabInput(value: unknown, label = 'input'): void {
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
        throw new UniLabModuleError('FORBIDDEN', `禁止向 UniLab 传入特权或凭据字段: ${curPath}.${k}`)
      }
      walk(v, `${curPath}.${k}`)
    }
  }
  walk(value, label)
}

function digestPayload(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')
}

function getVscodeApi(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('vscode') as typeof import('vscode')
  } catch {
    return null
  }
}

function createScopedLedgerStore(opts: {
  readonly workspaceId: string
  readonly userId: string
  readonly stateDir?: string
  readonly storage?: UniLabStorageLike | null
  readonly fallbackMemory: Map<string, string>
}): {
  readJson<T>(key: string, defaultValue: T): T
  writeJson(key: string, value: unknown): void
} {
  const scopeDigest = createHash('sha256')
    .update(JSON.stringify([opts.userId, opts.workspaceId, moduleId]), 'utf8')
    .digest('hex')
    .slice(0, 24)

  const fileFor = (key: string): string | null => {
    const baseDir = opts.stateDir || process.env.UNI_STATE_DIR?.trim()
    if (!baseDir) return null
    return path.join(baseDir, 'unilab', scopeDigest, `${key.replace(/[^a-zA-Z0-9._-]/g, '_')}.json`)
  }

  return {
    readJson<T>(key: string, defaultValue: T): T {
      const scopedKey = `union:unilab:${scopeDigest}:${key}`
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
      const file = fileFor(key)
      if (file && fs.existsSync(file)) {
        try {
          return JSON.parse(fs.readFileSync(file, 'utf8')) as T
        } catch {
          return defaultValue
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
      const scopedKey = `union:unilab:${scopeDigest}:${key}`
      const serialized = JSON.stringify(value)
      opts.fallbackMemory.set(scopedKey, serialized)
      if (opts.storage) {
        opts.storage.setItem(scopedKey, serialized)
      }
      const file = fileFor(key)
      if (file) {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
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

export class UniLabHostController {
  #workspaceId: string
  #userId: string
  #stateDir?: string
  #storage?: UniLabStorageLike | null
  #flowClient: UniLabFlowEngineClient | null = null
  #autoTriggerRunCell = false
  #sessionRevoked = false
  #disposed = false
  readonly #memoryStore = new Map<string, string>()

  constructor(options: {
    readonly workspaceId: string
    readonly userId?: string
    readonly stateDir?: string
    readonly storage?: UniLabStorageLike | null
  }) {
    this.#workspaceId = options.workspaceId || 'empty-window'
    this.#userId = options.userId || 'local-user'
    this.#stateDir = options.stateDir
    this.#storage = options.storage
  }

  configure(options: {
    readonly flowClient?: UniLabFlowEngineClient | null
    readonly stateDir?: string
    readonly storage?: UniLabStorageLike | null
    readonly userId?: string
    readonly workspaceId?: string
    readonly autoTriggerRunCell?: boolean
    readonly sessionRevoked?: boolean
  }): void {
    if (options.flowClient !== undefined) this.#flowClient = options.flowClient
    if (options.stateDir !== undefined) this.#stateDir = options.stateDir
    if (options.storage !== undefined) this.#storage = options.storage
    if (options.userId !== undefined && options.userId.trim()) this.#userId = options.userId.trim()
    if (options.workspaceId !== undefined && options.workspaceId.trim()) this.#workspaceId = options.workspaceId.trim()
    if (options.autoTriggerRunCell !== undefined) this.#autoTriggerRunCell = options.autoTriggerRunCell
    if (options.sessionRevoked !== undefined) this.#sessionRevoked = options.sessionRevoked
  }

  switchWorkspace(workspaceId: string): void {
    const next = String(workspaceId || '').trim() || 'empty-window'
    if (next !== this.#workspaceId) {
      this.#workspaceId = next
    }
  }

  revokeSession(): void {
    this.#sessionRevoked = true
  }

  dispose(): void {
    this.#disposed = true
  }

  isFlowEngineAvailable(): boolean {
    if (this.#disposed || this.#sessionRevoked || !this.#flowClient) return false
    if (typeof this.#flowClient.isAvailable === 'function') {
      try {
        return Boolean(this.#flowClient.isAvailable())
      } catch {
        return false
      }
    }
    return true
  }

  #assertNotDisposed(): void {
    if (this.#disposed) {
      throw new UniLabModuleError('UNAVAILABLE', 'UniLab 视图实例已释放，请重新激活后按操作号对账')
    }
  }

  #assertFlowReady(): UniLabFlowEngineClient {
    this.#assertNotDisposed()
    if (this.#sessionRevoked) {
      throw new UniLabModuleError('FORBIDDEN', 'UniLab 业务会话授权已撤销，禁止提交执行')
    }
    if (!this.#flowClient || !this.isFlowEngineAvailable()) {
      throw new UniLabModuleError(
        'FLOW_ENGINE_UNAVAILABLE',
        'UniFlowEngine 不可用或未连接；代码单元格保持只读预览状态，严禁调用本机终端代跑',
      )
    }
    return this.#flowClient
  }

  #ledger() {
    return createScopedLedgerStore({
      workspaceId: this.#workspaceId,
      userId: this.#userId,
      stateDir: this.#stateDir,
      storage: this.#storage,
      fallbackMemory: this.#memoryStore,
    })
  }

  #readHistoryMap(): Record<string, UniLabHistoryRecord> {
    return this.#ledger().readJson<Record<string, UniLabHistoryRecord>>('history-ledger', {})
  }

  #saveHistoryRecord(record: UniLabHistoryRecord): UniLabHistoryRecord {
    const map = this.#readHistoryMap()
    const sanitized: UniLabHistoryRecord = Object.freeze({
      ...record,
      ...(record.stdout !== undefined ? { stdout: sanitizeLabText(record.stdout) } : {}),
      ...(record.stderr !== undefined ? { stderr: sanitizeLabText(record.stderr) } : {}),
      ...(record.error !== undefined && record.error !== null
        ? { error: sanitizeLabText(record.error, 400) }
        : {}),
    })
    map[sanitized.operationId] = sanitized
    this.#ledger().writeJson('history-ledger', map)
    return sanitized
  }

  executeLocalShellBypass(command?: string): never {
    try {
      rejectLocalShellBypass(command)
    } catch (err) {
      throw new UniLabModuleError(
        'FORBIDDEN',
        err instanceof Error ? err.message : '禁止绕过 UniFlowEngine 调用本地终端执行代码',
      )
    }
  }

  previewCell(cell: UniLabCellDescriptor): {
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
  } {
    this.#assertNotDisposed()
    assertSafeLabInput(cell, 'unilab.previewCell')

    const rawLang = String(cell.language ?? 'javascript').trim().toLowerCase() || 'javascript'
    const sourcePreview = sanitizeLabText(cell.sourcePreview ?? '', 2000)
    let executableCandidate = true
    let validationReason: string | undefined

    try {
      validatePinnedLabCell({
        projectId: cell.projectId,
        tensorId: cell.tensorId,
        elementId: cell.elementId,
        revision: cell.revision,
        formatKind: cell.formatKind,
        language: rawLang,
      })
      if (!this.isFlowEngineAvailable()) {
        executableCandidate = false
        validationReason = 'UniFlowEngine 未连接，仅展示只读预览'
      }
    } catch (err) {
      executableCandidate = false
      validationReason = err instanceof Error ? err.message : String(err)
    }

    const drafts = this.#ledger().readJson<Record<string, unknown>>('preview-drafts', {})
    drafts[`${cell.projectId}:${cell.tensorId}:${cell.elementId}`] = {
      projectId: String(cell.projectId ?? ''),
      tensorId: String(cell.tensorId ?? ''),
      elementId: String(cell.elementId ?? ''),
      revision: cell.revision,
      language: rawLang,
      sourcePreview,
      updatedAt: Date.now(),
    }
    this.#ledger().writeJson('preview-drafts', drafts)

    return Object.freeze({
      projectId: String(cell.projectId ?? ''),
      tensorId: String(cell.tensorId ?? ''),
      elementId: String(cell.elementId ?? ''),
      revision: cell.revision,
      formatKind: String(cell.formatKind ?? ''),
      language: rawLang,
      sourcePreview,
      executableCandidate,
      ...(validationReason ? { validationReason } : {}),
      executed: false as const,
    })
  }

  async submitCell(options: {
    readonly cell: UniLabCellDescriptor
    readonly operationId?: string
    readonly triggerRunCell?: boolean
  }): Promise<{
    readonly operationId: string
    readonly deduplicated: boolean
    readonly task: UniLabFlowTaskSnapshot
    readonly output?: UniLabExecutionOutput
    readonly record: UniLabHistoryRecord
  }> {
    assertSafeLabInput(options, 'unilab.runCell')
    const client = this.#assertFlowReady()

    let validated: ReturnType<typeof validatePinnedLabCell>
    try {
      validated = validatePinnedLabCell({
        projectId: options.cell?.projectId,
        tensorId: options.cell?.tensorId,
        elementId: options.cell?.elementId,
        revision: options.cell?.revision,
        formatKind: options.cell?.formatKind,
        language: options.cell?.language,
      })
    } catch (err) {
      const code = (err as { code?: string })?.code ?? 'INVALID_INPUT'
      throw new UniLabModuleError(code, err instanceof Error ? err.message : String(err))
    }

    const operationId = (options.operationId ?? `unilab-${randomUUID()}`).trim()
    const inputDigest = digestPayload({
      projectId: validated.projectId,
      tensorId: validated.tensorId,
      elementId: validated.elementId,
      revision: validated.revision,
    })

    // Idempotent check: never re-run an already submitted operationId
    const existing = this.#readHistoryMap()[operationId]
    if (existing) {
      if (existing.inputDigest !== inputDigest) {
        throw new UniLabModuleError(
          'CONFLICT',
          `操作号 ${operationId} 已绑定到其他修订或单元格，禁止覆盖或重复执行`,
        )
      }
      const reconciled = await this.reconcileOperation(operationId)
      return {
        operationId,
        deduplicated: true,
        task: reconciled.task,
        ...(reconciled.output ? { output: reconciled.output } : {}),
        record: reconciled.record ?? existing,
      }
    }

    if (typeof client.resolveTensor === 'function' && options.cell.sourcePreview !== undefined) {
      const resolved = await client.resolveTensor({
        tensorId: validated.tensorId,
        elementId: validated.elementId,
        revision: validated.revision,
      })
      if (!resolved) {
        throw new UniLabModuleError('NOT_FOUND', '未找到获准的固定修订代码单元格')
      }
      try {
        const medium = JSON.parse(resolved.valueJson) as { type?: string; value?: string }
        if (medium?.type !== 'text' || medium.value !== options.cell.sourcePreview) {
          throw new UniLabModuleError(
            'SOURCE_CHANGED',
            '当前代码内容与获准固定修订不一致，请先重新定格修订后再运行',
          )
        }
      } catch (err) {
        if (err instanceof UniLabModuleError) throw err
        throw new UniLabModuleError('INVALID_INPUT', '固定修订源数据格式无效')
      }
    }

    const submitted = await client.submit({
      projectId: validated.projectId,
      flowId: `cell.${validated.tensorId}`,
      inputRef: validated.elementId,
      revision: String(validated.revision),
      operationId,
    })

    let latestTask = submitted
    const shouldTriggerRun = options.triggerRunCell ?? this.#autoTriggerRunCell
    if (shouldTriggerRun && typeof client.runCell === 'function' && submitted.status === 'queued') {
      latestTask = await client.runCell(operationId)
    }

    let output: UniLabExecutionOutput | undefined
    if (
      (latestTask.status === 'committed' || latestTask.status === 'rejected' || latestTask.status === 'unknown') &&
      typeof client.findResult === 'function'
    ) {
      output = await client.findResult({ projectId: validated.projectId, operationId }).catch(() => undefined)
    }

    const now = Date.now()
    const saved = this.#saveHistoryRecord({
      operationId,
      workspaceId: this.#workspaceId,
      userId: this.#userId,
      projectId: validated.projectId,
      tensorId: validated.tensorId,
      elementId: validated.elementId,
      revision: validated.revision,
      language: validated.language,
      status: latestTask.status,
      progress: latestTask.progress,
      ...(latestTask.receiptId
        ? { receiptId: latestTask.receiptId }
        : output?.receiptId
          ? { receiptId: output.receiptId }
          : {}),
      ...(latestTask.reason ? { reason: latestTask.reason } : output?.reason ? { reason: output.reason } : {}),
      ...(output?.stdout !== undefined ? { stdout: output.stdout } : {}),
      ...(output?.stderr !== undefined ? { stderr: output.stderr } : {}),
      ...(output?.exitCode !== undefined ? { exitCode: output.exitCode } : {}),
      error: latestTask.status === 'rejected' ? (latestTask.reason ?? output?.reason ?? 'rejected') : null,
      inputDigest,
      createdAt: now,
      updatedAt: now,
    })

    return {
      operationId,
      deduplicated: false,
      task: latestTask,
      ...(output ? { output } : {}),
      record: saved,
    }
  }

  async reconcileOperation(operationId: string): Promise<{
    readonly operationId: string
    readonly source: 'flow-engine' | 'offline-mirror'
    readonly offline: boolean
    readonly task: UniLabFlowTaskSnapshot
    readonly output?: UniLabExecutionOutput
    readonly record: UniLabHistoryRecord | null
  }> {
    this.#assertNotDisposed()
    const cleanId = String(operationId ?? '').trim()
    if (!cleanId) {
      throw new UniLabModuleError('INVALID_INPUT', 'operationId 不能为空')
    }

    const prev = this.#readHistoryMap()[cleanId] ?? null

    if (!this.isFlowEngineAvailable()) {
      if (!prev) {
        throw new UniLabModuleError('FLOW_ENGINE_UNAVAILABLE', 'UniFlowEngine 离线且本地无该操作号历史记录')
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
              status:
                prev.status === 'committed'
                  ? 'committed'
                  : prev.status === 'rejected'
                    ? 'rejected'
                    : prev.status === 'cancelled'
                      ? 'cancelled'
                      : 'unknown',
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

    const client = this.#flowClient!
    let task = await client.status(cleanId)
    if (task.status === 'unknown' && typeof client.reconcile === 'function') {
      task = await client.reconcile(cleanId).catch(() => task)
    }

    let output: UniLabExecutionOutput | undefined
    if (
      prev &&
      typeof client.findResult === 'function' &&
      (task.status === 'committed' || task.status === 'unknown' || task.status === 'rejected')
    ) {
      output = await client.findResult({ projectId: prev.projectId, operationId: cleanId }).catch(() => undefined)
    }

    const now = Date.now()
    const saved = this.#saveHistoryRecord({
      operationId: cleanId,
      workspaceId: this.#workspaceId,
      userId: this.#userId,
      projectId: prev?.projectId ?? '',
      tensorId: prev?.tensorId ?? '',
      elementId: prev?.elementId ?? '',
      revision: prev?.revision ?? 1,
      language: prev?.language ?? 'javascript',
      status: task.status,
      progress: task.progress,
      ...(task.receiptId
        ? { receiptId: task.receiptId }
        : output?.receiptId
          ? { receiptId: output.receiptId }
          : prev?.receiptId
            ? { receiptId: prev.receiptId }
            : {}),
      ...(task.reason
        ? { reason: task.reason }
        : output?.reason
          ? { reason: output.reason }
          : prev?.reason
            ? { reason: prev.reason }
            : {}),
      ...(output?.stdout !== undefined
        ? { stdout: output.stdout }
        : prev?.stdout !== undefined
          ? { stdout: prev.stdout }
          : {}),
      ...(output?.stderr !== undefined
        ? { stderr: output.stderr }
        : prev?.stderr !== undefined
          ? { stderr: prev.stderr }
          : {}),
      ...(output?.exitCode !== undefined
        ? { exitCode: output.exitCode }
        : prev?.exitCode !== undefined
          ? { exitCode: prev.exitCode }
          : {}),
      error: task.status === 'rejected' ? (task.reason ?? output?.reason ?? prev?.error ?? 'rejected') : null,
      inputDigest: prev?.inputDigest ?? '',
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    })

    return {
      operationId: cleanId,
      source: 'flow-engine',
      offline: false,
      task,
      ...(output ? { output } : {}),
      record: saved,
    }
  }

  async reopenAndReconcileAll(): Promise<{
    readonly reconciled: ReadonlyArray<Awaited<ReturnType<UniLabHostController['reconcileOperation']>>>
    readonly offline: boolean
  }> {
    this.#assertNotDisposed()
    const entries = this.listHistory()
    const offline = !this.isFlowEngineAvailable()
    const reconciled = []
    for (const item of entries) {
      reconciled.push(await this.reconcileOperation(item.operationId))
    }
    return { reconciled, offline }
  }

  async cancelOperation(operationId: string): Promise<UniLabHistoryRecord> {
    const client = this.#assertFlowReady()
    const cleanId = String(operationId ?? '').trim()
    if (!cleanId) {
      throw new UniLabModuleError('INVALID_INPUT', 'operationId 不能为空')
    }
    const cancelled = await client.cancel(cleanId)
    const prev = this.#readHistoryMap()[cleanId]
    const now = Date.now()
    return this.#saveHistoryRecord({
      operationId: cleanId,
      workspaceId: this.#workspaceId,
      userId: this.#userId,
      projectId: prev?.projectId ?? '',
      tensorId: prev?.tensorId ?? '',
      elementId: prev?.elementId ?? '',
      revision: prev?.revision ?? 1,
      language: prev?.language ?? 'javascript',
      status: cancelled.status,
      progress: cancelled.progress,
      reason: cancelled.reason ?? 'cancelled',
      error: cancelled.reason ?? 'cancelled',
      inputDigest: prev?.inputDigest ?? '',
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    })
  }

  listHistory(): readonly UniLabHistoryRecord[] {
    return Object.values(this.#readHistoryMap()).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  getHistoryEntry(operationId: string): UniLabHistoryRecord | null {
    return this.#readHistoryMap()[operationId] ?? null
  }

  getSnapshot() {
    return Object.freeze({
      moduleId,
      workspaceId: this.#workspaceId,
      userId: this.#userId,
      flowAvailable: this.isFlowEngineAvailable(),
      sessionRevoked: this.#sessionRevoked,
      historyCount: this.listHistory().length,
      history: this.listHistory(),
    })
  }
}

export async function setup(api: SubpluginApi): Promise<void> {
  const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
  const bus = api.hostService<ContextBusFacade>('union.contextBus')
  ui.getModuleMetadata(moduleId)

  const initialWs = bus.getActiveWorkspace()?.workspaceId || 'empty-window'
  const controller = new UniLabHostController({ workspaceId: initialWs })
  const vscodeApi = getVscodeApi()

  try {
    const sessionBridge = api.hostService<SessionBridgeFacade>('union.sessionBridge')
    sessionBridge.openSession({ moduleId, workspaceId: initialWs })
  } catch {
    // gateway.client capability may be withheld by policy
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

  // IMPORTANT: Disposing the frontend module/UI MUST NOT cancel running backend FlowEngine tasks.
  api.onDispose(() => {
    controller.dispose()
    for (const d of disposables.splice(0).reverse()) {
      try {
        d.dispose()
      } catch {
        // ignore dispose errors
      }
    }
    for (const panel of openPanels) {
      try {
        panel.dispose()
      } catch {
        // ignore already disposed panels
      }
    }
    openPanels.clear()
  })

  const tryEmitSelection = (operationId: string): void => {
    try {
      const sel = api.hostService<SelectionFacade>('union.selection')
      sel.emitSelection({
        moduleId,
        kind: 'lab-operation',
        itemIds: [operationId],
        primaryId: operationId,
      })
    } catch {
      // optional selection.emit
    }
  }

  const openWorkbenchPanel = (tab: 'traces' | 'analytics' | 'notebook' = 'traces'): VscodeWebviewPanelLike => {
    const nonce = randomBytes(16).toString('hex')
    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: WORKBENCH_VIEW_TYPE,
      title: 'UniLab Workbench',
      html: buildWorkbenchHtml(nonce, "'self'", 'UniLab Workbench'),
    })
    panel.webview.options = { enableScripts: true }
    openPanels.add(panel)
    if (panel.webview.onDidReceiveMessage) {
      const sub = panel.webview.onDidReceiveMessage(async (raw: unknown) => {
        const msg = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
        const type = typeof msg.type === 'string' ? msg.type : ''
        try {
          if (type === 'ready' || type === 'refresh') {
            await panel.webview.postMessage?.({
              type: 'state',
              connected: controller.isFlowEngineAvailable(),
              tab,
              traces: [],
              totalTraces: 0,
              notebooks: [],
              history: controller.listHistory(),
            })
          } else if (type === 'executeCell') {
            const out = await controller.submitCell({
              cell: msg.cell as UniLabCellDescriptor,
              operationId: typeof msg.operationId === 'string' ? msg.operationId : undefined,
            })
            await panel.webview.postMessage?.({
              type: 'notice',
              text: `${out.task.status} · ${out.operationId}`,
              isError: out.task.status === 'rejected',
            })
          } else if (type === 'checkCell' && typeof msg.operationId === 'string') {
            const rec = await controller.reconcileOperation(msg.operationId)
            await panel.webview.postMessage?.({
              type: 'notice',
              text: `${rec.task.status} · ${rec.operationId}`,
            })
          }
        } catch (err) {
          await panel.webview.postMessage?.({
            type: 'notice',
            text: sanitizeLabText(err instanceof Error ? err.message : String(err)),
            isError: true,
          })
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
  api.registerContribution('command', 'unilab.openWorkbench', async (arg?: unknown) => {
    const tab =
      arg === 'analytics' || arg === 'notebook' || arg === 'traces'
        ? arg
        : arg && typeof arg === 'object' && 'tab' in arg
          ? ((arg as { tab?: 'traces' | 'analytics' | 'notebook' }).tab ?? 'traces')
          : 'traces'
    openWorkbenchPanel(tab)
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'unilab.openWorkbench', tab }
  })

  api.registerContribution('command', 'unilab.refresh', async () => {
    const reconciled = await controller.reopenAndReconcileAll().catch(() => ({
      reconciled: [],
      offline: !controller.isFlowEngineAvailable(),
    }))
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unilab.refresh',
      snapshot: controller.getSnapshot(),
      reconciledCount: reconciled.reconciled.length,
    }
  })

  api.registerContribution('command', 'unilab.exportTracesNotebook', async (arg?: unknown) => {
    const opts = (arg && typeof arg === 'object' ? arg : {}) as RawTraceFilterInput & { title?: string; relPath?: string }
    const filter = buildTraceFilter(opts)
    const nb = createEmptyNotebook(opts.title || 'UniLab Traces', 'node')
    const relPath = normalizeNotebookRelPath(opts.relPath || 'unilab-traces.ipynb')
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unilab.exportTracesNotebook',
      relPath,
      filter,
      notebook: normalizeNotebookDocument(nb),
      executed: false,
    }
  })

  api.registerContribution('command', 'unilab.resetSession', async () => {
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unilab.resetSession',
      snapshot: controller.getSnapshot(),
    }
  })

  api.registerContribution('command', 'unilab.setServerUrl', async () => {
    if (vscodeApi?.window?.showInputBox) {
      await vscodeApi.window.showInputBox({ prompt: 'UniGateway URL (POST /rpc + WS /ws)', value: 'auto' })
    }
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'unilab.setServerUrl' }
  })

  api.registerContribution('command', 'unilab.checkServer', async () => {
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unilab.checkServer',
      flowAvailable: controller.isFlowEngineAvailable(),
    }
  })

  // ---------- Compute / FlowEngine Cell Commands ----------
  api.registerContribution('command', 'unilab.previewCell', (cell: unknown) => {
    return controller.previewCell(cell as UniLabCellDescriptor)
  })

  api.registerContribution('command', 'unilab.runCell', async (input: unknown) => {
    const req = (input && typeof input === 'object' ? input : {}) as {
      readonly cell: UniLabCellDescriptor
      readonly operationId?: string
      readonly triggerRunCell?: boolean
    }
    const out = await controller.submitCell(req)
    tryEmitSelection(out.operationId)
    return out
  })

  api.registerContribution('command', 'unilab.reconcileCell', async (operationId: unknown) => {
    return controller.reconcileOperation(String(operationId ?? ''))
  })

  api.registerContribution('command', 'unilab.cancelCell', async (operationId: unknown) => {
    return controller.cancelOperation(String(operationId ?? ''))
  })

  api.registerContribution('command', 'unilab.history', () => {
    return controller.listHistory()
  })

  api.registerContribution('command', 'unilab.localTerminal', (cmd: unknown) => {
    return controller.executeLocalShellBypass(typeof cmd === 'string' ? cmd : 'terminal')
  })

  // ---------- Sidebar WebviewView ----------
  api.registerContribution('view', SIDEBAR_VIEW_TYPE, (rawView: unknown) => {
    const webviewView = rawView as VscodeWebviewViewLike
    const nonce = randomBytes(16).toString('hex')
    webviewView.webview.options = { enableScripts: true }
    webviewView.webview.html = buildSidebarHtml(nonce, "'self'", 'UniLab')
    if (webviewView.webview.onDidReceiveMessage) {
      const sub = webviewView.webview.onDidReceiveMessage(async (raw: unknown) => {
        const msg = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
        if (msg.type === 'ready' || msg.type === 'refresh') {
          await webviewView.webview.postMessage?.({
            type: 'overview',
            connected: controller.isFlowEngineAvailable(),
            historyCount: controller.listHistory().length,
          })
        } else if (msg.type === 'openWorkbench') {
          openWorkbenchPanel('traces')
        }
      })
      disposables.push(sub)
    }
    return { ok: true, viewId: SIDEBAR_VIEW_TYPE, type: 'webview' }
  })

  // ---------- Structured Session Event Bridge ----------
  api.registerContribution('event', 'unilab.session', async (rawAction?: unknown) => {
    const req = (rawAction && typeof rawAction === 'object' ? rawAction : { action: 'getSnapshot' }) as Record<
      string,
      unknown
    >
    switch (req.action) {
      case 'configure':
        controller.configure({
          flowClient: req.flowClient as UniLabFlowEngineClient | null | undefined,
          stateDir: typeof req.stateDir === 'string' ? req.stateDir : undefined,
          storage: req.storage as UniLabStorageLike | null | undefined,
          userId: typeof req.userId === 'string' ? req.userId : undefined,
          workspaceId: typeof req.workspaceId === 'string' ? req.workspaceId : undefined,
          autoTriggerRunCell: typeof req.autoTriggerRunCell === 'boolean' ? req.autoTriggerRunCell : undefined,
          sessionRevoked: typeof req.sessionRevoked === 'boolean' ? req.sessionRevoked : undefined,
        })
        return controller.getSnapshot()
      case 'previewCell':
        return controller.previewCell(req.cell as UniLabCellDescriptor)
      case 'runCell': {
        const out = await controller.submitCell({
          cell: req.cell as UniLabCellDescriptor,
          operationId: typeof req.operationId === 'string' ? req.operationId : undefined,
          triggerRunCell: typeof req.triggerRunCell === 'boolean' ? req.triggerRunCell : undefined,
        })
        tryEmitSelection(out.operationId)
        return out
      }
      case 'reconcile':
        return controller.reconcileOperation(String(req.operationId ?? ''))
      case 'reopenReconcileAll':
        return controller.reopenAndReconcileAll()
      case 'cancel':
        return controller.cancelOperation(String(req.operationId ?? ''))
      case 'listHistory':
        return controller.listHistory()
      case 'getHistoryEntry':
        return controller.getHistoryEntry(String(req.operationId ?? ''))
      case 'localTerminal':
      case 'executeLocalShellBypass':
        return controller.executeLocalShellBypass(typeof req.command === 'string' ? req.command : 'terminal')
      case 'pinnedCell':
        return pinnedCell(req.cell as Parameters<typeof pinnedCell>[0])
      case 'revokeSession':
        controller.revokeSession()
        return controller.getSnapshot()
      case 'switchWorkspace':
        controller.switchWorkspace(String(req.workspaceId ?? ''))
        return controller.getSnapshot()
      case 'getSnapshot':
      default:
        return controller.getSnapshot()
    }
  })
}
