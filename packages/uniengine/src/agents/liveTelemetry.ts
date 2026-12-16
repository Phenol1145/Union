/**
 * Live Telemetry Builder — Real telemetry from SessionMetaEngine + UsageLedger
 *
 * Pure module (ZERO bare node:fs, ZERO bare fetch):
 * - Filters out legacy demo seed sessions (`DEMO_SEED_AGENT_IDS`).
 * - Projects non-archived `SessionMetaEngine` slots, messages, epochs, and
 *   supervision events into `AgentTelemetrySessionView`.
 * - Joins real token consumption and recent throughput (tokens/sec) from
 *   `llm_usage_ledger` via `IDbKernel.sqlQuery`.
 */
import type { IDbKernel } from '../kernels/db/index.js';
import type { AgentTelemetrySessionView } from '../gateway/index.js';
import type {
  MetaMessage,
  SessionEpoch,
  SessionGanttSpan,
  SessionMetaEngine,
  SessionSlotDetail,
  SupervisionEvent,
} from './sessionMeta.js';

export const DEMO_SEED_AGENT_IDS = new Set<string>([
  'agent_union_default_01',
  'agent_union_default_02',
]);

export interface LiveTelemetryGlobalStats {
  activeSessionCount: number;
  totalSessionCount: number;
  totalTokens: number;
  tokensPerSec: number;
  totalMemoryBytes: number;
}

export interface BuildLiveMetaTelemetryParams {
  sessionMeta?: SessionMetaEngine;
  db?: IDbKernel;
  legacySessions?: AgentTelemetrySessionView[];
  agentId?: string;
  nowMs?: number;
}

export interface BuildLiveMetaTelemetryResult {
  sessions: AgentTelemetrySessionView[];
  global: LiveTelemetryGlobalStats;
}

