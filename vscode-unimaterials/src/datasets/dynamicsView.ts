import * as crypto from 'crypto'
import * as vscode from 'vscode'
import { loadDataset, saveDataset } from './datasetsView'
import { notifyExternalChange, readAutoSyncConfig } from './datasetEditor'
import { gatewayClient, gatewayErrorMessage } from '../gateway'
import { buildDynamicsHtml } from './dynamicsHtml'

/**
 * 独立动力学模拟视图（unidataset.dynamics-view）
 *
 * - 独立 WebviewPanel 编辑器标签页「动力学模拟 · <图谱名>」，与表格编辑器解耦
 * - 同一 graph id 单例复用（已打开则 panel.reveal()）
 * - 参数保存经 saveDataset('graphs', id, payload) 落库，并联动侧边栏树 +
 *   打开中的图谱表格编辑器（notifyExternalChange）
 * - 跨客户端 WS 广播 → notifyDynamicsExternalChange 热刷新 / 冲突横幅
 */

export const DYNAMICS_VIEW_TYPE = 'unidataset.dynamics-view'

interface DynamicsSession {
    id: string
    name: string
    panel: vscode.WebviewPanel
    dirty: boolean
}

const sessions = new Map<string, DynamicsSession>()

/** unidataset.autoSync / unidataset.autoSyncDelayMs 变更 → 广播到所有打开中的动力学视图 */
export function broadcastDynamicsAutoSyncConfig(): void {
    const cfg = readAutoSyncConfig()
    for (const session of sessions.values()) {
        void session.panel.webview.postMessage({ type: 'config', ...cfg })
    }
}

/** 动力学参数落库后 → 通知侧边栏树刷新（extension.ts 注入） */
let dynamicsMutationListener: (() => void) | null = null

export function setDynamicsMutationListener(fn: (() => void) | null): void {
    dynamicsMutationListener = fn
}

function registerDynamicsPage(id: string, name: string): void {
    void gatewayClient()
        .call('system', 'registerPage', {
            id: `unidataset.dynamics:${id}`,
            plugin: 'unistorage',
            viewType: DYNAMICS_VIEW_TYPE,
            command: 'unidataset.openDynamics',
            args: [{ id, name, category: 'graphs' }],
            title: `动力学模拟 · ${name}`,
        })
        .catch(() => {})
}

function unregisterDynamicsPage(id: string): void {
    void gatewayClient()
        .call('system', 'unregisterPage', {
            id: `unidataset.dynamics:${id}`,
        })
        .catch(() => {})
}

/** 打开（或复用）某图谱的动力学模拟视图 */
export async function openDynamicsView(id: string, name: string): Promise<void> {
    const existing = sessions.get(id)
    if (existing) {
        existing.panel.reveal(existing.panel.viewColumn ?? vscode.ViewColumn.One)
        registerDynamicsPage(existing.id, existing.name)
        return
    }

    const panel = vscode.window.createWebviewPanel(
        DYNAMICS_VIEW_TYPE,
        `动力学模拟 · ${name}`,
        vscode.ViewColumn.One,
        { enableScripts: true, retainContextWhenHidden: true },
    )
    panel.iconPath = new vscode.ThemeIcon('pulse')

    const session: DynamicsSession = { id, name, panel, dirty: false }
    sessions.set(id, session)
    registerDynamicsPage(id, name)

    panel.webview.onDidReceiveMessage((msg: Record<string, unknown> | undefined) => {
        if (!msg || typeof msg !== 'object') return
        switch (String(msg.type)) {
            case 'ready':
                void initSession(session)
                break
            case 'dirty':
                session.dirty = msg.value === true
                break
            case 'dynamics-save':
                void handleSave(session, msg)
                break
            case 'reload':
                void handleReload(session)
                break
            default:
                break
        }
    })

    panel.onDidDispose(() => {
        if (sessions.get(id)?.panel === panel) {
            sessions.delete(id)
            unregisterDynamicsPage(id)
        }
    })

    panel.webview.html = buildDynamicsHtml(crypto.randomBytes(16).toString('hex'))
}

async function initSession(session: DynamicsSession): Promise<void> {
    const sync = readAutoSyncConfig()
    try {
        const data = session.id
            ? await loadDataset('graphs', session.id)
            : undefined
        if (!data) {
            void session.panel.webview.postMessage({
                type: 'init',
                error: `GraphDataset ${session.id} 不存在（可能已被删除）`,
                ...sync,
            })
            return
        }
        session.name = String(data.name ?? session.name)
        session.panel.title = `动力学模拟 · ${session.name}`
        void session.panel.webview.postMessage({ type: 'init', data, ...sync })
    } catch (err) {
        void session.panel.webview.postMessage({
            type: 'init',
            error: gatewayErrorMessage(err),
            ...sync,
        })
    }
}

async function handleSave(session: DynamicsSession, msg: Record<string, unknown>): Promise<void> {
    const data = msg.data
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
            updatedAt: Date.now(),
        }
        await saveDataset('graphs', session.id, payload)
        session.dirty = false
        dynamicsMutationListener?.()
        void session.panel.webview.postMessage({ type: 'save-result', ok: true, savedAt: Date.now(), seq, auto })
        // 联动：打开中的图谱表格编辑器热刷新（编辑器会话与动力学面板互不干扰）
        notifyExternalChange('graphs', session.id, 'changed')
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

async function handleReload(session: DynamicsSession): Promise<void> {
    try {
        const fresh = session.id ? await loadDataset('graphs', session.id) : undefined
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

/**
 * 通知打开中的动力学视图：图谱被其他客户端（或图谱表格编辑器保存）变更/删除。
 * - changed + 洁净 → 拉取最新载荷静默热重载（保留可延续的节点坐标）
 * - changed + 脏   → 弹出冲突横幅（保留本地 / 重载远端）
 * - deleted        → 提示已被删除
 */
export function notifyDynamicsExternalChange(
    category: string | null,
    id: string | null,
    kind: 'changed' | 'deleted',
): void {
    if (category && category !== 'graphs') return
    for (const session of Array.from(sessions.values())) {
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
                    const fresh = await loadDataset('graphs', session.id)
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
