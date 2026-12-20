/**
 * UniEngine - Cards Sub-Engine（Unicards 间隔重复记忆卡存储）
 *
 * 严格遵循 DESCRIPTION.md 副作用边界（零裸 node:fs 导入）：
 * - 持久化唯一真相源：DB Kernel（SQLite 表 cards_decks / cards_models / cards_notes / cards_cards / cards_revlog / cards_undo）；
 * - 所有变更操作经 `db.transaction(...)` 原子提交；
 * - 首次加载自动经 Vault Kernel 无损迁移旧版 `.unimap/cards/{decks,models,notes,cards,undo}.json` 与 `revlog.jsonl`；
 * - Pointer Kernel 对齐：
 *   - Deck → `kind = 'card.deck'`，别名 `unicard://deck/<deckId>`
 *   - Note → `kind = 'card.note'`，别名 `unicard://note/<noteId>`，经 `compose` 归属 Deck
 *   - 若 Note 带有可解析的 `sourcePointer`，自动建立 `DERIVED_FROM` 跨模态血缘边。
 *
 * 调度内核来自 @uni/unicards（FSRS-5 + Cloze/模板渲染 + Anki 检索 DSL）。
 */
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  BUILTIN_MODELS,
  Card,
  CardState,
  CardTemplate,
  Deck,
  Lecture,
  Note,
  NoteType,
  RatingPreviews,
  ReviewLog,
  ReviewRating,
  ReviewUndoSnapshot,
  createCard,
  createDemoData,
  dateToInt,
  expandCardOrds,
  getBuiltinModel,
  makeQueryContext,
  matchesQuery,
  msToDateStr,
  parseQuery,
  previewRatings,
  renderCard,
  renderCardSide,
  scheduleCard,
  startOfDayMs,
  DAY_MS,
} from '@uni/unicards';
import {
  CONTAINS_REL,
  createEngineKernels,
  toVaultUri,
  type EngineKernels,
  type PointerNode,
} from '../kernels/index.js';
import {
  CARD_LECTURE_KIND,
  CARDS_LECTURES_BOOTSTRAPPED_META_KEY,
  LECTURES_SCHEMA_STATEMENTS,
  LectureStoreHelper,
  cardLectureAlias,
  mergeNoteLectureTags,
  type DeleteLectureResult,
  type LectureNotesMutationResult,
  type SetNoteLecturesResult,
  type UpsertLectureInput,
} from './lectures.js';

import {
  AnkiNativeStore,
  resolveAnkiPythonPath,
  type AnkiNativeStoreOptions,
  type CardsBackendInfo,
  type ExportApkgResult,
  type ImportApkgResult,
  type OptimizeFsrsResult,
} from './ankiBridge.js';

export const UNDO_STACK_LIMIT = 50;
export const REVLOG_LIMIT = 10_000;

export const CARD_DECK_KIND = 'card.deck';
export const CARD_NOTE_KIND = 'card.note';
export const CARD_DERIVED_FROM_REL = 'DERIVED_FROM';
export const CARDS_MIGRATED_META_KEY = 'cards.migrated_from_legacy_json';

export function cardDeckAlias(deckId: string): string {
  return `unicard://deck/${deckId}`;
}

export function cardNoteAlias(noteId: string): string {
  return `unicard://note/${noteId}`;
}

export interface UniCardsStoreOptions {
  /** 共享的 EngineKernels（Gateway 模式下直接传入 gateway.services.kernels） */
  kernels?: EngineKernels;
}

export interface DeckSummary extends Deck {
  newCount: number;
  learningCount: number;
  dueCount: number;
  totalCount: number;
}

export interface LectureSummary extends Lecture {
  newCount: number;
  learningCount: number;
  dueCount: number;
  totalCount: number;
  noteCount: number;
}

export interface UpsertModelInput {
  id?: string;
  name: string;
  type?: 'standard' | 'cloze';
  fields: string[];
  templates: CardTemplate[];
  css?: string;
}

export interface CardRow {
  card: Card;
  note: Note;
  deckName: string;
  lectureIds: string[];
  lectureNames: string[];
  frontPreview: string;
  backPreview: string;
}

export interface QueueItem {
  card: Card;
  note: Note;
  deck: Deck;
  lectureIds: string[];
  lectureNames: string[];
  renderedFront: string;
  renderedBack: string;
  previews: RatingPreviews;
}

export interface UpsertNoteInput {
  id?: string;
  modelId: string;
  deckId?: string;
  lectureIds?: string[];
  fields: Record<string, string>;
  tags?: string[];
  sourcePointer?: string;
}

export interface AnswerResult {
  card: Card;
  log: ReviewLog;
  deck: DeckSummary;
  next: QueueItem | null;
}

export interface UndoResult {
  restored: boolean;
  card?: Card;
  removedLogId?: string;
}

export interface SetCardStateInput {
  cardIds: string[];
  suspended?: boolean;
  buried?: boolean;
  flag?: number;
  deckId?: string;
}

export interface CardsStats {
  todayReviewed: number;
  /** 近 N 天保留率（rating>1 占比） */
  retention: number;
  breakdown: {
    new: number;
    learning: number;
    review: number;
    suspended: number;
    buried: number;
    total: number;
  };
  heatmap: Array<{ date: string; count: number }>;
}

export interface SeedDemoResult {
  seeded: boolean;
  addedDecks: number;
  addedNotes: number;
  addedCards: number;
}

// ---------- 内部小工具 ----------

