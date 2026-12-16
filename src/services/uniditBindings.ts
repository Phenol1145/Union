import { reactive } from 'vue'
import {
    GatewayRpcError,
    gatewayVol,
    isGatewayConfigured,
    uniditCheckStaleRpc,
    uniditClearShelfRpc,
    uniditDetachRpc,
    uniditListBindingsRpc,
    uniditListClustersRpc,
    uniditListShelfRpc,
    uniditPinShelfRpc,
    uniditPropagateUnimapRpc,
    uniditRemoveShelfRpc,
    uniditStageShelfRpc,
    uniditSyncRpc,
    uniditUpdatePolicyRpc,
    type UniditBindingPolicy,
    type UniditBindingRecord,
    type UniditBindingStatus,
    type UniditCheckStaleInput,
    type UniditCheckStaleResult,
    type UniditClearShelfInput,
    type UniditClearShelfResult,
    type UniditClusterGroup,
    type UniditClusterMember,
    type UniditDetachInput,
    type UniditDetachResult,
    type UniditListBindingsFilter,
    type UniditListShelfInput,
    type UniditPinShelfInput,
    type UniditPinShelfResult,
    type UniditPropagateUnimapInput,
    type UniditPropagateUnimapResult,
    type UniditRemoveShelfInput,
    type UniditRemoveShelfResult,
    type UniditShelfItem,
    type UniditShelfScope,
    type UniditShelfTier,
    type UniditShelfUpdateAction,
    type UniditShelfUpdatedPayload,
    type UniditStageShelfInput,
    type UniditStageShelfResult,
    type UniditSyncInput,
    type UniditSyncResult,
    type UniditUpdatePolicyInput,
} from './gatewayVol'
import {
    isDesktopStandalone,
    uniditCheckStale as vscodeUniditCheckStale,
    uniditClearShelf as vscodeUniditClearShelf,
    uniditDetach as vscodeUniditDetach,
    uniditListBindings as vscodeUniditListBindings,
    uniditListClusters as vscodeUniditListClusters,
    uniditListShelf as vscodeUniditListShelf,
    uniditPinShelf as vscodeUniditPinShelf,
    uniditPropagateUnimap as vscodeUniditPropagateUnimap,
    uniditRemoveShelf as vscodeUniditRemoveShelf,
    uniditStageShelf as vscodeUniditStageShelf,
    uniditSync as vscodeUniditSync,
    uniditUpdatePolicy as vscodeUniditUpdatePolicy,
    vscodeVol,
} from './vscodeVol'

export type {
    UniditBindingPolicy,
    UniditBindingRecord,
    UniditBindingStatus,
    UniditCheckStaleInput,
    UniditCheckStaleResult,
    UniditClearShelfInput,
    UniditClearShelfResult,
    UniditClusterGroup,
    UniditClusterMember,
    UniditDetachInput,
    UniditDetachResult,
    UniditListBindingsFilter,
    UniditListShelfInput,
    UniditPinShelfInput,
    UniditPinShelfResult,
    UniditPropagateUnimapInput,
    UniditPropagateUnimapResult,
    UniditRemoveShelfInput,
    UniditRemoveShelfResult,
    UniditShelfItem,
    UniditShelfScope,
    UniditShelfTier,
    UniditShelfUpdateAction,
    UniditShelfUpdatedPayload,
    UniditStageShelfInput,
    UniditStageShelfResult,
    UniditSyncInput,
    UniditSyncResult,
    UniditUpdatePolicyInput,
}

export const UNIDIT_BINDING_POLICIES: readonly UniditBindingPolicy[] = [
    'two-way-lens',
    'one-way-manual',
    'one-way-auto',
    'pinned',
]

export interface NodeUniditBindingInfo {
    docId: string
    nodeId: string
    /** Direct binding where this node holds data.ref (target side of umref) */
    directBinding: UniditBindingRecord | null
    /** All Unidit bindings involving this node (direct + downstream refs pointing to it) */
    bindings: UniditBindingRecord[]
    /** Unidit cluster group containing this node, if any */
    cluster: UniditClusterGroup | null
    /** Cluster member record for this node, if any */
    member: UniditClusterMember | null
    /** Resolved binding status for this node */
    status: UniditBindingStatus | null
    /** Resolved binding policy for this node */
    policy: UniditBindingPolicy | null
}

/**
 * 响应式 Unidit Sidecar 绑定与集群状态缓存
 * 按 (docId, nodeId) 与 bindingId 索引，供 NodeProperties / 画布组件实时读取。
 */
