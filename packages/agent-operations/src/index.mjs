import { mountCommands, workflowNodes } from '@uni/operation-entries'
import { createMcpEntry } from '@uni/operation-entries/mcp'
import { flowManifest } from './manifests.mjs'
export * from './plugins.mjs'

export function mountAgents({ session, allow, supported, commands, policy }) {
  const options = { session, allow, supported, manifests:[flowManifest] }
  switch (session.entry) {
    case 'workflow': return workflowNodes(options)
    case 'vscode': return mountCommands({ ...options, commands })
    case 'mcp': return createMcpEntry({ ...options, policy })
    default: throw new TypeError('不支持此入口')
  }
}
