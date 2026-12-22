/**
 * Pure helper utilities for UniSearch (zero VSCode / Node runtime dependencies).
 */

export type SearchActor = 'user' | 'agent'
export type SearchActorFilter = 'all' | 'agent' | 'user'
export type SearchEventStatus = 'running' | 'ok' | 'error' | string

export interface SearchResultItem {
    title: string
    url: string
    snippet: string
    domain?: string
}

export interface SearchQueryResponse {
    eventId?: string
    query: string
    provider?: string
    engine?: string
    results: SearchResultItem[]
    latencyMs?: number
}

export interface SearchPageLink {
    text: string
    url: string
}

export interface SearchFetchResponse {
    eventId?: string
    url: string
    title: string
    markdown?: string
    text?: string
    excerpt?: string
    links?: SearchPageLink[]
    contentType?: string
    statusCode?: number
    latencyMs?: number
}

export interface SearchEventPayload {
    results?: SearchResultItem[]
    excerpt?: string
    text?: string
    markdown?: string
    links?: SearchPageLink[]
    title?: string
    url?: string
    query?: string
    provider?: string
    error?: string
    [key: string]: unknown
}

export interface SearchEventItem {
    id: string
    kind: string
    actor: SearchActor | string
    agentSlotId?: string
    agentName?: string
    query?: string
    url?: string
    title?: string
    status: SearchEventStatus
    latencyMs?: number
    resultCount?: number
    summary?: string
    snippet?: string
    error?: string
    payload?: SearchEventPayload
    createdAt: number | string
}

export interface SearchTabItem {
    id: string
    title: string
    url?: string
    query?: string
    active?: boolean
    createdAt?: number | string
    updatedAt?: number | string
}

export interface SidebarTabSummary {
    id: string
    title: string
    kind: 'empty' | 'search' | 'page'
    url?: string
    query?: string
    loading?: boolean
}

export interface TabListSnapshot {
    tabs: SidebarTabSummary[]
    activeTabId: string
}

export interface SearchBookmarkItem {
    id: string
    url: string
    title: string
    tags?: string[]
    createdAt?: number | string
}

export interface SearchHealthResult {
    ok: boolean
    engine?: string
    provider?: string
    eventCount?: number
    tabCount?: number
    bookmarkCount?: number
}

export interface SearchClipResponse {
    ok: boolean
    eventId?: string
    materialId?: string
    relPath?: string
}

export interface UswlLinkItem {
    id?: string
    url: string
    title?: string
    tags?: string[]
    addedAt?: number | string
}

export interface UswlCollection {
    id?: string
    name: string
    relPath?: string
    description?: string
    links: UswlLinkItem[]
    mtimeMs?: number
    updatedAt?: number | string
}

export interface SearchArtifactFile {
    name: string
    relPath: string
    mtimeMs?: number
    size?: number
}

export interface SearchArtifactsListResponse {
    links: UswlCollection[]
    snapshots: SearchArtifactFile[]
    extracts: SearchArtifactFile[]
}

export interface SearchSnapshotSaveResponse {
    ok?: boolean
    name?: string
    relPath?: string
    kind?: 'snapshot' | 'extract'
}

export type BrowserRenderMode = 'reader' | 'cdp'

export interface CdpViewport {
    width: number
    height: number
}

export interface CdpStatus {
    running: boolean
    available: boolean
    binaryPath?: string
    url?: string
    title?: string
    viewport: CdpViewport
    screencastActive: boolean
    hasFrame: boolean
    lastError?: string
}

export interface CdpFramePayload {
    data: string
    format: 'jpeg' | 'png' | string
    width: number
    height: number
    url?: string
    title?: string
    timestamp?: number
}

export interface CdpExtractResponse {
    url?: string
    title?: string
    text?: string
}

export type CdpInputType =
    | 'mousePressed'
    | 'mouseReleased'
    | 'mouseMoved'
    | 'mouseWheel'
    | 'keyDown'
    | 'keyUp'
    | 'char'
    | 'insertText'

