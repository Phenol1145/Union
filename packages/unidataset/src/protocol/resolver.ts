import type {
  DatasetItem, TableDatasetPayload, GraphDatasetPayload, CodeSliceDatasetPayload,
  LiteratureDatasetPayload, DocDatasetPayload, MaterialDatasetPayload, TableCellFormat, TableRow,
} from '../core/types.js';
import { readSnapshot, readOrigin, type MediumSelection, type Pin, type Snapshot } from '../medium/index.js';
import { FragmentSelector, SelectionError } from './fragments.js';

export type ResolutionStatus = 'resolved' | 'broken' | 'not-found';

export interface ResolvedSliceResult {
  status: ResolutionStatus;
  selector?: FragmentSelector;
  slice?: unknown;
  cellType?: TableCellFormat;
  meta: DatasetItem['meta'];
}

/** TableDB stores cells by column ID. The legacy DatasetItem envelope uses column keys. */
export interface TableCellSource {
  columns: { id: string; key?: string }[];
  rows: TableRow[];
}

export function resolveTableCell(
  table: TableCellSource,
  selector: Extract<FragmentSelector, { type: 'table-cell' }>,
  columnField: 'id' | 'key',
): { status: 'broken' } | { status: 'resolved'; slice: unknown; cellType?: TableCellFormat } {
  const { rowId, colKey } = selector;
  if (!Array.isArray(table?.columns) || !Array.isArray(table?.rows) ||
      table.columns.filter(c => c?.[columnField] === colKey).length !== 1) return { status: 'broken' };
  const rows = table.rows.filter(r => r?.id === rowId);
  const row = rows[0];
  if (rows.length !== 1 || !row.cells || !Object.prototype.hasOwnProperty.call(row.cells, colKey)) return { status: 'broken' };
  const slice = row.cells[colKey];
  const type = row.cellTypes?.[colKey];
  if (typeof slice === 'string' && type?.kind === 'formula') {
    return { status: 'resolved', slice, cellType: { kind: 'formula' } };
  }
  if (typeof slice === 'string' && type?.kind === 'code' && typeof type.language === 'string') {
    return { status: 'resolved', slice, cellType: { kind: 'code', language: type.language } };
  }
  return { status: 'resolved', slice };
}

/**
 * Resolves a slice from an in-memory DatasetItem using a FragmentSelector
 */
export function resolveReferenceSlice(
  item: DatasetItem,
  selector?: FragmentSelector
): ResolvedSliceResult {
  if (!selector || selector.type === 'generic') {
    return {
      status: 'resolved',
      selector,
      slice: item.payload,
      meta: item.meta,
    };
  }

  const category = item.meta.category;

  if (category === 'tables') {
    const payload = item.payload as TableDatasetPayload;
    if (selector.type === 'table-row') {
      const row = payload.rows.find((r) => r.id === selector.rowId);
      return row
        ? { status: 'resolved', selector, slice: row, meta: item.meta }
        : { status: 'broken', selector, meta: item.meta };
    }
    if (selector.type === 'table-cell') {
      return { ...resolveTableCell(payload, selector, 'key'), selector, meta: item.meta };
    }
    if (selector.type === 'table-view') {
      const view = payload.views?.find((v) => v.id === selector.viewId);
      return view
        ? { status: 'resolved', selector, slice: view, meta: item.meta }
        : { status: 'broken', selector, meta: item.meta };
    }
  } else if (category === 'graphs') {
    const payload = item.payload as GraphDatasetPayload;
    if (selector.type === 'graph-node') {
      const node = payload.nodes.find((n) => n.id === selector.nodeId);
      return node
        ? { status: 'resolved', selector, slice: node, meta: item.meta }
        : { status: 'broken', selector, meta: item.meta };
    }
    if (selector.type === 'graph-edge') {
      const edge = payload.edges.find((e) => e.id === selector.edgeId);
      return edge
        ? { status: 'resolved', selector, slice: edge, meta: item.meta }
        : { status: 'broken', selector, meta: item.meta };
    }
  } else if (category === 'code') {
    const payload = item.payload as CodeSliceDatasetPayload;
    if (selector.type === 'code-symbol') {
      if (payload.symbol?.name === selector.symbol) {
        return { status: 'resolved', selector, slice: payload.symbol, meta: item.meta };
      }
      return { status: 'broken', selector, meta: item.meta };
    }
    if (selector.type === 'code-range') {
      const lines = payload.code.split('\n');
      if (selector.startLine < 1 || selector.startLine > lines.length) {
        return { status: 'broken', selector, meta: item.meta };
      }
      const start = selector.startLine;
      const end = selector.endLine ? Math.min(lines.length, Math.max(start, selector.endLine)) : start;
      const sliced = lines.slice(start - 1, end).join('\n');
      return {
        status: 'resolved',
        selector,
        slice: { code: sliced, startLine: start, endLine: end },
        meta: item.meta,
      };
    }
  } else if (category === 'literature') {
    const payload = item.payload as LiteratureDatasetPayload;
    if (selector.type === 'lit-clip') {
      const clip = payload.clips.find((c) => c.id === selector.clipId);
      return clip
        ? { status: 'resolved', selector, slice: clip, meta: item.meta }
        : { status: 'broken', selector, meta: item.meta };
    }
  } else if (category === 'docs') {
    const payload = item.payload as DocDatasetPayload;
    if (selector.type === 'doc-heading') {
      const heading = payload.toc?.find((h) => h.id === selector.headingId);
      return heading
        ? { status: 'resolved', selector, slice: heading, meta: item.meta }
        : { status: 'broken', selector, meta: item.meta };
    }
  } else if (category === 'materials') {
    const payload = item.payload as MaterialDatasetPayload;
    if (selector.type === 'material-element') {
      const element = payload.elements?.find((el) => el.id === selector.elementId);
      return element
        ? { status: 'resolved', selector, slice: element, meta: item.meta }
        : { status: 'broken', selector, meta: item.meta };
    }
    if (selector.type === 'material-thumbnail') {
      return {
        status: 'resolved',
        selector,
        slice: {
          thumbnailPath: payload.thumbnailPath,
          previewQuality: payload.previewQuality,
        },
        meta: item.meta,
      };
    }
    if (selector.type === 'material-temporal') {
      return {
        status: 'resolved',
        selector,
        slice: {
          startSec: selector.startSec,
          endSec: selector.endSec ?? payload.temporal?.duration,
        },
        meta: item.meta,
      };
    }
  }

  // Fallback if selector doesn't match category
  return {
    status: 'broken',
    selector,
    meta: item.meta,
  };
}

