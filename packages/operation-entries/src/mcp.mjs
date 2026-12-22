import { McpJsonRpcDispatcher, negotiateProtocolVersion, UniMcpPolicy } from '@uni/uni-mcp'
import { ContractError } from '@uni/platform-contracts'
import { createEntry } from './index.mjs'

function access(op) {
  if (op.permissions.includes('network') || op.permissions.includes('execute')) return 'execute'
  return op.permissions.includes('write') ? 'write' : 'read'
}

export function createMcpEntry({ policy: config, ...options }) {
  const policy = new UniMcpPolicy(config)
  const adapter = createEntry({
    ...options, entry: 'mcp',
    filter: op => /^[a-zA-Z0-9_.-]{1,128}$/.test(op.id) &&
      policy.evaluateTool({ name: op.id, namespace: op.ns, access: access(op) }).allowed,
  })
  let active = true
  const dispatcher = new McpJsonRpcDispatcher({
    initialize: params => ({
      protocolVersion: negotiateProtocolVersion(params.protocolVersion),
      capabilities: { tools: {} }, serverInfo: { name: 'UniMCP', version: '0.1.0' },
    }),
    ping: () => ({}),
    listTools: () => ({
      tools: active ? adapter.operations.map(op => ({
        name: op.id, description: op.ns + '.' + op.method + ' @ ' + op.contractVersion,
        inputSchema: op.input, annotations: { readOnlyHint: access(op) === 'read', openWorldHint: op.permissions.includes('network') },
      })) : [],
    }),
    async callTool(name, params) {
      try {
        const data = await adapter.invoke(name, params)
        return { content: [{ type: 'text', text: JSON.stringify(data) }] }
      } catch (error) {
        const data = error instanceof ContractError ? { code: error.code, path: error.path } : { code: 'INTERNAL' }
        return { isError: true, content: [{ type: 'text', text: JSON.stringify(data) }] }
      }
    },
    listResources: () => ({ resources: [] }),
    readResource: () => ({ contents: [] }),
  })
  return Object.freeze({ ...adapter, dispatcher, dispose() { active = false; adapter.dispose() } })
}
