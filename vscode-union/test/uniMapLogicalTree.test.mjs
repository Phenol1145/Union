import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const bundle = buildSync({
  entryPoints: [fileURLToPath(new URL('../src/builtins/unimapLogicalTree.ts', import.meta.url))],
  platform: 'node', format: 'cjs', bundle: true, write: false,
})
const output = {}
new Function('module','require',bundle.outputFiles[0].text)(output, createRequire(import.meta.url))
const { createLogicalTree } = output.exports
const scope = 'vault=' + createHash('sha256').update('/vault-one').digest('hex')

function fixture() {
  const file = {
    id:'file-id', parentId:'folder', kind:'file', name:'导论.um', path:'课程/导论.um',
    resourceId:'10000000-0000-4000-8000-000000000001', relPath:'inbox/source.um', physicalId:'workspace://inbox/source.um',
  }
  const entries = [
    {id:'folder', parentId:null, kind:'folder', name:'课程', path:'课程'},
    {id:'other', parentId:null, kind:'folder', name:'研究', path:'研究'},
    file,
    {...file, id:'excluded', parentId:null, physicalId:'materials://inbox/source.um'},
    {...file, id:'unsafe', parentId:null, relPath:'../bad.um'},
    {...file, id:'plain', parentId:null, relPath:'inbox/not-a-map.txt'},
  ]
  const calls = [], opened = [], messages = [], contexts = []
  const state = {
    root:'/vault-one', input:'新标题', confirm:false, revision:3, refresh:0, resolved:file,
    hidden:[{resourceId:'hidden', relPath:'inbox/removed.um'}],
  }
  const client = {
    get currentServerUrl() { return state.endpoint ?? 'http://127.0.0.1:22001' },
    server:{info:async()=>({vaultRoot:state.root})},
    storage:{views:{list:async()=>({views:[{id:'course',name:'课程视图'},{id:'lab',name:'研究视图'}]})}},
    async call(ns,method,params) {
      calls.push({ns,method,params})
      if (state.error) throw Object.assign(Error('private reason'),{code:state.error})
      if (method === 'resolve') return state.resolved
      if (method === 'change') state.revision++
      return {viewId:params.viewId,revision:state.revision,entries,hidden:state.hidden}
    },
  }
  const code = {
    TreeItem:class { constructor(label,collapsibleState) { Object.assign(this,{label,collapsibleState}) } },
    TreeItemCollapsibleState:{None:0,Collapsed:1}, ThemeIcon:class {},
    Uri:{from:components=>components},
    commands:{async executeCommand(...args){contexts.push(args)}},
    window:{
      async showInputBox(options) {state.prompt?.();return state.input ?? options.value},
      async showQuickPick(choices) {return state.pick?.(choices)},
      async showWarningMessage(message, options, accept) {messages.push(message);return state.confirm ? accept : undefined},
      showErrorMessage(message) {messages.push(message)},
      async showInformationMessage(message,undo) {messages.push(message);return state.undo?.(undo)},
    },
  }
  const tree = createLogicalTree(code,()=>client,()=>state.refresh++,async (...args)=>{opened.push(args);return {ok:true}})
  async function rows() {
    const roots = await tree.children()
    const folder = roots.find(row=>row.id==='folder')
    const other = roots.find(row=>row.id==='other')
    const [map] = await tree.children(folder)
    return {roots,folder,other,map}
  }
  const actions = ()=>calls.filter(c=>c.method==='change').map(c=>c.params.action)
  return {tree,state,rows,opened,messages,calls,contexts,actions,client,entries}
}

const original = (path,kind='map') => ({id:scope+'/'+path,path,kind,scope})

