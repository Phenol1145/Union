import * as crypto from 'crypto'
import * as os from 'os'
import * as path from 'path'
import * as vscode from 'vscode'
import {
    CATEGORY_CONFIG,
    LEGACY_BUCKET_CATEGORIES,
    isDatasetCategory,
    loadDataset,
    loadDatasetFromApi,
    newDatasetPayload,
    saveDataset,
    type DatasetCategory,
} from './datasetsView'
import { gatewayClient, gatewayErrorMessage } from '../gateway'
import { buildEditorHtml, editorKindOf } from './editorHtml'
import { notifyDynamicsExternalChange, openDynamicsView } from './dynamicsView'
import {
    createXlsxFromTable,
    formatLiveTableDirective,
    formatTableProtocolUri,
    tableDatasetToSheetMatrix,
} from './xlsxExport'

/**
 * 数据集自定义编辑器（unistorage-dataset:/ 虚拟文档宿主）
 *
 * - unistorage.dataset-editor 自定义文本编辑器承载 unistorage-dataset:/<category>/<name>.unistorage-dataset?id=<id>
 * - tables  → 全高多维表格编辑器（键盘双模式状态机；动力学洞察已独立为 dynamicsView）
 * - literature → 文献元数据 + 摘录/上下文卡片编辑器（含「从 Zotero 同步文献库」→ dataset.syncZotero）
 * - graphs  → 干净固定列表格数据库编辑器（节点表/边表/类型定义）；
 *   顶栏「动力学模拟」→ open-dynamics → 独立 Dynamics Simulation View
 * - 其余分类 → JSON 结构化编辑（pretty print + 保存前校验）
 * - 全部读写经 gateway dataset.* 命名空间直连 KernelDatasetStore（kernels.db）：
 *   打开/刷新优先 O(1) `dataset.read`（旧版服务端回退 `dataset.list`）；
 *   跨客户端 WS 广播经 notifyExternalChange 驱动热刷新
 * - Webview 生成见 editorHtml.ts / dynamicsHtml.ts（Unimap 交互引擎的纯 DOM 移植）
 */

export const DATASET_EDITOR_VIEW_TYPE = 'unistorage.dataset-editor'

// ---------- 自动同步配置（unistorage.autoSync / unistorage.autoSyncDelayMs） ----------

export interface AutoSyncConfig {
    autoSync: boolean
    autoSyncDelayMs: number
}

/** 读取自动同步配置（delay 钳制 150..10000，默认 500；autoSync 默认开） */
export function readAutoSyncConfig(): AutoSyncConfig {
    const cfg = vscode.workspace.getConfiguration('unistorage')
    const legacy = vscode.workspace.getConfiguration('unidataset')
    const read = <T>(key: string): T | undefined => {
        const own = cfg.inspect<T>(key)
        return own?.workspaceFolderValue ?? own?.workspaceValue ?? own?.globalValue ??
            legacy.get<T>(key) ?? cfg.get<T>(key)
    }
    const rawDelay = read<number>('autoSyncDelayMs')
    const delay = typeof rawDelay === 'number' && Number.isFinite(rawDelay)
        ? Math.max(150, Math.min(10000, rawDelay))
        : 500
    return { autoSync: read<boolean>('autoSync') !== false, autoSyncDelayMs: delay }
}

/** unistorage.autoSync / unistorage.autoSyncDelayMs 变更 → 广播到所有打开中的编辑器会话 */
export function broadcastAutoSyncConfig(): void {
    const cfg = readAutoSyncConfig()
    for (const session of sessions) {
        void session.panel.webview.postMessage({ type: 'config', ...cfg })
    }
}

// ---------- URI 模型：unistorage-dataset:/<category>/<name>.unistorage-dataset?id=<id> ----------

export interface DatasetUriInfo {
    category: DatasetCategory
    id: string
    name: string
}

export function parseDatasetUri(uri: vscode.Uri): DatasetUriInfo {
    const id = uri.query ? new URLSearchParams(uri.query.replace(/^\?/, '')).get('id') : null
    const segments = uri.path.split('/').filter(Boolean)
    const rawCategory = decodeURIComponent(segments[0] ?? '')
    const category: DatasetCategory = isDatasetCategory(rawCategory) ? rawCategory : 'tables'
    const rawName = decodeURIComponent(segments.slice(1).join('/') || '数据集')
    const name = rawName.replace(/\.(?:unidataset|unistorage-dataset)$/, '')
    return { category, id: id ?? '', name }
}

