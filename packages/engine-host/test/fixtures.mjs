import { ContractError } from '@uni/platform-contracts'

export const data = 'unidataengine'
export const flow = 'uniflowengine'

export function manifest(id, host = data, dependencies = {}) {
  return {
    schemaVersion: 1, id, host, version: '1.0.0', kind: 'plugin',
    platforms: ['*'], conflicts: [], dependencies,
    operations: [{
      id: id + '.read.v1', ns: id, method: 'read', contractVersion: '1.0.0',
      mode: 'sync', provider: id, permissions: ['read'], entries: ['vscode'],
      input: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      output: { type: 'string' },
    }],
  }
}

export const base = { ...manifest('test.base'), operations: [] }
export const reader = manifest('test.reader', data, { 'test.base': '^1.0.0' })

// Test transport with a real registration table. No authentication, so keep it private to the tests.
export function testGateway() {
  const routes = new Map()
  return {
    routes,
    register(pkg, handle) {
      if (routes.has(pkg.id)) throw new ContractError('CONFLICT', 'provider', 'duplicate')
      routes.set(pkg.id, { pkg, handle })
      return () => { routes.delete(pkg.id) }
    },
    async invoke(id, params = { name: 'Ada' }, context = {}) {
      const route = routes.get(id)
      if (!route) throw new ContractError('METHOD_NOT_FOUND', 'method', 'unavailable')
      return route.handle(route.pkg.operations[0], params, {
        traceId: 'trace', userId: 'user', signal: new AbortController().signal,
        call: request => this.invoke(request.ns, request.params),
        publish: () => {}, ...context,
      })
    },
  }
}
