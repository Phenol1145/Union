import * as crypto from 'crypto'
import * as vscode from 'vscode'
import type { DesignOverviewSnapshot } from './gateway'
import { buildSidebarHtml } from './sidebarHtml'

export type SidebarMessageHandler = (msg: Record<string, unknown>) => void | Promise<void>

/**
 * UniDesign Activity Bar sidebar webview provider (`unidesign.sidebar`).
 */
export class UniDesignSidebarProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'unidesign.sidebar'

    private view: vscode.WebviewView | undefined
    private latestSnapshot: DesignOverviewSnapshot | null = null

    constructor(private readonly onMessage: SidebarMessageHandler) {}

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken,
    ): void {
        this.view = webviewView
        webviewView.webview.options = {
            enableScripts: true,
        }

        // Attach message & dispose listeners BEFORE assigning webview.html so
        // fast boot messages (e.g. `ready`) are never dropped.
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
        webviewView.webview.html = buildSidebarHtml(nonce, webviewView.webview.cspSource)

        if (this.latestSnapshot) {
            this.pushOverview(this.latestSnapshot)
        }
    }

    public pushOverview(snapshot: DesignOverviewSnapshot): void {
        this.latestSnapshot = snapshot
        if (!this.view) return
        void this.view.webview.postMessage({
            type: 'overview',
            ...snapshot,
        })
    }

    public hasView(): boolean {
        return Boolean(this.view)
    }
}
