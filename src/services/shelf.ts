import { reactive } from 'vue'
import { clusterKey, clusterRootOf } from './clusters'
import {
    fromMapNode,
    fromMapTree,
    isUniPointer,
    type UniPointer,
} from '@uni/unidataset/pointer'
import {
    isUniditRpcAvailable,
    isUniditRpcUnavailableError,
    uniditClearShelf,
    uniditListShelf,
    uniditPinShelf,
    uniditRemoveShelf,
    uniditStageShelf,
    type UniditShelfItem,
} from './uniditBindings'
import { getCurrentEditorFilePath } from './vscodeVol'

/**
 * 节点缓存栏（shelf）
 *
 * 批量建立 vault 引用的工作流：布局模式按 y 把节点（可跨导图）收集进
 * 左侧缓存栏，之后选中目标节点依次按 p —— 引用即“实时更新的复制”。
 * 活跃项制：p/P/r 操作后保持当前槽位，用 [ / ] 手动切换。
 *
 * 槽位身份按 cluster 去重：同一绑定 cluster 内的任意成员共用一个槽位
 * （内容是同步的，重复占位没有意义）；非 cluster 节点按节点身份去重。
 *
 * 通用指针（UniPointer）：槽位可携带完整通用指针（数据表单元格/文献
 * 摘录/代码切片/文档活块等多元目标）；旧数据（localStorage 里无
 * pointer 字段的历史槽位）继续按 legacy { id, text, docName, scope } 兼容工作。
 */

export type ShelfScope = 'node' | 'tree'

export interface ShelfItem {
    id: string
    docId: string
    nodeId: string
    docName: string
    text: string
    /** node：单节点绑定（默认）；tree：整棵子树绑定，一个槽位 */
    scope?: ShelfScope
    /** tree 槽位在入栏时的节点数（用于展示；绑定时以实际源树为准） */
    nodeCount?: number
    /** 通用指针：新槽位默认携带（含快照/锚点）；legacy 槽位无此字段 */
    pointer?: UniPointer
    /** 对应 UniEngine Sidecar unidit_shelf 记录 ID（跨重启/跨端同步用） */
    serverShelfId?: string
}

export const pinnedShelfState = reactive<{
    items: UniditShelfItem[]
    loading: boolean
    error: string | null
}>({
    items: [],
    loading: false,
    error: null,
})

export interface ShelfAddResult {
    item: ShelfItem
    created: boolean
    /** 命中已有槽位时的原因：同一节点 / 同一 cluster */
    reused?: 'node' | 'cluster'
}

/** 槽位身份：单节点按 cluster 根去重；树槽位按根节点去重（子树结构是本地的） */
export function shelfIdentity(docId: string, nodeId: string, scope: ShelfScope = 'node'): string {
    const base = scope === 'tree'
        ? clusterKey(docId, nodeId)
        : clusterRootOf(docId, nodeId) ?? clusterKey(docId, nodeId)
    return `${base}#${scope}`
}

/**
 * 槽位项身份：通用指针槽位（无导图 docId）按 pointer.uri 去重；
 * 导图槽位沿用 cluster 身份。向后兼容 legacy 槽位（无 pointer）。
 */
function shelfItemIdentity(item: ShelfItem): string {
    if (item.pointer && !item.docId) return `ptr:${item.pointer.uri}`
    return shelfIdentity(item.docId, item.nodeId, item.scope ?? 'node')
}

const STORAGE_KEY = 'onelook:shelf'

function load(): { items: ShelfItem[]; activeIndex: number; visible: boolean } {
    try {
        const raw = localStorage.getItem(STORAGE_KEY)
        if (!raw) return { items: [], activeIndex: 0, visible: true }
        const parsed = JSON.parse(raw)
        return {
            items: Array.isArray(parsed.items)
                ? parsed.items.filter((item: unknown) => !!item && typeof item === 'object')
                    // 通用指针字段做守卫归一：非法 pointer 丢弃，legacy 字段原样保留
                    .map((item: ShelfItem) => isUniPointer(item.pointer) ? item : { ...item, pointer: undefined })
                : [],
            activeIndex: Number.isFinite(parsed.activeIndex) ? parsed.activeIndex : 0,
            visible: parsed.visible !== false,
        }
    } catch {
        return { items: [], activeIndex: 0, visible: true }
    }
}

