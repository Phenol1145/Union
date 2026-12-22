/**
 * @uni/gateway-client - UniGateway 线协议契约（纯类型，零运行时依赖）
 *
 * 与 packages/uniengine/src/gateway 的 GatewayRequest/GatewayResponse 结构保持一致，
 * 但不引入任何 Node 依赖，可在浏览器 / VSCode Webview / 扩展宿主中直接使用。
 */

export type GatewayErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'METHOD_NOT_FOUND'
  | 'INVALID_PARAMS'
  | 'CONFLICT'
  | 'TIMEOUT'
  | 'INTERNAL'
  /** 客户端侧扩展码：网络不可达 / 超时 / 响应不可解析 */
  | 'NETWORK_ERROR';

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

/** 客户端统一错误：携带网关错误码（含 NETWORK_ERROR 扩展码）与原始响应 */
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

// ---------- 命名空间 API 结构类型（服务端返回契约的前端镜像） ----------

/** .um 文件包装（version/app/document...） */
export interface UmFile {
  version?: string;
  app?: string;
  created?: number;
  modified?: number;
  document?: Record<string, unknown> & {
    id?: string;
    name?: string;
    root?: unknown;
  };
  [key: string]: unknown;
}

export interface VaultListEntry {
  name: string;
  /** vault 相对路径（目录为目录路径，导图为文件路径，正斜杠分隔） */
  path: string;
  kind: 'map' | 'folder';
  mtimeMs: number;
}

export interface VaultInfo {
  root: string;
  workspaceRoot?: string;
  materialsRoot?: string;
  productRoot?: string;
  name: string;
  initialized: boolean;
  mapCount: number;
}

/** 服务端全局注册表中的已知 Vault（vault.listVaults 返回项） */
export interface VaultRegistryItem {
  id: string;
  name: string;
  /** 服务端本地绝对路径 */
  path: string;
  lastOpened: number;
  /** 是否为服务端当前挂载的 Vault */
  current?: boolean;
}

/** vault.switchVault 请求参数 */
export interface SwitchVaultParams {
  path?: string;
  root?: string;
  name?: string;
  materialsRoot?: string;
  productRoot?: string;
}

/** vault.switchVault 返回项 */
export interface VaultSwitchResult {
  root: string;
  workspaceRoot?: string;
  materialsRoot?: string;
  productRoot?: string;
  name: string;
  mapCount: number;
}

/** dataset.* 虚拟文件夹条目（.sort 系统索引 + 用户自建分组，服务端 vaultIndex 镜像） */
export interface VirtualFolderItemRef {
  category: string;
  id: string;
}

export interface VirtualFolderEntry {
  /** '.sort'（系统）或 uuid/slug（用户自建） */
  id: string;
  name: string;
  /** true 表示系统保留虚拟文件夹（.sort） */
  system?: boolean;
  items: VirtualFolderItemRef[];
  createdAt: number;
  updatedAt: number;
}

/** vault.importFolder 返回项（含 .sort 索引库 id） */
export interface VaultImportResult extends VaultSwitchResult {
  /** 与 Vault 同名的 .sort TableDB id */
  tableId: string;
  /** 与 Vault 同名的 .sort GraphDB id */
  graphId: string;
  /** .sort 索引覆盖的条目数（folder/map/db） */
  indexedItems: number;
  /** 本次导入是否创建了根概览导图 */
  createdRootMap?: boolean;
  /** 是否已切换为服务端活跃 Vault */
  switched: boolean;
}

/** dataset.rebuildVaultIndex 返回项 */
export interface VaultIndexResult {
  vaultName: string;
  tableId: string;
  graphId: string;
  indexedItems: number;
}

export interface SourceSlice {
  lines: string[];
  /** Exact selected text, including original terminators. Absent on older gateways. */
  source?: string;
  mtimeMs: number;
}

// ---------- Pointer Kernel / Vault Kernel 对齐契约（Phase 1 & 2，纯类型镜像） ----------

export type SqlScalar = string | number | boolean | null;
export type SqlParams = SqlScalar[] | Record<string, SqlScalar>;

