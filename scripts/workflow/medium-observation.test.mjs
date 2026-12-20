import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngineKernels } from '../../packages/uniengine/dist/kernels/index.js'
import { UniditSidecarEngine } from '../../packages/uniengine/dist/unidit/index.js'
import { openForms } from './forms-core.mjs'

import {observationMap,observationType} from './medium-observation.mjs'

test('only selected, correctly typed cells can populate the observation template and its independent map',t=>{
  const root = mkdtempSync(join(tmpdir(),'union-observation-'))
  const kernels = createEngineKernels({workspaceRoot:root,dbPath:join(root,'types.sqlite')})
  const store = openForms({directory:root,seed:true})
  t.after(()=>{store.close();kernels.dispose();rmSync(root,{recursive:true,force:true})})
  const engine = new UniditSidecarEngine(kernels)
  engine.types.upsertType(observationType)
  const select = (column) => store.search('',column).find(cell=>cell.id==='r1').medium
  const entries = ['label','count','ratio','verified','observed','missing'].map(role=>({role,medium:select(role)}))
  const compose = items => observationMap(engine.types,items)
  const raw = compose(entries)
  assert.doesNotMatch(raw,/细胞呼吸|隐藏备注|source\.sqlite/)
  const nodes = store.nodes(raw)
  const values = nodes.filter(node => node.medium.value.type !== 'text')
  assert.deepEqual(values.map(node=>node.medium.value),[
    {type:'integer',value:0},{type:'number',value:0.125},{type:'boolean',value:false},
    {type:'date',value:'2024-02-29'},{type:'null',value:null},
  ])
  assert.equal(nodes[0].medium.typeId,'observation')
  assert.equal(nodes[0].text,'光合作用')
  assert.throws(()=>compose(entries.slice(0,5)),/missing/)
  assert.throws(()=>compose([...entries,entries[1]]),/count/)
  assert.throws(()=>compose(entries.map(entry=>entry.role==='count'?{role:'count',medium:select('ratio')}:entry)),/integer/)
  assert.throws(()=>compose([{role:'label',medium:{version:1,ref:'unimap://doc/a?node=b'}},...entries.slice(1)]),
    {code:'UNRESOLVED_REFERENCE'})
  const plan = store.preview({raw,nodeId:values[2].id,target:'notes',operation:'only-one'})
  assert.deepEqual(plan.medium.value,{type:'boolean',value:false})
  assert.doesNotMatch(JSON.stringify(plan),/光合作用|2024-02-29|0\.125/)
  store.confirm(plan)
  assert.deepEqual(store.lookup('')[0].medium,plan.medium)
})
