import * as vscode from 'vscode'
import { gatewayClient, gatewayErrorMessage } from './gateway'
import { inspectCardLineage } from './lineageInspector'
import { renderBrowserHtml, type BrowserState, type BrowserEditorState, type BrowserViewMode } from './browserHtml'
import { validateDeckName } from './decksView'
import { CardStripHub, computeSteppedIndex, formatDueText, resolveSingleActiveCardIndex, toCardStripRows } from './cardStripHub'
import { hasNonEmptyFieldContent } from './editorHelpers'
import type { CardsCardRow, CardsDeck, CardsNoteType, LectureSummary } from '@uni/gateway-client'

/**
 * 卡片浏览器 + 专注卡片编辑工作室（扩展宿主侧）
 *
 * - Lecture-first M:N 组织：listLectures + setNoteLectures + upsertLecture
 * - 700ms 防抖静默自动保存（saveNote silent/autoSave -> autoSaved 轻量响应，零焦点丢失）
 * - 切卡自动 flush 未保存修改（无模态打断，仅校验/网络失败时提示）
 * - 模板工坊（Template Studio）：upsertModel / deleteModel / previewNote
 */

const VIEW_TYPE = 'unianki.browser'

export interface BrowserOpenOptions {
    lectureId?: string
    lectureName?: string
    deckId?: string
    deckName?: string
    focusNoteId?: string
    focusCardId?: string
    blankForLectureId?: string
    blankForDeckId?: string
    openBlank?: boolean
    query?: string
    /** 编辑模式：面板标题标注编辑模式，且编辑器抽屉保证自动打开 */
    editMode?: boolean
    viewMode?: BrowserViewMode
    openTemplateStudio?: boolean
}

/** 便捷打开入口（复习面板 / 命令复用） */
export async function openBrowserPanel(options: BrowserOpenOptions = {}): Promise<BrowserPanel | null> {
    return BrowserPanel.open(options)
}

export class BrowserPanel {
    public static current: BrowserPanel | null = null

    private readonly panel: vscode.WebviewPanel
    private lectures: LectureSummary[] = []
    private decks: CardsDeck[] = []
    private models: CardsNoteType[] = []
    private rows: CardsCardRow[] = []
    private total = 0
    private query = ''
    private lectureId: string | undefined
    private lectureName: string | undefined
    private deckId: string | undefined
    private deckName: string | undefined
    private editMode = false
    private viewMode: BrowserViewMode = 'focused'
    private selectedNoteId: string | null = null
    private selectedCardIds: string[] = []
    private editor: BrowserEditorState | null = null
    private message = ''
    private pendingTemplateStudio = false
    public dispose(): void {
        if (!this.disposed) this.panel.dispose()
    }

    private disposed = false
    private unregisterStripActions: (() => void) | null = null

    public static async open(options: BrowserOpenOptions = {}): Promise<BrowserPanel | null> {
        const wantsEditor = !!(
            options.editMode ||
            options.focusNoteId ||
            options.openBlank ||
            options.blankForLectureId ||
            options.blankForDeckId ||
            options.openTemplateStudio
        )
        if (BrowserPanel.current && !BrowserPanel.current.disposed) {
            const current = BrowserPanel.current
            current.panel.reveal()
            if (options.lectureId !== undefined) current.lectureId = options.lectureId
            if (options.lectureName !== undefined) current.lectureName = options.lectureName
            if (options.deckId !== undefined) current.deckId = options.deckId
            if (options.deckName !== undefined) current.deckName = options.deckName
            if (options.query !== undefined) current.query = options.query
            if (options.editMode) current.editMode = true
            if (options.openTemplateStudio) current.pendingTemplateStudio = true
            if (options.viewMode) current.viewMode = options.viewMode
            else if (wantsEditor) current.viewMode = 'focused'
            await current.reload()
            if (wantsEditor) await current.ensureEditorOpen(options)
            else if (current.viewMode === 'focused' && !current.editor && current.rows.length > 0) {
                await current.ensureEditorOpen({})
            }
            if (wantsEditor || current.viewMode === 'focused') {
                current.revealWithBottomStrip()
            }
            current.pushState()
            if (current.pendingTemplateStudio) {
                current.pendingTemplateStudio = false
                void vscode.commands.executeCommand('unianki.openTemplateStudio', { kind: 'uat' })
            }
            return current
        }
        const panel = vscode.window.createWebviewPanel(
            VIEW_TYPE,
            'UniAnki · 卡片浏览器',
            vscode.ViewColumn.One,
            { enableScripts: true, retainContextWhenHidden: true },
        )
        const instance = new BrowserPanel(panel, options.query ?? '')
        BrowserPanel.current = instance
        await instance.init(options)
        return instance
    }

