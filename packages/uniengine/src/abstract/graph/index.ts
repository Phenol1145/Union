import type { EnginePlugin } from '@uni/engine-host'
import { ContractError, validateManifest, type ValueSchema } from '@uni/platform-contracts'
import { GraphService, type GraphOptions, type GraphActor } from './service.js'

export type { GraphOptions, GraphActor }
const ns = 'abstract.graph'
const text = { type: 'string' } as const
const integer = { type: 'integer' } as const
const bool = { type: 'boolean' } as const
const array = (items: ValueSchema) => ({ type: 'array', items } as const)
const object = (properties: Record<string, ValueSchema>, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required } as const)
const choice = { id: text, revision: text }
const pin = object({ workspace: text, ...choice })
const ref = object({ v: integer, kind: text, target: pin, selection: object({ kind: text }) })
const result = { pin, verified: bool }
const content = { ...result, contentJson: text }
const cell = { tensorId: text, elementId: text, revision: integer }
const operations = {
  read: [object(choice), object(content), ['read']],
  uses: [object(choice), array(object({ owner: pin, occurrenceId: text, order: integer,
    role: text, pathJson: text, relation: text })), ['read']],
  instances: [object({ typeId: text }), array(object({ ...result, schema: pin })), ['read']],
  compose: [object({ ...choice, expectedHead: text, contentJson: text, dependencies: array(pin) },
    ['id', 'revision', 'expectedHead', 'contentJson']), object(result), ['read', 'write']],
  ingest: [object({ ...choice, fields: array(text) }),
    object({ pin, fields: array(object({ field: text, ref, value: text })) }), ['read', 'write']],
  followCell: [object(cell, ['tensorId', 'elementId']), object({ ...cell, ...content }), ['read']],
  verifyTorsion: [object({ ...choice, crystal: pin }), object({
    status: text, diagnostics: array(object({ code: text, path: array(text) })), inputDigest: text,
  }, ['status', 'diagnostics']), ['read', 'write']],
} as const

export const graphManifest = validateManifest({
  schemaVersion: 1, id: ns, version: '1.0.0', kind: 'plugin', host: 'unidataengine',
  platforms: ['*'], dependencies: {}, conflicts: [],
  operations: Object.entries(operations).map(([method, [input, output, permissions]]) => ({
    id: ns + '.' + method, ns, method, contractVersion: '1.0.0', provider: ns, mode: 'sync',
    input, output, permissions, entries: ['workflow', 'vscode', 'mcp'],
  })),
})

export function createGraphPlugin(options: GraphOptions): EnginePlugin {
  return {
    manifest: graphManifest,
    setup() {
      const graph = new GraphService(options)
      return (op, params, context) => {
        if (!Object.hasOwn(operations, op.method)) throw new ContractError('METHOD_NOT_FOUND', 'method', '未知图操作')
        return graph[op.method as keyof typeof operations](context, params as never)
      }
    },
  }
}

export function graphEditorScope(options: GraphOptions, actor: GraphActor) {
  return new GraphService(options).editorScope(actor)
}
