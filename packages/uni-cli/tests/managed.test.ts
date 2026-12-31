import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync,mkdirSync,writeFileSync,chmodSync,rmSync,symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { managedProfile } from '../dist/managed.js'
import { collectInstanceRows } from '../dist/serverManager.js'

test('managed ports fail closed for incomplete, insecure or mismatched profiles', t=>{
  const root=mkdtempSync(join(tmpdir(),'managed-port-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const host='127.0.0.1',port=47290
  const load=()=>managedProfile(root,host,port)
  assert.equal(load(),undefined)
  const folder=join(root,'managed',String(port))
  mkdirSync(folder,{recursive:true,mode:0o700})
  assert.throws(load)
  const ownerFile=join(folder,'owner'), grantsFile=join(folder,'grants.json'), token='a'.repeat(64)
  const profile={version:1,host,port,ownerFile,grantsFile}
  const save=(value:unknown)=>writeFileSync(join(folder,'profile.json'),JSON.stringify(value),{mode:0o600})
  writeFileSync(ownerFile,token+'\n',{mode:0o600})
  writeFileSync(grantsFile,JSON.stringify({version:1,vaultRoot:root,agents:[]}),{mode:0o600})
  save(profile)
  assert.deepEqual(load(),{token,grantsFile})
  assert.equal(managedProfile(root,host,port+1),undefined)
  assert.throws(()=>managedProfile(root,'0.0.0.0',port))
  for(const value of [{...profile,port:1},{...profile,ownerFile:'relative'},{...profile,token}]) {
    save(value)
    assert.throws(load)
  }
  save(profile)
  if(process.platform!=='win32'){
    chmodSync(ownerFile,0o644)
    assert.throws(load)
    rmSync(ownerFile)
    symlinkSync(grantsFile,ownerFile)
    assert.throws(load)
  }
})

test('ordinary instance listings never disclose owner credentials',async()=>{
  const meta={pid:900,id:'example',token:'hidden-owner'}
  const rows=await collectInstanceRows({listInstances:async()=>[meta],getActiveInstance:async()=>meta,probe:async()=>true} as any)
  assert.equal('token' in rows[0],false)
  assert.equal(meta.token,'hidden-owner')
})

test('real daemon restart preserves owner and grant enforcement without inheriting secrets', {timeout:45000},async t=>{
  const home=mkdtempSync(join(tmpdir(),'managed-daemon-'))
  const root=join(home,'.union'), workspace=join(home,'workspace')
  const socket=createServer().listen(0,'127.0.0.1')
  await once(socket,'listening')
  const port=(socket.address() as {port:number}).port
  await new Promise<void>(resolve=>socket.close(()=>resolve()))
  const folder=join(root,'managed',String(port))
  mkdirSync(folder,{recursive:true,mode:0o700})
  const profile=join(folder,'profile.json'), grantsFile=join(folder,'grants.json'),ownerFile=join(folder,'owner')
  const secret='b'.repeat(64)
  writeFileSync(ownerFile,secret,{mode:0o600})
  writeFileSync(grantsFile,JSON.stringify({version:1,vaultRoot:workspace,agents:[]}),{mode:0o600})
  writeFileSync(profile,JSON.stringify({version:1,host:'127.0.0.1',port,ownerFile,grantsFile}),{mode:0o600})
  const entry=fileURLToPath(new URL('../bin/uni.mjs',import.meta.url))
  const cli=async(...args:string[])=> {
    const {stdout}=await promisify(execFile)(process.execPath,[entry,'server',...args],{
      cwd:home,env:{HOME:home,PATH:process.env.PATH,UNI_STATE_DIR:root},timeout:20000,
    })
    assert.ok(!stdout.includes(secret))
    return stdout
  }
  t.after(async()=>{
    try {await cli('stop',String(port))} finally {rmSync(home,{recursive:true,force:true})}
  })
  const active=()=>JSON.parse(readFileSync(join(root,'active-server.json'),'utf8'))
  async function verify(){
    assert.equal(active().managed,true)
    assert.ok(active().token===secret)
    const rpc=(headers={})=>fetch('http://127.0.0.1:'+port+'/rpc',{method:'POST',headers,
      body:JSON.stringify({ns:'agentDataset',method:'whoami',params:{},id:'isolated'})})
    assert.equal((await rpc()).status,401)
    const denied=await rpc({'X-Union-Agent-Token':'c'.repeat(64)})
    assert.equal(denied.status,200)
    assert.equal((await denied.json()).error.code,'UNAUTHORIZED')
    await cli('list','--json')
    await cli('status','--json')
  }
  await cli('start','--daemon','--port',String(port),'--vault',workspace)
  await verify()
  const old=active().pid
  await assert.rejects(cli('restart',String(port),'--host','0.0.0.0'))
  await assert.rejects(cli('restart',String(port),'--token','different'))
  assert.equal(active().pid,old)
  await cli('restart',String(port),'--json')
  assert.notEqual(active().pid,old)
  await verify()
})
