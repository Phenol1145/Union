import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import {
  GatewayRemoteClient,
  type DshStatusSnapshot,
} from '@uni/gateway-client';
import type {
  GlobalTelemetryStats,
  MemoryGraphRow,
  PersistedMemoryEntryView,
  TelemetrySessionView,
  TelemetrySnapshot,
  WordFrequency,
} from './types';
import { tokenizeForWordCloud } from './wordcloudHelpers';

/**
 * UniAgents 遥测数据源（薄客户端）
 *
 * - 数据通道：GatewayRemoteClient.agents.getTelemetry（UniEngine Server）
 * - Phase 3C 持久化记忆：启动与重连后自动经 db.queryMemory 拉取历史记忆，
 *   并经 pointer.cypher 检视 agent.memory_group -> CONTAINS -> agent.memory 图谱
 * - 配置：uniagents.serverUrl，缺省回落 unimap.serverUrl，均未显式配置时
 *   经 discovery 自动发现活跃实例（UNI_SERVER_URL → ~/.union/active-server.json → 默认）
 * - 词云 / 文件热力图为纯前端呈现计算（与 TelemetryCollector 同算法的前端移植）
 */

export const CLIENT_ID = `vscode-uniagents-${crypto.randomUUID().slice(0, 8)}`;

export const MEMORY_GRAPH_CYPHER =
  'MATCH (g:agent.memory_group)-[:CONTAINS]->(m:agent.memory) RETURN g.label, m.id, m.label LIMIT 50';

const MEMORY_SYNC_INTERVAL_MS = 10_000;

export function serverUrlFromConfig(): string {
  const own = vscode.workspace.getConfiguration('uniagents').get<string>('serverUrl');
  const trimmed = (own ?? '').trim();
  if (trimmed) return trimmed;
  const shared = vscode.workspace.getConfiguration('unimap').get<string>('serverUrl');
  // 未显式配置 → 'auto'：自动发现活跃实例（uni server use 切换无缝跟随）
  return (shared ?? '').trim() || 'auto';
}

let client: GatewayRemoteClient | null = null;
let cachedPersistedMemories: PersistedMemoryEntryView[] = [];
let memorySyncedForConnection = false;
let lastMemorySyncMs = 0;

export function gatewayClient(): GatewayRemoteClient {
  if (!client) {
    client = new GatewayRemoteClient({ serverUrl: serverUrlFromConfig(), client: CLIENT_ID });
  }
  return client;
}

export function resetGatewayClient(): GatewayRemoteClient {
  client?.dispose();
  client = null;
  // 重连 / 切换服务端后强制自动重新拉取持久化历史记忆
  memorySyncedForConnection = false;
  lastMemorySyncMs = 0;
  return gatewayClient();
}

function normalizeMemoryEntry(raw: unknown): PersistedMemoryEntryView | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id : '';
  if (!id) return null;
  return {
    id,
    senderId: typeof obj.senderId === 'string' ? obj.senderId : 'unknown',
    receiverId: typeof obj.receiverId === 'string' ? obj.receiverId : undefined,
    visibility: typeof obj.visibility === 'string' ? obj.visibility : undefined,
    topic: typeof obj.topic === 'string' ? obj.topic : '(未分类)',
    content: typeof obj.content === 'string' ? obj.content : '',
    status: typeof obj.status === 'string' ? obj.status : 'ACTIVE',
    createdAt: typeof obj.createdAt === 'number' ? obj.createdAt : 0,
    tags: Array.isArray(obj.tags) ? obj.tags.map(String) : undefined,
    metadata:
      obj.metadata && typeof obj.metadata === 'object'
        ? (obj.metadata as Record<string, unknown>)
        : undefined,
  };
}

/** 经 db.queryMemory 拉取 Phase 3C 跨重启持久化历史记忆 */
export async function fetchPersistedMemories(): Promise<PersistedMemoryEntryView[]> {
  const raw = await gatewayClient().db.queryMemory({});
  const normalized = (Array.isArray(raw) ? raw : [])
    .map(normalizeMemoryEntry)
    .filter((m): m is PersistedMemoryEntryView => m !== null)
    .sort((a, b) => b.createdAt - a.createdAt);
  cachedPersistedMemories = normalized;
  memorySyncedForConnection = true;
  lastMemorySyncMs = Date.now();
  return normalized;
}

/** 获取最近一次拉取的持久化历史记忆缓存 */
export function getCachedPersistedMemories(): PersistedMemoryEntryView[] {
  return cachedPersistedMemories;
}

/** 经 pointer.cypher 检视持久化记忆图谱（agent.memory_group -[:CONTAINS]-> agent.memory） */
export async function queryPersistedMemoryGraph(): Promise<MemoryGraphRow[]> {
  const rows = await gatewayClient().pointer.cypher<Record<string, unknown>>({
    query: MEMORY_GRAPH_CYPHER,
  });
  return (Array.isArray(rows) ? rows : []).map(row => ({
    groupLabel: String(row['g.label'] ?? row.groupLabel ?? '(未分组)'),
    memoryId: String(row['m.id'] ?? row.memoryId ?? ''),
    memoryLabel: String(row['m.label'] ?? row.memoryLabel ?? ''),
  }));
}

