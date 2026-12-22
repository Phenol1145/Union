// This file is also the standalone, offline launcher. Keep it independent of the installed engines.
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, copyFileSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readSync, readdirSync, realpathSync, renameSync, statSync,
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

function check(condition, code = 'RECOVERY_INVALID') {
  if (!condition) throw Object.assign(new Error(code), { code })
}

function regular(path) {
  const stat = lstatSync(path)
  check(stat.isFile() && stat.nlink === 1)
  return stat
}

function digest(path) {
  regular(path)
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.alloc(65536)
    for (let n; (n = readSync(fd, buffer)) > 0;) hash.update(buffer.subarray(0, n))
    return hash.digest('hex')
  } finally { closeSync(fd) }
}

function durableCopy(from, to) {
  copyFileSync(from, to, constants.COPYFILE_EXCL)
  // FlushFileBuffers requires a writable handle on Windows. Never truncate the copy.
  const fd = openSync(to, 'r+')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

// The supervisor drains writers first. Checkpoint a WAL and fail closed if another handle keeps it busy.
function snapshot(database, destination) {
  regular(database)
  const db = new DatabaseSync(database)
  try {
    check(db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy === 0, 'BUSY')
    db.exec('BEGIN EXCLUSIVE')
    check(db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok', 'DATABASE_CORRUPT')
    durableCopy(database, destination)
    db.exec('COMMIT')
  } finally { db.close() }
  check(!statSync(database + '-wal', { throwIfNoEntry: false })?.size, 'BUSY')
  return digest(destination)
}

function restoreDatabase(root, record) {
  const { database, checksum } = record.backup
  const dir = join(root, 'recovery', record.id)
  check(realpathSync(dir) === dir && isAbsolute(database))
  const before = join(dir, 'before.sqlite')
  check(digest(before) === checksum, 'BACKUP_CHANGED')
  const retained = join(dir, 'interrupted-' + randomUUID() + '.sqlite')
  const current = snapshot(database, retained)
  if (current !== checksum) {
    const next = join(dirname(database), '.restore-' + randomUUID())
    durableCopy(before, next)
    check(digest(next) === checksum && digest(database) === current, 'WORKSPACE_CHANGED')
    check(!statSync(database + '-wal', { throwIfNoEntry: false })?.size, 'BUSY')
    renameSync(next, database)
  }
  return retained
}

function verifyPackage(root, pkg) {
  check(/^[a-f0-9-]{36}$/.test(pkg.slot))
  const base = join(root, 'objects', pkg.slot)
  check(realpathSync(base) === base)
  const allowed = new Set()
  const directories = new Set([base])
  for (const file of pkg.files) {
    const parts = file.path.split('/')
    check(parts.every(p => /^[a-z0-9_.@+-]+$/i.test(p) && !p.endsWith('.')))
    const path = join(base, ...parts)
    check(realpathSync(path) === path && regular(path).size === file.size && digest(path) === file.sha256,
      'RECOVERY_DIGEST_MISMATCH')
    allowed.add(path)
    for (let dir = dirname(path); !directories.has(dir); dir = dirname(dir)) directories.add(dir)
  }
  for (const dir of directories) {
    for (const child of readdirSync(dir)) {
      const path = join(dir, child)
      check(allowed.has(path) || directories.has(path), 'UNEXPECTED_CONTENT')
    }
  }
  return base
}

function registry(root) {
  const path = join(root, 'installed.sqlite')
  regular(path)
  const db = new DatabaseSync(path, { timeout: 5000 })
  db.exec(`CREATE TABLE IF NOT EXISTS pending_update (
      id INTEGER PRIMARY KEY CHECK(id=1), owner INTEGER, allow_switch INTEGER, record TEXT);
    CREATE TRIGGER IF NOT EXISTS hold_registry BEFORE UPDATE ON registry
      WHEN EXISTS(SELECT 1 FROM pending_update WHERE allow_switch=0)
      BEGIN SELECT RAISE(ABORT, 'UPDATE_PENDING'); END;
    CREATE TRIGGER IF NOT EXISTS close_switch AFTER UPDATE ON registry
      BEGIN UPDATE pending_update SET allow_switch=0; END`)
  return db
}

function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

function current(db) {
  const row = db.prepare('SELECT generation, packages FROM registry WHERE id=1').get()
  return { generation: row.generation, installed: JSON.parse(row.packages) }
}

// Publish the recovery record before touching a workspace or changing active slots.
export function beginUpdate(directory, plan, slots) {
  const root = realpathSync(directory)
  check(slots.length && slots.every(s => realpathSync(dirname(s.directory)) === join(root, 'objects')))
  const db = registry(root)
  try {
    const record = transaction(db, () => {
      check(!db.prepare('SELECT * FROM pending_update').get(), 'UPDATE_PENDING')
      const state = current(db)
      const record = { id: plan.id, ...state, slots }
      db.prepare('INSERT INTO pending_update VALUES (1, ?, 0, ?)').run(process.pid, JSON.stringify(record))
      return record
    })
    return {
      backup(database) {
        const parent = join(root, 'recovery')
        mkdirSync(parent, { recursive: true, mode: 0o700 })
        check(realpathSync(parent) === parent)
        const dir = join(parent, record.id)
        mkdirSync(dir, { mode: 0o700 })
        const checksum = snapshot(database, join(dir, 'before.sqlite'))
        record.backup = { database, checksum }
        db.prepare('UPDATE pending_update SET record=?').run(JSON.stringify(record))
      },
      allowSwitch() { db.exec('UPDATE pending_update SET allow_switch=1') },
      complete() { db.exec('DELETE FROM pending_update') },
      close() { db.close() },
    }
  } catch (error) { db.close(); throw error }
}

export function recoverLocal(directory, ownerPlan) {
  const root = realpathSync(directory)
  const db = registry(root)
  try {
    return transaction(db, () => {
      const row = db.prepare('SELECT * FROM pending_update').get()
      if (!row) return { restored: false }
      const record = JSON.parse(row.record)
      if (ownerPlan !== record.id || row.owner !== process.pid) {
        try { process.kill(row.owner, 0); check(false, 'BUSY') }
        catch (error) { if (error.code !== 'ESRCH') throw error }
      }
      const state = current(db)
      const changed = state.generation !== record.generation
      if (changed) {
        check(state.generation === record.generation + 1)
        for (const candidate of record.slots) {
          const active = state.installed.find(p => p.manifest.id === candidate.id)
          // The interrupted candidate may be unreadable or missing. Match its recorded identity only.
          check(active && join(root, 'objects', active.slot) === candidate.directory)
        }
      }
      for (const pkg of record.installed) {
        if (record.slots.some(candidate => candidate.id === pkg.manifest.id)) {
          verifyPackage(root, pkg)
          if (changed) delete pkg.previous
        }
      }
      const retained = record.backup && restoreDatabase(root, record)
      db.exec('DELETE FROM pending_update')
      if (changed) {
        db.prepare('UPDATE registry SET generation=generation+1, packages=? WHERE id=1')
          .run(JSON.stringify(record.installed))
      }
      return { restored: true, retained }
    })
  } finally { db.close() }
}

// The local administrator supplies the private installation root. No executable path comes from argv.
function launch(directory) {
  const root = realpathSync(directory)
  const db = registry(root)
  let entry
  try {
    const gateways = current(db).installed.filter(p => p.manifest.host === 'unigateway' && p.manifest.kind === 'runtime')
    check(gateways.length === 1 && gateways[0].files.some(f => f.path === 'bin/unigateway.mjs'), 'NO_GATEWAY')
    entry = join(verifyPackage(root, gateways[0]), 'bin/unigateway.mjs')
  } finally { db.close() }
  const child = spawnSync(process.execPath, [entry], { stdio: 'inherit' })
  process.exitCode = child.status ?? 1
}

if (import.meta.main) {
  try {
    const [, , directory, mode] = process.argv
    check(directory && isAbsolute(directory) && (!mode || mode === '--start'))
    const result = recoverLocal(directory)
    console.log(JSON.stringify({ restored: result.restored, preserved: Boolean(result.retained) }))
    if (mode === '--start') launch(directory)
  } catch (error) {
    console.error(error.code ?? 'RECOVERY_FAILED')
    process.exitCode = 1
  }
}
