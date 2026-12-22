import * as fs from 'fs/promises'
import * as path from 'path'
import * as vscode from 'vscode'
import {
    CLIENT_ID,
    disposeGatewayClient,
    gatewayClient,
    gatewayErrorMessage,
    onGatewayEvent,
    pingServer,
    resetGatewayClient,
    serverUrlFromConfig,
} from './gateway'
import {
    buildPhysicalId,
    CANONICAL_MATERIAL_TYPE_ZONES,
    CANONICAL_STORAGE_PLUGINS,
    defaultBaseViewFilePath,
    deleteStorageBaseView,
    deleteStorageMount,
    detectPaperIdentifier,
    ensureStorageZones,
    isBaseViewSourcePath,
    upsertStorageBaseView,
    upsertStorageMount,
    type StorageBaseLayout,
    type StorageBaseView,
    type StorageEntryRecord,
    type StorageMountRecord,
    type StorageSpaceTab,
    type StorageWorkbenchDomain,
} from './materialsHelpers'
import { InspectorHub } from './inspectorHub'
import { InspectorViewProvider } from './inspectorView'
import { MaterialsNavView, type MaterialsNavNode, type WorkbenchFilterPreset } from './materialsNavView'
import {
    bakeWorkspaceFileToProduct,
    getSelectedWorkbenchItemId,
    handleBottomInspectorMetaSaved,
    openMaterialInUniPapers,
    openSpaceFileInEditor,
    openSystemTableInWorkbench,
    openUniStorageWorkbench,
    promoteProductFileToMaterial,
    refreshOpenWorkbench,
    revealSpaceEntryInOs,
    setWorkbenchMutationListener,
} from './workbenchPanel'
import {
    SHARED_DATASET_COMMAND_MAP,
    UNISTORAGE_EXCLUSIVE_DATASET_ALIAS,
    isUniDataAvailableInHostOrRegistry,
} from './datasetAliases'
import {
    BUILTIN_SYSTEM_TABLES,
    isSystemTableId,
    resolveDatasetDbFileRelPath,
    syncDatasetDbFiles,
    type SystemTableId,
} from './systemTablesHelpers'
import {
    CATEGORY_CONFIG,
    DatasetsView,
    LEGACY_BUCKET_CATEGORIES,
    PRIMARY_DB_CATEGORIES,
    deleteDatasetItemDialog,
    listCategoryItems,
    newDatasetItemDialog,
    renameDatasetItemDialog,
    type AssignableItemNode,
    type DatasetCategory,
    type DatasetItemNode,
    type SystemTableNode,
} from './datasets/datasetsView'
import {
    DATASET_EDITOR_VIEW_TYPE,
    DatasetEditorProvider,
    broadcastAutoSyncConfig,
    copyTableLiveRef,
    exportTableDatasetToXlsx,
    getActiveDatasetSession,
    getActiveGraphSession,
    notifyExternalChange,
    openDatasetEditor,
    provideDatasetDocument,
    requestActiveEditorReload,
    requestActiveEditorSave,
    setDatasetMutationListener,
    syncActiveEditorKind,
} from './datasets/datasetEditor'
import {
    broadcastDynamicsAutoSyncConfig,
    notifyDynamicsExternalChange,
    openDynamicsView,
    setDynamicsMutationListener,
} from './datasets/dynamicsView'
import {
    openQueryConsoleView,
    setQueryConsoleTableSavedListener,
} from './datasets/queryConsoleView'

/**
 * UniStorage VSCode 扩展（三域统一存储薄客户端）
 *
 * - 零本地业务存储：统筹 Materials (M_dir)、Workspace (W)、Product (P) 三域，
 *   所有操作均通过 @uni/gateway-client 调用 UniDataEngine materials.* / vault.* / product.* / pointer.* RPC。
 * - 状态栏实时展示 M:<n> W:<n> P:<n>，WS 事件监听 materials / vault / product / vault-switched 跨端自动刷新。
 */

const REFRESH_DEBOUNCE_MS = 250

let navViewRef: MaterialsNavView | null = null
let datasetsViewRef: DatasetsView | null = null
let statusBarItem: vscode.StatusBarItem | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null

function scheduleRefreshAll(): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
        refreshTimer = null
        navViewRef?.refresh()
        datasetsViewRef?.refresh()
        void refreshOpenWorkbench()
        void refreshServerStatus(true)
    }, REFRESH_DEBOUNCE_MS)
}

async function refreshServerStatus(silent = false): Promise<void> {
    if (!statusBarItem) return
    try {
        const summary = await pingServer()
        const mCount = summary.materialsInfo?.counts.items ?? 0
        const wCount = summary.vaultMapCount ?? 0
        const pCount = summary.productInfo?.artifactCount ?? 0
        statusBarItem.text = `$(database) UniStorage · M:${mCount} W:${wCount} P:${pCount}`
        statusBarItem.tooltip = [
            'UniGateway 已连接',
            `地址：${summary.serverUrl}`,
            `materialsRoot (M)：${summary.materialsRoot || '(未配置)'} [${mCount}]`,
            `workspaceRoot (W)：${summary.vaultRoot} [${wCount}]`,
            `productRoot (P)：${summary.productRoot || '(未配置)'} [${pCount}]`,
            `客户端：${CLIENT_ID}`,
        ].join('\n')
        statusBarItem.backgroundColor = undefined
        statusBarItem.command = 'unistorage.openWorkbench'
    } catch (err) {
        statusBarItem.text = '$(plug) UniStorage Server 离线'
        statusBarItem.tooltip = `无法连接 UniGateway (${gatewayClient().currentServerUrl})\n${gatewayErrorMessage(err)}\n点击重连`
        statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')
        statusBarItem.command = 'unistorage.checkServer'
        if (!silent) {
            void vscode.window
                .showWarningMessage(
                    `UniStorage：无法连接 UniGateway（${gatewayClient().currentServerUrl}）。`,
                    '配置服务端',
                )
                .then((picked) => {
                    if (picked === '配置服务端') void vscode.commands.executeCommand('unistorage.setServerUrl')
                })
        }
    }
}

function isReadOnlyStorageRpc(method: unknown): boolean {
    if (typeof method !== 'string' || !method) return true
    const lower = method.toLowerCase()
    return (
        lower === 'info' ||
        lower === 'health' ||
        lower === 'status' ||
        lower === 'ping' ||
        lower === 'list' ||
        lower === 'get' ||
        lower === 'read' ||
        lower === 'stat' ||
        lower === 'query' ||
        lower === 'search' ||
        lower === 'preview' ||
        lower === 'listvaults' ||
        lower === 'listkeys' ||
        lower.endsWith('.list') ||
        lower.endsWith('.get') ||
        lower.endsWith('.query') ||
        lower.endsWith('.info') ||
        lower.endsWith('.health') ||
        lower.endsWith('.status') ||
        lower.endsWith('.listkeys')
    )
}

function startStorageBroadcastWatcher(): vscode.Disposable {
    return onGatewayEvent((ev) => {
        if (ev.type === 'vault-switched') {
            if (ev.client === CLIENT_ID) return
            scheduleRefreshAll()
            return
        }
        if (ev.type !== 'rpc' || !ev.ok) return
        if (ev.client === CLIENT_ID) return
        if (isReadOnlyStorageRpc(ev.method)) return
        if (
            ev.ns === 'materials' ||
            ev.ns === 'vault' ||
            ev.ns === 'product' ||
            ev.ns === 'quote' ||
            ev.ns === 'storage' ||
            ev.ns.startsWith('storage.')
        ) {
            scheduleRefreshAll()
            return
        }
        if (ev.ns === 'dataset') {
            datasetsViewRef?.refresh()
            const isZoteroSync = ev.method === 'syncZotero'
            const category = (ev.detail?.category ?? (isZoteroSync ? 'literature' : null)) as DatasetCategory | null
            const id = ev.detail?.id ?? (isZoteroSync ? 'papers' : null)
            const kind = /delete/i.test(ev.method) ? 'deleted' : 'changed'
            notifyExternalChange(category, id, kind)
            notifyDynamicsExternalChange(category, id, kind)
        }
    })
}

