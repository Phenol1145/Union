// Plain JSON shared by installers, hosts and all three entry points.
export const lookup = {
  id: 'search.local.v1', ns: 'search', method: 'local', contractVersion: '1.0.0',
  provider: 'example.search', mode: 'sync', permissions: ['read'],
  entries: ['vscode', 'workflow', 'mcp'],
  input: {
    type: 'object', properties: {
      q: { type: 'string' }, limit: { type: 'integer' }, draft: { type: 'boolean' },
    }, required: ['q'],
  },
  output: {
    type: 'array', items: {
      type: 'object', properties: { score: { type: 'number' }, text: { type: 'string' } },
      required: ['score', 'text'],
    },
  },
}

export const fetchPage = {
  ...lookup, id: 'search.fetch.v1', method: 'fetch', provider: 'example.web',
  mode: 'task', permissions: ['network', 'execute'],
  input: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  output: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] },
}

export const runtime = {
  schemaVersion: 1, id: 'unidataengine', version: '1.2.3', kind: 'runtime',
  host: 'unidataengine', platforms: ['*'], dependencies: {}, conflicts: [], operations: [],
}
export const plugin = {
  ...runtime, id: 'example.search', kind: 'plugin', dependencies: { unidataengine: '^1.0.0' },
  conflicts: ['example.legacy'], operations: [lookup],
}
export const kernel = {
  ...runtime, id: 'example.web', kind: 'kernel', host: 'uniflowengine',
  platforms: ['linux-x64', 'darwin-arm64'], operations: [fetchPage],
}
export const frontend = {
  ...runtime, id: 'example.view', kind: 'frontend', host: 'unigateway',
  dependencies: { 'example.assets': '1.2.3' },
}
export const resource = { ...runtime, id: 'example.assets', kind: 'resource' }
export const packages = [frontend, plugin, kernel, resource, runtime]

// Mirrors the committed receipt and guarded write in manager/workflow.ts.
function stringFields(keys) {
  return Object.fromEntries(keys.map(key => [key, { type: 'string' }]))
}
const receipt = ['projectId', 'projectKey', 'flowId', 'operationId', 'inputVersion', 'targetVersion']
const write = [...receipt, 'title']
const committed = [...receipt, 'status', 'issueId', 'identifier']
export const workflowWrite = {
  ...lookup, ns: 'manager', method: 'workflowIssueCreate', id: 'manager.issueCreate.v1',
  provider: 'example.manager', permissions: ['write'],
  input: { type: 'object', properties: stringFields(write), required: write },
  output: {
    type: 'object', properties: { ...stringFields(committed), replayed: { type: 'boolean' } },
    required: [...committed, 'replayed'],
  },
}
