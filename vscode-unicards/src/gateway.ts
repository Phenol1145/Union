import * as crypto from 'crypto'
import * as vscode from 'vscode'
import { GatewayClientError, GatewayRemoteClient, type GatewayServerEvent } from '@uni/gateway-client'

/**
 * UniGateway 客户端装配（薄客户端核心，模式与 vscode-unidataset 一致）
 *
 * - 配置入口：`unianki.serverUrl`（依次回落 `unicards.serverUrl` -> `unimap.serverUrl` -> `'auto'` 经 discovery 自动发现）
 * - 全部记忆卡操作经 GatewayRemoteClient（标准 fetch / WebSocket，零本地引擎依赖）
 * - 配置变化 → 重建客户端并恢复事件订阅
 */

export const CLIENT_ID = `vscode-unianki-${crypto.randomUUID().slice(0, 8)}`

export function serverUrlFromConfig(): string {
    const config = vscode.workspace.getConfiguration('unianki')
    const inspected = config.inspect<string>('serverUrl')
    const explicitOwn = (
        inspected?.workspaceFolderValue ??
        inspected?.workspaceValue ??
        inspected?.globalValue ??
        ''
    ).trim()
    if (explicitOwn) return explicitOwn
    const own = (config.get<string>('serverUrl') ?? '').trim()
    if (own && own !== 'auto') return own
    const legacy = (vscode.workspace.getConfiguration('unicards').get<string>('serverUrl') ?? '').trim()
    if (legacy && legacy !== 'auto') return legacy
    const shared = (vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ?? '').trim()
    if (shared && shared !== 'auto') return shared
    return (
        config.get<string>('serverUrl') ||
        vscode.workspace.getConfiguration('unicards').get<string>('serverUrl') ||
        vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ||
        'auto'
    ).trim() || 'auto'
}

type EventHandler = (ev: GatewayServerEvent) => void

interface EventSubscription {
    handler: EventHandler
    unsub: (() => void) | null
}

let client: GatewayRemoteClient | null = null
const eventSubscriptions = new Set<EventSubscription>()
let localOwnerToken: ((httpBase: string) => string | undefined) | undefined

/** The single host supplies its endpoint-bound resolver, never a cached credential. */
export function bindLocalOwner(resolver: typeof localOwnerToken): void {
    localOwnerToken = resolver
}

export function gatewayClient(): GatewayRemoteClient {
    if (!client) {
        client = new GatewayRemoteClient({
            serverUrl: serverUrlFromConfig(),
            localOwnerToken,
            client: CLIENT_ID,
        })
    }
    return client
}

export function disposeGatewayClient(): void {
    localOwnerToken = undefined
    for (const sub of eventSubscriptions) sub.unsub?.()
    eventSubscriptions.clear()
    client?.dispose()
    client = null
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

export function onGatewayEvent(handler: EventHandler): vscode.Disposable {
    const sub: EventSubscription = { handler, unsub: null }
    eventSubscriptions.add(sub)
    sub.unsub = gatewayClient().onEvent(handler)
    return new vscode.Disposable(() => {
        sub.unsub?.()
        eventSubscriptions.delete(sub)
    })
}

export interface ServerSummary {
    serverUrl: string
    vaultName: string
    vaultRoot: string
}

export async function pingServer(): Promise<ServerSummary> {
    const c = gatewayClient()
    await c.ping()
    const info = await c.vault.info()
    return {
        serverUrl: c.currentServerUrl,
        vaultName: info.name,
        vaultRoot: info.root,
    }
}

export function gatewayErrorMessage(err: unknown): string {
    if (err instanceof GatewayClientError) {
        if (err.code === 'NETWORK_ERROR') {
            return `${err.message}。请确认 UniGateway 已启动（uni server start，或显式配置 unianki.serverUrl）`
        }
        return err.message
    }
    return err instanceof Error ? err.message : String(err)
}
