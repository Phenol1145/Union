import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:47290';
export const DEFAULT_TIMEOUT_MS = 30_000;

let rpcRequestSeq = 0;

function trimNonEmpty(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function stripTrailingSlashes(url) {
  return url.replace(/\/+$/, '');
}

/**
 * Resolve the UniEngine Gateway base URL using the priority order:
 * 1. config.serverUrl
 * 2. env.UNI_SERVER_URL
 * 3. ~/.union/active-server.json (`url` or `serverUrl` field)
 * 4. http://127.0.0.1:47290
 *
 * @param {object} [config]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function resolveGatewayUrl(config = {}, env = process.env) {
  const fromConfig = trimNonEmpty(config?.serverUrl);
  if (fromConfig) return stripTrailingSlashes(fromConfig);

  const fromEnv = trimNonEmpty(env?.UNI_SERVER_URL);
  if (fromEnv) return stripTrailingSlashes(fromEnv);

  const stateDir = trimNonEmpty(env?.UNI_STATE_DIR) ?? join(homedir(), '.union');
  const activeServerPath = join(stateDir, 'active-server.json');
  try {
    const raw = readFileSync(activeServerPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      const fromFile = trimNonEmpty(parsed.url) ?? trimNonEmpty(parsed.serverUrl);
      if (fromFile) return stripTrailingSlashes(fromFile);
    }
  } catch {
    // Missing or unreadable active-server.json falls through to default.
  }

  return DEFAULT_GATEWAY_URL;
}

/**
 * Resolve the optional Bearer token using the priority order:
 * 1. config.token
 * 2. env.UNION_GATEWAY_TOKEN
 *
 * @param {object} [config]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | undefined}
 */
export function resolveGatewayToken(config = {}, env = process.env) {
  return trimNonEmpty(config?.token) ?? trimNonEmpty(env?.UNION_GATEWAY_TOKEN);
}

/**
 * Normalize a value to lossless JSON suitable for DSH tool canonical outputs.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
export function toLosslessJson(value) {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value));
}

/**
 * Invoke a JSON-RPC 2.0 method on UniEngine Gateway (`POST ${url}/rpc`).
 *
 * @param {string} method
 * @param {Record<string, unknown>} params
 * @param {object} [options]
 * @returns {Promise<unknown>}
 */
export async function callGatewayRpc(method, params = {}, options = {}) {
  const config = options.config ?? {};
  const env = options.env ?? process.env;
  const baseUrl = resolveGatewayUrl(config, env);
  const token = resolveGatewayToken(config, env);
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : (Number.isFinite(config.timeoutMs) && config.timeoutMs > 0 ? config.timeoutMs : DEFAULT_TIMEOUT_MS);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const id = ++rpcRequestSeq;
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(options.signal?.reason ?? new Error(`RPC "${method}" aborted`));
  };
  if (options.signal) {
    if (options.signal.aborted) {
      onExternalAbort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`UniEngine RPC "${method}" timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const headers = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const response = await fetchImpl(`${baseUrl}/rpc`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method,
        params,
      }),
      signal: controller.signal,
    });

    const text = await response.text();
    let payload;
    try {
      payload = text.length > 0 ? JSON.parse(text) : {};
    } catch {
      throw new Error(`UniEngine RPC "${method}" returned non-JSON response (HTTP ${response.status}): ${text.slice(0, 200)}`);
    }

    if (!response.ok) {
      const errMsg = payload?.error?.message || response.statusText || `HTTP ${response.status}`;
      throw new Error(`UniEngine RPC "${method}" failed (HTTP ${response.status}): ${errMsg}`);
    }

    if (payload && typeof payload === 'object' && payload.error) {
      const code = payload.error.code !== undefined ? ` [${payload.error.code}]` : '';
      const message = payload.error.message || 'Unknown JSON-RPC error';
      throw new Error(`UniEngine RPC "${method}" error${code}: ${message}`);
    }

    return toLosslessJson(payload?.result ?? null);
  } catch (error) {
    if (timedOut) {
      throw new Error(`UniEngine RPC "${method}" timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Convenience helper to invoke a namespaced UniEngine RPC method (`${ns}.${method}`).
 *
 * @param {string} ns
 * @param {string} method
 * @param {Record<string, unknown>} [params]
 * @param {object} [options]
 * @returns {Promise<unknown>}
 */
export function rpcCall(ns, method, params = {}, options = {}) {
  return callGatewayRpc(`${ns}.${method}`, params, options);
}
