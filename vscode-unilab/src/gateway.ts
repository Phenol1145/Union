import * as crypto from 'crypto'
import * as vscode from 'vscode'
import {
    GatewayClientError,
    GatewayRemoteClient,
    type GatewayServerEvent,
    type LabHealthResult,
    type LabKernelSpec,
    type LabNotebookEntry,
    type PtcHealthResult,
    type PtcSessionSummary,
} from '@uni/gateway-client'

/**
 * UniEngine Gateway client wiring for UniLab (thin-client core).
 *
 * - Config fallback: `unilab.serverUrl` -> `unimap.serverUrl` -> `'auto'`
 * - All lab.* and ptc.* operations go through GatewayRemoteClient
 */

export const CLIENT_ID = `vscode-unilab-${crypto.randomUUID().slice(0, 8)}`

export function serverUrlFromConfig(): string {
    const config = vscode.workspace.getConfiguration('unilab')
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

export interface LabOverviewSnapshot {
    connected: boolean
    serverUrl: string
    labHealth: LabHealthResult | null
    ptcHealth: PtcHealthResult | null
    sessions: PtcSessionSummary[]
    notebooks: LabNotebookEntry[]
    kernels: LabKernelSpec[]
    error?: string
}

export async function fetchLabOverview(): Promise<LabOverviewSnapshot> {
    const c = gatewayClient()
    try {
        await c.ping()
        const [labHealth, ptcHealth, sessionsRes, notebooks, kernelsRes] = await Promise.all([
            c.lab.health().catch(() => null),
            c.ptc.health().catch(() => null),
            c.ptc.listSessions().catch(() => ({ sessions: [] as PtcSessionSummary[], activeSessionIds: [] as string[] })),
            c.lab.listNotebooks().catch(() => [] as LabNotebookEntry[]),
            c.lab.kernels.list().catch(() => ({ kernels: [] as LabKernelSpec[] })),
        ])
        const sessions = sessionsRes.sessions.length > 0
            ? sessionsRes.sessions
            : (labHealth?.ptc?.sessions ?? ptcHealth?.sessions ?? [])
        return {
            connected: true,
            serverUrl: c.currentServerUrl,
            labHealth,
            ptcHealth,
            sessions,
            notebooks,
            kernels: kernelsRes.kernels,
        }
    } catch (err) {
        return {
            connected: false,
            serverUrl: c.currentServerUrl,
            labHealth: null,
            ptcHealth: null,
            sessions: [],
            notebooks: [],
            kernels: [],
            error: gatewayErrorMessage(err),
        }
    }
}

export function gatewayErrorMessage(err: unknown): string {
    if (err instanceof GatewayClientError) {
        if (err.code === 'NETWORK_ERROR') {
            return `${err.message}. Ensure UniEngine Server is running (uni server start, or configure unilab.serverUrl).`
        }
        return err.message
    }
    return err instanceof Error ? err.message : String(err)
}
