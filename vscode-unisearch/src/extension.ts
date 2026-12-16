import * as path from 'path'
import * as vscode from 'vscode'
import { UniSearchBottomTabsProvider } from './bottomTabsView'
import {
    closeTabFromSidebar,
    createNewTabAndOpenBrowser,
    disposeBrowserPanel,
    getBrowserMode,
    getBrowserTabsSnapshot,
    handleCdpFrameBroadcast,
    handleCdpStateBroadcast,
    hydrateBrowserTabsFromRemote,
    openUniSearchPanel,
    refreshOpenBrowserPanel,
    selectTabAndOpenBrowser,
    setBrowserMutationListener,
    setBrowserTabsChangeListener,
    switchBrowserModeFromBottom,
    type OpenPanelOptions,
} from './browserPanel'
import {
    CLIENT_ID,
    disposeGatewayClient,
    fetchSidebarSnapshot,
    gatewayErrorMessage,
    onGatewayEvent,
    resetGatewayClient,
    searchBookmarksRemove,
    searchUswlDelete,
    searchUswlRemoveLink,
    searchUswlUpsert,
} from './gateway'
import { UniSearchSidebarProvider } from './sidebarProvider'

/**
 * UniSearch VSCode Extension (Thin Client)
 *
 * - Zero local business storage: all search, fetch, tabs, .uswl collections,
 *   snapshots, extracts, events, and Materials clipping route through
 *   @uni/gateway-client (`search` namespace).
 * - Subscribes to gateway WS events (`search.event`, `rpc` on `search`, `vault-switched`).
 */

const REFRESH_DEBOUNCE_MS = 250

let sidebarProvider: UniSearchSidebarProvider | null = null
let bottomTabsProvider: UniSearchBottomTabsProvider | null = null
let statusBarItem: vscode.StatusBarItem | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null

async function openArtifactFileInEditor(relPath: string): Promise<void> {
    const clean = relPath.trim()
    if (!clean) return

    const candidates: vscode.Uri[] = []
    if (path.isAbsolute(clean)) {
        candidates.push(vscode.Uri.file(clean))
    } else {
        const folders = vscode.workspace.workspaceFolders ?? []
        for (const folder of folders) {
            candidates.push(vscode.Uri.joinPath(folder.uri, ...clean.split(/[\\/]+/).filter(Boolean)))
        }
    }

    for (const uri of candidates) {
        try {
            await vscode.workspace.fs.stat(uri)
            const doc = await vscode.workspace.openTextDocument(uri)
            await vscode.window.showTextDocument(doc, { preview: false })
            return
        } catch {
            // Try next candidate
        }
    }

    void vscode.window.showWarningMessage(`未能定位工作区文件：${clean}`)
}

async function refreshSidebarAndStatus(silent = false): Promise<void> {
    const snapshot = await fetchSidebarSnapshot()
    const tabState = hydrateBrowserTabsFromRemote(snapshot.tabs)
    sidebarProvider?.pushOverview({
        ...snapshot,
        tabs: tabState.tabs,
        activeTabId: tabState.activeTabId,
    })
    bottomTabsProvider?.pushTabs(tabState, getBrowserMode())

    if (!statusBarItem) return
    if (snapshot.connected) {
        const count = snapshot.health?.eventCount ?? snapshot.agentEvents.length
        statusBarItem.text = `$(globe) UniSearch ${count}`
        statusBarItem.tooltip = [
            `UniSearch 在线`,
            `地址: ${snapshot.serverUrl}`,
            `网址集合: ${snapshot.artifacts.links.length}`,
            `网页快照: ${snapshot.artifacts.snapshots.length}`,
        ].join('\n')
        statusBarItem.backgroundColor = undefined
        statusBarItem.command = 'unisearch.openBrowser'
    } else {
        statusBarItem.text = '$(plug) UniSearch 离线'
        statusBarItem.tooltip = `无法连接 UniEngine Server (${snapshot.serverUrl})\n点击重试`
        statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')
        statusBarItem.command = 'unisearch.checkServer'
        if (!silent) {
            void vscode.window
                .showWarningMessage(
                    `UniSearch: 无法连接 UniEngine Server (${snapshot.serverUrl})。`,
                    '配置服务地址',
                )
                .then((picked) => {
                    if (picked === '配置服务地址') {
                        void vscode.commands.executeCommand('unisearch.setServerUrl')
                    }
                })
        }
    }
}

function scheduleRefreshAll(onlyObserver = false): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
        refreshTimer = null
        void refreshSidebarAndStatus(true)
        void refreshOpenBrowserPanel(onlyObserver)
    }, REFRESH_DEBOUNCE_MS)
}

