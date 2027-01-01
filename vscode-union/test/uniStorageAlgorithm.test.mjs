import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

function load(name) {
    const bundle = buildSync({
        entryPoints: [fileURLToPath(new URL('../src/builtins/' + name + '.ts', import.meta.url))],
        platform:'node', format:'cjs', bundle:true, write:false, external:['vscode'],
    })
    const output = {}
    new Function('module','require',bundle.outputFiles[0].text)(output, createRequire(import.meta.url))
    return output.exports
}

const { createDatasetTree } = load('unistorageDatasets')
const code = {
    TreeItemCollapsibleState:{ None:0, Collapsed:1 },
    TreeItem:class { constructor(label,collapsibleState) { Object.assign(this,{label,collapsibleState}) } },
    ThemeIcon:class { constructor(id){ this.id=id } },
}
const scope='vault='+'a'.repeat(64)
const other='vault='+'b'.repeat(64)
const descriptors = [
    { category:'graphs',id:'algorithm.problems',name:'AlgorithmProblem · 题目关系',count:3 },
    { category:'tables',id:'algorithm.topic',name:'Topic · 主题',count:5 },
    { category:'tables',id:'algorithm.difficulty',name:'Difficulty · 难度',count:4 },
    { category:'tables',id:'algorithm.contest',name:'Contest · 赛事',count:4 },
]
function fixture() {
    const calls=[], panels=[]
    const client={
        currentServerUrl:'http://127.0.0.1:12345',
        dataset:{list:async()=>[{id:'plain',name:'Original'}]},
        catalog:{revision:2,vaultScope:scope,datasets:descriptors},
        page:async params=>({revision:2,vaultScope:scope,offset:params.offset,total:35,
            columns:['题目','原题链接'], rows:[['样例','']], nodes:[], edges:[]}),
        async call(ns,method,params){
            calls.push({ns,method,params})
            assert.equal(ns,'algorithm')
            if(method==='datasets') return this.catalog
            assert.equal(method,'dataset')
            return this.page(params)
        },
    }
    const ui={openSkeletonPanel(options) {
        const panel={...options, sent:[], webview:{
            onDidReceiveMessage(handler){this.send=handler;return {dispose(){}}},
            async postMessage(data){panel.sent.push(data);return true},
        },onDidDispose(fn){this.dispose=fn;return {dispose(){}}}}
        panels.push(panel)
        return panel
    }}
    const tree=createDatasetTree(code,()=>client)
    return {client,calls,panels,ui,tree}
}

test('the original category tree groups derived tables and graph separately without exposing writable actions',async()=>{
    const {calls,tree}=fixture()
    const [,tables,graphs]=await tree.children()
    assert.deepEqual(calls,[])
    const rows=await tree.children(tables)
    assert.ok(rows.some(r=>r.datasetId==='plain'))
    const group=rows.find(r=>r.contextValue==='unistorage.algorithmFolder')
    assert.ok(group)
    const items=await tree.children(group)
    assert.deepEqual(items.map(i=>i.datasetId),['algorithm.topic','algorithm.difficulty','algorithm.contest'])
    const graphGroup=(await tree.children(graphs)).find(r=>r.contextValue==='unistorage.algorithmFolder')
    assert.notEqual(group.id,graphGroup.id)
    const [graph]=await tree.children(graphGroup)
    assert.equal(graph.contextValue,'unistorage.algorithmDataset')
    assert.equal(graph.command.command,'unistorage.openDataset')
    assert.deepEqual(graph.command.arguments,[{kind:'algorithmDataset',id:'algorithm.problems',scope}])
    assert.equal(graph.resourceId,undefined)
    assert.deepEqual(calls.map(c=>c.method),['datasets','datasets'])
    assert.deepEqual(await tree.children(graph),[])
})

test('all-files shows only the bound catalog under a read-only root, leaving user filters alone',async()=>{
    const {client,tree,calls}=fixture()
    let selected={viewId:'all-files',scope}
    const logical={selected:()=>selected, connected:()=>true, children:async()=>[{name:'chosen'}]}
    const root=await tree.logicalChildren(logical)
    const folder=root.find(r=>r.kind==='algorithmFolder')
    assert.ok(folder)
    assert.equal(root[0].name,'chosen')
    const items=await tree.logicalChildren(logical,folder)
    assert.equal(items.length,4)
    assert.ok(items.every(t=>!t.viewId && !t.resourceId && !t.logicalRoot))
    selected={viewId:'course',scope}
    assert.deepEqual(await tree.logicalChildren(logical),[{name:'chosen'}])
    assert.deepEqual(await tree.logicalChildren(logical,folder),[])
    assert.equal(calls.length,1)
    selected={viewId:'all-files',scope}
    client.catalog={...client.catalog,vaultScope:other}
    assert.deepEqual(await tree.logicalChildren(logical),[{name:'chosen'}])
})

