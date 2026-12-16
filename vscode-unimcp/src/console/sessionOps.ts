import * as vscode from 'vscode';
import {
  RpcMonitor,
  callGatewayRpc,
  fetchGatewayHealth,
  type GatewayHealthSnapshot,
  type GatewayRpcCallResult,
} from './rpcMonitor';
import type { CliRunRecord, CliRunner } from './cliRunner';

export interface NetworkProtocolEntry {
  id: string;
  name: string;
  endpoint: string;
  protocol: string;
  payloadOrEvents: string;
  example: string;
}

export interface AssetFileProtocolEntry {
  ext: string;
  ownerPlugin: string;
  location: string;
  purpose: string;
}

export interface ProtocolLiveSummary {
  online: boolean;
  httpRpcUrl: string;
  wsUrl: string;
  healthUrl: string;
  mcpIpcEndpoint: string;
  activeVault: string;
  methodsCount: number;
  serverVersion: string;
  source: 'live' | 'fallback';
}

export interface ProtocolReferencePayload {
  summary: ProtocolLiveSummary;
  networkProtocols: NetworkProtocolEntry[];
  assetFileProtocols: AssetFileProtocolEntry[];
}

export interface SavedOpenPage {
  id?: string;
  title?: string;
  command: string;
  args?: unknown[];
  plugin?: string;
}

export interface OpenPageDescriptor {
  id: string;
  title: string;
  command: string;
  args?: unknown[];
  plugin?: string;
}

export interface SessionSnapshot {
  pendingRestore: boolean;
  pages: SavedOpenPage[];
  savedAt?: number;
  reason?: string;
}

export interface RestorePagesResult {
  restoredCount: number;
  skipped: boolean;
  errors?: string[];
}

export interface SafeRestartResult {
  ok: boolean;
  prepared: boolean;
  restarted: boolean;
  healthReady: boolean;
  restoredCount: number;
  skipped: boolean;
  cliRecord?: CliRunRecord;
  error?: string;
}

export interface SessionOpsDeps {
  callRpc?: (
    ns: string,
    method: string,
    paramsJson?: string,
    options?: { timeoutMs?: number }
  ) => Promise<GatewayRpcCallResult>;
  fetchHealth?: (options?: { timeoutMs?: number }) => Promise<GatewayHealthSnapshot>;
  executeCommand?: (command: string, ...rest: unknown[]) => PromiseLike<unknown> | unknown;
  sleep?: (ms: number) => Promise<void>;
  nowFn?: () => number;
  healthTimeoutMs?: number;
  healthPollIntervalMs?: number;
}

