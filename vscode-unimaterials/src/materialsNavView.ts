import * as path from 'path'
import * as vscode from 'vscode'
import type {
    MaterialAssetType,
    MaterialCollectionTreeNode,
    MaterialSmartCollectionRecord,
    MaterialTagTreeNode,
    MaterialTriageStatus,
    MaterialsInfoResult,
} from '@uni/gateway-client'
import { gatewayClient, gatewayErrorMessage, type ServerSummary } from './gateway'
import {
    buildDefaultBaseViews,
    buildFallbackMounts,
    buildFallbackZonesSnapshot,
    defaultBaseViewFilePath,
    fetchStorageBaseViews,
    fetchStorageMounts,
    fetchStorageZones,
    formatBytes,
    getEffectiveBaseForm,
    getZonesForSpace,
    listMaterialsZoneFiles,
    listWorkspaceEntriesMerged,
    listWorkspaceZoneEntries,
    loadSmartCollections,
    partitionProductRootEntries,
    partitionWorkspaceRootEntries,
    resolveSpaceAbsPath,
    type ProductExplorerEntry,
    type StorageBaseLayout,
    type StorageBaseView,
    type StorageMountRecord,
    type StorageSpaceTab,
    type StorageZoneRecord,
    type StorageZonesSnapshot,
    type WorkspaceExplorerEntry,
} from './materialsHelpers'

/** 打开工作台时由侧边栏节点传入的预设过滤条件 */
export interface WorkbenchFilterPreset {
    label: string
    assetTypes?: MaterialAssetType[]
    triageStatuses?: MaterialTriageStatus[]
    tagSlugs?: string[]
    includeSubtags?: boolean
    collectionId?: string
    smartCollectionId?: string
}

export type MaterialsNavNode =
    | { kind: 'basesRoot' }
    | { kind: 'baseView'; view: StorageBaseView }
    | { kind: 'spaceRoot'; space: StorageSpaceTab }
    | { kind: 'mountsGroup'; space: StorageSpaceTab; mounts: StorageMountRecord[] }
    | { kind: 'mountItem'; mount: StorageMountRecord }
    | { kind: 'section'; id: 'views' | 'zones' | 'collections' | 'smartCollections' | 'tags'; label: string }
    | { kind: 'pluginZone'; zone: StorageZoneRecord }
    | { kind: 'otherGroup'; space: 'workspace' | 'product'; label: string; workspaceEntries?: WorkspaceExplorerEntry[]; productEntries?: ProductExplorerEntry[] }
    | { kind: 'materialsZoneEntry'; entry: ProductExplorerEntry; absPath: string | null }
    | { kind: 'filter'; id: string; label: string; description?: string; icon: string; preset: WorkbenchFilterPreset }
    | { kind: 'collection'; node: MaterialCollectionTreeNode }
    | { kind: 'smartCollection'; node: MaterialSmartCollectionRecord }
    | { kind: 'tag'; node: MaterialTagTreeNode }
    | { kind: 'workspaceEntry'; entry: WorkspaceExplorerEntry; absPath: string | null }
    | { kind: 'productEntry'; entry: ProductExplorerEntry; absPath: string | null }
    | { kind: 'empty'; label: string; commandId?: string }

function pickBaseLayoutIcon(layout: StorageBaseLayout): string {
    if (layout === 'cards') return 'layout-panel'
    if (layout === 'list') return 'list-unordered'
    if (layout === 'board') return 'project'
    return 'table'
}

function baseLayoutLabel(layout: StorageBaseLayout): string {
    if (layout === 'cards') return '卡片'
    if (layout === 'list') return '列表'
    if (layout === 'board') return '看板'
    return '表格'
}

function pickWorkspaceFileIcon(name: string, kind: WorkspaceExplorerEntry['kind']): string {
    if (kind === 'map' || /\.(um|olook|mmd|mermaid)$/i.test(name)) return 'type-hierarchy'
    if (/\.(usv|ubase\.json)$/i.test(name)) return 'filter'
    if (/\.ustd$/i.test(name)) return 'table'
    if (/\.usgd$/i.test(name)) return 'type-hierarchy'
    if (/\.pdf$/i.test(name)) return 'file-pdf'
    if (/\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(name)) return 'file-media'
    if (/\.udoc$/i.test(name)) return 'book'
    if (/\.ipynb$/i.test(name)) return 'notebook'
    if (/\.(md|markdown|mdx)$/i.test(name)) return 'markdown'
    if (/\.(ts|tsx|js|jsx|py|rs|go|json|yaml|yml|css|html|sql)$/i.test(name)) return 'file-code'
    return 'file'
}