    private constructor(panel: vscode.WebviewPanel, query: string) {
        this.panel = panel
        this.query = query
        panel.onDidDispose(() => {
            this.disposed = true
            if (BrowserPanel.current === this) BrowserPanel.current = null
            this.unregisterStripActions?.()
            this.unregisterStripActions = null
            void vscode.commands.executeCommand('setContext', 'unianki.editorActive', false)
        })
        panel.onDidChangeViewState((e) => {
            void vscode.commands.executeCommand('setContext', 'unianki.editorActive', e.webviewPanel.active)
        })
        panel.webview.onDidReceiveMessage((msg) => void this.onMessage(msg))
        this.unregisterStripActions = CardStripHub.getInstance().registerActions({
            selectCard: async (noteId, cardId) => {
                if (this.disposed) return
                this.panel.reveal(undefined, false)
                await this.switchToCard(noteId, cardId)
            },
            stepCard: async (delta) => {
                if (this.disposed) return
                await this.stepCard(delta)
            },
            search: async (nextQuery) => {
                if (this.disposed) return
                this.query = nextQuery
                await this.reload()
                if (this.viewMode === 'focused' && !this.editor?.dirty && this.rows.length > 0) {
                    const stillPresent = this.selectedNoteId && this.rows.some((r) => r.note.id === this.selectedNoteId)
                    if (!stillPresent) {
                        await this.ensureEditorOpen({})
                        this.pushState()
                    }
                }
            },
            newNote: async (deckId, lectureId) => {
                if (this.disposed) return
                this.panel.reveal(undefined, false)
                await this.startNewNoteFlow(lectureId, deckId)
            },
            cardAction: async (action, cardIds, noteIds) => {
                if (this.disposed) return
                await this.applyCardAction(action, cardIds, noteIds)
                await this.reload()
            },
            openEdit: async (opts) => {
                if (this.disposed) return
                this.viewMode = 'focused'
                this.panel.reveal(undefined, false)
                await this.ensureEditorOpen({
                    focusNoteId: opts?.noteId,
                    openBlank: opts?.openBlank,
                    blankForLectureId: opts?.lectureId,
                    blankForDeckId: opts?.deckId,
                })
                this.pushState()
            },
        })
    }

    private async init(options: BrowserOpenOptions): Promise<void> {
        const wantsEditor = !!(
            options.editMode ||
            options.focusNoteId ||
            options.openBlank ||
            options.blankForLectureId ||
            options.blankForDeckId ||
            options.openTemplateStudio
        )
        this.lectureId = options.lectureId
        this.lectureName = options.lectureName
        this.deckId = options.deckId
        this.deckName = options.deckName
        this.editMode = !!options.editMode
        this.pendingTemplateStudio = !!options.openTemplateStudio
        this.viewMode = options.viewMode ?? 'focused'
        this.updateTitle()
        this.panel.webview.html = renderBrowserHtml(this.buildState())
        await this.reload()
        if (wantsEditor) {
            await this.ensureEditorOpen(options)
        } else if (!options.viewMode) {
            if (this.rows.length > 0) {
                this.viewMode = 'focused'
                await this.ensureEditorOpen({})
            } else {
                this.viewMode = 'table'
            }
        }
        this.pushState()
        if (this.pendingTemplateStudio) {
            this.pendingTemplateStudio = false
            void vscode.commands.executeCommand('unianki.openTemplateStudio', { kind: 'uat' })
        }
        void vscode.commands.executeCommand('setContext', 'unianki.editorActive', this.panel.active)
        if (wantsEditor || this.viewMode === 'focused') {
            this.revealWithBottomStrip()
        }
    }

    /** 唤起底部缩略条并保持输入焦点留在 Main Editor */
    private revealWithBottomStrip(): void {
        void vscode.commands.executeCommand('unianki.bottomCards.focus').then(
            () => {
                if (!this.disposed) this.panel.reveal(undefined, false)
            },
            () => {},
        )
    }

    private async fetchSnapshot(): Promise<void> {
        const client = gatewayClient()
        const [lectures, decks, models, rows] = await Promise.all([
            client.cards.listLectures().catch(() => [] as LectureSummary[]),
            client.cards.listDecks().catch(() => [] as CardsDeck[]),
            client.cards.listModels(),
            client.cards.listCards({
                query: this.query || undefined,
                lectureId: this.lectureId,
                deckId: this.lectureId ? undefined : this.deckId,
                limit: 300,
            }),
        ])
        this.lectures = lectures
        this.decks = decks
        this.models = models
        this.rows = rows
        this.total = rows.length
        this.message = ''
    }

    /** 外部（复习面板 / WS 广播）联动刷新 */
    public async reload(): Promise<void> {
        if (this.disposed) return
        const dirtyEditor = this.editor && this.editor.dirty ? this.editor : null
        try {
            await this.fetchSnapshot()
        } catch (err) {
            this.message = gatewayErrorMessage(err)
        }
        if (dirtyEditor) this.editor = dirtyEditor
        this.updateTitle()
        this.pushState()
    }

    private resolvedLectureName(): string | undefined {
        if (!this.lectureId) return this.lectureName
        return this.lectures.find((l) => l.id === this.lectureId)?.name ?? this.lectureName
    }

    private resolvedDeckName(): string | undefined {
        if (!this.deckId) return this.deckName
        return this.decks.find((d) => d.id === this.deckId)?.name ?? this.deckName
    }