export type CdpMouseButton = 'none' | 'left' | 'middle' | 'right'

export interface CdpInputPayload {
    type: CdpInputType
    x?: number
    y?: number
    button?: CdpMouseButton
    clickCount?: number
    deltaX?: number
    deltaY?: number
    key?: string
    code?: string
    text?: string
    modifiers?: number
}

export interface CanvasRectLike {
    left: number
    top: number
    width: number
    height: number
}

export interface MappedPoint {
    x: number
    y: number
}

export interface KeyModifiersLike {
    altKey?: boolean
    ctrlKey?: boolean
    metaKey?: boolean
    shiftKey?: boolean
}

export type OmniboxNormalized =
    | { mode: 'empty' }
    | { mode: 'url'; url: string }
    | { mode: 'search'; query: string }

export function escapeHtml(value: string): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/**
 * Determine whether raw omnibox text looks like a navigable HTTP(S) URL or hostname.
 */
export function isLikelyUrl(raw: string): boolean {
    const trimmed = String(raw ?? '').trim()
    if (!trimmed || /\s/.test(trimmed)) return false

    if (/^https?:\/\/[^\s/$.?#].\S*$/i.test(trimmed)) {
        return true
    }

    // localhost or IPv4 with optional port & path
    if (/^(localhost|127\.0\.0\.1|\d{1,3}(?:\.\d{1,3}){3})(:\d{1,5})?(\/\S*)?$/i.test(trimmed)) {
        return true
    }

    // Domain with alphabetic TLD (>= 2 chars), optional port & path; excludes version numbers like v1.2
    if (/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(:\d{1,5})?(\/\S*)?$/i.test(trimmed)) {
        return true
    }

    return false
}

/**
 * Classify omnibox input into a normalized URL, search query, or empty state.
 */
export function normalizeOmniboxInput(raw: string): OmniboxNormalized {
    const trimmed = String(raw ?? '').trim()
    if (!trimmed) return { mode: 'empty' }

    if (isLikelyUrl(trimmed)) {
        if (/^https?:\/\//i.test(trimmed)) {
            return { mode: 'url', url: trimmed }
        }
        if (/^(localhost|127\.0\.0\.1|\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?(?:\/|$)/i.test(trimmed)) {
            return { mode: 'url', url: `http://${trimmed}` }
        }
        return { mode: 'url', url: `https://${trimmed}` }
    }

    return { mode: 'search', query: trimmed }
}

/**
 * Extract displayable hostname from a URL.
 */
export function extractDomain(url: string): string {
    const trimmed = String(url ?? '').trim()
    if (!trimmed) return ''
    try {
        const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
        return parsed.hostname.replace(/^www\./i, '')
    } catch {
        return trimmed
    }
}

/**
 * Compact domain + path label for list rows (full URL should be placed in title tooltip).
 */
export function formatUrlDisplay(url: string, maxLen = 64): string {
    const trimmed = String(url ?? '').trim()
    if (!trimmed) return ''
    try {
        const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
        const host = parsed.hostname.replace(/^www\./i, '')
        const pathPart = parsed.pathname === '/' ? '' : parsed.pathname
        const combined = `${host}${pathPart}`
        if (combined.length <= maxLen) return combined
        return `${combined.slice(0, Math.max(12, maxLen - 1))}…`
    } catch {
        if (trimmed.length <= maxLen) return trimmed
        return `${trimmed.slice(0, Math.max(12, maxLen - 1))}…`
    }
}

function isSafeHttpUrl(url: string): boolean {
    const trimmed = url.trim()
    return /^https?:\/\/[^\s"'<>]+$/i.test(trimmed)
}

function renderInlineMarkdown(rawLine: string): string {
    // Extract inline code spans first so inner markdown characters are untouched.
    const codeTokens: string[] = []
    let work = rawLine.replace(/`([^`]+)`/g, (_m, code: string) => {
        const idx = codeTokens.length
        codeTokens.push(`<code>${escapeHtml(code)}</code>`)
        return `\u0000CODE${idx}\u0000`
    })

    // Extract markdown links [label](href)
    const linkTokens: string[] = []
    work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, href: string) => {
        const idx = linkTokens.length
        const safeLabel = escapeHtml(label)
        if (isSafeHttpUrl(href)) {
            const safeHref = escapeHtml(href.trim())
            linkTokens.push(
                `<a class="reader-link" href="${safeHref}" data-nav-url="${safeHref}" title="${safeHref}">${safeLabel}</a>`,
            )
        } else {
            linkTokens.push(safeLabel)
        }
        return `\u0000LINK${idx}\u0000`
    })

    // Escape remaining text completely
    work = escapeHtml(work)

    // Bold and italic
    work = work.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    work = work.replace(/\*([^*]+)\*/g, '<em>$1</em>')

    // Restore links and inline code
    work = work.replace(/\u0000LINK(\d+)\u0000/g, (_m, idx: string) => linkTokens[Number(idx)] ?? '')
    work = work.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx: string) => codeTokens[Number(idx)] ?? '')

    return work
}

/**
 * Render markdown (or fallback plain text) to strictly escaped, XSS-safe HTML
 * with `data-nav-url` attributes on outbound HTTP(S) links for in-panel navigation.
 */
export function renderSafeMarkdownToHtml(markdown: string | undefined, fallbackText?: string): string {
    const source = (markdown && markdown.trim()) ? markdown : (fallbackText ?? '')
    const normalized = source.replace(/\r\n?/g, '\n').trim()
    if (!normalized) {
        return '<p class="reader-empty">暂无可阅读正文内容</p>'
    }

    const lines = normalized.split('\n')
    const out: string[] = []
    let inCodeBlock = false
    let codeLines: string[] = []
    let listTag: 'ul' | 'ol' | null = null
    let paragraphLines: string[] = []

    const flushParagraph = () => {
        if (paragraphLines.length === 0) return
        out.push(`<p>${paragraphLines.map((l) => renderInlineMarkdown(l)).join('<br/>')}</p>`)
        paragraphLines = []
    }

    const closeList = () => {
        if (!listTag) return
        out.push(`</${listTag}>`)
        listTag = null
    }

    for (const line of lines) {
        if (/^```/.test(line.trim())) {
            flushParagraph()
            closeList()
            if (!inCodeBlock) {
                inCodeBlock = true
                codeLines = []
            } else {
                out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
                inCodeBlock = false
                codeLines = []
            }
            continue
        }

        if (inCodeBlock) {
            codeLines.push(line)
            continue
        }

        const trimmed = line.trim()
        if (!trimmed) {
            flushParagraph()
            closeList()
            continue
        }

        if (/^(?:---|\*\*\*|___)$/.test(trimmed)) {
            flushParagraph()
            closeList()
            out.push('<hr/>')
            continue
        }

        const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed)
        if (headingMatch) {
            flushParagraph()
            closeList()
            const level = Math.min(4, headingMatch[1].length)
            out.push(`<h${level}>${renderInlineMarkdown(headingMatch[2])}</h${level}>`)
            continue
        }

        const quoteMatch = /^>\s?(.*)$/.exec(trimmed)
        if (quoteMatch) {
            flushParagraph()
            closeList()
            out.push(`<blockquote>${renderInlineMarkdown(quoteMatch[1])}</blockquote>`)
            continue
        }

        const ulMatch = /^[-*+]\s+(.+)$/.exec(trimmed)
        if (ulMatch) {
            flushParagraph()
            if (listTag !== 'ul') {
                closeList()
                listTag = 'ul'
                out.push('<ul>')
            }
            out.push(`<li>${renderInlineMarkdown(ulMatch[1])}</li>`)
            continue
        }

        const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed)
        if (olMatch) {
            flushParagraph()
            if (listTag !== 'ol') {
                closeList()
                listTag = 'ol'
                out.push('<ol>')
            }
            out.push(`<li>${renderInlineMarkdown(olMatch[1])}</li>`)
            continue
        }

        closeList()
        paragraphLines.push(trimmed)
    }

    if (inCodeBlock) {
        out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
    }
    flushParagraph()
    closeList()

    return out.join('\n')
}

