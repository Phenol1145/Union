import { randomUUID } from 'node:crypto';
import { flatMapId } from '@uni/unidataset';
import { isDeepStrictEqual } from 'node:util';
import { posix } from 'node:path';
import type { DatasetRecord, KernelDatasetStore } from '../dataset/store.js';
import {
  DATASET_DB_FILE_VERSION, DATASET_GRAPHS_DIR, DATASET_TABLES_DIR, USGD_KIND, USTD_KIND,
  datasetDbFileRelPath, isSplitDbCategory, isSystemTableFileName,
} from '../dataset/dbFiles.js';
import type { EngineKernels } from '../kernels/index.js';
import { compileBaseViewFilter, queryBaseView, type StorageBaseView, type StorageBaseViewQueryOptions, type StorageEntryRecord } from './views.js';
import type { StorageEntriesMetaStore } from './meta.js';
import type { StorageSpaceRoots } from './zones.js';
import { datasetTreeKey, initialVfsName, mapDirectory, StorageVfsStore, type VfsMutation, type VfsResource, type VfsSnapshot } from './vfs.js';

interface Binding { resource_id: string; rel_path: string; identity: string }
const mapExtension = /\.(um|olook|mmd|mermaid)$/i;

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
    // Migrated locators and flat objects created here must not silently acquire
    // a different identity after an external replacement or a partial restore.
    const managed = vault.mapObjects.idFor(relPath);
    const id = managed ?? flatMapId(relPath);
    if (id) {
      const [pinned] = db.sqlQuery<Binding>('SELECT * FROM storage_vfs_resources WHERE resource_id=?', [id]);
      if (managed || pinned) {
        return pinned?.rel_path === relPath && pinned.identity === identity ? id : undefined;
      }
    }
    const [record] = db.sqlQuery<Binding>('SELECT * FROM storage_vfs_resources WHERE identity=?', [identity]);
    if (!record) {
      const resourceId = randomUUID();
      db.sqlExec('INSERT INTO storage_vfs_resources(resource_id,rel_path,identity) VALUES (?,?,?)',
        [resourceId,relPath,identity]);
      return resourceId;
    }
    if (record.rel_path !== relPath) {
      if (vault.mapObjects.idFor(record.rel_path) || flatMapId(record.rel_path) === record.resource_id) return;
      db.sqlExec('UPDATE storage_vfs_resources SET rel_path=? WHERE resource_id=?', [relPath,record.resource_id]);
    }
    return record.resource_id;
  }

  private workspaceFiles(roots: StorageSpaceRoots, view: StorageBaseView, metaStore: StorageEntriesMetaStore,
    matches: NonNullable<StorageBaseViewQueryOptions['acceptEntry']>) {
    const { vault } = this.kernels;
    if (roots.workspaceRoot !== vault.vaultRoot) throw new Error('资料库根目录不一致');
    const spaces = view.source.spaces;
    if (spaces.length && !spaces.includes('workspace')) return [];
    // Never interpret an external mount's relative path as a writable Vault path.
    const scoped: StorageBaseView = {
      ...view, source: { ...view.source, spaces: ['workspace'], includeFolders: false },
    };
    const { items } = queryBaseView(roots, scoped, {
      metaStore, maxFiles: Number.MAX_SAFE_INTEGER, maxDepth: Number.MAX_SAFE_INTEGER,
      acceptEntry: (rel, entry) => !vault.isExcludedProjection(rel)
        && matches(rel, entry)
        && !/[\\:\x00-\x1f]|%(?:2e|2f|5c|00|25)/i.test(rel)
        && rel.split('/').every(part => part.trim() === part),
    });
    // This provider opens editable documents. A read-only pin must not become an
    // editable reference merely because a workspace query also matched its file.
    const readOnly = new Set(view.pins?.filter(pin => pin.access !== 'rw').map(pin => pin.physicalId));
    return items.filter(item => item.kind === 'file' && !item.mountId &&
      item.space === 'workspace' && !readOnly.has(item.physicalId));
  }

  /** Always discover the complete directory. A filter must never retire an unrelated binding. */
  syncMaps(roots: StorageSpaceRoots, view: StorageBaseView, metaStore: StorageEntriesMetaStore, mutation?: VfsMutation) {
    const base: StorageBaseView = { id: mapDirectory, name: mapDirectory, source: {spaces:['workspace']},
      layout:'list', createdAt:0, updatedAt:0 };
    const items = this.workspaceFiles(roots, base, metaStore, (rel, entry) =>
      entry.isDirectory() || (entry.isFile() && mapExtension.test(rel)));
    const filter = view.id === mapDirectory ? base : view;
    const inWorkspace = !filter.source.spaces.length || filter.source.spaces.includes('workspace');
    const matches = compileBaseViewFilter(filter);
    const readOnly = new Set(view.pins?.filter(pin => pin.access !== 'rw').map(pin => pin.physicalId));
    const records = new Map<string, StorageEntryRecord>();
    const project = (snapshot: VfsSnapshot) => {
      const entries = snapshot.entries.filter(entry => {
        if (entry.kind === 'folder') return inWorkspace;
        const record = records.get(entry.resourceId!);
        // Filter by logical name and path. The returned physicalId and relPath stay
        // attached to the original for metadata, pins, links and optimistic writes.
        return record && !readOnly.has(record.physicalId) &&
          matches({ ...record, name: entry.name, relPath: entry.path });
      });
      const hidden = snapshot.hidden.filter(entry => {
        const record = records.get(entry.resourceId);
        return record && !readOnly.has(record.physicalId) &&
          matches({ ...record, name: entry.name!, relPath: entry.name! });
      });
      return { ...snapshot, viewId: view.id, entries, hidden };
    };
    return this.kernels.db.transaction(() => {
      const members: VfsResource[] = [];
      for (const item of items) {
        const resourceId = this.register(item.relPath);
        if (!resourceId) continue;
        records.set(resourceId, item);
        members.push({ resourceId, relPath:item.relPath, physicalId:item.physicalId });
      }
      const visible = project(this.tree.sync(mapDirectory, members));
      if (!mutation) return visible;
      if (!inWorkspace) throw Object.assign(new Error('视图不包含工作区'), { code:'INVALID_PARAMS' });
      const allowed = new Set(visible.hidden.map(item => item.resourceId));
      for (const entry of visible.entries) if (entry.resourceId) allowed.add(entry.resourceId);
      return project(this.tree.change(mapDirectory, mutation.expectedRevision, mutation.action, allowed));
    });
  }

  /** Legacy editor URIs may lack a resource ID. Never re-bind a stale URI to a replacement. */
  locate(roots: StorageSpaceRoots, view: StorageBaseView, metaStore: StorageEntriesMetaStore, file: string) {
    const known = this.kernels.db.sqlQuery<Binding>(
      'SELECT * FROM storage_vfs_resources WHERE rel_path=? LIMIT 2', [file]);
    if (known.length) {
      // The same locator may have been reused after an external replacement.
      // Only the caller of read/write with an explicit ID can disambiguate it.
      if (known.length === 1 && this.verified(file, known[0].resource_id)) {
        return { file, resourceId: known[0].resource_id };
      }
      return;
    }
    const snapshot = this.syncMaps(roots, view, metaStore);
    const resourceId = this.verified(file);
    if (resourceId && snapshot.entries.some(entry => entry.resourceId === resourceId && entry.relPath === file)) {
      return {file, resourceId};
    }
  }

  /** Only a successful slot reservation may create an original. Never create the logical directory on disk. */
  createMap(roots: StorageSpaceRoots, view: StorageBaseView, metaStore: StorageEntriesMetaStore,
    expectedRevision: number, parentId: string | null, name: string, text: string) {
    const { db, vault } = this.kernels;
    const resourceId = randomUUID();
    const relPath = 'UniMap/' + resourceId + posix.extname(name);
    if (view.id !== mapDirectory || vault.isExcludedProjection(relPath)) {
      throw Object.assign(new Error('请在全部文件中新建导图'), {code:'INVALID_PARAMS'});
    }
    let created: string | null = null;
    try {
      return db.transaction(() => {
        const previous = this.syncMaps(roots, view, metaStore);
        const snapshot = this.tree.addMap(expectedRevision, parentId, name, {
          resourceId, relPath, physicalId:'workspace://' + relPath,
        });
        const entry = snapshot.entries.find(e => e.resourceId === resourceId);
        if (!entry) throw new Error('无法登记导图目录项');
        vault.writeTextAtomic(relPath, text, null);
        created = vault.projectionIdentity(relPath);
        if (!created) throw new Error('无法核实导图身份');
        db.sqlExec('INSERT INTO storage_vfs_resources(resource_id,rel_path,identity) VALUES (?,?,?)',
          [resourceId,relPath,created]);
        if (this.verified(relPath, resourceId) !== resourceId) throw new Error('无法确认导图已登记');
        // Do not disclose read-only pins omitted by the editable projection.
        const visibleIds = new Set(previous.entries.map(item => item.id));
        snapshot.entries = snapshot.entries.filter(item => item === entry || visibleIds.has(item.id));
        snapshot.hidden = previous.hidden;
        return {snapshot,entry};
      });
    } catch (error) {
      // SQLite rolls back its own records. Only remove this invocation's file,
      // and leave concurrent replacements and external edits untouched.
      if (created && vault.projectionIdentity(relPath) === created && vault.readProjectionText(relPath) === text) {
        vault.deleteIfExists(relPath);
      }
      throw error;
    }
  }

  /** The immutable dataset pointer survives saves that replace the mirror's inode. */
  verifiedDataset(entry: DatasetRecord): entry is DatasetRecord & {
    category: 'tables' | 'graphs'; pointerId: string; filePath: string
  } {
    const { category, id, pointerId, filePath } = entry;
    if (!pointerId || !filePath || !isSplitDbCategory(category) ||
        filePath !== datasetDbFileRelPath(category, id) || isSystemTableFileName(posix.basename(filePath))) return false;
    const { vault } = this.kernels;
    try {
      if (!vault.projectionIdentity(filePath)) return false;
      const text = vault.readProjectionText(filePath);
      if (!text) return false;
      const doc = JSON.parse(text);
      return doc?.kind === (category === 'tables' ? USTD_KIND : USGD_KIND) &&
        doc.version === DATASET_DB_FILE_VERSION && doc.category === category && doc.id === id &&
        !doc.systemTable && (doc.accessMode === undefined || doc.accessMode === 'read-write') &&
        isDeepStrictEqual(doc.data, entry.data);
    } catch { return false; }
  }

  syncDatasets(roots: StorageSpaceRoots, view: StorageBaseView, metaStore: StorageEntriesMetaStore,
    store: KernelDatasetStore, mutation?: VfsMutation) {
    const candidates = new Map<string, DatasetRecord>();
    for (const category of ['tables','graphs']) {
      for (const entry of store.listEntries(category)) {
        if (entry.filePath) candidates.set(entry.filePath, entry);
      }
    }
    const dirs = new Set([posix.dirname(DATASET_TABLES_DIR), DATASET_TABLES_DIR, DATASET_GRAPHS_DIR]);
    const items = this.workspaceFiles(roots, view, metaStore, (rel, entry) =>
      entry.isDirectory() ? dirs.has(rel) : entry.isFile() && candidates.has(rel));
    const descriptors = new Map<string, { category: 'tables' | 'graphs'; id: string; name: string }>();
    const members: VfsResource[] = [];
    for (const {relPath, physicalId} of items) {
      const entry = candidates.get(relPath);
      if (!entry || !this.verifiedDataset(entry)) continue;
      const {pointerId: resourceId, category, id, name} = entry;
      descriptors.set(resourceId, {category, id, name});
      members.push({resourceId, relPath, physicalId, initialName: initialVfsName(name, posix.basename(relPath))});
    }
    const key = datasetTreeKey(view.id);
    return this.kernels.db.transaction(() => {
      let snapshot = this.tree.sync(key, members);
      if (mutation) snapshot = this.tree.change(key, mutation.expectedRevision, mutation.action);
      const decorate = <T extends {resourceId?: string}>(item: T) =>
        item.resourceId ? {...item, dataset: descriptors.get(item.resourceId)} : item;
      return { ...snapshot, projection: 'datasets', viewId: view.id,
        entries: snapshot.entries.map(decorate), hidden: snapshot.hidden.map(decorate) };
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
    const managed = vault.mapObjects.idFor(file);
    if (!record || (managed && managed !== record.resource_id) ||
        (resourceId !== undefined && record.resource_id !== resourceId)) return;
    return record.resource_id;
  }

  /** The kernel already transferred the verified binding. Never adopt a subsequent replacement. */
  saved(file: string, resourceId: string) {
    if (this.verified(file, resourceId) !== resourceId) throw new Error('投影目标已变更');
  }
}
