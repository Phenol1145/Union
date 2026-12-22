// This executable belongs only to the isolated CE checks. Every resource is synthetic.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createEngineHost } from '../../packages/engine-host/dist/index.js'
import { createGateway } from '../../packages/unigateway/src/router.mjs'
import { flowManifest, createFlowPlugin } from '../../packages/uniflowengine/src/index.mjs'
import { createEngineKernels } from '../../packages/uniengine/dist/kernels/index.js'
import { KernelDatasetStore } from '../../packages/uniengine/dist/dataset/store.js'
import { ResourceIndex } from '../../packages/uniengine/dist/storage/resourceIndex.js'
import { storageManifest, createStoragePlugin } from '../../packages/uniengine/dist/storage/resourcePlugin.js'
import { transferManifest, transferFlows, transferDelegations,
  createTransferPlugin } from '../../packages/uniengine/dist/abstract/transfer/index.js'
import { openUnique } from '../../packages/uniengine/dist/abstract/unique/index.js'
import { createMindMapDocument, createMindMapNode, parseUmFile, serializeUmFile } from '../../packages/unimap-engine/dist/index.js'
import { createFlowTickets } from './flow-tickets.mjs'
import { transferClient } from './transfer-client.mjs'

const actor = { userId: 'demo', workspaceId: 'trial', taskId: randomUUID() }
const hidden = /隐藏备注|细胞呼吸|UNSELECTED_SIBLING|example.invalid|source\.sqlite/
let stage = 'startup'

