import * as vscode from 'vscode'
import {
    CLIENT_ID,
    disposeGatewayClient,
    fetchLabOverview,
    gatewayClient,
    gatewayErrorMessage,
    onGatewayEvent,
    resetGatewayClient,
} from './gateway'
import { UniLabSidebarProvider } from './sidebarProvider'
import {
    isWorkbenchAutoRefreshEnabled,
    openUniLabWorkbench,
    refreshOpenWorkbench,
    setWorkbenchMutationListener,
    type OpenWorkbenchOptions,
    type WorkbenchTab,
} from './workbenchPanel'

/**
 * UniLab VSCode Extension (Thin Client)
 *
 * - Zero local business storage: all observability traces, analytics, notebook execution,
 *   and IPython session inspection route through @uni/gateway-client (`lab.*` / `ptc.*`).
 * - Subscribes to gateway WS events (`lab.trace.recorded`, `rpc`, `vault-switched`) for live updates.
 */

const REFRESH_DEBOUNCE_MS = 250

let sidebarProvider: UniLabSidebarProvider | null = null
let statusBarItem: vscode.StatusBarItem | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null

async function refreshSidebarAndStatus(silent = false): Promise<void> {
    const snapshot = await fetchLabOverview()
    sidebarProvider?.pushOverview(snapshot)

    if (!statusBarItem) return
    if (snapshot.connected) {
        const mode = snapshot.labHealth?.ptc?.backendMode || snapshot.ptcHealth?.backendMode || 'ptc'
        const traceCount = snapshot.labHealth?.totalTraces ?? 0
        statusBarItem.text = `$(beaker) UniLab ${traceCount}`
        statusBarItem.tooltip = [
            `UniLab: ${traceCount} traces`,
            `URL: ${snapshot.serverUrl}`,
            `Backend: ${mode}`,
            `Sessions: ${snapshot.sessions.length}`,
            `Notebooks: ${snapshot.notebooks.length}`,
        ].join('\n')
        statusBarItem.backgroundColor = undefined
        statusBarItem.command = 'unilab.openWorkbench'
    } else {
        statusBarItem.text = '$(plug) UniLab Offline'
        statusBarItem.tooltip = `Cannot connect to UniEngine Server (${snapshot.serverUrl})\n${snapshot.error || ''}\nClick to reconnect`
        statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')
        statusBarItem.command = 'unilab.checkServer'
        if (!silent) {
            void vscode.window
                .showWarningMessage(
                    `UniLab: Cannot connect to UniEngine Server (${snapshot.serverUrl}).`,
                    'Configure Server URL',
                )
                .then((picked) => {
                    if (picked === 'Configure Server URL') {
                        void vscode.commands.executeCommand('unilab.setServerUrl')
                    }
                })
        }
    }
}

function scheduleRefreshAll(onlyTracesAndAnalytics = false): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
        refreshTimer = null
        void refreshSidebarAndStatus(true)
        void refreshOpenWorkbench(onlyTracesAndAnalytics)
    }, REFRESH_DEBOUNCE_MS)
}

function startLabBroadcastWatcher(): vscode.Disposable {
    return onGatewayEvent((ev) => {
        if (ev.type === 'lab.trace.recorded') {
            if (isWorkbenchAutoRefreshEnabled()) {
                scheduleRefreshAll(true)
            } else {
                void refreshSidebarAndStatus(true)
            }
            return
        }
        if (ev.type === 'vault-switched') {
            if (ev.client === CLIENT_ID) return
            scheduleRefreshAll(false)
            return
        }
        if (ev.type === 'rpc' && ev.ok && ev.client !== CLIENT_ID) {
            const m = typeof ev.method === 'string' ? ev.method.toLowerCase() : ''
            const isReadOnly =
                !m ||
                m === 'health' ||
                m === 'info' ||
                m === 'status' ||
                m === 'ping' ||
                m.endsWith('list') ||
                m.endsWith('.list') ||
                m.endsWith('get') ||
                m.endsWith('.get') ||
                m.startsWith('list') ||
                m.startsWith('get')
            if (!isReadOnly && (ev.ns === 'lab' || ev.ns === 'lab.kernels' || ev.ns === 'ptc')) {
                scheduleRefreshAll(false)
            }
        }
    })
}

// ---------- Command Implementations ----------

async function openWorkbenchCommand(arg?: OpenWorkbenchOptions | WorkbenchTab): Promise<void> {
    if (typeof arg === 'string') {
        await openUniLabWorkbench({ tab: arg })
        return
    }
    await openUniLabWorkbench(arg)
}

async function exportTracesNotebookCommand(): Promise<void> {
    try {
        const res = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'UniLab: Exporting traces as .ipynb notebook...' },
            () => gatewayClient().lab.exportTracesAsNotebook({ target: 'workspace' }),
        )
        scheduleRefreshAll(false)
        const action = await vscode.window.showInformationMessage(
            `UniLab: Exported ${res.traceCount} trace(s) to ${res.outRelPath} (${res.cellCount} cells).`,
            'Open in Workbench',
        )
        if (action === 'Open in Workbench') {
            await openUniLabWorkbench({ tab: 'notebook', relPath: res.outRelPath })
        }
    } catch (err) {
        void vscode.window.showWarningMessage(`UniLab: Failed to export traces - ${gatewayErrorMessage(err)}`)
    }
}

