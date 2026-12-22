import {
  DAY_MS,
  createCard,
  dateToInt,
  expandCardOrds,
  filterCards,
  previewRatings,
  renderCard,
  scheduleCard,
  type Card,
  type Deck,
  type Note,
  type NoteType,
  type ReviewRating,
} from '../../../../../packages/unicards/dist/src/index.js'
import { sha256Hex } from '@/services/workbenchSession'
import type { SubpluginApi, SubpluginModule } from '../../adapters/types'
import {
  DEFAULT_RESEARCH_DECK_ID,
  DEFAULT_RESEARCH_DECK_NAME,
  ResearchWorkspaceStore,
} from './store'
import {
  ResearchWorkbenchError,
  type CardProvenanceRecord,
  type GenerateCardInput,
  type GenerateCardResult,
  type JumpToSourceResult,
  type UniAnkiDeckSummary,
  type UniAnkiQueueItem,
  type UniAnkiReviewResult,
  type UniAnkiStats,
  type UniAnkiUndoResult,
} from './types'
import type { UniPapersService } from './unipapers'

const MAX_FIELD_LEN = 8192

export interface UniAnkiServiceOptions {
  readonly store: ResearchWorkspaceStore
  readonly papers: UniPapersService
}

export class UniAnkiService {
  private readonly store: ResearchWorkspaceStore
  private readonly papers: UniPapersService
  private readonly inflightGeneration = new Map<string, Promise<GenerateCardResult>>()

  constructor(options: UniAnkiServiceOptions) {
    this.store = options.store
    this.papers = options.papers
  }

  private ensureDeck(deckId?: string, deckName?: string, nowMs = Date.now()): Deck {
    const state = this.store.read()
    const targetId = deckId?.trim() || DEFAULT_RESEARCH_DECK_ID
    let deck = state.decks.find(d => d.id === targetId)
    if (deck) return deck
    if (deckName?.trim()) {
      const byName = state.decks.find(d => d.name === deckName.trim())
      if (byName) return byName
    }
    deck = {
      id: targetId,
      name: deckName?.trim() || DEFAULT_RESEARCH_DECK_NAME,
      dailyNewLimit: 30,
      dailyReviewLimit: 200,
      desiredRetention: 0.9,
      createdAt: nowMs,
      updatedAt: nowMs,
    }
    state.decks.push(deck)
    return deck
  }

  private getModel(modelId: 'basic' | 'basic-reversed' | 'cloze' = 'basic'): NoteType {
    const state = this.store.read()
    const found = state.models.find(m => m.id === modelId)
    if (!found) {
      throw new ResearchWorkbenchError('INVALID_INPUT', `未知卡片模板: ${modelId}`)
    }
    return found
  }

