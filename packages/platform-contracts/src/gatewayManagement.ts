import { ContractError, field, list, record } from './checks.js'

// ---------- 1. CLI Command Ownership, Environment & Compatibility Registry ----------

/**
 * Hard-reserved command names owned exclusively by `@uni/uni-cli` (UniDataEngine control plane).
 * UniGateway CLI manifests, installers, and release wrappers MUST NEVER claim any of these names.
 */
export const RESERVED_DATA_ENGINE_COMMANDS = Object.freeze([
  'uni',
  'ue',
  'unidataengine',
  'uniengine',
] as const)

export type ReservedDataEngineCommand = (typeof RESERVED_DATA_ENGINE_COMMANDS)[number]

const RESERVED_DATA_ENGINE_COMMAND_SET = new Set<string>(RESERVED_DATA_ENGINE_COMMANDS)
const CLI_COMMAND_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const SAFE_ID_RE = /^[a-zA-Z0-9][\w-]*(?:[.:][\w-]+)*$/
const SHA256_HEX_RE = /^[0-9a-f]{64}$/
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/

export type CliOwner = 'unigateway' | 'unidataengine'
export type CliDistributionKind = 'workspace-npm-bin' | 'portable-release-wrapper'
export type CliRole =
  | 'standalone-business-rpc'
  | 'management-cli-and-console'
  | 'data-engine-control-cli'

export interface CliDefaultPorts {
  readonly rpc?: number
  readonly management?: number
}

export interface CliExecutableRecord {
  readonly id: string
  readonly packageName: string | null
  readonly packageJsonPath: string | null
  readonly generatorScript?: string
  readonly commands: readonly string[]
  readonly entrypoint: string
  readonly binTarget: string
  readonly distribution: CliDistributionKind
  readonly role: CliRole
  readonly owner: CliOwner
  readonly subcommands: readonly string[]
  readonly flags: readonly string[]
  readonly envVars: readonly string[]
  readonly buildEnvVars?: readonly string[]
  readonly defaultStateDir: string
  readonly discoveryFiles: readonly string[]
  readonly bindHost: string
  readonly defaultPorts: CliDefaultPorts
  readonly touchesActiveServerPointer: boolean
  readonly compatibilityPlan: string
}

export interface GatewayEnvVarRecord {
  readonly name: string
  readonly owner: CliOwner | 'shared-discovery' | 'release-build'
  readonly appliesTo: readonly string[]
  readonly defaultValue: string | null
  readonly purpose: string
  readonly sensitive: boolean
}

/**
 * Frozen canonical identity & defaults for UniGateway CLI vs UniDataEngine CLI.
 */
export const UNIGATEWAY_CLI_CANONICAL = Object.freeze({
  primaryCommand: 'unigateway',
  legacyManagementAlias: 'unigateway-console',
  macosLauncher: 'UniGateway.command',
  managementPackage: '@uni/gateway-console',
  rpcPackage: '@uni/unigateway',
  dataEngineCliPackage: '@uni/uni-cli',
  reservedDataEngineCommands: RESERVED_DATA_ENGINE_COMMANDS,
  defaultManagementStateDir: '~/.union/console',
  defaultDataEngineStateDir: '~/.union',
  managementDiscoveryFile: 'console.json',
  dataEngineActiveFile: 'active-server.json',
  instancesDir: 'instances',
  defaultBusinessRpcHost: '127.0.0.1',
  defaultBusinessRpcPort: 47290,
  defaultManagementHost: '127.0.0.1',
  defaultManagementPort: 0,
  defaultConsoleEmbeddedRpcPort: 0,
} as const)

/**
 * Complete frozen inventory of legacy, workspace, release, and reserved executables.
 * Every package path, bin target, flag, env var, and default port is grounded in the codebase.
 */
export const CLI_EXECUTABLE_REGISTRY: readonly CliExecutableRecord[] = Object.freeze([
  Object.freeze({
    id: 'unigateway-standalone-rpc',
    packageName: '@uni/unigateway',
    packageJsonPath: 'packages/unigateway/package.json',
    commands: Object.freeze(['unigateway']),
    entrypoint: 'packages/unigateway/bin/unigateway.mjs',
    binTarget: 'bin/unigateway.mjs',
    distribution: 'workspace-npm-bin',
    role: 'standalone-business-rpc',
    owner: 'unigateway',
    subcommands: Object.freeze([]),
    flags: Object.freeze(['--port', '--state-dir']),
    envVars: Object.freeze(['UNI_STATE_DIR']),
    defaultStateDir: '~/.union',
    discoveryFiles: Object.freeze(['instances/<pid>.json']),
    bindHost: '127.0.0.1',
    defaultPorts: Object.freeze({ rpc: 47290 }),
    touchesActiveServerPointer: false,
    compatibilityPlan:
      '保留独立业务 RPC 路由入口（packages/unigateway/bin/unigateway.mjs），继续支持 --port / --state-dir / UNI_STATE_DIR 并在 instances/<pid>.json 注册而不覆盖 active-server.json；禁止承接管理命令或管理凭据。后续统一 CLI（#105/#106）通过显式子命令路由与独立 RPC 入口解耦，不破坏现有独立启动脚本。',
  }),
  Object.freeze({
    id: 'unigateway-console-cli',
    packageName: '@uni/gateway-console',
    packageJsonPath: 'packages/gateway-console/package.json',
    commands: Object.freeze(['unigateway-console']),
    entrypoint: 'packages/gateway-console/bin/console.mjs',
    binTarget: 'bin/console.mjs',
    distribution: 'workspace-npm-bin',
    role: 'management-cli-and-console',
    owner: 'unigateway',
    subcommands: Object.freeze([
      'serve', 'status', 'link', 'client', 'import', 'refresh', 'plan', 'apply',
      'start', 'restart', 'stop', 'probe', 'connect', 'disconnect', 'grant', 'revoke', 'logs', 'trace',
    ]),
    flags: Object.freeze(['--open', '--config', '--state-dir', '--port', '--rpc-port', '--output', '--help']),
    envVars: Object.freeze(['UNI_CONSOLE_STATE_DIR', 'UNI_GATEWAY_CONFIG']),
    defaultStateDir: '~/.union/console',
    discoveryFiles: Object.freeze(['console.json', 'instances/<pid>.json']),
    bindHost: '127.0.0.1',
    defaultPorts: Object.freeze({ management: 0, rpc: 0 }),
    touchesActiveServerPointer: false,
    compatibilityPlan:
      '作为本机管理 CLI 与控制台的稳定兼容别名长期保留（Union 2.x 全期），与发行包 ./unigateway 共享 ~/.union/console 状态目录、console.json 私有凭据文件及版本化管理接口；后续无头守护进程与可选 UI 挂载直接复用同一管理契约。',
  }),
  Object.freeze({
    id: 'unigateway-release-wrapper',
    packageName: null,
    packageJsonPath: null,
    generatorScript: 'scripts/platform/package-release.mjs',
    commands: Object.freeze(['unigateway', 'UniGateway.command']),
    entrypoint: './unigateway',
    binTarget: 'bin/console.mjs',
    distribution: 'portable-release-wrapper',
    role: 'management-cli-and-console',
    owner: 'unigateway',
    subcommands: Object.freeze([
      'serve', 'status', 'link', 'client', 'import', 'refresh', 'plan', 'apply',
      'start', 'restart', 'stop', 'probe', 'connect', 'disconnect', 'grant', 'revoke', 'logs', 'trace',
    ]),
    flags: Object.freeze(['--open', '--config', '--state-dir', '--port', '--rpc-port', '--output', '--help']),
    envVars: Object.freeze(['UNI_CONSOLE_STATE_DIR', 'UNI_GATEWAY_CONFIG']),
    buildEnvVars: Object.freeze(['UNION_NODE_LICENSE', 'UNION_PUBLISHER_FILE']),
    defaultStateDir: '~/.union/console',
    discoveryFiles: Object.freeze(['console.json', 'instances/<pid>.json']),
    bindHost: '127.0.0.1',
    defaultPorts: Object.freeze({ management: 0, rpc: 0 }),
    touchesActiveServerPointer: false,
    compatibilityPlan:
      '作为面向终端用户的便携发行主命令（./unigateway 与 macOS 双击入口 ./UniGateway.command），由 scripts/platform/package-release.mjs 生成并包装内置 runtime/node 与 bin/console.mjs，默认设置 UNI_GATEWAY_CONFIG=$ROOT/config.json；状态目录固定隔离在 ~/.union/console，绝不改写 ~/.union/active-server.json 或覆盖 UniDataEngine 保留命令。',
  }),
  Object.freeze({
    id: 'unidataengine-control-cli',
    packageName: '@uni/uni-cli',
    packageJsonPath: 'packages/uni-cli/package.json',
    commands: Object.freeze(['unidataengine', 'ue', 'uniengine', 'uni']),
    entrypoint: 'packages/uni-cli/bin/uni.mjs',
    binTarget: 'bin/uni.mjs',
    distribution: 'workspace-npm-bin',
    role: 'data-engine-control-cli',
    owner: 'unidataengine',
    subcommands: Object.freeze([
      'start', 'stop', 'restart', 'switch', 'ls', 'list', 'status', 'use', 'logs',
      'health', 'sync', 'cypher', 'sql', 'rpc', 'canonical', 'categorize', 'project',
      'bake', 'products', 'anki', 'lab', 'design', 'manager', 'search', 'browser',
      'material', 'storage', 'unidit', 'meta', 'agent', 'dsh', 'server', 'help', 'version',
    ]),
    flags: Object.freeze([
      '-d', '--daemon', '--port', '--host', '--workspace', '--vault', '--materials',
      '--product', '--name', '--token', '--url', '--json', '-n', '--lines', '-f', '--follow',
      '-h', '--help', '-v', '--version',
    ]),
    envVars: Object.freeze([
      'UNI_STATE_DIR', 'UNI_SERVER_URL', 'UNI_VAULTS_REGISTRY',
      'UNI_MATERIALS_ROOT', 'UNI_CLI_DAEMON_CHILD', 'UNI_CLI_LOG_FILE',
    ]),
    defaultStateDir: '~/.union',
    discoveryFiles: Object.freeze([
      'active-server.json', 'instances/<pid>.json', 'logs/server-port-<port>.log',
    ]),
    bindHost: '127.0.0.1',
    defaultPorts: Object.freeze({ rpc: 47290 }),
    touchesActiveServerPointer: true,
    compatibilityPlan:
      'UniDataEngine 全局控制面 CLI 独占保留命令集（unidataengine / ue / uniengine / uni），Union 2.x 全期保持命令名、~/.union/active-server.json 指针与 47290 兜底端口语义不变；UniGateway 任何安装或发行流程均不得抢占、覆盖或挂载这四个命令名。',
  }),
])

