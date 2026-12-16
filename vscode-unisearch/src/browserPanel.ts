import * as crypto from 'crypto'
import * as vscode from 'vscode'
import { buildBrowserHtml } from './browserHtml'
import {
    gatewayClient,
    gatewayErrorMessage,
    searchArtifactsList,
    searchBookmarksAdd,
    searchBookmarksList,
    searchBookmarksRemove,
    searchCdpBack,
    searchCdpExtract,
    searchCdpForward,
    searchCdpInput,
    searchCdpNavigate,
    searchCdpReload,
    searchCdpResize,
    searchCdpScreenshot,
    searchCdpStart,
    searchCdpStatus,
    searchCdpStop,
    searchClip,
    searchEventsList,
    searchFetch,
    searchQuery,
    searchSnapshotSave,
    searchTabsClose,
    searchTabsList,
    searchTabsOpen,
    searchUswlAddLink,
    searchUswlUpsert,
} from './gateway'
import {
    clampCdpViewportSize,
    clampDeviceScaleFactor,
    DEFAULT_CDP_HOME_URL,
    extractBinaryBasename,
    extractDomain,
    formatTabDisplayTitle,
    mergeRemoteTabsIntoLocal,
    normalizeOmniboxInput,
    renderSafeMarkdownToHtml,
    resolveNextActiveTabId,
    resolveOmniboxToCdpUrl,
    type BrowserRenderMode,
    type CdpFramePayload,
    type CdpInputPayload,
    type CdpStatus,
    type SearchActorFilter,
    type SearchBookmarkItem,
    type SearchEventItem,
    type SearchPageLink,
    type SearchResultItem,
    type SearchTabItem,
    type TabListSnapshot,
    type UswlCollection,
} from './searchHelpers'

export type PanelView = 'browser' | 'observer'

export interface OpenPanelOptions {
    view?: PanelView
    input?: string
    url?: string
    query?: string
    title?: string
    inspectEventId?: string
}

interface HistoryEntry {
    kind: 'search' | 'page'
    query?: string
    url?: string
    title?: string
}

interface LocalTabState {
    id: string
    remoteId?: string
    title: string
    kind: 'empty' | 'search' | 'page'
    query?: string
    url?: string
    results?: SearchResultItem[]
    safeHtml?: string
    plainText?: string
    links?: SearchPageLink[]
    latencyMs?: number
    loading?: boolean
    loadingText?: string
    error?: string
    history: HistoryEntry[]
    historyIndex: number
}

const OBSERVER_POLL_MS = 3000
const CDP_FALLBACK_POLL_MS = 1500
const CDP_WS_FRESH_WINDOW_MS = 2500

export type TabsChangeListener = (snapshot: TabListSnapshot, mode: BrowserRenderMode) => void

let currentPanel: vscode.WebviewPanel | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
let cdpPollTimer: ReturnType<typeof setInterval> | null = null
let lastCdpWsFrameAt = 0
let cdpPollInFlight = false
let mutationListener: (() => void) | null = null
let tabsChangeListener: TabsChangeListener | null = null

let activeView: PanelView = 'browser'
let browserMode: BrowserRenderMode = 'reader'
let connected = true
let serverUrl = ''
let tabs: LocalTabState[] = []
let activeTabId = ''
let bookmarks: SearchBookmarkItem[] = []
let uswlCollections: UswlCollection[] = []
let observerActor: SearchActorFilter = 'agent'
let events: SearchEventItem[] = []
let selectedEventId = ''
let cdpStarting = false
let lastCdpDpr = 1
let cdpStatus: CdpStatus = {
    running: false,
    available: true,
    viewport: { width: 1280, height: 800 },
    screencastActive: false,
    hasFrame: false,
}

export function getBrowserMode(): BrowserRenderMode {
    return browserMode
}

export function setBrowserMutationListener(listener: (() => void) | null): void {
    mutationListener = listener
}

export function setBrowserTabsChangeListener(listener: TabsChangeListener | null): void {
    tabsChangeListener = listener
}

function createEmptyTab(title = '新标签页', remoteId?: string): LocalTabState {
    return {
        id: remoteId || `tab-${crypto.randomBytes(4).toString('hex')}`,
        remoteId,
        title,
        kind: 'empty',
        history: [],
        historyIndex: -1,
    }
}

function createTabFromRemote(rt: SearchTabItem): LocalTabState {
    return {
        id: rt.id,
        remoteId: rt.id,
        title: formatTabDisplayTitle(rt),
        kind: 'empty',
        url: rt.url,
        query: rt.query,
        history: [],
        historyIndex: -1,
    }
}

export function getBrowserTabsSnapshot(): TabListSnapshot {
    return {
        tabs: tabs.map((t) => ({
            id: t.id,
            title: formatTabDisplayTitle(t),
            kind: t.kind,
            url: t.url,
            query: t.query,
            loading: Boolean(t.loading),
        })),
        activeTabId,
    }
}

export function hydrateBrowserTabsFromRemote(remoteTabs: SearchTabItem[]): TabListSnapshot {
    if (tabs.length === 0 && Array.isArray(remoteTabs) && remoteTabs.length > 0) {
        tabs = mergeRemoteTabsIntoLocal(tabs, remoteTabs, createTabFromRemote)
        activeTabId = resolveNextActiveTabId(tabs, activeTabId)
    }
    return getBrowserTabsSnapshot()
}

function notifyTabsChanged(): void {
    tabsChangeListener?.(getBrowserTabsSnapshot(), browserMode)
}

function ensureActiveTab(): LocalTabState {
    if (tabs.length === 0) {
        const t = createEmptyTab()
        tabs.push(t)
        activeTabId = t.id
        return t
    }
    const found = tabs.find((t) => t.id === activeTabId)
    if (found) return found
    activeTabId = tabs[0]!.id
    return tabs[0]!
}

