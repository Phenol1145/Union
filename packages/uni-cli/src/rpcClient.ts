/**
 * UniEngine Gateway 运行态 HTTP / RPC 客户端与纯文本表格格式化工具
 *
 * 用于 `ue health` / `ue sync` / `ue cypher` / `ue sql` / `ue rpc` / `ue meta` 等直连命令：
 * - 自动从 `~/.union/active-server.json` 解析 `serverUrl` 与 `token`
 * - 支持 `--url` / `--token` 覆盖
 * - 同时携带 `Authorization: Bearer <token>` 请求头与 `auth.token` 线协议字段
 */
import * as fs from 'node:fs/promises';
import type { ServerRegistry } from './registry.js';

export interface ConnectionTarget {
  serverUrl: string;
  token?: string;
  source: 'flag' | 'registry' | 'active-file';
}

export interface HealthCheckResponse {
  status: number;
  ok: boolean;
  latencyMs: number;
  data: Record<string, unknown>;
}

export interface GatewayRpcResponse<T = unknown> {
  id: string;
  ns: string;
  method: string;
  ok: boolean;
  result?: T;
  error?: {
    code?: string;
    message?: string;
    details?: unknown;
  };
  durationMs?: number;
}

/** 归一化服务端基址：0.0.0.0 -> 127.0.0.1，去末尾斜杠 */
export function normalizeServerUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname === '0.0.0.0') {
      parsed.hostname = '127.0.0.1';
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return trimmed;
  }
}

async function readActiveFileDirect(activeFilePath: string): Promise<{ serverUrl?: string; token?: string } | null> {
  try {
    const raw = await fs.readFile(activeFilePath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const serverUrl = typeof parsed.serverUrl === 'string' && parsed.serverUrl.trim() ? parsed.serverUrl.trim() : undefined;
    const token = typeof parsed.token === 'string' && parsed.token.length > 0 ? parsed.token : undefined;
    if (!serverUrl) return null;
    return { serverUrl, token };
  } catch {
    return null;
  }
}

/**
 * 解析目标连接信息：
 * 1. 若显式传入 `--url`，直接使用之（`--token` 优先；未传 `--token` 时若同源活跃实例有 token 则回落）
 * 2. 否则先查 `registry.getActiveInstance()`
 * 3. 若注册表自愈未命中，兜底直接读取 `~/.union/active-server.json`
 */
export async function resolveConnectionTarget(
  registry: ServerRegistry,
  overrides: { url?: string; token?: string } = {}
): Promise<ConnectionTarget | null> {
  if (overrides.url) {
    return {
      serverUrl: normalizeServerUrl(overrides.url),
      ...(overrides.token ? { token: overrides.token } : {}),
      source: 'flag',
    };
  }

  const active = await registry.getActiveInstance();
  if (active) {
    const token = overrides.token ?? active.token;
    return {
      serverUrl: normalizeServerUrl(active.serverUrl),
      ...(token ? { token } : {}),
      source: 'registry',
    };
  }

  const direct = await readActiveFileDirect(registry.activeFilePath);
  if (direct?.serverUrl) {
    const token = overrides.token ?? direct.token;
    return {
      serverUrl: normalizeServerUrl(direct.serverUrl),
      ...(token ? { token } : {}),
      source: 'active-file',
    };
  }

  return null;
}

/** 请求 GET /health 并记录往返耗时（ms） */
export async function fetchHealth(
  serverUrl: string,
  token?: string,
  timeoutMs = 5_000
): Promise<HealthCheckResponse> {
  const url = `${normalizeServerUrl(serverUrl)}/health`;
  const headers: Record<string, string> = {};
  if (token) headers['authorization'] = `Bearer ${token}`;

  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
    const latencyMs = Math.max(0, Math.round(performance.now() - started));
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      } else {
        data = { raw: parsed };
      }
    } catch {
      data = { raw: text };
    }
    const ok = res.ok && data.ok !== false;
    return { status: res.status, ok, latencyMs, data };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 调用 Gateway POST /rpc：
 * 同时通过 Authorization: Bearer 头与请求体 auth.token 传递令牌，兼容网关双层校验。
 */
export async function callGatewayRpc<T = unknown>(
  serverUrl: string,
  ns: string,
  method: string,
  params: Record<string, unknown> = {},
  token?: string,
  timeoutMs = 30_000
): Promise<{ result: T; durationMs?: number; raw: GatewayRpcResponse<T> }> {
  const url = `${normalizeServerUrl(serverUrl)}/rpc`;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers['authorization'] = `Bearer ${token}`;

  const payload: Record<string, unknown> = {
    id: `ue_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    ns,
    method,
    params,
    client: 'uni-cli',
    ts: Date.now(),
  };
  if (token) {
    payload.auth = { token };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await res.text();
    let body: GatewayRpcResponse<T>;
    try {
      body = JSON.parse(text) as GatewayRpcResponse<T>;
    } catch {
      throw new Error(`HTTP ${res.status}: 非 JSON 响应 (${text.slice(0, 200)})`);
    }
    if (!res.ok || body.ok === false) {
      const code = body.error?.code ?? `HTTP_${res.status}`;
      const message = body.error?.message ?? `RPC ${ns}.${method} 失败 (HTTP ${res.status})`;
      throw new Error(`[${code}] ${message}`);
    }
    return {
      result: body.result as T,
      durationMs: body.durationMs,
      raw: body,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** 单元格值格式化为单行紧凑文本 */
function formatCellValue(value: unknown, maxLen = 48): string {
  let str: string;
  if (value === null || value === undefined) {
    str = '';
  } else if (typeof value === 'string') {
    str = value.replace(/[\r\n]+/g, ' ');
  } else if (typeof value === 'number' || typeof value === 'boolean') {
    str = String(value);
  } else {
    try {
      str = JSON.stringify(value);
    } catch {
      str = String(value);
    }
  }
  if (str.length > maxLen) {
    return `${str.slice(0, Math.max(0, maxLen - 3))}...`;
  }
  return str;
}

/** 将查询结果行渲染为纯文本 ASCII 对齐表格 */
export function formatAsciiTable(rows: unknown[]): string {
  if (rows.length === 0) {
    return '(0 rows)';
  }

  const normalizedRows: Record<string, unknown>[] = rows.map((row) => {
    if (row !== null && typeof row === 'object' && !Array.isArray(row)) {
      return row as Record<string, unknown>;
    }
    return { value: row };
  });

  const columns: string[] = [];
  const seen = new Set<string>();
  for (const row of normalizedRows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
  }
  if (columns.length === 0) {
    return `(${rows.length} rows)`;
  }

  const cellMatrix = normalizedRows.map((row) => columns.map((col) => formatCellValue(row[col])));
  const widths = columns.map((col, idx) =>
    Math.max(col.length, ...cellMatrix.map((r) => r[idx]!.length))
  );

  const renderRow = (cells: string[]): string =>
    cells.map((c, idx) => (idx === cells.length - 1 ? c : c.padEnd(widths[idx]!))).join('  ').trimEnd();

  const lines = [
    renderRow(columns),
    widths.map((w) => '-'.repeat(w)).join('  '),
    ...cellMatrix.map(renderRow),
    `(${rows.length} ${rows.length === 1 ? 'row' : 'rows'})`,
  ];
  return lines.join('\n');
}
