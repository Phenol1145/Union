import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSingleHostVsix } from '../scripts/build-vsix.mjs'

const root = mkdtempSync(join(tmpdir(), 'union stdio '))
test.after(() => rmSync(root, {recursive:true,force:true}))
await buildSingleHostVsix({compileOnly:true,outDir:root})
const entry = join(root,'modules/unimcp/bin/unimcp-mcp-server.js')
const initialize = {method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}}}
function call(name, args) {
  return {method:'tools/call',params:{name,arguments:args}}
}

async function run(url, messages = [], options = {}) {
  const child = spawn(process.execPath, [entry,...options.argv ?? []], {
    cwd:root, timeout:7500, env:{
      HOME:root, USERPROFILE:root, TMPDIR:root, TMP:root, TEMP:root,
      UNION_GATEWAY_URL:url, ...options.env,
    },
  })
  let stdout='',stderr=''
  child.stdout.setEncoding('utf8').on('data', s=>{stdout+=s})
  child.stderr.setEncoding('utf8').on('data', s=>{stderr+=s})
  const closed=once(child,'close')
  child.stdin.end([initialize,...messages].map((m,i)=> JSON.stringify({jsonrpc:'2.0',id:i+1,...m})+'\n').join(''))
  const [code,signal]=await closed
  assert.equal(signal,null,stderr)
  const frames=stdout.trim().split('\n').filter(Boolean).map(s=>JSON.parse(s))
  return {code,stderr,stdout,frames,results:frames.map(frame=>frame.result)}
}