export const uniditBindingsState = reactive<{
    bindingsById: Record<string, UniditBindingRecord>
    nodeDirectBindingId: Record<string, string>
    nodeBindingIds: Record<string, string[]>
    clustersByRoot: Record<string, UniditClusterGroup>
    nodeClusterRoot: Record<string, string>
    lastUpdatedAt: number
    loading: boolean
    error: string | null
}>({
    bindingsById: {},
    nodeDirectBindingId: {},
    nodeBindingIds: {},
    clustersByRoot: {},
    nodeClusterRoot: {},
    lastUpdatedAt: 0,
    loading: false,
    error: null,
})

function nodeKey(docId: string, nodeId: string): string {
    return `${docId}:${nodeId}`
}

function getTransport() {
    if (vscodeVol.active) {
        return {
            listBindings: vscodeUniditListBindings,
            listClusters: vscodeUniditListClusters,
            propagateUnimap: vscodeUniditPropagateUnimap,
            updatePolicy: vscodeUniditUpdatePolicy,
            checkStale: vscodeUniditCheckStale,
            sync: vscodeUniditSync,
            detach: vscodeUniditDetach,
            listShelf: vscodeUniditListShelf,
            stageShelf: vscodeUniditStageShelf,
            pinShelf: vscodeUniditPinShelf,
            removeShelf: vscodeUniditRemoveShelf,
            clearShelf: vscodeUniditClearShelf,
        }
    }
    return {
        listBindings: uniditListBindingsRpc,
        listClusters: uniditListClustersRpc,
        propagateUnimap: uniditPropagateUnimapRpc,
        updatePolicy: uniditUpdatePolicyRpc,
        checkStale: uniditCheckStaleRpc,
        sync: uniditSyncRpc,
        detach: uniditDetachRpc,
        listShelf: uniditListShelfRpc,
        stageShelf: uniditStageShelfRpc,
        pinShelf: uniditPinShelfRpc,
        removeShelf: uniditRemoveShelfRpc,
        clearShelf: uniditClearShelfRpc,
    }
}

/** 当前运行环境是否可发起 Unidit RPC（VSCode 宿主在线、Gateway 已连接，或浏览器显式配置了 Gateway） */
export function isUniditRpcAvailable(): boolean {
    if (vscodeVol.active) return true
    if (gatewayVol.active) return true
    return !isDesktopStandalone() && isGatewayConfigured()
}

/** 判定错误是否属于 Gateway/VSCode RPC 离线、超时或未实现（应安全回落本地扇出） */
export function isUniditRpcUnavailableError(err: unknown): boolean {
    if (err instanceof GatewayRpcError) {
        return err.code === 'NETWORK_ERROR' || err.code === 'TIMEOUT' || err.code === 'METHOD_NOT_FOUND'
    }
    const msg = err instanceof Error ? err.message : String(err)
    return /network|timeout|econnrefused|failed to fetch|fetch|offline|not available|method_not_found|未激活|不在 VSCode|未知操作/i.test(
        msg,
    )
}

export async function listUniditBindings(filter?: UniditListBindingsFilter): Promise<UniditBindingRecord[]> {
    return getTransport().listBindings(filter)
}

export async function listUniditClusters(): Promise<UniditClusterGroup[]> {
    return getTransport().listClusters()
}

export async function propagateUnimapBindings(
    input?: UniditPropagateUnimapInput,
): Promise<UniditPropagateUnimapResult> {
    return getTransport().propagateUnimap(input)
}

export async function updateUniditPolicy(input: UniditUpdatePolicyInput): Promise<UniditBindingRecord> {
    return getTransport().updatePolicy(input)
}

export async function checkUniditStale(input?: UniditCheckStaleInput): Promise<UniditCheckStaleResult> {
    return getTransport().checkStale(input)
}

export async function syncUniditBinding(input?: UniditSyncInput): Promise<UniditSyncResult> {
    return getTransport().sync(input)
}

export async function detachUniditBinding(input: UniditDetachInput): Promise<UniditDetachResult> {
    return getTransport().detach(input)
}

export async function uniditListShelf(input?: UniditListShelfInput): Promise<UniditShelfItem[]> {
    return getTransport().listShelf(input)
}

export async function uniditStageShelf(input: UniditStageShelfInput): Promise<UniditStageShelfResult> {
    return getTransport().stageShelf(input)
}

export async function uniditPinShelf(input: UniditPinShelfInput): Promise<UniditPinShelfResult> {
    return getTransport().pinShelf(input)
}

export async function uniditRemoveShelf(input: UniditRemoveShelfInput): Promise<UniditRemoveShelfResult> {
    return getTransport().removeShelf(input)
}

export async function uniditClearShelf(input?: UniditClearShelfInput): Promise<UniditClearShelfResult> {
    return getTransport().clearShelf(input)
}

