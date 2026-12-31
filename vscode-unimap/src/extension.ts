import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as vscode from 'vscode'
import { GatewayClientError } from '@uni/gateway-client'
import {
    makeWrapper,
    parseUmFile,
    serializeFlowchartBody,
    serializePureMermaidMindmap,
    serializeUmFile,
    type UmFile,
} from '@uni/unimap-engine/codec'
import {
    isFlowDocument,
    isMermaidDiagramDocument,
    type MindMapDocument,
    type MindMapNode,
} from '@uni/unimap-engine/model'
import { CanvasRecovery } from './canvasRecovery'
import { LocalDraft } from './localDraft'
import { buildSidebarHtml, buildWebviewHtml } from './html'
import {
    hasPendingNodeTypeEdits,
    openNodeTypesEditorPanel,
    openSharedTypePanel,
    closeSharedTypePanel,
    saveActiveSharedType,
    refreshSharedTypePanel,
    refreshNodeTypesEditorIfOpen,
    type NodeTypesEditorLoadedState,
} from './nodeTypesEditor'
import {
    MapsView,
    createMapDialog,
    createDiagramDialog,
    deleteMap as deleteMapFile,
    renameMapDialog,
    duplicateMapDialog,
    serverUrlDialog,
    switchVaultDialog,
    mountWorkingDirDialog,
    createFolderDialog,
    renameFolderDialog,
    deleteFolderDialog,
    findMapDialog,
    convertFolderToMapDialog,
    resolveTargetDir,
    vaultUri,
    vaultPathOf,
    type MapEntry,
} from './mapsView'
import {
    gatewayClient,
    onGatewayEvent,
    pingServer,
    resetGatewayClient,
    serverUrlFromConfig,
    CLIENT_ID,
} from './gateway'
import {
    ancestorsPointer,
    bakeProduct,
    convertFolderToMap,
    decomposePointer,
    deleteDataset,
    deleteMap as deleteMapRemote,
    DEFAULT_UMT_RELATIVE_PATH,
    gatewayErrorMessage,
    getProductInfo,
    listDatasets,
    listMaps,
    listPointerProjections,
    loadNodeTypeCatalog,
    normalizeDatasetCategory,
    pingVault,
    projectPointer,
    readDataset,
    readMap,
    readVaultSummary,
    saveDataset,
    splitMapNodeToFolder,
    syncVaultPointers,
    uniditCheckStale,
    uniditClearShelf,
    uniditDetach,
    uniditExtractTypeFromUmt,
    uniditGetUmt,
    uniditSaveUmt,
    uniditListBindings,
    uniditListClusters,
    uniditListShelf,
    uniditListStandardTypes,
    uniditListTypes,
    uniditPinShelf,
    uniditProjectTypeToUmt,
    uniditPropagateUnimap,
    uniditRemoveShelf,
    uniditStageShelf,
    uniditSync,
    uniditUpdatePolicy,
    whereUsedPointer,
    writeMap,
    writeMapCopy,
    type PolymorphicProjection,
    type ProductBakeInput,
    type UnionTypeSchema,
    type UniditBindingPolicy,
    type UniditCheckStaleInput,
    type UniditClearShelfInput,
    type UniditDetachInput,
    type UniditListBindingsFilter,
    type UniditListShelfInput,
    type UniditPropagateUnimapInput,
    type UniditStageShelfInput,
    type UniditSyncInput,
} from './volFs'
import {
    formatPointerInspectMarkdown,
    formatSyncPointersReport,
    formatSyncPointersSummary,
    normalizePointerInput,
    toVaultAlias,
} from './pointerInspect'
import {
    RemoteVaultWatcher,
    type WatchView,
} from './remoteWatcher'
import { MermaidEditorProvider, registerMermaidEditorProvider } from './mermaidEditor'
import { mermaidMindmapCapability } from './mermaidKind'
import {
    globalUnikeysPath,
    parseMaybeJson,
    readUnikeysFile,
    writeUnikeysFile,
} from './unikeysConfig'
import {
    detectWorkspaceProjectDir,
    hasLocalUnionClosure,
    initLocalClosureFallback,
    normalizeClosureResolveResult,
    pinLocalClosureFallback,
    resolveLocalClosureFallback,
    uniqueProjectCopyPath,
    unpinLocalClosureFallback,
    type ActiveProjectClosure,
    type ClosureFileEntry,
} from './projectClosure'

/**
 * Unimap VSCode 扩展（薄客户端版）
 *
 * 宿主不再进行任何本地文件业务计算：导图的读取、保存、重命名、拆分树
 * 全部经 GatewayRemoteClient（unimap.serverUrl，支持远端 UniDataEngine）。
 *
 * webview 装载与主仓库相同的 Vue SPA（media/webview/，由根目录 pnpm build:vscode 产出）：
 * - unimap.open 命令 → 面板（panel 模式）
 * - unimap.editor 自定义文本编辑器 → unimap-vault:/<vault相对路径> 虚拟文档（editor 模式）
 * 远端外部变更经 WS 事件通道驱动热重载与冲突防护。
 */

interface RpcRequest {
    __onelookRpc?: boolean
    id?: number
    op?:
        | 'config'
        | 'init'
        | 'list'
        | 'read'
        | 'write'
        | 'delete'
        | 'writeCopy'
        | 'openDataset'
        | 'datasetList'
        | 'algorithm.query'
        | 'datasetRead'
        | 'datasetSave'
        | 'datasetDelete'
        | 'openSourceFile'
        | 'codeSliceRead'
        | 'unikeysRead'
        | 'unikeysWrite'
        | 'splitNodeToFolder'
        | 'pointer.project'
        | 'pointer.listProjections'
        | 'product.info'
        | 'product.bake'
        | 'unidit.listBindings'
        | 'unidit.listClusters'
        | 'unidit.propagateUnimap'
        | 'unidit.updatePolicy'
        | 'unidit.checkStale'
        | 'unidit.sync'
        | 'unidit.detach'
        | 'unidit.listShelf'
        | 'unidit.stageShelf'
        | 'unidit.pinShelf'
        | 'unidit.removeShelf'
        | 'unidit.clearShelf'
        | 'unidit.types.list'
    args?: Record<string, unknown>
}

/** vault 相对路径显示名（纯 posix） */
function baseName(p: string): string {
    const idx = p.lastIndexOf('/')
    return idx >= 0 ? p.slice(idx + 1) : p
}

function parentDir(p: string): string {
    const idx = p.lastIndexOf('/')
    return idx >= 0 ? p.slice(0, idx) : ''
}

/** 每个 webview 的宿主上下文：editor 模式登记被打开文件的 vault 相对路径 */
interface WebviewCtx {
    allowedPaths: Set<string>
    initPayload:
        | { mode: 'panel'; inVault?: boolean }
        | { mode: 'editor'; file: string; inVault?: boolean; document: unknown; unsaved?: boolean }
    /**
     * editor 模式打开的 vault 外本地文件（file: scheme 直开）绝对路径：
     * read / write / delete / writeCopy RPC 对该文件改走本地 fs 直读直写。
     */
    externalFile?: string
    vaultScope?: string
    recovery?: CanvasRecovery
    recoveryWarned?: boolean
}

/** 统一 webview 注册表：主题/设置广播、每标签独立 URI 绑定与双向变更通知 */
interface WebviewEntry {
    panel: vscode.WebviewPanel
    instanceId: number
    textInputActive: boolean
    ctx: WebviewCtx
    mode: 'panel' | 'editor'
    /** editor 模式忠实绑定的 VSCode 文档 URI（绝不跨文件偷换） */
    uri?: vscode.Uri
    lastState?: Record<string, unknown>
    watchView?: WatchView
    pendingFlush?: Map<string, (ok: boolean) => void>
}

const webviewRegistry = new Set<WebviewEntry>()

/** 当前真正获焦的导图 Webview（驱动 unimap.editorActive；失焦立即清零） */
let focusedMapEntry: WebviewEntry | null = null
let nextInstanceId = 0

/** 宿主内同客户端双向变更通知回调引用 */
let vaultFsNotifier: ((relPath: string) => void) | null = null
let mermaidEditorProviderRef: MermaidEditorProvider | null = null
const recentTextSaveNotified = new Map<string, number>()

/**
 * 当前编辑区宿主模式（侧边栏工具栏联动展示）：
 * - map：导图 webview 处于活跃状态
 * - text：源码编辑器，mermaid：Mermaid 双栏预览
 * - none：两者皆非（无导图上下文）
 */
type HostMode = 'map' | 'text' | 'mermaid' | 'none'
let hostMode: HostMode = 'none'
/** text 模式下活跃文本文件标识（vault 相对路径或本机绝对路径） */
let hostTextFile: string | null = null

/** 侧栏可获得键盘焦点，但操作目标必须仍在当前编辑组的活动标签中。 */
function activeMapTabEntry(): WebviewEntry | null {
    const group = vscode.window.tabGroups?.activeTabGroup
    const tab = group?.activeTab
    const input = tab?.input as { viewType?: string; uri?: vscode.Uri } | undefined
    if (input?.viewType === 'unimap.editor' && input.uri) {
        const entry = findEditorEntryByUri(input.uri)
        // 关闭分栏到下一次标签事件之间，另一栏可能仍展示同一个 URI。
        if (group?.viewColumn && entry?.panel.viewColumn && entry.panel.viewColumn !== group.viewColumn) return null
        return entry
    }
    if (input?.viewType === 'unimap') {
        return Array.from(webviewRegistry).find(e => e.mode === 'panel') ?? null
    }
    return null
}

function sidebarDisplayEntry(): WebviewEntry | null {
    if (hostMode !== 'map' || vscode.window.activeTextEditor) return null
    if (vscode.window.tabGroups?.activeTabGroup?.activeTab) return activeMapTabEntry()
    return focusedMapEntry
}

function setHostMode(mode: HostMode, textFile: string | null = null): void {
    if (hostMode === mode && hostTextFile === textFile) return
    hostMode = mode
    hostTextFile = textFile
    pushStateToSidebars()
}

/** 依据 VSCode 当前活跃编辑器/标签重算宿主模式 */
function syncHostModeFromWorkspace(): void {
    const textEditor = vscode.window.activeTextEditor
    if (textEditor) {
        const uri = textEditor.document.uri
        const langId = textEditor.document.languageId
        if (langId === 'unimap' || langId === 'mermaid' || /\.(um|olook|mmd|mermaid)$/i.test(uri.path)) {
            setHostMode('text', uri.scheme === 'unimap-vault' ? vaultPathOf(uri) : uri.fsPath)
            return
        }
        setHostMode('none')
        return
    }
    const activeTab = vscode.window.tabGroups?.activeTabGroup?.activeTab
    const tabInput = activeTab?.input as { viewType?: string; uri?: { scheme?: string; path?: string; fsPath?: string } } | undefined
    if (tabInput && typeof tabInput === 'object') {
        if (tabInput.viewType === 'unimap.editor' || tabInput.viewType === 'unimap') {
            setHostMode('map')
            return
        }
        const tabUri = tabInput.uri
        if (
            tabInput.viewType === 'unimap.mermaidEditor'
            || (tabUri && /\.(um|olook|mmd|mermaid)$/i.test(tabUri.path ?? tabUri.fsPath ?? ''))
        ) {
            setHostMode(tabInput.viewType === 'unimap.mermaidEditor' ? 'mermaid' : 'text',
                tabUri?.scheme === 'unimap-vault' ? vaultPathOf(tabUri as vscode.Uri) : (tabUri?.fsPath ?? tabUri?.path ?? null))
            return
        }
        setHostMode('none')
        return
    }
    if (focusedMapEntry) {
        setHostMode('map')
        return
    }
    setHostMode('none')
}

/** 按文档 URI 精准匹配已挂载的 unimap.editor 面板 */
function findEditorEntryByUri(uri: vscode.Uri): WebviewEntry | null {
    const uriStr = uri.toString()
    const matches = Array.from(webviewRegistry).filter(entry => entry.mode === 'editor' && entry.uri?.toString() === uriStr)
    if (matches.length) {
        const column = vscode.window.tabGroups?.activeTabGroup?.viewColumn
        return matches.find(entry => column && entry.panel.viewColumn === column)
            ?? matches.find(entry => entry.panel.active)
            ?? matches[0]
    }
    if (uri.scheme === 'unimap-vault') {
        const relPath = vaultPathOf(uri)
        for (const entry of webviewRegistry) {
            if (entry.mode === 'editor' && entry.ctx.initPayload.mode === 'editor' && !entry.ctx.externalFile && entry.ctx.initPayload.file === relPath) {
                return entry
            }
        }
    }
    if (uri.scheme === 'file' && uri.fsPath) {
        const resolved = path.resolve(uri.fsPath)
        for (const entry of webviewRegistry) {
            if (entry.mode === 'editor' && entry.ctx.externalFile && path.resolve(entry.ctx.externalFile) === resolved) {
                return entry
            }
        }
    }
    return null
}

/** 按 vault 相对路径或外部本机路径查找全部已打开的 unimap.editor 面板 */
function findEditorEntriesForFile(targetFile: string, isExternal = false): WebviewEntry[] {
    const hits: WebviewEntry[] = []
    const normExternal = isExternal ? path.resolve(targetFile) : ''
    for (const entry of webviewRegistry) {
        if (entry.mode !== 'editor' || entry.ctx.initPayload.mode !== 'editor') continue
        if (isExternal) {
            if (entry.ctx.externalFile && path.resolve(entry.ctx.externalFile) === normExternal) {
                hits.push(entry)
            }
        } else if (!entry.ctx.externalFile && entry.ctx.initPayload.file === targetFile) {
            hits.push(entry)
        }
    }
    return hits
}

let nextFlushId = 0

function cancelPendingFlush(entry: WebviewEntry): void {
    for (const finish of entry.pendingFlush?.values() ?? []) finish(false)
}

// A clean state snapshot or a background write may predate a pending keystroke.
// Only the requested panel can acknowledge its own committed editing session.
function flushEntrySave(entry: WebviewEntry): Promise<boolean> {
    const requestId = String(++nextFlushId)
    const pending = entry.pendingFlush ??= new Map()
    return new Promise<boolean>(resolve => {
        const finish = (ok: boolean) => {
            if (!pending.delete(requestId)) return
            clearTimeout(timer)
            resolve(ok)
        }
        const timer = setTimeout(() => finish(false), 15000)
        pending.set(requestId, finish)
        try {
            void entry.panel.webview.postMessage({
                __onelookCommand: true, action: 'flush-save', payload: { requestId },
            }).then(delivered => { if (!delivered) finish(false) }, () => finish(false))
        } catch {
            finish(false)
        }
    })
}

async function confirmCanvasSaves(entries: WebviewEntry[]): Promise<boolean> {
    const results = await Promise.all(entries.map(entry => flushEntrySave(entry)))
    const failed = entries.find((entry, i) =>
        !results[i] || !webviewRegistry.has(entry) || entry.textInputActive || entry.lastState?.dirty === true)
    if (!failed) return true
    const name = failed.ctx.initPayload.mode === 'editor' ? baseName(failed.ctx.initPayload.file) : 'UniMap 面板'
    void vscode.window.showErrorMessage(`UniMap 未能确认「${name}」的最新更改已保存。操作已停止，请检查画布并重试。`)
    return false
}

/**
 * 宿主内同 CLIENT_ID 双向变更同步：
 * - source === 'canvas'：画布经 writeMap 落盘后，刷新 unimap-vault: FileSystemProvider 与已打开的 mermaidEditor / TextDocument，
 *   并通知同一文件的其他画布窗口重载。
 * - source === 'text'：vaultFs.writeFile 或 onDidSaveTextDocument 落盘后，主动通知已打开且绑定该文件的 unimap.editor
 *   重载最新真源，防止隐藏画布持旧树反向覆盖文本。
 */
function notifyHostDocumentSaved(
    targetFile: string,
    source: 'canvas' | 'text',
    options?: { isExternal?: boolean; sourceEntry?: WebviewEntry },
): void {
    if (!targetFile) return
    const isExternal = options?.isExternal === true

    if (source === 'canvas') {
        if (!isExternal) {
            mermaidEditorProviderRef?.notifyExternalHostSave(vaultUri(targetFile))
            vaultFsNotifier?.(targetFile)
        }
        for (const entry of findEditorEntriesForFile(targetFile, isExternal)) {
            if (entry === options?.sourceEntry) continue
            const boundFile = entry.ctx.initPayload.mode === 'editor' ? entry.ctx.initPayload.file : targetFile
            void entry.panel.webview.postMessage({
                __onelookCommand: true,
                action: 'external-reload',
                payload: { file: boundFile, kind: 'changed' },
            })
        }
        return
    }

    // source === 'text'：短窗去重（防止 vaultFs.writeFile + onDidSaveTextDocument 同一次保存双发）
    const dedupeKey = `${isExternal ? 'ext:' : 'vault:'}${targetFile}`
    const now = Date.now()
    const prev = recentTextSaveNotified.get(dedupeKey)
    if (prev !== undefined && now - prev < 80) return
    recentTextSaveNotified.set(dedupeKey, now)

    for (const entry of findEditorEntriesForFile(targetFile, isExternal)) {
        const boundFile = entry.ctx.initPayload.mode === 'editor' ? entry.ctx.initPayload.file : targetFile
        void entry.panel.webview.postMessage({
            __onelookCommand: true,
            action: 'external-reload',
            payload: { file: boundFile, kind: 'changed' },
        })
    }
}

/** 侧边栏 webview views（工具栏 / 缓存栏）及其视图类型映射 */
const sidebarViews = new Map<vscode.WebviewView, 'toolbar' | 'shelf'>()

/** VSCode 颜色主题 → webview 主题推导 */
function colorKind(): 'light' | 'dark' {
    const kind = vscode.window.activeColorTheme.kind
    return kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight
        ? 'light'
        : 'dark'
}

