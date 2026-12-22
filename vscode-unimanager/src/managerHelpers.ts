import type {
    ManagerBurndownReport,
    ManagerIssue,
    ManagerIssueType,
    ManagerMilestone,
    ManagerModule,
    ManagerPriority,
    ManagerProject,
    ManagerStateGroup,
    ManagerWorkflowState,
} from '@uni/gateway-client'

/** Escape HTML special characters for safe attribute/text interpolation. */
export function escapeHtml(raw: string): string {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/** Build a strict Content-Security-Policy string for UniManager webviews. */
export function buildWebviewCsp(cspSource: string, nonce: string): string {
    const safeSource = escapeHtml((cspSource || "'self'").trim())
    const safeNonce = escapeHtml(nonce)
    return `default-src 'none'; img-src ${safeSource} data:; style-src ${safeSource} 'unsafe-inline'; script-src 'nonce-${safeNonce}';`
}

export const DEFAULT_WORKFLOW_STATES: ManagerWorkflowState[] = [
    { id: 'backlog', name: 'Backlog', group: 'backlog', color: '#a3a3a3', sequence: 1000, default: true },
    { id: 'todo', name: 'Todo', group: 'unstarted', color: '#3b82f6', sequence: 2000 },
    { id: 'in_progress', name: 'In Progress', group: 'started', color: '#f59e0b', sequence: 3000 },
    { id: 'in_review', name: 'In Review', group: 'started', color: '#8b5cf6', sequence: 3500 },
    { id: 'done', name: 'Done', group: 'completed', color: '#10b981', sequence: 4000 },
    { id: 'cancelled', name: 'Cancelled', group: 'cancelled', color: '#ef4444', sequence: 5000 },
]

export interface KanbanColumn {
    state: ManagerWorkflowState
    issues: ManagerIssue[]
    totalPoints: number
}

/** Group issues into ordered workflowState columns for Kanban rendering. */
export function groupIssuesByWorkflowState(
    project: Pick<ManagerProject, 'workflowStates'> | null | undefined,
    issues: readonly ManagerIssue[],
): KanbanColumn[] {
    const rawStates =
        project && Array.isArray(project.workflowStates) && project.workflowStates.length > 0
            ? project.workflowStates
            : DEFAULT_WORKFLOW_STATES
    const states = [...rawStates].sort((a, b) => a.sequence - b.sequence)

    const buckets = new Map<string, ManagerIssue[]>()
    const byNameLower = new Map<string, ManagerWorkflowState>()
    const firstByGroup = new Map<ManagerStateGroup, ManagerWorkflowState>()

    for (const st of states) {
        buckets.set(st.id, [])
        byNameLower.set(st.name.trim().toLowerCase(), st)
        if (!firstByGroup.has(st.group)) {
            firstByGroup.set(st.group, st)
        }
    }

    const fallbackState = states[0]!
    for (const issue of issues) {
        const nameKey = (issue.stateName || '').trim().toLowerCase()
        const target =
            byNameLower.get(nameKey) ??
            firstByGroup.get(issue.stateGroup) ??
            fallbackState
        const list = buckets.get(target.id)
        if (list) {
            list.push(issue)
        }
    }

    return states.map((state) => {
        const colIssues = (buckets.get(state.id) ?? []).sort((a, b) => {
            if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder
            return a.sequenceId - b.sequenceId
        })
        const totalPoints = colIssues.reduce(
            (sum, it) => sum + (typeof it.estimatePoints === 'number' && Number.isFinite(it.estimatePoints) ? it.estimatePoints : 0),
            0,
        )
        return { state, issues: colIssues, totalPoints }
    })
}

export interface IssueListFilter {
    stateGroup?: ManagerStateGroup | ''
    priority?: ManagerPriority | ''
    issueType?: ManagerIssueType | ''
    assigneeRef?: string
    cycleId?: string
    moduleId?: string
    milestoneId?: string
    label?: string
    search?: string
}

export const MANAGER_ISSUE_TYPES: readonly ManagerIssueType[] = ['epic', 'story', 'task', 'bug']

const VALID_ISSUE_TYPES = new Set<ManagerIssueType>(MANAGER_ISSUE_TYPES)

export function normalizeIssueType(raw: unknown): ManagerIssueType {
    return typeof raw === 'string' && VALID_ISSUE_TYPES.has(raw as ManagerIssueType)
        ? (raw as ManagerIssueType)
        : 'task'
}

/** Sort candidate parent issues with Epics first, then by sequenceId, excluding self. */
export function sortParentCandidates(
    issues: readonly ManagerIssue[],
    excludeIssueId?: string,
): ManagerIssue[] {
    return issues
        .filter((it) => !excludeIssueId || it.id !== excludeIssueId)
        .slice()
        .sort((a, b) => {
            const aEpic = normalizeIssueType(a.issueType) === 'epic' ? 0 : 1
            const bEpic = normalizeIssueType(b.issueType) === 'epic' ? 0 : 1
            if (aEpic !== bEpic) return aEpic - bEpic
            return a.sequenceId - b.sequenceId
        })
}

/** Pure client-side issue filter matching server-side list semantics for List & Triage. */
export function filterIssues(
    issues: readonly ManagerIssue[],
    filter: IssueListFilter,
): ManagerIssue[] {
    const searchLower = (filter.search || '').trim().toLowerCase()
    const assignee = (filter.assigneeRef || '').trim()
    const label = (filter.label || '').trim().toLowerCase()

    return issues.filter((it) => {
        if (filter.stateGroup && it.stateGroup !== filter.stateGroup) return false
        if (filter.priority && it.priority !== filter.priority) return false
        if (filter.issueType && normalizeIssueType(it.issueType) !== filter.issueType) return false
        if (filter.cycleId && it.cycleId !== filter.cycleId) return false
        if (filter.moduleId && it.moduleId !== filter.moduleId) return false
        if (filter.milestoneId && it.milestoneId !== filter.milestoneId) return false
        if (assignee) {
            if (assignee === '__unassigned__') {
                if (it.assigneeRefs.length > 0) return false
            } else if (!it.assigneeRefs.includes(assignee)) {
                return false
            }
        }
        if (label && !it.labels.some((l) => l.toLowerCase() === label)) return false
        if (searchLower) {
            const hay = [
                it.identifier,
                it.title,
                it.descriptionMd,
                it.stateName,
                it.labels.join(' '),
                it.assigneeRefs.join(' '),
            ]
                .join('\n')
                .toLowerCase()
            if (!hay.includes(searchLower)) return false
        }
        return true
    })
}

export interface RawBulkPatchInput {
    stateGroup?: string
    stateName?: string
    priority?: string
    issueType?: string
    cycleId?: string | null
    moduleId?: string | null
    milestoneId?: string | null
    assigneeRefs?: string[]
    addLabels?: string[]
    removeLabels?: string[]
}

const VALID_STATE_GROUPS = new Set<ManagerStateGroup>([
    'backlog',
    'unstarted',
    'started',
    'completed',
    'cancelled',
])

const VALID_PRIORITIES = new Set<ManagerPriority>(['urgent', 'high', 'medium', 'low', 'none'])

export interface NormalizedBulkPatch {
    stateGroup?: ManagerStateGroup
    stateName?: string
    priority?: ManagerPriority
    issueType?: ManagerIssueType
    cycleId?: string | null
    moduleId?: string | null
    milestoneId?: string | null
    assigneeRefs?: string[]
    addLabels?: string[]
    removeLabels?: string[]
}

/** Build a clean patch object for `manager.issueBulkUpdate`. */
export function buildBulkUpdatePatch(raw: RawBulkPatchInput): NormalizedBulkPatch {
    const patch: NormalizedBulkPatch = {}
    if (raw.stateGroup && VALID_STATE_GROUPS.has(raw.stateGroup as ManagerStateGroup)) {
        patch.stateGroup = raw.stateGroup as ManagerStateGroup
    }
    if (typeof raw.stateName === 'string' && raw.stateName.trim()) {
        patch.stateName = raw.stateName.trim()
    }
    if (raw.priority && VALID_PRIORITIES.has(raw.priority as ManagerPriority)) {
        patch.priority = raw.priority as ManagerPriority
    }
    if (raw.issueType && VALID_ISSUE_TYPES.has(raw.issueType as ManagerIssueType)) {
        patch.issueType = raw.issueType as ManagerIssueType
    }
    if (raw.cycleId !== undefined) {
        patch.cycleId = raw.cycleId === '__none__' || raw.cycleId === '' ? null : raw.cycleId
    }
    if (raw.moduleId !== undefined) {
        patch.moduleId = raw.moduleId === '__none__' || raw.moduleId === '' ? null : raw.moduleId
    }
    if (raw.milestoneId !== undefined) {
        patch.milestoneId = raw.milestoneId === '__none__' || raw.milestoneId === '' ? null : raw.milestoneId
    }
    if (Array.isArray(raw.assigneeRefs)) {
        patch.assigneeRefs = raw.assigneeRefs.map((s) => s.trim()).filter(Boolean)
    }
    if (Array.isArray(raw.addLabels) && raw.addLabels.length > 0) {
        patch.addLabels = raw.addLabels.map((s) => s.trim()).filter(Boolean)
    }
    if (Array.isArray(raw.removeLabels) && raw.removeLabels.length > 0) {
        patch.removeLabels = raw.removeLabels.map((s) => s.trim()).filter(Boolean)
    }
    return patch
}

/** Render a pure inline `<svg>` Burndown Chart (ideal guideline vs actual remaining points). */
export function buildBurndownChartSvg(
    report: ManagerBurndownReport | null | undefined,
    width = 620,
    height = 220,
): string {
    const padL = 44
    const padR = 20
    const padT = 18
    const padB = 34
    const innerW = Math.max(40, width - padL - padR)
    const innerH = Math.max(40, height - padT - padB)

    if (!report || !Array.isArray(report.series) || report.series.length === 0) {
        return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Cycle burndown chart">` +
            `<rect x="0" y="0" width="${width}" height="${height}" fill="none"/>` +
            `<text x="${Math.round(width / 2)}" y="${Math.round(height / 2)}" text-anchor="middle" fill="currentColor" opacity="0.6" font-size="12">No burndown series data available for this cycle</text>` +
            `</svg>`
    }

    const series = report.series
    const maxY = Math.max(
        1,
        report.totalPoints || 0,
        ...series.map((pt) => Math.max(pt.idealRemainingPoints, pt.actualRemainingPoints)),
    )
    const n = series.length
    const xAt = (idx: number): number =>
        n === 1 ? padL + innerW / 2 : padL + (idx / (n - 1)) * innerW
    const yAt = (val: number): number =>
        padT + innerH - Math.max(0, Math.min(1, val / maxY)) * innerH

    const idealPts = series.map((pt, i) => `${xAt(i).toFixed(1)},${yAt(pt.idealRemainingPoints).toFixed(1)}`).join(' ')
    const actualPts = series.map((pt, i) => `${xAt(i).toFixed(1)},${yAt(pt.actualRemainingPoints).toFixed(1)}`).join(' ')
    const areaPts = [
        `${xAt(0).toFixed(1)},${(padT + innerH).toFixed(1)}`,
        ...series.map((pt, i) => `${xAt(i).toFixed(1)},${yAt(pt.actualRemainingPoints).toFixed(1)}`),
        `${xAt(n - 1).toFixed(1)},${(padT + innerH).toFixed(1)}`,
    ].join(' ')

    const gridLines: string[] = []
    for (let step = 0; step <= 4; step += 1) {
        const val = (maxY * step) / 4
        const y = yAt(val)
        gridLines.push(
            `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + innerW}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.14" stroke-width="1"/>` +
            `<text x="${padL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="currentColor" opacity="0.65" font-size="10">${Math.round(val)}</text>`,
        )
    }

    const labelStep = Math.max(1, Math.ceil(n / 6))
    const xLabels: string[] = []
    for (let i = 0; i < n; i += labelStep) {
        const pt = series[i]!
        xLabels.push(
            `<text x="${xAt(i).toFixed(1)}" y="${height - 10}" text-anchor="middle" fill="currentColor" opacity="0.65" font-size="10">${escapeHtml(pt.date.slice(5))}</text>`,
        )
    }
    if (n > 1 && (n - 1) % labelStep !== 0) {
        const last = series[n - 1]!
        xLabels.push(
            `<text x="${xAt(n - 1).toFixed(1)}" y="${height - 10}" text-anchor="middle" fill="currentColor" opacity="0.65" font-size="10">${escapeHtml(last.date.slice(5))}</text>`,
        )
    }

    const dots = series
        .map((pt, i) => {
            const cx = xAt(i).toFixed(1)
            const cy = yAt(pt.actualRemainingPoints).toFixed(1)
            const tip = `${pt.date}: actual ${pt.actualRemainingPoints} pts, ideal ${pt.idealRemainingPoints.toFixed(1)} pts, done ${pt.completedCount}`
            return `<circle cx="${cx}" cy="${cy}" r="3" fill="#3794ff"><title>${escapeHtml(tip)}</title></circle>`
        })
        .join('')

    return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Cycle burndown chart">` +
        gridLines.join('') +
        `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + innerH}" stroke="currentColor" stroke-opacity="0.3" stroke-width="1"/>` +
        `<line x1="${padL}" y1="${padT + innerH}" x2="${padL + innerW}" y2="${padT + innerH}" stroke="currentColor" stroke-opacity="0.3" stroke-width="1"/>` +
        `<polygon points="${areaPts}" fill="#3794ff" fill-opacity="0.12"/>` +
        `<polyline fill="none" stroke="#8c8c8c" stroke-width="1.6" stroke-dasharray="5,4" points="${idealPts}"/>` +
        `<polyline fill="none" stroke="#3794ff" stroke-width="2.2" points="${actualPts}"/>` +
        dots +
        xLabels.join('') +
        `<g font-size="10" fill="currentColor">` +
        `<line x1="${padL + 8}" y1="10" x2="${padL + 24}" y2="10" stroke="#8c8c8c" stroke-width="1.6" stroke-dasharray="4,3"/>` +
        `<text x="${padL + 28}" y="13" opacity="0.8">Ideal</text>` +
        `<line x1="${padL + 72}" y1="10" x2="${padL + 88}" y2="10" stroke="#3794ff" stroke-width="2.2"/>` +
        `<text x="${padL + 92}" y="13" opacity="0.8">Actual Remaining (${report.remainingPoints}/${report.totalPoints} pts)</text>` +
        `</g>` +
        `</svg>`
}

function parseIsoDayMs(raw: string | null | undefined): number | null {
    if (!raw || typeof raw !== 'string') return null
    const trimmed = raw.trim()
    if (!trimmed) return null
    const ms = Date.parse(trimmed)
    return Number.isFinite(ms) ? ms : null
}

function formatDayShort(ms: number): string {
    const d = new Date(ms)
    const m = String(d.getUTCMonth() + 1).padStart(2, '0')
    const day = String(d.getUTCDate()).padStart(2, '0')
    return `${m}-${day}`
}

const MODULE_STATUS_COLOR: Record<string, string> = {
    backlog: '#737373',
    planned: '#3b82f6',
    'in-progress': '#f59e0b',
    paused: '#a855f7',
    completed: '#10b981',
    cancelled: '#ef4444',
}

const MILESTONE_STATUS_COLOR: Record<string, string> = {
    planned: '#3b82f6',
    'in-progress': '#f59e0b',
    completed: '#10b981',
    missed: '#ef4444',
}

/** Render a pure inline `<svg>` Roadmap Gantt Timeline across Modules and Milestones. */
export function buildRoadmapGanttSvg(
    modules: readonly ManagerModule[],
    milestones: readonly ManagerMilestone[],
    width = 720,
    rowHeight = 28,
): string {
    const itemsCount = modules.length + milestones.length
    const padL = 160
    const padR = 24
    const padT = 28
    const padB = 22
    const height = Math.max(120, padT + padB + Math.max(1, itemsCount) * rowHeight)
    const innerW = Math.max(100, width - padL - padR)

    if (itemsCount === 0) {
        return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Roadmap timeline">` +
            `<text x="${Math.round(width / 2)}" y="${Math.round(height / 2)}" text-anchor="middle" fill="currentColor" opacity="0.6" font-size="12">No modules or milestones to plot on roadmap</text>` +
            `</svg>`
    }

    const dates: number[] = []
    for (const m of modules) {
        const s = parseIsoDayMs(m.startDate)
        const t = parseIsoDayMs(m.targetDate)
        if (s !== null) dates.push(s)
        if (t !== null) dates.push(t)
    }
    for (const ms of milestones) {
        const t = parseIsoDayMs(ms.targetDate)
        if (t !== null) dates.push(t)
    }

    const now = Date.now()
    const dayMs = 86_400_000
    let minMs = dates.length > 0 ? Math.min(...dates) : now - 7 * dayMs
    let maxMs = dates.length > 0 ? Math.max(...dates) : now + 21 * dayMs
    if (maxMs <= minMs) {
        minMs -= 3 * dayMs
        maxMs += 11 * dayMs
    } else {
        const span = maxMs - minMs
        minMs -= Math.round(span * 0.05)
        maxMs += Math.round(span * 0.08)
    }
    const spanMs = Math.max(dayMs, maxMs - minMs)
    const xAt = (ms: number): number => padL + ((ms - minMs) / spanMs) * innerW

    const parts: string[] = []
    // Axis ticks
    for (let i = 0; i <= 4; i += 1) {
        const tickMs = minMs + (spanMs * i) / 4
        const x = xAt(tickMs).toFixed(1)
        parts.push(
            `<line x1="${x}" y1="${padT}" x2="${x}" y2="${height - padB}" stroke="currentColor" stroke-opacity="0.14" stroke-width="1"/>` +
            `<text x="${x}" y="16" text-anchor="middle" fill="currentColor" opacity="0.7" font-size="10">${formatDayShort(tickMs)}</text>`,
        )
    }

    let rowIdx = 0
    for (const mod of modules) {
        const y = padT + rowIdx * rowHeight
        const sMs = parseIsoDayMs(mod.startDate) ?? parseIsoDayMs(mod.targetDate) ?? minMs + spanMs * 0.1
        const eMs = parseIsoDayMs(mod.targetDate) ?? (sMs + 7 * dayMs)
        const x1 = xAt(Math.min(sMs, eMs))
        const x2 = Math.max(x1 + 10, xAt(Math.max(sMs, eMs)))
        const color = MODULE_STATUS_COLOR[mod.status] ?? '#3b82f6'
        const label = mod.name.length > 20 ? `${mod.name.slice(0, 19)}...` : mod.name
        parts.push(
            `<rect x="0" y="${y}" width="${width}" height="${rowHeight}" fill="currentColor" fill-opacity="${rowIdx % 2 === 0 ? '0.03' : '0'}"/>` +
            `<text x="8" y="${y + 18}" fill="currentColor" font-size="11">${escapeHtml(label)}</text>` +
            `<rect x="${x1.toFixed(1)}" y="${y + 6}" width="${(x2 - x1).toFixed(1)}" height="16" rx="3" fill="${color}" fill-opacity="0.82"><title>${escapeHtml(`${mod.name} (${mod.status})`)}</title></rect>` +
            `<text x="${(x1 + 5).toFixed(1)}" y="${y + 17}" fill="#ffffff" font-size="9">${escapeHtml(mod.status)}</text>`,
        )
        rowIdx += 1
    }

    for (const ms of milestones) {
        const y = padT + rowIdx * rowHeight
        const tMs = parseIsoDayMs(ms.targetDate) ?? (minMs + spanMs * 0.5)
        const cx = xAt(tMs)
        const cy = y + 14
        const color = MILESTONE_STATUS_COLOR[ms.status] ?? '#3b82f6'
        const label = ms.name.length > 20 ? `${ms.name.slice(0, 19)}...` : ms.name
        const pts = `${cx.toFixed(1)},${(cy - 7).toFixed(1)} ${(cx + 7).toFixed(1)},${cy.toFixed(1)} ${cx.toFixed(1)},${(cy + 7).toFixed(1)} ${(cx - 7).toFixed(1)},${cy.toFixed(1)}`
        parts.push(
            `<rect x="0" y="${y}" width="${width}" height="${rowHeight}" fill="currentColor" fill-opacity="${rowIdx % 2 === 0 ? '0.03' : '0'}"/>` +
            `<text x="8" y="${y + 18}" fill="currentColor" font-size="11">${escapeHtml(label)}</text>` +
            `<polygon points="${pts}" fill="${color}"><title>${escapeHtml(`Milestone: ${ms.name} (${ms.status})`)}</title></polygon>` +
            `<text x="${(cx + 11).toFixed(1)}" y="${y + 17}" fill="currentColor" opacity="0.75" font-size="10">${escapeHtml(ms.targetDate || ms.status)}</text>`,
        )
        rowIdx += 1
    }

    return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Roadmap Gantt timeline">${parts.join('')}</svg>`
}

export interface UniManagerWorkspaceFolderRef {
    physicalId: string
    label: string
    absPath?: string
    mountId?: string
    relPath?: string
    linkedAt?: number | string
}

export interface UniManagerProjectProfile {
    schemaVersion?: string
    projectId: string
    identifier?: string
    key?: string
    name?: string
    description?: string
    workspaceFolders?: UniManagerWorkspaceFolderRef[]
    updatedAt?: number | string
    [key: string]: unknown
}

export interface UniStorageWorkspaceMount {
    id?: string
    mountId?: string
    physicalId?: string
    label?: string
    name?: string
    role?: string
    absPath?: string
    rootPath?: string
    path?: string
    relPath?: string
}

export interface UniStorageWorkspaceZone {
    space?: string
    slug?: string
    name?: string
    plugin?: string
    label?: string
    relPath?: string
    absPath?: string
    physicalId?: string
    exists?: boolean
    fileCount?: number
    dirCount?: number
}

export interface WorkspaceFolderCandidate {
    physicalId: string
    label: string
    kind: 'mount' | 'zone'
    absPath?: string
    mountId?: string
    relPath?: string
    alreadyLinked: boolean
}

function pathBasename(raw: string | undefined): string {
    if (!raw || typeof raw !== 'string') return ''
    const cleaned = raw.replace(/[\\/]+$/, '')
    if (!cleaned) return ''
    const parts = cleaned.split(/[\\/]/)
    return parts[parts.length - 1] || cleaned
}

/** Normalize linked UniStorage Workspace folder references from backend profile payloads. */
export function normalizeWorkspaceFolderRefs(raw: unknown): UniManagerWorkspaceFolderRef[] {
    if (!Array.isArray(raw)) return []
    const seen = new Set<string>()
    const out: UniManagerWorkspaceFolderRef[] = []
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const physicalId = typeof rec.physicalId === 'string' ? rec.physicalId.trim() : ''
        if (!physicalId || seen.has(physicalId)) continue
        seen.add(physicalId)
        const absPath = typeof rec.absPath === 'string' && rec.absPath.trim() ? rec.absPath.trim() : undefined
        const relPath = typeof rec.relPath === 'string' && rec.relPath.trim() ? rec.relPath.trim() : undefined
        const mountId = typeof rec.mountId === 'string' && rec.mountId.trim() ? rec.mountId.trim() : undefined
        const rawLabel = typeof rec.label === 'string' ? rec.label.trim() : ''
        const label = rawLabel || pathBasename(absPath) || pathBasename(relPath) || physicalId
        const linkedAt =
            typeof rec.linkedAt === 'number' || typeof rec.linkedAt === 'string' ? rec.linkedAt : undefined
        out.push({
            physicalId,
            label,
            ...(absPath ? { absPath } : {}),
            ...(mountId ? { mountId } : {}),
            ...(relPath ? { relPath } : {}),
            ...(linkedAt !== undefined ? { linkedAt } : {}),
        })
    }
    return out
}

