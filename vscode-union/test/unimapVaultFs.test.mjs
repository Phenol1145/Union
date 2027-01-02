import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { createMapFileSystem } from '../src/builtins/unimapVaultFs.ts'

const hash = s => createHash('sha256').update(s).digest('hex')
const uri = (path, root) => ({
  scheme: 'unimap-vault', path: '/' + path, authority: '', fragment: '', query: root ? 'vault=' + hash(root) : '',
  with(patch) { return { ...this, ...patch } },
})
const create = { create: true, overwrite: false }
const replace = { create: false, overwrite: true }
const failed = code => Object.assign(new Error(code), { code })
const code = {
  FileType: { File: 1, Directory: 2 }, FileChangeType: { Changed: 1, Created: 2, Deleted: 3 },
  FileSystemError: Object.fromEntries(['NoPermissions', 'FileNotFound', 'FileExists', 'Unavailable', 'FileIsADirectory', 'FileNotADirectory']
    .map(k => [k, () => failed(k)])),
  EventEmitter: class {
    listeners = new Set()
    event = fn => { this.listeners.add(fn); return { dispose: () => this.listeners.delete(fn) } }
    fire(events) { this.listeners.forEach(fn => fn(events)) }
    dispose() { this.listeners.clear() }
  },
}
function fixture(t) {
  const files = new Map([['主题/导图.um', '原始内容'], ['flow.mmd', 'flowchart TD']])
  const listeners = new Set(), writes = [], events = []
  const state = { root: '/vault-A', requests: 0, refreshed: 0, documents: [] }
  const vault = {
    async info() { state.requests++; return { root: state.root } },
  }
  const client = {
    vault, currentServerUrl:'http://127.0.0.1:1', onEvent(cb) { listeners.add(cb); return () => listeners.delete(cb) },
    async call(ns,method,req) {
      assert.equal(ns,'storage.vfs')
      assert.equal(req.expectedVaultRoot,state.root)
      if(method==='list'){
        assert.equal(req.viewId,'all-files')
        return {viewId:req.viewId,directory:'all-files',revision:2,entries:[
          {path:'主题',name:'主题',kind:'folder',id:'d',parentId:null},
          {path:'主题/导图.um',name:'导图.um',kind:'file',id:'m',parentId:'d'},
          {path:'flow.mmd',name:'flow.mmd',kind:'file',id:'f',parentId:null},
          {path:'../oops.um',kind:'file'}, {path:'x/doc.um',kind:'file'}, {path:'other.txt',name:'other.txt',kind:'file'},
        ]}
      }
      const file=req.file
      if(!files.has(file)) throw failed('NOT_FOUND')
      if(method==='locate')return {file,resourceId}
      if(req.resourceId!==resourceId) throw failed('CONFLICT')
      const text=files.get(file)
      if(method==='read')return {file,text,hash:hash(text)}
      assert.equal(method,'write')
      if(req.expectedHash!==hash(text))throw failed('CONFLICT')
      writes.push(req);files.set(file,req.text)
      return {file,hash:hash(req.text)}
    },
  }
  const fs = createMapFileSystem({ ...code, workspace: { textDocuments: state.documents } }, () => client, () => { state.refreshed++ })
  t.after(() => fs.dispose())
  fs.provider.onDidChangeFile(e => events.push(...e))
  return { ...fs, files, writes, events, state, vault, client, listeners, emit: e => listeners.forEach(f => f(e)) }
}

test('lists only direct map children, reads UTF-8 and supplies stable stat metadata', async t => {
  const {provider:p} = fixture(t)
  assert.deepEqual(await p.readDirectory(uri('')), [['主题',2],['flow.mmd',1]])
  assert.deepEqual(await p.readDirectory(uri('主题')), [['导图.um',1]])
  assert.equal((await p.stat(uri(''))).type, 2)
  assert.equal((await p.stat(uri('主题'))).type, 2)
  const file = uri('主题/导图.um','/vault-A')
  const stat = await p.stat(file)
  assert.equal(stat.type,1)
  assert.equal(stat.size,Buffer.byteLength('原始内容'))
  assert.ok(stat.mtime>0)
  assert.equal(Buffer.from(await p.readFile(file)).toString(),'原始内容')
  await assert.rejects(p.stat(uri('missing.um')), { code:'FileNotFound' })
})