/**
 * Complete inventory of real environment variables honored by UniGateway, Console, and UniDataEngine CLIs.
 */
export const GATEWAY_ENV_VARS: readonly GatewayEnvVarRecord[] = Object.freeze([
  Object.freeze({
    name: 'UNI_STATE_DIR',
    owner: 'shared-discovery',
    appliesTo: Object.freeze(['@uni/unigateway', '@uni/uni-cli', '@uni/gateway-client']),
    defaultValue: '~/.union',
    purpose: '业务网关与 UniDataEngine 实例注册表根目录（存放 instances/<pid>.json 与 active-server.json）',
    sensitive: false,
  }),
  Object.freeze({
    name: 'UNI_CONSOLE_STATE_DIR',
    owner: 'unigateway',
    appliesTo: Object.freeze(['@uni/gateway-console', './unigateway']),
    defaultValue: '~/.union/console',
    purpose: 'UniGateway 管理守护进程隔离状态目录（存放 console.json、packages/、data/、trace/）',
    sensitive: false,
  }),
  Object.freeze({
    name: 'UNI_GATEWAY_CONFIG',
    owner: 'unigateway',
    appliesTo: Object.freeze(['@uni/gateway-console', './unigateway']),
    defaultValue: '$ROOT/config.json (release wrapper) / unset (workspace)',
    purpose: '受信任的 UniGateway 部署配置文件路径（keys、offline、engines、profiles、remote 等）',
    sensitive: false,
  }),
  Object.freeze({
    name: 'UNI_SERVER_URL',
    owner: 'shared-discovery',
    appliesTo: Object.freeze(['@uni/gateway-client', '@uni/uni-cli']),
    defaultValue: null,
    purpose: '显式覆盖客户端业务 RPC 自动发现地址（严禁指向管理端端口）',
    sensitive: false,
  }),
  Object.freeze({
    name: 'UNI_VAULTS_REGISTRY',
    owner: 'unidataengine',
    appliesTo: Object.freeze(['@uni/uni-cli']),
    defaultValue: '~/.config/unimap/vaults.json',
    purpose: 'UniDataEngine 默认 Vault 历史注册表路径',
    sensitive: false,
  }),
  Object.freeze({
    name: 'UNI_MATERIALS_ROOT',
    owner: 'unidataengine',
    appliesTo: Object.freeze(['@uni/uni-cli']),
    defaultValue: '<workspaceRoot>-materials',
    purpose: 'UniDataEngine 原料库根目录覆盖变量',
    sensitive: false,
  }),
  Object.freeze({
    name: 'UNI_CLI_DAEMON_CHILD',
    owner: 'unidataengine',
    appliesTo: Object.freeze(['@uni/uni-cli']),
    defaultValue: null,
    purpose: '内部标记（=1 时表示已由 daemon 派生，阻止重复后台化）',
    sensitive: false,
  }),
  Object.freeze({
    name: 'UNI_CLI_LOG_FILE',
    owner: 'unidataengine',
    appliesTo: Object.freeze(['@uni/uni-cli']),
    defaultValue: null,
    purpose: '内部传递后台子进程日志文件路径到实例元数据',
    sensitive: false,
  }),
  Object.freeze({
    name: 'UNION_NODE_LICENSE',
    owner: 'release-build',
    appliesTo: Object.freeze(['scripts/platform/package-release.mjs']),
    defaultValue: null,
    purpose: '构建便携发行包时随附的 Node.js 许可文件路径',
    sensitive: false,
  }),
  Object.freeze({
    name: 'UNION_PUBLISHER_FILE',
    owner: 'release-build',
    appliesTo: Object.freeze(['scripts/platform/package-release.mjs']),
    defaultValue: null,
    purpose: '构建正式发行包时读取的私有 Ed25519 发布者签名密钥文件路径',
    sensitive: true,
  }),
])

/**
 * Ensures a UniGateway CLI package manifest or bin list never claims any reserved
 * UniDataEngine command (`uni`, `ue`, `unidataengine`, `uniengine`), case-insensitively.
 * Throws `ContractError('CONFLICT', ...)` on collision or duplicate bin names.
 */
export function assertNoCliNameConflict(binNames: unknown, path = 'bin'): readonly string[] {
  const entries: Array<{ name: string; loc: string }> = []
  if (Array.isArray(binNames)) {
    const names = list(binNames, path, (value, loc) => {
      if (typeof value !== 'string' || !CLI_COMMAND_NAME_RE.test(value)) {
        throw new ContractError('INVALID_PARAMS', loc, '无效的 CLI 命令名')
      }
      return { name: value, loc }
    })
    if (!names.length) {
      throw new ContractError('INVALID_PARAMS', path, '至少需要声明一个 CLI 命令名')
    }
    entries.push(...names)
  } else {
    const map = record(binNames, path)
    const keys = Object.keys(map)
    if (!keys.length) {
      throw new ContractError('INVALID_PARAMS', path, '至少需要声明一个 CLI 命令名')
    }
    for (const key of keys) {
      const loc = field(path, key)
      if (!CLI_COMMAND_NAME_RE.test(key)) {
        throw new ContractError('INVALID_PARAMS', loc, '无效的 CLI 命令名')
      }
      const target = map[key]
      if (typeof target !== 'string' || !target.trim() || target.includes('\0')) {
        throw new ContractError('INVALID_PARAMS', loc, '无效的 CLI 入口路径')
      }
      entries.push({ name: key, loc })
    }
  }

  const seen = new Set<string>()
  const result: string[] = []
  for (const { name, loc } of entries) {
    const normalized = name.toLowerCase()
    if (RESERVED_DATA_ENGINE_COMMAND_SET.has(normalized)) {
      throw new ContractError('CONFLICT', loc, 'UniGateway CLI 不得占用 UniDataEngine 保留命令名')
    }
    if (seen.has(normalized)) {
      throw new ContractError('CONFLICT', loc, 'CLI 命令名重复声明')
    }
    seen.add(normalized)
    result.push(name)
  }
  return Object.freeze(result)
}

// ---------- 2. Versioned Shared Management Interface Contract ----------