function appendUniqueBindingId(map: Record<string, string[]>, key: string, bindingId: string): void {
    const existing = map[key]
    if (!existing) {
        map[key] = [bindingId]
        return
    }
    if (!existing.includes(bindingId)) {
        existing.push(bindingId)
    }
}

function extractDstDocNode(binding: UniditBindingRecord): { docId: string; nodeId: string } | null {
    if (binding.anchorSpec.kind === 'unimap_node' && binding.anchorSpec.docId && binding.anchorSpec.nodeId) {
        return { docId: binding.anchorSpec.docId, nodeId: binding.anchorSpec.nodeId }
    }
    const dstDocId = typeof binding.projectionParams?.dstDocId === 'string' ? binding.projectionParams.dstDocId : ''
    const dstNodeId = typeof binding.projectionParams?.dstNodeId === 'string' ? binding.projectionParams.dstNodeId : ''
    if (dstDocId && dstNodeId) {
        return { docId: dstDocId, nodeId: dstNodeId }
    }
    return null
}

function extractSrcDocNode(binding: UniditBindingRecord): { docId: string; nodeId: string } | null {
    const srcDocId = typeof binding.projectionParams?.srcDocId === 'string' ? binding.projectionParams.srcDocId : ''
    const srcNodeId = typeof binding.projectionParams?.srcNodeId === 'string' ? binding.projectionParams.srcNodeId : ''
    if (srcDocId && srcNodeId) {
        return { docId: srcDocId, nodeId: srcNodeId }
    }
    return null
}

function applySnapshotsToState(bindings: UniditBindingRecord[], clusters: UniditClusterGroup[]): void {
    const bindingsById: Record<string, UniditBindingRecord> = {}
    const nodeDirectBindingId: Record<string, string> = {}
    const nodeBindingIds: Record<string, string[]> = {}
    const clustersByRoot: Record<string, UniditClusterGroup> = {}
    const nodeClusterRoot: Record<string, string> = {}

    for (const binding of bindings) {
        bindingsById[binding.id] = binding
        const dst = extractDstDocNode(binding)
        if (dst) {
            const dKey = nodeKey(dst.docId, dst.nodeId)
            const prevId = nodeDirectBindingId[dKey]
            const prev = prevId ? bindingsById[prevId] : undefined
            if (!prev || (prev.status === 'detached' && binding.status !== 'detached')) {
                nodeDirectBindingId[dKey] = binding.id
            }
            appendUniqueBindingId(nodeBindingIds, dKey, binding.id)
        }
        const src = extractSrcDocNode(binding)
        if (src) {
            const sKey = nodeKey(src.docId, src.nodeId)
            appendUniqueBindingId(nodeBindingIds, sKey, binding.id)
        }
    }

    for (const group of clusters) {
        clustersByRoot[group.rootKey] = group
        for (const member of group.members) {
            const mKey = nodeKey(member.docId, member.nodeId)
            nodeClusterRoot[mKey] = group.rootKey
            if (member.bindingId) {
                if (!nodeDirectBindingId[mKey]) {
                    nodeDirectBindingId[mKey] = member.bindingId
                }
                appendUniqueBindingId(nodeBindingIds, mKey, member.bindingId)
            }
        }
    }

    uniditBindingsState.bindingsById = bindingsById
    uniditBindingsState.nodeDirectBindingId = nodeDirectBindingId
    uniditBindingsState.nodeBindingIds = nodeBindingIds
    uniditBindingsState.clustersByRoot = clustersByRoot
    uniditBindingsState.nodeClusterRoot = nodeClusterRoot
    uniditBindingsState.lastUpdatedAt = Date.now()
    uniditBindingsState.error = null
}

