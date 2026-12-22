// Disposable CE fixture. The worker is the only caller with a workflow session.
// Neither Activepieces nor the submitter gets a gateway or adapter credential.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngineHost } from '../../packages/engine-host/dist/index.js'
import { createGateway } from '../../packages/unigateway/src/index.mjs'
import { flowManifest,createFlowPlugin } from '../../packages/uniflowengine/src/index.mjs'
import { UniGateway } from '../../packages/uniengine/dist/gateway/index.js'
import { mountThinClientNamespaces } from '../../packages/uniengine/dist/gateway/extend.js'
import { startGatewayServer } from '../../packages/uniengine/dist/gateway/server.js'
import { createAdapter } from '../../scripts/workflow/adapter.mjs'
import { openForms } from '../../scripts/workflow/forms-core.mjs'
import { createFlowTickets } from './flow-tickets.mjs'

const scope = {userId:'reviewer',workspaceId:'trial',taskId:randomUUID()}
const methods = ['ingest','produce','read','issue','find']
const permission = method => ['ingest','read','find'].includes(method) ? 'read' : 'write'
const schema = (names,required=names) => ({
  type:'object',properties:Object.fromEntries(names.map(name=>[name,{type:'string'}])),required,
})
const data = {
  schemaVersion:1,id:'union.pilot',kind:'plugin',version:'1.0.0',host:'unidataengine',
  platforms:['*'],dependencies:{},conflicts:[],
  operations:methods.map(method=>({
    id:'pilot.'+method,provider:'union.pilot',mode:'sync',entries:['workflow'],
    ns:'pilot',method,permissions:[permission(method)],contractVersion:'1.0.0',
    input:schema(['operationId','projectId',...(method==='find' ? [] : ['revision','inputRef'])]),
    output:schema(['status','receiptId','resultRef'],['status']),
  })),
}
const route = method => ({ns:'pilot',method,permissions:[permission(method)],contractVersion:'1.0.0'})

async function issues(root,resources) {
  const token = randomUUID(), secret = randomUUID()
  const gateway = await UniGateway.createDefault({
    vaultRoot:join(root,'vault'),productRoot:join(root,'products'),materialsRoot:join(root,'materials'),
    registryPath:join(root,'registry.json'),auth:{required:true,tokens:[token]},
  })
  resources.defer(()=>gateway.dispose())
  mountThinClientNamespaces(gateway)
  async function seed(method,params) {
    const response = await gateway.handle({ns:'manager',method,params,auth:{token}})
    assert(response.ok)
    return response.result
  }
  const project = await seed('projectCreate',{key:'FLOW',name:'Workflow pilot'})
  await seed('issueCreate',{projectIdOrKey:project.id,title:'Union sample'})
  const rpc = await startGatewayServer({gateway,host:'127.0.0.1',port:0,token})
  resources.defer(()=>rpc.dispose())
  const server = createServer(createAdapter({
    gatewayUrl:'http://127.0.0.1:'+rpc.port,gatewayToken:token,projectId:project.id,projectKey:project.key,
    permissions:[{token:secret,actions:['read','create'],flowId:'issue'}],
  }))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  resources.defer(()=>new Promise(resolve=>server.close(resolve)))
  async function request(action,input) {
    const response = await fetch('http://127.0.0.1:'+server.address().port+'/v1/issues/'+action,{
      method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+secret},
      body:JSON.stringify(input),signal:AbortSignal.timeout(10000),
    })
    assert(response.ok)
    return response.json()
  }
  return {projectId:project.id,request}
}

