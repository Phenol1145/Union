import { WORKBENCH_HOST_DIFFERENCES } from '../adapters/catalog'
import { UNION_MODULES_CATALOG, type WorkbenchModuleBatch } from './modules'

export type StandaloneOfflineSupport =
  | 'full-local'
  | 'local-with-gateway-sync'
  | 'gateway-required-for-exec'

export interface WorkbenchModuleParityEntry {
  readonly moduleId: string
  readonly extensionId: string
  readonly label: string
  readonly batch: WorkbenchModuleBatch
  readonly offlineSupport: StandaloneOfflineSupport
  /** Code-verified operations available in the standalone workbench. */
  readonly supportedStandaloneOps: readonly string[]
  /** Exact capability differences compared with the VS Code host. */
  readonly vscodeDifferences: readonly string[]
  /** Capabilities that are explicitly unsupported or unverified in standalone mode. */
  readonly unverifiedOrUnsupported: readonly string[]
  /** Whether persisted records from this module are included in union.local-workspace.v1 backup. */
  readonly includedInLocalBackup: boolean
  readonly backupScopeNote: string
}

const DIFF_SUMMARY = new Map(
  WORKBENCH_HOST_DIFFERENCES.map(d => [d.id, `${d.vscodeSurface} -> ${d.standaloneFallback}`]),
)

function diffText(...ids: string[]): readonly string[] {
  return Object.freeze(ids.map(id => DIFF_SUMMARY.get(id) ?? id))
}

/**
 * Code-backed 18-module standalone workbench capability & VS Code parity manifest.
 *
 * Every entry strictly reflects what is implemented and verified in `apps/unimap-desktop`.
 * Unverified or host-only capabilities are explicitly listed in `unverifiedOrUnsupported`
 * and must never be reported as available.
 */
