/**
 * Unimap AST 模型（纯 TypeScript，无运行时依赖）
 *
 * 提取自应用层 `src/types/index.ts`，仅保留导图引擎所需的
 * 数据模型子集；应用层的富类型（数据集/代码仓/文献仓等）由宿主扩展。
 */

import type { NodeQuery } from './query.js'
export * from './query.js'
export * from './problemClassification.js'

// ---------- 节点基础 ----------

// 节点形状类型（rect/round/circle/cloud/bang/hexagon 与官方 Mermaid mindmap 形状对齐）
export type NodeShape = 'rect' | 'round' | 'diamond' | 'ellipse' | 'circle' | 'cloud' | 'bang' | 'hexagon'

// 节点样式
export interface NodeStyle {
    background?: string
    color?: string
    fontSize?: number
    fontWeight?: 'normal' | 'bold'
    shape?: NodeShape
    borderColor?: string
    borderWidth?: number
}

// 文献来源（NodeData.excerpt 引用；从应用层 LiteratureSource 精简而来）
export interface LiteratureSource {
    title: string
    author?: string
    year?: string
    locator?: string
}

// 多态指针投影类型
export type PolymorphicProjection =
    | 'badge'
    | 'card'
    | 'tree'
    | 'table'
    | 'code'
    | 'citation'
    | 'graph'
    | 'cards'
    | 'markdown'

// 多态指针引用规格
export interface PointerRefSpec {
    pointerId: string
    alias?: string
    projection: PolymorphicProjection
    params?: Record<string, unknown>
}

// 只在带类型的表格视图中记录渲染信息。原始单元格始终是文本，旧文件无需迁移。
export type TableCellType = { kind: 'formula' } | { kind: 'code'; language: string }

// 节点扩展数据
export interface NodeData {
    query?: NodeQuery
    note?: string
    hyperlink?: string
    image?: string
    imageWidth?: number
    imageAspectRatio?: number
    icon?: string
    priority?: number
    progress?: number
    tags?: string[]
    /** 官方 Mermaid `:::class1 class2` 附加类（导入/导出保留） */
    classes?: string[]
    code?: { language: string }
    math?: { display?: boolean }
    codeView?: { codeId: string }
    /** Original inline fence including delimiters, indentation and line endings. */
    codeFence?: string
    codeBlock?: { path: string; language: string; startLine: number; lines: string[]; source?: string }
    table?: { header: string[]; rows: string[][]; cellTypes?: (TableCellType | null)[][] }
    tableView?: { datasetId: string; rowIds: string[]; columnIds: string[]; cell?: true; elements?: (string | null)[][]; revision?: number }
    graphView?: {
        graphId: string
        definition?: string
        nodeIds?: string[]
        edgeTypeIds?: string[]
        width?: number
        height?: number
    }
    cellAnchor?: { row: number; col: number }
    ref?: { docId: string; nodeId: string; docName?: string }
    /** A vault-scoped occurrence. Live heads are resolved on VFS read, pins name one exact revision. */
    shared?: { id: string; mode: 'follow' | 'pinned'; revision?: string; shareStyle?: true }
    pointerRef?: PointerRefSpec
    excerptView?: { excerptId: string }
    excerpt?: { source: LiteratureSource; anchor?: string; text: string; contextBefore?: string; contextAfter?: string }
    /** 增量类型化树节点形态：'block'（类型化块）或 'edge-type'（边类型汇聚节点） */
    nodeKind?: 'block' | 'edge-type'
    /** Medium 基本类型。正文是可编辑的值表示，旧文件默认按文本读取。 */
    valueType?: 'text' | 'integer' | 'number' | 'boolean' | 'date' | 'null'
    /** 类型化块节点绑定的 UniDit 类型 ID */
    typeId?: string
    /** A local choice on this occurrence. Absence follows the type default. */
    entityView?: { id: string }
    /** 边类型汇聚节点对应的槽位角色（如 'definition' / 'sorry'） */
    edgeRole?: string
    /** 边类型汇聚节点期望的子块类型 ID（省略或 '*' 表示任意类型） */
    targetType?: string
}

// 概要定义
export interface NodeSummary {
    text: string
    startIndex: number
    endIndex: number
}

