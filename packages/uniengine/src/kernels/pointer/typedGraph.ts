import { readMedium, type Medium, type Pin, type Snapshot } from '@uni/unidataset/medium';
import type { IDbKernel } from '../db/index.js';

export interface TypedRevision {
  pin: Pin;
  /** null creates an object. Every update must name the head it was based on. */
  expectedHead: string | null;
  content: Medium | Snapshot['content'];
  /** Ordered, immutable snapshot dependencies, including pins absent from visible fields. */
  dependencies?: readonly Pin[];
  /** Top-level reference fields that own a structural child. Other refs are semantic. */
  contains?: readonly string[];
}

export interface TypedAlias {
  name: string;
  target: Pin;
  generation: number;
}

/** Mutable inputs observed by the host before checking, distinct from immutable refs in content. */
export interface GraphGuard {
  dependencies?: readonly Pin[];
  aliases?: readonly TypedAlias[];
}

type Location = {
  /** Record occurrence IDs and table [row ID, column ID] pairs, from the owner down. */
  path: (string | [string, string])[];
  occurrenceId: string;
  role: string;
  order: number;
};

export type Use = Location & { owner: Pin; relation: 'contains' | 'uses' };
export type FieldNode = Location & { relation: Use['relation'] | null; target: Pin | null };
type ObjectId = Pick<Pin, 'workspace' | 'id'>;
type LocationRow = { path_json: string; occurrence_id: string; role: string; order_index: number };

function location(row: LocationRow): Location {
  return {
    path: JSON.parse(row.path_json), occurrenceId: row.occurrence_id,
    role: row.role, order: row.order_index,
  };
}

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

// node:sqlite converts JS strings to UTF-8 and truncates returned TEXT at NUL.
// Reject lossy identifiers instead of merging distinct objects on write or read.
function identifier(value: string): string {
  if (typeof value !== 'string' || !value.trim() || /[\0\uD800-\uDFFF]/u.test(value)) fail('INVALID_ID');
  return value;
}

function checkPin(pin: Pin, workspace?: string): Pin {
  if (workspace !== undefined && pin.workspace !== workspace) fail('WORKSPACE_MISMATCH');
  return { workspace: identifier(pin.workspace), id: identifier(pin.id), revision: identifier(pin.revision) };
}

function key(pin: Pin): string[] {
  return [pin.workspace, pin.id, pin.revision];
}

function prepare(input: TypedRevision, workspace: string) {
  const pin = checkPin(input.pin, workspace);
  const expectedHead = input.expectedHead === null ? null : identifier(input.expectedHead);
  const content = readMedium(input.content);
  const dependencies = input.dependencies?.map(dep => checkPin(dep, workspace)) ?? [];
  const ownedIds = input.contains ?? [];
  if (!Array.isArray(ownedIds)) fail('INVALID_CONTAINMENT');
  const contains = new Set(ownedIds);
  if (contains.size !== ownedIds.length) fail('INVALID_CONTAINMENT');
  const nodes: FieldNode[] = [];

  function visit(value: Medium, at: Location) {
    const { path, occurrenceId } = at;
    const target = value.kind === 'ref' ? checkPin(value.target, workspace) : null;
    const owned = target && path.length === 1 && typeof path[0] === 'string' && contains.delete(occurrenceId);
    if (path.length || target) {
      nodes.push({ ...at, target, relation: target ? (owned ? 'contains' : 'uses') : null });
    }
    if (value.kind === 'record') {
      for (const field of value.fields) {
        visit(field.input, {
          path: [...path, field.occurrenceId], occurrenceId: identifier(field.occurrenceId),
          role: identifier(field.roleId), order: field.order,
        });
      }
    } else if (value.kind === 'block' && value.block.kind === 'table') {
      const { columns, rows } = value.block;
      for (const row of rows) {
        row.cells.forEach((cell, order) => {
          const column = identifier(columns[order].id);
          visit(cell, { path: [...path, [row.id, column]], occurrenceId: column, role: column, order });
        });
      }
    }
  }
  visit(content, { path: [], occurrenceId: '$', role: '$', order: 0 });
  if (contains.size) fail('INVALID_CONTAINMENT');
  return { pin, expectedHead, json: JSON.stringify(content), nodes, dependencies };
}

type Prepared = ReturnType<typeof prepare>;

/**
 * A persisted revision only points to other persisted revisions (foreign keys).
 * A new cycle must therefore lie entirely in this batch. Check it before taking
 * the write lock, without a recursion or path-length limit.
 */
