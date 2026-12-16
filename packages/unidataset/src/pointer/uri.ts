/**
 * UniPointer URI 编码与解析
 *
 * 各类目标的规范 URI 形态（与既有协议保持同构）：
 *   map_node        unimap://doc/<docId>?node=<nodeId>
 *   map_tree        unimap://doc/<docId>?tree=<rootNodeId>
 *   table_cell      unidataset://tables/<tableId>#cell=<rowId>:<colKey>
 *   table_slice     unidataset://tables/<tableId>#slice=<raw>（view=/row= 同类归并）
 *   literature_clip unidataset://literature/<paperId>#page=<pageIndex>（clip=<id> 同类归并）
 *   code_slice      unidataset://code/<codeId>#L<start>-L<end>（单行 #L<start>）
 *   unidoc_block    unidoc://doc/<docId>#block=<blockId>
 *
 * unimap:// 与 shelf 契约的 makeShelfReferenceUri 同构（兼容旧 onelook://）；
 * unidataset:// 与 protocol/uri.ts 的 buildDatasetUri 同构。
 */

import { UniPointerKind, UniPointerProtocol, ParsedPointerUri } from './types.js';

const UNIMAP_PREFIX = 'unimap://';
const LEGACY_UNIMAP_PREFIX = 'onelook://';
const UNIDATASET_PREFIX = 'unidataset://';
const UNIDOC_PREFIX = 'unidoc://';

function encodeSegment(value: string): string {
  return encodeURIComponent(value);
}

/** 导图节点/树 URI（node 省略时为文档级指针） */
export function makeMapPointerUri(docId: string, nodeId?: string, scope: 'node' | 'tree' = 'node'): string {
  const base = `${UNIMAP_PREFIX}doc/${encodeSegment(docId)}`;
  if (scope === 'tree') return nodeId ? `${base}?tree=${encodeSegment(nodeId)}` : `${base}?tree`;
  return nodeId ? `${base}?node=${encodeSegment(nodeId)}` : base;
}

/** 数据表单元格 URI：cellCoord 形如 "rowId:colKey" */
export function makeTableCellPointerUri(tableId: string, cellCoord: string): string {
  const sep = cellCoord.indexOf(':');
  const rowId = sep >= 0 ? cellCoord.slice(0, sep) : cellCoord;
  const colKey = sep >= 0 ? cellCoord.slice(sep + 1) : '';
  const cell = colKey
    ? `${encodeSegment(rowId)}:${encodeSegment(colKey)}`
    : encodeSegment(rowId);
  return `${UNIDATASET_PREFIX}tables/${encodeSegment(tableId)}#cell=${cell}`;
}

