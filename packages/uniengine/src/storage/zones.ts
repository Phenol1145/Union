/**
 * UniStorage 空间分区域（Storage Zones）注册表与目录管理器
 *
 * 空间划分规范：
 * - Materials（原料库）：跨插件共享，按 8 大规范资料类型分目录（`partitionBy: 'type'`）
 * - Workspace（工作区）& Product（产物库）：按 11 大 Union 规范插件分目录（`partitionBy: 'plugin'`）
 *
 * 初始化与切换 Vault 时自动补齐全部 30 个空文件夹（8 + 11 + 11），确保无产物的区域也有明确落位。
 *
 * 副作用边界：本模块封装所有与存储分区目录相关的 `node:fs` 同步操作，
 * 上层 `gateway/extend.ts` 及纯子引擎模块仅通过本模块读写，严禁直接导入 `node:fs`。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export type StorageSpaceKey = 'materials' | 'workspace' | 'product';
export type StorageZonePartitionBy = 'type' | 'plugin';

export const STORAGE_SPACE_KEYS: readonly StorageSpaceKey[] = [
  'materials',
  'workspace',
  'product',
] as const;

export interface CanonicalPluginZoneDef {
  slug: string;
  name: string;
  label: string;
}

export type CanonicalMaterialTypeZoneDef = CanonicalPluginZoneDef;

export const CANONICAL_MATERIAL_TYPE_ZONES: readonly CanonicalMaterialTypeZoneDef[] = [
  { slug: 'papers', name: 'Papers', label: '学术文献' },
  { slug: 'books', name: 'Books', label: '书籍专著' },
  { slug: 'documents', name: 'Documents', label: '文档资料' },
  { slug: 'datasets', name: 'Datasets', label: '数据集' },
  { slug: 'media', name: 'Media', label: '图片与媒体' },
  { slug: 'web', name: 'Web', label: '网页与剪藏' },
  { slug: 'code', name: 'Code', label: '代码与规范' },
  { slug: 'other', name: 'Other', label: '其他资料' },
] as const;

export const CANONICAL_PLUGIN_ZONES: readonly CanonicalPluginZoneDef[] = [
  { slug: 'unimap', name: 'UniMap', label: '导图与图谱' },
  { slug: 'unidata', name: 'UniData', label: '多维数据与表' },
  { slug: 'unioffice', name: 'UniOffice', label: '文档与办公' },
  { slug: 'unipapers', name: 'UniPapers', label: '文献与批注' },
  { slug: 'unianki', name: 'UniAnki', label: '记忆卡片' },
  { slug: 'unilab', name: 'UniLab', label: '实验与轨迹' },
  { slug: 'unidesign', name: 'UniDesign', label: '视觉与设计' },
  { slug: 'unimanager', name: 'UniManager', label: '项目与迭代' },
  { slug: 'uniagents', name: 'UniAgents', label: '智能体产物' },
  { slug: 'unidit', name: 'UniDit', label: '类型与模板' },
  { slug: 'unimaterials', name: 'UniMaterials', label: '逻辑视图与数据库' },
] as const;

export interface StorageSpaceRoots {
  materialsRoot: string;
  workspaceRoot: string;
  productRoot: string;
}

export interface StoragePluginZone {
  space: StorageSpaceKey;
  partitionBy: StorageZonePartitionBy;
  slug: string;
  name: string;
  plugin: string;
  label: string;
  relPath: string;
  absPath: string;
  exists: boolean;
  fileCount: number;
  dirCount: number;
  /** 根目录中经智能分类归入该分区的额外相对路径（仅 workspace 空间使用，非破坏性视图映射） */
  extraRelPaths?: string[];
}

export type StorageZone = StoragePluginZone;

export interface StorageZonesSnapshot {
  roots: StorageSpaceRoots;
  materialTypes: CanonicalMaterialTypeZoneDef[];
  plugins: CanonicalPluginZoneDef[];
  zones: StoragePluginZone[];
}

export interface ListZonesOptions {
  /** 最大递归深度（默认 16），用于有界快速统计嵌套非点文件数 */
  maxDepth?: number;
  /** 单区域最多遍历条目数（默认 10000），防止巨型目录拖慢统计 */
  maxEntries?: number;
}

const DEFAULT_MAX_DEPTH = 16;
const DEFAULT_MAX_ENTRIES = 10_000;
const CLASSIFY_DIR_MAX_DEPTH = 8;
const CLASSIFY_DIR_MAX_ENTRIES = 500;

const CANONICAL_PLUGIN_BY_NAME: ReadonlyMap<string, string> = new Map(
  CANONICAL_PLUGIN_ZONES.map((def) => [def.name, def.slug])
);
const CANONICAL_PLUGIN_ORDER: ReadonlyMap<string, number> = new Map(
  CANONICAL_PLUGIN_ZONES.map((def, idx) => [def.slug, idx])
);

