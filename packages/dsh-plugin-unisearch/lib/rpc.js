import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:47290';
export const DEFAULT_TIMEOUT_MS = 30_000;

// These clients ship as standalone, zero-dependency DSH packages. Keep their
// transports in sync with scripts/dsh-plugin-matrix.test.mjs.
const ERROR_CODES = new Set([
  'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'METHOD_NOT_FOUND',
  'INVALID_PARAMS', 'CONFLICT', 'TIMEOUT', 'INTERNAL',
]);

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

/** Preserve the public qualified-name helper, including multi-part namespaces. */
export async function callGatewayRpc(qualified, params = {}, options = {}) {
  const dot = typeof qualified === 'string' ? qualified.lastIndexOf('.') : -1;
  if (dot < 1) throw new TypeError('Expected a qualified UniEngine method');
  return rpcCall(qualified.slice(0, dot), qualified.slice(dot + 1), params, options);
}

/** Native UniEngine POST /rpc. Never follow redirects with auth in the body. */
export async function rpcCall(ns, method, params = {}, options = {}) {
  if (!ns || !method || typeof ns !== 'string' || typeof method !== 'string') {
    throw new TypeError('Expected a UniEngine namespace and method');
  }
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new TypeError('Expected a UniEngine params object');
  }
  const config = options.config ?? {};
  const env = options.env ?? process.env;
  const baseUrl = resolveGatewayUrl(config, env);
  let target;
  try {
    target = new URL(baseUrl);
  } catch {
    throw new TypeError('Invalid UniEngine URL');
  }
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password ||
      target.search || target.hash) {
    throw new TypeError('Invalid UniEngine URL');
  }
  const token = resolveGatewayToken(config, env);
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : (Number.isFinite(config.timeoutMs) && config.timeoutMs > 0 ? config.timeoutMs : DEFAULT_TIMEOUT_MS);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const id = randomUUID();
  const headers = { 'Content-Type': 'application/json' };
  const request = { id, ns, method, params, client: 'dsh' };
  if (token) {
    headers.Authorization = 'Bearer ' + token;
    request.auth = { token };
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (options.signal?.aborted) cancel();
  else options.signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, timeoutMs);
  let response;
  let payload;
  try {
    response = await fetchImpl(baseUrl + '/rpc', {
      method: 'POST',
      headers,
      body: JSON.stringify(request),
      signal: controller.signal,
      redirect: 'error',
    });
    payload = JSON.parse(await response.text());
  } catch {
    // Transport errors and untrusted response text may contain credentials.
    if (options.signal?.aborted) throw new Error('UniEngine RPC aborted');
    if (controller.signal.aborted) throw new Error('UniEngine RPC timed out after ' + timeoutMs + 'ms');
    if (response) throw new Error('Invalid UniEngine response (HTTP ' + response.status + ')');
    throw new Error('UniEngine RPC transport failed');
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', cancel);
  }
  if (!response.ok || payload?.ok !== true || payload.error !== undefined) {
    const code = ERROR_CODES.has(payload?.error?.code) ? payload.error.code : 'RPC_ERROR';
    throw new Error('UniEngine RPC failed (HTTP ' + response.status + ', ' + code + ')');
  }
  if (payload.id !== id || payload.ns !== ns || payload.method !== method) {
    throw new Error('Mismatched UniEngine response');
  }
  return toLosslessJson(payload.result);
}
