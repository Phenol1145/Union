import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createEngineKernels} from '../dist/kernels/index.js'
import {UniVault,VaultRegistry} from '../dist/vault/index.js'
import {UniGateway} from '../dist/gateway/index.js'
import {mountThinClientNamespaces} from '../dist/gateway/extend.js'

test('annotation reads are specific to the chosen Zotero item and use the authorized WebKernel transport', async t=>{
  const directory = mkdtempSync(join(tmpdir(),'union-annotation-'))
  const calls:string[] = []
  const kernels = createEngineKernels({workspaceRoot:directory,webPolicy:{transport:async url=>{
    calls.push(url)
    return Response.json([
      {key:'H1234567',version:2,meta:{hidden:'not needed'},data:{
        itemType:'annotation',parentItem:'Z1234567',annotationText:'text',private:'hidden',
      }},
      {key:'H1234568',data:{itemType:'annotation',parentItem:'A1234567',annotationText:'other'}},
      {key:'H1234569',data:{itemType:'attachment',parentItem:'Z1234567'}},
    ])
  }}})
  const vault = await UniVault.open({root:directory,registry:new VaultRegistry({registryPath:join(directory,'registry.json')})})
  const gateway = new UniGateway({services:{kernels,vault}})
  mountThinClientNamespaces(gateway)
  t.after(async()=>{await gateway.dispose();rmSync(directory,{recursive:true,force:true})})
  const invoke = (params:Record<string,string>)=>gateway.handle({id:'annotations',ns:'dataset',method:'zoteroAnnotations',params})
  for (const params of [{attachmentKey:'../path'},{attachmentKey:'Z1234567',url:'https://external.invalid'}]) {
    assert.equal((await invoke(params)).error?.code,'INVALID_PARAMS')
  }
  assert.deepEqual(calls,[])
  const response = await invoke({attachmentKey:'Z1234567'})
  assert.equal(response.ok,true)
  assert.deepEqual(calls,['http://127.0.0.1:23119/api/users/0/items/Z1234567/children?itemType=annotation&limit=500'])
  assert.deepEqual(response.result,[{key:'H1234567',version:2,
    data:{key:'H1234567',version:2,itemType:'annotation',annotationText:'text'}}])
})

test('an unconfigured annotation provider fails without trying an extension or system HTTP fallback', async t=>{
  const directory = mkdtempSync(join(tmpdir(),'union-annotation-'))
  const network = t.mock.method(globalThis,'fetch',async()=>Response.json([]))
  const kernels = createEngineKernels({workspaceRoot:directory})
  const vault = await UniVault.open({root:directory,registry:new VaultRegistry({registryPath:join(directory,'registry.json')})})
  const gateway = new UniGateway({services:{kernels,vault}})
  mountThinClientNamespaces(gateway)
  t.after(async()=>{await gateway.dispose();rmSync(directory,{recursive:true,force:true})})
  const response = await gateway.handle({id:'offline',ns:'dataset',method:'zoteroAnnotations',
    params:{attachmentKey:'Z1234567'}})
  assert.equal(response.ok,false)
  assert.match(response.error?.message ?? '',/不可用/)
  assert.equal(network.mock.callCount(),0)
})
