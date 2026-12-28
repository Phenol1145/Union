/**
 * KernelDatasetStore — 统一数据集与虚拟文件夹 Kernel 持久层
 *
 * 严格遵循 DESCRIPTION.md 副作用边界（零裸 node:fs 导入）：
 * - 唯一权威真相源：DB Kernel（SQLite 表 `datasets` + `virtual_folders`），彻底终结
 *   `.unimap/datasets/` 与 `.unidataset/datasets/` 双路径裂脑；
 * - 无损一次性自动迁移：首次读/列前若 `kv_meta['datasets.migrated_from_legacy_json']` 缺失，
 *   经 `VaultKernel` 扫描 `.unimap/datasets/<category>/*.json`（优先）、`.unidataset/datasets/<category>/*.json`（不冲突补充）
 *   以及 `.unimap/datasets/virtual-folders.json` / `.unimap/virtual-folders.json` 无损导入至 DB Kernel；
 * - Pointer Kernel 对齐：
 *   - 每个 dataset 注册为 `kind = 'dataset.<category>'`，绑定稳定别名 `unidataset://<category>/<id>`；
 *   - 每个虚拟文件夹注册为 `kind = 'dataset.folder'`（别名 `unidataset://folder/<folderId>`），
 *     并通过 `PointerKernel.compose` 将归属其中的 dataset Pointer 组合进去（增删归属项同步刷新 `compose` 成员）。
 */
import { TensorStore } from './tensorStore.js';
import { createHash, randomUUID } from 'node:crypto';
import type {
  FileStat,
  IVaultFileSystem,
  WatcherSubscription,
} from '../../../unidataset/dist/index.js';
import type { EngineKernels, PointerNode } from '../kernels/index.js';
import {
  datasetDbFileRelPath,
  deleteDatasetDbFile,
  writeDatasetDbFile,
} from './dbFiles.js';

export const KERNEL_DATASET_CATEGORIES = [
  'tables',
  'graphs',
  'docs',
  'code',
  'literature',
  'web',
  'materials',
  'mixed',
] as const;

export type KernelDatasetCategory = (typeof KERNEL_DATASET_CATEGORIES)[number];

export const KERNEL_DATASET_CATEGORY_SET = new Set<string>(KERNEL_DATASET_CATEGORIES);

export const DATASET_FOLDER_KIND = 'dataset.folder';
export const DATASETS_MIGRATED_META_KEY = 'datasets.migrated_from_legacy_json';
const LEGACY_SORT_FOLDER = '.sort';
export const VIRTUAL_FOLDERS_FILE = '.unimap/datasets/virtual-folders.json';
export const LEGACY_ROOT_VIRTUAL_FOLDERS_FILE = '.unimap/virtual-folders.json';

export interface VirtualFolderItemRef {
  category: string;
  id: string;
}

export interface VirtualFolderEntry {
  id: string;
  name: string;
  /** 仅明确标记的历史分组属于系统。 */
  system?: boolean;
  items: VirtualFolderItemRef[];
  createdAt: number;
  updatedAt: number;
}

function isRetiredFolder(folder: VirtualFolderEntry | null): boolean {
  return folder?.id === LEGACY_SORT_FOLDER && folder.system === true;
}

const refKey = (item: VirtualFolderItemRef): string => `${item.category}\0${item.id}`;

/** Require the original system folder, an exact membership and the legacy payload marker.
 * The name on the record can predate a Vault rename. Never classify by the current Vault name.
 */
function isRetiredIndex(row: VirtualFolderItemRef, data: unknown, members: Set<string>): boolean {
  if (!members.has(refKey(row)) || !data || typeof data !== 'object') return false;
  const entry = data as Record<string, unknown>;
  if (entry.virtualFolder !== LEGACY_SORT_FOLDER || entry.id !== row.id || typeof entry.name !== 'string') return false;
  const slug = entry.name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '') || 'vault';
  return (row.category === 'tables' && row.id === `sort_table_${slug}`) ||
    (row.category === 'graphs' && row.id === `sort_graph_${slug}`);
}

export interface VirtualFoldersFile {
  folders: VirtualFolderEntry[];
}

export interface DatasetRecord {
  category: string;
  id: string;
  name: string;
  data: unknown;
  updatedAt: number;
  pointerId: string | null;
  filePath?: string;
}

export interface SaveDatasetResult {
  category: string;
  id: string;
  name: string;
  updatedAt: number;
  pointerId: string;
  filePath?: string;
}

