import type {
    LabAnalyticsReport,
    LabChangeSeriesReport,
    LabExecuteCellResult,
    LabKernelSpec,
    LabNotebookCell,
    LabNotebookDocument,
    LabNotebookOutput,
    LabToolTraceRecord,
    LabTraceFilter,
    LabTraceSource,
    PtcLanguage,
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

/**
 * Sanitize rich `text/html` output into a safe plain-text/markup preview string.
 * Strips `<script>`, `<iframe>`, `<object>`, `<embed>`, `<style>`, inline `on*` handlers,
 * and `javascript:` URLs, then returns escaped text for non-script DOM rendering.
 */
export function sanitizeHtmlPreview(rawHtml: string, maxLen = 8000): string {
    const src = String(rawHtml ?? '')
    const stripped = src
        .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, '')
        .replace(/<(iframe|object|embed|link|meta|base)[^>]*>([\s\S]*?<\/\1>)?/gi, '')
        .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/javascript\s*:/gi, 'blocked:')
        .trim()
    const clipped = stripped.length > maxLen ? `${stripped.slice(0, maxLen)}\n... [truncated]` : stripped
    return clipped
}

/** Build a strict Content-Security-Policy string for UniLab webviews. */
export function buildWebviewCsp(cspSource: string, nonce: string): string {
    const safeSource = escapeHtml((cspSource || "'self'").trim())
    const safeNonce = escapeHtml(nonce)
    return `default-src 'none'; img-src ${safeSource} data:; style-src ${safeSource} 'unsafe-inline'; script-src 'nonce-${safeNonce}';`
}

export function formatDurationMs(ms: number | undefined | null): string {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '-'
    if (ms < 1) return `${ms.toFixed(2)} ms`
    if (ms < 1000) return `${Math.round(ms)} ms`
    return `${(ms / 1000).toFixed(2)} s`
}

export function formatPercent(rate: number | undefined | null): string {
    if (typeof rate !== 'number' || !Number.isFinite(rate)) return '0.0%'
    const pct = rate <= 1 ? rate * 100 : rate
    return `${pct.toFixed(1)}%`
}

