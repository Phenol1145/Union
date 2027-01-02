import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import { localOwnerToken } from '../../../vscode-unimaterials/src/datasets/localOwnerToken'
import {
  BUILTIN_MODELS,
  DAY_MS,
  createCard,
  createDemoData,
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
  type ReviewLog,
  type ReviewRating,
  type ReviewUndoSnapshot,
} from '../../../packages/unicards/dist/src/index.js'
import {
  buildExternalMountRegisterPayload,
  buildFolderMountModeItems,
  discoverUniStorageAvailability,
  registerWorkingDirMount,
  resolveUniStorageMountQuery,
  type UniStorageAvailabilityResult,
  type UniStorageFolderPickItem,
  type UniStorageMountLike,
  type UniStorageZoneLike,
} from '../../../vscode-unicards/src/folderMountPicker'
import type {
  ManifestModuleRegistryEntry,
  VscodeWebviewPanelLike,
  VscodeWebviewViewLike,
} from '../host/types.js'

export const moduleId = 'unianki'
export const canonicalId = 'union.unianki'

const DEFAULT_DECK_ID = 'deck_research_default'
const DEFAULT_DECK_NAME = 'Research::Inbox'
const STATE_URI = 'union-state:///unianki/store.json'
const STATE_MODULE_SCOPE = 'union.unianki:state'
const PAPERS_STATE_URI = 'union-state:///unipapers/store.json'
const PAPERS_STATE_MODULE_SCOPE = 'union.unipapers:state'

interface VscodeUiHostFacade {
  refreshTreeView?(id: string): void
  getModuleMetadata(moduleId: string): {
    readonly registry: ManifestModuleRegistryEntry
    readonly viewTypes: Readonly<Record<string, 'tree' | 'webview'>>
  }
  openSkeletonPanel(opts: {
    readonly moduleId: string
    readonly viewType: string
    readonly title: string
    readonly html: string
  }): VscodeWebviewPanelLike
  showNotification(message: string): Promise<void>
}

interface ContextBusFacade {
  getActiveWorkspace(): { readonly workspaceId: string; readonly workspaceRoot?: string } | undefined
  getActiveSelection(): {
    readonly kind: string
    readonly itemIds: readonly string[]
    readonly primaryId?: string
    readonly metadata?: Readonly<Record<string, unknown>>
  }
  subscribeWorkspace(moduleId: string, fn: (ws: { readonly workspaceId: string }) => void): { dispose(): void }
}

interface SelectionFacade {
  emitSelection(input: {
    readonly docKey?: string
    readonly kind: 'pdf-annotation' | 'custom'
    readonly itemIds?: readonly string[]
    readonly primaryId?: string
    readonly metadata?: Readonly<Record<string, unknown>>
  }): unknown
}

interface CapabilitiesFacade {
  getModule(moduleId: string): {
    readonly id: string
    readonly state: string
    readonly enabled: boolean
    readonly capabilities: readonly string[]
  } | undefined
  hasCapability(moduleId: string, capability: string): boolean
}

interface DocumentsFacade {
  openDocument(input: {
    readonly uri?: string
    readonly fsPath?: string
    readonly scheme?: string
    readonly viewType?: string
    readonly content?: string
    readonly activate?: boolean
  }): { readonly docKey: string; readonly workspaceId: string }
  stageDocumentDraft(opts: {
    readonly moduleId: string
    readonly docKey: string
    readonly content: string
  }): unknown
  recoverDraft<T = unknown>(scope: {
    readonly workspaceId: string
    readonly docKey: string
    readonly moduleId: string
    readonly kind?: string
  }): { readonly payload?: T } | undefined
}

export interface PaperProvenanceInput {
  readonly docId: string
  readonly title: string
  readonly fsPath: string
  readonly uriString?: string
  readonly page: number
  readonly startOffset: number
  readonly endOffset: number
  readonly anchor: string
  readonly selectedText: string
  readonly pageDigest: string
  readonly digest: string
  readonly sourceUri: string
}

export interface CardProvenanceRecord {
  readonly id: string
  readonly provenanceKey: string
  readonly noteId: string
  readonly cardIds: readonly string[]
  readonly deckId: string
  readonly docId: string
  readonly title: string
  readonly fsPath: string
  readonly page: number
  readonly anchor: string
  readonly digest: string
  readonly sourceUri: string
  readonly annotationId?: string
  readonly createdAt: number
}

export interface GenerateCardFromPaperInput {
  readonly selection?: PaperProvenanceInput
  readonly deckId?: string
  readonly deckName?: string
  readonly modelId?: 'basic' | 'basic-reversed' | 'cloze'
  readonly front?: string
  readonly back?: string
  readonly extra?: string
  readonly annotationId?: string
  readonly tags?: readonly string[]
  readonly nowMs?: number
}

export interface GenerateCardResult {
  readonly deck: Deck
  readonly note: Note
  readonly cards: readonly Card[]
  readonly provenance: CardProvenanceRecord
  readonly rendered: readonly { readonly cardId: string; readonly front: string; readonly back: string }[]
  readonly deduplicated: boolean
}

interface PersistedAnkiState {
  decks: Deck[]
  models: NoteType[]
  notes: Note[]
  cards: Card[]
  revlogs: ReviewLog[]
  undoStack: ReviewUndoSnapshot[]
  provenances: CardProvenanceRecord[]
  presets: Array<{ id: string; name: string; desiredRetention: number; builtin?: boolean }>
  workingDir: string | null
  mounts: UniStorageFolderPickItem[]
  serverUrl: string
  activeCardStripIndex: number
}

export class UniAnkiRuntimeError extends Error {
  readonly code: string
  readonly details?: Readonly<Record<string, unknown>>

  constructor(code: string, message: string, details?: Readonly<Record<string, unknown>>) {
    super(message)
    this.name = 'UniAnkiRuntimeError'
    this.code = code
    this.details = details
  }
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function getVscodeApi(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('vscode') as typeof import('vscode')
  } catch {
    return null
  }
}