export interface SaveDatasetOptions {
  skipFileMirror?: boolean;
}

export class DatasetStoreError extends Error {
  public readonly kind: 'invalid' | 'not-found' | 'conflict';
  constructor(kind: 'invalid' | 'not-found' | 'conflict', message: string) {
    super(message);
    this.name = 'DatasetStoreError';
    this.kind = kind;
  }
}

export function datasetKindFor(category: string): string {
  return `dataset.${category}`;
}

export function datasetAliasFor(category: string, id: string): string {
  return `unidataset://${category}/${id}`;
}

export function virtualFolderAliasFor(folderId: string): string {
  return `unidataset://folder/${folderId}`;
}

/** 清理数据集 ID：剔除路径段，保留字母/数字/Unicode文字/_/-，其余替换为 _ */
export function sanitizeDatasetId(raw: string): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new DatasetStoreError('invalid', '`id` 必须为非空字符串');
  }
  const base = raw.split(/[/\\]/).pop() ?? raw;
  const cleaned = base.replace(/[^\p{L}\p{N}_-]/gu, '_');
  return cleaned || 'dataset';
}

function assertCategory(category: string): string {
  if (!KERNEL_DATASET_CATEGORY_SET.has(category)) {
    throw new DatasetStoreError('invalid', `未知数据集分类: ${category}`);
  }
  return category;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function extractDatasetMeta(id: string, data: unknown): { name: string; updatedAt: number } {
  const now = Date.now();
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    const meta =
      obj.meta && typeof obj.meta === 'object' && !Array.isArray(obj.meta)
        ? (obj.meta as Record<string, unknown>)
        : undefined;
    const rawName = obj.name ?? obj.title ?? meta?.title ?? meta?.name;
    const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : id;
    const updatedAt =
      typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
        ? obj.updatedAt
        : typeof meta?.updatedAt === 'number' && Number.isFinite(meta.updatedAt)
          ? meta.updatedAt
          : now;
    return { name, updatedAt };
  }
  return { name: id, updatedAt: now };
}