export const PROTOCOL_REFERENCE_DATA: {
  readonly networkProtocols: readonly NetworkProtocolEntry[];
  readonly assetFileProtocols: readonly AssetFileProtocolEntry[];
} = {
  networkProtocols: [
    {
      id: 'http-rpc',
      name: 'HTTP JSON-RPC',
      endpoint: 'POST /rpc',
      protocol: 'HTTP/1.1 JSON-RPC',
      payloadOrEvents:
        'Req: { id, ns, method, params, client } | Res: { id, ok, result | error, durationMs }',
      example:
        'curl -sS -X POST http://127.0.0.1:47290/rpc -H "Content-Type: application/json" -d \'{"id":"cli-1","ns":"server","method":"info","params":{},"client":"curl"}\'',
    },
    {
      id: 'ws-events',
      name: 'WebSocket Event Stream',
      endpoint: 'ws://127.0.0.1:47290/ws',
      protocol: 'WebSocket (JSON frames)',
      payloadOrEvents:
        'hello, rpc, manager.updated, design.updated, lab.updated, search.event, vault-switched, system.shutdown-prepare',
      example: 'wscat -c ws://127.0.0.1:47290/ws',
    },
    {
      id: 'health-probe',
      name: 'Health Probe',
      endpoint: 'GET /health',
      protocol: 'HTTP/1.1 JSON',
      payloadOrEvents: 'service status (ok/service/version), active vault roots, registered RPC method count',
      example: 'curl -sS http://127.0.0.1:47290/health',
    },
    {
      id: 'instance-discovery',
      name: 'Instance Discovery Priority',
      endpoint: 'UNI_SERVER_URL -> ~/.union/active-server.json -> http://127.0.0.1:47290',
      protocol: 'Env / Self-Healing Meta File',
      payloadOrEvents:
        '1. UNI_SERVER_URL env  2. ~/.union/active-server.json (self-healing)  3. http://127.0.0.1:47290 fallback',
      example: 'cat ~/.union/active-server.json',
    },
    {
      id: 'mcp-ipc',
      name: 'Local MCP IPC Bridge',
      endpoint: '127.0.0.1:47291',
      protocol: 'JSON-RPC 2.0 over Local TCP Socket',
      payloadOrEvents: 'External MCP Agent bridge (tools/list, tools/call, companion context, diagnostics)',
      example: 'node bin/unimcp-mcp-server.js',
    },
  ],
  assetFileProtocols: [
    {
      ext: '.um',
      ownerPlugin: 'UniMap',
      location: 'Vault / 知识导图目录',
      purpose: 'UniMap 知识导图主文档（节点、连线、布局与引用关系）',
    },
    {
      ext: '.umt',
      ownerPlugin: 'UniMap',
      location: 'Vault / .union 或导图配置目录',
      purpose: 'UniMap 节点类型配置（自定义节点字段、样式与语义模板）',
    },
    {
      ext: '.ud',
      ownerPlugin: 'UniDit',
      location: 'Vault / 文档与标注目录',
      purpose: 'UniDit 标准类型定义与结构化条目档案',
    },
    {
      ext: '.udc',
      ownerPlugin: 'UniDit',
      location: 'Vault / 文档与标注目录',
      purpose: 'UniDit 聚类配置与主题分组视图',
    },
    {
      ext: '.umpp',
      ownerPlugin: 'UniManager',
      location: 'Vault / 项目管理目录',
      purpose: 'UniManager 项目档案（阶段计划、任务流与状态快照）',
    },
    {
      ext: '.usv',
      ownerPlugin: 'UniStorage',
      location: 'Vault / 数据视图目录',
      purpose: 'UniStorage 逻辑视图定义（过滤、排序与展示投影）',
    },
    {
      ext: '.ustd',
      ownerPlugin: 'UniStorage',
      location: 'Vault / 表数据库目录',
      purpose: 'UniStorage 表数据库（结构化行列数据集与元数据）',
    },
    {
      ext: '.usgd',
      ownerPlugin: 'UniStorage',
      location: 'Vault / 图数据库目录',
      purpose: 'UniStorage 图数据库（实体节点与关系边持久化存储）',
    },
    {
      ext: '.uswl',
      ownerPlugin: 'UniSearch',
      location: 'Vault / 检索与剪藏目录',
      purpose: 'UniSearch 网址集合与外部信源清单',
    },
    {
      ext: '.uat',
      ownerPlugin: 'UniAnki',
      location: 'Vault / 记忆卡片目录',
      purpose: 'UniAnki 卡片模板定义（正反面结构与渲染规则）',
    },
    {
      ext: '.uap',
      ownerPlugin: 'UniAnki',
      location: 'Vault / 记忆卡片目录',
      purpose: 'UniAnki 复习预设（间隔重复参数与调度配置）',
    },
  ],
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildWsUrlFromHttp(httpBase: string): string {
  const clean = httpBase.replace(/\/+$/, '');
  if (clean.startsWith('https://')) {
    return `wss://${clean.slice('https://'.length)}/ws`;
  }
  if (clean.startsWith('http://')) {
    return `ws://${clean.slice('http://'.length)}/ws`;
  }
  return 'ws://127.0.0.1:47290/ws';
}

function cloneDefaultNetworkProtocols(httpBase: string, wsUrl: string, mcpIpcEndpoint: string): NetworkProtocolEntry[] {
  const cleanBase = httpBase.replace(/\/+$/, '');
  return PROTOCOL_REFERENCE_DATA.networkProtocols.map((entry) => {
    if (entry.id === 'http-rpc') {
      return {
        ...entry,
        example: `curl -sS -X POST ${cleanBase}/rpc -H "Content-Type: application/json" -d '{"id":"cli-1","ns":"server","method":"info","params":{},"client":"curl"}'`,
      };
    }
    if (entry.id === 'ws-events') {
      return {
        ...entry,
        endpoint: wsUrl,
        example: `wscat -c ${wsUrl}`,
      };
    }
    if (entry.id === 'health-probe') {
      return {
        ...entry,
        example: `curl -sS ${cleanBase}/health`,
      };
    }
    if (entry.id === 'mcp-ipc') {
      return {
        ...entry,
        endpoint: mcpIpcEndpoint,
      };
    }
    return { ...entry };
  });
}

export async function fetchProtocolReference(options?: {
  ipcPort?: number;
  health?: GatewayHealthSnapshot;
  deps?: Pick<SessionOpsDeps, 'callRpc' | 'fetchHealth'>;
}): Promise<ProtocolReferencePayload> {
  const doRpc = options?.deps?.callRpc ?? callGatewayRpc;
  const doHealth = options?.deps?.fetchHealth ?? fetchGatewayHealth;
  const ipcPort = options?.ipcPort && options.ipcPort > 0 ? options.ipcPort : 47291;
  const mcpIpcEndpoint = `127.0.0.1:${ipcPort}`;

  let health = options?.health;
  if (!health) {
    try {
      health = await doHealth({ timeoutMs: 2500 });
    } catch {
      health = undefined;
    }
  }

  let httpBase = health?.serverUrl || 'http://127.0.0.1:47290';
  let wsUrl = buildWsUrlFromHttp(httpBase);
  let activeVault = health?.vaultName || health?.vaultRoot || '-';
  let methodsCount = health?.online ? health.methodsCount || 0 : 0;
  let serverVersion = health?.version || '-';
  let online = Boolean(health?.online);
  let source: 'live' | 'fallback' = 'fallback';

  let assetFileProtocols: AssetFileProtocolEntry[] = PROTOCOL_REFERENCE_DATA.assetFileProtocols.map((item) => ({
    ...item,
  }));
  let liveNetworkProtocols: NetworkProtocolEntry[] | undefined;

  try {
    const rpcRes = await doRpc('system', 'protocolInfo', '{}', { timeoutMs: 2500 });
    if (rpcRes.ok && rpcRes.result && typeof rpcRes.result === 'object') {
      const info = rpcRes.result as Record<string, unknown>;
      source = 'live';
      online = true;
      if (typeof info.httpBase === 'string' && info.httpBase.trim()) {
        httpBase = info.httpBase.trim().replace(/\/+$/, '');
      } else if (typeof info.serverUrl === 'string' && info.serverUrl.trim()) {
        httpBase = info.serverUrl.trim().replace(/\/+$/, '');
      }
      if (typeof info.wsUrl === 'string' && info.wsUrl.trim()) {
        wsUrl = info.wsUrl.trim();
      } else {
        wsUrl = buildWsUrlFromHttp(httpBase);
      }
      if (typeof info.activeVault === 'string' && info.activeVault.trim()) {
        activeVault = info.activeVault.trim();
      } else if (typeof info.vaultRoot === 'string' && info.vaultRoot.trim()) {
        activeVault = info.vaultRoot.trim();
      }
      if (typeof info.methodsCount === 'number' && Number.isFinite(info.methodsCount)) {
        methodsCount = info.methodsCount;
      }
      if (typeof info.version === 'string' && info.version.trim()) {
        serverVersion = info.version.trim();
      }
      if (Array.isArray(info.networkProtocols) && info.networkProtocols.length > 0) {
        const parsed = info.networkProtocols
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item, idx) => ({
            id: typeof item.id === 'string' ? item.id : `live-${idx}`,
            name: typeof item.name === 'string' ? item.name : 'Protocol',
            endpoint: typeof item.endpoint === 'string' ? item.endpoint : '-',
            protocol: typeof item.protocol === 'string' ? item.protocol : '-',
            payloadOrEvents: typeof item.payloadOrEvents === 'string' ? item.payloadOrEvents : '-',
            example: typeof item.example === 'string' ? item.example : '',
          }));
        if (parsed.length > 0) {
          liveNetworkProtocols = parsed;
        }
      }
      if (Array.isArray(info.assetFileProtocols) && info.assetFileProtocols.length > 0) {
        const parsed = info.assetFileProtocols
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            ext: typeof item.ext === 'string' ? item.ext : '',
            ownerPlugin: typeof item.ownerPlugin === 'string' ? item.ownerPlugin : '-',
            location: typeof item.location === 'string' ? item.location : '-',
            purpose: typeof item.purpose === 'string' ? item.purpose : '-',
          }))
          .filter((item) => item.ext.length > 0);
        if (parsed.length > 0) {
          assetFileProtocols = parsed;
        }
      }
    }
  } catch {
    // Graceful fallback when daemon is offline or does not expose system.protocolInfo yet
  }

  const cleanBase = httpBase.replace(/\/+$/, '');
  const networkProtocols = liveNetworkProtocols ?? cloneDefaultNetworkProtocols(cleanBase, wsUrl, mcpIpcEndpoint);

  return {
    summary: {
      online,
      httpRpcUrl: `${cleanBase}/rpc`,
      wsUrl,
      healthUrl: `${cleanBase}/health`,
      mcpIpcEndpoint,
      activeVault,
      methodsCount,
      serverVersion,
      source,
    },
    networkProtocols,
    assetFileProtocols,
  };
}

