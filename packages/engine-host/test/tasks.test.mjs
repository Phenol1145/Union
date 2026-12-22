import assert from 'node:assert/strict'
import test from 'node:test'
import * as pkg from '@uni/engine-host'
import { manifest, data, testGateway } from './fixtures.mjs'

const job = manifest('test.job')
job.operations[0].mode = 'task'
const { createEngineHost } = pkg

test('unload withdraws the route first and waits for an accepted task before releasing resources', async () => {
  const gateway = testGateway()
  const host = createEngineHost({ id: data, gateway, approved: [job] })
  const gate = Promise.withResolvers()
  const entered = Promise.withResolvers()
  let disposed = false
  await host.start([{ manifest: job, setup(api) {
    api.onDispose(() => { disposed = true })
    return async (_op, _params, { signal }) => {
      entered.resolve()
      await gate.promise
      assert(!signal.aborted)
      return 'finished'
    }
  } }])
  const accepted = gateway.invoke(job.id)
  await entered.promise
  const closing = host.unload(job.id)
  await assert.rejects(gateway.invoke(job.id), { code: 'METHOD_NOT_FOUND' })
  assert(!disposed)
  gate.resolve()
  assert.equal(await accepted, 'finished')
  await closing
  assert(disposed)
  assert.deepEqual(host.list(), [])
  await host.stop()
})

test('an uncooperative task times out and stays isolated until its old fiber actually exits', async () => {
  const gateway = testGateway()
  const host = createEngineHost({ id: data, gateway, approved: [job], drainTimeoutMs: 20 })
  const gate = Promise.withResolvers()
  const entered = Promise.withResolvers()
  const disposed = Promise.withResolvers()
  const slow = { manifest: job, setup(api) {
    api.onDispose(() => disposed.resolve())
    return async (_op, _params, { signal }) => {
      entered.resolve(signal)
      await gate.promise
      return 'late'
    }
  } }
  await host.start([slow])
  const accepted = gateway.invoke(job.id)
  const signal = await entered.promise
  await assert.rejects(host.unload(job.id), { code: 'TIMEOUT' })
  assert.equal(signal.aborted, true)
  assert.equal(gateway.routes.size, 0)
  await assert.rejects(host.mount([slow]), { code: 'CONFLICT' })
  gate.resolve()
  await assert.rejects(accepted, { code: 'TIMEOUT' })
  await disposed.promise
  await new Promise(resolve => setImmediate(resolve))
  await host.mount([slow])
  await host.stop()
})