/** Build deduplicated UniStorage Workspace folder candidates from mounts and plugin zones. */
export function buildWorkspaceFolderCandidates(
    mounts: readonly UniStorageWorkspaceMount[] | null | undefined,
    zones: readonly UniStorageWorkspaceZone[] | null | undefined,
    existingPhysicalIds: readonly string[] = [],
): WorkspaceFolderCandidate[] {
    const linkedSet = new Set(existingPhysicalIds.map((s) => s.trim()).filter(Boolean))
    const seen = new Set<string>()
    const candidates: WorkspaceFolderCandidate[] = []

    for (const m of mounts || []) {
        if (!m || typeof m !== 'object') continue
        const absPath = (m.absPath || m.rootPath || m.path || '').trim() || undefined
        const mountId = (m.mountId || m.id || '').trim() || undefined
        const relPath = (m.relPath || '').trim() || undefined
        const physicalId =
            (m.physicalId || '').trim() ||
            (mountId ? `mount:${mountId}` : '') ||
            (absPath ? `workspace:${absPath}` : '')
        if (!physicalId || seen.has(physicalId)) continue
        seen.add(physicalId)
        const label = (m.label || m.name || '').trim() || pathBasename(absPath) || mountId || physicalId
        candidates.push({
            physicalId,
            label,
            kind: 'mount',
            ...(absPath ? { absPath } : {}),
            ...(mountId ? { mountId } : {}),
            ...(relPath ? { relPath } : {}),
            alreadyLinked: linkedSet.has(physicalId),
        })
    }

    for (const z of zones || []) {
        if (!z || typeof z !== 'object') continue
        const absPath = (z.absPath || '').trim() || undefined
        const relPath = (z.relPath || z.slug || z.name || '').trim() || undefined
        const physicalId =
            (z.physicalId || '').trim() ||
            (relPath ? `workspace:${relPath}` : '') ||
            (absPath ? `workspace:${absPath}` : '')
        if (!physicalId || seen.has(physicalId)) continue
        seen.add(physicalId)
        const label = (z.label || z.name || z.slug || '').trim() || pathBasename(absPath) || physicalId
        candidates.push({
            physicalId,
            label,
            kind: 'zone',
            ...(absPath ? { absPath } : {}),
            ...(relPath ? { relPath } : {}),
            alreadyLinked: linkedSet.has(physicalId),
        })
    }

    return candidates
}

