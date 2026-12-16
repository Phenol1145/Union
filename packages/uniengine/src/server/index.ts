/**
 * @deprecated 仅保留用于历史兼容与存量测试（`test/server.test.ts`）。
 * Union Engine 唯一主线网络服务为 `gateway/server.ts`（`startGatewayServer` / `startUniEngineServer`），
 * 提供统一 `/rpc`、`/health`、`/ws` 广播、鉴权及全量薄客户端命名空间；请勿在新代码中引入本模块。
 *
 * UniEngine - Server Sub-Engine（轻量级独立 Server 运行时，已废弃）
 *
 * 基于 Node 原生 `http` 模块的零第三方依赖 HTTP 服务：
 * - 全跨域 CORS 支持（任意 Origin / 预检直通）
 * - `/rpc`：标准 JSON-RPC 2.0 入口，请求体 `{ id, method: 'ns.method', params }`
 *   交由进程级共享网关（UniGateway.shared() / getOrCreateSharedGateway()）分发处理
 * - `/health`：健康检查 `{ ok: true, timestamp, status: 'UP' }`
 * - `startServer(options)` / `stopServer()` 生命周期管理
 */
import * as http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { getOrCreateSharedGateway } from '../gateway/index.js';
import type { GatewayErrorBody, GatewayErrorCode, UniGateway } from '../gateway/index.js';

// ---------- 契约 ----------

export interface ServerOptions {
  /** 监听端口（0 表示随机临时端口，默认 8787） */
  port?: number;
  /** 监听地址（默认 '127.0.0.1'） */
  host?: string;
  /** 显式指定网关实例；缺省时使用进程级共享网关单例（惰性创建默认网关） */
  gateway?: UniGateway;
  /** 工作区根目录（用于惰性初始化共享网关） */
  workspaceRoot?: string;
  /** 原料库根目录（用于惰性初始化共享网关） */
  materialsRoot?: string;
  /** 产物根目录（用于惰性初始化共享网关） */
  productRoot?: string;
  /** CORS `Access-Control-Allow-Origin`（默认 '*'，全跨域） */
  corsOrigin?: string;
  /** 请求体大小上限（字节，默认 16MB） */
  maxBodyBytes?: number;
}

export interface RunningServer {
  /** 原生 http.Server 实例 */
  server: http.Server;
  /** 实际监听地址 */
  host: string;
  /** 实际监听端口（port=0 时为内核分配的随机端口） */
  port: number;
  /** 服务根地址，如 `http://127.0.0.1:39393` */
  url: string;
  /** 本次服务所绑定的网关实例 */
  gateway: UniGateway;
  /** 停止服务（等价全局 stopServer，幂等） */
  stop(): Promise<void>;
}

// ---------- JSON-RPC 2.0 错误码映射 ----------

const JSONRPC_PARSE_ERROR = -32700;
const JSONRPC_INVALID_REQUEST = -32600;
const JSONRPC_METHOD_NOT_FOUND = -32601;
const JSONRPC_INVALID_PARAMS = -32602;
const JSONRPC_INTERNAL_ERROR = -32603;

const gatewayCodeToJsonRpc: Record<GatewayErrorCode, number> = {
  INVALID_PARAMS: JSONRPC_INVALID_PARAMS,
  METHOD_NOT_FOUND: JSONRPC_METHOD_NOT_FOUND,
  INTERNAL: JSONRPC_INTERNAL_ERROR,
  UNAUTHORIZED: -32001,
  FORBIDDEN: -32002,
  NOT_FOUND: -32003,
  CONFLICT: -32004,
  TIMEOUT: -32005,
};

interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

// ---------- HTTP 辅助 ----------

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(reqExpectsNoBody(res) ? undefined : payload);
}

/** HEAD 请求不写响应体（Node 侧自动丢弃，这里显式防御） */
function reqExpectsNoBody(res: ServerResponse): boolean {
  return res.req?.method === 'HEAD';
}

function applyCors(res: ServerResponse, origin: string): void {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Content-Length, Authorization, X-Requested-With'
  );
  res.setHeader('Access-Control-Max-Age', '86400');
  res.setHeader('Vary', 'Origin');
}

