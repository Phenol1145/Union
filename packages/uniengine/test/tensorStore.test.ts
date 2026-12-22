import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngineKernels } from '../dist/kernels/index.js'
import * as dataset from '../dist/dataset/index.js'

const columns = [{id:'a',name:'A'},{id:'b',name:'A'}]
const row = { id:'r', cells:{a:'one\r\ntwo', b:null}, cellTypes:{a:{kind:'code',language:'js'}} }
const raw = {id:'notes', name:'original', columns, rows:[row,{id:'s',cells:{b:false}}]}
const fixture = (t) => {
  const vaultRoot = mkdtempSync(join(tmpdir(),'union-tensor-'))
  let store
  t.after(()=>{store?.kernels.dispose();rmSync(vaultRoot,{recursive:true,force:true})})
  const open = () => {
    store?.kernels.dispose()
    return store = new dataset.KernelDatasetStore(createEngineKernels({vaultRoot, dbPath:join(vaultRoot,'db.sqlite')}))
  }
  return {store:open(),open}
}
test('before-first-edit migration, reorder, reopen, history and exact original recovery',t=>{
  let {store,open}=fixture(t)
  store.ensureMigrated()
  store.kernels.db.sqlExec("INSERT INTO datasets(category,id,name,json,updated_at) VALUES('tables','notes','original',?,1)",[JSON.stringify(raw)])
  const changed={...raw,columns:columns.slice().reverse(),rows:[{id:'s',cells:{}},{...row,cells:{a:'changed'}}]}
  store.save('tables','notes',changed)
  store=open()
  const first=store.tensors.read('notes',1)
  const id=first.at(0,0).id
  const live=first.ref(id,'live')
  const pinned=first.ref(id,'pinned')
  assert.equal(store.tensors.read('notes').at(1,1).id,id)
  assert.equal(store.tensors.resolve(live).value.value,'changed')
  assert.equal(store.tensors.resolve(pinned).value.value,row.cells.a)
  assert.deepEqual(store.tensors.resolve(pinned).format,row.cellTypes.a)
  store.save('tables','notes',changed)
  assert.equal(store.tensors.read('notes').revision,2)
  assert.throws(()=>store.restoreTable('notes',1,1),/STALE/)
  store.restoreTable('notes',1,2)
  assert.deepEqual(store.read('tables','notes'),raw)
  assert.equal(store.tensors.read('notes').revision,3)
  assert.equal(store.tensors.resolve(live).value.value,row.cells.a)
})
test('row, column and table deletion cannot rebind reused IDs, including after restart',t=>{
  let {store,open}=fixture(t)
  const save = x => store.save('tables','notes',x)
  save(raw)
  for(const remove of [
    ()=>save({...raw,rows:[raw.rows[1]]}),
    ()=>save({...raw,columns:[columns[1]],rows:[{id:'r',cells:{b:null}}]}),
    ()=>store.delete('tables','notes'),
  ]){
    const before=store.tensors.read('notes')
    const ref=before.ref(before.at(0,0).id,'live')
    remove()
    assert.equal(store.tensors.resolve(ref),undefined)
    save(raw)
    store=open()
    assert.equal(store.tensors.resolve(ref),undefined)
    assert.notEqual(store.tensors.read('notes').at(0,0).id,ref.elementId)
  }
})
test('a malformed legacy table remains readable without a stale tensor; DB errors roll back both writes',t=>{
  const {store}=fixture(t)
  store.save('tables','notes',raw)
  const bad={...raw,rows:[row,row]}
  store.save('tables','notes',bad)
  assert.deepEqual(store.read('tables','notes'),bad)
  assert.equal(store.tensors.read('notes'),undefined)
  assert.match(store.tensors.diagnostic('notes'),/DUPLICATE_ID/)
  store.kernels.db.sqlExec("CREATE TRIGGER fail_tensor BEFORE INSERT ON dataset_tensor_versions BEGIN SELECT RAISE(ABORT,'simulated failure'); END")
  assert.throws(()=>store.save('tables','notes',raw),/simulated failure/)
  assert.deepEqual(store.read('tables','notes'),bad)
  assert.equal(store.tensors.read('notes'),undefined)
})
test('reading a legacy table twice imports once and preserves a graph pin, a blank and zero',t=>{
  const {store}=fixture(t)
  store.ensureMigrated()
  const graph={v:1,kind:'ref',target:{workspace:'w',id:'g',revision:'2'},selection:{kind:'object'}}
  const rows=[{id:'x',cells:{a:graph,b:0}},{id:'y',cells:{b:''}}]
  store.kernels.db.sqlExec("INSERT INTO datasets(category,id,name,json,updated_at) VALUES('tables','notes','original',?,1)",[JSON.stringify({...raw,rows})])
  const tensor=store.tensors.read('notes')
  assert.deepEqual(tensor.at(0,0).value,graph)
  assert.equal(tensor.at(1,0),undefined)
  assert.equal(tensor.at(1,1).value.value,'')
  assert.equal(tensor.at(0,1).value.value,0)
  assert.deepEqual(store.tensors.read('notes').toJSON(),tensor.toJSON())
})

test('Cordis resolves a single approved pinned code cell, with live and pinned revisions separated',async t=>{
  const {createEngineHost}=await import('@uni/engine-host')
  const {createGateway}=await import('../../unigateway/src/router.mjs')
  const {store}=fixture(t)
  store.save('tables','notes',raw)
  const first=store.tensors.read('notes')
  const ref=first.ref(first.at(0,0).id,'pinned')
  const actor={userId:'a',workspaceId:'w'}
  const approved=[dataset.tensorManifest]
  const gateway=createGateway({approved})
  const host=createEngineHost({id:'unidataengine',approved,gateway})
  t.after(async()=>{await host.stop();gateway.close()})
  let allowed=true
  await host.start([dataset.createTensorPlugin({store,workspace:'w',authorize:({userId,elementId})=>allowed && userId==='a' && elementId===ref.elementId})])
  const session=gateway.open({...actor,entry:'workflow'})
  const call=(method,params)=>session.call({ns:'abstract.tensor',method,params})
  for(const op of approved[0].operations) gateway.grant({...actor,id:op.id,operationId:op.id,permissions:op.permissions})
  const read=()=>call('resolve',ref)
  assert.deepEqual(JSON.parse((await read()).valueJson),first.at(0,0).value)
  assert.deepEqual((await read()).format,row.cellTypes.a)
  await assert.rejects(call('resolve',{...ref,elementId:first.at(0,1).id}),{code:'FORBIDDEN'})
  await assert.rejects(call('resolve',{...ref,revision:0}),{code:'INVALID_PARAMS'})
  const live={tensorId:ref.tensorId,elementId:ref.elementId}
  store.save('tables','notes',{...raw,rows:[{...row,cells:{a:'changed'}}]})
  assert.equal(JSON.parse((await read()).valueJson).value,row.cells.a)
  assert.equal(JSON.parse((await call('live',live)).valueJson).value,'changed')
  allowed=false
  await assert.rejects(read(),{code:'FORBIDDEN'})
  allowed=true
  gateway.revoke('tensor.resolve.v1')
  await assert.rejects(read(),{code:'FORBIDDEN'})
})
