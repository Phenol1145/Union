import * as crypto from 'crypto'
import * as vscode from 'vscode'
import { GatewayClientError } from '@uni/gateway-client'
import { gatewayClient } from '../gateway'
import {
    BUILTIN_SYSTEM_TABLES,
    getDatasetFileExtension,
    resolveDatasetDbFileRelPath,
    type SystemTableId,
} from '../systemTablesHelpers'

/**
 * 数据集侧边栏（薄客户端版 · UniData）
 *
 * 全部清单与单项读写经 gateway dataset.* 命名空间抵达 UniGateway
 * （Phase 5 唯一权威真相源：KernelDatasetStore = <vaultRoot>/.unimap/kernels.db +
 * Pointer Kernel `unidataset://<category>/<id>` / `unidataset://folder/<folderId>`；
 * 单项打开/刷新优先走 O(1) `dataset.read`，旧版本服务端平滑降级 `dataset.list` 过滤）。
 * 顶部渲染虚拟文件夹（系统 .sort 索引库 + 用户自建分组），其下为分类节点。
 */

export type DatasetCategory =
    | 'tables'
    | 'graphs'
    | 'excerpts'
    | 'docs'
    | 'code'
    | 'literature'
    | 'web'
    | 'materials'
    | 'mixed'

export const PRIMARY_DB_CATEGORIES: readonly DatasetCategory[] = [
    'tables',
    'graphs',
    'excerpts',
]

export const LEGACY_BUCKET_CATEGORIES: readonly DatasetCategory[] = [
    'literature',
    'web',
    'materials',
    'docs',
    'code',
    'mixed',
]

export const DATASET_CATEGORIES: readonly DatasetCategory[] = [
    'tables',
    'graphs',
    'excerpts',
    'docs',
    'code',
    'literature',
    'web',
    'materials',
    'mixed',
]

export function isDatasetCategory(raw: unknown): raw is DatasetCategory {
    return typeof raw === 'string' && (DATASET_CATEGORIES as readonly string[]).includes(raw)
}

export interface CategoryMeta {
    label: string
    icon: string
    itemIcon: string
}

export const CATEGORY_CONFIG: Record<DatasetCategory, CategoryMeta> = {
    tables: { label: 'TableDB (多维结构化数据表)', icon: 'database', itemIcon: 'table' },
    graphs: { label: 'GraphDB (有向箭图与动力学网络)', icon: 'type-hierarchy', itemIcon: 'type-hierarchy' },
    excerpts: { label: 'Excerpts (摘录与片段)', icon: 'quote', itemIcon: 'quote' },
    docs: { label: 'DocVault (知识文档)', icon: 'file-text', itemIcon: 'file-text' },
    code: { label: 'CodeVault (代码仓切片)', icon: 'code', itemIcon: 'file-code' },
    literature: { label: 'PaperVault (文献论文)', icon: 'book', itemIcon: 'bookmark' },
    web: { label: 'WebVault (网页快照)', icon: 'globe', itemIcon: 'globe' },
    materials: { label: 'MaterialVault (创意素材)', icon: 'file-media', itemIcon: 'file-media' },
    mixed: { label: 'MixedVault (混合库)', icon: 'folder-library', itemIcon: 'folder-library' },
}

// ---------- 远端数据集操作（全部经 gateway dataset.* 命名空间） ----------

/** 数据集 id 提取：顶层 id 兜底 meta.id（Zotero papers 集合等 { meta: { id, title }, payload } 包装载荷） */
export function extractDatasetId(obj: Record<string, unknown>): string {
    return String(obj.id ?? (obj.meta as { id?: unknown } | undefined)?.id ?? '')
}

/** 列出分类下全部数据集（dataset.list 返回完整 JSON 载荷） */
export async function listDatasets(category: DatasetCategory): Promise<Array<Record<string, unknown>>> {
    const items = await gatewayClient().dataset.list({ category })
    if (!Array.isArray(items)) return []
    return items.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
}

