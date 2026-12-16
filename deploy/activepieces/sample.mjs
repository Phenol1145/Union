// Only for the isolated Compose fixture. No discovery or host workspace.
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { UniGateway } from '../../packages/uniengine/dist/gateway/index.js'
import { mountThinClientNamespaces } from '../../packages/uniengine/dist/gateway/extend.js'
import { startGatewayServer } from '../../packages/uniengine/dist/gateway/server.js'
import { createAdapter } from '../../scripts/workflow/adapter.mjs'

const root = await mkdtemp(join(tmpdir(), 'union-sample-'))
const token = randomUUID()
const reader = randomUUID()
const gateway = await UniGateway.createDefault({
  vaultRoot: join(root, 'vault'), productRoot: join(root, 'products'),
  materialsRoot: join(root, 'materials'), registryPath: join(root, 'registry.json'),
  auth: { required: true, tokens: [token] },
})
mountThinClientNamespaces(gateway)
async function seed(method, params) {
  const response = await gateway.handle({ ns: 'manager', method, params, auth: { token } })
  if (!response.ok) throw new Error('Cannot create synthetic fixture')
  return response.result
}
const project = await seed('projectCreate', { key: 'FLOW', name: 'Synthetic workflow' })
const issue = await seed('issueCreate', { projectIdOrKey: project.id, title: 'Union sample' })
if (issue.identifier !== 'FLOW-1') throw new Error('Expected an empty test project')
const rpc = await startGatewayServer({ gateway, host: '127.0.0.1', port: 0, token })
const handle = createAdapter({
  gatewayUrl: 'http://127.0.0.1:' + rpc.port, gatewayToken: token,
  projectId: project.id, projectKey: project.key, permissions: [{ token: reader, actions: ['read'] }],
})
// This demo port is private to Compose and only holds a grant to read synthetic
// issues. Never point this unauthenticated fixture at another gateway.
const sample = createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/issues/read') return res.writeHead(404).end()
  req.headers.authorization = 'Bearer ' + reader
  return handle(req, res)
})
sample.listen(8787, '0.0.0.0', () => console.log('Synthetic FLOW-1 ready'))
process.once('SIGTERM', async () => {
  await new Promise(resolve => sample.close(resolve))
  await rpc.dispose()
  await gateway.dispose()
  await rm(root, { recursive: true, force: true })
})