function serializeTabs() {
    return tabs.map((t) => ({
        id: t.id,
        title: t.title,
        kind: t.kind,
        query: t.query,
        url: t.url,
        results: t.results,
        safeHtml: t.safeHtml,
        links: t.links,
        latencyMs: t.latencyMs,
        loading: Boolean(t.loading),
        loadingText: t.loadingText,
        error: t.error,
        canBack: t.historyIndex > 0,
        canForward: t.historyIndex >= 0 && t.historyIndex < t.history.length - 1,
    }))
}

function serializeCdpStatus() {
    return {
        ...cdpStatus,
        binaryName: extractBinaryBasename(cdpStatus.binaryPath),
    }
}

function pushState(): void {
    notifyTabsChanged()
    if (!currentPanel) return
    void currentPanel.webview.postMessage({
        type: 'state',
        activeView,
        browserMode,
        connected,
        serverUrl,
        tabs: serializeTabs(),
        activeTabId,
        bookmarks,
        uswlCollections,
        observerActor,
        events,
        selectedEventId,
        cdpStarting,
        cdpStatus: serializeCdpStatus(),
    })
}

function pushNotice(text: string, isError = false): void {
    if (!currentPanel) return
    void currentPanel.webview.postMessage({
        type: 'notice',
        text,
        isError,
    })
}

function normalizeCdpStatus(raw: Partial<CdpStatus> | null | undefined): CdpStatus {
    if (!raw || typeof raw !== 'object') return cdpStatus
    const rawVp = raw.viewport
    const viewport =
        rawVp &&
        typeof rawVp.width === 'number' &&
        typeof rawVp.height === 'number' &&
        rawVp.width > 0 &&
        rawVp.height > 0
            ? { width: Math.round(rawVp.width), height: Math.round(rawVp.height) }
            : cdpStatus.viewport
    return {
        running: typeof raw.running === 'boolean' ? raw.running : cdpStatus.running,
        available: typeof raw.available === 'boolean' ? raw.available : cdpStatus.available,
        binaryPath: typeof raw.binaryPath === 'string' ? raw.binaryPath : cdpStatus.binaryPath,
        url: typeof raw.url === 'string' ? raw.url : cdpStatus.url,
        title: typeof raw.title === 'string' ? raw.title : cdpStatus.title,
        viewport,
        screencastActive:
            typeof raw.screencastActive === 'boolean' ? raw.screencastActive : cdpStatus.screencastActive,
        hasFrame: typeof raw.hasFrame === 'boolean' ? raw.hasFrame : cdpStatus.hasFrame,
        lastError: typeof raw.lastError === 'string' ? raw.lastError : raw.running ? undefined : cdpStatus.lastError,
    }
}

function syncActiveTabFromCdp(url?: string, title?: string): boolean {
    const cleanUrl = typeof url === 'string' ? url.trim() : ''
    if (!cleanUrl || /^about:/i.test(cleanUrl)) return false
    const tab = ensureActiveTab()
    const cleanTitle = (typeof title === 'string' ? title.trim() : '') || extractDomain(cleanUrl) || cleanUrl
    const changed = tab.url !== cleanUrl || tab.title !== cleanTitle || tab.kind !== 'page'
    tab.kind = 'page'
    tab.url = cleanUrl
    tab.query = undefined
    tab.title = cleanTitle
    tab.loading = false
    tab.error = undefined
    return changed
}

function postCdpFrameToWebview(frame: CdpFramePayload): void {
    if (!currentPanel) return
    void currentPanel.webview.postMessage({
        type: 'cdpFrame',
        frame,
    })
}

export function handleCdpFrameBroadcast(raw: Record<string, unknown>): void {
    const src = (
        raw.payload && typeof raw.payload === 'object'
            ? raw.payload
            : raw.frame && typeof raw.frame === 'object'
              ? raw.frame
              : raw
    ) as Partial<CdpFramePayload>
    if (typeof src.data !== 'string' || !src.data) return

    lastCdpWsFrameAt = Date.now()
    const width =
        typeof src.width === 'number' && src.width > 0 ? Math.round(src.width) : cdpStatus.viewport.width
    const height =
        typeof src.height === 'number' && src.height > 0 ? Math.round(src.height) : cdpStatus.viewport.height
    const frame: CdpFramePayload = {
        data: src.data,
        format: typeof src.format === 'string' && src.format ? src.format : 'jpeg',
        width,
        height,
        url: typeof src.url === 'string' ? src.url : cdpStatus.url,
        title: typeof src.title === 'string' ? src.title : cdpStatus.title,
        timestamp: typeof src.timestamp === 'number' ? src.timestamp : Date.now(),
    }

    const prevRunning = cdpStatus.running
    const prevUrl = cdpStatus.url
    const prevTitle = cdpStatus.title
    cdpStatus = {
        ...cdpStatus,
        running: true,
        available: true,
        screencastActive: true,
        hasFrame: true,
        viewport: { width, height },
        url: frame.url,
        title: frame.title,
        lastError: undefined,
    }

    postCdpFrameToWebview(frame)

    const tabChanged = syncActiveTabFromCdp(frame.url, frame.title)
    if (tabChanged || !prevRunning || prevUrl !== frame.url || prevTitle !== frame.title) {
        pushState()
    }
}

export function handleCdpStateBroadcast(raw: Record<string, unknown>): void {
    const src = (
        raw.payload && typeof raw.payload === 'object'
            ? raw.payload
            : raw.status && typeof raw.status === 'object'
              ? raw.status
              : raw
    ) as Partial<CdpStatus>
    cdpStatus = normalizeCdpStatus(src)
    syncActiveTabFromCdp(cdpStatus.url, cdpStatus.title)
    syncCdpPollTimer()
    pushState()
}

