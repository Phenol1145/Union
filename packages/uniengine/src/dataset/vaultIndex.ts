/**
 * Vault 索引与虚拟文件夹（.sort）
 *
 * 为每个 Vault 在 KernelDatasetStore（DB Kernel + Pointer Kernel）中维护单一权威真相源：
 * - 虚拟文件夹（`virtual_folders` 表 + `dataset.folder` Pointer `compose`）：系统 `.sort` + 用户自建
 * - 与 Vault 同名的 TableDB（`tables/sort_table_<slug>`）：名称/类型/路径/分类/更新时间
 * - 与 Vault 同名的 GraphDB（`graphs/sort_graph_<slug>`）：Vault → Folder/Map/DB 包含关系图谱
 *
 * routine ensure 只补缺不覆盖（用户手工编辑的行保留）；rebuild: true 才全量重建行数据。
 * 文件夹导入（importFolderAsVault）：初始化 Vault 元数据、干净扫描、可选创建根导图、
 * 并以 rebuild 语义建立 .sort 索引。
 */
import * as fs from 'node:fs/promises';
import type * as fsSync from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createEngineKernels, type VaultKernel } from '../kernels/index.js';
import { UniVault, VaultRegistry } from '../vault/index.js';
import {
  KernelDatasetStore,
  SORT_FOLDER_ID,
  VIRTUAL_FOLDERS_FILE,
  datasetAliasFor,
  type VirtualFolderEntry,
  type VirtualFolderItemRef,
  type VirtualFoldersFile,
} from './store.js';

export {
  SORT_FOLDER_ID,
  VIRTUAL_FOLDERS_FILE,
  type VirtualFolderEntry,
  type VirtualFolderItemRef,
  type VirtualFoldersFile,
};

// ---------- 契约 ----------

export interface VaultSortIndexResult {
  vaultName: string;
  tableId: string;
  graphId: string;
  indexedItems: number;
}

export interface VaultIndexKernelOptions {
  /** 可选复用既有 KernelDatasetStore（Gateway 模式直传，避免重复建连接） */
  datasetStore?: KernelDatasetStore;
  /** 可选复用既有 VaultKernel */
  vaultKernel?: VaultKernel;
}

export interface EnsureVaultSortIndexOptions extends VaultIndexKernelOptions {
  rebuild?: boolean;
}

export interface ImportFolderAsVaultOptions {
  /** Vault 展示名（缺省取文件夹 basename） */
  name?: string;
  /** 无任何 .um/.olook 时是否创建根概览导图 <vaultName>.um（默认 true；绝不覆盖既有文件） */
  createRootMap?: boolean;
  /** 全局 Vault 注册表（传入时导入即登记） */
  registry?: VaultRegistry;
}

export interface ImportFolderAsVaultResult extends VaultSortIndexResult {
  root: string;
  mapCount: number;
  /** 本次导入是否创建了根概览导图 */
  createdRootMap: boolean;
}

/** 扫描时跳过的目录（隐藏目录另行统一跳过） */
const SCAN_SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build', '.git', '.unimap', '.unidataset']);

// ---------- id 派生 ----------

/** 名称 → 确定性安全 slug（保留中日韩文字与字母数字，其余折叠为 _） */
export function vaultSlug(name: string): string {
  const slug = String(name)
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
  return slug || 'vault';
}

/** 与 Vault 同名的 .sort TableDB id */
export function sortTableId(vaultName: string): string {
  return `sort_table_${vaultSlug(vaultName)}`;
}

/** 与 Vault 同名的 .sort GraphDB id */
export function sortGraphId(vaultName: string): string {
  return `sort_graph_${vaultSlug(vaultName)}`;
}

// ---------- KernelDatasetStore 作用域辅助 ----------

async function withDatasetStore<T>(
  vaultRoot: string,
  options: VaultIndexKernelOptions | undefined,
  fn: (store: KernelDatasetStore, vaultKernel: VaultKernel) => Promise<T> | T
): Promise<T> {
  if (options?.datasetStore) {
    return await fn(options.datasetStore, options.vaultKernel ?? options.datasetStore.kernels.vault);
  }
  const root = path.resolve(vaultRoot);
  const kernels = createEngineKernels({
    dbPath: path.join(root, '.unimap', 'kernels.db'),
    vaultRoot: root,
  });
  try {
    const store = new KernelDatasetStore(kernels);
    return await fn(store, options?.vaultKernel ?? kernels.vault);
  } finally {
    kernels.dispose();
  }
}

