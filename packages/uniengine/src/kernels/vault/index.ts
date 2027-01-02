/**
 * Vault Kernel — 本地文件系统原子读写与 Pointer Kernel 三层结构对齐
 *
 * 三层对齐（对照 DESCRIPTION.md §4.3）：
 * 1. 目录（`vault.dir`）：通过 PointerKernel.compose 聚合直接子目录与直接文件；
 * 2. 文件（`vault.file`）：绑定 `vault://<relPath>` 别名与 SHA-256 指纹，支持重命名/移动自愈（保留原 Pointer ID 与全部上层 compose 引用）；
 * 3. 文件内结构（懒展开）：通过 `registerFileSubgraph` 由上层 Subengine 按需将文件内部节点与拓扑边注册为该文件 Pointer 的 decompose 子图。
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { flatMapId, MapObjectIndex, type VaultDirent } from '@uni/unidataset';
import { isDirectoryCycle } from './moveGuard.js';
import type {
  ComposeInternalEdgeSpec,
  DecomposeResult,
  PointerKernel,
  PointerNode,
} from '../pointer/index.js';

export const VAULT_URI_PREFIX = 'vault://';
export const DEFAULT_VAULT_IGNORE = ['.git', '.unimap', 'node_modules', '.DS_Store'];

export interface VaultKernelOptions {
  vaultRoot: string;
  pointer: PointerKernel;
  /** 硬忽略相对路径列表（即使 replaceDefaultIgnore: true 也会强制忽略，如内部 productRoot） */
  extraIgnore?: string[];
}

export interface VaultTreeEntry {
  relPath: string;
  absPath: string;
  name: string;
  parentDir: string;
  type: 'dir' | 'file';
  size?: number;
  mtimeMs?: number;
  contentHash?: string;
}

export interface VaultDirEntry {
  name: string;
  relPath: string;
  type: 'dir' | 'file' | 'other';
  size?: number;
  mtimeMs?: number;
}

export interface VaultStatInfo {
  relPath: string;
  isFile: boolean;
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
  dev: number;
  ino: number;
}

export interface SyncVaultOptions {
  /** 额外忽略的目录名或相对路径（与默认忽略列表合并） */
  ignore?: string[];
  /** 若为 true，完全用 ignore 替换默认忽略列表 */
  replaceDefaultIgnore?: boolean;
}

export interface HealedRenameEntry {
  pointerId: string;
  from: string;
  to: string;
  contentHash: string;
}

export interface SyncVaultResult {
  rootPointerId: string;
  dirsSynced: number;
  filesSynced: number;
  created: number;
  updated: number;
  healedRenames: HealedRenameEntry[];
  removedAliases: string[];
}

export interface FileSubNodeSpec {
  /** 可选本地引用键（用于 internalEdges 中的 src/dst 引用） */
  key?: string;
  /** 若提供已有 Pointer ID 或别名且存在，则复用该节点并更新元数据 */
  existingId?: string;
  kind: string;
  label: string;
  props?: Record<string, unknown>;
  contentHash?: string | null;
  canonicalHash?: string | null;
  alias?: string;
  orderIndex?: number;
}

export interface FileSubEdgeSpec {
  /** 可为 subNode 的 key、alias 或已存在的 Pointer ID */
  src: string;
  dst: string;
  relType: string;
  props?: Record<string, unknown>;
  orderIndex?: number;
}

export interface RegisterFileSubgraphOptions {
  /** 是否替换该文件原有内部子图（默认 true） */
  replace?: boolean;
}

export function normalizeRelPath(relPath: string): string {
  const posix = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!posix || posix === '.') return '';
  const parts = posix.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) {
    throw new Error(`VaultKernel 安全错误：路径不允许包含 ".." (${relPath})`);
  }
  return parts.join('/');
}

export function toVaultUri(relPath: string): string {
  const norm = normalizeRelPath(relPath);
  return `${VAULT_URI_PREFIX}${norm}`;
}

