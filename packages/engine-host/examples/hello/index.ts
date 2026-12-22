import type { EngineId, EnginePlugin } from '@uni/engine-host'

/** No runtime dependency on the host, Cordis, a particular engine or VS Code. */
export function greeting(host: EngineId): EnginePlugin {
  const id = 'hello.' + host
  return {
    manifest: {
      schemaVersion: 1, version: '1.0.0', kind: 'plugin', id, host,
      platforms: ['*'], conflicts: [], dependencies: {},
      operations: [{
        id: id + '.greet.v1', provider: id, ns: id, method: 'greet', contractVersion: '1.0.0',
        input: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
        output: { type: 'string' }, permissions: ['read'], entries: ['workflow'], mode: 'sync',
      }],
    },
    setup(api) {
      return (_op, params) => api.hostId + ' says hello to ' + params.name
    },
  }
}
