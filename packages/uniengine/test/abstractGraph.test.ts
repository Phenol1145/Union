import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createEngineHost } from '@uni/engine-host'
import { readMedium } from '@uni/unidataset/medium'
import { createGateway } from '../../unigateway/src/router.mjs'
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs'
import { DbKernel, TypedGraph, createEngineKernels } from '../dist/kernels/index.js'
import { UniditSidecarEngine } from '../dist/index.js'
import { ResourceIndex } from '@uni/unidataengine/storage'
import * as graph from '@uni/unidataengine/db'

const pin = (id, revision = '1') => ({ workspace: 'sample', id, revision })
const text = value => ({ v: 1, kind: 'value', type: 'text', value })
const ref = target => ({ v: 1, kind: 'ref', target, selection: { kind: 'object' } })
const alice = { userId: 'user', workspaceId: 'sample' }
const { snapshots, graph: vector } = buildTypedViewsFixture()
const crystal = vector.crystal

async function fixture(t) {
  const db = new DbKernel({})
  const blocked = new Set()
  const store = new TypedGraph(db)
  const index = new ResourceIndex({ workspace: 'sample', db, authorize: () => true })
  const page = index.ingestWeb(alice, { url: 'https://example.invalid/page', html: '<title>天气</title><p>晴朗</p>' })
  const cells = new Map()
  const gateway = createGateway({ approved: [graph.graphManifest] })
  const host = createEngineHost({ id: 'unidataengine', approved: [graph.graphManifest], gateway })
  const session = gateway.open({ ...alice, entry: 'workflow' })
  t.after(async () => { await host.stop(); gateway.close(); db.close() })
  await host.start([graph.createGraphPlugin({
    db, workspace: 'sample',
    authorize: ({ userId, pin }) => userId === 'user' && !blocked.has(pin.id),
    resolveSelection: (actor, choice) => index.select(actor, choice),
    authorizeCell: ({ revision }) => !blocked.has('cell:' + revision),
    resolveCell: (_, { elementId }) => cells.get(elementId),
  })])
  for (const op of graph.graphManifest.operations) {
    gateway.grant({ ...alice, id: op.id, operationId: op.id, permissions: op.permissions })
  }
  function call(method, params) { return session.call({ ns: 'abstract.graph', method, params }) }
  function add(target, content, dependencies = []) {
    store.compose({ pin: target, expectedHead: store.head(target)?.revision ?? null, content, dependencies })
  }
  return { call, db, store, blocked, cells, index, page, add }
}

test('Storage 选区经图实例共享字段修订，可从张量单元格读回，旧选区不会登记为新实例', async t => {
  const { call, store, cells, index, page } = await fixture(t)
  const choice = { id: page.id, revision: page.revision, fields: ['body', 'title'] }
  const first = await call('ingest', choice)
  assert.deepEqual(await call('ingest', choice), first)
  const second = await call('ingest', { ...choice, fields: ['body'] })
  assert.deepEqual(first.fields.map(f => [f.field, f.value]), [['body', '晴朗'], ['title', '天气']])
  assert.deepEqual(second.fields[0].ref, first.fields[0].ref)
  assert.doesNotMatch(JSON.stringify(second), /天气|example.invalid/)
  const body = first.fields[0].ref
  assert.deepEqual(readMedium(body), ref(body.target))
  assert.equal(store.usesOf(body.target).length, 2)
  assert.equal((await call('instances', { typeId: 'Excerpt' })).length, 2)
  const { id, revision } = body.target
  assert.deepEqual((await call('uses', { id, revision })).map(u => u.role), ['body', 'body'])
  cells.set('e', { tensorId: 'T', elementId: 'e', revision: 3, value: body })
  const cell = await call('followCell', { tensorId: 'T', elementId: 'e' })
  assert.deepEqual(JSON.parse(cell.contentJson), text('晴朗'))
  await assert.rejects(call('followCell', { tensorId: 'T', elementId: 'e', revision: 1 }),
    { code: 'CONFLICT', path: 'cell.revision' })
  index.ingestWeb(alice, { url: 'https://example.invalid/page', html: '最新' })
  await assert.rejects(call('ingest', choice), { code: 'CONFLICT', path: 'revision' })
  assert.deepEqual(JSON.parse((await call('read', { id, revision })).contentJson), text('晴朗'))
})

test('历史 v1 值与引用保持原修订，缺项、空、零、空串分别保留，无效引用有精确诊断', async t => {
  const { call, add, blocked } = await fixture(t)
  add(pin('empty'), text(''))
  const inputs = [text(''), { v: 1, kind: 'value', type: 'integer', value: 0 },
    { v: 1, kind: 'value', type: 'null', value: null }, ref(pin('empty')), ref(pin('empty'))]
  const content = { v: 1, kind: 'record', schema: pin('record'),
    fields: inputs.map((input, order) => ({ roleId: 'r', occurrenceId: 'p' + order, order, input })) }
  add(pin('old', 'legacy'), content)
  const selected = { id: 'old', revision: 'legacy' }
  const result = await call('read', selected)
  assert.deepEqual(result.pin, pin('old', 'legacy'))
  assert.deepEqual(JSON.parse(result.contentJson), content)
  assert.equal(result.verified, false)
  assert.deepEqual((await call('uses', { id: 'empty', revision: '1' })).map(x => x.occurrenceId), ['p3', 'p4'])
  await assert.rejects(call('read', { ...selected, revision: 'unknown' }), { code: 'NOT_FOUND', path: 'revision' })
  const draft = { id: 'new', revision: '1', expectedHead: '', contentJson: JSON.stringify(ref(pin('lost'))) }
  await assert.rejects(call('compose', draft), { code: 'NOT_FOUND', path: 'content.target' })
  await assert.rejects(call('compose', { ...draft, contentJson: JSON.stringify({ ...text(0) }) }),
    { code: 'INVALID_PARAMS', path: 'content.value' })
  blocked.add('old')
  assert.deepEqual(await call('uses', { id: 'empty', revision: '1' }), [])
  await assert.rejects(call('read', selected), { code: 'FORBIDDEN', path: 'pin' })
})