test('first drag from originals chooses a view, maps the physical locator to its alias, and moves only the reference',async()=>{
  const {tree,state,calls,actions,client}=fixture()
  client.storage.views.list=async()=>({views:[
    {id:'materials',name:'原料库',source:{spaces:['materials']}},
    {id:'course',name:'课程视图',source:{spaces:['workspace']}},
  ]})
  state.pick=items=>{
    assert.deepEqual(items.map(i=>i.viewId),['course'])
    return items[0]
  }
  const result=await tree.drop(original('inbox/source.um'),original('研究','folder'))
  assert.equal(result.ok,true)
  assert.deepEqual(tree.selected(),{viewId:'course',scope})
  assert.deepEqual(actions(),[{type:'move',id:'file-id',parentId:'other'}])
  assert.deepEqual(calls.map(c=>c.method),['list','change'])
  assert.equal(state.refresh,1)
  assert.ok(calls.every(c=>c.ns==='storage.vfs' && c.params.expectedVaultRoot===state.root))
  assert.equal(calls.at(-1).params.expectedRevision,3)
})

test('a failed first move keeps the original list, including after a revision conflict',async()=>{
  const {tree,state,client,messages}=fixture()
  state.pick=items=>items[0]
  const call=client.call
  client.call=async (ns,method,params)=>{
    if (method==='change') throw Object.assign(new Error('conflict'),{code:'CONFLICT'})
    return call(ns,method,params)
  }
  const result=await tree.drop(original('inbox/source.um'),original('研究','folder'))
  assert.equal(result.ok,false)
  assert.equal(tree.active(),false)
  assert.match(messages.at(-1),/视图已更新/)
})

test('first folder drag rejects a divergent logical subtree and cannot move into itself',async()=>{
  const {tree,state,entries,actions}=fixture()
  state.pick=items=>items[0]
  const folder=original('课程','folder'), target=original('研究','folder')
  await tree.drop(folder,target)
  assert.deepEqual(actions(),[])
  Object.assign(entries[2],{relPath:'课程/source.um',physicalId:'workspace://课程/source.um'})
  await tree.drop(folder,original('课程/子目录','folder'))
  assert.deepEqual(actions(),[])
  await tree.drop(folder,target)
  assert.deepEqual(actions(),[{type:'move',id:'folder',parentId:'other'}])
})

test('original drag honours cancellation, concurrent selection, scope and projection boundaries',async()=>{
  const {tree,state,actions,calls}=fixture()
  const file=original('inbox/source.um'), folder=original('研究','folder')
  assert.equal((await tree.drop(file,folder)).reason,'CANCELLED')
  assert.equal(tree.active(),false)
  state.pick=items=>items[0]
  for (const bad of [{...folder,scope:'different'},original('../unsafe','folder'),{...folder,viewId:'course'}]) {
    assert.equal((await tree.drop(file,bad)).ok,false)
  }
  assert.equal(calls.length,0)
  state.pick=async items=>{await tree.select('lab');return items[0]}
  await tree.drop(file,folder)
  assert.equal(tree.selected().viewId,'lab')
  await tree.drop(file,folder)
  await tree.select('')
  state.pick=items=>{state.root='/elsewhere';return items[0]}
  assert.equal((await tree.drop(file,folder)).ok,false)
  assert.deepEqual(actions(),[])
  assert.equal(tree.active(),false)
})

test('original drag to a file uses its logical parent, blank space means root, and excluded files cannot move',async()=>{
  for (const [target,parentId] of [[original('研究/another.um'),'other'],[undefined,null]]) {
    const {tree,state,actions}=fixture()
    state.pick=items=>items[0]
    await tree.drop(original('inbox/source.um'),target)
    assert.deepEqual(actions(),[{type:'move',id:'file-id',parentId}])
  }
  const {tree,state,messages,actions}=fixture()
  state.pick=items=>items[0]
  await tree.drop(original('inbox/removed.um'),original('研究','folder'))
  assert.deepEqual(actions(),[])
  assert.match(messages.at(-1),/不包含|未收录|找不到/)
  assert.equal(tree.active(),false)
})

