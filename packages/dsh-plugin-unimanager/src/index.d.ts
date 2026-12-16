export interface UniManagerPluginConfig {
  serverUrl?: string;
  token?: string;
  timeoutMs?: number;
}

export declare const name: 'tool-unimanager';
export declare const inject: readonly ['tools'];

export declare function resolveGatewayUrl(config?: UniManagerPluginConfig, env?: NodeJS.ProcessEnv): string;
export declare function resolveGatewayToken(config?: UniManagerPluginConfig, env?: NodeJS.ProcessEnv): string | undefined;
export declare function callGatewayRpc(
  method: string,
  params?: Record<string, unknown>,
  options?: {
    config?: UniManagerPluginConfig;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<unknown>;
export declare function rpcCall(
  ns: string,
  method: string,
  params?: Record<string, unknown>,
  options?: {
    config?: UniManagerPluginConfig;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<unknown>;

export declare function createUniManagerTools(config?: UniManagerPluginConfig): unknown[];
export declare function apply(ctx: { tools: { register(def: unknown): () => void }; effect?: (fn: () => () => void, label?: string) => unknown }, config?: UniManagerPluginConfig): unknown;
