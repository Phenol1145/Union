import type { MindMapNode, NodeData, NodeStyle, TableCellType } from '@uni/unimap-engine';
import { basic, parseBasic, readMedium, type BasicType, type Medium, type Pin } from '@uni/unidataset/medium';

const dataFields = {
  typeId: 'text', note: 'text', hyperlink: 'text', image: 'text', imageWidth: 'number',
  imageAspectRatio: 'number', icon: 'text', priority: 'number', progress: 'number',
} as const;
const styleFields = {
  background: 'text', color: 'text', fontSize: 'number', fontWeight: 'text', shape: 'text',
  borderColor: 'text', borderWidth: 'number',
} as const;
const contentKeys = [...Object.keys(dataFields), 'valueType', 'tags', 'code', 'math', 'table'] as (keyof NodeData)[];
const derivedKeys = [
  'pointerRef', 'query', 'tableView', 'graphView', 'codeView', 'excerptView', 'excerpt', 'codeBlock', 'codeFence',
] as const;

function invalid(): never {
  throw new TypeError('无效或不支持的共享节点内容');
}

// These two directives interpolate their parameters verbatim. Preserve nested
// functions such as var(--accent, rgb(...)) without permitting a new directive.
function checkDirective(raw: string): void {
  if (typeof raw !== 'string' || /[";\x00-\x1f\x7f]/.test(raw)) invalid();
  let depth = 0;
  for (const ch of raw) {
    if (ch === '(') depth++;
    if (ch === ')' && --depth < 0) invalid();
  }
  if (depth) invalid();
}

function plain(input: unknown, keys?: string[]): void {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) invalid();
  for (const key of Reflect.ownKeys(input)) {
    const d = Object.getOwnPropertyDescriptor(input, key)!;
    if (typeof key !== 'string' || !d.enumerable || !('value' in d) ||
        ['__proto__', 'constructor', 'prototype'].includes(key) || (keys && !keys.includes(key))) invalid();
  }
}

function list<T>(items: T[], length?: number): T[] {
  if (!Array.isArray(items) || (length !== undefined && items.length !== length) ||
      Reflect.ownKeys(items).length !== items.length + 1) invalid();
  for (let i = 0; i < items.length; ++i) {
    const d = Object.getOwnPropertyDescriptor(items, i);
    if (!d?.enumerable || !('value' in d)) invalid();
  }
  return items;
}

function localData(node: MindMapNode): NodeData {
  plain(node);
  const data = node.data === undefined ? {} : node.data;
  plain(data);
  if (data.nodeKind === 'edge-type' || derivedKeys.some(key => data[key] !== undefined)) invalid();
  return data;
}

const schema = (workspace: string, name: string): Pin => ({ workspace, id: 'unimap.shared.' + name, revision: '1' });
const value = (type: BasicType, raw: unknown): Medium => ({ v: 1, kind: 'value', ...basic(type, raw) });
const text = (raw: string) => value('text', raw);
const code = (language: string, source: string): Medium =>
  ({ v: 1, kind: 'block', block: { kind: 'code', language, source } });

function record(workspace: string, name: string, items: Record<string, Medium>): Medium {
  return {
    v: 1, kind: 'record', schema: schema(workspace, name),
    fields: Object.entries(items).map(([roleId, input], order) => ({ occurrenceId: roleId, roleId, order, input })),
  };
}

// Emit optional properties in schema order, independent of the source JSON key order.
function scalars<T extends object>(input: T, fields: Partial<Record<keyof T, BasicType>>): Record<string, Medium> {
  const result: Record<string, Medium> = {};
  for (const key of Object.keys(fields) as (keyof T & string)[]) {
    if (input[key] !== undefined) result[key] = value(fields[key]!, input[key]);
  }
  return result;
}

function tableBlock(workspace: string, table: NonNullable<NodeData['table']>): Medium {
  plain(table, ['header', 'rows', 'cellTypes']);
  const header = list(table.header);
  const rows = list(table.rows);
  const types = table.cellTypes === undefined ? undefined : list(table.cellTypes, rows.length);
  if (!header.length) invalid();
  const columns = header.map((label, col) => ({
    id: 'c' + col, label: basic('text', label).value, schema: schema(workspace, types ? 'typed-cell' : 'text-cell'),
  }));
  return { v: 1, kind: 'block', block: {
    kind: 'table', columns,
    rows: rows.map((row, i) => {
      const formats = types && list(types[i], columns.length);
      const cells = list(row, columns.length).map((raw, j) => {
        const source = text(raw);
        const format = formats?.[j];
        if (format === null || !formats) return source;
        plain(format, ['kind', 'language']);
        if (format?.kind === 'code') return code(format.language, raw);
        if (format?.kind !== 'formula' || Object.prototype.hasOwnProperty.call(format, 'language')) invalid();
        return record(workspace, 'formula', { source });
      });
      return { id: 'r' + i, cells };
    }),
  } };
}

/** Portable contents only. References, binding state, layout and descendants belong to each occurrence. */
export function sharedPayload(node: MindMapNode, workspace: string, shareStyle: boolean): Medium {
  const data = localData(node);
  const fields: Record<string, Medium> = { text: text(node.text), ...scalars(data, dataFields) };
  if (data.typeId !== undefined && !data.typeId.trim()) invalid();
  if (data.valueType !== undefined) {
    // The typed value is queryable, and text retains the original spelling (e.g. -0 or 1.00e2).
    fields.value = { v: 1, kind: 'value', ...parseBasic(data.valueType, node.text) };
  }
  if (data.tags !== undefined) {
    fields.tags = record(workspace, 'tags', Object.fromEntries(list(data.tags).map((tag, i) => ['tag' + i, text(tag)])));
  }
  if (data.code !== undefined) {
    plain(data.code, ['language']);
    checkDirective(data.code.language);
    fields.code = code(data.code.language, node.text);
  }
  if (data.math !== undefined) {
    plain(data.math, ['display']);
    fields.math = record(workspace, 'math', scalars(data.math, { display: 'boolean' }));
  }
  if (data.table !== undefined) fields.table = tableBlock(workspace, data.table);
  if (shareStyle && node.style !== undefined) {
    const { style } = node;
    plain(style, Object.keys(styleFields));
    for (const color of [style.color, style.background, style.borderColor]) {
      if (color !== undefined) checkDirective(color);
    }
    if (style.shape !== undefined && !['rect', 'round', 'diamond', 'ellipse', 'circle', 'cloud', 'bang', 'hexagon'].includes(style.shape)) invalid();
    if (style.fontWeight !== undefined && !['normal', 'bold'].includes(style.fontWeight)) invalid();
    fields.style = record(workspace, 'style', scalars(style, styleFields));
  }
  const name = (shareStyle ? 'styled-node' : 'node') + (data.typeId ? ':' + data.typeId : '');
  return readMedium(record(workspace, name, fields));
}

function readText(input: Medium): string {
  if (input?.kind !== 'value' || input.type !== 'text') invalid();
  return input.value;
}

function readScalars(input: Medium) {
  if (input.kind !== 'record') invalid();
  return Object.fromEntries(input.fields.map(f => {
    if (f.input.kind !== 'value') invalid();
    return [f.roleId, f.input.value];
  }));
}

function readTable(input: Medium): NodeData['table'] {
  if (input.kind !== 'block' || input.block.kind !== 'table') invalid();
  const { rows, columns } = input.block;
  const header = columns.map(col => col.label);
  const typed = columns[0]?.schema.id === 'unimap.shared.typed-cell';
  const cellTypes: (TableCellType | null)[][] = [];
  const body = rows.map(row => {
    const formats: (TableCellType | null)[] = [];
    if (typed) cellTypes.push(formats);
    return row.cells.map(cell => {
      if (cell.kind === 'block' && cell.block.kind === 'code') {
        formats.push({ kind: 'code', language: cell.block.language });
        return cell.block.source;
      }
      if (cell.kind === 'record') {
        formats.push({ kind: 'formula' });
        return readText(cell.fields[0]?.input);
      }
      formats.push(null);
      return readText(cell);
    });
  });
  return { header, rows: body, ...(typed && { cellTypes }) };
}

/** Build a detached, unbound occurrence suitable for insertion into a different map. */
export function templateSharedPayload(content: Medium, shareStyle: boolean): MindMapNode {
  const parsed = readMedium(content);
  if (parsed.kind !== 'record') invalid();
  const fields = new Map(parsed.fields.map(f => [f.roleId, f.input]));
  const data: NodeData = {};
  for (const [key, type] of Object.entries(dataFields)) {
    const item = fields.get(key);
    if (!item) continue;
    if (item.kind !== 'value' || item.type !== type) invalid();
    Object.assign(data, { [key]: item.value });
  }
  const node: MindMapNode = {
    id: 'template', text: readText(fields.get('text')!), data, children: [], isExpanded: true,
  };
  const typed = fields.get('value');
  if (typed?.kind === 'value') data.valueType = typed.type;
  const tags = fields.get('tags');
  if (tags?.kind === 'record') data.tags = tags.fields.map(f => readText(f.input));
  const source = fields.get('code');
  if (source?.kind === 'block' && source.block.kind === 'code') data.code = { language: source.block.language };
  if (fields.has('math')) data.math = readScalars(fields.get('math')!);
  if (fields.has('table')) data.table = readTable(fields.get('table')!);
  if (fields.has('style')) node.style = readScalars(fields.get('style')!) as NodeStyle;

  // Both sides are closed, ordered readMedium results. Reject mismatched pins, unknown fields,
  // inconsistent duplicate spellings, or malformed shapes before mutating an occurrence.
  const canonical = sharedPayload(node, parsed.schema.workspace, shareStyle);
  if (JSON.stringify(canonical) !== JSON.stringify(parsed)) invalid();
  return node;
}

export function projectSharedPayload(node: MindMapNode, content: Medium, shareStyle: boolean): void {
  const existing = localData(node);
  const source = templateSharedPayload(content, shareStyle);
  if (existing.typeId !== source.data?.typeId) throw new TypeError('共享节点的逻辑类型不一致');
  const data = { ...existing };
  for (const key of contentKeys) delete data[key];
  Object.assign(data, source.data);
  node.text = source.text;
  if (node.data || Object.keys(data).length) node.data = data;
  if (shareStyle) {
    if (source.style) node.style = source.style;
    else delete node.style;
  }
}