function readBody(req: IncomingMessage, limitBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(Object.assign(new Error('请求体超过大小上限'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// ---------- /rpc：JSON-RPC 2.0 → UniGateway 分发 ----------

function toRpcError(body: GatewayErrorBody): JsonRpcErrorObject {
  const error: JsonRpcErrorObject = {
    code: gatewayCodeToJsonRpc[body.code] ?? JSONRPC_INTERNAL_ERROR,
    message: body.message,
  };
  if (body.details !== undefined) {
    error.data = { gatewayCode: body.code, details: body.details };
  }
  return error;
}

function sendRpcResponse(res: ServerResponse, rpcId: string | number | null, response: JsonRpcResponse | null): void {
  if (response === null) {
    // JSON-RPC notification：成功处理后不回包
    res.writeHead(204);
    res.end();
    return;
  }
  sendJson(res, 200, { ...response, id: rpcId });
}

async function handleRpc(
  gateway: UniGateway,
  rawBody: Buffer,
  res: ServerResponse
): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody.toString('utf8'));
  } catch {
    sendJson(res, 200, {
      jsonrpc: '2.0',
      id: null,
      error: { code: JSONRPC_PARSE_ERROR, message: 'Parse error: 请求体不是合法 JSON' },
    });
    return;
  }

  if (Array.isArray(parsed) || parsed === null || typeof parsed !== 'object') {
    sendJson(res, 200, {
      jsonrpc: '2.0',
      id: null,
      error: {
        code: JSONRPC_INVALID_REQUEST,
        message: 'Invalid Request: 仅支持单个 JSON-RPC 2.0 请求对象',
      },
    });
    return;
  }

  const rpc = parsed as Record<string, unknown>;
  const rpcId = rpc.id as string | number | null;
  const isNotification = !('id' in rpc);
  const fail = (code: number, message: string): void => {
    sendRpcResponse(res, isNotification ? null : rpcId, {
      jsonrpc: '2.0',
      id: rpcId,
      error: { code, message },
    });
  };

  if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string' || !rpc.method) {
    fail(JSONRPC_INVALID_REQUEST, 'Invalid Request: 必须为 { jsonrpc: "2.0", method, params?, id? }');
    return;
  }

  // 网关方法名约定 `ns.method`（首个 `.` 切分，如 `cache.getStats`）
  const dot = rpc.method.indexOf('.');
  if (dot <= 0 || dot === rpc.method.length - 1) {
    fail(JSONRPC_INVALID_REQUEST, "Invalid Request: method 必须为 `ns.method` 形式（如 cache.getStats）");
    return;
  }
  const ns = rpc.method.slice(0, dot);
  const method = rpc.method.slice(dot + 1);

  let params: Record<string, unknown> = {};
  if (rpc.params !== undefined && rpc.params !== null) {
    if (typeof rpc.params !== 'object' || Array.isArray(rpc.params)) {
      fail(JSONRPC_INVALID_PARAMS, 'Invalid Params: params 必须为对象');
      return;
    }
    params = rpc.params as Record<string, unknown>;
  }

  const gwResponse = await gateway.handle({
    id: typeof rpcId === 'string' && rpcId ? rpcId : undefined,
    ns,
    method,
    params,
    ts: Date.now(),
  });

  if (isNotification) {
    sendRpcResponse(res, null, null);
    return;
  }
  if (gwResponse.ok) {
    sendRpcResponse(res, rpcId, { jsonrpc: '2.0', id: rpcId, result: gwResponse.result });
  } else {
    sendRpcResponse(res, rpcId, {
      jsonrpc: '2.0',
      id: rpcId,
      error: toRpcError(gwResponse.error!),
    });
  }
}

// ---------- 请求路由 ----------

function createRequestHandler(gateway: UniGateway, corsOrigin: string, maxBodyBytes: number) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    applyCors(res, corsOrigin);

    // CORS 预检直通
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';

    if (pathname === '/health') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: '/health 仅支持 GET' });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        timestamp: new Date().toISOString(),
        status: 'UP',
        ...(gateway.services.workspaceRoot ? { workspaceRoot: gateway.services.workspaceRoot } : {}),
        ...(gateway.services.materialsRoot ? { materialsRoot: gateway.services.materialsRoot } : {}),
        ...(gateway.services.productRoot ? { productRoot: gateway.services.productRoot } : {}),
      });
      return;
    }

    if (pathname === '/rpc') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: '/rpc 仅支持 POST' });
        return;
      }
      try {
        const body = await readBody(req, maxBodyBytes);
        await handleRpc(gateway, body, res);
      } catch (e) {
        const statusCode =
          e instanceof Error && 'statusCode' in e && typeof (e as { statusCode?: number }).statusCode === 'number'
            ? (e as { statusCode: number }).statusCode
            : 500;
        if (!res.headersSent) {
          sendJson(res, statusCode, {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: statusCode === 413 ? JSONRPC_INVALID_REQUEST : JSONRPC_INTERNAL_ERROR,
              message: e instanceof Error ? e.message : String(e),
            },
          });
        } else {
          res.end();
        }
      }
      return;
    }

    sendJson(res, 404, { error: 'NOT_FOUND', path: pathname });
  };
}

// ---------- 生命周期 ----------

let running: RunningServer | undefined;

/** 启动轻量服务器；未显式传入 gateway 时使用进程级共享网关单例 */
export async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  if (running) {
    throw new Error(`UniEngine server 已在运行: ${running.url}（请先 stopServer()）`);
  }

  const port = options.port ?? 8787;
  const host = options.host ?? '127.0.0.1';
  const corsOrigin = options.corsOrigin ?? '*';
  const maxBodyBytes = options.maxBodyBytes ?? 16 * 1024 * 1024;
  const gateway =
    options.gateway ??
    (await getOrCreateSharedGateway({
      workspaceRoot: options.workspaceRoot,
      materialsRoot: options.materialsRoot,
      productRoot: options.productRoot,
    }));

  const server = http.createServer((req, res) => {
    createRequestHandler(gateway, corsOrigin, maxBodyBytes)(req, res).catch((e) => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: 'INTERNAL',
          message: e instanceof Error ? e.message : String(e),
        });
      } else {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (e: Error) => reject(e);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const instance: RunningServer = {
    server,
    host,
    port: address.port,
    url: `http://${address.family === 'IPv6' ? `[${address.address}]` : address.address}:${address.port}`,
    gateway,
    stop: async () => {
      await stopServer();
    },
  };
  running = instance;
  return instance;
}

/** 停止当前服务器（幂等：未运行时安全返回） */
export async function stopServer(): Promise<void> {
  const instance = running;
  running = undefined;
  if (!instance) return;
  await new Promise<void>((resolve, reject) => {
    instance.server.close((e) => (e ? reject(e) : resolve()));
    instance.server.closeAllConnections?.();
  });
}

/** 当前运行实例（未运行时为 undefined） */
export function getRunningServer(): RunningServer | undefined {
  return running;
}
