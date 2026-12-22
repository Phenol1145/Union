import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createEngineHost } from '@uni/engine-host'
import { createGateway } from '../../unigateway/src/router.mjs'
import { createGraphPlugin, graphManifest } from '@uni/unidataengine/db'
import { createStoragePlugin, ResourceIndex, storageManifest } from '@uni/unidataengine/storage'
import { createTensorPlugin, tensorManifest, KernelDatasetStore } from '@uni/unidataengine/dataset'
import { createEngineKernels } from '@uni/unidataengine/kernels'

test('同一网关完成资源选区、图引用和张量回读，换位与重开不影响固定修订，撤权后拒绝两个入口', async t => {
  const vaultRoot = mkdtempSync(join(tmpdir(), 'union-graph-tensor-'))
  const workspace = 'sample'
  const actor = { userId: 'alice', workspaceId: workspace }
  const approved = [storageManifest, graphManifest, tensorManifest]
  const gateway = createGateway({ approved })
  const host = createEngineHost({ id: 'unidataengine', approved, gateway })
  let store, allowed
  t.after(async () => {
    await host.stop()
    gateway.close()
    store.kernels.dispose()
    rmSync(vaultRoot, { recursive: true, force: true })
  })
  async function open() {
    if (store) {
      await host.stop()
      store.kernels.dispose()
    }
    store = new KernelDatasetStore(createEngineKernels({ vaultRoot, dbPath: join(vaultRoot, 'data.sqlite') }))
    const db = store.kernels.db
    const authorize = ({ userId }) => userId === actor.userId
    const authorizeCell = request => authorize(request) && request.elementId === allowed
    const index = new ResourceIndex({ db, workspace, authorize })
    await host.start([
      createStoragePlugin(index),
      createTensorPlugin({ store, workspace, authorize: authorizeCell }),
      createGraphPlugin({ db, workspace, authorize, authorizeCell,
        resolveSelection: (actor, choice) => index.select(actor, choice),
        resolveCell: (_actor, choice) => store.tensors.resolve(choice) }),
    ])
  }
  await open()
  const session = gateway.open({ ...actor, entry: 'workflow' })
  const call = (ns, method, params) => session.call({ ns, method, params })
  const graph = (method, params) => call('abstract.graph', method, params)
  for (const { operations } of approved) for (const op of operations) {
    if (['ingestWeb', 'ingest', 'followCell', 'resolve', 'live'].includes(op.method)) {
      gateway.grant({ ...actor, id: op.id, operationId: op.id, permissions: op.permissions })
    }
  }
  const page = await call('storage.resources', 'ingestWeb',
    { url: 'https://example.invalid/item', html: '<title>标题</title><p>正文</p>' })
  const { fields } = await graph('ingest', { id: page.id, revision: page.revision, fields: ['title', 'body'] })
  const columns = [{ id: 'a', name: 'field' }, { id: 'b', name: 'private' }]
  function save(i, remove = false) {
    const rows = [{ id: 'other', cells: { a: 'private' } }]
    if (!remove) rows.push({ id: 'stable', cells: { a: fields[i].ref, b: 'private' } })
    store.save('tables', 'notes', { id: 'notes', name: 'notes',
      columns: i ? [...columns].reverse() : columns, rows: i ? rows.reverse() : rows })
  }
  save(0)
  const first = store.tensors.read('notes')
  allowed = first.at(1, 0).id
  const pinned = first.ref(allowed, 'pinned')
  const live = { tensorId: pinned.tensorId, elementId: allowed }
  save(1)
  await open()
  assert.equal(store.tensors.read('notes').at(0, 1).id, live.elementId)
  for (const [choice, method, i] of [[pinned, 'resolve', 0], [live, 'live', 1]]) {
    const cell = await call('abstract.tensor', method, choice)
    assert.deepEqual(JSON.parse(cell.valueJson), fields[i].ref)
    const result = await graph('followCell', choice)
    assert.equal(result.revision, i + 1)
    assert.deepEqual(result.pin, fields[i].ref.target)
    assert.equal(JSON.parse(result.contentJson).value, fields[i].value)
    assert.doesNotMatch(JSON.stringify(result), /private|example.invalid/)
  }
  allowed = undefined
  await assert.rejects(graph('followCell', live), { code: 'FORBIDDEN' })
  await assert.rejects(call('abstract.tensor', 'resolve', pinned), { code: 'FORBIDDEN' })
  allowed = live.elementId
  save(1, true)
  save(1)
  await assert.rejects(graph('followCell', live), { code: 'NOT_FOUND' })
  assert.equal(JSON.parse((await graph('followCell', pinned)).contentJson).value, '标题')
})
