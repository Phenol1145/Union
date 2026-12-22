import assert from 'node:assert/strict'
import test from 'node:test'
import { createSupervisor } from '@uni/gateway-supervisor'

test('discovery refreshes only an approved remote connection, never a PID from the instance registry', async t => {
  let endpoint = 'http://127.0.0.1:47300'
  const calls = []
  const supervisor = createSupervisor({
    instances: [], remote: [{ id: 'other', url: 'auto' }],
    resolveServer: async () => ({ url: endpoint, source: 'active-server', meta: { pid: process.pid, token: 'private' } }),
    probeRemote: async url => {
      calls.push(url)
      return url === 'http://127.0.0.1:47300'
    },
  })
  t.after(() => supervisor.close())
  const connected = await supervisor.probe('other')
  assert.equal(connected.connected, true)
  endpoint = 'http://127.0.0.1:47301'
  const offline = await supervisor.probe('other')
  assert.equal(offline.connected, false)
  assert.deepEqual(calls, ['http://127.0.0.1:47300', 'http://127.0.0.1:47301'])
  assert.doesNotMatch(JSON.stringify([connected, offline, supervisor.logs('other')]), /pid|private|127\.0\.0/)
  await assert.rejects(supervisor.start('other'), { code: 'FORBIDDEN' })
})

test('remote instance credentials and non-HTTP discovery targets never reach the network probe', async t => {
  let contacted = false
  const supervisor = createSupervisor({
    remote: [{ id: 'external', url: 'auto' }],
    resolveServer: async () => ({ url: 'file:///private/tmp/demo' }),
    probeRemote: async () => { contacted = true; return true },
  })
  t.after(() => supervisor.close())
  assert.equal((await supervisor.probe('external')).connected, false)
  assert.equal(contacted, false)
  assert.throws(() => createSupervisor({ remote: [{id: 'bad', url: 'https://user:private@example.invalid'}] }),
    { code: 'INVALID_PARAMS' })
})
