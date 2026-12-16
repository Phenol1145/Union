import * as fs from 'fs/promises'
import * as path from 'path'
import type {
    GatewayRemoteClient,
    MaterialCreator,
    MaterialFilterAst,
    MaterialItemRecord,
    MaterialSmartCollectionRecord,
    MaterialTagRecord,
    MaterialTagTreeNode,
    MaterialsInfoResult,
    PolymorphicProjection,
} from '@uni/gateway-client'

/** 三域存储标签页标识 */
export type StorageSpaceTab = 'materials' | 'workspace' | 'product'

/** UniStorage 工作台顶层域标识：物理位置 / 逻辑视图 / 系统表 */
export type StorageWorkbenchDomain = 'physical' | 'views' | 'systemTables'

/** Obsidian Bases 风格逻辑视图布局类型 */
export type StorageBaseLayout = 'table' | 'cards' | 'list' | 'board'

/** 逻辑视图分组维度 */
export type StorageBaseGroupBy = 'none' | 'space' | 'zone' | 'triageStatus' | 'ext'

/** 逻辑视图排序方式 */
export type StorageBaseSortBy = 'mtimeDesc' | 'nameAsc' | 'ratingDesc' | 'yearDesc'

/** Obsidian 风格自定义属性值类型 */
export type StoragePropertyValue = string | number | boolean | string[]

/** 逻辑视图属性过滤规则（旧版兼容） */
export interface StoragePropertyFilter {
    key: string
    op: 'eq' | 'contains' | 'exists'
    value?: string
}

/** Bases V2 统一筛选操作符（含正则 matches / notMatches 与数值比较） */
export type StorageBaseFilterOp =
    | 'eq'
    | 'neq'
    | 'contains'
    | 'notContains'
    | 'matches'
    | 'notMatches'
    | 'gt'
    | 'gte'
    | 'lt'
    | 'lte'
    | 'exists'
    | 'notExists'

/** Bases V2 单条筛选规则（支持 file.* 元数据字段与 prop.<key> 自定义属性） */
export interface StorageBaseFilterRule {
    field: string
    op: StorageBaseFilterOp
    value?: string
}

/** Bases V2 组合筛选组（AND / OR + 可选取反） */
export interface StorageBaseFilterGroup {
    combinator: 'and' | 'or'
    negate?: boolean
    rules: StorageBaseFilterRule[]
}

/** Bases V2 展现形式（与视图筛选集分离：同一视图可切换多个 Form） */
export interface StorageBaseForm {
    id: string
    name: string
    type: StorageBaseLayout
    columns?: string[]
    groupBy?: StorageBaseGroupBy
    sortBy?: StorageBaseSortBy
}

/** 任意物理文件或文件夹的持久化元数据（注释、标签、评分、状态、自定义属性） */
export interface StorageEntryMeta {
    physicalId: string
    space: StorageSpaceTab
    relPath: string
    entryKind: 'file' | 'folder' | 'material' | string
    note?: string
    tags?: string[]
    rating?: number
    status?: string
    properties: Record<string, StoragePropertyValue>
    updatedAt: number
}

/** 跨三域统一条目记录（含全局唯一物理定位 physicalId） */
export interface StorageEntryRecord {
    physicalId: string
    space: StorageSpaceTab
    relPath: string
    name: string
    ext: string
    zoneSlug?: string
    zoneName?: string
    kind: string
    sizeBytes?: number
    mtimeMs?: number
    materialId?: string
    materialType?: string
    title?: string
    year?: number
    venue?: string
    triageStatus?: string
    status?: string
    rating?: number
    tags?: string[]
    collections?: string[]
    note?: string
    properties?: Record<string, StoragePropertyValue>
}

/** Obsidian Bases 风格逻辑视图定义（V2：支持 .usv 落盘路径、兼容 .ubase.json、filterGroup 与 forms/activeFormId 分离） */
export interface StorageBaseView {
    kind?: 'unistorage.view'
    version?: number
    id: string
    name: string
    description?: string
    builtin?: boolean
    /** 物理落盘路径，如 Workspace 下的 'UniMaterials/<id>.usv'（向后兼容 .ubase.json） */
    filePath?: string
    source: {
        spaces: StorageSpaceTab[]
        zoneSlugs?: string[]
        collectionId?: string
    }
    filter?: {
        query?: string
        exts?: string[]
        tags?: string[]
        triageStatus?: string | string[]
        minRating?: number
        properties?: StoragePropertyFilter[]
        hasNote?: boolean
    }
    filterGroup?: StorageBaseFilterGroup
    layout: StorageBaseLayout
    columns?: string[]
    groupBy?: StorageBaseGroupBy
    sortBy?: StorageBaseSortBy
    forms?: StorageBaseForm[]
    activeFormId?: string
}

export interface StorageBaseGroup {
    key: string
    label: string
    items: StorageEntryRecord[]
}

export interface StorageBaseQueryResult {
    view: StorageBaseView
    total: number
    items: StorageEntryRecord[]
    fallback?: boolean
}

/** Workspace 扩展名过滤器类型 */
export type WorkspaceExtFilter = 'all' | '.um' | '.udoc' | '.ipynb' | 'office' | '.md' | 'code'

/** Product 产物类型过滤器 */
export type ProductTypeFilter = 'all' | '.apkg' | '.annotations' | 'design' | 'reports' | '.xlsx' | '.ipynb' | 'bib'

export interface WorkspaceExplorerEntry {
    name: string
    path: string
    kind: 'folder' | 'map' | 'file'
    mtimeMs: number
    size?: number
}

export interface ProductExplorerEntry {
    name: string
    relPath: string
    type: 'dir' | 'file'
    size?: number
    mtimeMs?: number
}

export interface StoragePluginDef {
    slug: string
    name: string
    label: string
}

export type StoragePartitionBy = 'type' | 'plugin'

export interface StorageZoneRecord {
    space: StorageSpaceTab
    partitionBy: StoragePartitionBy
    slug: string
    name: string
    plugin: string
    label: string
    relPath: string
    absPath: string
    exists: boolean
    fileCount: number
    dirCount: number
    /** 归类至该插件分区的根目录级 Workspace 文件或文件夹相对路径 */
    extraRelPaths?: string[]
}

export type StoragePluginZone = StorageZoneRecord

export interface StorageZonesSnapshot {
    roots: {
        materialsRoot?: string
        workspaceRoot?: string
        productRoot?: string
    }
    plugins: StoragePluginDef[]
    materialTypes?: StoragePluginDef[]
    zones: StorageZoneRecord[]
}

/** Materials 域规范 8 个类型分区定义（跨插件共享） */
export const CANONICAL_MATERIAL_TYPE_ZONES: ReadonlyArray<StoragePluginDef> = [
    { slug: 'papers', name: 'Papers', label: '学术文献' },
    { slug: 'books', name: 'Books', label: '书籍专著' },
    { slug: 'documents', name: 'Documents', label: '文档资料' },
    { slug: 'datasets', name: 'Datasets', label: '数据集' },
    { slug: 'media', name: 'Media', label: '图片与媒体' },
    { slug: 'web', name: 'Web', label: '网页与剪藏' },
    { slug: 'code', name: 'Code', label: '代码与规范' },
    { slug: 'other', name: 'Other', label: '其他资料' },
]

/** Workspace & Product 域规范 11 个插件分区定义（顺序固定，含 UniMaterials 逻辑视图分区） */
export const CANONICAL_STORAGE_PLUGINS: ReadonlyArray<StoragePluginDef> = [
    { slug: 'unimaterials', name: 'UniMaterials', label: '逻辑视图与原料管理' },
    { slug: 'unimap', name: 'UniMap', label: '导图与知识画布' },
    { slug: 'unidata', name: 'UniData', label: '数据集与表格' },
    { slug: 'unioffice', name: 'UniOffice', label: '文档与办公套件' },
    { slug: 'unipapers', name: 'UniPapers', label: '论文与 PDF 批注' },
    { slug: 'unianki', name: 'UniAnki', label: '记忆卡与题库' },
    { slug: 'unilab', name: 'UniLab', label: '实验与 Notebook' },
    { slug: 'unidesign', name: 'UniDesign', label: '设计稿与样式 Token' },
    { slug: 'unimanager', name: 'UniManager', label: '项目与任务管理' },
    { slug: 'uniagents', name: 'UniAgents', label: '智能体与工作流' },
    { slug: 'unidit', name: 'UniDit', label: '文本与结构化编辑' },
]

const ALL_SPACES: ReadonlyArray<StorageSpaceTab> = ['materials', 'workspace', 'product']

function rootForSpace(
    roots: { materialsRoot?: string; workspaceRoot?: string; productRoot?: string } | undefined,
    space: StorageSpaceTab,
): string {
    if (!roots) return ''
    if (space === 'materials') return roots.materialsRoot || ''
    if (space === 'workspace') return roots.workspaceRoot || ''
    return roots.productRoot || ''
}

function canonicalDefsForSpace(space: StorageSpaceTab): ReadonlyArray<StoragePluginDef> {
    return space === 'materials' ? CANONICAL_MATERIAL_TYPE_ZONES : CANONICAL_STORAGE_PLUGINS
}

/** 构造降级分区快照（Materials 8 个类型分区，Workspace & Product 各 10 个插件分区，计数为 0） */
export function buildFallbackZonesSnapshot(
    roots?: { materialsRoot?: string; workspaceRoot?: string; productRoot?: string },
    space?: StorageSpaceTab,
): StorageZonesSnapshot {
    const spaces = space ? [space] : ALL_SPACES
    const zones: StorageZoneRecord[] = []
    for (const sp of spaces) {
        const baseRoot = rootForSpace(roots, sp)
        const partitionBy: StoragePartitionBy = sp === 'materials' ? 'type' : 'plugin'
        const defs = canonicalDefsForSpace(sp)
        for (const d of defs) {
            const relPath = d.name
            zones.push({
                space: sp,
                partitionBy,
                slug: d.slug,
                name: d.name,
                plugin: d.name,
                label: d.label,
                relPath,
                absPath: baseRoot ? path.resolve(baseRoot, relPath) : relPath,
                exists: false,
                fileCount: 0,
                dirCount: 0,
            })
        }
    }
    return {
        roots: {
            materialsRoot: roots?.materialsRoot || '',
            workspaceRoot: roots?.workspaceRoot || '',
            productRoot: roots?.productRoot || '',
        },
        plugins: CANONICAL_STORAGE_PLUGINS.map((p) => ({ ...p })),
        materialTypes: CANONICAL_MATERIAL_TYPE_ZONES.map((t) => ({ ...t })),
        zones,
    }
}