// ---------- 虚拟文件夹读写（唯一真相源：DB Kernel + Pointer Kernel） ----------

/** 读取虚拟文件夹结构（自动无损迁移历史 JSON，来源为 DB Kernel） */
export async function readVirtualFolders(
  vaultRoot: string,
  options?: VaultIndexKernelOptions
): Promise<VirtualFoldersFile> {
  return withDatasetStore(vaultRoot, options, (store) => ({
    folders: store.listVirtualFolders(),
  }));
}

/** 原子写回虚拟文件夹结构至 DB Kernel + Pointer Kernel */
export async function writeVirtualFolders(
  vaultRoot: string,
  folders: VirtualFolderEntry[],
  options?: VaultIndexKernelOptions
): Promise<void> {
  await withDatasetStore(vaultRoot, options, (store) => {
    store.replaceVirtualFolders(folders);
  });
}

// ---------- Vault 结构扫描 ----------

export type VaultIndexKind = 'folder' | 'map' | 'db';

export interface VaultIndexEntry {
  name: string;
  kind: VaultIndexKind;
  /** vault 相对路径（正斜杠；DB 为 `unidataset://<category>/<id>` Pointer URI） */
  path: string;
  /** DB 条目的数据集分类；folder/map 为空串 */
  category: string;
  updatedAt: number;
  /** 父目录相对路径（根为空串；用于 GraphDB contains 边） */
  parent: string;
}

function walkVaultWithKernel(
  vaultKernel: VaultKernel,
  relDir: string,
  out: VaultIndexEntry[]
): void {
  const entries = vaultKernel.listDir(relDir);
  for (const entry of entries) {
    if (entry.name.startsWith('.') || SCAN_SKIP_DIRS.has(entry.name)) continue;
    if (entry.type === 'dir') {
      // 跳过数据集拆分文件镜像目录（UniMaterials/tables、UniMaterials/graphs），避免与 DB 条目重复计数
      if (entry.relPath === 'UniMaterials/tables' || entry.relPath === 'UniMaterials/graphs') {
        continue;
      }
      // 若 UniMaterials 目录仅包含自动生成的 tables/graphs 镜像子目录，不作为独立用户目录重复计入
      if (entry.relPath === 'UniMaterials') {
        const sub = vaultKernel
          .listDir('UniMaterials')
          .filter((child) => !child.name.startsWith('.') && !SCAN_SKIP_DIRS.has(child.name));
        if (
          sub.length > 0 &&
          sub.every((child) => child.type === 'dir' && (child.name === 'tables' || child.name === 'graphs'))
        ) {
          continue;
        }
      }
      out.push({
        name: entry.name,
        kind: 'folder',
        path: entry.relPath,
        category: '',
        updatedAt: entry.mtimeMs ?? 0,
        parent: relDir,
      });
      walkVaultWithKernel(vaultKernel, entry.relPath, out);
    } else if (
      entry.type === 'file' &&
      (entry.name.endsWith('.um') || entry.name.endsWith('.olook') || entry.name.endsWith('.mmd'))
    ) {
      out.push({
        name: entry.name,
        kind: 'map',
        path: entry.relPath,
        category: '',
        updatedAt: entry.mtimeMs ?? 0,
        parent: relDir,
      });
    }
  }
}

/**
 * 干净扫描 Vault：递归非隐藏目录（跳过 node_modules/dist/out 等）+
 * `.um`/`.olook`/`.mmd` 导图 + `KernelDatasetStore` 中非 .sort 索引库的数据集。
 */
export async function scanVaultStructure(
  vaultRoot: string,
  vaultName: string,
  options?: VaultIndexKernelOptions
): Promise<VaultIndexEntry[]> {
  return withDatasetStore(vaultRoot, options, (store, vaultKernel) => {
    const out: VaultIndexEntry[] = [];
    walkVaultWithKernel(vaultKernel, '', out);

    const tableId = sortTableId(vaultName);
    const graphId = sortGraphId(vaultName);
    const datasets = store.listEntries();
    for (const ds of datasets) {
      if (ds.id === tableId || ds.id === graphId) continue;
      out.push({
        name: ds.name,
        kind: 'db',
        path: datasetAliasFor(ds.category, ds.id),
        category: ds.category,
        updatedAt: ds.updatedAt,
        parent: '',
      });
    }

    out.sort((a, b) => a.path.localeCompare(b.path));
    return out;
  });
}

// ---------- .sort 索引库构造 ----------

