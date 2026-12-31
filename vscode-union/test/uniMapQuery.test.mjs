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
