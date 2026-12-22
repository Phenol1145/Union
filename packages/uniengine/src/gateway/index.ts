/**
 * UniGateway（统一访问网关）
 *
 * UniGateway（服务端 API Hub）+ UniGatewayClient（客户端 SDK）：
 * - 规范化命名空间 API：vault.* / db.* / agents.* / pointer.* / cache.*
 * - 同进程 Direct 内存直连（单例共享）与跨进程 IPC 透传共用同一套客户端 API
 * - 统一错误处理、请求鉴权与审计中间件拦截
 */
import * as child_process from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import { KernelDatasetStore, NodeVaultFs, parsePointerUri, resolvePointerTarget } from '../dataset/index.js';
import type {
  IVaultFileSystem,
  ResolvedPointerTarget,
  UniPointer,
} from '../dataset/index.js';
import { UniDatabase } from '../db/index.js';
import type {
  MemoryQueryInput,
  TableQuery,
  TableQueryResult,
  WriteMemoryInput,
} from '../db/index.js';
import { UniVault, VaultRegistry } from '../vault/index.js';
import {
  EntityEngine,
  TelemetryCollector,
  PiAgentAdapter,
  DbMemoryPersistenceAdapter,
  SessionMetaEngine,
  SessionMetaError,
  UsageLedger,
  buildLiveMetaTelemetry,
  composeSessionSystemPrompt,
  computeWordCloud,
  createGatewayTools,
  createScriptedStreamFn,
  createLocalChatStreamFn,
} from '../agents/index.js';
import type {
  KernelPolicy,
  StreamFn,
  PiAgentRunResult,
  PiAgentToolExecutionEvent,
  ThinkingLevel,
  CommunicationMemoryEngine,
  CompactInput,
  CompactResult,
  ComposeSessionSystemPromptResult,
  DeliverInput,
  DeliverResult,
  DshCatalogResult,
  DshModelCatalogItem,
  DshProbeProviderResult,
  DshProviderCatalogItem,
  DshProviderInfo,
  DshSlotId,
  DshSlotProbeResult,
  DshStatusSnapshot,
  DshSwitchSlotResult,
  ForkInput,
  ForkResult,
  Pid0HealthReport,
  Pid0RepairInput,
  GetSessionDetailInput,
  ListSessionsInput,
  ListSessionsResult,
  MetaCompactRangeInput,
  MetaCompactRangeResult,
  MetaForkAtInput,
  MetaForkAtResult,
  MetaTrimInput,
  MetaTrimResult,
  Pid0RepairResult,
  ResumeSessionResult,
  SessionEpoch,
  SessionSlot,
  SessionSlotDetail,
  SessionSlotSummary,
  SessionTimelineDetail,
  SimulateCrashInput,
  SimulateCrashResult,
  SpawnSlotInput,
  StopInput,
  StopResult,
  SyncSupervisionFromUmResult,
  TransformInput,
  TransformResult,
} from '../agents/index.js';
import { mountOfficeNamespace, UniOfficeService } from '../office/index.js';
import type {
  OfficeConvertInput,
  OfficeConvertResult,
  OfficeHealthResult,
  OfficeIndexPointersResult,
  OfficeIndexToPointersInput,
  OfficeInspectInput,
  OfficeInspectResult,
  OfficeParseDocumentInput,
  OfficeParsedDocument,
  OfficeRenderPreviewInput,
  OfficeRenderPreviewResult,
} from '../office/index.js';
import { MatrixRunner, resolvePtcPythonPath } from '../ptc/index.js';
import type {
  PtcIpythonPoolHealth,
  PtcLanguage,
  PtcSessionSummary,
  PtcSliceExecutionResult,
  PtcVariableInfo,
} from '../ptc/index.js';
import { LabService, type LabTraceStore } from '../lab/index.js';
import type {
  LabAnalyticsReport,
  LabChangeSeriesReport,
  LabExecuteCellInput,
  LabExecuteCellResult,
  LabExportTracesNotebookInput,
  LabExportTracesNotebookResult,
  LabHealthResult,
  LabKernelSpec,
  LabKernelUpsertInput,
  LabNotebookDocument,
  LabNotebookEntry,
  LabPtcExecInput,
  LabPtcExecResult,
  LabRecordTraceInput,
  LabToolTraceRecord,
  LabTraceFilter,
  LabTraceSource,
} from '../lab/index.js';
import type { MindMapDocument, UmFile } from '../map/index.js';
import {
  ALL_POLYMORPHIC_PROJECTIONS,
  canonicalizeCode,
  canonicalizeMarkdown,
  canonicalizeQuiver,
  canonicalizeUnicards,
  canonicalizeUnimap,
  compareCanonical,
  createEngineKernels,
  listAvailableProjections,
  materializeCategorizedFile,
  projectPointer,
  WebKernelError,
} from '../kernels/index.js';
import type {
  AvailableProjectionsResult,
  CanonicalCardNoteInput,
  CanonicalKind,
  CanonicalLevel,
  CanonicalResult,
  CategorizedFileGraph,
  ComposeInput,
  CreateAtomInput,
  DecomposeOptions,
  DecomposeResult,
  EngineKernels,
  IDbKernel,
  MaterializeCategorizedFileResult,
  PointerEdge,
  PointerNode,
  PointerProjectionResult,
  PolymorphicProjection,
  QuiverInput,
  SqlParams,
  SyncVaultOptions,
  SyncVaultResult,
  WebKernelOptions,
} from '../kernels/index.js';
import {
  ProductExportService,
  resolveInstanceDirectories,
} from '../product/index.js';
import type {
  ProductBakeFormat,
  ProductBakeInput,
  ProductBakeResult,
  ProductInfoResult,
  ProductListEntry,
  ProductReadResult,
} from '../product/index.js';
import {
  ALL_UNIDIT_BINDING_POLICIES,
  ALL_UNIDIT_BINDING_STATUSES,
  ALL_UNIDIT_TARGET_SYNTAXES,
  TypedFeatureError,
  UniditPushBackConflict,
  UniditSidecarEngine,
} from '../unidit/index.js';
import type {
  UniAnkiArtifactDeleteInput,
  UniAnkiArtifactDeleteResult,
  UniAnkiArtifactGetInput,
  UniAnkiArtifactGetResult,
  UniAnkiArtifactKind,
  UniAnkiArtifactsListResult,
  UniAnkiArtifactUpsertInput,
  UniAnkiArtifactUpsertResult,
} from '../cards/artifacts.js';
import { UniAnkiArtifactStore } from '../cards/artifacts.js';
import type {
  UniMapTypesArtifact,
  EditorRequest,
  EditorSave,
  UniditAnchorMode,
  UniditBindInput,
  UniditBindResult,
  UniditBindingPolicy,
  UniditBindingRecord,
  UniditBindingStatus,
  UniditCheckStaleInput,
  UniditCheckStaleResult,
  UniditClearShelfInput,
  UniditClearShelfResult,
  UniditClusterGroup,
  UniditDeleteTypeInput,
  UniditDeleteTypeResult,
  UniditResetBuiltinTypesResult,
  UniditDetachInput,
  UniditDetachResult,
  UniditExportUdcInput,
  UniditExportUdcResult,
  UniditExtractTypeInput,
  UniditExtractTypeResult,
  UniditProjectTypeInput,
  UniditProjectTypeResult,
  UniditUmtResult,
  UniditUmtSaveInput,
  UniditExportSidecarInput,
  UniditExportSidecarResult,
  UniditExtractInput,
  UniditExtractResult,
  UniditGetTypeInput,
  UniditGetTypeResult,
  UniditListBindingsFilter,
  UniditListShelfInput,
  UniditListTypesInput,
  UniditListTypesResult,
  UniditPinShelfInput,
  UniditPinShelfResult,
  UniditPropagateUnimapInput,
  UniditPropagateUnimapResult,
  UniditPushBackInput,
  UniditPushBackResult,
  UniditRemoveShelfInput,
  UniditRemoveShelfResult,
  UniditShelfItem,
  UniditShelfTier,
  UniditStageShelfInput,
  UniditStageShelfResult,
  UniditSyncInput,
  UniditSyncResult,
  UniditTargetSyntax,
  UniditUpdatePolicyInput,
  UniditUpsertTypeInput,
  UniditUpsertTypeResult,
  UnionTypeUpsertInput,
} from '../unidit/index.js';
import { QuoteSubengine, isQuoteCitationStyle } from '../quote/index.js';
import type {
  CreateExcerptInput,
  CreateExcerptResult,
  ExportBibtexOptions,
  ExportBibtexResult,
  FormatCitationResult,
  ListExcerptsOptions,
  QuoteCitationStyle,
  QuoteExcerptRecord,
  QuoteHealthResult,
  QuotePaperDetail,
  QuotePaperInput,
  QuotePaperRecord,
} from '../quote/index.js';
import type { MaterialsSubengine } from '../materials/index.js';
import { DesignSubengine } from '../design/index.js';
import {
  StorageEntriesMetaStore,
  StorageFieldSchemaStore,
  StorageMountsStore,
  StorageSystemTablesService,
  StorageViewsStore,
  ensureAllZones,
  initProjectClosure,
  inspectProjectClosures,
  isStorageSpaceKey,
  isStorageSystemTableId,
  listZones,
  normalizeAdHocBaseView,
  pinClosureRef,
  queryBaseView,
  resolveProjectClosure,
  unpinClosureRef,
  type InitProjectClosureResult,
  type InspectProjectClosuresResult,
  type ResolveProjectClosureResult,
  type StorageAppendableFieldUpsertInput,
  type StorageBaseView,
  type StorageBaseViewDeleteResult,
  type StorageBaseViewQueryResult,
  type StorageBaseViewUpsertInput,
  type StorageEntryFieldPatchInput,
  type StorageEntryMeta,
  type StorageEntryMetaDeleteResult,
  type StorageEntryMetaUpsertInput,
  type StorageFieldDefinition,
  type StorageFieldDeleteResult,
  type StorageFieldSchemaSnapshot,
  type StorageMountDeclaration,
  type StorageMountDeleteResult,
  type StorageMountUpdateInput,
  type StorageMountUpsertInput,
  type StorageSpaceKey,
  type StorageSystemTableDescriptor,
  type StorageSystemTablePatchRowInput,
  type StorageSystemTablePatchRowResult,
  type StorageSystemTableQueryInput,
  type StorageSystemTableQueryResult,
  type StorageZonesSnapshot,
} from '../storage/index.js';
import { ManagerSubengine } from '../manager/index.js';
import { SearchSubengine } from '../search/index.js';
import {
  TimeSubengine,
  type ActiveClockView,
  type ActivityTreeNode,
  type ActivityTreeResult,
  type ClockNextSegmentResult,
  type ClockStartInput,
  type ClockStartResult,
  type ClockStatusResult,
  type ClockStopResult,
  type CreateActivityInput,
  type CreateActivityResult,
  type DeleteActivityResult,
  type ListEntriesInput,
  type SetDefaultChildResult,
  type StatsSummaryInput,
  type StatsSummaryResult,
  type SyncTimeFilesResult,
  type TimeActivity,
  type TimeEntry,
  type TimeTable,
  type UpdateActivityInput,
  type UpsertTimeTableInput,
} from '../time/index.js';
import {
  createManagerAgentDispatch,
  mountDesignNamespace,
  mountManagerNamespace,
} from './designManagerNamespaces.js';
import { createSearchClipToMaterials, mountSearchNamespace } from './searchNamespace.js';
import { mountTimeNamespace } from './timeNamespace.js';
import { mountChemNamespace } from './chemNamespace.js';
import type {
  AtomicStructureIR,
  BoundaryRange,
  ChemFormat,
  ChemSampleMeta,
  DisplayAtom,
  GeometryMeasurement,
  LatticePlaneSpec,
  StructureAnalysisResult,
} from '../chem/index.js';
import { mountLabExtendedNamespaces } from './labNamespace.js';
import { mountUsageNamespaces } from './usageNamespaces.js';
import { getGatewayIdentity } from './identity.js';
import {
  SessionRestoreService,
  mountSystemNamespace,
  type AckSessionRestoreResult,
  type OpenPageDescriptor,
  type OpenPageInput,
  type PrepareShutdownFlushed,
  type PrepareShutdownResult,
  type ProtocolFileFormatSpec,
  type RegisterPageResult,
  type SessionRestoreServiceOptions,
  type SessionRestoreSnapshot,
  type SystemProtocolInfo,
  type UnregisterPageResult,
} from './sessionRestore.js';

export {
  DEFAULT_SERVER_HOST,
  DEFAULT_SERVER_PORT,
  DEFAULT_SERVER_URL,
  DISCOVERY_ORDER,
  PROTOCOL_FILE_FORMATS,
  SESSION_RESTORE_FILENAME,
  SUPPORTED_FILE_EXTENSIONS,
  SessionRestoreService,
  buildSystemProtocolInfo,
  executePrepareShutdown,
  getOrCreateSessionRestoreService,
  mountSystemNamespace,
  resolveSessionStateDir,
} from './sessionRestore.js';
export { mountUsageNamespaces } from './usageNamespaces.js';
export { getGatewayIdentity, type GatewayIdentity, type ServiceIdentity } from './identity.js';
export type {
  AckSessionRestoreResult,
  OpenPageDescriptor,
  OpenPageInput,
  PrepareShutdownFlushed,
  PrepareShutdownResult,
  ProtocolFileFormatSpec,
  RegisterPageResult,
  SessionRestoreServiceOptions,
  SessionRestoreSnapshot,
  SystemProtocolInfo,
  UnregisterPageResult,
};

// ---------- 统一错误与请求/响应契约 ----------

export type GatewayErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'METHOD_NOT_FOUND'
  | 'INVALID_PARAMS'
  | 'CONFLICT'
  | 'TIMEOUT'
  | 'INTERNAL';

/** 网关统一业务错误（处理器内抛出，自动转为结构化 error body） */
export class GatewayError extends Error {
  public readonly code: GatewayErrorCode;
  public readonly details?: unknown;

  constructor(code: GatewayErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'GatewayError';
    this.code = code;
    this.details = details;
  }

  public static unauthorized(message = '缺少或无效的鉴权令牌'): GatewayError {
    return new GatewayError('UNAUTHORIZED', message);
  }
  public static notFound(message: string): GatewayError {
    return new GatewayError('NOT_FOUND', message);
  }
  public static methodNotFound(message: string): GatewayError {
    return new GatewayError('METHOD_NOT_FOUND', message);
  }
  public static invalidParams(message: string, details?: unknown): GatewayError {
    return new GatewayError('INVALID_PARAMS', message, details);
  }
  public static conflict(message: string): GatewayError {
    return new GatewayError('CONFLICT', message);
  }
  public static internal(message: string): GatewayError {
    return new GatewayError('INTERNAL', message);
  }
}

export interface GatewayRequest {
  id: string;
  ns: string;
  method: string;
  params?: Record<string, unknown>;
  auth?: { token?: string };
  client?: string;
  ts?: number;
}

export interface GatewayErrorBody {
  code: GatewayErrorCode;
  message: string;
  details?: unknown;
}

export interface GatewayResponse {
  id: string;
  ns: string;
  method: string;
  ok: boolean;
  result?: unknown;
  error?: GatewayErrorBody;
  durationMs: number;
}

/** 客户端传输层：任意 IPC / RPC 通道皆可实现（请求-响应需可 JSON 序列化） */
export type GatewayTransport = (request: GatewayRequest) => Promise<GatewayResponse>;

export interface AuditEntry {
  ts: number;
  id: string;
  ns: string;
  method: string;
  ok: boolean;
  durationMs: number;
  errorCode?: GatewayErrorCode;
  client?: string;
}

export interface GatewayCallContext {
  request: GatewayRequest;
  state: Map<string, unknown>;
  result?: unknown;
}

export type GatewayMiddleware = (ctx: GatewayCallContext, next: () => Promise<void>) => Promise<void>;
export type GatewayMethodHandler = (
  params: Record<string, unknown>,
  ctx: GatewayCallContext
) => unknown | Promise<unknown>;

// ---------- 缓存服务（gateway.cache.*） ----------

export interface GatewayCacheOptions {
  defaultTtlMs?: number;
  maxEntries?: number;
}

export interface CacheStats {
  size: number;
  hits: number;
  misses: number;
  hitRate: number;
  sets: number;
  evictions: number;
}

interface CacheEntry {
  value: unknown;
  expiresAt: number | undefined;
}

/** 带 TTL 与 LRU 淘汰的网关缓存 */
export class GatewayCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly defaultTtlMs: number | undefined;
  private readonly maxEntries: number;
  private readonly counters = { hits: 0, misses: 0, sets: 0, evictions: 0 };

  constructor(options: GatewayCacheOptions = {}) {
    this.defaultTtlMs = options.defaultTtlMs;
    this.maxEntries = options.maxEntries ?? 1000;
  }

  public get(key: string): { found: boolean; value?: unknown } {
    const entry = this.entries.get(key);
    if (!entry) {
      this.counters.misses += 1;
      return { found: false };
    }
    if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
      this.entries.delete(key);
      this.counters.misses += 1;
      return { found: false };
    }
    // LRU 触碰：移到末尾
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.counters.hits += 1;
    return { found: true, value: entry.value };
  }

  public set(key: string, value: unknown, ttlMs?: number): { ok: boolean; key: string } {
    if (this.entries.size >= this.maxEntries && !this.entries.has(key)) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
        this.counters.evictions += 1;
      }
    }
    const ttl = ttlMs ?? this.defaultTtlMs;
    this.entries.set(key, {
      value,
      expiresAt: ttl !== undefined ? Date.now() + ttl : undefined,
    });
    this.counters.sets += 1;
    return { ok: true, key };
  }

  public invalidate(options: { key?: string; prefix?: string; all?: boolean } = {}): number {
    let removed = 0;
    if (options.all) {
      removed = this.entries.size;
      this.entries.clear();
      return removed;
    }
    if (options.key && this.entries.delete(options.key)) {
      removed += 1;
    }
    if (options.prefix) {
      for (const key of Array.from(this.entries.keys())) {
        if (key.startsWith(options.prefix!)) {
          this.entries.delete(key);
          removed += 1;
        }
      }
    }
    return removed;
  }

  public getStats(): CacheStats {
    const total = this.counters.hits + this.counters.misses;
    return {
      size: this.entries.size,
      hits: this.counters.hits,
      misses: this.counters.misses,
      hitRate: total === 0 ? 0 : this.counters.hits / total,
      sets: this.counters.sets,
      evictions: this.counters.evictions,
    };
  }
}

// ---------- Agent 调度服务（gateway.agents.*） ----------

export interface AgentDispatchInput {
  typeName: string;
  objective?: string;
  prompt?: string;
  /** 启用官方 pi-agent-core 真实驱动（记忆注入 + 推理循环 + 工具编排 + 三轨遥测） */
  driver?: 'pi-agent';
  /** driver 模式下是否同步等待运行完成（默认 true；false 为后台运行） */
  awaitRun?: boolean;
  /** Optional DSH agent preset id recorded with the dispatched task. */
  presetId?: string;
  metadata?: Record<string, unknown>;
}

export interface AgentDispatchResult {
  agentId: string;
  taskId: string;
  status: string;
  typeName: string;
  displayName: string;
  objective?: string;
  /** DSH agent preset recorded at dispatch (when provided). */
  presetId?: string;
  /** pi-agent 驱动运行结果（driver === 'pi-agent' 且 awaitRun !== false 时返回） */
  run?: PiAgentRunResult;
}

export interface AgentStatusResult {
  agentId: string;
  exists: boolean;
  status?: string;
  currentObjective?: string;
  lastActiveMs?: number;
  taskId?: string;
  /** pi-agent 驱动运行摘要（后台运行结束后可查） */
  run?: { ok: boolean; summary: string; turns: number; toolCallCount: number; error?: string };
}

export interface AgentTelemetrySessionView {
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
  /** 甘特跨度明细（薄客户端仪表盘渲染所需，纯 JSON 可序列化） */
  ganttSpans: Array<{
    track: string;
    label: string;
    startMs: number;
    endMs: number;
    durationMs?: number;
    [key: string]: unknown;
  }>;
  fileChanges: Array<{
    filePath: string;
    additions: number;
    deletions: number;
    churn: number;
    lastModifiedMs: number;
  }>;
  logs: string[];
}

/** agents.listArchived 返回项：处于丢失缓冲区（Lost Buffer）的归档会话视图 */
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

// ---------- 多轮对话会话（Conversational Session）契约 ----------

/** 会话对话消息（转写条目）：user / assistant / system / tool / steer */
export interface AgentChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool' | 'steer';
  text: string;
  thinking?: string;
  toolName?: string;
  isError?: boolean;
  timestamp: number;
}

/** agents.listTypes 返回项：可交互调度的实体规格摘要 */
export interface AgentTypeSummary {
  typeName: string;
  displayName: string;
  description: string;
  capabilities: { tools: string[]; extensions: string[]; skills: string[]; mcps: string[] };
  modelConfig: { provider: string; model: string; variant?: string; maxTokens?: number };
}

/** 会话消息快照（agents.getMessages / sendMessage 返回） */
export interface AgentSessionSnapshot {
  agentId: string;
  status: string;
  displayName: string;
  messages: AgentChatMessage[];
}

/** sendMessage 结果：prompt 模式附带 reply；steer 模式即时确认 */
export interface AgentSendMessageResult {
  ok: boolean;
  mode: 'prompt' | 'steer';
  status: string;
  reply?: string;
  messages: AgentChatMessage[];
}

/** Agent 调度服务依赖：声明式实体 + 遥测 + pi-agent 真实驱动核底座能力 */
export interface AgentDispatchServiceDeps {
  entities: EntityEngine;
  telemetry: TelemetryCollector;
  /** Vault 底座（vault_read / vault_write 工具映射） */
  vault?: UniVault;
  /** DB 底座（db_query 工具映射） */
  db?: UniDatabase;
  /** 通信与记忆引擎（transformContext 记忆注入与回溯沉淀） */
  memory?: CommunicationMemoryEngine;
  /** PTC 执行器（ptc_execute 工具映射；缺省新建 MatrixRunner） */
  matrixRunner?: MatrixRunner;
  /** 注入的推理流函数（真实 Provider streamSimple 或脚本化 createScriptedStreamFn） */
  streamFn?: StreamFn;
  /** 推理档位（缺省 off） */
  thinkingLevel?: ThinkingLevel;
}

/**
 * Agent 调度服务：声明式实体实例化 + pi-agent-core 真实驱动 + 遥测会话生命周期
 */
export class AgentDispatchService {
  private readonly entities: EntityEngine;
  private readonly telemetry: TelemetryCollector;
  private readonly vault?: UniVault;
  private readonly db?: UniDatabase;
  private readonly memory?: CommunicationMemoryEngine;
  private readonly matrixRunner: MatrixRunner;
  private readonly streamFn?: StreamFn;
  private readonly thinkingLevel?: ThinkingLevel;
  private readonly taskIds = new Map<string, string>();
  private readonly activeAdapters = new Map<string, PiAgentAdapter>();
  private readonly lastRuns = new Map<string, PiAgentRunResult>();
  // ---------- 多轮对话会话状态 ----------
  /** 会话对话转写（跨轮持久） */
  private readonly chatTranscripts = new Map<string, AgentChatMessage[]>();
  /** 会话级 pi-agent 适配器（保留推理历史实现多轮上下文） */
  private readonly chatAdapters = new Map<string, PiAgentAdapter>();
  /** 每会话已消化的 pi-agent 转写游标（增量记账） */
  private readonly chatCursors = new Map<string, number>();
  /** createSession 注入的会话级系统提示词 */
  private readonly sessionSystemPrompts = new Map<string, string>();
  /** 无 streamFn 时的内置本地对话流（懒初始化） */
  private localChatStreamFn: StreamFn | undefined;
  private chatMessageCounter = 0;
  private readonly toolExecutionListeners = new Set<(event: PiAgentToolExecutionEvent) => void>();

  constructor(deps: AgentDispatchServiceDeps) {
    this.entities = deps.entities;
    this.telemetry = deps.telemetry;
    this.vault = deps.vault;
    this.db = deps.db;
    this.memory = deps.memory;
    this.matrixRunner = deps.matrixRunner ?? new MatrixRunner();
    this.streamFn = deps.streamFn;
    this.thinkingLevel = deps.thinkingLevel;
  }

  public onToolExecution(listener: (event: PiAgentToolExecutionEvent) => void): () => void {
    this.toolExecutionListeners.add(listener);
    return () => {
      this.toolExecutionListeners.delete(listener);
    };
  }

  private emitToolExecution(event: PiAgentToolExecutionEvent): void {
    for (const listener of Array.from(this.toolExecutionListeners)) {
      try {
        listener(event);
      } catch {
        // ignore listener failure
      }
    }
  }

  public async dispatch(input: AgentDispatchInput): Promise<AgentDispatchResult> {
    const decl = this.entities.getAgentType(input.typeName);
    if (!decl) {
      throw GatewayError.invalidParams(`未声明的 Agent 规格类型: ${input.typeName}`);
    }

    const agent = this.entities.instantiateAgent(input.typeName);
    this.entities.updateAgentStatus(agent.id, 'BUSY');
    this.telemetry.registerSession({
      agentId: agent.id,
      agentTypeName: decl.typeName,
      displayName: decl.displayName,
      currentObjective: input.objective,
    });

    const taskId = `task_${agent.id}`;
    this.taskIds.set(agent.id, taskId);
    this.lastRuns.delete(agent.id);

    const base: AgentDispatchResult = {
      agentId: agent.id,
      taskId,
      status: 'BUSY',
      typeName: decl.typeName,
      displayName: decl.displayName,
      objective: input.objective,
      ...(input.presetId ? { presetId: input.presetId } : {}),
    };
    if (input.presetId) {
      this.telemetry.appendLog(agent.id, `DSH preset: ${input.presetId}`);
    }

    if (input.driver !== 'pi-agent') {
      // 旧有声明式登记语义（保持向后兼容）
      if (input.objective) {
        const now = Date.now();
        this.telemetry.recordGanttSpan(agent.id, {
          track: 'reasoning',
          label: input.objective,
          startMs: now,
          endMs: now + 1,
        });
        this.telemetry.recordTokens(agent.id, Math.ceil(input.objective.length / 4), 0);
      }
      this.telemetry.appendLog(agent.id, `接受任务调度: ${input.objective ?? decl.typeName}`);
      return base;
    }

    // ---- 官方 pi-agent-core 真实驱动 ----
    if (!this.streamFn) {
      throw GatewayError.invalidParams(
        'pi-agent 驱动需要注入推理流函数（streamFn）：请在 UniGateway.createDefault 传入 agentStreamFn'
      );
    }
    const promptText = input.prompt ?? input.objective;
    if (!promptText) {
      throw GatewayError.invalidParams('pi-agent 驱动需要 objective 或 prompt 之一作为推理目标');
    }

    const adapter = new PiAgentAdapter({
      entity: agent,
      telemetry: this.telemetry,
      commMemory: this.memory ?? this.db?.memory!,
      tools: createGatewayTools({ vault: this.vault, db: this.db, matrixRunner: this.matrixRunner }),
      streamFn: this.streamFn,
      thinkingLevel: this.thinkingLevel,
      onToolExecution: (ev) => this.emitToolExecution(ev),
    });
    this.activeAdapters.set(agent.id, adapter);
    this.telemetry.appendLog(agent.id, `⚡ [pi-agent 驱动] 任务下发: ${promptText.slice(0, 80)}`);

    if (input.awaitRun === false) {
      // 后台运行：立即返回 BUSY，运行结束后回写实体状态与运行摘要（不覆盖 TERMINATED）
      void adapter
        .run(promptText)
        .then(
          (run) => {
            this.lastRuns.set(agent.id, run);
            const current = this.entities.getAgentInstance(agent.id);
            if (current && current.status !== 'TERMINATED') {
              this.entities.updateAgentStatus(agent.id, run.ok ? 'IDLE' : 'PAUSED');
            }
          },
          (e: unknown) => {
            this.telemetry.appendLog(
              agent.id,
              `🛑 [pi-agent] 后台运行异常: ${e instanceof Error ? e.message : String(e)}`
            );
            const current = this.entities.getAgentInstance(agent.id);
            if (current && current.status !== 'TERMINATED') {
              this.entities.updateAgentStatus(agent.id, 'PAUSED');
            }
          }
        )
        .finally(() => this.activeAdapters.delete(agent.id));
      return base;
    }

    // 同步等待完整运行：dispatch 响应携带 run 结果与转写
    const run = await adapter.run(promptText).catch((e: unknown): PiAgentRunResult => {
      const message = e instanceof Error ? e.message : String(e);
      this.telemetry.appendLog(agent.id, `🛑 [pi-agent] 运行异常: ${message}`);
      return {
        ok: false,
        agentId: agent.id,
        typeName: decl.typeName,
        objective: promptText,
        summary: `pi-agent 运行异常: ${message}`,
        turns: 0,
        toolCalls: [],
        injectedMemoryPointers: [],
        outputPointers: [],
        transcript: [],
        error: message,
      };
    });
    this.lastRuns.set(agent.id, run);
    this.entities.updateAgentStatus(agent.id, run.ok ? 'IDLE' : 'PAUSED');
    this.activeAdapters.delete(agent.id);
    return { ...base, status: run.ok ? 'IDLE' : 'PAUSED', run };
  }

