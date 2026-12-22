import {
  ALL_TOOL_NAMESPACES,
  UniMcpPolicy,
  type PolicyDecision,
  type ToolAccessLevel,
  type ToolNamespace,
  type UniMcpPolicyConfig,
} from '../../../../../packages/uni-mcp/dist/policy.js'
import {
  JSONRPC_ERROR,
  McpJsonRpcDispatcher,
  McpRpcError,
  negotiateProtocolVersion,
  type JsonRpcResponse,
  type McpInitializeParams,
  type McpInitializeResult,
  type McpProtocolHandler,
  type McpResourceContent,
  type McpResourceDescriptor,
  type McpToolCallResult,
  type McpToolDescriptor,
} from '../../../../../packages/uni-mcp/dist/protocol.js'
import type { WorkbenchHostServicesBundle } from '../../adapters/hostServices'
import {
  AgentsBatchError,
  AuthorizationGrantLedger,
  assertNoManagementOrSecretBypass,
  type AgentExecutionPermission,
} from './security'

export interface WorkbenchMcpToolDefinition {
  readonly name: string
  readonly namespace: ToolNamespace
  readonly access: ToolAccessLevel
  readonly description: string
  readonly inputSchema: {
    readonly type: 'object'
    readonly properties: Readonly<Record<string, unknown>>
    readonly required?: readonly string[]
  }
  readonly handler: (
    args: Record<string, unknown>,
    ctx: { readonly workspaceId: string; readonly identityId: string },
  ) => Promise<unknown> | unknown
}

export interface WorkbenchMcpResourceDefinition {
  readonly uri: string
  readonly name: string
  readonly namespace: ToolNamespace
  readonly description: string
  readonly mimeType: string
  readonly read: (ctx: { readonly workspaceId: string; readonly identityId: string | null }) => Promise<unknown> | unknown
}

export interface McpToolCallReceipt {
  readonly receiptId: string
  readonly toolName: string
  readonly namespace: ToolNamespace
  readonly access: ToolAccessLevel
  readonly workspaceId: string
  readonly identityId: string
  readonly grantId: string
  readonly generation: number
  readonly ok: boolean
  readonly result: unknown
  readonly invokedAt: number
}

export interface McpUiSnapshot {
  readonly moduleId: 'unimcp'
  readonly workspaceId: string
  readonly startupCredentialProbes: number
  readonly policy: {
    readonly readOnly: boolean
    readonly allowedNamespaces: readonly string[] | 'all'
    readonly deniedTools: readonly string[]
  }
  readonly visibleTools: readonly {
    readonly name: string
    readonly namespace: ToolNamespace
    readonly access: ToolAccessLevel
    readonly description: string
    readonly allowedByPolicy: boolean
    readonly denialCode?: string
  }[]
  readonly receipts: readonly McpToolCallReceipt[]
  readonly permissionNotice: string
}

export type McpGatewayBridgeFn = (
  toolName: string,
  namespace: ToolNamespace,
  access: ToolAccessLevel,
  args: Record<string, unknown>,
) => Promise<unknown>

