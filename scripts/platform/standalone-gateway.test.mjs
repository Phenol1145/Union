import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import { resolveActiveServerUrl } from '../../packages/gateway-client/dist/discovery.js'

test('a standalone gateway bundle boots without either engine and removes only its discovery record', {timeout:12000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'gateway-alone-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const output=join(root,'gateway.mjs')
  const result=await build({
    entryPoints:[fileURLToPath(new URL('../../packages/unigateway/bin/unigateway.mjs',import.meta.url))],
    platform:'node',target:'node24',format:'esm',bundle:true,outfile:output,metafile:true,
    banner:{js:"import {createRequire} from 'node:module'; const require=createRequire(import.meta.url)"},
    external:['bufferutil','utf-8-validate'],
  })
  assert.deepEqual(await readdir(root),['gateway.mjs'])
  assert.ok(Object.keys(result.metafile.inputs).every(k=>!/(?:uniengine|unidataengine|uniflowengine|engine-host)\//.test(k)))
  const child=spawn(process.execPath,[output,'--port','0','--state-dir',root],{cwd:root,env:{HOME:root}})
  t.after(()=>{if(child.exitCode===null && !child.signalCode)child.kill()})
  const exit=once(child,'exit')
  let log=''
  child.stderr.on('data',chunk=>{log+=chunk})
  await Promise.race([once(child.stdout,'data'),exit.then(()=>{throw Error(log)})])
  const url=await resolveActiveServerUrl(undefined,{stateDir:root,selfHeal:false})
  const ping=await (await fetch(url+'/health')).json()
  assert.equal(ping.serviceId,'unigateway')
  assert.equal(ping.methods,0)
  child.kill('SIGTERM')
  assert.deepEqual(await exit,[0,null])
  assert.deepEqual(await readdir(join(root,'instances')),[])
})