// ---------- UniStorage 主命令 ----------

type OpenSpaceArg =
    | StorageSpaceTab
    | MaterialsNavNode
    | { space?: StorageSpaceTab; relPath?: string; dir?: string; openInEditor?: boolean }

type OpenWorkbenchArg =
    | WorkbenchFilterPreset
    | MaterialsNavNode
    | { space?: StorageSpaceTab; domain?: StorageWorkbenchDomain; baseViewId?: string }

async function openWorkbenchCommand(arg?: OpenWorkbenchArg): Promise<void> {
    if (arg && typeof arg === 'object' && 'kind' in arg) {
        if (arg.kind === 'basesRoot') {
            await openUniStorageWorkbench({ domain: 'views' })
            return
        }
        if (arg.kind === 'baseView') {
            await openUniStorageWorkbench({ domain: 'views', baseViewId: arg.view.id })
            return
        }
        if (arg.kind === 'spaceRoot') {
            await openUniStorageWorkbench({ domain: 'physical', tab: arg.space })
            return
        }
        if (arg.kind === 'pluginZone') {
            await openUniStorageWorkbench({
                tab: arg.zone.space,
                materialZone: arg.zone.space === 'materials' ? arg.zone.relPath : undefined,
                workspaceDir: arg.zone.space === 'workspace' ? arg.zone.relPath : undefined,
                productDir: arg.zone.space === 'product' ? arg.zone.relPath : undefined,
            })
            return
        }
        if (arg.kind === 'workspaceEntry') {
            if (arg.entry.kind === 'folder') {
                await openUniStorageWorkbench({ tab: 'workspace', workspaceDir: arg.entry.path })
            } else {
                await openUniStorageWorkbench({ tab: 'workspace', workspaceFile: arg.entry.path })
            }
            return
        }
        if (arg.kind === 'productEntry') {
            if (arg.entry.type === 'dir') {
                await openUniStorageWorkbench({ tab: 'product', productDir: arg.entry.relPath })
            } else {
                await openUniStorageWorkbench({ tab: 'product', productFile: arg.entry.relPath })
            }
            return
        }
        if (arg.kind === 'filter') {
            await openUniStorageWorkbench({ tab: 'materials', preset: arg.preset })
            return
        }
        if (arg.kind === 'collection') {
            await openUniStorageWorkbench({ tab: 'materials', preset: { label: arg.node.name, collectionId: arg.node.id } })
            return
        }
        if (arg.kind === 'smartCollection') {
            await openUniStorageWorkbench({
                tab: 'materials',
                preset: { label: arg.node.name, smartCollectionId: arg.node.id },
            })
            return
        }
        if (arg.kind === 'tag') {
            await openUniStorageWorkbench({
                tab: 'materials',
                preset: {
                    label: arg.node.name,
                    tagSlugs: [arg.node.slug],
                    includeSubtags: true,
                },
            })
            return
        }
        await openUniStorageWorkbench({ tab: 'materials' })
        return
    }

    if (arg && typeof arg === 'object' && ('domain' in arg || 'baseViewId' in arg)) {
        await openUniStorageWorkbench({
            domain: arg.domain || (arg.baseViewId ? 'views' : 'physical'),
            tab: arg.space,
            baseViewId: arg.baseViewId,
        })
        return
    }
    if (arg && typeof arg === 'object' && 'space' in arg && arg.space) {
        await openUniStorageWorkbench({ domain: 'physical', tab: arg.space })
        return
    }
    await openUniStorageWorkbench({
        domain: 'physical',
        tab: 'materials',
        preset: arg as WorkbenchFilterPreset | undefined,
    })
}

async function openSpaceCommand(arg?: OpenSpaceArg): Promise<void> {
    if (arg === 'materials' || arg === 'workspace' || arg === 'product') {
        await openUniStorageWorkbench({ tab: arg })
        return
    }
    if (arg && typeof arg === 'object' && 'kind' in arg) {
        if (arg.kind === 'spaceRoot') {
            await openUniStorageWorkbench({ tab: arg.space })
            return
        }
        if (arg.kind === 'pluginZone') {
            await openUniStorageWorkbench({
                tab: arg.zone.space,
                materialZone: arg.zone.space === 'materials' ? arg.zone.relPath : undefined,
                workspaceDir: arg.zone.space === 'workspace' ? arg.zone.relPath : undefined,
                productDir: arg.zone.space === 'product' ? arg.zone.relPath : undefined,
            })
            return
        }
        if (arg.kind === 'workspaceEntry') {
            if (arg.entry.kind === 'folder') {
                await openUniStorageWorkbench({ tab: 'workspace', workspaceDir: arg.entry.path })
            } else {
                await openUniStorageWorkbench({ tab: 'workspace', workspaceFile: arg.entry.path })
            }
            return
        }
        if (arg.kind === 'productEntry') {
            if (arg.entry.type === 'dir') {
                await openUniStorageWorkbench({ tab: 'product', productDir: arg.entry.relPath })
            } else {
                await openUniStorageWorkbench({ tab: 'product', productFile: arg.entry.relPath })
            }
            return
        }
        await openWorkbenchCommand(arg)
        return
    }
    if (arg && typeof arg === 'object' && !('kind' in arg) && 'space' in arg && arg.space) {
        if (arg.openInEditor && arg.relPath && (arg.space === 'workspace' || arg.space === 'product')) {
            try {
                await openSpaceFileInEditor(arg.space, arg.relPath)
            } catch (err) {
                void vscode.window.showWarningMessage(`UniStorage：打开文件失败——${gatewayErrorMessage(err)}`)
            }
            return
        }
        await openUniStorageWorkbench({
            tab: arg.space,
            workspaceDir: arg.space === 'workspace' ? arg.dir : undefined,
            workspaceFile: arg.space === 'workspace' ? arg.relPath : undefined,
            productDir: arg.space === 'product' ? arg.dir : undefined,
            productFile: arg.space === 'product' ? arg.relPath : undefined,
        })
        return
    }

    const picked = await vscode.window.showQuickPick(
        [
            { label: 'Materials (M_dir)', description: '受管原料、文献、标签 DAG 与合集', space: 'materials' as const },
            { label: 'Workspace (W)', description: '创作工作区、导图与文档浏览器', space: 'workspace' as const },
            { label: 'Product (P)', description: '交付产物预览与回流提升', space: 'product' as const },
        ],
        { placeHolder: '选择要打开的 UniStorage 存储域' },
    )
    if (!picked) return
    await openUniStorageWorkbench({ tab: picked.space })
}

async function openWorkspaceEntryCommand(
    arg?: MaterialsNavNode | { relPath?: string; path?: string; kind?: string },
): Promise<void> {
    let relPath = ''
    let entryKind = 'file'
    if (arg && typeof arg === 'object' && 'kind' in arg && arg.kind === 'workspaceEntry' && 'entry' in arg && arg.entry) {
        relPath = arg.entry.path
        entryKind = arg.entry.kind
    } else if (arg && typeof arg === 'object') {
        if ('relPath' in arg && typeof arg.relPath === 'string') relPath = arg.relPath
        else if ('path' in arg && typeof arg.path === 'string') relPath = arg.path
        if ('kind' in arg && typeof arg.kind === 'string') entryKind = arg.kind
    }
    if (!relPath) return
    if (entryKind === 'folder') {
        await openUniStorageWorkbench({ tab: 'workspace', workspaceDir: relPath })
        return
    }

    if (entryKind === 'map' || /\.(um|olook)$/i.test(relPath)) {
        try {
            const cmds = await vscode.commands.getCommands(true)
            if (cmds.includes('unimap.openMap')) {
                await vscode.commands.executeCommand('unimap.openMap', relPath)
                return
            }
        } catch {
            // fallback to editor below
        }
    }

    try {
        await openSpaceFileInEditor('workspace', relPath)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：打开 Workspace 文件失败——${gatewayErrorMessage(err)}`)
    }
}

async function createWorkspaceFolderCommand(arg?: MaterialsNavNode | { dir?: string }): Promise<void> {
    let baseDir = ''
    if (arg && typeof arg === 'object' && 'kind' in arg && arg.kind === 'workspaceEntry' && arg.entry.kind === 'folder') {
        baseDir = arg.entry.path
    } else if (arg && typeof arg === 'object' && 'kind' in arg && arg.kind === 'pluginZone' && arg.zone.space === 'workspace') {
        baseDir = arg.zone.relPath
    } else if (arg && typeof arg === 'object' && 'dir' in arg && typeof arg.dir === 'string') {
        baseDir = arg.dir
    }
    const name = await vscode.window.showInputBox({
        prompt: baseDir ? `在 Workspace/${baseDir} 下新建文件夹` : '在 Workspace 根目录新建文件夹',
        placeHolder: '例如 notes 或 chapters/drafts',
    })
    if (!name || !name.trim()) return
    const cleanName = name.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const targetDir = baseDir ? `${baseDir}/${cleanName}` : cleanName
    try {
        await gatewayClient().vault.ensureFolder({ dir: targetDir })
        scheduleRefreshAll()
        void vscode.window.showInformationMessage(`UniStorage：已在 Workspace 创建文件夹「${targetDir}」。`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：新建文件夹失败——${gatewayErrorMessage(err)}`)
    }
}