    private resolvedScopeName(): string | undefined {
        return this.resolvedLectureName() ?? this.resolvedDeckName()
    }

    /** 面板标题：编辑模式 -> `UniAnki · 编辑模式 (Lecture名)` */
    private updateTitle(): void {
        if (this.disposed) return
        const name = this.resolvedScopeName()
        this.panel.title = this.editMode
            ? `UniAnki · 编辑模式${name ? ` (${name})` : ''}`
            : 'UniAnki · 卡片浏览器'
    }

    /**
     * 编辑模式入口保证编辑器可见（#ucDrawer 打开）：
     * focusNoteId -> 定位该笔记；openBlank -> 直接开新建卡；
     * 否则聚焦首卡；为空则开空白新建卡。
     */
    private async ensureEditorOpen(options: {
        focusNoteId?: string
        focusCardId?: string
        openBlank?: boolean
        blankForLectureId?: string
        blankForDeckId?: string
    } = {}): Promise<void> {
        if (this.disposed) return
        if (this.editor?.dirty) return
        if (options.focusNoteId) {
            await this.openEditorForNote(options.focusNoteId, options.focusCardId)
        } else if (options.openBlank || options.blankForLectureId || options.blankForDeckId) {
            this.openBlankEditor(options.blankForLectureId ?? this.lectureId, options.blankForDeckId ?? this.deckId)
        } else if (this.rows.length > 0) {
            const first = this.rows[0]
            this.selectedNoteId = first.note.id
            this.selectedCardIds = [first.card.id]
            await this.openEditorForNote(first.note.id)
        } else {
            this.openBlankEditor(this.lectureId, this.deckId)
        }
    }

    private resolveActiveIndex(): number {
        return resolveSingleActiveCardIndex(
            this.rows.map((r) => ({ cardId: r.card.id, noteId: r.note.id })),
            {
                isNewDraft: !!(this.editor && this.editor.noteId === null),
                selectedCardId: this.selectedCardIds[0] ?? null,
                selectedNoteId: this.selectedNoteId,
            },
        )
    }

    private buildRows(): BrowserState['rows'] {
        return this.rows.map((row) => ({
            cardId: row.card.id,
            noteId: row.note.id,
            deckName: row.deckName,
            lectureIds: Array.isArray(row.lectureIds) ? row.lectureIds : [],
            lectureNames: Array.isArray(row.lectureNames) ? row.lectureNames : [],
            state: row.card.state,
            suspended: row.card.suspended,
            buried: row.card.buriedUntil !== undefined,
            intervalDays: row.card.intervalDays,
            stability: row.card.stability,
            lapses: row.card.lapses,
            flag: row.card.flag,
            dueText: formatDueText(row.card.due),
            frontPreview: row.frontPreview,
        }))
    }

    private buildLecturesList(): BrowserState['lectures'] {
        return this.lectures.map((l) => ({
            id: l.id,
            name: l.name,
            description: l.description,
            noteCount: l.noteCount,
        }))
    }

    private buildModelsList(): BrowserState['models'] {
        return this.models.map((m) => ({
            id: m.id,
            name: m.name,
            type: m.type,
            fields: m.fields,
            templates: m.templates,
            css: m.css,
        }))
    }

    private buildState(): BrowserState {
        return {
            query: this.query,
            lectureId: this.lectureId,
            lectureName: this.resolvedLectureName(),
            lectures: this.buildLecturesList(),
            decks: this.decks.map((d) => ({ id: d.id, name: d.name })),
            models: this.buildModelsList(),
            rows: this.buildRows(),
            total: this.total,
            selectedNoteId: this.selectedNoteId,
            selectedCardIds: this.selectedCardIds,
            editor: this.editor,
            message: this.message,
            viewMode: this.viewMode,
            activeIndex: this.resolveActiveIndex(),
            deckName: this.resolvedScopeName(),
            openTemplateStudio: this.pendingTemplateStudio,
        }
    }

    private syncCardStripHub(): void {
        const isNewDraft = !!(this.editor && this.editor.noteId === null)
        CardStripHub.getInstance().updateState({
            lectureId: this.lectureId,
            lectureName: this.resolvedLectureName() ?? (this.lectureId ? undefined : '全部 Lectures'),
            deckId: this.deckId,
            deckName: this.resolvedScopeName() ?? '全部 Lectures',
            query: this.query,
            rows: toCardStripRows(this.rows),
            total: this.total,
            activeIndex: this.resolveActiveIndex(),
            selectedNoteId: this.selectedNoteId,
            selectedCardId: this.selectedCardIds[0] ?? null,
            isNewDraft,
            viewMode: this.viewMode,
            message: this.message,
        })
    }

    private pushState(): void {
        if (this.disposed) return
        void this.panel.webview.postMessage({ type: 'state', state: this.buildState() })
        this.syncCardStripHub()
    }

