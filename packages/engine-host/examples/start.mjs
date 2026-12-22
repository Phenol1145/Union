// A local readiness probe. Production callers use the separately deployed UniGateway.
import { createEngineHost } from '@uni/engine-host'
import { GrantStore } from '@uni/platform-contracts'
import { greeting } from './hello/dist/index.js'

const id = process.argv[2]
if (!['unidataengine', 'uniflowengine'].includes(id)) throw Error('Expected unidataengine or uniflowengine')

// This policy belongs to the operator. A proposed change in the plugin cannot grant itself new access.
const name = 'hello.' + id
const approved = [{
  schemaVersion: 1, id: name, host: id, version: '1.0.0', kind: 'plugin',
  platforms: ['*'], conflicts: [], dependencies: {},
  operations: [{
    id: name + '.greet.v1', provider: name, ns: name, method: 'greet', contractVersion: '1.0.0',
    input: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    output: { type: 'string' }, permissions: ['read'], entries: ['workflow'], mode: 'sync',
  }],
}]

const routes = new Map()
const gateway = {
  register(manifest, handle) {
    if (routes.has(manifest.id)) throw Error('duplicate provider')
    routes.set(manifest.id, { manifest, handle })
    return () => routes.delete(manifest.id)
  },
}
const host = createEngineHost({ id, gateway, approved })
await host.start([greeting(id)])
try {
  const store = new GrantStore()
  store.grant({ id: 'probe', userId: 'probe', operationId: name + '.greet.v1', permissions: ['read'] })
  const { manifest, handle } = routes.get(name)
  const request = { ns: name, method: 'greet', params: { name: 'Ada' } }
  const { operation, params } = store.prepare(manifest.operations, request, { userId: 'probe', entry: 'workflow' })
  const deny = () => { throw Error('No other capabilities in the local probe') }
  const result = await handle(operation, params, {
    userId: 'probe', traceId: 'startup', signal: new AbortController().signal, call: deny, publish: deny,
  })
  if (process.argv.includes('--once')) {
    console.log(JSON.stringify({ host: id, result }))
  } else {
    await new Promise(resolve => {
      const keepAlive = setInterval(() => {}, 60_000)
      const stop = () => {
        clearInterval(keepAlive)
        resolve()
      }
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
      console.log(JSON.stringify({ host: id, result }))
    })
  }
} finally {
  await host.stop()
}