test('an empty physical destination needs consent to create its missing logical folder',async()=>{
  const {tree,state,actions,entries,client}=fixture()
  state.pick=items=>items[0]
  const file=original('inbox/source.um'), folder=original('空目录','folder')
  await tree.drop(file,folder)
  assert.deepEqual(actions(),[])
  assert.equal(tree.active(),false)
  state.confirm=true
  const call=client.call
  client.call=async (ns,method,params)=>{
    if (params.action?.type==='mkdir') entries.push({kind:'folder',id:'new',parentId:null,name:'空目录',path:'空目录'})
    return call(ns,method,params)
  }
  await tree.drop(file,folder)
  assert.deepEqual(actions(),[{type:'mkdir',name:'空目录',parentId:null},{type:'move',id:'file-id',parentId:'new'}])
})

test('dropping in the same logical folder does not submit a redundant move',async()=>{
  const {tree,rows,messages,actions}=fixture()
  await tree.select('course')
  const {map,folder}=await rows()
  await tree.drop(map,folder)
  assert.deepEqual(actions(),[])
  assert.match(messages.at(-1),/已在|已经/)
})

test('choosing a view displays logical names but only opens re-resolved workspace map identities',async()=>{
  const {tree,state,rows,opened,calls} = fixture()
  assert.equal(tree.active(),false)
  state.pick = items=>items.find(i=>i.label==='课程视图')
  assert.equal((await tree.select()).viewId,'course')
  assert.deepEqual(tree.selected(),{viewId:'course',scope})
  const {roots,map}=await rows()
  assert.equal(roots[0].command.command,'unimap.selectStorageView')
  assert.deepEqual(roots.filter(r=>r.kind).map(r=>r.id),['folder','other'])
  assert.equal(map.label,'导论.um')
  assert.equal(map.path,'课程/导论.um')
  assert.equal(map.contextValue,'unimap.map')
  assert.equal(map.command.command,'unimap.openMap')
  assert.deepEqual(map.resourceUri,{scheme:'unimap-vault',path:'/inbox/source.um',query:scope+'&resource=10000000-0000-4000-8000-000000000001'})
  await tree.run(map.command.command,...map.command.arguments)
  assert.deepEqual(calls.at(-1).params,{viewId:'course',id:'file-id',resourceId:'10000000-0000-4000-8000-000000000001',expectedVaultRoot:state.root})
  state.pick = items=>items.find(i=>i.label==='导论.um')
  await tree.run('unimap.findMap')
  assert.deepEqual(opened,[['inbox/source.um',scope,'10000000-0000-4000-8000-000000000001'],['inbox/source.um',scope,'10000000-0000-4000-8000-000000000001']])
  assert.ok(calls.every(c=>c.ns==='storage.vfs'))
  assert.equal((await tree.select('')).viewId,'')
  assert.equal(tree.active(),false)
})

test('sidebar alias comes only from the selected view and matching Vault, physical path and resource',async()=>{
  const {tree,state,rows,calls} = fixture()
  await tree.select('course')
  const {map}=await rows()
  const uri=map.resourceUri
  const before=calls.length
  assert.equal(tree.sidebarName(uri),'导论.um')
  for(const changed of [
    {scheme:'file'}, {path:'/other/source.um'}, {query:scope},
    {query:uri.query.replace(scope,'vault='+'a'.repeat(64))},
    {query:uri.query.slice(0,-1)+'2'}, {authority:'elsewhere'},
  ]) assert.equal(tree.sidebarName({...uri,...changed}),undefined)
  assert.equal(calls.length,before,'label lookup does not access the gateway')
  state.endpoint='http://127.0.0.1:22102'
  assert.equal(tree.sidebarName(uri),undefined)
  state.resolved.name='新标题.um'
  state.resolved.path='课程/新标题.um'
  await tree.select('lab')
  assert.equal(tree.sidebarName(uri),'新标题.um')
  await tree.select('')
  assert.equal(tree.sidebarName(uri),undefined)
})

test('after the active sidebar presents a new view the next root read sees external revisions',async()=>{
  const {tree,state,rows,calls}=fixture()
  await tree.select('course')
  const {map}=await rows()
  await tree.select('lab')
  const before=calls.length
  assert.equal(tree.sidebarName(map.resourceUri),'导论.um')
  assert.equal(calls.length,before)
  state.revision++
  assert.equal((await rows()).map.revision,state.revision)
})

