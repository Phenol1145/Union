import type { MindMapDocument, MindMapNode, NodeData } from '@/types'
import { isMindMapDocument } from '@/types'
import { documentService } from './db'
import { applyClusterState, computeClusterGroups } from './clusters'
import { gatewayVol } from './gatewayVol'
import {
    detachRefBinding,
    getNodeBindingInfo,
    isUniditRpcAvailable,
    isUniditRpcUnavailableError,
    propagateUnimapBindings,
    refreshUniditBindingsForDoc,
    setRefBindingPolicy,
    syncRefBinding,
    uniditBindingsState,
    type NodeUniditBindingInfo,
    type UniditBindingPolicy,
    type UniditBindingRecord,
    type UniditBindingStatus,
    type UniditClusterGroup,
    type UniditDetachResult,
    type UniditPropagateUnimapResult,
    type UniditSyncResult,
} from './uniditBindings'
import { isInVault, vscodeVol } from './vscodeVol'

export {
    detachRefBinding,
    getNodeBindingInfo,
    refreshUniditBindingsForDoc,
    setRefBindingPolicy,
    syncRefBinding,
    uniditBindingsState,
}
export type {
    NodeUniditBindingInfo,
    UniditBindingPolicy,
    UniditBindingRecord,
    UniditBindingStatus,
    UniditClusterGroup,
    UniditDetachResult,
    UniditPropagateUnimapResult,
    UniditSyncResult,
}

/**
 * 判断当前运行环境与当前文档是否处于有效的 Vault 作用域内
 */
export function isVaultScoped(): boolean {
    return isInVault.value !== false
}

/**
 * vault 引用（节点级共享镜像）
 *
 * 语义：引用节点 x'（data.ref 指向源 (docId, nodeId)）与源节点 x
 * 共享「负载」（text / data / style），双向同步；children/summary/
 * position 等结构信息各自本地，互不继承。
 *
 * 同步策略（挂在 documentService.save 上，单跳、防循环）：
 * - 写穿：保存 X 时，X 内引用节点的负载写回各自的源文档；
 * - 传播：保存 X 时，其它文档中指向 X 节点的引用快照被刷新并回存。
 * 引用节点自身保存负载快照，文档文件保持自包含（源被删后仍可读，
 * 徽标显示已断链）。
 */

export interface NodeRef {
    docId: string
    nodeId: string
    docName?: string
}

export interface Backlink {
    docId: string
    docName: string
    nodeId: string
    nodeText: string
}

// ---------- 引用判定与负载 ----------

export function refOf(node: MindMapNode): NodeRef | null {
    const ref = node.data?.ref
    if (!ref || !ref.docId || !ref.nodeId) return null
    return ref
}

export function isRefNode(node: MindMapNode): boolean {
    return refOf(node) !== null
}

/** 引用同步的负载字段：内容随源走，结构留在本地 */
function copyPayload(source: MindMapNode, target: MindMapNode): boolean {
    let changed = false
    if (source.text !== target.text) {
        target.text = source.text
        changed = true
    }
    const sourceData = source.data ?? {}
    const targetData = (target.data ?? {})
    for (const key of ['note', 'hyperlink', 'image', 'imageWidth', 'imageAspectRatio', 'icon', 'priority', 'progress', 'tags', 'code', 'table'] as const) {
        if (JSON.stringify(sourceData[key]) !== JSON.stringify(targetData[key])) {
            if (sourceData[key] === undefined) delete targetData[key]
            else targetData[key] = sourceData[key] as never
            changed = true
        }
    }
    if (target.data === undefined && Object.keys(targetData).length > 0) target.data = targetData
    if (source.style && JSON.stringify(source.style) !== JSON.stringify(target.style)) {
        target.style = JSON.parse(JSON.stringify(source.style))
        changed = true
    }
    return changed
}

// ---------- 同步钩子（由 db.ts 的 save 调用） ----------

const syncing = new Set<string>()

