/**
 * 极简 WebSocket 事件通道（零依赖）：
 * - 浏览器 / VSCode Webview / Node >= 22：优先使用全局 WebSocket；
 * - Node 本机管理连接使用可设置 Authorization 标头的 HTTP upgrade；
 * - Node 18/20 扩展宿主（无全局 WebSocket）：内置 RFC6455 最小客户端（http upgrade + 帧编解码）。
 * 仅支持文本帧与 ping/pong/close 控制帧，满足网关事件推送需求（通道只收不发业务数据）。
 */
import * as crypto from 'node:crypto';
import * as http from 'node:http';

export interface RawWsChannel {
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

export interface WsChannelHandlers {
  onOpen?: () => void;
  onMessage?: (text: string) => void;
  onClose?: (code: number, reason: string) => void;
  onError?: (err: Error) => void;
}

export type WsFactory = (url: string, handlers: WsChannelHandlers) => RawWsChannel;

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function hasGlobalWebSocket(): boolean {
  return typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'function';
}

// ---------- 帧编解码（客户端视角：发送须掩码，接收不掩码） ----------

function maskPayload(payload: Buffer, mask: Buffer): Buffer {
  const out = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) out[i] = payload[i] ^ mask[i & 3];
  return out;
}

/** 编码客户端 → 服务端帧（任意 opcode，自动掩码） */
export function encodeClientFrame(opcode: number, payload: Buffer): Buffer {
  const mask = crypto.randomBytes(4);
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[1] = 0x80 | payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  header[0] = 0x80 | opcode; // FIN + opcode
  header.set(mask, header.length - 4);
  return Buffer.concat([header, maskPayload(payload, mask)]);
}

export interface DecodedServerFrame {
  opcode: number;
  payload: Buffer;
  /** 本帧在缓冲区中占用的总字节数（含头与扩展长度） */
  frameLen: number;
}

/** 解码服务端 → 客户端帧；数据不完整时返回 null */
export function decodeServerFrame(buffer: Buffer): DecodedServerFrame | null {
  if (buffer.length < 2) return null;
  const opcode = buffer[0] & 0x0f;
  const masked = (buffer[1] & 0x80) !== 0;
  const declared = buffer[1] & 0x7f;
  let len = declared;
  let offset = 2;
  if (declared === 126) {
    if (buffer.length < 4) return null;
    len = buffer.readUInt16BE(2);
    offset = 4;
  } else if (declared === 127) {
    if (buffer.length < 10) return null;
    const big = buffer.readBigUInt64BE(2);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('websocket frame too large');
    len = Number(big);
    offset = 10;
  }
  let maskKey: Buffer | undefined;
  if (masked) {
    if (buffer.length < offset + 4) return null;
    maskKey = buffer.subarray(offset, offset + 4);
    offset += 4;
  }
  if (buffer.length < offset + len) return null;
  let payload = buffer.subarray(offset, offset + len);
  if (maskKey) payload = maskPayload(payload, maskKey);
  return { opcode, payload, frameLen: offset + len };
}

// ---------- 浏览器全局 WebSocket 适配 ----------

interface WebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (ev: { data?: unknown; code?: number; reason?: string }) => void): void;
}

function browserWsFactory(url: string, handlers: WsChannelHandlers): RawWsChannel {
  const WS = (globalThis as unknown as { WebSocket: new (u: string) => WebSocketLike }).WebSocket;
  const ws = new WS(url);
  ws.addEventListener('open', () => handlers.onOpen?.());
  ws.addEventListener('message', ev => {
    if (typeof ev.data === 'string') handlers.onMessage?.(ev.data);
  });
  ws.addEventListener('close', ev => handlers.onClose?.(ev.code ?? 1006, ev.reason ?? ''));
  ws.addEventListener('error', () => handlers.onError?.(new Error('websocket error')));
  return {
    send: text => ws.send(text),
    close: (code, reason) => ws.close(code, reason),
  };
}

// ---------- Node 内置最小 RFC6455 客户端（http upgrade） ----------

