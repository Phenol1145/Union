import type { PanelId as RegistryPanelId } from '../panels/registry'

/**
 * Union 18 模块目录与独立工作台模块级导航契约
 *
 * 延续 OneLook (MIT) 独立桌面入口，按 Union 2.1 架构将 18 个业务模块全部
 * 通过 Wave 3 (#128–#132) 适配器接入独立工作台，同时保留按工作区禁用与
 * 缺失提示恢复能力。
 */

export type WorkbenchModuleAvailability = 'ready' | 'gateway' | 'adapter-pending'

export type WorkbenchModuleCategory =
  | 'workbench'
  | 'creation'
  | 'data'
  | 'literature'
  | 'compute'
  | 'agents'

export type WorkbenchModuleBatch = 'data' | 'editors' | 'research' | 'compute' | 'agents'

export interface WorkbenchModuleDescriptor {
  id: string
  extensionId: string
  label: string
  shortLabel: string
  category: WorkbenchModuleCategory
  categoryLabel: string
  batch: WorkbenchModuleBatch
  summary: string
  availability: WorkbenchModuleAvailability
  /** 内置右侧抽屉面板映射（复用 registry.ts） */
  registryPanelId?: RegistryPanelId
  /** 主舞台直接承载的文档路由 */
  documentKind?: 'mindmap' | 'table' | 'literature'
  /** 缺失或不可用时的替代操作建议 */
  fallbackAction?: {
    label: string
    targetNavId: string
  }
  /** 不可用时的说明文案 */
  pendingReason?: string
}

export interface WorkbenchPrimaryNavItem {
  id: string
  label: string
  badge: string
  kind: 'home' | 'document' | 'panel' | 'module'
  moduleId?: string
  registryPanelId?: RegistryPanelId
  shortcutHint?: string
}

export const WORKBENCH_PRIMARY_NAV: WorkbenchPrimaryNavItem[] = [
  { id: 'home', label: '工作台首页', badge: '入口', kind: 'home', shortcutHint: 'Alt+H' },
  { id: 'unimap', label: 'UniMap 导图', badge: '导图', kind: 'document', moduleId: 'unimap' },
  { id: 'unidata', label: 'UniData 表格', badge: '表格', kind: 'document', moduleId: 'unidata' },
  { id: 'unipapers', label: 'UniPapers 文献', badge: '文献', kind: 'document', moduleId: 'unipapers' },
  { id: 'pointer', label: 'Pointer 图谱', badge: '面板', kind: 'panel', moduleId: 'unistorage', registryPanelId: 'pointer' },
  { id: 'cards', label: 'UniAnki 卡片', badge: '面板', kind: 'panel', moduleId: 'unianki', registryPanelId: 'cards' },
  { id: 'quote', label: 'Quote 引用', badge: '面板', kind: 'panel', moduleId: 'unipapers', registryPanelId: 'quote' },
  { id: 'agents', label: 'UniAgents 遥测', badge: '面板', kind: 'panel', moduleId: 'uniagents', registryPanelId: 'agents' },
  { id: 'views', label: '独立视图', badge: '视图', kind: 'panel', moduleId: 'union', registryPanelId: 'views' },
]