/** 规范化服务端返回的分区快照，缺失的规范分区以 0 计数补齐 */
export function normalizeZonesSnapshot(
    raw: Partial<StorageZonesSnapshot> | null | undefined,
    fallbackRoots?: { materialsRoot?: string; workspaceRoot?: string; productRoot?: string },
    space?: StorageSpaceTab,
): StorageZonesSnapshot {
    const mergedRoots = {
        materialsRoot: raw?.roots?.materialsRoot || fallbackRoots?.materialsRoot || '',
        workspaceRoot: raw?.roots?.workspaceRoot || fallbackRoots?.workspaceRoot || '',
        productRoot: raw?.roots?.productRoot || fallbackRoots?.productRoot || '',
    }
    if (!raw || !Array.isArray(raw.zones)) {
        return buildFallbackZonesSnapshot(mergedRoots, space)
    }

    const plugins: StoragePluginDef[] =
        Array.isArray(raw.plugins) && raw.plugins.length > 0
            ? raw.plugins.map((p) => ({
                  slug: String(p.slug || '').trim().toLowerCase(),
                  name: String(p.name || p.slug || '').trim(),
                  label: String(p.label || p.name || '').trim(),
              }))
            : CANONICAL_STORAGE_PLUGINS.map((p) => ({ ...p }))

    const materialTypes: StoragePluginDef[] =
        Array.isArray(raw.materialTypes) && raw.materialTypes.length > 0
            ? raw.materialTypes.map((t) => ({
                  slug: String(t.slug || '').trim().toLowerCase(),
                  name: String(t.name || t.slug || '').trim(),
                  label: String(t.label || t.name || '').trim(),
              }))
            : CANONICAL_MATERIAL_TYPE_ZONES.map((t) => ({ ...t }))

    const spaces = space ? [space] : ALL_SPACES
    const byKey = new Map<string, StorageZoneRecord>()
    for (const z of raw.zones) {
        if (!z || (z.space !== 'materials' && z.space !== 'workspace' && z.space !== 'product')) continue
        const slug = String(z.slug || z.name || z.plugin || '').trim().toLowerCase()
        if (!slug) continue
        const displayName = String(z.name || z.plugin || z.relPath || slug).trim()
        const relPath = String(z.relPath || displayName || slug).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
        const baseRoot = rootForSpace(mergedRoots, z.space)
        const partitionBy: StoragePartitionBy =
            z.partitionBy === 'type' || z.partitionBy === 'plugin'
                ? z.partitionBy
                : z.space === 'materials'
                  ? 'type'
                  : 'plugin'
        const extraRelPaths = Array.isArray(z.extraRelPaths)
            ? Array.from(
                  new Set(
                      z.extraRelPaths
                          .map((p) => String(p || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
                          .filter(Boolean),
                  ),
              )
            : undefined
        byKey.set(`${z.space}:${slug}`, {
            space: z.space,
            partitionBy,
            slug,
            name: displayName,
            plugin: String(z.plugin || displayName).trim(),
            label: String(z.label || displayName || slug).trim(),
            relPath,
            absPath: z.absPath ? String(z.absPath) : baseRoot ? path.resolve(baseRoot, relPath) : relPath,
            exists: Boolean(z.exists),
            fileCount: typeof z.fileCount === 'number' && Number.isFinite(z.fileCount) ? Math.max(0, z.fileCount) : 0,
            dirCount: typeof z.dirCount === 'number' && Number.isFinite(z.dirCount) ? Math.max(0, z.dirCount) : 0,
            ...(extraRelPaths && extraRelPaths.length > 0 ? { extraRelPaths } : {}),
        })
    }

    const orderedZones: StorageZoneRecord[] = []
    for (const sp of spaces) {
        const baseRoot = rootForSpace(mergedRoots, sp)
        const partitionBy: StoragePartitionBy = sp === 'materials' ? 'type' : 'plugin'
        const defs = sp === 'materials' ? materialTypes : plugins
        const seenSlugs = new Set<string>()
        for (const d of defs) {
            const key = `${sp}:${d.slug}`
            seenSlugs.add(d.slug)
            const hit = byKey.get(key)
            if (hit) {
                orderedZones.push(hit)
            } else {
                const relPath = d.name
                orderedZones.push({
                    space: sp,
                    partitionBy,
                    slug: d.slug,
                    name: d.name,
                    plugin: d.name,
                    label: d.label,
                    relPath,
                    absPath: baseRoot ? path.resolve(baseRoot, relPath) : relPath,
                    exists: false,
                    fileCount: 0,
                    dirCount: 0,
                })
            }
        }
        // Preserve any extra non-canonical zones returned by server
        for (const z of byKey.values()) {
            if (z.space === sp && !seenSlugs.has(z.slug)) {
                orderedZones.push(z)
            }
        }
    }

    return {
        roots: mergedRoots,
        plugins,
        materialTypes,
        zones: orderedZones,
    }
}

/** 从网关拉取插件分区快照；若 RPC 尚未挂载或服务离线则优雅降级到 10 个规范空分区 */
export async function fetchStorageZones(
    client: Pick<GatewayRemoteClient, 'call'>,
    fallbackRoots?: { materialsRoot?: string; workspaceRoot?: string; productRoot?: string },
    space?: StorageSpaceTab,
): Promise<StorageZonesSnapshot> {
    try {
        const raw = await client.call<StorageZonesSnapshot>(
            'storage',
            'zones.list',
            space ? { space } : {},
        )
        return normalizeZonesSnapshot(raw, fallbackRoots, space)
    } catch {
        return buildFallbackZonesSnapshot(fallbackRoots, space)
    }
}

/** 调用 storage.zones.ensure 补齐三域插件空分区目录 */
export async function ensureStorageZones(
    client: Pick<GatewayRemoteClient, 'call'>,
    fallbackRoots?: { materialsRoot?: string; workspaceRoot?: string; productRoot?: string },
    space?: StorageSpaceTab,
): Promise<StorageZonesSnapshot> {
    const raw = await client.call<StorageZonesSnapshot>(
        'storage',
        'zones.ensure',
        space ? { space } : {},
    )
    return normalizeZonesSnapshot(raw, fallbackRoots, space)
}

/** 提取指定存储域下的插件分区列表 */
export function getZonesForSpace(
    snapshot: StorageZonesSnapshot | null | undefined,
    space: StorageSpaceTab,
    fallbackRoots?: { materialsRoot?: string; workspaceRoot?: string; productRoot?: string },
): StorageZoneRecord[] {
    if (snapshot && Array.isArray(snapshot.zones)) {
        const filtered = snapshot.zones.filter((z) => z.space === space)
        if (filtered.length > 0) return filtered
    }
    return buildFallbackZonesSnapshot(fallbackRoots, space).zones
}

function normalizeRelPath(p: string | undefined): string {
    return String(p || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
}

function zoneSlugKey(z: Pick<StorageZoneRecord, 'slug' | 'name' | 'plugin' | 'relPath'>): string {
    return String(z.slug || z.name || z.plugin || z.relPath || '').trim().toLowerCase()
}

/** 生成自定义逻辑视图默认落盘路径（UniMaterials/<id>.usv） */
export function defaultBaseViewFilePath(id: string): string {
    const cleanId = String(id || 'view').replace(/[^a-zA-Z0-9_-]/g, '_') || 'view'
    return `UniMaterials/${cleanId}.usv`
}

/** 判断路径是否为逻辑视图源文件（.usv 或向后兼容的 .ubase.json） */
export function isBaseViewSourcePath(filePath: string | undefined): boolean {
    const clean = String(filePath || '').trim().toLowerCase()
    if (!clean) return false
    return /\.(usv|ubase\.json)$/i.test(clean)
}

/** 客户端按扩展名推断 Workspace 根目录条目所属插件分区 slug（extraRelPaths 缺失时的回退） */
export function inferWorkspaceEntryZoneSlug(
    entry: Pick<WorkspaceExplorerEntry, 'name' | 'path' | 'kind'>,
): string | null {
    if (entry.kind === 'folder') return null
    if (entry.kind === 'map') return 'unimap'
    const lower = String(entry.name || entry.path || '').trim().toLowerCase()
    if (!lower) return null
    if (/\.(usv|ubase\.json)$/i.test(lower)) return 'unimaterials'
    if (/\.(um|olook|mmd|mermaid)$/.test(lower)) return 'unimap'
    if (/\.ipynb$/.test(lower)) return 'unilab'
    if (/\.(docx?|xlsx?|pptx?|md|markdown|mdx)$/.test(lower)) return 'unioffice'
    if (/\.(pdf|bib|bibtex|ris)$/.test(lower)) return 'unipapers'
    if (/\.svg$/.test(lower)) return 'unidesign'
    if (/\.apkg$/.test(lower)) return 'unianki'
    if (/\.(csv|tsv)$/.test(lower)) return 'unidata'
    return null
}

function buildZoneNameSet(zones: ReadonlyArray<Pick<StorageZoneRecord, 'relPath' | 'name' | 'plugin' | 'slug'>>): Set<string> {
    const set = new Set<string>()
    for (const z of zones) {
        const relFirst = normalizeRelPath(z.relPath).split('/')[0]
        if (relFirst) set.add(relFirst.toLowerCase())
        if (z.name) set.add(z.name.trim().toLowerCase())
        if (z.plugin) set.add(z.plugin.trim().toLowerCase())
        if (z.slug) set.add(z.slug.trim().toLowerCase())
    }
    return set
}

/** 将 Workspace 根目录条目拆分为「已归属插件分区条目」与「其他未归类条目」 */
export function partitionWorkspaceRootEntries(
    entries: ReadonlyArray<WorkspaceExplorerEntry>,
    workspaceZones?: ReadonlyArray<Pick<StorageZoneRecord, 'relPath' | 'name' | 'plugin' | 'slug' | 'extraRelPaths'>>,
): {
    zoneEntries: WorkspaceExplorerEntry[]
    otherEntries: WorkspaceExplorerEntry[]
    byZoneSlug: Record<string, WorkspaceExplorerEntry[]>
} {
    const zones =
        workspaceZones && workspaceZones.length > 0
            ? workspaceZones
            : buildFallbackZonesSnapshot(undefined, 'workspace').zones
    const zoneNames = buildZoneNameSet(zones)
    const slugSet = new Set(zones.map((z) => zoneSlugKey(z)).filter(Boolean))
    const extraToSlug = new Map<string, string>()
    for (const z of zones) {
        const slug = zoneSlugKey(z)
        if (!slug || !Array.isArray(z.extraRelPaths)) continue
        for (const rawExtra of z.extraRelPaths) {
            const norm = normalizeRelPath(rawExtra).toLowerCase()
            if (norm) extraToSlug.set(norm, slug)
        }
    }

    const zoneEntries: WorkspaceExplorerEntry[] = []
    const otherEntries: WorkspaceExplorerEntry[] = []
    const byZoneSlug: Record<string, WorkspaceExplorerEntry[]> = {}

    for (const entry of entries) {
        const cleanName = entry.name.trim().toLowerCase()
        const cleanPath = normalizeRelPath(entry.path || entry.name).toLowerCase()
        if (entry.kind === 'folder' && zoneNames.has(cleanName)) {
            zoneEntries.push(entry)
            continue
        }
        const extraSlug = extraToSlug.get(cleanPath) ?? extraToSlug.get(cleanName)
        if (extraSlug) {
            zoneEntries.push(entry)
            ;(byZoneSlug[extraSlug] ??= []).push(entry)
            continue
        }
        const fallbackSlug = inferWorkspaceEntryZoneSlug(entry)
        if (fallbackSlug && slugSet.has(fallbackSlug)) {
            zoneEntries.push(entry)
            ;(byZoneSlug[fallbackSlug] ??= []).push(entry)
            continue
        }
        otherEntries.push(entry)
    }
    return { zoneEntries, otherEntries, byZoneSlug }
}

/**
 * 列出单个 Workspace 插件分区下的合并条目：
 * 包含 `<PluginName>/` 目录内条目 + 归类到该分区的根目录 extraRelPaths / 扩展名回退条目，去重并排序。
 */
export async function listWorkspaceZoneEntries(
    client: Pick<GatewayRemoteClient, 'vault'>,
    workspaceRoot: string | undefined,
    zone: Pick<StorageZoneRecord, 'relPath' | 'name' | 'plugin' | 'slug' | 'extraRelPaths'>,
    allWorkspaceZones?: ReadonlyArray<Pick<StorageZoneRecord, 'relPath' | 'name' | 'plugin' | 'slug' | 'extraRelPaths'>>,
): Promise<WorkspaceExplorerEntry[]> {
    const [innerEntries, rootEntries] = await Promise.all([
        listWorkspaceEntriesMerged(client, workspaceRoot, zone.relPath).catch(() => [] as WorkspaceExplorerEntry[]),
        listWorkspaceEntriesMerged(client, workspaceRoot, '').catch(() => [] as WorkspaceExplorerEntry[]),
    ])
    const zones = allWorkspaceZones && allWorkspaceZones.length > 0 ? allWorkspaceZones : [zone]
    const { byZoneSlug } = partitionWorkspaceRootEntries(rootEntries, zones)
    const slug = zoneSlugKey(zone)
    const extraEntries = byZoneSlug[slug] ?? []

    const byPath = new Map<string, WorkspaceExplorerEntry>()
    for (const entry of innerEntries) {
        byPath.set(normalizeRelPath(entry.path).toLowerCase(), entry)
    }
    for (const entry of extraEntries) {
        const key = normalizeRelPath(entry.path).toLowerCase()
        if (!byPath.has(key)) {
            byPath.set(key, entry)
        }
    }

    const merged = Array.from(byPath.values())
    merged.sort((a, b) => {
        const aDir = a.kind === 'folder' ? 0 : 1
        const bDir = b.kind === 'folder' ? 0 : 1
        if (aDir !== bDir) return aDir - bDir
        if (aDir === 0) return a.name.localeCompare(b.name)
        return (b.mtimeMs || 0) - (a.mtimeMs || 0) || a.name.localeCompare(b.name)
    })
    return merged
}

/** 将 Product 根目录条目拆分为「插件分区目录」与「其他既有条目」 */
export function partitionProductRootEntries(
    entries: ReadonlyArray<ProductExplorerEntry>,
    productZones: ReadonlyArray<Pick<StorageZoneRecord, 'relPath' | 'name' | 'plugin' | 'slug'>>,
): { zoneEntries: ProductExplorerEntry[]; otherEntries: ProductExplorerEntry[] } {
    const zoneNames = buildZoneNameSet(productZones)
    const zoneEntries: ProductExplorerEntry[] = []
    const otherEntries: ProductExplorerEntry[] = []
    for (const entry of entries) {
        const cleanName = entry.name.trim().toLowerCase()
        if (entry.type === 'dir' && zoneNames.has(cleanName)) {
            zoneEntries.push(entry)
        } else {
            otherEntries.push(entry)
        }
    }
    return { zoneEntries, otherEntries }
}

/** 根据当前相对目录路径匹配所属的分区（支持子目录及 extraRelPaths） */
export function findZoneByRelPath(
    zones: ReadonlyArray<StorageZoneRecord>,
    relDir: string,
): StorageZoneRecord | null {
    const clean = normalizeRelPath(relDir)
    if (!clean) return null
    const cleanLower = clean.toLowerCase()
    const firstSeg = cleanLower.split('/')[0]!
    for (const z of zones) {
        const zRelFirst = normalizeRelPath(z.relPath).split('/')[0]?.toLowerCase()
        if (
            (zRelFirst && zRelFirst === firstSeg) ||
            (z.name && z.name.trim().toLowerCase() === firstSeg) ||
            (z.plugin && z.plugin.trim().toLowerCase() === firstSeg) ||
            z.slug.trim().toLowerCase() === firstSeg
        ) {
            return z
        }
    }
    for (const z of zones) {
        if (!Array.isArray(z.extraRelPaths)) continue
        for (const rawExtra of z.extraRelPaths) {
            const extra = normalizeRelPath(rawExtra).toLowerCase()
            if (!extra) continue
            if (cleanLower === extra || cleanLower.startsWith(`${extra}/`)) {
                return z
            }
        }
    }
    return null
}

/** 判断 relDir 是否恰好对应某个分区的根目录（不含子目录） */
export function findExactZoneRoot(
    zones: ReadonlyArray<StorageZoneRecord>,
    relDir: string,
): StorageZoneRecord | null {
    const clean = normalizeRelPath(relDir)
    if (!clean || clean.includes('/')) return null
    const lower = clean.toLowerCase()
    for (const z of zones) {
        const zRel = normalizeRelPath(z.relPath).toLowerCase()
        if (
            (zRel && zRel === lower) ||
            (z.name && z.name.trim().toLowerCase() === lower) ||
            (z.plugin && z.plugin.trim().toLowerCase() === lower) ||
            z.slug.trim().toLowerCase() === lower
        ) {
            return z
        }
    }
    return null
}

/** 判断一条 Materials 原料记录是否归属于指定类型分区目录 */
export function matchesMaterialZone(
    item: Pick<MaterialItemRecord, 'materialsRelPath' | 'vaultRelPath' | 'attachments'>,
    zone: Pick<StorageZoneRecord, 'relPath' | 'name' | 'plugin' | 'slug'>,
): boolean {
    const prefixes = new Set<string>()
    const rel = String(zone.relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase()
    if (rel) prefixes.add(rel)
    if (zone.name) prefixes.add(zone.name.trim().toLowerCase())
    if (zone.plugin) prefixes.add(zone.plugin.trim().toLowerCase())
    if (zone.slug) prefixes.add(zone.slug.trim().toLowerCase())
    if (prefixes.size === 0) return false

    const candidates: Array<string | undefined> = [item.materialsRelPath, item.vaultRelPath]
    if (Array.isArray(item.attachments)) {
        for (const att of item.attachments) {
            candidates.push(att.materialsRelPath, att.vaultRelPath)
        }
    }
    for (const raw of candidates) {
        if (!raw) continue
        const { rel: stripped } = stripSchemePath(raw)
        const clean = stripped.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
        if (!clean) continue
        const firstSeg = clean.split('/')[0]
        if (firstSeg && prefixes.has(firstSeg)) return true
        for (const p of prefixes) {
            if (clean === p || clean.startsWith(`${p}/`)) return true
        }
    }
    return false
}

/** 按分区过滤 Materials 原料条目（zone 为空时返回全部） */
export function filterMaterialsByZone<T extends Pick<MaterialItemRecord, 'materialsRelPath' | 'vaultRelPath' | 'attachments'>>(
    items: ReadonlyArray<T>,
    zone: Pick<StorageZoneRecord, 'relPath' | 'name' | 'plugin' | 'slug'> | null | undefined,
): T[] {
    if (!zone) return items.slice()
    return items.filter((item) => matchesMaterialZone(item, zone))
}

/** 列出本地可访问的 Materials 分区目录内条目（不可访问或未建目录时返回空数组） */
export async function listMaterialsZoneFiles(
    materialsRoot: string | undefined,
    relDir: string,
): Promise<ProductExplorerEntry[]> {
    const cleanDir = relDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const absDir = resolveSpaceAbsPath(materialsRoot, cleanDir)
    if (!absDir) return []
    try {
        const dirents = await fs.readdir(absDir, { withFileTypes: true })
        const out: ProductExplorerEntry[] = []
        for (const d of dirents) {
            if (d.name.startsWith('.') || d.name === 'node_modules') continue
            const relPath = cleanDir ? `${cleanDir}/${d.name}` : d.name
            let size: number | undefined
            let mtimeMs: number | undefined
            try {
                const st = await fs.stat(path.join(absDir, d.name))
                mtimeMs = st.mtimeMs
                if (st.isFile()) size = st.size
            } catch {
                // ignore stat error
            }
            out.push({
                name: d.name,
                relPath,
                type: d.isDirectory() ? 'dir' : 'file',
                size,
                mtimeMs,
            })
        }
        out.sort((a, b) => {
            if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
            return a.name.localeCompare(b.name)
        })
        return out
    } catch {
        return []
    }
}

/** 判断路径是否已为绝对路径（POSIX 或 Windows 盘符） */
function isAbsoluteAnyPlatform(raw: string): boolean {
    return path.isAbsolute(raw) || /^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('\\\\')
}

/** 剥离 materials://file/ 或 vault:// 前缀并返回规范相对路径 */
function stripSchemePath(raw: string): { scheme: 'materials' | 'vault' | 'none'; rel: string } {
    const trimmed = raw.trim()
    if (/^materials:\/\//i.test(trimmed)) {
        return {
            scheme: 'materials',
            rel: trimmed.replace(/^materials:\/\/(?:file\/)?/i, '').replace(/\\/g, '/').replace(/^\/+/, ''),
        }
    }
    if (/^vault:\/\//i.test(trimmed)) {
        return {
            scheme: 'vault',
            rel: trimmed.replace(/^vault:\/\//i, '').replace(/\\/g, '/').replace(/^\/+/, ''),
        }
    }
    return { scheme: 'none', rel: trimmed }
}

/** 判断路径/MIME 是否对应 PDF 文件 */
function looksLikePdf(candidate: {
    materialsRelPath?: string
    vaultRelPath?: string
    label?: string
    mimeType?: string
    sourceUrl?: string
}): boolean {
    if (candidate.mimeType && candidate.mimeType.toLowerCase() === 'application/pdf') return true
    const checks = [candidate.materialsRelPath, candidate.vaultRelPath, candidate.label, candidate.sourceUrl]
    return checks.some((s) => typeof s === 'string' && /\.pdf(?:$|\?)/i.test(s.trim()))
}

/** 将一条候选路径解析为本地绝对文件路径 */
function resolvePathAgainstRoots(
    rawPath: string | undefined,
    preferredKind: 'materials' | 'vault',
    info?: Pick<MaterialsInfoResult, 'materialsRoot' | 'workspaceRoot'> | null,
): string | null {
    if (!rawPath || !rawPath.trim()) return null
    const { scheme, rel } = stripSchemePath(rawPath)
    if (!rel) return null
    if (scheme === 'none' && isAbsoluteAnyPlatform(rel)) {
        return path.normalize(rel)
    }
    const kind = scheme === 'materials' ? 'materials' : scheme === 'vault' ? 'vault' : preferredKind
    if (kind === 'materials' && info?.materialsRoot) {
        return path.resolve(info.materialsRoot, rel)
    }
    if (kind === 'vault' && info?.workspaceRoot) {
        return path.resolve(info.workspaceRoot, rel)
    }
    if (info?.materialsRoot) {
        return path.resolve(info.materialsRoot, rel)
    }
    if (info?.workspaceRoot) {
        return path.resolve(info.workspaceRoot, rel)
    }
    return null
}

/**
 * 解析原料条目对应的主 PDF 绝对路径（优先 primary PDF 附件，其次其他 PDF 附件，最后主条目路径）。
 * 支持相对 materialsRoot (`materialsRelPath`)、相对 workspaceRoot (`vaultRelPath`) 与绝对路径回退。
 */
export function resolvePdfAbsPath(
    item: Pick<MaterialItemRecord, 'assetType' | 'materialsRelPath' | 'vaultRelPath' | 'attachments'>,
    info?: Pick<MaterialsInfoResult, 'materialsRoot' | 'workspaceRoot'> | null,
): string | null {
    const attachments = Array.isArray(item.attachments) ? item.attachments : []
    const pdfAttachments = attachments.filter((att) => looksLikePdf(att))
    const ordered = [
        ...pdfAttachments.filter((att) => att.role === 'primary'),
        ...pdfAttachments.filter((att) => att.role !== 'primary'),
    ]

    for (const att of ordered) {
        const fromMaterials = resolvePathAgainstRoots(att.materialsRelPath, 'materials', info)
        if (fromMaterials) return fromMaterials
        const fromVault = resolvePathAgainstRoots(att.vaultRelPath, 'vault', info)
        if (fromVault) return fromVault
    }

    if (
        item.assetType === 'pdf' ||
        looksLikePdf({ materialsRelPath: item.materialsRelPath, vaultRelPath: item.vaultRelPath })
    ) {
        const fromMaterials = resolvePathAgainstRoots(item.materialsRelPath, 'materials', info)
        if (fromMaterials) return fromMaterials
        const fromVault = resolvePathAgainstRoots(item.vaultRelPath, 'vault', info)
        if (fromVault) return fromVault
    }

    return null
}

/** 生成用于 Unimap / UniOffice 粘贴的多态 pointerRef DSL 字符串 */
export function formatPointerRefCopy(
    item: Pick<MaterialItemRecord, 'id' | 'pointerId'>,
    projection: PolymorphicProjection = 'card',
    params?: Record<string, unknown>,
): string {
    const pairs = [
        `id=${encodeURIComponent(item.pointerId)}`,
        `projection=${encodeURIComponent(projection)}`,
        `alias=${encodeURIComponent(`material://item/${item.id}`)}`,
    ]
    if (params && Object.keys(params).length > 0) {
        pairs.push(`params=${encodeURIComponent(JSON.stringify(params))}`)
    }
    return `::pref(${pairs.join('; ')})`
}

/** 将创作者列表格式化为逗号分隔文本 */
export function formatCreatorsText(creators: MaterialCreator[] | undefined): string {
    if (!Array.isArray(creators) || creators.length === 0) return ''
    return creators.map((c) => c.name).filter(Boolean).join(', ')
}

/** 解析表单输入的创作者列表（支持中英文逗号或分号分隔） */
export function parseCreatorsInput(raw: string): string[] {
    return raw
        .split(/[,，;；]+/)
        .map((s) => s.trim())
        .filter(Boolean)
}

export interface CitationTableRow {
    id: string
    pointerId: string
    title: string
    authorsText: string
    yearText: string
    venueText: string
    doiText: string
    tagsText: string
    citeKey: string
}

/** 为 Citation Table 视图格式化单条文献/原料行 */
export function formatCitationRow(item: MaterialItemRecord): CitationTableRow {
    const cf = item.customFields ?? {}
    const citeKey = typeof cf.citeKey === 'string' && cf.citeKey.trim() ? cf.citeKey.trim() : item.id
    return {
        id: item.id,
        pointerId: item.pointerId,
        title: item.title || '(无标题)',
        authorsText: formatCreatorsText(item.creators) || '-',
        yearText: typeof item.year === 'number' ? String(item.year) : '-',
        venueText: item.venue?.trim() || '-',
        doiText: item.doi?.trim() || (item.arxivId ? `arXiv:${item.arxivId}` : '-'),
        tagsText: (item.tags ?? []).map((t) => t.name).join(', ') || '-',
        citeKey,
    }
}

/** 检查若将 tagId 的父节点设置为 candidateParentId，是否在 Tag DAG 中形成环路 */
export function wouldCreateTagCycle(
    tags: ReadonlyArray<Pick<MaterialTagRecord, 'id' | 'parentTagId'>>,
    tagId: string,
    candidateParentId: string | null | undefined,
): boolean {
    if (!candidateParentId) return false
    if (candidateParentId === tagId) return true
    const byId = new Map(tags.map((t) => [t.id, t]))
    const visited = new Set<string>([tagId])
    let cursor: string | undefined = candidateParentId
    while (cursor) {
        if (visited.has(cursor)) return true
        visited.add(cursor)
        cursor = byId.get(cursor)?.parentTagId
    }
    return false
}

export interface FlatTagOption {
    id: string
    slug: string
    name: string
    depth: number
    parentTagId?: string
    color?: string
}

/** 展平 Tag DAG 树以便在下拉框或选择器中按层级缩进展示 */
export function flattenTagTree(nodes: ReadonlyArray<MaterialTagTreeNode>, depth = 0, seen = new Set<string>()): FlatTagOption[] {
    const out: FlatTagOption[] = []
    for (const node of nodes) {
        if (seen.has(node.id)) continue
        seen.add(node.id)
        out.push({
            id: node.id,
            slug: node.slug,
            name: node.name,
            depth,
            parentTagId: node.parentTagId,
            color: node.color,
        })
        if (Array.isArray(node.children) && node.children.length > 0) {
            out.push(...flattenTagTree(node.children, depth + 1, seen))
        }
    }
    return out
}

export interface StorageLocationBadge {
    zone: 'materialsRoot' | 'workspaceRoot' | 'externalUrl' | 'inline'
    label: string
    pathText: string
}

/** 生成三目录归属徽标描述 */
export function describeStorageLocation(item: Pick<MaterialItemRecord, 'materialsRelPath' | 'vaultRelPath' | 'sourceUrl'>): StorageLocationBadge {
    if (item.materialsRelPath) {
        return {
            zone: 'materialsRoot',
            label: 'materialsRoot',
            pathText: `materials://file/${item.materialsRelPath}`,
        }
    }
    if (item.vaultRelPath) {
        return {
            zone: 'workspaceRoot',
            label: 'workspaceRoot',
            pathText: `vault://${item.vaultRelPath}`,
        }
    }
    if (item.sourceUrl) {
        return {
            zone: 'externalUrl',
            label: 'URL',
            pathText: item.sourceUrl,
        }
    }
    return {
        zone: 'inline',
        label: 'Pointer',
        pathText: 'kernels.db',
    }
}

/** 构造 materials.search 请求参数，过滤掉空字段 */
export function buildSearchParams(
    filter: MaterialFilterAst & {
        sortBy?: 'createdAt' | 'updatedAt' | 'title' | 'rating' | 'year'
        sortDir?: 'asc' | 'desc'
        limit?: number
        offset?: number
    },
): MaterialFilterAst & {
    sortBy?: 'createdAt' | 'updatedAt' | 'title' | 'rating' | 'year'
    sortDir?: 'asc' | 'desc'
    limit?: number
    offset?: number
} {
    const out: ReturnType<typeof buildSearchParams> = {}
    if (filter.query && filter.query.trim()) out.query = filter.query.trim()
    if (filter.assetTypes && filter.assetTypes.length > 0) out.assetTypes = filter.assetTypes
    if (filter.triageStatuses && filter.triageStatuses.length > 0) out.triageStatuses = filter.triageStatuses
    if (filter.tagSlugs && filter.tagSlugs.length > 0) {
        out.tagSlugs = filter.tagSlugs
        out.includeSubtags = filter.includeSubtags !== false
    }
    if (filter.collectionId) out.collectionId = filter.collectionId
    if (filter.vaultDir) out.vaultDir = filter.vaultDir
    if (typeof filter.minRating === 'number' && filter.minRating > 0) out.minRating = filter.minRating
    if (typeof filter.yearFrom === 'number') out.yearFrom = filter.yearFrom
    if (typeof filter.yearTo === 'number') out.yearTo = filter.yearTo
    if (filter.sortBy) out.sortBy = filter.sortBy
    if (filter.sortDir) out.sortDir = filter.sortDir
    out.limit = filter.limit ?? 200
    if (typeof filter.offset === 'number') out.offset = filter.offset
    return out
}

/** 自动判别用户输入的文献标识是 DOI 还是 arXiv ID */
export function detectPaperIdentifier(raw: string): { sourceType: 'doi' | 'arxiv'; payload: string } | null {
    const trimmed = raw.trim()
    if (!trimmed) return null
    if (/arxiv/i.test(trimmed) || /^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(trimmed) || /^[a-z-]+\/\d{7}(?:v\d+)?$/i.test(trimmed)) {
        return { sourceType: 'arxiv', payload: trimmed }
    }
    if (/10\.\d{4,9}\/\S+/i.test(trimmed)) {
        return { sourceType: 'doi', payload: trimmed }
    }
    return null
}

/** 通过 pointer.sql 查询服务端已持久化的智能合集节点 */
export async function loadSmartCollections(
    client: Pick<GatewayRemoteClient, 'pointer'>,
): Promise<MaterialSmartCollectionRecord[]> {
    try {
        const rows = await client.pointer.sql<{
            id: string
            label: string
            props_json: string
            created_at: number
            updated_at: number
        }>({
            sql: "SELECT id, label, props_json, created_at, updated_at FROM nodes WHERE kind = 'material.smart_collection' ORDER BY updated_at DESC",
        })
        if (!Array.isArray(rows)) return []
        const list: MaterialSmartCollectionRecord[] = []
        for (const row of rows) {
            if (!row || typeof row.id !== 'string') continue
            let props: Record<string, unknown> = {}
            try {
                if (typeof row.props_json === 'string' && row.props_json) {
                    props = JSON.parse(row.props_json) as Record<string, unknown>
                }
            } catch {
                props = {}
            }
            const filterAst =
                props.filterAst && typeof props.filterAst === 'object' && !Array.isArray(props.filterAst)
                    ? (props.filterAst as MaterialFilterAst)
                    : {}
            const mode = props.mode === 'sql' || props.mode === 'cypher' ? props.mode : 'ast'
            list.push({
                id: row.id,
                pointerId: row.id,
                name: typeof props.name === 'string' && props.name.trim() ? props.name : row.label || row.id,
                description: typeof props.description === 'string' ? props.description : undefined,
                filterAst,
                mode,
                compiledQuery: typeof props.compiledQuery === 'string' ? props.compiledQuery : undefined,
                createdAt: Number(row.created_at) || 0,
                updatedAt: Number(row.updated_at) || 0,
            })
        }
        return list
    } catch {
        return []
    }
}

/** 构造面包屑路径段 */
export function buildBreadcrumbs(relDir: string): Array<{ label: string; path: string }> {
    const clean = relDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!clean) return []
    const parts = clean.split('/').filter(Boolean)
    const out: Array<{ label: string; path: string }> = []
    let acc = ''
    for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part
        out.push({ label: part, path: acc })
    }
    return out
}

/** 安全解析工作区/产物目录内相对路径，防止路径越界 */
export function resolveSpaceAbsPath(rootDir: string | undefined, relPath: string): string | null {
    if (!rootDir || !rootDir.trim()) return null
    const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
    const base = path.resolve(rootDir)
    const target = cleanRel ? path.resolve(base, cleanRel) : base
    const relCheck = path.relative(base, target)
    if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
        return null
    }
    return target
}

/** Workspace 文件扩展名过滤匹配 */
export function matchesWorkspaceExtFilter(
    name: string,
    kind: string,
    filter: WorkspaceExtFilter,
): boolean {
    if (kind === 'folder') return true
    if (filter === 'all') return true
    const lower = name.toLowerCase()
    switch (filter) {
        case '.um':
            return /\.(um|olook|mmd|mermaid)$/.test(lower)
        case '.udoc':
            return /\.udoc$/.test(lower)
        case '.ipynb':
            return /\.ipynb$/.test(lower)
        case 'office':
            return /\.(docx?|xlsx?|pptx?|csv|pdf)$/.test(lower)
        case '.md':
            return /\.(md|markdown|mdx)$/.test(lower)
        case 'code':
            return /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|cpp|cc|c|h|hpp|json|yaml|yml|toml|sh|css|html|sql)$/.test(lower)
        default:
            return true
    }
}

/** Product 产物类型过滤匹配 */
export function matchesProductTypeFilter(
    relPath: string,
    name: string,
    type: 'dir' | 'file',
    filter: ProductTypeFilter,
): boolean {
    if (type === 'dir') return true
    if (filter === 'all') return true
    const lowerName = name.toLowerCase()
    const lowerRel = relPath.replace(/\\/g, '/').toLowerCase()
    switch (filter) {
        case '.apkg':
            return /\.apkg$/.test(lowerName)
        case '.annotations':
            return /\.annotations(?:\.json|\.md)?$/.test(lowerName) || lowerRel.includes('annotations')
        case 'design':
            return /\.(svg|css|tokens\.json)$/.test(lowerName) || /(^|\/)(design|tokens)\//.test(lowerRel)
        case 'reports':
            return /\.(md|html|pdf|tex|bib|ris|json)$/.test(lowerName) || /(^|\/)(reports?|bibliography)\//.test(lowerRel)
        case '.xlsx':
            return /\.(xlsx?|csv)$/.test(lowerName)
        case '.ipynb':
            return /\.ipynb$/.test(lowerName)
        case 'bib':
            return /\.(bib|bibtex|ris|csl\.json)$/.test(lowerName) || lowerRel.includes('bibliography')
        default:
            return true
    }
}

/** 推断 product.bake 目标类型 */
export function inferBakeTargetType(relPath: string): 'unimap_file' | 'workspace_file' {
    return /\.(um|olook)$/i.test(relPath.trim()) ? 'unimap_file' : 'workspace_file'
}

/** 简单判断文件是否为二进制文件（避免直接以纯文本预览损坏界面） */
export function isLikelyBinaryFile(name: string): boolean {
    return /\.(pdf|png|jpe?g|gif|webp|ico|bmp|zip|gz|tar|apkg|xlsx?|docx?|pptx?|mp3|mp4|wav|mov|wasm|sqlite|db)$/i.test(
        name.trim(),
    )
}

/** 格式化文件字节数 */
export function formatBytes(bytes?: number): string {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '-'
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * 列出 Workspace 目录条目：
 * - 始终优先调用远端 `client.vault.listEntries({ dir })`（保持权威文件夹与 .um/.olook/.mmd 列表）
 * - 若本地可访问 `workspaceRoot`，补充同目录内非隐藏工作文件（如 .udoc / .ipynb / Office / .md / Code），按目录优先排序
 */
export async function listWorkspaceEntriesMerged(
    client: Pick<GatewayRemoteClient, 'vault'>,
    workspaceRoot: string | undefined,
    dir = '',
): Promise<WorkspaceExplorerEntry[]> {
    const cleanDir = dir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const remote = await client.vault.listEntries(cleanDir ? { dir: cleanDir } : {})
    const byPath = new Map<string, WorkspaceExplorerEntry>()
    for (const entry of remote) {
        byPath.set(entry.path, {
            name: entry.name,
            path: entry.path,
            kind: entry.kind,
            mtimeMs: entry.mtimeMs ?? 0,
        })
    }

    const absDir = resolveSpaceAbsPath(workspaceRoot, cleanDir)
    if (absDir) {
        try {
            const dirents = await fs.readdir(absDir, { withFileTypes: true })
            for (const d of dirents) {
                if (d.name.startsWith('.') || d.name === 'node_modules') continue
                const relPath = cleanDir ? `${cleanDir}/${d.name}` : d.name
                const existing = byPath.get(relPath)
                let stMtime = existing?.mtimeMs ?? 0
                let stSize = existing?.size
                try {
                    const st = await fs.stat(path.join(absDir, d.name))
                    stMtime = st.mtimeMs || stMtime
                    if (st.isFile()) stSize = st.size
                } catch {
                    // ignore stat error
                }
                if (existing) {
                    if (typeof stSize === 'number') existing.size = stSize
                    continue
                }
                byPath.set(relPath, {
                    name: d.name,
                    path: relPath,
                    kind: d.isDirectory() ? 'folder' : /\.(um|olook|mmd|mermaid)$/i.test(d.name) ? 'map' : 'file',
                    mtimeMs: stMtime,
                    size: stSize,
                })
            }
        } catch {
            // 远端服务或目录不可本地读取时，纯依赖 vault.listEntries
        }
    }

    const all = Array.from(byPath.values())
    all.sort((a, b) => {
        const aDir = a.kind === 'folder' ? 0 : 1
        const bDir = b.kind === 'folder' ? 0 : 1
        if (aDir !== bDir) return aDir - bDir
        if (aDir === 0) return a.name.localeCompare(b.name)
        return (b.mtimeMs || 0) - (a.mtimeMs || 0) || a.name.localeCompare(b.name)
    })
    return all
}

// ---------- Physical Unique ID & Obsidian Bases 逻辑视图纯辅助函数 ----------

/** 已声明归属到抽象资源集合（Materials / Workspace / Product）的物理目录挂载记录 */
export interface StorageMountRecord {
    id: string
    absPath: string
    role: StorageSpaceTab
    zoneSlug?: string
    label?: string
    readOnly?: boolean
    builtin?: boolean
    exists?: boolean
}

/** 解析后的物理唯一标识结构（兼容自定义挂载 <role>://mount/<mountId>/<relPath>） */
export interface ParsedPhysicalId {
    space: StorageSpaceTab
    relPath: string
    mountId?: string
    mountRelPath?: string
}

/** 构造全局唯一物理定位符 `${space}://${relPath}` */
export function buildPhysicalId(space: StorageSpaceTab, relPath: string): string {
    const cleanRel = String(relPath || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/\/+$/, '')
    return `${space}://${cleanRel}`
}

/** 构造自定义挂载物理定位符 `${role}://mount/${mountId}/${relPath}` */
export function buildMountPhysicalId(role: StorageSpaceTab, mountId: string, relPath = ''): string {
    const cleanMount = String(mountId || '').trim().replace(/^\/+|\/+$/g, '')
    const cleanRel = String(relPath || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/\/+$/, '')
    return cleanRel ? `${role}://mount/${cleanMount}/${cleanRel}` : `${role}://mount/${cleanMount}`
}

/** 解析全局唯一物理定位符 `${space}://${relPath}`（支持自定义挂载 `${space}://mount/${mountId}/${relPath}`） */
export function parsePhysicalId(physicalId: string): ParsedPhysicalId | null {
    const trimmed = String(physicalId || '').trim()
    const match = /^(materials|workspace|product):\/\/(.*)$/i.exec(trimmed)
    if (!match) return null
    const space = match[1]!.toLowerCase() as StorageSpaceTab
    const relPath = (match[2] || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/\/+$/, '')
    const mountMatch = /^mount\/([^/]+)(?:\/(.*))?$/i.exec(relPath)
    if (mountMatch && mountMatch[1]) {
        const mountId = mountMatch[1].trim()
        const mountRelPath = (mountMatch[2] || '')
            .replace(/\\/g, '/')
            .replace(/^\/+/, '')
            .replace(/\/+$/, '')
        return { space, relPath, mountId, mountRelPath }
    }
    return { space, relPath }
}

/** 解析任意 physicalId 或 (space, relPath) 为本地绝对路径（支持自定义挂载 <role>://mount/<mountId>/<relPath>） */
export function resolvePhysicalAbsPath(
    target: string | { space: StorageSpaceTab; relPath?: string; physicalId?: string },
    roots?: { materialsRoot?: string; workspaceRoot?: string; productRoot?: string },
    mounts?: ReadonlyArray<StorageMountRecord>,
): string | null {
    let parsed: ParsedPhysicalId | null = null
    if (typeof target === 'string') {
        parsed = parsePhysicalId(target)
    } else if (target && typeof target === 'object') {
        if (target.physicalId) {
            parsed = parsePhysicalId(target.physicalId)
        }
        if (!parsed && target.space) {
            const cleanRel = String(target.relPath || '')
                .replace(/\\/g, '/')
                .replace(/^\/+/, '')
                .replace(/\/+$/, '')
            parsed = parsePhysicalId(`${target.space}://${cleanRel}`)
        }
    }
    if (!parsed) return null

    if (parsed.mountId) {
        const matchedMount = (mounts ?? []).find(
            (m) => m && m.id === parsed!.mountId && (!m.role || m.role === parsed!.space),
        )
        if (!matchedMount || !matchedMount.absPath) return null
        return resolveSpaceAbsPath(matchedMount.absPath, parsed.mountRelPath || '')
    }

    const baseRoot = rootForSpace(roots, parsed.space)
    return resolveSpaceAbsPath(baseRoot, parsed.relPath)
}

/** 返回 5 个内置默认逻辑视图（当 storage.views.* RPC 未挂载或离线时作为优雅降级） */
export function buildDefaultBaseViews(): StorageBaseView[] {
    return [
        {
            id: 'builtin:all-files',
            name: '全部文件',
            description: '跨 Materials / Workspace / Product 全域视图',
            builtin: true,
            source: { spaces: ['materials', 'workspace', 'product'] },
            layout: 'table',
            columns: ['name', 'space', 'zone', 'ext', 'tags', 'mtime'],
            groupBy: 'none',
            sortBy: 'mtimeDesc',
        },
        {
            id: 'builtin:recent-workspace',
            name: '最近工作区',
            description: 'Workspace 按插件分区汇总',
            builtin: true,
            source: { spaces: ['workspace'] },
            layout: 'list',
            groupBy: 'zone',
            sortBy: 'mtimeDesc',
        },
        {
            id: 'builtin:papers-library',
            name: '学术文献库',
            description: 'Materials 文献卡片视图',
            builtin: true,
            source: { spaces: ['materials'], zoneSlugs: ['papers'] },
            layout: 'cards',
            groupBy: 'none',
            sortBy: 'yearDesc',
        },
        {
            id: 'builtin:triage-board',
            name: '整理看板',
            description: '按整理状态分列的看板视图',
            builtin: true,
            source: { spaces: ['materials', 'workspace'] },
            layout: 'board',
            groupBy: 'triageStatus',
            sortBy: 'mtimeDesc',
        },
        {
            id: 'builtin:product-deliverables',
            name: '交付产物',
            description: 'Product 域已固化输出',
            builtin: true,
            source: { spaces: ['product'] },
            layout: 'table',
            columns: ['name', 'space', 'zone', 'ext', 'mtime'],
            groupBy: 'zone',
            sortBy: 'mtimeDesc',
        },
    ]
}

function normalizeExtToken(raw: string | undefined): string {
    const clean = String(raw || '').trim().toLowerCase()
    if (!clean) return ''
    return clean.startsWith('.') ? clean : `.${clean}`
}

/** 提取指定字段在条目上的原始值（供 evaluateFilterGroup 求值） */
function extractFilterFieldValues(
    item: StorageEntryRecord,
    field: string,
): { present: boolean; values: Array<string | number | boolean> } {
    const f = String(field || '').trim()
    if (!f) return { present: false, values: [] }

    if (f === 'file.name') {
        const v = String(item.name || item.title || '').trim()
        return { present: Boolean(v), values: v ? [v] : [] }
    }
    if (f === 'file.path') {
        const v = String(item.relPath || '').trim()
        return { present: Boolean(v), values: v ? [v] : [] }
    }
    if (f === 'file.space') {
        const v = String(item.space || '').trim()
        return { present: Boolean(v), values: v ? [v] : [] }
    }
    if (f === 'file.zone') {
        const vals = [item.zoneSlug, item.zoneName].map((x) => String(x || '').trim()).filter(Boolean)
        return { present: vals.length > 0, values: vals }
    }
    if (f === 'file.ext') {
        const ext = normalizeExtToken(item.ext || path.posix.extname(item.name || item.relPath))
        return { present: Boolean(ext), values: ext ? [ext] : [] }
    }
    if (f === 'file.tags') {
        const tags = Array.isArray(item.tags) ? item.tags.map((t) => String(t || '').trim()).filter(Boolean) : []
        return { present: tags.length > 0, values: tags }
    }
    if (f === 'status') {
        const st = String(item.status || item.triageStatus || '').trim()
        return { present: Boolean(st), values: st ? [st] : [] }
    }
    if (f === 'rating') {
        if (typeof item.rating === 'number' && Number.isFinite(item.rating)) {
            return { present: true, values: [item.rating] }
        }
        return { present: false, values: [] }
    }
    if (f === 'note') {
        const n = String(item.note || '').trim()
        return { present: Boolean(n), values: n ? [n] : [] }
    }
    if (f.startsWith('prop.')) {
        const key = f.slice(5).trim()
        const props = item.properties && typeof item.properties === 'object' ? item.properties : {}
        if (!key || !Object.prototype.hasOwnProperty.call(props, key)) {
            return { present: false, values: [] }
        }
        const raw = props[key]
        if (raw === undefined || raw === null || raw === '') {
            return { present: false, values: [] }
        }
        if (Array.isArray(raw)) {
            const arr = raw.map((x) => String(x ?? '').trim()).filter(Boolean)
            return { present: arr.length > 0, values: arr }
        }
        return { present: true, values: [raw] }
    }
    return { present: false, values: [] }
}

function evaluateSingleFilterRule(item: StorageEntryRecord, rule: StorageBaseFilterRule): boolean {
    if (!rule || typeof rule.field !== 'string' || !rule.field.trim()) return true
    const { present, values } = extractFilterFieldValues(item, rule.field)
    const op = rule.op

    if (op === 'exists') return present
    if (op === 'notExists') return !present

    const rawExpected = String(rule.value ?? '').trim()
    const expectedLower = rawExpected.toLowerCase()
    const strValues = values.map((v) => String(v))
    const lowerValues = strValues.map((s) => s.trim().toLowerCase())

    if (op === 'eq') {
        if (!present) return false
        if (rule.field === 'file.ext') {
            const normExp = normalizeExtToken(rawExpected)
            return lowerValues.some((v) => v === normExp)
        }
        return lowerValues.some((v) => v === expectedLower)
    }
    if (op === 'neq') {
        if (!present) return true
        if (rule.field === 'file.ext') {
            const normExp = normalizeExtToken(rawExpected)
            return !lowerValues.some((v) => v === normExp)
        }
        return !lowerValues.some((v) => v === expectedLower)
    }
    if (op === 'contains') {
        if (!present) return false
        return lowerValues.some((v) => v.includes(expectedLower))
    }
    if (op === 'notContains') {
        if (!present) return true
        return !lowerValues.some((v) => v.includes(expectedLower))
    }
    if (op === 'matches' || op === 'notMatches') {
        if (!rawExpected) return op === 'matches'
        let re: RegExp
        try {
            re = new RegExp(rawExpected, 'i')
        } catch {
            return op === 'notMatches'
        }
        const matched = present && strValues.some((v) => re.test(v))
        return op === 'matches' ? matched : !matched
    }
    if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
        if (!present || !rawExpected) return false
        const expNum = Number(rawExpected)
        const expIsNum = Number.isFinite(expNum)
        return values.some((val) => {
            const vNum = typeof val === 'number' ? val : Number(String(val))
            if (expIsNum && Number.isFinite(vNum)) {
                if (op === 'gt') return vNum > expNum
                if (op === 'gte') return vNum >= expNum
                if (op === 'lt') return vNum < expNum
                return vNum <= expNum
            }
            const cmp = String(val).localeCompare(rawExpected)
            if (op === 'gt') return cmp > 0
            if (op === 'gte') return cmp >= 0
            if (op === 'lt') return cmp < 0
            return cmp <= 0
        })
    }
    return true
}

/** Bases V2 纯函数筛选求值器：支持元数据字段、prop.<key>、正则 matches/notMatches、数值比较与 AND/OR/negate */
export function evaluateFilterGroup(
    item: StorageEntryRecord,
    group?: StorageBaseFilterGroup | null,
): boolean {
    if (!group || !Array.isArray(group.rules) || group.rules.length === 0) {
        return true
    }
    const validRules = group.rules.filter((r) => r && typeof r.field === 'string' && r.field.trim())
    if (validRules.length === 0) return true
    const matched =
        group.combinator === 'or'
            ? validRules.some((r) => evaluateSingleFilterRule(item, r))
            : validRules.every((r) => evaluateSingleFilterRule(item, r))
    return group.negate ? !matched : matched
}

/** 从 StorageBaseView 解析当前生效的展现形式（Form 与 View 筛选集分离，同时向后兼容顶层 layout/groupBy/sortBy） */
export function getEffectiveBaseForm(view: Partial<StorageBaseView> | null | undefined): {
    id: string
    name: string
    type: StorageBaseLayout
    columns?: string[]
    groupBy: StorageBaseGroupBy
    sortBy: StorageBaseSortBy
} {
    const forms = Array.isArray(view?.forms) ? view!.forms! : []
    const active =
        (view?.activeFormId ? forms.find((f) => f.id === view.activeFormId) : undefined) ?? forms[0]
    const type: StorageBaseLayout = active?.type || view?.layout || 'table'
    const groupBy: StorageBaseGroupBy = active?.groupBy || view?.groupBy || 'none'
    const sortBy: StorageBaseSortBy = active?.sortBy || view?.sortBy || 'mtimeDesc'
    return {
        id: active?.id || `form:${type}`,
        name: active?.name || type,
        type,
        columns: active?.columns || view?.columns,
        groupBy,
        sortBy,
    }
}

/** 按 StorageBaseView 的 source / filter / sortBy 对条目列表进行纯函数过滤与排序 */
export function filterAndSortBaseItems(
    items: ReadonlyArray<StorageEntryRecord>,
    view: Partial<StorageBaseView> | null | undefined,
): StorageEntryRecord[] {
    const spaces = Array.isArray(view?.source?.spaces) && view!.source!.spaces.length > 0
        ? new Set(view!.source!.spaces)
        : null
    const zoneSlugs = Array.isArray(view?.source?.zoneSlugs) && view!.source!.zoneSlugs.length > 0
        ? new Set(view!.source!.zoneSlugs.map((z) => String(z || '').trim().toLowerCase()).filter(Boolean))
        : null
    const collectionId = view?.source?.collectionId ? String(view.source.collectionId).trim() : ''

    const filter = view?.filter
    const query = filter?.query ? String(filter.query).trim().toLowerCase() : ''
    const exts = Array.isArray(filter?.exts) && filter.exts.length > 0
        ? new Set(filter.exts.map((e) => normalizeExtToken(e)).filter(Boolean))
        : null
    const tags = Array.isArray(filter?.tags) && filter.tags.length > 0
        ? new Set(filter.tags.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean))
        : null
    const rawTriage = filter?.triageStatus
    const triageList = Array.isArray(rawTriage)
        ? rawTriage
        : typeof rawTriage === 'string' && rawTriage.trim()
          ? [rawTriage.trim()]
          : []
    const triageSet = triageList.length > 0
        ? new Set(triageList.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean))
        : null
    const minRating = typeof filter?.minRating === 'number' && Number.isFinite(filter.minRating) ? filter.minRating : 0
    const propFilters = Array.isArray(filter?.properties)
        ? filter!.properties.filter((p) => p && typeof p.key === 'string' && p.key.trim())
        : []
    const hasNote = Boolean(filter?.hasNote)

    const filtered = items.filter((item) => {
        if (!item) return false
        if (spaces && !spaces.has(item.space)) return false
        if (zoneSlugs) {
            const zSlug = String(item.zoneSlug || '').trim().toLowerCase()
            const zName = String(item.zoneName || '').trim().toLowerCase()
            if (!zoneSlugs.has(zSlug) && !zoneSlugs.has(zName)) return false
        }
        if (collectionId) {
            if (!Array.isArray(item.collections) || !item.collections.includes(collectionId)) return false
        }
        if (exts) {
            const itemExt = normalizeExtToken(item.ext || path.posix.extname(item.name || item.relPath))
            if (!itemExt || !exts.has(itemExt)) return false
        }
        if (tags) {
            const itemTags = Array.isArray(item.tags) ? item.tags.map((t) => String(t || '').trim().toLowerCase()) : []
            if (!itemTags.some((t) => tags.has(t))) return false
        }
        if (triageSet) {
            const st = String(item.triageStatus || item.status || '').trim().toLowerCase()
            if (!st || !triageSet.has(st)) return false
        }
        if (minRating > 0) {
            if (typeof item.rating !== 'number' || item.rating < minRating) return false
        }
        if (hasNote) {
            if (typeof item.note !== 'string' || !item.note.trim()) return false
        }
        if (propFilters.length > 0) {
            const props = item.properties && typeof item.properties === 'object' ? item.properties : {}
            for (const pf of propFilters) {
                const key = pf.key.trim()
                const hasKey = Object.prototype.hasOwnProperty.call(props, key) && props[key] !== undefined && props[key] !== null && props[key] !== ''
                if (pf.op === 'exists') {
                    if (!hasKey) return false
                    continue
                }
                if (!hasKey) return false
                const rawVal = props[key]
                const expected = String(pf.value ?? '').trim().toLowerCase()
                if (pf.op === 'eq') {
                    if (Array.isArray(rawVal)) {
                        if (!rawVal.some((v) => String(v).trim().toLowerCase() === expected)) return false
                    } else if (String(rawVal).trim().toLowerCase() !== expected) {
                        return false
                    }
                } else if (pf.op === 'contains') {
                    const text = Array.isArray(rawVal)
                        ? rawVal.map((v) => String(v)).join(' ').toLowerCase()
                        : String(rawVal).toLowerCase()
                    if (!text.includes(expected)) return false
                }
            }
        }
        if (query) {
            const propTokens =
                item.properties && typeof item.properties === 'object'
                    ? Object.entries(item.properties).flatMap(([k, v]) => [k, Array.isArray(v) ? v.join(' ') : String(v)])
                    : []
            const haystack = [
                item.title,
                item.name,
                item.relPath,
                item.physicalId,
                item.zoneName,
                item.zoneSlug,
                item.venue,
                item.note,
                ...(Array.isArray(item.tags) ? item.tags : []),
                ...propTokens,
            ]
                .filter(Boolean)
                .join(' ')
                .toLowerCase()
            if (!haystack.includes(query)) return false
        }
        if (view?.filterGroup && Array.isArray(view.filterGroup.rules) && view.filterGroup.rules.length > 0) {
            if (!evaluateFilterGroup(item, view.filterGroup)) return false
        }
        return true
    })

    const effectiveForm = getEffectiveBaseForm(view)
    const sortBy: StorageBaseSortBy = effectiveForm.sortBy || 'mtimeDesc'
    const sorted = filtered.slice()
    sorted.sort((a, b) => {
        if (sortBy === 'nameAsc') {
            return String(a.title || a.name).localeCompare(String(b.title || b.name))
        }
        if (sortBy === 'ratingDesc') {
            const diff = (b.rating ?? -1) - (a.rating ?? -1)
            if (diff !== 0) return diff
            return (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0)
        }
        if (sortBy === 'yearDesc') {
            const diff = (b.year ?? -1) - (a.year ?? -1)
            if (diff !== 0) return diff
            return String(a.title || a.name).localeCompare(String(b.title || b.name))
        }
        const mDiff = (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0)
        if (mDiff !== 0) return mDiff
        return String(a.title || a.name).localeCompare(String(b.title || b.name))
    })
    return sorted
}

