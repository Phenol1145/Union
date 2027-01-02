import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { OpenGraph, Signature } from '@uni/type-kernel/graph'
import { GraphConstructionStore, GraphProjection } from '@uni/unidataengine/graph-construction'
import { DbKernel, TypedGraph } from '../dist/kernels/index.js'

const pin = (id:string, revision = '1') => ({ workspace:'lab', id, revision })
const sig: Signature = { pin: pin('signature'), types:['stream','bit'], ops:[
  {id:'head',inputs:['stream'],output:'bit'}, {id:'tail',inputs:['stream'],output:'stream'},
  {id:'cons',inputs:['bit','stream'],output:'stream'}, {id:'zero',inputs:[],output:'bit'},
] }
const g: OpenGraph = { signature:sig.pin, inputs:[{id:'s',type:'stream'}], nodes:[
  {id:'z',op:'cons',args:['h','t']}, {id:'h',op:'head',args:['s']}, {id:'t',op:'tail',args:['s']},
], outputs:[{source:'z',type:'stream'}] }
const edited = { ...g, nodes:[g.nodes[0], {id:'h',op:'zero',args:[]},g.nodes[2]] }
const a = pin('graph'), b = pin('graph','2')

test('signature is a typed entity, revisions pin it, and the index can be rebuilt after reopen',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'graph-store-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const path=join(dir,'graph.db')
  const db=new DbKernel({path})
  const store=new GraphConstructionStore(db)
  try {
    store.publishSignature(sig,null)
    assert.deepEqual(store.signature(sig.pin),sig)
    assert.equal(store.check(g).ok,true)
    const delta=store.check(edited)
    assert.deepEqual([delta.ok,delta.rechecked,delta.reused],[true,2,1])
    store.commit(a,null,g,1)
    const changed={...sig,pin:pin('signature','2'),ops:sig.ops.slice(0,3)}
    store.publishSignature(changed,'1')
    assert.equal(store.check({...edited,signature:changed.pin}).ok,false)
    store.commit(b,'1',edited,1)
    const graph=new TypedGraph(db)
    assert.deepEqual(graph.head(a),b)
    assert.deepEqual(graph.usesOf(sig.pin).map(u=>u.owner.revision).sort(),['1','2'])
    assert.deepEqual(graph.usesOf(changed.pin),[])
  } finally { db.close() }

  const again=new DbKernel({path})
  const cache=new DatabaseSync(':memory:')
  t.after(()=>{cache.close();again.close()})
  const next=new GraphConstructionStore(again)
  assert.deepEqual(await (await next.open(a)).snapshot(),g)
  assert.deepEqual(await (await next.open(b)).lookup('h'),edited.nodes[1])
  const index=new GraphProjection(cache)
  await next.rebuild(a,index)
  await next.rebuild(b,index)
  assert.deepEqual(index.byType(a,'stream'),['s','t','z'])
  assert.deepEqual(index.uses(a,'s'),[
    {kind:'node',owner:'h',slot:0},{kind:'node',owner:'t',slot:0},
  ])
  assert.deepEqual(index.uses(b,'s'),[{kind:'node',owner:'t',slot:0}])
})

