import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { lower, equivalent, type Signature, type OpenGraph } from '../dist/graph.js'

const pin = { workspace:'lab', id:'stream-signature', revision:'v1' }
const sig: Signature = { pin, types:['stream','bit'], ops:[
  { id:'head', inputs:['stream'], output:'bit' },
  { id:'tail', inputs:['stream'], output:'stream' },
  { id:'cons', inputs:['bit','stream'], output:'stream' },
  { id:'and', inputs:['bit','bit'], output:'bit' },
  { id:'zero', inputs:[], output:'bit' },
] }
const raw: OpenGraph = { signature:pin, inputs:[{ id:'s', type:'stream' }],
  nodes:[{id:'z',op:'cons',args:['h','t']},{id:'h',op:'head',args:['s']},{id:'t',op:'tail',args:['s']}],
  outputs:[{source:'z', type:'stream'}] }

test('a DAG becomes newest-first Lean slots, preserving order and multiplicity',()=>{
  assert.deepEqual(lower(sig,raw),{rows:[{op:'head',args:[0]},{op:'tail',args:[1]},
    {op:'cons',args:[1,0]}],outputs:[0]})
  assert.ok(!equivalent(sig,raw,{...raw,nodes:[],outputs:[{source:'s',type:'stream'}]}))
  const c: OpenGraph = {signature:pin,inputs:[],nodes:[{id:'z',op:'zero',args:[]}],
    outputs:[{type:'bit',source:'z'},{type:'bit',source:'z'}]}
  assert.deepEqual(lower(sig,c),{rows:[{op:'zero',args:[]}],outputs:[0,0]})
  assert.ok(equivalent(sig,{...c,outputs:[]},{...c,nodes:[],outputs:[]}))
})

test('normal form ignores sharing, unreachable valid nodes, internal labels and topological schedule',()=>{
  const f: OpenGraph = { ...raw,nodes:raw.nodes.slice(1),
    outputs:[{source:'h',type:'bit'},{source:'h',type:'bit'}] }
  const g: OpenGraph = { ...raw,nodes:[{id:'a',op:'head',args:['s']},{id:'b',op:'head',args:['s']}],
    outputs:[{source:'a',type:'bit'},{source:'b',type:'bit'}] }
  assert.ok(equivalent(sig,f,g))
  assert.ok(equivalent(sig,raw,{...raw,nodes:[...raw.nodes].reverse()}))
  const x: OpenGraph = {signature:pin,inputs:[{id:'a',type:'bit'},{id:'b',type:'bit'}],nodes:[],
    outputs:[{source:'a',type:'bit'},{source:'b',type:'bit'}]}
  assert.ok(!equivalent(sig,x,{...x,outputs:[...x.outputs].reverse()}))
  assert.ok(!equivalent(sig,x,{...x,inputs:[...x.inputs].reverse()}))
  assert.ok(!equivalent(sig,x,{...x,outputs:[]}))
  assert.ok(!equivalent(sig,x,{...x,inputs:x.inputs.map(p=>({...p,type:'stream'})),
    outputs:x.outputs.map(p=>({...p,type:'stream'}))}))
})

test('graph IDs round-trip through the same UTF-8 text keys as the SQLite index',()=>{
  for (const id of ['a\0b','\uD800','\uDC00']) {
    assert.throws(()=>lower(sig,{...raw,nodes:[{id,op:'zero',args:[]}],outputs:[]}),{code:'INVALID_ID'})
  }
  assert.doesNotThrow(()=>lower(sig,{...raw,nodes:[{id:'𝕊',op:'zero',args:[]}],outputs:[]}))
})

test('validate all records before quotienting, including dead nodes',()=>{
  function bad(code:string, patch:Partial<OpenGraph>) {
    assert.throws(()=>lower(sig,{...raw,...patch}),{code})
  }
  bad('STALE_SIGNATURE',{signature:{...pin,revision:'v2'}})
  bad('STALE_SIGNATURE',{signature:{...pin,workspace:'other'}})
  bad('DUPLICATE',{nodes:[...raw.nodes,raw.nodes[0]]})
  bad('DUPLICATE',{nodes:[...raw.nodes,{id:'s',op:'zero',args:[]}]})
  bad('UNKNOWN_TYPE',{inputs:[{id:'s',type:'ghost'}]})
  bad('UNKNOWN_OPERATOR',{nodes:[...raw.nodes,{id:'w',op:'notDeclared',args:[]}]})
  bad('ARITY',{nodes:[...raw.nodes,{id:'w',op:'and',args:['h']}]})
  bad('TYPE',{nodes:[{...raw.nodes[0],args:['t','h']},...raw.nodes.slice(1)]})
  bad('TYPE',{outputs:[{source:'s',type:'bit'}]})
  bad('MISSING',{outputs:[{source:'?',type:'bit'}]})
  bad('MISSING',{nodes:[{id:'z',op:'tail',args:['?']}]})
  bad('CYCLE',{nodes:[{id:'z',op:'tail',args:['z']}]})
  bad('CYCLE',{nodes:[...raw.nodes,{id:'x',op:'tail',args:['y']},{id:'y',op:'tail',args:['x']}]})
  assert.throws(()=>lower({...sig,ops:[...sig.ops,sig.ops[0]]},raw),{code:'DUPLICATE'})
})