test('legacy paths cannot create files or overwrite without an editor baseline',async t=>{
  const {provider:p,state,files,writes,client}=fixture(t)
  const file=uri('flow.mmd',state.root)
  await assert.rejects(p.writeFile(file,Buffer.from('oops'),replace),{code:'Unavailable'})
  await p.stat(file)
  await assert.rejects(p.writeFile(file,Buffer.from('oops'),replace),{code:'Unavailable'})
  await p.readFile(file)
  await assert.rejects(p.writeFile(file,Buffer.from('oops'),create),{code:'FileExists'})
  for(const ext of ['um','olook','mmd','mermaid']){
    await assert.rejects(p.writeFile(uri('missing.'+ext),Buffer.from('new'),{create:true,overwrite:true}))
    assert.equal(files.has('missing.'+ext),false)
  }
  assert.equal(writes.length,0)
  client.call=async()=>{throw failed('NETWORK_ERROR')}
  await assert.rejects(p.writeFile(file,Buffer.from('Z'),replace), {code:'Unavailable'})
  client.call=async()=>{throw failed('FORBIDDEN')}
  await assert.rejects(p.readFile(file), {code:'NoPermissions'})
})

test('an older original tab cannot overwrite a save through a logical URI; locate pins the resource',async t=>{
  const {provider:p,files,writes,client,state}=fixture(t)
  const original=uri('flow.mmd',state.root)
  const ref=original.with({query:original.query+'&resource='+resourceId})
  let lookups = 0
  const call = client.call
  client.call = (...args)=>{ if(args[1]==='locate')lookups++;return call(...args) }
  await p.readFile(original)
  await p.readFile(ref)
  await p.writeFile(ref,Buffer.from('new'),replace)
  await p.stat(original)
  await assert.rejects(p.writeFile(original,Buffer.from('stale'),{overwrite:true,create:true}),{code:'Unavailable'})
  assert.equal(files.get('flow.mmd'),'new')
  await p.readFile(original)
  await p.writeFile(original,Buffer.from('merged'),replace)
  assert.equal(lookups,1)
  assert.deepEqual(writes.map(w=>w.expectedHash),[hash('flowchart TD'),hash('new')])
})

test('legacy locate rejects mismatched paths, unknown IDs and missing locate method',async t=>{
  const {provider:p,client}=fixture(t)
  for(const bad of [{file:'other.mmd',resourceId},{file:'flow.mmd',resourceId:'bad'}]){
    client.call=async(ns,method)=>{assert.equal(method,'locate');return bad}
    await assert.rejects(p.readFile(uri('flow.mmd')),{code:'Unavailable'})
  }
  client.call=async()=>{throw failed('METHOD_NOT_FOUND')}
  await assert.rejects(p.readFile(uri('flow.mmd')),{code:'Unavailable'})
})

test('rejects unsafe paths, unsupported operations, invalid UTF-8 and forged URI scopes', async t => {
  const {provider:p, writes, state} = fixture(t)
  for (const bad of ['../a.um', 'x/../a.um','x//a.um','a\\b.um','C:/x.um','%2e%2e/x.um',
    'foo%2fbar.um','/a.um','a.txt','x/.git/a.um','x/./a.um','a\u0000.um']) {
    await assert.rejects(p.writeFile(uri(bad), Buffer.from('data'), create), {code:'NoPermissions'})
  }
  for (const patch of [{scheme:'file'},{authority:'remote'},{query:'bad'},{fragment:'x'}]) {
    await assert.rejects(p.readFile(uri('flow.mmd').with(patch)), {code:'NoPermissions'})
  }
  await assert.rejects(async () => p.delete(uri('flow.mmd')), {code:'NoPermissions'})
  await assert.rejects(async () => p.rename(uri('flow.mmd'),uri('X.um')), {code:'NoPermissions'})
  assert.equal(state.requests,0)
  await assert.rejects(p.writeFile(uri('b.um'),Buffer.from([0xff]),create))
  assert.equal(writes.length,0)
})