async function bakeWorkspaceFileCommand(arg?: MaterialsNavNode | { relPath?: string; file?: string }): Promise<void> {
    let relPath = ''
    if (arg && typeof arg === 'object' && 'kind' in arg && arg.kind === 'workspaceEntry' && arg.entry.kind !== 'folder') {
        relPath = arg.entry.path
    } else if (arg && typeof arg === 'object' && 'relPath' in arg && typeof arg.relPath === 'string') {
        relPath = arg.relPath
    } else if (arg && typeof arg === 'object' && 'file' in arg && typeof arg.file === 'string') {
        relPath = arg.file
    }

    if (!relPath) {
        const input = await vscode.window.showInputBox({
            prompt: '输入要固化到 Product 区的 Workspace 相对路径',
            placeHolder: '例如 docs/report.md 或 maps/overview.um',
        })
        if (!input || !input.trim()) return
        relPath = input.trim()
    }

    const fmtPick = await vscode.window.showQuickPick(
        [
            { label: 'Markdown', format: 'markdown' as const },
            { label: 'HTML', format: 'html' as const },
            { label: 'JSON', format: 'json' as const },
            { label: 'Mermaid', format: 'mermaid' as const },
        ],
        { placeHolder: `选择固化 ${relPath} 至 Product 的输出格式` },
    )
    if (!fmtPick) return

    try {
        const res = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `UniStorage：正在固化 ${relPath} 至 Product…` },
            () => bakeWorkspaceFileToProduct(relPath, fmtPick.format),
        )
        scheduleRefreshAll()
        void vscode.window
            .showInformationMessage(`UniStorage：已固化至 Product 区：${res.outRelPath}`, '在工作台查看 Product')
            .then((picked) => {
                if (picked === '在工作台查看 Product') {
                    void openUniStorageWorkbench({ tab: 'product', productFile: res.outRelPath })
                }
            })
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：固化至 Product 失败——${gatewayErrorMessage(err)}`)
    }
}

async function promoteProductToMaterialCommand(arg?: MaterialsNavNode | { relPath?: string }): Promise<void> {
    let relPath = ''
    if (arg && typeof arg === 'object' && 'kind' in arg && arg.kind === 'productEntry' && arg.entry.type === 'file') {
        relPath = arg.entry.relPath
    } else if (arg && typeof arg === 'object' && 'relPath' in arg && typeof arg.relPath === 'string') {
        relPath = arg.relPath
    }
    if (!relPath) {
        const input = await vscode.window.showInputBox({
            prompt: '输入要提升入库至 Materials 区的 Product 相对路径',
            placeHolder: '例如 reports/summary.md',
        })
        if (!input || !input.trim()) return
        relPath = input.trim()
    }
    try {
        const res = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `UniStorage：正在将 ${relPath} 提升至 Materials…` },
            () => promoteProductFileToMaterial(relPath),
        )
        scheduleRefreshAll()
        const dedup = res.deduplicated ? '（命中既有去重记录）' : ''
        void vscode.window.showInformationMessage(`UniStorage：已提升至 Materials「${res.item.title}」${dedup}`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：提升至 Materials 失败——${gatewayErrorMessage(err)}`)
    }
}

async function revealInOsCommand(arg?: MaterialsNavNode | { space?: StorageSpaceTab; relPath?: string; absPath?: string }): Promise<void> {
    if (arg && typeof arg === 'object' && 'kind' in arg) {
        if (arg.kind === 'mountItem') {
            try {
                await fs.stat(arg.mount.absPath)
                await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(arg.mount.absPath))
            } catch {
                void vscode.window.showWarningMessage(`UniStorage：本地文件系统不存在该目录：${arg.mount.absPath}`)
            }
            return
        }
        if (arg.kind === 'pluginZone') {
            await revealSpaceEntryInOs(arg.zone.space, arg.zone.relPath)
            return
        }
        if (arg.kind === 'materialsZoneEntry') {
            await revealSpaceEntryInOs('materials', arg.entry.relPath)
            return
        }
        if (arg.kind === 'workspaceEntry') {
            await revealSpaceEntryInOs('workspace', arg.entry.path)
            return
        }
        if (arg.kind === 'productEntry') {
            await revealSpaceEntryInOs('product', arg.entry.relPath)
            return
        }
    }
    if (
        arg &&
        typeof arg === 'object' &&
        !('kind' in arg) &&
        'space' in arg &&
        'relPath' in arg &&
        typeof arg.relPath === 'string' &&
        arg.relPath &&
        (arg.space === 'materials' || arg.space === 'workspace' || arg.space === 'product')
    ) {
        await revealSpaceEntryInOs(arg.space, arg.relPath)
    }
}

async function ensurePluginZonesCommand(): Promise<void> {
    try {
        const snapshot = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'UniStorage：正在补齐三域分区空目录…' },
            () => ensureStorageZones(gatewayClient()),
        )
        scheduleRefreshAll()
        const total = snapshot.zones.length
        void vscode.window.showInformationMessage(`UniStorage：已补齐三域分区目录（共 ${total} 个分区）。`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：补齐空分区失败——${gatewayErrorMessage(err)}`)
    }
}

async function createBaseViewCommand(): Promise<void> {
    const name = await vscode.window.showInputBox({
        prompt: '新建逻辑视图名称（保存至 Workspace/UniMaterials/*.usv）',
        placeHolder: '例如：本周待读论文 或 2026 导图汇总',
    })
    if (!name || !name.trim()) return

    const formPick = await vscode.window.showQuickPick(
        [
            { label: '表格', description: '列式数据库视图', layout: 'table' as StorageBaseLayout },
            { label: '卡片', description: '网格卡片视图', layout: 'cards' as StorageBaseLayout },
            { label: '列表', description: '紧凑行列表视图', layout: 'list' as StorageBaseLayout },
            { label: '看板', description: '按状态或空间分列', layout: 'board' as StorageBaseLayout },
        ],
        { placeHolder: '选择初始展现形式（可在工作台随时切换）' },
    )
    if (!formPick) return

    const slug = name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32)
    const id = `custom:${slug || 'view'}-${Date.now().toString(36)}`
    const formId = `form:${formPick.layout}`
    const newView: StorageBaseView = {
        kind: 'unistorage.view',
        version: 1,
        id,
        name: name.trim(),
        builtin: false,
        filePath: defaultBaseViewFilePath(id),
        source: { spaces: ['materials', 'workspace', 'product'] },
        filterGroup: { combinator: 'and', rules: [] },
        layout: formPick.layout,
        groupBy: formPick.layout === 'board' ? 'triageStatus' : 'none',
        sortBy: 'mtimeDesc',
        forms: [
            {
                id: formId,
                name: formPick.label,
                type: formPick.layout,
                groupBy: formPick.layout === 'board' ? 'triageStatus' : 'none',
                sortBy: 'mtimeDesc',
            },
        ],
        activeFormId: formId,
    }
    try {
        const saved = await upsertStorageBaseView(gatewayClient(), newView)
        scheduleRefreshAll()
        await openUniStorageWorkbench({ domain: 'views', baseViewId: saved.id })
    } catch {
        // 服务端暂未挂载 storage.views.upsert 时仍打开工作台
        scheduleRefreshAll()
        await openUniStorageWorkbench({ domain: 'views', baseViewId: newView.id })
    }
}

async function openBaseViewSourceFileCommand(
    arg?: MaterialsNavNode | { id?: string; filePath?: string; builtin?: boolean },
): Promise<void> {
    let relPath = ''
    if (arg && typeof arg === 'object' && 'kind' in arg && arg.kind === 'baseView') {
        if (arg.view.builtin) {
            void vscode.window.showInformationMessage('UniStorage：内置视图无物理 .usv 源文件。')
            return
        }
        relPath = arg.view.filePath || defaultBaseViewFilePath(arg.view.id)
    } else if (arg && typeof arg === 'object' && !('kind' in arg)) {
        if (arg.builtin) {
            void vscode.window.showInformationMessage('UniStorage：内置视图无物理 .usv 源文件。')
            return
        }
        if (typeof arg.filePath === 'string' && arg.filePath.trim()) {
            relPath = arg.filePath.trim()
        } else if (typeof arg.id === 'string' && arg.id.trim()) {
            relPath = defaultBaseViewFilePath(arg.id.trim())
        }
    }
    if (!relPath) return
    try {
        await openSpaceFileInEditor('workspace', relPath)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：打开 .usv 源文件失败——${gatewayErrorMessage(err)}`)
    }
}