// 思维导图节点
export interface MindMapNode {
    id: string
    text: string
    parentId?: string
    children: MindMapNode[]
    isExpanded: boolean
    style?: NodeStyle
    data?: NodeData
    summary?: NodeSummary
    /** 自定义位置（自由拖拽后保存的坐标） */
    position?: { x: number; y: number }
    // 运行时数据（不持久化）
    _x?: number
    _y?: number
    _width?: number
    _height?: number
}

// ---------- 文档 ----------

// 布局类型
export type LayoutType = 'mind' | 'tree' | 'fishbone' | 'org'

// 主题类型
export type ThemeType = 'light' | 'dark' | 'fresh'

// 连线样式
export type ConnectionStyle = 'curve' | 'straight' | 'polyline'

// 思维导图文档
export interface MindMapDocument {
    id: string
    /** 文档类型标记：缺省/`mindmap` 均为导图（向后兼容旧 .olook） */
    type?: 'mindmap'
    name: string
    lastCodeLanguage?: string
    root: MindMapNode
    layout: LayoutType
    theme: ThemeType
    connectionStyle?: ConnectionStyle
    rainbowBranch?: boolean
    createdAt: number
    updatedAt: number
    version: string
}

// 视图状态
export interface ViewState {
    zoom: number
    panX: number
    panY: number
}

// 选中状态
export interface SelectionState {
    selectedIds: string[]
    focusedId?: string
}

// ---------- 流程图（独立文档类型，仅为 .um 包装完整性保留） ----------

export type FlowNodeKind = 'start' | 'end' | 'process' | 'decision' | 'io' | 'note'

export interface FlowNode {
    id: string
    kind: FlowNodeKind
    text: string
    position?: { x: number; y: number }
    style?: NodeStyle
    _x?: number
    _y?: number
    _width?: number
    _height?: number
}

export interface FlowEdge {
    id: string
    from: string
    to: string
    label?: string
}

export interface FlowDocument {
    id: string
    type: 'flowchart'
    name: string
    nodes: FlowNode[]
    edges: FlowEdge[]
    theme?: ThemeType
    createdAt: number
    updatedAt: number
    version: string
}

// ---------- Mermaid 多图文档（sequence / gantt / pie / class / …） ----------

/**
 * 通用 Mermaid 图文档：以原生 Mermaid DSL 为负载（`dsl` 字段保留原始图源），
 * `diagramKind` 对应 Diagram SDK 注册的 kind（sequence / gantt / pie / class / …）。
 */
export interface MermaidDiagramDocument {
    id: string
    /** 文档类型标记：通用 Mermaid 图 */
    type: 'diagram'
    /** 图类型（Diagram SDK kind，如 sequence / gantt / pie / c4） */
    diagramKind: string
    name: string
    /** 原生 Mermaid DSL 图源（不含 frontmatter） */
    dsl: string
    theme?: ThemeType
    createdAt: number
    updatedAt: number
    version: string
}

/** 存储层的文档联合类型 */
export type AnyDocument = MindMapDocument | FlowDocument | MermaidDiagramDocument

// ---------- 常量 ----------

export const LAYOUT_TYPES: readonly LayoutType[] = ['mind', 'tree', 'fishbone', 'org']
export const CONNECTION_STYLES: readonly ConnectionStyle[] = ['curve', 'straight', 'polyline']
export const THEME_TYPES: readonly ThemeType[] = ['light', 'dark', 'fresh']
export const POLYMORPHIC_PROJECTIONS: readonly PolymorphicProjection[] = [
    'badge',
    'card',
    'tree',
    'table',
    'code',
    'citation',
    'graph',
    'cards',
    'markdown',
]

// ---------- 类型守卫 ----------

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function isMindMapNode(v: unknown): v is MindMapNode {
    if (!isRecord(v)) return false
    return typeof v.id === 'string' && typeof v.text === 'string' && Array.isArray(v.children)
}

export function isLayoutType(v: unknown): v is LayoutType {
    return typeof v === 'string' && (LAYOUT_TYPES as readonly string[]).includes(v)
}

export function isConnectionStyle(v: unknown): v is ConnectionStyle {
    return typeof v === 'string' && (CONNECTION_STYLES as readonly string[]).includes(v)
}