/** unimap.* 设置快照（推送给 webview 作为新文档默认值与主题策略） */
function unimapSettings() {
    const cfg = vscode.workspace.getConfiguration('unimap')
    const rawThreshold = cfg.get<number>('typed.confirmNodeThreshold')
    const typedConfirmNodeThreshold =
        typeof rawThreshold === 'number' && Number.isFinite(rawThreshold) && rawThreshold >= 1
            ? Math.floor(rawThreshold)
            : 20
    return {
        theme: cfg.get<string>('theme') ?? 'auto',
        defaultLayout: cfg.get<string>('defaultLayout') ?? 'mind',
        connectionStyle: cfg.get<string>('connectionStyle') ?? 'curve',
        rainbowBranch: cfg.get<boolean>('rainbowBranch') ?? false,
        typedConfirmNodeThreshold,
        serverUrl: serverUrlFromConfig(),
    }
}

function hostEnv() {
    return { colorKind: colorKind(), settings: unimapSettings() }
}

/** 主题/设置变化 → 广播到所有活跃 webview */
function broadcastHostEnv(): void {
    const env = hostEnv()
    for (const entry of webviewRegistry) {
        void entry.panel.webview.postMessage({ __onelookHost: true, ...env })
    }
}

/** 重新加载节点类型配置（.umt）并向所有活跃 webview 广播最新 typeCatalog */
let catalogRequest = 0
async function broadcastTypeCatalog(): Promise<UnionTypeSchema[]> {
    const request = ++catalogRequest
    const { types } = await loadNodeTypeCatalog()
    if (request !== catalogRequest) return types
    for (const entry of webviewRegistry) {
        void entry.panel.webview.postMessage({ __onelookHost: true, typeCatalog: types })
    }
    return types
}

/** 解析工作区相对/绝对路径为物理文件 Uri */
async function resolveWorkspaceFileUri(filePath: string): Promise<vscode.Uri> {
    const raw = String(filePath ?? '').trim() || DEFAULT_UMT_RELATIVE_PATH
    if (path.isAbsolute(raw)) {
        return vscode.Uri.file(raw)
    }
    try {
        const summary = await readVaultSummary()
        if (summary.vaultRoot) {
            return vscode.Uri.file(path.resolve(summary.vaultRoot, raw))
        }
    } catch {
        // 离线或 vaultInfo 不可用时回退至当前 VS Code 工作区根目录
    }
    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    if (wsRoot) {
        return vscode.Uri.file(path.resolve(wsRoot, raw))
    }
    return vscode.Uri.file(path.resolve(raw))
}

// Never put drafts in a Vault, workspace, Settings Sync or remote Extension Host.
let draftRoot: string | undefined

async function currentVaultScope(): Promise<string> {
    const { serverUrl, vaultRoot } = await readVaultSummary()
    if (!vaultRoot) throw new Error('未知的 Vault 路径')
    const url = new URL(serverUrl)
    // A local daemon can use a different port after a restart.
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    return JSON.stringify([local ? 'local' : url.origin + url.pathname, vaultRoot])
}

async function checkVaultScope(expected?: string): Promise<void> {
    if (expected !== undefined && expected !== await currentVaultScope()) {
        throw new Error('Vault 已切换，请切回原库并重新打开文件。')
    }
}

function draftFactory(kind: 'file' | 'vault' | 'types', scope?: string) {
    const dir = draftRoot
    if (dir) return (file: string) => new LocalDraft(dir, JSON.stringify([kind, scope, file]))
}

function recoveryWarning(ctx: WebviewCtx): void {
    if (ctx.recoveryWarned) return
    ctx.recoveryWarned = true
    void vscode.window.showWarningMessage('无法读写本机恢复草稿。请手动保存并核对原文件后再关闭。')
}

/** 编辑时必须读到真实配置，避免用离线展示目录覆盖已保存的模板。 */
async function loadNodeTypesEditorState(): Promise<NodeTypesEditorLoadedState> {
    const res = await uniditGetUmt()
    if (!res?.config || !Array.isArray(res.config.types)) throw new Error('未能读取节点类型配置 (.umt)')
    return { config: res.config, filePath: res.filePath?.trim() || DEFAULT_UMT_RELATIVE_PATH }
}

/** 打开 UniMap 节点类型可视化编辑器（单实例，实时同步画布） */
let editorStorage: vscode.Uri | undefined
async function openNodeTypesEditorCommand(arg?: unknown): Promise<void> {
    try {
        const input = typeof arg === 'string' ? { typeId: arg } : (arg ?? {}) as Record<string, unknown>
        const client = gatewayClient()
        if (editorStorage) {
            try {
                await openSharedTypePanel({
                    storage: editorStorage,
                    endpoint: () => client.currentServerUrl,
                    call: (method, params) => client.call('unidit.editor', method, params),
                    openSource: async () => {
                        const file = await resolveWorkspaceFileUri(DEFAULT_UMT_RELATIVE_PATH)
                        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file))
                    },
                    changed: async () => {
                        await broadcastTypeCatalog()
                        if (vscode.extensions.getExtension('union.unidit')?.isActive) {
                            await vscode.commands.executeCommand('unidit.types.refresh')
                        }
                    },
                }, {
                    typeId: typeof input.typeId === 'string' ? input.typeId : undefined,
                    endpoint: typeof input.endpoint === 'string' ? input.endpoint : undefined,
                    workspace: typeof input.workspace === 'string' ? input.workspace : undefined,
                    role: typeof input.role === 'string' ? input.role : undefined,
                    create: input.create === true, addSlot: input.addSlot === true,
                })
                return
            } catch (err) {
                // Never silently fall back to unversioned writes after a failed shared request.
                if (input.workspace || (err as { code?: string }).code !== 'METHOD_NOT_FOUND') throw err
            }
        }
        let scope: string | undefined
        await openNodeTypesEditorPanel({
            loadConfig: async () => {
                if (scope === undefined && draftRoot) scope = await currentVaultScope()
                else await checkVaultScope(scope)
                return loadNodeTypesEditorState()
            },
            draftFor: async filePath => draftFactory('types', scope)?.(filePath),
            saveConfig: async (config) => {
                await checkVaultScope(scope)
                const saved = await uniditSaveUmt(config)
                if (!Array.isArray(saved?.config?.types)) throw new Error('未收到节点类型配置的保存回执')
                await broadcastTypeCatalog()
                return {
                    config: saved.config,
                    filePath: typeof saved?.filePath === 'string' && saved.filePath.trim()
                        ? saved.filePath.trim()
                        : DEFAULT_UMT_RELATIVE_PATH,
                }
            },
            importFromUnidit: async () => {
                await vscode.commands.executeCommand('unimap.projectFromUnidit')
            },
            extractToUnidit: async (typeId: string) => {
                await uniditExtractTypeFromUmt(typeId, DEFAULT_UMT_RELATIVE_PATH)
            },
            openSource: async () => {
                await openNodeTypesConfigCommand()
            },
            formatError: gatewayErrorMessage,
        })
    } catch (err) {
        void vscode.window.showErrorMessage(`UniMap: 打开节点类型编辑器失败：${gatewayErrorMessage(err)}`)
    }
}

/** 共享目录仅打开已有源码，只有旧网关沿用原入口 */
async function openNodeTypesConfigCommand(): Promise<void> {
    try {
        let targetPath = DEFAULT_UMT_RELATIVE_PATH
        try {
            const result = await gatewayClient().call<{ workspace: string }>('unidit.editor', 'get', {})
            if (!result?.workspace) targetPath = (await uniditGetUmt()).filePath || targetPath
        } catch (error) {
            if ((error as { code?: string }).code !== 'METHOD_NOT_FOUND') throw error
            targetPath = (await uniditGetUmt()).filePath || targetPath
        }
        const uri = await resolveWorkspaceFileUri(targetPath)
        const doc = await vscode.workspace.openTextDocument(uri)
        await vscode.window.showTextDocument(doc, { preview: false })
    } catch (err) {
        void vscode.window.showErrorMessage(`UniMap: 打开节点类型配置 (.umt) 失败：${gatewayErrorMessage(err)}`)
    }
}

/** 从 UniDit 标准型目录选择类型并投影写入 UniMap/node-types.umt，随后热广播画布 */
async function projectFromUniditCommand(): Promise<void> {
    try {
        const { types } = await uniditListStandardTypes()
        if (!types.length) {
            void vscode.window.showInformationMessage('UniMap: 当前没有可投影的 UniDit 标准型。')
            return
        }
        const picked = await vscode.window.showQuickPick(
            types.map(t => ({
                label: t.name,
                description: t.id,
                detail: t.description || `槽位: ${t.slots.map(s => s.label || s.role).join(' / ') || '无'}`,
                typeId: t.id,
            })),
            {
                placeHolder: '选择要投影到 UniMap/node-types.umt 的 UniDit 标准型',
                matchOnDescription: true,
                matchOnDetail: true,
            },
        )
        if (!picked) return
        await uniditProjectTypeToUmt(picked.typeId)
        await broadcastTypeCatalog()
        void vscode.window.showInformationMessage(
            `UniMap: 已将 UniDit 标准型「${picked.label}」(${picked.typeId}) 投影到 ${DEFAULT_UMT_RELATIVE_PATH} 并热更新画布。`,
        )
    } catch (err) {
        void vscode.window.showErrorMessage(`UniMap: 从 UniDit 标准型投影到 .umt 失败：${gatewayErrorMessage(err)}`)
    }
}

/** 从 UniMap/node-types.umt 选择节点类型并提取保存为 UniDit 标准型 (.ud) */
async function extractToUniditCommand(): Promise<void> {
    try {
        let types: UnionTypeSchema[] = []
        let umtFilePath = DEFAULT_UMT_RELATIVE_PATH
        try {
            const umt = await uniditGetUmt()
            if (Array.isArray(umt?.config?.types) && umt.config.types.length > 0) {
                types = umt.config.types
            }
            if (typeof umt?.filePath === 'string' && umt.filePath.trim()) {
                umtFilePath = umt.filePath.trim()
            }
        } catch {
            const catalog = await loadNodeTypeCatalog()
            types = catalog.types
        }
        if (!types.length) {
            void vscode.window.showInformationMessage('UniMap: 当前 .umt 配置文件中没有可提取的节点类型。')
            return
        }
        const picked = await vscode.window.showQuickPick(
            types.map(t => ({
                label: t.name,
                description: t.id,
                detail: t.description || `槽位: ${t.slots.map(s => s.label || s.role).join(' / ') || '无'}`,
                typeId: t.id,
            })),
            {
                placeHolder: '选择要提取为 UniDit 标准型 (.ud) 的 .umt 节点类型',
                matchOnDescription: true,
                matchOnDetail: true,
            },
        )
        if (!picked) return
        await uniditExtractTypeFromUmt(picked.typeId, DEFAULT_UMT_RELATIVE_PATH)
        void vscode.window.showInformationMessage(
            `UniMap: 已从 ${umtFilePath} 提取节点类型「${picked.label}」(${picked.typeId}) 并保存为 UniDit 标准型 (.ud)。`,
        )
    } catch (err) {
        void vscode.window.showErrorMessage(`UniMap: 从 .umt 提取为 UniDit 标准型失败：${gatewayErrorMessage(err)}`)
    }
}

/** 首次握手、切换、重新显示与按钮校验共用同一份目标信息。 */
function sidebarSnapshot() {
    const entry = sidebarDisplayEntry()
    const init = entry?.ctx.initPayload
    const state = entry?.lastState
    const targetId = entry ? `map:${entry.instanceId}:${state?.docId ?? ''}`
        : hostTextFile ? `${hostMode}:${hostTextFile}` : null
    return {
        __onelookSidebarState: true,
        targetId,
        active: init?.mode === 'editor' ? init.file : init ? 'UniMap 面板' : null,
        state: state ?? null,
        hostMode,
        textFile: hostTextFile,
    }
}

function pushStateToSidebars(): void {
    const snapshot = sidebarSnapshot()
    for (const [view, viewType] of sidebarViews) {
        void view.webview.postMessage({ ...snapshot, view: viewType })
    }
}

// ---------- 服务端连通性 ----------

let serverStatusItem: vscode.StatusBarItem | null = null
let mapsViewRef: MapsView | null = null
let watcher: RemoteVaultWatcher | null = null
let pointerOutputChannel: vscode.OutputChannel | null = null

const pointerPreviewContents = new Map<string, string>()
let pointerPreviewEmitter: vscode.EventEmitter<vscode.Uri> | null = null

function createPointerPreviewProvider(): { provider: vscode.TextDocumentContentProvider; dispose: () => void } {
    const emitter = new vscode.EventEmitter<vscode.Uri>()
    pointerPreviewEmitter = emitter
    const provider: vscode.TextDocumentContentProvider = {
        onDidChange: emitter.event,
        provideTextDocumentContent(uri: vscode.Uri): string {
            return pointerPreviewContents.get(uri.toString()) ?? '# Pointer 检视内容不可用'
        },
    }
    return {
        provider,
        dispose: () => {
            if (pointerPreviewEmitter === emitter) pointerPreviewEmitter = null
            emitter.dispose()
            pointerPreviewContents.clear()
        },
    }
}

function getPointerOutput(): vscode.OutputChannel {
    if (!pointerOutputChannel) {
        pointerOutputChannel = vscode.window.createOutputChannel('UniMap Pointer')
    }
    return pointerOutputChannel
}

function safePreviewFileName(label: string, pointerId: string): string {
    const base = (label || pointerId || 'pointer')
        .replace(/[^\p{L}\p{N}._-]+/gu, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48)
    return `${base || 'pointer'}.md`
}

async function openPointerPreviewDocument(label: string, pointerId: string, markdown: string): Promise<void> {
    const fileName = safePreviewFileName(label, pointerId)
    const uri = vscode.Uri.parse(`unimap-pointer:/${encodeURIComponent(fileName)}`)
    pointerPreviewContents.set(uri.toString(), markdown)
    pointerPreviewEmitter?.fire(uri)
    const doc = await vscode.workspace.openTextDocument(uri)
    if (doc.languageId !== 'markdown') {
        try {
            await vscode.languages.setTextDocumentLanguage(doc, 'markdown')
        } catch {
            // 容错：语言切换失败时仍按只读文档展示
        }
    }
    await vscode.window.showTextDocument(doc, {
        preview: true,
        preserveFocus: false,
        viewColumn: vscode.ViewColumn.Beside,
    })
}

async function uriToVaultAlias(uri: vscode.Uri): Promise<string> {
    if (uri.scheme === 'unimap-vault') {
        const rel = vaultPathOf(uri)
        return rel ? toVaultAlias(rel) : ''
    }
    if (uri.scheme === 'file') {
        try {
            const summary = await readVaultSummary()
            const rel = path.relative(path.resolve(summary.vaultRoot), path.resolve(uri.fsPath))
            if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
                return toVaultAlias(rel.split(path.sep).join('/'))
            }
        } catch {
            // 服务端离线或无法解析相对路径时降级为空
        }
    }
    return ''
}

/** 从入参或当前活跃导图/文档自动推导 `vault://<相对路径>` 预填别名 */
async function inferActiveVaultAlias(arg?: unknown): Promise<string> {
    if (typeof arg === 'string' && arg.trim()) {
        return normalizePointerInput(arg)
    }
    if (arg instanceof vscode.Uri) {
        return uriToVaultAlias(arg)
    }
    if (arg && typeof arg === 'object') {
        const obj = arg as { idOrAlias?: unknown; path?: unknown }
        if (typeof obj.idOrAlias === 'string' && obj.idOrAlias.trim()) {
            return normalizePointerInput(obj.idOrAlias)
        }
        if (typeof obj.path === 'string' && obj.path.trim()) {
            return toVaultAlias(obj.path)
        }
    }

    const activeTab = vscode.window.tabGroups?.activeTabGroup?.activeTab
    const tabInput = activeTab?.input as { viewType?: string; uri?: vscode.Uri } | undefined
    if (tabInput && typeof tabInput === 'object') {
        if (tabInput.uri instanceof vscode.Uri) {
            const fromTab = await uriToVaultAlias(tabInput.uri)
            if (fromTab) return fromTab
        }
        if (
            tabInput.viewType === 'unimap.editor' &&
            focusedMapEntry?.ctx.initPayload.mode === 'editor' &&
            focusedMapEntry.ctx.initPayload.inVault !== false &&
            focusedMapEntry.ctx.initPayload.file
        ) {
            return toVaultAlias(focusedMapEntry.ctx.initPayload.file)
        }
    }

    const textUri = vscode.window.activeTextEditor?.document.uri
    if (textUri) {
        const fromText = await uriToVaultAlias(textUri)
        if (fromText) return fromText
    }

    const fallbackEntry = sidebarDisplayEntry()
    if (
        fallbackEntry?.ctx.initPayload.mode === 'editor' &&
        fallbackEntry.ctx.initPayload.inVault !== false &&
        fallbackEntry.ctx.initPayload.file
    ) {
        return toVaultAlias(fallbackEntry.ctx.initPayload.file)
    }
    return ''
}

/** 命令：同步当前 Vault 目录与文件树到 Pointer Kernel */
async function runSyncPointers(): Promise<void> {
    try {
        const res = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: 'UniMap: 正在同步当前 Vault 到 Pointer Kernel…',
                cancellable: false,
            },
            () => syncVaultPointers(),
        )
        const report = formatSyncPointersReport(res, gatewayClient().currentServerUrl)
        const channel = getPointerOutput()
        channel.appendLine(report)
        channel.appendLine('')
        mapsViewRef?.refresh()

        const picked = await vscode.window.showInformationMessage(
            formatSyncPointersSummary(res),
            '检视根 Pointer',
            '查看同步详情',
        )
        if (picked === '检视根 Pointer') {
            await runInspectPointer({ idOrAlias: res.rootPointerId, skipPrompt: true })
        } else if (picked === '查看同步详情') {
            channel.show(true)
        }
    } catch (err) {
        void vscode.window.showErrorMessage(`同步 Vault 到 Pointer Kernel 失败: ${gatewayErrorMessage(err)}`)
    }
}

