import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const bundle = buildSync({
  entryPoints: [fileURLToPath(new URL('../src/builtins/unistorageLogicalTree.ts', import.meta.url))],
  platform: 'node', format: 'cjs', bundle: true, write: false,
})
const output = {}
new Function('module','require',bundle.outputFiles[0].text)(output, createRequire(import.meta.url))
const { createDatasetLogicalTree } = output.exports
const scope = 'vault=' + createHash('sha256').update('/workspace').digest('hex')

function fixture() {
  const entry = (category,id,name,extension) => {
    const relPath = 'UniMaterials/' + category + '/identical.' + extension
    return {
      id, resourceId:'ptr:'+id, parentId:'chapter', kind:'file', name, path:'第一章/'+name,
      dataset:{ category, id:'identical', name:'原名' }, relPath, physicalId:'workspace://'+relPath,
    }
  }
  const table = entry('tables','table','逻辑表.ustd','ustd')
  const graph = entry('graphs','graph','逻辑图.usgd','usgd')
  const entries = [
    { id:'chapter', parentId:null, kind:'folder', name:'第一章', path:'第一章' },
    { id:'second', parentId:null, kind:'folder', name:'第二章', path:'第二章' },
    table,graph,
  ]
  const opened=[],simulated=[],calls=[],messages=[],contexts=[]
  const state = {
    root:'/workspace', projection:'datasets', revision:1, input:'改名', confirm:false,
    hidden:[{ resourceId:'ptr:removed', relPath:'UniMaterials/tables/removed.ustd' }],
  }
  const client = {
    get currentServerUrl() {return state.endpoint ?? 'http://127.0.0.1:23119'},
    server: {info:async()=>({vaultRoot:state.root})},
    storage:{views:{list:async()=>({views:[
      {id:'all-files',name:'全部文件',source:{spaces:[]}},
      {id:'class',name:'课程',source:{spaces:['workspace']}},
      {id:'other',name:'原料库',source:{spaces:['materials']}},
    ]})}},
    async call(ns,method,params) {
      calls.push({ns,method,params})
      if (state.error) throw Object.assign(new Error('internal details'),{code:state.error})
      if (method==='resolve') return state.resolved ?? entries.find(e=>e.id===params.id)
      if (method==='changeDatasets') state.revision++
      return {viewId:params.viewId,projection:state.projection,revision:state.revision,entries,hidden:state.hidden}
    },
  }
  const code = {
    TreeItem:class {constructor(label,collapsibleState){Object.assign(this,{label,collapsibleState})}},
    TreeItemCollapsibleState:{None:0,Collapsed:1}, ThemeIcon:class {},
    commands:{async executeCommand(...args){contexts.push(args)}},
    window:{
      async showInputBox(options){state.prompt?.();return state.input ?? options.value},
      async showQuickPick(choices){return state.pick?.(choices)},
      async showWarningMessage(message,options,accept){messages.push(message);return state.confirm ? accept : undefined},
      showErrorMessage(message){messages.push(message)},
      async showInformationMessage(message,undo){messages.push(message);return state.undo?.(undo)},
    },
  }
  const tree=createDatasetLogicalTree(code,()=>client,()=>{},
    async (...args)=>{opened.push(args);return {ok:true}},
    async (...args)=>{simulated.push(args);return {ok:true}})
  const rows = async () => {
    const roots=await tree.children()
    const folder=roots.find(row=>row.id==='chapter')
    const other=roots.find(row=>row.id==='second')
    const files=await tree.children(folder)
    return {roots,folder,other,files,table:files[0],graph:files[1]}
  }
  const actions=()=>calls.filter(c=>c.method==='changeDatasets').map(c=>c.params.action)
  return {tree,state,rows,opened,simulated,calls,actions,contexts,messages,entries,table,graph}
}

test('workspace views bind aliases to distinct original table and graph pointers with the same dataset ID',async()=>{
  const {tree,state,rows,opened,calls,contexts}=fixture()
  let choices
  state.pick=items=>{choices=items.map(i=>i.viewId);return items.find(i=>i.viewId==='class')}
  assert.equal((await tree.select()).ok,true)
  assert.deepEqual(choices,['','all-files','class'])
  assert.deepEqual(tree.selected(),{viewId:'class',scope})
  const {roots,folder,table,graph}=await rows()
  assert.equal(roots[0].command.command,'unistorage.selectDatasetView')
  assert.equal(folder.contextValue,'unistorage.logicalFolder')
  assert.equal(table.contextValue,'unistorage.logicalTable')
  assert.equal(graph.contextValue,'unistorage.logicalGraph')
  assert.equal(table.label,'逻辑表.ustd')
  assert.equal(graph.label,'逻辑图.usgd')
  assert.equal(table.dataset.name,'原名')
  assert.equal(table.resourceUri,undefined)
  for (const row of [table,graph]) {
    assert.equal(row.command.command,'unistorage.openLogicalDataset')
    const [ref]=row.command.arguments
    await tree.run(row.command.command,{...ref,dataset:{id:'forged'},relPath:'wrong',name:'wrong',serverUrl:'https://bad'})
  }
  assert.deepEqual(opened,[
    [{category:'tables',id:'identical',name:'原名'},{expectedVaultRoot:'/workspace',resourceId:'ptr:table'}],
    [{category:'graphs',id:'identical',name:'原名'},{expectedVaultRoot:'/workspace',resourceId:'ptr:graph'}],
  ])
  assert.ok(calls.every(c=>c.ns==='storage.vfs' && c.params.projection==='datasets' && c.params.expectedVaultRoot===state.root))
  assert.equal((await tree.select('')).ok,true)
  assert.equal(tree.active(),false)
  assert.deepEqual(contexts.filter(c=>c[1]==='unistorage.datasetViewActive').map(c=>c[2]),[true,false])
})