function startSearchBroadcastWatcher(): vscode.Disposable {
    return onGatewayEvent((ev) => {
        const raw = ev as unknown as Record<string, unknown>
        if (raw.type === 'search.cdp.frame') {
            handleCdpFrameBroadcast(raw)
            return
        }
        if (raw.type === 'search.cdp.state') {
            handleCdpStateBroadcast(raw)
            return
        }
        if (raw.type === 'search.event') {
            scheduleRefreshAll(true)
            return
        }
        if (ev.type === 'vault-switched') {
            if (ev.client === CLIENT_ID) return
            scheduleRefreshAll(false)
            return
        }
        if (ev.type === 'rpc' && ev.ok && ev.client !== CLIENT_ID) {
            const method = typeof raw.method === 'string' ? raw.method : ''
            const lower = method.toLowerCase()
            if (
                ev.ns === 'search' &&
                lower &&
                lower !== 'health' &&
                lower !== 'info' &&
                lower !== 'status' &&
                !lower.endsWith('.list') &&
                !lower.endsWith('.get') &&
                !lower.startsWith('cdp.')
            ) {
                scheduleRefreshAll(false)
            }
        }
    })
}

async function setServerUrlCommand(): Promise<void> {
    const current = vscode.workspace.getConfiguration('unisearch').get<string>('serverUrl') ?? 'auto'
    const value = await vscode.window.showInputBox({
        prompt: 'UniEngine Server 地址 (POST /rpc + WS /ws)',
        value: current,
        placeHolder: 'auto 或 http://127.0.0.1:47290',
        validateInput: (val) => {
            const trimmed = val.trim()
            if (!trimmed || trimmed === 'auto') return undefined
            if (!/^https?:\/\/.+/i.test(trimmed)) return '格式应为 http://host:port 或 auto'
            return undefined
        },
    })
    if (!value || value.trim() === current) return
    await vscode.workspace
        .getConfiguration('unisearch')
        .update('serverUrl', value.trim(), vscode.ConfigurationTarget.Global)
}

async function quickSearchCommand(): Promise<void> {
    const value = await vscode.window.showInputBox({
        prompt: '输入研究关键词或网址',
        placeHolder: '例如：FlashAttention-3 或 https://arxiv.org',
    })
    if (!value || !value.trim()) return
    await openUniSearchPanel({ view: 'browser', input: value.trim() })
}

