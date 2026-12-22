import type { Adapter, Options } from './index.mjs'
import type { UniMcpPolicyConfig, McpJsonRpcDispatcher } from '@uni/uni-mcp'

export function createMcpEntry(options: Omit<Options, 'filter'> & {policy?: UniMcpPolicyConfig}):
  Adapter & { readonly dispatcher: McpJsonRpcDispatcher }