function stopCdpPollTimer(): void {
    if (cdpPollTimer) {
        clearInterval(cdpPollTimer)
        cdpPollTimer = null
    }
}

async function requestCdpScreenshot(): Promise<void> {
    if (!currentPanel || !cdpStatus.running || cdpPollInFlight) return
    cdpPollInFlight = true
    try {
        const frame = await searchCdpScreenshot()
        if (frame && typeof frame.data === 'string' && frame.data.length > 0) {
            const width =
                typeof frame.width === 'number' && frame.width > 0
                    ? Math.round(frame.width)
                    : cdpStatus.viewport.width
            const height =
                typeof frame.height === 'number' && frame.height > 0
                    ? Math.round(frame.height)
                    : cdpStatus.viewport.height
            cdpStatus = {
                ...cdpStatus,
                hasFrame: true,
                viewport: { width, height },
                url: typeof frame.url === 'string' ? frame.url : cdpStatus.url,
                title: typeof frame.title === 'string' ? frame.title : cdpStatus.title,
            }
            postCdpFrameToWebview({
                ...frame,
                format: frame.format || 'jpeg',
                width,
                height,
            })
            if (syncActiveTabFromCdp(cdpStatus.url, cdpStatus.title)) {
                pushState()
            }
        }
    } catch {
        // Ignore transient screenshot poll errors
    } finally {
        cdpPollInFlight = false
    }
}

function syncCdpPollTimer(): void {
    stopCdpPollTimer()
    if (!currentPanel || !currentPanel.visible) return
    if (activeView !== 'browser' || browserMode !== 'cdp' || !cdpStatus.running) return
    cdpPollTimer = setInterval(() => {
        if (!currentPanel || !currentPanel.visible || activeView !== 'browser' || browserMode !== 'cdp' || !cdpStatus.running) {
            stopCdpPollTimer()
            return
        }
        if (Date.now() - lastCdpWsFrameAt < CDP_WS_FRESH_WINDOW_MS) {
            return
        }
        void requestCdpScreenshot()
    }, CDP_FALLBACK_POLL_MS)
}

function stopPollTimer(): void {
    if (pollTimer) {
        clearInterval(pollTimer)
        pollTimer = null
    }
}

function syncPollTimer(): void {
    stopPollTimer()
    if (!currentPanel || !currentPanel.visible) return
    pollTimer = setInterval(() => {
        if (!currentPanel || !currentPanel.visible) {
            stopPollTimer()
            return
        }
        void refreshObserverEvents()
    }, OBSERVER_POLL_MS)
}

async function refreshObserverEvents(): Promise<void> {
    const c = gatewayClient()
    try {
        const fetched = await searchEventsList({ actor: 'all', limit: 80 })
        connected = true
        serverUrl = c.currentServerUrl
        events = fetched
        if (selectedEventId && !events.some((e) => e.id === selectedEventId)) {
            selectedEventId = ''
        }
        pushState()
    } catch {
        connected = false
        serverUrl = c.currentServerUrl
        pushState()
    }
}

async function refreshRemoteData(onlyObserver = false): Promise<void> {
    const c = gatewayClient()
    try {
        await c.ping()
        connected = true
        serverUrl = c.currentServerUrl
        if (onlyObserver) {
            events = await searchEventsList({ actor: 'all', limit: 80 }).catch(() => events)
            pushState()
            return
        }
        const [evList, bmList, remoteTabs, remoteCdpStatus, artifacts] = await Promise.all([
            searchEventsList({ actor: 'all', limit: 80 }).catch(() => [] as SearchEventItem[]),
            searchBookmarksList().catch(() => [] as SearchBookmarkItem[]),
            tabs.length === 0 ? searchTabsList().catch(() => []) : Promise.resolve([]),
            searchCdpStatus().catch(() => null),
            searchArtifactsList().catch(() => ({ links: [], snapshots: [], extracts: [] })),
        ])
        events = evList
        bookmarks = bmList
        uswlCollections = artifacts.links
        if (remoteCdpStatus) {
            cdpStatus = normalizeCdpStatus(remoteCdpStatus)
        }
        if (tabs.length === 0 && remoteTabs.length > 0) {
            tabs = mergeRemoteTabsIntoLocal(tabs, remoteTabs, createTabFromRemote)
            activeTabId = resolveNextActiveTabId(tabs, activeTabId)
        } else {
            ensureActiveTab()
        }
        syncCdpPollTimer()
        pushState()
    } catch (err) {
        connected = false
        serverUrl = c.currentServerUrl
        ensureActiveTab()
        pushState()
        if (!onlyObserver) {
            pushNotice(gatewayErrorMessage(err), true)
        }
    }
}

async function executeSearchInTab(tab: LocalTabState, query: string, pushHistory = true): Promise<void> {
    const clean = query.trim()
    if (!clean) return
    tab.loading = true
    tab.loadingText = `正在搜索「${clean}」…`
    tab.error = undefined
    tab.query = clean
    tab.url = undefined
    tab.title = clean
    if (pushHistory) {
        tab.history = tab.history.slice(0, tab.historyIndex + 1)
        tab.history.push({ kind: 'search', query: clean, title: clean })
        tab.historyIndex = tab.history.length - 1
    }
    pushState()

    try {
        const res = await searchQuery({ q: clean, limit: 12, actor: 'user' })
        connected = true
        serverUrl = gatewayClient().currentServerUrl
        tab.loading = false
        tab.kind = 'search'
        tab.query = res.query || clean
        tab.url = undefined
        tab.title = res.query || clean
        tab.results = Array.isArray(res.results) ? res.results : []
        tab.latencyMs = res.latencyMs
        tab.error = undefined
        pushState()
        mutationListener?.()
        void refreshObserverEvents()
    } catch (err) {
        connected = false
        tab.loading = false
        tab.kind = 'search'
        tab.error = gatewayErrorMessage(err)
        pushState()
    }
}

