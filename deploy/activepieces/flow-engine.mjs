// Isolated integration check. No host gateway, desktop application or external account.
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { provisionForms } from './flow-api.mjs'

const execute = promisify(execFile)
const transfer = process.argv.includes('--transfer')
const cwd = import.meta.dirname
const project = 'union-flow-' + randomUUID()
const socket = createServer()
socket.listen(0,'127.0.0.1')
await once(socket,'listening')
const port = String(socket.address().port)
await new Promise(resolve=>socket.close(resolve))
await mkdir(join(cwd,'dist'),{recursive:true})
const directory = await mkdtemp(join(cwd,'dist','flow-'))
const env = {
  ...process.env,COMPOSE_DISABLE_ENV_FILE:'1',UNION_AP_PORT:port,
  AP_ENCRYPTION_KEY:randomBytes(16).toString('hex'),AP_JWT_SECRET:randomBytes(32).toString('hex'),
  FLOW_BUNDLE:join(directory,'adapter.mjs'),
}
async function compose(...args) {
  try {
    const {stdout} = await execute('docker',[
      'compose','-p',project,'-f','compose.yaml','-f','flow-engine.yaml',...args,
    ],{env,cwd,timeout:450000,maxBuffer:1024*1024})
    return stdout.trim()
  } catch {
    throw new Error('Compose ' + args[0] + ' failed for ' + project)
  }
}

console.log('Checking isolated services for',project)
try {
  await compose('up','--pull','never','-d','--wait','activepieces')
  const {ids,completed} = await provisionForms('http://127.0.0.1:' + port,
    'flow-' + randomUUID() + '@example.invalid','U1a!' + randomBytes(24).toString('hex'),{issues:!transfer})
  for (const [key,value] of Object.entries(ids)) env[key.toUpperCase() + '_FLOW'] = value
  await build({
    absWorkingDir:cwd,entryPoints:[transfer ? 'transfer-worker.mjs' : 'flow-worker.mjs'],outfile:env.FLOW_BUNDLE,bundle:true,
    platform:'node',mainFields:['module','main'],format:'esm',target:'node24',
    banner:{js:`
      import { createRequire as nodeRequire } from 'node:module'
      const require = nodeRequire(import.meta.url)
      const __filename = import.meta.filename
      const __dirname = import.meta.dirname
    `},
  })
  await compose('up','--pull','never','-d','--no-deps','adapter')
  try {
    await compose('wait','adapter')
  } finally {
    const log = await compose('logs','--no-log-prefix','adapter')
    for (const message of log.split('\n')) {
      if (/^FLOW (PASS|FAIL) [\w.-]+$/.test(message)) console.log(message)
    }
    if (!log.includes('FLOW PASS complete')) throw new Error('Flow integration check did not complete')
  }
  for (const key of Object.keys(ids)) await completed(key,key==='produce' ? (transfer ? 4 : 2) : 1)
  console.log('Verified completed CE runs and checked their payloads.')
} finally {
  await compose('down','--volumes')
  await rm(directory,{recursive:true,force:true})
  console.log('Removed isolated services and volumes for',project)
}
