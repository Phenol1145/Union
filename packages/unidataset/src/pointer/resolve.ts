/**
 * UniPointer 解析器：把通用指针解析为实时目标数据。
 *
 * 解析优先级：
 *   1. vault 实时数据（unidataset 数据集文件 / anchor.file 指向的源文件）
 *   2. 指针内嵌 snapshot 快照（离线兜底渲染，status=offline）
 *   3. 都不可达 → status=not-found；锚点在实时数据中失效 → status=broken
 */

import type { DatasetCategory, DatasetItem, TableColumn } from '../core/types.js';
import { IVaultFileSystem, VAULT_PATHS } from '../fs/types.js';
import type { Pin, Source } from '../medium/types.js';
import { parseFragment, parseStrictFragment, SelectionError } from '../protocol/fragments.js';
import { resolveReferenceSlice, resolveTableCell, type TableCellSource } from '../protocol/resolver.js';
import { ResolvedPointerTarget, UniPointer } from './types.js';
import { parsePointerUri } from './uri.js';

/** Vault 文件系统抽象别名（NodeVaultFs / MemoryVaultFs 等实现均可注入） */
export type VaultFs = IVaultFileSystem;

const UNIDATASET_KIND_CATEGORY: Partial<Record<UniPointer['kind'], DatasetCategory>> = {
  table_cell: 'tables',
  table_slice: 'tables',
  literature_clip: 'literature',
  code_slice: 'code',
};

async function readVaultText(vaultFs: VaultFs, path: string): Promise<string | null> {
  try {
    return await vaultFs.readText(path);
  } catch {
    return null;
  }
}

function snapshotFallback(pointer: UniPointer, error: string): ResolvedPointerTarget {
  if (pointer.snapshot) {
    return { status: 'offline', source: 'snapshot', data: pointer.snapshot };
  }
  return { status: 'not-found', source: 'snapshot', error };
}

/** 解析 unidataset 数据集类指针：读取 vault 数据集文件并按 fragment 切片 */
async function resolveDatasetPointer(
  pointer: UniPointer,
  category: DatasetCategory,
  vaultFs: VaultFs,
): Promise<ResolvedPointerTarget> {
  const containerId = pointer.containerId;
  if (!containerId) {
    return snapshotFallback(pointer, `pointer missing containerId for ${pointer.uri}`);
  }
  const raw = await readVaultText(vaultFs, VAULT_PATHS.datasetFile(category, containerId));
  if (raw === null) {
    return snapshotFallback(pointer, `dataset file not found in vault: ${containerId}`);
  }
  type FlatTable = TableCellSource & { id: string; name?: string };
  let item: DatasetItem | FlatTable;
  try {
    item = JSON.parse(raw);
  } catch {
    return snapshotFallback(pointer, `dataset file is not valid JSON: ${containerId}`);
  }
  const parsed = parsePointerUri(pointer.uri);
  let selector;
  try {
    selector = parsed?.fragment ? parseFragment(parsed.fragment) : undefined;
  } catch {
    return { status: 'broken', source: 'vault', error: 'invalid dataset anchor' };
  }
  // The VS Code editor and UniMap share flat TableDB records. Do not synthesize a
  // schema or revision for those records, or feed them to the pinned Medium adapter.
  if (!item || typeof item !== 'object') return { status: 'broken', source: 'vault' };
  let meta, result;
  if ('payload' in item) {
    meta = { ...item.meta };
    result = resolveReferenceSlice(item, selector);
  } else if (category === 'tables' && selector?.type === 'table-cell' && item.id === containerId) {
    meta = { id: item.id, title: item.name, category };
    result = resolveTableCell(item, selector, 'id');
  } else {
    return { status: 'broken', source: 'vault', error: 'invalid dataset target' };
  }
  if (result.status === 'resolved') {
    const { slice: data, cellType } = result;
    return { status: 'resolved', source: 'vault', data, meta, ...(cellType && { cellType }) };
  }
  // 数据集存在但锚点失效：优先快照兜底，其次报告 broken
  if (pointer.snapshot) {
    return { status: 'offline', source: 'snapshot', data: pointer.snapshot, error: 'anchor broken in live dataset' };
  }
  return { status: 'broken', source: 'vault', meta, error: 'anchor broken in live dataset' };
}

/** 解析文档类指针（unimap 节点/树、unidoc 活块）：anchor.file 存在则读源文件 */
async function resolveDocumentPointer(
  pointer: UniPointer,
  vaultFs: VaultFs,
): Promise<ResolvedPointerTarget> {
  const file = pointer.anchor?.file;
  if (file) {
    const content = await readVaultText(vaultFs, file);
    if (content !== null) {
      return { status: 'resolved', source: 'vault', data: { file, content } };
    }
  }
  return snapshotFallback(pointer, file ? `source file not found in vault: ${file}` : 'pointer has no vault file anchor');
}

/**
 * 解析通用指针目标：
 * - unidataset:// 数据集类指针 → vault 数据集文件 + fragment 切片
 * - unimap:// / unidoc:// 文档类指针 → anchor.file 源文件
 * - 实时不可达时回退 pointer.snapshot（status=offline）
 */
export async function resolvePointerTarget(
  pointer: UniPointer,
  vaultFs: VaultFs,
): Promise<ResolvedPointerTarget> {
  const parsed = parsePointerUri(pointer.uri);
  if (!parsed) {
    return {
      status: 'broken',
      source: 'snapshot',
      error: `unparseable pointer uri: ${String(pointer.uri)}`,
    };
  }

  const category = UNIDATASET_KIND_CATEGORY[parsed.kind];
  if (parsed.protocol === 'unidataset' && category) {
    return resolveDatasetPointer(pointer, category, vaultFs);
  }
  return resolveDocumentPointer(pointer, vaultFs);
}

/**
 * Translate an existing UniPointer into an explicit choice, without reading its cache.
 * The host supplies the revision and visible column metadata. A URI carries no authority.
 */
export function strictPointerSource(
  pointer: UniPointer,
  target: Pin,
  columns: readonly Pick<TableColumn, 'key' | 'id'>[] = [],
): Source {
  const uri = parsePointerUri(pointer.uri);
  if (!uri || uri.protocol !== 'unidataset' || !uri.fragment) throw new SelectionError('UNSUPPORTED_RANGE');
  const fragment = parseStrictFragment(uri.fragment);
  if (uri.kind !== pointer.kind || uri.containerId !== target.id || pointer.containerId !== target.id) {
    throw new SelectionError('SOURCE_MISMATCH');
  }
  if (uri.category === 'tables' && fragment.type === 'table-cell') {
    const matches = columns.filter(c => c.key === fragment.colKey);
    if (matches.length !== 1) throw new SelectionError('OUT_OF_RANGE');
    const selection = { kind: 'cells' as const, rows: [fragment.rowId], columns: [matches[0].id] };
    return { target: { ...target }, selection };
  }
  if (uri.category === 'code' && fragment.type === 'code-range') {
    const start = fragment.startLine;
    return { target: { ...target }, selection: { kind: 'lines', start, end: fragment.endLine ?? start } };
  }
  throw new SelectionError('UNSUPPORTED_RANGE');
}
