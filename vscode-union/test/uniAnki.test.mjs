import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {createServer} from 'node:http'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {buildSync} from 'esbuild'

const require=createRequire(import.meta.url)
const bundle=buildSync({
  entryPoints:[fileURLToPath(new URL('../src/builtins/unianki.ts',import.meta.url))],
  platform:'node',format:'cjs',bundle:true,write:false,external:['vscode','node:sqlite'],
  alias:{'@uni/gateway-client':fileURLToPath(new URL('../../packages/gateway-client/dist/index.js',import.meta.url))},
}).outputFiles[0].text

class Disposable {
  constructor(cleanup=()=>{}) { this.dispose=cleanup }
}
class Emitter {
  listeners=new Set()
  event=(fn)=>{this.listeners.add(fn);return new Disposable(()=>this.listeners.delete(fn))}
  fire(value){for(const fn of this.listeners)fn(value)}
  dispose(){this.listeners.clear()}
}

async function fixture(t, managed=false) {
  const calls=[], refreshed=[], handlers=new Map(), cleanup=[], prompts=[]
  let offline=false
  const server=createServer(async (req,res)=>{
    res.setHeader('Content-Type','application/json')
    if(req.url==='/health')return res.end('{"ok":true}')
    if(req.url!=='/rpc'||req.method!=='POST'){res.writeHead(404);return res.end()}
    let raw=''
    for await (const chunk of req) raw+=chunk
    const {id,ns,method,params,auth}=JSON.parse(raw)
    if(managed && (auth?.token!=='test-owner' || req.headers.authorization!=='Bearer test-owner')){
      res.writeHead(401)
      return res.end()
    }
    calls.push({ns,method,params})
    const result=method==='info'?{root:'/fixture',name:'QA'}:method==='listLectures'?[{
      id:'leaf', name:'Course::Lesson', desiredRetention:0.9, totalCount:2, noteCount:2,
      newCount:2,learningCount:0,dueCount:0,dailyNewLimit:20,dailyReviewLimit:50,
    }]:method==='upsertLecture'?{id:'made',name:params.name}:[]
    res.end(JSON.stringify(offline?{id,ns,method,ok:false,error:{code:'INTERNAL',message:'offline'}}
      :{id,ns,method,ok:true,result}))
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const url='http://127.0.0.1:'+server.address().port
  const state=mkdtempSync(join(tmpdir(),'anki-test-'))
  const previous=process.env.UNI_STATE_DIR
  process.env.UNI_STATE_DIR=state
  t.after(()=>{
    if(previous===undefined) delete process.env.UNI_STATE_DIR
    else process.env.UNI_STATE_DIR=previous
    rmSync(state,{recursive:true,force:true})
  })
  if(managed)writeFileSync(join(state,'active-server.json'),JSON.stringify({serverUrl:url,token:'test-owner'}),{mode:0o600})
  const code={
    Disposable,EventEmitter:Emitter,StatusBarAlignment:{Left:1},ThemeIcon:class{},ThemeColor:class{},
    TreeItemCollapsibleState:{None:0,Expanded:2},
    TreeItem:class{constructor(label,collapsibleState){Object.assign(this,{label,collapsibleState})}},
    workspace:{getConfiguration:()=>({inspect:()=>({globalValue:url}),get:()=>url}),
      onDidChangeConfiguration:()=>new Disposable()},
    window:{createStatusBarItem:()=>({show(){},dispose(){}}),createWebviewPanel(){throw Error('unexpected panel')},
      showWarningMessage:async()=>{},showInformationMessage:async()=>{},
      showInputBox:async options=>{prompts.push(options);return 'Course::Second'}},
  }
  const services={
    'union.vscodeUi':{refreshTreeView:id=>refreshed.push(id)},
    'union.contextBus':{subscribeWorkspace:()=>new Disposable(),getActiveWorkspace:()=>({workspaceId:'test'})},
    'union.documents':{openDocument:()=>({workspaceId:'test'}),recoverDraft:()=>undefined,stageDocumentDraft(){}},
  }
  const output={}
  new Function('module','require',bundle)(output,name=>name==='vscode'?code:require(name))
  t.after(()=>{for(const fn of cleanup.reverse())fn();server.closeAllConnections();server.close()})
  await output.exports.setup({
    id:'union.unianki',hostService:name=>services[name],onDispose:fn=>cleanup.push(fn),
    registerDisposable:d=>cleanup.push(()=>d.dispose()),
    registerContribution(kind,id,fn){assert.ok(!handlers.has(id),id);handlers.set(id,fn)},
  })
  return {call:(id,...args)=>handlers.get('unianki.'+id)(...args), calls, refreshed,prompts,
    disconnect:()=>{offline=true}}
}

test('the registered local service can require authentication for its lecture tree',async t=>{
  const {call}=await fixture(t,true)
  const [item]=await call('decks')
  assert.equal(item.label,'Course')
})

test('the single host displays gateway lectures as nested actionable tree items',async t=>{
  const {call}=await fixture(t)
  const [parent]=await call('decks')
  assert.equal(parent.label,'Course')
  assert.equal(parent.collapsibleState,2)
  assert.equal(parent.command,undefined)
  const [child]=await call('decks',parent)
  assert.equal(child.label,'Lesson')
  assert.equal(child.collapsibleState,0)
  assert.equal(child.command.command,'unianki.reviewDeck')
  assert.equal(child.command.arguments[0].lecture.id,'leaf')
  assert.equal(child.description,'新 2')
})

test('a title action prompts for a lecture and publishes it through cards before refreshing',async t=>{
  const {call,prompts,calls,refreshed}=await fixture(t)
  await call('createDeck')
  assert.equal(prompts.length,1)
  const writes=calls.filter(c=>c.ns==='cards'&&c.method==='upsertLecture')
  assert.deepEqual(writes.map(c=>c.params.name),['Course::Second'])
  assert.ok(refreshed.includes('unianki.decks'))
})

test('gateway failure gives a retry action instead of a fictional or empty library', async t=>{
  const {call,disconnect}=await fixture(t)
  disconnect()
  const [retry]=await call('decks')
  assert.equal(retry?.command?.command,'unianki.checkServer')
})
