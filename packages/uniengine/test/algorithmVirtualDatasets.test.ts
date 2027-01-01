import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startUniDataEngineServer } from '../dist/gateway/server.js'
import { AlgorithmCatalog, AlgorithmTensorStore } from '../dist/algorithms/index.js'
import { runAlgorithmDemo } from '../../../scripts/workflow/algorithm-catalog.mjs'

async function open(t: TestContext) {
  const root=mkdtempSync(join(tmpdir(),'algorithm-virtual-'))
  const server=await startUniDataEngineServer({
    host:'127.0.0.1', port:0, isolated:true, vaultRoot:join(root,'vault'), kernelsDbPath:':memory:',
    registryPath:join(root,'registry.json'), token:'isolated-example',
  })
  t.after(async()=>{
    await server.dispose()
    await server.gateway.dispose()
    rmSync(root,{recursive:true,force:true})
  })
  const {db,vault}=server.gateway.services.kernels!
  const {topics,problems,listings,progress,submissions}=runAlgorithmDemo(db).snapshot
  const catalog=new AlgorithmCatalog(db,vault.vaultRoot)
  const tensors=new AlgorithmTensorStore(db,vault.vaultRoot,'demo-a')
  function seed() {
    const graph=catalog.apply({
      topics, problems:problems.map(p=>({...p,statement:'private draft'})), listings,
      progress:progress.map(p=>({...p,notes:'private notes'})), submissions,
    },0)
    tensors.rebuild(graph.revision)
    return graph
  }
  async function rpc(ns:string,method:string,params:unknown={},error?:string) {
    const token='isolated-example'
    const response=await fetch('http://127.0.0.1:'+server.port+'/rpc',{
      method:'POST',headers:{'content-type':'application/json',Authorization:'Bearer '+token},
      body:JSON.stringify({id:'test',ns,method,params,auth:{token}}),
    })
    const body=await response.json() as any
    if(error) assert.equal(body.error?.code,error,JSON.stringify(body))
    else assert.equal(body.ok,true,JSON.stringify(body.error))
    return body.result
  }
  const list=()=>rpc('algorithm','datasets')
  const page=(params:object,error?:string)=>rpc('algorithm','dataset',{id:'algorithm.problems',offset:0,limit:10,...params},error)
  return {seed,catalog,tensors,db,rpc,list,page,vault}
}

test('public dataset discovery is opt-in for legacy readers, scoped to all files, with no editable copies',async t=>{
  const {rpc,list,seed,vault,db}=await open(t)
  assert.deepEqual((await list()).datasets,[])
  seed()
  const info=await list()
  const {vaultScope}=await rpc('storage.views','list')
  assert.equal(info.revision,1)
  assert.equal(info.vaultScope,vaultScope)
  assert.deepEqual(info.datasets.map((d:any)=>[d.id,d.category,d.count]),[
    ['algorithm.problems','graphs',2],['algorithm.topic','tables',6],
    ['algorithm.difficulty','tables',3],['algorithm.contest','tables',3],
  ])
  const data=await rpc('dataset','list',{category:'tables'})
  const merged=await rpc('dataset','list',{category:'tables',includeVirtual:true})
  assert.deepEqual(merged.slice(0,data.length),data)
  assert.deepEqual(merged.slice(data.length).map((d:any)=>[d.id,d.virtual,d.readOnly,d.vaultScope]),
    info.datasets.slice(1).map((d:any)=>[d.id,true,true,vaultScope]))
  const request={projection:'datasets',viewId:'all-files',expectedVaultRoot:vault.vaultRoot}
  const legacy=await rpc('storage.vfs','list',request)
  assert.equal(legacy.virtual,undefined)
  const snapshot=await rpc('storage.vfs','list',{...request,includeVirtual:true})
  assert.deepEqual(snapshot.virtual,info)
  assert.deepEqual(snapshot.entries,legacy.entries)
  const filtered=await rpc('storage.vfs','list',{...request,viewId:'recent-activity',includeVirtual:true})
  assert.equal(filtered.virtual,undefined)
  assert.equal(db.sqlQuery("SELECT count(*) AS n FROM datasets WHERE id LIKE 'algorithm%'")[0].n,0)
})

