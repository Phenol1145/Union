import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import * as pkg from '@uni/engine-host'
import { manifest, data, flow, base, reader, testGateway } from './fixtures.mjs'

const { createEngineHost } = pkg
const simple = manifest('test.hello')
const hello = { manifest: simple, setup: () => (_op, { name }) => 'hello ' + name }

test('independent Cordis hosts share only gateway operations across stop and restart', async () => {
  const gateway = testGateway()
  const other = manifest('test.flow', flow)
  const left = createEngineHost({ id: data, gateway, approved: [simple] })
  const right = createEngineHost({ id: flow, gateway, approved: [other] })
  await left.start([hello])
  await right.start([{ manifest: other, setup(api) {
    assert.equal(api.hostId, flow)
    assert.equal(api.gateway, undefined)
    assert.equal(api.context, undefined)
    assert.throws(() => api.service(simple.id), { code: 'FORBIDDEN' })
    return (_op, params, ctx) => params.name === 'local' ? 'running'
      : ctx.call({ ns: simple.id, method: 'read', contractVersion: '1.0.0', params }, ['read'])
  } }])
  assert.equal(await gateway.invoke(other.id), 'hello Ada')
  await left.stop()
  assert.equal(await gateway.invoke(other.id, { name: 'local' }), 'running')
  await assert.rejects(gateway.invoke(other.id), { code: 'METHOD_NOT_FOUND' })
  await left.start([hello])
  assert.equal(gateway.routes.size, 2)
  assert.equal(await gateway.invoke(other.id), 'hello Ada')
  await left.stop()
  await right.stop()
  assert.equal(gateway.routes.size, 0)
})

test('Cordis services mount in dependency order, reload with dependents and dispose in reverse', async () => {
  const gateway = testGateway()
  const host = createEngineHost({ id: data, gateway, approved: [base, reader] })
  const history = []
  const source = label => ({ manifest: base, setup(api) {
    history.push('+' + label)
    api.onDispose(() => history.push('-' + label))
    api.provide(name => label + ' ' + name)
  } })
  const consumer = { manifest: reader, setup(api) {
    history.push('+read')
    const format = api.service(base.id)
    api.onDispose(() => history.push('-read'))
    return (_op, { name }) => format(name)
  } }
  await host.start([consumer, source('A')])
  assert.deepEqual(history, ['+A', '+read'])
  assert.equal(await gateway.invoke(reader.id), 'A Ada')
  await assert.rejects(host.unload(base.id), { code: 'CONFLICT' })
  await host.reload(source('B'))
  assert.equal(await gateway.invoke(reader.id), 'B Ada')
  await host.stop()
  assert.deepEqual(history, ['+A', '+read', '-read', '-A', '+B', '+read', '-read', '-B'])
})

test('host approval is an immutable independent snapshot, never inferred from the plugin', async () => {
  const gateway = testGateway()
  const approved = structuredClone(simple)
  const host = createEngineHost({ id: data, gateway, approved: [approved] })
  approved.operations[0].permissions.push('network')
  let initialized = false
  await assert.rejects(host.start([{ manifest: approved, setup() { initialized = true } }]), { code: 'FORBIDDEN' })
  assert(!initialized)
  await host.start([hello])
  await assert.rejects(host.mount([hello]), { code: 'CONFLICT' })
  assert.equal(await gateway.invoke(simple.id), 'hello Ada')
  await host.stop()
})

for (const [reason, invalid, code] of [
  ['dependency missing', reader, 'CONFLICT'],
  ['host runtime version mismatch', manifest('test.bad', data, { unidataengine: '^2.0.0' }), 'CONFLICT'],
  ['wrong host', manifest('test.other', flow), 'FORBIDDEN'],
  ['unsupported kind', { ...simple, kind: 'frontend' }, 'FORBIDDEN'],
  ['unsupported platform', { ...simple, platforms: ['not-here'] }, 'CONFLICT'],
]) {
  test('rejects before running setup for ' + reason, async () => {
    const gateway = testGateway()
    let initialized = false
    const host = createEngineHost({ id: data, gateway, approved: [invalid] })
    await assert.rejects(host.start([{ manifest: invalid, setup() { initialized = true } }]), { code })
    assert(!initialized)
    assert.equal(gateway.routes.size, 0)
  })
}

test('failure during initialization releases prior services and event subscriptions for clean retry', async () => {
  const gateway = testGateway()
  const events = new EventEmitter()
  const host = createEngineHost({ id: data, gateway, approved: [base, reader] })
  const first = { manifest: base, setup(api) {
    const fn = () => {}
    events.on('change', fn)
    api.onDispose(() => events.off('change', fn))
    api.provide('sample')
  } }
  const broken = { manifest: reader, async setup(api) {
    const fn = () => {}
    events.on('change', fn)
    api.onDispose(() => events.off('change', fn))
    throw new Error('intentional failure')
  } }
  await assert.rejects(host.start([first, broken]), /intentional failure/)
  assert.equal(events.listenerCount('change'), 0)
  assert.equal(gateway.routes.size, 0)
  await host.start([first, { manifest: reader, setup: api => () => api.service(base.id) }])
  assert.equal(await gateway.invoke(reader.id), 'sample')
  await host.stop()
  assert.equal(events.listenerCount('change'), 0)
})

