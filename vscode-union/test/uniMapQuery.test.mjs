import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compileFunction } from 'node:vm'
import { buildSync } from 'esbuild'

const bundle=buildSync({
  entryPoints:[fileURLToPath(new URL('../src/builtins/unimapEditors.ts',import.meta.url))],
  platform:'node',format:'cjs',bundle:true,write:false,external:['vscode'],
})
const output={}
compileFunction(bundle.outputFiles[0].text,['module','require'])(output,createRequire(import.meta.url))
const {UniMapEditors}=output.exports

test('an outstanding query never blocks the document queue or posts into a disposed webview', async t=>{
  const root=mkdtempSync(join(tmpdir(),'union-map-query-'))
  const fsPath=join(root,'map.um')
  mkdirSync(join(root,'dist','map'),{recursive:true})
  writeFileSync(join(root,'dist','map','index.html'),'<head></head>')
  writeFileSync(fsPath,JSON.stringify({root:{data:{text:'Map'}}}))
  const requests=[], replies=[]
  let receive, close, release
  const pending=new Promise(resolve=>{release=resolve})
  const editors=new UniMapEditors({
    extensionPath:root, catalog:async()=>[],
    dataset:(op,args)=>{ requests.push({op,args}); return pending },
  })
  t.after(()=>{editors.dispose();rmSync(root,{recursive:true,force:true})})
  const subscription={dispose(){}}
  const panel={
    webview:{
      onDidReceiveMessage(callback){receive=callback;return subscription},
      postMessage(message){replies.push(message);return true},
    },
    onDidDispose(callback){close=callback;return subscription},
  }
  editors.resolve('unimap.editor',{uri:pathToFileURL(fsPath).href,fsPath,extensionPath:root,webviewPanel:panel})
  const args={filter:{site:'leetcode'}}
  const query=receive({__onelookRpc:true,id:1,op:'algorithm.query',args})
  const read=receive({__onelookRpc:true,id:2,op:'read',args:{file:fsPath}})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(requests,[{op:'algorithm.query',args}])
  assert.deepEqual(replies.map(r=>[r.id,r.ok]),[[2,true]])
  close()
  release({revision:1,problems:[]})
  await Promise.all([read,query])
  assert.equal(replies.length,1)
})

test('shared.list only uses the open vault map URI and never blocks document reads', async t => {
  const root = mkdtempSync(join(tmpdir(), 'union-map-shared-'))
  mkdirSync(join(root, 'dist', 'map'), {recursive:true})
  writeFileSync(join(root, 'dist', 'map', 'index.html'), '<head></head>')
  let release
  const pending = new Promise(resolve => { release = resolve })
  const calls = []
  const editors = new UniMapEditors({
    extensionPath: root, logicalName: () => 'Map.um',
    sharedList: uri => { calls.push(uri); return pending },
  })
  t.after(() => { editors.dispose(); rmSync(root,{recursive:true,force:true}) })
  const map = JSON.stringify({app:'Unimap',document:{
    id:'map', name:'Map', layout:'mind', theme:'light', createdAt:0, updatedAt:0,
    root:{ id:'first', text:'Title', children:[], isExpanded:true },
  }})
  const fsPath = '/Map.um'
  const open = (scheme, text) => {
    let receive
    const replies = []
    const uri = {scheme, path:fsPath, toString:() => scheme + ':' + fsPath}
    const subscription = { dispose() {} }
    const panel = {
      webview: {
        onDidReceiveMessage(callback) { receive = callback; return subscription },
        postMessage(message) { replies.push(message); return true },
      },
      onDidDispose() { return subscription },
    }
    const document = { uri, getText: () => text }
    editors.resolve('unimap.editor', {uri:uri.toString(), fsPath, extensionPath:root, document, webviewPanel:panel})
    return { document, replies, call:(op, args={}) => receive({__onelookRpc:true, id:1, op, args}) }
  }
  for (const tab of [open('file',map), open('unimap-vault',JSON.stringify({root:{data:{text:'Kity'}}}))]) {
    await tab.call('shared.list')
    assert.equal(tab.replies.at(-1).ok, false)
  }
  const tab = open('unimap-vault', map)
  await tab.call('shared.list', { file:'Other.um', expectedVaultRoot:'/also-other' })
  assert.equal(tab.replies.at(-1).ok, false)
  assert.deepEqual(calls, [])
  const list = tab.call('shared.list')
  const read = tab.call('read', {file:fsPath})
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [tab.document.uri])
  assert.deepEqual(tab.replies.map(r => r.ok), [false, true])
  const result = {items:[{id:'shared',revision:'first',shareStyle:false,node:{text:'Title',children:[]}}]}
  release(result)
  await Promise.all([read,list])
  assert.deepEqual(tab.replies.at(-1).result, result)
  tab.document.isClosed = true
  await tab.call('shared.list')
  assert.equal(tab.replies.at(-1).ok, false)
  assert.equal(calls.length, 1)
})
