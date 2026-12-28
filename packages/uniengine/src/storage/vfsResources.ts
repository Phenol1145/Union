import { randomUUID } from 'node:crypto';
import type { EngineKernels } from '../kernels/index.js';
import { queryBaseView, type StorageBaseView } from './views.js';
import type { StorageEntriesMetaStore } from './meta.js';
import type { StorageSpaceRoots } from './zones.js';
import { StorageVfsStore } from './vfs.js';

interface Binding { resource_id: string; rel_path: string; identity: string }

/** Persistent file IDs. Discovering files does not import their contents or edit their metadata. */
export class StorageVfsResources {
  readonly tree: StorageVfsStore;

  constructor(private readonly kernels: EngineKernels) {
    kernels.db.sqlExec(
      'CREATE TABLE IF NOT EXISTS storage_vfs_resources (' +
      'resource_id TEXT PRIMARY KEY, rel_path TEXT NOT NULL, identity TEXT NOT NULL UNIQUE)'
    );
    this.tree = new StorageVfsStore(kernels.db);
  }

  private register(relPath: string): string | undefined {
    const { db, vault } = this.kernels;
    let identity: string | null;
    try { identity = vault.projectionIdentity(relPath); } catch { return; }
    if (!identity) return;
    const [record] = db.sqlQuery<Binding>('SELECT * FROM storage_vfs_resources WHERE identity=?', [identity]);
    if (!record) {
      const resourceId = randomUUID();
      db.sqlExec('INSERT INTO storage_vfs_resources(resource_id,rel_path,identity) VALUES (?,?,?)',
        [resourceId,relPath,identity]);
      return resourceId;
    }
    if (record.rel_path !== relPath) {
      db.sqlExec('UPDATE storage_vfs_resources SET rel_path=? WHERE resource_id=?', [relPath,record.resource_id]);
    }
    return record.resource_id;
  }

  /** Scope this projection to file types the UniMap Vault provider can actually open. */
  syncMaps(roots: StorageSpaceRoots, view: StorageBaseView, metaStore: StorageEntriesMetaStore) {
    const { db, vault } = this.kernels;
    if (roots.workspaceRoot !== vault.vaultRoot) throw new Error('资料库根目录不一致');
    const spaces = view.source.spaces;
    if (spaces.length && !spaces.includes('workspace')) return this.tree.sync(view.id, []);
    // Never interpret an external mount's relative path as a writable Vault path.
    const scoped: StorageBaseView = {
      ...view, source: { ...view.source, spaces: ['workspace'], includeFolders: false },
    };
    const { items } = queryBaseView(roots, scoped, {
      metaStore, maxFiles: Number.MAX_SAFE_INTEGER, maxDepth: Number.MAX_SAFE_INTEGER,
      acceptEntry: (rel, entry) => !vault.isExcludedProjection(rel)
        && (entry.isDirectory() || (entry.isFile() && /\.(um|olook|mmd|mermaid)$/i.test(rel)))
        && !/[\\:\x00-\x1f]|%(?:2e|2f|5c|00|25)/i.test(rel)
        && rel.split('/').every(part => part.trim() === part),
    });
    // This provider opens editable documents. A read-only pin must not become an
    // editable reference merely because a workspace query also matched its file.
    const readOnly = new Set(view.pins?.filter(pin => pin.access !== 'rw').map(pin => pin.physicalId));
    return db.transaction(() => {
      const members = [];
      for (const item of items) {
        if (item.kind !== 'file' || item.mountId || item.space !== 'workspace' || readOnly.has(item.physicalId)) continue;
        const resourceId = this.register(item.relPath);
        if (resourceId) members.push({ resourceId, relPath:item.relPath, physicalId:item.physicalId });
      }
      return this.tree.sync(view.id, members);
    });
  }

  /** Resolve only a currently registered physical file, never the logical name supplied by a view. */
  verified(file: string, resourceId?: string): string | undefined {
    const { vault, db } = this.kernels;
    let identity: string | null;
    try { identity = vault.projectionIdentity(file); } catch { return; }
    if (!identity) return;
    const [record] = db.sqlQuery<Binding>(
      'SELECT * FROM storage_vfs_resources WHERE identity=? AND rel_path=?', [identity,file]
    );
    if (!record || (resourceId !== undefined && record.resource_id !== resourceId)) return;
    return record.resource_id;
  }

  /** Atomic writes replace the inode. Transfer identity only for this confirmed, in-process write. */
  saved(file: string, resourceId: string) {
    const identity = this.kernels.vault.projectionIdentity(file);
    if (!identity) throw new Error('无法核实已保存文件的身份');
    const result = this.kernels.db.sqlExec(
      'UPDATE storage_vfs_resources SET identity=? WHERE resource_id=? AND rel_path=?',
      [identity,resourceId,file]
    );
    if (!result.changes) throw new Error('资料库资源身份已变化');
  }
}
