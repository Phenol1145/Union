import { FileChangeType, FileStat, IVaultFileSystem, WatcherSubscription } from './types.js';
import { normalizeVaultPath } from './pathUtils.js';

interface MemoryFile {
  data: Uint8Array;
  mtime: number;
}

export class MemoryVaultFs implements IVaultFileSystem {
  private files = new Map<string, MemoryFile>();
  private directories = new Set<string>();
  private watchers = new Set<{
    pattern: string;
    callback: (path: string, type: FileChangeType) => void;
  }>();

  private encoder = new TextEncoder();
  private decoder = new TextDecoder();

  constructor() {
    this.directories.add('');
  }

  public async readText(path: string): Promise<string> {
    const bytes = await this.readBinary(path);
    return this.decoder.decode(bytes);
  }

  public async writeText(path: string, content: string): Promise<void> {
    const bytes = this.encoder.encode(content);
    await this.writeBinary(path, bytes);
  }

  public async readBinary(path: string): Promise<Uint8Array> {
    const norm = normalizeVaultPath(path);
    const file = this.files.get(norm);
    if (!file) {
      throw new Error(`File not found: ${norm}`);
    }
    // Return a copy to simulate real FS isolation
    return new Uint8Array(file.data);
  }

  public async writeBinary(path: string, data: Uint8Array): Promise<void> {
    const norm = normalizeVaultPath(path);
    const exists = this.files.has(norm);

    // Auto-create parent directories
    const segs = norm.split('/');
    for (let i = 1; i < segs.length; i++) {
      this.directories.add(segs.slice(0, i).join('/'));
    }

    this.files.set(norm, {
      data: new Uint8Array(data),
      mtime: Date.now(),
    });

    const changeType: FileChangeType = exists ? 'updated' : 'created';
    this.notifyWatchers(norm, changeType);
  }

  public async exists(path: string): Promise<boolean> {
    const norm = normalizeVaultPath(path);
    return this.files.has(norm) || this.directories.has(norm);
  }

  public async stat(path: string): Promise<FileStat | null> {
    const norm = normalizeVaultPath(path);
    if (this.files.has(norm)) {
      const f = this.files.get(norm)!;
      return {
        isFile: true,
        isDirectory: false,
        size: f.data.length,
        mtime: f.mtime,
      };
    }
    if (this.directories.has(norm) || norm === '') {
      return {
        isFile: false,
        isDirectory: true,
        size: 0,
        mtime: Date.now(),
      };
    }
    return null;
  }

  public async listFiles(dirPath: string, recursive = false): Promise<string[]> {
    const normDir = normalizeVaultPath(dirPath);
    const prefix = normDir ? `${normDir}/` : '';
    const results: string[] = [];

    for (const filePath of this.files.keys()) {
      if (!filePath.startsWith(prefix)) continue;
      const sub = filePath.slice(prefix.length);
      if (!recursive && sub.includes('/')) continue;
      results.push(filePath);
    }

    return results.sort();
  }

  public async deleteFile(path: string): Promise<void> {
    const norm = normalizeVaultPath(path);
    if (this.files.delete(norm)) {
      this.notifyWatchers(norm, 'deleted');
    }
  }

  public async mkdirp(dirPath: string): Promise<void> {
    const norm = normalizeVaultPath(dirPath);
    if (!norm) return;
    const segs = norm.split('/');
    for (let i = 1; i <= segs.length; i++) {
      this.directories.add(segs.slice(0, i).join('/'));
    }
  }

  public async resolveResourceUrl(path: string): Promise<string> {
    const norm = normalizeVaultPath(path);
    return `memory://${norm}`;
  }

  public watch(
    pattern: string,
    onChange: (path: string, type: FileChangeType) => void
  ): WatcherSubscription {
    const watcher = { pattern, callback: onChange };
    this.watchers.add(watcher);
    return {
      dispose: () => {
        this.watchers.delete(watcher);
      },
    };
  }

  private notifyWatchers(path: string, type: FileChangeType): void {
    for (const watcher of this.watchers) {
      if (watcher.pattern === '**' || watcher.pattern === '*' || path.includes(watcher.pattern.replace(/\*/g, ''))) {
        try {
          watcher.callback(path, type);
        } catch (e) {
          console.error('[MemoryVaultFs] Watcher callback error:', e);
        }
      }
    }
  }

  public clear(): void {
    this.files.clear();
    this.directories.clear();
    this.directories.add('');
  }
}
