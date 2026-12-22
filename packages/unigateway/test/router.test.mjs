import assert from 'node:assert/strict'
import test from 'node:test'
import { actor, data, flow, fixture, grant, request } from './fixture.mjs'

test('no providers at startup, one namespace maps to two distinct hosts, stale disposers are harmless', async t => {
  const {gw,session,audit}=fixture(t)
  assert.equal(gw.operations().length,0)
  await assert.rejects(session.call(request()),{code:'METHOD_NOT_FOUND'})
  const remove=gw.register(data, (op,p,ctx) => {
    assert.equal(ctx.userId,'a')
    assert.equal(ctx.workspaceId,'work')
    assert.equal(ctx.taskId,'task')
    assert.equal(ctx.auth,undefined)
    return 'cached'
  })
  gw.register(flow,()=> 'fetched')
  assert.throws(()=>gw.register(flow,()=>''),{code:'CONFLICT'})
  assert.throws(()=>gw.register({...data,version:'2.0.0'},()=>''),{code:'FORBIDDEN'})
  assert.equal(await session.call({...request(),traceId:'call-1', auth:{token:'secret'}}),'cached')
  assert.equal(await session.call(request('web')),'fetched')
  for (const extra of [{target:'https://example.invalid'},{provider:flow.id},{userId:'b'},{workspaceId:'other'}])
    await assert.rejects(session.call({...request(), ...extra}),{code:'INVALID_PARAMS'})
  await assert.rejects(session.call({...request(),contractVersion:'2.0.0'}),{code:'CONFLICT'})
  assert.ok(audit.some(e=>e.traceId==='call-1' && e.provider===data.id))
  assert.doesNotMatch(JSON.stringify(audit),/secret|sensitive input/)
  remove()
  await assert.rejects(session.call(request()),{code:'METHOD_NOT_FOUND'})
  gw.register(data,()=> 'new')
  remove()
  assert.equal(await session.call(request()),'new')
})

test('trusted delegation is explicit, narrowed to the caller, bounded, and retains the same trace', async t => {
  const id=data.operations[0].id, from=flow.operations[0].id
  const {gw,session,audit}=fixture(t,{delegations:{[from]:[id],[id]:[from]}})
  const remove=gw.register(data,(_op,p,ctx)=>ctx.userId + '/' + ctx.workspaceId)
  let pass=['read']
  gw.register(flow,(_op,p,ctx)=>ctx.call(request(),pass))
  assert.equal(await session.call(request('web')), 'a/work')
  assert.equal(audit.length,2)
  assert.equal(audit[0].traceId,audit[1].traceId)
  pass=['write']
  await assert.rejects(session.call(request('web')),{code:'FORBIDDEN'})
  pass=['read']
  remove()
  gw.register(data,(_op,p,ctx)=>ctx.call(request('web'),['read']))
  await assert.rejects(session.call(request('web')),{code:'CONFLICT'})
  await assert.rejects(gw.open({...actor,workspaceId:'other'}).call(request()),{code:'FORBIDDEN'})
})

test('providers cannot forward to an undeclared operation or persist a context after return', async t=>{
  const {gw,session}=fixture(t)
  gw.register(data,()=> 'cached')
  let captured
  const detach=gw.register(flow,(_op,p,ctx)=>{captured=ctx;return ctx.call(request(),['read'])})
  await assert.rejects(session.call(request('web')),{code:'FORBIDDEN'})
  detach()
  gw.register(flow,(_op,p,ctx)=>{captured=ctx;return 'ok'})
  await session.call(request('web'))
  await assert.rejects(captured.call(request(),['read']),{code:'FORBIDDEN'})
})

test('events stay scoped to subject, workspace, task and subscription, and stop at revocation', async t=>{
  const {gw,session,key}=fixture(t)
  const detach=gw.register(data,(_op,p,ctx)=>{ctx.publish({type:'changed',revision:2});return 'ok'})
  const messages=[],others=[]
  const id=data.operations[0].id
  for (const diff of [{workspaceId:'other'},{userId:'b'},{taskId:'other'}]) {
    const who={...actor,...diff}
    grant(gw,who)
    gw.open(who).subscribe(id,e=>others.push(e))
  }
  const off=session.subscribe(id,e=>messages.push(e))
  session.subscribe(id,e=>messages.push(e))
  off()
  await session.call(request())
  assert.equal(messages.length,1)
  assert.deepEqual(others,[])
  assert.deepEqual(messages[0].event,{type:'changed',revision:2})
  gw.revoke(key)
  await assert.rejects(session.call(request()),{code:'FORBIDDEN'})
  grant(gw)
  await session.call(request())
  assert.equal(messages.length,1)
  session.subscribe(id,e=>messages.push(e))
  detach()
  gw.register(data,(_op,p,ctx)=>{ctx.publish({type:'changed'});return 'ok'})
  await session.call(request())
  assert.equal(messages.length,1)
  session.close()
  await assert.rejects(session.call(request()),{code:'UNAUTHORIZED'})
})