test('no generated datasets on an old server, missing catalog or unrecognized identifiers',async()=>{
    const {client,tree}=fixture()
    const [,tables]=await tree.children()
    client.catalog={revision:0,vaultScope:scope,datasets:[]}
    assert.deepEqual((await tree.children(tables)).map(r=>r.datasetId),['plain'])
    client.catalog={revision:1,vaultScope:scope,datasets:[{...descriptors[1],id:'algorithm.progress'}]}
    assert.deepEqual((await tree.children(tables)).map(r=>r.datasetId),['plain'])
    client.call=async()=>{throw new Error('METHOD_NOT_FOUND')}
    assert.deepEqual((await tree.children(tables)).map(r=>r.datasetId),['plain'])
})

const viewer=load('unistorageAlgorithm')
const arg={kind:'algorithmDataset', id:'algorithm.problems',scope}
async function open(f, target=arg){
    assert.equal(typeof viewer.openAlgorithmDataset,'function')
    f.live=new Set()
    return viewer.openAlgorithmDataset(target,f.ui,()=>f.client,f.live,()=>false)
}

test('the viewer resolves allowlisted collections against its own server, never accepting a stale tree or caller URL', async()=>{
    const f=fixture()
    assert.equal((await open(f,{...arg,id:'algorithm.progress'})).ok,false)
    assert.equal((await open(f,{kind:'algorithmFolder',id:arg.id})).ok,false)
    assert.equal(f.calls.length,0)
    assert.equal((await open(f,{...arg,scope:other})).ok,false)
    assert.equal(f.panels.length,0)
    const result=await open(f,{kind:'algorithmDataset',id:'algorithm.topic',serverUrl:'file:///tmp'})
    assert.equal(result.ok,true)
    const [panel]=f.panels
    assert.ok(f.live.has(panel))
    assert.equal(panel.viewType,'unistorage.algorithmDataset')
    assert.match(panel.webview.html,/Content-Security-Policy/)
    assert.match(panel.webview.html,/default-src 'none'/)
    assert.doesNotMatch(panel.webview.html,/file:\/\/\/tmp|innerHTML|http:\/\/127\.0\.0\.1/)
    assert.deepEqual(panel.webview.options,{enableScripts:true,localResourceRoots:[]})
    assert.equal(f.calls.some(c=>c.method==='dataset'),false)
    await panel.webview.send({type:'page',id:'algorithm.progress',offset:0,search:'  4A  ',site:'leetcode',limit:1000,expectedVaultScope:other})
    assert.deepEqual(f.calls.at(-1).params,{id:'algorithm.topic',offset:0,limit:25,search:'4A',site:'leetcode',expectedVaultScope:scope,expectedRevision:2})
    assert.equal(panel.sent.at(-1).type,'page')
    assert.deepEqual(panel.sent.at(-1).page.rows,[['样例','']])
    panel.dispose()
    assert.equal(f.live.size,0)
})

test('unexpected requests, disposed viewers and stale results cannot change the page or leak gateway errors',async()=>{
    const f=fixture()
    assert.equal((await open(f)).ok,true)
    const [panel]=f.panels
    const send=panel.webview.send
    for(const bad of [{offset:-1},{offset:0,search:'a'.repeat(201)},{offset:0,site:'any'},{type:'delete',offset:0}]){
        await send({type:'page',...bad})
    }
    assert.equal(f.calls.length,1)
    const page=f.client.page
    let settle
    f.client.page=()=>new Promise(done=>{settle=done})
    const pending=send({type:'page',offset:0})
    f.client.page=page
    await send({type:'page',offset:25})
    assert.equal(panel.sent.at(-1).page.offset,25)
    settle(await page({offset:0}))
    await pending
    assert.equal(panel.sent.at(-1).page.offset,25)
    for(const diff of [{revision:3},{vaultScope:other},{offset:25}]){
        f.client.page=async params=>({...await page(params),...diff,rows:[['sensitive','']]})
        await send({type:'page',offset:0})
        assert.equal(panel.sent.at(-1).type,'error')
    }
    f.client.page=async()=>{throw Error('sensitive')}
    await send({type:'page',offset:0})
    assert.equal(panel.sent.at(-1).type,'error')
    assert.doesNotMatch(JSON.stringify(panel.sent),/sensitive/)
    f.client.page=async p=>({...await page(p),revision:3})
    await send({type:'page',offset:0,refresh:true})
    assert.equal(f.calls.at(-1).params.expectedRevision,undefined)
    assert.equal(panel.sent.at(-1).page.revision,3)
    await send({type:'page',offset:25})
    assert.equal(f.calls.at(-1).params.expectedRevision,3)
    f.client.currentServerUrl='http://127.0.0.1:7777'
    const n=f.calls.length
    await send({type:'page',offset:0})
    assert.equal(panel.sent.at(-1).type,'error')
    assert.equal(f.calls.length,n)
    panel.dispose()
    const sent=panel.sent.length
    await send({type:'page',offset:0})
    assert.equal(panel.sent.length,sent)
})