export const shelf = reactive(load())

let persistTimer: ReturnType<typeof setTimeout> | null = null

function persist() {
    if (persistTimer) return
    persistTimer = setTimeout(() => {
        persistTimer = null
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(STORAGE_KEY, JSON.stringify({
                    items: shelf.items,
                    activeIndex: shelf.activeIndex,
                    visible: shelf.visible,
                }))
            }
        } catch {
            // ignore
        }
    }, 50)
}

export function addToShelf(
    docId: string,
    nodeId: string,
    docName: string,
    text: string,
    options: {
        scope?: ShelfScope
        nodeCount?: number
        pointer?: UniPointer
        relPath?: string | null
        pointerId?: string | null
        stageToServer?: boolean
    } = {},
): ShelfAddResult {
    const scope = options.scope ?? 'node'
    const identity = shelfIdentity(docId, nodeId, scope)
    const existingIndex = shelf.items.findIndex(i => shelfItemIdentity(i) === identity)
    if (existingIndex >= 0) {
        const existing = shelf.items[existingIndex]
        // 树可能新增/删除了子节点；重复选择时刷新展示信息
        if (scope === 'tree') {
            existing.text = (text || '').split('\n')[0].slice(0, 60) || '（空节点）'
            existing.docName = docName
            existing.nodeCount = options.nodeCount ?? existing.nodeCount
        }
        if (options.pointer && isUniPointer(options.pointer)) existing.pointer = options.pointer
        shelf.activeIndex = existingIndex
        persist()
        if (options.stageToServer !== false) {
            void stageShelfItemToServer(existing, {
                relPath: options.relPath,
                pointerId: options.pointerId,
                previewText: text,
            })
        }
        const sameNode = existing.docId === docId && existing.nodeId === nodeId
        return { item: existing, created: false, reused: sameNode ? 'node' : 'cluster' }
    }
    const item: ShelfItem = {
        id: crypto.randomUUID(),
        docId,
        nodeId,
        docName,
        text: (text || '').split('\n')[0].slice(0, 60) || '（空节点）',
        scope,
        nodeCount: scope === 'tree' ? options.nodeCount : undefined,
        // 通用指针：显式传入优先；否则按导图节点/子树自动构造
        pointer: options.pointer && isUniPointer(options.pointer)
            ? options.pointer
            : scope === 'tree'
                ? fromMapTree(docId, nodeId, docName, text, options.nodeCount ?? 0)
                : fromMapNode(docId, nodeId, docName, text),
    }
    shelf.items.push(item)
    shelf.activeIndex = shelf.items.length - 1
    persist()
    if (options.stageToServer !== false) {
        void stageShelfItemToServer(item, {
            relPath: options.relPath,
            pointerId: options.pointerId,
            previewText: text,
        })
    }
    return { item, created: true }
}

/**
 * 收集通用指针入栏：数据表单元格/文献摘录/代码切片/文档活块等
 * 非 Uniimap 来源的通用槽位（按 pointer.uri 去重）。
 */
export function addPointerToShelf(pointer: UniPointer): ShelfAddResult {
    if (!isUniPointer(pointer)) throw new Error('addPointerToShelf: invalid UniPointer')
    const identity = `ptr:${pointer.uri}`
    const existingIndex = shelf.items.findIndex(i => shelfItemIdentity(i) === identity)
    if (existingIndex >= 0) {
        const existing = shelf.items[existingIndex]
        existing.text = pointer.title.split('\n')[0].slice(0, 60) || existing.text
        existing.docName = pointer.containerName
        existing.pointer = pointer
        shelf.activeIndex = existingIndex
        persist()
        return { item: existing, created: false, reused: 'node' }
    }
    const item: ShelfItem = {
        id: crypto.randomUUID(),
        docId: pointer.containerId ?? '',
        nodeId: pointer.anchor?.nodeId ?? '',
        docName: pointer.containerName,
        text: pointer.title.split('\n')[0].slice(0, 60) || '（空块）',
        scope: 'node',
        pointer,
    }
    shelf.items.push(item)
    shelf.activeIndex = shelf.items.length - 1
    persist()
    return { item, created: true }
}