/** Format a clean display basename for a `.umpp` project profile file. */
export function formatProfileFileName(
    filePath: string | null | undefined,
    projectKey: string | null | undefined,
): string {
    const base = pathBasename(filePath || undefined)
    if (base) return base
    const key = (projectKey || '').trim()
    return key ? `${key}.umpp` : '.umpp 档案'
}

/** Build a linkFolder payload when a user browses into a subfolder of a Workspace mount/zone. */
export function buildSubfolderLinkPayload(
    base: Pick<WorkspaceFolderCandidate, 'physicalId' | 'absPath' | 'mountId' | 'relPath'>,
    selectedAbsPath: string,
): {
    physicalId: string
    label: string
    absPath: string
    mountId?: string
    relPath?: string
} {
    const cleanSelected = selectedAbsPath.trim().replace(/[\\/]+$/, '')
    const cleanBase = (base.absPath || '').trim().replace(/[\\/]+$/, '')
    let subRel = ''
    if (cleanBase && cleanSelected.startsWith(cleanBase)) {
        subRel = cleanSelected.slice(cleanBase.length).replace(/^[\\/]+/, '').replace(/\\/g, '/')
    }
    const baseRel = (base.relPath || '').replace(/^[\\/]+|[\\/]+$/g, '')
    const combinedRel = [baseRel, subRel].filter(Boolean).join('/') || undefined
    const physicalId = !subRel
        ? base.physicalId
        : base.mountId
          ? `mount:${base.mountId}:${subRel}`
          : combinedRel
            ? `workspace:${combinedRel}`
            : `workspace:${cleanSelected}`
    const label = pathBasename(cleanSelected) || physicalId
    return {
        physicalId,
        label,
        absPath: cleanSelected,
        ...(base.mountId ? { mountId: base.mountId } : {}),
        ...(combinedRel ? { relPath: combinedRel } : {}),
    }
}