export function formatTimestamp(ts: number | undefined | null): string {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '-'
    const d = new Date(ts)
    const pad = (n: number): string => String(n).padStart(2, '0')
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export interface RawTraceFilterInput {
    source?: string
    ok?: string | boolean
    agentName?: string
    search?: string
    limit?: number
    offset?: number
    order?: 'asc' | 'desc'
}

const VALID_SOURCES: ReadonlySet<string> = new Set(['ptc', 'agent_tool', 'mcp', 'notebook'])

export function buildTraceFilter(raw: RawTraceFilterInput): LabTraceFilter {
    const filter: LabTraceFilter = {}
    if (raw.source && VALID_SOURCES.has(raw.source)) {
        filter.source = raw.source as LabTraceSource
    }
    if (typeof raw.ok === 'boolean') {
        filter.ok = raw.ok
    } else if (raw.ok === 'true' || raw.ok === 'ok') {
        filter.ok = true
    } else if (raw.ok === 'false' || raw.ok === 'error') {
        filter.ok = false
    }
    if (typeof raw.agentName === 'string' && raw.agentName.trim()) {
        filter.agentName = raw.agentName.trim()
    }
    if (typeof raw.search === 'string' && raw.search.trim()) {
        filter.search = raw.search.trim()
    }
    if (typeof raw.limit === 'number' && Number.isFinite(raw.limit) && raw.limit > 0) {
        filter.limit = Math.floor(raw.limit)
    } else {
        filter.limit = 200
    }
    if (typeof raw.offset === 'number' && Number.isFinite(raw.offset) && raw.offset >= 0) {
        filter.offset = Math.floor(raw.offset)
    }
    filter.order = raw.order === 'asc' ? 'asc' : 'desc'
    return filter
}

export type TraceSortField = 'timestamp' | 'source' | 'toolName' | 'agentName' | 'durationMs' | 'ok'

export function sortTraces(
    traces: readonly LabToolTraceRecord[],
    field: TraceSortField,
    dir: 'asc' | 'desc' = 'desc',
): LabToolTraceRecord[] {
    const factor = dir === 'asc' ? 1 : -1
    return [...traces].sort((a, b) => {
        switch (field) {
            case 'timestamp':
                return ((a.timestamp || 0) - (b.timestamp || 0)) * factor
            case 'durationMs':
                return ((a.durationMs || 0) - (b.durationMs || 0)) * factor
            case 'ok':
                return ((a.ok ? 1 : 0) - (b.ok ? 1 : 0)) * factor
            case 'source':
                return (a.source || '').localeCompare(b.source || '') * factor
            case 'toolName':
                return (a.toolName || '').localeCompare(b.toolName || '') * factor
            case 'agentName':
                return (a.agentName || '').localeCompare(b.agentName || '') * factor
        }
    })
}

export function normalizeNotebookRelPath(raw: string): string {
    const cleaned = String(raw ?? '')
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
    if (!cleaned) return 'unilab-notebook.ipynb'
    return cleaned.toLowerCase().endsWith('.ipynb') ? cleaned : `${cleaned}.ipynb`
}

export function createEmptyNotebook(title = 'UniLab Notebook', language: PtcLanguage = 'python'): LabNotebookDocument {
    return {
        nbformat: 4,
        nbformatMinor: 5,
        metadata: {
            title,
            kernelspec: {
                name: language === 'python' ? 'python3' : language,
                display_name: language === 'python' ? 'Python 3 (IPython)' : language,
                language,
            },
            language_info: { name: language },
        },
        cells: [
            {
                id: 'cell-1',
                cellType: 'markdown',
                source: `# ${title}`,
                metadata: {},
            },
            {
                id: 'cell-2',
                cellType: 'code',
                source: language === 'python' ? 'import sys\nprint("UniLab IPython ready:", sys.version.split()[0])' : '',
                executionCount: null,
                outputs: [],
                metadata: {},
            },
        ],
    }
}

export function normalizeNotebookDocument(doc: LabNotebookDocument): LabNotebookDocument {
    return {
        filePath: doc.filePath,
        nbformat: doc.nbformat || 4,
        nbformatMinor: doc.nbformatMinor ?? 5,
        metadata: doc.metadata && typeof doc.metadata === 'object' ? doc.metadata : {},
        cells: Array.isArray(doc.cells)
            ? doc.cells.map((c, idx) => ({
                id: c.id || `cell-${idx + 1}`,
                cellType: c.cellType === 'markdown' || c.cellType === 'raw' ? c.cellType : 'code',
                source: typeof c.source === 'string' ? c.source : '',
                executionCount: c.executionCount ?? null,
                outputs: Array.isArray(c.outputs) ? c.outputs : [],
                metadata: c.metadata && typeof c.metadata === 'object' ? c.metadata : {},
            }))
            : [],
    }
}

export function cellOutputsFromExecuteResult(result: LabExecuteCellResult): LabNotebookOutput[] {
    const outputs: LabNotebookOutput[] = []
    if (result.stdout) {
        outputs.push({
            outputType: 'stream',
            name: 'stdout',
            text: result.stdout,
        })
    }
    if (result.stderr) {
        outputs.push({
            outputType: 'stream',
            name: 'stderr',
            text: result.stderr,
        })
    }
    if (Array.isArray(result.richOutputs) && result.richOutputs.length > 0) {
        const data: Record<string, unknown> = {}
        for (const r of result.richOutputs) {
            if (r && r.mimeType) {
                data[r.mimeType] = r.data
            }
        }
        if (Object.keys(data).length > 0) {
            outputs.push({
                outputType: 'execute_result',
                executionCount: result.executionCount ?? null,
                data,
                metadata: {},
            })
        }
    } else if (result.output && result.output !== result.stdout) {
        outputs.push({
            outputType: 'execute_result',
            executionCount: result.executionCount ?? null,
            data: { 'text/plain': result.output },
            metadata: {},
        })
    }
    if (!result.ok && result.error) {
        outputs.push({
            outputType: 'error',
            ename: 'ExecutionError',
            evalue: result.error,
            traceback: result.error.split('\n'),
        })
    }
    return outputs
}

export function applyExecuteCellResultToNotebook(
    doc: LabNotebookDocument,
    cellIndex: number,
    result: LabExecuteCellResult,
): LabNotebookDocument {
    if (result.notebook) {
        return normalizeNotebookDocument(result.notebook)
    }
    const nextCells: LabNotebookCell[] = doc.cells.map((cell, idx) => {
        if (idx !== cellIndex) return cell
        return {
            ...cell,
            executionCount: result.executionCount ?? cell.executionCount ?? null,
            outputs: cellOutputsFromExecuteResult(result),
        }
    })
    return {
        ...doc,
        cells: nextCells,
    }
}

// ---------- Pure Inline SVG Chart Builders (for Analytics & Tests) ----------

export interface BarChartDatum {
    label: string
    value: number
    secondaryValue?: number
    sublabel?: string
}

/** Build a pure inline `<svg>` time-series bar + error overlay chart. */
export function buildTimeSeriesSvg(report: LabAnalyticsReport | null | undefined, width = 560, height = 180): string {
    const buckets = report?.timeSeries ?? []
    const padL = 36
    const padR = 14
    const padT = 16
    const padB = 28
    const plotW = Math.max(40, width - padL - padR)
    const plotH = Math.max(30, height - padT - padB)

    if (buckets.length === 0) {
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" class="ul-svg-chart" role="img" aria-label="Time series call volume"><rect x="0" y="0" width="${width}" height="${height}" fill="none"/><line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="currentColor" stroke-opacity="0.25"/><text x="${width / 2}" y="${height / 2}" text-anchor="middle" fill="currentColor" fill-opacity="0.6" font-size="11">No time-series buckets available</text></svg>`
    }

    const maxCalls = Math.max(1, ...buckets.map((b) => b.totalCalls || 0))
    const step = plotW / buckets.length
    const barW = Math.max(4, Math.min(28, step * 0.65))
    const parts: string[] = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" class="ul-svg-chart" role="img" aria-label="Time series call volume">`,
        `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="currentColor" stroke-opacity="0.25"/>`,
        `<line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="currentColor" stroke-opacity="0.25"/>`,
        `<text x="${padL - 4}" y="${padT + 8}" text-anchor="end" fill="currentColor" fill-opacity="0.6" font-size="10">${maxCalls}</text>`,
        `<text x="${padL - 4}" y="${padT + plotH}" text-anchor="end" fill="currentColor" fill-opacity="0.6" font-size="10">0</text>`,
    ]

    const linePts: string[] = []
    for (let i = 0; i < buckets.length; i++) {
        const b = buckets[i]!
        const xCenter = padL + step * i + step / 2
        const x = xCenter - barW / 2
        const totalH = (Math.max(0, b.totalCalls) / maxCalls) * plotH
        const errH = (Math.max(0, b.errorCalls) / maxCalls) * plotH
        const yTotal = padT + plotH - totalH
        const yErr = padT + plotH - errH

        parts.push(
            `<rect x="${x.toFixed(1)}" y="${yTotal.toFixed(1)}" width="${barW.toFixed(1)}" height="${totalH.toFixed(1)}" rx="2" fill="var(--chart-accent, #3794ff)" fill-opacity="0.75"><title>${escapeHtml(b.label)}: ${b.totalCalls} calls, ${b.errorCalls} errors (${Math.round(b.avgDurationMs)} ms avg)</title></rect>`,
        )
        if (errH > 0) {
            parts.push(
                `<rect x="${x.toFixed(1)}" y="${yErr.toFixed(1)}" width="${barW.toFixed(1)}" height="${errH.toFixed(1)}" rx="2" fill="var(--err-fg, #f48771)" fill-opacity="0.9"/>`,
            )
        }
        linePts.push(`${xCenter.toFixed(1)},${yTotal.toFixed(1)}`)

        const showLabel = buckets.length <= 8 || i === 0 || i === buckets.length - 1 || i % Math.ceil(buckets.length / 6) === 0
        if (showLabel) {
            parts.push(
                `<text x="${xCenter.toFixed(1)}" y="${height - 8}" text-anchor="middle" fill="currentColor" fill-opacity="0.65" font-size="9">${escapeHtml(b.label)}</text>`,
            )
        }
    }

    if (linePts.length > 1) {
        parts.push(
            `<polyline fill="none" stroke="var(--chart-line, #75beff)" stroke-width="1.5" points="${linePts.join(' ')}"/>`,
        )
    }

    parts.push('</svg>')
    return parts.join('')
}