export const WORKBENCH_MODULE_PARITY_MATRIX: readonly WorkbenchModuleParityEntry[] = Object.freeze([
  Object.freeze({
    moduleId: 'unimap',
    extensionId: 'union.unimap',
    label: 'UniMap 思维导图',
    batch: 'data',
    offlineSupport: 'local-with-gateway-sync',
    supportedStandaloneOps: Object.freeze([
      '本地 IndexedDB (OneLookDB) 创建、编辑与重开导图/流程图/Mermaid 文档',
      '通过 File System Access API 打开本机 .um 文件执行根节点协同编辑、冲突拦截与手动导出草稿副本',
      '节点绑定 UniData 表格切片与 Revision Pointer 引用',
      '纳入 32 MiB 明文工作区备份与副本恢复 (records.documents / codeSlices / graphs)',
    ]),
    vscodeDifferences: diffText('diff.editorGroups', 'diff.customEditors', 'diff.workspaceFs'),
    unverifiedOrUnsupported: Object.freeze([
      '不支持 OS 级 .um/.olook 双击静态关联打开',
      '本机 .um 协同写入当前仅原地替换根节点 text 字段，不包含全图双向增量合并或实时 CRDT 多人编辑',
    ]),
    includedInLocalBackup: true,
    backupScopeNote: '包含已保存的 documents、codeSlices、graphs 及 data 批 table.doc；不含未提交草稿。',
  }),
  Object.freeze({
    moduleId: 'unikeys',
    extensionId: 'union.unikeys',
    label: 'UniKeys 键盘序列导航',
    batch: 'editors',
    offlineSupport: 'full-local',
    supportedStandaloneOps: Object.freeze([
      '内置 arrows / jk / off 三态导航方案切换与状态机序列校验',
      'IME 组合态、输入框、textarea、表格编辑态与终端焦点防劫持仲裁',
      '自定义键位配置静态安全分析与冲突诊断',
    ]),
    vscodeDifferences: diffText('diff.editorGroups'),
    unverifiedOrUnsupported: Object.freeze([
      '不接管 VS Code 全局 keybindings.json 或宿主原生快捷键上下文 (when clause)',
      '未纳入工作区 32 MiB 备份文件（仅本地运行时/偏好状态）',
    ]),
    includedInLocalBackup: false,
    backupScopeNote: '属于编辑器运行时配置，不包含在 union.local-workspace.v1 备份中。',
  }),
  Object.freeze({
    moduleId: 'unidit',
    extensionId: 'union.unidit',
    label: 'UniDit 多态绑定与修订',
    batch: 'data',
    offlineSupport: 'local-with-gateway-sync',
    supportedStandaloneOps: Object.freeze([
      '内置 4 种基本类型字段编辑、解析往返校验与修订递增 (@rev)',
      'Revision Pointer URI 校验与绑定一致性检查',
      '本地按工作区隔离持久化 (union:workbench:data:v1:<ws>:type) 并纳入 32 MiB 工作区备份',
    ]),
    vscodeDifferences: diffText('diff.editorGroups', 'diff.languagesAndGrammars'),
    unverifiedOrUnsupported: Object.freeze([
      '离线模式不执行远端 Sidecar Cluster 传播与多文件源码重构',
      '不加载 VS Code TextMate 语法引擎',
    ]),
    includedInLocalBackup: true,
    backupScopeNote: '包含已保存的 type 槽位记录并逐字段校验；未保存编辑草稿不导出。',
  }),
  Object.freeze({
    moduleId: 'unistorage',
    extensionId: 'union.unistorage',
    label: 'UniStorage 资源与指针',
    batch: 'data',
    offlineSupport: 'local-with-gateway-sync',
    supportedStandaloneOps: Object.freeze([
      '按工作区隔离的 Storage 单元格检索、Abstract 切片构建与 Unique 制品编译及离线重开',
      '写回预览、显式取消与修订冲突校验',
      '连接 UniGateway 后通过右侧 Pointer 面板执行 Vault 指针同步与查询',
    ]),
    vscodeDifferences: diffText('diff.workspaceFs', 'diff.editorGroups'),
    unverifiedOrUnsupported: Object.freeze([
      '独立工作台无法直接扫描任意本机磁盘目录或监听 OS 文件系统事件',
      '离线模式无法执行远端 Pointer Kernel Cypher/SQL 查询',
    ]),
    includedInLocalBackup: true,
    backupScopeNote: '包含已保存的 graphs 与 tensorBinding 关联数据；不包含临时编译缓存或网关连接配置。',
  }),
  Object.freeze({
    moduleId: 'unioffice',
    extensionId: 'union.unioffice',
    label: 'UniOffice 文档与导出',
    batch: 'editors',
    offlineSupport: 'local-with-gateway-sync',
    supportedStandaloneOps: Object.freeze([
      '本地解析与预览 DOCX / XLSX / PPTX / PDF / MD / CSV / UDOC 文本、表格与幻灯片结构',
      '编辑文本草稿并按工作区离线重开（localStorage 缓存）',
      '导出 MD / TXT / CSV / JSON / UDOC / HTML 前执行有损特征评估与显式二次确认',
    ]),
    vscodeDifferences: diffText('diff.customEditors', 'diff.workspaceFs'),
    unverifiedOrUnsupported: Object.freeze([
      '离线模式不提供 LibreOffice / 原生 Office 忠实版面渲染或二进制 DOCX/XLSX/PPTX 回写',
      '未纳入 union.local-workspace.v1 32 MiB 工作区备份（属其他模块缓存）',
    ]),
    includedInLocalBackup: false,
    backupScopeNote: '编辑缓存存于模块本地存储，明确排除在 32 MiB 工作区备份之外。',
  }),
  Object.freeze({
    moduleId: 'unimanager',
    extensionId: 'union.unimanager',
    label: 'UniManager 项目与任务',
    batch: 'compute',
    offlineSupport: 'gateway-required-for-exec',
    supportedStandaloneOps: Object.freeze([
      '离线只读展示缓存的任务列表、里程碑与操作历史快照',
      '连接 UniGateway 并授权后执行 PRO 建单、状态流转与幂等 operationId 对账',
      '修订冲突时保留本地草稿而不静默覆盖远端任务',
    ]),
    vscodeDifferences: diffText('diff.secretStorage', 'diff.editorGroups'),
    unverifiedOrUnsupported: Object.freeze([
      '离线模式禁止创建或修改项目任务/里程碑',
      '禁止探测 OS 钥匙串或持有管理员凭据',
      '未纳入 32 MiB 工作区备份',
    ]),
    includedInLocalBackup: false,
    backupScopeNote: '项目同步镜像与未提交补丁草稿不包含在工作区备份中。',
  }),
  Object.freeze({
    moduleId: 'unidesign',
    extensionId: 'union.unidesign',
    label: 'UniDesign 矢量画板',
    batch: 'editors',
    offlineSupport: 'full-local',
    supportedStandaloneOps: Object.freeze([
      '受控 SVG 清洗解析与矢量图元（frame/rect/ellipse/text/path/line）网格编辑',
      '来源溯源摘要 (SHA-256 / revision) 与离线重开',
      '导出 SVG / unidesign-json / TXT 及有损导出显式确认',
    ]),
    vscodeDifferences: diffText('diff.customEditors', 'diff.workspaceFs'),
    unverifiedOrUnsupported: Object.freeze([
      '无法直接覆写任意本机磁盘 SVG 文件（仅浏览器下载导出）',
      '不支持复杂滤镜/脚本执行（安全清洗策略主动剥离危险 SVG 元素）',
      '未纳入 32 MiB 工作区备份',
    ]),
    includedInLocalBackup: false,
    backupScopeNote: '画板缓存存于 unidesign 模块本地存储，不包含在工作区备份中。',
  }),
  Object.freeze({
    moduleId: 'unipapers',
    extensionId: 'union.unipapers',
    label: 'UniPapers 文献与摘录',
    batch: 'research',
    offlineSupport: 'local-with-gateway-sync',
    supportedStandaloneOps: Object.freeze([
      '独立文献摘录工作区离线新建、编辑、保存与重开（IndexedDB literature 表）',
      '按页码与字符区间创建选区溯源锚点、批注并与 UniAnki 制卡联动跳回原文',
      '已保存的 literature 摘录纳入 32 MiB 明文工作区备份',
    ]),
    vscodeDifferences: diffText('diff.editorGroups', 'diff.workspaceFs'),
    unverifiedOrUnsupported: Object.freeze([
      '离线模式无法调用 Quote 服务解析在线 DOI/arXiv 元数据或拉取远程 PDF',
      '独立工作台当前使用文本页切片与合成 PDF 视图，未验证完整 PDF.js 二进制批注回写',
    ]),
    includedInLocalBackup: true,
    backupScopeNote: '包含 IndexedDB 中已保存的 literature 摘录；research 批合成页/批注缓存在模块独立存储中。',
  }),
  Object.freeze({
    moduleId: 'unianki',
    extensionId: 'union.unianki',
    label: 'UniAnki 记忆卡片',
    batch: 'research',
    offlineSupport: 'local-with-gateway-sync',
    supportedStandaloneOps: Object.freeze([
      '基于 @uni/unicards FSRS-5 引擎在本地创建牌组、从文献选区幂等制卡（Basic / Cloze）',
      '本地复习评分调度、撤销快照与原文献页码溯源跳回',
      '连接 UniGateway 后通过右侧 Cards 面板查看网关牌组统计',
    ]),
    vscodeDifferences: diffText('diff.workspaceFs'),
    unverifiedOrUnsupported: Object.freeze([
      '未验证 Anki `.apkg` 二进制包导入导出及外部 AnkiConnect 同步',
      '本地卡片库存于 research 模块缓存，未纳入 32 MiB 工作区备份',
    ]),
    includedInLocalBackup: false,
    backupScopeNote: '卡片与复习日志存于 research 模块独立存储，不包含在 union.local-workspace.v1 备份中。',
  }),
  Object.freeze({
    moduleId: 'unilab',
    extensionId: 'union.unilab',
    label: 'UniLab 受限代码实验',
    batch: 'compute',
    offlineSupport: 'gateway-required-for-exec',
    supportedStandaloneOps: Object.freeze([
      '离线只读预览固定修订代码格（不触发任何执行）',
      '连接 UniGateway 后按固定修订提交 UniFlowEngine 执行并生成 operationId',
      '关闭重开页面后按 operationId 对账执行状态、输出与取消',
    ]),
    vscodeDifferences: diffText('diff.localTerminal', 'diff.languagesAndGrammars'),
    unverifiedOrUnsupported: Object.freeze([
      '禁止在独立工作台前端执行本机 shell、Python 或未受控代码',
      '离线模式禁用提交按钮，不可本地运行实验',
      '未纳入 32 MiB 工作区备份',
    ]),
    includedInLocalBackup: false,
    backupScopeNote: '计算任务历史与操作收据不包含在 32 MiB 工作区备份中。',
  }),
  Object.freeze({
    moduleId: 'unisearch',
    extensionId: 'union.unisearch',
    label: 'UniSearch 检索与采集',
    batch: 'research',
    offlineSupport: 'local-with-gateway-sync',
    supportedStandaloneOps: Object.freeze([
      '离线检索当前工作区已索引的文献摘录与合成文献页',
      '连接 UniGateway 后通过受控 FlowEngine 传输检索外部资料并记录审计事件',
      '主动拦截 directFetch / bypassFlowEngine 等旁路直连参数',
    ]),
    vscodeDifferences: diffText('diff.workspaceFs', 'diff.localTerminal'),
    unverifiedOrUnsupported: Object.freeze([
      '离线模式禁止直接发起浏览器跨域外网抓取',
      '检索索引缓存与审计日志未纳入 32 MiB 工作区备份',
    ]),
    includedInLocalBackup: false,
    backupScopeNote: '检索索引由本地 literature 实时派生或存于模块缓存，不单独写入工作区备份。',
  }),
  Object.freeze({
    moduleId: 'uniagents',
    extensionId: 'union.uniagents',
    label: 'UniAgents 智能体工作台',
    batch: 'agents',
    offlineSupport: 'local-with-gateway-sync',
    supportedStandaloneOps: Object.freeze([
      '在独立工作台本地协调器中查看 Agent 类型声明、Tokens 遥测与脱敏记忆计数',
      '在显式授权凭证 (grantId) 下派发受控任务并记录操作回执',
      '连接 UniGateway 后通过右侧 Agents 面板查看远端遥测',
    ]),
    vscodeDifferences: diffText('diff.secretStorage', 'diff.localTerminal'),
    unverifiedOrUnsupported: Object.freeze([
      '独立工作台不直接持有外部 LLM API Key，也不启动本机子进程/终端 Agent',
      '未连接网关或外部宿主桥接时，仅运行本地受控模拟协调器而非真实云端模型调用',
      '授权记录与会话遥测严格排除在 32 MiB 工作区备份之外',
    ]),
    includedInLocalBackup: false,
    backupScopeNote: '会话、授权凭证与 Agent 遥测明确禁止导出到工作区备份。',
  }),
  Object.freeze({
    moduleId: 'unimcp',
    extensionId: 'union.unimcp',
    label: 'UniMCP 工具策略与路由',
    batch: 'agents',
    offlineSupport: 'gateway-required-for-exec',
    supportedStandaloneOps: Object.freeze([
      '在独立工作台内查看 MCP 工具策略（只读/命名空间白名单/禁用清单）与 JSON-RPC 协议分发',
      '显式授权校验、撤权即时阻断与工具调用审计回执',
      '连接网关桥接函数后按策略路由受控工具调用',
    ]),
    vscodeDifferences: diffText('diff.secretStorage', 'diff.localTerminal'),
    unverifiedOrUnsupported: Object.freeze([
      '独立工作台前端不支持拉起本机 stdio MCP 服务器子进程',
      '离线模式仅展示策略结构与本地只读声明，不触发外部工具副作用',
      '策略授权与调用审计不纳入 32 MiB 工作区备份',
    ]),
    includedInLocalBackup: false,
    backupScopeNote: 'MCP 授权策略与凭据上下文严格排除在工作区备份之外。',
  }),
  Object.freeze({
    moduleId: 'unichem',
    extensionId: 'union.unichem',
    label: 'UniChem 分子与晶体视图',
    batch: 'editors',
    offlineSupport: 'full-local',
    supportedStandaloneOps: Object.freeze([
      '本地解析与懒加载预览 CIF / XYZ / VASP 晶体与分子结构（内置 SrTiO3 等样本）',
      '2-4 原子增量几何测量（键长/最小镜像距离/键角/二面角）与退化几何保护',
      '遮挡安全选点与候选原子回退列表',
    ]),
    vscodeDifferences: diffText('diff.customEditors', 'diff.workspaceFs'),
    unverifiedOrUnsupported: Object.freeze([
      '不支持 OS 级 CIF/XYZ/VASP 静态自定义编辑器绑定或直接保存回原磁盘文件',
      '当前为 2D 投影 SVG 交互画布，未验证 WebGL 全屏重型轨迹动画或量子化学求解器',
      '未纳入 32 MiB 工作区备份',
    ]),
    includedInLocalBackup: false,
    backupScopeNote: '结构视图为会话态预览，不包含在 32 MiB 工作区备份中。',
  }),
  Object.freeze({
    moduleId: 'unidata',
    extensionId: 'union.unidata',
    label: 'UniData 结构化表格',
    batch: 'data',
    offlineSupport: 'local-with-gateway-sync',
    supportedStandaloneOps: Object.freeze([
      '独立表格工作区离线新建、编辑、保存与重开（不强制创建导图）',
      '代码/公式多态单元格编辑、行列重排稳定引用与过时控制器写入冲突拦截',
      '已保存的 datasets 与 tensorBinding 表格纳入 32 MiB 明文工作区备份',
    ]),
    vscodeDifferences: diffText('diff.customEditors', 'diff.workspaceFs'),
    unverifiedOrUnsupported: Object.freeze([
      '不支持直接挂载本机任意路径 CSV/Parquet 大文件流式读写',
      '离线模式不同步远端 Vault 修订',
    ]),
    includedInLocalBackup: true,
    backupScopeNote: '包含 IndexedDB datasets 与 data 批 table.dataset；未保存草稿不导出。',
  }),
  Object.freeze({
    moduleId: 'uniidentity',
    extensionId: 'union.uniidentity',
    label: 'UniIdentity 身份上下文',
    batch: 'agents',
    offlineSupport: 'full-local',
    supportedStandaloneOps: Object.freeze([
      '本地浏览、排序与组合版本化身份片段 (SYSTEM.md / SOUL.md / WORLD.md) 并计算摘要与 Token 估算',
      '启动阶段零 OS 钥匙串探测 (startupCredentialProbes === 0)',
      '严格保证选择身份绝不自动授予工具、MCP 或 Agent 执行权限',
    ]),
    vscodeDifferences: diffText('diff.secretStorage'),
    unverifiedOrUnsupported: Object.freeze([
      '禁止读写 OS 钥匙串、系统凭据或同步远端 OAuth Token',
      '身份授权与上下文不纳入 32 MiB 工作区备份',
    ]),
    includedInLocalBackup: false,
    backupScopeNote: '身份片段与权限上下文不包含在 union.local-workspace.v1 备份中。',
  }),
  Object.freeze({
    moduleId: 'uniskills',
    extensionId: 'union.uniskills',
    label: 'UniSkills 技能编排',
    batch: 'agents',
    offlineSupport: 'local-with-gateway-sync',
    supportedStandaloneOps: Object.freeze([
      '本地解析版本化 SKILL.md Frontmatter、技能排序与列表浏览',
      '显式授权凭证 (grantId) 下执行受控技能调用并产出回执',
      '未授权或撤权时拒绝执行',
    ]),
    vscodeDifferences: diffText('diff.secretStorage', 'diff.workspaceFs'),
    unverifiedOrUnsupported: Object.freeze([
      '独立工作台无法直接扫描本机用户目录 (~/.agents/skills) 或执行技能附带的本地 shell 脚本',
      '技能清单与调用回执未纳入 32 MiB 工作区备份',
    ]),
    includedInLocalBackup: false,
    backupScopeNote: '技能状态与调用回执不包含在 32 MiB 工作区备份中。',
  }),
  Object.freeze({
    moduleId: 'unitime',
    extensionId: 'union.unitime',
    label: 'UniTime 任务与计时',
    batch: 'compute',
    offlineSupport: 'local-with-gateway-sync',
    supportedStandaloneOps: Object.freeze([
      '本地自由计时与计划分段计时器启动、暂停、结算与离线历史记录保留',
      '跨窗口单次结算幂等保护 (settlementId) 与按工作区隔离存储',
      '连接 UniGateway 后与远端日程/任务对账',
    ]),
    vscodeDifferences: diffText('diff.languagesAndGrammars', 'diff.editorGroups'),
    unverifiedOrUnsupported: Object.freeze([
      '不加载 VS Code TextMate unitime-json 语法高亮（回退结构化面板视图）',
      '浏览器后台休眠/关闭标签页期间无操作系统常驻守护进程通知',
      '计时历史存于 compute 模块缓存，未纳入 32 MiB 工作区备份',
    ]),
    includedInLocalBackup: false,
    backupScopeNote: '计时记录与活动会话不包含在 union.local-workspace.v1 备份中。',
  }),
])

export function getModuleParityEntry(moduleId: string): WorkbenchModuleParityEntry | undefined {
  const key = moduleId.trim().toLowerCase()
  return WORKBENCH_MODULE_PARITY_MATRIX.find(
    entry => entry.moduleId === key || entry.extensionId === key,
  )
}

export function verifyParityCatalogAlignment(): {
  readonly aligned: boolean
  readonly missingInParity: readonly string[]
  readonly extraInParity: readonly string[]
} {
  const catalogIds = new Set(UNION_MODULES_CATALOG.map(m => m.id))
  const parityIds = new Set(WORKBENCH_MODULE_PARITY_MATRIX.map(m => m.moduleId))
  const missingInParity = [...catalogIds].filter(id => !parityIds.has(id))
  const extraInParity = [...parityIds].filter(id => !catalogIds.has(id))
  return {
    aligned: missingInParity.length === 0 && extraInParity.length === 0 && WORKBENCH_MODULE_PARITY_MATRIX.length === 18,
    missingInParity,
    extraInParity,
  }
}
