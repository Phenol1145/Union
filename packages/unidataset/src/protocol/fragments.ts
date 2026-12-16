/**
 * Fine-grained Fragment Selectors for unidataset URI protocol
 */

export type FragmentSelector =
  | { type: 'table-row'; rowId: string }
  | { type: 'table-cell'; rowId: string; colKey: string }
  | { type: 'table-view'; viewId: string }
  | { type: 'graph-node'; nodeId: string }
  | { type: 'graph-edge'; edgeId: string }
  | { type: 'code-symbol'; symbol: string }
  | { type: 'code-range'; startLine: number; endLine?: number }
  | { type: 'lit-clip'; clipId: string }
  | { type: 'doc-block'; blockId: string }
  | { type: 'doc-heading'; headingId: string }
  | { type: 'material-element'; elementId: string }
  | { type: 'material-temporal'; startSec: number; endSec?: number }
  | { type: 'material-thumbnail' }
  | { type: 'generic'; raw: string };

export function parseFragment(rawFragment: string): FragmentSelector {
  const clean = rawFragment.replace(/^#/, '').trim();
  if (!clean) {
    return { type: 'generic', raw: '' };
  }

  // #row=<id>
  if (clean.startsWith('row=')) {
    return { type: 'table-row', rowId: decodeURIComponent(clean.slice(4)) };
  }

  // #cell=<rowId>:<colKey>
  if (clean.startsWith('cell=')) {
    const val = decodeURIComponent(clean.slice(5));
    const [rowId, colKey] = val.split(':');
    return { type: 'table-cell', rowId: rowId || '', colKey: colKey || '' };
  }

  // #view=<viewId>
  if (clean.startsWith('view=')) {
    return { type: 'table-view', viewId: decodeURIComponent(clean.slice(5)) };
  }

  // #node=<id>
  if (clean.startsWith('node=')) {
    return { type: 'graph-node', nodeId: decodeURIComponent(clean.slice(5)) };
  }

  // #edge=<id>
  if (clean.startsWith('edge=')) {
    return { type: 'graph-edge', edgeId: decodeURIComponent(clean.slice(5)) };
  }

  // #symbol=<name>
  if (clean.startsWith('symbol=')) {
    return { type: 'code-symbol', symbol: decodeURIComponent(clean.slice(7)) };
  }

  // #L10-L25 or #L10
  const lineMatch = clean.match(/^L(\d+)(?:-L(\d+))?$/i);
  if (lineMatch) {
    return {
      type: 'code-range',
      startLine: parseInt(lineMatch[1], 10),
      endLine: lineMatch[2] ? parseInt(lineMatch[2], 10) : undefined,
    };
  }

  // #line=10,25
  if (clean.startsWith('line=')) {
    const [s, e] = clean.slice(5).split(',');
    return {
      type: 'code-range',
      startLine: parseInt(s, 10),
      endLine: e ? parseInt(e, 10) : undefined,
    };
  }

  // #clip=<id>
  if (clean.startsWith('clip=')) {
    return { type: 'lit-clip', clipId: decodeURIComponent(clean.slice(5)) };
  }

  // #block=<id>
  if (clean.startsWith('block=')) {
    return { type: 'doc-block', blockId: decodeURIComponent(clean.slice(6)) };
  }

  // #heading=<id>
  if (clean.startsWith('heading=')) {
    return { type: 'doc-heading', headingId: decodeURIComponent(clean.slice(8)) };
  }

  // #element=<id>
  if (clean.startsWith('element=')) {
    return { type: 'material-element', elementId: decodeURIComponent(clean.slice(8)) };
  }

  // #thumbnail
  if (clean === 'thumbnail') {
    return { type: 'material-thumbnail' };
  }

  // #t=10,25 or #t=10
  if (clean.startsWith('t=')) {
    const [s, e] = clean.slice(2).split(',');
    return {
      type: 'material-temporal',
      startSec: parseFloat(s),
      endSec: e ? parseFloat(e) : undefined,
    };
  }

  return { type: 'generic', raw: clean };
}

export function formatFragment(selector: FragmentSelector): string {
  switch (selector.type) {
    case 'table-row':
      return `row=${encodeURIComponent(selector.rowId)}`;
    case 'table-cell':
      return `cell=${encodeURIComponent(selector.rowId)}:${encodeURIComponent(selector.colKey)}`;
    case 'table-view':
      return `view=${encodeURIComponent(selector.viewId)}`;
    case 'graph-node':
      return `node=${encodeURIComponent(selector.nodeId)}`;
    case 'graph-edge':
      return `edge=${encodeURIComponent(selector.edgeId)}`;
    case 'code-symbol':
      return `symbol=${encodeURIComponent(selector.symbol)}`;
    case 'code-range':
      return selector.endLine ? `L${selector.startLine}-L${selector.endLine}` : `L${selector.startLine}`;
    case 'lit-clip':
      return `clip=${encodeURIComponent(selector.clipId)}`;
    case 'doc-block':
      return `block=${encodeURIComponent(selector.blockId)}`;
    case 'doc-heading':
      return `heading=${encodeURIComponent(selector.headingId)}`;
    case 'material-element':
      return `element=${encodeURIComponent(selector.elementId)}`;
    case 'material-temporal':
      return selector.endSec !== undefined ? `t=${selector.startSec},${selector.endSec}` : `t=${selector.startSec}`;
    case 'material-thumbnail':
      return 'thumbnail';
    case 'generic':
      return selector.raw;
  }
}