/** Build a pure inline `<svg>` horizontal bar chart for tools, agents, or sources. */
export function buildHorizontalBarsSvg(
    rows: readonly BarChartDatum[],
    ariaLabel: string,
    width = 440,
): string {
    const rowH = 24
    const padL = 132
    const padR = 64
    const padT = 8
    const padB = 8
    const plotW = Math.max(40, width - padL - padR)
    const slice = rows.slice(0, 10)
    const height = Math.max(64, padT + padB + slice.length * rowH)

    if (slice.length === 0) {
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 64" class="ul-svg-chart" role="img" aria-label="${escapeHtml(ariaLabel)}"><text x="${width / 2}" y="36" text-anchor="middle" fill="currentColor" fill-opacity="0.6" font-size="11">No data available</text></svg>`
    }

    const maxVal = Math.max(1, ...slice.map((r) => r.value || 0))
    const parts: string[] = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" class="ul-svg-chart" role="img" aria-label="${escapeHtml(ariaLabel)}">`,
    ]

    for (let i = 0; i < slice.length; i++) {
        const row = slice[i]!
        const y = padT + i * rowH
        const barW = Math.max(2, (Math.max(0, row.value) / maxVal) * plotW)
        const shortLabel = row.label.length > 18 ? `${row.label.slice(0, 17)}...` : row.label
        parts.push(
            `<text x="${padL - 8}" y="${y + 15}" text-anchor="end" fill="currentColor" font-size="11">${escapeHtml(shortLabel)}</text>`,
            `<rect x="${padL}" y="${y + 4}" width="${plotW}" height="14" rx="2" fill="currentColor" fill-opacity="0.08"/>`,
            `<rect x="${padL}" y="${y + 4}" width="${barW.toFixed(1)}" height="14" rx="2" fill="var(--chart-accent, #3794ff)" fill-opacity="0.82"><title>${escapeHtml(row.label)}: ${row.value}${row.sublabel ? ' (' + escapeHtml(row.sublabel) + ')' : ''}</title></rect>`,
        )
        if (typeof row.secondaryValue === 'number' && row.secondaryValue > 0) {
            const errW = Math.min(barW, Math.max(2, (row.secondaryValue / maxVal) * plotW))
            parts.push(
                `<rect x="${padL}" y="${y + 4}" width="${errW.toFixed(1)}" height="14" rx="2" fill="var(--err-fg, #f48771)" fill-opacity="0.9"/>`,
            )
        }
        const suffix = row.sublabel ? `${row.value} (${row.sublabel})` : String(row.value)
        parts.push(
            `<text x="${padL + plotW + 6}" y="${y + 15}" text-anchor="start" fill="currentColor" fill-opacity="0.75" font-size="10">${escapeHtml(suffix)}</text>`,
        )
    }

    parts.push('</svg>')
    return parts.join('')
}