function pickProductFileIcon(name: string): string {
    if (/\.(usv|ubase\.json)$/i.test(name)) return 'filter'
    if (/\.ustd$/i.test(name)) return 'table'
    if (/\.usgd$/i.test(name)) return 'type-hierarchy'
    if (/\.pdf$/i.test(name)) return 'file-pdf'
    if (/\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i.test(name)) return 'file-media'
    if (/\.apkg$/i.test(name)) return 'archive'
    if (/\.annotations/i.test(name)) return 'comment-discussion'
    if (/\.(svg|css|tokens\.json)$/i.test(name)) return 'symbol-color'
    if (/\.(xlsx?|csv)$/i.test(name)) return 'table'
    if (/\.ipynb$/i.test(name)) return 'notebook'
    if (/\.(md|html|bib|ris|json)$/i.test(name)) return 'file-text'
    return 'package'
}

/**
 * UniStorage 三域侧边栏导航树：
 * 1) Materials (materialsRoot)：Quick Filters / Collections / Smart Collections / Tags DAG
 * 2) Workspace (workspaceRoot)：基于 vault.listEntries 懒加载目录与文件树
 * 3) Product (productRoot)：基于 product.list 懒加载产物输出树
 */
export class MaterialsNavView implements vscode.TreeDataProvider<MaterialsNavNode> {
    private readonly _onDidChangeTreeData = new vscode.EventEmitter<MaterialsNavNode | void>()
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event

    private cachedSummary: ServerSummary | null = null
    private cachedInfo: MaterialsInfoResult | null = null
    private cachedCollections: MaterialCollectionTreeNode[] = []
    private cachedSmartCollections: MaterialSmartCollectionRecord[] = []
    private cachedTags: MaterialTagTreeNode[] = []
    private cachedZones: StorageZonesSnapshot = buildFallbackZonesSnapshot()
    private cachedBaseViews: StorageBaseView[] = buildDefaultBaseViews()
    private cachedMounts: StorageMountRecord[] = []
    private lastError: string | undefined

    refresh(node?: MaterialsNavNode): void {
        this._onDidChangeTreeData.fire(node)
    }

    getLastInfo(): MaterialsInfoResult | null {
        return this.cachedInfo
    }

    getLastSummary(): ServerSummary | null {
        return this.cachedSummary
    }

    getLastZones(): StorageZonesSnapshot {
        return this.cachedZones
    }

    getLastMounts(): StorageMountRecord[] {
        return this.cachedMounts
    }

    private getMountsForSpace(space: StorageSpaceTab): StorageMountRecord[] {
        const matched = this.cachedMounts.filter((m) => m.role === space)
        if (matched.length > 0) return matched
        return buildFallbackMounts(this.getFallbackRoots(), space)
    }

    private async fetchSnapshot(): Promise<void> {
        const client = gatewayClient()
        try {
            const [vaultInfo, matInfo, prodInfo, collections, smartCollections, tags] = await Promise.all([
                client.vault.info(),
                client.materials.info(),
                client.product.info().catch(() => null),
                client.materials.collectionTree(),
                loadSmartCollections(client),
                client.materials.tagTree(),
            ])
            this.cachedInfo = matInfo
            const roots = {
                materialsRoot: matInfo.materialsRoot || vaultInfo.materialsRoot || '',
                workspaceRoot: matInfo.workspaceRoot || vaultInfo.workspaceRoot || vaultInfo.root,
                productRoot: prodInfo?.productRoot || matInfo.productRoot || vaultInfo.productRoot || '',
            }
            this.cachedSummary = {
                serverUrl: client.currentServerUrl,
                vaultName: vaultInfo.name,
                vaultRoot: roots.workspaceRoot,
                materialsRoot: roots.materialsRoot,
                productRoot: roots.productRoot,
                vaultMapCount: typeof vaultInfo.mapCount === 'number' ? vaultInfo.mapCount : 0,
                materialsInfo: matInfo,
                productInfo: prodInfo,
            }
            this.cachedCollections = Array.isArray(collections) ? collections : []
            this.cachedSmartCollections = Array.isArray(smartCollections) ? smartCollections : []
            this.cachedTags = Array.isArray(tags) ? tags : []
            const [zonesSnap, baseViews, mounts] = await Promise.all([
                fetchStorageZones(client, roots),
                fetchStorageBaseViews(client),
                fetchStorageMounts(client, roots),
            ])
            this.cachedZones = zonesSnap
            this.cachedBaseViews = baseViews
            this.cachedMounts = mounts
            this.lastError = undefined
        } catch (err) {
            this.cachedSummary = null
            this.cachedInfo = null
            this.cachedCollections = []
            this.cachedSmartCollections = []
            this.cachedTags = []
            this.cachedZones = buildFallbackZonesSnapshot()
            this.cachedBaseViews = buildDefaultBaseViews()
            this.cachedMounts = []
            this.lastError = gatewayErrorMessage(err)
        }
    }