async function deleteBaseViewCommand(arg?: MaterialsNavNode | { id?: string }): Promise<void> {
    let viewId = ''
    let viewName = ''
    if (arg && typeof arg === 'object' && 'kind' in arg && arg.kind === 'baseView') {
        if (arg.view.builtin) {
            void vscode.window.showInformationMessage('UniStorage：内置视图不可删除。')
            return
        }
        viewId = arg.view.id
        viewName = arg.view.name
    } else if (arg && typeof arg === 'object' && 'id' in arg && typeof arg.id === 'string') {
        viewId = arg.id.trim()
        viewName = viewId
    }
    if (!viewId) return

    const confirm = await vscode.window.showWarningMessage(
        `确定删除逻辑视图「${viewName}」？`,
        { modal: true },
        '删除',
    )
    if (confirm !== '删除') return

    try {
        await deleteStorageBaseView(gatewayClient(), viewId)
        scheduleRefreshAll()
        void vscode.window.showInformationMessage(`UniStorage：已删除逻辑视图「${viewName}」。`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：删除逻辑视图失败——${gatewayErrorMessage(err)}`)
    }
}

async function declareMountCommand(
    arg?: MaterialsNavNode | { role?: StorageSpaceTab; space?: StorageSpaceTab },
): Promise<void> {
    let preferredRole: StorageSpaceTab | undefined
    if (arg && typeof arg === 'object' && 'kind' in arg) {
        if (arg.kind === 'spaceRoot' || arg.kind === 'mountsGroup') {
            preferredRole = arg.space
        } else if (arg.kind === 'mountItem') {
            preferredRole = arg.mount.role
        }
    } else if (arg && typeof arg === 'object') {
        const candidate = ('role' in arg ? arg.role : undefined) ?? ('space' in arg ? arg.space : undefined)
        if (candidate === 'materials' || candidate === 'workspace' || candidate === 'product') {
            preferredRole = candidate
        }
    }

    const picked = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: '选择要声明归属的物理文件夹',
    })
    if (!picked || picked.length === 0) return
    const absPath = picked[0]!.fsPath
    const folderLabel = path.basename(absPath) || absPath

    const roleOptions: Array<{ label: string; description: string; role: StorageSpaceTab }> = [
        { label: 'Materials', description: '原料、文献与参考素材集合', role: 'materials' },
        { label: 'Workspace', description: '创作工作区、导图与文档集合', role: 'workspace' },
        { label: 'Product', description: '已固化交付产物集合', role: 'product' },
    ]
    if (preferredRole) {
        roleOptions.sort((a, b) => (a.role === preferredRole ? -1 : b.role === preferredRole ? 1 : 0))
    }

    const rolePick = await vscode.window.showQuickPick(roleOptions, {
        placeHolder: `选择「${folderLabel}」归属的抽象资源集合`,
    })
    if (!rolePick) return

    const zoneDefs = rolePick.role === 'materials' ? CANONICAL_MATERIAL_TYPE_ZONES : CANONICAL_STORAGE_PLUGINS
    const zonePick = await vscode.window.showQuickPick(
        [
            { label: '不指定分区', description: '归属整个资源集合', zoneSlug: undefined as string | undefined },
            ...zoneDefs.map((z) => ({
                label: z.name,
                description: z.label,
                zoneSlug: z.slug as string | undefined,
            })),
        ],
        { placeHolder: `可选：将「${folderLabel}」限定到指定分区` },
    )
    if (!zonePick) return

    try {
        await upsertStorageMount(gatewayClient(), {
            absPath,
            role: rolePick.role,
            zoneSlug: zonePick.zoneSlug,
            label: folderLabel,
        })
        scheduleRefreshAll()
        const zoneSuffix = zonePick.zoneSlug ? ` / ${zonePick.label}` : ''
        void vscode.window.showInformationMessage(
            `UniStorage：已声明「${folderLabel}」归属至 ${rolePick.label}${zoneSuffix}。`,
        )
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：声明物理文件夹归属失败——${gatewayErrorMessage(err)}`)
    }
}