/**
 * 收敛已有槽位：cluster 合并（或历史版本留下的重复项）后，
 * 同一身份只保留最后加入的一项。返回移除的槽位数。
 */
export function dedupeShelfByCluster(): number {
    if (shelf.items.length < 2) return 0

    const active = shelf.items[shelf.activeIndex]
    const activeIdentity = active ? shelfItemIdentity(active) : null

    // 最后加入者为该身份的代表槽位，保留其原始位置
    const lastIndex = new Map<string, number>()
    shelf.items.forEach((item, index) => {
        lastIndex.set(shelfItemIdentity(item), index)
    })
    const kept = shelf.items.filter((item, index) => {
        return lastIndex.get(shelfItemIdentity(item)) === index
    })
    const removed = shelf.items.length - kept.length
    if (removed === 0) return 0

    shelf.items = kept
    const nextActive = activeIdentity
        ? kept.findIndex(item => shelfItemIdentity(item) === activeIdentity)
        : -1
    shelf.activeIndex = nextActive >= 0
        ? nextActive
        : Math.min(shelf.activeIndex, Math.max(0, kept.length - 1))
    persist()
    return removed
}

export function removeFromShelf(index: number) {
    const [removed] = shelf.items.splice(index, 1)
    if (shelf.activeIndex >= shelf.items.length) {
        shelf.activeIndex = Math.max(0, shelf.items.length - 1)
    }
    persist()
    if (
        removed?.serverShelfId &&
        isUniditRpcAvailable() &&
        !pinnedShelfState.items.some(p => p.id === removed.serverShelfId)
    ) {
        void uniditRemoveShelf({ id: removed.serverShelfId }).catch(() => undefined)
    }
}

export function clearShelf() {
    shelf.items = []
    shelf.activeIndex = 0
    persist()
    if (isUniditRpcAvailable()) {
        void uniditClearShelf({ tier: 'current' }).catch(() => undefined)
    }
}

export function setActive(index: number) {
    if (index >= 0 && index < shelf.items.length) {
        shelf.activeIndex = index
        persist()
    }
}

export function activeShelfItem(): ShelfItem | null {
    return shelf.items[shelf.activeIndex] ?? null
}

/** 键盘切换活跃槽位（循环），返回切换后的项 */
export function stepShelf(delta: number): ShelfItem | null {
    if (shelf.items.length === 0) return null
    const count = shelf.items.length
    shelf.activeIndex = ((shelf.activeIndex + delta) % count + count) % count
    persist()
    return shelf.items[shelf.activeIndex] ?? null
}

export function toggleShelf() {
    shelf.visible = !shelf.visible
    persist()
}

// ---------- Unidit Server Two-Tier Shelf Sync ----------

function buildStageInputForShelfItem(
    item: ShelfItem,
    opts?: { relPath?: string | null; pointerId?: string | null; previewText?: string },
) {
    const scope: ShelfScope = item.scope === 'tree' ? 'tree' : 'node'
    const kind = scope === 'tree'
        ? 'unimap.tree'
        : item.pointer && !item.docId
            ? `unimap.${item.pointer.kind}`
            : 'unimap.node'
    const relPath = opts?.relPath ?? (item.docId ? getCurrentEditorFilePath(item.docId) : null)
    return {
        tier: 'current' as const,
        kind,
        label: item.text || '（空节点）',
        ...(opts?.pointerId ? { pointerId: opts.pointerId } : {}),
        ...(item.docId ? { docId: item.docId } : {}),
        ...(item.docName ? { docName: item.docName } : {}),
        ...(item.nodeId ? { nodeId: item.nodeId } : {}),
        ...(relPath ? { relPath } : {}),
        scope,
        ...(scope === 'tree' && typeof item.nodeCount === 'number' ? { nodeCount: item.nodeCount } : {}),
        previewText: opts?.previewText ?? item.text,
        ...(item.pointer ? { meta: { pointerUri: item.pointer.uri, pointerKind: item.pointer.kind } } : {}),
    }
}

