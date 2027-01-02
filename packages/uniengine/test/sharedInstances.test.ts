import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseUmFile, serializeUmFile } from '@uni/unimap-engine'
import { UniGateway, UniGatewayClient } from '../dist/gateway/index.js'
import { mountThinClientNamespaces } from '../dist/gateway/extend.js'

async function fixture(legacy = false) {
  const base = mkdtempSync(join(tmpdir(),'shared-unimap-'))
  const root = join(base,'workspace')
  mkdirSync(root)
  const options = {vaultRoot:root, materialsRoot:join(base,'M'), productRoot:join(base,'P'),
    kernelsDbPath:join(base,'kernel.db'),registryPath:join(base,'registry.json')}
  for (const id of ['a','b']) {
    const data = legacy && id === 'b' ? {ref:{docId:'a',nodeId:'an',docName:'a'}} : {}
    writeFileSync(join(root,id+'.um'),serializeUmFile({id,name:id,version:'1.0.0',layout:'mind',
      theme:'fresh',createdAt:Date.now(),updatedAt:Date.now(),root:{id:id+'r',text:id,isExpanded:true,
        children:[{id:id+'n',text:'initial',isExpanded:true,data,
          children:[{id:id+'local',text:id+' local',isExpanded:true,children:[]}]}]}}))
  }
  const start = async () => {
    const gateway = await UniGateway.createDefault(options)
    mountThinClientNamespaces(gateway)
    return gateway
  }
  let gateway = await start()
  let c = UniGatewayClient.direct(gateway)
  const file = (id:string) => id+'.um'
  const raw = (id:string) => readFileSync(join(root,file(id)),'utf8')
  const rpc = (method:string,args = {}) => c.call<any>('storage.vfs',method,{expectedVaultRoot:root,...args})
  const location = async (id:string) => ({file:file(id),resourceId:(await rpc('locate',{file:file(id)})).resourceId})
  const read = async (id:string) => {
    const loc = await location(id)
    const {hash,text} = await rpc('read',loc)
    const doc = parseUmFile(text).document
    const node = doc.root.children[0]
    return {node,doc,hash,save:()=>rpc('write',{...loc,expectedHash:hash,text:serializeUmFile(doc)})}
  }
  await read('a')
  await read('b')
  return {read,raw,rpc,location,root,get gateway(){return gateway},get c(){return c},
    async restart(){await gateway.dispose();gateway=await start();c=UniGatewayClient.direct(gateway)},
    async close(){await gateway.dispose();rmSync(base,{force:true,recursive:true})}}
}

test('VFS edits one instance in both directions, protects concurrent drafts and fixed revisions', async t => {
  const f = await fixture()
  t.after(()=>f.close())
  const id = randomUUID()
  const follow = {id,mode:'follow'}
  const a = await f.read('a')
  a.node.data = {shared:follow}
  const saved = await a.save()
  assert.equal(saved.hash,(await f.read('a')).hash)
  const loc = await f.location('b')
  const list = async () => (await f.rpc('sharedList',loc)).items
  await assert.rejects(f.rpc('sharedList',{...loc,expectedVaultRoot:'elsewhere'}))
  await assert.rejects(f.rpc('sharedList',{...loc,resourceId:'forged'}))
  const [entry] = await list()
  assert.equal(entry.id,id)
  assert.equal(entry.node.text,'initial')
  assert.deepEqual(entry.node.children,[])
  const b = await f.read('b')
  b.node.data = {shared:follow}
  b.node.text = 'stale template'
  await assert.rejects(b.save())
  b.node.text = 'initial'
  await b.save()
  const before = f.raw('b')
  const stale = await f.read('b')
  const edit = await f.read('a')
  edit.node.text = 'first'
  await edit.save()
  assert.equal(f.raw('b'),before)
  stale.node.text = 'conflicting'
  await assert.rejects(stale.save(),{code:'CONFLICT'})
  const reverse = await f.read('b')
  assert.equal(reverse.node.text,'first')
  assert.equal(reverse.node.children[0].text,'b local')
  reverse.node.text = 'second'
  await reverse.save()
  await f.restart()
  const latest = await f.read('a')
  assert.equal(latest.node.text,'second')
  assert.equal(latest.node.children[0].text,'a local')
  const revision = (await list())[0].revision
  latest.node.data.shared = {id,mode:'pinned',revision}
  await latest.save()
  const third = await f.read('b')
  third.node.text='third'
  await third.save()
  const pinned = await f.read('a')
  assert.equal(pinned.node.text,'second')
  pinned.node.text='forbidden'
  await assert.rejects(pinned.save())
  pinned.node.data.shared = follow
  await assert.rejects(pinned.save())
  pinned.node.text='third'
  await pinned.save()
  const detached = await f.read('b')
  delete detached.node.data.shared
  await detached.save()
  const fourth = await f.read('a')
  fourth.node.text='fourth'
  await fourth.save()
  assert.equal((await f.read('b')).node.text,'third')
  assert.equal((await list())[0].node.text,'fourth')
})