function toTimestampMs(ts: number | string | undefined): number | null {
    if (ts === undefined || ts === null || ts === '') return null
    if (typeof ts === 'number') {
        if (!Number.isFinite(ts)) return null
        return ts < 1e12 ? ts * 1000 : ts
    }
    const asNum = Number(ts)
    if (Number.isFinite(asNum) && ts.trim() !== '') {
        return asNum < 1e12 ? asNum * 1000 : asNum
    }
    const parsed = Date.parse(ts)
    return Number.isNaN(parsed) ? null : parsed
}

/**
 * Format timestamp as concise Chinese relative time (e.g. "刚刚", "3 分钟前").
 */
export function formatRelativeTime(ts: number | string | undefined, nowMs = Date.now()): string {
    const ms = toTimestampMs(ts)
    if (ms === null) return ''
    const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000))
    if (diffSec < 60) return '刚刚'
    const diffMin = Math.floor(diffSec / 60)
    if (diffMin < 60) return `${diffMin} 分钟前`
    const diffHour = Math.floor(diffMin / 60)
    if (diffHour < 24) return `${diffHour} 小时前`
    const diffDay = Math.floor(diffHour / 24)
    if (diffDay === 1) return '昨天'
    if (diffDay < 30) return `${diffDay} 天前`
    const d = new Date(ms)
    const yyyy = d.getFullYear()
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    return `${yyyy}-${mm}-${dd}`
}

