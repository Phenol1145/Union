import * as vscode from 'vscode'
import { gatewayClient, gatewayErrorMessage } from './gateway'
import { CardStripHub, toCardStripRows, type CardStripState } from './cardStripHub'
import { renderCardStripHtml } from './cardStripHtml'

/**
 * UniAnki 底部单行横向卡片缩略导航视图（unianki.bottomCards）
 *
 * - 单行横向卡片条 + 居中平滑跟随 + 绿色相对位置计数器 + 跨 Lecture 共享徽章
 * - 订阅 CardStripHub；若宿主尚未打开 Main Editor，READY 时自动向 Gateway 补拉首批卡片
 * - 转发 SELECT_CARD / STEP_CARD / SEARCH / NEW_NOTE / CARD_ACTION 至 CardStripHub
 */
export class CardStripViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
    public static readonly viewId = 'unianki.bottomCards'

    private view: vscode.WebviewView | undefined
    private readonly disposables: vscode.Disposable[] = []

    constructor() {
        const hub = CardStripHub.getInstance()
        this.disposables.push(
            hub.onDidChangeState((state) => {
                this.postState(state)
            }),
        )
    }

    public resolveWebviewView(webviewView: vscode.WebviewView): void {
        this.view = webviewView
        webviewView.webview.options = {
            enableScripts: true,
        }
        const hub = CardStripHub.getInstance()

        const msgSub = webviewView.webview.onDidReceiveMessage(async (msg: unknown) => {
            if (!msg || typeof msg !== 'object') return
            const data = msg as {
                type?: string
                noteId?: string
                cardId?: string
                cardIds?: string[]
                noteIds?: string[]
                action?: string
                delta?: number
                query?: string
                deckId?: string
                lectureId?: string
            }
            const currentHub = CardStripHub.getInstance()
            switch (data.type) {
                case 'READY': {
                    await this.hydrateIfEmpty()
                    this.postState(currentHub.getState())
                    break
                }
                case 'SELECT_CARD': {
                    if (data.noteId) {
                        await currentHub.selectCard(data.noteId, data.cardId)
                    }
                    break
                }
                case 'STEP_CARD': {
                    const delta = data.delta === -1 ? -1 : 1
                    await currentHub.stepCard(delta)
                    break
                }
                case 'SEARCH': {
                    await currentHub.search(data.query ?? '')
                    break
                }
                case 'NEW_NOTE': {
                    await currentHub.newNote(data.deckId, data.lectureId)
                    break
                }
                case 'CARD_ACTION': {
                    if (data.action && Array.isArray(data.cardIds)) {
                        await currentHub.cardAction(data.action, data.cardIds, data.noteIds)
                    }
                    break
                }
            }
        })

        this.disposables.push(msgSub)
        webviewView.onDidDispose(() => {
            if (this.view === webviewView) {
                this.view = undefined
            }
        })
        webviewView.webview.html = renderCardStripHtml(hub.getState())
    }

    /** 若 Hub 尚未填充卡片（例如单独打开了底部面板），直接经 Gateway 拉取首批卡片 */
    public async hydrateIfEmpty(): Promise<void> {
        const hub = CardStripHub.getInstance()
        const cur = hub.getState()
        if (cur.rows.length > 0 || cur.isNewDraft) return
        await this.refreshFromGateway()
    }

    /** 刷新卡片条内容（Main Editor 未打开时的独立同步入口） */
    public async refreshFromGateway(): Promise<void> {
        const hub = CardStripHub.getInstance()
        const cur = hub.getState()
        try {
            const client = gatewayClient()
            const [lectures, decks, cards] = await Promise.all([
                client.cards.listLectures().catch(() => []),
                client.cards.listDecks().catch(() => []),
                client.cards.listCards({
                    query: cur.query || undefined,
                    lectureId: cur.lectureId,
                    deckId: cur.lectureId ? undefined : cur.deckId,
                    limit: 300,
                }),
            ])
            const stripRows = toCardStripRows(cards)
            const matchedLectureName = cur.lectureId
                ? (lectures.find((l) => l.id === cur.lectureId)?.name ?? cur.lectureName)
                : cur.lectureName
            const matchedDeckName = cur.deckId
                ? (decks.find((d) => d.id === cur.deckId)?.name ?? cur.deckName)
                : (cur.deckName ?? '全部 Lectures')
            hub.updateState({
                lectureName: matchedLectureName ?? (cur.lectureId ? undefined : '全部 Lectures'),
                deckName: matchedDeckName,
                rows: stripRows,
                total: stripRows.length,
                message: '',
            })
        } catch (err) {
            hub.updateState({
                message: gatewayErrorMessage(err),
            })
        }
    }

    private postState(state: CardStripState): void {
        if (!this.view) return
        void this.view.webview.postMessage({
            type: 'STRIP_STATE',
            state,
        })
    }

    public dispose(): void {
        for (const d of this.disposables) d.dispose()
        this.disposables.length = 0
    }
}
