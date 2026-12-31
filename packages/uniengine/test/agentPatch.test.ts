import test from 'node:test'
import assert from 'node:assert/strict'
import { tableTensor } from '@uni/unidataset'
import { applyAgentPatch, validateAgentDataset } from '../dist/dataset/agentPatch.js'

const code = {kind:'code',language:'python'}
const formula = {kind:'formula'}
const ref = {v:1,kind:'ref',target:{workspace:'w',id:'g',revision:'1'},selection:{kind:'object'}}
const table = {
  id:'notes',name:'Notes',columns:[{id:'x#1'},{id:'y'},{id:'p'}],
  rows:[{id:'other',cells:{y:'same'}},{id:'r:1',cells:{'x#1':'x',y:'',p:ref},cellTypes:{'x#1':formula}}],
}
const set = {op:'setCell',rowId:'r:1',columnId:'x#1',value:'y'}
const graph = {
  id:'g',nodes:[{id:'a',label:'A',properties:{note:'keep'}},{id:'b',label:'B'}],
  edges:[{id:'ab',source:'a',target:'b',directed:true,label:'before'}],
  clusters:[{id:'c',label:'main',nodeIds:['a']}],
}
const patch = (data:unknown, operations:unknown) => applyAgentPatch('tables',data,operations) as any
const edit = (data:unknown, operations:unknown) => applyAgentPatch('graphs',data,operations) as any

test('full save binds the exact category and ID, with no storage, system or identity metadata',()=>{
  const before=structuredClone(table)
  const validate=(data:unknown)=>validateAgentDataset('tables','notes',data)
  const typed={meta:{id:'notes',version:1,category:'tables'},payload:{
    columns:[{id:'c',key:'f',type:'text'}],rows:[{id:'r',cells:{f:'x'},cellTypes:{f:formula}}]}}
  assert.equal(validate(table),undefined)
  assert.equal(validate(typed),undefined)
  assert.deepEqual(table,before)
  assert.equal(typed.meta.version,1)
  for (const raw of [{...table,id:'other'},{...table,id:undefined},{...table,category:'graphs'},
    {...table,filePath:'outside'},{...table,tensorBinding:null},{...table,systemTable:true},{...table,pointerId:'owned'},
    {...table,nodes:[],edges:[]},{...typed,rows:[],columns:[]},{...typed,payload:{...typed.payload,filePath:'other'}},
    {...table,rows:[...table.rows,table.rows[0]]},{...table,rows:[{id:'r',cells:{unknown:1}}]},
    {...table,rows:[{id:'r',cells:{y:1},cellTypes:{y:code}}]},{...table,rows:[{id:'r',cells:{p:{kind:'ref'}}}]},
    {...typed,meta:{...typed.meta,id:'other'}},{...typed,id:'other'},{...typed,meta:{...typed.meta,category:'graphs'}},
    {...typed,payload:{...typed.payload,id:'other'}},{...typed,payload:{...typed.payload,tensorBinding:{}}}]){
    assert.throws(()=>validate(raw),TypeError)
  }
  for (const key of ['../notes','_system_unsafe','a#b','constructor','toString']){
    assert.throws(()=>validateAgentDataset('tables',key,{...table,id:key}),TypeError)
  }
  assert.throws(()=>validateAgentDataset('graphs','notes',table),TypeError)
  assert.throws(()=>validate({...table,...JSON.parse('{"constructor":{"prototype":{}}}')}),TypeError)
})

test('full graph save shares endpoint, cluster, member and edge validation with patches',()=>{
  const validate=(data:unknown)=>validateAgentDataset('graphs','g',data)
  validate(graph)
  validate({meta:{id:'g',category:'graphs',version:4},payload:graph})
  for(const bad of [{...graph,nodes:[...graph.nodes,graph.nodes[0]]},
    {...graph,clusters:[{id:'c',nodeIds:['a','a']}]},{...graph,clusters:[{id:'c',nodeIds:['missing']}]},
    {...graph,nodes:[{id:'a',label:42},graph.nodes[1]]},{...graph,edges:[...graph.edges,...graph.edges]},
    {...graph,columns:[],rows:[]},{...graph,nodes:[{...graph.nodes[0],typeIds:['missing']},graph.nodes[1]]},
    ...[{target:'missing'},{directed:[]},{label:false},{weight:'heavy'},{kind:'bad'}]
      .map(changes=>({...graph,edges:[{...graph.edges[0],...changes}]}))]){
    assert.throws(()=>validate(bad),TypeError)
  }
})

