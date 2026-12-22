import { setTimeout as wait } from 'node:timers/promises'
import { ContractError } from '@uni/platform-contracts'

export const data = 'unidataengine'
export const flow = 'uniflowengine'
export const engine = new URL('./engine.mjs', import.meta.url)

export function instance(id = data, options = {}) {
  const method = id === data ? 'local' : 'run'
  const name = 'demo.' + method
  const manifest = {
    schemaVersion: 1, id: name, version: '1.0.0', kind: 'plugin', host: id, dependencies: {},
    platforms: ['*'], conflicts: [],
    operations: [{
      id: name + '.v1', ns: 'demo', method, provider: name, contractVersion: '1.0.0',
      mode: 'sync', permissions: ['read'], entries: ['workflow'],
      input: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      output: { type: 'string' },
    }],
  }
  return { id, entry: engine, approved: [manifest], autoStart: true, options: { label: id, ...options } }
}

export async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await wait(15)
  }
  throw Error('Condition not observed within three seconds')
}

// The supervisor receives only a registration interface from the trusted deployment layer.
export function testGateway() {
  const routes = new Map()
  const events = []
  const gateway = {
    routes, events,
    register(manifest, handler) {
      if (routes.has(manifest.id)) throw new ContractError('CONFLICT', 'provider', 'duplicate')
      routes.set(manifest.id, { manifest, handler })
      return () => routes.delete(manifest.id)
    },
    async call(method, text, controller = new AbortController()) {
      const route = routes.get('demo.' + method)
      if (!route) throw new ContractError('METHOD_NOT_FOUND', 'method', 'offline')
      return route.handler(route.manifest.operations[0], { text }, {
        userId: 'alice', workspaceId: 'lab', taskId: 'job', traceId: 'trace',
        idempotencyKey: 'submit-1', signal: controller.signal,
        call: (request, permissions) => {
          if (request.ns !== 'demo' || permissions.join() !== 'read') throw Error('unsafe delegation')
          return gateway.call(request.method, request.params.text, controller)
        },
        publish: event => events.push(event),
      })
    },
  }
  return gateway
}
