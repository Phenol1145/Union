import test from 'node:test'
import assert from 'node:assert/strict'
import { DbKernel } from '../dist/kernels/index.js'
import { AlgorithmCatalog } from '../dist/algorithms/index.js'
import { queryPublicProblems } from '../dist/algorithms/publicQuery.js'

test('query nodes reuse one immutable public selection index until the database, workspace or graph changes',t=>{
  class CountedDb extends DbKernel {
    reads=0
    override sqlQuery<T=Record<string,unknown>>(sql:string,params?:Parameters<DbKernel['sqlQuery']>[1]) {
      if (sql.includes('FROM typed_revisions')) this.reads++
      return super.sqlQuery<T>(sql,params)
    }
  }
  const db=new CountedDb()
  const other=new CountedDb()
  t.after(()=>{db.close();other.close()})
  function seed(kernel:CountedDb,workspace:string,title:string) {
    const catalog=new AlgorithmCatalog(kernel,workspace)
    catalog.apply({
      topics:[{id:'math',name:'Math'}],
      problems:[{id:'x',title,topicIds:['math'],statement:'private'}],
      listings:[{id:'a',problemId:'x',site:'codeforces',externalId:'4A',url:'https://codeforces.com/problemset/problem/4/A'}],
    },0)
    return catalog
  }
  const catalog=seed(db,'a','A')
  seed(db,'b','B')
  seed(other,'a','Other')
  function read(kernel:CountedDb, vaultRoot:string, filter={}) {
    const kernels={db:kernel,vault:{vaultRoot}} as unknown as Parameters<typeof queryPublicProblems>[0]
    return queryPublicProblems(kernels,filter).problems[0]
  }
  const first=read(db,'a')
  assert.equal(first.title,'A')
  assert.equal('statement' in first,false)
  first.topics[0].name='mutated'
  first.listings[0].externalId='mutated'
  const count=db.reads
  const again=read(db,'a',{site:'codeforces',topicId:'math'})
  assert.equal(again.topics[0].name,'Math')
  assert.equal(again.listings[0].externalId,'4A')
  assert.equal(db.reads,count,'second filter reloaded graph')
  assert.equal(read(other,'a').title,'Other')
  assert.equal(read(db,'b').title,'B')
  assert.equal(read(db,'a').title,'A')
  catalog.apply({problems:[{id:'x',title:'new A',topicIds:['math']}]},1)
  assert.equal(read(db,'a').title,'new A')
})