test('rename, folder creation, cut/paste and drag submit only view-scoped actions with exact revisions',async()=>{
  const {tree,state,rows,calls,contexts,actions}=fixture()
  await tree.select('course')
  await tree.run('unimap.renameMap',(await rows()).map)
  await tree.run('unimap.newFolder',(await rows()).folder)
  await tree.run('unimap.renameFolder',(await rows()).folder)
  const {map,other}=await rows()
  await tree.run('unimap.selectForMove',map)
  assert.deepEqual(contexts.at(-1),['setContext','unimap.hasMoveSource',true])
  await tree.run('unimap.moveToTargetFolder',other)
  assert.deepEqual(contexts.at(-1),['setContext','unimap.hasMoveSource',false])
  await tree.drop((await rows()).map,undefined)
  assert.deepEqual(actions(),[
    {type:'rename',id:'file-id',name:'新标题.um'},
    {type:'mkdir',parentId:'folder',name:'新标题'},
    {type:'rename',id:'folder',name:'新标题'},
    {type:'move',id:'file-id',parentId:'other'},
    {type:'move',id:'file-id',parentId:null},
  ])
  assert.deepEqual(calls.filter(c=>c.method==='change').map(c=>c.params.expectedRevision),[3,4,5,6,7])
  assert.ok(calls.every(c=>c.ns==='storage.vfs' && c.params.viewId==='course' && c.params.expectedVaultRoot===state.root))
})

test('unlink is confirmed, applies only to one reference, and can be restored',async()=>{
  const {tree,state,rows,actions,messages}=fixture()
  await tree.select('course')
  const {map}=await rows()
  await tree.run('unimap.deleteMap',map)
  assert.deepEqual(actions(),[])
  assert.match(messages.at(-1),/原件/)
  state.confirm=true
  await tree.run('unimap.deleteMap',map)
  const restore=(await rows()).roots.find(i=>i.command?.command==='unimap.restoreStorageRef')
  state.pick=items=>items[0]
  await tree.run(restore.command.command,...(restore.command.arguments || []))
  assert.deepEqual(actions(),[{type:'unlink',id:'file-id'},{type:'restore',resourceId:'hidden'}])
})

test('foreign, stale, unsafe or mismatched entries never open paths or make physical changes',async()=>{
  const {tree,state,rows,opened,actions,messages,contexts}=fixture()
  await tree.select('course')
  const {map,folder}=await rows()
  for (const cmd of ['unimap.newMap','unimap.newMapInFolder','unimap.newDiagram']) {
    assert.equal((await tree.run(cmd,folder)).ok,false)
  }
  for (const input of ['../evil','wrong.mmd','x/../bad']) {
    state.input=input
    assert.equal((await tree.run('unimap.renameMap',map)).ok,false)
  }
  state.resolved={...state.resolved,resourceId:'other-resource'}
  await tree.run('unimap.openMap',map)
  await tree.run('unimap.selectForMove',map)
  await tree.select('lab')
  assert.equal(contexts.at(-1)[2],false)
  await tree.run('unimap.moveToTargetFolder',(await rows()).other)
  await tree.drop(map,(await rows()).other)
  await tree.run('unimap.openMap',map)
  state.input='safe'
  state.revision++
  const fresh=await rows()
  await tree.drop({...fresh.map,revision:state.revision-1},fresh.other)
  state.prompt=()=>{state.root='/different-vault'}
  await tree.run('unimap.renameMap',fresh.map)
  assert.deepEqual(actions(),[])
  assert.deepEqual(opened,[])
  assert.ok(messages.length)
})

test('unsupported server reports failure without issuing physical fallback requests',async()=>{
  const {tree,state,messages,calls}=fixture()
  state.error='METHOD_NOT_FOUND'
  assert.equal((await tree.select('course')).ok,false)
  assert.equal(tree.active(),false)
  assert.equal(messages.length,1)
  assert.ok(calls.every(c=>c.ns==='storage.vfs'))
})

