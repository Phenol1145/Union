import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createEngineHost } from '../../../packages/engine-host/dist/index.js'
import { createGateway } from '../../../packages/unigateway/src/router.mjs'
import { createFlowPlugin, flowManifest } from '../../../packages/uniflowengine/src/index.mjs'
import { ResourceIndex } from '../../../packages/uniengine/dist/storage/resourceIndex.js'
import { createTransferPlugin, transferDelegations, transferManifest,
  transferFlows } from '../../../packages/uniengine/dist/abstract/transfer/index.js'
import { openUnique } from '../../../packages/uniengine/dist/abstract/unique/index.js'
import { parseUmFile, serializeUmFile } from '../../../packages/unimap-engine/dist/index.js'
import { transferClient } from '../../../deploy/activepieces/transfer-client.mjs'
import { actor } from './workspace.mjs'

export async function exerciseJobs(root, { store, kernels }, saved) {
  await using resources = new AsyncDisposableStack()
  const approved = [transferManifest, flowManifest]
  const gateway = createGateway({ approved, delegations: transferDelegations })
  resources.defer(() => gateway.close())
  const data = createEngineHost({ id: 'unidataengine', gateway, approved })
  const flow = createEngineHost({ id: 'uniflowengine', gateway, approved })
  const authorize = request => Object.keys(actor).every(key => request[key] === actor[key])
  const workspace = actor.workspaceId
  const index = new ResourceIndex({ db: kernels.db, workspace, authorize })
  const plugin = createTransferPlugin({ store, index, workspace, authorize })
  await data.start([{ ...plugin, setup(api) {
    const handle = plugin.setup(api)
    return async (operation, params, context) => {
      const reply = await handle(operation, params, context)
      if (!saved && operation.method === 'produce' && reply.status === 'committed') {
        throw Error('Lost acknowledgement')
      }
      return reply
    }
  } }])
  resources.defer(() => data.stop())
  await flow.start([createFlowPlugin({ dbPath: join(root, 'jobs.sqlite'), flows: transferFlows })])
  resources.defer(() => flow.stop())
  for (const op of approved.flatMap(m => m.operations)) {
    if (!op.permissions.includes('execute')) {
      gateway.grant({ ...actor, id: randomUUID(), operationId: op.id, permissions: op.permissions })
    }
  }
  const client = entry => transferClient({ session: gateway.open({ ...actor, entry }) })
  const view = client('vscode'), worker = client('workflow')
  const product = join(root, 'products/selected.um')
  if (!saved) {
    const { id, revision } = index.ingestWeb(actor, {
      url: 'https://example.invalid/item', html: '<title>hidden-title</title><p>新数据</p>',
    })
    const request = await view.prepareIngest({ id, revision, fields: ['body'] })
    await view.submit(request)
    const map = await worker.run(request.operationId)
    assert.equal(map.status, 'committed')
    const { raw } = await view.result(map.operationId)
    await writeFile(product, raw, { flag: 'wx' })
    const { document } = parseUmFile(raw)
    const selected = document.root.children[0]
    selected.text = '保留的新笔记'
    const plan = await view.preview({ key: 'output', title: 'note', expectedRevision: '',
      nodeId: selected.id, raw: serializeUmFile(document, { format: 'json' }) })
    await view.submit(plan)
    const note = await worker.run(plan.operationId)
    assert.equal(note.status, 'unknown')
    return { map, note }
  }
  const { map, note } = saved
  assert.deepEqual(await view.status(map.operationId), map)
  const content = await readFile(product)
  assert.deepEqual(openUnique({ target: 'um', content }).values, [['text', '新数据']])
  assert.doesNotMatch(content.toString(), /hidden-|example.invalid/)
  assert.equal((await view.result(map.operationId)).raw, content.toString())
  assert.deepEqual(await view.status(note.operationId), note)
  const receipt = await worker.reconcile(note.operationId)
  assert.equal(receipt.status, 'committed')
  assert.deepEqual(await worker.run(note.operationId), receipt)
  const [hit] = index.search(actor, { query: '保留的新笔记' })
  assert.equal(receipt.receiptId, hit.id)
  assert.equal(receipt.resultRef, hit.revision)
  assert.equal(kernels.db.sqlQuery('SELECT * FROM storage_resource_receipts').length, 1)
}
