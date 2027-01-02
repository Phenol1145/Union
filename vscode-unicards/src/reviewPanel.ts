import * as vscode from 'vscode'
import { gatewayClient, gatewayErrorMessage } from './gateway'
import { inspectCardLineage } from './lineageInspector'
import { renderReviewHtml, type ReviewState, type ReviewSessionState } from './reviewHtml'
import type { CardsNoteType, CardsQueueItem, LectureSummary } from '@uni/gateway-client'

/**
 * 复习会话面板（扩展宿主侧）· 使用模式
 *
 * - Lecture-first 队列与统计作用域（支持 lectureId 过滤，兼容 deckId 回退）
 * - 三阶段会话：start（开始页面）-> reviewing（复习中 + 进度条）-> finished（结束摘要）
 * - 头部展示当前卡片所属全部 Lecture pills（跨 Lecture 共享关系直观可见）
 * - 内联快速编辑（quickSave）：cards.upsertNote 后整链刷新
 */

const VIEW_TYPE = 'unianki.review'

export interface ReviewOpenOptions {
    lectureId?: string
    lectureName?: string
    deckId?: string
    deckName?: string
}

/** 全新会话统计（开始页面态） */
function freshSession(): ReviewSessionState {
    return {
        phase: 'start',
        total: 0,
        done: 0,
        remaining: 0,
        ratings: { 1: 0, 2: 0, 3: 0, 4: 0 },
        buried: 0,
        suspended: 0,
        startedAt: null,
        finishedAt: null,
    }
}

/** 最近一次卡片动作（undo 时尽力回滚本轮统计；服务端 undo 仅还原答题） */
type LastAction = { kind: 'rate'; rating: 1 | 2 | 3 | 4 } | { kind: 'bury' } | { kind: 'suspend' }

export class ReviewPanel {
    public static current: ReviewPanel | null = null

    private readonly panel: vscode.WebviewPanel
    private queue: CardsQueueItem[] = []
    private lectureId: string | undefined
    private deckId: string | undefined
    private deckName = '全部 Lectures'
    private counts = { new: 0, learning: 0, due: 0 }
    private totalInDeck = 0
    private lectures: Array<{ id: string; name: string }> = []
    private decks: Array<{ id: string; name: string }> = []
    private models: CardsNoteType[] = []
    private canUndo = false
    private message = ''
    public dispose(): void {
        if (!this.disposed) this.panel.dispose()
    }

    private disposed = false
    private session: ReviewSessionState = freshSession()
    private lastAction: LastAction | null = null

    public static async open(
        optionsOrDeckId?: string | ReviewOpenOptions,
        legacyDeckName?: string,
    ): Promise<ReviewPanel | null> {
        const opts: ReviewOpenOptions =
            typeof optionsOrDeckId === 'object' && optionsOrDeckId !== null
                ? optionsOrDeckId
                : { deckId: optionsOrDeckId, deckName: legacyDeckName }
        const scopeName =
            opts.lectureName ??
            opts.deckName ??
            (opts.lectureId ? 'Lecture' : opts.deckId ? '牌组' : '全部 Lectures')

        if (ReviewPanel.current && !ReviewPanel.current.disposed) {
            ReviewPanel.current.lectureId = opts.lectureId
            ReviewPanel.current.deckId = opts.deckId
            ReviewPanel.current.deckName = scopeName
            ReviewPanel.current.session = freshSession() // 打开新作用域 -> 回到开始页面
            ReviewPanel.current.updateTitle()
            ReviewPanel.current.panel.reveal()
            await ReviewPanel.current.reload()
            return ReviewPanel.current
        }
        const panel = vscode.window.createWebviewPanel(
            VIEW_TYPE,
            `UniAnki · ${scopeName}`,
            vscode.ViewColumn.One,
            { enableScripts: true, retainContextWhenHidden: true },
        )
        const instance = new ReviewPanel(panel, opts.lectureId, opts.deckId, scopeName)
        ReviewPanel.current = instance
        await instance.init()
        return instance
    }

    private constructor(
        panel: vscode.WebviewPanel,
        lectureId: string | undefined,
        deckId: string | undefined,
        deckName: string,
    ) {
        this.panel = panel
        this.lectureId = lectureId
        this.deckId = deckId
        this.deckName = deckName
        panel.onDidDispose(() => {
            this.disposed = true
            if (ReviewPanel.current === this) ReviewPanel.current = null
        })
        panel.webview.onDidReceiveMessage((msg) => void this.onMessage(msg))
    }