let stage = 'initialize'
async function verify() {
  await using resources = new AsyncDisposableStack()
  const root = await mkdtemp(join(tmpdir(),'flow-pilot-'))
  resources.defer(()=>rm(root,{recursive:true,force:true}))
  const manager = await issues(root,resources)
  const forms = openForms({directory:root,seed:true})
  resources.defer(()=>forms.close())
  const projects = {ingest:'terms',produce:'notes',read:manager.projectId,issue:manager.projectId}
  const flows = Object.fromEntries(Object.entries(projects).map(([method,projectId])=>[
    method,{projectId,execute:route(method),reconcile:route('find')},
  ]))
  const options = {flows,dbPath:join(root,'jobs.sqlite')}
  const approved = [flowManifest,data]
  const audit = []
  const gateway = createGateway({approved,audit:e=>audit.push(e),delegations:{
    'flow.run.v1':Object.keys(flows).map(k=>'pilot.'+k),'flow.reconcile.v1':['pilot.find'],
  }})
  resources.defer(()=>gateway.close())
  const host = createEngineHost({id:data.host,gateway,approved})
  const engine = createEngineHost({id:flowManifest.host,gateway,approved})
  const approvedInputs = new Map()
  let artifact
  let confirms = 0
  const committed = receiptId=>({status:'committed',receiptId})
  await host.start([{manifest:data,setup:()=>async({method},p,ctx)=>{
    const {operationId,projectId,revision,inputRef} = p
    assert(Object.keys(scope).every(k=>scope[k]===ctx[k]))
    if (method==='find') {
      if (projectId===manager.projectId) {
        const receipt = await manager.request('status',{operationId})
        return receipt.status==='committed' ? committed(receipt.identifier) : {status:'unknown'}
      }
      const [note] = projectId==='notes' ? forms.find({operation:operationId}) : []
      return note ? committed(note.id) : {status:'unknown'}
    }
    const input = approvedInputs.get(inputRef)
    if (projects[method]!==projectId || input?.method!==method || input.operationId!==operationId ||
        input.revision!==revision || input.expiry<=Date.now()) return {status:'rejected'}
    ctx.signal.throwIfAborted()
    const {payload} = input
    if (method==='read') {
      const result = await manager.request('read',payload)
      assert.equal(result.title,'Union sample')
      return committed(result.identifier)
    }
    if (method==='issue') {
      await manager.request('create',{operationId,targetVersion:revision,...payload})
      // Deliberately lose the acknowledgement after the real manager transaction.
      throw new Error('Simulated response loss')
    }
    if (method==='ingest') {
      artifact = forms.ingest(payload)
      return committed(artifact.sha256)
    }
    confirms++
    return committed(forms.confirm(payload).id)
  }}])
  resources.defer(()=>host.stop())
  await engine.start([createFlowPlugin(options)])
  resources.defer(()=>engine.stop())
  for (const manifest of approved) for (const op of manifest.operations) {
    gateway.grant({...scope,id:randomUUID(),operationId:op.id,permissions:op.permissions})
  }
  const worker = gateway.open({...scope,entry:'workflow'})
  const invoke = (session,method,operationId)=>session.call({ns:'flow',method,params:{operationId}})
  const {server,issue} = createFlowTickets({run:id=>invoke(worker,'run',id)})
  server.listen(8787,'0.0.0.0')
  await once(server,'listening')
  resources.defer(()=>new Promise(resolve=>server.close(resolve)))
  async function deliver(flowId,operationId,expected='committed') {
    stage = 'webhook.' + flowId
    const id = process.env[flowId.toUpperCase()+'_FLOW']
    assert(id)
    const response = await fetch('http://activepieces/api/v1/webhooks/'+encodeURIComponent(id)+'/sync',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(issue(flowId,operationId)),
      redirect:'error',signal:AbortSignal.timeout(120_000),
    })
    assert.equal(response.status,200)
    assert.deepEqual(await response.json(),{status:expected})
    const fresh = gateway.open({...scope,entry:'vscode'})
    const result = await invoke(fresh,'status',operationId)
    fresh.close()
    assert.equal(result.status,expected)
    console.log('FLOW PASS '+flowId)
    return result
  }
  async function submit(method,revision,payload,operationId=randomUUID(),expected) {
    stage = 'submit.'+method
    const inputRef = randomUUID()
    approvedInputs.set(inputRef,{operationId,method,revision,payload,expiry:Date.now()+120000})
    const view = gateway.open({...scope,entry:'vscode'})
    const params = {operationId,flowId:method,projectId:projects[method],revision,inputRef}
    const job = await view.call({ns:'flow',method:'submit',params})
    assert.equal(job.status,'queued')
    view.close()
    return deliver(method,operationId,expected)
  }

  const [{id,version}] = forms.search('光合')
  const map = await submit('ingest',version,{id,version})
  assert.equal(map.receiptId,artifact.sha256)
  assert.equal(artifact.text,'光合作用')
  assert.doesNotMatch(artifact.raw,/细胞呼吸|隐藏备注/)
  const operation = randomUUID()
  const [{id:nodeId}] = forms.nodes(artifact.raw)
  const plan = forms.preview({operation,raw:artifact.raw,nodeId,target:'notes'})
  const note = await submit('produce',plan.version,plan,operation)
  assert.equal(note.receiptId,forms.find({operation})[0].id)
  await engine.reload(createFlowPlugin(options))
  assert.deepEqual(await deliver('produce',operation),note)
  assert.equal(confirms,1)
  assert.equal(forms.lookup('').length,1)
  assert.equal((await submit('read','seed',{identifier:'FLOW-1'})).receiptId,'FLOW-1')
  const {targetVersion} = await manager.request('target',{})
  const job = await submit('issue',targetVersion,{title:'PRIVATE_ANNOTATION',inputVersion:'a'.repeat(64)},
    randomUUID(),'unknown')
  stage = 'reconcile'
  await engine.reload(createFlowPlugin(options))
  const found = await invoke(worker,'reconcile',job.operationId)
  assert.equal(found.receiptId,'FLOW-2')
  assert.equal(found.status,'committed')
  assert.doesNotMatch(JSON.stringify(audit),/光合作用|PRIVATE_ANNOTATION/)
  console.log('FLOW PASS reconcile')
}

try {
  await verify()
  console.log('FLOW PASS complete')
} catch (error) {
  console.log('FLOW FAIL '+stage)
  if (/^[A-Z_]+$/.test(error?.code)) console.log('FLOW FAIL '+error.code)
  process.exitCode = 1
}