/** 异步将当前缓存条目同步至 UniEngine Unidit Sidecar（tier: 'current'），绝不阻塞 UI */
export async function stageShelfItemToServer(
    item: ShelfItem,
    opts?: { relPath?: string | null; pointerId?: string | null; previewText?: string },
): Promise<UniditShelfItem | null> {
    if (!isUniditRpcAvailable()) return null
    try {
        const res = await uniditStageShelf(buildStageInputForShelfItem(item, opts))
        if (res?.item?.id) {
            const target = shelf.items.find(i => i.id === item.id) ?? item
            target.serverShelfId = res.item.id
            persist()
            return res.item
        }
        return null
    } catch (err) {
        if (!isUniditRpcUnavailableError(err)) {
            console.warn('[shelf] 同步至 Unidit Sidecar 失败:', err)
        }
        return null
    }
}

/** 从 UniEngine Server 刷新长期固定（pinned）缓存列表 */
export async function refreshPinnedShelfItems(): Promise<UniditShelfItem[]> {
    if (!isUniditRpcAvailable()) return pinnedShelfState.items
    pinnedShelfState.loading = true
    try {
        const items = await uniditListShelf({ tier: 'pinned' })
        pinnedShelfState.items = Array.isArray(items) ? items : []
        pinnedShelfState.error = null
        return pinnedShelfState.items
    } catch (err) {
        if (!isUniditRpcUnavailableError(err)) {
            pinnedShelfState.error = err instanceof Error ? err.message : String(err)
        }
        return pinnedShelfState.items
    } finally {
        pinnedShelfState.loading = false
    }
}

/** 从 UniEngine Server 回填 current 层级缓存（合并 serverShelfId 并补全外部暂存项） */
export async function hydrateCurrentShelfFromServer(): Promise<ShelfItem[]> {
    if (!isUniditRpcAvailable()) return shelf.items
    try {
        const serverItems = await uniditListShelf({ tier: 'current' })
        if (!Array.isArray(serverItems)) return shelf.items
        for (const srv of serverItems) {
            if (!srv || typeof srv !== 'object') continue
            if (srv.docId && srv.nodeId) {
                const identity = shelfIdentity(srv.docId, srv.nodeId, srv.scope === 'tree' ? 'tree' : 'node')
                const existing = shelf.items.find(i => shelfItemIdentity(i) === identity)
                if (existing) {
                    existing.serverShelfId = srv.id
                    continue
                }
                const res = addToShelf(
                    srv.docId,
                    srv.nodeId,
                    srv.docName ?? srv.relPath ?? 'Unimap',
                    srv.label || srv.previewText || '（空节点）',
                    {
                        scope: srv.scope === 'tree' ? 'tree' : 'node',
                        nodeCount: srv.nodeCount ?? undefined,
                        stageToServer: false,
                    },
                )
                res.item.serverShelfId = srv.id
            }
        }
        persist()
        return shelf.items
    } catch (err) {
        if (!isUniditRpcUnavailableError(err)) {
            console.warn('[shelf] 回填 Unidit current 缓存失败:', err)
        }
        return shelf.items
    }
}

/** 将当前缓存槽位中的指定项固定至 Unidit 长期缓存（tier: 'pinned'） */
export async function pinShelfItemToUnidit(index: number): Promise<UniditShelfItem | null> {
    const item = shelf.items[index]
    if (!item || !isUniditRpcAvailable()) return null

    let serverId = item.serverShelfId
    if (!serverId) {
        const staged = await uniditStageShelf(buildStageInputForShelfItem(item))
        serverId = staged.item.id
        item.serverShelfId = serverId
        persist()
    }
    const pinnedRes = await uniditPinShelf({ id: serverId, pinned: true })
    await refreshPinnedShelfItems()
    return pinnedRes.item
}

/** 取消固定 Unidit 长期缓存项（降回 current 层并刷新 pinnedShelfState） */
export async function unpinFromUniditShelf(id: string): Promise<UniditShelfItem | null> {
    const cleanId = String(id ?? '').trim()
    if (!cleanId || !isUniditRpcAvailable()) return null
    const res = await uniditPinShelf({ id: cleanId, pinned: false })
    await refreshPinnedShelfItems()
    return res.item
}