    private openBlankEditor(lectureId?: string, deckId?: string): void {
        const model = this.models.find((m) => m.id === 'basic') ?? this.models[0]
        if (!model) {
            this.message = '笔记模型列表为空：请确认 UniGateway 已启动'
            return
        }
        const targetLecture =
            this.lectures.find((l) => l.id === lectureId) ??
            this.lectures.find((l) => l.id === this.lectureId) ??
            this.lectures[0]
        const targetDeck = this.decks.find((d) => d.id === deckId) ?? this.decks[0]
        const fields: Record<string, string> = {}
        for (const f of model.fields) fields[f] = ''
        this.selectedNoteId = null
        this.selectedCardIds = []
        this.editor = {
            noteId: null,
            modelId: model.id,
            deckId: targetDeck?.id ?? 'default',
            lectureIds: targetLecture ? [targetLecture.id] : [],
            lectureNames: targetLecture ? [targetLecture.name] : [],
            fields,
            tags: '',
            sourcePointer: '',
            ord: 0,
            previewFront: '',
            previewBack: '',
            dirty: false,
        }
        this.message = ''
        void this.refreshPreview()
    }

    private async openEditorForNote(noteId: string, preferredCardId?: string): Promise<void> {
        let row = preferredCardId
            ? this.rows.find((r) => r.card.id === preferredCardId)
            : undefined
        if (!row) {
            row = this.rows.find((r) => r.note.id === noteId)
        }
        if (!row) {
            try {
                const all = await gatewayClient().cards.listCards({ limit: 2000 })
                row =
                    (preferredCardId ? all.find((r) => r.card.id === preferredCardId) : undefined) ??
                    all.find((r) => r.note.id === noteId)
            } catch {
                // 拉取失败保持提示路径
            }
        }
        if (!row) {
            this.message = `笔记 ${noteId} 不在当前检索结果中`
            return
        }
        this.selectedNoteId = row.note.id
        this.selectedCardIds = [row.card.id]
        this.editor = {
            noteId: row.note.id,
            modelId: row.note.modelId,
            deckId: row.note.deckId,
            lectureIds: Array.isArray(row.lectureIds) ? [...row.lectureIds] : [],
            lectureNames: Array.isArray(row.lectureNames) ? [...row.lectureNames] : [],
            fields: { ...row.note.fields },
            tags: row.note.tags.filter((t) => !t.startsWith('lecture::')).join(' '),
            sourcePointer: row.note.sourcePointer ?? '',
            ord: row.card.ord,
            previewFront: row.frontPreview,
            previewBack: row.backPreview,
            dirty: false,
        }
        this.message = ''
    }

    private async refreshPreview(lightweight = false): Promise<void> {
        if (!this.editor || this.disposed) return
        try {
            const preview = await gatewayClient().cards.previewNote({
                modelId: this.editor.modelId,
                fields: this.editor.fields,
                ord: this.editor.ord,
            })
            if (this.editor) {
                this.editor.previewFront = preview.front
                this.editor.previewBack = preview.back
            }
        } catch {
            // 预览失败静默
        }
        if (lightweight) this.pushPreview()
        else this.pushState()
    }

    /** 轻量预览推送：webview 只更新预览区，不重建编辑器 DOM（保护输入焦点/光标） */
    private pushPreview(): void {
        if (this.disposed || !this.editor) return
        void this.panel.webview.postMessage({
            type: 'preview',
            previewFront: this.editor.previewFront,
            previewBack: this.editor.previewBack,
        })
    }

    /** 切卡/新建/关闭前自动静默保存未保存修改（零弹窗打断；仅保存失败时弹错确认） */
    private async flushPendingEdits(
        incomingEditor?: BrowserEditorState & { tags: string; ord?: number },
    ): Promise<'proceed' | 'cancel'> {
        if (incomingEditor && this.editor) {
            this.editor.modelId = incomingEditor.modelId
            this.editor.deckId = incomingEditor.deckId
            if (Array.isArray(incomingEditor.lectureIds)) {
                this.editor.lectureIds = incomingEditor.lectureIds
            }
            this.editor.fields = incomingEditor.fields
            this.editor.tags = incomingEditor.tags
            this.editor.sourcePointer = incomingEditor.sourcePointer
            this.editor.dirty = true
        }
        if (!this.editor?.dirty) return 'proceed'
        if (!this.editor.noteId && !hasNonEmptyFieldContent(this.editor.fields)) {
            this.editor.dirty = false
            return 'proceed'
        }
        try {
            await this.persistEditor(this.editor, false, { silent: true, skipClientAck: true })
            return 'proceed'
        } catch (err) {
            const choice = await vscode.window.showWarningMessage(
                `自动保存当前修改失败：${gatewayErrorMessage(err)}`,
                { modal: true },
                '重试保存',
                '放弃修改',
            )
            if (choice === '重试保存') {
                try {
                    await this.persistEditor(this.editor, false, { silent: true, skipClientAck: true })
                    return 'proceed'
                } catch {
                    return 'cancel'
                }
            }
            if (choice === '放弃修改') {
                if (this.editor) this.editor.dirty = false
                return 'proceed'
            }
            return 'cancel'
        }
    }