export type FolderMountMode = 'unistorage' | 'external'

export interface FolderMountModeItem {
    mode: FolderMountMode
    label: string
    description: string
}

/** Detect whether UniStorage (or UniMaterials) extension is installed in the host. */
export function isUniStorageInstalled(getExtension: (id: string) => unknown): boolean {
    return Boolean(getExtension('union.unistorage') || getExtension('union.unimaterials'))
}

export interface UniStorageAvailabilityResult {
    readonly available: boolean
    readonly reasonCode: 'ok' | 'unistorage-disabled' | 'unistorage-missing'
    readonly prompt: string
    readonly mountModes: FolderMountModeItem[]
}

/**
 * Resolve UniStorage availability inside the single-host capability registry (falling back
 * to extension probe when running standalone) and produce a clear prompt when absent.
 */
export function resolveUniStorageHostAvailability(opts: {
    readonly hasModule?: (moduleId: string) => boolean
    readonly isModuleEnabled?: (moduleId: string) => boolean
    readonly hasCapability?: (moduleId: string, capability: string) => boolean
    readonly getExtension?: (id: string) => unknown
}): UniStorageAvailabilityResult {
    let installed = false
    let enabled = false

    if (opts.hasModule) {
        installed = opts.hasModule('union.unistorage') || opts.hasModule('unistorage')
        const capOk = opts.hasCapability
            ? opts.hasCapability('union.unistorage', 'workspace.fs') || opts.hasCapability('unistorage', 'workspace.fs')
            : true
        const enabledOk = opts.isModuleEnabled
            ? opts.isModuleEnabled('union.unistorage') || opts.isModuleEnabled('unistorage')
            : true
        enabled = installed && capOk && enabledOk
    } else if (opts.getExtension) {
        installed = isUniStorageInstalled(opts.getExtension)
        enabled = installed
    }

    if (enabled) {
        return {
            available: true,
            reasonCode: 'ok',
            prompt: 'UniStorage 已就绪，可选择受管 Workspace 目录或外部文件夹。',
            mountModes: buildFolderMountModeItems(true),
        }
    }

    const reasonCode = installed ? 'unistorage-disabled' : 'unistorage-missing'
    const prompt = installed
        ? 'UniStorage 模块在当前工作区已停用，无法浏览受管 Workspace 目录；请先在 Union 插件管理中启用 UniStorage，或改用「挂载外部文件夹」。'
        : '当前宿主未安装或未启用 UniStorage 模块，已切换为仅支持「挂载外部文件夹」。'
    return {
        available: false,
        reasonCode,
        prompt,
        mountModes: buildFolderMountModeItems(false),
    }
}