test('a second provider cannot replace a live registration or leak its failed setup', async () => {
  const gateway = testGateway()
  const first = createEngineHost({ id: data, gateway, approved: [simple] })
  const next = createEngineHost({ id: data, gateway, approved: [simple, base] })
  await first.start([hello])
  let cleaned = false
  await assert.rejects(next.start([{ manifest: base, setup(api) {
    api.onDispose(() => { cleaned = true })
  } }, { manifest: simple, setup: () => () => 'wrong' }]), { code: 'CONFLICT' })
  assert(cleaned)
  assert.deepEqual([...gateway.routes.keys()], [simple.id])
  assert.equal(await gateway.invoke(simple.id), 'hello Ada')
  await first.stop()
})

test('failed reload restores the previous provider and releases replacement hooks', async () => {
  const gateway = testGateway()
  const host = createEngineHost({ id: data, gateway, approved: [simple] })
  await host.start([hello])
  let cleaned = false
  await assert.rejects(host.reload({ manifest: simple, setup(api) {
    api.onDispose(() => { cleaned = true })
    throw Error('reject replacement')
  } }), /reject replacement/)
  assert(cleaned)
  assert.equal(await gateway.invoke(simple.id), 'hello Ada')
  await host.stop()
})

test('gateway registration rejects undeclared operations, bad inputs and results, and amplified delegation', async () => {
  const gateway = testGateway()
  const host = createEngineHost({ id: data, gateway, approved: [simple] })
  let called = 0
  let captured
  await host.start([{ manifest: simple, setup: () => async (op, params, ctx) => {
    called++
    captured = ctx
    assert.equal(ctx.secret, undefined)
    if (params.name === 'bad') return 42
    return ctx.call({ ns: 'test', method: 'send', params }, ['network'])
  } }])
  const { handle, pkg } = gateway.routes.get(simple.id)
  await assert.rejects(handle({ ...pkg.operations[0], method: 'other' }, {}, {}), { code: 'FORBIDDEN' })
  await assert.rejects(gateway.invoke(simple.id, { name: false }), { code: 'INVALID_PARAMS' })
  assert.equal(called, 0)
  await assert.rejects(gateway.invoke(simple.id, { name: 'bad' }), { code: 'INTERNAL' })
  await assert.rejects(gateway.invoke(simple.id, undefined, { secret: true }), { code: 'FORBIDDEN' })
  await assert.rejects(captured.call({ ns: 'test', method: 'send' }, ['read']), { code: 'FORBIDDEN' })
  await host.stop()
  await assert.rejects(handle(pkg.operations[0], { name: 'Ada' }, {}), { code: 'METHOD_NOT_FOUND' })
})

test('a retired component cannot ask its old API for a live dependency again', async () => {
  const gateway = testGateway()
  const host = createEngineHost({ id: data, gateway, approved: [base, reader] })
  let captured
  await host.start([
    { manifest: base, setup(api) { api.provide('test') } },
    { manifest: reader, setup(api) { captured = api; return () => api.service(base.id) } },
  ])
  assert.equal(captured.service(base.id), 'test')
  await host.unload(reader.id)
  assert.equal(captured.signal.aborted, true)
  assert.throws(() => captured.service(base.id), { code: 'FORBIDDEN' })
  await host.stop()
})

test('cleanup failure does not leave a dependency or sibling subscription running', async () => {
  const gateway = testGateway()
  const host = createEngineHost({ id: data, gateway, approved: [base, reader] })
  const cleaned = []
  await host.start([
    { manifest: base, setup(api) { api.onDispose(() => cleaned.push('base')) } },
    { manifest: reader, setup(api) {
      api.onDispose(() => cleaned.push('reader'))
      api.onDispose(() => { throw Error('cleanup failed') })
      return () => 'x'
    } },
  ])
  await assert.rejects(host.stop(), AggregateError)
  assert.deepEqual(cleaned, ['reader', 'base'])
  assert.equal(gateway.routes.size, 0)
})

test('reload validates and installs one immutable snapshot of the replacement manifest', async () => {
  const gateway = testGateway()
  const host = createEngineHost({ id: data, gateway, approved: [simple, base] })
  await host.start([hello])
  let reads = 0
  await host.reload({ get manifest() { return ++reads === 1 ? simple : base }, setup: () => () => 'fresh' })
  assert.equal(await gateway.invoke(simple.id), 'fresh')
  assert.deepEqual([...gateway.routes.keys()], [simple.id])
  await host.stop()
})
