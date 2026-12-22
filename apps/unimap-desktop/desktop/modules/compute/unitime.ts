import { createDeskOperationManager, type DeskJobRecord, type DeskOperationManager } from '@/workflow/desk'
import { OfflineDocumentMirror } from '@/services/offlineMigration'
import {
  sanitizeWorkbenchData,
  sanitizeWorkbenchText,
  sha256Hex,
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
  createWorkspaceScopedStorage,
  generateComputeOperationId,
  readComputeMirrorDocument,
  resolveComputeScope,
  type ComputeWorkspaceScope,
} from './types'

export type UniTimeClockMode = 'free' | 'plan'
export type UniTimeClockStatus = 'running' | 'paused'
export type UniTimeSegmentKind = 'focus' | 'break'

export interface UniTimeActivity {
  readonly id: string
  readonly parentId: string | null
  readonly name: string
  readonly defaultChildId?: string | null
  readonly isDefaultBucket?: boolean
  readonly linkedIssueId?: string | null
}

export interface UniTimeSegment {
  readonly id: string
  readonly title: string
  readonly kind: UniTimeSegmentKind
  readonly durationSec: number
  readonly activityId?: string | null
  readonly autoAdvance?: boolean
  readonly scheduledStart?: string | null
}

export interface UniTimeTimetable {
  readonly id: string
  readonly name: string
  readonly description?: string | null
  readonly builtin?: boolean
  readonly repeatCount: number
  readonly segments: readonly UniTimeSegment[]
}

export interface UniTimeActiveClock {
  readonly sessionId: string
  readonly mode: UniTimeClockMode
  readonly status: UniTimeClockStatus
  readonly requestedActivityId: string
  readonly resolvedActivityId: string
  readonly resolvedActivityName: string
  readonly timetableId?: string | null
  readonly timetableName?: string | null
  readonly slotIndex: number
  readonly totalSlots?: number | null
  readonly currentSegment?: UniTimeSegment | null
  readonly startedAt: number
  readonly segmentStartedAt: number
  readonly lastResumedAt: number
  readonly accumulatedSec: number
  readonly elapsedSec: number
  readonly note?: string | null
}

export interface UniTimeEntry {
  readonly id: string
  readonly settlementId: string
  readonly activityId: string
  readonly activityName?: string
  readonly mode: UniTimeClockMode
  readonly timetableId?: string | null
  readonly segmentId?: string | null
  readonly segmentTitle?: string | null
  readonly slotIndex: number
  readonly startedAt: number
  readonly endedAt: number
  readonly durationSec: number
  readonly note?: string | null
  readonly synced: boolean
  readonly settledByWindowId: string
  readonly createdAt: number
}

export interface UniTimeStats {
  readonly todayTotalSec: number
  readonly allTimeTotalSec: number
  readonly todaySessionCount: number
}

export interface UniTimeLiveDisplay {
  readonly elapsedSec: number
  readonly remainingSec?: number
  readonly overtimeSec?: number
  readonly isSegmentComplete: boolean
  readonly displayText: string
}

export interface UniTimeSettlementLedgerRecord {
  readonly settlementId: string
  readonly workspaceId: string
  readonly sessionId: string
  readonly slotIndex: number
  readonly segmentId: string | null
  readonly status: 'claiming' | 'settled'
  readonly ownerWindowId: string
  readonly claimedAt: number
  readonly settledAt?: number
  readonly settlementCount: number
  readonly entry?: UniTimeEntry
}

export interface UniTimeSettlementOutcome {
  readonly settlementId: string
  readonly settled: boolean
  readonly deduplicated: boolean
  readonly settlementCount: number
  readonly settledByWindowId: string
  readonly entry: UniTimeEntry | null
  readonly nextActive: UniTimeActiveClock | null
  readonly finished: boolean
  readonly offline: boolean
}