export function fromVaultUri(uri: string): string | null {
  if (!uri.startsWith(VAULT_URI_PREFIX)) return null;
  return normalizeRelPath(uri.slice(VAULT_URI_PREFIX.length));
}

export function computeSha256(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export class VaultKernel {
  public readonly mapObjects: MapObjectIndex;
  public readonly vaultRoot: string;
  public readonly pointer: PointerKernel;
  private readonly extraIgnore: string[];

  constructor(options: VaultKernelOptions) {
    this.vaultRoot = path.resolve(options.vaultRoot);
    this.mapObjects = new MapObjectIndex(this.vaultRoot);
    this.pointer = options.pointer;
    this.extraIgnore = (options.extraIgnore ?? [])
      .map((item) => normalizeRelPath(item))
      .filter((item) => item.length > 0);
  }

  /** 将相对路径解析为 Vault 内绝对路径，并防目录穿越 */
  public resolveAbsPath(relPath: string): string {
    const norm = normalizeRelPath(relPath);
    const abs = path.resolve(this.vaultRoot, this.mapObjects.diskKey(norm));
    const rootWithSep = this.vaultRoot.endsWith(path.sep)
      ? this.vaultRoot
      : `${this.vaultRoot}${path.sep}`;
    if (abs !== this.vaultRoot && !abs.startsWith(rootWithSep)) {
      throw new Error(`VaultKernel 安全错误：路径越界 (${relPath})`);
    }
    return abs;
  }

  public exists(relPath: string): boolean {
    return this.mapObjects.isDirectory(normalizeRelPath(relPath)) || fs.existsSync(this.resolveAbsPath(relPath));
  }

  public stat(relPath: string): VaultStatInfo | null {
    const norm = normalizeRelPath(relPath);
    const abs = this.resolveAbsPath(norm);
    if (this.mapObjects.isDirectory(norm) && !fs.existsSync(abs)) {
      return { relPath:norm, isFile:false, isDirectory:true, size:0, mtimeMs:0, dev:0, ino:0 };
    }
    try {
      const st = fs.statSync(abs);
      return {
        relPath: norm,
        isFile: st.isFile(),
        isDirectory: st.isDirectory(),
        size: st.size,
        mtimeMs: st.mtimeMs,
        dev: st.dev,
        ino: st.ino,
      };
    } catch {
      return null;
    }
  }

  public readBytes(relPath: string): Buffer {
    return fs.readFileSync(this.resolveAbsPath(relPath));
  }

  public readText(relPath: string): string {
    return fs.readFileSync(this.resolveAbsPath(relPath), 'utf8');
  }

  /** Checked projections must distinguish absence from unreadable, linked or invalid UTF-8 files. */
  private projectionExists(relPath: string, directory: boolean) {
    const parts = this.mapObjects.diskKey(normalizeRelPath(relPath)).split('/');
    let current = this.vaultRoot;
    for (const [index, part] of parts.entries()) {
      current = path.join(current, part);
      const stat = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!stat) return false;
      if (!directory && index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
        throw new Error('投影路径含链接或非常规文件');
      }
    }
    return true;
  }

  /** Material and product roots may be physically nested under Workspace. */
  public isExcludedProjection(relPath: string): boolean {
    return this.extraIgnore.some(dir => relPath === dir || relPath.startsWith(dir + '/'));
  }

  /** File identity for a managed reference. A link must never acquire its target's identity. */
  public projectionIdentity(relPath: string): string | null {
    if (this.isExcludedProjection(relPath) || !this.projectionExists(relPath, false)) return null;
    const stat = fs.lstatSync(this.resolveAbsPath(relPath), { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n) return null;
    return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
  }

  public listProjectionNames(relDir: string): string[] {
    const dir = normalizeRelPath(relDir);
    return this.mapObjects.isDirectory(dir) || this.projectionExists(dir, true)
      ? this.mapObjects.children(dir).map(e=>e.name).sort() : [];
  }

  public readProjectionText(relPath: string): string | null {
    if (!this.projectionExists(relPath, false)) return null;
    const bytes = this.readBytes(relPath);
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  }

  /** 若文件存在且为常规文件则返回 UTF-8 文本，否则返回 null（带路径防穿越守卫） */
  public readTextIfExists(relPath: string): string | null {
    const abs = this.resolveAbsPath(relPath);
    try {
      const st = fs.statSync(abs);
      if (!st.isFile()) return null;
      return fs.readFileSync(abs, 'utf8');
    } catch {
      return null;
    }
  }

  /** 列出目录直接子项（目录不存在或非目录时返回空数组，带路径防穿越守卫） */
  public listDir(relDir = ''): VaultDirEntry[] {
    const normDir = normalizeRelPath(relDir);
    let dirents: VaultDirent[];
    try {
      dirents = this.mapObjects.children(normDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'MAP_INDEX_CONFLICT') throw error;
      return [];
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    const entries: VaultDirEntry[] = [];
    for (const d of dirents) {
      const childRel = normDir ? `${normDir}/${d.name}` : d.name;
      const childAbs = this.resolveAbsPath(childRel);
      let size: number | undefined;
      let mtimeMs: number | undefined;
      try {
        const st = fs.statSync(childAbs);
        size = st.size;
        mtimeMs = st.mtimeMs;
      } catch {
        // ignore broken symlink or transient file
      }
      entries.push({
        name: d.name,
        relPath: childRel,
        type: d.isDirectory() ? 'dir' : d.isFile() ? 'file' : 'other',
        size,
        mtimeMs,
      });
    }
    return entries;
  }

  /** 递归创建 Vault 内目录（带路径防穿越守卫） */
  public ensureDir(relDir: string): string {
    const norm = normalizeRelPath(relDir);
    const abs = this.resolveAbsPath(norm);
    fs.mkdirSync(abs, { recursive: true });
    return norm;
  }

  private pinnedObject(key: string): string | undefined {
    const id = flatMapId(key);
    const db = this.pointer.db;
    return id && db.sqlQuery("SELECT 1 FROM sqlite_master WHERE type='table' AND name='storage_vfs_resources'").length &&
      db.sqlQuery('SELECT 1 FROM storage_vfs_resources WHERE resource_id=?',[id]).length ? id : undefined;
  }

  /** 若路径存在则删除文件或目录（禁止删除 Vault 根目录本身） */
  public deleteIfExists(relPath: string, options: { recursive?: boolean } = {}): boolean {
    const norm = normalizeRelPath(relPath);
    this.mapObjects.guardMutation(norm, !this.pinnedObject(norm));
    if (!norm) {
      throw new Error('VaultKernel 安全错误：禁止删除 Vault 根目录本身');
    }
    const abs = this.resolveAbsPath(norm);
    if (!fs.existsSync(abs)) return false;
    fs.rmSync(abs, { recursive: options.recursive === true, force: true });
    return true;
  }

  /** 在 Vault 内移动或重命名文件/目录（带防穿越、防目录成环、防覆盖与大小写重命名支持） */
  public movePath(
    fromRel: string,
    toRel: string,
    options: { overwrite?: boolean } = {}
  ): { from: string; to: string } {
    const fromNorm = normalizeRelPath(fromRel);
    const toNorm = normalizeRelPath(toRel);
    this.mapObjects.guardMutation(fromNorm);
    this.mapObjects.guardMutation(toNorm);
    if (!fromNorm || !toNorm) {
      throw new Error('VaultKernel 安全错误：源路径与目标路径均不能为空');
    }
    const fromAbs = this.resolveAbsPath(fromNorm);
    const toAbs = this.resolveAbsPath(toNorm);
    if (!fs.existsSync(fromAbs)) {
      throw new Error(`ENOENT: 路径不存在 (${fromNorm})`);
    }
    if (fromAbs === toAbs) {
      return { from: fromNorm, to: toNorm };
    }
    const fromStat = fs.statSync(fromAbs);
    if (fromStat.isDirectory() && isDirectoryCycle(fromAbs, toAbs)) {
      throw new Error(`VaultKernel 安全错误：不能将目录移入自身或其子目录下 (${fromNorm} -> ${toNorm})`);
    }
    if (!options.overwrite && fs.existsSync(toAbs)) {
      let samePhysical = false;
      try {
        const toStat = fs.statSync(toAbs);
        samePhysical = fromStat.dev === toStat.dev && fromStat.ino === toStat.ino;
      } catch {
        samePhysical = false;
      }
      if (!samePhysical) {
        throw new Error(`EEXIST: 目标已存在 (${toNorm})`);
      }
    }
    fs.mkdirSync(path.dirname(toAbs), { recursive: true });
    fs.renameSync(fromAbs, toAbs);
    return { from: fromNorm, to: toNorm };
  }

  /** 原子写入字节流（同目录临时文件 + rename） */
  public writeBytesAtomic(relPath: string, data: Buffer, expected?: string | null): { relPath: string; contentHash: string } {
    const norm = normalizeRelPath(relPath);
    const abs = this.resolveAbsPath(norm);
    const db = this.pointer.db;
    const managed = this.mapObjects.idFor(norm) ?? this.pinnedObject(norm);
    if (!managed) this.mapObjects.guardMutation(norm, true);
    const canBind = /\.(um|olook|mmd|mermaid)$/i.test(norm) &&
      db.sqlQuery("SELECT 1 FROM sqlite_master WHERE type='table' AND name='storage_vfs_resources'").length > 0;
    const oldIdentity = canBind ? this.projectionIdentity(norm) : null;
    const bound = oldIdentity && db.sqlQuery<{resource_id:string}>(
      'SELECT resource_id FROM storage_vfs_resources WHERE identity=? AND rel_path=?', [oldIdentity,norm])[0];
    if (managed && (!bound || bound.resource_id !== managed)) throw new Error('导图对象身份已改变，禁止覆盖');
    const check = () => {
      if (bound && this.projectionIdentity(norm) !== oldIdentity) throw new Error('投影目标已变更');
      if (expected !== undefined && this.readProjectionText(norm) !== expected) {
        throw new Error('投影目标已变更，请保留外部编辑并核对');
      }
    };
    check();
    const dir = path.dirname(abs);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${abs}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.writeFileSync(tmpPath, data, expected === undefined ? undefined : { flag: 'wx', mode: 0o600, flush: true });
      check();
      if (bound) {
        // Reserve this exact temp inode inside the transaction before replacing
        // the original. A failed identity update must leave the old inode intact.
        const stat = fs.lstatSync(tmpPath,{bigint:true});
        const identity = [stat.dev, stat.ino, stat.birthtimeNs].join(':');
        db.transaction(() => {
          if (!stat.isFile() || stat.nlink !== 1n || !db.sqlExec(
            'UPDATE storage_vfs_resources SET identity=? WHERE resource_id=? AND rel_path=? AND identity=?',
            [identity, bound.resource_id, norm, oldIdentity]).changes) throw new Error('无法更新导图文件身份');
          check();
          fs.renameSync(tmpPath,abs);
        });
      } else fs.renameSync(tmpPath, abs);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
    return { relPath: norm, contentHash: computeSha256(data) };
  }

  /** 原子写入 UTF-8 文本 */
  public writeTextAtomic(relPath: string, content: string, expected?: string | null): { relPath: string; contentHash: string } {
    return this.writeBytesAtomic(relPath, Buffer.from(content, 'utf8'), expected);
  }

  public computeFileHash(relPath: string): string {
    return computeSha256(this.readBytes(relPath));
  }

  /** 读取外部文件字节流与指纹（供 MaterialsSubengine 摄取外部文件入库至 Vault） */
  public readExternalFile(absFilePath: string): {
    absPath: string;
    name: string;
    bytes: Buffer;
    byteSize: number;
    contentHash: string;
  } {
    const resolved = path.resolve(absFilePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`外部文件不存在: ${absFilePath}`);
    }
    const st = fs.statSync(resolved);
    if (!st.isFile()) {
      throw new Error(`外部路径不是常规文件: ${absFilePath}`);
    }
    const bytes = fs.readFileSync(resolved);
    return {
      absPath: resolved,
      name: path.basename(resolved),
      bytes,
      byteSize: st.size,
      contentHash: computeSha256(bytes),
    };
  }

  /** 扫描外部目录文件列表（非破坏性只读扫描，供 MaterialsSubengine 导入外部目录） */
  public listExternalDir(
    absDirPath: string,
    options: { recursive?: boolean } = {}
  ): Array<{
    absPath: string;
    relPath: string;
    name: string;
    byteSize: number;
    contentHash: string;
  }> {
    const rootAbs = path.resolve(absDirPath);
    if (!fs.existsSync(rootAbs)) {
      throw new Error(`外部目录不存在: ${absDirPath}`);
    }
    const rootStat = fs.statSync(rootAbs);
    if (!rootStat.isDirectory()) {
      throw new Error(`外部路径不是目录: ${absDirPath}`);
    }
    const recursive = options.recursive !== false;
    const out: Array<{
      absPath: string;
      relPath: string;
      name: string;
      byteSize: number;
      contentHash: string;
    }> = [];

    const walk = (dirAbs: string, relPrefix: string): void => {
      const dirents = fs.readdirSync(dirAbs, { withFileTypes: true });
      dirents.sort((a, b) => a.name.localeCompare(b.name));
      for (const d of dirents) {
        if (d.name.startsWith('.') || d.name === 'node_modules') continue;
        const childAbs = path.join(dirAbs, d.name);
        const childRel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
        if (d.isDirectory()) {
          if (recursive) walk(childAbs, childRel);
        } else if (d.isFile()) {
          const bytes = fs.readFileSync(childAbs);
          out.push({
            absPath: childAbs,
            relPath: childRel,
            name: d.name,
            byteSize: bytes.byteLength,
            contentHash: computeSha256(bytes),
          });
        }
      }
    };

    walk(rootAbs, '');
    return out;
  }

  /** 递归遍历 Vault 目录树 */
  public listTree(options: SyncVaultOptions = {}): VaultTreeEntry[] {
    const ignoreSet = new Set<string>(
      options.replaceDefaultIgnore
        ? (options.ignore ?? [])
        : [...DEFAULT_VAULT_IGNORE, ...(options.ignore ?? [])]
    );
    for (const extra of this.extraIgnore) {
      ignoreSet.add(extra);
    }

    const normalizedIgnorePaths: string[] = [];
    for (const item of ignoreSet) {
      const cleaned = item.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (cleaned) normalizedIgnorePaths.push(cleaned);
    }

    const isIgnored = (name: string, childRel: string): boolean => {
      if (ignoreSet.has(name) || ignoreSet.has(childRel)) return true;
      for (const ig of normalizedIgnorePaths) {
        if (childRel === ig || childRel.startsWith(`${ig}/`)) {
          return true;
        }
      }
      return false;
    };

    const entries: VaultTreeEntry[] = [];
    if (!fs.existsSync(this.vaultRoot)) {
      fs.mkdirSync(this.vaultRoot, { recursive: true });
    }

    const walk = (relDir: string): void => {
      const dirents = this.mapObjects.children(relDir);
      dirents.sort((a, b) => a.name.localeCompare(b.name));

      for (const d of dirents) {
        const childRel = relDir ? `${relDir}/${d.name}` : d.name;
        if (isIgnored(d.name, childRel)) continue;

        const childAbs = this.resolveAbsPath(childRel);
        if (d.isDirectory()) {
          entries.push({
            relPath: childRel,
            absPath: childAbs,
            name: d.name,
            parentDir: relDir,
            type: 'dir',
          });
          walk(childRel);
        } else if (d.isFile()) {
          const stat = fs.statSync(childAbs);
          const hash = computeSha256(fs.readFileSync(childAbs));
          entries.push({
            relPath: childRel,
            absPath: childAbs,
            name: d.name,
            parentDir: relDir,
            type: 'file',
            size: stat.size,
            mtimeMs: Math.floor(stat.mtimeMs),
            contentHash: hash,
          });
        }
      }
    };

    walk('');
    return entries;
  }

  /**
   * 将本地 Vault 目录树同步对齐到 Pointer Kernel：
   * - 文件 → `vault.file` 节点 + `vault://<relPath>` 别名 + SHA-256 指纹
   * - 重命名/移动自愈：旧路径消失且新路径出现相同内容指纹时，原地迁移别名保持 Pointer ID 与上层 compose 不断裂
   * - 目录 → `vault.dir` 节点 + compose 对齐其直接子目录和直接文件
   */
  public syncVaultToPointers(options: SyncVaultOptions = {}): SyncVaultResult {
    const tree = this.listTree(options);
    const diskDirs = new Map<string, VaultTreeEntry>();
    const diskFiles = new Map<string, VaultTreeEntry>();

    for (const entry of tree) {
      if (entry.type === 'dir') diskDirs.set(entry.relPath, entry);
      else diskFiles.set(entry.relPath, entry);
    }

    return this.pointer.db.transaction(() => {
      // 1. 读取全部已有 vault:// 别名
      const existingAliasRows = this.pointer.db.sqlQuery<{
        alias_uri: string;
        pointer_id: string;
      }>(
        `SELECT alias_uri, pointer_id FROM pointer_aliases WHERE alias_uri LIKE 'vault://%'`
      );

      const aliasToPointerId = new Map<string, string>();
      for (const row of existingAliasRows) {
        aliasToPointerId.set(row.alias_uri, row.pointer_id);
      }

      // 存活路径已占用的 pointerId 集合
      const livePointerIds = new Set<string>();
      for (const rel of diskFiles.keys()) {
        const pid = aliasToPointerId.get(toVaultUri(rel));
        if (pid) livePointerIds.add(pid);
      }
      for (const rel of diskDirs.keys()) {
        const pid = aliasToPointerId.get(toVaultUri(rel));
        if (pid) livePointerIds.add(pid);
      }
      const rootExistingId = aliasToPointerId.get(toVaultUri(''));
      if (rootExistingId) livePointerIds.add(rootExistingId);

      // 2. 找出磁盘已消失的旧文件 Pointer，按 contentHash 建自愈候选池
      const vanishedFileByHash = new Map<
        string,
        Array<{ oldRel: string; oldUri: string; node: PointerNode }>
      >();
      const vanishedUris: string[] = [];

      for (const [uri, pid] of aliasToPointerId.entries()) {
        const rel = fromVaultUri(uri);
        if (rel === null) continue;
        if (rel === '') continue; // 根目录不参与消失判定
        if (diskFiles.has(rel) || diskDirs.has(rel)) continue;

        vanishedUris.push(uri);
        if (livePointerIds.has(pid)) continue;
        const node = this.pointer.getNode(pid);
        if (node && node.kind === 'vault.file' && node.contentHash) {
          const bucket = vanishedFileByHash.get(node.contentHash) ?? [];
          bucket.push({ oldRel: rel, oldUri: uri, node });
          vanishedFileByHash.set(node.contentHash, bucket);
        }
      }

      let created = 0;
      let updated = 0;
      const healedRenames: HealedRenameEntry[] = [];
      const healedOldUris = new Set<string>();
      const filePointerByRel = new Map<string, string>();

      // 3. 对齐所有文件节点（先处理已有路径，再处理新增/重命名路径）
      const sortedFileRels = Array.from(diskFiles.keys()).sort();
      for (const rel of sortedFileRels) {
        const entry = diskFiles.get(rel)!;
        const uri = toVaultUri(rel);
        const existingPid = aliasToPointerId.get(uri);

        if (existingPid) {
          const node = this.pointer.getNode(existingPid);
          if (node) {
            const changed =
              node.contentHash !== (entry.contentHash ?? null) ||
              node.label !== entry.name ||
              node.props.relPath !== rel ||
              node.props.size !== entry.size;
            if (changed) {
              this.pointer.updateNode(node.id, {
                label: entry.name,
                contentHash: entry.contentHash ?? null,
                props: {
                  relPath: rel,
                  name: entry.name,
                  parentDir: entry.parentDir,
                  size: entry.size,
                  mtimeMs: entry.mtimeMs,
                },
              });
              updated += 1;
            }
            filePointerByRel.set(rel, node.id);
            continue;
          }
        }

        // 检查是否可从消失的同指纹旧文件自愈迁移
        const candidates = entry.contentHash
          ? vanishedFileByHash.get(entry.contentHash)
          : undefined;
        const healedCandidate = candidates && candidates.length > 0 ? candidates.shift() : undefined;

        if (healedCandidate) {
          const { oldRel, oldUri, node } = healedCandidate;
          this.pointer.unbindAlias(oldUri);
          this.pointer.bindAlias(node.id, uri);
          this.pointer.updateNode(node.id, {
            label: entry.name,
            contentHash: entry.contentHash ?? null,
            props: {
              relPath: rel,
              name: entry.name,
              parentDir: entry.parentDir,
              size: entry.size,
              mtimeMs: entry.mtimeMs,
            },
          });
          healedOldUris.add(oldUri);
          healedRenames.push({
            pointerId: node.id,
            from: oldRel,
            to: rel,
            contentHash: entry.contentHash!,
          });
          updated += 1;
          filePointerByRel.set(rel, node.id);
        } else {
          // 新建 vault.file 节点
          const node = this.pointer.createAtom({
            kind: 'vault.file',
            label: entry.name,
            contentHash: entry.contentHash ?? null,
            alias: uri,
            props: {
              relPath: rel,
              name: entry.name,
              parentDir: entry.parentDir,
              size: entry.size,
              mtimeMs: entry.mtimeMs,
            },
          });
          created += 1;
          filePointerByRel.set(rel, node.id);
        }
      }

      // 4. 清理未自愈的失效别名
      const removedAliases: string[] = [];
      for (const oldUri of vanishedUris) {
        if (healedOldUris.has(oldUri)) continue;
        if (this.pointer.unbindAlias(oldUri)) {
          removedAliases.push(oldUri);
        }
      }

      // 5. 自底向上对齐所有目录节点（深度深的先 compose，最后根目录）
      const allDirRels = ['', ...Array.from(diskDirs.keys())];
      allDirRels.sort((a, b) => {
        const depthA = a === '' ? 0 : a.split('/').length;
        const depthB = b === '' ? 0 : b.split('/').length;
        if (depthB !== depthA) return depthB - depthA;
        return a.localeCompare(b);
      });

      const dirPointerByRel = new Map<string, string>();
      for (const dirRel of allDirRels) {
        const uri = toVaultUri(dirRel);
        const dirName = dirRel === '' ? path.basename(this.vaultRoot) || 'vault' : path.posix.basename(dirRel);
        const parentDir = dirRel === '' ? '' : (dirRel.includes('/') ? dirRel.slice(0, dirRel.lastIndexOf('/')) : '');

        // 收集该目录的直接子目录与直接文件
        const directSubDirs = Array.from(diskDirs.values())
          .filter((d) => d.parentDir === dirRel)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((d) => dirPointerByRel.get(d.relPath)!)
          .filter(Boolean);

        const directFiles = Array.from(diskFiles.values())
          .filter((f) => f.parentDir === dirRel)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((f) => filePointerByRel.get(f.relPath)!)
          .filter(Boolean);

        const memberIds = [...directSubDirs, ...directFiles];
        const existingDirPid = aliasToPointerId.get(uri);
        const existingDirNode = existingDirPid ? this.pointer.getNode(existingDirPid) : null;

        if (existingDirNode) {
          this.pointer.compose({
            existingId: existingDirNode.id,
            kind: 'vault.dir',
            label: dirName,
            members: memberIds.map((id, idx) => ({ id, orderIndex: idx })),
            replaceMembers: true,
            props: { relPath: dirRel, name: dirName, parentDir },
          });
          dirPointerByRel.set(dirRel, existingDirNode.id);
          updated += 1;
        } else {
          const composed = this.pointer.compose({
            kind: 'vault.dir',
            label: dirName,
            alias: uri,
            members: memberIds.map((id, idx) => ({ id, orderIndex: idx })),
            props: { relPath: dirRel, name: dirName, parentDir },
          });
          dirPointerByRel.set(dirRel, composed.id);
          created += 1;
        }
      }

      const rootPointerId = dirPointerByRel.get('')!;
      return {
        rootPointerId,
        dirsSynced: allDirRels.length,
        filesSynced: diskFiles.size,
        created,
        updated,
        healedRenames,
        removedAliases,
      };
    });
  }

  /**
   * 文件内子图懒展开注册：
   * 供上层 Subengine 按需将文件内部结构（章节、导图节点、摘录、表格行等）
   * 注册为该文件 Pointer 的 `decompose` 子图。
   */
  public registerFileSubgraph(
    fileIdOrUri: string,
    subNodes: FileSubNodeSpec[],
    internalEdges: FileSubEdgeSpec[] = [],
    options: RegisterFileSubgraphOptions = {}
  ): DecomposeResult {
    return this.pointer.db.transaction(() => {
      const fileNode =
        this.pointer.resolve(fileIdOrUri) ??
        this.pointer.resolve(toVaultUri(fileIdOrUri));
      if (!fileNode) {
        throw new Error(`registerFileSubgraph: 文件 Pointer 不存在 (${fileIdOrUri})`);
      }

      const keyToPointerId = new Map<string, string>();
      const memberSpecs: Array<{ id: string; orderIndex: number }> = [];

      subNodes.forEach((spec, idx) => {
        let node: PointerNode;
        const reusable =
          (spec.existingId ? this.pointer.resolve(spec.existingId) : null) ??
          (spec.alias ? this.pointer.resolve(spec.alias) : null);

        if (reusable) {
          node = this.pointer.updateNode(reusable.id, {
            kind: spec.kind,
            label: spec.label,
            props: spec.props,
            contentHash: spec.contentHash,
            canonicalHash: spec.canonicalHash,
          });
          if (spec.alias) {
            this.pointer.bindAlias(node.id, spec.alias);
          }
        } else {
          node = this.pointer.createAtom({
            kind: spec.kind,
            label: spec.label,
            props: spec.props,
            contentHash: spec.contentHash,
            canonicalHash: spec.canonicalHash,
            alias: spec.alias,
          });
        }

        if (spec.key) keyToPointerId.set(spec.key, node.id);
        if (spec.alias) keyToPointerId.set(spec.alias, node.id);
        memberSpecs.push({ id: node.id, orderIndex: spec.orderIndex ?? idx });
      });

      const resolvedEdges: ComposeInternalEdgeSpec[] = internalEdges.map((edge) => ({
        src: keyToPointerId.get(edge.src) ?? edge.src,
        dst: keyToPointerId.get(edge.dst) ?? edge.dst,
        relType: edge.relType,
        props: edge.props,
        orderIndex: edge.orderIndex,
      }));

      this.pointer.compose({
        existingId: fileNode.id,
        kind: fileNode.kind,
        label: fileNode.label,
        members: memberSpecs,
        internalEdges: resolvedEdges,
        replaceMembers: options.replace !== false,
      });

      return this.pointer.decompose(fileNode.id);
    });
  }
}
