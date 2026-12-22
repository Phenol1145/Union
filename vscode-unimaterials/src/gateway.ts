import * as crypto from 'crypto'
import type * as vscode from 'vscode'
import {
    GatewayClientError,
    GatewayRemoteClient,
    type GatewayServerEvent,
    type MaterialsInfoResult,
    type ProductInfoResult,
} from '@uni/gateway-client'

/**
 * UniGateway 客户端装配（UniStorage 薄客户端核心）
 *
 * - 配置入口：`unistorage.serverUrl` -> `unimaterials.serverUrl` -> `unimap.serverUrl` -> `'auto'`
 * - 全部三域存储操作经 GatewayRemoteClient（标准 fetch / WebSocket，零本地业务存储）
 * - 配置变化 -> 重建客户端并恢复事件订阅
 */

export const CLIENT_ID = `vscode-unistorage-${crypto.randomUUID().slice(0, 8)}`

function readConfiguredUrl(section: string): string {
    const vscode = require('vscode') as typeof import('vscode')
    const config = vscode.workspace.getConfiguration(section)
    const inspected = config.inspect<string>('serverUrl')
    const explicit = (
        inspected?.workspaceFolderValue ??
        inspected?.workspaceValue ??
        inspected?.globalValue ??
        ''
    ).trim()
    if (explicit && explicit !== 'auto') return explicit

    const val = (config.get<string>('serverUrl') ?? '').trim()
    if (val && val !== 'auto') return val
    return ''
}

export function serverUrlFromConfig(): string {
    const vscode = require('vscode') as typeof import('vscode')
    const primary = readConfiguredUrl('unistorage')
    if (primary) return primary

    const legacyMaterials = readConfiguredUrl('unimaterials')
    if (legacyMaterials) return legacyMaterials

    const shared = (vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ?? '').trim()
    if (shared && shared !== 'auto') return shared

    return (
        (
            vscode.workspace.getConfiguration('unistorage').get<string>('serverUrl') ||
            vscode.workspace.getConfiguration('unimaterials').get<string>('serverUrl') ||
            vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ||
            'auto'
        ).trim() || 'auto'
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
            // ignore
        }
        sub.unsub = null
    }
    eventSubscriptions.clear()
    client?.dispose()
    client = null
}

export function onGatewayEvent(handler: EventHandler): vscode.Disposable {
    const vscode = require('vscode') as typeof import('vscode')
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
    materialsRoot: string
    productRoot: string
    vaultMapCount: number
    materialsInfo: MaterialsInfoResult | null
    productInfo: ProductInfoResult | null
}

export async function pingServer(c: GatewayRemoteClient = gatewayClient()): Promise<ServerSummary> {
    await c.ping()
    const [vaultInfo, matInfo, prodInfo] = await Promise.all([
        c.vault.info(),
        c.materials.info().catch(() => null),
        c.product.info().catch(() => null),
    ])
    return {
        serverUrl: c.currentServerUrl,
        vaultName: vaultInfo.name,
        vaultRoot: matInfo?.workspaceRoot || vaultInfo.workspaceRoot || vaultInfo.root,
        materialsRoot: matInfo?.materialsRoot || vaultInfo.materialsRoot || '',
        productRoot: prodInfo?.productRoot || matInfo?.productRoot || vaultInfo.productRoot || '',
        vaultMapCount: typeof vaultInfo.mapCount === 'number' ? vaultInfo.mapCount : 0,
        materialsInfo: matInfo,
        productInfo: prodInfo,
    }
}

export function gatewayErrorMessage(err: unknown): string {
    if (err instanceof GatewayClientError) {
        if (err.code === 'NETWORK_ERROR') {
            return `${err.message}。请确认 UniGateway 已启动（uni server start，或显式配置 unistorage.serverUrl）`
        }
        return err.message
    }
    return err instanceof Error ? err.message : String(err)
}
