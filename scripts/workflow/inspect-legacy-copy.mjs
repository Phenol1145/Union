// Only for closed workspace copies. Never pass source paths to SQLite or a mutating engine.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'

export const dbFile = '.unimap/kernels.db'
const manifestName = 'manifest.json'
const sidecar = /\.(?:db|sqlite|sqlite3)-(?:wal|shm|journal)$/i

export async function directory(path) {
  if (!(await lstat(path)).isDirectory()) throw new Error('UNSAFE_ENTRY')
  return realpath(path)
}

export function outside(source, target) {
  const path = relative(source, target)
  if (path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)) {
    throw new Error('NESTED_DESTINATION')
  }
  return target
}

export async function scanCopy(path) {
  const root = await directory(path)
  const files = []
  const dirs = []
  async function scan(dir) {
    const entries = await readdir(join(root, dir), { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const rel = dir ? dir + '/' + entry.name : entry.name
      if (entry.isFile()) files.push(rel)
      else if (entry.isDirectory()) {
        dirs.push(rel)
        await scan(rel)
      } else throw new Error('UNSAFE_ENTRY')
    }
  }
  await scan('')
  return { root, files, dirs, hasSidecar: files.some(file => sidecar.test(file)) }
}

// Even a read-only WAL connection can create a -shm file beside the database.
export async function readDatabase(copy, inspect) {
  const parent = outside(copy.root, await realpath(tmpdir()))
  const stage = await mkdtemp(join(parent, 'union-legacy-'))
  try {
    const snapshot = join(stage, 'db')
    await copyFile(join(copy.root, dbFile), snapshot)
    const db = new DatabaseSync(snapshot, { readOnly: true, allowExtension: false })
    try {
      db.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON')
      return inspect(db)
    } finally {
      db.close()
    }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

async function manifest(copy) {
  if (copy.hasSidecar) throw new Error('DATABASE_SIDECAR')
  const files = []
  for (const path of copy.files) {
    const bytes = await readFile(join(copy.root, path))
    files.push([path, createHash('sha256').update(bytes).digest('hex')])
  }
  return JSON.stringify({ version: 1, dirs: copy.dirs, files })
}

// Use exactly the same ordering, directory coverage and WAL checks as an I0 backup.
export async function inventoryFiles(root) {
  const { files, dirs } = JSON.parse(await manifest(await scanCopy(root)))
  return { fileDigests: files, directories: dirs }
}

async function copyVerified(source, destination, expected, backup) {
  const target = resolve(destination)
  const parent = await realpath(dirname(target))
  const dir = outside(backup ? source.root : dirname(source.root), join(parent, basename(target)))
  // Only remove directories created by this invocation. An existing target must stay intact.
  await mkdir(dir, { mode: 0o700 })
  try {
    const output = backup ? join(dir, 'snapshot') : dir
    if (backup) await mkdir(output, { mode: 0o700 })
    for (const path of source.dirs) await mkdir(join(output, path), { mode: 0o700 })
    for (const path of source.files) {
      await copyFile(join(source.root, path), join(output, path), constants.COPYFILE_EXCL)
    }
    for (const root of [source.root, output]) {
      if (await manifest(await scanCopy(root)) !== expected) throw new Error('BACKUP_MISMATCH')
    }
    if (backup) await writeFile(join(dir, manifestName), expected, { flag: 'wx', mode: 0o600 })
    return { files: source.files.length, directories: source.dirs.length, verified: true }
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
}

export async function backupLegacy(root, destination) {
  const source = await scanCopy(root)
  return copyVerified(source, destination, await manifest(source), true)
}

export async function restoreLegacy(backup, destination) {
  const root = await directory(backup)
  const path = join(root, manifestName)
  if (!(await lstat(path)).isFile()) throw new Error('UNSAFE_ENTRY')
  const snapshot = await scanCopy(join(root, 'snapshot'))
  // Recompute from observed entries. Never trust file paths supplied by a manifest.
  const expected = await manifest(snapshot)
  if (expected !== await readFile(path, 'utf8')) throw new Error('BACKUP_MISMATCH')
  return copyVerified(snapshot, destination, expected, false)
}