export function createDefaultWorkbenchMcpTools(options: {
  readonly services?: WorkbenchHostServicesBundle
  readonly gatewayBridgeFn?: McpGatewayBridgeFn
} = {}): readonly WorkbenchMcpToolDefinition[] {
  const execViaBridgeOrLocal = async (
    toolName: string,
    namespace: ToolNamespace,
    access: ToolAccessLevel,
    args: Record<string, unknown>,
    fallback: () => unknown,
  ) => {
    if (options.gatewayBridgeFn) {
      return options.gatewayBridgeFn(toolName, namespace, access, args)
    }
    return fallback()
  }

  return Object.freeze<WorkbenchMcpToolDefinition[]>([
    {
      name: 'union_vault_info',
      namespace: 'vault',
      access: 'read',
      description: '读取工作台虚拟工作区摘要与文档统计（只读，不泄露本机个人路径）',
      inputSchema: { type: 'object', properties: {} },
      handler: (args, ctx) =>
        execViaBridgeOrLocal('union_vault_info', 'vault', 'read', args, () => ({
          workspaceId: ctx.workspaceId,
          identityId: ctx.identityId,
          documentsCount: options.services?.documents.listDocuments().length ?? 0,
          virtualFilesCount: options.services?.files.listFiles().length ?? 0,
        })),
    },
    {
      name: 'union_pointer_query',
      namespace: 'pointer',
      access: 'read',
      description: '查询工作台 Pointer Kernel 只读视图索引',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
        },
      },
      handler: (args, ctx) =>
        execViaBridgeOrLocal('union_pointer_query', 'pointer', 'read', args, () => ({
          workspaceId: ctx.workspaceId,
          query: typeof args.query === 'string' ? args.query : 'MATCH (n) RETURN n LIMIT 10',
          rows: [],
        })),
    },
    {
      name: 'union_dataset_read',
      namespace: 'dataset',
      access: 'read',
      description: '读取工作台结构化表格或数据集元信息',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
      },
      handler: (args, ctx) =>
        execViaBridgeOrLocal('union_dataset_read', 'dataset', 'read', args, () => {
          const docId = typeof args.id === 'string' ? args.id : ''
          const doc = docId ? options.services?.documents.getDocument(docId) : null
          return {
            workspaceId: ctx.workspaceId,
            found: Boolean(doc),
            document: doc,
          }
        }),
    },
    {
      name: 'union_dataset_write',
      namespace: 'dataset',
      access: 'write',
      description: '写入或更新受控工作台虚拟文件（需 write 授权且非 readOnly）',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'content'],
      },
      handler: (args, ctx) =>
        execViaBridgeOrLocal('union_dataset_write', 'dataset', 'write', args, () => {
          const vpath = typeof args.path === 'string' ? args.path : 'notes/untitled.json'
          const content = typeof args.content === 'string' ? args.content : '{}'
          const written = options.services?.files.writeFile(vpath, content)
          return {
            workspaceId: ctx.workspaceId,
            path: written?.path ?? vpath,
            written: true,
          }
        }),
    },
    {
      name: 'union_agents_status',
      namespace: 'agents',
      access: 'read',
      description: '查询受控 Agent 会话与任务状态',
      inputSchema: { type: 'object', properties: {} },
      handler: (args, ctx) =>
        execViaBridgeOrLocal('union_agents_status', 'agents', 'read', args, () => ({
          workspaceId: ctx.workspaceId,
          identityId: ctx.identityId,
          status: 'READY',
        })),
    },
    {
      name: 'union_ptc_execute',
      namespace: 'ptc',
      access: 'execute',
      description: '经 UniGateway FlowEngine 受控执行代码（需 execute 授权且非 readOnly）',
      inputSchema: {
        type: 'object',
        properties: {
          language: { type: 'string' },
          code: { type: 'string' },
        },
        required: ['language', 'code'],
      },
      handler: (args, ctx) =>
        execViaBridgeOrLocal('union_ptc_execute', 'ptc', 'execute', args, () => ({
          workspaceId: ctx.workspaceId,
          language: typeof args.language === 'string' ? args.language : 'node',
          ok: true,
          proxiedTo: 'controlled-workbench-runtime',
          output: 'executed-with-explicit-grant',
        })),
    },
    {
      name: 'union_search_query',
      namespace: 'search',
      access: 'read',
      description: '检索工作台离线索引与文献摘要',
      inputSchema: {
        type: 'object',
        properties: { q: { type: 'string' } },
      },
      handler: (args, ctx) =>
        execViaBridgeOrLocal('union_search_query', 'search', 'read', args, () => ({
          workspaceId: ctx.workspaceId,
          query: typeof args.q === 'string' ? args.q : '',
          matches: [],
        })),
    },
  ])
}