/** 在自定义编辑器标签页中打开数据集（路径以 .unistorage-dataset 结尾以命中 customEditors filenamePattern 选择器） */
export async function openDatasetEditor(category: DatasetCategory, id: string, name: string): Promise<void> {
    const uri = vscode.Uri.parse(
        `unistorage-dataset:/${category}/${encodeURIComponent(name)}.unistorage-dataset?id=${encodeURIComponent(id)}`,
    )
    await vscode.commands.executeCommand('vscode.openWith', uri, DATASET_EDITOR_VIEW_TYPE)
}

/** 虚拟文档内容（unistorage-dataset:/ scheme 的 TextDocumentContentProvider） */
export async function provideDatasetDocument(uri: vscode.Uri): Promise<string> {
    const { category, id } = parseDatasetUri(uri)
    if (!id) return '{}'
    try {
        const data = await loadDataset(category, id)
        return JSON.stringify(data ?? {}, null, 2)
    } catch {
        return '{}'
    }
}

// ---------- 编辑器会话注册表（跨客户端 WS 实时刷新的联动目标） ----------

interface EditorSession {
    category: DatasetCategory
    id: string
    name: string
    panel: vscode.WebviewPanel
    dirty: boolean
    binding?: {elements: {rowId:string;columnId:string;elementId:string}[]} | null
}

async function readEditor(session: EditorSession) {
    const data = await loadDatasetFromApi(gatewayClient().dataset, session.category, session.id, session.category === 'tables')
    if (session.category === 'tables') {
        session.binding = data?.tensorBinding as EditorSession['binding']
        if (data) delete data.tensorBinding
    }
    return data
}

function copyCell(session: EditorSession, row: unknown, column: unknown) {
    if (session.category !== 'tables' || !session.id || typeof row !== 'string' || !row.trim() ||
        typeof column !== 'string' || !column.trim()) return
    const element = session.binding?.elements.find(cell => cell.rowId === row && cell.columnId === column)
    if (session.binding !== undefined && !element) {
        void vscode.window.showWarningMessage('该单元格尚未保存或引用已失效，请先保存并检查来源。')
        return
    }
    const uri = 'unidataset://tables/' + encodeURIComponent(session.id) + '#cell=' +
        encodeURIComponent(row) + ':' + encodeURIComponent(column) +
        (element ? '&element=' + encodeURIComponent(element.elementId) : '')
    void vscode.env.clipboard.writeText(uri).then(undefined, () => vscode.window.showErrorMessage('复制单元格引用失败'))
}

const sessions = new Set<EditorSession>()
let activeSession: EditorSession | null = null

/** 数据集经编辑器发生落库变更（保存 / Zotero 同步）→ 通知侧边栏树刷新 */
let mutationListener: (() => void) | null = null

export function setDatasetMutationListener(fn: (() => void) | null): void {
    mutationListener = fn
}

/**
 * 通知打开中的编辑器：远端数据集被其他客户端变更/删除。
 * - changed + 本地洁净 → 宿主拉取最新载荷并静默热重载
 * - changed + 本地脏   → 通知 webview 弹出冲突横幅（保留本地 / 重载远端）
 * - deleted           → 通知 webview 提示已被删除
 */
export function notifyExternalChange(
    category: DatasetCategory | null,
    id: string | null,
    kind: 'changed' | 'deleted',
): void {
    for (const session of Array.from(sessions)) {
        if (category && session.category !== category) continue
        if (id && session.id !== id) continue
        if (kind === 'deleted') {
            void session.panel.webview.postMessage({ type: 'external-change', kind: 'deleted' })
            continue
        }
        if (session.dirty) {
            void session.panel.webview.postMessage({ type: 'external-change', kind: 'changed' })
        } else {
            void (async () => {
                try {
                    const fresh = await readEditor(session)
                    if (!fresh) {
                        void session.panel.webview.postMessage({ type: 'external-change', kind: 'deleted' })
                        return
                    }
                    void session.panel.webview.postMessage({ type: 'external-change', kind: 'changed', data: fresh })
                } catch {
                    // 服务端瞬时不可达：保持现状，等下一次广播
                }
            })()
        }
    }
}

