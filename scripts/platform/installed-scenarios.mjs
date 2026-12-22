import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { transferClient } from '../../deploy/activepieces/transfer-client.mjs'
import { parseUmFile,serializeUmFile } from '../../packages/unimap-engine/dist/index.js'
import { createLabTasks } from '../../packages/gateway-client/dist/index.js'

// Drive the portable runtime through its authenticated loopback API. Guests see only labels and IDs.
export async function installedScenarios({routes,allow,session,views}) {
  const required = [
    'storage.resources.ingestWeb','storage.resources.search','flow.submit.v1','flow.run.v1',
    'flow.status.v1','flow.runCell.v1','tensor.resolve.v1','lab.saveResult.v1','lab.findResult.v1',
    'book.save.v1','forms.transfer.prepareIngest','forms.transfer.preview','forms.transfer.confirm',
    'forms.transfer.cancel','forms.transfer.result','forms.transfer.ingest','forms.transfer.produce',
  ]
  for (const id of required) {
    const route=routes.find(r=>r.id===id)
    assert.ok(route,'missing operation '+id)
    await allow(route)
  }
  const connect=async entry=>{
    const credentials=await session(entry)
    return transferClient({session:credentials,rpcUrl:credentials.url})
  }
  let view=await connect('vscode')
  const worker=await connect('workflow')
  const saved=await view.call('storage.resources','ingestWeb',{url:'https://example.invalid/demo',
    html:'<title>secretTitle</title><p>alpha</p>'})
  const pick=async()=>views?views.mount('picker',saved.id,'alpha'):({id:saved.id})
  const selection=await pick()
  assert.equal(selection.id,saved.id)
  const plan=await view.prepareIngest({id:selection.id,revision:saved.revision,fields:['body']})
  assert.equal(plan.preview,'alpha')
  assert.equal((await view.submit(plan)).status,'queued')
  await views?.unmount()
  view=null
  const job=await worker.run(plan.operationId)
  assert.equal(job.status,'committed',JSON.stringify(job))
  view=await connect('vscode')
  assert.equal((await pick()).id,saved.id)
  await views?.unmount()
  const result=await view.result(job.operationId)
  assert.doesNotMatch(result.raw,/secretTitle|example.invalid/)
  const {document}=parseUmFile(result.raw)
  const node=document.root.children[0]
  assert.equal(node.text,'alpha')
  const change=views?await views.mount('editor',node.id,node.text,'updated'):({id:node.id,text:'updated'})
  assert.equal(change.id,node.id)
  node.text=change.text
  const input={raw:serializeUmFile(document,{format:'json'}),nodeId:node.id,key:'note',title:'Demo',expectedRevision:''}
  const query=()=>view.call('storage.resources','search',{query:'updated'})
  const cancel=await view.preview(input)
  await view.cancel(cancel)
  assert.deepEqual(await query(),[])
  const prod=await view.preview(input)
  assert.equal(prod.preview,'updated')
  assert.equal((await view.submit(prod)).status,'queued')
  await views?.unmount()
  view=null
  const receipt=await worker.run(prod.operationId)
  assert.equal(receipt.status,'committed',JSON.stringify(receipt))
  view=await connect('vscode')
  assert.equal((await query())[0].id,receipt.receiptId)
  if (views) {
    assert.equal((await views.mount('editor',node.id,node.text)).id,node.id)
    await views.unmount()
  }
  const code={source:'const n=6\nconsole.log(n*7)',expectedRevision:0}
  const cell=await view.call('abstract.book','save',code)
  await assert.rejects(view.call('abstract.book','save',code),{code:'CONFLICT'})
  const tasks=createLabTasks({call:({ns,method,params})=>view.call(ns,method,params)})
  const ref={...cell,projectId:'local',operationId:randomUUID()}
  assert.equal((await tasks.submit(ref)).status,'queued')
  const output=await worker.call('flow','runCell',{operationId:ref.operationId})
  assert.equal(output.status,'committed',JSON.stringify(output))
  const read=()=>tasks.result(ref)
  assert.equal((await read()).stdout,'42\n')
  return {read,raw:result.raw}
}