async function executeFetchInTab(
    tab: LocalTabState,
    url: string,
    hintTitle?: string,
    pushHistory = true,
): Promise<void> {
    const clean = url.trim()
    if (!clean) return
    const displayTitle = (hintTitle && hintTitle.trim()) || extractDomain(clean) || clean
    tab.loading = true
    tab.loadingText = `正在读取 ${extractDomain(clean) || clean}…`
    tab.error = undefined
    tab.url = clean
    tab.query = undefined
    tab.title = displayTitle
    if (pushHistory) {
        tab.history = tab.history.slice(0, tab.historyIndex + 1)
        tab.history.push({ kind: 'page', url: clean, title: displayTitle })
        tab.historyIndex = tab.history.length - 1
    }
    pushState()

    try {
        const res = await searchFetch({ url: clean, actor: 'user' })
        connected = true
        serverUrl = gatewayClient().currentServerUrl
        tab.loading = false
        tab.kind = 'page'
        tab.url = res.url || clean
        tab.query = undefined
        tab.title = (res.title && res.title.trim()) || displayTitle
        tab.plainText = res.text || res.markdown || ''
        tab.safeHtml = renderSafeMarkdownToHtml(res.markdown, res.text)
        tab.links = Array.isArray(res.links) ? res.links : []
        tab.latencyMs = res.latencyMs
        tab.error = undefined
        if (tab.history[tab.historyIndex]) {
            tab.history[tab.historyIndex]!.title = tab.title
            tab.history[tab.historyIndex]!.url = tab.url
        }
        pushState()
        mutationListener?.()
        void refreshObserverEvents()
    } catch (err) {
        connected = false
        tab.loading = false
        tab.kind = 'page'
        tab.error = gatewayErrorMessage(err)
        pushState()
    }
}