export function normalizeVirtualFolderEntry(raw: unknown): VirtualFolderEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id || typeof r.name !== 'string' || !r.name) return null;
  const seen = new Set<string>();
  const items: VirtualFolderItemRef[] = [];
  if (Array.isArray(r.items)) {
    for (const it of r.items as unknown[]) {
      if (!it || typeof it !== 'object') continue;
      const ref = it as Record<string, unknown>;
      if (typeof ref.category !== 'string' || typeof ref.id !== 'string' || !ref.id.trim()) continue;
      const key = `${ref.category}\0${ref.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ category: ref.category, id: ref.id });
    }
  }
  return {
    id: r.id,
    name: r.name,
    system: r.system === true,
    items,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : Date.now(),
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : Date.now(),
  };
}

function parseVirtualFoldersJson(raw: string): VirtualFolderEntry[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray((parsed as VirtualFoldersFile)?.folders)
      ? ((parsed as VirtualFoldersFile).folders as unknown[])
      : Array.isArray(parsed)
        ? (parsed as unknown[])
        : [];
    return list
      .map(normalizeVirtualFolderEntry)
      .filter((x): x is VirtualFolderEntry => x !== null);
  } catch {
    return [];
  }
}

const DATASET_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS datasets (
    category TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (category, id)
  )`,
  `CREATE TABLE IF NOT EXISTS virtual_folders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_datasets_category ON datasets(category)`,
  `CREATE INDEX IF NOT EXISTS idx_datasets_updated ON datasets(updated_at)`,
];

interface RawDatasetRow {
  category: string;
  id: string;
  name: string;
  json: string;
  updated_at: number;
}

interface RawFolderRow {
  id: string;
  name: string;
  json: string;
  updated_at: number;
}

export class KernelDatasetStore {
  private migratedChecked = false;
  public readonly tensors: TensorStore;

  constructor(public readonly kernels: EngineKernels) {
    this.ensureSchema();
    this.tensors = new TensorStore(kernels.db, () => this.ensureMigrated());
  }

  private ensureSchema(): void {
    if (this.kernels.db.isClosed()) return;
    for (const sql of DATASET_SCHEMA_STATEMENTS) {
      this.kernels.db.sqlExec(sql);
    }
  }

  /**
   * 首次读取/列表/写入前检查是否已完成旧版双路径 JSON 无损迁移：
   * - 优先扫描 `.unimap/datasets/<category>/*.json`
   * - 补充扫描 `.unidataset/datasets/<category>/*.json`（不覆盖已有冲突项）
   * - 合并扫描 `.unimap/datasets/virtual-folders.json` 与 `.unimap/virtual-folders.json`
   * 全程经 `VaultKernel` 只读扫描并在单一 SQLite 事务内落盘与对齐 Pointer Kernel。
   */
  public ensureMigrated(): void {
    if (this.migratedChecked || this.kernels.db.isClosed()) return;
    this.ensureSchema();
    const db = this.kernels.db;
    if (db.getMeta(DATASETS_MIGRATED_META_KEY)) {
      this.migratedChecked = true;
      return;
    }

    const discoveredDatasets = new Map<
      string,
      { category: string; id: string; data: unknown }
    >();

    const scanLegacyDir = (baseDir: string, overrideExisting: boolean): void => {
      for (const category of KERNEL_DATASET_CATEGORIES) {
        const entries = this.kernels.vault.listDir(`${baseDir}/${category}`);
        for (const entry of entries) {
          if (entry.type !== 'file' || !entry.name.endsWith('.json')) continue;
          const rawId = entry.name.slice(0, -5);
          if (!rawId) continue;
          let id: string;
          try {
            id = sanitizeDatasetId(rawId);
          } catch {
            continue;
          }
          const key = `${category}\0${id}`;
          if (!overrideExisting && discoveredDatasets.has(key)) continue;
          const rawText = this.kernels.vault.readTextIfExists(entry.relPath);
          if (rawText === null) continue;
          try {
            const data = JSON.parse(rawText) as unknown;
            discoveredDatasets.set(key, { category, id, data });
          } catch {
            // 忽略损坏 JSON 文件
          }
        }
      }
    };

    // 1. `.unimap/datasets/` 优先，`.unidataset/datasets/` 补充
    scanLegacyDir('.unimap/datasets', true);
    scanLegacyDir('.unidataset/datasets', false);

    // 2. 合并历史虚拟文件夹（支持 .unimap/datasets/virtual-folders.json 与 .unimap/virtual-folders.json）
    const mergedFolders = new Map<string, VirtualFolderEntry>();
    for (const vfRel of [VIRTUAL_FOLDERS_FILE, LEGACY_ROOT_VIRTUAL_FOLDERS_FILE]) {
      const raw = this.kernels.vault.readTextIfExists(vfRel);
      if (raw === null) continue;
      for (const folder of parseVirtualFoldersJson(raw)) {
        const existing = mergedFolders.get(folder.id);
        if (!existing) {
          mergedFolders.set(folder.id, folder);
        } else {
          const seen = new Set(existing.items.map((it) => `${it.category}\0${it.id}`));
          for (const it of folder.items) {
            const k = `${it.category}\0${it.id}`;
            if (!seen.has(k)) {
              seen.add(k);
              existing.items.push(it);
            }
          }
          existing.updatedAt = Math.max(existing.updatedAt, folder.updatedAt);
        }
      }
    }

    let importedDatasets = 0;
    let importedFolders = 0;
    const now = Date.now();

    db.transaction(() => {
      for (const { category, id, data } of discoveredDatasets.values()) {
        const existsRow = db.sqlQuery<{ one: number }>(
          'SELECT 1 AS one FROM datasets WHERE category = ? AND id = ?',
          [category, id]
        );
        if (existsRow.length > 0) continue;
        this.saveDatasetInternal(category, id, data);
        importedDatasets += 1;
      }

      for (const folder of mergedFolders.values()) {
        const existsRow = db.sqlQuery<{ one: number }>(
          'SELECT 1 AS one FROM virtual_folders WHERE id = ?',
          [folder.id]
        );
        if (existsRow.length > 0) continue;
        this.upsertVirtualFolderInternal(folder);
        importedFolders += 1;
      }

      db.setMeta(DATASETS_MIGRATED_META_KEY, {
        migratedAt: now,
        importedDatasets,
        importedFolders,
      });
    });

    this.migratedChecked = true;
  }

  // ---------- Pointer Kernel 同步原语（须位于事务内） ----------

  private syncDatasetPointer(
    category: string,
    id: string,
    name: string,
    jsonStr: string,
    updatedAt: number
  ): PointerNode {
    const kind = datasetKindFor(category);
    const alias = datasetAliasFor(category, id);
    const contentHash = sha256(jsonStr);
    const props: Record<string, unknown> = {
      category,
      datasetId: id,
      name,
      updatedAt,
    };

    const existing = this.kernels.pointer.resolve(alias);
    if (existing) {
      const updated = this.kernels.pointer.updateNode(existing.id, {
        kind,
        label: name,
        props,
        replaceProps: true,
        contentHash,
      });
      this.kernels.pointer.bindAlias(updated.id, alias);
      return updated;
    }

    return this.kernels.pointer.createAtom({
      kind,
      label: name,
      props,
      contentHash,
      alias,
    });
  }

  private syncVirtualFolderPointer(folder: VirtualFolderEntry): PointerNode {
    const alias = virtualFolderAliasFor(folder.id);
    const seenPtrIds = new Set<string>();
    const members: Array<{ id: string; orderIndex: number; props: Record<string, unknown> }> = [];

    for (const item of folder.items) {
      const dsNode = this.kernels.pointer.resolve(datasetAliasFor(item.category, item.id));
      if (!dsNode || seenPtrIds.has(dsNode.id)) continue;
      seenPtrIds.add(dsNode.id);
      members.push({
        id: dsNode.id,
        orderIndex: members.length,
        props: {
          role: 'dataset',
          category: item.category,
          datasetId: item.id,
        },
      });
    }

    const props: Record<string, unknown> = {
      folderId: folder.id,
      name: folder.name,
      system: folder.system === true,
      itemCount: folder.items.length,
      createdAt: folder.createdAt,
      updatedAt: folder.updatedAt,
    };

    const existing = this.kernels.pointer.resolve(alias);
    if (existing) {
      const composed = this.kernels.pointer.compose({
        existingId: existing.id,
        kind: DATASET_FOLDER_KIND,
        label: folder.name,
        members,
        replaceMembers: true,
        props,
      });
      this.kernels.pointer.bindAlias(composed.id, alias);
      return composed;
    }

    return this.kernels.pointer.compose({
      kind: DATASET_FOLDER_KIND,
      label: folder.name,
      alias,
      members,
      props,
    });
  }

  private saveDatasetInternal(category: string, id: string, data: unknown): SaveDatasetResult {
    const { name, updatedAt } = extractDatasetMeta(id, data);
    const jsonStr = JSON.stringify(data);
    if (category === 'tables') {
      this.tensors.sync(id);
      this.tensors.record(id, jsonStr);
    }
    this.kernels.db.sqlExec(
      `INSERT INTO datasets (category, id, name, json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(category, id) DO UPDATE SET
         name = excluded.name,
         json = excluded.json,
         updated_at = excluded.updated_at`,
      [category, id, name, jsonStr, updatedAt]
    );
    const ptrNode = this.syncDatasetPointer(category, id, name, jsonStr, updatedAt);
    return { category, id, name, updatedAt, pointerId: ptrNode.id };
  }

  private upsertVirtualFolderInternal(folder: VirtualFolderEntry): VirtualFolderEntry {
    const normalized = normalizeVirtualFolderEntry(folder);
    if (!normalized) {
      throw new DatasetStoreError('invalid', '无效的虚拟文件夹对象');
    }
    this.kernels.db.sqlExec(
      `INSERT INTO virtual_folders (id, name, json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         json = excluded.json,
         updated_at = excluded.updated_at`,
      [normalized.id, normalized.name, JSON.stringify(normalized), normalized.updatedAt]
    );
    this.syncVirtualFolderPointer(normalized);
    return normalized;
  }

  private readVisibleFolders(): VirtualFolderEntry[] {
    const rows = this.kernels.db.sqlQuery<RawFolderRow>(
      'SELECT id, name, json, updated_at FROM virtual_folders ORDER BY rowid ASC'
    );
    const folders: VirtualFolderEntry[] = [];
    for (const row of rows) {
      try {
        const entry = normalizeVirtualFolderEntry(JSON.parse(row.json));
        if (entry && !isRetiredFolder(entry)) folders.push(entry);
      } catch {
        // 跳过损坏行
      }
    }
    folders.sort((a, b) => {
      const aSort = a.system ? 0 : 1;
      const bSort = b.system ? 0 : 1;
      if (aSort !== bSort) return aSort - bSort;
      return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
    });
    return folders;
  }

  // ---------- Dataset 统一 CRUD ----------

  /** 列出数据集载荷（可选按 category 过滤） */
  public list(category?: string): unknown[] {
    return this.listEntries(category).map((entry) => entry.data);
  }

  /** 列出完整数据集记录（含 category / id / name / updatedAt / pointerId） */
  public listEntries(category?: string): DatasetRecord[] {
    this.ensureMigrated();
    if (category !== undefined) {
      assertCategory(category);
    }
    const rows =
      category !== undefined
        ? this.kernels.db.sqlQuery<RawDatasetRow>(
            'SELECT category, id, name, json, updated_at FROM datasets WHERE category = ? ORDER BY id ASC',
            [category]
          )
        : this.kernels.db.sqlQuery<RawDatasetRow>(
            'SELECT category, id, name, json, updated_at FROM datasets ORDER BY category ASC, id ASC'
          );

    const members = this.retiredMembers();
    const out: DatasetRecord[] = [];
    for (const row of rows) {
      try {
        const data = JSON.parse(row.json) as unknown;
        if (isRetiredIndex(row, data, members)) continue;
        const ptr = this.kernels.pointer.resolve(datasetAliasFor(row.category, row.id));
        const filePath = datasetDbFileRelPath(row.category, row.id);
        out.push({
          category: row.category,
          id: row.id,
          name: row.name,
          data,
          updatedAt: Number(row.updated_at),
          pointerId: ptr?.id ?? null,
          ...(filePath ? { filePath } : {}),
        });
      } catch {
        // 跳过损坏行
      }
    }
    return out;
  }

  /** 读取单个数据集载荷；不存在返回 null */
  public read(category: string, id: string): unknown | null {
    return this.readEntry(category, id)?.data ?? null;
  }

  /** 读取单个完整数据集记录；不存在返回 null */
  public readEntry(category: string, id: string, options?: { visibleOnly?: boolean }): DatasetRecord | null {
    this.ensureMigrated();
    assertCategory(category);
    const cleanId = sanitizeDatasetId(id);
    const rows = this.kernels.db.sqlQuery<RawDatasetRow>(
      'SELECT category, id, name, json, updated_at FROM datasets WHERE category = ? AND id = ?',
      [category, cleanId]
    );
    if (rows.length === 0) return null;
    const row = rows[0];
    const data: unknown = JSON.parse(row.json);
    if (options?.visibleOnly && isRetiredIndex(row, data, this.retiredMembers())) return null;
    const ptr = this.kernels.pointer.resolve(datasetAliasFor(row.category, row.id));
    const filePath = datasetDbFileRelPath(row.category, row.id);
    return {
      category: row.category,
      id: row.id,
      name: row.name,
      data,
      updatedAt: Number(row.updated_at),
      pointerId: ptr?.id ?? null,
      ...(filePath ? { filePath } : {}),
    };
  }

  public exists(category: string, id: string): boolean {
    this.ensureMigrated();
    assertCategory(category);
    const cleanId = sanitizeDatasetId(id);
    const rows = this.kernels.db.sqlQuery<{ one: number }>(
      'SELECT 1 AS one FROM datasets WHERE category = ? AND id = ?',
      [category, cleanId]
    );
    return rows.length > 0;
  }

  public getPointerId(category: string, id: string): string | null {
    this.ensureMigrated();
    assertCategory(category);
    const cleanId = sanitizeDatasetId(id);
    return this.kernels.pointer.resolve(datasetAliasFor(category, cleanId))?.id ?? null;
  }

  /** 原子保存数据集并同步 Pointer Kernel（若已被虚拟文件夹引用则同步刷新 compose 成员；tables/graphs 自动镜像落盘 .ustd/.usgd） */
  public save(
    category: string,
    id: string,
    data: unknown,
    options?: SaveDatasetOptions
  ): SaveDatasetResult {
    this.ensureMigrated();
    assertCategory(category);
    if (data === undefined) {
      throw new DatasetStoreError('invalid', '`data` 必填');
    }
    const cleanId = sanitizeDatasetId(id);
    const saved = this.kernels.db.transaction(() => {
      const res = this.saveDatasetInternal(category, cleanId, data);
      // 若存在引用该数据集的虚拟文件夹，同步刷新其 Pointer compose 成员
      const folders = this.readVisibleFolders();
      for (const folder of folders) {
        if (folder.items.some((it) => it.category === category && it.id === cleanId)) {
          this.syncVirtualFolderPointer(folder);
        }
      }
      return res;
    });

    const filePath = datasetDbFileRelPath(category, cleanId);
    if (filePath) {
      saved.filePath = filePath;
      if (options?.skipFileMirror !== true) {
        writeDatasetDbFile(this.kernels.vault, {
          category,
          id: cleanId,
          name: saved.name,
          data,
          updatedAt: saved.updatedAt,
        });
      }
    }
    return saved;
  }

  /** 原子删除数据集并清理 Pointer Kernel 节点（级联清理别名与 CONTAINS 边；同步清理 .ustd/.usgd 镜像文件） */
  public delete(category: string, id: string): { id: string; deleted: boolean } {
    this.ensureMigrated();
    assertCategory(category);
    const cleanId = sanitizeDatasetId(id);
    const result = this.kernels.db.transaction(() => {
      if (category === 'tables') {
        this.tensors.sync(cleanId);
        this.tensors.record(cleanId, null);
      }
      const res = this.kernels.db.sqlExec(
        'DELETE FROM datasets WHERE category = ? AND id = ?',
        [category, cleanId]
      );
      const ptr = this.kernels.pointer.resolve(datasetAliasFor(category, cleanId));
      if (ptr) {
        this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [ptr.id]);
      }
      return { id: cleanId, deleted: Number(res.changes) > 0 };
    });

    if (result.deleted) {
      deleteDatasetDbFile(this.kernels.vault, category, cleanId);
    }
    return result;
  }

  public restoreTable(id: string, revision: number, expected: number): SaveDatasetResult {
    const key = sanitizeDatasetId(id);
    this.ensureMigrated();
    const { saved, data } = this.kernels.db.transaction(() => {
      const data = this.tensors.original(key, revision, expected);
      return { saved: this.save('tables', key, data, { skipFileMirror: true }), data };
    });
    writeDatasetDbFile(this.kernels.vault, {
      category: 'tables', id: key, name: saved.name, data, updatedAt: saved.updatedAt,
    });
    return saved;
  }

  // ---------- 虚拟文件夹管理 ----------

  private retiredMembers(): Set<string> {
    const legacy = this.getVirtualFolder(LEGACY_SORT_FOLDER);
    return new Set(legacy && isRetiredFolder(legacy) ? legacy.items.map(refKey) : []);
  }

  // A retired item may be linked from a user folder. Hide only confirmed derived
  // records. Keep missing links and user-created items with similar names.
  private retiredLinks(folders: VirtualFolderEntry[]): Set<string> {
    const candidates = this.retiredMembers();
    const hidden = new Set<string>();
    if (!candidates.size) return hidden;
    for (const folder of folders) for (const ref of folder.items) {
      const key = refKey(ref);
      if (!candidates.has(key) || (ref.category !== 'tables' && ref.category !== 'graphs')) continue;
      try {
        if (isRetiredIndex(ref, this.read(ref.category, ref.id), candidates)) hidden.add(key);
      } catch { /* a broken link cannot prove ownership */ }
      candidates.delete(key);
    }
    return hidden;
  }

  public listVirtualFolders(): VirtualFolderEntry[] {
    this.ensureMigrated();
    const folders = this.readVisibleFolders();
    const hidden = this.retiredLinks(folders);
    if (hidden.size) for (const f of folders) f.items = f.items.filter(ref => !hidden.has(refKey(ref)));
    return folders;
  }

  public getVirtualFolder(folderId: string): VirtualFolderEntry | null {
    this.ensureMigrated();
    const rows = this.kernels.db.sqlQuery<RawFolderRow>(
      'SELECT id, name, json, updated_at FROM virtual_folders WHERE id = ?',
      [folderId]
    );
    if (rows.length === 0) return null;
    try {
      return normalizeVirtualFolderEntry(JSON.parse(rows[0].json));
    } catch {
      return null;
    }
  }

  public createVirtualFolder(nameInput: string): VirtualFolderEntry {
    this.ensureMigrated();
    const name = typeof nameInput === 'string' ? nameInput.trim() : '';
    if (!name) {
      throw new DatasetStoreError('invalid', '`name` 必须为非空字符串');
    }
    if (name === LEGACY_SORT_FOLDER) {
      throw new DatasetStoreError('invalid', '`.sort` 为系统保留虚拟文件夹，不能重复创建');
    }
    return this.kernels.db.transaction(() => {
      const existing = this.readVisibleFolders();
      if (existing.some((f) => f.name === name || f.id === name)) {
        throw new DatasetStoreError('conflict', `同名虚拟文件夹已存在: ${name}`);
      }
      const now = Date.now();
      const folder: VirtualFolderEntry = {
        id: `vf-${randomUUID().slice(0, 8)}`,
        name,
        system: false,
        items: [],
        createdAt: now,
        updatedAt: now,
      };
      return this.upsertVirtualFolderInternal(folder);
    });
  }

  public upsertVirtualFolder(folder: VirtualFolderEntry): VirtualFolderEntry {
    this.ensureMigrated();
    return this.kernels.db.transaction(() => this.upsertVirtualFolderInternal(folder));
  }

  /** 整体替换虚拟文件夹列表（兼容 writeVirtualFolders 语义，同步维护 Pointer Kernel） */
  public replaceVirtualFolders(folders: VirtualFolderEntry[]): VirtualFolderEntry[] {
    this.ensureMigrated();
    return this.kernels.db.transaction(() => {
      const existing = this.readVisibleFolders();
      const incomingNormalized = folders
        .map(normalizeVirtualFolderEntry)
        .filter((x): x is VirtualFolderEntry => x !== null);
      const keepIds = new Set(incomingNormalized.map((f) => f.id));

      for (const old of existing) {
        if (!keepIds.has(old.id)) {
          this.kernels.db.sqlExec('DELETE FROM virtual_folders WHERE id = ?', [old.id]);
          const ptr = this.kernels.pointer.resolve(virtualFolderAliasFor(old.id));
          if (ptr) {
            this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [ptr.id]);
          }
        }
      }

      const hidden = this.retiredLinks(existing);
      for (const folder of incomingNormalized) {
        if (hidden.size) {
          const prior = existing.find(f => f.id === folder.id);
          const supplied = new Set(folder.items.map(refKey));
          prior?.items.forEach((ref, index) => {
            if (hidden.has(refKey(ref)) && !supplied.has(refKey(ref))) folder.items.splice(index, 0, ref);
          });
        }
        this.upsertVirtualFolderInternal(folder);
      }

      return this.listVirtualFolders();
    });
  }

  public assignVirtualFolder(
    folderId: string,
    category: string,
    id: string
  ): VirtualFolderEntry[] {
    this.ensureMigrated();
    if (typeof folderId !== 'string' || !folderId) {
      throw new DatasetStoreError('invalid', '`folderId` 必填');
    }
    assertCategory(category);
    const cleanId = sanitizeDatasetId(id);

    return this.kernels.db.transaction(() => {
      const folder = this.getVirtualFolder(folderId);
      if (!folder || isRetiredFolder(folder)) {
        throw new DatasetStoreError('not-found', `虚拟文件夹不存在: ${folderId}`);
      }
      if (!folder.items.some((it) => it.category === category && it.id === cleanId)) {
        folder.items.push({ category, id: cleanId });
        folder.updatedAt = Date.now();
        this.upsertVirtualFolderInternal(folder);
      } else {
        // 幂等调用也确保 compose 边与最新 dataset Pointer 对齐
        this.syncVirtualFolderPointer(folder);
      }
      return this.listVirtualFolders();
    });
  }

  public removeFromVirtualFolder(
    folderId: string,
    category: string,
    id: string
  ): VirtualFolderEntry[] {
    this.ensureMigrated();
    if (typeof folderId !== 'string' || !folderId) {
      throw new DatasetStoreError('invalid', '`folderId` 必填');
    }
    const cleanId = sanitizeDatasetId(id);

    return this.kernels.db.transaction(() => {
      const folder = this.getVirtualFolder(folderId);
      if (!folder || isRetiredFolder(folder)) {
        throw new DatasetStoreError('not-found', `虚拟文件夹不存在: ${folderId}`);
      }
      const before = folder.items.length;
      folder.items = folder.items.filter(
        (it) => !(it.category === category && it.id === cleanId)
      );
      if (folder.items.length !== before) {
        folder.updatedAt = Date.now();
        this.upsertVirtualFolderInternal(folder);
      }
      return this.listVirtualFolders();
    });
  }
}

