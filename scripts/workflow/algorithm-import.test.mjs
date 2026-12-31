import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DbKernel } from '../../packages/uniengine/dist/kernels/index.js'
import { AlgorithmCatalog, AlgorithmTensorStore, buildAlgorithmIndex } from '../../packages/uniengine/dist/algorithms/index.js'
import { importRows } from './algorithm-import.mjs'

const cf = {site:'codeforces',externalId:'4A',contest:'4',title:'Watermelon',difficulty:800,
  url:'https://codeforces.com/problemset/problem/4/A',topics:[{id:'codeforces:math',name:'math'}]}
const lg = {site:'luogu',externalId:'CF4A',title:'Watermelon',url:'https://www.luogu.com.cn/problem/CF4A'}
const lc = {site:'leetcode',externalId:'1',title:'Watermelon',url:'https://leetcode.com/problems/example/',difficulty:'Easy'}

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'problem-import-'))
  const path=join(dir,'test.db')
  let db=new DbKernel({path})
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  return {
    db,
    apply:(rows,revision=0)=>importRows(db,'unit',rows,revision),
    read:()=>new AlgorithmCatalog(db,'unit').read(),
    reopen(){db.close();db=new DbKernel({path});return new AlgorithmTensorStore(db,'unit')},
  }
}

test('only the explicit CF mirror shares a problem; replay preserves graph revision and tensor references',t=>{
  const {apply,read,reopen}=setup(t)
  const rows=[lg,lc,cf]
  apply(rows)
  const before=read()
  assert.equal(before.revision,1)
  assert.equal(before.problems.length,2)
  const match=buildAlgorithmIndex(before).query({topicId:'codeforces:math'})
  assert.equal(match.length,1)
  assert.equal(match[0].listingIds.length,2)
  assert.equal(before.progress.length,0)
  assert.equal(before.submissions.length,0)
  const store=reopen()
  assert.equal(store.read('topic').toJSON().cells.length,3)
  assert.equal(store.read('contest').toJSON().cells.length,3)
  assert.equal(store.read('difficulty').toJSON().cells.length,3)
  assert.equal(store.read('progress'),undefined)
  apply([...rows].reverse(),1)
  assert.deepEqual(read(),before)
  assert.throws(()=>apply(rows),/STALE_HEAD/)
})

test('adds missing metadata without replacing local identities, titles, annotations or history',t=>{
  const {db,apply,read}=setup(t)
  const seeded=new AlgorithmCatalog(db,'unit').apply({
    problems:[{id:'custom',title:'手写标题',statement:'notes',topicIds:[]}],
    listings:[{id:'user-key',problemId:'custom',site:cf.site,externalId:cf.externalId,url:cf.url}],
    progress:[{listingId:'user-key',accountId:'me',state:'accepted',review:false,notes:'check'}],
    submissions:[{id:'s',accountId:'me',listingId:'user-key',verdict:'AC',submittedAt:'2026-01-01T00:00:00Z'}],
  },0)
  apply([cf,lg],1)
  const data=read()
  assert.deepEqual(data.progress,seeded.progress)
  assert.deepEqual(data.submissions,seeded.submissions)
  assert.deepEqual(data.problems,[{...seeded.problems[0],topicIds:['codeforces:math']}])
  assert.equal(data.listings.find(l=>l.id==='user-key').difficulty,800)
  assert.equal(data.listings.filter(l=>l.problemId==='custom').length,2)
  assert.deepEqual(new AlgorithmCatalog(db,'unit').read(1),seeded)
  apply([{...cf,difficulty:900}],2)
  assert.deepEqual(read(),data)
})

test('rejects foreign payloads, duplicate identities and mismatched URLs before touching the graph',t=>{
  const {apply,read}=setup(t)
  for (const bad of [
    [cf,cf],[],[{...cf,accountId:'me'}],[{...cf,statement:'extra'}],[{...cf,externalId:'4B'}],
    [{...lg,url:'https://www.luogu.com.cn/problem/P1001'}],[{...lc,url:'https://leetcode.com@other.test/problems/a/'}],
    [{...cf,topics:[{id:'codeforces:math',name:'math',notes:'personal'}]}],
    [{...cf,difficulty:-1}],[{...lc,title:''}],
  ]) assert.throws(()=>apply(bad))
  assert.equal(read().revision,0)
})

test('strips the leading byte-order mark on a Luogu topic label, without altering input',t=>{
  const {apply,read}=setup(t)
  const tag={id:'luogu:110',name:'\ufeff基础算法'}
  apply([{...lg,topics:[tag]}])
  assert.deepEqual(read().topics,[{id:'luogu:110',name:'基础算法'}])
  assert.equal(tag.name,'\ufeff基础算法')
})

test('a failed tensor write rolls back every graph object',t=>{
  const {db,apply,read}=setup(t)
  new AlgorithmTensorStore(db,'unit')
  db.sqlExec("CREATE TRIGGER abort_import BEFORE INSERT ON algorithm_tensor_versions BEGIN SELECT RAISE(ABORT,'fail index'); END")
  assert.throws(()=>apply([cf]),/fail index/)
  assert.equal(read().revision,0)
  assert.equal(db.sqlQuery('SELECT count(*) n FROM typed_heads')[0].n,0)
  db.sqlExec('DROP TRIGGER abort_import')
  apply([cf])
  assert.equal(read().revision,1)
})

test('preserves numeric contest indices and rejects ambiguous pre-existing mirror ownership',t=>{
  const {db,apply,read}=setup(t)
  const numeric={...cf,externalId:'92101',contest:'921',url:'https://codeforces.com/problemset/problem/921/01'}
  apply([numeric])
  assert.equal(read().listings[0].externalId,'92101')
  const prev=new AlgorithmCatalog(db,'unit').apply({
    problems:['a','b'].map(id=>({id,title:'t',topicIds:[]})),
    listings:[cf,lg].map(({site,externalId,url},i)=>({site,externalId,url,id:String(i),problemId:i?'a':'b'})),
  },1)
  assert.throws(()=>apply([cf,lg],2),/CONFLICT/)
  assert.deepEqual(read(),prev)
})
