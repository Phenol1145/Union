import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { GatewayRemoteClient } from '../../gateway-client/dist/index.js'
import { WebSocket } from 'ws'
import { actor, data, fixture, request } from './fixture.mjs'
import { serveGateway } from '../src/index.mjs'

async function setup(t) {
  const {gw,key}=fixture(t)
  const stateDir=await mkdtemp(join(tmpdir(),'union-discovery-'))
  const server=await serveGateway({gateway:gw,stateDir})
  const {url}=server
  const {token,close}=server.connect(actor)
  const client=new GatewayRemoteClient({serverUrl:'auto',token,discovery:{stateDir}})
  t.after(async()=>{client.dispose();await server.close();await rm(stateDir,{recursive:true,force:true})})
  return {gw,key,url,token,close,client,server,stateDir}
}
test('anonymous liveness is minimal, discovery works before engines start and credentials stay private', async t=>{
  const {gw,client,stateDir,url,token,server}=await setup(t)
  const info=await client.ping()
  assert.equal(info.serviceId,'unigateway')
  assert.equal(info.methods,0)
  assert.deepEqual(info.services.map(s=>s.id),['unigateway'])
  const meta=await readFile(join(stateDir,'instances',process.pid+'.json'),'utf8')
  assert.equal(JSON.parse(meta).serverUrl,url)
  for(const field of [token,stateDir,'workspaceRoot','vaultRoot']) {
    assert.ok(!JSON.stringify(info).includes(field))
    assert.ok(!meta.includes(field))
  }
  assert.throws(()=>server.connect({...actor,entry:'local-admin',local:true}),{code:'FORBIDDEN'})
  await assert.rejects(client.call('search','local',{q:'red'}),{code:'METHOD_NOT_FOUND'})
  gw.register(data,(_,p)=>'local:'+p.q)
  assert.equal(await client.call('search','local',{q:'red'}),'local:red')
  await assert.rejects(client.call('search','local',{q:1}),{code:'INVALID_PARAMS'})
  assert.equal((await client.ping()).methods,1)
})

test('RPC requires both token fields, rejects invalid shapes, foreign origins and user-selected providers', async t=>{
  const {url,token,gw,close}=await setup(t)
  let count=0
  gw.register(data,()=>{count++;return 'ok'})
  const rpc=(body,headers={authorization:'Bearer '+token})=>fetch(url+'/rpc',{
    method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)})
  const valid={...request(),auth:{token}}
  for(const [body,headers] of [[valid,{}],[request()], [{...valid,auth:{token:'no'}}]]) {
    const res=await rpc(body,headers)
    assert.equal(res.status,401)
    assert.equal((await res.json()).error.code,'UNAUTHORIZED')
  }
  for (const item of [[],2,null,false,'bad']) {
    assert.equal((await rpc(item)).status,400)
    assert.equal((await rpc({...valid,params:item})).status,400)
  }
  assert.equal((await rpc(valid,{authorization:'Bearer '+token,origin:'https://untrusted.invalid'})).status,403)
  const rejected=await rpc({...valid,provider:'arbitrary'})
  assert.equal(rejected.status,200)
  assert.equal((await rejected.json()).error.code,'INVALID_PARAMS')
  close()
  assert.equal((await rpc(valid)).status,401)
  assert.equal(count,0)
})

async function ws(t,url) {
  const socket=new WebSocket(url.replace('http:','ws:')+'/ws')
  t.after(()=>socket.terminate())
  await once(socket,'open')
  return socket
}
async function send(socket,body) {
  const msg=once(socket,'message',{signal:AbortSignal.timeout(3000)})
  socket.send(JSON.stringify(body))
  return JSON.parse((await msg)[0])
}
test('WS must authenticate and subscribe; reconnect replaces the stream; switching scope invalidates it', async t=>{
  const {url,token,gw,client,close}=await setup(t)
  gw.register(data,(_op,p,ctx)=>{ctx.publish({type:'progress',pct:50});return 'ok'})
  const first=await ws(t,url)
  const invalid=once(first,'close')
  first.send(JSON.stringify({type:'subscribe',token:'bad',operationId:data.operations[0].id}))
  assert.equal((await invalid)[0],1008)
  const bind={type:'subscribe',token,operationId:data.operations[0].id}
  const a=await ws(t,url)
  assert.equal((await send(a,bind)).type,'subscribed')
  const b=await ws(t,url)
  const disconnected=once(a,'close')
  assert.equal((await send(b,bind)).type,'subscribed')
  await disconnected
  const event=once(b,'message',{signal:AbortSignal.timeout(3000)})
  await client.call('search','local',{q:'x'})
  assert.equal(JSON.parse((await event)[0]).event.pct,50)
  const end=once(b,'close')
  close()
  await end
})

test('GatewayRemoteClient subscribes with a session token only for the selected operation',async t=>{
  const {gw,token,url}=await setup(t)
  const events=[]
  const client=new GatewayRemoteClient({serverUrl:url,token,eventOperationId:data.operations[0].id})
  t.after(()=>client.dispose())
  gw.register(data,(_op,p,ctx)=>{ctx.publish({revision:17});return 'ok'})
  const subscribed=Promise.withResolvers(), changed=Promise.withResolvers()
  const off=client.onEvent(e=>{
    events.push(e.type)
    if (e.type==='subscribed') subscribed.resolve()
    if (e.type==='operation') changed.resolve(e)
  })
  await Promise.race([subscribed.promise,once(AbortSignal.timeout(1200),'abort').then(()=>assert.fail('subscription missing'))])
  await client.call('search','local',{q:'x'})
  const message=await changed.promise
  off()
  assert.deepEqual(events,['subscribed','operation'])
  assert.deepEqual(message,{type:'operation',operationId:'search.local.v1',event:{revision:17}})
})
