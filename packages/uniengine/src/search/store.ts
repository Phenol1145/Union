/**
 * UniSearch — SQLite Persistence Store (via DbKernel)
 *
 * Manages three tables inside the shared `DbKernel`:
 * - `search_events`: user & agent query/fetch/clip observation ledger
 * - `search_tabs`: in-editor research browser tabs
 * - `search_bookmarks`: saved research URLs with tags & notes
 *
 * Strictly zero bare `node:fs` and zero bare `fetch`.
 */
import type { SQLInputValue } from 'node:sqlite';
import { generateUlid, type IDbKernel } from '../kernels/index.js';
import type {
  SearchActor,
  SearchBookmarkRecord,
  SearchBookmarksAddInput,
  SearchEventKind,
  SearchEventRecord,
  SearchEventStatus,
  SearchEventsListInput,
  SearchTabMode,
  SearchTabRecord,
  SearchTabsOpenInput,
} from './types.js';

const SEARCH_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS search_events (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  agent_slot_id TEXT,
  session_id TEXT,
  query TEXT,
  url TEXT,
  title TEXT,
  status TEXT NOT NULL,
  result_count INTEGER,
  latency_ms INTEGER,
  summary TEXT,
  payload_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS search_tabs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  url TEXT,
  last_query TEXT,
  mode TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS search_bookmarks (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_search_events_created ON search_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_search_events_actor ON search_events(actor, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_search_events_kind ON search_events(kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_search_events_agent ON search_events(agent_slot_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_search_tabs_updated ON search_tabs(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_search_bookmarks_created ON search_bookmarks(created_at DESC);
`;

interface RawEventRow {
  id: string;
  kind: string;
  actor: string;
  agent_slot_id: string | null;
  session_id: string | null;
  query: string | null;
  url: string | null;
  title: string | null;
  status: string;
  result_count: number | null;
  latency_ms: number | null;
  summary: string | null;
  payload_json: string | null;
  created_at: number;
}

interface RawTabRow {
  id: string;
  title: string;
  url: string | null;
  last_query: string | null;
  mode: string;
  active: number;
  updated_at: number;
}

interface RawBookmarkRow {
  id: string;
  url: string;
  title: string;
  tags_json: string;
  note: string | null;
  created_at: number;
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed payload
  }
  return null;
}

function parseStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    // ignore malformed tags
  }
  return [];
}

function mapEventRow(row: RawEventRow): SearchEventRecord {
  return {
    id: row.id,
    kind: row.kind as SearchEventKind,
    actor: row.actor as SearchActor,
    agentSlotId: row.agent_slot_id,
    sessionId: row.session_id,
    query: row.query,
    url: row.url,
    title: row.title,
    status: row.status as SearchEventStatus,
    resultCount: row.result_count,
    latencyMs: row.latency_ms,
    summary: row.summary,
    payload: parseJsonObject(row.payload_json),
    createdAt: row.created_at,
  };
}

function mapTabRow(row: RawTabRow): SearchTabRecord {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    lastQuery: row.last_query,
    mode: (row.mode === 'reader' ? 'reader' : 'search') as SearchTabMode,
    active: row.active === 1,
    updatedAt: row.updated_at,
  };
}

function mapBookmarkRow(row: RawBookmarkRow): SearchBookmarkRecord {
  return {
    id: row.id,
    url: row.url,
    title: row.title,
    tags: parseStringArray(row.tags_json),
    note: row.note,
    createdAt: row.created_at,
  };
}

export interface CreateSearchEventInput {
  kind: SearchEventKind;
  actor: SearchActor;
  agentSlotId?: string | null;
  sessionId?: string | null;
  query?: string | null;
  url?: string | null;
  title?: string | null;
  status: SearchEventStatus;
  resultCount?: number | null;
  latencyMs?: number | null;
  summary?: string | null;
  payload?: Record<string, unknown> | null;
  createdAt?: number;
}

export interface UpdateSearchEventPatch {
  title?: string | null;
  status?: SearchEventStatus;
  resultCount?: number | null;
  latencyMs?: number | null;
  summary?: string | null;
  payload?: Record<string, unknown> | null;
}

export class SearchStore {
  constructor(private readonly db: IDbKernel) {
    this.ensureSchema();
  }

  private ensureSchema(): void {
    const statements = SEARCH_SCHEMA_SQL.split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    for (const stmt of statements) {
      this.db.sqlExec(stmt);
    }
  }

  public getCounts(): { eventCount: number; tabCount: number; bookmarkCount: number } {
    const e = this.db.sqlQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM search_events')[0];
    const t = this.db.sqlQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM search_tabs')[0];
    const b = this.db.sqlQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM search_bookmarks')[0];
    return {
      eventCount: Number(e?.cnt ?? 0),
      tabCount: Number(t?.cnt ?? 0),
      bookmarkCount: Number(b?.cnt ?? 0),
    };
  }

  // ---------- Events ----------

  public createEvent(input: CreateSearchEventInput): SearchEventRecord {
    const id = `sevt_${generateUlid()}`;
    const createdAt = input.createdAt ?? Date.now();
    const payloadJson = input.payload ? JSON.stringify(input.payload) : null;
    this.db.sqlExec(
      `INSERT INTO search_events (
        id, kind, actor, agent_slot_id, session_id, query, url, title,
        status, result_count, latency_ms, summary, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.kind,
        input.actor,
        input.agentSlotId ?? null,
        input.sessionId ?? null,
        input.query ?? null,
        input.url ?? null,
        input.title ?? null,
        input.status,
        input.resultCount ?? null,
        input.latencyMs ?? null,
        input.summary ?? null,
        payloadJson,
        createdAt,
      ]
    );
    return {
      id,
      kind: input.kind,
      actor: input.actor,
      agentSlotId: input.agentSlotId ?? null,
      sessionId: input.sessionId ?? null,
      query: input.query ?? null,
      url: input.url ?? null,
      title: input.title ?? null,
      status: input.status,
      resultCount: input.resultCount ?? null,
      latencyMs: input.latencyMs ?? null,
      summary: input.summary ?? null,
      payload: input.payload ?? null,
      createdAt,
    };
  }

  public updateEvent(id: string, patch: UpdateSearchEventPatch): SearchEventRecord | null {
    const sets: string[] = [];
    const params: SQLInputValue[] = [];
    if (patch.title !== undefined) {
      sets.push('title = ?');
      params.push(patch.title);
    }
    if (patch.status !== undefined) {
      sets.push('status = ?');
      params.push(patch.status);
    }
    if (patch.resultCount !== undefined) {
      sets.push('result_count = ?');
      params.push(patch.resultCount);
    }
    if (patch.latencyMs !== undefined) {
      sets.push('latency_ms = ?');
      params.push(patch.latencyMs);
    }
    if (patch.summary !== undefined) {
      sets.push('summary = ?');
      params.push(patch.summary);
    }
    if (patch.payload !== undefined) {
      sets.push('payload_json = ?');
      params.push(patch.payload ? JSON.stringify(patch.payload) : null);
    }
    if (sets.length > 0) {
      params.push(id);
      this.db.sqlExec(`UPDATE search_events SET ${sets.join(', ')} WHERE id = ?`, params);
    }
    return this.getEvent(id);
  }

  public getEvent(id: string): SearchEventRecord | null {
    const rows = this.db.sqlQuery<RawEventRow>(
      'SELECT * FROM search_events WHERE id = ? LIMIT 1',
      [id]
    );
    return rows.length > 0 ? mapEventRow(rows[0]) : null;
  }

  public listEvents(input: SearchEventsListInput = {}): SearchEventRecord[] {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (input.actor) {
      where.push('actor = ?');
      params.push(input.actor);
    }
    if (input.agentSlotId) {
      where.push('agent_slot_id = ?');
      params.push(input.agentSlotId);
    }
    if (input.kind) {
      where.push('kind = ?');
      params.push(input.kind);
    }
    const limit = Math.min(Math.max(Math.floor(input.limit ?? 50), 1), 500);
    params.push(limit);
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db.sqlQuery<RawEventRow>(
      `SELECT * FROM search_events ${clause} ORDER BY created_at DESC, id DESC LIMIT ?`,
      params
    );
    return rows.map(mapEventRow);
  }

  public clearEvents(): number {
    const res = this.db.sqlExec('DELETE FROM search_events');
    return Number(res.changes ?? 0);
  }

  // ---------- Tabs ----------

  public listTabs(): SearchTabRecord[] {
    const rows = this.db.sqlQuery<RawTabRow>(
      'SELECT * FROM search_tabs ORDER BY active DESC, updated_at DESC, id DESC'
    );
    return rows.map(mapTabRow);
  }

  public openTab(input: SearchTabsOpenInput = {}): SearchTabRecord {
    const id = `stab_${generateUlid()}`;
    const now = Date.now();
    const url = input.url?.trim() || null;
    const lastQuery = input.query?.trim() || null;
    const mode: SearchTabMode = input.mode ?? (url ? 'reader' : 'search');
    const title =
      input.title?.trim() ||
      (lastQuery ? `Search: ${lastQuery}` : url ? url : 'New Research Tab');

    this.db.transaction(() => {
      this.db.sqlExec('UPDATE search_tabs SET active = 0 WHERE active = 1');
      this.db.sqlExec(
        `INSERT INTO search_tabs (id, title, url, last_query, mode, active, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
        [id, title, url, lastQuery, mode, now]
      );
    });

    return {
      id,
      title,
      url,
      lastQuery,
      mode,
      active: true,
      updatedAt: now,
    };
  }

  public closeTab(id: string): boolean {
    return this.db.transaction(() => {
      const existing = this.db.sqlQuery<RawTabRow>(
        'SELECT * FROM search_tabs WHERE id = ? LIMIT 1',
        [id]
      );
      if (existing.length === 0) return false;
      const wasActive = existing[0].active === 1;
      const res = this.db.sqlExec('DELETE FROM search_tabs WHERE id = ?', [id]);
      if (wasActive) {
        const next = this.db.sqlQuery<{ id: string }>(
          'SELECT id FROM search_tabs ORDER BY updated_at DESC LIMIT 1'
        );
        if (next.length > 0) {
          this.db.sqlExec('UPDATE search_tabs SET active = 1 WHERE id = ?', [next[0].id]);
        }
      }
      return Number(res.changes ?? 0) > 0;
    });
  }

  // ---------- Bookmarks ----------

  public listBookmarks(): SearchBookmarkRecord[] {
    const rows = this.db.sqlQuery<RawBookmarkRow>(
      'SELECT * FROM search_bookmarks ORDER BY created_at DESC, id DESC'
    );
    return rows.map(mapBookmarkRow);
  }

  public addBookmark(input: SearchBookmarksAddInput): SearchBookmarkRecord {
    const id = `sbmk_${generateUlid()}`;
    const now = Date.now();
    const tags = Array.from(
      new Set(
        (input.tags ?? [])
          .map((t) => t.trim())
          .filter((t) => t.length > 0)
      )
    );
    const note = input.note?.trim() || null;
    this.db.sqlExec(
      `INSERT INTO search_bookmarks (id, url, title, tags_json, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, input.url, input.title, JSON.stringify(tags), note, now]
    );
    return {
      id,
      url: input.url,
      title: input.title,
      tags,
      note,
      createdAt: now,
    };
  }

  public deleteBookmark(id: string): boolean {
    const res = this.db.sqlExec('DELETE FROM search_bookmarks WHERE id = ?', [id]);
    return Number(res.changes ?? 0) > 0;
  }
}
