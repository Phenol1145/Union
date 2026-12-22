import catalog from '../../examples/workflow-views/catalog.json'
import { normalizeKeyToken, parseUnikeysConfig } from '../services/unikeys/schema'
import {
  assertNoAdminOrManagementToken,
  assertSafeBusinessGatewayUrl,
  canonicalContentDigest,
  defaultBrowserStorage,
  sanitizeWorkbenchText,
  type StorageLike,
} from '../services/workbenchSession'

export type Key = keyof typeof catalog
export type Kind = 'design' | 'chem' | 'lab' | 'time' | 'manager'
export type Entry = {name:string;title:string;group:string;folder:string;task?:Kind;edit?:boolean}
export const entries = catalog as Record<Key,Entry>
export const keys = Object.keys(entries) as Key[]
export function pageKey(hash: string): Key {
  const key = hash.slice(1) as Key
  return keys.includes(key) ? key : 'unisearch'
}

const errors: Record<string,string> = {
  INVALID_INPUT:'请检查输入和选区范围。', NOT_FOUND:'没有找到该项，请重新检索。',
  STALE_SOURCE:'原件或版本已改变，请重新选择。', INVALID_SELECTION:'选择已失效，请重新检索并选择。',
  NOT_READY:'任务尚未完成。', OPERATION_CONFLICT:'该操作号已用于另一份输入。',
  FORBIDDEN:'安全策略拒绝当前业务操作或凭据。',
  UNAVAILABLE:'暂时无法核实结果，请重查记录后再操作。',
}

export interface DeskCallOptions {
  baseUrl?: string
  token?: string
  fetchFn?: typeof fetch
  signal?: AbortSignal
  timeoutMs?: number
}

export async function call<T>(action: string, input: object = {}, options: DeskCallOptions = {}): Promise<T> {
  const cleanAction = action.replace(/^\/+/, '')
  let endpoint = '/api/' + cleanAction
  if (options.baseUrl) {
    const safeBase = assertSafeBusinessGatewayUrl(options.baseUrl)
    endpoint = `${safeBase}/api/${cleanAction}`
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Union-Workbench': '1',
  }
  if (options.token !== undefined && options.token.trim()) {
    assertNoAdminOrManagementToken(options.token, 'business-session')
    headers['Authorization'] = `Bearer ${options.token.trim()}`
  }
  const fetchImpl = options.fetchFn ?? fetch
  const controller = new AbortController()
  const timer = options.timeoutMs ? setTimeout(() => controller.abort(), options.timeoutMs) : null
  const onAbort = () => controller.abort()
  options.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers,
      body: JSON.stringify(input),
      signal: controller.signal,
    })
    const data = await response.json()
    if (!response.ok) {
      const code = typeof data?.error === 'string' ? data.error : 'UNAVAILABLE'
      throw Object.assign(Error(errors[code] || errors.UNAVAILABLE), { code })
    }
    return data
  } finally {
    if (timer) clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
  }
}

export async function verifyFile(raw: string, digest: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
  const actual = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('')
  if (digest !== actual) throw Error('制品摘要不匹配，已停止下载。')
}
export async function saveFile(raw: string, digest: string, name: string, mime: string) {
  await verifyFile(raw,digest)
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([raw],{type:mime}))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}

export const modes = [
  {id:'arrows', label:'方向键 ↑ ↓', previous:'up', next:'down'},
  {id:'jk', label:'字母键 K J', previous:'k', next:'j'},
  {id:'off', label:'停用绑定', previous:'', next:''},
]

export function navigation(mode:string, event:KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.repeat ||
    event.target !== event.currentTarget || !['ArrowDown','ArrowUp','j','k','Enter'].includes(event.key)) return
  const profile = modes.find(m => m.id === mode)
  if (!profile?.next) return
  const {config} = parseUnikeysConfig({version:1,keymaps:{
    previous:[profile.previous], next:[profile.next], select:['Enter'],
  }})
  return Object.keys(config.keymaps ?? {}).find(key => config.keymaps![key][0] === normalizeKeyToken(event.key))
}

// ---------- 后台任务操作号持久化、退出重开对账与防重放 ----------

export type DeskJobStatus = 'running' | 'succeeded' | 'cancelled' | 'failed'

export interface DeskJobRecord {
  operation: string
  kind: Kind
  status: DeskJobStatus
  progress: number
  error: string | null
  input: Record<string, unknown>
  createdAt: number
  updatedAt?: number
  result: Record<string, unknown> | null
}

