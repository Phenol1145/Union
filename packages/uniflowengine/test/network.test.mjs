import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngineHost } from '@uni/engine-host'
import { createGateway } from '../../unigateway/src/index.mjs'
import { createSupervisor } from '../../gateway-supervisor/src/index.mjs'
import { createEngineKernels,WebKernel } from '../../uniengine/dist/kernels/index.js'
import { ZoteroLocalAdapter } from '../../uniengine/dist/dataset/zoteroAdapter.js'
import { SearchSubengine } from '../../uniengine/dist/search/index.js'
import { createNetworkPlugin,createFlowTransport,networkManifest } from '../src/network.mjs'

const actor = {userId:'reader',workspaceId:'r',taskId:'search'}
async function fixture(t) {
  const vaultRoot = mkdtempSync(join(tmpdir(),'network-'))
  const secret = randomUUID()
  const requests = [],audit = []
  const blocked = Promise.withResolvers()
  let broken = false
  const http = createServer((req,res)=>{
    const path = req.url.split('?')[0]
    requests.push(path)
    if (req.headers.authorization !== 'Bearer '+secret) return res.writeHead(401).end()
    switch (path) {
      case '/web/search': return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
        results:[{title:'Pilot page',url:origin+'/web/article'}],
      }))
      case '/web/article': return broken ? res.writeHead(502).end() :
        res.writeHead(302,{Location:'/web/actual'}).end()
      case '/web/actual': return res.writeHead(200,{'Content-Type':'text/html','Set-Cookie':secret})
        .end('<html><title>Test</title><article>Only in snapshots</article></html>')
      case '/web/api/users/0/items': return res.writeHead(200,{'Content-Type':'application/json'}).end('[]')
      case '/web/leak': return res.writeHead(200).end('reflected '+secret)
      case '/web/escape': return res.writeHead(307,{Location:'/other'}).end()
      case '/web/loop': return res.writeHead(302,{Location:'/web/loop'}).end()
      case '/web/foreign': return res.writeHead(302,{Location:'https://example.invalid/'}).end()
      case '/web/wait': blocked.resolve(); return
      case '/web/large': return res.writeHead(200).end('a'.repeat(2048))
      default: return res.writeHead(404).end()
    }
  })
  http.listen(0,'127.0.0.1')
  await once(http,'listening')
  const origin = 'http://127.0.0.1:'+http.address().port
  const routes = {search:{origin,prefix:'/web/'}}
  const gateway = createGateway({approved:[networkManifest],audit:e=>audit.push(e)})
  const host = createEngineHost({id:'uniflowengine',approved:[networkManifest],gateway})
  const config = {providers:{search:{...routes.search,...actor,headers:{Authorization:'Bearer '+secret}}},
    timeoutMs:250,maxBytes:1024}
  await host.start([createNetworkPlugin(config)])
  const grant = {...actor,id:randomUUID(),operationId:networkManifest.operations[0].id,permissions:['network']}
  gateway.grant(grant)
  const open = ()=>gateway.open({...actor,entry:'workflow'})
  const transport = createFlowTransport({open,routes})
  const kernels = createEngineKernels({vaultRoot,webPolicy:{transport}})
  const search = new SearchSubengine({kernels,searxngUrl:origin+'/web'})
  t.after(async()=>{
    await search.dispose()
    kernels.dispose()
    await host.stop()
    gateway.close()
    http.closeAllConnections()
    await new Promise(resolve=>http.close(resolve))
    rmSync(vaultRoot,{recursive:true,force:true})
  })
  return {http,origin,grant,open,gateway,host,kernels,search,secret,requests,blocked,audit,config,vaultRoot,
    breakPage:()=>{broken=true},get:(path,init)=>transport(origin+path,init)}
}

