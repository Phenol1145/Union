import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {createEngineHost} from '@uni/engine-host'
import {createGateway} from '../../unigateway/src/index.mjs'
import {createEngineKernels} from '../../uniengine/dist/kernels/index.js'
import {KernelDatasetStore,createTensorPlugin,tensorManifest} from '../../uniengine/dist/dataset/index.js'
import {createLabResultsPlugin,labResultsManifest} from '../../uniengine/dist/lab/index.js'
import {createLabTasks} from '../../gateway-client/dist/index.js'
import {createFlowPlugin,flowManifest,javascriptFlow} from '../src/index.mjs'

const actor = {userId:'student',workspaceId:'work',taskId:'lab'}
async function setup(t,code,{language='js',timeoutMs=500}={}) {
  const root = mkdtempSync(join(tmpdir(),'lab-test-'))
  const store = new KernelDatasetStore(createEngineKernels({vaultRoot:root,dbPath:join(root,'data.sqlite')}))
  const save = source=>store.save('tables','book',{
    id:'book',name:'Synthetic cells',columns:[{id:'a',name:'code'}],
    rows:[{id:'r',cells:{a:source},cellTypes:{a:{kind:'code',language}}}],
  })
  save(code)
  const table = store.tensors.read('book')
  const ref = {...table.ref(table.at(0,0).id,'pinned'),projectId:'p'}
  const approved = [flowManifest,tensorManifest,labResultsManifest]
  const audit = []
  const gateway = createGateway({approved,audit:r=>audit.push(r),delegations:{
    'flow.runCell.v1':['tensor.resolve.v1','lab.saveResult.v1'],
    'flow.reconcile.v1':['lab.findResult.v1'],
  }})
  const data = createEngineHost({gateway,approved,id:'unidataengine'})
  const engine = createEngineHost({gateway,approved,id:'uniflowengine'})
  t.after(async()=>{
    await engine.stop()
    await data.stop()
    gateway.close()
    store.kernels.dispose()
    rmSync(root,{recursive:true,force:true})
  })
  const allow = ({tensorId,elementId,userId,taskId})=>tensorId==='book' && elementId===ref.elementId &&
    userId===actor.userId && taskId===actor.taskId
  await data.start([
    createTensorPlugin({store,workspace:'work',authorize:allow}),
    createLabResultsPlugin({store,workspace:'work',authorize:request=>request.projectId==='p' && allow(request)}),
  ])
  const options = {dbPath:join(root,'jobs.sqlite'),flows:{'cell.book':javascriptFlow({
    projectId:'p',tensorId:'book',timeoutMs,
  })}}
  await engine.start([createFlowPlugin(options)])
  for (const manifest of approved) for (const op of manifest.operations) {
    gateway.grant({...actor,id:op.id,operationId:op.id,permissions:op.permissions})
  }
  const open = ()=>gateway.open({...actor,entry:'vscode'})
  const view = open()
  const tasks = createLabTasks(view)
  const worker = gateway.open({...actor,entry:'workflow'})
  const run = (operationId,method='runCell')=>worker.call({ns:'flow',method,params:{operationId}})
  const operationId = randomUUID()
  const submit = ()=>tasks.submit({...ref,operationId})
  const waitForRead = async()=>{
    for (let i=0;i<100;i++) {
      if (audit.some(e=>e.operationId==='tensor.resolve.v1')) return
      await sleep(5)
    }
    assert.fail('worker did not resolve source')
  }
  return {engine,gateway,worker,view,open,tasks,submit,ref,operationId,run,audit,save,waitForRead}
}

test('the client submits a fixed reference, never code or a live revision',async()=>{
  const calls = []
  const client = createLabTasks({call:req=>{calls.push(req);return Promise.resolve({})}})
  const ref = {operationId:randomUUID(),tensorId:'book',elementId:'x',projectId:'p',revision:3}
  await client.submit({...ref,code:'PRIVATE'})
  assert(!JSON.stringify(calls).includes('PRIVATE'))
  await assert.rejects(async()=>client.submit({...ref,revision:'live'}))
  assert.equal(calls.length,1)
})

