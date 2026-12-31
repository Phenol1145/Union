/**
 * UniGateway HTTP/WebSocket 服务端
 *
 * 把 UniGateway（进程内 API Hub）暴露为跨机网络服务：
 * - POST /rpc   ：网关线协议（JSON 请求 → GatewayResponse JSON）
 * - GET  /health：健康探测（服务名 / 版本 / vault 信息 / 方法数）
 * - WS   /ws    ：事件通道（每次 RPC 后广播 {type:'rpc', ns, method, ok, client}）
 *
 * 特性：
 * - CORS 全开（VSCode Webview / 浏览器直连）
 * - WebSocket 为内置最小 RFC6455 实现（文本帧 + ping/pong + close），零第三方依赖
 * - 广播事件携带来源 client 标识，客户端据此做自写识别
 */
import * as crypto from 'node:crypto';
import * as http from 'node:http';
import { GatewayRequest, GatewayResponse, UniGateway, getOrCreateSharedGateway } from './index.js';
import { mountThinClientNamespaces } from './extend.js';
import { getGatewayIdentity } from './identity.js';
import { agentDatasetRpc } from './agentDataset.js';
import type { WebKernelOptions } from '../kernels/index.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_BODY_BYTES = 256 * 1024 * 1024; // 256MB：容纳内嵌素材的大型导图

export interface GatewayServerOptions {
  gateway: UniGateway;
  host?: string;
  port?: number;
  /** 设置后 /rpc 同时验证 Bearer 请求头和 auth.token。/health 与 /ws 不受此令牌保护。 */
  token?: string;
  /** Optional local agent grant file. Agents never receive the owner's credential. */
  agentGrantsFile?: string;
  /** 请求体大小上限（字节） */
  maxBodyBytes?: number;
  /** WS 心跳间隔（毫秒），默认 30s */
  heartbeatMs?: number;
}

export interface RunningGatewayServer {
  server: http.Server;
  port: number;
  host: string;
  /** 向全部 WS 客户端广播事件 */
  broadcast(event: Record<string, unknown>): void;
  /** 当前 WS 客户端连接数 */
  readonly clientCount: number;
  dispose(): Promise<void>;
}

// ---------- 最小 WebSocket 服务端连接 ----------

function encodeServerFrame(opcode: number, payload: Buffer): Buffer {
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[1] = payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  header[0] = 0x80 | opcode; // FIN + opcode
  return Buffer.concat([header, payload]);
}

function unmask(maskKey: Buffer, payload: Buffer): Buffer {
  const out = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) out[i] = payload[i] ^ maskKey[i & 3];
  return out;
}

class WsConnection {
  public alive = true;
  private buffer = Buffer.alloc(0);
  private closed = false;

  constructor(
    private readonly socket: import('node:net').Socket,
    private readonly onEvent: (conn: WsConnection, text: string) => void
  ) {
    socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.pump();
    });
    socket.on('error', () => this.destroy());
    socket.on('close', () => this.destroy());
  }

  private pump(): void {
    for (;;) {
      if (this.buffer.length < 2) return;
      const opcode = this.buffer[0] & 0x0f;
      const masked = (this.buffer[1] & 0x80) !== 0;
      const declared = this.buffer[1] & 0x7f;
      let len = declared;
      let offset = 2;
      if (declared === 126) {
        if (this.buffer.length < 4) return;
        len = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (declared === 127) {
        if (this.buffer.length < 10) return;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) return this.destroy();
        len = Number(big);
        offset = 10;
      }
      let maskKey: Buffer | undefined;
      if (masked) {
        if (this.buffer.length < offset + 4) return;
        maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      if (this.buffer.length < offset + len) return;
      const payload = maskKey ? unmask(maskKey, this.buffer.subarray(offset, offset + len)) : this.buffer.subarray(offset, offset + len);
      this.buffer = this.buffer.subarray(offset + len);

      if (opcode === 0x9) {
        this.raw(encodeServerFrame(0xa, payload)); // ping → pong
      } else if (opcode === 0x8) {
        this.raw(encodeServerFrame(0x8, payload)); // close 握手
        this.socket.end();
        this.destroy();
      } else if (opcode === 0x1) {
        this.alive = true;
        this.onEvent(this, payload.toString('utf8'));
      } else if (opcode === 0xa) {
        this.alive = true; // pong：连接仍健康
      }
      // 0x2 二进制：忽略
    }
  }

  private raw(frame: Buffer): void {
    if (!this.closed) {
      try { this.socket.write(frame); } catch { this.destroy(); }
    }
  }

  sendText(text: string): void {
    this.raw(encodeServerFrame(0x1, Buffer.from(text, 'utf8')));
  }

  ping(): void {
    this.raw(encodeServerFrame(0x9, Buffer.alloc(0)));
  }

  destroy(): void {
    if (this.closed) return;
    this.closed = true;
    this.alive = false;
    try { this.socket.destroy(); } catch { /* ignore */ }
  }
}

