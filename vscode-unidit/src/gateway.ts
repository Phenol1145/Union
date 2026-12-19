import * as crypto from 'node:crypto'
import {
    GatewayRemoteClient,
    type GatewayServerEvent,
    type UniditBindInput,
    type UniditBindResult,
    type UniditBindingRecord,
    type UniditCheckStaleInput,
    type UniditCheckStaleResult,
    type UniditClearShelfInput,
    type UniditClearShelfResult,
    type UniditClusterGroup,
    type UniditDetachInput,
    type UniditDetachResult,
    type UniditExportSidecarInput,
    type UniditExportSidecarResult,
    type UniditExtractInput,
    type UniditExtractResult,
    type UniditListBindingsFilter,
    type UniditListShelfInput,
    type UniditPinShelfInput,
    type UniditPinShelfResult,
    type UniditPropagateUnimapInput,
    type UniditPropagateUnimapResult,
    type UniditPushBackInput,
    type UniditPushBackResult,
    type UniditRemoveShelfInput,
    type UniditRemoveShelfResult,
    type UniditShelfItem,
    type UniditShelfScope,
    type UniditShelfTier,
    type UniditShelfUpdateAction,
    type UniditStageShelfInput,
    type UniditStageShelfResult,
    type UniditSyncInput,
    type UniditSyncResult,
    type UniditUpdatePolicyInput,
    type VaultInfo,
} from '@uni/gateway-client'
import type { UnionTypeSchema, UnionTypeSlot, UnionTypeUpsertInput } from './types/typeHelpers'

export type {
    UniditClearShelfInput,
    UniditClearShelfResult,
    UniditListShelfInput,
    UniditPinShelfInput,
    UniditPinShelfResult,
    UniditRemoveShelfInput,
    UniditRemoveShelfResult,
    UniditShelfItem,
    UniditShelfScope,
    UniditShelfTier,
    UniditShelfUpdateAction,
    UniditStageShelfInput,
    UniditStageShelfResult,
    UnionTypeSchema,
    UnionTypeSlot,
    UnionTypeUpsertInput,
}

/**
 * UniEngine Gateway 访问（薄客户端）
 *
 * 配置由扩展宿主（extension.ts）在激活时注入：unidit.serverUrl -> unimap.serverUrl 回落；
 * 均未显式配置时传 'auto'，经 discovery 自动发现活跃实例（~/.union/active-server.json）。
 * 本模块不依赖 vscode，可被补全引擎与单测在无 VSCode 环境下直接使用。
 */

const CLIENT_ID = `vscode-unidit-${crypto.randomUUID().slice(0, 8)}`

let injectedServerUrl = ''
let injectedToken: string | undefined
let client: GatewayRemoteClient | null = null

/** 扩展激活时注入实际配置（含 unimap.serverUrl 回落逻辑；空 = 自动发现） */
export function setServerUrl(url: string, token?: string): void {
    injectedToken = token?.trim() || undefined
    const trimmed = (url ?? '').trim()
    injectedServerUrl = trimmed || 'auto'
    client?.dispose()
    client = null
}

// Never forward UniMap credentials when UniDit has a different endpoint.
export function configureSharedGateway(own: string, shared: string, sharedToken?: string): void {
    const fallback = shared.trim() || 'auto'
    const url = own.trim() || fallback
    setServerUrl(url, url === fallback ? sharedToken : undefined)
}

export function serverUrlFromConfig(): string {
    return injectedServerUrl || 'auto'
}

export function gatewayClient(): GatewayRemoteClient {
    if (!client) {
        client = new GatewayRemoteClient({ serverUrl: serverUrlFromConfig(), client: CLIENT_ID, token: injectedToken })
    }
    return client
}

/** 释放当前 Gateway 客户端连接与 WS 事件通道 */
export function disposeGatewayClient(): void {
    client?.dispose()
    client = null
}

export interface PointerNodeSummaryRow {
    id: string
    kind: string
    label: string
}

export const POINTER_ENTITY_SQL =
    "SELECT id, kind, label FROM nodes WHERE kind IN ('quote.paper', 'card.deck', 'office.doc', 'dataset.tables', 'dataset.graphs') ORDER BY updated_at DESC LIMIT 80"

/** 拉取指定分类的数据集清单 */
export async function datasetGatewayList(category: string): Promise<unknown[]> {
    return gatewayClient().dataset.list({ category })
}