/** 最小单项读取与列表接口（便于单元测试注入验证 O(1) read 与旧版服务端降级） */
export interface DatasetReadListApi {
    read?(params: { category: string; id: string; includeTensor?: boolean }): Promise<unknown>
    list(params: { category: string }): Promise<unknown[]>
}

/**
 * O(1) 单项读取优先实现：
 * - 优先调用 `dataset.read({ category, id })` 直读 KernelDatasetStore（kernels.db）；
 * - 服务端返回 `NOT_FOUND` 时直接返回 `undefined`（避免无意义的 O(N) list 扫描）；
 * - 网络/鉴权/超时错误直接向上传播以展示真实连通状态；
 * - 服务端旧版本不支持 `dataset.read`（如 `METHOD_NOT_FOUND`）时平滑降级回退 `dataset.list` 过滤。
 */
export async function loadDatasetFromApi(
    api: DatasetReadListApi,
    category: DatasetCategory,
    id: string,
    includeTensor = false,
): Promise<Record<string, unknown> | undefined> {
    if (typeof api.read === 'function') {
        try {
            const raw = await api.read({ category, id, ...(includeTensor && {includeTensor:true}) })
            if (raw && typeof raw === 'object') {
                return raw as Record<string, unknown>
            }
            return undefined
        } catch (err) {
            const code =
                err instanceof GatewayClientError
                    ? err.code
                    : typeof (err as { code?: unknown } | null)?.code === 'string'
                        ? (err as { code: string }).code
                        : undefined
            if (code === 'NOT_FOUND') {
                return undefined
            }
            if (
                code === 'NETWORK_ERROR' ||
                code === 'TIMEOUT' ||
                code === 'UNAUTHORIZED' ||
                code === 'FORBIDDEN'
            ) {
                throw err
            }
            // 旧版本服务端未实现 dataset.read（METHOD_NOT_FOUND 等）→ 降级回退 dataset.list 过滤
        }
    }

    const rawItems = await api.list({ category })
    if (!Array.isArray(rawItems)) return undefined
    const items = rawItems.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    return items.find(x => extractDatasetId(x) === id)
}

/** 读取单个数据集：优先经 gateway.dataset.read O(1) 读取，旧版服务端降级回退 dataset.list 过滤 */
export async function loadDataset(category: DatasetCategory, id: string): Promise<Record<string, unknown> | undefined> {
    return loadDatasetFromApi(gatewayClient().dataset, category, id)
}

/** 保存数据集（upsert 语义） */
export async function saveDataset(category: DatasetCategory, id: string, data: unknown): Promise<void> {
    await gatewayClient().dataset.save({ category, id, data })
}

/** 删除数据集 */
export async function deleteDataset(category: DatasetCategory, id: string): Promise<boolean> {
    const res = await gatewayClient().dataset.delete({ category, id })
    return res.deleted !== false
}

/** 新建数据集的初始载荷（按分类构造；持久化走远端） */
export function newDatasetPayload(category: DatasetCategory, id: string, name: string): Record<string, unknown> {
    const now = Date.now()
    switch (category) {
        case 'tables':
            // 自带 1×1 空单元格作为起点（Enter 下插行 · Tab 右插列 · Space 编辑）
            return { id, name, columns: [{ id: 'c1', name: 'A' }], rows: [{ id: 'r1', cells: { c1: '' } }], createdAt: now, updatedAt: now }
        case 'graphs':
            return { id, name, nodeTypes: [], edgeTypes: [], nodes: [], edges: [], createdAt: now, updatedAt: now }
        case 'excerpts':
            return { id, name, source: { title: name }, text: '', createdAt: now, updatedAt: now }
        case 'code':
            return { id, name, path: 'src/example.ts', language: 'typescript', startLine: 1, endLine: 1, lines: [], createdAt: now, updatedAt: now }
        case 'literature':
            return { id, name, source: { title: name }, text: '', createdAt: now, updatedAt: now }
        case 'web':
            return { id, name, url: 'https://example.com', title: name, snapshot: '', content: '', extractedText: '', capturedAt: now, tags: ['web'], metadata: {}, createdAt: now, updatedAt: now }
        case 'materials':
            return { id, name, description: '', category: 'default', tags: ['material'], items: [], createdAt: now, updatedAt: now }
        case 'mixed':
            return { id, name, description: '', tags: ['mixed'], items: [], relations: [], createdAt: now, updatedAt: now }
        case 'docs':
        default:
            return { id, name, content: '', createdAt: now, updatedAt: now }
    }
}

