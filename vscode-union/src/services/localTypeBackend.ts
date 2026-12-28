import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SharedTypeBackend, TypeCatalogSnapshot, TypeSchema } from './types.js'

function digest(data: unknown): string {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}

// This is host-private storage, separate from both recoverable drafts and user documents.
function directory(dir: string, create: boolean, privateDir = true): boolean {
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isDirectory() || (privateDir && process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
    throw new Error('本机类型目录无效或权限过宽，已停止读写。')
  }
  return true
}

function validType(entry: TypeSchema | undefined): entry is TypeSchema {
  return !!entry && typeof entry.id === 'string' && !!entry.id && typeof entry.name === 'string' &&
    Array.isArray(entry.slots) && entry.slots.every(s => s && typeof s.role === 'string')
}

function load(storageDir: string, workspaceId: string, endpoint: string, create = false) {
  const root = path.join(storageDir, 'union-local-types-v1')
  const scope = digest([workspaceId, endpoint])
  const dir = path.join(root, scope)
  const heads = new Map<string, number>()
  if (directory(storageDir, create, false) && directory(root, create) && directory(dir, create)) {
    // The maximum published generation of each type is its head. Temporary writes
    // never count. Read only the latest file for each type, keeping all prior files.
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue
      const match = /^([a-f0-9]{64})\.([1-9]\d*)\.json$/.exec(file)
      if (!match || !Number.isSafeInteger(Number(match[2]))) throw new Error('本机类型修订索引无效。')
      const [, key, generation] = match
      heads.set(key, Math.max(heads.get(key) ?? 0, Number(generation)))
    }
  }
  const types: TypeSchema[] = []
  const revisions: Record<string, string> = Object.create(null)
  for (const [key, generation] of heads) {
    const file = path.join(dir, `${key}.${generation}.json`)
    if (!fs.lstatSync(file).isFile()) throw new Error('本机类型文件无效，已拒绝读取。')
    const { type, revision } = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!validType(type) || digest(type.id) !== key || digest([scope, generation, type]) !== revision) {
      throw new Error('本机类型修订已损坏或不属于当前目录，原件已保留。')
    }
    types.push(type)
    revisions[type.id] = revision
  }
  const catalog: TypeCatalogSnapshot = {
    workspaceId, endpoint, filePath: 'UniMap/node-types.umt', types, revisions,
    pending: [], diagnostics: {}, providerMode: 'local-fallback',
  }
  return { dir, scope, heads, catalog }
}

// link is an atomic create-if-absent, unlike rename which can replace a winner.
// Competing processes with the same base can publish at most one next revision.
function publish(file: string, type: TypeSchema, revision: string): boolean {
  const tmp = path.join(path.dirname(file), randomUUID() + '.tmp')
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify({ type, revision }))
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    try {
      fs.linkSync(tmp, file)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw err
    }
    return true
  } finally {
    // A stale temp file after a crash cannot be mistaken for a committed entry.
    try { fs.unlinkSync(tmp) } catch { /* preserve the original write result */ }
  }
}

export function createLocalTypeBackend(storageDir: string): SharedTypeBackend {
  return {
    async getCatalog(workspaceId, endpoint) {
      return load(storageDir, workspaceId, endpoint).catalog
    },
    async saveType(params) {
      const { workspaceId, endpoint, typeId, requestId, generation, type } = params
      if (params.retry || !validType(type) || type.id !== typeId) {
        throw new Error('本机类型定义无效或没有需要重试的投影。')
      }
      const receipt = { workspaceId, endpoint, typeId, requestId, generation }
      const { dir, scope, heads, catalog } = load(storageDir, workspaceId, endpoint, true)
      const key = digest(typeId)
      const next = (heads.get(key) ?? 0) + 1
      const revision = digest([scope, next, type])
      if ((catalog.revisions[typeId] ?? 'new') !== params.revision ||
          !publish(path.join(dir, `${key}.${next}.json`), type, revision)) {
        const latest = load(storageDir, workspaceId, endpoint).catalog
        return {
          ...receipt, status: 'conflict', revision: latest.revisions[typeId] ?? 'new',
          catalog: latest, message: '类型版本冲突，已保留本地草稿',
        }
      }
      return {
        ...receipt, status: 'saved', revision,
        catalog: {
          ...catalog,
          types: [...catalog.types.filter(t => t.id !== typeId), type],
          revisions: { ...catalog.revisions, [typeId]: revision },
        },
      }
    },
  }
}
