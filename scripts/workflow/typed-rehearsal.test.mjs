import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { current } from './typed-rollback.fixture.mjs'
import { inventoryFiles, readDatabase, scanCopy } from './inspect-legacy-copy.mjs'
import { backupLegacy } from './inspect-legacy.mjs'
import { inventory } from './typed-rollback.mjs'
import { restoreChecked, runRollback } from './typed-rehearsal.mjs'

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'union-i4-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return join(root, 'trial')
}

test('restoreChecked checks the original I0 digests, directories and inventory before handing off', async t => {
  const root = await workspace(t)
  await mkdir(join(root, 'empty'), { recursive: true })
  await writeFile(join(root, 'note.um'), 'mindmap\r\n  root((old))\r\n')
  const original = await inventory(root)
  const backup = { directory: root + '-copy', destination: root + '-restored', original }
  await backupLegacy(root, backup.directory)
  assert.deepEqual((await restoreChecked(backup)).fileDigests, original.fileDigests)
  assert.deepEqual(await inventory(backup.destination), original)
  await assert.rejects(restoreChecked(backup), { code: 'EEXIST' })
  assert.deepEqual(await inventory(root), original)
})

test('a different valid backup cannot take the place of the verified source', async t => {
  const root = await workspace(t)
  await mkdir(root)
  await writeFile(join(root, 'note.um'), 'mindmap\n  root((before))\n')
  const original = await inventory(root)
  await writeFile(join(root, 'note.um'), 'mindmap\n  root((after))\n')
  await backupLegacy(root, root + '-copy')
  await assert.rejects(restoreChecked({ directory: root + '-copy', destination: root + '-restored', original }),
    /BASELINE_MISMATCH/)
  await assert.rejects(readdir(root + '-restored'), { code: 'ENOENT' })
})

test('staged upgrade verifies legacy readers, protects newer drafts, and rolls back without modifying originals', async t => {
  const outDir = await workspace(t)
  const report = await runRollback({ outDir })
  const read = dir => inventory(join(outDir, dir))
  const original = await read('original')
  assert.deepEqual(await read('rollback/restored'), original)
  assert.deepEqual(await read('baseline/snapshot'), original)
  assert.deepEqual(await read('retained/snapshot'), await read('preserved'))
  assert.deepEqual(original.semantics.review, [])
  assert.deepEqual(original.semantics.irreversible, [])
  const preserved = await read('preserved/workspace')
  assert.deepEqual(preserved.semantics.review, [])
  assert.deepEqual(await inventoryFiles(join(outDir, 'staged')), await inventoryFiles(join(outDir, 'preserved')))
  await readDatabase(await scanCopy(join(outDir, 'preserved/workspace')), db => {
    const instance = db.prepare("SELECT content_json FROM typed_revisions WHERE object_id='sample-instance'").get()
    const { workspace, id, revision } = JSON.parse(instance.content_json).schema
    const type = db.prepare('SELECT content_json FROM typed_revisions WHERE workspace=? AND object_id=? AND revision=?')
      .get(workspace, id, revision)
    assert.ok(type, 'the retained instance must resolve its own schema pin')
    assert.equal(JSON.parse(type.content_json).fields[1].roleId, 'title')
  })
  assert.notDeepEqual(original.fileDigests, preserved.fileDigests)
  const digest = (inv, file) => new Map(inv.fileDigests).get(file)
  for (const file of ['sample.um', 'code.um', 'UniAnki/templates/sample.uat']) {
    assert.ok(digest(original, file))
    assert.equal(digest(original, file), digest(preserved, file))
  }
  for (const file of ['UniDit/types/sample.ud', 'UniMap/node-types.umt', '.unimap/kernels.db']) {
    assert.notEqual(digest(original, file), digest(preserved, file))
  }
  const entries = (await read('preserved')).fileDigests.map(([name]) => name)
  const drafts = entries.filter(name => name.startsWith('profile/type-drafts-v1/') && name.endsWith('.json'))
  assert.equal(drafts.length, 1)
  const draft = JSON.parse(await readFile(join(outDir, 'preserved', drafts[0])))
  assert.equal(draft.version, 2)
  assert.equal(draft.entry.name, '待确认的名称')
  assert.ok(entries.includes('products/sample.html'))
  assert.ok(!entries.some(name => name.endsWith('.svg')))
  assert.equal(report.status, 'verified')
  assert.deepEqual(report.legacy, { before: true, after: true, cardMapping: true, graph: true })
  assert.equal(report.switchedDefault, false)
  assert.equal(report.downgrade.persistentChanges, 0)
  assert.equal(report.downgrade.enabled, 0)
  assert.deepEqual(Object.keys(report.faults).sort(), ['cycle', 'interrupted', 'offline', 'plugin', 'revoked'])
  for (const fault of Object.values(report.faults)) assert.equal(fault.blocked, true)
  assert.deepEqual(report.faults.interrupted, { blocked: true, state: 'pending', retried: true, draftVersion: 2 })
  assert.deepEqual(JSON.parse(await readFile(join(outDir, 'report.json'))), report)
  assert.doesNotMatch(JSON.stringify(report), /\/Users\/|type-drafts|待确认的名称|{{Front}}|\.db|kernels|\/var\//)
})

test('existing output stays untouched and is never used as a source', async t => {
  const outDir = await workspace(t)
  await mkdir(outDir)
  await writeFile(join(outDir, 'keep'), 'unchanged')
  await assert.rejects(runRollback({ outDir }), { code: 'EEXIST' })
  assert.deepEqual(await readdir(outDir), ['keep'])
})

test('an aliased backup directory is rejected before inspecting the linked snapshot', async t => {
  const root = await workspace(t)
  await mkdir(root)
  await mkdir(join(root, 'snapshot'))
  await writeFile(join(root, 'snapshot', 'side.db-wal'), 'unread')
  await symlink(root, root + '-alias', 'dir')
  await assert.rejects(restoreChecked({ directory: root + '-alias', destination: root + '-out' }), /UNSAFE_ENTRY/)
})

test('failed legacy preflight records a stop before any upgrade or draft writes', async t => {
  const outDir = await workspace(t)
  const legacy = { ...current, map: { ...current.map, parseUmFile() { throw new Error('private') } } }
  await assert.rejects(runRollback({ outDir, legacy }), /private/)
  const report = JSON.parse(await readFile(join(outDir, 'report.json')))
  assert.deepEqual(report, { status: 'stopped', phase: 'preflight', switchedDefault: false })
  assert.ok(!(await readdir(outDir)).includes('staged'))
  assert.deepEqual(await inventory(join(outDir, 'original')), await inventory(join(outDir, 'baseline/snapshot')))
})