async function removeMountCommand(
    arg?: MaterialsNavNode | Partial<StorageMountRecord>,
): Promise<void> {
    let mountId = ''
    let mountLabel = ''
    let isBuiltin = false
    if (arg && typeof arg === 'object' && 'kind' in arg && arg.kind === 'mountItem') {
        mountId = arg.mount.id
        mountLabel = arg.mount.label || path.basename(arg.mount.absPath) || arg.mount.id
        isBuiltin = Boolean(arg.mount.builtin)
    } else if (arg && typeof arg === 'object' && !('kind' in arg) && 'id' in arg && typeof arg.id === 'string') {
        mountId = arg.id.trim()
        mountLabel =
            (typeof arg.label === 'string' && arg.label.trim()) ||
            (typeof arg.absPath === 'string' && arg.absPath.trim() ? path.basename(arg.absPath.trim()) : '') ||
            mountId
        isBuiltin = Boolean(arg.builtin)
    }
    if (!mountId) return
    if (isBuiltin) {
        void vscode.window.showInformationMessage('UniStorage：默认根目录不可取消归属。')
        return
    }

    const confirm = await vscode.window.showWarningMessage(
        `确定取消「${mountLabel}」的归属声明？\n\n仅移除 UniStorage 中的逻辑挂载记录，不会删除或修改磁盘上的任何文件。`,
        { modal: true },
        '取消归属',
    )
    if (confirm !== '取消归属') return

    try {
        await deleteStorageMount(gatewayClient(), mountId)
        scheduleRefreshAll()
        void vscode.window.showInformationMessage(`UniStorage：已取消「${mountLabel}」的归属声明（磁盘文件未受影响）。`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：取消文件夹归属声明失败——${gatewayErrorMessage(err)}`)
    }
}

async function focusBottomInspectorCommand(): Promise<void> {
    try {
        await vscode.commands.executeCommand('unistorage.bottomInspector.focus')
    } catch {
        // ignore if view not yet registered in test harness
    }
}

function navNodeToInspectorEntry(node: MaterialsNavNode): StorageEntryRecord | null {
    if (node.kind === 'workspaceEntry') {
        const cleanRel = node.entry.path.replace(/\\/g, '/').replace(/^\/+/, '')
        return {
            physicalId: buildPhysicalId('workspace', cleanRel),
            space: 'workspace',
            relPath: cleanRel,
            name: node.entry.name,
            ext: path.posix.extname(node.entry.name).toLowerCase(),
            kind: node.entry.kind,
            sizeBytes: node.entry.size,
            mtimeMs: node.entry.mtimeMs,
        }
    }
    if (node.kind === 'productEntry') {
        const cleanRel = node.entry.relPath.replace(/\\/g, '/').replace(/^\/+/, '')
        return {
            physicalId: buildPhysicalId('product', cleanRel),
            space: 'product',
            relPath: cleanRel,
            name: node.entry.name,
            ext: path.posix.extname(node.entry.name).toLowerCase(),
            kind: node.entry.type === 'dir' ? 'folder' : 'product',
            sizeBytes: node.entry.size,
            mtimeMs: node.entry.mtimeMs,
        }
    }
    if (node.kind === 'materialsZoneEntry') {
        const cleanRel = node.entry.relPath.replace(/\\/g, '/').replace(/^\/+/, '')
        return {
            physicalId: buildPhysicalId('materials', cleanRel),
            space: 'materials',
            relPath: cleanRel,
            name: node.entry.name,
            ext: path.posix.extname(node.entry.name).toLowerCase(),
            kind: node.entry.type === 'dir' ? 'folder' : 'material',
            sizeBytes: node.entry.size,
            mtimeMs: node.entry.mtimeMs,
        }
    }
    return null
}

// ---------- 兼容 UniMaterials 命令实现 ----------

async function ingestByIdentifierCommand(): Promise<void> {
    const raw = await vscode.window.showInputBox({
        prompt: '输入 DOI 或 arXiv ID / URL（如 10.1038/s41586-021-03819-2 或 2301.00001）',
        placeHolder: '10.xxxx/... 或 arXiv:2301.00001',
    })
    if (!raw || !raw.trim()) return
    const detected = detectPaperIdentifier(raw)
    if (!detected) {
        void vscode.window.showWarningMessage('UniStorage：未识别为有效的 DOI 或 arXiv 标识。')
        return
    }
    try {
        const res = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `UniStorage：正在解析并入库 (${detected.sourceType})…` },
            () => gatewayClient().materials.ingest({ sourceType: detected.sourceType, payload: detected.payload }),
        )
        scheduleRefreshAll()
        const status = res.deduplicated ? '（命中既有去重记录）' : ''
        void vscode.window.showInformationMessage(`UniStorage：已入库「${res.item.title}」${status}`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：入库失败——${gatewayErrorMessage(err)}`)
    }
}

async function importFileCommand(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: true,
        openLabel: '导入至 materialsRoot',
    })
    if (!picked || picked.length === 0) return

    try {
        let created = 0
        let dedup = 0
        await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `UniStorage：正在导入 ${picked.length} 个本地文件至 materialsRoot…` },
            async () => {
                for (const uri of picked) {
                    const fsPath = uri.fsPath
                    const bytes = await fs.readFile(fsPath)
                    const fileName = path.basename(fsPath)
                    const res = await gatewayClient().materials.ingest({
                        sourceType: 'file',
                        payload: `materials://file/uploads/${fileName}`,
                        title: fileName,
                        meta: { contentBase64: bytes.toString('base64') },
                    })
                    if (res.created) created += 1
                    if (res.deduplicated) dedup += 1
                }
            },
        )
        scheduleRefreshAll()
        void vscode.window.showInformationMessage(
            `UniStorage：导入完成（新增 ${created} · 去重 ${dedup}，写入 materialsRoot）。`,
        )
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：导入本地文件失败——${gatewayErrorMessage(err)}`)
    }
}

async function importBibtexCommand(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        filters: { 'BibTeX / RIS': ['bib', 'bibtex', 'ris', 'txt'] },
        openLabel: '选择 BibTeX 或 RIS 文件',
    })
    if (!picked || picked.length === 0) return
    const filePath = picked[0]!.fsPath
    const content = await fs.readFile(filePath, 'utf8')
    const isRis = /\.ris$/i.test(filePath) || (/^\s*TY\s{2}-/m.test(content) && !content.includes('@'))
    const sourceType = isRis ? 'ris' : 'bibtex'
    try {
        const res = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `UniStorage：正在导入 ${sourceType.toUpperCase()} 文献…` },
            () => gatewayClient().materials.ingest({ sourceType, payload: content }),
        )
        scheduleRefreshAll()
        void vscode.window.showInformationMessage(`UniStorage：已导入 ${res.items.length} 条文献记录。`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：BibTeX/RIS 导入失败——${gatewayErrorMessage(err)}`)
    }
}

async function importFolderCommand(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: '选择要导入的文件夹',
    })
    if (!picked || picked.length === 0) return
    try {
        const res = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'UniStorage：正在扫描并导入文件夹…' },
            () => gatewayClient().materials.importFolder({ dirPath: picked[0]!.fsPath, recursive: true }),
        )
        scheduleRefreshAll()
        void vscode.window.showInformationMessage(
            `UniStorage：已导入 ${res.importedCount} 项（去重 ${res.deduplicatedCount}）。`,
        )
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：文件夹导入失败——${gatewayErrorMessage(err)}`)
    }
}

async function syncZoteroCommand(): Promise<void> {
    try {
        const res = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'UniStorage：正在从 Zotero 同步文献至原料库…' },
            () => gatewayClient().materials.syncZotero({ limit: 5000 }),
        )
        scheduleRefreshAll()
        void vscode.window.showInformationMessage(
            `UniStorage：Zotero 同步完成——共 ${res.syncedCount} 篇（新增 ${res.createdCount} · 更新 ${res.updatedCount} · 模式 ${res.mode}）。`,
        )
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：Zotero 同步失败——${gatewayErrorMessage(err)}`)
    }
}

async function exportBibliographyCommand(node?: MaterialsNavNode): Promise<void> {
    const formatPick = await vscode.window.showQuickPick(
        [
            { label: 'BibTeX (.bib)', format: 'bibtex' as const },
            { label: 'CSL-JSON (.json)', format: 'csl-json' as const },
            { label: 'RIS (.ris)', format: 'ris' as const },
            { label: 'Markdown (.md)', format: 'markdown' as const },
        ],
        { placeHolder: '选择导出参考文献格式（写入 productRoot）' },
    )
    if (!formatPick) return
    const collectionId = node && node.kind === 'collection' ? node.node.id : undefined
    try {
        const res = await gatewayClient().materials.exportBibliography({
            collectionId,
            format: formatPick.format,
            writeToProduct: true,
        })
        scheduleRefreshAll()
        void vscode.window.showInformationMessage(
            `UniStorage：已导出 ${res.count} 条 (${res.format}) 至 Product 区：${res.outRelPath || res.outPath || ''}`,
        )
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：导出参考文献失败——${gatewayErrorMessage(err)}`)
    }
}

async function openInUniPapersCommand(arg?: { id?: string }): Promise<void> {
    const targetId = (arg && typeof arg.id === 'string' && arg.id) || getSelectedWorkbenchItemId()
    if (targetId) {
        await openMaterialInUniPapers(targetId)
        return
    }
    try {
        const items = await gatewayClient().materials.list({ limit: 100 })
        const candidates = items.filter(
            (it) => it.assetType === 'paper' || it.assetType === 'pdf' || it.attachments.length > 0,
        )
        const source = candidates.length > 0 ? candidates : items
        if (source.length === 0) {
            void vscode.window.showInformationMessage('UniStorage：当前原料库为空，请先导入 PDF 或文献。')
            return
        }
        const picked = await vscode.window.showQuickPick(
            source.map((it) => ({
                label: `$(file-pdf) ${it.title}`,
                description: `${it.assetType}${it.year ? ' · ' + it.year : ''}`,
                id: it.id,
            })),
            { placeHolder: '选择要在 UniPapers 中打开批注的文献 / PDF' },
        )
        if (!picked) return
        await openMaterialInUniPapers(picked.id)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：读取原料列表失败——${gatewayErrorMessage(err)}`)
    }
}

