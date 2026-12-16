/**
 * UniAnki 底部卡片缩略条共享状态中枢（零 vscode 运行时依赖，可被单测直接加载）
 *
 * 维护当前卡片列表、激活索引、检索词、Lecture 作用域与编辑模式状态，
 * 在 Main Editor (BrowserPanel) 与 BottomPanel (CardStripViewProvider) 之间双向同步。
 */
import type { CardsCardRow } from '@uni/gateway-client'

export type CardStripViewMode = 'focused' | 'table'

export interface CardStripRow {
    cardId: string
    noteId: string
    deckName: string
    lectureIds: string[]
    lectureNames: string[]
    state: string
    suspended: boolean
    buried: boolean
    intervalDays: number
    stability: number
    lapses: number
    flag: number
    dueText: string
    frontPreview: string
    snippet: string
}

export interface CardStripState {
    lectureId?: string
    lectureName?: string
    deckId?: string
    deckName?: string
    query: string
    rows: CardStripRow[]
    total: number
    activeIndex: number
    selectedNoteId: string | null
    selectedCardId: string | null
    isNewDraft: boolean
    viewMode: CardStripViewMode
    message: string
}

export interface CardStripActions {
    selectCard?: (noteId: string, cardId?: string) => Promise<void> | void
    stepCard?: (delta: -1 | 1) => Promise<void> | void
    search?: (query: string) => Promise<void> | void
    newNote?: (deckId?: string, lectureId?: string) => Promise<void> | void
    cardAction?: (action: string, cardIds: string[], noteIds?: string[]) => Promise<void> | void
    openEdit?: (opts?: { noteId?: string; deckId?: string; lectureId?: string; openBlank?: boolean }) => Promise<void> | void
}

export interface ActiveCardIndexItem {
    cardId?: string | null
    noteId?: string | null
}

export interface ActiveCardSelectionInput {
    isNewDraft?: boolean
    activeIndex?: number | null
    selectedCardId?: string | null
    selectedNoteId?: string | null
}

/**
 * 解析唯一激活卡片索引（保证任意时刻至多命中 1 张卡，杜绝同 Note 多卡双选或回弹）：
 * 1. isNewDraft 或列表为空 -> -1
 * 2. selectedCardId 精确命中 -> 该卡索引
 * 3. selectedNoteId 存在时：若 activeIndex 合法且同属该 Note 则优先保持 activeIndex，否则取首个匹配该 Note 的卡
 * 4. 其余情况若 activeIndex 合法则返回 activeIndex，否则 -1
 */
export function resolveSingleActiveCardIndex(
    items: ReadonlyArray<ActiveCardIndexItem>,
    selection: ActiveCardSelectionInput,
): number {
    if (selection.isNewDraft || !Array.isArray(items) || items.length === 0) {
        return -1
    }
    if (selection.selectedCardId) {
        const byCard = items.findIndex((item) => item.cardId === selection.selectedCardId)
        if (byCard >= 0) return byCard
    }
    const hasValidIndex =
        typeof selection.activeIndex === 'number' &&
        Number.isInteger(selection.activeIndex) &&
        selection.activeIndex >= 0 &&
        selection.activeIndex < items.length
    if (selection.selectedNoteId) {
        if (hasValidIndex && items[selection.activeIndex as number].noteId === selection.selectedNoteId) {
            return selection.activeIndex as number
        }
        const byNote = items.findIndex((item) => item.noteId === selection.selectedNoteId)
        if (byNote >= 0) return byNote
    }
    if (hasValidIndex) {
        return selection.activeIndex as number
    }
    return -1
}

/** 计算步进后的卡片索引（无卡片返回 -1；新建草稿态从 -1 起步；其余夹紧至 [0, total - 1]） */
export function computeSteppedIndex(currentIndex: number, total: number, delta: number): number {
    if (!Number.isFinite(total) || total <= 0) return -1
    const safeTotal = Math.floor(total)
    const step = Number.isFinite(delta) ? Math.trunc(delta) : 0
    if (!Number.isFinite(currentIndex) || currentIndex < 0) {
        if (step > 0) return Math.min(safeTotal - 1, step - 1)
        if (step < 0) return Math.max(0, safeTotal + step)
        return 0
    }
    const next = Math.trunc(currentIndex) + step
    return Math.max(0, Math.min(safeTotal - 1, next))
}

