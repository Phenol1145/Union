import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UniGateway } from '../../packages/uniengine/dist/gateway/index.js'
import { mountThinClientNamespaces } from '../../packages/uniengine/dist/gateway/extend.js'
import { startGatewayServer } from '../../packages/uniengine/dist/gateway/server.js'
import { DbKernel } from '../../packages/uniengine/dist/kernels/index.js'
import { createAdapter } from './adapter.mjs'

const title = 'Private synthetic title ' + randomUUID()
const inputVersion = 'a'.repeat(64)
const flowId = 'synthetic-flow'
const key = 'FLOW'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'union-recovery-'))
  const options = {
    vaultRoot: join(root, 'vault'), kernelsDbPath: join(root, 'data.sqlite'),
    productRoot: join(root, 'products'), materialsRoot: join(root, 'materials'),
    registryPath: join(root, 'registry.json'),
  }
  const token = randomUUID()
  const gateway = await UniGateway.createDefault({ ...options, auth: { tokens: [token], required: true } })
  mountThinClientNamespaces(gateway)
  const events = []
  const unsubscribe = gateway.onGatewayEvent(e => {
    if (e.action === 'issue.created') events.push(e)
  })
  t.after(async () => {
    unsubscribe()
    await gateway.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const call = (method, params) => gateway.handle({ ns: 'manager', method, params, auth: { token } })
  const { result: project } = await call('projectCreate', { name: 'Test', key })
  const scope = { projectId: project.id, projectKey: key, flowId }
  const version = await call('workflowTarget', scope)
  assert.equal(version.ok, true, version.error?.message)
  const input = { ...scope, title, inputVersion, targetVersion: version.result.targetVersion, operationId: randomUUID() }
  const { manager, kernels: { db } } = gateway.services
  return { gateway, call, manager, db, scope, input, options, token, events }
}

// Start separate SQLite connections before releasing the writers together.
async function startWorker(t, options) {
  const worker = fork(new URL('./replay-worker.mjs', import.meta.url), [], { execArgv: [], stdio: ['ignore','ignore','inherit','ipc'] })
  t.after(() => { if (worker.connected) worker.kill() })
  const exit = once(worker, 'exit').then(([code]) => { throw Error('worker exited early: ' + code) })
  const read = () => Promise.race([once(worker, 'message').then(([message]) => message), exit])
  worker.send(options)
  assert.equal(await read(), 'ready')
  return async (input, query = 'create') => {
    worker.send({ input, query })
    return read()
  }
}

test('parallel processes serialize a guarded write, then a fresh process finds the same receipt', async t => {
  const { options, manager, input, call, db } = await fixture(t)
  const workers = await Promise.all(Array.from({ length: 3 }, () => startWorker(t, options)))
  const results = await Promise.all(workers.map(write => write(input)))
  assert.equal(results.filter(r => !r.replayed).length, 1)
  assert.deepEqual([...new Set(results.map(r => r.identifier))], ['FLOW-1'])
  const receipt = { ...results[0], replayed: true }
  for (let i = 0; i < 3; i++) {
    const replay = await call('workflowIssueCreate', input)
    assert.equal(replay.ok, true)
    assert.deepEqual(replay.result, receipt)
  }
  for (let i = 0; i < 3; i++) {
    const restarted = await startWorker(t, options)
    assert.deepEqual(await restarted(input), receipt)
  }
  assert.equal(manager.getProject(input.projectId).issueSeqCounter, 1)
  assert.equal(manager.listIssues().length, 1)
  assert.equal(db.sqlQuery('SELECT * FROM manager_workflow_operations').length, 1)
  const attempts = db.sqlQuery('SELECT outcome FROM manager_workflow_audit ORDER BY rowid')
  assert.deepEqual(attempts.map(row => row.outcome), ['committed', ...Array(8).fill('replayed')])
})

test('two distinct operations racing on one preview commit at most one task', async t => {
  const { options, input, manager, call, scope } = await fixture(t)
  const workers = await Promise.all([startWorker(t, options), startWorker(t, options)])
  const requests = [input, { ...input, operationId: randomUUID(), title: 'Competing change' }]
  const results = await Promise.all(workers.map((write, i) => write(requests[i])))
  assert.deepEqual(results.map(row => row.status ?? row.error).sort(), ['STALE_TARGET', 'committed'])
  assert.equal(manager.getProject(key).issueSeqCounter, 1)
  const winner = requests[results.findIndex(r => r.status === 'committed')]
  assert.equal(manager.getIssue('FLOW-1').title, winner.title)
  const states = await Promise.all(requests.map(({ operationId }) => call('workflowStatus', { ...scope, operationId })))
  assert.deepEqual(states.map(state => state.result.status).sort(), ['committed', 'stale'])
})

test('changed inputs, target or flow conflict, stale versions and missing results cannot overwrite data', async t => {
  const { call, scope, input, manager, db, events, gateway, token } = await fixture(t)
  const { operationId } = input
  for (const changes of [{ title: '' }, { inputVersion: 'raw input' }, { operationId: '' },
    { flowId: '../other' }, { targetVersion: 'unknown' }, { descriptionMd: title }]) {
    const rejected = await call('workflowIssueCreate', { ...input, ...changes })
    assert.equal(rejected.error?.code, 'INVALID_PARAMS')
  }
  assert.equal((await call('issueCreate', { ...input, projectIdOrKey: key })).error.code, 'INVALID_PARAMS')
  const created = await call('workflowIssueCreate', input)
  assert.equal(created.result.identifier, 'FLOW-1')
  assert.equal(created.result.replayed, false)
  const other = manager.createProject({ key: 'TWO', name: 'Second' })
  for (const changes of [
    { title: title + ' changed' }, { flowId: 'other' }, { inputVersion: 'b'.repeat(64) },
    { targetVersion: 'c'.repeat(64) }, { projectId: other.id, projectKey: other.key },
  ]) {
    const conflict = await call('workflowIssueCreate', { ...input, ...changes })
    assert.equal(conflict.error?.code, 'CONFLICT')
    assert.equal(conflict.error?.message, 'OPERATION_CONFLICT')
  }
  const stale = { ...input, operationId: randomUUID() }
  assert.equal((await call('workflowIssueCreate', stale)).error?.message, 'STALE_TARGET')
  assert.equal((await call('workflowStatus', { ...scope, operationId: stale.operationId })).result.status, 'stale')
  assert.equal((await call('workflowStatus', { ...scope, flowId: 'other', operationId })).error.code, 'CONFLICT')
  const next = (await call('workflowTarget', scope)).result.targetVersion
  manager.updateProject({ idOrKey: key, name: 'Changed' })
  assert.equal((await call('workflowIssueCreate', { ...input, operationId: randomUUID(), targetVersion: next })).error.message, 'STALE_TARGET')
  assert.equal(manager.listIssues().length, 1)
  assert.equal(manager.getProject(other.id).issueSeqCounter, 0)
  manager.deleteIssue('FLOW-1')
  assert.equal((await call('workflowStatus', { ...scope, operationId })).result.status, 'unknown')
  assert.equal((await call('workflowIssueCreate', input)).error.message, 'OUTCOME_UNKNOWN')
  assert.equal(manager.getProject(key).issueSeqCounter, 1)
  assert.equal(manager.listIssues().length, 0)
  assert.equal(events.length, 1)
  const audit = db.sqlQuery('SELECT * FROM manager_workflow_audit ORDER BY rowid')
  assert.ok(audit.some(r => r.flow_id === flowId && r.operation_id === operationId && r.project_id === scope.projectId))
  for (const outcome of ['committed', 'conflict', 'stale', 'unknown']) {
    assert.ok(audit.some(r => r.outcome === outcome), outcome)
  }
  const diagnostics = JSON.stringify([audit, db.sqlQuery('SELECT * FROM manager_workflow_operations'), gateway.getAuditLog(), events])
  for (const secret of [title, token]) assert.equal(diagnostics.includes(secret), false)
})

test('receipt failure rolls back the task, sequence and graph, then a valid retry succeeds', async t => {
  const { db, manager, call, input, events } = await fixture(t)
  const counts = () => ['nodes', 'edges', 'manager_issues', 'manager_workflow_operations'].map(
    name => db.sqlQuery('SELECT count(*) AS n FROM ' + name)[0].n)
  const before = counts()
  db.sqlExec("CREATE TRIGGER fail_receipt BEFORE INSERT ON manager_workflow_operations BEGIN SELECT RAISE(ABORT, 'simulate storage error'); END")
  assert.equal((await call('workflowIssueCreate', input)).ok, false)
  assert.deepEqual(counts(), before)
  assert.equal(events.length, 0)
  assert.equal(manager.getProject(key).issueSeqCounter, 0)
  db.sqlExec('DROP TRIGGER fail_receipt')
  assert.equal((await call('workflowIssueCreate', input)).result.identifier, 'FLOW-1')
  assert.equal(events.length, 1)
})

test('a failed deferred commit leaves transaction depth usable', () => {
  const db = new DbKernel()
  try {
    db.sqlExec('CREATE TABLE parent (id INTEGER PRIMARY KEY)')
    db.sqlExec('CREATE TABLE child (id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)')
    assert.throws(() => db.transaction(() => db.sqlExec('INSERT INTO child VALUES (1)')), /FOREIGN KEY/)
    db.transaction(() => db.sqlExec('INSERT INTO parent VALUES (1)'))
    assert.equal(db.sqlQuery('SELECT * FROM child').length, 0)
  } finally { db.close() }
})

test('response lost after commit: adapter returns unknown, status recovers without another event', async t => {
  const { gateway, input, events, scope, token, manager, options } = await fixture(t)
  const reader = randomUUID()
  const writer = randomUUID()
  const rpc = await startGatewayServer({ gateway, port: 0, host: '127.0.0.1', token })
  t.after(() => rpc.dispose())
  async function serve(handler) {
    const server = createServer(handler).listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => new Promise(resolve => server.close(resolve)))
    return 'http://127.0.0.1:' + server.address().port
  }
  let drop = true
  const proxy = await serve(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const response = await fetch('http://127.0.0.1:' + rpc.port + '/rpc', {
      method: 'POST', body, headers: { authorization: req.headers.authorization, 'content-type': 'application/json' },
    })
    const data = await response.text()
    if (drop && JSON.parse(body).method === 'workflowIssueCreate') {
      drop = false
      return res.destroy()
    }
    res.writeHead(response.status, { 'content-type': 'application/json' }).end(data)
  })
  const url = await serve(createAdapter({
    ...scope, gatewayUrl: proxy, gatewayToken: token,
    permissions: [{ token: writer, actions: ['create'], flowId }, { token: reader, actions: ['read'] }],
  }))
  async function post(path, data, bearer = writer) {
    const res = await fetch(url + '/v1/issues/' + path, {
      method: 'POST', body: JSON.stringify(data),
      headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' },
    })
    return { status: res.status, result: await res.json() }
  }
  const { operationId, targetVersion } = input
  assert.deepEqual(await post('target', {}), { status: 200, result: { targetVersion } })
  const body = { title, inputVersion, operationId, targetVersion }
  assert.equal((await post('status', { operationId }, reader)).status, 403)
  assert.equal((await post('status', { operationId })).result.status, 'not_found')
  assert.deepEqual(await post('create', body), { status: 503, result: { error: 'OUTCOME_UNKNOWN', operationId } })
  assert.equal(manager.listIssues().length, 1)
  // A newly started process reads the same durable receipt before any retry.
  const restarted = await startWorker(t, options)
  const recovered = await restarted({ ...scope, operationId }, 'status')
  assert.equal(recovered.status, 'committed')
  assert.equal(recovered.issueId, manager.getIssue('FLOW-1').id)
  assert.equal(recovered.identifier, 'FLOW-1')
  const status = (await post('status', { operationId })).result
  assert.equal(status.identifier, 'FLOW-1')
  assert.equal(status.status, 'committed')
  assert.equal(JSON.stringify(status).includes(title), false)
  const retries = await Promise.all(Array.from({ length: 6 }, () => post('create', body)))
  for (const r of retries) assert.deepEqual(r, { status: 200, result: { identifier: 'FLOW-1', title } })
  assert.equal((await post('create', { ...body, title: 'Different' })).status, 409)
  assert.equal((await post('create', { ...body, operationId: randomUUID() })).result.error, 'STALE_TARGET')
  assert.equal(manager.listIssues().length, 1)
  assert.equal(events.length, 1)
})