async function migrateLegacyDatasetsCommand(): Promise<void> {
    try {
        const res = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'UniStorage：正在从旧 Unidataset 桶迁移文献与素材…' },
            () => gatewayClient().materials.migrateLegacyDatasets({ categories: ['literature', 'web', 'materials'] }),
        )
        scheduleRefreshAll()
        void vscode.window.showInformationMessage(
            `UniStorage：旧桶迁移完成——新增迁移 ${res.migrated} 项，跳过重复 ${res.skipped} 项。`,
        )
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：旧桶迁移失败——${gatewayErrorMessage(err)}`)
    }
}

async function setServerUrlCommand(): Promise<void> {
    const current = serverUrlFromConfig()
    const value = await vscode.window.showInputBox({
        prompt: 'UniGateway 地址（POST /rpc + WS /ws）',
        value: current,
        placeHolder: 'auto 或 http://127.0.0.1:47290',
        validateInput: (val) => {
            const trimmed = val.trim()
            if (!trimmed || trimmed === 'auto') return undefined
            if (!/^https?:\/\/.+/i.test(trimmed)) return '格式：http://host:port 或 auto'
            return undefined
        },
    })
    if (!value || value.trim() === current) return
    await vscode.workspace.getConfiguration('unistorage').update('serverUrl', value.trim(), vscode.ConfigurationTarget.Global)
}

// ---------- 数据表与图谱 (UniData 融合命令) ----------

async function openDatasetCommand(node?: AssignableItemNode | { category?: DatasetCategory; id?: string; name?: string }): Promise<void> {
    if (node && typeof node === 'object' && node.id && node.category) {
        await openDatasetEditor(node.category, node.id, node.name || node.id)
        return
    }
    const picks: Array<{ label: string; description: string; node: DatasetItemNode }> = []
    for (const cat of PRIMARY_DB_CATEGORIES) {
        for (const item of await listCategoryItems(cat)) {
            picks.push({
                label: `$(${CATEGORY_CONFIG[cat].itemIcon}) ${item.name}`,
                description: `${CATEGORY_CONFIG[cat].label} · ${item.ref}`,
                node: item,
            })
        }
    }
    for (const cat of LEGACY_BUCKET_CATEGORIES) {
        for (const item of await listCategoryItems(cat)) {
            picks.push({
                label: `$(archive) ${item.name}`,
                description: `[旧桶归档] ${CATEGORY_CONFIG[cat].label} · ${item.ref}`,
                node: item,
            })
        }
    }
    if (picks.length === 0) {
        void vscode.window.showInformationMessage('UniStorage：当前 Vault 内暂无数据表或图谱，可先新建数据集。')
        return
    }
    const picked = await vscode.window.showQuickPick(picks, { placeHolder: '选择要打开的数据集' })
    if (!picked) return
    await openDatasetEditor(picked.node.category, picked.node.id, picked.node.name)
}

async function newDatasetCommand(node?: { category?: DatasetCategory } | DatasetItemNode): Promise<void> {
    const target = node && 'category' in node && node.category ? node.category : undefined
    const created = await newDatasetItemDialog(target)
    if (!created) return
    datasetsViewRef?.refresh()
    await openDatasetEditor(created.category, created.id, created.name)
}

async function renameDatasetItemCommand(node?: DatasetItemNode): Promise<void> {
    const ref = await renameDatasetItemDialog(node)
    if (!ref) return
    datasetsViewRef?.refresh()
}

async function deleteDatasetItemCommand(node?: DatasetItemNode): Promise<void> {
    const deleted = await deleteDatasetItemDialog(node)
    if (!deleted || !node) return
    datasetsViewRef?.refresh()
    notifyExternalChange(node.category, node.id, 'deleted')
    notifyDynamicsExternalChange(node.category, node.id, 'deleted')
}

async function openDynamicsCommand(node?: DatasetItemNode): Promise<void> {
    if (node?.id && node.category) {
        if (node.category !== 'graphs') {
            void vscode.window.showWarningMessage('UniStorage：动力学模拟仅支持 GraphDB（graphs）。')
            return
        }
        await openDynamicsView(node.id, node.name)
        return
    }
    const activeGraph = getActiveGraphSession()
    if (activeGraph) {
        await openDynamicsView(activeGraph.id, activeGraph.name)
        return
    }
    const picks: Array<{ label: string; description: string; node: DatasetItemNode }> = []
    for (const item of await listCategoryItems('graphs')) {
        picks.push({
            label: `$(pulse) ${item.name}`,
            description: `${CATEGORY_CONFIG.graphs.label} · ${item.ref}`,
            node: item,
        })
    }
    if (picks.length === 0) {
        void vscode.window.showInformationMessage('UniStorage：当前 Vault 内暂无 GraphDB，可先在 graphs 分类下新建。')
        return
    }
    const picked = await vscode.window.showQuickPick(picks, { placeHolder: '选择要进行动力学模拟的图谱' })
    if (!picked) return
    await openDynamicsView(picked.node.id, picked.node.name)
}

async function exportTableToUniOfficeCommand(node?: AssignableItemNode): Promise<void> {
    let target: { category: DatasetCategory; id: string; name: string } | null = null
    if (node?.id && node.category) {
        target = { category: node.category, id: node.id, name: node.name }
    } else {
        const active = getActiveDatasetSession()
        if (active && active.category === 'tables') target = active
    }
    if (!target) {
        const tables = await listCategoryItems('tables')
        if (tables.length === 0) {
            void vscode.window.showInformationMessage('UniStorage：当前 Vault 内暂无 TableDB 数据表。')
            return
        }
        const picked = await vscode.window.showQuickPick(
            tables.map((t) => ({ label: `$(table) ${t.name}`, description: t.ref, item: t })),
            { placeHolder: '选择要导出或引用至 UniOffice 的 TableDB 数据表' },
        )
        if (!picked) return
        target = { category: picked.item.category, id: picked.item.id, name: picked.item.name }
    }
    if (target.category !== 'tables') {
        void vscode.window.showWarningMessage('UniStorage：UniOffice 表格导出与活块引用仅支持 TableDB (tables)。')
        return
    }
    const mode = await vscode.window.showQuickPick(
        [
            { id: 'xlsx' as const, label: '$(file-symlink-file) 导出为 UniOffice 表格 (.xlsx)', description: '生成标准 OOXML 工作簿' },
            { id: 'live-directive' as const, label: '$(link) 复制 UniOffice 活块引用 (:::live-table)', description: `unidataset://tables/${target.id}` },
            { id: 'uri' as const, label: '$(copy) 仅复制协议 URI', description: `unidataset://tables/${target.id}` },
        ],
        { placeHolder: `选择「${target.name}」的 UniOffice 桥接操作` },
    )
    if (!mode) return
    if (mode.id === 'xlsx') {
        await exportTableDatasetToXlsx(target.category, target.id, target.name)
    } else if (mode.id === 'live-directive') {
        await copyTableLiveRef(target.id, target.name)
    } else {
        const uri = `unidataset://tables/${target.id}`
        await vscode.env.clipboard.writeText(uri)
        void vscode.window.showInformationMessage(`UniStorage：已复制协议 URI：${uri}`)
    }
}

async function openSystemTableCommand(
    arg?: SystemTableNode | { tableId?: string; id?: string } | SystemTableId,
): Promise<void> {
    let tableId: SystemTableId | null = null
    if (typeof arg === 'string' && isSystemTableId(arg)) {
        tableId = arg
    } else if (arg && typeof arg === 'object') {
        const candidate = 'tableId' in arg ? arg.tableId : 'id' in arg ? arg.id : undefined
        if (isSystemTableId(candidate)) {
            tableId = candidate
        }
    }
    if (!tableId) {
        const picked = await vscode.window.showQuickPick(
            BUILTIN_SYSTEM_TABLES.map((t) => ({
                label: `$(table) ${t.name}`,
                description: t.fileRelPath,
                detail: t.description,
                tableId: t.id,
            })),
            { placeHolder: '选择要打开的 UniStorage 系统表（核心列只读，支持追加字段）' },
        )
        if (!picked) return
        tableId = picked.tableId
    }
    await openSystemTableInWorkbench(tableId)
}