test('old editor cannot read or write a same-name file from a newly mounted vault or server', async t => {
  const {provider:p,state,writes,client,vault} = fixture(t)
  const legacy = uri('flow.mmd'), tagged = uri('flow.mmd', state.root)
  await p.readFile(legacy)
  await p.readFile(tagged)
  state.root = '/vault-B'
  for (const u of [legacy,tagged]) {
    await assert.rejects(p.writeFile(u,Buffer.from('oops'),replace), {code:'NoPermissions'})
    await assert.rejects(p.readFile(u), {code:'NoPermissions'})
  }
  const current = uri('flow.mmd',state.root)
  await p.readFile(current)
  client.currentServerUrl = 'http://127.0.0.1:2'
  await assert.rejects(p.writeFile(current,Buffer.from('oops'),replace), {code:'NoPermissions'})
  vault.info = async () => ({})
  await assert.rejects(p.writeFile(uri('x.um'),Buffer.from('oops'),create))
  assert.equal(writes.length,0)
})

test('rechecks identity after reads and immediately before write', async t => {
  const {provider:p,state,client,writes} = fixture(t)
  const original=uri('flow.mmd','/vault-A')
  await p.readFile(original)
  const read=client.call
  client.call=async (...args)=>{const result=await read(...args);state.root='/other';return result}
  await assert.rejects(p.readFile(original),{code:'NoPermissions'})
  await assert.rejects(p.writeFile(uri('flow.mmd','/vault-A'),Buffer.from('oops'),replace),{code:'NoPermissions'})
  assert.equal(writes.length,0)
})

test('watches local and remote changes, suppresses read events and unrelated paths, releases subscriptions', async t => {
  const {provider:p,emit,events,listeners,dispose} = fixture(t)
  const u = uri('主题','/vault-A')
  const watcher = p.watch(u,{recursive:false,excludes:['**/ignored.um']})
  await p.readFile(uri('主题/导图.um','/vault-A'))
  await p.writeFile(uri('主题/导图.um','/vault-A'), Buffer.from('新的内容'),replace)
  for (const [method,file] of [['readText','主题/导图.um'],['writeText','flow.mmd'],['writeText','主题/ignored.um'],
    ['writeText','主题/sub/a.um'],['writeText','主题/b.um'],['delete','主题/c.um']]) {
    emit({ type:'rpc', ok:true, ns:'vault', method, detail:{file} })
  }
  assert.deepEqual(events.map(e => [e.type,e.uri.path]), [[1,'/主题/导图.um'],[1,'/主题/b.um'],[3,'/主题/c.um']])
  assert.ok(events.every(e => e.uri.query === u.query))
  watcher.dispose()
  assert.equal(listeners.size,0)
  p.watch(uri(''),{recursive:true,excludes:[]})
  dispose()
  assert.equal(listeners.size,0)
})


test('stat, listing, read and write use server.info without recursively counting vault maps', async t => {
  const { provider:p, client, state, vault } = fixture(t)
  client.server = { info:async () => ({ok:true,vaultRoot:state.root}) }
  vault.info = async () => assert.fail('expensive vault.info is unnecessary')
  const file = uri('flow.mmd',state.root)
  await p.stat(file)
  await p.readDirectory(uri(''))
  await p.readFile(file)
  await p.writeFile(file,Buffer.from('flowchart TD\n A-->B'),replace)
  assert.equal(state.requests,0)
})

test('falls back only when server.info lacks a root or method, never after network or auth failures', async t => {
  const { provider:p, client, state } = fixture(t)
  const file = uri('flow.mmd',state.root)
  for (const info of [async () => ({}), async () => { throw failed('METHOD_NOT_FOUND') }]) {
    client.server = { info }
    assert.equal((await p.readFile(file)).toString(),'flowchart TD')
  }
  const calls = state.requests
  assert.ok(calls > 0)
  for (const reason of ['UNAUTHORIZED','FORBIDDEN','NETWORK_ERROR','TIMEOUT']) {
    client.server = { info:async () => { throw failed(reason) } }
    await assert.rejects(p.readFile(file), {code:['UNAUTHORIZED','FORBIDDEN'].includes(reason) ? 'NoPermissions' : 'Unavailable'})
  }
  assert.equal(state.requests,calls)
})

