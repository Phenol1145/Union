import assert from 'node:assert/strict'
import { readFileSync, statSync, existsSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'
import { createManagement, requestConsole, startConsole } from '@uni/gateway-console'
import { data, deployment, environment } from './fixture.mjs'

const scope = {userId:'private-ada',workspaceId:'/private/workspace',taskId:'private-job'}
const caller = {...scope,entry:'workflow'}
const grant = {...scope,id:'approved',operationId:'edit.v1',permissions:['read']}
const ask = {ns:'demo',method:'edit',params:{},traceId:'private-correlation'}
const localFile = stateDir=>join(stateDir,'trace','recent.json')

test('protected associations are bounded, persisted before response and checked by exact caller and task after restart',async t=>{
  const {stateDir,config}=environment(t)
  config.grants=[grant]
  const open=()=>createManagement({stateDir,config})
  const app=await open()
  const session=app.gateway.open(caller)
  app.gateway.register(deployment(data).approved[0],()=> 'private-output')
  await session.call({...ask,traceId:'expired'})
  for(let i=0;i<256;i++) await session.call({...ask,auth:{token:'private-token'}})
  const file=localFile(stateDir)
  assert(existsSync(file))
  assert.equal(statSync(file).mode & 0o077,0)
  assert.equal(statSync(join(stateDir,'trace')).mode & 0o077,0)
  assert.doesNotMatch(readFileSync(file,'utf8'),/private|token|workspace|https?:|correlation/)
  assert.doesNotMatch(JSON.stringify(await app.execute('logs')),/private|chainId|edit.v1/)
  await app.close()
  const next=await open()
  t.after(()=>next.close())
  const rows=next.trace(scope)
  assert.equal(rows.length,256)
  assert.equal(new Set(rows.map(row=>row.chainId)).size,256)
  assert.deepEqual(Object.keys(rows[0]).sort(),['at','chainId','code','operationId'])
  assert.equal(rows[0].operationId,'edit.v1')
  assert.equal(rows[0].code,'OK')
  for(const key of Object.keys(scope)) assert.deepEqual(next.trace({...scope,[key]:'mismatch'}),[])
  assert.throws(()=>next.trace({userId:scope.userId}),{code:'INVALID_REQUEST'})
  assert.throws(()=>next.trace({...scope,extra:'private'}),{code:'INVALID_REQUEST'})
  assert.deepEqual(next.trace({...scope,traceId:'expired'}),[])
  assert.deepEqual(next.trace({...scope,traceId:ask.traceId}),rows)
  await assert.rejects(next.execute('trace',[scope]),{code:'UNKNOWN_COMMAND'})
})

test('unsafe local trace files are rejected and cannot become plain event logs',async t=>{
  const {stateDir,config}=environment(t)
  const app=await createManagement({stateDir,config})
  app.gateway.register(deployment(data).approved[0],()=> 'result')
  app.gateway.grant(grant)
  await app.gateway.open(caller).call(ask)
  await app.close()
  chmodSync(localFile(stateDir),0o644)
  await assert.rejects(createManagement({stateDir,config}),{code:'UNSAFE_STATE'})
})

test('only a local CLI using its private state can verify a trace. Browser and RPC credentials are rejected', async t=>{
  const {stateDir,config}=environment(t)
  const app=await startConsole({stateDir,config,withUi:true})
  t.after(()=>app.close())
  const run=(action,args=[])=>requestConsole(stateDir,action,args)
  const plan=await run('plan',['install',data])
  await run('apply',[plan.id])
  await run('grant',[grant])
  const client=app.connect(caller)
  const rpc=await fetch(app.rpcUrl+'/rpc',{method:'POST',headers:{authorization:'Bearer '+client.token},
    body:JSON.stringify({...ask,auth:{token:client.token}})})
  assert.equal((await rpc.json()).ok,true)
  const {origin,hash}=new URL(app.url)
  const post=(path,token,body)=>fetch(origin+path,{method:'POST',headers:{authorization:'Bearer '+token},
    body:JSON.stringify(body)})
  const {token}=await (await post('/session',hash.slice(1),{})).json()
  const request={action:'trace',args:[scope]}
  assert.equal((await post('/manage',token,request)).ok,false)
  assert.equal((await post('/manage',client.token,request)).ok,false)
  assert.equal((await fetch(app.rpcUrl+'/manage',{method:'POST',body:JSON.stringify(request)})).ok,false)
  const bin=fileURLToPath(new URL('../bin/console.mjs',import.meta.url))
  const child=spawn(process.execPath,[bin,'--state-dir',stateDir,'trace'])
  let output=''
  child.stdout.on('data',chunk=>{output+=chunk})
  child.stdin.end(JSON.stringify(scope))
  assert.equal((await once(child,'exit'))[0],0)
  assert.deepEqual(JSON.parse(output).map(row=>row.operationId),['edit.v1'])
  assert.doesNotMatch(output,/private|token|secret/)
})

test('failed storage is reported to the administrator and never retries a completed business action',async t=>{
  const {stateDir,config}=environment(t)
  const app=await createManagement({stateDir,config})
  t.after(()=>app.close())
  let executions=0
  app.gateway.register(deployment(data).approved[0],()=>{ executions++; return 'result' })
  app.gateway.grant(grant)
  const session=app.gateway.open(caller)
  await session.call(ask)
  chmodSync(localFile(stateDir),0o644)
  assert.equal(await session.call(ask),'result')
  assert.equal(executions,2)
  assert.throws(()=>app.trace(scope),{code:'TRACE_UNAVAILABLE'})
})
