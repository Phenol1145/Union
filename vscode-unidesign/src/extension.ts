import * as vscode from 'vscode'
import {
    CLIENT_ID,
    disposeGatewayClient,
    fetchDesignOverview,
    gatewayClient,
    gatewayErrorMessage,
    onGatewayEvent,
    resetGatewayClient,
} from './gateway'
import { UniDesignSidebarProvider } from './sidebarProvider'
import {
    getActiveDesignContext,
    openUniDesignStudio,
    refreshOpenStudio,
    setStudioMutationListener,
    type OpenStudioOptions,
    type StudioTab,
} from './studioPanel'

/**
 * UniDesign VSCode Extension (Thin Client)
 *
 * - Zero local business storage: all SVG boards, W3C tokens, components, baking,
 *   and Penpot bridge operations route through @uni/gateway-client (`design.*` / `materials.*`).
 * - Subscribes to gateway WS events (`design.updated`, `rpc`, `vault-switched`) for live updates.
 */

const REFRESH_DEBOUNCE_MS = 250

let sidebarProvider: UniDesignSidebarProvider | null = null
let statusBarItem: vscode.StatusBarItem | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null

async function refreshSidebarAndStatus(silent = false): Promise<void> {
    const snapshot = await fetchDesignOverview()
    sidebarProvider?.pushOverview(snapshot)

    if (!statusBarItem) return
    if (snapshot.connected) {
        const counts = snapshot.health?.counts ?? snapshot.info?.counts
        const fileCount = counts?.files ?? snapshot.files.length
        const boardCount = counts?.boards ?? Object.values(snapshot.boardsByFile).reduce((a, b) => a + b.length, 0)
        const tokenCount = counts?.tokenSets ?? snapshot.tokenSets.length
        statusBarItem.text = '$(layers) UniDesign'
        statusBarItem.tooltip = [
            'UniDesign: connected',
            `Server: ${snapshot.serverUrl}`,
            `Files: ${fileCount}`,
            `Boards: ${boardCount}`,
            `Token Sets: ${tokenCount}`,
            `Components: ${counts?.components ?? snapshot.components.length}`,
            `Penpot: ${snapshot.penpotStatus?.reachability ?? 'unconfigured'}`,
        ].join('\n')
        statusBarItem.backgroundColor = undefined
        statusBarItem.command = 'unidesign.openStudio'
    } else {
        statusBarItem.text = '$(plug) UniDesign Offline'
        statusBarItem.tooltip = `Cannot connect to UniEngine Server (${snapshot.serverUrl})\n${snapshot.error || ''}\nClick to reconnect`
        statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')
        statusBarItem.command = 'unidesign.checkServer'
        if (!silent) {
            void vscode.window
                .showWarningMessage(
                    `UniDesign: Cannot connect to UniEngine Server (${snapshot.serverUrl}).`,
                    'Configure Server URL',
                )
                .then((picked) => {
                    if (picked === 'Configure Server URL') {
                        void vscode.commands.executeCommand('unidesign.setServerUrl')
                    }
                })
        }
    }
}

function scheduleRefreshAll(): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
        refreshTimer = null
        void refreshSidebarAndStatus(true)
        void refreshOpenStudio()
    }, REFRESH_DEBOUNCE_MS)
}

function isMutatingRpcMethod(method: unknown): boolean {
    if (typeof method !== 'string' || !method) return false
    const lower = method.toLowerCase()
    if (
        lower === 'health' ||
        lower === 'info' ||
        lower === 'status' ||
        lower === 'ping' ||
        lower.endsWith('list') ||
        lower.endsWith('.list') ||
        lower.endsWith('get') ||
        lower.endsWith('.get') ||
        lower.endsWith('status') ||
        lower.endsWith('.status')
    ) {
        return false
    }
    return true
}