interface SlotUsageAggRow {
  slot_id: string | null;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

interface RecentTokensRow {
  recent_tokens: number;
}

interface TokenTotals {
  input: number;
  output: number;
  total: number;
}

const MAX_LOG_LINES = 120;
const MAX_GANTT_SPANS = 500;
const OBJECTIVE_MAX_LEN = 140;
const LOG_CONTENT_MAX_LEN = 200;
const SPAN_LABEL_MAX_LEN = 56;
const RECENT_WINDOW_MS = 60_000;

function safeNonNegInt(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

function truncateSingleLine(raw: string | undefined | null, maxLen: number): string {
  if (!raw) return '';
  const single = String(raw).replace(/\s+/g, ' ').trim();
  if (!single) return '';
  if (single.length <= maxLen) return single;
  return `${single.slice(0, Math.max(1, maxLen - 3))}...`;
}

function formatTimeHms(tsMs: number): string {
  const d = new Date(Number.isFinite(tsMs) && tsMs > 0 ? tsMs : Date.now());
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function resolveModelLabel(epoch: SessionEpoch): string {
  const provider = epoch.spec?.model?.provider?.trim();
  const modelId = epoch.spec?.model?.modelId?.trim();
  if (provider && modelId) {
    return `${provider}/${modelId}`;
  }
  if (modelId) return modelId;
  if (epoch.spec?.presetId?.trim()) return epoch.spec.presetId.trim();
  return 'SessionSlot';
}

function mapSlotStatus(rawStatus: string): 'BUSY' | 'ERROR' | 'IDLE' {
  if (rawStatus === 'RUNNING') return 'BUSY';
  if (rawStatus === 'CRASHED' || rawStatus === 'FAILED') return 'ERROR';
  return 'IDLE';
}

function queryLedgerUsageBySlot(
  db: IDbKernel | undefined,
  agentId?: string
): Map<string, TokenTotals> {
  const map = new Map<string, TokenTotals>();
  if (!db) return map;
  try {
    if (typeof db.isClosed === 'function' && db.isClosed()) {
      return map;
    }
    const rows =
      agentId !== undefined
        ? db.sqlQuery<SlotUsageAggRow>(
            `SELECT
               slot_id,
               COALESCE(SUM(input_tokens), 0) AS input_tokens,
               COALESCE(SUM(output_tokens), 0) AS output_tokens,
               COALESCE(SUM(total_tokens), 0) AS total_tokens
             FROM llm_usage_ledger
             WHERE slot_id = ?
             GROUP BY slot_id`,
            [agentId]
          )
        : db.sqlQuery<SlotUsageAggRow>(
            `SELECT
               slot_id,
               COALESCE(SUM(input_tokens), 0) AS input_tokens,
               COALESCE(SUM(output_tokens), 0) AS output_tokens,
               COALESCE(SUM(total_tokens), 0) AS total_tokens
             FROM llm_usage_ledger
             WHERE slot_id IS NOT NULL AND slot_id != ''
             GROUP BY slot_id`
          );

    for (const row of rows) {
      const slotId = typeof row.slot_id === 'string' ? row.slot_id.trim() : '';
      if (!slotId) continue;
      const input = safeNonNegInt(row.input_tokens);
      const output = safeNonNegInt(row.output_tokens);
      const total = safeNonNegInt(row.total_tokens) || input + output;
      map.set(slotId, { input, output, total });
    }
  } catch {
    // Table may not exist yet on fresh DB; fall back gracefully.
  }
  return map;
}

function queryRecentTokensPerSec(
  db: IDbKernel | undefined,
  nowMs: number,
  agentId?: string
): number {
  if (!db) return 0;
  try {
    if (typeof db.isClosed === 'function' && db.isClosed()) {
      return 0;
    }
    const sinceMs = Math.max(0, nowMs - RECENT_WINDOW_MS);
    const rows =
      agentId !== undefined
        ? db.sqlQuery<RecentTokensRow>(
            `SELECT COALESCE(SUM(total_tokens), 0) AS recent_tokens
             FROM llm_usage_ledger
             WHERE ts >= ? AND slot_id = ?`,
            [sinceMs, agentId]
          )
        : db.sqlQuery<RecentTokensRow>(
            `SELECT COALESCE(SUM(total_tokens), 0) AS recent_tokens
             FROM llm_usage_ledger
             WHERE ts >= ?`,
            [sinceMs]
          );
    const recentTokens = safeNonNegInt(rows[0]?.recent_tokens);
    if (recentTokens <= 0) return 0;
    return Math.round((recentTokens / (RECENT_WINDOW_MS / 1000)) * 10) / 10;
  } catch {
    return 0;
  }
}

function fallbackUsageFromDetail(detail: SessionSlotDetail): TokenTotals {
  let input = 0;
  let output = 0;
  let total = 0;

  for (const epoch of detail.allEpochs) {
    if (epoch.usage) {
      const eIn = safeNonNegInt(epoch.usage.promptTokens);
      const eOut = safeNonNegInt(epoch.usage.completionTokens);
      const eTot = safeNonNegInt(epoch.usage.totalTokens) || eIn + eOut;
      if (eTot > 0) {
        input += eIn;
        output += eOut;
        total += eTot;
        continue;
      }
    }
    for (const msg of epoch.messages ?? []) {
      if (!msg.usage) continue;
      const mIn = safeNonNegInt(msg.usage.promptTokens);
      const mOut = safeNonNegInt(msg.usage.completionTokens);
      const mTot = safeNonNegInt(msg.usage.totalTokens) || mIn + mOut;
      input += mIn;
      output += mOut;
      total += mTot;
    }
  }

  return { input, output, total: total || input + output };
}

function resolveCurrentObjective(detail: SessionSlotDetail): string {
  const messages = detail.activeEpoch.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg && msg.role === 'user') {
      const text = truncateSingleLine(msg.content, OBJECTIVE_MAX_LEN);
      if (text) return text;
    }
  }
  const slotWithDesc = detail.slot as unknown as { description?: string };
  if (typeof slotWithDesc.description === 'string') {
    const desc = truncateSingleLine(slotWithDesc.description, OBJECTIVE_MAX_LEN);
    if (desc) return desc;
  }
  return '等待指令';
}

function formatMessageRoleTag(msg: MetaMessage): string {
  if (msg.role === 'user') return '用户';
  if (msg.role === 'thinking' || msg.step === 'thinking') return '思考';
  if (msg.role === 'tool' || msg.step === 'tool_call') return '工具';
  if (msg.role === 'assistant') return '助手';
  if (msg.role === 'steer') return '转向';
  if (msg.role === 'system') return '系统';
  if (msg.role === 'exit') return '退出';
  return '消息';
}

function buildLogsForSlot(detail: SessionSlotDetail): string[] {
  const entries: Array<{ ts: number; order: number; line: string }> = [];
  let order = 0;

  for (const msg of detail.activeEpoch.messages ?? []) {
    const text = truncateSingleLine(msg.content, LOG_CONTENT_MAX_LEN);
    if (!text) continue;
    const tag = formatMessageRoleTag(msg);
    entries.push({
      ts: msg.timestamp || detail.activeEpoch.createdAt,
      order: order++,
      line: `[${formatTimeHms(msg.timestamp || detail.activeEpoch.createdAt)}] [${tag}] ${text}`,
    });
  }

  for (const ev of detail.supervisionEvents ?? []) {
    const summary = truncateSingleLine(ev.summary, LOG_CONTENT_MAX_LEN);
    const label = summary ? `${ev.kind}: ${summary}` : ev.kind;
    entries.push({
      ts: ev.timestamp || detail.slot.createdAt,
      order: order++,
      line: `[${formatTimeHms(ev.timestamp || detail.slot.createdAt)}] [纪元] ${label}`,
    });
  }

  entries.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.order - b.order));
  return entries.slice(-MAX_LOG_LINES).map((e) => e.line);
}

