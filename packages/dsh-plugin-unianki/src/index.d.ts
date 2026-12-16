export interface UniAnkiPluginConfig {
  serverUrl?: string;
  token?: string;
  timeoutMs?: number;
}

export declare const name: 'tool-unianki';
export declare const inject: readonly ['tools'];

export declare function resolveGatewayUrl(config?: UniAnkiPluginConfig, env?: NodeJS.ProcessEnv): string;
export declare function resolveGatewayToken(config?: UniAnkiPluginConfig, env?: NodeJS.ProcessEnv): string | undefined;
export declare function callGatewayRpc(
  method: string,
  params?: Record<string, unknown>,
  options?: {
    config?: UniAnkiPluginConfig;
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
    config?: UniAnkiPluginConfig;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<unknown>;

export declare function createUniAnkiTools(config?: UniAnkiPluginConfig): unknown[];
export declare function apply(ctx: { tools: { register(def: unknown): () => void }; effect?: (fn: () => () => void, label?: string) => unknown }, config?: UniAnkiPluginConfig): unknown;
