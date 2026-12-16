import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import {
  GatewayClientError,
  GatewayRemoteClient,
  type PtcExecuteInput,
  type PtcHealthResult,
  type PtcLanguage,
} from '@uni/gateway-client';

/**
 * UniEngine Gateway 远端代理适配器（VSCode IDE Companion 薄客户端）
 *
 * - uniagents_dispatch / uniagents_status：代理至 UniEngine Server `agents.*` 命名空间；
 *   pointer 契约保持 `unisess://agent_task/<taskId>`。
 * - unimcp_ptc_execute / unimcp_ptc_health：严格代理至 UniEngine Server `ptc.*` 命名空间，
 *   不再在 VSCode 扩展宿主进程内本地裸跑 shell/python/node。
 * - 独立外部 Agent 接入完整工作台能力请使用纯协议包 `@uni/uni-mcp`。
 */

export type WorkerType = 'coding' | 'research' | 'design' | 'verification';

export type PtcRequestLanguage = PtcLanguage | 'typescript';

export interface PtcGatewayLike {
  ptc: Pick<GatewayRemoteClient['ptc'], 'execute' | 'health'>;
  currentServerUrl?: string;
}

export interface PtcProxyExecuteRequest {
  language: PtcRequestLanguage;
  code: string;
  stateful?: boolean;
  batch?: boolean;
  blocking?: boolean;
  sessionId?: string;
  timeoutMs?: number;
}

export interface PtcProxyExecuteResponse {
  ok: boolean;
  proxiedTo: 'uniengine-gateway';
  serverUrl?: string;
  language: PtcLanguage;
  output: string;
  /** 兼容旧调用方的 stdout 别名（等价 output） */
  stdout: string;
  /** 兼容旧调用方的 stderr 别名（当失败或存在 error 时透出） */
  stderr: string;
  error?: string;
  code?: string;
  unreachable?: boolean;
  hint?: string;
  sessionId?: string;
  sessionPointer?: string;
  durationMs: number;
}

export interface PtcProxyHealthResponse {
  ok: boolean;
  proxiedTo: 'uniengine-gateway';
  serverUrl?: string;
  runtimes?: PtcHealthResult['runtimes'];
  activeSessionIds?: string[];
  defaultTimeoutMs?: number;
  maxTimeoutMs?: number;
  unreachable?: boolean;
  code?: string;
  error?: string;
  hint?: string;
}

export const UNIENGINE_START_HINT =
  '请先执行 `uni server start` 启动 UniEngine Server（或检查 VSCode 设置 `unimcp.serverUrl` / `unimap.serverUrl`）；外部独立 Agent 接入完整工作台能力请使用 `@uni/uni-mcp`。';

const WORKER_TYPE_NAMES: Record<WorkerType, string> = {
  coding: 'CodingWorker',
  research: 'ResearchWorker',
  design: 'DesignWorker',
  verification: 'VerificationWorker',
};

export interface RemoteTaskRecord {
  id: string;
  pointer: string;
  request: { worker: WorkerType; objective: string; blocking?: boolean };
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  summary: string;
  outputPointers: string[];
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  error?: string;
}

const CLIENT_ID = `vscode-unimcp-${crypto.randomUUID().slice(0, 8)}`;

let client: GatewayRemoteClient | null = null;

export function resolveConfiguredServerUrl(): string {
  const own = vscode.workspace.getConfiguration('unimcp').get<string>('serverUrl');
  const trimmed = (own ?? '').trim();
  if (trimmed) return trimmed;
  const shared = vscode.workspace.getConfiguration('unimap').get<string>('serverUrl');
  return (shared ?? '').trim() || 'auto';
}

export function gatewayClient(): GatewayRemoteClient {
  if (!client) {
    client = new GatewayRemoteClient({ serverUrl: resolveConfiguredServerUrl(), client: CLIENT_ID });
  }
  return client;
}

export function setGatewayClient(customClient: GatewayRemoteClient | null): void {
  if (client && client !== customClient) {
    client.dispose();
  }
  client = customClient;
}

export function resetGatewayClient(): GatewayRemoteClient {
  client?.dispose();
  client = null;
  return gatewayClient();
}

export function normalizePtcLanguage(language?: string): PtcLanguage {
  const normalized = (language ?? '').trim().toLowerCase();
  if (!normalized) return 'bash';
  if (normalized === 'typescript') return 'node';
  return normalized as PtcLanguage;
}

