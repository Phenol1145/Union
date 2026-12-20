import * as crypto from 'crypto'
import * as vscode from 'vscode'
import {
    isNodeTypesDraft,
    type NodeTypesDraft,
    normalizeUmtConfig,
    renderSharedTypeEditorHtml,
    renderNodeTypesEditorHtml,
} from './nodeTypesEditorHtml'
import { fetchCatalog, SharedTypeSession, type SharedEditorDeps, type Selection } from './sharedTypeSession'
import type { UmtConfigFile } from './volFs'
import type { LocalDraft } from './localDraft'

type DraftStore = Pick<LocalDraft, 'read' | 'write' | 'clear'>

/**
 * UniMap 节点类型可视化编辑器 Webview 面板（单例）
 *
 * - viewType: `unimap.nodeTypesEditor`，标题：`UniMap 节点类型编辑器`
 * - 重复触发只聚焦面板，避免覆盖未保存的编辑
 * - 严格先挂 `webview.onDidReceiveMessage` 再设置 `webview.html`
 */

export interface NodeTypesEditorLoadedState {
    config: UmtConfigFile
    filePath: string
}

export interface NodeTypesEditorDeps {
    loadConfig: () => Promise<NodeTypesEditorLoadedState>
    draftFor?: (filePath: string) => Promise<DraftStore | undefined>
    saveConfig: (config: UmtConfigFile) => Promise<NodeTypesEditorLoadedState>
    importFromUnidit: () => Promise<void>
    extractToUnidit: (typeId: string) => Promise<void>
    openSource: () => Promise<void>
    formatError?: (err: unknown) => string
}

interface EditorMessage {
    type?: 'dirty' | 'save' | 'import-unidit' | 'extract-unidit' | 'open-source' | 'refresh'
    config?: unknown
    value?: boolean
    draft?: unknown
    discard?: boolean
    typeId?: string
    requestId?: number
}

let activePanel: vscode.WebviewPanel | null = null
let refreshRevision = 0
let hasDraft = false
let saving = false

/** 窗口重载前检查。保存回执只写回 Webview，由它判断是否仍有新修改。 */
export function hasPendingNodeTypeEdits(): boolean {
    return hasDraft || saving || !!shared?.session.hasPendingEdits
}

function createNonce(): string {
    return crypto.randomBytes(16).toString('base64')
}

function errorText(err: unknown, formatError?: (e: unknown) => string): string {
    if (formatError) return formatError(err)
    return err instanceof Error ? err.message : String(err)
}

async function reloadPanel(
    panel: vscode.WebviewPanel,
    loadConfig: NodeTypesEditorDeps['loadConfig'],
    source: 'manual' | 'external' | 'import',
    formatError?: NodeTypesEditorDeps['formatError'],
): Promise<void> {
    const revision = ++refreshRevision
    try {
        const refreshed = await loadConfig()
        if (revision !== refreshRevision || panel !== activePanel) return
        void panel.webview.postMessage({
            type: 'reload',
            source,
            config: normalizeUmtConfig(refreshed.config),
            filePath: refreshed.filePath,
            message: source === 'external' ? '已同步 .umt 外部变更' : '已刷新类型列表',
        })
    } catch (err) {
        if (revision !== refreshRevision || panel !== activePanel) return
        void panel.webview.postMessage({
            type: 'status',
            level: 'error',
            message: `刷新失败，已保留当前内容：${errorText(err, formatError)}`,
        })
    }
}

