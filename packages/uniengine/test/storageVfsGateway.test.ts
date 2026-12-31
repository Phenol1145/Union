import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, statSync, linkSync, rmSync, readFileSync, readdirSync, writeFileSync, renameSync, symlinkSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniGateway, UniGatewayClient } from '../dist/gateway/index.js'
import { mountThinClientNamespaces } from '../dist/gateway/extend.js'

test('map views share a single directory, survive restart and bind saves to the original resource', async () => {
  const base = mkdtempSync(join(tmpdir(),'storage-vfs-'))
  const root = join(base,'Workspace')
  const options = { vaultRoot:root, materialsRoot:join(root,'M'), productRoot:join(root,'P'),
    kernelsDbPath:join(base,'kernel.db'), registryPath:join(base,'registry.json') }
  const start = async () => {
    const gateway = await UniGateway.createDefault(options)
    mountThinClientNamespaces(gateway)
    return gateway
  }
  let gateway = await start()
  let c = UniGatewayClient.direct(gateway)
  const file = 'A/signal.mmd'
  const abs = join(root,file)
  const source = 'graph LR\n  A --> B\n'
  const stamp = () => {
    const {ino,mtimeNs} = statSync(abs,{bigint:true})
    return [ino,mtimeNs,readFileSync(abs,'utf8')]
  }
  const rpc = (method:string, input:Record<string,unknown> = {}) => c.call<any>('storage.vfs',method,{
    viewId:'course',expectedVaultRoot:root,...input,
  })
  try {
    for (const dir of ['A','B']) mkdirSync(join(root,dir),{recursive:true})
    writeFileSync(abs,source)
    for (const dir of [options.materialsRoot,options.productRoot]) {
      mkdirSync(dir,{recursive:true})
      writeFileSync(join(dir,'outside.mmd'),source)
    }
    writeFileSync(join(root,'hardlinked.mmd'),source)
    linkSync(join(root,'hardlinked.mmd'),join(base,'other-link.mmd'))
    writeFileSync(join(root,'B','other.mmd'),source)
    writeFileSync(join(root,'B','ignore.md'),'excluded')
    symlinkSync(abs,join(root,'B','link.mmd'))
    const before = stamp()
    const original = await rpc('locate',{file})
    assert.equal(original.file,file)
    assert.ok(original.resourceId)
    await assert.rejects(rpc('locate',{file,expectedVaultRoot:base}),{code:'CONFLICT'})
    for (const file of ['B/link.mmd','hardlinked.mmd','M/outside.mmd','P/outside.mmd','not-found.mmd']) {
      await assert.rejects(rpc('locate',{file}))
    }
    for (const id of ['course','research']) await c.storage.views.upsert({view:{
      id,name:id,source:{spaces:['workspace']},layout:'table',filter:{exts:['.mmd']},
    }})
    await c.storage.meta.upsert({physicalId:'workspace://'+file, note:'original'})
    const catalog = await c.storage.views.list()
    assert.match(catalog.vaultScope!,/^vault=[0-9a-f]{64}$/)
    await c.storage.views.upsert({view:{
      id:'readonly',name:'Pinned',source:{spaces:['workspace']},layout:'list',
      pins:[{physicalId:'workspace://'+file,access:'ro'}],
    }})
    const restricted = await rpc('list',{viewId:'readonly'})
    assert.ok(restricted.entries.some((e:any)=>e.relPath==='B/other.mmd'))
    assert.ok(!restricted.entries.some((e:any)=>e.relPath===file))
    const first = await rpc('list')
    assert.equal(first.directory,'all-files')
    assert.equal(first.viewId,'course')
    const find = (snapshot:any, path:string) => snapshot.entries.find((i:any)=>i.path===path)
    const a = find(first,file), b = find(first,'B')
    assert.ok(a?.resourceId && b?.id)
    assert.equal(a.resourceId,original.resourceId)
    assert.equal(first.entries.filter((i:any)=>i.kind==='file').length,2)
    const ref = {resourceId:a.resourceId,id:a.id}
    const editor = {resourceId:a.resourceId,file}
    const old = await rpc('read',editor)
    assert.equal(old.text,source)
    assert.match(old.hash,/^[0-9a-f]{64}$/)
    await assert.rejects(rpc('write',{...editor,text:source}), {code:'CONFLICT'})
    await assert.rejects(rpc('read',{...editor,file:'B/link.mmd'}), {code:'CONFLICT'})
    await assert.rejects(rpc('change',{expectedRevision:first.revision,action:{type:'move',id:a.id,parentId:a.id}}),
      {code:'INVALID_PARAMS'})
    const second = await rpc('list',{viewId:'research'})
    assert.equal(find(second,file).resourceId,a.resourceId)
    assert.equal(find(second,file).id,a.id)
    assert.equal(find(second,'B').id,b.id)
    assert.equal(second.revision,first.revision)
    assert.equal(find(await rpc('list',{viewId:'all-files'}),file).id,a.id)
    await assert.rejects(rpc('resolve',{...ref,viewId:'readonly'}),{code:'CONFLICT'})
    await assert.rejects(rpc('change',{viewId:'readonly',expectedRevision:restricted.revision,
      action:{type:'move',id:a.id,parentId:b.id}}),{code:'NOT_FOUND'})
    const action = {type:'move',id:a.id,parentId:b.id}
    const moved = await rpc('change',{expectedRevision:first.revision,action})
    assert.equal(moved.directory,'all-files')
    assert.equal(moved.viewId,'course')
    assert.equal(find(moved,'B/signal.mmd').id,a.id)
    assert.ok(find(moved,'A'))
    const filtered = await rpc('list',{viewId:'readonly'})
    assert.ok(find(filtered,'A'))
    assert.ok(!find(filtered,'B/signal.mmd'))
    await assert.rejects(rpc('change',{viewId:'readonly',expectedRevision:filtered.revision,
      action:{type:'rename',id:b.id,name:'C'}}),{code:'CONFLICT'})
    await assert.rejects(rpc('change',{viewId:'readonly',expectedRevision:filtered.revision,
      action:{type:'move',id:b.id,parentId:find(filtered,'A').id}}),{code:'CONFLICT'})
    await assert.rejects(rpc('change',{expectedRevision:first.revision,action}),{code:'CONFLICT'})
    await assert.rejects(rpc('list',{expectedVaultRoot:base}),{code:'CONFLICT'})
    await assert.rejects(rpc('resolve',{...ref,resourceId:'unrelated'}))
    await rpc('change',{expectedRevision:moved.revision,action:{type:'rename',id:a.id,name:'lecture.mmd'}})
    assert.equal((await rpc('resolve',ref)).relPath,file)
    assert.equal((await rpc('resolve',ref)).directory,'all-files')
    assert.equal(find(await rpc('list',{viewId:'research'}),'B/lecture.mmd').resourceId,a.resourceId)
    assert.equal(find(await rpc('list',{viewId:'all-files'}),'B/lecture.mmd').id,a.id)
    await c.storage.views.upsert({view:{
      id:'by-alias',name:'By alias',source:{spaces:['workspace']},layout:'list',
      filter:{query:'B/lecture.mmd',hasNote:true},
    }})
    const aliased = await rpc('list',{viewId:'by-alias'})
    assert.deepEqual(aliased.entries.filter((e:any)=>e.kind==='file').map((e:any)=>e.resourceId),[a.resourceId])
    assert.deepEqual(stamp(),before)
    assert.equal(existsSync(join(root,'B','lecture.mmd')),false)
    assert.equal((await c.storage.meta.get({physicalId:'workspace://'+file})).meta?.note,'original')
    await gateway.dispose()
    gateway = await start()
    c = UniGatewayClient.direct(gateway)
    assert.equal(find(await rpc('list'),'B/lecture.mmd').resourceId,a.resourceId)
    const save = {...editor,text:'graph LR\n  A --> C\n',expectedHash:old.hash}
    await rpc('write',save)
    assert.equal(readFileSync(abs,'utf8'),save.text)
    assert.equal((await rpc('resolve',ref)).resourceId,a.resourceId)
    await assert.rejects(rpc('write',save),{code:'CONFLICT'})
    await c.vault.writeText!({file,text:source,create:false,overwrite:true,expectedVaultRoot:root})
    assert.equal((await rpc('resolve',ref)).resourceId,a.resourceId)
    renameSync(abs,join(base,'old.mmd'))
    writeFileSync(abs,source)
    await assert.rejects(rpc('read',editor),{code:'CONFLICT'})
    await assert.rejects(rpc('write',save),{code:'CONFLICT'})
    await assert.rejects(rpc('resolve',ref))
    assert.equal(readFileSync(abs,'utf8'),source)
    assert.ok(!(await rpc('list')).entries.some((e:any)=>e.resourceId===a.resourceId))
    const rebound = await rpc('list')
    const replacement = rebound.entries.find((entry:any) => entry.relPath === file)
    assert.ok(replacement.resourceId && replacement.resourceId !== a.resourceId)
    await assert.rejects(rpc('locate',{file}),{code:'CONFLICT'})
    await rpc('change',{expectedRevision:rebound.revision,action:{type:'unlink',id:replacement.id}})
    await c.storage.views.delete({id:'course'})
    await assert.rejects(rpc('list'),{code:'NOT_FOUND'})
    await c.storage.views.upsert({view:{id:'course',name:'New',source:{spaces:['workspace']}, layout:'list'}})
    const recreated = await rpc('list')
    assert.equal(recreated.hidden.length,1)
    assert.equal(recreated.hidden[0].resourceId,replacement.resourceId)
    const restored = await rpc('change',{expectedRevision:recreated.revision,
      action:{type:'restore',resourceId:replacement.resourceId}})
    assert.equal(restored.entries.find((e:any)=>e.resourceId===replacement.resourceId).id,replacement.id)
  } finally {
    await gateway.dispose()
    rmSync(base,{recursive:true,force:true})
  }
})

