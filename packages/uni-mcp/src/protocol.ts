/**
 * @uni/uni-mcp - 标准 MCP JSON-RPC 2.0 协议引擎与 stdio 传输层
 *
 * 兼容 Model Context Protocol `2024-11-05`、`2025-03-26` 与 `2025-06-18`：
 * - 零第三方 MCP SDK 依赖，纯 TypeScript + Node 标准流实现
 * - 完整支持 `initialize`、`notifications/initialized`、`ping`、
 *   `tools/list`、`tools/call`、`resources/list`、`resources/read`
 * - stdio 解码优先标准 MCP 逐行 JSON（NDJSON），同时向下兼容 `Content-Length` 帧头
 * - 输出严格为单行 JSON + `\n` 写往 stdout；诊断日志绝不污染 stdout，统一走 stderr
 */

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
export type SupportedMcpProtocolVersion = (typeof SUPPORTED_MCP_PROTOCOL_VERSIONS)[number];
export const DEFAULT_MCP_PROTOCOL_VERSION: SupportedMcpProtocolVersion = '2025-03-26';

export const JSONRPC_ERROR = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  RESOURCE_NOT_FOUND: -32002,
} as const;

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export class McpRpcError extends Error {
  public readonly code: number;
  public readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'McpRpcError';
    this.code = code;
    this.data = data;
  }
}

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export interface McpContentBlock {
  type: 'text';
  text: string;
}

export interface McpToolCallResult {
  content: McpContentBlock[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpResourceDescriptor {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpResourceContent {
  uri: string;
  mimeType?: string;
  text: string;
}

export interface McpInitializeParams {
  protocolVersion?: string;
  capabilities?: Record<string, unknown>;
  clientInfo?: { name?: string; version?: string };
}

export interface McpInitializeResult {
  protocolVersion: string;
  capabilities: {
    tools?: { listChanged?: boolean };
    resources?: { subscribe?: boolean; listChanged?: boolean };
  };
  serverInfo: {
    name: string;
    version: string;
  };
  instructions?: string;
}

export interface McpProtocolHandler {
  initialize(params: McpInitializeParams): Promise<McpInitializeResult> | McpInitializeResult;
  onInitialized?(): Promise<void> | void;
  ping(): Promise<Record<string, never>> | Record<string, never>;
  listTools(): Promise<{ tools: McpToolDescriptor[] }> | { tools: McpToolDescriptor[] };
  callTool(
    name: string,
    args: Record<string, unknown>
  ): Promise<McpToolCallResult> | McpToolCallResult;
  listResources(): Promise<{ resources: McpResourceDescriptor[] }> | { resources: McpResourceDescriptor[] };
  readResource(uri: string): Promise<{ contents: McpResourceContent[] }> | { contents: McpResourceContent[] };
}

export function negotiateProtocolVersion(requested?: string): string {
  if (
    typeof requested === 'string' &&
    (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
  ) {
    return requested;
  }
  return DEFAULT_MCP_PROTOCOL_VERSION;
}

/**
 * MCP JSON-RPC 2.0 消息分发器
 */
export class McpJsonRpcDispatcher {
  constructor(private readonly handler: McpProtocolHandler) {}

  /** 解析单条原始文本 JSON-RPC 消息并分发；notification 返回 null（不回包） */
  public async handleRaw(rawText: string): Promise<JsonRpcResponse | null> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: JSONRPC_ERROR.PARSE_ERROR,
          message: `Parse error: ${err instanceof Error ? err.message : String(err)}`,
        },
      };
    }
    return this.handleMessage(parsed);
  }