/** 数据表切片 URI：raw 为任意表级 fragment（view=/row=/slice=…） */
export function makeTableSlicePointerUri(tableId: string, raw: string): string {
  const frag = raw.replace(/^#/, '');
  return `${UNIDATASET_PREFIX}tables/${encodeSegment(tableId)}#${frag}`;
}

/** 文献摘录 URI：优先页码锚点；有 clipId 时用 clip= 锚点 */
export function makeLiteratureClipPointerUri(paperId: string, pageIndex?: number, clipId?: string): string {
  const base = `${UNIDATASET_PREFIX}literature/${encodeSegment(paperId)}`;
  if (clipId) return `${base}#clip=${encodeSegment(clipId)}`;
  if (pageIndex !== undefined && Number.isFinite(pageIndex)) return `${base}#page=${Math.trunc(pageIndex)}`;
  return base;
}

/** 代码切片 URI：lines 归一为 [start, end?]（end 缺省为单行） */
export function makeCodeSlicePointerUri(codeId: string, startLine: number, endLine?: number): string {
  const base = `${UNIDATASET_PREFIX}code/${encodeSegment(codeId)}`;
  const start = Math.max(1, Math.trunc(startLine));
  const end = endLine !== undefined && Number.isFinite(endLine) ? Math.max(start, Math.trunc(endLine)) : undefined;
  return end !== undefined ? `${base}#L${start}-L${end}` : `${base}#L${start}`;
}

/** Unidoc 活块 URI */
export function makeUnidocBlockPointerUri(docId: string, blockId: string): string {
  return `${UNIDOC_PREFIX}doc/${encodeSegment(docId)}#block=${encodeSegment(blockId)}`;
}

function decodePairValue(raw: string): string | undefined {
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

function parseQueryPairs(rawQuery: string, out: Record<string, string>): void {
  for (const pair of rawQuery.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = eq >= 0 ? pair.slice(0, eq) : pair;
    const value = eq >= 0 ? pair.slice(eq + 1) : '';
    const decoded = decodePairValue(value);
    if (decoded !== undefined) out[key] = decoded;
  }
}

/** fragment 形如 cell=r1:c2 / page=3 / L10-L25：含 = 时按键值对解析，否则归入 raw */
function parseFragmentPairs(fragment: string, out: Record<string, string>): void {
  if (fragment.includes('=')) {
    parseQueryPairs(fragment, out);
    return;
  }
  const decoded = decodePairValue(fragment);
  if (decoded !== undefined) out.raw = decoded;
}

function classifyUnimapQuery(params: Record<string, string>): UniPointerKind {
  if (params.tree !== undefined) return 'map_tree';
  return 'map_node';
}

function classifyUnidatasetFragment(category: string, fragment: string): UniPointerKind | null {
  if (category === 'tables') {
    return fragment.startsWith('cell=') ? 'table_cell' : 'table_slice';
  }
  if (category === 'literature') return 'literature_clip';
  if (category === 'code') return 'code_slice';
  return null;
}

function classifyUnidocFragment(): UniPointerKind {
  return 'unidoc_block';
}

/**
 * 解析任意 UniPointer URI 为结构化结果；非法输入（未知协议/类别、空容器 id）返回 null。
 * 兼容旧 onelook:// 导图前缀。
 */
export function parsePointerUri(uri: string): ParsedPointerUri | null {
  if (typeof uri !== 'string') return null;

  // unimap://doc/<docId>?node=… / ?tree=…（兼容 onelook://）
  if (uri.startsWith(UNIMAP_PREFIX) || uri.startsWith(LEGACY_UNIMAP_PREFIX)) {
    const rest = uri.slice(uri.startsWith(UNIMAP_PREFIX) ? UNIMAP_PREFIX.length : LEGACY_UNIMAP_PREFIX.length);
    const qIndex = rest.indexOf('?');
    const pathPart = qIndex >= 0 ? rest.slice(0, qIndex) : rest;
    const rawQuery = qIndex >= 0 ? rest.slice(qIndex + 1) : '';
    const segments = pathPart.split('/').filter(Boolean);
    // 与 shelf 契约同构：unimap://doc/<docId>，docId 解码后非空（可含斜杠）
    if (segments[0] !== 'doc' || segments.length < 2) return null;
    const containerId = decodePairValue(segments.slice(1).join('/')) ?? '';
    if (!containerId) return null;
    const params: Record<string, string> = {};
    parseQueryPairs(rawQuery, params);
    const protocol: UniPointerProtocol = 'unimap';
    return { protocol, kind: classifyUnimapQuery(params), containerId, params };
  }

  // unidataset://<category>/<id>#fragment
  if (uri.startsWith(UNIDATASET_PREFIX)) {
    const rest = uri.slice(UNIDATASET_PREFIX.length);
    const hashIndex = rest.indexOf('#');
    const pathPart = hashIndex >= 0 ? rest.slice(0, hashIndex) : rest;
    const fragment = hashIndex >= 0 ? rest.slice(hashIndex + 1) : undefined;
    const segments = pathPart.split('/').filter(Boolean);
    if (segments.length < 2) return null;
    const category = decodePairValue(segments[0]) ?? segments[0];
    const containerId = decodePairValue(segments.slice(1).join('/')) ?? '';
    if (!category || !containerId) return null;
    const kind = classifyUnidatasetFragment(category, fragment ?? '');
    if (!kind) return null;
    const params: Record<string, string> = {};
    if (fragment !== undefined) parseFragmentPairs(fragment, params);
    return { protocol: 'unidataset', kind, containerId, category, params, fragment };
  }

  // unidoc://doc/<docId>#block=…
  if (uri.startsWith(UNIDOC_PREFIX)) {
    const rest = uri.slice(UNIDOC_PREFIX.length);
    const hashIndex = rest.indexOf('#');
    const pathPart = hashIndex >= 0 ? rest.slice(0, hashIndex) : rest;
    const fragment = hashIndex >= 0 ? rest.slice(hashIndex + 1) : undefined;
    const segments = pathPart.split('/').filter(Boolean);
    // unidoc://doc/<docId>#block=…，docId 解码后非空
    if (segments[0] !== 'doc' || segments.length < 2) return null;
    const containerId = decodePairValue(segments.slice(1).join('/')) ?? '';
    if (!containerId) return null;
    const params: Record<string, string> = {};
    if (fragment !== undefined) parseFragmentPairs(fragment, params);
    return { protocol: 'unidoc', kind: classifyUnidocFragment(), containerId, params, fragment };
  }

  return null;
}

/** 判断字符串是否为合法的 UniPointer URI */
export function isPointerUri(uri: string): boolean {
  return parsePointerUri(uri) !== null;
}