test('invalid graphs, stale writers and unrelated entities leave the previous state intact',async t=>{
  const db=new DbKernel({})
  t.after(()=>db.close())
  const store=new GraphConstructionStore(db), graph=new TypedGraph(db)
  assert.throws(()=>store.commit(a,null,g),{code:'MISSING_TARGET'})
  assert.throws(()=>store.publishSignature({...sig,types:['stream']},null),{code:'UNKNOWN_TYPE'})
  store.publishSignature(sig,null)
  store.commit(a,null,g,1)
  const count=()=>db.sqlQuery('SELECT count(*) AS n FROM construction_shards')[0].n
  const initial=count()
  assert.throws(()=>store.commit(b,null,edited,1),{code:'STALE_HEAD'})
  assert.throws(()=>store.commit(a,'1',edited,1),{code:'REVISION_EXISTS'})
  assert.throws(()=>store.commit(b,'1',{...g,outputs:[{source:'h',type:'stream'}]}),{code:'TYPE'})
  assert.throws(()=>store.commit({...b,workspace:'outside'},null,edited),{code:'WORKSPACE_MISMATCH'})
  assert.equal(count(),initial)
  assert.deepEqual(graph.head(a),a)
  assert.equal(graph.read(b),undefined)
  assert.deepEqual(await (await store.open(a)).snapshot(),g)
  graph.compose({pin:pin('note'),expectedHead:null,content:{v:1,kind:'value',type:'text',value:'note'}})
  assert.throws(()=>store.commit(pin('note','2'),'1',edited),{code:'WRONG_ENTITY'})
  assert.throws(()=>store.publishSignature({...sig,pin:b},'1'),{code:'WRONG_ENTITY'})
  assert.throws(()=>store.signature(a),{code:'WRONG_ENTITY'})
  await assert.rejects(store.open(sig.pin),{code:'WRONG_ENTITY'})
})

test('schema names alone do not allow a writer to adopt unrelated revisions', t=>{
  const db=new DbKernel({})
  t.after(()=>db.close())
  const store=new GraphConstructionStore(db), graph=new TypedGraph(db)
  store.publishSignature(sig,null)
  graph.compose({pin:a,expectedHead:null,content:{v:1,kind:'record',schema:pin('union.graph.OpenGraph'),fields:[]}})
  assert.throws(()=>store.commit(b,'1',g),{code:'WRONG_ENTITY'})
  assert.deepEqual(graph.head(a),a)
  graph.compose({pin:pin('s'),expectedHead:null,content:{v:1,kind:'record',
    schema:pin('union.graph.Signature'),fields:[{occurrenceId:'x',roleId:'type',order:0,
      input:{v:1,kind:'value',type:'text',value:'stream'}}]}})
  assert.throws(()=>store.publishSignature({...sig,pin:pin('s','2')},'1'),{code:'WRONG_ENTITY'})
})

test('SQLite text truncation cannot hide trailing bytes in an existing shard',async t=>{
  const db=new DbKernel({})
  t.after(()=>db.close())
  const store=new GraphConstructionStore(db)
  store.publishSignature(sig,null)
  const manifest=store.commit(a,null,g,1)
  db.sqlExec("UPDATE construction_shards SET body=body||char(0)||'bad' WHERE digest<>?",[manifest])
  await assert.rejects((await store.open(a)).snapshot(),{code:'CORRUPT_SHARD'})
  assert.throws(()=>store.commit(b,'1',g,1),{code:'CORRUPT_SHARD'})
  db.sqlExec("UPDATE construction_shards SET body=CAST(x'ff' AS TEXT) WHERE digest<>?",[manifest])
  await assert.rejects((await store.open(a)).snapshot(),{code:'CORRUPT_SHARD'})
})

test('missing bodies cannot yield a partial index or advance the head on corrupt deduplication',async t=>{
  const db=new DbKernel({}), cache=new DatabaseSync(':memory:')
  t.after(()=>{db.close();cache.close()})
  const store=new GraphConstructionStore(db)
  store.publishSignature(sig,null)
  const manifest=store.commit(a,null,g,1)
  db.sqlExec("UPDATE construction_shards SET body='{}' WHERE digest<>?",[manifest])
  const reader=await store.open(a)
  await assert.rejects(reader.lookup('z'),{code:'CORRUPT_SHARD'})
  assert.throws(()=>store.commit(b,'1',g,1),{code:'CORRUPT_SHARD'})
  assert.deepEqual(new TypedGraph(db).head(a),a)
  db.sqlExec('DELETE FROM construction_shards WHERE digest<>?',[manifest])
  const projection=new GraphProjection(cache)
  await assert.rejects(store.rebuild(a,projection),{code:'MISSING_SHARD'})
  assert.equal(projection.signature(a),undefined)
})
