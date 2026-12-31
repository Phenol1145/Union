/**
 * @uni/uni-mcp - UniMcpServer（独立纯协议 MCP 服务器）
 *
 * 组合：
 * - `McpJsonRpcDispatcher`（标准 MCP JSON-RPC 2.0 协议路由）
 * - `UniMcpPolicy`（外部 Agent 只读 / 命名空间白名单 / 黑名单边界策略）
 * - `createUnionToolCatalog` + `createUnionResourceCatalog`（全量经 GatewayRemoteClient 路由）
 */
import { GatewayClientError, type GatewayRemoteClient } from '@uni/gateway-client';
import { UniMcpPolicy, type UniMcpPolicyConfig } from './policy.js';
import {
  JSONRPC_ERROR,
  McpJsonRpcDispatcher,
  McpRpcError,
  negotiateProtocolVersion,
  serveStdio,
  type JsonRpcResponse,
  type McpInitializeParams,
  type McpInitializeResult,
  type McpProtocolHandler,
  type McpResourceContent,
  type McpResourceDescriptor,
  type McpToolCallResult,
  type McpToolDescriptor,
  type RunningStdioServer,
  type ServeStdioOptions,
} from './protocol.js';
import { createUnionResourceCatalog, type UniMcpResourceDefinition } from './resources.js';
import { createUnionToolCatalog, type UniMcpToolDefinition } from './tools.js';

export const UNI_MCP_SERVER_NAME = '@uni/uni-mcp';
export const UNI_MCP_SERVER_VERSION = '0.1.0';

export interface UniMcpServerOptions {
  /** 已配置好的 UniEngine Gateway 远程客户端 */
  client: GatewayRemoteClient;
  /** 外部 Agent 访问边界策略。默认目录只读，显式工具集可进一步限制权限。 */
  policy?: UniMcpPolicyConfig | UniMcpPolicy;
  /** 可选自定义服务端元信息 */
  serverInfo?: { name?: string; version?: string };
  /** 可选握手返回给外部 Agent 的使用说明 */
  instructions?: string;
  /** 受信任的嵌入方显式挂载工具。默认目录不接受写入或执行。 */
  tools?: UniMcpToolDefinition[];
  /** 可选覆盖资源目录（默认使用完整只读 Union 资源集） */
  resources?: UniMcpResourceDefinition[];
}

export class UniMcpServer implements McpProtocolHandler {
  private readonly client: GatewayRemoteClient;
  private readonly policy: UniMcpPolicy;
  private readonly serverName: string;
  private readonly serverVersion: string;
  private readonly instructions: string;
  private readonly tools: UniMcpToolDefinition[];
  private readonly toolMap: Map<string, UniMcpToolDefinition>;
  private readonly resources: UniMcpResourceDefinition[];
  private readonly resourceMap: Map<string, UniMcpResourceDefinition>;
  private readonly dispatcher: McpJsonRpcDispatcher;
  private initialized = false;
  private structured = false;

  constructor(options: UniMcpServerOptions) {
    this.client = options.client;
    const policy = options.policy instanceof UniMcpPolicy ? options.policy : new UniMcpPolicy(options.policy);
    this.policy = options.tools || policy.readOnly ? policy : new UniMcpPolicy({
      readOnly: true,
      allowedNamespaces: policy.allowedNamespaces ? [...policy.allowedNamespaces] : undefined,
      deniedTools: [...policy.deniedTools],
    });
    this.serverName = options.serverInfo?.name ?? UNI_MCP_SERVER_NAME;
    this.serverVersion = options.serverInfo?.version ?? UNI_MCP_SERVER_VERSION;
    this.instructions =
      options.instructions ??
      'Union MCP. Requests use the configured UniEngine Gateway. The default catalog is read-only.';

    this.tools = options.tools ?? createUnionToolCatalog();
    this.toolMap = new Map(this.tools.map((tool) => [tool.name, tool]));
    this.resources = options.resources ?? createUnionResourceCatalog();
    this.resourceMap = new Map(this.resources.map((res) => [res.uri, res]));
    this.dispatcher = new McpJsonRpcDispatcher(this);
  }

  public getPolicy(): UniMcpPolicy {
    return this.policy;
  }

  public isInitialized(): boolean {
    return this.initialized;
  }

