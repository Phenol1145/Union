import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { renameSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { check, kernel } from '../../packages/type-kernel/dist/check.js'
import { TYPED_FEATURES, UniditSidecarEngine } from '../../packages/uniengine/dist/index.js'
import { createMindMapDocument, createMindMapNode, serializeUmFile } from '../../packages/unimap-engine/dist/index.js'
import { backupLegacy, restoreLegacy as restoreCopy } from './inspect-legacy.mjs'
import { kernelsFor, listBytes, seed, umt } from './inspect-legacy.fixture.mjs'
import { createRoundtrip, nodeGrant } from './typed-roundtrip.mjs'
import { startFixture } from './typed-roundtrip.fixture.mjs'
import { buildTypedViewsFixture } from './typed-views.fixture.mjs'
import {
  inventory, probeToolchain, resolveTypedFeatures, restoreLegacy, typedCapabilities, upgradeLegacy,
} from './typed-rollback.mjs'

const leanFeatures = ['check.lean', 'unidit.abstract', 'workflow.pilot']
const allOff = Object.fromEntries(TYPED_FEATURES.map(id => [id, false]))
const files = list => list.filter(([, digest]) => digest !== 'directory')

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'union-rollback-'))
  t.after(async () => {
    await chmod(dir, 0o700).catch(() => {})
    await rm(dir, { recursive: true, force: true })
  })
  return dir
}

async function drill(t) {
  const dir = await temp(t)
  const root = join(dir, 'legacy')
  await mkdir(join(root, 'empty'), { recursive: true })
  const seeded = await seed(root)
  return { dir, root, seeded, original: await inventory(root), before: await listBytes(root), scratch: join(dir, 'drill') }
}

function added(before, after) {
  const old = new Map(before)
  return {
    added: files(after).filter(([path]) => !old.has(path)).length,
    changed: files(after).filter(([path, digest]) => old.has(path) && old.get(path) !== digest).length,
  }
}