export interface UniTimeGatewayClient {
  isConnected?: () => boolean
  fetchSnapshot?(): Promise<{
    readonly serverNow: number
    readonly active: UniTimeActiveClock | null
    readonly activities: readonly UniTimeActivity[]
    readonly timetables: readonly UniTimeTimetable[]
    readonly entries: readonly UniTimeEntry[]
    readonly stats?: UniTimeStats
  }>
  startClock?(params: {
    readonly mode: UniTimeClockMode
    readonly activityId: string
    readonly timetableId?: string | null
    readonly note?: string
    readonly sessionId: string
  }): Promise<{ readonly active: UniTimeActiveClock }>
  pauseClock?(): Promise<{ readonly active: UniTimeActiveClock }>
  resumeClock?(): Promise<{ readonly active: UniTimeActiveClock }>
  settleSegment?(params: {
    readonly settlementId: string
    readonly idempotencyKey: string
    readonly action: 'nextSegment' | 'stop'
    readonly sessionId: string
    readonly slotIndex: number
    readonly elapsedSec: number
    readonly discard?: boolean
  }): Promise<{
    readonly active: UniTimeActiveClock | null
    readonly finished: boolean
    readonly entry: UniTimeEntry | null
  }>
}

export interface UniTimeOfflineSnapshot {
  readonly workspaceId: string
  readonly instanceKey: string
  readonly connected: boolean
  readonly offlineReadOnly: boolean
  readonly active: UniTimeActiveClock | null
  readonly activities: readonly UniTimeActivity[]
  readonly timetables: readonly UniTimeTimetable[]
  readonly entries: readonly UniTimeEntry[]
  readonly stats: UniTimeStats
  readonly updatedAt: number
}

export interface UniTimeRuntimeOptions {
  readonly windowId?: string
  readonly storage?: StorageLike | null
  readonly mirror?: OfflineDocumentMirror
  readonly session?: WorkbenchBusinessSession | null
  readonly scope?: Partial<ComputeWorkspaceScope>
  readonly gatewayClient?: UniTimeGatewayClient | null
  readonly now?: () => number
  readonly enableBroadcast?: boolean
}

export const CLASSIC_POMODORO_TIMETABLE: UniTimeTimetable = Object.freeze({
  id: 'classic-pomodoro',
  name: '经典番茄钟 (25m / 5m)',
  description: '25 分钟专注 + 5 分钟休息，共 4 轮',
  builtin: true,
  repeatCount: 4,
  segments: Object.freeze([
    Object.freeze({ id: 'focus-1', title: '专注工作', kind: 'focus', durationSec: 25 * 60, autoAdvance: false }),
    Object.freeze({ id: 'break-1', title: '短休息', kind: 'break', durationSec: 5 * 60, autoAdvance: false }),
  ]),
})

const SNAPSHOT_STORAGE_KEY = 'snapshot:v1'
const SETTLEMENT_LEDGER_KEY = 'settlement-ledger:v1'
const LEASE_TTL_MS = 10_000

const inFlightSettlements = new Map<string, Promise<UniTimeSettlementOutcome>>()