/**
 * Human-readable Chinese label for event kind.
 */
export function formatEventKindLabel(kind: string | undefined): string {
    const k = String(kind ?? '').toLowerCase()
    if (k === 'query' || k === 'search') return '搜索'
    if (k === 'fetch' || k === 'read' || k === 'browse') return '抓取'
    if (k === 'clip') return '剪藏'
    return k ? k : '事件'
}

/**
 * Human-readable label for event actor.
 */
export function formatActorLabel(actor: string | undefined): string {
    return String(actor ?? '').toLowerCase() === 'agent' ? 'Agent' : '用户'
}

/**
 * Primary display text for a retrieval event row (query, title, or compact domain/path).
 */
export function formatEventHeadline(ev: SearchEventItem): string {
    if (ev.query && ev.query.trim()) return ev.query.trim()
    if (ev.title && ev.title.trim()) return ev.title.trim()
    if (ev.url && ev.url.trim()) return formatUrlDisplay(ev.url, 56)
    return '未命名检索'
}

/**
 * Compact latency string (e.g. "240ms" or "1.4s").
 */
export function formatLatency(latencyMs: number | undefined): string {
    if (typeof latencyMs !== 'number' || !Number.isFinite(latencyMs) || latencyMs < 0) return ''
    if (latencyMs < 1000) return `${Math.round(latencyMs)}ms`
    return `${(latencyMs / 1000).toFixed(1)}s`
}

export interface FilterSearchEventsOptions {
    actor?: SearchActorFilter
    query?: string
    status?: string
}

/**
 * Filter search/fetch events by actor ('all' | 'agent' | 'user'), status, and text query.
 */