const SPACE_GROUP_LABELS: Record<StorageSpaceTab, string> = {
    materials: 'Materials',
    workspace: 'Workspace',
    product: 'Product',
}

const TRIAGE_GROUP_LABELS: Record<string, string> = {
    inbox: '待整理',
    curated: '已整理',
    archived: '已封存',
    unassigned: '未分类',
}

/** 按指定维度对逻辑视图条目进行分组 */
export function groupBaseItems(
    items: ReadonlyArray<StorageEntryRecord>,
    groupBy: StorageBaseGroupBy = 'none',
): StorageBaseGroup[] {
    if (!items.length) return []
    if (!groupBy || groupBy === 'none') {
        return [{ key: 'all', label: '全部', items: items.slice() }]
    }

    const groups = new Map<string, StorageBaseGroup>()
    const ensureGroup = (key: string, label: string): StorageBaseGroup => {
        let g = groups.get(key)
        if (!g) {
            g = { key, label, items: [] }
            groups.set(key, g)
        }
        return g
    }

    if (groupBy === 'space') {
        for (const sp of ALL_SPACES) {
            const matched = items.filter((it) => it.space === sp)
            if (matched.length > 0) {
                groups.set(sp, { key: sp, label: SPACE_GROUP_LABELS[sp], items: matched })
            }
        }
        return Array.from(groups.values())
    }

    if (groupBy === 'triageStatus') {
        const order = ['inbox', 'curated', 'archived', 'unassigned']
        for (const item of items) {
            const raw = String(item.triageStatus || '').trim().toLowerCase()
            const key = raw || 'unassigned'
            const label = TRIAGE_GROUP_LABELS[key] || item.triageStatus || '未分类'
            ensureGroup(key, label).items.push(item)
        }
        return Array.from(groups.values()).sort((a, b) => {
            const ia = order.indexOf(a.key)
            const ib = order.indexOf(b.key)
            if (ia !== -1 && ib !== -1) return ia - ib
            if (ia !== -1) return -1
            if (ib !== -1) return 1
            return a.label.localeCompare(b.label)
        })
    }

    if (groupBy === 'zone') {
        for (const item of items) {
            const key = (item.zoneSlug || item.zoneName || 'unassigned').toLowerCase()
            const label = item.zoneName || item.zoneSlug || '未分区'
            ensureGroup(key, label).items.push(item)
        }
        return Array.from(groups.values()).sort((a, b) => a.label.localeCompare(b.label))
    }

    // ext
    for (const item of items) {
        const norm = normalizeExtToken(item.ext || path.posix.extname(item.name || item.relPath))
        const key = norm || 'none'
        const label = norm || '无扩展名'
        ensureGroup(key, label).items.push(item)
    }
    return Array.from(groups.values()).sort((a, b) => a.label.localeCompare(b.label))
}