    private updateTitle(): void {
        if (this.disposed) return
        this.panel.title = `UniAnki · ${this.deckName || '复习'}`
    }

    private async init(): Promise<void> {
        this.panel.webview.html = renderReviewHtml(this.buildState())
        await this.reload()
    }

    /** 收到外部 cards 广播时的联动刷新入口 */
    public async reload(): Promise<void> {
        if (this.disposed) return
        try {
            const client = gatewayClient()
            const [queue, models] = await Promise.all([
                client.cards.getQueue({
                    lectureId: this.lectureId,
                    deckId: this.lectureId ? undefined : this.deckId,
                    limit: 50,
                }),
                client.cards.listModels().catch(() => [] as CardsNoteType[]),
            ])
            this.queue = queue
            this.models = models
            await this.refreshCounts()
            this.message = ''
        } catch (err) {
            this.message = gatewayErrorMessage(err)
        }
        this.updateTitle()
        this.pushState()
    }

    private async refreshCounts(): Promise<void> {
        try {
            const client = gatewayClient()
            const [lectures, decks, stats] = await Promise.all([
                client.cards.listLectures().catch(() => [] as LectureSummary[]),
                client.cards.listDecks().catch(() => []),
                client.cards
                    .stats({
                        lectureId: this.lectureId,
                        deckId: this.lectureId ? undefined : this.deckId,
                        days: 30,
                    })
                    .catch(() => null),
            ])
            this.lectures = lectures.map((l) => ({ id: l.id, name: l.name }))
            this.decks = decks.map((d) => ({ id: d.id, name: d.name }))

            if (this.lectureId) {
                const lec = lectures.find((l) => l.id === this.lectureId)
                if (lec) {
                    this.deckName = lec.name
                    this.counts = {
                        new: lec.newCount,
                        learning: lec.learningCount,
                        due: lec.dueCount,
                    }
                    this.totalInDeck = lec.totalCount
                } else if (stats) {
                    this.counts = {
                        new: stats.breakdown.new,
                        learning: stats.breakdown.learning,
                        due: stats.breakdown.review,
                    }
                    this.totalInDeck = stats.breakdown.total
                }
            } else if (this.deckId) {
                const source = decks.filter(
                    (d) =>
                        d.id === this.deckId ||
                        d.name.startsWith(`${decks.find((x) => x.id === this.deckId)?.name ?? '\0'}::`),
                )
                this.counts = source.reduce(
                    (acc, d) => ({
                        new: acc.new + d.newCount,
                        learning: acc.learning + d.learningCount,
                        due: acc.due + d.dueCount,
                    }),
                    { new: 0, learning: 0, due: 0 },
                )
                this.totalInDeck = source.reduce((acc, d) => acc + (d.totalCount ?? 0), 0)
                const deck = decks.find((d) => d.id === this.deckId)
                if (deck) this.deckName = deck.name
            } else {
                // 全部范围：以 deck 物理分区汇总（避免跨 Lecture 共享卡重复计数）
                if (decks.length > 0) {
                    this.counts = decks.reduce(
                        (acc, d) => ({
                            new: acc.new + d.newCount,
                            learning: acc.learning + d.learningCount,
                            due: acc.due + d.dueCount,
                        }),
                        { new: 0, learning: 0, due: 0 },
                    )
                    this.totalInDeck = decks.reduce((acc, d) => acc + (d.totalCount ?? 0), 0)
                } else if (stats) {
                    this.counts = {
                        new: stats.breakdown.new,
                        learning: stats.breakdown.learning,
                        due: stats.breakdown.review,
                    }
                    this.totalInDeck = stats.breakdown.total
                }
                if (this.deckName === '牌组' || this.deckName === '全部牌组') {
                    this.deckName = '全部 Lectures'
                }
            }
        } catch {
            // 计数失败不阻塞复习
        }
    }

    /** 兄弟视图联动：卡片浏览器 / 学习统计 / 侧栏 Lecture 树（fire-and-forget） */
    private refreshSiblings(): void {
        void import('./browserPanel').then(({ BrowserPanel }) => BrowserPanel.current?.reload())
        void import('./statsPanel').then(({ StatsPanel }) => StatsPanel.current?.reload())
        void vscode.commands.executeCommand('unianki.refresh')
    }

