/**
 * UniGateway 业务会话桥接器（sessionBridge）
 *
 * 职责与安全边界（#82 / #72）：
 * 1. 按 (userId, workspaceId, taskId?, moduleId) 建立受限业务会话，严禁管理端凭据/入口混入业务通道。
 * 2. 同时接入 UniGateway 业务 RPC 与双引擎（UniDataEngine + UniFlowEngine），
 *    保留旧 `serverUrl` 兼容映射并显式记录每项能力的迁移/兼容/不可用路径；
 *    可见入口不等于写回权限，严格区分可见性、已授予权限与引擎可执行状态。
 * 3. 撤权（revoke）、退出（logout）、切换工作区（switchWorkspace）时立即使旧会话、
 *    在途请求（Abort + 代际隔离）与 WS 订阅失效，阻断旧请求重放与跨工作区串写。
 * 4. 零泄露保障：Webview 快照、诊断日志与导出物自动脱敏，绝不输出管理令牌、
 *    业务令牌、私密正文或个人本地路径（/Users/...、/home/...、C:\Users\...）。
 * 5. 双引擎独立故障降级（DataEngine 与 FlowEngine 互不连坐）、重连恢复与
 *    `unknown` 写入对账（不盲目重放非幂等写入，也不在本地静默代跑网络/模型/用户代码）。
 */
import {
  type DiscoveryOptions,
  probeServerHealth,
  resolveActiveServer,
} from './discovery.js';
import {
  GatewayRemoteClient,
  isAutoServerUrl,
} from './remoteClient.js';
import {
  GatewayClientError,
  type GatewayErrorCode,
  type GatewayHealth,
  type GatewayResponse,
  type GatewayServerEvent,
} from './types.js';
import { DEFAULT_UNIGATEWAY_SERVER_URL, normalizeServerUrl } from './urlUtil.js';
import { defaultWsFactory, type WsFactory } from './wsChannel.js';

// ---------- 常量与基础类型 ----------

export type EngineId = 'unidataengine' | 'uniflowengine' | 'unigateway';
export type DualEngineId = 'unidataengine' | 'uniflowengine';

export type SessionEntryPoint = 'vscode' | 'workflow' | 'mcp' | 'workbench';
export type SessionPermission = 'read' | 'write' | 'network' | 'execute';
export type TokenKind = 'business-session';

export type SessionStatus =
  | 'idle'
  | 'active'
  | 'degraded'
  | 'revoked'
  | 'logged_out'
  | 'switched'
  | 'disposed';

export type EngineStatus = 'unknown' | 'healthy' | 'degraded' | 'unavailable';
export type BridgeMode = 'full' | 'data-only' | 'flow-only' | 'legacy-compat' | 'offline' | 'invalidated';
export type RouteStatus = 'migrated' | 'legacy-compat' | 'unavailable';
export type EndpointKind = 'business-rpc' | 'legacy-server-url' | 'none';

export type SessionBridgeErrorCode =
  | GatewayErrorCode
  | 'SESSION_REVOKED'
  | 'SESSION_LOGGED_OUT'
  | 'WORKSPACE_SWITCHED'
  | 'SESSION_DISPOSED'
  | 'ENGINE_UNAVAILABLE'
  | 'WRITE_OUTCOME_UNKNOWN';

export interface SessionScope {
  readonly userId: string;
  readonly workspaceId: string;
  readonly taskId?: string;
  readonly moduleId: string;
}

export interface SessionCallMeta {
  readonly traceId?: string;
  readonly idempotencyKey?: string;
  readonly contractVersion?: string;
  readonly isWrite?: boolean;
  readonly throwOnUnknown?: boolean;
}

export interface OperationReconcileSpec {
  readonly ns: string;
  readonly method: string;
  readonly contractVersion?: string;
  readonly notFoundMeansRejected?: boolean;
  readonly buildParams?: (operationId: string, params: Record<string, unknown>) => Record<string, unknown>;
}

export interface OperationCapabilitySpec {
  readonly operationId: string;
  readonly ns: string;
  readonly method: string;
  readonly contractVersion?: string;
  readonly engine: EngineId;
  readonly permissions: readonly SessionPermission[];
  readonly mode?: 'sync' | 'task';
  /** 'business-rpc'（已迁网关）| 'legacy-compat'（仍走旧 serverUrl）| 'auto'（优先网关，按策略兼容） */
  readonly routePreference?: 'business-rpc' | 'legacy-compat' | 'auto';
  /** 是否允许在未迁网关或网关不可用时走旧 serverUrl 兼容服务（仅对显式声明了兼容路径的能力有效，绝不代跑 Flow） */
  readonly legacyCompatAllowed?: boolean;
  readonly legacyAlias?: {
    readonly ns: string;
    readonly method: string;
  };
  readonly reconcile?: OperationReconcileSpec;
}

export interface OperationRouteReport {
  readonly operationId: string;
  readonly ns: string;
  readonly method: string;
  readonly engine: EngineId;
  readonly requiredPermissions: readonly SessionPermission[];
  readonly visible: boolean;
  readonly granted: boolean;
  readonly writable: boolean;
  readonly executable: boolean;
  readonly routeStatus: RouteStatus;
  readonly endpointKind: EndpointKind;
  readonly endpointDisplay: string | null;
  readonly reason?: string;
}

export interface EngineHealthSnapshot {
  readonly engine: DualEngineId;
  readonly status: EngineStatus;
  readonly available: boolean;
  readonly lastCheckedAt: number | null;
  readonly lastHealthyAt: number | null;
  readonly consecutiveFailures: number;
  readonly reason?: string;
}

export type WriteReconciliationState =
  | 'pending'
  | 'unknown'
  | 'reconciling'
  | 'committed'
  | 'rejected'
  | 'abandoned';