// ---------- DatasetHub / UniPointerService 透明桥接适配器 ----------

const KERNEL_DATASET_PREFIXES = ['.unidataset/datasets', '.unimap/datasets'] as const;

function normalizeSlashPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function parseDatasetFsFilePath(
  rawPath: string
): { prefix: string; category: string; id: string } | null {
  const norm = normalizeSlashPath(rawPath);
  for (const prefix of KERNEL_DATASET_PREFIXES) {
    const withSlash = `${prefix}/`;
    if (!norm.startsWith(withSlash) || !norm.endsWith('.json')) continue;
    const rest = norm.slice(withSlash.length, -5);
    const slashIdx = rest.indexOf('/');
    if (slashIdx <= 0) continue;
    const category = rest.slice(0, slashIdx);
    const rawId = rest.slice(slashIdx + 1);
    if (!KERNEL_DATASET_CATEGORY_SET.has(category) || !rawId || rawId.includes('/')) continue;
    return { prefix, category, id: rawId };
  }
  return null;
}

function parseDatasetFsDirPath(
  rawPath: string
): { prefix: string; category?: string } | null {
  const norm = normalizeSlashPath(rawPath);
  for (const prefix of KERNEL_DATASET_PREFIXES) {
    if (norm === prefix) return { prefix };
    const withSlash = `${prefix}/`;
    if (norm.startsWith(withSlash)) {
      const rest = norm.slice(withSlash.length);
      if (KERNEL_DATASET_CATEGORY_SET.has(rest)) {
        return { prefix, category: rest };
      }
    }
  }
  return null;
}