export interface PersistedDeskOperation {
  operation: string
  kind: Kind
  inputHash: string
  input: Record<string, unknown>
  state: 'pending-submit' | 'unconfirmed' | DeskJobStatus
  progress: number
  result: Record<string, unknown> | null
  error: string | null
  createdAt: number
  updatedAt: number
  submitCount: number
}

export const DESK_OPERATIONS_STORAGE_KEY = 'union:workbench:desk-operations:v1'

export class DeskOperationManager {
  private storage: StorageLike | null
  private callFn: <T>(action: string, input?: object) => Promise<T>
  private memoryStore = new Map<string, string>()
  private disposed = false

  constructor(options: {
    storage?: StorageLike | null
    callFn?: <T>(action: string, input?: object) => Promise<T>
    callOptions?: DeskCallOptions
  } = {}) {
    this.storage = options.storage !== undefined ? options.storage : defaultBrowserStorage()
    this.callFn = options.callFn ?? ((action, input) => call(action, input, options.callOptions))
  }

  private readLedger(): Record<string, PersistedDeskOperation> {
    let raw: string | null = null
    if (this.storage) {
      try {
        raw = this.storage.getItem(DESK_OPERATIONS_STORAGE_KEY)
      } catch {
        raw = null
      }
    }
    if (raw === null) {
      raw = this.memoryStore.get(DESK_OPERATIONS_STORAGE_KEY) ?? null
    }
    if (!raw) return {}
    try {
      const parsed = JSON.parse(raw) as Record<string, PersistedDeskOperation>
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  private writeLedger(ledger: Record<string, PersistedDeskOperation>): void {
    const serialized = JSON.stringify(ledger)
    this.memoryStore.set(DESK_OPERATIONS_STORAGE_KEY, serialized)
    if (this.storage) {
      try {
        this.storage.setItem(DESK_OPERATIONS_STORAGE_KEY, serialized)
      } catch {
        // ignore quota errors
      }
    }
  }

  public listTrackedOperations(): PersistedDeskOperation[] {
    return Object.values(this.readLedger()).sort((a, b) => b.createdAt - a.createdAt)
  }

  public getTrackedOperation(operation: string): PersistedDeskOperation | null {
    return this.readLedger()[operation] ?? null
  }

  /**
   * 提交后台作业：
   * - 发送前先落盘 `operation` 与 `inputHash`；
   * - 同一 `operation` 携带不同输入直接拦截为 `OPERATION_CONFLICT`；
   * - 同一 `operation` 若已处于运行/完成/待确认状态，转为按操作号查询对账，绝不重复提交执行！
   */
  public async submitOperation(request: {
    operation: string
    kind: Kind
    input: Record<string, unknown>
  }): Promise<{ job: DeskJobRecord; deduplicated: boolean }> {
    if (this.disposed) {
      throw Object.assign(new Error('工作台操作管理器已关闭'), { code: 'UNAVAILABLE' })
    }
    const opId = String(request.operation ?? '').trim()
    if (!opId) {
      throw Object.assign(new Error(errors.INVALID_INPUT), { code: 'INVALID_INPUT' })
    }
    const inputHash = canonicalContentDigest({ kind: request.kind, input: request.input })
    const ledger = this.readLedger()
    const existing = ledger[opId]

    if (existing) {
      if (existing.inputHash !== inputHash || existing.kind !== request.kind) {
        throw Object.assign(new Error(errors.OPERATION_CONFLICT), { code: 'OPERATION_CONFLICT' })
      }
      if (existing.state === 'running' || existing.state === 'succeeded') {
        const reconciled = await this.reconcileOperation(opId)
        return { job: reconciled, deduplicated: true }
      }
      if (existing.state === 'pending-submit') {
        try {
          const reconciled = await this.reconcileOperation(opId)
          return { job: reconciled, deduplicated: true }
        } catch (err) {
          if ((err as { code?: string }).code !== 'NOT_FOUND') {
            throw err
          }
          // 仅当后端明确返回 NOT_FOUND（从未落库）时，允许沿用同一 operation 号补投一次
        }
      }
    }

    const now = Date.now()
    const entry: PersistedDeskOperation = existing ?? {
      operation: opId,
      kind: request.kind,
      inputHash,
      input: JSON.parse(JSON.stringify(request.input)) as Record<string, unknown>,
      state: 'pending-submit',
      progress: 0,
      result: null,
      error: null,
      createdAt: now,
      updatedAt: now,
      submitCount: 0,
    }
    entry.state = 'pending-submit'
    entry.submitCount += 1
    entry.updatedAt = now
    ledger[opId] = entry
    this.writeLedger(ledger)

    try {
      const job = await this.callFn<DeskJobRecord>('submit', {
        operation: opId,
        kind: request.kind,
        ...request.input,
      })
      const latestLedger = this.readLedger()
      latestLedger[opId] = {
        ...entry,
        state: job.status,
        progress: job.progress,
        result: job.result,
        error: job.error ? sanitizeWorkbenchText(job.error) : null,
        updatedAt: Date.now(),
      }
      this.writeLedger(latestLedger)
      return { job, deduplicated: false }
    } catch (err) {
      const code = (err as { code?: string }).code
      const latestLedger = this.readLedger()
      if (code === 'INVALID_INPUT' || code === 'OPERATION_CONFLICT') {
        delete latestLedger[opId]
      } else if (latestLedger[opId]) {
        latestLedger[opId].state = 'pending-submit'
        latestLedger[opId].error = err instanceof Error ? sanitizeWorkbenchText(err.message) : '提交结果未确认'
        latestLedger[opId].updatedAt = Date.now()
      }
      this.writeLedger(latestLedger)
      throw err
    }
  }

  /**
   * 仅按 `operationId` 查询后台作业状态（重开工作台后的权威对账通道，绝不触发 submit）
   */
  public async reconcileOperation(operation: string): Promise<DeskJobRecord> {
    const opId = String(operation ?? '').trim()
    if (!opId) {
      throw Object.assign(new Error(errors.INVALID_INPUT), { code: 'INVALID_INPUT' })
    }
    try {
      const job = await this.callFn<DeskJobRecord>('status', { operation: opId })
      const ledger = this.readLedger()
      const prev = ledger[opId]
      ledger[opId] = {
        operation: opId,
        kind: job.kind,
        inputHash: prev?.inputHash ?? canonicalContentDigest({ kind: job.kind, input: job.input }),
        input: prev?.input ?? job.input,
        state: job.status,
        progress: job.progress,
        result: job.result,
        error: job.error ? sanitizeWorkbenchText(job.error) : null,
        createdAt: prev?.createdAt ?? job.createdAt,
        updatedAt: Date.now(),
        submitCount: prev?.submitCount ?? 1,
      }
      this.writeLedger(ledger)
      return job
    } catch (err) {
      if ((err as { code?: string }).code === 'NOT_FOUND') {
        const ledger = this.readLedger()
        if (ledger[opId]) {
          ledger[opId].state = 'unconfirmed'
          ledger[opId].error = errors.NOT_FOUND
          ledger[opId].updatedAt = Date.now()
          this.writeLedger(ledger)
        }
      }
      throw err
    }
  }

  /**
   * 工作台界面退出后重开：恢复全部尚未终结的后台作业记录并按操作号逐一查询对账
   */
  public async reopenAndReconcileAll(): Promise<{
    reconciled: DeskJobRecord[]
    unconfirmed: string[]
  }> {
    const tracked = this.listTrackedOperations().filter(
      op => op.state === 'pending-submit' || op.state === 'running' || op.state === 'unconfirmed',
    )
    const reconciled: DeskJobRecord[] = []
    const unconfirmed: string[] = []
    for (const op of tracked) {
      try {
        const job = await this.reconcileOperation(op.operation)
        reconciled.push(job)
      } catch (err) {
        if ((err as { code?: string }).code === 'NOT_FOUND') {
          unconfirmed.push(op.operation)
        } else {
          throw err
        }
      }
    }
    return { reconciled, unconfirmed }
  }

  public async cancelOperation(operation: string): Promise<DeskJobRecord> {
    const job = await this.callFn<DeskJobRecord>('cancel', { operation })
    const ledger = this.readLedger()
    if (ledger[operation]) {
      ledger[operation].state = job.status
      ledger[operation].progress = job.progress
      ledger[operation].updatedAt = Date.now()
      this.writeLedger(ledger)
    }
    return job
  }

  /**
   * 仅释放当前工作台视图实例，绝不向后台发送 cancel，确保后台作业在界面退出后继续执行
   */
  public dispose(): void {
    this.disposed = true
  }
}

export function createDeskOperationManager(options?: {
  storage?: StorageLike | null
  callFn?: <T>(action: string, input?: object) => Promise<T>
  callOptions?: DeskCallOptions
}): DeskOperationManager {
  return new DeskOperationManager(options)
}
