import test from 'node:test'
import assert from 'node:assert/strict'
import * as api from '../dist/medium/index.js'

test('literal payloads stay distinct through JSON and are only parsed with a declared type',()=>{
  for (const [type,value,text] of [
    ['text','001','001'],['text','',''],['text','false','false'],['text','null','null'],
    ['integer',0,'0'],['integer',-42,'-42'],['number',0.25,'0.25'],['number',1,'1'],
    ['boolean',false,'false'],['boolean',true,'true'],['date','2024-02-29','2024-02-29'],['null',null,'null'],
  ]) {
    const expected = {type,value}
    assert.deepEqual(api.basic(type,value),expected)
    assert.deepEqual(api.readBasic(JSON.parse(JSON.stringify(expected))),expected)
    assert.deepEqual(api.parseBasic(type,text),expected)
    assert.equal(api.formatBasic(expected),text)
  }
  assert.deepEqual(api.parseBasic('number','1.0'),{type:'number', value:1})
  assert.deepEqual(api.parseBasic('number','-2.5e-1'),{type:'number', value:-0.25})
})

test('invalid declarations, missing fields and implicit conversion fail at the wire boundary',()=>{
  for (const [type,value] of [
    ['integer','1'],['integer',0.5],['integer',2**53],['text',false],['text','\ud800'],['boolean',1],
    ['number','2'],['number',NaN],['number',Infinity],['date','2025-02-29'],['date','1900-02-29'],
    ['date','2024-04-31'],['date','2024-2-01'],['date','2025-12-31T00:00Z'],['date','0000-01-01'],
    ['null','null'],['null',undefined],['concept','test'],['ref','unimap://doc/d?node=x'],
  ]) assert.throws(()=>api.basic(type,value),{code:'INVALID_VALUE'})
  for(const bad of [null,[],{}, {type:'null'}, {type:'integer',value:1,other:true},
    Object.create({type:'text',value:'hidden'})]) {
    assert.throws(()=>api.readBasic(bad),{code:'INVALID_VALUE'})
  }
  for(const [type,text] of [['boolean','1'],['boolean','FALSE'],['integer','01'],['integer','3.0'],
    ['number','3.2kg'],['number','0x11'],['number',' '],['number','1e999'],['number','1e-400'],
    ['null',''],['text',true]]) assert.throws(()=>api.parseBasic(type,text),{code:'INVALID_VALUE'})
})

test('a reference can stand alone, a value may carry provenance, and a label never provides a value',()=>{
  const ref = 'unidataset://tables/terms#cell=r1:label'
  const pointer = {version:1,ref}
  assert.deepEqual(api.readSelectionMedium(pointer),pointer)
  assert.throws(()=>api.requireValue(pointer),{code:'UNRESOLVED_REFERENCE'})
  const typed = {version:1,value:{type:'boolean',value:false},source:{uri:ref,version:'snapshot-7'},typeId:'task'}
  assert.deepEqual(api.readSelectionMedium(typed),typed)
  assert.deepEqual(api.requireValue(typed),typed.value)
  assert.deepEqual(api.requireValue({version:1,value:{type:'null',value:null}}),{type:'null',value:null})
  for(const bad of [{version:1,typeId:'concept'}, {...typed,version:2}, {...typed,ref}, {...typed,source:{uri:ref}},
    {...typed,value:'false'}, {...typed,typeId:''},{...typed,source:{uri:ref,version:'v',token:'forbidden'}},
    {version:1,ref:'file:///tmp/data'},{version:1,ref:'unimap://doc/id?node='}, {...pointer,body:'copied'}]) {
    assert.throws(()=>api.readSelectionMedium(bad),{code:'INVALID_VALUE'})
  }
})

test('Medium pointers select one unambiguous anchor and cannot carry extra parameters', () => {
  const read = ref => api.readSelectionMedium({ version: 1, ref })
  for (const uri of [
    'unimap://doc/d?tree=root', 'onelook://doc/d?node=a%20b',
    'unidataset://tables/t#cell=r1:count', 'unidataset://tables/t#row=r1',
    'unidataset://tables/t#slice=selected', 'unidataset://tables/t#view=filtered',
    'unidataset://literature/p#page=0', 'unidataset://literature/p#clip=quote',
    'unidataset://code/c#L1-L3', 'unidataset://code/c#L2', 'unidoc://doc/d#block=one',
  ]) assert.equal(read(uri).ref, uri)
  for (const uri of [
    'unidataset://tables/t', 'unidoc://doc/d#block=%20', 'unidoc://doc/d#block=%ZZ',
    'unimap://doc/d?node=a&node=b', 'unimap://doc/d?node=a&tree=b',
    'unidataset://tables/t#cell=r1:count&other=extra', 'unidataset://tables/t#cell=r1:%20',
    'unidataset://tables/t#token=x', 'unidataset://literature/p#page=-1',
    'unidataset://code/c#L7-L1', 'unidataset://code/c#L0', 'unimap://doc/d?node=%00',
  ]) assert.throws(() => read(uri), { code: 'INVALID_VALUE' }, uri)
})

test('selection envelopes and core values share validation without accepting mixed wire formats or getters', () => {
  const value = { type:'integer', value:0 }
  const selection = { version:1, value }
  const scalar = { v:1, kind:'value', ...value }
  assert.throws(() => api.readMedium(selection), {code:'UNSUPPORTED_VERSION'})
  assert.throws(() => api.readSelectionMedium(scalar), {code:'INVALID_VALUE'})
  for (const type of ['text','number','integer','boolean','null','date']) {
    const invalid = { type, value:type === 'text' ? '\ud800' : 'not-a-value' }
    assert.throws(() => api.readMedium({v:1, kind:'value', ...invalid}), {code:'INVALID_VALUE'})
    assert.throws(() => api.readSelectionMedium({version:1,value:invalid}), {code:'INVALID_VALUE'})
  }
  let reads = 0
  const access = {type:'integer', get value() { reads++; return 1 }}
  assert.throws(() => api.readSelectionMedium({version:1,value:access}), {code:'INVALID_VALUE'})
  assert.equal(reads,0)
})
