import * as crypto from 'crypto'
import * as vscode from 'vscode'
import {
    GatewayRemoteClient,
    type GatewayServerEvent,
} from '@uni/gateway-client'

/**
 * UniEngine Gateway 客户端装配（薄客户端核心）
 *
 * - 唯一配置入口：`unimap.serverUrl`（显式 URL 优先；缺省/'auto' 时经
 *   discovery 自动发现活跃实例：UNI_SERVER_URL → ~/.union/active-server.json → 默认）
 * - 全部文件与数据集操作经 GatewayRemoteClient（标准 fetch / WebSocket，零本地引擎依赖）
 * - 配置变化 → 重建客户端并重挂事件订阅
 */

/** 本扩展宿主会话的客户端标识（服务端事件回显，用于自写识别） */
export const CLIENT_ID = `vscode-unimap-${crypto.randomUUID().slice(0, 8)}`

export function serverUrlFromConfig(): string {
    const raw = vscode.workspace.getConfiguration('unimap').get<string>('serverUrl')
    const trimmed = (raw ?? '').trim()
    // 未配置 → 'auto'：客户端经 discovery 免配置连通活跃实例（uni server use 切换无缝跟随）
    return trimmed || 'auto'
}

export function serverTokenFromConfig(): string | undefined {
    const raw = vscode.workspace.getConfiguration('unimap').get<string>('serverToken')
    const trimmed = (raw ?? '').trim() || (process.env.UNION_GATEWAY_TOKEN ?? '').trim()
    return trimmed || undefined
}

interface EventSubscription {
    handler: EventHandler
    unsub: (() => void) | null
}

type EventHandler = (ev: GatewayServerEvent) => void

let client: GatewayRemoteClient | null = null
const eventSubscriptions = new Set<EventSubscription>()

/** 当前网关客户端（单例；配置变化后由 resetGatewayClient 重建） */
export function gatewayClient(): GatewayRemoteClient {
    if (!client) {
        const token = serverTokenFromConfig()
        client = new GatewayRemoteClient({
            serverUrl: serverUrlFromConfig(),
            ...(token ? { token } : {}),
            client: CLIENT_ID,
        })
    }
    return client
}

/** serverUrl 配置变化 / 手动重连时调用：重建客户端并恢复事件订阅 */
export function resetGatewayClient(): GatewayRemoteClient {
    client?.dispose()
    client = null
    const fresh = gatewayClient()
    for (const sub of Array.from(eventSubscriptions)) {
        sub.unsub = fresh.onEvent(sub.handler)
    }
    return fresh
}

/**
 * 订阅服务端事件（RPC 广播 / hello 等）。
 * 返回 Disposable；客户端重建后订阅自动迁移。
 */
export function onGatewayEvent(handler: EventHandler): vscode.Disposable {
    const sub: EventSubscription = { handler, unsub: null }
    eventSubscriptions.add(sub)
    sub.unsub = gatewayClient().onEvent(handler)
    return new vscode.Disposable(() => {
        sub.unsub?.()
        eventSubscriptions.delete(sub)
    })
}

/** 服务端连通性探测：返回 vault 展示名；不可达时抛错 */
export async function pingServer(): Promise<{ serverUrl: string; vaultName: string; vaultRoot: string; mapCount: number }> {
    const c = gatewayClient()
    const health = await c.ping()
    const info = await c.vault.info()
    void health
    return {
        serverUrl: c.currentServerUrl,
        vaultName: info.name,
        vaultRoot: info.root,
        mapCount: info.mapCount,
    }
}
