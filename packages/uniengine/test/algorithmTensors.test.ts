import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DbKernel, TypedGraph } from '@uni/unidataengine/kernels'
import { AlgorithmCatalog, AlgorithmTensorStore } from '@uni/unidataengine/algorithms'

function fixture(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'algorithm-tensors-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  function open() {
    const db = new DbKernel({path:join(folder,'isolated.sqlite')})
    t.after(() => db.close())
    return {db, catalog:new AlgorithmCatalog(db,'lab'), store:new AlgorithmTensorStore(db,'lab','a')}
  }
  const first = open()
  const data = {
    problems:[{id:'p',title:'Pair',topicIds:[]}],
    listings:[{id:'l',site:'luogu',externalId:'001',url:'https://example.invalid/001',problemId:'p'}],
    progress:[{accountId:'a',listingId:'l',state:'accepted',review:true,notes:'private'}],
  }
  return {...first,open,data}
}

test('derived tensors survive reopen, obey account scope and never serve a stale live reference', t => {
  const {db,store,catalog,open,data}=fixture(t)
  assert.equal(store.read('topic'),undefined)
  assert.throws(()=>store.rebuild(0),/EMPTY_CATALOG/)
  const one=catalog.apply(data,0)
  const index=store.rebuild(1)
  const live=index.byTopic.ref(index.byTopic.at(0,0,0).id,'live')
  const pinned={...live,revision:1}
  const personal=index.byProgress.ref('l','pinned')
  store.rebuild(1)
  db.close()
  const reopened=open()
  const restored=reopened.store
  const graph=new TypedGraph(reopened.db)
  const cell=restored.resolve(live)
  assert.deepEqual(cell.value.target,one.problemPins.p)
  assert.equal(graph.read(cell.value.target).schema.id,'algorithm-problem')
  assert.equal(restored.read('progress').at(0,0,0).at[0],'accepted')
  assert.deepEqual(restored.resolve(personal).value.target,one.listingPins.l)
  for (const account of [undefined,'b']) {
    const other=new AlgorithmTensorStore(reopened.db,'lab',account)
    assert.equal(other.resolve(personal),undefined)
    assert.deepEqual(other.resolve(pinned),cell)
  }
  assert.equal(new AlgorithmTensorStore(reopened.db,'elsewhere','a').resolve(pinned),undefined)
  const two=reopened.catalog.apply({problems:[{...data.problems[0],title:'Edited'}]},1)
  assert.equal(restored.resolve(live),undefined)
  assert.deepEqual(restored.resolve(pinned),cell)
  assert.throws(()=>restored.rebuild(1),/STALE_HEAD/)
  restored.rebuild(2)
  assert.deepEqual(restored.resolve(live).value.target,two.problemPins.p)
  assert.deepEqual(restored.resolve(pinned),cell)
  assert.deepEqual(restored.read('topic',1).toJSON(),index.byTopic.toJSON())
})

test('failure while publishing a set of indexes leaves the graph intact without a partial set', t => {
  const {db,store,catalog,data}=fixture(t)
  const one=catalog.apply(data,0)
  db.sqlExec("CREATE TRIGGER fail_index BEFORE INSERT ON algorithm_tensor_versions WHEN NEW.tensor_id LIKE 'algorithm.progress.%' BEGIN SELECT RAISE(ABORT,'simulated'); END")
  assert.throws(()=>store.rebuild(1),/simulated/)
  assert.deepEqual(catalog.read(),one)
  for (const view of ['topic','difficulty','contest','progress']) assert.equal(store.read(view),undefined)
  db.sqlExec('DROP TRIGGER fail_index')
  store.rebuild(1)
  assert.equal(store.read('topic').revision,1)
  const rows=db.sqlQuery('SELECT * FROM algorithm_tensor_versions')
  assert.equal(rows.length,4)
  assert.doesNotMatch(JSON.stringify(rows),/private/)
})