test('a pinned multiline cell runs once in a fresh kernel and reconnects to its original output',async t=>{
  const f = await setup(t,'const x = 20\nconst y = 22\nconsole.log("answer", x + y)')
  const job = await f.submit()
  const id = job.operationId
  await assert.rejects(f.run(id,'run'),{code:'FORBIDDEN'})
  const running = f.run(id)
  f.view.close()
  const attached = createLabTasks(f.open())
  await f.waitForRead()
  assert.equal((await attached.status(id)).status,'running')
  const done = await running
  assert.equal(done.status,'committed')
  assert.deepEqual(await f.run(id),done)
  assert.equal(f.audit.filter(e=>e.operationId==='tensor.resolve.v1').length,1)
  assert(!JSON.stringify(f.audit).includes('answer'))
  const result = await attached.result({projectId:'p',operationId:id})
  assert.equal(result.stdout,'answer 42\n')
  assert.equal(result.receiptId,done.receiptId)
  assert.equal(result.revision,1)
  await f.engine.stop()
  f.save('console.log("edited")')
  assert.equal((await attached.result({projectId:'p',operationId:id})).stdout,result.stdout)
  await assert.rejects(attached.submit({...f.ref,revision:2,operationId:randomUUID()}),{code:'METHOD_NOT_FOUND'})
  await assert.rejects(attached.result({projectId:'other',operationId:id}),{code:'FORBIDDEN'})
})

for (const [kind,code,reason] of [
  ['network','fetch("https://example.invalid")','execution-error'],
  ['filesystem','require("node:fs").readFileSync("private")','execution-error'],
  ['process','process.exit(1)','execution-error'],
  ['memory','const a = new ArrayBuffer(64 * 1024 * 1024)','execution-error'],
  ['output','console.log("A".repeat(65537))','output-limit'],
  ['timeout','while (true) {}','timeout'],
  ['python','print(42)','unsupported-language'],
]) {
  test('isolated execution refuses '+kind,async t=>{
    const f = await setup(t,code,{language:kind==='python'?'python':'javascript',timeoutMs:80})
    await f.submit()
    const result = await f.run(f.operationId)
    assert.equal(result.status,'rejected')
    assert.equal(result.reason,reason)
    assert.deepEqual(await f.run(f.operationId),result)
    assert(!f.audit.some(e=>e.operationId==='lab.saveResult.v1'))
  })
}

for (const action of ['edit','cancel','revoke']) {
  test(action+' while executing cannot overwrite a newer revision',async t=>{
    const f = await setup(t,'const end=Date.now()+130; while (Date.now()<end) {} console.log("old")')
    const {operationId:id} = await f.submit()
    const work = f.run(id)
    await f.waitForRead()
    if (action==='edit') {
      f.save('console.log("new")')
      const result = await work
      assert.equal(result.status,'rejected')
      assert.equal(result.reason,'source-changed')
    }
    if (action==='cancel') {
      await f.tasks.cancel(id)
      assert.equal((await work).reason,'cancelled')
    }
    if (action==='revoke') {
      f.gateway.revoke('lab.saveResult.v1')
      await assert.rejects(work,{code:'FORBIDDEN'})
      assert.equal((await f.tasks.status(id)).reason,'forbidden')
    }
    assert.equal((await f.tasks.result({operationId:id,projectId:'p'})).status,'unknown')
  })
}

test('raw notebook and terminal entry points cannot invoke a local MatrixRunner',async t=>{
  const {LabService} = await import('../../uniengine/dist/lab/index.js')
  const vaultRoot = mkdtempSync(join(tmpdir(),'offline-lab-'))
  const kernels = createEngineKernels({vaultRoot})
  t.after(()=>{kernels.dispose();rmSync(vaultRoot,{recursive:true,force:true})})
  let calls = 0
  const lab = new LabService({kernels,ptc:{runSlice(){calls++;throw new Error('unexpected host execution')}}})
  const notebook = {nbformat:4,nbformatMinor:5,metadata:{},cells:[{cellType:'code',source:'print(42)'}]}
  lab.notebooks.saveNotebook('book.ipynb',notebook)
  assert.equal(lab.notebooks.openNotebook('book.ipynb').cells[0].source,'print(42)')
  assert.equal(calls,0)
  await assert.rejects(lab.notebooks.executeCell({code:'print(42)'}),/UniFlowEngine/)
  await assert.rejects(lab.execPtc({language:'bash',kernelId:'bash-default',code:'echo command'}),/UniFlowEngine/)
  assert.equal(calls,0)
})

test('an independently authorized worker starts a queued cell when its submitting view disconnects',async t=>{
  const {startLabWorker} = await import('../src/index.mjs')
  const f = await setup(t,'print(40 + 2)')
  const service = startLabWorker(f.worker)
  try {
    const {operationId} = await f.submit()
    f.view.close()
    const attached = createLabTasks(f.open())
    for (let i=0;i<150;i++) {
      const status = await attached.status(operationId)
      if (status.status==='committed') break
      await sleep(10)
    }
    const result = await attached.result({projectId:'p',operationId})
    assert.equal(result.stdout,'42\n')
    await service.resume(operationId)
    assert.equal(f.audit.filter(e=>e.operationId==='tensor.resolve.v1').length,1)
  } finally {
    service.close()
  }
})
