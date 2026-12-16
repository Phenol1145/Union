import * as crypto from 'crypto'
import * as vscode from 'vscode'
import {
    GatewayClientError,
    GatewayRemoteClient,
    type DesignBoardRecord,
    type DesignComponentRecord,
    type DesignFileRecord,
    type DesignHealthResult,
    type DesignInfoResult,
    type DesignPageRecord,
    type GatewayServerEvent,
    type MaterialItemRecord,
    type PenpotStatusResult,
    type W3CTokenSetRecord,
} from '@uni/gateway-client'

/**
 * UniEngine Gateway client wiring for UniDesign (thin-client core).
 *
 * - Config fallback: `unidesign.serverUrl` -> `unimap.serverUrl` -> `'auto'`
 * - All design.* and materials.* operations go through GatewayRemoteClient
 */

export const CLIENT_ID = `vscode-unidesign-${crypto.randomUUID().slice(0, 8)}`

export function serverUrlFromConfig(): string {
    const config = vscode.workspace.getConfiguration('unidesign')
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

export interface DesignOverviewSnapshot {
    connected: boolean
    serverUrl: string
    health: DesignHealthResult | null
    info: DesignInfoResult | null
    files: DesignFileRecord[]
    pagesByFile: Record<string, DesignPageRecord[]>
    boardsByFile: Record<string, DesignBoardRecord[]>
    tokenSets: W3CTokenSetRecord[]
    components: DesignComponentRecord[]
    penpotStatus: PenpotStatusResult | null
    imageMaterials: MaterialItemRecord[]
    fontMaterials: MaterialItemRecord[]
    error?: string
}

export async function fetchDesignOverview(): Promise<DesignOverviewSnapshot> {
    const c = gatewayClient()
    try {
        await c.ping()
        const [health, info, files, boards, tokenSets, components, penpotStatus, imageMaterials, fontMaterials] =
            await Promise.all([
                c.design.health().catch(() => null),
                c.design.info().catch(() => null),
                c.design.fileList().catch(() => [] as DesignFileRecord[]),
                c.design.boardList().catch(() => [] as DesignBoardRecord[]),
                c.design.tokensList().catch(() => [] as W3CTokenSetRecord[]),
                c.design.componentList().catch(() => [] as DesignComponentRecord[]),
                c.design.penpotStatus().catch(() => null),
                c.materials.list({ assetType: 'image', limit: 60 }).catch(() => [] as MaterialItemRecord[]),
                c.materials.list({ assetType: 'font', limit: 60 }).catch(() => [] as MaterialItemRecord[]),
            ])

        const pageEntries = await Promise.all(
            files.map(async (f) => {
                const pages = await c.design.pageList({ fileId: f.id }).catch(() => [] as DesignPageRecord[])
                return [f.id, pages] as const
            }),
        )
        const pagesByFile: Record<string, DesignPageRecord[]> = {}
        for (const [fileId, pages] of pageEntries) {
            pagesByFile[fileId] = pages
        }

        const boardsByFile: Record<string, DesignBoardRecord[]> = {}
        for (const b of boards) {
            if (!boardsByFile[b.fileId]) boardsByFile[b.fileId] = []
            boardsByFile[b.fileId]!.push(b)
        }

        return {
            connected: true,
            serverUrl: c.currentServerUrl,
            health,
            info,
            files,
            pagesByFile,
            boardsByFile,
            tokenSets,
            components,
            penpotStatus,
            imageMaterials,
            fontMaterials,
        }
    } catch (err) {
        return {
            connected: false,
            serverUrl: c.currentServerUrl,
            health: null,
            info: null,
            files: [],
            pagesByFile: {},
            boardsByFile: {},
            tokenSets: [],
            components: [],
            penpotStatus: null,
            imageMaterials: [],
            fontMaterials: [],
            error: gatewayErrorMessage(err),
        }
    }
}

export function gatewayErrorMessage(err: unknown): string {
    if (err instanceof GatewayClientError) {
        if (err.code === 'NETWORK_ERROR') {
            return `${err.message}. Ensure UniEngine Server is running (uni server start, or configure unidesign.serverUrl).`
        }
        return err.message
    }
    return err instanceof Error ? err.message : String(err)
}
