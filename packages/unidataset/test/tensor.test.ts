import assert from 'node:assert/strict'
import test from 'node:test'
import * as model from '../dist/index.js'

function axis(id: string,...labels: string[]) {
  return {id,items:labels.map((label,i)=>({id:id+i,label}))}
}
const val=(value:number)=>({v:1 as const,kind:'value' as const,type:'integer' as const,value})
const cell=(id:string,at:string[],value:number)=>({id,at,value:val(value)})
const axes=[axis('x','A','A'),axis('y','B','C'),axis('z','D','E')]
const source={id:'obs',axes,cells:[cell('q',['x1','y1','z0'],7),cell('p',['x0','y1','z0'],2)]}

test('a vector distinguishes an absent term from explicit null; axes can be empty',()=>{
  assert.equal(typeof model.createTensor,'function')
  const t=model.createTensor({id:'v',axes:[axes[0]],cells:[
    {id:'n',at:['x0'],value:{v:1,kind:'value',type:'null',value:null}},
  ]})
  assert.equal(t.at(0)?.value.kind,'value')
  assert.deepEqual(t.at(0)?.value,{v:1,kind:'value',type:'null',value:null})
  assert.equal(t.at(1),undefined)
  assert.throws(()=>t.at(2),/RANGE/)
  assert.throws(()=>t.at(0,1),/RANK/)
  const empty=model.createTensor({id:'empty',axes:[axis('x')],cells:[]})
  assert.deepEqual(empty.slice({}),[])
  assert.throws(()=>empty.at(0),/RANGE/)
})
test('3D slice follows axis order independently of element insertion and duplicate labels',()=>{
  const t=model.createTensor(source)
  assert.equal(t.at(1,1,0)?.id,'q')
  assert.deepEqual(t.slice({z:['z0'],y:['y1']}).map(c=>c.id),['p','q'])
  assert.deepEqual(t.slice({x:['x1'],z:['z1']}),[])
  assert.throws(()=>t.slice({bad:['x0']}),/AXIS/)
  assert.throws(()=>t.slice({x:['x0','x0']}),/DUPLICATE/)
  assert.throws(()=>t.slice({x:['y0']}),/RANGE/)
  const reordered=t.edit(1,{kind:'move',axis:'x',item:'x0',to:1})
  assert.deepEqual(reordered.slice({}).map(c=>c.id),['q','p'])
  assert.equal(t.at(0,1,0)?.id,'p')
  assert.equal(reordered.at(0,1,0)?.id,'q')
  assert.throws(()=>reordered.edit(1,{kind:'move',axis:'x',item:'x0',to:0}),/STALE/)
  assert.ok(Object.isFrozen(t.at(1,1,0)?.value))
})
test('stable element refs survive reordering and reopen; deleting and reusing coordinates cannot rebind',()=>{
  const t=model.createTensor(source)
  const live=t.ref('q','live'), pinned=t.ref('q','pinned')
  const updated=t.edit(1,{kind:'write',at:['x1','y1','z0'],value:val(17)})
  const reopened=model.readTensor(JSON.parse(JSON.stringify(updated)))
  assert.deepEqual(reopened.resolve(live)?.value,val(17))
  assert.equal(reopened.resolve(pinned),undefined)
  assert.deepEqual(t.resolve(pinned)?.value,val(7))
  assert.equal(reopened.resolve({...live,tensorId:'another'}),undefined)
  const removed=reopened.edit(2,{kind:'delete',axis:'x',item:'x1'})
  const added=removed.edit(3,{kind:'insert',axis:'x',at:1,item:{id:'x1',label:'A'}})
  const replaced=added.edit(4,{kind:'write',at:['x1','y1','z0'],value:val(4)})
  assert.deepEqual(replaced.at(1,1,0)?.value,val(4))
  assert.equal(replaced.resolve(live),undefined)
  assert.throws(()=>replaced.ref('q','live'),/MISSING/)
})
test('invalid tensor data is rejected before edits or loading',()=>{
  const t=model.createTensor(source)
  for(const invalid of [
    {...source,axes:[axes[0],axes[0]]},
    {...source,cells:[source.cells[0],{...source.cells[1],id:'q'}]},
    {...source,cells:[source.cells[0],{...source.cells[0],id:'x'}]},
    {...source,cells:[cell('x',['x0','y1','absent'],8)]},
    {...source,cells:[cell('n',['x0','y1','z0'],1.1)]},
  ]) assert.throws(()=>model.createTensor(invalid))
  assert.throws(()=>model.readTensor({...t.toJSON(),revision:0}))
  assert.throws(()=>t.edit(1,{kind:'write',at:['x0','y1','z0'],value:val(0.2)}))
  assert.throws(()=>t.edit(1,{kind:'move',axis:'y',item:'missing',to:0}))
  assert.throws(()=>t.edit(1,{kind:'insert',axis:'z',item:{id:'z1',label:'new'},at:0}))
})

test('TableDB and dataset envelopes map to two axes with stable identities, raw code, formula and graph references',()=>{
  const ref={v:1,kind:'ref',target:{workspace:'w',id:'object',revision:'7'},selection:{kind:'object'}}
  const columns=[{id:'a',name:'A'},{id:'b',name:'A'},{id:'c',name:'graph'},{id:'d',name:'optional'}]
  const row={id:'r',cells:{a:'a\r\nb\r\n',b:'x^2',c:ref},cellTypes:{a:{kind:'code',language:'js'},b:{kind:'formula'}}}
  const raw={id:'d',columns,rows:[row,{id:'s',cells:{a:null}}]}
  const backup=JSON.stringify(raw)
  const t=model.tableTensor(raw)
  assert.deepEqual(t.at(0,0)?.format,{kind:'code',language:'js'})
  assert.deepEqual(t.at(0,1)?.format,{kind:'formula'})
  assert.deepEqual(t.at(0,2)?.value,ref)
  assert.equal(t.at(0,3),undefined)
  assert.deepEqual(t.at(1,0)?.value,{v:1,kind:'value',type:'null',value:null})
  const original=t.ref(t.at(0,0)!.id,'live')
  const next=model.tableTensor({...raw,columns:columns.slice().reverse(),rows:raw.rows.slice().reverse()},t)
  assert.deepEqual(next.resolve(original),next.at(1,3))
  assert.equal(JSON.stringify(raw),backup)
  assert.throws(()=>model.tableTensor({...raw,rows:[row,row]}))
  const env={meta:{id:'d',version:7},payload:{columns:[{id:'id1',key:'id2',label:'score',type:'integer'}],
    rows:[{id:'r',cells:{id2:2}}]}}
  assert.deepEqual(model.tableTensor(env).at(0,0)?.value,val(2))
  assert.throws(()=>model.tableTensor({...env,payload:{...env.payload,rows:[{id:'r',cells:{id2:'2'}}]}}))
  assert.throws(()=>model.tableTensor({...raw,columns:columns.slice(1)}))
})
