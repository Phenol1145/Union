/** Maps share one directory. Dataset projections retain their separate per-view keys. */
import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import type { IDbKernel } from '../kernels/db/index.js'

export interface VfsResource {
  resourceId: string
  physicalId: string
  relPath: string
  initialName?: string
}

// Real view IDs cannot contain a colon. Keep existing map keys and revisions intact.
export const datasetTreeKey = (viewId: string) => 'datasets:' + viewId
export const mapDirectory = 'all-files'
export type VfsMutation = { expectedRevision: number; action: VfsAction }

export interface VfsEntry extends Partial<VfsResource> {
  id: string
  parentId: string | null
  kind: 'folder' | 'file'
  name: string
  path: string
}

export interface VfsSnapshot {
  viewId: string
  directory?: typeof mapDirectory
  revision: number
  entries: VfsEntry[]
  hidden: { resourceId: string; relPath: string; name?: string }[]
}

export type VfsAction =
  | { type: 'mkdir'; parentId: string | null; name: string }
  | { type: 'rename'; id: string; name: string }
  | { type: 'move'; id: string; parentId: string | null }
  | { type: 'unlink'; id: string }
  | { type: 'restore'; resourceId: string }

interface Row {
  id: string
  parentId: string | null
  name: string
  // Files retain their identity while filtered out. Only in-scope files have a locator.
  resourceId: string | null
  physicalId: string | null
  relPath: string | null
  hidden: number
  // Keep the original source prefix even when a generated directory moves in the view.
  sourceDir: string | null
  manual: number
}

function fail(code: 'CONFLICT' | 'NOT_FOUND' | 'INVALID_PARAMS', message: string): never {
  throw Object.assign(new Error(message), { code })
}

function requireKey(value: string) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) fail('INVALID_PARAMS', '无效的标识')
}

export function initialVfsName(title: string, filename: string): string {
  const ext = posix.extname(filename)
  const label = title.trim()
  const name = (label.toLowerCase().endsWith(ext) ? label.slice(0, -ext.length) : label) + ext
  try { requireName(name) } catch { return filename }
  return name
}

function requireName(name: string) {
  if (typeof name !== 'string' || !name || name.trim() !== name || name.startsWith('.') ||
      /[\\/:\x00-\x1f]|%(?:2e|2f|5c|00|25)/i.test(name)) {
    fail('INVALID_PARAMS', '请输入有效的单个名称，不能包含路径')
  }
}

const slot = (parent: string | null, name: string) => (parent ?? '') + '\0' + name.normalize('NFC').toLowerCase()

// A transaction reads one view. Its indices are only used until the transaction commits.
class Directory {
  readonly db: IDbKernel
  readonly viewId: string
  readonly rows = new Map<string, Row>()
  readonly files = new Map<string, Row>()
  readonly origins = new Map<string, Row>()
  readonly names = new Map<string, Row>()
  readonly dirty = new Set<Row>()
  revision: number

  constructor(db: IDbKernel, viewId: string) {
    this.db = db
    this.viewId = viewId
    const [head] = db.sqlQuery<{ revision: number }>(
      'SELECT revision FROM storage_vfs_views WHERE viewId=?', [viewId])
    this.revision = head?.revision ?? 0
    for (const row of db.sqlQuery<Row>('SELECT * FROM storage_vfs_entries WHERE viewId=?', [viewId])) {
      this.index(row)
    }
  }

  private index(row: Row) {
    this.rows.set(row.id, row)
    if (row.resourceId) this.files.set(row.resourceId, row)
    if (row.sourceDir) this.origins.set(row.sourceDir, row)
    if (!row.hidden) this.names.set(slot(row.parentId, row.name), row)
  }

  private availableName(parent: string | null, name: string) {
    const ext = posix.extname(name)
    const stem = name.slice(0, name.length - ext.length)
    let value = name
    for (let n = 2; this.names.has(slot(parent, value)); n++) value = stem + ' (' + n + ')' + ext
    return value
  }

  private create(parentId: string | null, name: string, sourceDir: string | null, file?: VfsResource) {
    const row: Row = {
      id: randomUUID(), parentId, name, sourceDir, manual: sourceDir || file ? 0 : 1,
      resourceId: file?.resourceId ?? null, physicalId: file?.physicalId ?? null,
      relPath: file?.relPath ?? null, hidden: 0,
    }
    this.index(row)
    this.dirty.add(row)
    return row
  }