/** 同分类内已占用名称集合（name / title 字段兜底） */
async function takenDatasetNames(category: DatasetCategory, excludeId?: string): Promise<Set<string>> {
    const taken = new Set<string>()
    let items: Array<Record<string, unknown>>
    try {
        items = await listDatasets(category)
    } catch {
        return taken
    }
    for (const obj of items) {
        const id = extractDatasetId(obj)
        if (excludeId && id === excludeId) continue
        const name = String(obj.name || obj.title || '')
        if (name) taken.add(name)
    }
    return taken
}

/** 名称冲突时自动派生 name(1)、name(2)… 干净后缀（id 底层仍为 UUID，不受影响） */
export function deriveUniqueDatasetName(desired: string, taken: Set<string>): string {
    if (!taken.has(desired)) return desired
    for (let i = 1; ; i++) {
        const candidate = `${desired}(${i})`
        if (!taken.has(candidate)) return candidate
    }
}

/** 新建数据集项 */
export async function createDatasetItem(
    category: DatasetCategory,
    name: string,
): Promise<{ id: string; name: string; category: DatasetCategory }> {
    const id = crypto.randomUUID()
    const cleanName = name.trim() || `${CATEGORY_CONFIG[category].label} ${id.slice(0, 4)}`
    const uniqueName = deriveUniqueDatasetName(cleanName, await takenDatasetNames(category))
    await saveDataset(category, id, newDatasetPayload(category, id, uniqueName))
    return { id, name: uniqueName, category }
}

/** 重命名数据集 name 字段（远端读改写；重名时自动派生 (1)/(2) 后缀） */
export async function renameDatasetItem(
    category: DatasetCategory,
    id: string,
    newName: string,
): Promise<void> {
    const current = (await loadDataset(category, id)) ?? {}
    const uniqueName = deriveUniqueDatasetName(newName.trim(), await takenDatasetNames(category, id))
    await saveDataset(category, id, {
        ...current,
        id,
        name: uniqueName,
        updatedAt: Date.now(),
    })
}

// ---------- 树节点模型 ----------

export interface DatasetCategoryNode {
    kind: 'category'
    category: DatasetCategory
    label: string
    count: number
}

export interface DatasetItemNode {
    kind: 'item'
    category: DatasetCategory
    id: string
    name: string
    /** 远端标识（category/id） */
    ref: string
    mtime: number
    /** 标记来自旧桶归档（只读检视，不混入主数据库列表） */
    readonlyLegacy?: boolean
}

/** 折叠的旧非数据库桶归档分组（仅当旧桶存在数据项时渲染在底部） */
export interface LegacyArchiveGroupNode {
    kind: 'legacyArchiveGroup'
    count: number
    items: DatasetItemNode[]
}

/** 虚拟文件夹节点（系统 .sort 或用户自建） */
export interface VirtualFolderNode {
    kind: 'virtualFolder'
    id: string
    name: string
    system: boolean
    count: number
}

/** 虚拟文件夹内的数据项引用节点（点击打开对应编辑器） */
export interface VirtualFolderItemNode {
    kind: 'virtualFolderItem'
    folderId: string
    category: DatasetCategory
    id: string
    name: string
    systemFolder: boolean
    mtime: number
}

/** 系统表顶层分组节点（Read-Only + Append） */
export interface SystemTablesGroupNode {
    kind: 'systemTablesGroup'
    count: number
}

/** 单个系统表节点（vault_plugin_mounts / vault_files） */
export interface SystemTableNode {
    kind: 'systemTable'
    tableId: SystemTableId
    name: string
    description: string
    fileRelPath: string
}

export type DatasetNode =
    | SystemTablesGroupNode
    | SystemTableNode
    | DatasetCategoryNode
    | DatasetItemNode
    | LegacyArchiveGroupNode
    | VirtualFolderNode
    | VirtualFolderItemNode

