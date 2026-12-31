import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startUniDataEngineServer } from '../dist/gateway/server.js'
import { validateAgentDataset } from '../dist/dataset/agentPatch.js'

const key = () => randomBytes(32).toString('hex')
const digest = (text:string) => createHash('sha256').update(text).digest('hex')
const ref = { category:'tables', id:'research' }
const data = {id:ref.id, name:'Notebook', columns:[{id:'c',name:'Result'}], rows:[{id:'r', cells:{c:'before'}}]}
const operations = [{op:'setCell',rowId:'r',columnId:'c',value:'after'}]

async function open(t:TestContext) {
  const dir = mkdtempSync(join(tmpdir(),'union-collab-'))
  const root = join(dir,'vault')
  const file = join(dir,'agents.json')
  const owner=key(), writer=key(), reviewer=key(), reader=key()
  const start = () => startUniDataEngineServer({isolated:true,vaultRoot:root, registryPath:join(dir,'registry.json'),
    port:0, token:owner, agentGrantsFile:file})
  let live=await start()
  t.after(async()=>{await live.dispose();await live.gateway.dispose();rmSync(dir,{recursive:true,force:true})})
  const store=live.gateway.services.datasetStore!
  const manager=live.gateway.services.manager!.store
  manager.createProject({key:'LAB',name:'Experiments'})
  const issue=manager.createIssue({projectIdOrKey:'LAB',title:'Check data'})
  const admin=async(method:string, params:object={})=>{
    const r=await live.gateway.handle({ns:'manager.agents',method,params})
    if (!r.ok) throw Object.assign(new Error(r.error?.message),{code:r.error?.code})
    return r.result as any
  }
  const type={model:'demo',hardwareOwner:'lab',softwareOwner:'runner'}
  const {typeId}=await admin('registerType',type)
  for(const id of ['writer','reader','reviewer']) await admin('registerInstance',{typeId,id})
  await admin('assign',{id:'writer',issueId:issue.id,role:'implementer'})
  const grants = {version:1, vaultRoot:root, agents:[
    {id:'writer',sha256:digest(writer),grants:[{...ref,allow:['read','create','replace','setCell','audit'],taskIds:[issue.id]}]},
    {id:'reviewer',sha256:digest(reviewer),grants:[{...ref,allow:['read','setCell']}]},
    {id:'reader',sha256:digest(reader),grants:[{...ref,allow:['read']}]},
  ]}
  const publish = () => writeFileSync(file,JSON.stringify(grants),{mode:0o600})
  publish()
  async function rpc(token:string, method:string, params:object=ref, ns='agentDataset') {
    const res=await fetch('http://127.0.0.1:'+live.port+'/rpc',{method:'POST',headers:{
      'content-type':'application/json',...(token?{'X-Union-Agent-Token':token}:{})},
      body:JSON.stringify({id:'probe',client:'writer',ns,method,params})})
    return await res.json() as any
  }
  const restart=async()=>{await live.dispose(); await live.gateway.dispose();live=await start()}
  return {store,manager,issue,writer,reader,reviewer,grants,rpc,publish,restart,root,file,admin,typeId,type}
}

test('registry separates model from instance, follows the issue graph and blocks self-review',async t=>{
  const {admin,type,typeId,reader,writer,rpc,manager,issue,restart}=await open(t)
  assert.equal((await admin('registerType',type)).typeId,typeId)
  const all=await admin('list')
  assert.equal(all.types[0].typeId,typeId)
  assert.equal(all.instances.length,3)
  const other=await admin('registerType',{...type,softwareOwner:'other'})
  assert.notEqual(typeId,other.typeId)
  await assert.rejects(admin('registerInstance',{typeId:other.typeId,id:'writer'}))
  const identity=(await rpc(writer,'whoami',{})).result
  assert.equal(identity.id,'writer')
  assert.deepEqual(identity.type,type)
  assert.equal(identity.status,'active')
  assert.ok(identity.createdAt>0 && identity.createdAt<=Date.now())
  assert.equal(identity.assignments[0].role,'implementer')
  assert.ok(!JSON.stringify(identity).includes('sha256'))
  assert.equal((await rpc(reader,'whoami',{id:'writer'})).result.id,'reader')
  const child=manager.createIssue({projectIdOrKey:'LAB',title:'Child',parentIssueId:issue.id})
  await admin('assign',{id:'reader',issueId:child.id,role:'reviewer'})
  await assert.rejects(admin('assign',{id:'writer',issueId:issue.id,role:'reviewer'}))
  const graph=()=>admin('graph',{issueId:issue.id})
  validateAgentDataset('graphs',issue.id,await graph())
  assert.ok((await graph()).edges.some((e:any)=>e.label==='CONTAINS' && e.target===child.pointerId))
  manager.updateIssue({idOrIdentifier:child.id,parentIssueId:null})
  assert.ok(!(await graph()).nodes.some((e:any)=>e.id===child.pointerId))
  await admin('setStatus',{id:'writer',status:'paused'})
  assert.equal((await rpc(writer,'list',{category:'tables'})).error.code,'FORBIDDEN')
  await admin('setStatus',{id:'writer',status:'active'})
  await restart()
  assert.deepEqual((await rpc(writer,'whoami',{})).result,identity)
  await admin('setStatus',{id:'writer',status:'retired'})
  await assert.rejects(admin('setStatus',{id:'writer',status:'active'}))
  await assert.rejects(admin('registerInstance',{typeId,id:'writer'}))
})