export function filterSearchEvents(
    events: SearchEventItem[],
    opts: FilterSearchEventsOptions = {},
): SearchEventItem[] {
    const actor = opts.actor ?? 'all'
    const q = (opts.query ?? '').trim().toLowerCase()
    const status = (opts.status ?? '').trim().toLowerCase()

    return events.filter((ev) => {
        if (actor !== 'all' && ev.actor !== actor) {
            return false
        }
        if (status && status !== 'all' && String(ev.status || '').toLowerCase() !== status) {
            return false
        }
        if (q) {
            const hay = [
                ev.query ?? '',
                ev.url ?? '',
                ev.title ?? '',
                ev.agentName ?? '',
                ev.agentSlotId ?? '',
                ev.summary ?? '',
                ev.snippet ?? '',
            ]
                .join(' ')
                .toLowerCase()
            if (!hay.includes(q)) return false
        }
        return true
    })
}

/**
 * Resolve a readable tab title with graceful domain/query/blank fallback.
 */
export function formatTabDisplayTitle(tab: {
    title?: string
    url?: string
    query?: string
}): string {
    const title = String(tab.title ?? '').trim()
    if (title) return title
    const url = String(tab.url ?? '').trim()
    if (url) {
        const domain = extractDomain(url)
        if (domain) return domain
        return formatUrlDisplay(url, 42)
    }
    const query = String(tab.query ?? '').trim()
    if (query) return query
    return '新标签页'
}

/**
 * Compact secondary line for a sidebar tab row (omitted when redundant with title).
 */
export function formatTabSubtitle(tab: {
    title?: string
    url?: string
    query?: string
    loading?: boolean
}): string {
    if (tab.loading) return '加载中…'
    const displayTitle = formatTabDisplayTitle(tab)
    const url = String(tab.url ?? '').trim()
    if (url) {
        const compact = formatUrlDisplay(url, 42)
        return compact && compact !== displayTitle ? compact : ''
    }
    const query = String(tab.query ?? '').trim()
    if (query && query !== displayTitle) return query
    return ''
}

/**
 * Merge remote tab records into local live tab state without clobbering active local tabs.
 */
export function mergeRemoteTabsIntoLocal<
    T extends {
        id: string
        title: string
        url?: string
        query?: string
    },
>(
    localTabs: T[],
    remoteTabs: SearchTabItem[],
    createFromRemote: (rt: SearchTabItem) => T,
): T[] {
    if (localTabs.length > 0) return localTabs
    if (!Array.isArray(remoteTabs) || remoteTabs.length === 0) return []
    return remoteTabs.map((rt) => createFromRemote(rt))
}

/**
 * Determine the next active tab ID after tab list updates or closing a tab.
 */
export function resolveNextActiveTabId(
    tabs: Array<{ id: string }>,
    currentActiveId: string,
    closedIndex?: number,
): string {
    if (!Array.isArray(tabs) || tabs.length === 0) return ''
    if (currentActiveId && tabs.some((t) => t.id === currentActiveId)) {
        return currentActiveId
    }
    if (typeof closedIndex === 'number' && Number.isFinite(closedIndex)) {
        const nextIdx = Math.min(Math.max(0, Math.floor(closedIndex)), tabs.length - 1)
        return tabs[nextIdx]!.id
    }
    return tabs[0]!.id
}

/**
 * Default landing URL when starting the embedded CDP browser on a blank tab.
 */
export const DEFAULT_CDP_HOME_URL = 'https://duckduckgo.com'

/**
 * Resolve raw omnibox input into a navigable URL for the embedded CDP browser:
 * - URLs / hostnames -> normalized http(s) URL
 * - Search queries -> DuckDuckGo search URL
 * - Empty input -> ''
 */
export function resolveOmniboxToCdpUrl(raw: string): string {
    const normalized = normalizeOmniboxInput(raw)
    if (normalized.mode === 'empty') return ''
    if (normalized.mode === 'url') return normalized.url
    return `${DEFAULT_CDP_HOME_URL}/?q=${encodeURIComponent(normalized.query)}`
}

/**
 * Map a pointer event's client coordinates relative to the rendered CDP canvas bounding rect
 * into integer CDP viewport coordinates, clamped within [0, viewport.width] x [0, viewport.height].
 */
