import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, statSync, existsSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { UniGateway, UniGatewayClient } from '../dist/gateway/index.js'
import { mountThinClientNamespaces } from '../dist/gateway/extend.js'
import { KernelDatasetStore, virtualFolderAliasFor } from '../dist/dataset/index.js'

const id = 'shared'
const table = { id, name:'课程', columns:[{id:'a',name:'A'}], rows:[{id:'r',cells:{a:'old'}}] }
const graph = { id, name:'课程', nodes:[{id:'first',label:'first'},{id:'peer'}],
  edges:[{id:'edge',source:'first',target:'peer'}] }
const opts = (category:string) => ({category,id})
const attr = (snap:any, category:string) => snap.entries.find((e:any)=>e.dataset?.category===category)
const conflict = {code:'CONFLICT'}

async function fixture(t:any) {
  const base = mkdtempSync(join(tmpdir(),'dataset-view-'))
  const root = join(base,'Workspace')
  const config = {vaultRoot:root,materialsRoot:join(base,'Materials'),productRoot:join(base,'Product'),
    kernelsDbPath:join(base,'kernels.db'),registryPath:join(base,'registry.json')}
  let gateway:UniGateway
  let store:KernelDatasetStore
  let client:UniGatewayClient
  const restart = async () => {
    await gateway?.dispose()
    gateway = await UniGateway.createDefault(config)
    mountThinClientNamespaces(gateway)
    store = new KernelDatasetStore(gateway.services.kernels!)
    client = UniGatewayClient.direct(gateway)
  }
  t.after(async()=>{await gateway?.dispose();rmSync(base,{recursive:true,force:true})})
  await restart()
  const rpc = (method:string,p:Record<string,unknown>={}) => client.call<any>('storage.vfs',method,{
    expectedVaultRoot:root,projection:'datasets',viewId:'course',...p,
  })
  const change = (s:any,action:any) => rpc('changeDatasets',{expectedRevision:s.revision,action})
  for (const viewId of ['course','lab']) await client!.storage.views.upsert({
    view:{id:viewId,name:viewId,source:{spaces:['workspace']},layout:'list'},
  })
  const a=store!.save('tables',id,table)
  const b=store!.save('graphs',id,graph)
  const file = (rel:string) => join(root,rel)
  const stamp = () => [a,b].map(item => {
    const path=file(item.filePath!)
    const {ino,mtimeNs}=statSync(path,{bigint:true})
    return [path,ino,mtimeNs,readFileSync(path,'utf8')]
  })
  return {root,rpc,change,restart,file,stamp,a,b,get store(){return store},get client(){return client}}
}