/** 剥离 HTML 标签与实体，规范化空白并截断为单行摘要 */
export function formatCardSnippet(htmlOrText: string, maxLen = 68): string {
    if (!Number.isFinite(maxLen) || maxLen <= 0) return ''
    const raw = String(htmlOrText ?? '')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/\s+/g, ' ')
        .trim()
    if (!raw) return ''
    const limit = Math.floor(maxLen)
    if (raw.length <= limit) return raw
    return limit > 1 ? `${raw.slice(0, limit - 1)}…` : raw.slice(0, limit)
}

/** 生成绿色位置计数器文本：`新建草稿` / `0 / 0` / `3 / 24` */
export function computeCardPositionText(activeIndex: number, total: number, isNewDraft = false): string {
    if (isNewDraft) return '新建草稿'
    if (!Number.isFinite(total) || total <= 0) return '0 / 0'
    const safeTotal = Math.floor(total)
    if (!Number.isFinite(activeIndex) || activeIndex < 0) {
        return `0 / ${safeTotal}`
    }
    const clamped = Math.min(safeTotal - 1, Math.trunc(activeIndex))
    return `${clamped + 1} / ${safeTotal}`
}

/** 统一到期时间文本格式化 */
export function formatDueText(dueMs: number, nowMs: number = Date.now()): string {
    const delta = dueMs - nowMs
    const MIN = 60_000
    const HOUR = 3_600_000
    const DAY = 86_400_000
    if (delta <= 0) return '已到期'
    if (delta < HOUR) return `${Math.max(1, Math.round(delta / MIN))}m`
    if (delta < DAY) return `${Math.max(1, Math.round(delta / HOUR))}h`
    const days = Math.round(delta / DAY)
    return days < 31 ? `${days}d` : `${(days / 30.44).toFixed(1)}mo`
}

/** 将网关返回卡片行映射为缩略条行（含 M:N Lecture 元数据） */
export function toCardStripRows(rows: CardsCardRow[], nowMs: number = Date.now()): CardStripRow[] {
    return rows.map((row) => ({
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
        dueText: formatDueText(row.card.due, nowMs),
        frontPreview: row.frontPreview,
        snippet: formatCardSnippet(row.frontPreview) || '(空白卡片)',
    }))
}

function defaultState(): CardStripState {
    return {
        lectureId: undefined,
        lectureName: undefined,
        deckId: undefined,
        deckName: undefined,
        query: '',
        rows: [],
        total: 0,
        activeIndex: -1,
        selectedNoteId: null,
        selectedCardId: null,
        isNewDraft: false,
        viewMode: 'focused',
        message: '',
    }
}

export class CardStripHub {
    private static instance: CardStripHub | null = null

    private state: CardStripState = defaultState()
    private actions: CardStripActions | null = null
    private readonly listeners = new Set<(state: CardStripState) => void>()

    private constructor() {}

    public static getInstance(): CardStripHub {
        if (!CardStripHub.instance) {
            CardStripHub.instance = new CardStripHub()
        }
        return CardStripHub.instance
    }

    public onDidChangeState(listener: (state: CardStripState) => void): { dispose(): void } {
        this.listeners.add(listener)
        return {
            dispose: () => {
                this.listeners.delete(listener)
            },
        }
    }

    public getState(): CardStripState {
        return this.state
    }

    public setState(next: CardStripState): void {
        this.state = this.normalizeState(next)
        this.emit()
    }

    public updateState(patch: Partial<CardStripState>): void {
        this.state = this.normalizeState({ ...this.state, ...patch })
        this.emit()
    }

    public registerActions(actions: CardStripActions): () => void {
        this.actions = actions
        return () => {
            if (this.actions === actions) {
                this.actions = null
            }
        }
    }

    public unregisterActions(actions: CardStripActions): void {
        if (this.actions === actions) {
            this.actions = null
        }
    }

    public async selectCard(noteId: string, cardId?: string): Promise<void> {
        if (this.actions?.selectCard) {
            await this.actions.selectCard(noteId, cardId)
            return
        }
        const idx = resolveSingleActiveCardIndex(this.state.rows, {
            selectedCardId: cardId ?? null,
            selectedNoteId: noteId,
            activeIndex: -1,
        })
        const resolvedCardId = cardId ?? (idx >= 0 ? this.state.rows[idx].cardId : undefined)
        if (idx >= 0) {
            this.updateState({
                activeIndex: idx,
                selectedNoteId: this.state.rows[idx].noteId,
                selectedCardId: this.state.rows[idx].cardId,
                isNewDraft: false,
            })
        }
        const { BrowserPanel } = await import('./browserPanel')
        await BrowserPanel.open({
            editMode: true,
            lectureId: this.state.lectureId,
            lectureName: this.state.lectureName,
            deckId: this.state.deckId,
            deckName: this.state.deckName,
            query: this.state.query || undefined,
            focusNoteId: noteId,
            focusCardId: resolvedCardId,
        })
    }

