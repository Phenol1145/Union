import * as crypto from 'crypto'
import * as vscode from 'vscode'
import {
    normalizeUmtConfig,
    renderSharedTypeEditorHtml,
    renderNodeTypesEditorHtml,
} from './nodeTypesEditorHtml'
import { fetchCatalog, SharedTypeSession, type SharedEditorDeps, type Selection } from './sharedTypeSession'
import type { UmtConfigFile } from './volFs'

/**
 * UniMap 节点类型可视化编辑器 Webview 面板（单例）
 *
 * - viewType: `unimap.nodeTypesEditor`，标题：`UniMap 节点类型编辑器`
 * - 重复触发时 reveal 并刷新数据，不重复创建标签页
 * - 严格先挂 `webview.onDidReceiveMessage` 再设置 `webview.html`
 */

export interface NodeTypesEditorLoadedState {
    config: UmtConfigFile
    filePath: string
}

export interface NodeTypesEditorDeps {
    loadConfig: () => Promise<NodeTypesEditorLoadedState>
    saveConfig: (config: UmtConfigFile) => Promise<NodeTypesEditorLoadedState>
    importFromUnidit: () => Promise<void>
    extractToUnidit: (typeId: string) => Promise<void>
    openSource: () => Promise<void>
    formatError?: (err: unknown) => string
}

interface EditorMessage {
    type?: 'save' | 'import-unidit' | 'extract-unidit' | 'open-source' | 'refresh'
    config?: unknown
    typeId?: string
}

let activePanel: vscode.WebviewPanel | null = null

function createNonce(): string {
    return crypto.randomBytes(16).toString('base64')
}

function errorText(err: unknown, formatError?: (e: unknown) => string): string {
    if (formatError) return formatError(err)
    return err instanceof Error ? err.message : String(err)
}

/** 打开或聚焦单实例 UniMap 节点类型可视化编辑器面板 */
export async function openNodeTypesEditorPanel(deps: NodeTypesEditorDeps): Promise<vscode.WebviewPanel> {
    const loaded = await deps.loadConfig()
    const normalized = normalizeUmtConfig(loaded.config)

    if (activePanel) {
        activePanel.reveal(vscode.ViewColumn.Active)
        void activePanel.webview.postMessage({
            type: 'reload',
            config: normalized,
            filePath: loaded.filePath,
            message: '已刷新最新类型配置',
        })
        return activePanel
    }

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

    panel.onDidDispose(() => {
        if (activePanel === panel) {
            activePanel = null
        }
    })

    // 必须先挂载消息监听，再赋值 webview.html，避免冷启动消息竞态丢失
    panel.webview.onDidReceiveMessage(async (rawMsg: EditorMessage | undefined) => {
        if (!rawMsg || typeof rawMsg !== 'object') return

        if (rawMsg.type === 'save') {
            try {
                const nextConfig = normalizeUmtConfig(rawMsg.config)
                const saved = await deps.saveConfig(nextConfig)
                const savedConfig = normalizeUmtConfig(saved.config)
                void panel.webview.postMessage({
                    type: 'reload',
                    config: savedConfig,
                    filePath: saved.filePath,
                    message: '已保存并同步到所有画布',
                })
            } catch (err) {
                void panel.webview.postMessage({
                    type: 'status',
                    level: 'error',
                    message: `保存失败：${errorText(err, deps.formatError)}`,
                })
            }
            return
        }

        if (rawMsg.type === 'import-unidit') {
            try {
                await deps.importFromUnidit()
                const refreshed = await deps.loadConfig()
                void panel.webview.postMessage({
                    type: 'reload',
                    config: normalizeUmtConfig(refreshed.config),
                    filePath: refreshed.filePath,
                    message: '已从 UniDit 刷新类型列表',
                })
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
            try {
                const refreshed = await deps.loadConfig()
                void panel.webview.postMessage({
                    type: 'reload',
                    config: normalizeUmtConfig(refreshed.config),
                    filePath: refreshed.filePath,
                    message: '已刷新',
                })
            } catch (err) {
                void panel.webview.postMessage({
                    type: 'status',
                    level: 'error',
                    message: `刷新失败：${errorText(err, deps.formatError)}`,
                })
            }
        }
    })

    panel.webview.html = renderNodeTypesEditorHtml({
        nonce: createNonce(),
        initialConfig: normalized,
        filePath: loaded.filePath,
    })

    return panel
}

/** 仅在编辑器面板已打开时静默刷新（如外部直接编辑了 node-types.umt） */
export async function refreshNodeTypesEditorIfOpen(
    loadConfig: () => Promise<NodeTypesEditorLoadedState>,
): Promise<void> {
    if (!activePanel) return
    try {
        const refreshed = await loadConfig()
        void activePanel.webview.postMessage({
            type: 'reload',
            config: normalizeUmtConfig(refreshed.config),
            filePath: refreshed.filePath,
            message: '检测到 .umt 外部变更，已同步',
        })
    } catch {
        // 静默忽略外部刷新异常
    }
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