/** 查询已对齐到 Pointer Kernel 的跨模态实体节点（论文 / 牌组 / Office 文档 / 数据集） */
export async function pointerGatewayQueryNodes(): Promise<PointerNodeSummaryRow[]> {
    return gatewayClient().pointer.sql<PointerNodeSummaryRow>({
        sql: POINTER_ENTITY_SQL,
    })
}

/** 查询当前活跃 Vault 元信息（root / workspaceRoot / name） */
export async function vaultGatewayInfo(): Promise<VaultInfo> {
    return gatewayClient().vault.info()
}

// ---------- unidit.* 跨制品绑定与集群传播薄客户端包装 ----------

export async function extract(params: UniditExtractInput): Promise<UniditExtractResult> {
    return gatewayClient().unidit.extract(params)
}

export async function bind(params: UniditBindInput): Promise<UniditBindResult> {
    return gatewayClient().unidit.bind(params)
}

export async function listBindings(params?: UniditListBindingsFilter): Promise<UniditBindingRecord[]> {
    return gatewayClient().unidit.listBindings(params)
}

export async function updatePolicy(params: UniditUpdatePolicyInput): Promise<UniditBindingRecord> {
    return gatewayClient().unidit.updatePolicy(params)
}

export async function checkStale(params?: UniditCheckStaleInput): Promise<UniditCheckStaleResult> {
    return gatewayClient().unidit.checkStale(params)
}

export async function sync(params?: UniditSyncInput): Promise<UniditSyncResult> {
    return gatewayClient().unidit.sync(params)
}

export async function pushBack(params: UniditPushBackInput): Promise<UniditPushBackResult> {
    return gatewayClient().unidit.pushBack(params)
}

export async function detach(params: UniditDetachInput): Promise<UniditDetachResult> {
    return gatewayClient().unidit.detach(params)
}

export async function exportSidecar(params?: UniditExportSidecarInput): Promise<UniditExportSidecarResult> {
    return gatewayClient().unidit.exportSidecar(params)
}

export async function listClusters(): Promise<UniditClusterGroup[]> {
    return gatewayClient().unidit.listClusters()
}

export async function propagateUnimap(params?: UniditPropagateUnimapInput): Promise<UniditPropagateUnimapResult> {
    return gatewayClient().unidit.propagateUnimap(params)
}

export async function listShelf(params?: UniditListShelfInput): Promise<UniditShelfItem[]> {
    return gatewayClient().unidit.listShelf(params)
}

export async function stageShelf(params: UniditStageShelfInput): Promise<UniditStageShelfResult> {
    return gatewayClient().unidit.stageShelf(params)
}

export async function pinShelf(params: UniditPinShelfInput): Promise<UniditPinShelfResult> {
    return gatewayClient().unidit.pinShelf(params)
}

export async function removeShelf(params: UniditRemoveShelfInput): Promise<UniditRemoveShelfResult> {
    return gatewayClient().unidit.removeShelf(params)
}

export async function clearShelf(params?: UniditClearShelfInput): Promise<UniditClearShelfResult> {
    return gatewayClient().unidit.clearShelf(params)
}

// ---------- unidit.types.* 类型与模板注册表 RPC（经泛型 call 兼容远端未挂载/离线降级） ----------

export async function listTypes(params?: { query?: string }): Promise<{ types: UnionTypeSchema[] }> {
    return gatewayClient().call<{ types: UnionTypeSchema[] }>(
        'unidit',
        'types.list',
        params ? { ...params } : undefined,
    )
}

export async function getType(params: { id: string }): Promise<{ type: UnionTypeSchema | null }> {
    return gatewayClient().call<{ type: UnionTypeSchema | null }>('unidit', 'types.get', params)
}

export async function upsertType(params: {
    type: UnionTypeUpsertInput
}): Promise<{ type: UnionTypeSchema }> {
    return gatewayClient().call<{ type: UnionTypeSchema }>('unidit', 'types.upsert', params)
}

export async function deleteType(params: { id: string }): Promise<{ ok: boolean; id: string }> {
    return gatewayClient().call<{ ok: boolean; id: string }>('unidit', 'types.delete', params)
}

export interface ResetBuiltinTypesResult {
    ok?: boolean
    restored?: number
    types?: UnionTypeSchema[]
}

export async function resetBuiltinTypes(): Promise<ResetBuiltinTypesResult> {
    return gatewayClient().call<ResetBuiltinTypesResult>('unidit', 'types.resetBuiltins')
}