  public getStatus(agentId: string): AgentStatusResult {
    const agent = this.entities.getAgentInstance(agentId);
    const session = this.telemetry.getSession(agentId);
    if (!agent && !session) {
      return { agentId, exists: false };
    }
    const lastRun = this.lastRuns.get(agentId);
    return {
      agentId,
      exists: true,
      status: agent?.status ?? session?.status,
      currentObjective: session?.currentObjective,
      lastActiveMs: session?.lastActiveMs,
      taskId: this.taskIds.get(agentId),
      run: lastRun
        ? {
            ok: lastRun.ok,
            summary: lastRun.summary,
            turns: lastRun.turns,
            toolCallCount: lastRun.toolCalls.length,
            error: lastRun.error,
          }
        : undefined,
    };
  }

  // ---------- 多轮对话会话（Conversational Sessions） ----------

  /** 列出可交互调度的实体规格摘要（含能力面与模型配置） */
  public listTypes(): { types: AgentTypeSummary[] } {
    const toolNames = this.gatewayToolNames();
    return {
      types: this.entities.listAgentTypes().map((decl) => ({
        typeName: decl.typeName,
        displayName: decl.displayName,
        description: decl.description,
        capabilities: {
          tools: toolNames,
          extensions: decl.enabledExtensions ?? [],
          skills: decl.allowedSkills ?? [],
          mcps: (decl.availableMcps ?? []).map((m) => m.serverName),
        },
        modelConfig: {
          provider: decl.model.provider,
          model: decl.model.model,
          variant: decl.model.variant,
          maxTokens: decl.model.maxTokens,
        },
      })),
    };
  }

  /**
   * 创建交互式对话会话：实体实例化 + 遥测注册 + 对话转写初始化。
   * 无 objective → IDLE 待命；带 objective → 立即执行首轮对话（完成后回 IDLE）。
   */
  public async createSession(input: {
    typeName: string;
    displayName?: string;
    objective?: string;
    systemPrompt?: string;
    driver?: 'pi-agent';
  }): Promise<AgentDispatchResult & { messages: AgentChatMessage[] }> {
    const decl = this.entities.getAgentType(input.typeName);
    if (!decl) {
      throw GatewayError.invalidParams(`未声明的 Agent 规格类型: ${input.typeName}`);
    }
    const displayName = input.displayName?.trim() || decl.displayName;

    const agent = this.entities.instantiateAgent(input.typeName, { displayName });
    const session = this.telemetry.registerSession({
      agentId: agent.id,
      agentTypeName: decl.typeName,
      displayName,
      currentObjective: input.objective,
    });
    session.status = 'IDLE';

    const taskId = `task_${agent.id}`;
    this.taskIds.set(agent.id, taskId);
    this.lastRuns.delete(agent.id);
    this.chatTranscripts.set(agent.id, []);
    this.chatCursors.set(agent.id, 0);
    if (input.systemPrompt?.trim()) {
      this.sessionSystemPrompts.set(agent.id, input.systemPrompt.trim());
    }
    this.appendChatMessage(
      agent.id,
      'system',
      [
        `交互会话已创建：${displayName}（${decl.typeName}）。`,
        input.objective ? `初始目标：${input.objective}` : '直接在输入框发送消息即可开始对话。',
        'BUSY 运行中可随时「中途插话 (Steer)」注入指令。',
      ].join('')
    );
    this.telemetry.appendLog(agent.id, `💬 交互会话创建: ${displayName} (${decl.typeName})`);

    const base: AgentDispatchResult & { messages: AgentChatMessage[] } = {
      agentId: agent.id,
      taskId,
      status: 'IDLE',
      typeName: decl.typeName,
      displayName,
      objective: input.objective,
      messages: (this.chatTranscripts.get(agent.id) ?? []).slice(),
    };

    if (!input.objective) {
      return base;
    }
    this.appendChatMessage(agent.id, 'user', input.objective);
    const turn = await this.runConversationTurn(agent.id, input.objective);
    return { ...base, status: turn.status, messages: turn.messages };
  }

  /** 重命名会话：同步更新 EntityEngine 实体与 TelemetryCollector 遥测显示名 */
  public renameSession(agentId: string, displayName: string): { ok: boolean; agentId: string; displayName: string } {
    const name = displayName.trim();
    if (!name) {
      throw GatewayError.invalidParams('`displayName` 必须为非空字符串');
    }
    const agent = this.entities.getAgentInstance(agentId);
    const session = this.telemetry.getSession(agentId);
    if (!agent && !session) {
      throw GatewayError.notFound(`会话不存在: ${agentId}`);
    }
    if (agent) {
      agent.declaration.displayName = name;
    }
    if (session) {
      session.displayName = name;
      session.lastActiveMs = Date.now();
    }
    this.telemetry.appendLog(agentId, `✏️ 会话重命名: ${name}`);
    return { ok: true, agentId, displayName: name };
  }

  /** 读取会话对话转写快照（含实时状态与显示名） */
  public getMessages(agentId: string): AgentSessionSnapshot {
    const agent = this.entities.getAgentInstance(agentId);
    const session = this.telemetry.getSession(agentId);
    if (!agent && !session) {
      throw GatewayError.notFound(`会话不存在: ${agentId}`);
    }
    return {
      agentId,
      status: agent?.status ?? session?.status ?? 'IDLE',
      displayName: session?.displayName ?? agent?.declaration.displayName ?? agentId,
      messages: (this.chatTranscripts.get(agentId) ?? []).slice(),
    };
  }

  /**
   * 发送对话消息：
   * - BUSY 且有活跃适配器（或显式 mode='steer'）→ 中途插话（steering 注入）
   * - IDLE / PAUSED → 常规对话轮（user 消息 → BUSY 推理 → assistant 回复 → IDLE）
   */
  public async sendMessage(input: {
    agentId: string;
    content: string;
    mode?: 'prompt' | 'steer';
  }): Promise<AgentSendMessageResult> {
    const content = input.content.trim();
    if (!content) {
      throw GatewayError.invalidParams('`content` 必须为非空字符串');
    }
    const agent = this.entities.getAgentInstance(input.agentId);
    const session = this.telemetry.getSession(input.agentId);
    if (!agent && !session) {
      throw GatewayError.notFound(`会话不存在: ${input.agentId}`);
    }
    const status = agent?.status ?? session?.status;
    if (status === 'TERMINATED' || status === 'LOST_BUFFER') {
      throw GatewayError.conflict(
        `会话已${status === 'TERMINATED' ? '终止' : '归档入丢失缓冲区'}，无法继续对话: ${input.agentId}`
      );
    }

    const adapter = this.activeAdapters.get(input.agentId) ?? this.chatAdapters.get(input.agentId);
    if (status === 'BUSY' && (input.mode === 'steer' || adapter !== undefined)) {
      // 中途插话：注入 steering 消息（不打断当前运行）
      if (adapter) {
        adapter.steer(content);
      }
      this.appendChatMessage(input.agentId, 'steer', content);
      const now = Date.now();
      this.telemetry.recordGanttSpan(input.agentId, {
        track: 'injection',
        label: `⚡ 中途插话: ${content.replace(/\s+/g, ' ').slice(0, 40)}`,
        startMs: now,
        endMs: now + 1,
        details: { kind: 'steer', text: content.slice(0, 200) },
      });
      this.telemetry.appendLog(input.agentId, `⚡ 收到中途插话 (steer): ${content.slice(0, 80)}`);
      return {
        ok: true,
        mode: 'steer',
        status: 'BUSY',
        messages: (this.chatTranscripts.get(input.agentId) ?? []).slice(),
      };
    }
    if (status === 'BUSY') {
      throw GatewayError.conflict(
        `会话运行中暂不能接受新消息，请改用 steer 模式中途插话: ${input.agentId}`
      );
    }

    this.appendChatMessage(input.agentId, 'user', content);
    const turn = await this.runConversationTurn(input.agentId, content);
    return {
      ok: turn.ok,
      mode: 'prompt',
      status: turn.status,
      reply: turn.reply,
      messages: turn.messages,
    };
  }

  /** 执行一轮对话：复用会话适配器（保留历史）→ pi-agent 推理 → 增量记账转写 */
  private async runConversationTurn(
    agentId: string,
    content: string
  ): Promise<{ ok: boolean; status: string; reply?: string; messages: AgentChatMessage[] }> {
    const agent = this.entities.getAgentInstance(agentId);
    if (!agent) {
      throw GatewayError.notFound(`会话实体不存在: ${agentId}`);
    }
    const session = this.telemetry.getSession(agentId);
    this.entities.updateAgentStatus(agentId, 'BUSY');
    if (session) {
      session.status = 'BUSY';
      session.currentObjective = content.slice(0, 120);
    }

    let adapter = this.chatAdapters.get(agentId);
    if (!adapter) {
      adapter = new PiAgentAdapter({
        entity: agent,
        telemetry: this.telemetry,
        commMemory: this.memory ?? this.db?.memory!,
        tools: createGatewayTools({ vault: this.vault, db: this.db, matrixRunner: this.matrixRunner }),
        streamFn: this.streamFn ?? this.getBuiltinChatStreamFn(),
        systemPrompt: this.sessionSystemPrompts.get(agentId),
        thinkingLevel: this.thinkingLevel,
        onToolExecution: (ev) => this.emitToolExecution(ev),
      });
      this.chatAdapters.set(agentId, adapter);
    }
    this.activeAdapters.set(agentId, adapter);
    this.telemetry.appendLog(agentId, `💬 对话轮开始: ${content.slice(0, 80)}`);

    const run = await adapter.run(content).catch((e: unknown): PiAgentRunResult => {
      const message = e instanceof Error ? e.message : String(e);
      return {
        ok: false,
        agentId,
        typeName: agent.declaration.typeName,
        objective: content,
        summary: `对话轮异常: ${message}`,
        turns: 0,
        toolCalls: [],
        injectedMemoryPointers: [],
        outputPointers: [],
        transcript: [],
        error: message,
      };
    });
    this.activeAdapters.delete(agentId);
    if (!run.ok) {
      this.lastRuns.set(agentId, run);
    }

    // 增量消化 pi-agent 转写（user 消息由本服务自行记账，此处跳过）
    const cursor = this.chatCursors.get(agentId) ?? 0;
    const fresh = run.transcript.slice(cursor);
    this.chatCursors.set(agentId, run.transcript.length);
    let reply = '';
    for (const entry of fresh) {
      if (entry.role === 'assistant') {
        const text = entry.text ?? '';
        if (text || entry.thinking) {
          this.appendChatMessage(agentId, 'assistant', text, { thinking: entry.thinking });
          if (text) reply = text;
        }
      } else if (entry.role === 'toolResult') {
        this.appendChatMessage(agentId, 'tool', entry.text ?? '', {
          toolName: entry.toolName,
          isError: entry.isError,
        });
      }
    }

    const finalStatus = run.ok ? 'IDLE' : 'PAUSED';
    const current = this.entities.getAgentInstance(agentId);
    if (current && current.status !== 'TERMINATED') {
      this.entities.updateAgentStatus(agentId, finalStatus);
    }
    if (session && session.status !== 'TERMINATED' && session.status !== 'LOST_BUFFER') {
      session.status = finalStatus;
    }
    if (run.error) {
      this.appendChatMessage(agentId, 'system', `⚠️ 本轮对话异常结束: ${run.error}`);
    } else {
      this.telemetry.appendLog(
        agentId,
        `💬 对话轮完成（${run.turns} 轮推理 / ${run.toolCalls.length} 次工具调用）`
      );
    }
    return {
      ok: run.ok,
      status: finalStatus,
      reply,
      messages: (this.chatTranscripts.get(agentId) ?? []).slice(),
    };
  }

  /** 无注入 streamFn 时的内置本地对话流（开箱即用，零外部 API Key） */
  private getBuiltinChatStreamFn(): StreamFn {
    if (!this.localChatStreamFn) {
      this.localChatStreamFn = createLocalChatStreamFn({
        memory: this.memory ?? this.db?.memory,
        toolNames: this.gatewayToolNames(),
      });
    }
    return this.localChatStreamFn;
  }

  private gatewayToolNames(): string[] {
    return createGatewayTools({
      vault: this.vault,
      db: this.db,
      matrixRunner: this.matrixRunner,
    }).map((t) => t.name);
  }

  private appendChatMessage(
    agentId: string,
    role: AgentChatMessage['role'],
    text: string,
    extra?: { thinking?: string; toolName?: string; isError?: boolean }
  ): AgentChatMessage {
    const list = this.chatTranscripts.get(agentId) ?? [];
    this.chatMessageCounter += 1;
    const message: AgentChatMessage = {
      id: `msg_${Date.now().toString(36)}_${this.chatMessageCounter}`,
      role,
      text,
      timestamp: Date.now(),
      ...extra,
    };
    list.push(message);
    this.chatTranscripts.set(agentId, list);
    return message;
  }

  public terminate(agentId: string): { ok: boolean; agentId: string } {
    const agent = this.entities.getAgentInstance(agentId);
    const session = this.telemetry.getSession(agentId);
    if (!agent && !session) {
      return { ok: false, agentId };
    }
    // 中止运行中的 pi-agent 推理循环（streamFn / 工具执行收到 abort 信号）
    const adapter = this.activeAdapters.get(agentId);
    if (adapter) {
      adapter.abort();
      this.telemetry.appendLog(agentId, '🚨 [pi-agent] 收到终止指令，中止推理循环');
    }
    this.activeAdapters.delete(agentId);
    this.chatAdapters.delete(agentId);
    this.entities.terminateAgent(agentId);
    this.telemetry.terminateSession(agentId);
    return { ok: true, agentId };
  }

  public getTelemetry(agentId?: string): {
    sessions?: AgentTelemetrySessionView[];
    global?: ReturnType<TelemetryCollector['getGlobalStats']>;
  } {
    if (agentId !== undefined) {
      const session = this.telemetry.getSession(agentId);
      if (!session || session.status === 'LOST_BUFFER') {
        throw GatewayError.notFound(`遥测会话不存在或已归档: ${agentId}`);
      }
      return { sessions: [AgentDispatchService.serializeSession(session)] };
    }
    return {
      // 默认只返回未归档（不在丢失缓冲区）的会话；归档会话经 agents.listArchived 查看
      sessions: this.telemetry
        .getAllSessions()
        .filter(s => s.status !== 'LOST_BUFFER')
        .map((s) => AgentDispatchService.serializeSession(s)),
      global: this.telemetry.getGlobalStats(),
    };
  }

  // ---------- 会话丢失缓冲区（Lost Buffer）：归档 / 查看 / 恢复 / 清理 ----------

  /** 归档会话入丢失缓冲区（保留期内可查看与恢复，过期自动物理删除） */
  public archive(
    agentId: string,
    retentionMs?: number,
    fallbackMeta?: { displayName?: string; agentTypeName?: string; currentObjective?: string }
  ): { ok: boolean; agentId: string; expireAt?: number } {
    let session = this.telemetry.getSession(agentId);
    if (!session && fallbackMeta) {
      session = this.telemetry.registerSession({
        agentId,
        agentTypeName: fallbackMeta.agentTypeName || 'SessionSlot',
        displayName: fallbackMeta.displayName || agentId,
        currentObjective: fallbackMeta.currentObjective,
      });
    }
    if (!session) {
      return { ok: false, agentId };
    }
    if (session.status === 'LOST_BUFFER') {
      const existingLost = this.telemetry.listLostSessions().find(s => s.session.agentId === agentId);
      return { ok: Boolean(fallbackMeta), agentId, expireAt: existingLost?.expireAt };
    }
    this.telemetry.archiveSession(agentId, retentionMs);
    const lost = this.telemetry.listLostSessions().find(s => s.session.agentId === agentId);
    return { ok: true, agentId, expireAt: lost?.expireAt };
  }

  /** 列出丢失缓冲区中的全部归档会话（含剩余保护期倒计时） */
  public listArchived(): { sessions: LostSessionView[] } {
    const now = Date.now();
    return {
      sessions: this.telemetry.listLostSessions().map((item) => ({
        agentId: item.session.agentId,
        agentTypeName: item.session.agentTypeName,
        displayName: item.session.displayName,
        status: item.session.status,
        startedAtMs: item.session.startedAtMs,
        lastActiveMs: item.session.lastActiveMs,
        archivedAt: item.archivedAt,
        expireAt: item.expireAt,
        remainingMs: item.expireAt - now,
        currentObjective: item.session.currentObjective,
        totalTokens: item.session.totalTokens,
        memoryBytesEst: item.session.memoryBytesEst,
      })),
    };
  }

  /** 从丢失缓冲区恢复会话至常规列表 */
  public restore(agentId: string): { ok: boolean; agentId: string } {
    return { ok: this.telemetry.restoreSession(agentId), agentId };
  }

  /**
   * 清理丢失缓冲区：
   * - 不带 agentId：物理删除全部已过期会话
   * - 带 agentId：立即彻底销毁指定归档会话（无论是否到期）
   */
  public purge(agentId?: string): { purgedCount: number } {
    if (agentId === undefined) {
      return { purgedCount: this.telemetry.purgeExpired() };
    }
    const lost = this.telemetry.listLostSessions().find(s => s.session.agentId === agentId);
    if (!lost) {
      return { purgedCount: 0 };
    }
    // 置为立即过期后执行物理删除
    lost.expireAt = 0;
    return { purgedCount: this.telemetry.purgeExpired() };
  }

  private static serializeSession(session: {
    agentId: string;
    agentTypeName: string;
    displayName: string;
    startedAtMs: number;
    lastActiveMs: number;
    status: string;
    currentObjective?: string;
    totalTokens: { input: number; output: number; total: number };
    memoryBytesEst: number;
    ganttSpans: unknown[];
    fileChanges: Map<string, AgentTelemetrySessionView['fileChanges'][number]>;
    logs: string[];
  }): AgentTelemetrySessionView {    return {
      agentId: session.agentId,
      agentTypeName: session.agentTypeName,
      displayName: session.displayName,
      startedAtMs: session.startedAtMs,
      lastActiveMs: session.lastActiveMs,
      status: session.status,
      currentObjective: session.currentObjective,
      totalTokens: session.totalTokens,
      memoryBytesEst: session.memoryBytesEst,
      ganttSpanCount: session.ganttSpans.length,
      ganttSpans: (session.ganttSpans as AgentTelemetrySessionView['ganttSpans']).slice(-500),
      fileChanges: Array.from(session.fileChanges.values()),
      logs: session.logs.slice(-50),
    };
  }
}

// ---------- 指针服务（gateway.pointer.*） ----------

export interface PointerResolveResult extends ResolvedPointerTarget {
  pointer?: UniPointer;
}

export interface PointerSelfHealResult {
  uri: string;
  healed: boolean;
  strategy: string;
  pointer?: UniPointer;
  target?: ResolvedPointerTarget;
}

interface HealedPointer {
  pointer: UniPointer;
  strategy: string;
}

/** 万物指针服务：注册、解析（vault 实时 → 快照兜底）与自愈重定位 */
export class UniPointerService {
  private readonly registry = new Map<string, UniPointer>();
  private readonly vault?: UniVault;
  private readonly vaultFs?: IVaultFileSystem;
  private readonly db?: UniDatabase;

  constructor(deps: { vault?: UniVault; vaultFs?: IVaultFileSystem; db?: UniDatabase } = {}) {
    this.vault = deps.vault;
    this.vaultFs = deps.vaultFs ?? deps.vault?.vaultFs;
    this.db = deps.db;
  }

  public register(pointer: UniPointer): { uri: string; registered: boolean; timestamp: number } {
    if (!pointer || typeof pointer.uri !== 'string' || !pointer.uri) {
      throw GatewayError.invalidParams('`pointer.uri` 必须为非空字符串');
    }
    const normalized: UniPointer = { ...pointer, timestamp: Date.now() };
    this.registry.set(normalized.uri, normalized);
    return { uri: normalized.uri, registered: true, timestamp: normalized.timestamp };
  }

  private pointerFromUri(uri: string): UniPointer | null {
    const parsed = parsePointerUri(uri);
    if (!parsed) return null;
    return {
      uri,
      kind: parsed.kind,
      title: uri,
      containerName: parsed.containerId,
      containerId: parsed.containerId,
      timestamp: Date.now(),
    };
  }

  private async safeResolve(pointer: UniPointer): Promise<ResolvedPointerTarget> {
    if (!this.vaultFs) {
      if (pointer.snapshot) {
        return { status: 'offline', source: 'snapshot', data: pointer.snapshot };
      }
      return { status: 'not-found', source: 'snapshot', error: 'no vault filesystem bound' };
    }
    try {
      return await resolvePointerTarget(pointer, this.vaultFs);
    } catch (e) {
      return {
        status: 'broken',
        source: 'snapshot',
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  public async resolve(uri: string): Promise<PointerResolveResult> {
    if (typeof uri !== 'string' || !uri) {
      throw GatewayError.invalidParams('`uri` 必须为非空字符串');
    }
    const pointer = this.registry.get(uri) ?? this.pointerFromUri(uri);
    if (!pointer) {
      throw GatewayError.invalidParams(`无法解析的指针 URI: ${uri}`);
    }
    const target = await this.safeResolve(pointer);
    return { ...target, pointer };
  }

  /**
   * 指针自愈：
   * - 导图指针：重扫 Vault 定位 doc.id / nodeId / 文档名，修复 anchor.file
   * - 数据表指针：按标题重定位数据集，修复 containerId 与 URI
   */
  public async selfHeal(uri: string): Promise<PointerSelfHealResult> {
    if (typeof uri !== 'string' || !uri) {
      throw GatewayError.invalidParams('`uri` 必须为非空字符串');
    }
    const pointer = this.registry.get(uri) ?? this.pointerFromUri(uri);
    if (!pointer) {
      throw GatewayError.invalidParams(`无法解析的指针 URI: ${uri}`);
    }

    const before = await this.safeResolve(pointer);
    if (before.status === 'resolved') {
      return { uri, healed: false, strategy: 'none', pointer, target: before };
    }

    const healed =
      (await this.healMapPointer(pointer)) ?? (await this.healTablePointer(pointer));

    if (healed) {
      const target = await this.safeResolve(healed.pointer);
      if (target.status === 'resolved') {
        this.registry.set(uri, healed.pointer);
        if (healed.pointer.uri !== uri) {
          this.registry.set(healed.pointer.uri, healed.pointer);
        }
        return { uri, healed: true, strategy: healed.strategy, pointer: healed.pointer, target };
      }
    }
    return { uri, healed: false, strategy: 'none', pointer, target: before };
  }

  private async healMapPointer(pointer: UniPointer): Promise<HealedPointer | null> {
    const parsed = parsePointerUri(pointer.uri);
    if (!parsed || parsed.protocol !== 'unimap' || !this.vault) {
      return null;
    }

    const nodeId = pointer.anchor?.nodeId;
    const maps = await this.vault.listMaps();
    let nameMatch: string | null = null;

    for (const file of maps) {
      let wrapper: UmFile;
      try {
        wrapper = await this.vault.readMap(file);
      } catch {
        continue;
      }
      const doc = wrapper.document as Partial<MindMapDocument>;
      if (!doc || !doc.root || !doc.id) continue;

      if (nodeId && UniVault.findNodeInTree(doc.root, nodeId)) {
        return {
          pointer: {
            ...pointer,
            containerId: doc.id,
            containerName: doc.name ?? pointer.containerName,
            anchor: { ...pointer.anchor, file, nodeId },
          },
          strategy: 'map-node-rediscovery',
        };
      }
      if (pointer.containerId && doc.id === pointer.containerId) {
        return {
          pointer: {
            ...pointer,
            anchor: { ...pointer.anchor, file },
            containerName: doc.name ?? pointer.containerName,
          },
          strategy: 'map-doc-id-relocated',
        };
      }
      if (pointer.containerName && doc.name === pointer.containerName && !nameMatch) {
        nameMatch = file;
      }
    }

    if (nameMatch) {
      return {
        pointer: { ...pointer, anchor: { ...pointer.anchor, file: nameMatch } },
        strategy: 'map-name-relocated',
      };
    }
    return null;
  }

  private async healTablePointer(pointer: UniPointer): Promise<HealedPointer | null> {
    const parsed = parsePointerUri(pointer.uri);
    if (!parsed || parsed.protocol !== 'unidataset' || parsed.category !== 'tables') {
      return null;
    }
    const hubFs = this.db?.hub.fs;
    if (!hubFs) return null;

    let files: string[] = [];
    try {
      files = await hubFs.listFiles('.unidataset/datasets/tables');
    } catch {
      return null;
    }

    for (const file of files) {
      try {
        const raw = await hubFs.readText(file);
        const item = JSON.parse(raw) as {
          meta?: { id?: string; title?: string; category?: string };
        };
        if (!item.meta || item.meta.category !== 'tables') continue;
        const matchesId = pointer.containerId && item.meta.id === pointer.containerId;
        const matchesTitle = pointer.containerName && item.meta.title === pointer.containerName;
        if (!matchesId && !matchesTitle) continue;

        const fragment = parsed.fragment ? `#${parsed.fragment}` : '';
        const healedUri = `unidataset://tables/${encodeURIComponent(item.meta.id!)}${fragment}`;
        return {
          pointer: {
            ...pointer,
            uri: healedUri,
            containerId: item.meta.id,
            containerName: item.meta.title ?? pointer.containerName,
          },
          strategy: 'table-dataset-relocated',
        };
      } catch {
        continue;
      }
    }
    return null;
  }
}

// ---------- 参数校验辅助 ----------

function requireString(params: Record<string, unknown>, key: string): string {
  const v = params[key];
  if (typeof v !== 'string' || !v) {
    throw GatewayError.invalidParams(`参数 \`${key}\` 必须为非空字符串`);
  }
  return v;
}

function optionalString(params: Record<string, unknown>, key: string): string | undefined {
  const v = params[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw GatewayError.invalidParams(`参数 \`${key}\` 必须为字符串`);
  return v;
}

function optionalNumber(params: Record<string, unknown>, key: string): number | undefined {
  const v = params[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw GatewayError.invalidParams(`参数 \`${key}\` 必须为有限数字`);
  }
  return v;
}

function requireObject<T extends object>(params: Record<string, unknown>, key: string): T {
  const v = params[key];
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    throw GatewayError.invalidParams(`参数 \`${key}\` 必须为对象`);
  }
  return v as T;
}

function sortParam(
  params: Record<string, unknown>
): { columnKey: string; direction?: 'asc' | 'desc' } {
  const raw = requireObject<{ columnKey?: unknown; direction?: unknown }>(params, 'sort');
  if (typeof raw.columnKey !== 'string' || !raw.columnKey) {
    throw GatewayError.invalidParams('`sort.columnKey` 必须为非空字符串');
  }
  if (raw.direction !== undefined && raw.direction !== 'asc' && raw.direction !== 'desc') {
    throw GatewayError.invalidParams('`sort.direction` 只能为 "asc" 或 "desc"');
  }
  return { columnKey: raw.columnKey, direction: raw.direction };
}

function mapVaultError(e: unknown, file: string): GatewayError {
  const msg = e instanceof Error ? e.message : String(e);
  if (/not found|ENOENT/i.test(msg)) {
    return GatewayError.notFound(`导图文件不存在: ${file}`);
  }
  if (/已存在/.test(msg)) {
    return GatewayError.conflict(msg);
  }
  if (/无效的导图|不能为空|不存在目标节点|目录不存在/.test(msg)) {
    return GatewayError.invalidParams(msg);
  }
  return GatewayError.internal(msg);
}

function mapDbError(e: unknown): GatewayError {
  const msg = e instanceof Error ? e.message : String(e);
  if (/^Invalid dataset item/.test(msg)) {
    return GatewayError.invalidParams(msg);
  }
  return GatewayError.internal(msg);
}

// ---------- PTC 执行安全边界与契约（gateway.ptc.*） ----------

export const PTC_DEFAULT_TIMEOUT_MS = 10_000;
export const PTC_MAX_TIMEOUT_MS = 60_000;
export const PTC_MAX_CODE_BYTES = 128 * 1024;
const PTC_ALLOWED_LANGUAGES: readonly PtcLanguage[] = ['node', 'python', 'bash'];

const PTC_DANGEROUS_BASH_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /:\(\)\s*\{[^}]*:\s*\|\s*:/, reason: '检测到 Fork Bomb 危险模式' },
  { pattern: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(?:\s|$|\*)/, reason: '禁止根目录递归强制删除 (rm -rf /)' },
  { pattern: /\brm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*\s+\/(?:\s|$|\*)/, reason: '禁止根目录递归强制删除 (rm -fr /)' },
  { pattern: /\bmkfs(?:\.[a-z0-9]+)?\b|\bdd\b[^\n]*\bof=\/dev\//, reason: '禁止磁盘底层格式化或块设备覆写' },
  { pattern: /\b(?:shutdown|reboot|halt|poweroff)\b/, reason: '禁止系统关机或重启指令' },
];

export interface PtcExecuteInput {
  language: PtcLanguage;
  code: string;
  stateful?: boolean;
  batch?: boolean;
  blocking?: boolean;
  sessionId?: string;
  timeoutMs?: number;
  agentName?: string;
  slotId?: string;
  epochId?: string;
}

export interface PtcRuntimeStatus {
  available: boolean;
  command: string;
  version?: string;
}

export interface PtcHealthResult {
  ok: boolean;
  runtimes: Record<PtcLanguage, PtcRuntimeStatus>;
  activeSessionIds: string[];
  defaultTimeoutMs: number;
  maxTimeoutMs: number;
  ipython?: PtcIpythonPoolHealth;
  backendMode?: 'ipython-persistent' | 'subprocess';
  sessions?: PtcSessionSummary[];
}

function probeRuntimeCommand(
  command: string,
  args: string[],
  timeoutMs = 2000
): Promise<PtcRuntimeStatus> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (status: PtcRuntimeStatus) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(status);
    };
    let proc: child_process.ChildProcess;
    try {
      proc = child_process.spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      finish({ available: false, command });
      return;
    }
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish({ available: false, command });
    }, timeoutMs);
    proc.stdout?.on('data', (d) => {
      stdout += d.toString();
    });
    proc.stderr?.on('data', (d) => {
      stderr += d.toString();
    });
    proc.on('error', () => finish({ available: false, command }));
    proc.on('close', (code) => {
      const firstLine = (stdout || stderr).trim().split(/\r?\n/)[0]?.trim();
      finish({
        available: code === 0,
        command,
        version: code === 0 && firstLine ? firstLine : undefined,
      });
    });
  });
}

