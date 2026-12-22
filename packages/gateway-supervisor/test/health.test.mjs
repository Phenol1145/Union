import assert from 'node:assert/strict'
import test from 'node:test'
import { createSupervisor } from '@uni/gateway-supervisor'
import { data, flow, instance, testGateway, until } from './helpers.mjs'

for (const issue of ['failProbe', 'freezeProbe']) {
  test('probe failure suspends stale routes and a successful retry restores exactly one provider — ' + issue, async t => {
    const gateway = testGateway()
    const spec = instance(data, { checks: { library: true }, [issue]: 2 })
    const sup = createSupervisor({ gateway, instances: [spec], probeTimeoutMs: 80 })
    t.after(() => sup.close())
    const initial = await sup.start(data)
    assert.equal(initial.capabilities.library.available, true)
    const failed = await sup.probe(data)
    assert.equal(failed.alive, true)
    assert.equal(failed.ready, false)
    assert.equal(failed.lastError, 'PROBE_FAILED')
    assert.equal(gateway.routes.size, 0)
    assert.doesNotMatch(JSON.stringify(sup.logs(data)), /private/)
    const restored = await sup.probe(data)
    assert.equal(restored.pid, initial.pid)
    assert.equal(restored.ready, true)
    assert.equal(gateway.routes.size, 1)
    await sup.probe(data)
    assert.equal(gateway.routes.size, 1)
  })
}

test('one failed auto-start never prevents another backend serving requests', async t => {
  const gateway = testGateway()
  const sup = createSupervisor({
    gateway, instances: [instance(), instance(flow, { failProbe: 1 })],
  })
  t.after(() => sup.close())
  const results = await sup.boot()
  assert.deepEqual(results.map(r => r.status), ['ready', 'failed'])
  assert.equal(await gateway.call('local', 'edit'), 'unidataengine/alice/lab/trace/edit')
  assert.equal(sup.health().ok, true)
})

test('unreported required capabilities and stale crash reports never grant availability', async t => {
  const gateway = testGateway()
  const spec = instance(data, { checks: { lean: true }, crashAfter: 100 })
  spec.capabilityMap = { 'demo.local.v1': ['executor'] }
  const sup = createSupervisor({ gateway, instances: [spec], restartLimit: 0 })
  t.after(() => sup.close())
  assert.equal((await sup.start(data)).status, 'degraded')
  await assert.rejects(gateway.call('local', 'blocked'), { code: 'NOT_FOUND', path: 'capabilities.executor' })
  await until(() => sup.inspect(data).status === 'failed')
  assert.deepEqual(sup.inspect(data).capabilities, {})
})

test('half-open configuration never exposes an unapproved entry, unknown check or arbitrary path', async () => {
  const gateway = testGateway()
  for (const diff of [
    { entry: './relative.js' }, { entry: null }, { id: 'uniengine' },
    { capabilityMap: { 'demo.local.v1': ['unknown'] } }, { capabilityMap: { 'unknown.id': ['library'] } },
    { approved: undefined },
  ]) {
    assert.throws(() => createSupervisor({ gateway, instances: [{ ...instance(), ...diff }] }),
      { code: 'INVALID_PARAMS' })
  }
})
