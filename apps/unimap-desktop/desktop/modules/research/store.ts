import type { LiteratureExcerpt } from '@/types'
import {
  BUILTIN_MODELS,
  type Card,
  type Deck,
  type Note,
  type NoteType,
  type ReviewLog,
  type ReviewUndoSnapshot,
} from '../../../../../packages/unicards/dist/src/index.js'
import {
  defaultBrowserStorage,
  sha256Hex,
  type StorageLike,
} from '@/services/workbenchSession'
import type { WorkbenchStorageAdapter } from '../../adapters/types'
import type {
  CardProvenanceRecord,
  PaperAnnotation,
  PaperDocument,
  PaperPage,
  PaperSelectionProvenance,
  ResearchWorkspaceSnapshot,
  UniSearchAuditEvent,
  UniSearchIndexItem,
} from './types'

export const RESEARCH_STORAGE_PREFIX = 'union:workbench:research:v1:'
export const DEFAULT_RESEARCH_DECK_ID = 'deck-research-default'
export const DEFAULT_RESEARCH_DECK_NAME = '文献精读::默认牌组'

export function researchStorageKey(workspaceId: string): string {
  const cleanWs = workspaceId.trim() || 'ws-local-default'
  return `${RESEARCH_STORAGE_PREFIX}${sha256Hex(cleanWs).slice(0, 24)}`
}

export function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial))
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
  }
}

export function adaptWorkbenchStorage(
  adapter: WorkbenchStorageAdapter,
  moduleId = 'union.research',
): StorageLike {
  return {
    getItem(key: string): string | null {
      return adapter.get('research-store', moduleId, key)
    },
    setItem(key: string, value: string): void {
      adapter.set('research-store', moduleId, key, value)
    },
    removeItem(key: string): void {
      adapter.delete('research-store', moduleId, key)
    },
  }
}

export function buildSyntheticPages(docId: string, rawPages: readonly { page: number; text: string }[]): PaperPage[] {
  return rawPages.map(p => ({
    page: p.page,
    text: p.text,
    pageDigest: sha256Hex(JSON.stringify({ docId, page: p.page, text: p.text })),
  }))
}

export function createSyntheticResearchFixtures(nowMs = 1_700_000_000_000): {
  papers: PaperDocument[]
  indexItems: UniSearchIndexItem[]
} {
  const leavesPages = buildSyntheticPages('paper-leaves', [
    {
      page: 3,
      text: '光合作用在叶绿体类囊体膜上进行光反应，将光能转化为 ATP 与 NADPH 中的化学能。',
    },
    {
      page: 8,
      text: '叶绿素主要吸收红光和蓝紫光，对绿光吸收较少并反射绿光，因此叶片通常呈现绿色。',
    },
  ])
  const cellsPages = buildSyntheticPages('paper-cells', [
    {
      page: 2,
      text: '有氧呼吸通过糖酵解、三羧酸循环与氧化磷酸化逐步释放有机物中的化学能。',
    },
    {
      page: 5,
      text: '线粒体内膜上的 ATP 合酶利用跨膜质子梯度驱动 ADP 与磷酸合成 ATP。',
    },
  ])

  const papers: PaperDocument[] = [
    {
      docId: 'paper-leaves',
      title: '光合作用观察手册（合成 PDF）',
      authors: ['合成文献组'],
      year: 2026,
      sourcePath: 'papers/leaves-handbook.pdf',
      status: 'available',
      pages: leavesPages,
      docDigest: sha256Hex(JSON.stringify(leavesPages)),
      tags: ['photosynthesis', 'chlorophyll'],
      createdAt: nowMs,
      updatedAt: nowMs,
    },
    {
      docId: 'paper-cells',
      title: '细胞呼吸实验笔记（合成 PDF）',
      authors: ['合成文献组'],
      year: 2026,
      sourcePath: 'papers/cell-respiration.pdf',
      status: 'available',
      pages: cellsPages,
      docDigest: sha256Hex(JSON.stringify(cellsPages)),
      tags: ['respiration', 'mitochondria'],
      createdAt: nowMs,
      updatedAt: nowMs,
    },
  ]

  const indexItems: UniSearchIndexItem[] = papers.flatMap(paper =>
    paper.pages.map(page => ({
      id: `idx:${paper.docId}:p${page.page}`,
      origin: 'offline-index' as const,
      docId: paper.docId,
      title: paper.title,
      authors: paper.authors,
      page: page.page,
      anchor: `p=${page.page};char=0-${page.text.length}`,
      snippet: page.text,
      sourcePath: paper.sourcePath,
      digest: sha256Hex(
        JSON.stringify({
          docId: paper.docId,
          page: page.page,
          anchor: `p=${page.page};char=0-${page.text.length}`,
          selectedText: page.text,
          pageDigest: page.pageDigest,
        }),
      ),
      tags: paper.tags,
      indexedAt: nowMs,
    })),
  )

  return { papers, indexItems }
}

