import { readMedium, readSnapshot, type Block, type Medium, type Scalar, type Snapshot } from '@uni/unidataset/medium';
import { freeze } from './contracts.js';

export type { Block } from '@uni/unidataset/medium';

type Code = Extract<Block, { kind: 'code' }>;
type Table = Extract<Block, { kind: 'table' }>;
type Grid = { header: readonly string[]; rows: readonly (readonly string[])[] };
type TableView = { datasetId: string; rowIds: readonly string[]; columnIds: readonly string[] };
type Dataset = {
  id: string;
  columns: readonly { id: string; name: string; type?: Scalar['type'] }[];
  rows: readonly { id: string; cells: Record<string, Scalar['value']> }[];
};
type CodeCache = {
  path: string; language: string; startLine: number; lines: readonly string[]; source?: string;
};
type Slice = CodeCache & { id: string; endLine: number };
type MapNode = {
  text: string;
  data?: {
    code?: { language: string }; codeBlock?: CodeCache; codeFence?: string; codeView?: { codeId: string };
    table?: Grid; tableView?: TableView;
  };
};

/** The trusted host supplies the selected inputs. These adapters never resolve paths or fetch missing data. */
export type BlockInput =
  | (Code & { title?: string })
  | { kind: 'fence'; source: string; title?: string }
  | { kind: 'snapshot'; snapshot: Snapshot }
  | { kind: 'unimap'; node: MapNode; dataset?: Dataset; slice?: Slice };

export interface BlockInspection {
  block: Block;
  title?: string;
  rawFence?: string;
  cache?: Block;
  diagnostics: ('CACHE_CONFLICT' | 'LEGACY_LINES' | 'UNCLOSED_FENCE')[];
}

type BlockErrorCode = 'INVALID_BLOCK' | 'SOURCE_UNAVAILABLE' | 'INVALID_REGISTRATION'
  | 'DUPLICATE_REGISTRATION' | 'PIN_UNAVAILABLE';

export class BlockError extends TypeError {
  readonly code: BlockErrorCode;
  constructor(code: BlockErrorCode) {
    super(code);
    this.name = 'BlockError';
    this.code = code;
  }
}

function requireBlock(ok: unknown, code: BlockErrorCode = 'INVALID_BLOCK'): asserts ok {
  if (!ok) throw new BlockError(code);
}

/** Only inspect own data properties. Old files may have unrelated node fields, never copy those. */
export function plainData<T extends object>(value: T, error: BlockErrorCode = 'INVALID_BLOCK'): T {
  requireBlock(value && typeof value === 'object' && !Array.isArray(value), error);
  const proto = Object.getPrototypeOf(value);
  requireBlock(proto === Object.prototype || proto === null, error);
  for (const key of Reflect.ownKeys(value)) {
    const prop = Object.getOwnPropertyDescriptor(value, key)!;
    requireBlock(typeof key === 'string' && prop.enumerable && 'value' in prop, error);
  }
  return value;
}

export function listData<T>(items: readonly T[], error: BlockErrorCode = 'INVALID_BLOCK'): T[] {
  requireBlock(Array.isArray(items) && Reflect.ownKeys(items).length === items.length + 1, error);
  const values: T[] = [];
  for (let i = 0; i < items.length; i++) {
    const prop = Object.getOwnPropertyDescriptor(items, i);
    requireBlock(prop && prop.enumerable && 'value' in prop, error);
    values.push(prop.value);
  }
  return values;
}

function codeBlock(language: string, source: string, firstLine?: number): Code {
  return { kind: 'code', language, source, ...(firstLine === undefined ? {} : { firstLine }) };
}

/** A terminator belongs to its line. CRLF is one terminator and a final newline adds no extra line. */
function splitLines(text: string): string[] {
  requireBlock(typeof text === 'string');
  return text.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g) ?? [];
}

