import {
    GatewayClientError,
    type AvailableProjectionsResult,
    type DecomposeOptions,
    type DecomposeResult,
    type PointerNode,
    type PointerProjectionResult,
    type PolymorphicProjection,
    type ProductBakeInput,
    type ProductBakeResult,
    type ProductInfoResult,
    type SyncVaultOptions,
    type SyncVaultResult,
    type UniditAnchorMode,
    type UniditAnchorSpec,
    type UniditBindingPolicy,
    type UniditBindingRecord,
    type UniditBindingStatus,
    type UniditCanonicalTypeSlot,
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
    type UniditStageShelfInput,
    type UniditStageShelfResult,
    type UniditSyncInput,
    type UniditSyncResult,
    type UniditTargetSyntax,
    type UniditUpdatePolicyInput,
} from '@uni/gateway-client'
import { gatewayClient } from './gateway'

/**
 * Vault / Dataset / Pointer 远端存储适配层（薄客户端）
 *
 * 全部读写经 GatewayRemoteClient.vault.* / dataset.* / pointer.* / product.* / unidit.* 命名空间抵达 UniGateway；
 * 本地零文件系统操作、零转换算法计算、零 `.unimap/datasets/` 物理路径假设。
 * 路径模型：vault 相对路径（正斜杠）。
 */

export type {
    AvailableProjectionsResult,
    DecomposeOptions,
    DecomposeResult,
    PointerNode,
    PointerProjectionResult,
    PolymorphicProjection,
    ProductBakeInput,
    ProductBakeResult,
    ProductInfoResult,
    SyncVaultOptions,
    SyncVaultResult,
    UniditAnchorMode,
    UniditAnchorSpec,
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
    UniditStageShelfInput,
    UniditStageShelfResult,
    UniditSyncInput,
    UniditSyncResult,
    UniditTargetSyntax,
    UniditUpdatePolicyInput,
}

