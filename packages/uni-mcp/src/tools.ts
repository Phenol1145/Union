/**
 * @uni/uni-mcp - Union MCP 工具目录（纯协议路由）
 *
 * 所有工具严格经由 `@uni/gateway-client` 的 `GatewayRemoteClient` 路由至 UniEngine Gateway，
 * 本模块不直接访问本地文件系统、数据库或外部网络。
 * 每个工具显式声明 `namespace` 与 `access: 'read' | 'write' | 'execute'`，由 `UniMcpPolicy` 实施边界拦截。
 */
import {
  GatewayClientError,
  type CanonicalKind,
  type CanonicalLevel,
  type ComposeInput,
  type CreateAtomInput,
  type DesignBakeTarget,
  type DesignLayoutMode,
  type DesignShapeNode,
  type DesignTokenCompileFormat,
  type DshSlotId,
  type GatewayRemoteClient,
  type LabTraceSource,
  type ManagerBakeKind,
  type ManagerPriority,
  type ManagerStateGroup,
  type MaterialAssetType,
  type MaterialIngestSourceType,
  type MaterialTriageStatus,
  type MetaActor,
  type MetaCompactStrategy,
  type MetaMessageRole,
  type MetaRestartPolicy,
  type MetaSessionSpecPatch,
  type MetaUrgency,
  type OfficeTargetFormat,
  type PolymorphicProjection,
  type ProductBakeFormat,
  type PtcLanguage,
  type QuoteCitationStyle,
  type QuotePaperInput,
  type SqlParams,
  type UniditAnchorMode,
  type UniditBindingPolicy,
  type UniditBindingStatus,
  type UniditShelfScope,
  type UniditShelfTier,
  type UniditTargetSyntax,
} from '@uni/gateway-client';
import type { ToolAccessLevel, ToolNamespace } from './policy.js';

export interface JsonSchemaObject {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface UniMcpToolDefinition {
  name: string;
  namespace: ToolNamespace;
  access: ToolAccessLevel;
  description: string;
  inputSchema: JsonSchemaObject;
  handler: (args: Record<string, unknown>, client: GatewayRemoteClient) => Promise<unknown>;
}

const DATASET_CATEGORIES = [
  'tables',
  'graphs',
  'docs',
  'code',
  'literature',
  'web',
  'materials',
  'mixed',
] as const;

const OFFICE_TARGET_FORMATS: readonly OfficeTargetFormat[] = [
  'pdf',
  'docx',
  'xlsx',
  'pptx',
  'odt',
  'ods',
  'odp',
  'html',
  'txt',
  'csv',
  'png',
];

const PTC_LANGUAGES: readonly PtcLanguage[] = ['node', 'python', 'bash'];

const QUOTE_CITATION_STYLES: readonly QuoteCitationStyle[] = [
  'bibtex',
  'apa',
  'ieee',
  'mla',
  'chicago',
  'gbt7714',
];

const POLYMORPHIC_PROJECTIONS: readonly PolymorphicProjection[] = [
  'badge',
  'card',
  'tree',
  'table',
  'code',
  'citation',
  'graph',
  'cards',
  'markdown',
];

const PRODUCT_BAKE_FORMATS: readonly ProductBakeFormat[] = [
  'markdown',
  'mermaid',
  'json',
  'html',
];

const UNIDIT_TARGET_SYNTAXES: readonly UniditTargetSyntax[] = [
  '.md',
  '.ts',
  '.js',
  '.tex',
  '.um',
  '.udoc',
  '.txt',
];

const UNIDIT_BINDING_POLICIES: readonly UniditBindingPolicy[] = [
  'one-way-auto',
  'one-way-manual',
  'two-way-lens',
  'pinned',
];

const UNIDIT_BINDING_STATUSES: readonly UniditBindingStatus[] = [
  'clean',
  'stale',
  'conflict',
  'pinned',
  'detached',
];

const QUOTE_PAPER_INPUT_SCHEMA = {
  type: 'object',
  description: '标准化论文元数据对象（至少包含 title）',
  properties: {
    title: { type: 'string', description: '论文标题' },
    authors: { type: 'array', items: { type: 'string' }, description: '作者姓名列表' },
    year: { oneOf: [{ type: 'integer' }, { type: 'string' }], description: '发表年份' },
    venue: { type: 'string', description: '期刊或会议名称' },
    itemType: { type: 'string', description: '文献类型（journalArticle / conferencePaper / preprint / book）' },
    doi: { type: 'string', description: 'DOI 标识符' },
    arxivId: { type: 'string', description: 'arXiv 标识符' },
    url: { type: 'string', description: '原文 URL' },
    abstract: { type: 'string', description: '摘要文本' },
    citeKey: { type: 'string', description: 'BibTeX citeKey' },
    volume: { type: 'string', description: '卷号' },
    issue: { type: 'string', description: '期号' },
    pages: { type: 'string', description: '页码范围' },
    publisher: { type: 'string', description: '出版商' },
    date: { type: 'string', description: '出版日期' },
    tags: { type: 'array', items: { type: 'string' }, description: '标签列表' },
    sourceKey: { type: 'string', description: '外部来源键（如 Zotero key，自动绑定 unipapers://<key>）' },
    aliases: { type: 'array', items: { type: 'string' }, description: '额外外部 URI 别名列表' },
  },
  required: ['title'],
  additionalProperties: true,
};

// ---------- 参数校验与只读 SQL 保护 ----------

function reqString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== 'string' || val.length === 0) {
    throw new Error(`参数 \`${key}\` 必须为非空字符串`);
  }
  return val;
}

function optString(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') {
    throw new Error(`参数 \`${key}\` 必须为字符串`);
  }
  return val;
}

function optNumber(args: Record<string, unknown>, key: string): number | undefined {
  const val = args[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new Error(`参数 \`${key}\` 必须为有限数字`);
  }
  return val;
}

function optBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const val = args[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'boolean') {
    throw new Error(`参数 \`${key}\` 必须为布尔值`);
  }
  return val;
}

function optObject(args: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const val = args[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'object' || Array.isArray(val)) {
    throw new Error(`参数 \`${key}\` 必须为对象`);
  }
  return val as Record<string, unknown>;
}

function optStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const val = args[key];
  if (val === undefined || val === null) return undefined;
  if (!Array.isArray(val) || val.some((x) => typeof x !== 'string')) {
    throw new Error(`参数 \`${key}\` 必须为字符串数组`);
  }
  return val as string[];
}

/** 校验 SQL 仅为单条只读查询语句（SELECT / WITH / EXPLAIN / 只读 PRAGMA），禁止写/DDL 穿透 */
export function assertReadOnlySql(sql: string): void {
  const stripped = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim()
    .replace(/;+\s*$/, '');
  if (!stripped) {
    throw new Error('SQL 语句不能为空');
  }
  if (stripped.includes(';')) {
    throw new Error('只读 SQL 策略拒绝多语句批处理（检测到内嵌分号）');
  }
  if (!/^(SELECT|WITH|EXPLAIN|PRAGMA)\b/i.test(stripped)) {
    throw new Error('union_pointer_sql 仅允许只读查询语句（SELECT / WITH / EXPLAIN / 只读 PRAGMA）');
  }
  if (/^PRAGMA\b/i.test(stripped) && stripped.includes('=')) {
    throw new Error('union_pointer_sql 禁止执行带赋值的 PRAGMA 写语句');
  }
  if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|VACUUM|REINDEX)\b/i.test(stripped)) {
    throw new Error('union_pointer_sql 禁止包含写入或 DDL 关键字');
  }
}

// ---------- 工具目录工厂 ----------

