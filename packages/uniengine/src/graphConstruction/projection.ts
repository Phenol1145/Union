import type { DatabaseSync } from 'node:sqlite';
import { isGraphId, lower, type Signature, type OpenGraph } from '@uni/type-kernel/graph';
import { readPin, type Pin } from '@uni/unidataset/medium';

export type ProjectedSource =
  | { kind: 'input'; id: string; type: string; index: number }
  | { kind: 'node'; id: string; type: string; op: string; args: string[] };

export type ProjectedUse =
  | { kind: 'node'; owner: string; slot: number }
  | { kind: 'output'; slot: number };

// Only the cache uses integer snapshot keys. The full graph pin selects a snapshot,
// including when it has no sources or outputs. Its signature shares the workspace.
const schema = `
CREATE TABLE graph_snapshot (
  snapshot INTEGER PRIMARY KEY,
  workspace TEXT NOT NULL, graph_id TEXT NOT NULL, revision TEXT NOT NULL,
  signature_id TEXT NOT NULL, signature_revision TEXT NOT NULL,
  UNIQUE (workspace, graph_id, revision)
) STRICT;
CREATE TABLE graph_source (
  snapshot INTEGER NOT NULL REFERENCES graph_snapshot ON DELETE CASCADE,
  id TEXT NOT NULL CHECK (id <> ''), type TEXT NOT NULL,
  input_index INTEGER, op TEXT,
  CHECK ((input_index IS NULL) <> (op IS NULL)),
  PRIMARY KEY (snapshot, id)
) STRICT, WITHOUT ROWID;
CREATE INDEX graph_source_type ON graph_source (snapshot, type, id);

-- An empty owner denotes the output interface. lower rejects empty source IDs.
CREATE TABLE graph_slot (
  snapshot INTEGER NOT NULL, owner TEXT NOT NULL, slot INTEGER NOT NULL, source TEXT NOT NULL,
  PRIMARY KEY (snapshot, owner, slot),
  FOREIGN KEY (snapshot, source) REFERENCES graph_source ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE INDEX graph_slot_source ON graph_slot (snapshot, source, owner = '', owner, slot);
`;

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

// SQLite TEXT round trips neither embedded NULs nor lone UTF-16 surrogates.
// Check lookups too: a lossy key could otherwise hit a different valid ID.
function identifier(value: string): string {
  if (!isGraphId(value)) fail('INVALID_ID');
  return value;
}

function key(pin: Pin): string[] {
  const { workspace, id, revision } = readPin(pin);
  return [workspace, id, revision];
}

/**
 * Disposable, caller-owned node:sqlite database. The host supplies complete,
 * authorized snapshots and must authorize each read of the requested pin.
 * signature() returns undefined for a cache miss. Data queries throw NOT_INDEXED.
 */