/**
 * Build top-level folder mount mode QuickPick items.
 * When UniStorage is not installed, only the external folder option is returned.
 */
export function buildFolderMountModeItems(hasUniStorage: boolean): FolderMountModeItem[] {
    const externalItem: FolderMountModeItem = {
        mode: 'external',
        label: '挂载外部文件夹',
        description: '从本机磁盘选择任意物理文件夹',
    }
    if (!hasUniStorage) {
        return [externalItem]
    }
    return [
        {
            mode: 'unistorage',
            label: '挂载 UniStorage 受管文件夹',
            description: '从 UniStorage 管理的 Workspace / 挂载目录中选择',
        },
        externalItem,
    ]
}

export interface ProjectClosureResourceEntry {
    label: string
    absPath?: string
    relPath?: string
    kind?: string
    exists?: boolean
}

export interface ProjectClosureSummary {
    projectDir: string
    plugin: string
    viewPath: string
    name: string
    writableCount: number
    readonlyCount: number
    writableFiles: ProjectClosureResourceEntry[]
    readonlyRefs: ProjectClosureResourceEntry[]
}

export interface MatchedWorkspaceProject {
    projectId: string
    projectKey: string
    matchedFolder: UniManagerWorkspaceFolderRef
    matchKind: 'exact' | 'child' | 'parent'
}