test('createMap validates the logical target before creating a flat original and rolls back failed registration',async t=>{
  const base = mkdtempSync(join(tmpdir(),'map-objects-'))
  const root = join(base,'Workspace')
  const config = {vaultRoot:root,materialsRoot:join(base,'M'),productRoot:join(base,'P'),
    kernelsDbPath:join(base,'kernel.db'),registryPath:join(base,'registry.json')}
  const start = async () => {
    const gateway = await UniGateway.createDefault(config)
    mountThinClientNamespaces(gateway)
    return gateway
  }
  let gateway = await start()
  let c = UniGatewayClient.direct(gateway)
  t.after(async()=>{await gateway.dispose();rmSync(base,{recursive:true,force:true})})
  const rpc = (method:string,params:Record<string,unknown>={})=>c.call<any>('storage.vfs',method,{
    viewId:'all-files',expectedVaultRoot:root,...params,
  })
  const first = await rpc('list')
  const folder = await rpc('change',{expectedRevision:first.revision,action:{type:'mkdir',name:'课程',parentId:null}})
  const parentId = folder.entries.find((e:any)=>e.path==='课程').id
  const text = 'graph TD\n    A --> B\n'
  const create = (params:Record<string,unknown>={})=>rpc('createMap',{
    expectedRevision:folder.revision,parentId,name:'导论.mmd',text,...params,
  })
  const objects = join(root,'UniMap')
  const names = () => existsSync(objects) ? readdirSync(objects).sort() : []
  const before = names()
  for (const bad of [{viewId:'mindmaps-base'},{projection:'datasets'},{expectedVaultRoot:base},
    {parentId:'missing'},{name:'../bad.mmd'},{name:'.mmd'},{name:'bad.pdf'},{name:'invalid.um',text:'not a document'},
    {text:''},{expectedRevision:first.revision},{parentId:undefined}]) {
    await assert.rejects(create(bad))
    assert.deepEqual(names(),before)
  }
  const db = gateway.services.kernels!.db
  db.sqlExec("CREATE TRIGGER fail_map BEFORE INSERT ON storage_vfs_resources BEGIN SELECT RAISE(ABORT,'test rollback'); END")
  await assert.rejects(create())
  db.sqlExec('DROP TRIGGER fail_map')
  assert.deepEqual(names(),before)
  assert.deepEqual(await rpc('list'),folder)
  const {snapshot,entry} = await create()
  assert.equal(snapshot.revision,folder.revision+1)
  assert.equal(snapshot.directory,'all-files')
  assert.equal(entry.path,'课程/导论.mmd')
  assert.equal(entry.parentId,parentId)
  assert.equal(entry.relPath,'UniMap/'+entry.resourceId+'.mmd')
  assert.match(entry.relPath,/^UniMap\/[a-f0-9-]{36}\.mmd$/)
  assert.equal(existsSync(join(root,'课程')),false)
  assert.deepEqual(await rpc('list'),snapshot)
  const abs = join(root,entry.relPath)
  assert.equal(readFileSync(abs,'utf8'),text)
  const reference = {file:entry.relPath,resourceId:entry.resourceId}
  assert.deepEqual(await rpc('locate',{file:entry.relPath}),reference)
  const after = names()
  await assert.rejects(create({expectedRevision:snapshot.revision,name:'导论.MMD'}),{code:'CONFLICT'})
  await assert.rejects(create({expectedRevision:snapshot.revision,parentId:entry.id}),{code:'INVALID_PARAMS'})
  assert.deepEqual(names(),after)
  const {hash} = await rpc('read',reference)
  await rpc('write',{...reference,expectedHash:hash,text:text+'    B --> C\n'})
  await gateway.dispose()
  gateway = await start()
  c = UniGatewayClient.direct(gateway)
  assert.deepEqual(await rpc('list'),snapshot)
  await c.storage.views.upsert({view:{
    id:'intro',name:'Introduction',source:{spaces:['workspace']},layout:'list',filter:{query:'导论'},
  }})
  const shared = await rpc('list',{viewId:'intro'})
  assert.deepEqual(shared.entries,snapshot.entries)
  assert.equal(shared.revision,snapshot.revision)
  const unlinked = await rpc('change',{viewId:'intro',expectedRevision:shared.revision,
    action:{type:'unlink',id:entry.id}})
  assert.deepEqual(unlinked.hidden,[{resourceId:entry.resourceId,relPath:entry.relPath,name:'导论.mmd'}])
  assert.deepEqual((await rpc('list')).hidden,unlinked.hidden)
  const restored = await rpc('change',{viewId:'intro',expectedRevision:unlinked.revision,
    action:{type:'restore',resourceId:entry.resourceId}})
  assert.equal(restored.entries.find((e:any)=>e.id===entry.id).name,'导论.mmd')
  renameSync(abs,join(base,'original.mmd'))
  writeFileSync(abs,text)
  await assert.rejects(rpc('locate',{file:entry.relPath}))
  await assert.rejects(rpc('read',reference),{code:'CONFLICT'})
  const replaced = await rpc('list')
  assert.ok(!replaced.entries.some((e:any)=>e.relPath===entry.relPath || e.resourceId===entry.resourceId))
  assert.ok(replaced.entries.some((e:any)=>e.id===parentId))
})