test('dynamics resolves only a current graph pointer and ignores supplied alias data',async()=>{
  const {tree,state,rows,opened,simulated,calls}=fixture()
  await tree.select('class')
  const {graph,table,folder}=await rows()
  const simulate=ref=>tree.run('unistorage.openDynamics',ref)
  assert.equal((await simulate({...graph,dataset:{category:'tables',id:'wrong'},name:'other',
    serverUrl:'https://wrong',vfs:{expectedVaultRoot:'/wrong'}})).ok,true)
  assert.equal(calls.at(-1).method,'resolve')
  assert.equal((await simulate(table)).ok,false)
  assert.equal((await simulate(folder)).ok,false)
  assert.equal((await simulate({...graph,projection:undefined})).ok,false)
  assert.equal((await simulate({...graph,resourceId:'wrong'})).ok,false)
  assert.equal((await simulate({...graph,revision:0})).ok,false)
  state.resolved={...graph,dataset:{category:'graphs',id:'other',name:'other'}}
  assert.equal((await simulate(graph)).ok,false)
  state.resolved=undefined
  state.root='/other'
  assert.equal((await simulate(graph)).ok,false)
  assert.deepEqual(simulated,[
    [{category:'graphs',id:'identical',name:'原名'},{expectedVaultRoot:'/workspace',resourceId:'ptr:graph'}],
  ])
  assert.deepEqual(opened,[])
})

test('move, rename, nested folders, unlink and restore submit only VFS changes at the current revision',async()=>{
  const {tree,state,rows,actions,contexts,calls}=fixture()
  await tree.select('all-files')
  await tree.run('unistorage.newLogicalFolder',(await rows()).folder)
  await tree.run('unistorage.renameLogicalEntry',(await rows()).graph)
  await tree.run('unistorage.renameLogicalEntry',(await rows()).folder)
  const {table,other}=await rows()
  await tree.run('unistorage.selectLogicalMove',table)
  assert.deepEqual(contexts.at(-1),['setContext','unistorage.hasLogicalMoveSource',true])
  await tree.run('unistorage.moveLogicalHere',other)
  assert.deepEqual(contexts.at(-1),['setContext','unistorage.hasLogicalMoveSource',false])
  await tree.drop((await rows()).graph)
  await tree.run('unistorage.removeLogicalEntry',(await rows()).table)
  assert.equal(actions().length,5)
  state.confirm=true
  await tree.run('unistorage.removeLogicalEntry',(await rows()).table)
  const link=(await rows()).roots.find(i=>i.command?.command==='unistorage.restoreLogicalEntry')
  state.pick=choices=>choices[0]
  await tree.run(link.command.command,...link.command.arguments)
  assert.deepEqual(actions(),[
    {type:'mkdir',parentId:'chapter',name:'改名'},
    {type:'rename',id:'graph',name:'改名.usgd'},
    {type:'rename',id:'chapter',name:'改名'},
    {type:'move',id:'table',parentId:'second'},
    {type:'move',id:'graph',parentId:null},
    {type:'unlink',id:'table'},
    {type:'restore',resourceId:'ptr:removed'},
  ])
  assert.deepEqual(calls.filter(c=>c.method==='changeDatasets').map(c=>c.params.expectedRevision),[1,2,3,4,5,6,7])
  assert.ok(calls.every(c=>c.ns==='storage.vfs' && c.params.projection==='datasets' && c.params.viewId==='all-files'))
})

