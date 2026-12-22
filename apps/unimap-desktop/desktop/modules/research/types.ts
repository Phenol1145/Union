import type {
  Card,
  Deck,
  Note,
  NoteType,
  RatingPreviews,
  ReviewLog,
  ReviewRating,
  ReviewUndoSnapshot,
} from '../../../../../packages/unicards/dist/src/index.js'

export type ResearchErrorCode =
  | 'INVALID_INPUT'
  | 'FORBIDDEN'
  | 'UNAUTHORIZED'
  | 'CAPABILITY_DENIED'
  | 'FLOW_ENGINE_OFFLINE'
  | 'DIRECT_NETWORK_BYPASS_FORBIDDEN'
  | 'SESSION_INVALIDATED'
  | 'WORKSPACE_SWITCHED'
  | 'PAPER_SOURCE_MISSING'
  | 'PAPER_SOURCE_MOVED'
  | 'STALE_SOURCE'
  | 'CARD_NOT_FOUND'
  | 'NOT_FOUND'

export class ResearchWorkbenchError extends Error {
  public readonly code: ResearchErrorCode
  public readonly details?: Readonly<Record<string, unknown>>

  constructor(
    code: ResearchErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message)
    this.name = 'ResearchWorkbenchError'
    this.code = code
    if (details !== undefined) {
      this.details = Object.freeze({ ...details })
    }
  }
}

export interface PaperPage {
  readonly page: number
  readonly text: string
  readonly pageDigest: string
}

export interface PaperDocument {
  readonly docId: string
  readonly title: string
  readonly authors: readonly string[]
  readonly year?: number
  readonly sourcePath: string
  readonly status: 'available' | 'moved' | 'missing'
  readonly movedToPath?: string
  readonly pages: readonly PaperPage[]
  readonly docDigest: string
  readonly tags: readonly string[]
  readonly createdAt: number
  readonly updatedAt: number
}

export interface PaperSelectionProvenance {
  readonly docId: string
  readonly title: string
  readonly sourcePath: string
  readonly page: number
  readonly startOffset: number
  readonly endOffset: number
  readonly anchor: string
  readonly selectedText: string
  readonly pageDigest: string
  readonly digest: string
  readonly sourceUri: string
  readonly capturedAt: number
}

export interface PaperAnnotation {
  readonly id: string
  readonly dedupKey: string
  readonly docId: string
  readonly title: string
  readonly sourcePath: string
  readonly page: number
  readonly anchor: string
  readonly digest: string
  readonly sourceUri: string
  readonly selectedText: string
  readonly note: string
  readonly color?: string
  readonly tags: readonly string[]
  readonly createdAt: number
  readonly updatedAt: number
}

export interface JumpToSourceTarget {
  readonly docId: string
  readonly page: number
  readonly anchor: string
  readonly digest: string
  readonly expectedPath?: string
}

export interface JumpToSourceResult {
  readonly ok: true
  readonly docId: string
  readonly title: string
  readonly sourcePath: string
  readonly page: number
  readonly anchor: string
  readonly digest: string
  readonly selectedText: string
  readonly pageText: string
}

export interface UniSearchIndexItem {
  readonly id: string
  readonly origin: 'offline-index' | 'flowengine-web'
  readonly docId: string
  readonly title: string
  readonly authors: readonly string[]
  readonly page: number
  readonly anchor: string
  readonly snippet: string
  readonly sourcePath?: string
  readonly sourceUrl?: string
  readonly digest: string
  readonly tags: readonly string[]
  readonly indexedAt: number
}

export interface UniSearchHit {
  readonly id: string
  readonly origin: 'offline-index' | 'flowengine-web'
  readonly docId: string
  readonly title: string
  readonly authors: readonly string[]
  readonly page: number
  readonly anchor: string
  readonly snippet: string
  readonly sourcePath?: string
  readonly sourceUrl?: string
  readonly digest: string
  readonly tags: readonly string[]
  readonly score: number
}

export interface UniSearchAuditEvent {
  readonly id: string
  readonly kind: 'offline-query' | 'flowengine-web-query' | 'capture'
  readonly query: string
  readonly resultCount: number
  readonly status: 'ok' | 'denied' | 'error'
  readonly reasonCode?: ResearchErrorCode
  readonly ts: number
}

export interface FlowEngineSearchTransportRequest {
  readonly query: string
  readonly limit: number
  readonly workspaceId: string
  readonly generation: number
  readonly provider?: string
  readonly signal: AbortSignal
}

export interface FlowEngineSearchTransportHit {
  readonly id?: string
  readonly title: string
  readonly url: string
  readonly snippet: string
  readonly authors?: readonly string[]
  readonly tags?: readonly string[]
}

export interface FlowEngineSearchTransportResult {
  readonly provider: string
  readonly hits: readonly FlowEngineSearchTransportHit[]
}

export type FlowEngineSearchTransport = (
  request: FlowEngineSearchTransportRequest,
) => Promise<FlowEngineSearchTransportResult>

export interface CardProvenanceRecord {
  readonly id: string
  readonly provenanceKey: string
  readonly noteId: string
  readonly cardIds: readonly string[]
  readonly deckId: string
  readonly docId: string
  readonly title: string
  readonly sourcePath: string
  readonly page: number
  readonly anchor: string
  readonly digest: string
  readonly sourceUri: string
  readonly annotationId?: string
  readonly createdAt: number
}

export interface GenerateCardInput {
  readonly selection: PaperSelectionProvenance
  readonly annotationId?: string
  readonly deckId?: string
  readonly deckName?: string
  readonly modelId?: 'basic' | 'basic-reversed' | 'cloze'
  readonly front?: string
  readonly back?: string
  readonly extra?: string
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

export interface UniAnkiDeckSummary extends Deck {
  readonly newCount: number
  readonly learningCount: number
  readonly dueCount: number
  readonly totalCount: number
}

export interface UniAnkiQueueItem {
  readonly card: Card
  readonly note: Note
  readonly deck: Deck
  readonly renderedFront: string
  readonly renderedBack: string
  readonly previews: RatingPreviews
  readonly provenance?: CardProvenanceRecord
}

export interface UniAnkiReviewResult {
  readonly nextCard: Card
  readonly log: ReviewLog
  readonly previews: RatingPreviews
  readonly provenance?: CardProvenanceRecord
}

export interface UniAnkiUndoResult {
  readonly restored: boolean
  readonly card?: Card
  readonly removedLogId?: string
}

export interface UniAnkiStats {
  readonly todayReviewed: number
  readonly totalCards: number
  readonly newCount: number
  readonly learningCount: number
  readonly dueCount: number
  readonly reviewCount: number
  readonly revlogCount: number
}

export interface ResearchWorkspaceSnapshot {
  readonly version: 1
  readonly workspaceId: string
  readonly searchIndex: readonly UniSearchIndexItem[]
  readonly searchEvents: readonly UniSearchAuditEvent[]
  readonly papers: readonly PaperDocument[]
  readonly activePaperId: string | null
  readonly activePage: number
  readonly activeSelection: PaperSelectionProvenance | null
  readonly annotations: readonly PaperAnnotation[]
  readonly decks: readonly Deck[]
  readonly models: readonly NoteType[]
  readonly notes: readonly Note[]
  readonly cards: readonly Card[]
  readonly revlogs: readonly ReviewLog[]
  readonly undoStack: readonly ReviewUndoSnapshot[]
  readonly cardProvenances: readonly CardProvenanceRecord[]
}

export type { Card, Deck, Note, NoteType, RatingPreviews, ReviewLog, ReviewRating, ReviewUndoSnapshot }