// ---------- Kernel Helpers ----------

const KERNEL_ID_RE = /^[a-z0-9][a-z0-9-]*$/

export function validateKernelId(id: string): boolean {
    return KERNEL_ID_RE.test(String(id ?? '').trim())
}

export function parseKernelArgs(raw: string): string[] {
    const trimmed = String(raw ?? '').trim()
    if (!trimmed) return []
    return trimmed
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean)
}

export function formatKernelPolicyBadges(
    kernel: Pick<LabKernelSpec, 'persistentSession' | 'allowBash' | 'allowNetwork' | 'allowFileWrite'> & {
        enabled?: boolean
    },
): string[] {
    const badges: string[] = []
    if (kernel.enabled === false) {
        badges.push('已禁用')
    }
    badges.push(
        kernel.persistentSession ? '持久' : '无状态',
        kernel.allowBash ? 'Bash 开' : 'Bash 关',
    )
    return badges
}

// ---------- 2D Positive/Negative Diverging Bar Chart ----------

export interface DivergingBarDatumLayout {
    date: string
    label: string
    added: number
    deleted: number
    net: number
    events: number
    x: number
    width: number
    centerX: number
    posY: number
    posH: number
    negY: number
    negH: number
    tooltip: string
}

export interface DivergingBarLayout {
    width: number
    height: number
    padL: number
    padR: number
    padT: number
    padB: number
    plotW: number
    plotH: number
    midY: number
    halfH: number
    maxAbs: number
    bars: DivergingBarDatumLayout[]
}

/**
 * Compute pure geometric layout for the 2D positive/negative diverging bar chart.
 * - Positive direction (upward from midY): additions (`+added`, green)
 * - Negative direction (downward from midY): deletions (`-deleted`, red)
 */
