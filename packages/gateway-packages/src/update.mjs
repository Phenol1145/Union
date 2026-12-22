import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync, statfsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, freeze } from './release.mjs'
import { beginUpdate, recoverLocal } from './recover.mjs'

export { recoverLocal }
const migrations = new WeakMap()

function format(db) {
  return db.prepare('PRAGMA user_version').get().user_version
}

// Only a local, trusted migration function is accepted. A release cannot supply executable migration code.
export function planMigration({ database, from, to, irreversible, impact, apply }) {
  check(typeof database === 'string' && isAbsolute(database) && lstatSync(database).isFile(), 'INVALID_DATABASE')
  check([from, to].every(v => Number.isInteger(v) && v >= 0 && v <= 0x7fffffff) && from !== to &&
    typeof irreversible === 'boolean' && typeof impact === 'string' && impact.trim() && typeof apply === 'function',
  'INVALID_MIGRATION')
  const path = realpathSync(database)
  const db = new DatabaseSync(path, { readOnly: true })
  try { check(format(db) === from, 'FORMAT_MISMATCH') } finally { db.close() }
  const preview = freeze({ id: randomUUID(), from, to, irreversible, impact })
  migrations.set(preview, { path, apply })
  return preview
}

function migrate(preview, journal) {
  const { path, apply } = migrations.get(preview)
  journal.backup(path)
  const db = new DatabaseSync(path)
  try {
    db.exec('BEGIN IMMEDIATE')
    check(format(db) === preview.from, 'FORMAT_MISMATCH')
    const result = apply(db)
    check(typeof result?.then !== 'function' && db.isTransaction, 'INVALID_MIGRATION')
    db.exec('PRAGMA user_version=' + preview.to)
    check(format(db) === preview.to && db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok',
      'INVALID_MIGRATION')
    db.exec('COMMIT')
  } finally { db.close() }
}

export function createUpdater({ manager, root, prepare, probe, switch: route, rollback, stopCandidate, reserveBytes = 0 }) {
  check([prepare, probe, route, rollback].every(fn => typeof fn === 'function'), 'MISSING_HOOK')
  check(Number.isSafeInteger(reserveBytes) && reserveBytes >= 0, 'INVALID_RESERVE')

  async function update(plan, { confirm, signal, migration, confirmMigration } = {}) {
    if (migration) {
      check(migrations.has(migration), 'INVALID_MIGRATION')
      check(confirmMigration === migration.id, 'MIGRATION_CONFIRMATION_REQUIRED')
    }
    check(plan.changes.length && plan.changes.every(c => c.to !== null), 'INVALID_UPDATE')
    const space = statfsSync(root)
    check(space.bavail * space.bsize - plan.bytes >= reserveBytes, 'ENOSPC')
    const candidate = manager.stage(manager.verify(await manager.download(plan, { confirm, signal })))
    const context = freeze({ plan, slots: candidate.slots, previous: manager.list() })
    let journal, switched = false
    try {
      journal = beginUpdate(root, plan, candidate.slots)
      const work = await prepare(context)
      check(work?.drained === true || work?.paused === true, 'BUSY')
      check(!signal?.aborted, 'CANCELLED')
      if (migration) migrate(migration, journal)
      const checkup = await probe(context)
      check(checkup?.ready === true, 'NOT_READY')
      check(checkup?.capabilities === true, 'CAPABILITY_FAILED')
      check(!signal?.aborted, 'CANCELLED')
      journal.allowSwitch()
      const result = manager.activate(candidate)
      switched = true
      await route(context)
      journal.complete()
      return result
    } catch (error) {
      if (journal) {
        await stopCandidate?.(context)
        const recovery = recoverLocal(root, plan.id)
        await rollback({ ...context, error, recovery })
      }
      if (!switched) manager.discard(candidate)
      throw error
    } finally { journal?.close() }
  }

  return { update, recover: () => recoverLocal(root) }
}