  private importFile(file: VfsResource) {
    const parts = file.relPath.split('/')
    const basename = parts.pop()!
    const name = file.initialName ?? basename
    requireName(name)
    if (posix.extname(name) !== posix.extname(basename)) fail('INVALID_PARAMS', '不能更改文件扩展名')
    let parent: string | null = null
    let prefix = ''
    for (const part of parts) {
      prefix = prefix ? prefix + '/' + part : part
      let folder = this.origins.get(prefix)
      if (!folder) {
        const existing = this.names.get(slot(parent, part))
        if (existing && !existing.resourceId && !existing.sourceDir) {
          // A manual folder with the same name can receive newly discovered files.
          folder = existing
          folder.sourceDir = prefix
          this.origins.set(prefix, folder)
          this.dirty.add(folder)
        } else {
          folder = this.create(parent, this.availableName(parent, part), prefix)
        }
      }
      parent = folder.id
    }
    this.create(parent, this.availableName(parent, name), null, file)
  }

  sync(resources: readonly VfsResource[]) {
    if (!Array.isArray(resources)) fail('INVALID_PARAMS', '视图资源必须是数组')
    const current = new Map<string, VfsResource>()
    for (const file of resources) {
      requireKey(file?.resourceId)
      requireKey(file.physicalId)
      requireKey(file.relPath)
      file.relPath.split('/').forEach(requireName)
      // A file may be visible through several mounts. Prefer the existing locator.
      if (!current.has(file.resourceId) || this.files.get(file.resourceId)?.physicalId === file.physicalId) {
        current.set(file.resourceId, file)
      }
    }
    for (const [id, row] of this.files) {
      const file = current.get(id)
      current.delete(id)
      const physicalId = file?.physicalId ?? null
      const relPath = file?.relPath ?? null
      if (row.physicalId !== physicalId || row.relPath !== relPath) {
        row.physicalId = physicalId
        row.relPath = relPath
        this.dirty.add(row)
      }
    }
    // Query-order changes (e.g. mtime sorting) must not change existing links.
    const pending = [...current.values()].sort((a,b) => a.physicalId.localeCompare(b.physicalId))
    for (const file of pending) this.importFile(file)
  }

  private visible() {
    const ids = new Set<string>()
    const show = (row?: Row) => {
      while (row && !ids.has(row.id)) {
        ids.add(row.id)
        row = row.parentId ? this.rows.get(row.parentId) : undefined
      }
    }
    for (const row of this.rows.values()) {
      if (row.hidden || !(row.manual || row.physicalId || (this.viewId === mapDirectory && !row.resourceId))) continue
      show(row)
      // Keep a matching source folder available as a move-back target even when
      // all of its files have been placed elsewhere. Hide unreferenced prefixes.
      if (row.relPath) {
        for (let i = row.relPath.indexOf('/'); i >= 0; i = row.relPath.indexOf('/', i + 1)) {
          show(this.origins.get(row.relPath.slice(0, i)))
        }
      }
    }
    return ids
  }

  private checkRevision(expected: number) {
    if (!this.revision) fail('NOT_FOUND', '请先加载逻辑视图')
    if (this.revision !== expected) fail('CONFLICT', '视图已更新，请刷新后重试')
  }

  // Reserve a file slot inside the caller's transaction, before publishing its bytes.
  addMap(expected: number, parentId: string | null, name: string, file: VfsResource) {
    this.checkRevision(expected)
    requireName(name)
    if (!/\.(um|olook|mmd|mermaid)$/i.test(name) || posix.extname(name) !== posix.extname(file.relPath)) {
      fail('INVALID_PARAMS', '无效的导图扩展名')
    }
    if (parentId !== null) {
      requireKey(parentId)
      const parent = this.rows.get(parentId)
      if (!parent || parent.hidden) fail('NOT_FOUND', '找不到目标目录')
      if (parent.resourceId) fail('INVALID_PARAMS', '目标必须是目录')
    }
    if (this.files.has(file.resourceId) || this.names.has(slot(parentId, name))) {
      fail('CONFLICT', '目标目录已有同名条目')
    }
    this.create(parentId, name, null, file)
  }