export interface PointerNode {
  id: string;
  kind: string;
  label: string;
  props: Record<string, unknown>;
  contentHash: string | null;
  canonicalHash?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PointerEdge {
  id: string;
  srcId: string;
  dstId: string;
  relType: string;
  orderIndex: number | null;
  props: Record<string, unknown>;
  scopePointerId: string | null;
  createdAt: number;
}

export interface CreateAtomInput {
  kind: string;
  label: string;
  props?: Record<string, unknown>;
  contentHash?: string | null;
  canonicalHash?: string | null;
  alias?: string;
  aliases?: string[];
}

export interface ComposeMemberSpec {
  id: string;
  orderIndex?: number;
  props?: Record<string, unknown>;
}

export interface ComposeInternalEdgeSpec {
  src: string;
  dst: string;
  relType: string;
  props?: Record<string, unknown>;
  orderIndex?: number;
}

export interface ComposeInput {
  existingId?: string;
  kind: string;
  label: string;
  members: Array<string | ComposeMemberSpec>;
  internalEdges?: ComposeInternalEdgeSpec[];
  props?: Record<string, unknown>;
  contentHash?: string | null;
  canonicalHash?: string | null;
  alias?: string;
  aliases?: string[];
  replaceMembers?: boolean;
}

export interface DecomposeMemberEntry {
  node: PointerNode;
  orderIndex: number;
  edgeId: string;
  props: Record<string, unknown>;
}

export interface DecomposeResult {
  root: PointerNode;
  members: DecomposeMemberEntry[];
  internalEdges: PointerEdge[];
  children?: Record<string, DecomposeResult>;
}

export interface DecomposeOptions {
  depth?: number | 'full';
}

export interface SyncVaultOptions {
  ignore?: string[];
  replaceDefaultIgnore?: boolean;
}

export interface HealedRenameEntry {
  pointerId: string;
  from: string;
  to: string;
  contentHash: string;
}

export interface SyncVaultResult {
  rootPointerId: string;
  dirsSynced: number;
  filesSynced: number;
  created: number;
  updated: number;
  healedRenames: HealedRenameEntry[];
  removedAliases: string[];
}

export type CanonicalKind = 'unimap' | 'unicards' | 'quiver' | 'markdown' | 'code';
export type CanonicalLevel = 'L1' | 'L2' | 'L3';

export interface CanonicalResult {
  kind: CanonicalKind;
  level: CanonicalLevel;
  canonicalForm: unknown;
  canonicalJson: string;
  canonicalHash: string;
  stats: {
    objectCount: number;
    morphismCount: number;
  };
}

export interface CategorizedFileGraph {
  fileKind: 'markdown' | 'code' | 'unimap';
  nodes: Array<{
    key: string;
    kind: string;
    label: string;
    props?: Record<string, unknown>;
    canonicalHash?: string | null;
    orderIndex?: number;
    parentKey?: string;
  }>;
  edges: Array<{
    src: string;
    dst: string;
    relType: string;
    layer: 'syn' | 'sem';
    props?: Record<string, unknown>;
    orderIndex?: number;
  }>;
  synEdges: Array<{
    src: string;
    dst: string;
    relType: string;
    layer: 'syn' | 'sem';
    props?: Record<string, unknown>;
    orderIndex?: number;
  }>;
  semEdges: Array<{
    src: string;
    dst: string;
    relType: string;
    layer: 'syn' | 'sem';
    props?: Record<string, unknown>;
    orderIndex?: number;
  }>;
}

export interface CanonicalizeInput {
  kind?: CanonicalKind | 'auto';
  content?: string;
  input?: unknown;
  relPath?: string;
  filePath?: string;
  language?: 'ts' | 'js';
  level?: CanonicalLevel;
  defaultOrdering?: 'unordered' | 'ordered';
  includeDeckScope?: boolean;
  includeGraph?: boolean;
  notes?: unknown[];
}

export interface CompareCanonicalInput {
  a: unknown;
  b: unknown;
  kind?: CanonicalKind | 'auto';
  level?: CanonicalLevel;
  language?: 'ts' | 'js';
  defaultOrdering?: 'unordered' | 'ordered';
  includeDeckScope?: boolean;
}

export interface CompareCanonicalResult {
  equivalent: boolean;
  hashA: string;
  hashB: string;
  resultA?: CanonicalResult;
  resultB?: CanonicalResult;
}

export interface FindEquivalentInput {
  canonicalHash?: string;
  idOrAlias?: string;
  relPath?: string;
  content?: string;
  input?: unknown;
  kind?: CanonicalKind | 'auto';
  level?: CanonicalLevel;
  language?: 'ts' | 'js';
}

export interface FindEquivalentResult {
  canonicalHash: string;
  matches: PointerNode[];
  count: number;
}

export interface CategorizeFileInput {
  relPath: string;
  level?: CanonicalLevel;
  defaultOrdering?: 'unordered' | 'ordered';
  syncIfMissing?: boolean;
}

export interface CategorizeFileResult {
  relPath: string;
  fileUri: string;
  filePointerId: string;
  canonical: CanonicalResult;
  graph: CategorizedFileGraph;
  nodeCount: number;
  edgeCount: number;
  decomposed: DecomposeResult;
}

export interface VaultApi {
  read(params: { file: string }): Promise<UmFile>;
  write(params: { file: string; document: unknown }): Promise<{ file: string; hash: string }>;
  list(params?: { dir?: string }): Promise<string[]>;
  /** 直系子项清单（含文件夹与 mtime），供树视图逐层懒加载 */
  listEntries(params?: { dir?: string }): Promise<VaultListEntry[]>;
  splitToFolder(params: {
    file: string;
    nodeId: string;
    targetParentDir?: string;
  }): Promise<{ folderPath: string; folderName: string; createdFiles: string[] }>;
  folderToMap(params: { dir: string; mapName?: string }): Promise<{ file: string; document: unknown }>;
  rename(params: { file: string; newName: string }): Promise<{ from: string; to: string }>;
  /** 跨目录移动导图（vault 相对路径） */
  move(params: { file: string; targetDir: string }): Promise<{ from: string; to: string }>;
  delete(params: { file: string }): Promise<{ file: string; deleted: boolean }>;
  /** 冲突防护另存副本：`<原名>.conflict-<时间戳><扩展名>` */
  writeConflictCopy(params: { file: string; document: unknown }): Promise<{ file: string }>;
  /** 直读 .um / .olook 原始文本（DSL 或旧版 JSON；FileSystemProvider / 纯文本模式用） */
  readText(params: { file: string }): Promise<{ file: string; text: string }>;
  /** 直写 .um / .olook 文本：服务端 parseUmFile 结构校验 + 原子落盘 + 自写抑制 */
  writeText(params: { file: string; text: string }): Promise<{ file: string; hash: string }>;
  ensureFolder(params: { dir: string }): Promise<{ dir: string }>;
  deleteFolder(params: { dir: string }): Promise<{ dir: string; deleted: boolean }>;
  /** 重命名任意 vault 内条目（导图或文件夹） */
  renameEntry(params: { path: string; newName: string }): Promise<{ from: string; to: string }>;
  /** vault 元信息（远端根路径 / 名称 / 导图数量） */
  info(): Promise<VaultInfo>;
  /** 列出服务端全局注册表中的全部已知 Vault（当前挂载项标记 current） */
  listVaults(): Promise<VaultRegistryItem[]>;
  /** 切换服务端挂载的 Vault（动态打开并初始化新路径，全端联动刷新） */
  switchVault(params: SwitchVaultParams): Promise<VaultSwitchResult>;
  /** 基于文件夹导入 Vault（初始化 + 扫描 + 可选根导图 + .sort 索引；switchTo !== false 时切换活跃 Vault） */
  importFolder(params: {
    path: string;
    name?: string;
    switchTo?: boolean;
    createRootMap?: boolean;
  }): Promise<VaultImportResult>;
  /** 只读读取 vault 内文本文件行切片（CodeBlock View 源码快照） */
  readSourceSlice(params: { path: string; startLine: number; endLine: number }): Promise<SourceSlice>;
  /** 将当前 Vault 目录树与文件同步对齐至 Pointer Kernel */
  syncPointers(params?: SyncVaultOptions): Promise<SyncVaultResult>;
  /** 语法文本范畴化与标准型计算，写入 canonical_hash 并物化文件内子图 */
  categorizeFile(params: CategorizeFileInput): Promise<CategorizeFileResult>;
}

/** dataset.syncZotero 返回项（服务端 SyncZoteroResult 镜像） */
export interface ZoteroSyncResult {
  id: string;
  /** 主落盘路径（vault 相对，如 .unimap/datasets/literature/papers.json） */
  file: string;
  /** DatasetHub 规范落盘路径（含变更事件广播） */
  hubFile?: string;
  count: number;
  mode: 'api' | 'sqlite';
  version: number;
  syncedAt: number;
  collection?: string;
  [key: string]: unknown;
}

/** dataset.zoteroHealth 返回项（Local API / sqlite 双通道可用性报告） */
export interface ZoteroHealthReport {
  ok: boolean;
  mode: 'api' | 'sqlite' | 'unavailable';
  apiAlive: boolean;
  sqliteAvailable: boolean;
  apiBaseUrl?: string;
  sqlitePath?: string;
  message: string;
  [key: string]: unknown;
}

export interface DatasetSyncFilesResult {
  tablesWritten: number;
  graphsWritten: number;
  imported: number;
  files: string[];
}

export interface DatasetApi {
  list(params?: { category?: string }): Promise<unknown[]>;
  read(params: { category: string; id: string }): Promise<unknown>;
  get(params: { category: string; id: string }): Promise<unknown>;
  save(params: { category: string; id: string; data: unknown }): Promise<{
    id: string;
    pointerId?: string;
    filePath?: string;
  }>;
  delete(params: { category: string; id: string }): Promise<{ id: string; deleted: boolean }>;
  /** 双向同步 SQLite tables/graphs 与磁盘 .ustd/.usgd 拆分文件产物 */
  syncFiles(params?: Record<string, never>): Promise<DatasetSyncFilesResult>;
  /**
   * 从本地 Zotero 仓库同步文献为 PapersDataset（literature / papers）：
   * Local API 优先，未启动自动降级 sqlite 直读，落盘并广播 dataset 变更事件。
   */
  syncZotero(params?: { collection?: string; limit?: number }): Promise<ZoteroSyncResult>;
  /** Zotero 双通道健康探活 */
  zoteroHealth(): Promise<ZoteroHealthReport>;
  /** 虚拟文件夹清单（自动确保当前 Vault 拥有 .sort 与同名 TableDB + GraphDB） */
  listVirtualFolders(params?: Record<string, never>): Promise<{
    vaultName: string;
    folders: VirtualFolderEntry[];
  }>;
  /** 新建用户虚拟文件夹（拒绝空名 / 重名 / 系统保留 .sort） */
  createVirtualFolder(params: { name: string }): Promise<{ folder: VirtualFolderEntry }>;
  /** 把 DB/Vault 数据项放入虚拟文件夹 */
  assignVirtualFolder(params: {
    folderId: string;
    category: string;
    id: string;
  }): Promise<{ folders: VirtualFolderEntry[] }>;
  /** 从虚拟文件夹移除数据项引用 */
  removeFromVirtualFolder(params: {
    folderId: string;
    category: string;
    id: string;
  }): Promise<{ folders: VirtualFolderEntry[] }>;
  /** 重建当前 Vault 的 .sort 索引（同名 TableDB + GraphDB 全量刷新） */
  rebuildVaultIndex(params?: Record<string, never>): Promise<VaultIndexResult>;
  /** Unidata 只读 SQL / openCypher 查询控制台 */
  queryConsole(params: DatasetQueryConsoleInput): Promise<DatasetQueryConsoleResult>;
}

export interface DatasetQueryConsoleInput {
  mode: 'sql' | 'cypher';
  query: string;
  limit?: number;
  params?: SqlParams | Record<string, unknown>;
}

export interface DatasetQueryConsoleResult {
  columns: string[];
  rows: unknown[][];
  rowCount: number;
  durationMs: number;
  mode: 'sql' | 'cypher';
}

export interface TableQuery {
  id: string;
  rowFilter?: Record<string, unknown>;
  columns?: string[];
  sort?: { columnKey: string; direction?: 'asc' | 'desc' };
  limit?: number;
}

export interface TableQueryResult {
  id: string;
  columns?: unknown;
  rows?: unknown[];
  totalCount?: number;
  [key: string]: unknown;
}

export interface DbApi {
  queryTable(params: TableQuery): Promise<TableQueryResult>;
  saveTable(params: { item: unknown }): Promise<{ id: string; version: number }>;
  queryMemory(params?: Record<string, unknown>): Promise<unknown[]>;
  writeMemory(params: Record<string, unknown>): Promise<unknown>;
  archiveMemory(params: { id: string; retentionMs?: number }): Promise<{ ok: boolean }>;
}

export interface GanttSpan {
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

/** agents.listArchived 返回项：丢失缓冲区（Lost Buffer）中的归档会话视图 */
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

// ---------- agents.* 多轮对话会话（Conversational Session）契约 ----------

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

/** agents.createSession 返回项 */
export interface AgentCreateSessionResult {
  agentId: string;
  taskId: string;
  status: string;
  typeName: string;
  displayName: string;
  objective?: string;
  messages: AgentChatMessage[];
}

/** agents.getMessages / sendMessage 返回的会话消息快照 */
export interface AgentSessionSnapshot {
  agentId: string;
  status: string;
  displayName: string;
  messages: AgentChatMessage[];
}

/** agents.sendMessage 结果：prompt 模式附带 reply；steer 模式即时确认 */
export interface AgentSendMessageResult {
  ok: boolean;
  mode: 'prompt' | 'steer';
  status: string;
  reply?: string;
  messages: AgentChatMessage[];
}

// ---------- agents.meta* Session Meta-Operations + Actor 监督树 + PID 0 契约 ----------

export type MetaUrgency = 'immediate' | 'step' | 'turn';
export type MetaCompactStrategy = 'identity' | 'agentic' | 'pointer_fold';
export type MetaSlotStatus =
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
export type MetaPid0RepairAction = 'recover' | 'rollback' | 'reset_env';

export interface MetaSessionModelSpec {
  provider: string;
  modelId: string;
  thinking?: 'off' | 'low' | 'medium' | 'high';
}

export interface MetaSessionEnvSpec {
  skills: string[];
  plugins: string[];
  mcpServers: string[];
  tools: string[];
}

export interface MetaSessionSpec {
  model: MetaSessionModelSpec;
  env: MetaSessionEnvSpec;
  systemPrompt?: string;
}

export interface MetaSessionSpecPatch {
  model?: Partial<MetaSessionModelSpec>;
  env?: Partial<MetaSessionEnvSpec>;
  systemPrompt?: string;
}

export interface MetaRestartPolicy {
  strategy: 'one_for_one' | 'temporary';
  maxRestarts: number;
  windowMs: number;
}

export interface MetaQueuedDelivery {
  id: string;
  content: string;
  role: MetaMessageRole;
  urgency: MetaUrgency;
  sender?: string;
  stepDelayMs?: number;
  enqueuedAt: number;
}

export interface MetaSessionMessage {
  id: string;
  role: MetaMessageRole;
  content: string;
  sender?: string;
  step?: 'thinking' | 'tool_call' | 'responding' | 'seed' | 'supervision' | 'control';
  urgency?: MetaUrgency;
  pointerIds?: string[];
  aborted?: boolean;
  timestamp: number;
}

export interface MetaSessionSlot {
  slotId: string;
  name: string;
  parentSlotId?: string;
  activeEpochId: string;
  status: MetaSlotStatus;
  restartPolicy: MetaRestartPolicy;
  restartTimestamps: number[];
  mailbox: MetaQueuedDelivery[];
  pendingStop?: MetaUrgency;
  pointerId?: string;
  createdAt: number;
  updatedAt: number;
  archivedAt?: number | null;
}

export interface MetaSessionEpoch {
  epochId: string;
  slotId: string;
  epochNumber: number;
  spec: MetaSessionSpec;
  messages: MetaSessionMessage[];
  archived: boolean;
  supersedesEpochId?: string;
  forkedFromEpochId?: string;
  compactStrategy?: MetaCompactStrategy;
  compactSummary?: string;
  preservedPointers?: string[];
  pointerId?: string;
  createdAt: number;
  archivedAt?: number;
}

export interface MetaSupervisionEvent {
  eventId: string;
  slotId: string;
  parentSlotId?: string;
  kind:
    | 'SPAWN'
    | 'TRANSFORM'
    | 'FORK'
    | 'RENAME'
    | 'REPARENT'
    | 'CRASH'
    | 'EXIT_SIGNAL'
    | 'AUTO_RESTART'
    | 'RESTART_LIMIT_EXCEEDED'
    | 'PID0_REPAIR';
  summary: string;
  details?: Record<string, unknown>;
  timestamp: number;
}

export interface MetaSlotSummary {
  slot: MetaSessionSlot;
  activeEpoch: MetaSessionEpoch;
  epochCount: number;
  archivedEpochCount: number;
  childSlotIds: string[];
}

export interface MetaSlotDetail {
  slot: MetaSessionSlot;
  activeEpoch: MetaSessionEpoch;
  archivedEpochs: MetaSessionEpoch[];
  allEpochs: MetaSessionEpoch[];
  supervisionEvents: MetaSupervisionEvent[];
  childSlots: MetaSessionSlot[];
}

export interface MetaDeliverResult {
  deliveryId: string;
  slotId: string;
  activeEpochId: string;
  urgency: MetaUrgency;
  disposition:
    | 'started'
    | 'preempted_immediate'
    | 'queued_step'
    | 'queued_turn'
    | 'buffered_mailbox';
  slot: MetaSessionSlot;
  activeEpoch: MetaSessionEpoch;
}

export interface MetaStopResult {
  slotId: string;
  urgency: MetaUrgency;
  wasRunning: boolean;
  status: MetaSlotStatus;
  stoppedAtStep?: string;
  slot: MetaSessionSlot;
  activeEpoch: MetaSessionEpoch;
}

export interface MetaCompactResult {
  sourceEpochId: string;
  slotId: string;
  strategy: MetaCompactStrategy;
  summary: string;
  seedMessages: MetaSessionMessage[];
  droppedCount: number;
  preservedPointers: string[];
}

export interface MetaTransformResult {
  slot: MetaSessionSlot;
  previousEpoch: MetaSessionEpoch;
  activeEpoch: MetaSessionEpoch;
  compact: MetaCompactResult;
  drainedMailboxCount: number;
}

export interface MetaForkResult {
  slot: MetaSessionSlot;
  epoch: MetaSessionEpoch;
  sourceEpochId: string;
  compact: MetaCompactResult;
}

export interface MetaSimulateCrashResult {
  crashedSlotId: string;
  reason: string;
  lastEpochId: string;
  action: 'auto_restarted' | 'limit_exceeded' | 'remained_crashed';
  restartCountInWindow: number;
  parentNotified: boolean;
  slot: MetaSessionSlot;
  activeEpoch: MetaSessionEpoch;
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

export interface DshSwitchSlotResult {
  ok: boolean;
  rolledBack: boolean;
  activeSlot: DshSlotId;
  targetSlot: DshSlotId;
  error?: string;
  status: DshStatusSnapshot;
}

export interface ExportSupervisionUmResult {
  umText: string;
  slotCount: number;
}

export interface SyncSupervisionFromUmResult {
  created: MetaSessionSlot[];
  updated: MetaSessionSlot[];
  reparented: MetaSessionSlot[];
}

export interface DshModelCatalogItem {
  id: string;
  name: string;
  baseUrl: string;
  api: string;
}

export interface DshProviderCatalogItem {
  id: string;
  name: string;
  baseUrl: string;
  api: string;
  apiKeyEnvVar: string;
  models: DshModelCatalogItem[];
}

export interface DshCatalogResult {
  source: 'dsh-pi-ai' | 'fallback';
  providersCount: number;
  providers: DshProviderCatalogItem[];
}

export interface AgentsMetaApi {
  dshInfo(params?: {}): Promise<DshStatusSnapshot>;
  dshProbe(params?: { slot?: DshSlotId; force?: boolean }): Promise<{
    ok: boolean;
    slot: DshSlotId;
    probe?: DshSlotProbeResult;
    status: DshStatusSnapshot;
  }>;
  dshSwitchSlot(params: { targetSlot: DshSlotId }): Promise<DshSwitchSlotResult>;
  dshCatalog(params?: { provider?: string; forceReload?: boolean }): Promise<DshCatalogResult>;
  renameSlot(params: { slotId: string; name: string }): Promise<MetaSessionSlot>;
  reparentSlot(params: { slotId: string; parentSlotId: string | null }): Promise<MetaSessionSlot>;
  exportSupervisionUm(params?: {}): Promise<ExportSupervisionUmResult>;
  syncSupervisionFromUm(params: { umText: string }): Promise<SyncSupervisionFromUmResult>;
}

export interface MetaPid0HealthReport {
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
    status: MetaSlotStatus;
    activeEpochNumber: number;
    modelId: string;
    restartCountInWindow: number;
    maxRestarts: number;
  }>;
  recentEvents: MetaSupervisionEvent[];
  checkedAt: number;
}

export interface MetaPid0RepairResult {
  ok: boolean;
  slotId: string;
  action: MetaPid0RepairAction;
  rolledBackToEpochId?: string;
  slot: MetaSessionSlot;
  activeEpoch: MetaSessionEpoch;
}

export interface AgentsApi {
  dispatch(params: {
    typeName: string;
    objective?: string;
    prompt?: string;
    driver?: 'pi-agent';
    awaitRun?: boolean;
  }): Promise<{
    agentId: string;
    taskId: string;
    status: string;
    typeName: string;
    displayName: string;
    objective?: string;
    run?: Record<string, unknown>;
  }>;
  getStatus(params: { agentId: string }): Promise<{
    agentId: string;
    exists: boolean;
    status?: string;
    currentObjective?: string;
    lastActiveMs?: number;
    taskId?: string;
  }>;
  terminate(params: { agentId: string }): Promise<{ ok: boolean; agentId: string }>;
  getTelemetry(params?: { agentId?: string }): Promise<{
    sessions?: AgentTelemetrySessionView[];
    global?: GlobalTelemetryStats;
  }>;
  /** 归档会话入丢失缓冲区（保留期 retentionMs，默认 7 天；保留期内可查看与恢复） */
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
  /** 列出可交互调度的实体规格摘要（能力面 + 模型配置） */
  listTypes(params?: {}): Promise<{ types: AgentTypeSummary[] }>;
  /** 创建交互式对话会话（无 objective → IDLE 待命；带 objective → 首轮运行） */
  createSession(params: {
    typeName: string;
    displayName?: string;
    objective?: string;
    systemPrompt?: string;
    driver?: 'pi-agent';
  }): Promise<AgentCreateSessionResult>;
  /** 重命名会话（同步实体与遥测显示名；不存在抛 NOT_FOUND） */
  renameSession(params: { agentId: string; displayName: string }): Promise<{
    ok: boolean;
    agentId: string;
    displayName: string;
  }>;
  /** 读取会话对话转写（user / assistant / system / tool / steer） */
  getMessages(params: { agentId: string }): Promise<AgentSessionSnapshot>;
  /** 发送对话消息：IDLE/PAUSED → 常规对话轮；BUSY → 中途插话（steer） */
  sendMessage(params: {
    agentId: string;
    content: string;
    mode?: 'prompt' | 'steer';
  }): Promise<AgentSendMessageResult>;
  // ---------- Session Meta-Operations + Actor 监督树 + PID 0 ----------
  metaListSlots(params?: {}): Promise<{ slots: MetaSlotSummary[] }>;
  metaGetSlot(params: { slotId: string }): Promise<MetaSlotDetail>;
  metaSpawnSlot(params: {
    name: string;
    parentSlotId?: string;
    spec?: MetaSessionSpecPatch;
    initialMessages?: Array<{ role?: MetaMessageRole; content: string; sender?: string }>;
    restartPolicy?: Partial<MetaRestartPolicy>;
  }): Promise<{ slot: MetaSessionSlot; epoch: MetaSessionEpoch }>;
  metaDeliver(params: {
    slotId: string;
    content: string;
    role?: MetaMessageRole;
    urgency?: MetaUrgency;
    sender?: string;
    stepDelayMs?: number;
    awaitRun?: boolean;
    llmConfig?: { baseUrl: string; apiKey?: string; headers?: Record<string, string>; timeoutMs?: number };
  }): Promise<MetaDeliverResult>;
  metaStop(params: {
    slotId: string;
    urgency?: MetaUrgency;
    reason?: string;
  }): Promise<MetaStopResult>;
  metaCompact(params: {
    sourceId: string;
    strategy?: MetaCompactStrategy;
    instructions?: string;
  }): Promise<MetaCompactResult>;
  metaTransform(params: {
    slotId: string;
    specPatch: MetaSessionSpecPatch;
    stopUrgency?: MetaUrgency;
    compactStrategy?: MetaCompactStrategy;
    compactInstructions?: string;
    actor?: MetaActor;
    approved?: boolean;
  }): Promise<MetaTransformResult>;
  metaFork(params: {
    sourceId: string;
    name?: string;
    parentSlotId?: string;
    specPatch?: MetaSessionSpecPatch;
    compactStrategy?: MetaCompactStrategy;
    compactInstructions?: string;
    restartPolicy?: Partial<MetaRestartPolicy>;
  }): Promise<MetaForkResult>;
  metaSimulateCrash(params: {
    slotId: string;
    reason?: string;
  }): Promise<MetaSimulateCrashResult>;
  metaPid0Status(params?: {}): Promise<MetaPid0HealthReport>;
  metaPid0Repair(params: {
    slotId: string;
    action?: MetaPid0RepairAction;
    reason?: string;
  }): Promise<MetaPid0RepairResult>;
  metaTrim(params: {
    slotId: string;
    keepUntilMessageId?: string;
    dropRange?: { fromId: string; toId: string };
    reason?: string;
    actor?: MetaActor;
  }): Promise<MetaTrimResult>;
  metaCompactRange(params: {
    slotId: string;
    fromId?: string;
    toId?: string;
    strategy?: MetaCompactStrategy;
    instruction?: string;
    dryRun?: boolean;
    actor?: MetaActor;
  }): Promise<MetaCompactRangeResult>;
  metaForkAt(params: {
    slotId: string;
    epochId?: string;
    messageId: string;
    name?: string;
    parentSlotId?: string;
    specPatch?: MetaSessionSpecPatch;
    compactStrategy?: MetaCompactStrategy;
    compactInstructions?: string;
    actor?: MetaActor;
  }): Promise<MetaForkAtResult>;
  sessions: AgentsSessionsApi;
  meta: AgentsMetaApi;
  /** DSH 微内核管理面（agents.dsh.* 命名空间：状态/探测/切槽/安装/更新/诊断 + 预设/插件/技能/patch） */
  dsh: AgentsDshApi;
}

export interface MetaSessionBrowseEntry {
  slotId: string;
  name: string;
  parentSlotId: string | null;
  rootSlotId: string;
  depth: number;
  status: MetaSlotStatus;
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

export interface MetaListSessionsResult {
  sessions: MetaSessionBrowseEntry[];
  total: number;
  nextCursor: string | null;
}

export interface MetaSessionMessageEntry {
  id: string;
  index: number;
  role: MetaMessageRole;
  content: string;
  preview: string;
  step?: 'thinking' | 'tool_call' | 'responding' | 'seed' | 'supervision' | 'control';
  sender?: string;
  pointerIds?: string[];
  aborted?: boolean;
  timestamp: number;
  tokenEstimate: number;
}

export interface MetaSessionTimelineDetail {
  slot: MetaSessionSlot;
  epoch: MetaSessionEpoch;
  isActiveEpoch: boolean;
  messages: MetaSessionMessageEntry[];
  totalTokensEstimate: number;
  allEpochs: Array<{
    epochId: string;
    epochNumber: number;
    archived: boolean;
    messageCount: number;
    compactStrategy?: MetaCompactStrategy;
    supersedesEpochId?: string;
    forkedFromEpochId?: string;
    createdAt: number;
    archivedAt?: number;
  }>;
  supervisionEvents: MetaSupervisionEvent[];
}

export interface MetaTrimResult {
  slot: MetaSessionSlot;
  previousEpoch: MetaSessionEpoch;
  activeEpoch: MetaSessionEpoch;
  keptCount: number;
  droppedCount: number;
  tokensBefore: number;
  tokensAfter: number;
}

export interface MetaCompactRangeResult {
  slotId: string;
  sourceEpochId: string;
  strategy: MetaCompactStrategy;
  dryRun: boolean;
  summary: string;
  compactedCount: number;
  keptBeforeCount: number;
  keptAfterCount: number;
  tokensBefore: number;
  tokensAfter: number;
  preservedPointers: string[];
  slot?: MetaSessionSlot;
  previousEpoch?: MetaSessionEpoch;
  activeEpoch?: MetaSessionEpoch;
}

export interface MetaForkAtResult extends MetaForkResult {
  forkedAtMessageId: string;
  keptMessageCount: number;
}

export interface MetaResumeSessionResult {
  slot: MetaSessionSlot;
  activeEpoch: MetaSessionEpoch;
  restored: boolean;
}

export interface AgentsSessionsApi {
  list(params?: {
    query?: string;
    includeArchived?: boolean;
    limit?: number;
    cursor?: string;
  }): Promise<MetaListSessionsResult>;
  get(params: { slotId?: string; epochId?: string }): Promise<MetaSessionTimelineDetail>;
  resume(params: { slotId: string }): Promise<MetaResumeSessionResult>;
}

// ─── agents.dsh.* （DSH 微内核管理面） ───

export interface DshPreset {
  id: string;
  name: string;
  description?: string;
  model?: string;
  skills?: string[];
  plugins?: string[];
  mcpServers?: string[];
  tools?: string[];
}

export interface DshPluginEntry {
  name: string;
  version?: string;
  enabled: boolean;
  source: 'bundle' | 'package';
  description?: string;
}

export interface DshSkillEntry {
  name: string;
  description?: string;
  source: string;
  path?: string;
}

export interface DshOpResult {
  ok: boolean;
  log?: string;
  error?: string;
}

export type DshStatusWithPatch = DshStatusSnapshot & { patchPath: string };

export interface DshProbeResult {
  ok: boolean;
  slot: DshSlotId;
  probe?: DshSlotProbeResult;
  status: DshStatusSnapshot;
}

export interface DshDoctorCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface DshDoctorResult {
  ok: boolean;
  checks: DshDoctorCheck[];
}

export interface DshInstallResult {
  ok: boolean;
  slot: DshSlotId;
  version: string;
  installedVersion?: string;
  probe?: DshSlotProbeResult;
  activated: boolean;
  switch?: DshSwitchSlotResult;
  log?: string;
  error?: string;
}

export type DshUpdateFailedStep = 'resolve' | 'install' | 'probe' | 'doctor' | 'activate';

export interface DshUpdateResult {
  ok: boolean;
  currentVersion?: string;
  targetVersion?: string;
  channel: string;
  upToDate: boolean;
  updateAvailable: boolean;
  checkOnly: boolean;
  slot?: DshSlotId;
  installed: boolean;
  activated: boolean;
  failedStep?: DshUpdateFailedStep;
  probe?: DshSlotProbeResult;
  doctor?: DshDoctorResult;
  switch?: DshSwitchSlotResult;
  log?: string;
  error?: string;
  rollbackHint: string;
}

export interface DshPatchInfo {
  path: string;
  content: string;
  hasPresets: boolean;
}

export interface DshPatchResetResult {
  path: string;
  content: string;
  presetsKept: boolean;
}

export interface AgentsDshPresetsApi {
  list(params?: {}): Promise<{ presets: DshPreset[]; defaultId?: string; patchPath: string }>;
  upsert(params: { preset: DshPreset }): Promise<{ preset: DshPreset }>;
  delete(params: { id: string }): Promise<{ ok: boolean }>;
  /** id 为 '' 或 null 时清除默认预设 */
  setDefault(params: { id: string | null }): Promise<{ ok: boolean }>;
}

export interface AgentsDshPluginsApi {
  list(params?: {}): Promise<{ profile: string; profileDir: string; plugins: DshPluginEntry[] }>;
  install(params: { spec: string }): Promise<DshOpResult>;
  remove(params: { name: string }): Promise<DshOpResult>;
  setEnabled(params: { name: string; enabled: boolean }): Promise<DshOpResult>;
}

export interface AgentsDshSkillsApi {
  list(params?: { workspaceRoot?: string }): Promise<{ skills: DshSkillEntry[] }>;
}

export interface AgentsDshPatchApi {
  get(params?: {}): Promise<DshPatchInfo>;
  reset(params?: { all?: boolean }): Promise<DshPatchResetResult>;
}

export interface AgentsDshApi {
  status(params?: { force?: boolean }): Promise<DshStatusWithPatch>;
  probe(params?: { slot?: DshSlotId; force?: boolean }): Promise<DshProbeResult>;
  switchSlot(params: { targetSlot: DshSlotId }): Promise<DshSwitchSlotResult>;
  rollback(params?: {}): Promise<DshSwitchSlotResult>;
  install(params: { version: string; slot?: DshSlotId; activate?: boolean }): Promise<DshInstallResult>;
  update(params?: { tag?: string; version?: string; checkOnly?: boolean; activate?: boolean }): Promise<DshUpdateResult>;
  doctor(params?: {}): Promise<DshDoctorResult>;
  presets: AgentsDshPresetsApi;
  plugins: AgentsDshPluginsApi;
  skills: AgentsDshSkillsApi;
  patch: AgentsDshPatchApi;
}

export interface PointerApi {
  resolve(params: { uri: string }): Promise<Record<string, unknown>>;
  register(params: { pointer: Record<string, unknown> }): Promise<{ uri: string; registered: boolean }>;
  selfHeal(params: { uri: string }): Promise<Record<string, unknown>>;
  /** 注册不可变原子 Pointer 节点（分配 ptr:<ulid>） */
  createAtom(params: CreateAtomInput): Promise<PointerNode>;
  /** 按 Pointer ID 或外部 URI 别名解析节点 */
  resolvePointer(params: { idOrAlias: string }): Promise<PointerNode | null>;
  /** 组合构造（子图 → 节点抽象，强制 CONTAINS DAG 无环约束） */
  compose(params: ComposeInput): Promise<PointerNode>;
  /** 解构查阅（节点 → 子图反抽象） */
  decompose(params: { idOrAlias: string } & DecomposeOptions): Promise<DecomposeResult>;
  /** 反查某底层 Pointer 被哪些上层复合节点直接复用 */
  whereUsed(params: { idOrAlias: string }): Promise<PointerNode[]>;
  /** 变长路径查询某 Pointer 的全部祖先复合节点 */
  ancestors(params: { idOrAlias: string; maxDepth?: number }): Promise<PointerNode[]>;
  /** 创建跨结构语义边 */
  link(params: {
    src: string;
    dst: string;
    relType: string;
    props?: Record<string, unknown>;
    orderIndex?: number;
    scopePointerId?: string;
  }): Promise<PointerEdge>;
  /** openCypher 图模式检索 */
  cypher<T = Record<string, unknown>>(params: {
    query: string;
    params?: Record<string, unknown>;
  }): Promise<T[]>;
  /** 关系型 SQL 检索 */
  sql<T = Record<string, unknown>>(params: {
    sql: string;
    params?: SqlParams;
  }): Promise<T[]>;
  /** 计算统一范畴唯一标准型与 SHA-256 指纹 */
  canonicalize(params: CanonicalizeInput): Promise<CanonicalResult & { graph?: CategorizedFileGraph }>;
  /** 比对两份结构或哈希是否语义等价 */
  compareCanonical(params: CompareCanonicalInput): Promise<CompareCanonicalResult>;
  /** 按 canonicalHash / Pointer / 内容查找所有语义等价节点 */
  findEquivalent(params: FindEquivalentInput): Promise<FindEquivalentResult>;
  /** 列出指定 Pointer 可用的多态投影视图 */
  listProjections(params: { idOrAlias: string }): Promise<AvailableProjectionsResult>;
  /** 将指定 Pointer 投影为目标多态视图（只读） */
  project(params: {
    idOrAlias: string;
    projection?: PolymorphicProjection;
    params?: Record<string, unknown>;
  }): Promise<PointerProjectionResult>;
}

// ---------- Polymorphic Projection & Product Export（Track 1A） ----------

export type PolymorphicProjection =
  | 'badge'
  | 'card'
  | 'tree'
  | 'table'
  | 'code'
  | 'citation'
  | 'graph'
  | 'cards'
  | 'markdown';

export interface AvailableProjectionsResult {
  pointerId: string;
  kind: string;
  label: string;
  defaultProjection: PolymorphicProjection;
  available: PolymorphicProjection[];
}

export interface PointerProjectionResult {
  pointerId: string;
  kind: string;
  label: string;
  canonicalHash: string | null;
  projection: PolymorphicProjection;
  availableProjections: PolymorphicProjection[];
  summaryText: string;
  markdown: string;
  payload: Record<string, unknown>;
  resolvedAt: number;
}

export type ProductBakeFormat = 'markdown' | 'mermaid' | 'json' | 'html';

export interface ProductInfoResult {
  workspaceRoot: string;
  vaultRoot: string;
  productRoot: string;
  exists: boolean;
  artifactCount: number;
}

export interface ProductListEntry {
  name: string;
  relPath: string;
  type: 'dir' | 'file';
  size?: number;
  mtimeMs?: number;
}

export interface ProductReadResult {
  relPath: string;
  content: string;
  size: number;
  mtimeMs: number;
}

export interface ProductBakeInput {
  targetType: 'pointer' | 'unimap_file' | 'unimap_doc' | 'workspace_file';
  target?: string;
  idOrAlias?: string;
  file?: string;
  document?: Record<string, unknown>;
  projection?: PolymorphicProjection;
  params?: Record<string, unknown>;
  format?: ProductBakeFormat;
  outRelPath?: string;
  writeManifest?: boolean;
  strict?: boolean;
  refreshBindings?: boolean;
  stripUniditMarkers?: boolean;
}

export interface ProductBakeManifest {
  workspaceRoot: string;
  productRoot: string;
  outRelPath: string;
  absPath: string;
  format: ProductBakeFormat;
  sourceType: 'pointer' | 'unimap_file' | 'unimap_doc' | 'workspace_file';
  sourceId: string;
  canonicalHash: string | null;
  resolvedRefsCount: number;
  strippedMarkersCount?: number;
  bakedAt: number;
  contentHash: string;
}

export interface ProductBakeResult {
  content: string;
  outRelPath: string;
  absPath: string;
  manifest: ProductBakeManifest;
}

export interface ProductApi {
  info(): Promise<ProductInfoResult>;
  list(params?: { relDir?: string }): Promise<ProductListEntry[]>;
  read(params: { relPath: string }): Promise<ProductReadResult>;
  bake(params: ProductBakeInput): Promise<ProductBakeResult>;
}

// ---------- unidit.* 跨制品多态片段 Sidecar 与绑定契约 ----------

export type UniditAnchorMode = 'semantic' | 'slot';

export type UniditBindingPolicy =
  | 'one-way-auto'
  | 'one-way-manual'
  | 'two-way-lens'
  | 'pinned';

export type UniditBindingStatus =
  | 'clean'
  | 'stale'
  | 'conflict'
  | 'pinned'
  | 'detached';

export type UniditTargetSyntax =
  | '.md'
  | '.ts'
  | '.js'
  | '.tex'
  | '.um'
  | '.udoc'
  | '.txt';

export interface UniditSemanticAnchorSpec {
  kind: 'ast_symbol' | 'md_heading' | 'unimap_node' | 'udoc_block';
  path: string;
  nodeId?: string;
  docId?: string;
  startLine?: number;
  endLine?: number;
}

export interface UniditSlotAnchorSpec {
  kind: 'slot';
  slotId: string;
  syntax: UniditTargetSyntax;
}

export type UniditAnchorSpec = UniditSemanticAnchorSpec | UniditSlotAnchorSpec;

export interface UniditBindingRecord {
  id: string;
  pointerId: string;
  srcPointerId: string;
  srcKind: string;
  dstFilePointerId: string;
  dstRelPath?: string;
  dstSyntax: UniditTargetSyntax;
  anchorMode: UniditAnchorMode;
  anchorSpec: UniditAnchorSpec;
  projection: string;
  projectionParams: Record<string, unknown>;
  policy: UniditBindingPolicy;
  status: UniditBindingStatus;
  srcCanonicalHash: string;
  dstCanonicalHash: string | null;
  snapshotId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface UniditSnapshotRecord {
  id: string;
  bindingId: string;
  canonicalHash: string;
  canonicalJson: string;
  renderedText: string;
  createdAt: number;
}

export interface UniditExtractedPrimitive {
  pointerId: string;
  srcKind: string;
  label: string;
  relPath?: string;
  canonicalKind: string;
  canonicalHash: string;
  canonicalJson: string;
  canonicalForm: unknown;
  text: string;
  language?: string;
  headingPath?: string;
  symbol?: string;
  nodeId?: string;
  docId?: string;
  startLine?: number;
  endLine?: number;
  data?: Record<string, unknown>;
}

export interface UniditExtractInput {
  pointerId?: string;
  idOrAlias?: string;
  vaultRelPath?: string;
  symbol?: string;
  heading?: string;
  nodeId?: string;
  startLine?: number;
  endLine?: number;
  targetSyntax?: UniditTargetSyntax;
  projection?: string;
  params?: Record<string, unknown>;
  level?: 'L1' | 'L2' | 'L3';
}

export interface UniditExtractResult {
  primitive: UniditExtractedPrimitive;
  availableSyntaxes: UniditTargetSyntax[];
  projected?: {
    syntax: UniditTargetSyntax;
    projection: string;
    fragment: string;
    reversible: boolean;
  };
}

export interface UniditBindInput {
  srcPointerId?: string;
  srcIdOrAlias?: string;
  srcVaultRelPath?: string;
  symbol?: string;
  heading?: string;
  nodeId?: string;
  startLine?: number;
  endLine?: number;
  dstRelPath: string;
  dstSyntax?: UniditTargetSyntax;
  anchorMode?: UniditAnchorMode;
  anchorSpec?: Partial<UniditSemanticAnchorSpec> & {
    kind?: string;
    slotId?: string;
    syntax?: UniditTargetSyntax;
  };
  projection?: string;
  projectionParams?: Record<string, unknown>;
  policy?: UniditBindingPolicy;
  slotId?: string;
  applyToFile?: boolean;
  level?: 'L1' | 'L2' | 'L3';
}

export interface UniditBindResult {
  binding: UniditBindingRecord;
  snapshot: UniditSnapshotRecord;
  fragment: string;
  insertedText: string;
  applied: boolean;
  dstContentHash?: string;
}

export interface UniditListBindingsFilter {
  dstFilePointerId?: string;
  dstRelPath?: string;
  srcPointerId?: string;
  status?: UniditBindingStatus;
  policy?: UniditBindingPolicy;
  includeDetached?: boolean;
}

export interface UniditCheckStaleInput {
  bindingId?: string;
  dstRelPath?: string;
  dstFilePointerId?: string;
  srcPointerId?: string;
}

export interface UniditStaleEntry {
  binding: UniditBindingRecord;
  previousStatus: UniditBindingStatus;
  currentStatus: UniditBindingStatus;
  srcChanged: boolean;
  dstChanged: boolean;
  currentSrcHash: string;
  currentDstHash: string | null;
  reason: string;
  snapshotRenderedText?: string;
  nextRenderedText?: string;
}

export interface UniditCheckStaleResult {
  checkedCount: number;
  staleCount: number;
  conflictCount: number;
  cleanCount: number;
  pinnedCount: number;
  entries: UniditStaleEntry[];
}

export interface UniditSyncInput {
  bindingId?: string;
  dstRelPath?: string;
  dstFilePointerId?: string;
  dryRun?: boolean;
  force?: boolean;
}

export interface UniditSyncedItem {
  bindingId: string;
  dstRelPath: string;
  status: UniditBindingStatus;
  changed: boolean;
  previousHash: string;
  nextHash: string;
  previousText?: string;
  nextText: string;
  skippedReason?: string;
}

export interface UniditSyncResult {
  dryRun: boolean;
  syncedCount: number;
  skippedCount: number;
  conflictCount: number;
  items: UniditSyncedItem[];
}

export interface UniditPushBackInput {
  bindingId: string;
  editedFragment?: string;
  dryRun?: boolean;
}

export interface UniditPushBackResult {
  binding: UniditBindingRecord;
  srcRelPath: string;
  applied: boolean;
  reversible: boolean;
  previousSrcHash: string;
  nextSrcHash: string;
  updatedSourceText?: string;
}

export interface UniditDetachInput {
  bindingId: string;
  stripSlotMarkers?: boolean;
}

export interface UniditDetachResult {
  binding: UniditBindingRecord;
  dstRelPath?: string;
  strippedMarkersCount: number;
}

export interface UniditExportSidecarInput {
  dstRelPath?: string;
  dstFilePointerId?: string;
  includeDetached?: boolean;
}

export interface UniditExportSidecarResult {
  version: string;
  exportedAt: number;
  bindingCount: number;
  snapshotCount: number;
  bindings: UniditBindingRecord[];
  snapshots: UniditSnapshotRecord[];
}

export interface UniditClusterMember {
  key: string;
  docId: string;
  nodeId: string;
  relPath: string;
  docName: string;
  text: string;
  isRef: boolean;
  ref?: { docId: string; nodeId: string; docName?: string };
  bindingId?: string;
  policy?: UniditBindingPolicy;
  status?: UniditBindingStatus;
}

export interface UniditClusterGroup {
  rootKey: string;
  size: number;
  members: UniditClusterMember[];
}

export interface UniditPropagateUnimapInput {
  file?: string;
  docId?: string;
  authorNodeId?: string;
  dryRun?: boolean;
}

export interface UniditPropagateUnimapResult {
  authorDocId: string;
  authorFile?: string;
  dryRun: boolean;
  clustersEvaluated: number;
  updatedFiles: string[];
  updatedNodeCount: number;
  staleBindings: string[];
  skippedPinnedCount: number;
  skippedDetachedCount: number;
  docNameSyncedFiles: string[];
}

export interface UniditUpdatePolicyInput {
  bindingId: string;
  policy: UniditBindingPolicy;
}

export type UniditShelfTier = 'current' | 'pinned';

export type UniditShelfScope = 'node' | 'tree';

export interface UniditShelfItem {
  id: string;
  tier: UniditShelfTier;
  kind: string;
  label: string;
  pointerId: string | null;
  docId: string | null;
  docName: string | null;
  nodeId: string | null;
  relPath: string | null;
  scope: UniditShelfScope;
  nodeCount: number | null;
  previewText: string;
  meta: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface UniditStageShelfInput {
  tier?: UniditShelfTier;
  kind: string;
  label: string;
  pointerId?: string | null;
  docId?: string | null;
  docName?: string | null;
  nodeId?: string | null;
  relPath?: string | null;
  scope?: UniditShelfScope;
  nodeCount?: number | null;
  previewText?: string;
  meta?: Record<string, unknown>;
}

export interface UniditStageShelfResult {
  item: UniditShelfItem;
  created: boolean;
}

export interface UniditListShelfInput {
  tier?: UniditShelfTier | 'all';
}

export interface UniditPinShelfInput {
  id: string;
  pinned?: boolean;
}

export interface UniditPinShelfResult {
  item: UniditShelfItem;
}

export interface UniditRemoveShelfInput {
  id: string;
}

export interface UniditRemoveShelfResult {
  removed: boolean;
  id: string;
}

export interface UniditClearShelfInput {
  tier?: UniditShelfTier | 'all';
}

export interface UniditClearShelfResult {
  removedCount: number;
  tier: UniditShelfTier | 'all';
}

export type UniditShelfUpdateAction = 'stage' | 'pin' | 'unpin' | 'remove' | 'clear';

export type UnionTypeMultiplicity = '1' | '?' | '*' | '+';

export interface UnionTypeSlot extends UniditCanonicalTypeSlot {
  ankiField?: string;
}

export interface UnionTypeAnkiProjection {
  modelName?: string;
  frontTemplate?: string;
  backTemplate?: string;
}

export interface UnionTypeSchema {
  id: string;
  name: string;
  description?: string;
  builtin?: boolean;
  slots: UnionTypeSlot[];
  ankiProjection?: UnionTypeAnkiProjection;
  createdAt: number;
  updatedAt: number;
}

export interface UnionTypeUpsertInput {
  id: string;
  name: string;
  description?: string;
  builtin?: boolean;
  slots: UnionTypeSlot[];
  ankiProjection?: UnionTypeAnkiProjection;
}

export interface UniditListTypesInput {
  query?: string;
}

export interface UniditListTypesResult {
  types: UnionTypeSchema[];
}

export interface UniditGetTypeInput {
  id: string;
}

export interface UniditGetTypeResult {
  type: UnionTypeSchema | null;
}

export interface UniditUpsertTypeInput {
  type: UnionTypeUpsertInput;
}

export interface UniditUpsertTypeResult {
  type: UnionTypeSchema;
}

export interface UniditDeleteTypeInput {
  id: string;
}

export interface UniditDeleteTypeResult {
  ok: boolean;
  id: string;
}

export interface UniditCanonicalTypeSlot {
  role: string;
  label: string;
  targetType?: string;
  valueType?: 'text' | 'integer' | 'number' | 'boolean' | 'date' | 'null';
  multiplicity?: UnionTypeMultiplicity;
}

export interface UniditCanonicalTypeFile {
  kind: 'unidit.type';
  version: 1;
  id: string;
  name: string;
  description?: string;
  builtin?: boolean;
  slots: UniditCanonicalTypeSlot[];
}

export interface UniditClusterArtifact {
  kind: 'unidit.cluster';
  version: 1;
  id: string;
  exportedAt: number;
  rootKey?: string;
  size?: number;
  members?: UniditClusterGroup['members'];
  clusters?: UniditClusterGroup[];
}

export interface UniAnkiTemplateCardSpec {
  name: string;
  qfmt: string;
  afmt: string;
}

export interface UniAnkiTemplateArtifact {
  kind: 'unianki.template';
  version: 1;
  id: string;
  name: string;
  modelType: 'basic' | 'cloze';
  fields: string[];
  templates: UniAnkiTemplateCardSpec[];
  css: string;
  sourceTypeId?: string;
  sourceSlots?: Array<UniditCanonicalTypeSlot & { field: string }>;
  updatedAt: number;
}

export interface UniAnkiPresetArtifact {
  kind: 'unianki.preset';
  version: 1;
  id: string;
  name: string;
  description?: string;
  defaultTemplateId?: string;
  newCardsPerDay: number;
  maxReviewsPerDay: number;
  desiredRetention: number;
  tags?: string[];
  updatedAt: number;
}

export interface UniMapNodeTypeSlotConfig extends UniditCanonicalTypeSlot {
  color?: string;
}

export interface UniMapNodeTypeConfig {
  id: string;
  name: string;
  description?: string;
  badgeColor?: string;
  edgeStyle?: 'solid' | 'dashed' | 'dotted';
  slots: UniMapNodeTypeSlotConfig[];
}

export interface UniMapTypesArtifact {
  kind: 'unimap.types';
  version: 1;
  types: UniMapNodeTypeConfig[];
  updatedAt: number;
}

export interface UniditProjectTypeInput {
  typeId: string;
  target: 'uat' | 'umt';
  writeToWorkspace?: boolean;
}

export interface UniditProjectTypeResult {
  target: 'uat' | 'umt';
  artifact: UniAnkiTemplateArtifact | UniMapNodeTypeConfig;
  filePath?: string;
  synced?: boolean;
}

export interface UniditExtractTypeInput {
  source: 'uat' | 'umt';
  filePath?: string;
  payload?: unknown;
  typeId?: string;
  save?: boolean;
}

export interface UniditExtractTypeResult {
  type: UnionTypeUpsertInput | UnionTypeSchema;
  filePath?: string;
}

export interface UniditExportUdcInput {
  clusterId?: string;
}

export interface UniditExportUdcResult {
  filePath: string;
  cluster: UniditClusterArtifact;
}

export interface UniditUmtResult {
  filePath: string;
  config: UniMapTypesArtifact;
}

export interface UniditUmtSaveInput {
  config: UniMapTypesArtifact;
}

export type UniAnkiArtifactKind = 'uat' | 'uap';

export interface UniAnkiArtifactsListResult {
  templates: UniAnkiTemplateArtifact[];
  presets: UniAnkiPresetArtifact[];
}

export interface UniAnkiArtifactGetInput {
  kind: UniAnkiArtifactKind;
  id: string;
}

export interface UniAnkiArtifactGetResult {
  artifact: UniAnkiTemplateArtifact | UniAnkiPresetArtifact | null;
  filePath: string;
}

export interface UniAnkiArtifactUpsertInput {
  kind: UniAnkiArtifactKind;
  artifact: Partial<UniAnkiTemplateArtifact> | Partial<UniAnkiPresetArtifact>;
}

export interface UniAnkiArtifactUpsertResult {
  artifact: UniAnkiTemplateArtifact | UniAnkiPresetArtifact;
  filePath: string;
  syncedToAnki?: boolean;
}

export interface UniAnkiArtifactDeleteInput {
  kind: UniAnkiArtifactKind;
  id: string;
}

export interface UniAnkiArtifactDeleteResult {
  ok: boolean;
  kind: UniAnkiArtifactKind;
  id: string;
  filePath: string;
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

// ---------- storage.zones.* 空间分区管理 ----------

export type StorageSpaceKey = 'materials' | 'workspace' | 'product';
export type StorageZonePartitionBy = 'type' | 'plugin';

export interface CanonicalPluginZoneDef {
  slug: string;
  name: string;
  label: string;
}

export type CanonicalMaterialTypeZoneDef = CanonicalPluginZoneDef;

export interface StorageSpaceRoots {
  materialsRoot: string;
  workspaceRoot: string;
  productRoot: string;
}

export interface StoragePluginZone {
  space: StorageSpaceKey;
  partitionBy: StorageZonePartitionBy;
  slug: string;
  name: string;
  plugin: string;
  label: string;
  relPath: string;
  absPath: string;
  exists: boolean;
  fileCount: number;
  dirCount: number;
  extraRelPaths?: string[];
}

export type StorageZone = StoragePluginZone;

export interface StorageZonesSnapshot {
  roots: StorageSpaceRoots;
  materialTypes: CanonicalMaterialTypeZoneDef[];
  plugins: CanonicalPluginZoneDef[];
  zones: StoragePluginZone[];
}

export interface StorageZonesParams {
  space?: StorageSpaceKey;
}

export type BaseViewLayout = 'table' | 'cards' | 'list' | 'board';
export type BaseViewGroupBy = 'none' | 'space' | 'zone' | 'triageStatus' | 'ext';
export type BaseViewSortBy = 'mtimeDesc' | 'nameAsc' | 'ratingDesc' | 'yearDesc';

export type StoragePropertyValue = string | number | boolean | string[];

export interface StoragePropertyFilterRule {
  key: string;
  op: 'eq' | 'contains' | 'exists';
  value?: string;
}

export interface StorageEntryMeta {
  physicalId: string;
  space: StorageSpaceKey;
  relPath: string;
  entryKind: 'file' | 'folder';
  note?: string;
  tags?: string[];
  rating?: number;
  status?: string;
  properties: Record<string, StoragePropertyValue>;
  updatedAt: number;
}

export interface StorageEntryMetaUpsertInput {
  physicalId: string;
  entryKind?: 'file' | 'folder';
  note?: string | null;
  tags?: string[] | null;
  rating?: number | null;
  status?: string | null;
  properties?: Record<string, StoragePropertyValue | null>;
}

export type StorageFieldMutability = 'readonly' | 'appendable';
export type StorageFieldValueType = 'text' | 'tags' | 'number' | 'select' | 'boolean' | 'date';

export interface StorageFieldDefinition {
  key: string;
  label: string;
  mutability: StorageFieldMutability;
  valueType: StorageFieldValueType;
  builtin: boolean;
  options?: string[];
  description?: string;
}

export interface StorageFieldSchemaSnapshot {
  readonlyFields: StorageFieldDefinition[];
  appendableFields: StorageFieldDefinition[];
}

export interface StorageAppendableFieldUpsertInput {
  key: string;
  label: string;
  valueType?: StorageFieldValueType;
  options?: string[];
  description?: string;
}

export interface StorageFieldDeleteResult {
  ok: boolean;
  key: string;
}

export interface StorageEntryFieldPatchInput {
  physicalId: string;
  field: string;
  value: unknown;
  entryKind?: 'file' | 'folder';
}

export interface StorageEntryRecord {
  physicalId: string;
  space: StorageSpaceKey;
  relPath: string;
  name: string;
  ext: string;
  zoneSlug?: string;
  zoneName?: string;
  kind: 'file' | 'folder' | 'material';
  sizeBytes?: number;
  mtimeMs?: number;
  absPath?: string;
  mountId?: string;
  materialId?: string;
  materialType?: string;
  title?: string;
  year?: number;
  venue?: string;
  triageStatus?: string;
  rating?: number;
  tags?: string[];
  collections?: string[];
  note?: string;
  status?: string;
  properties?: Record<string, StoragePropertyValue>;
}

export interface StorageBaseViewSource {
  spaces: StorageSpaceKey[];
  zoneSlugs?: string[];
  collectionId?: string;
  includeFolders?: boolean;
}

export interface StorageBaseViewFilter {
  query?: string;
  exts?: string[];
  tags?: string[];
  triageStatus?: string;
  minRating?: number;
  properties?: StoragePropertyFilterRule[];
  hasNote?: boolean;
}

export interface StorageBaseView {
  id: string;
  name: string;
  description?: string;
  builtin?: boolean;
  source: StorageBaseViewSource;
  filter?: StorageBaseViewFilter;
  layout: BaseViewLayout;
  columns?: string[];
  groupBy?: BaseViewGroupBy;
  sortBy?: BaseViewSortBy;
  createdAt: number;
  updatedAt: number;
}

export interface StorageBaseViewUpsertInput {
  id: string;
  name: string;
  description?: string;
  builtin?: boolean;
  source?: Partial<StorageBaseViewSource>;
  filter?: StorageBaseViewFilter;
  layout?: BaseViewLayout;
  columns?: string[];
  groupBy?: BaseViewGroupBy;
  sortBy?: BaseViewSortBy;
}

export interface StorageBaseViewQueryParams {
  viewId?: string;
  view?: StorageBaseViewUpsertInput;
  limit?: number;
}

export interface StorageBaseViewQueryResult {
  view: StorageBaseView;
  total: number;
  items: StorageEntryRecord[];
}

export interface StorageMountDeclaration {
  id: string;
  absPath: string;
  role: StorageSpaceKey;
  ownerPlugin?: string | null;
  zoneSlug?: string;
  label?: string;
  readOnly?: boolean;
  enabled?: boolean;
  builtin?: boolean;
  exists?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface StorageMountUpsertInput {
  id?: string;
  absPath: string;
  role: StorageSpaceKey;
  ownerPlugin?: string | null;
  zoneSlug?: string;
  label?: string;
  readOnly?: boolean;
  enabled?: boolean;
}

export interface StorageMountUpdateInput {
  id: string;
  absPath?: string;
  role?: StorageSpaceKey;
  ownerPlugin?: string | null;
  zoneSlug?: string | null;
  label?: string | null;
  readOnly?: boolean;
  enabled?: boolean;
}

export interface StorageMountListParams {
  role?: StorageSpaceKey;
}

export interface StorageMountDeleteResult {
  ok: boolean;
  id: string;
}

export type StorageSystemTableId = 'vault_plugin_mounts' | 'vault_files';
export type StorageSystemTableAccessMode = 'read-only-append';

export interface StorageSystemTableDescriptor {
  id: StorageSystemTableId;
  name: string;
  description: string;
  accessMode: StorageSystemTableAccessMode;
  readOnlyColumns: string[];
  appendableColumns: string[];
  rowCount: number;
  filePath: string;
}

export interface StorageSystemTableQueryInput {
  tableId: StorageSystemTableId;
  search?: string;
  limit?: number;
  offset?: number;
  syncFile?: boolean;
}

export interface StorageSystemTableQueryResult {
  tableId: StorageSystemTableId;
  name: string;
  accessMode: StorageSystemTableAccessMode;
  readOnlyColumns: string[];
  appendableColumns: string[];
  rows: Record<string, unknown>[];
  total: number;
  filePath: string;
}

export interface StorageSystemTablePatchRowInput {
  tableId: StorageSystemTableId;
  rowKey: string;
  field: string;
  value: unknown;
}

export interface StorageSystemTablePatchRowResult {
  ok: boolean;
  tableId: StorageSystemTableId;
  rowKey: string;
  field: string;
  row: Record<string, unknown> | null;
  filePath: string;
}

export interface StorageViewPinRef {
  physicalId: string;
  access: 'ro' | 'rw';
  label?: string;
  absPath?: string;
  relPath?: string;
  addedAt?: number;
}

export interface ClosureFileEntry {
  name: string;
  relPath: string;
  absPath: string;
  physicalId: string;
  access: 'ro' | 'rw';
  exists: boolean;
  ext: string;
  label?: string;
}

export interface ProjectClosureViewFile {
  kind: 'unistorage.view';
  version: 1;
  id: string;
  name: string;
  description?: string;
  plugin?: string;
  writableRoots?: string[];
  pins?: StorageViewPinRef[];
  scope: {
    roles: StorageSpaceKey[];
    mountIds?: string[];
    zoneSlugs?: string[];
    collectionId?: string;
    includeFolders?: boolean;
  };
  filter: {
    combinator: 'and' | 'or';
    negate?: boolean;
    rules: Array<{ field: string; op: string; value?: string }>;
  };
  forms: Array<{
    id: string;
    name: string;
    type: string;
    columns?: string[];
    groupBy?: string;
    sortBy?: string;
  }>;
  activeFormId: string;
  updatedAt: number;
}

export interface StorageClosureInitParams {
  projectDir: string;
  plugin?: string;
  name?: string;
  workspaceRoot?: string;
}

export interface StorageClosureInitResult {
  unionDir: string;
  viewPath: string;
  created: boolean;
  view: ProjectClosureViewFile;
}

export interface StorageClosureResolveParams {
  viewPath?: string;
  projectDir?: string;
  plugin?: string;
}

export interface StorageClosureResolveResult {
  exists: boolean;
  unionDir: string;
  viewPath: string;
  plugin: string;
  view: ProjectClosureViewFile | null;
  writableFiles: ClosureFileEntry[];
  readonlyRefs: ClosureFileEntry[];
}

export interface StorageClosureSummary {
  plugin: string;
  viewPath: string;
  name: string;
  writableCount: number;
  readonlyCount: number;
  writableFiles: ClosureFileEntry[];
  readonlyRefs: ClosureFileEntry[];
}

export interface StorageClosureInspectParams {
  projectDir: string;
}

export interface StorageClosureInspectResult {
  projectDir: string;
  unionDir: string;
  hasClosure: boolean;
  projectProfilePath: string | null;
  closures: StorageClosureSummary[];
}

export interface StorageClosurePinParams {
  viewPath?: string;
  projectDir?: string;
  plugin?: string;
  physicalId: string;
  absPath?: string;
  relPath?: string;
  label?: string;
  access?: 'ro' | 'rw';
}

export interface StorageClosureUnpinParams {
  viewPath?: string;
  projectDir?: string;
  plugin?: string;
  physicalId: string;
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
    delete(params: { id: string }): Promise<{ ok: boolean; id: string }>;
    query(params?: StorageBaseViewQueryParams): Promise<StorageBaseViewQueryResult>;
  };
  meta: {
    get(params: { physicalId: string }): Promise<{ meta: StorageEntryMeta | null }>;
    upsert(params: StorageEntryMetaUpsertInput): Promise<{ meta: StorageEntryMeta }>;
    delete(params: { physicalId: string }): Promise<{ ok: boolean; physicalId: string }>;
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
    list(params?: StorageMountListParams): Promise<{ mounts: StorageMountDeclaration[] }>;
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
    init(params: StorageClosureInitParams): Promise<StorageClosureInitResult>;
    inspect(params: StorageClosureInspectParams): Promise<StorageClosureInspectResult>;
    resolve(params: StorageClosureResolveParams): Promise<StorageClosureResolveResult>;
    pin(params: StorageClosurePinParams): Promise<StorageClosureResolveResult>;
    unpin(params: StorageClosureUnpinParams): Promise<StorageClosureResolveResult>;
  };
}

// ---------- search.* UniSearch (In-Editor Research Browser & Observable Agent Web Retrieval) ----------

export type SearchEventKind = 'query' | 'fetch' | 'clip';
export type SearchActor = 'user' | 'agent';
export type SearchEventStatus = 'running' | 'ok' | 'error';
export type SearchProvider = 'duckduckgo' | 'searxng';
export type SearchFetchMode = 'readable' | 'markdown' | 'raw';
export type SearchTabMode = 'reader' | 'search';

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  domain: string;
}

export interface SearchPageLink {
  text: string;
  url: string;
}

export interface SearchQueryParams {
  q: string;
  provider?: SearchProvider;
  limit?: number;
  sessionId?: string;
  actor?: SearchActor;
  agentSlotId?: string;
}

export interface SearchQueryResult {
  eventId: string;
  query: string;
  provider: SearchProvider;
  latencyMs: number;
  results: SearchResultItem[];
}

export interface SearchFetchParams {
  url: string;
  mode?: SearchFetchMode;
  maxChars?: number;
  sessionId?: string;
  actor?: SearchActor;
  agentSlotId?: string;
}

export interface SearchFetchResult {
  eventId: string;
  url: string;
  finalUrl: string;
  contentType: string;
  title: string;
  text: string;
  markdown: string;
  links: SearchPageLink[];
  excerpt: string;
  latencyMs: number;
  fromCache: boolean;
}

export interface SearchEventRecord {
  id: string;
  kind: SearchEventKind;
  actor: SearchActor;
  agentSlotId: string | null;
  sessionId: string | null;
  query: string | null;
  url: string | null;
  title: string | null;
  status: SearchEventStatus;
  resultCount: number | null;
  latencyMs: number | null;
  summary: string | null;
  payload: Record<string, unknown> | null;
  createdAt: number;
}

export interface SearchEventsListParams {
  actor?: SearchActor;
  agentSlotId?: string;
  kind?: SearchEventKind;
  limit?: number;
}

export interface SearchTabRecord {
  id: string;
  title: string;
  url: string | null;
  lastQuery: string | null;
  mode: SearchTabMode;
  active: boolean;
  updatedAt: number;
}

export interface SearchTabOpenParams {
  url?: string;
  query?: string;
  title?: string;
  mode?: SearchTabMode;
}

export interface SearchBookmarkRecord {
  id: string;
  url: string;
  title: string;
  tags: string[];
  note: string | null;
  createdAt: number;
}

export interface SearchBookmarkAddParams {
  url: string;
  title: string;
  tags?: string[];
  note?: string;
}

export interface SearchClipParams {
  url: string;
  title: string;
  excerpt?: string;
  content?: string;
  tags?: string[];
  actor?: SearchActor;
  agentSlotId?: string;
  sessionId?: string;
}

export interface SearchClipResult {
  eventId: string;
  pointerId: string;
  materialId?: string;
  url: string;
  title: string;
  tags: string[];
  clippedToMaterials: boolean;
  warning?: string;
}

export interface SearchHealthResult {
  ok: true;
  engine: 'unisearch';
  eventCount: number;
  tabCount: number;
  bookmarkCount: number;
  provider: SearchProvider;
}

export interface SearchCdpViewport {
  width: number;
  height: number;
}

export interface SearchCdpFrame {
  data: string;
  format: 'jpeg';
  width: number;
  height: number;
  url: string;
  title: string;
  timestamp: number;
}

export interface SearchCdpStatus {
  running: boolean;
  available: boolean;
  binaryPath?: string;
  url?: string;
  title?: string;
  viewport: SearchCdpViewport;
  screencastActive: boolean;
  hasFrame: boolean;
  lastError?: string;
}

export interface SearchCdpDoctorCheck {
  name: string;
  pass: boolean;
  detail: string;
}

export interface SearchCdpDoctorResult {
  ok: boolean;
  checks: SearchCdpDoctorCheck[];
  binaryPath?: string;
  profileDir: string;
  running: boolean;
}

export interface SearchCdpStartParams {
  width?: number;
  height?: number;
  url?: string;
}

export interface SearchCdpNavigateParams {
  url: string;
  actor?: SearchActor;
  agentSlotId?: string;
  sessionId?: string;
}

export interface SearchCdpNavigateResult {
  url: string;
  title: string;
  eventId?: string;
}

export interface SearchCdpHistoryResult {
  url: string;
  title: string;
  navigated: boolean;
}

export interface SearchCdpResizeParams {
  width: number;
  height: number;
}

export type SearchCdpInputParams =
  | {
      type: 'mousePressed' | 'mouseReleased' | 'mouseMoved' | 'mouseWheel';
      x: number;
      y: number;
      button?: 'left' | 'right' | 'middle' | 'none';
      buttons?: number;
      clickCount?: number;
      deltaX?: number;
      deltaY?: number;
      modifiers?: number;
    }
  | {
      type: 'keyDown' | 'keyUp' | 'char';
      key?: string;
      code?: string;
      text?: string;
      unmodifiedText?: string;
      windowsVirtualKeyCode?: number;
      nativeVirtualKeyCode?: number;
      modifiers?: number;
    }
  | {
      type: 'insertText';
      text: string;
    };

export interface SearchCdpExtractParams {
  maxChars?: number;
}

export interface SearchCdpExtractResult {
  url: string;
  title: string;
  text: string;
}

export interface SearchApi {
  health(): Promise<SearchHealthResult>;
  query(params: SearchQueryParams): Promise<SearchQueryResult>;
  fetch(params: SearchFetchParams): Promise<SearchFetchResult>;
  capture(params: {eventId: string; url: string}): Promise<{filePath: string}>;
  readStored(params: {url: string}): Promise<{
    title: string; text: string; markdown: string; links: SearchPageLink[]; excerpt: string;
  }>;
  searchStored(params: {query: string}): Promise<Array<{url: string; filePath: string; title: string}>>;
  clip(params: SearchClipParams): Promise<SearchClipResult>;
  events: {
    list(params?: SearchEventsListParams): Promise<SearchEventRecord[]>;
    get(params: { id: string }): Promise<SearchEventRecord | null>;
    clear(): Promise<{ cleared: number }>;
  };
  tabs: {
    list(): Promise<SearchTabRecord[]>;
    open(params?: SearchTabOpenParams): Promise<SearchTabRecord>;
    close(params: { id: string }): Promise<{ id: string; closed: boolean }>;
  };
  bookmarks: {
    list(): Promise<SearchBookmarkRecord[]>;
    add(params: SearchBookmarkAddParams): Promise<SearchBookmarkRecord>;
    delete(params: { id: string }): Promise<{ id: string; deleted: boolean }>;
  };
  cdp: {
    status(): Promise<SearchCdpStatus>;
    doctor(): Promise<SearchCdpDoctorResult>;
    start(params?: SearchCdpStartParams): Promise<SearchCdpStatus>;
    stop(): Promise<SearchCdpStatus>;
    navigate(params: SearchCdpNavigateParams): Promise<SearchCdpNavigateResult>;
    back(): Promise<SearchCdpHistoryResult>;
    forward(): Promise<SearchCdpHistoryResult>;
    reload(): Promise<{ url: string; title: string }>;
    resize(params: SearchCdpResizeParams): Promise<SearchCdpStatus>;
    input(params: SearchCdpInputParams): Promise<{ ok: true }>;
    screenshot(): Promise<SearchCdpFrame>;
    extract(params?: SearchCdpExtractParams): Promise<SearchCdpExtractResult>;
  };
}

// ---------- ptc.* 程序化工具调用与代码执行（Phase 2 + Wave L1 IPython） ----------

export type PtcLanguage = 'python' | 'node' | 'bash';

export interface LabRichOutput {
  mimeType: string;
  data: string;
}

export interface PtcVariableInfo {
  name: string;
  type: string;
  preview: string;
}

export interface PtcSessionSummary {
  sessionId: string;
  kernelKind: 'ipython-persistent' | 'memory';
  alive: boolean;
  executionCount: number;
  variablesCount: number;
  createdAt: number;
  lastActiveAt: number;
}

export interface PtcIpythonPoolHealth {
  available: boolean;
  pythonPath: string | null;
  pythonVersion?: string;
  ipythonVersion?: string;
  nbformatVersion?: string | null;
  activeSessionIds: string[];
  sessions: PtcSessionSummary[];
}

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

export interface PtcExecuteResult {
  ok: boolean;
  output: string;
  error?: string;
  sessionId?: string;
  durationMs: number;
  richOutputs?: LabRichOutput[];
  executionCount?: number;
  kernelKind?: 'ipython-persistent' | 'subprocess';
  stdout?: string;
  stderr?: string;
  variablesCount?: number;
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

export interface PtcApi {
  execute(params: PtcExecuteInput): Promise<PtcExecuteResult>;
  health(): Promise<PtcHealthResult>;
  listSessions(): Promise<{ sessions: PtcSessionSummary[]; activeSessionIds: string[] }>;
  inspectVars(params?: { sessionId?: string }): Promise<{ sessionId: string; variables: PtcVariableInfo[] }>;
  resetSession(params?: { sessionId?: string }): Promise<{ ok: boolean; sessionId: string }>;
  closeSession(params?: { sessionId?: string }): Promise<{ ok: boolean; sessionId: string; closed: boolean }>;
}

// ---------- lab.* UniLab 可观测性、分析与 Notebook 引擎（Wave L1） ----------

export type LabTraceSource = 'ptc' | 'agent_tool' | 'mcp' | 'notebook';

export interface LabToolTraceRecord {
  id: string;
  timestamp: number;
  source: LabTraceSource;
  toolName: string;
  agentName?: string;
  slotId?: string;
  epochId?: string;
  sessionId?: string;
  language?: string;
  codeOrArgs?: string;
  ok: boolean;
  durationMs: number;
  outputPreview?: string;
  error?: string;
  richOutputs?: LabRichOutput[];
  metadata?: Record<string, unknown>;
  createdAt: number;
}

export interface LabRecordTraceInput {
  id?: string;
  timestamp?: number;
  source: LabTraceSource;
  toolName: string;
  agentName?: string;
  slotId?: string;
  epochId?: string;
  sessionId?: string;
  language?: string;
  codeOrArgs?: string;
  ok: boolean;
  durationMs: number;
  outputPreview?: string;
  error?: string;
  richOutputs?: LabRichOutput[];
  metadata?: Record<string, unknown>;
  createdAt?: number;
}

export interface LabTraceFilter {
  source?: LabTraceSource;
  toolName?: string;
  agentName?: string;
  slotId?: string;
  epochId?: string;
  sessionId?: string;
  language?: string;
  ok?: boolean;
  sinceTs?: number;
  untilTs?: number;
  search?: string;
  limit?: number;
  offset?: number;
  order?: 'asc' | 'desc';
}

export interface LabToolBreakdown {
  toolName: string;
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  successRate: number;
  avgDurationMs: number;
  p95DurationMs: number;
}

export interface LabAgentBreakdown {
  agentName: string;
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  successRate: number;
  avgDurationMs: number;
}

export interface LabSourceBreakdown {
  source: LabTraceSource;
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  successRate: number;
  avgDurationMs: number;
}

export interface LabTimeSeriesBucket {
  bucketStartTs: number;
  label: string;
  totalCalls: number;
  errorCalls: number;
  avgDurationMs: number;
}

export interface LabAnalyticsReport {
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  successRate: number;
  avgDurationMs: number;
  p50DurationMs: number;
  p95DurationMs: number;
  byTool: LabToolBreakdown[];
  byAgent: LabAgentBreakdown[];
  bySource: LabSourceBreakdown[];
  timeSeries: LabTimeSeriesBucket[];
  slowestCalls: LabToolTraceRecord[];
  recentErrors: LabToolTraceRecord[];
}

export interface LabNotebookOutput {
  outputType: 'stream' | 'display_data' | 'execute_result' | 'error';
  name?: 'stdout' | 'stderr';
  text?: string;
  data?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  executionCount?: number | null;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}

export interface LabNotebookCell {
  id?: string;
  cellType: 'code' | 'markdown' | 'raw';
  source: string;
  executionCount?: number | null;
  outputs?: LabNotebookOutput[];
  metadata?: Record<string, unknown>;
}

export interface LabNotebookDocument {
  filePath?: string;
  nbformat: number;
  nbformatMinor: number;
  metadata: Record<string, unknown>;
  cells: LabNotebookCell[];
}

export interface LabNotebookEntry {
  name: string;
  relPath: string;
  size?: number;
  mtimeMs?: number;
}

export interface LabExecuteCellInput {
  relPath?: string;
  sessionId?: string;
  kernelId?: string;
  cellIndex?: number;
  code: string;
  language?: PtcLanguage;
  timeoutMs?: number;
}

export interface LabExecuteCellResult {
  ok: boolean;
  relPath?: string;
  cellIndex?: number;
  sessionId: string;
  kernelId?: string;
  policyBlocked?: boolean;
  executionCount?: number;
  output: string;
  stdout?: string;
  stderr?: string;
  error?: string;
  richOutputs: LabRichOutput[];
  durationMs: number;
  kernelKind?: 'ipython-persistent' | 'subprocess';
  notebook?: LabNotebookDocument;
}

export interface LabKernelSpec {
  id: string;
  name: string;
  language: string;
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  persistentSession: boolean;
  allowBash: boolean;
  allowNetwork: boolean;
  allowFileWrite: boolean;
  builtin?: boolean;
  description?: string;
  createdAt: number;
  updatedAt: number;
}

export interface LabKernelUpsertInput {
  id: string;
  name: string;
  language: string;
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  persistentSession?: boolean;
  allowBash?: boolean;
  allowNetwork?: boolean;
  allowFileWrite?: boolean;
  description?: string;
}

export interface LabPtcExecInput {
  code: string;
  language?: PtcLanguage;
  kernelId?: string;
  sessionId?: string;
  stateful?: boolean;
  batch?: boolean;
  timeoutMs?: number;
  agentName?: string;
  slotId?: string;
  epochId?: string;
}

export interface LabPtcExecResult {
  ok: boolean;
  output: string;
  error?: string;
  sessionId?: string;
  kernelId?: string;
  policyBlocked?: boolean;
  durationMs: number;
  richOutputs?: LabRichOutput[];
  executionCount?: number;
  kernelKind?: 'ipython-persistent' | 'subprocess';
  stdout?: string;
  stderr?: string;
  variablesCount?: number;
}

export interface LabChangeSeriesBucket {
  date: string;
  label: string;
  added: number;
  deleted: number;
  net: number;
  events: number;
}

export interface LabChangeSeriesReport {
  days: number;
  buckets: LabChangeSeriesBucket[];
  totals: {
    added: number;
    deleted: number;
    net: number;
  };
}

export interface LabExportTracesNotebookInput {
  sessionId?: string;
  slotId?: string;
  agentName?: string;
  source?: LabTraceSource;
  outRelPath?: string;
  target?: 'workspace' | 'product';
  title?: string;
  limit?: number;
}

export interface LabExportTracesNotebookResult {
  target: 'workspace' | 'product';
  outRelPath: string;
  traceCount: number;
  cellCount: number;
  contentHash?: string;
  absPath?: string;
}

export interface LabHealthResult {
  ok: boolean;
  ptc: {
    ipython: PtcIpythonPoolHealth;
    backendMode: 'ipython-persistent' | 'subprocess';
    totalExecutions: number;
    successExecutions: number;
    errorExecutions: number;
    activeSessionIds: string[];
    sessions: PtcSessionSummary[];
  };
  totalTraces: number;
  notebookCount: number;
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
  saveNotebook(params: { relPath: string; notebook: LabNotebookDocument }): Promise<{
    relPath: string;
    contentHash: string;
    notebook: LabNotebookDocument;
  }>;
  executeCell(params: LabExecuteCellInput): Promise<LabExecuteCellResult>;
  exportTracesAsNotebook(params?: LabExportTracesNotebookInput): Promise<LabExportTracesNotebookResult>;
}

// ---------- quote.* 文献、摘录与引用溯源子引擎（Phase 3A，纯类型镜像） ----------

export type QuoteCitationStyle =
  | 'bibtex'
  | 'apa'
  | 'ieee'
  | 'mla'
  | 'chicago'
  | 'gbt7714';

export interface QuotePaperInput {
  title: string;
  authors?: string[];
  year?: number | string;
  venue?: string;
  itemType?: string;
  doi?: string;
  arxivId?: string;
  url?: string;
  pdfUrl?: string;
  abstract?: string;
  citeKey?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  date?: string;
  tags?: string[];
  sourceKey?: string;
  aliases?: string[];
  extra?: Record<string, unknown>;
}

export interface NormalizedQuotePaper {
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  itemType: string;
  doi?: string;
  arxivId?: string;
  url?: string;
  pdfUrl?: string;
  abstract?: string;
  citeKey: string;
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  date?: string;
  tags: string[];
  sourceKey?: string;
  extra?: Record<string, unknown>;
}

export interface QuotePaperRecord {
  id: string;
  kind: 'quote.paper';
  label: string;
  aliases: string[];
  paper: NormalizedQuotePaper;
  node: PointerNode;
  created: boolean;
}

export interface QuoteExcerptRecord {
  id: string;
  kind: 'quote.excerpt';
  label: string;
  paperId: string;
  paperTitle: string;
  citeKey?: string;
  quoteText: string;
  note?: string;
  page?: string;
  color?: string;
  tags: string[];
  locator?: string;
  aliases: string[];
  createdAt: number;
  updatedAt: number;
  node: PointerNode;
}

export interface CreateExcerptInput {
  paper?: QuotePaperInput;
  paperIdOrAlias?: string;
  quoteText: string;
  note?: string;
  page?: string | number;
  color?: string;
  tags?: string[];
  alias?: string;
  aliases?: string[];
  locator?: string;
  extra?: Record<string, unknown>;
}

export interface CreateExcerptResult {
  paper: QuotePaperRecord;
  excerpt: QuoteExcerptRecord;
}

export interface QuotePaperDetail extends QuotePaperRecord {
  excerpts: QuoteExcerptRecord[];
  excerptCount: number;
  decomposed: DecomposeResult;
}

export interface ListExcerptsInput {
  paperIdOrAlias?: string;
  query?: string;
  limit?: number;
}

export interface FormatCitationInput {
  paper?: QuotePaperInput;
  paperIdOrAlias?: string;
  style: QuoteCitationStyle;
}

export interface FormatCitationResult {
  style: QuoteCitationStyle;
  citeKey: string;
  text: string;
}

export interface ExportBibtexInput {
  paperIds?: string[];
  targetVaultPath?: string;
}

export interface ExportBibtexResult {
  bibtex: string;
  count: number;
  paperIds: string[];
  writtenPath?: string;
  contentHash?: string;
}

export interface QuoteHealthResult {
  ok: boolean;
  paperCount: number;
  excerptCount: number;
  supportedStyles: QuoteCitationStyle[];
}

export interface QuoteApi {
  resolveDoi(params: { doi: string }): Promise<QuotePaperInput>;
  resolveArxiv(params: { arxivId: string }): Promise<QuotePaperInput>;
  formatCitation(params: FormatCitationInput): Promise<FormatCitationResult>;
  upsertPaper(params: { paper: QuotePaperInput }): Promise<QuotePaperRecord>;
  createExcerpt(params: CreateExcerptInput): Promise<CreateExcerptResult>;
  getPaper(params: { idOrAlias: string }): Promise<QuotePaperDetail | null>;
  listExcerpts(params?: ListExcerptsInput): Promise<QuoteExcerptRecord[]>;
  exportBibtex(params?: ExportBibtexInput): Promise<ExportBibtexResult>;
  health(): Promise<QuoteHealthResult>;
}

export interface CacheApi {
  get(params: { key: string }): Promise<{ found: boolean; value?: unknown }>;
  set(params: { key: string; value: unknown; ttlMs?: number }): Promise<{ ok: boolean; key: string }>;
  getStats(): Promise<Record<string, number>>;
  invalidate(params?: { key?: string; prefix?: string; all?: boolean }): Promise<{ removed: number }>;
}

// ---------- cards.* 间隔重复记忆卡（Unicards，服务端 @uni/unidataengine CardsCore 镜像） ----------

/** 牌组（name 为 "Parent::Child" 完整层级路径） */
export interface CardsDeck {
  id: string;
  name: string;
  dailyNewLimit: number;
  dailyReviewLimit: number;
  desiredRetention: number;
  createdAt: number;
  updatedAt: number;
}

/** 牌组清单项（含层级 rollup 实时计数） */
export interface CardsDeckSummary extends CardsDeck {
  newCount: number;
  learningCount: number;
  dueCount: number;
  totalCount: number;
}

/** 讲义/课程单元（M:N 组织主单元，name 为 "Parent::Child" 完整层级路径） */
export interface CardsLecture {
  id: string;
  name: string;
  description: string;
  sourcePointer?: string;
  dailyNewLimit: number;
  dailyReviewLimit: number;
  desiredRetention: number;
  createdAt: number;
  updatedAt: number;
}

/** 讲义清单项（含 M:N 笔记数与实时 FSRS 计数） */
export interface LectureSummary extends CardsLecture {
  newCount: number;
  learningCount: number;
  dueCount: number;
  totalCount: number;
  noteCount: number;
}

export interface UpsertLectureInput {
  id?: string;
  name: string;
  description?: string;
  sourcePointer?: string;
  dailyNewLimit?: number;
  dailyReviewLimit?: number;
  desiredRetention?: number;
}

export interface CardsCardTemplate {
  name?: string;
  front: string;
  back: string;
}

/** 笔记类型（内置：basic / basic-reversed / cloze，或自定义模板） */
export interface CardsNoteType {
  id: string;
  name: string;
  type: 'standard' | 'cloze';
  fields: string[];
  templates: CardsCardTemplate[];
  css?: string;
}

export interface UpsertModelInput {
  id?: string;
  name: string;
  type?: 'standard' | 'cloze';
  fields: string[];
  templates: CardsCardTemplate[];
  css?: string;
}

export interface UpsertNoteInput {
  id?: string;
  modelId: string;
  deckId?: string;
  lectureIds?: string[];
  fields: Record<string, string>;
  tags?: string[];
  sourcePointer?: string;
}

export type CardsCardState = 'new' | 'learning' | 'review' | 'relearning';

/** 卡片（调度原子：一条 Note 的一个序号出卡） */
export interface CardsCard {
  id: string;
  noteId: string;
  deckId: string;
  ord: number;
  state: CardsCardState;
  due: number;
  intervalDays: number;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  lastReview?: number;
  step?: number;
  suspended: boolean;
  buriedUntil?: number;
  flag: number;
  createdAt: number;
  updatedAt: number;
}

/** 笔记（字段 + 标签 + 可选源指针） */
export interface CardsNote {
  id: string;
  modelId: string;
  deckId: string;
  fields: Record<string, string>;
  tags: string[];
  sourcePointer?: string;
  createdAt: number;
  updatedAt: number;
}

/** 复习评分：1=Again 2=Hard 3=Good 4=Easy */
export type CardsRating = 1 | 2 | 3 | 4;

/** 单档评分调度预览 */
export interface CardsRatingPreview {
  intervalText: string;
  nextDue: number;
  nextState: CardsCardState;
}

/** 复习队列项（服务端已渲染正反面 + 四档预览） */
export interface CardsQueueItem {
  card: CardsCard;
  note: CardsNote;
  deck: CardsDeck;
  lectureIds: string[];
  lectureNames: string[];
  renderedFront: string;
  renderedBack: string;
  previews: Record<CardsRating, CardsRatingPreview>;
}

/** 卡片清单行（附笔记与渲染预览） */
export interface CardsCardRow {
  card: CardsCard;
  note: CardsNote;
  deckName: string;
  lectureIds: string[];
  lectureNames: string[];
  frontPreview: string;
  backPreview: string;
}

/** 学习统计 */
export interface CardsStats {
  todayReviewed: number;
  retention: number;
  breakdown: {
    new: number;
    learning: number;
    review: number;
    suspended: number;
    buried: number;
    total: number;
  };
  heatmap: Array<{ date: string; count: number }>;
}

/** 后端引擎元信息 */
export interface CardsBackendInfo {
  engine: 'anki-native' | 'unicards-ts';
  ankiVersion?: string;
  collectionPath?: string;
  fsrsEnabled: boolean;
  deckCount: number;
  noteCount: number;
  cardCount: number;
}

/** .apkg 导入结果 */
export interface ImportApkgResult {
  filePath: string;
  notesFound: number;
  notesAdded: number;
  notesUpdated: number;
  cardsAdded: number;
  totalNotes: number;
  totalCards: number;
}

/** .apkg 导出结果 */
export interface ExportApkgResult {
  outPath: string;
  deckId: string | null;
  includeScheduling: boolean;
  includeMedia: boolean;
  sizeBytes: number;
}

/** FSRS 参数优化结果 */
export interface OptimizeFsrsResult {
  ok: boolean;
  fsrsEnabled: boolean;
  optimized: boolean;
  parameters: number[];
  logLoss?: number;
  rmse?: number;
  message: string;
}

/** cards.* / anki.* 命名空间 API */
export interface CardsApi {
  backendInfo(): Promise<CardsBackendInfo>;
  listDecks(): Promise<CardsDeckSummary[]>;
  upsertDeck(params: {
    id?: string;
    name: string;
    dailyNewLimit?: number;
    dailyReviewLimit?: number;
    desiredRetention?: number;
  }): Promise<CardsDeck>;
  deleteDeck(params: { id: string }): Promise<{
    id: string;
    deleted: boolean;
    removedNotes: number;
    removedCards: number;
  }>;
  listLectures(): Promise<LectureSummary[]>;
  upsertLecture(params: UpsertLectureInput): Promise<CardsLecture>;
  deleteLecture(params: { id: string; deleteOrphanNotes?: boolean }): Promise<{
    id: string;
    deleted: boolean;
    removedLinks: number;
    removedNotes: number;
    removedCards: number;
  }>;
  setNoteLectures(params: { noteId: string; lectureIds: string[] }): Promise<{
    noteId: string;
    lectureIds: string[];
    lectureNames: string[];
  }>;
  addNotesToLecture(params: { lectureId: string; noteIds: string[] }): Promise<{
    lectureId: string;
    count: number;
    noteIds: string[];
  }>;
  removeNotesFromLecture(params: { lectureId: string; noteIds: string[] }): Promise<{
    lectureId: string;
    count: number;
    noteIds: string[];
  }>;
  listModels(): Promise<CardsNoteType[]>;
  upsertModel(params: UpsertModelInput): Promise<CardsNoteType>;
  deleteModel(params: { id: string }): Promise<{ id: string; deleted: boolean }>;
  listCards(params?: {
    query?: string;
    deckId?: string;
    lectureId?: string;
    limit?: number;
  }): Promise<CardsCardRow[]>;
  upsertNote(params: UpsertNoteInput): Promise<{ note: CardsNote; cards: CardsCard[] }>;
  deleteNotes(params: { noteIds: string[] }): Promise<{ deleted: number; removedCards: number }>;
  getQueue(params?: { deckId?: string; lectureId?: string; limit?: number }): Promise<CardsQueueItem[]>;
  answer(params: { cardId: string; rating: CardsRating; elapsedMs?: number }): Promise<{
    card: CardsCard;
    log: Record<string, unknown>;
    deck: CardsDeckSummary;
    next: CardsQueueItem | null;
  }>;
  undo(): Promise<{ restored: boolean; card?: CardsCard; removedLogId?: string }>;
  setCardState(params: {
    cardIds: string[];
    suspended?: boolean;
    buried?: boolean;
    flag?: number;
    deckId?: string;
  }): Promise<{ updated: number }>;
  stats(params?: { deckId?: string; lectureId?: string; days?: number }): Promise<CardsStats>;
  previewNote(params: {
    modelId: string;
    fields: Record<string, string>;
    ord?: number;
  }): Promise<{ front: string; back: string; ords: number[] }>;
  seedDemo(): Promise<{ seeded: boolean; addedDecks: number; addedNotes: number; addedCards: number }>;
  importApkg(params: { filePath: string }): Promise<ImportApkgResult>;
  exportApkg(params?: {
    outPath?: string;
    deckId?: string;
    includeScheduling?: boolean;
    includeMedia?: boolean;
  }): Promise<ExportApkgResult>;
  optimizeFsrs(params?: { deckId?: string; healthCheck?: boolean }): Promise<OptimizeFsrsResult>;
  artifacts: {
    list(): Promise<UniAnkiArtifactsListResult>;
    get(params: UniAnkiArtifactGetInput): Promise<UniAnkiArtifactGetResult>;
    upsert(params: UniAnkiArtifactUpsertInput): Promise<UniAnkiArtifactUpsertResult>;
    delete(params: UniAnkiArtifactDeleteInput): Promise<UniAnkiArtifactDeleteResult>;
  };
}

export type AnkiApi = CardsApi;

// ---------- office.* LibreOffice 后端（UniOffice / Unidoc，服务端 @uni/unidataengine OfficeCore 镜像） ----------

/** 可靠转换目标格式 */
export type OfficeTargetFormat =
  | 'pdf'
  | 'docx'
  | 'xlsx'
  | 'pptx'
  | 'odt'
  | 'ods'
  | 'odp'
  | 'html'
  | 'txt'
  | 'csv'
  | 'png';

/** office.health 返回项：LibreOffice 后端可用性报告 */
export interface OfficeHealthResult {
  available: boolean;
  binaryPath: string | null;
  version: string | null;
  unoAvailable: boolean;
  supportedInputFormats: string[];
  supportedOutputFormats: OfficeTargetFormat[];
}

/** office.convert 返回项 */
export interface OfficeConvertResult {
  ok: boolean;
  format: OfficeTargetFormat;
  mimeType: string;
  dataBase64: string;
  text?: string;
  durationMs: number;
  cached: boolean;
  outputFileName?: string;
}

export interface OfficeDocHeading {
  level: number;
  text: string;
}

export interface OfficeSheetData {
  name: string;
  rows: string[][];
}

export interface OfficeSlideItem {
  index: number;
  title: string;
  bullets: string[];
  notes?: string;
}

/** office.inspect 返回项（document / spreadsheet / presentation 三态） */
export interface OfficeInspectResult {
  ok: boolean;
  kind: 'document' | 'spreadsheet' | 'presentation';
  fileName: string;
  backend: 'libreoffice' | 'pure-js';
  durationMs: number;
  cached: boolean;
  document?: {
    title: string;
    headings: OfficeDocHeading[];
    paragraphs: string[];
    rawText: string;
    htmlPreview: string;
  };
  spreadsheet?: { sheets: OfficeSheetData[] };
  presentation?: { title: string; slides: OfficeSlideItem[] };
}

/** office.renderPreview 返回项（LibreOffice 渲染 HTML / PDF） */
export interface OfficeRenderPreviewResult {
  ok: boolean;
  format: 'html' | 'pdf';
  html?: string;
  pdfBase64?: string;
  mimeType: string;
  durationMs: number;
  cached: boolean;
}

/** 纯 JS 统一结构化解析文档类型 */
export type OfficeParsedKind = 'docx' | 'xlsx' | 'pptx' | 'csv';

export interface OfficeDocumentSection {
  index: number;
  title: string;
  level: number;
  paragraphs: string[];
  text: string;
}

export type OfficeChildPointerKind = 'office.section' | 'office.sheet' | 'office.slide';

export interface OfficeParseDocumentInput {
  /** Vault 相对路径（或 vault:// / unidoc:// URI）或服务端本地安全绝对路径 */
  filePath?: string;
  /** 可选原始字节 Base64（与 filePath 二选一或同时传入） */
  contentBase64?: string;
  /** 文件名（仅传 contentBase64 时必填） */
  fileName?: string;
  /** 解析完成后是否同步注册为 Pointer Kernel 节点与子图 */
  indexToPointers?: boolean;
}

export interface OfficeIndexToPointersInput {
  /** Vault 相对路径（或 vault:// / unidoc:// URI）或服务端本地安全绝对路径 */
  filePath: string;
  /** 可选原始字节 Base64（缺省时按 filePath 读取） */
  contentBase64?: string;
  /** 可选显式文件名 */
  fileName?: string;
}

/** office.indexToPointers 返回项 */
export interface OfficeIndexPointersResult {
  ok: true;
  kind: OfficeParsedKind;
  filePath: string;
  fileName: string;
  contentHash: string;
  docPointerId: string;
  docNode: PointerNode;
  aliases: string[];
  children: PointerNode[];
  childKind: OfficeChildPointerKind;
  childCount: number;
  decomposed: DecomposeResult;
}

/** office.parseDocument 返回项（纯 JS 解析，零 LibreOffice 依赖） */
export interface OfficeParsedDocument {
  ok: true;
  kind: OfficeParsedKind;
  format: string;
  fileName: string;
  filePath?: string;
  contentHash: string;
  title: string;
  summary: string;
  rawText: string;
  headings: OfficeDocHeading[];
  paragraphs: string[];
  sections: OfficeDocumentSection[];
  sheets: OfficeSheetData[];
  slides: OfficeSlideItem[];
  backend: 'pure-js';
  durationMs: number;
  indexed?: OfficeIndexPointersResult;
}

/** office.* 命名空间 API */
export interface OfficeApi {
  /** LibreOffice 后端健康报告（二进制 / 版本 / UNO / 格式矩阵） */
  health(params?: { sofficePath?: string; force?: boolean }): Promise<OfficeHealthResult>;
  /** 格式转换（contentBase64 / path 二选一 + fileName + targetFormat） */
  convert(params: {
    path?: string;
    contentBase64?: string;
    fileName: string;
    targetFormat: OfficeTargetFormat;
    sofficePath?: string;
    timeoutMs?: number;
  }): Promise<OfficeConvertResult>;
  /** 结构化检视：文档 / 电子表格（含公式求值）/ 演示文稿 */
  inspect(params: {
    path?: string;
    contentBase64?: string;
    fileName: string;
    sofficePath?: string;
    timeoutMs?: number;
  }): Promise<OfficeInspectResult>;
  /** 高保真预览：LibreOffice 渲染 HTML / PDF */
  renderPreview(params: {
    path?: string;
    contentBase64?: string;
    fileName: string;
    format?: 'html' | 'pdf';
    sofficePath?: string;
    timeoutMs?: number;
  }): Promise<OfficeRenderPreviewResult>;
  /** 纯 JS 统一结构化文档解析（docx/xlsx/pptx/csv/odt/rtf，可选同步指针索引） */
  parseDocument(params: OfficeParseDocumentInput): Promise<OfficeParsedDocument>;
  /** 将 Office 文档及章节/工作表/幻灯片注册为 Pointer Kernel `office.doc` 与 `decompose` 子图 */
  indexToPointers(params: OfficeIndexToPointersInput): Promise<OfficeIndexPointersResult>;
}

// ---------- materials.* UniMaterials 复合原料库契约 ----------

export type MaterialAssetType =
  | 'paper'
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'webpage'
  | 'code'
  | 'document'
  | 'font'
  | 'archive'
  | 'other';

export type MaterialTriageStatus = 'inbox' | 'curated' | 'archived';

export type MaterialAttachmentRole =
  | 'primary'
  | 'supplement'
  | 'transcript'
  | 'thumbnail'
  | 'snapshot';

export type MaterialIngestSourceType =
  | 'file'
  | 'url'
  | 'doi'
  | 'arxiv'
  | 'bibtex'
  | 'ris'
  | 'text'
  | 'zotero';

export interface MaterialCreator {
  name: string;
  role?: string;
  affiliation?: string;
  orcid?: string;
}

export interface MaterialAnnotationLocator {
  page?: number;
  quoteText?: string;
  rect?: [number, number, number, number];
  timestampMs?: number;
}

export interface MaterialAttachmentRecord {
  id: string;
  pointerId: string;
  materialId: string;
  role: MaterialAttachmentRole;
  label: string;
  mimeType?: string;
  vaultRelPath?: string;
  materialsRelPath?: string;
  sourceUrl?: string;
  byteSize?: number;
  contentHash?: string | null;
  vaultPointerId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MaterialAnnotationRecord {
  id: string;
  pointerId: string;
  materialId: string;
  targetAttachmentId?: string;
  quoteText?: string;
  note?: string;
  locator?: MaterialAnnotationLocator;
  color?: string;
  tags: string[];
  quoteExcerptId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MaterialTagRecord {
  id: string;
  slug: string;
  name: string;
  parentTagId?: string;
  aliases: string[];
  color?: string;
  group?: string;
  description?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MaterialTagTreeNode extends MaterialTagRecord {
  children: MaterialTagTreeNode[];
}

export interface MaterialCollectionRecord {
  id: string;
  pointerId: string;
  name: string;
  description?: string;
  icon?: string;
  sortOrder?: number;
  parentCollectionId?: string;
  itemIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface MaterialCollectionTreeNode extends MaterialCollectionRecord {
  children: MaterialCollectionTreeNode[];
}

export interface MaterialFilterAst {
  query?: string;
  assetTypes?: MaterialAssetType[];
  triageStatuses?: MaterialTriageStatus[];
  tagSlugs?: string[];
  includeSubtags?: boolean;
  collectionId?: string;
  vaultDir?: string;
  minRating?: number;
  yearFrom?: number;
  yearTo?: number;
}

export interface MaterialSmartCollectionRecord {
  id: string;
  pointerId: string;
  name: string;
  description?: string;
  filterAst: MaterialFilterAst;
  mode: 'ast' | 'sql' | 'cypher';
  compiledQuery?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MaterialItemRecord {
  pointerId: string;
  id: string;
  assetType: MaterialAssetType;
  title: string;
  triageStatus: MaterialTriageStatus;
  rating: number;
  creators: MaterialCreator[];
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
  sourceUrl?: string;
  vaultRelPath?: string;
  materialsRelPath?: string;
  mimeType?: string;
  byteSize?: number;
  contentHash?: string | null;
  canonicalHash?: string | null;
  customFields: Record<string, unknown>;
  tags: MaterialTagRecord[];
  collectionIds: string[];
  attachments: MaterialAttachmentRecord[];
  annotations: MaterialAnnotationRecord[];
  quotePaperId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MaterialItemDetail extends MaterialItemRecord {
  whereUsed: PointerNode[];
}

export interface MaterialIngestInput {
  sourceType: MaterialIngestSourceType;
  payload: string;
  title?: string;
  assetType?: MaterialAssetType;
  collectionId?: string;
  tags?: string[];
  triageStatus?: MaterialTriageStatus;
  meta?: Record<string, unknown>;
}

export interface MaterialIngestResult {
  item: MaterialItemRecord;
  items: MaterialItemRecord[];
  created: boolean;
  deduplicated: boolean;
  clusterMatches: MaterialItemRecord[];
  warning?: string;
}

export interface MaterialExportBibliographyInput {
  itemIds?: string[];
  collectionId?: string;
  format: 'bibtex' | 'csl-json' | 'ris' | 'markdown';
  outRelPath?: string;
  writeToProduct?: boolean;
}

export interface MaterialExportBibliographyResult {
  content: string;
  count: number;
  format: 'bibtex' | 'csl-json' | 'ris' | 'markdown';
  outPath?: string;
  outRelPath?: string;
}

export interface MaterialExportAnnotationsInput {
  materialId?: string;
  pdfPath?: string;
  format?: 'markdown' | 'json' | 'both';
  outRelPath?: string;
}

export interface MaterialExportAnnotationsResult {
  outPath: string;
  outRelPath: string;
  markdown: string;
  jsonPath?: string;
  jsonRelPath?: string;
  count: number;
}

export interface MaterialImportFolderResult {
  importedCount: number;
  createdCount?: number;
  updatedCount?: number;
  deduplicatedCount: number;
  items: MaterialItemRecord[];
}

export interface MaterialSyncZoteroResult {
  syncedCount: number;
  createdCount: number;
  updatedCount: number;
  mode: string;
  collection?: string;
  items: MaterialItemRecord[];
}

export interface MaterialMigrateLegacyResult {
  migrated: number;
  skipped: number;
  itemIds: string[];
}

export interface MaterialSmartCollectionEvalResult {
  collection: MaterialSmartCollectionRecord;
  items: MaterialItemRecord[];
  count: number;
}

export interface MaterialsInfoResult {
  materialsRoot: string;
  workspaceRoot: string;
  productRoot: string;
  exists?: boolean;
  counts: {
    items: number;
    attachments: number;
    annotations: number;
    tags: number;
    collections: number;
    smartCollections: number;
  };
}

export interface MaterialsApi {
  info(params?: Record<string, never>): Promise<MaterialsInfoResult>;
  ingest(params: MaterialIngestInput): Promise<MaterialIngestResult>;
  list(params?: {
    assetType?: MaterialAssetType;
    triageStatus?: MaterialTriageStatus;
    collectionId?: string;
    vaultDir?: string;
    minRating?: number;
    yearFrom?: number;
    yearTo?: number;
    sortBy?: 'createdAt' | 'updatedAt' | 'title' | 'rating' | 'year';
    sortDir?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }): Promise<MaterialItemRecord[]>;
  search(
    params?: MaterialFilterAst & {
      sortBy?: 'createdAt' | 'updatedAt' | 'title' | 'rating' | 'year';
      sortDir?: 'asc' | 'desc';
      limit?: number;
      offset?: number;
    }
  ): Promise<MaterialItemRecord[]>;
  get(params: { id?: string; idOrAlias?: string }): Promise<MaterialItemDetail | null>;
  updateMeta(params: {
    id: string;
    title?: string;
    assetType?: MaterialAssetType;
    triageStatus?: MaterialTriageStatus;
    rating?: number;
    creators?: Array<MaterialCreator | string>;
    year?: number | null;
    venue?: string | null;
    doi?: string | null;
    arxivId?: string | null;
    sourceUrl?: string | null;
    customFields?: Record<string, unknown>;
    replaceCustomFields?: boolean;
  }): Promise<MaterialItemRecord>;
  delete(params: { id: string }): Promise<{ id: string; deleted: boolean }>;
  attach(params: {
    materialId: string;
    role?: MaterialAttachmentRole;
    label?: string;
    mimeType?: string;
    vaultRelPath?: string;
    materialsRelPath?: string;
    sourceUrl?: string;
    contentText?: string;
    contentBase64?: string;
  }): Promise<MaterialAttachmentRecord>;
  annotate(params: {
    materialId: string;
    targetAttachmentId?: string;
    quoteText?: string;
    note?: string;
    locator?: MaterialAnnotationLocator;
    color?: string;
    tags?: string[];
  }): Promise<MaterialAnnotationRecord>;
  listAnnotations(params?: {
    materialId?: string;
    targetAttachmentId?: string;
    query?: string;
    limit?: number;
  }): Promise<MaterialAnnotationRecord[]>;
  deleteAnnotation(params: { annotationId?: string; id?: string }): Promise<{
    id: string;
    deleted: boolean;
  }>;
  exportBibliography(
    params: MaterialExportBibliographyInput
  ): Promise<MaterialExportBibliographyResult>;
  exportAnnotationsProduct(
    params?: MaterialExportAnnotationsInput
  ): Promise<MaterialExportAnnotationsResult>;
  importFolder(params?: {
    dirPath?: string;
    vaultSubdir?: string;
    materialsSubdir?: string;
    collectionId?: string;
    tags?: string[];
    recursive?: boolean;
  }): Promise<MaterialImportFolderResult>;
  syncZotero(params?: {
    collection?: string;
    limit?: number;
  }): Promise<MaterialSyncZoteroResult>;
  migrateLegacyDatasets(params?: {
    categories?: Array<'literature' | 'web' | 'materials'>;
  }): Promise<MaterialMigrateLegacyResult>;
  tagCreate(params: {
    name: string;
    slug?: string;
    parentTagId?: string;
    aliases?: string[];
    color?: string;
    group?: string;
    description?: string;
  }): Promise<MaterialTagRecord>;
  tagUpdate(params: {
    idOrSlug?: string;
    id?: string;
    name?: string;
    slug?: string;
    parentTagId?: string | null;
    aliases?: string[];
    color?: string | null;
    group?: string | null;
    description?: string | null;
  }): Promise<MaterialTagRecord>;
  tagDelete(params: { idOrSlug?: string; id?: string }): Promise<{
    id: string;
    deleted: boolean;
  }>;
  tagAssign(params: {
    itemId: string;
    tagIdsOrSlugs?: string[];
    tags?: string[];
    createIfMissing?: boolean;
  }): Promise<MaterialItemRecord>;
  tagUnassign(params: {
    itemId: string;
    tagIdsOrSlugs?: string[];
    tags?: string[];
  }): Promise<MaterialItemRecord>;
  tagTree(params?: Record<string, never>): Promise<MaterialTagTreeNode[]>;
  collectionCreate(params: {
    name: string;
    description?: string;
    icon?: string;
    sortOrder?: number;
    parentCollectionId?: string;
  }): Promise<MaterialCollectionRecord>;
  collectionUpdate(params: {
    id: string;
    name?: string;
    description?: string | null;
    icon?: string | null;
    sortOrder?: number;
    parentCollectionId?: string | null;
  }): Promise<MaterialCollectionRecord>;
  collectionDelete(params: { id: string }): Promise<{ id: string; deleted: boolean }>;
  collectionAddItems(params: {
    collectionId: string;
    itemIds: string[];
  }): Promise<MaterialCollectionRecord>;
  collectionRemoveItems(params: {
    collectionId: string;
    itemIds: string[];
  }): Promise<MaterialCollectionRecord>;
  collectionTree(params?: Record<string, never>): Promise<MaterialCollectionTreeNode[]>;
  smartCollectionCreate(params: {
    name: string;
    description?: string;
    filterAst?: MaterialFilterAst;
    mode?: 'ast' | 'sql' | 'cypher';
    compiledQuery?: string;
  }): Promise<MaterialSmartCollectionRecord>;
  smartCollectionDelete(params: { id: string }): Promise<{ id: string; deleted: boolean }>;
  smartCollectionEval(params: { id: string }): Promise<MaterialSmartCollectionEvalResult>;
}

// ---------- design.* UniDesign 契约 ----------

export type DesignShapeType =
  | 'frame'
  | 'rect'
  | 'ellipse'
  | 'text'
  | 'path'
  | 'line'
  | 'image'
  | 'component_instance';

export type DesignLayoutMode = 'none' | 'flex' | 'grid';

export interface DesignShapeNode {
  id: string;
  name: string;
  type: DesignShapeType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  opacity?: number;
  visible?: boolean;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  rx?: number;
  text?: string;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: string | number;
  textAlign?: string;
  pathData?: string;
  x2?: number;
  y2?: number;
  materialPtrId?: string;
  componentId?: string;
  overrides?: Record<string, unknown>;
  tokenBindings?: Record<string, string>;
  layoutMode?: DesignLayoutMode;
  cssLayoutProps?: Record<string, string | number>;
  children?: DesignShapeNode[];
}

export type DesignSyncMode = 'local' | 'penpot-pull' | 'penpot-bidi';

export interface DesignExportPreset {
  format: 'svg' | 'png' | 'pdf' | 'css' | 'json';
  scale?: number;
  suffix?: string;
}

export interface DesignFileRecord {
  id: string;
  pointerId: string;
  name: string;
  schemaVersion: string;
  syncMode: DesignSyncMode;
  penpotFileId?: string;
  penpotTeamId?: string;
  lastSyncedRev?: string;
  defaultTokenSetId?: string;
  vaultRelPath?: string;
  canonicalHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DesignPageRecord {
  id: string;
  pointerId: string;
  fileId: string;
  name: string;
  index: number;
  background?: string;
  penpotPageId?: string;
  boardCount: number;
  canonicalHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DesignBoardRecord {
  id: string;
  pointerId: string;
  fileId: string;
  pageId: string;
  name: string;
  width: number;
  height: number;
  x?: number;
  y?: number;
  background?: string;
  layoutMode: DesignLayoutMode;
  cssLayoutProps: Record<string, string | number>;
  nodes: DesignShapeNode[];
  tokenSetId?: string;
  materialPtrIds?: string[];
  exportPresets?: DesignExportPreset[];
  penpotBoardId?: string;
  canonicalHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DesignComponentVariant {
  name: string;
  props: Record<string, unknown>;
  nodes?: DesignShapeNode[];
  cssRules?: Record<string, string | number>;
}

export interface DesignComponentPropSchema {
  type: string;
  default?: unknown;
  description?: string;
}

export interface DesignComponentRecord {
  id: string;
  pointerId: string;
  fileId: string;
  name: string;
  variantGroup?: string;
  variants: DesignComponentVariant[];
  propsSchema: Record<string, DesignComponentPropSchema>;
  nodes: DesignShapeNode[];
  cssRules: Record<string, string | number>;
  penpotComponentId?: string;
  canonicalHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface W3CTokenLeaf {
  $value: unknown;
  $type?: string;
  $description?: string;
  $extensions?: Record<string, unknown>;
}

export interface W3CTokenTree {
  [key: string]: W3CTokenLeaf | W3CTokenTree | unknown;
}

export interface W3CTokenSetRecord {
  id: string;
  pointerId: string;
  fileId: string;
  slug: string;
  name: string;
  format: 'w3c-dtcg';
  tokens: W3CTokenTree;
  parentSetId?: string;
  themeGroup?: string;
  canonicalHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ResolvedDesignToken {
  path: string;
  kebabName: string;
  value: unknown;
  rawValue: unknown;
  type?: string;
  description?: string;
  sourceSetId: string;
  aliasChain: string[];
}

export interface WcagContrastResult {
  ratio: number;
  aa: boolean;
  aaa: boolean;
  aaLarge: boolean;
}

export interface WcagContrastPair extends WcagContrastResult {
  foregroundPath: string;
  backgroundPath: string;
  foregroundHex: string;
  backgroundHex: string;
}

export interface DesignTokenResolveResult {
  setId: string;
  tokens: Record<string, ResolvedDesignToken>;
  flatValues: Record<string, unknown>;
  warnings: string[];
  contrastPairs: WcagContrastPair[];
}

export type DesignTokenCompileFormat = 'w3c' | 'css' | 'tailwind' | 'ts';

export interface PenpotBridgeConfig {
  baseUrl?: string;
  accessToken?: string;
  mcpUrl?: string;
  pluginWsUrl?: string;
  teamId?: string;
  timeoutMs?: number;
}

export interface PenpotStatusResult {
  configured: boolean;
  reachability: 'unconfigured' | 'reachable' | 'unreachable' | 'auth_error';
  baseUrl?: string;
  mcpUrl?: string;
  pluginWsUrl?: string;
  latencyMs?: number;
  serverVersion?: string;
  profile?: Record<string, unknown>;
  error?: string;
}

export interface PenpotPullInput {
  penpotFileId: string;
  fileId?: string;
  name?: string;
}

export interface PenpotPullResult {
  ok: boolean;
  configured: boolean;
  reachability: PenpotStatusResult['reachability'];
  file?: DesignFileRecord;
  pagesImported: number;
  boardsImported: number;
  componentsImported: number;
  tokenSetsImported: number;
  rev?: string;
  error?: string;
}

export interface PenpotPushInput {
  fileId: string;
  penpotFileId?: string;
  comment?: string;
}

export interface PenpotPushResult {
  ok: boolean;
  configured: boolean;
  reachability: PenpotStatusResult['reachability'];
  fileId: string;
  penpotFileId?: string;
  rev?: string;
  error?: string;
}

export type DesignBakeTarget =
  | 'svg'
  | 'tokens-json'
  | 'tokens-css'
  | 'tailwind'
  | 'ts'
  | 'html';

export interface DesignBakeInput {
  fileId: string;
  boardIds?: string[];
  tokenSetId?: string;
  outDirRelPath?: string;
  targets?: DesignBakeTarget[];
  title?: string;
  stripAnchors?: boolean;
}

export interface DesignBakeArtifact {
  kind: string;
  relPath: string;
  absPath: string;
  contentHash: string;
  byteSize: number;
}

export interface DesignBakeResult {
  fileId: string;
  outDirRelPath: string;
  artifacts: DesignBakeArtifact[];
  strippedAnchorsCount: number;
  bakedAt: number;
}

export interface DesignWhereUsedUsage {
  pointerId: string;
  kind: string;
  label: string;
  relType: string;
  node: PointerNode;
}

export interface DesignWhereUsedResult {
  target: PointerNode | null;
  usages: DesignWhereUsedUsage[];
}

export interface DesignCounts {
  files: number;
  pages: number;
  boards: number;
  components: number;
  tokenSets: number;
}

export interface DesignInfoResult {
  materialsRoot: string;
  workspaceRoot: string;
  productRoot: string;
  counts: DesignCounts;
  penpotConfigured: boolean;
}

export interface DesignHealthResult {
  ok: boolean;
  dbOpen: boolean;
  counts: DesignCounts;
  penpotConfigured: boolean;
}

export interface UpsertDesignFileInput {
  id?: string;
  name: string;
  schemaVersion?: string;
  syncMode?: DesignSyncMode;
  penpotFileId?: string;
  penpotTeamId?: string;
  lastSyncedRev?: string;
  defaultTokenSetId?: string;
  vaultRelPath?: string;
  derivedFromPtrId?: string;
}

export interface UpsertDesignPageInput {
  id?: string;
  fileId: string;
  name: string;
  index?: number;
  background?: string;
  penpotPageId?: string;
}

export interface UpsertDesignBoardInput {
  id?: string;
  fileId: string;
  pageId: string;
  name: string;
  width: number;
  height: number;
  x?: number;
  y?: number;
  background?: string;
  layoutMode?: DesignLayoutMode;
  cssLayoutProps?: Record<string, string | number>;
  nodes?: DesignShapeNode[];
  tokenSetId?: string;
  materialPtrIds?: string[];
  exportPresets?: DesignExportPreset[];
  penpotBoardId?: string;
  derivedFromPtrId?: string;
}

export interface UpsertDesignComponentInput {
  id?: string;
  fileId: string;
  name: string;
  variantGroup?: string;
  variants?: DesignComponentVariant[];
  propsSchema?: Record<string, DesignComponentPropSchema>;
  nodes?: DesignShapeNode[];
  cssRules?: Record<string, string | number>;
  penpotComponentId?: string;
}

export interface UpsertTokenSetInput {
  id?: string;
  fileId: string;
  slug?: string;
  name: string;
  tokens: W3CTokenTree;
  parentSetId?: string;
  themeGroup?: string;
  derivedFromPtrId?: string;
}

export interface DesignApi {
  health(params?: Record<string, never>): Promise<DesignHealthResult>;
  info(params?: Record<string, never>): Promise<DesignInfoResult>;
  fileCreate(params: UpsertDesignFileInput): Promise<DesignFileRecord>;
  fileGet(params: { idOrPtrOrAlias?: string; id?: string; fileId?: string }): Promise<DesignFileRecord | null>;
  fileList(params?: Record<string, never>): Promise<DesignFileRecord[]>;
  fileDelete(params: { idOrPtr?: string; id?: string; fileId?: string }): Promise<{ id: string; deleted: boolean }>;
  pageUpsert(params: UpsertDesignPageInput): Promise<DesignPageRecord>;
  pageList(params: { fileId: string }): Promise<DesignPageRecord[]>;
  boardUpsert(params: UpsertDesignBoardInput): Promise<DesignBoardRecord>;
  boardGet(params: { idOrPtrOrAlias?: string; id?: string; boardId?: string }): Promise<DesignBoardRecord | null>;
  boardList(params?: { fileId?: string; pageId?: string }): Promise<DesignBoardRecord[]>;
  boardDelete(params: { idOrPtr?: string; id?: string; boardId?: string }): Promise<{ id: string; deleted: boolean }>;
  boardRenderSvg(params: {
    boardIdOrPtr?: string;
    boardId?: string;
    id?: string;
    tokenSetId?: string;
  }): Promise<{ svg: string; css: string; board: DesignBoardRecord }>;
  boardImportSvg(params: {
    fileId: string;
    pageId?: string;
    boardId?: string;
    name: string;
    svgText: string;
    tokenSetId?: string;
    layoutMode?: DesignLayoutMode;
    cssLayoutProps?: Record<string, string | number>;
  }): Promise<DesignBoardRecord>;
  componentUpsert(params: UpsertDesignComponentInput): Promise<DesignComponentRecord>;
  componentList(params?: { fileId?: string }): Promise<DesignComponentRecord[]>;
  componentInstantiate(params: {
    boardId: string;
    componentId: string;
    instanceId?: string;
    name?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    overrides?: Record<string, unknown>;
  }): Promise<{ board: DesignBoardRecord; instanceNode: DesignShapeNode }>;
  tokensList(params?: { fileId?: string }): Promise<W3CTokenSetRecord[]>;
  tokensGet(params?: {
    idOrSlugOrPtr?: string;
    tokenSetId?: string;
    id?: string;
    slug?: string;
    fileId?: string;
  }): Promise<W3CTokenSetRecord | null>;
  tokensSet(params: UpsertTokenSetInput): Promise<W3CTokenSetRecord>;
  tokensResolve(params: {
    tokenSetIdOrSlug?: string;
    tokenSetId?: string;
    id?: string;
    slug?: string;
    fileId?: string;
    strict?: boolean;
    contrastChecks?: Array<[string, string]>;
  }): Promise<DesignTokenResolveResult>;
  tokensProject(params: {
    tokenSetIdOrSlug?: string;
    tokenSetId?: string;
    id?: string;
    slug?: string;
    format: DesignTokenCompileFormat;
    fileId?: string;
    strict?: boolean;
  }): Promise<{ format: DesignTokenCompileFormat; code: string; resolved: DesignTokenResolveResult }>;
  tokensContrast(params: { fgHex: string; bgHex: string }): Promise<WcagContrastResult>;
  whereUsed(params: { ptrOrId?: string; idOrAlias?: string; id?: string }): Promise<DesignWhereUsedResult>;
  penpotConfigure(params: PenpotBridgeConfig): Promise<PenpotBridgeConfig>;
  penpotStatus(params?: Record<string, never>): Promise<PenpotStatusResult>;
  penpotPull(params: PenpotPullInput): Promise<PenpotPullResult>;
  penpotPush(params: PenpotPushInput): Promise<PenpotPushResult>;
  bake(params: DesignBakeInput): Promise<DesignBakeResult>;
}

// ---------- manager.* UniManager 契约 ----------

export type ManagerStateGroup =
  | 'backlog'
  | 'unstarted'
  | 'started'
  | 'completed'
  | 'cancelled';

export type ManagerPriority = 'urgent' | 'high' | 'medium' | 'low' | 'none';
export type ManagerIssueType = 'epic' | 'story' | 'task' | 'bug';
export type ManagerCycleStatus = 'upcoming' | 'active' | 'completed';
export type ManagerModuleStatus =
  | 'backlog'
  | 'planned'
  | 'in-progress'
  | 'paused'
  | 'completed'
  | 'cancelled';
export type ManagerMilestoneStatus = 'planned' | 'in-progress' | 'completed' | 'missed';
export type ManagerSyncMode = 'local' | 'pull' | 'push' | 'bidi';
export type ManagerBakeKind = 'report' | 'burndown' | 'release-notes';

export interface ManagerWorkflowState {
  id: string;
  name: string;
  group: ManagerStateGroup;
  color?: string;
  sequence: number;
  default?: boolean;
}

export interface ManagerProject {
  id: string;
  key: string;
  name: string;
  description: string;
  issueSeqCounter: number;
  workflowStates: ManagerWorkflowState[];
  labels: string[];
  planeWorkspaceSlug?: string | null;
  planeProjectId?: string | null;
  syncMode: ManagerSyncMode;
  pointerId: string;
  canonicalHash: string;
  createdAt: number;
  updatedAt: number;
}

export interface ManagerIssue {
  id: string;
  projectId: string;
  projectKey: string;
  sequenceId: number;
  identifier: string;
  title: string;
  descriptionMd: string;
  stateGroup: ManagerStateGroup;
  stateName: string;
  priority: ManagerPriority;
  issueType: ManagerIssueType;
  labels: string[];
  assigneeRefs: string[];
  estimatePoints: number | null;
  startDate: string | null;
  dueDate: string | null;
  parentIssueId: string | null;
  cycleId: string | null;
  moduleId: string | null;
  milestoneId: string | null;
  sortOrder: number;
  planeIssueId: string | null;
  pointerId: string;
  canonicalHash: string;
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface ManagerComment {
  id: string;
  issueId: string;
  authorRef: string;
  bodyMd: string;
  planeCommentId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ManagerCycle {
  id: string;
  projectId: string;
  projectKey: string;
  name: string;
  description: string;
  goal: string;
  startDate: string;
  endDate: string;
  status: ManagerCycleStatus;
  planeCycleId: string | null;
  pointerId: string;
  canonicalHash: string;
  createdAt: number;
  updatedAt: number;
}

export interface ManagerModule {
  id: string;
  projectId: string;
  projectKey: string;
  name: string;
  description: string;
  leadRef: string | null;
  status: ManagerModuleStatus;
  startDate: string | null;
  targetDate: string | null;
  planeModuleId: string | null;
  pointerId: string;
  canonicalHash: string;
  createdAt: number;
  updatedAt: number;
}

export interface ManagerMilestone {
  id: string;
  projectId: string;
  projectKey: string;
  name: string;
  description: string;
  targetDate: string | null;
  gateCriteria: string;
  status: ManagerMilestoneStatus;
  planeMilestoneId: string | null;
  pointerId: string;
  canonicalHash: string;
  createdAt: number;
  updatedAt: number;
}

export interface ManagerSemanticLink {
  id: string;
  srcPointerId: string;
  dstPointerId: string;
  relType: string;
  props: Record<string, unknown>;
  createdAt: number;
}

export interface ManagerBurndownPoint {
  date: string;
  idealRemainingPoints: number;
  actualRemainingPoints: number;
  completedPoints: number;
  completedCount: number;
}

export interface ManagerBurndownReport {
  cycle: ManagerCycle;
  totalPoints: number;
  completedPoints: number;
  remainingPoints: number;
  totalCount: number;
  completedCount: number;
  series: ManagerBurndownPoint[];
}

export interface ManagerModuleSummary {
  module: ManagerModule;
  totalCount: number;
  completedCount: number;
  startedCount: number;
  unstartedCount: number;
  backlogCount: number;
  cancelledCount: number;
  totalPoints: number;
  completedPoints: number;
  completionPercent: number;
  countsByStateGroup: Record<ManagerStateGroup, number>;
  blockedCount: number;
}

export interface ManagerPlaneSyncConfig {
  baseUrl: string;
  workspaceSlug: string;
  /** @deprecated Outbound credentials are configured in UniFlowEngine. */
  apiToken?: string;
  webhookSecret?: string;
  defaultProjectId?: string;
}

export interface ManagerPlaneSyncInput {
  projectId?: string;
  projectKey?: string;
  direction?: 'pull' | 'push' | 'bidi';
  dryRun?: boolean;
}

export interface ManagerPlaneConflict {
  identifier: string;
  reason: string;
}

export interface ManagerPlaneSyncResult {
  ok: boolean;
  configured: boolean;
  offline?: boolean;
  direction: 'pull' | 'push' | 'bidi';
  projectId?: string;
  pulledCount: number;
  pushedCount: number;
  skippedCount: number;
  conflicts: ManagerPlaneConflict[];
  errors: string[];
  syncedAt: number;
}

export interface ManagerPlaneStatusResult {
  configured: boolean;
  baseUrl?: string;
  workspaceSlug?: string;
  hasToken: boolean;
  hasWebhookSecret: boolean;
  online?: boolean;
  lastSyncAt: number | null;
  error?: string;
}

export interface ManagerWebhookInput {
  event: string;
  payload: Record<string, unknown>;
  signature?: string;
  rawBody?: string;
  secret?: string;
}

export interface ManagerWebhookResult {
  ok: boolean;
  accepted: boolean;
  verified: boolean;
  event: string;
  action?: string;
  entityKind?: 'issue' | 'cycle' | 'module' | 'ignored';
  entityId?: string;
  identifier?: string;
  deduplicated?: boolean;
  message?: string;
}

export interface ManagerBakeInput {
  projectIdOrKey: string;
  kind: ManagerBakeKind;
  cycleId?: string;
  moduleId?: string;
  milestoneId?: string;
  title?: string;
  outDir?: string;
}

export interface ManagerBakeOutputFile {
  outRelPath: string;
  absPath: string;
  contentHash: string;
  format: 'markdown' | 'html' | 'json';
}

export interface ManagerBakeResult {
  kind: ManagerBakeKind;
  projectKey: string;
  projectName: string;
  files: ManagerBakeOutputFile[];
  strippedPointerCount: number;
  bakedAt: number;
}

export interface ManagerDispatchAgentResponse {
  ok: boolean;
  dispatched: boolean;
  issue: ManagerIssue;
  sessionSlotId?: string;
  outcome?: 'started' | 'in_review' | 'completed' | 'blocked' | 'failed';
  summary?: string;
  comment?: ManagerComment;
  error?: string;
}

export interface ManagerLinksGraphEdge {
  id: string;
  srcId: string;
  dstId: string;
  relType: string;
  props: Record<string, unknown>;
  createdAt: number;
}

export interface ManagerLinksGraphResult {
  root: PointerNode;
  nodes: PointerNode[];
  edges: ManagerLinksGraphEdge[];
  outgoing: ManagerLinksGraphEdge[];
  incoming: ManagerLinksGraphEdge[];
}

export interface ManagerBlockingPath {
  nodeIds: string[];
  identifiers: string[];
  depth: number;
}

export interface ManagerBlockingChainResult {
  target: PointerNode;
  upstreamBlockers: PointerNode[];
  downstreamBlocked: PointerNode[];
  upstreamPaths: ManagerBlockingPath[];
  downstreamPaths: ManagerBlockingPath[];
  edges: ManagerLinksGraphEdge[];
  hasCycle: boolean;
  cycleNodeIds: string[];
}

export interface ManagerInfoResult {
  workspaceRoot: string;
  materialsRoot: string;
  productRoot: string;
  counts: {
    projects: number;
    issues: number;
    cycles: number;
    modules: number;
    milestones: number;
    comments: number;
  };
}

export interface ManagerHealthResult {
  ok: boolean;
  counts: ManagerInfoResult['counts'];
  plane: ManagerPlaneStatusResult;
}

export interface ManagerWorkflowScope {
  flowId: string;
  projectId: string;
  projectKey: string;
}
export interface ManagerWorkflowOperation extends ManagerWorkflowScope {
  operationId: string;
}
export interface ManagerWorkflowWrite extends ManagerWorkflowOperation {
  title: string;
  inputVersion: string;
  targetVersion: string;
}
export interface ManagerWorkflowReceipt extends ManagerWorkflowOperation {
  status: 'committed';
  identifier: string;
  issueId: string;
  inputVersion: string;
  targetVersion: string;
}

export interface ManagerApi {
  workflowTarget(params: ManagerWorkflowScope): Promise<ManagerWorkflowScope & { targetVersion: string }>;
  workflowIssueCreate(params: ManagerWorkflowWrite): Promise<ManagerWorkflowReceipt & { replayed: boolean }>;
  workflowStatus(params: ManagerWorkflowOperation): Promise<ManagerWorkflowReceipt |
    (ManagerWorkflowOperation & { status: 'stale' | 'not_found' | 'unknown' })>;
  health(params?: { checkRemote?: boolean }): Promise<ManagerHealthResult>;
  info(params?: Record<string, never>): Promise<ManagerInfoResult>;
  projectCreate(params: {
    key: string;
    name: string;
    description?: string;
    workflowStates?: ManagerWorkflowState[];
    labels?: string[];
    planeWorkspaceSlug?: string | null;
    planeProjectId?: string | null;
    syncMode?: ManagerSyncMode;
  }): Promise<ManagerProject>;
  projectGet(params: {
    idOrKeyOrAlias?: string;
    idOrKey?: string;
    key?: string;
    id?: string;
  }): Promise<ManagerProject | null>;
  projectList(params?: Record<string, never>): Promise<ManagerProject[]>;
  projectUpdate(params: {
    idOrKey: string;
    name?: string;
    description?: string;
    workflowStates?: ManagerWorkflowState[];
    labels?: string[];
    planeWorkspaceSlug?: string | null;
    planeProjectId?: string | null;
    syncMode?: ManagerSyncMode;
  }): Promise<ManagerProject>;
  issueCreate(params: {
    projectIdOrKey: string;
    /** When supplied, projectIdOrKey must be the exact internal ID of the project with this key. */
    expectedProjectKey?: string;
    title: string;
    descriptionMd?: string;
    stateGroup?: ManagerStateGroup;
    stateName?: string;
    priority?: ManagerPriority;
    issueType?: ManagerIssueType;
    labels?: string[];
    assigneeRefs?: string[];
    estimatePoints?: number | null;
    startDate?: string | null;
    dueDate?: string | null;
    parentIssueId?: string | null;
    cycleId?: string | null;
    moduleId?: string | null;
    milestoneId?: string | null;
    sortOrder?: number;
    planeIssueId?: string | null;
    completedAt?: number | null;
  }): Promise<ManagerIssue>;
  issueGet(params: {
    idOrIdentifierOrAlias?: string;
    idOrIdentifier?: string;
    identifier?: string;
    id?: string;
  }): Promise<ManagerIssue | null>;
  issueList(params?: {
    projectId?: string;
    projectKey?: string;
    stateGroup?: ManagerStateGroup;
    stateName?: string;
    priority?: ManagerPriority;
    issueType?: ManagerIssueType;
    assigneeRef?: string;
    cycleId?: string;
    moduleId?: string;
    milestoneId?: string;
    parentIssueId?: string | null;
    label?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<ManagerIssue[]>;
  issueUpdate(params: {
    idOrIdentifier: string;
    title?: string;
    descriptionMd?: string;
    stateGroup?: ManagerStateGroup;
    stateName?: string;
    priority?: ManagerPriority;
    issueType?: ManagerIssueType;
    labels?: string[];
    assigneeRefs?: string[];
    estimatePoints?: number | null;
    startDate?: string | null;
    dueDate?: string | null;
    parentIssueId?: string | null;
    cycleId?: string | null;
    moduleId?: string | null;
    milestoneId?: string | null;
    sortOrder?: number;
    planeIssueId?: string | null;
    completedAt?: number | null;
  }): Promise<ManagerIssue>;
  issueDelete(params: {
    idOrIdentifier?: string;
    identifier?: string;
    id?: string;
  }): Promise<{ id: string; deleted: boolean }>;
  issueBulkUpdate(params: {
    issueIdsOrIdentifiers: string[];
    patch: {
      stateGroup?: ManagerStateGroup;
      stateName?: string;
      priority?: ManagerPriority;
      issueType?: ManagerIssueType;
      assigneeRefs?: string[];
      addLabels?: string[];
      removeLabels?: string[];
      cycleId?: string | null;
      moduleId?: string | null;
      milestoneId?: string | null;
    };
  }): Promise<{ updatedCount: number; issues: ManagerIssue[] }>;
  commentAdd(params: {
    issueIdOrIdentifier: string;
    authorRef?: string;
    bodyMd: string;
    planeCommentId?: string | null;
  }): Promise<ManagerComment>;
  commentList(params: {
    issueIdOrIdentifier?: string;
    issueId?: string;
    identifier?: string;
  }): Promise<ManagerComment[]>;
  cycleCreate(params: {
    projectIdOrKey: string;
    name: string;
    description?: string;
    goal?: string;
    startDate: string;
    endDate: string;
    status?: ManagerCycleStatus;
    planeCycleId?: string | null;
  }): Promise<ManagerCycle>;
  cycleList(params?: {
    projectIdOrKey?: string;
    projectKey?: string;
    projectId?: string;
  }): Promise<ManagerCycle[]>;
  cycleUpdate(params: {
    id: string;
    name?: string;
    description?: string;
    goal?: string;
    startDate?: string;
    endDate?: string;
    status?: ManagerCycleStatus;
    planeCycleId?: string | null;
  }): Promise<ManagerCycle>;
  cycleBurndown(params: {
    cycleIdOrAlias?: string;
    cycleId?: string;
    id?: string;
  }): Promise<ManagerBurndownReport>;
  moduleCreate(params: {
    projectIdOrKey: string;
    name: string;
    description?: string;
    leadRef?: string | null;
    status?: ManagerModuleStatus;
    startDate?: string | null;
    targetDate?: string | null;
    planeModuleId?: string | null;
  }): Promise<ManagerModule>;
  moduleList(params?: {
    projectIdOrKey?: string;
    projectKey?: string;
    projectId?: string;
  }): Promise<ManagerModule[]>;
  moduleUpdate(params: {
    id: string;
    name?: string;
    description?: string;
    leadRef?: string | null;
    status?: ManagerModuleStatus;
    startDate?: string | null;
    targetDate?: string | null;
    planeModuleId?: string | null;
  }): Promise<ManagerModule>;
  moduleSummary(params: {
    moduleIdOrAlias?: string;
    moduleId?: string;
    id?: string;
  }): Promise<ManagerModuleSummary>;
  milestoneCreate(params: {
    projectIdOrKey: string;
    name: string;
    description?: string;
    targetDate?: string | null;
    gateCriteria?: string;
    status?: ManagerMilestoneStatus;
    planeMilestoneId?: string | null;
  }): Promise<ManagerMilestone>;
  milestoneList(params?: {
    projectIdOrKey?: string;
    projectKey?: string;
    projectId?: string;
  }): Promise<ManagerMilestone[]>;
  milestoneUpdate(params: {
    id: string;
    name?: string;
    description?: string;
    targetDate?: string | null;
    gateCriteria?: string;
    status?: ManagerMilestoneStatus;
    planeMilestoneId?: string | null;
  }): Promise<ManagerMilestone>;
  linkAdd(params: {
    srcIdOrAlias: string;
    dstIdOrAlias: string;
    relType: string;
    props?: Record<string, unknown>;
  }): Promise<ManagerSemanticLink>;
  linkRemove(params: {
    linkId?: string;
    srcIdOrAlias?: string;
    dstIdOrAlias?: string;
    relType?: string;
  }): Promise<{ deletedCount: number }>;
  linkGraph(params: { idOrPtr?: string; id?: string; ptr?: string }): Promise<ManagerLinksGraphResult>;
  blockingChain(params: {
    issueIdOrPtr?: string;
    idOrPtr?: string;
    id?: string;
    maxDepth?: number;
  }): Promise<ManagerBlockingChainResult>;
  agentDispatch(params: {
    issueIdOrIdentifier: string;
    agentRef?: string;
    instructions?: string;
  }): Promise<ManagerDispatchAgentResponse>;
  planeConfigure(params: ManagerPlaneSyncConfig): Promise<ManagerPlaneStatusResult>;
  planeStatus(params?: { checkRemote?: boolean }): Promise<ManagerPlaneStatusResult>;
  planeSync(params?: ManagerPlaneSyncInput): Promise<ManagerPlaneSyncResult>;
  planeWebhook(params: ManagerWebhookInput): Promise<ManagerWebhookResult>;
  bake(params: ManagerBakeInput): Promise<ManagerBakeResult>;
}

/** 旧服务只提供 service 与 version。新版客户端按 serviceId 识别服务。 */
export interface GatewayIdentity {
  service: string;
  version: string;
  serviceId?: string;
  displayName?: string;
  services?: Array<{ id: string; displayName: string }>;
}

export interface GatewayHealth extends GatewayIdentity {
  ok: boolean;
  vaultRoot?: string;
  workspaceRoot?: string;
  materialsRoot?: string;
  productRoot?: string;
  vaultName?: string;
  methods?: string[] | number;
  ts: number;
}

export type ServerHealth = GatewayHealth;

export interface ServerInfo extends GatewayHealth {
  vaultName?: string;
}

export interface ServerApi {
  info(): Promise<ServerInfo>;
}

// ---------- system.* 优雅停机 / 会话快照 / 协议元信息 ----------

export interface OpenPageDescriptor {
  id: string;
  plugin: string;
  viewType: string;
  command: string;
  args?: unknown[];
  title?: string;
  key?: string;
  updatedAt: number;
}

export interface OpenPageInput {
  id?: string;
  plugin?: string;
  viewType?: string;
  command?: string;
  args?: unknown[];
  title?: string;
  key?: string;
  updatedAt?: number;
}

export interface SessionRestoreSnapshot {
  version: 1;
  savedAt: string;
  reason: string;
  vaultRoot: string | null;
  pages: OpenPageDescriptor[];
  pendingRestore: boolean;
}

export interface RegisterPageResult {
  ok: true;
  page: OpenPageDescriptor;
  pageCount: number;
  snapshot: SessionRestoreSnapshot;
}

export interface UnregisterPageResult {
  ok: true;
  id: string;
  removed: boolean;
  pageCount: number;
  snapshot: SessionRestoreSnapshot;
}

export interface AckSessionRestoreResult {
  ok: true;
  pendingRestore: false;
  snapshot: SessionRestoreSnapshot | null;
}

export interface PrepareShutdownFlushed {
  profilesSynced: boolean;
  dbFilesSynced: boolean;
  walCheckpointed: boolean;
}

export interface PrepareShutdownResult {
  ok: true;
  savedAt: string;
  flushed: PrepareShutdownFlushed;
  snapshot: SessionRestoreSnapshot;
}

export interface ProtocolFileFormatSpec {
  ext: string;
  plugin: string;
  role: string;
}

export interface SystemProtocolInfo extends GatewayIdentity {
  serverUrl: string;
  rpcUrl: string;
  wsUrl: string;
  healthUrl: string;
  methodCount: number;
  vaultRoot: string | null;
  workspaceRoot: string | null;
  materialsRoot: string | null;
  productRoot: string | null;
  stateDir: string;
  sessionRestorePath: string;
  discoveryOrder: string[];
  supportedExtensions: string[];
  fileFormats: ProtocolFileFormatSpec[];
  ts: number;
}

export interface SystemApi {
  prepareShutdown(params?: {
    reason?: string;
    pages?: OpenPageInput[];
  }): Promise<PrepareShutdownResult>;
  registerPage(params: { page: OpenPageInput } | OpenPageInput): Promise<RegisterPageResult>;
  unregisterPage(params: { id: string }): Promise<UnregisterPageResult>;
  getSessionSnapshot(): Promise<{
    snapshot: SessionRestoreSnapshot | null;
    pages: OpenPageDescriptor[];
  }>;
  ackSessionRestore(): Promise<AckSessionRestoreResult>;
  protocolInfo(): Promise<SystemProtocolInfo>;
}

// ---------- 服务端事件通道（WebSocket 推送） ----------

/** 服务端 WS 推送事件 */
export type GatewayServerEvent =
  | { type: 'subscribed'; operationId: string }
  | { type: 'operation'; operationId: string; event: unknown }
  | { type: 'hello'; clients?: number }
  | {
      type: 'rpc';
      ns: string;
      method: string;
      ok: boolean;
      client?: string | null;
      /** 受影响路径/对象（vault.file / vault.dir / dataset.category 等） */
      detail?: { file?: string; dir?: string; path?: string; category?: string; id?: string };
      ts: number;
    }
  | {
      /** 服务端 vault.switchVault 成功后的全端联动事件 */
      type: 'vault-switched';
      payload: {
        root: string | null;
        workspaceRoot?: string | null;
        materialsRoot?: string | null;
        productRoot?: string | null;
        name: string | null;
      };
      client?: string | null;
      ts: number;
    }
  | {
      type: 'unidit.binding.stale' | 'unidit.binding.synced';
      bindingId: string;
      srcPointerId: string;
      dstFilePointerId: string;
      dstRelPath?: string;
      status: UniditBindingStatus;
      canonicalHash: string;
      ts: number;
    }
  | {
      type: 'unidit.shelf.updated';
      payload: {
        action: UniditShelfUpdateAction;
        tier: UniditShelfTier | 'all';
        itemId?: string;
      };
      ts: number;
    }
  | {
      type: 'unidit.types.updated';
      payload: {
        action: 'upsert' | 'delete';
        typeId: string;
      };
      ts: number;
    }
  | {
      type: 'lab.trace.recorded';
      trace: LabToolTraceRecord;
      ts: number;
    }
  | {
      type: 'design.updated';
      action: string;
      entityKind?: string;
      entityId?: string;
      fileId?: string;
      pointerId?: string;
      ts: number;
    }
  | {
      type: 'manager.updated';
      action: string;
      entityKind?: string;
      entityId?: string;
      projectKey?: string;
      identifier?: string;
      ts: number;
    }
  | {
      type: 'search.event';
      event: SearchEventRecord;
      ts: number;
    }
  | {
      type: 'search.cdp.frame';
      frame: SearchCdpFrame;
      ts: number;
    }
  | {
      type: 'search.cdp.state';
      state: SearchCdpStatus;
      ts: number;
    }
  | {
      type: 'system.shutdown-prepare';
      reason: string;
      savedAt: string;
      pageCount: number;
      ts?: number;
    }
  | { type: 'bye' };

export type GatewayEventChannelState = 'idle' | 'connecting' | 'open' | 'closed';

// ---------- UniTime (`time.*`) ----------

export type TimeClockMode = 'free' | 'plan';
export type TimeClockStatus = 'running' | 'paused';
export type TimeSegmentKind = 'focus' | 'break';

export interface TimeActivity {
  id: string;
  parentId: string | null;
  name: string;
  description: string | null;
  color: string | null;
  defaultChildId: string | null;
  isDefaultBucket: boolean;
  linkedIssueId: string | null;
  sortOrder: number;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ActivityTreeNode extends TimeActivity {
  ownTotalSec: number;
  ownTodaySec: number;
  ownSessionCount: number;
  totalSec: number;
  todaySec: number;
  sessionCount: number;
  filePath?: string;
  children: ActivityTreeNode[];
}

export interface TimeTableSegment {
  id: string;
  title: string;
  kind: TimeSegmentKind;
  durationSec: number;
  activityId?: string | null;
  autoAdvance?: boolean;
  scheduledStart?: string | null;
}

export interface TimeTable {
  id: string;
  name: string;
  description: string | null;
  builtin: boolean;
  repeatCount: number;
  segments: TimeTableSegment[];
  filePath?: string;
  createdAt: number;
  updatedAt: number;
}

export interface UniTimeIssueNodeSnapshot {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  defaultChildId: string | null;
  isDefaultBucket: boolean;
  linkedIssueId: string | null;
  sortOrder: number;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  children: UniTimeIssueNodeSnapshot[];
}

export interface UniTimeIssueFileV1 {
  kind: 'unitime.issue';
  schemaVersion: 1;
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  defaultChildId: string | null;
  linkedIssueId: string | null;
  sortOrder: number;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  children: UniTimeIssueNodeSnapshot[];
}

export interface UniTimePlanFileV1 {
  kind: 'unitime.plan';
  schemaVersion: 1;
  id: string;
  name: string;
  description: string | null;
  builtin: boolean;
  repeatCount: number;
  segments: TimeTableSegment[];
  createdAt: number;
  updatedAt: number;
}

export interface SyncTimeFilesResult {
  issuesWritten: string[];
  plansWritten: string[];
}

export interface TimeEntry {
  id: string;
  activityId: string;
  requestedActivityId: string | null;
  mode: TimeClockMode;
  timetableId: string | null;
  segmentId: string | null;
  segmentTitle: string | null;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  note: string | null;
  createdAt: number;
}

export interface ActiveClockView {
  mode: TimeClockMode;
  status: TimeClockStatus;
  requestedActivityId: string;
  requestedActivityName: string;
  resolvedActivityId: string;
  resolvedActivityName: string;
  resolvedPathNames: string[];
  timetableId: string | null;
  timetableName: string | null;
  slotIndex: number;
  totalSlots: number | null;
  currentSegment: TimeTableSegment | null;
  startedAt: number;
  segmentStartedAt: number;
  lastResumedAt: number;
  accumulatedSec: number;
  elapsedSec: number;
  remainingSec: number | null;
  overtimeSec: number | null;
  isSegmentComplete: boolean | null;
  note: string | null;
}

export interface TimeApi {
  activities: {
    tree(params?: { dayStartTs?: number }): Promise<{ tree: ActivityTreeNode[]; flat: TimeActivity[] }>;
    create(params: {
      name: string;
      parentId?: string | null;
      description?: string | null;
      color?: string | null;
      linkedIssueId?: string | null;
    }): Promise<{ activity: TimeActivity; createdDefaultBucket?: TimeActivity | null }>;
    update(params: {
      id: string;
      name?: string;
      description?: string | null;
      color?: string | null;
      linkedIssueId?: string | null;
      archived?: boolean;
    }): Promise<{ activity: TimeActivity }>;
    delete(params: { id: string }): Promise<{ ok: boolean; deletedIds: string[] }>;
    setDefaultChild(params: {
      parentId: string;
      childId: string;
    }): Promise<{ parent: TimeActivity; defaultChild: TimeActivity }>;
  };
  timetables: {
    list(): Promise<{ timetables: TimeTable[] }>;
    upsert(params: {
      id?: string;
      name: string;
      description?: string | null;
      repeatCount?: number;
      segments: TimeTableSegment[];
    }): Promise<{ timetable: TimeTable }>;
    delete(params: { id: string }): Promise<{ ok: boolean; id: string }>;
  };
  clock: {
    status(): Promise<{ active: ActiveClockView | null; serverNow: number }>;
    start(params: {
      mode: TimeClockMode;
      activityId: string;
      timetableId?: string;
      note?: string;
    }): Promise<{ active: ActiveClockView; previousEntry?: TimeEntry | null }>;
    pause(): Promise<{ active: ActiveClockView | null }>;
    resume(): Promise<{ active: ActiveClockView | null }>;
    nextSegment(): Promise<{
      active: ActiveClockView | null;
      finished: boolean;
      entry?: TimeEntry | null;
    }>;
    stop(params?: { discard?: boolean }): Promise<{ active: null; entry?: TimeEntry | null }>;
  };
  entries: {
    list(params?: {
      activityId?: string;
      limit?: number;
      sinceTs?: number;
    }): Promise<{ entries: TimeEntry[] }>;
    delete(params: { id: string }): Promise<{ ok: boolean; id: string }>;
  };
  stats: {
    summary(params?: { dayStartTs?: number }): Promise<{
      todayTotalSec: number;
      allTimeTotalSec: number;
      todaySessionCount: number;
      tree: ActivityTreeNode[];
    }>;
  };
  files: {
    sync(): Promise<SyncTimeFilesResult>;
  };
}

// ---------- UniChem (chem.*) ----------

export type ChemFormat = 'cif' | 'poscar' | 'xyz';

export type ChemVec3 = [number, number, number];

export type ChemMat3 = [ChemVec3, ChemVec3, ChemVec3];

export interface ChemReciprocalLatticeParams {
  aStar: number;
  bStar: number;
  cStar: number;
  alphaStar: number;
  betaStar: number;
  gammaStar: number;
}

export interface ChemLatticeParams {
  a: number;
  b: number;
  c: number;
  alpha: number;
  beta: number;
  gamma: number;
  matrix: ChemMat3;
  volume: number;
  reciprocalMatrix: ChemMat3;
  reciprocalParams: ChemReciprocalLatticeParams;
}

export interface ChemAtomSite {
  id: string;
  label: string;
  element: string;
  fract: ChemVec3;
  cart: ChemVec3;
  occupancy?: number;
  charge?: number;
  selectiveDynamics?: [boolean, boolean, boolean];
}

export interface AtomicStructureIR {
  kind: 'unichem.structure';
  schemaVersion: 1;
  name: string;
  sourceFormat: ChemFormat;
  formula: string;
  spaceGroup: string;
  pbc: [boolean, boolean, boolean];
  lattice: ChemLatticeParams | null;
  sites: ChemAtomSite[];
  densityGcm3: number | null;
  comment?: string;
}

export interface ChemBoundaryRange {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  zMin: number;
  zMax: number;
}

export interface ChemDisplayAtom {
  index: number;
  siteIndex: number;
  label: string;
  element: string;
  atomicNumber: number;
  color: string;
  covalentRadius: number;
  vdwRadius: number;
  fract: ChemVec3;
  cart: ChemVec3;
  imageShift: ChemVec3;
}

export interface ChemBondEntry {
  a: number;
  b: number;
  elementA: string;
  elementB: string;
  length: number;
}

export interface ChemBondStatRow {
  pair: string;
  count: number;
  min: number;
  max: number;
  mean: number;
}

export interface ChemPolyhedronEntry {
  centerIndex: number;
  centerElement: string;
  ligandIndices: number[];
  faces: Array<[number, number, number]>;
  color: string;
  coordinationNumber: number;
}

export interface ChemLatticePlaneSpec {
  id: string;
  h: number;
  k: number;
  l: number;
  dOffset?: number;
  color?: string;
  opacity?: number;
}

export interface ChemLatticePlaneGeometry {
  id: string;
  h: number;
  k: number;
  l: number;
  dSpacing: number;
  color: string;
  opacity: number;
  verticesCart: ChemVec3[];
}

export interface ChemXrdPeak {
  twoTheta: number;
  dSpacing: number;
  intensity: number;
  hkl: [number, number, number];
  multiplicity: number;
}

export interface ChemRdfBin {
  r: number;
  g: number;
  count: number;
}

export interface StructureAnalysisResult {
  formula: string;
  atomCount: number;
  displayAtomCount: number;
  densityGcm3: number | null;
  volume: number | null;
  displayAtoms: ChemDisplayAtom[];
  bonds: ChemBondEntry[];
  bondStats: ChemBondStatRow[];
  polyhedra: ChemPolyhedronEntry[];
  planes: ChemLatticePlaneGeometry[];
  xrdPeaks: ChemXrdPeak[];
  rdf: ChemRdfBin[];
}

export interface ChemGeometryMeasurement {
  kind: 'atom' | 'distance' | 'angle' | 'dihedral';
  atomIndices: number[];
  labels: string[];
  value?: number;
  unit?: 'A' | 'deg';
  directDistance?: number;
  micDistance?: number;
  neighbors?: Array<{
    index: number;
    label: string;
    element: string;
    distance: number;
  }>;
}

export interface ChemSampleMeta {
  id: string;
  name: string;
  formula: string;
  spaceGroup: string;
  description: string;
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
    boundary?: Partial<ChemBoundaryRange>;
    bondFactor?: number;
    planes?: ChemLatticePlaneSpec[];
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
    boundary?: Partial<ChemBoundaryRange>;
    planes?: ChemLatticePlaneSpec[];
    xrdWavelength?: number;
    xrdTwoThetaMax?: number;
  }): Promise<{ analysis: StructureAnalysisResult }>;
  measure(params: {
    structure: AtomicStructureIR;
    atomIndices: number[];
    displayAtoms?: ChemDisplayAtom[];
    usePbc?: boolean;
  }): Promise<{ measurement: ChemGeometryMeasurement }>;
  transform: {
    supercell(params: {
      structure: AtomicStructureIR;
      na: number;
      nb: number;
      nc: number;
      boundary?: Partial<ChemBoundaryRange>;
      bondFactor?: number;
    }): Promise<{
      structure: AtomicStructureIR;
      analysis: StructureAnalysisResult;
    }>;
  };
}