/**
 * 将 `IVaultFileSystem` 包装为 Kernel-backed 数据集视图：
 * - 所有 `.unidataset/datasets/<category>/<id>.json` 与 `.unimap/datasets/<category>/<id>.json`
 *   的读写/列举/删除一律透明路由至 `KernelDatasetStore`（DB Kernel + Pointer Kernel），
 *   绝不在磁盘上写入裂脑双路径 JSON 文件；
 * - 其余普通 Vault 文件（.um 导图、二进制素材等）原样透传给底层 `baseFs`。
 */
export function createKernelDatasetFs(
  baseFs: IVaultFileSystem,
  store: KernelDatasetStore
): IVaultFileSystem {
  return {
    async readText(filePath: string): Promise<string> {
      const parsed = parseDatasetFsFilePath(filePath);
      if (parsed) {
        const data = store.read(parsed.category, parsed.id);
        if (data === null) {
          const err = new Error(`ENOENT: dataset not found (${filePath})`) as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        }
        return JSON.stringify(data, null, 2);
      }
      return baseFs.readText(filePath);
    },

    async writeText(filePath: string, content: string): Promise<void> {
      const parsed = parseDatasetFsFilePath(filePath);
      if (parsed) {
        const data = JSON.parse(content) as unknown;
        store.save(parsed.category, parsed.id, data);
        return;
      }
      return baseFs.writeText(filePath, content);
    },

    async readBinary(filePath: string): Promise<Uint8Array> {
      return baseFs.readBinary(filePath);
    },

    async writeBinary(filePath: string, data: Uint8Array): Promise<void> {
      return baseFs.writeBinary(filePath, data);
    },

    async exists(filePath: string): Promise<boolean> {
      const parsed = parseDatasetFsFilePath(filePath);
      if (parsed) {
        return store.exists(parsed.category, parsed.id);
      }
      if (parseDatasetFsDirPath(filePath)) {
        return true;
      }
      return baseFs.exists(filePath);
    },

    async stat(filePath: string): Promise<FileStat | null> {
      const parsed = parseDatasetFsFilePath(filePath);
      if (parsed) {
        const entry = store.readEntry(parsed.category, parsed.id);
        if (!entry) return null;
        return {
          isFile: true,
          isDirectory: false,
          size: Buffer.byteLength(JSON.stringify(entry.data), 'utf8'),
          mtime: entry.updatedAt,
        };
      }
      if (parseDatasetFsDirPath(filePath)) {
        return {
          isFile: false,
          isDirectory: true,
          size: 0,
          mtime: Date.now(),
        };
      }
      return baseFs.stat(filePath);
    },

    async listFiles(dirPath: string, recursive?: boolean): Promise<string[]> {
      const dirInfo = parseDatasetFsDirPath(dirPath);
      if (dirInfo) {
        const entries = store.listEntries(dirInfo.category);
        return entries.map((e) => `${dirInfo.prefix}/${e.category}/${e.id}.json`);
      }
      return baseFs.listFiles(dirPath, recursive);
    },

    async deleteFile(filePath: string): Promise<void> {
      const parsed = parseDatasetFsFilePath(filePath);
      if (parsed) {
        store.delete(parsed.category, parsed.id);
        return;
      }
      return baseFs.deleteFile(filePath);
    },

    async mkdirp(dirPath: string): Promise<void> {
      if (parseDatasetFsDirPath(dirPath)) {
        return;
      }
      return baseFs.mkdirp(dirPath);
    },

    async resolveResourceUrl(filePath: string): Promise<string> {
      return baseFs.resolveResourceUrl(filePath);
    },

    watch(
      pattern: string,
      onChange: (filePath: string, type: 'created' | 'updated' | 'deleted') => void
    ): WatcherSubscription {
      return baseFs.watch(pattern, onChange);
    },
  };
}