export type UniditProjectionTarget = 'uat' | 'umt'

export interface ProjectTypeInput {
    typeId: string
    target: UniditProjectionTarget
    writeToWorkspace?: boolean
}

export interface ProjectTypeResult {
    target: UniditProjectionTarget
    artifact: unknown
    filePath: string
}

export interface ExtractTypeInput {
    source: UniditProjectionTarget
    filePath: string
    save?: boolean
}

export interface ExtractTypeResult {
    type: UnionTypeSchema
    filePath: string
}

export interface ExportClusterUdcInput {
    clusterId: string
}

export interface ExportClusterUdcResult {
    filePath: string
}

export async function projectType(params: ProjectTypeInput): Promise<ProjectTypeResult> {
    return gatewayClient().call<ProjectTypeResult>('unidit', 'types.project', {
        typeId: params.typeId,
        target: params.target,
        writeToWorkspace: params.writeToWorkspace ?? true,
    })
}

export async function extractTypeFromArtifact(params: ExtractTypeInput): Promise<ExtractTypeResult> {
    return gatewayClient().call<ExtractTypeResult>('unidit', 'types.extract', {
        source: params.source,
        filePath: params.filePath,
        save: params.save ?? true,
    })
}

export async function exportClusterUdc(params: ExportClusterUdcInput): Promise<ExportClusterUdcResult> {
    return gatewayClient().call<ExportClusterUdcResult>('unidit', 'clusters.exportUdc', {
        clusterId: params.clusterId,
    })
}

export type UniditSubscribedEvent =
    | Extract<
          GatewayServerEvent,
          { type: 'unidit.binding.stale' | 'unidit.binding.synced' | 'unidit.shelf.updated' | 'vault-switched' }
      >
    | {
          type: 'unidit.types.updated'
          ts: number
          client?: string | null
      }
    | {
          type: 'vault.write'
          file?: string
          path?: string
          ts: number
          client?: string | null
      }

/** 判断 Gateway WS 事件是否属于 Unidit 需要响应的联动事件 */
export function normalizeUniditServerEvent(ev: GatewayServerEvent): UniditSubscribedEvent | null {
    if (
        ev.type === 'unidit.binding.stale' ||
        ev.type === 'unidit.binding.synced' ||
        ev.type === 'unidit.shelf.updated' ||
        ev.type === 'vault-switched'
    ) {
        return ev
    }
    if (
        ev.type === 'rpc' &&
        ev.ns === 'unidit' &&
        (ev.method === 'types.upsert' ||
            ev.method === 'types.delete' ||
            ev.method === 'types.extract' ||
            ev.method === 'types.resetBuiltins') &&
        ev.ok
    ) {
        return {
            type: 'unidit.types.updated',
            ts: ev.ts,
            client: ev.client,
        }
    }
    if ((ev as { type: string }).type === 'unidit.types.updated') {
        const raw = ev as unknown as { ts?: number; client?: string | null }
        return {
            type: 'unidit.types.updated',
            ts: raw.ts ?? Date.now(),
            client: raw.client,
        }
    }
    if (ev.type === 'rpc' && ev.ns === 'vault' && (ev.method === 'write' || ev.method === 'writeText') && ev.ok) {
        return {
            type: 'vault.write',
            file: ev.detail?.file,
            path: ev.detail?.path,
            ts: ev.ts,
            client: ev.client,
        }
    }
    if ((ev as { type: string }).type === 'vault.write') {
        const raw = ev as unknown as { file?: string; path?: string; ts?: number; client?: string | null }
        return {
            type: 'vault.write',
            file: raw.file,
            path: raw.path,
            ts: raw.ts ?? Date.now(),
            client: raw.client,
        }
    }
    return null
}

/**
 * 订阅 UniEngine Gateway WS 实时事件：
 * `unidit.binding.stale` / `unidit.binding.synced` / `unidit.shelf.updated` / `vault.write` / `vault-switched`
 */
export function subscribeUniditEvents(
    handler: (ev: UniditSubscribedEvent) => void,
    targetClient?: GatewayRemoteClient,
): () => void {
    const gw = targetClient ?? gatewayClient()
    return gw.onEvent(ev => {
        const normalized = normalizeUniditServerEvent(ev)
        if (normalized) {
            handler(normalized)
        }
    })
}