function parsePdfPagesStandalone(docId: string, rawText: string): Array<{ page: number; text: string; pageDigest: string }> {
  const normalized = rawText.replace(/\r\n/g, '\n')
  const markerRegex = /^%\s*PAGE\s+(\d+)\s*:?\s*$/gim
  const markers: Array<{ page: number; headerEnd: number; headerStart: number }> = []
  let m: RegExpExecArray | null
  while ((m = markerRegex.exec(normalized)) !== null) {
    markers.push({
      page: Math.max(1, Number(m[1])),
      headerStart: m.index,
      headerEnd: m.index + m[0].length,
    })
  }
  const rawPages: Array<{ page: number; text: string }> = []
  if (markers.length > 0) {
    for (let i = 0; i < markers.length; i++) {
      const start = markers[i]!.headerEnd
      const end = i + 1 < markers.length ? markers[i + 1]!.headerStart : normalized.length
      rawPages.push({
        page: markers[i]!.page,
        text: normalized.slice(start, end).trim() || `[Page ${markers[i]!.page}]`,
      })
    }
  } else {
    const split = normalized.split('\f').map((s) => s.trim()).filter(Boolean)
    if (split.length > 1) {
      split.forEach((txt, idx) => rawPages.push({ page: idx + 1, text: txt }))
    } else {
      const tjMatches = [...normalized.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g)]
        .map((hit) => hit[1]!.replace(/\\([()\\])/g, '$1'))
        .filter((s) => s.trim().length > 0)
      rawPages.push({ page: 1, text: (tjMatches.length > 0 ? tjMatches.join(' ') : normalized.trim()) || `[PDF:${docId}]` })
    }
  }
  return rawPages.map((p) => ({
    page: p.page,
    text: p.text,
    pageDigest: sha256Hex(JSON.stringify({ docId, page: p.page, text: p.text })),
  }))
}

