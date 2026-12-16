/**
 * Vault File System abstraction & directory standards
 */

import { DatasetCategory } from '../core/types.js';

export interface FileStat {
  isFile: boolean;
  isDirectory: boolean;
  size: number;
  mtime: number;
}

export type FileChangeType = 'created' | 'updated' | 'deleted';

export interface WatcherSubscription {
  dispose(): void | Promise<void>;
}

export interface IVaultFileSystem {
  // Text reading & writing
  readText(path: string): Promise<string>;
  writeText(path: string, content: string): Promise<void>;

  // Binary reading & writing (for materials: images, videos, 3D glb models)
  readBinary(path: string): Promise<Uint8Array>;
  writeBinary(path: string, data: Uint8Array): Promise<void>;

  // Metadata & Directory operations
  exists(path: string): Promise<boolean>;
  stat(path: string): Promise<FileStat | null>;
  listFiles(dirPath: string, recursive?: boolean): Promise<string[]>;
  deleteFile(path: string): Promise<void>;
  mkdirp(dirPath: string): Promise<void>;

  // Resource URI projection (Webview / Renderer consumption)
  resolveResourceUrl(path: string): Promise<string>;

  // File system watching
  watch(
    pattern: string,
    onChange: (path: string, type: FileChangeType) => void
  ): WatcherSubscription;
}

export const VAULT_PATHS = {
  META: '.unidataset/meta.json',
  DATASETS_DIR: '.unidataset/datasets',
  datasetFile(category: DatasetCategory, id: string): string {
    return `${this.DATASETS_DIR}/${category}/${id}.json`;
  },
  parseDatasetFile(path: string): { category: DatasetCategory; id: string } | null {
    const normalized = path.replace(/\\/g, '/').replace(/^\/+/, '');
    const prefix = `${this.DATASETS_DIR}/`;
    if (!normalized.startsWith(prefix) || !normalized.endsWith('.json')) {
      return null;
    }
    const sub = normalized.slice(prefix.length, -5); // strip .json
    const [category, ...idParts] = sub.split('/');
    if (!category || idParts.length === 0) return null;
    return {
      category: category as DatasetCategory,
      id: idParts.join('/'),
    };
  },
  ASSETS_DIR: 'assets/materials',
};
