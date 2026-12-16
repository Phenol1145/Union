/**
 * Split File Database Artifacts: TableDB (`.ustd`) & GraphDB (`.usgd`)
 *
 * 严格遵循 `src/dataset/` 副作用边界（零裸 `node:fs` 导入，全部磁盘 I/O 经 `VaultKernel` 完成）：
 * - TableDB -> `UniMaterials/tables/<safeId>.ustd` (`kind: 'unistorage.table-db'`, `version: 1`)
 * - GraphDB -> `UniMaterials/graphs/<safeId>.usgd` (`kind: 'unistorage.graph-db'`, `version: 1`)
 * - 系统只读+追加表快照使用 `_system_` 前缀（如 `UniMaterials/tables/_system_vault_plugin_mounts.ustd`），
 *   `syncDatasetDbFiles` 双向同步时自动跳过 `_system_*.ustd` 导入。
 */
import * as path from 'node:path';
import { VaultKernel } from '../kernels/index.js';
import type { KernelDatasetStore } from './store.js';
import { sanitizeDatasetId } from './store.js';

export const USTD_FILE_EXT = '.ustd';
export const USGD_FILE_EXT = '.usgd';
export const USTD_KIND = 'unistorage.table-db' as const;
export const USGD_KIND = 'unistorage.graph-db' as const;
export const DATASET_DB_FILE_VERSION = 1 as const;

export const DATASET_TABLES_DIR = 'UniMaterials/tables';
export const DATASET_GRAPHS_DIR = 'UniMaterials/graphs';
export const SYSTEM_TABLE_FILE_PREFIX = '_system_';

export type DatasetDbAccessMode = 'read-write' | 'read-only-append';

export interface UstdTableDbFileV1 {
  kind: typeof USTD_KIND;
  version: typeof DATASET_DB_FILE_VERSION;
  id: string;
  name: string;
  category: 'tables';
  accessMode?: DatasetDbAccessMode;
  systemTable?: boolean;
  readOnlyColumns?: string[];
  appendableColumns?: string[];
  data: unknown;
  updatedAt: number;
}

export interface UsgdGraphDbFileV1 {
  kind: typeof USGD_KIND;
  version: typeof DATASET_DB_FILE_VERSION;
  id: string;
  name: string;
  category: 'graphs';
  data: unknown;
  updatedAt: number;
}

export interface WriteDatasetDbFileInput {
  category: string;
  id: string;
  name: string;
  data: unknown;
  updatedAt: number;
  accessMode?: DatasetDbAccessMode;
  systemTable?: boolean;
  readOnlyColumns?: string[];
  appendableColumns?: string[];
}

export interface SyncDatasetDbFilesResult {
  tablesWritten: number;
  graphsWritten: number;
  imported: number;
  files: string[];
}

export function isSplitDbCategory(category: string): category is 'tables' | 'graphs' {
  return category === 'tables' || category === 'graphs';
}

export function isSystemTableFileName(fileName: string): boolean {
  return fileName.startsWith(SYSTEM_TABLE_FILE_PREFIX);
}

/**
 * 计算 `tables` / `graphs` 数据集对应的规范相对文件路径（相对于 workspaceRoot）
 */
export function datasetDbFileRelPath(category: string, id: string): string | null {
  if (!isSplitDbCategory(category)) return null;
  const safeId = sanitizeDatasetId(id);
  if (category === 'tables') {
    return `${DATASET_TABLES_DIR}/${safeId}${USTD_FILE_EXT}`;
  }
  return `${DATASET_GRAPHS_DIR}/${safeId}${USGD_FILE_EXT}`;
}

/**
 * 将 `tables` 或 `graphs` 记录序列化为 `.ustd` / `.usgd` 文档对象
 */
export function buildDatasetDbFilePayload(
  input: WriteDatasetDbFileInput
): UstdTableDbFileV1 | UsgdGraphDbFileV1 | null {
  if (!isSplitDbCategory(input.category)) return null;
  const safeId = sanitizeDatasetId(input.id);
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : safeId;
  const updatedAt =
    typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt)
      ? input.updatedAt
      : Date.now();

  if (input.category === 'tables') {
    const doc: UstdTableDbFileV1 = {
      kind: USTD_KIND,
      version: DATASET_DB_FILE_VERSION,
      id: safeId,
      name,
      category: 'tables',
      accessMode: input.accessMode ?? 'read-write',
      data: input.data,
      updatedAt,
    };
    if (input.systemTable !== undefined) {
      doc.systemTable = input.systemTable;
    }
    if (input.readOnlyColumns !== undefined) {
      doc.readOnlyColumns = [...input.readOnlyColumns];
    }
    if (input.appendableColumns !== undefined) {
      doc.appendableColumns = [...input.appendableColumns];
    }
    return doc;
  }

  return {
    kind: USGD_KIND,
    version: DATASET_DB_FILE_VERSION,
    id: safeId,
    name,
    category: 'graphs',
    data: input.data,
    updatedAt,
  };
}

/**
 * 尽力而为地将 `tables` / `graphs` 数据集镜像写入磁盘 `.ustd` / `.usgd` 文件（只读文件系统下非致命）。
 */