export function activate(context: vscode.ExtensionContext): void {
    sidebarProvider = new UniSearchSidebarProvider(async (msg) => {
        const type = typeof msg.type === 'string' ? msg.type : ''
        switch (type) {
            case 'ready':
            case 'refresh': {
                await refreshSidebarAndStatus(true)
                break
            }
            case 'reconnect': {
                await refreshSidebarAndStatus(false)
                break
            }
            case 'openBrowser': {
                await openUniSearchPanel({ view: 'browser' })
                break
            }
            case 'openObserver': {
                await openUniSearchPanel({ view: 'observer' })
                break
            }
            case 'quickSearch': {
                const input = typeof msg.input === 'string' ? msg.input.trim() : ''
                if (input) {
                    await openUniSearchPanel({ view: 'browser', input })
                }
                break
            }
            case 'openUrl': {
                const url = typeof msg.url === 'string' ? msg.url.trim() : ''
                const title = typeof msg.title === 'string' ? msg.title : undefined
                if (url) {
                    await openUniSearchPanel({ view: 'browser', url, title })
                }
                break
            }
            case 'inspectEvent': {
                const eventId = typeof msg.eventId === 'string' ? msg.eventId : undefined
                await openUniSearchPanel({ view: 'observer', inspectEventId: eventId })
                break
            }
            case 'createUswlCollection': {
                const rawName = await vscode.window.showInputBox({
                    prompt: '新建网址集合 (.uswl)',
                    placeHolder: '例如：核心论文参考',
                    validateInput: (val) => (val.trim() ? undefined : '集合名称不能为空'),
                })
                if (!rawName || !rawName.trim()) break
                try {
                    await searchUswlUpsert({ name: rawName.trim(), links: [] })
                    scheduleRefreshAll(false)
                } catch (err) {
                    void vscode.window.showWarningMessage(`创建网址集合失败：${gatewayErrorMessage(err)}`)
                }
                break
            }
            case 'deleteUswlCollection': {
                const name = typeof msg.name === 'string' ? msg.name : ''
                const relPath = typeof msg.relPath === 'string' ? msg.relPath : undefined
                if (!name && !relPath) break
                const confirm = await vscode.window.showWarningMessage(
                    `确定删除网址集合「${name || relPath}」？`,
                    { modal: true },
                    '删除',
                )
                if (confirm !== '删除') break
                try {
                    await searchUswlDelete({ name, relPath })
                    scheduleRefreshAll(false)
                } catch (err) {
                    void vscode.window.showWarningMessage(`删除网址集合失败：${gatewayErrorMessage(err)}`)
                }
                break
            }
            case 'removeUswlLink': {
                const name = typeof msg.name === 'string' ? msg.name : ''
                const relPath = typeof msg.relPath === 'string' ? msg.relPath : undefined
                const url = typeof msg.url === 'string' ? msg.url : undefined
                const id = typeof msg.id === 'string' ? msg.id : undefined
                if (!name && !relPath) break
                try {
                    await searchUswlRemoveLink({ name, relPath, url, id })
                    scheduleRefreshAll(false)
                } catch (err) {
                    void vscode.window.showWarningMessage(`移除链接失败：${gatewayErrorMessage(err)}`)
                }
                break
            }
            case 'openArtifactFile': {
                const relPath = typeof msg.relPath === 'string' ? msg.relPath : ''
                if (relPath) {
                    await openArtifactFileInEditor(relPath)
                }
                break
            }
            case 'removeBookmark': {
                const id = typeof msg.id === 'string' ? msg.id : undefined
                const url = typeof msg.url === 'string' ? msg.url : undefined
                try {
                    await searchBookmarksRemove({ id, url })
                    scheduleRefreshAll(false)
                } catch (err) {
                    void vscode.window.showWarningMessage(`移除书签失败：${gatewayErrorMessage(err)}`)
                }
                break
            }
        }
    })

    bottomTabsProvider = new UniSearchBottomTabsProvider(async (msg) => {
        const type = typeof msg.type === 'string' ? msg.type : ''
        switch (type) {
            case 'ready': {
                bottomTabsProvider?.pushTabs(getBrowserTabsSnapshot(), getBrowserMode())
                break
            }
            case 'newTab': {
                await createNewTabAndOpenBrowser()
                break
            }
            case 'selectTab': {
                const tabId = typeof msg.tabId === 'string' ? msg.tabId : ''
                if (tabId) {
                    await selectTabAndOpenBrowser(tabId)
                }
                break
            }
            case 'closeTab': {
                const tabId = typeof msg.tabId === 'string' ? msg.tabId : ''
                if (tabId) {
                    await closeTabFromSidebar(tabId)
                }
                break
            }
            case 'switchBrowserMode': {
                const mode = msg.mode === 'cdp' ? 'cdp' : 'reader'
                await switchBrowserModeFromBottom(mode)
                break
            }
        }
    })

    const sidebarView = vscode.window.registerWebviewViewProvider(
        UniSearchSidebarProvider.viewType,
        sidebarProvider,
        { webviewOptions: { retainContextWhenHidden: true } },
    )

    const bottomTabsView = vscode.window.registerWebviewViewProvider(
        UniSearchBottomTabsProvider.viewType,
        bottomTabsProvider,
        { webviewOptions: { retainContextWhenHidden: true } },
    )

    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 86)
    statusBarItem.name = 'UniSearch Server'
    statusBarItem.text = '$(globe) UniSearch'
    statusBarItem.command = 'unisearch.openBrowser'
    statusBarItem.show()

    const broadcastWatcher = startSearchBroadcastWatcher()
    setBrowserMutationListener(() => scheduleRefreshAll(false))
    setBrowserTabsChangeListener((tabState, mode) => {
        bottomTabsProvider?.pushTabs(tabState, mode)
    })

    context.subscriptions.push(
        sidebarView,
        bottomTabsView,
        statusBarItem,
        broadcastWatcher,
        vscode.commands.registerCommand('unisearch.openBrowser', (arg?: OpenPanelOptions) =>
            void openUniSearchPanel({ view: 'browser', ...(arg || {}) }),
        ),
        vscode.commands.registerCommand('unisearch.openObserver', (arg?: OpenPanelOptions) =>
            void openUniSearchPanel({ view: 'observer', ...(arg || {}) }),
        ),
        vscode.commands.registerCommand('unisearch.quickSearch', () => void quickSearchCommand()),
        vscode.commands.registerCommand('unisearch.refresh', () => scheduleRefreshAll(false)),
        vscode.commands.registerCommand('unisearch.setServerUrl', () => void setServerUrlCommand()),
        vscode.commands.registerCommand('unisearch.checkServer', () => void refreshSidebarAndStatus(false)),
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('unisearch.serverUrl') || e.affectsConfiguration('unimap.serverUrl')) {
                resetGatewayClient()
                scheduleRefreshAll(false)
            }
        }),
        new vscode.Disposable(() => {
            if (refreshTimer) clearTimeout(refreshTimer)
            refreshTimer = null
            setBrowserMutationListener(null)
            setBrowserTabsChangeListener(null)
        }),
    )

    void refreshSidebarAndStatus(true)
}

export function deactivate(): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = null
    disposeBrowserPanel()
    disposeGatewayClient()
}