function checkBatch(batch: Prepared[]) {
  const objects = new Map<string, Prepared>();
  const incoming = new Map<Prepared, number>();
  for (const item of batch) {
    if (objects.has(item.pin.id)) fail('DUPLICATE_OBJECT');
    objects.set(item.pin.id, item);
    incoming.set(item, 0);
  }
  function children(item: Prepared) {
    const children: Prepared[] = [];
    for (const { relation, target } of item.nodes) {
      if (!target || relation !== 'contains') continue;
      const child = objects.get(target.id);
      if (child?.pin.revision === target.revision) children.push(child);
    }
    return children;
  }
  for (const item of batch) {
    for (const child of children(item)) incoming.set(child, incoming.get(child)! + 1);
  }
  const ready = batch.filter(item => !incoming.get(item));
  for (const item of ready) {
    for (const child of children(item)) {
      const remaining = incoming.get(child)! - 1;
      incoming.set(child, remaining);
      if (remaining === 0) ready.push(child);
    }
  }
  if (ready.length !== batch.length) fail('CONTAINMENT_CYCLE');
}

/** Internal graph storage. Workspace authorization and proof checking belong to the host. */
export class TypedGraph {
  constructor(private readonly db: IDbKernel) {}

  head({ workspace, id }: ObjectId): Pin | undefined {
    const row = this.db.sqlQuery<{ revision: string }>(
      'SELECT revision FROM typed_heads WHERE workspace = ? AND object_id = ?',
      [identifier(workspace), identifier(id)],
    )[0];
    return row && { workspace, id, revision: row.revision };
  }

  read(pin: Pin): Medium | undefined {
    const row = this.db.sqlQuery<{ content_json: string }>(
      'SELECT content_json FROM typed_revisions WHERE workspace = ? AND object_id = ? AND revision = ?',
      key(checkPin(pin)),
    )[0];
    return row && readMedium(JSON.parse(row.content_json));
  }

  private exists(pin: Pin): boolean {
    return this.db.sqlQuery(
      'SELECT 1 FROM typed_revisions WHERE workspace = ? AND object_id = ? AND revision = ?', key(pin),
    ).length > 0;
  }

  resolveAlias(workspace: string, name: string): TypedAlias | undefined {
    const row = this.db.sqlQuery<{ id: string; revision: string; generation: number }>(
      'SELECT object_id AS id, revision, generation FROM typed_aliases WHERE workspace = ? AND name = ?',
      [identifier(workspace), identifier(name)],
    )[0];
    return row && { name, target: { workspace, id: row.id, revision: row.revision }, generation: row.generation };
  }

  bindAlias(name: string, pin: Pin): TypedAlias {
    const target = checkPin(pin);
    return this.db.transaction(() => {
      if (!this.exists(target)) fail('MISSING_TARGET');
      this.db.sqlExec(
        `INSERT INTO typed_aliases(workspace, name, generation, object_id, revision) VALUES (?, ?, 1, ?, ?)
         ON CONFLICT(workspace, name) DO UPDATE SET generation = generation + 1,
           object_id = excluded.object_id, revision = excluded.revision`,
        [target.workspace, identifier(name), target.id, target.revision],
      );
      return this.resolveAlias(target.workspace, name)!;
    });
  }