test('20k levels of repeated sharing avoid recursive or exponential normalization',()=>{
  const n=20000
  const diamond:OpenGraph = {signature:pin,inputs:[{id:'0',type:'bit'}],
    nodes:Array.from({length:n},(_,i)=>({id:String(i+1),op:'and',args:[String(i),String(i)]})),
    outputs:[{source:String(n),type:'bit'}]}
  assert.ok(equivalent(sig,diamond,{...diamond,nodes:[...diamond.nodes].reverse()}))
  assert.ok(!equivalent(sig,diamond,{...diamond,outputs:[{source:String(n-1),type:'bit'}]}))
})

test('indexed comparison agrees with independent tree expansion on small DAGs',()=>{
  let seed=17773
  function draw(n:number) {
    seed=(Math.imul(1664525,seed)+1013904223)>>>0
    return Math.floor(seed/4294967296*n)
  }
  for (let trial=0; trial<512; trial++) {
    const env=['x','y']
    const inputs=env.map(id=>({type:'bit',id}))
    const nodes=Array.from({length:8},(_,i)=>{
      const id='n'+i, args=[env[draw(env.length)],env[draw(env.length)]]
      env.push(id)
      return {id,op:'and',args}
    })
    const expected=new Map([['x','x'],['y','y']])
    for (const node of nodes) expected.set(node.id,'('+node.args.map(a=>expected.get(a)).join(',')+')')
    const program=(source:string):OpenGraph=>({signature:pin,inputs,nodes,outputs:[{source,type:'bit'}]})
    const a=env[draw(env.length)],b=trial%2 ? a : env[draw(env.length)]
    const left=program(a),right={...program(b),nodes:[...nodes].reverse()}
    assert.equal(equivalent(sig,left,right),expected.get(a)===expected.get(b))
    const compiled=lower(sig,right)
    const stack=['x','y']
    for (const row of compiled.rows) stack.unshift('('+row.args.map(i=>stack[i]).join(',')+')')
    assert.equal(stack[compiled.outputs[0]],expected.get(b))
  }
})

test('pinned Lean checks the graph calculus, raw slots, arbitrary streams and cache invalidation',t=>{
  const cwd=new URL('../',import.meta.url)
  const toolchain=readFileSync(new URL('lean-toolchain',cwd),'utf8').trim()
  const out=mkdtempSync(join(tmpdir(),'union-graph-'))
  t.after(()=>rmSync(out,{recursive:true,force:true}))
  mkdirSync(join(out,'Union'))
  const lean=(...args:string[])=>{
    const r=spawnSync('lean',['-j1','-DwarningAsError=true',...args],{
      cwd,env:{...process.env,ELAN_TOOLCHAIN:toolchain,ELAN_NO_NET:'1',LEAN_PATH:out},
      encoding:'utf8',timeout:60000,
    })
    assert.ifError(r.error)
    assert.equal(r.status,0,r.stdout+r.stderr)
    return r.stdout
  }
  assert.ok(lean('--version').includes('version '+toolchain.split(':v')[1]+','))
  for(const name of ['GraphConstruction','GraphElab','GraphDomain','GraphImpact','GraphConsequence']) {
    lean('-o',join(out,'Union',name+'.olean'),'Union/'+name+'.lean')
  }
  const fixture = JSON.parse(lean('test/GraphRules.lean'))
  const streamPin = { ...pin,id:'stream-only' }
  const streams = { ...sig, pin:streamPin, ops:sig.ops.slice(0,3) }
  assert.deepEqual(lower(streams,{ ...raw,signature:streamPin }),fixture)
  lean('test/GraphBatch.lean')
})