    private async switchToCard(
        noteId: string,
        cardId?: string,
        incomingEditor?: BrowserEditorState & { tags: string; ord?: number },
    ): Promise<void> {
        if (this.editor?.noteId !== noteId || (cardId && this.selectedCardIds[0] !== cardId)) {
            const guard = await this.flushPendingEdits(incomingEditor)
            if (guard === 'cancel') {
                this.pushState()
                return
            }
        }
        this.selectedNoteId = noteId
        this.selectedCardIds = cardId ? [cardId] : []
        await this.openEditorForNote(noteId, cardId)
        this.pushState()
    }

    private async stepCard(
        delta: -1 | 1,
        incomingEditor?: BrowserEditorState & { tags: string; ord?: number },
    ): Promise<void> {
        const guard = await this.flushPendingEdits(incomingEditor)
        if (guard === 'cancel') {
            this.pushState()
            return
        }
        if (this.rows.length === 0) {
            this.openBlankEditor(this.lectureId, this.deckId)
            this.pushState()
            return
        }
        const curIdx = this.resolveActiveIndex()
        const nextIdx = computeSteppedIndex(curIdx, this.rows.length, delta)
        const target = this.rows[nextIdx]
        if (!target) return
        this.selectedNoteId = target.note.id
        this.selectedCardIds = [target.card.id]
        await this.openEditorForNote(target.note.id, target.card.id)
        this.pushState()
    }

    private async startNewNoteFlow(
        lectureId?: string,
        deckId?: string,
        incomingEditor?: BrowserEditorState & { tags: string; ord?: number },
    ): Promise<void> {
        const guard = await this.flushPendingEdits(incomingEditor)
        if (guard === 'cancel') {
            this.pushState()
            return
        }
        if (this.models.length === 0 || (this.lectures.length === 0 && this.decks.length === 0)) {
            await this.reload()
        }
        if (this.models.length === 0) {
            this.message = '笔记模型列表为空：请确认 UniGateway 已启动'
            void vscode.window.showWarningMessage(
                'UniAnki：笔记模型列表为空，请先启动 UniGateway（uni server start）后重试。',
            )
            this.pushState()
            return
        }
        const client = gatewayClient()
        if (this.lectures.length === 0) {
            const pick = await vscode.window.showInformationMessage(
                'UniAnki：当前还没有 Lecture，先新建 Lecture 或导入演示牌组？',
                '新建 Lecture',
                '导入演示牌组',
            )
            if (pick === '新建 Lecture') {
                const lecture = await this.promptCreateLecture()
                if (!lecture) return
                await this.reload()
                this.openBlankEditor(lecture.id, deckId)
            } else if (pick === '导入演示牌组') {
                const result = await client.cards.seedDemo()
                vscode.window.showInformationMessage(
                    result.seeded
                        ? `UniAnki：已导入演示数据（${result.addedDecks} 牌组 / ${result.addedCards} 卡片）。`
                        : 'UniAnki：演示数据已存在，未重复导入。',
                )
                void vscode.commands.executeCommand('unianki.refresh')
                await this.reload()
                this.openBlankEditor(undefined, undefined)
            } else {
                return
            }
            this.pushState()
            return
        }
        this.openBlankEditor(lectureId ?? this.lectureId, deckId ?? this.deckId)
        this.pushState()
    }

    private async applyCardAction(action: string, cardIds: string[], noteIds?: string[]): Promise<void> {
        const client = gatewayClient()
        if (action === 'delete' && noteIds?.length) {
            const confirmDel = await vscode.window.showWarningMessage(
                `确定删除 ${noteIds.length} 条笔记及其全部卡片？`,
                { modal: true },
                '删除',
            )
            if (confirmDel !== '删除') return
            await client.cards.deleteNotes({ noteIds })
            if (this.editor?.noteId && noteIds.includes(this.editor.noteId)) this.editor = null
        } else if (cardIds.length) {
            const patch: { suspended?: boolean; buried?: boolean } = {}
            if (action === 'suspend') patch.suspended = true
            else if (action === 'unsuspend') patch.suspended = false
            else if (action === 'bury') patch.buried = true
            else if (action === 'unbury') patch.buried = false
            await client.cards.setCardState({ cardIds, ...patch })
        }
    }

    /** 新建 Lecture：输入框（含 Course::Lecture 校验）-> upsertLecture -> 侧栏树 + 兄弟面板联动刷新 */
    private async promptCreateLecture(): Promise<LectureSummary | null> {
        const name = await vscode.window.showInputBox({
            prompt: 'Lecture 名称（支持 Course::Lecture 层级）',
            placeHolder: 'CS101::Lecture 01',
            validateInput: validateDeckName,
        })
        if (!name) return null
        const created = await gatewayClient().cards.upsertLecture({ name: name.trim() })
        const list = await gatewayClient().cards.listLectures().catch(() => [] as LectureSummary[])
        const summary = list.find((l) => l.id === created.id) ?? {
            ...created,
            newCount: 0,
            learningCount: 0,
            dueCount: 0,
            totalCount: 0,
            noteCount: 0,
        }
        void vscode.commands.executeCommand('unianki.refresh')
        const [{ ReviewPanel }, { StatsPanel }] = await Promise.all([import('./reviewPanel'), import('./statsPanel')])
        void ReviewPanel.current?.reload()
        void StatsPanel.current?.reload()
        vscode.window.showInformationMessage(`UniAnki：Lecture「${created.name}」已就绪。`)
        return summary
    }

