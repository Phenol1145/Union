/**
 * UniEngine - Cards M:N Lecture Kernel (DB Kernel + PointerKernel + Tag Mirror)
 *
 * Strictly zero bare `node:fs` imports.
 * Provides shared SQLite schema, PointerKernel `card.lecture` DAG synchronization,
 * `lecture::<slug>` Anki tag mirroring, and `lecture:` query DSL scope resolution
 * for both `UniCardsStore` and `AnkiNativeStore`.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Lecture } from '@uni/unicards';
import {
  CONTAINS_REL,
  toVaultUri,
  type EngineKernels,
  type PointerNode,
} from '../kernels/index.js';

export const CARD_LECTURE_KIND = 'card.lecture';
export const CARD_LECTURE_DERIVED_FROM_REL = 'DERIVED_FROM';
export const CARDS_LECTURES_BOOTSTRAPPED_META_KEY = 'cards.lectures_bootstrapped';

export function cardLectureAlias(lectureId: string): string {
  return `unianki://lecture/${lectureId}`;
}

export const LECTURES_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS cards_lectures (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    source_pointer TEXT,
    daily_new_limit INTEGER NOT NULL DEFAULT 20,
    daily_review_limit INTEGER NOT NULL DEFAULT 200,
    desired_retention REAL NOT NULL DEFAULT 0.9,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS cards_lecture_notes (
    lecture_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (lecture_id, note_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_cards_lecture_notes_lecture ON cards_lecture_notes(lecture_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cards_lecture_notes_note ON cards_lecture_notes(note_id)`,
];

export class LectureStoreError extends Error {
  public readonly kind: 'not-found' | 'invalid';
  constructor(kind: 'not-found' | 'invalid', message: string) {
    super(message);
    this.name = 'CardsStoreError';
    this.kind = kind;
  }
}

export interface UpsertLectureInput {
  id?: string;
  name: string;
  description?: string;
  sourcePointer?: string;
  dailyNewLimit?: number;
  dailyReviewLimit?: number;
  desiredRetention?: number;
}

export interface DeleteLectureResult {
  id: string;
  deleted: boolean;
  removedLinks: number;
  removedNotes: number;
  removedCards: number;
}

export interface SetNoteLecturesResult {
  noteId: string;
  lectureIds: string[];
  lectureNames: string[];
}

export interface LectureNotesMutationResult {
  lectureId: string;
  count: number;
  noteIds: string[];
}

interface RawLectureRow {
  id: string;
  name: string;
  description: string;
  source_pointer: string | null;
  daily_new_limit: number;
  daily_review_limit: number;
  desired_retention: number;
  created_at: number;
  updated_at: number;
}

function mapLectureRow(row: RawLectureRow): Lecture {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    ...(row.source_pointer ? { sourcePointer: row.source_pointer } : {}),
    dailyNewLimit: Number(row.daily_new_limit ?? 20),
    dailyReviewLimit: Number(row.daily_review_limit ?? 200),
    desiredRetention: Number(row.desired_retention ?? 0.9),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function normalizeLectureName(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new LectureStoreError('invalid', '`name` 必须为非空字符串');
  }
  const segments = raw
    .trim()
    .replace(/\\/g, '::')
    .split('::')
    .map((seg) => seg.trim());
  if (segments.some((seg) => !seg)) {
    throw new LectureStoreError(
      'invalid',
      '讲义名层级段不能为空（应为 Parent::Child 形式，不允许 A::::B / ::A / A::）'
    );
  }
  return segments.join('::');
}

export function lectureSlug(name: string): string {
  const segments = name
    .trim()
    .replace(/\\/g, '::')
    .split('::')
    .map((seg) =>
      seg
        .trim()
        .toLowerCase()
        .replace(/["'`\u0000-\u001f]/g, '')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '')
    )
    .filter(Boolean);
  return segments.join('::');
}

export function lectureTagFor(lecture: Pick<Lecture, 'id' | 'name'>): string {
  const slug = lectureSlug(lecture.name);
  return `lecture::${slug || lecture.id}`;
}

export function mergeNoteLectureTags(
  baseTags: readonly string[],
  lectures: ReadonlyArray<Pick<Lecture, 'id' | 'name'>>
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tag of baseTags) {
    if (typeof tag !== 'string') continue;
    const t = tag.trim();
    if (!t || t.startsWith('lecture::')) continue;
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  for (const lec of lectures) {
    const ltag = lectureTagFor(lec);
    if (!seen.has(ltag)) {
      seen.add(ltag);
      out.push(ltag);
    }
  }
  return out;
}

export class LectureStoreHelper {
  constructor(private readonly kernels: EngineKernels) {}

  public ensureSchema(): void {
    if (this.kernels.db.isClosed()) return;
    for (const sql of LECTURES_SCHEMA_STATEMENTS) {
      this.kernels.db.sqlExec(sql);
    }
  }

  public isClosed(): boolean {
    return this.kernels.db.isClosed();
  }

  public tableCounts(): { lectures: number; links: number } {
    const lRows = this.kernels.db.sqlQuery<{ cnt: number }>('SELECT COUNT(1) AS cnt FROM cards_lectures');
    const nRows = this.kernels.db.sqlQuery<{ cnt: number }>('SELECT COUNT(1) AS cnt FROM cards_lecture_notes');
    return {
      lectures: Number(lRows[0]?.cnt ?? 0),
      links: Number(nRows[0]?.cnt ?? 0),
    };
  }

  public isBootstrapped(): boolean {
    if (this.kernels.db.isClosed()) return true;
    return Boolean(this.kernels.db.getMeta(CARDS_LECTURES_BOOTSTRAPPED_META_KEY));
  }

  public markBootstrapped(meta: Record<string, unknown>): void {
    if (this.kernels.db.isClosed()) return;
    this.kernels.db.setMeta(CARDS_LECTURES_BOOTSTRAPPED_META_KEY, meta);
  }

  public listLecturesRaw(): Lecture[] {
    if (this.kernels.db.isClosed()) return [];
    const rows = this.kernels.db.sqlQuery<RawLectureRow>(
      'SELECT id, name, description, source_pointer, daily_new_limit, daily_review_limit, desired_retention, created_at, updated_at FROM cards_lectures ORDER BY name ASC, created_at ASC'
    );
    return rows.map(mapLectureRow);
  }

  public getLecture(id: string): Lecture | undefined {
    if (this.kernels.db.isClosed()) return undefined;
    const rows = this.kernels.db.sqlQuery<RawLectureRow>(
      'SELECT id, name, description, source_pointer, daily_new_limit, daily_review_limit, desired_retention, created_at, updated_at FROM cards_lectures WHERE id = ?',
      [id]
    );
    return rows.length > 0 ? mapLectureRow(rows[0]) : undefined;
  }

  public getLectureByName(name: string): Lecture | undefined {
    if (this.kernels.db.isClosed()) return undefined;
    const rows = this.kernels.db.sqlQuery<RawLectureRow>(
      'SELECT id, name, description, source_pointer, daily_new_limit, daily_review_limit, desired_retention, created_at, updated_at FROM cards_lectures WHERE name = ?',
      [name]
    );
    return rows.length > 0 ? mapLectureRow(rows[0]) : undefined;
  }

  public getSubtreeLectureIds(lectureId: string): Set<string> {
    const all = this.listLecturesRaw();
    const target = all.find((l) => l.id === lectureId);
    if (!target) return new Set();
    const prefix = `${target.name}::`;
    const ids = new Set<string>();
    for (const lec of all) {
      if (lec.id === target.id || lec.name === target.name || lec.name.startsWith(prefix)) {
        ids.add(lec.id);
      }
    }
    return ids;
  }

  public getNoteIdsForLectureSubtree(lectureId: string): Set<string> | null {
    const subIds = this.getSubtreeLectureIds(lectureId);
    if (subIds.size === 0) return null;
    const idList = Array.from(subIds);
    const placeholders = idList.map(() => '?').join(',');
    const rows = this.kernels.db.sqlQuery<{ note_id: string }>(
      `SELECT DISTINCT note_id FROM cards_lecture_notes WHERE lecture_id IN (${placeholders})`,
      idList
    );
    return new Set(rows.map((r) => r.note_id));
  }

  public getNoteLecturesMap(): Map<string, Lecture[]> {
    const out = new Map<string, Lecture[]>();
    if (this.kernels.db.isClosed()) return out;
    const lectures = this.listLecturesRaw();
    const byId = new Map(lectures.map((l) => [l.id, l]));
    const rows = this.kernels.db.sqlQuery<{ lecture_id: string; note_id: string }>(
      'SELECT lecture_id, note_id FROM cards_lecture_notes ORDER BY added_at ASC, lecture_id ASC'
    );
    for (const row of rows) {
      const lec = byId.get(row.lecture_id);
      if (!lec) continue;
      let list = out.get(row.note_id);
      if (!list) {
        list = [];
        out.set(row.note_id, list);
      }
      list.push(lec);
    }
    return out;
  }

  public getLecturesForNote(noteId: string): Lecture[] {
    if (this.kernels.db.isClosed()) return [];
    const rows = this.kernels.db.sqlQuery<RawLectureRow>(
      `SELECT l.id, l.name, l.description, l.source_pointer, l.daily_new_limit, l.daily_review_limit, l.desired_retention, l.created_at, l.updated_at
       FROM cards_lecture_notes ln
       JOIN cards_lectures l ON l.id = ln.lecture_id
       WHERE ln.note_id = ?
       ORDER BY ln.added_at ASC, l.name ASC`,
      [noteId]
    );
    return rows.map(mapLectureRow);
  }

  public getDirectNoteIds(lectureId: string): string[] {
    if (this.kernels.db.isClosed()) return [];
    const rows = this.kernels.db.sqlQuery<{ note_id: string }>(
      'SELECT note_id FROM cards_lecture_notes WHERE lecture_id = ? ORDER BY added_at ASC',
      [lectureId]
    );
    return rows.map((r) => r.note_id);
  }

  public resolveSourcePointer(raw?: string): PointerNode | null {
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

  public syncLecturePointer(lecture: Lecture): PointerNode {
    const alias = cardLectureAlias(lecture.id);
    const contentHash = sha256(
      JSON.stringify({
        id: lecture.id,
        name: lecture.name,
        description: lecture.description,
        sourcePointer: lecture.sourcePointer ?? null,
      })
    );
    const props: Record<string, unknown> = {
      lectureId: lecture.id,
      name: lecture.name,
      description: lecture.description,
      sourcePointer: lecture.sourcePointer ?? null,
      dailyNewLimit: lecture.dailyNewLimit,
      dailyReviewLimit: lecture.dailyReviewLimit,
      desiredRetention: lecture.desiredRetention,
      createdAt: lecture.createdAt,
      updatedAt: lecture.updatedAt,
    };

    const existing = this.kernels.pointer.resolve(alias);
    const lecNode = existing
      ? (() => {
          const updated = this.kernels.pointer.updateNode(existing.id, {
            kind: CARD_LECTURE_KIND,
            label: lecture.name,
            props,
            replaceProps: true,
            contentHash,
          });
          this.kernels.pointer.bindAlias(updated.id, alias);
          return updated;
        })()
      : this.kernels.pointer.createAtom({
          kind: CARD_LECTURE_KIND,
          label: lecture.name,
          props,
          contentHash,
          alias,
        });

    const targetSource = this.resolveSourcePointer(lecture.sourcePointer);
    const existingDerived = this.kernels.db.sqlQuery<{ id: string; dst_id: string }>(
      'SELECT id, dst_id FROM edges WHERE src_id = ? AND rel_type = ?',
      [lecNode.id, CARD_LECTURE_DERIVED_FROM_REL]
    );
    let alreadyLinked = false;
    for (const edge of existingDerived) {
      if (targetSource && edge.dst_id === targetSource.id) {
        alreadyLinked = true;
      } else {
        this.kernels.db.sqlExec('DELETE FROM edges WHERE id = ?', [edge.id]);
      }
    }
    if (targetSource && targetSource.id !== lecNode.id && !alreadyLinked) {
      this.kernels.pointer.link(lecNode.id, targetSource.id, CARD_LECTURE_DERIVED_FROM_REL, {
        sourcePointer: lecture.sourcePointer,
        lectureId: lecture.id,
      });
    }

    return lecNode;
  }

  public deleteLecturePointer(lectureId: string): void {
    const node = this.kernels.pointer.resolve(cardLectureAlias(lectureId));
    if (node) {
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [node.id]);
    }
  }

  /**
   * Upsert lecture row + PointerNode inside an active DB transaction.
   */
  public upsertLectureDb(input: UpsertLectureInput): {
    lecture: Lecture;
    renamed: boolean;
    memberNoteIds: string[];
  } {
    const name = normalizeLectureName(input?.name);
    const now = Date.now();
    const byId = input.id ? this.getLecture(input.id) : undefined;
    const byName = this.getLectureByName(name);

    if (byId && byName && byId.id !== byName.id) {
      throw new LectureStoreError('invalid', `讲义名称已被占用: ${name}`);
    }

    const existing = byId ?? byName;
    const id = existing?.id ?? (input.id && input.id.trim() ? input.id.trim() : randomUUID());
    const renamed = Boolean(existing && existing.name !== name);

    const description =
      input.description !== undefined
        ? String(input.description)
        : (existing?.description ?? '');

    let sourcePointer: string | undefined;
    if (input.sourcePointer !== undefined) {
      const trimmed = input.sourcePointer.trim();
      sourcePointer = trimmed || undefined;
    } else {
      sourcePointer = existing?.sourcePointer;
    }

    const dailyNewLimit =
      input.dailyNewLimit !== undefined
        ? Math.max(0, Math.floor(input.dailyNewLimit))
        : (existing?.dailyNewLimit ?? 20);
    const dailyReviewLimit =
      input.dailyReviewLimit !== undefined
        ? Math.max(0, Math.floor(input.dailyReviewLimit))
        : (existing?.dailyReviewLimit ?? 200);
    const desiredRetention =
      input.desiredRetention !== undefined
        ? Math.min(0.99, Math.max(0.7, input.desiredRetention))
        : (existing?.desiredRetention ?? 0.9);
    const createdAt = existing?.createdAt ?? now;

    const lecture: Lecture = {
      id,
      name,
      description,
      ...(sourcePointer ? { sourcePointer } : {}),
      dailyNewLimit,
      dailyReviewLimit,
      desiredRetention,
      createdAt,
      updatedAt: now,
    };

    this.kernels.db.sqlExec(
      `INSERT INTO cards_lectures (
         id, name, description, source_pointer, daily_new_limit, daily_review_limit, desired_retention, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         source_pointer = excluded.source_pointer,
         daily_new_limit = excluded.daily_new_limit,
         daily_review_limit = excluded.daily_review_limit,
         desired_retention = excluded.desired_retention,
         updated_at = excluded.updated_at`,
      [
        lecture.id,
        lecture.name,
        lecture.description,
        lecture.sourcePointer ?? null,
        lecture.dailyNewLimit,
        lecture.dailyReviewLimit,
        lecture.desiredRetention,
        lecture.createdAt,
        lecture.updatedAt,
      ]
    );
    this.syncLecturePointer(lecture);

    const memberNoteIds = renamed ? this.getDirectNoteIds(lecture.id) : [];
    return { lecture, renamed, memberNoteIds };
  }

  /**
   * Delete lecture row, lecture-note links, and lecture PointerNode inside an active transaction.
   * Returns affected note IDs split into orphans (0 remaining lectures) and non-orphans.
   */
  public deleteLectureDb(lectureId: string): {
    deleted: boolean;
    removedLinks: number;
    orphanNoteIds: string[];
    survivingNoteIds: string[];
  } {
    const existing = this.getLecture(lectureId);
    if (!existing) {
      return { deleted: false, removedLinks: 0, orphanNoteIds: [], survivingNoteIds: [] };
    }
    const affectedNoteIds = this.getDirectNoteIds(lectureId);
    const delRes = this.kernels.db.sqlExec('DELETE FROM cards_lecture_notes WHERE lecture_id = ?', [
      lectureId,
    ]);
    this.kernels.db.sqlExec('DELETE FROM cards_lectures WHERE id = ?', [lectureId]);
    this.deleteLecturePointer(lectureId);

    const orphanNoteIds: string[] = [];
    const survivingNoteIds: string[] = [];
    for (const nid of affectedNoteIds) {
      const rem = this.kernels.db.sqlQuery<{ cnt: number }>(
        'SELECT COUNT(1) AS cnt FROM cards_lecture_notes WHERE note_id = ?',
        [nid]
      );
      if (Number(rem[0]?.cnt ?? 0) === 0) {
        orphanNoteIds.push(nid);
      } else {
        survivingNoteIds.push(nid);
      }
    }

    return {
      deleted: true,
      removedLinks: Number(delRes.changes),
      orphanNoteIds,
      survivingNoteIds,
    };
  }

  public validateLectureIds(lectureIds: readonly string[]): Lecture[] {
    const out: Lecture[] = [];
    const seen = new Set<string>();
    for (const rawId of lectureIds) {
      if (typeof rawId !== 'string' || !rawId.trim()) {
        throw new LectureStoreError('invalid', '`lectureIds` 元素必须为非空字符串');
      }
      const id = rawId.trim();
      if (seen.has(id)) continue;
      seen.add(id);
      const lec = this.getLecture(id);
      if (!lec) {
        throw new LectureStoreError('invalid', `讲义不存在: ${id}`);
      }
      out.push(lec);
    }
    return out;
  }

  public syncNoteContainsEdges(noteId: string, noteNode: PointerNode | null, lectures: Lecture[]): void {
    if (!noteNode) return;
    // Remove CONTAINS edges from any card.lecture parent no longer assigned
    const existingEdges = this.kernels.db.sqlQuery<{ id: string; src_id: string }>(
      `SELECT e.id, e.src_id
       FROM edges e
       JOIN nodes p ON p.id = e.src_id
       WHERE e.dst_id = ? AND e.rel_type = ? AND p.kind = ?`,
      [noteNode.id, CONTAINS_REL, CARD_LECTURE_KIND]
    );

    const targetLecNodeIds = new Set<string>();
    for (const lec of lectures) {
      const lecNode = this.syncLecturePointer(lec);
      targetLecNodeIds.add(lecNode.id);
      this.kernels.pointer.compose({
        existingId: lecNode.id,
        kind: CARD_LECTURE_KIND,
        label: lecNode.label,
        members: [{ id: noteNode.id, props: { role: 'note', noteId } }],
        replaceMembers: false,
      });
    }

    for (const edge of existingEdges) {
      if (!targetLecNodeIds.has(edge.src_id)) {
        this.kernels.db.sqlExec('DELETE FROM edges WHERE id = ?', [edge.id]);
      }
    }
  }

  public setNoteLecturesDb(
    noteId: string,
    lectureIds: readonly string[],
    noteNode: PointerNode | null
  ): Lecture[] {
    const lectures = this.validateLectureIds(lectureIds);
    const now = Date.now();
    this.kernels.db.sqlExec('DELETE FROM cards_lecture_notes WHERE note_id = ?', [noteId]);
    for (const lec of lectures) {
      this.kernels.db.sqlExec(
        'INSERT INTO cards_lecture_notes (lecture_id, note_id, added_at) VALUES (?, ?, ?)',
        [lec.id, noteId, now]
      );
    }
    this.syncNoteContainsEdges(noteId, noteNode, lectures);
    return lectures;
  }

  public addNotesToLectureDb(
    lectureId: string,
    noteIds: readonly string[],
    resolveNoteNode: (noteId: string) => PointerNode | null
  ): { lecture: Lecture; addedNoteIds: string[] } {
    const lecture = this.getLecture(lectureId);
    if (!lecture) {
      throw new LectureStoreError('not-found', `讲义不存在: ${lectureId}`);
    }
    const lecNode = this.syncLecturePointer(lecture);
    const now = Date.now();
    const addedNoteIds: string[] = [];
    const seen = new Set<string>();
    for (const rawId of noteIds) {
      if (typeof rawId !== 'string' || !rawId.trim()) continue;
      const nid = rawId.trim();
      if (seen.has(nid)) continue;
      seen.add(nid);
      const res = this.kernels.db.sqlExec(
        'INSERT OR IGNORE INTO cards_lecture_notes (lecture_id, note_id, added_at) VALUES (?, ?, ?)',
        [lectureId, nid, now]
      );
      if (Number(res.changes) > 0) {
        addedNoteIds.push(nid);
      }
      const noteNode = resolveNoteNode(nid);
      if (noteNode) {
        this.kernels.pointer.compose({
          existingId: lecNode.id,
          kind: CARD_LECTURE_KIND,
          label: lecNode.label,
          members: [{ id: noteNode.id, props: { role: 'note', noteId: nid } }],
          replaceMembers: false,
        });
      }
    }
    return { lecture, addedNoteIds };
  }

  public removeNotesFromLectureDb(
    lectureId: string,
    noteIds: readonly string[],
    resolveNoteNode: (noteId: string) => PointerNode | null
  ): { lecture: Lecture; removedNoteIds: string[] } {
    const lecture = this.getLecture(lectureId);
    if (!lecture) {
      throw new LectureStoreError('not-found', `讲义不存在: ${lectureId}`);
    }
    const lecNode = this.kernels.pointer.resolve(cardLectureAlias(lectureId));
    const removedNoteIds: string[] = [];
    const seen = new Set<string>();
    for (const rawId of noteIds) {
      if (typeof rawId !== 'string' || !rawId.trim()) continue;
      const nid = rawId.trim();
      if (seen.has(nid)) continue;
      seen.add(nid);
      const res = this.kernels.db.sqlExec(
        'DELETE FROM cards_lecture_notes WHERE lecture_id = ? AND note_id = ?',
        [lectureId, nid]
      );
      if (Number(res.changes) > 0) {
        removedNoteIds.push(nid);
      }
      if (lecNode) {
        const noteNode = resolveNoteNode(nid);
        if (noteNode) {
          this.kernels.db.sqlExec(
            'DELETE FROM edges WHERE src_id = ? AND dst_id = ? AND rel_type = ?',
            [lecNode.id, noteNode.id, CONTAINS_REL]
          );
        }
      }
    }
    return { lecture, removedNoteIds };
  }

  public deleteNotesFromLecturesDb(noteIds: readonly string[]): void {
    if (this.kernels.db.isClosed()) return;
    for (const nid of noteIds) {
      this.kernels.db.sqlExec('DELETE FROM cards_lecture_notes WHERE note_id = ?', [nid]);
    }
  }

  /**
   * Extract `lecture:...` / `-lecture:...` tokens from an Anki query string and resolve matching noteIds.
   */
  public resolveQueryLectureScope(query?: string): {
    remainingQuery: string;
    hasPositiveFilter: boolean;
    allowedNoteIds: Set<string> | null;
    excludedNoteIds: Set<string>;
  } {
    const excludedNoteIds = new Set<string>();
    if (!query || !query.trim()) {
      return {
        remainingQuery: '',
        hasPositiveFilter: false,
        allowedNoteIds: null,
        excludedNoteIds,
      };
    }

    const tokens: string[] = [];
    const re = /-?"[^"]*"|\S+/g;
    for (const m of query.matchAll(re)) {
      if (m[0]) tokens.push(m[0]);
    }

    const kept: string[] = [];
    let allowedNoteIds: Set<string> | null = null;
    let hasPositiveFilter = false;
    const allLectures = this.listLecturesRaw();

    const matchingNoteIdsForValue = (val: string): Set<string> => {
      const matchedLecIds = allLectures
        .filter((l) => val === '' || l.name === val || l.name.startsWith(`${val}::`))
        .map((l) => l.id);
      if (matchedLecIds.length === 0) return new Set<string>();
      const placeholders = matchedLecIds.map(() => '?').join(',');
      const rows = this.kernels.db.sqlQuery<{ note_id: string }>(
        `SELECT DISTINCT note_id FROM cards_lecture_notes WHERE lecture_id IN (${placeholders})`,
        matchedLecIds
      );
      return new Set(rows.map((r) => r.note_id));
    };

    for (const raw of tokens) {
      const m = /^(-?)lecture:"?([^"]*)"?$/i.exec(raw);
      if (!m) {
        kept.push(raw);
        continue;
      }
      const negated = m[1] === '-';
      const val = m[2];
      const matched = matchingNoteIdsForValue(val);
      if (negated) {
        for (const nid of matched) excludedNoteIds.add(nid);
      } else {
        hasPositiveFilter = true;
        if (allowedNoteIds === null) {
          allowedNoteIds = matched;
        } else {
          const next = new Set<string>();
          for (const nid of allowedNoteIds) {
            if (matched.has(nid)) next.add(nid);
          }
          allowedNoteIds = next;
        }
      }
    }

    return {
      remainingQuery: kept.join(' '),
      hasPositiveFilter,
      allowedNoteIds,
      excludedNoteIds,
    };
  }
}
