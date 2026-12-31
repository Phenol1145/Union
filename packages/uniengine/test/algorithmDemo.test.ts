import assert from 'node:assert/strict'
import test from 'node:test'
import { createEngineHost } from '@uni/engine-host'
import { createGateway } from '../../unigateway/src/router.mjs'
import { createGraphPlugin, graphManifest } from '@uni/unidataengine/db'
import { DbKernel } from '@uni/unidataengine/kernels'
import { AlgorithmTensorStore, algorithmTemplates, schemaIds } from '@uni/unidataengine/algorithms'
import { runAlgorithmDemo } from '../../../scripts/workflow/algorithm-catalog.mjs'

test('the three site views share two problems and a tensor cell opens the original via abstract.graph',async t=>{
  const db=new DbKernel()
  const {snapshot,queries,tensors}=runAlgorithmDemo(db)
  assert.deepEqual(algorithmTemplates.map(row=>row.id),Object.values(schemaIds))
  assert.equal(snapshot.problems.length,2)
  assert.equal(snapshot.listings.length,3)
  assert.deepEqual(queries.mathAndParity,[{problemId:'watermelon',title:'Watermelon',listingIds:['cf-4a','lg-cf4a']}])
  assert.deepEqual(queries.acceptedOnLuogu,[])
  assert.deepEqual(queries.acceptedOnCodeforces,queries.bySite.codeforces)
  assert.equal(queries.bySite.leetcode[0].title,'Two Sum')
  assert.deepEqual(queries.bySite.luogu[0].listingIds,['lg-cf4a'])
  assert.equal(tensors.topic.cells.length,6)
  const workspace=snapshot.workspace
  const store=new AlgorithmTensorStore(db,workspace)
  const topic=store.read('topic')
  const choice=topic.ref(topic.slice({site:['luogu']})[0].id,'pinned')
  const approved=[graphManifest]
  const gateway=createGateway({approved})
  const host=createEngineHost({id:'unidataengine',approved,gateway})
  t.after(async()=>{await host.stop();gateway.close();db.close()})
  const actor={userId:'demo',workspaceId:workspace}
  let authorized=true
  await host.start([createGraphPlugin({db,workspace,
    authorize:request=>request.userId===actor.userId && /^algorithm-(topic|problem)\//.test(request.pin.id),
    authorizeCell:request=>authorized && request.tensorId===topic.id && request.elementId===choice.elementId,
    resolveCell:(_,ref)=>store.resolve(ref),
  })])
  const session=gateway.open({...actor,entry:'workflow'})
  const op=graphManifest.operations.find(op=>op.method==='followCell')
  gateway.grant({...actor,id:op.id,operationId:op.id,permissions:op.permissions})
  const follow=()=>session.call({ns:'abstract.graph',method:'followCell',params:choice})
  const result=await follow()
  assert.deepEqual(result.pin,snapshot.problemPins.watermelon)
  assert.equal(JSON.parse(result.contentJson).schema.id,schemaIds.problems)
  assert.doesNotMatch(result.contentJson,/accountId|notes|verdict/)
  authorized=false
  await assert.rejects(follow(),{code:'FORBIDDEN'})
})