const resourceId = '10000000-0000-4000-8000-000000000001'
function resourceFixture(t) {
  const f = fixture(t)
  const {files,state,client,vault} = f
  const file = '主题/导图.um'
  const original = uri(file, state.root)
  const ref = original.with({query:original.query + '&resource=' + resourceId})
  const rpc = []
  for (const method of ['listEntries','readText','writeText']) {
    vault[method] = async () => assert.fail('resource editor must never use vault.' + method)
  }
  client.call = async (ns,method,params) => {
    assert.equal(ns,'storage.vfs')
    assert.equal(params.expectedVaultRoot,state.root)
    assert.equal(params.file,file)
    rpc.push({method,params})
    if (state.error) throw failed(state.error)
    if (params.resourceId !== resourceId) throw failed('CONFLICT')
    const text = files.get(file)
    if (method === 'read') return {file,text,hash:hash(text)}
    assert.equal(method,'write')
    if (params.expectedHash !== hash(text)) throw failed('CONFLICT')
    files.set(file,params.text)
    return {file,hash:hash(params.text)}
  }
  return {...f,file,ref,rpc}
}

test('resource stat never supplies or replaces the edit baseline, successful saves advance it', async t=>{
  const {provider:p,ref,file,rpc,files,state} = resourceFixture(t)
  const original = files.get(file)
  const first = await p.stat(ref)
  assert.equal(first.size,Buffer.byteLength(original))
  await assert.rejects(p.writeFile(ref,Buffer.from('no baseline'),replace),{code:'Unavailable'})
  assert.deepEqual(rpc.map(r=>r.method),['read'])
  assert.equal(Buffer.from(await p.readFile(ref)).toString(),original)
  await assert.rejects(p.writeFile(ref,Buffer.from('new'),create),{code:'FileExists'})
  for (const text of ['初稿','修订稿']) {
    const before = files.get(file)
    await p.writeFile(ref,Buffer.from(text),replace)
    assert.deepEqual(rpc.at(-1).params,{file,resourceId,text,expectedHash:hash(before),expectedVaultRoot:state.root})
  }
  files.set(file,'外部修订')
  assert.ok((await p.stat(ref)).mtime > first.mtime)
  await assert.rejects(p.writeFile(ref,Buffer.from('过期版本'),replace),{code:'Unavailable'})
  assert.equal(rpc.at(-1).params.expectedHash,hash('修订稿'))
  assert.equal(files.get(file),'外部修订')
  await p.readFile(ref)
  await p.writeFile(ref,Buffer.from('合并后'),replace)
  assert.equal(files.get(file),'合并后')
  assert.equal(state.refreshed,3)
})

test('resource identity rejects malformed queries and never falls back after service or binding errors', async t=>{
  const {provider:p,ref,state,rpc,client} = resourceFixture(t)
  for (const query of ['resource='+resourceId,ref.query+'&extra=true',ref.query+'&resource='+resourceId,
    ref.query.slice(0,-1),ref.query.replace('resource=', 'resource=../')]) {
    await assert.rejects(p.readFile(ref.with({query})),{code:'NoPermissions'})
  }
  await assert.rejects(p.stat(ref.with({path:'/other.txt'})),{code:'NoPermissions'})
  await assert.rejects(p.readDirectory(ref),{code:'FileNotADirectory'})
  assert.equal(rpc.length,0)
  await p.readFile(ref)
  state.error='CONFLICT'
  await assert.rejects(p.readFile(ref),{code:'Unavailable'})
  await assert.rejects(p.writeFile(ref,Buffer.from('wrong'),replace),{code:'Unavailable'})
  state.error='METHOD_NOT_FOUND'
  await assert.rejects(p.writeFile(ref,Buffer.from('missing RPC'),replace),{code:'Unavailable'})
  const count=rpc.length
  client.currentServerUrl='http://127.0.0.1:2'
  await assert.rejects(p.writeFile(ref,Buffer.from('server switch'),replace),{code:'NoPermissions'})
  state.root='/different'
  await assert.rejects(p.readFile(ref),{code:'NoPermissions'})
  assert.equal(rpc.length,count)
})

test('watching a resource preserves its query and ignores unrelated files, reads and stale vault events',async t=>{
  const {provider:p,ref,file,emit,events,state} = resourceFixture(t)
  p.watch(ref,{recursive:true,excludes:[]})
  await p.readFile(ref)
  await p.writeFile(ref,Buffer.from('new'),replace)
  const notify = (method,path=file) => emit({type:'rpc',ns:'storage.vfs',ok:true,method,detail:{file:path}})
  notify('read')
  notify('write','unrelated.um')
  notify('write')
  notify('change')
  assert.equal(state.refreshed,4)
  emit({type:'vault-switched',payload:{root:'/other'}})
  notify('write')
  assert.deepEqual(events.map(e=>[e.type,e.uri.query,e.uri.path]),Array(2).fill([1,ref.query,ref.path]))
})