/** 从 Unidit 长期缓存中彻底删除指定项 */
export async function removeFromUniditPinnedShelf(id: string): Promise<boolean> {
    const cleanId = String(id ?? '').trim()
    if (!cleanId || !isUniditRpcAvailable()) return false
    const res = await uniditRemoveShelf({ id: cleanId })
    await refreshPinnedShelfItems()
    return Boolean(res?.removed)
}

function asNonEmptyStr(v: unknown): string {
    return typeof v === 'string' && v.trim().length > 0 ? v.trim() : ''
}

/**
 * 激活外部或长期固定的缓存项到当前缓存槽位（立即置于 activeIndex 供 p / P / r 绑定）。
 * 支持传入：pinned 条目 ID、UniditShelfItem、{ item: UniditShelfItem } 或通用指针载体。
 */
export function activateExternalShelfItem(payload: unknown): ShelfAddResult | null {
    let raw: unknown = payload
    if (typeof raw === 'string') {
        raw = pinnedShelfState.items.find(i => i.id === raw) ?? null
    } else if (raw && typeof raw === 'object' && 'item' in raw && (raw as { item?: unknown }).item) {
        raw = (raw as { item: unknown }).item
    }
    if (!raw || typeof raw !== 'object') return null

    const obj = raw as Record<string, unknown>
    if (isUniPointer(obj.pointer) && !asNonEmptyStr(obj.docId)) {
        const res = addPointerToShelf(obj.pointer)
        const sid = asNonEmptyStr(obj.serverShelfId) || asNonEmptyStr(obj.id)
        if (sid) {
            res.item.serverShelfId = sid
            persist()
        }
        return res
    }

    const docId = asNonEmptyStr(obj.docId) || asNonEmptyStr(obj.documentId)
    const nodeId = asNonEmptyStr(obj.nodeId)
    const docName = asNonEmptyStr(obj.docName) || asNonEmptyStr(obj.relPath) || 'Unidit'
    const text = asNonEmptyStr(obj.text) || asNonEmptyStr(obj.label) || asNonEmptyStr(obj.previewText) || '（空节点）'
    const scope: ShelfScope = obj.scope === 'tree' || obj.kind === 'unimap.tree' ? 'tree' : 'node'
    const nodeCount = typeof obj.nodeCount === 'number' && Number.isFinite(obj.nodeCount)
        ? Math.trunc(obj.nodeCount)
        : undefined
    const serverShelfId = asNonEmptyStr(obj.serverShelfId)
        || (asNonEmptyStr(obj.id).startsWith('shelf_') || obj.tier === 'current' || obj.tier === 'pinned'
            ? asNonEmptyStr(obj.id)
            : '')

    if (docId && nodeId) {
        const result = addToShelf(docId, nodeId, docName, text, {
            scope,
            nodeCount,
            stageToServer: !serverShelfId,
        })
        if (serverShelfId) {
            result.item.serverShelfId = serverShelfId
            persist()
        }
        return result
    }

    const existingIdx = serverShelfId
        ? shelf.items.findIndex(i => i.serverShelfId === serverShelfId)
        : shelf.items.findIndex(i => i.text === text && i.docName === docName && !i.docId)
    if (existingIdx >= 0) {
        shelf.activeIndex = existingIdx
        persist()
        return { item: shelf.items[existingIdx], created: false, reused: 'node' }
    }

    const fallbackItem: ShelfItem = {
        id: crypto.randomUUID(),
        docId: '',
        nodeId: '',
        docName,
        text: text.split('\n')[0].slice(0, 60) || '（空节点）',
        scope,
        nodeCount: scope === 'tree' ? nodeCount : undefined,
        ...(serverShelfId ? { serverShelfId } : {}),
    }
    shelf.items.push(fallbackItem)
    shelf.activeIndex = shelf.items.length - 1
    persist()
    return { item: fallbackItem, created: true }
}

/** 仅供单元测试重置长期固定缓存状态 */
export function _resetPinnedShelfForTest(): void {
    pinnedShelfState.items = []
    pinnedShelfState.loading = false
    pinnedShelfState.error = null
}
