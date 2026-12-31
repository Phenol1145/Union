import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import { FileChangeType, FileStat, IVaultFileSystem, WatcherSubscription } from './types.js';
import { normalizeVaultPath } from './pathUtils.js';
import { flatMapId, MapObjectIndex, type VaultDirent } from './mapObjects.js';

export class NodeVaultFs implements IVaultFileSystem {
  private rootPath: string;
  readonly mapObjects: MapObjectIndex;
  managedWrite?: (locator: string, bytes: Buffer) => void;

  constructor(vaultRoot: string) {
    this.rootPath = path.resolve(vaultRoot);
    this.mapObjects = new MapObjectIndex(this.rootPath);
  }

  private toAbsolutePath(vaultRelativePath: string): string {
    const norm = normalizeVaultPath(vaultRelativePath);
    const abs = path.resolve(this.rootPath, this.mapObjects.diskKey(norm));
    const rootWithSep = this.rootPath.endsWith(path.sep) ? this.rootPath : this.rootPath + path.sep;
    if (abs !== this.rootPath && !abs.startsWith(rootWithSep)) {
      throw new Error(`Path escapes vault root: ${vaultRelativePath}`);
    }
    return abs;
  }

  private toRelativePath(absolutePath: string): string {
    const rel = path.relative(this.rootPath, absolutePath);
    return this.mapObjects.locator(normalizeVaultPath(rel));
  }

  public async readText(vaultRelativePath: string): Promise<string> {
    const abs = this.toAbsolutePath(vaultRelativePath);
    return await fs.readFile(abs, 'utf-8');
  }

  public async writeText(vaultRelativePath: string, content: string): Promise<void> {
    const locator = normalizeVaultPath(vaultRelativePath);
    if ((this.mapObjects.idFor(locator) || flatMapId(locator)) && this.managedWrite) return this.managedWrite(locator, Buffer.from(content));
    this.mapObjects.guardMutation(locator);
    const abs = this.toAbsolutePath(vaultRelativePath);
    await fs.mkdir(path.dirname(abs), { recursive: true });

    // Atomic write via temp file + rename
    const tmp = `${abs}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    await fs.writeFile(tmp, content, 'utf-8');
    await fs.rename(tmp, abs);
  }

  public async readBinary(vaultRelativePath: string): Promise<Uint8Array> {
    const abs = this.toAbsolutePath(vaultRelativePath);
    const buf = await fs.readFile(abs);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  public async writeBinary(vaultRelativePath: string, data: Uint8Array): Promise<void> {
    const locator = normalizeVaultPath(vaultRelativePath);
    if ((this.mapObjects.idFor(locator) || flatMapId(locator)) && this.managedWrite) return this.managedWrite(locator, Buffer.from(data));
    this.mapObjects.guardMutation(locator);
    const abs = this.toAbsolutePath(vaultRelativePath);
    await fs.mkdir(path.dirname(abs), { recursive: true });

    const tmp = `${abs}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, abs);
  }

  public async exists(vaultRelativePath: string): Promise<boolean> {
    if (this.mapObjects.isDirectory(normalizeVaultPath(vaultRelativePath))) return true;
    try {
      const abs = this.toAbsolutePath(vaultRelativePath);
      await fs.access(abs);
      return true;
    } catch {
      return false;
    }
  }

  public async stat(vaultRelativePath: string): Promise<FileStat | null> {
    try {
      const abs = this.toAbsolutePath(vaultRelativePath);
      if (this.mapObjects.isDirectory(normalizeVaultPath(vaultRelativePath)) && !fsSync.existsSync(abs)) {
        return {isDirectory:true,isFile:false,size:0,mtime:0};
      }
      const st = await fs.stat(abs);
      return {
        isFile: st.isFile(),
        isDirectory: st.isDirectory(),
        size: st.size,
        mtime: st.mtimeMs,
      };
    } catch {
      return null;
    }
  }

  public async listFiles(dirPath: string, recursive = false): Promise<string[]> {
    const absDir = this.toAbsolutePath(dirPath);
    const results: string[] = [];

    const walk = async (current: string) => {
      let entries: VaultDirent[];
      try {
        entries = this.mapObjects.children(this.toRelativePath(current));
      } catch {
        return;
      }

      for (const entry of entries) {
        const fullPath = path.join(current, entry.name);
        if (entry.isFile()) {
          results.push(this.toRelativePath(fullPath));
        } else if (entry.isDirectory() && recursive) {
          await walk(fullPath);
        }
      }
    };

    await walk(absDir);
    return results.sort();
  }

  public async deleteFile(vaultRelativePath: string): Promise<void> {
    this.mapObjects.guardMutation(normalizeVaultPath(vaultRelativePath));
    const abs = this.toAbsolutePath(vaultRelativePath);
    try {
      await fs.unlink(abs);
    } catch (e: unknown) {
      if ((e as { code?: string })?.code !== 'ENOENT') {
        throw e;
      }
    }
  }

  public async mkdirp(dirPath: string): Promise<void> {
    const abs = this.toAbsolutePath(dirPath);
    await fs.mkdir(abs, { recursive: true });
  }

  public async resolveResourceUrl(vaultRelativePath: string): Promise<string> {
    const abs = this.toAbsolutePath(vaultRelativePath);
    return `file://${abs}`;
  }

  public watch(
    pattern: string,
    onChange: (path: string, type: FileChangeType) => void
  ): WatcherSubscription {
    try {
      const watcher = fsSync.watch(
        this.rootPath,
        { recursive: true },
        (eventType, filename) => {
          if (!filename) return;
          const rel = this.mapObjects.locator(normalizeVaultPath(filename.toString()));
          if (pattern === '**' || pattern === '*' || rel.includes(pattern.replace(/\*/g, ''))) {
            const changeType: FileChangeType = eventType === 'rename' ? 'updated' : 'updated';
            onChange(rel, changeType);
          }
        }
      );

      return {
        dispose: () => {
          watcher.close();
        },
      };
    } catch {
      // If fs.watch fails (e.g. unsupported platform recursive watch), return no-op subscription
      return { dispose: () => {} };
    }
  }
}