    getTreeItem(element: MaterialsNavNode): vscode.TreeItem {
        switch (element.kind) {
            case 'basesRoot': {
                const item = new vscode.TreeItem('逻辑视图 (UniMaterials)', vscode.TreeItemCollapsibleState.Expanded)
                item.iconPath = new vscode.ThemeIcon('filter')
                item.contextValue = 'unistorage.basesRoot'
                item.description = `${this.cachedBaseViews.length}`
                item.tooltip = '逻辑视图 (Workspace/UniMaterials/*.usv) · 跨物理空间的多维数据库视图'
                return item
            }

            case 'baseView': {
                const v = element.view
                const effectiveForm = getEffectiveBaseForm(v)
                const item = new vscode.TreeItem(v.name, vscode.TreeItemCollapsibleState.None)
                item.iconPath = new vscode.ThemeIcon(pickBaseLayoutIcon(effectiveForm.type))
                item.contextValue = v.builtin ? 'unistorage.baseView.builtin' : 'unistorage.baseView.custom'
                item.description = baseLayoutLabel(effectiveForm.type)
                const sourceFilePath = v.filePath || (v.builtin ? '' : defaultBaseViewFilePath(v.id))
                item.tooltip = [
                    `${v.name} · ${baseLayoutLabel(effectiveForm.type)}`,
                    sourceFilePath ? `文件: Workspace/${sourceFilePath}` : '',
                    v.description || '',
                    `空间: ${(v.source?.spaces || []).join(', ') || '全部'}`,
                ]
                    .filter(Boolean)
                    .join('\n')
                item.command = {
                    command: 'unistorage.openWorkbench',
                    title: '打开逻辑视图',
                    arguments: [{ domain: 'views', baseViewId: v.id }],
                }
                return item
            }

            case 'spaceRoot': {
                const spaceMounts = this.getMountsForSpace(element.space)
                if (element.space === 'materials') {
                    const counts = this.cachedInfo?.counts
                    const rootName = this.cachedInfo?.materialsRoot
                        ? path.basename(this.cachedInfo.materialsRoot)
                        : 'materialsRoot'
                    const item = new vscode.TreeItem('Materials', vscode.TreeItemCollapsibleState.Expanded)
                    item.iconPath = new vscode.ThemeIcon(this.cachedInfo ? 'library' : 'plug')
                    item.contextValue = 'unistorage.space.materials'
                    item.description = this.cachedInfo
                        ? `${counts?.items ?? 0}`
                        : '未连接'
                    item.tooltip = this.cachedInfo
                        ? [
                              '抽象资源集合 · 聚合所有已声明的物理目录',
                              '物理位置 · Unique ID 根 (materials://)',
                              `默认根目录: ${this.cachedInfo.materialsRoot || '(未配置)'} (${rootName})`,
                              `已声明物理目录: ${spaceMounts.length}`,
                              `原料: ${counts?.items ?? 0} | 附件: ${counts?.attachments ?? 0} | 批注: ${counts?.annotations ?? 0}`,
                              `标签: ${counts?.tags ?? 0} | 合集: ${counts?.collections ?? 0}`,
                          ].join('\n')
                        : `抽象资源集合 · 聚合所有已声明的物理目录\n物理位置 · Unique ID 根 (materials://)\n${this.lastError || '无法连接 UniEngine Server'}`
                    if (!this.cachedInfo) {
                        item.command = { command: 'unistorage.checkServer', title: '重连 UniEngine Server' }
                    }
                    return item
                }
                if (element.space === 'workspace') {
                    const rootPath = this.cachedSummary?.vaultRoot || ''
                    const rootName = rootPath ? path.basename(rootPath) : 'workspaceRoot'
                    const item = new vscode.TreeItem('Workspace', vscode.TreeItemCollapsibleState.Collapsed)
                    item.iconPath = new vscode.ThemeIcon('briefcase')
                    item.contextValue = 'unistorage.space.workspace'
                    item.description = this.cachedSummary
                        ? `${this.cachedSummary.vaultMapCount}`
                        : '离线'
                    item.tooltip = rootPath
                        ? [
                              '抽象资源集合 · 聚合所有已声明的物理目录',
                              '物理位置 · Unique ID 根 (workspace://)',
                              `默认根目录: ${rootPath} (${rootName})`,
                              `已声明物理目录: ${spaceMounts.length}`,
                          ].join('\n')
                        : `抽象资源集合 · 聚合所有已声明的物理目录\n物理位置 · Unique ID 根 (workspace://)\n${this.lastError || 'UniEngine Server 未连接'}`
                    return item
                }
                const prodRoot = this.cachedSummary?.productRoot || ''
                const prodName = prodRoot ? path.basename(prodRoot) : 'productRoot'
                const prodCount = this.cachedSummary?.productInfo?.artifactCount
                const item = new vscode.TreeItem('Product', vscode.TreeItemCollapsibleState.Collapsed)
                item.iconPath = new vscode.ThemeIcon('package')
                item.contextValue = 'unistorage.space.product'
                item.description = this.cachedSummary
                    ? `${typeof prodCount === 'number' ? prodCount : ''}`
                    : '离线'
                item.tooltip = prodRoot
                    ? [
                          '抽象资源集合 · 聚合所有已声明的物理目录',
                          '物理位置 · Unique ID 根 (product://)',
                          `默认根目录: ${prodRoot} (${prodName})`,
                          `已声明物理目录: ${spaceMounts.length}`,
                      ].join('\n')
                    : `抽象资源集合 · 聚合所有已声明的物理目录\n物理位置 · Unique ID 根 (product://)\n${this.lastError || 'UniEngine Server 未连接'}`
                return item
            }

            case 'mountsGroup': {
                const hasCustom = element.mounts.some((m) => !m.builtin)
                const item = new vscode.TreeItem(
                    '物理挂载',
                    hasCustom ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
                )
                item.iconPath = new vscode.ThemeIcon('folder-library')
                item.contextValue = 'unistorage.mountsGroup'
                item.description = `${element.mounts.length}`
                const spaceName =
                    element.space === 'materials'
                        ? 'Materials'
                        : element.space === 'workspace'
                          ? 'Workspace'
                          : 'Product'
                item.tooltip = `已声明归属 ${spaceName} 抽象资源集合的物理目录（共 ${element.mounts.length} 个）`
                return item
            }

            case 'mountItem': {
                const m = element.mount
                const baseLabel = m.label || path.basename(m.absPath) || m.absPath
                const item = new vscode.TreeItem(baseLabel, vscode.TreeItemCollapsibleState.None)
                const missing = m.exists === false
                item.iconPath = missing
                    ? new vscode.ThemeIcon('warning', new vscode.ThemeColor('editorWarning.foreground'))
                    : new vscode.ThemeIcon(m.builtin ? 'root-folder' : 'folder-library')
                item.contextValue = m.builtin ? 'unistorage.mount.builtin' : 'unistorage.mount.custom'
                const descParts: string[] = []
                if (m.zoneSlug) descParts.push(m.zoneSlug)
                else if (m.builtin) descParts.push('默认')
                if (m.readOnly) descParts.push('只读')
                if (missing) descParts.push('缺失')
                item.description = descParts.join(' · ') || undefined
                item.tooltip = [
                    m.absPath,
                    m.zoneSlug ? `分区: ${m.zoneSlug}` : '',
                    m.builtin ? '默认根目录' : '自定义物理挂载 · 取消归属不会删除磁盘文件',
                    missing ? '目录当前不存在' : '',
                ]
                    .filter(Boolean)
                    .join('\n')
                item.command = {
                    command: 'unistorage.openSpace',
                    title: '在工作台查看所属资源集合',
                    arguments: [{ space: m.role }],
                }
                return item
            }

            case 'section': {
                const state =
                    element.id === 'smartCollections' || element.id === 'zones' || element.id === 'collections'
                        ? vscode.TreeItemCollapsibleState.Collapsed
                        : vscode.TreeItemCollapsibleState.Expanded
                const item = new vscode.TreeItem(element.label, state)
                const iconMap: Record<typeof element.id, string> = {
                    views: 'layers',
                    zones: 'folder-library',
                    collections: 'book',
                    smartCollections: 'filter',
                    tags: 'tag',
                }
                item.iconPath = new vscode.ThemeIcon(iconMap[element.id])
                if (element.id === 'collections') {
                    item.description = `${this.cachedInfo?.counts?.collections ?? this.cachedCollections.length}`
                    item.tooltip = '来自 Zotero 的文献合集（逻辑视图；物理位置：Workspace/UniPapers）'
                    item.contextValue = 'unimaterials.collectionsView'
                }
                return item
            }

            case 'pluginZone': {
                const zone = element.zone
                const displayName = zone.name || zone.plugin
                const item = new vscode.TreeItem(displayName, vscode.TreeItemCollapsibleState.Collapsed)
                item.description = zone.fileCount > 0 ? String(zone.fileCount) : '空'
                item.tooltip = `${displayName} · ${zone.label}\n${zone.absPath}\n${zone.fileCount} 个文件`
                item.iconPath =
                    zone.fileCount === 0
                        ? new vscode.ThemeIcon('folder', new vscode.ThemeColor('disabledForeground'))
                        : new vscode.ThemeIcon('folder')
                item.contextValue = 'unistorage.zone'
                return item
            }

            case 'otherGroup': {
                const count =
                    element.space === 'workspace'
                        ? (element.workspaceEntries?.length ?? 0)
                        : (element.productEntries?.length ?? 0)
                const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.Collapsed)
                item.iconPath = new vscode.ThemeIcon('folder-opened')
                item.description = `${count}`
                item.contextValue = `unistorage.${element.space}.otherGroup`
                return item
            }

            case 'materialsZoneEntry': {
                const isDir = element.entry.type === 'dir'
                const item = new vscode.TreeItem(
                    element.entry.name,
                    isDir ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
                )
                item.iconPath = new vscode.ThemeIcon(isDir ? 'folder' : pickProductFileIcon(element.entry.name))
                item.contextValue = isDir ? 'unistorage.materials.dir' : 'unistorage.materials.file'
                item.description = isDir ? undefined : formatBytes(element.entry.size)
                item.tooltip = element.absPath ? `${element.entry.relPath}\n${element.absPath}` : element.entry.relPath
                if (!isDir && element.absPath) {
                    item.command = {
                        command: 'vscode.open',
                        title: '打开原料文件',
                        arguments: [vscode.Uri.file(element.absPath)],
                    }
                }
                return item
            }

            case 'filter': {
                const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None)
                item.iconPath = new vscode.ThemeIcon(element.icon)
                item.description = element.description
                item.contextValue = 'unimaterials.filter'
                item.command = {
                    command: 'unistorage.openWorkbench',
                    title: '打开三域存储工作台',
                    arguments: [element.preset],
                }
                return item
            }