    /** 进入复习中阶段（startSession / restartSession 共用） */
    private beginSession(): void {
        this.session = {
            ...freshSession(),
            phase: 'reviewing',
            total: this.queue.length,
            startedAt: Date.now(),
        }
        this.lastAction = null
        this.message = ''
    }

    /**
     * 队列耗尽时向服务端补拉：有新到期卡则延续本轮（total 顺延），
     * 否则进入结束页面。返回是否已结束。
     */
    private async refillOrFinish(): Promise<boolean> {
        const fresh = await gatewayClient()
            .cards.getQueue({
                lectureId: this.lectureId,
                deckId: this.lectureId ? undefined : this.deckId,
                limit: 50,
            })
            .catch(() => this.queue)
        this.queue = fresh
        if (fresh.length > 0) {
            this.session.total = Math.max(this.session.total, this.session.done + fresh.length)
            return false
        }
        this.session.phase = 'finished'
        this.session.finishedAt = Date.now()
        this.refreshSiblings()
        return true
    }

    private buildState(): ReviewState {
        const reviewing = this.session.phase === 'reviewing'
        const item = reviewing ? this.queue[0] : undefined
        const model = item ? this.models.find((m) => m.id === item.note.modelId) : undefined
        return {
            deckName: this.deckName,
            lectureId: this.lectureId,
            counts: this.counts,
            queueCount: this.queue.length,
            totalInDeck: this.totalInDeck,
            lectures: this.lectures,
            decks: this.decks,
            models: this.models.map((m) => ({ id: m.id, name: m.name, type: m.type, fields: m.fields })),
            item: item
                ? {
                    cardId: item.card.id,
                    noteId: item.note.id,
                    front: item.renderedFront,
                    back: item.renderedBack,
                    sourcePointer: item.note.sourcePointer,
                    flag: item.card.flag,
                    ord: item.card.ord,
                    modelId: item.note.modelId,
                    deckId: item.note.deckId,
                    lectureIds: item.lectureIds ?? [],
                    lectureNames: item.lectureNames ?? [],
                    fields: item.note.fields,
                    tags: item.note.tags,
                    modelFields: model ? model.fields : Object.keys(item.note.fields),
                    previews: {
                        '1': { intervalText: item.previews[1].intervalText, nextState: item.previews[1].nextState },
                        '2': { intervalText: item.previews[2].intervalText, nextState: item.previews[2].nextState },
                        '3': { intervalText: item.previews[3].intervalText, nextState: item.previews[3].nextState },
                        '4': { intervalText: item.previews[4].intervalText, nextState: item.previews[4].nextState },
                    },
                }
                : null,
            flipped: false,
            canUndo: this.canUndo,
            session: {
                ...this.session,
                remaining: Math.max(0, this.session.total - this.session.done),
            },
            message: this.message,
        }
    }

    private pushState(): void {
        if (!this.disposed) void this.panel.webview.postMessage({ type: 'state', state: this.buildState() })
    }