test('migration requires a fresh plan, does not rewrite files or propagate via legacy refs', async t => {
  const f = await fixture(true)
  t.after(()=>f.close())
  assert.equal((await f.c.unidit.listClusters())[0].size,2)
  const {SharedInstances} = await import('../dist/unidit/sharedInstances.js')
  const service = new SharedInstances(f.gateway.services.kernels!)
  const before = await f.read('a')
  const plan = service.plan()
  assert.equal(plan.ready.length,1)
  assert.equal(plan.review.length,0)
  assert.equal((await f.read('a')).node.data?.shared,undefined)
  const b = await f.read('b')
  b.node.children[0].text='local only'
  await b.save()
  assert.throws(()=>service.migrate(plan.digest))
  const original = [f.raw('a'),f.raw('b')]
  assert.equal(service.migrate(service.plan().digest).migrated,1)
  assert.deepEqual([f.raw('a'),f.raw('b')],original)
  assert.equal(service.plan().ready.length,0)
  await assert.rejects(before.save(),{code:'CONFLICT'})
  const a = await f.read('a')
  const projected = await f.read('b')
  assert.equal(projected.node.data.ref,undefined)
  assert.equal(a.node.data.shared.shareStyle,true)
  assert.deepEqual(a.node.data.shared,projected.node.data.shared)
  a.node.text='updated'
  await a.save()
  await f.c.unidit.propagateUnimap({docId:'a'})
  assert.equal(f.raw('b'),original[1])
  assert.equal((await f.read('b')).node.text,'updated')
})

test('only committed changes invalidate peers, including an ABA revision, and errors roll back graph writes',async t=>{
  const f = await fixture(true)
  t.after(()=>f.close())
  await f.c.unidit.listClusters()
  const {SharedInstances} = await import('../dist/unidit/sharedInstances.js')
  const kernels = f.gateway.services.kernels!
  const service = new SharedInstances(kernels)
  service.migrate(service.plan().digest)
  const events:string[] = []
  const unsubscribe = f.gateway.onGatewayEvent((event:any)=>{
    if(event.ns==='storage.vfs' && event.method==='write' && event.ok) events.push(event.detail.file)
  })
  t.after(unsubscribe)
  const stale = await f.read('b')
  const a = await f.read('a')
  const physical = f.raw('a')
  const original = service.list()
  a.node.text='new'
  const mock = t.mock.method(kernels.vault,'writeTextAtomic',()=>{throw new Error('simulated failure')})
  await assert.rejects(a.save())
  mock.mock.restore()
  assert.deepEqual(service.list(),original)
  assert.equal(f.raw('a'),physical)
  assert.deepEqual(events,[])
  await a.save()
  assert.deepEqual(events,['b.um'])
  const undo = await f.read('a')
  undo.node.text = 'initial'
  await undo.save()
  assert.equal(stale.node.text,(await f.read('b')).node.text)
  assert.notEqual(stale.hash,(await f.read('b')).hash)
  await assert.rejects(stale.save(),{code:'CONFLICT'})
  const changed = parseUmFile(f.raw('a')).document
  changed.root.children[0].text='external conflict'
  writeFileSync(join(f.root,'a.um'),serializeUmFile(changed))
  await assert.rejects(f.read('a'),{code:'CONFLICT'})
  assert.equal((await f.read('b')).node.text,'initial')
})

test('incompatible types, ambiguous same-map edits and edits through copied IDs are rejected',async t=>{
  const f = await fixture()
  t.after(()=>f.close())
  const a = await f.read('a')
  a.node.text='3'
  a.node.data={shared:{id:randomUUID(),mode:'follow'},valueType:'integer'}
  await a.save()
  const clash = await f.read('a')
  clash.node.text='abc'
  await assert.rejects(clash.save())
  clash.node.data.valueType='text'
  await assert.rejects(clash.save())
  const b = await f.read('b')
  b.node.data = structuredClone(a.node.data)
  b.node.text='4'
  await assert.rejects(b.save())
  const copy = await f.read('a')
  copy.doc.root.children.push({...structuredClone(copy.node),id:'copy',children:[]})
  await copy.save()
  const divergent = await f.read('a')
  divergent.node.text='4'
  divergent.doc.root.children[1].text='5'
  await assert.rejects(divergent.save())
  divergent.doc.root.children[1].text='4'
  await divergent.save()
  const changed = await f.read('a')
  assert.deepEqual(changed.doc.root.children.map(n=>n.text),['4','4'])
  changed.doc.root.children=[]
  await changed.save()
  assert.equal((await f.rpc('sharedList',await f.location('a'))).items[0].node.text,'4')
})

test('legacy writes and partial adoption cannot bypass a shared instance or a legacy group',async t=>{
  const f = await fixture(true)
  t.after(()=>f.close())
  await f.c.unidit.listClusters()
  const {SharedInstances} = await import('../dist/unidit/sharedInstances.js')
  const service = new SharedInstances(f.gateway.services.kernels!)
  const first = await f.read('a')
  first.node.data = {shared:{id:randomUUID(),mode:'follow'}}
  await assert.rejects(first.save(),{code:'CONFLICT'})
  service.migrate(service.plan().digest)
  const old = f.raw('a')
  const args = {file:'a.um',expectedVaultRoot:f.root}
  await assert.rejects(f.c.call('vault','writeText',{...args,text:old.replace('initial','lost')}))
  await assert.rejects(f.c.call('vault','write',{...args,document:parseUmFile(old).document}))
  assert.equal(f.raw('a'),old)
  const staged = await f.read('a')
  staged.node.text='new'
  const db = f.gateway.services.kernels!.db
  db.sqlExec("CREATE TRIGGER block_transfer BEFORE UPDATE OF identity ON storage_vfs_resources BEGIN SELECT RAISE(ABORT,'transfer denied'); END")
  await assert.rejects(staged.save())
  assert.equal(f.raw('a'),old)
  assert.equal((await f.read('a')).node.text,'initial')
  assert.equal((await f.read('b')).node.text,'initial')
  db.sqlExec('DROP TRIGGER block_transfer')
  await staged.save()
  assert.equal((await f.read('b')).node.text,'new')
  db.sqlExec('DELETE FROM unimap_shared_uses')
  await assert.rejects(f.read('a'),{code:'CONFLICT'})
})