/** 遍历指定分类下的全部数据集项（远端 dataset.list） */
export async function listCategoryItems(category: DatasetCategory): Promise<DatasetItemNode[]> {
    let rawItems: Array<Record<string, unknown>>
    try {
        rawItems = await listDatasets(category)
    } catch {
        return []
    }

    const items: DatasetItemNode[] = []
    for (const obj of rawItems) {
        const id = extractDatasetId(obj) || '(unknown)'
        const meta = (obj.meta && typeof obj.meta === 'object' ? obj.meta : {}) as Record<string, unknown>
        const name = String(obj.name || obj.title || meta.title || meta.name || id)
        const mtime = typeof obj.updatedAt === 'number'
            ? obj.updatedAt
            : (typeof meta.updatedAt === 'number' ? meta.updatedAt : 0)
        items.push({ kind: 'item', category, id, name, ref: `${category}/${id}`, mtime })
    }

    items.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name))
    return items
}

function relativeTime(ms: number): string {
    if (!ms) return ''
    const diff = Date.now() - ms
    if (diff < 60_000) return '刚刚'
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
    if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
    return new Date(ms).toLocaleDateString()
}

export interface SidebarRootDeps {
    listVirtualFolders?: () => Promise<VirtualFolderNode[]>
    listCategory?: (category: DatasetCategory) => Promise<DatasetItemNode[]>
}

/**
 * 收集侧边栏根节点（纯函数可注入依赖，便于单元测试）：
 * 1. 虚拟文件夹 / 视图分组（.sort 索引 & 用户自建 DB 分组）
 * 2. 主数据库分类（TableDB + GraphDB）
 * 3. 旧非数据库桶（literature / web / materials / docs / code / mixed）：
 *    不作为顶层同级分类展示；仅当至少存在 1 条旧桶数据时，在底部追加单个折叠节点
 *    「旧桶归档（已迁至 UniMaterials）」。
 */
export async function collectSidebarRootNodes(deps?: SidebarRootDeps): Promise<DatasetNode[]> {
    const fetchFolders = deps?.listVirtualFolders ?? listVirtualFolderNodes
    const fetchCategory = deps?.listCategory ?? listCategoryItems

    const [folders, primaryResults, legacyResults] = await Promise.all([
        fetchFolders(),
        Promise.all(PRIMARY_DB_CATEGORIES.map(async cat => ({ cat, items: await fetchCategory(cat) }))),
        Promise.all(LEGACY_BUCKET_CATEGORIES.map(async cat => ({ cat, items: await fetchCategory(cat) }))),
    ])

    const nodes: DatasetNode[] = [
        {
            kind: 'systemTablesGroup',
            count: BUILTIN_SYSTEM_TABLES.length,
        },
    ]
    for (const folder of folders) {
        nodes.push(folder)
    }

    for (const { cat, items } of primaryResults) {
        nodes.push({
            kind: 'category',
            category: cat,
            label: CATEGORY_CONFIG[cat].label,
            count: items.length,
        })
    }

    const legacyItems: DatasetItemNode[] = []
    for (const { items } of legacyResults) {
        for (const item of items) {
            legacyItems.push({ ...item, readonlyLegacy: true })
        }
    }
    if (legacyItems.length > 0) {
        nodes.push({
            kind: 'legacyArchiveGroup',
            count: legacyItems.length,
            items: legacyItems,
        })
    }

    return nodes
}

/**
 * 侧边栏「UniData (TableDB & GraphDB)」树视图 Provider：
 * 根层级 = 虚拟文件夹（.sort 索引库 + 用户自建分组）+ TableDB + GraphDB +（按需）折叠旧桶归档。
 */
export class DatasetsView implements vscode.TreeDataProvider<DatasetNode> {
    private readonly _onDidChange = new vscode.EventEmitter<void>()
    readonly onDidChangeTreeData = this._onDidChange.event

    refresh(): void {
        this._onDidChange.fire()
    }