test('patch preserves an existing canonical mirror path without authorizing client paths',async t=>{
  const {store,writer,rpc}=await open(t)
  const legacy={...data,filePath:'UniMaterials/tables/research.ustd'}
  store.save('tables',ref.id,legacy)
  assert.equal((await rpc(writer,'save',{...ref,data:legacy,expectedRevision:1})).error.code,'INVALID_PARAMS')
  assert.equal((await rpc(writer,'patch',{...ref,operations,expectedRevision:1})).ok,true)
  const current=(await rpc(writer,'read')).result
  assert.equal(current.data.filePath,legacy.filePath)
  assert.equal(current.data.rows[0].cells.c,'after')
  store.save('tables',ref.id,{...legacy,filePath:'UniMaterials/tables/other.ustd'})
  const foreign=(await rpc(writer,'read')).result
  assert.equal((await rpc(writer,'patch',{...ref,operations,expectedRevision:foreign.revision})).error.code,'INVALID_PARAMS')
})

test('per-vault credentials are checked for each call, even after configuration changes',async t=>{
  const {rpc,writer,reader,reviewer,store,publish,grants,file} = await open(t)
  store.save('tables','research',data)
  store.save('tables','private',{...data,id:'private'})
  for (const token of ['',key()]) assert.equal((await rpc(token,'read')).error.code,'UNAUTHORIZED')
  assert.equal((await rpc(reader,'save',{...ref,data,expectedRevision:1},'dataset')).ok,false)
  assert.equal((await rpc(reader,'read',{...ref,id:'private'})).error.code,'FORBIDDEN')
  assert.equal((await rpc(reader,'read',{...ref,id:'../research'})).ok,false)
  assert.equal((await rpc(reader,'audit')).error.code,'FORBIDDEN')
  assert.equal((await rpc(reader,'patch',{...ref,operations,expectedRevision:1})).error.code,'FORBIDDEN')
  assert.equal((await rpc(reviewer,'save',{...ref,data,expectedRevision:1})).error.code,'FORBIDDEN')
  const list=await rpc(reader,'list',{category:'tables'})
  assert.deepEqual(list.result.items.map((r:any)=>r.id),[ref.id])
  assert.ok(!('data' in list.result.items[0]))
  assert.equal((await rpc(writer,'read')).result.revision,1)
  grants.agents.pop();publish()
  assert.equal((await rpc(reader,'read')).error.code,'UNAUTHORIZED')
  grants.vaultRoot+='-other';publish()
  assert.equal((await rpc(writer,'read')).ok,false)
  writeFileSync(file,'{')
  assert.equal((await rpc(writer,'read')).ok,false)
})

test('competing MCP writes share revisions with local edits, never overwrite a newer mirror or resurrect deleted data',async t=>{
  const {rpc,writer,reader,reviewer,store,restart,root}=await open(t)
  assert.equal((await rpc(writer,'save',{...ref,data})).error.code,'INVALID_PARAMS')
  const created=(await rpc(writer,'save',{...ref,data,expectedRevision:0})).result
  assert.equal(created.revision,1)
  const updates=await Promise.all([writer,reviewer].map(actor=>rpc(actor,'patch',{...ref,operations,expectedRevision:1})))
  assert.equal(updates.filter(x=>x.ok).length,1)
  const failed=updates.find(x=>!x.ok)
  assert.equal(failed.error.code,'CONFLICT')
  assert.equal(failed.error.details.currentRevision,2)
  const read=(await rpc(reader,'read')).result
  assert.equal(read.pointerId,created.pointerId)
  assert.equal(read.data.rows[0].cells.c,'after')
  assert.equal((await rpc(writer,'save',{...ref,data,expectedRevision:1})).error.code,'CONFLICT')
  const file=join(root,'UniMaterials/tables/research.ustd')
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).data,read.data)
  store.save('tables','research',data)
  assert.equal((await rpc(writer,'save',{...ref,data,expectedRevision:2})).error.details.currentRevision,3)
  store.delete('tables','research')
  assert.equal((await rpc(writer,'save',{...ref,data,expectedRevision:0})).error.code,'CONFLICT')
  store.save('tables','research',data)
  await restart()
  assert.equal((await rpc(reader,'read')).result.revision,5)
  const changes=(await rpc(reader,'changes',{...ref,after:0,limit:2})).result
  assert.deepEqual(changes.events.map((x:any)=>x.revision),[1,2])
  const next=(await rpc(reader,'changes',{...ref,after:changes.cursor})).result
  assert.deepEqual(next.events.map((x:any)=>x.revision),[3,4,5])
  const history=(await rpc(writer,'audit')).result.events
  assert.ok(history.some((e:any)=>e.outcome==='CONFLICT'))
  assert.ok(!JSON.stringify(history).includes('"cells"'))
  assert.ok(!JSON.stringify(history).includes(writer))
})

