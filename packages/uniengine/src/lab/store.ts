import * as crypto from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import type { IDbKernel } from '../kernels/db/index.js';
import type {
  LabAgentBreakdown,
  LabAnalyticsReport,
  LabChangeSeriesBucket,
  LabChangeSeriesReport,
  LabKernelSpec,
  LabKernelUpsertInput,
  LabRecordTraceInput,
  LabRichOutput,
  LabSourceBreakdown,
  LabTimeSeriesBucket,
  LabToolBreakdown,
  LabToolTraceRecord,
  LabTraceFilter,
  LabTraceSource,
} from './types.js';

const LAB_TRACE_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS lab_tool_traces (
    id TEXT PRIMARY KEY,
    timestamp INTEGER NOT NULL,
    source TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    agent_name TEXT,
    slot_id TEXT,
    epoch_id TEXT,
    session_id TEXT,
    language TEXT,
    code_or_args TEXT,
    ok INTEGER NOT NULL,
    duration_ms REAL NOT NULL,
    output_preview TEXT,
    error TEXT,
    rich_outputs_json TEXT,
    metadata_json TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_lab_traces_timestamp ON lab_tool_traces(timestamp)`,
  `CREATE INDEX IF NOT EXISTS idx_lab_traces_tool_name ON lab_tool_traces(tool_name)`,
  `CREATE INDEX IF NOT EXISTS idx_lab_traces_agent_name ON lab_tool_traces(agent_name)`,
  `CREATE INDEX IF NOT EXISTS idx_lab_traces_source ON lab_tool_traces(source)`,
  `CREATE INDEX IF NOT EXISTS idx_lab_traces_session_id ON lab_tool_traces(session_id)`,
  `CREATE TABLE IF NOT EXISTS lab_kernels (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    language TEXT NOT NULL,
    command TEXT NOT NULL,
    args_json TEXT NOT NULL,
    cwd TEXT,
    env_json TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    persistent_session INTEGER NOT NULL DEFAULT 1,
    allow_bash INTEGER NOT NULL DEFAULT 1,
    allow_network INTEGER NOT NULL DEFAULT 1,
    allow_file_write INTEGER NOT NULL DEFAULT 1,
    builtin INTEGER NOT NULL DEFAULT 0,
    description TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
];

const KERNEL_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const ENV_ENABLED_TRANSPORT_KEY = '__UNILAB_ENABLED__';

interface RawLabKernelRow {
  id: string;
  name: string;
  language: string;
  command: string;
  args_json: string;
  cwd: string | null;
  env_json: string | null;
  enabled?: number;
  persistent_session: number;
  allow_bash: number;
  allow_network: number;
  allow_file_write: number;
  builtin: number;
  description: string | null;
  created_at: number;
  updated_at: number;
}

const BUILTIN_KERNELS: readonly Omit<LabKernelSpec, 'createdAt' | 'updatedAt'>[] = [
  {
    id: 'python-default',
    name: 'Python 3 (Union IPython)',
    language: 'python',
    command: 'python3',
    args: [],
    enabled: true,
    persistentSession: true,
    allowBash: true,
    allowNetwork: true,
    allowFileWrite: true,
    builtin: true,
    description: 'Default persistent IPython kernel with shell execution enabled.',
  },
  {
    id: 'python-sandbox',
    name: 'Python 3 (无状态沙箱)',
    language: 'python',
    command: 'python3',
    args: [],
    enabled: true,
    persistentSession: false,
    allowBash: false,
    allowNetwork: false,
    allowFileWrite: false,
    builtin: true,
    description: 'Stateless sandbox kernel with bash/shell execution disabled.',
  },
  {
    id: 'bash-default',
    name: 'Bash (Shell Kernel)',
    language: 'bash',
    command: '/bin/bash',
    args: ['-c'],
    enabled: true,
    persistentSession: true,
    allowBash: true,
    allowNetwork: true,
    allowFileWrite: true,
    builtin: true,
    description: '独立 Shell/Bash 内核，可独立开关与管理',
  },
  {
    id: 'node-default',
    name: 'Node.js (JS/TS Kernel)',
    language: 'node',
    command: 'node',
    args: ['-e'],
    enabled: true,
    persistentSession: true,
    allowBash: false,
    allowNetwork: true,
    allowFileWrite: true,
    builtin: true,
    description: '独立 Node.js 内核，默认禁用 child_process',
  },
];

const BASH_ESCAPE_PATTERNS: readonly { name: string; re: RegExp }[] = [
  { name: 'IPython shell escape (!)', re: /^\s*![^=]/m },
  { name: 'IPython shell magic (%%bash/%%sh/%sx/%system)', re: /(?:^|\n)\s*(?:%%(?:bash|sh|script)|%(?:sx|system)\b)/i },
  { name: 'Python subprocess', re: /\bsubprocess\b/ },
  { name: 'os.system()', re: /\bos\.system\s*\(/ },
  { name: 'os.popen()', re: /\bos\.popen\s*\(/ },
  { name: 'os.exec*()', re: /\bos\.exec[a-z]*\s*\(/ },
  { name: 'pty.spawn()', re: /\bpty\.spawn\s*\(/ },
  { name: 'Node child_process', re: /\bchild_process\b/ },
  { name: 'Node execSync/spawnSync', re: /\b(?:execSync|spawnSync|execFileSync)\s*\(/ },
];

export function evaluateKernelBashPolicy(
  kernel: LabKernelSpec,
  language: string,
  code: string
): { allowed: true } | { allowed: false; reason: string } {
  if (kernel.enabled === false) {
    return {
      allowed: false,
      reason: `PolicyBlocked: Kernel "${kernel.id}" is disabled (enabled=false).`,
    };
  }
  if (kernel.allowBash) {
    return { allowed: true };
  }
  const normLang = String(language || '').trim().toLowerCase();
  const kernelLang = String(kernel.language || '').trim().toLowerCase();
  if (
    normLang === 'bash' ||
    normLang === 'sh' ||
    normLang === 'shell' ||
    kernelLang === 'bash' ||
    kernelLang === 'sh' ||
    kernelLang === 'shell'
  ) {
    return {
      allowed: false,
      reason: `PolicyBlocked: Kernel "${kernel.id}" disallows bash/shell execution (allowBash=false).`,
    };
  }
  for (const rule of BASH_ESCAPE_PATTERNS) {
    if (rule.re.test(code)) {
      return {
        allowed: false,
        reason: `PolicyBlocked: Kernel "${kernel.id}" disallows bash/shell execution (allowBash=false; matched ${rule.name}).`,
      };
    }
  }
  return { allowed: true };
}

function rowToKernel(row: RawLabKernelRow): LabKernelSpec {
  const parsedArgs = parseJsonSafe<unknown>(row.args_json);
  const args = Array.isArray(parsedArgs) ? parsedArgs.map((a) => String(a)) : [];
  const parsedEnv = parseJsonSafe<Record<string, unknown>>(row.env_json);
  let env: Record<string, string> | undefined;
  if (parsedEnv && typeof parsedEnv === 'object' && !Array.isArray(parsedEnv)) {
    env = {};
    for (const [k, v] of Object.entries(parsedEnv)) {
      if (k === ENV_ENABLED_TRANSPORT_KEY) continue;
      env[k] = String(v);
    }
    if (Object.keys(env).length === 0) env = undefined;
  }
  return {
    id: row.id,
    name: row.name,
    language: row.language,
    command: row.command,
    args,
    ...(row.cwd !== null ? { cwd: row.cwd } : {}),
    ...(env ? { env } : {}),
    enabled: row.enabled === undefined ? true : row.enabled !== 0,
    persistentSession: row.persistent_session !== 0,
    allowBash: row.allow_bash !== 0,
    allowNetwork: row.allow_network !== 0,
    allowFileWrite: row.allow_file_write !== 0,
    builtin: row.builtin !== 0,
    ...(row.description !== null ? { description: row.description } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface RawLabTraceRow {
  id: string;
  timestamp: number;
  source: string;
  tool_name: string;
  agent_name: string | null;
  slot_id: string | null;
  epoch_id: string | null;
  session_id: string | null;
  language: string | null;
  code_or_args: string | null;
  ok: number;
  duration_ms: number;
  output_preview: string | null;
  error: string | null;
  rich_outputs_json: string | null;
  metadata_json: string | null;
  created_at: number;
}

const VALID_SOURCES: readonly LabTraceSource[] = ['ptc', 'agent_tool', 'mcp', 'notebook'];

function makeTraceId(): string {
  return `trace_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function truncateText(text: string | undefined, maxLen: number): string | undefined {
  if (text === undefined || text === null) return undefined;
  const s = String(text);
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 3)}...`;
}

function parseJsonSafe<T>(raw: string | null): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function rowToTrace(row: RawLabTraceRow): LabToolTraceRecord {
  const source: LabTraceSource = VALID_SOURCES.includes(row.source as LabTraceSource)
    ? (row.source as LabTraceSource)
    : 'ptc';
  return {
    id: row.id,
    timestamp: row.timestamp,
    source,
    toolName: row.tool_name,
    ...(row.agent_name !== null ? { agentName: row.agent_name } : {}),
    ...(row.slot_id !== null ? { slotId: row.slot_id } : {}),
    ...(row.epoch_id !== null ? { epochId: row.epoch_id } : {}),
    ...(row.session_id !== null ? { sessionId: row.session_id } : {}),
    ...(row.language !== null ? { language: row.language } : {}),
    ...(row.code_or_args !== null ? { codeOrArgs: row.code_or_args } : {}),
    ok: row.ok !== 0,
    durationMs: Number(row.duration_ms ?? 0),
    ...(row.output_preview !== null ? { outputPreview: row.output_preview } : {}),
    ...(row.error !== null ? { error: row.error } : {}),
    ...(row.rich_outputs_json ? { richOutputs: parseJsonSafe<LabRichOutput[]>(row.rich_outputs_json) } : {}),
    ...(row.metadata_json ? { metadata: parseJsonSafe<Record<string, unknown>>(row.metadata_json) } : {}),
    createdAt: row.created_at,
  };
}

function percentile(sortedAsc: number[], pct: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0]!;
  const rank = Math.ceil((pct / 100) * sortedAsc.length) - 1;
  const idx = Math.max(0, Math.min(sortedAsc.length - 1, rank));
  return Math.round(sortedAsc[idx]! * 100) / 100;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export class LabTraceStore {
  private schemaReady = false;
  private readonly listeners = new Set<(trace: LabToolTraceRecord) => void>();

  constructor(private readonly db: IDbKernel) {
    this.ensureSchema();
  }

  public onTraceRecorded(listener: (trace: LabToolTraceRecord) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private ensureSchema(): void {
    if (this.schemaReady || this.db.isClosed()) return;
    for (const stmt of LAB_TRACE_SCHEMA_STATEMENTS) {
      this.db.sqlExec(stmt);
    }
    const cols = this.db.sqlQuery<{ name: string }>(`PRAGMA table_info(lab_kernels)`);
    if (cols.length > 0 && !cols.some((c) => c.name === 'enabled')) {
      this.db.sqlExec(`ALTER TABLE lab_kernels ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1`);
    }
    this.seedBuiltinKernels();
    this.schemaReady = true;
  }

  private seedBuiltinKernels(): void {
    const now = Date.now();
    for (const k of BUILTIN_KERNELS) {
      this.db.sqlExec(
        `INSERT OR IGNORE INTO lab_kernels (
          id, name, language, command, args_json, cwd, env_json,
          enabled, persistent_session, allow_bash, allow_network, allow_file_write,
          builtin, description, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          k.id,
          k.name,
          k.language,
          k.command,
          JSON.stringify(k.args),
          k.cwd ?? null,
          k.env ? JSON.stringify(k.env) : null,
          k.enabled ? 1 : 0,
          k.persistentSession ? 1 : 0,
          k.allowBash ? 1 : 0,
          k.allowNetwork ? 1 : 0,
          k.allowFileWrite ? 1 : 0,
          1,
          k.description ?? null,
          now,
          now,
        ]
      );
    }
  }

  public recordTrace(input: LabRecordTraceInput): LabToolTraceRecord {
    this.ensureSchema();
    const now = Date.now();
    const id = input.id?.trim() || makeTraceId();
    const timestamp = typeof input.timestamp === 'number' && Number.isFinite(input.timestamp)
      ? input.timestamp
      : now;
    const createdAt = typeof input.createdAt === 'number' && Number.isFinite(input.createdAt)
      ? input.createdAt
      : now;
    const codeOrArgs = truncateText(input.codeOrArgs, 32_000);
    const outputPreview = truncateText(input.outputPreview, 4_000);
    const error = truncateText(input.error, 4_000);
    const durationMs = Number.isFinite(input.durationMs) ? Math.max(0, input.durationMs) : 0;

    const record: LabToolTraceRecord = {
      id,
      timestamp,
      source: input.source,
      toolName: input.toolName,
      ...(input.agentName !== undefined ? { agentName: input.agentName } : {}),
      ...(input.slotId !== undefined ? { slotId: input.slotId } : {}),
      ...(input.epochId !== undefined ? { epochId: input.epochId } : {}),
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(input.language !== undefined ? { language: input.language } : {}),
      ...(codeOrArgs !== undefined ? { codeOrArgs } : {}),
      ok: Boolean(input.ok),
      durationMs,
      ...(outputPreview !== undefined ? { outputPreview } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(input.richOutputs?.length ? { richOutputs: input.richOutputs } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
      createdAt,
    };

    this.db.sqlExec(
      `INSERT INTO lab_tool_traces (
        id, timestamp, source, tool_name, agent_name, slot_id, epoch_id,
        session_id, language, code_or_args, ok, duration_ms, output_preview,
        error, rich_outputs_json, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        record.timestamp,
        record.source,
        record.toolName,
        record.agentName ?? null,
        record.slotId ?? null,
        record.epochId ?? null,
        record.sessionId ?? null,
        record.language ?? null,
        record.codeOrArgs ?? null,
        record.ok ? 1 : 0,
        record.durationMs,
        record.outputPreview ?? null,
        record.error ?? null,
        record.richOutputs ? JSON.stringify(record.richOutputs) : null,
        record.metadata ? JSON.stringify(record.metadata) : null,
        record.createdAt,
      ]
    );

    for (const listener of Array.from(this.listeners)) {
      try {
        listener(record);
      } catch {
        // ignore listener failure
      }
    }

    return record;
  }

  private buildWhereClause(filter: LabTraceFilter = {}): {
    whereSql: string;
    params: SQLInputValue[];
  } {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (filter.source) {
      clauses.push('source = ?');
      params.push(filter.source);
    }
    if (filter.toolName) {
      clauses.push('tool_name = ?');
      params.push(filter.toolName);
    }
    if (filter.agentName) {
      clauses.push('agent_name = ?');
      params.push(filter.agentName);
    }
    if (filter.slotId) {
      clauses.push('slot_id = ?');
      params.push(filter.slotId);
    }
    if (filter.epochId) {
      clauses.push('epoch_id = ?');
      params.push(filter.epochId);
    }
    if (filter.sessionId) {
      clauses.push('session_id = ?');
      params.push(filter.sessionId);
    }
    if (filter.language) {
      clauses.push('language = ?');
      params.push(filter.language);
    }
    if (typeof filter.ok === 'boolean') {
      clauses.push('ok = ?');
      params.push(filter.ok ? 1 : 0);
    }
    if (typeof filter.sinceTs === 'number' && Number.isFinite(filter.sinceTs)) {
      clauses.push('timestamp >= ?');
      params.push(filter.sinceTs);
    }
    if (typeof filter.untilTs === 'number' && Number.isFinite(filter.untilTs)) {
      clauses.push('timestamp <= ?');
      params.push(filter.untilTs);
    }
    if (filter.search?.trim()) {
      const pattern = `%${filter.search.trim()}%`;
      clauses.push(
        '(tool_name LIKE ? OR COALESCE(agent_name, \'\') LIKE ? OR COALESCE(code_or_args, \'\') LIKE ? OR COALESCE(output_preview, \'\') LIKE ? OR COALESCE(error, \'\') LIKE ?)'
      );
      params.push(pattern, pattern, pattern, pattern, pattern);
    }

    return {
      whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
      params,
    };
  }

  public listTraces(filter: LabTraceFilter = {}): LabToolTraceRecord[] {
    this.ensureSchema();
    const { whereSql, params } = this.buildWhereClause(filter);
    const order = filter.order === 'asc' ? 'ASC' : 'DESC';
    const limit = Math.max(1, Math.min(2000, Math.floor(filter.limit ?? 100)));
    const offset = Math.max(0, Math.floor(filter.offset ?? 0));

    const rows = this.db.sqlQuery<RawLabTraceRow>(
      `SELECT * FROM lab_tool_traces ${whereSql} ORDER BY timestamp ${order}, created_at ${order} LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
    return rows.map(rowToTrace);
  }

  public countTraces(filter: LabTraceFilter = {}): number {
    this.ensureSchema();
    const { whereSql, params } = this.buildWhereClause(filter);
    const rows = this.db.sqlQuery<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM lab_tool_traces ${whereSql}`,
      params
    );
    return Number(rows[0]?.cnt ?? 0);
  }

  public clearTraces(filter: LabTraceFilter = {}): { deleted: number } {
    this.ensureSchema();
    const { whereSql, params } = this.buildWhereClause(filter);
    const res = this.db.sqlExec(`DELETE FROM lab_tool_traces ${whereSql}`, params);
    return { deleted: Number(res.changes ?? 0) };
  }

  public computeAnalytics(filter: LabTraceFilter = {}): LabAnalyticsReport {
    this.ensureSchema();
    const { whereSql, params } = this.buildWhereClause(filter);
    const rows = this.db.sqlQuery<RawLabTraceRow>(
      `SELECT * FROM lab_tool_traces ${whereSql} ORDER BY timestamp ASC, created_at ASC LIMIT 10000`,
      params
    );
    const traces = rows.map(rowToTrace);
    const totalCalls = traces.length;

    if (totalCalls === 0) {
      return {
        totalCalls: 0,
        successCalls: 0,
        errorCalls: 0,
        successRate: 0,
        avgDurationMs: 0,
        p50DurationMs: 0,
        p95DurationMs: 0,
        byTool: [],
        byAgent: [],
        bySource: [],
        timeSeries: [],
        slowestCalls: [],
        recentErrors: [],
      };
    }

    let successCalls = 0;
    let totalDuration = 0;
    const allDurations: number[] = [];

    const toolMap = new Map<string, LabToolTraceRecord[]>();
    const agentMap = new Map<string, LabToolTraceRecord[]>();
    const sourceMap = new Map<LabTraceSource, LabToolTraceRecord[]>();

    for (const t of traces) {
      if (t.ok) successCalls += 1;
      totalDuration += t.durationMs;
      allDurations.push(t.durationMs);

      const toolArr = toolMap.get(t.toolName) ?? [];
      toolArr.push(t);
      toolMap.set(t.toolName, toolArr);

      if (t.agentName) {
        const agentArr = agentMap.get(t.agentName) ?? [];
        agentArr.push(t);
        agentMap.set(t.agentName, agentArr);
      }

      const srcArr = sourceMap.get(t.source) ?? [];
      srcArr.push(t);
      sourceMap.set(t.source, srcArr);
    }

    allDurations.sort((a, b) => a - b);
    const errorCalls = totalCalls - successCalls;

    const byTool: LabToolBreakdown[] = Array.from(toolMap.entries())
      .map(([toolName, items]) => {
        const succ = items.filter((i) => i.ok).length;
        const durs = items.map((i) => i.durationMs).sort((a, b) => a - b);
        const sum = durs.reduce((acc, v) => acc + v, 0);
        return {
          toolName,
          totalCalls: items.length,
          successCalls: succ,
          errorCalls: items.length - succ,
          successRate: round4(succ / items.length),
          avgDurationMs: round2(sum / items.length),
          p95DurationMs: percentile(durs, 95),
        };
      })
      .sort((a, b) => b.totalCalls - a.totalCalls || a.toolName.localeCompare(b.toolName));

    const byAgent: LabAgentBreakdown[] = Array.from(agentMap.entries())
      .map(([agentName, items]) => {
        const succ = items.filter((i) => i.ok).length;
        const sum = items.reduce((acc, i) => acc + i.durationMs, 0);
        return {
          agentName,
          totalCalls: items.length,
          successCalls: succ,
          errorCalls: items.length - succ,
          successRate: round4(succ / items.length),
          avgDurationMs: round2(sum / items.length),
        };
      })
      .sort((a, b) => b.totalCalls - a.totalCalls || a.agentName.localeCompare(b.agentName));

    const bySource: LabSourceBreakdown[] = Array.from(sourceMap.entries())
      .map(([source, items]) => {
        const succ = items.filter((i) => i.ok).length;
        const sum = items.reduce((acc, i) => acc + i.durationMs, 0);
        return {
          source,
          totalCalls: items.length,
          successCalls: succ,
          errorCalls: items.length - succ,
          successRate: round4(succ / items.length),
          avgDurationMs: round2(sum / items.length),
        };
      })
      .sort((a, b) => b.totalCalls - a.totalCalls);

    const minTs = traces[0]!.timestamp;
    const maxTs = traces[traces.length - 1]!.timestamp;
    const span = Math.max(1, maxTs - minTs);
    const bucketSize = span <= 60_000 ? 10_000 : span <= 3_600_000 ? 60_000 : Math.ceil(span / 16);
    const bucketMap = new Map<number, LabToolTraceRecord[]>();
    for (const t of traces) {
      const bStart = Math.floor(t.timestamp / bucketSize) * bucketSize;
      const arr = bucketMap.get(bStart) ?? [];
      arr.push(t);
      bucketMap.set(bStart, arr);
    }
    const timeSeries: LabTimeSeriesBucket[] = Array.from(bucketMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([bucketStartTs, items]) => {
        const errs = items.filter((i) => !i.ok).length;
        const sum = items.reduce((acc, i) => acc + i.durationMs, 0);
        return {
          bucketStartTs,
          label: new Date(bucketStartTs).toISOString(),
          totalCalls: items.length,
          errorCalls: errs,
          avgDurationMs: round2(sum / items.length),
        };
      });

    const slowestCalls = traces
      .slice()
      .sort((a, b) => b.durationMs - a.durationMs || b.timestamp - a.timestamp)
      .slice(0, 10);

    const recentErrors = traces
      .filter((t) => !t.ok)
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, 10);

    return {
      totalCalls,
      successCalls,
      errorCalls,
      successRate: round4(successCalls / totalCalls),
      avgDurationMs: round2(totalDuration / totalCalls),
      p50DurationMs: percentile(allDurations, 50),
      p95DurationMs: percentile(allDurations, 95),
      byTool,
      byAgent,
      bySource,
      timeSeries,
      slowestCalls,
      recentErrors,
    };
  }

  // ---------- Custom Kernels (lab_kernels) ----------

  public listKernels(): LabKernelSpec[] {
    this.ensureSchema();
    const rows = this.db.sqlQuery<RawLabKernelRow>(
      `SELECT * FROM lab_kernels ORDER BY builtin DESC, created_at ASC, rowid ASC`
    );
    return rows.map(rowToKernel);
  }

  public getKernel(id: string): LabKernelSpec | null {
    this.ensureSchema();
    const cleanId = String(id ?? '').trim();
    if (!cleanId) return null;
    const rows = this.db.sqlQuery<RawLabKernelRow>(
      `SELECT * FROM lab_kernels WHERE id = ? LIMIT 1`,
      [cleanId]
    );
    return rows[0] ? rowToKernel(rows[0]) : null;
  }

  public upsertKernel(input: LabKernelUpsertInput): LabKernelSpec {
    this.ensureSchema();
    const id = String(input.id ?? '').trim();
    if (!KERNEL_ID_RE.test(id)) {
      throw new Error(`Invalid kernel id "${id}": must match ^[a-z0-9][a-z0-9-]*$`);
    }
    const name = String(input.name ?? '').trim();
    if (!name) {
      throw new Error('Kernel name must not be empty');
    }
    const language = String(input.language ?? '').trim().toLowerCase();
    if (!language) {
      throw new Error('Kernel language must not be empty');
    }
    const command = String(input.command ?? '').trim();
    if (!command) {
      throw new Error('Kernel command must not be empty');
    }
    const args = Array.isArray(input.args) ? input.args.map((a) => String(a)) : [];
    const cwd = typeof input.cwd === 'string' && input.cwd.trim() ? input.cwd.trim() : undefined;
    let env: Record<string, string> | undefined;
    let envTransportEnabled: boolean | undefined;
    if (input.env && typeof input.env === 'object' && !Array.isArray(input.env)) {
      env = {};
      for (const [k, v] of Object.entries(input.env)) {
        const key = k.trim();
        if (!key) continue;
        if (key === ENV_ENABLED_TRANSPORT_KEY) {
          const val = String(v).trim().toLowerCase();
          if (val === 'false' || val === '0') envTransportEnabled = false;
          else if (val === 'true' || val === '1') envTransportEnabled = true;
          continue;
        }
        env[key] = String(v);
      }
      if (Object.keys(env).length === 0) env = undefined;
    }
    const description =
      typeof input.description === 'string' && input.description.trim()
        ? input.description.trim()
        : undefined;

    const existing = this.getKernel(id);
    const now = Date.now();
    const enabled =
      typeof input.enabled === 'boolean'
        ? input.enabled
        : typeof envTransportEnabled === 'boolean'
          ? envTransportEnabled
          : (existing?.enabled ?? true);
    const persistentSession =
      typeof input.persistentSession === 'boolean'
        ? input.persistentSession
        : (existing?.persistentSession ?? true);
    const allowBash =
      typeof input.allowBash === 'boolean'
        ? input.allowBash
        : (existing?.allowBash ?? true);
    const allowNetwork =
      typeof input.allowNetwork === 'boolean'
        ? input.allowNetwork
        : (existing?.allowNetwork ?? true);
    const allowFileWrite =
      typeof input.allowFileWrite === 'boolean'
        ? input.allowFileWrite
        : (existing?.allowFileWrite ?? true);
    const builtin = existing?.builtin ?? false;
    const createdAt = existing?.createdAt ?? now;

    this.db.sqlExec(
      `INSERT INTO lab_kernels (
        id, name, language, command, args_json, cwd, env_json,
        enabled, persistent_session, allow_bash, allow_network, allow_file_write,
        builtin, description, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        language = excluded.language,
        command = excluded.command,
        args_json = excluded.args_json,
        cwd = excluded.cwd,
        env_json = excluded.env_json,
        enabled = excluded.enabled,
        persistent_session = excluded.persistent_session,
        allow_bash = excluded.allow_bash,
        allow_network = excluded.allow_network,
        allow_file_write = excluded.allow_file_write,
        description = excluded.description,
        updated_at = excluded.updated_at`,
      [
        id,
        name,
        language,
        command,
        JSON.stringify(args),
        cwd ?? null,
        env ? JSON.stringify(env) : null,
        enabled ? 1 : 0,
        persistentSession ? 1 : 0,
        allowBash ? 1 : 0,
        allowNetwork ? 1 : 0,
        allowFileWrite ? 1 : 0,
        builtin ? 1 : 0,
        description ?? null,
        createdAt,
        now,
      ]
    );

    return this.getKernel(id)!;
  }

  public setKernelEnabled(id: string, enabled: boolean): LabKernelSpec {
    this.ensureSchema();
    const cleanId = String(id ?? '').trim();
    const existing = this.getKernel(cleanId);
    if (!existing) {
      throw new Error(`Kernel not found: ${cleanId}`);
    }
    return this.upsertKernel({
      id: existing.id,
      name: existing.name,
      language: existing.language,
      command: existing.command,
      args: existing.args,
      cwd: existing.cwd,
      env: existing.env,
      enabled,
      persistentSession: existing.persistentSession,
      allowBash: existing.allowBash,
      allowNetwork: existing.allowNetwork,
      allowFileWrite: existing.allowFileWrite,
      description: existing.description,
    });
  }

  public deleteKernel(id: string): { deleted: boolean; id: string } {
    this.ensureSchema();
    const cleanId = String(id ?? '').trim();
    if (!cleanId) {
      throw new Error('Kernel id must not be empty');
    }
    const existing = this.getKernel(cleanId);
    if (!existing) {
      return { deleted: false, id: cleanId };
    }
    if (existing.builtin) {
      throw new Error(`Cannot delete builtin kernel: ${cleanId}`);
    }
    const res = this.db.sqlExec(`DELETE FROM lab_kernels WHERE id = ?`, [cleanId]);
    return { deleted: Number(res.changes ?? 0) > 0, id: cleanId };
  }

  // ---------- 2D Modification Volume Change Series ----------

  public computeChangeSeries(daysInput?: number): LabChangeSeriesReport {
    this.ensureSchema();
    const days = daysInput === 7 || daysInput === 14 || daysInput === 30
      ? daysInput
      : typeof daysInput === 'number' && Number.isFinite(daysInput) && daysInput >= 1 && daysInput <= 90
        ? Math.floor(daysInput)
        : 14;

    const DAY_MS = 86_400_000;
    const now = Date.now();
    const todayUtcStart = Math.floor(now / DAY_MS) * DAY_MS;
    const startTs = todayUtcStart - (days - 1) * DAY_MS;
    const endTs = todayUtcStart + DAY_MS - 1;

    const bucketMap = new Map<string, LabChangeSeriesBucket>();
    const buckets: LabChangeSeriesBucket[] = [];
    for (let i = 0; i < days; i++) {
      const dayTs = startTs + i * DAY_MS;
      const date = new Date(dayTs).toISOString().slice(0, 10);
      const bucket: LabChangeSeriesBucket = {
        date,
        label: date.slice(5), // MM-DD
        added: 0,
        deleted: 0,
        net: 0,
        events: 0,
      };
      bucketMap.set(date, bucket);
      buckets.push(bucket);
    }

    const countLines = (text: string | undefined): number => {
      if (!text) return 0;
      const trimmed = text.trim();
      if (!trimmed) return 0;
      return Math.min(500, trimmed.split(/\r?\n/).length);
    };

    const deleteToolRe = /(delete|remove|clear|purge|rm|close|reset|detach|archive)/i;

    const rows = this.db.sqlQuery<RawLabTraceRow>(
      `SELECT * FROM lab_tool_traces WHERE timestamp >= ? AND timestamp <= ? ORDER BY timestamp ASC LIMIT 20000`,
      [startTs, endTs]
    );

    for (const raw of rows) {
      const trace = rowToTrace(raw);
      const dateKey = new Date(trace.timestamp).toISOString().slice(0, 10);
      const bucket = bucketMap.get(dateKey);
      if (!bucket) continue;

      let added = 0;
      let deleted = 0;
      const meta = trace.metadata;
      const metaAdded =
        typeof meta?.added === 'number' && Number.isFinite(meta.added)
          ? Math.max(0, Math.round(meta.added))
          : typeof meta?.linesAdded === 'number' && Number.isFinite(meta.linesAdded)
            ? Math.max(0, Math.round(meta.linesAdded))
            : null;
      const metaDeleted =
        typeof meta?.deleted === 'number' && Number.isFinite(meta.deleted)
          ? Math.max(0, Math.round(meta.deleted))
          : typeof meta?.linesDeleted === 'number' && Number.isFinite(meta.linesDeleted)
            ? Math.max(0, Math.round(meta.linesDeleted))
            : null;

      if (metaAdded !== null || metaDeleted !== null) {
        added = metaAdded ?? 0;
        deleted = metaDeleted ?? 0;
      } else {
        const text = trace.codeOrArgs ?? '';
        const diffAddMatches = text.match(/^\+[^+]/gm);
        const diffDelMatches = text.match(/^-[^-]/gm);
        if ((diffAddMatches && diffAddMatches.length > 0) || (diffDelMatches && diffDelMatches.length > 0)) {
          added = diffAddMatches ? diffAddMatches.length : 0;
          deleted = diffDelMatches ? diffDelMatches.length : 0;
        } else if (deleteToolRe.test(trace.toolName)) {
          deleted = Math.max(1, countLines(trace.codeOrArgs));
        } else {
          added = Math.max(1, countLines(trace.codeOrArgs ?? trace.outputPreview));
        }
      }

      bucket.added += added;
      bucket.deleted += deleted;
      bucket.events += 1;
    }

    // Also incorporate DbKernel workspace node activity when available
    try {
      const nodeRows = this.db.sqlQuery<{ created_at: number; updated_at: number; props_json: string }>(
        `SELECT created_at, updated_at, props_json FROM nodes WHERE updated_at >= ? AND updated_at <= ? LIMIT 10000`,
        [startTs, endTs]
      );
      for (const n of nodeRows) {
        const dateKey = new Date(n.updated_at).toISOString().slice(0, 10);
        const bucket = bucketMap.get(dateKey);
        if (!bucket) continue;
        const props = parseJsonSafe<Record<string, unknown>>(n.props_json);
        if (props?.archived === true || props?.deleted === true) {
          bucket.deleted += 1;
        } else {
          bucket.added += 1;
        }
        bucket.events += 1;
      }
    } catch {
      // Ignore if DbKernel does not expose nodes table
    }

    let totalAdded = 0;
    let totalDeleted = 0;
    for (const b of buckets) {
      b.net = b.added - b.deleted;
      totalAdded += b.added;
      totalDeleted += b.deleted;
    }

    return {
      days,
      buckets,
      totals: {
        added: totalAdded,
        deleted: totalDeleted,
        net: totalAdded - totalDeleted,
      },
    };
  }
}
