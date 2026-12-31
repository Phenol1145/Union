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
const scope = root=>'vault='+createHash('sha256').update(root).digest('hex')
const resource = n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0')

function fixture() {
  const calls = [], errors = [], requests = [], listeners = new Set()
  const state = { root:'/test-A', input:'示例.um', refresh:0, revision:1 }
  const entries = [
    {kind:'folder',id:'dir',name:'笔记',path:'笔记',parentId:null},
    {kind:'file',id:'a',name:'A.um',path:'A.um',parentId:null,resourceId:resource(1),relPath:'A.um'},
    {kind:'file',id:'b',name:'A.um',path:'笔记/A.um',parentId:'dir',resourceId:resource(2),relPath:'笔记/A.um'},
    {kind:'file',id:'c',name:'图.mmd',path:'图.mmd',parentId:null,resourceId:resource(3),relPath:'图.mmd'},
  ]
  const client={
    currentServerUrl:'http://127.0.0.1:1',
    server:{info:async()=>({vaultRoot:state.root})},
    storage:{views:{list:async()=>({views:[{id:'all-files',name:'全部文件'},{id:'course',name:'课程'}]})}},
    onEvent(cb){listeners.add(cb);return ()=>listeners.delete(cb)},
    async call(ns,method,params){
      assert.equal(ns,'storage.vfs')
      assert.equal(params.expectedVaultRoot,state.root)
      requests.push({method,...params})
      if (state.offline) throw Object.assign(new Error('offline'),{code:'NETWORK_ERROR'})
      const snap = ()=>({directory:'all-files',viewId:params.viewId,revision:state.revision,entries:[...entries]})
      if(method==='list') return snap()
      if(method==='resolve') return entries.find(e=>e.id===params.id)
      assert.equal(params.expectedRevision,state.revision)
      if(method==='createMap'){
        const {name,parentId}=params
        const resourceId=resource(entries.length+1)
        const relPath='UniMap/'+resourceId+name.slice(name.lastIndexOf('.'))
        const entry={kind:'file',id:String(entries.length),parentId,name,relPath,resourceId,
          path:(parentId?'笔记/':'')+name}
        entries.push(entry)
        state.revision++
        return {snapshot:snap(),entry}
      }
      assert.equal(method,'change')
      state.revision++
      return snap()
    },
  }
  const code = {
    TreeItem: class { constructor(label,collapsibleState) { Object.assign(this,{label,collapsibleState}) } },
    TreeItemCollapsibleState: { None:0, Collapsed:1 }, ThemeIcon: class {},
    Uri: { from: options => ({...options, toString:()=>options.scheme+':'+options.path}) },
    commands: { async executeCommand(...args) { if(args[0]==='vscode.openWith')calls.push(args); if(args[0]==='unimap.selectStorageView')state.selection=args[1] } },
    window: {
      async showInputBox() { state.onPrompt?.(); return state.input },
      async showQuickPick(items) { return items.find(i=>i.description==='笔记/A.um') },
      showErrorMessage: msg => errors.push(msg), showInformationMessage: (msg,action) => {errors.push(msg);return state.accept ? action : undefined},
    },
  }
  const tree = createMapTree(code,()=>client,()=>state.refresh++,{
    getMapView:()=>state.saved, setMapView:async saved=>{state.saved=saved},
  })
  const writes=()=>requests.filter(r=>r.method==='createMap'||r.method==='change')
  const folder=async()=>(await tree.children()).find(e=>e.kind==='folder')
  return { tree,calls,errors,state,entries,requests,writes,folder,listeners,client }
}

test('a new workspace, empty preference and search all use one resource-bound map tree',async()=>{
  const {tree,calls,state,folder,requests}=fixture()
  const roots=await tree.children()
  assert.equal(roots[0].label,'全部文件 · 切换视图')
  assert.deepEqual(roots.filter(e=>e.kind).map(i=>i.path),['笔记','A.um','图.mmd'])
  const [nested]=await tree.children(await folder())
  for(const row of [nested,roots.find(e=>e.path==='图.mmd')])await tree.run(row.command.command,...row.command.arguments)
  assert.equal(calls[0][1].scheme,'unimap-vault')
  assert.equal(calls[0][1].path,'/笔记/A.um')
  assert.equal(calls[0][1].query,scope(state.root)+'&resource='+resource(2))
  assert.equal(calls[0][2],'unimap.editor')
  assert.equal(calls[1][2],'unimap.mermaidEditor')
  await tree.run('unimap.findMap')
  assert.equal(calls.at(-1)[1].path,'/笔记/A.um')
  await tree.select('')
  assert.ok(requests.every(r=>r.viewId==='all-files'))
  assert.ok(state.refresh)
})

