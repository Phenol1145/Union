import * as vscode from 'vscode'
import {
    DatasetsView,
    DATASET_CATEGORIES,
    PRIMARY_DB_CATEGORIES,
    LEGACY_BUCKET_CATEGORIES,
    CATEGORY_CONFIG,
    assignVirtualFolderDialog,
    createVirtualFolderDialog,
    deleteDatasetItemDialog,
    listCategoryItems,
    newDatasetItemDialog,
    renameDatasetItemDialog,
    type AssignableItemNode,
    type DatasetCategory,
    type DatasetItemNode,
    type DatasetNode,
} from './datasetsView'
import {
    DatasetEditorProvider,
    DATASET_EDITOR_VIEW_TYPE,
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
} from './datasetEditor'
import {
    broadcastDynamicsAutoSyncConfig,
    notifyDynamicsExternalChange,
    openDynamicsView,
    setDynamicsMutationListener,
} from './dynamicsView'
import {
    CLIENT_ID,
    disposeGatewayClient,
    gatewayClient,
    gatewayErrorMessage,
    onGatewayEvent,
    pingServer,
    resetGatewayClient,
} from './gateway'
import {
    POINTER_DOC_SCHEME,
    decomposePointerCommand,
    disposePointerResources,
    getPointerDocumentProvider,
    queryPointerCommand,
} from './pointerCommands'
import {
    openQueryConsoleView,
    setQueryConsoleTableSavedListener,
} from './queryConsoleView'

/**
 * UniData — UniOffice 结构化数据库伴侣（Database Companion，薄客户端）
 *
 * 宿主零本地文件业务计算：数据集清单、编辑、保存、删除与 SQL/openCypher 查询全部经
 * GatewayRemoteClient（unidataset.serverUrl，支持远端 UniEngine）。
 *
 * - unidataset.datasets 树视图：虚拟文件夹（.sort 索引 + 用户自建分组）+
 *   TableDB（tables）+ GraphDB（graphs）+ 按需折叠的旧桶归档（已迁至 UniMaterials）
 * - unidata.queryConsole：只读 SQL / openCypher 查询控制台 + 一键存为 TableDB / 复制活块引用
 * - unidataset.dataset-editor 自定义编辑器：TableDB 多维表格 + UniOffice 伴侣条（.xlsx 导出 / 活块引用）与 GraphDB 编辑
 * - 跨客户端 WS 实时刷新：监听 dataset 命名空间广播（非本客户端来源）
 */

const TREE_REFRESH_DEBOUNCE_MS = 250

let datasetsViewRef: DatasetsView | null = null
let serverStatusItem: vscode.StatusBarItem | null = null
let treeRefreshTimer: ReturnType<typeof setTimeout> | null = null

/** 数据集树防抖刷新（WS 广播风暴下合并为一次拉取） */
function scheduleTreeRefresh(): void {
    if (treeRefreshTimer) clearTimeout(treeRefreshTimer)
    treeRefreshTimer = setTimeout(() => {
        treeRefreshTimer = null
        datasetsViewRef?.refresh()
    }, TREE_REFRESH_DEBOUNCE_MS)
}

// ---------- 服务端连通性状态栏 ----------

async function refreshServerStatus(silent = false): Promise<void> {
    if (!serverStatusItem) return
    try {
        const summary = await pingServer()
        serverStatusItem.text = `$(database) UniData · ${summary.vaultName}`
        serverStatusItem.tooltip = `UniEngine Server 已连接\n地址：${summary.serverUrl}\nVault：${summary.vaultRoot}\n客户端：${CLIENT_ID}`
        serverStatusItem.backgroundColor = undefined
        serverStatusItem.command = 'unidataset.checkServer'
        datasetsViewRef?.refresh()
    } catch (err) {
        serverStatusItem.text = '$(plug) UniData Server 离线'
        serverStatusItem.tooltip = `无法连接 UniEngine Server（${gatewayClient().currentServerUrl}）\n${gatewayErrorMessage(err)}\n可先执行 uni server start 启动本地实例，或配置远端地址\n点击重连服务端`
        serverStatusItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')
        serverStatusItem.command = 'unidataset.checkServer'
        if (!silent) {
            void vscode.window.showWarningMessage(
                `UniData：无法连接 UniEngine Server（${gatewayClient().currentServerUrl}）。可先执行 uni server start，或配置远端地址。`,
                '配置服务端',
            ).then(picked => {
                if (picked === '配置服务端') void vscode.commands.executeCommand('unidataset.setServerUrl')
            })
        }
    }
}

