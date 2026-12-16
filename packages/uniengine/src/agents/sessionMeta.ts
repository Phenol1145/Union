/**
 * SessionMetaEngine — Union Session Meta-Operations + Actor 监督树 + PID 0 看门狗核心引擎
 *
 * 严格遵循 Union Engine 基础设施边界（零裸 node:fs、零裸 fetch）：
 * - DbKernel：持久化 `agent_slots`、`agent_epochs`、`agent_supervision_events` 三张表（重启 100% 召回）
 * - PointerKernel：
 *   - `SessionSlot`  -> `kind = 'agent.slot'`（别名 `uniagent://slot/<slotId>`），父子建 `SUPERVISES` 边
 *   - `SessionEpoch` -> `kind = 'agent.epoch'`（别名 `uniagent://epoch/<epochId>`），经 `compose` 归属其 `SessionSlot`
 *   - `transform`    -> 写入 `newEpoch --SUPERSEDES--> oldEpoch`
 *   - `fork`         -> 写入 `newEpoch --FORKED_FROM--> sourceEpoch`
 *   - `pointer_fold` -> 被压缩旧消息块落盘为 `kind = 'agent.context_chunk'` 复合节点（成员为 `agent.context_message`），
 *                        在 `SeedContext` 中嵌入可随时 `pointer.decompose` 召回的 `ptr:...` 指针
 * - WebKernel：可选 OpenAI-compatible / DeepSeek 真实推理流（默认内置分步可观测模拟运行器）
 */
import * as crypto from 'node:crypto';
import type { EngineKernels } from '../kernels/index.js';
import type { IDbKernel } from '../kernels/db/index.js';
import type { PointerKernel, PointerNode } from '../kernels/pointer/index.js';
import { WebKernel, WebKernelError, type WebTransport } from '../kernels/web/index.js';
import {
  DshKernelAdapter,
  DshSlotManager,
  buildDshLlmEnv,
  type DshSlotId,
  type DshSlotProbeResult,
  type DshStatusSnapshot,
  type DshSwitchSlotResult,
} from './dshKernel.js';
import {
  DEFAULT_KERNEL_POLICY,
  DshManager,
  normalizeKernelPolicy,
  type DshPreset,
  type KernelPolicy,
} from './dshManagement.js';
import {
  resolveProviderBaseUrlSync,
} from './dshCatalog.js';
import {
  getProviderEnvVars,
  maskApiKey,
  normalizeProviderId,
  parseProviderModelRef,
  resolveProviderBaseUrl,
  resolveProviderCredential,
} from './dshProviders.js';

export const AGENT_SLOT_KIND = 'agent.slot';
export const AGENT_EPOCH_KIND = 'agent.epoch';
export const AGENT_CONTEXT_CHUNK_KIND = 'agent.context_chunk';
export const AGENT_CONTEXT_MESSAGE_KIND = 'agent.context_message';

export type Urgency = 'immediate' | 'step' | 'turn';
export type CompactStrategy = 'identity' | 'agentic' | 'pointer_fold';
export type SlotStatus =
  | 'IDLE'
  | 'RUNNING'
  | 'STOPPING'
  | 'TRANSITIONING'
  | 'CRASHED'
  | 'TERMINATED'
  | 'ARCHIVED';
export type MetaMessageRole =
  | 'user'
  | 'assistant'
  | 'system'
  | 'tool'
  | 'thinking'
  | 'steer'
  | 'exit';
export type MetaActor = 'user' | 'supervisor' | 'self' | 'pid0';
export type Pid0RepairAction = 'recover' | 'rollback' | 'reset_env';

export interface SessionModelSpec {
  provider: string;
  modelId: string;
  thinking?: 'off' | 'low' | 'medium' | 'high';
}

export interface SessionEnvSpec {
  skills: string[];
  plugins: string[];
  mcpServers: string[];
  tools: string[];
  identityId?: string;
}

/** 单个 Epoch 内终身不可变的会话规格 */
export interface SessionSpec {
  model: SessionModelSpec;
  env: SessionEnvSpec;
  kernelPolicy?: KernelPolicy;
  systemPrompt?: string;
  /** DSH agent preset fixed at session creation (Union-managed preset roster). */
  presetId?: string;
}

export type EpochSpec = SessionSpec;

export interface SessionSpecPatch {
  model?: Partial<SessionModelSpec>;
  env?: Partial<SessionEnvSpec>;
  kernelPolicy?: Partial<KernelPolicy>;
  systemPrompt?: string;
  /** Only honored at spawn time; presets are fixed once a session exists. */
  presetId?: string;
}

export interface RestartPolicy {
  strategy: 'one_for_one' | 'temporary';
  maxRestarts: number;
  windowMs: number;
}

export interface QueuedDelivery {
  id: string;
  content: string;
  role: MetaMessageRole;
  urgency: Urgency;
  sender?: string;
  stepDelayMs?: number;
  hasExplicitStepDelay?: boolean;
  enqueuedAt: number;
}