test('task receipts, pointer edge, patch and mirror commit together, with no side effects on conflict',async t=>{
  const {rpc,writer,reader,reviewer,store,manager,issue,root,admin}=await open(t)
  store.save('tables','research',data)
  const input={...ref,operations,expectedRevision:1,taskId:issue.id}
  assert.equal((await rpc(reviewer,'patch',input)).error.code,'FORBIDDEN')
  assert.equal((await rpc(writer,'patch',{...input,taskId:'elsewhere'})).ok,false)
  assert.equal((await rpc(writer,'patch',{...input,operations:[...operations,{...operations[0],rowId:'missing'}]})).ok,false)
  assert.equal(manager.listComments(issue.id).length,0)
  const applied=await rpc(writer,'patch',input)
  assert.equal(applied.ok,true,JSON.stringify(applied.error))
  assert.equal((await rpc(writer,'patch',input)).error.code,'CONFLICT')
  const comments=manager.listComments(issue.id)
  assert.equal(comments.length,1)
  assert.equal(comments[0].authorRef,'agent:writer')
  assert.ok(comments[0].bodyMd.includes(applied.result.pointerId))
  assert.ok(!comments[0].bodyMd.includes('after'))
  const graph=await admin('graph',{issueId:issue.id})
  validateAgentDataset('graphs',issue.id,graph)
  assert.ok(graph.nodes.some((n:any)=>n.id===applied.result.pointerId))
  assert.ok(graph.edges.some((edge:any)=>edge.label==='ASSIGNED_TO' && edge.role==='implementer'))
  assert.equal(store.kernels.db.sqlQuery("SELECT 1 FROM edges WHERE src_id=? AND dst_id=? AND rel_type='DERIVED_FROM'",
    [issue.pointerId,applied.result.pointerId]).length,1)
  assert.equal((await rpc(writer,'changes',ref)).result.events.at(-1).taskId,issue.id)
  assert.equal((await rpc(reader,'changes',ref)).result.events.at(-1).taskId,undefined)
  const file=join(root,'UniMaterials/tables/research.ustd')
  writeFileSync(file,'external edit')
  assert.equal((await rpc(writer,'patch',{...input,expectedRevision:2})).error.code,'CONFLICT')
  assert.equal(readFileSync(file,'utf8'),'external edit')
  assert.equal(manager.listComments(issue.id).length,1)
  assert.equal((await rpc(writer,'read')).result.revision,2)
})

test('a deferred commit failure restores the mirror, including a newly created file', async t=>{
  const {rpc,writer,store,root}=await open(t)
  const {db}=store.kernels
  const file=join(root,'UniMaterials/tables/research.ustd')
  db.sqlExec('CREATE TABLE test_commit (k TEXT REFERENCES nodes(id) DEFERRABLE INITIALLY DEFERRED)')
  db.sqlExec("CREATE TRIGGER fail_create AFTER INSERT ON datasets BEGIN INSERT INTO test_commit VALUES ('no-node'); END")
  assert.equal((await rpc(writer,'save',{...ref,data,expectedRevision:0})).ok,false)
  assert.throws(()=>readFileSync(file), {code:'ENOENT'})
  db.sqlExec('DROP TRIGGER fail_create')
  store.save(ref.category,ref.id,data)
  const original=readFileSync(file)
  db.sqlExec("CREATE TRIGGER fail_update AFTER UPDATE ON datasets BEGIN INSERT INTO test_commit VALUES ('no-node'); END")
  assert.equal((await rpc(writer,'patch',{...ref,operations,expectedRevision:1})).ok,false)
  assert.deepEqual(readFileSync(file),original)
  assert.equal((await rpc(writer,'read')).result.revision,1)
})

test('administrative registry RPCs cannot be used on a default unauthenticated listener',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'agent-registry-'))
  const server=await startUniDataEngineServer({port:0,isolated:true,vaultRoot:join(dir,'v'),registryPath:join(dir,'registry')})
  t.after(async()=>{await server.dispose();await server.gateway.dispose();rmSync(dir,{recursive:true,force:true})})
  const reply=await fetch('http://127.0.0.1:'+server.port+'/rpc',{method:'POST',
    body:JSON.stringify({ns:'manager.agents',method:'list'})})
  assert.equal(reply.status,401)
})