  /** A batch supports mutual references without permitting dangling targets. */
  compose(input: TypedRevision | readonly TypedRevision[], guard: GraphGuard = {}): void {
    const changes = 'pin' in input ? [input] : input;
    if (!changes.length) fail('EMPTY_BATCH');
    const workspace = changes[0].pin.workspace;
    const batch = changes.map(change => prepare(change, workspace));
    checkBatch(batch);
    const dependencies = guard.dependencies?.map(pin => checkPin(pin, workspace)) ?? [];
    const aliases = guard.aliases?.map(({ name, target, generation }) => ({
      name: identifier(name), target: checkPin(target, workspace), generation,
    })) ?? [];

    this.db.transaction(() => {
      for (const pin of dependencies) {
        if (this.head(pin)?.revision !== pin.revision) fail('STALE_DEPENDENCY');
      }
      for (const { name, generation, target } of aliases) {
        const now = this.resolveAlias(workspace, name);
        if (!now || now.generation !== generation ||
            now.target.id !== target.id || now.target.revision !== target.revision) fail('STALE_ALIAS');
      }
      for (const { pin, expectedHead, json } of batch) {
        if ((this.head(pin)?.revision ?? null) !== expectedHead) fail('STALE_HEAD');
        if (this.exists(pin)) fail('REVISION_EXISTS');
        this.db.sqlExec(
          'INSERT INTO typed_revisions(workspace, object_id, revision, content_json) VALUES (?, ?, ?, ?)',
          [...key(pin), json],
        );
      }
      for (const { pin, nodes, dependencies: frozen } of batch) {
        frozen.forEach((target, order) => {
          if (!this.exists(target)) fail('MISSING_TARGET');
          this.db.sqlExec(
            `INSERT INTO typed_dependencies(workspace, owner_id, owner_revision, order_index,
                target_id, target_revision) VALUES (?, ?, ?, ?, ?, ?)`,
            [...key(pin), order, target.id, target.revision],
          );
        });
        for (const { path, occurrenceId, role, order, relation, target } of nodes) {
          if (target && !this.exists(target)) fail('MISSING_TARGET');
          this.db.sqlExec(
            `INSERT INTO typed_occurrences(workspace, owner_id, owner_revision, path_json, occurrence_id,
                role, order_index, relation, target_id, target_revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [...key(pin), JSON.stringify(path), occurrenceId, role, order, relation,
              target?.id ?? null, target?.revision ?? null],
          );
        }
        this.db.sqlExec(
          `INSERT INTO typed_heads(workspace, object_id, revision) VALUES (?, ?, ?)
           ON CONFLICT(workspace, object_id) DO UPDATE SET revision = excluded.revision`,
          key(pin),
        );
      }
    });
  }

  /** Preserve snapshot order and multiplicity, even if several pins have since advanced. */
  dependenciesOf(owner: Pin): Pin[] {
    return this.db.sqlQuery<Pin>(
      `SELECT workspace, target_id AS id, target_revision AS revision FROM typed_dependencies
       WHERE workspace = ? AND owner_id = ? AND owner_revision = ? ORDER BY order_index`,
      key(checkPin(owner)),
    ).map(row => ({ ...row }));
  }

  /** One result per dependent revision, independently of field occurrences. */
  dependentsOf(target: Pin): Pin[] {
    return this.db.sqlQuery<Pin>(
      `SELECT DISTINCT workspace, owner_id AS id, owner_revision AS revision FROM typed_dependencies
       WHERE workspace = ? AND target_id = ? AND target_revision = ? ORDER BY owner_id, owner_revision`,
      key(checkPin(target)),
    ).map(row => ({ ...row }));
  }

  /** Return field positions including inline values and explicit ownership for subsequent edits. */
  fieldsOf(owner: Pin): FieldNode[] {
    const rows = this.db.sqlQuery<LocationRow & {
      target_id: string | null; target_revision: string | null; relation: FieldNode['relation'];
    }>(
      `SELECT target_id, target_revision, path_json, occurrence_id, role, order_index, relation
       FROM typed_occurrences WHERE workspace = ? AND owner_id = ? AND owner_revision = ?
       ORDER BY order_index, path_json`,
      key(checkPin(owner)),
    );
    return rows.map(row => ({
      ...location(row), relation: row.relation,
      target: row.target_id && row.target_revision
        ? { workspace: owner.workspace, id: row.target_id, revision: row.target_revision }
        : null,
    }));
  }

  /** Both containment and semantic edges retain each occurrence, including historical owners. */
  usesOf(ref: Pin): Use[] {
    const rows = this.db.sqlQuery<LocationRow & {
      owner_id: string; owner_revision: string; relation: Use['relation'];
    }>(
      `SELECT owner_id, owner_revision, path_json, occurrence_id, role, order_index, relation
       FROM typed_occurrences WHERE workspace = ? AND target_id = ? AND target_revision = ?
       ORDER BY owner_id, owner_revision, order_index, path_json`,
      key(checkPin(ref)),
    );
    return rows.map(row => ({
      owner: { workspace: ref.workspace, id: row.owner_id, revision: row.owner_revision },
      ...location(row), relation: row.relation,
    }));
  }

  /** Breadth first, including the root. Never recursively expand references into Medium. */
  walk(start: Pin, maxDepth = 16): Pin[] {
    if (!Number.isSafeInteger(maxDepth) || maxDepth < 0 || maxDepth > 64) fail('INVALID_DEPTH');
    const root = checkPin(start);
    if (!this.exists(root)) return [];
    const seen = new Set([JSON.stringify(key(root))]);
    const pending = [{ pin: root, depth: 0 }];
    for (const { pin, depth } of pending) {
      if (depth === maxDepth) continue;
      const targets = this.db.sqlQuery<Pin>(
        `SELECT workspace, target_id AS id, target_revision AS revision FROM typed_occurrences
         WHERE workspace = ? AND owner_id = ? AND owner_revision = ? AND target_id IS NOT NULL
         ORDER BY order_index, path_json`,
        key(pin),
      );
      for (const target of targets) {
        const identity = JSON.stringify(key(target));
        if (seen.has(identity)) continue;
        seen.add(identity);
        pending.push({ pin: { ...target }, depth: depth + 1 });
      }
    }
    return pending.map(item => item.pin);
  }
}