/** 全部 18 个 Union 功能模块清单（对应 scripts/platform/single-host/v2-inventory.json，全部就绪） */
export const UNION_MODULES_CATALOG: WorkbenchModuleDescriptor[] = [
  {
    id: 'unimap',
    extensionId: 'union.unimap',
    label: 'UniMap 思维导图',
    shortLabel: '导图',
    category: 'creation',
    categoryLabel: '创作与导图',
    batch: 'data',
    summary: '多布局思维导图、流程图、Mermaid 视图与类型化节点/指针引用同步。',
    availability: 'ready',
    documentKind: 'mindmap',
  },
  {
    id: 'unistorage',
    extensionId: 'union.unistorage',
    label: 'UniStorage 资源与指针',
    shortLabel: '存储',
    category: 'data',
    categoryLabel: '数据与绑定',
    batch: 'data',
    summary: 'Vault 资源索引、Pointer Kernel 指针图谱、Storage → Abstract → Unique 制品编译与离线重开。',
    availability: 'ready',
    registryPanelId: 'pointer',
    fallbackAction: { label: '打开本地表格工作区', targetNavId: 'unidata' },
  },
  {
    id: 'unidata',
    extensionId: 'union.unidata',
    label: 'UniData 结构化表格',
    shortLabel: '表格',
    category: 'data',
    categoryLabel: '数据与绑定',
    batch: 'data',
    summary: '本地离线 / Vault 结构化表格数据集编辑、行列重排稳定引用与写回冲突防护。',
    availability: 'ready',
    documentKind: 'table',
  },
  {
    id: 'unidit',
    extensionId: 'union.unidit',
    label: 'UniDit 多态绑定与修订',
    shortLabel: '绑定',
    category: 'data',
    categoryLabel: '数据与绑定',
    batch: 'data',
    summary: '跨制品片段类型编辑、基本类型往返、Sidecar 修订校验与草稿保护。',
    availability: 'ready',
    fallbackAction: { label: '打开 UniMap 导图', targetNavId: 'unimap' },
  },
  {
    id: 'unikeys',
    extensionId: 'union.unikeys',
    label: 'UniKeys 键盘序列导航',
    shortLabel: '快捷键',
    category: 'creation',
    categoryLabel: '创作与导图',
    batch: 'editors',
    summary: '三态快捷键映射、状态机序列与输入框/IME 防劫持焦点仲裁。',
    availability: 'ready',
    fallbackAction: { label: '打开命令面板', targetNavId: 'home' },
  },
  {
    id: 'unisearch',
    extensionId: 'union.unisearch',
    label: 'UniSearch 检索与采集',
    shortLabel: '检索',
    category: 'literature',
    categoryLabel: '文献与复习',
    batch: 'research',
    summary: '离线索引检索与受控 FlowEngine 网页资料采集（禁止直连旁路）。',
    availability: 'ready',
    fallbackAction: { label: '打开文献工作区', targetNavId: 'unipapers' },
  },
  {
    id: 'unipapers',
    extensionId: 'union.unipapers',
    label: 'UniPapers 文献与摘录',
    shortLabel: '文献',
    category: 'literature',
    categoryLabel: '文献与复习',
    batch: 'research',
    summary: '文献元数据、PDF 页码选区溯源、批注与上下文锚点编辑，支持直接打开与离线保存。',
    availability: 'ready',
    documentKind: 'literature',
  },
  {
    id: 'unianki',
    extensionId: 'union.unianki',
    label: 'UniAnki 记忆卡片',
    shortLabel: '卡片',
    category: 'literature',
    categoryLabel: '文献与复习',
    batch: 'research',
    summary: 'FSRS-5 间隔重复复习队列、幂等摘录制卡与原文献页码跳回。',
    availability: 'ready',
    registryPanelId: 'cards',
    fallbackAction: { label: '打开文献摘录', targetNavId: 'unipapers' },
  },
  {
    id: 'unioffice',
    extensionId: 'union.unioffice',
    label: 'UniOffice 文档与导出',
    shortLabel: '文档',
    category: 'creation',
    categoryLabel: '创作与导图',
    batch: 'editors',
    summary: 'DOCX / XLSX / PPTX / PDF / MD 预览、离线重开与有损导出显式确认。',
    availability: 'ready',
    fallbackAction: { label: '打开表格工作区', targetNavId: 'unidata' },
  },
  {
    id: 'unidesign',
    extensionId: 'union.unidesign',
    label: 'UniDesign 矢量画板',
    shortLabel: '画板',
    category: 'creation',
    categoryLabel: '创作与导图',
    batch: 'editors',
    summary: 'SVG 矢量画板创作、来源溯源摘要与受限网格编辑。',
    availability: 'ready',
    fallbackAction: { label: '打开 UniMap 导图', targetNavId: 'unimap' },
  },
  {
    id: 'unichem',
    extensionId: 'union.unichem',
    label: 'UniChem 分子与晶体视图',
    shortLabel: '化学',
    category: 'creation',
    categoryLabel: '创作与导图',
    batch: 'editors',
    summary: 'CIF / XYZ / VASP 懒加载晶体预览、2-4 原子增量几何测量与遮挡安全选点。',
    availability: 'ready',
    fallbackAction: { label: '打开表格工作区', targetNavId: 'unidata' },
  },
  {
    id: 'unilab',
    extensionId: 'union.unilab',
    label: 'UniLab 受限代码实验',
    shortLabel: '实验',
    category: 'compute',
    categoryLabel: '计算与任务',
    batch: 'compute',
    summary: '固定修订代码格在 UniFlowEngine / QuickJS 受控执行，退出重开按 opId 对账。',
    availability: 'ready',
    fallbackAction: { label: '打开工作台首页', targetNavId: 'home' },
  },
  {
    id: 'unitime',
    extensionId: 'union.unitime',
    label: 'UniTime 任务与计时',
    shortLabel: '计时',
    category: 'compute',
    categoryLabel: '计算与任务',
    batch: 'compute',
    summary: '跨窗口单次结算计时器、日程计划与离线历史保留。',
    availability: 'ready',
    fallbackAction: { label: '打开工作台首页', targetNavId: 'home' },
  },
  {
    id: 'unimanager',
    extensionId: 'union.unimanager',
    label: 'UniManager 项目与任务',
    shortLabel: '项目',
    category: 'compute',
    categoryLabel: '计算与任务',
    batch: 'compute',
    summary: 'PRO 项目管理、里程碑同步、幂等建单与离线只读历史。',
    availability: 'ready',
    fallbackAction: { label: '查看 Agents 遥测', targetNavId: 'agents' },
  },
  {
    id: 'uniidentity',
    extensionId: 'union.uniidentity',
    label: 'UniIdentity 身份上下文',
    shortLabel: '身份',
    category: 'agents',
    categoryLabel: '身份与智能体',
    batch: 'agents',
    summary: '版本化身份片段组合与最小权限切换（零启动钥匙串探测）。',
    availability: 'ready',
    fallbackAction: { label: '打开独立视图', targetNavId: 'views' },
  },
  {
    id: 'uniskills',
    extensionId: 'union.uniskills',
    label: 'UniSkills 技能编排',
    shortLabel: '技能',
    category: 'agents',
    categoryLabel: '身份与智能体',
    batch: 'agents',
    summary: '版本化 SKILL.md 解析、排序与显式授权调用检查。',
    availability: 'ready',
    fallbackAction: { label: '打开独立视图', targetNavId: 'views' },
  },
  {
    id: 'uniagents',
    extensionId: 'union.uniagents',
    label: 'UniAgents 智能体工作台',
    shortLabel: '智能体',
    category: 'agents',
    categoryLabel: '身份与智能体',
    batch: 'agents',
    summary: '受控 Agent 任务派发、Tokens 遥测与脱敏历史记忆检索。',
    availability: 'ready',
    registryPanelId: 'agents',
    fallbackAction: { label: '打开独立视图', targetNavId: 'views' },
  },
  {
    id: 'unimcp',
    extensionId: 'union.unimcp',
    label: 'UniMCP 工具策略与路由',
    shortLabel: 'MCP',
    category: 'agents',
    categoryLabel: '身份与智能体',
    batch: 'agents',
    summary: '独立 MCP 工具策略、命名空间隔离、撤权阻断与调用审计。',
    availability: 'ready',
    fallbackAction: { label: '查看 Agents 遥测', targetNavId: 'agents' },
  },
]

