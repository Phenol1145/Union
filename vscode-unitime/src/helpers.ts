import type {
    ActiveClockView,
    ActivityTreeNode,
    DefaultLeafResolution,
    FlatActivityTreeItem,
    LiveClockDisplay,
    TimeActivity,
    TimeZonePreset,
    WallClockDisplay,
} from './types'

/**
 * Curated list of common IANA timezones for quick selection.
 * Empty string ("") represents the local system timezone.
 */
export const COMMON_TIMEZONES: readonly TimeZonePreset[] = [
    { value: '', label: '本地系统时区', shortLabel: '本地' },
    { value: 'Asia/Shanghai', label: '中国标准时间 (Asia/Shanghai)', shortLabel: 'CST' },
    { value: 'Asia/Tokyo', label: '日本标准时间 (Asia/Tokyo)', shortLabel: 'JST' },
    { value: 'Asia/Singapore', label: '新加坡时间 (Asia/Singapore)', shortLabel: 'SGT' },
    { value: 'America/Los_Angeles', label: '美国太平洋时间 (America/Los_Angeles)', shortLabel: 'PT' },
    { value: 'America/New_York', label: '美国东部时间 (America/New_York)', shortLabel: 'ET' },
    { value: 'Europe/London', label: '英国时间 (Europe/London)', shortLabel: 'UK' },
    { value: 'Europe/Berlin', label: '中欧时间 (Europe/Berlin)', shortLabel: 'CET' },
    { value: 'Australia/Sydney', label: '澳大利亚东部时间 (Australia/Sydney)', shortLabel: 'AET' },
    { value: 'UTC', label: '协调世界时 (UTC)', shortLabel: 'UTC' },
]

/**
 * Validate whether an IANA timezone identifier is accepted by `Intl.DateTimeFormat`.
 */
export function isValidTimeZone(timeZone: string): boolean {
    const trimmed = (timeZone || '').trim()
    if (!trimmed) return true
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: trimmed })
        return true
    } catch {
        return false
    }
}

/**
 * Return a compact label for a resolved IANA timezone (used in the status bar).
 */
export function shortTimeZoneLabel(resolvedTimeZone: string): string {
    const match = COMMON_TIMEZONES.find((tz) => tz.value && tz.value.toLowerCase() === resolvedTimeZone.toLowerCase())
    if (match) return match.shortLabel
    const parts = resolvedTimeZone.split('/')
    const leaf = parts[parts.length - 1] || resolvedTimeZone
    return leaf.replace(/_/g, ' ')
}

/**
 * Format a wall-clock timestamp in the target IANA timezone purely locally via `Intl.DateTimeFormat`.
 * Safely falls back to the system timezone if an invalid IANA string is passed (never throws).
 */
export function formatWallClock(nowMs: number, timeZone?: string): WallClockDisplay {
    const safeMs = Number.isFinite(nowMs) ? nowMs : Date.now()
    const date = new Date(safeMs)
    const trimmed = typeof timeZone === 'string' ? timeZone.trim() : ''

    let activeTz: string | undefined
    let isCustom = false
    if (trimmed) {
        try {
            new Intl.DateTimeFormat('en-US', { timeZone: trimmed })
            activeTz = trimmed
            isCustom = true
        } catch {
            activeTz = undefined
            isCustom = false
        }
    }

    const baseOpts: Intl.DateTimeFormatOptions = activeTz ? { timeZone: activeTz } : {}
    let resolvedTimeZone = activeTz || 'UTC'
    const partMap: Record<string, string> = {}

    const tryFormatParts = (opts: Intl.DateTimeFormatOptions): boolean => {
        try {
            const fmt = new Intl.DateTimeFormat('en-US', opts)
            resolvedTimeZone = fmt.resolvedOptions().timeZone || activeTz || 'UTC'
            for (const part of fmt.formatToParts(date)) {
                if (part.type !== 'literal') {
                    partMap[part.type] = part.value
                }
            }
            return Boolean(partMap.year && partMap.month && partMap.day && partMap.hour && partMap.minute)
        } catch {
            return false
        }
    }

    const ok =
        tryFormatParts({
            ...baseOpts,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hourCycle: 'h23',
        }) ||
        tryFormatParts({
            ...baseOpts,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
        })

    const year = ok ? partMap.year || '1970' : String(date.getUTCFullYear()).padStart(4, '0')
    const month = ok ? partMap.month || '01' : String(date.getUTCMonth() + 1).padStart(2, '0')
    const day = ok ? partMap.day || '01' : String(date.getUTCDate()).padStart(2, '0')
    const rawHour = ok ? partMap.hour || '00' : String(date.getUTCHours()).padStart(2, '0')
    const hour = rawHour === '24' ? '00' : rawHour
    const minute = ok ? partMap.minute || '00' : String(date.getUTCMinutes()).padStart(2, '0')
    const second = ok ? partMap.second || '00' : String(date.getUTCSeconds()).padStart(2, '0')

    const timeStr = `${hour}:${minute}:${second}`
    const shortTimeStr = `${hour}:${minute}`
    const dateStr = `${year}-${month}-${day}`

    let weekdayStr = ''
    try {
        weekdayStr = new Intl.DateTimeFormat('zh-CN', {
            ...baseOpts,
            weekday: 'short',
        }).format(date)
    } catch {
        weekdayStr = ''
    }

    let offsetLabel = 'UTC+00:00'
    const asUtcMs = Date.UTC(
        Number(year),
        Number(month) - 1,
        Number(day),
        Number(hour),
        Number(minute),
        Number(second),
    )
    if (Number.isFinite(asUtcMs)) {
        const truncatedNowMs = Math.floor(safeMs / 1000) * 1000
        const diffMin = Math.round((asUtcMs - truncatedNowMs) / 60_000)
        if (Number.isFinite(diffMin)) {
            const sign = diffMin >= 0 ? '+' : '-'
            const absMin = Math.abs(diffMin)
            const offH = String(Math.floor(absMin / 60)).padStart(2, '0')
            const offM = String(absMin % 60).padStart(2, '0')
            offsetLabel = `UTC${sign}${offH}:${offM}`
        }
    }

    return {
        timeStr,
        shortTimeStr,
        dateStr,
        weekdayStr,
        offsetLabel,
        resolvedTimeZone,
        isCustom,
    }
}