    public async stepCard(delta: -1 | 1): Promise<void> {
        if (this.actions?.stepCard) {
            await this.actions.stepCard(delta)
            return
        }
        if (this.state.rows.length === 0) return
        const curIdx = resolveSingleActiveCardIndex(this.state.rows, this.state)
        const nextIdx = computeSteppedIndex(curIdx, this.state.rows.length, delta)
        const target = this.state.rows[nextIdx]
        if (target) {
            await this.selectCard(target.noteId, target.cardId)
        }
    }

    public async search(query: string): Promise<void> {
        if (this.actions?.search) {
            await this.actions.search(query)
            return
        }
        this.updateState({ query })
        const { BrowserPanel } = await import('./browserPanel')
        await BrowserPanel.open({
            editMode: true,
            lectureId: this.state.lectureId,
            lectureName: this.state.lectureName,
            deckId: this.state.deckId,
            deckName: this.state.deckName,
            query,
        })
    }

    public async newNote(deckId?: string, lectureId?: string): Promise<void> {
        if (this.actions?.newNote) {
            await this.actions.newNote(deckId, lectureId)
            return
        }
        const { BrowserPanel } = await import('./browserPanel')
        await BrowserPanel.open({
            editMode: true,
            openBlank: true,
            blankForLectureId: lectureId ?? this.state.lectureId,
            blankForDeckId: deckId ?? this.state.deckId,
            lectureId: this.state.lectureId,
            lectureName: this.state.lectureName,
            deckId: this.state.deckId,
            deckName: this.state.deckName,
        })
    }

    public async cardAction(action: string, cardIds: string[], noteIds?: string[]): Promise<void> {
        if (this.actions?.cardAction) {
            await this.actions.cardAction(action, cardIds, noteIds)
            return
        }
        const { BrowserPanel } = await import('./browserPanel')
        await BrowserPanel.open({
            editMode: true,
            lectureId: this.state.lectureId,
            lectureName: this.state.lectureName,
            deckId: this.state.deckId,
            deckName: this.state.deckName,
            focusNoteId: noteIds?.[0] ?? this.state.selectedNoteId ?? undefined,
        })
    }

    public async openEdit(opts?: { noteId?: string; deckId?: string; lectureId?: string; openBlank?: boolean }): Promise<void> {
        if (this.actions?.openEdit) {
            await this.actions.openEdit(opts)
            return
        }
        const { BrowserPanel } = await import('./browserPanel')
        await BrowserPanel.open({
            editMode: true,
            lectureId: opts?.lectureId ?? this.state.lectureId,
            lectureName: this.state.lectureName,
            deckId: opts?.deckId ?? this.state.deckId,
            deckName: this.state.deckName,
            focusNoteId: opts?.noteId,
            openBlank: opts?.openBlank,
            blankForLectureId: opts?.openBlank ? (opts?.lectureId ?? this.state.lectureId) : undefined,
            blankForDeckId: opts?.openBlank ? (opts?.deckId ?? this.state.deckId) : undefined,
        })
    }

    public reset(): void {
        this.actions = null
        this.state = defaultState()
        this.emit()
    }

    private normalizeState(candidate: CardStripState): CardStripState {
        const rows = Array.isArray(candidate.rows) ? candidate.rows : []
        const activeIndex = resolveSingleActiveCardIndex(rows, candidate)
        const activeRow = activeIndex >= 0 ? rows[activeIndex] : undefined
        return {
            ...candidate,
            rows,
            total: typeof candidate.total === 'number' ? candidate.total : rows.length,
            activeIndex,
            selectedCardId: candidate.isNewDraft ? null : (activeRow ? activeRow.cardId : candidate.selectedCardId),
            selectedNoteId: candidate.isNewDraft ? null : (activeRow ? activeRow.noteId : candidate.selectedNoteId),
        }
    }

    private emit(): void {
        for (const fn of this.listeners) {
            try {
                fn(this.state)
            } catch {
                // 隔离单个监听异常，保证广播不中断
            }
        }
    }
}