export function createDefaultDeck(nowMs = Date.now()): Deck {
  return {
    id: DEFAULT_RESEARCH_DECK_ID,
    name: DEFAULT_RESEARCH_DECK_NAME,
    dailyNewLimit: 30,
    dailyReviewLimit: 200,
    desiredRetention: 0.9,
    createdAt: nowMs,
    updatedAt: nowMs,
  }
}

export interface MutableResearchWorkspaceState {
  version: 1
  workspaceId: string
  searchIndex: UniSearchIndexItem[]
  searchEvents: UniSearchAuditEvent[]
  papers: PaperDocument[]
  activePaperId: string | null
  activePage: number
  activeSelection: PaperSelectionProvenance | null
  annotations: PaperAnnotation[]
  decks: Deck[]
  models: NoteType[]
  notes: Note[]
  cards: Card[]
  revlogs: ReviewLog[]
  undoStack: ReviewUndoSnapshot[]
  cardProvenances: CardProvenanceRecord[]
}

export function createEmptyResearchState(
  workspaceId: string,
  options: { seedSynthetic?: boolean; nowMs?: number } = {},
): MutableResearchWorkspaceState {
  const nowMs = options.nowMs ?? Date.now()
  const seeded = options.seedSynthetic ? createSyntheticResearchFixtures(nowMs) : null
  return {
    version: 1,
    workspaceId,
    searchIndex: seeded ? seeded.indexItems : [],
    searchEvents: [],
    papers: seeded ? seeded.papers : [],
    activePaperId: null,
    activePage: 1,
    activeSelection: null,
    annotations: [],
    decks: [createDefaultDeck(nowMs)],
    models: JSON.parse(JSON.stringify(BUILTIN_MODELS)) as NoteType[],
    notes: [],
    cards: [],
    revlogs: [],
    undoStack: [],
    cardProvenances: [],
  }
}

function normalizeLoadedState(
  raw: unknown,
  workspaceId: string,
): MutableResearchWorkspaceState {
  const base = createEmptyResearchState(workspaceId, { seedSynthetic: false })
  if (!raw || typeof raw !== 'object') return base
  const obj = raw as Partial<ResearchWorkspaceSnapshot>
  const models = Array.isArray(obj.models) && obj.models.length > 0
    ? (JSON.parse(JSON.stringify(obj.models)) as NoteType[])
    : base.models
  for (const builtin of BUILTIN_MODELS) {
    if (!models.some(m => m.id === builtin.id)) {
      models.push(JSON.parse(JSON.stringify(builtin)) as NoteType)
    }
  }
  const decks = Array.isArray(obj.decks) && obj.decks.length > 0
    ? (JSON.parse(JSON.stringify(obj.decks)) as Deck[])
    : base.decks

  return {
    version: 1,
    workspaceId,
    searchIndex: Array.isArray(obj.searchIndex) ? [...obj.searchIndex] : [],
    searchEvents: Array.isArray(obj.searchEvents) ? [...obj.searchEvents] : [],
    papers: Array.isArray(obj.papers) ? [...obj.papers] : [],
    activePaperId: typeof obj.activePaperId === 'string' ? obj.activePaperId : null,
    activePage: typeof obj.activePage === 'number' && obj.activePage >= 1 ? obj.activePage : 1,
    activeSelection: obj.activeSelection ?? null,
    annotations: Array.isArray(obj.annotations) ? [...obj.annotations] : [],
    decks,
    models,
    notes: Array.isArray(obj.notes) ? [...obj.notes] : [],
    cards: Array.isArray(obj.cards) ? [...obj.cards] : [],
    revlogs: Array.isArray(obj.revlogs) ? [...obj.revlogs] : [],
    undoStack: Array.isArray(obj.undoStack) ? [...obj.undoStack] : [],
    cardProvenances: Array.isArray(obj.cardProvenances) ? [...obj.cardProvenances] : [],
  }
}

