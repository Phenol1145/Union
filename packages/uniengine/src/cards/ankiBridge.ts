/**
 * UniEngine - Anki Native Bridge (Python anki==26.x Persistent Worker + AnkiNativeStore)
 *
 * Manages an official `anki` Collection (.anki2) via a persistent stdin/stdout JSON-RPC
 * worker (`ankiWorker.py`), while maintaining PointerKernel synchronization (`unianki://`
 * and `unicard://` aliases, `card.deck` compose `card.note`, `DERIVED_FROM` lineage) and
 * one-time lossless migration from legacy `cards_*` tables in `kernels.db`.
 */
import * as child_process from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  Card,
  Deck,
  Lecture,
  Note,
  NoteType,
  ReviewLog,
  ReviewRating,
} from '@uni/unicards';
import {
  CONTAINS_REL,
  createEngineKernels,
  toVaultUri,
  type EngineKernels,
  type PointerNode,
} from '../kernels/index.js';
import type {
  AnswerResult,
  CardRow,
  CardsStats,
  DeckSummary,
  LectureSummary,
  QueueItem,
  SeedDemoResult,
  SetCardStateInput,
  UndoResult,
  UpsertModelInput,
  UpsertNoteInput,
} from './index.js';
import {
  LECTURES_SCHEMA_STATEMENTS,
  LectureStoreHelper,
  lectureTagFor,
  mergeNoteLectureTags,
  type DeleteLectureResult,
  type LectureNotesMutationResult,
  type SetNoteLecturesResult,
  type UpsertLectureInput,
} from './lectures.js';

export const ANKI_DECK_KIND = 'card.deck';
export const ANKI_NOTE_KIND = 'card.note';
export const ANKI_DERIVED_FROM_REL = 'DERIVED_FROM';
export const ANKI_MIGRATED_META_KEY = 'anki.migrated_from_unicards';
export const ANKI_UNDO_META_KEY = 'anki.undo_stack';

export function ankiDeckAlias(deckId: string): string {
  return `unianki://deck/${deckId}`;
}

export function ankiNoteAlias(noteId: string): string {
  return `unianki://note/${noteId}`;
}

function legacyDeckAlias(deckId: string): string {
  return `unicard://deck/${deckId}`;
}

function legacyNoteAlias(noteId: string): string {
  return `unicard://note/${noteId}`;
}

export interface CardsBackendInfo {
  engine: 'anki-native' | 'unicards-ts';
  ankiVersion?: string;
  collectionPath?: string;
  fsrsEnabled: boolean;
  deckCount: number;
  noteCount: number;
  cardCount: number;
}

export interface ImportApkgResult {
  filePath: string;
  notesFound: number;
  notesAdded: number;
  notesUpdated: number;
  cardsAdded: number;
  totalNotes: number;
  totalCards: number;
}

export interface ExportApkgResult {
  outPath: string;
  deckId: string | null;
  includeScheduling: boolean;
  includeMedia: boolean;
  sizeBytes: number;
}

export interface OptimizeFsrsResult {
  ok: boolean;
  fsrsEnabled: boolean;
  optimized: boolean;
  parameters: number[];
  logLoss?: number;
  rmse?: number;
  message: string;
}

export interface AnkiNativeStoreOptions {
  kernels?: EngineKernels;
  productRoot?: string;
  pythonPath?: string;
  workerScriptPath?: string;
  requestTimeoutMs?: number;
}

class AnkiBridgeError extends Error {
  public readonly kind: 'not-found' | 'invalid' | 'internal';
  constructor(kind: 'not-found' | 'invalid' | 'internal', message: string) {
    super(message);
    // Keep CardsStoreError compatibility for gateway/extend.ts error mapping
    this.name = kind === 'internal' ? 'AnkiBridgeError' : 'CardsStoreError';
    this.kind = kind;
  }
}

let cachedPythonCheckedKey: string | null = null;
let cachedPythonResolved: string | null = null;

/**
 * Locate a Python interpreter capable of `import anki`.
 * Order: `process.env.UNI_ANKI_PYTHON`, `~/.union/venv/bin/python`, then `python3`.
 */
export function resolveAnkiPythonPath(): string | null {
  const envPy = process.env.UNI_ANKI_PYTHON?.trim() ?? '';
  const cacheKey = `${envPy}|${os.homedir()}`;
  if (cachedPythonCheckedKey === cacheKey) {
    return cachedPythonResolved;
  }

  const candidates: string[] = [];
  if (envPy) candidates.push(envPy);
  candidates.push(path.join(os.homedir(), '.union', 'venv', 'bin', 'python'));
  candidates.push('python3');

  let found: string | null = null;
  for (const candidate of candidates) {
    try {
      child_process.execFileSync(candidate, ['-c', 'import anki'], {
        timeout: 5000,
        stdio: 'ignore',
      });
      found = candidate;
      break;
    } catch {
      // try next candidate
    }
  }

  cachedPythonCheckedKey = cacheKey;
  cachedPythonResolved = found;
  return found;
}

/** Reset cached python discovery (for tests). */
export function resetAnkiPythonCache(): void {
  cachedPythonCheckedKey = null;
  cachedPythonResolved = null;
}