/** 将现有三域数据合成为本地降级 StorageEntryRecord[]（当 storage.views.query 尚未挂载时使用） */
export function buildFallbackStorageEntries(input: {
    materials?: ReadonlyArray<MaterialItemRecord>
    workspaceEntries?: ReadonlyArray<WorkspaceExplorerEntry>
    productEntries?: ReadonlyArray<ProductExplorerEntry>
    storageZones?: StorageZonesSnapshot | null
}): StorageEntryRecord[] {
    const out: StorageEntryRecord[] = []
    const matZones = getZonesForSpace(input.storageZones, 'materials')
    const wsZones = getZonesForSpace(input.storageZones, 'workspace')
    const prodZones = getZonesForSpace(input.storageZones, 'product')

    for (const item of input.materials ?? []) {
        const rawRel = item.materialsRelPath || item.vaultRelPath || `item/${item.id}`
        const { rel } = stripSchemePath(rawRel)
        const cleanRel = normalizeRelPath(rel) || `item/${item.id}`
        const name = path.posix.basename(cleanRel) || item.title || item.id
        const ext = normalizeExtToken(path.posix.extname(name))
        const matchedZone = matZones.find((z) => matchesMaterialZone(item, z))
        const space: StorageSpaceTab = !item.materialsRelPath && item.vaultRelPath ? 'workspace' : 'materials'
        out.push({
            physicalId: buildPhysicalId(space, cleanRel),
            space,
            relPath: cleanRel,
            name,
            ext,
            zoneSlug: matchedZone?.slug || (item.assetType === 'paper' ? 'papers' : undefined),
            zoneName: matchedZone?.name || (item.assetType === 'paper' ? 'Papers' : undefined),
            kind: item.assetType || 'material',
            mtimeMs: item.updatedAt || item.createdAt,
            materialId: item.id,
            materialType: item.assetType,
            title: item.title,
            year: item.year,
            venue: item.venue,
            triageStatus: item.triageStatus,
            rating: item.rating,
            tags: Array.isArray(item.tags) ? item.tags.map((t) => t.name || t.slug).filter(Boolean) : [],
            collections: Array.isArray(item.collectionIds) ? item.collectionIds.slice() : [],
        })
    }

    for (const entry of input.workspaceEntries ?? []) {
        if (entry.kind === 'folder') continue
        const cleanRel = normalizeRelPath(entry.path)
        const zone = findZoneByRelPath(wsZones, cleanRel)
        const inferredSlug = !zone ? inferWorkspaceEntryZoneSlug(entry) : null
        const matchedZone = zone || (inferredSlug ? wsZones.find((z) => z.slug === inferredSlug) : null)
        out.push({
            physicalId: buildPhysicalId('workspace', cleanRel),
            space: 'workspace',
            relPath: cleanRel,
            name: entry.name,
            ext: normalizeExtToken(path.posix.extname(entry.name)),
            zoneSlug: matchedZone?.slug,
            zoneName: matchedZone?.name,
            kind: entry.kind,
            sizeBytes: entry.size,
            mtimeMs: entry.mtimeMs,
        })
    }

    for (const entry of input.productEntries ?? []) {
        if (entry.type === 'dir') continue
        const cleanRel = normalizeRelPath(entry.relPath)
        const matchedZone = findZoneByRelPath(prodZones, cleanRel)
        out.push({
            physicalId: buildPhysicalId('product', cleanRel),
            space: 'product',
            relPath: cleanRel,
            name: entry.name,
            ext: normalizeExtToken(path.posix.extname(entry.name)),
            zoneSlug: matchedZone?.slug,
            zoneName: matchedZone?.name,
            kind: 'product',
            sizeBytes: entry.size,
            mtimeMs: entry.mtimeMs,
        })
    }

    return out
}