function upsertBindingIntoState(binding: UniditBindingRecord): void {
    uniditBindingsState.bindingsById = {
        ...uniditBindingsState.bindingsById,
        [binding.id]: binding,
    }

    const dst = extractDstDocNode(binding)
    if (dst) {
        const dKey = nodeKey(dst.docId, dst.nodeId)
        uniditBindingsState.nodeDirectBindingId = {
            ...uniditBindingsState.nodeDirectBindingId,
            [dKey]: binding.id,
        }
        const existing = uniditBindingsState.nodeBindingIds[dKey] ?? []
        if (!existing.includes(binding.id)) {
            uniditBindingsState.nodeBindingIds = {
                ...uniditBindingsState.nodeBindingIds,
                [dKey]: [...existing, binding.id],
            }
        }
    }

    const src = extractSrcDocNode(binding)
    if (src) {
        const sKey = nodeKey(src.docId, src.nodeId)
        const existing = uniditBindingsState.nodeBindingIds[sKey] ?? []
        if (!existing.includes(binding.id)) {
            uniditBindingsState.nodeBindingIds = {
                ...uniditBindingsState.nodeBindingIds,
                [sKey]: [...existing, binding.id],
            }
        }
    }

    // 同步更新集群成员快照里的 policy/status
    const nextClusters: Record<string, UniditClusterGroup> = {}
    let clusterMutated = false
    for (const [rootKey, group] of Object.entries(uniditBindingsState.clustersByRoot)) {
        let groupChanged = false
        const nextMembers = group.members.map(member => {
            if (member.bindingId !== binding.id) return member
            groupChanged = true
            return {
                ...member,
                policy: binding.policy,
                status: binding.status,
            }
        })
        if (groupChanged) {
            clusterMutated = true
            nextClusters[rootKey] = { ...group, members: nextMembers }
        } else {
            nextClusters[rootKey] = group
        }
    }
    if (clusterMutated) {
        uniditBindingsState.clustersByRoot = nextClusters
    }
    uniditBindingsState.lastUpdatedAt = Date.now()
    uniditBindingsState.error = null
}

/** 从活跃传输通道刷新 Unidit 绑定与集群状态并写入响应式缓存 */
export async function refreshUniditBindingsForDoc(_docId?: string): Promise<boolean> {
    if (!isUniditRpcAvailable()) return false
    uniditBindingsState.loading = true
    try {
        const [bindings, clusters] = await Promise.all([
            listUniditBindings({ includeDetached: true }),
            listUniditClusters(),
        ])
        applySnapshotsToState(bindings, clusters)
        return true
    } catch (err) {
        uniditBindingsState.error = err instanceof Error ? err.message : String(err)
        return false
    } finally {
        uniditBindingsState.loading = false
    }
}

/** 读取指定节点关联的 Unidit 绑定与集群信息（纯只读响应式读） */
export function getNodeBindingInfo(docId: string, nodeId: string): NodeUniditBindingInfo {
    const key = nodeKey(docId, nodeId)
    const directId = uniditBindingsState.nodeDirectBindingId[key]
    const directBinding = directId ? uniditBindingsState.bindingsById[directId] ?? null : null
    const ids = uniditBindingsState.nodeBindingIds[key] ?? []
    const bindings = ids
        .map(id => uniditBindingsState.bindingsById[id])
        .filter((b): b is UniditBindingRecord => Boolean(b))

    const clusterRoot = uniditBindingsState.nodeClusterRoot[key]
    const cluster = clusterRoot ? uniditBindingsState.clustersByRoot[clusterRoot] ?? null : null
    const member = cluster?.members.find(m => m.docId === docId && m.nodeId === nodeId) ?? null

    const status = directBinding?.status ?? member?.status ?? null
    const policy = directBinding?.policy ?? member?.policy ?? null

    return {
        docId,
        nodeId,
        directBinding,
        bindings,
        cluster,
        member,
        status,
        policy,
    }
}

/** 修改绑定同步策略并立即更新本地响应式缓存 */
export async function setRefBindingPolicy(
    bindingId: string,
    policy: UniditBindingPolicy,
): Promise<UniditBindingRecord> {
    const updated = await updateUniditPolicy({ bindingId, policy })
    upsertBindingIntoState(updated)
    return updated
}

/** 立即同步指定绑定并刷新状态缓存 */
export async function syncRefBinding(
    bindingId: string,
    options: { force?: boolean; dryRun?: boolean } = {},
): Promise<UniditSyncResult> {
    const res = await syncUniditBinding({
        bindingId,
        ...(options.force !== undefined ? { force: options.force } : {}),
        ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
    })
    await refreshUniditBindingsForDoc().catch(() => undefined)
    return res
}

/** 解除指定绑定并立即更新状态缓存 */
export async function detachRefBinding(
    bindingId: string,
    stripSlotMarkers?: boolean,
): Promise<UniditDetachResult> {
    const res = await detachUniditBinding({
        bindingId,
        ...(stripSlotMarkers !== undefined ? { stripSlotMarkers } : {}),
    })
    if (res?.binding) {
        upsertBindingIntoState(res.binding)
    }
    return res
}

/** 仅供单元测试重置 Unidit 绑定响应式状态 */
export function _resetUniditBindingsForTest(): void {
    uniditBindingsState.bindingsById = {}
    uniditBindingsState.nodeDirectBindingId = {}
    uniditBindingsState.nodeBindingIds = {}
    uniditBindingsState.clustersByRoot = {}
    uniditBindingsState.nodeClusterRoot = {}
    uniditBindingsState.lastUpdatedAt = 0
    uniditBindingsState.loading = false
    uniditBindingsState.error = null
}