test('graph pages retain distinct identities, merge mirrors and never disclose private catalog fields',async t=>{
  const {seed,page,list,db}=await open(t)
  seed()
  const writes=()=>db.sqlQuery('SELECT total_changes() AS n')[0].n
  const before=writes()
  const {vaultScope}=await list()
  const first=await page({limit:1,expectedVaultScope:vaultScope,expectedRevision:1})
  const next=await page({offset:1,limit:1})
  assert.equal(first.total,2)
  assert.equal(first.vaultScope,vaultScope)
  assert.equal(first.rows.length,1)
  assert.equal(next.rows.length,1)
  assert.notEqual(next.rows[0][0],first.rows[0][0])
  const graph=await page({search:'  WATERmelon '})
  assert.equal(graph.total,1)
  assert.equal(graph.rows[0][0],'Watermelon')
  assert.equal((await page({search:'待分类'})).total,2)
  assert.equal(graph.rows[0].at(-2),'watermelon')
  assert.equal(graph.rows[0].length,graph.columns.length)
  assert.equal(graph.nodes.length,5)
  assert.equal(graph.edges.length,4)
  assert.equal(new Set(graph.nodes.map((n:any)=>n.id)).size,5)
  assert.ok(graph.edges.every((e:any)=>e.from==='watermelon' && graph.nodes.some((n:any)=>n.id===e.to)))
  const luogu=await page({site:'luogu',search:'CF4A'})
  assert.equal(luogu.rows.length,1)
  assert.equal(luogu.nodes.length,4)
  assert.equal(luogu.rows[0].at(-1),'https://www.luogu.com.cn/problem/CF4A')
  assert.equal((await page({site:'leetcode',search:'CF4A'})).total,0)
  assert.doesNotMatch(JSON.stringify([first,next,graph,luogu]),/private|demo-a|demo-b|algorithm-demo|example-1/)
  assert.equal(before,writes())
})

test('tensor pages preserve persisted sparse cell order and IDs; stale projections never follow a new head',async t=>{
  const {seed,tensors,catalog,list,page}=await open(t)
  const current=seed()
  for(const axis of ['topic','difficulty','contest'] as const){
    const cells=tensors.read(axis)!.toJSON().cells
    const data=await page({id:'algorithm.'+axis})
    assert.equal(data.total,cells.length)
    assert.deepEqual(data.rows.map((row:string[])=>row.at(-2)),cells.map(c=>c.id))
    assert.deepEqual(data.nodes,[])
    assert.deepEqual(data.edges,[])
    assert.deepEqual((await page({id:'algorithm.'+axis,offset:1,limit:1})).rows,[data.rows[1]])
  }
  const math=await page({id:'algorithm.topic',site:'luogu',search:'数学'})
  assert.equal(math.total,1)
  assert.equal(math.rows[0][2],'CF4A')
  assert.equal(math.rows[0][3],'数学')
  const updated=catalog.apply({problems:[{...current.problems[0],title:'changed'}]},1)
  assert.equal((await list()).datasets.length,1)
  await page({expectedRevision:1},'CONFLICT')
  await page({id:'algorithm.topic'},'NOT_FOUND')
  tensors.rebuild(updated.revision)
  assert.equal((await list()).datasets.length,4)
  const found=await page({id:'algorithm.difficulty',search:'changed'})
  assert.equal(found.revision,2)
  assert.equal(found.total,2)
})

test('read-only paging rejects forged scopes, incompatible routes and writes via normalized virtual IDs',async t=>{
  const {seed,rpc,page,db}=await open(t)
  seed()
  for(const params of [
    {id:'algorithm.progress'},{accountId:'demo-a'},{workspace:'algorithm-demo'},
    {site:'all'},{limit:101},{offset:-1},{offset:0.5},{limit:0},{search:'x'.repeat(201)},
  ]) await page(params,'INVALID_PARAMS')
  await rpc('algorithm','datasets',{workspace:'another'},'INVALID_PARAMS')
  await page({expectedVaultScope:'wrong'},'CONFLICT')
  await rpc('dataset','save',{category:'tables',id:'algorithm.topic',data:{}},'INVALID_PARAMS')
  await rpc('dataset','delete',{category:'graphs',id:'algorithm.problems'},'INVALID_PARAMS')
  assert.equal(db.sqlQuery("SELECT count(*) AS n FROM datasets WHERE id LIKE 'algorithm%'")[0].n,0)
})

test('ordinary dataset readers open virtual IDs without normalizing them to unrelated physical records',async t=>{
  const {rpc,seed,page}=await open(t)
  seed()
  const expected=await page({id:'algorithm.topic',offset:1,limit:2})
  for (const method of ['read','get']) {
    const data=await rpc('dataset',method,{category:'tables',id:'algorithm.topic',offset:1,limit:2})
    assert.deepEqual(data,expected)
    assert.equal(data.readOnly,true)
    assert.equal(data.virtual,true)
    await rpc('dataset',method,{category:'graphs',id:'algorithm.topic'},'INVALID_PARAMS')
    await rpc('dataset',method,{category:'tables',id:'algorithm.topic',workspace:'another'},'INVALID_PARAMS')
  }
})