export function createUnionToolCatalog(): UniMcpToolDefinition[] {
  return [
    // =========================================================================
    // 1. Pointer Kernel & 双范式索引（SQL + Cypher）
    // =========================================================================
    {
      name: 'union_pointer_create_atom',
      namespace: 'pointer',
      access: 'write',
      description: '在 Union Pointer Kernel 中创建一个不可变原子 Pointer 节点（分配全局唯一 ptr:<ulid>），可绑定外部 URI 别名。',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', description: '节点类型标识，例如 note.idea / quote.clip / vault.file' },
          label: { type: 'string', description: '节点可读名称/标题' },
          props: { type: 'object', description: '节点扩展属性对象', additionalProperties: true },
          contentHash: { type: ['string', 'null'], description: '可选内容 SHA-256 指纹' },
          alias: { type: 'string', description: '可选单个外部 URI 别名（如 vault://notes/a.md）' },
          aliases: { type: 'array', items: { type: 'string' }, description: '可选多个外部 URI 别名列表' },
        },
        required: ['kind', 'label'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const input: CreateAtomInput = {
          kind: reqString(args, 'kind'),
          label: typeof args.label === 'string' ? args.label : '',
          props: optObject(args, 'props'),
          contentHash: args.contentHash === null ? null : optString(args, 'contentHash'),
          alias: optString(args, 'alias'),
          aliases: optStringArray(args, 'aliases'),
        };
        return await client.pointer.createAtom(input);
      },
    },
    {
      name: 'union_pointer_resolve',
      namespace: 'pointer',
      access: 'read',
      description: '按不可变 Pointer ID（ptr:<ulid>）或外部 URI 别名（如 vault://<relPath>）解析 Pointer 节点详情。',
      inputSchema: {
        type: 'object',
        properties: {
          idOrAlias: { type: 'string', description: 'Pointer ID（ptr:...）或已绑定的外部 URI 别名' },
        },
        required: ['idOrAlias'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const idOrAlias = reqString(args, 'idOrAlias');
        return await client.pointer.resolvePointer({ idOrAlias });
      },
    },
    {
      name: 'union_pointer_compose',
      namespace: 'pointer',
      access: 'write',
      description: '组合构造（子图 → 节点抽象）：将一组已有 Pointer 成员及内部拓扑边封装为更高层级复合 Pointer 节点（强制 CONTAINS DAG 无环约束）。',
      inputSchema: {
        type: 'object',
        properties: {
          existingId: { type: 'string', description: '可选已有复合节点 ID/别名（提供时执行增量追加或结合 replaceMembers 重建）' },
          kind: { type: 'string', description: '复合节点类型，例如 workspace.bundle / doc.chapter' },
          label: { type: 'string', description: '复合节点标题' },
          members: {
            type: 'array',
            description: '成员 Pointer ID/别名或带顺序/属性的对象列表',
            items: {
              oneOf: [
                { type: 'string' },
                {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    orderIndex: { type: 'number' },
                    props: { type: 'object', additionalProperties: true },
                  },
                  required: ['id'],
                },
              ],
            },
          },
          internalEdges: {
            type: 'array',
            description: '可选绑定于该复合节点作用域内的内部拓扑边',
            items: {
              type: 'object',
              properties: {
                src: { type: 'string' },
                dst: { type: 'string' },
                relType: { type: 'string' },
                props: { type: 'object', additionalProperties: true },
                orderIndex: { type: 'number' },
              },
              required: ['src', 'dst', 'relType'],
            },
          },
          props: { type: 'object', description: '复合节点扩展属性', additionalProperties: true },
          contentHash: { type: ['string', 'null'], description: '可选内容指纹' },
          alias: { type: 'string', description: '可选外部 URI 别名' },
          aliases: { type: 'array', items: { type: 'string' }, description: '可选外部 URI 别名列表' },
          replaceMembers: { type: 'boolean', description: '当 existingId 存在时是否替换旧成员与内部边' },
        },
        required: ['kind', 'label', 'members'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        if (!Array.isArray(args.members)) {
          throw new Error('参数 `members` 必须为数组');
        }
        const input: ComposeInput = {
          existingId: optString(args, 'existingId'),
          kind: reqString(args, 'kind'),
          label: typeof args.label === 'string' ? args.label : '',
          members: args.members as ComposeInput['members'],
          internalEdges: Array.isArray(args.internalEdges)
            ? (args.internalEdges as ComposeInput['internalEdges'])
            : undefined,
          props: optObject(args, 'props'),
          contentHash: args.contentHash === null ? null : optString(args, 'contentHash'),
          alias: optString(args, 'alias'),
          aliases: optStringArray(args, 'aliases'),
          replaceMembers: optBoolean(args, 'replaceMembers'),
        };
        return await client.pointer.compose(input);
      },
    },
    {
      name: 'union_pointer_decompose',
      namespace: 'pointer',
      access: 'read',
      description: '解构查阅（节点 → 子图反抽象）：展开指定 Pointer 节点的直接成员与内部拓扑边，支持 depth（数字或 "full"）递归展开。',
      inputSchema: {
        type: 'object',
        properties: {
          idOrAlias: { type: 'string', description: 'Pointer ID 或外部 URI 别名' },
          depth: {
            oneOf: [{ type: 'integer', minimum: 1 }, { type: 'string', enum: ['full'] }],
            description: '展开深度：默认 1，正整数表示递归层数，"full" 表示全递归展开',
          },
        },
        required: ['idOrAlias'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const idOrAlias = reqString(args, 'idOrAlias');
        const depth =
          args.depth === 'full' ? ('full' as const) : optNumber(args, 'depth');
        return await client.pointer.decompose({ idOrAlias, depth });
      },
    },
    {
      name: 'union_pointer_where_used',
      namespace: 'pointer',
      access: 'read',
      description: '反查指定底层 Pointer 节点被哪些上层复合结构直接复用（CONTAINS 入边）。',
      inputSchema: {
        type: 'object',
        properties: {
          idOrAlias: { type: 'string', description: 'Pointer ID 或外部 URI 别名' },
        },
        required: ['idOrAlias'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.pointer.whereUsed({ idOrAlias: reqString(args, 'idOrAlias') });
      },
    },
    {
      name: 'union_pointer_ancestors',
      namespace: 'pointer',
      access: 'read',
      description: '沿 CONTAINS 边变长路径向上查询某 Pointer 节点的全部祖先复合结构。',
      inputSchema: {
        type: 'object',
        properties: {
          idOrAlias: { type: 'string', description: 'Pointer ID 或外部 URI 别名' },
          maxDepth: { type: 'integer', minimum: 1, maximum: 64, description: '最大向上追溯跳数（默认 16，上限 64）' },
        },
        required: ['idOrAlias'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.pointer.ancestors({
          idOrAlias: reqString(args, 'idOrAlias'),
          maxDepth: optNumber(args, 'maxDepth'),
        });
      },
    },
    {
      name: 'union_pointer_link',
      namespace: 'pointer',
      access: 'write',
      description: '在两个已有 Pointer 之间创建语义关系边（普通语义边允许成环；CONTAINS 边仍强制执行 DAG 无环校验）。',
      inputSchema: {
        type: 'object',
        properties: {
          src: { type: 'string', description: '起点 Pointer ID 或别名' },
          dst: { type: 'string', description: '终点 Pointer ID 或别名' },
          relType: { type: 'string', description: '关系类型，如 CITES / DERIVES_FROM / RELATES_TO' },
          props: { type: 'object', description: '边扩展属性', additionalProperties: true },
          orderIndex: { type: 'number', description: '可选排序索引' },
          scopePointerId: { type: 'string', description: '可选所属复合节点作用域 Pointer ID' },
        },
        required: ['src', 'dst', 'relType'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.pointer.link({
          src: reqString(args, 'src'),
          dst: reqString(args, 'dst'),
          relType: reqString(args, 'relType'),
          props: optObject(args, 'props'),
          orderIndex: optNumber(args, 'orderIndex'),
          scopePointerId: optString(args, 'scopePointerId'),
        });
      },
    },
    {
      name: 'union_pointer_cypher',
      namespace: 'pointer',
      access: 'read',
      description: '执行 openCypher 图模式查询（基于 DB Kernel 图范式索引，支持节点/边/变长路径 *1..N / WHERE / ORDER BY / LIMIT）。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'openCypher 查询语句，例如 MATCH (a)-[:CONTAINS]->(b) RETURN a.label AS parent, b.label AS child' },
          params: { type: 'object', description: '命名查询参数（$param 绑定）', additionalProperties: true },
        },
        required: ['query'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.pointer.cypher({
          query: reqString(args, 'query'),
          params: optObject(args, 'params'),
        });
      },
    },
    {
      name: 'union_pointer_sql',
      namespace: 'pointer',
      access: 'read',
      description: '执行只读关系型 SQL 查询（基于 DB Kernel SQLite 索引：nodes / edges / pointer_aliases / kv_meta，严格禁止写入与 DDL）。',
      inputSchema: {
        type: 'object',
        properties: {
          sql: { type: 'string', description: '只读 SQL 查询语句（仅允许 SELECT / WITH / EXPLAIN / 只读 PRAGMA）' },
          params: {
            oneOf: [
              { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } },
              { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] } },
            ],
            description: '位置参数数组或命名参数对象',
          },
        },
        required: ['sql'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const sql = reqString(args, 'sql');
        assertReadOnlySql(sql);
        return await client.pointer.sql({
          sql,
          params: args.params as SqlParams | undefined,
        });
      },
    },
    {
      name: 'union_pointer_canonicalize',
      namespace: 'pointer',
      access: 'read',
      description: '计算 Unimap / Unicards / Quiver / Markdown / TS-JS 代码的唯一标准型与 SHA-256 canonicalHash（支持传入 content/input 或 Vault 相对路径 relPath）。',
      inputSchema: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['auto', 'unimap', 'unicards', 'quiver', 'markdown', 'code'],
            description: '目标模态类型（省略或 auto 时自动推断）',
          },
          content: { type: 'string', description: '原始文本内容（Markdown / 源码 / .um / .mmd）' },
          input: { description: '结构化输入对象或数组（MindMapDocument / UmFile / 卡片数组 / Quiver）' },
          relPath: { type: 'string', description: 'Vault 相对路径（省略 content/input 时从 Vault 读取）' },
          language: { type: 'string', enum: ['ts', 'js'], description: '源码语言（仅 kind=code 有效，默认 ts）' },
          level: { type: 'string', enum: ['L1', 'L2', 'L3'], description: '规范化层级（默认 L3）' },
          defaultOrdering: {
            type: 'string',
            enum: ['unordered', 'ordered'],
            description: 'Unimap 分支默认序策略（默认 unordered）',
          },
          includeDeckScope: { type: 'boolean', description: 'Unicards 是否保留牌组作用域（默认 false）' },
          includeGraph: { type: 'boolean', description: '是否在结果中附带提取的范畴图（默认 false）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const kind = optString(args, 'kind') as CanonicalKind | 'auto' | undefined;
        const level = optString(args, 'level') as CanonicalLevel | undefined;
        const language = optString(args, 'language') as 'ts' | 'js' | undefined;
        const defaultOrdering = optString(args, 'defaultOrdering') as
          | 'unordered'
          | 'ordered'
          | undefined;
        return await client.pointer.canonicalize({
          kind,
          content: optString(args, 'content'),
          input: args.input,
          relPath: optString(args, 'relPath'),
          language,
          level,
          defaultOrdering,
          includeDeckScope: optBoolean(args, 'includeDeckScope'),
          includeGraph: optBoolean(args, 'includeGraph'),
        });
      },
    },
    {
      name: 'union_pointer_find_equivalent',
      namespace: 'pointer',
      access: 'read',
      description: '按 canonicalHash、已有 Pointer ID/别名或给定内容/Vault 路径检索全部语义等价的 Pointer 节点。',
      inputSchema: {
        type: 'object',
        properties: {
          canonicalHash: { type: 'string', description: '待查询的 64 位 SHA-256 canonicalHash' },
          idOrAlias: { type: 'string', description: '已有 Pointer ID 或外部 URI 别名（读取其 canonicalHash）' },
          relPath: { type: 'string', description: 'Vault 相对路径（先计算标准型再查等价节点）' },
          content: { type: 'string', description: '原始文本（先计算标准型再查等价节点）' },
          kind: {
            type: 'string',
            enum: ['auto', 'unimap', 'unicards', 'quiver', 'markdown', 'code'],
            description: '模态类型（当提供 content/input 时使用）',
          },
          language: { type: 'string', enum: ['ts', 'js'], description: '源码语言（仅 kind=code）' },
          level: { type: 'string', enum: ['L1', 'L2', 'L3'], description: '规范化层级（默认 L3）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.pointer.findEquivalent({
          canonicalHash: optString(args, 'canonicalHash'),
          idOrAlias: optString(args, 'idOrAlias'),
          relPath: optString(args, 'relPath'),
          content: optString(args, 'content'),
          kind: optString(args, 'kind') as CanonicalKind | 'auto' | undefined,
          language: optString(args, 'language') as 'ts' | 'js' | undefined,
          level: optString(args, 'level') as CanonicalLevel | undefined,
        });
      },
    },

    // =========================================================================
    // 2. Vault & Map Subengine
    // =========================================================================
    {
      name: 'union_vault_list',
      namespace: 'vault',
      access: 'read',
      description: '列出当前活跃 Vault 中的导图文件清单（可指定相对子目录 dir）。',
      inputSchema: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '可选 Vault 相对子目录路径（缺省为根目录）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.vault.list({ dir: optString(args, 'dir') });
      },
    },
    {
      name: 'union_vault_read',
      namespace: 'vault',
      access: 'read',
      description: '读取 Vault 中指定导图文件（.um / .olook / .mmd）的结构化文档内容。',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: '导图相对路径，例如 docs/overview.um' },
        },
        required: ['file'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.vault.read({ file: reqString(args, 'file') });
      },
    },
    {
      name: 'union_vault_write',
      namespace: 'vault',
      access: 'write',
      description: '向 Vault 写入或更新导图文件（原子落盘并返回内容哈希）。',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: '导图相对路径，例如 notes/plan.um' },
          document: { type: 'object', description: 'UmFile 包装或 MindMapDocument 文档对象', additionalProperties: true },
        },
        required: ['file', 'document'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const file = reqString(args, 'file');
        const document = optObject(args, 'document');
        if (!document) {
          throw new Error('参数 `document` 必须为对象');
        }
        return await client.vault.write({ file, document });
      },
    },
    {
      name: 'union_vault_sync_pointers',
      namespace: 'vault',
      access: 'write',
      description: '将当前 Vault 目录树与文件同步对齐至 Pointer Kernel（目录 → vault.dir compose，文件 → vault.file + SHA-256 重命名自愈）。',
      inputSchema: {
        type: 'object',
        properties: {
          ignore: { type: 'array', items: { type: 'string' }, description: '额外忽略的目录名或相对路径' },
          replaceDefaultIgnore: { type: 'boolean', description: '是否用 ignore 替换默认忽略规则（默认 false 合并）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.vault.syncPointers({
          ignore: optStringArray(args, 'ignore'),
          replaceDefaultIgnore: optBoolean(args, 'replaceDefaultIgnore'),
        });
      },
    },
    {
      name: 'union_vault_categorize_file',
      namespace: 'vault',
      access: 'write',
      description: '对 Vault 内文件（.md / .ts / .tsx / .js / .mjs / .um / .mmd）执行语法范畴化与标准型计算，写入 vault.file 节点的 canonical_hash 并物化 Symbol/Section 子图与语义边。',
      inputSchema: {
        type: 'object',
        properties: {
          relPath: { type: 'string', description: 'Vault 相对文件路径，例如 notes/arch.md 或 src/index.ts' },
          level: { type: 'string', enum: ['L1', 'L2', 'L3'], description: '规范化层级（默认 L3）' },
          defaultOrdering: {
            type: 'string',
            enum: ['unordered', 'ordered'],
            description: 'Unimap 分支默认序策略（默认 unordered）',
          },
          syncIfMissing: { type: 'boolean', description: '若尚无 vault.file Pointer 是否自动先同步 Vault（默认 true）' },
        },
        required: ['relPath'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.vault.categorizeFile({
          relPath: reqString(args, 'relPath'),
          level: optString(args, 'level') as CanonicalLevel | undefined,
          defaultOrdering: optString(args, 'defaultOrdering') as
            | 'unordered'
            | 'ordered'
            | undefined,
          syncIfMissing: optBoolean(args, 'syncIfMissing'),
        });
      },
    },

    // =========================================================================
    // 3. Dataset Subengine
    // =========================================================================
    {
      name: 'union_dataset_list',
      namespace: 'dataset',
      access: 'read',
      description: '按分类列出当前 Vault 下的 Unidataset 数据集列表。',
      inputSchema: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: [...DATASET_CATEGORIES],
            description: '数据集分类：tables / graphs / docs / code / literature / web / materials / mixed',
          },
        },
        required: ['category'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.dataset.list({ category: reqString(args, 'category') });
      },
    },
    {
      name: 'union_dataset_read',
      namespace: 'dataset',
      access: 'read',
      description: '按分类与 ID 读取单个 Unidataset 数据集的完整 JSON 内容。',
      inputSchema: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: [...DATASET_CATEGORIES],
            description: '数据集分类',
          },
          id: { type: 'string', description: '数据集 ID' },
        },
        required: ['category', 'id'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const category = reqString(args, 'category');
        const id = reqString(args, 'id');
        try {
          return await client.dataset.read({ category, id });
        } catch (err) {
          // 向下兼容尚未挂载 dataset.read 的旧版 UniEngine Server
          if (err instanceof GatewayClientError && err.code === 'METHOD_NOT_FOUND') {
            const list = await client.dataset.list({ category });
            const matched = list.find((item) => {
              if (!item || typeof item !== 'object') return false;
              const obj = item as { id?: unknown; meta?: { id?: unknown } };
              return obj.id === id || obj.meta?.id === id;
            });
            if (matched !== undefined) return matched;
            throw new GatewayClientError('NOT_FOUND', `数据集不存在: ${category}/${id}`);
          }
          throw err;
        }
      },
    },
    {
      name: 'union_dataset_save',
      namespace: 'dataset',
      access: 'write',
      description: '保存或更新指定分类与 ID 的 Unidataset 数据集。',
      inputSchema: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: [...DATASET_CATEGORIES],
            description: '数据集分类',
          },
          id: { type: 'string', description: '数据集 ID' },
          data: { description: '要保存的完整 JSON 数据载荷' },
        },
        required: ['category', 'id', 'data'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const category = reqString(args, 'category');
        const id = reqString(args, 'id');
        if (args.data === undefined) {
          throw new Error('参数 `data` 必填');
        }
        return await client.dataset.save({ category, id, data: args.data });
      },
    },
    {
      name: 'union_dataset_sync_zotero',
      namespace: 'dataset',
      access: 'write',
      description: '将本地 Zotero 文献库同步为 Union PapersDataset（Local API 优先，未启动自动降级 sqlite 直读）。',
      inputSchema: {
        type: 'object',
        properties: {
          collection: { type: 'string', description: '可选 Zotero 分类名称' },
          limit: { type: 'integer', minimum: 1, description: '可选最大同步文献条数' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.dataset.syncZotero({
          collection: optString(args, 'collection'),
          limit: optNumber(args, 'limit'),
        });
      },
    },

    // =========================================================================
    // 4. Cards Subengine（Unicards 间隔重复记忆卡）
    // =========================================================================
    {
      name: 'union_cards_list_decks',
      namespace: 'cards',
      access: 'read',
      description: '列出当前 Vault 下所有记忆卡牌组及层级汇总统计（new / learning / due / total）。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.cards.listDecks();
      },
    },
    {
      name: 'union_cards_upsert_deck',
      namespace: 'cards',
      access: 'write',
      description: '创建或更新记忆卡牌组（支持 Parent::Child 层级自动补齐祖先牌组）。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '可选已有牌组 ID' },
          name: { type: 'string', description: '牌组名称，支持 Parent::Child 层级路径' },
          dailyNewLimit: { type: 'integer', minimum: 0, description: '每日新卡上限' },
          dailyReviewLimit: { type: 'integer', minimum: 0, description: '每日复习上限' },
          desiredRetention: { type: 'number', minimum: 0.7, maximum: 0.99, description: 'FSRS 目标记忆保留率' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.cards.upsertDeck({
          id: optString(args, 'id'),
          name: reqString(args, 'name'),
          dailyNewLimit: optNumber(args, 'dailyNewLimit'),
          dailyReviewLimit: optNumber(args, 'dailyReviewLimit'),
          desiredRetention: optNumber(args, 'desiredRetention'),
        });
      },
    },
    {
      name: 'union_cards_search',
      namespace: 'cards',
      access: 'read',
      description: '按 Anki 查询语法、牌组 ID 或讲义 ID 检索记忆卡片列表。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '可选检索表达式（如 tag:rust lecture:CS101 is:due）' },
          deckId: { type: 'string', description: '可选限定牌组 ID' },
          lectureId: { type: 'string', description: '可选限定讲义 ID（含子讲义）' },
          limit: { type: 'integer', minimum: 1, description: '可选最大返回条数' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.cards.listCards({
          query: optString(args, 'query'),
          deckId: optString(args, 'deckId'),
          lectureId: optString(args, 'lectureId'),
          limit: optNumber(args, 'limit'),
        });
      },
    },
    {
      name: 'union_cards_due',
      namespace: 'cards',
      access: 'read',
      description: '获取当前待复习卡片队列（含正反面渲染内容与 1..4 评分间隔预览）。',
      inputSchema: {
        type: 'object',
        properties: {
          deckId: { type: 'string', description: '可选限定牌组 ID' },
          lectureId: { type: 'string', description: '可选限定讲义 ID（含子讲义）' },
          limit: { type: 'integer', minimum: 1, description: '可选队列条数上限' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.cards.getQueue({
          deckId: optString(args, 'deckId'),
          lectureId: optString(args, 'lectureId'),
          limit: optNumber(args, 'limit'),
        });
      },
    },
    {
      name: 'union_cards_add_note',
      namespace: 'cards',
      access: 'write',
      description: '添加或更新一条记忆卡笔记并自动生成卡片；支持传 lectureIds 归属讲义（省略 deckId/deckName 时默认使用底层牌组），或传 deckId / deckName。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '可选已有 Note ID（提供时执行更新）' },
          modelId: { type: 'string', description: '笔记模板 ID（默认 "basic"，可选 basic / basic-reversed / cloze 或自定义模型 ID）' },
          deckId: { type: 'string', description: '可选目标牌组 ID（缺省时使用默认牌组）' },
          deckName: { type: 'string', description: '可选目标牌组名称（缺省 deckId 时自动 upsertDeck 获取/创建牌组）' },
          lectureIds: { type: 'array', items: { type: 'string' }, description: '可选归属讲义 ID 列表（M:N）' },
          fields: {
            type: 'object',
            description: '笔记字段键值映射，例如 { "Front": "问题", "Back": "答案" }',
            additionalProperties: { type: 'string' },
          },
          tags: { type: 'array', items: { type: 'string' }, description: '可选标签列表' },
          sourcePointer: { type: 'string', description: '可选溯源 Pointer ID 或 URI' },
        },
        required: ['fields'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const fieldsObj = optObject(args, 'fields');
        if (!fieldsObj) {
          throw new Error('参数 `fields` 必须为字符串键值对象');
        }
        const fields: Record<string, string> = {};
        for (const [k, v] of Object.entries(fieldsObj)) {
          fields[k] = typeof v === 'string' ? v : String(v ?? '');
        }
        let deckId = optString(args, 'deckId');
        const deckName = optString(args, 'deckName');
        const lectureIds = optStringArray(args, 'lectureIds');
        if (!deckId && deckName) {
          const deck = await client.cards.upsertDeck({ name: deckName });
          deckId = deck.id;
        }
        const modelId = optString(args, 'modelId') ?? 'basic';
        return await client.cards.upsertNote({
          id: optString(args, 'id'),
          modelId,
          ...(deckId ? { deckId } : {}),
          ...(lectureIds !== undefined ? { lectureIds } : {}),
          fields,
          tags: optStringArray(args, 'tags'),
          sourcePointer: optString(args, 'sourcePointer'),
        });
      },
    },
    {
      name: 'union_cards_answer',
      namespace: 'cards',
      access: 'write',
      description: '对指定记忆卡提交 FSRS 复习评分（1=Again / 2=Hard / 3=Good / 4=Easy）并返回更新后调度状态与下一张待复习卡片。',
      inputSchema: {
        type: 'object',
        properties: {
          cardId: { type: 'string', description: '卡片 ID' },
          rating: { type: 'integer', enum: [1, 2, 3, 4], description: '评分：1(Again) 2(Hard) 3(Good) 4(Easy)' },
          elapsedMs: { type: 'number', minimum: 0, description: '可选本次作答耗时（毫秒）' },
        },
        required: ['cardId', 'rating'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const cardId = reqString(args, 'cardId');
        const rating = optNumber(args, 'rating');
        if (rating !== 1 && rating !== 2 && rating !== 3 && rating !== 4) {
          throw new Error('参数 `rating` 必须为 1 / 2 / 3 / 4');
        }
        return await client.cards.answer({
          cardId,
          rating,
          elapsedMs: optNumber(args, 'elapsedMs'),
        });
      },
    },
    {
      name: 'union_cards_stats',
      namespace: 'cards',
      access: 'read',
      description: '查询记忆卡学习统计（今日复习数、记忆保留率、状态分布与热力图，可按牌组或讲义过滤）。',
      inputSchema: {
        type: 'object',
        properties: {
          deckId: { type: 'string', description: '可选限定牌组 ID' },
          lectureId: { type: 'string', description: '可选限定讲义 ID（含子讲义）' },
          days: { type: 'integer', minimum: 1, description: '可选统计窗口天数' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.cards.stats({
          deckId: optString(args, 'deckId'),
          lectureId: optString(args, 'lectureId'),
          days: optNumber(args, 'days'),
        });
      },
    },
    {
      name: 'union_anki_info',
      namespace: 'anki',
      access: 'read',
      description: '查询 UniAnki 后端引擎元信息（anki-native 版本、collection.anki2 路径、FSRS 状态、牌组/笔记/卡片总数）。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.anki.backendInfo();
      },
    },
    {
      name: 'union_anki_list_decks',
      namespace: 'anki',
      access: 'read',
      description: '列出当前 Anki 集合中的所有牌组及到期统计（newCount / learningCount / dueCount / totalCount）。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.anki.listDecks();
      },
    },
    {
      name: 'union_anki_lecture_list',
      namespace: 'anki',
      access: 'read',
      description: '列出当前 UniAnki 集合中的所有讲义（Lectures）及 FSRS 到期统计与笔记数量。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.anki.listLectures();
      },
    },
    {
      name: 'union_anki_lecture_upsert',
      namespace: 'anki',
      access: 'write',
      description: '创建或更新 UniAnki 讲义（支持 Parent::Child 层级名、description、sourcePointer 与 FSRS 限额配置）。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '可选已有讲义 ID（提供时执行更新/重命名）' },
          name: { type: 'string', description: '讲义名称，支持 Parent::Child 层级路径' },
          description: { type: 'string', description: '可选讲义简介' },
          sourcePointer: { type: 'string', description: '可选源指针（vault:// / ptr:... / unimap://）' },
          dailyNewLimit: { type: 'integer', minimum: 0, description: '每日新卡上限' },
          dailyReviewLimit: { type: 'integer', minimum: 0, description: '每日复习上限' },
          desiredRetention: { type: 'number', minimum: 0.7, maximum: 0.99, description: 'FSRS 目标保留率' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.anki.upsertLecture({
          id: optString(args, 'id'),
          name: reqString(args, 'name'),
          description: optString(args, 'description'),
          sourcePointer: optString(args, 'sourcePointer'),
          dailyNewLimit: optNumber(args, 'dailyNewLimit'),
          dailyReviewLimit: optNumber(args, 'dailyReviewLimit'),
          desiredRetention: optNumber(args, 'desiredRetention'),
        });
      },
    },
    {
      name: 'union_anki_model_list',
      namespace: 'anki',
      access: 'read',
      description: '列出当前 UniAnki 支持的全部笔记类型与卡片模板（含内置与自定义 NoteType）。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.anki.listModels();
      },
    },
    {
      name: 'union_anki_model_upsert',
      namespace: 'anki',
      access: 'write',
      description: '创建或更新自定义 Anki 笔记类型（NoteType）及卡片正反面模板与 CSS。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '可选自定义模型 ID/slug（不可覆盖 basic / basic-reversed / cloze）' },
          name: { type: 'string', description: '笔记类型名称' },
          type: { type: 'string', enum: ['standard', 'cloze'], description: '模型类型（默认 standard）' },
          fields: { type: 'array', items: { type: 'string' }, minItems: 1, description: '有序字段名列表（至少 1 个）' },
          templates: {
            type: 'array',
            minItems: 1,
            description: '卡片模板列表（每项含 front / back 及可选 name）',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                front: { type: 'string' },
                back: { type: 'string' },
              },
              required: ['front', 'back'],
              additionalProperties: false,
            },
          },
          css: { type: 'string', description: '可选卡片样式 CSS' },
        },
        required: ['name', 'fields', 'templates'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const fields = optStringArray(args, 'fields');
        if (!fields || fields.length === 0) {
          throw new Error('参数 `fields` 必须为非空字符串数组');
        }
        if (!Array.isArray(args.templates) || args.templates.length === 0) {
          throw new Error('参数 `templates` 必须为非空数组');
        }
        const rawType = optString(args, 'type');
        const type = rawType === 'cloze' ? 'cloze' : rawType === 'standard' || rawType === undefined ? 'standard' : (() => {
          throw new Error("参数 `type` 必须为 'standard' 或 'cloze'");
        })();
        return await client.anki.upsertModel({
          id: optString(args, 'id'),
          name: reqString(args, 'name'),
          type,
          fields,
          templates: args.templates as Array<{ name?: string; front: string; back: string }>,
          css: optString(args, 'css'),
        });
      },
    },
    {
      name: 'union_anki_import_apkg',
      namespace: 'anki',
      access: 'write',
      description: '导入 .apkg 标准 Anki 牌组包到当前 UniAnki 集合（并同步更新 PointerKernel 索引）。',
      inputSchema: {
        type: 'object',
        properties: {
          filePath: { type: 'string', description: '.apkg 文件路径（绝对路径或 Vault 相对路径）' },
        },
        required: ['filePath'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.anki.importApkg({ filePath: reqString(args, 'filePath') });
      },
    },
    {
      name: 'union_anki_export_apkg',
      namespace: 'anki',
      access: 'write',
      description: '将当前 UniAnki 集合或指定牌组导出为标准 .apkg 包（默认写入非纳管 productRoot）。',
      inputSchema: {
        type: 'object',
        properties: {
          outPath: { type: 'string', description: '可选输出路径（相对 productRoot 或绝对路径）' },
          deckId: { type: 'string', description: '可选限定导出牌组 ID' },
          includeScheduling: { type: 'boolean', description: '是否包含调度历史（默认 true）' },
          includeMedia: { type: 'boolean', description: '是否包含媒体文件（默认 false）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.anki.exportApkg({
          outPath: optString(args, 'outPath'),
          deckId: optString(args, 'deckId'),
          includeScheduling: optBoolean(args, 'includeScheduling'),
          includeMedia: optBoolean(args, 'includeMedia'),
        });
      },
    },

    // =========================================================================
    // 5. Office Subengine（LibreOffice 后端）
    // =========================================================================
    {
      name: 'union_office_health',
      namespace: 'office',
      access: 'read',
      description: '探测 UniEngine Office 后端（LibreOffice）健康状态、二进制版本、UNO 可用性与支持格式矩阵。',
      inputSchema: {
        type: 'object',
        properties: {
          sofficePath: { type: 'string', description: '可选显式 soffice 路径' },
          force: { type: 'boolean', description: '是否绕过缓存强制重新探测' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.office.health({
          sofficePath: optString(args, 'sofficePath'),
          force: optBoolean(args, 'force'),
        });
      },
    },
    {
      name: 'union_office_inspect',
      namespace: 'office',
      access: 'read',
      description: '结构化检视 Office 文档（Word / Excel / PowerPoint / ODF / CSV / TXT），提取标题、段落、表格或幻灯片要点。',
      inputSchema: {
        type: 'object',
        properties: {
          fileName: { type: 'string', description: '文件名（需含扩展名，如 report.docx / data.csv）' },
          path: { type: 'string', description: '服务端可读文件路径（与 contentBase64 二选一）' },
          contentBase64: { type: 'string', description: '文件 Base64 内容（与 path 二选一）' },
          sofficePath: { type: 'string', description: '可选显式 soffice 路径' },
          timeoutMs: { type: 'integer', minimum: 1000, description: '可选超时毫秒数' },
        },
        required: ['fileName'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.office.inspect({
          fileName: reqString(args, 'fileName'),
          path: optString(args, 'path'),
          contentBase64: optString(args, 'contentBase64'),
          sofficePath: optString(args, 'sofficePath'),
          timeoutMs: optNumber(args, 'timeoutMs'),
        });
      },
    },
    {
      name: 'union_office_convert',
      namespace: 'office',
      access: 'execute',
      description: '经由 LibreOffice 后端将 Office 文档转换为目标格式（pdf / docx / xlsx / pptx / html / txt / csv / png 等）。',
      inputSchema: {
        type: 'object',
        properties: {
          fileName: { type: 'string', description: '源文件名（含扩展名）' },
          targetFormat: {
            type: 'string',
            enum: [...OFFICE_TARGET_FORMATS],
            description: '目标转换格式',
          },
          path: { type: 'string', description: '服务端可读源文件路径（与 contentBase64 二选一）' },
          contentBase64: { type: 'string', description: '源文件 Base64 内容（与 path 二选一）' },
          sofficePath: { type: 'string', description: '可选显式 soffice 路径' },
          timeoutMs: { type: 'integer', minimum: 1000, description: '可选超时毫秒数' },
        },
        required: ['fileName', 'targetFormat'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.office.convert({
          fileName: reqString(args, 'fileName'),
          targetFormat: reqString(args, 'targetFormat') as OfficeTargetFormat,
          path: optString(args, 'path'),
          contentBase64: optString(args, 'contentBase64'),
          sofficePath: optString(args, 'sofficePath'),
          timeoutMs: optNumber(args, 'timeoutMs'),
        });
      },
    },
    {
      name: 'union_office_parse',
      namespace: 'office',
      access: 'read',
      description: '纯 JS 结构化解析 Office 文档（.docx / .xlsx / .pptx / .csv / .odt / .rtf，零 LibreOffice 依赖），提取标题、段落、章节、工作表、幻灯片与纯文本摘要。',
      inputSchema: {
        type: 'object',
        properties: {
          filePath: { type: 'string', description: 'Vault 内相对路径（或 vault:// / unidoc:// URI）或服务端可读安全绝对路径（与 contentBase64 二选一）' },
          contentBase64: { type: 'string', description: '可选文件 Base64 内容（与 filePath 二选一）' },
          fileName: { type: 'string', description: '文件名（仅提供 contentBase64 时必填；提供 filePath 时可省略）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const filePath = optString(args, 'filePath');
        const contentBase64 = optString(args, 'contentBase64');
        const fileName = optString(args, 'fileName');
        if (!filePath && !contentBase64) {
          throw new Error('必须提供 `filePath` 或 `contentBase64` 之一');
        }
        return await client.office.parseDocument({
          filePath,
          contentBase64,
          fileName,
          indexToPointers: false,
        });
      },
    },
    {
      name: 'union_office_index_pointers',
      namespace: 'office',
      access: 'write',
      description: '解析 Office 文档并通过 Pointer Kernel / Vault Kernel 注册为 `office.doc` 节点（绑定 `unidoc://<relPath>` / `vault://<relPath>` 别名）及 `office.section` / `office.sheet` / `office.slide` 子图，支持 `decompose` 与 SQL/Cypher 检索复用。',
      inputSchema: {
        type: 'object',
        properties: {
          filePath: { type: 'string', description: 'Vault 内相对路径（或 vault:// / unidoc:// URI）或服务端可读安全绝对路径' },
          contentBase64: { type: 'string', description: '可选文件 Base64 内容（缺省时按 filePath 读取）' },
          fileName: { type: 'string', description: '可选显式文件名（含扩展名）' },
        },
        required: ['filePath'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.office.indexToPointers({
          filePath: reqString(args, 'filePath'),
          contentBase64: optString(args, 'contentBase64'),
          fileName: optString(args, 'fileName'),
        });
      },
    },

    // =========================================================================
    // 6. Agents & Memory Subengine
    // =========================================================================
    {
      name: 'union_agents_dispatch',
      namespace: 'agents',
      access: 'execute',
      description: '向 UniEngine 内部受控 Agent 系统派发任务实例（实例化声明式 Agent 规格并注册遥测会话）。',
      inputSchema: {
        type: 'object',
        properties: {
          typeName: { type: 'string', description: 'Agent 规格类型名，如 CodingWorker / ResearchWorker' },
          objective: { type: 'string', description: '任务目标摘要' },
          prompt: { type: 'string', description: '可选完整提示词' },
          driver: { type: 'string', enum: ['pi-agent'], description: '可选启用 pi-agent 驱动' },
          awaitRun: { type: 'boolean', description: 'driver 模式下是否等待运行完成（默认 true）' },
        },
        required: ['typeName'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const driver = optString(args, 'driver');
        return await client.agents.dispatch({
          typeName: reqString(args, 'typeName'),
          objective: optString(args, 'objective'),
          prompt: optString(args, 'prompt'),
          driver: driver === 'pi-agent' ? 'pi-agent' : undefined,
          awaitRun: optBoolean(args, 'awaitRun'),
        });
      },
    },
    {
      name: 'union_agents_status',
      namespace: 'agents',
      access: 'read',
      description: '查询指定内部 Agent 实例的实时运行状态、当前目标与最近执行摘要。',
      inputSchema: {
        type: 'object',
        properties: {
          agentId: { type: 'string', description: 'Agent 实例 ID' },
        },
        required: ['agentId'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.agents.getStatus({ agentId: reqString(args, 'agentId') });
      },
    },
    {
      name: 'union_agents_memory_query',
      namespace: 'agents',
      access: 'read',
      description: '检索 Union Agent 通信与长期记忆库（支持全文、正则、ID 或发送方/可见性过滤）。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '按精确记忆条目 ID 查询' },
          textSearch: { type: 'string', description: '关键词全文搜索' },
          regexPattern: { type: 'string', description: '正则表达式匹配' },
          filter: {
            type: 'object',
            description: '结构化过滤条件（senderId / receiverId / visibility / isGoalOrTodo / status / includeArchived）',
            properties: {
              senderId: { type: 'string' },
              receiverId: { type: 'string' },
              visibility: { type: 'string', enum: ['private', 'peer', 'public'] },
              isGoalOrTodo: { type: 'boolean' },
              includeArchived: { type: 'boolean' },
              status: { type: 'string', enum: ['ACTIVE', 'ARCHIVED', 'LOST_BUFFER'] },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const query: Record<string, unknown> = {};
        const id = optString(args, 'id');
        const textSearch = optString(args, 'textSearch');
        const regexPattern = optString(args, 'regexPattern');
        const filter = optObject(args, 'filter');
        if (id !== undefined) query.id = id;
        if (textSearch !== undefined) query.textSearch = textSearch;
        if (regexPattern !== undefined) query.regexPattern = regexPattern;
        if (filter !== undefined) query.filter = filter;
        return await client.db.queryMemory(query);
      },
    },
    {
      name: 'union_agents_memory_write',
      namespace: 'agents',
      access: 'write',
      description: '向 Union Agent 通信与长期记忆库写入一条结构化记忆或协作消息。',
      inputSchema: {
        type: 'object',
        properties: {
          senderId: { type: 'string', description: '发送者标识（如 external-agent / mcp-client）' },
          receiverId: { type: 'string', description: '可选接收者标识' },
          topic: { type: 'string', description: '记忆主题' },
          content: { type: 'string', description: '记忆正文内容' },
          visibility: { type: 'string', enum: ['private', 'peer', 'public'], description: '可见性级别（默认 public）' },
          tags: { type: 'array', items: { type: 'string' }, description: '可选标签列表' },
          metadata: { type: 'object', description: '可选扩展元数据对象', additionalProperties: true },
        },
        required: ['senderId', 'topic', 'content'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const payload: Record<string, unknown> = {
          senderId: reqString(args, 'senderId'),
          topic: reqString(args, 'topic'),
          content: typeof args.content === 'string' ? args.content : String(args.content ?? ''),
        };
        const receiverId = optString(args, 'receiverId');
        const visibility = optString(args, 'visibility');
        const tags = optStringArray(args, 'tags');
        const metadata = optObject(args, 'metadata');
        if (receiverId !== undefined) payload.receiverId = receiverId;
        if (visibility !== undefined) payload.visibility = visibility;
        if (tags !== undefined) payload.tags = tags;
        if (metadata !== undefined) payload.metadata = metadata;
        return await client.db.writeMemory(payload);
      },
    },
    {
      name: 'union_agents_meta_list',
      namespace: 'agents',
      access: 'read',
      description:
        '列出所有 Session Meta-Operations 逻辑会话槽位（Slot/Epoch 监督树）；若传入 slotId 则返回该 Slot 详情、活跃/归档 Epoch 与监督事件日志。',
      inputSchema: {
        type: 'object',
        properties: {
          slotId: { type: 'string', description: '可选 Slot ID；省略时返回全局 Slot 列表' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const slotId = optString(args, 'slotId');
        if (slotId) {
          return await client.agents.metaGetSlot({ slotId });
        }
        return await client.agents.metaListSlots({});
      },
    },
    {
      name: 'union_agents_meta_spawn',
      namespace: 'agents',
      access: 'execute',
      description:
        '创建新的不可变纪元 SessionSlot（支持可选 parentSlotId 建立 Actor 监督关系、自定义模型/环境 spec 与 restartPolicy）。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '会话槽位名称' },
          parentSlotId: { type: 'string', description: '可选父 Slot ID（建立 SUPERVISES 监督边）' },
          spec: {
            type: 'object',
            description: '可选不可变会话规格（model / env / systemPrompt）',
            additionalProperties: true,
          },
          restartPolicy: {
            type: 'object',
            description: '可选监督重启策略（strategy: one_for_one|temporary, maxRestarts, windowMs）',
            additionalProperties: true,
          },
        },
        required: ['name'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.agents.metaSpawnSlot({
          name: reqString(args, 'name'),
          parentSlotId: optString(args, 'parentSlotId'),
          spec: optObject(args, 'spec') as MetaSessionSpecPatch | undefined,
          restartPolicy: optObject(args, 'restartPolicy') as Partial<MetaRestartPolicy> | undefined,
        });
      },
    },
    {
      name: 'union_agents_meta_deliver',
      namespace: 'agents',
      access: 'execute',
      description:
        '按 3 级紧急度（immediate 立刻打断 / step 步末 steer 插队 / turn 轮末 followUp 排队）向目标 SessionSlot 投递消息；TRANSITIONING 期间自动缓冲至邮箱不丢消息。',
      inputSchema: {
        type: 'object',
        properties: {
          slotId: { type: 'string', description: '目标 Slot ID' },
          content: { type: 'string', description: '投递消息内容' },
          urgency: {
            type: 'string',
            enum: ['immediate', 'step', 'turn'],
            description: '投递紧急度（默认 turn）',
          },
          role: { type: 'string', description: '可选消息角色（user / steer / system）' },
          sender: { type: 'string', description: '可选发送方标识' },
          stepDelayMs: { type: 'integer', minimum: 0, description: '可选模拟步耗时（ms）' },
          awaitRun: { type: 'boolean', description: '是否等待本轮执行完成再返回（默认 false）' },
        },
        required: ['slotId', 'content'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.agents.metaDeliver({
          slotId: reqString(args, 'slotId'),
          content: reqString(args, 'content'),
          urgency: optString(args, 'urgency') as MetaUrgency | undefined,
          role: optString(args, 'role') as MetaMessageRole | undefined,
          sender: optString(args, 'sender'),
          stepDelayMs: optNumber(args, 'stepDelayMs'),
          awaitRun: optBoolean(args, 'awaitRun'),
        });
      },
    },
    {
      name: 'union_agents_meta_stop',
      namespace: 'agents',
      access: 'execute',
      description:
        '按 3 级紧急度（immediate 强停 / step 步末写检查点停 / turn 轮末停）停止目标 SessionSlot 当前执行并等待彻底停机。',
      inputSchema: {
        type: 'object',
        properties: {
          slotId: { type: 'string', description: '目标 Slot ID' },
          urgency: {
            type: 'string',
            enum: ['immediate', 'step', 'turn'],
            description: '终止紧急度（默认 step）',
          },
          reason: { type: 'string', description: '可选停止原因' },
        },
        required: ['slotId'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.agents.metaStop({
          slotId: reqString(args, 'slotId'),
          urgency: optString(args, 'urgency') as MetaUrgency | undefined,
          reason: optString(args, 'reason'),
        });
      },
    },
    {
      name: 'union_agents_meta_transform',
      namespace: 'agents',
      access: 'execute',
      description:
        '对 SessionSlot 执行原子属性变换流水线（TRANSITIONING 过渡锁 → stop → compact(identity/agentic/pointer_fold) → 归档旧 Epoch → 生成新 Epoch + SUPERSEDES 边 → 排空邮箱）。',
      inputSchema: {
        type: 'object',
        properties: {
          slotId: { type: 'string', description: '目标 Slot ID' },
          specPatch: {
            type: 'object',
            description: '目标规格补丁（model / env / systemPrompt）',
            additionalProperties: true,
          },
          stopUrgency: {
            type: 'string',
            enum: ['immediate', 'step', 'turn'],
            description: '停机紧急度（默认 step）',
          },
          compactStrategy: {
            type: 'string',
            enum: ['identity', 'agentic', 'pointer_fold'],
            description: '上下文压缩策略（默认 agentic）',
          },
          compactInstructions: { type: 'string', description: '可选压缩指令' },
          actor: {
            type: 'string',
            enum: ['user', 'supervisor', 'self', 'pid0'],
            description: '操作发起方（self 提权需 approved=true）',
          },
          approved: { type: 'boolean', description: '是否已获人工审批' },
        },
        required: ['slotId', 'specPatch'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.agents.metaTransform({
          slotId: reqString(args, 'slotId'),
          specPatch: (optObject(args, 'specPatch') ?? {}) as MetaSessionSpecPatch,
          stopUrgency: optString(args, 'stopUrgency') as MetaUrgency | undefined,
          compactStrategy: optString(args, 'compactStrategy') as MetaCompactStrategy | undefined,
          compactInstructions: optString(args, 'compactInstructions'),
          actor: optString(args, 'actor') as MetaActor | undefined,
          approved: optBoolean(args, 'approved'),
        });
      },
    },
    {
      name: 'union_agents_meta_fork',
      namespace: 'agents',
      access: 'execute',
      description:
        '从任意已有 Slot（活跃 Epoch）或历史归档 Epoch 无损复制新会话槽位，写入 FORKED_FROM 血缘边且完全不改变原会话。',
      inputSchema: {
        type: 'object',
        properties: {
          sourceId: { type: 'string', description: '源 Slot ID 或 Epoch ID（支持已归档旧 Epoch）' },
          name: { type: 'string', description: '新会话名称' },
          parentSlotId: { type: 'string', description: '可选新父 Slot ID' },
          specPatch: {
            type: 'object',
            description: '可选规格微调补丁',
            additionalProperties: true,
          },
          compactStrategy: {
            type: 'string',
            enum: ['identity', 'agentic', 'pointer_fold'],
            description: '复制上下文压缩策略（默认 identity）',
          },
          compactInstructions: { type: 'string', description: '可选压缩指令' },
        },
        required: ['sourceId'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.agents.metaFork({
          sourceId: reqString(args, 'sourceId'),
          name: optString(args, 'name'),
          parentSlotId: optString(args, 'parentSlotId'),
          specPatch: optObject(args, 'specPatch') as MetaSessionSpecPatch | undefined,
          compactStrategy: optString(args, 'compactStrategy') as MetaCompactStrategy | undefined,
          compactInstructions: optString(args, 'compactInstructions'),
        });
      },
    },
    {
      name: 'union_agents_meta_pid0_status',
      namespace: 'agents',
      access: 'read',
      description:
        '查询 PID 0 零依赖看门狗健康报告（全局 Slot/Epoch 统计、崩溃数、Actor 监督树拓扑与最近监督事件）。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.agents.metaPid0Status({});
      },
    },
    {
      name: 'union_agent_dsh_info',
      namespace: 'agents',
      access: 'read',
      description:
        '只读查询官方 @deepseek-ai/dsh 微内核运行时状态（activeSlot、Blue/Green 槽位健康度、dshVersion、profile 与 fallback 状态）。',
      inputSchema: {
        type: 'object',
        properties: {
          slot: {
            type: 'string',
            enum: ['slot-a', 'slot-b'],
            description: '可选指定槽位执行探活（省略时返回全局 DSH 状态快照）',
          },
          probe: {
            type: 'boolean',
            description: '是否强制触发即时 --version 探活（默认 false）',
          },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const slot = optString(args, 'slot') as DshSlotId | undefined;
        const probe = optBoolean(args, 'probe');
        if (slot || probe) {
          return await client.agents.meta.dshProbe({
            slot,
            force: probe ?? true,
          });
        }
        return await client.agents.meta.dshInfo({});
      },
    },
    {
      name: 'union_agent_tree_um',
      namespace: 'agents',
      access: 'read',
      description:
        '只读导出当前 SessionMetaEngine Actor 监督树为 2 空格缩进的 .um 大纲文本（附带 slot:<id> 锚点注释与计数）。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.agents.meta.exportSupervisionUm({});
      },
    },
    // ---- agents.dsh.*（DSH 微内核管理面，只读子集） ----
    // 说明：经由泛型 client.call(ns, method) 调用，避免依赖 @uni/gateway-client 新增的
    // client.agents.dsh 类型化 API（工作树中 node_modules 可能解析到旧版 dist）。
    {
      name: 'union_agent_dsh_status',
      namespace: 'agents',
      access: 'read',
      description:
        '只读查询 DSH 微内核管理状态（dshVersion、dshHome、activeSlot、profile、patchPath 与 slot-a/slot-b 双槽探测结果）；旧版引擎自动回退 agents.meta.dshInfo。',
      inputSchema: {
        type: 'object',
        properties: {
          force: { type: 'boolean', description: '是否强制重新探测双槽（默认 false）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const force = optBoolean(args, 'force');
        try {
          return await client.call('agents.dsh', 'status', force ? { force: true } : {});
        } catch (e) {
          const code = (e as { code?: unknown } | null)?.code;
          if (code !== 'METHOD_NOT_FOUND') throw e;
          return await client.call('agents.meta', 'dshInfo', {});
        }
      },
    },
    {
      name: 'union_agent_dsh_doctor',
      namespace: 'agents',
      access: 'read',
      description: '只读运行 DSH 微内核自检（agents.dsh.doctor），返回 { ok, checks: [{ name, ok, detail }] }。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.call('agents.dsh', 'doctor', {});
      },
    },
    {
      name: 'union_agent_dsh_presets_list',
      namespace: 'agents',
      access: 'read',
      description:
        '只读列出 DSH Agent 预设（agents.dsh.presets.list）：{ presets: [{ id, name, description, model, skills, plugins, mcpServers, tools }], defaultId, patchPath }。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.call('agents.dsh.presets', 'list', {});
      },
    },
    {
      name: 'union_agent_dsh_skills_list',
      namespace: 'agents',
      access: 'read',
      description: '只读列出 DSH 可用技能（agents.dsh.skills.list）：{ skills: [{ name, description, source, path }] }。',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: '可选工作区根目录（附加扫描工作区级技能）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const workspaceRoot = optString(args, 'workspaceRoot');
        return await client.call('agents.dsh.skills', 'list', workspaceRoot ? { workspaceRoot } : {});
      },
    },

    // =========================================================================
    // 7. PTC Subengine（程序化工具调用与受控代码执行）
    // =========================================================================
    {
      name: 'union_ptc_execute',
      namespace: 'ptc',
      access: 'execute',
      description: '在 UniEngine PTC MatrixRunner 中执行受控代码切片（支持 node / python / bash，受超时与安全规则约束）。',
      inputSchema: {
        type: 'object',
        properties: {
          language: { type: 'string', enum: [...PTC_LANGUAGES], description: '执行语言：node / python / bash' },
          code: { type: 'string', description: '待执行源代码字符串' },
          stateful: { type: 'boolean', description: '是否关联常驻会话池（默认 false）' },
          batch: { type: 'boolean', description: '是否批处理切片标记（默认 false）' },
          sessionId: { type: 'string', description: '可选常驻会话 ID' },
          timeoutMs: { type: 'integer', minimum: 1, maximum: 60000, description: '执行超时毫秒数（默认 10000，上限 60000）' },
        },
        required: ['language', 'code'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const language = reqString(args, 'language') as PtcLanguage;
        if (!PTC_LANGUAGES.includes(language)) {
          throw new Error(`参数 \`language\` 必须为 ${PTC_LANGUAGES.join(' / ')} 之一`);
        }
        return await client.ptc.execute({
          language,
          code: reqString(args, 'code'),
          stateful: optBoolean(args, 'stateful'),
          batch: optBoolean(args, 'batch'),
          blocking: true,
          sessionId: optString(args, 'sessionId'),
          timeoutMs: optNumber(args, 'timeoutMs'),
        });
      },
    },
    {
      name: 'union_ptc_health',
      namespace: 'ptc',
      access: 'read',
      description: '检查 UniEngine PTC 执行器健康状态（node / python / bash 运行时可用性、活跃会话与超时限制）。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.ptc.health();
      },
    },

    // =========================================================================
    // 8. Quote Subengine（文献解析、引用格式化、摘录沉淀与 BibTeX 导出）
    // =========================================================================
    {
      name: 'union_quote_resolve_doi',
      namespace: 'quote',
      access: 'read',
      description: '经 UniEngine Web Kernel 调用 Crossref API 解析 DOI，返回标准化论文元数据（标题、作者、年份、期刊/会议、DOI、URL、摘要、citeKey）。',
      inputSchema: {
        type: 'object',
        properties: {
          doi: { type: 'string', description: 'DOI 标识符或 https://doi.org/... 链接' },
        },
        required: ['doi'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.quote.resolveDoi({ doi: reqString(args, 'doi') });
      },
    },
    {
      name: 'union_quote_resolve_arxiv',
      namespace: 'quote',
      access: 'read',
      description: '经 UniEngine Web Kernel 调用 arXiv Atom API 解析论文元数据，返回标准化 QuotePaperInput。',
      inputSchema: {
        type: 'object',
        properties: {
          arxivId: { type: 'string', description: 'arXiv ID、arxiv:... 前缀或 https://arxiv.org/abs/... 链接' },
        },
        required: ['arxivId'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.quote.resolveArxiv({ arxivId: reqString(args, 'arxivId') });
      },
    },
    {
      name: 'union_quote_format_citation',
      namespace: 'quote',
      access: 'read',
      description: '按指定学术样式（bibtex / apa / ieee / mla / chicago / gbt7714）格式化论文引用；支持直接传入 paper 对象或已索引论文的 paperIdOrAlias。',
      inputSchema: {
        type: 'object',
        properties: {
          paper: QUOTE_PAPER_INPUT_SCHEMA,
          paperIdOrAlias: {
            type: 'string',
            description: '已索引论文的 Pointer ID（ptr:...）或别名（doi:... / arxiv:... / unipapers://...）',
          },
          style: {
            type: 'string',
            enum: [...QUOTE_CITATION_STYLES],
            description: '引用样式：bibtex / apa / ieee / mla / chicago / gbt7714',
          },
        },
        required: ['style'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const style = reqString(args, 'style') as QuoteCitationStyle;
        if (!QUOTE_CITATION_STYLES.includes(style)) {
          throw new Error(`参数 \`style\` 必须为 ${QUOTE_CITATION_STYLES.join(' / ')} 之一`);
        }
        const paper = optObject(args, 'paper') as QuotePaperInput | undefined;
        const paperIdOrAlias = optString(args, 'paperIdOrAlias');
        if (!paper && !paperIdOrAlias) {
          throw new Error('必须提供 `paper` 或 `paperIdOrAlias` 之一');
        }
        return await client.quote.formatCitation({
          paper,
          paperIdOrAlias,
          style,
        });
      },
    },
    {
      name: 'union_quote_create_excerpt',
      namespace: 'quote',
      access: 'write',
      description: '创建文献摘录原子节点（quote.excerpt）并通过 Pointer Kernel compose 归属到对应论文节点（quote.paper）下，支持跨 map/card/office 复用与 whereUsed 溯源。',
      inputSchema: {
        type: 'object',
        properties: {
          paper: QUOTE_PAPER_INPUT_SCHEMA,
          paperIdOrAlias: {
            type: 'string',
            description: '已有论文 Pointer ID 或别名（与 paper 二选一或同时传入以幂等补全元数据）',
          },
          quoteText: { type: 'string', description: '摘录原文内容（必填）' },
          note: { type: 'string', description: '可选阅读批注或评论' },
          page: { oneOf: [{ type: 'string' }, { type: 'number' }], description: '可选页码标签' },
          color: { type: 'string', description: '可选高亮颜色（如 #ffd400）' },
          tags: { type: 'array', items: { type: 'string' }, description: '可选标签列表' },
          alias: { type: 'string', description: '可选摘录外部 URI 别名' },
          aliases: { type: 'array', items: { type: 'string' }, description: '可选摘录外部 URI 别名列表' },
          locator: { type: 'string', description: '可选细粒度定位锚点（如 PDF 批注 key 或章节位置）' },
        },
        required: ['quoteText'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const paper = optObject(args, 'paper') as QuotePaperInput | undefined;
        const paperIdOrAlias = optString(args, 'paperIdOrAlias');
        if (!paper && !paperIdOrAlias) {
          throw new Error('必须提供 `paper` 或 `paperIdOrAlias` 之一');
        }
        const page =
          typeof args.page === 'number' || typeof args.page === 'string'
            ? args.page
            : args.page === undefined || args.page === null
              ? undefined
              : (() => {
                  throw new Error('参数 `page` 必须为字符串或数字');
                })();
        return await client.quote.createExcerpt({
          paper,
          paperIdOrAlias,
          quoteText: reqString(args, 'quoteText'),
          note: optString(args, 'note'),
          page,
          color: optString(args, 'color'),
          tags: optStringArray(args, 'tags'),
          alias: optString(args, 'alias'),
          aliases: optStringArray(args, 'aliases'),
          locator: optString(args, 'locator'),
        });
      },
    },
    {
      name: 'union_quote_get_paper',
      namespace: 'quote',
      access: 'read',
      description: '按 Pointer ID 或别名（doi:/arxiv:/unipapers://）获取论文元数据并通过 Pointer Kernel decompose 展开其下全部摘录。',
      inputSchema: {
        type: 'object',
        properties: {
          idOrAlias: { type: 'string', description: '论文 Pointer ID（ptr:...）或别名' },
        },
        required: ['idOrAlias'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.quote.getPaper({ idOrAlias: reqString(args, 'idOrAlias') });
      },
    },
    {
      name: 'union_quote_list_excerpts',
      namespace: 'quote',
      access: 'read',
      description: '检索文献摘录列表（可按所属论文 Pointer ID/别名、全文关键词 query 与条数上限 limit 过滤）。',
      inputSchema: {
        type: 'object',
        properties: {
          paperIdOrAlias: { type: 'string', description: '可选限定论文 Pointer ID 或别名' },
          query: { type: 'string', description: '可选摘录/批注/标题/标签模糊检索关键词' },
          limit: { type: 'integer', minimum: 1, description: '可选最大返回条数' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.quote.listExcerpts({
          paperIdOrAlias: optString(args, 'paperIdOrAlias'),
          query: optString(args, 'query'),
          limit: optNumber(args, 'limit'),
        });
      },
    },
    {
      name: 'union_quote_export_bibtex',
      namespace: 'quote',
      access: 'write',
      description: '导出 BibTeX 文本；当提供 targetVaultPath 时通过 Vault Kernel 原子落盘至 Vault（按保守边界策略归类为 write）。',
      inputSchema: {
        type: 'object',
        properties: {
          paperIds: {
            type: 'array',
            items: { type: 'string' },
            description: '可选指定导出的论文 Pointer ID 或别名列表（缺省导出全部已索引论文）',
          },
          targetVaultPath: {
            type: 'string',
            description: '可选 Vault 相对目标路径（如 references.bib），提供时经 Vault Kernel 原子写入',
          },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.quote.exportBibtex({
          paperIds: optStringArray(args, 'paperIds'),
          targetVaultPath: optString(args, 'targetVaultPath'),
        });
      },
    },
    {
      name: 'union_pointer_list_projections',
      namespace: 'pointer',
      access: 'read',
      description: '列出指定 Pointer ID 或外部 URI 别名当前可用的多态投影视图列表及默认推荐投影。',
      inputSchema: {
        type: 'object',
        properties: {
          idOrAlias: { type: 'string', description: 'Pointer ID（ptr:...）或外部 URI 别名' },
        },
        required: ['idOrAlias'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.pointer.listProjections({
          idOrAlias: reqString(args, 'idOrAlias'),
        });
      },
    },
    {
      name: 'union_pointer_project',
      namespace: 'pointer',
      access: 'read',
      description: '将指定 Pointer 按目标多态投影视图（badge / card / tree / table / code / citation / graph / cards / markdown）进行只读实时投影渲染。',
      inputSchema: {
        type: 'object',
        properties: {
          idOrAlias: { type: 'string', description: 'Pointer ID（ptr:...）或外部 URI 别名' },
          projection: {
            type: 'string',
            enum: [...POLYMORPHIC_PROJECTIONS],
            description: '目标投影视图（省略时使用该 Pointer 类型的默认投影）',
          },
          params: {
            type: 'object',
            description: '可选投影参数（例如 depth）',
            additionalProperties: true,
          },
        },
        required: ['idOrAlias'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const projection = optString(args, 'projection') as PolymorphicProjection | undefined;
        if (projection !== undefined && !POLYMORPHIC_PROJECTIONS.includes(projection)) {
          throw new Error(`参数 \`projection\` 必须为 ${POLYMORPHIC_PROJECTIONS.join(' / ')} 之一`);
        }
        return await client.pointer.project({
          idOrAlias: reqString(args, 'idOrAlias'),
          projection,
          params: optObject(args, 'params'),
        });
      },
    },

    // =========================================================================
    // 9. Product Export Subengine（非纳管终端产物目录与静态固化）
    // =========================================================================
    {
      name: 'union_product_info',
      namespace: 'product',
      access: 'read',
      description: '查询当前实例非纳管终端产物目录（productRoot）与工作区根目录元信息及产物计数。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.product.info();
      },
    },
    {
      name: 'union_product_list',
      namespace: 'product',
      access: 'read',
      description: '列出非纳管终端产物目录（productRoot）下指定相对子目录的静态产物条目。',
      inputSchema: {
        type: 'object',
        properties: {
          relDir: { type: 'string', description: '可选相对子目录路径（缺省为 productRoot 根目录）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.product.list({ relDir: optString(args, 'relDir') });
      },
    },
    {
      name: 'union_product_bake',
      namespace: 'product',
      access: 'write',
      description: '将动态 Pointer 或含 pointerRef 的导图求值固化（bake）为自包含静态产物并写入非纳管 productRoot。',
      inputSchema: {
        type: 'object',
        properties: {
          targetType: {
            type: 'string',
            enum: ['pointer', 'unimap_file', 'unimap_doc', 'workspace_file'],
            description: '固化目标类型：pointer / unimap_file / unimap_doc / workspace_file',
          },
          target: { type: 'string', description: '目标 Pointer ID/别名 或 Vault 导图/文件相对路径' },
          idOrAlias: { type: 'string', description: 'targetType=pointer 时的 Pointer ID/别名' },
          file: { type: 'string', description: 'targetType=unimap_file 或 workspace_file 时的 Vault 相对路径' },
          document: {
            type: 'object',
            description: 'targetType=unimap_doc 时的导图文档对象',
            additionalProperties: true,
          },
          projection: {
            type: 'string',
            enum: [...POLYMORPHIC_PROJECTIONS],
            description: '可选覆盖多态投影模态',
          },
          params: {
            type: 'object',
            description: '可选投影参数',
            additionalProperties: true,
          },
          format: {
            type: 'string',
            enum: [...PRODUCT_BAKE_FORMATS],
            description: '输出格式：markdown / mermaid / json / html（默认 markdown）',
          },
          outRelPath: {
            type: 'string',
            description: '可选相对 productRoot 的输出文件路径',
          },
          writeManifest: {
            type: 'boolean',
            description: '是否同步写出同级 .manifest.json 清单文件（默认 false）',
          },
          strict: {
            type: 'boolean',
            description: '遇到未解析 pointerRef 或陈旧/冲突 Unidit 绑定时是否严格报错（默认 false）',
          },
          refreshBindings: {
            type: 'boolean',
            description: 'workspace_file 烘焙前是否先自动刷新绑定（默认 false）',
          },
          stripUniditMarkers: {
            type: 'boolean',
            description: '是否在输出产物中剥离 Track 2 Unidit 槽位定界符（默认 true）',
          },
        },
        required: ['targetType'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const targetType = reqString(args, 'targetType') as
          | 'pointer'
          | 'unimap_file'
          | 'unimap_doc'
          | 'workspace_file';
        if (
          targetType !== 'pointer' &&
          targetType !== 'unimap_file' &&
          targetType !== 'unimap_doc' &&
          targetType !== 'workspace_file'
        ) {
          throw new Error('参数 `targetType` 必须为 pointer / unimap_file / unimap_doc / workspace_file 之一');
        }
        const format = optString(args, 'format') as ProductBakeFormat | undefined;
        if (format !== undefined && !PRODUCT_BAKE_FORMATS.includes(format)) {
          throw new Error(`参数 \`format\` 必须为 ${PRODUCT_BAKE_FORMATS.join(' / ')} 之一`);
        }
        const projection = optString(args, 'projection') as PolymorphicProjection | undefined;
        if (projection !== undefined && !POLYMORPHIC_PROJECTIONS.includes(projection)) {
          throw new Error(`参数 \`projection\` 必须为 ${POLYMORPHIC_PROJECTIONS.join(' / ')} 之一`);
        }
        return await client.product.bake({
          targetType,
          target: optString(args, 'target'),
          idOrAlias: optString(args, 'idOrAlias'),
          file: optString(args, 'file'),
          document: optObject(args, 'document'),
          projection,
          params: optObject(args, 'params'),
          format,
          outRelPath: optString(args, 'outRelPath'),
          writeManifest: optBoolean(args, 'writeManifest'),
          strict: optBoolean(args, 'strict'),
          refreshBindings: optBoolean(args, 'refreshBindings'),
          stripUniditMarkers: optBoolean(args, 'stripUniditMarkers'),
        });
      },
    },

    // =========================================================================
    // 10. Unidit Sidecar & Binding Subengine（跨制品多态片段绑定与 Unimap 集群传播）
    // =========================================================================
    {
      name: 'union_unidit_extract',
      namespace: 'unidit',
      access: 'read',
      description: '从指定 Pointer 或 Vault 文件（支持符号/标题/导图节点/行范围）抽离范畴原语、计算 canonicalHash，并可选投影为目标语法片段。',
      inputSchema: {
        type: 'object',
        properties: {
          pointerId: { type: 'string', description: '源 Pointer ID（ptr:...）' },
          idOrAlias: { type: 'string', description: '源 Pointer ID 或外部 URI 别名' },
          vaultRelPath: { type: 'string', description: 'Vault 相对路径' },
          symbol: { type: 'string', description: 'TS/JS AST 符号路径（如 AuthService#verifyToken）' },
          heading: { type: 'string', description: 'Markdown 标题路径（如 Architecture > Auth）' },
          nodeId: { type: 'string', description: 'Unimap 导图节点 ID' },
          startLine: { type: 'integer', minimum: 1, description: '可选起始行号（1-based）' },
          endLine: { type: 'integer', minimum: 1, description: '可选结束行号（1-based）' },
          targetSyntax: { type: 'string', enum: [...UNIDIT_TARGET_SYNTAXES], description: '可选目标语法投影格式' },
          projection: { type: 'string', description: '可选投影模式（如 badge / code / markdown）' },
          params: { type: 'object', description: '可选投影参数', additionalProperties: true },
          level: { type: 'string', enum: ['L1', 'L2', 'L3'], description: '规范化层级（默认 L3）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.unidit.extract({
          pointerId: optString(args, 'pointerId'),
          idOrAlias: optString(args, 'idOrAlias'),
          vaultRelPath: optString(args, 'vaultRelPath'),
          symbol: optString(args, 'symbol'),
          heading: optString(args, 'heading'),
          nodeId: optString(args, 'nodeId'),
          startLine: optNumber(args, 'startLine'),
          endLine: optNumber(args, 'endLine'),
          targetSyntax: optString(args, 'targetSyntax') as UniditTargetSyntax | undefined,
          projection: optString(args, 'projection'),
          params: optObject(args, 'params'),
          level: optString(args, 'level') as 'L1' | 'L2' | 'L3' | undefined,
        });
      },
    },
    {
      name: 'union_unidit_list_bindings',
      namespace: 'unidit',
      access: 'read',
      description: '查询集中式 Sidecar（unidit_bindings）中的跨制品绑定契约列表。',
      inputSchema: {
        type: 'object',
        properties: {
          dstFilePointerId: { type: 'string', description: '按目标文件 Pointer ID 过滤' },
          dstRelPath: { type: 'string', description: '按目标文件 Vault 相对路径过滤' },
          srcPointerId: { type: 'string', description: '按源原语 Pointer ID 过滤' },
          status: { type: 'string', enum: [...UNIDIT_BINDING_STATUSES], description: '按状态过滤' },
          policy: { type: 'string', enum: [...UNIDIT_BINDING_POLICIES], description: '按同步策略过滤' },
          includeDetached: { type: 'boolean', description: '是否包含已解除（detached）绑定' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.unidit.listBindings({
          dstFilePointerId: optString(args, 'dstFilePointerId'),
          dstRelPath: optString(args, 'dstRelPath'),
          srcPointerId: optString(args, 'srcPointerId'),
          status: optString(args, 'status') as UniditBindingStatus | undefined,
          policy: optString(args, 'policy') as UniditBindingPolicy | undefined,
          includeDetached: optBoolean(args, 'includeDetached'),
        });
      },
    },
    {
      name: 'union_unidit_check_stale',
      namespace: 'unidit',
      access: 'read',
      description: '基于 canonical_hash 对指定绑定、目标文件或全库执行语义陈旧与冲突检测（L1/L2 排版重构抗噪）。',
      inputSchema: {
        type: 'object',
        properties: {
          bindingId: { type: 'string', description: '可选单个绑定 ID' },
          dstRelPath: { type: 'string', description: '可选目标文件 Vault 相对路径' },
          dstFilePointerId: { type: 'string', description: '可选目标文件 Pointer ID' },
          srcPointerId: { type: 'string', description: '可选源原语 Pointer ID' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.unidit.checkStale({
          bindingId: optString(args, 'bindingId'),
          dstRelPath: optString(args, 'dstRelPath'),
          dstFilePointerId: optString(args, 'dstFilePointerId'),
          srcPointerId: optString(args, 'srcPointerId'),
        });
      },
    },
    {
      name: 'union_unidit_export_sidecar',
      namespace: 'unidit',
      access: 'read',
      description: '将集中式 Sidecar 绑定契约与快照导出为确定性 JSON 清单（供审阅、迁移或归档）。',
      inputSchema: {
        type: 'object',
        properties: {
          dstRelPath: { type: 'string', description: '可选目标文件 Vault 相对路径' },
          dstFilePointerId: { type: 'string', description: '可选目标文件 Pointer ID' },
          includeDetached: { type: 'boolean', description: '是否包含 detached 绑定（默认 true）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.unidit.exportSidecar({
          dstRelPath: optString(args, 'dstRelPath'),
          dstFilePointerId: optString(args, 'dstFilePointerId'),
          includeDetached: optBoolean(args, 'includeDetached'),
        });
      },
    },
    {
      name: 'union_unidit_list_clusters',
      namespace: 'unidit',
      access: 'read',
      description: '列出当前 Vault 内全部 .um 导图 `data.ref` 构成的连通集群（Union-Find cluster groups）与节点策略状态。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.unidit.listClusters();
      },
    },
    {
      name: 'union_unidit_bind',
      namespace: 'unidit',
      access: 'write',
      description: '创建跨制品活态绑定（写入 kernels.db 与 PointerKernel BINDS_FROM/BINDS_TO），将源原语投影落盘至目标文件并保存离线快照。',
      inputSchema: {
        type: 'object',
        properties: {
          srcPointerId: { type: 'string', description: '源 Pointer ID' },
          srcIdOrAlias: { type: 'string', description: '源 Pointer ID 或别名' },
          srcVaultRelPath: { type: 'string', description: '源 Vault 文件相对路径' },
          symbol: { type: 'string', description: '源 TS/JS 符号路径' },
          heading: { type: 'string', description: '源 Markdown 标题路径' },
          nodeId: { type: 'string', description: '源 Unimap 节点 ID' },
          startLine: { type: 'integer', minimum: 1, description: '可选源起始行号' },
          endLine: { type: 'integer', minimum: 1, description: '可选源结束行号' },
          dstRelPath: { type: 'string', description: '目标 Vault 文件相对路径（必填）' },
          dstSyntax: { type: 'string', enum: [...UNIDIT_TARGET_SYNTAXES], description: '目标文件语法类型' },
          anchorMode: { type: 'string', enum: ['semantic', 'slot'], description: '锚定轨道：semantic / slot（默认 slot）' },
          anchorSpec: { type: 'object', description: '可选显式锚点描述符', additionalProperties: true },
          projection: { type: 'string', description: '可选投影模式' },
          projectionParams: { type: 'object', description: '可选投影参数', additionalProperties: true },
          policy: { type: 'string', enum: [...UNIDIT_BINDING_POLICIES], description: '更新策略（默认 one-way-manual）' },
          slotId: { type: 'string', description: '可选自定义槽位 ID（anchorMode=slot）' },
          applyToFile: { type: 'boolean', description: '是否将投影文本写入目标文件（默认 true）' },
        },
        required: ['dstRelPath'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.unidit.bind({
          srcPointerId: optString(args, 'srcPointerId'),
          srcIdOrAlias: optString(args, 'srcIdOrAlias'),
          srcVaultRelPath: optString(args, 'srcVaultRelPath'),
          symbol: optString(args, 'symbol'),
          heading: optString(args, 'heading'),
          nodeId: optString(args, 'nodeId'),
          startLine: optNumber(args, 'startLine'),
          endLine: optNumber(args, 'endLine'),
          dstRelPath: reqString(args, 'dstRelPath'),
          dstSyntax: optString(args, 'dstSyntax') as UniditTargetSyntax | undefined,
          anchorMode: optString(args, 'anchorMode') as UniditAnchorMode | undefined,
          anchorSpec: optObject(args, 'anchorSpec') as never,
          projection: optString(args, 'projection'),
          projectionParams: optObject(args, 'projectionParams'),
          policy: optString(args, 'policy') as UniditBindingPolicy | undefined,
          slotId: optString(args, 'slotId'),
          applyToFile: optBoolean(args, 'applyToFile'),
        });
      },
    },
    {
      name: 'union_unidit_sync',
      namespace: 'unidit',
      access: 'write',
      description: '执行上游到目标文件的重投影同步刷新（支持 dryRun 预览与 force 强制覆盖冲突）。',
      inputSchema: {
        type: 'object',
        properties: {
          bindingId: { type: 'string', description: '可选单个绑定 ID' },
          dstRelPath: { type: 'string', description: '可选目标文件 Vault 相对路径' },
          dstFilePointerId: { type: 'string', description: '可选目标文件 Pointer ID' },
          dryRun: { type: 'boolean', description: '仅预览不落盘（默认 false）' },
          force: { type: 'boolean', description: '遇到 conflict 时强制覆写（默认 false）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.unidit.sync({
          bindingId: optString(args, 'bindingId'),
          dstRelPath: optString(args, 'dstRelPath'),
          dstFilePointerId: optString(args, 'dstFilePointerId'),
          dryRun: optBoolean(args, 'dryRun'),
          force: optBoolean(args, 'force'),
        });
      },
    },
    {
      name: 'union_unidit_push_back',
      namespace: 'unidit',
      access: 'write',
      description: '执行可逆透镜回写（仅限 policy=two-way-lens 且可逆的原语/投影），将目标端编辑结构化写回源文档或源导图。',
      inputSchema: {
        type: 'object',
        properties: {
          bindingId: { type: 'string', description: '绑定 ID（必填）' },
          editedFragment: { type: 'string', description: '可选已编辑片段文本（省略时从目标文件锚点读取）' },
          dryRun: { type: 'boolean', description: '仅预览不修改源文件（默认 false）' },
        },
        required: ['bindingId'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.unidit.pushBack({
          bindingId: reqString(args, 'bindingId'),
          editedFragment: optString(args, 'editedFragment'),
          dryRun: optBoolean(args, 'dryRun'),
        });
      },
    },
    {
      name: 'union_unidit_detach',
      namespace: 'unidit',
      access: 'write',
      description: '解除 Unidit 绑定契约（置为 detached），保留目标文件静态正文并清理 Track 2 槽位定界符。',
      inputSchema: {
        type: 'object',
        properties: {
          bindingId: { type: 'string', description: '绑定 ID（必填）' },
          stripSlotMarkers: { type: 'boolean', description: '是否一并剥离目标文件中的槽位标记（默认 true）' },
        },
        required: ['bindingId'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.unidit.detach({
          bindingId: reqString(args, 'bindingId'),
          stripSlotMarkers: optBoolean(args, 'stripSlotMarkers'),
        });
      },
    },
    {
      name: 'union_unidit_propagate_unimap',
      namespace: 'unidit',
      access: 'write',
      description: '触发服务端 Unimap cluster 负载传播（按权威节点与每成员绑定策略同步 .um / .olook 跨导图引用）。',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: '源 .um / .olook 文件 Vault 相对路径' },
          docId: { type: 'string', description: '源导图文档 ID' },
          authorNodeId: { type: 'string', description: '可选显式指定权威节点 ID' },
          dryRun: { type: 'boolean', description: '仅模拟传播结果不写盘（默认 false）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.unidit.propagateUnimap({
          file: optString(args, 'file'),
          docId: optString(args, 'docId'),
          authorNodeId: optString(args, 'authorNodeId'),
          dryRun: optBoolean(args, 'dryRun'),
        });
      },
    },
    {
      name: 'union_unidit_list_shelf',
      namespace: 'unidit',
      access: 'read',
      description: '列出持久化 Unidit 双层暂存架（current / pinned / all）中的条目，按更新时间倒序排列。',
      inputSchema: {
        type: 'object',
        properties: {
          tier: {
            type: 'string',
            enum: ['current', 'pinned', 'all'],
            description: '可选过滤层级：current / pinned / all（默认 all）',
          },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.unidit.listShelf({
          tier: optString(args, 'tier') as UniditShelfTier | 'all' | undefined,
        });
      },
    },
    {
      name: 'union_unidit_stage_shelf',
      namespace: 'unidit',
      access: 'write',
      description: '向持久化 Unidit 双层暂存架（unidit_shelf）写入或去重更新一个条目。',
      inputSchema: {
        type: 'object',
        properties: {
          tier: {
            type: 'string',
            enum: ['current', 'pinned'],
            description: '目标层级（默认 current）',
          },
          kind: { type: 'string', description: '条目类型（如 unimap.node / code.function / md.heading）' },
          label: { type: 'string', description: '显示标签（为空时按 docName/relPath/nodeId/pointerId/kind 兜底）' },
          pointerId: { type: 'string', description: '可选 Pointer ID' },
          docId: { type: 'string', description: '可选文档 ID' },
          docName: { type: 'string', description: '可选文档名称' },
          nodeId: { type: 'string', description: '可选节点 ID' },
          relPath: { type: 'string', description: '可选 Vault 相对路径' },
          scope: {
            type: 'string',
            enum: ['node', 'tree'],
            description: '引用作用域：node / tree（默认 node）',
          },
          nodeCount: { type: 'integer', description: '可选子树节点数' },
          previewText: { type: 'string', description: '可选预览文本' },
          meta: { type: 'object', description: '可选附加元数据', additionalProperties: true },
        },
        required: ['kind'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.unidit.stageShelf({
          tier: optString(args, 'tier') as UniditShelfTier | undefined,
          kind: reqString(args, 'kind'),
          label: optString(args, 'label') ?? '',
          pointerId: optString(args, 'pointerId'),
          docId: optString(args, 'docId'),
          docName: optString(args, 'docName'),
          nodeId: optString(args, 'nodeId'),
          relPath: optString(args, 'relPath'),
          scope: optString(args, 'scope') as UniditShelfScope | undefined,
          nodeCount: optNumber(args, 'nodeCount'),
          previewText: optString(args, 'previewText'),
          meta: optObject(args, 'meta'),
        });
      },
    },
    {
      name: 'union_unidit_pin_shelf',
      namespace: 'unidit',
      access: 'write',
      description: '将指定 Unidit 暂存架条目在 pinned（置顶常驻）与 current（当前暂存）之间切换。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Shelf 条目 ID（必填）' },
          pinned: { type: 'boolean', description: 'true 为置顶到 pinned，false 为降回 current（默认 true）' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.unidit.pinShelf({
          id: reqString(args, 'id'),
          pinned: optBoolean(args, 'pinned'),
        });
      },
    },
    {
      name: 'union_unidit_remove_shelf',
      namespace: 'unidit',
      access: 'write',
      description: '从持久化 Unidit 暂存架中删除指定 ID 的条目。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Shelf 条目 ID（必填）' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.unidit.removeShelf({
          id: reqString(args, 'id'),
        });
      },
    },

    // =========================================================================
    // 11. Materials Subengine（UniMaterials 复合原料库）
    // =========================================================================
    {
      name: 'union_material_search',
      namespace: 'materials',
      access: 'read',
      description: '复合分面检索 UniMaterials 原料库（支持关键词、assetTypes、triageStatuses、tagSlugs 与 includeSubtags 标签 DAG 传递闭包）。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词检索（匹配标题/作者/DOI/标签/批注）' },
          assetTypes: {
            type: 'array',
            items: {
              type: 'string',
              enum: ['paper', 'image', 'video', 'audio', 'pdf', 'webpage', 'code', 'document', 'font', 'archive', 'other'],
            },
            description: '资产类型过滤',
          },
          triageStatuses: {
            type: 'array',
            items: { type: 'string', enum: ['inbox', 'curated', 'archived'] },
            description: '收件箱整理状态过滤',
          },
          tagSlugs: { type: 'array', items: { type: 'string' }, description: '标签 slug 或名称列表' },
          includeSubtags: { type: 'boolean', description: '是否沿标签 DAG 展开后代子标签（默认 false）' },
          collectionId: { type: 'string', description: '按静态合集 ID 过滤' },
          minRating: { type: 'number', description: '最低评分 (0-5)' },
          yearFrom: { type: 'integer', description: '起始年份' },
          yearTo: { type: 'integer', description: '结束年份' },
          limit: { type: 'integer', minimum: 1, description: '最多返回条数' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.materials.search({
          query: optString(args, 'query'),
          assetTypes: optStringArray(args, 'assetTypes') as MaterialAssetType[] | undefined,
          triageStatuses: optStringArray(args, 'triageStatuses') as MaterialTriageStatus[] | undefined,
          tagSlugs: optStringArray(args, 'tagSlugs'),
          includeSubtags: optBoolean(args, 'includeSubtags'),
          collectionId: optString(args, 'collectionId'),
          minRating: optNumber(args, 'minRating'),
          yearFrom: optNumber(args, 'yearFrom'),
          yearTo: optNumber(args, 'yearTo'),
          limit: optNumber(args, 'limit'),
        });
      },
    },
    {
      name: 'union_material_get',
      namespace: 'materials',
      access: 'read',
      description: '获取单条 UniMaterials 原料的完整复合详情（含附件、批注、标签、合集与 whereUsed 引用溯源）。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Material Pointer ID 或 material://item/... 别名' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.materials.get({ id: reqString(args, 'id') });
      },
    },
    {
      name: 'union_material_tag_tree',
      namespace: 'materials',
      access: 'read',
      description: '获取 UniMaterials 标签 DAG 本体层次树（包含别名、父子关系与分组）。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.materials.tagTree();
      },
    },
    {
      name: 'union_material_ingest',
      namespace: 'materials',
      access: 'write',
      description: '向 UniMaterials 摄取新原料（支持 file / url / doi / arxiv / bibtex / ris / text / zotero），自动判重与聚类。',
      inputSchema: {
        type: 'object',
        properties: {
          sourceType: {
            type: 'string',
            enum: ['file', 'url', 'doi', 'arxiv', 'bibtex', 'ris', 'text', 'zotero'],
            description: '摄取来源类型',
          },
          payload: { type: 'string', description: '来源载荷（路径 / URL / DOI / arXiv ID / BibTeX / RIS / 文本）' },
          title: { type: 'string', description: '可选覆盖标题' },
          assetType: {
            type: 'string',
            enum: ['paper', 'image', 'video', 'audio', 'pdf', 'webpage', 'code', 'document', 'font', 'archive', 'other'],
            description: '可选显式资产类型',
          },
          collectionId: { type: 'string', description: '可选直接归属合集 ID' },
          tags: { type: 'array', items: { type: 'string' }, description: '可选直接打标列表' },
          triageStatus: { type: 'string', enum: ['inbox', 'curated', 'archived'], description: '初始状态（默认 inbox）' },
          meta: { type: 'object', description: '可选扩展元数据', additionalProperties: true },
        },
        required: ['sourceType', 'payload'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.materials.ingest({
          sourceType: reqString(args, 'sourceType') as MaterialIngestSourceType,
          payload: reqString(args, 'payload'),
          title: optString(args, 'title'),
          assetType: optString(args, 'assetType') as MaterialAssetType | undefined,
          collectionId: optString(args, 'collectionId'),
          tags: optStringArray(args, 'tags'),
          triageStatus: optString(args, 'triageStatus') as MaterialTriageStatus | undefined,
          meta: optObject(args, 'meta'),
        });
      },
    },
    {
      name: 'union_material_annotate',
      namespace: 'materials',
      access: 'write',
      description: '为 UniMaterials 原料添加细粒度批注或摘录（对 paper/pdf 自动镜像同步 quote.excerpt）。',
      inputSchema: {
        type: 'object',
        properties: {
          materialId: { type: 'string', description: '目标原料 ID（必填）' },
          targetAttachmentId: { type: 'string', description: '可选目标附件 ID' },
          quoteText: { type: 'string', description: '原文摘录文本' },
          note: { type: 'string', description: '用户批注笔记' },
          locator: {
            type: 'object',
            description: '位置锚点（page / quoteText / rect / timestampMs）',
            additionalProperties: true,
          },
          color: { type: 'string', description: '高亮颜色' },
          tags: { type: 'array', items: { type: 'string' }, description: '批注标签' },
        },
        required: ['materialId'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.materials.annotate({
          materialId: reqString(args, 'materialId'),
          targetAttachmentId: optString(args, 'targetAttachmentId'),
          quoteText: optString(args, 'quoteText'),
          note: optString(args, 'note'),
          locator: optObject(args, 'locator') as never,
          color: optString(args, 'color'),
          tags: optStringArray(args, 'tags'),
        });
      },
    },
    {
      name: 'union_material_tag_assign',
      namespace: 'materials',
      access: 'write',
      description: '为指定 UniMaterials 原料分配一个或多个标签（不存在的 slug/name 自动创建并关联 HAS_TAG 边）。',
      inputSchema: {
        type: 'object',
        properties: {
          itemId: { type: 'string', description: '目标原料 ID' },
          tagIdsOrSlugs: { type: 'array', items: { type: 'string' }, description: '标签 ID、slug 或名称列表' },
          createIfMissing: { type: 'boolean', description: '缺失时是否自动建标（默认 true）' },
        },
        required: ['itemId', 'tagIdsOrSlugs'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const tags = optStringArray(args, 'tagIdsOrSlugs');
        if (!tags || tags.length === 0) {
          throw new Error('参数 `tagIdsOrSlugs` 必须为非空字符串数组');
        }
        return await client.materials.tagAssign({
          itemId: reqString(args, 'itemId'),
          tagIdsOrSlugs: tags,
          createIfMissing: optBoolean(args, 'createIfMissing'),
        });
      },
    },
    {
      name: 'union_material_collection_add',
      namespace: 'materials',
      access: 'write',
      description: '将指定 UniMaterials 原料条目加入静态合集（PointerKernel.compose CONTAINS 归属）。',
      inputSchema: {
        type: 'object',
        properties: {
          collectionId: { type: 'string', description: '目标合集 ID 或名称' },
          itemIds: { type: 'array', items: { type: 'string' }, description: '要加入的原料 ID 列表' },
        },
        required: ['collectionId', 'itemIds'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const itemIds = optStringArray(args, 'itemIds');
        if (!itemIds || itemIds.length === 0) {
          throw new Error('参数 `itemIds` 必须为非空字符串数组');
        }
        return await client.materials.collectionAddItems({
          collectionId: reqString(args, 'collectionId'),
          itemIds,
        });
      },
    },
    {
      name: 'union_material_export_bib',
      namespace: 'materials',
      access: 'write',
      description: '将匹配的 UniMaterials 原料导出为 BibTeX / CSL-JSON / RIS / Markdown 参考文献，并可选写入 productRoot。',
      inputSchema: {
        type: 'object',
        properties: {
          itemIds: { type: 'array', items: { type: 'string' }, description: '可选原料 ID 列表' },
          collectionId: { type: 'string', description: '可选按合集导出' },
          format: {
            type: 'string',
            enum: ['bibtex', 'csl-json', 'ris', 'markdown'],
            description: '导出格式（默认 bibtex）',
          },
          outRelPath: { type: 'string', description: '可选写入 productRoot 的相对路径' },
          writeToProduct: { type: 'boolean', description: '是否写出到 productRoot（默认 false）' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const format = (optString(args, 'format') ?? 'bibtex') as
          | 'bibtex'
          | 'csl-json'
          | 'ris'
          | 'markdown';
        return await client.materials.exportBibliography({
          itemIds: optStringArray(args, 'itemIds'),
          collectionId: optString(args, 'collectionId'),
          format,
          outRelPath: optString(args, 'outRelPath'),
          writeToProduct: optBoolean(args, 'writeToProduct'),
        });
      },
    },
    {
      name: 'union_material_export_annotations',
      namespace: 'materials',
      access: 'write',
      description: '收集指定原料或 PDF 路径的全部批注与镜像摘录，编译为结构化批注产物并写入 productRoot。',
      inputSchema: {
        type: 'object',
        properties: {
          materialId: { type: 'string', description: '可选目标原料 ID' },
          pdfPath: { type: 'string', description: '可选目标 PDF 相对路径' },
          format: {
            type: 'string',
            enum: ['markdown', 'json', 'both'],
            description: '输出格式（默认 markdown）',
          },
          outRelPath: { type: 'string', description: '可选相对 productRoot 的输出路径' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.materials.exportAnnotationsProduct({
          materialId: optString(args, 'materialId'),
          pdfPath: optString(args, 'pdfPath'),
          format: optString(args, 'format') as 'markdown' | 'json' | 'both' | undefined,
          outRelPath: optString(args, 'outRelPath'),
        });
      },
    },
    // =========================================================================
    // UniLab Observability, Analytics & Notebook Engine
    // =========================================================================
    {
      name: 'union_lab_traces',
      namespace: 'lab',
      access: 'read',
      description: '查询 UniLab 工具调用与 PTC 执行轨迹（支持按 source / toolName / agentName / sessionId / ok 过滤）。',
      inputSchema: {
        type: 'object',
        properties: {
          source: { type: 'string', enum: ['ptc', 'agent_tool', 'mcp', 'notebook'], description: '轨迹来源过滤' },
          toolName: { type: 'string', description: '工具名称过滤' },
          agentName: { type: 'string', description: 'Agent 名称过滤' },
          slotId: { type: 'string', description: 'Session Slot ID 过滤' },
          sessionId: { type: 'string', description: 'PTC / Notebook 会话 ID 过滤' },
          ok: { type: 'boolean', description: '按成功/失败状态过滤' },
          search: { type: 'string', description: '关键词搜索' },
          limit: { type: 'number', description: '返回条数上限（默认 100）' },
          offset: { type: 'number', description: '分页偏移量' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.lab.listTraces({
          source: optString(args, 'source') as LabTraceSource | undefined,
          toolName: optString(args, 'toolName'),
          agentName: optString(args, 'agentName'),
          slotId: optString(args, 'slotId'),
          sessionId: optString(args, 'sessionId'),
          ok: optBoolean(args, 'ok'),
          search: optString(args, 'search'),
          limit: optNumber(args, 'limit'),
          offset: optNumber(args, 'offset'),
        });
      },
    },
    {
      name: 'union_lab_analytics',
      namespace: 'lab',
      access: 'read',
      description: '计算 UniLab 工具调用统计与性能分位指标（成功率、avg/p50/p95 耗时、按工具/Agent/来源分布）。',
      inputSchema: {
        type: 'object',
        properties: {
          source: { type: 'string', enum: ['ptc', 'agent_tool', 'mcp', 'notebook'], description: '轨迹来源过滤' },
          toolName: { type: 'string', description: '工具名称过滤' },
          agentName: { type: 'string', description: 'Agent 名称过滤' },
          slotId: { type: 'string', description: 'Session Slot ID 过滤' },
          sessionId: { type: 'string', description: '会话 ID 过滤' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.lab.analytics({
          source: optString(args, 'source') as LabTraceSource | undefined,
          toolName: optString(args, 'toolName'),
          agentName: optString(args, 'agentName'),
          slotId: optString(args, 'slotId'),
          sessionId: optString(args, 'sessionId'),
        });
      },
    },
    {
      name: 'union_lab_export_notebook',
      namespace: 'lab',
      access: 'write',
      description: '将过滤后的 UniLab 执行轨迹合成为标准 Jupyter .ipynb Notebook，写入 productRoot 或 workspaceRoot。',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: '按会话 ID 过滤' },
          slotId: { type: 'string', description: '按 Slot ID 过滤' },
          agentName: { type: 'string', description: '按 Agent 名称过滤' },
          source: { type: 'string', enum: ['ptc', 'agent_tool', 'mcp', 'notebook'], description: '按轨迹来源过滤' },
          outRelPath: { type: 'string', description: '输出 .ipynb 相对路径' },
          target: { type: 'string', enum: ['product', 'workspace'], description: '输出目标目录（默认 product）' },
          title: { type: 'string', description: 'Notebook 标题' },
          limit: { type: 'number', description: '包含的最大轨迹条数' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const target = optString(args, 'target');
        return await client.lab.exportTracesAsNotebook({
          sessionId: optString(args, 'sessionId'),
          slotId: optString(args, 'slotId'),
          agentName: optString(args, 'agentName'),
          source: optString(args, 'source') as LabTraceSource | undefined,
          outRelPath: optString(args, 'outRelPath'),
          target: target === 'workspace' || target === 'product' ? target : undefined,
          title: optString(args, 'title'),
          limit: optNumber(args, 'limit'),
        });
      },
    },
    {
      name: 'union_lab_execute_cell',
      namespace: 'lab',
      access: 'execute',
      description: '在常驻 IPython/PTC 会话中执行代码单元格，支持回写 .ipynb 文件并自动记录 notebook 轨迹。',
      inputSchema: {
        type: 'object',
        properties: {
          code: { type: 'string', description: '要执行的单元格代码' },
          language: { type: 'string', enum: PTC_LANGUAGES, description: '执行语言（默认 python）' },
          relPath: { type: 'string', description: '可选绑定并回写的工作区 .ipynb 相对路径' },
          sessionId: { type: 'string', description: '常驻内核会话 ID' },
          cellIndex: { type: 'number', description: '目标单元格索引（0-based）' },
          timeoutMs: { type: 'number', description: '执行超时毫秒数' },
        },
        required: ['code'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.lab.executeCell({
          code: reqString(args, 'code'),
          language: optString(args, 'language') as PtcLanguage | undefined,
          relPath: optString(args, 'relPath'),
          sessionId: optString(args, 'sessionId'),
          cellIndex: optNumber(args, 'cellIndex'),
          timeoutMs: optNumber(args, 'timeoutMs'),
        });
      },
    },

    // =========================================================================
    // UniDesign (Local-First SVG / Design Tokens / Penpot Bridge)
    // =========================================================================
    {
      name: 'union_design_list',
      namespace: 'design',
      access: 'read',
      description: 'List UniDesign files, or list pages/boards/components/tokenSets within a specified fileId.',
      inputSchema: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: 'Optional DesignFile ID to inspect contents of' },
          pageId: { type: 'string', description: 'Optional DesignPage ID filter for boards' },
          kind: {
            type: 'string',
            enum: ['files', 'pages', 'boards', 'components', 'tokens', 'all'],
            description: 'Entity kind to list (defaults to files when fileId is omitted, or all when fileId is provided)',
          },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const fileId = optString(args, 'fileId');
        const pageId = optString(args, 'pageId');
        const kind = optString(args, 'kind') ?? (fileId ? 'all' : 'files');
        if (kind === 'files') {
          return await client.design.fileList();
        }
        if (kind === 'pages') {
          if (!fileId) throw new Error('Parameter `fileId` is required when kind=pages');
          return await client.design.pageList({ fileId });
        }
        if (kind === 'boards') {
          return await client.design.boardList({ fileId, pageId });
        }
        if (kind === 'components') {
          return await client.design.componentList({ fileId });
        }
        if (kind === 'tokens') {
          return await client.design.tokensList({ fileId });
        }
        if (!fileId) {
          return { files: await client.design.fileList() };
        }
        const [file, pages, boards, components, tokenSets] = await Promise.all([
          client.design.fileGet({ idOrPtrOrAlias: fileId }),
          client.design.pageList({ fileId }),
          client.design.boardList({ fileId, pageId }),
          client.design.componentList({ fileId }),
          client.design.tokensList({ fileId }),
        ]);
        return { file, pages, boards, components, tokenSets };
      },
    },
    {
      name: 'union_design_inspect',
      namespace: 'design',
      access: 'read',
      description: 'Inspect a UniDesign board (optionally rendering SVG/CSS) or file by ID/pointer/alias.',
      inputSchema: {
        type: 'object',
        properties: {
          boardId: { type: 'string', description: 'DesignBoard ID, pointer ID, or alias' },
          fileId: { type: 'string', description: 'DesignFile ID, pointer ID, or alias (used when boardId is omitted)' },
          renderSvg: { type: 'boolean', description: 'Whether to render SVG and CSS for the board (default true)' },
          tokenSetId: { type: 'string', description: 'Optional token set ID/slug for SVG token resolution' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const boardId = optString(args, 'boardId');
        const fileId = optString(args, 'fileId');
        const renderSvg = optBoolean(args, 'renderSvg') !== false;
        const tokenSetId = optString(args, 'tokenSetId');
        if (boardId) {
          const board = await client.design.boardGet({ idOrPtrOrAlias: boardId });
          if (!board) return null;
          if (!renderSvg) return { board };
          const rendered = await client.design.boardRenderSvg({
            boardIdOrPtr: board.id,
            tokenSetId,
          });
          return { board: rendered.board, svg: rendered.svg, css: rendered.css };
        }
        if (fileId) {
          const [file, pages, boards, components, tokenSets] = await Promise.all([
            client.design.fileGet({ idOrPtrOrAlias: fileId }),
            client.design.pageList({ fileId }),
            client.design.boardList({ fileId }),
            client.design.componentList({ fileId }),
            client.design.tokensList({ fileId }),
          ]);
          return { file, pages, boards, components, tokenSets };
        }
        throw new Error('At least one of `boardId` or `fileId` is required');
      },
    },
    {
      name: 'union_design_board_upsert',
      namespace: 'design',
      access: 'write',
      description: 'Create or update a UniDesign board (auto-creating a file/page if needed when omitted or specified).',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Optional existing board ID' },
          fileId: { type: 'string', description: 'Parent DesignFile ID' },
          pageId: { type: 'string', description: 'Parent DesignPage ID' },
          name: { type: 'string', description: 'Board name' },
          width: { type: 'number', description: 'Board width in px' },
          height: { type: 'number', description: 'Board height in px' },
          x: { type: 'number', description: 'Canvas X coordinate' },
          y: { type: 'number', description: 'Canvas Y coordinate' },
          background: { type: 'string', description: 'Background color' },
          layoutMode: { type: 'string', enum: ['none', 'flex', 'grid'], description: 'CSS layout mode' },
          cssLayoutProps: { type: 'object', description: 'CSS flex/grid properties', additionalProperties: true },
          nodes: { type: 'array', description: 'Shape nodes array', items: { type: 'object', additionalProperties: true } },
          tokenSetId: { type: 'string', description: 'Bound token set ID' },
          materialPtrIds: { type: 'array', items: { type: 'string' }, description: 'Referenced UniMaterials pointer IDs' },
        },
        required: ['fileId', 'pageId', 'name', 'width', 'height'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const width = optNumber(args, 'width');
        const height = optNumber(args, 'height');
        if (width === undefined || height === undefined) {
          throw new Error('Parameters `width` and `height` are required numbers');
        }
        return await client.design.boardUpsert({
          id: optString(args, 'id'),
          fileId: reqString(args, 'fileId'),
          pageId: reqString(args, 'pageId'),
          name: reqString(args, 'name'),
          width,
          height,
          x: optNumber(args, 'x'),
          y: optNumber(args, 'y'),
          background: optString(args, 'background'),
          layoutMode: optString(args, 'layoutMode') as DesignLayoutMode | undefined,
          cssLayoutProps: optObject(args, 'cssLayoutProps') as Record<string, string | number> | undefined,
          nodes: Array.isArray(args.nodes) ? (args.nodes as DesignShapeNode[]) : undefined,
          tokenSetId: optString(args, 'tokenSetId'),
          materialPtrIds: optStringArray(args, 'materialPtrIds'),
        });
      },
    },
    {
      name: 'union_design_component_upsert',
      namespace: 'design',
      access: 'write',
      description: 'Create or update a reusable UniDesign component with optional variants, props schema, and nodes.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Optional existing component ID' },
          fileId: { type: 'string', description: 'Parent DesignFile ID' },
          name: { type: 'string', description: 'Component name' },
          variantGroup: { type: 'string', description: 'Optional variant group name' },
          variants: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Component variants' },
          propsSchema: { type: 'object', additionalProperties: true, description: 'Component props schema' },
          nodes: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Component shape nodes' },
          cssRules: { type: 'object', additionalProperties: true, description: 'Component CSS rules' },
        },
        required: ['fileId', 'name'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.design.componentUpsert({
          id: optString(args, 'id'),
          fileId: reqString(args, 'fileId'),
          name: reqString(args, 'name'),
          variantGroup: optString(args, 'variantGroup'),
          variants: Array.isArray(args.variants) ? (args.variants as never[]) : undefined,
          propsSchema: optObject(args, 'propsSchema') as never,
          nodes: Array.isArray(args.nodes) ? (args.nodes as DesignShapeNode[]) : undefined,
          cssRules: optObject(args, 'cssRules') as Record<string, string | number> | undefined,
        });
      },
    },
    {
      name: 'union_design_tokens_get',
      namespace: 'design',
      access: 'read',
      description: 'Retrieve a W3C Design Token set and optionally resolve aliases, WCAG contrast pairs, or compile to CSS/Tailwind/TS.',
      inputSchema: {
        type: 'object',
        properties: {
          tokenSetIdOrSlug: { type: 'string', description: 'Token set ID, slug, pointer ID, or alias' },
          fileId: { type: 'string', description: 'Optional DesignFile ID scope' },
          resolve: { type: 'boolean', description: 'Whether to resolve aliases and WCAG contrast (default true)' },
          format: { type: 'string', enum: ['w3c', 'css', 'tailwind', 'ts'], description: 'Optional compilation target format' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const tokenSetIdOrSlug = optString(args, 'tokenSetIdOrSlug');
        const fileId = optString(args, 'fileId');
        const tokenSet = await client.design.tokensGet({
          idOrSlugOrPtr: tokenSetIdOrSlug,
          fileId,
        });
        if (!tokenSet) return null;
        const shouldResolve = optBoolean(args, 'resolve') !== false;
        const format = optString(args, 'format') as DesignTokenCompileFormat | undefined;
        if (format) {
          const projected = await client.design.tokensProject({
            tokenSetIdOrSlug: tokenSet.id,
            format,
            fileId: tokenSet.fileId,
          });
          return { tokenSet, ...projected };
        }
        if (shouldResolve) {
          const resolved = await client.design.tokensResolve({
            tokenSetIdOrSlug: tokenSet.id,
            fileId: tokenSet.fileId,
          });
          return { tokenSet, resolved };
        }
        return { tokenSet };
      },
    },
    {
      name: 'union_design_tokens_set',
      namespace: 'design',
      access: 'write',
      description: 'Create or update a W3C Design Tokens (DTCG) set for a DesignFile.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Optional token set ID' },
          fileId: { type: 'string', description: 'Parent DesignFile ID' },
          slug: { type: 'string', description: 'Token set slug' },
          name: { type: 'string', description: 'Token set name' },
          tokens: { type: 'object', description: 'W3C DTCG token tree', additionalProperties: true },
          parentSetId: { type: 'string', description: 'Optional parent token set ID for inheritance' },
          themeGroup: { type: 'string', description: 'Optional theme group (e.g. light, dark)' },
        },
        required: ['fileId', 'name', 'tokens'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const tokens = optObject(args, 'tokens');
        if (!tokens) {
          throw new Error('Parameter `tokens` must be an object');
        }
        return await client.design.tokensSet({
          id: optString(args, 'id'),
          fileId: reqString(args, 'fileId'),
          slug: optString(args, 'slug'),
          name: reqString(args, 'name'),
          tokens,
          parentSetId: optString(args, 'parentSetId'),
          themeGroup: optString(args, 'themeGroup'),
        });
      },
    },
    {
      name: 'union_design_where_used',
      namespace: 'design',
      access: 'read',
      description: 'Trace where a UniDesign component, token set, or UniMaterials asset pointer is used across design boards.',
      inputSchema: {
        type: 'object',
        properties: {
          ptrOrId: { type: 'string', description: 'Entity ID, Pointer ID (ptr:...), or URI alias' },
        },
        required: ['ptrOrId'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.design.whereUsed({ ptrOrId: reqString(args, 'ptrOrId') });
      },
    },
    {
      name: 'union_design_bake',
      namespace: 'design',
      access: 'write',
      description: 'Bake a DesignFile into static SVG, CSS/Tailwind/TS tokens, and offline HTML spec inside productRoot (stripping internal anchors).',
      inputSchema: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: 'DesignFile ID to bake' },
          boardIds: { type: 'array', items: { type: 'string' }, description: 'Optional subset of board IDs' },
          tokenSetId: { type: 'string', description: 'Optional token set ID/slug' },
          outDirRelPath: { type: 'string', description: 'Optional relative output directory under productRoot' },
          targets: {
            type: 'array',
            items: { type: 'string', enum: ['svg', 'tokens-json', 'tokens-css', 'tailwind', 'ts', 'html'] },
            description: 'Artifact targets to emit',
          },
          title: { type: 'string', description: 'Spec document title' },
          stripAnchors: { type: 'boolean', description: 'Whether to strip internal ptr:/unidit anchors (default true)' },
        },
        required: ['fileId'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.design.bake({
          fileId: reqString(args, 'fileId'),
          boardIds: optStringArray(args, 'boardIds'),
          tokenSetId: optString(args, 'tokenSetId'),
          outDirRelPath: optString(args, 'outDirRelPath'),
          targets: optStringArray(args, 'targets') as DesignBakeTarget[] | undefined,
          title: optString(args, 'title'),
          stripAnchors: optBoolean(args, 'stripAnchors'),
        });
      },
    },

    // =========================================================================
    // UniManager (Local-First Project Hub, Semantic Links & Plane Sync)
    // =========================================================================
    {
      name: 'union_manager_project_list',
      namespace: 'manager',
      access: 'read',
      description: 'List all UniManager projects with issue sequence counters and Plane sync configuration.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, client) => {
        return await client.manager.projectList();
      },
    },
    {
      name: 'union_manager_issue_list',
      namespace: 'manager',
      access: 'read',
      description: 'List and filter UniManager issues by project, stateGroup, priority, cycle, module, milestone, label, or search.',
      inputSchema: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Filter by project ID' },
          projectKey: { type: 'string', description: 'Filter by project key (e.g. UNI)' },
          stateGroup: {
            type: 'string',
            enum: ['backlog', 'unstarted', 'started', 'completed', 'cancelled'],
            description: 'Filter by state group',
          },
          priority: {
            type: 'string',
            enum: ['urgent', 'high', 'medium', 'low', 'none'],
            description: 'Filter by priority',
          },
          cycleId: { type: 'string', description: 'Filter by cycle ID' },
          moduleId: { type: 'string', description: 'Filter by module ID' },
          milestoneId: { type: 'string', description: 'Filter by milestone ID' },
          label: { type: 'string', description: 'Filter by label' },
          search: { type: 'string', description: 'Keyword search in title/description/identifier' },
          limit: { type: 'integer', minimum: 1, description: 'Maximum results to return' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.manager.issueList({
          projectId: optString(args, 'projectId'),
          projectKey: optString(args, 'projectKey'),
          stateGroup: optString(args, 'stateGroup') as ManagerStateGroup | undefined,
          priority: optString(args, 'priority') as ManagerPriority | undefined,
          cycleId: optString(args, 'cycleId'),
          moduleId: optString(args, 'moduleId'),
          milestoneId: optString(args, 'milestoneId'),
          label: optString(args, 'label'),
          search: optString(args, 'search'),
          limit: optNumber(args, 'limit'),
        });
      },
    },
    {
      name: 'union_manager_issue_get',
      namespace: 'manager',
      access: 'read',
      description: 'Get full details of a UniManager issue by ID or identifier (e.g. UNI-1), including comments and links.',
      inputSchema: {
        type: 'object',
        properties: {
          idOrIdentifier: { type: 'string', description: 'Issue ID, identifier (KEY-N), pointer ID, or alias' },
          includeComments: { type: 'boolean', description: 'Whether to include issue comments (default true)' },
          includeLinks: { type: 'boolean', description: 'Whether to include semantic links graph (default true)' },
        },
        required: ['idOrIdentifier'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const idOrIdentifier = reqString(args, 'idOrIdentifier');
        const issue = await client.manager.issueGet({ idOrIdentifier });
        if (!issue) return null;
        const includeComments = optBoolean(args, 'includeComments') !== false;
        const includeLinks = optBoolean(args, 'includeLinks') !== false;
        const [comments, linksGraph] = await Promise.all([
          includeComments ? client.manager.commentList({ issueIdOrIdentifier: issue.id }) : Promise.resolve(undefined),
          includeLinks ? client.manager.linkGraph({ idOrPtr: issue.pointerId }) : Promise.resolve(undefined),
        ]);
        return { issue, ...(comments ? { comments } : {}), ...(linksGraph ? { linksGraph } : {}) };
      },
    },
    {
      name: 'union_manager_issue_create',
      namespace: 'manager',
      access: 'write',
      description: 'Create a new issue in a UniManager project (auto-assigns sequential KEY-N identifier and Pointer node).',
      inputSchema: {
        type: 'object',
        properties: {
          projectIdOrKey: { type: 'string', description: 'Project ID or key (e.g. UNI)' },
          title: { type: 'string', description: 'Issue title' },
          descriptionMd: { type: 'string', description: 'Markdown description' },
          stateGroup: {
            type: 'string',
            enum: ['backlog', 'unstarted', 'started', 'completed', 'cancelled'],
            description: 'Workflow state group',
          },
          stateName: { type: 'string', description: 'Workflow state display name' },
          priority: {
            type: 'string',
            enum: ['urgent', 'high', 'medium', 'low', 'none'],
            description: 'Issue priority',
          },
          labels: { type: 'array', items: { type: 'string' }, description: 'Issue labels' },
          assigneeRefs: { type: 'array', items: { type: 'string' }, description: 'Assignee refs (human:... or agent:...)' },
          estimatePoints: { type: 'number', description: 'Story points estimate' },
          cycleId: { type: 'string', description: 'Cycle ID' },
          moduleId: { type: 'string', description: 'Module ID' },
          milestoneId: { type: 'string', description: 'Milestone ID' },
        },
        required: ['projectIdOrKey', 'title'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.manager.issueCreate({
          projectIdOrKey: reqString(args, 'projectIdOrKey'),
          title: reqString(args, 'title'),
          descriptionMd: optString(args, 'descriptionMd'),
          stateGroup: optString(args, 'stateGroup') as ManagerStateGroup | undefined,
          stateName: optString(args, 'stateName'),
          priority: optString(args, 'priority') as ManagerPriority | undefined,
          labels: optStringArray(args, 'labels'),
          assigneeRefs: optStringArray(args, 'assigneeRefs'),
          estimatePoints: optNumber(args, 'estimatePoints'),
          cycleId: optString(args, 'cycleId'),
          moduleId: optString(args, 'moduleId'),
          milestoneId: optString(args, 'milestoneId'),
        });
      },
    },
    {
      name: 'union_manager_issue_update',
      namespace: 'manager',
      access: 'write',
      description: 'Update an existing UniManager issue (state, priority, labels, cycle, module, milestone, description, points).',
      inputSchema: {
        type: 'object',
        properties: {
          idOrIdentifier: { type: 'string', description: 'Issue ID or identifier (e.g. UNI-1)' },
          title: { type: 'string', description: 'Updated title' },
          descriptionMd: { type: 'string', description: 'Updated markdown description' },
          stateGroup: {
            type: 'string',
            enum: ['backlog', 'unstarted', 'started', 'completed', 'cancelled'],
            description: 'Updated state group',
          },
          stateName: { type: 'string', description: 'Updated state display name' },
          priority: {
            type: 'string',
            enum: ['urgent', 'high', 'medium', 'low', 'none'],
            description: 'Updated priority',
          },
          labels: { type: 'array', items: { type: 'string' }, description: 'Updated labels list' },
          assigneeRefs: { type: 'array', items: { type: 'string' }, description: 'Updated assignees' },
          estimatePoints: { type: ['number', 'null'], description: 'Updated story points' },
          cycleId: { type: ['string', 'null'], description: 'Updated cycle ID' },
          moduleId: { type: ['string', 'null'], description: 'Updated module ID' },
          milestoneId: { type: ['string', 'null'], description: 'Updated milestone ID' },
        },
        required: ['idOrIdentifier'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.manager.issueUpdate({
          idOrIdentifier: reqString(args, 'idOrIdentifier'),
          title: optString(args, 'title'),
          descriptionMd: optString(args, 'descriptionMd'),
          stateGroup: optString(args, 'stateGroup') as ManagerStateGroup | undefined,
          stateName: optString(args, 'stateName'),
          priority: optString(args, 'priority') as ManagerPriority | undefined,
          labels: optStringArray(args, 'labels'),
          assigneeRefs: optStringArray(args, 'assigneeRefs'),
          estimatePoints: args.estimatePoints === null ? null : optNumber(args, 'estimatePoints'),
          cycleId: args.cycleId === null ? null : optString(args, 'cycleId'),
          moduleId: args.moduleId === null ? null : optString(args, 'moduleId'),
          milestoneId: args.milestoneId === null ? null : optString(args, 'milestoneId'),
        });
      },
    },
    {
      name: 'union_manager_cycle_summary',
      namespace: 'manager',
      access: 'read',
      description: 'Get burndown summary for a specific cycle ID, or list all cycles with burndown summaries for a project.',
      inputSchema: {
        type: 'object',
        properties: {
          cycleId: { type: 'string', description: 'Cycle ID or alias' },
          projectIdOrKey: { type: 'string', description: 'Project ID or key (used when cycleId is omitted)' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const cycleId = optString(args, 'cycleId');
        if (cycleId) {
          return await client.manager.cycleBurndown({ cycleIdOrAlias: cycleId });
        }
        const projectIdOrKey = optString(args, 'projectIdOrKey');
        const cycles = await client.manager.cycleList({ projectIdOrKey });
        const burndowns = await Promise.all(
          cycles.map((c) => client.manager.cycleBurndown({ cycleIdOrAlias: c.id }))
        );
        return { cycles: burndowns };
      },
    },
    {
      name: 'union_manager_link_add',
      namespace: 'manager',
      access: 'write',
      description: 'Add a cross-module semantic link (IMPLEMENTS / BLOCKS / DERIVED_FROM / EXECUTED_BY) between issues, designs, materials, or specs.',
      inputSchema: {
        type: 'object',
        properties: {
          srcIdOrAlias: { type: 'string', description: 'Source entity ID, identifier, pointer ID, or alias' },
          dstIdOrAlias: { type: 'string', description: 'Target entity ID, identifier, pointer ID, or alias' },
          relType: { type: 'string', description: 'Relationship type (IMPLEMENTS, BLOCKS, DERIVED_FROM, EXECUTED_BY, etc.)' },
          props: { type: 'object', description: 'Optional edge metadata', additionalProperties: true },
        },
        required: ['srcIdOrAlias', 'dstIdOrAlias', 'relType'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.manager.linkAdd({
          srcIdOrAlias: reqString(args, 'srcIdOrAlias'),
          dstIdOrAlias: reqString(args, 'dstIdOrAlias'),
          relType: reqString(args, 'relType'),
          props: optObject(args, 'props'),
        });
      },
    },
    {
      name: 'union_manager_trace_links',
      namespace: 'manager',
      access: 'read',
      description: 'Trace semantic links and transitive BLOCKS critical-path chains around an issue or pointer.',
      inputSchema: {
        type: 'object',
        properties: {
          idOrPtr: { type: 'string', description: 'Issue ID, identifier (KEY-N), pointer ID, or alias' },
          maxDepth: { type: 'integer', minimum: 1, maximum: 64, description: 'Maximum BLOCKS traversal depth (default 16)' },
        },
        required: ['idOrPtr'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const idOrPtr = reqString(args, 'idOrPtr');
        const maxDepth = optNumber(args, 'maxDepth');
        const [linksGraph, blockingChain] = await Promise.all([
          client.manager.linkGraph({ idOrPtr }),
          client.manager.blockingChain({ issueIdOrPtr: idOrPtr, maxDepth }),
        ]);
        return { linksGraph, blockingChain };
      },
    },
    {
      name: 'union_manager_dispatch_agent',
      namespace: 'manager',
      access: 'write',
      description: 'Dispatch a UniManager issue to UniAgents / SessionMeta with full cross-module context (materials, specs, blockers).',
      inputSchema: {
        type: 'object',
        properties: {
          issueIdOrIdentifier: { type: 'string', description: 'Issue ID or identifier (e.g. UNI-1)' },
          agentRef: { type: 'string', description: 'Agent ref or type name (e.g. agent:CodingWorker)' },
          instructions: { type: 'string', description: 'Additional execution instructions for the agent' },
        },
        required: ['issueIdOrIdentifier'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.manager.agentDispatch({
          issueIdOrIdentifier: reqString(args, 'issueIdOrIdentifier'),
          agentRef: optString(args, 'agentRef'),
          instructions: optString(args, 'instructions'),
        });
      },
    },
    {
      name: 'union_manager_bake',
      namespace: 'manager',
      access: 'write',
      description: 'Bake a UniManager project status report, cycle burndown, or release notes into productRoot (stripping internal ptr: refs).',
      inputSchema: {
        type: 'object',
        properties: {
          projectIdOrKey: { type: 'string', description: 'Project ID or key' },
          kind: {
            type: 'string',
            enum: ['report', 'burndown', 'release-notes'],
            description: 'Bake deliverable kind',
          },
          cycleId: { type: 'string', description: 'Cycle ID (required for burndown)' },
          moduleId: { type: 'string', description: 'Optional module filter' },
          milestoneId: { type: 'string', description: 'Optional milestone filter' },
          title: { type: 'string', description: 'Optional document title' },
          outDir: { type: 'string', description: 'Optional relative output directory under productRoot' },
        },
        required: ['projectIdOrKey', 'kind'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const kind = reqString(args, 'kind') as ManagerBakeKind;
        return await client.manager.bake({
          projectIdOrKey: reqString(args, 'projectIdOrKey'),
          kind,
          cycleId: optString(args, 'cycleId'),
          moduleId: optString(args, 'moduleId'),
          milestoneId: optString(args, 'milestoneId'),
          title: optString(args, 'title'),
          outDir: optString(args, 'outDir'),
        });
      },
    },

    // ---------- UniSearch Observable Web Retrieval Service ----------
    {
      name: 'union_search_web',
      namespace: 'search',
      access: 'read',
      description: 'Execute an observable web search through UniSearch (WebKernel) on behalf of UniAgents. All queries are logged with actor="agent" and broadcast in real time to the VSCode Observer panel.',
      inputSchema: {
        type: 'object',
        properties: {
          q: { type: 'string', description: 'Web search query string' },
          provider: {
            type: 'string',
            enum: ['duckduckgo', 'searxng'],
            description: 'Optional search provider override',
          },
          limit: { type: 'number', description: 'Maximum number of results to return (default 10, max 50)' },
          agentSlotId: { type: 'string', description: 'Optional UniAgents slot ID for observability attribution' },
          sessionId: { type: 'string', description: 'Optional session ID for observability attribution' },
        },
        required: ['q'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const provider = optString(args, 'provider') as 'duckduckgo' | 'searxng' | undefined;
        return await client.search.query({
          q: reqString(args, 'q'),
          provider,
          limit: optNumber(args, 'limit'),
          actor: 'agent',
          agentSlotId: optString(args, 'agentSlotId'),
          sessionId: optString(args, 'sessionId'),
        });
      },
    },
    {
      name: 'union_search_fetch',
      namespace: 'search',
      access: 'read',
      description: 'Fetch and extract clean readable text, Markdown, title, excerpt, and outbound links from a web URL through UniSearch (WebKernel) with real-time Agent observability (actor="agent").',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Target HTTP/HTTPS URL to fetch' },
          mode: {
            type: 'string',
            enum: ['readable', 'markdown', 'raw'],
            description: 'Extraction mode (default readable)',
          },
          maxChars: { type: 'number', description: 'Optional maximum character limit for extracted text/markdown' },
          agentSlotId: { type: 'string', description: 'Optional UniAgents slot ID for observability attribution' },
          sessionId: { type: 'string', description: 'Optional session ID for observability attribution' },
        },
        required: ['url'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const mode = optString(args, 'mode') as 'readable' | 'markdown' | 'raw' | undefined;
        return await client.search.fetch({
          url: reqString(args, 'url'),
          mode,
          maxChars: optNumber(args, 'maxChars'),
          actor: 'agent',
          agentSlotId: optString(args, 'agentSlotId'),
          sessionId: optString(args, 'sessionId'),
        });
      },
    },
    {
      name: 'union_search_events',
      namespace: 'search',
      access: 'read',
      description: 'List recent UniSearch retrieval events (queries, fetches, clips) with optional filtering by actor (user/agent), agentSlotId, or kind.',
      inputSchema: {
        type: 'object',
        properties: {
          actor: { type: 'string', enum: ['user', 'agent'], description: 'Filter by actor' },
          agentSlotId: { type: 'string', description: 'Filter by UniAgents slot ID' },
          kind: { type: 'string', enum: ['query', 'fetch', 'clip'], description: 'Filter by event kind' },
          limit: { type: 'number', description: 'Maximum number of events to return (default 50)' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        const actor = optString(args, 'actor') as 'user' | 'agent' | undefined;
        const kind = optString(args, 'kind') as 'query' | 'fetch' | 'clip' | undefined;
        return await client.search.events.list({
          actor,
          agentSlotId: optString(args, 'agentSlotId'),
          kind,
          limit: optNumber(args, 'limit'),
        });
      },
    },
    {
      name: 'union_search_cdp_open',
      namespace: 'search',
      access: 'read',
      description: 'Open an HTTP/HTTPS URL inside the UniSearch embedded CDP Chromium browser (auto-launching if stopped) so JS-rendered SPAs render live in the VSCode UniSearch viewport with actor="agent" observability.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Target HTTP/HTTPS URL to open in the embedded CDP browser' },
          agentSlotId: { type: 'string', description: 'Optional UniAgents slot ID for observability attribution' },
          sessionId: { type: 'string', description: 'Optional session ID for observability attribution' },
        },
        required: ['url'],
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.search.cdp.navigate({
          url: reqString(args, 'url'),
          actor: 'agent',
          agentSlotId: optString(args, 'agentSlotId'),
          sessionId: optString(args, 'sessionId'),
        });
      },
    },
    {
      name: 'union_search_cdp_extract',
      namespace: 'search',
      access: 'read',
      description: 'Extract live DOM text, title, and URL from the currently loaded page in the UniSearch embedded CDP Chromium browser (useful for JS-rendered SPAs and clipping).',
      inputSchema: {
        type: 'object',
        properties: {
          maxChars: { type: 'number', description: 'Optional maximum character limit for extracted DOM text' },
        },
        additionalProperties: false,
      },
      handler: async (args, client) => {
        return await client.search.cdp.extract({
          maxChars: optNumber(args, 'maxChars'),
        });
      },
    },
  ];
}