export const MANAGEMENT_API_VERSION = 1 as const
export const SUPPORTED_MANAGEMENT_API_VERSIONS = Object.freeze([1] as const)
export type ManagementApiVersion = (typeof SUPPORTED_MANAGEMENT_API_VERSIONS)[number]

export const MANAGEMENT_ERROR_CODES = Object.freeze([
  'UNSUPPORTED_API_VERSION',
  'INSTANCE_MISMATCH',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'LOCAL_CLI_ONLY',
  'BUSINESS_RPC_FORBIDDEN',
  'SCOPE_VIOLATION',
  'PLAN_EXPIRED',
  'PLAN_INVALID',
  'PLAN_CONFLICT',
  'INVALID_REQUEST',
  'NOT_FOUND',
  'TIMEOUT',
  'INTERNAL',
] as const)

export type ManagementErrorCode = (typeof MANAGEMENT_ERROR_CODES)[number]

const MANAGEMENT_ERROR_CODE_SET = new Set<string>(MANAGEMENT_ERROR_CODES)

export function isManagementErrorCode(value: unknown): value is ManagementErrorCode {
  return typeof value === 'string' && MANAGEMENT_ERROR_CODE_SET.has(value)
}

export const GATEWAY_CHANNELS = Object.freeze(['business-rpc', 'management-api'] as const)
export type GatewayChannel = (typeof GATEWAY_CHANNELS)[number]

export const CALLER_SURFACES = Object.freeze(['cli', 'browser-ui'] as const)
export type CallerSurface = (typeof CALLER_SURFACES)[number]

export const ACTION_SURFACES = Object.freeze(['cli-and-browser', 'local-cli-only'] as const)
export type ActionSurface = (typeof ACTION_SURFACES)[number]

export const TOKEN_KINDS = Object.freeze([
  'business-session',
  'management-cli',
  'management-browser',
  'management-admin',
] as const)
export type TokenKind = (typeof TOKEN_KINDS)[number]

export const MANAGEMENT_SCOPES = Object.freeze([
  'management:read',
  'management:plan',
  'management:service',
  'management:credentials',
  'management:grants',
  'management:ui',
  'management:recovery',
] as const)
export type ManagementScope = (typeof MANAGEMENT_SCOPES)[number]

const MANAGEMENT_SCOPE_SET = new Set<string>(MANAGEMENT_SCOPES)

export interface ManagementActionSpec<Id extends string = string> {
  readonly id: Id
  readonly scope: ManagementScope
  readonly surface: ActionSurface
  readonly requiresPlanConfirmation: boolean
  readonly transport: 'management-api'
  readonly redactedOutput?: boolean
  readonly description: string
}

function defineAction<const Id extends string>(spec: ManagementActionSpec<Id>): Readonly<ManagementActionSpec<Id>> {
  return Object.freeze(spec)
}

/**
 * Frozen catalog & strict boundary matrix for all UniGateway management actions.
 * Every browser-callable action vs strictly local-CLI-only action is pinned here.
 */
export const MANAGEMENT_ACTIONS = Object.freeze({
  // Browser-allowed actions (cli-and-browser)
  'status.read': defineAction({
    id: 'status.read',
    scope: 'management:read',
    surface: 'cli-and-browser',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '读取当前管理实例状态、运行模式（headless/with-ui）与引擎摘要',
  }),
  'capabilities.read': defineAction({
    id: 'capabilities.read',
    scope: 'management:read',
    surface: 'cli-and-browser',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '读取管理接口支持版本、网关及各受管引擎的能力报告',
  }),
  'health.read': defineAction({
    id: 'health.read',
    scope: 'management:read',
    surface: 'cli-and-browser',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '读取本机管理守护进程与受管引擎健康探活状态',
  }),
  'logs.read': defineAction({
    id: 'logs.read',
    scope: 'management:read',
    surface: 'cli-and-browser',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    redactedOutput: true,
    description: '读取脱敏后的白名单操作审计与运行事件日志（不含凭据或业务正文）',
  }),
  'engines.status': defineAction({
    id: 'engines.status',
    scope: 'management:read',
    surface: 'cli-and-browser',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '读取已配置受管引擎与远端连接的运行态状态列表',
  }),
  'packages.list': defineAction({
    id: 'packages.list',
    scope: 'management:read',
    surface: 'cli-and-browser',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '列出已安装组件与已签名发行目录清单',
  }),
  'grants.list': defineAction({
    id: 'grants.list',
    scope: 'management:read',
    surface: 'cli-and-browser',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '列出当前进程内有效的业务操作授权摘要（不含令牌明文）',
  }),
  'plan.preview': defineAction({
    id: 'plan.preview',
    scope: 'management:plan',
    surface: 'cli-and-browser',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '生成安装/更新/修复/回退/卸载变更计划预览与 SHA-256 摘要',
  }),
  'plan.confirm': defineAction({
    id: 'plan.confirm',
    scope: 'management:plan',
    surface: 'cli-and-browser',
    requiresPlanConfirmation: true,
    transport: 'management-api',
    description: '在校验实例匹配、SHA-256 摘要、有效期与防重放后确认执行受限变更计划',
  }),

  // Strictly local-CLI-only actions (NEVER callable from browser UI)
  'service.bootstrap': defineAction({
    id: 'service.bootstrap',
    scope: 'management:service',
    surface: 'local-cli-only',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '初始化管理状态目录、私有凭据文件与默认无头守护配置（仅本机 CLI）',
  }),
  'service.start': defineAction({
    id: 'service.start',
    scope: 'management:service',
    surface: 'local-cli-only',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '启动本机管理守护进程或受管引擎进程（仅本机 CLI）',
  }),
  'service.stop': defineAction({
    id: 'service.stop',
    scope: 'management:service',
    surface: 'local-cli-only',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '安全停止本机管理守护进程或受管引擎进程（仅本机 CLI）',
  }),
  'service.repair': defineAction({
    id: 'service.repair',
    scope: 'management:service',
    surface: 'local-cli-only',
    requiresPlanConfirmation: true,
    transport: 'management-api',
    description: '执行受管运行目录与服务状态修复（仅本机 CLI 且需计划确认）',
  }),
  'credentials.rotate': defineAction({
    id: 'credentials.rotate',
    scope: 'management:credentials',
    surface: 'local-cli-only',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '轮换本机管理密钥与失效既有会话凭据（仅本机 CLI）',
  }),
  'client.issue': defineAction({
    id: 'client.issue',
    scope: 'management:credentials',
    surface: 'local-cli-only',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '为受信本地适配器签发受限业务会话凭据并写入 0600 私有文件（仅本机 CLI）',
  }),
  'link.issue': defineAction({
    id: 'link.issue',
    scope: 'management:credentials',
    surface: 'local-cli-only',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '签发短期一次性本机管理 UI 启动链接（仅本机 CLI）',
  }),
  'grants.issue': defineAction({
    id: 'grants.issue',
    scope: 'management:grants',
    surface: 'local-cli-only',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '按操作与作用域签发新的业务授权（仅本机 CLI）',
  }),
  'grants.revoke-all': defineAction({
    id: 'grants.revoke-all',
    scope: 'management:grants',
    surface: 'local-cli-only',
    requiresPlanConfirmation: true,
    transport: 'management-api',
    description: '紧急撤销当前全部活跃业务授权与关联会话（仅本机 CLI 且需计划确认）',
  }),
  'ui.install': defineAction({
    id: 'ui.install',
    scope: 'management:ui',
    surface: 'local-cli-only',
    requiresPlanConfirmation: true,
    transport: 'management-api',
    description: '安装并挂载可选本机管理 UI 组件（仅本机 CLI 且需计划确认）',
  }),
  'ui.remove': defineAction({
    id: 'ui.remove',
    scope: 'management:ui',
    surface: 'local-cli-only',
    requiresPlanConfirmation: true,
    transport: 'management-api',
    description: '卸载可选本机管理 UI 组件并退回无头模式（仅本机 CLI 且需计划确认）',
  }),
  'rollback.apply-offline-dir': defineAction({
    id: 'rollback.apply-offline-dir',
    scope: 'management:recovery',
    surface: 'local-cli-only',
    requiresPlanConfirmation: true,
    transport: 'management-api',
    description: '从本机离线发行目录执行受管组件回退恢复（仅本机 CLI 且需计划确认）',
  }),
  'raw-path.import': defineAction({
    id: 'raw-path.import',
    scope: 'management:recovery',
    surface: 'local-cli-only',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '从本机原始文件系统路径导入签名离线包（仅本机 CLI）',
  }),
  'trace.query': defineAction({
    id: 'trace.query',
    scope: 'management:recovery',
    surface: 'local-cli-only',
    requiresPlanConfirmation: false,
    transport: 'management-api',
    description: '按完整用户/工作区/任务范围核查受保护的近期调用链关联记录（仅本机 CLI）',
  }),
} as const)