/**
 * Format duration in seconds into a compact human-readable string.
 * Examples: 0 -> "0m", 45 -> "45s", 1500 -> "25m", 3660 -> "1h 1m", 7200 -> "2h"
 */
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

/**
 * Format seconds as MM:SS or HH:MM:SS for live timer displays.
 */
export function formatTimerClock(sec: number): string {
    const safe = Number.isFinite(sec) ? Math.max(0, Math.floor(sec)) : 0
    const hours = Math.floor(safe / 3600)
    const mins = Math.floor((safe % 3600) / 60)
    const secs = safe % 60
    const mm = String(mins).padStart(2, '0')
    const ss = String(secs).padStart(2, '0')
    if (hours > 0) {
        const hh = String(hours).padStart(2, '0')
        return `${hh}:${mm}:${ss}`
    }
    return `${mm}:${ss}`
}

/**
 * Compute live in-memory timer display from an ActiveClockView snapshot and current timestamp.
 * Does NOT make any RPC calls.
 */
export function computeLiveClockDisplay(
    active: ActiveClockView,
    nowMs: number = Date.now(),
): LiveClockDisplay {
    const baseAccum = Number.isFinite(active.accumulatedSec) ? Math.max(0, active.accumulatedSec) : 0
    let elapsedSec: number
    if (active.status === 'running') {
        const resumedAt = Number.isFinite(active.lastResumedAt) ? active.lastResumedAt : nowMs
        const deltaSec = Math.max(0, (nowMs - resumedAt) / 1000)
        elapsedSec = Math.floor(baseAccum + deltaSec)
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

/**
 * Resolve the effective default leaf activity when starting a timer on `activityId`.
 * Walks `defaultChildId` links with cycle protection.
 */
export function resolveDefaultLeafHint(
    flat: readonly TimeActivity[],
    activityId: string,
): DefaultLeafResolution | null {
    if (!activityId) return null
    const byId = new Map<string, TimeActivity>()
    for (const act of flat) {
        if (act && act.id) byId.set(act.id, act)
    }
    const start = byId.get(activityId)
    if (!start) return null

    const visited = new Set<string>([start.id])
    const pathNames: string[] = [start.name]
    let current = start

    while (current.defaultChildId) {
        const next = byId.get(current.defaultChildId)
        if (!next || visited.has(next.id)) break
        visited.add(next.id)
        pathNames.push(next.name)
        current = next
    }

    return {
        requestedId: start.id,
        targetId: current.id,
        targetName: current.name,
        pathNames,
        isRedirected: current.id !== start.id,
    }
}

/**
 * Flatten an ActivityTreeNode hierarchy in pre-order DFS, attaching depth and ancestor pathNames.
 */
export function flattenActivityTree(
    tree: readonly ActivityTreeNode[],
    parentPath: readonly string[] = [],
    depth = 0,
): FlatActivityTreeItem[] {
    const out: FlatActivityTreeItem[] = []
    for (const node of tree) {
        if (!node) continue
        const pathNames = [...parentPath, node.name]
        out.push({
            ...node,
            depth,
            pathNames,
        })
        if (Array.isArray(node.children) && node.children.length > 0) {
            out.push(...flattenActivityTree(node.children, pathNames, depth + 1))
        }
    }
    return out
}

/**
 * HTML-escape arbitrary user strings to prevent XSS in Webview templates.
 */
export function escapeHtml(input: unknown): string {
    const str = input === null || input === undefined ? '' : String(input)
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/**
 * Serialize JSON safely for embedding inside a `<script>` tag.
 */
export function safeJsonForScript(value: unknown): string {
    return JSON.stringify(value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029')
}

/**
 * Determine if an RPC method name is read-only (should NOT trigger WS refresh storms).
 */
const READ_ONLY_METHOD_RE =
    /(?:^|\.)(?:tree|list|status|summary|info|health|get|query|ping|read|search|stats|count|check|describe)$/i

export function isReadOnlyRpcMethod(method: string | undefined): boolean {
    if (!method) return true
    return READ_ONLY_METHOD_RE.test(method.trim())
}

/**
 * Build a deterministic, collision-resistant settlement identifier for a timer segment/session
 * so multiple VS Code windows recovering the same timer record converge on the exact same
 * settlement key (`settlementCount === 1`).
 */
export function buildTimerSettlementId(params: {
    readonly workspaceId: string
    readonly sessionId: string
    readonly slotIndex: number
    readonly segmentId?: string | null
    readonly action?: 'nextSegment' | 'stop'
}): string {
    const ws = String(params.workspaceId || 'default').trim()
    const sid = String(params.sessionId || '').trim()
    if (!sid) {
        throw new Error('Timer settlement requires a non-empty sessionId.')
    }
    const slot = Number.isSafeInteger(params.slotIndex) && params.slotIndex >= 0 ? params.slotIndex : 0
    const seg = params.segmentId ? String(params.segmentId).trim() : 'free'
    const action = params.action === 'stop' ? 'stop' : 'nextSegment'
    return `settle:${ws}:${sid}:${slot}:${seg}:${action}`
}