// ---------- UniGateway 服务端（API Hub） ----------

export interface GatewayServices {
  vault?: UniVault;
  db?: UniDatabase;
  agents?: AgentDispatchService;
  sessionMeta?: SessionMetaEngine;
  pointer?: UniPointerService;
  cache?: GatewayCache;
  kernels?: EngineKernels;
  datasetStore?: KernelDatasetStore;
  ptc?: MatrixRunner;
  quote?: QuoteSubengine;
  office?: UniOfficeService;
  product?: ProductExportService;
  unidit?: UniditSidecarEngine;
  materials?: MaterialsSubengine;
  lab?: LabService;
  design?: DesignSubengine;
  manager?: ManagerSubengine;
  search?: SearchSubengine;
  time?: TimeSubengine;
  sessionRestore?: SessionRestoreService;
  serverUrl?: string;
  wsUrl?: string;
  healthUrl?: string;
  workspaceRoot?: string;
  materialsRoot?: string;
  materialsRootExplicit?: boolean;
  productRoot?: string;
  productRootExplicit?: boolean;
}

export interface UniGatewayOptions {
  auth?: { tokens?: string[]; required?: boolean };
  audit?: { enabled?: boolean; maxEntries?: number };
  services?: GatewayServices;
}

/**
 * UniGateway：统一访问入口服务端
 *
 * 请求管道：规范化/校验 → 鉴权 → 自定义中间件链 → 方法分发 → 统一错误封装 → 审计
 */
export class UniGateway {
  public readonly services: GatewayServices;

  private readonly handlers = new Map<string, GatewayMethodHandler>();
  private readonly middlewares: GatewayMiddleware[] = [];
  private readonly auditLog: AuditEntry[] = [];
  private readonly auditEnabled: boolean;
  private readonly auditMaxEntries: number;
  private readonly disposers: Array<() => void | Promise<void>> = [];
  private readonly gatewayEventListeners = new Set<(event: Record<string, unknown>) => void>();
  private authTokens: Set<string> | null = null;
  private requestCounter = 0;

  constructor(options: UniGatewayOptions = {}) {
    this.services = options.services ?? {};
    this.auditEnabled = options.audit?.enabled !== false;
    this.auditMaxEntries = options.audit?.maxEntries ?? 500;
    if (options.auth?.required) {
      this.authTokens = new Set(options.auth.tokens ?? []);
    }
  }

  /** 进程级共享网关单例访问器（等价 getSharedGateway()；未初始化时抛错） */
  public static shared(): UniGateway {
    return getSharedGateway();
  }

  public registerMethod(ns: string, method: string, handler: GatewayMethodHandler): this {
    this.handlers.set(`${ns}.${method}`, handler);
    return this;
  }

  public registerNamespace(ns: string, methods: Record<string, GatewayMethodHandler>): this {
    for (const [method, handler] of Object.entries(methods)) {
      this.registerMethod(ns, method, handler);
    }
    return this;
  }

  /** 追加自定义中间件（鉴权之后、分发之前执行） */
  public use(middleware: GatewayMiddleware): this {
    this.middlewares.push(middleware);
    return this;
  }

  public hasMethod(ns: string, method: string): boolean {
    return this.handlers.has(`${ns}.${method}`);
  }

  public listMethods(): string[] {
    return Array.from(this.handlers.keys()).sort();
  }

  public getAuditLog(): AuditEntry[] {
    return this.auditLog.slice();
  }

  public clearAuditLog(): void {
    this.auditLog.length = 0;
  }

  private recordAudit(entry: AuditEntry): void {
    if (!this.auditEnabled) return;
    this.auditLog.push(entry);
    if (this.auditLog.length > this.auditMaxEntries) {
      this.auditLog.splice(0, this.auditLog.length - this.auditMaxEntries);
    }
  }

  private toErrorBody(e: unknown): GatewayErrorBody {
    if (e instanceof GatewayError) {
      return { code: e.code, message: e.message, details: e.details };
    }
    const msg = e instanceof Error ? e.message : String(e);
    return { code: 'INTERNAL', message: msg };
  }

  /** 处理一条网关请求：任何错误都转为结构化响应（绝不 reject） */
  public async handle(input: unknown): Promise<GatewayResponse> {
    const startedAt = Date.now();
    let ns = '';
    let method = '';
    let id = '';
    let client: string | undefined;

    try {
      const raw = (input ?? {}) as Record<string, unknown>;
      id =
        typeof raw.id === 'string' && raw.id
          ? raw.id
          : `req_${Date.now().toString(36)}_${(this.requestCounter += 1)}`;
      ns = typeof raw.ns === 'string' ? raw.ns : '';
      method = typeof raw.method === 'string' ? raw.method : '';
      client = typeof raw.client === 'string' ? raw.client : undefined;

      if (!ns || !method) {
        throw GatewayError.invalidParams('`ns` 与 `method` 为必填字符串');
      }
      const params =
        raw.params && typeof raw.params === 'object' && !Array.isArray(raw.params)
          ? (raw.params as Record<string, unknown>)
          : {};
      const request: GatewayRequest = {
        id,
        ns,
        method,
        params,
        ts: typeof raw.ts === 'number' ? raw.ts : Date.now(),
      };
      if (raw.auth && typeof raw.auth === 'object') {
        request.auth = raw.auth as { token?: string };
      }
      if (client) request.client = client;

      if (this.authTokens) {
        const token = request.auth?.token;
        if (typeof token !== 'string' || !this.authTokens.has(token)) {
          throw GatewayError.unauthorized();
        }
      }

      const handler = this.handlers.get(`${ns}.${method}`);
      if (!handler) {
        throw GatewayError.methodNotFound(`未注册的网关方法: ${ns}.${method}`);
      }

      const ctx: GatewayCallContext = { request, state: new Map() };
      const dispatch = async (): Promise<void> => {
        ctx.result = await handler(params, ctx);
      };
      const chain = this.middlewares.reduceRight(
        (next: () => Promise<void>, mw) => () => Promise.resolve(mw(ctx, next)),
        dispatch
      );
      await chain();

      const response: GatewayResponse = {
        id,
        ns,
        method,
        ok: true,
        result: ctx.result,
        durationMs: Date.now() - startedAt,
      };
      this.recordAudit({
        ts: Date.now(),
        id,
        ns,
        method,
        ok: true,
        durationMs: response.durationMs,
        client,
      });
      return response;
    } catch (e) {
      const body = this.toErrorBody(e);
      const durationMs = Date.now() - startedAt;
      this.recordAudit({
        ts: Date.now(),
        id,
        ns,
        method,
        ok: false,
        durationMs,
        errorCode: body.code,
        client,
      });
      return { id, ns, method, ok: false, error: body, durationMs };
    }
  }

  /** 注册网关销毁时的清理回调（供扩展命名空间释放自有资源） */
  public onDispose(fn: () => void | Promise<void>): void {
    this.disposers.push(fn);
  }

  /** 订阅网关服务端事件（供 WS /ws 广播通道转发） */
  public onGatewayEvent(listener: (event: Record<string, unknown>) => void): () => void {
    this.gatewayEventListeners.add(listener);
    return () => {
      this.gatewayEventListeners.delete(listener);
    };
  }

  /** 触发网关服务端事件 */
  public emitGatewayEvent(event: Record<string, unknown>): void {
    for (const listener of Array.from(this.gatewayEventListeners)) {
      try {
        listener(event);
      } catch {
        // ignore listener failure
      }
    }
  }

  public async dispose(): Promise<void> {
    for (const fn of this.disposers.splice(0, this.disposers.length)) {
      try {
        await fn();
      } catch {
        // ignore disposer error
      }
    }
    await this.services.ptc?.dispose();
    await this.services.sessionMeta?.dispose();
    this.services.db?.dispose();
    this.services.kernels?.dispose();
  }

  /** 组装默认服务并挂载全部规范化命名空间 */
  public static async createDefault(
    options: {
      vaultRoot?: string;
      workspaceRoot?: string;
      materialsRoot?: string;
      productRoot?: string;
      vault?: UniVault;
      registryPath?: string;
      db?: UniDatabase;
      agents?: AgentDispatchService;
      sessionMeta?: SessionMetaEngine;
      sessionMetaStepDelayMs?: number;
      pointer?: UniPointerService;
      cache?: GatewayCache;
      kernels?: EngineKernels;
      datasetStore?: KernelDatasetStore;
      ptc?: MatrixRunner;
      quote?: QuoteSubengine;
      office?: UniOfficeService;
      product?: ProductExportService;
      unidit?: UniditSidecarEngine;
      lab?: LabService;
      design?: DesignSubengine;
      manager?: ManagerSubengine;
      search?: SearchSubengine;
      time?: TimeSubengine;
      /** Kernels SQLite 路径（默认 <vaultRoot>/.unimap/kernels.db，可传 ':memory:'） */
      kernelsDbPath?: string;
      /** Web Kernel 策略与传输配置（支持注入 mock transport） */
      webPolicy?: WebKernelOptions;
      /** pi-agent 驱动注入的推理流函数（真实 Provider 或 createScriptedStreamFn） */
      agentStreamFn?: StreamFn;
      /** pi-agent 驱动推理档位 */
      agentThinkingLevel?: ThinkingLevel;
      auth?: { tokens?: string[]; required?: boolean };
      audit?: { enabled?: boolean; maxEntries?: number };
    } = {}
  ): Promise<UniGateway> {
    const dirs = options.vault
      ? resolveInstanceDirectories({
          workspaceRoot: options.workspaceRoot ?? options.vault.root,
          vaultRoot: options.vaultRoot ?? options.vault.root,
          materialsRoot: options.materialsRoot,
          productRoot: options.productRoot,
        })
      : resolveInstanceDirectories({
          workspaceRoot: options.workspaceRoot,
          vaultRoot: options.vaultRoot,
          materialsRoot: options.materialsRoot,
          productRoot: options.productRoot,
        });

    ensureAllZones({
      materialsRoot: dirs.materialsRoot,
      workspaceRoot: dirs.workspaceRoot,
      productRoot: dirs.productRoot,
    });

    const vault =
      options.vault ??
      (await UniVault.open({
        root: dirs.workspaceRoot,
        registry: options.registryPath ? new VaultRegistry({ registryPath: options.registryPath }) : null,
      }));

    const extraIgnore = [dirs.materialsIgnoreRelPath, dirs.productIgnoreRelPath].filter(
      (p): p is string => Boolean(p)
    );
    const kernels =
      options.kernels ??
      createEngineKernels({
        dbPath: options.kernelsDbPath ?? path.join(vault.root, '.unimap', 'kernels.db'),
        vaultRoot: vault.root,
        vaultExtraIgnore: extraIgnore.length > 0 ? extraIgnore : undefined,
        webPolicy: options.webPolicy,
      });

    const datasetStore = options.datasetStore ?? new KernelDatasetStore(kernels);

    const db =
      options.db ??
      new UniDatabase({
        fs: new NodeVaultFs(vault.root),
        memoryPersistence: new DbMemoryPersistenceAdapter(kernels.db, kernels.pointer),
        datasetStore,
      });
    const ptc = options.ptc ?? new MatrixRunner();
    const agents =
      options.agents ??
      new AgentDispatchService({
        entities: db.entities,
        telemetry: db.telemetry,
        vault,
        db,
        memory: db.memory,
        matrixRunner: ptc,
        streamFn: options.agentStreamFn,
        thinkingLevel: options.agentThinkingLevel,
      });
    const pointer =
      options.pointer ?? new UniPointerService({ vault, vaultFs: db.hub.fs, db });
    const cache = options.cache ?? new GatewayCache();
    const quote = options.quote ?? new QuoteSubengine(kernels);
    const office = options.office ?? new UniOfficeService({ kernels });
    const product =
      options.product ??
      new ProductExportService({
        workspaceRoot: dirs.workspaceRoot,
        productRoot: dirs.productRoot,
      });
    const unidit =
      options.unidit ??
      new UniditSidecarEngine(kernels, {
        suppressor: vault.suppressor,
      });
    let gateway!: UniGateway;
    const sessionMeta =
      options.sessionMeta ??
      new SessionMetaEngine(kernels, {
        defaultStepDelayMs: options.sessionMetaStepDelayMs,
        resolveSystemPrompt: (spec) =>
          composeSessionSystemPrompt({
            materialsRoot: gateway?.services.materialsRoot ?? dirs.materialsRoot,
            workspaceRoot: gateway?.services.workspaceRoot ?? dirs.workspaceRoot,
            identityId: spec.env?.identityId,
            skills: spec.env?.skills,
            baseSystemPrompt: spec.systemPrompt,
          }).systemPrompt,
      });
    const lab =
      options.lab ??
      new LabService({
        kernels,
        ptc,
        product,
      });
    const design =
      options.design ??
      new DesignSubengine({
        kernels,
        writeProductFile: (relPath, content) => product.writeText(relPath, content),
        materialsRoot: dirs.materialsRoot,
        workspaceRoot: dirs.workspaceRoot,
        productRoot: dirs.productRoot,
      });
    const manager =
      options.manager ??
      new ManagerSubengine({
        kernels,
        writeProductFile: (relPath, content) => product.writeText(relPath, content),
        dispatchToAgent: createManagerAgentDispatch({
          getSessionMeta: () => gateway.services.sessionMeta,
          getAgents: () => gateway.services.agents,
        }),
        workspaceRoot: dirs.workspaceRoot,
        materialsRoot: dirs.materialsRoot,
        productRoot: dirs.productRoot,
      });

    const search =
      options.search ??
      new SearchSubengine({
        kernels,
        clipToMaterials: createSearchClipToMaterials(() => gateway),
      });

    const time = options.time ?? new TimeSubengine({ db: kernels.db, vault: kernels.vault });

    gateway = new UniGateway({
      auth: options.auth,
      audit: options.audit,
      services: {
        vault,
        db,
        agents,
        sessionMeta,
        pointer,
        cache,
        kernels,
        datasetStore,
        ptc,
        quote,
        office,
        product,
        unidit,
        lab,
        design,
        manager,
        search,
        time,
        workspaceRoot: dirs.workspaceRoot,
        materialsRoot: dirs.materialsRoot,
        materialsRootExplicit: Boolean(options.materialsRoot),
        productRoot: dirs.productRoot,
        productRootExplicit: Boolean(options.productRoot),
      },
    });
    mountDefaultNamespaces(gateway);
    return gateway;
  }
}

const hookedLabStores = new WeakSet<LabTraceStore>();
const hookedSessionMetas = new WeakSet<SessionMetaEngine>();

export function attachLabTraceListeners(gateway: UniGateway): void {
  const lab = gateway.services.lab;
  if (lab && !hookedLabStores.has(lab.store)) {
    hookedLabStores.add(lab.store);
    const offTrace = lab.store.onTraceRecorded((trace) => {
      gateway.emitGatewayEvent({
        type: 'lab.trace.recorded',
        trace,
        ts: Date.now(),
      });
    });
    gateway.onDispose(offTrace);
  }
  const sessionMeta = gateway.services.sessionMeta;
  if (sessionMeta && !hookedSessionMetas.has(sessionMeta)) {
    hookedSessionMetas.add(sessionMeta);
    const offMeta = sessionMeta.onToolCall((ev) => {
      gateway.services.lab?.store.recordTrace({
        source: 'agent_tool',
        toolName: ev.toolName,
        agentName: ev.slotName,
        slotId: ev.slotId,
        epochId: ev.epochId,
        codeOrArgs: ev.codeOrArgs,
        ok: ev.ok,
        durationMs: ev.durationMs,
        outputPreview: ev.outputPreview,
        metadata: ev.metadata,
      });
    });
    gateway.onDispose(offMeta);
    const offStream = sessionMeta.onStreamDelta((ev) => {
      gateway.emitGatewayEvent({
        type: 'agents.stream.delta',
        slotId: ev.slotId,
        epochId: ev.epochId,
        kind: ev.kind,
        delta: ev.delta,
        ...(ev.done ? { done: true } : {}),
        ts: Date.now(),
      });
    });
    gateway.onDispose(offStream);

    let cachedUsageLedger: UsageLedger | null = null;
    let cachedUsageDb: IDbKernel | null = null;
    const offUsage = sessionMeta.onUsageRecorded((entry) => {
      const activeDb = gateway.services.kernels?.db;
      if (!activeDb || activeDb.isClosed()) return;
      try {
        if (!cachedUsageLedger || cachedUsageDb !== activeDb) {
          cachedUsageLedger = new UsageLedger(activeDb);
          cachedUsageDb = activeDb;
        }
        cachedUsageLedger.recordUsage({
          slotId: entry.slotId,
          provider: entry.provider,
          modelId: entry.modelId,
          inputTokens: entry.inputTokens,
          outputTokens: entry.outputTokens,
          cacheReadTokens: entry.cacheReadTokens,
          cacheWriteTokens: entry.cacheWriteTokens,
          durationMs: entry.durationMs,
          source: entry.source ?? 'live',
        });
      } catch {
        // Best-effort ledger write must never disrupt session turns
      }
    });
    gateway.onDispose(() => {
      offUsage();
      cachedUsageLedger = null;
      cachedUsageDb = null;
    });
  }
}

function validatePtcLanguageAndCode(
  language: string,
  code: string,
  rawTimeout: number | undefined
): void {
  if (!PTC_ALLOWED_LANGUAGES.includes(language as PtcLanguage)) {
    throw GatewayError.invalidParams(
      `参数 \`language\` 必须为 ${PTC_ALLOWED_LANGUAGES.join(' / ')} 之一`
    );
  }
  if (Buffer.byteLength(code, 'utf8') > PTC_MAX_CODE_BYTES) {
    throw GatewayError.invalidParams(
      `代码长度超过上限（最大 ${PTC_MAX_CODE_BYTES} 字节）`
    );
  }
  if (rawTimeout !== undefined && (rawTimeout <= 0 || rawTimeout > PTC_MAX_TIMEOUT_MS)) {
    throw GatewayError.invalidParams(
      `参数 \`timeoutMs\` 必须位于 (0, ${PTC_MAX_TIMEOUT_MS}] 毫秒范围内`
    );
  }
  if (language === 'bash') {
    for (const rule of PTC_DANGEROUS_BASH_PATTERNS) {
      if (rule.pattern.test(code)) {
        throw new GatewayError('FORBIDDEN', `PTC 安全拦截：${rule.reason}`);
      }
    }
  }
}

function mapLabError(err: unknown): GatewayError {
  if (err instanceof GatewayError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('ENOENT') || msg.includes('not found') || msg.includes('不存在')) {
    return GatewayError.notFound(msg);
  }
  if (
    msg.includes('安全错误') ||
    msg.includes('越界') ||
    msg.includes('Invalid') ||
    msg.includes('must') ||
    msg.includes('out of range') ||
    msg.includes('requires')
  ) {
    return GatewayError.invalidParams(msg);
  }
  return GatewayError.internal(msg);
}

function parseLabTraceFilter(p: Record<string, unknown>): LabTraceFilter {
  return {
    source: optionalString(p, 'source') as LabTraceSource | undefined,
    toolName: optionalString(p, 'toolName'),
    agentName: optionalString(p, 'agentName'),
    slotId: optionalString(p, 'slotId'),
    epochId: optionalString(p, 'epochId'),
    sessionId: optionalString(p, 'sessionId'),
    language: optionalString(p, 'language'),
    ok: typeof p.ok === 'boolean' ? p.ok : undefined,
    sinceTs: optionalNumber(p, 'sinceTs'),
    untilTs: optionalNumber(p, 'untilTs'),
    search: optionalString(p, 'search'),
    limit: optionalNumber(p, 'limit'),
    offset: optionalNumber(p, 'offset'),
    order: p.order === 'asc' || p.order === 'desc' ? p.order : undefined,
  };
}

export function mountLabNamespace(gateway: UniGateway): void {
  gateway.registerNamespace('lab', {
    health: async (): Promise<LabHealthResult> => {
      try {
        return await gateway.services.lab!.health();
      } catch (e) {
        throw mapLabError(e);
      }
    },
    listTraces: async (p): Promise<{ traces: LabToolTraceRecord[]; total: number }> => {
      try {
        const filter = parseLabTraceFilter(p);
        const store = gateway.services.lab!.store;
        return {
          traces: store.listTraces(filter),
          total: store.countTraces(filter),
        };
      } catch (e) {
        throw mapLabError(e);
      }
    },
    recordTrace: async (p): Promise<LabToolTraceRecord> => {
      const source = (optionalString(p, 'source') ?? 'mcp') as LabTraceSource;
      if (!['ptc', 'agent_tool', 'mcp', 'notebook'].includes(source)) {
        throw GatewayError.invalidParams(`无效 trace source: ${String(source)}`);
      }
      const toolName = requireString(p, 'toolName');
      const input: LabRecordTraceInput = {
        id: optionalString(p, 'id'),
        timestamp: optionalNumber(p, 'timestamp'),
        source,
        toolName,
        agentName: optionalString(p, 'agentName'),
        slotId: optionalString(p, 'slotId'),
        epochId: optionalString(p, 'epochId'),
        sessionId: optionalString(p, 'sessionId'),
        language: optionalString(p, 'language'),
        codeOrArgs: optionalString(p, 'codeOrArgs'),
        ok: typeof p.ok === 'boolean' ? p.ok : true,
        durationMs: optionalNumber(p, 'durationMs') ?? 0,
        outputPreview: optionalString(p, 'outputPreview'),
        error: optionalString(p, 'error'),
        richOutputs: Array.isArray(p.richOutputs)
          ? (p.richOutputs as LabRecordTraceInput['richOutputs'])
          : undefined,
        metadata: requireObjectOrNull(p, 'metadata'),
      };
      try {
        return gateway.services.lab!.store.recordTrace(input);
      } catch (e) {
        throw mapLabError(e);
      }
    },
    clearTraces: async (p): Promise<{ deleted: number }> => {
      try {
        return gateway.services.lab!.store.clearTraces(parseLabTraceFilter(p));
      } catch (e) {
        throw mapLabError(e);
      }
    },
    analytics: async (p): Promise<LabAnalyticsReport> => {
      try {
        return gateway.services.lab!.store.computeAnalytics(parseLabTraceFilter(p));
      } catch (e) {
        throw mapLabError(e);
      }
    },
    listNotebooks: async (): Promise<LabNotebookEntry[]> => {
      try {
        return gateway.services.lab!.notebooks.listNotebooks();
      } catch (e) {
        throw mapLabError(e);
      }
    },
    openNotebook: async (p): Promise<LabNotebookDocument> => {
      const relPath = requireString(p, 'relPath');
      try {
        return gateway.services.lab!.notebooks.openNotebook(relPath);
      } catch (e) {
        throw mapLabError(e);
      }
    },
    saveNotebook: async (p): Promise<{
      relPath: string;
      contentHash: string;
      notebook: LabNotebookDocument;
    }> => {
      const relPath = requireString(p, 'relPath');
      const notebook = (p.notebook ?? p.doc) as LabNotebookDocument | undefined;
      if (!notebook || typeof notebook !== 'object' || !Array.isArray(notebook.cells)) {
        throw GatewayError.invalidParams('参数 `notebook` 必须为有效 Notebook 对象');
      }
      try {
        return gateway.services.lab!.notebooks.saveNotebook(relPath, notebook);
      } catch (e) {
        throw mapLabError(e);
      }
    },
    executeCell: async (p): Promise<LabExecuteCellResult> => {
      const code =
        typeof p.code === 'string'
          ? p.code
          : (() => {
              throw GatewayError.invalidParams('参数 `code` 必须为字符串');
            })();
      const language = (optionalString(p, 'language') ?? 'python') as PtcLanguage;
      const rawTimeout = optionalNumber(p, 'timeoutMs');
      validatePtcLanguageAndCode(language, code, rawTimeout);
      const input: LabExecuteCellInput = {
        relPath: optionalString(p, 'relPath'),
        sessionId: optionalString(p, 'sessionId'),
        kernelId: optionalString(p, 'kernelId'),
        cellIndex: optionalNumber(p, 'cellIndex'),
        code,
        language,
        timeoutMs: rawTimeout ?? PTC_DEFAULT_TIMEOUT_MS,
      };
      try {
        return await gateway.services.lab!.notebooks.executeCell(input);
      } catch (e) {
        throw mapLabError(e);
      }
    },
    exportTracesAsNotebook: async (p): Promise<LabExportTracesNotebookResult> => {
      const input: LabExportTracesNotebookInput = {
        sessionId: optionalString(p, 'sessionId'),
        slotId: optionalString(p, 'slotId'),
        agentName: optionalString(p, 'agentName'),
        source: optionalString(p, 'source') as LabTraceSource | undefined,
        outRelPath: optionalString(p, 'outRelPath'),
        target: p.target === 'workspace' || p.target === 'product' ? p.target : undefined,
        title: optionalString(p, 'title'),
        limit: optionalNumber(p, 'limit'),
      };
      try {
        return gateway.services.lab!.notebooks.exportTracesAsNotebook(input);
      } catch (e) {
        throw mapLabError(e);
      }
    },
  });
  mountLabExtendedNamespaces(gateway);
}

