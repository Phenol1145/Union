import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngineKernels } from '../dist/kernels/index.js'
import { UniVault } from '../dist/vault/index.js'
import { StorageVfsResources } from '../dist/storage/vfsResources.js'
import { queryBaseView } from '../dist/storage/views.js'

const resourceId='10000000-0000-4000-8000-000000000001'
const locator='UniMap/Class A/光学.mmd'
const physical='UniMap/'+resourceId+'.mmd'
const body='graph LR\n A-->B\n'
function create(t: TestContext) {
  const root=mkdtempSync(join(tmpdir(),'union-map-objects-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,'.unimap'))
  mkdirSync(join(root,'UniMap'))
  const manifest=join(root,'.unimap/map-objects.json')
  writeFileSync(manifest,JSON.stringify({version:1,files:[{resourceId,locator}]}))
  writeFileSync(join(root,physical),body)
  return {root,manifest}
}
test('a flat file keeps its old locator and pointer through enumeration, atomic writes and restart',async t=>{
  const {root}=create(t)
  const config={vaultRoot:root,dbPath:join(root,'.unimap/kernels.db')}
  const kernels=createEngineKernels(config)
  t.after(()=>kernels.dispose())
  const {vault,db}=kernels
  const legacy=new UniVault({root})
  assert.equal(vault.readProjectionText(locator),body)
  assert.equal(await legacy.vaultFs.readText(locator),body)
  assert.equal(vault.stat(locator)?.isFile,true)
  assert.ok(await legacy.vaultFs.exists('UniMap/Class A'))
  assert.equal((await legacy.vaultFs.stat('UniMap/Class A'))?.isDirectory,true)
  assert.equal(vault.listDir('UniMap/Class A')[0].relPath,locator)
  assert.equal(vault.listDir('UniMap')[0].name,'Class A')
  assert.deepEqual(await legacy.vaultFs.listFiles('UniMap',true),[locator])
  const view:any={id:'all-files',source:{spaces:['workspace']},layout:'list'}
  const items=queryBaseView({workspaceRoot:root,materialsRoot:root,productRoot:root},view).items
  assert.deepEqual(items.filter(e=>e.ext==='.mmd').map(e=>e.relPath),[locator])
  const refs=new StorageVfsResources(kernels)
  const id=vault.projectionIdentity(locator)
  db.sqlExec('INSERT INTO storage_vfs_resources(resource_id,rel_path,identity) VALUES (?,?,?)',[resourceId,locator,id])
  vault.syncVaultToPointers()
  const pointer=()=>db.sqlQuery('SELECT pointer_id FROM pointer_aliases WHERE alias_uri=?',['vault://'+locator])
  const first=pointer()
  assert.equal(first.length,1)
  vault.writeTextAtomic(locator,body+' B-->C\n',body)
  assert.equal(refs.verified(locator),resourceId)
  assert.notEqual(vault.projectionIdentity(locator),id)
  assert.equal(existsSync(join(root,locator)),false)
  assert.equal(readFileSync(join(root,physical),'utf8'),body+' B-->C\n')
  vault.syncVaultToPointers()
  assert.deepEqual(pointer(),first)
  assert.throws(()=>vault.movePath(locator,'x.mmd'))
  assert.throws(()=>vault.deleteIfExists('UniMap',{recursive:true}))
  await assert.rejects(legacy.vaultFs.deleteFile(locator))
  const second=createEngineKernels(config)
  try {assert.equal(new StorageVfsResources(second).verified(locator),resourceId)}
  finally {second.dispose()}
  writeFileSync(join(root,'other'),body)
  renameSync(join(root,'other'),join(root,physical))
  assert.equal(refs.verified(locator),undefined)
  assert.throws(()=>vault.writeTextAtomic(locator,'stale'))
  assert.equal(readFileSync(join(root,physical),'utf8'),body)
})

test('map object locators reject path escape, duplicate IDs, alias shadowing and symlinks',t=>{
  const {root,manifest}=create(t)
  const bad=[{resourceId,locator:'../escape.mmd'},{resourceId:'../x',locator},{resourceId,locator:'.unimap/a.mmd'},
    {resourceId,locator:'bad.json'},{resourceId,locator:physical},{resourceId,locator}]
  for(const entry of bad){
    writeFileSync(manifest,JSON.stringify({version:1,files:[{resourceId,locator},entry]}))
    assert.throws(()=>new UniVault({root}))
  }
  writeFileSync(manifest,JSON.stringify({version:1,files:[{resourceId,locator}]}))
  const k=createEngineKernels({vaultRoot:root})
  t.after(()=>k.dispose())
  mkdirSync(join(root,'UniMap/Class A'))
  writeFileSync(join(root,locator),'shadow')
  assert.throws(()=>k.vault.readProjectionText(locator))
  rmSync(join(root,locator))
  rmSync(join(root,physical))
  symlinkSync(manifest,join(root,physical))
  assert.throws(()=>k.vault.readProjectionText(locator))
})

test('protect the index, virtual directories and newly registered objects',t=>{
  const {root}=create(t)
  const k=createEngineKernels({vaultRoot:root})
  t.after(()=>k.dispose())
  const {vault,db}=k
  const refs=new StorageVfsResources(k)
  assert.throws(()=>vault.writeTextAtomic('.unimap/map-objects.json','invalid'))
  assert.throws(()=>vault.mapObjects.children('../'))
  symlinkSync(join(root,'.unimap'),join(root,'UniMap/Class A'))
  assert.throws(()=>vault.mapObjects.children('UniMap/Class A'))
  const id='10000000-0000-4000-8000-000000000002'
  const key='UniMap/'+id+'.um'
  vault.writeTextAtomic(key,body,null)
  db.sqlExec('INSERT INTO storage_vfs_resources(resource_id,rel_path,identity) VALUES (?,?,?)',[id,key,vault.projectionIdentity(key)])
  vault.writeTextAtomic(key,'changed')
  assert.equal(refs.verified(key),id)
  assert.throws(()=>vault.deleteIfExists(key))
  renameSync(join(root,key),join(root,'other'))
  assert.throws(()=>vault.writeTextAtomic(key,body))
  writeFileSync(join(root,key),body)
  assert.throws(()=>vault.writeTextAtomic(key,'stale'))
  assert.equal(readFileSync(join(root,key),'utf8'),body)
})
