import * as crypto from 'crypto'
import * as vscode from 'vscode'
import { openDatasetEditor } from './datasetEditor'
import { saveDataset } from './datasetsView'
import { gatewayClient, gatewayErrorMessage } from '../gateway'
import { buildQueryConsoleHtml } from './queryConsoleHtml'
import {
    formatLiveTableDirective,
    formatTableProtocolUri,
    queryResultToTableDataset,
} from './xlsxExport'

export const QUERY_CONSOLE_VIEW_TYPE = 'unistorage.queryConsole'

let activeConsolePanel: vscode.WebviewPanel | null = null
let onTableSavedCallback: (() => void) | null = null

export function setQueryConsoleTableSavedListener(fn: (() => void) | null): void {
    onTableSavedCallback = fn
}

function defaultSlugFromName(name: string): string {
    const ascii = name
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
    return ascii || `query_${Date.now().toString(36)}`
}

async function promptAndSaveQueryResult(params: {
    columns: string[]
    rows: unknown[][]
}): Promise<{ id: string; name: string; protocolUri: string } | undefined> {
    const name = await vscode.window.showInputBox({
        prompt: '输入要保存的 TableDB 数据表名称',
        value: '查询结果表',
        validateInput: (val: string) => {
            const trimmed = val.trim()
            if (!trimmed) return '数据表名称不能为空'
            if (/[/\\:\0]/.test(trimmed)) return '名称包含非法字符'
            return undefined
        },
    })
    if (!name || !name.trim()) return undefined

    const cleanName = name.trim()
    const suggestedId = defaultSlugFromName(cleanName)
    const id = await vscode.window.showInputBox({
        prompt: '输入数据集 ID（用于 unidataset://tables/<id> 活块引用）',
        value: suggestedId,
        validateInput: (val: string) => {
            const trimmed = val.trim()
            if (!trimmed) return '数据集 ID 不能为空'
            if (/[/\\:\0\s]/.test(trimmed)) return 'ID 不能包含空白或路径分隔符'
            return undefined
        },
    })
    if (!id || !id.trim()) return undefined

    const cleanId = id.trim()
    const payload = queryResultToTableDataset({
        id: cleanId,
        name: cleanName,
        columns: params.columns,
        rows: params.rows,
    })

    await saveDataset('tables', cleanId, payload)
    onTableSavedCallback?.()
    return {
        id: cleanId,
        name: cleanName,
        protocolUri: formatTableProtocolUri(cleanId),
    }
}

async function copyLiveDirectiveWithToast(id: string, name: string): Promise<void> {
    const uri = formatTableProtocolUri(id)
    const directive = formatLiveTableDirective(id, name)
    await vscode.env.clipboard.writeText(directive)
    const picked = await vscode.window.showInformationMessage(
        `UniData：已复制 UniOffice 活块引用（${uri}），可直接粘贴到 .udoc / .md 文档。`,
        '仅复制协议 URI',
    )
    if (picked === '仅复制协议 URI') {
        await vscode.env.clipboard.writeText(uri)
    }
}

function registerQueryConsolePage(): void {
    void gatewayClient()
        .call('system', 'registerPage', {
            id: 'unistorage.queryConsole',
            plugin: 'unistorage',
            viewType: QUERY_CONSOLE_VIEW_TYPE,
            command: 'unistorage.openQueryConsole',
            args: [],
            title: 'UniStorage 查询控制台 (SQL / openCypher)',
        })
        .catch(() => {})
}

function unregisterQueryConsolePage(): void {
    void gatewayClient()
        .call('system', 'unregisterPage', {
            id: 'unistorage.queryConsole',
        })
        .catch(() => {})
}

