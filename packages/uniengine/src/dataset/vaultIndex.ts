/** Vault 目录扫描、用户分组及文件夹导入。扫描结果不创建派生数据集。 */
import * as fs from 'node:fs/promises';
import type * as fsSync from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createEngineKernels, type VaultKernel } from '../kernels/index.js';
import { UniVault, VaultRegistry } from '../vault/index.js';
import {
  KernelDatasetStore,
  VIRTUAL_FOLDERS_FILE,
  datasetAliasFor,
  type VirtualFolderEntry,
  type VirtualFolderItemRef,
  type VirtualFoldersFile,
} from './store.js';

export {
  VIRTUAL_FOLDERS_FILE,
  type VirtualFolderEntry,
  type VirtualFolderItemRef,
  type VirtualFoldersFile,
};

// ---------- 契约 ----------

export interface VaultIndexKernelOptions {
  /** 可选复用既有 KernelDatasetStore（Gateway 模式直传，避免重复建连接） */
  datasetStore?: KernelDatasetStore;
  /** 可选复用既有 VaultKernel */
  vaultKernel?: VaultKernel;
}

export interface ImportFolderAsVaultOptions {
  /** Vault 展示名（缺省取文件夹 basename） */
  name?: string;
  /** 无任何 .um/.olook 时是否创建根概览导图 <vaultName>.um（默认 true；绝不覆盖既有文件） */
  createRootMap?: boolean;
  /** 全局 Vault 注册表（传入时导入即登记） */
  registry?: VaultRegistry;
}

export interface ImportFolderAsVaultResult {
  vaultName: string;
  /** 本次结构扫描返回的目录、导图与用户数据集总数 */
  indexedItems: number;
  root: string;
  mapCount: number;
  /** 本次导入是否创建了根概览导图 */
  createdRootMap: boolean;
}

/** 扫描时跳过的目录（隐藏目录另行统一跳过） */
const SCAN_SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build', '.git', '.unimap', '.unidataset']);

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
  /** 父目录相对路径（根为空串） */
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
 * `.um`/`.olook`/`.mmd` 导图 + `KernelDatasetStore` 中可见的数据集。
 */
export async function scanVaultStructure(
  vaultRoot: string,
  _vaultName: string,
  options?: VaultIndexKernelOptions
): Promise<VaultIndexEntry[]> {
  return withDatasetStore(vaultRoot, options, (store, vaultKernel) => {
    const out: VaultIndexEntry[] = [];
    walkVaultWithKernel(vaultKernel, '', out);

    for (const ds of store.listEntries()) {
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
 * 2. 无导图且 createRootMap !== false 时创建根概览导图（不覆盖既有文件）
 * 3. 扫描目录和数据集并返回数量，不写入派生表或图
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

    const entries = await scanVaultStructure(targetRoot, vaultName, { datasetStore: store });
    return {
      root: targetRoot,
      mapCount,
      createdRootMap,
      vaultName,
      indexedItems: entries.length,
    };
  } finally {
    kernels.dispose();
  }
}