export function mapClientToViewportCoords(
    clientX: number,
    clientY: number,
    rect: CanvasRectLike | null | undefined,
    viewport: CdpViewport | null | undefined,
): MappedPoint {
    if (
        !rect ||
        !viewport ||
        !Number.isFinite(clientX) ||
        !Number.isFinite(clientY) ||
        !Number.isFinite(rect.left) ||
        !Number.isFinite(rect.top) ||
        !Number.isFinite(rect.width) ||
        !Number.isFinite(rect.height) ||
        !Number.isFinite(viewport.width) ||
        !Number.isFinite(viewport.height) ||
        rect.width <= 0 ||
        rect.height <= 0 ||
        viewport.width <= 0 ||
        viewport.height <= 0
    ) {
        return { x: 0, y: 0 }
    }

    const normX = (clientX - rect.left) / rect.width
    const normY = (clientY - rect.top) / rect.height
    const clampedX = Math.max(0, Math.min(viewport.width, normX * viewport.width))
    const clampedY = Math.max(0, Math.min(viewport.height, normY * viewport.height))
    return {
        x: Math.round(clampedX),
        y: Math.round(clampedY),
    }
}

export const mapCanvasPointerToViewport = mapClientToViewportCoords

/**
 * Compute Chrome DevTools Protocol (CDP) input modifier bitmask:
 * Alt = 1, Ctrl = 2, Meta = 4, Shift = 8.
 */
export function computeCdpModifiers(ev: KeyModifiersLike | null | undefined): number {
    if (!ev) return 0
    let mask = 0
    if (ev.altKey) mask |= 1
    if (ev.ctrlKey) mask |= 2
    if (ev.metaKey) mask |= 4
    if (ev.shiftKey) mask |= 8
    return mask
}

/**
 * Map DOM MouseEvent.button (0/1/2) to CDP mouse button string.
 */
export function mapDomMouseButtonToCdp(button: number): CdpMouseButton {
    if (button === 0) return 'left'
    if (button === 1) return 'middle'
    if (button === 2) return 'right'
    return 'none'
}

/**
 * Clamp requested CDP viewport dimensions to safe integer bounds.
 */
export function clampCdpViewportSize(width: number, height: number): CdpViewport {
    const w = Number.isFinite(width) ? Math.round(width) : 1280
    const h = Number.isFinite(height) ? Math.round(height) : 800
    return {
        width: Math.max(320, Math.min(2560, w)),
        height: Math.max(240, Math.min(1600, h)),
    }
}

/**
 * Extract basename from a local binary path for compact UI display (full path belongs in tooltip).
 */
export function extractBinaryBasename(binaryPath: string | undefined): string {
    const raw = String(binaryPath ?? '').trim()
    if (!raw) return ''
    const parts = raw.split(/[\\/]+/).filter(Boolean)
    return parts.length > 0 ? parts[parts.length - 1]! : raw
}

/**
 * Clamp requested CDP deviceScaleFactor to [1, 2] for crisp Retina rendering without excess bandwidth.
 */
export function clampDeviceScaleFactor(dpr: number | undefined): number {
    if (typeof dpr !== 'number' || !Number.isFinite(dpr) || dpr <= 0) return 1
    return Math.max(1, Math.min(2, Math.round(dpr * 100) / 100))
}

/**
 * Normalize raw `search.artifacts.list` response into safe typed arrays.
 */