export interface UnknownWriteRecord {
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly ns: string;
  readonly method: string;
  readonly engine: EngineId;
  readonly scope: SessionScope;
  readonly state: WriteReconciliationState;
  readonly reason?: string;
  readonly receiptId?: string;
  readonly resultRef?: string;
  readonly attempts: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ReconcileSummary {
  readonly total: number;
  readonly committed: number;
  readonly rejected: number;
  readonly stillUnknown: number;
  readonly records: readonly UnknownWriteRecord[];
}

export interface SanitizedLogEntry {
  readonly ts: number;
  readonly level: 'info' | 'warn' | 'error';
  readonly event: string;
  readonly sessionId?: string;
  readonly generation?: number;
  readonly engine?: EngineId;
  readonly operationId?: string;
  readonly code?: string;
  readonly message: string;
}

export interface WebviewSessionSnapshot {
  readonly sessionId: string;
  readonly generation: number;
  readonly status: SessionStatus;
  readonly mode: BridgeMode;
  readonly entry: SessionEntryPoint;
  readonly scope: SessionScope;
  readonly invalidationReason?: string;
  readonly endpoints: {
    readonly businessRpc: string | null;
    readonly legacyServerUrl: string | null;
  };
  readonly engines: {
    readonly unidataengine: EngineHealthSnapshot;
    readonly uniflowengine: EngineHealthSnapshot;
  };
  readonly capabilities: readonly OperationRouteReport[];
  readonly routeSummary: {
    readonly total: number;
    readonly migrated: number;
    readonly legacyCompat: number;
    readonly unavailable: number;
    readonly writableGranted: number;
  };
  readonly unknownWrites: readonly UnknownWriteRecord[];
  readonly updatedAt: number;
}

export interface SessionBridgeOptions {
  /** UniGateway 业务 RPC 地址（支持 'auto' 自动发现；严禁传入管理端地址） */
  readonly gatewayUrl?: string;
  /**
   * 旧版 VS Code / UniDataEngine `serverUrl`（保留兼容映射）。
   * 若未显式传入 `gatewayUrl`，则会按服务端 `/health` 识别其是 UniGateway 还是旧单引擎。
   */
  readonly serverUrl?: string;
  /** 仅用于防误配校验：若显式传入且与业务/兼容地址重合则立即拒绝 */
  readonly managementUrl?: string;
  readonly entry: SessionEntryPoint;
  readonly scope: SessionScope;
  readonly token?: string;
  readonly tokenKind?: TokenKind;
  readonly client?: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly wsFactory?: WsFactory;
  readonly discovery?: DiscoveryOptions;
  /** 模块声明的可见操作清单 */
  readonly operations?: readonly OperationCapabilitySpec[];
  /**
   * 当前会话实际获批的权限映射：
   * - `Record<operationId, permissions[]>`：按操作精确授信
   * - `string[]`：仅允许列出的操作（按操作声明的 permissions 授予）
   * - 省略时表示仅透传服务端授权校验，但仍不会在本地伪造权限
   */
  readonly grants?: Readonly<Record<string, readonly SessionPermission[]>> | readonly string[];
  /** 是否允许在未迁操作或网关不可用时按操作级 `legacyCompatAllowed` 回退旧 `serverUrl`（默认 true） */
  readonly allowLegacyCompatFallback?: boolean;
  /** 旧 `serverUrl` 未提供 `/health` 的 `services` 字段时默认视作仅提供 DataEngine 兼容服务 */
  readonly legacyCompatMode?: 'auto' | 'always-data-only';
  /** 需要额外从日志/快照/导出物中擦除的个人绝对路径（如测试注入的临时/用户路径） */
  readonly personalPaths?: readonly string[];
  /** 自定义对账执行器（可选，默认调用 `op.reconcile` 或 `flow.reconcile`） */
  readonly reconcileHandler?: (
    record: UnknownWriteRecord,
    session: ScopedGatewaySession,
  ) => Promise<{
    readonly status: 'committed' | 'rejected' | 'unknown';
    readonly receiptId?: string;
    readonly resultRef?: string;
    readonly reason?: string;
  }>;
  readonly maxLogEntries?: number;
  readonly maxReconcileEntries?: number;
}

export interface SwitchWorkspaceOptions {
  readonly workspaceId: string;
  readonly taskId?: string;
  readonly moduleId?: string;
  readonly token?: string;
  readonly tokenKind?: TokenKind;
  readonly grants?: Readonly<Record<string, readonly SessionPermission[]>> | readonly string[];
  readonly operations?: readonly OperationCapabilitySpec[];
  readonly gatewayUrl?: string;
  readonly serverUrl?: string;
}

export interface BridgeStateListener {
  (snapshot: WebviewSessionSnapshot): void;
}

// ---------- 脱敏与边界校验 ----------

const FORBIDDEN_INPUT_KEYS = new Set([
  'adminToken',
  'admin_token',
  'managementToken',
  'management_token',
  'managementSession',
  'management_session',
  'localAdmin',
  'local_admin',
  'backendEngine',
  'engineHost',
  'cordisContext',
  'secrets',
  'rawSecrets',
]);

const FORBIDDEN_TOKEN_PREFIX_RE = /^(?:mgmt[_-]|admin[_-]|management[_-]|local-admin\b)/i;
const VALID_ENTRIES = new Set<SessionEntryPoint>(['vscode', 'workflow', 'mcp', 'workbench']);
const VALID_PERMISSIONS = new Set<SessionPermission>(['read', 'write', 'network', 'execute']);

const SENSITIVE_KEY_RE = /^(?:token|auth|adminToken|admin_token|managementToken|management_token|managementSession|secret|secretBody|secret_body|password|passwd|apiKey|api_key|privateKey|private_key|authorization|cookie|credentials|rawBody|raw_body|stdout|stderr|code|source|env|homedir|homeDir|stateDir|vaultRoot|workspaceRoot|materialsRoot|productRoot|filePath|absPath)$/i;

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\b(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{4,}\b/gi,
  /\b(?:access[_-]?token|auth[_-]?token|admin[_-]?token|management[_-]?token|api[_-]?key|secret(?:[_-]?body)?|password|passwd|credential|authorization|cookie|private[_-]?key)\s*[:=]\s*['"]?[^\s'",;}{)\]]+/gi,
  /\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|pat|xox[baprs]|mgmt|admin)[_-][A-Za-z0-9_-]{4,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
];

const PERSONAL_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/\/(?:Users|home)\/[^\s'"`,;)}\]]+/gi,
  /file:\/\/\/[A-Za-z]:\/Users\/[^\s'"`,;)}\]]+/gi,
  /(?:^|(?<=[\s'"`(=,:]))\/(?:Users|home)\/[^\s'"`,;)}\]]+/g,
  /(?:^|(?<=[\s'"`(=,:]))[A-Za-z]:\\Users\\[^\s'"`,;)}\]]+/gi,
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function generateId(prefix: string): string {
  const randomUuid = (globalThis.crypto as { randomUUID?: () => string } | undefined)?.randomUUID;
  if (typeof randomUuid === 'function') {
    return `${prefix}_${randomUuid.call(globalThis.crypto)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function sanitizeSessionText(
  raw: string,
  extraSecrets: Iterable<string> = [],
  extraPersonalPaths: Iterable<string> = [],
  maxLength = 240,
): string {
  let clean = String(raw ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  for (const pathItem of extraPersonalPaths) {
    if (typeof pathItem === 'string' && pathItem.trim().length >= 3) {
      clean = clean.replace(new RegExp(escapeRegExp(pathItem.trim()), 'g'), '<redacted-path>');
    }
  }
  for (const pattern of PERSONAL_PATH_PATTERNS) {
    clean = clean.replace(pattern, '<redacted-path>');
  }
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.trim().length >= 4) {
      clean = clean.replace(new RegExp(escapeRegExp(secret.trim()), 'g'), '[REDACTED]');
    }
  }
  for (const pattern of SECRET_VALUE_PATTERNS) {
    clean = clean.replace(pattern, '[REDACTED]');
  }
  if (clean.length > maxLength) {
    clean = `${clean.slice(0, maxLength - 3)}...`;
  }
  return clean || '会话操作未完成';
}

export function sanitizeEndpointForDisplay(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(normalizeServerUrl(rawUrl).httpBase);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '<invalid-endpoint>';
  }
}

export function sanitizeSessionData(
  value: unknown,
  extraSecrets: Iterable<string> = [],
  extraPersonalPaths: Iterable<string> = [],
  depth = 0,
): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return sanitizeSessionText(value, extraSecrets, extraPersonalPaths, 500);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeSessionData(item, extraSecrets, extraPersonalPaths, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = /path|root|dir/i.test(key) ? '<redacted-path>' : '[REDACTED]';
      } else {
        out[key] = sanitizeSessionData(val, extraSecrets, extraPersonalPaths, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export class SessionBridgeError extends Error {
  public readonly code: SessionBridgeErrorCode;
  public readonly engine?: EngineId;
  public readonly operationId?: string;
  public readonly reconcilable?: boolean;
  public readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: SessionBridgeErrorCode,
    message: string,
    options: {
      readonly engine?: EngineId;
      readonly operationId?: string;
      readonly reconcilable?: boolean;
      readonly details?: Record<string, unknown>;
      readonly secrets?: Iterable<string>;
      readonly personalPaths?: Iterable<string>;
      readonly cause?: unknown;
    } = {},
  ) {
    const safeMsg = sanitizeSessionText(message, options.secrets, options.personalPaths);
    super(safeMsg, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'SessionBridgeError';
    this.code = code;
    this.engine = options.engine;
    this.operationId = options.operationId;
    this.reconcilable = options.reconcilable;
    this.details = options.details
      ? Object.freeze(
          sanitizeSessionData(options.details, options.secrets, options.personalPaths) as Record<string, unknown>,
        )
      : undefined;
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      ...(this.engine ? { engine: this.engine } : {}),
      ...(this.operationId ? { operationId: this.operationId } : {}),
      ...(this.reconcilable !== undefined ? { reconcilable: this.reconcilable } : {}),
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

function validateIdentityField(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim() !== raw || raw.includes('\0')) {
    throw new SessionBridgeError('INVALID_PARAMS', `无效的会话作用域字段: ${fieldName}`);
  }
  return raw;
}

export function validateSessionScope(raw: SessionScope): SessionScope {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SessionBridgeError('INVALID_PARAMS', '会话作用域必须为对象');
  }
  const userId = validateIdentityField(raw.userId, 'userId');
  const workspaceId = validateIdentityField(raw.workspaceId, 'workspaceId');
  const moduleId = validateIdentityField(raw.moduleId, 'moduleId');
  const taskId = raw.taskId !== undefined ? validateIdentityField(raw.taskId, 'taskId') : undefined;
  return Object.freeze({
    userId,
    workspaceId,
    moduleId,
    ...(taskId !== undefined ? { taskId } : {}),
  });
}

function assertNoForbiddenOptions(raw: Record<string, unknown>): void {
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_INPUT_KEYS.has(key)) {
      throw new SessionBridgeError('FORBIDDEN', `业务会话桥接器禁止传入管理或特权字段: ${key}`);
    }
  }
  if (raw.local === true || (raw.entry as string) === 'local-admin') {
    throw new SessionBridgeError('FORBIDDEN', '业务会话禁止以 local-admin 身份打开');
  }
  if (raw.channel === 'management-api') {
    throw new SessionBridgeError('FORBIDDEN', '业务会话禁止走 management-api 通道');
  }
  if (typeof raw.tokenKind === 'string' && raw.tokenKind !== 'business-session') {
    throw new SessionBridgeError('FORBIDDEN', '业务会话仅接受 business-session 令牌类型');
  }
  if (typeof raw.token === 'string' && FORBIDDEN_TOKEN_PREFIX_RE.test(raw.token.trim())) {
    throw new SessionBridgeError('FORBIDDEN', '业务会话禁止使用管理端令牌');
  }
}

function assertSafeEndpointUrl(
  rawUrl: string | undefined,
  label: string,
  managementUrl: string | undefined,
  secrets: Iterable<string>,
  personalPaths: Iterable<string>,
): string | undefined {
  if (!rawUrl || !rawUrl.trim()) return undefined;
  if (isAutoServerUrl(rawUrl)) return 'auto';
  let normalized: string;
  try {
    normalized = normalizeServerUrl(rawUrl).httpBase;
  } catch (err) {
    throw new SessionBridgeError('INVALID_PARAMS', `${label} 地址无效`, {
      secrets,
      personalPaths,
      cause: err,
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new SessionBridgeError('INVALID_PARAMS', `${label} 地址不可解析`, { secrets, personalPaths });
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new SessionBridgeError('FORBIDDEN', `${label} 禁止在 URL 中携带凭据或查询参数`, {
      secrets,
      personalPaths,
    });
  }
  if (/\/(?:management|console|admin)\b/i.test(parsed.pathname)) {
    throw new SessionBridgeError('FORBIDDEN', `${label} 不得指向管理台路径`, {
      secrets,
      personalPaths,
    });
  }
  if (managementUrl && !isAutoServerUrl(managementUrl)) {
    try {
      const mgmtParsed = new URL(normalizeServerUrl(managementUrl).httpBase);
      if (mgmtParsed.origin === parsed.origin) {
        throw new SessionBridgeError('FORBIDDEN', `${label} 不得复用 UniGateway 管理台端口`, {
          secrets,
          personalPaths,
        });
      }
    } catch (err) {
      if (err instanceof SessionBridgeError) throw err;
    }
  }
  return normalized;
}

function inferEngineFromNamespace(ns: string, method: string): EngineId {
  const lowerNs = ns.toLowerCase();
  const lowerMethod = method.toLowerCase();
  if (
    lowerNs === 'flow' ||
    lowerNs.startsWith('flow.') ||
    lowerNs === 'ptc' ||
    lowerNs.startsWith('ptc.') ||
    lowerNs === 'network' ||
    lowerNs.startsWith('network.') ||
    lowerNs === 'search' ||
    lowerNs.startsWith('search.') ||
    (lowerNs === 'lab' && (lowerMethod === 'executecell' || lowerMethod === 'exec')) ||
    lowerNs === 'lab.ptc'
  ) {
    return 'uniflowengine';
  }
  if (lowerNs === 'server' || lowerNs === 'system') {
    return 'unigateway';
  }
  return 'unidataengine';
}

function defaultIsWriteCall(ns: string, method: string, permissions?: readonly SessionPermission[]): boolean {
  if (permissions?.some((p) => p === 'write' || p === 'execute')) return true;
  const lower = method.toLowerCase();
  return (
    /^(?:save|write|upsert|create|delete|remove|update|patch|move|rename|submit|cancel|run|runcell|execute|executecell|bake|sync|push|import|ingest|assign|answer|start|stop|pause|resume)/.test(
      lower,
    ) || ns === 'flow'
  );
}

// ---------- 核心受限业务会话 ----------

interface InternalBridgeContext {
  readonly bridge: GatewaySessionBridge;
  readonly sessionId: string;
  readonly generation: number;
  readonly entry: SessionEntryPoint;
  readonly scope: SessionScope;
  readonly token?: string;
  readonly clientName?: string;
  readonly timeoutMs: number;
  readonly fetchFn: typeof fetch;
  readonly wsFactory?: WsFactory;
  readonly discovery?: DiscoveryOptions;
  readonly allowLegacyCompatFallback: boolean;
  readonly legacyCompatMode: 'auto' | 'always-data-only';
  readonly secrets: Set<string>;
  readonly personalPaths: Set<string>;
  readonly operations: Map<string, OperationCapabilitySpec>;
  grants?: Readonly<Record<string, readonly SessionPermission[]>> | readonly string[];
  readonly reconcileHandler?: SessionBridgeOptions['reconcileHandler'];
  readonly maxReconcileEntries: number;
}

export class ScopedGatewaySession {
  public readonly sessionId: string;
  public readonly generation: number;
  public readonly entry: SessionEntryPoint;
  public readonly scope: SessionScope;

  #status: SessionStatus = 'active';
  #invalidationReason?: string;
  #token?: string;

  readonly #ctx: InternalBridgeContext;
  #gatewayClient: GatewayRemoteClient | null = null;
  #legacyClient: GatewayRemoteClient | null = null;
  #gatewayUrl: string | null = null;
  #legacyUrl: string | null = null;
  #gatewayEndpointKind: 'unigateway' | 'legacy-single-engine' | 'unknown' = 'unknown';

  readonly #inFlightControllers = new Set<AbortController>();
  readonly #subscriptions = new Set<{ operationId?: string; dispose: () => void }>();
  readonly #unknownWrites = new Map<string, UnknownWriteRecord>();
  readonly #writePayloads = new Map<string, string>();
  readonly #reconcileSpecs = new Map<string, OperationReconcileSpec | undefined>();

  constructor(
    ctx: InternalBridgeContext,
    endpoints: { gatewayUrl: string | null; legacyUrl: string | null },
  ) {
    this.#ctx = ctx;
    this.sessionId = ctx.sessionId;
    this.generation = ctx.generation;
    this.entry = ctx.entry;
    this.scope = ctx.scope;
    this.#token = ctx.token;
    this.#gatewayUrl = endpoints.gatewayUrl;
    this.#legacyUrl = endpoints.legacyUrl;
    this.#initClients();
  }

  public get status(): SessionStatus {
    return this.#status;
  }

  public get invalidationReason(): string | undefined {
    return this.#invalidationReason;
  }

  public get isActive(): boolean {
    return this.#status === 'active' || this.#status === 'degraded';
  }

  #initClients(): void {
    this.#disposeClients();
    if (!this.isActive) return;

    if (this.#gatewayUrl) {
      this.#gatewayClient = new GatewayRemoteClient({
        serverUrl: this.#gatewayUrl,
        token: this.#token,
        client: this.#ctx.clientName,
        timeoutMs: this.#ctx.timeoutMs,
        fetchFn: this.#ctx.fetchFn,
        wsFactory: this.#ctx.wsFactory,
        discovery: this.#ctx.discovery,
      });
    }
    if (this.#legacyUrl && this.#legacyUrl !== this.#gatewayUrl) {
      this.#legacyClient = new GatewayRemoteClient({
        serverUrl: this.#legacyUrl,
        token: this.#token,
        client: this.#ctx.clientName,
        timeoutMs: this.#ctx.timeoutMs,
        fetchFn: this.#ctx.fetchFn,
        wsFactory: this.#ctx.wsFactory,
        discovery: this.#ctx.discovery,
      });
    }
  }

  #disposeClients(): void {
    if (this.#gatewayClient) {
      this.#gatewayClient.dispose();
      this.#gatewayClient = null;
    }
    if (this.#legacyClient) {
      this.#legacyClient.dispose();
      this.#legacyClient = null;
    }
  }

  #ensureActive(operationId?: string): void {
    if (this.#status === 'revoked') {
      throw new SessionBridgeError('SESSION_REVOKED', this.#invalidationReason || '业务会话授权已被撤销', {
        operationId,
        secrets: this.#ctx.secrets,
        personalPaths: this.#ctx.personalPaths,
      });
    }
    if (this.#status === 'logged_out') {
      throw new SessionBridgeError('SESSION_LOGGED_OUT', this.#invalidationReason || '用户已退出，旧业务会话已失效', {
        operationId,
        secrets: this.#ctx.secrets,
        personalPaths: this.#ctx.personalPaths,
      });
    }
    if (this.#status === 'switched') {
      throw new SessionBridgeError('WORKSPACE_SWITCHED', this.#invalidationReason || '工作区已切换，旧会话已失效', {
        operationId,
        secrets: this.#ctx.secrets,
        personalPaths: this.#ctx.personalPaths,
      });
    }
    if (this.#status === 'disposed' || this.#status === 'idle') {
      throw new SessionBridgeError('SESSION_DISPOSED', this.#invalidationReason || '业务会话已关闭', {
        operationId,
        secrets: this.#ctx.secrets,
        personalPaths: this.#ctx.personalPaths,
      });
    }
  }

  public invalidate(
    reasonStatus: 'revoked' | 'logged_out' | 'switched' | 'disposed',
    reason: string,
  ): void {
    if (!this.isActive && this.#status !== 'idle') return;
    this.#status = reasonStatus;
    this.#invalidationReason = sanitizeSessionText(reason, this.#ctx.secrets, this.#ctx.personalPaths);
    this.#token = undefined;

    for (const controller of Array.from(this.#inFlightControllers)) {
      try {
        controller.abort(new Error(this.#invalidationReason));
      } catch {
        // ignore
      }
    }
    this.#inFlightControllers.clear();

    for (const sub of Array.from(this.#subscriptions)) {
      try {
        sub.dispose();
      } catch {
        // ignore
      }
    }
    this.#subscriptions.clear();
    this.#disposeClients();

    this.#ctx.bridge._recordLog('warn', `session.${reasonStatus}`, {
      sessionId: this.sessionId,
      generation: this.generation,
      code: reasonStatus.toUpperCase(),
      message: this.#invalidationReason,
    });
    this.#ctx.bridge._notifySubscribers();
  }

  public revoke(reason = '会话授权被撤销'): void {
    this.invalidate('revoked', reason);
  }

  public dispose(): void {
    this.invalidate('disposed', '会话已释放');
  }

  public markEngineDegraded(degraded: boolean): void {
    if (!this.isActive) return;
    this.#status = degraded ? 'degraded' : 'active';
  }

  public getUnknownWrites(): readonly UnknownWriteRecord[] {
    return Object.freeze(Array.from(this.#unknownWrites.values()).map((r) => Object.freeze({ ...r })));
  }

  public getEndpointDiagnostic(): { businessRpc: string | null; legacyServerUrl: string | null } {
    return {
      businessRpc: this.#gatewayEndpointKind === 'legacy-single-engine'
        ? null
        : sanitizeEndpointForDisplay(this.#gatewayClient?.currentServerUrl ?? this.#gatewayUrl),
      legacyServerUrl:
        this.#legacyUrl
          ? sanitizeEndpointForDisplay(this.#legacyClient?.currentServerUrl ?? this.#legacyUrl)
          : this.#gatewayEndpointKind === 'legacy-single-engine'
            ? sanitizeEndpointForDisplay(this.#gatewayClient?.currentServerUrl ?? this.#gatewayUrl)
            : null,
    };
  }

  public setGatewayClassification(kind: 'unigateway' | 'legacy-single-engine' | 'unknown'): void {
    this.#gatewayEndpointKind = kind;
  }

  public getGatewayClassification(): 'unigateway' | 'legacy-single-engine' | 'unknown' {
    return this.#gatewayEndpointKind;
  }

  public evaluateOperationRoute(spec: OperationCapabilitySpec): OperationRouteReport {
    const requiredPermissions = Object.freeze([...spec.permissions]);
    const grantedPerms = this.#resolveGrantedPermissions(spec);
    const granted = grantedPerms !== null && requiredPermissions.every((p) => grantedPerms.includes(p));
    const writable = granted && requiredPermissions.some((p) => p === 'write' || p === 'execute');

    if (!this.isActive) {
      return Object.freeze({
        operationId: spec.operationId,
        ns: spec.ns,
        method: spec.method,
        engine: spec.engine,
        requiredPermissions,
        visible: true,
        granted,
        writable,
        executable: false,
        routeStatus: 'unavailable',
        endpointKind: 'none',
        endpointDisplay: null,
        reason: this.#invalidationReason || `session-${this.#status}`,
      });
    }

    const dataState = this.#ctx.bridge.getEngineHealth('unidataengine');
    const flowState = this.#ctx.bridge.getEngineHealth('uniflowengine');
    const hasDedicatedLegacy = Boolean(this.#legacyClient);
    const gatewayIsLegacyOnly = this.#gatewayEndpointKind === 'legacy-single-engine';

    const canUseBusinessRpc =
      Boolean(this.#gatewayClient) &&
      !gatewayIsLegacyOnly &&
      spec.routePreference !== 'legacy-compat';

    const canUseLegacyCompat =
      spec.engine === 'unidataengine' &&
      (spec.routePreference === 'legacy-compat' ||
        (Boolean(spec.legacyCompatAllowed) && this.#ctx.allowLegacyCompatFallback)) &&
      (hasDedicatedLegacy || gatewayIsLegacyOnly || Boolean(this.#legacyUrl));

    if (canUseBusinessRpc) {
      if (spec.engine === 'uniflowengine' && !flowState.available && flowState.status !== 'unknown') {
        return Object.freeze({
          operationId: spec.operationId,
          ns: spec.ns,
          method: spec.method,
          engine: spec.engine,
          requiredPermissions,
          visible: true,
          granted,
          writable,
          executable: false,
          routeStatus: 'unavailable',
          endpointKind: 'business-rpc',
          endpointDisplay: sanitizeEndpointForDisplay(this.#gatewayClient?.currentServerUrl ?? this.#gatewayUrl),
          reason: flowState.reason || 'uniflowengine-unavailable',
        });
      }
      if (spec.engine === 'unidataengine' && dataState.status !== 'healthy' && dataState.status !== 'unknown') {
        if (canUseLegacyCompat && hasDedicatedLegacy) {
          return Object.freeze({
            operationId: spec.operationId,
            ns: spec.ns,
            method: spec.method,
            engine: spec.engine,
            requiredPermissions,
            visible: true,
            granted,
            writable,
            executable: granted,
            routeStatus: 'legacy-compat',
            endpointKind: 'legacy-server-url',
            endpointDisplay: sanitizeEndpointForDisplay(this.#legacyClient?.currentServerUrl ?? this.#legacyUrl),
            reason: granted ? 'migrated-gateway-data-unavailable-using-legacy-compat' : 'missing-grant',
          });
        }
        return Object.freeze({
          operationId: spec.operationId,
          ns: spec.ns,
          method: spec.method,
          engine: spec.engine,
          requiredPermissions,
          visible: true,
          granted,
          writable,
          executable: false,
          routeStatus: 'unavailable',
          endpointKind: 'business-rpc',
          endpointDisplay: sanitizeEndpointForDisplay(this.#gatewayClient?.currentServerUrl ?? this.#gatewayUrl),
          reason: dataState.reason || 'unidataengine-unavailable',
        });
      }

      return Object.freeze({
        operationId: spec.operationId,
        ns: spec.ns,
        method: spec.method,
        engine: spec.engine,
        requiredPermissions,
        visible: true,
        granted,
        writable,
        executable: granted,
        routeStatus: 'migrated',
        endpointKind: 'business-rpc',
        endpointDisplay: sanitizeEndpointForDisplay(this.#gatewayClient?.currentServerUrl ?? this.#gatewayUrl),
        reason: granted ? undefined : requiredPermissions.some((p) => p === 'write' || p === 'execute') ? 'missing-write-grant' : 'missing-grant',
      });
    }

    if (canUseLegacyCompat) {
      const legacyDisplay = hasDedicatedLegacy
        ? sanitizeEndpointForDisplay(this.#legacyClient?.currentServerUrl ?? this.#legacyUrl)
        : sanitizeEndpointForDisplay(this.#gatewayClient?.currentServerUrl ?? this.#gatewayUrl);
      const engineAvailable = dataState.available || dataState.status === 'unknown';
      return Object.freeze({
        operationId: spec.operationId,
        ns: spec.ns,
        method: spec.method,
        engine: spec.engine,
        requiredPermissions,
        visible: true,
        granted,
        writable,
        executable: granted && engineAvailable,
        routeStatus: engineAvailable ? 'legacy-compat' : 'unavailable',
        endpointKind: 'legacy-server-url',
        endpointDisplay: legacyDisplay,
        reason: !engineAvailable
          ? dataState.reason || 'legacy-server-unavailable'
          : granted
            ? 'legacy-compat-route'
            : 'missing-grant',
      });
    }

    return Object.freeze({
      operationId: spec.operationId,
      ns: spec.ns,
      method: spec.method,
      engine: spec.engine,
      requiredPermissions,
      visible: true,
      granted,
      writable,
      executable: false,
      routeStatus: 'unavailable',
      endpointKind: 'none',
      endpointDisplay: null,
      reason: spec.engine === 'uniflowengine' ? (flowState.reason || 'uniflowengine-unavailable') : 'no-available-route',
    });
  }

  #resolveGrantedPermissions(spec: OperationCapabilitySpec): readonly SessionPermission[] | null {
    const grants = this.#ctx.grants;
    if (!grants) return spec.permissions;
    if (Array.isArray(grants)) {
      return grants.includes(spec.operationId) ? spec.permissions : [];
    }
    const map = grants as Readonly<Record<string, readonly SessionPermission[]>>;
    return Object.hasOwn(map, spec.operationId) ? map[spec.operationId]! : [];
  }

  #assertPermission(spec: OperationCapabilitySpec | undefined, operationId: string): void {
    if (!this.#ctx.grants) return;
    if (!spec) {
      if (Array.isArray(this.#ctx.grants)) {
        if (!this.#ctx.grants.includes(operationId)) {
          throw new SessionBridgeError('FORBIDDEN', `操作 ${operationId} 未在当前会话授权清单中`, {
            operationId,
            secrets: this.#ctx.secrets,
            personalPaths: this.#ctx.personalPaths,
          });
        }
        return;
      }
      const map = this.#ctx.grants as Readonly<Record<string, readonly SessionPermission[]>>;
      if (!Object.hasOwn(map, operationId) || map[operationId]!.length === 0) {
        throw new SessionBridgeError('FORBIDDEN', `操作 ${operationId} 未在当前会话授权清单中`, {
          operationId,
          secrets: this.#ctx.secrets,
          personalPaths: this.#ctx.personalPaths,
        });
      }
      return;
    }
    const granted = this.#resolveGrantedPermissions(spec) ?? [];
    for (const perm of spec.permissions) {
      if (!VALID_PERMISSIONS.has(perm) || !granted.includes(perm)) {
        throw new SessionBridgeError(
          'FORBIDDEN',
          `当前会话缺少 ${operationId} 所需的 ${perm} 权限（可见入口不代表允许写回或执行）`,
          {
            operationId,
            engine: spec.engine,
            secrets: this.#ctx.secrets,
            personalPaths: this.#ctx.personalPaths,
          },
        );
      }
    }
  }

  #findSpec(ns: string, method: string, explicitOperationId?: string): OperationCapabilitySpec | undefined {
    if (explicitOperationId && this.#ctx.operations.has(explicitOperationId)) {
      return this.#ctx.operations.get(explicitOperationId);
    }
    for (const spec of this.#ctx.operations.values()) {
      if (spec.ns === ns && spec.method === method) return spec;
    }
    return undefined;
  }

  public async call<T = unknown>(
    request: {
      readonly ns: string;
      readonly method: string;
      readonly params?: Record<string, unknown>;
      readonly operationId?: string;
    } & SessionCallMeta,
  ): Promise<T> {
    const ns = validateIdentityField(request.ns, 'ns');
    const method = validateIdentityField(request.method, 'method');
    const spec = this.#findSpec(ns, method, request.operationId);
    const operationId = request.operationId ?? spec?.operationId ?? `${ns}.${method}`;
    const engine: EngineId = spec?.engine ?? inferEngineFromNamespace(ns, method);

    this.#ensureActive(operationId);
    this.#assertPermission(spec, operationId);

    const isWrite = request.isWrite ?? defaultIsWriteCall(ns, method, spec?.permissions);
    const idempotencyKey = request.idempotencyKey ?? (isWrite ? generateId('idem') : undefined);
    const traceId = request.traceId ?? generateId('trace');
    const params = { ...(request.params ?? {}) };

    // 校验不能使用未经对账的重复 idempotencyKey 盲目重放写操作
    if (isWrite && idempotencyKey) {
      const existing = this.#unknownWrites.get(idempotencyKey);
      const serializedPayload = JSON.stringify({ ns, method, params });
      if (existing) {
        if (existing.state === 'pending' || existing.state === 'unknown' || existing.state === 'reconciling') {
          throw new SessionBridgeError(
            'CONFLICT',
            `写入操作 ${operationId} 状态为 ${existing.state}，必须先完成对账后才能继续`,
            { operationId, engine, reconcilable: true, secrets: this.#ctx.secrets, personalPaths: this.#ctx.personalPaths },
          );
        }
        if (this.#writePayloads.get(idempotencyKey) !== serializedPayload) {
          throw new SessionBridgeError('CONFLICT', `幂等键冲突: ${idempotencyKey}`, {
            operationId,
            engine,
            secrets: this.#ctx.secrets,
            personalPaths: this.#ctx.personalPaths,
          });
        }
      }
      this.#writePayloads.set(idempotencyKey, serializedPayload);
    }

    // 检查双引擎可用性与路由选择（绝不静默在本地代跑 Flow/模型/网络/用户代码）
    const route = spec ? this.evaluateOperationRoute(spec) : null;
    const engineHealth = engine === 'unigateway' ? null : this.#ctx.bridge.getEngineHealth(engine);

    if (route && route.routeStatus === 'unavailable') {
      throw new SessionBridgeError(
        'ENGINE_UNAVAILABLE',
        `能力 ${operationId} 当前不可用 (${route.reason ?? 'unavailable'})，已拒绝本地静默代跑`,
        {
          operationId,
          engine,
          secrets: this.#ctx.secrets,
          personalPaths: this.#ctx.personalPaths,
        },
      );
    }
    if (!route && engineHealth && !engineHealth.available && engineHealth.status !== 'unknown') {
      const canFallbackLegacy =
        engine === 'unidataengine' &&
        this.#ctx.allowLegacyCompatFallback &&
        Boolean(this.#legacyClient);
      if (!canFallbackLegacy) {
        throw new SessionBridgeError(
          'ENGINE_UNAVAILABLE',
          `${engine} 当前不可用 (${engineHealth.reason ?? engineHealth.status})，已拒绝本地静默代跑`,
          {
            operationId,
            engine,
            secrets: this.#ctx.secrets,
            personalPaths: this.#ctx.personalPaths,
          },
        );
      }
    }

    const useLegacyClient =
      route?.endpointKind === 'legacy-server-url'
        ? Boolean(this.#legacyClient)
        : !this.#gatewayClient && Boolean(this.#legacyClient);

    const targetClient = useLegacyClient ? this.#legacyClient : this.#gatewayClient;
    if (!targetClient) {
      throw new SessionBridgeError('ENGINE_UNAVAILABLE', `没有可用的业务服务端连接 (${operationId})`, {
        operationId,
        engine,
        secrets: this.#ctx.secrets,
        personalPaths: this.#ctx.personalPaths,
      });
    }

    const targetNs = useLegacyClient && spec?.legacyAlias ? spec.legacyAlias.ns : ns;
    const targetMethod = useLegacyClient && spec?.legacyAlias ? spec.legacyAlias.method : method;

    const controller = new AbortController();
    this.#inFlightControllers.add(controller);
    const startGeneration = this.generation;

    if (isWrite && idempotencyKey) {
      this.#recordWriteState({
        operationId,
        idempotencyKey,
        ns: targetNs,
        method: targetMethod,
        engine,
        state: 'pending',
        reconcileSpec: spec?.reconcile,
      });
    }

    try {
      const rpcParams: Record<string, unknown> = { ...params };
      const response = await this.#dispatchWithAbort(targetClient, targetNs, targetMethod, rpcParams, controller.signal);

      // 关键防线：若在途期间发生了撤权/退出/切换工作区，丢弃迟到响应并报错
      if (controller.signal.aborted || !this.isActive || this.generation !== startGeneration) {
        if (isWrite && idempotencyKey) {
          this.#recordWriteState({
            operationId,
            idempotencyKey,
            ns: targetNs,
            method: targetMethod,
            engine,
            state: 'unknown',
            reason: 'session-invalidated-in-flight',
            reconcileSpec: spec?.reconcile,
          });
        }
        this.#ensureActive(operationId);
        throw new SessionBridgeError('SESSION_DISPOSED', '请求返回前会话代际已失效', {
          operationId,
          engine,
          secrets: this.#ctx.secrets,
          personalPaths: this.#ctx.personalPaths,
        });
      }

      if (response.ok !== true) {
        const code = response.error?.code ?? 'INTERNAL';
        const message = response.error?.message ?? '网关调用失败';

        // 服务端撤权/未认证响应 → 立即令本地旧会话失效
        if (code === 'UNAUTHORIZED') {
          this.invalidate('revoked', `服务端拒绝会话授权 (${code})`);
          if (isWrite && idempotencyKey) {
            this.#recordWriteState({
              operationId,
              idempotencyKey,
              ns: targetNs,
              method: targetMethod,
              engine,
              state: 'rejected',
              reason: 'unauthorized',
              reconcileSpec: spec?.reconcile,
            });
          }
          throw new SessionBridgeError('SESSION_REVOKED', message, {
            operationId,
            engine,
            secrets: this.#ctx.secrets,
            personalPaths: this.#ctx.personalPaths,
          });
        }

        if (code === 'METHOD_NOT_FOUND' && engine !== 'unigateway') {
          this.#ctx.bridge._markEngineStatus(engine, 'unavailable', `method-not-found:${operationId}`);
        }

        if (isWrite && idempotencyKey) {
          if (code === 'TIMEOUT') {
            this.#recordWriteState({
              operationId,
              idempotencyKey,
              ns: targetNs,
              method: targetMethod,
              engine,
              state: 'unknown',
              reason: 'server-timeout',
              reconcileSpec: spec?.reconcile,
            });
          } else {
            this.#recordWriteState({
              operationId,
              idempotencyKey,
              ns: targetNs,
              method: targetMethod,
              engine,
              state: 'rejected',
              reason: code.toLowerCase(),
              reconcileSpec: spec?.reconcile,
            });
          }
        }

        throw new SessionBridgeError(code, message, {
          operationId,
          engine,
          details: response.error?.details as Record<string, unknown> | undefined,
          secrets: this.#ctx.secrets,
          personalPaths: this.#ctx.personalPaths,
        });
      }

      if (engine !== 'unigateway' && !useLegacyClient && this.#gatewayEndpointKind !== 'legacy-single-engine') {
        this.#ctx.bridge._markEngineStatus(engine, 'healthy');
      }

      const result = response.result as T;
      if (isWrite && idempotencyKey) {
        const resultObj = result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
        if (resultObj?.status === 'unknown') {
          const reason = typeof resultObj.reason === 'string' ? resultObj.reason : 'unconfirmed';
          this.#recordWriteState({
            operationId,
            idempotencyKey,
            ns: targetNs,
            method: targetMethod,
            engine,
            state: 'unknown',
            reason,
            reconcileSpec: spec?.reconcile,
          });
          if (request.throwOnUnknown) {
            throw new SessionBridgeError('WRITE_OUTCOME_UNKNOWN', `写入结果未确认 (${reason})`, {
              operationId,
              engine,
              reconcilable: true,
              secrets: this.#ctx.secrets,
              personalPaths: this.#ctx.personalPaths,
            });
          }
        } else if (resultObj?.status === 'rejected') {
          this.#recordWriteState({
            operationId,
            idempotencyKey,
            ns: targetNs,
            method: targetMethod,
            engine,
            state: 'rejected',
            reason: typeof resultObj.reason === 'string' ? resultObj.reason : 'rejected',
            reconcileSpec: spec?.reconcile,
          });
        } else {
          this.#recordWriteState({
            operationId,
            idempotencyKey,
            ns: targetNs,
            method: targetMethod,
            engine,
            state: 'committed',
            receiptId: typeof resultObj?.receiptId === 'string' ? resultObj.receiptId : undefined,
            resultRef: typeof resultObj?.resultRef === 'string' ? resultObj.resultRef : undefined,
            reconcileSpec: spec?.reconcile,
          });
        }
      }

      this.#ctx.bridge._recordLog('info', 'rpc.ok', {
        sessionId: this.sessionId,
        generation: this.generation,
        engine,
        operationId,
        message: `${operationId} via ${useLegacyClient ? 'legacy-compat' : 'business-rpc'}`,
      });

      return result;
    } catch (err) {
      if (err instanceof SessionBridgeError) {
        this.#ctx.bridge._recordLog('warn', 'rpc.rejected', {
          sessionId: this.sessionId,
          generation: this.generation,
          engine,
          operationId,
          code: err.code,
          message: err.message,
        });
        throw err;
      }

      if (controller.signal.aborted || !this.isActive || this.generation !== startGeneration) {
        if (isWrite && idempotencyKey) {
          this.#recordWriteState({
            operationId,
            idempotencyKey,
            ns: targetNs,
            method: targetMethod,
            engine,
            state: 'unknown',
            reason: 'aborted-on-invalidation',
            reconcileSpec: spec?.reconcile,
          });
        }
        this.#ensureActive(operationId);
      }

      const gwErr = err instanceof GatewayClientError ? err : null;
      const isHttp401 = gwErr?.code === 'NETWORK_ERROR' && /HTTP 401\b/.test(gwErr.message);
      if (isHttp401) {
        this.invalidate('revoked', '服务端返回 HTTP 401，业务会话凭据已失效');
        if (isWrite && idempotencyKey) {
          this.#recordWriteState({
            operationId,
            idempotencyKey,
            ns: targetNs,
            method: targetMethod,
            engine,
            state: 'rejected',
            reason: 'unauthorized',
            reconcileSpec: spec?.reconcile,
          });
        }
        throw new SessionBridgeError('SESSION_REVOKED', '服务端拒绝业务会话凭据 (HTTP 401)', {
          operationId,
          engine,
          secrets: this.#ctx.secrets,
          personalPaths: this.#ctx.personalPaths,
          cause: err,
        });
      }
      const code: SessionBridgeErrorCode = gwErr?.code ?? 'INTERNAL';