/** 保存 doc 后执行：cluster 内负载扇出（优先委派服务端 Unidit 权威传播，离线回落本地扇出） */
export async function syncVaultReferences(doc: MindMapDocument): Promise<void> {
    // 防御：流程图文档不参与绑定（调用方已按类型过滤）
    if (!isMindMapDocument(doc)) return
    if (syncing.has(doc.id)) return
    syncing.add(doc.id)
    try {
        const all = await documentService.getAll()
        const docs = all.filter(d => isMindMapDocument(d) && d.id !== doc.id) as MindMapDocument[]
        docs.push(doc) // 以刚保存的副本为准
        applyClusterState(docs)

        if (isUniditRpcAvailable()) {
            try {
                const result = await propagateUnimapBindings({ docId: doc.id })
                if (
                    result.updatedFiles.length > 0 ||
                    result.docNameSyncedFiles.length > 0 ||
                    result.clustersEvaluated > 0
                ) {
                    if (vscodeVol.active) vscodeVol.invalidateIndex()
                    else if (gatewayVol.active) gatewayVol.invalidateIndex()
                    for (const cachedId of Array.from(docMemoryCache.keys())) {
                        if (cachedId !== doc.id) docMemoryCache.delete(cachedId)
                    }
                    if (
                        (result.updatedFiles.length > 0 || result.docNameSyncedFiles.length > 0) &&
                        typeof window !== 'undefined' &&
                        typeof CustomEvent !== 'undefined'
                    ) {
                        window.dispatchEvent(new CustomEvent('onelook:unidit-propagated', { detail: result }))
                    }
                }
                await refreshUniditBindingsForDoc(doc.id).catch(() => undefined)
                return
            } catch (err) {
                if (!isUniditRpcUnavailableError(err)) {
                    console.warn('[vault] Unidit 服务端集群传播失败（不影响本文档保存）', err)
                    return
                }
                console.warn('[vault] Unidit RPC 不可达，回退本地 cluster 扇出', err)
            }
        }

        await fanOutClusters(docs, doc.id)
    } catch (err) {
        console.warn('[vault] 引用同步失败（不影响本文档保存）', err)
    } finally {
        syncing.delete(doc.id)
    }
}

/** 供 UI 启动/切换文档时刷新 cluster 着色与 Unidit 绑定状态 */
export async function refreshClusters(): Promise<void> {
    try {
        const docs = (await documentService.getAll()).filter(d => isMindMapDocument(d)) as MindMapDocument[]
        applyClusterState(docs)
        if (isUniditRpcAvailable()) {
            await refreshUniditBindingsForDoc().catch(() => undefined)
        }
    } catch (err) {
        console.warn('[vault] cluster 刷新失败', err)
    }
}

function nodeAt(docs: MindMapDocument[], key: string): MindMapNode | null {
    const sep = key.lastIndexOf(':')
    if (sep <= 0) return null
    const docId = key.slice(0, sep)
    const nodeId = key.slice(sep + 1)
    const doc = docs.find(d => d.id === docId)
    return doc ? findNodeIn(doc, nodeId) : null
}

function payloadSignature(node: MindMapNode): string {
    const data = node.data ?? {}
    return JSON.stringify([
        node.text,
        data.note, data.hyperlink, data.image, data.imageWidth, data.imageAspectRatio,
        data.icon, data.priority, data.progress, data.tags, data.code, data.table,
        node.style,
    ])
}

/**
 * 在作者的 cluster 内选权威节点：
 * - 作者文档内该分量只有 1 个成员 → 它；
 * - 多个成员（同文档自引用）→ 选「与其它成员不同」的那个（被编辑的一方）；
 *   都相同/都不同时优先非引用节点（原始源）。
 */
function pickAuthoritative(members: string[], authorDocId: string, docs: MindMapDocument[]): string | null {
    const inAuthor = members.filter(m => m.startsWith(`${authorDocId}:`))
    if (inAuthor.length === 0) return null
    if (inAuthor.length === 1) return inAuthor[0]

    const nodes = inAuthor.map(k => nodeAt(docs, k))
    const sigs = nodes.map(n => (n ? payloadSignature(n) : ''))
    for (let i = 0; i < nodes.length; i++) {
        if (!nodes[i]) continue
        const sameAsMe = sigs.filter((sig, j) => j !== i && sig === sigs[i]).length
        if (sameAsMe === 0 && new Set(sigs).size > 1) return inAuthor[i]
    }
    const nonRefIndex = nodes.findIndex(n => n && !n.data?.ref)
    return nonRefIndex >= 0 ? inAuthor[nonRefIndex] : inAuthor[0]
}