export type ManagementActionId = keyof typeof MANAGEMENT_ACTIONS

export const MANAGEMENT_ACTION_IDS: readonly ManagementActionId[] = Object.freeze(
  Object.keys(MANAGEMENT_ACTIONS) as ManagementActionId[],
)

export const BROWSER_ALLOWED_MANAGEMENT_ACTIONS: readonly ManagementActionId[] = Object.freeze(
  MANAGEMENT_ACTION_IDS.filter(actionId => MANAGEMENT_ACTIONS[actionId].surface === 'cli-and-browser'),
)

export const LOCAL_CLI_ONLY_MANAGEMENT_ACTIONS: readonly ManagementActionId[] = Object.freeze(
  MANAGEMENT_ACTION_IDS.filter(actionId => MANAGEMENT_ACTIONS[actionId].surface === 'local-cli-only'),
)

export function isManagementActionId(value: unknown): value is ManagementActionId {
  return typeof value === 'string' && Object.hasOwn(MANAGEMENT_ACTIONS, value)
}

export function getManagementAction(actionId: string): ManagementActionSpec<ManagementActionId> | undefined {
  return isManagementActionId(actionId) ? MANAGEMENT_ACTIONS[actionId] : undefined
}

export interface ManagementErrorDetails {
  readonly path: string
  readonly supportedVersions?: readonly ManagementApiVersion[]
  readonly channel?: GatewayChannel
  readonly surface?: CallerSurface
  readonly action?: ManagementActionId
}

/**
 * Structured management contract error extending `ContractError` with stable machine-readable
 * `ManagementErrorCode` and sanitized diagnostics (never echoing untrusted inputs or credentials).
 */
export class ManagementContractError extends ContractError<ManagementErrorCode> {
  override readonly details: ManagementErrorDetails

  constructor(
    code: ManagementErrorCode,
    path: string,
    message: string,
    extra?: Omit<ManagementErrorDetails, 'path'>,
  ) {
    super(code, path, message)
    this.name = 'ManagementContractError'
    this.details = Object.freeze(extra ? { path, ...extra } : { path })
  }
}

function failManagement(
  code: ManagementErrorCode,
  path: string,
  message: string,
  extra?: Omit<ManagementErrorDetails, 'path'>,
): never {
  throw new ManagementContractError(code, path || '$', message, extra)
}

// Strict plain-object capture for management wire payloads (no prototype traversal, no getters).
function mgmtRecord(
  raw: unknown,
  path: string,
  keys?: readonly string[],
  errorCode: ManagementErrorCode = 'INVALID_REQUEST',
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    failManagement(errorCode, path, '请求结构必须为纯对象')
  }
  const proto = Object.getPrototypeOf(raw)
  if (proto !== null && proto !== Object.prototype) {
    failManagement(errorCode, path, '禁止包含自定义原型链的对象')
  }
  const data: Record<string, unknown> = Object.create(null)
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== 'string') {
      failManagement(errorCode, path, '禁止包含符号键')
    }
    const prop = Object.getOwnPropertyDescriptor(raw, key)
    if (
      !prop?.enumerable ||
      !('value' in prop) ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      (keys && !keys.includes(key))
    ) {
      failManagement(errorCode, field(path, key), '禁止或未声明的字段')
    }
    data[key] = prop.value
  }
  return data
}

function mgmtList<T>(
  raw: unknown,
  path: string,
  read: (value: unknown, loc: string) => T,
  errorCode: ManagementErrorCode = 'INVALID_REQUEST',
): readonly T[] {
  if (
    !Array.isArray(raw) ||
    Object.getPrototypeOf(raw) !== Array.prototype ||
    Reflect.ownKeys(raw).length !== raw.length + 1
  ) {
    failManagement(errorCode, path, '字段必须为纯数组')
  }
  const result: T[] = []
  for (let i = 0; i < raw.length; i++) {
    const prop = Object.getOwnPropertyDescriptor(raw, i)
    const loc = path + '[' + i + ']'
    if (!prop?.enumerable || !('value' in prop)) {
      failManagement(errorCode, loc, '禁止稀疏数组或访问器元素')
    }
    result.push(read(prop.value, loc))
  }
  return Object.freeze(result)
}

function mgmtId(raw: unknown, path: string, errorCode: ManagementErrorCode = 'INVALID_REQUEST'): string {
  if (typeof raw !== 'string' || !SAFE_ID_RE.test(raw)) {
    failManagement(errorCode, path, '无效的标识符格式')
  }
  return raw
}

function mgmtSafeString(raw: unknown, path: string, errorCode: ManagementErrorCode = 'INVALID_REQUEST'): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim() !== raw || raw.includes('\0')) {
    failManagement(errorCode, path, '无效的非空字符串')
  }
  return raw
}

function mgmtTimestampMs(raw: unknown, path: string, errorCode: ManagementErrorCode = 'PLAN_INVALID'): number {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      failManagement(errorCode, path, '时间戳必须为正整数毫秒')
    }
    return raw
  }
  if (typeof raw === 'string' && ISO_UTC_RE.test(raw)) {
    const parsed = Date.parse(raw)
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed
  }
  failManagement(errorCode, path, '无效的时间戳格式')
}

function mgmtPlainJsonValue(raw: unknown, path: string, depth = 0): unknown {
  if (depth > 16) failManagement('INVALID_REQUEST', path, '参数嵌套层级过深')
  if (raw === null || typeof raw === 'boolean' || typeof raw === 'string') return raw
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) failManagement('INVALID_REQUEST', path, '数值必须为有限数')
    return raw
  }
  if (Array.isArray(raw)) {
    return mgmtList(raw, path, (item, loc) => mgmtPlainJsonValue(item, loc, depth + 1), 'INVALID_REQUEST')
  }
  if (typeof raw === 'object') {
    const data = mgmtRecord(raw, path, undefined, 'INVALID_REQUEST')
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(data)) {
      out[k] = mgmtPlainJsonValue(v, field(path, k), depth + 1)
    }
    return Object.freeze(out)
  }
  failManagement('INVALID_REQUEST', path, '不支持的参数值类型')
}