  change(expected: number, action: VfsAction, allowed?: ReadonlySet<string>) {
    this.checkRevision(expected)
    const visible = this.visible()
    const find = (id: string) => {
      if (!visible.has(id)) fail('NOT_FOUND', '当前视图中没有该条目')
      const row = this.rows.get(id)!
      if (row.resourceId && allowed && !allowed.has(row.resourceId)) fail('NOT_FOUND', '当前视图中没有该条目')
      return row
    }
    const folder = (id: string | null) => {
      if (id === null) return null
      requireKey(id)
      const target = find(id)
      if (target.resourceId) fail('INVALID_PARAMS', '目标必须是目录')
      return target
    }
    const checkName = (parent: string | null, name: string, self?: Row) => {
      requireName(name)
      const taken = this.names.get(slot(parent, name))
      if (taken && taken !== self) fail('CONFLICT', '目标目录已有同名条目')
    }
    // A folder operation would also move its filtered-out descendants. Check the
    // complete directory, not just the rows sent to the requesting frontend.
    if (allowed && (action?.type === 'rename' || action?.type === 'move' || action?.type === 'unlink')) {
      const source = find(action.id)
      if (!source.resourceId) {
        for (const [id, row] of this.files) {
          if (row.hidden || !row.physicalId || allowed.has(id)) continue
          let levels = 0
          for (let parent = row.parentId; parent; parent = this.rows.get(parent)?.parentId ?? null) {
            if (parent === source.id) fail('CONFLICT', '目录包含当前筛选未显示的导图，请在全部文件中整理')
            if (++levels > this.rows.size) fail('CONFLICT', '目录结构无效')
          }
        }
      }
    }
    switch (action?.type) {
      case 'mkdir':
        folder(action.parentId)
        checkName(action.parentId, action.name)
        this.create(action.parentId, action.name, null)
        return
      case 'rename': {
        const row = find(action.id)
        checkName(row.parentId, action.name, row)
        if (row.resourceId && posix.extname(row.name) !== posix.extname(action.name)) {
          fail('INVALID_PARAMS', '不能更改文件扩展名')
        }
        if (row.name === action.name) return
        row.name = action.name
        if (!row.resourceId) row.manual = 1
        this.dirty.add(row)
        return
      }
      case 'move': {
        const row = find(action.id)
        if (row.parentId === action.parentId) return
        for (let p = folder(action.parentId); p; p = folder(p.parentId)) {
          if (p.id === row.id) fail('INVALID_PARAMS', '不能移入自身或子目录')
        }
        checkName(action.parentId, row.name)
        row.parentId = action.parentId
        if (!row.resourceId) row.manual = 1
        this.dirty.add(row)
        return
      }
      case 'unlink': {
        const row = find(action.id)
        if (row.resourceId) {
          row.hidden = 1
          row.parentId = null
        } else {
          if ([...this.rows.values()].some(e => e.parentId === row.id)) fail('CONFLICT', '只能移除空目录')
          this.rows.delete(row.id)
        }
        this.dirty.add(row)
        return
      }
      case 'restore': {
        if (allowed && !allowed.has(action.resourceId)) fail('NOT_FOUND', '当前视图没有可恢复的引用')
        const row = this.files.get(action.resourceId)
        if (!row?.hidden || !row.physicalId) fail('NOT_FOUND', '没有可恢复的条目')
        row.name = this.availableName(null, row.name)
        row.hidden = 0
        this.dirty.add(row)
        return
      }
      default: fail('INVALID_PARAMS', '不支持的视图操作')
    }
  }