test('an obsolete or mixed-projection server never lets dataset actions modify the map tree',async()=>{
  const {tree,state,calls,messages}=fixture()
  assert.equal((await tree.select('other')).ok,false)
  assert.equal((await tree.select('class','wrong-vault')).ok,false)
  assert.equal(calls.length,0)
  state.projection=undefined
  assert.equal((await tree.select('class')).ok,false)
  assert.equal(tree.active(),false)
  assert.match(messages.at(-1),/升级/)
  state.projection='datasets'
  await tree.select('class')
  state.projection='maps'
  assert.equal((await tree.run('unistorage.newLogicalFolder')).ok,false)
  assert.ok(!(await tree.children()).some(e=>e.kind))
  assert.equal(calls.some(c=>c.method==='change'),false)
  state.error='METHOD_NOT_FOUND'
  assert.equal((await tree.run('unistorage.newLogicalFolder')).ok,false)
  assert.equal(calls.at(-1).method,'changeDatasets')
  assert.match(messages.at(-1),/升级/)
})

test('restore shows original names alongside stable paths, and omits foreign or mismatched datasets',async()=>{
  const {tree,state,actions}=fixture()
  state.hidden.push(
    {resourceId:'ptr:2',relPath:'UniMaterials/graphs/second.usgd',dataset:{category:'graphs',id:'second',name:'第二章'}},
    {resourceId:'ptr:3',relPath:'other/third.ustd'},
    {resourceId:'ptr:4',relPath:'UniMaterials/graphs/fourth.usgd',dataset:{category:'graphs',id:'third',name:'第四章'}},
    {resourceId:'ptr:5',relPath:'UniMaterials/tables/_system_vault_files.ustd'},
  )
  await tree.select('class')
  let picks
  state.pick=choices=>{picks=choices;return choices[1]}
  await tree.run('unistorage.restoreLogicalEntry')
  assert.deepEqual(picks.map(i=>i.label),['UniMaterials/tables/removed.ustd','第二章'])
  assert.equal(picks[1].description,'UniMaterials/graphs/second.usgd')
  assert.deepEqual(actions(),[{type:'restore',resourceId:'ptr:2'}])
})

test('duplicate aliases, cancelled moves and pending commands from another selection stay local',async()=>{
  const {tree,state,rows,actions}=fixture()
  await tree.select('class')
  const {table,other,folder}=await rows()
  state.input='第二章'
  assert.equal((await tree.run('unistorage.renameLogicalEntry',folder)).ok,false)
  await tree.run('unistorage.selectLogicalMove',table)
  await tree.run('unistorage.cancelLogicalMove')
  assert.equal((await tree.run('unistorage.moveLogicalHere',other)).ok,false)
  assert.equal((await tree.drop({...table,projection:undefined},other)).ok,false)
  state.prompt=()=>tree.clear()
  assert.equal((await tree.run('unistorage.renameLogicalEntry',table)).ok,false)
  assert.deepEqual(actions(),[])
})

test('unsafe files, mismatched identities, old rows and crossed vaults cannot redirect an editor or action',async()=>{
  const {tree,state,rows,actions,opened,entries,table,graph}=fixture()
  const systemPath='UniMaterials/tables/_system_vault_files.ustd'
  entries.push({...table,id:'foreign',physicalId:'materials://'+table.relPath},
    {...table,id:'mismatch',dataset:graph.dataset},{...table,id:'unbound',dataset:undefined},
    {...table,id:'system',relPath:systemPath,physicalId:'workspace://'+systemPath,dataset:{...table.dataset,id:'_system_vault_files'}},
    {...table,id:'badpath',path:'../bad.ustd'},{...table,id:'map',relPath:'other.um'})
  await tree.select('class')
  const result=await rows()
  assert.deepEqual(result.files.map(e=>e.id),['table','graph'])
  for (const bad of [
    {...graph,id:table.id,resourceId:table.resourceId},{...table,resourceId:'different-pointer'},
    {...table,dataset:{...table.dataset,id:'changed'}},{...table,dataset:undefined},
  ]) {
    state.resolved=bad
    assert.equal((await tree.run('unistorage.openLogicalDataset',result.table)).ok,false)
  }
  for (const input of ['../../bad','wrong.usgd','a/b','']) {
    state.input=input
    assert.equal((await tree.run('unistorage.renameLogicalEntry',result.table)).ok,false)
  }
  await tree.run('unistorage.selectLogicalMove',result.table)
  await tree.select('all-files')
  await tree.run('unistorage.moveLogicalHere',(await rows()).other)
  await tree.drop(result.table)
  state.root='/other'
  await tree.drop((await tree.children()).find(x=>x.kind==='folder'))
  assert.deepEqual(actions(),[])
  assert.deepEqual(opened,[])
})

test('undo is scoped to the originating revision and the unchanged physical target',async()=>{
  const {tree,state,rows,actions}=fixture()
  await tree.select('class')
  state.undo=button=>button
  await tree.run('unistorage.renameLogicalEntry',(await rows()).table)
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(actions(),[
    {type:'rename',id:'table',name:'改名.ustd'},
    {type:'rename',id:'table',name:'逻辑表.ustd'},
  ])
})
