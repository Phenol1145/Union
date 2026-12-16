import * as crypto from 'crypto'
import * as vscode from 'vscode'
import {
    GatewayClientError,
    GatewayRemoteClient,
    type GatewayServerEvent,
} from '@uni/gateway-client'
import {
    clampDeviceScaleFactor,
    normalizeArtifactsResponse,
    type CdpExtractResponse,
    type CdpFramePayload,
    type CdpInputPayload,
    type CdpStatus,
    type SearchActor,
    type SearchActorFilter,
    type SearchArtifactsListResponse,
    type SearchBookmarkItem,
    type SearchClipResponse,
    type SearchEventItem,
    type SearchFetchResponse,
    type SearchHealthResult,
    type SearchQueryResponse,
    type SearchSnapshotSaveResponse,
    type SearchTabItem,
    type UswlCollection,
    type UswlLinkItem,
} from './searchHelpers'

/**
 * UniEngine Gateway client wiring for UniSearch (thin-client core).
 *
 * - Config fallback: `unisearch.serverUrl` -> `unimap.serverUrl` -> `'auto'`
 * - Calls `search` namespace via generic `client.call('search', ...)` so UniSearch
 *   builds cleanly in parallel with engine updates and degrades gracefully offline.
 */

export const CLIENT_ID = `vscode-unisearch-${crypto.randomUUID().slice(0, 8)}`

export function serverUrlFromConfig(): string {
    const config = vscode.workspace.getConfiguration('unisearch')
    const inspected = config.inspect<string>('serverUrl')
    const explicitOwn = (
        inspected?.workspaceFolderValue ??
        inspected?.workspaceValue ??
        inspected?.globalValue ??
        ''
    ).trim()
    if (explicitOwn && explicitOwn !== 'auto') return explicitOwn

    const own = (config.get<string>('serverUrl') ?? '').trim()
    if (own && own !== 'auto') return own

    const shared = (vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ?? '').trim()
    if (shared && shared !== 'auto') return shared

    return (
        (config.get<string>('serverUrl') ||
            vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ||
            'auto')
            .trim() || 'auto'
    )
}

type EventHandler = (ev: GatewayServerEvent) => void

interface EventSubscription {
    handler: EventHandler
    unsub: (() => void) | null
}

let client: GatewayRemoteClient | null = null
const eventSubscriptions = new Set<EventSubscription>()

export function gatewayClient(): GatewayRemoteClient {
    if (!client) {
        client = new GatewayRemoteClient({
            serverUrl: serverUrlFromConfig(),
            client: CLIENT_ID,
        })
    }
    return client
}

export function resetGatewayClient(): GatewayRemoteClient {
    client?.dispose()
    client = null
    const fresh = gatewayClient()
    for (const sub of Array.from(eventSubscriptions)) {
        sub.unsub = fresh.onEvent(sub.handler)
    }
    return fresh
}

export function disposeGatewayClient(): void {
    for (const sub of Array.from(eventSubscriptions)) {
        try {
            sub.unsub?.()
        } catch {
            // ignore dispose errors
        }
        sub.unsub = null
    }
    eventSubscriptions.clear()
    client?.dispose()
    client = null
}

export function onGatewayEvent(handler: EventHandler): vscode.Disposable {
    const sub: EventSubscription = { handler, unsub: null }
    eventSubscriptions.add(sub)
    sub.unsub = gatewayClient().onEvent(handler)
    return new vscode.Disposable(() => {
        sub.unsub?.()
        eventSubscriptions.delete(sub)
    })
}

export function gatewayErrorMessage(err: unknown): string {
    if (err instanceof GatewayClientError) {
        if (err.code === 'NETWORK_ERROR') {
            return `无法连接 UniEngine Server（${err.message}），请确认服务已启动或检查 unisearch.serverUrl 配置`
        }
        return err.message
    }
    return err instanceof Error ? err.message : String(err)
}

// ---------- Search Namespace RPC Helpers ----------

export async function searchHealth(): Promise<SearchHealthResult> {
    return gatewayClient().call<SearchHealthResult>('search', 'health', {})
}