test('flattening an existing locator keeps the shared alias and rejects replacement disk objects',async t=>{
  const base = mkdtempSync(join(tmpdir(),'map-migration-'))
  const root = join(base,'Workspace')
  const config = {vaultRoot:root,materialsRoot:join(base,'M'),productRoot:join(base,'P'),
    kernelsDbPath:join(base,'kernel.db'),registryPath:join(base,'registry.json')}
  const oldDir = join(root,'UniMap','历史课件')
  const file = 'UniMap/历史课件/geometry.mmd'
  const text = 'graph TD\n    X --> Y\n'
  mkdirSync(oldDir,{recursive:true})
  writeFileSync(join(root,file),text)
  const start = async () => {
    const gateway = await UniGateway.createDefault(config)
    mountThinClientNamespaces(gateway)
    return gateway
  }
  let gateway = await start()
  let c = UniGatewayClient.direct(gateway)
  t.after(async()=>{await gateway.dispose();rmSync(base,{recursive:true,force:true})})
  const rpc = (method:string,params:Record<string,unknown>={})=>c.call<any>('storage.vfs',method,{
    viewId:'all-files',expectedVaultRoot:root,...params,
  })
  const original = await rpc('list')
  const {id,resourceId} = original.entries.find((e:any)=>e.relPath===file)
  const renamed = await rpc('change',{expectedRevision:original.revision,action:{type:'rename',id,name:'光学.mmd'}})
  const old = await rpc('read',{file,resourceId})
  await gateway.dispose()
  const disk = 'UniMap/'+resourceId+'.mmd'
  renameSync(join(root,file),join(root,disk))
  rmSync(oldDir,{recursive:true})
  mkdirSync(join(root,'.unimap'),{recursive:true})
  writeFileSync(join(root,'.unimap/map-objects.json'),JSON.stringify({version:1,files:[{resourceId,locator:file}]}))
  gateway = await start()
  c = UniGatewayClient.direct(gateway)
  assert.deepEqual(await rpc('list'),renamed)
  assert.deepEqual(await rpc('locate',{file}),{file,resourceId})
  await assert.rejects(rpc('locate',{file:disk}))
  await rpc('write',{file,resourceId,expectedHash:old.hash,text:text+'    Y --> Z\n'})
  assert.equal(readFileSync(join(root,disk),'utf8'),text+'    Y --> Z\n')
  assert.equal(existsSync(oldDir),false)
  assert.deepEqual(await rpc('list'),renamed)
  renameSync(join(root,disk),join(base,'original.mmd'))
  writeFileSync(join(root,disk),text)
  assert.equal((await rpc('list')).entries.filter((e:any)=>e.kind==='file').length,0)
  await assert.rejects(rpc('locate',{file}),{code:'CONFLICT'})
  await assert.rejects(rpc('read',{file,resourceId}),{code:'CONFLICT'})
  assert.equal(readFileSync(join(root,disk),'utf8'),text)
})
