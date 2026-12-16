import * as crypto from 'node:crypto'
import * as vscode from 'vscode'
import { GatewayRemoteClient } from '@uni/gateway-client'
import type {
    GatewayServerEvent,
    OfficeConvertResult,
    OfficeHealthResult,
    OfficeRenderPreviewResult,
    OfficeTargetFormat
} from '@uni/gateway-client'
import {
    indexDocumentPointersWithGateway,
    inspectOfficeDocument,
    parseDocumentWithGatewayFallback,
    type IndexDocumentPointersOutcome,
    type InspectOfficeOutcome,
    type LibreOfficeBackendMode,
    type ParseDocumentOutcome
} from './backendRouting'

/**
 * UniEngine Gateway 数据集桥（薄客户端）
 *
 * Office 表格 → tables 数据集 / 长文摘录 → literature 数据集不再写本地 Vault，
 * 而是经 gateway dataset.* 命名空间落至 UniEngine Server。
 * 配置：unidoc.serverUrl，缺省回落 unimap.serverUrl；均未配置时自动发现活跃实例。
 *
 * office.* 命名空间（LibreOffice 后端）：health / inspect / renderPreview / convert，
 * 由 UniEngine Server 上的 headless soffice 驱动（隔离 profile + SHA-256 LRU 缓存）。
 */

const CLIENT_ID = `vscode-unidoc-${crypto.randomUUID().slice(0, 8)}`

type GatewayEventHandler = (ev: GatewayServerEvent) => void

interface ManagedEventSubscription {
    handler: GatewayEventHandler
    unsub: (() => void) | null
}

let client: GatewayRemoteClient | null = null
const eventSubscriptions = new Set<ManagedEventSubscription>()

export function serverUrlFromConfig(): string {
    const own = vscode.workspace.getConfiguration('unidoc').get<string>('serverUrl')
    const trimmed = (own ?? '').trim()
    if (trimmed) return trimmed
    const shared = vscode.workspace.getConfiguration('unimap').get<string>('serverUrl')
    return (shared ?? '').trim() || 'auto'
}

export function gatewayClient(): GatewayRemoteClient {
    if (!client) {
        client = new GatewayRemoteClient({ serverUrl: serverUrlFromConfig(), client: CLIENT_ID })
    }
    return client
}

export function resetGatewayClient(): GatewayRemoteClient {
    client?.dispose()
    client = null
    const fresh = gatewayClient()
    for (const sub of Array.from(eventSubscriptions)) {
        try {
            sub.unsub = fresh.onEvent(sub.handler)
        } catch {
            sub.unsub = null
        }
    }
    return fresh
}

/** 释放网关客户端（插件 deactivate 时调用，避免残留 WS 重连定时器） */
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

/** 订阅 Gateway WS 事件流；serverUrl 变更重建客户端时自动迁移，连接失败静默降级 */
export function subscribeGatewayEvents(handler: GatewayEventHandler): () => void {
    const sub: ManagedEventSubscription = { handler, unsub: null }
    eventSubscriptions.add(sub)
    try {
        sub.unsub = gatewayClient().onEvent(handler)
    } catch {
        sub.unsub = null
    }
    return () => {
        try {
            sub.unsub?.()
        } catch {
            // ignore
        }
        sub.unsub = null
        eventSubscriptions.delete(sub)
    }
}

/** 远端 O(1) 读取单个数据集（KernelDatasetStore 权威真相源） */
export async function readRemoteDataset(category: string, id: string): Promise<unknown> {
    return gatewayClient().dataset.read({ category, id })
}

/** 远端保存任意分类数据集（KernelDatasetStore） */
export async function saveRemoteDataset(category: string, id: string, data: unknown): Promise<string> {
    const res = await gatewayClient().dataset.save({ category, id, data })
    return res.id
}

/** 表格 → 远端 tables 数据集；返回远端 id */
export async function saveSheetToRemoteDataset(datasetId: string, data: unknown): Promise<string> {
    const res = await gatewayClient().dataset.save({ category: 'tables', id: datasetId, data })
    return res.id
}