export class ResearchWorkspaceStore {
  private readonly storage: StorageLike | null
  private workspaceId: string
  private state: MutableResearchWorkspaceState
  private readonly listeners = new Set<() => void>()

  constructor(options: {
    workspaceId?: string
    storage?: StorageLike | null
    seedSynthetic?: boolean
    nowMs?: number
  } = {}) {
    this.workspaceId = options.workspaceId?.trim() || 'ws-local-default'
    this.storage = options.storage !== undefined ? options.storage : defaultBrowserStorage()
    this.state = this.loadState(this.workspaceId, {
      seedSynthetic: options.seedSynthetic ?? false,
      nowMs: options.nowMs,
    })
  }

  private loadState(
    workspaceId: string,
    options: { seedSynthetic: boolean; nowMs?: number },
  ): MutableResearchWorkspaceState {
    if (this.storage) {
      try {
        const raw = this.storage.getItem(researchStorageKey(workspaceId))
        if (raw) {
          return normalizeLoadedState(JSON.parse(raw), workspaceId)
        }
      } catch {
        // Recover with clean state if persisted payload is corrupt
      }
    }
    const created = createEmptyResearchState(workspaceId, options)
    this.persistState(created)
    return created
  }

  private persistState(target: MutableResearchWorkspaceState = this.state): void {
    if (this.storage) {
      try {
        this.storage.setItem(researchStorageKey(target.workspaceId), JSON.stringify({
          ...target,
          papers: target.papers.filter(p => !p.docId.startsWith('excerpt:')),
          searchIndex: target.searchIndex.filter(i => !i.docId.startsWith('excerpt:')),
        }))
      } catch {
        // Ignore storage quota errors in restricted environments
      }
    }
  }

  // Derive the index from the currently loaded native collection. Keep only
  // references in the research store so deleting an excerpt removes its text.
  public indexLocalExcerpts(excerpts: readonly LiteratureExcerpt[]): void {
    const state = this.state
    state.papers = state.papers.filter(p => !p.docId.startsWith('excerpt:'))
    state.searchIndex = state.searchIndex.filter(i => !i.docId.startsWith('excerpt:'))
    for (const excerpt of excerpts) {
      const docId = 'excerpt:' + excerpt.id
      const sourcePath = `excerpts/${encodeURIComponent(excerpt.id)}.txt`
      const pages = buildSyntheticPages(docId, [{ page: 1, text: excerpt.text }])
      const authors = excerpt.source.author ? [excerpt.source.author] : []
      const title = excerpt.name || excerpt.source.title
      const tags = excerpt.tags ?? []
      state.papers.push({
        docId, title, authors, sourcePath, status: 'available', pages, docDigest: sha256Hex(JSON.stringify(pages)),
        tags, createdAt: excerpt.createdAt, updatedAt: excerpt.updatedAt,
      })
      state.searchIndex.push({
        id: 'idx:' + docId, docId, title, authors, sourcePath, origin: 'offline-index', tags, page: 1,
        anchor: `p=1;char=0-${excerpt.text.length}`, snippet: excerpt.text, digest: pages[0].pageDigest,
        indexedAt: excerpt.updatedAt,
      })
    }
    const selected = state.activeSelection
    if (selected?.docId.startsWith('excerpt:') && !state.papers.some(p =>
      p.docId === selected.docId && p.pages[0]?.pageDigest === selected.pageDigest)) state.activeSelection = null
    this.emitChange()
  }

  public getWorkspaceId(): string {
    return this.workspaceId
  }

  public switchWorkspace(
    nextWorkspaceId: string,
    options: { seedSynthetic?: boolean; nowMs?: number } = {},
  ): void {
    const clean = nextWorkspaceId.trim() || 'ws-local-default'
    if (clean === this.workspaceId) return
    this.persistState()
    this.workspaceId = clean
    this.state = this.loadState(clean, {
      seedSynthetic: options.seedSynthetic ?? false,
      nowMs: options.nowMs,
    })
    this.emitChange()
  }

  public read(): MutableResearchWorkspaceState {
    return this.state
  }

  public commit(): void {
    this.persistState()
    this.emitChange()
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emitChange(): void {
    for (const fn of this.listeners) {
      try {
        fn()
      } catch {
        // isolate listener error
      }
    }
  }

  public snapshot(): ResearchWorkspaceSnapshot {
    return JSON.parse(JSON.stringify(this.state)) as ResearchWorkspaceSnapshot
  }
}