function fence(rawFence: string, title?: string, mapLanguage?: string): BlockInspection {
  const lines = splitLines(rawFence);
  const open = /^([ \t]*)(\x60{3,}|~{3,})[ \t]*([^\s]*)/.exec(lines[0] ?? '');
  requireBlock(open);
  const [, indent, marker, tag] = open;
  const body: string[] = [];
  let closed = false;
  for (const line of lines.slice(1)) {
    const token = line.trim();
    if (closed) requireBlock(!token);
    else if (token.startsWith(marker) && [...token].every(c => c === marker[0])) closed = true;
    else body.push(mapLanguage !== undefined && line.startsWith(indent) ? line.slice(indent.length) : line);
  }
  const block = codeBlock(mapLanguage || tag || 'text', body.join(''));
  return { block, title, rawFence, diagnostics: closed ? [] : ['UNCLOSED_FENCE'] };
}

function legacySource(cache: CodeCache): string {
  const lines = listData(cache.lines);
  requireBlock(lines.every(line => typeof line === 'string'));
  return lines.join('\n');
}

function compareCode(result: BlockInspection, cache?: CodeCache): BlockInspection {
  if (!cache || result.block.kind !== 'code') return result;
  const { source, language, startLine } = plainData(cache);
  const cached = codeBlock(language, source ?? legacySource(cache), startLine);
  const block = result.block;
  const sameText = source !== undefined ? source === block.source :
    splitLines(block.source).map(line => line.replace(/(?:\r\n?|\n)$/, '')).join('\n') === cached.source;
  if (!sameText || language !== block.language || startLine !== (block.firstLine ?? 1)) {
    result.cache = checked(cached);
    result.diagnostics.push('CACHE_CONFLICT');
  }
  return result;
}

function schema(id: Scalar['type']) {
  return { workspace: 'unimap', id, revision: '1' };
}

function cell(value: Scalar['value'], type: Scalar['type']): Medium {
  return readMedium({ v: 1, kind: 'value', type, value });
}

function freeTable(grid: Grid): Table {
  const { header, rows } = plainData(grid);
  return {
    kind: 'table',
    columns: listData(header).map((label, i) => ({ id: 'c' + (i + 1), label, schema: schema('text') })),
    rows: listData(rows).map((row, i) => ({
      id: 'r' + (i + 1), cells: listData(row).map(text => cell(text, 'text')),
    })),
  };
}

function selected<T extends { id: string }>(items: readonly T[], ids: readonly string[]): T[] {
  const indexed = new Map(listData(items).map(item => [plainData(item).id, item]));
  requireBlock(indexed.size === items.length);
  const keys = listData(ids);
  requireBlock(keys.length && new Set(keys).size === keys.length);
  return keys.map(id => {
    const item = indexed.get(id);
    requireBlock(item, 'SOURCE_UNAVAILABLE');
    return item;
  });
}

function linkedTable(view: TableView, dataset?: Dataset, cache?: Grid): BlockInspection {
  requireBlock(dataset && plainData(dataset).id === view.datasetId, 'SOURCE_UNAVAILABLE');
  const columns = selected(dataset.columns, view.columnIds).map(({ id, name, type }) =>
    ({ id, label: name, schema: schema(type ?? 'text') }));
  const rows = selected(dataset.rows, view.rowIds).map(({ id, cells }) => {
    plainData(cells);
    return {
      id,
      cells: columns.map(column => {
        requireBlock(Object.prototype.hasOwnProperty.call(cells, column.id), 'SOURCE_UNAVAILABLE');
        const value = cells[column.id];
        return cell(value, value === null ? 'null' : column.schema.id);
      }),
    };
  });
  const block: Table = { kind: 'table', columns, rows };
  if (cache) {
    const old = freeTable(cache);
    const matches = old.columns.length === columns.length && old.rows.length === rows.length &&
      old.columns.every((column, i) => column.label === columns[i].label) &&
      old.rows.every((row, i) => row.cells.length === columns.length && row.cells.every((c, j) => {
        const current = rows[i].cells[j];
        return c.kind === 'value' && current.kind === 'value' && c.value === String(current.value ?? '');
      }));
    if (!matches) return { block, cache: checked(old), diagnostics: ['CACHE_CONFLICT'] };
  }
  return { block, diagnostics: [] };
}