test('a revoked in-flight operation cannot publish or return its late response', async t=>{
  const {gw,session,key}=fixture(t)
  const {promise,resolve}=Promise.withResolvers()
  let signal
  gw.register(data,async (_op,p,ctx)=>{signal=ctx.signal;await promise;ctx.publish({type:'late'});return 'late'})
  const pending=session.call(request())
  gw.revoke(key)
  resolve()
  await assert.rejects(pending,{code:'FORBIDDEN'})
  assert.ok(signal.aborted)
})

test('a handler error cannot expose credentials through the wire or audit metadata', async t=>{
  const {gw,session,audit}=fixture(t)
  gw.register(data,()=>{throw Error('private response')})
  await assert.rejects(session.call({...request(),traceId:'invalid secret data'}),error=>{
    assert.equal(error.code,'INTERNAL')
    assert.doesNotMatch(error.message,/private response/)
    return true
  })
  assert.doesNotMatch(JSON.stringify(audit),/private response|secret/)
})

test('delegation-only operations cannot be called or subscribed to by a business session', async t => {
  const id = data.operations[0].id
  const { gw, session } = fixture(t, { delegatedOnly:[id], delegations:{ [flow.operations[0].id]:[id] } })
  gw.register(data, () => 'internal')
  gw.register(flow, (_op,_p,ctx) => ctx.call(request(), ['read']))
  await assert.rejects(session.call(request()), {code:'FORBIDDEN'})
  assert.throws(() => session.subscribe(id, () => {}), {code:'FORBIDDEN'})
  assert.equal(await session.call(request('web')), 'internal')
})

test('revoking a completed delegated read aborts the parent before a later publication or write', async t => {
  const id = data.operations[0].id
  const { gw, session, key } = fixture(t, { delegations:{ [flow.operations[0].id]:[id] } })
  const loaded = Promise.withResolvers(), resume = Promise.withResolvers()
  const events = []
  gw.register(data, () => 'internal')
  gw.register(flow, async (_op,_p,ctx) => {
    const value = await ctx.call(request(), ['read'])
    loaded.resolve(ctx.signal)
    await resume.promise
    ctx.publish({value})
    return value
  })
  session.subscribe(flow.operations[0].id, event => events.push(event))
  const response = session.call(request('web'))
  const signal = await loaded.promise
  gw.revoke(key)
  grant(gw)
  resume.resolve()
  await assert.rejects(response, {code:'FORBIDDEN'})
  assert.ok(signal.aborted)
  assert.deepEqual(events, [])
})

test('trusted trace callback correlates nested operations and revocation without widening business audit', async t=>{
  const links=[]
  const from=flow.operations[0].id, to=data.operations[0].id
  const {gw,session,audit,key}=fixture(t,{
    delegations:{[from]:[to]},
    onTrace(row){ links.push(row); throw Error('telemetry is independent') },
  })
  const held = Promise.withResolvers()
  let suspend=false
  gw.register(data,async ()=>{if(suspend) await held.promise;return 'internal'})
  gw.register(flow,(_op,_p,ctx)=>ctx.call(request(),['read']))
  const req={...request('web'),traceId:'external-reference',auth:{token:'secret'}}
  assert.equal(await session.call(req),'internal')
  suspend=true
  const pending=session.call(req)
  gw.revoke(key)
  held.resolve()
  await assert.rejects(pending,{code:'FORBIDDEN'})
  assert.deepEqual(links.map(r=>[r.operationId,r.code]),[[to,'OK'],[from,'OK'],[to,'FORBIDDEN'],[from,'FORBIDDEN']])
  assert.equal(links[0].chainId,links[1].chainId)
  assert.notEqual(links[1].chainId,links[2].chainId)
  assert.equal(links[2].chainId,links[3].chainId)
  for(const row of links) {
    assert.equal(row.userId,actor.userId)
    assert.equal(row.workspaceId,actor.workspaceId)
    assert.equal(row.taskId,actor.taskId)
    assert.equal(row.traceId,req.traceId)
    assert.doesNotMatch(JSON.stringify(row),/internal|secret|sensitive input/)
  }
  for (const row of audit) assert.deepEqual(Object.keys(row).sort(),['code','operationId','provider','traceId'])
})