async function resetSessionCommand(arg?: { sessionId?: string }): Promise<void> {
    const client = gatewayClient()
    let sessionId = arg?.sessionId
    try {
        if (!sessionId) {
            const { sessions } = await client.ptc.listSessions()
            if (sessions.length === 0) {
                sessionId = 'unilab-default'
            } else if (sessions.length === 1) {
                sessionId = sessions[0]!.sessionId
            } else {
                const picked = await vscode.window.showQuickPick(
                    sessions.map((s) => ({
                        label: s.sessionId,
                        description: `${s.kernelKind} | In[${s.executionCount}] | vars:${s.variablesCount}`,
                        sessionId: s.sessionId,
                    })),
                    { placeHolder: 'Select IPython PTC session to reset' },
                )
                if (!picked) return
                sessionId = picked.sessionId
            }
        }
        await client.ptc.resetSession({ sessionId })
        scheduleRefreshAll(false)
        void vscode.window.showInformationMessage(`UniLab: Reset IPython PTC session (${sessionId}).`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniLab: Failed to reset session - ${gatewayErrorMessage(err)}`)
    }
}

async function setServerUrlCommand(): Promise<void> {
    const current = vscode.workspace.getConfiguration('unilab').get<string>('serverUrl') ?? 'auto'
    const value = await vscode.window.showInputBox({
        prompt: 'UniEngine Server URL (POST /rpc + WS /ws)',
        value: current,
        placeHolder: 'auto or http://127.0.0.1:47290',
        validateInput: (val) => {
            const trimmed = val.trim()
            if (!trimmed || trimmed === 'auto') return undefined
            if (!/^https?:\/\/.+/i.test(trimmed)) return 'Format: http://host:port or auto'
            return undefined
        },
    })
    if (!value || value.trim() === current) return
    await vscode.workspace.getConfiguration('unilab').update('serverUrl', value.trim(), vscode.ConfigurationTarget.Global)
}

// ---------- Activation Entry ----------

export function activate(context: vscode.ExtensionContext): void {
    sidebarProvider = new UniLabSidebarProvider(async (msg) => {
        const type = typeof msg.type === 'string' ? msg.type : ''
        switch (type) {
            case 'ready':
            case 'refresh': {
                await refreshSidebarAndStatus(true)
                break
            }
            case 'openWorkbench': {
                const tab = (msg.tab === 'traces' || msg.tab === 'analytics' || msg.tab === 'notebook')
                    ? msg.tab
                    : 'traces'
                await openUniLabWorkbench({
                    tab,
                    relPath: typeof msg.relPath === 'string' ? msg.relPath : undefined,
                    sessionId: typeof msg.sessionId === 'string' ? msg.sessionId : undefined,
                    kernelId: typeof msg.kernelId === 'string' ? msg.kernelId : undefined,
                })
                break
            }
            case 'exportTracesNotebook': {
                await exportTracesNotebookCommand()
                break
            }
            case 'resetSession': {
                await resetSessionCommand({
                    sessionId: typeof msg.sessionId === 'string' ? msg.sessionId : undefined,
                })
                break
            }
        }
    })

    const sidebarView = vscode.window.registerWebviewViewProvider(
        UniLabSidebarProvider.viewType,
        sidebarProvider,
        { webviewOptions: { retainContextWhenHidden: true } },
    )

    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 87)
    statusBarItem.name = 'UniLab Server'
    statusBarItem.text = '$(beaker) UniLab'
    statusBarItem.command = 'unilab.openWorkbench'
    statusBarItem.show()

    const broadcastWatcher = startLabBroadcastWatcher()
    setWorkbenchMutationListener(() => scheduleRefreshAll(false))

    context.subscriptions.push(
        sidebarView,
        statusBarItem,
        broadcastWatcher,
        vscode.commands.registerCommand('unilab.openWorkbench', (arg?: OpenWorkbenchOptions | WorkbenchTab) =>
            void openWorkbenchCommand(arg),
        ),
        vscode.commands.registerCommand('unilab.refresh', () => scheduleRefreshAll(false)),
        vscode.commands.registerCommand('unilab.exportTracesNotebook', () => void exportTracesNotebookCommand()),
        vscode.commands.registerCommand('unilab.resetSession', (arg?: { sessionId?: string }) =>
            void resetSessionCommand(arg),
        ),
        vscode.commands.registerCommand('unilab.setServerUrl', () => void setServerUrlCommand()),
        vscode.commands.registerCommand('unilab.checkServer', () => void refreshSidebarAndStatus(false)),
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('unilab.serverUrl') || e.affectsConfiguration('unimap.serverUrl')) {
                resetGatewayClient()
                scheduleRefreshAll(false)
            }
        }),
        new vscode.Disposable(() => {
            if (refreshTimer) clearTimeout(refreshTimer)
            refreshTimer = null
        }),
    )

    void refreshSidebarAndStatus(true)
}

export function deactivate(): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = null
    disposeGatewayClient()
}
