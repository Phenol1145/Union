import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createEngineHost } from '@uni/engine-host'
import { createEngineKernels } from '@uni/unidataengine/kernels'
import { createStoragePlugin, ResourceIndex, storageManifest } from '@uni/unidataengine/storage'
import { createGraphPlugin, graphManifest } from '@uni/unidataengine/db'
import { KernelDatasetStore, createTensorPlugin, tensorManifest } from '@uni/unidataengine/dataset'
import { compileUnique, openUnique } from '@uni/unidataengine/product'
import { parseBasic } from '@uni/unidataset'
import { parseUmFile, serializeUmFile } from '@uni/unimap-engine'
import { createFlowPlugin, flowManifest, createNetworkPlugin, networkManifest } from '../../uniflowengine/src/index.mjs'
import { createGateway } from '../../unigateway/src/router.mjs'
import { transferClient } from '../../../deploy/activepieces/transfer-client.mjs'
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs'
import { createTransferPlugin, transferManifest, transferFlows, transferDelegations } from '../dist/abstract/transfer/index.js'

test('撤销联网和用户代码执行后，复用同一图与张量修订，离线检索、校验、交付和反向生产', async t => {
  const root = mkdtempSync(join(tmpdir(), 'offline-forms-'))
  const kernels = createEngineKernels({ vaultRoot: join(root, 'vault'), dbPath: join(root, 'source.sqlite') })
  const store = new KernelDatasetStore(kernels)
  const workspace = 'sample'
  const actor = { userId: 'author', workspaceId: workspace, taskId: 'lab' }
  const approved = [storageManifest, graphManifest, tensorManifest, transferManifest, flowManifest, networkManifest]
  const gateway = createGateway({ approved, delegations: transferDelegations })
  const data = createEngineHost({ id: 'unidataengine', gateway, approved })
  const flow = createEngineHost({ id: 'uniflowengine', gateway, approved })
  t.after(async () => {
    await flow.stop()
    await data.stop()
    gateway.close()
    kernels.dispose()
    rmSync(root, { recursive: true, force: true })
  })
  let granted = true
  const authorize = ({ userId }) => userId === actor.userId && granted
  const index = new ResourceIndex({ workspace, db: kernels.db, authorize })
  const resolveCell = (_, choice) => store.tensors.resolve(choice)
  await data.start([createStoragePlugin(index), createTensorPlugin({ workspace, store, authorize }),
    createGraphPlugin({ workspace, db: kernels.db, authorize, resolveCell, authorizeCell: authorize }),
    createTransferPlugin({ workspace, store, index, authorize })])
  await flow.start([createFlowPlugin({ flows: transferFlows, dbPath: join(root, 'jobs.sqlite') }),
    createNetworkPlugin({ providers: {} })])
  for (const op of approved.flatMap(m => m.operations)) {
    if (!op.permissions.includes('local-admin')) {
      gateway.grant({ ...actor, id: op.id, operationId: op.id, permissions: op.permissions })
    }
  }
  const view = transferClient({ session: gateway.open({ ...actor, entry: 'vscode' }) })
  const worker = transferClient({ session: gateway.open({ ...actor, entry: 'workflow' }) })
  const storage = (method, input) => view.call('storage.resources', method, input)
  const graph = (method, input) => view.call('abstract.graph', method, input)
  const source = await storage('ingestWeb', { url: 'https://example.invalid/angle',
    html: '<title>PRIVATE</title><p>-4500</p>' })
  const noNetwork = () => { throw Error('offline') }
  const fetch = t.mock.method(globalThis, 'fetch', noNetwork)
  const connect = t.mock.method(Socket.prototype, 'connect', noNetwork)
  assert.equal(gateway.revoke('flow.network.request.v1'), true)
  assert.equal(gateway.revoke('flow.runCell.v1'), true)
  await assert.rejects(worker.call('flow.network', 'request', { provider: 'web', path: '/', method: 'GET' }),
    { code: 'FORBIDDEN' })
  await assert.rejects(worker.call('flow', 'runCell', { operationId: 'disabled' }), { code: 'FORBIDDEN' })

  const [{ id, revision }] = await storage('search', { query: '-4500' })
  assert.equal(id, source.id)
  assert.equal((await storage('snapshot', { id, revision })).body, '-4500')
  const plan = await view.prepareIngest({ id, revision, fields: ['body'] })
  await view.submit(plan)
  const done = await worker.run(plan.operationId)
  const { raw } = await view.result(done.operationId)
  const tensor = store.tensors.read(done.resultRef)
  const element = tensor.at(0, 0)
  const pinned = tensor.ref(element.id, 'pinned')
  const live = { tensorId: pinned.tensorId, elementId: pinned.elementId }
  const read = await graph('followCell', live)
  assert.deepEqual(read.pin, element.value.target)
  assert.equal(JSON.parse(read.contentJson).value, '-4500')
  const table = store.read('tables', tensor.id)
  table.columns.unshift({ id: 'neighbor', name: 'hidden' })
  table.rows.unshift({ id: 'unselected', cells: { neighbor: 'PRIVATE' } })
  store.save('tables', tensor.id, table, { skipFileMirror: true })
  assert.equal(store.tensors.read(tensor.id).at(1, 1).id, element.id)
  assert.deepEqual((await graph('followCell', live)).pin, read.pin)
  const host = { workspace, actor, resolveCell, authorize, authorizeGraph: authorize,
    resolveGraph: (_, pin) => ({ pin, content: kernels.pointer.typed.read(pin) }) }
  for (const target of ['um', 'html', 'svg']) {
    const artifact = compileUnique({ target, cells: [pinned] }, host)
    assert.deepEqual(artifact.receipts, [{ ...pinned, pin: read.pin }])
    assert.equal(openUnique(artifact).values.at(-1)[1], '-4500')
    assert.doesNotMatch(artifact.content.toString(), /PRIVATE|example.invalid/)
    if (target === 'um') assert.equal(artifact.content.toString(), raw)
  }

  const { document } = parseUmFile(raw)
  const node = document.root.children[0]
  const { snapshots, graph: { crystal } } = buildTypedViewsFixture()
  const content = snapshots.measurement.content
  await graph('compose', { id: crystal.id, revision: crystal.revision, expectedHead: '',
    contentJson: JSON.stringify({ v: 1, kind: 'value', type: 'text', value: '晶体' }) })
  for (const [v, edit, expected] of [['1', '18100', 'invalid'], ['2', '-3000', 'valid']]) {
    node.text = edit
    content.fields[4].input = { v: 1, kind: 'value', ...parseBasic('integer', node.text) }
    const choice = { id: 'angle', revision: v }
    await graph('compose', { ...choice, expectedHead: v === '1' ? '' : '1',
      contentJson: JSON.stringify(content), dependencies: [crystal] })
    const result = await graph('verifyTorsion', { ...choice, crystal })
    assert.equal(result.status, expected)
    assert.equal((await graph('read', choice)).verified, expected === 'valid')
  }
  const edited = await view.preview({ raw: serializeUmFile(document, { format: 'json' }),
    nodeId: node.id, key: 'notes', title: '结果', expectedRevision: '' })
  assert.equal(edited.preview, '-3000')
  await view.submit(edited)
  assert.equal((await worker.run(edited.operationId)).status, 'committed')
  assert.equal((await storage('search', { query: '-3000' })).length, 1)
  granted = false
  await assert.rejects(graph('followCell', live), { code: 'FORBIDDEN', path: 'cell' })
  assert.throws(() => compileUnique({ target: 'um', cells: [pinned] }, host), { code: 'EXPORT_DENIED' })
  granted = true
  store.delete('tables', tensor.id)
  await assert.rejects(graph('followCell', live), { code: 'NOT_FOUND', path: 'cell.elementId' })
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(connect.mock.callCount(), 0)
})
