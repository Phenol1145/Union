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

/** 名称冲突时自动派生 name(1)、name(2)… 干净后缀（id 底层仍为 UUID，不受影响） */
export function deriveUniqueDatasetName(desired: string, taken: Set<string>): string {
    if (!taken.has(desired)) return desired
    for (let i = 1; ; i++) {
        const candidate = `${desired}(${i})`
        if (!taken.has(candidate)) return candidate
    }
}
