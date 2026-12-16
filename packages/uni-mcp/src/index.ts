/**
 * @uni/uni-mcp - Union 独立纯协议 MCP 前端出口
 *
 * 零 VSCode 依赖、零直接文件系统/数据库/外网副作用；
 * 面向外部不受控 Agent 系统，所有操作经由 `@uni/gateway-client` 路由至 UniEngine Gateway。
 */
export {
  UniMcpServer,
  UNI_MCP_SERVER_NAME,
  UNI_MCP_SERVER_VERSION,
  type UniMcpServerOptions,
} from './server.js';
export {
  UniMcpPolicy,
  ALL_TOOL_NAMESPACES,
  type ToolAccessLevel,
  type ToolNamespace,
  type UniMcpPolicyConfig,
  type PolicyDenialCode,
  type PolicyDecision,
  type PolicyToolTarget,
  type PolicyResourceTarget,
} from './policy.js';
export {
  createUnionToolCatalog,
  assertReadOnlySql,
  type JsonSchemaObject,
  type UniMcpToolDefinition,
} from './tools.js';
export {
  createUnionResourceCatalog,
  type UniMcpResourceDefinition,
} from './resources.js';
export {
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
  DEFAULT_MCP_PROTOCOL_VERSION,
  JSONRPC_ERROR,
  McpRpcError,
  McpJsonRpcDispatcher,
  StdioFrameDecoder,
  negotiateProtocolVersion,
  serveStdio,
  type SupportedMcpProtocolVersion,
  type JsonRpcId,
  type JsonRpcRequest,
  type JsonRpcErrorObject,
  type JsonRpcResponse,
  type McpToolAnnotations,
  type McpToolDescriptor,
  type McpContentBlock,
  type McpToolCallResult,
  type McpResourceDescriptor,
  type McpResourceContent,
  type McpInitializeParams,
  type McpInitializeResult,
  type McpProtocolHandler,
  type ServeStdioOptions,
  type RunningStdioServer,
} from './protocol.js';
export {
  parseCliArgs,
  formatCliHelp,
  runUniMcpCli,
  type ParsedCliOptions,
  type RunCliOptions,
} from './cli.js';
