export const UI_MANIFEST_META = Object.freeze({
  schemaVersion: 1,
  id: 'unigateway.management-ui',
  name: 'UniGateway Management UI',
  kind: 'management-ui',
  version: '2.1.0',
  entrypoint: 'index.html',
  managementApiCompat: Object.freeze({
    protocol: 'unigateway-management-api',
    minVersion: 1,
    maxVersion: 1,
    supportedVersions: Object.freeze([1]),
    range: '>=1 <2',
    contractRef: 'packages/platform-contracts/src/gatewayManagement.ts',
  }),
  runtimeRequirements: Object.freeze({
    requiresSourceTree: false,
    requiresDevServer: false,
    requiresVsCode: false,
    requiresNetworkCdn: false,
    supportedBrowsers: 'ES2022+',
  }),
})

export const OPERATIONAL_STATES = Object.freeze([
  'disconnected',
  'version-incompatible',
  'restricted',
  'engine-not-installed',
  'degraded',
  'connected',
])

export const NAV_PAGES = Object.freeze([
  '概览',
  '软件包',
  '服务与健康',
  '路由',
  '权限',
  '日志',
  '更新',
  '远端连接',
])

export const ICON_PATHS = Object.freeze({
  概览: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  软件包: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  服务与健康: 'M2 12h5l3-8 4 16 3-8h5',
  路由: 'M3 5h8l4 4m-2 6 3 4h5M3 19h5l8-14h5m-3-3 3 3-3 3m0 8 3 3-3 3',
  权限: 'M12 2 3 6v6c0 4.5 4 8 9 10 5-2 9-5.5 9-10V6zM8 12l3 3 5-6',
  日志: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h4',
  更新: 'M20 4v6h-6M4 20v-6h6M4 10a8 8 0 0 1 15-2M20 14a8 8 0 0 1-15 2',
  远端连接: 'M3 7h5v5H3zM16 7h5v5h-5zM8 9h8M5.5 12v5h13v-5M10 17v4h4v-4',
  knowledge: 'M12 6Q8 2 2 4v15q6-2 10 2 4-4 10-2V4Q16 2 12 6v15',
  research: 'M8 3h8M10 3v7L4 20q0 1 2 1h12q2 0 2-1l-6-10V3M8 14h8',
  automation: 'M13 2 4 14h7l-1 8 10-13h-8z',
})

export const DISPLAY_NAMES = Object.freeze({
  unidataengine: 'UniDataEngine',
  uniflowengine: 'UniFlowEngine',
  'unistorage.cell-picker': 'UniStorage 选区面板',
  'unimap.node-editor': 'UniMap 节点编辑器',
})

export const ENGINE_STATUS_TEXT = Object.freeze({
  'not-installed': '未安装',
  ready: '运行中',
  degraded: '部分能力不可用',
  stopped: '已停止',
  failed: '启动失败',
  restarting: '重启中',
  starting: '启动中',
  stopping: '停止中',
})

export const PERMISSION_NAMES = Object.freeze({
  read: '读取',
  write: '写入',
  network: '联网',
  execute: '执行',
  'local-admin': '本机管理',
})

export const CAPABILITY_LABELS = Object.freeze({
  library: '数据库',
  lean: 'Lean 类型核',
  executor: '执行器',
})

export const SCENARIOS = Object.freeze({
  knowledge: ['知识管理', '整理资料，编辑文档，检索本地知识库。'],
  research: ['科研计算', '管理知识库，运行计算任务与研究工作流。'],
  automation: ['自动化', '编排工作流，运行已授权的自动化任务。'],
})

export const ACTION_LABELS = Object.freeze({
  status: '读取本机管理状态',
  session: '建立浏览器管理会话',
  profile: '生成变更计划预览',
  plan: '生成变更计划预览',
  'plan.pending': '读取待确认变更计划',
  'plan.cancel': '取消待确认变更计划',
  apply: '校验并应用变更计划',
  import: '导入并验签离线发行包',
  refresh: '同步发行源目录',
  start: '启动受管引擎',
  stop: '停止受管引擎',
  restart: '重启受管引擎',
  probe: '探测引擎与远端健康状态',
  grant: '授予业务操作权限',
  revoke: '撤销业务操作权限',
  connect: '接入预配置远端',
  disconnect: '断开远端连接',
  logs: '读取脱敏操作日志',
})