// ---------- 跨客户端 WS 实时刷新 ----------

function startDatasetBroadcastWatcher(): vscode.Disposable {
    return onGatewayEvent(ev => {
        // 其他客户端切换了服务端 Vault：提示并全量刷新
        if (ev.type === 'vault-switched') {
            if (ev.client === CLIENT_ID) return
            void vscode.window.showInformationMessage(
                `UniEngine Server 已被其他客户端切换到 Vault「${ev.payload.name ?? ev.payload.root ?? ''}」，列表已刷新。`,
            )
            scheduleTreeRefresh()
            return
        }
        if (ev.type !== 'rpc' || !ev.ok) return
        if (ev.client === CLIENT_ID) return // 自写回声：由操作路径自行刷新
        if (ev.ns !== 'dataset') return
        scheduleTreeRefresh()
        // Zotero 同步（如 vscode-unipapers / 其他客户端触发）→ 固定命中 literature/papers，
        // 无 detail 时也按 literature 联动刷新打开中的文献编辑器
        const isZoteroSync = ev.method === 'syncZotero'
        const category = ev.detail?.category ?? (isZoteroSync ? 'literature' : null)
        const id = ev.detail?.id ?? (isZoteroSync ? 'papers' : null)
        notifyExternalChange(
            category as DatasetCategory | null,
            id,
            /delete/i.test(ev.method) ? 'deleted' : 'changed',
        )
        notifyDynamicsExternalChange(
            category as DatasetCategory | null,
            id,
            /delete/i.test(ev.method) ? 'deleted' : 'changed',
        )
    })
}

// ---------- 命令处理器 ----------

