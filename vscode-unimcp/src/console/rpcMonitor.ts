import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DEFAULT_UNIENGINE_SERVER_URL,
  defaultWsFactory,
  loadActiveServerMeta,
  normalizeServerUrl,
  resolveActiveServer,
  resolveDiscoveryStateDir,
  type ActiveServerMetaLike,
  type DiscoveryOptions,
  type RawWsChannel,
  type WsFactory,
} from '@uni/gateway-client';
import { resolveConfiguredServerUrl } from '../mcp/agentGateway';

export interface RpcMonitorEvent {
  id: string;
  ts: number;
  type: string;
  ns: string;
  method: string;
  client: string;
  ok: boolean;
  durationMs?: number;
  error?: string;
  summary: string;
  raw?: unknown;
}

export interface RpcMonitorStats {
  connected: boolean;
  paused: boolean;
  serverUrl: string;
  wsUrl: string;
  totalEvents: number;
  rpcCount: number;
  errorCount: number;
  eventsPerMin: number;
  byNamespace: Record<string, number>;
  bufferSize: number;
  maxBufferSize: number;
  lastEventTs?: number;
  lastError?: string;
}

export interface RpcEventFilter {
  ns?: string;
  status?: 'all' | 'ok' | 'err';
  keyword?: string;
}

export type RpcChartGroupBy = 'total' | 'ns' | 'client' | 'method' | 'status' | 'type';
export type RpcCumulativeGroupBy = 'ns' | 'client' | 'method' | 'type' | 'status';
export type RpcChartWindowSec = 60 | 120 | 300;

export interface RpcTimeBucket {
  secTs: number;
  total: number;
  status: Record<string, number>;
  ns: Record<string, number>;
  client: Record<string, number>;
  method: Record<string, number>;
  type: Record<string, number>;
}

export interface FrequencySeriesOptions {
  windowSec: RpcChartWindowSec;
  groupBy: RpcChartGroupBy;
  topN?: number;
}

export interface FrequencySeriesLine {
  key: string;
  label: string;
  values: number[];
  total: number;
  peak: number;
  current: number;
}

export interface FrequencySeriesResult {
  timestamps: number[];
  series: FrequencySeriesLine[];
  maxY: number;
  totalInWindow: number;
  avgPerSec: number;
}

export interface RpcCumulativeCounter {
  key: string;
  label: string;
  totalCount: number;
  errorCount: number;
  totalDurationMs: number;
  durationSamples: number;
  lastSeenTs: number;
}

export interface RpcCumulativeStatRow {
  key: string;
  label: string;
  totalCount: number;
  errorCount: number;
  totalDurationMs: number;
  avgDurationMs: number;
  lastSeenTs: number;
  recentRatePerSec: number;
  sharePct: number;
}

export interface RpcChartSnapshot {
  nowMs: number;
  windowSec: RpcChartWindowSec;
  chartGroupBy: RpcChartGroupBy;
  cumGroupBy: RpcCumulativeGroupBy;
  series: FrequencySeriesResult;
  cumulative: RpcCumulativeStatRow[];
  currentRatePerSec: number;
  peakRatePerSec: number;
  totalCumulative: number;
  errorCount: number;
}

export interface ServerTailLogsResult {
  ok: boolean;
  logFile: string;
  lines: string[];
  totalLinesRead: number;
  truncated: boolean;
  error?: string;
}

export interface GatewayRpcCallResult {
  ok: boolean;
  durationMs: number;
  status: number;
  serverUrl: string;
  result?: unknown;
  error?: string;
}

export interface GatewayHealthSnapshot {
  ok: boolean;
  online: boolean;
  serverUrl: string;
  port?: number;
  status: number;
  service?: string;
  version?: string;
  vaultName?: string;
  vaultRoot?: string;
  methodsCount: number;
  methods?: string[];
  ts: number;
  error?: string;
}

export interface ResolvedServerTarget {
  httpBase: string;
  wsUrl: string;
  port: number;
  token?: string;
  logFile?: string;
}

export interface RpcMonitorOptions {
  maxBufferSize?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  wsFactory?: WsFactory;
  fetchFn?: typeof fetch;
  discovery?: DiscoveryOptions;
  serverTargetResolver?: () => Promise<ResolvedServerTarget>;
  nowFn?: () => number;
}

interface ActiveServerWithLog extends ActiveServerMetaLike {
  logFile?: string;
}

const DEFAULT_MAX_BUFFER_SIZE = 300;
const DEFAULT_RECONNECT_BASE_MS = 1000;
const DEFAULT_RECONNECT_MAX_MS = 15000;
const MAX_LOG_TAIL_BYTES = 256 * 1024;