export const ERROR_MESSAGES = Object.freeze({
  UNSUPPORTED_API_VERSION: '管理界面与本机守护进程的管理接口版本不兼容。',
  INSTANCE_MISMATCH: '目标实例标识与当前运行的管理守护进程不一致，请刷新连接。',
  UNAUTHORIZED: '管理会话已过期或未授权，请在本机终端重新获取一次性登录链接。',
  FORBIDDEN: '当前会话或凭据无权执行该操作。',
  LOCAL_CLI_ONLY: '该高危管理操作仅限本机 CLI 执行，浏览器界面禁止调用。',
  BUSINESS_RPC_FORBIDDEN: '业务 RPC 与管理通道严格隔离，禁止跨通道调用。',
  SCOPE_VIOLATION: '当前浏览器会话缺少执行该操作所需的管理作用域。',
  PLAN_EXPIRED: '变更计划已过期，请重新生成预览计划后再确认。',
  PLAN_INVALID: '变更计划或确认摘要格式无效，请重新生成计划。',
  PLAN_CONFLICT: '变更计划已被替换、消费或与目标实例不匹配，已阻止重复提交。',
  INVALID_REQUEST: '请求参数格式无效，请检查输入后重试。',
  NOT_FOUND: '未找到目标组件、授权或管理操作。',
  TIMEOUT: '本机管理请求超时，守护进程可能正在处理长任务或无响应。',
  INTERNAL: '本机管理守护进程内部状态异常。',
  NO_CHANGES: '所选组件版本已安装，无需变更。',
  NOT_INSTALLED: '请先安装目标组件后再执行操作。',
  PINNED: '当前组件版本已固定，请先解除固定或使用修复/显式版本。',
  NO_PREVIOUS: '没有可回退的上一版本槽位。',
  CONFLICT: '提供者、版本或依赖存在冲突，请检查组件与运行状态。',
  BUSY: '本机管理守护进程正在执行另一项操作，请稍候重试。',
  CONFIRMATION_REQUIRED: '必须明确确认与预览一致的计划 ID 后才能执行变更。',
  EADDRINUSE: '端口被占用，请检查是否已有其他实例占用监听端口。',
  SOURCE_FAILED: '无法访问配置的发行源，请重试或导入签名离线包。',
  INVALID_SOURCE: '尚未配置有效发行源，可先导入签名离线包。',
  INVALID_RELEASE: '离线发行包格式或清单无效，请导入有效的签名发行包。',
  DIGEST_MISMATCH: '受管文件校验摘要不匹配，请在“更新”页执行修复或重新安装。',
  CAPABILITY_FAILED: '候选能力检查未通过，已请求恢复原版本。',
  UNREACHABLE: '远端地址不可达，请检查网络与远端服务状态。',
  BAD_SIGNATURE: '发行包签名校验失败，已拒绝加载。',
  UNKNOWN_PUBLISHER: '发行包发布者不在本机受信公钥列表中。',
  NETWORK_ERROR: '无法连接到本机 UniGateway 管理服务。',
  HTTP_ERROR: '本机管理服务返回异常状态。',
})

export const STATE_META = Object.freeze({
  disconnected: Object.freeze({
    badge: '未连接',
    tone: 'error',
    title: '未连接到本机 UniGateway 管理服务',
  }),
  'version-incompatible': Object.freeze({
    badge: '版本不兼容',
    tone: 'error',
    title: 'UI 与守护进程的管理接口版本不兼容',
  }),
  restricted: Object.freeze({
    badge: '权限受限',
    tone: 'warn',
    title: '当前操作或会话权限受限',
  }),
  'engine-not-installed': Object.freeze({
    badge: '引擎未安装',
    tone: 'info',
    title: '尚未安装本机引擎，请先选择用途并完成引导安装',
  }),
  degraded: Object.freeze({
    badge: '能力降级',
    tone: 'warn',
    title: '已连接，但部分引擎或能力处于降级/不可用状态',
  }),
  connected: Object.freeze({
    badge: '已连接',
    tone: 'ok',
    title: '已连接到本机 UniGateway 管理服务',
  }),
})