async function openDatasetCommand(node?: AssignableItemNode): Promise<void> {
    if (node?.id && node.category) {
        await openDatasetEditor(node.category, node.id, node.name)
        return
    }

    // 命令面板入口：优先展示 TableDB / GraphDB 主数据库，再附带非空旧桶归档项
    const picks: Array<{ label: string; description: string; node: DatasetItemNode }> = []
    for (const cat of PRIMARY_DB_CATEGORIES) {
        for (const item of await listCategoryItems(cat)) {
            picks.push({
                label: `$(table) ${item.name}`,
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
        void vscode.window.showInformationMessage('UniData：当前 Vault 内暂无数据集，可先新建 TableDB 或 GraphDB。')
        return
    }
    const picked = await vscode.window.showQuickPick(picks, { placeHolder: '选择要打开的数据集' })
    if (!picked) return
    await openDatasetEditor(picked.node.category, picked.node.id, picked.node.name)
}

async function createDatasetItemCommand(node?: { category?: DatasetCategory } | DatasetItemNode): Promise<void> {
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

/** unidataset.openDynamics：打开（或复用）GraphDB 的独立动力学模拟视图 */
async function openDynamicsCommand(node?: DatasetItemNode): Promise<void> {
    if (node?.id && node.category) {
        if (node.category !== 'graphs') {
            void vscode.window.showWarningMessage('UniData：动力学模拟仅支持 GraphDB（graphs）。')
            return
        }
        await openDynamicsView(node.id, node.name)
        return
    }

    // 激活的正是 GraphDataset 编辑器 → 直达其动力学视图（免 QuickPick）
    const activeGraph = getActiveGraphSession()
    if (activeGraph) {
        await openDynamicsView(activeGraph.id, activeGraph.name)
        return
    }

    // 命令面板入口：QuickPick over graphs
    const picks: Array<{ label: string; description: string; node: DatasetItemNode }> = []
    for (const item of await listCategoryItems('graphs')) {
        picks.push({
            label: `$(pulse) ${item.name}`,
            description: `${CATEGORY_CONFIG.graphs.label} · ${item.ref}`,
            node: item,
        })
    }
    if (picks.length === 0) {
        void vscode.window.showInformationMessage('UniData：当前 Vault 内暂无 GraphDB，可先在 graphs 分类下新建。')
        return
    }
    const picked = await vscode.window.showQuickPick(picks, { placeHolder: '选择要进行动力学模拟的图谱' })
    if (!picked) return
    await openDynamicsView(picked.node.id, picked.node.name)
}

function saveDatasetItemCommand(): void {
    if (!requestActiveEditorSave()) {
        void vscode.window.showWarningMessage('UniData：当前没有激活的数据集编辑器。')
    }
}

function reloadDatasetItemCommand(): void {
    if (!requestActiveEditorReload()) {
        void vscode.window.showWarningMessage('UniData：当前没有激活的数据集编辑器。')
    }
}

async function setServerUrlCommand(): Promise<void> {
    const current = vscode.workspace.getConfiguration('unidataset').get<string>('serverUrl') ?? 'auto'
    const value = await vscode.window.showInputBox({
        prompt: 'UniEngine Server 地址（POST /rpc + WS /ws）',
        value: current,
        placeHolder: 'auto 或 http://127.0.0.1:47290',
        validateInput: val => {
            const trimmed = val.trim()
            if (!trimmed || trimmed === 'auto') return undefined
            if (!/^https?:\/\/.+/i.test(trimmed)) return '格式：http://host:port 或 auto'
            return undefined
        },
    })
    if (!value || value.trim() === current) return
    await vscode.workspace.getConfiguration('unidataset').update('serverUrl', value.trim(), vscode.ConfigurationTarget.Global)
}

// ---------- 职责收口：UniMaterials 迁移与兼容回退命令 ----------

async function openUniMaterialsWorkbench(): Promise<void> {
    try {
        await vscode.commands.executeCommand('unimaterials.openWorkbench')
    } catch {
        void vscode.window.showInformationMessage('请确认已安装并启用 UniMaterials 扩展。')
    }
}

/**
 * unidataset.migrateToUniMaterials：一键将旧文献/网页/素材桶迁移至 UniMaterials，
 * 汇报 { migrated, skipped }，刷新树并引导打开 UniMaterials 工作台。
 */
async function migrateToUniMaterialsCommand(): Promise<void> {
    try {
        const res = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: 'UniData：正在将旧文献/网页/素材桶迁移至 UniMaterials…',
            },
            () => gatewayClient().materials.migrateLegacyDatasets({
                categories: ['literature', 'web', 'materials'],
            }),
        )
        datasetsViewRef?.refresh()
        const migrated = typeof res?.migrated === 'number' ? res.migrated : 0
        const skipped = typeof res?.skipped === 'number' ? res.skipped : 0
        const action = await vscode.window.showInformationMessage(
            `UniData：旧桶迁移至 UniMaterials 完成（已迁移 ${migrated} 项，跳过 ${skipped} 项）。`,
            '打开 UniMaterials',
        )
        if (action === '打开 UniMaterials') {
            await openUniMaterialsWorkbench()
        }
    } catch (err) {
        void vscode.window.showWarningMessage(
            `UniData：迁移至 UniMaterials 失败——${gatewayErrorMessage(err)}`,
            '重连服务端',
        ).then((picked: string | undefined) => {
            if (picked === '重连服务端') void vscode.commands.executeCommand('unidataset.checkServer')
        })
    }
}

/**
 * unidataset.exportTableToUniOffice：导出 TableDB 为 .xlsx 或复制 UniOffice 活块引用
 */
async function exportTableToUniOfficeCommand(node?: AssignableItemNode): Promise<void> {
    let target: { category: DatasetCategory; id: string; name: string } | null = null
    if (node?.id && node.category) {
        target = { category: node.category, id: node.id, name: node.name }
    } else {
        const active = getActiveDatasetSession()
        if (active && active.category === 'tables') {
            target = active
        }
    }

    if (!target) {
        const tables = await listCategoryItems('tables')
        if (tables.length === 0) {
            void vscode.window.showInformationMessage('UniData：当前 Vault 内暂无 TableDB 数据表，可先新建或通过查询控制台生成。')
            return
        }
        const picked = await vscode.window.showQuickPick(
            tables.map(t => ({
                label: `$(table) ${t.name}`,
                description: t.ref,
                item: t,
            })),
            { placeHolder: '选择要导出或引用至 UniOffice 的 TableDB 数据表' },
        )
        if (!picked) return
        target = { category: picked.item.category, id: picked.item.id, name: picked.item.name }
    }

    if (target.category !== 'tables') {
        void vscode.window.showWarningMessage('UniData：UniOffice 表格导出与活块引用仅支持 TableDB (tables)。')
        return
    }

    const mode = await vscode.window.showQuickPick(
        [
            {
                id: 'xlsx' as const,
                label: '$(file-symlink-file) 导出为 UniOffice 表格 (.xlsx)',
                description: '生成标准 OOXML 工作簿并支持在 UniOffice 中打开',
            },
            {
                id: 'live-directive' as const,
                label: '$(link) 复制 UniOffice 活块引用 (:::live-table)',
                description: `unidataset://tables/${target.id}`,
            },
            {
                id: 'uri' as const,
                label: '$(copy) 仅复制协议 URI',
                description: `unidataset://tables/${target.id}`,
            },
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
        void vscode.window.showInformationMessage(`UniData：已复制协议 URI：${uri}`)
    }
}

/**
 * 遗留兼容入口（已从主工具栏移除）：文献/Zotero 管理已收口至 UniMaterials，保留命令以防旧脚本调用
 */
async function syncZoteroCommand(): Promise<void> {
    const action = await vscode.window.showInformationMessage(
        'UniData 已专注作为 UniOffice 结构化数据库伴侣；Zotero 文献同步与学术原料管理已迁移至 UniMaterials。',
        '打开 UniMaterials',
        '一键迁移旧桶至 UniMaterials',
    )
    if (action === '打开 UniMaterials') {
        await openUniMaterialsWorkbench()
    } else if (action === '一键迁移旧桶至 UniMaterials') {
        await migrateToUniMaterialsCommand()
    }
}

/**
 * 遗留兼容入口（已从主工具栏移除）：文件夹素材摄取已收口至 UniMaterials，保留命令以防旧脚本调用
 */
async function importFolderAsVaultCommand(): Promise<void> {
    const action = await vscode.window.showInformationMessage(
        'UniData 已专注作为 UniOffice 结构化数据库伴侣；文件夹素材摄取已迁移至 UniMaterials。',
        '打开 UniMaterials',
        '一键迁移旧桶至 UniMaterials',
    )
    if (action === '打开 UniMaterials') {
        await openUniMaterialsWorkbench()
    } else if (action === '一键迁移旧桶至 UniMaterials') {
        await migrateToUniMaterialsCommand()
    }
}

/** unidataset.createVirtualFolder：输入名称 → 远端新建虚拟文件夹 */
async function createVirtualFolderCommand(): Promise<void> {
    const created = await createVirtualFolderDialog()
    if (!created) return
    datasetsViewRef?.refresh()
    void vscode.window.showInformationMessage(`UniData：已新建虚拟文件夹「${created.name}」。`)
}

/** unidataset.rebuildVaultIndex：重建当前 Vault 的 .sort 索引（同名 TableDB + GraphDB） */
async function rebuildVaultIndexCommand(): Promise<void> {
    try {
        const res = await gatewayClient().dataset.rebuildVaultIndex({})
        datasetsViewRef?.refresh()
        void vscode.window.showInformationMessage(
            `UniData：已重建 Vault「${res.vaultName}」的 .sort 索引（${res.indexedItems} 项）。`,
        )
    } catch (err) {
        void vscode.window.showWarningMessage(`UniData：重建 .sort 索引失败——${gatewayErrorMessage(err)}`)
    }
}

/** unidataset.assignVirtualFolder：把选中数据项放入虚拟文件夹（QuickPick，支持就地新建） */
async function assignVirtualFolderCommand(node?: AssignableItemNode): Promise<void> {
    const ok = await assignVirtualFolderDialog(node)
    if (ok) datasetsViewRef?.refresh()
}

// ---------- 激活入口 ----------

export function activate(context: vscode.ExtensionContext): void {
    datasetsViewRef = new DatasetsView()

    const treeView = vscode.window.createTreeView('unidataset.datasets', {
        treeDataProvider: datasetsViewRef,
        showCollapseAll: true,
    })

    serverStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90)
    serverStatusItem.name = 'UniData Server'
    serverStatusItem.text = '$(database) UniData'
    serverStatusItem.show()

    const broadcastWatcher = startDatasetBroadcastWatcher()

    // 编辑器内落库变更 → 防抖刷新侧边栏树
    setDatasetMutationListener(() => scheduleTreeRefresh())
    // 动力学参数落库 → 防抖刷新侧边栏树
    setDynamicsMutationListener(() => scheduleTreeRefresh())
    // 查询控制台保存结果表 → 防抖刷新侧边栏树
    setQueryConsoleTableSavedListener(() => scheduleTreeRefresh())

    context.subscriptions.push(
        treeView,
        serverStatusItem,
        broadcastWatcher,
        // 命令体系
        vscode.commands.registerCommand('unidataset.refresh', () => datasetsViewRef?.refresh()),
        vscode.commands.registerCommand('unidataset.openDataset', (node?: AssignableItemNode) => void openDatasetCommand(node)),
        vscode.commands.registerCommand('unidataset.createDatasetItem', (node?: { category?: DatasetCategory } | DatasetItemNode) => void createDatasetItemCommand(node)),
        vscode.commands.registerCommand('unidataset.renameDatasetItem', (node?: DatasetItemNode) => void renameDatasetItemCommand(node)),
        vscode.commands.registerCommand('unidataset.deleteDatasetItem', (node?: DatasetItemNode) => void deleteDatasetItemCommand(node)),
        vscode.commands.registerCommand('unidataset.openDynamics', (node?: DatasetItemNode) => void openDynamicsCommand(node)),
        vscode.commands.registerCommand('unidataset.saveDatasetItem', () => saveDatasetItemCommand()),
        vscode.commands.registerCommand('unidataset.reloadDatasetItem', () => reloadDatasetItemCommand()),
        vscode.commands.registerCommand('unidataset.checkServer', () => void refreshServerStatus()),
        vscode.commands.registerCommand('unidataset.setServerUrl', () => void setServerUrlCommand()),
        vscode.commands.registerCommand('unidataset.openQueryConsole', () => void openQueryConsoleView()),
        vscode.commands.registerCommand('unidataset.migrateToUniMaterials', () => void migrateToUniMaterialsCommand()),
        vscode.commands.registerCommand('unidataset.exportTableToUniOffice', (node?: AssignableItemNode) => void exportTableToUniOfficeCommand(node)),
        vscode.commands.registerCommand('unidataset.syncZotero', () => void syncZoteroCommand()),
        vscode.commands.registerCommand('unidataset.importFolderAsVault', () => void importFolderAsVaultCommand()),
        vscode.commands.registerCommand('unidataset.createVirtualFolder', () => void createVirtualFolderCommand()),
        vscode.commands.registerCommand('unidataset.rebuildVaultIndex', () => void rebuildVaultIndexCommand()),
        vscode.commands.registerCommand('unidataset.assignVirtualFolder', (node?: AssignableItemNode) => void assignVirtualFolderCommand(node)),
        vscode.commands.registerCommand('unidataset.queryPointer', () => void queryPointerCommand()),
        vscode.commands.registerCommand('unidataset.decomposePointer', (node?: DatasetNode | string) => void decomposePointerCommand(node)),
        // 自定义编辑器：unidataset:/<category>/<name>.unidataset?id=<id> 虚拟文档
        vscode.window.registerCustomEditorProvider(
            DATASET_EDITOR_VIEW_TYPE,
            new DatasetEditorProvider(),
            { webviewOptions: { retainContextWhenHidden: true }, supportsMultipleEditorsPerDocument: false },
        ),
        // 虚拟文档内容提供器（unidataset:/ 数据集 JSON + unidata-pointer:/ Pointer 只读 Markdown 报告）
        vscode.workspace.registerTextDocumentContentProvider('unidataset', {
            provideTextDocumentContent: uri => provideDatasetDocument(uri),
        }),
        vscode.workspace.registerTextDocumentContentProvider(POINTER_DOC_SCHEME, getPointerDocumentProvider()),
        // 标签页 / 激活编辑器切换 → 同步 unidataset.activeKind 上下文键（命令面板门控）
        vscode.window.tabGroups.onDidChangeTabs(() => syncActiveEditorKind()),
        vscode.window.onDidChangeActiveTextEditor(() => syncActiveEditorKind()),
        // 服务端地址切换 → 重建客户端、恢复事件订阅并全量刷新；
        // 自动同步配置切换 → 热广播到所有活跃编辑器/动力学视图会话
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('unidataset.serverUrl')) {
                resetGatewayClient()
                void refreshServerStatus(true)
            }
            if (e.affectsConfiguration('unidataset.autoSync') || e.affectsConfiguration('unidataset.autoSyncDelayMs')) {
                broadcastAutoSyncConfig()
                broadcastDynamicsAutoSyncConfig()
            }
        }),
        // 插件重载/注销前兜底释放
        new vscode.Disposable(() => {
            if (treeRefreshTimer) clearTimeout(treeRefreshTimer)
            treeRefreshTimer = null
            disposePointerResources()
        }),
    )

    void refreshServerStatus(true)
}

export function deactivate(): void {
    if (treeRefreshTimer) clearTimeout(treeRefreshTimer)
    treeRefreshTimer = null
    disposePointerResources()
    disposeGatewayClient()
}
