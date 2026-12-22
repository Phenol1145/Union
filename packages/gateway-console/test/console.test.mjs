import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import assert from 'node:assert/strict'
import { data, environment } from './fixture.mjs'

const bin = fileURLToPath(new URL('../bin/console.mjs', import.meta.url))

test('the CLI and authenticated browser share plans, service versions and redacted exports', { timeout: 20000 }, async t => {
  const { stateDir, dir, configFile } = environment(t)
  const args = [bin, '--state-dir', stateDir]
  const child = spawn(process.execPath, [...args, 'serve', '--with-ui', '--config', configFile], {
    cwd: dir, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exit = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', s => { stderr += s })
  const cleanup = async () => {
    if (child.exitCode === null && !child.signalCode) child.kill()
    await exit
  }
  try {
    const first = await Promise.race([once(lines, 'line'), exit.then(() => { throw Error(stderr || 'early exit') })])
    const { url, rpcUrl } = JSON.parse(first[0])
    const { hash, origin } = new URL(url)
    const cli = async (...argv) => JSON.parse((await promisify(execFile)(process.execPath, [...args, ...argv], { cwd: dir })).stdout)
    const req = (path, token, payload, from = origin) => fetch(origin + path, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', origin: from },
      body: JSON.stringify(payload),
    })
    const deploy = await fetch(url)
    assert.equal(deploy.status, 200)
    assert.match(deploy.headers.get('content-security-policy'), /default-src 'self'/)
    assert.equal((await req('/manage', 'fake', { action: 'status' })).status, 401)
    assert.equal((await req('/session', hash.slice(1), {}, 'https://wrong.invalid')).status, 403)
    const { token } = await (await req('/session', hash.slice(1), {})).json()
    assert(token)
    assert.equal((await req('/session', hash.slice(1), {})).status, 401)
    const plan = await cli('plan', 'install', data + '@1.0.0')
    const applied = await (await req('/manage', token, { action: 'apply', args: [plan.id] })).json()
    assert.equal(applied.engines[0].status, 'ready')
    assert.deepEqual((await cli('status')).engines, applied.engines)
    assert.equal((await cli('stop', data)).forced, false)
    assert.equal((await cli('start', data)).status, 'ready')
    const out = join(dir, 'export.json')
    await cli('logs', '--output', out)
    const text = readFileSync(out, 'utf8')
    assert.equal(JSON.parse(text).length > 0, true)
    assert(!text.includes(token) && !text.includes(dir))
    assert.equal(statSync(join(stateDir, 'console.json')).mode & 0o077, 0)
    const health = await (await fetch(rpcUrl + '/health')).json()
    assert.equal(health.serviceId, 'unigateway')
    assert(!JSON.stringify(health).includes(dir))
    assert.equal((await fetch(rpcUrl + '/manage')).status, 404)
  } finally { await cleanup() }
})

test('only the local CLI can create a limited business session, using a private file', async t => {
  const {stateDir,dir,configFile} = environment(t)
  const args = [bin,'--state-dir',stateDir]
  const child = spawn(process.execPath,[...args,'serve','--with-ui','--config',configFile],{cwd:dir})
  const exit = once(child,'exit')
  try {
    const lines = createInterface({input:child.stdout})
    const {url,rpcUrl}=JSON.parse((await once(lines,'line'))[0])
    const cli=(...argv)=>promisify(execFile)(process.execPath,[...args,...argv],{cwd:dir})
    const {hash,origin}=new URL(url)
    const post=(path,token,body)=>fetch(origin+path,{method:'POST',headers:{authorization:'Bearer '+token},
      body:JSON.stringify(body)})
    const {token}=await (await post('/session',hash.slice(1),{})).json()
    const actor={userId:'editor',workspaceId:'personal',entry:'vscode'}
    assert.equal((await post('/manage',token,{action:'client',args:[actor]})).ok,false)
    const file=join(dir,'client.json')
    await assert.rejects(cli('client',JSON.stringify(actor)))
    await assert.rejects(cli('client',JSON.stringify({...actor,entry:'local-admin'}),'--output',file))
    const result=await cli('client',JSON.stringify(actor),'--output',file)
    const client=JSON.parse(readFileSync(file,'utf8'))
    assert.equal(client.url,rpcUrl)
    assert.equal(statSync(file).mode & 0o077,0)
    assert.ok(client.token && !result.stdout.includes(client.token))
    await assert.rejects(cli('client',JSON.stringify(actor),'--output',file))
    assert(!JSON.stringify(await cli('logs')).includes(client.token))
  } finally {child.kill();await exit}
})