  /** 分发已反序列化的 JSON-RPC 2.0 消息对象；notification 返回 null */
  public async handleMessage(message: unknown): Promise<JsonRpcResponse | null> {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: JSONRPC_ERROR.INVALID_REQUEST,
          message: 'Invalid Request: 仅接受 JSON-RPC 2.0 单条请求对象',
        },
      };
    }

    const req = message as Record<string, unknown>;
    const hasId = Object.prototype.hasOwnProperty.call(req, 'id');
    const id: JsonRpcId =
      typeof req.id === 'string' || typeof req.id === 'number' || req.id === null
        ? req.id
        : null;

    if (req.jsonrpc !== '2.0' || typeof req.method !== 'string' || req.method.length === 0) {
      if (!hasId) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: JSONRPC_ERROR.INVALID_REQUEST,
          message: 'Invalid Request: 缺少合法的 jsonrpc="2.0" 或 method 字段',
        },
      };
    }

    const params =
      req.params === undefined || req.params === null
        ? {}
        : typeof req.params === 'object' && !Array.isArray(req.params)
          ? (req.params as Record<string, unknown>)
          : null;

    if (params === null) {
      if (!hasId) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: JSONRPC_ERROR.INVALID_PARAMS,
          message: 'Invalid Params: params 必须为对象',
        },
      };
    }

    // 处理标准通知（无 id，不回包）
    if (!hasId) {
      if (req.method === 'notifications/initialized') {
        await this.handler.onInitialized?.();
      }
      // notifications/cancelled 等其余通知静默吞掉
      return null;
    }

    try {
      const result = await this.dispatchMethod(req.method, params);
      return { jsonrpc: '2.0', id, result };
    } catch (err) {
      if (err instanceof McpRpcError) {
        const error: JsonRpcErrorObject = { code: err.code, message: err.message };
        if (err.data !== undefined) error.data = err.data;
        return { jsonrpc: '2.0', id, error };
      }
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: JSONRPC_ERROR.INTERNAL_ERROR,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  private async dispatchMethod(
    method: string,
    params: Record<string, unknown>
  ): Promise<unknown> {
    switch (method) {
      case 'initialize': {
        return await this.handler.initialize(params as McpInitializeParams);
      }
      case 'notifications/initialized': {
        await this.handler.onInitialized?.();
        return {};
      }
      case 'ping': {
        return await this.handler.ping();
      }
      case 'tools/list': {
        return await this.handler.listTools();
      }
      case 'tools/call': {
        const name = params.name;
        if (typeof name !== 'string' || !name.trim()) {
          throw new McpRpcError(
            JSONRPC_ERROR.INVALID_PARAMS,
            'Invalid Params: tools/call 缺少非空字符串 `name`'
          );
        }
        const rawArgs = params.arguments;
        if (
          rawArgs !== undefined &&
          rawArgs !== null &&
          (typeof rawArgs !== 'object' || Array.isArray(rawArgs))
        ) {
          throw new McpRpcError(
            JSONRPC_ERROR.INVALID_PARAMS,
            'Invalid Params: tools/call `arguments` 必须为对象'
          );
        }
        const args = (rawArgs ?? {}) as Record<string, unknown>;
        return await this.handler.callTool(name, args);
      }
      case 'resources/list': {
        return await this.handler.listResources();
      }
      case 'resources/read': {
        const uri = params.uri;
        if (typeof uri !== 'string' || !uri.trim()) {
          throw new McpRpcError(
            JSONRPC_ERROR.INVALID_PARAMS,
            'Invalid Params: resources/read 缺少非空字符串 `uri`'
          );
        }
        return await this.handler.readResource(uri);
      }
      default: {
        throw new McpRpcError(
          JSONRPC_ERROR.METHOD_NOT_FOUND,
          `Method not found: ${method}`
        );
      }
    }
  }
}

/**
 * MCP stdio 混合帧解码器：
 * - 优先解析标准 MCP 逐行 JSON（NDJSON，每行一个 JSON-RPC 对象）
 * - 同步兼容 `Content-Length: <bytes>\r\n\r\n<payload>` 帧头模式
 */