    getTreeItem(element: DatasetNode): vscode.TreeItem {
        if (element.kind === 'systemTablesGroup') {
            const item = new vscode.TreeItem(
                '系统表 (Read-Only + Append)',
                vscode.TreeItemCollapsibleState.Expanded,
            )
            item.description = `(${element.count})`
            item.iconPath = new vscode.ThemeIcon('shield')
            item.contextValue = 'unidataset.systemTablesGroup'
            item.tooltip = '系统表（只读核心列 + 可追加自定义字段）：Vault-插件映射表与全局文件/文件夹表（.ustd）'
            return item
        }

        if (element.kind === 'systemTable') {
            const item = new vscode.TreeItem(element.name, vscode.TreeItemCollapsibleState.None)
            item.description = '.ustd · 只读+追加'
            const sysIcon =
                element.tableId === 'vault_plugin_mounts'
                    ? 'plug'
                    : element.tableId === 'vault_files'
                      ? 'files'
                      : 'table'
            item.iconPath = new vscode.ThemeIcon(sysIcon)
            item.contextValue = 'unidataset.systemTable'
            item.tooltip = `${element.name}\n${element.description}\n源文件: ${element.fileRelPath}\n点击在 UniStorage 工作台打开（核心列只读，支持行内编辑追加字段）`
            item.command = {
                command: 'unistorage.openSystemTable',
                title: '打开系统表',
                arguments: [element],
            }
            return item
        }

        if (element.kind === 'virtualFolder') {
            const item = new vscode.TreeItem(
                element.name,
                element.count > 0
                    ? vscode.TreeItemCollapsibleState.Expanded
                    : vscode.TreeItemCollapsibleState.Collapsed,
            )
            item.iconPath = new vscode.ThemeIcon(element.system ? 'archive' : 'symbol-folder')
            item.description = element.system ? 'Vault 索引库' : element.count > 0 ? `(${element.count})` : ''
            item.contextValue = element.system ? 'unidataset.sortFolder' : 'unidataset.virtualFolder'
            item.tooltip = element.system
                ? `${element.name}（系统虚拟文件夹：与 Vault 同名的 TableDB + GraphDB 索引，共 ${element.count} 项）`
                : `${element.name}（虚拟文件夹，共 ${element.count} 项）`
            return item
        }

        if (element.kind === 'virtualFolderItem') {
            const meta = CATEGORY_CONFIG[element.category]
            const ext = getDatasetFileExtension(element.category)
            const fileRelPath = resolveDatasetDbFileRelPath(element.category, element.id)
            const rel = relativeTime(element.mtime)
            const item = new vscode.TreeItem(element.name, vscode.TreeItemCollapsibleState.None)
            item.description = ext ? (rel ? `${ext} · ${rel}` : ext) : rel
            item.tooltip = [
                element.name,
                `分类: ${meta.label} (${element.category})`,
                ext ? `格式: ${ext}` : null,
                fileRelPath ? `源文件: ${fileRelPath}` : null,
                `ID: ${element.id}`,
            ].filter(Boolean).join('\n')
            item.iconPath = new vscode.ThemeIcon(meta.itemIcon)
            item.contextValue = 'unidataset.virtualFolderItem'
            item.command = {
                command: 'unidataset.openDataset',
                title: '打开数据集',
                arguments: [element],
            }
            return item
        }

        if (element.kind === 'legacyArchiveGroup') {
            const item = new vscode.TreeItem(
                '旧桶归档（已迁至 UniMaterials）',
                vscode.TreeItemCollapsibleState.Collapsed,
            )
            item.description = `(${element.count})`
            item.iconPath = new vscode.ThemeIcon('archive')
            item.contextValue = 'unidataset.legacyArchiveGroup'
            item.tooltip = `旧版非数据库桶（literature / web / materials / docs / code / mixed）共 ${element.count} 项；展开可只读检视，或点击行内按钮一键迁移至 UniMaterials。`
            return item
        }

        if (element.kind === 'category') {
            const meta = CATEGORY_CONFIG[element.category]
            const ext = getDatasetFileExtension(element.category)
            const item = new vscode.TreeItem(
                meta.label,
                element.count > 0
                    ? vscode.TreeItemCollapsibleState.Expanded
                    : vscode.TreeItemCollapsibleState.Collapsed,
            )
            item.description = ext ? `${ext} · (${element.count})` : `(${element.count})`
            item.iconPath = new vscode.ThemeIcon(meta.icon)
            item.contextValue = 'unidataset.category'
            item.tooltip = ext
                ? `${meta.label}（共 ${element.count} 项 · 落盘格式 ${ext} · UniMaterials/${element.category}/*${ext}）`
                : `${meta.label}（共 ${element.count} 项）`
            return item
        }

        const meta = CATEGORY_CONFIG[element.category]
        const ext = getDatasetFileExtension(element.category)
        const fileRelPath = resolveDatasetDbFileRelPath(element.category, element.id)
        const item = new vscode.TreeItem(element.name, vscode.TreeItemCollapsibleState.None)
        const rel = relativeTime(element.mtime)
        if (element.readonlyLegacy) {
            item.description = rel ? `${meta.label} · ${rel}` : meta.label
            item.tooltip = `${element.name}\n旧桶归档（只读检视）: ${meta.label} (${element.category})\nID: ${element.id}\n建议迁移至 UniMaterials`
            item.iconPath = new vscode.ThemeIcon(meta.itemIcon)
            item.contextValue = 'unidataset.legacyItem'
        } else {
            item.description = ext ? (rel ? `${ext} · ${rel}` : ext) : rel
            item.tooltip = [
                element.name,
                `分类: ${meta.label} (${element.category})`,
                ext ? `格式: ${ext} (${ext === '.ustd' ? 'UniStorage Table Database' : 'UniStorage Graph Database'})` : null,
                fileRelPath ? `源文件: ${fileRelPath}` : null,
                `ID: ${element.id}`,
            ].filter(Boolean).join('\n')
            item.iconPath = new vscode.ThemeIcon(meta.itemIcon)
            // graphs 项独立 contextValue：挂「打开动力学模拟」内联/右键入口，且保留重命名/删除
            item.contextValue = element.category === 'graphs'
                ? 'unidataset.graphItem'
                : 'unidataset.item'
        }
        item.command = {
            command: 'unidataset.openDataset',
            title: '打开数据集',
            arguments: [element],
        }
        return item
    }