function mountDefaultNamespaces(gateway: UniGateway): void {
  attachLabTraceListeners(gateway);
  if (gateway.services.agents) {
    const offAgentTools = gateway.services.agents.onToolExecution((ev) => {
      gateway.services.lab?.store.recordTrace({
        source: 'agent_tool',
        toolName: ev.toolName,
        agentName: ev.agentName,
        sessionId: ev.sessionId ?? ev.agentId,
        language: ev.language,
        codeOrArgs: ev.codeOrArgs,
        ok: ev.ok,
        durationMs: ev.durationMs,
        outputPreview: ev.outputPreview,
        error: ev.error,
        richOutputs: ev.richOutputs,
        metadata: {
          agentId: ev.agentId,
          typeName: ev.typeName,
          toolCallId: ev.toolCallId,
        },
      });
    });
    gateway.onDispose(offAgentTools);
  }
  // 注意：处理器内一律动态读取 gateway.services.*（vault.switchVault 会整体替换 vault/db/pointer 服务）
  if (gateway.services.vault) {
    gateway.registerNamespace('vault', {
      read: async (p) => {
        const vault = gateway.services.vault!;
        const file = requireString(p, 'file');
        try {
          return await vault.readMap(file);
        } catch (e) {
          throw mapVaultError(e, file);
        }
      },
      write: async (p) => {
        const vault = gateway.services.vault!;
        const file = requireString(p, 'file');
        let result: { file: string; hash: string };
        try {
          result = await vault.writeMap(file, p.document as MindMapDocument | UmFile);
        } catch (e) {
          throw mapVaultError(e, file);
        }
        if (p.skipUniditPropagate !== true) {
          try {
            await gateway.services.unidit?.onWorkspaceFileSaved(file);
          } catch {
            // 传播或 stale 检查失败绝不阻断 vault.write 主路径
          }
        }
        return result;
      },
      list: async (p) =>
        gateway.services.vault!.listMaps(optionalString(p, 'dir') ?? ''),
      splitToFolder: async (p) => {
        const vault = gateway.services.vault!;
        const file = requireString(p, 'file');
        const nodeId = requireString(p, 'nodeId');
        try {
          return await vault.splitToFolder(file, nodeId, {
            targetParentDir: optionalString(p, 'targetParentDir'),
          });
        } catch (e) {
          throw mapVaultError(e, file);
        }
      },
      folderToMap: async (p) => {
        const vault = gateway.services.vault!;
        const dir = typeof p.dir === 'string' ? p.dir : '';
        try {
          return await vault.folderToMap(dir, {
            mapName: optionalString(p, 'mapName'),
          });
        } catch (e) {
          throw mapVaultError(e, dir);
        }
      },
      rename: async (p) => {
        const vault = gateway.services.vault!;
        const file = requireString(p, 'file');
        const newName = requireString(p, 'newName');
        try {
          return await vault.renameMap(file, newName);
        } catch (e) {
          throw mapVaultError(e, file);
        }
      },
      delete: async (p) => {
        const vault = gateway.services.vault!;
        const file = requireString(p, 'file');
        try {
          return await vault.deleteMap(file);
        } catch (e) {
          throw mapVaultError(e, file);
        }
      },
    });
  }

  if (gateway.services.db) {
    gateway.registerNamespace('db', {
      queryTable: async (p) => {
        const db = gateway.services.db!;
        const query: TableQuery = {
          id: requireString(p, 'id'),
          rowFilter: requireObjectOrNull(p, 'rowFilter'),
          columns: p.columns === undefined ? undefined : stringArrayParam(p, 'columns'),
          sort: p.sort === undefined ? undefined : sortParam(p),
          limit: optionalNumber(p, 'limit'),
        };
        try {
          const result = await db.queryTable(query);
          if (!result) throw GatewayError.notFound(`数据表不存在: ${query.id}`);
          return result;
        } catch (e) {
          if (e instanceof GatewayError) throw e;
          throw mapDbError(e);
        }
      },
      saveTable: async (p) => {
        const db = gateway.services.db!;
        const item = requireObject<Record<string, unknown>>(p, 'item');
        try {
          return await db.saveTable(item as never);
        } catch (e) {
          throw mapDbError(e);
        }
      },
      queryMemory: async (p) => gateway.services.db!.queryMemory(p as MemoryQueryInput),
      writeMemory: async (p) => {
        const input = p as unknown as WriteMemoryInput;
        if (!input || typeof input.senderId !== 'string' || !input.senderId) {
          throw GatewayError.invalidParams('`senderId` 必须为非空字符串');
        }
        if (typeof input.topic !== 'string' || !input.topic) {
          throw GatewayError.invalidParams('`topic` 必须为非空字符串');
        }
        if (typeof input.content !== 'string') {
          throw GatewayError.invalidParams('`content` 必须为字符串');
        }
        return await gateway.services.db!.writeMemory(input);
      },
      archiveMemory: async (p) => {
        const id = requireString(p, 'id');
        return await gateway.services.db!.archiveMemory(id, optionalNumber(p, 'retentionMs'));
      },
    });
  }

  if (gateway.services.agents) {
    gateway.registerNamespace('agents', {
      dispatch: async (p) =>
        gateway.services.agents!.dispatch({
          typeName: requireString(p, 'typeName'),
          objective: optionalString(p, 'objective'),
          prompt: optionalString(p, 'prompt'),
          driver: p.driver === 'pi-agent' ? 'pi-agent' : undefined,
          awaitRun: p.awaitRun === undefined ? undefined : p.awaitRun === true,
          presetId: optionalString(p, 'presetId'),
        }),
      getStatus: async (p) => gateway.services.agents!.getStatus(requireString(p, 'agentId')),
      terminate: async (p) => gateway.services.agents!.terminate(requireString(p, 'agentId')),
      getTelemetry: async (p) => {
        const agentId = optionalString(p, 'agentId');
        let legacySessions: AgentTelemetrySessionView[] = [];
        try {
          const legacyRes = gateway.services.agents!.getTelemetry(agentId);
          legacySessions = legacyRes.sessions ?? [];
        } catch (err) {
          if (agentId === undefined) {
            throw err;
          }
        }
        const merged = buildLiveMetaTelemetry({
          sessionMeta: gateway.services.sessionMeta,
          db: gateway.services.kernels?.db,
          legacySessions,
          agentId,
        });
        if (agentId !== undefined) {
          if (merged.sessions.length === 0) {
            throw GatewayError.notFound(`遥测会话不存在或已归档: ${agentId}`);
          }
          return { sessions: merged.sessions };
        }
        return merged;
      },
      archive: async (p) => {
        const agentId = requireString(p, 'agentId');
        const retentionMs = optionalNumber(p, 'retentionMs');
        const sessionMeta = gateway.services.sessionMeta;
        let archivedSlotIds: string[] = [];
        if (sessionMeta && sessionMeta.hasSlot(agentId)) {
          const cascade = await sessionMeta.archiveSlotCascade(agentId);
          archivedSlotIds = cascade.archivedSlotIds;
        }
        const idsToArchive = archivedSlotIds.length > 0 ? archivedSlotIds : [agentId];
        let primaryArchiveRes: { ok: boolean; agentId: string; expireAt?: number } = {
          ok: false,
          agentId,
        };
        let anyTelemetryArchived = false;
        for (const id of idsToArchive) {
          let fallbackMeta: { displayName?: string; agentTypeName?: string } | undefined;
          if (sessionMeta && archivedSlotIds.includes(id)) {
            try {
              const detail = sessionMeta.getSlot(id);
              fallbackMeta = {
                displayName: detail.slot.name || id,
                agentTypeName: detail.activeEpoch?.spec?.presetId || 'SessionSlot',
              };
            } catch {
              fallbackMeta = { displayName: id, agentTypeName: 'SessionSlot' };
            }
          }
          try {
            const res = gateway.services.agents!.archive(id, retentionMs, fallbackMeta);
            if (id === agentId) {
              primaryArchiveRes = res;
            }
            if (res.ok) {
              anyTelemetryArchived = true;
            }
          } catch {
            // best-effort recording in Lost Buffer
          }
        }
        return {
          ...primaryArchiveRes,
          ok: primaryArchiveRes.ok || anyTelemetryArchived || archivedSlotIds.length > 0,
          archivedSlotIds,
        };
      },
      listArchived: async () => gateway.services.agents!.listArchived(),
      restore: async (p) => {
        const agentId = requireString(p, 'agentId');
        const res = gateway.services.agents!.restore(agentId);
        let slotRestored = false;
        if (gateway.services.sessionMeta) {
          slotRestored = gateway.services.sessionMeta.restoreSlot(agentId);
        }
        return {
          ...res,
          ok: res.ok || slotRestored,
        };
      },
      purge: async (p) => gateway.services.agents!.purge(optionalString(p, 'agentId')),
      // ---------- 多轮对话会话 ----------
      listTypes: async () => gateway.services.agents!.listTypes(),
      createSession: async (p) =>
        gateway.services.agents!.createSession({
          typeName: requireString(p, 'typeName'),
          displayName: optionalString(p, 'displayName'),
          objective: optionalString(p, 'objective'),
          systemPrompt: optionalString(p, 'systemPrompt'),
          driver: p.driver === 'pi-agent' ? 'pi-agent' : undefined,
        }),
      renameSession: async (p) =>
        gateway.services.agents!.renameSession(
          requireString(p, 'agentId'),
          requireString(p, 'displayName')
        ),
      getMessages: async (p) => gateway.services.agents!.getMessages(requireString(p, 'agentId')),
      sendMessage: async (p) =>
        gateway.services.agents!.sendMessage({
          agentId: requireString(p, 'agentId'),
          content: requireString(p, 'content'),
          mode: p.mode === 'steer' ? 'steer' : p.mode === 'prompt' ? 'prompt' : undefined,
        }),
    });
  }

  if (gateway.services.sessionMeta) {
    const mapMetaError = (err: unknown): GatewayError => {
      if (err instanceof GatewayError) return err;
      if (err instanceof SessionMetaError) {
        if (err.code === 'NOT_FOUND') return GatewayError.notFound(err.message);
        if (err.code === 'INVALID_PARAMS') return GatewayError.invalidParams(err.message, err.details);
        if (err.code === 'APPROVAL_REQUIRED') {
          return new GatewayError('FORBIDDEN', err.message, {
            sessionMetaCode: err.code,
            ...(err.details ?? {}),
          });
        }
        return new GatewayError('CONFLICT', err.message, {
          sessionMetaCode: err.code,
          ...(err.details ?? {}),
        });
      }
      const msg = err instanceof Error ? err.message : String(err);
      return GatewayError.internal(msg);
    };

    const metaEngine = (): SessionMetaEngine => gateway.services.sessionMeta!;

    gateway.registerNamespace('agents', {
      metaListSlots: async (p) => {
        try {
          const includeArchived = p?.includeArchived === true;
          return { slots: metaEngine().listSlots(includeArchived ? { includeArchived: true } : undefined) };
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      metaGetSlot: async (p) => {
        try {
          return metaEngine().getSlot(requireString(p, 'slotId'));
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      metaSpawnSlot: async (p) => {
        try {
          const baseSpec =
            p.spec && typeof p.spec === 'object' ? { ...(p.spec as SpawnSlotInput['spec']) } : undefined;
          const topKernelPolicy =
            p.kernelPolicy && typeof p.kernelPolicy === 'object'
              ? (p.kernelPolicy as Partial<KernelPolicy>)
              : undefined;
          const spec =
            baseSpec || topKernelPolicy
              ? {
                  ...(baseSpec ?? {}),
                  ...(topKernelPolicy ? { kernelPolicy: topKernelPolicy } : {}),
                }
              : undefined;
          const input: SpawnSlotInput = {
            name: requireString(p, 'name'),
            parentSlotId: optionalString(p, 'parentSlotId'),
            presetId: optionalString(p, 'presetId'),
            spec,
            initialMessages: Array.isArray(p.initialMessages)
              ? (p.initialMessages as SpawnSlotInput['initialMessages'])
              : undefined,
            restartPolicy:
              p.restartPolicy && typeof p.restartPolicy === 'object'
                ? (p.restartPolicy as SpawnSlotInput['restartPolicy'])
                : undefined,
          };
          return metaEngine().spawnSlot(input);
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      metaDeliver: async (p) => {
        try {
          const slotId = requireString(p, 'slotId');
          const input: DeliverInput = {
            content: requireString(p, 'content'),
            role: optionalString(p, 'role') as DeliverInput['role'],
            urgency: optionalString(p, 'urgency') as DeliverInput['urgency'],
            sender: optionalString(p, 'sender'),
            stepDelayMs: optionalNumber(p, 'stepDelayMs'),
            awaitRun: p.awaitRun === true,
            llmConfig:
              p.llmConfig && typeof p.llmConfig === 'object'
                ? (p.llmConfig as DeliverInput['llmConfig'])
                : undefined,
          };
          return await metaEngine().deliver(slotId, input);
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      metaStop: async (p) => {
        try {
          const slotId = requireString(p, 'slotId');
          const input: StopInput = {
            urgency: optionalString(p, 'urgency') as StopInput['urgency'],
            reason: optionalString(p, 'reason'),
          };
          return await metaEngine().stop(slotId, input);
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      metaCompact: async (p) => {
        try {
          const sourceId = requireString(p, 'sourceId');
          const input: CompactInput = {
            strategy: optionalString(p, 'strategy') as CompactInput['strategy'],
            instructions: optionalString(p, 'instructions'),
          };
          return metaEngine().compact(sourceId, input);
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      metaTransform: async (p) => {
        try {
          const slotId = requireString(p, 'slotId');
          const rawSpecPatch =
            p.specPatch && typeof p.specPatch === 'object'
              ? { ...(p.specPatch as TransformInput['specPatch']) }
              : {};
          if (p.kernelPolicy && typeof p.kernelPolicy === 'object' && !rawSpecPatch.kernelPolicy) {
            rawSpecPatch.kernelPolicy = p.kernelPolicy as Partial<KernelPolicy>;
          }
          const input: TransformInput = {
            specPatch: rawSpecPatch,
            stopUrgency: optionalString(p, 'stopUrgency') as TransformInput['stopUrgency'],
            compactStrategy: optionalString(p, 'compactStrategy') as TransformInput['compactStrategy'],
            compactInstructions: optionalString(p, 'compactInstructions'),
            actor: optionalString(p, 'actor') as TransformInput['actor'],
            approved: p.approved === true,
          };
          return await metaEngine().transform(slotId, input);
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      metaFork: async (p) => {
        try {
          const sourceId = requireString(p, 'sourceId');
          const input: ForkInput = {
            name: optionalString(p, 'name'),
            parentSlotId: optionalString(p, 'parentSlotId'),
            specPatch:
              p.specPatch && typeof p.specPatch === 'object'
                ? (p.specPatch as ForkInput['specPatch'])
                : undefined,
            compactStrategy: optionalString(p, 'compactStrategy') as ForkInput['compactStrategy'],
            compactInstructions: optionalString(p, 'compactInstructions'),
            restartPolicy:
              p.restartPolicy && typeof p.restartPolicy === 'object'
                ? (p.restartPolicy as ForkInput['restartPolicy'])
                : undefined,
          };
          return metaEngine().fork(sourceId, input);
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      metaSimulateCrash: async (p) => {
        try {
          const slotId = requireString(p, 'slotId');
          const input: SimulateCrashInput = {
            reason: optionalString(p, 'reason'),
          };
          return await metaEngine().simulateCrash(slotId, input);
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      metaPid0Status: async () => {
        try {
          return metaEngine().pid0Status();
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      metaPid0Repair: async (p) => {
        try {
          const slotId = requireString(p, 'slotId');
          const input: Pid0RepairInput = {
            action: optionalString(p, 'action') as Pid0RepairInput['action'],
            reason: optionalString(p, 'reason'),
          };
          return await metaEngine().pid0Repair(slotId, input);
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      metaTrim: async (p) => {
        try {
          const dropRaw = p.dropRange && typeof p.dropRange === 'object' ? (p.dropRange as Record<string, unknown>) : null;
          const input: MetaTrimInput = {
            slotId: requireString(p, 'slotId'),
            keepUntilMessageId: optionalString(p, 'keepUntilMessageId'),
            dropRange:
              dropRaw && typeof dropRaw.fromId === 'string' && typeof dropRaw.toId === 'string'
                ? { fromId: dropRaw.fromId, toId: dropRaw.toId }
                : undefined,
            reason: optionalString(p, 'reason'),
            actor: optionalString(p, 'actor') as MetaTrimInput['actor'],
          };
          return await metaEngine().trimSession(input);
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      metaCompactRange: async (p) => {
        try {
          const input: MetaCompactRangeInput = {
            slotId: requireString(p, 'slotId'),
            fromId: optionalString(p, 'fromId'),
            toId: optionalString(p, 'toId'),
            strategy: optionalString(p, 'strategy') as MetaCompactRangeInput['strategy'],
            instruction: optionalString(p, 'instruction'),
            dryRun: p.dryRun === true,
            actor: optionalString(p, 'actor') as MetaCompactRangeInput['actor'],
          };
          return await metaEngine().compactRange(input);
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      metaForkAt: async (p) => {
        try {
          const input: MetaForkAtInput = {
            slotId: requireString(p, 'slotId'),
            epochId: optionalString(p, 'epochId'),
            messageId: requireString(p, 'messageId'),
            name: optionalString(p, 'name'),
            parentSlotId: optionalString(p, 'parentSlotId'),
            specPatch:
              p.specPatch && typeof p.specPatch === 'object'
                ? (p.specPatch as MetaForkAtInput['specPatch'])
                : undefined,
            compactStrategy: optionalString(p, 'compactStrategy') as MetaForkAtInput['compactStrategy'],
            compactInstructions: optionalString(p, 'compactInstructions'),
            actor: optionalString(p, 'actor') as MetaForkAtInput['actor'],
          };
          return metaEngine().forkAt(input);
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      wordCloud: async (p) => {
        const monitoredWords = Array.isArray(p.monitoredWords)
          ? p.monitoredWords.filter((w): w is string => typeof w === 'string')
          : undefined;
        const limit = optionalNumber(p, 'limit') ?? 50;
        if (Array.isArray(p.texts)) {
          const texts = p.texts.filter((t): t is string => typeof t === 'string');
          return { items: computeWordCloud(texts, { limit, monitoredWords }) };
        }
        const agentFilter = Array.isArray(p.agentFilter)
          ? p.agentFilter.filter((a): a is string => typeof a === 'string')
          : undefined;
        const timeHorizonMs = optionalNumber(p, 'timeHorizonMs');
        const items =
          gateway.services.db?.telemetry.getWordCloud({
            agentFilter,
            timeHorizonMs,
            monitoredWords,
          }) ?? [];
        return { items: items.slice(0, limit) };
      },
    });

    gateway.registerNamespace('agents.sessions', {
      list: async (p) => {
        try {
          const input: ListSessionsInput = {
            query: optionalString(p, 'query'),
            includeArchived: p.includeArchived === true,
            limit: optionalNumber(p, 'limit'),
            cursor: optionalString(p, 'cursor'),
          };
          return metaEngine().listSessions(input);
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      get: async (p) => {
        try {
          const input: GetSessionDetailInput = {
            slotId: optionalString(p, 'slotId'),
            epochId: optionalString(p, 'epochId'),
          };
          return metaEngine().getSessionDetail(input);
        } catch (e) {
          throw mapMetaError(e);
        }
      },
      resume: async (p) => {
        try {
          return metaEngine().resumeSession(requireString(p, 'slotId'));
        } catch (e) {
          throw mapMetaError(e);
        }
      },
    });
  }

  if (gateway.services.pointer) {
    gateway.registerNamespace('pointer', {
      resolve: async (p) => gateway.services.pointer!.resolve(requireString(p, 'uri')),
      register: async (p) =>
        gateway.services.pointer!.register(requireObject<UniPointer>(p, 'pointer')),
      selfHeal: async (p) => gateway.services.pointer!.selfHeal(requireString(p, 'uri')),
    });
  }

  if (gateway.services.kernels) {
    const mapKernelError = (err: unknown): GatewayError => {
      if (err instanceof GatewayError) return err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('DAG 环路冲突')) return GatewayError.conflict(msg);
      if (msg.includes('不存在') || msg.includes('ENOENT')) return GatewayError.notFound(msg);
      if (
        msg.includes('语法错误') ||
        msg.includes('必须为') ||
        msg.includes('不支持') ||
        msg.includes('无效') ||
        msg.includes('安全错误')
      ) {
        return GatewayError.invalidParams(msg);
      }
      return GatewayError.internal(msg);
    };

    const parseCanonicalLevel = (raw: unknown): CanonicalLevel | undefined => {
      if (raw === undefined || raw === null) return undefined;
      if (raw === 'L1' || raw === 'L2' || raw === 'L3') return raw;
      throw GatewayError.invalidParams(`参数 \`level\` 必须为 L1 / L2 / L3 之一，收到: ${String(raw)}`);
    };

    const parseCanonicalLanguage = (raw: unknown): 'ts' | 'js' | undefined => {
      if (raw === undefined || raw === null) return undefined;
      if (raw === 'ts' || raw === 'js') return raw;
      throw GatewayError.invalidParams(`参数 \`language\` 必须为 ts / js 之一，收到: ${String(raw)}`);
    };

    const parseDefaultOrdering = (raw: unknown): 'unordered' | 'ordered' | undefined => {
      if (raw === undefined || raw === null) return undefined;
      if (raw === 'unordered' || raw === 'ordered') return raw;
      throw GatewayError.invalidParams(
        `参数 \`defaultOrdering\` 必须为 unordered / ordered 之一，收到: ${String(raw)}`
      );
    };

    const inferCanonicalKindFromPath = (
      relPath: string
    ): { kind: CanonicalKind; language?: 'ts' | 'js' } | null => {
      const lower = relPath.toLowerCase();
      if (lower.endsWith('.md') || lower.endsWith('.markdown')) return { kind: 'markdown' };
      if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return { kind: 'code', language: 'ts' };
      if (
        lower.endsWith('.js') ||
        lower.endsWith('.mjs') ||
        lower.endsWith('.cjs') ||
        lower.endsWith('.jsx')
      ) {
        return { kind: 'code', language: 'js' };
      }
      if (
        lower.endsWith('.um') ||
        lower.endsWith('.olook') ||
        lower.endsWith('.mmd') ||
        lower.endsWith('.mermaid')
      ) {
        return { kind: 'unimap' };
      }
      return null;
    };

    const runCanonicalize = (
      kernels: EngineKernels,
      p: Record<string, unknown>
    ): { result: CanonicalResult; graph?: CategorizedFileGraph } => {
      const rawKind = optionalString(p, 'kind');
      const level = parseCanonicalLevel(p.level);
      let language = parseCanonicalLanguage(p.language);
      const defaultOrdering = parseDefaultOrdering(p.defaultOrdering);
      const includeDeckScope = p.includeDeckScope === true;
      const relPath = optionalString(p, 'relPath') ?? optionalString(p, 'filePath');

      let content = typeof p.content === 'string' ? p.content : undefined;
      const input = p.input;

      if (content === undefined && input === undefined && relPath) {
        content = kernels.vault.readText(relPath);
      }

      let kind: CanonicalKind | undefined;
      if (rawKind && rawKind !== 'auto') {
        if (
          rawKind !== 'unimap' &&
          rawKind !== 'unicards' &&
          rawKind !== 'quiver' &&
          rawKind !== 'markdown' &&
          rawKind !== 'code'
        ) {
          throw GatewayError.invalidParams(
            `不支持的标准型模态 kind="${rawKind}"，仅支持 unimap / unicards / quiver / markdown / code`
          );
        }
        kind = rawKind;
      }

      if (!kind && relPath) {
        const inferred = inferCanonicalKindFromPath(relPath);
        if (inferred) {
          kind = inferred.kind;
          if (!language && inferred.language) language = inferred.language;
        }
      }
      if (!kind && language) {
        kind = 'code';
      }
      if (!kind && input !== undefined) {
        if (Array.isArray(input)) {
          kind = 'unicards';
        } else if (typeof input === 'object' && input !== null) {
          const obj = input as Record<string, unknown>;
          if (Array.isArray(obj.objects) && Array.isArray(obj.morphisms)) {
            kind = 'quiver';
          } else if (Array.isArray(obj.notes)) {
            kind = 'unicards';
          } else {
            kind = 'unimap';
          }
        }
      }
      if (!kind && typeof content === 'string') {
        const lead = content.trimStart();
        if (lead.startsWith('mindmap') || (lead.startsWith('---') && /\nmindmap\b/.test(lead))) {
          kind = 'unimap';
        } else {
          kind = 'markdown';
        }
      }

      if (!kind) {
        throw GatewayError.invalidParams(
          'pointer.canonicalize 必须提供 `kind` 或可推断类型的 `relPath` / `input` / `content`'
        );
      }

      switch (kind) {
        case 'unimap': {
          const source = input ?? content;
          if (source === undefined) {
            throw GatewayError.invalidParams('unimap 标准型计算需要提供 `input`、`content` 或 `relPath`');
          }
          return {
            result: canonicalizeUnimap(source as MindMapDocument | UmFile | string, {
              defaultOrdering,
            }),
          };
        }
        case 'unicards': {
          const rawNotes = Array.isArray(input)
            ? input
            : input && typeof input === 'object' && Array.isArray((input as { notes?: unknown }).notes)
              ? (input as { notes: unknown[] }).notes
              : Array.isArray(p.notes)
                ? p.notes
                : typeof content === 'string'
                  ? (JSON.parse(content) as unknown)
                  : undefined;
          if (!Array.isArray(rawNotes)) {
            throw GatewayError.invalidParams('unicards 标准型计算需要笔记数组 `input` / `notes`');
          }
          return {
            result: canonicalizeUnicards(rawNotes as CanonicalCardNoteInput[], {
              includeDeckScope,
            }),
          };
        }
        case 'quiver': {
          const rawQuiver =
            input ??
            (typeof content === 'string' ? (JSON.parse(content) as unknown) : undefined);
          if (!rawQuiver || typeof rawQuiver !== 'object') {
            throw GatewayError.invalidParams('quiver 标准型计算需要对象 `input` ({ objects, morphisms })');
          }
          return { result: canonicalizeQuiver(rawQuiver as QuiverInput) };
        }
        case 'markdown': {
          const mdText = typeof content === 'string' ? content : typeof input === 'string' ? input : undefined;
          if (mdText === undefined) {
            throw GatewayError.invalidParams('markdown 标准型计算需要文本 `content` 或 `relPath`');
          }
          const res = canonicalizeMarkdown(mdText);
          return { result: res.canonical, graph: res.graph };
        }
        case 'code': {
          const codeText =
            typeof content === 'string' ? content : typeof input === 'string' ? input : undefined;
          if (codeText === undefined) {
            throw GatewayError.invalidParams('code 标准型计算需要源码 `content` 或 `relPath`');
          }
          const res = canonicalizeCode(codeText, {
            language: language ?? 'ts',
            level: level ?? 'L3',
          });
          return { result: res.canonical, graph: res.graph };
        }
      }
    };

    gateway.registerMethod('vault', 'syncPointers', async (p) => {
      const kernels = gateway.services.kernels!;
      const opts: SyncVaultOptions = {};
      if (p.ignore !== undefined) opts.ignore = stringArrayParam(p, 'ignore');
      if (p.replaceDefaultIgnore === true) opts.replaceDefaultIgnore = true;
      try {
        return kernels.vault.syncVaultToPointers(opts);
      } catch (e) {
        throw mapKernelError(e);
      }
    });

    gateway.registerMethod('vault', 'categorizeFile', async (p) => {
      const kernels = gateway.services.kernels!;
      const relPath =
        optionalString(p, 'relPath') ??
        optionalString(p, 'filePath') ??
        optionalString(p, 'path');
      if (!relPath) {
        throw GatewayError.invalidParams('参数 `relPath` 必须为非空字符串');
      }
      const level = parseCanonicalLevel(p.level);
      const defaultOrdering = parseDefaultOrdering(p.defaultOrdering);
      try {
        return materializeCategorizedFile(kernels.vault, kernels.pointer, relPath, {
          level,
          defaultOrdering,
          syncIfMissing: p.syncIfMissing !== false,
        });
      } catch (e) {
        throw mapKernelError(e);
      }
    });

    gateway.registerMethod('pointer', 'createAtom', async (p) => {
      const kernels = gateway.services.kernels!;
      const input: CreateAtomInput = {
        kind: requireString(p, 'kind'),
        label: typeof p.label === 'string' ? p.label : '',
        props: requireObjectOrNull(p, 'props'),
        contentHash:
          p.contentHash === null
            ? null
            : optionalString(p, 'contentHash'),
        canonicalHash:
          p.canonicalHash === null
            ? null
            : optionalString(p, 'canonicalHash'),
        alias: optionalString(p, 'alias'),
        aliases: p.aliases === undefined ? undefined : stringArrayParam(p, 'aliases'),
      };
      try {
        return kernels.pointer.createAtom(input);
      } catch (e) {
        throw mapKernelError(e);
      }
    });

    gateway.registerMethod('pointer', 'resolvePointer', async (p) => {
      const kernels = gateway.services.kernels!;
      const idOrAlias = requireString(p, 'idOrAlias');
      return kernels.pointer.resolve(idOrAlias);
    });

    // UniPapers only needs pointer identities. Keep the query literal and never
    // expose node properties, contents, or a caller-provided SQL expression.
    gateway.registerMethod('pointer', 'search', async (p) => {
      const query = requireString(p, 'query').trim();
      const kind = optionalString(p, 'kind') ?? null;
      const limit = optionalNumber(p, 'limit') ?? 20;
      if (!query || query.length > 512 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw GatewayError.invalidParams('Expected a query of 1–512 characters and a limit of 1–100');
      }
      const matches = gateway.services.kernels!.db.sqlQuery(
        `SELECT id, kind, label FROM nodes
         WHERE (? IS NULL OR kind = ?) AND (id = ? OR instr(lower(label), lower(?)) > 0)
         ORDER BY label, id LIMIT ?`,
        [kind, kind, query, query, limit]
      );
      return { matches };
    });

    gateway.registerMethod('pointer', 'compose', async (p) => {
      const kernels = gateway.services.kernels!;
      if (!Array.isArray(p.members)) {
        throw GatewayError.invalidParams('参数 `members` 必须为数组');
      }
      const input: ComposeInput = {
        existingId: optionalString(p, 'existingId'),
        kind: requireString(p, 'kind'),
        label: typeof p.label === 'string' ? p.label : '',
        members: p.members as ComposeInput['members'],
        internalEdges: Array.isArray(p.internalEdges)
          ? (p.internalEdges as ComposeInput['internalEdges'])
          : undefined,
        props: requireObjectOrNull(p, 'props'),
        contentHash: p.contentHash === null ? null : optionalString(p, 'contentHash'),
        canonicalHash: p.canonicalHash === null ? null : optionalString(p, 'canonicalHash'),
        alias: optionalString(p, 'alias'),
        aliases: p.aliases === undefined ? undefined : stringArrayParam(p, 'aliases'),
        replaceMembers: p.replaceMembers === true,
      };
      try {
        return kernels.pointer.compose(input);
      } catch (e) {
        throw mapKernelError(e);
      }
    });

    gateway.registerMethod('pointer', 'decompose', async (p) => {
      const kernels = gateway.services.kernels!;
      const idOrAlias = requireString(p, 'idOrAlias');
      const depth =
        p.depth === 'full'
          ? 'full'
          : optionalNumber(p, 'depth');
      try {
        return kernels.pointer.decompose(idOrAlias, { depth });
      } catch (e) {
        throw mapKernelError(e);
      }
    });

    gateway.registerMethod('pointer', 'whereUsed', async (p) => {
      const kernels = gateway.services.kernels!;
      return kernels.pointer.whereUsed(requireString(p, 'idOrAlias'));
    });

    gateway.registerMethod('pointer', 'ancestors', async (p) => {
      const kernels = gateway.services.kernels!;
      return kernels.pointer.ancestors(
        requireString(p, 'idOrAlias'),
        optionalNumber(p, 'maxDepth')
      );
    });

    gateway.registerMethod('pointer', 'link', async (p) => {
      const kernels = gateway.services.kernels!;
      try {
        return kernels.pointer.link(
          requireString(p, 'src'),
          requireString(p, 'dst'),
          requireString(p, 'relType'),
          requireObjectOrNull(p, 'props') ?? {},
          {
            orderIndex: optionalNumber(p, 'orderIndex'),
            scopePointerId: optionalString(p, 'scopePointerId'),
          }
        );
      } catch (e) {
        throw mapKernelError(e);
      }
    });

    gateway.registerMethod('pointer', 'cypher', async (p) => {
      const kernels = gateway.services.kernels!;
      const query = requireString(p, 'query');
      const params = requireObjectOrNull(p, 'params') ?? {};
      try {
        return kernels.pointer.queryCypher(query, params);
      } catch (e) {
        throw mapKernelError(e);
      }
    });

    gateway.registerMethod('pointer', 'sql', async (p) => {
      const kernels = gateway.services.kernels!;
      const sql = requireString(p, 'sql');
      const params = p.params as SqlParams | undefined;
      try {
        return kernels.pointer.querySql(sql, params);
      } catch (e) {
        throw mapKernelError(e);
      }
    });

    gateway.registerMethod('pointer', 'canonicalize', async (p) => {
      const kernels = gateway.services.kernels!;
      try {
        const { result, graph } = runCanonicalize(kernels, p);
        if (p.includeGraph === true && graph) {
          return { ...result, graph };
        }
        return result;
      } catch (e) {
        throw mapKernelError(e);
      }
    });

    gateway.registerMethod('pointer', 'compareCanonical', async (p) => {
      const kernels = gateway.services.kernels!;
      if (p.a === undefined || p.b === undefined) {
        throw GatewayError.invalidParams('pointer.compareCanonical 必须提供 `a` 与 `b`');
      }
      const sharedOpts = {
        kind: optionalString(p, 'kind'),
        level: p.level,
        language: p.language,
        defaultOrdering: p.defaultOrdering,
        includeDeckScope: p.includeDeckScope,
      };
      const evalOperand = (
        raw: unknown,
        sideLabel: 'a' | 'b'
      ): { hash: string; result?: CanonicalResult } => {
        if (typeof raw === 'string') {
          if (/^[0-9a-f]{64}$/i.test(raw)) {
            return { hash: raw.toLowerCase() };
          }
          if (kernels.vault.exists(raw)) {
            const { result } = runCanonicalize(kernels, { ...sharedOpts, relPath: raw });
            return { hash: result.canonicalHash, result };
          }
          if (sharedOpts.kind) {
            const { result } = runCanonicalize(kernels, { ...sharedOpts, content: raw });
            return { hash: result.canonicalHash, result };
          }
          throw GatewayError.invalidParams(
            `参数 \`${sideLabel}\` 既不是 64 位 SHA-256 哈希，也不是 Vault 中存在的文件 (${raw})`
          );
        }
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          const obj = raw as Record<string, unknown>;
          if (typeof obj.canonicalHash === 'string' && /^[0-9a-f]{64}$/i.test(obj.canonicalHash)) {
            return {
              hash: obj.canonicalHash.toLowerCase(),
              result: obj as unknown as CanonicalResult,
            };
          }
          const { result } = runCanonicalize(kernels, { ...sharedOpts, ...obj });
          return { hash: result.canonicalHash, result };
        }
        if (Array.isArray(raw)) {
          const { result } = runCanonicalize(kernels, { ...sharedOpts, input: raw });
          return { hash: result.canonicalHash, result };
        }
        throw GatewayError.invalidParams(`参数 \`${sideLabel}\` 类型无效`);
      };

      try {
        const opA = evalOperand(p.a, 'a');
        const opB = evalOperand(p.b, 'b');
        return {
          ...compareCanonical(opA.hash, opB.hash),
          ...(opA.result ? { resultA: opA.result } : {}),
          ...(opB.result ? { resultB: opB.result } : {}),
        };
      } catch (e) {
        throw mapKernelError(e);
      }
    });

    gateway.registerMethod('pointer', 'findEquivalent', async (p) => {
      const kernels = gateway.services.kernels!;
      try {
        let targetHash = optionalString(p, 'canonicalHash');
        if (!targetHash) {
          const idOrAlias = optionalString(p, 'idOrAlias');
          if (idOrAlias) {
            const node = kernels.pointer.resolve(idOrAlias);
            if (!node) {
              throw GatewayError.notFound(`Pointer 不存在 (${idOrAlias})`);
            }
            if (!node.canonicalHash) {
              throw GatewayError.invalidParams(
                `Pointer (${idOrAlias}) 尚未写入 canonicalHash，请先执行 vault.categorizeFile 或 setCanonicalHash`
              );
            }
            targetHash = node.canonicalHash;
          } else {
            const { result } = runCanonicalize(kernels, p);
            targetHash = result.canonicalHash;
          }
        }
        const nodeKind = optionalString(p, 'nodeKind');
        const matches = kernels.pointer.findByCanonicalHash(
          targetHash,
          nodeKind ? { kind: nodeKind } : undefined
        );
        return {
          canonicalHash: targetHash,
          matches,
          count: matches.length,
        };
      } catch (e) {
        throw mapKernelError(e);
      }
    });

    gateway.registerMethod('pointer', 'listProjections', async (p) => {
      const kernels = gateway.services.kernels!;
      const idOrAlias = requireString(p, 'idOrAlias');
      try {
        return listAvailableProjections(kernels.pointer, idOrAlias);
      } catch (e) {
        throw mapKernelError(e);
      }
    });

    gateway.registerMethod('pointer', 'project', async (p) => {
      const kernels = gateway.services.kernels!;
      const idOrAlias = requireString(p, 'idOrAlias');
      const rawProjection = optionalString(p, 'projection');
      if (
        rawProjection !== undefined &&
        !ALL_POLYMORPHIC_PROJECTIONS.includes(rawProjection as PolymorphicProjection)
      ) {
        throw GatewayError.invalidParams(
          `无效的多态投影模态 "${rawProjection}"，仅支持 ${ALL_POLYMORPHIC_PROJECTIONS.join(' / ')}`
        );
      }
      const params = requireObjectOrNull(p, 'params') ?? {};
      try {
        return projectPointer(
          kernels.pointer,
          idOrAlias,
          rawProjection as PolymorphicProjection | undefined,
          params,
          { vault: kernels.vault }
        );
      } catch (e) {
        throw mapKernelError(e);
      }
    });
  }

  if (gateway.services.product) {
    const mapProductError = (err: unknown): GatewayError => {
      if (err instanceof GatewayError) return err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('不存在') || msg.includes('ENOENT') || msg.includes('not found')) {
        return GatewayError.notFound(msg);
      }
      if (
        msg.includes('安全错误') ||
        msg.includes('越界') ||
        msg.includes('不允许') ||
        msg.includes('无效') ||
        msg.includes('必须') ||
        msg.includes('不支持') ||
        msg.includes('不是常规文件') ||
        msg.includes('不能为空')
      ) {
        return GatewayError.invalidParams(msg);
      }
      return GatewayError.internal(msg);
    };

    gateway.registerNamespace('product', {
      info: async () => gateway.services.product!.info(),
      list: async (p) => {
        try {
          return gateway.services.product!.list(optionalString(p, 'relDir') ?? '');
        } catch (e) {
          throw mapProductError(e);
        }
      },
      read: async (p) => {
        try {
          return gateway.services.product!.readText(requireString(p, 'relPath'));
        } catch (e) {
          throw mapProductError(e);
        }
      },
      bake: async (p) => {
        const kernels = gateway.services.kernels;
        if (!kernels) {
          throw GatewayError.internal('product.bake 需要可用的 kernels 服务');
        }
        const targetType = requireString(p, 'targetType') as ProductBakeInput['targetType'];
        if (
          targetType !== 'pointer' &&
          targetType !== 'unimap_file' &&
          targetType !== 'unimap_doc' &&
          targetType !== 'workspace_file'
        ) {
          throw GatewayError.invalidParams(
            `不支持的 targetType "${targetType}"，仅支持 pointer / unimap_file / unimap_doc / workspace_file`
          );
        }
        const rawProjection = optionalString(p, 'projection');
        if (
          rawProjection !== undefined &&
          !ALL_POLYMORPHIC_PROJECTIONS.includes(rawProjection as PolymorphicProjection)
        ) {
          throw GatewayError.invalidParams(
            `无效的多态投影模态 "${rawProjection}"，仅支持 ${ALL_POLYMORPHIC_PROJECTIONS.join(' / ')}`
          );
        }
        const rawFormat = optionalString(p, 'format') as ProductBakeFormat | undefined;
        if (
          rawFormat !== undefined &&
          !['markdown', 'mermaid', 'json', 'html'].includes(rawFormat)
        ) {
          throw GatewayError.invalidParams(
            `无效的导出格式 "${rawFormat}"，仅支持 markdown / mermaid / json / html`
          );
        }
        const input: ProductBakeInput = {
          targetType,
          target: optionalString(p, 'target'),
          idOrAlias: optionalString(p, 'idOrAlias'),
          file: optionalString(p, 'file'),
          document: requireObjectOrNull(p, 'document') as ProductBakeInput['document'],
          projection: rawProjection as PolymorphicProjection | undefined,
          params: requireObjectOrNull(p, 'params'),
          format: rawFormat,
          outRelPath: optionalString(p, 'outRelPath'),
          writeManifest: p.writeManifest === true,
          strict: p.strict === true,
          refreshBindings: p.refreshBindings === true,
          stripUniditMarkers:
            p.stripUniditMarkers === undefined ? undefined : p.stripUniditMarkers === true,
        };
        try {
          return await gateway.services.product!.bake(input, {
            kernels,
            vault: gateway.services.vault,
            unidit: gateway.services.unidit,
          });
        } catch (e) {
          throw mapProductError(e);
        }
      },
    });
  }

  if (gateway.services.cache) {
    gateway.registerNamespace('cache', {
      get: async (p) => gateway.services.cache!.get(requireString(p, 'key')),
      set: async (p) =>
        gateway.services.cache!.set(requireString(p, 'key'), p.value, optionalNumber(p, 'ttlMs')),
      getStats: async () => gateway.services.cache!.getStats(),
      invalidate: async (p) => ({
        removed: gateway.services.cache!.invalidate({
          key: optionalString(p, 'key'),
          prefix: optionalString(p, 'prefix'),
          all: p.all === true,
        }),
      }),
    });
  }

  if (gateway.services.ptc) {
    gateway.registerNamespace('ptc', {
      execute: async (p): Promise<PtcSliceExecutionResult> => {
        const runner = gateway.services.ptc!;
        const language = requireString(p, 'language') as PtcLanguage;
        const code = requireString(p, 'code');
        const rawTimeout = optionalNumber(p, 'timeoutMs');
        validatePtcLanguageAndCode(language, code, rawTimeout);
        if (p.blocking === false) {
          throw GatewayError.invalidParams(
            'ptc.execute 网关入口仅允许同步阻塞执行（blocking 不能为 false）'
          );
        }
        const sessionId = optionalString(p, 'sessionId');
        const agentName = optionalString(p, 'agentName');
        const slotId = optionalString(p, 'slotId');
        const epochId = optionalString(p, 'epochId');
        const timeoutMs = rawTimeout ?? PTC_DEFAULT_TIMEOUT_MS;
        const result = await runner.runSlice({
          language,
          code,
          stateful: p.stateful === true,
          batch: p.batch === true,
          blocking: true,
          sessionId,
          timeoutMs,
        });

        try {
          gateway.services.lab?.store.recordTrace({
            source: 'ptc',
            toolName: 'ptc.execute',
            agentName,
            slotId,
            epochId,
            sessionId: result.sessionId,
            language,
            codeOrArgs: code,
            ok: result.ok,
            durationMs: result.durationMs,
            outputPreview: result.output,
            error: result.error,
            richOutputs: result.richOutputs,
            metadata: {
              kernelKind: result.kernelKind,
              executionCount: result.executionCount,
              variablesCount: result.variablesCount,
            },
          });
        } catch {
          // trace recording never blocks ptc.execute
        }

        return result;
      },
      health: async (): Promise<PtcHealthResult> => {
        const runner = gateway.services.ptc!;
        const pyCommand = resolvePtcPythonPath() ?? 'python3';
        const [python, bash, runnerHealth] = await Promise.all([
          probeRuntimeCommand(pyCommand, ['--version']),
          probeRuntimeCommand('bash', ['--version']),
          runner.health(),
        ]);
        const node: PtcRuntimeStatus = {
          available: true,
          command: 'node',
          version: process.version,
        };
        return {
          ok: node.available || python.available || bash.available,
          runtimes: { node, python, bash },
          activeSessionIds: runnerHealth.activeSessionIds,
          defaultTimeoutMs: PTC_DEFAULT_TIMEOUT_MS,
          maxTimeoutMs: PTC_MAX_TIMEOUT_MS,
          ipython: runnerHealth.ipython,
          backendMode: runnerHealth.backendMode,
          sessions: runnerHealth.sessions,
        };
      },
      listSessions: async () => {
        const runner = gateway.services.ptc!;
        const sessions = runner.listSessions();
        return {
          sessions,
          activeSessionIds: sessions.map((s) => s.sessionId),
        };
      },
      inspectVars: async (p) => {
        const runner = gateway.services.ptc!;
        const sessionId = optionalString(p, 'sessionId') ?? 'default';
        const variables = await runner.inspectVars(sessionId);
        return { sessionId, variables };
      },
      resetSession: async (p) => {
        const runner = gateway.services.ptc!;
        const sessionId = optionalString(p, 'sessionId') ?? 'default';
        return await runner.resetSession(sessionId);
      },
      closeSession: async (p) => {
        const runner = gateway.services.ptc!;
        const sessionId = optionalString(p, 'sessionId') ?? 'default';
        return await runner.closeSession(sessionId);
      },
    });
  }

  // Attach automatic observability hooks for Agents, SessionMeta, and LabStore WS broadcast
  if (gateway.services.lab) {
    mountLabNamespace(gateway);
  }

  if (gateway.services.quote) {
    const mapQuoteError = (err: unknown): GatewayError => {
      if (err instanceof GatewayError) return err;
      if (err instanceof WebKernelError) {
        if (err.code === 'POLICY_BLOCKED') return new GatewayError('FORBIDDEN', err.message);
        if (err.code === 'INVALID_URL') return GatewayError.invalidParams(err.message);
        if (err.code === 'TIMEOUT') return new GatewayError('TIMEOUT', err.message);
        if (err.code === 'HTTP_ERROR' && err.status === 404) return GatewayError.notFound(err.message);
        return GatewayError.internal(err.message);
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('不存在') || msg.includes('未在 arXiv 找到')) return GatewayError.notFound(msg);
      if (
        msg.includes('必须为') ||
        msg.includes('必须提供') ||
        msg.includes('无效') ||
        msg.includes('不支持') ||
        msg.includes('安全错误') ||
        msg.includes('越界')
      ) {
        return GatewayError.invalidParams(msg);
      }
      return GatewayError.internal(msg);
    };

    gateway.registerNamespace('quote', {
      resolveDoi: async (p) => {
        const doi = requireString(p, 'doi');
        try {
          return await gateway.services.quote!.resolveDoi(doi);
        } catch (e) {
          throw mapQuoteError(e);
        }
      },
      resolveArxiv: async (p) => {
        const arxivId = requireString(p, 'arxivId');
        try {
          return await gateway.services.quote!.resolveArxiv(arxivId);
        } catch (e) {
          throw mapQuoteError(e);
        }
      },
      formatCitation: async (p) => {
        const styleRaw = requireString(p, 'style');
        if (!isQuoteCitationStyle(styleRaw)) {
          throw GatewayError.invalidParams(
            `不支持的引用格式 "${styleRaw}"，仅支持 bibtex / apa / ieee / mla / chicago / gbt7714`
          );
        }
        const paperObj = requireObjectOrNull(p, 'paper') as QuotePaperInput | undefined;
        const paperIdOrAlias = optionalString(p, 'paperIdOrAlias');
        if (!paperObj && !paperIdOrAlias) {
          throw GatewayError.invalidParams('必须提供 `paper` 或 `paperIdOrAlias` 之一');
        }
        try {
          return gateway.services.quote!.formatCitation(
            paperObj ?? paperIdOrAlias!,
            styleRaw as QuoteCitationStyle
          );
        } catch (e) {
          throw mapQuoteError(e);
        }
      },
      upsertPaper: async (p) => {
        const paperObj =
          (requireObjectOrNull(p, 'paper') as QuotePaperInput | undefined) ??
          (typeof p.title === 'string' ? (p as unknown as QuotePaperInput) : undefined);
        if (!paperObj) {
          throw GatewayError.invalidParams('参数 `paper` 必须为论文对象');
        }
        try {
          return gateway.services.quote!.upsertPaper(paperObj);
        } catch (e) {
          throw mapQuoteError(e);
        }
      },
      createExcerpt: async (p) => {
        const quoteText = requireString(p, 'quoteText');
        const paperObj = requireObjectOrNull(p, 'paper') as QuotePaperInput | undefined;
        const paperIdOrAlias = optionalString(p, 'paperIdOrAlias');
        if (!paperObj && !paperIdOrAlias) {
          throw GatewayError.invalidParams('必须提供 `paper` 或 `paperIdOrAlias` 之一');
        }
        const page =
          typeof p.page === 'number' || typeof p.page === 'string'
            ? p.page
            : p.page === undefined || p.page === null
              ? undefined
              : (() => {
                  throw GatewayError.invalidParams('参数 `page` 必须为字符串或数字');
                })();
        const input: CreateExcerptInput = {
          paper: paperObj,
          paperIdOrAlias,
          quoteText,
          note: optionalString(p, 'note'),
          page,
          color: optionalString(p, 'color'),
          tags: p.tags === undefined ? undefined : stringArrayParam(p, 'tags'),
          alias: optionalString(p, 'alias'),
          aliases: p.aliases === undefined ? undefined : stringArrayParam(p, 'aliases'),
          locator: optionalString(p, 'locator'),
          extra: requireObjectOrNull(p, 'extra'),
        };
        try {
          return gateway.services.quote!.createExcerpt(input);
        } catch (e) {
          throw mapQuoteError(e);
        }
      },
      getPaper: async (p) => {
        const idOrAlias = requireString(p, 'idOrAlias');
        try {
          return gateway.services.quote!.getPaper(idOrAlias);
        } catch (e) {
          throw mapQuoteError(e);
        }
      },
      listExcerpts: async (p) => {
        const opts: ListExcerptsOptions = {
          paperIdOrAlias: optionalString(p, 'paperIdOrAlias'),
          query: optionalString(p, 'query'),
          limit: optionalNumber(p, 'limit'),
        };
        try {
          return gateway.services.quote!.listExcerpts(opts);
        } catch (e) {
          throw mapQuoteError(e);
        }
      },
      exportBibtex: async (p) => {
        const opts: ExportBibtexOptions = {
          paperIds: p.paperIds === undefined ? undefined : stringArrayParam(p, 'paperIds'),
          targetVaultPath: optionalString(p, 'targetVaultPath'),
        };
        try {
          return gateway.services.quote!.exportBibtex(opts);
        } catch (e) {
          throw mapQuoteError(e);
        }
      },
      health: async () => gateway.services.quote!.health(),
    });
  }

  if (gateway.services.office) {
    mountOfficeNamespace(gateway);
  }

  if (gateway.services.unidit) {
    const offUnidit = gateway.services.unidit.onEvent((ev) => {
      gateway.emitGatewayEvent(ev as unknown as Record<string, unknown>);
    });
    gateway.onDispose(offUnidit);

    const mapUniditError = (err: unknown): GatewayError => {
      if (err instanceof GatewayError) return err;
      if (err instanceof TypedFeatureError) {
        const code = err.code === 'INVALID_FEATURE' ? 'INVALID_PARAMS' : 'FORBIDDEN';
        return new GatewayError(code, err.message, { typedFeatureCode: err.code });
      }
      if (err instanceof UniditPushBackConflict) return GatewayError.conflict(err.message);
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('不存在') || msg.includes('未找到') || msg.includes('ENOENT')) {
        return GatewayError.notFound(msg);
      }
      if (
        msg.includes('必须') ||
        msg.includes('不能为空') ||
        msg.includes('仅允许') ||
        msg.includes('不可逆') ||
        msg.includes('无效') ||
        msg.includes('安全错误') ||
        msg.includes('越界') ||
        msg.includes('detached') ||
        msg.includes('保留') ||
        msg.includes('重复') ||
        msg.includes('不能删除')
      ) {
        return GatewayError.invalidParams(msg);
      }
      return GatewayError.internal(msg);
    };

    gateway.registerNamespace('unidit', {
      extract: async (p) => {
        const targetSyntax = optionalString(p, 'targetSyntax') as UniditTargetSyntax | undefined;
        if (
          targetSyntax !== undefined &&
          !ALL_UNIDIT_TARGET_SYNTAXES.includes(targetSyntax)
        ) {
          throw GatewayError.invalidParams(
            `无效的 targetSyntax "${targetSyntax}"，仅支持 ${ALL_UNIDIT_TARGET_SYNTAXES.join(' / ')}`
          );
        }
        const level = optionalString(p, 'level') as 'L1' | 'L2' | 'L3' | undefined;
        if (level !== undefined && !['L1', 'L2', 'L3'].includes(level)) {
          throw GatewayError.invalidParams(`无效的 level "${level}"，仅支持 L1 / L2 / L3`);
        }
        const input: UniditExtractInput = {
          pointerId: optionalString(p, 'pointerId'),
          idOrAlias: optionalString(p, 'idOrAlias'),
          vaultRelPath: optionalString(p, 'vaultRelPath'),
          symbol: optionalString(p, 'symbol'),
          heading: optionalString(p, 'heading'),
          nodeId: optionalString(p, 'nodeId'),
          startLine: optionalNumber(p, 'startLine'),
          endLine: optionalNumber(p, 'endLine'),
          targetSyntax,
          projection: optionalString(p, 'projection'),
          params: requireObjectOrNull(p, 'params'),
          level,
        };
        try {
          return gateway.services.unidit!.extract(input);
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      bind: async (p) => {
        const dstRelPath = requireString(p, 'dstRelPath');
        const dstSyntax = optionalString(p, 'dstSyntax') as UniditTargetSyntax | undefined;
        if (
          dstSyntax !== undefined &&
          !ALL_UNIDIT_TARGET_SYNTAXES.includes(dstSyntax)
        ) {
          throw GatewayError.invalidParams(
            `无效的 dstSyntax "${dstSyntax}"，仅支持 ${ALL_UNIDIT_TARGET_SYNTAXES.join(' / ')}`
          );
        }
        const anchorMode = optionalString(p, 'anchorMode') as UniditAnchorMode | undefined;
        if (
          anchorMode !== undefined &&
          anchorMode !== 'semantic' &&
          anchorMode !== 'slot'
        ) {
          throw GatewayError.invalidParams(`无效的 anchorMode "${anchorMode}"，仅支持 semantic / slot`);
        }
        const policy = optionalString(p, 'policy') as UniditBindingPolicy | undefined;
        if (
          policy !== undefined &&
          !ALL_UNIDIT_BINDING_POLICIES.includes(policy)
        ) {
          throw GatewayError.invalidParams(
            `无效的 policy "${policy}"，仅支持 ${ALL_UNIDIT_BINDING_POLICIES.join(' / ')}`
          );
        }
        const input: UniditBindInput = {
          srcPointerId: optionalString(p, 'srcPointerId'),
          srcIdOrAlias: optionalString(p, 'srcIdOrAlias'),
          srcVaultRelPath: optionalString(p, 'srcVaultRelPath'),
          symbol: optionalString(p, 'symbol'),
          heading: optionalString(p, 'heading'),
          nodeId: optionalString(p, 'nodeId'),
          startLine: optionalNumber(p, 'startLine'),
          endLine: optionalNumber(p, 'endLine'),
          dstRelPath,
          dstSyntax,
          anchorMode,
          anchorSpec: requireObjectOrNull(p, 'anchorSpec') as UniditBindInput['anchorSpec'],
          projection: optionalString(p, 'projection'),
          projectionParams: requireObjectOrNull(p, 'projectionParams'),
          policy,
          slotId: optionalString(p, 'slotId'),
          applyToFile: p.applyToFile === undefined ? undefined : p.applyToFile === true,
          level: optionalString(p, 'level') as 'L1' | 'L2' | 'L3' | undefined,
        };
        try {
          return gateway.services.unidit!.bind(input);
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      listBindings: async (p) => {
        const status = optionalString(p, 'status') as UniditBindingStatus | undefined;
        if (status !== undefined && !ALL_UNIDIT_BINDING_STATUSES.includes(status)) {
          throw GatewayError.invalidParams(`无效的 status "${status}"`);
        }
        const policy = optionalString(p, 'policy') as UniditBindingPolicy | undefined;
        if (policy !== undefined && !ALL_UNIDIT_BINDING_POLICIES.includes(policy)) {
          throw GatewayError.invalidParams(`无效的 policy "${policy}"`);
        }
        const filter: UniditListBindingsFilter = {
          dstFilePointerId: optionalString(p, 'dstFilePointerId'),
          dstRelPath: optionalString(p, 'dstRelPath'),
          srcPointerId: optionalString(p, 'srcPointerId'),
          status,
          policy,
          includeDetached:
            p.includeDetached === undefined ? undefined : p.includeDetached === true,
        };
        try {
          return gateway.services.unidit!.listBindings(filter);
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      checkStale: async (p) => {
        const input: UniditCheckStaleInput = {
          bindingId: optionalString(p, 'bindingId'),
          dstRelPath: optionalString(p, 'dstRelPath'),
          dstFilePointerId: optionalString(p, 'dstFilePointerId'),
          srcPointerId: optionalString(p, 'srcPointerId'),
        };
        try {
          return gateway.services.unidit!.checkStale(input);
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      sync: async (p) => {
        const input: UniditSyncInput = {
          bindingId: optionalString(p, 'bindingId'),
          dstRelPath: optionalString(p, 'dstRelPath'),
          dstFilePointerId: optionalString(p, 'dstFilePointerId'),
          dryRun: p.dryRun === true,
          force: p.force === true,
        };
        try {
          return gateway.services.unidit!.sync(input);
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      pushBack: async (p) => {
        const input: UniditPushBackInput = {
          bindingId: requireString(p, 'bindingId'),
          editedFragment: optionalString(p, 'editedFragment'),
          dryRun: p.dryRun === true,
        };
        try {
          return gateway.services.unidit!.pushBack(input);
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      detach: async (p) => {
        const input: UniditDetachInput = {
          bindingId: requireString(p, 'bindingId'),
          stripSlotMarkers:
            p.stripSlotMarkers === undefined ? undefined : p.stripSlotMarkers === true,
        };
        try {
          return gateway.services.unidit!.detach(input);
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      exportSidecar: async (p) => {
        const input: UniditExportSidecarInput = {
          dstRelPath: optionalString(p, 'dstRelPath'),
          dstFilePointerId: optionalString(p, 'dstFilePointerId'),
          includeDetached:
            p.includeDetached === undefined ? undefined : p.includeDetached === true,
        };
        try {
          return gateway.services.unidit!.exportSidecar(input);
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      listClusters: async () => {
        try {
          return gateway.services.unidit!.listClusters();
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      propagateUnimap: async (p) => {
        const input: UniditPropagateUnimapInput = {
          file: optionalString(p, 'file'),
          docId: optionalString(p, 'docId'),
          authorNodeId: optionalString(p, 'authorNodeId'),
          dryRun: p.dryRun === true,
        };
        try {
          return gateway.services.unidit!.propagateUnimap(input);
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      updatePolicy: async (p) => {
        const policy = requireString(p, 'policy') as UniditBindingPolicy;
        if (!ALL_UNIDIT_BINDING_POLICIES.includes(policy)) {
          throw GatewayError.invalidParams(
            `无效的 policy "${policy}"，仅支持 ${ALL_UNIDIT_BINDING_POLICIES.join(' / ')}`
          );
        }
        const input: UniditUpdatePolicyInput = {
          bindingId: requireString(p, 'bindingId'),
          policy,
        };
        try {
          return gateway.services.unidit!.updatePolicy(input);
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      listShelf: async (p) => {
        const tier = optionalString(p, 'tier') as UniditShelfTier | 'all' | undefined;
        if (tier !== undefined && tier !== 'current' && tier !== 'pinned' && tier !== 'all') {
          throw GatewayError.invalidParams(
            `无效的 tier "${tier}"，仅支持 current / pinned / all`
          );
        }
        try {
          return gateway.services.unidit!.listShelf({ tier });
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      stageShelf: async (p) => {
        const tier = optionalString(p, 'tier') as UniditShelfTier | undefined;
        if (tier !== undefined && tier !== 'current' && tier !== 'pinned') {
          throw GatewayError.invalidParams(
            `无效的 tier "${tier}"，仅支持 current / pinned`
          );
        }
        const scope = optionalString(p, 'scope') as 'node' | 'tree' | undefined;
        if (scope !== undefined && scope !== 'node' && scope !== 'tree') {
          throw GatewayError.invalidParams(
            `无效的 scope "${scope}"，仅支持 node / tree`
          );
        }
        const nullableStr = (key: string): string | null | undefined => {
          const v = p[key];
          if (v === undefined) return undefined;
          if (v === null) return null;
          if (typeof v !== 'string') {
            throw GatewayError.invalidParams(`参数 \`${key}\` 必须为字符串或 null`);
          }
          return v;
        };
        let nodeCount: number | null | undefined;
        if (p.nodeCount !== undefined) {
          if (p.nodeCount === null) {
            nodeCount = null;
          } else {
            nodeCount = optionalNumber(p, 'nodeCount');
          }
        }
        const labelVal = p.label;
        if (labelVal !== undefined && typeof labelVal !== 'string') {
          throw GatewayError.invalidParams('参数 `label` 必须为字符串');
        }
        const input: UniditStageShelfInput = {
          tier,
          kind: requireString(p, 'kind'),
          label: typeof labelVal === 'string' ? labelVal : '',
          pointerId: nullableStr('pointerId'),
          docId: nullableStr('docId'),
          docName: nullableStr('docName'),
          nodeId: nullableStr('nodeId'),
          relPath: nullableStr('relPath'),
          scope,
          nodeCount,
          previewText: optionalString(p, 'previewText'),
          meta: requireObjectOrNull(p, 'meta'),
        };
        try {
          return gateway.services.unidit!.stageShelf(input);
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      pinShelf: async (p) => {
        if (p.pinned !== undefined && typeof p.pinned !== 'boolean') {
          throw GatewayError.invalidParams('参数 `pinned` 必须为布尔值');
        }
        const input: UniditPinShelfInput = {
          id: requireString(p, 'id'),
          pinned: p.pinned === undefined ? undefined : p.pinned,
        };
        try {
          return gateway.services.unidit!.pinShelf(input);
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      removeShelf: async (p) => {
        const input: UniditRemoveShelfInput = {
          id: requireString(p, 'id'),
        };
        try {
          return gateway.services.unidit!.removeShelf(input);
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      clearShelf: async (p) => {
        const tier = optionalString(p, 'tier') as UniditShelfTier | 'all' | undefined;
        if (tier !== undefined && tier !== 'current' && tier !== 'pinned' && tier !== 'all') {
          throw GatewayError.invalidParams(
            `无效的 tier "${tier}"，仅支持 current / pinned / all`
          );
        }
        try {
          return gateway.services.unidit!.clearShelf({ tier });
        } catch (e) {
          throw mapUniditError(e);
        }
      },
    });

    gateway.registerNamespace('unidit.types', {
      list: async (p) => {
        const query = optionalString(p, 'query');
        try {
          return gateway.services.unidit!.listTypes({ query });
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      get: async (p) => {
        const id = requireString(p, 'id');
        try {
          return gateway.services.unidit!.getType({ id });
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      upsert: async (p) => {
        const rawType = p.type;
        if (!rawType || typeof rawType !== 'object' || Array.isArray(rawType)) {
          throw GatewayError.invalidParams('参数 `type` 必须为对象');
        }
        try {
          return gateway.services.unidit!.upsertType({
            type: rawType as UnionTypeUpsertInput,
          });
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      delete: async (p) => {
        const id = requireString(p, 'id');
        try {
          return gateway.services.unidit!.deleteType({ id });
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      resetBuiltins: async () => {
        try {
          return gateway.services.unidit!.resetBuiltinTypes();
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      project: async (p) => {
        const typeId = requireString(p, 'typeId');
        const target = requireString(p, 'target');
        if (target !== 'uat' && target !== 'umt') {
          throw GatewayError.invalidParams(
            `无效的 target "${target}"，仅支持 uat / umt`
          );
        }
        const writeToWorkspace = p.writeToWorkspace === true;
        try {
          return gateway.services.unidit!.projectType({
            typeId,
            target,
            writeToWorkspace,
          });
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      extract: async (p) => {
        const source = requireString(p, 'source');
        if (source !== 'uat' && source !== 'umt') {
          throw GatewayError.invalidParams(
            `无效的 source "${source}"，仅支持 uat / umt`
          );
        }
        const filePath = optionalString(p, 'filePath');
        const typeId = optionalString(p, 'typeId');
        const save = p.save === true;
        try {
          return gateway.services.unidit!.extractType({
            source,
            filePath,
            payload: p.payload,
            typeId,
            save,
          });
        } catch (e) {
          throw mapUniditError(e);
        }
      },
    });

    gateway.registerNamespace('unidit.clusters', {
      exportUdc: async (p) => {
        const clusterId = optionalString(p, 'clusterId');
        try {
          return gateway.services.unidit!.exportClusterUdc({ clusterId });
        } catch (e) {
          throw mapUniditError(e);
        }
      },
    });

    gateway.registerNamespace('unidit.editor', {
      get: () => gateway.services.unidit!.editor.get(),
      save: p => {
        try { return gateway.services.unidit!.editor.save(p as unknown as EditorSave); }
        catch (error) { throw mapUniditError(error); }
      },
      retry: p => {
        try { return gateway.services.unidit!.editor.retry(p as unknown as EditorRequest); }
        catch (error) { throw mapUniditError(error); }
      },
    });

    gateway.registerNamespace('unidit.umt', {
      get: async () => {
        try {
          return gateway.services.unidit!.getUmtConfig();
        } catch (e) {
          throw mapUniditError(e);
        }
      },
      save: async (p) => {
        const rawConfig = p.config;
        if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
          throw GatewayError.invalidParams('参数 `config` 必须为对象');
        }
        try {
          return gateway.services.unidit!.saveUmtConfig({
            config: rawConfig as UniMapTypesArtifact,
          });
        } catch (e) {
          throw mapUniditError(e);
        }
      },
    });
  }

  if (gateway.services.kernels) {
    const mapArtifactsError = (e: unknown): GatewayError => {
      if (e instanceof GatewayError) return e;
      const msg = e instanceof Error ? e.message : String(e);
      if (/不存在|ENOENT|not found/i.test(msg)) return GatewayError.notFound(msg);
      if (/无效|必须|不能为空|重复|仅支持|安全错误|越界/.test(msg)) {
        return GatewayError.invalidParams(msg);
      }
      return GatewayError.internal(msg);
    };
    const artifactsHandlers: Record<string, GatewayMethodHandler> = {
      list: async () => {
        try {
          const store = new UniAnkiArtifactStore(gateway.services.kernels!.vault);
          return await store.list();
        } catch (e) {
          throw mapArtifactsError(e);
        }
      },
      get: async (p) => {
        const kind = requireString(p, 'kind') as UniAnkiArtifactKind;
        const id = requireString(p, 'id');
        try {
          const store = new UniAnkiArtifactStore(gateway.services.kernels!.vault);
          return await store.get({ kind, id });
        } catch (e) {
          throw mapArtifactsError(e);
        }
      },
      upsert: async (p) => {
        const kind = requireString(p, 'kind') as UniAnkiArtifactKind;
        const artifact = p.artifact;
        if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) {
          throw GatewayError.invalidParams('参数 `artifact` 必须为对象');
        }
        try {
          const store = new UniAnkiArtifactStore(gateway.services.kernels!.vault);
          return await store.upsert({
            kind,
            artifact: artifact as UniAnkiArtifactUpsertInput['artifact'],
          });
        } catch (e) {
          throw mapArtifactsError(e);
        }
      },
      delete: async (p) => {
        const kind = requireString(p, 'kind') as UniAnkiArtifactKind;
        const id = requireString(p, 'id');
        try {
          const store = new UniAnkiArtifactStore(gateway.services.kernels!.vault);
          return await store.delete({ kind, id });
        } catch (e) {
          throw mapArtifactsError(e);
        }
      },
    };
    gateway.registerNamespace('cards.artifacts', artifactsHandlers);
    gateway.registerNamespace('anki.artifacts', artifactsHandlers);
  }

  if (gateway.services.design) {
    mountDesignNamespace(gateway);
  }

  if (gateway.services.manager) {
    mountManagerNamespace(gateway);
  }

  if (gateway.services.search) {
    mountSearchNamespace(gateway);
  }

  if (gateway.services.time) {
    mountTimeNamespace(gateway);
  }

  mountChemNamespace(gateway);

  const resolveGatewayStorageRoots = (): {
    materialsRoot: string;
    workspaceRoot: string;
    productRoot: string;
  } => {
    const ws = gateway.services.workspaceRoot ?? gateway.services.vault?.root;
    const prod = gateway.services.productRoot ?? gateway.services.product?.productRoot;
    if (gateway.services.materialsRoot && ws && prod) {
      return {
        materialsRoot: gateway.services.materialsRoot,
        workspaceRoot: ws,
        productRoot: prod,
      };
    }
    const resolved = resolveInstanceDirectories({
      workspaceRoot: ws,
      materialsRoot: gateway.services.materialsRootExplicit
        ? gateway.services.materialsRoot
        : undefined,
      productRoot: gateway.services.productRootExplicit
        ? gateway.services.productRoot
        : undefined,
    });
    return {
      materialsRoot: resolved.materialsRoot,
      workspaceRoot: resolved.workspaceRoot,
      productRoot: resolved.productRoot,
    };
  };

  const parseOptionalStorageSpace = (
    p: Record<string, unknown>
  ): StorageSpaceKey | undefined => {
    const raw = optionalString(p, 'space');
    if (raw === undefined) return undefined;
    if (!isStorageSpaceKey(raw)) {
      throw GatewayError.invalidParams(
        `参数 \`space\` 必须为 materials | workspace | product，收到: ${raw}`
      );
    }
    return raw;
  };

  gateway.registerNamespace('storage.zones', {
    list: async (p) => {
      const space = parseOptionalStorageSpace(p);
      return listZones(resolveGatewayStorageRoots(), space);
    },
    ensure: async (p) => {
      const space = parseOptionalStorageSpace(p);
      return ensureAllZones(resolveGatewayStorageRoots(), space);
    },
  });

  const mapStorageClosureError = (e: unknown): GatewayError => {
    if (e instanceof GatewayError) return e;
    return GatewayError.invalidParams(e instanceof Error ? e.message : String(e));
  };

  let cachedClosureMountsStore: StorageMountsStore | null = null;
  let cachedClosureMountsKernels: EngineKernels | undefined;
  const optionalClosureMountsStore = (): StorageMountsStore | undefined => {
    const kernels = gateway.services.kernels;
    if (!kernels) return undefined;
    if (!cachedClosureMountsStore || cachedClosureMountsKernels !== kernels) {
      cachedClosureMountsStore = new StorageMountsStore(kernels);
      cachedClosureMountsKernels = kernels;
    }
    return cachedClosureMountsStore;
  };

  gateway.registerNamespace('storage.closure', {
    init: async (p) => {
      const projectDir = requireString(p, 'projectDir');
      const plugin = optionalString(p, 'plugin');
      const name = optionalString(p, 'name');
      const roots = resolveGatewayStorageRoots();
      try {
        return initProjectClosure({
          projectDir,
          plugin,
          name,
          workspaceRoot: optionalString(p, 'workspaceRoot') ?? roots.workspaceRoot,
          mountsStore: optionalClosureMountsStore(),
        });
      } catch (e) {
        throw mapStorageClosureError(e);
      }
    },
    inspect: async (p) => {
      const projectDir = requireString(p, 'projectDir');
      try {
        return inspectProjectClosures({
          projectDir,
          storageRoots: resolveGatewayStorageRoots(),
        });
      } catch (e) {
        throw mapStorageClosureError(e);
      }
    },
    resolve: async (p) => {
      const viewPath = optionalString(p, 'viewPath');
      const projectDir = optionalString(p, 'projectDir');
      if (!viewPath && !projectDir) {
        throw GatewayError.invalidParams('参数 `projectDir` 或 `viewPath` 至少提供一个');
      }
      const plugin = optionalString(p, 'plugin');
      try {
        return resolveProjectClosure({
          viewPath,
          projectDir,
          plugin,
          storageRoots: resolveGatewayStorageRoots(),
        });
      } catch (e) {
        throw mapStorageClosureError(e);
      }
    },
    pin: async (p) => {
      const viewPath = optionalString(p, 'viewPath');
      const projectDir = optionalString(p, 'projectDir');
      if (!viewPath && !projectDir) {
        throw GatewayError.invalidParams('参数 `projectDir` 或 `viewPath` 至少提供一个');
      }
      const physicalId = requireString(p, 'physicalId');
      const plugin = optionalString(p, 'plugin');
      const absPath = optionalString(p, 'absPath');
      const relPath = optionalString(p, 'relPath');
      const label = optionalString(p, 'label');
      const rawAccess = optionalString(p, 'access');
      if (rawAccess !== undefined && rawAccess !== 'ro' && rawAccess !== 'rw') {
        throw GatewayError.invalidParams(`参数 \`access\` 必须为 ro | rw，收到: ${rawAccess}`);
      }
      try {
        return pinClosureRef({
          viewPath,
          projectDir,
          plugin,
          physicalId,
          absPath,
          relPath,
          label,
          access: rawAccess,
          storageRoots: resolveGatewayStorageRoots(),
        });
      } catch (e) {
        throw mapStorageClosureError(e);
      }
    },
    unpin: async (p) => {
      const viewPath = optionalString(p, 'viewPath');
      const projectDir = optionalString(p, 'projectDir');
      if (!viewPath && !projectDir) {
        throw GatewayError.invalidParams('参数 `projectDir` 或 `viewPath` 至少提供一个');
      }
      const physicalId = requireString(p, 'physicalId');
      const plugin = optionalString(p, 'plugin');
      try {
        return unpinClosureRef({
          viewPath,
          projectDir,
          plugin,
          physicalId,
          storageRoots: resolveGatewayStorageRoots(),
        });
      } catch (e) {
        throw mapStorageClosureError(e);
      }
    },
  });

  if (gateway.services.kernels) {
    let cachedViewsStore: StorageViewsStore | null = null;
    let cachedViewsKernels: EngineKernels | undefined;
    let cachedMetaStore: StorageEntriesMetaStore | null = null;
    let cachedMetaKernels: EngineKernels | undefined;
    let cachedMountsStore: StorageMountsStore | null = null;
    let cachedMountsKernels: EngineKernels | undefined;
    let cachedSchemaStore: StorageFieldSchemaStore | null = null;
    let cachedSchemaKernels: EngineKernels | undefined;
    let cachedSystemTablesService: StorageSystemTablesService | null = null;
    let cachedSystemTablesKernels: EngineKernels | undefined;
    const viewsStoreFor = (): StorageViewsStore => {
      const kernels = gateway.services.kernels;
      if (!kernels) {
        throw GatewayError.internal('storage.views 需要挂载 EngineKernels');
      }
      if (!cachedViewsStore || cachedViewsKernels !== kernels) {
        cachedViewsStore = new StorageViewsStore(kernels);
        cachedViewsKernels = kernels;
      }
      return cachedViewsStore;
    };
    const metaStoreFor = (): StorageEntriesMetaStore => {
      const kernels = gateway.services.kernels;
      if (!kernels) {
        throw GatewayError.internal('storage.meta 需要挂载 EngineKernels');
      }
      if (!cachedMetaStore || cachedMetaKernels !== kernels) {
        cachedMetaStore = new StorageEntriesMetaStore(kernels);
        cachedMetaKernels = kernels;
      }
      return cachedMetaStore;
    };
    const mountsStoreFor = (): StorageMountsStore => {
      const kernels = gateway.services.kernels;
      if (!kernels) {
        throw GatewayError.internal('storage.mounts 需要挂载 EngineKernels');
      }
      if (!cachedMountsStore || cachedMountsKernels !== kernels) {
        cachedMountsStore = new StorageMountsStore(kernels);
        cachedMountsKernels = kernels;
      }
      return cachedMountsStore;
    };
    const schemaStoreFor = (): StorageFieldSchemaStore => {
      const kernels = gateway.services.kernels;
      if (!kernels) {
        throw GatewayError.internal('storage.schema 需要挂载 EngineKernels');
      }
      if (!cachedSchemaStore || cachedSchemaKernels !== kernels) {
        cachedSchemaStore = new StorageFieldSchemaStore(kernels);
        cachedSchemaKernels = kernels;
      }
      return cachedSchemaStore;
    };
    const systemTablesFor = (): StorageSystemTablesService => {
      const kernels = gateway.services.kernels;
      if (!kernels) {
        throw GatewayError.internal('storage.systemTables 需要挂载 EngineKernels');
      }
      if (!cachedSystemTablesService || cachedSystemTablesKernels !== kernels) {
        cachedSystemTablesService = new StorageSystemTablesService({
          db: kernels.db,
          mountsStore: mountsStoreFor(),
          metaStore: metaStoreFor(),
          schemaStore: schemaStoreFor(),
          pointer: kernels.pointer,
          vault: kernels.vault,
        });
        cachedSystemTablesKernels = kernels;
      }
      return cachedSystemTablesService;
    };
    const mapStorageViewError = (e: unknown): GatewayError => {
      if (e instanceof GatewayError) return e;
      return GatewayError.invalidParams(e instanceof Error ? e.message : String(e));
    };

    gateway.registerNamespace('storage.views', {
      list: async () => ({
        views: viewsStoreFor().listViews(),
      }),
      get: async (p) => {
        const id = requireString(p, 'id');
        return { view: viewsStoreFor().getView(id) };
      },
      upsert: async (p) => {
        const rawView = p.view;
        if (!rawView || typeof rawView !== 'object' || Array.isArray(rawView)) {
          throw GatewayError.invalidParams('参数 `view` 必须为对象');
        }
        try {
          return {
            view: viewsStoreFor().upsertView(rawView as StorageBaseViewUpsertInput),
          };
        } catch (e) {
          throw mapStorageViewError(e);
        }
      },
      delete: async (p) => {
        const id = requireString(p, 'id');
        try {
          return viewsStoreFor().deleteView(id);
        } catch (e) {
          throw mapStorageViewError(e);
        }
      },
      query: async (p) => {
        const store = viewsStoreFor();
        const viewId = optionalString(p, 'viewId');
        const rawView = p.view;
        const rawLimit = p.limit;
        let limit: number | undefined;
        if (rawLimit !== undefined && rawLimit !== null) {
          if (typeof rawLimit !== 'number' || !Number.isFinite(rawLimit) || rawLimit <= 0) {
            throw GatewayError.invalidParams('参数 `limit` 必须为正整数');
          }
          limit = Math.floor(rawLimit);
        }

        let targetView: StorageBaseView;
        if (rawView !== undefined && rawView !== null) {
          try {
            targetView = normalizeAdHocBaseView(rawView);
          } catch (e) {
            throw mapStorageViewError(e);
          }
        } else {
          const resolvedId = viewId ?? 'all-files';
          const found = store.getView(resolvedId);
          if (!found) {
            throw GatewayError.notFound(`未找到视图: ${resolvedId}`);
          }
          targetView = found;
        }

        const dirs = resolveGatewayStorageRoots();
        return queryBaseView(dirs, targetView, {
          materialsSubengine: gateway.services.materials,
          metaStore: metaStoreFor(),
          mounts: mountsStoreFor().listMounts(dirs),
          limit,
        });
      },
    });

    gateway.registerNamespace('storage.meta', {
      get: async (p) => {
        const physicalId = requireString(p, 'physicalId');
        return { meta: metaStoreFor().getMeta(physicalId) };
      },
      upsert: async (p) => {
        const payload =
          p.meta && typeof p.meta === 'object' && !Array.isArray(p.meta)
            ? (p.meta as StorageEntryMetaUpsertInput)
            : (p as unknown as StorageEntryMetaUpsertInput);
        try {
          return {
            meta: metaStoreFor().upsertMeta(payload),
          };
        } catch (e) {
          throw mapStorageViewError(e);
        }
      },
      delete: async (p) => {
        const physicalId = requireString(p, 'physicalId');
        try {
          return metaStoreFor().deleteMeta(physicalId);
        } catch (e) {
          throw mapStorageViewError(e);
        }
      },
      listKeys: async () => ({
        keys: metaStoreFor().listPropertyKeys(),
      }),
      patchField: async (p) => {
        const physicalId = requireString(p, 'physicalId');
        const field = requireString(p, 'field');
        try {
          return {
            meta: metaStoreFor().patchEntryField({
              physicalId,
              field,
              value: p.value,
              entryKind: p.entryKind as StorageEntryFieldPatchInput['entryKind'],
            }),
          };
        } catch (e) {
          throw mapStorageViewError(e);
        }
      },
    });

    gateway.registerNamespace('storage.schema', {
      get: async () => schemaStoreFor().getSchema(),
      upsertField: async (p) => {
        const payload =
          p.field && typeof p.field === 'object' && !Array.isArray(p.field)
            ? (p.field as StorageAppendableFieldUpsertInput)
            : (p as unknown as StorageAppendableFieldUpsertInput);
        try {
          return {
            field: schemaStoreFor().upsertAppendableField(payload),
          };
        } catch (e) {
          throw mapStorageViewError(e);
        }
      },
      deleteField: async (p) => {
        const key = requireString(p, 'key');
        try {
          return schemaStoreFor().deleteAppendableField(key);
        } catch (e) {
          throw mapStorageViewError(e);
        }
      },
    });

    gateway.registerNamespace('storage.mounts', {
      list: async (p) => {
        let role: StorageSpaceKey | undefined;
        if (p.role !== undefined && p.role !== null) {
          if (!isStorageSpaceKey(p.role)) {
            throw GatewayError.invalidParams(
              `参数 \`role\` 必须为 materials | workspace | product，收到: ${String(p.role)}`
            );
          }
          role = p.role;
        }
        return {
          mounts: mountsStoreFor().listMounts(resolveGatewayStorageRoots(), role),
        };
      },
      upsert: async (p) => {
        const payload =
          p.mount && typeof p.mount === 'object' && !Array.isArray(p.mount)
            ? (p.mount as StorageMountUpsertInput)
            : (p as unknown as StorageMountUpsertInput);
        try {
          return {
            mount: mountsStoreFor().upsertMount(payload),
          };
        } catch (e) {
          throw mapStorageViewError(e);
        }
      },
      add: async (p) => {
        const payload =
          p.mount && typeof p.mount === 'object' && !Array.isArray(p.mount)
            ? (p.mount as StorageMountUpsertInput)
            : (p as unknown as StorageMountUpsertInput);
        try {
          return {
            mount: mountsStoreFor().upsertMount(payload),
          };
        } catch (e) {
          throw mapStorageViewError(e);
        }
      },
      update: async (p) => {
        const payload =
          p.mount && typeof p.mount === 'object' && !Array.isArray(p.mount)
            ? (p.mount as StorageMountUpdateInput)
            : (p as unknown as StorageMountUpdateInput);
        try {
          return {
            mount: mountsStoreFor().updateMount(payload),
          };
        } catch (e) {
          throw mapStorageViewError(e);
        }
      },
      delete: async (p) => {
        const id = requireString(p, 'id');
        try {
          return mountsStoreFor().deleteMount(id);
        } catch (e) {
          throw mapStorageViewError(e);
        }
      },
    });

    gateway.registerNamespace('storage.systemTables', {
      list: async () => ({
        tables: systemTablesFor().listSystemTables(resolveGatewayStorageRoots()),
      }),
      query: async (p) => {
        if (!isStorageSystemTableId(p.tableId)) {
          throw GatewayError.invalidParams(
            `参数 \`tableId\` 必须为 vault_plugin_mounts | vault_files，收到: ${String(p.tableId)}`
          );
        }
        try {
          return systemTablesFor().querySystemTable(resolveGatewayStorageRoots(), {
            tableId: p.tableId,
            search: typeof p.search === 'string' ? p.search : undefined,
            limit: typeof p.limit === 'number' ? p.limit : undefined,
            offset: typeof p.offset === 'number' ? p.offset : undefined,
            syncFile: typeof p.syncFile === 'boolean' ? p.syncFile : undefined,
          });
        } catch (e) {
          throw mapStorageViewError(e);
        }
      },
      patchRow: async (p) => {
        if (!isStorageSystemTableId(p.tableId)) {
          throw GatewayError.invalidParams(
            `参数 \`tableId\` 必须为 vault_plugin_mounts | vault_files，收到: ${String(p.tableId)}`
          );
        }
        const rowKey = requireString(p, 'rowKey');
        const field = requireString(p, 'field');
        try {
          return systemTablesFor().patchSystemTableRow(resolveGatewayStorageRoots(), {
            tableId: p.tableId,
            rowKey,
            field,
            value: p.value,
          });
        } catch (e) {
          throw mapStorageViewError(e);
        }
      },
    });
  }

  gateway.registerNamespace('server', {
    info: async () => {
      const vault = gateway.services.vault;
      const workspaceRoot = gateway.services.workspaceRoot ?? vault?.root;
      const materialsRoot = gateway.services.materialsRoot;
      const productRoot = gateway.services.productRoot ?? gateway.services.product?.productRoot;
      const vaultName = vault
        ? await vault
            .readMetadata()
            .then((m) => m?.name ?? null)
            .catch(() => null)
        : null;
      return {
        ok: true,
        ...getGatewayIdentity(gateway),
        ...(vault ? { vaultRoot: vault.root, vaultName } : {}),
        ...(workspaceRoot ? { workspaceRoot } : {}),
        ...(materialsRoot ? { materialsRoot } : {}),
        ...(productRoot ? { productRoot } : {}),
        methods: gateway.listMethods().length,
        ts: Date.now(),
      };
    },
  });

  gateway.registerNamespace('agents.meta', {
    previewPrompt: async (p): Promise<ComposeSessionSystemPromptResult> => {
      const identityId = optionalString(p, 'identityId');
      const rawSkills = p.skills;
      let skills: string[] | undefined;
      if (rawSkills !== undefined && rawSkills !== null) {
        if (!Array.isArray(rawSkills) || rawSkills.some((s) => typeof s !== 'string')) {
          throw GatewayError.invalidParams('Parameter `skills` must be a string array');
        }
        skills = rawSkills as string[];
      }
      const baseSystemPrompt =
        optionalString(p, 'systemPrompt') ?? optionalString(p, 'baseSystemPrompt');
      return composeSessionSystemPrompt({
        materialsRoot: gateway.services.materialsRoot,
        workspaceRoot: gateway.services.workspaceRoot ?? gateway.services.vault?.root,
        identityId,
        skills,
        baseSystemPrompt,
      });
    },
  });

  mountSystemNamespace(gateway);
  mountUsageNamespaces(gateway);
}

function requireObjectOrNull(
  params: Record<string, unknown>,
  key: string
): Record<string, unknown> | undefined {
  const v = params[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) {
    throw GatewayError.invalidParams(`参数 \`${key}\` 必须为对象`);
  }
  return v as Record<string, unknown>;
}

function stringArrayParam(params: Record<string, unknown>, key: string): string[] {
  const v = params[key];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
    throw GatewayError.invalidParams(`参数 \`${key}\` 必须为字符串数组`);
  }
  return v as string[];
}

// ---------- UniGatewayClient 客户端 SDK ----------

/** 客户端侧统一错误（携带网关错误码与原始响应） */
export class GatewayClientError extends Error {
  public readonly code: GatewayErrorCode;
  public readonly details?: unknown;
  public readonly response?: GatewayResponse;

  constructor(code: GatewayErrorCode, message: string, details?: unknown, response?: GatewayResponse) {
    super(message);
    this.name = 'GatewayClientError';
    this.code = code;
    this.details = details;
    this.response = response;
  }
}

export interface VaultApi {
  read(params: { file: string }): Promise<UmFile>;
  write(params: { file: string; document: unknown }): Promise<{ file: string; hash: string }>;
  list(params?: { dir?: string }): Promise<string[]>;
  /** 直读 .um / .olook 原始文本（DSL / 旧版 JSON；由 Thin Client 扩展命名空间挂载） */
  readText?(params: { file: string }): Promise<{ file: string; text: string }>;
  /** 直写 .um / .olook 文本（服务端校验 + 自写抑制；由 Thin Client 扩展命名空间挂载） */
  writeText?(params: { file: string; text: string }): Promise<{ file: string; hash: string }>;
  splitToFolder(params: {
    file: string;
    nodeId: string;
    targetParentDir?: string;
  }): Promise<{ folderPath: string; folderName: string; createdFiles: string[] }>;
  folderToMap(params: {
    dir: string;
    mapName?: string;
  }): Promise<{ file: string; document: MindMapDocument }>;
  rename(params: { file: string; newName: string }): Promise<{ from: string; to: string }>;
  delete(params: { file: string }): Promise<{ file: string; deleted: boolean }>;
  /** 目录条目懒加载（Thin Client 扩展命名空间挂载；含 .um / .olook / .mmd） */
  listEntries?(params: { dir?: string }): Promise<
    Array<{ name: string; path: string; kind: 'folder' | 'map'; mtimeMs: number }>
  >;
  /** 跨目录移动（Thin Client 扩展命名空间挂载） */
  move?(params: { file: string; targetDir: string }): Promise<{ from: string; to: string }>;
  /** Vault 目录树同步对齐到 Pointer Kernel */
  syncPointers?(params?: SyncVaultOptions): Promise<SyncVaultResult>;
  /** 语法文本范畴化与标准型计算，写入 canonical_hash 并物化文件内子图 */
  categorizeFile?(params: {
    relPath: string;
    level?: CanonicalLevel;
    defaultOrdering?: 'unordered' | 'ordered';
    syncIfMissing?: boolean;
  }): Promise<MaterializeCategorizedFileResult>;
}

export interface DbApi {
  queryTable(params: TableQuery): Promise<TableQueryResult>;
  saveTable(params: { item: unknown }): Promise<{ id: string; version: number }>;
  queryMemory(params?: MemoryQueryInput): Promise<unknown[]>;
  writeMemory(params: WriteMemoryInput): Promise<unknown>;
  archiveMemory(params: { id: string; retentionMs?: number }): Promise<{ ok: boolean }>;
}

export interface AgentsApi {
  dispatch(params: {
    typeName: string;
    objective?: string;
    prompt?: string;
    driver?: 'pi-agent';
    awaitRun?: boolean;
  }): Promise<AgentDispatchResult>;
  getStatus(params: { agentId: string }): Promise<AgentStatusResult>;
  terminate(params: { agentId: string }): Promise<{ ok: boolean; agentId: string }>;
  getTelemetry(params?: { agentId?: string }): Promise<{
    sessions?: AgentTelemetrySessionView[];
    global?: { activeSessionCount: number; totalSessionCount: number; totalTokens: number };
  }>;
  /** 归档会话入丢失缓冲区（保留期 retentionMs，默认 7 天） */
  archive(params: { agentId: string; retentionMs?: number }): Promise<{
    ok: boolean;
    agentId: string;
    expireAt?: number;
    archivedSlotIds?: string[];
  }>;
  /** 列出丢失缓冲区中的归档会话（含剩余保护期倒计时） */
  listArchived(params?: {}): Promise<{ sessions: LostSessionView[] }>;
  /** 从丢失缓冲区恢复会话至常规列表 */
  restore(params: { agentId: string }): Promise<{ ok: boolean; agentId: string }>;
  /** 清理丢失缓冲区（无参清理全部过期；带 agentId 立即彻底销毁指定归档会话） */
  purge(params?: { agentId?: string }): Promise<{ purgedCount: number }>;
  // ---------- 多轮对话会话 ----------
  /** 列出可交互调度的实体规格摘要 */
  listTypes(params?: {}): Promise<{ types: AgentTypeSummary[] }>;
  /** 创建交互式对话会话（无 objective → IDLE 待命；带 objective → 首轮运行） */
  createSession(params: {
    typeName: string;
    displayName?: string;
    objective?: string;
    systemPrompt?: string;
    driver?: 'pi-agent';
  }): Promise<AgentDispatchResult & { messages: AgentChatMessage[] }>;
  /** 重命名会话（同步实体与遥测显示名） */
  renameSession(params: { agentId: string; displayName: string }): Promise<{
    ok: boolean;
    agentId: string;
    displayName: string;
  }>;
  /** 读取会话对话转写 */
  getMessages(params: { agentId: string }): Promise<AgentSessionSnapshot>;
  /** 发送对话消息（prompt 常规轮 / steer 中途插话） */
  sendMessage(params: { agentId: string; content: string; mode?: 'prompt' | 'steer' }): Promise<AgentSendMessageResult>;
  // ---------- Session Meta-Operations + Actor 监督树 + PID 0 ----------
  metaListSlots(params?: {}): Promise<{ slots: SessionSlotSummary[] }>;
  metaGetSlot(params: { slotId: string }): Promise<SessionSlotDetail>;
  metaSpawnSlot(params: SpawnSlotInput): Promise<{ slot: SessionSlot; epoch: SessionEpoch }>;
  metaDeliver(params: { slotId: string } & DeliverInput): Promise<DeliverResult>;
  metaStop(params: { slotId: string } & StopInput): Promise<StopResult>;
  metaCompact(params: { sourceId: string } & CompactInput): Promise<CompactResult>;
  metaTransform(params: { slotId: string } & TransformInput): Promise<TransformResult>;
  metaFork(params: { sourceId: string } & ForkInput): Promise<ForkResult>;
  metaSimulateCrash(params: { slotId: string } & SimulateCrashInput): Promise<SimulateCrashResult>;
  metaPid0Status(params?: {}): Promise<Pid0HealthReport>;
  metaPid0Repair(params: { slotId: string } & Pid0RepairInput): Promise<Pid0RepairResult>;
  metaTrim(params: MetaTrimInput): Promise<MetaTrimResult>;
  metaCompactRange(params: MetaCompactRangeInput): Promise<MetaCompactRangeResult>;
  metaForkAt(params: MetaForkAtInput): Promise<MetaForkAtResult>;
  sessions: {
    list(params?: ListSessionsInput): Promise<ListSessionsResult>;
    get(params: GetSessionDetailInput): Promise<SessionTimelineDetail>;
    resume(params: { slotId: string }): Promise<ResumeSessionResult>;
  };
  meta: {
    dshInfo(params?: {}): Promise<DshStatusSnapshot>;
    dshProbe(params?: { slot?: DshSlotId; force?: boolean }): Promise<{
      ok: boolean;
      slot: DshSlotId;
      probe?: DshSlotProbeResult;
      status: DshStatusSnapshot;
    }>;
    dshSwitchSlot(params: { targetSlot: DshSlotId }): Promise<DshSwitchSlotResult>;
    dshCatalog(params?: { provider?: string; forceReload?: boolean }): Promise<DshCatalogResult>;
    renameSlot(params: { slotId: string; name: string }): Promise<SessionSlot>;
    reparentSlot(params: { slotId: string; parentSlotId: string | null }): Promise<SessionSlot>;
    exportSupervisionUm(params?: {}): Promise<{ umText: string; slotCount: number }>;
    syncSupervisionFromUm(params: { umText: string }): Promise<SyncSupervisionFromUmResult>;
    previewPrompt(params?: {
      identityId?: string;
      skills?: string[];
      systemPrompt?: string;
    }): Promise<ComposeSessionSystemPromptResult>;
  };
  dsh: {
    listProviders(params?: {}): Promise<{
      providers: DshProviderInfo[];
      defaultProvider: string;
      defaultModel: string;
    }>;
    setCredential(params: {
      providerId?: string;
      envVar?: string;
      apiKey: string;
    }): Promise<{
      ok: true;
      envVar: string;
      configured: boolean;
      masked: string | null;
    }>;
    probeProvider(params: {
      providerId: string;
      modelId?: string;
    }): Promise<Pick<DshProbeProviderResult, 'ok' | 'status' | 'latencyMs' | 'message'>>;
  };
}

export interface PointerApi {
  resolve(params: { uri: string }): Promise<PointerResolveResult>;
  register(params: { pointer: UniPointer }): Promise<{ uri: string; registered: boolean }>;
  selfHeal(params: { uri: string }): Promise<PointerSelfHealResult>;
  createAtom?(params: CreateAtomInput): Promise<PointerNode>;
  resolvePointer?(params: { idOrAlias: string }): Promise<PointerNode | null>;
  compose?(params: ComposeInput): Promise<PointerNode>;
  decompose?(params: { idOrAlias: string } & DecomposeOptions): Promise<DecomposeResult>;
  whereUsed?(params: { idOrAlias: string }): Promise<PointerNode[]>;
  ancestors?(params: { idOrAlias: string; maxDepth?: number }): Promise<PointerNode[]>;
  link?(params: {
    src: string;
    dst: string;
    relType: string;
    props?: Record<string, unknown>;
    orderIndex?: number;
    scopePointerId?: string;
  }): Promise<PointerEdge>;
  cypher?<T = Record<string, unknown>>(params: {
    query: string;
    params?: Record<string, unknown>;
  }): Promise<T[]>;
  sql?<T = Record<string, unknown>>(params: {
    sql: string;
    params?: SqlParams;
  }): Promise<T[]>;
  canonicalize?(params: Record<string, unknown>): Promise<CanonicalResult & { graph?: CategorizedFileGraph }>;
  compareCanonical?(params: Record<string, unknown>): Promise<{
    equivalent: boolean;
    hashA: string;
    hashB: string;
    resultA?: CanonicalResult;
    resultB?: CanonicalResult;
  }>;
  findEquivalent?(params: {
    canonicalHash?: string;
    idOrAlias?: string;
    relPath?: string;
    content?: string;
    input?: unknown;
    kind?: CanonicalKind | 'auto';
    level?: CanonicalLevel;
    language?: 'ts' | 'js';
  }): Promise<{ canonicalHash: string; matches: PointerNode[]; count: number }>;
  listProjections?(params: { idOrAlias: string }): Promise<AvailableProjectionsResult>;
  project?(params: {
    idOrAlias: string;
    projection?: PolymorphicProjection;
    params?: Record<string, unknown>;
  }): Promise<PointerProjectionResult>;
}

export interface ProductApi {
  info(): Promise<ProductInfoResult>;
  list(params?: { relDir?: string }): Promise<ProductListEntry[]>;
  read(params: { relPath: string }): Promise<ProductReadResult>;
  bake(params: ProductBakeInput): Promise<ProductBakeResult>;
}

export interface UniditApi {
  extract(params: UniditExtractInput): Promise<UniditExtractResult>;
  bind(params: UniditBindInput): Promise<UniditBindResult>;
  listBindings(params?: UniditListBindingsFilter): Promise<UniditBindingRecord[]>;
  checkStale(params?: UniditCheckStaleInput): Promise<UniditCheckStaleResult>;
  sync(params?: UniditSyncInput): Promise<UniditSyncResult>;
  pushBack(params: UniditPushBackInput): Promise<UniditPushBackResult>;
  detach(params: UniditDetachInput): Promise<UniditDetachResult>;
  exportSidecar(params?: UniditExportSidecarInput): Promise<UniditExportSidecarResult>;
  listClusters(params?: Record<string, never>): Promise<UniditClusterGroup[]>;
  propagateUnimap(params?: UniditPropagateUnimapInput): Promise<UniditPropagateUnimapResult>;
  updatePolicy(params: UniditUpdatePolicyInput): Promise<UniditBindingRecord>;
  listShelf(params?: UniditListShelfInput): Promise<UniditShelfItem[]>;
  stageShelf(params: UniditStageShelfInput): Promise<UniditStageShelfResult>;
  pinShelf(params: UniditPinShelfInput): Promise<UniditPinShelfResult>;
  removeShelf(params: UniditRemoveShelfInput): Promise<UniditRemoveShelfResult>;
  clearShelf(params?: UniditClearShelfInput): Promise<UniditClearShelfResult>;
  types: {
    list(params?: UniditListTypesInput): Promise<UniditListTypesResult>;
    get(params: UniditGetTypeInput): Promise<UniditGetTypeResult>;
    upsert(params: UniditUpsertTypeInput): Promise<UniditUpsertTypeResult>;
    delete(params: UniditDeleteTypeInput): Promise<UniditDeleteTypeResult>;
    resetBuiltins(): Promise<UniditResetBuiltinTypesResult>;
    project(params: UniditProjectTypeInput): Promise<UniditProjectTypeResult>;
    extract(params: UniditExtractTypeInput): Promise<UniditExtractTypeResult>;
  };
  clusters: {
    exportUdc(params?: UniditExportUdcInput): Promise<UniditExportUdcResult>;
  };
  umt: {
    get(): Promise<UniditUmtResult>;
    save(params: UniditUmtSaveInput): Promise<UniditUmtResult>;
  };
}

export interface CardsArtifactsApi {
  list(): Promise<UniAnkiArtifactsListResult>;
  get(params: UniAnkiArtifactGetInput): Promise<UniAnkiArtifactGetResult>;
  upsert(params: UniAnkiArtifactUpsertInput): Promise<UniAnkiArtifactUpsertResult>;
  delete(params: UniAnkiArtifactDeleteInput): Promise<UniAnkiArtifactDeleteResult>;
}

export interface DirectCardsApi {
  artifacts: CardsArtifactsApi;
}

export interface CacheApi {
  get(params: { key: string }): Promise<{ found: boolean; value?: unknown }>;
  set(params: { key: string; value: unknown; ttlMs?: number }): Promise<{ ok: boolean; key: string }>;
  getStats(): Promise<CacheStats>;
  invalidate(params?: { key?: string; prefix?: string; all?: boolean }): Promise<{ removed: number }>;
}

export interface PtcApi {
  execute(params: PtcExecuteInput): Promise<PtcSliceExecutionResult>;
  health(): Promise<PtcHealthResult>;
  listSessions(): Promise<{ sessions: PtcSessionSummary[]; activeSessionIds: string[] }>;
  inspectVars(params?: { sessionId?: string }): Promise<{ sessionId: string; variables: PtcVariableInfo[] }>;
  resetSession(params?: { sessionId?: string }): Promise<{ ok: boolean; sessionId: string }>;
  closeSession(params?: { sessionId?: string }): Promise<{ ok: boolean; sessionId: string; closed: boolean }>;
}

export interface LabAnalyticsApi {
  (params?: LabTraceFilter): Promise<LabAnalyticsReport>;
  changeSeries(params?: { days?: 7 | 14 | 30 }): Promise<LabChangeSeriesReport>;
}

export interface LabKernelsApi {
  list(): Promise<{ kernels: LabKernelSpec[] }>;
  get(params: { id: string }): Promise<{ kernel: LabKernelSpec | null }>;
  upsert(params: LabKernelUpsertInput): Promise<{ kernel: LabKernelSpec }>;
  delete(params: { id: string }): Promise<{ deleted: boolean; id: string }>;
}

export interface LabPtcApi {
  exec(params: LabPtcExecInput): Promise<LabPtcExecResult>;
}

export interface LabApi {
  health(): Promise<LabHealthResult>;
  listTraces(params?: LabTraceFilter): Promise<{ traces: LabToolTraceRecord[]; total: number }>;
  recordTrace(params: LabRecordTraceInput): Promise<LabToolTraceRecord>;
  clearTraces(params?: LabTraceFilter): Promise<{ deleted: number }>;
  analytics: LabAnalyticsApi;
  kernels: LabKernelsApi;
  ptc: LabPtcApi;
  listNotebooks(): Promise<LabNotebookEntry[]>;
  openNotebook(params: { relPath: string }): Promise<LabNotebookDocument>;
  saveNotebook(params: {
    relPath: string;
    notebook: LabNotebookDocument;
  }): Promise<{ relPath: string; contentHash: string; notebook: LabNotebookDocument }>;
  executeCell(params: LabExecuteCellInput): Promise<LabExecuteCellResult>;
  exportTracesAsNotebook(params?: LabExportTracesNotebookInput): Promise<LabExportTracesNotebookResult>;
}

export interface QuoteApi {
  resolveDoi(params: { doi: string }): Promise<QuotePaperInput>;
  resolveArxiv(params: { arxivId: string }): Promise<QuotePaperInput>;
  formatCitation(params: {
    paper?: QuotePaperInput;
    paperIdOrAlias?: string;
    style: QuoteCitationStyle;
  }): Promise<FormatCitationResult>;
  upsertPaper(params: { paper: QuotePaperInput }): Promise<QuotePaperRecord>;
  createExcerpt(params: CreateExcerptInput): Promise<CreateExcerptResult>;
  getPaper(params: { idOrAlias: string }): Promise<QuotePaperDetail | null>;
  listExcerpts(params?: ListExcerptsOptions): Promise<QuoteExcerptRecord[]>;
  exportBibtex(params?: ExportBibtexOptions): Promise<ExportBibtexResult>;
  health(): Promise<QuoteHealthResult>;
}

export interface OfficeApi {
  health(params?: { sofficePath?: string; force?: boolean }): Promise<OfficeHealthResult>;
  convert(params: OfficeConvertInput): Promise<OfficeConvertResult>;
  inspect(params: OfficeInspectInput): Promise<OfficeInspectResult>;
  renderPreview(params: OfficeRenderPreviewInput): Promise<OfficeRenderPreviewResult>;
  parseDocument(params: OfficeParseDocumentInput): Promise<OfficeParsedDocument>;
  indexToPointers(params: OfficeIndexToPointersInput): Promise<OfficeIndexPointersResult>;
}

export interface UniGatewayClientOptions {
  client?: string;
  token?: string;
}

export interface StorageZonesParams {
  space?: StorageSpaceKey;
}

export interface StorageViewsQueryParams {
  viewId?: string;
  view?: StorageBaseViewUpsertInput | StorageBaseView;
  limit?: number;
}

export interface StorageApi {
  zones: {
    list(params?: StorageZonesParams): Promise<StorageZonesSnapshot>;
    ensure(params?: StorageZonesParams): Promise<StorageZonesSnapshot>;
  };
  views: {
    list(): Promise<{ views: StorageBaseView[] }>;
    get(params: { id: string }): Promise<{ view: StorageBaseView | null }>;
    upsert(params: { view: StorageBaseViewUpsertInput }): Promise<{ view: StorageBaseView }>;
    delete(params: { id: string }): Promise<StorageBaseViewDeleteResult>;
    query(params?: StorageViewsQueryParams): Promise<StorageBaseViewQueryResult>;
  };
  meta: {
    get(params: { physicalId: string }): Promise<{ meta: StorageEntryMeta | null }>;
    upsert(params: StorageEntryMetaUpsertInput): Promise<{ meta: StorageEntryMeta }>;
    delete(params: { physicalId: string }): Promise<StorageEntryMetaDeleteResult>;
    listKeys(): Promise<{ keys: string[] }>;
    patchField(params: StorageEntryFieldPatchInput): Promise<{ meta: StorageEntryMeta }>;
  };
  schema: {
    get(): Promise<StorageFieldSchemaSnapshot>;
    upsertField(
      params: { field: StorageAppendableFieldUpsertInput } | StorageAppendableFieldUpsertInput
    ): Promise<{ field: StorageFieldDefinition }>;
    deleteField(params: { key: string }): Promise<StorageFieldDeleteResult>;
  };
  mounts: {
    list(params?: { role?: StorageSpaceKey }): Promise<{ mounts: StorageMountDeclaration[] }>;
    upsert(params: StorageMountUpsertInput): Promise<{ mount: StorageMountDeclaration }>;
    add(params: StorageMountUpsertInput): Promise<{ mount: StorageMountDeclaration }>;
    update(params: StorageMountUpdateInput): Promise<{ mount: StorageMountDeclaration }>;
    delete(params: { id: string }): Promise<StorageMountDeleteResult>;
  };
  systemTables: {
    list(): Promise<{ tables: StorageSystemTableDescriptor[] }>;
    query(params: StorageSystemTableQueryInput): Promise<StorageSystemTableQueryResult>;
    patchRow(params: StorageSystemTablePatchRowInput): Promise<StorageSystemTablePatchRowResult>;
  };
  closure: {
    init(params: {
      projectDir: string;
      plugin?: string;
      name?: string;
      workspaceRoot?: string;
    }): Promise<InitProjectClosureResult>;
    inspect(params: { projectDir: string }): Promise<InspectProjectClosuresResult>;
    resolve(params: {
      viewPath?: string;
      projectDir?: string;
      plugin?: string;
    }): Promise<ResolveProjectClosureResult>;
    pin(params: {
      viewPath?: string;
      projectDir?: string;
      plugin?: string;
      physicalId: string;
      absPath?: string;
      relPath?: string;
      label?: string;
      access?: 'ro' | 'rw';
    }): Promise<ResolveProjectClosureResult>;
    unpin(params: {
      viewPath?: string;
      projectDir?: string;
      plugin?: string;
      physicalId: string;
    }): Promise<ResolveProjectClosureResult>;
  };
}

let clientRequestCounter = 0;

export interface SystemApi {
  prepareShutdown(params?: {
    reason?: string;
    pages?: OpenPageInput[];
  }): Promise<PrepareShutdownResult>;
  registerPage(
    params: { page: OpenPageInput } | OpenPageInput
  ): Promise<RegisterPageResult>;
  unregisterPage(params: { id: string }): Promise<UnregisterPageResult>;
  getSessionSnapshot(): Promise<{
    snapshot: SessionRestoreSnapshot | null;
    pages: OpenPageDescriptor[];
  }>;
  ackSessionRestore(): Promise<AckSessionRestoreResult>;
  protocolInfo(): Promise<SystemProtocolInfo>;
}

export interface TimeApi {
  activities: {
    tree(params?: { dayStartTs?: number }): Promise<ActivityTreeResult>;
    create(params: CreateActivityInput): Promise<CreateActivityResult>;
    update(params: UpdateActivityInput): Promise<{ activity: TimeActivity }>;
    delete(params: { id: string }): Promise<DeleteActivityResult>;
    setDefaultChild(params: { parentId: string; childId: string }): Promise<SetDefaultChildResult>;
  };
  timetables: {
    list(): Promise<{ timetables: TimeTable[] }>;
    upsert(params: UpsertTimeTableInput): Promise<{ timetable: TimeTable }>;
    delete(params: { id: string }): Promise<{ ok: boolean; id: string }>;
  };
  clock: {
    status(): Promise<ClockStatusResult>;
    start(params: ClockStartInput): Promise<ClockStartResult>;
    pause(): Promise<{ active: ActiveClockView | null }>;
    resume(): Promise<{ active: ActiveClockView | null }>;
    nextSegment(): Promise<ClockNextSegmentResult>;
    stop(params?: { discard?: boolean }): Promise<ClockStopResult>;
  };
  entries: {
    list(params?: ListEntriesInput): Promise<{ entries: TimeEntry[] }>;
    delete(params: { id: string }): Promise<{ ok: boolean; id: string }>;
  };
  stats: {
    summary(params?: StatsSummaryInput): Promise<StatsSummaryResult>;
  };
  files: {
    sync(): Promise<SyncTimeFilesResult>;
  };
}

export interface ChemApi {
  samples: {
    list(): Promise<{ samples: ChemSampleMeta[] }>;
    get(params: { id: string }): Promise<{
      structure: AtomicStructureIR;
      analysis: StructureAnalysisResult;
    }>;
  };
  parse(params: {
    fileName?: string;
    content: string;
    format?: ChemFormat;
    boundary?: Partial<BoundaryRange>;
    bondFactor?: number;
    planes?: LatticePlaneSpec[];
  }): Promise<{
    structure: AtomicStructureIR;
    analysis: StructureAnalysisResult;
  }>;
  emit(params: {
    structure: AtomicStructureIR;
    format: ChemFormat;
  }): Promise<{ content: string; suggestedExt: string }>;
  analyze(params: {
    structure: AtomicStructureIR;
    bondFactor?: number;
    boundary?: Partial<BoundaryRange>;
    planes?: LatticePlaneSpec[];
    xrdWavelength?: number;
    xrdTwoThetaMax?: number;
  }): Promise<{ analysis: StructureAnalysisResult }>;
  measure(params: {
    structure: AtomicStructureIR;
    atomIndices: number[];
    displayAtoms?: DisplayAtom[];
    usePbc?: boolean;
  }): Promise<{ measurement: GeometryMeasurement }>;
  transform: {
    supercell(params: {
      structure: AtomicStructureIR;
      na: number;
      nb: number;
      nc: number;
      boundary?: Partial<BoundaryRange>;
      bondFactor?: number;
    }): Promise<{
      structure: AtomicStructureIR;
      analysis: StructureAnalysisResult;
    }>;
  };
}

/**
 * UniGatewayClient：统一客户端 SDK
 * Direct 内存直连、共享单例与跨进程 IPC 传输共用同一套命名空间 API
 */
export class UniGatewayClient {
  public readonly vault: VaultApi;
  public readonly db: DbApi;
  public readonly agents: AgentsApi;
  public readonly pointer: PointerApi;
  public readonly cache: CacheApi;
  public readonly ptc: PtcApi;
  public readonly lab: LabApi;
  public readonly quote: QuoteApi;
  public readonly office: OfficeApi;
  public readonly product: ProductApi;
  public readonly unidit: UniditApi;
  public readonly storage: StorageApi;
  public readonly cards: DirectCardsApi;
  public readonly time: TimeApi;
  public readonly chem: ChemApi;
  public readonly system: SystemApi;

  constructor(
    private readonly transport: GatewayTransport,
    private readonly defaults: UniGatewayClientOptions = {}
  ) {
    this.vault = {
      read: (p) => this.call('vault', 'read', p as unknown as Record<string, unknown>),
      write: (p) => this.call('vault', 'write', p as unknown as Record<string, unknown>),
      list: (p) => this.call('vault', 'list', (p ?? {}) as unknown as Record<string, unknown>),
      readText: (p) => this.call('vault', 'readText', p as unknown as Record<string, unknown>),
      writeText: (p) => this.call('vault', 'writeText', p as unknown as Record<string, unknown>),
      splitToFolder: (p) => this.call('vault', 'splitToFolder', p as unknown as Record<string, unknown>),
      folderToMap: (p) => this.call('vault', 'folderToMap', p as unknown as Record<string, unknown>),
      rename: (p) => this.call('vault', 'rename', p as unknown as Record<string, unknown>),
      delete: (p) => this.call('vault', 'delete', p as unknown as Record<string, unknown>),
      listEntries: (p) =>
        this.call('vault', 'listEntries', (p ?? {}) as unknown as Record<string, unknown>),
      move: (p) => this.call('vault', 'move', p as unknown as Record<string, unknown>),
      syncPointers: (p) =>
        this.call('vault', 'syncPointers', (p ?? {}) as unknown as Record<string, unknown>),
      categorizeFile: (p) =>
        this.call('vault', 'categorizeFile', p as unknown as Record<string, unknown>),
    };
    this.db = {
      queryTable: (p) => this.call('db', 'queryTable', p as unknown as Record<string, unknown>),
      saveTable: (p) => this.call('db', 'saveTable', p as unknown as Record<string, unknown>),
      queryMemory: (p) => this.call('db', 'queryMemory', (p ?? {}) as unknown as Record<string, unknown>),
      writeMemory: (p) => this.call('db', 'writeMemory', p as unknown as Record<string, unknown>),
      archiveMemory: (p) => this.call('db', 'archiveMemory', p as unknown as Record<string, unknown>),
    };
    this.agents = {
      dispatch: (p) => this.call('agents', 'dispatch', p as unknown as Record<string, unknown>),
      getStatus: (p) => this.call('agents', 'getStatus', p as unknown as Record<string, unknown>),
      terminate: (p) => this.call('agents', 'terminate', p as unknown as Record<string, unknown>),
      getTelemetry: (p) => this.call('agents', 'getTelemetry', (p ?? {}) as unknown as Record<string, unknown>),
      archive: (p) => this.call('agents', 'archive', p as unknown as Record<string, unknown>),
      listArchived: (p) => this.call('agents', 'listArchived', (p ?? {}) as unknown as Record<string, unknown>),
      restore: (p) => this.call('agents', 'restore', p as unknown as Record<string, unknown>),
      purge: (p) => this.call('agents', 'purge', (p ?? {}) as unknown as Record<string, unknown>),
      listTypes: (p) => this.call('agents', 'listTypes', (p ?? {}) as unknown as Record<string, unknown>),
      createSession: (p) => this.call('agents', 'createSession', p as unknown as Record<string, unknown>),
      renameSession: (p) => this.call('agents', 'renameSession', p as unknown as Record<string, unknown>),
      getMessages: (p) => this.call('agents', 'getMessages', p as unknown as Record<string, unknown>),
      sendMessage: (p) => this.call('agents', 'sendMessage', p as unknown as Record<string, unknown>),
      metaListSlots: (p) => this.call('agents', 'metaListSlots', (p ?? {}) as unknown as Record<string, unknown>),
      metaGetSlot: (p) => this.call('agents', 'metaGetSlot', p as unknown as Record<string, unknown>),
      metaSpawnSlot: (p) => this.call('agents', 'metaSpawnSlot', p as unknown as Record<string, unknown>),
      metaDeliver: (p) => this.call('agents', 'metaDeliver', p as unknown as Record<string, unknown>),
      metaStop: (p) => this.call('agents', 'metaStop', p as unknown as Record<string, unknown>),
      metaCompact: (p) => this.call('agents', 'metaCompact', p as unknown as Record<string, unknown>),
      metaTransform: (p) => this.call('agents', 'metaTransform', p as unknown as Record<string, unknown>),
      metaFork: (p) => this.call('agents', 'metaFork', p as unknown as Record<string, unknown>),
      metaSimulateCrash: (p) => this.call('agents', 'metaSimulateCrash', p as unknown as Record<string, unknown>),
      metaPid0Status: (p) => this.call('agents', 'metaPid0Status', (p ?? {}) as unknown as Record<string, unknown>),
      metaPid0Repair: (p) => this.call('agents', 'metaPid0Repair', p as unknown as Record<string, unknown>),
      metaTrim: (p) => this.call('agents', 'metaTrim', p as unknown as Record<string, unknown>),
      metaCompactRange: (p) => this.call('agents', 'metaCompactRange', p as unknown as Record<string, unknown>),
      metaForkAt: (p) => this.call('agents', 'metaForkAt', p as unknown as Record<string, unknown>),
      sessions: {
        list: (p) => this.call('agents.sessions', 'list', (p ?? {}) as unknown as Record<string, unknown>),
        get: (p) => this.call('agents.sessions', 'get', p as unknown as Record<string, unknown>),
        resume: (p) => this.call('agents.sessions', 'resume', p as unknown as Record<string, unknown>),
      },
      meta: {
        dshInfo: (p) => this.call('agents.meta', 'dshInfo', (p ?? {}) as unknown as Record<string, unknown>),
        dshProbe: (p) => this.call('agents.meta', 'dshProbe', (p ?? {}) as unknown as Record<string, unknown>),
        dshSwitchSlot: (p) =>
          this.call('agents.meta', 'dshSwitchSlot', p as unknown as Record<string, unknown>),
        dshCatalog: (p) =>
          this.call('agents.meta', 'dshCatalog', (p ?? {}) as unknown as Record<string, unknown>),
        renameSlot: (p) =>
          this.call('agents.meta', 'renameSlot', p as unknown as Record<string, unknown>),
        reparentSlot: (p) =>
          this.call('agents.meta', 'reparentSlot', p as unknown as Record<string, unknown>),
        exportSupervisionUm: (p) =>
          this.call('agents.meta', 'exportSupervisionUm', (p ?? {}) as unknown as Record<string, unknown>),
        syncSupervisionFromUm: (p) =>
          this.call('agents.meta', 'syncSupervisionFromUm', p as unknown as Record<string, unknown>),
        previewPrompt: (p) =>
          this.call('agents.meta', 'previewPrompt', (p ?? {}) as unknown as Record<string, unknown>),
      },
      dsh: {
        listProviders: (p) =>
          this.call('agents.dsh', 'listProviders', (p ?? {}) as unknown as Record<string, unknown>),
        setCredential: (p) =>
          this.call('agents.dsh', 'setCredential', p as unknown as Record<string, unknown>),
        probeProvider: (p) =>
          this.call('agents.dsh', 'probeProvider', p as unknown as Record<string, unknown>),
      },
    };
    this.pointer = {
      resolve: (p) => this.call('pointer', 'resolve', p as unknown as Record<string, unknown>),
      register: (p) => this.call('pointer', 'register', p as unknown as Record<string, unknown>),
      selfHeal: (p) => this.call('pointer', 'selfHeal', p as unknown as Record<string, unknown>),
      createAtom: (p) => this.call('pointer', 'createAtom', p as unknown as Record<string, unknown>),
      resolvePointer: (p) =>
        this.call('pointer', 'resolvePointer', p as unknown as Record<string, unknown>),
      compose: (p) => this.call('pointer', 'compose', p as unknown as Record<string, unknown>),
      decompose: (p) => this.call('pointer', 'decompose', p as unknown as Record<string, unknown>),
      whereUsed: (p) => this.call('pointer', 'whereUsed', p as unknown as Record<string, unknown>),
      ancestors: (p) => this.call('pointer', 'ancestors', p as unknown as Record<string, unknown>),
      link: (p) => this.call('pointer', 'link', p as unknown as Record<string, unknown>),
      cypher: (p) => this.call('pointer', 'cypher', p as unknown as Record<string, unknown>),
      sql: (p) => this.call('pointer', 'sql', p as unknown as Record<string, unknown>),
      canonicalize: (p) => this.call('pointer', 'canonicalize', p),
      compareCanonical: (p) => this.call('pointer', 'compareCanonical', p),
      findEquivalent: (p) =>
        this.call('pointer', 'findEquivalent', p as unknown as Record<string, unknown>),
      listProjections: (p) =>
        this.call('pointer', 'listProjections', p as unknown as Record<string, unknown>),
      project: (p) =>
        this.call('pointer', 'project', p as unknown as Record<string, unknown>),
    };
    this.cache = {
      get: (p) => this.call('cache', 'get', p as unknown as Record<string, unknown>),
      set: (p) => this.call('cache', 'set', p as unknown as Record<string, unknown>),
      getStats: () => this.call('cache', 'getStats', {}),
      invalidate: (p) => this.call('cache', 'invalidate', (p ?? {}) as unknown as Record<string, unknown>),
    };
    this.ptc = {
      execute: (p) => this.call('ptc', 'execute', p as unknown as Record<string, unknown>),
      health: () => this.call('ptc', 'health', {}),
      listSessions: () => this.call('ptc', 'listSessions', {}),
      inspectVars: (p) => this.call('ptc', 'inspectVars', (p ?? {}) as unknown as Record<string, unknown>),
      resetSession: (p) => this.call('ptc', 'resetSession', (p ?? {}) as unknown as Record<string, unknown>),
      closeSession: (p) => this.call('ptc', 'closeSession', (p ?? {}) as unknown as Record<string, unknown>),
    };
    this.lab = {
      health: () => this.call('lab', 'health', {}),
      listTraces: (p) => this.call('lab', 'listTraces', (p ?? {}) as unknown as Record<string, unknown>),
      recordTrace: (p) => this.call('lab', 'recordTrace', p as unknown as Record<string, unknown>),
      clearTraces: (p) => this.call('lab', 'clearTraces', (p ?? {}) as unknown as Record<string, unknown>),
      analytics: Object.assign(
        (p?: LabTraceFilter) =>
          this.call<LabAnalyticsReport>('lab', 'analytics', (p ?? {}) as unknown as Record<string, unknown>),
        {
          changeSeries: (p?: { days?: 7 | 14 | 30 }) =>
            this.call<LabChangeSeriesReport>('lab.analytics', 'changeSeries', (p ?? {}) as unknown as Record<string, unknown>),
        }
      ),
      kernels: {
        list: () => this.call('lab.kernels', 'list', {}),
        get: (p) => this.call('lab.kernels', 'get', p as unknown as Record<string, unknown>),
        upsert: (p) => this.call('lab.kernels', 'upsert', p as unknown as Record<string, unknown>),
        delete: (p) => this.call('lab.kernels', 'delete', p as unknown as Record<string, unknown>),
      },
      ptc: {
        exec: (p) => this.call('lab.ptc', 'exec', p as unknown as Record<string, unknown>),
      },
      listNotebooks: () => this.call('lab', 'listNotebooks', {}),
      openNotebook: (p) => this.call('lab', 'openNotebook', p as unknown as Record<string, unknown>),
      saveNotebook: (p) => this.call('lab', 'saveNotebook', p as unknown as Record<string, unknown>),
      executeCell: (p) => this.call('lab', 'executeCell', p as unknown as Record<string, unknown>),
      exportTracesAsNotebook: (p) =>
        this.call('lab', 'exportTracesAsNotebook', (p ?? {}) as unknown as Record<string, unknown>),
    };
    this.quote = {
      resolveDoi: (p) => this.call('quote', 'resolveDoi', p as unknown as Record<string, unknown>),
      resolveArxiv: (p) => this.call('quote', 'resolveArxiv', p as unknown as Record<string, unknown>),
      formatCitation: (p) => this.call('quote', 'formatCitation', p as unknown as Record<string, unknown>),
      upsertPaper: (p) => this.call('quote', 'upsertPaper', p as unknown as Record<string, unknown>),
      createExcerpt: (p) => this.call('quote', 'createExcerpt', p as unknown as Record<string, unknown>),
      getPaper: (p) => this.call('quote', 'getPaper', p as unknown as Record<string, unknown>),
      listExcerpts: (p) => this.call('quote', 'listExcerpts', (p ?? {}) as unknown as Record<string, unknown>),
      exportBibtex: (p) => this.call('quote', 'exportBibtex', (p ?? {}) as unknown as Record<string, unknown>),
      health: () => this.call('quote', 'health', {}),
    };
    this.office = {
      health: (p) => this.call('office', 'health', (p ?? {}) as unknown as Record<string, unknown>),
      convert: (p) => this.call('office', 'convert', p as unknown as Record<string, unknown>),
      inspect: (p) => this.call('office', 'inspect', p as unknown as Record<string, unknown>),
      renderPreview: (p) => this.call('office', 'renderPreview', p as unknown as Record<string, unknown>),
      parseDocument: (p) => this.call('office', 'parseDocument', p as unknown as Record<string, unknown>),
      indexToPointers: (p) => this.call('office', 'indexToPointers', p as unknown as Record<string, unknown>),
    };
    this.product = {
      info: () => this.call('product', 'info', {}),
      list: (p) => this.call('product', 'list', (p ?? {}) as unknown as Record<string, unknown>),
      read: (p) => this.call('product', 'read', p as unknown as Record<string, unknown>),
      bake: (p) => this.call('product', 'bake', p as unknown as Record<string, unknown>),
    };
    this.unidit = {
      extract: (p) => this.call('unidit', 'extract', p as unknown as Record<string, unknown>),
      bind: (p) => this.call('unidit', 'bind', p as unknown as Record<string, unknown>),
      listBindings: (p) =>
        this.call('unidit', 'listBindings', (p ?? {}) as unknown as Record<string, unknown>),
      checkStale: (p) =>
        this.call('unidit', 'checkStale', (p ?? {}) as unknown as Record<string, unknown>),
      sync: (p) => this.call('unidit', 'sync', (p ?? {}) as unknown as Record<string, unknown>),
      pushBack: (p) => this.call('unidit', 'pushBack', p as unknown as Record<string, unknown>),
      detach: (p) => this.call('unidit', 'detach', p as unknown as Record<string, unknown>),
      exportSidecar: (p) =>
        this.call('unidit', 'exportSidecar', (p ?? {}) as unknown as Record<string, unknown>),
      listClusters: () => this.call('unidit', 'listClusters', {}),
      propagateUnimap: (p) =>
        this.call('unidit', 'propagateUnimap', (p ?? {}) as unknown as Record<string, unknown>),
      updatePolicy: (p) =>
        this.call('unidit', 'updatePolicy', p as unknown as Record<string, unknown>),
      listShelf: (p) =>
        this.call('unidit', 'listShelf', (p ?? {}) as unknown as Record<string, unknown>),
      stageShelf: (p) =>
        this.call('unidit', 'stageShelf', p as unknown as Record<string, unknown>),
      pinShelf: (p) =>
        this.call('unidit', 'pinShelf', p as unknown as Record<string, unknown>),
      removeShelf: (p) =>
        this.call('unidit', 'removeShelf', p as unknown as Record<string, unknown>),
      clearShelf: (p) =>
        this.call('unidit', 'clearShelf', (p ?? {}) as unknown as Record<string, unknown>),
      types: {
        list: (p) =>
          this.call('unidit.types', 'list', (p ?? {}) as unknown as Record<string, unknown>),
        get: (p) => this.call('unidit.types', 'get', p as unknown as Record<string, unknown>),
        upsert: (p) =>
          this.call('unidit.types', 'upsert', p as unknown as Record<string, unknown>),
        delete: (p) =>
          this.call('unidit.types', 'delete', p as unknown as Record<string, unknown>),
        resetBuiltins: () => this.call('unidit.types', 'resetBuiltins', {}),
        project: (p) =>
          this.call('unidit.types', 'project', p as unknown as Record<string, unknown>),
        extract: (p) =>
          this.call('unidit.types', 'extract', p as unknown as Record<string, unknown>),
      },
      clusters: {
        exportUdc: (p) =>
          this.call(
            'unidit.clusters',
            'exportUdc',
            (p ?? {}) as unknown as Record<string, unknown>
          ),
      },
      umt: {
        get: () => this.call('unidit.umt', 'get', {}),
        save: (p) => this.call('unidit.umt', 'save', p as unknown as Record<string, unknown>),
      },
    };
    this.cards = {
      artifacts: {
        list: () => this.call('cards.artifacts', 'list', {}),
        get: (p) => this.call('cards.artifacts', 'get', p as unknown as Record<string, unknown>),
        upsert: (p) =>
          this.call('cards.artifacts', 'upsert', p as unknown as Record<string, unknown>),
        delete: (p) =>
          this.call('cards.artifacts', 'delete', p as unknown as Record<string, unknown>),
      },
    };
    this.storage = {
      zones: {
        list: (p) =>
          this.call('storage.zones', 'list', (p ?? {}) as unknown as Record<string, unknown>),
        ensure: (p) =>
          this.call('storage.zones', 'ensure', (p ?? {}) as unknown as Record<string, unknown>),
      },
      views: {
        list: () => this.call('storage.views', 'list', {}),
        get: (p) => this.call('storage.views', 'get', p as unknown as Record<string, unknown>),
        upsert: (p) =>
          this.call('storage.views', 'upsert', p as unknown as Record<string, unknown>),
        delete: (p) =>
          this.call('storage.views', 'delete', p as unknown as Record<string, unknown>),
        query: (p) =>
          this.call('storage.views', 'query', (p ?? {}) as unknown as Record<string, unknown>),
      },
      meta: {
        get: (p) => this.call('storage.meta', 'get', p as unknown as Record<string, unknown>),
        upsert: (p) =>
          this.call('storage.meta', 'upsert', p as unknown as Record<string, unknown>),
        delete: (p) =>
          this.call('storage.meta', 'delete', p as unknown as Record<string, unknown>),
        listKeys: () => this.call('storage.meta', 'listKeys', {}),
        patchField: (p) =>
          this.call('storage.meta', 'patchField', p as unknown as Record<string, unknown>),
      },
      schema: {
        get: () => this.call('storage.schema', 'get', {}),
        upsertField: (p) =>
          this.call('storage.schema', 'upsertField', p as unknown as Record<string, unknown>),
        deleteField: (p) =>
          this.call('storage.schema', 'deleteField', p as unknown as Record<string, unknown>),
      },
      mounts: {
        list: (p) =>
          this.call('storage.mounts', 'list', (p ?? {}) as unknown as Record<string, unknown>),
        upsert: (p) =>
          this.call('storage.mounts', 'upsert', p as unknown as Record<string, unknown>),
        add: (p) =>
          this.call('storage.mounts', 'add', p as unknown as Record<string, unknown>),
        update: (p) =>
          this.call('storage.mounts', 'update', p as unknown as Record<string, unknown>),
        delete: (p) =>
          this.call('storage.mounts', 'delete', p as unknown as Record<string, unknown>),
      },
      systemTables: {
        list: () => this.call('storage.systemTables', 'list', {}),
        query: (p) =>
          this.call('storage.systemTables', 'query', p as unknown as Record<string, unknown>),
        patchRow: (p) =>
          this.call('storage.systemTables', 'patchRow', p as unknown as Record<string, unknown>),
      },
      closure: {
        init: (p) => this.call('storage.closure', 'init', p as unknown as Record<string, unknown>),
        inspect: (p) =>
          this.call('storage.closure', 'inspect', p as unknown as Record<string, unknown>),
        resolve: (p) =>
          this.call('storage.closure', 'resolve', p as unknown as Record<string, unknown>),
        pin: (p) => this.call('storage.closure', 'pin', p as unknown as Record<string, unknown>),
        unpin: (p) =>
          this.call('storage.closure', 'unpin', p as unknown as Record<string, unknown>),
      },
    };
    this.time = {
      activities: {
        tree: (p) =>
          this.call('time', 'activities.tree', (p ?? {}) as unknown as Record<string, unknown>),
        create: (p) =>
          this.call('time', 'activities.create', p as unknown as Record<string, unknown>),
        update: (p) =>
          this.call('time', 'activities.update', p as unknown as Record<string, unknown>),
        delete: (p) =>
          this.call('time', 'activities.delete', p as unknown as Record<string, unknown>),
        setDefaultChild: (p) =>
          this.call('time', 'activities.setDefaultChild', p as unknown as Record<string, unknown>),
      },
      timetables: {
        list: () => this.call('time', 'timetables.list', {}),
        upsert: (p) =>
          this.call('time', 'timetables.upsert', p as unknown as Record<string, unknown>),
        delete: (p) =>
          this.call('time', 'timetables.delete', p as unknown as Record<string, unknown>),
      },
      clock: {
        status: () => this.call('time', 'clock.status', {}),
        start: (p) => this.call('time', 'clock.start', p as unknown as Record<string, unknown>),
        pause: () => this.call('time', 'clock.pause', {}),
        resume: () => this.call('time', 'clock.resume', {}),
        nextSegment: () => this.call('time', 'clock.nextSegment', {}),
        stop: (p) =>
          this.call('time', 'clock.stop', (p ?? {}) as unknown as Record<string, unknown>),
      },
      entries: {
        list: (p) =>
          this.call('time', 'entries.list', (p ?? {}) as unknown as Record<string, unknown>),
        delete: (p) =>
          this.call('time', 'entries.delete', p as unknown as Record<string, unknown>),
      },
      stats: {
        summary: (p) =>
          this.call('time', 'stats.summary', (p ?? {}) as unknown as Record<string, unknown>),
      },
      files: {
        sync: () => this.call('time', 'files.sync', {}),
      },
    };
    this.chem = {
      samples: {
        list: () => this.call('chem', 'samples.list', {}),
        get: (p) => this.call('chem', 'samples.get', p as unknown as Record<string, unknown>),
      },
      parse: (p) => this.call('chem', 'parse', p as unknown as Record<string, unknown>),
      emit: (p) => this.call('chem', 'emit', p as unknown as Record<string, unknown>),
      analyze: (p) => this.call('chem', 'analyze', p as unknown as Record<string, unknown>),
      measure: (p) => this.call('chem', 'measure', p as unknown as Record<string, unknown>),
      transform: {
        supercell: (p) =>
          this.call('chem', 'transform.supercell', p as unknown as Record<string, unknown>),
      },
    };
    this.system = {
      prepareShutdown: (p) =>
        this.call('system', 'prepareShutdown', (p ?? {}) as unknown as Record<string, unknown>),
      registerPage: (p) =>
        this.call('system', 'registerPage', p as unknown as Record<string, unknown>),
      unregisterPage: (p) =>
        this.call('system', 'unregisterPage', p as unknown as Record<string, unknown>),
      getSessionSnapshot: () => this.call('system', 'getSessionSnapshot', {}),
      ackSessionRestore: () => this.call('system', 'ackSessionRestore', {}),
      protocolInfo: () => this.call('system', 'protocolInfo', {}),
    };
  }

  /** 同进程 Direct 模式：直连 UniGateway 服务端实例（内存直连零序列化） */
  public static direct(gateway: UniGateway, options?: UniGatewayClientOptions): UniGatewayClient {
    return new UniGatewayClient((request) => gateway.handle(request), options);
  }

  /** 同进程单例模式：连接进程级共享网关 */
  public static shared(options?: UniGatewayClientOptions): UniGatewayClient {
    return new UniGatewayClient((request) => getSharedGateway().handle(request), options);
  }

  private nextRequestId(): string {
    clientRequestCounter += 1;
    return `clireq_${Date.now().toString(36)}_${clientRequestCounter}`;
  }

  /** 原始请求：返回完整网关响应（不抛错） */
  public async request(
    ns: string,
    method: string,
    params?: Record<string, unknown>
  ): Promise<GatewayResponse> {
    const request: GatewayRequest = {
      id: this.nextRequestId(),
      ns,
      method,
      params: params ?? {},
      ts: Date.now(),
    };
    if (this.defaults.client) request.client = this.defaults.client;
    if (this.defaults.token) request.auth = { token: this.defaults.token };
    return await this.transport(request);
  }

  /** 语义化调用：成功解包 result，失败抛 GatewayClientError */
  public async call<T = unknown>(
    ns: string,
    method: string,
    params?: Record<string, unknown>
  ): Promise<T> {
    const response = await this.request(ns, method, params);
    if (!response.ok) {
      throw new GatewayClientError(
        response.error?.code ?? 'INTERNAL',
        response.error?.message ?? '网关调用失败',
        response.error?.details,
        response
      );
    }
    return response.result as T;
  }
}

// ---------- 跨进程 IPC 桥与进程级单例 ----------

export interface GatewayIpcBridge {
  /** 客户端侧传输层（JSON 线格式序列化，可对接任意真实 IPC 通道） */
  readonly clientTransport: GatewayTransport;
  dispose(): void;
}

/**
 * 创建跨进程 IPC 桥：
 * 请求/响应均经 JSON 线格式往返（等价真实 IPC 通道的结构化克隆语义），
 * 用于验证网关契约在跨进程投递下的无损透传。
 */
export function createIpcBridge(gateway: UniGateway): GatewayIpcBridge {
  let active = true;
  const clientTransport: GatewayTransport = async (request) => {
    if (!active) throw new Error('IPC bridge already disposed');
    const wire = JSON.parse(JSON.stringify(request)) as GatewayRequest;
    const response = await gateway.handle(wire);
    return JSON.parse(JSON.stringify(response)) as GatewayResponse;
  };
  return {
    clientTransport,
    dispose: () => {
      active = false;
    },
  };
}

let sharedGateway: UniGateway | undefined;

/** 进程级共享网关（同进程 Direct 单例） */
export function getSharedGateway(): UniGateway {
  if (!sharedGateway) {
    throw new Error('共享网关尚未初始化：请先 setSharedGateway 或 getOrCreateSharedGateway');
  }
  return sharedGateway;
}

export async function getOrCreateSharedGateway(
  options: Parameters<typeof UniGateway.createDefault>[0] = {}
): Promise<UniGateway> {
  if (!sharedGateway) {
    sharedGateway = await UniGateway.createDefault(options);
  }
  return sharedGateway;
}

export function setSharedGateway(gateway: UniGateway): void {
  sharedGateway = gateway;
}

export function resetSharedGateway(): void {
  sharedGateway = undefined;
}

export * from './typedSelection.js';

export * from './typedConstruction.js';