export async function searchQuery(params: {
    q: string
    limit?: number
    actor?: SearchActor
    agentSlotId?: string
}): Promise<SearchQueryResponse> {
    return gatewayClient().call<SearchQueryResponse>('search', 'query', {
        q: params.q,
        limit: params.limit ?? 10,
        actor: params.actor ?? 'user',
        ...(params.agentSlotId ? { agentSlotId: params.agentSlotId } : {}),
    })
}

export async function searchFetch(params: {
    url: string
    mode?: 'readable' | 'markdown'
    actor?: SearchActor
    agentSlotId?: string
}): Promise<SearchFetchResponse> {
    return gatewayClient().call<SearchFetchResponse>('search', 'fetch', {
        url: params.url,
        mode: params.mode ?? 'markdown',
        actor: params.actor ?? 'user',
        ...(params.agentSlotId ? { agentSlotId: params.agentSlotId } : {}),
    })
}

export async function searchEventsList(params: {
    actor?: SearchActorFilter
    agentSlotId?: string
    kind?: string
    limit?: number
} = {}): Promise<SearchEventItem[]> {
    const payload: Record<string, unknown> = {
        limit: params.limit ?? 50,
    }
    if (params.actor && params.actor !== 'all') {
        payload.actor = params.actor
    }
    if (params.agentSlotId) {
        payload.agentSlotId = params.agentSlotId
    }
    if (params.kind) {
        payload.kind = params.kind
    }
    const res = await gatewayClient().call<{ events?: SearchEventItem[] } | SearchEventItem[]>(
        'search',
        'events.list',
        payload,
    )
    if (Array.isArray(res)) return res
    return Array.isArray(res?.events) ? res.events : []
}

export async function searchEventsGet(id: string): Promise<SearchEventItem | null> {
    const res = await gatewayClient().call<{ event?: SearchEventItem } | SearchEventItem>(
        'search',
        'events.get',
        { id },
    )
    if (res && typeof res === 'object' && 'event' in res) {
        return res.event ?? null
    }
    return (res as SearchEventItem) ?? null
}

export async function searchEventsClear(): Promise<{ ok: boolean }> {
    return gatewayClient().call<{ ok: boolean }>('search', 'events.clear', {})
}

export async function searchTabsList(): Promise<SearchTabItem[]> {
    const res = await gatewayClient().call<{ tabs?: SearchTabItem[] } | SearchTabItem[]>(
        'search',
        'tabs.list',
        {},
    )
    if (Array.isArray(res)) return res
    return Array.isArray(res?.tabs) ? res.tabs : []
}

export async function searchTabsOpen(params: {
    url?: string
    title?: string
    query?: string
}): Promise<SearchTabItem | null> {
    const res = await gatewayClient().call<{ tab?: SearchTabItem } & Partial<SearchTabItem>>(
        'search',
        'tabs.open',
        params,
    )
    if (res?.tab) return res.tab
    if (res?.id) {
        return {
            id: res.id,
            title: res.title || params.title || params.query || params.url || '新标签页',
            url: res.url ?? params.url,
            query: res.query ?? params.query,
        }
    }
    return null
}

export async function searchTabsClose(id: string): Promise<void> {
    await gatewayClient().call('search', 'tabs.close', { id })
}

export async function searchBookmarksList(): Promise<SearchBookmarkItem[]> {
    const res = await gatewayClient().call<{ bookmarks?: SearchBookmarkItem[] } | SearchBookmarkItem[]>(
        'search',
        'bookmarks.list',
        {},
    )
    if (Array.isArray(res)) return res
    return Array.isArray(res?.bookmarks) ? res.bookmarks : []
}

export async function searchBookmarksAdd(params: {
    url: string
    title: string
    tags?: string[]
}): Promise<SearchBookmarkItem | null> {
    const res = await gatewayClient().call<{ bookmark?: SearchBookmarkItem } & Partial<SearchBookmarkItem>>(
        'search',
        'bookmarks.add',
        params,
    )
    if (res?.bookmark) return res.bookmark
    if (res?.id) {
        return {
            id: res.id,
            url: res.url || params.url,
            title: res.title || params.title,
            tags: res.tags ?? params.tags,
        }
    }
    return null
}

export async function searchBookmarksRemove(params: { id?: string; url?: string }): Promise<void> {
    await gatewayClient().call('search', 'bookmarks.remove', params)
}

