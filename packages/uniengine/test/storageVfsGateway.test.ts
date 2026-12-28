import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, statSync, linkSync, rmSync, readFileSync, writeFileSync, renameSync, symlinkSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniGateway, UniGatewayClient } from '../dist/gateway/index.js'
import { mountThinClientNamespaces } from '../dist/gateway/extend.js'

test('a logical move changes only one view, survives restart and binds saves to the original resource', async () => {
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
    const find = (snapshot:any, path:string) => snapshot.entries.find((i:any)=>i.path===path)
    const a = find(first,file), b = find(first,'B')
    assert.ok(a?.resourceId && b?.id)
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
    const action = {type:'move',id:a.id,parentId:b.id}
    const moved = await rpc('change',{expectedRevision:first.revision,action})
    assert.equal(find(moved,'B/signal.mmd').id,a.id)
    await assert.rejects(rpc('change',{expectedRevision:first.revision,action}),{code:'CONFLICT'})
    await assert.rejects(rpc('list',{expectedVaultRoot:base}),{code:'CONFLICT'})
    await assert.rejects(rpc('resolve',{...ref,resourceId:'unrelated'}))
    await rpc('change',{expectedRevision:moved.revision,action:{type:'rename',id:a.id,name:'lecture.mmd'}})
    assert.equal((await rpc('resolve',ref)).relPath,file)
    assert.equal(find(await rpc('list',{viewId:'research'}),file).resourceId,a.resourceId)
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
    await rpc('change',{expectedRevision:rebound.revision,action:{type:'unlink',id:replacement.id}})
    await c.storage.views.delete({id:'course'})
    await assert.rejects(rpc('list'),{code:'NOT_FOUND'})
    await c.storage.views.upsert({view:{id:'course',name:'New',source:{spaces:['workspace']}, layout:'list'}})
    const recreated = await rpc('list')
    assert.equal(find(recreated,file).resourceId,replacement.resourceId)
    assert.notEqual(find(recreated,file).id,replacement.id)
    assert.equal(recreated.hidden.length,0)
  } finally {
    await gateway.dispose()
    rmSync(base,{recursive:true,force:true})
  }
})