const FILE_EXT_TO_PLUGIN_SLUG: Readonly<Record<string, string>> = {
  '.um': 'unimap',
  '.olook': 'unimap',
  '.mmd': 'unimap',
  '.mermaid': 'unimap',
  '.umt': 'unimap',
  '.ipynb': 'unilab',
  '.docx': 'unioffice',
  '.xlsx': 'unioffice',
  '.pptx': 'unioffice',
  '.doc': 'unioffice',
  '.xls': 'unioffice',
  '.ppt': 'unioffice',
  '.md': 'unioffice',
  '.pdf': 'unipapers',
  '.bib': 'unipapers',
  '.ris': 'unipapers',
  '.csl': 'unipapers',
  '.svg': 'unidesign',
  '.penpot': 'unidesign',
  '.fig': 'unidesign',
  '.apkg': 'unianki',
  '.uat': 'unianki',
  '.uap': 'unianki',
  '.csv': 'unidata',
  '.tsv': 'unidata',
  '.parquet': 'unidata',
  '.sqlite': 'unidata',
  '.db': 'unidata',
  '.ud': 'unidit',
  '.udc': 'unidit',
  '.usv': 'unimaterials',
  '.base': 'unimaterials',
  '.umpp': 'unimanager',
  '.uswl': 'unisearch',
};

function classifyFileName(fileName: string): string | null {
  if (!fileName || fileName.startsWith('.')) return null;
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.ubase.json')) {
    return 'unimaterials';
  }
  if (lower.endsWith('.tokens.json')) {
    return 'unidesign';
  }
  const ext = path.extname(lower);
  if (!ext) return null;
  return FILE_EXT_TO_PLUGIN_SLUG[ext] ?? null;
}

/**
 * 纯分类器：将 Workspace 根目录下的单个文件或目录映射为规范插件 slug，无法归类时返回 `null`。
 * - 精确匹配规范插件目录名（如 `UniMap`、`UniLab`）-> 对应插件 slug
 * - 文件按扩展名/后缀规则映射（如 `.um` -> `'unimap'`、`.ipynb` -> `'unilab'`、`*.tokens.json` -> `'unidesign'`）
 * - 非规范插件根目录 -> 有界快速扫描其内部文件，按出现次数最多的匹配插件 slug 归类
 */
export function classifyWorkspaceEntry(
  absRoot: string,
  entryName: string,
  isDir: boolean
): string | null {
  if (!entryName || entryName.startsWith('.')) return null;

  if (!isDir) {
    return classifyFileName(entryName);
  }

  const exactSlug = CANONICAL_PLUGIN_BY_NAME.get(entryName);
  if (exactSlug) {
    return exactSlug;
  }

  const targetDir = path.join(absRoot, entryName);
  const counts = new Map<string, number>();
  let visited = 0;
  const stack: Array<{ dir: string; depth: number }> = [{ dir: targetDir, depth: 0 }];

  while (stack.length > 0 && visited < CLASSIFY_DIR_MAX_ENTRIES) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (visited >= CLASSIFY_DIR_MAX_ENTRIES) break;
      if (entry.name.startsWith('.')) continue;

      if (entry.isSymbolicLink()) {
        try {
          const st = fs.statSync(path.join(current.dir, entry.name));
          if (st.isFile()) {
            visited += 1;
            const slug = classifyFileName(entry.name);
            if (slug) counts.set(slug, (counts.get(slug) ?? 0) + 1);
          }
        } catch {
          // 忽略悬空符号链接
        }
        continue;
      }

      visited += 1;
      if (entry.isDirectory()) {
        if (current.depth < CLASSIFY_DIR_MAX_DEPTH) {
          stack.push({
            dir: path.join(current.dir, entry.name),
            depth: current.depth + 1,
          });
        }
      } else if (entry.isFile()) {
        const slug = classifyFileName(entry.name);
        if (slug) {
          counts.set(slug, (counts.get(slug) ?? 0) + 1);
        }
      }
    }
  }

  let bestSlug: string | null = null;
  let bestCount = 0;
  for (const [slug, count] of counts.entries()) {
    if (
      count > bestCount ||
      (count === bestCount &&
        bestSlug !== null &&
        (CANONICAL_PLUGIN_ORDER.get(slug) ?? Number.MAX_SAFE_INTEGER) <
          (CANONICAL_PLUGIN_ORDER.get(bestSlug) ?? Number.MAX_SAFE_INTEGER))
    ) {
      bestSlug = slug;
      bestCount = count;
    }
  }
  return bestSlug;
}

export function isStorageSpaceKey(value: unknown): value is StorageSpaceKey {
  return value === 'materials' || value === 'workspace' || value === 'product';
}

export function partitionModeForSpace(space: StorageSpaceKey): StorageZonePartitionBy {
  return space === 'materials' ? 'type' : 'plugin';
}

