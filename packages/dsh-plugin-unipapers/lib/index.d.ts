export interface UniPapersPluginConfig {
  serverUrl?: string;
  token?: string;
  timeoutMs?: number;
}

export declare const name: 'tool-unipapers';
export declare const inject: readonly ['tools'];

export declare function resolveGatewayUrl(config?: UniPapersPluginConfig, env?: NodeJS.ProcessEnv): string;
export declare function resolveGatewayToken(config?: UniPapersPluginConfig, env?: NodeJS.ProcessEnv): string | undefined;
export declare function callGatewayRpc(
  method: string,
  params?: Record<string, unknown>,
  options?: {
    config?: UniPapersPluginConfig;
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
    config?: UniPapersPluginConfig;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<unknown>;

export declare function createUniPapersTools(config?: UniPapersPluginConfig): unknown[];
export declare function apply(ctx: { tools: { register(def: unknown): () => void }; effect?: (fn: () => () => void, label?: string) => unknown }, config?: UniPapersPluginConfig): unknown;