/** 拉取已保存的逻辑视图列表；RPC 未挂载或失败时优雅降级到 5 个内置视图 */
export async function fetchStorageBaseViews(
    client: Pick<GatewayRemoteClient, 'call'>,
): Promise<StorageBaseView[]> {
    try {
        const res = await client.call<{ views?: StorageBaseView[] }>('storage', 'views.list', {})
        if (res && Array.isArray(res.views) && res.views.length > 0) {
            return res.views
        }
        return buildDefaultBaseViews()
    } catch {
        return buildDefaultBaseViews()
    }
}

/** 新增或更新逻辑视图（通过 storage.views.upsert） */
export async function upsertStorageBaseView(
    client: Pick<GatewayRemoteClient, 'call'>,
    view: StorageBaseView,
): Promise<StorageBaseView> {
    const res = await client.call<{ view?: StorageBaseView }>('storage', 'views.upsert', { view })
    return res?.view ?? view
}

/** 删除自定义逻辑视图（通过 storage.views.delete） */
export async function deleteStorageBaseView(
    client: Pick<GatewayRemoteClient, 'call'>,
    id: string,
): Promise<{ ok: boolean; id: string }> {
    const res = await client.call<{ ok?: boolean; id?: string }>('storage', 'views.delete', { id })
    return { ok: res?.ok !== false, id: res?.id ?? id }
}