/** 摘录 → 远端 literature 数据集；返回远端 id */
export async function excerptToRemoteLiterature(data: unknown): Promise<string> {
    const res = await gatewayClient().dataset.save({
        category: 'literature',
        id: `excerpt_${Date.now().toString(36)}`,
        data,
    })
    return res.id
}

/** 远端数据集清单（资源视图联动） */
export async function listRemoteDatasets(category: string): Promise<unknown[]> {
    return gatewayClient().dataset.list({ category })
}

// ---------- office.* LibreOffice 后端桥 ----------

/** unidoc.libreofficeBackend：auto（默认，缺失回落本地）/ always / off */
export function libreOfficeBackendMode(): LibreOfficeBackendMode {
    const mode = vscode.workspace.getConfiguration('unidoc').get<string>('libreofficeBackend')
    return mode === 'always' || mode === 'off' ? mode : 'auto'
}

/** unidoc.sofficePath：显式指定服务端 soffice（缺省由 UniEngine 自动发现） */
export function sofficePathFromConfig(): string {
    return (vscode.workspace.getConfiguration('unidoc').get<string>('sofficePath') ?? '').trim()
}

/** office.health：LibreOffice 后端可用性报告 */
export async function officeHealth(): Promise<OfficeHealthResult> {
    const sofficePath = sofficePathFromConfig()
    return gatewayClient().office.health(sofficePath ? { sofficePath } : {})
}

/** office.inspect：远端结构化检视（文档 / 多工作表含公式求值 / 幻灯片） */
export async function officeInspect(fileName: string, buffer: Buffer): Promise<InspectOfficeOutcome['remote']> {
    const sofficePath = sofficePathFromConfig()
    return gatewayClient().office.inspect({
        contentBase64: buffer.toString('base64'),
        fileName,
        sofficePath: sofficePath || undefined
    })
}

/** office.renderPreview：LibreOffice 渲染 HTML / PDF 高保真预览 */
export async function officeRenderPreview(
    fileName: string,
    buffer: Buffer,
    format: 'html' | 'pdf' = 'html'
): Promise<OfficeRenderPreviewResult> {
    const sofficePath = sofficePathFromConfig()
    return gatewayClient().office.renderPreview({
        contentBase64: buffer.toString('base64'),
        fileName,
        format,
        sofficePath: sofficePath || undefined
    })
}

/** office.convert：格式转换（返回 base64 产物） */
export async function officeConvert(
    fileName: string,
    buffer: Buffer,
    targetFormat: OfficeTargetFormat
): Promise<OfficeConvertResult> {
    const sofficePath = sofficePathFromConfig()
    return gatewayClient().office.convert({
        contentBase64: buffer.toString('base64'),
        fileName,
        targetFormat,
        sofficePath: sofficePath || undefined
    })
}

/**
 * 打开 Office 文件的统一入口（配置感知）：
 * mode=off → 本地；auto/always → 远端 office.inspect，auto 失败优雅回落本地轻量解析。
 */
export async function inspectOfficeFile(fileName: string, buffer: Buffer): Promise<InspectOfficeOutcome> {
    return inspectOfficeDocument({
        fileName,
        buffer,
        mode: libreOfficeBackendMode(),
        sofficePath: sofficePathFromConfig() || undefined,
        office: gatewayClient().office
    })
}

/**
 * 文档结构解析优先委托给 UniEngine `office.parseDocument`（零 LibreOffice 依赖）；
 * 离线或 Server 不可达时平滑回退本地解析器。
 */
export async function parseDocumentViaGateway(options: {
    fileName: string
    filePath?: string
    buffer?: Buffer
    indexToPointers?: boolean
}): Promise<ParseDocumentOutcome> {
    return parseDocumentWithGatewayFallback({
        ...options,
        office: gatewayClient().office
    })
}

/**
 * 将 Office 文档结构注册至 UniEngine Pointer Kernel（`office.indexToPointers`），
 * 离线时优雅降级返回 `{ ok: false, error }`。
 */
export async function indexDocumentPointersViaGateway(options: {
    filePath: string
    fileName?: string
    buffer?: Buffer
}): Promise<IndexDocumentPointersOutcome> {
    return indexDocumentPointersWithGateway({
        ...options,
        office: gatewayClient().office
    })
}
