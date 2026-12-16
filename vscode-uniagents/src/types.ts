/** 遥测视图类型（@uni/gateway-client 线协议返回结构的本地镜像） */

export interface GanttSpan {
  id?: string;
  track: string;
  label: string;
  startMs: number;
  endMs?: number;
  durationMs?: number;
  [key: string]: unknown;
}

export interface FileChangeRecord {
  filePath: string;
  additions: number;
  deletions: number;
  churn: number;
  lastModifiedMs: number;
}

export interface TelemetrySessionView {
  agentId: string;
  agentTypeName: string;
  displayName: string;
  startedAtMs: number;
  lastActiveMs: number;
  status: string;
  currentObjective?: string;
  totalTokens: { input: number; output: number; total: number };
  memoryBytesEst: number;
  ganttSpanCount: number;
  ganttSpans?: GanttSpan[];
  fileChanges: FileChangeRecord[];
  logs: string[];
}

export interface GlobalTelemetryStats {
  activeSessionCount: number;
  totalSessionCount: number;
  totalTokens: number;
  tokensPerSec?: number;
  totalMemoryBytes?: number;
}

/** Phase 3C 持久化历史记忆条目视图（db.queryMemory 返回结构镜像） */
export interface PersistedMemoryEntryView {
  id: string;
  senderId: string;
  receiverId?: string;
  visibility?: string;
  topic: string;
  content: string;
  status: string;
  createdAt: number;
  tags?: string[];
  metadata?: Record<string, unknown>;
}

/** Phase 3C Pointer Cypher 记忆图谱行（agent.memory_group -> CONTAINS -> agent.memory） */
export interface MemoryGraphRow {
  groupLabel: string;
  memoryId: string;
  memoryLabel: string;
}

export type DshSlotId = 'slot-a' | 'slot-b';

export interface DshSlotProbeResult {
  slot: DshSlotId;
  healthy: boolean;
  version?: string;
  binaryPath?: string;
  packageJsonPath?: string;
  error?: string;
  probedAt: number;
}

export interface DshStatusSnapshot {
  engine: 'dsh-micro-kernel' | 'builtin-fallback';
  dshVersion?: string;
  activeSlot: DshSlotId;
  profile: 'union-micro-kernel';
  dshHome: string;
  binaryPath?: string;
  healthy: boolean;
  slots: Record<DshSlotId, DshSlotProbeResult>;
  lastProbeAt: number;
  forceBuiltin?: boolean;
}

export interface TelemetrySnapshot {
  sessions: TelemetrySessionView[];
  stats: GlobalTelemetryStats;
  /** 丢失缓冲区（Lost Buffer）中的归档会话计数 */
  archivedCount?: number;
  /** Phase 3C 跨重启持久化历史记忆快照（db.queryMemory） */
  persistedMemories?: PersistedMemoryEntryView[];
  /** Phase 3C 持久化记忆条目总数 */
  persistedMemoryCount?: number;
  /** DSH 微内核槽位与引擎状态快照 */
  dshKernel?: DshStatusSnapshot | null;
  fetchedAtMs: number;
  serverUrl: string;
  online: boolean;
}

export interface WordFrequency {
  text: string;
  value: number;
}

/** Agent Kernel 策略配置（与后端 EpochSpec.kernelPolicy 对齐） */
export interface KernelPolicy {
  enabled: boolean;
  kernelId?: string;
  persistentSession: boolean;
  allowBash: boolean;
  allowNetwork: boolean;
  allowFileWrite: boolean;
}

/** lab.kernels.list 返回的内核摘要 */
export interface LabKernelInfo {
  id: string;
  name: string;
  language?: string;
  persistentSession?: boolean;
  allowBash?: boolean;
  allowNetwork?: boolean;
  allowFileWrite?: boolean;
  builtin?: boolean;
}

/** 丢失缓冲区（Lost Buffer）归档会话视图（agents.listArchived 返回项镜像） */
export interface LostSessionView {
  agentId: string;
  agentTypeName: string;
  displayName: string;
  status: string;
  startedAtMs: number;
  lastActiveMs: number;
  archivedAt: number;
  expireAt: number;
  /** 剩余保护期（毫秒；<=0 表示已到期待清理） */
  remainingMs: number;
  currentObjective?: string;
  totalTokens: { input: number; output: number; total: number };
  memoryBytesEst: number;
}

// ---------- agents.* 多轮对话会话（@uni/gateway-client 线协议镜像） ----------

/** 会话对话消息：user / assistant / system / tool / steer */
export interface AgentChatMessageView {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool' | 'steer';
  text: string;
  thinking?: string;
  toolName?: string;
  isError?: boolean;
  timestamp: number;
}

/** agents.listTypes 返回项：可交互调度的实体规格摘要 */
export interface AgentTypeSummaryView {
  typeName: string;
  displayName: string;
  description: string;
  capabilities: { tools: string[]; extensions: string[]; skills: string[]; mcps: string[] };
  modelConfig: { provider: string; model: string; variant?: string; maxTokens?: number };
}

/** agents.createSession 返回项 */
export interface AgentCreateSessionResultView {
  agentId: string;
  taskId: string;
  status: string;
  typeName: string;
  displayName: string;
  objective?: string;
  messages: AgentChatMessageView[];
}

/** 会话消息快照（agents.getMessages / sendMessage 返回） */
export interface AgentSessionSnapshotView {
  agentId: string;
  status: string;
  displayName: string;
  messages: AgentChatMessageView[];
}

/** agents.sendMessage 结果 */
export interface AgentSendMessageResultView {
  ok: boolean;
  mode: 'prompt' | 'steer';
  status: string;
  reply?: string;
  messages: AgentChatMessageView[];
}