/** 查询逻辑视图条目（通过 storage.views.query），RPC 不可用时用本地 fallbackEntries 过滤排序 */
export async function queryStorageBaseView(
    client: Pick<GatewayRemoteClient, 'call'>,
    params: { viewId?: string; view?: StorageBaseView; limit?: number },
    fallbackEntries?: ReadonlyArray<StorageEntryRecord>,
    fallbackViews?: ReadonlyArray<StorageBaseView>,
): Promise<StorageBaseQueryResult> {
    try {
        const res = await client.call<StorageBaseQueryResult>('storage', 'views.query', params)
        if (res && Array.isArray(res.items)) {
            return {
                view: res.view ?? params.view ?? buildDefaultBaseViews()[0]!,
                total: typeof res.total === 'number' ? res.total : res.items.length,
                items: res.items,
            }
        }
    } catch {
        // graceful fallback below
    }
    const views = fallbackViews && fallbackViews.length > 0 ? fallbackViews : buildDefaultBaseViews()
    const targetView =
        params.view ??
        (params.viewId ? views.find((v) => v.id === params.viewId) : undefined) ??
        views[0]!
    const filtered = filterAndSortBaseItems(fallbackEntries ?? [], targetView)
    const limited = typeof params.limit === 'number' && params.limit > 0 ? filtered.slice(0, params.limit) : filtered
    return {
        view: targetView,
        total: filtered.length,
        items: limited,
        fallback: true,
    }
}