// ---------- HTTP 服务 ----------

function applyCors(res: http.ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Plane-Event, X-Plane-Signature'
  );
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(text);
}

async function readBody(req: http.IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) {
      throw new GatewayBodyTooLargeError();
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

class GatewayBodyTooLargeError extends Error {
  constructor() {
    super('request body too large');
  }
}

/**
 * 启动 UniGateway 网络服务（HTTP RPC + 健康检查 + WS 事件广播）
 */
export async function startGatewayServer(options: GatewayServerOptions): Promise<RunningGatewayServer> {
  const { gateway } = options;
  const grants = options.agentGrantsFile ?? process.env.UNION_AGENT_GRANTS_FILE;
  if (grants && (!options.token || !['127.0.0.1','::1'].includes(options.host ?? '127.0.0.1'))) {
    throw new Error('Agent 服务需要独立的管理令牌和本机回环地址');
  }
  const maxBody = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const heartbeatMs = options.heartbeatMs ?? 30_000;

  const connections = new Set<WsConnection>();

  const broadcast = (event: Record<string, unknown>): void => {
    const text = JSON.stringify(event);
    for (const conn of connections) conn.sendText(text);
  };
  const offGatewayEvents = gateway.onGatewayEvent((ev) => broadcast(ev));

  const server = http.createServer(async (req, res) => {
    applyCors(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = (req.url ?? '').split('?')[0];

    if (req.method === 'GET' && (url === '/health' || url === '/')) {
      const vaultInfo = gateway.services.vault
        ? await (async () => {
            try {
              const meta = await gateway.services.vault!.readMetadata();
              return { vaultRoot: gateway.services.vault!.root, vaultName: meta?.name ?? null };
            } catch {
              return { vaultRoot: gateway.services.vault!.root, vaultName: null };
            }
          })()
        : {};
      const workspaceRoot = gateway.services.workspaceRoot ?? gateway.services.vault?.root;
      const materialsRoot = gateway.services.materialsRoot;
      const productRoot = gateway.services.productRoot ?? gateway.services.product?.productRoot;
      sendJson(res, 200, {
        ok: true,
        ...getGatewayIdentity(gateway),
        ...vaultInfo,
        ...(workspaceRoot ? { workspaceRoot } : {}),
        ...(materialsRoot ? { materialsRoot } : {}),
        ...(productRoot ? { productRoot } : {}),
        methods: gateway.listMethods().length,
        ts: Date.now(),
      });
      return;
    }

    if (req.method === 'POST' && url === '/rpc') {
      const agentToken = req.headers['x-union-agent-token'];
      if (agentToken !== undefined && (!grants || typeof agentToken !== 'string' || req.headers.authorization)) {
        sendJson(res, 401, {ok:false,error:{code:'UNAUTHORIZED',message:'无效的 Agent 凭据'}});
        return;
      }
      if (options.token && agentToken === undefined) {
        const header = req.headers.authorization ?? '';
        const bearer = header.startsWith('Bearer ') ? header.slice(7) : null;
        if (bearer !== options.token) {
          sendJson(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: '缺少或无效的令牌' } });
          return;
        }
      }
      let raw: string;
      try {
        raw = await readBody(req, agentToken === undefined ? maxBody : Math.min(maxBody, 8 * 1024 * 1024));
      } catch (err) {
        if (err instanceof GatewayBodyTooLargeError) {
          sendJson(res, 413, { ok: false, error: { code: 'INVALID_PARAMS', message: err.message } });
        } else {
          sendJson(res, 400, { ok: false, error: { code: 'INVALID_PARAMS', message: '请求体读取失败' } });
        }
        return;
      }
      let request: GatewayRequest;
      try {
        request = JSON.parse(raw) as GatewayRequest;
      } catch {
        sendJson(res, 400, { ok: false, error: { code: 'INVALID_PARAMS', message: '请求体不是合法 JSON' } });
        return;
      }
      if (
        !request || typeof request !== 'object' || Array.isArray(request) ||
        (request.params !== undefined &&
          (!request.params || typeof request.params !== 'object' || Array.isArray(request.params)))
      ) {
        sendJson(res, 400, { ok: false, error: { code: 'INVALID_PARAMS', message: '请求体和 params 必须为 JSON 对象' } });
        return;
      }
      if (grants && typeof agentToken === 'string') {
        sendJson(res, 200, agentDatasetRpc(gateway, grants, agentToken, request));
        return;
      }
      if (!options.token && typeof request.ns==='string' && typeof request.method==='string' &&
          (request.ns+'.'+request.method).startsWith('manager.agents.')) {
        sendJson(res, 401, {ok:false,error:{code:'UNAUTHORIZED',message:'身份登记需要管理令牌'}});
        return;
      }
      if (options.token) {
        const token = request.auth?.token;
        if (token !== options.token) {
          sendJson(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: '缺少或无效的令牌' } });
          return;
        }
      }
      const response: GatewayResponse = await gateway.handle(request);
      // 广播 RPC 事件（含来源 client 标识与受影响路径，客户端据此做自写识别、按文件分流与联动刷新）
      const detail: Record<string, unknown> = {};
      const params = request.params ?? {};
      for (const key of ['file', 'dir', 'path', 'category', 'id'] as const) {
        if (typeof params[key] === 'string') detail[key] = params[key];
      }
      broadcast({
        type: 'rpc',
        ns: response.ns,
        method: response.method,
        ok: response.ok,
        client: request.client ?? null,
        detail: Object.keys(detail).length > 0 ? detail : undefined,
        ts: Date.now(),
      });
      // Vault 切换成功 → 额外广播 vault-switched 事件，驱动全部客户端联动刷新
      // （vault.importFolder 在 switchTo !== false 时同样触发切换广播）
      const result = (response.result ?? {}) as {
        root?: unknown;
        workspaceRoot?: unknown;
        materialsRoot?: unknown;
        productRoot?: unknown;
        name?: unknown;
        switched?: unknown;
      };
      const isVaultSwitch =
        response.ok &&
        request.ns === 'vault' &&
        (request.method === 'switchVault' ||
          (request.method === 'importFolder' && result.switched === true));
      if (isVaultSwitch) {
        const nextWorkspaceRoot =
          typeof result.workspaceRoot === 'string'
            ? result.workspaceRoot
            : gateway.services.workspaceRoot ?? null;
        const nextMaterialsRoot =
          typeof result.materialsRoot === 'string'
            ? result.materialsRoot
            : gateway.services.materialsRoot ?? null;
        const nextProductRoot =
          typeof result.productRoot === 'string'
            ? result.productRoot
            : gateway.services.productRoot ?? null;
        broadcast({
          type: 'vault-switched',
          payload: {
            root: typeof result.root === 'string' ? result.root : null,
            workspaceRoot: nextWorkspaceRoot,
            materialsRoot: nextMaterialsRoot,
            productRoot: nextProductRoot,
            name: typeof result.name === 'string' ? result.name : null,
          },
          client: request.client ?? null,
          ts: Date.now(),
        });
      }
      sendJson(res, 200, response);
      return;
    }

    if (req.method === 'POST' && url === '/webhooks/plane') {
      const manager = gateway.services.manager;
      if (!manager) {
        sendJson(res, 503, {
          ok: false,
          error: { code: 'INTERNAL', message: 'ManagerSubengine is not mounted' },
        });
        return;
      }

      let raw: string;
      try {
        raw = await readBody(req, maxBody);
      } catch (err) {
        if (err instanceof GatewayBodyTooLargeError) {
          sendJson(res, 413, { ok: false, error: { code: 'INVALID_PARAMS', message: err.message } });
        } else {
          sendJson(res, 400, {
            ok: false,
            error: { code: 'INVALID_PARAMS', message: 'Failed to read webhook request body' },
          });
        }
        return;
      }

      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        sendJson(res, 400, {
          ok: false,
          error: { code: 'INVALID_PARAMS', message: 'Webhook body is not valid JSON' },
        });
        return;
      }

      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        sendJson(res, 400, {
          ok: false,
          error: { code: 'INVALID_PARAMS', message: 'Webhook payload must be a JSON object' },
        });
        return;
      }

      const payloadObj = payload as Record<string, unknown>;
      const rawEventHeader = req.headers['x-plane-event'];
      const eventHeader = Array.isArray(rawEventHeader) ? rawEventHeader[0] : rawEventHeader;
      const event =
        (typeof eventHeader === 'string' && eventHeader.trim()) ||
        (typeof payloadObj.event === 'string' && payloadObj.event.trim()) ||
        '';
      if (!event) {
        sendJson(res, 400, {
          ok: false,
          error: { code: 'INVALID_PARAMS', message: 'Missing x-plane-event header or event field' },
        });
        return;
      }

      const rawSigHeader =
        req.headers['x-plane-signature'] ??
        req.headers['x-plane-webhook-signature'] ??
        req.headers['x-hub-signature-256'];
      const sigHeader = Array.isArray(rawSigHeader) ? rawSigHeader[0] : rawSigHeader;
      const signature =
        (typeof sigHeader === 'string' && sigHeader.trim()) ||
        (typeof payloadObj.signature === 'string' && payloadObj.signature.trim()) ||
        undefined;

      const result = manager.plane.handleWebhook({
        event,
        payload: payloadObj,
        rawBody: raw,
        signature,
      });

      if (!result.verified) {
        sendJson(res, 401, {
          ...result,
          error: { code: 'UNAUTHORIZED', message: result.message ?? 'Invalid webhook signature' },
        });
        return;
      }

      if (result.accepted) {
        gateway.emitGatewayEvent({
          type: 'manager.updated',
          action: 'plane.webhook',
          entityKind: result.entityKind ?? 'plane',
          entityId: result.entityId,
          identifier: result.identifier,
          ts: Date.now(),
        });
      }

      sendJson(res, 200, result);
      return;
    }

    sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: `未知路由: ${req.method} ${url}` } });
  });

  // ---------- WebSocket 升级（/ws） ----------

  server.on('upgrade', (req, socket, head) => {
    if (grants && req.headers.authorization !== 'Bearer ' + options.token) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    const url = (req.url ?? '').split('?')[0];
    const key = req.headers['sec-websocket-key'];
    if (url !== '/ws' || !key || String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket') {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(String(key) + WS_GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n` +
      '\r\n'
    );
    if (head.length > 0) socket.write(head); // 透传升级前残余数据（不应出现）
    const conn = new WsConnection(socket as import('node:net').Socket, (sender, text) => {
      // 客户端 → 服务端文本帧：目前仅接受事件订阅提示，忽略业务语义
      void sender;
      void text;
    });
    connections.add(conn);
    socket.on('close', () => connections.delete(conn));
    conn.sendText(JSON.stringify({ type: 'hello', clients: connections.size }));
  });

  const heartbeat = setInterval(() => {
    for (const conn of connections) {
      if (!conn.alive) {
        conn.destroy();
        connections.delete(conn);
        continue;
      }
      conn.alive = false;
      conn.ping();
    }
  }, heartbeatMs);
  heartbeat.unref?.();

  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 47290;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const bound = server.address();
  const actualPort = typeof bound === 'object' && bound !== null ? bound.port : port;
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  const serverUrl = `http://${displayHost}:${actualPort}`;
  gateway.services.serverUrl = serverUrl;
  gateway.services.wsUrl = `ws://${displayHost}:${actualPort}/ws`;
  gateway.services.healthUrl = `${serverUrl}/health`;

  return {
    server,
    port: actualPort,
    host,
    broadcast,
    get clientCount() {
      return connections.size;
    },
    dispose: async () => {
      offGatewayEvents();
      clearInterval(heartbeat);
      for (const conn of connections) conn.destroy();
      connections.clear();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

/**
 * 一键创建并启动完整 UniDataEngine 网络服务：
 * UniGateway（默认命名空间）+ 薄客户端扩展命名空间 + HTTP/WS 服务
 */
export async function startUniDataEngineServer(options: {
  host?: string;
  port?: number;
  vaultRoot?: string;
  workspaceRoot?: string;
  materialsRoot?: string;
  productRoot?: string;
  token?: string;
  agentGrantsFile?: string;
  /** Kernels SQLite 路径（默认 `<vaultRoot>/.unimap/kernels.db`，可传 `':memory:'`） */
  kernelsDbPath?: string;
  /** Web Kernel 策略与传输配置（便于注入 mock transport 或域名策略） */
  webPolicy?: WebKernelOptions;
  /** 独立 Vault 注册表路径（隔离测试用） */
  registryPath?: string;
  /** true 时新建独立 UniGateway 实例而非复用进程共享单例 */
  isolated?: boolean;
} = {}): Promise<{ gateway: UniGateway } & RunningGatewayServer> {
  const gatewayOpts = {
    vaultRoot: options.vaultRoot,
    workspaceRoot: options.workspaceRoot,
    materialsRoot: options.materialsRoot,
    productRoot: options.productRoot,
    kernelsDbPath: options.kernelsDbPath,
    webPolicy: options.webPolicy,
    registryPath: options.registryPath,
  };
  const gateway = options.isolated
    ? await UniGateway.createDefault(gatewayOpts)
    : await getOrCreateSharedGateway(gatewayOpts);
  mountThinClientNamespaces(gateway);
  const running = await startGatewayServer({
    gateway,
    host: options.host,
    port: options.port,
    token: options.token,
    agentGrantsFile: options.agentGrantsFile,
  });
  return { gateway, ...running };
}

/** @deprecated Use startUniDataEngineServer. */
export { startUniDataEngineServer as startUniEngineServer };