/** 命令：检视 Pointer 结构组成（Decompose）与跨模态复用关系（WhereUsed） */
async function runInspectPointer(arg?: unknown): Promise<void> {
    const skipPrompt = Boolean(
        arg && typeof arg === 'object' && (arg as { skipPrompt?: unknown }).skipPrompt === true,
    )
    const prefill = await inferActiveVaultAlias(arg)
    let idOrAlias = prefill
    if (!skipPrompt) {
        const input = await vscode.window.showInputBox({
            title: 'UniMap: 检视 Pointer 结构与跨模态复用 (Decompose / WhereUsed)',
            prompt: '输入 Pointer ID 或别名（如 vault://<相对路径>、unimap://...、unidataset://...、ptr:...）',
            value: prefill,
            placeHolder: 'vault://example.mmd 或 unimap://... 或 ptr:...',
            validateInput: val => (val.trim() ? undefined : 'Pointer ID 或别名不能为空'),
        })
        if (!input || !input.trim()) return
        idOrAlias = normalizePointerInput(input)
    }
    if (!idOrAlias) return

    try {
        const { decomposed, whereUsed, ancestors } = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: `UniMap: 正在检视 Pointer「${idOrAlias}」…`,
                cancellable: false,
            },
            async () => {
                const [dec, used, anc] = await Promise.all([
                    decomposePointer(idOrAlias, { depth: 2 }),
                    whereUsedPointer(idOrAlias),
                    ancestorsPointer(idOrAlias, 6).catch(() => []),
                ])
                return { decomposed: dec, whereUsed: used, ancestors: anc }
            },
        )

        const markdown = formatPointerInspectMarkdown({
            query: idOrAlias,
            decomposed,
            whereUsed,
            ancestors,
            serverUrl: gatewayClient().currentServerUrl,
        })
        const channel = getPointerOutput()
        channel.appendLine(`[${new Date().toISOString()}] Inspect Pointer: ${idOrAlias}`)
        channel.appendLine(markdown)
        channel.appendLine('---')
        await openPointerPreviewDocument(decomposed.root.label || idOrAlias, decomposed.root.id, markdown)
    } catch (err) {
        if (err instanceof GatewayClientError && err.code === 'NOT_FOUND' && idOrAlias.startsWith('vault://')) {
            const picked = await vscode.window.showWarningMessage(
                `Pointer Kernel 中尚未收录「${idOrAlias}」，是否先同步当前 Vault 再重试？`,
                '同步 Vault 并重试',
                '取消',
            )
            if (picked === '同步 Vault 并重试') {
                try {
                    await syncVaultPointers()
                    await runInspectPointer({ idOrAlias, skipPrompt: true })
                } catch (syncErr) {
                    void vscode.window.showErrorMessage(`同步或重试检视失败: ${gatewayErrorMessage(syncErr)}`)
                }
            }
            return
        }
        void vscode.window.showErrorMessage(`检视 Pointer 失败: ${gatewayErrorMessage(err)}`)
    }
}

/** Vault 切换成功后的全量联动刷新（导图树 + 服务端状态栏 + .umt 节点类型目录） */
function refreshAllViews(): void {
    mapsViewRef?.refresh()
    void refreshServerStatus(true)
    void broadcastTypeCatalog()
}

async function refreshServerStatus(silent = false): Promise<void> {
    if (!serverStatusItem) return
    try {
        const summary = await pingServer()
        serverStatusItem.text = `$(folder-library) Vault: ${summary.vaultName}`
        serverStatusItem.tooltip = `当前全局 Vault：${summary.vaultName}\n物理路径：${summary.vaultRoot}\n导图数量：${summary.mapCount} 篇\n连接服务：${summary.serverUrl}\n\n点击立即切换全局 Vault 工作空间`
        serverStatusItem.backgroundColor = undefined
        serverStatusItem.command = 'unimap.switchVault'
        mapsViewRef?.refresh()
    } catch (err) {
        serverStatusItem.text = '$(plug) UniMap Server 离线'
        serverStatusItem.tooltip = `无法连接 UniGateway（${gatewayClient().currentServerUrl}）\n${gatewayErrorMessage(err)}\n可先执行 uni server start 启动本地实例，或配置远端地址\n点击配置服务端地址`
        serverStatusItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')
        serverStatusItem.command = 'unimap.setServerUrl'
        mapsViewRef?.refresh()
        if (!silent) {
            void vscode.window.showWarningMessage(`UniMap：无法连接 UniGateway（${gatewayClient().currentServerUrl}）。可先执行 uni server start，或配置远端地址。`, '配置服务端').then(picked => {
                if (picked === '配置服务端') void serverUrlDialog()
            })
        }
    }
}

// ---------- Unikeys 配置（纯客户端配置，工作区 + 全局） ----------

/** 项目级 unikeys 路径：工作区文件夹下 .unimap/unikeys.json */
function projectUnikeysPath(): string {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    if (!ws) return path.join(os.homedir(), '.config', 'unimap', 'unikeys.json')
    return path.join(ws, '.unimap', 'unikeys.json')
}

// ---------- 编辑器联动 ----------

/** 标记当前真正获焦的导图 webview：双向维护 unimap.editorActive / unimap.textInputActive 上下文 */
function setFocusedMapEntry(entry: WebviewEntry | null): void {
    focusedMapEntry = entry
    void vscode.commands.executeCommand('setContext', 'unimap.editorActive', !!entry)
    void vscode.commands.executeCommand('setContext', 'unimap.textInputActive', entry?.textInputActive ?? false)
    if (entry) {
        void entry.panel.webview.postMessage({ __onelookCommand: true, action: 'request-state' })
        hostMode = 'map'
        hostTextFile = null
    } else if (hostMode === 'map' && !activeMapTabEntry()) {
        hostMode = 'none'
    }
    const active = sidebarDisplayEntry()?.ctx.initPayload
    mapsViewRef?.setActiveMap(active?.mode === 'editor' ? active.file : null)
    pushStateToSidebars()
}

function syncActiveTab(): void {
    const entry = activeMapTabEntry()
    setFocusedMapEntry(entry?.panel.active && !vscode.window.activeTextEditor ? entry : null)
    syncHostModeFromWorkspace()
}

/** 侧边栏动作 → 转发给目标导图 webview（不强行抢占 unimap.editorActive 焦点上下文） */
function handleSidebarAction(action: string, payload?: unknown): void {
    if (action === 'import') {
        void vscode.commands.executeCommand('unimap.importMap')
        return
    }
    if (action === 'edit-node-types') {
        void openNodeTypesEditorCommand()
        return
    }
    const target = sidebarDisplayEntry()
    if (!target) {
        if (action.startsWith('export-') || action.startsWith('shelf-')) {
            void vscode.window.showWarningMessage('请先打开并聚焦一篇思维导图')
        }
        return
    }
    void target.panel.webview.postMessage({ __onelookCommand: true, action, payload })
}

function openVaultPathsBelow(source: string): string[] {
    const paths = new Set<string>()
    const add = (file: string) => {
        if (file === source || file.startsWith(source + '/')) paths.add(file)
    }
    for (const entry of webviewRegistry) {
        if (entry.ctx.initPayload.mode === 'editor' && !entry.ctx.externalFile) add(entry.ctx.initPayload.file)
    }
    for (const doc of vscode.workspace.textDocuments ?? []) {
        if (doc.uri.scheme === 'unimap-vault') add(vaultPathOf(doc.uri))
    }
    return [...paths]
}

async function confirmVaultMove(source: string): Promise<boolean> {
    const paths = openVaultPathsBelow(source)
    for (const file of paths) {
        if (!await saveDirtyDocumentForUri(vaultUri(file))) {
            void vscode.window.showWarningMessage(`无法保存「${file}」，已取消移动或重命名。`)
            return false
        }
    }
    return confirmCanvasSaves(paths.flatMap(file => findEditorEntriesForFile(file)))
}

/** Follow the new path, but keep any edits made while the rename was in flight. */
export async function handleMapRenamed(oldPath: string, newPath: string): Promise<void> {
    if (oldPath === newPath) return
    const entries = findEditorEntriesForFile(oldPath)
    for (const entry of entries) {
        if (entry.ctx.initPayload.mode !== 'editor') continue
        entry.ctx.allowedPaths.delete(oldPath)
        entry.ctx.allowedPaths.add(newPath)
        entry.ctx.initPayload.file = newPath
        try {
            entry.ctx.recovery?.rename(newPath)
        } catch {
            entry.ctx.recovery = undefined
            recoveryWarning(entry.ctx)
        }
        entry.uri = vaultUri(newPath)
        if (entry.watchView) entry.watchView.file = newPath
        void entry.panel.webview.postMessage({
            __onelookCommand: true, action: 'rename-file', payload: { oldPath, newPath },
        })
        void entry.panel.webview.postMessage({
            __onelookCommand: true, action: 'external-reload', payload: { file: newPath, kind: 'changed' },
        })
    }

    const displayEntry = sidebarDisplayEntry()
    if (displayEntry && displayEntry.ctx.initPayload.mode === 'editor') {
        const current = displayEntry.ctx.initPayload.file
        if (current === oldPath || current === newPath) {
            mapsViewRef?.setActiveMap(newPath)
            pushStateToSidebars()
        }
    }

    if (entries.some(entry => entry.textInputActive || entry.lastState?.dirty) ||
        vscode.workspace.textDocuments?.some(doc => doc.uri.toString() === vaultUri(oldPath).toString() && doc.isDirty)) {
        void vscode.window.showWarningMessage('移动期间文档又有更改，已保留原标签，请先核对并保存草稿。')
        return
    }
    // 关闭旧标签并在原位置打开新路径（虚拟文档 URI 随路径变化）
    let targetViewColumn: vscode.ViewColumn | undefined
    let oldTabClosed = false
    try {
        if (vscode.window.tabGroups?.all) {
            const oldUri = vaultUri(oldPath)
            for (const group of vscode.window.tabGroups.all) {
                for (const tab of group.tabs) {
                    const tabUri = (tab.input as { uri?: vscode.Uri })?.uri
                    if (tabUri && tabUri.toString() === oldUri.toString()) {
                        targetViewColumn = group.viewColumn
                        if (await vscode.window.tabGroups.close(tab) !== false) oldTabClosed = true
                    }
                }
            }
        }
    } catch {
        // 容错
    }

    if (oldTabClosed) {
        // .mmd → Mermaid 实时编辑器；.um / .olook → Unimap 导图编辑器
        const viewType = /\.(mmd|mermaid)$/i.test(newPath) ? 'unimap.mermaidEditor' : 'unimap.editor'
        await vscode.commands.executeCommand(
            'vscode.openWith',
            vaultUri(newPath),
            viewType,
            targetViewColumn ?? vscode.ViewColumn.Active,
        )
    }
}

// ---------- 导入导图文件（宿主直连 Vault，零打开标签依赖） ----------

/** 清洁 Vault 文件名：与引擎 filenameFor 同规则（保留语义字符，空白折叠为 _） */
function cleanVaultStem(name: string): string {
    const cleaned = (name || '')
        .trim()
        .replace(/\.(um|olook|mmd|mermaid|json|md|markdown|xmind|mm|opml)$/i, '')
        .replace(/[^\p{L}\p{N}_-]+/gu, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '')
        .slice(0, 40)
    return cleaned || 'map'
}

/** 在 dir 内派生不冲突的 `${stem}(N).um` 唯一文件名（对齐服务端 `(1)` 去重语义） */
async function uniqueVaultMapPath(stem: string, dir = ''): Promise<string> {
    const key = (file: string) => file.normalize('NFC').toLowerCase()
    const existing = new Set((await listMaps(dir)).map(key))
    const prefix = dir ? `${dir}/${stem}` : stem
    let candidate = `${prefix}.um`
    let n = 1
    while (existing.has(key(candidate))) {
        candidate = `${prefix}(${n}).um`
        n += 1
    }
    return candidate
}