function startDesignBroadcastWatcher(): vscode.Disposable {
    return onGatewayEvent((ev) => {
        if (ev.type === 'design.updated') {
            scheduleRefreshAll()
            return
        }
        if (ev.type === 'vault-switched') {
            if (ev.client === CLIENT_ID) return
            scheduleRefreshAll()
            return
        }
        if (ev.type === 'rpc' && ev.ok && ev.client !== CLIENT_ID) {
            if (ev.ns === 'design' && isMutatingRpcMethod(ev.method)) {
                scheduleRefreshAll()
            }
        }
    })
}

// ---------- Command Implementations ----------

async function openStudioCommand(arg?: OpenStudioOptions | StudioTab): Promise<void> {
    if (typeof arg === 'string') {
        await openUniDesignStudio({ tab: arg })
        return
    }
    await openUniDesignStudio(arg)
}

async function createFileCommand(): Promise<void> {
    const name = await vscode.window.showInputBox({
        prompt: 'New UniDesign File name',
        value: 'Design System',
        validateInput: (v) => (v.trim() ? undefined : 'File name is required'),
    })
    if (!name) return
    try {
        const client = gatewayClient()
        const file = await client.design.fileCreate({ name: name.trim(), syncMode: 'local' })
        const page = await client.design.pageUpsert({ fileId: file.id, name: 'Page 1', index: 0 })
        const board = await client.design.boardUpsert({
            fileId: file.id,
            pageId: page.id,
            name: 'Board 1',
            width: 800,
            height: 600,
            background: '#0f172a',
            layoutMode: 'none',
            cssLayoutProps: {},
            nodes: [],
        })
        scheduleRefreshAll()
        await openUniDesignStudio({ tab: 'canvas', fileId: file.id, pageId: page.id, boardId: board.id })
        void vscode.window.showInformationMessage(`UniDesign: Created file "${file.name}".`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniDesign: Failed to create file - ${gatewayErrorMessage(err)}`)
    }
}

async function createBoardCommand(): Promise<void> {
    const client = gatewayClient()
    try {
        const files = await client.design.fileList()
        if (files.length === 0) {
            void vscode.window.showInformationMessage('UniDesign: Create a design file first.')
            await createFileCommand()
            return
        }
        const ctx = getActiveDesignContext()
        let fileId = ctx.fileId
        if (!fileId || !files.some((f) => f.id === fileId)) {
            if (files.length === 1) {
                fileId = files[0]!.id
            } else {
                const picked = await vscode.window.showQuickPick(
                    files.map((f) => ({ label: f.name, description: f.syncMode, fileId: f.id })),
                    { placeHolder: 'Select Design File for new board' },
                )
                if (!picked) return
                fileId = picked.fileId
            }
        }
        const boardName = await vscode.window.showInputBox({
            prompt: 'New Board name',
            value: 'Artboard',
            validateInput: (v) => (v.trim() ? undefined : 'Board name is required'),
        })
        if (!boardName) return
        const pages = await client.design.pageList({ fileId })
        const pageId =
            pages.find((p) => p.id === ctx.pageId)?.id ??
            pages[0]?.id ??
            (await client.design.pageUpsert({ fileId, name: 'Page 1', index: 0 })).id
        const board = await client.design.boardUpsert({
            fileId,
            pageId,
            name: boardName.trim(),
            width: 800,
            height: 600,
            background: '#0f172a',
            layoutMode: 'none',
            cssLayoutProps: {},
            nodes: [],
        })
        scheduleRefreshAll()
        await openUniDesignStudio({ tab: 'canvas', fileId, pageId, boardId: board.id })
        void vscode.window.showInformationMessage(`UniDesign: Created board "${board.name}".`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniDesign: Failed to create board - ${gatewayErrorMessage(err)}`)
    }
}