function buildGanttSpansForSlot(
  detail: SessionSlotDetail,
  modelLabel: string
): AgentTelemetrySessionView['ganttSpans'] {
  const existing: SessionGanttSpan[] = detail.activeEpoch.ganttSpans ?? [];
  if (existing.length > 0) {
    return existing.slice(-MAX_GANTT_SPANS).map((span, idx) => {
      const startMs = Number.isFinite(span.startMs) ? span.startMs : detail.activeEpoch.createdAt;
      const rawEnd = Number.isFinite(span.endMs) ? span.endMs : startMs + 1;
      const endMs = Math.max(startMs + 1, rawEnd);
      const durationMs =
        typeof span.durationMs === 'number' && Number.isFinite(span.durationMs) && span.durationMs > 0
          ? span.durationMs
          : Math.max(1, endMs - startMs);
      return {
        id: span.id || `span_${detail.activeEpoch.epochId}_${idx}`,
        track: span.track || 'reasoning',
        label: truncateSingleLine(span.label, SPAN_LABEL_MAX_LEN) || 'step',
        startMs,
        endMs,
        durationMs,
        ...(span.tokens !== undefined ? { tokens: span.tokens } : {}),
        ...(span.stepIndex !== undefined ? { stepIndex: span.stepIndex } : {}),
        ...(span.metadata ? { metadata: span.metadata } : {}),
      };
    });
  }

  const messages = detail.activeEpoch.messages ?? [];
  const spans: AgentTelemetrySessionView['ganttSpans'] = [];
  let cursorStartMs = detail.activeEpoch.createdAt;
  let spanIdx = 0;

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg) continue;
    const msgTs = Number.isFinite(msg.timestamp) && msg.timestamp > 0 ? msg.timestamp : cursorStartMs;

    if (msg.role === 'user' || msg.role === 'steer') {
      cursorStartMs = msgTs;
      continue;
    }

    if (msg.role === 'thinking' || msg.step === 'thinking') {
      const startMs = Math.min(cursorStartMs, msgTs);
      const endMs = Math.max(startMs + 1, msgTs);
      spans.push({
        id: `span_${msg.id || `${detail.activeEpoch.epochId}_r_${spanIdx}`}`,
        track: 'reasoning',
        label: truncateSingleLine(msg.content, SPAN_LABEL_MAX_LEN) || '思考推理',
        startMs,
        endMs,
        durationMs: Math.max(1, endMs - startMs),
      });
      cursorStartMs = endMs;
      spanIdx += 1;
      continue;
    }

    if (msg.role === 'tool' || msg.step === 'tool_call') {
      const startMs = Math.min(cursorStartMs, msgTs);
      const endMs = Math.max(startMs + 1, msgTs);
      spans.push({
        id: `span_${msg.id || `${detail.activeEpoch.epochId}_t_${spanIdx}`}`,
        track: 'tool',
        label: truncateSingleLine(msg.content, SPAN_LABEL_MAX_LEN) || '工具调用',
        startMs,
        endMs,
        durationMs: Math.max(1, endMs - startMs),
      });
      cursorStartMs = endMs;
      spanIdx += 1;
      continue;
    }

    if (msg.role === 'assistant') {
      const startMs = Math.min(cursorStartMs, msgTs);
      const endMs = Math.max(startMs + 1, msgTs);
      spans.push({
        id: `span_${msg.id || `${detail.activeEpoch.epochId}_a_${spanIdx}`}`,
        track: 'reply',
        label: truncateSingleLine(msg.content, SPAN_LABEL_MAX_LEN) || '助手回复',
        startMs,
        endMs,
        durationMs: Math.max(1, endMs - startMs),
      });
      cursorStartMs = endMs;
      spanIdx += 1;
    }
  }

  if (spans.length === 0) {
    const startMs = detail.activeEpoch.createdAt || detail.slot.createdAt;
    const endMs = Math.max(startMs + 1, detail.slot.updatedAt || startMs + 1);
    spans.push({
      id: `span_epoch_${detail.activeEpoch.epochId}`,
      track: 'context',
      label: truncateSingleLine(`Epoch #${detail.activeEpoch.epochNumber} (${modelLabel})`, SPAN_LABEL_MAX_LEN),
      startMs,
      endMs,
      durationMs: Math.max(1, endMs - startMs),
    });
  }

  return spans.slice(-MAX_GANTT_SPANS);
}

