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
  const state = { root: '/vault-A', requests: 0, refreshed: 0 }
  const vault = {
    async info() { state.requests++; return { root: state.root } },
    async listEntries({dir}) {
      if (dir === '主题') return [{ path:'主题/导图.um', kind:'map', mtimeMs:123 }]
      if (dir) throw failed('NOT_FOUND')
      return [{ path:'主题', kind:'folder', mtimeMs:122 }, { path:'flow.mmd',kind:'map',mtimeMs:123 },
        {path:'../oops.um',kind:'map'}, {path:'x/doc.um',kind:'map'}, {path:'other.txt',kind:'map'}]
    },
    async readText({file}) {
      if (!files.has(file)) throw failed('NOT_FOUND')
      return { file, text:files.get(file) }
    },
    async writeText(req) {
      assert.equal(req.expectedVaultRoot, state.root)
      writes.push(req); files.set(req.file, req.text)
      return { file:req.file, hash:hash(req.text) }
    },
  }
  const client = { vault, currentServerUrl:'http://127.0.0.1:1', onEvent(cb) { listeners.add(cb); return () => listeners.delete(cb) } }
  const fs = createMapFileSystem(code, () => client, () => { state.refreshed++ })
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
  assert.equal(stat.mtime,123)
  assert.equal(Buffer.from(await p.readFile(file)).toString(),'原始内容')
  await assert.rejects(p.stat(uri('missing.um')), { code:'FileNotFound' })
})

test('honors create and overwrite, distinguishes a missing file from offline or denied access', async t => {
  const {provider:p, vault, writes, files, state} = fixture(t)
  for (const ext of ['um','olook','mmd','mermaid']) {
    const file = uri('新文件.' + ext)
    await assert.rejects(p.writeFile(file,Buffer.from('A'),replace), {code:'FileNotFound'})
    await p.writeFile(file,Buffer.from('A'),create)
    await assert.rejects(p.writeFile(file,Buffer.from('B'),create), {code:'FileExists'})
    await p.writeFile(file,Buffer.from('B'),replace)
    assert.equal(files.get('新文件.' + ext),'B')
    assert.equal(writes.at(-1).overwrite,true)
    assert.equal(writes.at(-1).create,false)
  }
  vault.readText = async () => { throw failed('NETWORK_ERROR') }
  await assert.rejects(p.writeFile(uri('flow.mmd'), Buffer.from('Z'), create), {code:'Unavailable'})
  vault.readText = async () => { throw failed('FORBIDDEN') }
  await assert.rejects(p.readFile(uri('flow.mmd')), {code:'NoPermissions'})
  assert.equal(writes.length,8)
  assert.equal(state.refreshed,8)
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
  const {provider:p,state,vault,writes} = fixture(t)
  const read = vault.readText
  vault.readText = async params => { state.root='/other'; return read(params) }
  await assert.rejects(p.writeFile(uri('flow.mmd','/vault-A'),Buffer.from('oops'),replace),{code:'NoPermissions'})
  assert.equal(writes.length,0)
})

test('watches local and remote changes, suppresses read events and unrelated paths, releases subscriptions', async t => {
  const {provider:p,emit,events,listeners,dispose} = fixture(t)
  const u = uri('主题','/vault-A')
  const watcher = p.watch(u,{recursive:false,excludes:['**/ignored.um']})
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