function mapBlock({ node, dataset, slice }: Extract<BlockInput, { kind: 'unimap' }>): BlockInspection {
  const { text, data } = plainData(node);
  requireBlock(data && typeof text === 'string');
  const { table, tableView, code, codeView, codeBlock: cache, codeFence } = plainData(data);
  if (tableView || table) {
    requireBlock(!code && !codeView && !cache && codeFence === undefined);
    const result = tableView ? linkedTable(plainData(tableView), dataset, table) :
      { block: freeTable(table!), diagnostics: [] };
    return { ...result, title: text };
  }
  if (codeView) {
    requireBlock(slice && plainData(slice).id === plainData(codeView).codeId, 'SOURCE_UNAVAILABLE');
    const { language, startLine, endLine, source } = slice;
    const raw = source ?? legacySource(slice);
    const count = source === undefined ? slice.lines.length : Math.max(1, splitLines(raw).length);
    requireBlock(count, 'SOURCE_UNAVAILABLE');
    requireBlock(Number.isSafeInteger(endLine) && endLine - startLine + 1 === count);
    return compareCode({
      block: codeBlock(language, raw, startLine), title: text,
      diagnostics: source === undefined ? ['LEGACY_LINES'] : [],
    }, cache);
  }
  if (code) plainData(code);
  if (codeFence !== undefined) return compareCode(fence(codeFence, text, code?.language ?? ''), cache);
  if (cache && plainData(cache).path === '<inline>') {
    return {
      block: codeBlock(code?.language || cache.language, cache.source ?? legacySource(cache), cache.startLine),
      title: text, diagnostics: cache.source === undefined ? ['LEGACY_LINES'] : [],
    };
  }
  requireBlock(code, 'SOURCE_UNAVAILABLE');
  return compareCode({ block: codeBlock(code.language, text), diagnostics: [] }, cache);
}

function selectedBlock(snapshot: Snapshot): BlockInspection {
  const { content, origin: { selection } } = readSnapshot(snapshot);
  requireBlock(content.kind === 'block');
  const block = content.block;
  if (selection.kind === 'lines') {
    requireBlock(block.kind === 'code' && block.firstLine === selection.start &&
      Math.max(1, splitLines(block.source).length) === selection.end - selection.start + 1);
  }
  if (selection.kind === 'cells') requireBlock(block.kind === 'table');
  return { block: checked(block), diagnostics: [] };
}

function checked(block: unknown): Block {
  const content = readMedium({ v: 1, kind: 'block', block });
  requireBlock(content.kind === 'block');
  if (content.block.kind === 'table') {
    for (const row of content.block.rows) requireBlock(row.cells.every(c => c.kind === 'value'));
  }
  return content.block;
}

export function inspectBlock(input: BlockInput): BlockInspection {
  plainData(input);
  let result: BlockInspection;
  switch (input.kind) {
    case 'snapshot': return freeze(selectedBlock(input.snapshot));
    case 'unimap': result = mapBlock(input); break;
    case 'fence': result = fence(input.source, input.title); break;
    case 'code':
      result = { block: codeBlock(input.language, input.source, input.firstLine), title: input.title, diagnostics: [] };
      break;
    default: throw new BlockError('INVALID_BLOCK');
  }
  requireBlock(result.title === undefined || typeof result.title === 'string');
  result.block = checked(result.block);
  return freeze(result);
}

/** Return only the closed Medium block. The host retains title, raw fence and cache diagnostics separately. */
export function compileBlock(input: BlockInput): Block {
  return inspectBlock(input).block;
}