export function normalizeArtifactsResponse(raw: unknown): SearchArtifactsListResponse {
    if (!raw || typeof raw !== 'object') {
        return { links: [], snapshots: [], extracts: [] }
    }
    const obj = raw as Record<string, unknown>
    const rawLinks = Array.isArray(obj.links) ? obj.links : []
    const rawSnapshots = Array.isArray(obj.snapshots) ? obj.snapshots : []
    const rawExtracts = Array.isArray(obj.extracts) ? obj.extracts : []

    const links: UswlCollection[] = rawLinks
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => {
            const name =
                (typeof item.name === 'string' && item.name.trim()) ||
                extractBinaryBasename(typeof item.relPath === 'string' ? item.relPath : '').replace(/\.uswl$/i, '') ||
                '未命名集合'
            const rawItems = Array.isArray(item.links) ? item.links : []
            const cleanLinks: UswlLinkItem[] = rawItems
                .filter((lk): lk is Record<string, unknown> => Boolean(lk && typeof lk === 'object' && typeof lk.url === 'string' && lk.url.trim()))
                .map((lk) => ({
                    id: typeof lk.id === 'string' ? lk.id : undefined,
                    url: String(lk.url).trim(),
                    title: typeof lk.title === 'string' && lk.title.trim() ? lk.title.trim() : undefined,
                    tags: Array.isArray(lk.tags) ? lk.tags.map(String) : undefined,
                    addedAt: typeof lk.addedAt === 'number' || typeof lk.addedAt === 'string' ? lk.addedAt : undefined,
                }))
            return {
                id: typeof item.id === 'string' ? item.id : undefined,
                name,
                relPath: typeof item.relPath === 'string' ? item.relPath : undefined,
                description: typeof item.description === 'string' ? item.description : undefined,
                links: cleanLinks,
                mtimeMs: typeof item.mtimeMs === 'number' ? item.mtimeMs : undefined,
                updatedAt: typeof item.updatedAt === 'number' || typeof item.updatedAt === 'string' ? item.updatedAt : undefined,
            }
        })

    const mapFiles = (arr: unknown[]): SearchArtifactFile[] =>
        arr
            .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
            .map((item) => {
                const relPath = typeof item.relPath === 'string' ? item.relPath.trim() : ''
                const name =
                    (typeof item.name === 'string' && item.name.trim()) ||
                    extractBinaryBasename(relPath) ||
                    '未命名文件'
                return {
                    name,
                    relPath,
                    mtimeMs: typeof item.mtimeMs === 'number' ? item.mtimeMs : undefined,
                    size: typeof item.size === 'number' ? item.size : undefined,
                }
            })
            .filter((f) => Boolean(f.name))

    return {
        links,
        snapshots: mapFiles(rawSnapshots),
        extracts: mapFiles(rawExtracts),
    }
}

/**
 * Compute crisp Retina backing-buffer dimensions from CSS stage size and DPR.
 */
export function computeRetinaCanvasSize(
    cssWidth: number,
    cssHeight: number,
    dpr: number,
): { width: number; height: number; dpr: number } {
    const safeDpr = clampDeviceScaleFactor(dpr)
    const w = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : 1280
    const h = Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : 800
    return {
        width: Math.max(1, Math.round(w * safeDpr)),
        height: Math.max(1, Math.round(h * safeDpr)),
        dpr: safeDpr,
    }
}

// ---------- Controlled Search & Offline Index Helpers (#88) ----------

export const FORBIDDEN_NETWORK_BYPASS_KEYS = [
    'bypassFlowEngine',
    'directFetch',
    'rawFetch',
    'fetchFn',
    'externalUrl',
    'unproxied',
    'directNetwork',
] as const

export class ControlledSearchError extends Error {
    public readonly code: string
    public readonly details?: Record<string, unknown>

    constructor(code: string, message: string, details?: Record<string, unknown>) {
        super(message)
        this.name = 'ControlledSearchError'
        this.code = code
        this.details = details
    }
}

export interface OfflineSearchIndexItem {
    readonly id: string
    readonly origin: 'offline-index' | 'flowengine-web'
    readonly docId: string
    readonly title: string
    readonly authors: readonly string[]
    readonly page: number
    readonly anchor: string
    readonly snippet: string
    readonly sourcePath?: string
    readonly sourceUrl?: string
    readonly digest: string
    readonly tags: readonly string[]
    readonly indexedAt: number
}