export function createDefaultWorkbenchMcpResources(
  ledger: AuthorizationGrantLedger,
): readonly WorkbenchMcpResourceDefinition[] {
  return Object.freeze<WorkbenchMcpResourceDefinition[]>([
    {
      uri: 'union://vault/summary',
      name: 'Workbench Vault Summary',
      namespace: 'vault',
      description: 'Sanitized summary of current workspace scope',
      mimeType: 'application/json',
      read: ctx => ({
        workspaceId: ctx.workspaceId,
        identityId: ctx.identityId,
        startupCredentialProbes: ledger.getStartupCredentialProbes(),
      }),
    },
    {
      uri: 'union://agents/telemetry',
      name: 'Workbench Agents Scope',
      namespace: 'agents',
      description: 'Sanitized agent permission scope without secrets',
      mimeType: 'application/json',
      read: ctx => ({
        workspaceId: ctx.workspaceId,
        identityId: ctx.identityId,
        activeGrantsCount: ledger.listGrants(ctx.workspaceId).filter(g => g.revokedAt === null).length,
      }),
    },
  ])
}

function accessToPermission(access: ToolAccessLevel): AgentExecutionPermission {
  if (access === 'write') return 'mcp.write'
  if (access === 'execute') return 'mcp.execute'
  return 'mcp.read'
}

export class UniMcpWorkbenchAdapter implements McpProtocolHandler {
  private readonly ledger: AuthorizationGrantLedger
  private policy: UniMcpPolicy
  private readonly tools: readonly WorkbenchMcpToolDefinition[]
  private readonly toolMap: Map<string, WorkbenchMcpToolDefinition>
  private readonly resources: readonly WorkbenchMcpResourceDefinition[]
  private readonly resourceMap: Map<string, WorkbenchMcpResourceDefinition>
  private readonly dispatcher: McpJsonRpcDispatcher
  private readonly receipts = new Map<string, McpToolCallReceipt>()
  private activeGrantIdForRpc: string | null = null

  constructor(options: {
    readonly ledger: AuthorizationGrantLedger
    readonly services?: WorkbenchHostServicesBundle
    readonly policy?: UniMcpPolicyConfig | UniMcpPolicy
    readonly tools?: readonly WorkbenchMcpToolDefinition[]
    readonly resources?: readonly WorkbenchMcpResourceDefinition[]
    readonly gatewayBridgeFn?: McpGatewayBridgeFn
  }) {
    this.ledger = options.ledger
    this.policy =
      options.policy instanceof UniMcpPolicy ? options.policy : new UniMcpPolicy(options.policy)
    this.tools =
      options.tools ??
      createDefaultWorkbenchMcpTools({
        services: options.services,
        gatewayBridgeFn: options.gatewayBridgeFn,
      })
    this.toolMap = new Map(this.tools.map(t => [t.name, t]))
    this.resources = options.resources ?? createDefaultWorkbenchMcpResources(this.ledger)
    this.resourceMap = new Map(this.resources.map(r => [r.uri, r]))
    this.dispatcher = new McpJsonRpcDispatcher(this)
  }

  getPolicy(): UniMcpPolicy {
    return this.policy
  }

  setPolicy(config: UniMcpPolicyConfig | UniMcpPolicy): UniMcpPolicy {
    this.policy = config instanceof UniMcpPolicy ? config : new UniMcpPolicy(config)
    this.ledger.recordAudit({
      moduleId: 'unimcp',
      event: 'policy-updated',
      workspaceId: this.ledger.getActiveScope().workspaceId,
      identityId: this.ledger.getActiveScope().identityId,
      outcome: 'info',
      message: `已更新 MCP 策略 (readOnly=${this.policy.readOnly})`,
    })
    return this.policy
  }

  setActiveGrantForJsonRpc(grantId: string | null): void {
    this.activeGrantIdForRpc = grantId
  }

  getSupportedNamespaces(): readonly ToolNamespace[] {
    return ALL_TOOL_NAMESPACES
  }

  evaluateToolPolicy(tool: WorkbenchMcpToolDefinition, grant?: {
    readonly readOnly: boolean
    readonly allowedNamespaces: readonly string[]
    readonly deniedTools: readonly string[]
  }): PolicyDecision {
    const baseDecision = this.policy.evaluateTool(tool)
    if (!baseDecision.allowed) return baseDecision

    if (grant) {
      const grantPolicy = new UniMcpPolicy({
        readOnly: grant.readOnly,
        allowedNamespaces: [...grant.allowedNamespaces],
        deniedTools: [...grant.deniedTools],
      })
      return grantPolicy.evaluateTool(tool)
    }
    return { allowed: true }
  }

