import type {
  Block, Medium, MediumErrorCode, MediumPath, MediumSelection, Origin, Pin, Scalar, Snapshot,
} from './types.js';

export * from './types.js';

/** Only schema keys and array offsets cross the diagnostic boundary. */
export class MediumError extends TypeError {
  readonly code: MediumErrorCode;
  readonly path: MediumPath;

  constructor(code: MediumErrorCode, path: MediumPath) {
    super(code + ' at $' + path.map(part => typeof part === 'number' ? '[' + part + ']' : '.' + part).join(''));
    this.name = 'MediumError';
    this.code = code;
    this.path = path;
  }
}

type Obj = Record<string, unknown>;
type Reader<T> = (raw: unknown, path: MediumPath) => T;

function fail(path: MediumPath, code: MediumErrorCode = 'INVALID_SHAPE'): never {
  throw new MediumError(code, path);
}

// Read only plain JSON data. Never evaluate a getter while deciding which branch to take.
function object(raw: unknown, path: MediumPath): Obj {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(path);
  const proto = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) fail(path);
  for (const key of Reflect.ownKeys(raw)) {
    const descriptor = Object.getOwnPropertyDescriptor(raw, key)!;
    if (typeof key !== 'string' || !descriptor.enumerable || !('value' in descriptor)) fail(path);
  }
  return raw as Obj;
}

function exact(obj: Obj, path: MediumPath, ...keys: string[]) {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) fail([...path, key]);
  }
  if (Object.keys(obj).length !== keys.length) fail(path);
}

function list<T>(raw: unknown, path: MediumPath, read: Reader<T>): T[] {
  if (!Array.isArray(raw) || Reflect.ownKeys(raw).length !== raw.length + 1) fail(path);
  const result: T[] = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = Object.getOwnPropertyDescriptor(raw, i);
    if (!entry?.enumerable || !('value' in entry)) fail([...path, i]);
    result.push(read(entry.value, [...path, i]));
  }
  return result;
}

function unique<T extends string | number>(values: T[], path: MediumPath, key?: string) {
  const seen = new Set<T>();
  values.forEach((value, index) => {
    if (seen.has(value)) fail(key ? [...path, index, key] : [...path, index], 'DUPLICATE_ID');
    seen.add(value);
  });
}

function id(raw: unknown, path: MediumPath): string {
  // SQLite TEXT stops at NUL. Lone surrogates can collapse to the same UTF-8 replacement character.
  if (typeof raw !== 'string' || !raw.trim() || /[\0\uD800-\uDFFF]/u.test(raw)) fail(path, 'INVALID_VALUE');
  return raw;
}

function index(raw: unknown, path: MediumPath, min = 1): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < min) fail(path, 'INVALID_RANGE');
  return raw;
}

function pin(raw: unknown, path: MediumPath): Pin {
  const p = object(raw, path);
  exact(p, path, 'workspace', 'id', 'revision');
  return {
    workspace: id(p.workspace, [...path, 'workspace']),
    id: id(p.id, [...path, 'id']),
    revision: id(p.revision, [...path, 'revision']),
  };
}

function selection(raw: unknown, path: MediumPath): MediumSelection {
  const s = object(raw, path);
  switch (s.kind) {
    case 'object':
      exact(s, path, 'kind');
      return { kind: s.kind };
    case 'lines': {
      exact(s, path, 'kind', 'start', 'end');
      const start = index(s.start, [...path, 'start']);
      return { kind: s.kind, start, end: index(s.end, [...path, 'end'], start) };
    }
    case 'cells': {
      exact(s, path, 'kind', 'rows', 'columns');
      const axis = (key: 'rows' | 'columns') => {
        const at = [...path, key];
        const ids = list(s[key], at, id);
        if (!ids.length) fail(at, 'INVALID_RANGE');
        unique(ids, at);
        return ids;
      };
      return { kind: s.kind, rows: axis('rows'), columns: axis('columns') };
    }
    default: return fail([...path, 'kind'], 'UNKNOWN_KIND');
  }
}

function calendarDay(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s.startsWith('0000')) return false;
  const date = new Date(s + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === s;
}

function scalar({ type, value }: Obj, path: MediumPath): Scalar {
  switch (type) {
    case 'text': if (typeof value === 'string') return { type, value }; break;
    case 'boolean': if (typeof value === 'boolean') return { type, value }; break;
    case 'null': if (value === null) return { type, value }; break;
    case 'integer': if (typeof value === 'number' && Number.isSafeInteger(value)) return { type, value }; break;
    case 'number': if (typeof value === 'number' && Number.isFinite(value)) return { type, value }; break;
    case 'date': if (typeof value === 'string' && calendarDay(value)) return { type, value }; break;
    default: return fail([...path, 'type'], 'INVALID_VALUE');
  }
  return fail([...path, 'value'], 'INVALID_VALUE');
}