async function fixture(t, {health, redirect, rpcRedirect} = {}) {
  const calls=[]
  const server=createServer(async (req,res)=>{
    res.setHeader('Content-Type','application/json')
    if(req.url==='/health') {
      if (redirect) res.writeHead(307,{location:redirect})
      res.end(JSON.stringify(health ?? {ok:true,service:'uniengine-gateway',serviceId:'unigateway',services:[{id:'unigateway'},{id:'unidataengine'}]}))
      return
    }
    let body=''
    for await (const part of req) body+=part
    const rpc=JSON.parse(body)
    calls.push({rpc,headers:req.headers})
    if(rpcRedirect) {
      res.writeHead(307,{location:rpcRedirect})
      res.end()
      return
    }
    const {category,id}=rpc.params
    res.end(JSON.stringify({ok:true,id:rpc.id,ns:rpc.ns,method:rpc.method,result:{id,category,label:'fixture-'+category}}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  return {server,calls,url:'http://127.0.0.1:'+server.address().port}
}

test('an offline Gateway never advertises a fake MCP server',async t=>{
  const {server,url}=await fixture(t)
  await new Promise(resolve=>server.close(resolve))
  const result=await run(url)
  assert.notEqual(result.code,0)
  assert.equal(result.stdout,'')
  assert.match(result.stderr,/UniGateway/)
})

test('rejects a different loopback service, missing data engine and health redirects',async t=>{
  const target=await fixture(t)
  for(const config of [{health:{ok:true}}, {health:{ok:true,serviceId:'unigateway',services:[{id:'unigateway'}]}}, {redirect:target.url+'/health'}]) {
    const {url}=await fixture(t,config)
    const result=await run(url)
    assert.notEqual(result.code,0)
    assert.equal(result.stdout,'')
    assert.match(result.stderr,/UniGateway|UniDataEngine/)
  }
})

test('packaged stdio reads TableDB and GraphDB via the local Gateway and ignores broad credentials and policy overrides', async t=>{
  const {calls,url}=await fixture(t)
  const {code,results,stderr,stdout,frames}=await run(url,[
    {method:'tools/list'},
    call('union_dataset_read',{category:'tables',id:'one'}),
    call('union_dataset_read',{category:'graphs',id:'two'}),
    call('union_dataset_save',{category:'graphs',id:'two',data:{}}),
  ],{env:{UNI_MCP_ALLOWED_NAMESPACES:'vault,agents',UNI_MCP_READ_ONLY:'0',UNION_GATEWAY_TOKEN:'not-a-real-secret'}})
  assert.equal(code,0,stderr)
  const names=results[1].tools.map(tool=>tool.name)
  assert.ok(names.includes('union_dataset_list') && names.includes('union_dataset_read'), names.join(', '))
  assert.ok(results[1].tools.every(tool=>tool.name.startsWith('union_dataset_') && tool.annotations.readOnlyHint))
  assert.match(results[2].content[0].text,/fixture-tables/)
  assert.match(results[3].content[0].text,/fixture-graphs/)
  assert.ok(frames[4].error || results[4]?.isError)
  assert.deepEqual(calls.map(({rpc,headers})=>[rpc.ns,rpc.method,rpc.params.category,rpc.auth,headers.authorization]),[
    ['dataset','read','tables',undefined,undefined],
    ['dataset','read','graphs',undefined,undefined],
  ])
  assert.doesNotMatch(stdout+stderr,/not-a-real-secret/)
})

test('the packaged CLI accepts no direct flags or non-loopback endpoint overrides',async t=>{
  const {url}=await fixture(t)
  for(const [endpoint,argv] of [[url,['--no-read-only']],[url,['--token','arg-canary']],[url+'/other',[]],[url.replace('127.0.0.1','localhost'),[]]]) {
    const result=await run(endpoint,[],{argv})
    assert.notEqual(result.code,0)
    assert.equal(result.stdout,'')
    assert.doesNotMatch(result.stderr,/arg-canary/)
  }
})

test('an explicit Agent token uses only scoped dataset RPCs and cannot be replaced by a Gateway token',async t=>{
  const {url,calls}=await fixture(t)
  const token=randomBytes(32).toString('hex')
  const result=await run(url,[
    call('union_dataset_read',{category:'tables',id:'probe'}),
    call('union_dataset_patch',{category:'tables',id:'probe',expectedRevision:2,operations:[{op:'setCell',rowId:'r',columnId:'c',value:'value'}]}),
    call('union_dataset_sync_zotero',{}),
  ], {env:{UNION_AGENT_TOKEN:token, UNION_GATEWAY_TOKEN:'ignored',UNI_MCP_ALLOWED_NAMESPACES:'vault'}})
  assert.equal(result.code,0)
  assert.deepEqual(calls.map(({rpc})=>[rpc.ns,rpc.method]),[['agentDataset','read'],['agentDataset','patch']])
  for (const {rpc,headers} of calls) {
    assert.ok(headers['x-union-agent-token']===token)
    assert.equal(headers.authorization,undefined)
    assert.ok(!JSON.stringify(rpc).includes(token))
  }
  assert.ok(!(result.stderr+result.stdout).includes(token))
})

test('RPC redirects cannot leak a request or Agent header even to a second loopback server',async t=>{
  const target=await fixture(t)
  const source=await fixture(t,{rpcRedirect:target.url+'/rpc'})
  for (const env of [{},{UNION_AGENT_TOKEN:randomBytes(32).toString('hex')}]) {
    const result=await run(source.url,[call('union_dataset_read',{category:'graphs',id:'probe'})],{env})
    assert.equal(target.calls.length,0)
    assert.equal(result.results[1].isError,true)
  }
  assert.equal(source.calls.length,2)
})

test('an invalid Agent identity never falls back to legacy reads; a valid Agent may restrict itself to reads', async t=>{
  const {url,calls}=await fixture(t)
  for(const token of ['','  ','bad-agent-canary']) {
    const result=await run(url,[call('union_dataset_read',{category:'tables',id:'probe'})],{env:{UNION_AGENT_TOKEN:token}})
    assert.notEqual(result.code,0)
    assert.equal(result.stdout,'')
    assert.doesNotMatch(result.stderr,/bad-agent-canary/)
  }
  const result=await run(url,[{method:'tools/list'}],{env:{
    UNION_AGENT_TOKEN:randomBytes(32).toString('hex'),UNI_MCP_READ_ONLY:'true',
  }})
  assert.equal(result.code,0)
  assert.ok(result.results[1].tools.every(tool=>tool.annotations.readOnlyHint))
  assert.deepEqual(calls,[])
})

test('the shipped stdio bridge writes only authorized datasets through a real isolated UniDataEngine', async t => {
  const {startUniDataEngineServer}=await import('../../packages/uniengine/dist/gateway/server.js')
  const vaultRoot=join(root,'isolated-vault')
  const agentGrantsFile=join(root,'grants.json')
  const owner=randomBytes(32).toString('hex')
  const token=randomBytes(32).toString('hex')
  const table={category:'tables',id:'review'}
  const graph={category:'graphs',id:'concepts'}
  const grants=[{...table,allow:['read','setCell']},{...graph,allow:['read','updateNode']}]
  writeFileSync(agentGrantsFile,JSON.stringify({
    version:1,vaultRoot,agents:[{id:'reviewer',sha256:createHash('sha256').update(token).digest('hex'),grants}],
  }),{mode:0o600})
  const live=await startUniDataEngineServer({
    host:'127.0.0.1',port:0,isolated:true,vaultRoot,registryPath:join(root,'registry.json'),token:owner,agentGrantsFile,
  })
  t.after(async()=>{await live.dispose();await live.gateway.dispose()})
  const url='http://127.0.0.1:'+live.port
  const admin=async(method,params)=>{
    const result=await live.gateway.handle({ns:'manager.agents',method,params})
    assert.ok(result.ok,JSON.stringify(result.error))
    return result.result
  }
  const {typeId}=await admin('registerType',{model:'synthetic',hardwareOwner:'lab',softwareOwner:'test'})
  await admin('registerInstance',{id:'reviewer',typeId})
  const store=live.gateway.services.datasetStore
  const data={id:table.id,name:'Review',columns:[{id:'c',name:'Value'}],rows:[{id:'r',cells:{c:'before'}}]}
  store.save('tables',table.id,data)
  store.save('graphs',graph.id,{id:graph.id,name:'Concepts',nodes:[{id:'n',label:'Before'}],edges:[]})
  const read=ref=>call('union_dataset_read',ref)
  const anon=await run(url,[read(table)],{env:{UNION_GATEWAY_TOKEN:owner}})
  assert.equal(anon.results[1].isError,true)
  const env={UNION_AGENT_TOKEN:token}
  const first=await run(url,[call('union_agent_whoami',{}),read(table),read(graph)],{env})
  assert.equal(first.code,0,first.stderr)
  const [identity,beforeTable,beforeGraph]=first.results.slice(1).map(result=>result.structuredContent)
  assert.equal(identity.id,'reviewer')
  assert.equal(identity.typeId,typeId)
  assert.equal(identity.type.model,'synthetic')
  assert.equal(identity.sha256,undefined)
  assert.equal(beforeTable.data.rows[0].cells.c,'before')
  assert.equal(beforeGraph.data.nodes[0].label,'Before')
  const patch=(ref,expectedRevision,op)=>call('union_dataset_patch',{...ref,expectedRevision,operations:[op]})
  const cell={op:'setCell',rowId:'r',columnId:'c',value:'after'}
  const changed=await run(url,[
    patch(table,beforeTable.revision,cell),
    patch(graph,beforeGraph.revision,{op:'updateNode',id:'n',label:'After'}),
    patch(table,beforeTable.revision,{...cell,value:'stale'}),
    patch(graph,beforeGraph.revision+1,{op:'deleteNode',id:'n'}),
    read(table),read(graph),
  ],{env})
  assert.equal(changed.code,0,changed.stderr)
  const [savedTable,savedGraph,stale,denied,afterTable,afterGraph]=changed.results.slice(1).map(result=>result.structuredContent)
  assert.equal(savedTable.revision,beforeTable.revision+1)
  assert.equal(savedGraph.revision,beforeGraph.revision+1)
  assert.equal(stale.error,'CONFLICT')
  assert.equal(denied.error,'FORBIDDEN')
  assert.equal(afterTable.data.rows[0].cells.c,'after')
  assert.equal(afterGraph.data.nodes[0].label,'After')
  for(const session of [anon,first,changed]) {
    assert.ok(![owner,token].some(value=>(session.stdout+session.stderr).includes(value)))
  }
})