function normalizeFsPath(raw: string | null | undefined): string {
    if (!raw || typeof raw !== 'string') return ''
    const unified = raw.trim().replace(/\\/g, '/')
    if (!unified) return ''
    if (unified === '/') return '/'
    return unified.replace(/\/+$/, '')
}

function isAbsoluteFsPath(p: string): boolean {
    return p.startsWith('/') || /^[a-zA-Z]:\//.test(p)
}

function joinNormalizedPath(baseDir: string, rel: string): string {
    const cleanBase = normalizeFsPath(baseDir)
    const cleanRel = rel.trim().replace(/\\/g, '/').replace(/^\/+/, '')
    if (!cleanBase) return cleanRel
    if (!cleanRel) return cleanBase
    if (cleanBase === '/') return `/${cleanRel}`
    return `${cleanBase}/${cleanRel}`
}

const KNOWN_PLUGIN_LABELS: Record<string, string> = {
    unimap: 'UniMap',
    unimanager: 'UniManager',
    uninotes: 'UniNotes',
    unicards: 'UniCards',
    unipapers: 'UniPapers',
    uniagents: 'UniAgents',
    unistorage: 'UniStorage',
    unioffice: 'UniOffice',
}

function formatClosurePluginName(plugin: string): string {
    const key = plugin.trim().toLowerCase()
    if (KNOWN_PLUGIN_LABELS[key]) return KNOWN_PLUGIN_LABELS[key]
    if (!key) return 'Closure'
    return key.charAt(0).toUpperCase() + key.slice(1)
}