export interface MissingModulePromptInfo {
  moduleId: string
  extensionId: string
  title: string
  reasonCode: 'disabled' | 'adapter-pending' | 'unknown'
  reasonTitle: string
  detail: string
  canReenable: boolean
  fallbackAction: { label: string; targetNavId: string }
}

export function findModuleDescriptor(moduleId: string): WorkbenchModuleDescriptor | undefined {
  return UNION_MODULES_CATALOG.find(m => m.id === moduleId || m.extensionId === moduleId)
}

/**
 * 判断模块是否缺失或被禁用，并生成清晰的提示信息
 */
export function resolveMissingModulePrompt(
  moduleId: string,
  disabledModules: readonly string[],
  catalog: readonly WorkbenchModuleDescriptor[] = UNION_MODULES_CATALOG,
): MissingModulePromptInfo | null {
  const cleanId = moduleId.trim().toLowerCase()
  const mod = catalog.find(m => m.id === cleanId || m.extensionId === cleanId)

  if (!mod) {
    return {
      moduleId: moduleId || 'unknown',
      extensionId: moduleId.startsWith('union.') ? moduleId : `union.${moduleId || 'unknown'}`,
      title: `未找到模块「${moduleId || 'unknown'}」`,
      reasonCode: 'unknown',
      reasonTitle: '模块未注册或路径无效',
      detail: '当前工作台模块清单中不存在该模块标识。请检查模块名称或返回工作台首页选择已安装模块。',
      canReenable: false,
      fallbackAction: { label: '返回工作台首页', targetNavId: 'home' },
    }
  }

  if (disabledModules.includes(mod.id)) {
    return {
      moduleId: mod.id,
      extensionId: mod.extensionId,
      title: `${mod.label} 当前已禁用`,
      reasonCode: 'disabled',
      reasonTitle: '模块已在当前工作台配置中停用',
      detail: `模块 ${mod.extensionId} 已被手动停用，相关编辑器与命令入口暂不可用。重新启用后即可恢复访问。`,
      canReenable: true,
      fallbackAction: mod.fallbackAction ?? { label: '返回工作台首页', targetNavId: 'home' },
    }
  }

  if (mod.availability === 'adapter-pending') {
    return {
      moduleId: mod.id,
      extensionId: mod.extensionId,
      title: `${mod.label} 尚未在当前外壳安装适配器`,
      reasonCode: 'adapter-pending',
      reasonTitle: '独立工作台适配器未安装 / 待挂载',
      detail: mod.pendingReason ?? `模块 ${mod.extensionId} 尚未挂载到独立工作台外壳，您仍可使用已就绪的导图、表格、文献与独立视图功能。`,
      canReenable: false,
      fallbackAction: mod.fallbackAction ?? { label: '返回工作台首页', targetNavId: 'home' },
    }
  }

  return null
}