export async function registerOpenPage(
  page: OpenPageDescriptor,
  deps?: Pick<SessionOpsDeps, 'callRpc'>
): Promise<boolean> {
  const doRpc = deps?.callRpc ?? callGatewayRpc;
  try {
    const res = await doRpc('system', 'registerPage', JSON.stringify(page), { timeoutMs: 2500 });
    return res.ok;
  } catch {
    return false;
  }
}

export async function unregisterOpenPage(
  pageId: string,
  deps?: Pick<SessionOpsDeps, 'callRpc'>
): Promise<boolean> {
  const doRpc = deps?.callRpc ?? callGatewayRpc;
  try {
    const res = await doRpc('system', 'unregisterPage', JSON.stringify({ id: pageId }), { timeoutMs: 2500 });
    return res.ok;
  } catch {
    return false;
  }
}

function extractSessionSnapshot(raw: unknown): SessionSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const candidate =
    obj.snapshot && typeof obj.snapshot === 'object' ? (obj.snapshot as Record<string, unknown>) : obj;
  if (typeof candidate.pendingRestore !== 'boolean') return null;
  const pages = Array.isArray(candidate.pages) ? (candidate.pages as SavedOpenPage[]) : [];
  return {
    pendingRestore: candidate.pendingRestore,
    pages,
    savedAt: typeof candidate.savedAt === 'number' ? candidate.savedAt : undefined,
    reason: typeof candidate.reason === 'string' ? candidate.reason : undefined,
  };
}