export class GraphProjection {
  private readonly db: DatabaseSync;
  private readonly sql;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.transaction(() => {
      const tables = db.prepare(`SELECT name FROM main.sqlite_schema
        WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name`).all();
      if (!tables.length) db.exec(schema);
      else if (tables.map(row => row.name).join(',') !== 'graph_slot,graph_snapshot,graph_source') {
        fail('INVALID_PROJECTION_DB');
      }
    });
    this.sql = {
      snapshot: db.prepare(`SELECT snapshot, workspace, signature_id, signature_revision FROM graph_snapshot
        WHERE workspace = ? AND graph_id = ? AND revision = ?`),
      remove: db.prepare('DELETE FROM graph_snapshot WHERE workspace = ? AND graph_id = ? AND revision = ?'),
      create: db.prepare(`INSERT INTO graph_snapshot
        (workspace, graph_id, revision, signature_id, signature_revision) VALUES (?, ?, ?, ?, ?)`),
      addSource: db.prepare('INSERT INTO graph_source (snapshot, id, type, input_index, op) VALUES (?, ?, ?, ?, ?)'),
      addSlot: db.prepare('INSERT INTO graph_slot (snapshot, owner, slot, source) VALUES (?, ?, ?, ?)'),
      source: db.prepare('SELECT type, input_index, op FROM graph_source WHERE snapshot = ? AND id = ?'),
      args: db.prepare('SELECT source FROM graph_slot WHERE snapshot = ? AND owner = ? ORDER BY slot'),
      byType: db.prepare('SELECT id FROM graph_source WHERE snapshot = ? AND type = ? ORDER BY id'),
      uses: db.prepare(`SELECT owner, slot FROM graph_slot WHERE snapshot = ? AND source = ?
        ORDER BY owner = '', owner, slot`),
      outputs: db.prepare(`SELECT p.source, s.type FROM graph_slot p
        JOIN graph_source s ON s.snapshot = p.snapshot AND s.id = p.source
        WHERE p.snapshot = ? AND p.owner = '' ORDER BY p.slot`),
    };
  }

  // A savepoint also works inside a transaction opened by the caller.
  private transaction<T>(run: () => T): T {
    this.db.exec('SAVEPOINT graph_projection');
    try {
      const result = run();
      this.db.exec('RELEASE graph_projection');
      return result;
    } catch (error) {
      // An SQLite error may already have rolled back the entire transaction.
      if (this.db.isTransaction) this.db.exec('ROLLBACK TO graph_projection; RELEASE graph_projection');
      throw error;
    }
  }

  rebuild(pin: Pin, sig: Signature, graph: OpenGraph): void {
    const scope = key(pin);
    lower(sig, graph);
    if (scope[0] !== sig.pin.workspace) fail('WORKSPACE_MISMATCH');
    // lower has resolved every argument, output, operator and type to a declaration.
    const resultTypes = new Map(sig.ops.map(op => [op.id, op.output]));
    this.transaction(() => {
      if (!this.db.prepare('PRAGMA foreign_keys').get()?.foreign_keys) fail('FOREIGN_KEYS_REQUIRED');
      this.sql.remove.run(...scope);
      const { lastInsertRowid: snapshot } = this.sql.create.run(...scope, sig.pin.id, sig.pin.revision);
      for (const [index, input] of graph.inputs.entries()) {
        this.sql.addSource.run(snapshot, input.id, input.type, index, null);
      }
      for (const node of graph.nodes) {
        this.sql.addSource.run(snapshot, node.id, resultTypes.get(node.op)!, null, node.op);
      }
      for (const node of graph.nodes) {
        for (const [slot, source] of node.args.entries()) this.sql.addSlot.run(snapshot, node.id, slot, source);
      }
      for (const [slot, output] of graph.outputs.entries()) this.sql.addSlot.run(snapshot, '', slot, output.source);
    });
  }

  signature(pin: Pin): Pin | undefined {
    const row = this.sql.snapshot.get(...key(pin));
    return row && {
      workspace: row.workspace as string, id: row.signature_id as string, revision: row.signature_revision as string,
    };
  }

  private query<T>(pin: Pin, run: (snapshot: number) => T): T {
    // The coverage check and all data reads see the same committed version.
    return this.transaction(() => {
      const row = this.sql.snapshot.get(...key(pin));
      if (!row) fail('NOT_INDEXED');
      return run(row.snapshot as number);
    });
  }

  read(pin: Pin, id: string): ProjectedSource | undefined {
    return this.query(pin, snapshot => {
      const row = this.sql.source.get(snapshot, identifier(id));
      if (!row) return undefined;
      const type = row.type as string;
      if (row.input_index !== null) return { kind: 'input', id, type, index: row.input_index as number };
      const args = this.sql.args.all(snapshot, id).map(arg => arg.source as string);
      return { kind: 'node', id, type, op: row.op as string, args };
    });
  }

  byType(pin: Pin, type: string): string[] {
    return this.query(pin, snapshot => this.sql.byType.all(snapshot, identifier(type)).map(row => row.id as string));
  }

  uses(pin: Pin, source: string): ProjectedUse[] {
    return this.query(pin, snapshot => this.sql.uses.all(snapshot, identifier(source)).map(row => {
      const slot = row.slot as number;
      return row.owner === '' ? { kind: 'output', slot } : { kind: 'node', owner: row.owner as string, slot };
    }));
  }

  outputs(pin: Pin): { source: string; type: string }[] {
    return this.query(pin, snapshot => this.sql.outputs.all(snapshot).map(row => ({
      source: row.source as string, type: row.type as string,
    })));
  }
}