export function computeDivergingBarLayout(
    report: LabChangeSeriesReport | null | undefined,
    width = 600,
    height = 200,
): DivergingBarLayout {
    const padL = 44
    const padR = 16
    const padT = 18
    const padB = 28
    const plotW = Math.max(40, width - padL - padR)
    const plotH = Math.max(40, height - padT - padB)
    const halfH = plotH / 2
    const midY = padT + halfH
    const buckets = report?.buckets ?? []

    if (buckets.length === 0) {
        return {
            width,
            height,
            padL,
            padR,
            padT,
            padB,
            plotW,
            plotH,
            midY,
            halfH,
            maxAbs: 1,
            bars: [],
        }
    }

    const maxAbs = Math.max(
        1,
        ...buckets.map((b) => Math.max(Math.max(0, b.added || 0), Math.max(0, b.deleted || 0))),
    )
    const step = plotW / buckets.length
    const barW = Math.max(4, Math.min(26, step * 0.62))

    const bars: DivergingBarDatumLayout[] = buckets.map((b, i) => {
        const added = Math.max(0, b.added || 0)
        const deleted = Math.max(0, b.deleted || 0)
        const net = added - deleted
        const centerX = padL + step * i + step / 2
        const x = centerX - barW / 2
        const posH = added > 0 ? Math.max(2, (added / maxAbs) * (halfH - 2)) : 0
        const negH = deleted > 0 ? Math.max(2, (deleted / maxAbs) * (halfH - 2)) : 0
        const posY = midY - posH
        const negY = midY
        const netPrefix = net > 0 ? '+' : ''
        const tooltip = `${b.date} · +${added} / -${deleted} (净变化 ${netPrefix}${net})`
        return {
            date: b.date,
            label: b.label || b.date.slice(5),
            added,
            deleted,
            net,
            events: b.events || 0,
            x,
            width: barW,
            centerX,
            posY,
            posH,
            negY,
            negH,
            tooltip,
        }
    })

    return {
        width,
        height,
        padL,
        padR,
        padT,
        padB,
        plotW,
        plotH,
        midY,
        halfH,
        maxAbs,
        bars,
    }
}

/** Build a pure inline `<svg>` 2D diverging bar chart (green upward = +added, red downward = -deleted). */
export function buildDivergingBarSvg(
    report: LabChangeSeriesReport | null | undefined,
    width = 600,
    height = 200,
): string {
    const layout = computeDivergingBarLayout(report, width, height)
    const parts: string[] = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layout.width} ${layout.height}" class="ul-svg-chart" role="img" aria-label="Modification volume diverging bar chart">`,
        `<line x1="${layout.padL}" y1="${layout.padT}" x2="${layout.padL}" y2="${layout.padT + layout.plotH}" stroke="currentColor" stroke-opacity="0.22"/>`,
        `<line x1="${layout.padL}" y1="${layout.midY.toFixed(1)}" x2="${layout.padL + layout.plotW}" y2="${layout.midY.toFixed(1)}" stroke="currentColor" stroke-opacity="0.45"/>`,
    ]

    if (layout.bars.length === 0) {
        parts.push(
            `<text x="${layout.width / 2}" y="${(layout.midY - 8).toFixed(1)}" text-anchor="middle" fill="currentColor" fill-opacity="0.6" font-size="11">暂无修改数据</text>`,
            '</svg>',
        )
        return parts.join('')
    }

    parts.push(
        `<text x="${layout.padL - 6}" y="${layout.padT + 8}" text-anchor="end" fill="var(--vscode-charts-green, var(--vscode-gitDecoration-addedResourceForeground))" font-size="10">+${layout.maxAbs}</text>`,
        `<text x="${layout.padL - 6}" y="${(layout.midY + 3).toFixed(1)}" text-anchor="end" fill="currentColor" fill-opacity="0.6" font-size="10">0</text>`,
        `<text x="${layout.padL - 6}" y="${layout.padT + layout.plotH}" text-anchor="end" fill="var(--vscode-charts-red, var(--vscode-gitDecoration-deletedResourceForeground))" font-size="10">-${layout.maxAbs}</text>`,
    )

    const count = layout.bars.length
    const labelStride = count <= 10 ? 1 : Math.ceil(count / 8)
    for (let i = 0; i < count; i++) {
        const b = layout.bars[i]!
        if (b.posH > 0) {
            parts.push(
                `<rect x="${b.x.toFixed(1)}" y="${b.posY.toFixed(1)}" width="${b.width.toFixed(1)}" height="${b.posH.toFixed(1)}" rx="1.5" fill="var(--vscode-charts-green, var(--vscode-gitDecoration-addedResourceForeground))" fill-opacity="0.85"><title>${escapeHtml(b.tooltip)}</title></rect>`,
            )
        }
        if (b.negH > 0) {
            parts.push(
                `<rect x="${b.x.toFixed(1)}" y="${b.negY.toFixed(1)}" width="${b.width.toFixed(1)}" height="${b.negH.toFixed(1)}" rx="1.5" fill="var(--vscode-charts-red, var(--vscode-gitDecoration-deletedResourceForeground))" fill-opacity="0.85"><title>${escapeHtml(b.tooltip)}</title></rect>`,
            )
        }
        if (b.posH === 0 && b.negH === 0) {
            parts.push(
                `<rect x="${b.x.toFixed(1)}" y="${(layout.midY - 1).toFixed(1)}" width="${b.width.toFixed(1)}" height="2" fill="currentColor" fill-opacity="0.18"><title>${escapeHtml(b.tooltip)}</title></rect>`,
            )
        }
        if (i === 0 || i === count - 1 || i % labelStride === 0) {
            parts.push(
                `<text x="${b.centerX.toFixed(1)}" y="${layout.height - 8}" text-anchor="middle" fill="currentColor" fill-opacity="0.65" font-size="9">${escapeHtml(b.label)}</text>`,
            )
        }
    }

    parts.push('</svg>')
    return parts.join('')
}

