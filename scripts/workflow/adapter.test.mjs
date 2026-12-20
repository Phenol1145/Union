import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniGateway } from '../../packages/uniengine/dist/gateway/index.js'
import { startGatewayServer } from '../../packages/uniengine/dist/gateway/server.js'
import { mountThinClientNamespaces } from '../../packages/uniengine/dist/gateway/extend.js'
import { createAdapter } from './adapter.mjs'

async function listen(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  return 'http://127.0.0.1:' + server.address().port
}

const reader = randomUUID()
const writer = randomUUID()
const flowId = 'workflow-test'
const permissions = [
  { token: reader, actions: ['read'] },
  { token: writer, actions: ['create'], flowId },
]

async function post(url, path, payload, token) {
  const res = await fetch(url + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
    body: JSON.stringify(payload),
  })
  const result = await res.json()
  return { status: res.status, result }
}

test('real authenticated gateway · project and action are fixed by the adapter, without discovery', async t => {
  const root = await mkdtemp(join(tmpdir(), 'union-adapter-'))
  const token = randomUUID()
  const gateway = await UniGateway.createDefault({
    vaultRoot: join(root, 'workspace'), productRoot: join(root, 'products'),
    materialsRoot: join(root, 'materials'), registryPath: join(root, 'registry.json'),
    auth: { tokens: [token], required: true },
  })
  mountThinClientNamespaces(gateway)
  const server = await startGatewayServer({ gateway, port: 0, host: '127.0.0.1', token })
  t.after(async () => {
    await server.dispose()
    await gateway.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const gatewayUrl = 'http://127.0.0.1:' + server.port
  const init = await gateway.handle({ ns: 'manager', method: 'projectCreate',
    params: { key: 'FLOW', name: 'Example' }, auth: { token } })
  assert.equal(init.ok, true)
  const config = { gatewayUrl, gatewayToken: token, projectKey: 'FLOW', projectId: init.result.id, permissions }
  const url = await listen(t, createAdapter(config))
  const { result: { targetVersion } } = await post(url, '/v1/issues/target', {}, writer)
  const command = { title: 'Example task', targetVersion, operationId: randomUUID(), inputVersion: 'a'.repeat(64) }
  const another = await gateway.handle({ ns: 'manager', method: 'projectCreate',
    params: { key: 'TEST_2', name: 'Other' }, auth: { token } })
  assert.equal(another.ok, true)
  for (const mismatch of [{ projectKey: 'TEST_2' }, { projectId: another.result.id }]) {
    const bad = await listen(t, createAdapter({ ...config, ...mismatch }))
    assert.equal((await post(bad, '/v1/issues/create', { ...command, operationId: randomUUID() }, writer)).status, 409)
  }
  for (const [path, data, key, status] of [
    ['/v1/issues/create', { title: 'x' }, undefined, 401],
    ['/v1/issues/create', { title: 'x' }, token, 401],
    ['/v1/issues/read', { identifier: 'FLOW-1' }, writer, 403],
    ['/v1/issues/create', { title: 'x' }, reader, 403],
    ['/v1/issues/create', { title: 'x' }, writer, 400],
    ['/v1/issues/create', { ...command, projectId: 'OTHER' }, writer, 400],
    ['/v1/issues/create', { ...command, flowId: 'other' }, writer, 400],
    ['/v1/issues/create', { ...command, operationId: '' }, writer, 400],
    ['/v1/issues/create', { ...command, targetVersion: '' }, writer, 400],
    ['/v1/issues/create', { ...command, title: ' ' }, writer, 400],
    ['/v1/issues/target', {}, reader, 403],
    ['/v1/issues/read', { identifier: 'OTHER-1' }, reader, 403],
    ['/v1/issues/read', { identifier: 'FLOW-1', method: 'delete' }, reader, 400],
    ['/v1/issues/read', { identifier: 'x'.repeat(17000) }, reader, 413],
    ['/rpc', { ns: 'vault', method: 'list' }, reader, 404],
  ]) {
    assert.equal((await post(url, path, data, key)).status, status, path + ' ' + status)
  }
  const created = await post(url, '/v1/issues/create', command, writer)
  assert.deepEqual(created, { status: 201, result: { identifier: 'FLOW-1', title: 'Example task' } })
  const read = await post(url, '/v1/issues/read', { identifier: 'FLOW-1' }, reader)
  assert.deepEqual(read, { status: 200, result: created.result })
  assert.equal((await post(url, '/v1/issues/read', { identifier: 'FLOW-2' }, reader)).status, 404)
})

test('HTTP 200 with ok=false, wrong result and redirect cannot leak data or report success', async t => {
  const secret = randomUUID()
  const projectId = 'proj_01ARZ3NDEKTSV4RRFFQ69G5FAV'
  const command = { title: 'Example', targetVersion: 'a'.repeat(64), operationId: randomUUID(), inputVersion: 'b'.repeat(64) }
  const committed = {
    ...command, status: 'committed', replayed: false, identifier: 'FLOW-1', flowId,
    projectKey: 'FLOW', projectId, issueId: 'iss_01ARZ3NDEKTSV4RRFFQ69G5FAV',
  }
  let requests = 0
  const gatewayUrl = await listen(t, async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const rpc = JSON.parse(body)
    assert.equal(req.headers.authorization, 'Bearer ' + secret)
    assert.equal(rpc.auth.token, secret)
    assert.equal(rpc.ns, 'manager')
    const { id, ns, method } = rpc
    const result = { identifier: 'FLOW-1', projectKey: 'FLOW', projectId, title: secret }
    const success = { id, ns, method, ok: true, result }
    requests++
    if (requests <= 5) assert.equal(rpc.method, 'issueGet')
    else {
      assert.equal(rpc.method, 'workflowIssueCreate')
      assert.deepEqual(rpc.params, { projectId, projectKey: 'FLOW', flowId, ...command })
    }
    if (requests === 3) return res.writeHead(307, { location: '/redirect' }).end()
    res.end(JSON.stringify([
      { id, ns, method, ok: false, error: { code: 'INTERNAL', message: secret } },
      { ...success, result: { ...result, projectKey: 'OTHER' } },
      null,
      { ...success, result: { ...result, projectId: 'another' } },
      { ...success, ok: 'false' },
      { ...success, result: { ...committed, operationId: randomUUID(), title: secret } },
      { ...success, result: { ...committed, identifier: ['FLOW-1'] } },
      { ...success, result: { ...committed, projectId: 'other' } },
      { ...success, result: { ...committed, flowId: 'other' } },
      { ...success, result: { ...committed, targetVersion: 'f'.repeat(64) } },
    ][requests - 1]))
  })
  const config = { gatewayUrl, gatewayToken: secret, projectKey: 'FLOW', projectId, permissions }
  for (const invalid of [{ gatewayUrl: 'auto' }, { gatewayToken: '' },
    { gatewayUrl: 'http://example.com' }, { gatewayUrl: gatewayUrl + '/rpc' },
    { gatewayUrl: gatewayUrl + '?token=1' }, { gatewayUrl: 'https://user@example.com' },
    { projectId: 'FLOW' }, { projectKey: 'INVALID-PROJECT' }, { permissions: [] }, { permissions: [{ token: writer, actions: ['create'] }] },
    { permissions: [{token:secret,actions:['read']}] }, {permissions:[{token:writer,actions:['delete']}]}]) {
    assert.throws(() => createAdapter({ ...config, ...invalid }))
  }
  const url = await listen(t, createAdapter(config))
  for (let i = 0; i < 10; i++) {
    const { status, result } = i < 5
      ? await post(url, '/v1/issues/read', { identifier: 'FLOW-1' }, reader)
      : await post(url, '/v1/issues/create', command, writer)
    assert.equal(status, i < 5 ? 502 : 503)
    assert.equal(JSON.stringify(result).includes(secret), false)
  }
  assert.equal(requests, 10)
})
