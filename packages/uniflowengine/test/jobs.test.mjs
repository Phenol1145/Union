import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { createEngineHost } from '@uni/engine-host'
import { createGateway } from '../../unigateway/src/index.mjs'
import { createSupervisor } from '../../gateway-supervisor/src/index.mjs'
import { createFlowPlugin, createPlugins, flowManifest } from '../src/index.mjs'

const scope = { userId:'writer', workspaceId:'work', taskId:'task1' }
const route = (method, permission) => ({ns:'notes',method,permissions:[permission],contractVersion:'1.0.0'})
const flows = { note:{ projectId:'p1',execute:route('save','write'), reconcile:route('find','read') } }
const input = () => ({flowId:'note',operationId:randomUUID(),projectId:'p1',revision:'r1',inputRef:randomUUID()})
function fields(keys, required = keys) {
  return {type:'object',properties:Object.fromEntries(keys.map(k => [k,{type:'string'}])),required}
}
const notes = {
  schemaVersion:1,id:'synthetic.notes',kind:'plugin',version:'1.0.0',host:'unidataengine',
  platforms:['*'],dependencies:{},conflicts:[],
  operations:[flows.note.execute,flows.note.reconcile].map(op => ({
    ...op,id:'notes.' + op.method,provider:'synthetic.notes',mode:'sync',entries:['workflow'],
    input:fields(['operationId','projectId',...(op.method === 'save' ? ['revision','inputRef'] : [])]),
    output:fields(['status','receiptId','resultRef','details'],['status']),
  })),
}

