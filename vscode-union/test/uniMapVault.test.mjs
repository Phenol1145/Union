import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import { parseUmFile } from '../../packages/unimap-engine/dist/index.js'
import { fileURLToPath } from 'node:url'

const bundle = buildSync({
  entryPoints: [fileURLToPath(new URL('../src/builtins/unimapVault.ts', import.meta.url))],
  platform: 'node', format: 'cjs', bundle: true, write: false,
})
const output = {}
new Function('module','require',bundle.outputFiles[0].text)(output, createRequire(import.meta.url))
const { createMapTree } = output.exports

function fixture() {
  const calls = [], errors = [], writes = [], folders = []
  const state = { root: '/test-A', input: '示例.um', refresh: 0 }
  const listing = [
    {kind:'folder', name:'笔记', path:'笔记'},
    {kind:'map', name:'A.um', path:'A.um'},
    {kind:'map', name:'图.mmd', path:'图.mmd'},
    {kind:'map', name:'bad.um', path:'../bad.um'},
    {kind:'map', name:'bad.um', path:'笔记/bad.um'},
    {kind:'map', name:'other.txt', path:'other.txt'},
  ]
  const vault = {
    async info() { if (!state.root) throw Error('offline'); return { root:state.root, mapCount:2, name:'测试' } },
    async listEntries({ dir }) { return dir ? [{kind:'map', name:'A.um', path:'笔记/A.um'}] : listing },
    async list() { return ['A.um', '笔记/A.um'] },
    async ensureFolder({ dir }) { folders.push(dir) },
  }
  const client = { vault }
  const code = {
    TreeItem: class { constructor(label,collapsibleState) { Object.assign(this,{label,collapsibleState}) } },
    TreeItemCollapsibleState: { None:0, Collapsed:1 }, ThemeIcon: class {},
    Uri: { from: options => ({...options, toString:()=>options.scheme+':'+options.path}) },
    commands: { async executeCommand(...args) { calls.push(args) } },
    window: {
      async showInputBox() { state.onPrompt?.(); return state.input },
      async showQuickPick(items) { return items.find(i => i.path==='笔记/A.um') },
      showErrorMessage: msg => errors.push(msg), showInformationMessage() {},
    },
  }
  const tree = createMapTree(code, () => client, {
    async writeFile(uri, data, opts) { writes.push({uri, text:Buffer.from(data).toString(),opts}) },
  }, () => state.refresh++)
  return { tree, calls, errors, writes, state, folders, listing }
}
test('tree only exposes direct children and clicking a nested file uses its complete vault-scoped path',async () => {
  const {tree,calls,state} = fixture()
  const roots = await tree.children()
  assert.deepEqual(roots.map(i => i.path), ['笔记','A.um','图.mmd'])
  const nested = await tree.children(roots[0])
  assert.notEqual(nested[0].id,roots[1].id)
  for (const item of [nested[0],roots[2]]) await tree.run(item.command.command,...item.command.arguments)
  assert.equal(calls[0][0],'vscode.openWith')
  assert.equal(calls[0][1].scheme,'unimap-vault')
  assert.equal(calls[0][1].path,'/笔记/A.um')
  assert.equal(calls[0][1].query,'vault='+createHash('sha256').update(state.root).digest('hex'))
  assert.equal(calls[0][2],'unimap.editor')
  assert.equal(calls[1][2],'unimap.mermaidEditor')
  await tree.run('unimap.findMap')
  assert.equal(calls.at(-1)[1].path,'/笔记/A.um')
  await tree.run('unimap.refreshMaps')
  assert.ok(state.refresh)
})
test('creation encodes a new document in the requested folder, then opens it without overwriting',async () => {
  const {tree,calls,writes,state,folders} = fixture()
  const [dir] = await tree.children()
  await tree.run('unimap.newMapInFolder',dir)
  assert.equal(writes.length,1)
  assert.deepEqual(writes[0].opts,{create:true,overwrite:false})
  assert.equal(writes[0].uri.path,'/笔记/示例.um')
  assert.equal(parseUmFile(writes[0].text).document.root.text,'示例')
  assert.equal(calls[0][1].path,writes[0].uri.path)
  state.input='流程'
  await tree.run('unimap.newDiagram',dir)
  assert.equal(writes[1].uri.path,'/笔记/流程.mmd')
  assert.equal(calls.at(-1)[2],'unimap.mermaidEditor')
  await tree.run('unimap.newFolder',dir)
  assert.deepEqual(folders,['笔记/流程'])
})
test('cancellation, traversal, case-insensitive duplicates and a vault switch never write',async () => {
  const {tree,state,writes,errors,calls} = fixture()
  const [folder,map] = await tree.children()
  for (const name of [undefined,'../test','a.um','a.UM','.hidden']) {
    state.input = name
    await tree.run('unimap.newMap',folder)
  }
  state.input='new'
  state.onPrompt = () => { state.root='/test-B' }
  await tree.run('unimap.newMap',folder)
  await tree.run(map.command.command,...map.command.arguments)
  assert.equal(calls.length,0)
  assert.equal(writes.length,0)
  assert.equal(errors.length,6)
})
test('an empty Vault and a failed connection both produce an actionable row',async () => {
  const {tree,listing,state,errors} = fixture()
  listing.length=0
  assert.equal((await tree.children())[0].command.command,'unimap.newMap')
  state.root=''
  const [retry] = await tree.children()
  await tree.run(retry.command.command)
  assert.equal(errors.length,1)
})