function isoTime(ms: number): string {
  return ms > 0 ? new Date(ms).toISOString() : '';
}

/** 与 Vault 同名的 .sort TableDB 载荷（名称/类型/路径/分类/更新时间） */
export function buildSortTablePayload(
  vaultName: string,
  entries: VaultIndexEntry[],
  now: number
): Record<string, unknown> {
  return {
    id: sortTableId(vaultName),
    name: vaultName,
    virtualFolder: SORT_FOLDER_ID,
    columns: [
      { id: 'name', name: '名称' },
      { id: 'kind', name: '类型' },
      { id: 'path', name: '路径' },
      { id: 'category', name: '分类' },
      { id: 'updatedAt', name: '更新时间' },
    ],
    rows: entries.map((e, i) => ({
      id: `r${i + 1}`,
      cells: {
        name: e.name,
        kind: e.kind,
        path: e.path,
        category: e.category,
        updatedAt: isoTime(e.updatedAt),
      },
    })),
    createdAt: now,
    updatedAt: now,
  };
}

/** 与 Vault 同名的 .sort GraphDB 载荷（Vault → Folder/Map/DB contains 包含图谱） */
export function buildSortGraphPayload(
  vaultName: string,
  entries: VaultIndexEntry[],
  now: number
): Record<string, unknown> {
  const nodes: Array<Record<string, unknown>> = [
    { id: 'vault', typeIds: ['vault'], label: vaultName, props: {} },
  ];
  const edges: Array<Record<string, unknown>> = [];
  const nodeIdOf = new Map<string, string>();
  for (const e of entries) {
    const nodeId = `${e.kind}:${e.path}`;
    nodeIdOf.set(e.path, nodeId);
    nodes.push({
      id: nodeId,
      typeIds: [e.kind],
      label: e.name,
      props: { path: e.path, ...(e.category ? { category: e.category } : {}) },
    });
  }
  for (const e of entries) {
    const parentNodeId = e.parent ? nodeIdOf.get(e.parent) : undefined;
    edges.push({
      id: `e${edges.length + 1}`,
      typeId: 'contains',
      from: parentNodeId ?? 'vault',
      to: nodeIdOf.get(e.path)!,
    });
  }
  return {
    id: sortGraphId(vaultName),
    name: vaultName,
    virtualFolder: SORT_FOLDER_ID,
    nodeTypes: [
      { id: 'vault', name: 'Vault', color: '#3b82f6' },
      { id: 'folder', name: 'Folder', color: '#f59e0b' },
      { id: 'map', name: 'Map', color: '#10b981' },
      { id: 'db', name: 'DB', color: '#a21caf' },
    ],
    edgeTypes: [{ id: 'contains', name: 'contains', directed: true }],
    nodes,
    edges,
    createdAt: now,
    updatedAt: now,
  };
}

function vaultNameOf(vaultKernel: VaultKernel, fallback: string): string {
  const raw = vaultKernel.readTextIfExists('.unimap/vault.json');
  if (raw !== null) {
    try {
      const meta = JSON.parse(raw) as { name?: unknown };
      if (typeof meta.name === 'string' && meta.name.trim()) return meta.name.trim();
    } catch {
      // 未初始化或损坏：用传入 fallback
    }
  }
  return fallback;
}

/**
 * 确保 Vault 拥有 `.sort` 虚拟文件夹与同名 TableDB + GraphDB（落盘至 DB Kernel + Pointer Kernel）：
 * - `.sort` 条目与两库的 items 链接：缺则补；
 * - TableDB / GraphDB 行数据：仅在缺失或 rebuild: true 时初始化（routine ensure 不覆盖用户编辑行）。
 */