export interface SessionUsageSummary {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface SessionGanttSpan {
  id: string;
  track: 'context' | 'reasoning' | 'tool';
  label: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  tokens?: number;
  stepIndex: number;
  metadata?: Record<string, unknown>;
}

export interface MetaMessage {
  id: string;
  role: MetaMessageRole;
  content: string;
  sender?: string;
  step?: 'thinking' | 'tool_call' | 'responding' | 'seed' | 'supervision' | 'control';
  urgency?: Urgency;
  pointerIds?: string[];
  aborted?: boolean;
  usage?: SessionUsageSummary;
  timestamp: number;
}

/** 逻辑位置 / ActorRef：跨 Epoch 保持稳定身份与监督树关系 */
export interface SessionSlot {
  slotId: string;
  name: string;
  parentSlotId?: string;
  activeEpochId: string;
  status: SlotStatus;
  restartPolicy: RestartPolicy;
  restartTimestamps: number[];
  mailbox: QueuedDelivery[];
  pendingStop?: Urgency;
  pointerId?: string;
  createdAt: number;
  updatedAt: number;
  archivedAt?: number | null;
}

/** 不可变纪元实例：spec 终身不可变，transform 后归档只读 */
export interface SessionEpoch {
  epochId: string;
  slotId: string;
  epochNumber: number;
  spec: SessionSpec;
  messages: MetaMessage[];
  ganttSpans?: SessionGanttSpan[];
  usage?: SessionUsageSummary;
  archived: boolean;
  supersedesEpochId?: string;
  forkedFromEpochId?: string;
  compactStrategy?: CompactStrategy;
  compactSummary?: string;
  preservedPointers?: string[];
  pointerId?: string;
  createdAt: number;
  archivedAt?: number;
}

export type SupervisionEventKind =
  | 'SPAWN'
  | 'TRANSFORM'
  | 'FORK'
  | 'TRIM'
  | 'COMPACT'
  | 'RESUME'
  | 'RENAME'
  | 'REPARENT'
  | 'CRASH'
  | 'EXIT_SIGNAL'
  | 'AUTO_RESTART'
  | 'RESTART_LIMIT_EXCEEDED'
  | 'PID0_REPAIR';

export interface SupervisionEvent {
  eventId: string;
  slotId: string;
  parentSlotId?: string;
  kind: SupervisionEventKind;
  summary: string;
  details?: Record<string, unknown>;
  timestamp: number;
}

export interface MetaLlmConfig {
  /** OpenAI-compatible / DeepSeek / Anthropic API 基址（省略时按 provider 自动推导） */
  baseUrl?: string;
  /** 可选覆盖 provider（deepseek / zai-coding-cn / qwen-token-plan-cn / kimi-coding / google / openai / anthropic 等） */
  provider?: string;
  /** 可选覆盖 model（支持 provider/model 格式） */
  model?: string;
  /** 仅当显式为 true 时，才允许 llmConfig.provider/model 覆盖 Slot activeEpoch.spec.model */
  overrideSlotModel?: boolean;
  apiKey?: string;
  /** 指定读取 API Key 的环境变量名 */
  apiKeyEnvVar?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** 显式切换模拟桩模式 */
  mockMode?: boolean;
}

export interface SpawnSlotInput {
  name: string;
  parentSlotId?: string;
  /** DSH agent preset id; omitted -> current default preset (if any) is recorded. */
  presetId?: string;
  spec?: SessionSpecPatch;
  initialMessages?: Array<{
    role?: MetaMessageRole;
    content: string;
    sender?: string;
  }>;
  restartPolicy?: Partial<RestartPolicy>;
}

export interface DeliverInput {
  content: string;
  role?: MetaMessageRole;
  urgency?: Urgency;
  sender?: string;
  stepDelayMs?: number;
  awaitRun?: boolean;
  llmConfig?: MetaLlmConfig;
}

export interface DeliverResult {
  deliveryId: string;
  slotId: string;
  activeEpochId: string;
  urgency: Urgency;
  disposition:
    | 'started'
    | 'preempted_immediate'
    | 'queued_step'
    | 'queued_turn'
    | 'buffered_mailbox';
  slot: SessionSlot;
  activeEpoch: SessionEpoch;
}

export interface StopInput {
  urgency?: Urgency;
  reason?: string;
}

export interface StopResult {
  slotId: string;
  urgency: Urgency;
  wasRunning: boolean;
  status: SlotStatus;
  stoppedAtStep?: string;
  slot: SessionSlot;
  activeEpoch: SessionEpoch;
}

export interface CompactInput {
  strategy?: CompactStrategy;
  instructions?: string;
}

export interface CompactResult {
  sourceEpochId: string;
  slotId: string;
  strategy: CompactStrategy;
  summary: string;
  seedMessages: MetaMessage[];
  droppedCount: number;
  preservedPointers: string[];
}

export interface TransformInput {
  specPatch: SessionSpecPatch;
  stopUrgency?: Urgency;
  compactStrategy?: CompactStrategy;
  compactInstructions?: string;
  actor?: MetaActor;
  approved?: boolean;
}

export interface TransformResult {
  slot: SessionSlot;
  previousEpoch: SessionEpoch;
  activeEpoch: SessionEpoch;
  compact: CompactResult;
  drainedMailboxCount: number;
}

export interface ForkInput {
  name?: string;
  parentSlotId?: string;
  specPatch?: SessionSpecPatch;
  compactStrategy?: CompactStrategy;
  compactInstructions?: string;
  restartPolicy?: Partial<RestartPolicy>;
}

export interface ForkResult {
  slot: SessionSlot;
  epoch: SessionEpoch;
  sourceEpochId: string;
  compact: CompactResult;
}

export interface SimulateCrashInput {
  reason?: string;
}

export interface SimulateCrashResult {
  crashedSlotId: string;
  reason: string;
  lastEpochId: string;
  action: 'auto_restarted' | 'limit_exceeded' | 'remained_crashed';
  restartCountInWindow: number;
  parentNotified: boolean;
  slot: SessionSlot;
  activeEpoch: SessionEpoch;
}

export interface Pid0RepairInput {
  action?: Pid0RepairAction;
  reason?: string;
}

export interface Pid0RepairResult {
  ok: boolean;
  slotId: string;
  action: Pid0RepairAction;
  rolledBackToEpochId?: string;
  slot: SessionSlot;
  activeEpoch: SessionEpoch;
}

export interface Pid0HealthReport {
  healthy: boolean;
  mode: 'pid0-zero-dep-watchdog';
  runtimeProfile: 'demo-step-runner' | 'web-kernel-llm';
  dshKernel: DshStatusSnapshot;
  totalSlots: number;
  activeSlots: number;
  idleSlots: number;
  crashedSlots: number;
  terminatedSlots: number;
  totalEpochs: number;
  crashedSlotIds: string[];
  supervisionTree: Array<{
    slotId: string;
    name: string;
    parentSlotId?: string;
    status: SlotStatus;
    activeEpochNumber: number;
    modelId: string;
    restartCountInWindow: number;
    maxRestarts: number;
  }>;
  recentEvents: SupervisionEvent[];
  checkedAt: number;
}

export interface SessionSlotSummary {
  slot: SessionSlot;
  activeEpoch: SessionEpoch;
  epochCount: number;
  archivedEpochCount: number;
  childSlotIds: string[];
}

export interface SessionSlotDetail {
  slot: SessionSlot;
  activeEpoch: SessionEpoch;
  archivedEpochs: SessionEpoch[];
  allEpochs: SessionEpoch[];
  supervisionEvents: SupervisionEvent[];
  childSlots: SessionSlot[];
}

export interface SessionBrowseEntry {
  slotId: string;
  name: string;
  parentSlotId: string | null;
  rootSlotId: string;
  depth: number;
  status: SlotStatus;
  archived: boolean;
  activeEpochId: string;
  activeEpochNumber: number;
  epochCount: number;
  archivedEpochCount: number;
  messageCount: number;
  totalTokensEstimate: number;
  lastMessagePreview: string;
  lastMessageRole?: MetaMessageRole;
  lastMessageAt: number;
  modelLabel: string;
  presetId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ListSessionsInput {
  query?: string;
  includeArchived?: boolean;
  limit?: number;
  cursor?: string;
}

export interface ListSessionsResult {
  sessions: SessionBrowseEntry[];
  total: number;
  nextCursor: string | null;
}

export interface SessionMessageEntry {
  id: string;
  index: number;
  role: MetaMessageRole;
  content: string;
  preview: string;
  step?: MetaMessage['step'];
  sender?: string;
  pointerIds?: string[];
  aborted?: boolean;
  timestamp: number;
  tokenEstimate: number;
}

export interface GetSessionDetailInput {
  slotId?: string;
  epochId?: string;
}

export interface SessionTimelineDetail {
  slot: SessionSlot;
  epoch: SessionEpoch;
  isActiveEpoch: boolean;
  messages: SessionMessageEntry[];
  totalTokensEstimate: number;
  allEpochs: Array<{
    epochId: string;
    epochNumber: number;
    archived: boolean;
    messageCount: number;
    compactStrategy?: CompactStrategy;
    supersedesEpochId?: string;
    forkedFromEpochId?: string;
    createdAt: number;
    archivedAt?: number;
  }>;
  supervisionEvents: SupervisionEvent[];
}

export interface MetaTrimInput {
  slotId: string;
  keepUntilMessageId?: string;
  dropRange?: { fromId: string; toId: string };
  reason?: string;
  actor?: MetaActor;
}

export interface MetaTrimResult {
  slot: SessionSlot;
  previousEpoch: SessionEpoch;
  activeEpoch: SessionEpoch;
  keptCount: number;
  droppedCount: number;
  tokensBefore: number;
  tokensAfter: number;
}

export interface MetaCompactRangeInput {
  slotId: string;
  fromId?: string;
  toId?: string;
  strategy?: CompactStrategy;
  instruction?: string;
  dryRun?: boolean;
  actor?: MetaActor;
}

export interface MetaCompactRangeResult {
  slotId: string;
  sourceEpochId: string;
  strategy: CompactStrategy;
  dryRun: boolean;
  summary: string;
  compactedCount: number;
  keptBeforeCount: number;
  keptAfterCount: number;
  tokensBefore: number;
  tokensAfter: number;
  preservedPointers: string[];
  slot?: SessionSlot;
  previousEpoch?: SessionEpoch;
  activeEpoch?: SessionEpoch;
}

export interface MetaForkAtInput {
  slotId: string;
  epochId?: string;
  messageId: string;
  name?: string;
  parentSlotId?: string;
  specPatch?: SessionSpecPatch;
  compactStrategy?: CompactStrategy;
  compactInstructions?: string;
  actor?: MetaActor;
}

export interface MetaForkAtResult extends ForkResult {
  forkedAtMessageId: string;
  keptMessageCount: number;
}

export interface ResumeSessionResult {
  slot: SessionSlot;
  activeEpoch: SessionEpoch;
  restored: boolean;
}

export type SessionMetaErrorCode =
  | 'NOT_FOUND'
  | 'INVALID_PARAMS'
  | 'CONFLICT'
  | 'APPROVAL_REQUIRED'
  | 'SLOT_CRASHED'
  | 'SLOT_TERMINATED'
  | 'NO_ARCHIVED_EPOCH';

export class SessionMetaError extends Error {
  public readonly code: SessionMetaErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(code: SessionMetaErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'SessionMetaError';
    this.code = code;
    this.details = details;
  }
}

export interface ParsedUmOutlineNode {
  depth: number;
  name: string;
  slotId?: string;
  statusHint?: string;
  epochNumberHint?: number;
  providerHint?: string;
  modelIdHint?: string;
  parentIndex: number | null;
  lineNumber: number;
}

export interface SyncSupervisionFromUmResult {
  created: SessionSlot[];
  updated: SessionSlot[];
  reparented: SessionSlot[];
}

export interface SessionMetaToolCallEvent {
  slotId: string;
  slotName: string;
  epochId: string;
  toolName: string;
  codeOrArgs?: string;
  ok: boolean;
  durationMs: number;
  outputPreview?: string;
  metadata?: Record<string, unknown>;
}

export interface SessionMetaStreamDeltaEvent {
  slotId: string;
  epochId: string;
  kind: 'thinking' | 'text';
  delta: string;
  done?: boolean;
}

export interface SessionMetaUsageRecordedEvent {
  slotId: string;
  provider: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  durationMs?: number;
  source?: string;
}

export interface SessionMetaEngineOptions {
  /** 默认分步模拟间隔（ms），默认 450ms（单测可传 20-40ms） */
  defaultStepDelayMs?: number;
  /** 显式启用或禁用模拟桩模式（未设置时，生产默认真实 LLM，单测显式传 stepDelayMs 时自动走模拟桩） */
  mockMode?: boolean;
  /** 可选默认 OpenAI-compatible / DeepSeek / Anthropic WebKernel LLM 端点 */
  llmConfig?: MetaLlmConfig;
  /** 可选注入自定义 HTTP transport（封装在 WebKernel 内，零裸 fetch） */
  llmTransport?: WebTransport;
  /** 可选 DSH 微内核槽位管理器 */
  dshSlotManager?: DshSlotManager;
  /** 可选 DSH 微内核推理适配器（显式注入时启用真实 dsh 执行） */
  dshAdapter?: DshKernelAdapter;
  /** Optional tool-call observability callback */
  onToolCall?: (event: SessionMetaToolCallEvent) => void;
  /** Optional real-time token streaming delta callback */
  onStreamDelta?: (event: SessionMetaStreamDeltaEvent) => void;
  /** Optional live LLM usage recording callback (wired to UsageLedger from gateway) */
  onUsageRecorded?: (entry: SessionMetaUsageRecordedEvent) => void;
  /** Optional system prompt composer callback (isolates fs reads outside sessionMeta.ts) */
  resolveSystemPrompt?: (spec: SessionSpec) => string;
}

interface RawSlotRow {
  slot_id: string;
  name: string;
  parent_slot_id: string | null;
  active_epoch_id: string;
  status: string;
  restart_policy_json: string;
  restart_timestamps_json: string;
  mailbox_json: string;
  pending_stop: string | null;
  pointer_id: string | null;
  created_at: number;
  updated_at: number;
  archived_at?: number | null;
}

interface RawEpochRow {
  epoch_id: string;
  slot_id: string;
  epoch_number: number;
  spec_json: string;
  messages_json: string;
  gantt_spans_json?: string | null;
  usage_json?: string | null;
  archived: number;
  supersedes_epoch_id: string | null;
  forked_from_epoch_id: string | null;
  compact_strategy: string | null;
  compact_summary: string | null;
  preserved_pointers_json: string | null;
  pointer_id: string | null;
  created_at: number;
  archived_at: number | null;
}

interface RawSupervisionEventRow {
  event_id: string;
  slot_id: string;
  parent_slot_id: string | null;
  kind: string;
  summary: string;
  details_json: string | null;
  timestamp: number;
}

interface SlotRuntime {
  running: boolean;
  abortController: AbortController | null;
  abortedReason: 'immediate_deliver' | 'immediate_stop' | 'crash' | null;
  currentStep?: 'thinking' | 'tool_call' | 'responding';
  lastCompletedStep?: string;
  stepQueue: QueuedDelivery[];
  turnQueue: QueuedDelivery[];
  immediateNext: QueuedDelivery | null;
  pendingStop: Urgency | null;
  stopReason?: string;
  keepTransitioningOnExit: boolean;
  loopPromise: Promise<void> | null;
  idleWaiters: Array<() => void>;
}

const DEFAULT_SPEC: SessionSpec = {
  model: {
    provider: 'deepseek',
    modelId: 'deepseek-reasoner',
    thinking: 'medium',
  },
  env: {
    skills: ['union-micro-kernel'],
    plugins: ['uniagents-meta'],
    mcpServers: ['uni-mcp'],
    tools: ['vault_read', 'pointer_query', 'ptc_execute'],
  },
  kernelPolicy: { ...DEFAULT_KERNEL_POLICY },
  systemPrompt: '你是运行在 Union Micro-Kernel 下的受控 Agent 会话实例。',
};

const DEFAULT_RESTART_POLICY: RestartPolicy = {
  strategy: 'one_for_one',
  maxRestarts: 2,
  windowMs: 60_000,
};

const URGENCY_RANK: Record<Urgency, number> = {
  turn: 1,
  step: 2,
  immediate: 3,
};

const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS agent_slots (
    slot_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_slot_id TEXT,
    active_epoch_id TEXT NOT NULL,
    status TEXT NOT NULL,
    restart_policy_json TEXT NOT NULL,
    restart_timestamps_json TEXT NOT NULL,
    mailbox_json TEXT NOT NULL,
    pending_stop TEXT,
    pointer_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    archived_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agent_slots_parent ON agent_slots(parent_slot_id)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_slots_status ON agent_slots(status)`,
  `CREATE TABLE IF NOT EXISTS agent_epochs (
    epoch_id TEXT PRIMARY KEY,
    slot_id TEXT NOT NULL REFERENCES agent_slots(slot_id) ON DELETE CASCADE,
    epoch_number INTEGER NOT NULL,
    spec_json TEXT NOT NULL,
    messages_json TEXT NOT NULL,
    gantt_spans_json TEXT,
    usage_json TEXT,
    archived INTEGER NOT NULL DEFAULT 0,
    supersedes_epoch_id TEXT,
    forked_from_epoch_id TEXT,
    compact_strategy TEXT,
    compact_summary TEXT,
    preserved_pointers_json TEXT,
    pointer_id TEXT,
    created_at INTEGER NOT NULL,
    archived_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agent_epochs_slot ON agent_epochs(slot_id, epoch_number)`,
  `CREATE TABLE IF NOT EXISTS agent_supervision_events (
    event_id TEXT PRIMARY KEY,
    slot_id TEXT NOT NULL,
    parent_slot_id TEXT,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    details_json TEXT,
    timestamp INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agent_sup_events_slot ON agent_supervision_events(slot_id, timestamp)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_sup_events_ts ON agent_supervision_events(timestamp)`,
];

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export function slotAliasFor(slotId: string): string {
  return `uniagent://slot/${slotId}`;
}

export function epochAliasFor(epochId: string): string {
  return `uniagent://epoch/${epochId}`;
}

export function contextChunkAliasFor(chunkId: string): string {
  return `uniagent://chunk/${chunkId}`;
}

const THINK_BLOCK_RE = /<think>([\s\S]*?)<\/think>/gi;

/**
 * Extract inline `<think>...</think>` reasoning blocks from raw assistant text
 * when an OpenAI-compatible endpoint does not return a separate `reasoning_content` field.
 */
export function extractThinkBlocks(text: string): { thinking: string; answer: string } {
  if (!text) return { thinking: '', answer: '' };
  const thinkingParts: string[] = [];
  const stripped = text.replace(THINK_BLOCK_RE, (_match, inner: string) => {
    const cleaned = inner.trim();
    if (cleaned) {
      thinkingParts.push(cleaned);
    }
    return '';
  });
  return {
    thinking: thinkingParts.join('\n\n'),
    answer: stripped.trim(),
  };
}

function dedupeStrings(arr: readonly string[]): string[] {
  const out: string[] = [];
  for (const item of arr) {
    const trimmed = String(item ?? '').trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function cloneSpec(spec: SessionSpec): SessionSpec {
  return {
    model: {
      provider: spec.model.provider,
      modelId: spec.model.modelId,
      thinking: spec.model.thinking,
    },
    env: {
      skills: [...spec.env.skills],
      plugins: [...spec.env.plugins],
      mcpServers: [...spec.env.mcpServers],
      tools: [...spec.env.tools],
      ...(spec.env.identityId ? { identityId: spec.env.identityId } : {}),
    },
    kernelPolicy: normalizeKernelPolicy(spec.kernelPolicy, DEFAULT_KERNEL_POLICY),
    systemPrompt: spec.systemPrompt,
    ...(spec.presetId ? { presetId: spec.presetId } : {}),
  };
}

function mergeSpec(base: SessionSpec, patch?: SessionSpecPatch): SessionSpec {
  if (!patch) return cloneSpec(base);
  const thinking = patch.model?.thinking ?? base.model.thinking;
  const basePolicy = normalizeKernelPolicy(base.kernelPolicy, DEFAULT_KERNEL_POLICY);
  const kernelPolicy = patch.kernelPolicy
    ? normalizeKernelPolicy(patch.kernelPolicy, basePolicy)
    : basePolicy;

  const patchProviderRaw = patch.model?.provider?.trim();
  const patchModelRaw = patch.model?.modelId?.trim();
  const parsedPatch = parseProviderModelRef(patchProviderRaw, patchModelRaw);
  const nextProvider =
    parsedPatch.provider || normalizeProviderId(base.model.provider) || base.model.provider;
  const nextModelId = parsedPatch.modelId || base.model.modelId;

  return {
    model: {
      provider: nextProvider,
      modelId: nextModelId,
      thinking:
        thinking === 'off' || thinking === 'low' || thinking === 'medium' || thinking === 'high'
          ? thinking
          : 'medium',
    },
    env: {
      skills: patch.env?.skills ? dedupeStrings(patch.env.skills) : [...base.env.skills],
      plugins: patch.env?.plugins ? dedupeStrings(patch.env.plugins) : [...base.env.plugins],
      mcpServers: patch.env?.mcpServers
        ? dedupeStrings(patch.env.mcpServers)
        : [...base.env.mcpServers],
      tools: patch.env?.tools ? dedupeStrings(patch.env.tools) : [...base.env.tools],
      ...((patch.env?.identityId !== undefined
        ? patch.env.identityId.trim() || undefined
        : base.env.identityId)
        ? {
            identityId:
              patch.env?.identityId !== undefined
                ? patch.env.identityId.trim()
                : base.env.identityId,
          }
        : {}),
    },
    kernelPolicy,
    systemPrompt:
      patch.systemPrompt !== undefined ? patch.systemPrompt : base.systemPrompt,
    ...(base.presetId ? { presetId: base.presetId } : {}),
  };
}

function normalizeRestartPolicy(patch?: Partial<RestartPolicy>): RestartPolicy {
  const strategy = patch?.strategy === 'temporary' ? 'temporary' : 'one_for_one';
  const maxRestarts =
    typeof patch?.maxRestarts === 'number' && Number.isFinite(patch.maxRestarts) && patch.maxRestarts >= 0
      ? Math.floor(patch.maxRestarts)
      : DEFAULT_RESTART_POLICY.maxRestarts;
  const windowMs =
    typeof patch?.windowMs === 'number' && Number.isFinite(patch.windowMs) && patch.windowMs > 0
      ? Math.floor(patch.windowMs)
      : DEFAULT_RESTART_POLICY.windowMs;
  return { strategy, maxRestarts, windowMs };
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new Error('ABORTED'));
  }
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error('ABORTED'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function estimateMessageTokens(content: string): number {
  const text = String(content ?? '');
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.max(1, Math.ceil(cjk * 0.7 + other / 4));
}

function summarizeOneLine(text: string, maxLen = 96): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function buildCompactSummaryText(messages: MetaMessage[], instructions?: string): string {
  if (messages.length === 0) {
    return instructions ? `空上下文压缩（指令：${instructions}）` : '空上下文（无历史消息）';
  }
  const userMsgs = messages.filter((m) => m.role === 'user' || m.role === 'steer');
  const assistantMsgs = messages.filter((m) => m.role === 'assistant');
  const toolMsgs = messages.filter((m) => m.role === 'tool');
  const snippets: string[] = [];
  if (userMsgs.length > 0) {
    const topics = userMsgs
      .slice(-3)
      .map((m) => m.content.replace(/\s+/g, ' ').trim().slice(0, 48))
      .join(' | ');
    snippets.push(`关键指令(${userMsgs.length}): ${topics}`);
  }
  if (toolMsgs.length > 0) {
    snippets.push(`工具轨迹(${toolMsgs.length} 步)`);
  }
  if (assistantMsgs.length > 0) {
    const lastReply = assistantMsgs[assistantMsgs.length - 1].content
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 72);
    snippets.push(`最新结论: ${lastReply}`);
  }
  if (instructions && instructions.trim()) {
    snippets.push(`压缩指令: ${instructions.trim()}`);
  }
  return snippets.join('；') || `压缩 ${messages.length} 条上下文消息`;
}

export function parseUmOutline(text: string): ParsedUmOutlineNode[] {
  if (typeof text !== 'string') {
    throw new SessionMetaError('INVALID_PARAMS', '`umText` 必须为字符串');
  }
  const rawLines = text.split(/\r?\n/);
  const nodes: ParsedUmOutlineNode[] = [];
  const stack: Array<{ depth: number; index: number }> = [];

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const line = rawLines[idx]!;
    const trimmedAll = line.trim();
    if (!trimmedAll) continue;
    if (/^<!--.*-->$/.test(trimmedAll) || trimmedAll.startsWith('%%') || trimmedAll.startsWith('//')) {
      continue;
    }

    let indentCols = 0;
    for (let c = 0; c < line.length; c += 1) {
      const ch = line[c];
      if (ch === ' ') indentCols += 1;
      else if (ch === '\t') indentCols += 2;
      else break;
    }
    const depth = Math.floor(indentCols / 2);

    let body = trimmedAll;
    let slotId: string | undefined;
    const slotCommentMatch = body.match(/<!--\s*slot:([^\s>]+)\s*-->/i);
    if (slotCommentMatch) {
      slotId = slotCommentMatch[1]?.trim() || undefined;
      body = body.replace(slotCommentMatch[0], '').trim();
    }

    if (/^[-*]\s+\S/.test(body)) {
      body = body.replace(/^[-*]\s+/, '').trim();
    }

    let statusHint: string | undefined;
    let epochNumberHint: number | undefined;
    let providerHint: string | undefined;
    let modelIdHint: string | undefined;

    const metaMatch = body.match(/\s*\[([^\]]+)\]\s*$/);
    if (metaMatch) {
      const metaRaw = metaMatch[1] ?? '';
      body = body.slice(0, body.length - metaMatch[0].length).trim();
      const parts = metaRaw
        .split(/[·|,]/)
        .map((p) => p.trim())
        .filter(Boolean);
      for (const part of parts) {
        if (/^(IDLE|RUNNING|STOPPING|TRANSITIONING|CRASHED|TERMINATED)$/i.test(part)) {
          statusHint = part.toUpperCase();
        } else {
          const epMatch = part.match(/^Epoch\s*#(\d+)$/i);
          if (epMatch) {
            epochNumberHint = Number(epMatch[1]);
          } else {
            const modelMatch = part.match(/^([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._:-]+)$/);
            if (modelMatch) {
              providerHint = modelMatch[1];
              modelIdHint = modelMatch[2];
            }
          }
        }
      }
    }

    if (!body) continue;

    while (stack.length > 0 && stack[stack.length - 1]!.depth >= depth) {
      stack.pop();
    }
    const parentIndex = stack.length > 0 ? stack[stack.length - 1]!.index : null;
    const nodeIndex = nodes.length;
    nodes.push({
      depth,
      name: body,
      ...(slotId ? { slotId } : {}),
      ...(statusHint ? { statusHint } : {}),
      ...(epochNumberHint !== undefined ? { epochNumberHint } : {}),
      ...(providerHint ? { providerHint } : {}),
      ...(modelIdHint ? { modelIdHint } : {}),
      parentIndex,
      lineNumber: idx + 1,
    });
    stack.push({ depth, index: nodeIndex });
  }

  return nodes;
}

export class SessionMetaEngine {
  private readonly db: IDbKernel;
  private readonly pointer: PointerKernel;
  private readonly web: WebKernel;
  private readonly llmWeb: WebKernel;
  private readonly defaultStepDelayMs: number;
  private readonly hasExplicitStepDelay: boolean;
  private readonly explicitMockMode?: boolean;
  private readonly defaultLlmConfig?: MetaLlmConfig;
  private readonly dshSlotManager: DshSlotManager;
  private readonly dshAdapter?: DshKernelAdapter;
  private readonly resolveSystemPromptFn?: (spec: SessionSpec) => string;
  private readonly runtimes = new Map<string, SlotRuntime>();
  private readonly toolCallListeners = new Set<(event: SessionMetaToolCallEvent) => void>();
  private readonly streamDeltaListeners = new Set<(event: SessionMetaStreamDeltaEvent) => void>();
  private readonly usageRecordedListeners = new Set<
    (event: SessionMetaUsageRecordedEvent) => void
  >();

  constructor(
    kernels: Pick<EngineKernels, 'db' | 'pointer' | 'web'>,
    options: SessionMetaEngineOptions = {}
  ) {
    this.db = kernels.db;
    this.pointer = kernels.pointer;
    this.web = kernels.web;
    this.llmWeb = options.llmTransport
      ? new WebKernel({ transport: options.llmTransport })
      : kernels.web;
    this.hasExplicitStepDelay =
      typeof options.defaultStepDelayMs === 'number' && options.defaultStepDelayMs >= 0;
    this.defaultStepDelayMs = this.hasExplicitStepDelay ? options.defaultStepDelayMs! : 450;
    this.explicitMockMode = options.mockMode;
    this.defaultLlmConfig = options.llmConfig;
    this.dshSlotManager = options.dshSlotManager ?? new DshSlotManager();
    this.dshAdapter = options.dshAdapter;
    this.resolveSystemPromptFn = options.resolveSystemPrompt;
    if (options.onToolCall) {
      this.toolCallListeners.add(options.onToolCall);
    }
    if (options.onStreamDelta) {
      this.streamDeltaListeners.add(options.onStreamDelta);
    }
    if (options.onUsageRecorded) {
      this.usageRecordedListeners.add(options.onUsageRecorded);
    }
    this.ensureSchema();
    this.reconcileStaleTransientStatuses();
  }

  public onToolCall(listener: (event: SessionMetaToolCallEvent) => void): () => void {
    this.toolCallListeners.add(listener);
    return () => {
      this.toolCallListeners.delete(listener);
    };
  }

  private emitToolCall(event: SessionMetaToolCallEvent): void {
    for (const listener of Array.from(this.toolCallListeners)) {
      try {
        listener(event);
      } catch {
        // ignore listener failure
      }
    }
  }

  public onStreamDelta(listener: (event: SessionMetaStreamDeltaEvent) => void): () => void {
    this.streamDeltaListeners.add(listener);
    return () => {
      this.streamDeltaListeners.delete(listener);
    };
  }

  private emitStreamDelta(event: SessionMetaStreamDeltaEvent): void {
    for (const listener of Array.from(this.streamDeltaListeners)) {
      try {
        listener(event);
      } catch {
        // ignore listener failure
      }
    }
  }

  public onUsageRecorded(
    listener: (event: SessionMetaUsageRecordedEvent) => void
  ): () => void {
    this.usageRecordedListeners.add(listener);
    return () => {
      this.usageRecordedListeners.delete(listener);
    };
  }

  private emitUsageRecorded(event: SessionMetaUsageRecordedEvent): void {
    const total =
      (event.inputTokens || 0) +
      (event.outputTokens || 0) +
      (event.cacheReadTokens || 0) +
      (event.cacheWriteTokens || 0);
    if (total <= 0) return;
    for (const listener of Array.from(this.usageRecordedListeners)) {
      try {
        listener(event);
      } catch {
        // ignore listener failure
      }
    }
  }

  private resolveEffectiveSystemPrompt(spec: SessionSpec): string | undefined {
    if (this.resolveSystemPromptFn) {
      try {
        const composed = this.resolveSystemPromptFn(spec);
        if (typeof composed === 'string' && composed.trim()) {
          return composed.trim();
        }
      } catch {
        // Fall back to raw spec.systemPrompt
      }
    }
    return spec.systemPrompt?.trim() || undefined;
  }

  private ensureSchema(): void {
    if (this.db.isClosed()) return;
    for (const stmt of SCHEMA_STATEMENTS) {
      this.db.sqlExec(stmt);
    }
    // Forward-compatible column migrations for existing databases
    for (const alter of [
      'ALTER TABLE agent_epochs ADD COLUMN gantt_spans_json TEXT',
      'ALTER TABLE agent_epochs ADD COLUMN usage_json TEXT',
    ]) {
      try {
        this.db.sqlExec(alter);
      } catch {
        // column already exists
      }
    }
    try {
      const slotCols = this.db.sqlQuery<{ name: string }>('PRAGMA table_info(agent_slots)');
      if (!slotCols.some((c) => c.name === 'archived_at')) {
        this.db.sqlExec('ALTER TABLE agent_slots ADD COLUMN archived_at INTEGER');
      }
    } catch {
      // column already exists or table unavailable
    }
  }

  /**
   * 重启水合防呆：若上次进程异常退出时某 Slot 停留在内存瞬态（RUNNING / STOPPING / TRANSITIONING），
   * 重启后无活跃内存执行循环，自动归一为 IDLE 并清除挂起停止标记（CRASHED / TERMINATED 保持不变）。
   */
  private reconcileStaleTransientStatuses(): void {
    if (this.db.isClosed()) return;
    this.db.sqlExec(
      `UPDATE agent_slots
       SET status = 'IDLE', pending_stop = NULL, updated_at = ?
       WHERE status IN ('RUNNING', 'STOPPING', 'TRANSITIONING')`,
      [Date.now()]
    );
  }

  private getRuntime(slotId: string): SlotRuntime {
    let rt = this.runtimes.get(slotId);
    if (!rt) {
      rt = {
        running: false,
        abortController: null,
        abortedReason: null,
        stepQueue: [],
        turnQueue: [],
        immediateNext: null,
        pendingStop: null,
        keepTransitioningOnExit: false,
        loopPromise: null,
        idleWaiters: [],
      };
      this.runtimes.set(slotId, rt);
    }
    return rt;
  }

  private notifyIdleWaiters(rt: SlotRuntime): void {
    const waiters = rt.idleWaiters.splice(0, rt.idleWaiters.length);
    for (const resolve of waiters) resolve();
  }

  /** 等待指定 Slot 的当前异步分步执行循环完全退出 */
  public async waitForIdle(slotId: string, timeoutMs = 15_000): Promise<SessionSlotDetail> {
    const rt = this.runtimes.get(slotId);
    if (rt && (rt.running || rt.loopPromise)) {
      await new Promise<void>((resolve, reject) => {
        const timer =
          timeoutMs > 0
            ? setTimeout(() => {
                reject(new Error(`waitForIdle 超时 (${timeoutMs}ms): ${slotId}`));
              }, timeoutMs)
            : undefined;
        rt.idleWaiters.push(() => {
          if (timer !== undefined) clearTimeout(timer);
          resolve();
        });
        if (!rt.running && !rt.loopPromise) {
          if (timer !== undefined) clearTimeout(timer);
          resolve();
        }
      });
    }
    return this.getSlot(slotId);
  }

  /** 释放引擎所有活跃执行循环（Gateway 销毁 / 切 Vault 时调用） */
  public async dispose(): Promise<void> {
    const runningPromises: Promise<void>[] = [];
    for (const [, rt] of this.runtimes) {
      if (rt.running) {
        rt.pendingStop = 'immediate';
        rt.abortedReason = 'immediate_stop';
        rt.abortController?.abort();
        if (rt.loopPromise) runningPromises.push(rt.loopPromise);
      }
    }
    if (runningPromises.length > 0) {
      await Promise.allSettled(runningPromises);
    }
    this.runtimes.clear();
  }

  // ---------- 1. spawnSlot ----------

  public spawnSlot(input: SpawnSlotInput): { slot: SessionSlot; epoch: SessionEpoch } {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) {
      throw new SessionMetaError('INVALID_PARAMS', '`name` 必须为非空字符串');
    }
    let parentSlot: SessionSlot | null = null;
    if (input.parentSlotId) {
      parentSlot = this.loadSlotRow(input.parentSlotId);
      if (!parentSlot) {
        throw new SessionMetaError('NOT_FOUND', `父 Slot 不存在: ${input.parentSlotId}`);
      }
    }

    const now = Date.now();
    const slotId = makeId('slot');
    const epochId = makeId('epoch');
    const spec = this.applySpawnPreset(mergeSpec(DEFAULT_SPEC, input.spec), input);
    const restartPolicy = normalizeRestartPolicy(input.restartPolicy);
    const messages: MetaMessage[] = (input.initialMessages ?? []).map((m, idx) => ({
      id: makeId(`msg_${idx}`),
      role: m.role ?? 'user',
      content: String(m.content ?? ''),
      sender: m.sender,
      step: 'seed',
      timestamp: now + idx,
    }));

    return this.db.transaction(() => {
      const slotNode = this.createSlotPointer(slotId, name, parentSlot, spec, restartPolicy);
      const epochNode = this.createEpochPointer(slotNode.id, {
        epochId,
        slotId,
        epochNumber: 1,
        spec,
        archived: false,
      });

      const slot: SessionSlot = {
        slotId,
        name,
        parentSlotId: parentSlot?.slotId,
        activeEpochId: epochId,
        status: 'IDLE',
        restartPolicy,
        restartTimestamps: [],
        mailbox: [],
        pointerId: slotNode.id,
        createdAt: now,
        updatedAt: now,
      };

      const epoch: SessionEpoch = {
        epochId,
        slotId,
        epochNumber: 1,
        spec,
        messages,
        archived: false,
        pointerId: epochNode.id,
        createdAt: now,
      };

      this.saveSlot(slot);
      this.saveEpoch(epoch);
      this.recordEvent({
        slotId,
        parentSlotId: parentSlot?.slotId,
        kind: 'SPAWN',
        summary: parentSlot
          ? `派生子会话「${name}」(Epoch #1)，受父会话「${parentSlot.name}」监督`
          : `创建根会话「${name}」(Epoch #1)`,
        details: {
          epochId,
          model: `${spec.model.provider}/${spec.model.modelId}`,
          ...(spec.presetId ? { presetId: spec.presetId } : {}),
          restartPolicy,
        },
      });

      return { slot, epoch };
    });
  }

  /** Resolve the DSH agent preset for a new session and merge its defaults into the spec. */
  private applySpawnPreset(spec: SessionSpec, input: SpawnSlotInput): SessionSpec {
    const rawId =
      typeof input.presetId === 'string' && input.presetId.trim()
        ? input.presetId.trim()
        : typeof input.spec?.presetId === 'string' && input.spec.presetId.trim()
          ? input.spec.presetId.trim()
          : undefined;
    let preset: DshPreset | undefined;
    try {
      preset = new DshManager(this.dshSlotManager).resolvePreset(rawId);
    } catch {
      preset = undefined;
    }
    if (rawId && !preset) {
      throw new SessionMetaError('INVALID_PARAMS', `DSH 预设不存在: ${rawId}`);
    }
    if (!preset) return spec;
    const next = cloneSpec(spec);
    next.presetId = preset.id;
    if (preset.model) {
      const slashIdx = preset.model.indexOf('/');
      if (slashIdx > 0) {
        const presetProvider = preset.model.slice(0, slashIdx).trim();
        const presetModelId = preset.model.slice(slashIdx + 1).trim();
        if (presetProvider && !input.spec?.model?.provider?.trim()) {
          next.model.provider = presetProvider;
        }
        if (presetModelId && !input.spec?.model?.modelId?.trim()) {
          next.model.modelId = presetModelId;
        }
      } else if (!input.spec?.model?.modelId?.trim()) {
        next.model.modelId = preset.model;
      }
    }
    for (const key of ['skills', 'plugins', 'mcpServers', 'tools'] as const) {
      const list = preset[key];
      if (list && list.length > 0 && !input.spec?.env?.[key]) {
        next.env[key] = dedupeStrings(list);
      }
    }
    if (preset.kernelPolicy) {
      next.kernelPolicy = input.spec?.kernelPolicy
        ? normalizeKernelPolicy(input.spec.kernelPolicy, preset.kernelPolicy)
        : normalizeKernelPolicy(preset.kernelPolicy, DEFAULT_KERNEL_POLICY);
    }
    return next;
  }

  /** Expose the DSH slot manager for management RPCs (presets / plugins / kernel). */
  public getDshSlotManager(): DshSlotManager {
    return this.dshSlotManager;
  }

  // ---------- 2. listSlots, getSlot, archiveSlotCascade & restoreSlot ----------

  public hasSlot(slotId: string): boolean {
    return this.loadSlotRow(slotId) !== null;
  }

  public collectDescendantSlotIds(rootSlotId: string): string[] {
    if (this.db.isClosed()) return [];
    const allRows = this.db.sqlQuery<{ slot_id: string; parent_slot_id: string | null }>(
      'SELECT slot_id, parent_slot_id FROM agent_slots ORDER BY created_at ASC'
    );
    const childrenByParent = new Map<string, string[]>();
    for (const row of allRows) {
      if (row.parent_slot_id) {
        const list = childrenByParent.get(row.parent_slot_id) ?? [];
        list.push(row.slot_id);
        childrenByParent.set(row.parent_slot_id, list);
      }
    }

    const descendants: string[] = [];
    const visited = new Set<string>([rootSlotId]);
    const queue: string[] = [rootSlotId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const children = childrenByParent.get(current) ?? [];
      for (const childId of children) {
        if (!visited.has(childId)) {
          visited.add(childId);
          descendants.push(childId);
          queue.push(childId);
        }
      }
    }
    return descendants;
  }

  public listSlots(options?: { includeArchived?: boolean }): SessionSlotSummary[] {
    if (this.db.isClosed()) return [];
    const includeArchived = Boolean(options?.includeArchived);
    const rows = this.db.sqlQuery<RawSlotRow>(
      includeArchived
        ? 'SELECT * FROM agent_slots ORDER BY created_at ASC'
        : 'SELECT * FROM agent_slots WHERE archived_at IS NULL ORDER BY created_at ASC'
    );
    const allSlots = rows.map(mapSlotRow);
    const slots = includeArchived
      ? allSlots
      : allSlots.filter((s) => s.archivedAt == null && s.status !== 'ARCHIVED');
    const childMap = new Map<string, string[]>();
    for (const s of slots) {
      if (s.parentSlotId) {
        const list = childMap.get(s.parentSlotId) ?? [];
        list.push(s.slotId);
        childMap.set(s.parentSlotId, list);
      }
    }

    const out: SessionSlotSummary[] = [];
    for (const slot of slots) {
      const epochs = this.loadEpochsBySlot(slot.slotId);
      const activeEpoch =
        epochs.find((e) => e.epochId === slot.activeEpochId) ?? epochs[epochs.length - 1];
      if (!activeEpoch) continue;
      out.push({
        slot,
        activeEpoch,
        epochCount: epochs.length,
        archivedEpochCount: epochs.filter((e) => e.archived).length,
        childSlotIds: childMap.get(slot.slotId) ?? [],
      });
    }
    return out;
  }

  public async archiveSlotCascade(
    slotId: string
  ): Promise<{ archivedSlotIds: string[] }> {
    if (this.db.isClosed()) {
      return { archivedSlotIds: [] };
    }
    const root = this.loadSlotRow(slotId);
    if (!root) {
      return { archivedSlotIds: [] };
    }

    const collected = [slotId, ...this.collectDescendantSlotIds(slotId)];
    const now = Date.now();

    // Stop and silence descendants first, then root
    const stopOrder = [...collected].reverse();
    for (const id of stopOrder) {
      const rt = this.runtimes.get(id);
      if (rt) {
        rt.stepQueue = [];
        rt.turnQueue = [];
        rt.immediateNext = null;
      }
      try {
        await this.stopInternal(id, {
          urgency: 'immediate',
          reason: 'parent_archived',
          keepTransitioning: false,
        });
      } catch {
        // Already idle, terminated, or no active loop; best-effort stop
      }
      this.db.sqlExec(
        `UPDATE agent_slots
         SET archived_at = ?, status = 'IDLE', pending_stop = NULL, mailbox_json = '[]', updated_at = ?
         WHERE slot_id = ?`,
        [now, now, id]
      );
    }

    return { archivedSlotIds: collected };
  }

  public restoreSlot(slotId: string): boolean {
    if (this.db.isClosed()) return false;
    const slot = this.loadSlotRow(slotId);
    if (!slot || (slot.archivedAt == null && slot.status !== 'ARCHIVED')) {
      return false;
    }
    this.db.sqlExec(
      `UPDATE agent_slots
       SET archived_at = NULL,
           status = CASE WHEN status = 'ARCHIVED' THEN 'IDLE' ELSE status END,
           updated_at = ?
       WHERE slot_id = ?`,
      [Date.now(), slotId]
    );
    return true;
  }

  public getSlot(slotId: string): SessionSlotDetail {
    const slot = this.requireSlot(slotId);
    const allEpochs = this.loadEpochsBySlot(slotId);
    const activeEpoch =
      allEpochs.find((e) => e.epochId === slot.activeEpochId) ?? allEpochs[allEpochs.length - 1];
    if (!activeEpoch) {
      throw new SessionMetaError('NOT_FOUND', `Slot ${slotId} 缺少活跃 Epoch (${slot.activeEpochId})`);
    }
    const archivedEpochs = allEpochs.filter((e) => e.archived);
    const supervisionEvents = this.loadEventsForSlot(slotId, 60);
    const childRows = this.db.sqlQuery<RawSlotRow>(
      'SELECT * FROM agent_slots WHERE parent_slot_id = ? ORDER BY created_at ASC',
      [slotId]
    );
    return {
      slot,
      activeEpoch,
      archivedEpochs,
      allEpochs,
      supervisionEvents,
      childSlots: childRows.map(mapSlotRow),
    };
  }

  // ---------- 3. deliver（3 级紧急度：immediate / step / turn） ----------

  public async deliver(slotId: string, input: DeliverInput): Promise<DeliverResult> {
    const content = typeof input.content === 'string' ? input.content.trim() : '';
    if (!content) {
      throw new SessionMetaError('INVALID_PARAMS', '`content` 必须为非空字符串');
    }
    const urgency: Urgency =
      input.urgency === 'immediate' || input.urgency === 'step' || input.urgency === 'turn'
        ? input.urgency
        : 'turn';
    const role: MetaMessageRole = input.role ?? (urgency === 'step' ? 'steer' : 'user');
    const hasExplicitStepDelay =
      typeof input.stepDelayMs === 'number' && Number.isFinite(input.stepDelayMs) && input.stepDelayMs >= 0;
    const stepDelayMs = hasExplicitStepDelay
      ? Math.floor(input.stepDelayMs!)
      : this.defaultStepDelayMs;

    const slot = this.requireSlot(slotId);
    if (slot.status === 'TERMINATED') {
      throw new SessionMetaError('SLOT_TERMINATED', `Slot 已终止，无法投递消息: ${slotId}`);
    }
    if (slot.status === 'CRASHED') {
      throw new SessionMetaError(
        'SLOT_CRASHED',
        `Slot 处于 CRASHED 状态，请先调用 PID 0 检修恢复: ${slotId}`
      );
    }

    const delivery: QueuedDelivery = {
      id: makeId('dlv'),
      content,
      role,
      urgency,
      sender: input.sender ?? 'user',
      stepDelayMs,
      hasExplicitStepDelay,
      enqueuedAt: Date.now(),
    };

    // 过渡锁期（TRANSITIONING）：零丢消息，缓冲至 slot.mailbox，待新 Epoch 就绪后排空
    if (slot.status === 'TRANSITIONING') {
      slot.mailbox = [...slot.mailbox, delivery];
      slot.updatedAt = Date.now();
      this.saveSlot(slot);
      const activeEpoch = this.requireEpoch(slot.activeEpochId);
      return {
        deliveryId: delivery.id,
        slotId,
        activeEpochId: activeEpoch.epochId,
        urgency,
        disposition: 'buffered_mailbox',
        slot,
        activeEpoch,
      };
    }

    const rt = this.getRuntime(slotId);
    let disposition: DeliverResult['disposition'];

    if (!rt.running) {
      // 空闲态：立即置为 RUNNING、写入首条用户消息并启动分步异步执行循环
      slot.status = 'RUNNING';
      slot.pendingStop = undefined;
      slot.updatedAt = Date.now();
      this.saveSlot(slot);

      const epoch = this.appendMessage(slot.activeEpochId, {
        id: makeId('msg'),
        role: delivery.role === 'steer' ? 'user' : delivery.role,
        content: delivery.content,
        sender: delivery.sender,
        urgency: delivery.urgency,
        timestamp: Date.now(),
      });

      this.startRunLoop(slotId, delivery, input.llmConfig);
      disposition = 'started';

      if (input.awaitRun) {
        const detail = await this.waitForIdle(slotId);
        return {
          deliveryId: delivery.id,
          slotId,
          activeEpochId: detail.activeEpoch.epochId,
          urgency,
          disposition,
          slot: detail.slot,
          activeEpoch: detail.activeEpoch,
        };
      }
      return {
        deliveryId: delivery.id,
        slotId,
        activeEpochId: epoch.epochId,
        urgency,
        disposition,
        slot: this.requireSlot(slotId),
        activeEpoch: epoch,
      };
    }

    // 运行中收到消息：按 3 级紧急度路由
    if (urgency === 'immediate') {
      rt.immediateNext = delivery;
      rt.abortedReason = 'immediate_deliver';
      rt.abortController?.abort();
      disposition = 'preempted_immediate';
    } else if (urgency === 'step') {
      rt.stepQueue.push(delivery);
      disposition = 'queued_step';
    } else {
      rt.turnQueue.push(delivery);
      disposition = 'queued_turn';
    }

    if (input.awaitRun) {
      const detail = await this.waitForIdle(slotId);
      return {
        deliveryId: delivery.id,
        slotId,
        activeEpochId: detail.activeEpoch.epochId,
        urgency,
        disposition,
        slot: detail.slot,
        activeEpoch: detail.activeEpoch,
      };
    }

    const refreshedSlot = this.requireSlot(slotId);
    const activeEpoch = this.requireEpoch(refreshedSlot.activeEpochId);
    return {
      deliveryId: delivery.id,
      slotId,
      activeEpochId: activeEpoch.epochId,
      urgency,
      disposition,
      slot: refreshedSlot,
      activeEpoch,
    };
  }

  private startRunLoop(
    slotId: string,
    initialDelivery: QueuedDelivery,
    llmConfig?: MetaLlmConfig
  ): void {
    const rt = this.getRuntime(slotId);
    rt.running = true;
    rt.abortedReason = null;
    rt.pendingStop = null;
    rt.keepTransitioningOnExit = false;

    const loopPromise = (async () => {
      let currentDelivery: QueuedDelivery | null = initialDelivery;
      try {
        while (currentDelivery !== null) {
          const outcome = await this.executeSingleTurn(slotId, rt, currentDelivery, llmConfig);

          if (outcome === 'crashed') {
            return;
          }
          if (outcome === 'stopped') {
            return;
          }
          if (outcome === 'preempted_immediate') {
            // 立即抢占：取出新指令并立刻重启推理
            const nextImmediate = rt.immediateNext;
            rt.immediateNext = null;
            rt.abortedReason = null;
            if (!nextImmediate) return;
            const currentSlot = this.loadSlotRow(slotId);
            if (!currentSlot || currentSlot.status === 'CRASHED' || currentSlot.status === 'TERMINATED') {
              return;
            }
            this.appendMessage(currentSlot.activeEpochId, {
              id: makeId('msg'),
              role: nextImmediate.role === 'steer' ? 'user' : nextImmediate.role,
              content: nextImmediate.content,
              sender: nextImmediate.sender,
              urgency: 'immediate',
              timestamp: Date.now(),
            });
            currentDelivery = nextImmediate;
            continue;
          }
          if (outcome === 'steered_step') {
            // 步末插队：跳过旧轮剩余步骤，直接转向 stepQueue 队首新指令
            const nextSteer = rt.stepQueue.shift() ?? null;
            if (!nextSteer) return;
            const currentSlot = this.loadSlotRow(slotId);
            if (!currentSlot || currentSlot.status === 'CRASHED' || currentSlot.status === 'TERMINATED') {
              return;
            }
            this.appendMessage(currentSlot.activeEpochId, {
              id: makeId('msg'),
              role: 'steer',
              content: `[steer · 步末插队于 ${rt.lastCompletedStep ?? 'step'} 后] ${nextSteer.content}`,
              sender: nextSteer.sender,
              urgency: 'step',
              timestamp: Date.now(),
            });
            currentDelivery = nextSteer;
            continue;
          }

          // 当前完整轮次自然结束（outcome === 'completed'）
          if (rt.pendingStop === 'turn' || rt.pendingStop === 'step' || rt.pendingStop === 'immediate') {
            const currentSlot = this.loadSlotRow(slotId);
            if (currentSlot) {
              this.appendMessage(currentSlot.activeEpochId, {
                id: makeId('msg'),
                role: 'system',
                step: 'control',
                urgency: rt.pendingStop,
                content: `[checkpoint: stopped at turn boundary] 本轮自然收尾并停止${rt.stopReason ? `（原因：${rt.stopReason}）` : ''}，未消费后续 ${rt.turnQueue.length} 条 turn 排队消息。`,
                timestamp: Date.now(),
              });
            }
            return;
          }

          // 若 stepQueue 有在 responding 期间抵达的指令，优先消费；否则消费 turnQueue
          if (rt.stepQueue.length > 0) {
            const nextSteer = rt.stepQueue.shift()!;
            const currentSlot = this.loadSlotRow(slotId);
            if (currentSlot) {
              this.appendMessage(currentSlot.activeEpochId, {
                id: makeId('msg'),
                role: 'steer',
                content: `[steer · 步末插队] ${nextSteer.content}`,
                sender: nextSteer.sender,
                urgency: 'step',
                timestamp: Date.now(),
              });
            }
            currentDelivery = nextSteer;
            continue;
          }

          if (rt.turnQueue.length > 0) {
            const nextTurn = rt.turnQueue.shift()!;
            const currentSlot = this.loadSlotRow(slotId);
            if (currentSlot) {
              this.appendMessage(currentSlot.activeEpochId, {
                id: makeId('msg'),
                role: nextTurn.role === 'steer' ? 'user' : nextTurn.role,
                content: nextTurn.content,
                sender: nextTurn.sender,
                urgency: 'turn',
                timestamp: Date.now(),
              });
            }
            currentDelivery = nextTurn;
            continue;
          }

          currentDelivery = null;
        }
      } finally {
        rt.running = false;
        rt.abortController = null;
        rt.currentStep = undefined;
        rt.loopPromise = null;
        rt.pendingStop = null;
        rt.stopReason = undefined;
        rt.abortedReason = null;
        rt.stepQueue.length = 0;
        rt.turnQueue.length = 0;
        rt.immediateNext = null;
        const keepTransitioning = rt.keepTransitioningOnExit;
        rt.keepTransitioningOnExit = false;

        if (!this.db.isClosed()) {
          const latestSlot = this.loadSlotRow(slotId);
          if (
            latestSlot &&
            latestSlot.status !== 'CRASHED' &&
            latestSlot.status !== 'TERMINATED'
          ) {
            if (!keepTransitioning && latestSlot.status !== 'TRANSITIONING') {
              latestSlot.status = 'IDLE';
            }
            latestSlot.pendingStop = undefined;
            latestSlot.updatedAt = Date.now();
            this.saveSlot(latestSlot);
          }
        }
        this.notifyIdleWaiters(rt);
      }
    })();

    rt.loopPromise = loopPromise;
  }

  private resolveMockMode(delivery: QueuedDelivery, llmConfig?: MetaLlmConfig): boolean {
    if (llmConfig?.mockMode === true) return true;
    if (llmConfig?.mockMode === false) return false;
    if (
      llmConfig &&
      (llmConfig.baseUrl ||
        llmConfig.apiKey ||
        llmConfig.apiKeyEnvVar ||
        llmConfig.provider ||
        llmConfig.model)
    ) {
      return false;
    }
    if (this.explicitMockMode !== undefined) return this.explicitMockMode;
    if (
      this.defaultLlmConfig &&
      (this.defaultLlmConfig.baseUrl ||
        this.defaultLlmConfig.apiKey ||
        this.defaultLlmConfig.apiKeyEnvVar)
    ) {
      return false;
    }
    if (this.hasExplicitStepDelay || delivery.hasExplicitStepDelay) {
      return true;
    }
    return false;
  }

  private resolveLlmEndpoint(
    epoch: SessionEpoch,
    cfg?: MetaLlmConfig
  ): {
    provider: string;
    modelId: string;
    baseUrl: string;
    apiKey?: string;
    expectedEnvVar: string;
    hasExplicitBaseUrl: boolean;
    credentialSource: 'config' | 'env' | 'dsh-credentials' | null;
  } {
    const slotParsed = parseProviderModelRef(
      epoch.spec.model?.provider,
      epoch.spec.model?.modelId
    );
    const cfgParsed = parseProviderModelRef(cfg?.provider, cfg?.model);

    // Slot-first model execution: activeEpoch.spec.model is authoritative unless
    // cfg explicitly passes `overrideSlotModel: true`.
    const override = cfg?.overrideSlotModel === true;
    const provider =
      (override
        ? cfgParsed.provider || slotParsed.provider
        : slotParsed.provider || cfgParsed.provider) || 'deepseek';
    const modelId =
      (override
        ? cfgParsed.modelId || slotParsed.modelId
        : slotParsed.modelId || cfgParsed.modelId) || 'deepseek-reasoner';

    const cfgProvider = cfgParsed.provider;
    const cfgMatchesProvider = override || !cfgProvider || cfgProvider === provider;

    const dshHome = this.dshAdapter?.getSlotManager().resolveDshHome();
    const explicitBaseUrl = cfgMatchesProvider ? cfg?.baseUrl?.trim() : undefined;
    const catalogBaseUrl =
      resolveProviderBaseUrl(provider, { dshHome }) || resolveProviderBaseUrlSync(provider);
    const baseUrl = explicitBaseUrl || catalogBaseUrl || 'https://api.deepseek.com/v1';

    const resolvedCred = resolveProviderCredential(provider, { dshHome });
    const providerEnvVars = getProviderEnvVars(provider, { dshHome });
    const explicitEnvVar = cfgMatchesProvider ? cfg?.apiKeyEnvVar?.trim() : undefined;
    const expectedEnvVar =
      explicitEnvVar || resolvedCred.envVar || providerEnvVars[0] || 'DEEPSEEK_API_KEY';

    const explicitApiKey = cfgMatchesProvider ? cfg?.apiKey?.trim() : undefined;
    const explicitEnvKey =
      explicitEnvVar && process.env[explicitEnvVar]?.trim()
        ? process.env[explicitEnvVar]!.trim()
        : undefined;

    let apiKey: string | undefined;
    let credentialSource: 'config' | 'env' | 'dsh-credentials' | null = null;
    if (explicitApiKey) {
      apiKey = explicitApiKey;
      credentialSource = 'config';
    } else if (explicitEnvKey) {
      apiKey = explicitEnvKey;
      credentialSource = 'env';
    } else if (resolvedCred.apiKey) {
      apiKey = resolvedCred.apiKey;
      credentialSource = resolvedCred.source;
    }

    return {
      provider,
      modelId,
      baseUrl,
      apiKey,
      expectedEnvVar,
      hasExplicitBaseUrl: Boolean(explicitBaseUrl),
      credentialSource,
    };
  }

  /**
   * Inspect the effective slot-first LLM configuration for a slot without exposing raw API keys.
   */
  public resolveEffectiveLlmConfig(
    slotId: string,
    cfg?: MetaLlmConfig
  ): {
    provider: string;
    modelId: string;
    baseUrl: string;
    expectedEnvVar: string;
    hasExplicitBaseUrl: boolean;
    configured: boolean;
    source: 'config' | 'env' | 'dsh-credentials' | null;
    masked: string | null;
  } {
    const slot = this.requireSlot(slotId);
    const epoch = this.requireEpoch(slot.activeEpochId);
    const resolved = this.resolveLlmEndpoint(epoch, cfg ?? this.defaultLlmConfig);
    return {
      provider: resolved.provider,
      modelId: resolved.modelId,
      baseUrl: resolved.baseUrl,
      expectedEnvVar: resolved.expectedEnvVar,
      hasExplicitBaseUrl: resolved.hasExplicitBaseUrl,
      configured: Boolean(resolved.apiKey),
      source: resolved.credentialSource,
      masked: maskApiKey(resolved.apiKey),
    };
  }

  private isDshAdapterHealthy(): boolean {
    if (!this.dshAdapter) return false;
    try {
      const status = this.dshAdapter.getSlotManager().getStatus();
      return status.engine === 'dsh-micro-kernel' && status.healthy && Boolean(status.binaryPath);
    } catch {
      return false;
    }
  }

  private buildDshTurnLlmParams(
    epoch: SessionEpoch,
    effectiveLlmConfig?: MetaLlmConfig
  ): {
    resolved: ReturnType<SessionMetaEngine['resolveLlmEndpoint']>;
    llmConfig: {
      provider: string;
      model: string;
      baseUrl?: string;
      apiKey?: string;
      apiKeyEnvVar: string;
      headers?: Record<string, string>;
      timeoutMs?: number;
    };
    llmEnv: Record<string, string>;
  } {
    const resolved = this.resolveLlmEndpoint(epoch, effectiveLlmConfig);
    const forwardBaseUrl =
      resolved.hasExplicitBaseUrl ||
      (resolved.provider !== 'deepseek' &&
        resolved.provider !== 'openai' &&
        resolved.provider !== 'anthropic')
        ? resolved.baseUrl
        : undefined;
    const llmEnv = buildDshLlmEnv({
      provider: resolved.provider,
      modelId: resolved.modelId,
      thinking: epoch.spec.model.thinking,
      baseUrl: forwardBaseUrl,
      apiKey: resolved.apiKey,
      apiKeyEnvVar: resolved.expectedEnvVar,
    });
    return {
      resolved,
      llmConfig: {
        provider: resolved.provider,
        model: resolved.modelId,
        ...(forwardBaseUrl ? { baseUrl: forwardBaseUrl } : {}),
        ...(resolved.apiKey ? { apiKey: resolved.apiKey } : {}),
        apiKeyEnvVar: resolved.expectedEnvVar,
        ...(effectiveLlmConfig?.headers ? { headers: effectiveLlmConfig.headers } : {}),
        ...(effectiveLlmConfig?.timeoutMs ? { timeoutMs: effectiveLlmConfig.timeoutMs } : {}),
      },
      llmEnv,
    };
  }

  private isDshFallbackError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return /DSH micro-kernel unavailable|unhealthy|unconfigured|not configured|no binary found|ENOENT/i.test(
      msg
    );
  }

  private async executeSingleTurn(
    slotId: string,
    rt: SlotRuntime,
    delivery: QueuedDelivery,
    llmConfig?: MetaLlmConfig
  ): Promise<'completed' | 'preempted_immediate' | 'steered_step' | 'stopped' | 'crashed'> {
    const effectiveLlmConfig = llmConfig ?? this.defaultLlmConfig;
    const isMockMode = this.resolveMockMode(delivery, llmConfig);
    const dshHealthy = this.isDshAdapterHealthy();

    // Real LLM path: prefer healthy DSH micro-kernel (official LLM adapters), falling back to WebKernel direct HTTP
    if (!isMockMode) {
      const slot = this.loadSlotRow(slotId);
      if (!slot || slot.status === 'CRASHED' || slot.status === 'TERMINATED') {
        return 'crashed';
      }
      const epoch = this.loadEpochRow(slot.activeEpochId);
      if (!epoch) return 'stopped';

      if (this.dshAdapter && dshHealthy) {
        const controller = new AbortController();
        rt.abortController = controller;
        rt.currentStep = 'responding';
        const { resolved, llmConfig: dshLlmConfig, llmEnv } = this.buildDshTurnLlmParams(
          epoch,
          effectiveLlmConfig
        );
        const dshStartMs = Date.now();
        let dshStreamed = false;
        const effectiveSystemPrompt = this.resolveEffectiveSystemPrompt(epoch.spec);
        try {
          const dshRes = await this.dshAdapter.executeTurn({
            prompt: delivery.content,
            spec: epoch.spec,
            presetId: epoch.spec.presetId,
            systemPrompt: effectiveSystemPrompt,
            llmConfig: dshLlmConfig,
            llmEnv,
            signal: controller.signal,
            onChunk: (chunk) => {
              if (chunk.type === 'thinking' && chunk.content) {
                dshStreamed = true;
                this.emitStreamDelta({
                  slotId,
                  epochId: epoch.epochId,
                  kind: 'thinking',
                  delta: chunk.content,
                });
              } else if (chunk.type === 'text' && chunk.content) {
                dshStreamed = true;
                this.emitStreamDelta({
                  slotId,
                  epochId: epoch.epochId,
                  kind: 'text',
                  delta: chunk.content,
                });
              }
            },
          });
          const dshEndMs = Date.now();
          if (this.db.isClosed()) return 'stopped';

          if (dshRes.thinkingText) {
            this.appendMessage(epoch.epochId, {
              id: makeId('msg'),
              role: 'thinking',
              step: 'thinking',
              urgency: delivery.urgency,
              content: dshRes.thinkingText,
              timestamp: dshEndMs,
            });
          }
          this.appendMessage(epoch.epochId, {
            id: makeId('msg'),
            role: 'assistant',
            step: 'responding',
            urgency: delivery.urgency,
            content: dshRes.text || `[DSH · ${resolved.provider}/${resolved.modelId}] 完成`,
            timestamp: dshEndMs,
          });

          const baseStepIndex = epoch.ganttSpans?.length ?? 0;
          const spans: SessionGanttSpan[] = [
            {
              id: makeId('span'),
              track: 'reasoning',
              label: `DSH ${resolved.provider}/${resolved.modelId}`,
              startMs: dshStartMs,
              endMs: dshEndMs,
              durationMs: Math.max(0, dshEndMs - dshStartMs),
              stepIndex: baseStepIndex,
              metadata: {
                provider: resolved.provider,
                modelId: resolved.modelId,
                engine: 'dsh-micro-kernel',
              },
            },
          ];
          if (dshRes.toolCalls.length > 0) {
            dshRes.toolCalls.forEach((tc, idx) => {
              spans.push({
                id: makeId('span'),
                track: 'tool',
                label: `Tool call: ${tc.tool}`,
                startMs: dshEndMs,
                endMs: dshEndMs,
                durationMs: 0,
                stepIndex: baseStepIndex + 1 + idx,
                metadata: { toolName: tc.tool, callId: tc.callId, engine: 'dsh-micro-kernel' },
              });
              this.emitToolCall({
                slotId,
                slotName: slot.name,
                epochId: epoch.epochId,
                toolName: tc.tool,
                codeOrArgs: JSON.stringify(tc.input ?? {}),
                ok: true,
                durationMs: 0,
                metadata: { provider: resolved.provider, modelId: resolved.modelId, callId: tc.callId },
              });
            });
          }
          const dshInputTokens =
            dshRes.usage?.inputTokens ??
            (dshRes.text || dshRes.thinkingText
              ? estimateMessageTokens(`${effectiveSystemPrompt ?? ''}\n${delivery.content}`)
              : 0);
          const dshOutputTokens =
            dshRes.usage?.outputTokens ??
            (dshRes.text || dshRes.thinkingText
              ? estimateMessageTokens(`${dshRes.thinkingText || ''}\n${dshRes.text || ''}`)
              : 0);
          const dshCacheReadTokens = dshRes.usage?.cacheReadTokens ?? 0;
          const dshCacheWriteTokens = dshRes.usage?.cacheWriteTokens ?? 0;
          const dshTotalTokens =
            dshRes.usage?.totalTokens ??
            dshInputTokens + dshOutputTokens + dshCacheReadTokens + dshCacheWriteTokens;
          const dshUsageSummary: SessionUsageSummary | undefined =
            dshTotalTokens > 0
              ? {
                  promptTokens: dshInputTokens,
                  completionTokens: dshOutputTokens,
                  totalTokens: dshTotalTokens,
                  ...(dshCacheReadTokens > 0 ? { cacheReadTokens: dshCacheReadTokens } : {}),
                  ...(dshCacheWriteTokens > 0 ? { cacheWriteTokens: dshCacheWriteTokens } : {}),
                }
              : undefined;
          this.appendGanttSpans(epoch.epochId, spans, dshUsageSummary);
          if (dshTotalTokens > 0) {
            this.emitUsageRecorded({
              slotId,
              provider: resolved.provider,
              modelId: resolved.modelId,
              inputTokens: dshInputTokens,
              outputTokens: dshOutputTokens,
              ...(dshCacheReadTokens > 0 ? { cacheReadTokens: dshCacheReadTokens } : {}),
              ...(dshCacheWriteTokens > 0 ? { cacheWriteTokens: dshCacheWriteTokens } : {}),
              durationMs: Math.max(0, dshEndMs - dshStartMs),
              source: 'live:dsh',
            });
          }
          rt.lastCompletedStep = 'responding';
          this.emitStreamDelta({
            slotId,
            epochId: epoch.epochId,
            kind: 'text',
            delta: '',
            done: true,
          });

          if (rt.abortedReason === 'crash') return 'crashed';
          if (rt.abortedReason === 'immediate_deliver') return 'preempted_immediate';
          if (rt.abortedReason === 'immediate_stop' || rt.pendingStop === 'immediate') {
            return 'stopped';
          }
          return 'completed';
        } catch (err) {
          const emitDshDoneIfNeeded = (): void => {
            if (dshStreamed) {
              this.emitStreamDelta({
                slotId,
                epochId: epoch.epochId,
                kind: 'text',
                delta: '',
                done: true,
              });
            }
          };
          if (rt.abortedReason === 'crash') {
            emitDshDoneIfNeeded();
            return 'crashed';
          }
          if (rt.abortedReason === 'immediate_deliver') {
            if (!this.db.isClosed()) {
              this.appendMessage(epoch.epochId, {
                id: makeId('msg'),
                role: 'system',
                step: 'control',
                urgency: 'immediate',
                aborted: true,
                content: `[aborted by immediate delivery] 在 responding 阶段被紧急消息即时打断，立即切换处理新指令。`,
                timestamp: Date.now(),
              });
            }
            emitDshDoneIfNeeded();
            return 'preempted_immediate';
          }
          if (rt.abortedReason === 'immediate_stop' || rt.pendingStop === 'immediate') {
            if (!this.db.isClosed()) {
              this.appendMessage(epoch.epochId, {
                id: makeId('msg'),
                role: 'system',
                step: 'control',
                urgency: 'immediate',
                aborted: true,
                content: `[aborted by immediate stop] 在 responding 阶段被强制立即停止${rt.stopReason ? `（原因：${rt.stopReason}）` : ''}。`,
                timestamp: Date.now(),
              });
            }
            emitDshDoneIfNeeded();
            return 'stopped';
          }
          if (!this.isDshFallbackError(err)) {
            if (!this.db.isClosed()) {
              const msg = err instanceof Error ? err.message : String(err);
              this.appendMessage(epoch.epochId, {
                id: makeId('msg'),
                role: 'assistant',
                step: 'responding',
                urgency: delivery.urgency,
                content: `[DSH 调用失败 · ${resolved.provider}/${resolved.modelId}] ${msg}`,
                timestamp: Date.now(),
              });
            }
            emitDshDoneIfNeeded();
            return 'stopped';
          }
          emitDshDoneIfNeeded();
          // Fall through to WebKernel direct HTTP LLM when DSH is unavailable/unconfigured/unhealthy
        }
      }

      const controller = new AbortController();
      rt.abortController = controller;
      rt.currentStep = 'responding';

      const resolved = this.resolveLlmEndpoint(epoch, effectiveLlmConfig);
      const baseStepIndex = (epoch.ganttSpans?.length ?? 0);

      if (!resolved.apiKey && !resolved.hasExplicitBaseUrl) {
        const now = Date.now();
        this.appendMessage(epoch.epochId, {
          id: makeId('msg'),
          role: 'assistant',
          step: 'responding',
          urgency: delivery.urgency,
          content: `尚未配置 ${resolved.provider} 模型 (${resolved.modelId}) 的 API Key。请设置环境变量 ${resolved.expectedEnvVar}，或在 llmConfig 中配置 apiKey / baseUrl 后重试。`,
          timestamp: now,
        });
        this.appendGanttSpans(epoch.epochId, [
          {
            id: makeId('span'),
            track: 'context',
            label: `Missing API key (${resolved.expectedEnvVar})`,
            startMs: now,
            endMs: now,
            durationMs: 0,
            tokens: 0,
            stepIndex: baseStepIndex,
            metadata: { provider: resolved.provider, modelId: resolved.modelId, missingKey: true },
          },
        ]);
        rt.lastCompletedStep = 'responding';
        return 'completed';
      }

      try {
        const ctxStartMs = Date.now();
        const ctxTokens = epoch.messages
          .slice(-16)
          .reduce((acc, m) => acc + estimateMessageTokens(m.content), 0);
        const ctxEndMs = Date.now();

        const llmStartMs = Date.now();
        const llmRes = await this.invokeWebKernelLlm(
          epoch,
          delivery.content,
          resolved,
          effectiveLlmConfig,
          controller.signal
        );
        const llmEndMs = Date.now();

        if (this.db.isClosed()) return 'stopped';

        const spans: SessionGanttSpan[] = [
          {
            id: makeId('span'),
            track: 'context',
            label: `Context prepare (${resolved.provider}/${resolved.modelId})`,
            startMs: ctxStartMs,
            endMs: Math.max(ctxStartMs, ctxEndMs),
            durationMs: Math.max(0, ctxEndMs - ctxStartMs),
            tokens: llmRes.usage?.promptTokens ?? ctxTokens,
            stepIndex: baseStepIndex,
            metadata: { provider: resolved.provider, modelId: resolved.modelId },
          },
          {
            id: makeId('span'),
            track: 'reasoning',
            label: `LLM ${resolved.provider}/${resolved.modelId}`,
            startMs: llmStartMs,
            endMs: Math.max(llmStartMs, llmEndMs),
            durationMs: Math.max(0, llmEndMs - llmStartMs),
            tokens: llmRes.usage?.completionTokens ?? estimateMessageTokens(llmRes.content),
            stepIndex: baseStepIndex + 1,
            metadata: {
              provider: resolved.provider,
              modelId: resolved.modelId,
              hasReasoning: Boolean(llmRes.reasoningContent),
            },
          },
        ];

        if (llmRes.toolCalls && llmRes.toolCalls.length > 0) {
          llmRes.toolCalls.forEach((tc, idx) => {
            spans.push({
              id: makeId('span'),
              track: 'tool',
              label: `Tool call: ${tc.name}`,
              startMs: llmEndMs,
              endMs: llmEndMs,
              durationMs: 0,
              stepIndex: baseStepIndex + 2 + idx,
              metadata: { toolName: tc.name, callId: tc.id },
            });
            this.emitToolCall({
              slotId,
              slotName: slot.name,
              epochId: epoch.epochId,
              toolName: tc.name,
              codeOrArgs: tc.arguments,
              ok: true,
              durationMs: 0,
              metadata: { provider: resolved.provider, modelId: resolved.modelId, callId: tc.id },
            });
          });
        }

        if (llmRes.reasoningContent) {
          this.appendMessage(epoch.epochId, {
            id: makeId('msg'),
            role: 'thinking',
            step: 'thinking',
            urgency: delivery.urgency,
            content: llmRes.reasoningContent,
            timestamp: llmEndMs,
          });
        }

        this.appendMessage(epoch.epochId, {
          id: makeId('msg'),
          role: 'assistant',
          step: 'responding',
          urgency: delivery.urgency,
          content: llmRes.content,
          usage: llmRes.usage,
          timestamp: llmEndMs,
        });

        this.appendGanttSpans(epoch.epochId, spans, llmRes.usage);
        if (llmRes.usage) {
          const inputTokens = llmRes.usage.promptTokens || 0;
          const outputTokens = llmRes.usage.completionTokens || 0;
          const cacheReadTokens = llmRes.usage.cacheReadTokens || 0;
          const cacheWriteTokens = llmRes.usage.cacheWriteTokens || 0;
          if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens > 0) {
            this.emitUsageRecorded({
              slotId,
              provider: resolved.provider,
              modelId: resolved.modelId,
              inputTokens,
              outputTokens,
              ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
              ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
              durationMs: Math.max(0, llmEndMs - llmStartMs),
              source: 'live:webkernel',
            });
          }
        }
        rt.lastCompletedStep = 'responding';
        this.emitStreamDelta({
          slotId,
          epochId: epoch.epochId,
          kind: 'text',
          delta: '',
          done: true,
        });

        if (rt.abortedReason === 'crash') return 'crashed';
        if (rt.abortedReason === 'immediate_deliver') return 'preempted_immediate';
        if (rt.abortedReason === 'immediate_stop' || rt.pendingStop === 'immediate') {
          return 'stopped';
        }
        return 'completed';
      } catch (err) {
        if (rt.abortedReason === 'crash') {
          this.emitStreamDelta({ slotId, epochId: epoch.epochId, kind: 'text', delta: '', done: true });
          return 'crashed';
        }
        if (rt.abortedReason === 'immediate_deliver') {
          if (!this.db.isClosed()) {
            this.appendMessage(epoch.epochId, {
              id: makeId('msg'),
              role: 'system',
              step: 'control',
              urgency: 'immediate',
              aborted: true,
              content: `[aborted by immediate delivery] 在 responding 阶段被紧急消息即时打断，立即切换处理新指令。`,
              timestamp: Date.now(),
            });
          }
          this.emitStreamDelta({ slotId, epochId: epoch.epochId, kind: 'text', delta: '', done: true });
          return 'preempted_immediate';
        }
        if (rt.abortedReason === 'immediate_stop' || rt.pendingStop === 'immediate') {
          if (!this.db.isClosed()) {
            this.appendMessage(epoch.epochId, {
              id: makeId('msg'),
              role: 'system',
              step: 'control',
              urgency: 'immediate',
              aborted: true,
              content: `[aborted by immediate stop] 在 responding 阶段被强制立即停止${rt.stopReason ? `（原因：${rt.stopReason}）` : ''}。`,
              timestamp: Date.now(),
            });
          }
          this.emitStreamDelta({ slotId, epochId: epoch.epochId, kind: 'text', delta: '', done: true });
          return 'stopped';
        }
        if (!this.db.isClosed()) {
          const msg = err instanceof Error ? err.message : String(err);
          this.appendMessage(epoch.epochId, {
            id: makeId('msg'),
            role: 'assistant',
            step: 'responding',
            urgency: delivery.urgency,
            content: `[LLM 调用失败 · ${resolved.provider}/${resolved.modelId}] ${msg}`,
            timestamp: Date.now(),
          });
        }
        this.emitStreamDelta({ slotId, epochId: epoch.epochId, kind: 'text', delta: '', done: true });
        return 'stopped';
      }
    }

    const steps: Array<'thinking' | 'tool_call' | 'responding'> = [
      'thinking',
      'tool_call',
      'responding',
    ];
    const delayMs = delivery.stepDelayMs ?? this.defaultStepDelayMs;

    for (const stepName of steps) {
      const slot = this.loadSlotRow(slotId);
      if (!slot || slot.status === 'CRASHED' || slot.status === 'TERMINATED') {
        return 'crashed';
      }
      const epoch = this.loadEpochRow(slot.activeEpochId);
      if (!epoch) return 'stopped';

      const controller = new AbortController();
      rt.abortController = controller;
      rt.currentStep = stepName;

      try {
        if (stepName === 'responding' && this.dshAdapter && dshHealthy) {
          const dshStartMs = Date.now();
          const { resolved, llmConfig: dshLlmConfig, llmEnv } = this.buildDshTurnLlmParams(
            epoch,
            effectiveLlmConfig
          );
          const effectiveSystemPrompt = this.resolveEffectiveSystemPrompt(epoch.spec);
          const dshRes = await this.dshAdapter.executeTurn({
            prompt: delivery.content,
            spec: epoch.spec,
            presetId: epoch.spec.presetId,
            systemPrompt: effectiveSystemPrompt,
            llmConfig: dshLlmConfig,
            llmEnv,
            signal: controller.signal,
            onChunk: (chunk) => {
              if (chunk.type === 'thinking' && chunk.content) {
                this.emitStreamDelta({
                  slotId,
                  epochId: epoch.epochId,
                  kind: 'thinking',
                  delta: chunk.content,
                });
              } else if (chunk.type === 'text' && chunk.content) {
                this.emitStreamDelta({
                  slotId,
                  epochId: epoch.epochId,
                  kind: 'text',
                  delta: chunk.content,
                });
              }
            },
          });
          const dshEndMs = Date.now();
          if (dshRes.thinkingText) {
            this.appendMessage(epoch.epochId, {
              id: makeId('msg'),
              role: 'thinking',
              step: 'thinking',
              urgency: delivery.urgency,
              content: dshRes.thinkingText,
              timestamp: dshEndMs,
            });
          }
          this.appendMessage(epoch.epochId, {
            id: makeId('msg'),
            role: 'assistant',
            step: 'responding',
            urgency: delivery.urgency,
            content: dshRes.text || `[DSH · ${epoch.spec.model.modelId}] 完成`,
            timestamp: dshEndMs,
          });
          const dshInputTokens =
            dshRes.usage?.inputTokens ??
            (dshRes.text || dshRes.thinkingText
              ? estimateMessageTokens(`${effectiveSystemPrompt ?? ''}\n${delivery.content}`)
              : 0);
          const dshOutputTokens =
            dshRes.usage?.outputTokens ??
            (dshRes.text || dshRes.thinkingText
              ? estimateMessageTokens(`${dshRes.thinkingText || ''}\n${dshRes.text || ''}`)
              : 0);
          const dshCacheReadTokens = dshRes.usage?.cacheReadTokens ?? 0;
          const dshCacheWriteTokens = dshRes.usage?.cacheWriteTokens ?? 0;
          const dshTotalTokens =
            dshRes.usage?.totalTokens ??
            dshInputTokens + dshOutputTokens + dshCacheReadTokens + dshCacheWriteTokens;
          const dshUsageSummary: SessionUsageSummary | undefined =
            dshTotalTokens > 0
              ? {
                  promptTokens: dshInputTokens,
                  completionTokens: dshOutputTokens,
                  totalTokens: dshTotalTokens,
                  ...(dshCacheReadTokens > 0 ? { cacheReadTokens: dshCacheReadTokens } : {}),
                  ...(dshCacheWriteTokens > 0 ? { cacheWriteTokens: dshCacheWriteTokens } : {}),
                }
              : undefined;
          this.appendGanttSpans(
            epoch.epochId,
            [
              {
                id: makeId('span'),
                track: 'reasoning',
                label: `DSH ${epoch.spec.model.modelId}`,
                startMs: dshStartMs,
                endMs: dshEndMs,
                durationMs: Math.max(0, dshEndMs - dshStartMs),
                stepIndex: epoch.ganttSpans?.length ?? 0,
              },
            ],
            dshUsageSummary
          );
          if (dshTotalTokens > 0) {
            this.emitUsageRecorded({
              slotId,
              provider: resolved.provider,
              modelId: resolved.modelId,
              inputTokens: dshInputTokens,
              outputTokens: dshOutputTokens,
              ...(dshCacheReadTokens > 0 ? { cacheReadTokens: dshCacheReadTokens } : {}),
              ...(dshCacheWriteTokens > 0 ? { cacheWriteTokens: dshCacheWriteTokens } : {}),
              durationMs: Math.max(0, dshEndMs - dshStartMs),
              source: 'live:dsh',
            });
          }
          this.emitStreamDelta({
            slotId,
            epochId: epoch.epochId,
            kind: 'text',
            delta: '',
            done: true,
          });
        } else {
          const stepStartMs = Date.now();
          await sleepAbortable(delayMs, controller.signal);
          if (this.db.isClosed()) return 'stopped';
          const stepEndMs = Date.now();
          const stepMessage = this.buildSimulatedStepMessage(epoch, delivery, stepName);
          this.appendMessage(epoch.epochId, stepMessage);
          this.appendGanttSpans(epoch.epochId, [
            {
              id: makeId('span'),
              track: stepName === 'tool_call' ? 'tool' : stepName === 'thinking' ? 'reasoning' : 'context',
              label: `Step ${stepName}`,
              startMs: stepStartMs,
              endMs: stepEndMs,
              durationMs: Math.max(0, stepEndMs - stepStartMs),
              tokens: estimateMessageTokens(stepMessage.content),
              stepIndex: epoch.ganttSpans?.length ?? 0,
            },
          ]);
          if (stepName === 'tool_call') {
            const primaryTool = epoch.spec.env.tools[0] ?? 'inspect_context';
            this.emitToolCall({
              slotId,
              slotName: slot.name,
              epochId: epoch.epochId,
              toolName: primaryTool,
              codeOrArgs: delivery.content,
              ok: true,
              durationMs: Math.max(1, stepEndMs - stepStartMs),
              outputPreview: stepMessage.content,
              metadata: {
                provider: epoch.spec.model.provider,
                modelId: epoch.spec.model.modelId,
                mcpServers: epoch.spec.env.mcpServers,
              },
            });
          }
        }
      } catch {
        // 检查中断原因
        if (rt.abortedReason === 'crash') {
          return 'crashed';
        }
        if (rt.abortedReason === 'immediate_deliver') {
          if (!this.db.isClosed()) {
            this.appendMessage(epoch.epochId, {
              id: makeId('msg'),
              role: 'system',
              step: 'control',
              urgency: 'immediate',
              aborted: true,
              content: `[aborted by immediate delivery] 在 ${stepName} 阶段被紧急消息即时打断，立即切换处理新指令。`,
              timestamp: Date.now(),
            });
          }
          return 'preempted_immediate';
        }
        if (rt.abortedReason === 'immediate_stop' || rt.pendingStop === 'immediate') {
          if (!this.db.isClosed()) {
            this.appendMessage(epoch.epochId, {
              id: makeId('msg'),
              role: 'system',
              step: 'control',
              urgency: 'immediate',
              aborted: true,
              content: `[aborted by immediate stop] 在 ${stepName} 阶段被强制立即停止${rt.stopReason ? `（原因：${rt.stopReason}）` : ''}。`,
              timestamp: Date.now(),
            });
          }
          return 'stopped';
        }
        return 'stopped';
      }

      rt.lastCompletedStep = stepName;

      // 步末检查点（Step Boundary）：依次检查 immediate 中断 → step 停止 → step/steer 插队
      if (rt.abortedReason === 'crash') return 'crashed';
      if (rt.abortedReason === 'immediate_deliver') return 'preempted_immediate';
      if (rt.abortedReason === 'immediate_stop' || rt.pendingStop === 'immediate') {
        return 'stopped';
      }
      if (rt.pendingStop === 'step') {
        if (!this.db.isClosed()) {
          this.appendMessage(epoch.epochId, {
            id: makeId('msg'),
            role: 'system',
            step: 'control',
            urgency: 'step',
            content: `[checkpoint: stopped at step boundary after ${stepName}] 已在单步收尾处写入检查点并停机${rt.stopReason ? `（原因：${rt.stopReason}）` : ''}。`,
            timestamp: Date.now(),
          });
        }
        return 'stopped';
      }
      if (stepName !== 'responding' && rt.stepQueue.length > 0) {
        return 'steered_step';
      }
    }

    return 'completed';
  }