test('固定 Lean 二面角构造 · 合法值登记证据，越界、缺项和类型错误不得伪造验证状态', async t => {
  const { call, add } = await fixture(t)
  add(crystal, text('晶体'))
  const valid = snapshots.measurement.content
  for (const [id, input, status, diagnostic] of [
    ['good', valid.fields[4].input, 'valid', undefined],
    ['outside', { ...valid.fields[4].input, value: 18100 }, 'invalid', 'OUT_OF_RANGE'],
    ['wrong', text('007'), 'invalid', 'TYPE_MISMATCH'],
    ['missing', null, 'incomplete', 'INCOMPLETE'],
  ]) {
    const content = structuredClone(valid)
    if (input) content.fields[4].input = input
    else content.fields.splice(4, 1)
    const choice = { id, revision: '1' }
    const saved = await call('compose', { ...choice, expectedHead: '', contentJson: JSON.stringify(content), dependencies: [crystal] })
    assert.equal(saved.verified, false)
    const result = await call('verifyTorsion', { ...choice, crystal })
    assert.equal(result.status, status, JSON.stringify(result))
    if (diagnostic) {
      assert.deepEqual(result.diagnostics[0], { code: diagnostic, path: ['measurement', 'hundredths'] })
      assert.equal(result.inputDigest, undefined)
    } else assert.match(result.inputDigest, /^[0-9a-f]{64}$/)
    assert.equal((await call('read', choice)).verified, status === 'valid')
  }
  await assert.rejects(call('verifyTorsion', { id: 'good', revision: '1', crystal, script: 'arbitrary' }),
    { code: 'INVALID_PARAMS', path: 'params.script' })
})

test('只读单元格也需授权实际修订，Lean 验证拒绝未求值的引用并指出位置', async t => {
  const { call, add, cells, blocked } = await fixture(t)
  add(crystal, text('晶体'))
  cells.set('e', { tensorId: 'T', elementId: 'e', revision: 3, value: ref(crystal) })
  blocked.add('cell:3')
  await assert.rejects(call('followCell', { tensorId: 'T', elementId: 'e' }), { code: 'FORBIDDEN', path: 'cell' })
  const content = structuredClone(snapshots.measurement.content)
  content.fields[4].input = ref(crystal)
  add(pin('unresolved'), content, [crystal])
  await assert.rejects(call('verifyTorsion', { id: 'unresolved', revision: '1', crystal }),
    { code: 'INVALID_PARAMS', path: 'content.fields.4.input' })
})

test('检查期间撤权或更新头修订会阻止过时证据入库', async t => {
  const { call, add, blocked } = await fixture(t)
  add(crystal, text('晶体'))
  const valid = snapshots.measurement.content
  add(pin('angle'), valid, [crystal])
  const params = { id: 'angle', revision: '1', crystal }
  const revoked = call('verifyTorsion', params)
  blocked.add('angle')
  await assert.rejects(revoked, { code: 'FORBIDDEN', path: 'pin' })
  blocked.clear()
  const stale = call('verifyTorsion', params)
  add(pin('angle', '2'), valid, [crystal])
  await assert.rejects(stale, { code: 'CONFLICT', path: 'revision' })
  assert.equal((await call('read', { id: 'angle', revision: '1' })).verified, false)
})

test('UniMap 与 UniDit 共享窗口按授权查找图实例，组合字段无需先选类型分类', t => {
  const root = mkdtempSync(join(tmpdir(), 'graph-editor-'))
  const kernels = createEngineKernels({ vaultRoot: root, dbPath: join(root, 'db.sqlite') })
  t.after(() => { kernels.dispose(); rmSync(root, { recursive: true, force: true }) })
  const target = { workspace: root, id: 'label', revision: '1' }
  kernels.pointer.typed.compose({ pin: target, expectedHead: null, content: text('007') })
  let allowed = true
  const editorScope = graph.graphEditorScope({ db: kernels.db, workspace: root, authorize: () => allowed },
    { userId: 'u', workspaceId: root })
  const { editor } = new UniditSidecarEngine(kernels, { editorScope })
  const state = editor.get()
  assert.equal(state.instances[0].typeId, 'text')
  assert.match(state.instances[0].preview, /007/)
  const type = { id: 'pair', name: '组合', slots: [{ role: 'label', label: '标签', multiplicity: '1',
    input: { kind: 'ref', instanceId: state.instances[0].id } }] }
  const saved = editor.save({ type, workspace: root, typeId: type.id, revision: 'new', requestId: 'save', generation: 1 })
  assert.equal(saved.status, 'saved')
  assert.equal(kernels.vault.exists('UniMap/node-types.umt'), true)
  assert.equal(kernels.vault.exists('UniDit/types/pair.ud'), true)
  allowed = false
  assert.deepEqual(editor.get().instances, [])
})
