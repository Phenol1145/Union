/**
 * @uni/uni-mcp - 只读 MCP Resources 目录
 *
 * 全部资源严格只读，且一律通过 `@uni/gateway-client` 从 UniEngine Gateway 获取。
 */
import type { GatewayRemoteClient } from '@uni/gateway-client';
import type { ToolNamespace } from './policy.js';

export interface UniMcpResourceDefinition {
  uri: string;
  name: string;
  namespace: ToolNamespace;
  description: string;
  mimeType: string;
  read: (client: GatewayRemoteClient) => Promise<unknown>;
}

export function createUnionResourceCatalog(): UniMcpResourceDefinition[] {
  return [
    {
      uri: 'union://vault/health',
      name: 'Union Vault & Gateway Health',
      namespace: 'vault',
      description: 'UniEngine Gateway 健康状态与当前挂载 Vault 元信息（根路径、名称、导图数量）。',
      mimeType: 'application/json',
      read: async (client) => {
        const health = await client.ping();
        let vault: unknown = null;
        try {
          vault = await client.vault.info();
        } catch {
          vault = null;
        }
        return { health, vault };
      },
    },
    {
      uri: 'union://vault/maps',
      name: 'Union Vault Maps',
      namespace: 'vault',
      description: '当前活跃 Vault 下的全部思维导图文件清单。',
      mimeType: 'application/json',
      read: async (client) => {
        const maps = await client.vault.list({});
        return { count: maps.length, maps };
      },
    },
    {
      uri: 'union://cards/decks',
      name: 'Union Cards Decks',
      namespace: 'cards',
      description: '当前 Vault 下全部间隔重复记忆卡牌组及实时到期计数。',
      mimeType: 'application/json',
      read: async (client) => {
        const decks = await client.cards.listDecks();
        return { count: decks.length, decks };
      },
    },
    {
      uri: 'union://ptc/health',
      name: 'Union PTC Runtime Health',
      namespace: 'ptc',
      description: 'UniEngine PTC 执行器（node / python / bash）可用性与安全超时边界。',
      mimeType: 'application/json',
      read: async (client) => {
        return await client.ptc.health();
      },
    },
    {
      uri: 'union://agents/telemetry',
      name: 'Union Agents Telemetry',
      namespace: 'agents',
      description: '当前 UniEngine 内部受控 Agent 会话的只读遥测概览。',
      mimeType: 'application/json',
      read: async (client) => {
        return await client.agents.getTelemetry({});
      },
    },
  ];
}