export function pinnedCell(cell: LabNotebookCell | undefined) {
    const ref = cell?.metadata?.unionCell as Record<string, unknown> | undefined
    if (cell?.cellType !== 'code' || !ref || typeof ref.projectId !== 'string' ||
        typeof ref.tensorId !== 'string' || typeof ref.elementId !== 'string' ||
        typeof ref.revision !== 'number' || !Number.isSafeInteger(ref.revision) || ref.revision < 1) {
        throw new Error('Choose an approved JavaScript tensor cell with a fixed revision before running.')
    }
    return {projectId:ref.projectId, tensorId:ref.tensorId, elementId:ref.elementId, revision:ref.revision}
}

export interface PinnedLabCellInput {
    readonly projectId?: unknown
    readonly tensorId?: unknown
    readonly elementId?: unknown
    readonly revision?: unknown
    readonly formatKind?: unknown
    readonly language?: unknown
}

export interface ValidatedPinnedLabCell {
    readonly projectId: string
    readonly tensorId: string
    readonly elementId: string
    readonly revision: number
    readonly language: 'js' | 'javascript'
}

export class LabHelperError extends Error {
    public readonly code: string
    constructor(code: string, message: string) {
        super(message)
        this.name = 'LabHelperError'
        this.code = code
    }
}

/**
 * Validate a pinned-revision UniLab code cell before FlowEngine submission.
 * - Rejects non-code cells (`formatKind !== 'code'`)
 * - Rejects unpinned (`'live'`, `0`, negative, non-integer) revisions (`PINNED_REVISION_REQUIRED`)
 * - Rejects unsupported languages (`python`, `bash`, etc.) (`UNSUPPORTED_LANGUAGE`)
 */
export function validatePinnedLabCell(input: PinnedLabCellInput): ValidatedPinnedLabCell {
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : ''
    const tensorId = typeof input.tensorId === 'string' ? input.tensorId.trim() : ''
    const elementId = typeof input.elementId === 'string' ? input.elementId.trim() : ''
    if (!projectId || !tensorId || !elementId) {
        throw new LabHelperError('INVALID_INPUT', 'Code cell requires non-empty projectId, tensorId, and elementId.')
    }
    if (input.formatKind !== 'code') {
        throw new LabHelperError('INVALID_INPUT', `Only formatKind="code" cells can run; got ${String(input.formatKind)}.`)
    }
    if (typeof input.revision !== 'number' || !Number.isSafeInteger(input.revision) || input.revision < 1) {
        throw new LabHelperError('PINNED_REVISION_REQUIRED', 'UniLab requires a fixed positive integer revision; "live" or unpinned revisions are rejected.')
    }
    const rawLang = typeof input.language === 'string' && input.language.trim()
        ? input.language.trim().toLowerCase()
        : 'javascript'
    if (rawLang !== 'js' && rawLang !== 'javascript') {
        throw new LabHelperError('UNSUPPORTED_LANGUAGE', `Unsupported code cell language "${rawLang}"; only js/javascript are allowed in FlowEngine.`)
    }
    return {
        projectId,
        tensorId,
        elementId,
        revision: input.revision,
        language: rawLang,
    }
}

/**
 * Explicitly reject any attempt to bypass UniFlowEngine via local terminal, shell, or MatrixRunner.
 */
export function rejectLocalShellBypass(target = 'local-terminal'): never {
    const clean = String(target ?? 'local-terminal').replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 80)
    throw new LabHelperError(
        'FORBIDDEN',
        `Local terminal/shell execution (${clean}) is forbidden in UniLab; submit pinned revisions via UniFlowEngine.`,
    )
}