function renderAnkiPanelHtml(title: string, details: readonly string[], bodyHtml = ''): string {
  const items = details.map((d) => `<li>${escapeHtml(d)}</li>`).join('')
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 16px;">
  <h2>${escapeHtml(title)}</h2>
  <ul>${items}</ul>
  ${bodyHtml}
</body>
</html>`
}

export async function setup(api: SubpluginApi): Promise<void> {
  const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
  const bus = api.hostService<ContextBusFacade>('union.contextBus')
  const selection = api.hostService<SelectionFacade>('union.selection')
  const capabilities = api.hostService<CapabilitiesFacade>('union.capabilities')
  const documents = api.hostService<DocumentsFacade>('union.documents')
  const vscodeApi = getVscodeApi()

  const workspaceStores = new Map<string, PersistedAnkiState>()
  const inflightGeneration = new Map<string, Promise<GenerateCardResult>>()
  const openPanels = new Set<VscodeWebviewPanelLike>()
  let cardStripView: VscodeWebviewViewLike | null = null
  let storageAuthorized = true
  let customStorageFetcher:
    | (() => Promise<{
        readonly mounts?: ReadonlyArray<UniStorageMountLike>
        readonly zones?: ReadonlyArray<UniStorageZoneLike>
        readonly workspaceRoot?: string
      }>)
    | null = null

  const getWorkspaceId = (): string => bus.getActiveWorkspace()?.workspaceId || 'empty-window'

  const readStore = (wsId = getWorkspaceId()): PersistedAnkiState => {
    const cached = workspaceStores.get(wsId)
    if (cached) return cached

    const doc = documents.openDocument({ uri: STATE_URI, activate: false })
    const recovered = documents.recoverDraft<{ content?: string }>({
      workspaceId: doc.workspaceId,
      docKey: doc.docKey,
      moduleId: STATE_MODULE_SCOPE,
    })

    let parsed: Partial<PersistedAnkiState> = {}
    if (typeof recovered?.payload?.content === 'string') {
      try {
        parsed = JSON.parse(recovered.payload.content) as Partial<PersistedAnkiState>
      } catch {
        parsed = {}
      }
    }

    const nowMs = Date.now()
    const defaultDeck: Deck = {
      id: DEFAULT_DECK_ID,
      name: DEFAULT_DECK_NAME,
      dailyNewLimit: 30,
      dailyReviewLimit: 200,
      desiredRetention: 0.9,
      createdAt: nowMs,
      updatedAt: nowMs,
    }

    const initialized: PersistedAnkiState = {
      decks: Array.isArray(parsed.decks) && parsed.decks.length > 0 ? parsed.decks : [defaultDeck],
      models: Array.isArray(parsed.models) && parsed.models.length > 0 ? parsed.models : [...BUILTIN_MODELS],
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      cards: Array.isArray(parsed.cards) ? parsed.cards : [],
      revlogs: Array.isArray(parsed.revlogs) ? parsed.revlogs : [],
      undoStack: Array.isArray(parsed.undoStack) ? parsed.undoStack : [],
      provenances: Array.isArray(parsed.provenances) ? parsed.provenances : [],
      presets:
        Array.isArray(parsed.presets) && parsed.presets.length > 0
          ? parsed.presets
          : [{ id: 'default', name: 'FSRS-5 Default (0.90)', desiredRetention: 0.9, builtin: true }],
      workingDir: typeof parsed.workingDir === 'string' ? parsed.workingDir : null,
      mounts: Array.isArray(parsed.mounts) ? parsed.mounts : [],
      serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : 'auto',
      activeCardStripIndex: typeof parsed.activeCardStripIndex === 'number' ? parsed.activeCardStripIndex : 0,
    }
    workspaceStores.set(wsId, initialized)
    return initialized
  }

  const persistStore = (wsId = getWorkspaceId()): void => {
    const state = readStore(wsId)
    const doc = documents.openDocument({ uri: STATE_URI, activate: false })
    documents.stageDocumentDraft({
      moduleId: STATE_MODULE_SCOPE,
      docKey: doc.docKey,
      content: JSON.stringify(state),
    })
  }

  const readPapersRegistryEntry = (docId: string): { fsPath: string; status: string; movedToPath?: string; docDigest?: string } | null => {
    const pDoc = documents.openDocument({ uri: PAPERS_STATE_URI, activate: false })
    const recovered = documents.recoverDraft<{ content?: string }>({
      workspaceId: pDoc.workspaceId,
      docKey: pDoc.docKey,
      moduleId: PAPERS_STATE_MODULE_SCOPE,
    })
    if (typeof recovered?.payload?.content !== 'string') return null
    try {
      const parsed = JSON.parse(recovered.payload.content) as {
        papers?: Array<{ docId: string; fsPath: string; status: string; movedToPath?: string; docDigest?: string }>
      }
      return parsed.papers?.find((p) => p.docId === docId) ?? null
    } catch {
      return null
    }
  }

  const verifyPaperSourceOnDisk = (target: {
    readonly docId: string
    readonly fsPath: string
    readonly page: number
    readonly anchor: string
    readonly digest: string
  }): { readonly paperPath: string; readonly selectedText: string; readonly pageText: string } => {
    const reg = readPapersRegistryEntry(target.docId)
    if (reg) {
      if (reg.status === 'moved') {
        throw new UniAnkiRuntimeError(
          'PAPER_SOURCE_MOVED',
          `关联文献已移动 (${reg.fsPath} -> ${reg.movedToPath ?? '未知路径'})`,
          { docId: target.docId, expectedPath: target.fsPath, actualPath: reg.movedToPath ?? null },
        )
      }
      if (reg.status === 'missing') {
        throw new UniAnkiRuntimeError(
          'PAPER_SOURCE_MISSING',
          `关联文献已被删除 (${target.docId})`,
          { docId: target.docId, expectedPath: target.fsPath },
        )
      }
      if (path.resolve(reg.fsPath) !== path.resolve(target.fsPath)) {
        throw new UniAnkiRuntimeError(
          'PAPER_SOURCE_MOVED',
          `关联文献路径已从 ${target.fsPath} 移动至 ${reg.fsPath}`,
          { docId: target.docId, expectedPath: target.fsPath, actualPath: reg.fsPath },
        )
      }
    }

    const expectedPath = path.resolve(target.fsPath)
    if (!fs.existsSync(expectedPath)) {
      // Check if an identical PDF exists in the same directory (external move)
      const dir = path.dirname(expectedPath)
      if (fs.existsSync(dir)) {
        for (const entry of fs.readdirSync(dir)) {
          if (!entry.toLowerCase().endsWith('.pdf')) continue
          const cand = path.join(dir, entry)
          if (path.resolve(cand) === expectedPath) continue
          try {
            const pages = parsePdfPagesStandalone(target.docId, fs.readFileSync(cand, 'utf8'))
            const pageObj = pages.find((p) => p.page === target.page)
            if (pageObj) {
              const m = /^p=(\d+);char=(\d+)-(\d+)/.exec(target.anchor)
              const slice = m ? pageObj.text.slice(Number(m[2]), Number(m[3])) : pageObj.text
              const candDigest = sha256Hex(
                JSON.stringify({
                  docId: target.docId,
                  page: pageObj.page,
                  anchor: target.anchor,
                  selectedText: slice,
                  pageDigest: pageObj.pageDigest,
                }),
              )
              if (candDigest === target.digest) {
                throw new UniAnkiRuntimeError(
                  'PAPER_SOURCE_MOVED',
                  `关联文献已从 ${expectedPath} 移动至 ${cand}`,
                  { docId: target.docId, expectedPath, actualPath: cand },
                )
              }
            }
          } catch (err) {
            if (err instanceof UniAnkiRuntimeError) throw err
          }
        }
      }
      throw new UniAnkiRuntimeError(
        'PAPER_SOURCE_MISSING',
        `关联文献 PDF 文件不存在: ${expectedPath}`,
        { docId: target.docId, expectedPath },
      )
    }

    const pages = parsePdfPagesStandalone(target.docId, fs.readFileSync(expectedPath, 'utf8'))
    const pageObj = pages.find((p) => p.page === target.page)
    if (!pageObj) {
      throw new UniAnkiRuntimeError('STALE_SOURCE', `文献 ${target.docId} 第 ${target.page} 页已不存在`)
    }
    const anchorMatch = /^p=(\d+);char=(\d+)-(\d+)/.exec(target.anchor)
    const selectedText = anchorMatch
      ? pageObj.text.slice(Number(anchorMatch[2]), Number(anchorMatch[3]))
      : pageObj.text
    const recomputedDigest = sha256Hex(
      JSON.stringify({
        docId: target.docId,
        page: pageObj.page,
        anchor: target.anchor,
        selectedText,
        pageDigest: pageObj.pageDigest,
      }),
    )
    if (recomputedDigest !== target.digest) {
      throw new UniAnkiRuntimeError('STALE_SOURCE', 'PDF 原文页内容或选区摘要已发生变化')
    }
    return { paperPath: expectedPath, selectedText, pageText: pageObj.text }
  }

  const ensureDeck = (deckId?: string, deckName?: string, nowMs = Date.now()): Deck => {
    const state = readStore()
    const cleanId = deckId?.trim() || DEFAULT_DECK_ID
    const foundById = state.decks.find((d) => d.id === cleanId)
    if (foundById) return foundById
    if (deckName?.trim()) {
      const foundByName = state.decks.find((d) => d.name === deckName.trim())
      if (foundByName) return foundByName
    }
    const created: Deck = {
      id: cleanId,
      name: deckName?.trim() || DEFAULT_DECK_NAME,
      dailyNewLimit: 30,
      dailyReviewLimit: 200,
      desiredRetention: 0.9,
      createdAt: nowMs,
      updatedAt: nowMs,
    }
    state.decks.push(created)
    return created
  }

  const findExistingCardResult = (provenanceKey: string): GenerateCardResult | null => {
    const state = readStore()
    const provenance = state.provenances.find((p) => p.provenanceKey === provenanceKey)
    if (!provenance) return null
    const note = state.notes.find((n) => n.id === provenance.noteId)
    const deck = state.decks.find((d) => d.id === provenance.deckId)
    const cards = state.cards.filter((c) => c.noteId === provenance.noteId)
    if (!note || !deck || cards.length === 0) return null
    const model = state.models.find((m) => m.id === note.modelId) ?? state.models[0]!
    const rendered = cards.map((card) => ({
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

  const resolveSelectionFromInputOrBus = (input?: GenerateCardFromPaperInput): PaperProvenanceInput => {
    if (input?.selection) return input.selection
    const activeSel = bus.getActiveSelection()
    if (activeSel?.kind === 'pdf-annotation' && activeSel.metadata) {
      const m = activeSel.metadata
      if (
        typeof m.docId === 'string' &&
        typeof m.title === 'string' &&
        typeof (m.fsPath ?? m.sourcePath) === 'string' &&
        typeof m.page === 'number' &&
        typeof m.anchor === 'string' &&
        typeof m.selectedText === 'string' &&
        typeof m.digest === 'string' &&
        typeof m.sourceUri === 'string'
      ) {
        return {
          docId: m.docId,
          title: m.title,
          fsPath: String(m.fsPath ?? m.sourcePath),
          page: m.page,
          startOffset: typeof m.startOffset === 'number' ? m.startOffset : 0,
          endOffset: typeof m.endOffset === 'number' ? m.endOffset : m.selectedText.length,
          anchor: m.anchor,
          selectedText: m.selectedText,
          pageDigest: typeof m.pageDigest === 'string' ? m.pageDigest : '',
          digest: m.digest,
          sourceUri: m.sourceUri,
        }
      }
    }
    throw new UniAnkiRuntimeError('INVALID_INPUT', '未提供或未检测到活跃的 PDF 文献选区')
  }

  const generateCardFromSelection = async (input: GenerateCardFromPaperInput): Promise<GenerateCardResult> => {
    const sel = resolveSelectionFromInputOrBus(input)
    verifyPaperSourceOnDisk({
      docId: sel.docId,
      fsPath: sel.fsPath,
      page: sel.page,
      anchor: sel.anchor,
      digest: sel.digest,
    })

    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const modelId = input.modelId ?? 'basic'
    const model = state.models.find((m) => m.id === modelId)
    if (!model) {
      throw new UniAnkiRuntimeError('INVALID_INPUT', `未知卡片模板: ${modelId}`)
    }

    const nowMs = input.nowMs ?? Date.now()
    const deck = ensureDeck(input.deckId, input.deckName, nowMs)

    let fields: Record<string, string>
    if (model.type === 'cloze') {
      const rawText = (input.front ?? `{{c1::${sel.selectedText}}}`).trim()
      const text = /\{\{c\d+::/.test(rawText) ? rawText : `{{c1::${rawText}}}`
      const extra = (input.extra ?? `${sel.title} · 第 ${sel.page} 页`).trim()
      fields = { Text: text, Extra: extra }
    } else {
      const front = (input.front ?? `【${sel.title} · 第 ${sel.page} 页】关键摘录要点？`).trim()
      const back = (input.back ?? sel.selectedText).trim()
      if (!front || !back) {
        throw new UniAnkiRuntimeError('INVALID_INPUT', '卡片正面与背面均不能为空')
      }
      fields = { Front: front, Back: back }
    }

    const provenanceKey = sha256Hex(
      JSON.stringify({
        workspaceId: wsId,
        docId: sel.docId,
        page: sel.page,
        anchor: sel.anchor,
        digest: sel.digest,
        modelId: model.id,
        deckId: deck.id,
        fields,
      }),
    )

    const existing = findExistingCardResult(provenanceKey)
    if (existing) return existing

    const inflight = inflightGeneration.get(provenanceKey)
    if (inflight) {
      const winner = await inflight
      return { ...winner, deduplicated: true }
    }

    const work = Promise.resolve().then((): GenerateCardResult => {
      const again = findExistingCardResult(provenanceKey)
      if (again) return again

      const noteId = `note_${provenanceKey.slice(0, 14)}`
      const tags = Array.from(
        new Set([
          'research',
          `doc:${sel.docId}`,
          `page:${sel.page}`,
          ...(input.tags ?? []).map((t) => t.trim()).filter(Boolean),
        ]),
      )

      const note: Note = {
        id: noteId,
        modelId: model.id,
        deckId: deck.id,
        fields,
        tags,
        sourcePointer: sel.sourceUri,
        createdAt: nowMs,
        updatedAt: nowMs,
      }

      const ords = expandCardOrds(model, fields)
      if (ords.length === 0) {
        throw new UniAnkiRuntimeError('INVALID_INPUT', '模板未展开任何卡片')
      }

      const cards: Card[] = ords.map((ord) =>
        createCard({
          id: `${noteId}_c${ord}`,
          noteId,
          deckId: deck.id,
          ord,
          createdAt: nowMs,
        }),
      )

      const provenance: CardProvenanceRecord = {
        id: `prov_${provenanceKey.slice(0, 14)}`,
        provenanceKey,
        noteId,
        cardIds: cards.map((c) => c.id),
        deckId: deck.id,
        docId: sel.docId,
        title: sel.title,
        fsPath: sel.fsPath,
        page: sel.page,
        anchor: sel.anchor,
        digest: sel.digest,
        sourceUri: sel.sourceUri,
        ...(input.annotationId ? { annotationId: input.annotationId } : {}),
        createdAt: nowMs,
      }

      state.notes.unshift(note)
      state.cards.unshift(...cards)
      state.provenances.unshift(provenance)
      persistStore(wsId)
      renderCardStrip()

      return {
        deck,
        note,
        cards,
        provenance,
        rendered: cards.map((c) => ({ cardId: c.id, ...renderCard(note, model, c.ord) })),
        deduplicated: false,
      }
    }).finally(() => {
      inflightGeneration.delete(provenanceKey)
    })

    inflightGeneration.set(provenanceKey, work)
    return work
  }

  const getReviewQueue = (opts: { deckId?: string; query?: string; nowMs?: number; limit?: number } = {}) => {
    const state = readStore()
    const nowMs = opts.nowMs ?? Date.now()
    const todayInt = dateToInt(nowMs)
    const deckById = new Map(state.decks.map((d) => [d.id, d]))
    const noteById = new Map(state.notes.map((n) => [n.id, n]))
    const modelById = new Map(state.models.map((m) => [m.id, m]))
    const provByNoteId = new Map(state.provenances.map((p) => [p.noteId, p]))

    let rows = state.cards
      .map((card) => {
        const note = noteById.get(card.noteId)
        const deck = deckById.get(card.deckId)
        return note && deck ? { card, note, deck, deckName: deck.name } : null
      })
      .filter((r): r is { card: Card; note: Note; deck: Deck; deckName: string } => r !== null)

    if (opts.deckId) rows = rows.filter((r) => r.deck.id === opts.deckId)
    if (opts.query?.trim()) {
      rows = filterCards(rows, opts.query.trim(), nowMs)
    } else {
      rows = rows.filter(({ card }) => {
        if (card.suspended) return false
        if (card.buriedUntil !== undefined && card.buriedUntil >= todayInt) return false
        return card.state === 'new' || card.due <= nowMs
      })
    }
    rows.sort((a, b) => a.card.due - b.card.due || a.card.id.localeCompare(b.card.id))

    return rows.slice(0, opts.limit ?? 50).map(({ card, note, deck }) => {
      const model = modelById.get(note.modelId) ?? state.models[0]!
      const rendered = renderCard(note, model, card.ord)
      const provenance = provByNoteId.get(note.id)
      return {
        card,
        note,
        deck,
        renderedFront: rendered.front,
        renderedBack: rendered.back,
        previews: previewRatings(card, nowMs, deck.desiredRetention),
        ...(provenance ? { provenance } : {}),
      }
    })
  }

  const reviewCard = (input: { cardId: string; rating: ReviewRating; nowMs?: number }) => {
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const idx = state.cards.findIndex((c) => c.id === input.cardId)
    if (idx < 0) {
      throw new UniAnkiRuntimeError('CARD_NOT_FOUND', `卡片不存在: ${input.cardId}`)
    }
    const card = state.cards[idx]!
    const deck = state.decks.find((d) => d.id === card.deckId) ?? ensureDeck(card.deckId)
    const nowMs = input.nowMs ?? Date.now()
    const { nextCard, log, snapshot } = scheduleCard(card, input.rating, nowMs, deck.desiredRetention)
    state.cards[idx] = nextCard
    state.revlogs.push(log)
    state.undoStack.push(snapshot)
    if (state.undoStack.length > 50) state.undoStack.shift()
    persistStore(wsId)
    renderCardStrip()
    return { nextCard, log, previews: previewRatings(nextCard, nowMs, deck.desiredRetention) }
  }

  const undoReview = () => {
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const snap = state.undoStack.pop()
    if (!snap) return { restored: false }
    const idx = state.cards.findIndex((c) => c.id === snap.card.id)
    if (idx >= 0) state.cards[idx] = snap.card
    state.revlogs = state.revlogs.filter((r) => r.id !== snap.logId)
    persistStore(wsId)
    renderCardStrip()
    return { restored: true, card: snap.card, removedLogId: snap.logId }
  }

  const getStats = (nowMs = Date.now()) => {
    const state = readStore()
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
    return {
      todayReviewed: state.revlogs.filter((l) => l.ts >= todayStart).length,
      totalCards: state.cards.length,
      newCount,
      learningCount,
      dueCount,
      reviewCount,
      revlogCount: state.revlogs.length,
    }
  }

  const jumpBackToPaper = async (cardId: string) => {
    const state = readStore()
    const card = state.cards.find((c) => c.id === cardId)
    if (!card) {
      throw new UniAnkiRuntimeError('CARD_NOT_FOUND', `卡片不存在: ${cardId}`)
    }
    const prov = state.provenances.find((p) => p.cardIds.includes(cardId) || p.noteId === card.noteId)
    if (!prov) {
      throw new UniAnkiRuntimeError('NOT_FOUND', `卡片 ${cardId} 缺少来源血缘记录`)
    }

    const verified = verifyPaperSourceOnDisk({
      docId: prov.docId,
      fsPath: prov.fsPath,
      page: prov.page,
      anchor: prov.anchor,
      digest: prov.digest,
    })

    const papersMod = capabilities.getModule('union.unipapers')
    if (papersMod && (papersMod.enabled === false || papersMod.state === 'disabled')) {
      throw new UniAnkiRuntimeError(
        'UNIPAPERS_DISABLED',
        'UniPapers 模块在当前工作区已停用，请先启用 UniPapers 后再跳转原文，或使用默认编辑器打开文件',
        { docId: prov.docId, fsPath: verified.paperPath, page: prov.page, anchor: prov.anchor },
      )
    }

    selection.emitSelection({
      kind: 'pdf-annotation',
      itemIds: [prov.docId],
      primaryId: prov.sourceUri,
      metadata: {
        ...prov,
        jumpRequest: true,
      },
    })

    if (vscodeApi?.commands?.executeCommand) {
      await Promise.resolve(
        vscodeApi.commands.executeCommand('unipapers.jumpToAnnotation', {
          docId: prov.docId,
          page: prov.page,
          anchor: prov.anchor,
          digest: prov.digest,
          expectedPath: prov.fsPath,
        }),
      ).catch(() => undefined)
    }

    return {
      ok: true,
      docId: prov.docId,
      title: prov.title,
      fsPath: verified.paperPath,
      page: prov.page,
      anchor: prov.anchor,
      digest: prov.digest,
      selectedText: verified.selectedText,
      pageText: verified.pageText,
      sourceUri: prov.sourceUri,
    }
  }

  const checkUniStorageAvailability = async (): Promise<UniStorageAvailabilityResult> => {
    let diagDisabled = false
    if (vscodeApi?.commands?.executeCommand) {
      try {
        const diag = (await vscodeApi.commands.executeCommand('union.host.getDiagnostics')) as
          | { readonly disabledModules?: readonly string[] }
          | undefined
        if (Array.isArray(diag?.disabledModules) && diag.disabledModules.includes('unistorage')) {
          diagDisabled = true
        }
      } catch {
        // ignore if host diagnostics command unavailable
      }
    }
    if (diagDisabled) {
      return discoverUniStorageAvailability({
        getModule: () => ({ id: 'union.unistorage', state: 'disabled', enabled: false }),
        isAuthorized: storageAuthorized,
      })
    }
    return discoverUniStorageAvailability({
      getModule: (id) => capabilities.getModule(id),
      hasCapability: (id, cap) => capabilities.hasCapability(id, cap),
      isAuthorized: storageAuthorized,
      getExtension: (id) => vscodeApi?.extensions?.getExtension?.(id),
    })
  }

  const renderCardStrip = (): void => {
    if (!cardStripView) return
    const state = readStore()
    const card = state.cards[state.activeCardStripIndex] ?? state.cards[0]
    const note = card ? state.notes.find((n) => n.id === card.noteId) : undefined
    const model = note ? state.models.find((m) => m.id === note.modelId) ?? state.models[0] : undefined
    const rendered = card && note && model ? renderCard(note, model, card.ord) : null
    cardStripView.webview.options = { enableScripts: false }
    cardStripView.webview.html = renderAnkiPanelHtml(
      'UniAnki · 底部记忆卡片条',
      [
        `totalCards: ${state.cards.length}`,
        `activeIndex: ${state.activeCardStripIndex}`,
        ...(note?.sourcePointer ? [`sourcePointer: ${note.sourcePointer}`] : []),
      ],
      rendered
        ? `<div><strong>Front</strong><div>${rendered.front}</div><hr/><strong>Back</strong><div>${rendered.back}</div></div>`
        : '<p>暂无卡片</p>',
    )
  }

  const wsSub = bus.subscribeWorkspace(api.id, () => {
    renderCardStrip()
  })

  api.onDispose(() => {
    wsSub.dispose()
    for (const p of openPanels) {
      try {
        p.dispose()
      } catch {
        // ignore already disposed
      }
    }
    openPanels.clear()
    cardStripView = null
  })

  // ---------- Languages ----------
  api.registerContribution('language', 'unianki-template', (docUri?: unknown) => ({
    ok: true,
    moduleId,
    languageId: 'unianki-template',
    uri: typeof docUri === 'string' ? docUri : null,
  }))

  api.registerContribution('language', 'unianki-preset', (docUri?: unknown) => ({
    ok: true,
    moduleId,
    languageId: 'unianki-preset',
    uri: typeof docUri === 'string' ? docUri : null,
  }))

  const selectWorkingDir = async (arg?: unknown) => {
    const opts = (arg && typeof arg === 'object' ? arg : {}) as {
      readonly mode?: 'unistorage' | 'external'
      readonly path?: string
    }
    const avail = await checkUniStorageAvailability()
    const modeItems = buildFolderMountModeItems(avail.available)

    if (opts.mode === 'unistorage' || (!opts.mode && !opts.path)) {
      const outcome = await resolveUniStorageMountQuery(avail, async () => {
        if (customStorageFetcher) return customStorageFetcher()
        return { mounts: [], zones: [] }
      })
      if (!outcome.ok) {
        return {
          ok: false,
          moduleId,
          errorCode: outcome.errorCode,
          message: outcome.message,
          fallbackMode: outcome.fallbackMode,
          modeItems,
        }
      }
      if (!opts.path) {
        return {
          ok: true,
          moduleId,
          mode: 'unistorage',
          items: outcome.items,
          modeItems,
        }
      }
    }

    if (opts.path) {
      const wsId = getWorkspaceId()
      const state = readStore(wsId)
      const res = registerWorkingDirMount(state.mounts, opts.path)
      state.mounts = res.mounts
      state.workingDir = res.mount.description
      persistStore(wsId)
      return {
        ok: true,
        moduleId,
        status: res.status,
        deduplicated: res.deduplicated,
        mount: res.mount,
        workingDir: state.workingDir,
        registerPayload: buildExternalMountRegisterPayload(res.mount.description, 'unianki'),
        message: res.message,
      }
    }

    return { ok: true, moduleId, availability: avail, modeItems }
  }

  // ---------- Programmatic / E2E Session Bridge ----------
  api.registerContribution('event', 'unianki.session', async (rawReq?: unknown) => {
    const req = (rawReq && typeof rawReq === 'object' ? rawReq : { action: 'getSnapshot' }) as Record<string, unknown>
    const state = readStore()

    switch (req.action) {
      case 'generateCard': {
        return generateCardFromSelection(req as unknown as GenerateCardFromPaperInput)
      }
      case 'reviewQueue': {
        return getReviewQueue({
          deckId: typeof req.deckId === 'string' ? req.deckId : undefined,
          query: typeof req.query === 'string' ? req.query : undefined,
          nowMs: typeof req.nowMs === 'number' ? req.nowMs : undefined,
          limit: typeof req.limit === 'number' ? req.limit : undefined,
        })
      }
      case 'answerCard': {
        return reviewCard({
          cardId: String(req.cardId ?? ''),
          rating: Number(req.rating ?? 3) as ReviewRating,
          nowMs: typeof req.nowMs === 'number' ? req.nowMs : undefined,
        })
      }
      case 'undoReview': {
        return undoReview()
      }
      case 'jumpToSource': {
        return jumpBackToPaper(String(req.cardId ?? ''))
      }
      case 'listCards': {
        return Object.freeze([...state.cards])
      }
      case 'listNotes': {
        return Object.freeze([...state.notes])
      }
      case 'listProvenances': {
        return Object.freeze([...state.provenances])
      }
      case 'setStorageProbe': {
        if (typeof req.authorized === 'boolean') storageAuthorized = req.authorized
        if (typeof req.fetcher === 'function') {
          customStorageFetcher = req.fetcher as typeof customStorageFetcher
        } else if (req.fetcher === null) {
          customStorageFetcher = null
        }
        return { ok: true, storageAuthorized }
      }
      case 'checkUniStorage': {
        return checkUniStorageAvailability()
      }
      case 'getSnapshot':
      default: {
        return {
          moduleId,
          workspaceId: getWorkspaceId(),
          stats: getStats(),
          decksCount: state.decks.length,
          notesCount: state.notes.length,
          cardsCount: state.cards.length,
          provenancesCount: state.provenances.length,
          workingDir: state.workingDir,
          mountsCount: state.mounts.length,
        }
      }
    }
  })

  if (vscodeApi?.window?.createWebviewPanel) {
    // VS Code already owns the contribution IDs via the single host. Mount the
    // same Gateway-backed workbench without activating a second extension.
    const { mountAnkiWorkbench } = await import('../../../vscode-unicards/src/extension')
    mountAnkiWorkbench({
      localOwnerToken,
      addDisposable: disposable => api.registerDisposable(disposable),
      hasStorage: async () => (await checkUniStorageAvailability()).available,
      registerTree<T extends object>(id: string, provider: import('vscode').TreeDataProvider<T>) {
        const changed = provider.onDidChangeTreeData?.(() => ui.refreshTreeView?.(id))
        if (changed) api.registerDisposable(changed)
        api.registerContribution('view', id, async (parent?: unknown) => {
          try {
            const nodes = await provider.getChildren(parent as T | undefined)
            return await Promise.all((nodes ?? []).map(async node => {
              const row = await provider.getTreeItem(node)
              // The host uses the item itself for getChildren and context menus.
              // DeckNode.collapsibleState is a string, VS Code requires the numeric enum.
              return Object.assign(row, node, { collapsibleState: row.collapsibleState })
            }))
          } catch {
            const retry = new vscodeApi.TreeItem('读取失败，点击重新连接 UniGateway')
            retry.command = { command: 'unianki.checkServer', title: '重新连接' }
            return [retry]
          }
        })
      },
      registerStrip(id, provider) {
        api.registerContribution('view', id, view => {
          provider.resolveWebviewView(view as import('vscode').WebviewView)
          return { ok: true, viewId: id, type: 'webview' }
        })
      },
      registerCommand<T>(id: string, run: (arg: T) => unknown) {
        api.registerContribution('command', id, async (arg?: unknown) => {
          // Explicit inter-module calls retain their provenance and mount protocols.
          if (id === 'unianki.newNote' && arg && typeof arg === 'object' && 'selection' in arg) {
            return generateCardFromSelection(arg as GenerateCardFromPaperInput)
          }
          if (id === 'unianki.inspectCardLineage') {
            const cardId = typeof arg === 'string' ? arg : arg && typeof arg === 'object' && 'cardId' in arg ? arg.cardId : undefined
            if (typeof cardId === 'string' && readStore().provenances.some(p => p.cardIds.includes(cardId))) {
              return jumpBackToPaper(cardId)
            }
          }
          if (id === 'unianki.selectWorkingDir' && arg && typeof arg === 'object' && ('mode' in arg || 'path' in arg)) {
            return selectWorkingDir(arg)
          }
          await run(arg as T)
          return { ok: true, moduleId, commandId: id }
        })
      },
    })
    return
  }

  // Headless contribution hosts have no VS Code runtime or interactive UI.
  // ---------- Views ----------
  api.registerContribution('view', 'unianki.decks', () => {
    const state = readStore()
    return state.decks.map((d) => ({
      id: `unianki:deck:${d.id}`,
      label: d.name,
      description: `${state.cards.filter((c) => c.deckId === d.id).length} 张卡`,
      contextValue: 'unianki.deck',
      deck: d,
    }))
  })

  api.registerContribution('view', 'unianki.templates', () => {
    const state = readStore()
    return [
      ...state.models.map((m) => ({
        id: `unianki:uat:${m.id}`,
        kind: 'uat',
        label: m.name,
        description: `${m.fields.length} 字段`,
        contextValue: 'unianki.templateItem',
      })),
      ...state.presets.map((p) => ({
        id: `unianki:uap:${p.id}`,
        kind: 'uap',
        label: p.name,
        description: `retention=${p.desiredRetention}`,
        contextValue: 'unianki.presetItem',
      })),
    ]
  })

  api.registerContribution('view', 'unianki.bottomCards', (rawView: unknown) => {
    cardStripView = rawView as VscodeWebviewViewLike
    renderCardStrip()
    return { ok: true, viewId: 'unianki.bottomCards', type: 'webview' }
  })

  // ---------- Commands ----------
  const openSimplePanel = (viewType: string, title: string, details: readonly string[], body = '') => {
    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType,
      title,
      html: renderAnkiPanelHtml(title, details, body),
    })
    openPanels.add(panel)
    panel.onDidDispose(() => openPanels.delete(panel))
    return panel
  }

  api.registerContribution('command', 'unianki.reviewDeck', (arg?: unknown) => {
    const opts = (arg && typeof arg === 'object' ? arg : {}) as { deckId?: string }
    const queue = getReviewQueue({ deckId: opts.deckId })
    openSimplePanel('unianki.review', 'UniAnki 复习台', [
      `queueCount: ${queue.length}`,
      `stats: ${JSON.stringify(getStats())}`,
    ])
    return { ok: true, moduleId, queueCount: queue.length, queue }
  })

  const upsertDeckHandler = (arg?: unknown) => {
    const name = typeof arg === 'string'
      ? arg.trim()
      : (arg && typeof arg === 'object' && 'name' in arg ? String((arg as { name: unknown }).name ?? '').trim() : '')
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const deck = ensureDeck(
      name ? `deck_${sha256Hex(name).slice(0, 10)}` : undefined,
      name || `Lecture ${state.decks.length + 1}`,
    )
    persistStore(wsId)
    return { ok: true, moduleId, deck }
  }

  api.registerContribution('command', 'unianki.createDeck', upsertDeckHandler)
  api.registerContribution('command', 'unianki.createSubDeck', upsertDeckHandler)
  api.registerContribution('command', 'unianki.createLecture', upsertDeckHandler)

  const deleteDeckHandler = (arg?: unknown) => {
    const deckId = typeof arg === 'string'
      ? arg
      : (arg && typeof arg === 'object' && 'deckId' in arg ? String((arg as { deckId: unknown }).deckId) : '')
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const before = state.decks.length
    state.decks = state.decks.filter((d) => d.id !== deckId)
    persistStore(wsId)
    return { ok: true, moduleId, deleted: before !== state.decks.length, deckId }
  }

  api.registerContribution('command', 'unianki.deleteDeck', deleteDeckHandler)
  api.registerContribution('command', 'unianki.deleteLecture', deleteDeckHandler)

  api.registerContribution('command', 'unianki.newNote', (arg?: unknown) => {
    if (arg && typeof arg === 'object' && ('selection' in arg || bus.getActiveSelection().kind === 'pdf-annotation')) {
      return generateCardFromSelection((arg as GenerateCardFromPaperInput) ?? {})
    }
    openSimplePanel('unianki.browser', 'UniAnki 新建笔记', [`decks: ${readStore().decks.length}`])
    return { ok: true, moduleId, commandId: 'unianki.newNote' }
  })

  api.registerContribution('command', 'unianki.openBrowser', () => {
    const state = readStore()
    openSimplePanel('unianki.browser', 'UniAnki 卡片浏览器', [
      `decks: ${state.decks.length}`,
      `notes: ${state.notes.length}`,
      `cards: ${state.cards.length}`,
    ])
    return { ok: true, moduleId, cardsCount: state.cards.length, notesCount: state.notes.length }
  })

  api.registerContribution('command', 'unianki.openEditMode', () => {
    const state = readStore()
    openSimplePanel('unianki.browser', 'UniAnki 编辑模式', [`cards: ${state.cards.length}`])
    return { ok: true, moduleId, editMode: true }
  })

  api.registerContribution('command', 'unianki.openStats', () => {
    const stats = getStats()
    openSimplePanel('unianki.stats', 'UniAnki 学习统计', [JSON.stringify(stats)])
    return { ok: true, moduleId, stats }
  })

  api.registerContribution('command', 'unianki.inspectCardLineage', async (arg?: unknown) => {
    const cardId = typeof arg === 'string'
      ? arg
      : (arg && typeof arg === 'object' && 'cardId' in arg ? String((arg as { cardId: unknown }).cardId) : '')
    if (!cardId) {
      const state = readStore()
      return { ok: true, moduleId, provenances: state.provenances }
    }
    return jumpBackToPaper(cardId)
  })

  api.registerContribution('command', 'unianki.seedDemo', () => {
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const demo = createDemoData()
    let addedCards = 0
    for (const d of demo.decks) {
      if (!state.decks.some((x) => x.id === d.id)) state.decks.push(d)
    }
    for (const n of demo.notes) {
      if (!state.notes.some((x) => x.id === n.id)) state.notes.push(n)
    }
    for (const c of demo.cards) {
      if (!state.cards.some((x) => x.id === c.id)) {
        state.cards.push(c)
        addedCards++
      }
    }
    persistStore(wsId)
    return { ok: true, moduleId, seeded: addedCards > 0, addedCards, totalCards: state.cards.length }
  })

  api.registerContribution('command', 'unianki.importApkg', () => ({
    ok: true,
    moduleId,
    status: 'requires-gateway-backend',
  }))

  api.registerContribution('command', 'unianki.exportApkg', () => ({
    ok: true,
    moduleId,
    totalCards: readStore().cards.length,
  }))

  api.registerContribution('command', 'unianki.backendInfo', () => ({
    ok: true,
    moduleId,
    engine: 'unicards-fsrs5-local',
    serverUrl: readStore().serverUrl,
    stats: getStats(),
  }))

  api.registerContribution('command', 'unianki.refresh', () => {
    renderCardStrip()
    return { ok: true, moduleId, stats: getStats() }
  })

  api.registerContribution('command', 'unianki.checkServer', () => ({
    ok: true,
    moduleId,
    serverUrl: readStore().serverUrl,
    stats: getStats(),
  }))

  api.registerContribution('command', 'unianki.setServerUrl', (newUrl?: unknown) => {
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    if (typeof newUrl === 'string' && newUrl.trim()) {
      state.serverUrl = newUrl.trim()
      persistStore(wsId)
    }
    return { ok: true, moduleId, serverUrl: state.serverUrl }
  })

  api.registerContribution('command', 'unianki.focusCardStrip', () => {
    renderCardStrip()
    return { ok: true, moduleId, activeIndex: readStore().activeCardStripIndex }
  })

  const stepCard = (delta: number) => {
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    if (state.cards.length === 0) return { ok: true, moduleId, activeIndex: 0 }
    state.activeCardStripIndex = Math.max(0, Math.min(state.cards.length - 1, state.activeCardStripIndex + delta))
    persistStore(wsId)
    renderCardStrip()
    return { ok: true, moduleId, activeIndex: state.activeCardStripIndex, cardId: state.cards[state.activeCardStripIndex]?.id }
  }

  api.registerContribution('command', 'unianki.prevCard', () => stepCard(-1))
  api.registerContribution('command', 'unianki.nextCard', () => stepCard(1))

  const openTemplateStudio = (title = 'UniAnki 模板工作室') => {
    const state = readStore()
    openSimplePanel('unianki.templateStudio', title, [
      `models: ${state.models.length}`,
      `presets: ${state.presets.length}`,
    ])
    return { ok: true, moduleId, modelsCount: state.models.length, presetsCount: state.presets.length }
  }

  api.registerContribution('command', 'unianki.openTemplateStudio', () => openTemplateStudio())
  api.registerContribution('command', 'unianki.manageTemplates', () => openTemplateStudio())
  api.registerContribution('command', 'unianki.templates.create', () => openTemplateStudio('新建卡片模板 (.uat)'))
  api.registerContribution('command', 'unianki.presets.create', () => openTemplateStudio('新建复习预设 (.uap)'))
  api.registerContribution('command', 'unianki.templates.importFromUnidit', () => ({ ok: true, moduleId }))
  api.registerContribution('command', 'unianki.templates.refresh', () => ({ ok: true, moduleId, modelsCount: readStore().models.length }))
  api.registerContribution('command', 'unianki.templates.openEditor', () => openTemplateStudio())
  api.registerContribution('command', 'unianki.templates.extractToUnidit', () => ({ ok: true, moduleId }))
  api.registerContribution('command', 'unianki.templates.openSource', () => ({ ok: true, moduleId }))
  api.registerContribution('command', 'unianki.templates.deleteItem', () => ({ ok: true, moduleId }))

  api.registerContribution('command', 'unianki.selectWorkingDir', selectWorkingDir)
}