async function verify(root) {
  await using resources = new AsyncDisposableStack()
  const approved = [transferManifest, storageManifest, flowManifest]
  const audit = []
  const gateway = createGateway({ approved, delegations: transferDelegations, audit: e => audit.push(e) })
  resources.defer(() => gateway.close())
  const data = createEngineHost({ id: 'unidataengine', approved, gateway })
  const flow = createEngineHost({ id: 'uniflowengine', approved, gateway })
  let kernels, dropReply = false
  async function stop() {
    await flow.stop()
    await data.stop()
    kernels?.dispose()
  }
  resources.defer(stop)
  async function start() {
    kernels = createEngineKernels({ vaultRoot: join(root, 'vault'), dbPath: join(root, 'source.sqlite') })
    const store = new KernelDatasetStore(kernels)
    const workspace = actor.workspaceId
    const authorize = request => Object.keys(actor).every(k => request[k] === actor[k])
    const index = new ResourceIndex({ db: kernels.db, workspace, authorize })
    const plugin = createTransferPlugin({ store, index, workspace, authorize })
    await data.start([createStoragePlugin(index), { ...plugin, setup(api) {
      const handle = plugin.setup(api)
      return async (op, params, context) => {
        const result = await handle(op, params, context)
        if (dropReply && op.method === 'produce' && result.status === 'committed') {
          dropReply = false
          throw Error('Simulated response loss after commit')
        }
        return result
      }
    } }])
    await flow.start([createFlowPlugin({ dbPath: join(root, 'tasks.sqlite'), flows: transferFlows })])
  }
  await start()
  for (const op of approved.flatMap(m => m.operations)) {
    if (op.ns === 'storage.resources' && !['search', 'ingestWeb'].includes(op.method)) continue
    gateway.grant({ ...actor, id: randomUUID(), operationId: op.id, permissions: op.permissions })
  }
  const connect = entry => transferClient({ session: gateway.open({ ...actor, entry }) })
  const worker = connect('workflow')
  const { server, issue } = createFlowTickets({ run: id => worker.run(id) })
  server.listen(8787, '0.0.0.0')
  await once(server, 'listening')
  resources.defer(() => new Promise(resolve => server.close(resolve)))

  async function deliver({ flowId, operationId }, expected) {
    stage = flowId + '.' + expected
    const id = process.env[flowId.toUpperCase() + '_FLOW']
    assert.ok(id)
    const response = await fetch('http://activepieces/api/v1/webhooks/' + encodeURIComponent(id) + '/sync', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(issue(flowId, operationId)), redirect: 'error', signal: AbortSignal.timeout(120_000),
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { status: expected })
    const view = connect('vscode')
    const job = await view.status(operationId)
    assert.equal(job.status, expected)
    view.close()
    console.log('FLOW PASS ' + stage + '.' + job.jobId.slice(0, 8))
    return job
  }

  const view = connect('vscode')
  const source = await view.call('storage.resources', 'ingestWeb', {
    url: 'https://example.invalid/page',
    html: '<title>隐藏备注</title><p>光合作用</p><aside hidden>细胞呼吸</aside>',
  })
  const [{ id, revision }] = await view.call('storage.resources', 'search', { query: '光合作用' })
  assert.equal(id, source.id)
  const plan = await view.prepareIngest({ id, revision, fields: ['body'] })
  assert.equal(plan.preview, '光合作用')
  assert.equal((await view.submit(plan)).status, 'queued')
  view.close()
  const map = await deliver(plan, 'committed')
  const reader = connect('vscode')
  const artifact = await reader.result(map.operationId)
  assert.equal(artifact.receiptId, map.receiptId)
  assert.doesNotMatch(artifact.raw, hidden)
  await writeFile(join(root, 'sample.um'), artifact.raw)
  const { document } = parseUmFile(artifact.raw)
  const node = document.root.children[0]
  assert.equal(node.text, '光合作用')
  node.text = '改写'
  const input = { nodeId: node.id, raw: serializeUmFile(document, { format: 'json' }),
    key: 'notes', title: 'Independent note', expectedRevision: '' }
  const changes = () => kernels.db.sqlQuery('SELECT total_changes() AS n')[0].n
  const before = changes()
  const cancelled = await reader.preview(input)
  assert.equal((await reader.cancel(cancelled)).status, 'cancelled')
  assert.equal(changes(), before)
  console.log('FLOW PASS cancel.zero-writes')

  const edited = await reader.preview(input)
  const stale = await reader.preview(input)
  assert.equal(edited.preview, '改写')
  await reader.submit(edited)
  await reader.submit(stale)
  reader.close()
  const note = await deliver(edited, 'committed')
  await stop()
  await start()
  assert.deepEqual(await deliver(edited, 'committed'), note)
  await deliver(stale, 'rejected')
  const fresh = connect('vscode')
  assert.equal((await fresh.result(stale.operationId)).reason, 'CONFLICT')
  const [hit] = await fresh.call('storage.resources', 'search', { query: '改写' })
  assert.equal(hit.id, note.receiptId)
  assert.equal(hit.revision, '1')
  const old = createMindMapDocument({ root: createMindMapNode({ text: 'Independent note',
    children: [createMindMapNode({ text: 'UNSELECTED_SIBLING' })] }) })
  const foreign = await fresh.preview({ ...input, key: 'legacy', nodeId: old.root.id,
    raw: serializeUmFile(old, { format: 'json', app: 'OneLook' }) })
  await fresh.submit(foreign)
  fresh.close()
  dropReply = true
  await deliver(foreign, 'unknown')
  await stop()
  await start()
  stage = 'reconcile'
  const receipt = await worker.reconcile(foreign.operationId)
  assert.equal(receipt.status, 'committed')
  const last = connect('vscode')
  const search = query => last.call('storage.resources', 'search', { query })
  assert.equal((await search('UNSELECTED_SIBLING')).length, 0)
  assert.ok((await search('Independent note')).some(r => r.id === receipt.receiptId))
  assert.equal(kernels.db.sqlQuery('SELECT * FROM storage_resource_receipts').length, 2)
  assert.equal(kernels.db.sqlQuery("SELECT * FROM storage_resource_snapshots WHERE kind='note'").length, 2)
  assert.doesNotMatch(JSON.stringify(audit), /隐藏备注|光合作用|改写|Independent note|UNSELECTED_SIBLING/)
  console.log('FLOW PASS reconcile.committed.' + receipt.jobId.slice(0, 8))
}

const root = await mkdtemp(join(tmpdir(), 'union-transfer-'))
try {
  await mkdir(join(root, 'vault'))
  await writeFile(join(root, 'vault', 'neighbor.txt'), 'UNSELECTED_SIBLING')
  await verify(root)
  stage = 'offline'
  await rename(join(root, 'source.sqlite'), join(root, 'moved.sqlite'))
  await rename(join(root, 'vault'), join(root, 'moved-vault'))
  const content = await readFile(join(root, 'sample.um'))
  assert.deepEqual(openUnique({ target: 'um', content }).values, [['text', '光合作用']])
  assert.doesNotMatch(content.toString(), hidden)
  console.log('FLOW PASS offline')
  console.log('FLOW PASS complete')
} catch (error) {
  console.log('FLOW FAIL ' + stage)
  if (/^[A-Z_]+$/.test(error?.code)) console.log('FLOW FAIL ' + error.code)
  process.exitCode = 1
} finally {
  await rm(root, { recursive: true, force: true })
}