    async getChildren(element?: DatasetNode): Promise<DatasetNode[]> {
        if (!element) {
            return collectSidebarRootNodes()
        }

        if (element.kind === 'systemTablesGroup') {
            return BUILTIN_SYSTEM_TABLES.map((t) => ({
                kind: 'systemTable' as const,
                tableId: t.id,
                name: t.name,
                description: t.description,
                fileRelPath: t.fileRelPath,
            }))
        }

        if (element.kind === 'virtualFolder') {
            return listVirtualFolderItems(element)
        }

        if (element.kind === 'legacyArchiveGroup') {
            return element.items
        }

        if (element.kind === 'category') {
            return listCategoryItems(element.category)
        }

        return []
    }
}

// ---------- 虚拟文件夹（远端 dataset.listVirtualFolders 等） ----------

export interface RemoteVirtualFolder {
    id: string
    name: string
    system?: boolean
    items: Array<{ category: string; id: string }>
    createdAt: number
    updatedAt: number
}

/** 拉取虚拟文件夹节点（服务端不可达 / 旧版本网关时静默回退空） */
export async function listVirtualFolderNodes(): Promise<VirtualFolderNode[]> {
    let folders: RemoteVirtualFolder[]
    try {
        const res = await gatewayClient().dataset.listVirtualFolders({})
        folders = Array.isArray(res?.folders) ? res.folders : []
    } catch {
        return []
    }
    const nodes = folders.map(f => ({
        kind: 'virtualFolder' as const,
        id: f.id,
        name: f.name,
        system: f.system === true,
        count: Array.isArray(f.items) ? f.items.length : 0,
    }))
    // .sort 系统文件夹始终排最前，用户文件夹按名称排序
    nodes.sort((a, b) => Number(b.system) - Number(a.system) || a.name.localeCompare(b.name))
    return nodes
}

