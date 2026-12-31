import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DbKernel, TypedGraph } from '../dist/kernels/index.js'
import { AlgorithmCatalog, buildAlgorithmIndex, readAlgorithmCatalog } from '../dist/algorithms/index.js'

function sample() {
  return {
    topics: [{ id: 't1', name: 'Parity' }, { id: 't2', name: 'Arithmetic' }],
    problems: [
      { id: 'base', title: 'Split', topicIds: ['t1', 't2'], constraints: ['positive'], statement: 'Demo', input:'n', output:'yes/no' },
      { id: 'v', title: 'Split', topicIds: ['t2'], variantOf: 'base' },
    ],
    listings: [
      { id: 'l1', site: 'codeforces', externalId: '001A', problemId: 'base', url: 'https://example.invalid/a', difficulty: 800, contest: '001' },
      { id: 'l2', site: 'luogu', externalId: 'CF001A', problemId: 'base', url: 'https://example.invalid/b', difficulty: null },
      { id: 'l3', site: 'leetcode', externalId: '001A', problemId: 'v', url: 'https://example.invalid/c', difficulty: 'Easy' },
    ],
    progress: [{ accountId: 'me', listingId: 'l1', state: 'attempted', review: true, notes:'private' }],
    submissions: [{ id:'s1', accountId:'me', listingId:'l1', submittedAt:'2024-02-29T13:05:31Z',
      verdict:'WA', language:'cpp', sourceRef:'unidataset://tables/demo#cell=r:c' }],
  }
}

function open(t: TestContext, path = ':memory:', workspace='lab') {
  const db = new DbKernel({ path })
  t.after(() => db.close())
  return { db, graph:new TypedGraph(db), catalog:new AlgorithmCatalog(db,workspace) }
}

test('catalog validates real values, exact roles, foreign keys and variant ancestry before composition', () => {
  assert.deepEqual(readAlgorithmCatalog(sample()),sample())
  for (const change of [
    d=>d.listings[0].difficulty=1.5,
    d=>d.listings[0].externalId=1,
    d=>d.listings[1].url='javascript:void(0)',
    d=>d.listings[1].site='other',
    d=>d.progress[0].state='unknown',
    d=>d.progress[0].review='false',
    d=>d.progress[0].listingId='base',
    d=>d.submissions[0].submittedAt='2023-02-29T13:05:31Z',
    d=>d.problems[1].topicIds=['missing'],
    d=>d.problems[0].variantOf='v',
    d=>d.problems[0].topicIds.push('t2'),
    d=>d.problems[0].typo='unexpected',
    d=>d.listings.push({ ...d.listings[0], id:'l4' }),
    d=>d.progress.push(d.progress[0]),
  ]) {
    const value=sample()
    change(value)
    assert.throws(()=>readAlgorithmCatalog(value),{code:'INVALID_ALGORITHM_CATALOG'})
  }
})