test('the two categories share a logical tree without touching originals, pointer aliases, graph or cell references',async t=>{
  const f=await fixture(t)
  const {rpc,change,stamp,a,b}=f
  const group=f.store.createVirtualFolder('original group')
  for (const category of ['tables','graphs']) f.store.assignVirtualFolder(group.id,category,id)
  const membership=()=>f.client.pointer.decompose!({idOrAlias:virtualFolderAliasFor(group.id)})
  const originalGroup=await membership()
  assert.equal(originalGroup.members.length,2)
  const before=stamp()
  const tensor=f.store.tensors.read(id)!
  const ref=tensor.ref(tensor.at(0,0).id,'live')
  const pinned=tensor.ref(ref.elementId,'pinned')
  const ptr=(category:string)=>f.store.kernels.pointer.resolve('unidataset://'+category+'/'+id)?.id
  assert.equal(ptr('tables'),a.pointerId)
  assert.equal(ptr('graphs'),b.pointerId)
  const s=await rpc('list')
  assert.equal(s.projection,'datasets')
  const ta=attr(s,'tables'),gr=attr(s,'graphs')
  assert.equal(ta.resourceId,a.pointerId)
  assert.equal(gr.resourceId,b.pointerId)
  assert.notEqual(ta.resourceId,gr.resourceId)
  assert.equal(ta.name,'课程.ustd')
  assert.equal(gr.name,'课程.usgd')
  const old=await rpc('readDataset',{...opts('tables'),resourceId:ta.resourceId,includeTensor:true})
  assert.equal(old.data.tensorBinding.elements[0].elementId,ref.elementId)
  const alias=await change(s,{type:'rename',id:ta.id,name:'新路径.ustd'})
  const mk=await change(alias,{type:'mkdir',name:'归档',parentId:null})
  const folder=mk.entries.find((e:any)=>e.path==='归档')
  const moved=await change(mk,{type:'move',id:ta.id,parentId:folder.id})
  const both=await change(moved,{type:'move',id:gr.id,parentId:folder.id})
  await assert.rejects(change(moved,{type:'move',id:gr.id,parentId:null}),conflict)
  assert.equal(attr(both,'tables').path,'归档/新路径.ustd')
  assert.equal(attr(both,'graphs').path,'归档/课程.usgd')
  assert.equal(existsSync(f.file('归档')),false)
  assert.deepEqual(stamp(),before)
  assert.equal((await rpc('list',{projection:'maps'})).entries.length,0)
  const other=await rpc('list',{viewId:'lab'})
  assert.equal(attr(other,'graphs').resourceId,b.pointerId)
  assert.equal(attr(other,'tables').path,ta.path)
  await f.restart()
  const reload=await rpc('list')
  assert.equal(attr(reload,'tables').path,'归档/新路径.ustd')
  const info=await rpc('resolve',{id:gr.id,resourceId:gr.resourceId})
  assert.deepEqual(info.dataset,{category:'graphs',id,name:graph.name})
  assert.equal(info.relPath,b.filePath)
  assert.equal(f.store.tensors.read(id)!.revision,tensor.revision)
  assert.deepEqual(f.store.read('graphs',id),graph)
  assert.deepEqual(stamp(),before)
  const hidden=await change(reload,{type:'unlink',id:ta.id})
  assert.equal(attr(hidden,'tables'),undefined)
  assert.equal(hidden.hidden[0].resourceId,a.pointerId)
  assert.equal(f.store.tensors.resolve(ref)?.value.value,'old')
  const restored=await change(hidden,{type:'restore',resourceId:a.pointerId})
  assert.equal(attr(restored,'tables').id,ta.id)
  assert.deepEqual(await membership(),originalGroup)
  const link='unidataset://tables/'+id+'#cell=r:a'
  assert.equal((await f.client.pointer.resolve({uri:link})).data,'old')
  assert.deepEqual(stamp(),before)
  const edit={...opts('tables'),resourceId:a.pointerId,expectedHash:old.hash,includeTensor:true,
    data:{...table,rows:[{id:'r',cells:{a:'new'}}]}}
  const saved=await rpc('saveDataset',edit)
  assert.equal(saved.tensorBinding.elements[0].elementId,ref.elementId)
  await assert.rejects(rpc('saveDataset',edit),conflict)
  assert.equal(f.store.tensors.resolve(ref)?.value.value,'new')
  assert.equal(f.store.tensors.resolve(pinned)?.value.value,'old')
  assert.equal((await f.client.pointer.resolve({uri:link})).data,'new')
  assert.equal(ptr('tables'),a.pointerId)
  assert.equal(ptr('graphs'),b.pointerId)
  assert.equal(attr(await rpc('list'),'tables').id,ta.id)
  assert.equal(JSON.parse(readFileSync(f.file(a.filePath!),'utf8')).data.name,'课程')
  assert.deepEqual(stamp()[1],before[1])
  const go={...opts('graphs'),resourceId:b.pointerId}
  const prev=await rpc('readDataset',go)
  await rpc('saveDataset',{...go,expectedHash:prev.hash,data:{...graph,nodes:[...graph.nodes,{id:'second'}]}})
  assert.equal(ptr('graphs'),b.pointerId)
  assert.equal(attr(await rpc('list'),'graphs').path,'归档/课程.usgd')
  assert.equal((f.store.read('graphs',id) as any).nodes[0].id,'first')
})