test('stable table coordinates preserve source, sparse cells, live tensor IDs and reference pins',()=>{
  const copy=structuredClone(table)
  const source='def f():\r\n    return 2\r\n'
  const operations=[set,{...set,columnId:'y',value:source,cellType:code},
    {...set,rowId:'other',value:null}]
  const next=patch(table,operations)
  assert.deepEqual(next,patch(table,operations))
  assert.deepEqual(table,copy)
  assert.deepEqual(next.rows[1],{id:'r:1',cells:{'x#1':'y',y:source,p:ref},cellTypes:{'x#1':formula,y:code}})
  assert.equal(next.rows[0].cells['x#1'],null)
  const old=tableTensor(table)
  const newer=tableTensor(next,old)
  assert.equal(old.at(1,0).id,newer.at(1,0).id)
  assert.deepEqual(newer.at(1,2),old.at(1,2))
  assert.deepEqual(newer.at(1,1).format,code)
  assert.deepEqual(patch(table,[{...set,value:42,cellType:null}]).rows[1],
    {id:'r:1',cells:{'x#1':42,y:'',p:ref}})
  next.rows[1].cells.p.target.id='detached'
  next.rows[1].cellTypes.y.language='changed'
  assert.deepEqual(table,copy)
  assert.equal(code.language,'python')
})

test('typed envelopes address column IDs, never storage keys or array offsets',()=>{
  const typed={
    meta:{id:'t',category:'tables',version:5},
    payload:{columns:[{id:'name',key:'k',type:'text'},{id:'count',key:'n',type:'integer'},
      {id:'date',key:'d',type:'date'}],rows:[{id:'r:1',cells:{k:'a',n:1,d:'2024-01-01'}}]},
  }
  const value=String.raw`\sqrt{A}`
  const next=patch(typed,[{...set,columnId:'name',value,cellType:formula},{...set,columnId:'count',value:2}])
  assert.deepEqual(next.meta,{...typed.meta,version:6})
  assert.deepEqual(next.payload.rows[0],{id:'r:1',cells:{k:value,n:2,d:'2024-01-01'},cellTypes:{k:formula}})
  assert.doesNotThrow(()=>tableTensor(next,tableTensor(typed)))
  for(const op of [{columnId:'k'},{columnId:'name',value:1},{columnId:'count',value:1.1},
    {columnId:'count',value:'1',cellType:formula},{columnId:'date',value:'2025-02-29'}]){
    assert.throws(()=>patch(typed,[{...set,...op}]),TypeError)
  }
  assert.throws(()=>patch({...typed,payload:{...typed.payload,columns:[...typed.payload.columns,{id:'other',key:'n'}]}},[set]))
})

test('rejects malformed or ambiguous coordinates, forged references, non-scalars and side effects',()=>{
  const copy=structuredClone(table)
  for(const op of [{op:'put'},{value:NaN},{value:Infinity},{value:{}},{value:ref},{value:['x']},
    {columnId:'p'},{rowId:0},{columnId:'x'},{cellType:{kind:'code',language:'../run'}},
    {cellType:{...code,run:true}},{cellType:{kind:'html'}},{value:1},{value:null},{value:undefined},
    {cellType:undefined},{path:'/rows/0'},{tensorBinding:{}},{elementId:'fake'},{filePath:'outside'}]){
    assert.throws(()=>patch(table,[{...set,...op}]),TypeError)
  }
  for(const data of [{...table,rows:[...table.rows,table.rows[1]]},{...table,columns:[...table.columns,table.columns[0]]},
    {...table,columns:[{id:'__proto__'}]}, {...table,rows:[{id:'r:1',cells:{},cellTypes:{y:formula}}]}]){
    assert.throws(()=>patch(data,[set]),TypeError)
  }
  for(const ops of [[],[set,set],Array(101).fill(set),[set,{...set,columnId:'missing'}],null,{},new Array(1)]){
    assert.throws(()=>patch(table,ops),TypeError)
  }
  assert.deepEqual(table,copy)
  assert.throws(()=>applyAgentPatch('docs' as never,table,[set]),TypeError)
})

