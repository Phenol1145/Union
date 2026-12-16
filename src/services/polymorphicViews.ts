import { ref } from 'vue'
import type { MindMapDocument, MindMapNode, NodeData, PointerRefSpec, PolymorphicProjection } from '@/types'
import {
    bakeProductRpc,
    getProductInfoRpc,
    listPointerProjectionsRpc,
    projectPointerRpc,
    type AvailableProjectionsResult,
    type PointerProjectionResult,
    type ProductBakeFormat,
    type ProductBakeResult,
    type ProductInfoResult,
} from './gatewayVol'
import {
    bakeProduct as vscodeBakeProduct,
    getProductInfo as vscodeGetProductInfo,
    listPointerProjections as vscodeListPointerProjections,
    projectPointer as vscodeProjectPointer,
    vscodeVol,
} from './vscodeVol'

export type PointerProjectionStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface PointerProjectionState {
    key: string
    pointerId: string
    projection: PolymorphicProjection
    status: PointerProjectionStatus
    result?: PointerProjectionResult
    error?: string
    updatedAt: number
}

export interface BakeDocumentOptions {
    format?: ProductBakeFormat
    outRelPath?: string
    writeManifest?: boolean
    strict?: boolean
    projection?: PolymorphicProjection
    params?: Record<string, unknown>
}

export interface BakePointerOptions {
    projection?: PolymorphicProjection
    params?: Record<string, unknown>
    format?: ProductBakeFormat
    outRelPath?: string
    writeManifest?: boolean
    strict?: boolean
}

/**
 * 响应式多态投影运行时缓存（Transition State 运行时求值结果，绝不写入 .um 文件）
 */
export const projectionCache = ref<Record<string, PointerProjectionState>>({})

const inFlightRequests = new Map<string, Promise<PointerProjectionState | null>>()

function stableSerialize(value: unknown): string {
    if (value === null || value === undefined) return 'null'
    if (typeof value !== 'object') return JSON.stringify(value)
    if (Array.isArray(value)) {
        return `[${value.map(item => stableSerialize(item)).join(',')}]`
    }
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableSerialize(v)}`).join(',')}}`
}

function getTransport() {
    if (vscodeVol.active) {
        return {
            projectPointer: vscodeProjectPointer,
            listPointerProjections: vscodeListPointerProjections,
            getProductInfo: vscodeGetProductInfo,
            bakeProduct: vscodeBakeProduct,
        }
    }
    return {
        projectPointer: projectPointerRpc,
        listPointerProjections: listPointerProjectionsRpc,
        getProductInfo: getProductInfoRpc,
        bakeProduct: bakeProductRpc,
    }
}

/** 判定节点是否为多态指针引用节点（Transition State） */
export function isPointerRefNode(node: MindMapNode | null | undefined): boolean {
    const ptr = node?.data?.pointerRef
    return Boolean(ptr && typeof ptr.pointerId === 'string' && ptr.pointerId.trim().length > 0)
}

/** 生成指针投影缓存键（pointerId + projection + 稳定序列化参数） */
export function getProjectionCacheKey(spec: PointerRefSpec): string {
    const pointerId = String(spec.pointerId ?? '').trim()
    const projection = spec.projection || 'card'
    const paramsKey = spec.params && Object.keys(spec.params).length > 0 ? stableSerialize(spec.params) : ''
    return paramsKey ? `${pointerId}::${projection}::${paramsKey}` : `${pointerId}::${projection}`
}

/** 读取节点当前缓存的多态投影状态（纯只读） */
export function getNodeProjectionState(node: MindMapNode | null | undefined): PointerProjectionState | undefined {
    if (!node || !isPointerRefNode(node)) return undefined
    const key = getProjectionCacheKey(node.data!.pointerRef!)
    return projectionCache.value[key]
}

/**
 * 解析并缓存节点的多态指针投影。
 * 绝不回写渲染载荷到 node / .um 文档中，仅写入响应式运行时缓存 `projectionCache`。
 */