export async function ensureVaultSortIndex(
  vaultRoot: string,
  vaultNameInput?: string,
  options: EnsureVaultSortIndexOptions = {}
): Promise<VaultSortIndexResult> {
  const root = path.resolve(vaultRoot);
  return withDatasetStore(root, options, async (store, vaultKernel) => {
    const vaultName = vaultNameOf(vaultKernel, vaultNameInput?.trim() || path.basename(root));
    const tableId = sortTableId(vaultName);
    const graphId = sortGraphId(vaultName);

    const needTable = options.rebuild === true || !store.exists('tables', tableId);
    const needGraph = options.rebuild === true || !store.exists('graphs', graphId);
    let indexedItems = 0;
    if (needTable || needGraph) {
      const entries = await scanVaultStructure(root, vaultName, {
        datasetStore: store,
        vaultKernel,
      });
      indexedItems = entries.length;
      const now = Date.now();
      if (needTable) {
        store.save('tables', tableId, buildSortTablePayload(vaultName, entries, now), {
          skipFileMirror: true,
        });
      }
      if (needGraph) {
        store.save('graphs', graphId, buildSortGraphPayload(vaultName, entries, now), {
          skipFileMirror: true,
        });
      }
    }

    const now = Date.now();
    let sortFolder = store.getVirtualFolder(SORT_FOLDER_ID);
    let changed = false;
    if (!sortFolder) {
      sortFolder = {
        id: SORT_FOLDER_ID,
        name: SORT_FOLDER_ID,
        system: true,
        items: [],
        createdAt: now,
        updatedAt: now,
      };
      changed = true;
    }
    for (const ref of [
      { category: 'tables', id: tableId },
      { category: 'graphs', id: graphId },
    ]) {
      if (!sortFolder.items.some((it) => it.category === ref.category && it.id === ref.id)) {
        sortFolder.items.push(ref);
        sortFolder.updatedAt = now;
        changed = true;
      }
    }
    if (changed || needTable || needGraph) {
      store.upsertVirtualFolder(sortFolder);
    }
    return { vaultName, tableId, graphId, indexedItems };
  });
}

// ---------- 文件夹导入为 Vault ----------

function makeRootMapJson(vaultName: string): Record<string, unknown> {
  const now = Date.now();
  return {
    version: '1.0.0',
    app: 'Unimap',
    created: now,
    modified: now,
    document: {
      id: `root-${randomUUID().slice(0, 8)}`,
      name: vaultName,
      root: { id: `n-${randomUUID().slice(0, 8)}`, text: vaultName, children: [] },
      layout: 'mind',
      theme: 'light',
      createdAt: now,
      updatedAt: now,
    },
  };
}

/**
 * 把任意本地文件夹导入为 Vault：
 * 1. 校验路径存在且为目录；经 UniVault.open 初始化 `.unimap/vault.json`（可登记全局注册表）
 * 2. 干净扫描文件夹（跳过 .git/node_modules/dist/out/.unimap 等）
 * 3. 无任何 .um/.olook 且 createRootMap !== false 时创建根概览导图 <vaultName>.um（绝不覆盖既有文件）
 * 4. 以 rebuild 语义建立 `.sort` 索引（同名 TableDB + GraphDB，写入 DB Kernel + Pointer Kernel）
 *
 * 是否切换网关活跃 Vault 由调用方（gateway vault.importFolder）决定。
 */
export async function importFolderAsVault(
  folderPath: string,
  options: ImportFolderAsVaultOptions = {}
): Promise<ImportFolderAsVaultResult> {
  const targetRoot = path.resolve(String(folderPath));
  let stat: fsSync.Stats;
  try {
    stat = await fs.stat(targetRoot);
  } catch {
    throw new Error(`文件夹不存在: ${targetRoot}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`目标不是文件夹: ${targetRoot}`);
  }

  const vault = await UniVault.open({
    root: targetRoot,
    ...(options.registry ? { registry: options.registry } : {}),
    ...(options.name ? { name: options.name } : {}),
  });
  const meta = await vault.readMetadata();
  const vaultName = meta?.name ?? path.basename(targetRoot);

  // 无任何导图时创建根概览 .um（不覆盖既有文件）
  let mapCount = 0;
  try {
    mapCount = (await vault.listMaps()).length;
  } catch {
    mapCount = 0;
  }

  const kernels = createEngineKernels({
    dbPath: path.join(targetRoot, '.unimap', 'kernels.db'),
    vaultRoot: targetRoot,
  });
  try {
    const store = new KernelDatasetStore(kernels);
    let createdRootMap = false;
    if (mapCount === 0 && options.createRootMap !== false) {
      const rootMapRel = `${vaultName.replace(/[/\\:]/g, '')}.um`;
      if (!kernels.vault.exists(rootMapRel)) {
        kernels.vault.writeTextAtomic(rootMapRel, JSON.stringify(makeRootMapJson(vaultName), null, 2));
        createdRootMap = true;
        mapCount = 1;
      }
    }

    const index = await ensureVaultSortIndex(targetRoot, vaultName, {
      rebuild: true,
      datasetStore: store,
      vaultKernel: kernels.vault,
    });
    return {
      root: targetRoot,
      mapCount,
      createdRootMap,
      ...index,
    };
  } finally {
    kernels.dispose();
  }
}