/** 打开或聚焦单实例 UniMap 节点类型可视化编辑器面板 */
export async function openNodeTypesEditorPanel(deps: NodeTypesEditorDeps): Promise<vscode.WebviewPanel> {
    if (activePanel) {
        activePanel.reveal(vscode.ViewColumn.Active)
        return activePanel
    }
    const loaded = await deps.loadConfig()
    // 并发打开期间，较早完成的加载可能已经创建了面板。
    if (activePanel) return activePanel
    const normalized = normalizeUmtConfig(loaded.config)
    let store: DraftStore | undefined
    let draft: NodeTypesDraft | undefined
    let draftWarning = ''
    let savedRequest: number | undefined
    try {
        store = await deps.draftFor?.(loaded.filePath)
        const value = store?.read()
        if (value !== undefined) {
            if (!isNodeTypesDraft(value)) throw new Error('草稿格式无效')
            draft = value
        }
    } catch {
        // Preserve an unreadable draft instead of replacing it on the next keystroke.
        store = undefined
        draftWarning = '无法读取本地草稿，本次编辑不会自动备份，请及时保存。'
    }
    if (activePanel) return activePanel

    const panel = vscode.window.createWebviewPanel(
        'unimap.nodeTypesEditor',
        'UniMap 节点类型编辑器',
        vscode.ViewColumn.Active,
        {
            enableScripts: true,
            retainContextWhenHidden: true,
        },
    )
    activePanel = panel
    hasDraft = !!draft

    function warnDraft(message: string): void {
        if (draftWarning === message) return
        draftWarning = message
        void panel.webview.postMessage({ type: 'draft-warning', message })
    }

    panel.onDidDispose(() => {
        if (activePanel === panel) {
            activePanel = null
            hasDraft = false
            saving = false
        }
    })

    // 必须先挂载消息监听，再赋值 webview.html，避免冷启动消息竞态丢失
    panel.webview.onDidReceiveMessage(async (rawMsg: EditorMessage | undefined) => {
        if (activePanel !== panel || !rawMsg || typeof rawMsg !== 'object') return

        if (rawMsg.type === 'dirty') {
            if (typeof rawMsg.value !== 'boolean') return
            if (!store) {
                hasDraft = rawMsg.value
                return
            }
            if (rawMsg.value) {
                hasDraft = true
                savedRequest = undefined
                try {
                    if (!isNodeTypesDraft(rawMsg.draft)) throw new Error('草稿格式无效')
                    store.write(rawMsg.draft)
                    warnDraft('')
                } catch {
                    warnDraft('无法写入本地草稿。当前修改仍在面板中，请在关闭前保存。')
                }
            } else if ((rawMsg.discard === true && !saving) ||
                (savedRequest !== undefined && rawMsg.requestId === savedRequest)) {
                // A save response only clears the draft once the Webview confirms
                // that no newer input or conflicting reload is waiting.
                hasDraft = false
                savedRequest = undefined
                try {
                    store.clear()
                    warnDraft('')
                } catch {
                    warnDraft('未能清理本地草稿，下次打开时请核对文件内容。')
                }
            }
            return
        }

        if (rawMsg.type === 'save') {
            if (saving) return
            saving = true
            // 使保存前开始的异步刷新失效，避免旧配置晚到后覆盖新版本。
            refreshRevision++
            try {
                if (!Array.isArray((rawMsg.config as Partial<UmtConfigFile> | undefined)?.types)) {
                    throw new Error('缺少节点类型列表，请检查 .umt 配置')
                }
                const nextConfig = normalizeUmtConfig(rawMsg.config)
                const saved = await deps.saveConfig(nextConfig)
                if (activePanel !== panel) return
                const savedConfig = normalizeUmtConfig(saved.config)
                savedRequest = rawMsg.requestId
                void panel.webview.postMessage({
                    type: 'save-result',
                    requestId: rawMsg.requestId,
                    ok: true,
                    config: savedConfig,
                    filePath: saved.filePath,
                    message: '已保存并通知画布更新',
                })
            } catch (err) {
                if (activePanel !== panel) return
                void panel.webview.postMessage({
                    type: 'save-result',
                    requestId: rawMsg.requestId,
                    ok: false,
                    message: `保存失败：${errorText(err, deps.formatError)}`,
                })
            } finally {
                if (activePanel === panel) saving = false
            }
            return
        }

        if (rawMsg.type === 'import-unidit') {
            try {
                await deps.importFromUnidit()
                await reloadPanel(panel, deps.loadConfig, 'import', deps.formatError)
            } catch (err) {
                void panel.webview.postMessage({
                    type: 'status',
                    level: 'error',
                    message: `导入失败：${errorText(err, deps.formatError)}`,
                })
            }
            return
        }

        if (rawMsg.type === 'extract-unidit') {
            const typeId = typeof rawMsg.typeId === 'string' ? rawMsg.typeId.trim() : ''
            if (!typeId) {
                void panel.webview.postMessage({
                    type: 'status',
                    level: 'error',
                    message: '请先选择要提取的节点类型',
                })
                return
            }
            try {
                await deps.extractToUnidit(typeId)
                void panel.webview.postMessage({
                    type: 'status',
                    level: 'ok',
                    message: `已提取类型「${typeId}」为 UniDit 标准型 (.ud)`,
                })
            } catch (err) {
                void panel.webview.postMessage({
                    type: 'status',
                    level: 'error',
                    message: `提取失败：${errorText(err, deps.formatError)}`,
                })
            }
            return
        }

        if (rawMsg.type === 'open-source') {
            try {
                await deps.openSource()
            } catch (err) {
                void panel.webview.postMessage({
                    type: 'status',
                    level: 'error',
                    message: `打开源码失败：${errorText(err, deps.formatError)}`,
                })
            }
            return
        }

        if (rawMsg.type === 'refresh') {
            await reloadPanel(panel, deps.loadConfig, 'manual', deps.formatError)
        }
    })

    panel.webview.html = renderNodeTypesEditorHtml({
        nonce: createNonce(),
        initialConfig: normalized,
        draftEnabled: !!store,
        draft,
        draftWarning,
        filePath: loaded.filePath,
    })

    return panel
}