/** 校验 vault 相对导图路径（拒绝绝对路径 / .. 逃逸 / 非 .um|.olook|.mmd|.mermaid） */
function safeMapPath(file: string): string {
    const raw = String(file ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
    if (!raw) throw new Error('非法文件名: 不能为空')
    if (raw.includes('../') || raw.includes('\u0000')) throw new Error(`非法文件名（路径逃逸）: ${file}`)
    if (!/\.(um|olook|mmd|mermaid)$/i.test(raw)) throw new Error(`非法文件名（非导图扩展名）: ${file}`)
    return raw
}

/** 校验 vault 相对目录路径 */
export function safeDirPath(dir: string): string {
    const raw = String(dir ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
    if (!raw) return ''
    if (raw.includes('../') || raw.includes('\u0000')) throw new Error(`非法目录路径: ${dir}`)
    return raw
}

/** 网关错误 → 用户可读消息 */
export function gatewayErrorMessage(err: unknown): string {
    if (err instanceof GatewayClientError) {
        if (err.code === 'NETWORK_ERROR') {
            return `${err.message}。请确认 UniGateway 已启动（uni server start，或显式配置 unimap.serverUrl）`
        }
        return err.message
    }
    return err instanceof Error ? err.message : String(err)
}

// ---------- 元信息 ----------

export interface VaultSummary {
    serverUrl: string
    vaultName: string
    vaultRoot: string
    mapCount: number
}

export async function readVaultSummary(): Promise<VaultSummary> {
    const c = gatewayClient()
    const info = await c.vault.info()
    return {
        // auto 模式下报告实际绑定的活跃实例地址（诊断与状态栏展示）
        serverUrl: c.currentServerUrl,
        vaultName: info.name,
        vaultRoot: info.root,
        mapCount: info.mapCount,
    }
}

/** 服务端健康检查（activate / 配置变化 / 手动重连） */
export async function pingVault(): Promise<VaultSummary> {
    const c = gatewayClient()
    await c.ping()
    return readVaultSummary()
}

// ---------- 导图文件操作（全部远端） ----------

export async function listMaps(dir?: string): Promise<string[]> {
    return gatewayClient().vault.list({ dir: safeDirPath(dir ?? '') })
}

export async function readMap(file: string): Promise<unknown> {
    return gatewayClient().vault.read({ file: safeMapPath(file) })
}

export async function writeMap(file: string, content: unknown): Promise<string> {
    const target = safeMapPath(file)
    if (typeof content !== 'object' || content === null) throw new Error('非法文件内容')
    const app = (content as { app?: unknown }).app
    if (app !== 'OneLook' && app !== 'Unimap') throw new Error('非法文件内容：非 UniMap 包装')
    await gatewayClient().vault.write({ file: target, document: content })
    return target
}

export async function deleteMap(file: string): Promise<string> {
    const target = safeMapPath(file)
    await gatewayClient().vault.delete({ file: target })
    return target
}

/** 冲突防护「另存副本」：远端生成 .conflict-<时间戳> 副本，返回副本相对路径 */
export async function writeMapCopy(file: string, content: unknown): Promise<string> {
    const target = safeMapPath(file)
    const res = await gatewayClient().vault.writeConflictCopy({ file: target, document: content })
    return res.file
}

export async function renameMap(oldPath: string, newName: string): Promise<string> {
    const cleanName = newName.trim().replace(/\.(um|olook|mmd|mermaid)$/i, '')
    if (!cleanName) throw new Error('文件名不能为空')
    const res = await gatewayClient().vault.rename({ file: safeMapPath(oldPath), newName: cleanName })
    return res.to
}

/** 克隆导图：远端读取 → 唯一副本名 → 远端写入；副本名 `${base}(1)${ext}`、`(2)`… 自动派生 */
export async function duplicateMap(srcPath: string): Promise<string> {
    const src = safeMapPath(srcPath)

    // .mmd / .mermaid：纯 Mermaid 图源 → readText/writeText 原样复制（无 .um 结构包装）
    const mmdMatch = /\.(mmd|mermaid)$/i.exec(src)
    if (mmdMatch) {
        const { text } = await gatewayClient().vault.readText({ file: src })
        const ext = mmdMatch[0].toLowerCase()
        let base = src.slice(0, src.length - ext.length)
        const stripped = base.replace(/\((\d+)\)$/, '')
        if (stripped && stripped !== base) base = stripped
        const existing = new Set<string>()
        try {
            const entries = await gatewayClient().vault.listEntries({ dir: pathOf(src) })
            for (const e of entries) existing.add(e.name)
        } catch {
            // 目录不可达时跳过去重（写入冲突由服务端拒绝）
        }
        let n = 1
        let candidate = `${base}(1)${ext}`
        while (existing.has(candidate.split('/').pop()!)) {
            n += 1
            candidate = `${base}(${n})${ext}`
        }
        await gatewayClient().vault.writeText({ file: candidate, text })
        return candidate
    }

    const wrapper = (await gatewayClient().vault.read({ file: src })) as {
        document?: { name?: string; root?: { text?: string } }
    }
    const ext = src.endsWith('.olook') ? '.olook' : '.um'
    let base = src.slice(0, src.length - ext.length)
    // 剥离尾部已有 (N) 序号：foo(3).um → foo，保证连续派生 foo(1).um、foo(2).um
    const stripped = base.replace(/\((\d+)\)$/, '')
    if (stripped && stripped !== base) base = stripped
    const existing = new Set(await listMaps(pathOf(base)))
    let n = 1
    let candidate = `${base}(1)${ext}`
    while (existing.has(candidate)) {
        n += 1
        candidate = `${base}(${n})${ext}`
    }
    const now = Date.now()
    if (wrapper?.document && typeof wrapper.document === 'object') {
        wrapper.document.name = candidate.slice(candidate.lastIndexOf('/') + 1).replace(/\.(um|olook)$/, '')
        if (wrapper.document.root) wrapper.document.root.text = wrapper.document.name
        ;(wrapper.document as { updatedAt?: number }).updatedAt = now
    }
    ;(wrapper as { modified?: number }).modified = now
    await gatewayClient().vault.write({ file: candidate, document: wrapper })
    return candidate
}

function pathOf(mapPath: string): string {
    const idx = mapPath.lastIndexOf('/')
    return idx >= 0 ? mapPath.slice(0, idx) : ''
}

/** 节点拆分为文件夹与子导图（核心计算在服务端 UniDataEngine 完成） */
export async function splitMapNodeToFolder(
    file: string,
    nodeId: string,
    targetParentDir?: string,
): Promise<{ folderPath: string; createdFiles: string[] }> {
    const res = await gatewayClient().vault.splitToFolder({
        file: safeMapPath(file),
        nodeId,
        targetParentDir: targetParentDir ? safeDirPath(targetParentDir) : undefined,
    })
    return { folderPath: res.folderPath, createdFiles: res.createdFiles }
}

/** 文件夹聚合为导图（核心计算在服务端 UniDataEngine 完成） */
export async function convertFolderToMap(dir: string): Promise<{ file: string; document: unknown }> {
    return gatewayClient().vault.folderToMap({ dir: safeDirPath(dir) })
}

/** 跨目录移动（导图或文件夹） */
export async function moveEntry(path: string, targetDir: string): Promise<string> {
    const res = await gatewayClient().vault.move({ file: safeDirPath(path), targetDir: safeDirPath(targetDir) })
    return res.to
}

// ---------- Dataset 数据集桥接（全部经 Gateway，零物理文件路径假设） ----------

export const DATASET_CATEGORIES = [
    'tables',
    'graphs',
    'docs',
    'code',
    'literature',
    'web',
    'materials',
    'mixed',
] as const

export type DatasetCategory = (typeof DATASET_CATEGORIES)[number]

const DATASET_CATEGORY_SET = new Set<string>(DATASET_CATEGORIES)

/** 规范化数据集分类（支持常见单数别名映射） */
export function normalizeDatasetCategory(raw: unknown): DatasetCategory | null {
    const s = String(raw ?? '').trim().toLowerCase()
    if (DATASET_CATEGORY_SET.has(s)) return s as DatasetCategory
    if (s === 'table') return 'tables'
    if (s === 'graph') return 'graphs'
    if (s === 'doc') return 'docs'
    if (s === 'material') return 'materials'
    return null
}

export async function listDatasets<T = unknown>(category: DatasetCategory): Promise<T[]> {
    const items = await gatewayClient().dataset.list({ category, ...(category === 'tables' && {includeTensor: true}) })
    return Array.isArray(items) ? (items as T[]) : []
}

/**
 * 单项读取数据集：优先走 Phase 5 `dataset.read` 精确读取；
 * 仅当服务端版本较旧返回 `METHOD_NOT_FOUND` 时兼容回退 `dataset.list` 按 id 匹配。
 * 未命中（`NOT_FOUND`）返回 null。
 */
export async function readDataset<T = unknown>(category: DatasetCategory, id: string): Promise<T | null> {
    const cleanId = String(id ?? '').trim()
    if (!cleanId) throw new Error('数据集 ID 不能为空')
    const client = gatewayClient()
    try {
        return (await client.dataset.read({ category, id: cleanId })) as T
    } catch (err) {
        if (err instanceof GatewayClientError) {
            if (err.code === 'NOT_FOUND') return null
            if (err.code !== 'METHOD_NOT_FOUND') throw err
        } else {
            throw err
        }
        const items = await client.dataset.list({ category })
        if (!Array.isArray(items)) return null
        for (const item of items) {
            if (!item || typeof item !== 'object') continue
            const rec = item as { id?: unknown; meta?: { id?: unknown } }
            if (rec.id === cleanId || rec.meta?.id === cleanId) {
                return item as T
            }
        }
        return null
    }
}

export async function saveDataset(category: DatasetCategory, id: string, data: unknown): Promise<{ id: string }> {
    const cleanId = String(id ?? '').trim()
    if (!cleanId) throw new Error('数据集 ID 不能为空')
    return gatewayClient().dataset.save({ category, id: cleanId, data })
}

export async function deleteDataset(category: DatasetCategory, id: string): Promise<{ id: string; deleted: boolean }> {
    const cleanId = String(id ?? '').trim()
    if (!cleanId) throw new Error('数据集 ID 不能为空')
    return gatewayClient().dataset.delete({ category, id: cleanId })
}

// ---------- Pointer / Vault Kernel 对齐 ----------

/** 将当前 Vault 目录与文件树同步对齐至 Pointer Kernel */
export async function syncVaultPointers(options?: SyncVaultOptions): Promise<SyncVaultResult> {
    return gatewayClient().vault.syncPointers(options)
}

/** 解构查阅 Pointer 结构组成（节点 → 子图反抽象） */
export async function decomposePointer(idOrAlias: string, options?: DecomposeOptions): Promise<DecomposeResult> {
    const key = String(idOrAlias ?? '').trim()
    if (!key) throw new Error('Pointer ID 或别名不能为空')
    return gatewayClient().pointer.decompose({ idOrAlias: key, ...(options ?? {}) })
}

/** 反查某 Pointer 被哪些上层复合节点直接复用 */
export async function whereUsedPointer(idOrAlias: string): Promise<PointerNode[]> {
    const key = String(idOrAlias ?? '').trim()
    if (!key) throw new Error('Pointer ID 或别名不能为空')
    return gatewayClient().pointer.whereUsed({ idOrAlias: key })
}

/** 查询某 Pointer 的全部祖先复合节点 */
export async function ancestorsPointer(idOrAlias: string, maxDepth?: number): Promise<PointerNode[]> {
    const key = String(idOrAlias ?? '').trim()
    if (!key) throw new Error('Pointer ID 或别名不能为空')
    return gatewayClient().pointer.ancestors({ idOrAlias: key, ...(maxDepth !== undefined ? { maxDepth } : {}) })
}

// ---------- Polymorphic Projection & Product Export ----------

/** 将指定 Pointer 投影为目标多态视图（只读） */
export async function projectPointer(
    idOrAlias: string,
    projection?: PolymorphicProjection,
    params?: Record<string, unknown>,
): Promise<PointerProjectionResult> {
    const key = String(idOrAlias ?? '').trim()
    if (!key) throw new Error('Pointer ID 或别名不能为空')
    return gatewayClient().pointer.project({
        idOrAlias: key,
        ...(projection !== undefined ? { projection } : {}),
        ...(params !== undefined ? { params } : {}),
    })
}

/** 列出指定 Pointer 可用的多态投影视图 */
export async function listPointerProjections(idOrAlias: string): Promise<AvailableProjectionsResult> {
    const key = String(idOrAlias ?? '').trim()
    if (!key) throw new Error('Pointer ID 或别名不能为空')
    return gatewayClient().pointer.listProjections({ idOrAlias: key })
}

/** 查询当前非纳管产物目录 productRoot 状态 */
export async function getProductInfo(): Promise<ProductInfoResult> {
    return gatewayClient().product.info()
}

/** 将 Pointer 或导图固化导出到 productRoot */
export async function bakeProduct(input: ProductBakeInput): Promise<ProductBakeResult> {
    return gatewayClient().product.bake(input)
}

// ---------- Unidit Sidecar & Cluster 桥接 ----------

export async function uniditListBindings(filter?: UniditListBindingsFilter): Promise<UniditBindingRecord[]> {
    return gatewayClient().unidit.listBindings(filter)
}

export async function uniditListClusters(): Promise<UniditClusterGroup[]> {
    return gatewayClient().unidit.listClusters()
}

export async function uniditPropagateUnimap(
    input?: UniditPropagateUnimapInput,
): Promise<UniditPropagateUnimapResult> {
    return gatewayClient().unidit.propagateUnimap(input)
}

export async function uniditUpdatePolicy(input: UniditUpdatePolicyInput): Promise<UniditBindingRecord> {
    return gatewayClient().unidit.updatePolicy(input)
}

export async function uniditCheckStale(input?: UniditCheckStaleInput): Promise<UniditCheckStaleResult> {
    return gatewayClient().unidit.checkStale(input)
}

export async function uniditSync(input?: UniditSyncInput): Promise<UniditSyncResult> {
    return gatewayClient().unidit.sync(input)
}

export async function uniditDetach(input: UniditDetachInput): Promise<UniditDetachResult> {
    return gatewayClient().unidit.detach(input)
}

export async function uniditListShelf(input?: UniditListShelfInput): Promise<UniditShelfItem[]> {
    return gatewayClient().unidit.listShelf(input)
}

export async function uniditStageShelf(input: UniditStageShelfInput): Promise<UniditStageShelfResult> {
    return gatewayClient().unidit.stageShelf(input)
}

export async function uniditPinShelf(input: UniditPinShelfInput): Promise<UniditPinShelfResult> {
    return gatewayClient().unidit.pinShelf(input)
}

export async function uniditRemoveShelf(input: UniditRemoveShelfInput): Promise<UniditRemoveShelfResult> {
    return gatewayClient().unidit.removeShelf(input)
}

export async function uniditClearShelf(input?: UniditClearShelfInput): Promise<UniditClearShelfResult> {
    return gatewayClient().unidit.clearShelf(input)
}

export interface UnionTypeSlot {
    role: string
    label: string
    targetType?: string
    valueType?: UniditCanonicalTypeSlot['valueType']
    multiplicity?: string
    color?: string
    ankiField?: string
}

export interface UnionTypeSchema {
    id: string
    name: string
    description?: string
    badgeColor?: string
    edgeStyle?: string
    builtin?: boolean
    slots: UnionTypeSlot[]
}

export interface UmtConfigFile {
    kind: 'unimap.types'
    version: 1
    types: UnionTypeSchema[]
    updatedAt?: string
}

export interface UmtGetResult {
    filePath: string
    config: UmtConfigFile
}

export interface NodeTypeCatalogResult {
    types: UnionTypeSchema[]
    source?: 'shared' | 'umt' | 'unidit' | 'builtin'
    filePath?: string
    fallback?: boolean
}

export interface UniditProjectTypeResult {
    filePath?: string
    config?: UmtConfigFile
    projected?: UnionTypeSchema
    [key: string]: unknown
}

export interface UniditExtractTypeResult {
    typeId?: string
    saved?: boolean
    types?: UnionTypeSchema[]
    [key: string]: unknown
}

export const DEFAULT_UMT_RELATIVE_PATH = 'UniMap/node-types.umt'

type RawGatewayCaller = {
    call?: <T>(ns: string, method: string, params?: Record<string, unknown>) => Promise<T>
}

function getRawGatewayCaller(): RawGatewayCaller {
    return gatewayClient() as unknown as RawGatewayCaller
}

function isValidUnionTypeSchema(item: unknown): item is UnionTypeSchema {
    if (!item || typeof item !== 'object') return false
    const rec = item as Record<string, unknown>
    return typeof rec.id === 'string' && rec.id.trim().length > 0 && typeof rec.name === 'string' && Array.isArray(rec.slots)
}

function cloneBuiltinTypes(): UnionTypeSchema[] {
    return BUILTIN_UNION_TYPES.map(t => ({ ...t, slots: t.slots.map(s => ({ ...s })) }))
}

/** 离线或 Gateway 尚未实现 unidit.umt.get / unidit.types.list 时的 4 套内置类型模板 */
export const BUILTIN_UNION_TYPES: readonly UnionTypeSchema[] = [
    {
        id: 'concept',
        name: '概念',
        description: '核心概念的定义、例证与关联网络',
        builtin: true,
        slots: [
            { role: 'definition', label: '定义', targetType: '*', multiplicity: 'one' },
            { role: 'example', label: '例子', targetType: '*', multiplicity: 'many' },
            { role: 'related', label: '关联概念', targetType: 'concept', multiplicity: 'many' },
            { role: 'contrast', label: '对比概念', targetType: 'concept', multiplicity: 'many' },
        ],
    },
    {
        id: 'argument',
        name: '论点',
        description: '主张、论据、反例与结论结构',
        builtin: true,
        slots: [
            { role: 'claim', label: '核心主张', targetType: '*', multiplicity: 'one' },
            { role: 'evidence', label: '论据', targetType: '*', multiplicity: 'many' },
            { role: 'counter', label: '反例', targetType: 'argument', multiplicity: 'many' },
            { role: 'conclusion', label: '结论', targetType: '*', multiplicity: 'one' },
        ],
    },
    {
        id: 'paper-note',
        name: '论文笔记',
        description: '研究问题、方法、发现与局限拆解',
        builtin: true,
        slots: [
            { role: 'problem', label: '研究问题', targetType: '*', multiplicity: 'one' },
            { role: 'method', label: '核心方法', targetType: '*', multiplicity: 'many' },
            { role: 'finding', label: '主要结论', targetType: '*', multiplicity: 'many' },
            { role: 'limitation', label: '局限性', targetType: '*', multiplicity: 'many' },
            { role: 'concept', label: '关键概念', targetType: 'concept', multiplicity: 'many' },
        ],
    },
    {
        id: 'task',
        name: '任务',
        description: '子任务拆解、阻塞项与交付物',
        builtin: true,
        slots: [
            { role: 'subtask', label: '子任务', targetType: 'task', multiplicity: 'many' },
            { role: 'blocker', label: '阻塞项', targetType: '*', multiplicity: 'many' },
            { role: 'deliverable', label: '产出物', targetType: '*', multiplicity: 'many' },
        ],
    },
]

/** 读取（若不存在则自动创建）工作区 `UniMap/node-types.umt` 节点类型配置 */
export async function uniditGetUmt(): Promise<UmtGetResult> {
    const client = getRawGatewayCaller()
    if (typeof client.call !== 'function') {
        throw new Error('当前 Gateway 客户端不支持 unidit.umt.get RPC')
    }
    return client.call<UmtGetResult>('unidit', 'umt.get', {})
}

/** 写回工作区 `UniMap/node-types.umt` 节点类型配置 */
export async function uniditSaveUmt(config: UmtConfigFile): Promise<UmtGetResult> {
    const client = getRawGatewayCaller()
    if (typeof client.call !== 'function') {
        throw new Error('当前 Gateway 客户端不支持 unidit.umt.save RPC')
    }
    return client.call<UmtGetResult>('unidit', 'umt.save', { config })
}

/** 从 UniDit 标准型投影到工作区 `UniMap/node-types.umt` */
export async function uniditProjectTypeToUmt(typeId: string): Promise<UniditProjectTypeResult> {
    const cleanId = String(typeId ?? '').trim()
    if (!cleanId) throw new Error('类型 ID 不能为空')
    const client = getRawGatewayCaller()
    if (typeof client.call !== 'function') {
        throw new Error('当前 Gateway 客户端不支持 unidit.types.project RPC')
    }
    return client.call<UniditProjectTypeResult>('unidit', 'types.project', {
        typeId: cleanId,
        target: 'umt',
        writeToWorkspace: true,
    })
}

/** 从 `UniMap/node-types.umt` 提取类型并保存为 UniDit 标准型（.ud） */
export async function uniditExtractTypeFromUmt(
    typeId?: string,
    filePath: string = DEFAULT_UMT_RELATIVE_PATH,
): Promise<UniditExtractTypeResult> {
    const client = getRawGatewayCaller()
    if (typeof client.call !== 'function') {
        throw new Error('当前 Gateway 客户端不支持 unidit.types.extract RPC')
    }
    const cleanId = typeof typeId === 'string' && typeId.trim() ? typeId.trim() : undefined
    return client.call<UniditExtractTypeResult>('unidit', 'types.extract', {
        source: 'umt',
        filePath,
        ...(cleanId ? { typeId: cleanId } : {}),
        save: true,
    })
}

/** 拉取 UniDit 标准型列表（`unidit.types.list`）；离线或未挂载时回退内置 4 模板 */
export async function uniditListStandardTypes(): Promise<{ types: UnionTypeSchema[]; fallback?: boolean }> {
    try {
        const client = getRawGatewayCaller()
        if (typeof client.call === 'function') {
            const res = await client.call<{ types?: UnionTypeSchema[] }>('unidit', 'types.list', {})
            const valid = Array.isArray(res?.types) ? res.types.filter(isValidUnionTypeSchema) : []
            if (valid.length > 0) {
                return { types: valid }
            }
        }
    } catch {
        // 离线或 RPC 未实现：静默回退内置模板
    }
    return {
        types: cloneBuiltinTypes(),
        fallback: true,
    }
}

/**
 * 加载 UniMap 节点类型目录：
 * 先读取共享目录。旧网关沿用下面的优先级。
 * 1) 优先经 `unidit.umt.get` 读取工作区 `UniMap/node-types.umt`；
 * 2) 若 RPC 尚未挂载或配置为空，回退至 `unidit.types.list`；
 * 3) 若服务端离线，优雅回退至 4 套内置模板（concept / argument / paper-note / task）。
 */
export async function loadNodeTypeCatalog(): Promise<NodeTypeCatalogResult> {
    const client = getRawGatewayCaller()
    if (typeof client.call === 'function') {
        try {
            const editor = await client.call<UmtGetResult>('unidit.editor', 'get', {})
            if (Array.isArray(editor?.config?.types)) {
                return { types: editor.config.types.filter(isValidUnionTypeSchema), source: 'shared', filePath: editor.filePath }
            }
        } catch (error) {
            const code = (error as { code?: string }).code
            if (code && code !== 'METHOD_NOT_FOUND') return { types: cloneBuiltinTypes(), source: 'builtin', fallback: true }
        }
        try {
            const umtRes = await client.call<UmtGetResult>('unidit', 'umt.get', {})
            const umtTypes = Array.isArray(umtRes?.config?.types)
                ? umtRes.config.types.filter(isValidUnionTypeSchema)
                : []
            if (umtTypes.length > 0) {
                return {
                    types: umtTypes,
                    source: 'umt',
                    filePath: typeof umtRes?.filePath === 'string' ? umtRes.filePath : undefined,
                }
            }
        } catch {
            // unidit.umt.get 尚未挂载或暂时不可达：继续尝试 unidit.types.list
        }
        try {
            const listRes = await client.call<{ types?: UnionTypeSchema[] }>('unidit', 'types.list', {})
            const listTypes = Array.isArray(listRes?.types)
                ? listRes.types.filter(isValidUnionTypeSchema)
                : []
            if (listTypes.length > 0) {
                return {
                    types: listTypes,
                    source: 'unidit',
                }
            }
        } catch {
            // 离线或 RPC 未实现：静默回退内置模板
        }
    }
    return {
        types: cloneBuiltinTypes(),
        source: 'builtin',
        fallback: true,
    }
}

/**
 * 拉取 UniMap 节点类型目录（兼容旧调用名，优先读 `UniMap/node-types.umt` → 回退 `unidit.types.list` → 内置 4 模板）。
 */
export function uniditListTypes(): Promise<NodeTypeCatalogResult> {
    return loadNodeTypeCatalog()
}