/** cluster 内扇出：作者成员为权威，其余成员（同/跨文档）全部刷新 */
async function fanOutClusters(docs: MindMapDocument[], authorDocId: string): Promise<void> {
    const groups = computeClusterGroups(docs)
    const dirty = new Set<string>()

    for (const members of groups.values()) {
        if (members.length < 2) continue
        const authorKey = pickAuthoritative(members, authorDocId, docs)
        if (!authorKey) continue
        const author = nodeAt(docs, authorKey)
        if (!author) continue

        for (const memberKey of members) {
            if (memberKey === authorKey) continue
            const target = nodeAt(docs, memberKey)
            if (!target) continue
            if (!copyPayload(author, target)) continue
            const sep = memberKey.lastIndexOf(':')
            dirty.add(memberKey.slice(0, sep))
        }
        // 断链成员保留快照即可（源节点不存在时 nodeAt 返回 null）
    }

    // 文档改名后，所有指向该文档的引用同步显示名（即使负载没变）
    const authorDoc = docs.find(d => d.id === authorDocId)
    if (authorDoc) {
        for (const doc of docs) {
            for (const { node } of collectRefNodes(doc)) {
                const ref = refOf(node)
                if (ref && ref.docId === authorDocId && ref.docName !== authorDoc.name) {
                    ref.docName = authorDoc.name
                    dirty.add(doc.id)
                }
            }
        }
    }

    for (const docId of dirty) {
        const target = docs.find(d => d.id === docId)
        if (!target) continue
        target.updatedAt = Date.now()
        const alreadySyncing = syncing.has(docId)
        if (!alreadySyncing) syncing.add(docId) // 阻断扇出级联
        try {
            await documentService.save(target)
        } finally {
            if (!alreadySyncing) syncing.delete(docId)
        }
    }

    if (dirty.size > 0) applyClusterState(docs)
}

function collectRefNodes(doc: MindMapDocument): Array<{ node: MindMapNode }> {
    const result: Array<{ node: MindMapNode }> = []
    const walk = (node: MindMapNode) => {
        if (isRefNode(node)) result.push({ node })
        node.children.forEach(walk)
    }
    walk(doc.root)
    return result
}

function findNodeIn(doc: MindMapDocument, nodeId: string): MindMapNode | null {
    let found: MindMapNode | null = null
    const walk = (node: MindMapNode) => {
        if (found) return
        if (node.id === nodeId) {
            found = node
            return
        }
        node.children.forEach(walk)
    }
    walk(doc.root)
    return found
}

// ---------- 反向引用 ----------

export async function backlinksOf(docId: string, nodeId: string): Promise<Backlink[]> {
    const result: Backlink[] = []
    const docs = (await documentService.getAll()).filter(d => isMindMapDocument(d)) as MindMapDocument[]
    for (const doc of docs) {
        for (const { node } of collectRefNodes(doc)) {
            const ref = refOf(node)!
            if (ref.docId === docId && ref.nodeId === nodeId) {
                result.push({
                    docId: doc.id,
                    docName: doc.name,
                    nodeId: node.id,
                    nodeText: (node.text || '').split('\n')[0].slice(0, 40) || '（空）',
                })
            }
        }
    }
    return result
}

// ---------- 内存 LRU 缓存池：避免连续切槽或反复绑定时频繁穿透 I/O 读取磁盘 ----------
const docMemoryCache = new Map<string, { doc: MindMapDocument; time: number }>()
const CACHE_TTL_MS = 60000

if (typeof window !== 'undefined') {
    window.addEventListener('onelook:doc-saved', (e) => {
        const detail = (e as CustomEvent<{ id: string; doc: any }>).detail
        if (detail?.id && detail?.doc && isMindMapDocument(detail.doc)) {
            docMemoryCache.set(detail.id, { doc: detail.doc, time: Date.now() })
        }
    })
}

async function getCachedDoc(docId: string): Promise<MindMapDocument | null> {
    const entry = docMemoryCache.get(docId)
    if (entry && Date.now() - entry.time < CACHE_TTL_MS) {
        return entry.doc
    }
    const loaded = await documentService.get(docId)
    if (loaded && isMindMapDocument(loaded)) {
        if (docMemoryCache.size > 50) {
            const oldest = docMemoryCache.keys().next().value
            if (oldest) docMemoryCache.delete(oldest)
        }
        docMemoryCache.set(docId, { doc: loaded, time: Date.now() })
        return loaded
    }
    return null
}

/** 源是否可达（用于徽标断链态判断） */
export async function refAlive(ref: NodeRef): Promise<boolean> {
    const doc = await getCachedDoc(ref.docId)
    if (!doc) return false
    return findNodeIn(doc, ref.nodeId) !== null
}

// ---------- 引用剪贴板（跨会话留存） ----------

const REF_CLIPBOARD_KEY = 'onelook:last-node-ref'

export function copyNodeRef(doc: MindMapDocument, node: MindMapNode): NodeRef {
    if (!isVaultScoped()) {
        throw new Error('当前导图不在 Vault 内部，跨图节点镜像仅在同一 Vault 内部生效')
    }
    const ref: NodeRef = { docId: doc.id, nodeId: node.id, docName: doc.name }
    localStorage.setItem(REF_CLIPBOARD_KEY, JSON.stringify(ref))
    return ref
}