test('rejects stale, cross-vault, cross-kind and replaced targets without redirecting saves',async t=>{
  const f=await fixture(t)
  const {rpc,change,a,b}=f
  const s=await rpc('list')
  const ta=attr(s,'tables')
  assert.ok(ta)
  await assert.rejects(rpc('list',{projection:'bad'}),{code:'INVALID_PARAMS'})
  const mk={expectedRevision:s.revision,action:{type:'mkdir',name:'A',parentId:null}}
  await assert.rejects(rpc('change',mk),{code:'INVALID_PARAMS'})
  await assert.rejects(rpc('changeDatasets',{...mk,projection:'maps'}),{code:'INVALID_PARAMS'})
  const ref={...opts('tables'),resourceId:a.pointerId}
  const old=await rpc('readDataset',ref)
  const save={...ref,expectedHash:old.hash,data:table}
  await assert.rejects(rpc('readDataset',{...ref,resourceId:b.pointerId}),conflict)
  await assert.rejects(rpc('saveDataset',{...save,data:{...table,id:'other'}}),{code:'INVALID_PARAMS'})
  await assert.rejects(rpc('saveDataset',{...save,expectedVaultRoot:f.root+'-other'}),conflict)
  await assert.rejects(rpc('saveDataset',{...save,id:'../shared'}))
  await assert.rejects(change(s,{type:'rename',name:'bad.usgd',id:ta.id}),{code:'INVALID_PARAMS'})
  const path=f.file(a.filePath!)
  const original=readFileSync(path)
  writeFileSync(path,JSON.stringify({...JSON.parse(original.toString()),id:'different'}))
  await assert.rejects(rpc('saveDataset',save),conflict)
  assert.equal(attr(await rpc('list'),'tables'),undefined)
  unlinkSync(path)
  symlinkSync(f.file(b.filePath!),path)
  await assert.rejects(rpc('saveDataset',save),conflict)
  assert.equal(attr(await rpc('list'),'tables'),undefined)
  unlinkSync(path)
  writeFileSync(path,original)
  f.store.delete('tables',id)
  f.store.save('tables',id,table)
  await assert.rejects(rpc('resolve',{id:ta.id,resourceId:ta.resourceId}),conflict)
  await assert.rejects(rpc('saveDataset',save),conflict)
  assert.notEqual(attr(await rpc('list'),'tables').resourceId,a.pointerId)
})

test('respects view membership and filter changes, ignores unmanaged mirrors and clears aliases on view deletion',async t=>{
  const f=await fixture(t)
  const {rpc,change,a}=f
  const input={id:'course',name:'course',layout:'table' as const,source:{spaces:['workspace' as const]}}
  const config=(patch:object)=>f.client.storage.views.upsert({view:{...input,...patch}})
  writeFileSync(f.file('UniMaterials/tables/_system_vault_files.ustd'),'{}')
  writeFileSync(f.file('UniMaterials/tables/unmanaged.ustd'),'{}')
  f.store.save('tables','second',{...table,id:'second'})
  const before=f.stamp()
  const s=await rpc('list')
  const files=s.entries.filter((r:any)=>r.kind==='file')
  assert.equal(files.length,3)
  assert.equal(new Set(files.map((r:any)=>r.name)).size,3)
  const ta=files.find((r:any)=>r.resourceId===a.pointerId)
  await change(s,{type:'rename',id:ta.id,name:'label.ustd'})
  await config({filter:{exts:['usgd']}})
  assert.equal(attr(await rpc('list'),'tables'),undefined)
  await config({pins:[{physicalId:ta.physicalId,access:'ro'}]})
  assert.ok(!(await rpc('list')).entries.some((r:any)=>r.resourceId===a.pointerId))
  await config({pins:[]})
  assert.equal((await rpc('list')).entries.find((r:any)=>r.resourceId===a.pointerId).name,'label.ustd')
  await f.client.storage.views.delete({id:'course'})
  await config({})
  assert.notEqual(attr(await rpc('list'),'tables').id,ta.id)
  assert.deepEqual(f.stamp(),before)
})

test('the dataset projection does not import, rewrite or expose system and retired originals',async t=>{
  const f=await fixture(t)
  const legacy='sort_table_old'
  const system='_system_example'
  const archived=f.store.save('tables',legacy,{...table,id:legacy,name:'Old',virtualFolder:'.sort'})
  const protectedTable=f.store.save('tables',system,{...table,id:system})
  const unsafeName=f.store.save('graphs','other',{...graph,id:'other',name:'../invalid'})
  const unmirrored=f.store.save('graphs','db_only',{...graph,id:'db_only'},{skipFileMirror:true})
  f.store.upsertVirtualFolder({id:'.sort',system:true,name:'.sort',items:[{category:'tables',id:legacy}],
    createdAt:1,updatedAt:1})
  const s=await f.rpc('list')
  const files=s.entries.filter((e:any)=>e.kind==='file')
  assert.equal(files.length,3)
  assert.equal(files.find((e:any)=>e.resourceId===unsafeName.pointerId).name,'other.usgd')
  for (const record of [archived,protectedTable,unmirrored]){
    assert.ok(!files.some((e:any)=>e.resourceId===record.pointerId))
    await assert.rejects(f.rpc('readDataset',{
      id:record.id,category:record.category,resourceId:record.pointerId,
    }),conflict)
  }
  assert.ok(f.store.read('tables',legacy))
  assert.equal(existsSync(f.file(unmirrored.filePath!)),false)
})