class CardsStoreError extends Error {
  public readonly kind: 'not-found' | 'invalid';
  constructor(kind: 'not-found' | 'invalid', message: string) {
    super(message);
    this.name = 'CardsStoreError';
    this.kind = kind;
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function intToFlag(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 7 ? n : -1;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function cardStateToInt(state: CardState): number {
  switch (state) {
    case 'new':
      return 0;
    case 'learning':
      return 1;
    case 'review':
      return 2;
    case 'relearning':
      return 3;
    default:
      return 0;
  }
}

function buildNoteLabel(note: Note): string {
  for (const val of Object.values(note.fields)) {
    const compact = String(val ?? '').replace(/\s+/g, ' ').trim();
    if (compact) {
      return compact.length > 72 ? `${compact.slice(0, 72)}...` : compact;
    }
  }
  return `Note ${note.id}`;
}

const CARDS_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS cards_decks (
    id TEXT PRIMARY KEY,
    json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS cards_models (
    id TEXT PRIMARY KEY,
    json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS cards_notes (
    id TEXT PRIMARY KEY,
    deck_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    source_pointer TEXT,
    json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS cards_cards (
    id TEXT PRIMARY KEY,
    note_id TEXT NOT NULL,
    deck_id TEXT NOT NULL,
    state INTEGER NOT NULL,
    due INTEGER NOT NULL,
    json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS cards_revlog (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    reviewed_at INTEGER NOT NULL,
    json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS cards_undo (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_cards_notes_deck ON cards_notes(deck_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cards_cards_note ON cards_cards(note_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cards_cards_deck_due ON cards_cards(deck_id, state, due)`,
  `CREATE INDEX IF NOT EXISTS idx_cards_revlog_card ON cards_revlog(card_id, reviewed_at)`,
  `CREATE INDEX IF NOT EXISTS idx_cards_revlog_time ON cards_revlog(reviewed_at)`,
];

// ---------- UniCardsStore ----------

export class UniCardsStore {
  private readonly rootAbs: string;
  private readonly dir: string;
  private readonly kernels: EngineKernels;
  private readonly lectureHelper: LectureStoreHelper;
  private readonly ownsKernels: boolean;
  private disposed = false;

  private loaded = false;
  private loading: Promise<void> | null = null;

  private decks: Deck[] = [];
  private models: NoteType[] = [];
  private notes: Note[] = [];
  private cards: Card[] = [];
  private revlog: ReviewLog[] = [];
  private undoStack: ReviewUndoSnapshot[] = [];

  /** 串行写队列：所有落盘操作按序执行（并发安全） */
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(rootAbs: string, options: UniCardsStoreOptions = {}) {
    this.rootAbs = path.resolve(rootAbs);
    this.dir = path.join(this.rootAbs, '.unimap', 'cards');
    if (options.kernels) {
      this.kernels = options.kernels;
      this.ownsKernels = false;
    } else {
      this.kernels = createEngineKernels({
        dbPath: path.join(this.rootAbs, '.unimap', 'kernels.db'),
        vaultRoot: this.rootAbs,
      });
      this.ownsKernels = true;
    }
    this.lectureHelper = new LectureStoreHelper(this.kernels);
    this.ensureSchema();
  }

  /** 旧版数据目录绝对路径（兼容诊断用） */
  public get dataDir(): string {
    return this.dir;
  }

  /** DB Kernel SQLite 路径（诊断用） */
  public get dbPath(): string {
    return this.kernels.db.dbPath;
  }

  /** 释放自有 Kernel 句柄（Gateway 共享模式下不关闭公共 db） */
  public dispose(): void | Promise<void> {
    if (this.ownsKernels && !this.disposed) {
      this.disposed = true;
      this.kernels.dispose();
    }
  }

  // ---------- Schema、旧数据无损迁移与 DB 装载 ----------

  private ensureSchema(): void {
    if (this.kernels.db.isClosed()) return;
    for (const sql of CARDS_SCHEMA_STATEMENTS) {
      this.kernels.db.sqlExec(sql);
    }
    for (const sql of LECTURES_SCHEMA_STATEMENTS) {
      this.kernels.db.sqlExec(sql);
    }
  }

  private ensureLecturesBootstrapped(forceIfEmpty = false): void {
    if (this.kernels.db.isClosed()) return;
    if (!forceIfEmpty && this.lectureHelper.isBootstrapped()) return;

    const counts = this.lectureHelper.tableCounts();
    if (counts.lectures > 0 || counts.links > 0) {
      this.lectureHelper.markBootstrapped({
        bootstrappedAt: Date.now(),
        alreadyPopulated: true,
      });
      return;
    }

    this.kernels.db.transaction(() => {
      const notesByDeck = new Map<string, Note[]>();
      for (const note of this.notes) {
        let list = notesByDeck.get(note.deckId);
        if (!list) {
          list = [];
          notesByDeck.set(note.deckId, list);
        }
        list.push(note);
      }

      const deckIdsKnown = new Set(this.decks.map((d) => d.id));
      let projectedLectures = 0;
      let linkedNotes = 0;
      const now = Date.now();

      for (const deck of this.decks) {
        const deckNotes = notesByDeck.get(deck.id) ?? [];
        const isDefaultDeck =
          deck.id === 'default' || deck.id === '1' || deck.name.toLowerCase() === 'default';
        if (isDefaultDeck && deckNotes.length === 0) {
          continue;
        }
        const { lecture } = this.lectureHelper.upsertLectureDb({
          name: deck.name,
          dailyNewLimit: deck.dailyNewLimit,
          dailyReviewLimit: deck.dailyReviewLimit,
          desiredRetention: deck.desiredRetention,
        });
        projectedLectures += 1;
        for (const note of deckNotes) {
          this.kernels.db.sqlExec(
            'INSERT OR IGNORE INTO cards_lecture_notes (lecture_id, note_id, added_at) VALUES (?, ?, ?)',
            [lecture.id, note.id, now]
          );
          note.tags = mergeNoteLectureTags(note.tags, [lecture]);
          note.updatedAt = now;
          this.upsertNoteDb(note, deck);
          const noteNode = this.kernels.pointer.resolve(cardNoteAlias(note.id));
          this.lectureHelper.syncNoteContainsEdges(note.id, noteNode, [lecture]);
          linkedNotes += 1;
        }
      }

      // Defensive fallback: notes whose deckId is missing from decks
      const orphanNotes = this.notes.filter((n) => !deckIdsKnown.has(n.deckId));
      if (orphanNotes.length > 0) {
        const { lecture } = this.lectureHelper.upsertLectureDb({ name: 'Default' });
        projectedLectures += 1;
        for (const note of orphanNotes) {
          this.kernels.db.sqlExec(
            'INSERT OR IGNORE INTO cards_lecture_notes (lecture_id, note_id, added_at) VALUES (?, ?, ?)',
            [lecture.id, note.id, now]
          );
          note.tags = mergeNoteLectureTags(note.tags, [lecture]);
          note.updatedAt = now;
          this.upsertNoteDb(note);
          const noteNode = this.kernels.pointer.resolve(cardNoteAlias(note.id));
          this.lectureHelper.syncNoteContainsEdges(note.id, noteNode, [lecture]);
          linkedNotes += 1;
        }
      }

      this.lectureHelper.markBootstrapped({
        bootstrappedAt: now,
        projectedLectures,
        linkedNotes,
      });
    });
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loading) {
      this.loading = this.load().finally(() => {
        this.loading = null;
      });
    }
    await this.loading;
  }

  private tableCount(table: string): number {
    const rows = this.kernels.db.sqlQuery<{ cnt: number }>(`SELECT COUNT(1) AS cnt FROM ${table}`);
    return Number(rows[0]?.cnt ?? 0);
  }

  private readLegacyJsonArray<T>(relPath: string): { exists: boolean; items: T[] } {
    const raw = this.kernels.vault.readTextIfExists(relPath);
    if (raw === null) return { exists: false, items: [] };
    try {
      const parsed = JSON.parse(raw);
      return { exists: true, items: Array.isArray(parsed) ? (parsed as T[]) : [] };
    } catch {
      return { exists: true, items: [] };
    }
  }

  private readLegacyRevlog(relPath: string): { exists: boolean; items: ReviewLog[] } {
    const raw = this.kernels.vault.readTextIfExists(relPath);
    if (raw === null) return { exists: false, items: [] };
    const items: ReviewLog[] = [];
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      try {
        items.push(JSON.parse(t) as ReviewLog);
      } catch {
        // 跳过坏行
      }
    }
    return { exists: true, items };
  }

  /** 首次加载时若未迁移且表为空，经 VaultKernel 无损导入旧版 .unimap/cards/* */
  private migrateLegacyJsonIfNeeded(): void {
    const db = this.kernels.db;
    if (db.getMeta(CARDS_MIGRATED_META_KEY)) return;

    const existingTotal =
      this.tableCount('cards_decks') +
      this.tableCount('cards_notes') +
      this.tableCount('cards_cards') +
      this.tableCount('cards_revlog') +
      this.tableCount('cards_undo');

    if (existingTotal > 0) {
      db.setMeta(CARDS_MIGRATED_META_KEY, {
        migratedAt: Date.now(),
        skippedNonEmpty: true,
      });
      return;
    }

    const legacyDecks = this.readLegacyJsonArray<Deck>('.unimap/cards/decks.json');
    const legacyModels = this.readLegacyJsonArray<NoteType>('.unimap/cards/models.json');
    const legacyNotes = this.readLegacyJsonArray<Note>('.unimap/cards/notes.json');
    const legacyCards = this.readLegacyJsonArray<Card>('.unimap/cards/cards.json');
    const legacyUndo = this.readLegacyJsonArray<ReviewUndoSnapshot>('.unimap/cards/undo.json');
    const legacyRevlog = this.readLegacyRevlog('.unimap/cards/revlog.jsonl');

    const hadLegacyFiles =
      legacyDecks.exists ||
      legacyModels.exists ||
      legacyNotes.exists ||
      legacyCards.exists ||
      legacyUndo.exists ||
      legacyRevlog.exists;

    const mergedModels: NoteType[] = [...legacyModels.items];
    for (const builtin of BUILTIN_MODELS) {
      if (!mergedModels.some((m) => m.id === builtin.id)) {
        mergedModels.push(clone(builtin));
      }
    }

    const deckById = new Map<string, Deck>();
    for (const deck of legacyDecks.items) {
      if (deck && typeof deck.id === 'string' && deck.id) {
        deckById.set(deck.id, deck);
      }
    }

    const trimmedRevlog =
      legacyRevlog.items.length > REVLOG_LIMIT
        ? legacyRevlog.items.slice(-REVLOG_LIMIT)
        : legacyRevlog.items;
    const trimmedUndo =
      legacyUndo.items.length > UNDO_STACK_LIMIT
        ? legacyUndo.items.slice(-UNDO_STACK_LIMIT)
        : legacyUndo.items;

    const now = Date.now();
    db.transaction(() => {
      for (const deck of deckById.values()) {
        this.upsertDeckDb(deck);
      }
      for (const model of mergedModels) {
        if (model && typeof model.id === 'string' && model.id) {
          this.upsertModelDb(model, now);
        }
      }
      for (const note of legacyNotes.items) {
        if (note && typeof note.id === 'string' && note.id) {
          this.upsertNoteDb(note, deckById.get(note.deckId));
        }
      }
      for (const card of legacyCards.items) {
        if (card && typeof card.id === 'string' && card.id) {
          this.upsertCardDb(card);
        }
      }
      for (const entry of trimmedRevlog) {
        if (entry && typeof entry.id === 'string' && entry.id) {
          this.insertRevlogDb(entry);
        }
      }
      for (const snap of trimmedUndo) {
        if (snap && snap.card && typeof snap.logId === 'string') {
          this.pushUndoDb(snap);
        }
      }
      db.setMeta(CARDS_MIGRATED_META_KEY, {
        migratedAt: now,
        hadLegacyFiles,
        decks: deckById.size,
        models: mergedModels.length,
        notes: legacyNotes.items.length,
        cards: legacyCards.items.length,
        revlog: trimmedRevlog.length,
        undo: trimmedUndo.length,
      });
    });
  }

  private async load(): Promise<void> {
    this.ensureSchema();
    this.migrateLegacyJsonIfNeeded();

    const db = this.kernels.db;
    const parseRows = <T>(sql: string): T[] => {
      const rows = db.sqlQuery<{ json: string }>(sql);
      const out: T[] = [];
      for (const row of rows) {
        try {
          out.push(JSON.parse(row.json) as T);
        } catch {
          // 跳过损坏行
        }
      }
      return out;
    };

    this.decks = parseRows<Deck>('SELECT json FROM cards_decks ORDER BY rowid ASC');
    this.models = parseRows<NoteType>('SELECT json FROM cards_models ORDER BY rowid ASC');
    this.notes = parseRows<Note>('SELECT json FROM cards_notes ORDER BY rowid ASC');
    this.cards = parseRows<Card>('SELECT json FROM cards_cards ORDER BY rowid ASC');
    this.revlog = parseRows<ReviewLog>(
      'SELECT json FROM cards_revlog ORDER BY reviewed_at ASC, rowid ASC'
    );
    this.undoStack = parseRows<ReviewUndoSnapshot>(
      'SELECT json FROM cards_undo ORDER BY seq ASC'
    );

    // 内置模型兜底补齐
    const missingModels = BUILTIN_MODELS.filter(
      (builtin) => !this.models.some((m) => m.id === builtin.id)
    );
    if (missingModels.length > 0) {
      const now = Date.now();
      db.transaction(() => {
        for (const model of missingModels) {
          const copy = clone(model);
          this.upsertModelDb(copy, now);
          this.models.push(copy);
        }
      });
    }
    this.loaded = true;
  }

  /** 串行执行读改写事务：装载 → 单 SQLite 事务提交（失败自动重置内存缓存保持强一致） */
  private async transact<T>(job: () => T): Promise<T> {
    const run = async (): Promise<T> => {
      await this.ensureLoaded();
      try {
        return this.kernels.db.transaction(() => job());
      } catch (err) {
        this.loaded = false;
        throw err;
      }
    };
    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.catch(() => undefined);
    return next;
  }

  /** 只读快照执行（需完成装载） */
  private async snapshot<T>(job: () => T): Promise<T> {
    await this.ensureLoaded();
    return job();
  }

  // ---------- DB Kernel + Pointer Kernel 底层写入原语（须位于事务内） ----------

  private resolveSourcePointer(raw?: string): PointerNode | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const direct = this.kernels.pointer.resolve(trimmed);
    if (direct) return direct;
    if (!trimmed.startsWith('ptr:') && !trimmed.includes('://')) {
      try {
        return this.kernels.pointer.resolve(toVaultUri(trimmed));
      } catch {
        return null;
      }
    }
    return null;
  }

  private syncDeckPointer(deck: Deck): PointerNode {
    const alias = cardDeckAlias(deck.id);
    const props: Record<string, unknown> = {
      deckId: deck.id,
      name: deck.name,
      dailyNewLimit: deck.dailyNewLimit,
      dailyReviewLimit: deck.dailyReviewLimit,
      desiredRetention: deck.desiredRetention,
      createdAt: deck.createdAt,
      updatedAt: deck.updatedAt,
    };
    const existing = this.kernels.pointer.resolve(alias);
    if (existing) {
      const updated = this.kernels.pointer.updateNode(existing.id, {
        kind: CARD_DECK_KIND,
        label: deck.name,
        props,
        replaceProps: true,
      });
      this.kernels.pointer.bindAlias(updated.id, alias);
      return updated;
    }
    return this.kernels.pointer.createAtom({
      kind: CARD_DECK_KIND,
      label: deck.name,
      props,
      alias,
    });
  }

  private syncNotePointer(note: Note, deck?: Deck, previousDeckId?: string): PointerNode {
    const alias = cardNoteAlias(note.id);
    const label = buildNoteLabel(note);
    const contentHash = sha256(
      JSON.stringify({
        id: note.id,
        modelId: note.modelId,
        deckId: note.deckId,
        fields: note.fields,
        tags: note.tags,
        sourcePointer: note.sourcePointer ?? null,
      })
    );
    const props: Record<string, unknown> = {
      noteId: note.id,
      deckId: note.deckId,
      modelId: note.modelId,
      fields: note.fields,
      tags: note.tags,
      sourcePointer: note.sourcePointer ?? null,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
    };

    const existing = this.kernels.pointer.resolve(alias);
    const noteNode = existing
      ? (() => {
          const updated = this.kernels.pointer.updateNode(existing.id, {
            kind: CARD_NOTE_KIND,
            label,
            props,
            replaceProps: true,
            contentHash,
          });
          this.kernels.pointer.bindAlias(updated.id, alias);
          return updated;
        })()
      : this.kernels.pointer.createAtom({
          kind: CARD_NOTE_KIND,
          label,
          props,
          contentHash,
          alias,
        });

    // 若 Note 更换了归属牌组，移除旧牌组的 CONTAINS 边
    if (previousDeckId && previousDeckId !== note.deckId) {
      const oldDeckNode = this.kernels.pointer.resolve(cardDeckAlias(previousDeckId));
      if (oldDeckNode) {
        this.kernels.db.sqlExec(
          'DELETE FROM edges WHERE src_id = ? AND dst_id = ? AND rel_type = ?',
          [oldDeckNode.id, noteNode.id, CONTAINS_REL]
        );
      }
    }

    // 经 compose 归属到当前 Deck 节点下
    const targetDeck = deck ?? this.findDeck(note.deckId);
    const deckNode = targetDeck
      ? this.syncDeckPointer(targetDeck)
      : this.kernels.pointer.resolve(cardDeckAlias(note.deckId));
    if (deckNode) {
      this.kernels.pointer.compose({
        existingId: deckNode.id,
        kind: CARD_DECK_KIND,
        label: deckNode.label,
        members: [{ id: noteNode.id, props: { role: 'note', noteId: note.id } }],
        replaceMembers: false,
      });
    }

    // 维护 sourcePointer -> DERIVED_FROM 跨模态血缘边
    const targetSource = this.resolveSourcePointer(note.sourcePointer);
    const existingDerived = this.kernels.db.sqlQuery<{ id: string; dst_id: string }>(
      'SELECT id, dst_id FROM edges WHERE src_id = ? AND rel_type = ?',
      [noteNode.id, CARD_DERIVED_FROM_REL]
    );
    let alreadyLinked = false;
    for (const edge of existingDerived) {
      if (targetSource && edge.dst_id === targetSource.id) {
        alreadyLinked = true;
      } else {
        this.kernels.db.sqlExec('DELETE FROM edges WHERE id = ?', [edge.id]);
      }
    }
    if (targetSource && targetSource.id !== noteNode.id && !alreadyLinked) {
      this.kernels.pointer.link(noteNode.id, targetSource.id, CARD_DERIVED_FROM_REL, {
        sourcePointer: note.sourcePointer,
        noteId: note.id,
      });
    }

    return noteNode;
  }

  private deleteNotePointer(noteId: string): void {
    const node = this.kernels.pointer.resolve(cardNoteAlias(noteId));
    if (node) {
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [node.id]);
    }
  }

  private deleteDeckPointer(deckId: string): void {
    const node = this.kernels.pointer.resolve(cardDeckAlias(deckId));
    if (node) {
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [node.id]);
    }
  }

  private upsertDeckDb(deck: Deck): void {
    const updatedAt = typeof deck.updatedAt === 'number' ? deck.updatedAt : Date.now();
    this.kernels.db.sqlExec(
      `INSERT INTO cards_decks (id, json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
      [deck.id, JSON.stringify(deck), updatedAt]
    );
    this.syncDeckPointer(deck);
  }

  private upsertModelDb(model: NoteType, updatedAt: number): void {
    this.kernels.db.sqlExec(
      `INSERT INTO cards_models (id, json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
      [model.id, JSON.stringify(model), updatedAt]
    );
  }

  private upsertNoteDb(note: Note, deck?: Deck, previousDeckId?: string): void {
    const updatedAt = typeof note.updatedAt === 'number' ? note.updatedAt : Date.now();
    this.kernels.db.sqlExec(
      `INSERT INTO cards_notes (id, deck_id, model_id, source_pointer, json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         deck_id = excluded.deck_id,
         model_id = excluded.model_id,
         source_pointer = excluded.source_pointer,
         json = excluded.json,
         updated_at = excluded.updated_at`,
      [
        note.id,
        note.deckId,
        note.modelId,
        note.sourcePointer ?? null,
        JSON.stringify(note),
        updatedAt,
      ]
    );
    this.syncNotePointer(note, deck, previousDeckId);
  }

  private upsertCardDb(card: Card): void {
    const updatedAt = typeof card.updatedAt === 'number' ? card.updatedAt : Date.now();
    this.kernels.db.sqlExec(
      `INSERT INTO cards_cards (id, note_id, deck_id, state, due, json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         note_id = excluded.note_id,
         deck_id = excluded.deck_id,
         state = excluded.state,
         due = excluded.due,
         json = excluded.json,
         updated_at = excluded.updated_at`,
      [
        card.id,
        card.noteId,
        card.deckId,
        cardStateToInt(card.state),
        Math.floor(card.due),
        JSON.stringify(card),
        updatedAt,
      ]
    );
  }

  private insertRevlogDb(entry: ReviewLog): void {
    this.kernels.db.sqlExec(
      `INSERT INTO cards_revlog (id, card_id, reviewed_at, json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         card_id = excluded.card_id,
         reviewed_at = excluded.reviewed_at,
         json = excluded.json`,
      [entry.id, entry.cardId, Math.floor(entry.ts), JSON.stringify(entry)]
    );
    if (this.revlog.length > REVLOG_LIMIT) {
      const removed = this.revlog.splice(0, this.revlog.length - REVLOG_LIMIT);
      for (const old of removed) {
        this.kernels.db.sqlExec('DELETE FROM cards_revlog WHERE id = ?', [old.id]);
      }
    }
  }

  private pushUndoDb(snapshot: ReviewUndoSnapshot): void {
    this.kernels.db.sqlExec('INSERT INTO cards_undo (json) VALUES (?)', [JSON.stringify(snapshot)]);
    this.kernels.db.sqlExec(
      `DELETE FROM cards_undo
       WHERE seq NOT IN (
         SELECT seq FROM cards_undo ORDER BY seq DESC LIMIT ?
       )`,
      [UNDO_STACK_LIMIT]
    );
  }

  private replaceUndoDb(stack: ReviewUndoSnapshot[]): void {
    this.kernels.db.sqlExec('DELETE FROM cards_undo');
    const trimmed = stack.slice(-UNDO_STACK_LIMIT);
    for (const snap of trimmed) {
      this.kernels.db.sqlExec('INSERT INTO cards_undo (json) VALUES (?)', [JSON.stringify(snap)]);
    }
  }

  // ---------- 内部查找 ----------

  private findDeck(id: string): Deck | undefined {
    return this.decks.find((d) => d.id === id);
  }

  private deckNameOf(deckId: string): string {
    return this.findDeck(deckId)?.name ?? '';
  }

  private modelOf(note: Note): NoteType {
    return this.models.find((m) => m.id === note.modelId) ?? getBuiltinModel(note.modelId) ?? BUILTIN_MODELS[0];
  }

  private subtreeDeckIds(deckName: string): Set<string> {
    const prefix = `${deckName}::`;
    const ids = new Set<string>();
    for (const d of this.decks) {
      if (d.name === deckName || d.name.startsWith(prefix)) ids.add(d.id);
    }
    return ids;
  }

  private cardsOfDeck(deckId?: string): Card[] {
    if (!deckId) return this.cards;
    const deck = this.findDeck(deckId);
    if (!deck) return [];
    const ids = this.subtreeDeckIds(deck.name);
    return this.cards.filter((c) => ids.has(c.deckId));
  }

  private isBlockedToday(card: Card, todayInt: number): boolean {
    if (card.suspended) return true;
    if (card.buriedUntil !== undefined && card.buriedUntil >= todayInt) return true;
    return false;
  }

  private summarize(deck: Deck, nowMs: number): DeckSummary {
    const todayInt = dateToInt(nowMs);
    const cards = this.cardsOfDeck(deck.id);
    let newCount = 0;
    let learningCount = 0;
    let dueCount = 0;
    for (const card of cards) {
      if (card.suspended) continue;
      if (card.buriedUntil !== undefined && card.buriedUntil >= todayInt) continue;
      if (card.state === 'new') newCount += 1;
      else if (card.state === 'learning' || card.state === 'relearning') learningCount += 1;
      else if (card.due <= nowMs) dueCount += 1;
    }
    return { ...clone(deck), newCount, learningCount, dueCount, totalCount: cards.length };
  }

  private renderQueueItem(
    card: Card,
    nowMs: number,
    noteLecturesMap?: Map<string, Lecture[]>
  ): QueueItem {
    const note = this.notes.find((n) => n.id === card.noteId)!;
    const deck = this.findDeck(card.deckId)!;
    const model = this.modelOf(note);
    const lectures =
      noteLecturesMap?.get(note.id) ?? this.lectureHelper.getLecturesForNote(note.id);
    return {
      card: clone(card),
      note: clone(note),
      deck: clone(deck),
      lectureIds: lectures.map((l) => l.id),
      lectureNames: lectures.map((l) => l.name),
      renderedFront: renderCardSide(note, model, card.ord, 'front'),
      renderedBack: renderCardSide(note, model, card.ord, 'back'),
      previews: previewRatings(card, nowMs, deck.desiredRetention ?? 0.9),
    };
  }

  /** 今日（本地时区）各牌组已答新卡/复习数（限流用） */
  private todayDeckStats(nowMs: number): Map<string, { new: number; reviews: number }> {
    const start = startOfDayMs(nowMs);
    const stats = new Map<string, { new: number; reviews: number }>();
    for (const entry of this.revlog) {
      if (entry.ts < start) continue;
      const item = stats.get(entry.deckId) ?? { new: 0, reviews: 0 };
      if (entry.stateBefore === 'new') item.new += 1;
      item.reviews += 1;
      stats.set(entry.deckId, item);
    }
    return stats;
  }

  // ---------- 公开 API ----------

  /** 牌组清单（含层级 rollup 计数） */
  public async listDecks(nowMs: number = Date.now()): Promise<DeckSummary[]> {
    return this.snapshot(() => this.decks.map((d) => this.summarize(d, nowMs)));
  }

  public async upsertDeck(input: {
    id?: string;
    name: string;
    dailyNewLimit?: number;
    dailyReviewLimit?: number;
    desiredRetention?: number;
  }): Promise<Deck> {
    if (typeof input?.name !== 'string' || !input.name.trim()) {
      throw new CardsStoreError('invalid', '`name` 必须为非空字符串');
    }
    // 层级名清理：反斜杠统一为 ::、逐段 trim、拒绝空段（如 A::::B / ::A / A::）
    const segments = input.name
      .trim()
      .replace(/\\/g, '::')
      .split('::')
      .map((seg) => seg.trim());
    if (segments.some((seg) => !seg)) {
      throw new CardsStoreError('invalid', '牌组名层级段不能为空（应为 A::B 形式，不允许 A::::B / ::A / A::）');
    }
    const name = segments.join('::');
    return this.transact(() => {
      const now = Date.now();
      // 自动补齐缺失祖先：创建 A::B::C 时确保 A、A::B 存在（既有祖先及其限额保持不动）
      for (let i = 1; i < segments.length; i += 1) {
        const ancestorName = segments.slice(0, i).join('::');
        if (!this.decks.some((d) => d.name === ancestorName)) {
          const ancestor: Deck = {
            id: randomUUID(),
            name: ancestorName,
            dailyNewLimit: 20,
            dailyReviewLimit: 200,
            desiredRetention: 0.9,
            createdAt: now,
            updatedAt: now,
          };
          this.decks.push(ancestor);
          this.upsertDeckDb(ancestor);
        }
      }
      const existing =
        (input.id && this.decks.find((d) => d.id === input.id)) ||
        this.decks.find((d) => d.name === name);
      if (existing) {
        if (input.dailyNewLimit !== undefined) existing.dailyNewLimit = Math.max(0, Math.floor(input.dailyNewLimit));
        if (input.dailyReviewLimit !== undefined) existing.dailyReviewLimit = Math.max(0, Math.floor(input.dailyReviewLimit));
        if (input.desiredRetention !== undefined) {
          existing.desiredRetention = Math.min(0.99, Math.max(0.7, input.desiredRetention));
        }
        existing.updatedAt = now;
        this.upsertDeckDb(existing);
        return clone(existing);
      }
      const deck: Deck = {
        id: input.id && !this.decks.some((d) => d.id === input.id) ? input.id : randomUUID(),
        name,
        dailyNewLimit: Math.max(0, Math.floor(input.dailyNewLimit ?? 20)),
        dailyReviewLimit: Math.max(0, Math.floor(input.dailyReviewLimit ?? 200)),
        desiredRetention: Math.min(0.99, Math.max(0.7, input.desiredRetention ?? 0.9)),
        createdAt: now,
        updatedAt: now,
      };
      this.decks.push(deck);
      this.upsertDeckDb(deck);
      return clone(deck);
    });
  }

  /** 删除牌组（连同其笔记与卡片；revlog 历史保留） */
  public async deleteDeck(input: { id: string }): Promise<{ id: string; deleted: boolean; removedNotes: number; removedCards: number }> {
    return this.transact(() => {
      const deck = this.findDeck(input.id);
      if (!deck) return { id: input.id, deleted: false, removedNotes: 0, removedCards: 0 };
      const ids = this.subtreeDeckIds(deck.name);
      ids.add(deck.id);

      const removedCardIds = this.cards.filter((c) => ids.has(c.deckId)).map((c) => c.id);
      const deadNoteIds = new Set(this.cards.filter((c) => ids.has(c.deckId)).map((c) => c.noteId));
      // 同时囊括归属在被删牌组但暂无卡的笔记
      for (const n of this.notes) {
        if (ids.has(n.deckId)) deadNoteIds.add(n.id);
      }

      const remainingCards = this.cards.filter((c) => !ids.has(c.deckId));
      const survivingNoteIds = new Set(remainingCards.map((c) => c.noteId));
      const removedNoteIds = this.notes
        .filter((n) => deadNoteIds.has(n.id) && !survivingNoteIds.has(n.id))
        .map((n) => n.id);
      const removedNoteSet = new Set(removedNoteIds);

      for (const cardId of removedCardIds) {
        this.kernels.db.sqlExec('DELETE FROM cards_cards WHERE id = ?', [cardId]);
      }
      if (removedNoteIds.length > 0) {
        this.lectureHelper.deleteNotesFromLecturesDb(removedNoteIds);
      }
      for (const noteId of removedNoteIds) {
        this.kernels.db.sqlExec('DELETE FROM cards_notes WHERE id = ?', [noteId]);
        this.deleteNotePointer(noteId);
      }
      for (const did of ids) {
        this.kernels.db.sqlExec('DELETE FROM cards_decks WHERE id = ?', [did]);
        this.deleteDeckPointer(did);
      }

      this.cards = remainingCards;
      this.notes = this.notes.filter((n) => !removedNoteSet.has(n.id));
      this.decks = this.decks.filter((d) => !ids.has(d.id));
      this.undoStack = this.undoStack.filter((s) => !ids.has(s.card.deckId));
      this.replaceUndoDb(this.undoStack);

      return {
        id: input.id,
        deleted: true,
        removedNotes: removedNoteIds.length,
        removedCards: removedCardIds.length,
      };
    });
  }

  public async listModels(): Promise<NoteType[]> {
    return this.snapshot(() => clone(this.models));
  }

  public async upsertModel(input: UpsertModelInput): Promise<NoteType> {
    if (!input || typeof input.name !== 'string' || !input.name.trim()) {
      throw new CardsStoreError('invalid', '`name` 必须为非空字符串');
    }
    const name = input.name.trim();
    const reqId = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : undefined;
    if (reqId && BUILTIN_MODELS.some((m) => m.id === reqId)) {
      throw new CardsStoreError('invalid', `不能修改内置笔记类型: ${reqId}`);
    }
    const modelType = input.type ?? 'standard';
    if (modelType !== 'standard' && modelType !== 'cloze') {
      throw new CardsStoreError('invalid', "`type` 必须为 'standard' 或 'cloze'");
    }
    if (!Array.isArray(input.fields) || input.fields.length === 0) {
      throw new CardsStoreError('invalid', '`fields` 必须为非空字符串数组（至少 1 个字段）');
    }
    const fields: string[] = [];
    const seenFields = new Set<string>();
    for (const f of input.fields) {
      if (typeof f !== 'string' || !f.trim()) {
        throw new CardsStoreError('invalid', '`fields` 元素必须为非空字符串');
      }
      const fn = f.trim();
      if (seenFields.has(fn)) {
        throw new CardsStoreError('invalid', `\`fields\` 包含重复字段名: ${fn}`);
      }
      seenFields.add(fn);
      fields.push(fn);
    }
    if (!Array.isArray(input.templates) || input.templates.length === 0) {
      throw new CardsStoreError('invalid', '`templates` 必须为非空数组（至少 1 个模板）');
    }
    const templates: CardTemplate[] = input.templates.map((tpl, idx) => {
      if (!tpl || typeof tpl.front !== 'string' || typeof tpl.back !== 'string') {
        throw new CardsStoreError('invalid', '`templates` 每个元素必须包含字符串 front 和 back');
      }
      return {
        name: typeof tpl.name === 'string' && tpl.name.trim() ? tpl.name.trim() : `Card ${idx + 1}`,
        front: tpl.front,
        back: tpl.back,
      };
    });
    if (input.css !== undefined && typeof input.css !== 'string') {
      throw new CardsStoreError('invalid', '`css` 必须为字符串');
    }

    return this.transact(() => {
      const existing =
        (reqId ? this.models.find((m) => m.id === reqId) : undefined) ??
        this.models.find((m) => m.name === name);
      if (existing && BUILTIN_MODELS.some((b) => b.id === existing.id)) {
        throw new CardsStoreError('invalid', `不能修改内置笔记类型: ${existing.id}`);
      }
      const collision = this.models.find((m) => m.name === name && m.id !== existing?.id);
      if (collision) {
        throw new CardsStoreError('invalid', `笔记类型名称已存在: ${name}`);
      }
      const now = Date.now();
      const model: NoteType = {
        id: existing?.id ?? reqId ?? randomUUID(),
        name,
        type: modelType,
        fields,
        templates,
        ...(input.css !== undefined ? { css: input.css } : existing?.css !== undefined ? { css: existing.css } : {}),
      };
      if (existing) {
        const idx = this.models.findIndex((m) => m.id === existing.id);
        this.models[idx] = model;
      } else {
        this.models.push(model);
      }
      this.upsertModelDb(model, now);
      return clone(model);
    });
  }

  public async deleteModel(input: { id: string }): Promise<{ id: string; deleted: boolean }> {
    const id = typeof input?.id === 'string' ? input.id.trim() : '';
    if (!id) {
      throw new CardsStoreError('invalid', '`id` 必须为非空字符串');
    }
    if (BUILTIN_MODELS.some((m) => m.id === id)) {
      throw new CardsStoreError('invalid', `不能删除内置笔记类型: ${id}`);
    }
    return this.transact(() => {
      const idx = this.models.findIndex((m) => m.id === id);
      if (idx < 0) {
        return { id, deleted: false };
      }
      const refCount = this.notes.filter((n) => n.modelId === id).length;
      if (refCount > 0) {
        throw new CardsStoreError('invalid', `笔记类型正被 ${refCount} 条笔记引用，无法删除`);
      }
      this.models.splice(idx, 1);
      this.kernels.db.sqlExec('DELETE FROM cards_models WHERE id = ?', [id]);
      return { id, deleted: true };
    });
  }

  // ---------- M:N Lectures 管理 ----------

  private summarizeLecture(
    lecture: Lecture,
    allLectures: Lecture[],
    noteLecturesMap: Map<string, Lecture[]>,
    nowMs: number
  ): LectureSummary {
    const prefix = `${lecture.name}::`;
    const subIds = new Set<string>();
    for (const l of allLectures) {
      if (l.id === lecture.id || l.name === lecture.name || l.name.startsWith(prefix)) {
        subIds.add(l.id);
      }
    }
    const matchingNoteIds = new Set<string>();
    for (const [noteId, lecs] of noteLecturesMap.entries()) {
      if (lecs.some((l) => subIds.has(l.id))) {
        matchingNoteIds.add(noteId);
      }
    }
    const todayInt = dateToInt(nowMs);
    let newCount = 0;
    let learningCount = 0;
    let dueCount = 0;
    let totalCount = 0;
    for (const card of this.cards) {
      if (!matchingNoteIds.has(card.noteId)) continue;
      totalCount += 1;
      if (card.suspended) continue;
      if (card.buriedUntil !== undefined && card.buriedUntil >= todayInt) continue;
      if (card.state === 'new') newCount += 1;
      else if (card.state === 'learning' || card.state === 'relearning') learningCount += 1;
      else if (card.due <= nowMs) dueCount += 1;
    }
    return {
      ...clone(lecture),
      newCount,
      learningCount,
      dueCount,
      totalCount,
      noteCount: matchingNoteIds.size,
    };
  }

  public async listLectures(nowMs: number = Date.now()): Promise<LectureSummary[]> {
    return this.snapshot(() => {
      this.ensureLecturesBootstrapped();
      const all = this.lectureHelper.listLecturesRaw();
      const map = this.lectureHelper.getNoteLecturesMap();
      return all.map((lec) => this.summarizeLecture(lec, all, map, nowMs));
    });
  }

  public async upsertLecture(input: UpsertLectureInput): Promise<Lecture> {
    return this.transact(() => {
      const { lecture, renamed, memberNoteIds } = this.lectureHelper.upsertLectureDb(input);
      if (renamed && memberNoteIds.length > 0) {
        const noteLecMap = this.lectureHelper.getNoteLecturesMap();
        const now = Date.now();
        for (const nid of memberNoteIds) {
          const note = this.notes.find((n) => n.id === nid);
          if (!note) continue;
          note.tags = mergeNoteLectureTags(note.tags, noteLecMap.get(nid) ?? []);
          note.updatedAt = now;
          this.upsertNoteDb(note, this.findDeck(note.deckId));
        }
      }
      return clone(lecture);
    });
  }

  public async deleteLecture(input: {
    id: string;
    deleteOrphanNotes?: boolean;
  }): Promise<DeleteLectureResult> {
    const id = typeof input?.id === 'string' ? input.id.trim() : '';
    if (!id) {
      throw new CardsStoreError('invalid', '`id` 必须为非空字符串');
    }
    return this.transact(() => {
      const res = this.lectureHelper.deleteLectureDb(id);
      if (!res.deleted) {
        return { id, deleted: false, removedLinks: 0, removedNotes: 0, removedCards: 0 };
      }

      const now = Date.now();
      const noteLecMap = this.lectureHelper.getNoteLecturesMap();

      // Notes that still belong to another lecture MUST NEVER be deleted; just sync tags.
      for (const nid of res.survivingNoteIds) {
        const note = this.notes.find((n) => n.id === nid);
        if (!note) continue;
        note.tags = mergeNoteLectureTags(note.tags, noteLecMap.get(nid) ?? []);
        note.updatedAt = now;
        this.upsertNoteDb(note, this.findDeck(note.deckId));
      }

      let removedNotes = 0;
      let removedCards = 0;
      if (input.deleteOrphanNotes === true && res.orphanNoteIds.length > 0) {
        const orphanSet = new Set(res.orphanNoteIds);
        const removedCardIds = this.cards
          .filter((c) => orphanSet.has(c.noteId))
          .map((c) => c.id);
        const removedCardSet = new Set(removedCardIds);
        for (const cardId of removedCardIds) {
          this.kernels.db.sqlExec('DELETE FROM cards_cards WHERE id = ?', [cardId]);
        }
        for (const nid of res.orphanNoteIds) {
          this.kernels.db.sqlExec('DELETE FROM cards_notes WHERE id = ?', [nid]);
          this.deleteNotePointer(nid);
        }
        removedNotes = this.notes.filter((n) => orphanSet.has(n.id)).length;
        removedCards = removedCardIds.length;
        this.notes = this.notes.filter((n) => !orphanSet.has(n.id));
        this.cards = this.cards.filter((c) => !orphanSet.has(c.noteId));
        this.undoStack = this.undoStack.filter((s) => !removedCardSet.has(s.card.id));
        this.replaceUndoDb(this.undoStack);
      } else {
        for (const nid of res.orphanNoteIds) {
          const note = this.notes.find((n) => n.id === nid);
          if (!note) continue;
          note.tags = mergeNoteLectureTags(note.tags, []);
          note.updatedAt = now;
          this.upsertNoteDb(note, this.findDeck(note.deckId));
        }
      }

      return {
        id,
        deleted: true,
        removedLinks: res.removedLinks,
        removedNotes,
        removedCards,
      };
    });
  }

  public async setNoteLectures(input: {
    noteId: string;
    lectureIds: string[];
  }): Promise<SetNoteLecturesResult> {
    if (!input || typeof input.noteId !== 'string' || !input.noteId.trim()) {
      throw new CardsStoreError('invalid', '`noteId` 必填');
    }
    if (!Array.isArray(input.lectureIds)) {
      throw new CardsStoreError('invalid', '`lectureIds` 必须为字符串数组');
    }
    return this.transact(() => {
      const note = this.notes.find((n) => n.id === input.noteId);
      if (!note) {
        throw new CardsStoreError('not-found', `笔记不存在: ${input.noteId}`);
      }
      const noteNode = this.kernels.pointer.resolve(cardNoteAlias(note.id));
      const lectures = this.lectureHelper.setNoteLecturesDb(note.id, input.lectureIds, noteNode);
      note.tags = mergeNoteLectureTags(note.tags, lectures);
      note.updatedAt = Date.now();
      this.upsertNoteDb(note, this.findDeck(note.deckId));
      return {
        noteId: note.id,
        lectureIds: lectures.map((l) => l.id),
        lectureNames: lectures.map((l) => l.name),
      };
    });
  }

  public async addNotesToLecture(input: {
    lectureId: string;
    noteIds: string[];
  }): Promise<LectureNotesMutationResult> {
    if (!input || typeof input.lectureId !== 'string' || !input.lectureId.trim()) {
      throw new CardsStoreError('invalid', '`lectureId` 必填');
    }
    if (!Array.isArray(input.noteIds)) {
      throw new CardsStoreError('invalid', '`noteIds` 必须为字符串数组');
    }
    return this.transact(() => {
      const validIds = input.noteIds.filter((nid) => this.notes.some((n) => n.id === nid));
      const { addedNoteIds } = this.lectureHelper.addNotesToLectureDb(
        input.lectureId,
        validIds,
        (nid) => this.kernels.pointer.resolve(cardNoteAlias(nid))
      );
      const noteLecMap = this.lectureHelper.getNoteLecturesMap();
      const now = Date.now();
      for (const nid of addedNoteIds) {
        const note = this.notes.find((n) => n.id === nid);
        if (!note) continue;
        note.tags = mergeNoteLectureTags(note.tags, noteLecMap.get(nid) ?? []);
        note.updatedAt = now;
        this.upsertNoteDb(note, this.findDeck(note.deckId));
      }
      return { lectureId: input.lectureId, count: addedNoteIds.length, noteIds: addedNoteIds };
    });
  }

  public async removeNotesFromLecture(input: {
    lectureId: string;
    noteIds: string[];
  }): Promise<LectureNotesMutationResult> {
    if (!input || typeof input.lectureId !== 'string' || !input.lectureId.trim()) {
      throw new CardsStoreError('invalid', '`lectureId` 必填');
    }
    if (!Array.isArray(input.noteIds)) {
      throw new CardsStoreError('invalid', '`noteIds` 必须为字符串数组');
    }
    return this.transact(() => {
      const { removedNoteIds } = this.lectureHelper.removeNotesFromLectureDb(
        input.lectureId,
        input.noteIds,
        (nid) => this.kernels.pointer.resolve(cardNoteAlias(nid))
      );
      const noteLecMap = this.lectureHelper.getNoteLecturesMap();
      const now = Date.now();
      for (const nid of removedNoteIds) {
        const note = this.notes.find((n) => n.id === nid);
        if (!note) continue;
        note.tags = mergeNoteLectureTags(note.tags, noteLecMap.get(nid) ?? []);
        note.updatedAt = now;
        this.upsertNoteDb(note, this.findDeck(note.deckId));
      }
      return { lectureId: input.lectureId, count: removedNoteIds.length, noteIds: removedNoteIds };
    });
  }

  /** 卡片清单（可按 Anki DSL / 牌组 / 讲义过滤，附渲染预览） */
  public async listCards(params: {
    query?: string;
    deckId?: string;
    lectureId?: string;
    limit?: number;
  } = {}): Promise<CardRow[]> {
    const limit = Math.max(1, Math.min(Math.floor(params.limit ?? 200), 2000));
    return this.snapshot(() => {
      this.ensureLecturesBootstrapped();
      const now = Date.now();
      const scope = params.deckId ? new Set(this.cardsOfDeck(params.deckId).map((c) => c.id)) : null;
      const lectureNoteScope = params.lectureId
        ? this.lectureHelper.getNoteIdsForLectureSubtree(params.lectureId)
        : null;
      if (params.lectureId && lectureNoteScope === null) {
        return [];
      }
      const noteLecMap = this.lectureHelper.getNoteLecturesMap();
      const tokens = params.query ? parseQuery(params.query) : [];
      const rows: CardRow[] = [];
      for (const card of this.cards) {
        if (scope && !scope.has(card.id)) continue;
        if (lectureNoteScope && !lectureNoteScope.has(card.noteId)) continue;
        const note = this.notes.find((n) => n.id === card.noteId);
        if (!note) continue;
        const deckName = this.deckNameOf(card.deckId);
        const lectures = noteLecMap.get(note.id) ?? [];
        const lectureIds = lectures.map((l) => l.id);
        const lectureNames = lectures.map((l) => l.name);
        if (tokens.length > 0) {
          const ctx = makeQueryContext(card, note, deckName, now, lectureNames);
          if (!matchesQuery(ctx, tokens)) continue;
        }
        const model = this.modelOf(note);
        const rendered = renderCard(note, model, card.ord);
        rows.push({
          card: clone(card),
          note: clone(note),
          deckName,
          lectureIds,
          lectureNames,
          frontPreview: rendered.front,
          backPreview: rendered.back,
        });
        if (rows.length >= limit) break;
      }
      return rows;
    });
  }

  private ensureDefaultDeck(): Deck {
    const existing = this.findDeck('default');
    if (existing) return existing;
    const now = Date.now();
    const def: Deck = {
      id: 'default',
      name: 'Default',
      dailyNewLimit: 20,
      dailyReviewLimit: 200,
      desiredRetention: 0.9,
      createdAt: now,
      updatedAt: now,
    };
    this.decks.push(def);
    this.upsertDeckDb(def);
    return def;
  }

  /** 新建/更新笔记并调和其卡片（新增序号补卡、删除序号移卡、幸存卡保留调度） */
  public async upsertNote(input: UpsertNoteInput): Promise<{ note: Note; cards: Card[] }> {
    return this.upsertNoteChecked(input, () => undefined);
  }

  // In-process only. Check the source and record the result under the same
  // write lock as the note, after any wait in the store's asynchronous queue.
  public async upsertNoteChecked(
    input: UpsertNoteInput,
    beforeCommit: (result: { note: Note; cards: Card[] }) => undefined,
  ): Promise<{ note: Note; cards: Card[] }> {
    if (!input || typeof input.modelId !== 'string' || !input.modelId) {
      throw new CardsStoreError('invalid', '`modelId` 必填');
    }
    if (!input.fields || typeof input.fields !== 'object') {
      throw new CardsStoreError('invalid', '`fields` 必须为对象');
    }
    if (input.lectureIds !== undefined && !Array.isArray(input.lectureIds)) {
      throw new CardsStoreError('invalid', '`lectureIds` 必须为字符串数组');
    }
    const finish = (note: Note, cards: Card[]) => {
      const result = { note: clone(note), cards: clone(cards) };
      if (beforeCommit(result) !== undefined) {
        throw new CardsStoreError('invalid', 'beforeCommit must be synchronous and return undefined');
      }
      return result;
    };
    return this.transact(() => {
      const existing = input.id ? this.notes.find((n) => n.id === input.id) : undefined;
      const requestedDeckId =
        typeof input.deckId === 'string' && input.deckId.trim() ? input.deckId.trim() : undefined;
      const targetDeckId = requestedDeckId ?? existing?.deckId ?? 'default';

      const deck =
        targetDeckId === 'default' ? this.ensureDefaultDeck() : this.findDeck(targetDeckId);
      if (!deck) {
        throw new CardsStoreError('invalid', `牌组不存在: ${targetDeckId}`);
      }
      const model = this.models.find((m) => m.id === input.modelId) ?? getBuiltinModel(input.modelId);
      if (!model) {
        throw new CardsStoreError('invalid', `笔记类型不存在: ${input.modelId}`);
      }
      const targetLectures =
        input.lectureIds !== undefined
          ? this.lectureHelper.validateLectureIds(input.lectureIds)
          : existing
            ? this.lectureHelper.getLecturesForNote(existing.id)
            : [];

      const now = Date.now();
      const fields: Record<string, string> = {};
      for (const key of model.fields) {
        fields[key] = typeof input.fields[key] === 'string' ? input.fields[key] : '';
      }
      const rawTags = Array.isArray(input.tags)
        ? input.tags.filter((t) => typeof t === 'string' && t.trim())
        : [];
      const tags = mergeNoteLectureTags(rawTags, targetLectures);

      const previousDeckId = existing?.deckId;
      const noteId = existing?.id ?? randomUUID();

      // 期望序号 → 调和卡片
      const wanted = expandCardOrds(model, fields);
      const mine = this.cards.filter((c) => c.noteId === noteId);
      const keep = new Set(wanted);
      for (const card of mine) {
        if (!keep.has(card.ord)) {
          this.cards = this.cards.filter((c) => c.id !== card.id);
          this.kernels.db.sqlExec('DELETE FROM cards_cards WHERE id = ?', [card.id]);
        }
      }
      const created: Card[] = [];
      for (const ord of wanted) {
        const found = this.cards.find((c) => c.noteId === noteId && c.ord === ord);
        if (found) {
          // 幸存卡：只更新归属，保留调度参数
          if (existing && existing.deckId !== targetDeckId) {
            found.deckId = targetDeckId;
            found.updatedAt = now;
            this.upsertCardDb(found);
          }
          continue;
        }
        const card = createCard({
          id: randomUUID(),
          noteId,
          deckId: targetDeckId,
          ord,
          createdAt: now,
        });
        this.cards.push(card);
        this.upsertCardDb(card);
        created.push(card);
      }

      if (existing) {
        existing.modelId = model.id;
        existing.deckId = targetDeckId;
        existing.fields = fields;
        existing.tags = tags;
        if (input.sourcePointer === undefined || input.sourcePointer === '') delete existing.sourcePointer;
        else existing.sourcePointer = input.sourcePointer;
        existing.updatedAt = now;
        this.upsertNoteDb(existing, deck, previousDeckId);
        const noteNode = this.kernels.pointer.resolve(cardNoteAlias(noteId));
        if (input.lectureIds !== undefined) {
          this.lectureHelper.setNoteLecturesDb(noteId, input.lectureIds, noteNode);
        } else {
          this.lectureHelper.syncNoteContainsEdges(noteId, noteNode, targetLectures);
        }
        const finalCards = this.cards.filter((c) => c.noteId === noteId);
        return finish(existing, finalCards);
      }
      const note: Note = {
        id: noteId,
        modelId: model.id,
        deckId: targetDeckId,
        fields,
        tags,
        ...(input.sourcePointer !== undefined && input.sourcePointer !== '' ? { sourcePointer: input.sourcePointer } : {}),
        createdAt: now,
        updatedAt: now,
      };
      this.notes.push(note);
      this.upsertNoteDb(note, deck);
      const noteNode = this.kernels.pointer.resolve(cardNoteAlias(noteId));
      if (input.lectureIds !== undefined) {
        this.lectureHelper.setNoteLecturesDb(noteId, input.lectureIds, noteNode);
      }
      const finalCards = this.cards.filter((c) => c.noteId === noteId);
      return finish(note, finalCards.length ? finalCards : created);
    });
  }

  public async deleteNotes(input: { noteIds: string[] }): Promise<{ deleted: number; removedCards: number }> {
    if (!Array.isArray(input?.noteIds)) {
      throw new CardsStoreError('invalid', '`noteIds` 必须为字符串数组');
    }
    return this.transact(() => {
      const ids = new Set(input.noteIds);
      const removedNoteIds = this.notes.filter((n) => ids.has(n.id)).map((n) => n.id);
      const removedCardIds = this.cards.filter((c) => ids.has(c.noteId)).map((c) => c.id);

      for (const cardId of removedCardIds) {
        this.kernels.db.sqlExec('DELETE FROM cards_cards WHERE id = ?', [cardId]);
      }
      if (removedNoteIds.length > 0) {
        this.lectureHelper.deleteNotesFromLecturesDb(removedNoteIds);
      }
      for (const noteId of removedNoteIds) {
        this.kernels.db.sqlExec('DELETE FROM cards_notes WHERE id = ?', [noteId]);
        this.deleteNotePointer(noteId);
      }

      this.notes = this.notes.filter((n) => !ids.has(n.id));
      this.cards = this.cards.filter((c) => !ids.has(c.noteId));
      return {
        deleted: removedNoteIds.length,
        removedCards: removedCardIds.length,
      };
    });
  }

  /** 复习队列：到期学习/重学 → 到期复习（限流） → 新卡（限流），附渲染与四档预览 */
  public async getQueue(params: {
    deckId?: string;
    lectureId?: string;
    limit?: number;
  } = {}): Promise<QueueItem[]> {
    const limit = Math.max(1, Math.min(Math.floor(params.limit ?? 50), 500));
    return this.snapshot(() => {
      this.ensureLecturesBootstrapped();
      return this.buildQueueLocked(params.deckId, params.lectureId, Date.now(), limit);
    });
  }

  /** 答题：FSRS 调度 + 日志 + 撤销栈；返回新卡状态、牌组计数与下一张 */
  public async answer(params: { cardId: string; rating: ReviewRating; elapsedMs?: number }): Promise<AnswerResult> {
    const rating = Number(params?.rating);
    if (![1, 2, 3, 4].includes(rating)) {
      throw new CardsStoreError('invalid', '`rating` 必须为 1-4');
    }
    return this.transact(() => {
      const card = this.cards.find((c) => c.id === params.cardId);
      if (!card) throw new CardsStoreError('not-found', `卡片不存在: ${params.cardId}`);
      const note = this.notes.find((n) => n.id === card.noteId);
      if (!note) throw new CardsStoreError('not-found', `笔记不存在: ${card.noteId}`);
      const deck = this.findDeck(card.deckId);
      if (!deck) throw new CardsStoreError('not-found', `牌组不存在: ${card.deckId}`);

      const now = Date.now();
      const { nextCard, log, snapshot } = scheduleCard(card, rating as ReviewRating, now, deck.desiredRetention ?? 0.9);
      const index = this.cards.findIndex((c) => c.id === card.id);
      this.cards[index] = nextCard;
      this.upsertCardDb(nextCard);

      this.revlog.push(log);
      this.insertRevlogDb(log);

      this.undoStack.push(snapshot);
      if (this.undoStack.length > UNDO_STACK_LIMIT) {
        this.undoStack.splice(0, this.undoStack.length - UNDO_STACK_LIMIT);
      }
      this.pushUndoDb(snapshot);

      const summary = this.summarize(deck, now);
      const next = this.pickNextLocked(card.deckId, now);
      return { card: clone(nextCard), log: clone(log), deck: summary, next };
    });
  }

  /** answer 内部：取该牌组下一张（不重复当前卡） */
  private pickNextLocked(deckId: string, now: number): QueueItem | null {
    const queue = this.buildQueueLocked(deckId, undefined, now, 2);
    return queue[0] ?? null;
  }

  private buildQueueLocked(
    deckId: string | undefined,
    lectureId: string | undefined,
    now: number,
    limit: number
  ): QueueItem[] {
    const todayInt = dateToInt(now);
    let scope = this.cardsOfDeck(deckId);
    if (lectureId) {
      const lectureNotes = this.lectureHelper.getNoteIdsForLectureSubtree(lectureId);
      if (!lectureNotes || lectureNotes.size === 0) return [];
      scope = scope.filter((c) => lectureNotes.has(c.noteId));
    }
    const noteLecMap = this.lectureHelper.getNoteLecturesMap();
    const todayStats = this.todayDeckStats(now);
    const remainingFor = (did: string, kind: 'new' | 'reviews'): number => {
      const deck = this.findDeck(did);
      if (!deck) return 0;
      const used = todayStats.get(did)?.[kind] ?? 0;
      return (kind === 'new' ? deck.dailyNewLimit : deck.dailyReviewLimit) - used;
    };
    const learningDue = scope
      .filter((c) => (c.state === 'learning' || c.state === 'relearning') && !this.isBlockedToday(c, todayInt) && c.due <= now)
      .sort((a, b) => a.due - b.due);
    const reviewDue: Card[] = [];
    for (const card of scope.filter((c) => c.state === 'review' && !this.isBlockedToday(c, todayInt) && c.due <= now).sort((a, b) => a.due - b.due)) {
      if (remainingFor(card.deckId, 'reviews') <= 0) continue;
      reviewDue.push(card);
    }
    const fresh: Card[] = [];
    for (const card of scope.filter((c) => c.state === 'new' && !this.isBlockedToday(c, todayInt)).sort((a, b) => a.createdAt - b.createdAt)) {
      if (remainingFor(card.deckId, 'new') <= 0) continue;
      fresh.push(card);
    }
    return [...learningDue, ...reviewDue, ...fresh]
      .slice(0, limit)
      .map((c) => this.renderQueueItem(c, now, noteLecMap));
  }

  /** 撤销上一次答题：还原卡片并移除对应 revlog 条目 */
  public async undo(): Promise<UndoResult> {
    return this.transact(() => {
      const rows = this.kernels.db.sqlQuery<{ seq: number; json: string }>(
        'SELECT seq, json FROM cards_undo ORDER BY seq DESC LIMIT 1'
      );
      if (rows.length === 0) {
        this.undoStack = [];
        return { restored: false };
      }
      const topRow = rows[0];
      const snapshot = JSON.parse(topRow.json) as ReviewUndoSnapshot;
      this.kernels.db.sqlExec('DELETE FROM cards_undo WHERE seq = ?', [topRow.seq]);
      this.undoStack.pop();

      const index = this.cards.findIndex((c) => c.id === snapshot.card.id);
      if (index >= 0) {
        const restoredCard = clone(snapshot.card);
        this.cards[index] = restoredCard;
        this.upsertCardDb(restoredCard);
      }
      this.kernels.db.sqlExec('DELETE FROM cards_revlog WHERE id = ?', [snapshot.logId]);
      this.revlog = this.revlog.filter((entry) => entry.id !== snapshot.logId);

      return { restored: true, card: clone(snapshot.card), removedLogId: snapshot.logId };
    });
  }

  /** 批量卡片状态：暂停/恢复、埋藏/解除、旗帜、移动牌组 */
  public async setCardState(input: SetCardStateInput): Promise<{ updated: number }> {
    if (!Array.isArray(input?.cardIds) || input.cardIds.length === 0) {
      throw new CardsStoreError('invalid', '`cardIds` 必须为非空字符串数组');
    }
    if (input.flag !== undefined && intToFlag(input.flag) < 0) {
      throw new CardsStoreError('invalid', '`flag` 必须为 0-7 整数');
    }
    return this.transact(() => {
      if (input.deckId !== undefined && !this.findDeck(input.deckId)) {
        throw new CardsStoreError('invalid', `目标牌组不存在: ${input.deckId}`);
      }
      const now = Date.now();
      const todayInt = dateToInt(now);
      const ids = new Set(input.cardIds);
      let updated = 0;
      for (const card of this.cards) {
        if (!ids.has(card.id)) continue;
        if (input.suspended !== undefined) card.suspended = input.suspended === true;
        if (input.buried !== undefined) {
          if (input.buried) card.buriedUntil = todayInt;
          else delete card.buriedUntil;
        }
        if (input.flag !== undefined) card.flag = intToFlag(input.flag);
        if (input.deckId !== undefined) card.deckId = input.deckId;
        card.updatedAt = now;
        this.upsertCardDb(card);
        updated += 1;
      }
      return { updated };
    });
  }

  /** 学习统计：今日复习数 / 保留率 / 状态分布 / 近 30 天热力图 */
  public async stats(params: { deckId?: string; lectureId?: string; days?: number } = {}): Promise<CardsStats> {
    return this.snapshot(() => {
      this.ensureLecturesBootstrapped();
      const now = Date.now();
      const days = Math.max(1, Math.min(Math.floor(params.days ?? 30), 365));
      const startToday = startOfDayMs(now);
      const windowStart = startToday - (days - 1) * DAY_MS;

      let scopedCards = this.cardsOfDeck(params.deckId);
      if (params.lectureId) {
        const lectureNotes = this.lectureHelper.getNoteIdsForLectureSubtree(params.lectureId);
        scopedCards = lectureNotes ? scopedCards.filter((c) => lectureNotes.has(c.noteId)) : [];
      }
      const isFiltered = Boolean(params.deckId || params.lectureId);
      const scopedCardIds = isFiltered ? new Set(scopedCards.map((c) => c.id)) : null;

      let todayReviewed = 0;
      let windowTotal = 0;
      let windowCorrect = 0;
      const perDay = new Map<string, number>();
      for (const entry of this.revlog) {
        if (scopedCardIds && !scopedCardIds.has(entry.cardId)) continue;
        if (entry.ts >= startToday) todayReviewed += 1;
        if (entry.ts >= windowStart) {
          windowTotal += 1;
          if (entry.rating > 1) windowCorrect += 1;
          const key = msToDateStr(entry.ts);
          perDay.set(key, (perDay.get(key) ?? 0) + 1);
        }
      }

      const todayInt = dateToInt(now);
      const breakdown = { new: 0, learning: 0, review: 0, suspended: 0, buried: 0, total: scopedCards.length };
      for (const card of scopedCards) {
        if (card.suspended) breakdown.suspended += 1;
        else if (card.buriedUntil !== undefined && card.buriedUntil >= todayInt) breakdown.buried += 1;
        else if (card.state === 'new') breakdown.new += 1;
        else if (card.state === 'learning' || card.state === 'relearning') breakdown.learning += 1;
        else breakdown.review += 1;
      }

      const heatmap: Array<{ date: string; count: number }> = [];
      for (let i = days - 1; i >= 0; i -= 1) {
        const key = msToDateStr(startToday - i * DAY_MS);
        heatmap.push({ date: key, count: perDay.get(key) ?? 0 });
      }

      return {
        todayReviewed,
        retention: windowTotal === 0 ? 0 : Math.round((windowCorrect / windowTotal) * 1000) / 10,
        breakdown,
        heatmap,
      };
    });
  }

  /** 未保存笔记的实时预览（Note Studio 编辑器用） */
  public async previewNote(params: {
    modelId: string;
    fields: Record<string, string>;
    ord?: number;
  }): Promise<{ front: string; back: string; ords: number[] }> {
    return this.snapshot(() => {
      const model = this.models.find((m) => m.id === params.modelId) ?? getBuiltinModel(params.modelId);
      if (!model) throw new CardsStoreError('invalid', `笔记类型不存在: ${params.modelId}`);
      const fields = params.fields ?? {};
      const ords = expandCardOrds(model, fields);
      const ord = Math.max(0, Math.floor(params.ord ?? ords[0] ?? 0));
      const note: Note = {
        id: 'preview',
        modelId: model.id,
        deckId: 'preview',
        fields,
        tags: [],
        createdAt: 0,
        updatedAt: 0,
      };
      return {
        front: renderCardSide(note, model, ord, 'front'),
        back: renderCardSide(note, model, ord, 'back'),
        ords,
      };
    });
  }

  /** 演示数据种子：空库全量导入；已有库按 demo id 去重增量补齐 */
  public async seedDemo(): Promise<SeedDemoResult> {
    return this.transact(() => {
      const now = Date.now();
      const demo = createDemoData(now);
      let addedDecks = 0;
      let addedNotes = 0;
      let addedCards = 0;
      for (const deck of demo.decks) {
        if (this.decks.some((d) => d.id === deck.id || d.name === deck.name)) continue;
        const copy = clone(deck);
        this.decks.push(copy);
        this.upsertDeckDb(copy);
        addedDecks += 1;
      }
      for (const model of demo.models) {
        if (!this.models.some((m) => m.id === model.id)) {
          const copy = clone(model);
          this.models.push(copy);
          this.upsertModelDb(copy, now);
        }
      }
      for (const note of demo.notes) {
        if (this.notes.some((n) => n.id === note.id)) continue;
        const copy = clone(note);
        this.notes.push(copy);
        this.upsertNoteDb(copy, this.findDeck(copy.deckId));
        addedNotes += 1;
        for (const card of demo.cards.filter((c) => c.noteId === note.id)) {
          if (!this.cards.some((c) => c.id === card.id)) {
            const cardCopy = clone(card);
            this.cards.push(cardCopy);
            this.upsertCardDb(cardCopy);
            addedCards += 1;
          }
        }
      }
      return { seeded: addedNotes > 0, addedDecks, addedNotes, addedCards };
    });
  }

  /** 后端元信息（TS 兜底实现） */
  public async backendInfo(): Promise<CardsBackendInfo> {
    return this.snapshot(() => ({
      engine: 'unicards-ts',
      fsrsEnabled: true,
      deckCount: this.decks.length,
      noteCount: this.notes.length,
      cardCount: this.cards.length,
    }));
  }

  public async importApkg(_input: { filePath: string }): Promise<ImportApkgResult> {
    throw new CardsStoreError('invalid', '当前为 unicards-ts 兜底后端，不支持 .apkg 原生导入（请安装 Python anki 包并启用 native 后端）');
  }

  public async exportApkg(_input: {
    outPath?: string;
    deckId?: string;
    includeScheduling?: boolean;
    includeMedia?: boolean;
  } = {}): Promise<ExportApkgResult> {
    throw new CardsStoreError('invalid', '当前为 unicards-ts 兜底后端，不支持 .apkg 原生导出（请安装 Python anki 包并启用 native 后端）');
  }

  public async optimizeFsrs(_input: { deckId?: string; healthCheck?: boolean } = {}): Promise<OptimizeFsrsResult> {
    return {
      ok: true,
      fsrsEnabled: true,
      optimized: false,
      parameters: [],
      message: 'unicards-ts fallback uses built-in FSRS-5 defaults.',
    };
  }

  /** 丢弃内存缓存强制重载（测试/诊断用） */
  public async reload(): Promise<void> {
    this.loaded = false;
    await this.ensureLoaded();
  }
}

export type UniAnkiStore = AnkiNativeStore | UniCardsStore;

export interface CreateUniAnkiStoreOptions extends UniCardsStoreOptions, AnkiNativeStoreOptions {}

export function createUniAnkiStore(
  rootAbs: string,
  options: CreateUniAnkiStoreOptions = {}
): UniAnkiStore {
  const forceTs = (process.env.UNI_ANKI_BACKEND ?? '').trim().toLowerCase() === 'ts';
  if (!forceTs) {
    const py = options.pythonPath ?? resolveAnkiPythonPath();
    if (py) {
      return new AnkiNativeStore(rootAbs, { ...options, pythonPath: py });
    }
  }
  return new UniCardsStore(rootAbs, options);
}

export * from './ankiBridge.js';
export * from './artifacts.js';
export * from './lectures.js';
export { CardsStoreError };
export type { CardState };
