/**
 * OneLook 核心类型定义
 *
 * 导图核心数据模型（节点 AST / 文档 / 视图与选中状态 / 流程图）自 v0.4.1 起
 * 由 `@uni/unimap-engine`（packages/unimap-engine）统一供给，此处仅做再导出，
 * 所有既有代码继续从 `@/types` 拿到完全一致的类型，无破坏性变更。
 * 宿主应用独有的富类型（数据集 / 代码仓 / 文献仓等）继续在本文件维护。
 */

// ---------- 导图引擎核心类型（再导出自 @uni/unimap-engine） ----------

export type {
    NodeShape,
    NodeStyle,
    LiteratureSource,
    NodeData,
    TableCellType,
    NodeSummary,
    MindMapNode,
    LayoutType,
    ThemeType,
    ConnectionStyle,
    MindMapDocument,
    ViewState,
    SelectionState,
    FlowNodeKind,
    FlowNode,
    FlowEdge,
    FlowDocument,
    MermaidDiagramDocument,
    AnyDocument,
    PolymorphicProjection,
    PointerRefSpec,
} from '@uni/unimap-engine'

// 引擎类型守卫（运行时函数）
export {
    isFlowDocument,
    isMindMapDocument,
    isMermaidDiagramDocument,
    POLYMORPHIC_PROJECTIONS,
    isPolymorphicProjection,
} from '@uni/unimap-engine'

// Diagram SDK（多图类型注册中心 / 四大交互范式，@uni/unimap-engine/sdk）
export type {
    InteractionParadigm,
    DiagramParseMeta,
    DiagramLayoutOptions,
    DiagramLayoutEngine,
    DiagramOperationContext,
    DiagramActionDefinition,
    DiagramDefinition,
    DiagramRegistry,
} from '@uni/unimap-engine/sdk'
export {
    INTERACTION_PARADIGMS,
    DIAGRAM_PARADIGM_BY_KIND,
    createDiagramRegistry,
    diagramRegistry,
    registerDiagramType,
    detectDiagramType,
    getDiagramDefinition,
    listDiagramTypes,
} from '@uni/unimap-engine/sdk'

// Mermaid 全谱系 Studio（23 种图类型 × 4 家族创作规格 / 可视化构造器）
export type {
    MermaidStudioFamily,
    MermaidStudioSnippet,
    MermaidStudioSpec,
    CreateMermaidDiagramOptions,
    MermaidNodeShape,
    MermaidRelationStyle,
    QuadrantPoint,
    MermaidBlock,
    MermaidBlocks,
} from '@uni/unimap-engine/sdk'
export {
    MERMAID_STUDIO_FAMILIES,
    MERMAID_STUDIO_FAMILY_BY_KIND,
    MERMAID_STUDIO_SPECS,
    listMermaidDiagramKinds,
    getMermaidStudioSpec,
    groupMermaidSpecsByFamily,
    createMermaidDiagramDocument,
    appendMermaidSnippet,
    buildMermaidNode,
    buildMermaidRelation,
    parseQuadrantPoints,
    rebuildQuadrantDsl,
    parseMermaidBlocks,
} from '@uni/unimap-engine/sdk'

// 本文件内部也使用引擎的 LiteratureSource
import type { LiteratureSource, TableCellType } from '@uni/unimap-engine'

// Wave 1 增量类型化编辑：扩展 MindMapNode.data 共享契约字段（.um 经 ::data(...) 自动无损持久化）
declare module '@uni/unimap-engine' {
    interface NodeData {
        math?: { display?: boolean }
        nodeKind?: 'block' | 'edge-type'
        typeId?: string
        edgeRole?: string
        targetType?: string
    }
}

export type { TypedNodeKind, UnionTypeSlot, UnionTypeSchema, EdgeSlotChoice } from '@/utils/typedNodes'

// ---------- 数据集（应用级全局数据库，存 IndexedDB，不随 .olook 走） ----------