function computeLastActiveMs(detail: SessionSlotDetail): number {
  let latest = Math.max(detail.slot.createdAt || 0, detail.slot.updatedAt || 0);
  for (const msg of detail.activeEpoch.messages ?? []) {
    if (typeof msg.timestamp === 'number' && msg.timestamp > latest) {
      latest = msg.timestamp;
    }
  }
  for (const ev of detail.supervisionEvents ?? []) {
    if (typeof ev.timestamp === 'number' && ev.timestamp > latest) {
      latest = ev.timestamp;
    }
  }
  return latest;
}

function buildSessionViewFromSlotDetail(
  detail: SessionSlotDetail,
  ledgerTokens: TokenTotals | undefined
): AgentTelemetrySessionView {
  const modelLabel = resolveModelLabel(detail.activeEpoch);
  const totalTokens = ledgerTokens ?? fallbackUsageFromDetail(detail);

  let totalMessageChars = 0;
  for (const msg of detail.activeEpoch.messages ?? []) {
    if (typeof msg.content === 'string') {
      totalMessageChars += msg.content.length;
    }
  }
  const memoryBytesEst = Math.max(4096, totalMessageChars * 4);
  const logs = buildLogsForSlot(detail);
  const ganttSpans = buildGanttSpansForSlot(detail, modelLabel);

  return {
    agentId: detail.slot.slotId,
    displayName: detail.slot.name || detail.slot.slotId,
    agentTypeName: modelLabel,
    startedAtMs: detail.slot.createdAt,
    lastActiveMs: computeLastActiveMs(detail),
    status: mapSlotStatus(detail.slot.status),
    currentObjective: resolveCurrentObjective(detail),
    totalTokens,
    memoryBytesEst,
    ganttSpanCount: ganttSpans.length,
    ganttSpans,
    fileChanges: [],
    logs,
  };
}

export function buildLiveMetaTelemetry(
  params: BuildLiveMetaTelemetryParams
): BuildLiveMetaTelemetryResult {
  const { sessionMeta, db, legacySessions = [], agentId } = params;
  const nowMs =
    typeof params.nowMs === 'number' && Number.isFinite(params.nowMs) && params.nowMs > 0
      ? params.nowMs
      : Date.now();

  const mergedById = new Map<string, AgentTelemetrySessionView>();

  // 1. Keep non-demo, non-archived legacy sessions first (sessionMeta takes precedence below)
  for (const session of legacySessions) {
    if (!session || !session.agentId) continue;
    if (DEMO_SEED_AGENT_IDS.has(session.agentId)) continue;
    if (session.status === 'LOST_BUFFER') continue;
    if (agentId !== undefined && session.agentId !== agentId) continue;
    mergedById.set(session.agentId, session);
  }

  // 2. Project live SessionMetaEngine slots + UsageLedger rows
  if (sessionMeta) {
    const ledgerBySlot = queryLedgerUsageBySlot(db, agentId);
    let slotSummaries = [] as ReturnType<SessionMetaEngine['listSlots']>;
    try {
      slotSummaries = sessionMeta.listSlots({ includeArchived: false });
    } catch {
      slotSummaries = [];
    }

    for (const summary of slotSummaries) {
      const slotId = summary.slot.slotId;
      if (DEMO_SEED_AGENT_IDS.has(slotId)) continue;
      if (agentId !== undefined && slotId !== agentId) continue;
      try {
        const detail = sessionMeta.getSlot(slotId);
        const view = buildSessionViewFromSlotDetail(detail, ledgerBySlot.get(slotId));
        mergedById.set(slotId, view);
      } catch {
        // Skip slots that could not be loaded cleanly.
      }
    }
  }

  // 3. Sort by lastActiveMs descending
  const sessions = Array.from(mergedById.values()).sort(
    (a, b) => (b.lastActiveMs || 0) - (a.lastActiveMs || 0)
  );

  // 4. Compute honest global stats
  let activeSessionCount = 0;
  let totalTokens = 0;
  let totalMemoryBytes = 0;

  for (const s of sessions) {
    if (s.status === 'BUSY') {
      activeSessionCount += 1;
    }
    totalTokens += safeNonNegInt(s.totalTokens?.total);
    totalMemoryBytes += safeNonNegInt(s.memoryBytesEst);
  }

  const tokensPerSec = queryRecentTokensPerSec(db, nowMs, agentId);

  return {
    sessions,
    global: {
      activeSessionCount,
      totalSessionCount: sessions.length,
      totalTokens,
      tokensPerSec,
      totalMemoryBytes,
    },
  };
}