export function formatTimerClock(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, Math.floor(sec)) : 0
  const hours = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  const secs = safe % 60
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}`
  }
  return `${mm}:${ss}`
}

export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0m'
  const total = Math.floor(sec)
  if (total < 60) return `${total}s`
  const totalMin = Math.floor(total / 60)
  const hours = Math.floor(totalMin / 60)
  const mins = totalMin % 60
  if (hours <= 0) return `${mins}m`
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
}

export function computeLiveClockDisplay(active: UniTimeActiveClock, nowMs: number = Date.now()): UniTimeLiveDisplay {
  const baseAccum = Number.isFinite(active.accumulatedSec) ? Math.max(0, active.accumulatedSec) : 0
  let elapsedSec: number
  if (active.status === 'running') {
    const resumedAt = Number.isFinite(active.lastResumedAt) ? active.lastResumedAt : nowMs
    elapsedSec = Math.floor(baseAccum + Math.max(0, (nowMs - resumedAt) / 1000))
  } else {
    const fallback = Number.isFinite(active.elapsedSec) ? active.elapsedSec : baseAccum
    elapsedSec = Math.max(0, Math.floor(baseAccum > 0 ? baseAccum : fallback))
  }

  if (active.mode === 'plan' && active.currentSegment && active.currentSegment.durationSec > 0) {
    const targetSec = Math.floor(active.currentSegment.durationSec)
    if (elapsedSec < targetSec) {
      const remainingSec = targetSec - elapsedSec
      return {
        elapsedSec,
        remainingSec,
        overtimeSec: 0,
        isSegmentComplete: false,
        displayText: formatTimerClock(remainingSec),
      }
    }
    const overtimeSec = elapsedSec - targetSec
    return {
      elapsedSec,
      remainingSec: 0,
      overtimeSec,
      isSegmentComplete: true,
      displayText: overtimeSec > 0 ? `+${formatTimerClock(overtimeSec)}` : '00:00',
    }
  }

  return {
    elapsedSec,
    isSegmentComplete: false,
    displayText: formatTimerClock(elapsedSec),
  }
}

export function resolveDefaultLeafActivity(
  activities: readonly UniTimeActivity[],
  activityId: string,
): UniTimeActivity | null {
  const byId = new Map(activities.map(a => [a.id, a]))
  let cur = byId.get(activityId)
  if (!cur) return null
  const seen = new Set<string>([cur.id])
  while (cur.defaultChildId) {
    const next = byId.get(cur.defaultChildId)
    if (!next || seen.has(next.id)) break
    seen.add(next.id)
    cur = next
  }
  return cur
}

export class UniTimeRuntime {
  public readonly moduleId = 'unitime' as const
  public readonly windowId: string
  private readonly scope: ComputeWorkspaceScope
  private readonly scopedStorage: StorageLike
  private readonly mirror: OfflineDocumentMirror
  private readonly session: WorkbenchBusinessSession | null
  private gatewayClient: UniTimeGatewayClient | null
  private readonly nowFn: () => number
  private readonly deskManager: DeskOperationManager
  private readonly listeners = new Set<(snapshot: UniTimeOfflineSnapshot) => void>()
  private channel: BroadcastChannel | null = null
  private disposed = false

  constructor(options: UniTimeRuntimeOptions = {}) {
    this.session = options.session ?? null
    this.scope = resolveComputeScope(this.session, options.scope)
    this.windowId = options.windowId ?? `win-${generateComputeOperationId('ut').slice(0, 8)}`
    this.scopedStorage = createWorkspaceScopedStorage(options.storage, this.scope, 'unitime')
    this.mirror = options.mirror ?? new OfflineDocumentMirror(this.scopedStorage)
    this.gatewayClient = options.gatewayClient ?? null
    this.nowFn = options.now ?? (() => Date.now())

    this.deskManager = createDeskOperationManager({
      storage: this.scopedStorage,
      callFn: async <T>(action: string, input: object = {}): Promise<T> => {
        return this.handleDeskOperation(action, input as Record<string, unknown>) as Promise<T>
      },
    })

    if (options.enableBroadcast !== false && typeof BroadcastChannel !== 'undefined') {
      try {
        const chName = `union:unitime:${sha256Hex(JSON.stringify([this.scope.instanceKey, this.scope.workspaceId])).slice(0, 16)}`
        this.channel = new BroadcastChannel(chName)
        this.channel.onmessage = () => {
          if (!this.disposed) {
            this.emitSnapshot(this.getSnapshot())
          }
        }
      } catch {
        this.channel = null
      }
    }
  }

  public getScope(): ComputeWorkspaceScope {
    return this.scope
  }

  public setGatewayClient(client: UniTimeGatewayClient | null): void {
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
      throw new ComputeModuleError('UNAVAILABLE', 'unitime', 'UniTime 窗口实例已释放')
    }
    assertComputeSessionAuthorized('unitime', this.session)
  }

  private defaultSnapshot(): UniTimeOfflineSnapshot {
    return {
      workspaceId: this.scope.workspaceId,
      instanceKey: this.scope.instanceKey,
      connected: this.isGatewayConnected(),
      offlineReadOnly: !this.isGatewayConnected(),
      active: null,
      activities: [
        { id: 'act-research', parentId: null, name: '科研工作' },
      ],
      timetables: [CLASSIC_POMODORO_TIMETABLE],
      entries: [],
      stats: { todayTotalSec: 0, allTimeTotalSec: 0, todaySessionCount: 0 },
      updatedAt: this.nowFn(),
    }
  }

  private readSnapshot(): UniTimeOfflineSnapshot {
    const raw = this.scopedStorage.getItem(SNAPSHOT_STORAGE_KEY)
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as UniTimeOfflineSnapshot
        if (parsed && parsed.workspaceId === this.scope.workspaceId) {
          return parsed
        }
      } catch {
        // fallback to mirror
      }
    }
    const mirrored = readComputeMirrorDocument<UniTimeOfflineSnapshot>(
      this.mirror.getCachedDocument(computeMirrorDocId('unitime', this.scope.workspaceId), this.scope.instanceKey),
    )
    if (mirrored && mirrored.workspaceId === this.scope.workspaceId) {
      return mirrored
    }
    return this.defaultSnapshot()
  }

  private writeSnapshot(snapshot: UniTimeOfflineSnapshot): UniTimeOfflineSnapshot {
    const clean = sanitizeWorkbenchData(snapshot) as UniTimeOfflineSnapshot
    this.scopedStorage.setItem(SNAPSHOT_STORAGE_KEY, JSON.stringify(clean))
    this.mirror.cacheDocument(
      buildComputeMirrorDocument({
        moduleId: 'unitime',
        workspaceId: this.scope.workspaceId,
        title: `UniTime 计时与活动历史 (${this.scope.workspaceId})`,
        payload: clean as unknown as Record<string, unknown>,
        updatedAt: clean.updatedAt,
      }),
      this.scope.instanceKey,
      this.scope.workspaceId,
    )
    this.emitSnapshot(clean)
    try {
      this.channel?.postMessage({ type: 'unitime.snapshot', workspaceId: this.scope.workspaceId, ts: clean.updatedAt })
    } catch {
      // ignore broadcast errors
    }
    return clean
  }

  private emitSnapshot(snapshot: UniTimeOfflineSnapshot): void {
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch {
        // isolate subscriber error
      }
    }
  }

  public subscribe(listener: (snapshot: UniTimeOfflineSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  public getSnapshot(): UniTimeOfflineSnapshot {
    const snap = this.readSnapshot()
    const connected = this.isGatewayConnected()
    return {
      ...snap,
      connected,
      offlineReadOnly: !connected,
    }
  }

  private readSettlementLedger(): Record<string, UniTimeSettlementLedgerRecord> {
    const raw = this.scopedStorage.getItem(SETTLEMENT_LEDGER_KEY)
    if (!raw) return {}
    try {
      const parsed = JSON.parse(raw) as Record<string, UniTimeSettlementLedgerRecord>
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  private writeSettlementLedger(ledger: Record<string, UniTimeSettlementLedgerRecord>): void {
    this.scopedStorage.setItem(SETTLEMENT_LEDGER_KEY, JSON.stringify(ledger))
  }

  public getSettlementRecord(settlementId: string): UniTimeSettlementLedgerRecord | null {
    return this.readSettlementLedger()[settlementId] ?? null
  }

  public listSettlementRecords(): readonly UniTimeSettlementLedgerRecord[] {
    return Object.values(this.readSettlementLedger()).sort(
      (a, b) => (b.settledAt ?? b.claimedAt) - (a.settledAt ?? a.claimedAt),
    )
  }

  public buildSettlementId(active: UniTimeActiveClock, action: 'nextSegment' | 'stop'): string {
    const segId = active.currentSegment?.id ?? 'free'
    const digest = sha256Hex(
      JSON.stringify([
        this.scope.instanceKey,
        this.scope.workspaceId,
        active.sessionId,
        active.slotIndex,
        segId,
        action === 'nextSegment' ? 'segment' : 'stop',
      ]),
    ).slice(0, 24)
    return `ut-settle-${digest}`
  }

  private computeStats(entries: readonly UniTimeEntry[], nowMs: number): UniTimeStats {
    const d = new Date(nowMs)
    d.setHours(0, 0, 0, 0)
    const todayStart = d.getTime()
    let todayTotalSec = 0
    let allTimeTotalSec = 0
    let todaySessionCount = 0
    for (const entry of entries) {
      allTimeTotalSec += entry.durationSec
      if (entry.startedAt >= todayStart || entry.createdAt >= todayStart) {
        todayTotalSec += entry.durationSec
        todaySessionCount += 1
      }
    }
    return { todayTotalSec, allTimeTotalSec, todaySessionCount }
  }

  public async syncFromGateway(): Promise<UniTimeOfflineSnapshot> {
    this.assertNotDisposed()
    const current = this.readSnapshot()
    if (!this.isGatewayConnected() || !this.gatewayClient?.fetchSnapshot) {
      return {
        ...current,
        connected: false,
        offlineReadOnly: true,
      }
    }
    const remote = await this.gatewayClient.fetchSnapshot()
    const mergedEntries = [...remote.entries]
    const seenIds = new Set(mergedEntries.map(e => e.settlementId || e.id))
    for (const localEntry of current.entries) {
      const k = localEntry.settlementId || localEntry.id
      if (!seenIds.has(k)) {
        mergedEntries.push(localEntry)
        seenIds.add(k)
      }
    }
    mergedEntries.sort((a, b) => b.createdAt - a.createdAt)
    const next: UniTimeOfflineSnapshot = {
      workspaceId: this.scope.workspaceId,
      instanceKey: this.scope.instanceKey,
      connected: true,
      offlineReadOnly: false,
      active: remote.active,
      activities: remote.activities.length > 0 ? remote.activities : current.activities,
      timetables: remote.timetables.length > 0 ? remote.timetables : current.timetables,
      entries: mergedEntries,
      stats: remote.stats ?? this.computeStats(mergedEntries, remote.serverNow ?? this.nowFn()),
      updatedAt: remote.serverNow ?? this.nowFn(),
    }
    return this.writeSnapshot(next)
  }

  public async startTimer(input: {
    readonly mode: UniTimeClockMode
    readonly activityId: string
    readonly timetableId?: string | null
    readonly note?: string
    readonly sessionId?: string
  }): Promise<UniTimeActiveClock> {
    this.assertNotDisposed()
    assertSafeComputeInput('unitime', input, 'unitime.startTimer')
    const current = this.readSnapshot()
    const now = this.nowFn()

    if (current.active) {
      await this.stopAndSettle()
    }

    const latest = this.readSnapshot()
    const sessionId = (input.sessionId ?? generateComputeOperationId('timer')).trim()

    if (this.isGatewayConnected() && this.gatewayClient?.startClock) {
      const res = await this.gatewayClient.startClock({
        mode: input.mode,
        activityId: input.activityId,
        timetableId: input.timetableId,
        note: input.note ? sanitizeWorkbenchText(input.note) : undefined,
        sessionId,
      })
      const next: UniTimeOfflineSnapshot = {
        ...latest,
        connected: true,
        offlineReadOnly: false,
        active: res.active,
        updatedAt: now,
      }
      this.writeSnapshot(next)
      return res.active
    }

    const resolved = resolveDefaultLeafActivity(latest.activities, input.activityId) ?? {
      id: input.activityId,
      parentId: null,
      name: input.activityId,
    }
    const timetable =
      input.mode === 'plan'
        ? latest.timetables.find(t => t.id === (input.timetableId ?? CLASSIC_POMODORO_TIMETABLE.id)) ??
          latest.timetables[0] ??
          CLASSIC_POMODORO_TIMETABLE
        : null
    const totalSlots = timetable ? timetable.segments.length * Math.max(1, timetable.repeatCount) : null
    const firstSeg = timetable ? timetable.segments[0] ?? null : null

    const active: UniTimeActiveClock = {
      sessionId,
      mode: input.mode,
      status: 'running',
      requestedActivityId: input.activityId,
      resolvedActivityId: resolved.id,
      resolvedActivityName: resolved.name,
      timetableId: timetable?.id ?? null,
      timetableName: timetable?.name ?? null,
      slotIndex: 0,
      totalSlots,
      currentSegment: firstSeg,
      startedAt: now,
      segmentStartedAt: now,
      lastResumedAt: now,
      accumulatedSec: 0,
      elapsedSec: 0,
      note: input.note ? sanitizeWorkbenchText(input.note) : null,
    }
    this.writeSnapshot({
      ...latest,
      active,
      updatedAt: now,
    })
    return active
  }

  public async pauseTimer(): Promise<UniTimeActiveClock> {
    this.assertNotDisposed()
    const snap = this.readSnapshot()
    if (!snap.active) {
      throw new ComputeModuleError('NOT_FOUND', 'unitime', '当前没有正在运行的计时器')
    }
    if (snap.active.status === 'paused') return snap.active
    const now = this.nowFn()
    if (this.isGatewayConnected() && this.gatewayClient?.pauseClock) {
      const res = await this.gatewayClient.pauseClock()
      this.writeSnapshot({ ...snap, active: res.active, updatedAt: now })
      return res.active
    }
    const live = computeLiveClockDisplay(snap.active, now)
    const paused: UniTimeActiveClock = {
      ...snap.active,
      status: 'paused',
      accumulatedSec: live.elapsedSec,
      elapsedSec: live.elapsedSec,
      lastResumedAt: now,
    }
    this.writeSnapshot({ ...snap, active: paused, updatedAt: now })
    return paused
  }

  public async resumeTimer(): Promise<UniTimeActiveClock> {
    this.assertNotDisposed()
    const snap = this.readSnapshot()
    if (!snap.active) {
      throw new ComputeModuleError('NOT_FOUND', 'unitime', '当前没有可恢复的计时器')
    }
    if (snap.active.status === 'running') return snap.active
    const now = this.nowFn()
    if (this.isGatewayConnected() && this.gatewayClient?.resumeClock) {
      const res = await this.gatewayClient.resumeClock()
      this.writeSnapshot({ ...snap, active: res.active, updatedAt: now })
      return res.active
    }
    const resumed: UniTimeActiveClock = {
      ...snap.active,
      status: 'running',
      lastResumedAt: now,
    }
    this.writeSnapshot({ ...snap, active: resumed, updatedAt: now })
    return resumed
  }

  private async handleDeskOperation(action: string, input: Record<string, unknown>): Promise<DeskJobRecord> {
    const opId = String(input.operation ?? '')
    if (action === 'submit') {
      const settlementId = String(input.settlementId ?? opId)
      const settlementAction = (input.action === 'nextSegment' ? 'nextSegment' : 'stop') as 'nextSegment' | 'stop'
      const sessionId = String(input.sessionId ?? '')
      const slotIndex = Number(input.slotIndex ?? 0)
      const elapsedSec = Number(input.elapsedSec ?? 0)
      const discard = input.discard === true

      const ledger = this.readSettlementLedger()
      const existing = ledger[settlementId]
      if (existing?.status === 'settled') {
        return {
          operation: opId,
          kind: 'time',
          status: 'succeeded',
          progress: 100,
          error: null,
          input,
          createdAt: existing.claimedAt,
          updatedAt: existing.settledAt ?? existing.claimedAt,
          result: {
            settledByWindowId: existing.ownerWindowId,
            settlementCount: existing.settlementCount,
            entry: existing.entry ?? null,
            nextActive: this.readSnapshot().active,
            finished: true,
            offline: !this.isGatewayConnected(),
          },
        }
      }

      const now = this.nowFn()
      const snap = this.readSnapshot()
      let entry: UniTimeEntry | null = null
      let nextActive: UniTimeActiveClock | null = null
      let finished = true
      let offline = false

      if (this.isGatewayConnected() && this.gatewayClient?.settleSegment) {
        const res = await this.gatewayClient.settleSegment({
          settlementId,
          idempotencyKey: settlementId,
          action: settlementAction,
          sessionId,
          slotIndex,
          elapsedSec,
          discard,
        })
        entry = res.entry
        nextActive = res.active
        finished = res.finished
      } else {
        offline = true
        const active = snap.active
        if (active && !discard) {
          const duration = Math.max(1, elapsedSec)
          entry = {
            id: `entry-${settlementId.slice(-12)}`,
            settlementId,
            activityId: active.resolvedActivityId,
            activityName: active.resolvedActivityName,
            mode: active.mode,
            timetableId: active.timetableId ?? null,
            segmentId: active.currentSegment?.id ?? null,
            segmentTitle: active.currentSegment?.title ?? null,
            slotIndex: active.slotIndex,
            startedAt: active.segmentStartedAt,
            endedAt: now,
            durationSec: duration,
            note: active.note ?? null,
            synced: false,
            settledByWindowId: this.windowId,
            createdAt: now,
          }
        }
        if (settlementAction === 'nextSegment' && active && active.mode === 'plan' && active.timetableId) {
          const tt = snap.timetables.find(t => t.id === active.timetableId)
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

      const nextEntries = entry
        ? [entry, ...snap.entries.filter(e => e.settlementId !== settlementId && e.id !== entry!.id)]
        : [...snap.entries]
      const updatedSnap: UniTimeOfflineSnapshot = {
        ...snap,
        connected: !offline,
        offlineReadOnly: offline,
        active: nextActive,
        entries: nextEntries,
        stats: this.computeStats(nextEntries, now),
        updatedAt: now,
      }
      this.writeSnapshot(updatedSnap)

      return {
        operation: opId,
        kind: 'time',
        status: 'succeeded',
        progress: 100,
        error: null,
        input,
        createdAt: now,
        updatedAt: now,
        result: {
          settledByWindowId: this.windowId,
          settlementCount: 1,
          entry,
          nextActive,
          finished,
          offline,
        },
      }
    }

    if (action === 'status') {
      const existing = this.readSettlementLedger()[opId]
      if (!existing) {
        throw new ComputeModuleError('NOT_FOUND', 'unitime', '未找到结算记录')
      }
      return {
        operation: opId,
        kind: 'time',
        status: existing.status === 'settled' ? 'succeeded' : 'running',
        progress: existing.status === 'settled' ? 100 : 50,
        error: null,
        input,
        createdAt: existing.claimedAt,
        updatedAt: existing.settledAt ?? existing.claimedAt,
        result: {
          settledByWindowId: existing.ownerWindowId,
          settlementCount: existing.settlementCount,
          entry: existing.entry ?? null,
          nextActive: this.readSnapshot().active,
          finished: true,
          offline: !this.isGatewayConnected(),
        },
      }
    }

    throw new ComputeModuleError('INVALID_INPUT', 'unitime', `不支持的计时操作: ${action}`)
  }

  /**
   * 跨多工作台窗口/标签单次结算：
   * 无论同一时段被多个窗口并发、顺序或重开后重复触发多少次，只产生一条结算记录 (settlementCount === 1)
   */
  public async settleSegment(options: {
    readonly action?: 'nextSegment' | 'stop'
    readonly discard?: boolean
    readonly settlementId?: string
  } = {}): Promise<UniTimeSettlementOutcome> {
    this.assertNotDisposed()
    const action = options.action ?? 'nextSegment'
    const discard = options.discard === true
    const snap = this.readSnapshot()
    const active = snap.active

    if (!active && !options.settlementId) {
      return {
        settlementId: '',
        settled: false,
        deduplicated: true,
        settlementCount: 0,
        settledByWindowId: this.windowId,
        entry: null,
        nextActive: null,
        finished: true,
        offline: !this.isGatewayConnected(),
      }
    }

    const settlementId = options.settlementId ?? this.buildSettlementId(active!, action)
    const flightKey = `${this.scope.instanceKey}::${this.scope.workspaceId}::${settlementId}`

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
      const ledger = this.readSettlementLedger()
      const existing = ledger[settlementId]
      const now = this.nowFn()

      if (existing) {
        if (existing.status === 'settled') {
          return {
            settlementId,
            settled: false,
            deduplicated: true,
            settlementCount: existing.settlementCount,
            settledByWindowId: existing.ownerWindowId,
            entry: existing.entry ?? null,
            nextActive: this.readSnapshot().active,
            finished: true,
            offline: !this.isGatewayConnected(),
          }
        }
        if (existing.status === 'claiming' && now - existing.claimedAt < LEASE_TTL_MS && existing.ownerWindowId !== this.windowId) {
          return {
            settlementId,
            settled: false,
            deduplicated: true,
            settlementCount: existing.settlementCount,
            settledByWindowId: existing.ownerWindowId,
            entry: existing.entry ?? null,
            nextActive: this.readSnapshot().active,
            finished: false,
            offline: !this.isGatewayConnected(),
          }
        }
      }

      ledger[settlementId] = {
        settlementId,
        workspaceId: this.scope.workspaceId,
        sessionId: active?.sessionId ?? settlementId,
        slotIndex: active?.slotIndex ?? 0,
        segmentId: active?.currentSegment?.id ?? null,
        status: 'claiming',
        ownerWindowId: this.windowId,
        claimedAt: now,
        settlementCount: 0,
      }
      this.writeSettlementLedger(ledger)

      const live = active ? computeLiveClockDisplay(active, now) : { elapsedSec: 0 }
      try {
        const { job, deduplicated } = await this.deskManager.submitOperation({
          operation: settlementId,
          kind: 'time',
          input: {
            settlementId,
            action,
            sessionId: active?.sessionId ?? settlementId,
            slotIndex: active?.slotIndex ?? 0,
            elapsedSec: live.elapsedSec,
            discard,
            workspaceId: this.scope.workspaceId,
          },
        })

        const res = (job.result ?? {}) as {
          settledByWindowId?: string
          settlementCount?: number
          entry?: UniTimeEntry | null
          nextActive?: UniTimeActiveClock | null
          finished?: boolean
          offline?: boolean
        }
        const entry = res.entry ?? null
        const settledByWindowId = res.settledByWindowId ?? this.windowId
        const latestLedger = this.readSettlementLedger()
        latestLedger[settlementId] = {
          ...(latestLedger[settlementId] ?? ledger[settlementId]),
          status: 'settled',
          ownerWindowId: settledByWindowId,
          settledAt: this.nowFn(),
          settlementCount: 1,
          ...(entry ? { entry } : {}),
        }
        this.writeSettlementLedger(latestLedger)

        return {
          settlementId,
          settled: !deduplicated,
          deduplicated,
          settlementCount: 1,
          settledByWindowId,
          entry,
          nextActive: res.nextActive ?? null,
          finished: res.finished ?? true,
          offline: Boolean(res.offline),
        }
      } catch (err) {
        const latestLedger = this.readSettlementLedger()
        if (latestLedger[settlementId]?.status === 'claiming' && latestLedger[settlementId]?.ownerWindowId === this.windowId) {
          delete latestLedger[settlementId]
          this.writeSettlementLedger(latestLedger)
        }
        throw err
      }
    })()

    inFlightSettlements.set(flightKey, run)
    try {
      return await run
    } finally {
      inFlightSettlements.delete(flightKey)
    }
  }

  public stopAndSettle(options: { readonly discard?: boolean } = {}): Promise<UniTimeSettlementOutcome> {
    return this.settleSegment({ action: 'stop', discard: options.discard })
  }

  public async autoAdvanceIfComplete(nowMs: number = this.nowFn()): Promise<UniTimeSettlementOutcome | null> {
    const snap = this.readSnapshot()
    if (!snap.active) return null
    const live = computeLiveClockDisplay(snap.active, nowMs)
    if (!live.isSegmentComplete) return null
    return this.settleSegment({ action: 'nextSegment' })
  }

  public listEntries(): readonly UniTimeEntry[] {
    return this.readSnapshot().entries
  }

  public listTimetables(): readonly UniTimeTimetable[] {
    return this.readSnapshot().timetables
  }

  public dispose(): void {
    this.disposed = true
    this.listeners.clear()
    this.deskManager.dispose()
    try {
      this.channel?.close()
    } catch {
      // ignore
    }
    this.channel = null
  }
}

export function createUniTimeRuntime(options: UniTimeRuntimeOptions = {}): UniTimeRuntime {
  return new UniTimeRuntime(options)
}

export interface UniTimeSubpluginOptions extends UniTimeRuntimeOptions {
  readonly onCreated?: (runtime: UniTimeRuntime) => void
}

export function createUniTimeSubpluginModule(options: UniTimeSubpluginOptions = {}): SubpluginModule {
  return {
    setup(api: SubpluginApi) {
      const runtime = createUniTimeRuntime(options)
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

      const tryEmitSelection = (sessionId: string) => {
        try {
          const selectionSvc = api.hostService<WorkbenchSelectionAdapter>('union.selection')
          selectionSvc.emitSelection({
            moduleId: 'unitime',
            kind: 'time-session',
            itemIds: [sessionId],
            primaryId: sessionId,
          })
        } catch {
          // selection.emit is optional
        }
      }

      regCmd('unitime.open', () => {
        const snap = runtime.getSnapshot()
        if (!snap.connected && hasOpt('ui.notify')) {
          windowSvc?.notify('info', 'UniTime 处于离线历史与本地计时模式')
        }
        return snap
      })

      regCmd('unitime.start', async (input: unknown) => {
        const active = await runtime.startTimer(
          input as { mode: UniTimeClockMode; activityId: string; timetableId?: string | null; note?: string },
        )
        tryEmitSelection(active.sessionId)
        return active
      })

      regCmd('unitime.pause', () => runtime.pauseTimer())
      regCmd('unitime.resume', () => runtime.resumeTimer())
      regCmd('unitime.settle', (opts: unknown) =>
        runtime.settleSegment((opts as { action?: 'nextSegment' | 'stop'; discard?: boolean }) ?? {}),
      )
      regCmd('unitime.stop', (opts: unknown) =>
        runtime.stopAndSettle((opts as { discard?: boolean }) ?? {}),
      )
      regCmd('unitime.history', () => runtime.listEntries())

      api.registerContribution('view', 'unitime.main', () => runtime.getSnapshot())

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