export async function openQueryConsoleView(): Promise<void> {
    if (activeConsolePanel) {
        activeConsolePanel.reveal(activeConsolePanel.viewColumn ?? vscode.ViewColumn.One)
        registerQueryConsolePage()
        return
    }

    const panel = vscode.window.createWebviewPanel(
        QUERY_CONSOLE_VIEW_TYPE,
        'UniStorage 查询控制台 (SQL / openCypher)',
        vscode.ViewColumn.One,
        { enableScripts: true, retainContextWhenHidden: true },
    )
    panel.iconPath = new vscode.ThemeIcon('terminal')
    const nonce = crypto.randomBytes(16).toString('hex')
    activeConsolePanel = panel
    registerQueryConsolePage()

    panel.webview.onDidReceiveMessage((msg: Record<string, unknown> | undefined) => {
        if (!msg || typeof msg !== 'object') return
        const type = String(msg.type || '')

        if (type === 'run-query') {
            const mode = msg.mode === 'cypher' ? 'cypher' : 'sql'
            const query = String(msg.query || '').trim()
            const limit = typeof msg.limit === 'number' && Number.isFinite(msg.limit)
                ? Math.max(1, Math.min(2000, Math.floor(msg.limit)))
                : 200
            void (async () => {
                try {
                    const result = await gatewayClient().dataset.queryConsole({ mode, query, limit })
                    void panel.webview.postMessage({ type: 'query-result', ok: true, result })
                } catch (err) {
                    void panel.webview.postMessage({
                        type: 'query-result',
                        ok: false,
                        error: gatewayErrorMessage(err),
                    })
                }
            })()
            return
        }

        if (type === 'save-as-table') {
            const columns = Array.isArray(msg.columns) ? msg.columns.map(c => String(c)) : []
            const rows = Array.isArray(msg.rows) ? (msg.rows as unknown[][]) : []
            void (async () => {
                try {
                    const saved = await promptAndSaveQueryResult({ columns, rows })
                    if (!saved) return
                    void panel.webview.postMessage({ type: 'saved-table', ok: true, ...saved })
                    const action = await vscode.window.showInformationMessage(
                        `UniData：查询结果已保存为 TableDB「${saved.name}」（${saved.protocolUri}）`,
                        '打开 TableDB',
                        '复制活块引用',
                    )
                    if (action === '打开 TableDB') {
                        await openDatasetEditor('tables', saved.id, saved.name)
                    } else if (action === '复制活块引用') {
                        await copyLiveDirectiveWithToast(saved.id, saved.name)
                    }
                } catch (err) {
                    const errMsg = gatewayErrorMessage(err)
                    void panel.webview.postMessage({ type: 'saved-table', ok: false, error: errMsg })
                    void vscode.window.showErrorMessage(`UniData：保存查询结果为 TableDB 失败——${errMsg}`)
                }
            })()
            return
        }

        if (type === 'copy-live-block') {
            const existingId = String(msg.id || '').trim()
            const existingName = String(msg.name || '').trim()
            const columns = Array.isArray(msg.columns) ? msg.columns.map(c => String(c)) : []
            const rows = Array.isArray(msg.rows) ? (msg.rows as unknown[][]) : []
            void (async () => {
                try {
                    let targetId = existingId
                    let targetName = existingName
                    if (!targetId) {
                        const saved = await promptAndSaveQueryResult({ columns, rows })
                        if (!saved) return
                        targetId = saved.id
                        targetName = saved.name
                        void panel.webview.postMessage({ type: 'saved-table', ok: true, ...saved })
                    }
                    await copyLiveDirectiveWithToast(targetId, targetName)
                    void panel.webview.postMessage({
                        type: 'copied-live-block',
                        ok: true,
                        protocolUri: formatTableProtocolUri(targetId),
                    })
                } catch (err) {
                    void vscode.window.showErrorMessage(`UniData：复制 UniOffice 活块引用失败——${gatewayErrorMessage(err)}`)
                }
            })()
        }
    })

    panel.onDidDispose(() => {
        if (activeConsolePanel === panel) {
            activeConsolePanel = null
            unregisterQueryConsolePage()
        }
    })

    panel.webview.html = buildQueryConsoleHtml(nonce)
}