export function canonicalZonesForSpace(
  space: StorageSpaceKey
): readonly CanonicalPluginZoneDef[] {
  return space === 'materials' ? CANONICAL_MATERIAL_TYPE_ZONES : CANONICAL_PLUGIN_ZONES;
}

function normalizeRoots(dirs: StorageSpaceRoots): StorageSpaceRoots {
  return {
    materialsRoot: path.resolve(dirs.materialsRoot),
    workspaceRoot: path.resolve(dirs.workspaceRoot),
    productRoot: path.resolve(dirs.productRoot),
  };
}

function rootForSpace(roots: StorageSpaceRoots, space: StorageSpaceKey): string {
  switch (space) {
    case 'materials':
      return roots.materialsRoot;
    case 'workspace':
      return roots.workspaceRoot;
    case 'product':
      return roots.productRoot;
  }
}

function countZoneContents(
  absPath: string,
  maxDepth: number,
  maxEntries: number
): { exists: boolean; fileCount: number; dirCount: number } {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absPath);
  } catch {
    return { exists: false, fileCount: 0, dirCount: 0 };
  }
  if (!stat.isDirectory()) {
    return { exists: false, fileCount: 0, dirCount: 0 };
  }

  let fileCount = 0;
  let dirCount = 0;
  let visited = 0;

  const stack: Array<{ dir: string; depth: number }> = [{ dir: absPath, depth: 0 }];

  while (stack.length > 0 && visited < maxEntries) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (visited >= maxEntries) break;
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) {
        // 仅允许统计指向常规文件的符号链接（如 UniPapers/zotero/papers.json），跳过目录符号链接以防循环遍历
        try {
          const targetStat = fs.statSync(path.join(current.dir, entry.name));
          if (targetStat.isFile()) {
            visited += 1;
            fileCount += 1;
          }
        } catch {
          // 忽略悬空符号链接
        }
        continue;
      }

      visited += 1;
      if (entry.isDirectory()) {
        if (current.depth === 0) {
          dirCount += 1;
        }
        if (current.depth < maxDepth) {
          stack.push({
            dir: path.join(current.dir, entry.name),
            depth: current.depth + 1,
          });
        }
      } else if (entry.isFile()) {
        fileCount += 1;
      }
    }
  }

  return { exists: true, fileCount, dirCount };
}

/**
 * 检查三大空间（或指定单一空间）下全部规范分区的落位与文件统计：
 * - materials: 8 个资料类型分区
 * - workspace: 11 个插件分区
 * - product: 11 个插件分区
 * 纯只读操作，不会创建或修改任何目录。
 */
export function listZones(
  dirs: StorageSpaceRoots,
  space?: StorageSpaceKey,
  options?: ListZonesOptions
): StorageZonesSnapshot {
  const roots = normalizeRoots(dirs);
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const targetSpaces: readonly StorageSpaceKey[] = space ? [space] : STORAGE_SPACE_KEYS;

  const zones: StoragePluginZone[] = [];
  for (const spaceKey of targetSpaces) {
    const spaceRoot = rootForSpace(roots, spaceKey);
    const partitionBy = partitionModeForSpace(spaceKey);
    const defs = canonicalZonesForSpace(spaceKey);
    const spaceZonesBySlug = new Map<string, StoragePluginZone>();
    for (const def of defs) {
      const relPath = def.name;
      const absPath = path.join(spaceRoot, relPath);
      const { exists, fileCount, dirCount } = countZoneContents(absPath, maxDepth, maxEntries);
      const zone: StoragePluginZone = {
        space: spaceKey,
        partitionBy,
        slug: def.slug,
        name: def.name,
        plugin: def.name,
        label: def.label,
        relPath,
        absPath,
        exists,
        fileCount,
        dirCount,
      };
      zones.push(zone);
      spaceZonesBySlug.set(def.slug, zone);
    }

    if (spaceKey === 'workspace') {
      let rootEntries: fs.Dirent[];
      try {
        rootEntries = fs.readdirSync(spaceRoot, { withFileTypes: true });
      } catch {
        rootEntries = [];
      }

      const extrasBySlug = new Map<string, string[]>();
      for (const entry of rootEntries) {
        if (entry.name.startsWith('.')) continue;

        let isDir = false;
        if (entry.isSymbolicLink()) {
          try {
            const st = fs.statSync(path.join(spaceRoot, entry.name));
            if (!st.isFile()) continue;
            isDir = false;
          } catch {
            continue;
          }
        } else if (entry.isDirectory()) {
          if (CANONICAL_PLUGIN_BY_NAME.has(entry.name)) continue;
          isDir = true;
        } else if (entry.isFile()) {
          isDir = false;
        } else {
          continue;
        }

        const slug = classifyWorkspaceEntry(spaceRoot, entry.name, isDir);
        if (!slug) continue;
        const zone = spaceZonesBySlug.get(slug);
        if (!zone) continue;

        let list = extrasBySlug.get(slug);
        if (!list) {
          list = [];
          extrasBySlug.set(slug, list);
        }
        list.push(entry.name);

        if (isDir) {
          const sub = countZoneContents(path.join(spaceRoot, entry.name), maxDepth, maxEntries);
          zone.fileCount += sub.fileCount;
          zone.dirCount += 1;
        } else {
          zone.fileCount += 1;
        }
      }

      for (const [slug, extraPaths] of extrasBySlug.entries()) {
        const zone = spaceZonesBySlug.get(slug);
        if (zone && extraPaths.length > 0) {
          extraPaths.sort((a, b) => a.localeCompare(b));
          zone.extraRelPaths = extraPaths;
        }
      }
    }
  }

  return {
    roots,
    materialTypes: CANONICAL_MATERIAL_TYPE_ZONES.map((t) => ({ ...t })),
    plugins: CANONICAL_PLUGIN_ZONES.map((p) => ({ ...p })),
    zones,
  };
}