function extractPort(httpBase: string, fallback = 47290): number {
  try {
    const parsed = new URL(httpBase);
    if (parsed.port) {
      const n = Number(parsed.port);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return parsed.protocol === 'https:' ? 443 : 80;
  } catch {
    return fallback;
  }
}

function defaultFetch(): typeof fetch {
  return globalThis.fetch.bind(globalThis) as typeof fetch;
}

export async function resolveActiveServerTarget(
  options?: { fetchFn?: typeof fetch; discovery?: DiscoveryOptions; explicitUrl?: string }
): Promise<ResolvedServerTarget> {
  const configured = options?.explicitUrl ?? resolveConfiguredServerUrl();
  const discoveryOpts: DiscoveryOptions = {
    ...options?.discovery,
    fetchFn: options?.discovery?.fetchFn ?? options?.fetchFn ?? defaultFetch(),
  };

  let httpBase = DEFAULT_UNIENGINE_SERVER_URL;
  let meta: ActiveServerWithLog | undefined;

  try {
    const resolved = await resolveActiveServer(configured, discoveryOpts);
    httpBase = resolved.url;
    meta = resolved.meta as ActiveServerWithLog | undefined;
  } catch {
    httpBase = configured && configured !== 'auto' ? configured : DEFAULT_UNIENGINE_SERVER_URL;
  }

  if (!meta) {
    try {
      const loaded = await loadActiveServerMeta(discoveryOpts);
      if (loaded) {
        meta = loaded as ActiveServerWithLog;
      }
    } catch {
      // ignore missing active-server.json
    }
  }

  const normalized = normalizeServerUrl(httpBase);
  const port = meta?.port ?? extractPort(normalized.httpBase, 47290);
  return {
    httpBase: normalized.httpBase,
    wsUrl: normalized.wsUrl,
    port,
    token: meta?.token,
    logFile: meta?.logFile,
  };
}

export function normalizeGatewayWsEvent(raw: unknown, nowMs: number = Date.now()): RpcMonitorEvent {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const type = typeof obj.type === 'string' && obj.type.trim() ? obj.type.trim() : 'event';
  const ts = typeof obj.ts === 'number' && Number.isFinite(obj.ts) ? obj.ts : nowMs;
  const id =
    typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim()
      : `ev_${ts.toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

  if (type === 'rpc') {
    const ns = typeof obj.ns === 'string' && obj.ns.trim() ? obj.ns.trim() : 'rpc';
    const method = typeof obj.method === 'string' && obj.method.trim() ? obj.method.trim() : 'unknown';
    const client = typeof obj.client === 'string' && obj.client.trim() ? obj.client.trim() : '-';
    const ok = obj.ok !== false;
    const durationMs =
      typeof obj.durationMs === 'number' && Number.isFinite(obj.durationMs) ? obj.durationMs : undefined;
    const error =
      typeof obj.error === 'string'
        ? obj.error
        : obj.error && typeof obj.error === 'object' && 'message' in obj.error
          ? String((obj.error as { message?: unknown }).message ?? '')
          : undefined;
    const detail = obj.detail && typeof obj.detail === 'object' ? (obj.detail as Record<string, unknown>) : undefined;
    const detailParts: string[] = [];
    if (detail) {
      for (const k of ['file', 'path', 'dir', 'category', 'id']) {
        if (detail[k] !== undefined && detail[k] !== null && String(detail[k]).trim() !== '') {
          detailParts.push(`${k}=${String(detail[k])}`);
        }
      }
    }
    const summary = error
      ? `ERR: ${error}`
      : detailParts.length > 0
        ? detailParts.join(' ')
        : `${ns}.${method}`;

    return {
      id,
      ts,
      type,
      ns,
      method,
      client,
      ok,
      durationMs,
      error,
      summary,
      raw,
    };
  }

  // Non-RPC gateway events (hello, vault-switched, unidit.*, lab.*, design.*, etc.)
  const dotIdx = type.indexOf('.');
  const ns =
    typeof obj.ns === 'string' && obj.ns.trim()
      ? obj.ns.trim()
      : dotIdx > 0
        ? type.slice(0, dotIdx)
        : 'gateway';
  const method =
    typeof obj.method === 'string' && obj.method.trim()
      ? obj.method.trim()
      : dotIdx > 0
        ? type.slice(dotIdx + 1)
        : type;
  const client = typeof obj.client === 'string' && obj.client.trim() ? obj.client.trim() : 'server';
  const ok = obj.ok !== false && !obj.error;
  const error = typeof obj.error === 'string' ? obj.error : undefined;

  let summary = type;
  if (type === 'hello') {
    const clients = typeof obj.clients === 'number' ? obj.clients : undefined;
    summary = clients !== undefined ? `WS connected (${clients} clients)` : 'WS connected';
  } else if (type === 'vault-switched' && obj.payload && typeof obj.payload === 'object') {
    const p = obj.payload as Record<string, unknown>;
    summary = `vault=${String(p.name ?? p.root ?? '-')}`;
  } else if (typeof obj.action === 'string') {
    summary = `${type}: ${obj.action}`;
  } else if (error) {
    summary = `ERR: ${error}`;
  }

  return {
    id,
    ts,
    type,
    ns,
    method,
    client,
    ok,
    error,
    summary,
    raw,
  };
}

export function filterRpcEvents(events: readonly RpcMonitorEvent[], filter?: RpcEventFilter): RpcMonitorEvent[] {
  if (!filter) return [...events];
  const ns = (filter.ns ?? '').trim().toLowerCase();
  const status = filter.status ?? 'all';
  const keyword = (filter.keyword ?? '').trim().toLowerCase();

  return events.filter((ev) => {
    if (ns && ns !== 'all' && ev.ns.toLowerCase() !== ns) {
      return false;
    }
    if (status === 'ok' && !ev.ok) {
      return false;
    }
    if (status === 'err' && ev.ok) {
      return false;
    }
    if (keyword) {
      const hay = `${ev.type} ${ev.ns}.${ev.method} ${ev.client} ${ev.summary} ${ev.error ?? ''}`.toLowerCase();
      if (!hay.includes(keyword)) {
        return false;
      }
    }
    return true;
  });
}

const MAX_BUCKET_RETENTION_SEC = 300;
const RECENT_RATE_WINDOW_SEC = 10;
const CUMULATIVE_DIMENSIONS: readonly RpcCumulativeGroupBy[] = ['ns', 'client', 'method', 'type', 'status'];

export function normalizeClientName(client?: string): string {
  const trimmed = (client ?? '').trim();
  if (!trimmed) return '-';
  const match = trimmed.match(/^(.+)-[0-9a-f]{8}$/i);
  if (match && match[1].trim()) {
    return match[1];
  }
  return trimmed;
}

export function extractEventDimensionKey(ev: RpcMonitorEvent, groupBy: RpcCumulativeGroupBy): string {
  switch (groupBy) {
    case 'ns':
      return (ev.ns && ev.ns.trim()) || (ev.type && ev.type.trim()) || 'unknown';
    case 'client':
      return normalizeClientName(ev.client);
    case 'method':
      if (ev.ns && ev.method) {
        return `${ev.ns}.${ev.method}`;
      }
      return (ev.type && ev.type.trim()) || 'unknown';
    case 'type':
      return (ev.type && ev.type.trim()) || 'event';
    case 'status':
      return ev.ok ? 'ok' : 'error';
  }
}

export function createEmptyTimeBucket(secTs: number): RpcTimeBucket {
  return {
    secTs,
    total: 0,
    status: {},
    ns: {},
    client: {},
    method: {},
    type: {},
  };
}

export function recordEventIntoBucket(
  buckets: Map<number, RpcTimeBucket>,
  ev: RpcMonitorEvent,
  nowMs: number = ev.ts
): RpcTimeBucket {
  const secTs = Math.floor(ev.ts / 1000) * 1000;
  let bucket = buckets.get(secTs);
  if (!bucket) {
    bucket = createEmptyTimeBucket(secTs);
    buckets.set(secTs, bucket);
  }
  bucket.total += 1;

  const statusKey = extractEventDimensionKey(ev, 'status');
  const nsKey = extractEventDimensionKey(ev, 'ns');
  const clientKey = extractEventDimensionKey(ev, 'client');
  const methodKey = extractEventDimensionKey(ev, 'method');
  const typeKey = extractEventDimensionKey(ev, 'type');

  bucket.status[statusKey] = (bucket.status[statusKey] ?? 0) + 1;
  bucket.ns[nsKey] = (bucket.ns[nsKey] ?? 0) + 1;
  bucket.client[clientKey] = (bucket.client[clientKey] ?? 0) + 1;
  bucket.method[methodKey] = (bucket.method[methodKey] ?? 0) + 1;
  bucket.type[typeKey] = (bucket.type[typeKey] ?? 0) + 1;

  const cutoffSec = Math.floor(nowMs / 1000) * 1000 - MAX_BUCKET_RETENTION_SEC * 1000;
  for (const key of buckets.keys()) {
    if (key < cutoffSec) {
      buckets.delete(key);
    }
  }
  return bucket;
}

function toBucketLookup(
  buckets: ReadonlyMap<number, RpcTimeBucket> | readonly RpcTimeBucket[]
): ReadonlyMap<number, RpcTimeBucket> {
  if (buckets instanceof Map) {
    return buckets;
  }
  const map = new Map<number, RpcTimeBucket>();
  for (const b of buckets as readonly RpcTimeBucket[]) {
    map.set(b.secTs, b);
  }
  return map;
}

export function buildFrequencySeries(
  buckets: ReadonlyMap<number, RpcTimeBucket> | readonly RpcTimeBucket[],
  nowMs: number,
  options: FrequencySeriesOptions
): FrequencySeriesResult {
  const windowSec: RpcChartWindowSec =
    options.windowSec === 120 || options.windowSec === 300 ? options.windowSec : 60;
  const groupBy: RpcChartGroupBy = options.groupBy ?? 'total';
  const topN = Math.max(1, Math.floor(options.topN ?? 6));

  const endSec = Math.floor(nowMs / 1000) * 1000;
  const startSec = endSec - (windowSec - 1) * 1000;
  const timestamps: number[] = new Array(windowSec);
  for (let i = 0; i < windowSec; i += 1) {
    timestamps[i] = startSec + i * 1000;
  }

  const lookup = toBucketLookup(buckets);
  let totalInWindow = 0;
  const totalValues: number[] = new Array(windowSec);
  for (let i = 0; i < windowSec; i += 1) {
    const b = lookup.get(timestamps[i]);
    const c = b ? b.total : 0;
    totalValues[i] = c;
    totalInWindow += c;
  }

  const avgPerSec = totalInWindow / windowSec;

  if (groupBy === 'total') {
    let peak = 0;
    for (let i = 0; i < totalValues.length; i += 1) {
      if (totalValues[i] > peak) peak = totalValues[i];
    }
    const current = totalValues[totalValues.length - 1] ?? 0;
    return {
      timestamps,
      series: [
        {
          key: 'total',
          label: 'Total',
          values: totalValues,
          total: totalInWindow,
          peak,
          current,
        },
      ],
      maxY: peak,
      totalInWindow,
      avgPerSec,
    };
  }

  // Group by specific dimension
  const keyTotals = new Map<string, number>();
  for (let i = 0; i < windowSec; i += 1) {
    const b = lookup.get(timestamps[i]);
    if (!b) continue;
    const dimMap = b[groupBy];
    for (const [k, count] of Object.entries(dimMap)) {
      if (count > 0) {
        keyTotals.set(k, (keyTotals.get(k) ?? 0) + count);
      }
    }
  }

  const sortedKeys = Array.from(keyTotals.entries())
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return a[0].localeCompare(b[0]);
    })
    .slice(0, topN)
    .map(([k]) => k);

  let maxY = 0;
  const series: FrequencySeriesLine[] = sortedKeys.map((key) => {
    const values: number[] = new Array(windowSec);
    let total = 0;
    let peak = 0;
    for (let i = 0; i < windowSec; i += 1) {
      const b = lookup.get(timestamps[i]);
      const v = b ? (b[groupBy][key] ?? 0) : 0;
      values[i] = v;
      total += v;
      if (v > peak) peak = v;
    }
    if (peak > maxY) maxY = peak;
    const label = groupBy === 'status' ? (key === 'ok' ? 'OK' : 'Error') : key;
    return {
      key,
      label,
      values,
      total,
      peak,
      current: values[values.length - 1] ?? 0,
    };
  });

  return {
    timestamps,
    series,
    maxY,
    totalInWindow,
    avgPerSec,
  };
}

export function buildCumulativeStats(
  eventsOrCounters:
    | readonly RpcMonitorEvent[]
    | ReadonlyMap<string, RpcCumulativeCounter>
    | Record<string, RpcCumulativeCounter>,
  groupBy: RpcCumulativeGroupBy,
  nowMs: number = Date.now(),
  recentBuckets?: ReadonlyMap<number, RpcTimeBucket> | readonly RpcTimeBucket[]
): RpcCumulativeStatRow[] {
  const recentCounts = new Map<string, number>();
  const counterList: RpcCumulativeCounter[] = [];

  if (Array.isArray(eventsOrCounters)) {
    const map = new Map<string, RpcCumulativeCounter>();
    const recentCutoff = nowMs - RECENT_RATE_WINDOW_SEC * 1000;
    for (const ev of eventsOrCounters) {
      const key = extractEventDimensionKey(ev, groupBy);
      const label = groupBy === 'status' ? (key === 'ok' ? 'OK' : 'Error') : key;
      let c = map.get(key);
      if (!c) {
        c = {
          key,
          label,
          totalCount: 0,
          errorCount: 0,
          totalDurationMs: 0,
          durationSamples: 0,
          lastSeenTs: 0,
        };
        map.set(key, c);
      }
      c.totalCount += 1;
      if (!ev.ok) c.errorCount += 1;
      if (typeof ev.durationMs === 'number' && Number.isFinite(ev.durationMs)) {
        c.totalDurationMs += ev.durationMs;
        c.durationSamples += 1;
      }
      if (ev.ts > c.lastSeenTs) c.lastSeenTs = ev.ts;
      if (ev.ts > recentCutoff && ev.ts <= nowMs + 1000) {
        recentCounts.set(key, (recentCounts.get(key) ?? 0) + 1);
      }
    }
    counterList.push(...map.values());
  } else {
    if (eventsOrCounters instanceof Map) {
      counterList.push(...eventsOrCounters.values());
    } else {
      counterList.push(...Object.values(eventsOrCounters as Record<string, RpcCumulativeCounter>));
    }
    if (recentBuckets) {
      const lookup = toBucketLookup(recentBuckets);
      const endSec = Math.floor(nowMs / 1000) * 1000;
      const startSec = endSec - (RECENT_RATE_WINDOW_SEC - 1) * 1000;
      for (let ts = startSec; ts <= endSec; ts += 1000) {
        const b = lookup.get(ts);
        if (!b) continue;
        const dimMap = b[groupBy];
        for (const [k, cnt] of Object.entries(dimMap)) {
          if (cnt > 0) {
            recentCounts.set(k, (recentCounts.get(k) ?? 0) + cnt);
          }
        }
      }
    }
  }

  let grandTotal = 0;
  for (const c of counterList) {
    grandTotal += c.totalCount;
  }

  const rows: RpcCumulativeStatRow[] = counterList.map((c) => {
    const avgDurationMs =
      c.durationSamples > 0 ? Math.round((c.totalDurationMs / c.durationSamples) * 10) / 10 : 0;
    const sharePct = grandTotal > 0 ? Math.round((c.totalCount / grandTotal) * 1000) / 10 : 0;
    const recentCnt = recentCounts.get(c.key) ?? 0;
    const recentRatePerSec = Math.round((recentCnt / RECENT_RATE_WINDOW_SEC) * 100) / 100;
    return {
      key: c.key,
      label: c.label,
      totalCount: c.totalCount,
      errorCount: c.errorCount,
      totalDurationMs: c.totalDurationMs,
      avgDurationMs,
      lastSeenTs: c.lastSeenTs,
      recentRatePerSec,
      sharePct,
    };
  });

  rows.sort((a, b) => {
    if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
    if (b.lastSeenTs !== a.lastSeenTs) return b.lastSeenTs - a.lastSeenTs;
    return a.key.localeCompare(b.key);
  });

  return rows;
}

export async function readServerTailLogs(
  maxLines: number = 120,
  options?: { stateDir?: string; logFile?: string; port?: number }
): Promise<ServerTailLogsResult> {
  const safeMaxLines = Math.max(1, Math.min(2000, Math.floor(maxLines || 120)));
  let logFile = options?.logFile?.trim() ?? '';

  if (!logFile) {
    const stateDir =
      options?.stateDir?.trim() ||
      (await resolveDiscoveryStateDir()) ||
      path.join(os.homedir(), '.union');
    let port = options?.port;

    try {
      const raw = await fs.readFile(path.join(stateDir, 'active-server.json'), 'utf8');
      const meta = JSON.parse(raw) as ActiveServerWithLog;
      if (typeof meta.logFile === 'string' && meta.logFile.trim()) {
        logFile = meta.logFile.trim();
      }
      if (!port && typeof meta.port === 'number' && Number.isFinite(meta.port)) {
        port = meta.port;
      } else if (!port && typeof meta.serverUrl === 'string') {
        port = extractPort(meta.serverUrl, 47290);
      }
    } catch {
      // active-server.json may not exist yet
    }

    if (!logFile) {
      const effectivePort = port ?? 47290;
      logFile = path.join(stateDir, 'logs', `server-port-${effectivePort}.log`);
    }
  }

  try {
    const stat = await fs.stat(logFile);
    const size = stat.size;
    if (size === 0) {
      return { ok: true, logFile, lines: [], totalLinesRead: 0, truncated: false };
    }

    const bytesToRead = Math.min(size, MAX_LOG_TAIL_BYTES);
    const startOffset = size - bytesToRead;
    const fh = await fs.open(logFile, 'r');
    try {
      const buf = Buffer.allocUnsafe(bytesToRead);
      await fh.read(buf, 0, bytesToRead, startOffset);
      let text = buf.toString('utf8');
      if (startOffset > 0) {
        const firstNewline = text.indexOf('\n');
        if (firstNewline >= 0) {
          text = text.slice(firstNewline + 1);
        }
      }
      const allLines = text.replace(/\r\n/g, '\n').split('\n');
      if (allLines.length > 0 && allLines[allLines.length - 1] === '') {
        allLines.pop();
      }
      const sliced = allLines.slice(-safeMaxLines);
      return {
        ok: true,
        logFile,
        lines: sliced,
        totalLinesRead: allLines.length,
        truncated: startOffset > 0 || allLines.length > safeMaxLines,
      };
    } finally {
      await fh.close();
    }
  } catch (err) {
    return {
      ok: false,
      logFile,
      lines: [],
      totalLinesRead: 0,
      truncated: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function callGatewayRpc(
  ns: string,
  method: string,
  paramsJson: string = '{}',
  options?: { fetchFn?: typeof fetch; serverUrl?: string; timeoutMs?: number; discovery?: DiscoveryOptions }
): Promise<GatewayRpcCallResult> {
  const cleanNs = (ns ?? '').trim();
  const cleanMethod = (method ?? '').trim();
  if (!cleanNs || !cleanMethod) {
    return {
      ok: false,
      durationMs: 0,
      status: 0,
      serverUrl: options?.serverUrl ?? DEFAULT_UNIENGINE_SERVER_URL,
      error: 'ns and method are required',
    };
  }

  let parsedParams: Record<string, unknown> = {};
  const trimmedParams = (paramsJson ?? '').trim();
  if (trimmedParams) {
    try {
      const val = JSON.parse(trimmedParams);
      if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
        parsedParams = val as Record<string, unknown>;
      } else {
        return {
          ok: false,
          durationMs: 0,
          status: 0,
          serverUrl: options?.serverUrl ?? DEFAULT_UNIENGINE_SERVER_URL,
          error: 'params must be a JSON object',
        };
      }
    } catch (err) {
      return {
        ok: false,
        durationMs: 0,
        status: 0,
        serverUrl: options?.serverUrl ?? DEFAULT_UNIENGINE_SERVER_URL,
        error: `Invalid JSON params: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  const doFetch = options?.fetchFn ?? defaultFetch();
  const target = await resolveActiveServerTarget({
    fetchFn: doFetch,
    discovery: options?.discovery,
    explicitUrl: options?.serverUrl,
  });

  const startedAt = Date.now();
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? 15000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const body = {
      id: `uniconsole_${crypto.randomBytes(6).toString('hex')}`,
      ns: cleanNs,
      method: cleanMethod,
      params: parsedParams,
      ...(target.token ? { auth: { token: target.token } } : {}),
      client: 'vscode-uniconsole',
      ts: Date.now(),
    };
    const res = await doFetch(`${target.httpBase}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const durationMs = Date.now() - startedAt;
    const text = await res.text();
    let payload: Record<string, unknown> | undefined;
    try {
      payload = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        durationMs,
        status: res.status,
        serverUrl: target.httpBase,
        error: `Non-JSON response (HTTP ${res.status}): ${text.slice(0, 240)}`,
      };
    }

    if (payload.ok === true) {
      return {
        ok: true,
        durationMs: typeof payload.durationMs === 'number' ? payload.durationMs : durationMs,
        status: res.status,
        serverUrl: target.httpBase,
        result: payload.result,
      };
    }

    const errObj = payload.error as { code?: string; message?: string; details?: unknown } | string | undefined;
    const errText =
      typeof errObj === 'string'
        ? errObj
        : errObj && typeof errObj === 'object'
          ? `[${errObj.code ?? 'ERROR'}] ${errObj.message ?? 'RPC failed'}`
          : `RPC failed (HTTP ${res.status})`;

    return {
      ok: false,
      durationMs: typeof payload.durationMs === 'number' ? payload.durationMs : durationMs,
      status: res.status,
      serverUrl: target.httpBase,
      result: payload.result,
      error: errText,
    };
  } catch (err) {
    return {
      ok: false,
      durationMs: Date.now() - startedAt,
      status: 0,
      serverUrl: target.httpBase,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchGatewayHealth(
  options?: { fetchFn?: typeof fetch; serverUrl?: string; timeoutMs?: number; discovery?: DiscoveryOptions }
): Promise<GatewayHealthSnapshot> {
  const doFetch = options?.fetchFn ?? defaultFetch();
  const target = await resolveActiveServerTarget({
    fetchFn: doFetch,
    discovery: options?.discovery,
    explicitUrl: options?.serverUrl,
  });

  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? 3000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await doFetch(`${target.httpBase}/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        online: false,
        serverUrl: target.httpBase,
        port: target.port,
        status: res.status,
        methodsCount: 0,
        ts: Date.now(),
        error: `HTTP ${res.status}`,
      };
    }

    const data = (await res.json()) as Record<string, unknown>;
    const methodsArr = Array.isArray(data.methods) ? data.methods.map(String) : undefined;
    const methodsCount = methodsArr
      ? methodsArr.length
      : typeof data.methods === 'number'
        ? data.methods
        : 0;

    return {
      ok: data.ok !== false,
      online: true,
      serverUrl: target.httpBase,
      port: target.port,
      status: res.status,
      service: typeof data.service === 'string' ? data.service : 'uniengine',
      version: typeof data.version === 'string' ? data.version : undefined,
      vaultName: typeof data.vaultName === 'string' ? data.vaultName : undefined,
      vaultRoot: typeof data.vaultRoot === 'string' ? data.vaultRoot : undefined,
      methodsCount,
      methods: methodsArr,
      ts: typeof data.ts === 'number' ? data.ts : Date.now(),
    };
  } catch (err) {
    return {
      ok: false,
      online: false,
      serverUrl: target.httpBase,
      port: target.port,
      status: 0,
      methodsCount: 0,
      ts: Date.now(),
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export class RpcMonitor {
  private readonly maxBufferSize: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly wsFactory: WsFactory;
  private readonly fetchFn: typeof fetch;
  private readonly discovery?: DiscoveryOptions;
  private readonly serverTargetResolver?: () => Promise<ResolvedServerTarget>;
  private readonly nowFn: () => number;

  private buffer: RpcMonitorEvent[] = [];
  private recentTimestamps: number[] = [];
  private timeBuckets = new Map<number, RpcTimeBucket>();
  private cumulativeCounters: Record<RpcCumulativeGroupBy, Map<string, RpcCumulativeCounter>> = {
    ns: new Map(),
    client: new Map(),
    method: new Map(),
    type: new Map(),
    status: new Map(),
  };
  private totalEvents = 0;
  private rpcCount = 0;
  private errorCount = 0;
  private byNamespace: Record<string, number> = {};
  private lastEventTs: number | undefined;
  private lastError: string | undefined;

  private connected = false;
  private paused = false;
  private started = false;
  private disposed = false;
  private serverUrl = DEFAULT_UNIENGINE_SERVER_URL;
  private wsUrl = normalizeServerUrl(DEFAULT_UNIENGINE_SERVER_URL).wsUrl;

  private channel: RawWsChannel | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private suppressReconnect = false;

  private readonly eventListeners = new Set<(ev: RpcMonitorEvent) => void>();
  private readonly statsListeners = new Set<(stats: RpcMonitorStats) => void>();

  constructor(options: RpcMonitorOptions = {}) {
    this.maxBufferSize = Math.max(10, options.maxBufferSize ?? DEFAULT_MAX_BUFFER_SIZE);
    this.reconnectBaseMs = Math.max(100, options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS);
    this.reconnectMaxMs = Math.max(this.reconnectBaseMs, options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS);
    this.wsFactory = options.wsFactory ?? defaultWsFactory();
    this.fetchFn = options.fetchFn ?? defaultFetch();
    this.discovery = options.discovery;
    this.serverTargetResolver = options.serverTargetResolver;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public onEvent(listener: (ev: RpcMonitorEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  public onStats(listener: (stats: RpcMonitorStats) => void): () => void {
    this.statsListeners.add(listener);
    return () => {
      this.statsListeners.delete(listener);
    };
  }

  public start(): void {
    if (this.disposed) return;
    if (this.started && this.channel) return;
    this.started = true;
    void this.connectOnce();
  }

  public stop(): void {
    this.started = false;
    this.clearReconnectTimer();
    this.closeChannel(true);
    this.connected = false;
    this.emitStats();
  }

  public reconnect(): void {
    if (this.disposed) return;
    this.clearReconnectTimer();
    this.closeChannel(true);
    this.reconnectAttempt = 0;
    this.started = true;
    void this.connectOnce();
  }

  public pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.emitStats();
  }

  public resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.emitStats();
  }

  public setPaused(paused: boolean): void {
    if (paused) this.pause();
    else this.resume();
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public clear(): void {
    this.buffer = [];
    this.recentTimestamps = [];
    this.timeBuckets.clear();
    for (const dim of CUMULATIVE_DIMENSIONS) {
      this.cumulativeCounters[dim].clear();
    }
    this.totalEvents = 0;
    this.rpcCount = 0;
    this.errorCount = 0;
    this.byNamespace = {};
    this.lastEventTs = undefined;
    this.emitStats();
  }

  public getEvents(filter?: RpcEventFilter): RpcMonitorEvent[] {
    return filterRpcEvents(this.buffer, filter);
  }

  public getTimeBuckets(): ReadonlyMap<number, RpcTimeBucket> {
    return this.timeBuckets;
  }

  public getFrequencySeries(options: FrequencySeriesOptions, nowMs: number = this.nowFn()): FrequencySeriesResult {
    return buildFrequencySeries(this.timeBuckets, nowMs, options);
  }

  public getCumulativeStats(groupBy: RpcCumulativeGroupBy, nowMs: number = this.nowFn()): RpcCumulativeStatRow[] {
    return buildCumulativeStats(this.cumulativeCounters[groupBy], groupBy, nowMs, this.timeBuckets);
  }

  public getChartSnapshot(
    options?: {
      windowSec?: RpcChartWindowSec;
      chartGroupBy?: RpcChartGroupBy;
      cumGroupBy?: RpcCumulativeGroupBy;
      topN?: number;
    },
    nowMs: number = this.nowFn()
  ): RpcChartSnapshot {
    const windowSec: RpcChartWindowSec =
      options?.windowSec === 120 || options?.windowSec === 300 ? options.windowSec : 60;
    const chartGroupBy: RpcChartGroupBy = options?.chartGroupBy ?? 'total';
    const cumGroupBy: RpcCumulativeGroupBy = options?.cumGroupBy ?? 'type';
    const topN = options?.topN ?? 6;

    const totalSeries = buildFrequencySeries(this.timeBuckets, nowMs, { windowSec, groupBy: 'total' });
    const series =
      chartGroupBy === 'total'
        ? totalSeries
        : buildFrequencySeries(this.timeBuckets, nowMs, { windowSec, groupBy: chartGroupBy, topN });
    const cumulative = this.getCumulativeStats(cumGroupBy, nowMs);
    const totalLine = totalSeries.series[0];

    return {
      nowMs,
      windowSec,
      chartGroupBy,
      cumGroupBy,
      series,
      cumulative,
      currentRatePerSec: totalLine ? totalLine.current : 0,
      peakRatePerSec: totalLine ? totalLine.peak : 0,
      totalCumulative: this.totalEvents,
      errorCount: this.errorCount,
    };
  }

  public getStats(): RpcMonitorStats {
    this.pruneRecentTimestamps();
    return {
      connected: this.connected,
      paused: this.paused,
      serverUrl: this.serverUrl,
      wsUrl: this.wsUrl,
      totalEvents: this.totalEvents,
      rpcCount: this.rpcCount,
      errorCount: this.errorCount,
      eventsPerMin: this.recentTimestamps.length,
      byNamespace: { ...this.byNamespace },
      bufferSize: this.buffer.length,
      maxBufferSize: this.maxBufferSize,
      lastEventTs: this.lastEventTs,
      lastError: this.lastError,
    };
  }

  /** Ingest a raw WS message or parsed event object (public for deterministic unit testing). */
  public ingestRawEvent(raw: unknown): RpcMonitorEvent | null {
    if (this.paused) return null;
    let parsed = raw;
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = { type: 'raw', summary: raw.slice(0, 200), ok: true };
      }
    }
    const ev = normalizeGatewayWsEvent(parsed, this.nowFn());
    this.recordEvent(ev);
    return ev;
  }

  public dispose(): void {
    this.disposed = true;
    this.stop();
    this.eventListeners.clear();
    this.statsListeners.clear();
  }

  private recordEvent(ev: RpcMonitorEvent): void {
    this.buffer.push(ev);
    if (this.buffer.length > this.maxBufferSize) {
      this.buffer.splice(0, this.buffer.length - this.maxBufferSize);
    }

    const now = this.nowFn();
    this.recentTimestamps.push(now);
    this.pruneRecentTimestamps(now);

    this.totalEvents += 1;
    if (ev.type === 'rpc') {
      this.rpcCount += 1;
    }
    if (!ev.ok) {
      this.errorCount += 1;
    }
    this.byNamespace[ev.ns] = (this.byNamespace[ev.ns] ?? 0) + 1;
    this.lastEventTs = ev.ts;

    recordEventIntoBucket(this.timeBuckets, ev, now);
    this.recordCumulativeCounters(ev);

    for (const listener of this.eventListeners) {
      try {
        listener(ev);
      } catch {
        // isolate listener errors
      }
    }
    this.emitStats();
  }

  private recordCumulativeCounters(ev: RpcMonitorEvent): void {
    for (const dim of CUMULATIVE_DIMENSIONS) {
      const key = extractEventDimensionKey(ev, dim);
      const label = dim === 'status' ? (key === 'ok' ? 'OK' : 'Error') : key;
      const map = this.cumulativeCounters[dim];
      let counter = map.get(key);
      if (!counter) {
        counter = {
          key,
          label,
          totalCount: 0,
          errorCount: 0,
          totalDurationMs: 0,
          durationSamples: 0,
          lastSeenTs: 0,
        };
        map.set(key, counter);
      }
      counter.totalCount += 1;
      if (!ev.ok) counter.errorCount += 1;
      if (typeof ev.durationMs === 'number' && Number.isFinite(ev.durationMs)) {
        counter.totalDurationMs += ev.durationMs;
        counter.durationSamples += 1;
      }
      if (ev.ts > counter.lastSeenTs) {
        counter.lastSeenTs = ev.ts;
      }
    }
  }

  private pruneRecentTimestamps(now: number = this.nowFn()): void {
    const cutoff = now - 60_000;
    while (this.recentTimestamps.length > 0 && this.recentTimestamps[0] < cutoff) {
      this.recentTimestamps.shift();
    }
  }

  private async connectOnce(): Promise<void> {
    if (this.disposed || !this.started) return;
    try {
      const target = this.serverTargetResolver
        ? await this.serverTargetResolver()
        : await resolveActiveServerTarget({ fetchFn: this.fetchFn, discovery: this.discovery });
      this.serverUrl = target.httpBase;
      this.wsUrl = target.wsUrl;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
    }

    if (this.disposed || !this.started) return;
    this.closeChannel(true);
    this.suppressReconnect = false;

    try {
      this.channel = this.wsFactory(this.wsUrl, {
        onOpen: () => {
          this.connected = true;
          this.reconnectAttempt = 0;
          this.lastError = undefined;
          this.emitStats();
        },
        onMessage: (text) => {
          this.ingestRawEvent(text);
        },
        onError: (err) => {
          this.lastError = err.message;
          this.emitStats();
        },
        onClose: () => {
          this.connected = false;
          this.channel = null;
          this.emitStats();
          if (!this.suppressReconnect && this.started && !this.disposed) {
            this.scheduleReconnect();
          }
        },
      });
    } catch (err) {
      this.connected = false;
      this.lastError = err instanceof Error ? err.message : String(err);
      this.emitStats();
      if (this.started && !this.disposed) {
        this.scheduleReconnect();
      }
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delay = Math.min(
      this.reconnectMaxMs,
      this.reconnectBaseMs * Math.pow(2, Math.min(this.reconnectAttempt, 6))
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectOnce();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeChannel(suppressReconnect: boolean): void {
    this.suppressReconnect = suppressReconnect;
    if (this.channel) {
      const ch = this.channel;
      this.channel = null;
      try {
        ch.close(1000, 'monitor closing');
      } catch {
        // ignore close errors
      }
    }
  }

  private emitStats(): void {
    const stats = this.getStats();
    for (const listener of this.statsListeners) {
      try {
        listener(stats);
      } catch {
        // isolate listener errors
      }
    }
  }
}