/** 展开虚拟文件夹：解析 items 引用为可打开的数据项节点 */
export async function listVirtualFolderItems(folder: VirtualFolderNode): Promise<VirtualFolderItemNode[]> {
    let target: RemoteVirtualFolder | undefined
    try {
        const res = await gatewayClient().dataset.listVirtualFolders({})
        target = (Array.isArray(res?.folders) ? res.folders : []).find(f => f.id === folder.id)
    } catch {
        return []
    }
    if (!target || !Array.isArray(target.items)) return []

    // 按分类批量取名称（一次 list 覆盖同分类全部引用）
    const byCategory = new Map<DatasetCategory, Array<Record<string, unknown>>>()
    const nodes: VirtualFolderItemNode[] = []
    for (const ref of target.items) {
        if (!isDatasetCategory(ref?.category) || !ref?.id) continue
        const category = ref.category as DatasetCategory
        if (!byCategory.has(category)) {
            try {
                byCategory.set(category, await listDatasets(category))
            } catch {
                byCategory.set(category, [])
            }
        }
        const raw = byCategory.get(category)!.find(x => extractDatasetId(x) === ref.id)
        const meta = (raw && typeof raw.meta === 'object' ? raw.meta : {}) as Record<string, unknown>
        const name = String(raw?.name || raw?.title || meta.title || meta.name || ref.id)
        const mtime = typeof raw?.updatedAt === 'number'
            ? raw.updatedAt
            : (typeof meta.updatedAt === 'number' ? meta.updatedAt : 0)
        nodes.push({
            kind: 'virtualFolderItem',
            folderId: folder.id,
            category,
            id: ref.id,
            name,
            systemFolder: folder.system,
            mtime,
        })
    }
    return nodes
}

// ---------- 对话框 ----------

/** 新建数据集项对话框向导（默认聚焦 TableDB / GraphDB 主数据库分类） */
export async function newDatasetItemDialog(
    targetCategory?: DatasetCategory,
): Promise<{ id: string; name: string; category: DatasetCategory } | undefined> {
    let category = targetCategory
    if (!category) {
        const items = PRIMARY_DB_CATEGORIES.map(cat => ({
            label: CATEGORY_CONFIG[cat].label,
            description: cat,
            category: cat,
        }))
        const picked = await vscode.window.showQuickPick(items, {
            placeHolder: '选择要创建的数据库分类 (TableDB / GraphDB)',
        })
        if (!picked) return undefined
        category = picked.category
    }

    const meta = CATEGORY_CONFIG[category]
    const name = await vscode.window.showInputBox({
        prompt: `输入新的${meta.label}名称`,
        value: `未命名${meta.label}`,
        validateInput: (val: string) => {
            const trimmed = val.trim()
            if (!trimmed) return '数据集名称不能为空'
            if (/[/\\:\0]/.test(trimmed)) return '名称包含非法字符'
            return undefined
        },
    })
    if (!name || !name.trim()) return undefined

    try {
        return await createDatasetItem(category, name.trim())
    } catch (err) {
        void vscode.window.showErrorMessage(`新建数据集失败：${err instanceof Error ? err.message : String(err)}`)
        return undefined
    }
}

/** 重命名数据集对话框 */
export async function renameDatasetItemDialog(node?: DatasetItemNode): Promise<string | undefined> {
    if (!node?.id || !node?.category) {
        void vscode.window.showWarningMessage('请先选择要重命名的数据集')
        return undefined
    }

    const newName = await vscode.window.showInputBox({
        prompt: `输入「${node.name}」的新名称`,
        value: node.name,
        validateInput: val => {
            const trimmed = val.trim()
            if (!trimmed) return '名称不能为空'
            if (/[/\\:\0]/.test(trimmed)) return '名称包含非法字符'
            return undefined
        },
    })
    if (!newName || !newName.trim() || newName.trim() === node.name) return undefined

    try {
        await renameDatasetItem(node.category, node.id, newName.trim())
    } catch (err) {
        void vscode.window.showErrorMessage(`重命名数据集失败：${err instanceof Error ? err.message : String(err)}`)
        return undefined
    }
    return `${node.category}/${node.id}`
}

