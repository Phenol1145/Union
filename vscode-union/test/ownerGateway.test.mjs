import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,writeFileSync,rmSync,chmodSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {buildSync} from 'esbuild'
import {GatewayRemoteClient} from '../../packages/gateway-client/dist/index.js'

const result=buildSync({
  entryPoints:[fileURLToPath(new URL('../../vscode-unimaterials/src/datasets/singleHostEngine.ts',import.meta.url))],
  platform:'node',format:'cjs',bundle:true,write:false,external:['vscode'],
})
const output={}
new Function('module','require',result.outputFiles[0].text)(output,createRequire(import.meta.url))

test('only opted-in clients use a private active-instance credential for that exact loopback endpoint',async t=>{
  const root=mkdtempSync(join(tmpdir(),'union-owner-'))
  const original=process.env.UNI_STATE_DIR
  process.env.UNI_STATE_DIR=root
  t.after(()=>{
    if(original===undefined) delete process.env.UNI_STATE_DIR
    else process.env.UNI_STATE_DIR=original
    rmSync(root,{recursive:true,force:true})
  })
  const calls=[]
  let redirect
  const listen=async()=>{
    const server=createServer(async(req,res)=>{
      let body=''
      for await(const chunk of req)body+=chunk
      const rpc=JSON.parse(body)
      calls.push([req.headers.authorization,rpc.auth?.token])
      if(redirect && req.headers.authorization && req.headers.host!==new URL(redirect).host){
        res.writeHead(307,{Location:redirect+'/rpc'});res.end();return
      }
      res.end(JSON.stringify({ok:true,id:rpc.id,ns:rpc.ns,method:rpc.method,result:true}))
    })
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    t.after(()=>server.close())
    return 'http://127.0.0.1:'+server.address().port
  }
  const local=await listen(), other=await listen()
  const file=join(root,'active-server.json')
  const save=(serverUrl,token)=>writeFileSync(file,JSON.stringify({serverUrl,token}),{mode:0o600})
  const client=url=>new GatewayRemoteClient({serverUrl:url,localOwnerToken:output.exports.localOwnerToken})
  const a=client(local),b=client(other)
  const plain=new GatewayRemoteClient({serverUrl:local})
  t.after(()=>{a.dispose();b.dispose();plain.dispose()})
  save(local,'owner-one')
  await a.vault.info()
  await b.vault.info()
  await plain.vault.info()
  assert.deepEqual(calls,[['Bearer owner-one','owner-one'],[undefined,undefined],[undefined,undefined]])
  save(other,'owner-two')
  await a.vault.info()
  await b.vault.info()
  assert.deepEqual(calls.slice(-2),[[undefined,undefined],['Bearer owner-two','owner-two']])
  save(local,'owner-three')
  redirect=other
  await assert.rejects(a.vault.info())
  assert.equal(calls.length,6)
  redirect=undefined
  if(process.platform!=='win32'){
    chmodSync(file,0o644)
    await a.vault.info()
    assert.deepEqual(calls.at(-1),[undefined,undefined])
    chmodSync(file,0o600)
  }
  save('http://example.invalid:47290','remote')
  assert.equal(output.exports.localOwnerToken('http://example.invalid:47290'),undefined)
})

test('the owner can list VFS maps and receive live events on a managed engine without exposing the token to Agent clients',
  {timeout:10000},async t=>{
    const {startUniDataEngineServer}=await import('../../packages/uniengine/dist/gateway/server.js')
    const root=mkdtempSync(join(tmpdir(),'union-owner-live-'))
    const previous=process.env.UNI_STATE_DIR
    process.env.UNI_STATE_DIR=root
    const {randomBytes}=await import('node:crypto')
    const owner=randomBytes(32).toString('hex')
    const vaultRoot=join(root,'vault')
    const agentGrantsFile=join(root,'grants.json')
    const active=join(root,'active-server.json')
    writeFileSync(agentGrantsFile,JSON.stringify({version:1,vaultRoot,agents:[]}),{mode:0o600})
    const live=await startUniDataEngineServer({
      host:'127.0.0.1',port:0,isolated:true,vaultRoot,registryPath:join(root,'registry.json'),token:owner,agentGrantsFile,
    })
    const serverUrl='http://127.0.0.1:'+live.port
    writeFileSync(active,JSON.stringify({serverUrl,token:owner}),{mode:0o600})
    const client=new GatewayRemoteClient({serverUrl,localOwnerToken:output.exports.localOwnerToken})
    const plain=new GatewayRemoteClient({serverUrl})
    t.after(async()=>{
      client.dispose()
      plain.dispose()
      await live.dispose()
      await live.gateway.dispose()
      if(previous===undefined)delete process.env.UNI_STATE_DIR
      else process.env.UNI_STATE_DIR=previous
      rmSync(root,{recursive:true,force:true})
    })
    await assert.rejects(plain.vault.info())
    const hello=Promise.withResolvers()
    client.onEvent(hello.resolve)
    assert.equal((await hello.promise).type,'hello')
    const snapshot=await client.call('storage.vfs','list',{viewId:'all-files',expectedVaultRoot:vaultRoot})
    assert.equal(snapshot.directory,'all-files')
    assert.ok(!JSON.stringify(snapshot).includes(owner))
    rmSync(active)
    await assert.rejects(client.vault.info())
  })