    private async onMessage(msg: {
        type: string
        rating?: number
        flag?: number
        mode?: 'use' | 'edit'
        noteId?: string
        sourcePointer?: string
        editor?: {
            noteId?: string
            modelId?: string
            deckId?: string
            lectureIds?: string[]
            fields?: Record<string, string>
            tags?: string
            sourcePointer?: string
        }
    }): Promise<void> {
        const client = gatewayClient()
        try {
            switch (msg.type) {
                case 'ready': {
                    this.pushState()
                    return
                }
                // ---------- 使用模式三阶段会话 ----------
                case 'startSession': {
                    if (this.queue.length === 0) {
                        this.message = '当前没有待学卡片：可导入演示数据、新建 Lecture，或进入编辑模式添加。'
                        break
                    }
                    this.beginSession()
                    break
                }
                case 'endSession': {
                    if (this.session.phase === 'reviewing') {
                        this.session.phase = 'finished'
                        this.session.finishedAt = Date.now()
                    }
                    break
                }
                case 'restartSession': {
                    const fresh = await client.cards
                        .getQueue({
                            lectureId: this.lectureId,
                            deckId: this.lectureId ? undefined : this.deckId,
                            limit: 50,
                        })
                        .catch(() => this.queue)
                    this.queue = fresh
                    if (fresh.length > 0) {
                        this.beginSession()
                    } else {
                        this.session = freshSession()
                        await this.refreshCounts()
                        this.message = '当前没有待学卡片，稍后再来或进入编辑模式添加。'
                    }
                    break
                }
                case 'backToStart': {
                    this.session = freshSession()
                    await this.reload()
                    return
                }
                // ---------- 模式切换：使用模式 / 编辑模式 ----------
                case 'switchToEdit':
                case 'switchMode': {
                    if (msg.type === 'switchMode' && msg.mode !== 'edit') return
                    const { openBrowserPanel } = await import('./browserPanel')
                    const focusNoteId = this.queue[0]?.note.id
                    await openBrowserPanel(
                        focusNoteId
                            ? {
                                editMode: true,
                                lectureId: this.lectureId,
                                lectureName: this.deckName,
                                deckId: this.deckId,
                                focusNoteId,
                            }
                            : {
                                editMode: true,
                                lectureId: this.lectureId,
                                lectureName: this.deckName,
                                deckId: this.deckId,
                                openBlank: true,
                                blankForLectureId: this.lectureId,
                                blankForDeckId: this.deckId,
                            },
                    )
                    return
                }
                case 'openStats': {
                    const { StatsPanel } = await import('./statsPanel')
                    await StatsPanel.open({
                        lectureId: this.lectureId,
                        lectureName: this.deckName,
                        deckId: this.deckId,
                    })
                    return
                }
                case 'rate': {
                    const current = this.queue[0]
                    if (!current || this.session.phase !== 'reviewing') return
                    const rating = (msg.rating ?? 3) as 1 | 2 | 3 | 4
                    const result = await client.cards.answer({ cardId: current.card.id, rating })
                    this.canUndo = true
                    this.lastAction = { kind: 'rate', rating }
                    this.queue.shift()
                    if (
                        result.next &&
                        this.queue.length === 0 &&
                        (!this.lectureId || result.next.lectureIds?.includes(this.lectureId))
                    ) {
                        this.queue.push(result.next)
                    }
                    this.session.done += 1
                    this.session.ratings[rating] += 1
                    await this.refreshCounts()
                    if (this.queue.length === 0) {
                        await this.refillOrFinish()
                    }
                    break
                }
                case 'undo': {
                    const undone = await client.cards.undo()
                    this.canUndo = undone.restored ? true : this.canUndo
                    if (undone.restored) {
                        if (this.lastAction?.kind === 'rate') {
                            this.session.done = Math.max(0, this.session.done - 1)
                            this.session.ratings[this.lastAction.rating] = Math.max(
                                0,
                                this.session.ratings[this.lastAction.rating] - 1,
                            )
                        }
                        this.lastAction = null
                        if (this.session.phase === 'finished') {
                            this.session.phase = 'reviewing'
                            this.session.finishedAt = null
                        }
                        await this.reload()
                        vscode.window.showInformationMessage('UniAnki：已撤销上次作答。')
                    }
                    return
                }
                case 'bury':
                case 'suspend': {
                    const current = this.queue[0]
                    if (!current || this.session.phase !== 'reviewing') return
                    await client.cards.setCardState({
                        cardIds: [current.card.id],
                        ...(msg.type === 'bury' ? { buried: true } : { suspended: true }),
                    })
                    this.queue.shift()
                    this.session.done += 1
                    this.lastAction = msg.type === 'bury' ? { kind: 'bury' } : { kind: 'suspend' }
                    if (msg.type === 'bury') {
                        this.session.buried += 1
                        this.message = '已埋藏，明天再见'
                    } else {
                        this.session.suspended += 1
                        this.message = '已暂停（中止）该卡片'
                    }
                    await this.refreshCounts()
                    this.refreshSiblings()
                    if (this.queue.length === 0) await this.refillOrFinish()
                    break
                }
                case 'flag': {
                    const current = this.queue[0]
                    if (!current || this.session.phase !== 'reviewing') return
                    await client.cards.setCardState({ cardIds: [current.card.id], flag: msg.flag ?? 0 })
                    current.card.flag = msg.flag ?? 0
                    break
                }
                case 'quickSave': {
                    const editor = msg.editor
                    if (!editor?.noteId || !editor.modelId || !editor.fields) return
                    const result = await client.cards.upsertNote({
                        id: editor.noteId,
                        modelId: editor.modelId,
                        deckId: editor.deckId || undefined,
                        lectureIds: editor.lectureIds,
                        fields: editor.fields,
                        tags: editor.tags ? editor.tags.split(/[\s,]+/).filter(Boolean) : [],
                        sourcePointer: editor.sourcePointer || undefined,
                    })
                    vscode.window.showInformationMessage(
                        `UniAnki：已保存「${truncate(Object.values(result.note.fields)[0] ?? result.note.id)}」（${result.cards.length} 张卡）`,
                    )
                    await this.reload()
                    const [{ BrowserPanel }, { StatsPanel }] = await Promise.all([
                        import('./browserPanel'),
                        import('./statsPanel'),
                    ])
                    void BrowserPanel.current?.reload()
                    void StatsPanel.current?.reload()
                    void vscode.commands.executeCommand('unianki.refresh')
                    return
                }
                case 'edit': {
                    const current = this.session.phase === 'reviewing' ? this.queue[0] : undefined
                    const { openBrowserPanel } = await import('./browserPanel')
                    await openBrowserPanel(
                        current
                            ? {
                                editMode: true,
                                focusNoteId: current.note.id,
                                lectureId: this.lectureId,
                                lectureName: this.deckName,
                                deckId: this.deckId,
                            }
                            : {
                                editMode: true,
                                lectureId: this.lectureId,
                                lectureName: this.deckName,
                                deckId: this.deckId,
                                openBlank: true,
                                blankForLectureId: this.lectureId,
                                blankForDeckId: this.deckId,
                            },
                    )
                    return
                }
                case 'source': {
                    const current = this.queue[0]
                    if (current?.note.sourcePointer) await openSourcePointer(current.note.sourcePointer, current.note.id)
                    return
                }
                case 'inspectLineage': {
                    const current = this.queue[0]
                    const noteId = msg.noteId ?? current?.note.id
                    const sourcePointer = msg.sourcePointer ?? current?.note.sourcePointer
                    if (noteId || sourcePointer) {
                        await inspectCardLineage({ noteId, sourcePointer })
                    }
                    return
                }
                case 'newNote': {
                    const { openBrowserPanel } = await import('./browserPanel')
                    await openBrowserPanel({
                        openBlank: true,
                        blankForLectureId: this.lectureId ?? this.queue[0]?.lectureIds?.[0],
                        blankForDeckId: this.deckId ?? this.queue[0]?.deck.id,
                        lectureId: this.lectureId,
                        lectureName: this.deckName,
                    })
                    return
                }
                case 'openBrowser': {
                    const { openBrowserPanel } = await import('./browserPanel')
                    await openBrowserPanel({
                        lectureId: this.lectureId,
                        lectureName: this.deckName,
                        deckId: this.deckId,
                    })
                    return
                }
                case 'createDeck': {
                    await vscode.commands.executeCommand('unianki.createDeck')
                    await this.reload()
                    return
                }
                case 'seedDemo': {
                    const result = await client.cards.seedDemo()
                    vscode.window.showInformationMessage(
                        result.seeded
                            ? `UniAnki：已导入演示数据（${result.addedDecks} 牌组 / ${result.addedCards} 卡片）。`
                            : 'UniAnki：演示数据已存在，未重复导入。',
                    )
                    await this.reload()
                    return
                }
                default:
                    return
            }
            this.message = ''
        } catch (err) {
            this.message = gatewayErrorMessage(err)
        }
        this.pushState()
    }
}

function truncate(text: string, max = 24): string {
    const clean = text.replace(/\s+/g, ' ').trim()
    return clean.length > max ? `${clean.slice(0, max)}…` : clean
}

/** 打开源指针：本地路径优先打开文本；Pointer URI（或本地打开失败且有 noteId）复用跨模态血缘溯源 */
async function openSourcePointer(pointer: string, noteId?: string): Promise<void> {
    const isPointerUri = pointer.startsWith('ptr:') || /^[a-z][a-z0-9+.-]*:\/\//i.test(pointer)
    if (!isPointerUri) {
        const candidates = [
            vscode.Uri.file(pointer),
            vscode.Uri.joinPath(vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file('.'), pointer),
        ]
        for (const uri of candidates) {
            try {
                const doc = await vscode.workspace.openTextDocument(uri)
                await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside)
                return
            } catch {
                // 尝试下一个
            }
        }
    }
    if (isPointerUri || noteId) {
        await inspectCardLineage({ noteId, sourcePointer: pointer })
        return
    }
    void vscode.window.showInformationMessage(`UniAnki：卡片源指针 -> ${pointer}`)
}
