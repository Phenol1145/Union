import { randomUUID } from 'node:crypto'
import {
  lstatSync, mkdirSync, realpathSync, rmdirSync, statfsSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check } from './release.mjs'
import { directory, pathFor, verifiedPath, rememberParents, verifySlot } from './slot.mjs'
export { verifySlot }

// Never recursively remove a user's directory. Unknown, changed and linked files stay in place.
function prune(slot, files) {
  let retained = false
  const parents = new Set([slot])
  for (const file of files) {
    try {
      const path = verifiedPath(slot, file)
      unlinkSync(path)
      rememberParents(parents, path)
    } catch { retained = true }
  }
  for (const path of [...parents].sort((a, b) => b.length - a.length)) {
    try { rmdirSync(path) } catch { retained = true }
  }
  return retained
}

export function openStore(root) {
  check(typeof root === 'string' && isAbsolute(root), 'UNSAFE_PATH')
  const home = realpathSync(directory(root, true))
  const objects = join(home, 'objects')
  directory(objects, true)
  const registry = join(home, 'installed.sqlite')
  for (const suffix of ['', '-shm', '-wal', '-journal']) {
    const stat = lstatSync(registry + suffix, { throwIfNoEntry: false })
    check(!stat || stat.isFile() && stat.nlink === 1, 'UNSAFE_PATH')
  }
  const db = new DatabaseSync(registry, { timeout: 5000 })
  db.exec(`CREATE TABLE IF NOT EXISTS registry (id INTEGER PRIMARY KEY, generation INTEGER, packages TEXT);
    INSERT OR IGNORE INTO registry VALUES (1, 0, '[]')`)

  function read() {
    const row = db.prepare('SELECT generation, packages FROM registry WHERE id = 1').get()
    return { generation: row.generation, installed: JSON.parse(row.packages) }
  }

  function update(generation, fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const before = read()
      check(before.generation === generation, 'STALE_PLAN')
      const after = fn(before.installed)
      db.prepare('UPDATE registry SET packages=?, generation=generation+1 WHERE id=1').run(JSON.stringify(after))
      db.exec('COMMIT')
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
  }

  function folder(slot) {
    check(typeof slot === 'string' && /^[a-f0-9-]{36}$/.test(slot), 'UNSAFE_PATH')
    check(realpathSync(home) === home, 'UNSAFE_PATH')
    return join(directory(objects), slot)
  }

  function stage(entries, blobs, bytes) {
    const { bavail, bsize } = statfsSync(directory(objects))
    check(bytes <= bavail * bsize, 'ENOSPC')
    const staged = []
    try {
      for (const entry of entries) {
        const slot = randomUUID()
        const path = folder(slot)
        mkdirSync(path, { mode: 0o700 })
        staged.push({ ...entry, slot })
        for (const file of entry.files) {
          writeFileSync(pathFor(path, file.path, true), blobs.get(file.sha256), {
            flag: 'wx', mode: file.executable ? 0o700 : 0o600, flush: true,
          })
        }
      }
      return staged
    } catch (error) {
      for (const item of staged) prune(folder(item.slot), item.files)
      throw error
    }
  }

  function activate(generation, staged, remove) {
    const retired = []
    update(generation, installed => {
      const next = new Map(installed.map(item => [item.manifest.id, item]))
      for (const entry of staged) {
        const { id } = entry.manifest
        const existing = next.get(id)
        if (remove) {
          retired.push(existing)
          next.delete(id)
        } else {
          verifySlot(folder(entry.slot), entry.files)
          // Keep the previous known installation for the supervisor's rollback path.
          if (existing?.previous) retired.push(existing.previous)
          const previous = existing && { ...existing, previous: undefined }
          next.set(id, { ...entry, pinned: existing?.pinned ?? false, previous })
        }
      }
      return [...next.values()]
    })
    // Cleanup happens after commit. A retained file cannot invalidate the new registry.
    return cleanup(retired)
  }

  function cleanup(entries) {
    const retained = []
    for (const item of entries) {
      for (const old of [item, item.previous].filter(Boolean)) {
        try {
          if (prune(folder(old.slot), old.files)) retained.push(item.manifest.id)
        } catch { retained.push(item.manifest.id) }
      }
    }
    return { retained: [...new Set(retained)] }
  }

  return { read, update, stage, activate, cleanup, folder, close() { if (db.isOpen) db.close() } }
}
