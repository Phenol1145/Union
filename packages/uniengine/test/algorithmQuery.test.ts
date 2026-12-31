import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { startUniDataEngineServer } from '../dist/gateway/server.js'
import { AlgorithmCatalog } from '../dist/algorithms/index.js'
import { runAlgorithmDemo } from '../../../scripts/workflow/algorithm-catalog.mjs'

async function open(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'algorithm-query-'))
  const server = await startUniDataEngineServer({
    host:'127.0.0.1', port:0, isolated:true, vaultRoot:join(root,'vault'), kernelsDbPath:':memory:',
    registryPath:join(root,'registry.json'), token:'isolated-example',
  })
  t.after(async()=>{
    await server.dispose()
    await server.gateway.dispose()
    rmSync(root,{recursive:true,force:true})
  })
  const {db,vault} = server.gateway.services.kernels!
  // Keep an unrelated workspace in the same database. No request may choose this one.
  const {topics,problems,listings,progress,submissions} = runAlgorithmDemo(db).snapshot
  const catalog = new AlgorithmCatalog(db,vault.vaultRoot)
  function seed() {
    return catalog.apply({
      topics,problems:problems.map(p=>({...p,statement:'private draft'})),
      listings,progress:progress.map(p=>({...p,notes:'private notes'})),submissions,
    },0)
  }
  async function send(params: unknown, token='isolated-example') {
    const res=await fetch('http://127.0.0.1:'+server.port+'/rpc',{
      method:'POST',headers:{'content-type':'application/json',Authorization:'Bearer '+token},
      body:JSON.stringify({id:'demo',ns:'algorithm',method:'query',params,auth:{token}}),
    })
    return await res.json() as any
  }
  return {send,catalog,seed,db}
}

test('algorithm.query returns only matching public fields, pinned to the active workspace',async t=>{
  const {send,seed,db,catalog}=await open(t)
  const query=async (filter: object) => {
    const reply=await send({filter})
    assert.equal(reply.ok,true,JSON.stringify(reply.error))
    return reply.result
  }
  assert.deepEqual(await query({}),{revision:0,problems:[]})
  const one=seed()
  const writes=()=>db.sqlQuery('SELECT total_changes() AS total')[0].total
  const before=writes()
  const result=await query({topicId:'parity'})
  assert.deepEqual(result,{
    revision:1, problems:[{id:'watermelon',title:'Watermelon',topics:[{id:'math',name:'数学'},{id:'parity',name:'奇偶性'}],
      listings:[
        {id:'cf-4a',site:'codeforces',externalId:'4A',url:'https://codeforces.com/problemset/problem/4/A',contest:'4'},
        {id:'lg-cf4a',site:'luogu',externalId:'CF4A',url:'https://www.luogu.com.cn/problem/CF4A',difficulty:null},
      ]}],
  })
  assert.equal((await query({site:'codeforces',contest:'4'})).problems[0].listings.length,1)
  assert.deepEqual((await query({site:'luogu',contest:'4'})).problems,[])
  assert.equal((await query({site:'leetcode',difficulty:'Easy'})).problems[0].title,'Two Sum')
  assert.equal(writes(),before)
  assert.deepEqual(catalog.read(),one)
  catalog.apply({problems:[{...one.problems[0],title:'Renamed'}]},1)
  const updated=await query({site:'luogu'})
  assert.equal(updated.revision,2)
  assert.equal(updated.problems[0].title,'Renamed')
})

test('algorithm.query fails closed for untrusted scopes, unsupported filters and private state',async t=>{
  const {send,seed}=await open(t)
  seed()
  const denied=await send({filter:{}},'other')
  assert.equal(denied.ok,false)
  for (const params of [
    null, [], {}, {filter:null}, {filter:[]}, {filter:{},workspace:'algorithm-demo'},
    ...[{site:'other'},{topicId:' '},{accountId:'demo-a'},{workspace:'algorithm-demo'},{state:'accepted'},
      {review:false},{difficulty:1},{contest:'4'},{site:'codeforces',difficulty:-1},{site:'leetcode',difficulty:null},
      {site:'luogu',contest:4},{site:'codeforces',difficulty:1.5}].map(filter=>({filter})),
  ]) {
    const response=await send(params)
    assert.equal(response.error?.code,'INVALID_PARAMS')
    assert.doesNotMatch(JSON.stringify(response),/private notes|private draft|demo-a|algorithm-demo/)
  }
})
