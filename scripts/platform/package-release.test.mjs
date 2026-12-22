import { fileURLToPath } from 'node:url'
import { installedScenarios } from './installed-scenarios.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { packageGateway } from './package-release.mjs'

function realViews(t) {
  const child=spawn('python3',['-I','-B',fileURLToPath(new URL('./transfer-views.py',import.meta.url))],
    {stdio:['pipe','pipe','inherit']})
  const exit=once(child,'exit')
  const replies=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  t.after(async()=>{child.stdin.end();assert.deepEqual(await exit,[0,null])})
  async function request(data) {
    child.stdin.write(JSON.stringify(data)+'\n')
    const {value,done}=await replies.next()
    assert(!done,'guest host closed unexpectedly')
    return JSON.parse(value)
  }
  return {mount:(kind,id,label,text)=>request({kind,id,label,text}),unmount:()=>request({dispose:true})}
}

test('a portable download runs in an empty environment, with real engines, no tools or development server', {timeout:110000,skip:process.env.UNION_NODE_LICENSE?false:'Provide UNION_NODE_LICENSE for the bundled runtime'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'union-portable-'))
  let shutdown
  t.after(async()=>{try { await shutdown?.() } finally { rmSync(dir,{recursive:true,force:true}) }})
  const base=join(dir,'Union 2')
  await packageGateway({base,nodeLicense:process.env.UNION_NODE_LICENSE,rehearsal:true})
  const env={HOME:dir,PATH:join(dir,'absent'),TMPDIR:dir,UNI_CONSOLE_STATE_DIR:join(dir,'state')}
  const cli=join(base,'unigateway')
  const child=spawn(cli,['serve','--with-ui'],{env,cwd:dir})
  const exit=once(child,'exit')
  shutdown=async()=>{if(child.exitCode===null)child.kill();await exit}
  let stderr=''
  child.stderr.on('data',s=>{stderr+=s})
  const lines=createInterface({input:child.stdout})
  const [line]=await Promise.race([once(lines,'line'), exit.then(()=>{throw Error('startup failed '+stderr)})])
  const {url}=JSON.parse(line)
  assert.match(await (await fetch(url)).text(),/UniGateway/)
  async function run(...args){
    return JSON.parse((await promisify(execFile)(cli,args,{env,cwd:dir})).stdout)
  }
  const data='unidataengine', flow='uniflowengine'
  assert.equal((await run('version','--json')).version,'2.0.0')
  assert.equal(JSON.parse(readFileSync(join(base,'dist-ui/manifest.json'),'utf8')).version,'2.0.0')
  assert.equal((await run('status')).uiAttached,true)
  assert.deepEqual((await run('status')).installed,[])
  async function plan(mode,...ids) {
    const preview=await run('plan',mode,...ids)
    return run('apply',preview.id)
  }
  const extras=(await run('status')).catalog.filter(p=>p.kind==='frontend').map(p=>p.id).sort()
  assert.deepEqual(extras,['unimap.node-editor','unistorage.cell-picker'])
  await plan('install',data+'@1.99.0',...extras)
  assert.equal((await run('status')).installed.filter(p=>p.kind==='frontend').length,2)
  await plan('remove',...extras)
  let status=await run('status')
  assert.equal(status.engines[1].status,'not-installed')
  assert.equal(status.engines[0].status,'degraded')
  assert.equal(status.engines[0].capabilities.lean.available,false)
  const actor={workspaceId:'local',userId:'local'}
  const file=join(dir,'client.json')
  await run('client',JSON.stringify({...actor,entry:'workflow'}),'--output',file)
  const client=JSON.parse(readFileSync(file,'utf8'))
  async function rpc(method,params) {
    const r=await fetch(client.url+'/rpc',{method:'POST',headers:{'Content-Type':'application/json',
      authorization:'Bearer '+client.token},body:JSON.stringify({ns:'storage.resources',method,params,
        auth:{token:client.token},idempotencyKey:'sample-op'})})
    return r.json()
  }
  const search=()=>rpc('search',{query:'portable'})
  assert.equal((await search()).error.code,'FORBIDDEN')
  for (const [op,p] of [['storeText','write'],['search','read']]) {
    await run('grant',JSON.stringify({...actor,id:op,operationId:'storage.resources.'+op,permissions:[p]}))
  }
  const saved=await rpc('storeText',{key:'summary',title:'demo',body:'portable',expectedRevision:''})
  assert.equal(saved.ok,true)
  await plan('install',flow+'@1.99.0')
  for (const id of [data,flow]){
    await run('stop',id)
    await run('start',id)
    await plan('update',id)
    assert.equal((await run('status')).installed.find(item=>item.id===id).version,'2.0.0')
    await plan('rollback',id)
    assert.equal((await run('status')).installed.find(item=>item.id===id).version,'1.99.0')
    await plan('update',id)
  }
  const scope={...actor,taskId:'smoke'}
  let seq=0
  const {read}=await installedScenarios({
    views:process.env.UNION_REAL_VIEWS==='1'?realViews(t):undefined,
    routes:(await run('status')).routes,
    allow:({id,permissions})=>run('grant',JSON.stringify({...scope,operationId:id,permissions})),
    async session(entry){
      const name='session-'+(seq++)+'.json'
      await run('client',JSON.stringify({...scope,entry}),'--output',name)
      return JSON.parse(readFileSync(join(dir,name),'utf8'))
    },
  })
  await run('stop',flow)
  assert.equal((await read()).stdout,'42\n')
  assert.equal((await search()).result[0].id,saved.result.id)
  await run('revoke','search')
  assert.equal((await search()).error.code,'FORBIDDEN')
  await run('stop',data)
  assert.equal((await run('status')).routes.length,0)
  await plan('remove',data,flow)
  assert.equal((await run('status')).installed.length,0)
  assert(existsSync(join(dir,'state/data/unidataengine/data.sqlite')))
  assert(!existsSync(join(dir,'.vscode')))
  assert(!JSON.stringify(await run('logs')).includes(client.token))
})

test('the execution probe fails when the standalone worker is missing', async () => {
  const {probe,createPlugins}=await import('./runtime/flow.mjs')
  createPlugins({options:{providers:{}}})
  assert.deepEqual(await probe(),{executor:false})
})
