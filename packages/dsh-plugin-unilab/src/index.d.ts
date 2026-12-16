export interface UniLabPluginConfig {
  serverUrl?: string;
  token?: string;
  timeoutMs?: number;
}

export declare const name: 'tool-unilab';
export declare const inject: readonly ['tools'];

export declare function resolveGatewayUrl(config?: UniLabPluginConfig, env?: NodeJS.ProcessEnv): string;
export declare function resolveGatewayToken(config?: UniLabPluginConfig, env?: NodeJS.ProcessEnv): string | undefined;
export declare function callGatewayRpc(
  method: string,
  params?: Record<string, unknown>,
  options?: {
    config?: UniLabPluginConfig;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<unknown>;

export declare function createUniLabTools(config?: UniLabPluginConfig): unknown[];
export declare function apply(ctx: { tools: { register(def: unknown): () => void }; effect?: (fn: () => () => void, label?: string) => unknown }, config?: UniLabPluginConfig): unknown;
