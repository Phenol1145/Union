import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createEngineHost } from '@uni/engine-host'
import { createGateway, serveGateway } from '../../unigateway/src/index.mjs'
import { createFlowPlugin, flowManifest } from '../../uniflowengine/src/index.mjs'
import { createEngineKernels, DbKernel } from '@uni/unidataengine/kernels'
import { KernelDatasetStore } from '@uni/unidataengine/dataset'
import { ResourceIndex, createStoragePlugin, storageManifest } from '@uni/unidataengine/storage'
import { createMindMapDocument, createMindMapNode, serializeUmFile, parseUmFile } from '@uni/unimap-engine'
import { openUnique } from '@uni/unidataengine/product'
import { transferClient } from '../../../deploy/activepieces/transfer-client.mjs'
import { transferDelegations, transferManifest, transferFlows, createTransferPlugin } from '../dist/abstract/transfer/index.js'

const actor = { userId: 'alice', workspaceId: 'trial', taskId: 'notes' }
const example = { url: 'https://example.invalid/item', html: '<title>隐藏备注</title><p>光合作用</p>' }
function foreign(text = '外来笔记', data, format = 'json') {
  const root = createMindMapNode({ id: 'selected', text, data,
    children: [createMindMapNode({ id: 'private', text: 'UNSELECTED_SIBLING' })] })
  const raw = serializeUmFile(createMindMapDocument({ root }), { format })
  return { raw, nodeId: 'selected', key: 'notes', title: '笔记', expectedRevision: '' }
}

async function fixture(t, http = false) {
  const root = mkdtempSync(join(tmpdir(), 'transfer-'))
  const approved = [transferManifest, storageManifest, flowManifest]
  const audit = []
  const gateway = createGateway({ approved, delegations: transferDelegations, audit: entry => audit.push(entry) })
  const flow = createEngineHost({ id: 'uniflowengine', gateway, approved })
  const data = createEngineHost({ id: 'unidataengine', gateway, approved })
  const rpc = http && await serveGateway({ gateway })
  const blocked = new Set()
  const state = {}
  let kernels
  const connect = (entry, override = {}) => {
    const caller = { ...actor, entry, ...override }
    const session = http ? rpc.connect(caller) : gateway.open(caller)
    return transferClient({ session, rpcUrl: rpc.url })
  }
  const close = async () => { await flow.stop(); await data.stop(); kernels?.dispose() }
  t.after(async () => {
    await close()
    if (rpc) await rpc.close()
    gateway.close()
    rmSync(root, { recursive: true, force: true })
  })
  const setup = async () => {
    if (kernels) await close()
    kernels = createEngineKernels({ vaultRoot: join(root, 'vault'), dbPath: join(root, 'source.sqlite') })
    const store = new KernelDatasetStore(kernels)
    const workspace = actor.workspaceId
    const authorize = ({ action }) => !blocked.has(action)
    const index = new ResourceIndex({ db: kernels.db, workspace, authorize })
    const plugin = createTransferPlugin({ store, index, workspace, authorize })
    await data.start([createStoragePlugin(index), { ...plugin, setup(api) {
      const run = plugin.setup(api)
      return async (op, params, ctx) => {
        const result = await run(op, params, ctx)
        if (state.lost && op.method === 'produce') throw Error('Simulated response loss')
        return result
      }
    } }])
    await flow.start([createFlowPlugin({ dbPath: join(root, 'tasks.sqlite'), flows: transferFlows })])
    Object.assign(state, { store, index, db: kernels.db })
  }
  await setup()
  for (const taskId of ['notes', 'other']) for (const op of approved.flatMap(m => m.operations)) {
    if (!op.permissions.includes('local-admin')) {
      gateway.grant({ ...actor, taskId, id: randomUUID(), operationId: op.id, permissions: op.permissions })
    }
  }
  return { state, audit, blocked, setup, connect, view: connect('vscode'), worker: connect('workflow') }
}