test('restoreLegacy returns the original bytes after a new write on an I0 copy and keeps the upgrade in a verified safekeeping copy', async t => {
  const { root, seeded, original, before, scratch } = await drill(t)
  const backup = await upgradeLegacy(root, scratch)
  // The new writer only ran on a restored copy. The original is neither upgraded nor repaired.
  assert.deepEqual(await listBytes(root), before)
  assert.deepEqual(backup.upgrade.entries, { 'editor.shared': 'saved' })
  const upgraded = await listBytes(backup.workspace)
  assert.notDeepEqual(upgraded, before)

  const result = await restoreLegacy(backup)
  assert.deepEqual(result.fileDigests, original.fileDigests)
  assert.deepEqual(result.dirs, original.dirs)
  assert.deepEqual(result.semantics, original.semantics)
  assert.equal(result.cards, original.cards)
  assert.equal(result.ok, true)
  assert.deepEqual(result.failures, [])
  assert.deepEqual(result.steps, ['verify', 'preserve', 'disable', 'restore', 'reopen'])
  assert.deepEqual(result.features, allOff)
  assert.deepEqual(result.entries, {
    unimap: 'ok', unidit: 'ok', unianki: 'ok', maps: 'ok', 'editor.shared': 'closed',
  })

  const output = join(scratch, 'rollback')
  assert.deepEqual((await readdir(output)).sort(), ['preserved', 'reopen', 'restored'])
  assert.deepEqual(await listBytes(join(output, 'restored')), before)
  assert.deepEqual(await listBytes(join(output, 'preserved', 'snapshot')), upgraded)
  assert.deepEqual(await listBytes(backup.workspace), upgraded)
  assert.deepEqual(result.preserved, { verified: true, removed: 0, ...added(before, upgraded) })
  assert.ok(result.preserved.added >= 2 && result.preserved.changed >= 2)

  // Semantics, files and card mapping are compared before the switch and after the rollback.
  assert.equal(result.compare.upgraded.semantics, false)
  assert.equal(result.compare.upgraded.cards, true)
  assert.deepEqual(result.compare.upgraded.files, { removed: 0, ...added(before, upgraded) })
  assert.deepEqual(result.compare.restored, {
    files: { added: 0, changed: 0, removed: 0 }, semantics: true, cards: true,
  })
  assert.deepEqual(result.compare.entries, {
    upgraded: { 'editor.shared': 'saved' }, restored: result.entries,
  })
  const { fileDigests, dirs, semantics, ...record } = result
  assert.doesNotMatch(JSON.stringify(record), /secret|#339977|ptr:|\/Users|\/var\/|\/tmp\//i)

  // The safekeeping copy is an ordinary I0 backup and restores to a new directory.
  await restoreCopy(join(output, 'preserved'), join(scratch, 'safekeeping'))
  assert.deepEqual(await listBytes(join(scratch, 'safekeeping')), upgraded)
  const kernels = kernelsFor(join(scratch, 'safekeeping'))
  try {
    const engine = new UniditSidecarEngine(kernels)
    assert.equal(engine.getType({ id: 'rollback-note' }).type.name, '升级后新增')
    assert.deepEqual(engine.getType({ id: seeded.type.id }).type, seeded.type)
  } finally {
    kernels.dispose()
  }
})

test('the capability matrix lists toolchain, license and source, and only passed capabilities can be switched on', () => {
  const probe = probeToolchain()
  const rows = typedCapabilities(probe)
  for (const id of TYPED_FEATURES) {
    const row = rows.find(item => item.id === id)
    assert.equal(row?.entry, 'new', id)
  }
  for (const id of ['legacy.unimap', 'legacy.unidit', 'legacy.unianki']) {
    assert.equal(rows.find(item => item.id === id)?.status, 'pass', id)
  }
  for (const row of rows) {
    assert.match(row.issue, /^#\d+$/)
    assert.match(row.rerun, /^(node|pnpm) /)
    assert.ok(['pass', 'closed'].includes(row.status))
    assert.equal(row.status === 'closed', typeof row.reason === 'string', row.id)
  }
  const roundtrip = rows.find(row => row.id === 'workflow.roundtrip')
  assert.equal(roundtrip.status, 'closed')
  assert.match(roundtrip.reason, /#11/)
  assert.deepEqual(rows.find(row => row.id === 'export.html').losses, ['figure.3d'])
  assert.deepEqual(rows.find(row => row.id === 'export.svg').losses, ['quiz.expand', 'table.structure', 'code.layout', 'figure.3d'])
  for (const id of ['export.html', 'export.svg', 'editor.shared', 'graph.revisions']) {
    assert.equal(rows.find(row => row.id === id).status, 'pass', id)
  }
  for (const id of leanFeatures) {
    assert.equal(rows.find(row => row.id === id).status, probe.lean.available ? 'pass' : 'closed', id)
  }
  for (const id of ['export.pdf', 'export.docx']) {
    assert.equal(rows.find(row => row.id === id).status, probe.paged.available ? 'pass' : 'closed', id)
  }
  assert.deepEqual(resolveTypedFeatures({}, rows), allOff)
  const everything = resolveTypedFeatures(Object.fromEntries(TYPED_FEATURES.map(id => [id, true])), rows)
  for (const id of TYPED_FEATURES) {
    assert.equal(everything[id], rows.find(row => row.id === id).status === 'pass', id)
  }
  assert.throws(() => resolveTypedFeatures({ 'legacy.unimap': true }, rows), { code: 'INVALID_FEATURE' })
  assert.throws(() => resolveTypedFeatures({ 'export.html': 'yes' }, rows), { code: 'INVALID_FEATURE' })
  const lean = probe.toolchain.find(item => item.name === 'Lean')
  assert.equal(lean.version, '4.36.0')
  assert.equal(lean.license, 'Apache-2.0')
  assert.match(lean.source, /^https:\/\/github\.com\/leanprover\/lean4/)
  for (const item of probe.toolchain) assert.ok(item.name && item.version && item.license && item.source, item.name)
})

test('roundtrip needs the mounted receipt protocol and explicit activation', async t => {
  const { gateway, close } = await startFixture(await temp(t))
  t.after(close)
  const requested = { 'workflow.roundtrip': true }
  const rows = typedCapabilities(probeToolchain({ gateway }))
  assert.equal(resolveTypedFeatures({}, rows)['workflow.roundtrip'], false)
  assert.equal(resolveTypedFeatures(requested, rows)['workflow.roundtrip'], true)
  for (const missing of ['workflowTarget', 'workflowStatus', 'workflowIssueCreate', 'issueGet']) {
    const partial = { services: gateway.services, hasMethod: (ns, method) =>
      method !== missing && gateway.hasMethod(ns, method) }
    const unavailable = typedCapabilities(probeToolchain({ gateway: partial }))
    assert.equal(resolveTypedFeatures(requested, unavailable)['workflow.roundtrip'], false)
  }
})

test('an offline checker closes every Lean capability, never reports valid and does not block the rollback', async t => {
  const offline = probeToolchain({ env: { ...process.env, PATH: '' } })
  assert.equal(offline.lean.available, false)
  const rows = typedCapabilities(offline)
  const template = rows.find(row => row.id === 'views.template')
  assert.equal(template.status, 'pass')
  assert.doesNotMatch(template.rerun, /typed-views\.contracts/, 'standalone Vue verification must not need Lean')
  assert.match(rows.find(row => row.id === 'workflow.pilot').rerun, /typed-views\.contracts/)
  for (const id of leanFeatures) {
    const row = rows.find(item => item.id === id)
    assert.equal(row.status, 'closed')
    assert.match(row.reason, /LEAN_UNAVAILABLE/)
  }
  assert.equal(resolveTypedFeatures({ 'check.lean': true }, rows)['check.lean'], false)

  const { graph, snapshots: { measurement } } = buildTypedViewsFixture()
  const candidate = graph.candidates[0]
  measurement.dependencies = [candidate.crystal]
  measurement.origin.target = candidate.target
  measurement.content.fields[4].input.value = candidate.hundredths
  const request = { requestId: 'offline', kernel, expected: { schema: measurement.schema, crystal: graph.crystal }, snapshot: measurement }
  const path = process.env.PATH
  let result
  try {
    process.env.PATH = ''
    result = await check(request)
  } finally {
    process.env.PATH = path
  }
  assert.equal(result.status, 'unavailable')
  assert.equal(result.evidence, undefined)
  assert.equal(result.diagnostics[0].code, 'KERNEL_UNAVAILABLE')

  const { root, original, scratch } = await drill(t)
  const restored = await restoreLegacy(await upgradeLegacy(root, scratch, { capabilities: rows }), { capabilities: rows })
  assert.deepEqual(restored.fileDigests, original.fileDigests)
  assert.deepEqual(restored.features, allOff)
})

test('cyclic references terminate, stay in the safekeeping copy and never enter the restored tree', { timeout: 60_000 }, async t => {
  const { root, original, scratch } = await drill(t)
  const backup = await upgradeLegacy(root, scratch)
  const kernels = kernelsFor(backup.workspace)
  try {
    const pin = id => ({ workspace: 'rollback', id, revision: '1' })
    const link = target => ({
      v: 1, kind: 'record', schema: pin('Link'),
      fields: [{ occurrenceId: 'next', roleId: 'next', order: 0, input: { v: 1, kind: 'ref', target, selection: { kind: 'object' } } }],
    })
    const cycle = [['a', 'b'], ['b', 'c'], ['c', 'a']].map(([id, next]) => ({ pin: pin(id), content: link(pin(next)), expectedHead: null }))
    assert.throws(() => kernels.pointer.composeTyped(cycle.map(item => ({ ...item, contains: ['next'] }))), { code: 'CONTAINMENT_CYCLE' })
    assert.equal(kernels.pointer.typed.head(pin('a')), undefined)
    kernels.pointer.composeTyped(cycle)
    assert.deepEqual(kernels.pointer.typed.walk(pin('a')), [pin('a'), pin('b'), pin('c')])
    // A legacy CONTAINS loop written by an old client. Only flat queries may read it.
    const x = kernels.pointer.createAtom({ kind: 'sample', label: 'loop-x' })
    const y = kernels.pointer.compose({ kind: 'pair', label: 'loop-y', members: [x.id] })
    kernels.db.sqlExec(`INSERT INTO edges (id, src_id, dst_id, rel_type, order_index, props_json, created_at)
      VALUES (?, ?, ?, 'CONTAINS', 0, '{}', 0)`, ['loop-edge', x.id, y.id])
  } finally {
    kernels.dispose()
  }
  const upgraded = await listBytes(backup.workspace)
  const result = await restoreLegacy(backup)
  assert.equal(result.ok, true)
  assert.deepEqual(result.fileDigests, original.fileDigests)
  assert.deepEqual(await listBytes(join(scratch, 'rollback', 'preserved', 'snapshot')), upgraded)
  assert.equal(result.compare.upgraded.semantics, false)
  assert.deepEqual(result.compare.restored.files, { added: 0, changed: 0, removed: 0 })
})

test('a failing plugin entry is recorded with its disposition and never reported as passed', async t => {
  const { root, original, scratch } = await drill(t)
  const backup = await upgradeLegacy(root, scratch)
  const result = await restoreLegacy(backup, {
    openers: {
      unianki: () => { throw new Error('secret plugin crash in /Users/private') },
      unimap: () => false,
    },
  })
  assert.equal(result.ok, false)
  assert.deepEqual(result.fileDigests, original.fileDigests)
  assert.deepEqual(result.features, allOff)
  assert.equal(result.entries.unianki, 'failed')
  assert.equal(result.entries.unimap, 'failed')
  assert.equal(result.entries.unidit, 'ok')
  assert.equal(result.entries['editor.shared'], 'closed')
  assert.deepEqual(result.failures.map(({ step, entry, code }) => [step, entry, code]), [
    ['reopen', 'unimap', 'ENTRY_MISMATCH'], ['reopen', 'unianki', 'PLUGIN_FAILED'],
  ])
  assert.ok(result.failures.every(item => /保持关闭/.test(item.disposition)))
  assert.doesNotMatch(JSON.stringify(result.failures), /secret|Users/)
})

test('interrupted writes leave no restored tree that looks complete and lose no upgraded content', async t => {
  const { root, scratch } = await drill(t)
  const backup = await upgradeLegacy(root, scratch)
  const upgraded = await listBytes(backup.workspace)
  const output = join(scratch, 'interrupted')
  const error = await restoreLegacy(backup, {
    output, interrupt: step => { if (step === 'restore') throw new Error('disk detached') },
  }).then(() => null, error => error)
  assert.equal(error?.code, 'WRITE_INTERRUPTED')
  assert.deepEqual(error.drill.steps, ['verify', 'preserve', 'disable'])
  assert.deepEqual(error.drill.failures.map(item => [item.step, item.code]), [['restore', 'WRITE_INTERRUPTED']])
  assert.match(error.drill.failures[0].disposition, /保全副本/)
  assert.equal(error.fileDigests, undefined)
  assert.deepEqual(await readdir(output), ['preserved'])
  assert.deepEqual(await listBytes(join(output, 'preserved', 'snapshot')), upgraded)
  assert.deepEqual(await listBytes(backup.workspace), upgraded)

  const early = join(scratch, 'early')
  await assert.rejects(restoreLegacy(backup, {
    output: early, interrupt: step => { if (step === 'preserve') throw new Error('power loss') },
  }), { code: 'WRITE_INTERRUPTED' })
  await assert.rejects(readdir(early), { code: 'ENOENT' })

  // A backup whose last write was cut short is rejected before anything is preserved or restored.
  await writeFile(join(backup.path, 'snapshot', umt), '{"kind":"unimap.ty')
  const damaged = join(scratch, 'damaged')
  await assert.rejects(restoreLegacy(backup, { output: damaged }), error => {
    assert.equal(error.code, 'BACKUP_MISMATCH')
    assert.deepEqual(error.drill.steps, [])
    return true
  })
  await assert.rejects(readdir(damaged), { code: 'ENOENT' })
  assert.deepEqual(await listBytes(backup.workspace), upgraded)
})

test('revoked permission stops the drill, and links or unreadable files are never followed', async t => {
  const { dir, root, scratch } = await drill(t)
  const backup = await upgradeLegacy(root, scratch)
  const upgraded = await listBytes(backup.workspace)
  const asked = []
  const revoked = join(scratch, 'revoked')
  await assert.rejects(restoreLegacy(backup, {
    output: revoked, authorize: step => { asked.push(step); return step !== 'restore' },
  }), error => {
    assert.equal(error.code, 'ACCESS_REVOKED')
    assert.deepEqual(error.drill.failures.map(item => [item.step, item.code]), [['restore', 'ACCESS_REVOKED']])
    return true
  })
  assert.deepEqual(asked, ['verify', 'preserve', 'disable', 'restore'])
  assert.deepEqual(await readdir(revoked), ['preserved'])

  await symlink(tmpdir(), join(backup.workspace, 'escape'))
  await assert.rejects(restoreLegacy(backup, { output: join(scratch, 'linked') }), { code: 'UNSAFE_ENTRY' })
  await rm(join(backup.workspace, 'escape'))
  await assert.rejects(readdir(join(scratch, 'linked')), { code: 'ENOENT' })

  const locked = join(backup.workspace, 'drafts', 'after-upgrade.um')
  await chmod(locked, 0o000)
  try {
    await assert.rejects(restoreLegacy(backup, { output: join(scratch, 'unreadable') }), { code: 'PERMISSION_DENIED' })
  } finally {
    await chmod(locked, 0o600)
  }
  await assert.rejects(readdir(join(scratch, 'unreadable')), { code: 'ENOENT' })

  const parent = join(dir, 'read-only')
  await mkdir(parent, { mode: 0o500 })
  await assert.rejects(restoreLegacy(backup, { output: join(parent, 'rollback') }), { code: 'PERMISSION_DENIED' })
  await chmod(parent, 0o700)
  assert.deepEqual(await listBytes(backup.workspace), upgraded)
})

test('typed feature flags gate the shared editor without touching files or the old entries', async t => {
  const root = join(await temp(t), 'workspace')
  await mkdir(root)
  const kernels = kernelsFor(root)
  t.after(() => kernels.dispose())
  const note = { id: 'note', name: '笔记', slots: [] }
  // The open connection's shared-memory index changes on reads. The database and its WAL must not.
  const durable = async path => (await listBytes(path)).filter(([name]) => !name.endsWith('-shm'))
  const request = (editor, requestId) => {
    const state = editor.get()
    return { workspace: state.workspace, typeId: note.id, type: note, revision: state.revisions[note.id] ?? 'new', requestId, generation: 1 }
  }
  const closed = new UniditSidecarEngine(kernels, { features: resolveTypedFeatures() })
  assert.deepEqual(closed.features, allOff)
  const before = await durable(root)
  assert.throws(() => closed.editor.save(request(closed.editor, 'r1')), { code: 'FEATURE_DISABLED' })
  assert.throws(() => closed.editor.retry(request(closed.editor, 'r1')), { code: 'FEATURE_DISABLED' })
  assert.deepEqual(await durable(root), before)
  assert.throws(() => new UniditSidecarEngine(kernels, { features: { 'legacy.unimap': true } }), { code: 'INVALID_FEATURE' })

  const flags = resolveTypedFeatures({ 'editor.shared': true }, typedCapabilities(probeToolchain()))
  assert.equal(flags['editor.shared'], true)
  const degraded = new UniditSidecarEngine(kernels, { features: flags, readOnly: true })
  assert.throws(() => degraded.editor.save(request(degraded.editor, 'r2')), { code: 'READ_ONLY' })
  assert.equal(degraded.editor.get().workspace, root)

  // Old entries remain writable, and callers that pass no flags keep the existing behavior.
  assert.equal(closed.upsertType({ type: { id: 'legacy', name: '旧入口', slots: [] } }).type.id, 'legacy')
  const legacy = new UniditSidecarEngine(kernels)
  assert.equal(legacy.features, null)
  assert.equal(legacy.editor.save(request(legacy.editor, 'r3')).status, 'saved')
  const enabled = new UniditSidecarEngine(kernels, { features: flags })
  assert.equal(enabled.editor.get().revisions.note.length > 0, true)
})

test('a typed round-trip write rolls back to the previous target revision, keeps its receipt and replays nothing', async t => {
  const dir = await temp(t)
  const manager = join(dir, 'manager')
  await mkdir(manager)
  const external = title => serializeUmFile(createMindMapDocument({
    root: createMindMapNode({ id: 'root', text: 'Root', children: [createMindMapNode({ id: 'chosen', text: title })] }),
  }), { format: 'json' })
  async function open(directory) {
    const server = await startFixture(directory)
    const scope = { generation: 1, currentGeneration: () => 1, grants: [] }
    const calls = []
    server.gateway.use(async (ctx, next) => { calls.push(ctx.request.method); await next() })
    const workflow = createRoundtrip({ ...server.config, scope, authorize: () => true })
    function preview(title) {
      const raw = external(title)
      scope.grants.push(nodeGrant(raw, 'chosen'))
      return workflow.preview({ format: 'um', raw, nodeId: 'chosen', operationId: randomUUID() })
    }
    async function write(title) {
      const plan = await preview(title)
      const { receipt } = await workflow.confirm(plan).deliver()
      return { plan, receipt }
    }
    return { server, workflow, preview, write, calls }
  }

  let session = await open(manager)
  const first = await session.write('first')
  await session.server.close()
  const backupPath = join(dir, 'before-second')
  await backupLegacy(manager, backupPath)
  const previous = await inventory(manager)
  session = await open(manager)
  const second = await session.write('second')
  assert.notEqual(second.plan.targetVersion, first.plan.targetVersion)
  await session.server.close()

  const scratch = join(dir, 'drill')
  await mkdir(scratch)
  let reopened
  const result = await restoreLegacy({ path: backupPath, workspace: manager, scratch }, {
    openers: {
      async manager({ root }) {
        const restored = await open(root)
        try {
          reopened = {
            counts: restored.server.counts(),
            first: await restored.workflow.reconcile(first.plan.operationId),
            second: await restored.workflow.reconcile(second.plan.operationId),
            targetVersion: (await restored.preview('probe')).targetVersion,
            calls: restored.calls,
          }
          return true
        } finally {
          await restored.server.close()
        }
      },
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.entries.manager, 'ok')
  assert.deepEqual(result.fileDigests, previous.fileDigests)
  // Re-retrieval on the rolled back target sees only the previous revision.
  assert.deepEqual(reopened.counts, { issues: 1, receipts: 1 })
  assert.deepEqual(reopened.first, first.receipt)
  assert.equal(reopened.second.status, 'not_found')
  assert.equal(reopened.targetVersion, second.plan.targetVersion)
  assert.ok(!reopened.calls.some(method => /create/i.test(method)), reopened.calls.join())

  // The newer receipt and record survive in the safekeeping copy, not in the active tree.
  const kept = join(dir, 'kept')
  await restoreCopy(join(scratch, 'rollback', 'preserved'), kept)
  const safekeeping = await open(kept)
  try {
    assert.deepEqual(safekeeping.server.counts(), { issues: 2, receipts: 2 })
    assert.deepEqual(await safekeeping.workflow.reconcile(second.plan.operationId), second.receipt)
    assert.ok(!safekeeping.calls.some(method => /create/i.test(method)))
  } finally {
    await safekeeping.server.close()
  }
})

test('a refused destination cannot delete someone else’s staging directories', async t => {
  const { dir, root, scratch } = await drill(t)
  const backup = await upgradeLegacy(root, scratch)
  const output = join(dir, 'occupied')
  for (const name of ['.restoring', '.preserving']) {
    await mkdir(join(output, name), { recursive: true })
    await writeFile(join(output, name, 'keep'), 'sentinel')
  }
  const before = await listBytes(output)
  await assert.rejects(restoreLegacy(backup, { output }), { code: 'OUTPUT_EXISTS' })
  assert.deepEqual(await listBytes(output), before)
})

test('a valid but unrelated snapshot cannot replace the pre-upgrade backup', async t => {
  const { dir, root, scratch } = await drill(t)
  const backup = await upgradeLegacy(root, scratch)
  const path = join(dir, 'another')
  await backupLegacy(backup.workspace, path)
  await assert.rejects(restoreLegacy({ ...backup, path }), { code: 'BACKUP_MISMATCH' })
  await assert.rejects(readdir(join(scratch, 'rollback')), { code: 'ENOENT' })
})

test('the drill cannot overwrite an existing rollback-note type', async t => {
  const { root, scratch } = await drill(t)
  const kernels = kernelsFor(root)
  try {
    new UniditSidecarEngine(kernels).upsertType({ type: { id: 'rollback-note', name: '原有类型', slots: [] } })
  } finally {
    kernels.dispose()
  }
  const before = await listBytes(root)
  await assert.rejects(upgradeLegacy(root, scratch), { code: 'TYPE_ID_CONFLICT' })
  assert.deepEqual(await listBytes(root), before)
  await assert.rejects(readdir(scratch), { code: 'ENOENT' })
})

test('a change in the staging tree after verification blocks publication', async t => {
  const { root, scratch } = await drill(t)
  const backup = await upgradeLegacy(root, scratch)
  const output = join(scratch, 'rollback')
  await assert.rejects(restoreLegacy(backup, {
    async interrupt(step) {
      if (step === 'restore') await writeFile(join(output, '.restoring', umt), 'changed')
    },
  }), { code: 'RESTORE_MISMATCH' })
  assert.deepEqual(await readdir(output), ['preserved'])
  assert.deepEqual(await listBytes(join(output, 'preserved', 'snapshot')), await listBytes(backup.workspace))
})

for (const phase of ['restore', 'reopen']) {
  test('a backup swapped just before ' + phase + ' cannot reach legacy readers', async t => {
    const { dir, root, scratch, before } = await drill(t)
    const backup = await upgradeLegacy(root, scratch)
    const other = join(dir, 'another')
    await backupLegacy(backup.workspace, other)
    function swap() {
      renameSync(backup.path, join(dir, 'original'))
      renameSync(other, backup.path)
    }
    let opened = false
    await assert.rejects(restoreLegacy(backup, {
      interrupt(step) { if (step === 'restore' && phase === step) swap() },
      authorize(step) {
        if (step === 'reopen' && phase === step) swap()
        return true
      },
      openers: { unimap() { opened = true; return true } },
    }), { code: 'BACKUP_MISMATCH' })
    assert.equal(opened, false)
    const output = join(scratch, 'rollback')
    assert.deepEqual((await readdir(output)).sort(), phase === 'restore' ? ['preserved'] : ['preserved', 'restored'])
    if (phase === 'reopen') assert.deepEqual(await listBytes(join(output, 'restored')), before)
  })
}

test('restore rejects nested outputs before it creates staging folders', async t => {
  const { root, scratch } = await drill(t)
  const backup = await upgradeLegacy(root, scratch)
  const before = await listBytes(scratch)
  for (const parent of [backup.path, backup.workspace]) {
    await assert.rejects(restoreLegacy(backup, { output: join(parent, 'nested') }), { code: 'NESTED_DESTINATION' })
  }
  assert.deepEqual(await listBytes(scratch), before)
})

test('the preserved archive is checked again before publishing the restored tree', async t => {
  const { root, scratch } = await drill(t)
  const backup = await upgradeLegacy(root, scratch)
  const output = join(scratch, 'rollback')
  const before = await listBytes(backup.workspace)
  await assert.rejects(restoreLegacy(backup, {
    async interrupt(step) {
      if (step === 'disable') await writeFile(join(output, 'preserved', 'snapshot', umt), 'interrupted')
    },
  }), { code: 'PRESERVE_MISMATCH' })
  assert.deepEqual(await listBytes(backup.workspace), before)
  assert.deepEqual(await readdir(output), ['preserved'])
})

test('the copy upgrade requires both editor and graph capabilities before creating output', async t => {
  const { root, scratch, before } = await drill(t)
  const capabilities = [{ id: 'editor.shared', status: 'pass' }]
  await assert.rejects(upgradeLegacy(root, scratch, { capabilities }), { code: 'FEATURE_CLOSED' })
  await assert.rejects(readdir(scratch), { code: 'ENOENT' })
  assert.deepEqual(await listBytes(root), before)
})