  public getDispatcher(): McpJsonRpcDispatcher {
    return this.dispatcher;
  }

  /** 处理一条已解析的 JSON-RPC 2.0 请求对象（适合进程内调用与单元测试） */
  public async handleRequest(message: unknown): Promise<JsonRpcResponse | null> {
    return this.dispatcher.handleMessage(message);
  }

  /** 处理一条原始 JSON 文本帧 */
  public async handleRawMessage(rawText: string): Promise<JsonRpcResponse | null> {
    return this.dispatcher.handleRaw(rawText);
  }

  /** 绑定 stdio 管道进入标准 MCP 服务循环 */
  public serveStdio(options?: ServeStdioOptions): RunningStdioServer {
    return serveStdio(this.dispatcher, options);
  }

  // ---------- McpProtocolHandler 实现 ----------

  public initialize(params: McpInitializeParams): McpInitializeResult {
    const protocolVersion = negotiateProtocolVersion(params.protocolVersion);
    this.structured = protocolVersion === '2025-06-18';
    return {
      protocolVersion,
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
      },
      serverInfo: {
        name: this.serverName,
        version: this.serverVersion,
      },
      instructions: this.instructions,
    };
  }

  public onInitialized(): void {
    this.initialized = true;
  }

  public ping(): Record<string, never> {
    return {};
  }

  public listTools(): { tools: McpToolDescriptor[] } {
    const visible: McpToolDescriptor[] = [];
    for (const tool of this.tools) {
      const decision = this.policy.evaluateTool(tool);
      if (!decision.allowed) continue;
      visible.push({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as unknown as Record<string, unknown>,
        annotations: {
          readOnlyHint: tool.access === 'read',
          destructiveHint: tool.access === 'write' || tool.access === 'execute',
          openWorldHint: false,
        },
      });
    }
    return { tools: visible };
  }

  public async callTool(
    name: string,
    args: Record<string, unknown>
  ): Promise<McpToolCallResult> {
    const tool = this.toolMap.get(name);
    if (!tool) {
      throw new McpRpcError(
        JSONRPC_ERROR.INVALID_PARAMS,
        `Unknown tool: ${name}`
      );
    }

    const decision = this.policy.evaluateTool(tool);
    if (!decision.allowed) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                error: decision.code ?? 'POLICY_DENIED',
                message: decision.reason ?? `Tool "${name}" blocked by policy`,
                tool: tool.name,
                namespace: tool.namespace,
                access: tool.access,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    try {
      const result = await tool.handler(args, this.client);
      return {
        ...(this.structured && result && typeof result === 'object' && !Array.isArray(result)
          ? { structuredContent: result as Record<string, unknown> } : {}),
        content: [
          {
            type: 'text',
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (err) {
      const payload =
        err instanceof GatewayClientError
          ? {
              error: err.code,
              message: err.message,
              ...(err.details !== undefined ? { details: err.details } : {}),
            }
          : {
              error: 'TOOL_EXECUTION_ERROR',
              message: err instanceof Error ? err.message : String(err),
            };
      return {
        isError: true,
        ...(this.structured ? { structuredContent: payload } : {}),
        content: [
          {
            type: 'text',
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    }
  }

  public listResources(): { resources: McpResourceDescriptor[] } {
    const visible: McpResourceDescriptor[] = [];
    for (const res of this.resources) {
      const decision = this.policy.evaluateResource(res);
      if (!decision.allowed) continue;
      visible.push({
        uri: res.uri,
        name: res.name,
        description: res.description,
        mimeType: res.mimeType,
      });
    }
    return { resources: visible };
  }

  public async readResource(uri: string): Promise<{ contents: McpResourceContent[] }> {
    const res = this.resourceMap.get(uri);
    if (!res) {
      throw new McpRpcError(
        JSONRPC_ERROR.RESOURCE_NOT_FOUND,
        `Resource not found: ${uri}`
      );
    }

    const decision = this.policy.evaluateResource(res);
    if (!decision.allowed) {
      throw new McpRpcError(
        JSONRPC_ERROR.INVALID_PARAMS,
        decision.reason ?? `Resource "${uri}" blocked by policy`
      );
    }

    const data = await res.read(this.client);
    return {
      contents: [
        {
          uri: res.uri,
          mimeType: res.mimeType,
          text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
        },
      ],
    };
  }
}