test('两个真实宿主经本地 HTTP 网关传送有序选区。提交后视图断开，重启仍可执行和读回', async t => {
  const { view, worker, state, connect, setup, audit } = await fixture(t, true)
  const page = await state.index.ingestWeb(actor, example)
  const plan = await view.prepareIngest({ id: page.id, revision: page.revision, fields: ['body'] })
  assert.equal(plan.preview, '光合作用')
  assert.equal((await view.submit(plan)).status, 'queued')
  view.close()
  await setup()
  const job = await worker.run(plan.operationId)
  assert.equal(job.status, 'committed')
  const reader = connect('vscode')
  const result = await reader.result(job.operationId)
  assert.equal(result.receiptId, job.receiptId)
  assert.doesNotMatch(result.raw, /隐藏备注|example.invalid|source.sqlite/)
  assert.deepEqual(openUnique({ target: 'um', content: Buffer.from(result.raw) }).values, [['text', '光合作用']])
  const tensor = state.store.tensors.read(job.resultRef)
  const field = tensor.at(0, 0).value
  assert.equal(field.kind, 'ref')
  assert.equal(state.store.kernels.pointer.typed.read(field.target).value, '光合作用')
  assert.ok(audit.some(row => row.operationId === 'flow.run.v1' &&
    audit.some(other => other.operationId === 'forms.transfer.ingest' && other.traceId === row.traceId)))
  const { document } = parseUmFile(result.raw)
  document.root.children[0].text = '改写'
  const prod = await reader.preview({ ...foreign(), nodeId: document.root.children[0].id,
    raw: serializeUmFile(document, { format: 'json' }) })
  assert.equal(prod.preview, '改写')
  await reader.submit(prod)
  await worker.run(prod.operationId)
  assert.equal(state.index.search(actor, { query: '改写' }).length, 1)
  assert.doesNotMatch(JSON.stringify(audit), /光合作用|改写|隐藏备注/)
})

test('无来源文件预览只读，取消零写入。批准后丢失回执，重启两个宿主可对账且不重写', async t => {
  const { view, worker, state, setup, connect } = await fixture(t)
  const count = () => state.db.sqlQuery('SELECT total_changes() AS count')[0].count
  const before = count()
  const cancelled = await view.preview(foreign())
  assert.equal((await view.cancel(cancelled)).status, 'cancelled')
  await assert.rejects(view.submit(cancelled), { code: 'NOT_FOUND' })
  assert.equal(count(), before)
  const plan = await view.preview(foreign())
  assert.equal(plan.preview, '外来笔记')
  await assert.rejects(connect('vscode', { taskId: 'other' }).submit(plan), { code: 'FORBIDDEN' })
  await view.submit(plan)
  state.lost = true
  const failed = await worker.run(plan.operationId)
  assert.equal(failed.status, 'unknown')
  await setup()
  const done = await worker.reconcile(plan.operationId)
  assert.equal(done.status, 'committed')
  assert.deepEqual(await worker.run(plan.operationId), done)
  assert.deepEqual(await view.submit(plan), done)
  const [hit] = state.index.search(actor, { query: '外来笔记' })
  assert.equal(hit.id, done.receiptId)
  assert.equal(state.index.search(actor, { query: 'UNSELECTED_SIBLING' }).length, 0)
  assert.equal(state.db.sqlQuery('SELECT * FROM storage_resource_receipts').length, 1)
  assert.equal(state.db.sqlQuery('SELECT * FROM storage_resource_snapshots').length, 1)
  await assert.rejects(connect('vscode', { taskId: 'other' }).result(plan.operationId), { code: 'FORBIDDEN' })
  await assert.rejects(view.preview({ ...foreign('不同内容'), operationId: plan.operationId }), { code: 'CONFLICT' })
})

test('两个预览竞争同一版本，只有首个写入，冲突原因可查，显式更新修订后可继续', async t => {
  const { view, worker, state } = await fixture(t)
  const first = await view.preview(foreign())
  const stale = await view.preview(foreign('过时写入'))
  for (const plan of [first, stale]) await view.submit(plan)
  assert.equal((await worker.run(first.operationId)).status, 'committed')
  assert.equal((await worker.run(stale.operationId)).status, 'rejected')
  assert.equal((await view.result(stale.operationId)).reason, 'CONFLICT')
  const [one] = state.index.search(actor, { query: '' })
  const next = await view.preview({ ...foreign('下一版'), expectedRevision: one.revision })
  await view.submit(next)
  assert.equal((await worker.run(next.operationId)).status, 'committed')
  const [two] = state.index.search(actor, { query: '下一版' })
  assert.equal(two.id, one.id)
  assert.equal(two.revision, '2')
})