async function setup(t, {timeoutMs = 5000, before, after, delegate = true} = {}) {
  const dir = mkdtempSync(join(tmpdir(),'flow-test-'))
  const dbPath = join(dir,'jobs.sqlite')
  const db = new DatabaseSync(join(dir,'data.sqlite'))
  db.exec('CREATE TABLE notes (id TEXT PRIMARY KEY, operationId TEXT UNIQUE)')
  const approved = [flowManifest,notes]
  const audit = []
  const gateway = createGateway({approved,audit:e=>audit.push(e),delegations:{
    'flow.run.v1':delegate ? ['notes.save'] : [],'flow.reconcile.v1':['notes.find'],
  }})
  const data = createEngineHost({gateway,id:notes.host,approved})
  const flow = createEngineHost({gateway,id:flowManifest.host,approved})
  const options = {dbPath,flows,timeoutMs}
  t.after(async () => {
    await flow.stop()
    await data.stop()
    gateway.close()
    db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  let writes = 0
  await data.start([{manifest:notes,setup:() => async ({method},p,ctx) => {
    assert.equal(ctx.userId,scope.userId)
    assert.equal(ctx.workspaceId,scope.workspaceId)
    assert.equal(ctx.taskId,scope.taskId)
    if (p.projectId !== 'p1') return {status:'rejected'}
    if (method === 'save') {
      if (p.revision !== 'r1') return {status:'rejected'}
      assert.equal(ctx.idempotencyKey,p.operationId)
      writes++
      if (before) await before(ctx)
      ctx.signal.throwIfAborted()
      db.prepare('INSERT INTO notes VALUES (?,?)').run(randomUUID(),p.operationId)
      if (after) await after(ctx)
    }
    const row = db.prepare('SELECT id FROM notes WHERE operationId=?').get(p.operationId)
    return row ? {status:'committed',receiptId:row.id,resultRef:'note-' + row.id,details:'PRIVATE_BODY'} :
      {status:'unknown'}
  }}])
  await flow.start(createPlugins({options}))
  function grant(principal) {
    for (const manifest of approved) for (const op of manifest.operations) {
      gateway.grant({id:principal.userId + '.' + principal.taskId + '.' + op.id,...principal,
        operationId:op.id,permissions:op.permissions})
    }
  }
  grant(scope)
  function open(principal=scope,entry='vscode') {
    const session = gateway.open({...principal,entry})
    return {
      ...session,
      invoke:(method, p) => session.call({ns:'flow',method,params:method==='submit'?p:{operationId:p.operationId}}),
    }
  }
  const view = open()
  const worker = open(scope,'workflow')
  return {gateway,grant,open,view,worker,db,dbPath,flow,options,audit,writes:()=>writes}
}

test('a worker outlives its view, duplicate deliveries share a job and only IDs reach the audit',async t=>{
  const wait = Promise.withResolvers(), entered = Promise.withResolvers()
  const f = await setup(t,{before:()=>{entered.resolve();return wait.promise}})
  const p = input()
  const job = await f.view.invoke('submit',p)
  assert.equal(job.status,'queued')
  assert.equal(job.progress,0)
  assert.deepEqual(await f.view.invoke('submit',p),job)
  await assert.rejects(f.view.invoke('submit',{...p,inputRef:randomUUID()}),{code:'CONFLICT'})
  await assert.rejects(f.view.invoke('run',p),{code:'FORBIDDEN'})
  const pending = f.worker.invoke('run',p)
  await entered.promise
  f.view.close()
  const fresh = f.open()
  const active = await fresh.invoke('status',p)
  assert.equal(active.status,'running')
  assert.equal(active.progress,50)
  assert.deepEqual(await f.worker.invoke('run',p),active)
  wait.resolve()
  const done = await pending
  assert.equal(done.jobId,job.jobId)
  assert.equal(done.progress,100)
  assert.equal(done.status,'committed')
  assert.equal(done.receiptId,f.db.prepare('SELECT id FROM notes').get().id)
  assert.equal(done.resultRef,'note-' + done.receiptId)
  assert.deepEqual(await fresh.invoke('status',p),done)
  assert.deepEqual(await f.worker.invoke('run',p),done)
  assert.deepEqual(await fresh.invoke('cancel',p),done)
  assert.equal(f.writes(),1)
  await f.flow.stop()
  const db = new DatabaseSync(f.dbPath,{readOnly:true})
  const audit = db.prepare('SELECT * FROM flow_audit ORDER BY rowid').all()
  db.close()
  const last = audit.at(-1)
  for (const [key,value] of Object.entries({...scope,flowId:'note',operationId:p.operationId,jobId:job.jobId,
    receiptId:done.receiptId,projectId:'p1'})) assert.equal(last[key],value)
  assert(f.audit.some(e=>e.traceId===last.traceId && e.operationId==='notes.save'))
  assert.doesNotMatch(JSON.stringify([f.audit,audit,done]),new RegExp('PRIVATE_BODY|'+p.inputRef))
})

test('scope, project, version, closed input and delegation are enforced independently',async t=>{
  const f = await setup(t)
  const p = input()
  for (const [change,code] of [[{projectId:'p2'},'FORBIDDEN'],[{flowId:'oops'},'FORBIDDEN'],
    [{inputRef:'file:///private'},'INVALID_PARAMS'],[{url:'bad'},'INVALID_PARAMS']]) {
    await assert.rejects(f.view.invoke('submit',{...p,...change}),{code})
  }
  await f.view.invoke('submit',{...p,revision:'stale'})
  for (const other of [{...scope,userId:'b'},{...scope,taskId:'task2'}]) {
    f.grant(other)
    for (const method of ['status','run','cancel','reconcile']) {
      await assert.rejects(f.open(other,'workflow').invoke(method,p),{code:'FORBIDDEN'})
    }
  }
  assert.equal((await f.worker.invoke('run',p)).status,'rejected')
  assert.equal(f.writes(),0)
  const next = input()
  await f.view.invoke('submit',next)
  f.gateway.revoke('writer.task1.notes.save')
  await assert.rejects(f.worker.invoke('run',next),{code:'FORBIDDEN'})
  assert.equal(f.writes(),0)
  const isolated = await setup(t,{delegate:false})
  await isolated.view.invoke('submit',next)
  await assert.rejects(isolated.worker.invoke('run',next),{code:'FORBIDDEN'})
  assert.equal(isolated.writes(),0)
})

test('cancel before dispatch is terminal, cancellation after dispatch requires a receipt',async t=>{
  const entered = Promise.withResolvers(), stopped = Promise.withResolvers()
  const f = await setup(t,{before:ctx=>{
    entered.resolve()
    ctx.signal.addEventListener('abort',()=>stopped.resolve(),{once:true})
    return stopped.promise
  }})
  const a = input(), b = input()
  await f.view.invoke('submit',a)
  await f.view.invoke('cancel',a)
  assert.equal((await f.worker.invoke('run',a)).status,'cancelled')
  await f.view.invoke('submit',b)
  const work = f.worker.invoke('run',b)
  await entered.promise
  assert.equal((await f.open().invoke('cancel',b)).status,'unknown')
  assert.equal((await work).status,'unknown')
  await stopped.promise
  assert.equal((await f.worker.invoke('reconcile',b)).status,'unknown')
  assert.equal((await f.worker.invoke('run',b)).status,'unknown')
  assert.equal(f.writes(),1)
  assert.equal(f.db.prepare('SELECT count(*) n FROM notes').get().n,0)
})

for (const mode of ['timeout','response lost','revoked','interrupted']) {
  test(mode + ' after commit leaves an unknown outcome, never a second write',async t=>{
    const entered = Promise.withResolvers(), wait = Promise.withResolvers()
    const f = await setup(t,{timeoutMs:mode==='timeout'?40:3000,after:async()=>{
      entered.resolve()
      if (mode==='response lost') throw new Error('PRIVATE_BODY')
      await wait.promise
    }})
    const p = input()
    await f.view.invoke('submit',p)
    const work = f.worker.invoke('run',p)
    await entered.promise
    if (mode==='revoked') {
      f.gateway.revoke('writer.task1.notes.save')
      wait.resolve()
      await assert.rejects(work,{code:'FORBIDDEN'})
    } else if (mode==='interrupted') {
      f.worker.close()
      await assert.rejects(work,{code:'FORBIDDEN'})
    } else {
      assert.equal((await work).status,'unknown')
    }
    wait.resolve()
    await f.flow.reload(createFlowPlugin(f.options))
    const worker = f.open(scope,'workflow')
    assert.equal((await worker.invoke('run',p)).status,'unknown')
    const recovered = await worker.invoke('reconcile',p)
    assert.equal(recovered.status,'committed')
    assert.equal(recovered.receiptId,f.db.prepare('SELECT id FROM notes').get().id)
    await f.flow.reload(createFlowPlugin(f.options))
    assert.deepEqual(await f.view.invoke('status',p),recovered)
    assert.equal(f.writes(),1)
  })
}

test('a supervised worker killed after commit recovers the receipt and keeps queued jobs',async t=>{
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const f = await setup(t,{after:()=>{entered.resolve();return release.promise}})
  await f.flow.stop()
  const id = 'uniflowengine'
  const instance = {id,approved:[flowManifest],options:f.options,entry:new URL('../src/index.mjs',import.meta.url)}
  const supervisor = createSupervisor({gateway:f.gateway,instances:[instance],restartDelayMs:20})
  try {
    await supervisor.start(id)
    const p = input(), queued = input()
    await f.view.invoke('submit',p)
    await f.view.invoke('submit',queued)
    const failed = assert.rejects(f.worker.invoke('run',p))
    await entered.promise
    const child = supervisor.inspect(id).pid
    assert(child && child!==process.pid)
    process.kill(child,'SIGKILL')
    await failed
    release.resolve()
    for (let i=0; i<200 && !supervisor.inspect(id).ready; i++) await wait(20)
    assert(supervisor.inspect(id).ready)
    assert.notEqual(supervisor.inspect(id).pid,child)
    assert.equal((await f.worker.invoke('run',p)).status,'unknown')
    assert.equal((await f.worker.invoke('reconcile',p)).status,'committed')
    assert.equal((await f.worker.invoke('run',queued)).status,'committed')
    assert.equal(f.writes(),2)
  } finally {
    release.resolve()
    await supervisor.close()
  }
})

test('restart cannot retarget a queued job or let a second owner reclaim its file',async t=>{
  const f = await setup(t)
  const p = input()
  await f.view.invoke('submit',p)
  const other = createEngineHost({gateway:f.gateway,id:'uniflowengine',approved:[flowManifest]})
  await assert.rejects(other.start([createFlowPlugin(f.options)]))
  await other.stop()
  const changed = structuredClone(f.options)
  changed.flows.note.execute.method = 'other'
  await f.flow.reload(createFlowPlugin(changed))
  await assert.rejects(f.worker.invoke('run',p),{code:'CONFLICT'})
  assert.equal(f.writes(),0)
  assert.equal((await f.view.invoke('cancel',p)).status,'cancelled')
})