export interface OfflineSearchHit {
    readonly id: string
    readonly origin: 'offline-index' | 'flowengine-web'
    readonly docId: string
    readonly title: string
    readonly authors: readonly string[]
    readonly page: number
    readonly anchor: string
    readonly snippet: string
    readonly sourcePath?: string
    readonly sourceUrl?: string
    readonly digest: string
    readonly tags: readonly string[]
    readonly score: number
}

export function assertNoDirectNetworkBypass(options: Record<string, unknown> | null | undefined): void {
    if (!options || typeof options !== 'object') return
    for (const key of FORBIDDEN_NETWORK_BYPASS_KEYS) {
        if (key in options && options[key] !== undefined && options[key] !== false) {
            throw new ControlledSearchError(
                'DIRECT_NETWORK_BYPASS_FORBIDDEN',
                `安全边界禁止未经 FlowEngine 的直连网络请求参数 (${key})`,
                { forbiddenKey: key },
            )
        }
    }
}

export function validateSafeSearchUrl(rawUrl: string): string {
    let parsed: URL
    try {
        parsed = new URL(String(rawUrl ?? '').trim())
    } catch {
        throw new ControlledSearchError('INVALID_INPUT', '无效的检索结果 URL')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new ControlledSearchError('INVALID_INPUT', `不支持的检索协议: ${parsed.protocol}`)
    }
    if (parsed.username || parsed.password) {
        throw new ControlledSearchError('INVALID_INPUT', '检索结果 URL 禁止包含内嵌凭据')
    }
    return parsed.toString()
}

export function queryOfflineIndex(
    items: readonly OfflineSearchIndexItem[],
    rawQuery: string,
    options: { readonly limit?: number; readonly origin?: 'offline-index' | 'flowengine-web' } = {},
): readonly OfflineSearchHit[] {
    if (typeof rawQuery !== 'string') {
        throw new ControlledSearchError('INVALID_INPUT', '检索词必须为字符串')
    }
    const query = rawQuery.trim()
    if (query.length > 256) {
        throw new ControlledSearchError('INVALID_INPUT', '检索词长度不能超过 256 个字符')
    }
    const limit = options.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new ControlledSearchError('INVALID_INPUT', 'limit 必须为 1..100 之间的整数')
    }
    const needle = query.toLowerCase()
    const matches: OfflineSearchHit[] = []
    for (const item of items) {
        if (options.origin && item.origin !== options.origin) continue
        const titleHit = item.title.toLowerCase().includes(needle)
        const snippetHit = item.snippet.toLowerCase().includes(needle)
        const tagHit = item.tags.some((t) => t.toLowerCase().includes(needle))
        const authorHit = item.authors.some((a) => a.toLowerCase().includes(needle))
        const pathHit = (item.sourcePath ?? '').toLowerCase().includes(needle)
        if (!needle || titleHit || snippetHit || tagHit || authorHit || pathHit) {
            const score =
                (titleHit ? 3 : 0) +
                (snippetHit ? 2 : 0) +
                (tagHit ? 1 : 0) +
                (authorHit ? 1 : 0) +
                (pathHit ? 1 : 0)
            matches.push({
                id: item.id,
                origin: item.origin,
                docId: item.docId,
                title: item.title,
                authors: item.authors,
                page: item.page,
                anchor: item.anchor,
                snippet: item.snippet,
                ...(item.sourcePath ? { sourcePath: item.sourcePath } : {}),
                ...(item.sourceUrl ? { sourceUrl: item.sourceUrl } : {}),
                digest: item.digest,
                tags: item.tags,
                score,
            })
        }
    }
    matches.sort((a, b) => b.score - a.score || a.page - b.page || a.id.localeCompare(b.id))
    return Object.freeze(matches.slice(0, limit))
}