  save(): VfsSnapshot {
    if (this.dirty.size || !this.revision) {
      this.db.sqlExec(`INSERT INTO storage_vfs_views(viewId, revision) VALUES (?,?)
        ON CONFLICT(viewId) DO UPDATE SET revision=excluded.revision`, [this.viewId, ++this.revision])
    }
    for (const row of this.dirty) {
      if (!this.rows.has(row.id)) {
        this.db.sqlExec('DELETE FROM storage_vfs_entries WHERE viewId=? AND id=?', [this.viewId,row.id])
        continue
      }
      this.db.sqlExec(`INSERT INTO storage_vfs_entries
          (viewId,id,parentId,name,resourceId,physicalId,relPath,hidden,sourceDir,manual)
        VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(viewId,id) DO UPDATE SET
          parentId=excluded.parentId, name=excluded.name, physicalId=excluded.physicalId,
          relPath=excluded.relPath, hidden=excluded.hidden, sourceDir=excluded.sourceDir, manual=excluded.manual`,
        [this.viewId,row.id,row.parentId,row.name,row.resourceId,row.physicalId,row.relPath,row.hidden,row.sourceDir,row.manual])
    }

    const entries: VfsEntry[] = []
    const hidden: VfsSnapshot['hidden'] = []
    const visible = this.visible()
    for (const row of this.rows.values()) {
      const { id, parentId, name, resourceId, physicalId, relPath } = row
      if (row.hidden && resourceId && relPath) {
        hidden.push(this.viewId === mapDirectory ? {resourceId, relPath, name} : {resourceId, relPath})
      }
      if (!visible.has(id)) continue
      const parts = [name]
      for (let p = parentId; p; ) {
        const parent = this.rows.get(p)
        if (!parent || parts.length > this.rows.size) fail('CONFLICT', '目录结构无效')
        parts.push(parent.name)
        p = parent.parentId
      }
      const path = parts.reverse().join('/')
      if (resourceId && physicalId && relPath) {
        entries.push({id,parentId,name,path,kind:'file',resourceId,physicalId,relPath})
      } else if (!resourceId) entries.push({id,parentId,name,path,kind:'folder'})
    }
    entries.sort((a,b) => a.path.localeCompare(b.path) || a.id.localeCompare(b.id))
    hidden.sort((a,b) => a.resourceId.localeCompare(b.resourceId))
    const result: VfsSnapshot = {viewId:this.viewId, revision:this.revision, entries, hidden}
    if (this.viewId === mapDirectory) result.directory = mapDirectory
    return result
  }
}

export class StorageVfsStore {
  private readonly db: IDbKernel

  constructor(db: IDbKernel) {
    this.db = db
    db.sqlExec(`CREATE TABLE IF NOT EXISTS storage_vfs_views (
      viewId TEXT PRIMARY KEY, revision INTEGER NOT NULL)`)
    db.sqlExec(`CREATE TABLE IF NOT EXISTS storage_vfs_entries (
      viewId TEXT NOT NULL, id TEXT NOT NULL, parentId TEXT, name TEXT NOT NULL,
      resourceId TEXT, physicalId TEXT, relPath TEXT, hidden INTEGER NOT NULL,
      sourceDir TEXT, manual INTEGER NOT NULL,
      PRIMARY KEY(viewId,id), UNIQUE(viewId,resourceId), UNIQUE(viewId,sourceDir))`)
  }

  sync(viewId: string, resources: readonly VfsResource[]): VfsSnapshot {
    requireKey(viewId)
    return this.db.transaction(() => {
      const directory = new Directory(this.db, viewId)
      directory.sync(resources)
      return directory.save()
    })
  }

  addMap(expected: number, parentId: string | null, name: string, file: VfsResource): VfsSnapshot {
    return this.db.transaction(() => {
      const directory = new Directory(this.db, mapDirectory)
      directory.addMap(expected, parentId, name, file)
      return directory.save()
    })
  }

  change(viewId: string, expectedRevision: number, action: VfsAction, allowed?: ReadonlySet<string>): VfsSnapshot {
    requireKey(viewId)
    return this.db.transaction(() => {
      const directory = new Directory(this.db, viewId)
      directory.change(expectedRevision, action, allowed)
      return directory.save()
    })
  }

  removeView(viewId: string): void {
    requireKey(viewId)
    this.db.transaction(() => {
      // Removing a filter cannot erase the shared directory or the pre-merge
      // map directories retained for recovery. Only datasets still own a tree.
      const key = datasetTreeKey(viewId)
      this.db.sqlExec('DELETE FROM storage_vfs_entries WHERE viewId=?',[key])
      this.db.sqlExec('DELETE FROM storage_vfs_views WHERE viewId=?',[key])
    })
  }
}