async function ensureCdpStarted(
    width?: number,
    height?: number,
    explicitUrl?: string,
    deviceScaleFactor?: number,
): Promise<boolean> {
    const tab = ensureActiveTab()
    const targetSize =
        typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0
            ? clampCdpViewportSize(width, height)
            : cdpStatus.viewport
    if (typeof deviceScaleFactor === 'number' && Number.isFinite(deviceScaleFactor)) {
        lastCdpDpr = clampDeviceScaleFactor(deviceScaleFactor)
    }
    const initialUrl =
        (explicitUrl && explicitUrl.trim()) ||
        (tab.url && /^https?:\/\//i.test(tab.url) ? tab.url : undefined) ||
        (tab.query && tab.query.trim() ? resolveOmniboxToCdpUrl(tab.query) : undefined) ||
        DEFAULT_CDP_HOME_URL

    cdpStarting = true
    cdpStatus = { ...cdpStatus, lastError: undefined }
    pushState()

    try {
        const res = await searchCdpStart({
            width: targetSize.width,
            height: targetSize.height,
            url: initialUrl,
            deviceScaleFactor: lastCdpDpr,
        })
        cdpStarting = false
        connected = true
        serverUrl = gatewayClient().currentServerUrl
        cdpStatus = normalizeCdpStatus(res)
        if (cdpStatus.url) {
            syncActiveTabFromCdp(cdpStatus.url, cdpStatus.title)
        }
        syncCdpPollTimer()
        pushState()
        if (cdpStatus.running) {
            void requestCdpScreenshot()
        }
        return cdpStatus.running
    } catch (err) {
        cdpStarting = false
        const msg = gatewayErrorMessage(err)
        cdpStatus = {
            ...cdpStatus,
            running: false,
            available: false,
            screencastActive: false,
            lastError: msg,
        }
        stopCdpPollTimer()
        pushState()
        return false
    }
}

async function executeCdpNavigate(url: string, hintTitle?: string): Promise<void> {
    const clean = url.trim()
    if (!clean) return
    if (!cdpStatus.running) {
        const started = await ensureCdpStarted(undefined, undefined, clean)
        if (!started) return
        if (cdpStatus.url === clean) return
    }

    const tab = ensureActiveTab()
    const displayTitle = (hintTitle && hintTitle.trim()) || extractDomain(clean) || clean
    tab.kind = 'page'
    tab.url = clean
    tab.query = undefined
    tab.title = displayTitle
    tab.error = undefined
    pushState()

    try {
        const res = await searchCdpNavigate({ url: clean, actor: 'user' })
        connected = true
        serverUrl = gatewayClient().currentServerUrl
        const finalUrl = (res?.url && res.url.trim()) || clean
        const finalTitle = (res?.title && res.title.trim()) || displayTitle
        cdpStatus = {
            ...cdpStatus,
            running: true,
            url: finalUrl,
            title: finalTitle,
            lastError: undefined,
        }
        syncActiveTabFromCdp(finalUrl, finalTitle)
        pushState()
        void requestCdpScreenshot()
        mutationListener?.()
    } catch (err) {
        pushNotice(`实时浏览跳转失败：${gatewayErrorMessage(err)}`, true)
    }
}

async function handleCdpHistoryOrReload(action: 'back' | 'forward' | 'reload'): Promise<void> {
    if (!cdpStatus.running) return
    try {
        const res =
            action === 'back'
                ? await searchCdpBack()
                : action === 'forward'
                  ? await searchCdpForward()
                  : await searchCdpReload()
        const status = await searchCdpStatus().catch(() => null)
        if (status) {
            cdpStatus = normalizeCdpStatus(status)
        }
        const nextUrl = res?.url || cdpStatus.url
        const nextTitle = res?.title || cdpStatus.title
        if (nextUrl) {
            cdpStatus = { ...cdpStatus, url: nextUrl, title: nextTitle }
            syncActiveTabFromCdp(nextUrl, nextTitle)
        }
        pushState()
        void requestCdpScreenshot()
    } catch (err) {
        pushNotice(gatewayErrorMessage(err), true)
    }
}

async function handleNavigateInput(rawInput: string): Promise<void> {
    const tab = ensureActiveTab()
    const normalized = normalizeOmniboxInput(rawInput)
    if (normalized.mode === 'empty') return
    if (browserMode === 'cdp') {
        const targetUrl = resolveOmniboxToCdpUrl(rawInput)
        if (!targetUrl) return
        await executeCdpNavigate(targetUrl, normalized.mode === 'search' ? normalized.query : undefined)
        return
    }
    if (normalized.mode === 'url') {
        await executeFetchInTab(tab, normalized.url)
    } else {
        await executeSearchInTab(tab, normalized.query)
    }
}

async function handleHistoryStep(delta: -1 | 1): Promise<void> {
    if (browserMode === 'cdp') {
        await handleCdpHistoryOrReload(delta < 0 ? 'back' : 'forward')
        return
    }
    const tab = ensureActiveTab()
    const nextIdx = tab.historyIndex + delta
    if (nextIdx < 0 || nextIdx >= tab.history.length) return
    tab.historyIndex = nextIdx
    const entry = tab.history[nextIdx]!
    if (entry.kind === 'page' && entry.url) {
        await executeFetchInTab(tab, entry.url, entry.title, false)
    } else if (entry.kind === 'search' && entry.query) {
        await executeSearchInTab(tab, entry.query, false)
    }
}

async function handleReload(): Promise<void> {
    if (browserMode === 'cdp') {
        await handleCdpHistoryOrReload('reload')
        return
    }
    const tab = ensureActiveTab()
    if (tab.kind === 'page' && tab.url) {
        await executeFetchInTab(tab, tab.url, tab.title, false)
    } else if (tab.kind === 'search' && tab.query) {
        await executeSearchInTab(tab, tab.query, false)
    } else if (tab.url) {
        await executeFetchInTab(tab, tab.url, tab.title, false)
    } else if (tab.query) {
        await executeSearchInTab(tab, tab.query, false)
    }
}

async function handleNewTab(): Promise<void> {
    const remote = await searchTabsOpen({ title: '新标签页' }).catch(() => null)
    const t = createEmptyTab(remote?.title || '新标签页', remote?.id)
    tabs.push(t)
    activeTabId = t.id
    pushState()
}

async function handleCloseTab(tabId: string): Promise<void> {
    const idx = tabs.findIndex((t) => t.id === tabId)
    if (idx === -1) return
    const [removed] = tabs.splice(idx, 1)
    if (removed?.remoteId) {
        void searchTabsClose(removed.remoteId).catch(() => {})
    }
    if (tabs.length === 0) {
        if (currentPanel) {
            const fresh = createEmptyTab()
            tabs.push(fresh)
            activeTabId = fresh.id
        } else {
            activeTabId = ''
        }
    } else if (activeTabId === tabId) {
        activeTabId = resolveNextActiveTabId(tabs, '', idx)
    }
    pushState()
}

async function handleToggleBookmark(): Promise<void> {
    const tab = ensureActiveTab()
    const targetUrl = browserMode === 'cdp' ? cdpStatus.url || tab.url : tab.kind === 'page' ? tab.url : undefined
    if (!targetUrl || /^about:/i.test(targetUrl)) return
    const targetTitle =
        (browserMode === 'cdp' ? cdpStatus.title || tab.title : tab.title) || extractDomain(targetUrl)
    const existing = bookmarks.find((b) => b.url === targetUrl)
    try {
        if (existing) {
            await searchBookmarksRemove({ id: existing.id, url: existing.url })
            bookmarks = bookmarks.filter((b) => b.url !== targetUrl)
            pushNotice('已移除书签')
        } else {
            const added = await searchBookmarksAdd({
                url: targetUrl,
                title: targetTitle,
            })
            bookmarks = [
                added || {
                    id: `bm-${Date.now()}`,
                    url: targetUrl,
                    title: targetTitle,
                },
                ...bookmarks.filter((b) => b.url !== targetUrl),
            ]
            pushNotice('已添加到书签')
        }
        pushState()
        mutationListener?.()
    } catch (err) {
        pushNotice(gatewayErrorMessage(err), true)
    }
}

async function handleClipCurrent(): Promise<void> {
    const tab = ensureActiveTab()
    if (browserMode === 'cdp') {
        try {
            const extracted = cdpStatus.running ? await searchCdpExtract({ maxChars: 4000 }).catch(() => null) : null
            const targetUrl = (extracted?.url && extracted.url.trim()) || cdpStatus.url || tab.url || ''
            if (!targetUrl || /^about:/i.test(targetUrl)) {
                pushNotice('当前实时页面尚无有效网址可剪藏', true)
                return
            }
            const targetTitle =
                (extracted?.title && extracted.title.trim()) ||
                cdpStatus.title ||
                tab.title ||
                extractDomain(targetUrl)
            const excerpt = (extracted?.text || '').trim().slice(0, 600)
            const res = await searchClip({
                url: targetUrl,
                title: targetTitle,
                excerpt: excerpt || undefined,
            })
            if (res?.ok) {
                const suffix = res.relPath ? `（${res.relPath}）` : ''
                pushNotice(`已剪藏到 Materials${suffix}`)
                mutationListener?.()
            } else {
                pushNotice('剪藏未完成，请确认 Materials 服务可用', true)
            }
        } catch (err) {
            pushNotice(`剪藏失败：${gatewayErrorMessage(err)}`, true)
        }
        return
    }

    if (tab.kind !== 'page' || !tab.url) return
    try {
        const excerpt = (tab.plainText || '').trim().slice(0, 600)
        const res = await searchClip({
            url: tab.url,
            title: tab.title || extractDomain(tab.url),
            excerpt: excerpt || undefined,
        })
        if (res?.ok) {
            const suffix = res.relPath ? `（${res.relPath}）` : ''
            pushNotice(`已剪藏到 Materials${suffix}`)
            mutationListener?.()
        } else {
            pushNotice('剪藏未完成，请确认 Materials 服务可用', true)
        }
    } catch (err) {
        pushNotice(`剪藏失败：${gatewayErrorMessage(err)}`, true)
    }
}

async function handleAddToUswl(): Promise<void> {
    const tab = ensureActiveTab()
    const targetUrl = browserMode === 'cdp' ? cdpStatus.url || tab.url : tab.kind === 'page' ? tab.url : undefined
    if (!targetUrl || /^about:/i.test(targetUrl)) {
        pushNotice('当前页面尚无有效网址可收入 .uswl', true)
        return
    }
    const targetTitle =
        (browserMode === 'cdp' ? cdpStatus.title || tab.title : tab.title) || extractDomain(targetUrl) || targetUrl

    try {
        const latest = await searchArtifactsList().catch(() => ({
            links: uswlCollections,
            snapshots: [],
            extracts: [],
        }))
        uswlCollections = latest.links

        const CREATE_ID = '__create_new_uswl__'
        const items: Array<vscode.QuickPickItem & { colName?: string; relPath?: string }> = [
            ...uswlCollections.map((c) => ({
                label: c.name,
                description: `${c.links.length} 个链接`,
                detail: c.relPath,
                colName: c.name,
                relPath: c.relPath,
            })),
            {
                label: '+ 新建网址集合 (.uswl)…',
                description: '创建新集合并收入当前网址',
                colName: CREATE_ID,
            },
        ]

        const picked = await vscode.window.showQuickPick(items, {
            placeHolder: `将「${targetTitle}」收入到哪个网址集合？`,
        })
        if (!picked) return

        if (picked.colName === CREATE_ID) {
            const rawName = await vscode.window.showInputBox({
                prompt: '输入新的 .uswl 网址集合名称',
                placeHolder: '例如：AI 论文参考',
                validateInput: (v) => (v.trim() ? undefined : '名称不能为空'),
            })
            if (!rawName || !rawName.trim()) return
            const name = rawName.trim()
            await searchUswlUpsert({
                name,
                links: [{ url: targetUrl, title: targetTitle }],
            })
            pushNotice(`已创建集合「${name}」并收入当前网址`)
        } else if (picked.colName) {
            await searchUswlAddLink({
                name: picked.colName,
                relPath: picked.relPath,
                url: targetUrl,
                title: targetTitle,
            })
            pushNotice(`已收入到「${picked.colName}」`)
        }

        const refreshed = await searchArtifactsList().catch(() => null)
        if (refreshed) uswlCollections = refreshed.links
        pushState()
        mutationListener?.()
    } catch (err) {
        pushNotice(`收入 .uswl 失败：${gatewayErrorMessage(err)}`, true)
    }
}

async function handleSaveSnapshot(): Promise<void> {
    const tab = ensureActiveTab()
    let targetUrl = ''
    let targetTitle = ''
    let content = ''

    if (browserMode === 'cdp') {
        const extracted = cdpStatus.running ? await searchCdpExtract({ maxChars: 24000 }).catch(() => null) : null
        targetUrl = (extracted?.url && extracted.url.trim()) || cdpStatus.url || tab.url || ''
        targetTitle =
            (extracted?.title && extracted.title.trim()) ||
            cdpStatus.title ||
            tab.title ||
            extractDomain(targetUrl) ||
            '网页快照'
        content = (extracted?.text || '').trim()
    } else {
        targetUrl = tab.kind === 'page' && tab.url ? tab.url : ''
        targetTitle = tab.title || extractDomain(targetUrl) || '网页快照'
        content = (tab.plainText || '').trim()
    }

    if (!targetUrl || /^about:/i.test(targetUrl)) {
        pushNotice('当前页面尚无有效网址可保存快照', true)
        return
    }

    try {
        const res = await searchSnapshotSave({
            url: targetUrl,
            title: targetTitle,
            content: content || targetTitle,
            kind: 'snapshot',
        })
        const suffix = res?.relPath ? `（${res.relPath}）` : ''
        pushNotice(`已保存网页快照${suffix}`)
        mutationListener?.()
    } catch (err) {
        pushNotice(`保存快照失败：${gatewayErrorMessage(err)}`, true)
    }
}

async function handleWebviewMessage(msg: Record<string, unknown>): Promise<void> {
    const type = typeof msg.type === 'string' ? msg.type : ''
    switch (type) {
        case 'ready': {
            await refreshRemoteData(false)
            break
        }
        case 'switchView': {
            activeView = msg.view === 'observer' ? 'observer' : 'browser'
            registerBrowserPage()
            syncCdpPollTimer()
            if (activeView === 'observer') {
                await refreshObserverEvents()
            } else {
                pushState()
                if (browserMode === 'cdp' && cdpStatus.running) {
                    void requestCdpScreenshot()
                }
            }
            break
        }
        case 'switchBrowserMode': {
            const nextMode: BrowserRenderMode = msg.mode === 'cdp' ? 'cdp' : 'reader'
            browserMode = nextMode
            if (browserMode === 'cdp') {
                const width = typeof msg.width === 'number' ? msg.width : undefined
                const height = typeof msg.height === 'number' ? msg.height : undefined
                const dpr = typeof msg.deviceScaleFactor === 'number' ? msg.deviceScaleFactor : undefined
                pushState()
                if (!cdpStatus.running) {
                    await ensureCdpStarted(width, height, undefined, dpr)
                } else {
                    const tab = ensureActiveTab()
                    syncCdpPollTimer()
                    if (tab.url && /^https?:\/\//i.test(tab.url) && tab.url !== cdpStatus.url) {
                        await executeCdpNavigate(tab.url, tab.title)
                    } else {
                        void requestCdpScreenshot()
                    }
                }
            } else {
                stopCdpPollTimer()
                pushState()
            }
            break
        }
        case 'cdpStart': {
            const width = typeof msg.width === 'number' ? msg.width : undefined
            const height = typeof msg.height === 'number' ? msg.height : undefined
            const dpr = typeof msg.deviceScaleFactor === 'number' ? msg.deviceScaleFactor : undefined
            await ensureCdpStarted(width, height, undefined, dpr)
            break
        }
        case 'cdpStop': {
            try {
                await searchCdpStop()
                cdpStatus = {
                    ...cdpStatus,
                    running: false,
                    screencastActive: false,
                    hasFrame: false,
                    lastError: undefined,
                }
                stopCdpPollTimer()
                pushState()
                pushNotice('已停止实时浏览内核')
            } catch (err) {
                pushNotice(`停止内核失败：${gatewayErrorMessage(err)}`, true)
            }
            break
        }
        case 'cdpResize': {
            if (browserMode !== 'cdp' || !cdpStatus.running) break
            const width = typeof msg.width === 'number' ? msg.width : 0
            const height = typeof msg.height === 'number' ? msg.height : 0
            if (width < 100 || height < 100) break
            const clamped = clampCdpViewportSize(width, height)
            const nextDpr =
                typeof msg.deviceScaleFactor === 'number' && Number.isFinite(msg.deviceScaleFactor)
                    ? clampDeviceScaleFactor(msg.deviceScaleFactor)
                    : lastCdpDpr
            if (
                clamped.width === cdpStatus.viewport.width &&
                clamped.height === cdpStatus.viewport.height &&
                nextDpr === lastCdpDpr
            ) {
                break
            }
            lastCdpDpr = nextDpr
            try {
                const res = await searchCdpResize({ ...clamped, deviceScaleFactor: nextDpr })
                cdpStatus = normalizeCdpStatus(res)
                pushState()
            } catch {
                // Ignore transient resize errors
            }
            break
        }
        case 'cdpInput': {
            if (browserMode !== 'cdp' || !cdpStatus.running) break
            const payload = msg.payload as CdpInputPayload | undefined
            if (!payload || typeof payload !== 'object' || typeof payload.type !== 'string') break
            void searchCdpInput(payload).catch(() => {})
            break
        }
        case 'newTab': {
            await handleNewTab()
            break
        }
        case 'selectTab': {
            const id = typeof msg.tabId === 'string' ? msg.tabId : ''
            const target = tabs.find((t) => t.id === id)
            if (target) {
                activeTabId = target.id
                pushState()
                if (browserMode === 'cdp' && target.url) {
                    await executeCdpNavigate(target.url, target.title)
                } else if (target.kind === 'empty' && target.url) {
                    await executeFetchInTab(target, target.url, target.title)
                } else if (target.kind === 'empty' && target.query) {
                    await executeSearchInTab(target, target.query)
                }
            }
            break
        }
        case 'closeTab': {
            const id = typeof msg.tabId === 'string' ? msg.tabId : ''
            if (id) await handleCloseTab(id)
            break
        }
        case 'navigate': {
            const input = typeof msg.input === 'string' ? msg.input : ''
            await handleNavigateInput(input)
            break
        }
        case 'fetchUrl': {
            const url = typeof msg.url === 'string' ? msg.url : ''
            const title = typeof msg.title === 'string' ? msg.title : undefined
            if (url) {
                if (browserMode === 'cdp') {
                    await executeCdpNavigate(url, title)
                } else {
                    await executeFetchInTab(ensureActiveTab(), url, title)
                }
            }
            break
        }
        case 'back': {
            await handleHistoryStep(-1)
            break
        }
        case 'forward': {
            await handleHistoryStep(1)
            break
        }
        case 'reload': {
            await handleReload()
            break
        }
        case 'toggleBookmark': {
            await handleToggleBookmark()
            break
        }
        case 'addToUswl': {
            await handleAddToUswl()
            break
        }
        case 'saveSnapshot': {
            await handleSaveSnapshot()
            break
        }
        case 'clipCurrent': {
            await handleClipCurrent()
            break
        }
        case 'inspectEvent': {
            const eventId = typeof msg.eventId === 'string' ? msg.eventId : ''
            if (eventId) selectedEventId = eventId
            activeView = 'observer'
            await refreshObserverEvents()
            break
        }
        case 'openExternal': {
            const tab = ensureActiveTab()
            const targetUrl =
                browserMode === 'cdp'
                    ? cdpStatus.url || tab.url || DEFAULT_CDP_HOME_URL
                    : tab.url
            if (targetUrl && !/^about:/i.test(targetUrl)) {
                void vscode.env.openExternal(vscode.Uri.parse(targetUrl))
            }
            break
        }
        case 'setObserverActor': {
            const a = msg.actor
            if (a === 'all' || a === 'agent' || a === 'user') {
                observerActor = a
            }
            await refreshObserverEvents()
            break
        }
        case 'refreshObserver': {
            await refreshObserverEvents()
            break
        }
        case 'openEventInBrowser': {
            activeView = 'browser'
            const url = typeof msg.url === 'string' ? msg.url.trim() : ''
            const query = typeof msg.query === 'string' ? msg.query.trim() : ''
            const title = typeof msg.title === 'string' ? msg.title : undefined
            syncCdpPollTimer()
            pushState()
            if (url) {
                if (browserMode === 'cdp') {
                    await executeCdpNavigate(url, title)
                } else {
                    await executeFetchInTab(ensureActiveTab(), url, title)
                }
            } else if (query) {
                if (browserMode === 'cdp') {
                    await executeCdpNavigate(`https://duckduckgo.com/?q=${encodeURIComponent(query)}`, query)
                } else {
                    await executeSearchInTab(ensureActiveTab(), query)
                }
            }
            break
        }
    }
}

function registerBrowserPage(): void {
    void gatewayClient()
        .call('system', 'registerPage', {
            id: 'unisearch.browser',
            plugin: 'unisearch',
            viewType: 'unisearch.browser',
            command: 'unisearch.openBrowser',
            args: [{ view: activeView }],
            title: 'UniSearch',
        })
        .catch(() => {})
}

function unregisterBrowserPage(): void {
    void gatewayClient()
        .call('system', 'unregisterPage', {
            id: 'unisearch.browser',
        })
        .catch(() => {})
}

function ensurePanelVisible(): void {
    if (currentPanel) {
        currentPanel.reveal(currentPanel.viewColumn ?? vscode.ViewColumn.One)
        registerBrowserPage()
        return
    }
    const panel = vscode.window.createWebviewPanel(
        'unisearch.browser',
        'UniSearch',
        vscode.ViewColumn.One,
        {
            enableScripts: true,
            retainContextWhenHidden: true,
        },
    )
    currentPanel = panel
    registerBrowserPage()

    // Attach onDidReceiveMessage BEFORE assigning webview.html
    panel.webview.onDidReceiveMessage((msg) => {
        if (msg && typeof msg === 'object') {
            void handleWebviewMessage(msg as Record<string, unknown>)
        }
    })

    panel.onDidChangeViewState(() => {
        syncPollTimer()
        syncCdpPollTimer()
        if (panel.visible) {
            void refreshObserverEvents()
            if (activeView === 'browser' && browserMode === 'cdp' && cdpStatus.running) {
                void requestCdpScreenshot()
            }
        }
    })

    panel.onDidDispose(() => {
        if (currentPanel === panel) {
            currentPanel = null
            stopPollTimer()
            stopCdpPollTimer()
            unregisterBrowserPage()
        }
    })

    const nonce = crypto.randomBytes(16).toString('hex')
    panel.webview.html = buildBrowserHtml(nonce, panel.webview.cspSource, 'UniSearch')
    syncPollTimer()
    syncCdpPollTimer()
}

export async function selectTabAndOpenBrowser(tabId: string): Promise<void> {
    const target = tabs.find((t) => t.id === tabId)
    activeView = 'browser'
    ensurePanelVisible()
    if (target) {
        activeTabId = target.id
        pushState()
        if (browserMode === 'cdp' && target.url) {
            await executeCdpNavigate(target.url, target.title)
        } else if (target.kind === 'empty' && target.url) {
            await executeFetchInTab(target, target.url, target.title)
        } else if (target.kind === 'empty' && target.query) {
            await executeSearchInTab(target, target.query)
        }
    } else {
        ensureActiveTab()
        pushState()
    }
}

export async function createNewTabAndOpenBrowser(): Promise<void> {
    activeView = 'browser'
    ensurePanelVisible()
    await handleNewTab()
}

export async function closeTabFromSidebar(tabId: string): Promise<void> {
    await handleCloseTab(tabId)
}

export async function switchBrowserModeFromBottom(mode: BrowserRenderMode): Promise<void> {
    browserMode = mode === 'cdp' ? 'cdp' : 'reader'
    activeView = 'browser'
    ensurePanelVisible()
    if (browserMode === 'cdp') {
        pushState()
        if (!cdpStatus.running) {
            await ensureCdpStarted(undefined, undefined, undefined, lastCdpDpr)
        } else {
            syncCdpPollTimer()
            void requestCdpScreenshot()
        }
    } else {
        stopCdpPollTimer()
        pushState()
    }
}

export async function openUniSearchPanel(opts: OpenPanelOptions = {}): Promise<void> {
    if (opts.view) {
        activeView = opts.view
    }
    if (opts.inspectEventId) {
        activeView = 'observer'
        selectedEventId = opts.inspectEventId
    }

    ensurePanelVisible()

    ensureActiveTab()
    syncCdpPollTimer()
    pushState()

    if (opts.input) {
        activeView = 'browser'
        await handleNavigateInput(opts.input)
    } else if (opts.url) {
        activeView = 'browser'
        if (browserMode === 'cdp') {
            await executeCdpNavigate(opts.url, opts.title)
        } else {
            await executeFetchInTab(ensureActiveTab(), opts.url, opts.title)
        }
    } else if (opts.query) {
        activeView = 'browser'
        if (browserMode === 'cdp') {
            await executeCdpNavigate(`https://duckduckgo.com/?q=${encodeURIComponent(opts.query)}`, opts.query)
        } else {
            await executeSearchInTab(ensureActiveTab(), opts.query)
        }
    } else {
        await refreshRemoteData(false)
    }
}

export async function refreshOpenBrowserPanel(onlyObserver = false): Promise<void> {
    if (!currentPanel) return
    await refreshRemoteData(onlyObserver)
}

export function disposeBrowserPanel(): void {
    stopPollTimer()
    stopCdpPollTimer()
    currentPanel?.dispose()
    currentPanel = null
}
