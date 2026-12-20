/**
 * DB Kernel — 双范式嵌入式存储与检索内核（SQL + openCypher 子集）
 *
 * 底层基于 Node 24 原生 `node:sqlite`（DatabaseSync），零外部原生 addon 依赖：
 * - 持久化路径自动启用 WAL，所有模式强制开启 foreign_keys = ON
 * - 核心表：nodes / edges / pointer_aliases / kv_meta
 * - 统一提供关系型 SQL（sqlQuery / sqlExec / transaction）与图模式 Cypher（cypher）
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import {
  compileCypher,
  materializeCypherRows,
} from './cypher.js';
import type {
  CompiledCypher,
  CypherColumnKind,
  CypherColumnSpec,
  CypherEdgeValue,
  CypherNodeValue,
} from './cypher.js';

export { compileCypher, materializeCypherRows };
export type {
  CompiledCypher,
  CypherColumnKind,
  CypherColumnSpec,
  CypherEdgeValue,
  CypherNodeValue,
};

export type SqlParams = SQLInputValue[] | Record<string, SQLInputValue>;

export interface SqlExecResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

export interface DbKernelOptions {
  /** SQLite 文件路径或 ':memory:'（默认 ':memory:'） */
  path?: string;
}

export interface IDbKernel {
  readonly dbPath: string;
  sqlQuery<T = Record<string, unknown>>(sql: string, params?: SqlParams): T[];
  sqlExec(sql: string, params?: SqlParams): SqlExecResult;
  transaction<T>(fn: () => T): T;
  cypher<T = Record<string, unknown>>(query: string, params?: Record<string, unknown>): T[];
  getMeta<T = unknown>(key: string): T | undefined;
  setMeta(key: string, value: unknown): void;
  close(): void;
  isClosed(): boolean;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  props_json TEXT NOT NULL,
  content_hash TEXT,
  canonical_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS edges (
  id TEXT PRIMARY KEY,
  src_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  dst_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  rel_type TEXT NOT NULL,
  order_index INTEGER,
  props_json TEXT NOT NULL,
  scope_pointer_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pointer_aliases (
  alias_uri TEXT PRIMARY KEY,
  pointer_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  updated_at INTEGER NOT NULL
);

-- Typed revisions are append-only. Legacy pointer updates cannot rewrite them.
CREATE TABLE IF NOT EXISTS typed_revisions (
  workspace TEXT NOT NULL,
  object_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  content_json TEXT NOT NULL,
  PRIMARY KEY (workspace, object_id, revision)
);

CREATE TABLE IF NOT EXISTS typed_heads (
  workspace TEXT NOT NULL,
  object_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  PRIMARY KEY (workspace, object_id),
  FOREIGN KEY (workspace, object_id, revision) REFERENCES typed_revisions
);

CREATE TABLE IF NOT EXISTS typed_aliases (
  workspace TEXT NOT NULL,
  name TEXT NOT NULL,
  generation INTEGER NOT NULL,
  object_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  PRIMARY KEY (workspace, name),
  FOREIGN KEY (workspace, object_id, revision) REFERENCES typed_revisions
);

-- One field node per owner revision and stable path, including non-reference values.
CREATE TABLE IF NOT EXISTS typed_occurrences (
  workspace TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  owner_revision TEXT NOT NULL,
  path_json TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  role TEXT NOT NULL,
  order_index INTEGER NOT NULL,
  relation TEXT CHECK (relation IN ('contains', 'uses')),
  target_id TEXT,
  target_revision TEXT,
  PRIMARY KEY (workspace, owner_id, owner_revision, path_json),
  FOREIGN KEY (workspace, owner_id, owner_revision) REFERENCES typed_revisions,
  FOREIGN KEY (workspace, target_id, target_revision) REFERENCES typed_revisions
);
CREATE INDEX IF NOT EXISTS idx_typed_target ON typed_occurrences(workspace, target_id, target_revision)
  WHERE target_id IS NOT NULL;

-- A frozen snapshot can depend on revisions that do not appear in its visible fields.
CREATE TABLE IF NOT EXISTS typed_dependencies (
  workspace TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  owner_revision TEXT NOT NULL,
  order_index INTEGER NOT NULL,
  target_id TEXT NOT NULL,
  target_revision TEXT NOT NULL,
  PRIMARY KEY (workspace, owner_id, owner_revision, order_index),
  FOREIGN KEY (workspace, owner_id, owner_revision) REFERENCES typed_revisions,
  FOREIGN KEY (workspace, target_id, target_revision) REFERENCES typed_revisions
);
CREATE INDEX IF NOT EXISTS idx_typed_dependency ON typed_dependencies(workspace, target_id, target_revision);

CREATE TABLE IF NOT EXISTS kv_meta (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS unidit_bindings (
  id TEXT PRIMARY KEY,
  pointer_id TEXT NOT NULL,
  src_pointer_id TEXT NOT NULL,
  src_kind TEXT NOT NULL,
  dst_file_pointer_id TEXT NOT NULL,
  dst_syntax TEXT NOT NULL,
  anchor_mode TEXT NOT NULL,
  anchor_spec_json TEXT NOT NULL,
  projection TEXT NOT NULL,
  projection_params_json TEXT NOT NULL,
  policy TEXT NOT NULL,
  status TEXT NOT NULL,
  src_canonical_hash TEXT NOT NULL,
  dst_canonical_hash TEXT,
  snapshot_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS unidit_snapshots (
  id TEXT PRIMARY KEY,
  binding_id TEXT NOT NULL,
  canonical_hash TEXT NOT NULL,
  canonical_json TEXT NOT NULL,
  rendered_text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS unidit_shelf (
  id TEXT PRIMARY KEY,
  tier TEXT NOT NULL DEFAULT 'current',
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  pointer_id TEXT,
  doc_id TEXT,
  doc_name TEXT,
  node_id TEXT,
  rel_path TEXT,
  scope TEXT NOT NULL DEFAULT 'node',
  node_count INTEGER,
  preview_text TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nodes_kind ON nodes(kind);
CREATE INDEX IF NOT EXISTS idx_nodes_content_hash ON nodes(content_hash);
CREATE INDEX IF NOT EXISTS idx_edges_src_rel ON edges(src_id, rel_type, order_index);
CREATE INDEX IF NOT EXISTS idx_edges_dst_rel ON edges(dst_id, rel_type);
CREATE INDEX IF NOT EXISTS idx_edges_scope ON edges(scope_pointer_id);
CREATE INDEX IF NOT EXISTS idx_aliases_pointer ON pointer_aliases(pointer_id);
CREATE INDEX IF NOT EXISTS idx_unidit_bindings_src ON unidit_bindings(src_pointer_id);
CREATE INDEX IF NOT EXISTS idx_unidit_bindings_dst ON unidit_bindings(dst_file_pointer_id);
CREATE INDEX IF NOT EXISTS idx_unidit_bindings_status ON unidit_bindings(status);
CREATE INDEX IF NOT EXISTS idx_unidit_snapshots_binding ON unidit_snapshots(binding_id);
CREATE INDEX IF NOT EXISTS idx_unidit_shelf_tier ON unidit_shelf(tier, updated_at DESC);
`;

export class DbKernel implements IDbKernel {
  public readonly dbPath: string;
  private readonly db: DatabaseSync;
  private closed = false;
  private txDepth = 0;

  constructor(options: DbKernelOptions = {}) {
    this.dbPath = options.path ?? ':memory:';
    const isMemory = this.dbPath === ':memory:' || this.dbPath.startsWith('file::memory:');
    if (!isMemory) {
      const dir = path.dirname(path.resolve(this.dbPath));
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    if (!isMemory) {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA busy_timeout = 5000;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA_SQL);
    // 幂等迁移：存量旧库若缺少 canonical_hash 列，先补列再建索引
    const nodeColumns = this.db.prepare('PRAGMA table_info(nodes);').all() as Array<{ name?: string }>;
    if (!nodeColumns.some((col) => col.name === 'canonical_hash')) {
      this.db.exec('ALTER TABLE nodes ADD COLUMN canonical_hash TEXT;');
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_nodes_canonical_hash ON nodes(canonical_hash);');
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('DbKernel 已关闭，无法执行操作');
    }
  }

  public sqlQuery<T = Record<string, unknown>>(sql: string, params?: SqlParams): T[] {
    this.assertOpen();
    const stmt = this.db.prepare(sql);
    let rows: unknown[];
    if (params === undefined) {
      rows = stmt.all();
    } else if (Array.isArray(params)) {
      rows = stmt.all(...params);
    } else {
      rows = stmt.all(params);
    }
    return rows as T[];
  }

  public sqlExec(sql: string, params?: SqlParams): SqlExecResult {
    this.assertOpen();
    const stmt = this.db.prepare(sql);
    let res: { changes: number | bigint; lastInsertRowid: number | bigint };
    if (params === undefined) {
      res = stmt.run();
    } else if (Array.isArray(params)) {
      res = stmt.run(...params);
    } else {
      res = stmt.run(params);
    }
    return {
      changes: res.changes,
      lastInsertRowid: res.lastInsertRowid,
    };
  }

  public transaction<T>(fn: () => T): T {
    this.assertOpen();
    const depth = this.txDepth;
    const savepointName = `sp_uni_${depth}`;
    if (depth === 0) {
      this.db.exec('BEGIN IMMEDIATE;');
    } else {
      this.db.exec(`SAVEPOINT ${savepointName};`);
    }
    this.txDepth += 1;
    try {
      const result = fn();
      if (depth === 0) {
        this.db.exec('COMMIT;');
      } else {
        this.db.exec(`RELEASE SAVEPOINT ${savepointName};`);
      }
      return result;
    } catch (err) {
      try {
        if (depth === 0) {
          this.db.exec('ROLLBACK;');
        } else {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${savepointName};`);
          this.db.exec(`RELEASE SAVEPOINT ${savepointName};`);
        }
      } catch {
        // 忽略回滚次生错误，保留原始异常
      }
      throw err;
    } finally {
      // A failed COMMIT or RELEASE enters catch too. Restore the depth exactly once.
      this.txDepth = depth;
    }
  }

  public cypher<T = Record<string, unknown>>(
    query: string,
    params: Record<string, unknown> = {}
  ): T[] {
    this.assertOpen();
    const compiled = compileCypher(query, params);
    const rawRows = this.sqlQuery<Record<string, unknown>>(compiled.sql, compiled.bindValues);
    return materializeCypherRows<T>(rawRows, compiled.columns);
  }

  public getMeta<T = unknown>(key: string): T | undefined {
    const rows = this.sqlQuery<{ value_json: string }>(
      'SELECT value_json FROM kv_meta WHERE key = ?',
      [key]
    );
    if (rows.length === 0) return undefined;
    try {
      return JSON.parse(rows[0].value_json) as T;
    } catch {
      return undefined;
    }
  }

  public setMeta(key: string, value: unknown): void {
    const now = Date.now();
    this.sqlExec(
      `INSERT INTO kv_meta (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      [key, JSON.stringify(value ?? null), now]
    );
  }

  public close(): void {
    if (!this.closed) {
      this.db.close();
      this.closed = true;
    }
  }

  public isClosed(): boolean {
    return this.closed;
  }
}
