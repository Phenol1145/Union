// Local-only fixture for workspaceBrowser.py. Credentials are ephemeral and
// handed to the parent test over a pipe, never recorded in the test output.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createGateway, serveGateway } from '../../../packages/unigateway/src/index.mjs'
import { createEngineHost } from '../../../packages/engine-host/dist/index.js'
import { createEngineKernels } from '../../../packages/uniengine/dist/kernels/index.js'
import { KernelDatasetStore, createTensorPlugin, tensorManifest } from '../../../packages/uniengine/dist/dataset/index.js'
import { createLabResultsPlugin, labResultsManifest } from '../../../packages/uniengine/dist/lab/index.js'
import { createFlowPlugin, flowManifest, javascriptFlow, startLabWorker } from '../../../packages/uniflowengine/src/index.mjs'

const [root, origin] = process.argv.slice(2)
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || process.stdout.isTTY) throw Error('requires isolated test harness')
mkdirSync(root)
const actor = {userId: 'fixture', workspaceId: 'ws-local-default', taskId: 'lab'}
const store = new KernelDatasetStore(createEngineKernels({vaultRoot:root, dbPath:join(root, 'data.sqlite')}))
store.save('tables', 'book', {
  id: 'book', name: 'Test cells', columns:[{id:'col',name:'code'}],
  rows:[{id:'row',cells:{col:'console.log("workbench-result", 21 * 2)'},cellTypes:{col:{kind:'code',language:'js'}}}],
})
const table = store.tensors.read('book')
const ref = table.ref(table.at(0,0).id,'pinned')
const approved = [flowManifest, tensorManifest, labResultsManifest]
const audit = []
const gateway = createGateway({approved, audit: row => audit.push(row.operationId), delegations: {
  'flow.runCell.v1':['tensor.resolve.v1', 'lab.saveResult.v1'],
  'flow.reconcile.v1':['lab.findResult.v1'],
}})
const data = createEngineHost({gateway, approved, id:'unidataengine'})
const flow = createEngineHost({gateway, approved, id:'uniflowengine'})
const authorize = p => p.tensorId === 'book' && p.elementId === ref.elementId && p.userId === actor.userId && p.taskId === actor.taskId
await data.start([
  createTensorPlugin({store, workspace:actor.workspaceId, authorize}),
  createLabResultsPlugin({store, workspace:actor.workspaceId, authorize:p => p.projectId === 'p' && authorize(p)}),
])
await flow.start([createFlowPlugin({
  dbPath:join(root, 'jobs.sqlite'), flows:{'cell.book':javascriptFlow({projectId:'p',tensorId:'book'})},
})])
for (const manifest of approved) for (const op of manifest.operations) {
  gateway.grant({...actor,id:op.id,operationId:op.id,permissions:op.permissions})
}
const worker = startLabWorker(gateway.open({...actor,entry:'workflow'}))
const server = await serveGateway({gateway,origins:[origin]})
const client = server.connect({...actor,entry:'vscode'})
console.log(JSON.stringify({url:server.url,token:client.token,elementId:ref.elementId,revision:ref.revision}))
process.stdin.once('data', async () => {
  client.close()
  worker.close()
  await server.close()
  await flow.stop()
  await data.stop()
  gateway.close()
  store.kernels.dispose()
  console.log(JSON.stringify(audit))
  process.stdin.pause()
})