async function bakeProductCommand(): Promise<void> {
    const client = gatewayClient()
    try {
        const files = await client.design.fileList()
        if (files.length === 0) {
            void vscode.window.showWarningMessage('UniDesign: No design files available to bake.')
            return
        }
        const ctx = getActiveDesignContext()
        let fileId = ctx.fileId
        if (!fileId || !files.some((f) => f.id === fileId)) {
            if (files.length === 1) {
                fileId = files[0]!.id
            } else {
                const picked = await vscode.window.showQuickPick(
                    files.map((f) => ({ label: f.name, description: f.id, fileId: f.id })),
                    { placeHolder: 'Select Design File to bake to productRoot' },
                )
                if (!picked) return
                fileId = picked.fileId
            }
        }
        const res = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'UniDesign: Baking to productRoot...' },
            () =>
                client.design.bake({
                    fileId,
                    tokenSetId: ctx.tokenSetId || undefined,
                    targets: ['svg', 'tokens-json', 'tokens-css', 'tailwind', 'ts', 'html'],
                    stripAnchors: true,
                }),
        )
        scheduleRefreshAll()
        const action = await vscode.window.showInformationMessage(
            `UniDesign: Baked ${res.artifacts.length} artifact(s) to ${res.outDirRelPath}.`,
            'Open Studio',
        )
        if (action === 'Open Studio') {
            await openUniDesignStudio({ tab: 'components', fileId })
        }
    } catch (err) {
        void vscode.window.showWarningMessage(`UniDesign: Bake failed - ${gatewayErrorMessage(err)}`)
    }
}

async function setServerUrlCommand(): Promise<void> {
    const current = vscode.workspace.getConfiguration('unidesign').get<string>('serverUrl') ?? 'auto'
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
    await vscode.workspace.getConfiguration('unidesign').update('serverUrl', value.trim(), vscode.ConfigurationTarget.Global)
}

// ---------- Activation Entry ----------

export function activate(context: vscode.ExtensionContext): void {
    sidebarProvider = new UniDesignSidebarProvider(async (msg) => {
        const type = typeof msg.type === 'string' ? msg.type : ''
        switch (type) {
            case 'ready':
            case 'refresh': {
                await refreshSidebarAndStatus(true)
                break
            }
            case 'openStudio': {
                const tab: StudioTab =
                    msg.tab === 'tokens' || msg.tab === 'components' || msg.tab === 'canvas'
                        ? msg.tab
                        : 'canvas'
                await openUniDesignStudio({
                    tab,
                    fileId: typeof msg.fileId === 'string' ? msg.fileId : undefined,
                    pageId: typeof msg.pageId === 'string' ? msg.pageId : undefined,
                    boardId: typeof msg.boardId === 'string' ? msg.boardId : undefined,
                })
                break
            }
            case 'createFile': {
                await createFileCommand()
                break
            }
            case 'createBoard': {
                await createBoardCommand()
                break
            }
            case 'bakeProduct': {
                await bakeProductCommand()
                break
            }
        }
    })

    const sidebarView = vscode.window.registerWebviewViewProvider(
        UniDesignSidebarProvider.viewType,
        sidebarProvider,
        { webviewOptions: { retainContextWhenHidden: true } },
    )

    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 86)
    statusBarItem.name = 'UniDesign Server'
    statusBarItem.text = '$(layers) UniDesign'
    statusBarItem.command = 'unidesign.openStudio'
    statusBarItem.show()

    const broadcastWatcher = startDesignBroadcastWatcher()
    setStudioMutationListener(() => scheduleRefreshAll())

    context.subscriptions.push(
        sidebarView,
        statusBarItem,
        broadcastWatcher,
        vscode.commands.registerCommand('unidesign.openStudio', (arg?: OpenStudioOptions | StudioTab) =>
            void openStudioCommand(arg),
        ),
        vscode.commands.registerCommand('unidesign.refresh', () => scheduleRefreshAll()),
        vscode.commands.registerCommand('unidesign.createFile', () => void createFileCommand()),
        vscode.commands.registerCommand('unidesign.createBoard', () => void createBoardCommand()),
        vscode.commands.registerCommand('unidesign.bakeProduct', () => void bakeProductCommand()),
        vscode.commands.registerCommand('unidesign.setServerUrl', () => void setServerUrlCommand()),
        vscode.commands.registerCommand('unidesign.checkServer', () => void refreshSidebarAndStatus(false)),
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('unidesign.serverUrl') || e.affectsConfiguration('unimap.serverUrl')) {
                resetGatewayClient()
                scheduleRefreshAll()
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