test('ordered graph changes preserve unrelated metadata and enforce referential integrity',()=>{
  const before=structuredClone(graph)
  const next=edit(graph,[{op:'addNode',id:'x',label:'X',category:'lesson'},
    {op:'updateNode',id:'a',label:'New A'},{op:'updateEdge',id:'ab',target:'x',weight:0},
    {op:'deleteNode',id:'b'},{op:'addEdge',id:'xa',source:'x',target:'a',kind:'depends',directed:false}])
  assert.deepEqual(graph,before)
  assert.deepEqual(next.nodes,[{...graph.nodes[0],label:'New A'},{id:'x',label:'X',category:'lesson'}])
  assert.deepEqual(next.edges,[{...graph.edges[0],target:'x',weight:0},
    {id:'xa',source:'x',target:'a',kind:'depends',directed:false}])
  assert.deepEqual(next.clusters,graph.clusters)
  assert.deepEqual(edit(graph,[{op:'deleteEdge',id:'ab'},{op:'deleteNode',id:'b'}]).nodes,[graph.nodes[0]])
  const typed={meta:{id:'g',category:'graphs',version:1},payload:graph}
  const changed=edit(typed,[{op:'updateNode',id:'b',label:'B2'}])
  assert.equal(changed.meta.version,2)
  assert.equal(changed.payload.nodes[1].label,'B2')
})

test('rejects dangling edges, ambiguous graph IDs, stale endpoints, ID recycling and arbitrary mutation',()=>{
  const before=structuredClone(graph)
  const add={op:'addEdge',id:'new',source:'a',target:'b'}
  for(const op of [{op:'deleteNode',id:'a'},{op:'deleteNode',id:'b'},{op:'deleteNode',id:'missing'},
    {op:'addNode',id:'a',label:'duplicate'},{op:'addNode',id:'b2',label:''},{op:'updateNode',id:'a'},
    {op:'updateNode',id:'a',properties:{path:'anything'}},{...add,target:'unknown'},{...add,id:'ab'},
    {...add,directed:'true'},{...add,weight:Infinity},{...add,kind:'invalid'},{...add,path:'x'},
    {op:'updateEdge',id:'ab',source:'missing'},{op:'deleteEdge',id:'ab',target:'b'},set]){
    assert.throws(()=>edit(graph,[op]),TypeError)
  }
  assert.throws(()=>edit(graph,[{op:'deleteEdge',id:'ab'},{op:'deleteNode',id:'a'}]),TypeError)
  assert.throws(()=>edit(graph,[{op:'deleteEdge',id:'ab'},{...add,id:'ab'}]),TypeError)
  for(const data of [{...graph,edges:[...graph.edges,...graph.edges]},{...graph,nodes:[...graph.nodes,graph.nodes[0]]},
    {...graph,edges:[{...graph.edges[0],target:'missing'}]}]) assert.throws(()=>edit(data,[add]),TypeError)
  assert.deepEqual(graph,before)
})

test('canvas graphs keep from/to edges, valid type IDs and unique undirected relationships',()=>{
  const data={id:'canvas',nodeTypes:[{id:'kind'}],edgeTypes:[{id:'rel',directed:false}],bgMatrix:{},
    nodes:[{id:'a',label:'A',typeIds:['kind'],props:{note:'kept'}}],edges:[]}
  const add={op:'addNode',id:'b',label:'B',typeIds:['kind']}
  const edge={op:'addEdge',id:'ab',source:'a',target:'b',typeId:'rel'}
  const next=edit(data,[add,edge])
  validateAgentDataset('graphs','canvas',next)
  assert.deepEqual(next.nodes[1],{id:'b',label:'B',typeIds:['kind'],props:{}})
  assert.deepEqual(next.edges,[{id:'ab',typeId:'rel',from:'a',to:'b'}])
  for(const op of [{...edge,id:'ba',source:'b',target:'a'},{...edge,id:'bb',source:'b'},
    {...edge,id:'bad',typeId:'missing'},{...add,id:'z',typeIds:['unknown']},{op:'deleteNode',id:'b'}]){
    assert.throws(()=>edit(next,[op]),TypeError)
  }
})

test('data and instructions are inert JSON, including property descriptors and hostile IDs',()=>{
  let accessed=false
  const get=()=>{accessed=true; return 'malicious'}
  const getter=Object.defineProperty({...set},'value',{get,enumerable:true})
  const poison=JSON.parse('{"__proto__":{"bad":true}}')
  const proxy=new Proxy(set,{get})
  for(const op of [getter,proxy,{...set,...poison},Object.create(set),{...set,toJSON:get}]){
    assert.throws(()=>patch(table,[op]),TypeError)
  }
  assert.throws(()=>patch(Object.defineProperty({...table},'rows',{get,enumerable:true}),[set]),TypeError)
  assert.equal(accessed,false)
  for(const id of ['','..','../x','a/b','x\\y','__proto__','prototype','constructor','a\0','\ud800']){
    assert.throws(()=>edit(graph,[{op:'addNode',id,label:'x'}]),TypeError)
  }
  assert.equal(({} as any).bad,undefined)
})