export function writeDatasetDbFile(
  vault: VaultKernel,
  input: WriteDatasetDbFileInput
): string | null {
  const relPath = datasetDbFileRelPath(input.category, input.id);
  const doc = buildDatasetDbFilePayload(input);
  if (!relPath || !doc) return null;
  try {
    vault.writeTextAtomic(relPath, `${JSON.stringify(doc, null, 2)}\n`);
    return relPath;
  } catch {
    return null;
  }
}

/**
 * 尽力而为地删除磁盘上的 `.ustd` / `.usgd` 镜像文件（只读文件系统或文件不存在时非致命）。
 */
export function deleteDatasetDbFile(
  vault: VaultKernel,
  category: string,
  id: string
): boolean {
  const relPath = datasetDbFileRelPath(category, id);
  if (!relPath) return false;
  try {
    return vault.deleteIfExists(relPath);
  } catch {
    return false;
  }
}

function resolveVaultKernel(store: KernelDatasetStore, vaultRoot?: string): VaultKernel {
  if (!vaultRoot || !vaultRoot.trim()) {
    return store.kernels.vault;
  }
  const resolved = path.resolve(vaultRoot);
  if (resolved === store.kernels.vault.vaultRoot) {
    return store.kernels.vault;
  }
  return new VaultKernel({
    vaultRoot: resolved,
    pointer: store.kernels.pointer,
  });
}

function parseExternalDbFile(
  rawText: string,
  expectedCategory: 'tables' | 'graphs',
  fallbackId: string,
  fallbackUpdatedAt: number
): { id: string; data: unknown; updatedAt: number } | null {
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.systemTable === true) return null;
    const expectedKind = expectedCategory === 'tables' ? USTD_KIND : USGD_KIND;
    if (obj.kind !== undefined && obj.kind !== expectedKind) return null;
    if (obj.category !== undefined && obj.category !== expectedCategory) return null;

    const rawId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : fallbackId;
    const safeId = sanitizeDatasetId(rawId);
    const updatedAt =
      typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
        ? obj.updatedAt
        : fallbackUpdatedAt;
    const data = obj.data !== undefined ? obj.data : obj;
    return { id: safeId, data, updatedAt };
  } catch {
    return null;
  }
}

/**
 * 双向同步 SQLite `datasets` 与磁盘 `.ustd` / `.usgd` 拆分文件产物：
 * 1. 扫描 `UniMaterials/tables/*.ustd`（跳过 `_system_*.ustd`）与 `UniMaterials/graphs/*.usgd`，
 *    若 SQLite 中缺失或磁盘文件 `updatedAt` 更新，则无损导入至 SQLite；
 * 2. 将 SQLite 中所有 `tables` 与 `graphs` 记录镜像写入 `.ustd` / `.usgd`；
 * 3. 返回 `{ tablesWritten, graphsWritten, imported, files }`。
 */
export function syncDatasetDbFiles(
  store: KernelDatasetStore,
  vaultRoot?: string
): SyncDatasetDbFilesResult {
  store.ensureMigrated();
  const vault = resolveVaultKernel(store, vaultRoot);
  let imported = 0;

  const scanAndImport = (
    dir: string,
    ext: string,
    category: 'tables' | 'graphs'
  ): void => {
    const entries = vault.listDir(dir);
    for (const entry of entries) {
      if (entry.type !== 'file' || !entry.name.endsWith(ext)) continue;
      if (isSystemTableFileName(entry.name)) continue;
      const fallbackId = entry.name.slice(0, -ext.length);
      if (!fallbackId) continue;

      const rawText = vault.readTextIfExists(entry.relPath);
      if (rawText === null) continue;
      const parsed = parseExternalDbFile(
        rawText,
        category,
        fallbackId,
        entry.mtimeMs ?? Date.now()
      );
      if (!parsed) continue;

      const existing = store.readEntry(category, parsed.id);
      if (!existing || parsed.updatedAt > existing.updatedAt) {
        const payload =
          parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)
            ? { ...(parsed.data as Record<string, unknown>), updatedAt: parsed.updatedAt }
            : parsed.data;
        store.save(category, parsed.id, payload, { skipFileMirror: true });
        imported += 1;
      }
    }
  };

  // 1. 先导入外部新增或更新的 .ustd / .usgd 文件，避免被旧 SQLite 数据覆盖
  scanAndImport(DATASET_TABLES_DIR, USTD_FILE_EXT, 'tables');
  scanAndImport(DATASET_GRAPHS_DIR, USGD_FILE_EXT, 'graphs');

  // 2. 将 SQLite 中的全部 tables 与 graphs 写入磁盘
  let tablesWritten = 0;
  let graphsWritten = 0;
  const files: string[] = [];

  for (const record of store.listEntries('tables')) {
    const rel = writeDatasetDbFile(vault, {
      category: 'tables',
      id: record.id,
      name: record.name,
      data: record.data,
      updatedAt: record.updatedAt,
    });
    if (rel) {
      tablesWritten += 1;
      files.push(rel);
    }
  }

  for (const record of store.listEntries('graphs')) {
    const rel = writeDatasetDbFile(vault, {
      category: 'graphs',
      id: record.id,
      name: record.name,
      data: record.data,
      updatedAt: record.updatedAt,
    });
    if (rel) {
      graphsWritten += 1;
      files.push(rel);
    }
  }

  return {
    tablesWritten,
    graphsWritten,
    imported,
    files,
  };
}