export function pasteNodeRef(): NodeRef | null {
    try {
        const raw = localStorage.getItem(REF_CLIPBOARD_KEY)
        if (!raw) return null
        const ref = JSON.parse(raw) as NodeRef
        if (!ref?.docId || !ref?.nodeId) return null
        return ref
    } catch {
        return null
    }
}

const REF_SNAPSHOT_KEYS = [
    'note', 'hyperlink', 'image', 'imageWidth', 'imageAspectRatio', 'icon',
    'priority', 'progress', 'tags', 'code', 'table',
    // Capture logical structure on creation. Each occurrence follows its own display choice.
    'nodeKind', 'typeId', 'valueType', 'edgeRole', 'targetType', 'math',
] as const

/** 引用节点的负载快照（不含 ref / cellAnchor 等结构字段） */
function snapshotRefData(source: MindMapNode, ref: NodeRef, docName: string): NodeData {
    const data: NodeData = { ref: { ...ref, docName } }
    const payload = source.data
    if (!payload) return data
    for (const key of REF_SNAPSHOT_KEYS) {
        const value = payload[key]
        if (value === undefined) continue
        ;(data as Record<string, unknown>)[key] = JSON.parse(JSON.stringify(value))
    }
    return data
}

/** 创建引用节点（负载快照取自源；children 由调用方/用户本地添加） */
export async function createRefNode(
    ref: NodeRef,
    parentId: string,
): Promise<{ node: MindMapNode; alive: boolean } | null> {
    if (!isVaultScoped()) {
        console.warn('[vault] 当前导图不在 Vault 内部，拦截跨图节点镜像绑定')
        return null
    }
    const sourceDoc = await getCachedDoc(ref.docId)
    if (!sourceDoc) {
        console.warn(`[vault] 目标导图 ${ref.docId} 不在当前 Vault 内部，拦截跨 Vault 绑定`)
        return null
    }
    const source = findNodeIn(sourceDoc, ref.nodeId)
    const docName = sourceDoc.name ?? ref.docName ?? '未知导图'
    const data = source
        ? snapshotRefData(source, ref, docName)
        : { ref: { ...ref, docName } }
    const node: MindMapNode = {
        id: crypto.randomUUID(),
        text: source?.text ?? '（源节点不存在）',
        parentId,
        children: [],
        isExpanded: true,
        data,
        style: source?.style ? JSON.parse(JSON.stringify(source.style)) : undefined,
    }
    return { node, alive: source !== null }
}

export interface CreatedRefTree {
    root: MindMapNode
    count: number
    alive: boolean
}

/**
 * 批量绑定：为源子树里的每个节点各创建一个引用节点，保持父子结构。
 * 负载与结构快照取源树；后续每个引用仍按各自的 cluster 双向同步。
 */
export async function createRefTree(ref: NodeRef, parentId: string): Promise<CreatedRefTree | null> {
    if (!isVaultScoped()) {
        console.warn('[vault] 当前导图不在 Vault 内部，拦截跨图节点子树镜像绑定')
        return null
    }
    const sourceDoc = await getCachedDoc(ref.docId)
    if (!sourceDoc) {
        console.warn(`[vault] 目标导图 ${ref.docId} 不在当前 Vault 内部，拦截跨 Vault 绑定`)
        return null
    }
    const sourceRoot = findNodeIn(sourceDoc, ref.nodeId)
    const docName = sourceDoc.name ?? ref.docName ?? '未知导图'

    if (!sourceRoot) {
        return {
            root: {
                id: crypto.randomUUID(),
                text: '（源节点不存在）',
                parentId,
                children: [],
                isExpanded: true,
                data: { ref: { ...ref, docName } },
            },
            count: 1,
            alive: false,
        }
    }

    let count = 0
    const build = (source: MindMapNode, newParentId: string): MindMapNode => {
        count += 1
        const node: MindMapNode = {
            id: crypto.randomUUID(),
            text: source.text,
            parentId: newParentId,
            children: [],
            isExpanded: true,
            data: snapshotRefData(
                source,
                { docId: ref.docId, nodeId: source.id, docName },
                docName,
            ),
            style: source.style ? JSON.parse(JSON.stringify(source.style)) : undefined,
        }
        node.children = source.children.map(child => build(child, node.id))
        return node
    }

    return { root: build(sourceRoot, parentId), count, alive: true }
}