/** 拉取一次遥测快照（离线时返回 online=false 空快照；启动与重连后自动拉取 db.queryMemory 持久化历史记忆） */
export async function fetchTelemetrySnapshot(
  options: { forceMemorySync?: boolean } = {}
): Promise<TelemetrySnapshot> {
  const c = gatewayClient();
  try {
    const res = await c.agents.getTelemetry({});
    const needsMemorySync =
      options.forceMemorySync ||
      !memorySyncedForConnection ||
      Date.now() - lastMemorySyncMs >= MEMORY_SYNC_INTERVAL_MS;

    // 归档计数、持久化历史记忆与 DSH 微内核状态并行旁路拉取：单路失败不影响主快照
    const [archived, memories, dshKernel] = await Promise.all([
      c.agents
        .listArchived({})
        .then(r => r.sessions?.length ?? 0)
        .catch(() => 0),
      needsMemorySync
        ? fetchPersistedMemories().catch(() => cachedPersistedMemories)
        : Promise.resolve(cachedPersistedMemories),
      c.agents.meta?.dshInfo
        ? c.agents.meta.dshInfo({}).catch(() => null)
        : Promise.resolve(null),
    ]);

    return {
      sessions: res.sessions ?? [],
      stats:
        res.global ?? {
          activeSessionCount: 0,
          totalSessionCount: 0,
          totalTokens: 0,
          tokensPerSec: 0,
          totalMemoryBytes: 0,
        },
      archivedCount: archived,
      persistedMemories: memories,
      persistedMemoryCount: memories.length,
      dshKernel,
      fetchedAtMs: Date.now(),
      // auto 模式下报告实际绑定的活跃实例地址
      serverUrl: c.currentServerUrl,
      online: true,
    };
  } catch {
    // 掉线后标记未同步：服务端恢复或重连时自动重新拉取持久化记忆
    memorySyncedForConnection = false;
    return {
      sessions: [],
      stats: { activeSessionCount: 0, totalSessionCount: 0, totalTokens: 0, tokensPerSec: 0, totalMemoryBytes: 0 },
      archivedCount: 0,
      persistedMemories: cachedPersistedMemories,
      persistedMemoryCount: cachedPersistedMemories.length,
      dshKernel: null,
      fetchedAtMs: Date.now(),
      serverUrl: c.currentServerUrl,
      online: false,
    };
  }
}

/** 未归档（活跃）会话 */
export function unarchivedSessions(sessions: TelemetrySessionView[]): TelemetrySessionView[] {
  return sessions.filter(s => s.status !== 'TERMINATED');
}

// ---------- 词云（纯前端中英文混合分词计算） ----------

export function computeWordCloud(
  sessions: TelemetrySessionView[],
  options: { agentFilter?: string[]; timeHorizonMs?: number; monitoredWords?: string[] } = {}
): WordFrequency[] {
  const agents = options.agentFilter ?? ['*'];
  const cutoff = options.timeHorizonMs ? Date.now() - options.timeHorizonMs : 0;
  const textCorpus: string[] = [];

  for (const s of sessions) {
    if (!agents.includes('*') && !agents.includes(s.agentId) && !agents.includes(s.agentTypeName)) {
      continue;
    }
    if (s.lastActiveMs < cutoff) continue;
    if (s.currentObjective) textCorpus.push(s.currentObjective);
    textCorpus.push(...s.logs);
    for (const span of s.ganttSpans ?? []) {
      if (span.startMs >= cutoff) textCorpus.push(span.label);
    }
  }

  return tokenizeForWordCloud(textCorpus, {
    monitoredWords: options.monitoredWords,
    maxTerms: 50,
  });
}

/** 文件热力图聚合（按 churn 降序） */
export function computeFileHeatmap(
  sessions: TelemetrySessionView[],
  agentFilter: string[] = ['*']
): Array<{ filePath: string; additions: number; deletions: number; churn: number; lastModifiedMs: number }> {
  const aggregated = new Map<string, { filePath: string; additions: number; deletions: number; churn: number; lastModifiedMs: number }>();
  for (const s of sessions) {
    if (!agentFilter.includes('*') && !agentFilter.includes(s.agentId) && !agentFilter.includes(s.agentTypeName)) {
      continue;
    }
    for (const record of s.fileChanges ?? []) {
      const item = aggregated.get(record.filePath) ?? {
        filePath: record.filePath,
        additions: 0,
        deletions: 0,
        churn: 0,
        lastModifiedMs: 0,
      };
      item.additions += record.additions;
      item.deletions += record.deletions;
      item.churn += record.churn;
      item.lastModifiedMs = Math.max(item.lastModifiedMs, record.lastModifiedMs);
      aggregated.set(record.filePath, item);
    }
  }
  return Array.from(aggregated.values()).sort((a, b) => b.churn - a.churn);
}

/** 经 agents.meta.dshInfo 拉取官方 @deepseek-ai/dsh 微内核与 Blue/Green 槽位状态 */
export async function fetchDshStatus(): Promise<DshStatusSnapshot | null> {
  try {
    return await gatewayClient().agents.meta.dshInfo({});
  } catch {
    return null;
  }
}

export type { DshStatusSnapshot, GlobalTelemetryStats };