test('creates in the selected logical folder and opens the new resource without exposing its storage UUID',async()=>{
  const {tree,calls,writes,state,folder}=fixture()
  assert.equal((await tree.run('unimap.newMapInFolder',await folder())).ok,true)
  const [write]=writes()
  assert.equal(write.method,'createMap')
  assert.equal(write.viewId,'all-files')
  assert.equal(write.parentId,'dir')
  assert.equal(write.name,'示例.um')
  assert.equal(parseUmFile(write.text).document.root.text,'示例')
  assert.equal(calls[0][1].path,'/UniMap/'+resource(5)+'.um')
  assert.equal(calls[0][1].query,scope(state.root)+'&resource='+resource(5))
  assert.equal(tree.sidebarName(calls[0][1]),'示例.um')
  state.input='流程'
  await tree.run('unimap.newDiagram',await folder())
  assert.equal(writes()[1].name,'流程.mmd')
  assert.match(writes()[1].text,/flowchart/)
  assert.equal(calls.at(-1)[2],'unimap.mermaidEditor')
  await tree.run('unimap.newFolder',await folder())
  assert.deepEqual(writes()[2].action,{type:'mkdir',parentId:'dir',name:'流程'})
})

test('cancellation, traversal, case-insensitive duplicates and a vault switch never write',async()=>{
  const {tree,state,writes,calls,folder}=fixture()
  const dir=await folder()
  for (const name of [undefined,'../test','a.um','a.UM','.hidden','wrong.mmd']) {
    state.input=name
    assert.equal((await tree.run('unimap.newMap',dir)).ok,false)
  }
  state.input='new'
  state.onPrompt=()=>{state.root='/test-B'}
  await tree.run('unimap.newMap',dir)
  assert.deepEqual(calls,[])
  assert.deepEqual(writes(),[])
})

test('filter changes preserve one directory, block ambiguous creation, and reject pre-switch references',async()=>{
  const {tree,state,writes,errors,folder}=fixture()
  state.saved={viewId:'course',scope:scope(state.root)}
  const old=await folder()
  assert.equal(old.viewId,'course')
  assert.equal((await tree.run('unimap.newMap',old)).reason,'MAP_FILTER_ACTIVE')
  assert.match(errors.at(-1),/全部文件/)
  await tree.select('')
  assert.equal(state.saved.viewId,'all-files')
  await tree.run('unimap.newMapInFolder',old)
  assert.deepEqual(writes(),[])
})

test('empty, unavailable and switched vaults never fall back to a physical tree and reconnect without reload',async()=>{
  const {tree,state,entries,folder,listeners}=fixture()
  state.offline=true
  assert.equal((await tree.children())[0].command.command,'unimap.checkServer')
  state.offline=false
  assert.equal((await tree.run('unimap.checkServer')).ok,true)
  await tree.select('course')
  assert.equal((await folder()).viewId,'course')
  state.root='/other'
  for(const cb of listeners)cb({type:'vault-switched',payload:{root:state.root}})
  const fresh=await folder()
  assert.equal(fresh.scope,scope(state.root))
  assert.equal(fresh.viewId,'all-files')
  entries.length=0
  assert.ok((await tree.children()).some(row=>row.command?.command==='unimap.newMap'))
  tree.dispose()
  assert.equal(listeners.size,0)
})

test('a deleted saved filter restores all-files rather than exposing the physical filesystem',async()=>{
  const {tree,state,folder}=fixture()
  state.saved={viewId:'retired',scope:scope(state.root)}
  assert.equal((await folder()).viewId,'all-files')
})

test('a populated directory still shows explicit root creation; folders retain their real menu context',async()=>{
  const {tree,folder,writes}=fixture()
  const row=(await tree.children()).find(e=>e.command?.command==='unimap.newMap')
  assert.ok(row)
  assert.equal((await folder()).contextValue,'unimap.folder')
  await tree.run(row.command.command,...row.command.arguments)
  assert.equal(writes()[0].parentId,null)
})

test('a filtered create offers an explicit, vault-bound way to clear the filter without creating a file',async()=>{
  const {tree,state,folder,writes}=fixture()
  await tree.select('course')
  state.accept=true
  const result=await tree.run('unimap.newMapInFolder',await folder())
  assert.equal(result.reason,'MAP_FILTER_ACTIVE')
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(state.selection, {baseViewId:'all-files',vaultScope:scope(state.root)})
  assert.deepEqual(writes(),[])
})