test('过期选区、授权撤销、节点歧义、非法类型和指针均失败，未确认计划不能被工作会话绕过', async t => {
  const { view, worker, state, blocked } = await fixture(t)
  const first = state.index.ingestWeb(actor, example)
  const prepare = () => view.prepareIngest({ id: first.id, revision: first.revision, fields: ['body'] })
  const plan = await prepare()
  await view.submit(plan)
  blocked.add('cell.read')
  assert.equal((await worker.run(plan.operationId)).status, 'rejected')
  assert.equal(state.db.sqlQuery('SELECT * FROM typed_revisions').length, 0)
  blocked.clear()
  const stale = await prepare()
  await view.submit(stale)
  state.index.ingestWeb(actor, { ...example, html: '下一版' })
  assert.equal((await worker.run(stale.operationId)).status, 'rejected')
  assert.equal((await view.result(stale.operationId)).reason, 'CONFLICT')
  const duplicate = foreign()
  duplicate.raw = duplicate.raw.replace('"id":"private"', '"id":"selected"')
  for (const input of [duplicate, foreign('bad', { valueType: 'integer' }),
    foreign('cached', { pointerRef: { pointerId: 'private', projection: 'badge' } })]) {
    await assert.rejects(view.preview(input), { code: 'INVALID_PARAMS' })
  }
  const candidate = await view.preview(foreign())
  await assert.rejects(worker.call('forms.transfer', 'produce', {
    operationId: candidate.operationId, projectId: 'notes', inputRef: candidate.inputRef, revision: candidate.revision,
  }), { code: 'NOT_FOUND' })
  assert.equal(state.index.search(actor, { query: '外来笔记' }).length, 0)
})

test('部署时检查资源索引和暂存表共用同一数据库连接及工作区', async t => {
  const { state } = await fixture(t)
  const { store } = state
  const authorize = () => true
  const other = new DbKernel({})
  t.after(() => other.close())
  for (const [db, workspace] of [[other, 'trial'], [state.db, 'other']]) {
    const index = new ResourceIndex({ db, workspace, authorize })
    assert.throws(() => createTransferPlugin({ store, index, workspace: 'trial', authorize }).setup({}),
      { code: 'CONFLICT', path: 'workspace' })
  }
})

test('交付前撤销图、元素或原选区权限，任务状态仍可查询，拒绝回传文件', async t => {
  const { view, worker, state, blocked } = await fixture(t)
  const { id, revision } = state.index.ingestWeb(actor, example)
  const plan = await view.prepareIngest({ id, revision, fields: ['body', 'title'] })
  await view.submit(plan)
  const done = await worker.run(plan.operationId)
  assert.equal(done.status, 'committed')
  for (const action of ['graph.read', 'cell.read', 'select']) {
    blocked.add(action)
    await assert.rejects(view.result(plan.operationId), { code: 'FORBIDDEN' })
    assert.equal((await view.status(plan.operationId)).status, 'committed')
    blocked.clear()
  }
  const artifact = await view.result(plan.operationId)
  const { document } = parseUmFile(artifact.raw)
  assert.deepEqual(document.root.children.map(node => node.text), ['光合作用', '隐藏备注'])
})

test('资源索引写入中断后不残留半笔提交，修复后重新预览可生产', async t => {
  const { view, worker, state } = await fixture(t)
  state.db.sqlExec("CREATE TRIGGER blocked BEFORE INSERT ON storage_resource_index BEGIN SELECT RAISE(ABORT,'failed'); END")
  const plan = await view.preview(foreign())
  await view.submit(plan)
  assert.equal((await worker.run(plan.operationId)).status, 'rejected')
  for (const table of ['storage_resource_receipts', 'storage_resource_snapshots', 'storage_resources']) {
    assert.equal(state.db.sqlQuery('SELECT * FROM ' + table).length, 0)
  }
  state.db.sqlExec('DROP TRIGGER blocked')
  const retry = await view.preview(foreign())
  await view.submit(retry)
  assert.equal((await worker.run(retry.operationId)).status, 'committed')
})

test('按文件摘要和树序重选无 ID 的外来导图，改写后旧选择失效，拒绝畸形附加数据', async t => {
  const { view } = await fixture(t)
  const { listTransferNodes } = await import('../dist/abstract/transfer/index.js')
  const raw = 'mindmap\n  root((独立制品))\n    外来正文\n    UNSELECTED_SIBLING'
  const nodes = listTransferNodes(raw)
  assert.deepEqual(listTransferNodes(raw), nodes)
  const [, selected] = nodes
  assert.equal(selected.text, '外来正文')
  const input = { ...foreign(), raw, nodeId: selected.id }
  assert.equal((await view.preview(input)).preview, selected.text)
  await assert.rejects(view.preview({ ...input, raw: raw.replace('外来正文', '已改写') }), { code: 'INVALID_PARAMS' })
  for (const invalid of [foreign('bad', false), foreign('bad', { codeBlock: { path: 'private' } }),
    { ...foreign(), raw: foreign().raw.replace('"Unimap"', '["Unimap"]') }]) {
    await assert.rejects(view.preview(invalid), { code: 'INVALID_PARAMS' })
  }
})