function defaultWorkerScriptPath(): string {
  return fileURLToPath(new URL('./ankiWorker.py', import.meta.url));
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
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

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface WorkerPoolEntry {
  client: AnkiWorkerClient;
  refs: number;
}

const activeWorkerPool = new Map<string, WorkerPoolEntry>();

/**
 * Persistent stdio JSON-RPC client for `ankiWorker.py`.
 * Serializes all calls in order and manages clean process shutdown.
 */
export class AnkiWorkerClient {
  private proc: child_process.ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly pythonPath: string,
    private readonly workerScriptPath: string,
    private readonly collectionPath: string,
    private readonly options: { ephemeral?: boolean; timeoutMs?: number } = {}
  ) {}

  private ensureStarted(): child_process.ChildProcessWithoutNullStreams {
    if (this.closed) {
      throw new AnkiBridgeError('internal', 'AnkiWorkerClient 已关闭');
    }
    if (this.proc && this.proc.exitCode === null && !this.proc.killed) {
      return this.proc;
    }
    const args = [this.workerScriptPath, '--col', this.collectionPath];
    if (this.options.ephemeral) args.push('--ephemeral');
    const proc = child_process.spawn(this.pythonPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = proc;
    this.buffer = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let nl = this.buffer.indexOf('\n');
      while (nl >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (line) this.handleLine(line);
        nl = this.buffer.indexOf('\n');
      }
    });

    const stderrChunks: string[] = [];
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk: string) => {
      if (stderrChunks.length < 20) stderrChunks.push(chunk);
    });

    proc.on('exit', (code, signal) => {
      if (this.proc === proc) {
        this.proc = null;
      }
      const reason = stderrChunks.join('').trim();
      const errMsg = `Anki worker exited (code=${code}, signal=${signal})${reason ? `: ${reason}` : ''}`;
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new AnkiBridgeError('internal', errMsg));
        this.pending.delete(id);
      }
    });

    return proc;
  }

  private handleLine(line: string): void {
    let msg: { id?: number; ok?: boolean; result?: unknown; error?: { kind?: string; message?: string } };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      return;
    }
    if (typeof msg.id !== 'number') return;
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) {
      entry.resolve(msg.result);
      return;
    }
    const kind =
      msg.error?.kind === 'not-found' || msg.error?.kind === 'invalid'
        ? msg.error.kind
        : 'internal';
    entry.reject(new AnkiBridgeError(kind, msg.error?.message || 'Anki worker error'));
  }

  public call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const run = (): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        let proc: child_process.ChildProcessWithoutNullStreams;
        try {
          proc = this.ensureStarted();
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        const id = this.nextId++;
        const timeoutMs = this.options.timeoutMs ?? 30_000;
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new AnkiBridgeError('internal', `Anki worker timeout (${method}, ${timeoutMs}ms)`));
        }, timeoutMs);
        this.pending.set(id, {
          resolve: (v) => resolve(v as T),
          reject,
          timer,
        });
        const payload = JSON.stringify({ id, method, params }) + '\n';
        proc.stdin.write(payload, 'utf8', (err) => {
          if (err) {
            const p = this.pending.get(id);
            if (p) {
              this.pending.delete(id);
              clearTimeout(p.timer);
              p.reject(new AnkiBridgeError('internal', `Failed writing to Anki worker: ${err.message}`));
            }
          }
        });
      });

    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  public async dispose(): Promise<void> {
    if (this.closed) return;
    const proc = this.proc;
    if (!proc) {
      this.closed = true;
      return;
    }
    try {
      await Promise.race([
        this.call('shutdown', {}),
        new Promise<void>((resolve) => setTimeout(resolve, 1500)),
      ]);
    } catch {
      // ignore shutdown error
    } finally {
      this.closed = true;
      if (proc.exitCode === null && !proc.killed) {
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      await new Promise<void>((resolve) => {
        if (proc.exitCode !== null) {
          resolve();
          return;
        }
        const killTimer = setTimeout(() => {
          try {
            if (proc.exitCode === null) proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 500);
        proc.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
      this.proc = null;
    }
  }
}

interface PersistedUndoEntry {
  card: Card;
  rawCard: Record<string, unknown>;
  logId: string;
}

const UNDO_STACK_LIMIT = 50;

export class AnkiNativeStore {
  private readonly rootAbs: string;
  private readonly productRoot: string;
  private readonly kernels: EngineKernels;
  private readonly lectureHelper: LectureStoreHelper;
  private readonly ownsKernels: boolean;
  private readonly colPath: string;
  private readonly poolKey: string;
  private readonly worker: AnkiWorkerClient;
  private disposed = false;
  private initPromise: Promise<void> | null = null;
  private bootstrapPromise: Promise<void> | null = null;

  constructor(rootAbs: string, options: AnkiNativeStoreOptions = {}) {
    this.rootAbs = path.resolve(rootAbs);
    this.productRoot = path.resolve(
      options.productRoot ?? path.join(path.dirname(this.rootAbs), `${path.basename(this.rootAbs)}-product`)
    );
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
    this.lectureHelper.ensureSchema();

    const dbPath = this.kernels.db.dbPath;
    const ephemeral = dbPath === ':memory:';
    this.colPath = ephemeral
      ? path.join(os.tmpdir(), `unianki-${randomUUID()}`, 'collection.anki2')
      : path.join(path.dirname(path.resolve(dbPath)), 'anki', 'collection.anki2');
    this.poolKey = path.resolve(this.colPath);

    const pythonPath = options.pythonPath ?? resolveAnkiPythonPath();
    if (!pythonPath) {
      throw new AnkiBridgeError('internal', '未找到可用的 Python anki 运行环境');
    }
    const scriptPath = options.workerScriptPath ?? defaultWorkerScriptPath();

    const existingPool = activeWorkerPool.get(this.poolKey);
    if (existingPool) {
      existingPool.refs += 1;
      this.worker = existingPool.client;
    } else {
      const client = new AnkiWorkerClient(pythonPath, scriptPath, this.colPath, {
        ephemeral,
        timeoutMs: options.requestTimeoutMs,
      });
      activeWorkerPool.set(this.poolKey, { client, refs: 1 });
      this.worker = client;
    }
  }

  public get dataDir(): string {
    return path.dirname(this.colPath);
  }

  public get dbPath(): string {
    return this.kernels.db.dbPath;
  }

  public get collectionPath(): string {
    return this.colPath;
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const pool = activeWorkerPool.get(this.poolKey);
    if (pool && pool.client === this.worker) {
      pool.refs -= 1;
      if (pool.refs <= 0) {
        activeWorkerPool.delete(this.poolKey);
        await this.worker.dispose();
      }
    } else {
      await this.worker.dispose();
    }
    if (this.ownsKernels) {
      this.kernels.dispose();
    }
  }

  private async ensureReady(): Promise<void> {
    if (this.disposed) {
      throw new AnkiBridgeError('internal', 'AnkiNativeStore 已释放');
    }
    if (!this.initPromise) {
      this.initPromise = this.initialize().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    await this.initPromise;
  }

  private async initialize(): Promise<void> {
    this.lectureHelper.ensureSchema();
    await this.worker.call('ping');
    await this.migrateFromLegacyTablesIfNeeded();
  }

  private async ensureLecturesBootstrapped(): Promise<void> {
    if (this.kernels.db.isClosed()) return;
    if (this.lectureHelper.isBootstrapped()) return;
    if (!this.bootstrapPromise) {
      this.bootstrapPromise = this.runLecturesBootstrap().finally(() => {
        this.bootstrapPromise = null;
      });
    }
    await this.bootstrapPromise;
  }

  private async runLecturesBootstrap(): Promise<void> {
    if (this.kernels.db.isClosed()) return;
    this.lectureHelper.ensureSchema();
    if (this.lectureHelper.isBootstrapped()) return;

    const counts = this.lectureHelper.tableCounts();
    if (counts.lectures > 0 || counts.links > 0) {
      this.lectureHelper.markBootstrapped({
        bootstrappedAt: Date.now(),
        alreadyPopulated: true,
      });
      return;
    }

    const [decks, notePairs] = await Promise.all([
      this.worker.call<DeckSummary[]>('listDecks'),
      this.worker.call<Array<{ noteId: string; deckId: string; tags: string[] }>>('listNoteDeckPairs'),
    ]);

    const notesByDeck = new Map<string, string[]>();
    for (const pair of notePairs) {
      let list = notesByDeck.get(pair.deckId);
      if (!list) {
        list = [];
        notesByDeck.set(pair.deckId, list);
      }
      list.push(pair.noteId);
    }

    const syncTagItems: Array<{ noteId: string; lectureTags: string[] }> = [];
    this.kernels.db.transaction(() => {
      let projectedLectures = 0;
      let linkedNotes = 0;
      const now = Date.now();
      const knownDeckIds = new Set(decks.map((d) => d.id));

      for (const deck of decks) {
        const deckNoteIds = notesByDeck.get(deck.id) ?? [];
        const isDefault = deck.id === '1' || deck.id === 'default' || deck.name.toLowerCase() === 'default';
        if (isDefault && deckNoteIds.length === 0) {
          continue;
        }
        const { lecture } = this.lectureHelper.upsertLectureDb({
          name: deck.name,
          dailyNewLimit: deck.dailyNewLimit,
          dailyReviewLimit: deck.dailyReviewLimit,
          desiredRetention: deck.desiredRetention,
        });
        projectedLectures += 1;
        const ltag = lectureTagFor(lecture);
        for (const nid of deckNoteIds) {
          this.kernels.db.sqlExec(
            'INSERT OR IGNORE INTO cards_lecture_notes (lecture_id, note_id, added_at) VALUES (?, ?, ?)',
            [lecture.id, nid, now]
          );
          const noteNode =
            this.kernels.pointer.resolve(ankiNoteAlias(nid)) ??
            this.kernels.pointer.resolve(legacyNoteAlias(nid));
          this.lectureHelper.syncNoteContainsEdges(nid, noteNode, [lecture]);
          syncTagItems.push({ noteId: nid, lectureTags: [ltag] });
          linkedNotes += 1;
        }
      }

      const orphanPairs = notePairs.filter((p) => !knownDeckIds.has(p.deckId));
      if (orphanPairs.length > 0) {
        const { lecture } = this.lectureHelper.upsertLectureDb({ name: 'Default' });
        projectedLectures += 1;
        const ltag = lectureTagFor(lecture);
        for (const pair of orphanPairs) {
          this.kernels.db.sqlExec(
            'INSERT OR IGNORE INTO cards_lecture_notes (lecture_id, note_id, added_at) VALUES (?, ?, ?)',
            [lecture.id, pair.noteId, now]
          );
          const noteNode =
            this.kernels.pointer.resolve(ankiNoteAlias(pair.noteId)) ??
            this.kernels.pointer.resolve(legacyNoteAlias(pair.noteId));
          this.lectureHelper.syncNoteContainsEdges(pair.noteId, noteNode, [lecture]);
          syncTagItems.push({ noteId: pair.noteId, lectureTags: [ltag] });
          linkedNotes += 1;
        }
      }

      this.lectureHelper.markBootstrapped({
        bootstrappedAt: now,
        projectedLectures,
        linkedNotes,
      });
    });

    if (syncTagItems.length > 0) {
      await this.worker.call('syncNoteLectureTags', { items: syncTagItems });
    }
  }

  private tableExists(tableName: string): boolean {
    if (this.kernels.db.isClosed()) return false;
    const rows = this.kernels.db.sqlQuery<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      [tableName]
    );
    return rows.length > 0;
  }

  private parseJsonRows<T>(tableName: string, orderBy = 'rowid ASC'): T[] {
    if (!this.tableExists(tableName)) return [];
    const rows = this.kernels.db.sqlQuery<{ json: string }>(`SELECT json FROM ${tableName} ORDER BY ${orderBy}`);
    const out: T[] = [];
    for (const row of rows) {
      try {
        out.push(JSON.parse(row.json) as T);
      } catch {
        // skip corrupted row
      }
    }
    return out;
  }

  private async migrateFromLegacyTablesIfNeeded(): Promise<void> {
    if (this.kernels.db.isClosed()) return;
    if (this.kernels.db.getMeta(ANKI_MIGRATED_META_KEY)) return;

    const legacyDecks = this.parseJsonRows<Deck>('cards_decks');
    const legacyNotes = this.parseJsonRows<Note>('cards_notes');
    const legacyCards = this.parseJsonRows<Card>('cards_cards');
    const legacyRevlog = this.parseJsonRows<ReviewLog>('cards_revlog', 'reviewed_at ASC, rowid ASC');

    if (legacyDecks.length === 0 && legacyNotes.length === 0 && legacyCards.length === 0) {
      this.kernels.db.setMeta(ANKI_MIGRATED_META_KEY, {
        migratedAt: Date.now(),
        empty: true,
      });
      return;
    }

    const res = await this.worker.call<{
      importedDecks: number;
      importedNotes: number;
      importedCards: number;
      importedRevlog: number;
      deckIdMap: Record<string, string>;
      noteIdMap: Record<string, string>;
    }>('migrateBatch', {
      decks: legacyDecks,
      notes: legacyNotes,
      cards: legacyCards,
      revlog: legacyRevlog,
    });

    // Re-sync PointerKernel nodes with migrated Anki IDs
    const allDecks = await this.worker.call<DeckSummary[]>('listDecks');
    const deckById = new Map(allDecks.map((d) => [d.id, d]));
    this.kernels.db.transaction(() => {
      for (const d of allDecks) {
        if (d.id !== '1') this.syncDeckPointer(d);
      }
      for (const oldNote of legacyNotes) {
        const newNid = res.noteIdMap[oldNote.id];
        const newDid = res.deckIdMap[oldNote.deckId] ?? '1';
        if (!newNid) continue;
        const migratedNote: Note = {
          ...oldNote,
          id: newNid,
          deckId: newDid,
        };
        const noteNode = this.syncNotePointer(migratedNote, deckById.get(newDid));
        if (this.tableExists('cards_lecture_notes')) {
          this.kernels.db.sqlExec(
            'UPDATE OR IGNORE cards_lecture_notes SET note_id = ? WHERE note_id = ?',
            [newNid, oldNote.id]
          );
          this.kernels.db.sqlExec('DELETE FROM cards_lecture_notes WHERE note_id = ?', [oldNote.id]);
          const lecs = this.lectureHelper.getLecturesForNote(newNid);
          if (lecs.length > 0) {
            this.lectureHelper.syncNoteContainsEdges(newNid, noteNode, lecs);
          }
        }
      }
      this.kernels.db.setMeta(ANKI_MIGRATED_META_KEY, {
        migratedAt: Date.now(),
        importedDecks: res.importedDecks,
        importedNotes: res.importedNotes,
        importedCards: res.importedCards,
        importedRevlog: res.importedRevlog,
      });
    });
  }

  // ---------- PointerKernel Alignment ----------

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
    const ankiAlias = ankiDeckAlias(deck.id);
    const cardAlias = legacyDeckAlias(deck.id);
    const props: Record<string, unknown> = {
      deckId: deck.id,
      name: deck.name,
      dailyNewLimit: deck.dailyNewLimit,
      dailyReviewLimit: deck.dailyReviewLimit,
      desiredRetention: deck.desiredRetention,
      createdAt: deck.createdAt,
      updatedAt: deck.updatedAt,
      engine: 'anki-native',
    };
    const existing = this.kernels.pointer.resolve(ankiAlias) ?? this.kernels.pointer.resolve(cardAlias);
    if (existing) {
      const updated = this.kernels.pointer.updateNode(existing.id, {
        kind: ANKI_DECK_KIND,
        label: deck.name,
        props,
        replaceProps: true,
      });
      this.kernels.pointer.bindAlias(updated.id, ankiAlias);
      this.kernels.pointer.bindAlias(updated.id, cardAlias);
      return updated;
    }
    return this.kernels.pointer.createAtom({
      kind: ANKI_DECK_KIND,
      label: deck.name,
      props,
      aliases: [ankiAlias, cardAlias],
    });
  }

  private syncNotePointer(note: Note, deck?: Deck, previousDeckId?: string): PointerNode {
    const ankiAlias = ankiNoteAlias(note.id);
    const cardAlias = legacyNoteAlias(note.id);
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
      engine: 'anki-native',
    };

    const existing = this.kernels.pointer.resolve(ankiAlias) ?? this.kernels.pointer.resolve(cardAlias);
    const noteNode = existing
      ? (() => {
          const updated = this.kernels.pointer.updateNode(existing.id, {
            kind: ANKI_NOTE_KIND,
            label,
            props,
            replaceProps: true,
            contentHash,
          });
          this.kernels.pointer.bindAlias(updated.id, ankiAlias);
          this.kernels.pointer.bindAlias(updated.id, cardAlias);
          return updated;
        })()
      : this.kernels.pointer.createAtom({
          kind: ANKI_NOTE_KIND,
          label,
          props,
          contentHash,
          aliases: [ankiAlias, cardAlias],
        });

    if (previousDeckId && previousDeckId !== note.deckId) {
      const oldDeckNode =
        this.kernels.pointer.resolve(ankiDeckAlias(previousDeckId)) ??
        this.kernels.pointer.resolve(legacyDeckAlias(previousDeckId));
      if (oldDeckNode) {
        this.kernels.db.sqlExec(
          'DELETE FROM edges WHERE src_id = ? AND dst_id = ? AND rel_type = ?',
          [oldDeckNode.id, noteNode.id, CONTAINS_REL]
        );
      }
    }

    const deckNode = deck
      ? this.syncDeckPointer(deck)
      : this.kernels.pointer.resolve(ankiDeckAlias(note.deckId)) ??
        this.kernels.pointer.resolve(legacyDeckAlias(note.deckId));
    if (deckNode) {
      this.kernels.pointer.compose({
        existingId: deckNode.id,
        kind: ANKI_DECK_KIND,
        label: deckNode.label,
        members: [{ id: noteNode.id, props: { role: 'note', noteId: note.id } }],
        replaceMembers: false,
      });
    }

    const targetSource = this.resolveSourcePointer(note.sourcePointer);
    const existingDerived = this.kernels.db.sqlQuery<{ id: string; dst_id: string }>(
      'SELECT id, dst_id FROM edges WHERE src_id = ? AND rel_type = ?',
      [noteNode.id, ANKI_DERIVED_FROM_REL]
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
      this.kernels.pointer.link(noteNode.id, targetSource.id, ANKI_DERIVED_FROM_REL, {
        sourcePointer: note.sourcePointer,
        noteId: note.id,
      });
    }

    return noteNode;
  }

  private getNoteSourcePointer(noteId: string): string | undefined {
    if (this.kernels.db.isClosed()) return undefined;
    const node =
      this.kernels.pointer.resolve(ankiNoteAlias(noteId)) ??
      this.kernels.pointer.resolve(legacyNoteAlias(noteId));
    const sp = node?.props?.sourcePointer;
    return typeof sp === 'string' && sp ? sp : undefined;
  }

  private attachSourcePointerToNote(note: Note): Note {
    if (note.sourcePointer) return note;
    const sp = this.getNoteSourcePointer(note.id);
    return sp ? { ...note, sourcePointer: sp } : note;
  }

  private deleteNotePointer(noteId: string): void {
    const node =
      this.kernels.pointer.resolve(ankiNoteAlias(noteId)) ??
      this.kernels.pointer.resolve(legacyNoteAlias(noteId));
    if (node) {
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [node.id]);
    }
  }

  private deleteDeckPointer(deckId: string): void {
    const node =
      this.kernels.pointer.resolve(ankiDeckAlias(deckId)) ??
      this.kernels.pointer.resolve(legacyDeckAlias(deckId));
    if (node) {
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [node.id]);
    }
  }

  private readUndoStack(): PersistedUndoEntry[] {
    if (this.kernels.db.isClosed()) return [];
    const raw = this.kernels.db.getMeta<PersistedUndoEntry[]>(ANKI_UNDO_META_KEY);
    return Array.isArray(raw) ? raw : [];
  }

  private writeUndoStack(stack: PersistedUndoEntry[]): void {
    if (this.kernels.db.isClosed()) return;
    this.kernels.db.setMeta(ANKI_UNDO_META_KEY, stack.slice(-UNDO_STACK_LIMIT));
  }

  // ---------- Public API (100% Parity with UniCardsStore + Native Anki Extensions) ----------

  public async backendInfo(): Promise<CardsBackendInfo> {
    await this.ensureReady();
    return this.worker.call<CardsBackendInfo>('backendInfo');
  }

  public async listDecks(): Promise<DeckSummary[]> {
    await this.ensureReady();
    return this.worker.call<DeckSummary[]>('listDecks');
  }

  public async upsertDeck(input: {
    id?: string;
    name: string;
    dailyNewLimit?: number;
    dailyReviewLimit?: number;
    desiredRetention?: number;
  }): Promise<Deck> {
    await this.ensureReady();
    const deck = await this.worker.call<Deck>('upsertDeck', input as Record<string, unknown>);
    if (!this.kernels.db.isClosed()) {
      const allDecks = await this.worker.call<DeckSummary[]>('listDecks');
      this.kernels.db.transaction(() => {
        for (const d of allDecks) {
          if (d.name === deck.name || deck.name.startsWith(`${d.name}::`)) {
            this.syncDeckPointer(d);
          }
        }
        this.syncDeckPointer(deck);
      });
    }
    return deck;
  }

  public async deleteDeck(input: {
    id: string;
  }): Promise<{ id: string; deleted: boolean; removedNotes: number; removedCards: number }> {
    await this.ensureReady();
    const allDecks = await this.worker.call<DeckSummary[]>('listDecks');
    const targetDeck = allDecks.find((d) => d.id === input.id);
    const noteRows = targetDeck
      ? await this.worker.call<CardRow[]>('listCards', { deckId: input.id, limit: 2000 })
      : [];
    const res = await this.worker.call<{
      id: string;
      deleted: boolean;
      removedNotes: number;
      removedCards: number;
    }>('deleteDeck', { id: input.id });

    if (res.deleted && targetDeck && !this.kernels.db.isClosed()) {
      const prefix = `${targetDeck.name}::`;
      const removedDeckIds = allDecks
        .filter((d) => d.id === targetDeck.id || d.name === targetDeck.name || d.name.startsWith(prefix))
        .map((d) => d.id);
      const removedNoteIds = new Set(noteRows.map((r) => r.note.id));
      this.kernels.db.transaction(() => {
        if (removedNoteIds.size > 0) {
          this.lectureHelper.deleteNotesFromLecturesDb(Array.from(removedNoteIds));
        }
        for (const nid of removedNoteIds) this.deleteNotePointer(nid);
        for (const did of removedDeckIds) this.deleteDeckPointer(did);
      });
      const stack = this.readUndoStack().filter((u) => !removedDeckIds.includes(u.card.deckId));
      this.writeUndoStack(stack);
    }
    return res;
  }

  public async listModels(): Promise<NoteType[]> {
    await this.ensureReady();
    return this.worker.call<NoteType[]>('listModels');
  }

  public async upsertModel(input: UpsertModelInput): Promise<NoteType> {
    await this.ensureReady();
    return this.worker.call<NoteType>('upsertModel', input as unknown as Record<string, unknown>);
  }

  public async deleteModel(input: { id: string }): Promise<{ id: string; deleted: boolean }> {
    await this.ensureReady();
    return this.worker.call<{ id: string; deleted: boolean }>('deleteModel', { id: input.id });
  }

  // ---------- M:N Lectures 管理 ----------

  private resolveNoteNode(noteId: string): PointerNode | null {
    return (
      this.kernels.pointer.resolve(ankiNoteAlias(noteId)) ??
      this.kernels.pointer.resolve(legacyNoteAlias(noteId))
    );
  }

  private async syncTagsForNotes(noteIds: readonly string[]): Promise<void> {
    if (noteIds.length === 0 || this.kernels.db.isClosed()) return;
    const noteLecMap = this.lectureHelper.getNoteLecturesMap();
    const items = noteIds.map((noteId) => ({
      noteId,
      lectureTags: (noteLecMap.get(noteId) ?? []).map((l) => lectureTagFor(l)),
    }));
    await this.worker.call('syncNoteLectureTags', { items });
  }

  private attachLecturesToRow(
    row: CardRow,
    noteLecMap: Map<string, Lecture[]>
  ): CardRow {
    const lecs = noteLecMap.get(row.note.id) ?? [];
    return {
      ...row,
      note: this.attachSourcePointerToNote(row.note),
      lectureIds: lecs.map((l) => l.id),
      lectureNames: lecs.map((l) => l.name),
    };
  }

  private attachLecturesToQueueItem(
    item: QueueItem,
    noteLecMap: Map<string, Lecture[]>
  ): QueueItem {
    const lecs = noteLecMap.get(item.note.id) ?? [];
    return {
      ...item,
      note: this.attachSourcePointerToNote(item.note),
      lectureIds: lecs.map((l) => l.id),
      lectureNames: lecs.map((l) => l.name),
    };
  }

  public async listLectures(): Promise<LectureSummary[]> {
    await this.ensureReady();
    await this.ensureLecturesBootstrapped();
    if (this.kernels.db.isClosed()) return [];
    const allLectures = this.lectureHelper.listLecturesRaw();
    if (allLectures.length === 0) return [];
    const noteLecMap = this.lectureHelper.getNoteLecturesMap();
    const cardStates = await this.worker.call<
      Array<{
        id: string;
        noteId: string;
        deckId: string;
        state: 'new' | 'learning' | 'relearning' | 'review';
        suspended: boolean;
        buried: boolean;
        due: number;
        nowMs: number;
      }>
    >('listCardStates');
    const nowMs = cardStates[0]?.nowMs ?? Date.now();

    return allLectures.map((lecture) => {
      const prefix = `${lecture.name}::`;
      const subIds = new Set<string>();
      for (const l of allLectures) {
        if (l.id === lecture.id || l.name === lecture.name || l.name.startsWith(prefix)) {
          subIds.add(l.id);
        }
      }
      const matchingNoteIds = new Set<string>();
      for (const [nid, lecs] of noteLecMap.entries()) {
        if (lecs.some((l) => subIds.has(l.id))) {
          matchingNoteIds.add(nid);
        }
      }
      let newCount = 0;
      let learningCount = 0;
      let dueCount = 0;
      let totalCount = 0;
      for (const c of cardStates) {
        if (!matchingNoteIds.has(c.noteId)) continue;
        totalCount += 1;
        if (c.suspended || c.buried) continue;
        if (c.state === 'new') newCount += 1;
        else if (c.state === 'learning' || c.state === 'relearning') learningCount += 1;
        else if (c.due <= nowMs) dueCount += 1;
      }
      return {
        ...lecture,
        newCount,
        learningCount,
        dueCount,
        totalCount,
        noteCount: matchingNoteIds.size,
      };
    });
  }

  public async upsertLecture(input: UpsertLectureInput): Promise<Lecture> {
    await this.ensureReady();
    const { lecture, renamed, memberNoteIds } = this.kernels.db.transaction(() =>
      this.lectureHelper.upsertLectureDb(input)
    );
    if (renamed && memberNoteIds.length > 0) {
      await this.syncTagsForNotes(memberNoteIds);
    }
    return lecture;
  }

  public async deleteLecture(input: {
    id: string;
    deleteOrphanNotes?: boolean;
  }): Promise<DeleteLectureResult> {
    await this.ensureReady();
    const id = typeof input?.id === 'string' ? input.id.trim() : '';
    if (!id) {
      throw new AnkiBridgeError('invalid', '`id` 必须为非空字符串');
    }
    const res = this.kernels.db.transaction(() => this.lectureHelper.deleteLectureDb(id));
    if (!res.deleted) {
      return { id, deleted: false, removedLinks: 0, removedNotes: 0, removedCards: 0 };
    }

    if (res.survivingNoteIds.length > 0) {
      await this.syncTagsForNotes(res.survivingNoteIds);
    }

    let removedNotes = 0;
    let removedCards = 0;
    if (input.deleteOrphanNotes === true && res.orphanNoteIds.length > 0) {
      const delRes = await this.worker.call<{ deleted: number; removedCards: number }>(
        'deleteNotes',
        { noteIds: res.orphanNoteIds }
      );
      removedNotes = delRes.deleted;
      removedCards = delRes.removedCards;
      if (!this.kernels.db.isClosed()) {
        this.kernels.db.transaction(() => {
          for (const nid of res.orphanNoteIds) {
            this.deleteNotePointer(nid);
          }
        });
      }
    } else if (res.orphanNoteIds.length > 0) {
      await this.syncTagsForNotes(res.orphanNoteIds);
    }

    return {
      id,
      deleted: true,
      removedLinks: res.removedLinks,
      removedNotes,
      removedCards,
    };
  }

  public async setNoteLectures(input: {
    noteId: string;
    lectureIds: string[];
  }): Promise<SetNoteLecturesResult> {
    await this.ensureReady();
    if (!input || typeof input.noteId !== 'string' || !input.noteId.trim()) {
      throw new AnkiBridgeError('invalid', '`noteId` 必填');
    }
    if (!Array.isArray(input.lectureIds)) {
      throw new AnkiBridgeError('invalid', '`lectureIds` 必须为字符串数组');
    }
    const pairs = await this.worker.call<Array<{ noteId: string }>>('listNoteDeckPairs');
    if (!pairs.some((p) => p.noteId === input.noteId)) {
      throw new AnkiBridgeError('not-found', `笔记不存在: ${input.noteId}`);
    }
    const lectures = this.kernels.db.transaction(() => {
      const noteNode = this.resolveNoteNode(input.noteId);
      return this.lectureHelper.setNoteLecturesDb(input.noteId, input.lectureIds, noteNode);
    });
    await this.syncTagsForNotes([input.noteId]);
    return {
      noteId: input.noteId,
      lectureIds: lectures.map((l) => l.id),
      lectureNames: lectures.map((l) => l.name),
    };
  }

  public async addNotesToLecture(input: {
    lectureId: string;
    noteIds: string[];
  }): Promise<LectureNotesMutationResult> {
    await this.ensureReady();
    if (!input || typeof input.lectureId !== 'string' || !input.lectureId.trim()) {
      throw new AnkiBridgeError('invalid', '`lectureId` 必填');
    }
    if (!Array.isArray(input.noteIds)) {
      throw new AnkiBridgeError('invalid', '`noteIds` 必须为字符串数组');
    }
    const pairs = await this.worker.call<Array<{ noteId: string }>>('listNoteDeckPairs');
    const existingSet = new Set(pairs.map((p) => p.noteId));
    const validIds = input.noteIds.filter((nid) => existingSet.has(nid));
    const { addedNoteIds } = this.kernels.db.transaction(() =>
      this.lectureHelper.addNotesToLectureDb(input.lectureId, validIds, (nid) =>
        this.resolveNoteNode(nid)
      )
    );
    if (addedNoteIds.length > 0) {
      await this.syncTagsForNotes(addedNoteIds);
    }
    return { lectureId: input.lectureId, count: addedNoteIds.length, noteIds: addedNoteIds };
  }

  public async removeNotesFromLecture(input: {
    lectureId: string;
    noteIds: string[];
  }): Promise<LectureNotesMutationResult> {
    await this.ensureReady();
    if (!input || typeof input.lectureId !== 'string' || !input.lectureId.trim()) {
      throw new AnkiBridgeError('invalid', '`lectureId` 必填');
    }
    if (!Array.isArray(input.noteIds)) {
      throw new AnkiBridgeError('invalid', '`noteIds` 必须为字符串数组');
    }
    const { removedNoteIds } = this.kernels.db.transaction(() =>
      this.lectureHelper.removeNotesFromLectureDb(input.lectureId, input.noteIds, (nid) =>
        this.resolveNoteNode(nid)
      )
    );
    if (removedNoteIds.length > 0) {
      await this.syncTagsForNotes(removedNoteIds);
    }
    return { lectureId: input.lectureId, count: removedNoteIds.length, noteIds: removedNoteIds };
  }

  public async listCards(params: {
    query?: string;
    deckId?: string;
    lectureId?: string;
    limit?: number;
  } = {}): Promise<CardRow[]> {
    await this.ensureReady();
    await this.ensureLecturesBootstrapped();

    const queryScope = this.lectureHelper.resolveQueryLectureScope(params.query);
    let effectiveAllowed: Set<string> | null = queryScope.allowedNoteIds;

    if (params.lectureId) {
      const lectureNotes = this.lectureHelper.getNoteIdsForLectureSubtree(params.lectureId);
      if (lectureNotes === null || lectureNotes.size === 0) {
        return [];
      }
      if (effectiveAllowed === null) {
        effectiveAllowed = lectureNotes;
      } else {
        const intersected = new Set<string>();
        for (const nid of effectiveAllowed) {
          if (lectureNotes.has(nid)) intersected.add(nid);
        }
        effectiveAllowed = intersected;
      }
    }

    if (effectiveAllowed !== null && effectiveAllowed.size === 0) {
      return [];
    }

    const rows = await this.worker.call<CardRow[]>('listCards', {
      query: queryScope.remainingQuery,
      deckId: params.deckId,
      limit: params.limit,
      ...(effectiveAllowed !== null ? { noteIds: Array.from(effectiveAllowed) } : {}),
      ...(queryScope.excludedNoteIds.size > 0
        ? { excludeNoteIds: Array.from(queryScope.excludedNoteIds) }
        : {}),
    });
    const noteLecMap = this.lectureHelper.getNoteLecturesMap();
    return rows.map((row) => this.attachLecturesToRow(row, noteLecMap));
  }

  public async upsertNote(input: UpsertNoteInput): Promise<{ note: Note; cards: Card[] }> {
    await this.ensureReady();
    if (input.lectureIds !== undefined && !Array.isArray(input.lectureIds)) {
      throw new AnkiBridgeError('invalid', '`lectureIds` 必须为字符串数组');
    }

    let previousDeckId: string | undefined;
    if (input.id && !this.kernels.db.isClosed()) {
      const existingNode =
        this.kernels.pointer.resolve(ankiNoteAlias(input.id)) ??
        this.kernels.pointer.resolve(legacyNoteAlias(input.id));
      if (typeof existingNode?.props?.deckId === 'string') {
        previousDeckId = existingNode.props.deckId;
      }
    }

    // Validate lectureIds up front and prepare mirrored lecture::<slug> tags
    const targetLectures =
      input.lectureIds !== undefined
        ? this.lectureHelper.validateLectureIds(input.lectureIds)
        : input.id && !this.kernels.db.isClosed()
          ? this.lectureHelper.getLecturesForNote(input.id)
          : [];
    const mergedTags = mergeNoteLectureTags(input.tags ?? [], targetLectures);

    const res = await this.worker.call<{ note: Note; cards: Card[] }>('upsertNote', {
      ...(input as unknown as Record<string, unknown>),
      tags: mergedTags,
    });
    const enrichedNote: Note = {
      ...res.note,
      ...(input.sourcePointer !== undefined && input.sourcePointer !== ''
        ? { sourcePointer: input.sourcePointer }
        : {}),
    };
    if (!this.kernels.db.isClosed()) {
      const allDecks = await this.worker.call<DeckSummary[]>('listDecks');
      const deck = allDecks.find((d) => d.id === enrichedNote.deckId);
      this.kernels.db.transaction(() => {
        const noteNode = this.syncNotePointer(enrichedNote, deck, previousDeckId);
        if (input.lectureIds !== undefined) {
          this.lectureHelper.setNoteLecturesDb(enrichedNote.id, input.lectureIds, noteNode);
        } else if (targetLectures.length > 0) {
          this.lectureHelper.syncNoteContainsEdges(enrichedNote.id, noteNode, targetLectures);
        }
      });
    }
    return { note: enrichedNote, cards: res.cards };
  }

  public async deleteNotes(input: { noteIds: string[] }): Promise<{ deleted: number; removedCards: number }> {
    await this.ensureReady();
    const res = await this.worker.call<{ deleted: number; removedCards: number }>(
      'deleteNotes',
      { noteIds: input.noteIds }
    );
    if (!this.kernels.db.isClosed()) {
      this.kernels.db.transaction(() => {
        this.lectureHelper.deleteNotesFromLecturesDb(input.noteIds);
        for (const nid of input.noteIds) {
          this.deleteNotePointer(nid);
        }
      });
    }
    return res;
  }

  public async getQueue(params: {
    deckId?: string;
    lectureId?: string;
    limit?: number;
  } = {}): Promise<QueueItem[]> {
    await this.ensureReady();
    await this.ensureLecturesBootstrapped();

    let noteIds: string[] | undefined;
    if (params.lectureId) {
      const lectureNotes = this.lectureHelper.getNoteIdsForLectureSubtree(params.lectureId);
      if (lectureNotes === null || lectureNotes.size === 0) {
        return [];
      }
      noteIds = Array.from(lectureNotes);
    }

    const items = await this.worker.call<QueueItem[]>('getQueue', {
      deckId: params.deckId,
      limit: params.limit,
      ...(noteIds !== undefined ? { noteIds } : {}),
    });
    const noteLecMap = this.lectureHelper.getNoteLecturesMap();
    return items.map((item) => this.attachLecturesToQueueItem(item, noteLecMap));
  }

  public async answer(params: {
    cardId: string;
    rating: ReviewRating;
    elapsedMs?: number;
  }): Promise<AnswerResult> {
    await this.ensureReady();
    const res = await this.worker.call<
      AnswerResult & { preCard?: Card; rawPreCard?: Record<string, unknown> }
    >('answer', params as unknown as Record<string, unknown>);

    if (res.preCard && res.rawPreCard) {
      const stack = this.readUndoStack();
      stack.push({
        card: res.preCard,
        rawCard: res.rawPreCard,
        logId: res.log.id,
      });
      this.writeUndoStack(stack);
    }

    const noteLecMap = this.lectureHelper.getNoteLecturesMap();
    return {
      card: res.card,
      log: res.log,
      deck: res.deck,
      next: res.next ? this.attachLecturesToQueueItem(res.next, noteLecMap) : null,
    };
  }

  public async undo(): Promise<UndoResult> {
    await this.ensureReady();
    const stack = this.readUndoStack();
    const top = stack[stack.length - 1];
    const nativeRes = await this.worker.call<UndoResult>('undo', {
      expectedCardId: top?.card.id,
      expectedLogId: top?.logId,
    });
    if (nativeRes.restored) {
      if (top) {
        stack.pop();
        this.writeUndoStack(stack);
      }
      return nativeRes;
    }
    if (top) {
      const fallbackRes = await this.worker.call<UndoResult>('restoreSnapshot', {
        rawCard: top.rawCard,
        logId: top.logId,
      });
      if (fallbackRes.restored) {
        stack.pop();
        this.writeUndoStack(stack);
      }
      return fallbackRes;
    }
    return { restored: false };
  }

  public async setCardState(input: SetCardStateInput): Promise<{ updated: number }> {
    await this.ensureReady();
    return this.worker.call<{ updated: number }>(
      'setCardState',
      input as unknown as Record<string, unknown>
    );
  }

  public async stats(params: {
    deckId?: string;
    lectureId?: string;
    days?: number;
  } = {}): Promise<CardsStats> {
    await this.ensureReady();
    await this.ensureLecturesBootstrapped();
    let noteIds: string[] | undefined;
    if (params.lectureId) {
      const lectureNotes = this.lectureHelper.getNoteIdsForLectureSubtree(params.lectureId);
      noteIds = lectureNotes ? Array.from(lectureNotes) : [];
    }
    return this.worker.call<CardsStats>('stats', {
      deckId: params.deckId,
      days: params.days,
      ...(noteIds !== undefined ? { noteIds } : {}),
    });
  }

  public async previewNote(params: {
    modelId: string;
    fields: Record<string, string>;
    ord?: number;
  }): Promise<{ front: string; back: string; ords: number[] }> {
    await this.ensureReady();
    return this.worker.call<{ front: string; back: string; ords: number[] }>(
      'previewNote',
      params as unknown as Record<string, unknown>
    );
  }

  public async seedDemo(): Promise<SeedDemoResult> {
    await this.ensureReady();
    const res = await this.worker.call<SeedDemoResult>('seedDemo');
    if (res.seeded && !this.kernels.db.isClosed()) {
      const decks = await this.worker.call<DeckSummary[]>('listDecks');
      const cards = await this.worker.call<CardRow[]>('listCards', { limit: 500 });
      const deckById = new Map(decks.map((d) => [d.id, d]));
      const seenNotes = new Set<string>();
      this.kernels.db.transaction(() => {
        for (const d of decks) {
          if (d.id !== '1') this.syncDeckPointer(d);
        }
        for (const row of cards) {
          if (seenNotes.has(row.note.id)) continue;
          seenNotes.add(row.note.id);
          this.syncNotePointer(row.note, deckById.get(row.note.deckId));
        }
      });
      if (this.lectureHelper.tableCounts().lectures === 0) {
        await this.runLecturesBootstrap();
      }
    }
    return res;
  }

  public async importApkg(input: { filePath: string }): Promise<ImportApkgResult> {
    await this.ensureReady();
    if (!input || typeof input.filePath !== 'string' || !input.filePath.trim()) {
      throw new AnkiBridgeError('invalid', '`filePath` 必填');
    }
    const resolved = path.isAbsolute(input.filePath)
      ? input.filePath
      : path.resolve(this.rootAbs, input.filePath);
    const res = await this.worker.call<ImportApkgResult>('importApkg', { filePath: resolved });
    if (!this.kernels.db.isClosed()) {
      const decks = await this.worker.call<DeckSummary[]>('listDecks');
      const rows = await this.worker.call<CardRow[]>('listCards', { limit: 2000 });
      const deckById = new Map(decks.map((d) => [d.id, d]));
      const seenNotes = new Set<string>();
      this.kernels.db.transaction(() => {
        for (const d of decks) {
          if (d.id !== '1') this.syncDeckPointer(d);
        }
        for (const row of rows) {
          if (seenNotes.has(row.note.id)) continue;
          seenNotes.add(row.note.id);
          this.syncNotePointer(row.note, deckById.get(row.note.deckId));
        }
      });
    }
    return res;
  }

  private resolveSafeExportPath(rawOutPath?: string, deckId?: string): string {
    if (!rawOutPath || !rawOutPath.trim()) {
      const slug = deckId ? `deck-${deckId.replace(/[^a-zA-Z0-9_-]+/g, '_')}` : 'collection';
      return path.join(this.productRoot, `${slug}-${Date.now()}.apkg`);
    }
    const trimmed = rawOutPath.trim();
    if (path.isAbsolute(trimmed)) {
      return path.resolve(trimmed);
    }
    const norm = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = norm.split('/').filter((seg) => seg && seg !== '.');
    if (parts.length === 0 || parts.some((seg) => seg === '..' || seg.includes('\0'))) {
      throw new AnkiBridgeError('invalid', `无效导出相对路径: ${rawOutPath}`);
    }
    const rel = parts.join('/');
    const abs = path.resolve(this.productRoot, rel);
    const rootWithSep = this.productRoot.endsWith(path.sep)
      ? this.productRoot
      : `${this.productRoot}${path.sep}`;
    if (!abs.startsWith(rootWithSep)) {
      throw new AnkiBridgeError('invalid', `导出路径越界 productRoot: ${rawOutPath}`);
    }
    return abs;
  }

  public async exportApkg(input: {
    outPath?: string;
    deckId?: string;
    includeScheduling?: boolean;
    includeMedia?: boolean;
  } = {}): Promise<ExportApkgResult> {
    await this.ensureReady();
    const absOut = this.resolveSafeExportPath(input.outPath, input.deckId);
    return this.worker.call<ExportApkgResult>('exportApkg', {
      outPath: absOut,
      deckId: input.deckId,
      includeScheduling: input.includeScheduling ?? true,
      includeMedia: input.includeMedia ?? false,
    });
  }

  public async optimizeFsrs(input: { deckId?: string; healthCheck?: boolean } = {}): Promise<OptimizeFsrsResult> {
    await this.ensureReady();
    return this.worker.call<OptimizeFsrsResult>('optimizeFsrs', input as Record<string, unknown>);
  }

  public async reload(): Promise<void> {
    await this.ensureReady();
  }
}
