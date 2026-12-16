/**
 * UniPointer 辅助构造器：把各来源（Unimap / Unidataset / Unidoc）的
 * 引用目标一键封装为通用指针（含规范 URI + 离线快照 + 精确锚点）。
 */

import { UniPointer } from './types.js';
import {
  makeCodeSlicePointerUri,
  makeLiteratureClipPointerUri,
  makeMapPointerUri,
  makeTableCellPointerUri,
  makeTableSlicePointerUri,
  makeUnidocBlockPointerUri,
} from './uri.js';

/** 展示标题：首行截断 60 字符（与缓存栏槽位截断规则一致） */
function displayTitle(text: string, fallback: string): string {
  const firstLine = (text || '').split('\n')[0].trim();
  const truncated = firstLine.slice(0, 60);
  return truncated || fallback;
}

function pruneUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** 导图节点指针：unimap://doc/<docId>?node=<nodeId> */
export function fromMapNode(
  docId: string,
  nodeId: string,
  docName: string,
  nodeText: string,
  data?: unknown,
  style?: unknown,
): UniPointer {
  return {
    uri: makeMapPointerUri(docId, nodeId, 'node'),
    kind: 'map_node',
    title: displayTitle(nodeText, '（空节点）'),
    containerName: docName,
    containerId: docId,
    snapshot: pruneUndefined({ text: nodeText, data, style }),
    anchor: { nodeId },
    timestamp: Date.now(),
  };
}

/** 导图子树指针：unimap://doc/<docId>?tree=<rootNodeId>（整树占一个槽位） */
export function fromMapTree(
  docId: string,
  rootNodeId: string,
  docName: string,
  rootText: string,
  nodeCount: number,
  data?: unknown,
): UniPointer {
  return {
    uri: makeMapPointerUri(docId, rootNodeId, 'tree'),
    kind: 'map_tree',
    title: displayTitle(rootText, '（空节点）'),
    containerName: docName,
    containerId: docId,
    snapshot: pruneUndefined({ text: rootText, nodeCount, data }),
    anchor: { nodeId: rootNodeId },
    timestamp: Date.now(),
  };
}

/**
 * 数据表单元格指针：unidataset://tables/<tableId>#cell=<rowId>:<colKey>
 * cellCoord 形如 "r1:c2"（rowId:colKey）。
 */
export function fromTableCell(
  tableId: string,
  tableName: string,
  cellCoord: string,
  cellValue: unknown,
): UniPointer {
  const text = cellValue === null || cellValue === undefined ? '' : String(cellValue);
  return {
    uri: makeTableCellPointerUri(tableId, cellCoord),
    kind: 'table_cell',
    title: displayTitle(text, '（空单元格）'),
    containerName: tableName,
    containerId: tableId,
    snapshot: { coord: cellCoord, value: cellValue },
    anchor: { cell: cellCoord },
    timestamp: Date.now(),
  };
}

/** 数据表切片指针：unidataset://tables/<tableId>#slice=<raw>（表级任意 fragment） */
export function fromTableSlice(tableId: string, tableName: string, rawFragment: string, label: string): UniPointer {
  return {
    uri: rawFragment.startsWith('unidataset://')
      ? rawFragment
      : makeTableSlicePointerUri(tableId, rawFragment),
    kind: 'table_slice',
    title: displayTitle(label, '数据表切片'),
    containerName: tableName,
    containerId: tableId,
    snapshot: { fragment: rawFragment, label },
    timestamp: Date.now(),
  };
}

/**
 * 文献摘录指针：unidataset://literature/<paperId>#page=<pageIndex>
 * rects 为页内高亮矩形 [x1,y1,x2,y2]（归一化坐标）。
 */
export function fromLiteratureClip(
  paperId: string,
  paperTitle: string,
  text: string,
  pageIndex: number,
  rects?: number[][],
): UniPointer {
  return {
    uri: makeLiteratureClipPointerUri(paperId, pageIndex),
    kind: 'literature_clip',
    title: displayTitle(text, '（空摘录）'),
    containerName: paperTitle,
    containerId: paperId,
    snapshot: pruneUndefined({ quote: text, pageIndex, rects }),
    anchor: pruneUndefined({ pageIndex, rects }) as UniPointer['anchor'],
    timestamp: Date.now(),
  };
}

/**
 * 代码切片指针：unidataset://code/<codeId>#L<start>-L<end>
 * lines 接受 [start, end] / [start] 数组或 "10-25" / "10" 字符串。
 */
export function fromCodeSlice(
  codeId: string,
  snippetName: string,
  lang: string,
  lines: number[] | string,
  code: string,
): UniPointer {
  let startLine = 1;
  let endLine: number | undefined;
  if (Array.isArray(lines)) {
    startLine = Math.max(1, Math.trunc(lines[0] ?? 1));
    if (lines.length > 1 && Number.isFinite(lines[1])) endLine = Math.max(startLine, Math.trunc(lines[1] as number));
  } else if (typeof lines === 'string') {
    const match = lines.trim().match(/^L?(\d+)(?:\s*[-~到]\s*L?(\d+))?$/i);
    if (match) {
      startLine = parseInt(match[1], 10);
      if (match[2]) endLine = Math.max(startLine, parseInt(match[2], 10));
    }
  }
  const range = endLine !== undefined ? `L${startLine}-L${endLine}` : `L${startLine}`;
  return {
    uri: makeCodeSlicePointerUri(codeId, startLine, endLine),
    kind: 'code_slice',
    title: displayTitle(snippetName, range),
    containerName: snippetName || codeId,
    containerId: codeId,
    snapshot: { language: lang, code, startLine, endLine },
    anchor: { range },
    timestamp: Date.now(),
  };
}

/** Unidoc 活块指针：unidoc://doc/<docId>#block=<blockId> */
export function fromUnidocBlock(
  docId: string,
  docTitle: string,
  blockId: string,
  blockType: string,
  text: string,
): UniPointer {
  return {
    uri: makeUnidocBlockPointerUri(docId, blockId),
    kind: 'unidoc_block',
    title: displayTitle(text, blockType || '空块'),
    containerName: docTitle,
    containerId: docId,
    snapshot: { text, blockType, blockId },
    anchor: { nodeId: blockId },
    timestamp: Date.now(),
  };
}