/** unistorage.saveDatasetItem 命令入口：请求当前激活的编辑器会话保存 */
export function requestActiveEditorSave(): boolean {
    if (!activeSession) return false
    void activeSession.panel.webview.postMessage({ type: 'request-save' })
    return true
}

/** unistorage.reloadDatasetItem 命令入口：请求当前激活的编辑器会话静默重载远端 */
export function requestActiveEditorReload(): boolean {
    if (!activeSession) return false
    void reloadSession(activeSession)
    return true
}

/** 从远端拉取最新载荷并热重载会话（删除 → deleted 横幅；失败 → 错误横幅） */
async function reloadSession(session: EditorSession): Promise<void> {
    try {
        const fresh = session.id ? await readEditor(session) : undefined
        if (!fresh) {
            void session.panel.webview.postMessage({ type: 'external-change', kind: 'deleted' })
            return
        }
        session.dirty = false
        void session.panel.webview.postMessage({ type: 'external-change', kind: 'changed', data: fresh })
    } catch (err) {
        void session.panel.webview.postMessage({
            type: 'external-change',
            kind: 'changed',
            error: gatewayErrorMessage(err),
        })
    }
}

// ---------- unistorage.activeKind 上下文键（命令面板可见性门控） ----------

/** 会话形态 → unistorage.activeKind 取值（json 回退归入 other） */
function activeKindOf(category: DatasetCategory): 'table' | 'graph' | 'literature' | 'other' {
    const kind = editorKindOf(category)
    return kind === 'json' ? 'other' : kind
}

/**
 * 同步 unistorage.activeKind 上下文键：unistorage.dataset-editor 标签页激活时给出
 * 'table' | 'graph' | 'literature' | 'other'，切走 / 关闭 / 未打开时清空 ''。
 * 由 onDidChangeViewState / ready / onDidDispose / tabGroups.onDidChangeTabs /
 * onDidChangeActiveTextEditor 共同驱动，保证上下文键绝不残留脏值。
 */
export function syncActiveEditorKind(): void {
    const session = Array.from(sessions).find(s => s.panel.active)
    activeSession = session ?? null
    void vscode.commands.executeCommand('setContext', 'unistorage.activeKind', session ? activeKindOf(session.category) : '')
}

/** 当前激活会话若为 GraphDataset 编辑器 → {id,name}（unistorage.openDynamics 无参调用时直达复用） */
export function getActiveGraphSession(): { id: string; name: string } | null {
    if (!activeSession) return null
    return editorKindOf(activeSession.category) === 'graph'
        ? { id: activeSession.id, name: activeSession.name }
        : null
}

/** 当前激活的数据集编辑器会话（供 Pointer 解构命令与 UniOffice 导出命令复用） */
export function getActiveDatasetSession(): { category: DatasetCategory; id: string; name: string } | null {
    if (!activeSession || !activeSession.id) return null
    return {
        category: activeSession.category,
        id: activeSession.id,
        name: activeSession.name,
    }
}

/** 复制 TableDB 的 UniOffice 活块引用指令（:::live-table），并附带仅复制 URI 选项 */
export async function copyTableLiveRef(id: string, name?: string): Promise<void> {
    const uri = formatTableProtocolUri(id)
    const directive = formatLiveTableDirective(id, name)
    await vscode.env.clipboard.writeText(directive)
    const action = await vscode.window.showInformationMessage(
        `UniData：已复制 UniOffice 活块引用（${uri}）。`,
        '仅复制协议 URI',
    )
    if (action === '仅复制协议 URI') {
        await vscode.env.clipboard.writeText(uri)
    }
}

