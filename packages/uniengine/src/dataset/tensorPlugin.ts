import type { EnginePlugin } from '@uni/engine-host'
import { ContractError, validateManifest } from '@uni/platform-contracts'
import type { TensorReference } from '@uni/unidataset'
import type { KernelDatasetStore } from './store.js'

const ns = 'abstract.tensor'
const text = { type: 'string' } as const
const integer = { type: 'integer' } as const
const target = { tensorId: text, elementId: text }

export const tensorManifest = validateManifest({
  schemaVersion: 1, id: ns, version: '1.0.0', host: 'unidataengine', kind: 'plugin',
  platforms: ['*'], dependencies: {}, conflicts: [],
  operations: ['resolve','live'].map(method => ({
    id: 'tensor.' + method + '.v1', ns, method, contractVersion: '1.0.0', provider: ns,
    permissions: ['read'], entries: ['vscode','mcp','workflow'], mode: 'sync',
    input: { type:'object', properties: method === 'resolve' ? { ...target, revision: integer } : target,
      required: method === 'resolve' ? ['tensorId','elementId','revision'] : ['tensorId','elementId'] },
    output: { type:'object', properties: { ...target, revision: integer, valueJson: text,
      format: { type:'object', properties:{ kind: text, language: text }, required:['kind'] } },
      required:['tensorId','elementId','revision','valueJson'] },
  })),
})

export type TensorAccess = TensorReference & {userId:string; workspaceId:string; taskId?:string}

export function createTensorPlugin(options: {
  store: KernelDatasetStore
  workspace: string
  authorize: (request: TensorAccess) => boolean
}): EnginePlugin {
  return {
    manifest: tensorManifest,
    setup: () => (operation, params, context) => {
      const { userId, workspaceId, taskId } = context
      const { tensorId, elementId } = params as TensorReference
      const revision = operation.method === 'live' ? 'live' : params.revision as number
      if ((revision !== 'live' && (!Number.isSafeInteger(revision) || revision < 1)) ||
          !tensorId.trim() || !elementId.trim()) {
        throw new ContractError('INVALID_PARAMS', 'element', '需要有效的元素标识和修订')
      }
      const ref = { tensorId, elementId, revision } as TensorReference
      const denied = new ContractError('FORBIDDEN','element','未获准读取该元素')
      if (workspaceId !== options.workspace || options.authorize({ ...ref,userId,workspaceId,taskId }) !== true) throw denied
      const result = options.store.tensors.resolve(ref)
      if (!result) throw new ContractError('NOT_FOUND','element','该修订中没有可用的元素')
      const { value, ...rest } = result
      if (revision === 'live' && options.authorize({ ...ref, revision: result.revision, userId,workspaceId,taskId }) !== true) throw denied
      return { ...rest, valueJson: JSON.stringify(value) }
    },
  }
}
