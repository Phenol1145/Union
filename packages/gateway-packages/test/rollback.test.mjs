import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { install, release, sandbox, apply } from './fixtures.mjs'

async function versions(t) {
  const { open, pack } = sandbox(t)
  const manager = open()
  await install(manager, pack(release('data')), 'data')
  await install(manager, pack(release('data', '2.0.0')), 'data')
  return { manager, pack }
}

test('offline rollback verifies the retained slot and uses the usual confirmed installation path', async t => {
  const { manager } = await versions(t)
  assert.equal(manager.verifyInstalled('data'), true)
  const plan = manager.planRollback('data')
  assert.equal(plan.changes[0].from, '2.0.0')
  assert.equal(plan.changes[0].to, '1.0.0')
  await assert.rejects(manager.apply(plan, { confirm: 'other' }), /CONFIRMATION_REQUIRED/)
  await apply(manager, plan)
  assert.equal(manager.list()[0].manifest.version, '1.0.0')
  assert.equal(manager.verifyInstalled('data'), true)
})

test('modified current or previous files prevent verification and cannot be executed or restored', async t => {
  const { manager } = await versions(t)
  const row = manager.list()[0]
  for (const slot of [row, row.previous]) writeFileSync(join(slot.directory, 'bin/entry.mjs'), 'altered')
  assert.throws(() => manager.verifyInstalled('data'), /DIGEST_MISMATCH/)
  assert.throws(() => manager.planRollback('data'), /DIGEST_MISMATCH/)
  assert.throws(() => manager.verifyInstalled('absent'), /NOT_INSTALLED/)
})

test('a pin or dependent version constraint prevents rollback', async t => {
  const { manager, pack } = await versions(t)
  manager.pin('data', '2.0.0')
  assert.throws(() => manager.planRollback('data'), /PINNED/)
  manager.pin('data', null)
  await install(manager, pack(release('plugin', '1.0.0', { dependencies: { data: '2.0.0' } })), 'plugin')
  assert.throws(() => manager.planRollback('data'), { code: 'CONFLICT' })
  assert.throws(() => manager.planRollback('plugin'), /NO_PREVIOUS/)
})