test('two listings reference one graph entity, a same-title variant stays distinct and history survives reopen', t => {
  const folder = mkdtempSync(join(tmpdir(),'algorithm-test-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const path=join(folder,'catalog.db')
  const {catalog,graph,db}=open(t,path)
  assert.equal(catalog.read().revision,0)
  const one=catalog.apply(sample(),0)
  assert.equal(one.revision,1)
  assert.notDeepEqual(one.problemPins.base,one.problemPins.v)
  assert.equal(graph.read(one.problemPins.base).schema.id,'algorithm-problem')
  assert.deepEqual(graph.usesOf(one.problemPins.base).filter(u=>u.role==='problemId').map(u=>u.owner.id).sort(),
    [one.listingPins.l1.id,one.listingPins.l2.id].sort())
  assert.equal(graph.usesOf(one.problemPins.base).filter(u=>u.role==='variantOf').length,1)
  assert.equal(catalog.apply(sample(),1).revision,1)
  const two=catalog.apply({progress:[{...sample().progress[0],state:'accepted'}]},1)
  assert.deepEqual(two.problemPins,one.problemPins)
  assert.deepEqual(two.listingPins,one.listingPins)
  const three=catalog.apply({problems:[{...sample().problems[0],title:'Renamed'}]},2)
  assert.equal(three.progress[0].notes,'private')
  assert.notDeepEqual(three.listingPins.l1,two.listingPins.l1)
  assert.equal(three.listingPins.l1.id,two.listingPins.l1.id)
  assert.deepEqual(graph.fieldsOf(three.listingPins.l1).find(x=>x.role==='problemId').target,three.problemPins.base)
  db.close()
  const again=open(t,path).catalog
  assert.deepEqual(again.read(1),one)
  assert.deepEqual(again.read(),three)
  assert.equal(open(t,path,'separate').catalog.read().revision,0)
})

test('stale and ambiguous imports roll back without rebinding personal progress to another problem', t=>{
  const {catalog}=open(t)
  const one=catalog.apply(sample(),0)
  assert.throws(()=>catalog.apply({topics:[{id:'other',name:'Other'}]},0),{code:'STALE_HEAD'})
  for (const patch of [
    {listings:[{...sample().listings[0],problemId:'v'}]},
    {listings:[{...sample().listings[0],externalId:'changed'}]},
    {topics:[{id:'other',name:'Other'}],listings:[{...sample().listings[0],id:'dup'}]},
    {submissions:[{...sample().submissions[0],accountId:'other'}]},
  ]) assert.throws(()=>catalog.apply(patch,1))
  assert.deepEqual(catalog.read(),one)
})

test('a small import can extend an existing catalog without deleting unrelated accounts', t=>{
  const {catalog}=open(t)
  const first=catalog.apply(sample(),0)
  const second=catalog.apply({progress:[{accountId:'other',listingId:'l1',state:'accepted',review:false}]},1)
  assert.equal(second.revision,2)
  assert.deepEqual(second.progress[0], first.progress[0])
  assert.equal(second.submissions.length,1)
  assert.equal(second.listings[0].externalId,'001A')
  assert.equal(second.progress.length,2)
  assert.throws(()=>catalog.read(99),{code:'NOT_FOUND'})
})

test('zero occurrences, zero rating and empty notes round trip without phantom changes', t=>{
  const {catalog}=open(t)
  const input=sample()
  input.problems[0].constraints=[]
  input.problems[1].topicIds=[]
  input.listings[0].difficulty=-0
  input.progress[0].notes=''
  const saved=catalog.apply(input,0)
  assert.deepEqual(catalog.read(), saved)
  assert.equal(catalog.apply(input,1).revision,1)
  assert.equal(catalog.read().progress[0].notes,'')
})

test('input must be plain data and unsupported roles are rejected before reading getters', () => {
  let reads=0
  const getter={enumerable:true,get(){ reads++;return 'secret' }}
  for (const input of [
    Object.defineProperty({},'topics',getter),
    {topics:[Object.defineProperty({id:'t'},'name',getter)]},
    {topics:Object.defineProperty([],'0',getter)},
    {problems:[{id:'p',title:'P',topicIds:Object.defineProperty([],'0',getter)}]},
    {topics:[{id:'t',name:'T',[Symbol('extra')]:true}]},
  ]) assert.throws(()=>readAlgorithmCatalog(input),{code:'INVALID_ALGORITHM_CATALOG'})
  assert.equal(reads,0)
})

test('a query can combine several topics, a site and progress on the very same listing', t=>{
  const {catalog}=open(t)
  catalog.apply(sample(),0)
  const index=buildAlgorithmIndex(catalog.read(),'me')
  assert.deepEqual(index.query({allTopicIds:['t2','t1']}).map(m=>m.listingIds),[['l1','l2']])
  assert.deepEqual(index.query({allTopicIds:['t1','t2'],site:'luogu',review:true}),[])
  assert.deepEqual(index.query({allTopicIds:['t1','t2'],state:'attempted'}).map(m=>m.listingIds),[['l1']])
  assert.deepEqual(index.query({allTopicIds:['t2','missing']}),[])
})