    private notifySiblings(): void {
        void import('./reviewPanel').then(({ ReviewPanel }) => ReviewPanel.current?.reload())
        void import('./statsPanel').then(({ StatsPanel }) => StatsPanel.current?.reload())
        void vscode.commands.executeCommand('unianki.refresh')
    }

    private async onMessage(msg: {
        type: string
        query?: string
        noteId?: string
        cardId?: string
        cardIds?: string[]
        noteIds?: string[]
        action?: string
        delta?: number
        advanceAfter?: boolean
        silent?: boolean
        autoSave?: boolean
        revision?: number
        dirty?: boolean
        mode?: 'use' | 'edit'
        editor?: BrowserEditorState & { tags: string; ord?: number }
        modelId?: string
        fields?: Record<string, string>
        ord?: number
        deckId?: string
        lectureId?: string
        lectureIds?: string[]
        assignToEditor?: boolean
        sourcePointer?: string
        model?: {
            id?: string | null
            name: string
            type?: 'standard' | 'cloze'
            fields: string[]
            templates: Array<{ name?: string; front: string; back: string }>
            css?: string
        }
        applyToEditor?: boolean
    }): Promise<void> {
        const client = gatewayClient()
        try {
            switch (msg.type) {
                case 'ready': {
                    this.pushState()
                    if (this.pendingTemplateStudio) {
                        this.pendingTemplateStudio = false
                        void vscode.commands.executeCommand('unianki.openTemplateStudio', { kind: 'uat' })
                    }
                    return
                }
                case 'switchToReview':
                case 'switchMode': {
                    if (msg.type === 'switchMode' && msg.mode !== 'use') return
                    const { ReviewPanel } = await import('./reviewPanel')
                    const row = this.rows.find((r) => r.note.id === this.selectedNoteId)
                    const lectureId = this.lectureId ?? row?.lectureIds?.[0]
                    const lectureName = this.resolvedLectureName() ?? row?.lectureNames?.[0]
                    const deckId = lectureId ? undefined : (this.deckId ?? row?.note.deckId)
                    const deckName = lectureName ?? row?.deckName
                    await ReviewPanel.open({ lectureId, lectureName, deckId, deckName })
                    return
                }
                case 'toggleViewMode': {
                    this.viewMode = this.viewMode === 'focused' ? 'table' : 'focused'
                    if (this.viewMode === 'focused' && !this.editor) {
                        await this.ensureEditorOpen({})
                    }
                    this.pushState()
                    return
                }
                case 'focusStrip': {
                    this.revealWithBottomStrip()
                    return
                }
                case 'stepCard': {
                    const delta = msg.delta === -1 ? -1 : 1
                    await this.stepCard(delta, msg.editor)
                    return
                }
                case 'search': {
                    this.query = msg.query ?? ''
                    await this.reload()
                    return
                }
                case 'select': {
                    if (msg.noteId) {
                        await this.switchToCard(msg.noteId, msg.cardId, msg.editor)
                    }
                    return
                }
                case 'action': {
                    await this.applyCardAction(msg.action ?? '', msg.cardIds ?? [], msg.noteIds)
                    await this.reload()
                    return
                }
                case 'saveNote': {
                    const editor = msg.editor
                    if (!editor) return
                    const isSilent = !!(msg.silent || msg.autoSave)
                    await this.persistEditor(editor, !!msg.advanceAfter, {
                        silent: isSilent,
                        autoSave: !!msg.autoSave,
                        revision: msg.revision,
                    })
                    return
                }
                case 'setNoteLectures': {
                    if (!msg.noteId || !Array.isArray(msg.lectureIds)) return
                    const res = await client.cards.setNoteLectures({
                        noteId: msg.noteId,
                        lectureIds: msg.lectureIds,
                    })
                    if (this.editor && this.editor.noteId === msg.noteId) {
                        this.editor.lectureIds = res.lectureIds
                        this.editor.lectureNames = res.lectureNames
                    }
                    const preservedEditor = this.editor
                    await this.fetchSnapshot()
                    if (preservedEditor) this.editor = preservedEditor
                    void this.panel.webview.postMessage({
                        type: 'lecturesUpdated',
                        noteId: res.noteId,
                        lectureIds: res.lectureIds,
                        lectureNames: res.lectureNames,
                        lectures: this.buildLecturesList(),
                        rows: this.buildRows(),
                        total: this.total,
                        activeIndex: this.resolveActiveIndex(),
                        savedAt: Date.now(),
                    })
                    this.syncCardStripHub()
                    this.notifySiblings()
                    return
                }
                case 'editorDraft': {
                    if (!this.editor || !msg.editor) return
                    this.editor.modelId = msg.editor.modelId
                    this.editor.deckId = msg.editor.deckId
                    if (Array.isArray(msg.editor.lectureIds)) {
                        this.editor.lectureIds = msg.editor.lectureIds
                    }
                    this.editor.fields = msg.editor.fields
                    this.editor.tags = msg.editor.tags
                    this.editor.sourcePointer = msg.editor.sourcePointer
                    this.editor.dirty = msg.dirty ?? true
                    return
                }
                case 'preview': {
                    if (!this.editor) return
                    this.editor.modelId = msg.modelId ?? this.editor.modelId
                    this.editor.fields = msg.fields ?? this.editor.fields
                    this.editor.dirty = true
                    await this.refreshPreview(true)
                    return
                }
                case 'newNote': {
                    await this.startNewNoteFlow(msg.lectureId, msg.deckId, msg.editor)
                    return
                }
                case 'createLecture':
                case 'createDeck': {
                    const lecture = await this.promptCreateLecture()
                    if (!lecture) return
                    const preservedEditor = this.editor
                    await this.fetchSnapshot()
                    if (preservedEditor) {
                        this.editor = preservedEditor
                        if (!this.editor.lectureIds.includes(lecture.id)) {
                            this.editor.lectureIds = [...this.editor.lectureIds, lecture.id]
                            this.editor.lectureNames = [...(this.editor.lectureNames ?? []), lecture.name]
                        }
                        if (this.editor.noteId) {
                            const res = await client.cards.setNoteLectures({
                                noteId: this.editor.noteId,
                                lectureIds: this.editor.lectureIds,
                            })
                            this.editor.lectureIds = res.lectureIds
                            this.editor.lectureNames = res.lectureNames
                            await this.fetchSnapshot()
                            this.editor = preservedEditor
                        } else {
                            this.editor.dirty = true
                        }
                    } else {
                        this.openBlankEditor(lecture.id, this.deckId)
                    }
                    this.pushState()
                    this.notifySiblings()
                    return
                }
                case 'closeEditor': {
                    const guard = await this.flushPendingEdits(msg.editor)
                    if (guard === 'cancel') {
                        this.pushState()
                        return
                    }
                    this.editor = null
                    this.viewMode = 'table'
                    break
                }
                case 'openTemplateStudio': {
                    void vscode.commands.executeCommand('unianki.openTemplateStudio', {
                        kind: 'uat',
                        id: msg.modelId ?? this.editor?.modelId,
                    })
                    return
                }
                case 'saveModel': {
                    if (!msg.model) return
                    try {
                        const saved = await client.cards.upsertModel({
                            id: msg.model.id || undefined,
                            name: msg.model.name,
                            type: msg.model.type ?? 'standard',
                            fields: msg.model.fields,
                            templates: msg.model.templates,
                            css: msg.model.css,
                        })
                        const preservedEditor = this.editor
                        await this.fetchSnapshot()
                        if (preservedEditor) {
                            this.editor = preservedEditor
                            if (msg.applyToEditor || this.editor.noteId === null) {
                                this.editor.modelId = saved.id
                                const nextFields: Record<string, string> = {}
                                for (const f of saved.fields) nextFields[f] = this.editor.fields[f] ?? ''
                                this.editor.fields = nextFields
                                if (msg.applyToEditor) this.editor.dirty = true
                            }
                        }
                        void this.panel.webview.postMessage({
                            type: 'modelSaved',
                            model: saved,
                            models: this.buildModelsList(),
                        })
                        this.pushState()
                        this.notifySiblings()
                        vscode.window.showInformationMessage(`UniAnki：模板「${saved.name}」已保存。`)
                    } catch (err) {
                        const errMsg = gatewayErrorMessage(err)
                        void vscode.window.showWarningMessage(`保存模板失败：${errMsg}`)
                        void this.panel.webview.postMessage({ type: 'templateError', error: errMsg })
                    }
                    return
                }
                case 'deleteModel': {
                    if (!msg.modelId) return
                    const targetModel = this.models.find((m) => m.id === msg.modelId)
                    const confirmDel = await vscode.window.showWarningMessage(
                        `确定删除自定义模板「${targetModel?.name ?? msg.modelId}」？`,
                        { modal: true },
                        '删除模板',
                    )
                    if (confirmDel !== '删除模板') return
                    try {
                        await client.cards.deleteModel({ id: msg.modelId })
                        const preservedEditor = this.editor
                        await this.fetchSnapshot()
                        if (preservedEditor) {
                            this.editor = preservedEditor
                            if (this.editor.modelId === msg.modelId) {
                                this.editor.modelId = this.models[0]?.id ?? 'basic'
                            }
                        }
                        void this.panel.webview.postMessage({
                            type: 'modelDeleted',
                            modelId: msg.modelId,
                            models: this.buildModelsList(),
                        })
                        this.pushState()
                        this.notifySiblings()
                    } catch (err) {
                        const errMsg = gatewayErrorMessage(err)
                        void vscode.window.showWarningMessage(`删除模板失败：${errMsg}`)
                        void this.panel.webview.postMessage({ type: 'templateError', error: errMsg })
                    }
                    return
                }
                case 'previewTemplate': {
                    if (!msg.modelId || !msg.fields) return
                    const preview = await client.cards.previewNote({
                        modelId: msg.modelId,
                        fields: msg.fields,
                        ord: msg.ord ?? 0,
                    })
                    void this.panel.webview.postMessage({
                        type: 'templatePreview',
                        front: preview.front,
                        back: preview.back,
                    })
                    return
                }
                case 'inspectLineage': {
                    const noteId = msg.noteId ?? this.editor?.noteId ?? undefined
                    const sourcePointer = msg.sourcePointer ?? this.editor?.sourcePointer ?? undefined
                    if (noteId || sourcePointer) {
                        await inspectCardLineage({ noteId, sourcePointer })
                    }
                    return
                }
                default:
                    return
            }
            this.message = ''
        } catch (err) {
            const errMsg = gatewayErrorMessage(err)
            if (msg.type === 'saveNote' && (msg.silent || msg.autoSave)) {
                void this.panel.webview.postMessage({
                    type: 'autoSaved',
                    ok: false,
                    error: errMsg,
                    revision: msg.revision,
                })
                return
            }
            this.message = errMsg
        }
        this.pushState()
    }