            case 'collection': {
                const hasChildren = Array.isArray(element.node.children) && element.node.children.length > 0
                const item = new vscode.TreeItem(
                    element.node.name,
                    hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
                )
                item.iconPath = new vscode.ThemeIcon('folder')
                item.description = `${element.node.itemIds?.length ?? 0}`
                item.contextValue = 'unimaterials.collection'
                item.tooltip = element.node.description || `${element.node.name} (${element.node.id})`
                item.command = {
                    command: 'unistorage.openWorkbench',
                    title: '打开合集',
                    arguments: [{ label: element.node.name, collectionId: element.node.id } satisfies WorkbenchFilterPreset],
                }
                return item
            }

            case 'smartCollection': {
                const item = new vscode.TreeItem(element.node.name, vscode.TreeItemCollapsibleState.None)
                item.iconPath = new vscode.ThemeIcon('sparkle')
                item.contextValue = 'unimaterials.smartCollection'
                item.tooltip = `${element.node.description || element.node.compiledQuery || element.node.name} (${element.node.mode})`
                item.command = {
                    command: 'unistorage.openWorkbench',
                    title: '求值智能合集',
                    arguments: [
                        {
                            label: `智能合集: ${element.node.name}`,
                            smartCollectionId: element.node.id,
                        } satisfies WorkbenchFilterPreset,
                    ],
                }
                return item
            }

