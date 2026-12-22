export const ONBOARDING_UI_MANIFEST_META = Object.freeze({
  schemaVersion: 1,
  id: 'unigateway.onboarding-launcher',
  name: 'UniGateway GUI First-Launch Onboarding',
  kind: 'onboarding-launcher',
  version: '2.1.0',
  entrypoint: 'index.html',
  requiresManagementUi: false,
  contractRef: 'packages/platform-contracts/src/onboarding.ts',
  runtimeRequirements: Object.freeze({
    requiresSourceTree: false,
    requiresDevServer: false,
    requiresVsCode: false,
    requiresNetworkCdn: false,
    requiresManagementUi: false,
    supportedBrowsers: 'ES2022+',
  }),
})

export const STEP_LABELS = Object.freeze({
  'verify-source': '[1/5] 校验安装源与签名摘要 (verify-source)',
  'prepare-dirs': '[2/5] 准备受管状态目录与权限 (prepare-dirs)',
  'install-packages': '[3/5] 安装与验证组件包 (install-packages)',
  'configure-services': '[4/5] 配置并启动本地/远端服务 (configure-services)',
  'probe-health': '[5/5] 探测服务 /health 与能力状态 (probe-health)',
})

export const COMBINATION_CARDS = Object.freeze([
  {
    id: 'cli-only',
    title: '仅 CLI 与受管引擎 (cli-only)',
    badge: '[0 MB 界面下载]',
    summary: '只安装无头 UniGateway 核心与所选引擎，不安装管理 UI 或工作台。',
  },
  {
    id: 'cli-plus-ui',
    title: 'CLI + 可选管理 UI (cli-plus-ui)',
    badge: '[推荐管理台]',
    summary: '安装 UniGateway 核心、引擎与可选管理台，首开后即可图形化查看健康与日志。',
  },
  {
    id: 'cli-plus-workbench',
    title: 'CLI + Union 独立工作台 (cli-plus-workbench)',
    badge: '[直达工作区]',
    summary: '安装 UniGateway 核心与 18 模块 Union 独立工作台（无需 VS Code 或管理 UI）。',
  },
  {
    id: 'cli-plus-ui-workbench',
    title: 'CLI + 管理 UI + 独立工作台 (cli-plus-ui-workbench)',
    badge: '[完整图形体验]',
    summary: '同时安装管理 UI 与 Union 独立工作台，首开后可自由切换两个真实入口。',
  },
  {
    id: 'skip-for-now',
    title: '暂不安装并跳过 (skip-for-now)',
    badge: '[可跳过 · 零写入]',
    summary: '跳过首次安装并退出，不修改本机配置或目录。',
  },
])

export const PURPOSE_CARDS = Object.freeze([
  {
    id: 'research',
    title: '科研计算（双引擎）',
    summary: '同时启用 UniDataEngine 与 UniFlowEngine，兼顾知识图谱表格与受控代码格工作流。',
    engines: ['unidataengine', 'uniflowengine'],
  },
  {
    id: 'knowledge',
    title: '数据与知识管理（单引擎）',
    summary: '仅启用 UniDataEngine，用于资料整理、文档快照、表格与知识检索。',
    engines: ['unidataengine'],
  },
  {
    id: 'automation',
    title: '自动化工作流（单引擎）',
    summary: '仅启用 UniFlowEngine，在隔离执行器中运行受控任务与工作流。',
    engines: ['uniflowengine'],
  },
  {
    id: 'attach-existing',
    title: '接入已有本地服务 (attach-existing)',
    summary: '复用当前运行中的 UniGateway 实例与已有工作区，不覆盖既有 0600 凭据。',
    engines: [],
  },
  {
    id: 'remote-attach',
    title: '连接远端 UniGateway 服务 (remote-attach)',
    summary: '探测并接入远端受控服务端点（非回环强制 TLS），无需强制安装本地引擎。',
    engines: [],
  },
])

export const COMPONENT_LABELS = Object.freeze({
  unigateway: 'UniGateway 核心网关与 CLI',
  unidataengine: 'UniDataEngine 数据与知识引擎',
  uniflowengine: 'UniFlowEngine 工作流与计算引擎',
  'unigateway.management-ui': 'UniGateway 管理界面（可选 Web UI）',
  'union.workbench': 'Union 独立工作台（18 模块）',
  'unistorage.cell-picker': 'UniStorage 选区面板（可选视图）',
  'unimap.node-editor': 'UniMap 节点编辑器（可选视图）',
})

export const ACTION_LABELS = Object.freeze({
  install: '安装',
  reuse: '复用已有',
  upgrade: '升级',
  skip: '跳过',
  'attach-remote': '接入远端',
  recover: '检查点恢复',
})

export const PERMISSION_LABELS = Object.freeze({
  read: '读取',
  write: '写入',
  network: '联网',
  execute: '执行',
  'local-admin': '本机管理',
})