function nodeWsFactory(url: string, handlers: WsChannelHandlers, ownerToken?: string): RawWsChannel {
  const parsed = new URL(url);
  // Pin localhost to a numeric loopback address. Never delegate a credentialed
  // connection to DNS, a proxy agent or WebSocket redirect handling.
  const hostname = parsed.hostname === '[::1]' ? '::1' : parsed.hostname;
  const local = hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost';
  const authorized = ownerToken && local && parsed.protocol === 'ws:' && parsed.pathname === '/ws' &&
    !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
  const key = crypto.randomBytes(16).toString('base64');
  const req = http.request({
    hostname: authorized && hostname === 'localhost' ? '127.0.0.1' : hostname,
    ...(authorized && {agent:false}),
    port: parsed.port || (parsed.protocol === 'wss:' ? 443 : 80),
    path: parsed.pathname + parsed.search,
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Key': key,
      'Sec-WebSocket-Version': '13',
      ...(authorized && {Authorization:'Bearer ' + ownerToken}),
    },
  });

  let socket: import('node:net').Socket | null = null;
  let closed = false;

  const finishClose = (code: number, reason: string): void => {
    if (closed) return;
    closed = true;
    try { req.destroy(); } catch { /* ignore */ }
    handlers.onClose?.(code, reason);
  };

  req.on('response', res => {
    // A refused handshake or redirect is an HTTP response, never an upgrade.
    res.destroy();
    finishClose(res.statusCode && res.statusCode >= 500 ? 1006 : 1008, 'WebSocket upgrade refused');
  });
  req.on('upgrade', (res, sock, head) => {
    if (closed) { sock.destroy(); return; }
    const accept = res.headers['sec-websocket-accept'];
    const expected = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    if (accept !== expected) {
      sock.destroy();
      handlers.onError?.(new Error('WebSocket handshake signature mismatch'));
      finishClose(1008, 'Invalid WebSocket handshake');
      return;
    }
    socket = sock;
    let buffer = Buffer.alloc(0);
    let fragments: Buffer[] = [];

    const receive = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (!closed) {
        let frame: DecodedServerFrame | null;
        try {
          frame = decodeServerFrame(buffer);
        } catch (err) {
          handlers.onError?.(err instanceof Error ? err : new Error(String(err)));
          sock.destroy();
          return;
        }
        if (!frame) break;
        buffer = buffer.subarray(frame.frameLen);

        if (frame.opcode === 0x1 || frame.opcode === 0x2) {
          // 网关服务端从不分片发送：收到即整帧文本
          fragments.push(frame.payload);
          const full = Buffer.concat(fragments);
          fragments = [];
          handlers.onMessage?.(full.toString('utf8'));
        } else if (frame.opcode === 0x9) {
          sock.write(encodeClientFrame(0xa, frame.payload)); // ping → pong
        } else if (frame.opcode === 0x8) {
          const code = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1005;
          const reason = frame.payload.subarray(2).toString('utf8');
          try { sock.write(encodeClientFrame(0x8, frame.payload)); } catch { /* ignore */ }
          sock.end();
          finishClose(code, reason);
        }
        // pong（0xA）：忽略
      }
    };
    sock.on('data', receive);
    sock.on('error', err => handlers.onError?.(err));
    sock.on('close', () => finishClose(1006, 'connection closed'));
    handlers.onOpen?.();
    if (!closed && head.length) receive(head);
  });
  req.on('error', err => {
    handlers.onError?.(err);
    finishClose(1006, err.message);
  });
  req.end();

  return {
    send: text => {
      if (socket && !closed) socket.write(encodeClientFrame(0x1, Buffer.from(text, 'utf8')));
    },
    close: () => {
      if (socket && !closed) {
        try { socket.write(encodeClientFrame(0x8, Buffer.alloc(0))); } catch { /* ignore */ }
        socket.end();
      }
      finishClose(1000, 'client close');
    },
  };
}

/** Keep scoped subscriptions and remote or anonymous channels on the existing transport. */
export function defaultWsFactory(ownerToken?: string): WsFactory {
  const fallback: WsFactory = hasGlobalWebSocket() ? browserWsFactory : nodeWsFactory;
  if (!ownerToken || typeof process === 'undefined' || !process.versions?.node) return fallback;
  return (url, handlers) => {
    const parsed = new URL(url);
    if (parsed.protocol === 'ws:' && parsed.pathname === '/ws' && !parsed.username && !parsed.password &&
        !parsed.search && !parsed.hash && ['127.0.0.1','[::1]','localhost'].includes(parsed.hostname)) {
      return nodeWsFactory(url, handlers, ownerToken);
    }
    return fallback(url,handlers);
  };
}