// 数据集的列定义（如「峰度系数」「偏度」）
export interface DatasetColumn {
    id: string
    name: string
}

// 数据集的行（一个实体，如「正态分布」）；单元格按列 id 索引，文本支持 Markdown/$公式$
export interface DatasetRow {
    id: string
    cells: Record<string, string>
    cellTypes?: Record<string, TableCellType>
}

export interface Dataset {
    tensorBinding?: {revision: number; elements: {rowId:string;columnId:string;elementId:string}[]} | null
    id: string
    name: string
    columns: DatasetColumn[]
    rows: DatasetRow[]
    createdAt: number
    updatedAt: number
}

// ---------- 图数据集（粒子生命语义：边类型 = 沿边力学定律；类型间背景力走矩阵） ----------

// 节点类型 = 粒子种类（节点可多标签：typeIds 集合）
export interface GraphNodeType {
    id: string
    name: string
    color: string
}

/**
 * 边类型 = 一条沿边力学定律。
 * 力 F = linkStrength·(1 - dist/linkRadius)，方向沿 from→to：
 *  - 无向边：两端等量反向（各 F/2）
 *  - 有向边：from 端 +F·accelSplit、to 端 -F·(1-accelSplit)（模拟质量不一致，accelSplit = from 端加速度份额）
 */
export interface GraphEdgeType {
    id: string
    name: string
    directed: boolean
    /** 0..1：from 端的加速度份额（to 端 = 1 - accelSplit） */
    accelSplit: number
    params: {
        linkStrength: number   // 沿边力强度（正吸引/负排斥）
        linkRadius: number     // 沿边力作用半径 px
    }
}

export interface GraphNode {
    id: string
    /** 多标签集合（无序）；画布快捷指定 = 单标签集合 */
    typeIds: string[]
    label: string
    /** 自由键值属性（视图筛选/虚化/高亮用） */
    props: Record<string, string>
}

/** 数据层有向；无向边的物理作用对称（各 F/2） */
export interface GraphEdge {
    id: string
    typeId: string
    from: string
    to: string
}

export interface GraphDataset {
    id: string
    name: string
    nodeTypes: GraphNodeType[]
    edgeTypes: GraphEdgeType[]
    nodes: GraphNode[]
    edges: GraphEdge[]
    /**
     * 类型间背景力矩阵：M[a][b] = a 受 b 的力强度（[-1,1]，允许非对称，正负表方向：
     * 正 = 吸引，负 = 排斥），力程 = bgRadius。
     */
    bgMatrix: Record<string, Record<string, number>>
    /** 背景力统一作用半径 px */
    bgRadius: number
    createdAt: number
    updatedAt: number
}

// ---------- 代码仓数据集（Code：源码切片索引，存 .unimap/datasets/code/） ----------

export interface CodeSlice {
    id: string
    name: string
    /** 源文件相对 Vault 根的相对路径（正斜杠分隔） */
    path: string
    language: string
    /** 1-based 起始行（含） */
    startLine: number
    /** 1-based 结束行（含） */
    endLine: number
    /** 采集时内容快照（按行拆分，无换行符） */
    lines: string[]
    /** 保留每一行的实际换行符；旧记录可能只有 lines。 */
    source?: string
    createdAt: number
    updatedAt: number
}

// ---------- 文献仓数据集（Literature：原典/Markdown/论文摘录索引，存 .unimap/datasets/literature/） ----------

export interface LiteratureExcerpt {
    id: string
    name: string
    /** 源文件路径（相对 Vault 根，可缺省） */
    path?: string
    /** 文内锚点（标题 slug / 行号等，可缺省） */
    anchor?: string
    source: LiteratureSource
    /** 原文摘录 */
    text: string
    /** 上下文（视图快速展开用） */
    contextBefore?: string
    contextAfter?: string
    tags?: string[]
    createdAt: number
    updatedAt: number
}