  private buildSimulatedStepMessage(
    epoch: SessionEpoch,
    delivery: QueuedDelivery,
    stepName: 'thinking' | 'tool_call' | 'responding'
  ): MetaMessage {
    const modelTag = `${epoch.spec.model.provider}/${epoch.spec.model.modelId}`;
    const thinkingTag = epoch.spec.model.thinking ?? 'medium';
    const primaryTool = epoch.spec.env.tools[0] ?? 'inspect_context';
    const brief = delivery.content.replace(/\s+/g, ' ').trim().slice(0, 72);

    if (stepName === 'thinking') {
      return {
        id: makeId('msg'),
        role: 'thinking',
        step: 'thinking',
        urgency: delivery.urgency,
        content: `[Epoch #${epoch.epochNumber} · ${modelTag} · thinking=${thinkingTag}] 正在分析指令「${brief}」，挂载环境 skills=[${epoch.spec.env.skills.join(',') || 'none'}]。`,
        timestamp: Date.now(),
      };
    }
    if (stepName === 'tool_call') {
      return {
        id: makeId('msg'),
        role: 'tool',
        step: 'tool_call',
        urgency: delivery.urgency,
        content: `[tool:${primaryTool}] 针对「${brief}」完成上下文检索与工具探测（mcp=[${epoch.spec.env.mcpServers.join(',') || 'none'}]）。`,
        timestamp: Date.now(),
      };
    }
    return {
      id: makeId('msg'),
      role: 'assistant',
      step: 'responding',
      urgency: delivery.urgency,
      content: `[Epoch #${epoch.epochNumber} · ${modelTag}] 已完成指令「${brief}」的推理与执行（工具面：${epoch.spec.env.tools.join(', ') || '无'}）。`,
      timestamp: Date.now(),
    };
  }

