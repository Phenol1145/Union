/**
 * TypeScript definitions matching UniEngine Gateway `ns: 'time'` RPC contract.
 */

export interface TimeActivity {
    id: string
    parentId: string | null
    name: string
    description?: string
    color?: string
    defaultChildId?: string | null
    isDefaultBucket?: boolean
    linkedIssueId?: string | null
    sortOrder?: number
    archived?: boolean
    createdAt: number
    updatedAt: number
}

export interface ActivityTreeNode extends TimeActivity {
    ownTotalSec: number
    ownTodaySec: number
    totalSec: number
    todaySec: number
    sessionCount: number
    filePath?: string
    children: ActivityTreeNode[]
}

export interface FlatActivityTreeItem extends ActivityTreeNode {
    depth: number
    pathNames: string[]
}

export type TimeSegmentKind = 'focus' | 'break'

export interface TimeTableSegment {
    id: string
    title: string
    kind: TimeSegmentKind
    durationSec: number
    activityId?: string | null
    autoAdvance?: boolean
    scheduledStart?: string | null
}

export interface TimeTable {
    id: string
    name: string
    description?: string
    builtin?: boolean
    repeatCount: number
    segments: TimeTableSegment[]
    filePath?: string
    createdAt: number
    updatedAt: number
}

export type ClockMode = 'free' | 'plan'
export type ClockStatus = 'running' | 'paused'

export interface ActiveClockView {
    mode: ClockMode
    status: ClockStatus
    requestedActivityId: string
    requestedActivityName: string
    resolvedActivityId: string
    resolvedActivityName: string
    resolvedPathNames: string[]
    timetableId?: string | null
    timetableName?: string | null
    slotIndex: number
    totalSlots?: number
    currentSegment?: TimeTableSegment | null
    startedAt: number
    segmentStartedAt: number
    lastResumedAt: number
    accumulatedSec: number
    elapsedSec: number
    remainingSec?: number
    overtimeSec?: number
    isSegmentComplete?: boolean
    note?: string
}

export interface TimeEntry {
    id: string
    activityId: string
    activityName?: string
    mode: ClockMode
    timetableId?: string | null
    slotIndex?: number | null
    slotTitle?: string | null
    startedAt: number
    endedAt: number
    durationSec: number
    note?: string
    createdAt: number
}

export interface TimeStatsSummary {
    todayTotalSec: number
    allTimeTotalSec: number
    todaySessionCount: number
    tree: ActivityTreeNode[]
}

export interface LiveClockDisplay {
    elapsedSec: number
    remainingSec?: number
    overtimeSec?: number
    isSegmentComplete: boolean
    displayText: string
}

export interface DefaultLeafResolution {
    requestedId: string
    targetId: string
    targetName: string
    pathNames: string[]
    isRedirected: boolean
}

export interface GatewayWsEvent {
    type?: string
    event?: string
    ns?: string
    method?: string
    client?: string
    ts?: number
    data?: unknown
}

export interface TimeZonePreset {
    value: string
    label: string
    shortLabel: string
}

export interface WallClockDisplay {
    timeStr: string
    shortTimeStr: string
    dateStr: string
    weekdayStr: string
    offsetLabel: string
    resolvedTimeZone: string
    isCustom: boolean
}

export type WorkbenchTab = 'clock' | 'activities' | 'timetables'

export interface WorkbenchSnapshot {
    connected: boolean
    serverUrl: string
    serverNow: number
    timeZone: string
    error?: string
    active: ActiveClockView | null
    tree: ActivityTreeNode[]
    flat: TimeActivity[]
    timetables: TimeTable[]
    entries: TimeEntry[]
    stats: {
        todayTotalSec: number
        allTimeTotalSec: number
        todaySessionCount: number
    }
}
