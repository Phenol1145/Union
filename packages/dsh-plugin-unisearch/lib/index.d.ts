export interface UniSearchPluginConfig {
  serverUrl?: string;
  token?: string;
  timeoutMs?: number;
  agentSlotId?: string;
}

export declare const name: 'tool-unisearch';
export declare const inject: readonly ['tools'];

export declare function resolveGatewayUrl(config?: UniSearchPluginConfig, env?: NodeJS.ProcessEnv): string;
export declare function resolveGatewayToken(config?: UniSearchPluginConfig, env?: NodeJS.ProcessEnv): string | undefined;
export declare function callGatewayRpc(
  method: string,
  params?: Record<string, unknown>,
  options?: {
    config?: UniSearchPluginConfig;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<unknown>;

export declare function createUniSearchTools(config?: UniSearchPluginConfig): unknown[];
export declare function apply(ctx: { tools: { register(def: unknown): () => void }; effect?: (fn: () => () => void, label?: string) => unknown }, config?: UniSearchPluginConfig): unknown;
