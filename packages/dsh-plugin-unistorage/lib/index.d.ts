export interface UniStoragePluginConfig {
  serverUrl?: string;
  token?: string;
  timeoutMs?: number;
}

export declare const name: 'tool-unistorage';
export declare const inject: readonly ['tools'];

export declare function resolveGatewayUrl(config?: UniStoragePluginConfig, env?: NodeJS.ProcessEnv): string;
export declare function resolveGatewayToken(config?: UniStoragePluginConfig, env?: NodeJS.ProcessEnv): string | undefined;
export declare function callGatewayRpc(
  method: string,
  params?: Record<string, unknown>,
  options?: {
    config?: UniStoragePluginConfig;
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
    config?: UniStoragePluginConfig;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<unknown>;

export declare function createUniStorageTools(config?: UniStoragePluginConfig): unknown[];
export declare function apply(ctx: { tools: { register(def: unknown): () => void }; effect?: (fn: () => () => void, label?: string) => unknown }, config?: UniStoragePluginConfig): unknown;