            case 'tag': {
                const hasChildren = Array.isArray(element.node.children) && element.node.children.length > 0
                const item = new vscode.TreeItem(
                    element.node.name,
                    hasChildren ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None,
                )
                item.iconPath = new vscode.ThemeIcon('tag')
                item.contextValue = 'unimaterials.tag'
                item.tooltip = [
                    `${element.node.name} (#${element.node.slug})`,
                    element.node.aliases?.length ? `别名: ${element.node.aliases.join(', ')}` : '',
                    element.node.description ?? '',
                ]
                    .filter(Boolean)
                    .join('\n')
                item.command = {
                    command: 'unistorage.openWorkbench',
                    title: '按标签 DAG 过滤',
                    arguments: [
                        {
                            label: `标签: ${element.node.name}`,
                            tagSlugs: [element.node.slug],
                            includeSubtags: true,
                        } satisfies WorkbenchFilterPreset,
                    ],
                }
                return item
            }

            case 'workspaceEntry': {
                const isDir = element.entry.kind === 'folder'
                const item = new vscode.TreeItem(
                    element.entry.name,
                    isDir ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
                )
                item.iconPath = new vscode.ThemeIcon(
                    isDir ? 'folder' : pickWorkspaceFileIcon(element.entry.name, element.entry.kind),
                )
                item.contextValue = isDir ? 'unistorage.workspace.dir' : 'unistorage.workspace.file'
                item.description = isDir
                    ? undefined
                    : typeof element.entry.size === 'number'
                      ? formatBytes(element.entry.size)
                      : element.entry.kind === 'map'
                        ? 'map'
                        : undefined
                item.tooltip = element.absPath ? `${element.entry.path}\n${element.absPath}` : element.entry.path
                if (!isDir) {
                    item.command = {
                        command: 'unistorage.openWorkspaceEntry',
                        title: '打开 Workspace 文件',
                        arguments: [element],
                    }
                }
                return item
            }