  private resolveFields(
    model: NoteType,
    input: GenerateCardInput,
  ): Record<string, string> {
    const { selection } = input
    if (model.type === 'cloze') {
      const rawText = (input.front ?? `{{c1::${selection.selectedText}}}`).trim()
      if (!rawText || rawText.length > MAX_FIELD_LEN) {
        throw new ResearchWorkbenchError('INVALID_INPUT', 'Cloze 卡片内容不能为空或超过长度上限')
      }
      const text = /\{\{c\d+::/.test(rawText) ? rawText : `{{c1::${rawText}}}`
      const extra = (
        input.extra ??
        `${selection.title} · 第 ${selection.page} 页 (${selection.sourcePath})`
      ).trim()
      return { Text: text, Extra: extra }
    }

    const front = (
      input.front ?? `【${selection.title} · 第 ${selection.page} 页】关键摘录要点？`
    ).trim()
    const back = (input.back ?? selection.selectedText).trim()
    if (!front || !back || front.length > MAX_FIELD_LEN || back.length > MAX_FIELD_LEN) {
      throw new ResearchWorkbenchError('INVALID_INPUT', '卡片正面与背面均不能为空或超过长度上限')
    }
    return { Front: front, Back: back }
  }

  /**
   * 由 UniPapers 选区 / 批注生成 UniAnki 卡片：
   * - 保留完整来源血缘 (`docId`, `page`, `anchor`, `digest`, `sourcePath`, `sourceUri`)；
   * - 重复触发（含同一选择连续点击、并发触发或重启后重新触发）幂等去重，绝不生成重复卡片。
   */
  public async generateCardFromSelection(input: GenerateCardInput): Promise<GenerateCardResult> {
    if (!input || !input.selection) {
      throw new ResearchWorkbenchError('INVALID_INPUT', '制卡需要提供有效的文献选区')
    }

    // 制卡前必须校验原文献仍然可达且摘要一致
    this.papers.verifySelectionSource(input.selection)

    const modelId = input.modelId ?? 'basic'
    const model = this.getModel(modelId)
    const nowMs = input.nowMs ?? Date.now()
    const deck = this.ensureDeck(input.deckId, input.deckName, nowMs)
    const fields = this.resolveFields(model, input)

    const provenanceKey = sha256Hex(
      JSON.stringify({
        docId: input.selection.docId,
        page: input.selection.page,
        anchor: input.selection.anchor,
        digest: input.selection.digest,
        modelId: model.id,
        deckId: deck.id,
        fields,
      }),
    )

    const existingResult = this.findExistingCardResult(provenanceKey)
    if (existingResult) {
      return existingResult
    }

    const inflight = this.inflightGeneration.get(provenanceKey)
    if (inflight) {
      const winner = await inflight
      return { ...winner, deduplicated: true }
    }

    const work = Promise.resolve().then((): GenerateCardResult => {
      const again = this.findExistingCardResult(provenanceKey)
      if (again) return again

      const state = this.store.read()
      const noteId = `note_${provenanceKey.slice(0, 16)}`
      const tags = Array.from(
        new Set([
          'research',
          `doc:${input.selection.docId}`,
          `page:${input.selection.page}`,
          ...(input.tags ?? []).map(t => t.trim()).filter(Boolean),
        ]),
      )

      const note: Note = {
        id: noteId,
        modelId: model.id,
        deckId: deck.id,
        fields,
        tags,
        sourcePointer: input.selection.sourceUri,
        createdAt: nowMs,
        updatedAt: nowMs,
      }

      const ords = expandCardOrds(model, fields)
      if (ords.length === 0) {
        throw new ResearchWorkbenchError('INVALID_INPUT', '当前模板未能展开任何有效卡片（请检查 Cloze 或正反面字段）')
      }

      const cards: Card[] = ords.map(ord =>
        createCard({
          id: `${noteId}_c${ord}`,
          noteId,
          deckId: deck.id,
          ord,
          createdAt: nowMs,
        }),
      )

      const provenance: CardProvenanceRecord = {
        id: `prov_${provenanceKey.slice(0, 16)}`,
        provenanceKey,
        noteId,
        cardIds: cards.map(c => c.id),
        deckId: deck.id,
        docId: input.selection.docId,
        title: input.selection.title,
        sourcePath: input.selection.sourcePath,
        page: input.selection.page,
        anchor: input.selection.anchor,
        digest: input.selection.digest,
        sourceUri: input.selection.sourceUri,
        ...(input.annotationId ? { annotationId: input.annotationId } : {}),
        createdAt: nowMs,
      }

      state.notes.unshift(note)
      state.cards.unshift(...cards)
      state.cardProvenances.unshift(provenance)
      this.store.commit()

      const rendered = cards.map(card => ({
        cardId: card.id,
        ...renderCard(note, model, card.ord),
      }))

      return {
        deck,
        note,
        cards,
        provenance,
        rendered,
        deduplicated: false,
      }
    }).finally(() => {
      this.inflightGeneration.delete(provenanceKey)
    })

    this.inflightGeneration.set(provenanceKey, work)
    return work
  }

  private findExistingCardResult(provenanceKey: string): GenerateCardResult | null {
    const state = this.store.read()
    const provenance = state.cardProvenances.find(p => p.provenanceKey === provenanceKey)
    if (!provenance) return null
    const note = state.notes.find(n => n.id === provenance.noteId)
    const deck = state.decks.find(d => d.id === provenance.deckId)
    const cards = state.cards.filter(c => c.noteId === provenance.noteId)
    if (!note || !deck || cards.length === 0) return null
    const model = state.models.find(m => m.id === note.modelId) ?? this.getModel('basic')
    const rendered = cards.map(card => ({
      cardId: card.id,
      ...renderCard(note, model, card.ord),
    }))
    return {
      deck,
      note,
      cards,
      provenance,
      rendered,
      deduplicated: true,
    }
  }

  public listCards(): readonly Card[] {
    return Object.freeze([...this.store.read().cards])
  }

  public listNotes(): readonly Note[] {
    return Object.freeze([...this.store.read().notes])
  }

  public listProvenances(): readonly CardProvenanceRecord[] {
    return Object.freeze([...this.store.read().cardProvenances])
  }

  public getProvenanceForCard(cardId: string): CardProvenanceRecord | null {
    const state = this.store.read()
    const card = state.cards.find(c => c.id === cardId)
    if (!card) return null
    return (
      state.cardProvenances.find(p => p.cardIds.includes(cardId) || p.noteId === card.noteId) ?? null
    )
  }

  public listDecks(nowMs = Date.now()): readonly UniAnkiDeckSummary[] {
    const state = this.store.read()
    const todayInt = dateToInt(nowMs)
    return Object.freeze(
      state.decks.map(deck => {
        const deckCards = state.cards.filter(c => c.deckId === deck.id)
        let newCount = 0
        let learningCount = 0
        let dueCount = 0
        for (const card of deckCards) {
          if (card.suspended) continue
          if (card.buriedUntil !== undefined && card.buriedUntil >= todayInt) continue
          if (card.state === 'new') {
            newCount++
          } else if (card.state === 'learning' || card.state === 'relearning') {
            learningCount++
            if (card.due <= nowMs) dueCount++
          } else if (card.state === 'review' && card.due <= nowMs) {
            dueCount++
          }
        }
        return Object.freeze({
          ...deck,
          newCount,
          learningCount,
          dueCount,
          totalCount: deckCards.length,
        })
      }),
    )
  }

  public getReviewQueue(options: {
    readonly deckId?: string
    readonly query?: string
    readonly nowMs?: number
    readonly limit?: number
  } = {}): readonly UniAnkiQueueItem[] {
    const nowMs = options.nowMs ?? Date.now()
    const todayInt = dateToInt(nowMs)
    const limit = options.limit ?? 50
    const state = this.store.read()

    const deckById = new Map(state.decks.map(d => [d.id, d]))
    const noteById = new Map(state.notes.map(n => [n.id, n]))
    const modelById = new Map(state.models.map(m => [m.id, m]))
    const provByNoteId = new Map(state.cardProvenances.map(p => [p.noteId, p]))

    let rows = state.cards
      .map(card => {
        const note = noteById.get(card.noteId)
        const deck = deckById.get(card.deckId)
        if (!note || !deck) return null
        return { card, note, deck, deckName: deck.name }
      })
      .filter((r): r is { card: Card; note: Note; deck: Deck; deckName: string } => r !== null)

    if (options.deckId) {
      rows = rows.filter(r => r.deck.id === options.deckId)
    }

    if (options.query?.trim()) {
      rows = filterCards(rows, options.query.trim(), nowMs)
    } else {
      rows = rows.filter(({ card }) => {
        if (card.suspended) return false
        if (card.buriedUntil !== undefined && card.buriedUntil >= todayInt) return false
        return card.state === 'new' || card.due <= nowMs
      })
    }

    rows.sort((a, b) => a.card.due - b.card.due || a.card.id.localeCompare(b.card.id))

    return Object.freeze(
      rows.slice(0, limit).map(({ card, note, deck }) => {
        const model = modelById.get(note.modelId) ?? this.getModel('basic')
        const rendered = renderCard(note, model, card.ord)
        const previews = previewRatings(card, nowMs, deck.desiredRetention)
        const provenance = provByNoteId.get(note.id)
        return Object.freeze({
          card,
          note,
          deck,
          renderedFront: rendered.front,
          renderedBack: rendered.back,
          previews,
          ...(provenance ? { provenance } : {}),
        })
      }),
    )
  }

  /**
   * 使用 @uni/unicards FSRS-5 调度器完成一次复习作答并持久化进度与撤回快照。
   */
  public reviewCard(input: {
    readonly cardId: string
    readonly rating: ReviewRating
    readonly nowMs?: number
  }): UniAnkiReviewResult {
    if (![1, 2, 3, 4].includes(input.rating)) {
      throw new ResearchWorkbenchError('INVALID_INPUT', '复习评分必须为 1 (Again) | 2 (Hard) | 3 (Good) | 4 (Easy)')
    }
    const state = this.store.read()
    const idx = state.cards.findIndex(c => c.id === input.cardId)
    if (idx < 0) {
      throw new ResearchWorkbenchError('CARD_NOT_FOUND', `卡片不存在: ${input.cardId}`, {
        cardId: input.cardId,
      })
    }

    const card = state.cards[idx]
    const deck = state.decks.find(d => d.id === card.deckId) ?? this.ensureDeck(card.deckId)
    const nowMs = input.nowMs ?? Date.now()
    const { nextCard, log, snapshot } = scheduleCard(card, input.rating, nowMs, deck.desiredRetention)

    state.cards[idx] = nextCard
    state.revlogs.push(log)
    state.undoStack.push(snapshot)
    if (state.undoStack.length > 50) state.undoStack.shift()
    this.store.commit()

    const provenance = this.getProvenanceForCard(nextCard.id) ?? undefined
    return {
      nextCard,
      log,
      previews: previewRatings(nextCard, nowMs, deck.desiredRetention),
      ...(provenance ? { provenance } : {}),
    }
  }

  public undoLastReview(): UniAnkiUndoResult {
    const state = this.store.read()
    const snap = state.undoStack.pop()
    if (!snap) {
      return { restored: false }
    }
    const idx = state.cards.findIndex(c => c.id === snap.card.id)
    if (idx >= 0) {
      state.cards[idx] = snap.card
    }
    state.revlogs = state.revlogs.filter(r => r.id !== snap.logId)
    this.store.commit()
    return {
      restored: true,
      card: snap.card,
      removedLogId: snap.logId,
    }
  }

  public getStats(nowMs = Date.now()): UniAnkiStats {
    const state = this.store.read()
    const todayStart = nowMs - (nowMs % DAY_MS)
    let newCount = 0
    let learningCount = 0
    let dueCount = 0
    let reviewCount = 0
    for (const c of state.cards) {
      if (c.state === 'new') newCount++
      else if (c.state === 'learning' || c.state === 'relearning') {
        learningCount++
        if (!c.suspended && c.due <= nowMs) dueCount++
      } else if (c.state === 'review') {
        reviewCount++
        if (!c.suspended && c.due <= nowMs) dueCount++
      }
    }
    const todayReviewed = state.revlogs.filter(l => l.ts >= todayStart).length
    return {
      todayReviewed,
      totalCards: state.cards.length,
      newCount,
      learningCount,
      dueCount,
      reviewCount,
      revlogCount: state.revlogs.length,
    }
  }

  /**
   * 由记忆卡片跳回 UniPapers 原文献页码与选区，若文献已移动/删除则明确报错。
   */
  public jumpBackToPaper(cardId: string): JumpToSourceResult {
    const state = this.store.read()
    const card = state.cards.find(c => c.id === cardId)
    if (!card) {
      throw new ResearchWorkbenchError('CARD_NOT_FOUND', `卡片不存在: ${cardId}`, { cardId })
    }
    const provenance = this.getProvenanceForCard(cardId)
    if (!provenance) {
      throw new ResearchWorkbenchError('NOT_FOUND', `卡片 ${cardId} 缺少来源血缘记录`, { cardId })
    }
    return this.papers.jumpToSource({
      docId: provenance.docId,
      page: provenance.page,
      anchor: provenance.anchor,
      digest: provenance.digest,
      expectedPath: provenance.sourcePath,
    })
  }
}

export function createUniAnkiSubplugin(service: UniAnkiService): SubpluginModule {
  return {
    setup(api: SubpluginApi) {
      api.registerContribution('command', 'unianki.open', () => ({
        moduleId: 'unianki',
        stats: service.getStats(),
        decks: service.listDecks(),
      }))

      api.registerContribution('command', 'unianki.generateCard', (input: unknown) =>
        service.generateCardFromSelection(input as GenerateCardInput),
      )

      api.registerContribution(
        'command',
        'unianki.reviewQueue',
        (opts?: unknown) =>
          service.getReviewQueue(
            (opts && typeof opts === 'object' ? opts : {}) as {
              deckId?: string
              query?: string
              nowMs?: number
              limit?: number
            },
          ),
      )

      api.registerContribution(
        'command',
        'unianki.answerCard',
        (input: unknown) =>
          service.reviewCard(
            input as { cardId: string; rating: ReviewRating; nowMs?: number },
          ),
      )

      api.registerContribution('command', 'unianki.undoReview', () => service.undoLastReview())

      api.registerContribution('command', 'unianki.jumpToSource', (cardId: unknown) =>
        service.jumpBackToPaper(String(cardId ?? '')),
      )

      api.registerContribution('view', 'unianki.main', () => ({
        moduleId: 'unianki',
        stats: service.getStats(),
        decks: service.listDecks(),
        provenanceCount: service.listProvenances().length,
      }))

      api.onDispose(() => {
        // cleanup handled by host contribution disposers
      })
    },
  }
}
