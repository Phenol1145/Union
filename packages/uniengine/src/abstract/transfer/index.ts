import type { EnginePlugin } from '@uni/engine-host'
import { validateManifest, type ValueSchema } from '@uni/platform-contracts'
import { Transfer, type TransferOptions } from './service.js'

export type { TransferOptions }
export { listTransferNodes } from './incoming.js'
const ns = 'forms.transfer'
const version = '1.0.0'
const route = (method: string, permissions: string[]) => ({ ns, method, contractVersion: version, permissions })
const reconcile = route('find', ['read'])
export const transferFlows = {
  ingest: { projectId: 'maps', execute: route('ingest', ['read', 'write']), reconcile },
  produce: { projectId: 'notes', execute: route('produce', ['read', 'write']), reconcile },
}
export const transferDelegations = {
  'flow.run.v1': ['forms.transfer.ingest', 'forms.transfer.produce'],
  'flow.reconcile.v1': ['forms.transfer.find'],
}

const s = { type: 'string' } as const
const object = (properties: Record<string, ValueSchema>, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required } as const)
const identity = { operationId: s }
const decision = { ...identity, inputRef: s }
const scope = { ...identity, projectId: s }
const execute = { ...scope, revision: s, inputRef: s }
const job = { ...execute, flowId: s }
const plan = object({ ...job, preview: s })
const status = { status: s }
const result = { ...status, resultRef: s, receiptId: s }
const outcome = object(result, ['status'])
const view = ['vscode', 'mcp'] as const
const worker = ['workflow'] as const
const actions = {
  prepareIngest: [object({ ...identity, id: s, revision: s, fields: { type: 'array', items: s } }), plan, ['read'], view],
  preview: [object({ ...identity, raw: s, nodeId: s, key: s, title: s, expectedRevision: s }), plan, ['read'], view],
  confirm: [object(decision), object(job), ['read', 'write'], view],
  cancel: [object(decision), object(status), ['read'], view],
  result: [object(identity), object({ ...result, reason: s, raw: s }, ['status']), ['read'], view],
  ingest: [object(execute), outcome, ['read', 'write'], worker],
  produce: [object(execute), outcome, ['read', 'write'], worker],
  find: [object(scope), outcome, ['read'], worker],
} as const
export const transferManifest = validateManifest({
  schemaVersion: 1, id: ns, version, kind: 'plugin', host: 'unidataengine',
  platforms: ['*'], dependencies: {}, conflicts: [],
  operations: Object.entries(actions).map(([method, [input, output, permissions, entries]]) => ({
    id: ns + '.' + method, provider: ns, ns, method, contractVersion: version,
    input, output, permissions, entries, mode: 'sync',
  })),
})

export function createTransferPlugin(options: TransferOptions): EnginePlugin {
  return {
    manifest: transferManifest,
    setup() {
      const transfer = new Transfer(options)
      return ({ method }, params, ctx) => transfer.invoke(method, params, ctx)
    },
  }
}