test('shared templates use the VFS locator and reject switched roots before or during the request', async t => {
  const { sharedList, provider, ref, file, client, state } = resourceFixture(t)
  assert.equal(typeof sharedList, 'function')
  await provider.readFile(ref)
  const calls = []
  const result = { items:[{id:'instance', revision:'one', shareStyle:true, node:{id:'template',text:'Example',children:[]}}] }
  client.call = async (ns,method,params) => {
    calls.push({ns,method,params})
    if (state.switchRoot) state.root = '/vault-B'
    return result
  }
  for (const bad of [{query:''},{scheme:'file'},{path:'/other.mmd'},{path:'/../map.um'},
    {authority:'attacker'},{query:uri(file,'/another').query}]) {
    await assert.rejects(sharedList(ref.with(bad)), {code:'NoPermissions'})
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(await sharedList(ref), result)
  assert.deepEqual(calls,[{
    ns:'storage.vfs', method:'sharedList', params:{file,resourceId,expectedVaultRoot:'/vault-A'},
  }])
  state.switchRoot = true
  await assert.rejects(sharedList(ref), {code:'NoPermissions'})
  await assert.rejects(sharedList(ref), {code:'NoPermissions'})
  assert.equal(calls.length, 2)
})

test('a peer update notifies the watched map without a dirty tab adopting a new save baseline', async t => {
  const {provider, ref, file, files, state, emit, events, rpc} = resourceFixture(t)
  const original = files.get(file)
  provider.watch(ref, { recursive:false, excludes:[] })
  await provider.readFile(ref)
  const doc = { uri:ref, isDirty:true, isClosed:false }
  state.documents.push(doc)
  files.set(file, 'peer edit')
  emit({ type:'rpc', ns:'storage.vfs', method:'write', ok:true, detail:{file} })
  assert.deepEqual(events.map(e => [e.type,e.uri.query,e.uri.path]), [[1,ref.query,ref.path]])
  await provider.stat(ref)
  assert.equal((await provider.readFile(ref)).toString(), 'peer edit')
  await assert.rejects(provider.writeFile(ref, Buffer.from('stale draft'), replace), { code:'Unavailable' })
  assert.equal(rpc.at(-1).params.expectedHash, hash(original))
  assert.equal(files.get(file), 'peer edit')
  doc.isDirty = false
  await provider.readFile(ref)
  await provider.writeFile(ref, Buffer.from('merged'), replace)
  assert.equal(rpc.at(-1).params.expectedHash, hash('peer edit'))
})

test('the catalog rejects malformed entries and protects previously opened unscoped tabs', async t => {
  const {sharedList, provider, client} = fixture(t)
  const legacy = uri('主题/导图.um')
  await provider.readFile(legacy)
  const item = { id:'shared', revision:'version', shareStyle:false, node:{ text:'Example', children:[] } }
  let entry = item
  client.call = async (ns,method,params) => {
    assert.deepEqual([ns,method,params], ['storage.vfs','sharedList',{
      file:'主题/导图.um', resourceId, expectedVaultRoot:'/vault-A',
    }])
    return { items:[entry] }
  }
  assert.deepEqual(await sharedList(legacy), {items:[item]})
  for (const malformed of [null, { revision:1 }, { node:{ text:23 } }, { shareStyle:'false' }]) {
    entry = malformed && {...item,...malformed}
    await assert.rejects(sharedList(legacy), {code:'Unavailable'})
  }
  client.currentServerUrl = 'http://127.0.0.1:2'
  await assert.rejects(sharedList(legacy), {code:'NoPermissions'})
})

test('an old read completing after a local save does not roll back its revision', async t => {
  const {provider, ref, file, files, client} = resourceFixture(t)
  await provider.readFile(ref)
  let release, started
  const gate = new Promise(resolve => { release = resolve })
  const reading = new Promise(resolve => { started = resolve })
  const call = client.call
  client.call = async (ns,method,params) => {
    const response = await call(ns,method,params)
    if (method === 'read') { started(); await gate }
    return response
  }
  const stale = provider.readFile(ref)
  await reading
  await provider.writeFile(ref, Buffer.from('saved'), replace)
  release()
  await assert.rejects(stale, {code:'Unavailable'})
  await provider.writeFile(ref, Buffer.from('saved again'), replace)
  assert.equal(files.get(file), 'saved again')
})
