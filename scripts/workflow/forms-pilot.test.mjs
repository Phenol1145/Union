import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, renameSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { parseUmFile } from '../../packages/unimap-engine/dist/index.js'
import { createPilot } from './forms-pilot.mjs'
import { openForms } from './forms-core.mjs'

const reject = (promise, code) => assert.rejects(promise, {code})

async function fixture(t, dispatch) {
  const directory = mkdtempSync(join(tmpdir(),'union-forms-http-'))
  t.after(() => rmSync(directory, {recursive:true, force:true}))
  const forms = openForms({directory,seed:true})
  const pilot = createPilot({forms,dispatch})
  t.after(() => pilot.close())
  return {pilot, directory, call:pilot.request}
}

test('the two webhook deliveries only carry scoped job IDs; the gateway can disappear before reading the file', async t => {
  const outbound = []
  const {pilot,call,directory} = await fixture(t, async (flow,body) => {
    outbound.push([flow,body])
    assert.deepEqual(Object.keys(body),['job'])
    await reject(pilot.run(flow === 'ingest' ? 'produce' : 'ingest',body), 'NOT_FOUND')
    const result = await pilot.run(flow,body)
    assert.deepEqual(result,{job:body.job,done:true})
    return result
  })
  const [cell] = await call('search',{query:'光合'})
  const {raw} = await call('ingest',{id:cell.id,version:cell.version})
  assert.doesNotMatch(raw,/细胞呼吸|sqlite/)
  const [{id:nodeId}] = await call('nodes',{raw})
  const edited = await call('edit',{raw,nodeId,text:'离线修订'})
  const selection = {raw:edited.raw,nodeId,target:'notes',operation:randomUUID()}
  const preview = await call('preview',selection)
  assert.equal(preview.text,'离线修订')
  assert.deepEqual(await call('lookup',{query:''}),[])
  await reject(call('confirm',{operation:selection.operation,text:'overridden'}),'INVALID_INPUT')
  await reject(call('preview',{...selection,raw}),'OPERATION_CONFLICT')
  assert.deepEqual(await call('cancel',{operation:selection.operation}),{cancelled:true})
  await reject(call('confirm',{operation:selection.operation}),'NOT_FOUND')
  assert.deepEqual(await call('lookup',{query:''}),[])
  const {operation} = await call('preview',{...selection,operation:randomUUID()})
  const saved = await call('confirm',{operation})
  assert.equal(saved.replayed,false)
  assert.equal((await call('confirm',{operation})).replayed,true)
  const found = await call('lookup',{query:'离线修'})
  assert.deepEqual(found.map(row => row.text),['离线修订'])
  assert.equal(found[0].id,saved.id)
  assert.deepEqual(outbound.map(([name])=>name),['ingest','produce','produce'])
  assert.doesNotMatch(JSON.stringify([outbound,pilot.audit()]),/离线修订|光合|细胞呼吸|Bearer|target.sqlite/)
  for (const [flow,body] of outbound) await reject(pilot.run(flow,body),'NOT_FOUND')
  writeFileSync(join(directory,'selected.um'),raw)
  await pilot.close()
  renameSync(join(directory,'source.sqlite'),join(directory,'disconnected.sqlite'))
  const root = parseUmFile(readFileSync(join(directory,'selected.um'),'utf8')).document.root
  assert.equal(root.text,'光合作用')
  assert.equal(root.data.valueType,cell.kind)
})

test('a forged acknowledgement cannot produce an artifact, a lost response can be retried without a second write', async t => {
  let attempts=0
  const {pilot,call} = await fixture(t,async (flow,body)=>{
    if (++attempts === 1) return {job:body.job,done:true}
    const answer = await pilot.run(flow,body)
    if (attempts === 3) throw new Error('simulated response loss')
    return answer
  })
  const [{id,version}] = await call('search',{query:'光合'})
  await reject(call('ingest',{id,version}),'UNAVAILABLE')
  const {raw} = await call('ingest',{id,version})
  const [{id:nodeId}] = await call('nodes',{raw})
  const {operation} = await call('preview',{raw,nodeId,target:'notes',operation:randomUUID()})
  await reject(call('confirm',{operation}),'OUTCOME_UNKNOWN')
  await reject(call('cancel',{operation}),'OPERATION_CONFLICT')
  assert.equal((await call('confirm',{operation})).replayed,true)
  assert.equal((await call('lookup',{query:''})).length,1)
})

test('two previews for the same target stop on a stale version, rejecting unknown actions and targets', async t => {
  const {call} = await fixture(t)
  await reject(call('sqlExec',{}),'NOT_FOUND')
  const [{id,version}] = await call('search',{query:'光合'})
  const {raw} = await call('ingest',{id,version})
  const [{id:nodeId}] = await call('nodes',{raw})
  await reject(call('preview',{raw,nodeId,target:'terms',operation:randomUUID()}),'INVALID_INPUT')
  const stage = () => call('preview',{raw,nodeId,target:'notes',operation:randomUUID()})
  const first = await stage()
  const other = await stage()
  await call('confirm',{operation:first.operation})
  await reject(call('confirm',{operation:other.operation}),'STALE_TARGET')
  assert.equal((await call('lookup',{query:''})).length,1)
})

test('cancelled operation IDs cannot be rebound to new data by a delayed confirmation',async t => {
  const {call} = await fixture(t)
  const [{id,version}] = await call('search',{query:'光合'})
  const {raw} = await call('ingest',{id,version})
  const [{id:nodeId}] = await call('nodes',{raw})
  const operation = randomUUID()
  const input = {raw,nodeId,target:'notes',operation}
  await call('preview',input)
  await call('cancel',{operation})
  const edited = await call('edit',{raw,nodeId,text:'不可写入'})
  await reject(call('preview',{...input,raw:edited.raw}),'OPERATION_CONFLICT')
  await reject(call('confirm',{operation}),'NOT_FOUND')
  assert.deepEqual(await call('lookup',{query:''}),[])
})