      if ((code === 'NETWORK_ERROR' || code === 'TIMEOUT') && engine !== 'unigateway') {
        this.#ctx.bridge._markEngineStatus(engine, 'unavailable', `${code.toLowerCase()}:${operationId}`);
      }

      if (isWrite && idempotencyKey && (code === 'NETWORK_ERROR' || code === 'TIMEOUT' || code === 'INTERNAL')) {
        this.#recordWriteState({
          operationId,
          idempotencyKey,
          ns: targetNs,
          method: targetMethod,
          engine,
          state: 'unknown',
          reason: `transport-${code.toLowerCase()}`,
          reconcileSpec: spec?.reconcile,
        });
        const wrapped = new SessionBridgeError(
          'WRITE_OUTCOME_UNKNOWN',
          `写入在传输阶段中断 (${code})，已转入未知写入对账队列`,
          {
            operationId,
            engine,
            reconcilable: true,
            secrets: this.#ctx.secrets,
            personalPaths: this.#ctx.personalPaths,
            cause: err,
          },
        );
        this.#ctx.bridge._recordLog('error', 'write.unknown', {
          sessionId: this.sessionId,
          generation: this.generation,
          engine,
          operationId,
          code: wrapped.code,
          message: wrapped.message,
        });
        throw wrapped;
      }

      const wrapped = new SessionBridgeError(code, gwErr?.message ?? '网关调用异常', {
        operationId,
        engine,
        secrets: this.#ctx.secrets,
        personalPaths: this.#ctx.personalPaths,
        cause: err,
      });
      this.#ctx.bridge._recordLog('error', 'rpc.error', {
        sessionId: this.sessionId,
        generation: this.generation,
        engine,
        operationId,
        code: wrapped.code,
        message: wrapped.message,
      });
      throw wrapped;
    } finally {
      this.#inFlightControllers.delete(controller);
    }
  }

  async #dispatchWithAbort(
    client: GatewayRemoteClient,
    ns: string,
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<GatewayResponse> {
    if (signal.aborted) {
      throw new SessionBridgeError('SESSION_DISPOSED', '请求已被中止', {
        secrets: this.#ctx.secrets,
        personalPaths: this.#ctx.personalPaths,
      });
    }
    return await new Promise<GatewayResponse>((resolve, reject) => {
      const onAbort = () => {
        reject(signal.reason ?? new Error('aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      client.request(ns, method, params).then(
        (res) => {
          signal.removeEventListener('abort', onAbort);
          resolve(res);
        },
        (err) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  }

  #recordWriteState(input: {
    operationId: string;
    idempotencyKey: string;
    ns: string;
    method: string;
    engine: EngineId;
    state: WriteReconciliationState;
    reason?: string;
    receiptId?: string;
    resultRef?: string;
    reconcileSpec?: OperationReconcileSpec;
  }): void {
    const prev = this.#unknownWrites.get(input.idempotencyKey);
    const now = Date.now();
    const record: UnknownWriteRecord = Object.freeze({
      operationId: input.operationId,
      idempotencyKey: input.idempotencyKey,
      ns: input.ns,
      method: input.method,
      engine: input.engine,
      scope: this.scope,
      state: input.state,
      ...(input.reason ? { reason: sanitizeSessionText(input.reason, this.#ctx.secrets, this.#ctx.personalPaths) } : {}),
      ...(input.receiptId ? { receiptId: input.receiptId } : {}),
      ...(input.resultRef ? { resultRef: input.resultRef } : {}),
      attempts: prev ? prev.attempts + (input.state === 'reconciling' ? 1 : 0) : 0,
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    });
    if (this.#unknownWrites.size >= this.#ctx.maxReconcileEntries && !prev) {
      const oldest = this.#unknownWrites.keys().next().value;
      if (oldest) {
        this.#unknownWrites.delete(oldest);
        this.#reconcileSpecs.delete(oldest);
      }
    }
    this.#unknownWrites.set(input.idempotencyKey, record);
    if (input.reconcileSpec !== undefined) {
      this.#reconcileSpecs.set(input.idempotencyKey, input.reconcileSpec);
    }
    this.#ctx.bridge._notifySubscribers();
  }

  /** 对单个未知写入执行只读对账 */
  public async reconcileWrite(keyOrOperationId: string): Promise<UnknownWriteRecord> {
    this.#ensureActive(keyOrOperationId);
    const existing =
      this.#unknownWrites.get(keyOrOperationId) ??
      Array.from(this.#unknownWrites.values()).find((r) => r.operationId === keyOrOperationId);

    if (!existing) {
      throw new SessionBridgeError('NOT_FOUND', `未找到待对账的写入记录: ${keyOrOperationId}`, {
        operationId: keyOrOperationId,
        secrets: this.#ctx.secrets,
        personalPaths: this.#ctx.personalPaths,
      });
    }
    if (
      existing.scope.userId !== this.scope.userId ||
      existing.scope.workspaceId !== this.scope.workspaceId ||
      existing.scope.taskId !== this.scope.taskId ||
      existing.scope.moduleId !== this.scope.moduleId
    ) {
      throw new SessionBridgeError('FORBIDDEN', '禁止跨身份或跨工作区对账写入记录', {
        operationId: existing.operationId,
        secrets: this.#ctx.secrets,
        personalPaths: this.#ctx.personalPaths,
      });
    }
    if (existing.state === 'committed' || existing.state === 'rejected') {
      return existing;
    }

    const reconcileSpec = this.#reconcileSpecs.get(existing.idempotencyKey);
    const nextAttempts = existing.attempts + 1;
    const reconciling: UnknownWriteRecord = Object.freeze({
      ...existing,
      state: 'reconciling',
      attempts: nextAttempts,
      updatedAt: Date.now(),
    });
    this.#unknownWrites.set(existing.idempotencyKey, reconciling);

    try {
      let outcome: {
        readonly status: 'committed' | 'rejected' | 'unknown';
        readonly receiptId?: string;
        readonly resultRef?: string;
        readonly reason?: string;
      };

      if (this.#ctx.reconcileHandler) {
        outcome = await this.#ctx.reconcileHandler(reconciling, this);
      } else {
        const recNs = reconcileSpec?.ns ?? (existing.engine === 'uniflowengine' ? 'flow' : existing.ns);
        const recMethod = reconcileSpec?.method ?? (existing.engine === 'uniflowengine' ? 'reconcile' : 'reconcile');
        const recParams = reconcileSpec?.buildParams
          ? reconcileSpec.buildParams(existing.idempotencyKey, {})
          : { operationId: existing.idempotencyKey };
        const client = this.#gatewayClient ?? this.#legacyClient;
        if (!client) {
          throw new SessionBridgeError('ENGINE_UNAVAILABLE', '没有可用的服务端进行写入对账', {
            operationId: existing.operationId,
            engine: existing.engine,
            secrets: this.#ctx.secrets,
            personalPaths: this.#ctx.personalPaths,
          });
        }
        const res = await client.request(recNs, recMethod, recParams);
        this.#ensureActive(existing.operationId);

        if (res.ok !== true) {
          if (res.error?.code === 'UNAUTHORIZED') {
            this.invalidate('revoked', '对账期间会话授权被撤销');
            throw new SessionBridgeError('SESSION_REVOKED', res.error.message, {
              operationId: existing.operationId,
              engine: existing.engine,
              secrets: this.#ctx.secrets,
              personalPaths: this.#ctx.personalPaths,
            });
          }
          if (res.error?.code === 'NOT_FOUND' && reconcileSpec?.notFoundMeansRejected) {
            outcome = { status: 'rejected', reason: 'not-committed' };
          } else {
            outcome = { status: 'unknown', reason: res.error?.code?.toLowerCase() ?? 'reconcile-failed' };
          }
        } else {
          const payload = (res.result && typeof res.result === 'object' ? res.result : {}) as Record<string, unknown>;
          if (payload.status === 'committed') {
            outcome = {
              status: 'committed',
              receiptId: typeof payload.receiptId === 'string' ? payload.receiptId : undefined,
              resultRef: typeof payload.resultRef === 'string' ? payload.resultRef : undefined,
            };
          } else if (payload.status === 'rejected' || payload.status === 'cancelled') {
            outcome = {
              status: 'rejected',
              reason: typeof payload.reason === 'string' ? payload.reason : String(payload.status),
            };
          } else {
            outcome = {
              status: 'unknown',
              reason: typeof payload.reason === 'string' ? payload.reason : 'still-unknown',
            };
          }
        }
      }

      this.#ensureActive(existing.operationId);
      const updated: UnknownWriteRecord = Object.freeze({
        ...reconciling,
        state: outcome.status,
        ...(outcome.receiptId ? { receiptId: outcome.receiptId } : {}),
        ...(outcome.resultRef ? { resultRef: outcome.resultRef } : {}),
        ...(outcome.reason ? { reason: sanitizeSessionText(outcome.reason, this.#ctx.secrets, this.#ctx.personalPaths) } : {}),
        updatedAt: Date.now(),
      });
      this.#unknownWrites.set(existing.idempotencyKey, updated);
      this.#ctx.bridge._recordLog('info', `write.reconciled.${outcome.status}`, {
        sessionId: this.sessionId,
        generation: this.generation,
        engine: existing.engine,
        operationId: existing.operationId,
        message: `对账结果: ${outcome.status}`,
      });
      this.#ctx.bridge._notifySubscribers();
      return updated;
    } catch (err) {
      if (err instanceof SessionBridgeError && ['SESSION_REVOKED', 'SESSION_LOGGED_OUT', 'WORKSPACE_SWITCHED', 'SESSION_DISPOSED'].includes(err.code)) {
        throw err;
      }
      const fallback: UnknownWriteRecord = Object.freeze({
        ...reconciling,
        state: 'unknown',
        reason: sanitizeSessionText(err instanceof Error ? err.message : String(err), this.#ctx.secrets, this.#ctx.personalPaths),
        updatedAt: Date.now(),
      });
      this.#unknownWrites.set(existing.idempotencyKey, fallback);
      this.#ctx.bridge._notifySubscribers();
      return fallback;
    }
  }

  public async reconcileUnknownWrites(): Promise<ReconcileSummary> {
    this.#ensureActive();
    const pending = Array.from(this.#unknownWrites.values()).filter((r) => r.state === 'unknown');
    let committed = 0;
    let rejected = 0;
    let stillUnknown = 0;
    const records: UnknownWriteRecord[] = [];
    for (const item of pending) {
      const updated = await this.reconcileWrite(item.idempotencyKey);
      records.push(updated);
      if (updated.state === 'committed') committed += 1;
      else if (updated.state === 'rejected') rejected += 1;
      else stillUnknown += 1;
    }
    return Object.freeze({
      total: pending.length,
      committed,
      rejected,
      stillUnknown,
      records: Object.freeze(records),
    });
  }

  /**
   * 订阅受限业务事件。
   * 仅在当前会话有效、代际匹配、且未发生撤权/退出/切换工作区时向回调投递已脱敏事件。
   */
  public subscribe(
    operationId: string,
    listener: (event: GatewayServerEvent) => void,
    options: { readonly endpoint?: 'business-rpc' | 'legacy-server-url' } = {},
  ): () => void {
    this.#ensureActive(operationId);
    const id = validateIdentityField(operationId, 'operationId');
    const spec = this.#ctx.operations.get(id);
    this.#assertPermission(spec, id);

    const useLegacy = options.endpoint === 'legacy-server-url';
    const endpoint = useLegacy ? this.#legacyClient : (this.#gatewayClient ?? this.#legacyClient);
    if (!endpoint) {
      throw new SessionBridgeError('ENGINE_UNAVAILABLE', '没有可用的事件通道', {
        operationId: id,
        secrets: this.#ctx.secrets,
        personalPaths: this.#ctx.personalPaths,
      });
    }

    const baseWsFactory = this.#ctx.wsFactory ?? defaultWsFactory();
    const wrappedWsFactory: WsFactory = (url, handlers) =>
      baseWsFactory(url, {
        ...handlers,
        onClose: (code, reason) => {
          handlers.onClose?.(code, reason);
          if (code === 1008 && this.isActive && this.generation === startGeneration) {
            this.invalidate('revoked', '服务端拒绝事件订阅授权 (WS 1008)');
          }
        },
      });

    const targetServerUrl = useLegacy
      ? (this.#legacyUrl ?? endpoint.currentServerUrl)
      : (this.#gatewayUrl ?? endpoint.currentServerUrl);

    // 针对已授权 operationId 建立独立 WS 通道，保证撤权/换工作区时立即关闭
    const wsClient = new GatewayRemoteClient({
      serverUrl: targetServerUrl,
      token: this.#token,
      client: this.#ctx.clientName,
      timeoutMs: this.#ctx.timeoutMs,
      fetchFn: this.#ctx.fetchFn,
      wsFactory: wrappedWsFactory,
      discovery: this.#ctx.discovery,
      eventOperationId: id,
    });

    const startGeneration = this.generation;
    let active = true;

    const off = wsClient.onEvent((ev) => {
      if (!active || !this.isActive || this.generation !== startGeneration) return;

      // 若服务端推送工作区切换事件且不匹配当前绑定工作区，立即使当前会话失效
      if (ev.type === 'vault-switched') {
        const nextRoot = ev.payload?.workspaceRoot ?? ev.payload?.root;
        if (typeof nextRoot === 'string' && nextRoot && !nextRoot.endsWith(`/${this.scope.workspaceId}`) && nextRoot !== this.scope.workspaceId) {
          this.invalidate('switched', '服务端工作区已切换，当前业务会话与订阅已失效');
          return;
        }
      }

      if (ev.type === 'operation' && ev.operationId !== id) return;

      // 校验事件中的可选受众标签，防止跨用户/工作区/任务事件串线
      if (ev.type === 'operation' && ev.event && typeof ev.event === 'object') {
        const payload = ev.event as Record<string, unknown>;
        if (typeof payload.userId === 'string' && payload.userId !== this.scope.userId) return;
        if (typeof payload.workspaceId === 'string' && payload.workspaceId !== this.scope.workspaceId) return;
        if (this.scope.taskId && typeof payload.taskId === 'string' && payload.taskId !== this.scope.taskId) return;
      }

      const sanitizedEvent = sanitizeSessionData(ev, this.#ctx.secrets, this.#ctx.personalPaths) as GatewayServerEvent;
      try {
        listener(sanitizedEvent);
      } catch {
        // 单个回调异常不破坏会话状态
      }
    });

    const disposeSub = () => {
      if (!active) return;
      active = false;
      this.#subscriptions.delete(subRecord);
      try {
        off();
      } catch {
        // ignore
      }
      wsClient.dispose();
    };
    const subRecord = { operationId: id, dispose: disposeSub };
    this.#subscriptions.add(subRecord);
    return disposeSub;
  }

  public setGrants(nextGrants: SessionBridgeOptions['grants']): void {
    this.#ctx.grants = nextGrants;
  }

  public cancelSubscriptionsForOperation(operationId: string): void {
    for (const sub of Array.from(this.#subscriptions)) {
      if (sub.operationId === operationId) {
        sub.dispose();
      }
    }
  }
}

// ---------- 业务会话桥接器主控 ----------

export class GatewaySessionBridge {
  #generation = 0;
  #currentSession: ScopedGatewaySession | null = null;
  #options: SessionBridgeOptions;
  #managementUrl?: string;

  readonly #secrets = new Set<string>();
  readonly #personalPaths = new Set<string>();
  readonly #operations = new Map<string, OperationCapabilitySpec>();
  readonly #logs: SanitizedLogEntry[] = [];
  readonly #listeners = new Set<BridgeStateListener>();

  readonly #engineStates: Record<DualEngineId, EngineHealthSnapshot> = {
    unidataengine: {
      engine: 'unidataengine',
      status: 'unknown',
      available: false,
      lastCheckedAt: null,
      lastHealthyAt: null,
      consecutiveFailures: 0,
    },
    uniflowengine: {
      engine: 'uniflowengine',
      status: 'unknown',
      available: false,
      lastCheckedAt: null,
      lastHealthyAt: null,
      consecutiveFailures: 0,
    },
  };

  constructor(options: SessionBridgeOptions) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new SessionBridgeError('INVALID_PARAMS', 'SessionBridge 初始化参数必须为对象');
    }
    assertNoForbiddenOptions(options as unknown as Record<string, unknown>);
    if (!VALID_ENTRIES.has(options.entry)) {
      throw new SessionBridgeError('FORBIDDEN', `非法的业务入口类型: ${String(options.entry)}`);
    }

    this.#options = options;
    this.#managementUrl = options.managementUrl;
    if (options.token) this.#secrets.add(options.token);
    for (const p of options.personalPaths ?? []) {
      if (typeof p === 'string' && p.trim()) this.#personalPaths.add(p.trim());
    }
    for (const op of options.operations ?? []) {
      this.#operations.set(op.operationId, op);
    }

    this.#openScopedSession({
      scope: validateSessionScope(options.scope),
      token: options.token,
      tokenKind: options.tokenKind,
      grants: options.grants,
      gatewayUrl: options.gatewayUrl,
      serverUrl: options.serverUrl,
      operations: options.operations,
    });
  }

  public get session(): ScopedGatewaySession {
    if (!this.#currentSession) {
      throw new SessionBridgeError('SESSION_DISPOSED', '当前不存在活跃业务会话');
    }
    return this.#currentSession;
  }

  public getEngineHealth(engine: DualEngineId): EngineHealthSnapshot {
    return Object.freeze({ ...this.#engineStates[engine] });
  }

  public getMode(): BridgeMode {
    const sess = this.#currentSession;
    if (!sess || !sess.isActive) return 'invalidated';
    const dataOk = this.#engineStates.unidataengine.available;
    const flowOk = this.#engineStates.uniflowengine.available;
    if (dataOk && flowOk) return 'full';
    if (dataOk && !flowOk) {
      return sess.getGatewayClassification() === 'legacy-single-engine' ? 'legacy-compat' : 'data-only';
    }
    if (!dataOk && flowOk) return 'flow-only';
    return 'offline';
  }

  #openScopedSession(params: {
    scope: SessionScope;
    token?: string;
    tokenKind?: TokenKind;
    grants?: SessionBridgeOptions['grants'];
    gatewayUrl?: string;
    serverUrl?: string;
    operations?: readonly OperationCapabilitySpec[];
  }): ScopedGatewaySession {
    if (params.token) {
      if (FORBIDDEN_TOKEN_PREFIX_RE.test(params.token.trim())) {
        throw new SessionBridgeError('FORBIDDEN', '业务会话禁止使用管理端令牌');
      }
      this.#secrets.add(params.token);
    }
    if (params.tokenKind !== undefined && params.tokenKind !== 'business-session') {
      throw new SessionBridgeError('FORBIDDEN', '业务会话仅接受 business-session 令牌');
    }
    if (params.operations) {
      this.#operations.clear();
      for (const op of params.operations) this.#operations.set(op.operationId, op);
    }

    const safeGatewayUrl = assertSafeEndpointUrl(
      params.gatewayUrl,
      'gatewayUrl',
      this.#managementUrl,
      this.#secrets,
      this.#personalPaths,
    );
    const safeLegacyUrl = assertSafeEndpointUrl(
      params.serverUrl,
      'serverUrl',
      this.#managementUrl,
      this.#secrets,
      this.#personalPaths,
    );

    // 兼容语义：仅传入 legacy `serverUrl` 且未显式指定 `gatewayUrl` 时，
    // 先把主连接绑定到该 URL，随后由 `refreshHealth()` 依据 `/health.services` 判定其为网关还是旧单引擎。
    const effectiveGatewayUrl = safeGatewayUrl ?? safeLegacyUrl ?? null;
    const effectiveLegacyUrl = safeGatewayUrl && safeLegacyUrl && safeLegacyUrl !== safeGatewayUrl
      ? safeLegacyUrl
      : null;

    this.#generation += 1;
    const ctx: InternalBridgeContext = {
      bridge: this,
      sessionId: generateId('bsess'),
      generation: this.#generation,
      entry: this.#options.entry,
      scope: params.scope,
      token: params.token,
      clientName: this.#options.client,
      timeoutMs: this.#options.timeoutMs ?? 15_000,
      fetchFn: this.#options.fetchFn ?? (globalThis.fetch.bind(globalThis) as typeof fetch),
      wsFactory: this.#options.wsFactory,
      discovery: this.#options.discovery,
      allowLegacyCompatFallback: this.#options.allowLegacyCompatFallback ?? true,
      legacyCompatMode: this.#options.legacyCompatMode ?? 'auto',
      secrets: this.#secrets,
      personalPaths: this.#personalPaths,
      operations: new Map(this.#operations),
      grants: params.grants,
      reconcileHandler: this.#options.reconcileHandler,
      maxReconcileEntries: this.#options.maxReconcileEntries ?? 256,
    };

    const session = new ScopedGatewaySession(ctx, {
      gatewayUrl: effectiveGatewayUrl,
      legacyUrl: effectiveLegacyUrl,
    });
    this.#currentSession = session;
    this._recordLog('info', 'session.opened', {
      sessionId: session.sessionId,
      generation: session.generation,
      message: `opened scope=${params.scope.userId}/${params.scope.workspaceId}/${params.scope.moduleId}`,
    });
    this._notifySubscribers();
    return session;
  }

  /**
   * 探测并更新 UniGateway、UniDataEngine、UniFlowEngine 与旧 `serverUrl` 的健康状态。
   * 两个后端引擎状态完全独立：FlowEngine 宕机不影响 DataEngine；DataEngine 宕机不影响 FlowEngine。
   */
  public async refreshHealth(): Promise<{
    readonly mode: BridgeMode;
    readonly unidataengine: EngineHealthSnapshot;
    readonly uniflowengine: EngineHealthSnapshot;
  }> {
    const sess = this.#currentSession;
    if (!sess || !sess.isActive) {
      throw new SessionBridgeError('SESSION_DISPOSED', '会话已失效，禁止执行健康探测与重连', {
        secrets: this.#secrets,
        personalPaths: this.#personalPaths,
      });
    }

    const fetchFn = this.#options.fetchFn ?? (globalThis.fetch.bind(globalThis) as typeof fetch);
    const timeoutMs = Math.min(this.#options.timeoutMs ?? 4000, 4000);
    const primaryRawUrl = this.#options.gatewayUrl ?? this.#options.serverUrl;
    const explicitLegacyUrl = this.#options.gatewayUrl && this.#options.serverUrl && this.#options.gatewayUrl !== this.#options.serverUrl
      ? this.#options.serverUrl
      : undefined;

    let primaryHealth: GatewayHealth | null = null;
    if (primaryRawUrl) {
      const resolvedUrl = await this.#resolveEndpointUrl(primaryRawUrl, fetchFn, timeoutMs);
      primaryHealth = resolvedUrl ? await this.#fetchHealthJson(resolvedUrl, fetchFn, timeoutMs) : null;
    }

    let legacyHealthy = false;
    if (explicitLegacyUrl) {
      const resolvedLegacy = await this.#resolveEndpointUrl(explicitLegacyUrl, fetchFn, timeoutMs);
      if (resolvedLegacy) {
        legacyHealthy = await probeServerHealth(resolvedLegacy, fetchFn, timeoutMs);
      }
    }

    // 吸收可能来自本地健康响应的个人路径进擦除列表（确保不泄露到 Webview/日志）
    if (primaryHealth) {
      for (const candidate of [
        primaryHealth.vaultRoot,
        primaryHealth.workspaceRoot,
        primaryHealth.materialsRoot,
        primaryHealth.productRoot,
      ]) {
        if (typeof candidate === 'string' && candidate.trim()) {
          this.#personalPaths.add(candidate.trim());
        }
      }
    }

    if (primaryHealth && primaryHealth.ok) {
      const hasServicesList = Array.isArray(primaryHealth.services);
      const isUniGateway =
        primaryHealth.serviceId === 'unigateway' ||
        (hasServicesList && primaryHealth.services!.some((s) => s.id === 'unigateway'));

      if (isUniGateway) {
        sess.setGatewayClassification('unigateway');
        const serviceIds = new Set((primaryHealth.services ?? []).map((s) => s.id));
        if (serviceIds.has('unidataengine')) {
          this._markEngineStatus('unidataengine', 'healthy');
        } else if (legacyHealthy && (this.#options.allowLegacyCompatFallback ?? true)) {
          this._markEngineStatus('unidataengine', 'degraded', 'gateway-data-absent-legacy-compat-healthy');
        } else {
          this._markEngineStatus('unidataengine', 'unavailable', 'unidataengine-not-registered');
        }
        if (serviceIds.has('uniflowengine')) {
          this._markEngineStatus('uniflowengine', 'healthy');
        } else {
          this._markEngineStatus('uniflowengine', 'unavailable', 'uniflowengine-not-registered');
        }
      } else {
        // 旧版单引擎 /health（无 unigateway 服务清单）
        sess.setGatewayClassification('legacy-single-engine');
        this._markEngineStatus('unidataengine', 'healthy', 'legacy-compat-server-url');
        this._markEngineStatus('uniflowengine', 'unavailable', 'legacy-single-engine-no-flow');
      }
    } else {
      if (legacyHealthy && (this.#options.allowLegacyCompatFallback ?? true)) {
        sess.setGatewayClassification('unigateway');
        this._markEngineStatus('unidataengine', 'degraded', 'gateway-unreachable-using-legacy-compat');
      } else {
        this._markEngineStatus('unidataengine', 'unavailable', 'health-probe-failed');
      }
      this._markEngineStatus('uniflowengine', 'unavailable', 'health-probe-failed');
    }

    const mode = this.getMode();
    sess.markEngineDegraded(mode === 'data-only' || mode === 'flow-only' || mode === 'offline' || mode === 'legacy-compat');
    this._notifySubscribers();

    return Object.freeze({
      mode,
      unidataengine: this.getEngineHealth('unidataengine'),
      uniflowengine: this.getEngineHealth('uniflowengine'),
    });
  }

  async #resolveEndpointUrl(rawUrl: string, fetchFn: typeof fetch, timeoutMs: number): Promise<string | null> {
    if (isAutoServerUrl(rawUrl)) {
      try {
        const resolved = await resolveActiveServer('auto', {
          ...this.#options.discovery,
          fetchFn,
          probeTimeoutMs: timeoutMs,
        });
        return resolved.url;
      } catch {
        return DEFAULT_UNIGATEWAY_SERVER_URL;
      }
    }
    try {
      return normalizeServerUrl(rawUrl).httpBase;
    } catch {
      return null;
    }
  }

  async #fetchHealthJson(baseUrl: string, fetchFn: typeof fetch, timeoutMs: number): Promise<GatewayHealth | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(`${baseUrl}/health`, {
        method: 'GET',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return null;
      const body = (await res.json()) as GatewayHealth;
      return body && typeof body === 'object' ? body : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  public async reconnect(options: { readonly reconcile?: boolean } = {}): Promise<{
    readonly mode: BridgeMode;
    readonly reconciled?: ReconcileSummary;
  }> {
    const sess = this.session;
    if (!sess.isActive) {
      throw new SessionBridgeError('SESSION_REVOKED', sess.invalidationReason || '已失效的会话不允许重连', {
        secrets: this.#secrets,
        personalPaths: this.#personalPaths,
      });
    }
    const health = await this.refreshHealth();
    let reconciled: ReconcileSummary | undefined;
    if (options.reconcile !== false && sess.getUnknownWrites().some((w) => w.state === 'unknown')) {
      reconciled = await sess.reconcileUnknownWrites();
    }
    return Object.freeze({ mode: health.mode, ...(reconciled ? { reconciled } : {}) });
  }

  /**
   * 切换工作区：立即使旧工作区会话与全部订阅失效，递增代际并建立新工作区受限会话。
   */
  public switchWorkspace(next: SwitchWorkspaceOptions): ScopedGatewaySession {
    const nextWorkspaceId = validateIdentityField(next.workspaceId, 'workspaceId');
    const prev = this.#currentSession;
    if (prev && prev.isActive) {
      prev.invalidate('switched', `工作区已切换至 ${nextWorkspaceId}`);
    }

    const nextScope: SessionScope = validateSessionScope({
      userId: prev?.scope.userId ?? this.#options.scope.userId,
      workspaceId: nextWorkspaceId,
      moduleId: next.moduleId ?? prev?.scope.moduleId ?? this.#options.scope.moduleId,
      ...(next.taskId !== undefined ? { taskId: next.taskId } : {}),
    });

    this.#options = {
      ...this.#options,
      scope: nextScope,
      ...(next.token !== undefined ? { token: next.token } : {}),
      ...(next.tokenKind !== undefined ? { tokenKind: next.tokenKind } : {}),
      ...(next.grants !== undefined ? { grants: next.grants } : {}),
      ...(next.gatewayUrl !== undefined ? { gatewayUrl: next.gatewayUrl } : {}),
      ...(next.serverUrl !== undefined ? { serverUrl: next.serverUrl } : {}),
      ...(next.operations !== undefined ? { operations: next.operations } : {}),
    };

    return this.#openScopedSession({
      scope: nextScope,
      token: next.token ?? this.#options.token,
      tokenKind: next.tokenKind ?? this.#options.tokenKind,
      grants: next.grants ?? this.#options.grants,
      gatewayUrl: next.gatewayUrl ?? this.#options.gatewayUrl,
      serverUrl: next.serverUrl ?? this.#options.serverUrl,
      operations: next.operations ?? this.#options.operations,
    });
  }

  public revoke(reason = '授权已撤销'): void {
    this.#currentSession?.revoke(reason);
  }

  public revokeGrant(operationId: string, reason = '操作授权已撤销'): boolean {
    let removed = false;
    if (Array.isArray(this.#options.grants)) {
      const next = this.#options.grants.filter((id) => id !== operationId);
      removed = next.length !== this.#options.grants.length;
      if (removed) {
        this.#options = { ...this.#options, grants: next };
      }
    } else if (this.#options.grants && Object.hasOwn(this.#options.grants, operationId)) {
      const copy = { ...(this.#options.grants as Record<string, readonly SessionPermission[]>) };
      delete copy[operationId];
      this.#options = { ...this.#options, grants: copy };
      removed = true;
    }
    if (this.#currentSession) {
      this.#currentSession.setGrants(this.#options.grants);
      this.#currentSession.cancelSubscriptionsForOperation(operationId);
    }
    if (removed) {
      this._recordLog('warn', 'grant.revoked', {
        sessionId: this.#currentSession?.sessionId,
        generation: this.#currentSession?.generation,
        operationId,
        code: 'FORBIDDEN',
        message: reason,
      });
      this._notifySubscribers();
    }
    return removed;
  }

  public logout(reason = '用户已退出登录'): void {
    this.#options = { ...this.#options, token: undefined };
    this.#currentSession?.invalidate('logged_out', reason);
    this.#secrets.clear();
  }

  public dispose(): void {
    this.#currentSession?.dispose();
    this.#listeners.clear();
  }

  public getCapabilities(): readonly OperationRouteReport[] {
    const sess = this.#currentSession;
    if (!sess) return Object.freeze([]);
    const list = Array.from(this.#operations.values(), (spec) => sess.evaluateOperationRoute(spec));
    return Object.freeze(list);
  }

  /**
   * 面向 Webview / 前端 UI 的纯安全快照：
   * 绝不包含任何令牌、请求头、私密正文或个人本地路径。
   */
  public toWebviewSnapshot(): WebviewSessionSnapshot {
    const sess = this.#currentSession;
    const capabilities = this.getCapabilities();
    const migrated = capabilities.filter((c) => c.routeStatus === 'migrated').length;
    const legacyCompat = capabilities.filter((c) => c.routeStatus === 'legacy-compat').length;
    const unavailable = capabilities.filter((c) => c.routeStatus === 'unavailable').length;
    const writableGranted = capabilities.filter((c) => c.writable).length;

    return Object.freeze({
      sessionId: sess?.sessionId ?? 'none',
      generation: sess?.generation ?? this.#generation,
      status: sess?.status ?? 'disposed',
      mode: this.getMode(),
      entry: this.#options.entry,
      scope: sess?.scope ?? validateSessionScope(this.#options.scope),
      ...(sess?.invalidationReason ? { invalidationReason: sess.invalidationReason } : {}),
      endpoints: sess?.getEndpointDiagnostic() ?? { businessRpc: null, legacyServerUrl: null },
      engines: Object.freeze({
        unidataengine: this.getEngineHealth('unidataengine'),
        uniflowengine: this.getEngineHealth('uniflowengine'),
      }),
      capabilities,
      routeSummary: Object.freeze({
        total: capabilities.length,
        migrated,
        legacyCompat,
        unavailable,
        writableGranted,
      }),
      unknownWrites: sess?.getUnknownWrites() ?? Object.freeze([]),
      updatedAt: Date.now(),
    });
  }

  public getSanitizedLogs(): readonly SanitizedLogEntry[] {
    return Object.freeze(this.#logs.map((entry) => Object.freeze({ ...entry })));
  }

  public exportDiagnostics(): {
    readonly snapshot: WebviewSessionSnapshot;
    readonly logs: readonly SanitizedLogEntry[];
  } {
    return Object.freeze({
      snapshot: this.toWebviewSnapshot(),
      logs: this.getSanitizedLogs(),
    });
  }

  public onStateChange(listener: BridgeStateListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  // ---------- 内部状态更新（供 ScopedGatewaySession 协调） ----------

  public _markEngineStatus(engine: DualEngineId, status: EngineStatus, reason?: string): void {
    const prev = this.#engineStates[engine];
    const now = Date.now();
    const available = status === 'healthy' || status === 'degraded';
    this.#engineStates[engine] = Object.freeze({
      engine,
      status,
      available,
      lastCheckedAt: now,
      lastHealthyAt: status === 'healthy' ? now : prev.lastHealthyAt,
      consecutiveFailures: status === 'unavailable' ? prev.consecutiveFailures + 1 : 0,
      ...(reason ? { reason: sanitizeSessionText(reason, this.#secrets, this.#personalPaths) } : {}),
    });
  }

  public _recordLog(
    level: 'info' | 'warn' | 'error',
    event: string,
    fields: {
      readonly sessionId?: string;
      readonly generation?: number;
      readonly engine?: EngineId;
      readonly operationId?: string;
      readonly code?: string;
      readonly message: string;
    },
  ): void {
    const maxLogs = this.#options.maxLogEntries ?? 256;
    if (this.#logs.length >= maxLogs) {
      this.#logs.shift();
    }
    this.#logs.push({
      ts: Date.now(),
      level,
      event,
      ...(fields.sessionId ? { sessionId: fields.sessionId } : {}),
      ...(fields.generation !== undefined ? { generation: fields.generation } : {}),
      ...(fields.engine ? { engine: fields.engine } : {}),
      ...(fields.operationId ? { operationId: fields.operationId } : {}),
      ...(fields.code ? { code: fields.code } : {}),
      message: sanitizeSessionText(fields.message, this.#secrets, this.#personalPaths),
    });
  }

  public _notifySubscribers(): void {
    if (this.#listeners.size === 0) return;
    const snap = this.toWebviewSnapshot();
    for (const listener of Array.from(this.#listeners)) {
      try {
        listener(snap);
      } catch {
        // 单个观察者异常不影响其他观察者
      }
    }
  }
}

export function createGatewaySessionBridge(options: SessionBridgeOptions): GatewaySessionBridge {
  return new GatewaySessionBridge(options);
}