function normalizeClosureResourceList(
    raw: unknown,
    projectDir: string,
): ProjectClosureResourceEntry[] {
    if (!Array.isArray(raw)) return []
    const seen = new Set<string>()
    const out: ProjectClosureResourceEntry[] = []

    for (const item of raw) {
        if (typeof item === 'string') {
            const trimmed = item.trim()
            if (!trimmed) continue
            const normalized = trimmed.replace(/\\/g, '/')
            const absPath = isAbsoluteFsPath(normalized)
                ? normalizeFsPath(normalized)
                : joinNormalizedPath(projectDir, normalized)
            const relPath = isAbsoluteFsPath(normalized) ? undefined : normalized
            const dedupKey = absPath || relPath || trimmed
            if (seen.has(dedupKey)) continue
            seen.add(dedupKey)
            out.push({
                label: pathBasename(absPath || relPath) || trimmed,
                ...(absPath ? { absPath } : {}),
                ...(relPath ? { relPath } : {}),
            })
            continue
        }

        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const rawAbs =
            (typeof rec.absPath === 'string' && rec.absPath.trim()) ||
            (typeof rec.targetPath === 'string' && rec.targetPath.trim()) ||
            (typeof rec.path === 'string' && isAbsoluteFsPath(rec.path.trim().replace(/\\/g, '/'))
                ? rec.path.trim()
                : '')
        const rawRel =
            (typeof rec.relPath === 'string' && rec.relPath.trim()) ||
            (typeof rec.path === 'string' && !isAbsoluteFsPath(rec.path.trim().replace(/\\/g, '/'))
                ? rec.path.trim()
                : '') ||
            (typeof rec.ref === 'string' && rec.ref.trim() ? rec.ref.trim() : '')
        const absPath = rawAbs
            ? normalizeFsPath(rawAbs)
            : rawRel && !rawRel.includes('://')
              ? joinNormalizedPath(projectDir, rawRel)
              : undefined
        const relPath = rawRel ? rawRel.replace(/\\/g, '/') : undefined
        const rawLabel =
            (typeof rec.label === 'string' && rec.label.trim()) ||
            (typeof rec.name === 'string' && rec.name.trim()) ||
            ''
        const label = rawLabel || pathBasename(absPath) || pathBasename(relPath) || rawRel || rawAbs
        if (!label) continue
        const dedupKey = absPath || relPath || label
        if (seen.has(dedupKey)) continue
        seen.add(dedupKey)
        const kind = typeof rec.kind === 'string' && rec.kind.trim() ? rec.kind.trim() : undefined
        const exists = typeof rec.exists === 'boolean' ? rec.exists : undefined
        out.push({
            label,
            ...(absPath ? { absPath } : {}),
            ...(relPath ? { relPath } : {}),
            ...(kind ? { kind } : {}),
            ...(exists !== undefined ? { exists } : {}),
        })
    }

    return out
}

