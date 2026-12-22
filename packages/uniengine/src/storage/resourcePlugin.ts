import type { EnginePlugin } from '@uni/engine-host'
import { ContractError, validateManifest, type ValueSchema } from '@uni/platform-contracts'
import type { ResourceIndex } from './resourceIndex.js'

const ns = 'storage.resources'
const text = { type: 'string' } as const
const bool = { type: 'boolean' } as const
const array = (items: ValueSchema) => ({ type: 'array', items } as const)
const object = (properties: Record<string, ValueSchema>, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required } as const)
const choice = { id: text, revision: text }
const hit = { ...choice, title: text, kind: text, status: text, digest: text }
const reference = object({
  v: { type: 'integer' }, kind: text, target: object({ workspace: text, ...choice }),
  selection: object({ kind: text, rows: array(text), columns: array(text) }),
})

const routes = {
  search: [object({ query: text }), array(object(hit)), 'read'],
  snapshot: [object(choice), object({ ...hit, original: text, source: text, body: text,
    description: text, capturedAt: { type: 'integer' } }), 'read'],
  select: [object({ ...choice, fields: array(text) }), object({
    reference, values: array(object({ field: text, type: text, value: text })),
  }), 'read'],
  refresh: [object(choice), object({ available: bool, reason: text }), 'read'],
  receipt: [object({ key: text }), object(hit), 'read'],
  ingestWeb: [object({ url: text, html: text, expectedRevision: text }, ['url', 'html']), object(hit), 'write'],
  storeText: [object({ key: text, title: text, body: text, expectedRevision: text }), object(hit), 'write'],
  rebuild: [object({}), object({ rebuilt: bool }), 'local-admin'],
} as const

export const storageManifest = validateManifest({
  schemaVersion: 1, id: ns, version: '1.0.0', kind: 'plugin', host: 'unidataengine',
  platforms: ['*'], dependencies: {}, conflicts: [],
  operations: Object.entries(routes).map(([method, [input, output, permission]]) => ({
    id: ns + '.' + method, ns, method, contractVersion: '1.0.0', provider: ns,
    input, output, mode: 'sync', permissions: [permission],
    entries: permission === 'local-admin' ? ['local-admin'] : ['workflow', 'vscode', 'mcp'],
  })),
})

/** File paths and TableDB import stay in the trusted local adapter. The host validates every wire object. */
export function createStoragePlugin(index: ResourceIndex): EnginePlugin {
  return {
    manifest: storageManifest,
    setup: () => (operation, params, context) => {
      const method = operation.method as keyof typeof routes
      if (!Object.hasOwn(routes, method)) throw new ContractError('METHOD_NOT_FOUND', 'method', '未知资源操作')
      try {
        return index[method](context, params as never)
      } catch (error) {
        if (error instanceof ContractError) throw error
        throw new ContractError('INTERNAL', 'resource', '资源操作未完成')
      }
    },
  }
}
