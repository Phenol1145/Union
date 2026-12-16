/**
 * @uni/uni-mcp - 外部 Agent 协议边界策略（Access Policy）
 *
 * 对照 DESCRIPTION.md §2：
 * 外部 Agent 不接受 Engine 内部管控，仅受协议与接口边界约束。
 * 本模块在 MCP 协议前端对每一次工具/资源访问实施声明式策略拦截：
 * - `readOnly`: 拦截所有 `write` / `execute` 类工具，仅放行 `read`
 * - `allowedNamespaces`: 命名空间白名单（pointer / vault / dataset / cards / office / agents(含 dsh_info / tree_um) / ptc / quote）
 * - `deniedTools`: 精确工具名黑名单
 */

export type ToolAccessLevel = 'read' | 'write' | 'execute';

export type ToolNamespace =
  | 'pointer'
  | 'vault'
  | 'dataset'
  | 'cards'
  | 'anki'
  | 'office'
  | 'agents'
  | 'ptc'
  | 'quote'
  | 'product'
  | 'unidit'
  | 'materials'
  | 'lab'
  | 'design'
  | 'manager'
  | 'search';

export const ALL_TOOL_NAMESPACES: readonly ToolNamespace[] = [
  'pointer',
  'vault',
  'dataset',
  'cards',
  'anki',
  'office',
  'agents',
  'ptc',
  'quote',
  'product',
  'unidit',
  'materials',
  'lab',
  'design',
  'manager',
  'search',
];

export interface UniMcpPolicyConfig {
  /** 只读模式：开启后拦截全部 `write` 与 `execute` 工具 */
  readOnly?: boolean;
  /** 允许访问的命名空间白名单（缺省或空数组表示允许全部） */
  allowedNamespaces?: string[];
  /** 显式禁止的工具名称列表 */
  deniedTools?: string[];
}

export type PolicyDenialCode =
  | 'TOOL_DENIED'
  | 'NAMESPACE_NOT_ALLOWED'
  | 'READ_ONLY_VIOLATION';

export interface PolicyDecision {
  allowed: boolean;
  code?: PolicyDenialCode;
  reason?: string;
}

export interface PolicyToolTarget {
  name: string;
  namespace: ToolNamespace;
  access: ToolAccessLevel;
}

export interface PolicyResourceTarget {
  uri: string;
  namespace: ToolNamespace;
}

export class UniMcpPolicy {
  public readonly readOnly: boolean;
  public readonly allowedNamespaces: ReadonlySet<string> | null;
  public readonly deniedTools: ReadonlySet<string>;

  constructor(config: UniMcpPolicyConfig = {}) {
    this.readOnly = config.readOnly === true;

    const normalizedNs = (config.allowedNamespaces ?? [])
      .map((ns) => ns.trim().toLowerCase())
      .filter((ns) => ns.length > 0);
    this.allowedNamespaces = normalizedNs.length > 0 ? new Set(normalizedNs) : null;

    this.deniedTools = new Set(
      (config.deniedTools ?? []).map((t) => t.trim()).filter((t) => t.length > 0)
    );
  }

  public evaluateTool(tool: PolicyToolTarget): PolicyDecision {
    if (this.deniedTools.has(tool.name)) {
      return {
        allowed: false,
        code: 'TOOL_DENIED',
        reason: `策略拦截：工具 "${tool.name}" 已被显式禁用 (deniedTools)。`,
      };
    }

    if (this.allowedNamespaces && !this.allowedNamespaces.has(tool.namespace)) {
      return {
        allowed: false,
        code: 'NAMESPACE_NOT_ALLOWED',
        reason: `策略拦截：命名空间 "${tool.namespace}" 未在允许白名单 [${Array.from(this.allowedNamespaces).join(', ')}] 内。`,
      };
    }

    if (this.readOnly && (tool.access === 'write' || tool.access === 'execute')) {
      return {
        allowed: false,
        code: 'READ_ONLY_VIOLATION',
        reason: `只读策略拦截：当前 MCP 会话处于 readOnly 模式，禁止调用 ${tool.access} 类工具 "${tool.name}"。`,
      };
    }

    return { allowed: true };
  }

  public evaluateResource(resource: PolicyResourceTarget): PolicyDecision {
    if (this.allowedNamespaces && !this.allowedNamespaces.has(resource.namespace)) {
      return {
        allowed: false,
        code: 'NAMESPACE_NOT_ALLOWED',
        reason: `策略拦截：资源 "${resource.uri}" 所属命名空间 "${resource.namespace}" 未在允许白名单内。`,
      };
    }
    return { allowed: true };
  }

  public describe(): {
    readOnly: boolean;
    allowedNamespaces: string[] | 'all';
    deniedTools: string[];
  } {
    return {
      readOnly: this.readOnly,
      allowedNamespaces: this.allowedNamespaces ? Array.from(this.allowedNamespaces) : 'all',
      deniedTools: Array.from(this.deniedTools),
    };
  }
}