async function syncDbFilesCommand(): Promise<void> {
    try {
        const res = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'UniStorage：正在同步 .ustd / .usgd 数据库文件…' },
            () => syncDatasetDbFiles(gatewayClient()),
        )
        datasetsViewRef?.refresh()
        if (res.fallback) {
            void vscode.window.showWarningMessage(`UniStorage：${res.message}`)
        } else {
            void vscode.window.showInformationMessage(`UniStorage：${res.message}`)
        }
    } catch (err) {
        void vscode.window.showWarningMessage(`UniStorage：同步 .ustd / .usgd 失败——${gatewayErrorMessage(err)}`)
    }
}

async function openDbSourceFileCommand(
    node?:
        | SystemTableNode
        | AssignableItemNode
        | { kind?: string; tableId?: string; category?: string; id?: string; fileRelPath?: string },
): Promise<void> {
    let relPath: string | null = null
    let isSystem = false
    if (node && typeof node === 'object') {
        if ('fileRelPath' in node && typeof node.fileRelPath === 'string' && node.fileRelPath.trim()) {
            relPath = node.fileRelPath.trim()
            isSystem = node.kind === 'systemTable'
        } else if ('tableId' in node && isSystemTableId(node.tableId)) {
            relPath = resolveDatasetDbFileRelPath('systemTable', node.tableId)
            isSystem = true
        } else if ('category' in node && 'id' in node && typeof node.category === 'string' && typeof node.id === 'string') {
            relPath = resolveDatasetDbFileRelPath(node.category, node.id)
        }
    }
    if (!relPath) {
        void vscode.window.showInformationMessage('UniStorage：仅 TableDB (.ustd)、GraphDB (.usgd) 与系统表支持打开底层数据库文件。')
        return
    }
    try {
        await openSpaceFileInEditor('workspace', relPath)
    } catch {
        // 文件可能尚未同步落盘：尝试触发一次同步再打开
        try {
            if (isSystem && node && typeof node === 'object' && 'tableId' in node && isSystemTableId(node.tableId)) {
                await gatewayClient().call('storage', 'systemTables.query', { tableId: node.tableId, limit: 1 }).catch(() => undefined)
            } else {
                await syncDatasetDbFiles(gatewayClient())
            }
            await openSpaceFileInEditor('workspace', relPath)
        } catch (err) {
            void vscode.window.showWarningMessage(
                `UniStorage：无法打开底层文件 ${relPath}——${gatewayErrorMessage(err)}（可先执行「同步数据表与图谱文件 (.ustd / .usgd)」）`,
            )
        }
    }
}

// ---------- 激活入口 ----------

// An enabled UniData owns its original commands before its activate() runs.
// Prefer the single-host capability table when running inside `union.union`,
// falling back to the extension registry only in standalone multi-extension hosts.
function registerDatasetAliases(context: vscode.ExtensionContext): void {
    const alias = (aliasCommand: string, targetCommand: string) =>
        vscode.commands.registerCommand(aliasCommand, (...args: unknown[]) =>
            vscode.commands.executeCommand(targetCommand, ...args))

    context.subscriptions.push(
        alias(
            UNISTORAGE_EXCLUSIVE_DATASET_ALIAS.aliasCommand,
            UNISTORAGE_EXCLUSIVE_DATASET_ALIAS.targetCommand,
        ),
    )
    const aliases: vscode.Disposable[] = []
    const clear = () => aliases.splice(0).forEach(registration => registration.dispose())
    const sync = () => {
        const unidataOwned = isUniDataAvailableInHostOrRegistry({
            getExtension: (id) =>
                typeof vscode.extensions?.getExtension === 'function'
                    ? vscode.extensions.getExtension(id)
                    : undefined,
        })
        if (unidataOwned) return clear()
        if (aliases.length) return
        for (const [aliasCommand, targetCommand] of Object.entries(SHARED_DATASET_COMMAND_MAP)) {
            aliases.push(alias(aliasCommand, targetCommand))
        }
    }
    sync()
    const onExtChange =
        typeof vscode.extensions?.onDidChange === 'function'
            ? vscode.extensions.onDidChange(sync)
            : new vscode.Disposable(() => undefined)
    context.subscriptions.push(onExtChange, new vscode.Disposable(clear))
}