    /** 统一保存笔记并刷新兄弟视图与缩略条（silent 模式零弹窗且不重建前端字段 DOM） */
    private async persistEditor(
        editor: BrowserEditorState & { tags: string; ord?: number },
        advanceAfter: boolean,
        opts: { silent?: boolean; autoSave?: boolean; revision?: number; skipClientAck?: boolean } = {},
    ): Promise<void> {
        const client = gatewayClient()
        const result = await client.cards.upsertNote({
            id: editor.noteId ?? undefined,
            modelId: editor.modelId,
            deckId: editor.deckId || undefined,
            lectureIds: Array.isArray(editor.lectureIds) ? editor.lectureIds : undefined,
            fields: editor.fields,
            tags: editor.tags ? editor.tags.split(/[\s,]+/).filter(Boolean) : [],
            sourcePointer: editor.sourcePointer || undefined,
        })

        const preservedCardId = this.selectedCardIds[0]
        const activeCardId =
            preservedCardId && result.cards.some((c) => c.id === preservedCardId)
                ? preservedCardId
                : result.cards[0]?.id

        if (opts.silent) {
            if (this.editor) {
                this.editor.noteId = result.note.id
                this.editor.dirty = false
            }
            this.selectedNoteId = result.note.id
            this.selectedCardIds = activeCardId ? [activeCardId] : []

            const liveEditor = this.editor
            await this.fetchSnapshot()
            if (liveEditor) this.editor = liveEditor

            const matchedRow =
                (activeCardId ? this.rows.find((r) => r.card.id === activeCardId) : undefined) ??
                this.rows.find((r) => r.note.id === result.note.id)
            if (this.editor && matchedRow) {
                this.editor.lectureIds = [...(matchedRow.lectureIds ?? this.editor.lectureIds)]
                this.editor.lectureNames = [...(matchedRow.lectureNames ?? this.editor.lectureNames ?? [])]
                this.editor.previewFront = matchedRow.frontPreview
                this.editor.previewBack = matchedRow.backPreview
            }

            if (!opts.skipClientAck && !this.disposed) {
                void this.panel.webview.postMessage({
                    type: 'autoSaved',
                    ok: true,
                    revision: opts.revision,
                    noteId: result.note.id,
                    cardIds: activeCardId ? [activeCardId] : [],
                    lectureIds: this.editor?.lectureIds ?? [],
                    lectureNames: this.editor?.lectureNames ?? [],
                    rows: this.buildRows(),
                    total: this.total,
                    activeIndex: this.resolveActiveIndex(),
                    lectures: this.buildLecturesList(),
                    savedAt: Date.now(),
                })
            }
            this.syncCardStripHub()
            this.notifySiblings()
            return
        }

        vscode.window.showInformationMessage(
            `UniAnki：已保存「${truncate(Object.values(result.note.fields)[0] ?? result.note.id)}」（${result.cards.length} 张卡）`,
        )
        if (this.editor) this.editor.dirty = false
        await this.reload()

        const savedIdx = resolveSingleActiveCardIndex(
            this.rows.map((r) => ({ cardId: r.card.id, noteId: r.note.id })),
            {
                selectedCardId: activeCardId ?? null,
                selectedNoteId: result.note.id,
            },
        )
        if (advanceAfter) {
            if (savedIdx >= 0 && savedIdx + 1 < this.rows.length) {
                const nextRow = this.rows[savedIdx + 1]
                await this.openEditorForNote(nextRow.note.id, nextRow.card.id)
            } else {
                this.openBlankEditor(this.lectureId ?? editor.lectureIds?.[0], editor.deckId)
            }
        } else {
            this.selectedNoteId = result.note.id
            this.selectedCardIds = activeCardId ? [activeCardId] : []
            await this.openEditorForNote(result.note.id, activeCardId)
        }
        this.pushState()
        this.notifySiblings()
    }
}

function truncate(text: string, max = 24): string {
    const clean = text.replace(/\s+/g, ' ').trim()
    return clean.length > max ? `${clean.slice(0, max)}…` : clean
}
