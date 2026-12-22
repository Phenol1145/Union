import assert from 'node:assert/strict'
import test from 'node:test'
import { createSupervisor } from '@uni/gateway-supervisor'
import { data, instance, testGateway } from './helpers.mjs'

async function fixture(t, candidate, options = {}) {
  const gateway = testGateway()
  const supervisor = createSupervisor({ gateway, instances: [instance()], ...options })
  t.after(() => supervisor.close())
  await supervisor.boot()
  const context = { plan: { id: 'plan' }, slots: [{ id: data, directory: '/verified/slot' }], previous: [] }
  const hooks = supervisor.updates({ resolveSlots(ctx) {
    assert.equal(ctx.slots[0].id, data)
    return [candidate]
  } })
  return { gateway, supervisor, context, hooks }
}

test('the update drains an accepted call, validates the new process off-route, then switches', async t => {
  const { gateway, supervisor, context, hooks } = await fixture(t, instance(data, { label: 'new' }))
  const started = gateway.call('local', 'slow')
  assert.deepEqual(await hooks.prepare(context), { drained: true })
  assert.equal(await started, 'unidataengine/alice/lab/trace/slow')
  await assert.rejects(supervisor.start(data), { code: 'CONFLICT' })
  assert.equal(gateway.routes.size, 0)
  assert.deepEqual(await hooks.probe(context), { ready: true, capabilities: true })
  assert.equal(gateway.routes.size, 0)
  await hooks.switch(context)
  assert.equal(await gateway.call('local', 'test'), 'new/alice/lab/trace/test')
  assert.equal(gateway.routes.size, 1)
})

test('a candidate with a broken capability cannot switch, rollback restarts the old entry', async t => {
  const broken = instance(data, { checks: { library: false } })
  const { gateway, context, hooks } = await fixture(t, broken)
  await hooks.prepare(context)
  assert.deepEqual(await hooks.probe(context), { ready: true, capabilities: false })
  await assert.rejects(hooks.switch(context), { code: 'CONFLICT' })
  await hooks.stopCandidate(context)
  await hooks.rollback({ ...context, error: Error('probe failed') })
  assert.equal(await gateway.call('local', 'test'), 'unidataengine/alice/lab/trace/test')
  assert.equal(gateway.routes.size, 1)
})

test('a busy update times out without killing the original worker or replaying a write', async t => {
  const { gateway, supervisor, context, hooks } = await fixture(t, instance(), { stopTimeoutMs: 70 })
  const initial = supervisor.inspect(data).pid
  const accepted = gateway.call('local', 'slow')
  await assert.rejects(hooks.prepare(context), { code: 'TIMEOUT' })
  await hooks.rollback({ ...context, error: Error('busy') })
  assert.equal(supervisor.inspect(data).pid, initial)
  assert.equal(await accepted, 'unidataengine/alice/lab/trace/slow')
  assert.equal(await gateway.call('local', 'next'), 'unidataengine/alice/lab/trace/next')
})

test('late rollback after route switch withdraws the candidate before restoring old registrations', async t => {
  const { gateway, context, hooks } = await fixture(t, instance(data, { label: 'new' }))
  await hooks.prepare(context)
  await hooks.probe(context)
  await hooks.switch(context)
  await hooks.stopCandidate(context)
  assert.equal(gateway.routes.size, 0)
  await hooks.rollback({ ...context, error: Error('journal failed') })
  assert.equal(await gateway.call('local', 'test'), 'unidataengine/alice/lab/trace/test')
})

test('a missing optional Lean toolchain can degrade an installation without disabling local reads',async t=>{
  const candidate={...instance(data,{checks:{library:true,lean:false}}), optionalCapabilities:['lean']}
  const {supervisor,context,hooks,gateway}=await fixture(t,candidate)
  await hooks.prepare(context)
  assert.deepEqual(await hooks.probe(context),{ready:true,capabilities:true})
  await hooks.switch(context)
  assert.equal(supervisor.inspect(data).status,'degraded')
  assert.equal(supervisor.inspect(data).capabilities.lean.available,false)
  assert.equal(await gateway.call('local','test'),'unidataengine/alice/lab/trace/test')
})