/** 缩进 Markdown（标题/列表）→ MindMapDocument（宿主直接解析，零 webview 依赖） */
function markdownToMindMapDocument(md: string, fallbackName: string): MindMapDocument {
    const genId = (): string => {
        const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
        return cryptoObj?.randomUUID?.() ?? `node_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
    }
    const root: MindMapNode = { id: genId(), text: fallbackName, children: [], isExpanded: true }
    const stack: MindMapNode[] = [root]
    for (const rawLine of md.trim().split('\n')) {
        const trimmed = rawLine.trim()
        if (!trimmed || trimmed.startsWith('>') || /^-{3,}$/.test(trimmed)) continue
        // ATX 标题（#..######）优先定层级，其次 2 空格缩进的列表缩进
        const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed)
        let level: number
        let text = trimmed
        if (heading) {
            level = heading[1].length
            text = heading[2]
        } else {
            const indent = /^(\s*)/.exec(rawLine)?.[1].length ?? 0
            level = 1 + Math.floor(indent / 2)
            text = trimmed.replace(/^[-*+]\s+/, '')
        }
        text = text.trim()
        if (!text) continue
        const node: MindMapNode = { id: genId(), text, children: [], isExpanded: true }
        while (stack.length > level && stack.length > 1) stack.pop()
        const parent = stack[stack.length - 1]
        node.parentId = parent.id
        parent.children.push(node)
        stack.push(node)
    }
    // 根节点为占位名且仅一个一级子节点：提升子节点为根（对齐 webview 导入语义）
    if (root.children.length === 1 && root.text === fallbackName) {
        const only = root.children[0]
        root.text = only.text
        root.children = only.children
        for (const c of root.children) c.parentId = root.id
    }
    const now = Date.now()
    return {
        id: genId(),
        type: 'mindmap',
        name: fallbackName,
        root,
        layout: 'mind',
        theme: 'light',
        createdAt: now,
        updatedAt: now,
        version: '0.1.0',
    }
}

/** 解析导入源文件为 UmFile 包装（.um/.olook DSL 或 JSON、raw JSON 文档） */
function parseImportWrapper(text: string, fileName: string): UmFile {
    const lower = fileName.toLowerCase()
    if (lower.endsWith('.um') || lower.endsWith('.olook')) {
        return parseUmFile(text, fileName)
    }
    if (lower.endsWith('.mmd') || lower.endsWith('.mermaid')) {
        // 裸 Mermaid 图源（多图 / flowchart / mindmap）：统一 DSL 嗅探解析
        return parseUmFile(text, fileName)
    }
    // .json：UmFile 包装 或 裸 MindMapDocument
    const data = JSON.parse(text) as Record<string, unknown>
    const app = data?.app
    if ((app === 'Unimap' || app === 'OneLook') && data.document && typeof data.document === 'object') {
        return data as unknown as UmFile
    }
    if (typeof data?.id === 'string' && data.root && typeof data.root === 'object') {
        return makeWrapper(data as unknown as MindMapDocument)
    }
    throw new Error(`无效的 JSON 导图文件: ${fileName}`)
}

let nextConversionId = 0

/** Use a ready Webview only as a converter. The host keeps ownership of both paths. */
async function convertImport(file: vscode.Uri, name: string): Promise<UmFile> {
    let entry = sidebarDisplayEntry()
    if (!entry) {
        await vscode.commands.executeCommand('unimap.openPanelView')
        entry = Array.from(webviewRegistry).find(e => e.mode === 'panel') ?? null
    }
    if (!entry) throw new Error('请先打开 UniMap 面板再导入')
    const { panel } = entry
    const bytes = Uint8Array.from(await fs.promises.readFile(file.fsPath))
    if (!webviewRegistry.has(entry)) throw new Error('转换窗口已关闭，请重新导入')
    const requestId = String(++nextConversionId)
    const listeners: vscode.Disposable[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        return await new Promise<UmFile>((resolve, reject) => {
            let sent = false
            const send = () => {
                if (sent) return
                sent = true
                void panel.webview.postMessage({
                    __onelookCommand: true, action: 'convert-import', payload: { requestId, name, bytes },
                }).then(ok => { if (!ok) reject(new Error('导图窗口尚未就绪')) }, reject)
            }
            timer = setTimeout(() => reject(new Error('转换超时，未写入导图')), 30000)
            listeners.push(panel.onDidDispose(() => reject(new Error('导入已取消'))))
            listeners.push(panel.webview.onDidReceiveMessage(msg => {
                if (msg?.__onelookState === true) send()
                if (!sent || msg?.__onelookConverted !== true || msg.requestId !== requestId) return
                if (msg.error || !msg.document?.root || !msg.document.id) {
                    reject(new Error(msg.error || '无法解析导图'))
                } else {
                    resolve(makeWrapper(msg.document))
                }
            }))
            if (entry.lastState) send()
        })
    } finally {
        clearTimeout(timer)
        for (const listener of listeners) listener.dispose()
    }
}

/** 导入文件一律写入新路径，不切换现有画布的文档。 */
async function importLocalFileToVault(fileUri: vscode.Uri): Promise<void> {
    // Accept either URI separators or Windows filesystem separators without sending the parent path to the webview.
    const fileName = path.win32.basename(fileUri.path || fileUri.fsPath)
    const stem = cleanVaultStem(fileName)
    let wrapper: UmFile
    if (/\.(xmind|mm|opml)$/i.test(fileName)) {
        wrapper = await convertImport(fileUri, fileName)
    } else {
        const text = await fs.promises.readFile(fileUri.fsPath, 'utf8')
        wrapper = /\.(md|markdown)$/i.test(fileName)
            ? makeWrapper(markdownToMindMapDocument(text, stem))
            : parseImportWrapper(text, fileName)
    }
    const doc = wrapper.document as { name?: string }
    const docStem = cleanVaultStem(String(doc?.name ?? stem))
    const target = await uniqueVaultMapPath(docStem || stem)
    wrapper.app = 'Unimap'
    wrapper.modified = Date.now()
    await writeMap(target, wrapper)
    mapsViewRef?.refresh()
    void vscode.commands.executeCommand('vscode.openWith', vaultUri(target), 'unimap.editor', { preview: false })
    void vscode.window.showInformationMessage(`已导入「${fileName}」→ Vault「${baseName(target)}」`)
}

// ---------- 项目闭包聚焦模式（.union/unimap.usv） ----------

async function resolveProjectClosure(projectDir: string): Promise<ActiveProjectClosure | null> {
    try {
        const client = gatewayClient()
        if (typeof client.call === 'function') {
            const raw = await client.call('storage.closure', 'resolve', {
                projectDir,
                plugin: 'unimap',
            })
            const normalized = normalizeClosureResolveResult(raw, projectDir)
            if (normalized) return normalized
        }
    } catch {
        // daemon 尚未重启或暂未支持 storage.closure.* 时优雅回退本地 .union/unimap.usv 解析
    }
    return resolveLocalClosureFallback(projectDir)
}

async function initProjectClosureRemoteOrLocal(projectDir: string): Promise<ActiveProjectClosure> {
    const projectName = path.basename(projectDir) || 'Project'
    try {
        const client = gatewayClient()
        if (typeof client.call === 'function') {
            await client.call('storage.closure', 'init', {
                projectDir,
                plugin: 'unimap',
                name: projectName,
            })
        } else {
            initLocalClosureFallback(projectDir, projectName)
        }
    } catch {
        initLocalClosureFallback(projectDir, projectName)
    }
    if (!hasLocalUnionClosure(projectDir)) {
        initLocalClosureFallback(projectDir, projectName)
    }
    return (await resolveProjectClosure(projectDir)) ?? initLocalClosureFallback(projectDir, projectName)
}

async function pinReadonlyMapRemoteOrLocal(
    projectDir: string,
    payload: {
        physicalId: string
        relPath: string
        absPath: string
        label: string
        access: 'ro'
    },
): Promise<ActiveProjectClosure | null> {
    try {
        const client = gatewayClient()
        if (typeof client.call === 'function') {
            await client.call('storage.closure', 'pin', {
                projectDir,
                plugin: 'unimap',
                ...payload,
            })
        } else {
            pinLocalClosureFallback(projectDir, payload)
        }
    } catch {
        pinLocalClosureFallback(projectDir, payload)
    }
    return resolveProjectClosure(projectDir)
}

async function unpinReadonlyMapRemoteOrLocal(
    projectDir: string,
    target: { physicalId?: string; relPath?: string; absPath?: string },
): Promise<ActiveProjectClosure | null> {
    try {
        const client = gatewayClient()
        if (typeof client.call === 'function') {
            await client.call('storage.closure', 'unpin', {
                projectDir,
                plugin: 'unimap',
                ...target,
            })
        } else {
            unpinLocalClosureFallback(projectDir, target)
        }
    } catch {
        unpinLocalClosureFallback(projectDir, target)
    }
    return resolveProjectClosure(projectDir)
}

async function syncWorkspaceClosure(mapsView: MapsView): Promise<ActiveProjectClosure | null> {
    const projectDir = detectWorkspaceProjectDir(vscode.workspace.workspaceFolders)
    if (!projectDir || !hasLocalUnionClosure(projectDir)) {
        mapsView.setActiveClosure(null, { enable: false })
        void vscode.commands.executeCommand('setContext', 'unimap.hasClosure', false)
        void vscode.commands.executeCommand('setContext', 'unimap.closureMode', false)
        return null
    }
    const closure = await resolveProjectClosure(projectDir)
    if (closure) {
        mapsView.setActiveClosure(closure, { enable: true })
        void vscode.commands.executeCommand('setContext', 'unimap.hasClosure', true)
        void vscode.commands.executeCommand('setContext', 'unimap.closureMode', true)
        return closure
    }
    mapsView.setActiveClosure(null, { enable: false })
    void vscode.commands.executeCommand('setContext', 'unimap.hasClosure', false)
    void vscode.commands.executeCommand('setContext', 'unimap.closureMode', false)
    return null
}

function extractClosureFile(arg?: MapEntry | ClosureFileEntry): ClosureFileEntry | null {
    if (!arg || typeof arg !== 'object') return null
    if ('closureFile' in arg && arg.closureFile) return arg.closureFile
    if ('access' in arg && 'name' in arg && 'absPath' in arg) {
        return arg as ClosureFileEntry
    }
    return null
}

export function activate(context: vscode.ExtensionContext): void {
    context.subscriptions.push({ dispose: closeSharedTypePanel })
    // Desktop Extension Hosts also expose the profile directory as vscode-userdata.
    editorStorage = context.globalStorageUri
    draftRoot = editorStorage && ['file', 'vscode-userdata'].includes(editorStorage.scheme) &&
        !editorStorage.authority && !vscode.env.remoteName && path.isAbsolute(editorStorage.fsPath)
        ? editorStorage.fsPath : undefined
    const mapsView = new MapsView()
    mapsViewRef = mapsView
    mapsView.bindState(context.workspaceState)
    mapsView.setRenameHandler(handleMapRenamed, confirmVaultMove)

    void vscode.commands.executeCommand('setContext', 'unimap.editorActive', false)
    void vscode.commands.executeCommand('setContext', 'unimap.textInputActive', false)
    void vscode.commands.executeCommand('setContext', 'unimap.hasMoveSource', false)
    void vscode.commands.executeCommand('setContext', 'unimap.hasClosure', false)
    void vscode.commands.executeCommand('setContext', 'unimap.closureMode', false)

    const syncMoveSourceContext = (): void => {
        void vscode.commands.executeCommand('setContext', 'unimap.hasMoveSource', mapsView.hasMoveSource())
    }

    const treeView = vscode.window.createTreeView('unimap.maps', {
        treeDataProvider: mapsView,
        dragAndDropController: mapsView,
        canSelectMany: true,
        showCollapseAll: true,
    })
    mapsView.bindTreeView(treeView)
    context.subscriptions.push(treeView)

    // 远端 Vault 变更侦听（WS 事件通道：外部写入/重命名/删除 → 热重载或冲突防护）
    watcher = new RemoteVaultWatcher({
        onVaultMutated: () => {
            mapsView.refresh()
        },
        onUmtMutated: () => {
            refreshSharedTypePanel()
            void broadcastTypeCatalog()
        },
    })
    watcher.start()
    context.subscriptions.push(watcher)

    // 服务端状态栏
    serverStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 40)
    serverStatusItem.text = '$(cloud) UniMap…'
    serverStatusItem.show()
    context.subscriptions.push(serverStatusItem)
    void refreshServerStatus()

    context.subscriptions.push(
        vscode.commands.registerCommand('unimap.open', () => openPanel(context)),
        vscode.commands.registerCommand('unimap.setServerUrl', () => serverUrlDialog()),
        vscode.commands.registerCommand('unimap.setVaultFolder', () => switchVaultDialog({
            onSwitched: refreshAllViews,
            onGlobalVaultSwitched: () => { void mapsView.setActiveWorkingDir(null) },
            getActiveWorkingDir: () => mapsView.getActiveWorkingDir(),
            setActiveWorkingDir: dir => mapsView.setActiveWorkingDir(dir),
        })),
        vscode.commands.registerCommand('unimap.switchVault', () => switchVaultDialog({
            onSwitched: refreshAllViews,
            onGlobalVaultSwitched: () => { void mapsView.setActiveWorkingDir(null) },
            getActiveWorkingDir: () => mapsView.getActiveWorkingDir(),
            setActiveWorkingDir: dir => mapsView.setActiveWorkingDir(dir),
        })),
        vscode.commands.registerCommand('unimap.mountWorkingDir', () => mountWorkingDirDialog({
            onSwitched: refreshAllViews,
            getActiveWorkingDir: () => mapsView.getActiveWorkingDir(),
            setActiveWorkingDir: dir => mapsView.setActiveWorkingDir(dir),
        })),
        vscode.commands.registerCommand('unimap.checkServer', () => {
            resetGatewayClient()
            void refreshServerStatus()
        }),
        vscode.commands.registerCommand('unimap.initVault', async () => {
            try {
                const summary = await pingVault()
                mapsView.refresh()
                void vscode.window.showInformationMessage(`UniMap: 服务端已就绪（${summary.serverUrl}，Vault「${summary.vaultName}」，${summary.mapCount} 篇导图）`)
            } catch (err) {
                void vscode.window.showErrorMessage(`连接 UniGateway 失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.vaultInfo', async () => {
            try {
                const summary = await pingVault()
                const msg = `UniMap 服务端概况：\n地址：${summary.serverUrl}\nVault 名称：${summary.vaultName}\n远端根目录：${summary.vaultRoot}\n导图数量：${summary.mapCount} 篇`
                void vscode.window.showInformationMessage(msg, { modal: true })
            } catch (err) {
                void vscode.window.showErrorMessage(`连接失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.syncPointers', () => runSyncPointers()),
        vscode.commands.registerCommand('unimap.inspectPointer', (arg?: unknown) => runInspectPointer(arg)),
        vscode.commands.registerCommand('unimap.renameMap', async (entry?: MapEntry) => {
            try {
                const activeEditor = sidebarDisplayEntry()
                const targetEntry = entry?.path
                    ? entry
                    : (activeEditor?.ctx.initPayload.mode === 'editor' ? { path: activeEditor.ctx.initPayload.file } : undefined)
                if (!targetEntry?.path) {
                    void vscode.window.showWarningMessage('请先在导图列表中选择要重命名的文件，或打开一篇导图')
                    return
                }
                const oldPath = targetEntry.path
                const newPath = await renameMapDialog(targetEntry, confirmVaultMove)
                if (newPath) {
                    await handleMapRenamed(oldPath, newPath)
                    mapsView.refresh()
                    void vscode.window.showInformationMessage(`导图已重命名为「${baseName(newPath)}」`)
                }
            } catch (err) {
                void vscode.window.showErrorMessage(`重命名失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.duplicateMap', async (entry?: MapEntry) => {
            try {
                const newPath = await duplicateMapDialog(entry)
                if (newPath) {
                    mapsView.refresh()
                    const viewType = /\.(mmd|mermaid)$/i.test(newPath) ? 'unimap.mermaidEditor' : 'unimap.editor'
                    void vscode.commands.executeCommand('vscode.openWith', vaultUri(newPath), viewType)
                }
            } catch (err) {
                void vscode.window.showErrorMessage(`克隆导图失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.convertMapToFolder', async (target?: MapEntry) => {
            try {
                let targetPath: string | undefined
                const activeEditor = sidebarDisplayEntry()
                if (target && typeof target === 'object' && 'path' in target && target.path) {
                    targetPath = target.path
                } else if (activeEditor?.ctx.initPayload.mode === 'editor') {
                    targetPath = activeEditor.ctx.initPayload.file
                }
                if (!targetPath) {
                    void vscode.window.showWarningMessage('请先在侧边栏选中或在编辑区打开一篇思维导图')
                    return
                }
                const wrapper = (await readMap(targetPath)) as { document?: { root?: { id?: string } } }
                const rootId = wrapper?.document?.root?.id
                if (!rootId) throw new Error('无效的导图文件')
                const targetParentDir = parentDir(targetPath)
                const res = await splitMapNodeToFolder(targetPath, rootId, targetParentDir || undefined)
                mapsView.refresh()
                void vscode.window.showInformationMessage(`导图已成功拆分为文件夹「${baseName(res.folderPath)}」（包含 ${res.createdFiles.length} 篇子导图）`)
            } catch (err) {
                void vscode.window.showErrorMessage(`导图转换文件夹失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.convertFolderToMap', async (target?: MapEntry) => {
            try {
                let targetDir: string | undefined
                if (target && typeof target === 'object' && 'path' in target && target.path) {
                    targetDir = target.path
                }
                if (!targetDir) {
                    void vscode.window.showWarningMessage('请指定要转换的目标文件夹')
                    return
                }
                const mapPath = await convertFolderToMapDialog({ path: targetDir })
                if (mapPath) {
                    mapsView.refresh()
                    void vscode.window.showInformationMessage(`已成功生成聚合导图「${baseName(mapPath)}」`)
                    void vscode.commands.executeCommand('vscode.openWith', vaultUri(mapPath), 'unimap.editor')
                }
            } catch (err) {
                void vscode.window.showErrorMessage(`文件夹转换导图失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.openMap', async (relPath: string) => {
            const file = String(relPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '')
            if (!file) return

            // .mmd：Mermaid 实时编辑器（源码栏 + 动态预览，仿官方 mermaid.live）
            if (/\.(mmd|mermaid)$/i.test(file)) {
                await vscode.commands.executeCommand('vscode.openWith', vaultUri(file), 'unimap.mermaidEditor')
                return
            }

            // 旧版 .olook：引导转换为 .um（远端三步：读 → 写新 → 删旧）
            if (file.endsWith('.olook')) {
                const choice = await vscode.window.showWarningMessage(
                    `检测到旧版 OneLook 导图文件「${baseName(file)}」。\nUniMap 已全面升级至 .um 格式，是否立即将其转换为 .um 文件？`,
                    '立即转换并打开',
                    '取消',
                )
                if (choice === '立即转换并打开') {
                    try {
                        const raw = (await readMap(file)) as Record<string, unknown>
                        raw.app = 'Unimap'
                        const target = `${file.slice(0, -6)}.um`
                        await writeMap(target, raw)
                        await gatewayClient().vault.delete({ file })
                        mapsView.refresh()
                        void vscode.window.showInformationMessage(`已成功转换为「${baseName(target)}」`)
                        void vscode.commands.executeCommand('unimap.openMap', target)
                    } catch (err) {
                        void vscode.window.showErrorMessage(`转换失败: ${gatewayErrorMessage(err)}`)
                    }
                }
                return
            }

            // 每个文件由各自独立 CustomTextEditor 标签忠实绑定自身 URI（不跨文件偷换单面板）
            await vscode.commands.executeCommand('vscode.openWith', vaultUri(file), 'unimap.editor')
        }),
        vscode.commands.registerCommand('unimap.newMap', async (entry?: unknown) => {
            try {
                const targetDir = resolveTargetDir(entry, mapsView.getSelection())
                const relPath = await createMapDialog(targetDir)
                if (relPath) {
                    mapsView.refresh()
                    await vscode.commands.executeCommand('unimap.openMap', relPath)
                }
            } catch (err) {
                void vscode.window.showErrorMessage(`新建导图失败：${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.newDiagram', async (entry?: unknown) => {
            try {
                const targetDir = resolveTargetDir(entry, mapsView.getSelection())
                const relPath = await createDiagramDialog(targetDir)
                if (relPath) {
                    mapsView.refresh()
                    await vscode.commands.executeCommand('unimap.openMap', relPath)
                }
            } catch (err) {
                void vscode.window.showErrorMessage(`新建 Mermaid 图谱失败：${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.newMapInFolder', async (entry?: unknown) => {
            try {
                const targetDir = resolveTargetDir(entry, mapsView.getSelection())
                const relPath = await createMapDialog(targetDir)
                if (relPath) {
                    mapsView.refresh()
                    await vscode.commands.executeCommand('unimap.openMap', relPath)
                }
            } catch (err) {
                void vscode.window.showErrorMessage(`新建导图失败：${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.newFolder', async (entry?: unknown) => {
            try {
                const targetDir = resolveTargetDir(entry, mapsView.getSelection())
                const folderPath = await createFolderDialog(targetDir, false)
                if (folderPath) {
                    mapsView.refresh()
                    void vscode.window.showInformationMessage(`文件夹「${baseName(folderPath)}」已创建`)
                }
            } catch (err) {
                void vscode.window.showErrorMessage(`创建文件夹失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.renameFolder', async (entry?: MapEntry) => {
            try {
                const newPath = await renameFolderDialog(entry, confirmVaultMove)
                if (newPath && entry?.path) {
                    for (const file of openVaultPathsBelow(entry.path)) {
                        await handleMapRenamed(file, newPath + file.slice(entry.path.length))
                    }
                    mapsView.refresh()
                    void vscode.window.showInformationMessage(`文件夹已重命名为「${baseName(newPath)}」`)
                }
            } catch (err) {
                void vscode.window.showErrorMessage(`重命名文件夹失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.deleteFolder', async (entry?: MapEntry) => {
            if (!entry?.path) return
            try {
                await deleteFolderDialog(entry)
                mapsView.refresh()
            } catch (err) {
                void vscode.window.showErrorMessage(`删除文件夹失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.deleteMap', async (entry: { path?: string } | undefined) => {
            if (!entry?.path) return
            try {
                await deleteMapFile(entry.path)
                mapsView.refresh()
            } catch (err) {
                void vscode.window.showErrorMessage(`删除导图失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.refreshMaps', async () => {
            const activeClosure = mapsView.getActiveClosure()
            if (activeClosure?.projectDir && hasLocalUnionClosure(activeClosure.projectDir)) {
                const refreshed = await resolveProjectClosure(activeClosure.projectDir)
                if (refreshed) {
                    mapsView.setActiveClosure(refreshed, { enable: mapsView.isClosureModeEnabled() })
                    return
                }
            }
            mapsView.refresh()
        }),
        vscode.commands.registerCommand('unimap.openClosureMap', async (entry?: MapEntry) => {
            const cf = extractClosureFile(entry)
            if (!cf) return
            let targetUri: vscode.Uri | null = null
            if (cf.absPath && fs.existsSync(cf.absPath)) {
                targetUri = vscode.Uri.file(cf.absPath)
            } else if (cf.relPath) {
                targetUri = vaultUri(cf.relPath)
            }
            if (!targetUri) {
                void vscode.window.showWarningMessage(`UniMap：无法定位闭包导图文件「${cf.name}」`)
                return
            }
            const viewType = /\.(mmd|mermaid)$/i.test(cf.name) ? 'unimap.mermaidEditor' : 'unimap.editor'
            await vscode.commands.executeCommand('vscode.openWith', targetUri, viewType)
            if (entry?.kind === 'closure-readonly' || cf.access === 'ro') {
                void vscode.window
                    .showInformationMessage(
                        `只读引用：当前打开的「${cf.name}」来自项目闭包只读引用（${cf.absPath || cf.relPath}），请勿直接修改共享原件。`,
                        '分叉复制到本项目',
                    )
                    .then(picked => {
                        if (picked === '分叉复制到本项目') {
                            void vscode.commands.executeCommand('unimap.forkReadonlyMapToProject', entry)
                        }
                    })
            }
        }),
        vscode.commands.registerCommand('unimap.initProjectClosure', async () => {
            let projectDir = detectWorkspaceProjectDir(vscode.workspace.workspaceFolders)
            if (!projectDir) {
                const picked = await vscode.window.showOpenDialog({
                    canSelectFolders: true,
                    canSelectFiles: false,
                    canSelectMany: false,
                    openLabel: '初始化 UniMap 项目闭包',
                })
                if (!picked || picked.length === 0) return
                projectDir = picked[0].fsPath
            }
            try {
                const closure = await initProjectClosureRemoteOrLocal(projectDir)
                mapsView.setActiveClosure(closure, { enable: true })
                void vscode.commands.executeCommand('setContext', 'unimap.hasClosure', true)
                void vscode.commands.executeCommand('setContext', 'unimap.closureMode', true)
                void vscode.window.showInformationMessage(
                    `UniMap：已为项目「${closure.name}」初始化闭包 (.union/unimap.usv) 并切换至项目闭包视图。`,
                )
            } catch (err) {
                void vscode.window.showErrorMessage(`初始化项目闭包失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.pinReadonlyMap', async () => {
            let projectDir = mapsView.getActiveClosure()?.projectDir
                ?? detectWorkspaceProjectDir(vscode.workspace.workspaceFolders)
            if (!projectDir) {
                void vscode.window.showWarningMessage('UniMap：请先打开一个本地工作区文件夹，或初始化项目闭包。')
                return
            }
            if (!hasLocalUnionClosure(projectDir)) {
                const initNow = await vscode.window.showInformationMessage(
                    `当前文件夹尚未初始化项目闭包 (.union/unimap.usv)，是否先初始化后再添加只读引用？`,
                    '初始化并继续',
                    '取消',
                )
                if (initNow !== '初始化并继续') return
                const created = await initProjectClosureRemoteOrLocal(projectDir)
                mapsView.setActiveClosure(created, { enable: true })
                void vscode.commands.executeCommand('setContext', 'unimap.hasClosure', true)
                void vscode.commands.executeCommand('setContext', 'unimap.closureMode', true)
            }
            let mapFiles: string[] = []
            let vaultRoot = ''
            try {
                const client = gatewayClient()
                const [listed, info] = await Promise.all([
                    client.vault.list(),
                    client.vault.info().catch(() => null),
                ])
                mapFiles = listed.filter(f => /\.(um|olook|mmd|mermaid)$/i.test(f))
                vaultRoot = info?.root ?? ''
            } catch (err) {
                void vscode.window.showErrorMessage(`读取活跃 Vault 导图列表失败: ${gatewayErrorMessage(err)}`)
                return
            }
            if (mapFiles.length === 0) {
                void vscode.window.showInformationMessage('UniMap：当前活跃 Vault 中没有可供引用的 .um / .mmd 导图。')
                return
            }
            const picked = await vscode.window.showQuickPick(
                mapFiles.map(relPath => ({
                    label: `$(lock) ${baseName(relPath)}`,
                    description: relPath,
                    relPath,
                })),
                {
                    title: 'UniMap: 添加只读引用导图到当前项目闭包',
                    placeHolder: '选择要以只读方式引用到当前项目的 Vault 导图',
                    matchOnDescription: true,
                },
            )
            if (!picked) return
            const absPath = vaultRoot ? path.join(vaultRoot, picked.relPath) : ''
            try {
                const updated = await pinReadonlyMapRemoteOrLocal(projectDir, {
                    physicalId: `vault://${picked.relPath}`,
                    relPath: picked.relPath,
                    absPath,
                    label: baseName(picked.relPath),
                    access: 'ro',
                })
                if (updated) {
                    mapsView.setActiveClosure(updated, { enable: true })
                    void vscode.commands.executeCommand('setContext', 'unimap.hasClosure', true)
                    void vscode.commands.executeCommand('setContext', 'unimap.closureMode', true)
                }
                void vscode.window.showInformationMessage(`UniMap：已将「${picked.relPath}」添加为当前项目闭包的只读引用。`)
            } catch (err) {
                void vscode.window.showErrorMessage(`添加只读引用失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.unpinReadonlyMap', async (entry?: MapEntry) => {
            const cf = extractClosureFile(entry)
            const projectDir = mapsView.getActiveClosure()?.projectDir
                ?? detectWorkspaceProjectDir(vscode.workspace.workspaceFolders)
            if (!cf || !projectDir) {
                void vscode.window.showWarningMessage('UniMap：请在项目闭包的「只读引用」列表中选择要移除的导图。')
                return
            }
            try {
                const updated = await unpinReadonlyMapRemoteOrLocal(projectDir, {
                    physicalId: cf.physicalId,
                    relPath: cf.relPath,
                    absPath: cf.absPath,
                })
                if (updated) {
                    mapsView.setActiveClosure(updated, { enable: mapsView.isClosureModeEnabled() })
                }
                void vscode.window.showInformationMessage(`UniMap：已从当前项目闭包移除只读引用「${cf.name}」。`)
            } catch (err) {
                void vscode.window.showErrorMessage(`移除只读引用失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.forkReadonlyMapToProject', async (entry?: MapEntry) => {
            const cf = extractClosureFile(entry)
            const projectDir = mapsView.getActiveClosure()?.projectDir
                ?? detectWorkspaceProjectDir(vscode.workspace.workspaceFolders)
            if (!cf || !projectDir) {
                void vscode.window.showWarningMessage('UniMap：请在项目闭包的「只读引用」列表中选择要分叉复制的导图。')
                return
            }
            try {
                let content: string | null = null
                if (cf.absPath && fs.existsSync(cf.absPath)) {
                    content = await fs.promises.readFile(cf.absPath, 'utf8')
                } else if (cf.relPath) {
                    const res = await gatewayClient().vault.readText({ file: cf.relPath })
                    content = res.text
                }
                if (content === null) {
                    throw new Error(`无法读取只读引用源文件：${cf.absPath || cf.relPath || cf.name}`)
                }
                const destAbsPath = uniqueProjectCopyPath(projectDir, cf.name)
                await fs.promises.writeFile(destAbsPath, content, 'utf8')
                const updated = await resolveProjectClosure(projectDir)
                if (updated) {
                    mapsView.setActiveClosure(updated, { enable: mapsView.isClosureModeEnabled() })
                } else {
                    mapsView.refresh()
                }
                const destName = path.basename(destAbsPath)
                const viewType = /\.(mmd|mermaid)$/i.test(destName) ? 'unimap.mermaidEditor' : 'unimap.editor'
                await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(destAbsPath), viewType)
                void vscode.window.showInformationMessage(
                    `UniMap：已将只读引用「${cf.name}」分叉复制到本项目可写目录「${destName}」。`,
                )
            } catch (err) {
                void vscode.window.showErrorMessage(`分叉复制到本项目失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.toggleClosureMode', async () => {
            if (mapsView.isClosureModeActive()) {
                mapsView.setClosureModeEnabled(false)
                void vscode.commands.executeCommand('setContext', 'unimap.closureMode', false)
                void vscode.window.showInformationMessage('UniMap：已切换至全库视图 (Full Vault)。')
                return
            }
            if (mapsView.getActiveClosure()) {
                mapsView.setClosureModeEnabled(true)
                void vscode.commands.executeCommand('setContext', 'unimap.closureMode', true)
                void vscode.window.showInformationMessage(
                    `UniMap：已切换至项目闭包视图「${mapsView.getActiveClosure()?.name ?? ''}」。`,
                )
                return
            }
            const detected = await syncWorkspaceClosure(mapsView)
            if (detected) {
                void vscode.window.showInformationMessage(
                    `UniMap：已切换至项目闭包视图「${detected.name}」。`,
                )
                return
            }
            const picked = await vscode.window.showInformationMessage(
                'UniMap：当前工作区未检测到项目闭包 (.union/unimap.usv)，是否立即初始化？',
                '初始化项目闭包',
                '取消',
            )
            if (picked === '初始化项目闭包') {
                await vscode.commands.executeCommand('unimap.initProjectClosure')
            }
        }),
        // 全键盘文件命令
        vscode.commands.registerCommand('unimap.selectForMove', async (entry?: MapEntry) => {
            const picked = mapsView.selectForMove(entry)
            syncMoveSourceContext()
            if (picked) {
                void vscode.window.showInformationMessage(
                    `已标记「${picked.name}」为移动源：选中目标后按 Ctrl+V / Cmd+V 执行移动（Esc 取消）`,
                )
            } else {
                void vscode.window.showWarningMessage('请先在导图列表中选中要移动的导图或文件夹')
            }
        }),
        vscode.commands.registerCommand('unimap.moveToTargetFolder', async (entry?: MapEntry) => {
            try {
                const moved = await mapsView.executeMoveToTarget(entry)
                syncMoveSourceContext()
                if (moved) {
                    mapsView.refresh()
                    const where = parentDir(moved) === '' ? 'Vault 根目录' : `「${parentDir(moved)}」`
                    void vscode.window.showInformationMessage(`已移动到 ${where}：${baseName(moved)}`)
                } else if (!mapsView.hasMoveSource()) {
                    void vscode.window.showWarningMessage('尚未标记移动源：请先选中条目按 Ctrl+X / Cmd+X 标记')
                }
            } catch (err) {
                void vscode.window.showErrorMessage(`移动失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.cancelMove', () => {
            mapsView.cancelMove()
            syncMoveSourceContext()
        }),
        // 快捷入口收敛：quickOpenMap 为旧快捷键兼容别名，行为与 findMap 完全一致
        // （视图标题栏仅保留唯一的 unimap.findMap $(search) 按钮）
        vscode.commands.registerCommand('unimap.quickOpenMap', () => findMapDialog()),
        vscode.commands.registerCommand('unimap.findMap', () => findMapDialog()),
        vscode.commands.registerCommand('unimap.openAsText', async (resource?: vscode.Uri | MapEntry) => {
            const targetUri = resolveCommandTargetUri(resource)
            if (!targetUri) {
                void vscode.window.showWarningMessage('未找到要以纯文本打开的文件')
                return
            }
            // 从图形画布切到纯文本前，先刷盘并等待落盘完成，防止丢失未保存编辑
            const canvasEntry = findEditorEntryByUri(targetUri)
            if (canvasEntry && !await confirmCanvasSaves([canvasEntry])) return
            await vscode.commands.executeCommand('vscode.openWith', targetUri, 'default')
            const opened = vscode.window.activeTextEditor
            if (opened && opened.document.uri.toString() === targetUri.toString()) {
                const langId = /\.(mmd|mermaid)$/i.test(targetUri.path) ? 'mermaid' : 'unimap'
                if (opened.document.languageId !== langId) {
                    try {
                        await vscode.languages.setTextDocumentLanguage(opened.document, langId)
                    } catch {
                        // 容错
                    }
                }
            }
        }),
        vscode.commands.registerCommand('unimap.openAsMermaidPreview', async (resource?: vscode.Uri | MapEntry) => {
            const targetUri = resolveCommandTargetUri(resource)
            if (!targetUri) {
                void vscode.window.showWarningMessage('未找到要打开 Mermaid 源码双栏预览的文件')
                return
            }
            if (!/\.(mmd|mermaid)$/i.test(targetUri.path)) {
                void vscode.window.showWarningMessage('Mermaid 源码双栏预览仅支持 .mmd / .mermaid 文件')
                return
            }
            const saved = await saveDirtyDocumentForUri(targetUri)
            if (!saved) {
                void vscode.window.showWarningMessage('未能保存当前纯文本修改，已取消切入 Mermaid 双栏预览以避免丢失编辑。')
                return
            }
            await vscode.commands.executeCommand('vscode.openWith', targetUri, 'unimap.mermaidEditor')
        }),
        vscode.commands.registerCommand('unimap.openAsPlainText', async (resource?: vscode.Uri | MapEntry) => {
            const targetUri = resolveCommandTargetUri(resource)
            if (!targetUri) {
                void vscode.window.showWarningMessage('未找到要以原生纯文本打开的文件')
                return
            }
            const canvasEntry = findEditorEntryByUri(targetUri)
            if (canvasEntry && !await confirmCanvasSaves([canvasEntry])) return
            await vscode.commands.executeCommand('vscode.openWith', targetUri, 'default')
            const opened = vscode.window.activeTextEditor
            if (opened && opened.document.uri.toString() === targetUri.toString()) {
                const langId = /\.(mmd|mermaid)$/i.test(targetUri.path) ? 'mermaid' : 'unimap'
                if (opened.document.languageId !== langId) {
                    try {
                        await vscode.languages.setTextDocumentLanguage(opened.document, langId)
                    } catch {
                        // 容错
                    }
                }
            }
        }),
        vscode.commands.registerCommand('unimap.openAsMap', async (resource?: vscode.Uri | MapEntry) => {
            let targetUri: vscode.Uri | undefined
            if (resource instanceof vscode.Uri) {
                targetUri = resource
            } else if (resource && typeof resource === 'object' && 'path' in resource && resource.path) {
                targetUri = vaultUri(resource.path)
            }
            if (!targetUri && vscode.window.activeTextEditor) {
                const uri = vscode.window.activeTextEditor.document.uri
                if (uri.scheme === 'unimap-vault' || /\.(um|olook)$/i.test(uri.path)) targetUri = uri
            }
            if (!targetUri) {
                const tabUri = (vscode.window.tabGroups?.activeTabGroup?.activeTab?.input as { uri?: vscode.Uri } | undefined)?.uri
                if (tabUri && (tabUri.scheme === 'unimap-vault' || /\.(um|olook)$/i.test(tabUri.path))) targetUri = tabUri
            }
            if (!targetUri) {
                void vscode.window.showWarningMessage('未找到要进入导图模式的文件（请先聚焦 .um / .olook 导图文本编辑器）')
                return
            }
            if (!/\.(um|olook)$/i.test(targetUri.path)) {
                void vscode.window.showWarningMessage('UniMap 导图编辑器仅支持 .um / .olook 文件，.mmd / .mermaid 文件请使用 Mermaid 编辑器打开')
                return
            }
            // 切入图形画布前，若对应的纯文本 TextDocument 存在未保存修改，先安全落盘！
            const saved = await saveDirtyDocumentForUri(targetUri)
            if (!saved) {
                void vscode.window.showWarningMessage('未能保存当前纯文本修改，已取消切入导图模式以避免丢失编辑。')
                return
            }
            await vscode.commands.executeCommand('vscode.openWith', targetUri, 'unimap.editor')
        }),
        vscode.commands.registerCommand('unimap.openPanelView', () => {
            openPanel(context)
        }),
        vscode.commands.registerCommand('unimap.openExternalPanel', async () => {
            let entry = sidebarDisplayEntry()
            if (!entry) {
                entry = Array.from(webviewRegistry).find(e => e.mode === 'editor' || e.mode === 'panel') ?? null
            }
            if (!entry) {
                openPanel(context)
                entry = Array.from(webviewRegistry).find(e => e.mode === 'panel') ?? null
            }
            if (entry) {
                const col = vscode.window.tabGroups?.activeTabGroup?.viewColumn ?? vscode.ViewColumn.One
                entry.panel.reveal(col)
                if (entry.panel.active) setFocusedMapEntry(entry)
                setTimeout(() => {
                    if (sidebarDisplayEntry() === entry) handleSidebarAction('properties')
                }, 150)
            }
        }),
        vscode.commands.registerCommand('unimap.saveAndReload', async () => {
            const entries = Array.from(webviewRegistry)
            if (!hasPendingNodeTypeEdits() && !await confirmCanvasSaves(entries)) return
            if (hasPendingNodeTypeEdits()) {
                void vscode.window.showWarningMessage('节点类型编辑器仍有未保存的更改，请先保存或放弃草稿，再重载窗口。')
                return
            }
            if (webviewRegistry.size !== entries.length || entries.some(entry => !webviewRegistry.has(entry))) {
                void vscode.window.showWarningMessage('打开的画布有变动，请重新执行保存并重载。')
                return
            }
            await vscode.commands.executeCommand('workbench.action.reloadWindow')
        }),
        // 导出与导入全局命令
        vscode.commands.registerCommand('unimap.exportPng', () => handleSidebarAction('export-png')),
        vscode.commands.registerCommand('unimap.exportSvg', () => handleSidebarAction('export-svg')),
        vscode.commands.registerCommand('unimap.exportMarkdown', () => handleSidebarAction('export-md')),
        vscode.commands.registerCommand('unimap.exportJson', () => handleSidebarAction('export-json')),
        vscode.commands.registerCommand('unimap.exportXmind', () => handleSidebarAction('export-xmind')),
        vscode.commands.registerCommand('unimap.bakeProduct', () => handleSidebarAction('bake-product', { format: 'markdown' })),
        vscode.commands.registerCommand('unimap.importMap', async () => {
            const picked = await vscode.window.showOpenDialog({
                canSelectMany: false,
                openLabel: '导入到 Vault',
                filters: { '思维导图': ['um', 'olook', 'md', 'json', 'xmind', 'mm', 'opml', 'mmd', 'mermaid'] },
            })
            if (!picked?.length) return
            try {
                await importLocalFileToVault(picked[0])
            } catch (err) {
                void vscode.window.showErrorMessage(`导入失败: ${gatewayErrorMessage(err)}`)
            }
        }),
        vscode.commands.registerCommand('unimap.openBottomShelf', async () => {
            await vscode.commands.executeCommand('unimap.bottomShelf.focus')
        }),
        vscode.commands.registerCommand('unimap.splitNodeToFolder', () => handleSidebarAction('split-node-to-folder')),
        // 缓存栏原生命令体系
        vscode.commands.registerCommand('unimap.shelf.pasteChild', (slot?: number) => handleSidebarAction('shelf-paste-child', slot)),
        vscode.commands.registerCommand('unimap.shelf.pasteSibling', (slot?: number) => handleSidebarAction('shelf-paste-sibling', slot)),
        vscode.commands.registerCommand('unimap.shelf.replace', (slot?: number) => handleSidebarAction('shelf-replace', slot)),
        vscode.commands.registerCommand('unimap.shelf.releaseSlot', (slot?: number) => handleSidebarAction('shelf-release', slot)),
        vscode.commands.registerCommand('unimap.shelf.clearAll', () => handleSidebarAction('shelf-clear')),
        vscode.commands.registerCommand('unimap.shelf.prevSlot', () => handleSidebarAction('shelf-prev')),
        vscode.commands.registerCommand('unimap.shelf.nextSlot', () => handleSidebarAction('shelf-next')),
        vscode.commands.registerCommand('unimap.stageToActiveShelf', (item?: unknown) => {
            const target = sidebarDisplayEntry()
            if (!target) {
                void vscode.window.showInformationMessage('请先打开一篇 UniMap 思维导图后再暂存到缓存槽位')
                return
            }
            void target.panel.webview.postMessage({
                __onelookCommand: true,
                type: 'action',
                action: 'shelf-stage-external',
                payload: item,
            })
        }),
        onGatewayEvent(ev => {
            if (ev.type === 'vault-switched') {
                closeSharedTypePanel()
                void broadcastTypeCatalog()
            }
            if (ev.type === 'unidit.types.updated') {
                refreshSharedTypePanel()
                void broadcastTypeCatalog()
            }
            if (ev.type !== 'unidit.shelf.updated') return
            for (const entry of webviewRegistry) {
                void entry.panel.webview.postMessage({
                    type: 'unidit-shelf-updated',
                    payload: ev.payload,
                })
            }
        }),
        // 导图基础与 AST 导航命令体系
        vscode.commands.registerCommand('unimap.undo', () => handleSidebarAction('undo')),
        vscode.commands.registerCommand('unimap.redo', () => handleSidebarAction('redo')),
        vscode.commands.registerCommand('unimap.addChildNode', () => handleSidebarAction('add-child')),
        vscode.commands.registerCommand('unimap.addSiblingNode', () => handleSidebarAction('add-sibling')),
        vscode.commands.registerCommand('unimap.assignNodeType', () => handleSidebarAction('assign-node-type')),
        vscode.commands.registerCommand('unimap.untypeNode', () => handleSidebarAction('untype-node')),
        vscode.commands.registerCommand('unimap.toggleEmptyEdgeTypes', () => handleSidebarAction('toggle-empty-edge-types')),
        vscode.commands.registerCommand('unimap.editNodeTypes', openNodeTypesEditorCommand),
        vscode.commands.registerCommand('unimap.saveSharedType', saveActiveSharedType),
        vscode.commands.registerCommand('unimap.openNodeTypesConfig', () => openNodeTypesConfigCommand()),
        vscode.commands.registerCommand('unimap.projectFromUnidit', () => projectFromUniditCommand()),
        vscode.commands.registerCommand('unimap.extractToUnidit', () => extractToUniditCommand()),
        vscode.commands.registerCommand('unimap.deleteNode', () => handleSidebarAction('delete-node')),
        vscode.commands.registerCommand('unimap.editNode', () => handleSidebarAction('edit')),
        vscode.commands.registerCommand('unimap.navLeft', () => handleSidebarAction('layout:nav-parent')),
        vscode.commands.registerCommand('unimap.navRight', () => handleSidebarAction('layout:nav-child')),
        vscode.commands.registerCommand('unimap.navUp', () => handleSidebarAction('layout:nav-prev')),
        vscode.commands.registerCommand('unimap.navDown', () => handleSidebarAction('layout:nav-next')),
        vscode.commands.registerCommand('unimap.zoomIn', () => handleSidebarAction('zoom-in')),
        vscode.commands.registerCommand('unimap.zoomOut', () => handleSidebarAction('zoom-out')),
        vscode.commands.registerCommand('unimap.zoomReset', () => handleSidebarAction('zoom-reset')),
        // 侧边栏：工具栏 / 底部缓存栏
        vscode.window.registerWebviewViewProvider('unimap.toolbar', makeSidebarProvider(context, 'toolbar')),
        vscode.window.registerWebviewViewProvider('unimap.bottomShelf', makeSidebarProvider(context, 'shelf')),
        // 自定义文本编辑器：unimap-vault:/ 虚拟文档（内容经网关读写）
        vscode.window.registerCustomEditorProvider('unimap.editor', {
            resolveCustomTextEditor: (document, webviewPanel) => resolveEditor(context, document, webviewPanel),
        }, { webviewOptions: { retainContextWhenHidden: true } }),
        // .mmd Mermaid 实时编辑器（源码双栏预览，离线 mermaid.min.js 渲染）
        (() => {
            const provider = new MermaidEditorProvider(context.extensionUri)
            mermaidEditorProviderRef = provider
            return registerMermaidEditorProvider(context, provider)
        })(),
        // .um 纯文本编辑模式智能补全
        vscode.languages.registerCompletionItemProvider(
            'unimap',
            { provideCompletionItems: (document, position) => provideUnimapCompletions(document, position) },
            ':', '-',
        ),
        // VSCode 主题切换 / unimap.* 配置变化 → 实时推送 webview
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('workbench.colorTheme') || e.affectsConfiguration('unimap')) {
                broadcastHostEnv()
            }
            // 服务端地址或令牌切换 → 重建客户端、恢复事件订阅并全量刷新
            if (e.affectsConfiguration('unimap.serverUrl') || e.affectsConfiguration('unimap.serverToken')) {
                closeSharedTypePanel()
                resetGatewayClient()
                void refreshServerStatus(true)
                broadcastHostEnv()
                void broadcastTypeCatalog()
            }
        }),
        // 文本编辑器焦点切换 → 立即清零画布焦点上下文，并同步宿主模式（map/text/none）
        vscode.window.onDidChangeActiveTextEditor(editor => {
            if (editor) setFocusedMapEntry(null)
            syncHostModeFromWorkspace()
        }),
    )

    // 自动探测当前 VSCode 工作区是否存在 .union/unimap.usv 项目闭包，并监听工作区文件夹变化
    void syncWorkspaceClosure(mapsView)
    if (typeof vscode.workspace.onDidChangeWorkspaceFolders === 'function') {
        context.subscriptions.push(
            vscode.workspace.onDidChangeWorkspaceFolders(() => {
                void syncWorkspaceClosure(mapsView)
            }),
        )
    }

    // 监听原生 TextDocument 保存：同步通知同一文件的隐藏 unimap.editor 画布重载（消除同 CLIENT_ID 同步盲区）
    // 同时监听 `.umt` 节点类型配置文件保存，自动热重载并广播最新 typeCatalog 到所有打开的画布
    if (typeof vscode.workspace.onDidSaveTextDocument === 'function') {
        context.subscriptions.push(
            vscode.workspace.onDidSaveTextDocument(doc => {
                const savedName = doc.uri?.fsPath || doc.uri?.path || doc.fileName || ''
                if (/\.(umt|ud)$/i.test(savedName)) {
                    refreshSharedTypePanel()
                    void broadcastTypeCatalog()
                    void refreshNodeTypesEditorIfOpen(loadNodeTypesEditorState)
                    return
                }
                if (doc.uri.scheme === 'unimap-vault') {
                    const relPath = vaultPathOf(doc.uri)
                    if (relPath) notifyHostDocumentSaved(relPath, 'text', { isExternal: false })
                    return
                }
                if (doc.uri.scheme === 'file' && /\.(um|olook|mmd|mermaid)$/i.test(doc.uri.fsPath)) {
                    notifyHostDocumentSaved(doc.uri.fsPath, 'text', { isExternal: true })
                    // 若该本机文件位于当前 Vault 内，同样通知绑定了对应 vault 相对路径的画布
                    const hasInVaultEditor = Array.from(webviewRegistry).some(
                        e => e.mode === 'editor' && !e.ctx.externalFile,
                    )
                    if (hasInVaultEditor) {
                        void readVaultSummary().then(summary => {
                            const rel = path.relative(path.resolve(summary.vaultRoot), path.resolve(doc.uri.fsPath))
                            if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
                                notifyHostDocumentSaved(rel.split(path.sep).join('/'), 'text', { isExternal: false })
                            }
                        }).catch(() => { /* 离线忽略 */ })
                    }
                }
            }),
        )
    }

    // Pointer 只读预览文档提供器（unimap-pointer:/...）
    const pointerPreview = createPointerPreviewProvider()
    context.subscriptions.push(
        vscode.workspace.registerTextDocumentContentProvider('unimap-pointer', pointerPreview.provider),
        {
            dispose: () => {
                pointerPreview.dispose()
                pointerOutputChannel?.dispose()
                pointerOutputChannel = null
            },
        },
    )

    // 可写虚拟文件系统：unimap-vault:/（vault.readText / vault.writeText 远端直连，
    // 支撑 .um/.mmd 源码编辑与 CustomTextEditor 无缝打开）
    const vaultFs = createVaultFileSystemProvider()
    vaultFsNotifier = vaultFs.notifyFileChanged
    context.subscriptions.push(
        vscode.workspace.registerFileSystemProvider('unimap-vault', vaultFs.provider, { isCaseSensitive: true }),
        {
            dispose: () => {
                if (vaultFsNotifier === vaultFs.notifyFileChanged) vaultFsNotifier = null
                vaultFs.dispose()
            },
        },
    )

    // 监听 VSCode Tab 切换与焦点状态（切到任意非 unimap.editor 标签立即将 unimap.editorActive 置为 false）
    if (vscode.window.tabGroups) {
        context.subscriptions.push(
            vscode.window.tabGroups.onDidChangeTabs(syncActiveTab),
            vscode.window.tabGroups.onDidChangeTabGroups(syncActiveTab),
        )
    }
}

/** 统一解析文本/导图切换命令的目标 URI */
function resolveCommandTargetUri(resource?: vscode.Uri | MapEntry): vscode.Uri | undefined {
    if (resource instanceof vscode.Uri) return resource
    if (resource && typeof resource === 'object' && 'path' in resource && resource.path) {
        return vaultUri(resource.path)
    }
    const entryUri = (entry: WebviewEntry | null): vscode.Uri | undefined => {
        if (!entry || entry.ctx.initPayload.mode !== 'editor') return undefined
        if (entry.uri) return entry.uri
        if (entry.ctx.externalFile) return vscode.Uri.file(entry.ctx.externalFile)
        return entry.ctx.initPayload.file ? vaultUri(entry.ctx.initPayload.file) : undefined
    }
    const fromFocused = entryUri(sidebarDisplayEntry())
    if (fromFocused) return fromFocused
    if (vscode.window.activeTextEditor) {
        const uri = vscode.window.activeTextEditor.document.uri
        if (uri.scheme === 'unimap-vault' || /\.(um|olook|mmd|mermaid)$/i.test(uri.path)) return uri
    }
    const tabUri = (vscode.window.tabGroups?.activeTabGroup?.activeTab?.input as { uri?: vscode.Uri } | undefined)?.uri
    if (tabUri && (tabUri.scheme === 'unimap-vault' || /\.(um|olook|mmd|mermaid)$/i.test(tabUri.path))) return tabUri
    return undefined
}

/** 若目标 URI 对应的 TextDocument 已打开且有未保存修改，先安全落盘 */
async function saveDirtyDocumentForUri(uri: vscode.Uri): Promise<boolean> {
    const uriStr = uri.toString()
    let doc: vscode.TextDocument | undefined
    if (vscode.window.activeTextEditor?.document.uri.toString() === uriStr) {
        doc = vscode.window.activeTextEditor.document
    } else if (Array.isArray(vscode.workspace.textDocuments)) {
        doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uriStr)
    }
    if (!doc || !doc.isDirty) return true
    try {
        return await doc.save() && !doc.isDirty
    } catch {
        return false
    }
}

export function deactivate(): void {
    // 插件重载或更新注销前：广播指令驱动所有打开的导图 Webview 强制同步落盘
    for (const entry of webviewRegistry) {
        try {
            void entry.panel.webview.postMessage({ __onelookCommand: true, action: 'flush-save' })
        } catch {
            // ignore
        }
        cancelPendingFlush(entry)
    }
    webviewRegistry.clear()
    focusedMapEntry = null
    hostMode = 'none'
    hostTextFile = null
    vaultFsNotifier = null
    mermaidEditorProviderRef = null
    recentTextSaveNotified.clear()
}

// ---------- 可写虚拟文件系统 unimap-vault: ----------

/**
 * Vault FileSystemProvider：unimap-vault:/<vault相对路径> ↔ gatewayClient().vault.*。
 * - readFile / writeFile 走 vault.readText / vault.writeText（服务端 parseUmFile 校验 + 原子落盘）
 * - stat / readDirectory 走 vault.listEntries（缺失路径抛 FileNotFound，保证 openTextDocument / CustomEditor 无缝）
 * - onDidChangeFile：本端写入即时广播 + 网关远端事件（其他客户端写入/重命名/删除）联动
 */
function createVaultFileSystemProvider(): {
    provider: vscode.FileSystemProvider
    notifyFileChanged: (relPath: string) => void
    dispose: () => void
} {
    const changeEmitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>()
    const fireChanged = (relPath: string): void => {
        changeEmitter.fire([{ uri: vaultUri(relPath), type: vscode.FileChangeType.Changed }])
    }

    // 远端（其他客户端）vault 变更 → 广播为文件系统事件，驱动打开中的文本编辑器热重载
    const gatewaySubscription = onGatewayEvent(ev => {
        if (ev.type !== 'rpc' || !ev.ok || ev.ns !== 'vault') return
        if (ev.client === CLIENT_ID) return // 自写：同客户端由 notifyHostDocumentSaved 精准同步
        const file = ev.detail?.file ?? ev.detail?.path
        if (typeof file !== 'string' || !file) return
        if (/rename|move|splitToFolder|folderToMap/.test(ev.method)) {
            changeEmitter.fire([
                { uri: vaultUri(file), type: vscode.FileChangeType.Deleted },
                ...(/^splitToFolder|folderToMap$/.test(ev.method) ? [{ uri: vaultUri(parentDir(file) || '/'), type: vscode.FileChangeType.Changed }] : []),
            ])
        } else if (/delete/.test(ev.method)) {
            changeEmitter.fire([{ uri: vaultUri(file), type: vscode.FileChangeType.Deleted }])
        } else {
            fireChanged(file)
        }
    })

    const provider: vscode.FileSystemProvider = {
        onDidChangeFile: changeEmitter.event,
        watch(_uri) {
            // 变更统一经 onDidChangeFile 广播（远端事件 + 本端写入），无需按 URI 细分订阅
            return { dispose: () => { /* no-op */ } }
        },
        async stat(uri) {
            const relPath = vaultPathOf(uri)
            if (!relPath) {
                return { type: vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0 }
            }
            if (/\.(um|olook|mmd|mermaid)$/i.test(relPath)) {
                try {
                    const { text } = await gatewayClient().vault.readText({ file: relPath })
                    return { type: vscode.FileType.File, ctime: 0, mtime: Date.now(), size: Buffer.byteLength(text, 'utf8') }
                } catch {
                    throw vscode.FileSystemError.FileNotFound(uri)
                }
            }
            // 目录：listEntries 对缺失目录抛 NotFound
            try {
                await gatewayClient().vault.listEntries({ dir: relPath })
                return { type: vscode.FileType.Directory, ctime: 0, mtime: Date.now(), size: 0 }
            } catch {
                throw vscode.FileSystemError.FileNotFound(uri)
            }
        },
        async readDirectory(uri) {
            const relPath = vaultPathOf(uri)
            const entries = await gatewayClient().vault.listEntries({ dir: relPath })
            return entries.map(e => [baseName(e.path), e.kind === 'folder' ? vscode.FileType.Directory : vscode.FileType.File])
        },
        async readFile(uri) {
            const relPath = vaultPathOf(uri)
            const { text } = await gatewayClient().vault.readText({ file: relPath })
            return Buffer.from(text, 'utf8')
        },
        async writeFile(uri, content) {
            const relPath = vaultPathOf(uri)
            const text = Buffer.from(content).toString('utf8')
            await gatewayClient().vault.writeText({ file: relPath, text })
            fireChanged(relPath)
            // 主动通知同宿主内已打开且绑定该 relPath 的 unimap.editor 画布重载（消除同 CLIENT_ID 盲区）
            notifyHostDocumentSaved(relPath, 'text', { isExternal: false })
            mapsViewRef?.refresh()
        },
        async delete(uri) {
            const relPath = vaultPathOf(uri)
            if (/\.(um|olook|mmd|mermaid)$/i.test(relPath)) {
                await gatewayClient().vault.delete({ file: relPath })
            } else {
                await gatewayClient().vault.deleteFolder({ dir: relPath })
            }
            changeEmitter.fire([{ uri: vaultUri(relPath), type: vscode.FileChangeType.Deleted }])
            mapsViewRef?.refresh()
        },
        async rename(oldUri, newUri) {
            const from = vaultPathOf(oldUri)
            const to = vaultPathOf(newUri)
            // 新名原样透传（VSCode 资源管理器重命名已带扩展名）；无扩展名时补源文件扩展名
            const toBase = baseName(to)
            const fromExt = /\.(um|olook|mmd|mermaid)$/i.exec(from)?.[0] ?? ''
            const newName = /\.\w+$/.test(toBase) ? toBase : `${toBase}${fromExt}`
            if (!await confirmVaultMove(from)) throw new Error('无法确认文档已保存，已取消重命名')
            await gatewayClient().vault.renameEntry({ path: from, newName })
            changeEmitter.fire([
                { uri: oldUri, type: vscode.FileChangeType.Deleted },
                { uri: newUri, type: vscode.FileChangeType.Created },
            ])
            mapsViewRef?.refresh()
        },
        async createDirectory(uri) {
            const relPath = vaultPathOf(uri)
            try {
                await gatewayClient().vault.ensureFolder({ dir: relPath })
            } catch (err) {
                // 已存在视为幂等成功（VSCode 可能对父目录重复 createDirectory）
                if (!/已存在|EEXIST|conflict/i.test(gatewayErrorMessage(err))) throw err
            }
            changeEmitter.fire([{ uri: vaultUri(parentDir(relPath) || '/'), type: vscode.FileChangeType.Changed }])
            mapsViewRef?.refresh()
        },
    }
    return {
        provider,
        notifyFileChanged: fireChanged,
        dispose: () => {
            gatewaySubscription.dispose()
            changeEmitter.dispose()
        },
    }
}

function mountWebview(
    context: vscode.ExtensionContext,
    webviewPanel: vscode.WebviewPanel,
    ctx: WebviewCtx,
    mode: WebviewEntry['mode'],
    uri?: vscode.Uri,
): WebviewEntry {
    const mediaRoot = vscode.Uri.joinPath(context.extensionUri, 'media')
    webviewPanel.webview.options = {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(mediaRoot, 'webview')],
    }
    const entry: WebviewEntry = { panel: webviewPanel, ctx, mode, uri, instanceId: ++nextInstanceId, textInputActive: false }

    try {
        webviewPanel.webview.html = buildHtml(webviewPanel.webview, mediaRoot)
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        webviewPanel.webview.html = errorHtml(`webview 资源缺失：${message}。请先在仓库根目录执行 pnpm build:vscode`)
        return entry
    }

    webviewPanel.webview.onDidReceiveMessage((msg: Record<string, unknown> | undefined) => {
        if (!msg) return
        // 保留各画布各自的输入状态；延迟到达的后台消息不可改写当前快捷键上下文。
        if (msg.__onelookDraft === true) {
            if (!webviewRegistry.has(entry) || ctx.initPayload.mode !== 'editor') return
            try {
                ctx.recovery?.update(msg.document)
            } catch {
                recoveryWarning(ctx)
            }
            return
        }
        if (msg.type === 'edit-session-changed') {
            entry.textInputActive = Boolean(msg.active)
            if (focusedMapEntry === entry && webviewPanel.active) {
                void vscode.commands.executeCommand('setContext', 'unimap.textInputActive', entry.textInputActive)
            }
            return
        }
        if (msg.__onelookSidebarAction === true && typeof msg.action === 'string') {
            if (sidebarDisplayEntry() === entry) handleSidebarAction(msg.action, msg.payload)
            return
        }
        if (msg.__onelookFlush === true && typeof msg.requestId === 'string') {
            entry.pendingFlush?.get(msg.requestId)?.(msg.ok === true)
            return
        }
        if (msg.__onelookState === true) {
            const stateObj = msg.state as Record<string, unknown> | undefined
            if (stateObj && typeof stateObj.__hostAction === 'string') {
                if (sidebarDisplayEntry() === entry) handleSidebarAction(stateObj.__hostAction, stateObj.payload)
                return
            }
            entry.lastState = stateObj
            if (sidebarDisplayEntry() === entry) pushStateToSidebars()
            return
        }
        return handleRpc(webviewPanel.webview, msg as RpcRequest, ctx, entry)
    })
    webviewRegistry.add(entry)
    // 登记为远端侦听视图：由画布核对本地更改（vault 外本地文件不做远端侦听）
    const watchView: WatchView = {
        mode,
        file: ctx.initPayload.mode === 'editor' && !ctx.externalFile ? ctx.initPayload.file : null,
        label: ctx.initPayload.mode === 'editor' ? baseName(ctx.initPayload.file) : mode,
        postCommand: (action, payload) => {
            void webviewPanel.webview.postMessage({ __onelookCommand: true, action, payload })
        },
    }
    const watchViewDispose = watcher?.addView(watchView) ?? { dispose: () => { /* 侦听器未就绪 */ } }
    entry.watchView = watchView
    webviewPanel.onDidChangeViewState(ev => {
        const isActive = ev?.webviewPanel ? ev.webviewPanel.active : webviewPanel.active
        if (isActive) {
            setFocusedMapEntry(entry)
        } else if (focusedMapEntry === entry) {
            setFocusedMapEntry(null)
        }
    })
    if (webviewPanel.active) {
        setFocusedMapEntry(entry)
    }
    webviewPanel.onDidDispose(() => {
        cancelPendingFlush(entry)
        webviewRegistry.delete(entry)
        if (focusedMapEntry === entry || (hostMode === 'map' && !sidebarDisplayEntry())) syncActiveTab()
        watchViewDispose.dispose()
    })
    return entry
}

/** 侧边栏 WebviewView 工厂：toolbar / shelf 共用一个 bundle，按 view 注入类型 */
function makeSidebarProvider(context: vscode.ExtensionContext, view: 'toolbar' | 'shelf'): vscode.WebviewViewProvider {
    return {
        resolveWebviewView(webviewView): void {
            const mediaRoot = vscode.Uri.joinPath(context.extensionUri, 'media')
            webviewView.webview.options = {
                enableScripts: true,
                localResourceRoots: [vscode.Uri.joinPath(mediaRoot, 'webview')],
            }
            try {
                const webviewRoot = vscode.Uri.joinPath(mediaRoot, 'webview')
                const source = fs.readFileSync(path.join(webviewRoot.fsPath, 'sidebar.html'), 'utf8')
                webviewView.webview.html = buildSidebarHtml({
                    source,
                    cspSource: webviewView.webview.cspSource,
                    toUri: rel => webviewView.webview.asWebviewUri(vscode.Uri.joinPath(webviewRoot, rel)).toString(),
                    view,
                })
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err)
                webviewView.webview.html = errorHtml(`侧边栏资源缺失：${message}。请先在仓库根目录执行 pnpm build:vscode`)
                return
            }

            sidebarViews.set(webviewView, view)
            webviewView.onDidDispose(() => sidebarViews.delete(webviewView))
            webviewView.webview.onDidReceiveMessage((msg: Record<string, unknown> | undefined) => {
                if (!msg || msg.__onelookSidebarAction !== true) return
                const action = String(msg.action ?? '')
                const snapshot = sidebarSnapshot()
                if (action === 'sidebar-ready' || !snapshot.targetId || msg.targetId !== snapshot.targetId) {
                    void webviewView.webview.postMessage({ ...snapshot, view })
                    return
                }
                // 编辑模式切换：导图 ↔ 源码双栏预览（无需活跃 webview，宿主直接执行）
                if (action === 'open-as-text') return vscode.commands.executeCommand('unimap.openAsText')
                if (action === 'open-as-map') return vscode.commands.executeCommand('unimap.openAsMap')
                if (action === 'open-as-mermaid') return vscode.commands.executeCommand('unimap.openAsMermaidPreview')
                handleSidebarAction(action, msg.payload)
            })
            // 变为可见时回放最近状态
            webviewView.onDidChangeVisibility(() => {
                if (webviewView.visible) pushStateToSidebars()
            })
        },
    }
}

function openPanel(context: vscode.ExtensionContext): void {
    const targetCol = vscode.window.tabGroups?.activeTabGroup?.viewColumn ?? vscode.ViewColumn.One
    for (const entry of webviewRegistry) {
        if (entry.mode === 'panel') {
            entry.panel.reveal(targetCol)
            if (entry.panel.active) setFocusedMapEntry(entry)
            return
        }
    }

    const panel = vscode.window.createWebviewPanel('unimap', 'UniMap', targetCol, {
        retainContextWhenHidden: true,
        enableFindWidget: true,
    })
    mountWebview(context, panel, {
        allowedPaths: new Set(),
        initPayload: { mode: 'panel' },
    }, 'panel')
}

/** 编辑目标描述：vault 相对路径（网关远端读写）或 vault 外本地文件（fs 直读直写） */
interface EditorTarget {
    /** 编辑目标标识：vault 相对路径（inVault）或本机绝对路径（external） */
    file: string
    inVault: boolean
    external: boolean
    wrapper: unknown
    /** vault 网关读取失败原因（用于错误提示；wrapper 为 null） */
    readError?: unknown
}

/**
 * 编辑器 URI → 编辑目标解析：
 * - unimap-vault: 虚拟文档 → vault 相对路径，网关远端读写
 * - file: 本地 .um / .olook / .mmd / .mermaid：
 *   - 路径落在活跃服务端 Vault 根内 → 映射为 vault 相对路径，同样走网关（inVault: true）
 *   - vault 外部文件 → 本地 fs 直读（parseUmFile 支持 DSL / 纯 Mermaid / 旧版 JSON）
 */
async function resolveUriEditorTarget(uri: vscode.Uri): Promise<EditorTarget> {
    if (uri.scheme !== 'file') {
        const relPath = vaultPathOf(uri)
        let wrapper: unknown = null
        let readError: unknown
        try {
            wrapper = await readMap(relPath)
        } catch (err) {
            wrapper = null
            readError = err
        }
        return { file: relPath, inVault: true, external: false, wrapper, readError }
    }

    const localPath = uri.fsPath
    // 1) 服务端 Vault 根内：映射为 vault 相对路径走网关（服务端离线时降级为外部本地文件）
    try {
        const summary = await readVaultSummary()
        const rel = path.relative(path.resolve(summary.vaultRoot), path.resolve(localPath))
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && /\.(um|olook|mmd|mermaid)$/i.test(rel)) {
            const relPath = rel.split(path.sep).join('/')
            let wrapper: unknown = null
            let readError: unknown
            try {
                wrapper = await readMap(relPath)
            } catch (err) {
                wrapper = null
                readError = err
            }
            return { file: relPath, inVault: true, external: false, wrapper, readError }
        }
    } catch {
        // 服务端不可达：vault 外本地文件直读兜底
    }

    // 2) vault 外本地文件：本地 fs 直读（同时兼容纯 Mermaid / .um DSL / 旧版 JSON）
    let wrapper: unknown = null
    try {
        const raw = await fs.promises.readFile(localPath, 'utf8')
        wrapper = parseUmFile(raw, localPath)
    } catch {
        wrapper = null
    }
    return { file: localPath, inVault: false, external: true, wrapper }
}

async function resolveEditor(
    context: vscode.ExtensionContext,
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
): Promise<void> {
    const rawDocText = document.getText()
    const docPath = vaultPathOf(document.uri) || document.uri.path
    // 严格文件类型隔离：unimap.editor 仅服务 .um / .olook，.mmd / .mermaid 一律交由 unimap.mermaidEditor
    if (/\.(mmd|mermaid)$/i.test(docPath)) {
        const base = baseName(docPath)
        webviewPanel.dispose()
        void vscode.window.showWarningMessage(
            `UniMap：导图编辑器仅支持 .um / .olook 文件，「${base}」为 Mermaid 文件，已为你打开 Mermaid 源码双栏预览。`,
        )
        await vscode.commands.executeCommand('vscode.openWith', document.uri, 'unimap.mermaidEditor')
        return
    }
    if (mermaidMindmapCapability(rawDocText) === 'diagram') {
        const base = baseName(docPath)
        webviewPanel.dispose()
        void vscode.window.showWarningMessage(
            `UniMap：导图编辑器仅支持思维导图内容，「${base}」包含其他 Mermaid 图型，已为你以纯文本打开。`,
        )
        await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default')
        return
    }

    // 若 TextDocument 存在未保存脏缓冲且非空：优先落盘并解析脏缓冲作为真源，绝不丢用户未保存编辑！
    const wasDirty = document.isDirty === true
    let unsaved = wasDirty
    let dirtyWrapper: UmFile | null = null
    if (rawDocText.trim() && wasDirty) {
        try {
            dirtyWrapper = parseUmFile(rawDocText, document.uri.path || document.fileName)
        } catch {
            dirtyWrapper = null
        }
        try {
            if (dirtyWrapper) unsaved = !await document.save() || document.isDirty
        } catch {
            // 落盘失败时仍用内存脏缓冲装载画布，避免丢字
        }
    }

    if (wasDirty && !dirtyWrapper) {
        webviewPanel.dispose()
        void vscode.window.showWarningMessage('当前文本无法解析为导图，已保留文本编辑器中的更改。')
        await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default')
        return
    }
    const target = await resolveUriEditorTarget(document.uri)
    if (wasDirty && dirtyWrapper) {
        target.wrapper = dirtyWrapper
        target.readError = undefined
    }

    // 每个 CustomTextEditorPanel 忠实绑定自身 document.uri（彻底废弃单面板跨文件偷换 hack）
    const ctx: WebviewCtx = {
        allowedPaths: new Set(target.inVault ? [target.file] : []),
        initPayload: { mode: 'editor', file: target.file, inVault: target.inVault, document: target.wrapper, unsaved },
        externalFile: target.external ? target.file : undefined,
    }
    try {
        if (target.inVault && draftRoot) ctx.vaultScope = await currentVaultScope()
        const factory = draftFactory(target.external ? 'file' : 'vault', ctx.vaultScope)
        if (factory) ctx.recovery = new CanvasRecovery(factory, target.file)
    } catch {
        recoveryWarning(ctx)
    }
    mountWebview(context, webviewPanel, ctx, 'editor', document.uri)
}

// ---------- .um 纯文本编辑模式：智能自动补全 ----------

const UM_LAYOUT_MODES = ['mind', 'tree', 'fishbone', 'org'] as const
const UM_THEMES = ['light', 'dark', 'fresh'] as const
const UM_CONNECTION_STYLES = ['curve', 'straight', 'polyline'] as const
const UM_CODE_LANGUAGES = ['typescript', 'javascript', 'python', 'go', 'rust', 'sql', 'shell', 'json', 'yaml', 'markdown', 'c', 'cpp', 'java'] as const

const UM_LAYOUT_DOCS: Record<string, string> = {
    mind: '思维导图（左右辐射）',
    tree: '树形（单侧展开）',
    fishbone: '鱼骨图',
    org: '组织架构图',
}

const UM_THEME_DOCS: Record<string, string> = {
    light: '亮色主题',
    dark: '暗色主题',
    fresh: '清新主题',
}

const UM_CONNECTION_DOCS: Record<string, string> = {
    curve: '贝塞尔曲线',
    straight: '直线',
    polyline: '折线',
}

interface VaultRefCandidate {
    label: string
    detail: string
    insert: string
}

let vaultRefCache: { at: number; items: VaultRefCandidate[] } | null = null
const VAULT_REF_CACHE_MS = 5000

/** Vault 内导图清单（短 TTL 缓存，远端拉取）：::ref(unidataset://…) 的模糊建议来源 */
async function vaultRefCandidates(): Promise<VaultRefCandidate[]> {
    if (vaultRefCache && Date.now() - vaultRefCache.at < VAULT_REF_CACHE_MS) return vaultRefCache.items
    const items: VaultRefCandidate[] = []
    try {
        for (const file of await listMaps()) {
            const name = baseName(file).replace(/\.(um|olook)$/, '')
            if (!name) continue
            items.push({ label: name, detail: `导图 · ${file}`, insert: `unidataset://map/${encodeURIComponent(name)}` })
        }
    } catch {
        // 服务端不可用时跳过导图候选
    }
    vaultRefCache = { at: Date.now(), items }
    return items
}

function umCompletionItem(
    label: string,
    kind: vscode.CompletionItemKind,
    insert: string | vscode.SnippetString,
    detail: string,
    replaceLen: number,
    position: vscode.Position,
): vscode.CompletionItem {
    const item = new vscode.CompletionItem(label, kind)
    item.insertText = insert
    item.detail = detail
    if (replaceLen > 0) item.range = new vscode.Range(position.translate(0, -replaceLen), position)
    return item
}

/** .um 文本导图智能补全：:: 指令（含 ::ref vault 模糊建议）、frontmatter 模板与枚举值、root/mindmap 片段 */
async function provideUnimapCompletions(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.CompletionItem[]> {
    const lineText = document.lineAt(position.line).text
    const prefix = lineText.slice(0, position.character)
    const items: vscode.CompletionItem[] = []

    const directive = /(::)([a-zA-Z]*)$/.exec(prefix)
    if (directive) {
        const typed = directive[0].length
        items.push(umCompletionItem('::ref', vscode.CompletionItemKind.Function, new vscode.SnippetString('::ref(${1:unidataset://…})'), '::ref(<unidataset://…>) — 引用 Vault 内对象', typed, position))
        items.push(umCompletionItem('::code', vscode.CompletionItemKind.Function, new vscode.SnippetString(`::code(\${1|${UM_CODE_LANGUAGES.join(',')}|})`), '::code(<语言>) — 代码块视图', typed, position))
        items.push(umCompletionItem('::math', vscode.CompletionItemKind.Function, new vscode.SnippetString('::math(${1:E=mc^2})'), '::math(<LaTeX>) — 数学公式', typed, position))
        items.push(umCompletionItem('::style', vscode.CompletionItemKind.Function, new vscode.SnippetString('::style(color: ${1:#f59e0b}; background: ${2:#111827})'), '::style(<CSS>) — 节点样式', typed, position))
        items.push(umCompletionItem('::progress', vscode.CompletionItemKind.Function, new vscode.SnippetString('::progress(${1:60%})'), '::progress(<百分比>) — 节点进度条', typed, position))
        for (const cand of await vaultRefCandidates()) {
            const item = new vscode.CompletionItem(cand.label, vscode.CompletionItemKind.Reference)
            item.insertText = `::ref(${cand.insert})`
            item.detail = `::ref 引用 · ${cand.detail}`
            item.filterText = cand.label
            item.range = new vscode.Range(position.translate(0, -typed), position)
            items.push(item)
        }
        return items
    }

    const enumMatch = /^\s*(layout|theme|connection|connectionStyle)\s*:\s*([\w-]*)$/.exec(prefix)
    if (enumMatch) {
        const key = enumMatch[1]
        const typedValue = enumMatch[2].length
        const values: readonly string[] = key === 'layout' ? UM_LAYOUT_MODES : key === 'theme' ? UM_THEMES : UM_CONNECTION_STYLES
        const docs = key === 'layout' ? UM_LAYOUT_DOCS : key === 'theme' ? UM_THEME_DOCS : UM_CONNECTION_DOCS
        for (const value of values) {
            items.push(umCompletionItem(value, vscode.CompletionItemKind.EnumMember, value, docs[value] ?? value, typedValue, position))
        }
        return items
    }

    if (position.line === 0 && /^-{0,3}$/.test(prefix) && !document.getText().trimStart().startsWith('{')) {
        items.push(umCompletionItem(
            'UniMap frontmatter 模板',
            vscode.CompletionItemKind.Snippet,
            new vscode.SnippetString('---\nlayout: ${1|mind,tree,fishbone,org|}\ntheme: ${2|light,dark,fresh|}\nconnection: ${3|curve,straight,polyline|}\n---\n$0'),
            '--- layout: mind / theme: light / connection: curve ... ---',
            prefix.length,
            position,
        ))
    }

    const word = /([A-Za-z]*)$/.exec(prefix)?.[1] ?? ''
    if (word.length > 0) {
        const lower = word.toLowerCase()
        if ('root'.startsWith(lower)) {
            items.push(umCompletionItem('root((…))', vscode.CompletionItemKind.Snippet, new vscode.SnippetString('root(($1))'), 'root((中心主题)) — 根节点', word.length, position))
        }
        if ('mindmap'.startsWith(lower)) {
            items.push(umCompletionItem('mindmap', vscode.CompletionItemKind.Keyword, 'mindmap', '文本导图模式声明', word.length, position))
        }
    }
    return items
}

// ---------- editor 模式文件读写路由（vault 网关 / vault 外本地 fs） ----------

/** webview 请求的文件是否为该编辑上下文锁定的 vault 外本地文件 */
function isExternalEditorFile(ctx: WebviewCtx, file: string): boolean {
    if (!ctx.externalFile) return false
    try {
        return path.resolve(file) === path.resolve(ctx.externalFile)
    } catch {
        return false
    }
}

/** 读编辑目标文件：vault 外本地文件走本地 fs（兼容纯 Mermaid / DSL / 旧版 JSON），其余走网关远端 */
async function readEditorFile(ctx: WebviewCtx, file: string): Promise<unknown> {
    if (isExternalEditorFile(ctx, file)) {
        const raw = await fs.promises.readFile(ctx.externalFile!, 'utf8')
        return parseUmFile(raw, ctx.externalFile!)
    }
    return readMap(file)
}

/** 写编辑目标文件：vault 外本地文件按扩展名无损写回（.mmd/.mermaid 写纯 Mermaid，其余写 DSL），其余走网关远端 */
async function writeEditorFile(ctx: WebviewCtx, file: string, content: unknown): Promise<{ savedPath: string; isExternal: boolean }> {
    if (isExternalEditorFile(ctx, file)) {
        if (typeof content !== 'object' || content === null) throw new Error('非法文件内容')
        const wrapper = content as Partial<UmFile>
        const app = wrapper.app
        if (app !== 'OneLook' && app !== 'Unimap') throw new Error('非法文件内容：非 UniMap 包装')
        if (!wrapper.document || typeof wrapper.document !== 'object') throw new Error('非法文件内容：缺少 document')
        const localPath = ctx.externalFile!
        let text: string
        if (/\.(mmd|mermaid)$/i.test(localPath)) {
            if (isFlowDocument(wrapper.document)) {
                text = serializeFlowchartBody(wrapper.document)
            } else if (isMermaidDiagramDocument(wrapper.document)) {
                text = wrapper.document.dsl ? `${wrapper.document.dsl.replace(/\s+$/, '')}\n` : ''
            } else {
                text = serializePureMermaidMindmap(wrapper.document as MindMapDocument)
            }
        } else {
            text = serializeUmFile(wrapper.document, {
                app,
                version: wrapper.version,
                modified: wrapper.modified ?? Date.now(),
            })
        }
        await fs.promises.writeFile(localPath, text, 'utf8')
        return { savedPath: localPath, isExternal: true }
    }
    const savedPath = await writeMap(file, content)
    return { savedPath, isExternal: false }
}

/** vault 外本地文件的冲突副本路径：`<原名>.conflict-YYYYMMDD-HHmmss<扩展名>`（与 vault 内命名一致） */
function localConflictCopyPath(localPath: string): string {
    const ext = /\.(um|olook|mmd|mermaid)$/i.test(localPath) ? localPath.slice(localPath.lastIndexOf('.')) : ''
    const stem = ext ? localPath.slice(0, localPath.length - ext.length) : localPath
    const d = new Date()
    const p = (n: number): string => String(n).padStart(2, '0')
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
    let candidate = `${stem}.conflict-${stamp}${ext}`
    let n = 1
    while (fs.existsSync(candidate)) {
        candidate = `${stem}.conflict-${stamp}-${n}${ext}`
        n += 1
    }
    return candidate
}

async function handleRpc(webview: vscode.Webview, msg: RpcRequest, ctx: WebviewCtx, entry?: WebviewEntry): Promise<void> {
    if (!msg || msg.__onelookRpc !== true || typeof msg.id !== 'number') return

    const reply = (ok: boolean, result?: unknown, error?: string): void => {
        void webview.postMessage({ __onelookRpc: true, id: msg.id, ok, result, error })
    }

    try {
        if (ctx.vaultScope && (msg.op === 'read' || msg.op === 'write' || msg.op === 'writeCopy' || msg.op === 'delete')) {
            await checkVaultScope(ctx.vaultScope)
        }
        switch (msg.op) {
            case 'config': {
                if (ctx.externalFile) {
                    reply(true, { ok: true, vol: '本地文件', ...hostEnv() })
                    break
                }
                const summary = await pingVault().catch(() => null)
                reply(true, { ok: !!summary, vol: summary?.vaultName ?? '离线', ...hostEnv() })
                break
            }
            case 'init': {
                const typeCatalog = ctx.externalFile ? [] : (await uniditListTypes()).types
                let recovery
                if (ctx.initPayload.mode === 'editor' && ctx.recovery) {
                    try {
                        const previous = ctx.recovery.load()
                        if (previous && ctx.initPayload.unsaved) {
                            ctx.recovery = undefined
                            void vscode.window.showWarningMessage('同时发现未保存的文本和本机画布草稿。请先处理当前文本，再重新打开文件查看旧草稿。')
                        } else {
                            recovery = previous
                        }
                    } catch {
                        ctx.recovery = undefined
                        recoveryWarning(ctx)
                    }
                }
                reply(true, { ...ctx.initPayload, ...hostEnv(), typeCatalog, recovery })
                break
            }
            case 'list': {
                const files = await listMaps()
                reply(true, files)
                break
            }
            case 'read': {
                reply(true, await readEditorFile(ctx, String(msg.args?.file ?? '')))
                break
            }
            case 'write': {
                const written = await writeEditorFile(ctx, String(msg.args?.file ?? ''), msg.args?.content)
                if (ctx.initPayload.mode === 'editor' && msg.args?.file === ctx.initPayload.file) {
                    ctx.initPayload.document = msg.args.content
                    ctx.initPayload.unsaved = false
                    try {
                        ctx.recovery?.saved((msg.args.content as UmFile)?.document)
                    } catch {
                        recoveryWarning(ctx)
                    }
                }
                notifyHostDocumentSaved(written.savedPath, 'canvas', {
                    isExternal: written.isExternal,
                    sourceEntry: entry,
                })
                reply(true)
                break
            }
            case 'delete': {
                const file = String(msg.args?.file ?? '')
                if (isExternalEditorFile(ctx, file)) {
                    await fs.promises.rm(ctx.externalFile!, { force: true })
                } else {
                    await deleteMapRemote(file)
                }
                reply(true)
                break
            }
            case 'writeCopy': {
                const file = String(msg.args?.file ?? '')
                if (isExternalEditorFile(ctx, file)) {
                    const copy = localConflictCopyPath(ctx.externalFile!)
                    await fs.promises.writeFile(copy, JSON.stringify(msg.args?.content ?? {}, null, 2), 'utf8')
                    reply(true, copy)
                } else {
                    const copy = await writeMapCopy(file, msg.args?.content)
                    reply(true, copy)
                }
                break
            }
            case 'openDataset': {
                const category = normalizeDatasetCategory(msg.args?.category ?? msg.args?.kind)
                const id = String(msg.args?.id ?? '').trim()
                const name = String(msg.args?.name ?? id).trim() || id
                if (!category || !id) {
                    reply(false, undefined, '缺少数据集分类或 ID')
                    break
                }
                try {
                    await vscode.commands.executeCommand('unidataset.openDataset', { category, id, name })
                    reply(true)
                } catch {
                    reply(false, undefined, '未检测到 Unidataset 扩展（请安装/启用 Unidataset 后打开数据集标签页）')
                }
                break
            }
            case 'algorithm.query': {
                if (ctx.vaultScope) await checkVaultScope(ctx.vaultScope)
                reply(true, await gatewayClient().call('algorithm', 'query', msg.args))
                break
            }
            case 'datasetList': {
                const category = normalizeDatasetCategory(msg.args?.category)
                if (!category) throw new Error(`未知数据集分类: ${String(msg.args?.category ?? '')}`)
                reply(true, await listDatasets(category))
                break
            }
            case 'datasetRead': {
                const category = normalizeDatasetCategory(msg.args?.category)
                if (!category) throw new Error(`未知数据集分类: ${String(msg.args?.category ?? '')}`)
                const id = String(msg.args?.id ?? '').trim()
                if (!id) throw new Error('缺少数据集 ID')
                reply(true, await readDataset(category, id))
                break
            }
            case 'datasetSave': {
                const category = normalizeDatasetCategory(msg.args?.category)
                if (!category) throw new Error(`未知数据集分类: ${String(msg.args?.category ?? '')}`)
                const id = String(msg.args?.id ?? '').trim()
                if (!id) throw new Error('缺少数据集 ID')
                reply(true, await saveDataset(category, id, msg.args?.data))
                break
            }
            case 'datasetDelete': {
                const category = normalizeDatasetCategory(msg.args?.category)
                if (!category) throw new Error(`未知数据集分类: ${String(msg.args?.category ?? '')}`)
                const id = String(msg.args?.id ?? '').trim()
                if (!id) throw new Error('缺少数据集 ID')
                reply(true, await deleteDataset(category, id))
                break
            }
            case 'openSourceFile': {
                // CodeBlock View 一键定位：源码文件位于本机工作区时打开并选中行区间（只读）
                const relPath = String(msg.args?.path ?? '')
                const startLine = Math.max(1, parseInt(String(msg.args?.startLine ?? '1'), 10) || 1)
                const endLine = Math.max(startLine, parseInt(String(msg.args?.endLine ?? String(startLine)), 10) || startLine)
                const localUri = vscode.Uri.file(path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '', relPath))
                try {
                    const doc = await vscode.workspace.openTextDocument(localUri)
                    const lastLine = doc.lineAt(Math.min(endLine - 1, doc.lineCount - 1))
                    await vscode.window.showTextDocument(doc, {
                        selection: new vscode.Range(startLine - 1, 0, Math.min(endLine - 1, doc.lineCount - 1), lastLine.text.length),
                    })
                    reply(true)
                } catch {
                    throw new Error('源文件不在本机工作区（薄客户端模式下源码位于服务端）')
                }
                break
            }
            case 'codeSliceRead': {
                // CodeBlock View 刷新：只读重读服务端 vault 内源文件切片
                const relPath = String(msg.args?.path ?? '')
                const startLine = Math.max(1, parseInt(String(msg.args?.startLine ?? '1'), 10) || 1)
                const endLine = Math.max(startLine, parseInt(String(msg.args?.endLine ?? String(startLine)), 10) || startLine)
                const slice = await gatewayClient().vault.readSourceSlice({ path: relPath, startLine, endLine })
                reply(true, slice)
                break
            }
            case 'unikeysRead': {
                const projectFile = projectUnikeysPath()
                const globalFile = globalUnikeysPath()
                const project = readUnikeysFile(projectFile)
                const global = readUnikeysFile(globalFile)
                reply(true, {
                    global: parseMaybeJson(global.text),
                    project: parseMaybeJson(project.text),
                    paths: { global: globalFile, project: projectFile },
                })
                break
            }
            case 'unikeysWrite': {
                const scope = msg.args?.scope === 'global' ? 'global' : 'project'
                const content = typeof msg.args?.content === 'string' ? msg.args.content : ''
                if (!content.trim()) throw new Error('缺少配置内容')
                JSON.parse(content)
                const file = scope === 'global' ? globalUnikeysPath() : projectUnikeysPath()
                writeUnikeysFile(file, content)
                reply(true, { file })
                break
            }
            case 'splitNodeToFolder': {
                const node = msg.args?.node as { id?: string } | undefined
                if (!node || typeof node !== 'object' || !node.id) throw new Error('缺少节点数据')
                const currentDocFile = ctx.initPayload.mode === 'editor' ? ctx.initPayload.file : undefined
                const targetParentDir = currentDocFile ? parentDir(currentDocFile) : ''
                const res = await splitMapNodeToFolder(currentDocFile ?? '', node.id, targetParentDir || undefined)
                mapsViewRef?.refresh()
                void vscode.window.showInformationMessage(`子树已成功拆分为独立文件夹「${baseName(res.folderPath)}」（共 ${res.createdFiles.length} 篇导图）`)
                reply(true, res)
                break
            }
            case 'pointer.project': {
                const idOrAlias = String(msg.args?.idOrAlias ?? '').trim()
                if (!idOrAlias) throw new Error('缺少 Pointer ID 或别名')
                const projection = typeof msg.args?.projection === 'string'
                    ? (msg.args.projection as PolymorphicProjection)
                    : undefined
                const params = msg.args?.params && typeof msg.args.params === 'object' && !Array.isArray(msg.args.params)
                    ? (msg.args.params as Record<string, unknown>)
                    : undefined
                reply(true, await projectPointer(idOrAlias, projection, params))
                break
            }
            case 'pointer.listProjections': {
                const idOrAlias = String(msg.args?.idOrAlias ?? '').trim()
                if (!idOrAlias) throw new Error('缺少 Pointer ID 或别名')
                reply(true, await listPointerProjections(idOrAlias))
                break
            }
            case 'product.info': {
                reply(true, await getProductInfo())
                break
            }
            case 'product.bake': {
                const args = msg.args
                if (!args || typeof args !== 'object' || typeof args.targetType !== 'string') {
                    throw new Error('缺少 product.bake 参数 targetType')
                }
                reply(true, await bakeProduct(args as unknown as ProductBakeInput))
                break
            }
            case 'unidit.listBindings': {
                const filter = msg.args && typeof msg.args === 'object' && !Array.isArray(msg.args)
                    ? (msg.args as UniditListBindingsFilter)
                    : undefined
                reply(true, await uniditListBindings(filter))
                break
            }
            case 'unidit.listClusters': {
                reply(true, await uniditListClusters())
                break
            }
            case 'unidit.propagateUnimap': {
                const input = msg.args && typeof msg.args === 'object' && !Array.isArray(msg.args)
                    ? (msg.args as UniditPropagateUnimapInput)
                    : undefined
                reply(true, await uniditPropagateUnimap(input))
                break
            }
            case 'unidit.updatePolicy': {
                const bindingId = String(msg.args?.bindingId ?? '').trim()
                const policy = String(msg.args?.policy ?? '').trim() as UniditBindingPolicy
                if (!bindingId || !policy) {
                    throw new Error('缺少 unidit.updatePolicy 参数 bindingId 或 policy')
                }
                reply(true, await uniditUpdatePolicy({ bindingId, policy }))
                break
            }
            case 'unidit.checkStale': {
                const input = msg.args && typeof msg.args === 'object' && !Array.isArray(msg.args)
                    ? (msg.args as UniditCheckStaleInput)
                    : undefined
                reply(true, await uniditCheckStale(input))
                break
            }
            case 'unidit.sync': {
                const input = msg.args && typeof msg.args === 'object' && !Array.isArray(msg.args)
                    ? (msg.args as UniditSyncInput)
                    : undefined
                reply(true, await uniditSync(input))
                break
            }
            case 'unidit.detach': {
                const bindingId = String(msg.args?.bindingId ?? '').trim()
                if (!bindingId) {
                    throw new Error('缺少 unidit.detach 参数 bindingId')
                }
                const input: UniditDetachInput = {
                    bindingId,
                    ...(typeof msg.args?.stripSlotMarkers === 'boolean'
                        ? { stripSlotMarkers: msg.args.stripSlotMarkers }
                        : {}),
                }
                reply(true, await uniditDetach(input))
                break
            }
            case 'unidit.listShelf': {
                const input = msg.args && typeof msg.args === 'object' && !Array.isArray(msg.args)
                    ? (msg.args as UniditListShelfInput)
                    : undefined
                reply(true, await uniditListShelf(input))
                break
            }
            case 'unidit.stageShelf': {
                const args = msg.args
                const kind = String(args?.kind ?? '').trim()
                const label = String(args?.label ?? '').trim()
                if (!kind || !label) {
                    throw new Error('缺少 unidit.stageShelf 参数 kind 或 label')
                }
                reply(true, await uniditStageShelf(args as unknown as UniditStageShelfInput))
                break
            }
            case 'unidit.pinShelf': {
                const id = String(msg.args?.id ?? '').trim()
                if (!id) {
                    throw new Error('缺少 unidit.pinShelf 参数 id')
                }
                reply(true, await uniditPinShelf({
                    id,
                    ...(typeof msg.args?.pinned === 'boolean' ? { pinned: msg.args.pinned } : {}),
                }))
                break
            }
            case 'unidit.removeShelf': {
                const id = String(msg.args?.id ?? '').trim()
                if (!id) {
                    throw new Error('缺少 unidit.removeShelf 参数 id')
                }
                reply(true, await uniditRemoveShelf({ id }))
                break
            }
            case 'unidit.clearShelf': {
                const input = msg.args && typeof msg.args === 'object' && !Array.isArray(msg.args)
                    ? (msg.args as UniditClearShelfInput)
                    : undefined
                reply(true, await uniditClearShelf(input))
                break
            }
            case 'unidit.types.list': {
                reply(true, await uniditListTypes())
                break
            }
            default:
                reply(false, undefined, `未知操作: ${String(msg.op)}`)
        }
    } catch (err) {
        reply(false, undefined, gatewayErrorMessage(err))
    }
}

function buildHtml(webview: vscode.Webview, mediaRoot: vscode.Uri): string {
    const webviewRoot = vscode.Uri.joinPath(mediaRoot, 'webview')
    const source = fs.readFileSync(path.join(webviewRoot.fsPath, 'index.html'), 'utf8')
    return buildWebviewHtml({
        source,
        cspSource: webview.cspSource,
        toUri: rel => webview.asWebviewUri(vscode.Uri.joinPath(webviewRoot, rel)).toString(),
    })
}

function errorHtml(message: string): string {
    const escaped = message.replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch] ?? ch))
    return `<!DOCTYPE html><html><body style="font-family: sans-serif; padding: 2em; color: var(--vscode-errorForeground)">
      <h3>UniMap 无法启动</h3><p>${escaped}</p></body></html>`
}