test('restart keeps cancelled IDs closed and binds pending IDs to exactly the reviewed input', async t => {
  const {pilot,call,directory} = await fixture(t)
  const [{id,version}] = await call('search',{query:'光合'})
  const {raw} = await call('ingest',{id,version})
  const [{id:nodeId}] = await call('nodes',{raw})
  const changed = await call('edit',{raw,nodeId,text:'替换正文'})
  const cancelled = {raw,nodeId,target:'notes',operation:randomUUID()}
  const pending = {...cancelled,operation:randomUUID()}
  const lateCancel = {...cancelled,operation:randomUUID()}
  await call('preview',cancelled)
  await call('cancel',{operation:cancelled.operation})
  const plan = await call('preview',pending)
  await call('preview',lateCancel)
  await pilot.close()

  const reopened = createPilot({forms:openForms({directory})})
  t.after(() => reopened.close())
  const next = reopened.request
  assert.deepEqual(await next('cancel',{operation:lateCancel.operation}),{cancelled:true})
  for (const input of [cancelled,pending,lateCancel]) {
    await reject(next('preview',{...input,raw:changed.raw}),'OPERATION_CONFLICT')
    await reject(next('confirm',{operation:input.operation}),'NOT_FOUND')
  }
  await reject(next('preview',cancelled),'OPERATION_CONFLICT')
  assert.deepEqual(await next('lookup',{query:''}),[])
  assert.deepEqual(await next('preview',pending),plan)
  assert.equal((await next('confirm',{operation:pending.operation})).replayed,false)
  assert.deepEqual((await next('lookup',{query:''})).map(row=>row.text),['光合作用'])
})

test('a worker queued before cancellation on another connection cannot commit its cached preview', async t => {
  const queued = Promise.withResolvers()
  const release = Promise.withResolvers()
  const {pilot,call,directory} = await fixture(t,async (flow,body) => {
    if (flow === 'produce') {
      queued.resolve()
      await release.promise
    }
    return pilot.run(flow,body)
  })
  const peer = createPilot({forms:openForms({directory})})
  t.after(() => peer.close())
  const [{id,version}] = await call('search',{query:'光合'})
  const {raw} = await call('ingest',{id,version})
  const [{id:nodeId}] = await call('nodes',{raw})
  const {operation} = await call('preview',{raw,nodeId,target:'notes',operation:randomUUID()})
  const submission = call('confirm',{operation})
  await queued.promise
  assert.deepEqual(await peer.request('cancel',{operation}),{cancelled:true})
  release.resolve()
  await reject(submission,'NOT_FOUND')
  await reject(call('recover',{operation}),'NOT_FOUND')
  assert.deepEqual(await call('lookup',{query:''}),[])
})

test('recovery after a reload needs only the operation ID and finished previews release capacity',async t => {
  const {call} = await fixture(t)
  const [{id,version}] = await call('search',{query:'光合'})
  const {raw} = await call('ingest',{id,version})
  const [{id:nodeId}] = await call('nodes',{raw})
  const operation = randomUUID()
  const input = {raw,nodeId,target:'notes',operation}
  const plan = await call('preview',input)
  await reject(call('recover',{operation}),'NOT_FOUND')
  const first = await call('confirm',{operation})
  for (let i=0;i<256;i++) {
    await call('preview',{...input,operation:'repeat-' + i})
    await call('confirm',{operation:'repeat-' + i})
  }
  assert.deepEqual(await call('recover',{operation}),plan)
  const [record] = await call('lookup',{operation})
  assert.equal(record.id,first.id)
  assert.deepEqual(await call('confirm',{operation}),{...first,replayed:true})
})

test('ingest binds its provenance record to the exact artifact bytes without copying any content',async t => {
  const {call} = await fixture(t)
  const [{id,version}] = await call('search',{query:'光合'})
  const {raw,text,medium,...record} = await call('ingest',{id,version})
  assert.equal(text,'光合作用')
  assert.deepEqual(medium.value,{type:'text',value:'光合作用'})
  assert.deepEqual(record,{
    source:'unidataset://tables/terms#cell=r1:label',version,kind:'text',
    converter:'union.cell-to-um@2',losses:['其他记录','未选列','隐藏列'],
    sha256:createHash('sha256').update(raw).digest('hex'),
  })
})

test('approved columns keep their declared types across the two restricted worker routes',async t => {
  const {call} = await fixture(t)
  const columns = [
    ['count','integer',0],['ratio','number',0.125],['verified','boolean',false],
    ['observed','date','2024-02-29'],['missing','null',null],
  ]
  for (const [column,type,value] of columns) {
    const [cell] = await call('search',{column,query:''})
    const {raw} = await call('ingest',{column,id:cell.id,version:cell.version})
    const [node] = await call('nodes',{raw})
    const {operation} = await call('preview',{raw,nodeId:node.id,target:'notes',operation:randomUUID()})
    await call('confirm',{operation})
    const [note] = await call('lookup',{operation})
    assert.deepEqual(note.medium.value,{type,value})
    assert.equal(note.medium.source.uri,node.medium.source.uri)
    assert.equal((await call('confirm',{operation})).replayed,true)
  }
  await reject(call('search',{column:'private',query:''}),'INVALID_INPUT')
  await reject(call('search',{column:'count',query:'',type:'text'}),'INVALID_INPUT')
})
