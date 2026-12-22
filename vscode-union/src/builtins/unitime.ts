import { createHash, randomBytes, randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import {
  buildTimerSettlementId,
  COMMON_TIMEZONES,
  computeLiveClockDisplay,
  flattenActivityTree,
  formatDuration,
  formatWallClock,
  isValidTimeZone,
  resolveDefaultLeafHint,
} from '../../../vscode-unitime/src/helpers'
import type {
  ActiveClockView,
  ActivityTreeNode,
  ClockMode,
  TimeActivity,
  TimeEntry,
  TimeTable,
  WorkbenchSnapshot,
  WorkbenchTab,
} from '../../../vscode-unitime/src/types'
import { renderWorkbenchHtml } from '../../../vscode-unitime/src/workbenchHtml'
import type {
  ManifestModuleRegistryEntry,
  VscodeDisposable,
  VscodeWebviewPanelLike,
} from '../host/types.js'

export const moduleId = 'unitime'
export const canonicalId = 'union.unitime'
export const WORKBENCH_VIEW_TYPE = 'unitime.workbench'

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

export interface UniTimeGatewayAdapter {
  isConnected?: () => boolean
  fetchSnapshot?(): Promise<{
    readonly serverNow: number
    readonly active: ActiveClockView | null
    readonly tree?: ActivityTreeNode[]
    readonly flat?: TimeActivity[]
    readonly timetables?: TimeTable[]
    readonly entries?: TimeEntry[]
    readonly stats?: { todayTotalSec: number; allTimeTotalSec: number; todaySessionCount: number }
  }>
  clockStart?(params: {
    readonly mode: ClockMode
    readonly activityId: string
    readonly timetableId?: string | null
    readonly note?: string
    readonly sessionId?: string
  }): Promise<{ readonly active: ActiveClockView }>
  clockPause?(): Promise<{ readonly active: ActiveClockView | null }>
  clockResume?(): Promise<{ readonly active: ActiveClockView | null }>
  settleSegment?(params: {
    readonly settlementId: string
    readonly idempotencyKey: string
    readonly action: 'nextSegment' | 'stop'
    readonly sessionId: string
    readonly slotIndex: number
    readonly elapsedSec: number
    readonly discard?: boolean
  }): Promise<{
    readonly active: ActiveClockView | null
    readonly finished: boolean
    readonly entry: TimeEntry | null
  }>
  activitiesCreate?(params: { readonly name: string; readonly parentId?: string | null }): Promise<unknown>
  activitiesUpdate?(params: { readonly id: string; readonly name?: string }): Promise<unknown>
  activitiesDelete?(params: { readonly id: string }): Promise<unknown>
  activitiesSetDefaultChild?(params: { readonly parentId: string; readonly childId: string }): Promise<unknown>
}

export interface UniTimeStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export interface UniTimeSettlementRecord {
  readonly settlementId: string
  readonly workspaceId: string
  readonly sessionId: string
  readonly slotIndex: number
  readonly segmentId: string | null
  readonly status: 'settled' | 'cancelled'
  readonly ownerWindowId: string
  readonly settlementCount: number
  readonly settledAt: number
  readonly entry: (TimeEntry & { readonly settlementId?: string; readonly settledByWindowId?: string }) | null
}

export interface UniTimeSettlementOutcome {
  readonly settlementId: string
  readonly settled: boolean
  readonly deduplicated: boolean
  readonly cancelled: boolean
  readonly settlementCount: number
  readonly rewardCount: number
  readonly settledByWindowId: string
  readonly entry: (TimeEntry & { readonly settlementId?: string; readonly settledByWindowId?: string }) | null
  readonly nextActive: ActiveClockView | null
  readonly finished: boolean
  readonly offline: boolean
}

export interface UniTimeWorkspaceState {
  readonly workspaceId: string
  readonly userId: string
  readonly timeZone: string
  readonly activeSessionId: string | null
  readonly active: ActiveClockView | null
  readonly tree: ActivityTreeNode[]
  readonly flat: TimeActivity[]
  readonly timetables: TimeTable[]
  readonly entries: Array<TimeEntry & { readonly settlementId?: string; readonly settledByWindowId?: string }>
  readonly cancelledSessions: readonly string[]
  readonly updatedAt: number
}

export class UniTimeModuleError extends Error {
  public readonly code: string
  public readonly moduleId = moduleId
  constructor(code: string, message: string) {
    super(sanitizeTimeText(message))
    this.name = 'UniTimeModuleError'
    this.code = code
  }
}

const SECRET_RE = /\b(?:sk|pk|ghp|gho|pat|mgmt|admin)[_-][A-Za-z0-9_-]{4,}\b|\b(?:bearer|token)\s+[A-Za-z0-9._~+/=-]{4,}\b/gi
const PATH_RE = /(?:file:\/\/\/)?(?:\/(?:Users|home)\/[^\s'"`,;)}\]]+|[A-Za-z]:\\Users\\[^\s'"`,;)}\]]+)/gi

function sanitizeTimeText(raw: string): string {
  return String(raw ?? '')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(PATH_RE, '<redacted-path>')
    .replace(SECRET_RE, '[REDACTED]')
    .trim()
}

function getVscodeApi(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('vscode') as typeof import('vscode')
  } catch {
    return null
  }
}

const DEFAULT_TIMETABLE: TimeTable = {
  id: 'classic-pomodoro',
  name: '经典番茄钟',
  description: '25 分钟专注 + 5 分钟短休',
  builtin: true,
  repeatCount: 4,
  segments: [
    { id: 'pom-f1', title: '专注 #1', kind: 'focus', durationSec: 25 * 60, autoAdvance: false },
    { id: 'pom-b1', title: '短休 #1', kind: 'break', durationSec: 5 * 60, autoAdvance: false },
  ],
  createdAt: 1,
  updatedAt: 1,
}

const DEFAULT_ACTIVITIES: TimeActivity[] = [
  {
    id: 'act-default',
    parentId: null,
    name: '科研与工程',
    defaultChildId: null,
    isDefaultBucket: false,
    createdAt: 1,
    updatedAt: 1,
  },
]

const inFlightSettlements = new Map<string, Promise<UniTimeSettlementOutcome>>()

function createScopedStore(opts: {
  readonly workspaceId: string
  readonly userId: string
  readonly stateDir?: string
  readonly storage?: UniTimeStorageLike | null
  readonly fallbackMemory: Map<string, string>
}) {
  const scopeDigest = createHash('sha256')
    .update(JSON.stringify([opts.userId, opts.workspaceId, moduleId]), 'utf8')
    .digest('hex')
    .slice(0, 24)

  const resolvedBaseDir = opts.stateDir || process.env.UNI_STATE_DIR?.trim() || ''
  const dir = resolvedBaseDir ? path.join(resolvedBaseDir, 'unitime', scopeDigest) : ''

  return {
    scopeDigest,
    dir,
    readJson<T>(key: string, defaultValue: T): T {
      const scopedKey = `union:unitime:${scopeDigest}:${key}`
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
      const scopedKey = `union:unitime:${scopeDigest}:${key}`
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
    tryAcquireLock(lockName: string): string | null {
      if (!dir) return 'in-memory'
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const lockFile = path.join(dir, `${createHash('sha256').update(lockName).digest('hex').slice(0, 24)}.lock`)
      try {
        const fd = fs.openSync(lockFile, 'wx', 0o600)
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8')
        fs.closeSync(fd)
        return lockFile
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          return null
        }
        throw err
      }
    },
    releaseLock(lockHandle: string | null): void {
      if (!lockHandle || lockHandle === 'in-memory') return
      try {
        fs.rmSync(lockHandle, { force: true })
      } catch {
        // ignore
      }
    },
  }
}

export class UniTimeHostController {
  public readonly windowId: string
  #workspaceId: string
  #userId: string
  #stateDir?: string
  #storage?: UniTimeStorageLike | null
  #gatewayClient: UniTimeGatewayAdapter | null = null
  #nowFn: () => number = () => Date.now()
  #timeZone = ''
  #disposed = false
  readonly #memoryStore = new Map<string, string>()

  constructor(options: {
    readonly workspaceId: string
    readonly userId?: string
    readonly windowId?: string
    readonly stateDir?: string
    readonly storage?: UniTimeStorageLike | null
  }) {
    this.#workspaceId = options.workspaceId || 'empty-window'
    this.#userId = options.userId || 'local-user'
    this.windowId = options.windowId || `win-${randomUUID().slice(0, 8)}`
    this.#stateDir = options.stateDir
    this.#storage = options.storage
  }

  configure(options: {
    readonly gatewayClient?: UniTimeGatewayAdapter | null
    readonly stateDir?: string
    readonly storage?: UniTimeStorageLike | null
    readonly userId?: string
    readonly workspaceId?: string
    readonly windowId?: string
    readonly now?: () => number
    readonly timeZone?: string
  }): void {
    if (options.gatewayClient !== undefined) this.#gatewayClient = options.gatewayClient
    if (options.stateDir !== undefined) this.#stateDir = options.stateDir
    if (options.storage !== undefined) this.#storage = options.storage
    if (options.userId !== undefined && options.userId.trim()) this.#userId = options.userId.trim()
    if (options.workspaceId !== undefined && options.workspaceId.trim()) this.#workspaceId = options.workspaceId.trim()
    if (options.now) this.#nowFn = options.now
    if (options.timeZone !== undefined && isValidTimeZone(options.timeZone)) {
      this.#timeZone = options.timeZone.trim()
    }
  }

  switchWorkspace(workspaceId: string): UniTimeWorkspaceState {
    const next = String(workspaceId || '').trim() || 'empty-window'
    this.#workspaceId = next
    return this.readState()
  }

  dispose(): void {
    this.#disposed = true
  }

  #assertNotDisposed(): void {
    if (this.#disposed) {
      throw new UniTimeModuleError('UNAVAILABLE', 'UniTime 窗口实例已释放')
    }
  }

  isGatewayConnected(): boolean {
    if (this.#disposed || !this.#gatewayClient) return false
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

  readState(): UniTimeWorkspaceState {
    const fallback: UniTimeWorkspaceState = {
      workspaceId: this.#workspaceId,
      userId: this.#userId,
      timeZone: this.#timeZone,
      activeSessionId: null,
      active: null,
      tree: [],
      flat: [...DEFAULT_ACTIVITIES],
      timetables: [{ ...DEFAULT_TIMETABLE }],
      entries: [],
      cancelledSessions: [],
      updatedAt: this.#nowFn(),
    }
    const loaded = this.#store().readJson<UniTimeWorkspaceState>('state', fallback)
    return {
      ...fallback,
      ...loaded,
      workspaceId: this.#workspaceId,
      userId: this.#userId,
      timeZone: this.#timeZone || loaded.timeZone || '',
    }
  }

  #writeState(state: UniTimeWorkspaceState): void {
    this.#store().writeJson('state', state)
  }

  #readLedger(): Record<string, UniTimeSettlementRecord> {
    return this.#store().readJson<Record<string, UniTimeSettlementRecord>>('settlement-ledger', {})
  }

  #writeLedger(ledger: Record<string, UniTimeSettlementRecord>): void {
    this.#store().writeJson('settlement-ledger', ledger)
  }

  async syncSnapshot(): Promise<WorkbenchSnapshot> {
    this.#assertNotDisposed()
    const current = this.readState()
    const now = this.#nowFn()

    if (this.isGatewayConnected() && this.#gatewayClient?.fetchSnapshot) {
      try {
        const remote = await this.#gatewayClient.fetchSnapshot()
        const sessionId =
          remote.active && 'sessionId' in remote.active && typeof (remote.active as { sessionId?: unknown }).sessionId === 'string'
            ? (remote.active as { sessionId: string }).sessionId
            : current.activeSessionId ?? (remote.active ? `sess-${remote.active.startedAt}` : null)

        const mergedEntries = remote.entries ?? current.entries
        const nextState: UniTimeWorkspaceState = {
          ...current,
          activeSessionId: remote.active ? sessionId : null,
          active: remote.active,
          tree: remote.tree ?? current.tree,
          flat: remote.flat ?? current.flat,
          timetables: remote.timetables ?? current.timetables,
          entries: mergedEntries,
          updatedAt: remote.serverNow ?? now,
        }
        this.#writeState(nextState)
        return this.toWorkbenchSnapshot(nextState, true)
      } catch {
        return this.toWorkbenchSnapshot(current, false)
      }
    }

    return this.toWorkbenchSnapshot(current, this.isGatewayConnected())
  }

  toWorkbenchSnapshot(state: UniTimeWorkspaceState = this.readState(), connected = this.isGatewayConnected()): WorkbenchSnapshot {
    const now = this.#nowFn()
    const dayStart = new Date(now)
    dayStart.setHours(0, 0, 0, 0)
    const todayEntries = state.entries.filter((e) => e.startedAt >= dayStart.getTime())
    const todayTotalSec = todayEntries.reduce((s, e) => s + (e.durationSec || 0), 0)
    const allTimeTotalSec = state.entries.reduce((s, e) => s + (e.durationSec || 0), 0)

    return {
      connected,
      serverUrl: connected ? 'gateway://unitime' : 'offline://unitime',
      serverNow: now,
      timeZone: state.timeZone,
      active: state.active,
      tree: state.tree,
      flat: state.flat,
      timetables: state.timetables,
      entries: state.entries,
      stats: {
        todayTotalSec,
        allTimeTotalSec,
        todaySessionCount: todayEntries.length,
      },
    }
  }

  setTimeZone(tz: string): string {
    const cleaned = String(tz || '').trim()
    if (cleaned && !isValidTimeZone(cleaned)) {
      throw new UniTimeModuleError('INVALID_INPUT', `无效的 IANA 时区: ${cleaned}`)
    }
    this.#timeZone = cleaned
    const cur = this.readState()
    this.#writeState({ ...cur, timeZone: cleaned, updatedAt: this.#nowFn() })
    return cleaned
  }

  async startTimer(params: {
    readonly mode: ClockMode
    readonly activityId: string
    readonly timetableId?: string | null
    readonly note?: string
    readonly sessionId?: string
  }): Promise<{ readonly sessionId: string; readonly active: ActiveClockView }> {
    this.#assertNotDisposed()
    const now = this.#nowFn()
    const state = this.readState()
    const sessionId = (params.sessionId || `sess-${randomUUID().slice(0, 12)}`).trim()

    let active: ActiveClockView
    if (this.isGatewayConnected() && this.#gatewayClient?.clockStart) {
      const res = await this.#gatewayClient.clockStart({
        mode: params.mode,
        activityId: params.activityId,
        timetableId: params.timetableId,
        note: params.note,
        sessionId,
      })
      active = res.active
    } else {
      const resolved = resolveDefaultLeafHint(state.flat, params.activityId)
      const actName = resolved?.targetName || params.activityId
      const tt = params.mode === 'plan'
        ? state.timetables.find((t) => t.id === (params.timetableId || DEFAULT_TIMETABLE.id)) ?? state.timetables[0] ?? DEFAULT_TIMETABLE
        : null
      const seg = tt ? (tt.segments[0] ?? null) : null
      active = {
        mode: params.mode,
        status: 'running',
        requestedActivityId: params.activityId,
        requestedActivityName: actName,
        resolvedActivityId: resolved?.targetId ?? params.activityId,
        resolvedActivityName: actName,
        resolvedPathNames: resolved?.pathNames ?? [actName],
        timetableId: tt?.id ?? null,
        timetableName: tt?.name ?? null,
        slotIndex: 0,
        totalSlots: tt ? tt.segments.length * Math.max(1, tt.repeatCount) : undefined,
        currentSegment: seg,
        startedAt: now,
        segmentStartedAt: now,
        lastResumedAt: now,
        accumulatedSec: 0,
        elapsedSec: 0,
        note: params.note,
      }
    }

    this.#writeState({
      ...state,
      activeSessionId: sessionId,
      active,
      updatedAt: now,
    })
    return { sessionId, active }
  }

  /**
   * Recover an existing timer record (e.g., opened in a second VS Code window).
   */
  recoverTimerRecord(record: {
    readonly sessionId: string
    readonly active: ActiveClockView
  }): ActiveClockView {
    this.#assertNotDisposed()
    const state = this.readState()
    if (state.cancelledSessions.includes(record.sessionId)) {
      throw new UniTimeModuleError('ALREADY_CANCELLED', `计时会话 ${record.sessionId} 已取消，不可重复恢复`)
    }
    this.#writeState({
      ...state,
      activeSessionId: record.sessionId,
      active: record.active,
      updatedAt: this.#nowFn(),
    })
    return record.active
  }

  async pauseTimer(): Promise<ActiveClockView | null> {
    this.#assertNotDisposed()
    const state = this.readState()
    if (!state.active) return null
    const now = this.#nowFn()
    let nextActive: ActiveClockView | null
    if (this.isGatewayConnected() && this.#gatewayClient?.clockPause) {
      nextActive = (await this.#gatewayClient.clockPause()).active
    } else {
      const live = computeLiveClockDisplay(state.active, now)
      nextActive = {
        ...state.active,
        status: 'paused',
        accumulatedSec: live.elapsedSec,
        elapsedSec: live.elapsedSec,
      }
    }
    this.#writeState({ ...state, active: nextActive, updatedAt: now })
    return nextActive
  }

  async resumeTimer(): Promise<ActiveClockView | null> {
    this.#assertNotDisposed()
    const state = this.readState()
    if (!state.active) return null
    const now = this.#nowFn()
    let nextActive: ActiveClockView | null
    if (this.isGatewayConnected() && this.#gatewayClient?.clockResume) {
      nextActive = (await this.#gatewayClient.clockResume()).active
    } else {
      nextActive = {
        ...state.active,
        status: 'running',
        lastResumedAt: now,
      }
    }
    this.#writeState({ ...state, active: nextActive, updatedAt: now })
    return nextActive
  }

  async cancelTimer(options: { readonly sessionId?: string } = {}): Promise<UniTimeSettlementOutcome> {
    return this.settleSegment({
      action: 'stop',
      discard: true,
      sessionId: options.sessionId,
    })
  }

  /**
   * Single-settlement across multiple VS Code windows:
   * - Uses in-process flight deduplication + atomic `wx` claim lock + persisted ledger.
   * - Guarantees `settlementCount === 1` and zero duplicate entries/rewards when multiple
   *   windows settle the same recovered timer record concurrently or sequentially.
   * - When `discard: true`, cancels the active timer with zero reward (`settlementCount === 0`).
   */
  async settleSegment(options: {
    readonly action?: 'nextSegment' | 'stop'
    readonly discard?: boolean
    readonly sessionId?: string
    readonly settlementId?: string
    readonly nowMs?: number
  } = {}): Promise<UniTimeSettlementOutcome> {
    this.#assertNotDisposed()
    const action = options.action ?? 'nextSegment'
    const discard = options.discard === true
    const store = this.#store()
    const state = this.readState()
    const active = state.active
    const sessionId = (options.sessionId ?? state.activeSessionId ?? (active ? `sess-${active.startedAt}` : '')).trim()

    if (sessionId && state.cancelledSessions.includes(sessionId)) {
      return {
        settlementId: options.settlementId ?? '',
        settled: false,
        deduplicated: true,
        cancelled: true,
        settlementCount: 0,
        rewardCount: 0,
        settledByWindowId: this.windowId,
        entry: null,
        nextActive: null,
        finished: true,
        offline: !this.isGatewayConnected(),
      }
    }

    if (!active && !options.settlementId) {
      return {
        settlementId: '',
        settled: false,
        deduplicated: true,
        cancelled: discard,
        settlementCount: 0,
        rewardCount: 0,
        settledByWindowId: this.windowId,
        entry: null,
        nextActive: null,
        finished: true,
        offline: !this.isGatewayConnected(),
      }
    }

    const settlementId =
      options.settlementId ??
      buildTimerSettlementId({
        workspaceId: this.#workspaceId,
        sessionId,
        slotIndex: active?.slotIndex ?? 0,
        segmentId: active?.currentSegment?.id ?? null,
        action,
      })

    const flightKey = `${store.scopeDigest}::${this.#stateDir ?? 'mem'}::${settlementId}`
    const existingFlight = inFlightSettlements.get(flightKey)
    if (existingFlight) {
      const winner = await existingFlight
      return {
        ...winner,
        settled: false,
        deduplicated: true,
      }
    }

    const run = (async (): Promise<UniTimeSettlementOutcome> => {
      const ledgerBefore = this.#readLedger()
      const already = ledgerBefore[settlementId]
      if (already) {
        return {
          settlementId,
          settled: false,
          deduplicated: true,
          cancelled: already.status === 'cancelled',
          settlementCount: already.settlementCount,
          rewardCount: already.entry ? 1 : 0,
          settledByWindowId: already.ownerWindowId,
          entry: already.entry,
          nextActive: this.readState().active,
          finished: true,
          offline: !this.isGatewayConnected(),
        }
      }

      // Check if a cancel record already retired this sessionId
      const cancelKey = `cancel:${this.#workspaceId}:${sessionId}`
      if (ledgerBefore[cancelKey]) {
        return {
          settlementId,
          settled: false,
          deduplicated: true,
          cancelled: true,
          settlementCount: 0,
          rewardCount: 0,
          settledByWindowId: ledgerBefore[cancelKey].ownerWindowId,
          entry: null,
          nextActive: null,
          finished: true,
          offline: !this.isGatewayConnected(),
        }
      }

      const lockHandle = store.tryAcquireLock(discard ? cancelKey : settlementId)
      if (!lockHandle) {
        // Another window/process holds the settlement lock; wait briefly for it to commit its ledger entry.
        const waitDeadline = Date.now() + 2_000
        let settledNow = this.#readLedger()[settlementId] ?? this.#readLedger()[cancelKey]
        while (!settledNow && Date.now() < waitDeadline) {
          await new Promise((r) => setTimeout(r, 10))
          const latest = this.#readLedger()
          settledNow = latest[settlementId] ?? latest[cancelKey]
        }
        return {
          settlementId,
          settled: false,
          deduplicated: true,
          cancelled: settledNow?.status === 'cancelled' || discard,
          settlementCount: settledNow?.settlementCount ?? (discard ? 0 : 1),
          rewardCount: settledNow?.entry ? 1 : 0,
          settledByWindowId: settledNow?.ownerWindowId ?? 'concurrent-window',
          entry: settledNow?.entry ?? null,
          nextActive: this.readState().active,
          finished: true,
          offline: !this.isGatewayConnected(),
        }
      }

      try {
        // Double-check ledger after lock acquisition
        const ledgerCheck = this.#readLedger()
        const doubleExisting = ledgerCheck[settlementId] ?? ledgerCheck[cancelKey]
        if (doubleExisting) {
          return {
            settlementId,
            settled: false,
            deduplicated: true,
            cancelled: doubleExisting.status === 'cancelled',
            settlementCount: doubleExisting.settlementCount,
            rewardCount: doubleExisting.entry ? 1 : 0,
            settledByWindowId: doubleExisting.ownerWindowId,
            entry: doubleExisting.entry,
            nextActive: this.readState().active,
            finished: true,
            offline: !this.isGatewayConnected(),
          }
        }

        const now = options.nowMs ?? this.#nowFn()
        const live = active ? computeLiveClockDisplay(active, now) : { elapsedSec: 0 }
        let entry: (TimeEntry & { settlementId?: string; settledByWindowId?: string }) | null = null
        let nextActive: ActiveClockView | null = null
        let finished = true
        let offline = false

        if (this.isGatewayConnected() && this.#gatewayClient?.settleSegment) {
          const remote = await this.#gatewayClient.settleSegment({
            settlementId,
            idempotencyKey: settlementId,
            action,
            sessionId,
            slotIndex: active?.slotIndex ?? 0,
            elapsedSec: live.elapsedSec,
            discard,
          })
          entry = remote.entry
            ? { ...remote.entry, settlementId, settledByWindowId: this.windowId }
            : null
          nextActive = remote.active
          finished = remote.finished
        } else {
          offline = true
          if (active && !discard) {
            const shouldRecord = active.mode === 'free' || active.currentSegment?.kind !== 'break'
            if (shouldRecord) {
              const duration = Math.max(1, live.elapsedSec)
              entry = {
                id: `entry-${createHash('sha256').update(settlementId).digest('hex').slice(0, 12)}`,
                settlementId,
                settledByWindowId: this.windowId,
                activityId: active.resolvedActivityId,
                activityName: active.resolvedActivityName,
                mode: active.mode,
                timetableId: active.timetableId ?? null,
                slotIndex: active.slotIndex,
                slotTitle: active.currentSegment?.title ?? null,
                startedAt: active.segmentStartedAt,
                endedAt: now,
                durationSec: duration,
                note: active.note,
                createdAt: now,
              }
            }
          }
          if (!discard && action === 'nextSegment' && active && active.mode === 'plan' && active.timetableId) {
            const latest = this.readState()
            const tt = latest.timetables.find((t) => t.id === active.timetableId)
            const totalSlots = tt ? tt.segments.length * Math.max(1, tt.repeatCount) : 0
            const nextSlot = active.slotIndex + 1
            if (tt && nextSlot < totalSlots) {
              const seg = tt.segments[nextSlot % tt.segments.length] ?? null
              nextActive = {
                ...active,
                slotIndex: nextSlot,
                currentSegment: seg,
                segmentStartedAt: now,
                lastResumedAt: now,
                accumulatedSec: 0,
                elapsedSec: 0,
                status: 'running',
              }
              finished = false
            }
          }
        }

        const latestState = this.readState()
        const nextEntries = entry
          ? [entry, ...latestState.entries.filter((e) => e.id !== entry!.id && e.settlementId !== settlementId)]
          : [...latestState.entries]
        const nextCancelled = discard && sessionId
          ? [...new Set([...latestState.cancelledSessions, sessionId])]
          : latestState.cancelledSessions

        this.#writeState({
          ...latestState,
          activeSessionId: nextActive ? sessionId : null,
          active: nextActive,
          entries: nextEntries,
          cancelledSessions: nextCancelled,
          updatedAt: now,
        })

        const ledgerNow = this.#readLedger()
        const recordKey = discard ? cancelKey : settlementId
        const rec: UniTimeSettlementRecord = {
          settlementId: recordKey,
          workspaceId: this.#workspaceId,
          sessionId,
          slotIndex: active?.slotIndex ?? 0,
          segmentId: active?.currentSegment?.id ?? null,
          status: discard ? 'cancelled' : 'settled',
          ownerWindowId: this.windowId,
          settlementCount: discard ? 0 : 1,
          settledAt: now,
          entry,
        }
        ledgerNow[recordKey] = rec
        if (discard && settlementId) {
          ledgerNow[settlementId] = { ...rec, settlementId }
        }
        this.#writeLedger(ledgerNow)

        return {
          settlementId,
          settled: !discard,
          deduplicated: false,
          cancelled: discard,
          settlementCount: discard ? 0 : 1,
          rewardCount: entry ? 1 : 0,
          settledByWindowId: this.windowId,
          entry,
          nextActive,
          finished,
          offline,
        }
      } finally {
        store.releaseLock(lockHandle)
      }
    })()

    inFlightSettlements.set(flightKey, run)
    try {
      return await run
    } finally {
      inFlightSettlements.delete(flightKey)
    }
  }

  async autoAdvanceIfComplete(nowMs: number = this.#nowFn()): Promise<UniTimeSettlementOutcome | null> {
    this.#assertNotDisposed()
    const state = this.readState()
    if (!state.active) return null
    const live = computeLiveClockDisplay(state.active, nowMs)
    if (!live.isSegmentComplete) return null
    return this.settleSegment({ action: 'nextSegment', nowMs })
  }

  listEntries(): readonly (TimeEntry & { readonly settlementId?: string; readonly settledByWindowId?: string })[] {
    return this.readState().entries
  }

  getSettlementLedger(): Readonly<Record<string, UniTimeSettlementRecord>> {
    return this.#readLedger()
  }

  getSnapshot() {
    const state = this.readState()
    const snap = this.toWorkbenchSnapshot(state)
    return Object.freeze({
      moduleId,
      windowId: this.windowId,
      workspaceId: this.#workspaceId,
      userId: this.#userId,
      ...snap,
      activeSessionId: state.activeSessionId,
      ledgerCount: Object.keys(this.#readLedger()).length,
    })
  }
}