export async function ensureNodeProjection(
    node: MindMapNode | null | undefined,
    force = false,
): Promise<PointerProjectionState | null> {
    if (!node || !isPointerRefNode(node)) return null
    const spec = node.data!.pointerRef!
    const pointerId = spec.pointerId.trim()
    const projection = spec.projection || 'card'
    const key = getProjectionCacheKey(spec)

    const existing = projectionCache.value[key]
    if (!force && existing?.status === 'ready' && existing.result) {
        return existing
    }

    if (!force) {
        const activeReq = inFlightRequests.get(key)
        if (activeReq) return activeReq
    }

    let requestPromise: Promise<PointerProjectionState | null> | null = null
    requestPromise = (async (): Promise<PointerProjectionState | null> => {
        projectionCache.value = {
            ...projectionCache.value,
            [key]: {
                key,
                pointerId,
                projection,
                status: 'loading',
                result: existing?.result,
                updatedAt: Date.now(),
            },
        }
        try {
            const result = await getTransport().projectPointer(pointerId, projection, spec.params)
            const nextState: PointerProjectionState = {
                key,
                pointerId,
                projection,
                status: 'ready',
                result,
                updatedAt: Date.now(),
            }
            projectionCache.value = {
                ...projectionCache.value,
                [key]: nextState,
            }
            return nextState
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            const nextState: PointerProjectionState = {
                key,
                pointerId,
                projection,
                status: 'error',
                result: existing?.result,
                error: message,
                updatedAt: Date.now(),
            }
            projectionCache.value = {
                ...projectionCache.value,
                [key]: nextState,
            }
            return nextState
        } finally {
            if (inFlightRequests.get(key) === requestPromise) {
                inFlightRequests.delete(key)
            }
        }
    })()

    inFlightRequests.set(key, requestPromise)
    return requestPromise
}

/** 列出指定 Pointer 可用的投影模态 */
export async function listPointerProjections(idOrAlias: string): Promise<AvailableProjectionsResult> {
    return getTransport().listPointerProjections(idOrAlias)
}

/**
 * 切换节点的投影模态（Transition State）：
 * 仅变更 `pointerRef.projection` 字段，不触碰底层 Material 与节点文本。
 */
export function switchNodeProjection(
    node: MindMapNode,
    nextProjection: PolymorphicProjection,
    updateFn?: (nodeId: string, data: Partial<NodeData>) => void,
): PointerRefSpec | null {
    if (!isPointerRefNode(node)) return null
    const current = node.data!.pointerRef!
    const nextSpec: PointerRefSpec = {
        ...current,
        projection: nextProjection,
    }
    if (updateFn) {
        updateFn(node.id, { pointerRef: nextSpec })
    }
    return nextSpec
}

/** 查询当前 productRoot 目录与产物计数 */
export async function getProductInfo(): Promise<ProductInfoResult> {
    return getTransport().getProductInfo()
}

/** 将整份 MindMapDocument（含动态 pointerRef）固化导出到 productRoot */
export async function bakeDocumentToProduct(
    doc: MindMapDocument,
    options: BakeDocumentOptions = {},
): Promise<ProductBakeResult> {
    const cleanDoc = JSON.parse(JSON.stringify(doc)) as Record<string, unknown>
    return getTransport().bakeProduct({
        targetType: 'unimap_doc',
        document: cleanDoc,
        ...(options.format !== undefined ? { format: options.format } : {}),
        ...(options.outRelPath !== undefined ? { outRelPath: options.outRelPath } : {}),
        ...(options.writeManifest !== undefined ? { writeManifest: options.writeManifest } : {}),
        ...(options.strict !== undefined ? { strict: options.strict } : {}),
        ...(options.projection !== undefined ? { projection: options.projection } : {}),
        ...(options.params !== undefined ? { params: options.params } : {}),
    })
}

/** 将单个 Pointer 固化导出到 productRoot */
export async function bakePointerToProduct(
    pointerId: string,
    options: BakePointerOptions = {},
): Promise<ProductBakeResult> {
    const cleanId = String(pointerId ?? '').trim()
    if (!cleanId) {
        throw new Error('Pointer ID 或别名不能为空')
    }
    return getTransport().bakeProduct({
        targetType: 'pointer',
        idOrAlias: cleanId,
        ...(options.projection !== undefined ? { projection: options.projection } : {}),
        ...(options.params !== undefined ? { params: options.params } : {}),
        ...(options.format !== undefined ? { format: options.format } : {}),
        ...(options.outRelPath !== undefined ? { outRelPath: options.outRelPath } : {}),
        ...(options.writeManifest !== undefined ? { writeManifest: options.writeManifest } : {}),
        ...(options.strict !== undefined ? { strict: options.strict } : {}),
    })
}

/** 仅供单元测试重置响应式投影缓存 */
export function _resetPolymorphicViewsForTest(): void {
    projectionCache.value = {}
    inFlightRequests.clear()
}