/** Normalize a single `storage.closure.inspect` payload into `ProjectClosureSummary[]`. */
export function normalizeProjectClosureSummaries(
    projectDir: string,
    payload: unknown,
): ProjectClosureSummary[] {
    const cleanDir = normalizeFsPath(projectDir)
    if (!cleanDir || !payload || typeof payload !== 'object') return []

    const rawItems: unknown[] = Array.isArray(payload)
        ? payload
        : Array.isArray((payload as Record<string, unknown>).closures)
          ? ((payload as Record<string, unknown>).closures as unknown[])
          : Array.isArray((payload as Record<string, unknown>).views)
            ? ((payload as Record<string, unknown>).views as unknown[])
            : Array.isArray((payload as Record<string, unknown>).plugins)
              ? ((payload as Record<string, unknown>).plugins as unknown[])
              : typeof (payload as Record<string, unknown>).plugin === 'string' ||
                  typeof (payload as Record<string, unknown>).viewPath === 'string'
                ? [payload]
                : []

    const out: ProjectClosureSummary[] = []
    for (const item of rawItems) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const itemDir = normalizeFsPath(typeof rec.projectDir === 'string' ? rec.projectDir : '') || cleanDir
        const rawViewPath = typeof rec.viewPath === 'string' ? rec.viewPath.trim() : ''
        const inferredPlugin = rawViewPath
            ? pathBasename(rawViewPath).replace(/\.usv$/i, '')
            : ''
        const plugin =
            (typeof rec.plugin === 'string' && rec.plugin.trim()) ||
            inferredPlugin
        if (!plugin) continue

        const viewPath = rawViewPath
            ? isAbsoluteFsPath(rawViewPath.replace(/\\/g, '/'))
                ? normalizeFsPath(rawViewPath)
                : joinNormalizedPath(itemDir, rawViewPath)
            : joinNormalizedPath(itemDir, `.union/${plugin}.usv`)

        const name =
            (typeof rec.name === 'string' && rec.name.trim()) ||
            formatClosurePluginName(plugin)

        const writableFiles = normalizeClosureResourceList(
            rec.writableFiles ?? rec.writable ?? rec.files,
            itemDir,
        )
        const readonlyRefs = normalizeClosureResourceList(
            rec.readonlyRefs ?? rec.readonly ?? rec.refs,
            itemDir,
        )
        const writableCount =
            typeof rec.writableCount === 'number' && Number.isFinite(rec.writableCount)
                ? Math.max(0, Math.floor(rec.writableCount))
                : writableFiles.length
        const readonlyCount =
            typeof rec.readonlyCount === 'number' && Number.isFinite(rec.readonlyCount)
                ? Math.max(0, Math.floor(rec.readonlyCount))
                : readonlyRefs.length

        out.push({
            projectDir: itemDir,
            plugin,
            viewPath,
            name,
            writableCount,
            readonlyCount,
            writableFiles,
            readonlyRefs,
        })
    }

    return out
}

/** Aggregate and deduplicate `.union/*.usv` closures across multiple inspected project directories. */
export function aggregateProjectClosures(
    inspections: readonly { projectDir: string; payload: unknown }[],
): ProjectClosureSummary[] {
    const seen = new Set<string>()
    const out: ProjectClosureSummary[] = []
    for (const entry of inspections) {
        if (!entry || !entry.projectDir || !entry.payload) continue
        for (const summary of normalizeProjectClosureSummaries(entry.projectDir, entry.payload)) {
            const key = `${normalizeFsPath(summary.projectDir)}::${summary.plugin.toLowerCase()}::${normalizeFsPath(summary.viewPath)}`
            if (seen.has(key)) continue
            seen.add(key)
            out.push(summary)
        }
    }
    return out
}

/**
 * Match an open VSCode workspace directory against UniManager projects' linked `workspaceFolders`.
 * Supports exact matches as well as parent/child directory containment (with path-boundary safety).
 */
export function matchProjectByWorkspaceDir(
    projects: readonly Pick<ManagerProject, 'id' | 'key'>[],
    profiles: readonly UniManagerProjectProfile[],
    openWorkspaceDir: string | null | undefined,
): MatchedWorkspaceProject | null {
    const openNorm = normalizeFsPath(openWorkspaceDir)
    if (!openNorm || !Array.isArray(projects) || projects.length === 0 || !Array.isArray(profiles)) {
        return null
    }

    const byId = new Map<string, Pick<ManagerProject, 'id' | 'key'>>()
    const byKey = new Map<string, Pick<ManagerProject, 'id' | 'key'>>()
    for (const p of projects) {
        if (!p || !p.key) continue
        if (p.id) byId.set(p.id, p)
        byKey.set(p.key, p)
    }

    let best: (MatchedWorkspaceProject & { rank: number; tieBreakLen: number }) | null = null

    for (const profile of profiles) {
        if (!profile || typeof profile !== 'object') continue
        const proj =
            (profile.projectId ? byId.get(profile.projectId) : undefined) ??
            (profile.key ? byKey.get(profile.key) : undefined) ??
            (profile.identifier ? byKey.get(profile.identifier) : undefined)
        if (!proj) continue

        const folders = normalizeWorkspaceFolderRefs(profile.workspaceFolders)
        for (const folder of folders) {
            const folderNorm = normalizeFsPath(folder.absPath)
            if (!folderNorm) continue

            let matchKind: 'exact' | 'child' | 'parent' | null = null
            let rank = 0
            let tieBreakLen = folderNorm.length

            if (openNorm === folderNorm) {
                matchKind = 'exact'
                rank = 3
            } else if (
                folderNorm === '/' ||
                openNorm.startsWith(`${folderNorm}/`)
            ) {
                // Open folder is inside the linked project folder
                matchKind = 'child'
                rank = 2
            } else if (
                openNorm === '/' ||
                folderNorm.startsWith(`${openNorm}/`)
            ) {
                // Open folder is a parent of the linked project folder
                matchKind = 'parent'
                rank = 1
                tieBreakLen = -folderNorm.length
            }

            if (!matchKind) continue
            if (
                !best ||
                rank > best.rank ||
                (rank === best.rank && tieBreakLen > best.tieBreakLen)
            ) {
                best = {
                    projectId: proj.id,
                    projectKey: proj.key,
                    matchedFolder: folder,
                    matchKind,
                    rank,
                    tieBreakLen,
                }
            }
        }
    }

    if (!best) return null
    return {
        projectId: best.projectId,
        projectKey: best.projectKey,
        matchedFolder: best.matchedFolder,
        matchKind: best.matchKind,
    }
}
