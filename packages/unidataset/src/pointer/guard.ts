/**
 * UniPointer 守卫与归一化：跨进程投递 / 外部扩展消费入口。
 * 只提取已知字段（未知字段向前兼容），非法输入返回 null / false。
 */

import { UNI_POINTER_KINDS, UniPointer, UniPointerAnchor, UniPointerKind } from './types.js';

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** 判断任意值是否为结构完整的 UniPointer */
export function isUniPointer(obj: unknown): obj is UniPointer {
  if (!obj || typeof obj !== 'object') return false;
  const o = obj as Record<string, unknown>;
  if (typeof o.uri !== 'string' || !o.uri) return false;
  if (typeof o.kind !== 'string' || !(UNI_POINTER_KINDS as readonly string[]).includes(o.kind)) return false;
  if (typeof o.title !== 'string' || typeof o.containerName !== 'string') return false;
  return typeof o.timestamp === 'number' && Number.isFinite(o.timestamp);
}

function normalizeAnchor(raw: unknown): UniPointerAnchor | undefined {
  const o = asObject(raw);
  if (!o) return undefined;
  const anchor: UniPointerAnchor = {};
  const file = asString(o.file);
  if (file) anchor.file = file;
  const range = asString(o.range);
  if (range) anchor.range = range;
  const nodeId = asString(o.nodeId);
  if (nodeId) anchor.nodeId = nodeId;
  const cell = asString(o.cell);
  if (cell) anchor.cell = cell;
  const pageIndex = asFiniteNumber(o.pageIndex);
  if (pageIndex !== undefined) anchor.pageIndex = pageIndex;
  if (Array.isArray(o.rects)) {
    const rects = o.rects.filter(
      (rect): rect is number[] => Array.isArray(rect) && rect.every(n => typeof n === 'number' && Number.isFinite(n))
    );
    if (rects.length) anchor.rects = rects;
  }
  return Object.keys(anchor).length ? anchor : undefined;
}

/** 校验并归一化 UniPointer；非法（缺 uri/kind/timestamp 等）返回 null */
export function normalizeUniPointer(raw: unknown): UniPointer | null {
  if (!isUniPointer(raw)) return null;
  const o = raw as unknown as Record<string, unknown>;
  const pointer: UniPointer = {
    uri: asString(o.uri),
    kind: o.kind as UniPointerKind,
    title: asString(o.title),
    containerName: asString(o.containerName),
    timestamp: o.timestamp as number,
  };
  const containerId = asString(o.containerId);
  if (containerId) pointer.containerId = containerId;
  const snapshot = asObject(o.snapshot);
  if (snapshot) pointer.snapshot = snapshot;
  const anchor = normalizeAnchor(o.anchor);
  if (anchor) pointer.anchor = anchor;
  return pointer;
}

/** 指针类别徽标文案（缓存栏/侧边栏/外部扩展共用展示层词汇表） */
export function describePointerKind(kind: UniPointerKind): string {
  switch (kind) {
    case 'map_node': return '导图节点';
    case 'map_tree': return '导图树';
    case 'table_cell': return '数据表';
    case 'table_slice': return '数据表切片';
    case 'literature_clip': return '文献摘录';
    case 'code_slice': return '代码切片';
    case 'unidoc_block': return '文档活块';
  }
}