/** Keep each original line terminator. A trailing newline does not create a phantom line. */
export function codeLines(text: string): string[] {
  return text.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g) ?? [''];
}

function byId<T extends { id: string }>(items: T[], ids: string[]): T[] {
  const indexed = new Map(items.map(item => [item.id, item]));
  if (indexed.size !== items.length) throw new SelectionError('OUT_OF_RANGE');
  return ids.map(id => {
    const item = indexed.get(id);
    if (!item) throw new SelectionError('OUT_OF_RANGE');
    return item;
  });
}

/**
 * Trusted dataset adapter for a scope's read callback. Project only the requested range,
 * reporting the real dataset identity and revision, never legacy metadata or cached values.
 */
export function resolveStrictSlice(
  item: DatasetItem, workspace: string, range: MediumSelection, schema: Pin,
  columnSchemas: ReadonlyMap<string, Pin> = new Map(),
): Snapshot {
  if (!Number.isSafeInteger(item.meta.version) || item.meta.version < 0) {
    throw new SelectionError('REVISION_MISMATCH');
  }
  const target = { workspace, id: item.meta.id, revision: String(item.meta.version) };
  const origin = readOrigin({ target, selection: range });
  const { selection } = origin;
  if (item.meta.category === 'code' && selection.kind === 'lines') {
    const { code, language } = item.payload as CodeSliceDatasetPayload;
    const lines = codeLines(code);
    if (selection.end > lines.length) throw new SelectionError('OUT_OF_RANGE');
    const source = lines.slice(selection.start - 1, selection.end).join('');
    const block = { kind: 'code', language, firstLine: selection.start, source };
    return readSnapshot({ schema, origin, dependencies: [], content: { v: 1, kind: 'block', block } });
  }
  if (item.meta.category === 'tables' && selection.kind === 'cells') {
    const payload = item.payload as TableDatasetPayload;
    if (new Set(payload.columns.map(column => column.key)).size !== payload.columns.length) {
      throw new SelectionError('OUT_OF_RANGE');
    }
    const selected = byId(payload.columns, selection.columns);
    const columns = selected.map(({ id, label, type }) => {
      const schema = columnSchemas.get(id);
      if (!schema || !(schema.id === type || (type === 'number' && schema.id === 'integer'))) {
        throw new SelectionError('SOURCE_MISMATCH');
      }
      return { id, label, schema };
    });
    const rows = byId(payload.rows, selection.rows).map(row => ({
      id: row.id,
      cells: selected.map(({ key }, i) => {
        if (!Object.prototype.hasOwnProperty.call(row.cells, key)) throw new SelectionError('OUT_OF_RANGE');
        const value = row.cells[key];
        const type = value === null ? 'null' : columns[i].schema.id;
        return { v: 1, kind: 'value', type, value };
      }),
    }));
    const block = { kind: 'table', columns, rows };
    const dependencies = columns.map(c => c.schema);
    return readSnapshot({ schema, origin, dependencies, content: { v: 1, kind: 'block', block } });
  }
  throw new SelectionError('UNSUPPORTED_RANGE');
}
