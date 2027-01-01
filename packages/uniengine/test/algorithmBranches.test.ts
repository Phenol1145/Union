import test from 'node:test'
import assert from 'node:assert/strict'
import { DbKernel } from '../dist/kernels/index.js'
import { AlgorithmCatalog } from '../dist/algorithms/index.js'
import * as api from '../dist/algorithms/publicQuery.js'
import { isAlgorithmQueryFilter,type AlgorithmQueryFilter } from '@uni/unimap-engine'

test('branch selectors are strict and require a matching parent class',()=>{
  for(const category of ['syntax','basic','advanced','unclassified']){
    assert.equal(isAlgorithmQueryFilter({category}),true)
  }
  assert.equal(isAlgorithmQueryFilter({category:'basic',group:'dp'}),true)
  assert.equal(isAlgorithmQueryFilter({site:'luogu',problemId:'abc'}),true)
  for(const where of [{category:'other'},{category:'basic',group:'__proto__'},{category:'syntax',group:'dp'},
    {group:'dp'},{problemId:' '},{category:'advanced',workspace:'unknown'}]) {
    assert.equal(isAlgorithmQueryFilter(where),false)
  }
})

test('public queries partition by independent methods, with stable drilldown and revision invalidation', t=>{
  const db=new DbKernel()
  t.after(()=>db.close())
  const host={db,vault:{vaultRoot:'unit'}} as unknown as Parameters<typeof api.queryPublicProblems>[0]
  const catalog=new AlgorithmCatalog(db,'unit')
  const topics=['luogu:355','luogu:3','codeforces:dp','codeforces:binary-search','codeforces:math','codeforces:graphs']
    .map(id=>({id,name:id}))
  const problems=[['luogu:355'],['luogu:3','codeforces:dp'],['luogu:3','codeforces:binary-search'],
    ['codeforces:graphs','codeforces:math'],[]].map((topicIds,i)=>({id:String(i),title:'Same',topicIds,statement:'personal'}))
  const listings=problems.map(({id})=>({id,site:'codeforces',externalId:id,problemId:id,url:'https://codeforces.com',difficulty:1900}))
  listings.push({...listings[2],id:'6',site:'luogu',difficulty:1})
  catalog.apply({topics,problems,listings},0)
  const ids=(filter:AlgorithmQueryFilter)=>api.queryPublicProblems(host,filter).problems.map(x=>x.id)
  assert.deepEqual(ids({category:'syntax'}),['0'])
  assert.deepEqual(ids({category:'basic',group:'dp'}),['1'])
  assert.deepEqual(ids({category:'advanced',site:'codeforces',difficulty:1900}),['2'])
  assert.deepEqual(ids({category:'unclassified'}),['3','4'])
  assert.deepEqual(ids({problemId:'2',site:'luogu'}),['2'])
  assert.deepEqual(ids({problemId:'1',site:'luogu'}),[])
  assert.equal(api.getPublicCatalog(host).problems.length,5)
  assert.ok(!JSON.stringify(api.getPublicCatalog(host)).includes('personal'))
  catalog.apply({problems:[{...problems[4],title:'New',topicIds:['luogu:3']}]},1)
  assert.deepEqual(ids({category:'basic'}),['1','4'])
  assert.equal(api.getPublicCatalog(host).problems[4].title,'New')
})
