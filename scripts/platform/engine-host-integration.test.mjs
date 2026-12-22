import assert from 'node:assert/strict'
import test from 'node:test'
import { createEngineHost } from '../../packages/engine-host/dist/index.js'
import { actor, data, flow, fixture, grant, request } from '../../packages/unigateway/test/fixture.mjs'

test('real gateway and both Cordis contexts preserve caller, delegation, event scope and trace', async t => {
  const from = flow.operations[0].id
  const to = data.operations[0].id
  const { gw, session, audit, key } = fixture(t, { delegations: { [from]: [to] } })
  const left = createEngineHost({ id: 'unidataengine', gateway: gw, approved: [data] })
  const right = createEngineHost({ id: 'uniflowengine', gateway: gw, approved: [flow] })
  t.after(async () => { await left.stop(); await right.stop() })
  const source = { manifest: data, setup() {
    return (_op, params, ctx) => {
      ctx.publish({ type: 'read' })
      return [ctx.userId, ctx.workspaceId, ctx.taskId, params.q].join('/')
    }
  } }
  await left.start([source])
  await right.start([{ manifest: flow, setup() {
    return (_op, params, ctx) => params.q === 'status' ? 'ready'
      : ctx.call({ ns: 'search', method: 'local', contractVersion: '1.0.0', params }, ['read'])
  } }])
  const messages = []
  session.subscribe(to, event => messages.push(event))
  const input = { ns: 'search', method: 'web', params: { q: 'text' }, traceId: 'correlation' }
  assert.equal(await session.call(input), 'a/work/task/text')
  assert.deepEqual(messages, [{ operationId: to, event: { type: 'read' } }])
  assert.deepEqual(audit.map(row => row.traceId), ['correlation', 'correlation'])
  gw.revoke(key)
  await assert.rejects(session.call(input), { code: 'FORBIDDEN' })
  grant(gw, actor, data)
  await left.stop()
  assert.deepEqual(gw.hosts(), ['uniflowengine'])
  assert.equal(await session.call({ ...input, params: { q: 'status' } }), 'ready')
  await assert.rejects(session.call(input), { code: 'METHOD_NOT_FOUND' })
  await left.start([source])
  await right.reload({ manifest: flow, setup: () => () => 'new' })
  assert.equal(await session.call(input), 'new')
  assert.equal(await session.call(request()), 'a/work/task/sensitive input')
  assert.equal(gw.operations().length, 2)
  assert.equal(messages.length, 1)
})

test('revocation during a Cordis call keeps the gateway denial code and suppresses late results', async t => {
  const { gw, session, key } = fixture(t)
  const host = createEngineHost({ id: 'unidataengine', gateway: gw, approved: [data] })
  const gate = Promise.withResolvers()
  const entered = Promise.withResolvers()
  await host.start([{ manifest: data, setup: () => async () => {
    entered.resolve()
    await gate.promise
    return 'late'
  } }])
  t.after(() => host.stop())
  const pending = session.call(request())
  await entered.promise
  gw.revoke(key)
  gate.resolve()
  await assert.rejects(pending, { code: 'FORBIDDEN' })
})
