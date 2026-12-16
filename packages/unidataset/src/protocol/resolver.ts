import { DatasetItem, TableDatasetPayload, GraphDatasetPayload, CodeSliceDatasetPayload, LiteratureDatasetPayload, DocDatasetPayload, MaterialDatasetPayload } from '../core/types.js';
import { FragmentSelector } from './fragments.js';

export type ResolutionStatus = 'resolved' | 'broken' | 'not-found';

export interface ResolvedSliceResult {
  status: ResolutionStatus;
  selector?: FragmentSelector;
  slice?: unknown;
  meta: DatasetItem['meta'];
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
      const row = payload.rows.find((r) => r.id === selector.rowId);
      if (row && selector.colKey in row.cells) {
        return { status: 'resolved', selector, slice: row.cells[selector.colKey], meta: item.meta };
      }
      return { status: 'broken', selector, meta: item.meta };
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