function block(raw: unknown, path: MediumPath, nested: Reader<Medium>): Block {
  const b = object(raw, path);
  if (b.kind === 'code') {
    const numbered = Object.prototype.hasOwnProperty.call(b, 'firstLine');
    exact(b, path, 'kind', 'language', 'source', ...(numbered ? ['firstLine'] : []));
    if (typeof b.source !== 'string') fail([...path, 'source'], 'INVALID_VALUE');
    return {
      kind: b.kind, language: id(b.language, [...path, 'language']), source: b.source,
      ...(numbered ? { firstLine: index(b.firstLine, [...path, 'firstLine']) } : {}),
    };
  }
  if (b.kind !== 'table') fail([...path, 'kind'], 'UNKNOWN_KIND');
  exact(b, path, 'kind', 'columns', 'rows');
  const columns = list(b.columns, [...path, 'columns'], (rawColumn, at) => {
    const c = object(rawColumn, at);
    exact(c, at, 'id', 'label', 'schema');
    if (typeof c.label !== 'string') fail([...at, 'label'], 'INVALID_VALUE');
    return { id: id(c.id, [...at, 'id']), label: c.label, schema: pin(c.schema, [...at, 'schema']) };
  });
  unique(columns.map(c => c.id), [...path, 'columns'], 'id');
  const rows = list(b.rows, [...path, 'rows'], (rawRow, at) => {
    const r = object(rawRow, at);
    exact(r, at, 'id', 'cells');
    if (!Array.isArray(r.cells) || r.cells.length !== columns.length) fail([...at, 'cells']);
    return { id: id(r.id, [...at, 'id']), cells: list(r.cells, [...at, 'cells'], nested) };
  });
  unique(rows.map(r => r.id), [...path, 'rows'], 'id');
  return { kind: b.kind, columns, rows };
}

function medium(raw: unknown, path: MediumPath, concrete: boolean, depth: number): Medium {
  // Bound recursive wire data. Graph cycles are represented as explicit references.
  if (depth > 64) fail(path, 'TOO_DEEP');
  const m = object(raw, path);
  if (m.v !== 1) fail([...path, 'v'], 'UNSUPPORTED_VERSION');
  const nested: Reader<Medium> = (child, at) => medium(child, at, concrete, depth + 1);
  switch (m.kind) {
    case 'value':
      exact(m, path, 'v', 'kind', 'type', 'value');
      return { v: 1, kind: m.kind, ...scalar(m, path) };
    case 'ref':
      exact(m, path, 'v', 'kind', 'target', 'selection');
      if (concrete) fail(path, 'UNRESOLVED');
      return {
        v: 1, kind: m.kind, target: pin(m.target, [...path, 'target']),
        selection: selection(m.selection, [...path, 'selection']),
      };
    case 'hole':
      exact(m, path, 'v', 'kind', 'expected', 'path');
      if (concrete) fail(path, 'UNRESOLVED');
      return {
        v: 1, kind: m.kind, expected: pin(m.expected, [...path, 'expected']),
        path: list(m.path, [...path, 'path'], id),
      };
    case 'record': {
      exact(m, path, 'v', 'kind', 'schema', 'fields');
      const schema = pin(m.schema, [...path, 'schema']);
      const fields = list(m.fields, [...path, 'fields'], (item, at) => {
        const f = object(item, at);
        exact(f, at, 'occurrenceId', 'roleId', 'order', 'input');
        return {
          occurrenceId: id(f.occurrenceId, [...at, 'occurrenceId']),
          roleId: id(f.roleId, [...at, 'roleId']),
          order: index(f.order, [...at, 'order'], 0),
          input: nested(f.input, [...at, 'input']),
        };
      });
      unique(fields.map(f => f.occurrenceId), [...path, 'fields'], 'occurrenceId');
      unique(fields.map(f => f.order), [...path, 'fields'], 'order');
      return { v: 1, kind: m.kind, schema, fields };
    }
    case 'block':
      exact(m, path, 'v', 'kind', 'block');
      return { v: 1, kind: m.kind, block: block(m.block, [...path, 'block'], nested) };
    default: return fail([...path, 'kind'], 'UNKNOWN_KIND');
  }
}

/** Decode one closed, versioned value or draft. No lookup, permissions or domain inference. */
export function readMedium(input: unknown): Medium {
  return medium(input, [], false, 0);
}

/** Validate a detached workspace, identity and immutable revision at a host boundary. */
export function readPin(raw: unknown): Pin {
  return pin(raw, []);
}

export function readOrigin(raw: unknown): Origin {
  const o = object(raw, ['origin']);
  const selected = selection(o.selection, ['origin', 'selection']);
  if (Object.prototype.hasOwnProperty.call(o, 'target')) {
    exact(o, ['origin'], 'target', 'selection');
    return { target: pin(o.target, ['origin', 'target']), selection: selected };
  }
  exact(o, ['origin'], 'artifactDigest', 'selection');
  return { artifactDigest: id(o.artifactDigest, ['origin', 'artifactDigest']), selection: selected };
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Detach before freezing. References must already have been materialized by the host. */
export function readSnapshot(input: unknown): Snapshot {
  const s = object(input, []);
  exact(s, [], 'content', 'schema', 'dependencies', 'origin');
  const schema = pin(s.schema, ['schema']);
  const content = medium(s.content, ['content'], true, 0);
  const source = readOrigin(s.origin);
  const dependencies = list(s.dependencies, ['dependencies'], pin);
  if (content.kind === 'record') {
    const declared = content.schema;
    if (declared.workspace !== schema.workspace || declared.id !== schema.id || declared.revision !== schema.revision) {
      fail(['content', 'schema'], 'SCHEMA_MISMATCH');
    }
  }
  // Check only what is knowable from the envelope. Source bounds and ACLs belong to the host.
  if (source.selection.kind === 'cells' && content.kind === 'block' && content.block.kind === 'table') {
    for (const axis of ['rows', 'columns'] as const) {
      const ids = source.selection[axis];
      const items = content.block[axis];
      if (items.length !== ids.length || items.some((item, i) => item.id !== ids[i])) {
        fail(['content', 'block', axis], 'SELECTION_MISMATCH');
      }
    }
  }
  return freeze({ content, schema, dependencies, origin: source });
}