  private async invokeWebKernelLlm(
    epoch: SessionEpoch,
    prompt: string,
    resolved: {
      provider: string;
      modelId: string;
      baseUrl: string;
      apiKey?: string;
    },
    cfg: MetaLlmConfig | undefined,
    signal: AbortSignal
  ): Promise<{
    content: string;
    reasoningContent?: string;
    usage?: SessionUsageSummary;
    toolCalls?: Array<{ id?: string; name: string; arguments?: string }>;
  }> {
    const base = resolved.baseUrl.replace(/\/+$/, '');
    const headers: Record<string, string> = { ...(cfg?.headers ?? {}) };

    const historyMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const m of epoch.messages.slice(-16)) {
      if (m.role === 'user' || m.role === 'assistant') {
        historyMessages.push({ role: m.role, content: m.content });
      }
    }
    if (!historyMessages.some((m) => m.role === 'user' && m.content === prompt)) {
      historyMessages.push({ role: 'user', content: prompt });
    }

    const effectiveSystemPrompt = this.resolveEffectiveSystemPrompt(epoch.spec);

    if (resolved.provider === 'anthropic' || base.endsWith('/anthropic')) {
      const url = base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`;
      if (resolved.apiKey) headers['x-api-key'] = resolved.apiKey;
      if (!headers['anthropic-version']) headers['anthropic-version'] = '2023-06-01';
      const body: Record<string, unknown> = {
        model: resolved.modelId,
        max_tokens: 4096,
        messages: historyMessages,
        stream: true,
      };
      if (effectiveSystemPrompt) {
        body.system = effectiveSystemPrompt;
      }
      const thinkingLevel = epoch.spec.model.thinking;
      if (thinkingLevel === 'low' || thinkingLevel === 'medium' || thinkingLevel === 'high') {
        const budgetTokens =
          thinkingLevel === 'low' ? 2048 : thinkingLevel === 'high' ? 16384 : 8192;
        body.thinking = { type: 'enabled', budget_tokens: budgetTokens };
        body.max_tokens = Math.max(4096, budgetTokens + 4096);
      }

      const textParts: string[] = [];
      const thinkingParts: string[] = [];
      const toolCallByIndex = new Map<number, { id?: string; name: string; arguments: string }>();
      let promptTokens = 0;
      let completionTokens = 0;

      const sseRes = await this.llmWeb.fetchSse(
        url,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'text/event-stream, application/json',
            ...headers,
          },
          body: JSON.stringify(body),
          timeoutMs: cfg?.timeoutMs ?? 60_000,
          signal,
          cacheTtlMs: false,
        },
        (data) => {
          const trimmed = data.trim();
          if (!trimmed || trimmed === '[DONE]') return;
          let parsed: {
            type?: string;
            index?: number;
            message?: { usage?: { input_tokens?: number; output_tokens?: number } };
            content_block?: { type?: string; id?: string; name?: string; text?: string; thinking?: string };
            delta?: { type?: string; text?: string; thinking?: string; partial_json?: string };
            usage?: { input_tokens?: number; output_tokens?: number };
          };
          try {
            parsed = JSON.parse(trimmed);
          } catch {
            return;
          }
          if (parsed.type === 'message_start') {
            if (typeof parsed.message?.usage?.input_tokens === 'number') {
              promptTokens = parsed.message.usage.input_tokens;
            }
            if (typeof parsed.message?.usage?.output_tokens === 'number') {
              completionTokens = Math.max(completionTokens, parsed.message.usage.output_tokens);
            }
          } else if (parsed.type === 'content_block_start') {
            const idx = typeof parsed.index === 'number' ? parsed.index : toolCallByIndex.size;
            const blk = parsed.content_block;
            if (blk?.type === 'tool_use' && typeof blk.name === 'string') {
              toolCallByIndex.set(idx, {
                id: typeof blk.id === 'string' ? blk.id : undefined,
                name: blk.name,
                arguments: '',
              });
            }
          } else if (parsed.type === 'content_block_delta') {
            const d = parsed.delta;
            if (d?.type === 'thinking_delta' && typeof d.thinking === 'string' && d.thinking) {
              thinkingParts.push(d.thinking);
              this.emitStreamDelta({
                slotId: epoch.slotId,
                epochId: epoch.epochId,
                kind: 'thinking',
                delta: d.thinking,
              });
            } else if (d?.type === 'text_delta' && typeof d.text === 'string' && d.text) {
              textParts.push(d.text);
              this.emitStreamDelta({
                slotId: epoch.slotId,
                epochId: epoch.epochId,
                kind: 'text',
                delta: d.text,
              });
            } else if (d?.type === 'input_json_delta' && typeof d.partial_json === 'string') {
              const idx = typeof parsed.index === 'number' ? parsed.index : toolCallByIndex.size - 1;
              const existing = toolCallByIndex.get(idx);
              if (existing) {
                existing.arguments += d.partial_json;
              }
            }
          } else if (parsed.type === 'message_delta') {
            if (typeof parsed.usage?.input_tokens === 'number') {
              promptTokens = Math.max(promptTokens, parsed.usage.input_tokens);
            }
            if (typeof parsed.usage?.output_tokens === 'number') {
              completionTokens = parsed.usage.output_tokens;
            }
          }
        }
      );

      if (!sseRes.isEventStream) {
        const res = sseRes.bodyText
          ? (JSON.parse(sseRes.bodyText) as {
              content?: Array<{ type?: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown }>;
              usage?: { input_tokens?: number; output_tokens?: number };
            })
          : {};
        const blocks = Array.isArray(res?.content) ? res.content : [];
        const fallbackTools: Array<{ id?: string; name: string; arguments?: string }> = [];
        for (const b of blocks) {
          if (b?.type === 'thinking' && typeof b.thinking === 'string') {
            thinkingParts.push(b.thinking);
          } else if (b?.type === 'text' && typeof b.text === 'string') {
            textParts.push(b.text);
          } else if (b?.type === 'tool_use' && typeof b.name === 'string') {
            fallbackTools.push({
              id: typeof b.id === 'string' ? b.id : undefined,
              name: b.name,
              arguments: b.input !== undefined ? JSON.stringify(b.input) : undefined,
            });
          }
        }
        promptTokens = typeof res?.usage?.input_tokens === 'number' ? res.usage.input_tokens : 0;
        completionTokens = typeof res?.usage?.output_tokens === 'number' ? res.usage.output_tokens : 0;
        const usage =
          promptTokens > 0 || completionTokens > 0
            ? { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens }
            : undefined;
        return {
          content: textParts.join('\n').trim() || `[WebKernel LLM · ${resolved.modelId}] 已收到空回复响应。`,
          ...(thinkingParts.length > 0 ? { reasoningContent: thinkingParts.join('\n').trim() } : {}),
          ...(usage ? { usage } : {}),
          ...(fallbackTools.length > 0 ? { toolCalls: fallbackTools } : {}),
        };
      }

      const toolCalls = Array.from(toolCallByIndex.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, tc]) => ({
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments || undefined,
        }));
      const usage =
        promptTokens > 0 || completionTokens > 0
          ? { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens }
          : undefined;
      return {
        content: textParts.join('').trim() || `[WebKernel LLM · ${resolved.modelId}] 已收到空回复响应。`,
        ...(thinkingParts.length > 0 ? { reasoningContent: thinkingParts.join('').trim() } : {}),
        ...(usage ? { usage } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      };
    }

    // OpenAI-compatible (DeepSeek, OpenAI, DashScope, Zhipu GLM Coding Plan, etc.)
    const url = `${base}/chat/completions`;
    if (resolved.apiKey) headers['Authorization'] = `Bearer ${resolved.apiKey}`;
    const apiMessages: Array<{ role: string; content: string }> = [];
    if (effectiveSystemPrompt) {
      apiMessages.push({ role: 'system', content: effectiveSystemPrompt });
    }
    for (const m of historyMessages) {
      apiMessages.push(m);
    }

    const body: Record<string, unknown> = {
      model: resolved.modelId,
      messages: apiMessages,
      stream: true,
      stream_options: { include_usage: true },
    };
    const thinkingLevel = epoch.spec.model.thinking;
    const providerLower = resolved.provider.toLowerCase();
    const modelLower = resolved.modelId.toLowerCase();
    const isZaiGlm =
      providerLower === 'zai' ||
      providerLower === 'zai-coding-cn' ||
      providerLower === 'zhipu' ||
      providerLower === 'zhipuai' ||
      providerLower === 'zhipuai-coding-plan' ||
      modelLower.startsWith('glm-');
    if (isZaiGlm) {
      if (thinkingLevel === 'off') {
        body.thinking = { type: 'disabled' };
      } else if (thinkingLevel === 'low' || thinkingLevel === 'medium' || thinkingLevel === 'high') {
        body.thinking = { type: 'enabled' };
      }
    } else if (thinkingLevel === 'low' || thinkingLevel === 'medium' || thinkingLevel === 'high') {
      const isOpenAiReasoning =
        (providerLower === 'openai' || providerLower === 'openai-codex') &&
        (/^(?:o1|o3|o4|gpt-5)/i.test(modelLower) || modelLower.includes('reasoner'));
      const isOpenRouter = providerLower === 'openrouter';
      if (isOpenAiReasoning || isOpenRouter) {
        body.reasoning_effort = thinkingLevel;
      }
    }

    const contentParts: string[] = [];
    const reasoningParts: string[] = [];
    const streamedToolCalls = new Map<number, { id?: string; name: string; arguments: string }>();
    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;

    const handleOpenAiSseData = (data: string): void => {
      const trimmed = data.trim();
      if (!trimmed || trimmed === '[DONE]') return;
      let parsed: {
        choices?: Array<{
          delta?: {
            content?: string | null;
            reasoning_content?: string | null;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      };
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return;
      }
      const delta = parsed?.choices?.[0]?.delta;
      if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content) {
        reasoningParts.push(delta.reasoning_content);
        this.emitStreamDelta({
          slotId: epoch.slotId,
          epochId: epoch.epochId,
          kind: 'thinking',
          delta: delta.reasoning_content,
        });
      }
      if (typeof delta?.content === 'string' && delta.content) {
        contentParts.push(delta.content);
        this.emitStreamDelta({
          slotId: epoch.slotId,
          epochId: epoch.epochId,
          kind: 'text',
          delta: delta.content,
        });
      }
      if (Array.isArray(delta?.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = typeof tc.index === 'number' ? tc.index : streamedToolCalls.size;
          const prev = streamedToolCalls.get(idx) ?? { id: tc.id, name: '', arguments: '' };
          if (typeof tc.id === 'string' && tc.id) prev.id = tc.id;
          if (typeof tc.function?.name === 'string' && tc.function.name) {
            prev.name += tc.function.name;
          }
          if (typeof tc.function?.arguments === 'string' && tc.function.arguments) {
            prev.arguments += tc.function.arguments;
          }
          streamedToolCalls.set(idx, prev);
        }
      }
      if (parsed?.usage) {
        if (typeof parsed.usage.prompt_tokens === 'number') {
          promptTokens = parsed.usage.prompt_tokens;
        }
        if (typeof parsed.usage.completion_tokens === 'number') {
          completionTokens = parsed.usage.completion_tokens;
        }
        if (typeof parsed.usage.total_tokens === 'number') {
          totalTokens = parsed.usage.total_tokens;
        }
      }
    };

    const runOpenAiSse = async (reqBody: Record<string, unknown>) =>
      this.llmWeb.fetchSse(
        url,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'text/event-stream, application/json',
            ...headers,
          },
          body: JSON.stringify(reqBody),
          timeoutMs: cfg?.timeoutMs ?? 60_000,
          signal,
          cacheTtlMs: false,
        },
        handleOpenAiSseData
      );

    let sseRes;
    try {
      sseRes = await runOpenAiSse(body);
    } catch (err) {
      if (
        err instanceof WebKernelError &&
        err.code === 'HTTP_ERROR' &&
        err.status === 400 &&
        /stream_options/i.test(err.message)
      ) {
        const retryBody = { ...body };
        delete retryBody.stream_options;
        sseRes = await runOpenAiSse(retryBody);
      } else {
        throw err;
      }
    }

    if (!sseRes.isEventStream) {
      const res = sseRes.bodyText
        ? (JSON.parse(sseRes.bodyText) as {
            choices?: Array<{
              message?: {
                content?: string;
                reasoning_content?: string;
                tool_calls?: Array<{
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
            usage?: {
              prompt_tokens?: number;
              completion_tokens?: number;
              total_tokens?: number;
            };
          })
        : {};
      const msg = res?.choices?.[0]?.message;
      const rawContent = typeof msg?.content === 'string' ? msg.content : '';
      let reasoningContent = msg?.reasoning_content?.trim() || undefined;
      let content = rawContent.trim();
      if (!reasoningContent && rawContent) {
        const extracted = extractThinkBlocks(rawContent);
        if (extracted.thinking) {
          reasoningContent = extracted.thinking;
          content = extracted.answer;
        }
      }
      if (!content) {
        content = `[WebKernel LLM · ${resolved.modelId}] 已收到空回复响应。`;
      }
      const toolCalls = Array.isArray(msg?.tool_calls)
        ? msg.tool_calls
            .filter((tc) => typeof tc?.function?.name === 'string')
            .map((tc) => ({
              id: tc.id,
              name: tc.function!.name!,
              arguments: tc.function?.arguments,
            }))
        : undefined;
      promptTokens = typeof res?.usage?.prompt_tokens === 'number' ? res.usage.prompt_tokens : 0;
      completionTokens =
        typeof res?.usage?.completion_tokens === 'number' ? res.usage.completion_tokens : 0;
      totalTokens =
        typeof res?.usage?.total_tokens === 'number'
          ? res.usage.total_tokens
          : promptTokens + completionTokens;
      const usage =
        promptTokens > 0 || completionTokens > 0 || totalTokens > 0
          ? { promptTokens, completionTokens, totalTokens }
          : undefined;
      return {
        content,
        ...(reasoningContent ? { reasoningContent } : {}),
        ...(usage ? { usage } : {}),
        ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
      };
    }

    const rawContent = contentParts.join('');
    let reasoningContent = reasoningParts.join('').trim() || undefined;
    let content = rawContent.trim();
    if (!reasoningContent && rawContent) {
      const extracted = extractThinkBlocks(rawContent);
      if (extracted.thinking) {
        reasoningContent = extracted.thinking;
        content = extracted.answer;
      }
    }
    if (!content) {
      content = `[WebKernel LLM · ${resolved.modelId}] 已收到空回复响应。`;
    }
    const toolCalls = Array.from(streamedToolCalls.entries())
      .sort((a, b) => a[0] - b[0])
      .filter(([, tc]) => Boolean(tc.name))
      .map(([, tc]) => ({
        id: tc.id,
        name: tc.name,
        arguments: tc.arguments || undefined,
      }));
    if (totalTokens === 0 && (promptTokens > 0 || completionTokens > 0)) {
      totalTokens = promptTokens + completionTokens;
    }
    const usage =
      promptTokens > 0 || completionTokens > 0 || totalTokens > 0
        ? { promptTokens, completionTokens, totalTokens }
        : undefined;

    return {
      content,
      ...(reasoningContent ? { reasoningContent } : {}),
      ...(usage ? { usage } : {}),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    };
  }

  // ---------- 4. stop（3 级终止：immediate / step / turn） ----------

  public async stop(slotId: string, input: StopInput = {}): Promise<StopResult> {
    return this.stopInternal(slotId, {
      urgency: input.urgency ?? 'step',
      reason: input.reason,
      keepTransitioning: false,
    });
  }

  private async stopInternal(
    slotId: string,
    options: { urgency: Urgency; reason?: string; keepTransitioning: boolean }
  ): Promise<StopResult> {
    const slot = this.requireSlot(slotId);
    const urgency: Urgency =
      options.urgency === 'immediate' || options.urgency === 'step' || options.urgency === 'turn'
        ? options.urgency
        : 'step';
    const rt = this.getRuntime(slotId);

    if (!rt.running && !rt.loopPromise) {
      const activeEpoch = this.requireEpoch(slot.activeEpochId);
      return {
        slotId,
        urgency,
        wasRunning: false,
        status: slot.status,
        slot,
        activeEpoch,
      };
    }

    // 紧急度单调升级（immediate > step > turn）
    if (!rt.pendingStop || URGENCY_RANK[urgency] >= URGENCY_RANK[rt.pendingStop]) {
      rt.pendingStop = urgency;
    }
    if (options.reason) rt.stopReason = options.reason;
    if (options.keepTransitioning) {
      rt.keepTransitioningOnExit = true;
    }

    slot.pendingStop = rt.pendingStop;
    if (!options.keepTransitioning && slot.status !== 'TRANSITIONING') {
      slot.status = 'STOPPING';
    }
    slot.updatedAt = Date.now();
    this.saveSlot(slot);

    if (urgency === 'immediate') {
      rt.abortedReason = 'immediate_stop';
      rt.abortController?.abort();
    }

    const pendingLoop = rt.loopPromise;
    if (pendingLoop) {
      await pendingLoop;
    }

    const finalSlot = this.requireSlot(slotId);
    const activeEpoch = this.requireEpoch(finalSlot.activeEpochId);
    return {
      slotId,
      urgency,
      wasRunning: true,
      status: finalSlot.status,
      stoppedAtStep: rt.lastCompletedStep,
      slot: finalSlot,
      activeEpoch,
    };
  }

  // ---------- 5. compact（identity / agentic / pointer_fold） ----------

  public compact(sourceId: string, input: CompactInput = {}): CompactResult {
    const sourceEpoch = this.resolveEpochFromSlotOrEpochId(sourceId);
    const strategy: CompactStrategy =
      input.strategy === 'identity' ||
      input.strategy === 'agentic' ||
      input.strategy === 'pointer_fold'
        ? input.strategy
        : 'agentic';
    const now = Date.now();
    const messages = sourceEpoch.messages;

    if (strategy === 'identity') {
      const cloned: MetaMessage[] = messages.map((m, idx) => ({
        ...m,
        id: makeId(`seed_${idx}`),
        pointerIds: m.pointerIds ? [...m.pointerIds] : undefined,
      }));
      return {
        sourceEpochId: sourceEpoch.epochId,
        slotId: sourceEpoch.slotId,
        strategy,
        summary: `Identity 原样保留（共 ${cloned.length} 条消息）`,
        seedMessages: cloned,
        droppedCount: 0,
        preservedPointers: [],
      };
    }

    if (strategy === 'agentic') {
      const keepTail = messages.length > 2 ? 2 : 0;
      const dropped = messages.slice(0, messages.length - keepTail);
      const tail = messages.slice(messages.length - keepTail);
      const summary = buildCompactSummaryText(
        dropped.length > 0 ? dropped : messages,
        input.instructions
      );
      const seedMsg: MetaMessage = {
        id: makeId('seed_agentic'),
        role: 'system',
        step: 'seed',
        content: `[SeedContext · agentic] 源自 ${sourceEpoch.epochId}（压缩 ${dropped.length} 条历史）：${summary}`,
        timestamp: now,
      };
      const tailCloned: MetaMessage[] = tail.map((m, idx) => ({
        ...m,
        id: makeId(`tail_${idx}`),
        pointerIds: m.pointerIds ? [...m.pointerIds] : undefined,
      }));
      return {
        sourceEpochId: sourceEpoch.epochId,
        slotId: sourceEpoch.slotId,
        strategy,
        summary,
        seedMessages: [seedMsg, ...tailCloned],
        droppedCount: dropped.length,
        preservedPointers: [],
      };
    }

    // pointer_fold：将被折叠旧消息块落盘为 Pointer Kernel `agent.context_chunk` 复合节点
    const keepTail = messages.length > 2 ? 2 : messages.length === 2 ? 1 : 0;
    const folded = messages.slice(0, messages.length - keepTail);
    const tail = messages.slice(messages.length - keepTail);
    const summary = buildCompactSummaryText(
      folded.length > 0 ? folded : messages,
      input.instructions
    );

    const preservedPointers: string[] = [];
    if (folded.length > 0) {
      const chunkNode = this.persistContextChunkPointer(sourceEpoch, folded, summary, input.instructions);
      preservedPointers.push(chunkNode.id);
    }

    const pointerHint =
      preservedPointers.length > 0
        ? `可召回上下文块指针：${preservedPointers.join(', ')}（经 pointer.decompose("${preservedPointers[0]}") 随时展开原文）`
        : '无历史消息需要折叠';

    const seedMsg: MetaMessage = {
      id: makeId('seed_ptrfold'),
      role: 'system',
      step: 'seed',
      pointerIds: preservedPointers.length > 0 ? [...preservedPointers] : undefined,
      content: `[SeedContext · pointer_fold] 源自 ${sourceEpoch.epochId}（折叠 ${folded.length} 条旧消息）。${pointerHint}。摘要：${summary}`,
      timestamp: now,
    };

    const tailCloned: MetaMessage[] = tail.map((m, idx) => ({
      ...m,
      id: makeId(`tail_${idx}`),
      pointerIds: m.pointerIds ? [...m.pointerIds] : undefined,
    }));

    return {
      sourceEpochId: sourceEpoch.epochId,
      slotId: sourceEpoch.slotId,
      strategy,
      summary,
      seedMessages: [seedMsg, ...tailCloned],
      droppedCount: folded.length,
      preservedPointers,
    };
  }

  private persistContextChunkPointer(
    sourceEpoch: SessionEpoch,
    foldedMessages: MetaMessage[],
    summary: string,
    instructions?: string
  ): PointerNode {
    const chunkId = makeId('chunk');
    return this.db.transaction(() => {
      const memberSpecs = foldedMessages.map((msg, idx) => {
        const snippet = msg.content.replace(/\s+/g, ' ').trim().slice(0, 80);
        const atom = this.pointer.createAtom({
          kind: AGENT_CONTEXT_MESSAGE_KIND,
          label: `[${msg.role}] ${snippet}`,
          props: {
            messageId: msg.id,
            role: msg.role,
            content: msg.content,
            sender: msg.sender ?? null,
            step: msg.step ?? null,
            timestamp: msg.timestamp,
            sourceEpochId: sourceEpoch.epochId,
            slotId: sourceEpoch.slotId,
            order: idx,
          },
          contentHash: sha256(JSON.stringify(msg)),
        });
        return { id: atom.id, orderIndex: idx, props: { role: msg.role, messageId: msg.id } };
      });

      const chunkNode = this.pointer.compose({
        kind: AGENT_CONTEXT_CHUNK_KIND,
        label: `ContextChunk(${sourceEpoch.epochId}, ${foldedMessages.length} msgs)`,
        alias: contextChunkAliasFor(chunkId),
        members: memberSpecs,
        props: {
          chunkId,
          sourceEpochId: sourceEpoch.epochId,
          slotId: sourceEpoch.slotId,
          messageCount: foldedMessages.length,
          summary,
          instructions: instructions ?? null,
          messages: foldedMessages,
        },
        contentHash: sha256(JSON.stringify(foldedMessages)),
      });

      const epochPtr = sourceEpoch.pointerId ?? this.pointer.resolve(epochAliasFor(sourceEpoch.epochId))?.id;
      if (epochPtr) {
        this.pointer.link(epochPtr, chunkNode.id, 'FOLDED_INTO', {
          chunkId,
          messageCount: foldedMessages.length,
        });
      }

      return chunkNode;
    });
  }

  // ---------- 6. transform（原子属性变换流水线） ----------

  public async transform(slotId: string, input: TransformInput): Promise<TransformResult> {
    const slot = this.requireSlot(slotId);
    if (slot.status === 'TERMINATED') {
      throw new SessionMetaError('SLOT_TERMINATED', `Slot 已终止，无法执行 transform: ${slotId}`);
    }
    if (slot.status === 'TRANSITIONING') {
      throw new SessionMetaError('CONFLICT', `Slot 正在执行 transform 过渡中: ${slotId}`);
    }

    const currentEpoch = this.requireEpoch(slot.activeEpochId);
    this.assertTransformAuthorized(slotId, currentEpoch.spec, input);

    const prevStatus = slot.status;
    // 1. 加过渡锁（TRANSITIONING）：此后到达的 deliver 自动缓冲至 slot.mailbox，零丢消息
    slot.status = 'TRANSITIONING';
    slot.updatedAt = Date.now();
    this.saveSlot(slot);

    let bufferedMailbox: QueuedDelivery[] = [];
    let previousEpoch: SessionEpoch;
    let activeEpoch: SessionEpoch;
    let compacted: CompactResult;

    try {
      // 2. 复用 stop 原语确保活跃推理彻底停机（保持 TRANSITIONING 过渡锁）
      await this.stopInternal(slotId, {
        urgency: input.stopUrgency ?? 'step',
        reason: 'transform',
        keepTransitioning: true,
      });

      // 3. 重新读取已冻结的旧 Epoch 并执行 compact
      const frozenEpoch = this.requireEpoch(slot.activeEpochId);
      compacted = this.compact(frozenEpoch.epochId, {
        strategy: input.compactStrategy ?? 'agentic',
        instructions: input.compactInstructions,
      });

      const nextSpec = mergeSpec(frozenEpoch.spec, input.specPatch);
      const now = Date.now();
      const newEpochId = makeId('epoch');
      const newEpochNumber = frozenEpoch.epochNumber + 1;

      // 4. 单事务原子提交：归档旧 Epoch → 创建新 Epoch → 写入 SUPERSEDES 血缘边 → 原子替换 activeEpochId → 解锁并取出 mailbox
      const swapped = this.db.transaction(() => {
        const latestSlot = this.requireSlot(slotId);
        const archivedOld: SessionEpoch = {
          ...frozenEpoch,
          archived: true,
          archivedAt: now,
        };
        this.saveEpoch(archivedOld);

        const oldEpochPtrId =
          archivedOld.pointerId ?? this.pointer.resolve(epochAliasFor(archivedOld.epochId))?.id;
        if (oldEpochPtrId) {
          this.pointer.updateNode(oldEpochPtrId, {
            props: { archived: true, archivedAt: now },
          });
        }

        const slotPtrId =
          latestSlot.pointerId ?? this.pointer.resolve(slotAliasFor(slotId))?.id;
        const newEpochNode = this.createEpochPointer(slotPtrId, {
          epochId: newEpochId,
          slotId,
          epochNumber: newEpochNumber,
          spec: nextSpec,
          archived: false,
          supersedesEpochId: archivedOld.epochId,
          compactStrategy: compacted.strategy,
        });

        if (oldEpochPtrId) {
          this.pointer.link(newEpochNode.id, oldEpochPtrId, 'SUPERSEDES', {
            slotId,
            fromEpochId: archivedOld.epochId,
            toEpochId: newEpochId,
            compactStrategy: compacted.strategy,
          });
        }

        const nextEpoch: SessionEpoch = {
          epochId: newEpochId,
          slotId,
          epochNumber: newEpochNumber,
          spec: nextSpec,
          messages: compacted.seedMessages,
          archived: false,
          supersedesEpochId: archivedOld.epochId,
          compactStrategy: compacted.strategy,
          compactSummary: compacted.summary,
          preservedPointers: compacted.preservedPointers,
          pointerId: newEpochNode.id,
          createdAt: now,
        };
        this.saveEpoch(nextEpoch);

        const drained = [...latestSlot.mailbox];
        latestSlot.activeEpochId = newEpochId;
        latestSlot.status = 'IDLE';
        latestSlot.pendingStop = undefined;
        latestSlot.mailbox = [];
        latestSlot.updatedAt = now;
        this.saveSlot(latestSlot);

        this.recordEvent({
          slotId,
          parentSlotId: latestSlot.parentSlotId,
          kind: 'TRANSFORM',
          summary: `原子变换 Epoch #${archivedOld.epochNumber} → #${newEpochNumber}（${nextSpec.model.provider}/${nextSpec.model.modelId}，compact=${compacted.strategy}，排空邮箱 ${drained.length} 条）`,
          details: {
            fromEpochId: archivedOld.epochId,
            toEpochId: newEpochId,
            compactStrategy: compacted.strategy,
            preservedPointers: compacted.preservedPointers,
            drainedMailboxCount: drained.length,
            actor: input.actor ?? 'user',
          },
        });

