import * as crypto from 'crypto'
import * as vscode from 'vscode'
import type { LabOverviewSnapshot } from './gateway'
import { buildSidebarHtml } from './sidebarHtml'

export type SidebarMessageHandler = (msg: Record<string, unknown>) => void | Promise<void>

/**
 * UniLab Activity Bar sidebar webview provider (`unilab.sidebar`).
 */
export class UniLabSidebarProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'unilab.sidebar'

    private view: vscode.WebviewView | undefined
    private latestSnapshot: LabOverviewSnapshot | null = null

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
        webviewView.webview.onDidReceiveMessage((msg) => {
            if (msg && typeof msg === 'object') {
                void this.onMessage(msg as Record<string, unknown>)
            }
        })

        const nonce = crypto.randomBytes(16).toString('hex')
        webviewView.webview.html = buildSidebarHtml(nonce, webviewView.webview.cspSource)

        webviewView.onDidDispose(() => {
            if (this.view === webviewView) {
                this.view = undefined
            }
        })

        if (this.latestSnapshot) {
            this.pushOverview(this.latestSnapshot)
        }
    }

    public pushOverview(snapshot: LabOverviewSnapshot): void {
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