export class SessionRestoreCoordinator {
  private readonly callRpc: NonNullable<SessionOpsDeps['callRpc']>;
  private readonly fetchHealth: NonNullable<SessionOpsDeps['fetchHealth']>;
  private readonly executeCommand: NonNullable<SessionOpsDeps['executeCommand']>;
  private readonly sleep: NonNullable<SessionOpsDeps['sleep']>;
  private readonly nowFn: NonNullable<SessionOpsDeps['nowFn']>;
  private readonly healthTimeoutMs: number;
  private readonly healthPollIntervalMs: number;

  private restarting = false;
  private restoring = false;

  constructor(deps?: SessionOpsDeps) {
    this.callRpc = deps?.callRpc ?? callGatewayRpc;
    this.fetchHealth = deps?.fetchHealth ?? fetchGatewayHealth;
    this.executeCommand =
      deps?.executeCommand ?? ((cmd, ...args) => vscode.commands.executeCommand(cmd, ...args));
    this.sleep = deps?.sleep ?? defaultSleep;
    this.nowFn = deps?.nowFn ?? (() => Date.now());
    this.healthTimeoutMs = deps?.healthTimeoutMs ?? 10_000;
    this.healthPollIntervalMs = deps?.healthPollIntervalMs ?? 400;
  }

  public isRestarting(): boolean {
    return this.restarting;
  }