export async function searchClip(params: {
    url: string
    title: string
    excerpt?: string
    tags?: string[]
}): Promise<SearchClipResponse> {
    return gatewayClient().call<SearchClipResponse>('search', 'clip', params)
}

// ---------- Search Artifacts, .uswl Collections & Snapshots RPC Helpers ----------

export async function searchArtifactsList(): Promise<SearchArtifactsListResponse> {
    const raw = await gatewayClient().call<unknown>('search', 'artifacts.list', {})
    return normalizeArtifactsResponse(raw)
}

export async function searchUswlUpsert(params: {
    name: string
    description?: string
    links?: UswlLinkItem[]
}): Promise<UswlCollection | null> {
    const res = await gatewayClient().call<{ collection?: UswlCollection } & Partial<UswlCollection>>(
        'search',
        'uswl.upsert',
        {
            name: params.name,
            ...(params.description ? { description: params.description } : {}),
            ...(Array.isArray(params.links) ? { links: params.links } : {}),
        },
    )
    if (res?.collection) return res.collection
    if (res && typeof res.name === 'string') {
        return {
            name: res.name,
            relPath: res.relPath,
            description: res.description,
            links: Array.isArray(res.links) ? res.links : [],
        }
    }
    return null
}

export async function searchUswlAddLink(params: {
    name: string
    relPath?: string
    url: string
    title?: string
    tags?: string[]
}): Promise<unknown> {
    return gatewayClient().call('search', 'uswl.addLink', {
        name: params.name,
        collection: params.name,
        ...(params.relPath ? { relPath: params.relPath } : {}),
        url: params.url,
        ...(params.title ? { title: params.title } : {}),
        ...(params.tags ? { tags: params.tags } : {}),
    })
}

export async function searchUswlRemoveLink(params: {
    name: string
    relPath?: string
    url?: string
    id?: string
}): Promise<unknown> {
    return gatewayClient().call('search', 'uswl.removeLink', {
        name: params.name,
        collection: params.name,
        ...(params.relPath ? { relPath: params.relPath } : {}),
        ...(params.url ? { url: params.url } : {}),
        ...(params.id ? { id: params.id } : {}),
    })
}

export async function searchUswlDelete(params: {
    name: string
    relPath?: string
}): Promise<unknown> {
    return gatewayClient().call('search', 'uswl.delete', {
        name: params.name,
        collection: params.name,
        ...(params.relPath ? { relPath: params.relPath } : {}),
    })
}

export async function searchSnapshotSave(params: {
    url: string
    title: string
    content: string
    kind: 'snapshot' | 'extract'
}): Promise<SearchSnapshotSaveResponse> {
    return gatewayClient().call<SearchSnapshotSaveResponse>('search', 'snapshot.save', params)
}

// ---------- Search CDP Namespace RPC Helpers ----------

export async function cdpStatus(): Promise<CdpStatus> {
    return gatewayClient().call<CdpStatus>('search', 'cdp.status', {})
}

export async function cdpStart(params: {
    width?: number
    height?: number
    url?: string
    deviceScaleFactor?: number
} = {}): Promise<CdpStatus> {
    const payload: Record<string, unknown> = {}
    if (typeof params.width === 'number' && Number.isFinite(params.width)) payload.width = Math.round(params.width)
    if (typeof params.height === 'number' && Number.isFinite(params.height)) payload.height = Math.round(params.height)
    if (params.url && params.url.trim()) payload.url = params.url.trim()
    if (typeof params.deviceScaleFactor === 'number' && Number.isFinite(params.deviceScaleFactor)) {
        payload.deviceScaleFactor = clampDeviceScaleFactor(params.deviceScaleFactor)
    }
    return gatewayClient().call<CdpStatus>('search', 'cdp.start', payload)
}

export async function cdpStop(): Promise<CdpStatus> {
    return gatewayClient().call<CdpStatus>('search', 'cdp.stop', {})
}

export async function cdpNavigate(params: {
    url: string
    actor?: SearchActor
    agentSlotId?: string
}): Promise<{ url: string; title: string }> {
    return gatewayClient().call<{ url: string; title: string }>('search', 'cdp.navigate', {
        url: params.url,
        actor: params.actor ?? 'user',
        ...(params.agentSlotId ? { agentSlotId: params.agentSlotId } : {}),
    })
}