/** 删除数据集对话框 */
export async function deleteDatasetItemDialog(node?: DatasetItemNode): Promise<boolean> {
    if (!node?.id || !node?.category) {
        void vscode.window.showWarningMessage('请先选择要删除的数据集')
        return false
    }

    const meta = CATEGORY_CONFIG[node.category]
    const choice = await vscode.window.showWarningMessage(
        `确定要删除${meta.label}「${node.name}」吗？此操作不可撤销。`,
        { modal: true },
        '删除',
    )
    if (choice !== '删除') return false

    try {
        await deleteDataset(node.category, node.id)
        return true
    } catch (err) {
        void vscode.window.showErrorMessage(`删除数据集失败：${err instanceof Error ? err.message : String(err)}`)
        return false
    }
}

// ---------- 虚拟文件夹对话框 ----------

/** 可作为「放入虚拟文件夹」目标的节点形态（普通项或虚拟文件夹内项） */
export type AssignableItemNode = DatasetItemNode | VirtualFolderItemNode

/** 新建虚拟文件夹对话框（成功返回新建的文件夹） */
export async function createVirtualFolderDialog(): Promise<RemoteVirtualFolder | undefined> {
    const name = await vscode.window.showInputBox({
        prompt: '输入新的虚拟文件夹名称',
        placeHolder: '例如：精选 / 待读 / 重点项目',
        validateInput: val => {
            const trimmed = val.trim()
            if (!trimmed) return '虚拟文件夹名称不能为空'
            if (trimmed === '.sort') return '.sort 为系统保留文件夹'
            if (/[/\\:\0]/.test(trimmed)) return '名称包含非法字符'
            return undefined
        },
    })
    if (!name || !name.trim()) return undefined

    try {
        const res = await gatewayClient().dataset.createVirtualFolder({ name: name.trim() })
        return res.folder
    } catch (err) {
        void vscode.window.showWarningMessage(`UniData：新建虚拟文件夹失败——${err instanceof Error ? err.message : String(err)}`)
        return undefined
    }
}

/** 把数据项放入虚拟文件夹对话框（QuickPick 目标文件夹，支持就地新建） */
export async function assignVirtualFolderDialog(node?: AssignableItemNode): Promise<boolean> {
    if (!node?.id || !node.category) {
        void vscode.window.showWarningMessage('UniData：请先选择要放入虚拟文件夹的数据项。')
        return false
    }

    let folders: RemoteVirtualFolder[]
    try {
        const res = await gatewayClient().dataset.listVirtualFolders({})
        folders = Array.isArray(res?.folders) ? res.folders : []
    } catch (err) {
        void vscode.window.showWarningMessage(`UniData：读取虚拟文件夹失败——${err instanceof Error ? err.message : String(err)}`)
        return false
    }

    const CREATE_NEW = '__create_new__'
    const picks: Array<{ label: string; description?: string; folderId: string }> = folders
        .filter(f => f.system !== true)
        .map(f => ({ label: `$(folder) ${f.name}`, description: `${f.items.length} 项`, folderId: f.id }))
    picks.push({ label: '$(new-folder) ＋ 新建虚拟文件夹...', folderId: CREATE_NEW })

    const picked = await vscode.window.showQuickPick(picks, {
        placeHolder: `选择要放入「${node.name}」的虚拟文件夹`,
    })
    if (!picked) return false

    let folderId = picked.folderId
    if (folderId === CREATE_NEW) {
        const created = await createVirtualFolderDialog()
        if (!created) return false
        folderId = created.id
    }

    try {
        await gatewayClient().dataset.assignVirtualFolder({
            folderId,
            category: node.category,
            id: node.id,
        })
        return true
    } catch (err) {
        void vscode.window.showWarningMessage(`UniData：放入虚拟文件夹失败——${err instanceof Error ? err.message : String(err)}`)
        return false
    }
}