  public async safeSaveAndRestart(
    cliRunner: Pick<CliRunner, 'runPreset'>,
    monitor?: Pick<RpcMonitor, 'reconnect'>
  ): Promise<SafeRestartResult> {
    if (this.restarting) {
      return {
        ok: false,
        prepared: false,
        restarted: false,
        healthReady: false,
        restoredCount: 0,
        skipped: true,
        error: '安全保存并重启正在进行中',
      };
    }

    this.restarting = true;
    let prepared = false;
    let restarted = false;
    let healthReady = false;
    let cliRecord: CliRunRecord | undefined;

    try {
      // 1. Best-effort prepareShutdown to flush .umpp/.ustd/.usgd/SQLite WAL and snapshot open pages
      try {
        const prepRes = await this.callRpc(
          'system',
          'prepareShutdown',
          JSON.stringify({ reason: 'uniconsole.safeRestart' }),
          { timeoutMs: 4000 }
        );
        prepared = prepRes.ok;
      } catch {
        prepared = false;
      }

      // 2. Run `ue restart` via CliRunner
      try {
        cliRecord = await cliRunner.runPreset('lifecycle.restart');
        restarted = Boolean(cliRecord.ok);
      } catch (err) {
        return {
          ok: false,
          prepared,
          restarted: false,
          healthReady: false,
          restoredCount: 0,
          skipped: true,
          error: err instanceof Error ? err.message : String(err),
        };
      }

      // 3. Poll GET /health until ok: true (up to healthTimeoutMs, default 10s)
      const deadline = this.nowFn() + this.healthTimeoutMs;
      while (this.nowFn() <= deadline) {
        try {
          const health = await this.fetchHealth({ timeoutMs: 2000 });
          if (health.ok && health.online) {
            healthReady = true;
            break;
          }
        } catch {
          // keep polling until deadline
        }
        if (this.nowFn() >= deadline) {
          break;
        }
        await this.sleep(this.healthPollIntervalMs);
      }

      if (monitor) {
        try {
          monitor.reconnect();
        } catch {
          // ignore monitor reconnect errors
        }
      }

      // 4. Restore saved open pages if health is ready
      let restoreResult: RestorePagesResult = { restoredCount: 0, skipped: true };
      if (healthReady) {
        restoreResult = await this.restorePendingPages();
      }

      return {
        ok: restarted && healthReady,
        prepared,
        restarted,
        healthReady,
        restoredCount: restoreResult.restoredCount,
        skipped: restoreResult.skipped,
        cliRecord,
        error: !restarted
          ? (cliRecord?.stderr || `ue restart exited with code ${cliRecord?.exitCode ?? '-'}`)
          : !healthReady
            ? '重启后健康检查超时（10s）'
            : undefined,
      };
    } finally {
      this.restarting = false;
    }
  }

  public async restorePendingPages(): Promise<RestorePagesResult> {
    if (this.restoring) {
      return { restoredCount: 0, skipped: true };
    }

    this.restoring = true;
    try {
      let snapRes: GatewayRpcCallResult;
      try {
        snapRes = await this.callRpc('system', 'getSessionSnapshot', '{}', { timeoutMs: 3000 });
      } catch {
        return { restoredCount: 0, skipped: true };
      }

      if (!snapRes.ok) {
        return { restoredCount: 0, skipped: true };
      }

      const snapshot = extractSessionSnapshot(snapRes.result);
      if (!snapshot || !snapshot.pendingRestore || !Array.isArray(snapshot.pages) || snapshot.pages.length === 0) {
        return { restoredCount: 0, skipped: true };
      }

      // Acknowledge FIRST to prevent any restore loop even if a command throws or reloads.
      try {
        await this.callRpc('system', 'ackSessionRestore', '{}', { timeoutMs: 3000 });
      } catch {
        // Best-effort ack; continue restoring
      }

      let restoredCount = 0;
      const errors: string[] = [];

      for (const page of snapshot.pages) {
        if (!page || typeof page.command !== 'string' || !page.command.trim()) {
          continue;
        }
        const args = Array.isArray(page.args) ? page.args : [];
        try {
          await this.executeCommand(page.command.trim(), ...args);
          restoredCount += 1;
        } catch (err) {
          errors.push(`${page.command}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      return {
        restoredCount,
        skipped: false,
        ...(errors.length > 0 ? { errors } : {}),
      };
    } finally {
      this.restoring = false;
    }
  }

  /**
   * Observe RpcMonitor WS events & connection state: when `system.shutdown-prepare`
   * is observed and the WS subsequently disconnects and reconnects, automatically
   * trigger `restorePendingPages()`.
   */
  public attachToMonitor(monitor: Pick<RpcMonitor, 'onEvent' | 'onStats'>): vscode.Disposable {
    let sawShutdownPrepare = false;
    let sawDisconnectAfterShutdown = false;

    const unsubEvent = monitor.onEvent((ev) => {
      const isShutdownPrepare =
        ev.type === 'system.shutdown-prepare' ||
        (ev.ns === 'system' && ev.method === 'shutdown-prepare');
      if (isShutdownPrepare) {
        sawShutdownPrepare = true;
        sawDisconnectAfterShutdown = false;
      }
    });

    const unsubStats = monitor.onStats((stats) => {
      if (!sawShutdownPrepare) return;
      if (!stats.connected) {
        sawDisconnectAfterShutdown = true;
        return;
      }
      if (stats.connected && sawDisconnectAfterShutdown) {
        sawShutdownPrepare = false;
        sawDisconnectAfterShutdown = false;
        if (!this.restarting) {
          void this.restorePendingPages();
        }
      }
    });

    return {
      dispose: () => {
        unsubEvent();
        unsubStats();
      },
    };
  }
}
