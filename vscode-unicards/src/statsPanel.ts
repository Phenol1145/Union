import * as vscode from 'vscode'
import { gatewayClient } from './gateway'
import { renderStatsHtml, type StatsState } from './statsHtml'

/**
 * 学习统计面板（扩展宿主侧）：cards.stats 拉取 → webview 渲染 KPI + 热力图 + 分布
 */

const VIEW_TYPE = 'unianki.stats'

export interface StatsOpenOptions {
    lectureId?: string
    lectureName?: string
    deckId?: string
}

export class StatsPanel {
    public static current: StatsPanel | null = null

    private readonly panel: vscode.WebviewPanel
    private lectureId: string | undefined
    private deckId: string | undefined
    private lectureName: string | undefined
    private state: StatsState = {
        todayReviewed: 0,
        retention: 0,
        breakdown: { new: 0, learning: 0, review: 0, suspended: 0, buried: 0, total: 0 },
        heatmap: Array.from({ length: 30 }, (_, i) => ({
            date: new Date(Date.now() - (29 - i) * 86_400_000).toISOString().slice(0, 10),
            count: 0,
        })),
    }
    public dispose(): void {
        if (!this.disposed) this.panel.dispose()
    }

    private disposed = false

    public static async open(options: StatsOpenOptions = {}): Promise<StatsPanel | null> {
        if (StatsPanel.current && !StatsPanel.current.disposed) {
            StatsPanel.current.lectureId = options.lectureId
            StatsPanel.current.deckId = options.deckId
            StatsPanel.current.lectureName = options.lectureName
            StatsPanel.current.updateTitle()
            StatsPanel.current.panel.reveal()
            await StatsPanel.current.reload()
            return StatsPanel.current
        }
        const panel = vscode.window.createWebviewPanel(
            VIEW_TYPE,
            options.lectureName ? `UniAnki · 学习统计 (${options.lectureName})` : 'UniAnki · 学习统计',
            vscode.ViewColumn.One,
            { enableScripts: true, retainContextWhenHidden: true },
        )
        const instance = new StatsPanel(panel, options)
        StatsPanel.current = instance
        await instance.init()
        return instance
    }

    private constructor(panel: vscode.WebviewPanel, options: StatsOpenOptions) {
        this.panel = panel
        this.lectureId = options.lectureId
        this.deckId = options.deckId
        this.lectureName = options.lectureName
        panel.onDidDispose(() => {
            this.disposed = true
            if (StatsPanel.current === this) StatsPanel.current = null
        })
        panel.webview.onDidReceiveMessage((msg) => {
            if (msg?.type === 'ready') void this.reload()
        })
    }

    private updateTitle(): void {
        if (this.disposed) return
        this.panel.title = this.lectureName
            ? `UniAnki · 学习统计 (${this.lectureName})`
            : 'UniAnki · 学习统计'
    }

    private async init(): Promise<void> {
        this.panel.webview.html = renderStatsHtml(this.state)
        await this.reload()
    }

    /** 外部联动刷新入口（cards 广播后由扩展调用） */
    public async reload(): Promise<void> {
        if (this.disposed) return
        try {
            this.state = await gatewayClient().cards.stats({
                lectureId: this.lectureId,
                deckId: this.lectureId ? undefined : this.deckId,
                days: 30,
            })
        } catch {
            // 保留上一次数据
        }
        if (!this.disposed) void this.panel.webview.postMessage({ type: 'state', state: this.state })
    }
}