export function activate(context: vscode.ExtensionContext): void {
    navViewRef = new MaterialsNavView()
    datasetsViewRef = new DatasetsView()

    const treeView = vscode.window.createTreeView('unistorage.nav', {
        treeDataProvider: navViewRef,
        showCollapseAll: true,
    })

    const datasetsTreeView = vscode.window.createTreeView('unistorage.datasets', {
        treeDataProvider: datasetsViewRef,
        showCollapseAll: true,
    })

    const datasetDocProvider =
        typeof vscode.workspace.registerTextDocumentContentProvider === 'function'
            ? vscode.workspace.registerTextDocumentContentProvider('unistorage-dataset', {
                  provideTextDocumentContent: (uri) => provideDatasetDocument(uri),
              })
            : new vscode.Disposable(() => undefined)

    const datasetEditorReg =
        typeof vscode.window.registerCustomEditorProvider === 'function'
            ? vscode.window.registerCustomEditorProvider(DATASET_EDITOR_VIEW_TYPE, new DatasetEditorProvider(), {
                  webviewOptions: { retainContextWhenHidden: true },
                  supportsMultipleEditorsPerDocument: false,
              })
            : new vscode.Disposable(() => undefined)

    const tabsChangeSub =
        vscode.window.tabGroups && typeof vscode.window.tabGroups.onDidChangeTabs === 'function'
            ? vscode.window.tabGroups.onDidChangeTabs(() => syncActiveEditorKind())
            : new vscode.Disposable(() => undefined)

    const activeEditorSub =
        typeof vscode.window.onDidChangeActiveTextEditor === 'function'
            ? vscode.window.onDidChangeActiveTextEditor(() => syncActiveEditorKind())
            : new vscode.Disposable(() => undefined)

    setDatasetMutationListener(() => datasetsViewRef?.refresh())
    setDynamicsMutationListener(() => datasetsViewRef?.refresh())
    setQueryConsoleTableSavedListener(() => datasetsViewRef?.refresh())

    const inspectorProvider = new InspectorViewProvider()
    const inspectorReg =
        typeof vscode.window.registerWebviewViewProvider === 'function'
            ? vscode.window.registerWebviewViewProvider(InspectorViewProvider.viewId, inspectorProvider, {
                  webviewOptions: { retainContextWhenHidden: true },
              })
            : new vscode.Disposable(() => undefined)

    const selectionSub =
        typeof treeView.onDidChangeSelection === 'function'
            ? treeView.onDidChangeSelection((e) => {
                  const first = e.selection?.[0]
                  if (!first) return
                  const entry = navNodeToInspectorEntry(first)
                  if (entry) {
                      InspectorHub.getInstance().setSelection(entry)
                  }
              })
            : new vscode.Disposable(() => undefined)

    const metaSavedSub = InspectorHub.getInstance().onDidMetaSaved((meta) => {
        void handleBottomInspectorMetaSaved(meta)
    })

    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 88)
    statusBarItem.name = 'UniStorage Server'
    statusBarItem.text = '$(database) UniStorage'
    statusBarItem.command = 'unistorage.openWorkbench'
    statusBarItem.show()

    const broadcastWatcher = startStorageBroadcastWatcher()
    setWorkbenchMutationListener(() => scheduleRefreshAll())

    const usvSaveWatcher =
        typeof vscode.workspace.onDidSaveTextDocument === 'function'
            ? vscode.workspace.onDidSaveTextDocument((doc) => {
                  const fsPath = doc?.uri?.fsPath || doc?.fileName || ''
                  if (isBaseViewSourcePath(fsPath)) {
                      scheduleRefreshAll()
                  }
              })
            : new vscode.Disposable(() => undefined)

    context.subscriptions.push(
        treeView,
        datasetsTreeView,
        datasetDocProvider,
        datasetEditorReg,
        tabsChangeSub,
        activeEditorSub,
        inspectorProvider,
        inspectorReg,
        selectionSub,
        new vscode.Disposable(() => metaSavedSub.dispose()),
        statusBarItem,
        broadcastWatcher,
        usvSaveWatcher,
        // Primary UniStorage commands
        vscode.commands.registerCommand(
            'unistorage.openWorkbench',
            (arg?: OpenWorkbenchArg) => void openWorkbenchCommand(arg),
        ),
        vscode.commands.registerCommand('unistorage.openSpace', (arg?: OpenSpaceArg) => void openSpaceCommand(arg)),
        vscode.commands.registerCommand('unistorage.views.create', () => void createBaseViewCommand()),
        vscode.commands.registerCommand(
            'unistorage.views.openSourceFile',
            (arg?: MaterialsNavNode | { id?: string; filePath?: string; builtin?: boolean }) =>
                void openBaseViewSourceFileCommand(arg),
        ),
        vscode.commands.registerCommand(
            'unistorage.views.delete',
            (arg?: MaterialsNavNode | { id?: string }) => void deleteBaseViewCommand(arg),
        ),
        vscode.commands.registerCommand(
            'unistorage.mounts.declare',
            (arg?: MaterialsNavNode | { role?: StorageSpaceTab; space?: StorageSpaceTab }) =>
                void declareMountCommand(arg),
        ),
        vscode.commands.registerCommand(
            'unistorage.mounts.remove',
            (arg?: MaterialsNavNode | Partial<StorageMountRecord>) => void removeMountCommand(arg),
        ),
        vscode.commands.registerCommand('unistorage.focusBottomInspector', () => void focusBottomInspectorCommand()),
        vscode.commands.registerCommand(
            'unistorage.openWorkspaceEntry',
            (arg?: MaterialsNavNode | { relPath?: string; path?: string; kind?: string }) =>
                void openWorkspaceEntryCommand(arg),
        ),
        vscode.commands.registerCommand('unistorage.refresh', () => scheduleRefreshAll()),
        vscode.commands.registerCommand('unistorage.ensurePluginZones', () => void ensurePluginZonesCommand()),
        vscode.commands.registerCommand(
            'unistorage.createWorkspaceFolder',
            (arg?: MaterialsNavNode | { dir?: string }) => void createWorkspaceFolderCommand(arg),
        ),
        vscode.commands.registerCommand(
            'unistorage.bakeWorkspaceFile',
            (arg?: MaterialsNavNode | { relPath?: string; file?: string }) => void bakeWorkspaceFileCommand(arg),
        ),
        vscode.commands.registerCommand(
            'unistorage.promoteProductToMaterial',
            (arg?: MaterialsNavNode | { relPath?: string }) => void promoteProductToMaterialCommand(arg),
        ),
        vscode.commands.registerCommand(
            'unistorage.revealInOs',
            (arg?: MaterialsNavNode | { space?: StorageSpaceTab; relPath?: string }) =>
                void revealInOsCommand(arg),
        ),
        vscode.commands.registerCommand('unistorage.setServerUrl', () => void setServerUrlCommand()),
        vscode.commands.registerCommand('unistorage.checkServer', () => void refreshServerStatus()),
        vscode.commands.registerCommand('unistorage.openQueryConsole', () => void openQueryConsoleView()),
        vscode.commands.registerCommand(
            'unistorage.newDataset',
            (node?: { category?: DatasetCategory } | DatasetItemNode) => void newDatasetCommand(node),
        ),
        vscode.commands.registerCommand(
            'unistorage.openSystemTable',
            (arg?: SystemTableNode | { tableId?: string; id?: string } | SystemTableId) =>
                void openSystemTableCommand(arg),
        ),
        vscode.commands.registerCommand('unistorage.syncDbFiles', () => void syncDbFilesCommand()),
        vscode.commands.registerCommand(
            'unistorage.openDbSourceFile',
            (
                node?:
                    | SystemTableNode
                    | AssignableItemNode
                    | { kind?: string; tableId?: string; category?: string; id?: string; fileRelPath?: string },
            ) => void openDbSourceFileCommand(node),
        ),
        // UniStorage owns these commands even when UniData is active.
        vscode.commands.registerCommand(
            'unistorage.openDataset',
            (node?: AssignableItemNode | { category?: DatasetCategory; id?: string; name?: string }) =>
                void openDatasetCommand(node),
        ),
        vscode.commands.registerCommand('unistorage.refreshDatasets', () => datasetsViewRef?.refresh()),
        vscode.commands.registerCommand('unistorage.openDynamics', (node?: DatasetItemNode) => void openDynamicsCommand(node)),
        vscode.commands.registerCommand(
            'unistorage.renameDatasetItem',
            (node?: DatasetItemNode) => void renameDatasetItemCommand(node),
        ),
        vscode.commands.registerCommand(
            'unistorage.deleteDatasetItem',
            (node?: DatasetItemNode) => void deleteDatasetItemCommand(node),
        ),
        vscode.commands.registerCommand('unistorage.saveDatasetItem', () => {
            if (!requestActiveEditorSave()) {
                void vscode.window.showWarningMessage('UniStorage：当前没有激活的数据集编辑器。')
            }
        }),
        vscode.commands.registerCommand('unistorage.reloadDatasetItem', () => {
            if (!requestActiveEditorReload()) {
                void vscode.window.showWarningMessage('UniStorage：当前没有激活的数据集编辑器。')
            }
        }),
        vscode.commands.registerCommand(
            'unistorage.exportTableToUniOffice',
            (node?: AssignableItemNode) => void exportTableToUniOfficeCommand(node),
        ),
        // Preserved UniMaterials compatibility commands
        vscode.commands.registerCommand(
            'unimaterials.openWorkbench',
            (arg?: WorkbenchFilterPreset | MaterialsNavNode) => void openWorkbenchCommand(arg),
        ),
        vscode.commands.registerCommand('unimaterials.refresh', () => scheduleRefreshAll()),
        vscode.commands.registerCommand('unimaterials.ingestByIdentifier', () => void ingestByIdentifierCommand()),
        vscode.commands.registerCommand('unimaterials.importFile', () => void importFileCommand()),
        vscode.commands.registerCommand('unimaterials.importBibtex', () => void importBibtexCommand()),
        vscode.commands.registerCommand('unimaterials.importFolder', () => void importFolderCommand()),
        vscode.commands.registerCommand('unimaterials.syncZotero', () => void syncZoteroCommand()),
        vscode.commands.registerCommand('unimaterials.exportBibliography', (node?: MaterialsNavNode) =>
            void exportBibliographyCommand(node),
        ),
        vscode.commands.registerCommand('unimaterials.openInUniPapers', (arg?: { id?: string }) =>
            void openInUniPapersCommand(arg),
        ),
        vscode.commands.registerCommand('unimaterials.migrateLegacyDatasets', () => void migrateLegacyDatasetsCommand()),
        vscode.commands.registerCommand('unimaterials.setServerUrl', () => void setServerUrlCommand()),
        vscode.commands.registerCommand('unimaterials.checkServer', () => void refreshServerStatus()),
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (
                e.affectsConfiguration('unistorage.serverUrl') ||
                e.affectsConfiguration('unimaterials.serverUrl') ||
                e.affectsConfiguration('unimap.serverUrl')
            ) {
                resetGatewayClient()
                scheduleRefreshAll()
            }
            if (
                e.affectsConfiguration('unistorage.autoSync') || e.affectsConfiguration('unistorage.autoSyncDelayMs') ||
                e.affectsConfiguration('unidataset.autoSync') || e.affectsConfiguration('unidataset.autoSyncDelayMs')
            ) {
                broadcastAutoSyncConfig()
                broadcastDynamicsAutoSyncConfig()
            }
        }),
        new vscode.Disposable(() => {
            if (refreshTimer) clearTimeout(refreshTimer)
            refreshTimer = null
        }),
    )

    registerDatasetAliases(context)
    void refreshServerStatus(true)
}

export function deactivate(): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = null
    disposeGatewayClient()
}