test('UniSearch captures only selected results, indexes once and reads locally while offline',async t=>{
  const f = await fixture(t)
  const query = await f.search.query({q:'synthetic',provider:'searxng'})
  const chosen = {eventId:query.eventId,url:query.results[0].url}
  await assert.rejects(f.search.capture({...chosen,url:f.origin+'/web/other'}))
  assert.deepEqual(f.requests,['/web/search'])
  const saved = await f.search.capture(chosen)
  assert.deepEqual(f.requests,['/web/search','/web/article','/web/actual'])
  assert.equal((await f.search.capture(chosen)).filePath,saved.filePath)
  assert.equal(f.search.artifactsList().snapshots.length,1)
  f.breakPage()
  await assert.rejects(f.search.capture(chosen))
  assert.equal(f.search.artifactsList().snapshots.length,1)
  await f.host.stop()
  await assert.rejects(f.search.query({q:'hidden'}))
  const pages = f.search.searchStored('Only in snapshots')
  assert.equal(pages.length,1)
  assert.equal(pages[0].filePath,saved.filePath)
  assert.match(f.search.readStored(chosen.url).text,/Only in snapshots/)
  assert(!JSON.stringify([f.audit,saved,pages]).includes(f.secret))
  assert(f.audit.some(e=>e.provider===networkManifest.id))
})

test('destination and credentials remain inside the executor, including redirects and response limits',async t=>{
  const f = await fixture(t)
  assert.equal((await f.get('/web/works/10.1234%2Fexample')).status,404)
  for (const path of ['/web/foreign','/web/escape','/web/loop','/web/leak','/web/large','/other','/web/%2fother',
    '/web/works/10.1234%2F..%2F..%2F..%2Fother','/web/works/10.1234%252F..','/web/a%2F%2Fother']) {
    await assert.rejects(f.get(path),error=>!JSON.stringify(error).includes(f.secret))
  }
  assert(!f.requests.includes('/other'))
  assert(!f.requests.some(p=>p.includes('other')))
  const res = await f.get('/web/actual')
  assert.equal(res.headers.get('set-cookie'),null)
  const n = f.requests.length
  f.gateway.grant({...f.grant,id:randomUUID(),taskId:'other'})
  const outside = f.gateway.open({...actor,taskId:'other',entry:'workflow'})
  await assert.rejects(outside.call({ns:'flow.network',method:'request',
    params:{provider:'search',path:'/web/actual',method:'GET'}}),{code:'FORBIDDEN'})
  f.gateway.revoke(f.grant.id)
  await assert.rejects(f.get('/web/actual'),{code:'FORBIDDEN'})
  assert.equal(f.requests.length,n)
})

test('cancel and timeout abort the live transfer',async t=>{
  const f = await fixture(t)
  const controller = new AbortController()
  const job = f.get('/web/wait',{signal:controller.signal})
  await f.blocked.promise
  controller.abort()
  await assert.rejects(job)
  await assert.rejects(f.get('/web/wait'),{code:'TIMEOUT'})
})

test('unconfigured WebKernel and CDP fail closed without opening a browser or fetching',async t=>{
  let calls = 0
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('no')})
  const kernel = new WebKernel()
  await assert.rejects(kernel.fetchRaw('https://example.invalid'),{code:'POLICY_BLOCKED'})
  assert.equal(calls,0)
  await assert.rejects(kernel.browser.start(),/UniFlowEngine/)
})

test('only the supervised network provider contacts the synthetic search and literature API',async t=>{
  const f = await fixture(t)
  await f.host.stop()
  let direct = 0
  t.mock.method(globalThis,'fetch',()=>{direct++;throw new Error('unexpected local HTTP')})
  const id = 'uniflowengine'
  const supervisor = createSupervisor({gateway:f.gateway,instances:[{
    id,approved:[networkManifest],entry:new URL('../src/index.mjs',import.meta.url),options:{network:f.config},
  }]})
  try {
    await supervisor.start(id)
    assert.notEqual(supervisor.inspect(id).pid,process.pid)
    const {eventId,results} = await f.search.query({q:'synthetic'})
    await f.search.capture({eventId,url:results[0].url})
    const library = new ZoteroLocalAdapter({
      apiBaseUrl:f.origin+'/web',web:f.kernels.web,sqlitePath:join(f.vaultRoot,'absent.sqlite'),
      storageDir:join(f.vaultRoot,'empty'),fileExists:async()=>false,listDirFiles:async()=>[],
    })
    assert.equal((await library.checkHealth()).apiAlive,true)
    assert.deepEqual(f.requests,['/web/search','/web/article','/web/actual','/web/api/users/0/items'])
    await supervisor.stop(id)
    assert.equal((await library.checkHealth()).apiAlive,false)
    assert.equal(direct,0)
  } finally {
    await supervisor.close()
  }
})