export function isThemeType(v: unknown): v is ThemeType {
    return typeof v === 'string' && (THEME_TYPES as readonly string[]).includes(v)
}

export function isPolymorphicProjection(v: unknown): v is PolymorphicProjection {
    return typeof v === 'string' && (POLYMORPHIC_PROJECTIONS as readonly string[]).includes(v)
}

/** 流程图文档守卫（结构校验，比应用层「非导图即流程」的判别更严格） */
export function isFlowDocument(v: unknown): v is FlowDocument {
    if (!isRecord(v)) return false
    return v.type === 'flowchart' && typeof v.id === 'string' && typeof v.name === 'string'
        && Array.isArray(v.nodes) && Array.isArray(v.edges)
}

/** Mermaid 多图文档守卫（type=diagram 且携带合法 diagramKind 与 dsl 图源） */
export function isMermaidDiagramDocument(v: unknown): v is MermaidDiagramDocument {
    if (!isRecord(v)) return false
    return v.type === 'diagram' && typeof v.id === 'string' && typeof v.name === 'string'
        && typeof v.diagramKind === 'string' && v.diagramKind !== ''
        && typeof v.dsl === 'string'
        && typeof v.createdAt === 'number' && typeof v.updatedAt === 'number'
}

/** 导图文档守卫（结构校验：root 为合法节点、layout/theme 合法） */
export function isMindMapDocument(v: unknown): v is MindMapDocument {
    if (!isRecord(v) || isFlowDocument(v)) return false
    return typeof v.id === 'string' && typeof v.name === 'string'
        && isMindMapNode(v.root) && isLayoutType(v.layout) && isThemeType(v.theme)
        && typeof v.createdAt === 'number' && typeof v.updatedAt === 'number'
}

export function isAnyDocument(v: unknown): v is AnyDocument {
    return isMindMapDocument(v) || isFlowDocument(v) || isMermaidDiagramDocument(v)
}

// ---------- 工厂 ----------

let idCounter = 0

function genId(prefix: string): string {
    const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
    if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
        return `${prefix}_${cryptoObj.randomUUID()}`
    }
    idCounter += 1
    return `${prefix}_${Date.now().toString(36)}_${idCounter}`
}

export interface CreateMindMapNodeOptions extends Partial<Omit<MindMapNode, 'id' | 'children'>> {
    id?: string
    children?: MindMapNode[]
}

export function createMindMapNode(options: CreateMindMapNodeOptions = {}): MindMapNode {
    // 可选字段仅在显式提供时写入，保证 JSON roundtrip（deepStrictEqual）稳定性
    const node: MindMapNode = {
        id: options.id ?? genId('node'),
        text: options.text ?? '',
        children: options.children ?? [],
        isExpanded: options.isExpanded ?? true,
    }
    if (options.parentId !== undefined) node.parentId = options.parentId
    if (options.style !== undefined) node.style = options.style
    if (options.data !== undefined) node.data = options.data
    if (options.summary !== undefined) node.summary = options.summary
    if (options.position !== undefined) node.position = options.position
    return node
}

export interface CreateMindMapDocumentOptions extends Partial<Omit<MindMapDocument, 'id' | 'root'>> {
    id?: string
    root?: MindMapNode
    name?: string
}

export function createMindMapDocument(options: CreateMindMapDocumentOptions = {}): MindMapDocument {
    const now = Date.now()
    const doc: MindMapDocument = {
        id: options.id ?? genId('doc'),
        type: options.type ?? 'mindmap',
        name: options.name ?? '未命名导图',
        root: options.root ?? createMindMapNode({ text: options.name ?? '中心主题' }),
        layout: options.layout ?? 'mind',
        theme: options.theme ?? 'light',
        createdAt: options.createdAt ?? now,
        updatedAt: options.updatedAt ?? now,
        version: options.version ?? '1.0.0',
    }
    if (options.lastCodeLanguage !== undefined) doc.lastCodeLanguage = options.lastCodeLanguage
    if (options.connectionStyle !== undefined) doc.connectionStyle = options.connectionStyle
    if (options.rainbowBranch !== undefined) doc.rainbowBranch = options.rainbowBranch
    return doc
}

export * from './typed.js'
