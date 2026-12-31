import test from 'node:test'
import assert from 'node:assert/strict'
import { buildAlgorithmIndex } from '../dist/algorithms/indexes.js'
import type { AlgorithmSnapshot } from '../dist/algorithms/model.js'

function fixture(): AlgorithmSnapshot {
  const workspace = 'sample'
  const pins = (ids: string[]) => Object.fromEntries(ids.map(id => [id, { workspace, id, revision: '2' }]))
  return {
    workspace, revision: 3,
    topics: [{ id: 'dp', name: 'DP' }, { id: 'null', name: 'Other' }],
    problems: [
      { id: 'p', title: 'Pair', topicIds: ['dp', 'null'] },
      { id: 'q', title: 'Pair', topicIds: ['dp'], variantOf: 'p' },
      { id: 'r', title: 'Untagged', topicIds: [] },
    ],
    listings: [
      { id:'a', site:'codeforces', externalId:'1A', problemId:'p', url:'https://codeforces.com/problemset/problem/1/A', contest:'1', difficulty:800 },
      { id:'b', site:'luogu', externalId:'CF1A', problemId:'p', url:'https://www.luogu.com.cn/problem/CF1A', difficulty:'800' },
      { id:'c', site:'codeforces', externalId:'1B', problemId:'q', url:'https://codeforces.com/problemset/problem/1/B', contest:'1', difficulty:800 },
      { id:'d', site:'leetcode', externalId:'1', problemId:'r', url:'https://leetcode.com/problems/example/', difficulty:null },
    ],
    progress: [
      {accountId:'alice', listingId:'a', state:'accepted', review:true, notes:'private solution'},
      {accountId:'alice', listingId:'b', state:'unattempted', review:false},
      {accountId:'bob', listingId:'c', state:'attempted', review:false},
    ],
    submissions: [{id:'s1', listingId:'c', accountId:'bob', submittedAt:'2026-01-01T00:00:00Z', verdict:'private result'}],
    problemPins: pins(['p','q','r']), listingPins: pins(['a','b','c','d']),
  }
}

test('topic references retain original revisions, same-title variants and same-topic siblings', () => {
  const {byTopic,query} = buildAlgorithmIndex(fixture())
  assert.equal(byTopic.revision,3)
  assert.equal(byTopic.slice({}).length,6)
  assert.equal(byTopic.slice({site:['codeforces']}).length,3)
  assert.deepEqual(byTopic.slice({listing:['b']})[0].value,{
    v:1,kind:'ref',selection:{kind:'object'},target:{id:'p',workspace:'sample',revision:'2'},
  })
  assert.deepEqual(query({topicId:'dp'}),[
    {problemId:'p',title:'Pair',listingIds:['a','b']},
    {problemId:'q',title:'Pair',listingIds:['c']},
  ])
  assert.deepEqual(query({topicId:null}).map(x=>x.problemId),['r'])
  assert.deepEqual(query({topicId:'null'}).map(x=>x.problemId),['p'])
  assert.deepEqual(query({topicId:'other'}),[])
  assert.deepEqual(query().map(x=>x.listingIds),[['a','b'],['c'],['d']])
})

test('difficulty and contest are site-local; predicates intersect before problem deduplication', () => {
  const {query} = buildAlgorithmIndex(fixture(),'alice')
  assert.throws(()=>query({difficulty:800}), /SITE_REQUIRED/)
  assert.throws(()=>query({contest:'1'}), /SITE_REQUIRED/)
  assert.deepEqual(query({site:'luogu',difficulty:800}),[])
  assert.deepEqual(query({site:'luogu',difficulty:'800'}).map(x=>x.listingIds),[['b']])
  assert.deepEqual(query({site:'luogu',state:'accepted'}),[])
  assert.deepEqual(query({site:'codeforces',difficulty:800,contest:'1',topicId:'dp',review:true}),
    [{problemId:'p',title:'Pair',listingIds:['a']}])
  assert.deepEqual(query({difficulty:null,contest:null}).map(x=>x.problemId),['r'])
})

test('progress ignores other accounts and distinguishes missing, explicitly unattempted and review=false', () => {
  const anonymous = buildAlgorithmIndex(fixture())
  const alice = buildAlgorithmIndex(fixture(),'alice')
  const bob = buildAlgorithmIndex(fixture(),'bob')
  assert.deepEqual(anonymous.byProgress.slice({}),[])
  assert.deepEqual(anonymous.query({state:'unknown'}),[])
  assert.deepEqual(anonymous.query({review:false}),[])
  assert.equal(alice.byProgress.slice({}).length,2)
  assert.notEqual(alice.byProgress.id,bob.byProgress.id)
  assert.doesNotMatch(JSON.stringify(alice),/alice|bob|private solution|private result/)
  assert.deepEqual(alice.query({state:'unknown'}).map(x=>x.listingIds),[['c'],['d']])
  assert.deepEqual(alice.query({state:'unattempted'}).map(x=>x.listingIds),[['b']])
  assert.deepEqual(alice.query({review:false}).map(x=>x.listingIds),[['b']])
  assert.deepEqual(bob.query({state:'attempted'}).map(x=>x.listingIds),[['c']])
})

test('rebuild preserves element identities, isolates historical snapshots and ignores input mutation', () => {
  const data = fixture()
  const before = buildAlgorithmIndex(data,'alice')
  const cell = before.byProgress.slice({listing:['a']})[0]
  const live = before.byProgress.ref(cell.id,'live')
  const pinned = before.byProgress.ref(cell.id,'pinned')
  const next = buildAlgorithmIndex({...data,revision:4,
    listings:[...data.listings].reverse().map(r=>({...r,difficulty:999})),
    progress:data.progress.map(r=>({...r,state:'attempted' as const,review:false})),
  },'alice')
  assert.equal(next.byProgress.resolve(live)?.at[0],'attempted')
  assert.equal(next.byProgress.resolve(pinned),undefined)
  assert.equal(before.byProgress.resolve(pinned)?.at[0],'accepted')
  assert.equal(buildAlgorithmIndex(data,'bob').byProgress.resolve(live),undefined)
  assert.equal(next.byDifficulty.slice({listing:['a']})[0].id,before.byDifficulty.slice({listing:['a']})[0].id)
  const result = before.query()
  result[0].listingIds.pop()
  Object.assign(data.problems[0],{title:'changed'})
  assert.deepEqual(before.query()[0],{problemId:'p',title:'Pair',listingIds:['a','b']})
})