export async function setup(api: SubpluginApi): Promise<void> {
  const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
  const bus = api.hostService<ContextBusFacade>('union.contextBus')
  ui.getModuleMetadata(moduleId)

  const initialWs = bus.getActiveWorkspace()?.workspaceId || 'empty-window'
  const controller = new UniTimeHostController({ workspaceId: initialWs })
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

  const tryEmitSelection = (sessionId: string): void => {
    try {
      const sel = api.hostService<SelectionFacade>('union.selection')
      sel.emitSelection({
        moduleId,
        kind: 'time-session',
        itemIds: [sessionId],
        primaryId: sessionId,
      })
    } catch {
      // optional selection.emit
    }
  }

  const openWorkbenchPanel = (tab: WorkbenchTab = 'clock'): VscodeWebviewPanelLike => {
    const nonce = randomBytes(16).toString('hex')
    const snapshot = controller.toWorkbenchSnapshot()
    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: WORKBENCH_VIEW_TYPE,
      title: 'UniTime 工作台',
      html: renderWorkbenchHtml({ snapshot, initialTab: tab, nonce }),
    })
    panel.webview.options = { enableScripts: true }
    openPanels.add(panel)
    if (panel.webview.onDidReceiveMessage) {
      const sub = panel.webview.onDidReceiveMessage(async (raw: unknown) => {
        const msg = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
        const type = typeof msg.type === 'string' ? msg.type : ''
        try {
          if (type === 'refresh') {
            const snap = await controller.syncSnapshot()
            await panel.webview.postMessage?.({ type: 'snapshot', snapshot: snap })
          } else if (type === 'clock.nextSegment') {
            await controller.settleSegment({ action: 'nextSegment' })
            await panel.webview.postMessage?.({ type: 'snapshot', snapshot: controller.toWorkbenchSnapshot() })
          } else if (type === 'clock.stop') {
            await controller.settleSegment({ action: 'stop', discard: Boolean(msg.discard) })
            await panel.webview.postMessage?.({ type: 'snapshot', snapshot: controller.toWorkbenchSnapshot() })
          } else if (type === 'timezone.set' && typeof msg.timeZone === 'string') {
            controller.setTimeZone(msg.timeZone)
            await panel.webview.postMessage?.({ type: 'snapshot', snapshot: controller.toWorkbenchSnapshot() })
          }
        } catch (err) {
          await ui.showNotification(`UniTime 操作失败：${sanitizeTimeText(err instanceof Error ? err.message : String(err))}`)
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
  api.registerContribution('command', 'unitime.openWorkbench', async (arg?: unknown) => {
    const tab =
      arg && typeof arg === 'object' && 'tab' in arg
        ? ((arg as { tab?: WorkbenchTab }).tab ?? 'clock')
        : 'clock'
    openWorkbenchPanel(tab)
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'unitime.openWorkbench', tab }
  })

  api.registerContribution('command', 'unitime.refresh', async () => {
    const snapshot = await controller.syncSnapshot()
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'unitime.refresh', snapshot }
  })

  api.registerContribution('command', 'unitime.quickStartFree', async (arg?: unknown) => {
    const activityId =
      typeof arg === 'string' && arg.trim()
        ? arg.trim()
        : arg && typeof arg === 'object' && 'id' in arg
          ? String((arg as { id: unknown }).id)
          : 'act-default'
    const res = await controller.startTimer({ mode: 'free', activityId })
    tryEmitSelection(res.sessionId)
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'unitime.quickStartFree', ...res }
  })

  api.registerContribution('command', 'unitime.quickStartPlan', async (arg?: unknown) => {
    const obj = (arg && typeof arg === 'object' ? arg : {}) as { activityId?: string; timetableId?: string }
    const res = await controller.startTimer({
      mode: 'plan',
      activityId: obj.activityId || 'act-default',
      timetableId: obj.timetableId || 'classic-pomodoro',
    })
    tryEmitSelection(res.sessionId)
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'unitime.quickStartPlan', ...res }
  })

  api.registerContribution('command', 'unitime.clockAction', async (arg?: unknown) => {
    const action = arg && typeof arg === 'object' && 'action' in arg ? String((arg as { action: unknown }).action) : 'status'
    if (action === 'pause') return { ok: true, active: await controller.pauseTimer() }
    if (action === 'resume') return { ok: true, active: await controller.resumeTimer() }
    if (action === 'next') return { ok: true, ...(await controller.settleSegment({ action: 'nextSegment' })) }
    if (action === 'stop') return { ok: true, ...(await controller.settleSegment({ action: 'stop', discard: false })) }
    if (action === 'discard') return { ok: true, ...(await controller.cancelTimer()) }
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'unitime.clockAction', snapshot: controller.getSnapshot() }
  })

  api.registerContribution('command', 'unitime.selectTimeZone', async (tz?: unknown) => {
    if (typeof tz === 'string') {
      const applied = controller.setTimeZone(tz)
      return { ok: true, moduleId, timeZone: applied, presets: COMMON_TIMEZONES }
    }
    const wall = formatWallClock(Date.now(), controller.readState().timeZone)
    return { ok: true, moduleId, wall, presets: COMMON_TIMEZONES }
  })

  for (const cmdId of [
    'unitime.activities.createRoot',
    'unitime.activities.createChild',
    'unitime.activities.rename',
    'unitime.activities.setDefaultChild',
    'unitime.activities.delete',
    'unitime.openUtiFile',
    'unitime.openUtpFile',
  ]) {
    api.registerContribution('command', cmdId, async (arg?: unknown) => {
      if ((cmdId === 'unitime.openUtiFile' || cmdId === 'unitime.openUtpFile') && typeof arg === 'string' && vscodeApi?.workspace) {
        return { ok: true, moduleId, commandId: cmdId, target: arg }
      }
      return {
        ok: true,
        moduleId,
        canonicalId: api.id,
        commandId: cmdId,
        snapshot: controller.getSnapshot(),
      }
    })
  }

  // ---------- Additional Compute Settlement Commands ----------
  api.registerContribution('command', 'unitime.start', (input: unknown) => {
    const req = (input && typeof input === 'object' ? input : {}) as {
      mode: ClockMode
      activityId: string
      timetableId?: string | null
      note?: string
      sessionId?: string
    }
    return controller.startTimer(req)
  })
  api.registerContribution('command', 'unitime.pause', () => controller.pauseTimer())
  api.registerContribution('command', 'unitime.resume', () => controller.resumeTimer())
  api.registerContribution('command', 'unitime.settle', (opts: unknown) =>
    controller.settleSegment((opts as { action?: 'nextSegment' | 'stop'; discard?: boolean; sessionId?: string }) ?? {}),
  )
  api.registerContribution('command', 'unitime.stop', (opts: unknown) =>
    controller.settleSegment({ action: 'stop', ...((opts as { discard?: boolean; sessionId?: string }) ?? {}) }),
  )
  api.registerContribution('command', 'unitime.cancel', (opts: unknown) =>
    controller.cancelTimer((opts as { sessionId?: string }) ?? {}),
  )
  api.registerContribution('command', 'unitime.history', () => controller.listEntries())

  // ---------- Tree Views ----------
  api.registerContribution('view', 'unitime.activities', () => {
    const state = controller.readState()
    const flat = state.tree.length > 0 ? flattenActivityTree(state.tree) : state.flat
    if (flat.length === 0) {
      return [{ id: 'unitime.activities:empty', label: '暂无事项', description: 'UniTime' }]
    }
    return flat.map((act) => ({
      id: `unitime.activities:${act.id}`,
      label: act.name,
      description: 'todaySec' in act ? formatDuration((act as ActivityTreeNode).todaySec) : '活动事项',
    }))
  })

  api.registerContribution('view', 'unitime.timetables', () => {
    const state = controller.readState()
    return state.timetables.map((tt) => ({
      id: `unitime.timetables:${tt.id}`,
      label: tt.name,
      description: `${tt.segments.length} 段 ×${Math.max(1, tt.repeatCount || 1)}`,
    }))
  })

  // ---------- Languages (.uti, .utp) ----------
  for (const langId of ['unitime-issue', 'unitime-plan']) {
    api.registerContribution('language', langId, (docUri?: unknown) => ({
      ok: true,
      moduleId,
      languageId: langId,
      uri: typeof docUri === 'string' ? docUri : null,
      snapshot: controller.getSnapshot(),
    }))
  }

  // ---------- Structured Session Event Bridge ----------
  api.registerContribution('event', 'unitime.session', async (rawAction?: unknown) => {
    const req = (rawAction && typeof rawAction === 'object' ? rawAction : { action: 'getSnapshot' }) as Record<
      string,
      unknown
    >
    switch (req.action) {
      case 'configure':
        controller.configure({
          gatewayClient: req.gatewayClient as UniTimeGatewayAdapter | null | undefined,
          stateDir: typeof req.stateDir === 'string' ? req.stateDir : undefined,
          storage: req.storage as UniTimeStorageLike | null | undefined,
          userId: typeof req.userId === 'string' ? req.userId : undefined,
          workspaceId: typeof req.workspaceId === 'string' ? req.workspaceId : undefined,
          now: typeof req.now === 'function' ? (req.now as () => number) : undefined,
          timeZone: typeof req.timeZone === 'string' ? req.timeZone : undefined,
        })
        return controller.getSnapshot()
      case 'startTimer':
        return controller.startTimer(
          req as unknown as {
            mode: ClockMode
            activityId: string
            timetableId?: string | null
            note?: string
            sessionId?: string
          },
        )
      case 'recoverTimerRecord':
        return controller.recoverTimerRecord({
          sessionId: String(req.sessionId ?? ''),
          active: req.active as ActiveClockView,
        })
      case 'pauseTimer':
        return controller.pauseTimer()
      case 'resumeTimer':
        return controller.resumeTimer()
      case 'settle':
        return controller.settleSegment({
          action: req.settleAction === 'stop' ? 'stop' : 'nextSegment',
          discard: typeof req.discard === 'boolean' ? req.discard : undefined,
          sessionId: typeof req.sessionId === 'string' ? req.sessionId : undefined,
          settlementId: typeof req.settlementId === 'string' ? req.settlementId : undefined,
          nowMs: typeof req.nowMs === 'number' ? req.nowMs : undefined,
        })
      case 'cancel':
        return controller.cancelTimer({
          sessionId: typeof req.sessionId === 'string' ? req.sessionId : undefined,
        })
      case 'checkTimeout':
        return controller.autoAdvanceIfComplete(
          typeof req.nowMs === 'number' ? req.nowMs : undefined,
        )
      case 'switchWorkspace':
        return controller.switchWorkspace(String(req.workspaceId ?? ''))
      case 'syncSnapshot':
        return controller.syncSnapshot()
      case 'listEntries':
        return controller.listEntries()
      case 'getLedger':
        return controller.getSettlementLedger()
      case 'getSnapshot':
      default:
        return controller.getSnapshot()
    }
  })
}