test('a stale restore action, a changed server and a cancelled cut cannot target the next selection',async()=>{
  const {tree,state,rows,actions,calls}=fixture()
  await tree.select('course')
  const {roots,map,other}=await rows()
  const restore=roots.find(row=>row.command?.command==='unimap.restoreStorageRef')
  await tree.run('unimap.selectForMove',map)
  await tree.run('unimap.cancelMove')
  assert.equal((await tree.run('unimap.moveToTargetFolder',other)).ok,false)
  await tree.select('lab')
  state.pick=items=>items[0]
  assert.equal((await tree.run(restore.command.command,...restore.command.arguments)).ok,false)
  const next=await rows()
  state.endpoint='http://127.0.0.1:22004'
  const count=calls.length
  await tree.children()
  assert.equal(calls.length,count,'stale client must not list another server with the old root')
  assert.equal((await tree.run('unimap.renameMap',next.map)).ok,false)
  assert.deepEqual(actions(),[])
})

test('type-specific context commands cannot act on a different entry kind',async()=>{
  const {tree,state,rows,actions}=fixture()
  await tree.select('course')
  const {map,other}=await rows()
  state.confirm=true
  for (const [command,row] of [['renameFolder',map],['deleteFolder',map],['deleteMap',other],['renameMap',other]]) {
    assert.equal((await tree.run('unimap.'+command,row)).ok,false)
  }
  assert.deepEqual(actions(),[])
})

test('context menu follows the selected view and resets after explicitly returning to originals',async()=>{
  const {tree,contexts}=fixture()
  await tree.select('course')
  await tree.select('')
  assert.deepEqual(contexts.filter(row=>row[1]==='unimap.storageViewActive').map(row=>row[2]),[true,false])
})

test('restoring a different vault scope is cancelled before issuing any view calls',async()=>{
  const {tree,calls}=fixture()
  assert.equal((await tree.select('course','wrong-vault')).reason,'CANCELLED')
  assert.equal(tree.active(),false)
  assert.deepEqual(calls,[])
  assert.equal((await tree.select('course',scope)).ok,true)
})

test('initial presentation and local mutations reuse the returned snapshot, while refresh still resyncs',async()=>{
  const { tree, calls, rows, state } = fixture()
  const scans = () => calls.filter(c=>c.method==='list').length
  await tree.select('course')
  const {map,other} = await rows()
  assert.equal(scans(),1)
  await tree.drop(map,other)
  await rows()
  assert.equal(scans(),1)
  state.revision++
  await tree.run('unimap.refreshMaps')
  assert.equal((await rows()).map.revision,state.revision)
  assert.equal(scans(),2)
  await tree.select('lab')
  state.root = '/other'
  assert.ok(!(await tree.children()).some(e=>e.kind === 'file' || e.kind === 'folder'))
})

test('undo reverses a move or alias only in the original session at the returned revision',async()=>{
  const {tree,state,rows,calls,actions} = fixture()
  const settle = () => new Promise(resolve => setImmediate(resolve))
  await tree.select('course')
  state.undo = button => button
  const { map, other } = await rows()
  await tree.drop(map,other)
  await settle()
  await tree.run('unimap.renameMap',(await rows()).map)
  await settle()
  assert.deepEqual(actions(),[
    {type:'move',id:'file-id',parentId:'other'},
    {type:'move',id:'file-id',parentId:'folder'},
    {type:'rename',id:'file-id',name:'新标题.um'},
    {type:'rename',id:'file-id',name:'导论.um'},
  ])
  assert.deepEqual(calls.filter(c=>c.method==='change').map(c=>c.params.expectedRevision),[3,4,5,6])
  let later
  state.undo = button => new Promise(resolve=>{ later=()=>resolve(button) })
  await tree.run('unimap.renameFolder',(await rows()).folder)
  await tree.select('lab')
  later()
  await settle()
  assert.equal(actions().length,5)
})
