import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { createServer } from 'node:net'
import * as runtime from '@uni/gateway-supervisor'
import { data, flow, instance, testGateway, until } from './helpers.mjs'

function fixture(t, instances = [instance()], options = {}) {
  const gateway = testGateway()
  const supervisor = runtime.createSupervisor({ gateway, instances, ...options })
  t.after(() => supervisor.close())
  return { gateway, supervisor }
}

test('two actual child processes preserve caller, delegated calls, events and submission receipts', async t => {
  const { gateway, supervisor } = fixture(t, [instance(), instance(flow)])
  await supervisor.boot()
  const pid = Number(await gateway.call('local', 'pid'))
  assert.notEqual(pid, process.pid)
  assert.equal(supervisor.inspect(data).pid, pid)
  assert.notEqual(pid, supervisor.inspect(flow).pid)
  assert.equal(await gateway.call('run', 'delegate'), 'unidataengine/alice/lab/trace/delegated')
  await assert.rejects(gateway.call('run', 'illegal'), { code: 'FORBIDDEN' })
  assert.equal(await gateway.call('local', 'receipt'), 'submit-1')
  await gateway.call('local', 'event')
  assert.deepEqual(gateway.events, [{ type: 'updated', taskId: 'job' }])
  await supervisor.stop(flow)
  assert.equal(await gateway.call('local', 'edit'), 'unidataengine/alice/lab/trace/edit')
  await supervisor.restart(data)
  assert.notEqual(supervisor.inspect(data).pid, pid)
  assert.equal(gateway.routes.size, 1)
  await supervisor.stop(data)
  assert.equal(gateway.routes.size, 0)
  assert.equal(supervisor.health().ok, true)
  assert(supervisor.list().every(row => !row.alive))
})

test('the controller never exposes the executable or reuses stale callbacks after revocation', async t => {
  const { gateway, supervisor } = fixture(t)
  await supervisor.start(data)
  await assert.rejects(supervisor.start('/not/approved.mjs'), { code: 'NOT_FOUND' })
  const controller = new AbortController()
  const pending = gateway.call('local', 'slow', controller)
  controller.abort()
  await assert.rejects(pending, { code: 'FORBIDDEN' })
  assert.equal(await gateway.call('local', 'next'), 'unidataengine/alice/lab/trace/next')
  assert.equal(supervisor.inspect(data).pending, 0)
})

test('live, ready and usable are separate even when a database, Lean and executor are absent', async t => {
  const secret = '/not/a/real/Union/path/private-token'
  const spec = instance(data, { database: secret, lean: secret, executor: secret })
  spec.capabilityMap = { 'demo.local.v1': ['library'] }
  const { gateway, supervisor } = fixture(t, [spec])
  await supervisor.start(data)
  const report = await supervisor.probe(data)
  assert.equal(report.alive, true)
  assert.equal(report.ready, true)
  assert.equal(report.status, 'degraded')
  for (const name of ['library', 'lean', 'executor']) {
    assert.equal(report.capabilities[name].available, false)
    assert(report.capabilities[name].recovery.length > 0)
  }
  await assert.rejects(gateway.call('local', 'private content'), { code: 'NOT_FOUND', path: 'capabilities.library' })
  assert.doesNotMatch(JSON.stringify([supervisor.logs(data), report, supervisor.health()]), /private|Union\/path/)
  assert.deepEqual(supervisor.health(), { ok: true, serviceId: 'unigateway' })
})

test('a remote HTTP 200 proves connectivity only and local process controls refuse it', async t => {
  const { supervisor } = fixture(t, [], {
    remote: [{ id: 'remote', url: 'https://demo.invalid', pid: process.pid }],
    probeRemote: async url => url === 'https://demo.invalid',
  })
  const row = await supervisor.probe('remote')
  assert.equal(row.connected, true)
  assert.equal(row.alive, null)
  assert.equal(row.ready, null)
  assert.equal(row.pid, undefined)
  await assert.rejects(supervisor.stop('remote'), { code: 'FORBIDDEN' })
  await assert.rejects(supervisor.restart('remote'), { code: 'FORBIDDEN' })
})

test('an occupied port leaves no registration and the manager reports the actual cause', async t => {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const { supervisor, gateway } = fixture(t, [instance(data, { port: server.address().port })])
  await assert.rejects(supervisor.start(data), { code: 'CONFLICT' })
  assert.equal(supervisor.inspect(data).lastError, 'EADDRINUSE')
  assert.equal(gateway.routes.size, 0)
})

test('a live process that never finishes loading times out and is reaped', async t => {
  const { supervisor, gateway } = fixture(t, [instance(data, { hang: true })], { readyTimeoutMs: 180 })
  const attempt = supervisor.start(data)
  await until(() => supervisor.inspect(data).alive)
  assert.equal(supervisor.inspect(data).ready, false)
  await assert.rejects(attempt, { code: 'TIMEOUT' })
  assert.equal(supervisor.inspect(data).alive, false)
  assert.equal(gateway.routes.size, 0)
})

test('a crashed request is not replayed, stale routes are withdrawn and a restart registers exactly once', async t => {
  const { supervisor, gateway } = fixture(t, [instance()], { restartLimit: 1, restartDelayMs: 30 })
  await supervisor.boot()
  const pid = supervisor.inspect(data).pid
  await assert.rejects(gateway.call('local', 'crash'), { code: 'INTERNAL' })
  assert.equal(gateway.routes.size, 0)
  await until(() => supervisor.inspect(data).ready)
  assert.notEqual(supervisor.inspect(data).pid, pid)
  assert.equal(supervisor.inspect(data).restarts, 1)
  assert.equal(gateway.routes.size, 1)
  await assert.rejects(gateway.call('local', 'crash'), { code: 'INTERNAL' })
  await until(() => supervisor.inspect(data).status === 'failed')
  assert.equal(gateway.routes.size, 0)
  assert(supervisor.logs(data).some(log => log.event === 'restart-limit'))
})

test('stopping a busy worker reports unfinished work and enforces a bounded shutdown', async t => {
  const { supervisor, gateway } = fixture(t, [instance()], { stopTimeoutMs: 80 })
  await supervisor.start(data)
  const pending = gateway.call('local', 'halt')
  const rejected = assert.rejects(pending, { code: 'TIMEOUT' })
  assert.equal(supervisor.inspect(data).pending, 1)
  const report = await supervisor.stop(data)
  await rejected
  assert.equal(report.forced, true)
  assert.equal(report.unfinished, 1)
  assert.equal(supervisor.inspect(data).alive, false)
  assert.equal(gateway.routes.size, 0)
})