export async function cdpBack(): Promise<{ ok?: boolean; url?: string; title?: string }> {
    return gatewayClient().call<{ ok?: boolean; url?: string; title?: string }>('search', 'cdp.back', {})
}

export async function cdpForward(): Promise<{ ok?: boolean; url?: string; title?: string }> {
    return gatewayClient().call<{ ok?: boolean; url?: string; title?: string }>('search', 'cdp.forward', {})
}

export async function cdpReload(): Promise<{ ok?: boolean; url?: string; title?: string }> {
    return gatewayClient().call<{ ok?: boolean; url?: string; title?: string }>('search', 'cdp.reload', {})
}

export async function cdpResize(params: {
    width: number
    height: number
    deviceScaleFactor?: number
}): Promise<CdpStatus> {
    const payload: Record<string, unknown> = {
        width: Math.round(params.width),
        height: Math.round(params.height),
    }
    if (typeof params.deviceScaleFactor === 'number' && Number.isFinite(params.deviceScaleFactor)) {
        payload.deviceScaleFactor = clampDeviceScaleFactor(params.deviceScaleFactor)
    }
    return gatewayClient().call<CdpStatus>('search', 'cdp.resize', payload)
}

export async function cdpInput(params: CdpInputPayload): Promise<{ ok: boolean }> {
    return gatewayClient().call<{ ok: boolean }>('search', 'cdp.input', { ...params })
}

export async function cdpScreenshot(): Promise<CdpFramePayload> {
    return gatewayClient().call<CdpFramePayload>('search', 'cdp.screenshot', {})
}

export async function cdpExtract(params: { maxChars?: number } = {}): Promise<CdpExtractResponse> {
    const payload: Record<string, unknown> = {}
    if (typeof params.maxChars === 'number' && Number.isFinite(params.maxChars)) {
        payload.maxChars = Math.round(params.maxChars)
    }
    return gatewayClient().call<CdpExtractResponse>('search', 'cdp.extract', payload)
}

export const searchCdpStatus = cdpStatus
export const searchCdpStart = cdpStart
export const searchCdpStop = cdpStop
export const searchCdpNavigate = cdpNavigate
export const searchCdpBack = cdpBack
export const searchCdpForward = cdpForward
export const searchCdpReload = cdpReload
export const searchCdpResize = cdpResize
export const searchCdpInput = cdpInput
export const searchCdpScreenshot = cdpScreenshot
export const searchCdpExtract = cdpExtract

export interface SidebarOverviewSnapshot {
    connected: boolean
    serverUrl: string
    health: SearchHealthResult | null
    agentEvents: SearchEventItem[]
    bookmarks: SearchBookmarkItem[]
    tabs: SearchTabItem[]
    artifacts: SearchArtifactsListResponse
    activeTabId?: string
    error?: string
}

const EMPTY_ARTIFACTS: SearchArtifactsListResponse = {
    links: [],
    snapshots: [],
    extracts: [],
}

export async function fetchSidebarSnapshot(): Promise<SidebarOverviewSnapshot> {
    const c = gatewayClient()
    try {
        await c.ping()
        const [health, agentEvents, bookmarks, tabs, artifacts] = await Promise.all([
            searchHealth().catch(() => null),
            searchEventsList({ actor: 'agent', limit: 8 }).catch(() => [] as SearchEventItem[]),
            searchBookmarksList().catch(() => [] as SearchBookmarkItem[]),
            searchTabsList().catch(() => [] as SearchTabItem[]),
            searchArtifactsList().catch(() => EMPTY_ARTIFACTS),
        ])
        return {
            connected: true,
            serverUrl: c.currentServerUrl,
            health,
            agentEvents: agentEvents.slice(0, 8),
            bookmarks,
            tabs,
            artifacts,
        }
    } catch (err) {
        return {
            connected: false,
            serverUrl: c.currentServerUrl,
            health: null,
            agentEvents: [],
            bookmarks: [],
            tabs: [],
            artifacts: EMPTY_ARTIFACTS,
            error: gatewayErrorMessage(err),
        }
    }
}