            case 'productEntry': {
                const isDir = element.entry.type === 'dir'
                const item = new vscode.TreeItem(
                    element.entry.name,
                    isDir ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
                )
                item.iconPath = new vscode.ThemeIcon(isDir ? 'folder' : pickProductFileIcon(element.entry.name))
                item.contextValue = isDir ? 'unistorage.product.dir' : 'unistorage.product.file'
                item.description = isDir ? undefined : formatBytes(element.entry.size)
                item.tooltip = element.absPath ? `${element.entry.relPath}\n${element.absPath}` : element.entry.relPath
                if (!isDir) {
                    item.command = {
                        command: 'unistorage.openSpace',
                        title: '在工作台预览产物',
                        arguments: [{ space: 'product', relPath: element.entry.relPath }],
                    }
                }
                return item
            }

            case 'empty': {
                const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None)
                item.iconPath = new vscode.ThemeIcon('info')
                if (element.commandId) {
                    item.command = { command: element.commandId, title: element.label }
                }
                return item
            }
        }
    }

    async getChildren(element?: MaterialsNavNode): Promise<MaterialsNavNode[]> {
        if (!element) {
            await this.fetchSnapshot()
            return [
                { kind: 'basesRoot' },
                { kind: 'spaceRoot', space: 'materials' },
                { kind: 'spaceRoot', space: 'workspace' },
                { kind: 'spaceRoot', space: 'product' },
            ]
        }

        if (element.kind === 'basesRoot') {
            if (this.cachedBaseViews.length === 0) {
                return [{ kind: 'empty', label: '暂无逻辑视图' }]
            }
            return this.cachedBaseViews.map((view) => ({ kind: 'baseView', view }))
        }

        if (element.kind === 'spaceRoot') {
            if (element.space === 'materials') {
                const counts = this.cachedInfo?.counts
                const matZones = getZonesForSpace(this.cachedZones, 'materials', this.getFallbackRoots())
                const matMounts = this.getMountsForSpace('materials')
                const nodes: MaterialsNavNode[] = []
                if (!this.cachedInfo) {
                    nodes.push({
                        kind: 'empty',
                        label: this.lastError || '请先启动 UniEngine Server (点击重连)',
                        commandId: 'unistorage.checkServer',
                    })
                }
                nodes.push(
                    { kind: 'mountsGroup', space: 'materials', mounts: matMounts },
                    { kind: 'section', id: 'views', label: '视图' },
                    { kind: 'section', id: 'zones', label: `类型分区 (${matZones.length})` },
                    {
                        kind: 'section',
                        id: 'smartCollections',
                        label: `智能合集 (${this.cachedSmartCollections.length})`,
                    },
                    {
                        kind: 'section',
                        id: 'tags',
                        label: `标签 (${counts?.tags ?? this.cachedTags.length})`,
                    },
                )
                return nodes
            }

            if (element.space === 'workspace') {
                return await this.loadWorkspaceRootNodes()
            }

            return await this.loadProductRootNodes()
        }

        if (element.kind === 'mountsGroup') {
            if (element.mounts.length === 0) {
                return [{ kind: 'empty', label: '声明物理文件夹归属...', commandId: 'unistorage.mounts.declare' }]
            }
            return element.mounts.map((mount) => ({ kind: 'mountItem', mount }))
        }

        if (element.kind === 'section') {
            if (element.id === 'views') {
                return [
                    {
                        kind: 'filter',
                        id: 'all',
                        label: '全部原料',
                        description: this.cachedInfo ? `${this.cachedInfo.counts.items}` : undefined,
                        icon: 'library',
                        preset: { label: '全部原料' },
                    },
                    {
                        kind: 'filter',
                        id: 'inbox',
                        label: 'Inbox',
                        icon: 'inbox',
                        preset: { label: 'Inbox', triageStatuses: ['inbox'] },
                    },
                    {
                        kind: 'filter',
                        id: 'curated',
                        label: '已整理',
                        icon: 'pass',
                        preset: { label: '已整理', triageStatuses: ['curated'] },
                    },
                    {
                        kind: 'filter',
                        id: 'papers',
                        label: '学术论文',
                        icon: 'mortar-board',
                        preset: { label: '学术论文', assetTypes: ['paper'] },
                    },
                    {
                        kind: 'filter',
                        id: 'mediaVisual',
                        label: '图像与字体',
                        icon: 'file-media',
                        preset: { label: '图像与字体', assetTypes: ['image', 'font'] },
                    },
                    {
                        kind: 'filter',
                        id: 'webSnapshot',
                        label: '网页快照',
                        icon: 'globe',
                        preset: { label: '网页快照', assetTypes: ['webpage'] },
                    },
                    {
                        kind: 'filter',
                        id: 'audioVideo',
                        label: '音视频',
                        icon: 'play-circle',
                        preset: { label: '音视频', assetTypes: ['audio', 'video'] },
                    },
                    {
                        kind: 'section',
                        id: 'collections',
                        label: 'Zotero 文献合集',
                    },
                ]
            }
            if (element.id === 'zones') {
                const matZones = getZonesForSpace(this.cachedZones, 'materials', this.getFallbackRoots())
                return matZones.map((zone) => ({ kind: 'pluginZone', zone }))
            }
            if (element.id === 'collections') {
                if (this.cachedCollections.length === 0) {
                    return [{ kind: 'empty', label: '暂无合集' }]
                }
                return this.cachedCollections.map((node) => ({ kind: 'collection', node }))
            }
            if (element.id === 'smartCollections') {
                if (this.cachedSmartCollections.length === 0) {
                    return [{ kind: 'empty', label: '暂无智能合集' }]
                }
                return this.cachedSmartCollections.map((node) => ({ kind: 'smartCollection', node }))
            }
            if (element.id === 'tags') {
                if (this.cachedTags.length === 0) {
                    return [{ kind: 'empty', label: '暂无标签' }]
                }
                return this.cachedTags.map((node) => ({ kind: 'tag', node }))
            }
        }

        if (element.kind === 'pluginZone') {
            if (element.zone.space === 'workspace') {
                return await this.loadWorkspaceZoneChildren(element.zone)
            }
            if (element.zone.space === 'product') {
                return await this.loadProductChildren(element.zone.relPath, '暂无产物', true)
            }
            return await this.loadMaterialsZoneChildren(element.zone.relPath)
        }

        if (element.kind === 'otherGroup') {
            if (element.space === 'workspace') {
                const wsRoot = this.cachedSummary?.vaultRoot
                const entries = element.workspaceEntries ?? []
                if (entries.length === 0) return [{ kind: 'empty', label: '目录为空' }]
                return entries.map((entry) => ({
                    kind: 'workspaceEntry',
                    entry,
                    absPath: resolveSpaceAbsPath(wsRoot, entry.path),
                }))
            }
            const prodRoot = this.cachedSummary?.productRoot
            const entries = element.productEntries ?? []
            if (entries.length === 0) return [{ kind: 'empty', label: '暂无产物' }]
            return entries.map((entry) => ({
                kind: 'productEntry',
                entry,
                absPath: resolveSpaceAbsPath(prodRoot, entry.relPath),
            }))
        }

        if (element.kind === 'materialsZoneEntry' && element.entry.type === 'dir') {
            return await this.loadMaterialsZoneChildren(element.entry.relPath)
        }

        if (element.kind === 'collection') {
            return (element.node.children ?? []).map((node) => ({ kind: 'collection', node }))
        }
        if (element.kind === 'tag') {
            return (element.node.children ?? []).map((node) => ({ kind: 'tag', node }))
        }
        if (element.kind === 'workspaceEntry' && element.entry.kind === 'folder') {
            return await this.loadWorkspaceChildren(element.entry.path)
        }
        if (element.kind === 'productEntry' && element.entry.type === 'dir') {
            return await this.loadProductChildren(element.entry.relPath)
        }

        return []
    }

    private getFallbackRoots(): { materialsRoot?: string; workspaceRoot?: string; productRoot?: string } {
        return {
            materialsRoot: this.cachedSummary?.materialsRoot || this.cachedInfo?.materialsRoot || '',
            workspaceRoot: this.cachedSummary?.vaultRoot || this.cachedInfo?.workspaceRoot || '',
            productRoot: this.cachedSummary?.productRoot || this.cachedInfo?.productRoot || '',
        }
    }

    private async loadWorkspaceRootNodes(): Promise<MaterialsNavNode[]> {
        const wsZones = getZonesForSpace(this.cachedZones, 'workspace', this.getFallbackRoots())
        let byZoneSlug: Record<string, WorkspaceExplorerEntry[]> = {}
        let otherEntries: WorkspaceExplorerEntry[] = []
        try {
            const client = gatewayClient()
            const wsRoot = this.cachedSummary?.vaultRoot
            const rootEntries = await listWorkspaceEntriesMerged(client, wsRoot, '')
            const partitioned = partitionWorkspaceRootEntries(rootEntries, wsZones)
            byZoneSlug = partitioned.byZoneSlug
            otherEntries = partitioned.otherEntries
        } catch {
            // 离线或根目录读取失败时仍展示 10 个插件分区
        }
        const wsMounts = this.getMountsForSpace('workspace')
        const nodes: MaterialsNavNode[] = [
            { kind: 'mountsGroup', space: 'workspace', mounts: wsMounts },
            ...wsZones.map((zone) => {
                const extraCount = byZoneSlug[zone.slug]?.length ?? 0
                if (zone.fileCount === 0 && extraCount > 0) {
                    return { kind: 'pluginZone' as const, zone: { ...zone, fileCount: extraCount } }
                }
                return { kind: 'pluginZone' as const, zone }
            }),
        ]
        if (otherEntries.length > 0) {
            nodes.push({
                kind: 'otherGroup',
                space: 'workspace',
                label: '其他目录',
                workspaceEntries: otherEntries,
            })
        }
        return nodes
    }

    private async loadWorkspaceZoneChildren(zone: StorageZoneRecord): Promise<MaterialsNavNode[]> {
        try {
            const client = gatewayClient()
            const wsRoot = this.cachedSummary?.vaultRoot
            const wsZones = getZonesForSpace(this.cachedZones, 'workspace', this.getFallbackRoots())
            const entries = await listWorkspaceZoneEntries(client, wsRoot, zone, wsZones)
            if (entries.length === 0) {
                return [{ kind: 'empty', label: '暂无文件' }]
            }
            return entries.map((entry) => ({
                kind: 'workspaceEntry',
                entry,
                absPath: resolveSpaceAbsPath(wsRoot, entry.path),
            }))
        } catch {
            return [{ kind: 'empty', label: '暂无文件' }]
        }
    }

    private async loadProductRootNodes(): Promise<MaterialsNavNode[]> {
        const prodZones = getZonesForSpace(this.cachedZones, 'product', this.getFallbackRoots())
        const prodMounts = this.getMountsForSpace('product')
        const nodes: MaterialsNavNode[] = [
            { kind: 'mountsGroup', space: 'product', mounts: prodMounts },
            ...prodZones.map((zone) => ({ kind: 'pluginZone' as const, zone })),
        ]
        try {
            const client = gatewayClient()
            const entries = await client.product.list({})
            if (Array.isArray(entries) && entries.length > 0) {
                const sorted = entries.slice().sort((a, b) => {
                    const ad = a.type === 'dir' ? 0 : 1
                    const bd = b.type === 'dir' ? 0 : 1
                    if (ad !== bd) return ad - bd
                    return a.name.localeCompare(b.name)
                })
                const { otherEntries } = partitionProductRootEntries(sorted, prodZones)
                if (otherEntries.length > 0) {
                    nodes.push({
                        kind: 'otherGroup',
                        space: 'product',
                        label: '其他目录',
                        productEntries: otherEntries,
                    })
                }
            }
        } catch {
            // 离线或根目录读取失败时仍展示 10 个插件分区
        }
        return nodes
    }

    private async loadMaterialsZoneChildren(relDir: string): Promise<MaterialsNavNode[]> {
        const matRoot = this.cachedSummary?.materialsRoot || this.cachedInfo?.materialsRoot
        const entries = await listMaterialsZoneFiles(matRoot, relDir)
        if (entries.length === 0) {
            return [{ kind: 'empty', label: '暂无产物' }]
        }
        return entries.map((entry) => ({
            kind: 'materialsZoneEntry',
            entry,
            absPath: resolveSpaceAbsPath(matRoot, entry.relPath),
        }))
    }

    private async loadWorkspaceChildren(
        dir: string,
        emptyLabel?: string,
        gracefulMissing = false,
    ): Promise<MaterialsNavNode[]> {
        try {
            const client = gatewayClient()
            const wsRoot = this.cachedSummary?.vaultRoot
            const entries = await listWorkspaceEntriesMerged(client, wsRoot, dir)
            if (entries.length === 0) {
                return [{ kind: 'empty', label: emptyLabel || (dir ? '目录为空' : 'Workspace 目录为空') }]
            }
            return entries.map((entry) => ({
                kind: 'workspaceEntry',
                entry,
                absPath: resolveSpaceAbsPath(wsRoot, entry.path),
            }))
        } catch (err) {
            if (gracefulMissing) {
                return [{ kind: 'empty', label: emptyLabel || '暂无产物' }]
            }
            return [{ kind: 'empty', label: gatewayErrorMessage(err), commandId: 'unistorage.checkServer' }]
        }
    }

    private async loadProductChildren(
        relDir: string,
        emptyLabel?: string,
        gracefulMissing = false,
    ): Promise<MaterialsNavNode[]> {
        try {
            const client = gatewayClient()
            const prodRoot = this.cachedSummary?.productRoot
            const entries = await client.product.list(relDir ? { relDir } : {})
            if (!Array.isArray(entries) || entries.length === 0) {
                return [{ kind: 'empty', label: emptyLabel || (relDir ? '目录为空' : '暂无产物') }]
            }
            const sorted = entries.slice().sort((a, b) => {
                const ad = a.type === 'dir' ? 0 : 1
                const bd = b.type === 'dir' ? 0 : 1
                if (ad !== bd) return ad - bd
                return a.name.localeCompare(b.name)
            })
            return sorted.map((entry) => ({
                kind: 'productEntry',
                entry,
                absPath: resolveSpaceAbsPath(prodRoot, entry.relPath),
            }))
        } catch (err) {
            if (gracefulMissing) {
                return [{ kind: 'empty', label: emptyLabel || '暂无产物' }]
            }
            return [{ kind: 'empty', label: gatewayErrorMessage(err), commandId: 'unistorage.checkServer' }]
        }
    }
}
