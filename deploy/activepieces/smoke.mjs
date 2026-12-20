// Single-use test stack. No secrets, admin sessions, or service state are shared.
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { access } from 'node:fs/promises'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { provision, verify, verifyReplay } from './flow-api.mjs'
import './build.mjs'

const execute = promisify(execFile)
const cwd = fileURLToPath(new URL('.', import.meta.url))
await access(new URL('./dist/sample.mjs', import.meta.url))
const suffix = randomUUID()
const project = 'union-smoke-' + suffix
const socket = createServer()
socket.listen(0, '127.0.0.1')
await once(socket, 'listening')
const port = String(socket.address().port)
await new Promise(resolve => socket.close(resolve))
const baseUrl = 'http://127.0.0.1:' + port
const env = {
  ...process.env, UNION_AP_PORT: port,
  AP_ENCRYPTION_KEY: randomBytes(16).toString('hex'),
  AP_JWT_SECRET: randomBytes(32).toString('hex'),
}

async function compose(...args) {
  try {
    const { stdout } = await execute('docker',
      ['compose', '-p', project, '-f', 'compose.yaml', '-f', 'replay-test.yaml', ...args],
      { cwd, env, maxBuffer: 8 * 1024 * 1024 })
    return stdout.trim()
  } catch {
    // Docker diagnostics can include interpolated environment values.
    throw new Error('Compose ' + args[0] + ' failed for ' + project + '. Check Docker, the images and subnet availability.')
  }
}

const account = [baseUrl, 'union-' + suffix + '@example.com', 'Union1!' + randomBytes(16).toString('hex')]
try {
  console.log('Starting disposable stack ' + project)
  await compose('up', '-d', '--wait')
  if (await compose('port', 'activepieces', '80') !== '127.0.0.1:' + port) {
    throw new Error('Expected an isolated loopback binding')
  }
  const flowId = await provision(...account)
  console.log('Imported and enabled the webhook flow')
  const runId = await verify(...account, flowId)
  console.log('FLOW-1 succeeded and OTHER-1 failed at the adapter with 403')
  await verifyReplay(...account, () => compose('restart', '-t', '20', 'activepieces'))
  console.log('Recovered FLOW-2 after a worker restart. Replay and conflicts left the project version unchanged')
  await compose('restart', '-t', '20')
  const secondId = await verify(...account, flowId, runId)
  if (secondId === runId) throw new Error('Expected a new run after restart')
  console.log('Previous run persisted and both outcomes repeated after restart')
} finally {
  await compose('down', '--volumes')
  console.log('Removed disposable stack and volume')
}