/** 读取指定 physicalId 的自定义属性与注释（storage.meta.get） */
export async function getStorageEntryMeta(
    client: Pick<GatewayRemoteClient, 'call'>,
    physicalId: string,
): Promise<StorageEntryMeta | null> {
    try {
        const res = await client.call<{ meta?: StorageEntryMeta | null }>('storage', 'meta.get', { physicalId })
        return res?.meta ?? null
    } catch {
        return null
    }
}

/** 写入或更新指定 physicalId 的自定义属性与注释（storage.meta.upsert） */
export async function upsertStorageEntryMeta(
    client: Pick<GatewayRemoteClient, 'call'>,
    payload: {
        physicalId: string
        entryKind?: string
        note?: string
        tags?: string[]
        rating?: number
        status?: string
        properties?: Record<string, StoragePropertyValue>
    },
): Promise<StorageEntryMeta> {
    const res = await client.call<{ meta?: StorageEntryMeta }>('storage', 'meta.upsert', payload)
    if (res?.meta) return res.meta
    const parsed = parsePhysicalId(payload.physicalId)
    return {
        physicalId: payload.physicalId,
        space: parsed?.space ?? 'workspace',
        relPath: parsed?.relPath ?? '',
        entryKind: payload.entryKind ?? 'file',
        note: payload.note,
        tags: payload.tags,
        rating: payload.rating,
        status: payload.status,
        properties: payload.properties ?? {},
        updatedAt: Date.now(),
    }
}

/** 获取全局已使用的自定义属性键列表（storage.meta.listKeys），用于自动补全与属性筛选 */
export async function listStorageMetaKeys(
    client: Pick<GatewayRemoteClient, 'call'>,
): Promise<string[]> {
    try {
        const res = await client.call<{ keys?: string[] }>('storage', 'meta.listKeys', {})
        if (res && Array.isArray(res.keys)) {
            return res.keys.map((k) => String(k || '').trim()).filter(Boolean)
        }
        return []
    } catch {
        return []
    }
}

// ---------- 物理目录挂载声明（storage.mounts.*） ----------

/** 规范化单条物理目录挂载记录 */
export function normalizeStorageMount(
    raw: Partial<StorageMountRecord> | null | undefined,
): StorageMountRecord | null {
    if (!raw || typeof raw !== 'object') return null
    const role = raw.role
    if (role !== 'materials' && role !== 'workspace' && role !== 'product') return null
    const absPath = String(raw.absPath || '').trim()
    if (!absPath) return null
    const builtin = Boolean(raw.builtin)
    const id = String(raw.id || '').trim() || (builtin ? `builtin:${role}` : `mount:${role}:${path.basename(absPath) || 'dir'}`)
    const label = String(raw.label || '').trim() || path.basename(absPath) || absPath
    const zoneSlug = typeof raw.zoneSlug === 'string' && raw.zoneSlug.trim() ? raw.zoneSlug.trim().toLowerCase() : undefined
    const out: StorageMountRecord = {
        id,
        absPath,
        role,
        label,
        builtin,
    }
    if (zoneSlug) out.zoneSlug = zoneSlug
    if (typeof raw.readOnly === 'boolean') out.readOnly = raw.readOnly
    if (typeof raw.exists === 'boolean') out.exists = raw.exists
    return out
}

/** 根据三域根目录构造默认内置挂载降级列表 */
export function buildFallbackMounts(
    roots?: { materialsRoot?: string; workspaceRoot?: string; productRoot?: string },
    role?: StorageSpaceTab,
): StorageMountRecord[] {
    const roles = role ? [role] : ALL_SPACES
    const out: StorageMountRecord[] = []
    for (const r of roles) {
        const absPath = rootForSpace(roots, r).trim()
        if (!absPath) continue
        out.push({
            id: `builtin:${r}`,
            absPath,
            role: r,
            label: path.basename(absPath) || absPath,
            builtin: true,
            exists: true,
        })
    }
    return out
}

/** 规范化并合并服务端返回的挂载列表（按内置优先、同角色去重、缺省根目录自动补齐） */
export function normalizeStorageMounts(
    rawMounts: ReadonlyArray<Partial<StorageMountRecord>> | null | undefined,
    fallbackRoots?: { materialsRoot?: string; workspaceRoot?: string; productRoot?: string },
    role?: StorageSpaceTab,
): StorageMountRecord[] {
    const out: StorageMountRecord[] = []
    const seenIds = new Set<string>()
    const seenRolePaths = new Set<string>()

    for (const raw of rawMounts ?? []) {
        const norm = normalizeStorageMount(raw)
        if (!norm) continue
        if (role && norm.role !== role) continue
        const rpKey = `${norm.role}:${path.resolve(norm.absPath)}`
        if (seenIds.has(norm.id) || seenRolePaths.has(rpKey)) continue
        seenIds.add(norm.id)
        seenRolePaths.add(rpKey)
        out.push(norm)
    }

    for (const fb of buildFallbackMounts(fallbackRoots, role)) {
        const hasBuiltinForRole = out.some((m) => m.role === fb.role && m.builtin)
        const rpKey = `${fb.role}:${path.resolve(fb.absPath)}`
        if (!hasBuiltinForRole && !seenIds.has(fb.id) && !seenRolePaths.has(rpKey)) {
            seenIds.add(fb.id)
            seenRolePaths.add(rpKey)
            out.push(fb)
        }
    }

    const roleOrder: Record<StorageSpaceTab, number> = { materials: 0, workspace: 1, product: 2 }
    out.sort((a, b) => {
        if (roleOrder[a.role] !== roleOrder[b.role]) return roleOrder[a.role] - roleOrder[b.role]
        if (Boolean(a.builtin) !== Boolean(b.builtin)) return a.builtin ? -1 : 1
        return String(a.label || a.absPath).localeCompare(String(b.label || b.absPath))
    })
    return out
}

/** 拉取已声明的物理目录挂载（storage.mounts.list），RPC 未挂载时优雅降级到默认三域根目录 */
export async function fetchStorageMounts(
    client: Pick<GatewayRemoteClient, 'call'>,
    fallbackRoots?: { materialsRoot?: string; workspaceRoot?: string; productRoot?: string },
    role?: StorageSpaceTab,
): Promise<StorageMountRecord[]> {
    try {
        const res = await client.call<{ mounts?: Partial<StorageMountRecord>[] }>(
            'storage',
            'mounts.list',
            role ? { role } : {},
        )
        if (res && Array.isArray(res.mounts)) {
            return normalizeStorageMounts(res.mounts, fallbackRoots, role)
        }
        return buildFallbackMounts(fallbackRoots, role)
    } catch {
        return buildFallbackMounts(fallbackRoots, role)
    }
}

/** 声明或更新物理目录归属（storage.mounts.upsert） */
export async function upsertStorageMount(
    client: Pick<GatewayRemoteClient, 'call'>,
    payload: {
        absPath: string
        role: StorageSpaceTab
        zoneSlug?: string
        label?: string
        readOnly?: boolean
    },
): Promise<StorageMountRecord> {
    const res = await client.call<{ mount?: Partial<StorageMountRecord> }>('storage', 'mounts.upsert', payload)
    const norm = normalizeStorageMount(res?.mount)
    if (norm) return norm
    return (
        normalizeStorageMount({
            id: `mount:${payload.role}:${Date.now().toString(36)}`,
            absPath: payload.absPath,
            role: payload.role,
            zoneSlug: payload.zoneSlug,
            label: payload.label,
            readOnly: payload.readOnly,
            builtin: false,
            exists: true,
        }) as StorageMountRecord
    )
}

/** 取消自定义物理目录的逻辑归属声明（storage.mounts.delete，不删除磁盘文件） */
export async function deleteStorageMount(
    client: Pick<GatewayRemoteClient, 'call'>,
    id: string,
): Promise<{ ok: boolean; id: string }> {
    const res = await client.call<{ ok?: boolean; id?: string }>('storage', 'mounts.delete', { id })
    return { ok: res?.ok !== false, id: res?.id ?? id }
}

// ---------- 全局文件表字段 Schema（只读物理字段 vs 可追加编辑字段）与单元格 Patch ----------

export type StorageFieldValueType = 'text' | 'tags' | 'number' | 'select' | 'date' | 'boolean'

export interface StorageFieldDefinition {
    key: string
    label: string
    valueType: StorageFieldValueType
    readonly?: boolean
    builtin?: boolean
    options?: string[]
}

export interface StorageSchemaSnapshot {
    readonlyFields: StorageFieldDefinition[]
    appendableFields: StorageFieldDefinition[]
    fallback?: boolean
}

export const DEFAULT_READONLY_FIELDS: readonly StorageFieldDefinition[] = [
    { key: 'name', label: '名称', valueType: 'text', readonly: true, builtin: true },
    { key: 'space', label: '资源集合', valueType: 'text', readonly: true, builtin: true },
    { key: 'zone', label: '分区', valueType: 'text', readonly: true, builtin: true },
    { key: 'ext', label: '扩展名', valueType: 'text', readonly: true, builtin: true },
    { key: 'mtime', label: '修改时间', valueType: 'date', readonly: true, builtin: true },
]

export const DEFAULT_APPENDABLE_FIELDS: readonly StorageFieldDefinition[] = [
    { key: 'tags', label: '标签', valueType: 'tags', readonly: false, builtin: true },
    { key: 'note', label: '批注', valueType: 'text', readonly: false, builtin: true },
    {
        key: 'status',
        label: '状态',
        valueType: 'select',
        readonly: false,
        builtin: true,
        options: ['inbox', 'to-read', 'reading', 'processed', 'archived'],
    },
    { key: 'rating', label: '评分', valueType: 'number', readonly: false, builtin: true },
]

const READONLY_FIELD_KEY_SET = new Set<string>([
    'name',
    'title',
    'space',
    'zone',
    'ext',
    'mtime',
    'mtimeMs',
    'size',
    'relPath',
    'physicalId',
    'file.name',
    'file.space',
    'file.zone',
    'file.ext',
    'file.mtime',
    'file.path',
])

const BUILTIN_APPENDABLE_KEY_SET = new Set<string>(['tags', 'note', 'status', 'rating'])

/** 判断字段是否属于物理只读字段 */
export function isReadonlyStorageField(key: string): boolean {
    const clean = String(key || '').trim()
    if (!clean) return true
    return READONLY_FIELD_KEY_SET.has(clean)
}

/** 规范化可追加字段键名：内置字段保留原名，其余自定义字段统一归一为 prop.<key> */
export function normalizeStorageFieldKey(rawKey: string): string {
    const clean = String(rawKey || '').trim()
    if (!clean) return ''
    if (BUILTIN_APPENDABLE_KEY_SET.has(clean)) return clean
    if (clean.startsWith('prop.')) {
        const suffix = clean.slice(5).trim().replace(/\s+/g, '_')
        return suffix ? `prop.${suffix}` : ''
    }
    const suffix = clean.replace(/\s+/g, '_')
    return suffix ? `prop.${suffix}` : ''
}

