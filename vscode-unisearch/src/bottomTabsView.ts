import * as crypto from 'crypto'
import * as vscode from 'vscode'
import { buildBottomTabsHtml } from './bottomTabsHtml'
import type { BrowserRenderMode, TabListSnapshot } from './searchHelpers'

export type BottomTabsMessageHandler = (msg: Record<string, unknown>) => void | Promise<void>

/**
 * UniSearch BottomPanel Tab Manager webview provider (`unisearch.bottomTabs`).
 *
 * Attaches `onDidReceiveMessage` BEFORE assigning `webview.html` so no early
 * `ready` message is ever dropped.
 */
export class UniSearchBottomTabsProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'unisearch.bottomTabs'

    private view: vscode.WebviewView | undefined
    private latestTabs: TabListSnapshot | null = null
    private latestMode: BrowserRenderMode = 'reader'

    constructor(private readonly onMessage: BottomTabsMessageHandler) {}

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken,
    ): void {
        this.view = webviewView
        webviewView.webview.options = {
            enableScripts: true,
        }

        webviewView.webview.onDidReceiveMessage((msg) => {
            if (msg && typeof msg === 'object') {
                void this.onMessage(msg as Record<string, unknown>)
            }
        })

        webviewView.onDidDispose(() => {
            if (this.view === webviewView) {
                this.view = undefined
            }
        })

        const nonce = crypto.randomBytes(16).toString('hex')
        webviewView.webview.html = buildBottomTabsHtml(nonce, webviewView.webview.cspSource)

        if (this.latestTabs) {
            this.pushTabs(this.latestTabs, this.latestMode)
        } else {
            this.pushMode(this.latestMode)
        }
    }

    public pushTabs(tabState: TabListSnapshot, browserMode?: BrowserRenderMode): void {
        this.latestTabs = tabState
        if (browserMode) {
            this.latestMode = browserMode
        }
        if (!this.view) return
        void this.view.webview.postMessage({
            type: 'tabs',
            tabs: tabState.tabs,
            activeTabId: tabState.activeTabId,
            browserMode: this.latestMode,
        })
    }

    public pushMode(browserMode: BrowserRenderMode): void {
        this.latestMode = browserMode
        if (!this.view) return
        void this.view.webview.postMessage({
            type: 'mode',
            browserMode,
        })
    }

    public hasView(): boolean {
        return Boolean(this.view)
    }
}