  /**
   * Lists visible tools according to policy. Does NOT grant execution permissions.
   */
  listTools(): { tools: McpToolDescriptor[] } {
    const visible: McpToolDescriptor[] = []
    for (const tool of this.tools) {
      const decision = this.policy.evaluateTool(tool)
      if (!decision.allowed) continue
      visible.push({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as unknown as Record<string, unknown>,
        annotations: {
          readOnlyHint: tool.access === 'read',
          destructiveHint: tool.access === 'write' || tool.access === 'execute',
          openWorldHint: false,
        },
      })
    }
    return { tools: visible }
  }

  initialize(params: McpInitializeParams): McpInitializeResult {
    return {
      protocolVersion: negotiateProtocolVersion(params.protocolVersion),
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
      },
      serverInfo: {
        name: '@uni/workbench-unimcp',
        version: '2.1.0',
      },
      instructions:
        'Union Workbench UniMCP adapter. Explicit user authorization and UniMcpPolicy boundaries are enforced on every tool call.',
    }
  }

  ping(): Record<string, never> {
    return {}
  }

  async authorizeAndCallTool(options: {
    readonly toolName: string
    readonly args?: Record<string, unknown>
    readonly grantId?: string | null
    readonly workspaceId?: string
    readonly identityId?: string
    readonly [key: string]: unknown
  }): Promise<McpToolCallReceipt> {
    assertNoManagementOrSecretBypass(options, 'unimcp', this.ledger.getCanarySecrets())

    const tool = this.toolMap.get(options.toolName)
    if (!tool) {
      throw new AgentsBatchError('NOT_FOUND', 'unimcp', `未知 MCP 工具: ${options.toolName}`)
    }

    const grant = this.ledger.verifyGrant({
      grantId: options.grantId,
      moduleId: 'unimcp',
      workspaceId: options.workspaceId,
      identityId: options.identityId,
      requiredPermission: accessToPermission(tool.access),
      mcpNamespace: tool.namespace,
      mcpToolName: tool.name,
    })

    const decision = this.evaluateToolPolicy(tool, grant)
    if (!decision.allowed) {
      this.ledger.recordAudit({
        moduleId: 'unimcp',
        event: 'mcp-policy-denied',
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        outcome: 'denied',
        code: decision.code ?? 'FORBIDDEN',
        message: decision.reason ?? `MCP 策略拦截工具 ${tool.name}`,
      })
      throw new AgentsBatchError('FORBIDDEN', 'unimcp', decision.reason ?? `工具 ${tool.name} 被策略拦截`, {
        details: {
          policyCode: decision.code,
          tool: tool.name,
          namespace: tool.namespace,
          access: tool.access,
        },
      })
    }

    const cleanArgs = options.args ?? {}
    assertNoManagementOrSecretBypass(cleanArgs, 'unimcp', this.ledger.getCanarySecrets())

    const rawResult = await tool.handler(cleanArgs, {
      workspaceId: grant.workspaceId,
      identityId: grant.identityId,
    })

    // Re-verify grant after async handler completes (blocks in-flight completion if revoked or workspace switched)
    this.ledger.verifyGrant({
      grantId: grant.grantId,
      moduleId: 'unimcp',
      workspaceId: grant.workspaceId,
      identityId: grant.identityId,
      requiredPermission: accessToPermission(tool.access),
      mcpNamespace: tool.namespace,
      mcpToolName: tool.name,
    })

    const receiptId = `mcp_rcpt_${this.ledger.digest({ tool: tool.name, grant: grant.grantId, t: this.ledger.now() }).slice(0, 16)}`
    const receipt: McpToolCallReceipt = this.ledger.sanitizeValue(
      Object.freeze({
        receiptId,
        toolName: tool.name,
        namespace: tool.namespace,
        access: tool.access,
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        grantId: grant.grantId,
        generation: grant.generation,
        ok: true,
        result: rawResult,
        invokedAt: this.ledger.now(),
      }),
    )

    this.receipts.set(receiptId, receipt)
    this.ledger.recordAudit({
      moduleId: 'unimcp',
      event: 'mcp-tool-called',
      workspaceId: grant.workspaceId,
      identityId: grant.identityId,
      outcome: 'allowed',
      message: `已执行 MCP 工具 ${tool.name} (${tool.namespace}/${tool.access}, receipt=${receiptId})`,
    })
    return receipt
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    const tool = this.toolMap.get(name)
    if (!tool) {
      throw new McpRpcError(JSONRPC_ERROR.INVALID_PARAMS, `Unknown tool: ${name}`)
    }
    try {
      const receipt = await this.authorizeAndCallTool({
        toolName: name,
        args,
        grantId: this.activeGrantIdForRpc,
      })
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(this.ledger.sanitizeValue(receipt), null, 2),
          },
        ],
      }
    } catch (err) {
      const payload =
        err instanceof AgentsBatchError
          ? {
              error: err.code,
              message: err.message,
              ...(err.details ? { details: err.details } : {}),
            }
          : {
              error: 'TOOL_EXECUTION_ERROR',
              message: this.ledger.sanitizeText(err instanceof Error ? err.message : String(err)),
            }
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify(this.ledger.sanitizeValue(payload), null, 2),
          },
        ],
      }
    }
  }

  listResources(): { resources: McpResourceDescriptor[] } {
    const visible: McpResourceDescriptor[] = []
    for (const res of this.resources) {
      const decision = this.policy.evaluateResource(res)
      if (!decision.allowed) continue
      visible.push({
        uri: res.uri,
        name: res.name,
        description: res.description,
        mimeType: res.mimeType,
      })
    }
    return { resources: visible }
  }

  async readResource(uri: string): Promise<{ contents: McpResourceContent[] }> {
    const res = this.resourceMap.get(uri)
    if (!res) {
      throw new McpRpcError(JSONRPC_ERROR.RESOURCE_NOT_FOUND, `Resource not found: ${uri}`)
    }
    const decision = this.policy.evaluateResource(res)
    if (!decision.allowed) {
      throw new McpRpcError(JSONRPC_ERROR.INVALID_PARAMS, decision.reason ?? `Resource blocked: ${uri}`)
    }
    const scope = this.ledger.getActiveScope()
    const data = this.ledger.sanitizeValue(
      await res.read({ workspaceId: scope.workspaceId, identityId: scope.identityId }),
    )
    return {
      contents: [
        {
          uri: res.uri,
          mimeType: res.mimeType,
          text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
        },
      ],
    }
  }

  async handleJsonRpc(message: unknown, grantId?: string | null): Promise<JsonRpcResponse | null> {
    const prev = this.activeGrantIdForRpc
    if (grantId !== undefined) {
      this.activeGrantIdForRpc = grantId
    }
    try {
      return await this.dispatcher.handleMessage(message)
    } finally {
      this.activeGrantIdForRpc = prev
    }
  }

  listReceipts(workspaceId?: string): readonly McpToolCallReceipt[] {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    return Object.freeze(
      Array.from(this.receipts.values())
        .filter(r => r.workspaceId === ws)
        .map(r => this.ledger.sanitizeValue(r)),
    )
  }

  getUiSnapshot(workspaceId?: string): McpUiSnapshot {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    return this.ledger.sanitizeValue(
      Object.freeze({
        moduleId: 'unimcp' as const,
        workspaceId: ws,
        startupCredentialProbes: this.ledger.getStartupCredentialProbes(),
        policy: this.policy.describe(),
        visibleTools: Object.freeze(
          this.tools.map(tool => {
            const decision = this.policy.evaluateTool(tool)
            return Object.freeze({
              name: tool.name,
              namespace: tool.namespace,
              access: tool.access,
              description: tool.description,
              allowedByPolicy: decision.allowed,
              ...(decision.code ? { denialCode: decision.code } : {}),
            })
          }),
        ),
        receipts: this.listReceipts(ws),
        permissionNotice: '展示 MCP 工具目录与策略不授予调用权限；工具调用须经用户显式授权且受 readOnly/白名单约束。',
      }),
    )
  }
}