function isGatewayOfflineError(err: unknown): boolean {
  if (err instanceof GatewayClientError) {
    return err.code === 'NETWORK_ERROR' || err.code === 'TIMEOUT';
  }
  if (err && typeof err === 'object' && 'code' in err) {
    const code = String((err as { code?: unknown }).code ?? '');
    if (
      code === 'NETWORK_ERROR' ||
      code === 'TIMEOUT' ||
      code === 'ECONNREFUSED' ||
      code === 'ECONNRESET' ||
      code === 'ENOTFOUND' ||
      code === 'ETIMEDOUT'
    ) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|fetch failed|无法连接|network error|socket hang up/i.test(msg);
}

function buildOfflineGuidance(method: string, serverUrl: string | undefined, reason: string): string {
  const target = serverUrl ? ` (${serverUrl})` : '';
  return `UniEngine Server 不可达${target}，无法代理 ${method}：${reason}。PTC 执行已收口至 UniEngine Gateway，不再在 VSCode 扩展宿主进程本地裸跑。${UNIENGINE_START_HINT}`;
}

export async function dispatchPtcExecute(
  request: PtcProxyExecuteRequest,
  customClient?: PtcGatewayLike
): Promise<PtcProxyExecuteResponse> {
  const gw = customClient ?? gatewayClient();
  const language = normalizePtcLanguage(request.language);
  const startedAt = Date.now();
  const payload: PtcExecuteInput = {
    language,
    code: request.code,
    ...(request.stateful !== undefined ? { stateful: request.stateful } : {}),
    ...(request.batch !== undefined ? { batch: request.batch } : {}),
    ...(request.blocking !== undefined ? { blocking: request.blocking } : {}),
    ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
    ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
  };

  try {
    const res = await gw.ptc.execute(payload);
    return {
      ok: res.ok,
      proxiedTo: 'uniengine-gateway',
      serverUrl: gw.currentServerUrl,
      language,
      output: res.output,
      stdout: res.output,
      stderr: res.error ?? '',
      error: res.error,
      sessionId: res.sessionId,
      sessionPointer: res.sessionId ? `unisess://repl/${res.sessionId}` : undefined,
      durationMs: res.durationMs,
    };
  } catch (err) {
    const serverUrl = gw.currentServerUrl;
    const offline = isGatewayOfflineError(err);
    const reason = err instanceof Error ? err.message : String(err);
    const code = err instanceof GatewayClientError
      ? err.code
      : (offline ? 'NETWORK_ERROR' : 'INTERNAL');
    const errorMsg = offline
      ? buildOfflineGuidance('ptc.execute', serverUrl, reason)
      : reason;
    return {
      ok: false,
      proxiedTo: 'uniengine-gateway',
      serverUrl,
      language,
      output: '',
      stdout: '',
      stderr: errorMsg,
      error: errorMsg,
      code,
      unreachable: offline,
      hint: offline ? UNIENGINE_START_HINT : undefined,
      durationMs: Date.now() - startedAt,
    };
  }
}

export async function queryPtcHealth(
  customClient?: PtcGatewayLike
): Promise<PtcProxyHealthResponse> {
  const gw = customClient ?? gatewayClient();
  try {
    const res = await gw.ptc.health();
    return {
      ok: res.ok,
      proxiedTo: 'uniengine-gateway',
      serverUrl: gw.currentServerUrl,
      runtimes: res.runtimes,
      activeSessionIds: res.activeSessionIds,
      defaultTimeoutMs: res.defaultTimeoutMs,
      maxTimeoutMs: res.maxTimeoutMs,
    };
  } catch (err) {
    const serverUrl = gw.currentServerUrl;
    const offline = isGatewayOfflineError(err);
    const reason = err instanceof Error ? err.message : String(err);
    const code = err instanceof GatewayClientError
      ? err.code
      : (offline ? 'NETWORK_ERROR' : 'INTERNAL');
    const errorMsg = offline
      ? buildOfflineGuidance('ptc.health', serverUrl, reason)
      : reason;
    return {
      ok: false,
      proxiedTo: 'uniengine-gateway',
      serverUrl,
      unreachable: offline,
      code,
      error: errorMsg,
      hint: offline ? UNIENGINE_START_HINT : undefined,
    };
  }
}

export class RemoteAgentCoordinator {
  private readonly tasks = new Map<string, RemoteTaskRecord>();

  public async dispatch(request: {
    worker: WorkerType;
    objective: string;
    contextPointers?: string[];
    blocking?: boolean;
  }): Promise<RemoteTaskRecord> {
    const worker: WorkerType = WORKER_TYPE_NAMES[request.worker] ? request.worker : 'coding';
    const typeName = WORKER_TYPE_NAMES[worker];
    try {
      const res = await gatewayClient().agents.dispatch({
        typeName,
        objective: request.objective || undefined,
        prompt: request.contextPointers?.length ? JSON.stringify(request.contextPointers) : undefined,
      });
      const record: RemoteTaskRecord = {
        id: res.taskId,
        pointer: `unisess://agent_task/${res.taskId}`,
        request: { worker, objective: request.objective, blocking: request.blocking },
        status: res.status === 'BUSY' ? 'RUNNING' : (res.status as RemoteTaskRecord['status']),
        summary: `已代理至 UniEngine Server：${res.displayName}（${res.agentId}）`,
        outputPointers: [`uniengine://agents/${res.agentId}`],
        createdAt: Date.now(),
        startedAt: Date.now(),
      };
      this.tasks.set(record.id, record);
      return record;
    } catch (err) {
      const failed: RemoteTaskRecord = {
        id: `task_err_${Date.now().toString(36)}`,
        pointer: `unisess://agent_task/err_${Date.now().toString(36)}`,
        request: { worker, objective: request.objective, blocking: request.blocking },
        status: 'FAILED',
        summary: 'UniEngine Server 不可达',
        outputPointers: [],
        createdAt: Date.now(),
        error: err instanceof Error ? err.message : String(err),
      };
      return failed;
    }
  }

  public getTaskStatus(taskPointer: string): RemoteTaskRecord | null {
    const id = taskPointer.replace(/^unisess:\/\/agent_task\//, '');
    const record = this.tasks.get(id);
    if (!record) return null
    // 拉取实时状态合并（非阻塞尽力而为）
    void gatewayClient().agents.getStatus({ agentId: id.replace(/^task_/, '') }).then(status => {
      if (status.exists && record.status === 'RUNNING') {
        if (status.status === 'TERMINATED') {
          record.status = 'COMPLETED'
          record.endedAt = Date.now()
        }
      }
    }).catch(() => { /* 离线时保留本地快照 */ })
    return record;
  }
}