/** 将 TableDB 数据集导出为标准 .xlsx 电子表格（优先默认落盘 productRoot，支持在 UniOffice 中直接打开） */
export async function exportTableDatasetToXlsx(
    category: DatasetCategory,
    id: string,
    name: string,
    inlineData?: Record<string, unknown>,
): Promise<void> {
    const dataset = inlineData ?? (await loadDataset(category, id))
    if (!dataset) {
        void vscode.window.showWarningMessage(`UniData：未找到数据表「${name || id}」。`)
        return
    }
    const { sheetName, rows } = tableDatasetToSheetMatrix(dataset, name || id)
    const xlsxBytes = createXlsxFromTable(sheetName, rows)

    let defaultDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir()
    try {
        const info = await gatewayClient().vault.info()
        if (info.productRoot) defaultDir = info.productRoot
        else if (info.workspaceRoot) defaultDir = info.workspaceRoot
        else if (info.root) defaultDir = info.root
    } catch {
        // 服务端离线时回退本地工作区或用户目录
    }

    const safeFileBase = (sheetName || id || 'table')
        .replace(/[/\\:*?"<>|]/g, '_')
        .trim() || 'table'
    const defaultUri = vscode.Uri.file(path.join(defaultDir, `${safeFileBase}.xlsx`))

    const targetUri = await vscode.window.showSaveDialog({
        defaultUri,
        filters: { 'UniOffice 电子表格 (.xlsx)': ['xlsx'] },
        saveLabel: '导出至 UniOffice (.xlsx)',
    })
    if (!targetUri) return

    await vscode.workspace.fs.writeFile(targetUri, xlsxBytes)
    const fileName = path.basename(targetUri.fsPath)
    const action = await vscode.window.showInformationMessage(
        `UniData：已导出 UniOffice 表格「${fileName}」（${rows.length} 行）。`,
        '在 UniOffice 中打开',
        '复制活块引用',
    )
    if (action === '在 UniOffice 中打开') {
        await vscode.commands.executeCommand('vscode.open', targetUri)
    } else if (action === '复制活块引用') {
        await copyTableLiveRef(id, sheetName)
    }
}

// ---------- 自定义编辑器 Provider ----------

export class DatasetEditorProvider implements vscode.CustomTextEditorProvider {
    public async resolveCustomTextEditor(
        document: vscode.TextDocument,
        webviewPanel: vscode.WebviewPanel,
        _token: vscode.CancellationToken,
    ): Promise<void> {
        const info = parseDatasetUri(document.uri)
        const session: EditorSession = {
            category: info.category,
            id: info.id,
            name: info.name,
            panel: webviewPanel,
            dirty: false,
        }

        webviewPanel.webview.options = { enableScripts: true }

        webviewPanel.onDidChangeViewState(() => {
            if (webviewPanel.active) activeSession = session
            else if (activeSession === session) activeSession = null
            syncActiveEditorKind()
        })

        webviewPanel.webview.onDidReceiveMessage((msg: Record<string, unknown> | undefined) => {
            if (!msg || typeof msg !== 'object') return
            switch (String(msg.type)) {
                case 'ready':
                    activeSession = session
                    syncActiveEditorKind()
                    void this.initSession(session)
                    break
                case 'dirty':
                    session.dirty = msg.value === true
                    break
                case 'save':
                    void this.handleSave(session, msg)
                    break
                case 'reload':
                    void reloadSession(session)
                    break
                case 'sync-zotero':
                    void this.handleSyncZotero(session)
                    break
                case 'open-dynamics':
                    if (session.category === 'graphs') {
                        void openDynamicsView(session.id, session.name)
                    }
                    break
                case 'copy-cell-ref':
                    copyCell(session, msg.rowId, msg.colId)
                    break
                case 'copy-live-ref':
                    void copyTableLiveRef(
                        String(msg.id || session.id),
                        String(msg.name || session.name),
                    )
                    break
                case 'export-xlsx':
                    void exportTableDatasetToXlsx(
                        session.category,
                        String(msg.id || session.id),
                        String(msg.name || session.name),
                        msg.data && typeof msg.data === 'object' ? (msg.data as Record<string, unknown>) : undefined,
                    ).catch(err => {
                        void vscode.window.showErrorMessage(`UniStorage：导出 .xlsx 失败——${gatewayErrorMessage(err)}`)
                    })
                    break
                case 'migrate-to-unimaterials':
                    void vscode.commands.executeCommand('unimaterials.migrateLegacyDatasets')
                    break
                default:
                    break
            }
        })

        sessions.add(session)
        webviewPanel.onDidDispose(() => {
            sessions.delete(session)
            if (activeSession === session) activeSession = null
            syncActiveEditorKind()
        })

        webviewPanel.webview.html = buildEditorHtml(
            editorKindOf(info.category),
            info.category,
            CATEGORY_CONFIG[info.category].label,
            crypto.randomBytes(16).toString('hex'),
        )
    }

    private async initSession(session: EditorSession): Promise<void> {
        const sync = readAutoSyncConfig()
        const readonlyLegacy = LEGACY_BUCKET_CATEGORIES.includes(session.category)
        let data: Record<string, unknown> | undefined
        try {
            data = session.id ? await readEditor(session) : undefined
        } catch (err) {
            void session.panel.webview.postMessage({
                type: 'init',
                category: session.category,
                id: session.id,
                readonlyLegacy,
                data: null,
                error: gatewayErrorMessage(err),
                ...sync,
            })
            return
        }
        if (!data) data = newDatasetPayload(session.category, session.id || 'unsaved', session.name)
        void session.panel.webview.postMessage({
            type: 'init',
            category: session.category,
            id: session.id,
            readonlyLegacy,
            data,
            ...sync,
        })
    }

    private async handleSave(session: EditorSession, msg: Record<string, unknown>): Promise<void> {
        const data = msg.data
        const name = String(msg.name ?? session.name).trim()
        const seq = typeof msg.seq === 'number' ? msg.seq : 0
        const auto = msg.auto === true
        if (!data || typeof data !== 'object') {
            void session.panel.webview.postMessage({ type: 'save-result', ok: false, error: '非法载荷', seq, auto })
            return
        }
        try {
            const payload = {
                ...(data as Record<string, unknown>),
                id: session.id,
                name: name || session.name,
                updatedAt: Date.now(),
            }
            if (session.category === 'tables') {
                const result = await gatewayClient().call<{tensorBinding?:EditorSession['binding']}>('dataset', 'save', {
                    category: session.category, id: session.id, data: payload, includeTensor: true,
                })
                session.binding = result.tensorBinding
            } else await saveDataset(session.category, session.id, payload)
            session.dirty = false
            mutationListener?.()
            // 图谱表格编辑器保存 → 打开中的动力学模拟视图热刷新（洁净时静默重载）
            notifyDynamicsExternalChange(session.category, session.id, 'changed')
            void session.panel.webview.postMessage({ type: 'save-result', ok: true, savedAt: Date.now(), seq, auto })
        } catch (err) {
            void session.panel.webview.postMessage({
                type: 'save-result',
                ok: false,
                error: gatewayErrorMessage(err),
                seq,
                auto,
            })
        }
    }

    /** 「从 Zotero 同步文献库」：gateway dataset.syncZotero（服务端拉取本地 Zotero 库并落 Vault；limit 5000 整库拉取） */
    private async handleSyncZotero(session: EditorSession): Promise<void> {
        try {
            const res = await gatewayClient().call<unknown>('dataset', 'syncZotero', {
                limit: 5000,
            })
            const summary = summarizeZoteroResult(res)
            mutationListener?.()
            let fresh: Record<string, unknown> | null = null
            try {
                if (session.id) {
                    const loaded = await readEditor(session)
                    if (loaded) fresh = loaded
                }
            } catch {
                // 同步成功但当前项刷新失败：保持现状
            }
            void session.panel.webview.postMessage({
                type: 'zotero-result',
                ok: true,
                summary,
                data: fresh,
            })
        } catch (err) {
            void session.panel.webview.postMessage({
                type: 'zotero-result',
                ok: false,
                error: gatewayErrorMessage(err),
            })
        }
    }
}

/** Zotero 同步结果 → 用户可读摘要（created/updated/synced/total 计数优先） */
function summarizeZoteroResult(res: unknown): string {
    if (res && typeof res === 'object') {
        const r = res as Record<string, unknown>
        const parts: string[] = []
        for (const key of ['created', 'updated', 'synced', 'count', 'total', 'items']) {
            const v = r[key]
            if (typeof v === 'number') parts.push(`${labelOfCount(key)} ${v}`)
        }
        if (parts.length) return parts.join(' · ')
        try {
            const s = JSON.stringify(res)
            return s.length > 160 ? `${s.slice(0, 160)}…` : s
        } catch {
            return '完成'
        }
    }
    if (typeof res === 'string' && res) return res.length > 160 ? `${res.slice(0, 160)}…` : res
    return '完成'
}

function labelOfCount(key: string): string {
    switch (key) {
        case 'created': return '新增'
        case 'updated': return '更新'
        case 'synced': return '同步'
        case 'count': return '条目'
        case 'total': return '总计'
        case 'items': return '条目'
        default: return key
    }
}