/** 仅在编辑器面板已打开时检查外部变更，草稿冲突交给用户选择。 */
export async function refreshNodeTypesEditorIfOpen(
    loadConfig: () => Promise<NodeTypesEditorLoadedState>,
): Promise<void> {
    if (!activePanel) return
    await reloadPanel(activePanel, loadConfig, 'external')
}

// Both command owners rendezvous here. Serialize only open requests, never user input or RPC replies.
let shared: { panel: vscode.WebviewPanel; session: SharedTypeSession } | undefined
let opening = Promise.resolve()
let epoch = 0

export function openSharedTypePanel(deps: SharedEditorDeps, selection: Selection = {}): Promise<vscode.WebviewPanel> {
    const started = epoch
    const result = opening.then(async () => {
        const before = shared?.session.epoch
        const catalog = await fetchCatalog(deps, selection)
        if (started !== epoch) throw new Error('工作区已切换，请重新打开类型编辑器。')
        if (shared && shared.session.workspace === catalog.workspace && shared.session.endpoint === deps.endpoint()) {
            shared.panel.reveal()
            shared.session.select(selection, catalog, before)
            return shared.panel
        }
        shared?.panel.dispose()
        const session = new SharedTypeSession(deps, catalog, selection, message => {
            void panel.webview.postMessage(message)
        })
        const panel = vscode.window.createWebviewPanel('unimap.sharedTypeEditor', '类型编辑器',
            vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] })
        shared = { panel, session }
        const focus = () => void vscode.commands.executeCommand('setContext', 'unimap.sharedTypeEditorActive',
            panel.active && shared?.panel === panel)
        panel.onDidChangeViewState(focus)
        panel.onDidDispose(() => {
            session.dispose()
            if (shared?.panel === panel) {
                shared = undefined
                focus()
            }
        })
        panel.webview.onDidReceiveMessage(message => session.handle(message))
        panel.webview.html = renderSharedTypeEditorHtml({ nonce: createNonce() })
        focus()
        return panel
    })
    opening = result.then(() => {}, () => {})
    return result
}

export function closeSharedTypePanel(): void {
    epoch++
    shared?.panel.dispose()
}

export function saveActiveSharedType(): void {
    if (shared?.panel.active) void shared.panel.webview.postMessage({ type: 'save-active' })
}

export function refreshSharedTypePanel(): void {
    const current = shared
    if (!current) return
    void current.session.refresh().catch(() => {
        // A temporarily disconnected host must keep the original dirty panel and its pinned revision.
    })
}