        return { archivedOld, nextEpoch, drained };
      });

      previousEpoch = swapped.archivedOld;
      activeEpoch = swapped.nextEpoch;
      bufferedMailbox = swapped.drained;
    } catch (err) {
      // 异常恢复：避免 Slot 永久卡死在 TRANSITIONING
      const currentSlot = this.loadSlotRow(slotId);
      if (currentSlot && currentSlot.status === 'TRANSITIONING') {
        currentSlot.status = prevStatus === 'CRASHED' ? 'CRASHED' : 'IDLE';
        currentSlot.pendingStop = undefined;
        currentSlot.updatedAt = Date.now();
        this.saveSlot(currentSlot);
      }
      throw err;
    }

    // 5. 自动排空过渡期缓冲进入 mailbox 的消息至新 Epoch
    for (const queued of bufferedMailbox) {
      await this.deliver(slotId, {
        content: queued.content,
        role: queued.role,
        urgency: queued.urgency,
        sender: queued.sender,
        stepDelayMs: queued.stepDelayMs,
      });
    }

    return {
      slot: this.requireSlot(slotId),
      previousEpoch,
      activeEpoch: this.requireEpoch(activeEpoch.epochId),
      compact: compacted,
      drainedMailboxCount: bufferedMailbox.length,
    };
  }

  private assertTransformAuthorized(
    slotId: string,
    currentSpec: SessionSpec,
    input: TransformInput
  ): void {
    if (input.actor !== 'self' || input.approved === true) return;
    const patch = input.specPatch ?? {};
    const escalations: string[] = [];

    if (patch.model) {
      if (patch.model.provider && patch.model.provider !== currentSpec.model.provider) {
        escalations.push(`model.provider(${currentSpec.model.provider} -> ${patch.model.provider})`);
      }
      if (patch.model.modelId && patch.model.modelId !== currentSpec.model.modelId) {
        escalations.push(`model.modelId(${currentSpec.model.modelId} -> ${patch.model.modelId})`);
      }
      if (patch.model.thinking && patch.model.thinking !== currentSpec.model.thinking) {
        escalations.push(`model.thinking(${currentSpec.model.thinking} -> ${patch.model.thinking})`);
      }
    }

    if (patch.env) {
      const checkExpansion = (field: 'tools' | 'mcpServers' | 'plugins'): void => {
        const nextList = patch.env?.[field];
        if (!nextList) return;
        const currentSet = new Set(currentSpec.env[field]);
        const added = dedupeStrings(nextList).filter((item) => !currentSet.has(item));
        if (added.length > 0) {
          escalations.push(`env.${field}(+${added.join(',')})`);
        }
      };
      checkExpansion('tools');
      checkExpansion('mcpServers');
      checkExpansion('plugins');
    }

    if (patch.kernelPolicy) {
      const curKp = normalizeKernelPolicy(currentSpec.kernelPolicy, DEFAULT_KERNEL_POLICY);
      for (const flag of ['enabled', 'allowBash', 'allowNetwork', 'allowFileWrite'] as const) {
        if (patch.kernelPolicy[flag] === true && curKp[flag] === false) {
          escalations.push(`kernelPolicy.${flag}(false -> true)`);
        }
      }
    }

    if (escalations.length > 0) {
      throw new SessionMetaError(
        'APPROVAL_REQUIRED',
        `自发提权拦截 (APPROVAL_REQUIRED)：actor="self" 试图修改受控规格 [${escalations.join('; ')}]，必须先经人工审批 (approved: true)`,
        { slotId, escalations }
      );
    }
  }

  // ---------- 7. fork（无损独立复制） ----------

  public fork(sourceId: string, input: ForkInput = {}): ForkResult {
    const sourceEpoch = this.resolveEpochFromSlotOrEpochId(sourceId);
    const sourceSlot = this.requireSlot(sourceEpoch.slotId);

    let parentSlot: SessionSlot | null = null;
    if (input.parentSlotId) {
      parentSlot = this.requireSlot(input.parentSlotId);
    }

    const strategy: CompactStrategy = input.compactStrategy ?? 'identity';
    const compacted = this.compact(sourceEpoch.epochId, {
      strategy,
      instructions: input.compactInstructions,
    });
    const nextSpec = mergeSpec(sourceEpoch.spec, input.specPatch);
    const restartPolicy = normalizeRestartPolicy(input.restartPolicy ?? sourceSlot.restartPolicy);
    const now = Date.now();
    const newSlotId = makeId('slot');
    const newEpochId = makeId('epoch');
    const newName =
      input.name?.trim() || `${sourceSlot.name} (Fork #${sourceEpoch.epochNumber})`;

    return this.db.transaction(() => {
      const slotNode = this.createSlotPointer(newSlotId, newName, parentSlot, nextSpec, restartPolicy);
      const epochNode = this.createEpochPointer(slotNode.id, {
        epochId: newEpochId,
        slotId: newSlotId,
        epochNumber: 1,
        spec: nextSpec,
        archived: false,
        forkedFromEpochId: sourceEpoch.epochId,
        compactStrategy: compacted.strategy,
      });

      const sourceEpochPtrId =
        sourceEpoch.pointerId ?? this.pointer.resolve(epochAliasFor(sourceEpoch.epochId))?.id;
      if (sourceEpochPtrId) {
        this.pointer.link(epochNode.id, sourceEpochPtrId, 'FORKED_FROM', {
          sourceSlotId: sourceSlot.slotId,
          sourceEpochId: sourceEpoch.epochId,
          targetSlotId: newSlotId,
          targetEpochId: newEpochId,
          compactStrategy: compacted.strategy,
        });
      }

      const newSlot: SessionSlot = {
        slotId: newSlotId,
        name: newName,
        parentSlotId: parentSlot?.slotId,
        activeEpochId: newEpochId,
        status: 'IDLE',
        restartPolicy,
        restartTimestamps: [],
        mailbox: [],
        pointerId: slotNode.id,
        createdAt: now,
        updatedAt: now,
      };
      const newEpoch: SessionEpoch = {
        epochId: newEpochId,
        slotId: newSlotId,
        epochNumber: 1,
        spec: nextSpec,
        messages: compacted.seedMessages,
        archived: false,
        forkedFromEpochId: sourceEpoch.epochId,
        compactStrategy: compacted.strategy,
        compactSummary: compacted.summary,
        preservedPointers: compacted.preservedPointers,
        pointerId: epochNode.id,
        createdAt: now,
      };

      this.saveSlot(newSlot);
      this.saveEpoch(newEpoch);
      this.recordEvent({
        slotId: newSlotId,
        parentSlotId: parentSlot?.slotId,
        kind: 'FORK',
        summary: `从 ${sourceSlot.name} / Epoch #${sourceEpoch.epochNumber} 独立复制「${newName}」(compact=${compacted.strategy})`,
        details: {
          sourceSlotId: sourceSlot.slotId,
          sourceEpochId: sourceEpoch.epochId,
          newEpochId,
          compactStrategy: compacted.strategy,
          preservedPointers: compacted.preservedPointers,
        },
      });

      return {
        slot: newSlot,
        epoch: newEpoch,
        sourceEpochId: sourceEpoch.epochId,
        compact: compacted,
      };
    });
  }

  // ---------- 7b. Session DB Browse, Trim, CompactRange, ForkAt & Resume ----------

  public listSessions(input: ListSessionsInput = {}): ListSessionsResult {
    if (this.db.isClosed()) {
      return { sessions: [], total: 0, nextCursor: null };
    }
    const rows = this.db.sqlQuery<RawSlotRow>(
      'SELECT * FROM agent_slots ORDER BY updated_at DESC'
    );
    const slots = rows.map(mapSlotRow);
    const byId = new Map<string, SessionSlot>();
    for (const s of slots) byId.set(s.slotId, s);

    const resolveHierarchy = (slot: SessionSlot): { rootSlotId: string; depth: number } => {
      let cur: SessionSlot | undefined = slot;
      let depth = 0;
      const seen = new Set<string>([slot.slotId]);
      while (cur?.parentSlotId && byId.has(cur.parentSlotId) && !seen.has(cur.parentSlotId)) {
        seen.add(cur.parentSlotId);
        cur = byId.get(cur.parentSlotId);
        depth += 1;
      }
      return { rootSlotId: cur?.slotId ?? slot.slotId, depth };
    };

    const includeArchived = input.includeArchived === true;
    const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : '';
    const entries: SessionBrowseEntry[] = [];

    for (const slot of slots) {
      const epochs = this.loadEpochsBySlot(slot.slotId);
      const activeEpoch =
        epochs.find((e) => e.epochId === slot.activeEpochId) ?? epochs[epochs.length - 1];
      if (!activeEpoch) continue;

      const isArchived =
        slot.archivedAt != null || slot.status === 'TERMINATED' || activeEpoch.archived === true;
      if (!includeArchived && isArchived) continue;

      const model = activeEpoch.spec.model;
      const modelLabel =
        model.provider && model.modelId ? `${model.provider}/${model.modelId}` : model.modelId || '-';
      const msgs = activeEpoch.messages ?? [];
      const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : undefined;
      const lastMessagePreview = lastMsg ? summarizeOneLine(lastMsg.content, 110) : '';
      const lastMessageAt = lastMsg?.timestamp ?? slot.updatedAt;

      if (query) {
        const haystacks = [
          slot.name,
          slot.slotId,
          modelLabel,
          activeEpoch.spec.presetId ?? '',
          lastMessagePreview,
          ...msgs.map((m) => m.content),
        ];
        const matched = haystacks.some((h) => h.toLowerCase().includes(query));
        if (!matched) continue;
      }

      const { rootSlotId, depth } = resolveHierarchy(slot);
      const totalTokensEstimate = msgs.reduce((sum, m) => sum + estimateMessageTokens(m.content), 0);

      entries.push({
        slotId: slot.slotId,
        name: slot.name,
        parentSlotId: slot.parentSlotId && byId.has(slot.parentSlotId) ? slot.parentSlotId : null,
        rootSlotId,
        depth,
        status: slot.status,
        archived: isArchived,
        activeEpochId: activeEpoch.epochId,
        activeEpochNumber: activeEpoch.epochNumber,
        epochCount: epochs.length,
        archivedEpochCount: epochs.filter((e) => e.archived).length,
        messageCount: msgs.length,
        totalTokensEstimate,
        lastMessagePreview,
        lastMessageRole: lastMsg?.role,
        lastMessageAt,
        modelLabel,
        presetId: activeEpoch.spec.presetId,
        createdAt: slot.createdAt,
        updatedAt: slot.updatedAt,
      });
    }

    const total = entries.length;
    const rawLimit = typeof input.limit === 'number' && Number.isFinite(input.limit) ? Math.floor(input.limit) : 50;
    const limit = Math.max(1, Math.min(200, rawLimit));
    const offset = input.cursor ? Math.max(0, Number.parseInt(input.cursor, 10) || 0) : 0;
    const page = entries.slice(offset, offset + limit);
    const nextOffset = offset + page.length;
    const nextCursor = nextOffset < total ? String(nextOffset) : null;

    return { sessions: page, total, nextCursor };
  }

  public getSessionDetail(input: GetSessionDetailInput): SessionTimelineDetail {
    const epochId = typeof input.epochId === 'string' ? input.epochId.trim() : '';
    const slotId = typeof input.slotId === 'string' ? input.slotId.trim() : '';
    if (!epochId && !slotId) {
      throw new SessionMetaError('INVALID_PARAMS', '必须提供 slotId 或 epochId');
    }

    let epoch: SessionEpoch;
    let slot: SessionSlot;
    if (epochId) {
      epoch = this.requireEpoch(epochId);
      slot = this.requireSlot(epoch.slotId);
    } else {
      slot = this.requireSlot(slotId);
      epoch = this.requireEpoch(slot.activeEpochId);
    }

    const allEpochs = this.loadEpochsBySlot(slot.slotId);
    const messages: SessionMessageEntry[] = epoch.messages.map((m, index) => ({
      id: m.id,
      index,
      role: m.role,
      content: m.content,
      preview: summarizeOneLine(m.content, 120),
      step: m.step,
      sender: m.sender,
      pointerIds: m.pointerIds ? [...m.pointerIds] : undefined,
      aborted: m.aborted,
      timestamp: m.timestamp,
      tokenEstimate: estimateMessageTokens(m.content),
    }));
    const totalTokensEstimate = messages.reduce((sum, m) => sum + m.tokenEstimate, 0);

    return {
      slot,
      epoch,
      isActiveEpoch: epoch.epochId === slot.activeEpochId,
      messages,
      totalTokensEstimate,
      allEpochs: allEpochs.map((e) => ({
        epochId: e.epochId,
        epochNumber: e.epochNumber,
        archived: e.archived,
        messageCount: e.messages.length,
        compactStrategy: e.compactStrategy,
        supersedesEpochId: e.supersedesEpochId,
        forkedFromEpochId: e.forkedFromEpochId,
        createdAt: e.createdAt,
        archivedAt: e.archivedAt,
      })),
      supervisionEvents: this.loadEventsForSlot(slot.slotId, 40),
    };
  }

  public async trimSession(input: MetaTrimInput): Promise<MetaTrimResult> {
    const slotId = typeof input.slotId === 'string' ? input.slotId.trim() : '';
    if (!slotId) {
      throw new SessionMetaError('INVALID_PARAMS', 'trimSession 缺少 slotId');
    }
    const hasKeepUntil = typeof input.keepUntilMessageId === 'string' && input.keepUntilMessageId.trim().length > 0;
    const hasDropRange =
      Boolean(input.dropRange) &&
      typeof input.dropRange?.fromId === 'string' &&
      input.dropRange.fromId.trim().length > 0 &&
      typeof input.dropRange?.toId === 'string' &&
      input.dropRange.toId.trim().length > 0;

    if (!hasKeepUntil && !hasDropRange) {
      throw new SessionMetaError('INVALID_PARAMS', 'trimSession 必须提供 keepUntilMessageId 或 dropRange');
    }

    const slot = this.requireSlot(slotId);
    if (slot.status === 'TRANSITIONING') {
      throw new SessionMetaError('CONFLICT', `Slot 正在过渡中，无法执行 trim: ${slotId}`);
    }

    if (slot.status === 'RUNNING') {
      await this.stopInternal(slotId, { urgency: 'step', reason: 'trim', keepTransitioning: false });
    }

    const currentEpoch = this.requireEpoch(this.requireSlot(slotId).activeEpochId);
    const sourceMessages = currentEpoch.messages;
    let keptMessages: MetaMessage[];
    let trimDesc: string;

    if (hasKeepUntil) {
      const targetId = input.keepUntilMessageId!.trim();
      const idx = sourceMessages.findIndex((m) => m.id === targetId);
      if (idx < 0) {
        throw new SessionMetaError('NOT_FOUND', `未找到截断目标消息: ${targetId}`);
      }
      keptMessages = sourceMessages.slice(0, idx + 1);
      trimDesc = `截断至消息 #${idx + 1} (${targetId})`;
    } else {
      const fromId = input.dropRange!.fromId.trim();
      const toId = input.dropRange!.toId.trim();
      const fromIdx = sourceMessages.findIndex((m) => m.id === fromId);
      const toIdx = sourceMessages.findIndex((m) => m.id === toId);
      if (fromIdx < 0) {
        throw new SessionMetaError('NOT_FOUND', `未找到区间起始消息: ${fromId}`);
      }
      if (toIdx < 0) {
        throw new SessionMetaError('NOT_FOUND', `未找到区间结束消息: ${toId}`);
      }
      const start = Math.min(fromIdx, toIdx);
      const end = Math.max(fromIdx, toIdx);
      keptMessages = sourceMessages.filter((_, i) => i < start || i > end);
      trimDesc = `移除消息区间 #${start + 1}..#${end + 1}`;
    }

    const tokensBefore = sourceMessages.reduce((s, m) => s + estimateMessageTokens(m.content), 0);
    const clonedKept: MetaMessage[] = keptMessages.map((m, idx) => ({
      ...m,
      id: makeId(`trim_${idx}`),
      pointerIds: m.pointerIds ? [...m.pointerIds] : undefined,
    }));
    const tokensAfter = clonedKept.reduce((s, m) => s + estimateMessageTokens(m.content), 0);
    const droppedCount = sourceMessages.length - clonedKept.length;
    const now = Date.now();
    const newEpochId = makeId('epoch');
    const newEpochNumber = currentEpoch.epochNumber + 1;

    const swapped = this.db.transaction(() => {
      const latestSlot = this.requireSlot(slotId);
      const archivedOld: SessionEpoch = {
        ...currentEpoch,
        archived: true,
        archivedAt: now,
      };
      this.saveEpoch(archivedOld);

      const oldEpochPtrId =
        archivedOld.pointerId ?? this.pointer.resolve(epochAliasFor(archivedOld.epochId))?.id;
      if (oldEpochPtrId) {
        this.pointer.updateNode(oldEpochPtrId, {
          props: { archived: true, archivedAt: now },
        });
      }

      const slotPtrId = latestSlot.pointerId ?? this.pointer.resolve(slotAliasFor(slotId))?.id;
      const newEpochNode = this.createEpochPointer(slotPtrId, {
        epochId: newEpochId,
        slotId,
        epochNumber: newEpochNumber,
        spec: cloneSpec(currentEpoch.spec),
        archived: false,
        supersedesEpochId: archivedOld.epochId,
        compactStrategy: 'identity',
      });

      if (oldEpochPtrId) {
        this.pointer.link(newEpochNode.id, oldEpochPtrId, 'SUPERSEDES', {
          slotId,
          fromEpochId: archivedOld.epochId,
          toEpochId: newEpochId,
          operation: 'trim',
          droppedCount,
        });
      }

      const nextEpoch: SessionEpoch = {
        epochId: newEpochId,
        slotId,
        epochNumber: newEpochNumber,
        spec: cloneSpec(currentEpoch.spec),
        messages: clonedKept,
        archived: false,
        supersedesEpochId: archivedOld.epochId,
        compactStrategy: 'identity',
        compactSummary: `剪裁会话：${trimDesc}（保留 ${clonedKept.length} 条，移除 ${droppedCount} 条）`,
        pointerId: newEpochNode.id,
        createdAt: now,
      };
      this.saveEpoch(nextEpoch);

      latestSlot.activeEpochId = newEpochId;
      if (latestSlot.status === 'TERMINATED' || latestSlot.status === 'CRASHED') {
        latestSlot.status = 'IDLE';
      }
      latestSlot.updatedAt = now;
      this.saveSlot(latestSlot);

      this.recordEvent({
        slotId,
        parentSlotId: latestSlot.parentSlotId,
        kind: 'TRIM',
        summary: `无损剪裁 Epoch #${archivedOld.epochNumber} → #${newEpochNumber}（${trimDesc}，移除 ${droppedCount} 条）`,
        details: {
          fromEpochId: archivedOld.epochId,
          toEpochId: newEpochId,
          keptCount: clonedKept.length,
          droppedCount,
          tokensBefore,
          tokensAfter,
          reason: input.reason ?? null,
          actor: input.actor ?? 'user',
        },
      });

      return { latestSlot, archivedOld, nextEpoch };
    });

    return {
      slot: swapped.latestSlot,
      previousEpoch: swapped.archivedOld,
      activeEpoch: swapped.nextEpoch,
      keptCount: clonedKept.length,
      droppedCount,
      tokensBefore,
      tokensAfter,
    };
  }

  public async compactRange(input: MetaCompactRangeInput): Promise<MetaCompactRangeResult> {
    const slotId = typeof input.slotId === 'string' ? input.slotId.trim() : '';
    if (!slotId) {
      throw new SessionMetaError('INVALID_PARAMS', 'compactRange 缺少 slotId');
    }
    const strategy: CompactStrategy =
      input.strategy === 'identity' || input.strategy === 'agentic' || input.strategy === 'pointer_fold'
        ? input.strategy
        : 'agentic';
    const dryRun = input.dryRun === true;
    const instruction = typeof input.instruction === 'string' ? input.instruction.trim() : undefined;

    const slot = this.requireSlot(slotId);
    if (!dryRun && slot.status === 'TRANSITIONING') {
      throw new SessionMetaError('CONFLICT', `Slot 正在过渡中，无法执行 compact: ${slotId}`);
    }
    if (!dryRun && slot.status === 'RUNNING') {
      await this.stopInternal(slotId, { urgency: 'step', reason: 'compact_range', keepTransitioning: false });
    }

    const currentEpoch = this.requireEpoch(this.requireSlot(slotId).activeEpochId);
    const msgs = currentEpoch.messages;
    const tokensBefore = msgs.reduce((s, m) => s + estimateMessageTokens(m.content), 0);

    let start = 0;
    let end = msgs.length - 1;
    if (msgs.length > 0) {
      if (input.fromId && input.fromId.trim()) {
        const idx = msgs.findIndex((m) => m.id === input.fromId!.trim());
        if (idx < 0) throw new SessionMetaError('NOT_FOUND', `未找到压缩起始消息: ${input.fromId}`);
        start = idx;
      }
      if (input.toId && input.toId.trim()) {
        const idx = msgs.findIndex((m) => m.id === input.toId!.trim());
        if (idx < 0) throw new SessionMetaError('NOT_FOUND', `未找到压缩结束消息: ${input.toId}`);
        end = idx;
      }
      if (start > end) {
        const tmp = start;
        start = end;
        end = tmp;
      }
    } else {
      end = -1;
    }

    const prefix = msgs.length > 0 ? msgs.slice(0, start) : [];
    const target = msgs.length > 0 && end >= start ? msgs.slice(start, end + 1) : [];
    const suffix = msgs.length > 0 && end >= start ? msgs.slice(end + 1) : [];

    const now = Date.now();
    const summary =
      strategy === 'identity'
        ? `保留所选区间 ${target.length} 条消息原文（identity）`
        : buildCompactSummaryText(target, instruction);

    let preservedPointers: string[] = [];
    let replacement: MetaMessage[];

    if (strategy === 'identity') {
      replacement = target.map((m, idx) => ({
        ...m,
        id: makeId(`cmp_id_${idx}`),
        pointerIds: m.pointerIds ? [...m.pointerIds] : undefined,
      }));
    } else if (strategy === 'agentic') {
      replacement =
        target.length > 0
          ? [
              {
                id: makeId('seed_agentic'),
                role: 'system',
                step: 'seed',
                content: `[SeedContext · agentic] 源自 ${currentEpoch.epochId}（压缩区间 #${start + 1}..#${end + 1}，共 ${target.length} 条）：${summary}`,
                timestamp: now,
              },
            ]
          : [];
    } else {
      // pointer_fold
      let pointerHint = '无历史消息需要折叠';
      if (target.length > 0) {
        if (!dryRun) {
          const chunkNode = this.persistContextChunkPointer(currentEpoch, target, summary, instruction);
          preservedPointers = [chunkNode.id];
          pointerHint = `可召回上下文块指针：${chunkNode.id}（经 pointer.decompose("${chunkNode.id}") 随时展开原文）`;
        } else {
          pointerHint = `应用后将落盘为可召回 Pointer 上下文块（${target.length} 条消息）`;
        }
      }
      replacement =
        target.length > 0
          ? [
              {
                id: makeId('seed_ptrfold'),
                role: 'system',
                step: 'seed',
                pointerIds: preservedPointers.length > 0 ? [...preservedPointers] : undefined,
                content: `[SeedContext · pointer_fold] 源自 ${currentEpoch.epochId}（折叠区间 #${start + 1}..#${end + 1}，共 ${target.length} 条）。${pointerHint}。摘要：${summary}`,
                timestamp: now,
              },
            ]
          : [];
    }

    const nextMessages: MetaMessage[] = [
      ...prefix.map((m, idx) => ({
        ...m,
        id: makeId(`pre_${idx}`),
        pointerIds: m.pointerIds ? [...m.pointerIds] : undefined,
      })),
      ...replacement,
      ...suffix.map((m, idx) => ({
        ...m,
        id: makeId(`suf_${idx}`),
        pointerIds: m.pointerIds ? [...m.pointerIds] : undefined,
      })),
    ];
    const tokensAfter = nextMessages.reduce((s, m) => s + estimateMessageTokens(m.content), 0);

    if (dryRun) {
      return {
        slotId,
        sourceEpochId: currentEpoch.epochId,
        strategy,
        dryRun: true,
        summary,
        compactedCount: target.length,
        keptBeforeCount: prefix.length,
        keptAfterCount: suffix.length,
        tokensBefore,
        tokensAfter,
        preservedPointers: [],
      };
    }

    const newEpochId = makeId('epoch');
    const newEpochNumber = currentEpoch.epochNumber + 1;

    const swapped = this.db.transaction(() => {
      const latestSlot = this.requireSlot(slotId);
      const archivedOld: SessionEpoch = {
        ...currentEpoch,
        archived: true,
        archivedAt: now,
      };
      this.saveEpoch(archivedOld);

      const oldEpochPtrId =
        archivedOld.pointerId ?? this.pointer.resolve(epochAliasFor(archivedOld.epochId))?.id;
      if (oldEpochPtrId) {
        this.pointer.updateNode(oldEpochPtrId, {
          props: { archived: true, archivedAt: now },
        });
      }

      const slotPtrId = latestSlot.pointerId ?? this.pointer.resolve(slotAliasFor(slotId))?.id;
      const newEpochNode = this.createEpochPointer(slotPtrId, {
        epochId: newEpochId,
        slotId,
        epochNumber: newEpochNumber,
        spec: cloneSpec(currentEpoch.spec),
        archived: false,
        supersedesEpochId: archivedOld.epochId,
        compactStrategy: strategy,
      });

      if (oldEpochPtrId) {
        this.pointer.link(newEpochNode.id, oldEpochPtrId, 'SUPERSEDES', {
          slotId,
          fromEpochId: archivedOld.epochId,
          toEpochId: newEpochId,
          operation: 'compact_range',
          compactStrategy: strategy,
          compactedCount: target.length,
        });
      }

      const nextEpoch: SessionEpoch = {
        epochId: newEpochId,
        slotId,
        epochNumber: newEpochNumber,
        spec: cloneSpec(currentEpoch.spec),
        messages: nextMessages,
        archived: false,
        supersedesEpochId: archivedOld.epochId,
        compactStrategy: strategy,
        compactSummary: summary,
        preservedPointers,
        pointerId: newEpochNode.id,
        createdAt: now,
      };
      this.saveEpoch(nextEpoch);

      latestSlot.activeEpochId = newEpochId;
      if (latestSlot.status === 'TERMINATED' || latestSlot.status === 'CRASHED') {
        latestSlot.status = 'IDLE';
      }
      latestSlot.updatedAt = now;
      this.saveSlot(latestSlot);

      this.recordEvent({
        slotId,
        parentSlotId: latestSlot.parentSlotId,
        kind: 'COMPACT',
        summary: `区间压缩 Epoch #${archivedOld.epochNumber} → #${newEpochNumber}（strategy=${strategy}，压缩 ${target.length} 条，tokens ${tokensBefore} → ${tokensAfter}）`,
        details: {
          fromEpochId: archivedOld.epochId,
          toEpochId: newEpochId,
          strategy,
          compactedCount: target.length,
          keptBeforeCount: prefix.length,
          keptAfterCount: suffix.length,
          tokensBefore,
          tokensAfter,
          preservedPointers,
          actor: input.actor ?? 'user',
        },
      });

      return { latestSlot, archivedOld, nextEpoch };
    });

    return {
      slot: swapped.latestSlot,
      previousEpoch: swapped.archivedOld,
      activeEpoch: swapped.nextEpoch,
      slotId,
      sourceEpochId: currentEpoch.epochId,
      strategy,
      dryRun: false,
      summary,
      compactedCount: target.length,
      keptBeforeCount: prefix.length,
      keptAfterCount: suffix.length,
      tokensBefore,
      tokensAfter,
      preservedPointers,
    };
  }

  public forkAt(input: MetaForkAtInput): MetaForkAtResult {
    const slotId = typeof input.slotId === 'string' ? input.slotId.trim() : '';
    const messageId = typeof input.messageId === 'string' ? input.messageId.trim() : '';
    if (!slotId || !messageId) {
      throw new SessionMetaError('INVALID_PARAMS', 'forkAt 必须提供 slotId 与 messageId');
    }

    const sourceSlot = this.requireSlot(slotId);
    const sourceEpoch = input.epochId
      ? this.requireEpoch(input.epochId.trim())
      : this.requireEpoch(sourceSlot.activeEpochId);
    if (sourceEpoch.slotId !== sourceSlot.slotId) {
      throw new SessionMetaError('INVALID_PARAMS', `Epoch ${sourceEpoch.epochId} 不属于 Slot ${slotId}`);
    }

    const idx = sourceEpoch.messages.findIndex((m) => m.id === messageId);
    if (idx < 0) {
      throw new SessionMetaError('NOT_FOUND', `未找到分叉消息: ${messageId}`);
    }

    const sliced = sourceEpoch.messages.slice(0, idx + 1);
    let parentSlot: SessionSlot | null = null;
    if (input.parentSlotId) {
      parentSlot = this.requireSlot(input.parentSlotId);
    }

    const strategy: CompactStrategy = input.compactStrategy ?? 'identity';
    const now = Date.now();
    let seedMessages: MetaMessage[];
    let summary: string;
    let preservedPointers: string[] = [];

    if (strategy === 'identity') {
      seedMessages = sliced.map((m, i) => ({
        ...m,
        id: makeId(`forkat_${i}`),
        pointerIds: m.pointerIds ? [...m.pointerIds] : undefined,
      }));
      summary = `从消息 #${idx + 1} (${messageId}) 完整派生 ${sliced.length} 条上下文`;
    } else {
      summary = buildCompactSummaryText(sliced, input.compactInstructions);
      if (strategy === 'pointer_fold' && sliced.length > 0) {
        const chunkNode = this.persistContextChunkPointer(
          sourceEpoch,
          sliced,
          summary,
          input.compactInstructions
        );
        preservedPointers = [chunkNode.id];
      }
      seedMessages = [
        {
          id: makeId(`seed_forkat_${strategy}`),
          role: 'system',
          step: 'seed',
          pointerIds: preservedPointers.length > 0 ? [...preservedPointers] : undefined,
          content: `[SeedContext · ${strategy}] 源自 ${sourceEpoch.epochId} 消息 #${idx + 1}（共 ${sliced.length} 条）：${summary}`,
          timestamp: now,
        },
      ];
    }

    const compact: CompactResult = {
      sourceEpochId: sourceEpoch.epochId,
      slotId: sourceSlot.slotId,
      strategy,
      summary,
      seedMessages,
      droppedCount: strategy === 'identity' ? 0 : sliced.length,
      preservedPointers,
    };

    const nextSpec = mergeSpec(sourceEpoch.spec, input.specPatch);
    const restartPolicy = normalizeRestartPolicy(sourceSlot.restartPolicy);
    const newSlotId = makeId('slot');
    const newEpochId = makeId('epoch');
    const newName = input.name?.trim() || `${sourceSlot.name} (Fork @#${idx + 1})`;

    return this.db.transaction(() => {
      const slotNode = this.createSlotPointer(newSlotId, newName, parentSlot, nextSpec, restartPolicy);
      const epochNode = this.createEpochPointer(slotNode.id, {
        epochId: newEpochId,
        slotId: newSlotId,
        epochNumber: 1,
        spec: nextSpec,
        archived: false,
        forkedFromEpochId: sourceEpoch.epochId,
        compactStrategy: strategy,
      });

      const sourceEpochPtrId =
        sourceEpoch.pointerId ?? this.pointer.resolve(epochAliasFor(sourceEpoch.epochId))?.id;
      if (sourceEpochPtrId) {
        this.pointer.link(epochNode.id, sourceEpochPtrId, 'FORKED_FROM', {
          sourceSlotId: sourceSlot.slotId,
          sourceEpochId: sourceEpoch.epochId,
          forkedAtMessageId: messageId,
          keptMessageCount: sliced.length,
          targetSlotId: newSlotId,
          targetEpochId: newEpochId,
          compactStrategy: strategy,
        });
      }

      const newSlot: SessionSlot = {
        slotId: newSlotId,
        name: newName,
        parentSlotId: parentSlot?.slotId,
        activeEpochId: newEpochId,
        status: 'IDLE',
        restartPolicy,
        restartTimestamps: [],
        mailbox: [],
        pointerId: slotNode.id,
        createdAt: now,
        updatedAt: now,
      };
      const newEpoch: SessionEpoch = {
        epochId: newEpochId,
        slotId: newSlotId,
        epochNumber: 1,
        spec: nextSpec,
        messages: seedMessages,
        archived: false,
        forkedFromEpochId: sourceEpoch.epochId,
        compactStrategy: strategy,
        compactSummary: summary,
        preservedPointers,
        pointerId: epochNode.id,
        createdAt: now,
      };

      this.saveSlot(newSlot);
      this.saveEpoch(newEpoch);
      this.recordEvent({
        slotId: newSlotId,
        parentSlotId: parentSlot?.slotId,
        kind: 'FORK',
        summary: `从 ${sourceSlot.name} 消息 #${idx + 1} 分叉新会话「${newName}」（保留 ${sliced.length} 条）`,
        details: {
          sourceSlotId: sourceSlot.slotId,
          sourceEpochId: sourceEpoch.epochId,
          forkedAtMessageId: messageId,
          keptMessageCount: sliced.length,
          newEpochId,
          compactStrategy: strategy,
          actor: input.actor ?? 'user',
        },
      });

      return {
        slot: newSlot,
        epoch: newEpoch,
        sourceEpochId: sourceEpoch.epochId,
        compact,
        forkedAtMessageId: messageId,
        keptMessageCount: sliced.length,
      };
    });
  }

  public resumeSession(slotId: string): ResumeSessionResult {
    const slot = this.requireSlot(slotId);
    const activeEpoch = this.requireEpoch(slot.activeEpochId);
    const now = Date.now();
    let restored = false;

    if (slot.status === 'TERMINATED' || slot.status === 'CRASHED' || activeEpoch.archived) {
      restored = true;
      this.db.transaction(() => {
        if (activeEpoch.archived) {
          activeEpoch.archived = false;
          activeEpoch.archivedAt = undefined;
          this.saveEpoch(activeEpoch);
        }
        slot.status = 'IDLE';
        slot.pendingStop = undefined;
        slot.restartTimestamps = [];
        slot.updatedAt = now;
        this.saveSlot(slot);
        this.recordEvent({
          slotId: slot.slotId,
          parentSlotId: slot.parentSlotId,
          kind: 'RESUME',
          summary: `恢复会话「${slot.name}」为可对话状态 (IDLE)`,
          details: { activeEpochId: activeEpoch.epochId },
        });
      });
    }

    return {
      slot: this.requireSlot(slotId),
      activeEpoch: this.requireEpoch(slot.activeEpochId),
      restored,
    };
  }

  // ---------- 8. Actor 监督恢复（simulateCrash） & PID 0 看门狗 ----------

  public async simulateCrash(
    slotId: string,
    input: SimulateCrashInput = {}
  ): Promise<SimulateCrashResult> {
    const slot = this.requireSlot(slotId);
    const reason = input.reason?.trim() || 'simulated_runtime_panic';
    const rt = this.getRuntime(slotId);

    // 若运行中，立即以 crash 原因中断并等待循环退出
    if (rt.running || rt.loopPromise) {
      rt.abortedReason = 'crash';
      rt.abortController?.abort();
      if (rt.loopPromise) await rt.loopPromise;
    }

    const now = Date.now();
    const freshSlot = this.requireSlot(slotId);
    const crashedEpoch = this.appendMessage(freshSlot.activeEpochId, {
      id: makeId('msg'),
      role: 'system',
      step: 'supervision',
      aborted: true,
      content: `[CRASHED] 进程异常崩溃：${reason}`,
      timestamp: now,
    });

    freshSlot.status = 'CRASHED';
    freshSlot.pendingStop = undefined;
    freshSlot.updatedAt = now;
    this.saveSlot(freshSlot);

    this.recordEvent({
      slotId,
      parentSlotId: freshSlot.parentSlotId,
      kind: 'CRASH',
      summary: `会话「${freshSlot.name}」在 Epoch #${crashedEpoch.epochNumber} 发生崩溃：${reason}`,
      details: { reason, lastEpochId: crashedEpoch.epochId },
    });

    // 若存在父进程 S，向父进程投递结构化 EXIT 信号
    const parentSlot = freshSlot.parentSlotId ? this.loadSlotRow(freshSlot.parentSlotId) : null;
    if (parentSlot) {
      this.appendMessage(parentSlot.activeEpochId, {
        id: makeId('msg'),
        role: 'exit',
        step: 'supervision',
        sender: slotId,
        content: `EXIT(childSlotId=${slotId}, name=${freshSlot.name}, reason=${reason}, lastEpochId=${crashedEpoch.epochId})`,
        timestamp: now,
      });
      this.recordEvent({
        slotId,
        parentSlotId: parentSlot.slotId,
        kind: 'EXIT_SIGNAL',
        summary: `已向父进程「${parentSlot.name}」投递 EXIT(${slotId}, ${reason}, ${crashedEpoch.epochId})`,
        details: { childSlotId: slotId, parentSlotId: parentSlot.slotId, reason, lastEpochId: crashedEpoch.epochId },
      });
    }

    // 监督策略与限流窗口检查
    const windowCutoff = now - freshSlot.restartPolicy.windowMs;
    const recentRestarts = freshSlot.restartTimestamps.filter((ts) => ts >= windowCutoff);

    if (freshSlot.restartPolicy.strategy === 'one_for_one') {
      if (recentRestarts.length < freshSlot.restartPolicy.maxRestarts) {
        const nextTimestamps = [...recentRestarts, now];
        const recovered = this.spawnRecoveredEpoch(freshSlot, crashedEpoch, {
          reason: `one_for_one 自动重启 (${nextTimestamps.length}/${freshSlot.restartPolicy.maxRestarts})：${reason}`,
          restartTimestamps: nextTimestamps,
          eventKind: 'AUTO_RESTART',
        });

        if (parentSlot) {
          this.appendMessage(parentSlot.activeEpochId, {
            id: makeId('msg'),
            role: 'system',
            step: 'supervision',
            sender: 'supervisor',
            content: `[SUPERVISOR · one_for_one] 子会话「${freshSlot.name}」已自动基于最近检查点重启为 Epoch #${recovered.epoch.epochNumber}（窗口内第 ${nextTimestamps.length}/${freshSlot.restartPolicy.maxRestarts} 次）。`,
            timestamp: Date.now(),
          });
        }

        return {
          crashedSlotId: slotId,
          reason,
          lastEpochId: crashedEpoch.epochId,
          action: 'auto_restarted',
          restartCountInWindow: nextTimestamps.length,
          parentNotified: Boolean(parentSlot),
          slot: recovered.slot,
          activeEpoch: recovered.epoch,
        };
      }

      // 超过重启限流：熔断保持 CRASHED，请父进程语义决策或 PID 0 检修
      freshSlot.restartTimestamps = recentRestarts;
      freshSlot.status = 'CRASHED';
      freshSlot.updatedAt = Date.now();
      this.saveSlot(freshSlot);

      this.recordEvent({
        slotId,
        parentSlotId: freshSlot.parentSlotId,
        kind: 'RESTART_LIMIT_EXCEEDED',
        summary: `重启超限熔断：${freshSlot.restartPolicy.windowMs}ms 内已达上限 ${recentRestarts.length}/${freshSlot.restartPolicy.maxRestarts}，保持 CRASHED 等待父进程语义决策或 PID 0 检修`,
        details: {
          reason,
          restartCountInWindow: recentRestarts.length,
          maxRestarts: freshSlot.restartPolicy.maxRestarts,
          windowMs: freshSlot.restartPolicy.windowMs,
        },
      });

      if (parentSlot) {
        this.appendMessage(parentSlot.activeEpochId, {
          id: makeId('msg'),
          role: 'exit',
          step: 'supervision',
          sender: 'supervisor',
          content: `[EXIT · 重启超限] 子会话「${freshSlot.name}」(${slotId}) 已达重启上限 (${recentRestarts.length}/${freshSlot.restartPolicy.maxRestarts})，保持 CRASHED，请父进程语义决策恢复或交由 PID 0 检修。`,
          timestamp: Date.now(),
        });
      }

      return {
        crashedSlotId: slotId,
        reason,
        lastEpochId: crashedEpoch.epochId,
        action: 'limit_exceeded',
        restartCountInWindow: recentRestarts.length,
        parentNotified: Boolean(parentSlot),
        slot: this.requireSlot(slotId),
        activeEpoch: this.requireEpoch(crashedEpoch.epochId),
      };
    }

    // temporary 策略：不自动重启，维持 CRASHED
    freshSlot.restartTimestamps = recentRestarts;
    freshSlot.updatedAt = Date.now();
    this.saveSlot(freshSlot);
    return {
      crashedSlotId: slotId,
      reason,
      lastEpochId: crashedEpoch.epochId,
      action: 'remained_crashed',
      restartCountInWindow: recentRestarts.length,
      parentNotified: Boolean(parentSlot),
      slot: this.requireSlot(slotId),
      activeEpoch: this.requireEpoch(crashedEpoch.epochId),
    };
  }

  public pid0Status(): Pid0HealthReport {
    const summaries = this.listSlots();
    const now = Date.now();
    let activeSlots = 0;
    let idleSlots = 0;
    let crashedSlots = 0;
    let terminatedSlots = 0;
    let totalEpochs = 0;
    const crashedSlotIds: string[] = [];

    const supervisionTree = summaries.map((item) => {
      totalEpochs += item.epochCount;
      const st = item.slot.status;
      if (st === 'RUNNING' || st === 'STOPPING' || st === 'TRANSITIONING') activeSlots += 1;
      else if (st === 'IDLE') idleSlots += 1;
      else if (st === 'CRASHED') {
        crashedSlots += 1;
        crashedSlotIds.push(item.slot.slotId);
      } else if (st === 'TERMINATED') terminatedSlots += 1;

      const cutoff = now - item.slot.restartPolicy.windowMs;
      const restartCountInWindow = item.slot.restartTimestamps.filter((ts) => ts >= cutoff).length;
      return {
        slotId: item.slot.slotId,
        name: item.slot.name,
        parentSlotId: item.slot.parentSlotId,
        status: st,
        activeEpochNumber: item.activeEpoch.epochNumber,
        modelId: `${item.activeEpoch.spec.model.provider}/${item.activeEpoch.spec.model.modelId}`,
        restartCountInWindow,
        maxRestarts: item.slot.restartPolicy.maxRestarts,
      };
    });

    const recentEvents = this.loadRecentEvents(30);

    return {
      healthy: crashedSlots === 0,
      mode: 'pid0-zero-dep-watchdog',
      runtimeProfile: this.defaultLlmConfig?.baseUrl ? 'web-kernel-llm' : 'demo-step-runner',
      dshKernel: this.dshSlotManager.getStatus(),
      totalSlots: summaries.length,
      activeSlots,
      idleSlots,
      crashedSlots,
      terminatedSlots,
      totalEpochs,
      crashedSlotIds,
      supervisionTree,
      recentEvents,
      checkedAt: now,
    };
  }

  public getDshStatus(options?: { force?: boolean }): DshStatusSnapshot {
    return this.dshSlotManager.getStatus(options);
  }

  public probeDshSlot(
    slotId?: DshSlotId,
    force = true
  ): { ok: boolean; slot: DshSlotId; probe: DshSlotProbeResult; status: DshStatusSnapshot } {
    const targetSlot = slotId ?? this.dshSlotManager.readActiveSlotId();
    const probe = this.dshSlotManager.probeSlot(targetSlot, { force });
    const status = this.dshSlotManager.getStatus();
    return {
      ok: probe.healthy,
      slot: targetSlot,
      probe,
      status,
    };
  }

  public switchDshSlot(targetSlot: DshSlotId): DshSwitchSlotResult {
    return this.dshSlotManager.switchSlot(targetSlot);
  }

  public renameSlot(slotId: string, name: string): SessionSlot {
    const cleanId = typeof slotId === 'string' ? slotId.trim() : '';
    if (!cleanId) {
      throw new SessionMetaError('INVALID_PARAMS', '`slotId` 必须为非空字符串');
    }
    const nextName = typeof name === 'string' ? name.trim() : '';
    if (!nextName) {
      throw new SessionMetaError('INVALID_PARAMS', '`name` 必须为非空字符串');
    }
    const slot = this.requireSlot(cleanId);
    const now = Date.now();

    return this.db.transaction(() => {
      const previousName = slot.name;
      const updated: SessionSlot = {
        ...slot,
        name: nextName,
        updatedAt: now,
      };
      this.saveSlot(updated);

      const slotPtrId = slot.pointerId ?? this.pointer.resolve(slotAliasFor(cleanId))?.id;
      if (slotPtrId) {
        this.pointer.updateNode(slotPtrId, {
          label: nextName,
          props: { name: nextName },
        });
      }

      this.recordEvent({
        slotId: cleanId,
        parentSlotId: updated.parentSlotId,
        kind: 'RENAME',
        summary: `重命名会话 Slot「${previousName}」->「${nextName}」`,
        details: { previousName, name: nextName },
      });

      return updated;
    });
  }

  public reparentSlot(slotId: string, parentSlotId: string | null): SessionSlot {
    const cleanId = typeof slotId === 'string' ? slotId.trim() : '';
    if (!cleanId) {
      throw new SessionMetaError('INVALID_PARAMS', '`slotId` 必须为非空字符串');
    }
    const slot = this.requireSlot(cleanId);
    const targetParentId =
      typeof parentSlotId === 'string' && parentSlotId.trim() ? parentSlotId.trim() : null;

    let parentSlot: SessionSlot | null = null;
    if (targetParentId !== null) {
      if (targetParentId === cleanId) {
        throw new SessionMetaError('CONFLICT', `监督树环路冲突：Slot 不能将自身设为父节点 (${cleanId})`, {
          slotId: cleanId,
          parentSlotId: targetParentId,
        });
      }
      parentSlot = this.requireSlot(targetParentId);

      // Strict DAG / tree cycle rejection: verify targetParentId is not a descendant of cleanId
      const visited = new Set<string>([targetParentId]);
      let cursorParentId = parentSlot.parentSlotId;
      while (cursorParentId) {
        if (cursorParentId === cleanId) {
          throw new SessionMetaError(
            'CONFLICT',
            `监督树环路冲突：目标父节点 ${targetParentId} 为当前 Slot ${cleanId} 的后代节点`,
            { slotId: cleanId, parentSlotId: targetParentId }
          );
        }
        if (visited.has(cursorParentId)) break;
        visited.add(cursorParentId);
        const anc = this.loadSlotRow(cursorParentId);
        cursorParentId = anc?.parentSlotId;
      }
    }

    const now = Date.now();
    return this.db.transaction(() => {
      const previousParentSlotId = slot.parentSlotId ?? null;
      const updated: SessionSlot = {
        ...slot,
        parentSlotId: targetParentId ?? undefined,
        updatedAt: now,
      };
      this.saveSlot(updated);

      const slotPtrId = slot.pointerId ?? this.pointer.resolve(slotAliasFor(cleanId))?.id;
      if (slotPtrId) {
        this.pointer.updateNode(slotPtrId, {
          props: { parentSlotId: targetParentId },
        });
        this.db.sqlExec('DELETE FROM edges WHERE dst_id = ? AND rel_type = ?', [
          slotPtrId,
          'SUPERVISES',
        ]);
        if (parentSlot) {
          const parentPtrId =
            parentSlot.pointerId ?? this.pointer.resolve(slotAliasFor(parentSlot.slotId))?.id;
          if (parentPtrId) {
            this.pointer.link(parentPtrId, slotPtrId, 'SUPERVISES', {
              parentSlotId: parentSlot.slotId,
              childSlotId: cleanId,
            });
          }
        }
      }

      this.recordEvent({
        slotId: cleanId,
        parentSlotId: targetParentId ?? undefined,
        kind: 'REPARENT',
        summary: targetParentId
          ? `调整监督父节点「${updated.name}」: ${previousParentSlotId ?? '(root)'} -> ${targetParentId}`
          : `提升会话「${updated.name}」为监督树根节点（原父节点 ${previousParentSlotId ?? '(root)'}）`,
        details: { previousParentSlotId, parentSlotId: targetParentId },
      });

      return updated;
    });
  }

  public exportSupervisionUm(): string {
    const summaries = this.listSlots();
    if (summaries.length === 0) return '';

    const byId = new Map<string, SessionSlotSummary>();
    for (const s of summaries) {
      byId.set(s.slot.slotId, s);
    }

    const childrenMap = new Map<string, SessionSlotSummary[]>();
    const roots: SessionSlotSummary[] = [];
    for (const s of summaries) {
      const pid = s.slot.parentSlotId;
      if (pid && byId.has(pid) && pid !== s.slot.slotId) {
        const list = childrenMap.get(pid) ?? [];
        list.push(s);
        childrenMap.set(pid, list);
      } else {
        roots.push(s);
      }
    }

    const lines: string[] = [];
    const visited = new Set<string>();
    const walk = (item: SessionSlotSummary, depth: number): void => {
      if (visited.has(item.slot.slotId)) return;
      visited.add(item.slot.slotId);
      const indent = '  '.repeat(depth);
      const modelTag = `${item.activeEpoch.spec.model.provider}/${item.activeEpoch.spec.model.modelId}`;
      lines.push(
        `${indent}${item.slot.name} [${item.slot.status} · Epoch #${item.activeEpoch.epochNumber} · ${modelTag}] <!-- slot:${item.slot.slotId} -->`
      );
      const kids = childrenMap.get(item.slot.slotId) ?? [];
      for (const child of kids) {
        walk(child, depth + 1);
      }
    };

    for (const root of roots) {
      walk(root, 0);
    }
    for (const item of summaries) {
      if (!visited.has(item.slot.slotId)) {
        walk(item, 0);
      }
    }

    return lines.join('\n');
  }

  public async syncSupervisionFromUm(umText: string): Promise<SyncSupervisionFromUmResult> {
    const outline = parseUmOutline(umText);
    const existing = this.listSlots();
    const byId = new Map<string, SessionSlot>();
    for (const item of existing) {
      byId.set(item.slot.slotId, item.slot);
    }

    const matchedIds = new Set<string>();
    const resolvedIds: string[] = new Array(outline.length);
    const created: SessionSlot[] = [];
    const updated: SessionSlot[] = [];
    const reparented: SessionSlot[] = [];

    for (let i = 0; i < outline.length; i += 1) {
      const node = outline[i]!;
      const targetParentId = node.parentIndex !== null ? resolvedIds[node.parentIndex]! : null;

      let matched: SessionSlot | undefined;
      if (node.slotId && byId.has(node.slotId) && !matchedIds.has(node.slotId)) {
        matched = byId.get(node.slotId);
      } else {
        const candidate = existing.find(
          (item) =>
            !matchedIds.has(item.slot.slotId) &&
            (item.slot.parentSlotId ?? null) === targetParentId &&
            item.slot.name === node.name
        );
        matched = candidate?.slot;
      }

      if (matched) {
        matchedIds.add(matched.slotId);
        let current = this.requireSlot(matched.slotId);
        if (current.name !== node.name) {
          current = this.renameSlot(current.slotId, node.name);
          updated.push(current);
        }
        if ((current.parentSlotId ?? null) !== targetParentId) {
          current = this.reparentSlot(current.slotId, targetParentId);
          reparented.push(current);
        }
        resolvedIds[i] = current.slotId;
      } else {
        const specPatch: SessionSpecPatch | undefined = node.modelIdHint
          ? {
              model: {
                ...(node.providerHint ? { provider: node.providerHint } : {}),
                modelId: node.modelIdHint,
              },
            }
          : undefined;
        const spawned = this.spawnSlot({
          name: node.name,
          ...(targetParentId ? { parentSlotId: targetParentId } : {}),
          ...(specPatch ? { spec: specPatch } : {}),
        });
        created.push(spawned.slot);
        resolvedIds[i] = spawned.slot.slotId;
      }
    }

    return { created, updated, reparented };
  }

  public async pid0Repair(
    slotId: string,
    input: Pid0RepairInput = {}
  ): Promise<Pid0RepairResult> {
    const action: Pid0RepairAction =
      input.action === 'rollback' || input.action === 'reset_env' ? input.action : 'recover';
    const slot = this.requireSlot(slotId);
    const rt = this.getRuntime(slotId);
    if (rt.running || rt.loopPromise) {
      await this.stopInternal(slotId, {
        urgency: 'immediate',
        reason: `pid0:${action}`,
        keepTransitioning: false,
      });
    }

    const freshSlot = this.requireSlot(slotId);
    const currentEpoch = this.requireEpoch(freshSlot.activeEpochId);
    const reason = input.reason?.trim() || `PID 0 ${action}`;

    if (action === 'rollback') {
      const allEpochs = this.loadEpochsBySlot(slotId);
      const archivedCandidates = allEpochs.filter(
        (e) => e.archived && e.epochId !== currentEpoch.epochId
      );
      const targetEpoch = archivedCandidates[archivedCandidates.length - 1];
      if (!targetEpoch) {
        throw new SessionMetaError(
          'NO_ARCHIVED_EPOCH',
          `PID 0 回滚失败：Slot ${slotId} 没有可回滚的归档历史 Epoch`
        );
      }

      const now = Date.now();
      const newEpochId = makeId('epoch');
      const newEpochNumber = currentEpoch.epochNumber + 1;
      const clonedMessages: MetaMessage[] = [
        ...targetEpoch.messages.map((m, idx) => ({
          ...m,
          id: makeId(`rb_${idx}`),
          pointerIds: m.pointerIds ? [...m.pointerIds] : undefined,
        })),
        {
          id: makeId('msg_rb'),
          role: 'system',
          step: 'supervision',
          sender: 'pid0',
          content: `[PID 0 Rollback] 已回滚至归档健康纪元 Epoch #${targetEpoch.epochNumber} (${targetEpoch.epochId})，生成恢复纪元 Epoch #${newEpochNumber}。`,
          timestamp: now,
        },
      ];

      const res = this.db.transaction(() => {
        const archivedCur: SessionEpoch = { ...currentEpoch, archived: true, archivedAt: now };
        this.saveEpoch(archivedCur);

        const slotPtrId = freshSlot.pointerId ?? this.pointer.resolve(slotAliasFor(slotId))?.id;
        const newEpochNode = this.createEpochPointer(slotPtrId, {
          epochId: newEpochId,
          slotId,
          epochNumber: newEpochNumber,
          spec: cloneSpec(targetEpoch.spec),
          archived: false,
          supersedesEpochId: archivedCur.epochId,
          compactStrategy: 'identity',
        });

        const curPtrId = archivedCur.pointerId ?? this.pointer.resolve(epochAliasFor(archivedCur.epochId))?.id;
        if (curPtrId) {
          this.pointer.updateNode(curPtrId, { props: { archived: true, archivedAt: now } });
          this.pointer.link(newEpochNode.id, curPtrId, 'SUPERSEDES', {
            slotId,
            reason: 'pid0_rollback',
          });
        }
        const targetPtrId = targetEpoch.pointerId ?? this.pointer.resolve(epochAliasFor(targetEpoch.epochId))?.id;
        if (targetPtrId) {
          this.pointer.link(newEpochNode.id, targetPtrId, 'ROLLBACK_TO', {
            slotId,
            targetEpochId: targetEpoch.epochId,
          });
        }

        const newEpoch: SessionEpoch = {
          epochId: newEpochId,
          slotId,
          epochNumber: newEpochNumber,
          spec: cloneSpec(targetEpoch.spec),
          messages: clonedMessages,
          archived: false,
          supersedesEpochId: archivedCur.epochId,
          compactStrategy: 'identity',
          compactSummary: `PID 0 回滚至 Epoch #${targetEpoch.epochNumber}`,
          pointerId: newEpochNode.id,
          createdAt: now,
        };
        this.saveEpoch(newEpoch);

        freshSlot.activeEpochId = newEpochId;
        freshSlot.status = 'IDLE';
        freshSlot.pendingStop = undefined;
        freshSlot.restartTimestamps = [];
        freshSlot.updatedAt = now;
        this.saveSlot(freshSlot);

        this.recordEvent({
          slotId,
          parentSlotId: freshSlot.parentSlotId,
          kind: 'PID0_REPAIR',
          summary: `PID 0 回滚恢复：Epoch #${archivedCur.epochNumber} → 回滚至 Epoch #${targetEpoch.epochNumber}（新纪元 #${newEpochNumber}）`,
          details: { action, rolledBackToEpochId: targetEpoch.epochId, newEpochId, reason },
        });

        return { slot: freshSlot, epoch: newEpoch };
      });

      return {
        ok: true,
        slotId,
        action,
        rolledBackToEpochId: targetEpoch.epochId,
        slot: res.slot,
        activeEpoch: res.epoch,
      };
    }

    const specOverride =
      action === 'reset_env'
        ? mergeSpec(currentEpoch.spec, {
            env: {
              skills: ['union-micro-kernel'],
              plugins: [],
              mcpServers: [],
              tools: ['read_only_inspect'],
            },
          })
        : cloneSpec(currentEpoch.spec);

    const recovered = this.spawnRecoveredEpoch(freshSlot, currentEpoch, {
      reason: `PID 0 ${action}：${reason}`,
      restartTimestamps: [],
      eventKind: 'PID0_REPAIR',
      specOverride,
    });

    return {
      ok: true,
      slotId,
      action,
      slot: recovered.slot,
      activeEpoch: recovered.epoch,
    };
  }

  private spawnRecoveredEpoch(
    slot: SessionSlot,
    previousEpoch: SessionEpoch,
    opts: {
      reason: string;
      restartTimestamps: number[];
      eventKind: 'AUTO_RESTART' | 'PID0_REPAIR';
      specOverride?: SessionSpec;
    }
  ): { slot: SessionSlot; epoch: SessionEpoch } {
    const compacted = this.compact(previousEpoch.epochId, {
      strategy: 'agentic',
      instructions: opts.reason,
    });
    const now = Date.now();
    const newEpochId = makeId('epoch');
    const newEpochNumber = previousEpoch.epochNumber + 1;
    const nextSpec = opts.specOverride ? cloneSpec(opts.specOverride) : cloneSpec(previousEpoch.spec);

    return this.db.transaction(() => {
      const archivedPrev: SessionEpoch = { ...previousEpoch, archived: true, archivedAt: now };
      this.saveEpoch(archivedPrev);

      const prevPtrId =
        archivedPrev.pointerId ?? this.pointer.resolve(epochAliasFor(archivedPrev.epochId))?.id;
      if (prevPtrId) {
        this.pointer.updateNode(prevPtrId, { props: { archived: true, archivedAt: now } });
      }

      const slotPtrId = slot.pointerId ?? this.pointer.resolve(slotAliasFor(slot.slotId))?.id;
      const newEpochNode = this.createEpochPointer(slotPtrId, {
        epochId: newEpochId,
        slotId: slot.slotId,
        epochNumber: newEpochNumber,
        spec: nextSpec,
        archived: false,
        supersedesEpochId: archivedPrev.epochId,
        compactStrategy: compacted.strategy,
      });

      if (prevPtrId) {
        this.pointer.link(newEpochNode.id, prevPtrId, 'SUPERSEDES', {
          slotId: slot.slotId,
          reason: opts.eventKind,
        });
      }

      const seedWithNotice: MetaMessage[] = [
        ...compacted.seedMessages,
        {
          id: makeId('msg_rec'),
          role: 'system',
          step: 'supervision',
          sender: opts.eventKind === 'PID0_REPAIR' ? 'pid0' : 'supervisor',
          content: `[RECOVERY · ${opts.eventKind}] ${opts.reason}`,
          timestamp: now,
        },
      ];

      const newEpoch: SessionEpoch = {
        epochId: newEpochId,
        slotId: slot.slotId,
        epochNumber: newEpochNumber,
        spec: nextSpec,
        messages: seedWithNotice,
        archived: false,
        supersedesEpochId: archivedPrev.epochId,
        compactStrategy: compacted.strategy,
        compactSummary: compacted.summary,
        preservedPointers: compacted.preservedPointers,
        pointerId: newEpochNode.id,
        createdAt: now,
      };
      this.saveEpoch(newEpoch);

      const updatedSlot: SessionSlot = {
        ...slot,
        activeEpochId: newEpochId,
        status: 'IDLE',
        pendingStop: undefined,
        restartTimestamps: opts.restartTimestamps,
        updatedAt: now,
      };
      this.saveSlot(updatedSlot);

      this.recordEvent({
        slotId: slot.slotId,
        parentSlotId: slot.parentSlotId,
        kind: opts.eventKind,
        summary: `${opts.reason}（生成健康纪元 Epoch #${newEpochNumber}）`,
        details: {
          fromEpochId: archivedPrev.epochId,
          toEpochId: newEpochId,
          restartTimestampsCount: opts.restartTimestamps.length,
        },
      });

      return { slot: updatedSlot, epoch: newEpoch };
    });
  }

  // ---------- Pointer Kernel 同步辅助 ----------

  private createSlotPointer(
    slotId: string,
    name: string,
    parentSlot: SessionSlot | null,
    spec: SessionSpec,
    restartPolicy: RestartPolicy
  ): PointerNode {
    const slotNode = this.pointer.createAtom({
      kind: AGENT_SLOT_KIND,
      label: name,
      alias: slotAliasFor(slotId),
      props: {
        slotId,
        name,
        parentSlotId: parentSlot?.slotId ?? null,
        model: `${spec.model.provider}/${spec.model.modelId}`,
        restartPolicy,
      },
    });
    if (parentSlot) {
      const parentPtrId =
        parentSlot.pointerId ?? this.pointer.resolve(slotAliasFor(parentSlot.slotId))?.id;
      if (parentPtrId) {
        this.pointer.link(parentPtrId, slotNode.id, 'SUPERVISES', {
          parentSlotId: parentSlot.slotId,
          childSlotId: slotId,
        });
      }
    }
    return slotNode;
  }

  private createEpochPointer(
    slotPointerId: string | undefined,
    params: {
      epochId: string;
      slotId: string;
      epochNumber: number;
      spec: SessionSpec;
      archived: boolean;
      supersedesEpochId?: string;
      forkedFromEpochId?: string;
      compactStrategy?: CompactStrategy;
    }
  ): PointerNode {
    const epochNode = this.pointer.createAtom({
      kind: AGENT_EPOCH_KIND,
      label: `Epoch #${params.epochNumber} (${params.spec.model.modelId})`,
      alias: epochAliasFor(params.epochId),
      props: {
        epochId: params.epochId,
        slotId: params.slotId,
        epochNumber: params.epochNumber,
        model: params.spec.model,
        env: params.spec.env,
        archived: params.archived,
        supersedesEpochId: params.supersedesEpochId ?? null,
        forkedFromEpochId: params.forkedFromEpochId ?? null,
        compactStrategy: params.compactStrategy ?? null,
      },
    });
    if (slotPointerId) {
      const slotNode = this.pointer.getNode(slotPointerId);
      if (slotNode) {
        this.pointer.compose({
          existingId: slotPointerId,
          kind: AGENT_SLOT_KIND,
          label: slotNode.label,
          members: [
            {
              id: epochNode.id,
              orderIndex: params.epochNumber,
              props: { epochId: params.epochId, epochNumber: params.epochNumber },
            },
          ],
          replaceMembers: false,
        });
      }
    }
    return epochNode;
  }

  // ---------- DbKernel CRUD 辅助 ----------

  private loadSlotRow(slotId: string): SessionSlot | null {
    if (this.db.isClosed()) return null;
    const rows = this.db.sqlQuery<RawSlotRow>(
      'SELECT * FROM agent_slots WHERE slot_id = ?',
      [slotId]
    );
    return rows.length > 0 ? mapSlotRow(rows[0]) : null;
  }

  private requireSlot(slotId: string): SessionSlot {
    const slot = this.loadSlotRow(slotId);
    if (!slot) {
      throw new SessionMetaError('NOT_FOUND', `SessionSlot 不存在: ${slotId}`);
    }
    return slot;
  }

  private loadEpochRow(epochId: string): SessionEpoch | null {
    if (this.db.isClosed()) return null;
    const rows = this.db.sqlQuery<RawEpochRow>(
      'SELECT * FROM agent_epochs WHERE epoch_id = ?',
      [epochId]
    );
    return rows.length > 0 ? mapEpochRow(rows[0]) : null;
  }

  private requireEpoch(epochId: string): SessionEpoch {
    const epoch = this.loadEpochRow(epochId);
    if (!epoch) {
      throw new SessionMetaError('NOT_FOUND', `SessionEpoch 不存在: ${epochId}`);
    }
    return epoch;
  }

  private resolveEpochFromSlotOrEpochId(sourceId: string): SessionEpoch {
    const directEpoch = this.loadEpochRow(sourceId);
    if (directEpoch) return directEpoch;
    const slot = this.loadSlotRow(sourceId);
    if (slot) return this.requireEpoch(slot.activeEpochId);
    throw new SessionMetaError('NOT_FOUND', `未找到对应的 Slot 或 Epoch: ${sourceId}`);
  }

  private loadEpochsBySlot(slotId: string): SessionEpoch[] {
    if (this.db.isClosed()) return [];
    const rows = this.db.sqlQuery<RawEpochRow>(
      'SELECT * FROM agent_epochs WHERE slot_id = ? ORDER BY epoch_number ASC',
      [slotId]
    );
    return rows.map(mapEpochRow);
  }

  private saveSlot(slot: SessionSlot): void {
    this.db.sqlExec(
      `INSERT INTO agent_slots (
         slot_id, name, parent_slot_id, active_epoch_id, status,
         restart_policy_json, restart_timestamps_json, mailbox_json,
         pending_stop, pointer_id, created_at, updated_at, archived_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slot_id) DO UPDATE SET
         name = excluded.name,
         parent_slot_id = excluded.parent_slot_id,
         active_epoch_id = excluded.active_epoch_id,
         status = excluded.status,
         restart_policy_json = excluded.restart_policy_json,
         restart_timestamps_json = excluded.restart_timestamps_json,
         mailbox_json = excluded.mailbox_json,
         pending_stop = excluded.pending_stop,
         pointer_id = excluded.pointer_id,
         updated_at = excluded.updated_at,
         archived_at = excluded.archived_at`,
      [
        slot.slotId,
        slot.name,
        slot.parentSlotId ?? null,
        slot.activeEpochId,
        slot.status,
        JSON.stringify(slot.restartPolicy),
        JSON.stringify(slot.restartTimestamps),
        JSON.stringify(slot.mailbox),
        slot.pendingStop ?? null,
        slot.pointerId ?? null,
        slot.createdAt,
        slot.updatedAt,
        slot.archivedAt ?? null,
      ]
    );
  }

  private saveEpoch(epoch: SessionEpoch): void {
    this.db.sqlExec(
      `INSERT INTO agent_epochs (
         epoch_id, slot_id, epoch_number, spec_json, messages_json,
         gantt_spans_json, usage_json,
         archived, supersedes_epoch_id, forked_from_epoch_id,
         compact_strategy, compact_summary, preserved_pointers_json,
         pointer_id, created_at, archived_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(epoch_id) DO UPDATE SET
         messages_json = excluded.messages_json,
         gantt_spans_json = excluded.gantt_spans_json,
         usage_json = excluded.usage_json,
         archived = excluded.archived,
         compact_strategy = excluded.compact_strategy,
         compact_summary = excluded.compact_summary,
         preserved_pointers_json = excluded.preserved_pointers_json,
         pointer_id = excluded.pointer_id,
         archived_at = excluded.archived_at`,
      [
        epoch.epochId,
        epoch.slotId,
        epoch.epochNumber,
        JSON.stringify(epoch.spec),
        JSON.stringify(epoch.messages),
        epoch.ganttSpans ? JSON.stringify(epoch.ganttSpans) : null,
        epoch.usage ? JSON.stringify(epoch.usage) : null,
        epoch.archived ? 1 : 0,
        epoch.supersedesEpochId ?? null,
        epoch.forkedFromEpochId ?? null,
        epoch.compactStrategy ?? null,
        epoch.compactSummary ?? null,
        epoch.preservedPointers ? JSON.stringify(epoch.preservedPointers) : null,
        epoch.pointerId ?? null,
        epoch.createdAt,
        epoch.archivedAt ?? null,
      ]
    );
  }

  private appendGanttSpans(
    epochId: string,
    spans: SessionGanttSpan[],
    usageDelta?: SessionUsageSummary
  ): SessionEpoch {
    return this.db.transaction(() => {
      const epoch = this.requireEpoch(epochId);
      const nextSpans = [...(epoch.ganttSpans ?? []), ...spans];
      const prevUsage = epoch.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
      const nextUsage = usageDelta
        ? {
            promptTokens: prevUsage.promptTokens + usageDelta.promptTokens,
            completionTokens: prevUsage.completionTokens + usageDelta.completionTokens,
            totalTokens: prevUsage.totalTokens + usageDelta.totalTokens,
          }
        : epoch.usage;
      const updated: SessionEpoch = {
        ...epoch,
        ganttSpans: nextSpans,
        ...(nextUsage ? { usage: nextUsage } : {}),
      };
      this.saveEpoch(updated);
      return updated;
    });
  }

  private appendMessage(epochId: string, message: MetaMessage): SessionEpoch {
    return this.db.transaction(() => {
      const epoch = this.requireEpoch(epochId);
      const updated: SessionEpoch = {
        ...epoch,
        messages: [...epoch.messages, message],
      };
      this.saveEpoch(updated);
      return updated;
    });
  }

  private recordEvent(input: {
    slotId: string;
    parentSlotId?: string;
    kind: SupervisionEventKind;
    summary: string;
    details?: Record<string, unknown>;
  }): SupervisionEvent {
    const event: SupervisionEvent = {
      eventId: makeId('sup'),
      slotId: input.slotId,
      parentSlotId: input.parentSlotId,
      kind: input.kind,
      summary: input.summary,
      details: input.details,
      timestamp: Date.now(),
    };
    this.db.sqlExec(
      `INSERT INTO agent_supervision_events (
         event_id, slot_id, parent_slot_id, kind, summary, details_json, timestamp
       )
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        event.eventId,
        event.slotId,
        event.parentSlotId ?? null,
        event.kind,
        event.summary,
        event.details ? JSON.stringify(event.details) : null,
        event.timestamp,
      ]
    );
    return event;
  }

  private loadEventsForSlot(slotId: string, limit = 50): SupervisionEvent[] {
    if (this.db.isClosed()) return [];
    const rows = this.db.sqlQuery<RawSupervisionEventRow>(
      `SELECT * FROM agent_supervision_events
       WHERE slot_id = ? OR parent_slot_id = ?
       ORDER BY timestamp DESC
       LIMIT ?`,
      [slotId, slotId, limit]
    );
    return rows.map(mapSupervisionEventRow);
  }

  private loadRecentEvents(limit = 30): SupervisionEvent[] {
    if (this.db.isClosed()) return [];
    const rows = this.db.sqlQuery<RawSupervisionEventRow>(
      `SELECT * FROM agent_supervision_events
       ORDER BY timestamp DESC
       LIMIT ?`,
      [limit]
    );
    return rows.map(mapSupervisionEventRow);
  }
}

function mapSlotRow(row: RawSlotRow): SessionSlot {
  return {
    slotId: row.slot_id,
    name: row.name,
    parentSlotId: row.parent_slot_id ?? undefined,
    activeEpochId: row.active_epoch_id,
    status: row.status as SlotStatus,
    restartPolicy: parseJsonSafe<RestartPolicy>(row.restart_policy_json, DEFAULT_RESTART_POLICY),
    restartTimestamps: parseJsonSafe<number[]>(row.restart_timestamps_json, []),
    mailbox: parseJsonSafe<QueuedDelivery[]>(row.mailbox_json, []),
    pendingStop: (row.pending_stop as Urgency | null) ?? undefined,
    pointerId: row.pointer_id ?? undefined,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    archivedAt: row.archived_at !== null && row.archived_at !== undefined ? Number(row.archived_at) : null,
  };
}

function mapEpochRow(row: RawEpochRow): SessionEpoch {
  return {
    epochId: row.epoch_id,
    slotId: row.slot_id,
    epochNumber: Number(row.epoch_number),
    spec: parseJsonSafe<SessionSpec>(row.spec_json, DEFAULT_SPEC),
    messages: parseJsonSafe<MetaMessage[]>(row.messages_json, []),
    ganttSpans: row.gantt_spans_json
      ? parseJsonSafe<SessionGanttSpan[]>(row.gantt_spans_json, [])
      : undefined,
    usage: row.usage_json
      ? parseJsonSafe<SessionUsageSummary | undefined>(row.usage_json, undefined)
      : undefined,
    archived: Number(row.archived) === 1,
    supersedesEpochId: row.supersedes_epoch_id ?? undefined,
    forkedFromEpochId: row.forked_from_epoch_id ?? undefined,
    compactStrategy: (row.compact_strategy as CompactStrategy | null) ?? undefined,
    compactSummary: row.compact_summary ?? undefined,
    preservedPointers: row.preserved_pointers_json
      ? parseJsonSafe<string[]>(row.preserved_pointers_json, [])
      : undefined,
    pointerId: row.pointer_id ?? undefined,
    createdAt: Number(row.created_at),
    archivedAt: row.archived_at !== null && row.archived_at !== undefined ? Number(row.archived_at) : undefined,
  };
}

function mapSupervisionEventRow(row: RawSupervisionEventRow): SupervisionEvent {
  return {
    eventId: row.event_id,
    slotId: row.slot_id,
    parentSlotId: row.parent_slot_id ?? undefined,
    kind: row.kind as SupervisionEventKind,
    summary: row.summary,
    details: row.details_json
      ? parseJsonSafe<Record<string, unknown>>(row.details_json, {})
      : undefined,
    timestamp: Number(row.timestamp),
  };
}