function syncZoteroLiteraturePlacement(workspaceRoot: string): void {
  const srcPath = path.join(workspaceRoot, '.unidataset', 'datasets', 'literature', 'papers.json');
  let srcStat: fs.Stats;
  try {
    srcStat = fs.statSync(srcPath);
  } catch {
    return;
  }
  if (!srcStat.isFile()) return;

  const zoteroDir = path.join(workspaceRoot, 'UniPapers', 'zotero');
  const dstPath = path.join(zoteroDir, 'papers.json');
  const relTarget = path.join('..', '..', '.unidataset', 'datasets', 'literature', 'papers.json');

  let needUpdate = false;
  let dstExists = false;
  try {
    const lstat = fs.lstatSync(dstPath);
    dstExists = true;
    if (lstat.isSymbolicLink()) {
      const currentTarget = fs.readlinkSync(dstPath);
      let targetValid = false;
      try {
        targetValid = fs.statSync(dstPath).isFile();
      } catch {
        targetValid = false;
      }
      if (currentTarget !== relTarget || !targetValid) {
        needUpdate = true;
      }
    } else if (lstat.isFile()) {
      if (lstat.mtimeMs < srcStat.mtimeMs) {
        needUpdate = true;
      }
    } else {
      return;
    }
  } catch {
    needUpdate = true;
  }

  if (!needUpdate) return;

  fs.mkdirSync(zoteroDir, { recursive: true });
  if (dstExists) {
    try {
      fs.unlinkSync(dstPath);
    } catch {
      // 忽略删除失败，后续尝试原子覆盖
    }
  }

  try {
    fs.symlinkSync(relTarget, dstPath, 'file');
  } catch {
    const tmpPath = `${dstPath}.tmp-${process.pid}-${Date.now()}`;
    try {
      fs.copyFileSync(srcPath, tmpPath);
      fs.renameSync(tmpPath, dstPath);
    } catch {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // 忽略临时文件清理异常
      }
    }
  }
}

/**
 * 幂等、非破坏性地创建三大空间根目录及其下全部规范分区子目录
 * （8 个 Materials 类型目录 + 11 个 Workspace 插件目录 + 11 个 Product 插件目录，共 30 个目录）。
 * - 已有文件与目录保持原样，绝不覆盖或移动。
 * - 若 Workspace 存在 `.unidataset/datasets/literature/papers.json`，自动在 `Workspace/UniPapers/zotero/papers.json`
 *   建立非破坏性相对符号链接（失败时原子拷贝回退），使 Zotero 文献在物理位置归入 `UniPapers`。
 * - 若传入 `space`，仅确保目标空间并返回该空间的分区快照。
 */
export function ensureAllZones(
  dirs: StorageSpaceRoots,
  space?: StorageSpaceKey,
  options?: ListZonesOptions
): StorageZonesSnapshot {
  const roots = normalizeRoots(dirs);
  const targetSpaces: readonly StorageSpaceKey[] = space ? [space] : STORAGE_SPACE_KEYS;

  for (const spaceKey of targetSpaces) {
    const spaceRoot = rootForSpace(roots, spaceKey);
    if (!fs.existsSync(spaceRoot)) {
      fs.mkdirSync(spaceRoot, { recursive: true });
    }
    const defs = canonicalZonesForSpace(spaceKey);
    for (const def of defs) {
      const zoneDir = path.join(spaceRoot, def.name);
      if (!fs.existsSync(zoneDir)) {
        fs.mkdirSync(zoneDir, { recursive: true });
      }
    }
    if (spaceKey === 'workspace') {
      syncZoteroLiteraturePlacement(spaceRoot);
    }
  }

  return listZones(roots, space, options);
}