/** 将字段归类为 readonly 或 appendable */
export function categorizeStorageField(
    key: string,
    schema?: Pick<StorageSchemaSnapshot, 'readonlyFields' | 'appendableFields'> | null,
): 'readonly' | 'appendable' {
    const clean = String(key || '').trim()
    if (!clean) return 'readonly'
    if (schema) {
        if (schema.readonlyFields.some((f) => f.key === clean)) return 'readonly'
        if (schema.appendableFields.some((f) => f.key === clean)) return 'appendable'
    }
    if (isReadonlyStorageField(clean)) return 'readonly'
    if (BUILTIN_APPENDABLE_KEY_SET.has(clean) || clean.startsWith('prop.')) return 'appendable'
    return 'appendable'
}

function normalizeValueType(raw: unknown): StorageFieldValueType {
    if (raw === 'text' || raw === 'tags' || raw === 'number' || raw === 'select' || raw === 'date' || raw === 'boolean') {
        return raw
    }
    return 'text'
}

/** 规范化单个字段定义 */
export function normalizeStorageFieldDefinition(
    raw: Partial<StorageFieldDefinition> | null | undefined,
    forceReadonly?: boolean,
): StorageFieldDefinition | null {
    if (!raw || typeof raw !== 'object') return null
    const rawKey = String(raw.key || '').trim()
    if (!rawKey) return null
    const readonly = typeof forceReadonly === 'boolean' ? forceReadonly : Boolean(raw.readonly ?? isReadonlyStorageField(rawKey))
    const key = readonly ? rawKey : normalizeStorageFieldKey(rawKey)
    if (!key) return null
    const defaultLabel = key.startsWith('prop.') ? key.slice(5) : key
    const label = String(raw.label || '').trim() || defaultLabel
    const valueType = normalizeValueType(raw.valueType)
    const options =
        Array.isArray(raw.options) && raw.options.length > 0
            ? Array.from(new Set(raw.options.map((o) => String(o || '').trim()).filter(Boolean)))
            : undefined
    return {
        key,
        label,
        valueType,
        readonly,
        builtin: Boolean(raw.builtin),
        ...(options ? { options } : {}),
    }
}

/** 规范化全局字段 Schema（确保内置只读/可追加列齐全并去重） */
export function normalizeStorageSchema(
    raw?: Partial<StorageSchemaSnapshot> | null,
    extraMetaKeys?: ReadonlyArray<string>,
): StorageSchemaSnapshot {
    const readonlyMap = new Map<string, StorageFieldDefinition>()
    for (const f of DEFAULT_READONLY_FIELDS) {
        readonlyMap.set(f.key, { ...f })
    }
    for (const item of raw?.readonlyFields ?? []) {
        const norm = normalizeStorageFieldDefinition(item, true)
        if (!norm) continue
        readonlyMap.set(norm.key, {
            ...norm,
            builtin: readonlyMap.get(norm.key)?.builtin ?? norm.builtin,
        })
    }

    const appendableMap = new Map<string, StorageFieldDefinition>()
    for (const f of DEFAULT_APPENDABLE_FIELDS) {
        appendableMap.set(f.key, { ...f, ...(f.options ? { options: [...f.options] } : {}) })
    }
    for (const item of raw?.appendableFields ?? []) {
        const norm = normalizeStorageFieldDefinition(item, false)
        if (!norm || readonlyMap.has(norm.key)) continue
        const existing = appendableMap.get(norm.key)
        appendableMap.set(norm.key, {
            ...norm,
            builtin: existing?.builtin ?? norm.builtin,
            options: norm.options ?? existing?.options,
        })
    }
    for (const rawMetaKey of extraMetaKeys ?? []) {
        const normKey = normalizeStorageFieldKey(rawMetaKey)
        if (!normKey || readonlyMap.has(normKey) || appendableMap.has(normKey)) continue
        const label = normKey.startsWith('prop.') ? normKey.slice(5) : normKey
        appendableMap.set(normKey, {
            key: normKey,
            label,
            valueType: 'text',
            readonly: false,
            builtin: false,
        })
    }

    return {
        readonlyFields: Array.from(readonlyMap.values()),
        appendableFields: Array.from(appendableMap.values()),
        ...(raw?.fallback ? { fallback: true } : {}),
    }
}

/** 解析表格单元格内联编辑提交的值 */
export function parseInlineFieldValue(
    fieldKey: string,
    valueType: StorageFieldValueType,
    rawValue: unknown,
): string | number | boolean | string[] | undefined {
    const cleanKey = String(fieldKey || '').trim()
    if (valueType === 'tags' || cleanKey === 'tags') {
        if (Array.isArray(rawValue)) {
            return Array.from(new Set(rawValue.map((x) => String(x || '').trim()).filter(Boolean)))
        }
        return Array.from(
            new Set(
                String(rawValue ?? '')
                    .split(/[,，]/)
                    .map((x) => x.trim())
                    .filter(Boolean),
            ),
        )
    }
    if (valueType === 'number' || cleanKey === 'rating') {
        const rawStr = String(rawValue ?? '').trim()
        if (!rawStr) return undefined
        const num = Number(rawStr)
        if (!Number.isFinite(num)) return undefined
        if (cleanKey === 'rating') {
            return Math.max(0, Math.min(5, Math.round(num)))
        }
        return num
    }
    if (valueType === 'boolean') {
        if (typeof rawValue === 'boolean') return rawValue
        const s = String(rawValue ?? '').trim().toLowerCase()
        if (s === 'true' || s === '1' || s === 'yes') return true
        if (s === 'false' || s === '0' || s === 'no') return false
        return undefined
    }
    const text = String(rawValue ?? '').trim()
    return text || undefined
}

/** 将单个可追加字段补丁不可变地应用到 StorageEntryRecord */
export function applyMetaFieldPatchToEntry(
    entry: StorageEntryRecord,
    field: string,
    value: unknown,
): StorageEntryRecord {
    const key = String(field || '').trim()
    if (!key || isReadonlyStorageField(key)) return entry
    if (key === 'tags') {
        const tags = parseInlineFieldValue('tags', 'tags', value) as string[]
        return { ...entry, tags }
    }
    if (key === 'note') {
        const note = typeof value === 'string' ? value.trim() : String(value ?? '').trim()
        return { ...entry, note: note || undefined }
    }
    if (key === 'status') {
        const status = typeof value === 'string' ? value.trim() : String(value ?? '').trim()
        return { ...entry, status: status || undefined, triageStatus: status || undefined }
    }
    if (key === 'rating') {
        const rating = parseInlineFieldValue('rating', 'number', value) as number | undefined
        return { ...entry, rating }
    }
    const propKey = key.startsWith('prop.') ? key.slice(5).trim() : key
    if (!propKey) return entry
    const nextProps: Record<string, StoragePropertyValue> = { ...(entry.properties || {}) }
    if (value === undefined || value === null || value === '') {
        delete nextProps[propKey]
    } else if (Array.isArray(value)) {
        const arr = value.map((v) => String(v || '').trim()).filter(Boolean)
        if (arr.length > 0) nextProps[propKey] = arr
        else delete nextProps[propKey]
    } else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
        nextProps[propKey] = value
    } else {
        nextProps[propKey] = String(value)
    }
    return { ...entry, properties: nextProps }
}

/** 将单个可追加字段补丁不可变地应用到 StorageEntryMeta（用于离线/降级模式） */
export function applyMetaFieldPatchToMeta(
    prev: StorageEntryMeta | null | undefined,
    physicalId: string,
    field: string,
    value: unknown,
    entryKind = 'file',
): StorageEntryMeta {
    const parsed = parsePhysicalId(physicalId)
    const base: StorageEntryMeta = {
        physicalId,
        space: prev?.space ?? parsed?.space ?? 'workspace',
        relPath: prev?.relPath ?? parsed?.relPath ?? '',
        entryKind: prev?.entryKind ?? entryKind,
        note: prev?.note,
        tags: prev?.tags ? [...prev.tags] : undefined,
        rating: prev?.rating,
        status: prev?.status,
        properties: { ...(prev?.properties || {}) },
        updatedAt: Date.now(),
    }
    const key = String(field || '').trim()
    if (!key || isReadonlyStorageField(key)) return base
    if (key === 'tags') {
        base.tags = parseInlineFieldValue('tags', 'tags', value) as string[]
    } else if (key === 'note') {
        const note = typeof value === 'string' ? value.trim() : String(value ?? '').trim()
        base.note = note || undefined
    } else if (key === 'status') {
        const status = typeof value === 'string' ? value.trim() : String(value ?? '').trim()
        base.status = status || undefined
    } else if (key === 'rating') {
        base.rating = parseInlineFieldValue('rating', 'number', value) as number | undefined
    } else {
        const propKey = key.startsWith('prop.') ? key.slice(5).trim() : key
        if (propKey) {
            if (value === undefined || value === null || value === '') {
                delete base.properties[propKey]
            } else if (Array.isArray(value)) {
                const arr = value.map((v) => String(v || '').trim()).filter(Boolean)
                if (arr.length > 0) base.properties[propKey] = arr
                else delete base.properties[propKey]
            } else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
                base.properties[propKey] = value
            } else {
                base.properties[propKey] = String(value)
            }
        }
    }
    base.updatedAt = Date.now()
    return base
}

/** 读取全局字段 Schema（storage.schema.get），RPC 未挂载时优雅降级到内置默认 Schema */
export async function fetchStorageSchema(
    client: Pick<GatewayRemoteClient, 'call'>,
    extraMetaKeys?: ReadonlyArray<string>,
): Promise<StorageSchemaSnapshot> {
    try {
        const res = await client.call<Partial<StorageSchemaSnapshot>>('storage', 'schema.get', {})
        if (res && (Array.isArray(res.readonlyFields) || Array.isArray(res.appendableFields))) {
            return normalizeStorageSchema(res, extraMetaKeys)
        }
        return normalizeStorageSchema({ fallback: true }, extraMetaKeys)
    } catch {
        return normalizeStorageSchema({ fallback: true }, extraMetaKeys)
    }
}

/** 新增或更新自定义可追加字段（storage.schema.upsertField），RPC 未挂载时本地优雅降级 */
export async function upsertStorageSchemaField(
    client: Pick<GatewayRemoteClient, 'call'>,
    field: {
        key: string
        label: string
        valueType: StorageFieldValueType
        options?: string[]
    },
): Promise<{ field: StorageFieldDefinition; fallback?: boolean }> {
    const normalized = normalizeStorageFieldDefinition(field, false)
    if (!normalized) {
        throw new Error('字段键名不能为空')
    }
    try {
        const res = await client.call<{ field?: Partial<StorageFieldDefinition> }>('storage', 'schema.upsertField', {
            field: {
                key: normalized.key,
                label: normalized.label,
                valueType: normalized.valueType,
                ...(normalized.options ? { options: normalized.options } : {}),
            },
        })
        const returned = normalizeStorageFieldDefinition(res?.field ?? normalized, false)
        return { field: returned ?? normalized }
    } catch {
        return { field: normalized, fallback: true }
    }
}

/** 删除自定义可追加字段（storage.schema.deleteField），RPC 未挂载时本地优雅降级 */
export async function deleteStorageSchemaField(
    client: Pick<GatewayRemoteClient, 'call'>,
    key: string,
): Promise<{ ok: boolean; fallback?: boolean }> {
    const cleanKey = normalizeStorageFieldKey(key)
    if (!cleanKey || BUILTIN_APPENDABLE_KEY_SET.has(cleanKey) || isReadonlyStorageField(cleanKey)) {
        return { ok: false }
    }
    try {
        const res = await client.call<{ ok?: boolean }>('storage', 'schema.deleteField', { key: cleanKey })
        return { ok: res?.ok !== false }
    } catch {
        return { ok: true, fallback: true }
    }
}

/** 单字段轻量补丁（storage.meta.patchField），RPC 未挂载时回退 storage.meta.upsert 或本地降级 */
export async function patchStorageEntryMetaField(
    client: Pick<GatewayRemoteClient, 'call'>,
    payload: {
        physicalId: string
        field: string
        value: unknown
        entryKind?: string
    },
    fallbackPrev?: StorageEntryMeta | null,
): Promise<StorageEntryMeta> {
    if (isReadonlyStorageField(payload.field)) {
        throw new Error(`只读字段不可编辑: ${payload.field}`)
    }
    try {
        const res = await client.call<{ meta?: StorageEntryMeta }>('storage', 'meta.patchField', payload)
        if (res?.meta) return res.meta
    } catch {
        // fallback to meta.upsert or local merge below
    }
    const merged = applyMetaFieldPatchToMeta(
        fallbackPrev,
        payload.physicalId,
        payload.field,
        payload.value,
        payload.entryKind ?? 'file',
    )
    try {
        return await upsertStorageEntryMeta(client, {
            physicalId: merged.physicalId,
            entryKind: merged.entryKind,
            note: merged.note,
            tags: merged.tags,
            rating: merged.rating,
            status: merged.status,
            properties: merged.properties,
        })
    } catch {
        return merged
    }
}
