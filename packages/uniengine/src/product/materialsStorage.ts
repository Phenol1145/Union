/**
 * Union Engine 原料库物理存储服务（Materials Root Storage Boundary）
 *
 * 严格遵循三目录绑定原则：
 * - 全部操作严格限定在 `materialsRoot` 边界内，提供路径归一化与防目录穿越守卫；
 * - 供 `MaterialsSubengine` 通过接口注入消费，确保 `src/materials/` 保持零裸 `node:fs` 导入；
 * - 原子写入采用同目录临时文件 + rename，避免半成品落盘。
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  MaterialStorageAdapter,
  MaterialStorageFileInfo,
  MaterialStorageListEntry,
  MaterialStorageStat,
  MaterialStorageWriteResult,
} from '../materials/types.js';

function normalizeMaterialsRelPath(relPath: string): string {
  const trimmed = relPath.trim();
  if (!trimmed) return '';
  if (trimmed.includes('\0')) {
    throw new Error(`MaterialsStorageService 安全错误：路径包含非法空字符 (${relPath})`);
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(`MaterialsStorageService 安全错误：禁止绝对路径 (${relPath})`);
  }
  const posix = trimmed.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!posix || posix === '.') return '';
  const parts = posix.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..' || p.includes('\0'))) {
    throw new Error(`MaterialsStorageService 安全错误：路径不允许包含 ".." 或非法字符 (${relPath})`);
  }
  return parts.join('/');
}

function sha256Buffer(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function writeBytesAtomic(absPath: string, data: Buffer): void {
  const dir = path.dirname(absPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, data);
    fs.renameSync(tmpPath, absPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

export class MaterialsStorageService implements MaterialStorageAdapter {
  public readonly materialsRoot: string;

  constructor(options: { materialsRoot: string }) {
    this.materialsRoot = path.resolve(options.materialsRoot);
  }

  public resolveSafePath(relPath: string): string {
    const norm = normalizeMaterialsRelPath(relPath);
    const abs = path.resolve(this.materialsRoot, norm);
    const rootWithSep = this.materialsRoot.endsWith(path.sep)
      ? this.materialsRoot
      : `${this.materialsRoot}${path.sep}`;
    if (abs !== this.materialsRoot && !abs.startsWith(rootWithSep)) {
      throw new Error(`MaterialsStorageService 安全错误：路径越界 (${relPath})`);
    }
    return abs;
  }

  public isInsideMaterialsRoot(candidatePath: string): string | null {
    const abs = path.resolve(candidatePath);
    const rootWithSep = this.materialsRoot.endsWith(path.sep)
      ? this.materialsRoot
      : `${this.materialsRoot}${path.sep}`;
    if (abs === this.materialsRoot) return '';
    if (abs.startsWith(rootWithSep)) {
      return path.relative(this.materialsRoot, abs).split(path.sep).join('/');
    }
    return null;
  }

  public exists(relPath: string): boolean {
    const norm = normalizeMaterialsRelPath(relPath);
    if (!norm) return fs.existsSync(this.materialsRoot);
    return fs.existsSync(this.resolveSafePath(norm));
  }

  public rootExists(): boolean {
    try {
      return fs.existsSync(this.materialsRoot) && fs.statSync(this.materialsRoot).isDirectory();
    } catch {
      return false;
    }
  }

  public stat(relPath: string): MaterialStorageStat | null {
    const norm = normalizeMaterialsRelPath(relPath);
    const abs = this.resolveSafePath(norm);
    try {
      const st = fs.statSync(abs);
      return {
        relPath: norm,
        isFile: st.isFile(),
        isDirectory: st.isDirectory(),
        size: st.size,
        mtimeMs: st.mtimeMs,
      };
    } catch {
      return null;
    }
  }

  public readMaterialFile(relPath: string): MaterialStorageFileInfo {
    const norm = normalizeMaterialsRelPath(relPath);
    if (!norm) {
      throw new Error('MaterialsStorageService: relPath 必须为非空文件路径');
    }
    const abs = this.resolveSafePath(norm);
    if (!fs.existsSync(abs)) {
      throw new Error(`原料文件不存在于 materialsRoot (${norm})`);
    }
    const st = fs.statSync(abs);
    if (!st.isFile()) {
      throw new Error(`原料路径不是常规文件 (${norm})`);
    }
    const bytes = fs.readFileSync(abs);
    return {
      relPath: norm,
      bytes,
      byteSize: st.size,
      contentHash: sha256Buffer(bytes),
    };
  }

  public writeMaterialBinary(relPath: string, data: Buffer): MaterialStorageWriteResult {
    const norm = normalizeMaterialsRelPath(relPath);
    if (!norm) {
      throw new Error('MaterialsStorageService: relPath 必须为非空文件路径');
    }
    const absPath = this.resolveSafePath(norm);
    writeBytesAtomic(absPath, data);
    return {
      relPath: norm,
      absPath,
      byteSize: data.byteLength,
      contentHash: sha256Buffer(data),
    };
  }

  public writeMaterialText(relPath: string, content: string): MaterialStorageWriteResult {
    return this.writeMaterialBinary(relPath, Buffer.from(content, 'utf8'));
  }

  public computeFileHash(relPath: string): string {
    return this.readMaterialFile(relPath).contentHash;
  }

  public listMaterialsDir(
    subpath = '',
    options: { recursive?: boolean } = {}
  ): MaterialStorageListEntry[] {
    const normDir = normalizeMaterialsRelPath(subpath);
    const absDir = this.resolveSafePath(normDir);
    if (!fs.existsSync(absDir)) {
      return [];
    }
    const recursive = options.recursive === true;
    const entries: MaterialStorageListEntry[] = [];

    const walk = (dirAbs: string, relPrefix: string): void => {
      let dirents: fs.Dirent[];
      try {
        dirents = fs.readdirSync(dirAbs, { withFileTypes: true });
      } catch {
        return;
      }
      dirents.sort((a, b) => a.name.localeCompare(b.name));
      for (const d of dirents) {
        if (d.name.startsWith('.') || d.name === 'node_modules') continue;
        const childRel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
        const childAbs = path.join(dirAbs, d.name);
        if (d.isDirectory()) {
          let mtimeMs: number | undefined;
          try {
            mtimeMs = fs.statSync(childAbs).mtimeMs;
          } catch {
            // ignore
          }
          entries.push({
            name: d.name,
            relPath: childRel,
            type: 'dir',
            mtimeMs,
          });
          if (recursive) {
            walk(childAbs, childRel);
          }
        } else if (d.isFile()) {
          let size: number | undefined;
          let mtimeMs: number | undefined;
          let contentHash: string | undefined;
          try {
            const st = fs.statSync(childAbs);
            size = st.size;
            mtimeMs = st.mtimeMs;
            if (recursive) {
              contentHash = sha256Buffer(fs.readFileSync(childAbs));
            }
          } catch {
            // ignore
          }
          entries.push({
            name: d.name,
            relPath: childRel,
            type: 'file',
            size,
            mtimeMs,
            ...(contentHash ? { contentHash } : {}),
          });
        }
      }
    };

    walk(absDir, normDir);
    return entries;
  }
}