export class StdioFrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  /** 压入字节块，返回本次完整解出的消息字符串列表 */
  public push(chunk: Buffer | string): string[] {
    const incoming = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    if (incoming.length === 0) return [];
    this.buffer = this.buffer.length === 0 ? incoming : Buffer.concat([this.buffer, incoming]);
    return this.drain();
  }

  /** 输入流结束时冲刷末尾无换行的残留 NDJSON 行 */
  public flush(): string[] {
    const out = this.drain();
    const tail = this.buffer.toString('utf8').trim();
    this.buffer = Buffer.alloc(0);
    if (tail && !/^content-length\s*:/i.test(tail)) {
      out.push(tail);
    }
    return out;
  }

  private drain(): string[] {
    const messages: string[] = [];

    for (;;) {
      // 跳过前导空行 / CR / LF
      let skip = 0;
      while (skip < this.buffer.length && (this.buffer[skip] === 0x0a || this.buffer[skip] === 0x0d)) {
        skip += 1;
      }
      if (skip > 0) {
        this.buffer = this.buffer.subarray(skip);
      }
      if (this.buffer.length === 0) break;

      // 检测是否以 Content-Length 帧头开始（兼容 LSP / 旧版 MCP 传输）
      const probeLen = Math.min(this.buffer.length, 32);
      const probe = this.buffer.subarray(0, probeLen).toString('ascii');
      if (/^content-length\s*:/i.test(probe)) {
        let headerSep = this.buffer.indexOf('\r\n\r\n');
        let sepLen = 4;
        if (headerSep === -1) {
          headerSep = this.buffer.indexOf('\n\n');
          sepLen = 2;
        }
        if (headerSep === -1) {
          // 头部尚未收全，等待后续字节
          break;
        }
        const headerText = this.buffer.subarray(0, headerSep).toString('ascii');
        const match = /content-length\s*:\s*(\d+)/i.exec(headerText);
        if (!match) {
          // 畸形头部：丢弃到分隔符之后继续
          this.buffer = this.buffer.subarray(headerSep + sepLen);
          continue;
        }
        const contentLength = Number.parseInt(match[1], 10);
        const bodyStart = headerSep + sepLen;
        if (this.buffer.length < bodyStart + contentLength) {
          // 帧体尚未收全，等待后续字节
          break;
        }
        const payload = this.buffer.subarray(bodyStart, bodyStart + contentLength).toString('utf8').trim();
        this.buffer = this.buffer.subarray(bodyStart + contentLength);
        if (payload) messages.push(payload);
        continue;
      }

      // 默认：标准 MCP stdio 逐行 JSON（NDJSON）
      const nlIdx = this.buffer.indexOf(0x0a);
      if (nlIdx === -1) {
        // 等待换行结束
        break;
      }
      const line = this.buffer.subarray(0, nlIdx).toString('utf8').replace(/\r$/, '').trim();
      this.buffer = this.buffer.subarray(nlIdx + 1);
      if (line) messages.push(line);
    }

    return messages;
  }
}

export interface ServeStdioOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  /** Only bounded cursor waits may run concurrently. Keep writes and handshakes ordered. */
  waitTools?: ReadonlySet<string>;
}

export interface RunningStdioServer {
  close(): void;
  readonly done: Promise<void>;
}

/**
 * 将 McpJsonRpcDispatcher 绑定到 stdio 管道：
 * - 读取 input（默认 process.stdin）
 * - 每条响应输出单行 JSON + '\n' 到 output（默认 process.stdout）
 * - 任何内部诊断/异常仅写入 stderr（默认 process.stderr）
 */
export function serveStdio(
  dispatcher: McpJsonRpcDispatcher,
  options: ServeStdioOptions = {}
): RunningStdioServer {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const decoder = new StdioFrameDecoder();

  let closed = false;
  let pending = Promise.resolve();
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const waiting = new Set<Promise<void>>();
  const reply = async (response: Promise<JsonRpcResponse | null>) => {
    try {
      const frame = await response;
      if (frame !== null && !closed) output.write(JSON.stringify(frame) + '\n');
    } catch {
      stderr.write('[uni-mcp] 未捕获分发异常。\n');
    }
  };

  const enqueueFrame = (frame: string): void => {
    pending = pending.then(async () => {
      if (closed) return;
      if (options.waitTools && frame.includes('waitMs')) {
        let req;
        try { req = JSON.parse(frame); } catch { /* handleRaw returns the protocol parse error */ }
        if (req?.method === 'tools/call' && options.waitTools.has(req.params?.name) &&
            typeof req.params?.arguments?.waitMs === 'number' && req.params.arguments.waitMs > 0 &&
            (typeof req.id === 'string' || typeof req.id === 'number')) {
          if (waiting.size >= 4) {
            output.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, error: {
              code: JSONRPC_ERROR.INVALID_PARAMS, message: '每个连接同时最多等候四个变更游标。',
            } }) + '\n');
            return;
          }
          const done = reply(dispatcher.handleMessage(req));
          waiting.add(done);
          void done.finally(() => waiting.delete(done));
          return;
        }
      }
      await reply(dispatcher.handleRaw(frame));
    });
  };

  const onData = (chunk: Buffer | string): void => {
    if (closed) return;
    const frames = decoder.push(chunk);
    for (const frame of frames) {
      enqueueFrame(frame);
    }
  };

  const finalize = (): void => {
    const remaining = decoder.flush();
    for (const frame of remaining) {
      enqueueFrame(frame);
    }
    void pending.then(() => Promise.allSettled(waiting)).finally(() => {
      closed = true;
      resolveDone();
    });
  };

  const onError = (err: Error): void => {
    stderr.write(`[uni-mcp] stdin 流错误: ${err.message}\n`);
    finalize();
  };

  input.on('data', onData);
  input.once('end', finalize);
  input.once('error', onError);

  return {
    done,
    close: () => {
      if (closed) return;
      closed = true;
      input.pause();
      input.off('data', onData);
      input.off('end', finalize);
      input.off('error', onError);
      resolveDone();
    },
  };
}