function equalDigest(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

// ---------- Version Negotiation ----------

export interface ManagementVersionNegotiation {
  readonly negotiatedVersion: ManagementApiVersion
  readonly supportedVersions: readonly ManagementApiVersion[]
}

/**
 * Negotiates a supported Management API version from a single requested version integer
 * or a non-empty list of client-supported versions.
 * Throws `ManagementContractError('UNSUPPORTED_API_VERSION', ...)` when incompatible.
 */
export function negotiateManagementApiVersion(
  requested: unknown,
  path = 'apiVersion',
  supported: readonly ManagementApiVersion[] = SUPPORTED_MANAGEMENT_API_VERSIONS,
): ManagementVersionNegotiation {
  const supportedFrozen = Object.freeze([...supported])
  const supportedSet = new Set<number>(supportedFrozen)

  if (typeof requested === 'number') {
    if (Number.isSafeInteger(requested) && supportedSet.has(requested)) {
      return Object.freeze({
        negotiatedVersion: requested as ManagementApiVersion,
        supportedVersions: supportedFrozen,
      })
    }
    failManagement('UNSUPPORTED_API_VERSION', path, '不支持的管理接口版本', {
      supportedVersions: supportedFrozen,
    })
  }

  if (Array.isArray(requested)) {
    const offered = mgmtList(
      requested,
      path,
      (item, loc) => {
        if (typeof item !== 'number' || !Number.isSafeInteger(item) || item <= 0) {
          failManagement('UNSUPPORTED_API_VERSION', loc, '无效的管理接口版本号', {
            supportedVersions: supportedFrozen,
          })
        }
        return item
      },
      'UNSUPPORTED_API_VERSION',
    )
    const matched = offered.filter(v => supportedSet.has(v))
    if (matched.length > 0) {
      const best = Math.max(...matched) as ManagementApiVersion
      return Object.freeze({
        negotiatedVersion: best,
        supportedVersions: supportedFrozen,
      })
    }
    failManagement('UNSUPPORTED_API_VERSION', path, '无兼容的管理接口版本', {
      supportedVersions: supportedFrozen,
    })
  }

  failManagement('UNSUPPORTED_API_VERSION', path, '不支持的管理接口版本', {
    supportedVersions: supportedFrozen,
  })
}

// ---------- Business RPC vs Management API Channel Isolation ----------

const FORBIDDEN_BUSINESS_RPC_PREFIX_RE =
  /^(?:management|console|packages?|credentials?|grants?|service|supervisor|rollback|raw-path|plan|ui|admin|local-admin)\./i

const FORBIDDEN_BUSINESS_RPC_EXACT = new Set([
  'manage',
  'import',
  'session',
  'trace',
  'link',
  'client',
])

export type BusinessRpcIsolationResult = Readonly<{
  allowed: true
  channel: 'business-rpc'
  actionOrMethod: string
  tokenKind: 'business-session'
}>

export type ManagementApiIsolationResult = Readonly<{
  allowed: true
  channel: 'management-api'
  action: ManagementActionSpec<ManagementActionId>
  tokenKind: Exclude<TokenKind, 'business-session'>
}>

export type ChannelIsolationResult = BusinessRpcIsolationResult | ManagementApiIsolationResult

/**
 * Enforces strict separation between the public Business RPC channel and the local Management API channel:
 * - Business RPC rejects any management action/namespace and any management/admin token (`BUSINESS_RPC_FORBIDDEN`).
 * - Management API rejects business session tokens (`FORBIDDEN`) and browser tokens calling `local-cli-only` actions (`LOCAL_CLI_ONLY`).
 */
export function validateChannelIsolation(
  channel: 'business-rpc',
  actionOrMethod: unknown,
  tokenKind: unknown,
): BusinessRpcIsolationResult
export function validateChannelIsolation(
  channel: 'management-api',
  actionOrMethod: unknown,
  tokenKind: unknown,
): ManagementApiIsolationResult
export function validateChannelIsolation(
  channel: unknown,
  actionOrMethod: unknown,
  tokenKind: unknown,
): ChannelIsolationResult
export function validateChannelIsolation(
  channel: unknown,
  actionOrMethod: unknown,
  tokenKind: unknown,
): ChannelIsolationResult {
  if (channel !== 'business-rpc' && channel !== 'management-api') {
    failManagement('INVALID_REQUEST', 'channel', '未知的通信通道')
  }
  if (
    typeof actionOrMethod !== 'string' ||
    !actionOrMethod.trim() ||
    actionOrMethod.trim() !== actionOrMethod ||
    actionOrMethod.includes('\0')
  ) {
    failManagement('INVALID_REQUEST', 'action', '无效的操作或方法名称', { channel })
  }
  if (tokenKind === undefined || tokenKind === null || tokenKind === '') {
    failManagement('UNAUTHORIZED', 'tokenKind', '缺少访问凭据类型', { channel })
  }
  if (
    tokenKind !== 'business-session' &&
    tokenKind !== 'management-cli' &&
    tokenKind !== 'management-browser' &&
    tokenKind !== 'management-admin'
  ) {
    failManagement('UNAUTHORIZED', 'tokenKind', '不受信任的凭据类型', { channel })
  }

  if (channel === 'business-rpc') {
    if (tokenKind !== 'business-session') {
      failManagement('BUSINESS_RPC_FORBIDDEN', 'tokenKind', '业务 RPC 通道禁止携带管理端凭据', {
        channel: 'business-rpc',
      })
    }
    if (
      isManagementActionId(actionOrMethod) ||
      FORBIDDEN_BUSINESS_RPC_PREFIX_RE.test(actionOrMethod) ||
      actionOrMethod.startsWith('/') ||
      FORBIDDEN_BUSINESS_RPC_EXACT.has(actionOrMethod.toLowerCase())
    ) {
      failManagement('BUSINESS_RPC_FORBIDDEN', 'action', '业务 RPC 通道禁止调用管理操作', {
        channel: 'business-rpc',
      })
    }
    if (!SAFE_ID_RE.test(actionOrMethod)) {
      failManagement('INVALID_REQUEST', 'action', '无效的业务 RPC 方法格式', {
        channel: 'business-rpc',
      })
    }
    return Object.freeze({
      allowed: true as const,
      channel: 'business-rpc' as const,
      actionOrMethod,
      tokenKind,
    })
  }

  // channel === 'management-api'
  if (tokenKind === 'business-session') {
    failManagement('FORBIDDEN', 'tokenKind', '管理接口禁止使用业务会话凭据', {
      channel: 'management-api',
    })
  }
  const spec = getManagementAction(actionOrMethod)
  if (!spec) {
    failManagement('NOT_FOUND', 'action', '未知的管理操作', {
      channel: 'management-api',
    })
  }
  if (tokenKind === 'management-browser' && spec.surface === 'local-cli-only') {
    failManagement(
      'LOCAL_CLI_ONLY',
      'action',
      '该管理操作仅限本机 CLI 调用，浏览器端禁止执行',
      { channel: 'management-api', surface: 'browser-ui', action: spec.id },
    )
  }
  return Object.freeze({
    allowed: true as const,
    channel: 'management-api' as const,
    action: spec,
    tokenKind,
  })
}

// ---------- Plan Confirmation Contract ----------

export interface ManagementPlan {
  readonly planId: string
  readonly planDigest: string
  readonly instanceId: string
  readonly action: ManagementActionId
  readonly expiresAt: number | string
  readonly createdAt?: number | string
}

export interface ManagementPlanConfirmation {
  readonly planId: string
  readonly planDigest: string
  readonly instanceId: string
  readonly action: ManagementActionId
  readonly confirmedAt?: number | string
  readonly callerSurface?: CallerSurface
}

export interface PlanConfirmationOptions {
  readonly usedPlanIds?: ReadonlySet<string> | readonly string[]
}

export interface ValidatedPlanConfirmation {
  readonly valid: true
  readonly planId: string
  readonly planDigest: string
  readonly instanceId: string
  readonly action: ManagementActionId
  readonly expiresAt: number
  readonly remainingMs: number
}

function extractUsedPlanIds(
  input: ReadonlySet<string> | readonly string[] | PlanConfirmationOptions | undefined,
): ReadonlySet<string> {
  if (input === undefined) return new Set<string>()
  if (input instanceof Set) return input
  if (Array.isArray(input)) {
    const items = mgmtList(
      input,
      'usedPlanIds',
      (v, loc) => mgmtId(v, loc, 'PLAN_INVALID'),
      'PLAN_INVALID',
    )
    return new Set(items)
  }
  const opts = mgmtRecord(input, 'options', ['usedPlanIds'], 'PLAN_INVALID')
  if (!('usedPlanIds' in opts) || opts.usedPlanIds === undefined) return new Set<string>()
  if (opts.usedPlanIds instanceof Set) return opts.usedPlanIds
  if (Array.isArray(opts.usedPlanIds)) {
    const items = mgmtList(
      opts.usedPlanIds,
      'options.usedPlanIds',
      (v, loc) => mgmtId(v, loc, 'PLAN_INVALID'),
      'PLAN_INVALID',
    )
    return new Set(items)
  }
  failManagement('PLAN_INVALID', 'options.usedPlanIds', 'usedPlanIds 必须为集合或数组')
}

function readPlanDigest(raw: unknown, path: string): string {
  if (typeof raw !== 'string' || !SHA256_HEX_RE.test(raw)) {
    failManagement('PLAN_INVALID', path, '计划摘要必须为 64 位小写 SHA-256 十六进制字符串')
  }
  return raw
}

function readPlanAction(raw: unknown, path: string): ManagementActionId {
  if (!isManagementActionId(raw)) {
    failManagement('PLAN_INVALID', path, '计划绑定的操作无效或未注册')
  }
  return raw
}

function readConfirmationShape(raw: unknown, path = 'confirmation'): {
  readonly planId: string
  readonly planDigest: string
  readonly instanceId: string
  readonly action: ManagementActionId
  readonly confirmedAt?: number
  readonly callerSurface?: CallerSurface
} {
  const conf = mgmtRecord(
    raw,
    path,
    ['planId', 'planDigest', 'instanceId', 'action', 'confirmedAt', 'callerSurface'],
    'PLAN_INVALID',
  )
  const planId = mgmtId(conf.planId, field(path, 'planId'), 'PLAN_INVALID')
  const planDigest = readPlanDigest(conf.planDigest, field(path, 'planDigest'))
  const instanceId = mgmtId(conf.instanceId, field(path, 'instanceId'), 'PLAN_INVALID')
  const action = readPlanAction(conf.action, field(path, 'action'))
  const confirmedAt =
    'confirmedAt' in conf && conf.confirmedAt !== undefined
      ? mgmtTimestampMs(conf.confirmedAt, field(path, 'confirmedAt'), 'PLAN_INVALID')
      : undefined
  let callerSurface: CallerSurface | undefined
  if ('callerSurface' in conf && conf.callerSurface !== undefined) {
    if (conf.callerSurface !== 'cli' && conf.callerSurface !== 'browser-ui') {
      failManagement('PLAN_INVALID', field(path, 'callerSurface'), '无效的调用界面来源')
    }
    callerSurface = conf.callerSurface
  }
  return Object.freeze({
    planId,
    planDigest,
    instanceId,
    action,
    ...(confirmedAt !== undefined ? { confirmedAt } : {}),
    ...(callerSurface !== undefined ? { callerSurface } : {}),
  })
}

/**
 * Validates a management plan confirmation against the server-held plan snapshot:
 * checks strict plain-object shape, SHA-256 `planDigest`, `planId`, `instanceId`, `action`,
 * expiry against `nowMs`, single-use replay via `usedPlanIds`, and browser surface restrictions.
 */
export function validatePlanConfirmation(
  plan: unknown,
  confirmation: unknown,
  nowMs: number = Date.now(),
  usedPlanIdsOrOptions?: ReadonlySet<string> | readonly string[] | PlanConfirmationOptions,
): ValidatedPlanConfirmation {
  if (typeof nowMs !== 'number' || !Number.isSafeInteger(nowMs) || nowMs < 0) {
    failManagement('PLAN_INVALID', 'nowMs', '当前时间戳无效')
  }
  const usedPlanIds = extractUsedPlanIds(usedPlanIdsOrOptions)

  const planObj = mgmtRecord(
    plan,
    'plan',
    ['planId', 'planDigest', 'instanceId', 'action', 'expiresAt', 'createdAt'],
    'PLAN_INVALID',
  )
  const planId = mgmtId(planObj.planId, 'plan.planId', 'PLAN_INVALID')
  const planDigest = readPlanDigest(planObj.planDigest, 'plan.planDigest')
  const instanceId = mgmtId(planObj.instanceId, 'plan.instanceId', 'PLAN_INVALID')
  const action = readPlanAction(planObj.action, 'plan.action')
  const expiresAt = mgmtTimestampMs(planObj.expiresAt, 'plan.expiresAt', 'PLAN_INVALID')
  if ('createdAt' in planObj && planObj.createdAt !== undefined) {
    const createdAt = mgmtTimestampMs(planObj.createdAt, 'plan.createdAt', 'PLAN_INVALID')
    if (createdAt > expiresAt) {
      failManagement('PLAN_INVALID', 'plan.createdAt', '计划创建时间不能晚于过期时间')
    }
  }

  const conf = readConfirmationShape(confirmation, 'confirmation')

  if (conf.callerSurface === 'browser-ui' && MANAGEMENT_ACTIONS[conf.action].surface === 'local-cli-only') {
    failManagement(
      'LOCAL_CLI_ONLY',
      'confirmation.action',
      '浏览器端禁止确认仅限本机 CLI 的变更计划',
      { channel: 'management-api', surface: 'browser-ui', action: conf.action },
    )
  }

  if (usedPlanIds.has(planId) || usedPlanIds.has(conf.planId)) {
    failManagement('PLAN_CONFLICT', 'confirmation.planId', '该变更计划已消费，禁止重复执行', {
      action,
    })
  }

  if (nowMs >= expiresAt) {
    failManagement('PLAN_EXPIRED', 'plan.expiresAt', '变更计划已过期，请重新生成预览计划', {
      action,
    })
  }

  if (conf.planId !== planId) {
    failManagement('PLAN_CONFLICT', 'confirmation.planId', '确认的计划 ID 与待确认计划不一致', {
      action,
    })
  }
  if (conf.instanceId !== instanceId) {
    failManagement('PLAN_CONFLICT', 'confirmation.instanceId', '确认的实例标识与目标计划不匹配', {
      action,
    })
  }
  if (conf.action !== action) {
    failManagement('PLAN_CONFLICT', 'confirmation.action', '确认的操作类型与目标计划不一致', {
      action,
    })
  }
  if (!equalDigest(conf.planDigest, planDigest)) {
    failManagement('PLAN_CONFLICT', 'confirmation.planDigest', '确认的 SHA-256 计划摘要不匹配', {
      action,
    })
  }

  return Object.freeze({
    valid: true as const,
    planId,
    planDigest,
    instanceId,
    action,
    expiresAt,
    remainingMs: expiresAt - nowMs,
  })
}

// ---------- Management Request Validation ----------

export interface ManagementRequest {
  readonly apiVersion: ManagementApiVersion
  readonly instanceId: string
  readonly action: ManagementActionId
  readonly callerSurface: CallerSurface
  readonly tokenKind?: TokenKind
  readonly scopes?: readonly ManagementScope[]
  readonly params?: Readonly<Record<string, unknown>>
  readonly confirmation?: ManagementPlanConfirmation
  readonly requestId?: string
  readonly traceId?: string
}

export interface ManagementRequestContext {
  readonly instanceId: string
  readonly grantedScopes?: readonly ManagementScope[]
  readonly supportedApiVersions?: readonly ManagementApiVersion[]
  readonly tokenKind?: TokenKind
  readonly nowMs?: number
  readonly plan?: ManagementPlan
  readonly usedPlanIds?: ReadonlySet<string> | readonly string[]
}

export interface ValidatedManagementRequest {
  readonly apiVersion: ManagementApiVersion
  readonly instanceId: string
  readonly action: ManagementActionId
  readonly actionSpec: ManagementActionSpec<ManagementActionId>
  readonly callerSurface: CallerSurface
  readonly tokenKind: Exclude<TokenKind, 'business-session'>
  readonly scopes: readonly ManagementScope[]
  readonly params: Readonly<Record<string, unknown>>
  readonly confirmation?: ValidatedPlanConfirmation | ReturnType<typeof readConfirmationShape>
  readonly requestId?: string
  readonly traceId?: string
}

function readScopes(raw: unknown, path: string): readonly ManagementScope[] {
  const seen = new Set<ManagementScope>()
  const parsed = mgmtList(
    raw,
    path,
    (value, loc) => {
      if (typeof value !== 'string' || !MANAGEMENT_SCOPE_SET.has(value)) {
        failManagement('SCOPE_VIOLATION', loc, '包含未声明或越权的管理作用域')
      }
      const scope = value as ManagementScope
      if (seen.has(scope)) {
        failManagement('INVALID_REQUEST', loc, '作用域条目重复')
      }
      seen.add(scope)
      return scope
    },
    'INVALID_REQUEST',
  )
  return parsed
}

/**
 * Validates an incoming management API request against runtime instance context:
 * checks strict plain-object shape, API version negotiation, instance binding (`INSTANCE_MISMATCH`),
 * caller surface & token isolation (`UNAUTHORIZED` / `FORBIDDEN` / `LOCAL_CLI_ONLY`),
 * least-privilege scopes (`SCOPE_VIOLATION`), and plan confirmation when required.
 */
export function validateManagementRequest(
  raw: unknown,
  context: unknown,
): ValidatedManagementRequest {
  const ctx = mgmtRecord(
    context,
    'context',
    ['instanceId', 'grantedScopes', 'supportedApiVersions', 'tokenKind', 'nowMs', 'plan', 'usedPlanIds'],
    'INVALID_REQUEST',
  )
  const expectedInstanceId = mgmtId(ctx.instanceId, 'context.instanceId', 'INVALID_REQUEST')
  const supportedVersions =
    'supportedApiVersions' in ctx && ctx.supportedApiVersions !== undefined
      ? (mgmtList(
          ctx.supportedApiVersions,
          'context.supportedApiVersions',
          (v, loc) => {
            if (v !== 1) failManagement('INVALID_REQUEST', loc, '不支持的上下文版本配置')
            return v as ManagementApiVersion
          },
          'INVALID_REQUEST',
        ) as readonly ManagementApiVersion[])
      : SUPPORTED_MANAGEMENT_API_VERSIONS
  const grantedScopes =
    'grantedScopes' in ctx && ctx.grantedScopes !== undefined
      ? readScopes(ctx.grantedScopes, 'context.grantedScopes')
      : undefined
  let ctxTokenKind: TokenKind | undefined
  if ('tokenKind' in ctx && ctx.tokenKind !== undefined) {
    if (
      ctx.tokenKind !== 'business-session' &&
      ctx.tokenKind !== 'management-cli' &&
      ctx.tokenKind !== 'management-browser' &&
      ctx.tokenKind !== 'management-admin'
    ) {
      failManagement('INVALID_REQUEST', 'context.tokenKind', '无效的上下文凭据类型')
    }
    ctxTokenKind = ctx.tokenKind
  }

  const req = mgmtRecord(
    raw,
    '',
    [
      'apiVersion', 'instanceId', 'action', 'callerSurface', 'tokenKind',
      'scopes', 'params', 'confirmation', 'requestId', 'traceId',
    ],
    'INVALID_REQUEST',
  )

  if (!('apiVersion' in req)) {
    failManagement('INVALID_REQUEST', 'apiVersion', '缺少管理接口版本号')
  }
  const { negotiatedVersion } = negotiateManagementApiVersion(
    req.apiVersion,
    'apiVersion',
    supportedVersions,
  )

  const instanceId = mgmtId(req.instanceId, 'instanceId', 'INVALID_REQUEST')
  if (instanceId !== expectedInstanceId) {
    failManagement('INSTANCE_MISMATCH', 'instanceId', '请求目标实例与当前运行中的管理实例不一致')
  }

  if (req.callerSurface !== 'cli' && req.callerSurface !== 'browser-ui') {
    failManagement('INVALID_REQUEST', 'callerSurface', '调用来源必须为 cli 或 browser-ui')
  }
  const callerSurface: CallerSurface = req.callerSurface

  const rawHasTokenKind = 'tokenKind' in req && req.tokenKind !== undefined
  const effectiveTokenKind = rawHasTokenKind ? req.tokenKind : ctxTokenKind
  if (effectiveTokenKind === undefined || effectiveTokenKind === null || effectiveTokenKind === '') {
    failManagement('UNAUTHORIZED', 'tokenKind', '缺少已认证的管理访问凭据')
  }
  if (
    effectiveTokenKind !== 'business-session' &&
    effectiveTokenKind !== 'management-cli' &&
    effectiveTokenKind !== 'management-browser' &&
    effectiveTokenKind !== 'management-admin'
  ) {
    failManagement('UNAUTHORIZED', 'tokenKind', '不受信任的访问凭据类型')
  }
  if (rawHasTokenKind && ctxTokenKind !== undefined && req.tokenKind !== ctxTokenKind) {
    failManagement('FORBIDDEN', 'tokenKind', '请求声明的凭据类型与传输层认证不符', {
      channel: 'management-api',
      surface: callerSurface,
    })
  }
  if (effectiveTokenKind === 'business-session') {
    failManagement('FORBIDDEN', 'tokenKind', '管理接口禁止使用业务会话凭据', {
      channel: 'management-api',
      surface: callerSurface,
    })
  }
  if (callerSurface === 'browser-ui' && effectiveTokenKind !== 'management-browser') {
    failManagement('FORBIDDEN', 'tokenKind', '浏览器端禁止使用本机 CLI 或管理员凭据', {
      channel: 'management-api',
      surface: 'browser-ui',
    })
  }
  if (callerSurface === 'cli' && effectiveTokenKind === 'management-browser') {
    failManagement('FORBIDDEN', 'tokenKind', 'CLI 来源与浏览器会话凭据不匹配', {
      channel: 'management-api',
      surface: 'cli',
    })
  }

  if (typeof req.action !== 'string' || !req.action) {
    failManagement('INVALID_REQUEST', 'action', '缺少管理操作名称')
  }
  const isolation = validateChannelIsolation('management-api', req.action, effectiveTokenKind)
  const actionSpec = isolation.action
  const actionId = actionSpec.id as ManagementActionId

  let scopes: readonly ManagementScope[]
  if ('scopes' in req && req.scopes !== undefined) {
    scopes = readScopes(req.scopes, 'scopes')
  } else if (grantedScopes !== undefined) {
    scopes = grantedScopes
  } else {
    failManagement('SCOPE_VIOLATION', 'scopes', '缺少管理操作授权范围', {
      action: actionId,
    })
  }

  if (grantedScopes !== undefined) {
    const grantedSet = new Set<ManagementScope>(grantedScopes)
    for (let i = 0; i < scopes.length; i++) {
      if (!grantedSet.has(scopes[i])) {
        failManagement('SCOPE_VIOLATION', 'scopes[' + i + ']', '请求作用域超出已授予范围', {
          action: actionId,
        })
      }
    }
  }
  if (!scopes.includes(actionSpec.scope)) {
    failManagement('SCOPE_VIOLATION', 'scopes', '当前授权范围不包含该操作所需作用域', {
      action: actionId,
    })
  }

  let params: Readonly<Record<string, unknown>> = Object.freeze({})
  if ('params' in req && req.params !== undefined) {
    const checkedParams = mgmtRecord(req.params, 'params', undefined, 'INVALID_REQUEST')
    const cloned: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(checkedParams)) {
      cloned[k] = mgmtPlainJsonValue(v, field('params', k), 1)
    }
    params = Object.freeze(cloned)
  }

  let confirmation: ValidatedPlanConfirmation | ReturnType<typeof readConfirmationShape> | undefined
  if (actionSpec.requiresPlanConfirmation || ('confirmation' in req && req.confirmation !== undefined)) {
    if (!('confirmation' in req) || req.confirmation === undefined) {
      failManagement('PLAN_INVALID', 'confirmation', '该管理操作必须携带有效的变更计划确认', {
        action: actionId,
      })
    }
    if ('plan' in ctx && ctx.plan !== undefined) {
      const nowMs = typeof ctx.nowMs === 'number' ? ctx.nowMs : Date.now()
      const validatedConf = validatePlanConfirmation(
        ctx.plan,
        req.confirmation,
        nowMs,
        ctx.usedPlanIds as ReadonlySet<string> | readonly string[] | undefined,
      )
      if (validatedConf.instanceId !== instanceId) {
        failManagement('PLAN_CONFLICT', 'confirmation.instanceId', '计划实例与请求实例不一致', {
          action: actionId,
        })
      }
      if (validatedConf.action !== actionId) {
        failManagement('PLAN_CONFLICT', 'confirmation.action', '计划操作与请求操作不一致', {
          action: actionId,
        })
      }
      confirmation = validatedConf
    } else {
      const shape = readConfirmationShape(req.confirmation, 'confirmation')
      if (shape.callerSurface !== undefined && shape.callerSurface !== callerSurface) {
        failManagement('PLAN_CONFLICT', 'confirmation.callerSurface', '计划确认来源与请求来源不一致', {
          action: actionId,
        })
      }
      if (shape.instanceId !== instanceId) {
        failManagement('PLAN_CONFLICT', 'confirmation.instanceId', '计划确认实例与请求实例不一致', {
          action: actionId,
        })
      }
      if (shape.action !== actionId) {
        failManagement('PLAN_CONFLICT', 'confirmation.action', '计划确认操作与请求操作不一致', {
          action: actionId,
        })
      }
      confirmation = shape
    }
  }

  const requestId =
    'requestId' in req && req.requestId !== undefined
      ? mgmtSafeString(req.requestId, 'requestId', 'INVALID_REQUEST')
      : undefined
  const traceId =
    'traceId' in req && req.traceId !== undefined
      ? mgmtSafeString(req.traceId, 'traceId', 'INVALID_REQUEST')
      : undefined

  return Object.freeze({
    apiVersion: negotiatedVersion,
    instanceId,
    action: actionId,
    actionSpec,
    callerSurface,
    tokenKind: isolation.tokenKind,
    scopes,
    params,
    ...(confirmation !== undefined ? { confirmation } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
    ...(traceId !== undefined ? { traceId } : {}),
  })
}

// ---------- Structured Management Status & Capabilities Payload ----------

export const GATEWAY_SERVICE_STATUSES = Object.freeze([
  'ready',
  'degraded',
  'starting',
  'stopping',
  'stopped',
  'error',
] as const)
export type GatewayServiceStatus = (typeof GATEWAY_SERVICE_STATUSES)[number]

export const ENGINE_RUNTIME_STATUSES = Object.freeze([
  'not-installed',
  'ready',
  'degraded',
  'stopped',
  'failed',
  'restarting',
  'starting',
  'stopping',
] as const)
export type EngineRuntimeStatus = (typeof ENGINE_RUNTIME_STATUSES)[number]

export const MANAGEMENT_MODES = Object.freeze(['headless', 'with-ui'] as const)
export type ManagementMode = (typeof MANAGEMENT_MODES)[number]

export interface ManagementCapability {
  readonly available: boolean
  readonly reason?: string
  readonly recovery?: string
}

export interface ManagementEngineSummary {
  readonly id: string
  readonly status: EngineRuntimeStatus
  readonly alive: boolean
  readonly ready: boolean
  readonly version?: string
  readonly pending?: number
  readonly restarts?: number
  readonly autoStart?: boolean
  readonly lastError?: string
  readonly capabilities?: Readonly<Record<string, ManagementCapability>>
}

export interface ManagementStatusPayload {
  readonly status: GatewayServiceStatus
  readonly instanceId: string
  readonly pid: number
  readonly stateRoot: string
  readonly apiVersion: ManagementApiVersion
  readonly supportedApiVersions: readonly ManagementApiVersion[]
  readonly capabilities: Readonly<Record<string, ManagementCapability>>
  readonly engines: readonly ManagementEngineSummary[]
  readonly uiAttached: boolean
  readonly mode: ManagementMode
}

function readCapabilitiesMap(
  raw: unknown,
  path: string,
): Readonly<Record<string, ManagementCapability>> {
  const data = mgmtRecord(raw, path, undefined, 'INVALID_REQUEST')
  const out: Record<string, ManagementCapability> = {}
  for (const [key, value] of Object.entries(data)) {
    const loc = field(path, key)
    mgmtId(key, loc, 'INVALID_REQUEST')
    const item = mgmtRecord(value, loc, ['available', 'reason', 'recovery'], 'INVALID_REQUEST')
    if (typeof item.available !== 'boolean') {
      failManagement('INVALID_REQUEST', field(loc, 'available'), '能力可用性必须为布尔值')
    }
    const reason =
      'reason' in item && item.reason !== undefined
        ? mgmtSafeString(item.reason, field(loc, 'reason'), 'INVALID_REQUEST')
        : undefined
    const recovery =
      'recovery' in item && item.recovery !== undefined
        ? mgmtSafeString(item.recovery, field(loc, 'recovery'), 'INVALID_REQUEST')
        : undefined
    out[key] = Object.freeze({
      available: item.available,
      ...(reason !== undefined ? { reason } : {}),
      ...(recovery !== undefined ? { recovery } : {}),
    })
  }
  return Object.freeze(out)
}

function readEngineSummary(raw: unknown, path: string): ManagementEngineSummary {
  const row = mgmtRecord(
    raw,
    path,
    [
      'id', 'status', 'alive', 'ready', 'version',
      'pending', 'restarts', 'autoStart', 'lastError', 'capabilities',
    ],
    'INVALID_REQUEST',
  )
  const engineId = mgmtId(row.id, field(path, 'id'), 'INVALID_REQUEST')
  if (
    typeof row.status !== 'string' ||
    !(ENGINE_RUNTIME_STATUSES as readonly string[]).includes(row.status)
  ) {
    failManagement('INVALID_REQUEST', field(path, 'status'), '无效的受管引擎状态')
  }
  if (typeof row.alive !== 'boolean') {
    failManagement('INVALID_REQUEST', field(path, 'alive'), 'alive 必须为布尔值')
  }
  if (typeof row.ready !== 'boolean') {
    failManagement('INVALID_REQUEST', field(path, 'ready'), 'ready 必须为布尔值')
  }
  const version =
    'version' in row && row.version !== undefined
      ? mgmtSafeString(row.version, field(path, 'version'), 'INVALID_REQUEST')
      : undefined
  let pending: number | undefined
  if ('pending' in row && row.pending !== undefined) {
    if (typeof row.pending !== 'number' || !Number.isSafeInteger(row.pending) || row.pending < 0) {
      failManagement('INVALID_REQUEST', field(path, 'pending'), 'pending 必须为非负整数')
    }
    pending = row.pending
  }
  let restarts: number | undefined
  if ('restarts' in row && row.restarts !== undefined) {
    if (typeof row.restarts !== 'number' || !Number.isSafeInteger(row.restarts) || row.restarts < 0) {
      failManagement('INVALID_REQUEST', field(path, 'restarts'), 'restarts 必须为非负整数')
    }
    restarts = row.restarts
  }
  let autoStart: boolean | undefined
  if ('autoStart' in row && row.autoStart !== undefined) {
    if (typeof row.autoStart !== 'boolean') {
      failManagement('INVALID_REQUEST', field(path, 'autoStart'), 'autoStart 必须为布尔值')
    }
    autoStart = row.autoStart
  }
  const lastError =
    'lastError' in row && row.lastError !== undefined
      ? mgmtSafeString(row.lastError, field(path, 'lastError'), 'INVALID_REQUEST')
      : undefined
  const capabilities =
    'capabilities' in row && row.capabilities !== undefined
      ? readCapabilitiesMap(row.capabilities, field(path, 'capabilities'))
      : undefined

  return Object.freeze({
    id: engineId,
    status: row.status as EngineRuntimeStatus,
    alive: row.alive,
    ready: row.ready,
    ...(version !== undefined ? { version } : {}),
    ...(pending !== undefined ? { pending } : {}),
    ...(restarts !== undefined ? { restarts } : {}),
    ...(autoStart !== undefined ? { autoStart } : {}),
    ...(lastError !== undefined ? { lastError } : {}),
    ...(capabilities !== undefined ? { capabilities } : {}),
  })
}

/**
 * Strictly validates a structured Management API status & capabilities snapshot
 * shared by both pure CLI and optional browser UI surfaces.
 */
export function validateManagementStatusPayload(raw: unknown): ManagementStatusPayload {
  const data = mgmtRecord(
    raw,
    '',
    [
      'status', 'instanceId', 'pid', 'stateRoot', 'apiVersion',
      'supportedApiVersions', 'capabilities', 'engines', 'uiAttached', 'mode',
    ],
    'INVALID_REQUEST',
  )
  if (
    typeof data.status !== 'string' ||
    !(GATEWAY_SERVICE_STATUSES as readonly string[]).includes(data.status)
  ) {
    failManagement('INVALID_REQUEST', 'status', '无效的管理服务状态')
  }
  const instanceId = mgmtId(data.instanceId, 'instanceId', 'INVALID_REQUEST')
  if (typeof data.pid !== 'number' || !Number.isSafeInteger(data.pid) || data.pid <= 0) {
    failManagement('INVALID_REQUEST', 'pid', 'pid 必须为正整数')
  }
  const stateRoot = mgmtSafeString(data.stateRoot, 'stateRoot', 'INVALID_REQUEST')

  const { negotiatedVersion } = negotiateManagementApiVersion(data.apiVersion, 'apiVersion')

  const seenVersions = new Set<number>()
  const supportedApiVersions = mgmtList(
    data.supportedApiVersions,
    'supportedApiVersions',
    (item, loc) => {
      if (typeof item !== 'number' || !Number.isSafeInteger(item) || item <= 0) {
        failManagement('INVALID_REQUEST', loc, '无效的支持接口版本号')
      }
      if (seenVersions.has(item)) {
        failManagement('INVALID_REQUEST', loc, '支持的版本号列表不能重复')
      }
      seenVersions.add(item)
      return item as ManagementApiVersion
    },
    'INVALID_REQUEST',
  )
  if (!supportedApiVersions.includes(negotiatedVersion)) {
    failManagement('INVALID_REQUEST', 'supportedApiVersions', 'supportedApiVersions 必须包含当前 apiVersion')
  }

  const capabilities = readCapabilitiesMap(data.capabilities, 'capabilities')
  const engines = mgmtList(data.engines, 'engines', readEngineSummary, 'INVALID_REQUEST')

  if (typeof data.uiAttached !== 'boolean') {
    failManagement('INVALID_REQUEST', 'uiAttached', 'uiAttached 必须为布尔值')
  }
  if (data.mode !== 'headless' && data.mode !== 'with-ui') {
    failManagement('INVALID_REQUEST', 'mode', 'mode 必须为 headless 或 with-ui')
  }
  if ((data.mode === 'with-ui') !== data.uiAttached) {
    failManagement('INVALID_REQUEST', 'uiAttached', 'uiAttached 与 mode 状态不一致')
  }

  return Object.freeze({
    status: data.status as GatewayServiceStatus,
    instanceId,
    pid: data.pid,
    stateRoot,
    apiVersion: negotiatedVersion,
    supportedApiVersions,
    capabilities,
    engines,
    uiAttached: data.uiAttached,
    mode: data.mode,
  })
}
