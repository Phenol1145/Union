/**
 * Unidoc 核心数据拓扑与流式块协议规范
 */

export type ProseBlockType =
    | 'heading'
    | 'paragraph'
    | 'code'
    | 'blockquote'
    | 'list'
    | 'divider'
    | 'callout'

export type LiveBlockType =
    | 'live-table'
    | 'live-graph'
    | 'live-code'
    | 'live-literature'
    | 'live-custom'

export type BlockType = ProseBlockType | LiveBlockType

export type DatasetCategory =
    | 'tables'
    | 'graphs'
    | 'code'
    | 'literature'
    | 'docs'
    | 'web'
    | 'materials'
    | 'mixed'

export interface BlockMeta {
    level?: number // 标题级别 1-6
    language?: string // 代码语言
    caption?: string // 标题/描述
    collapsed?: boolean // 折叠状态
    style?: Record<string, string>
    [key: string]: unknown
}

export interface LiveBindingContract {
    /** 协议引用 URI，例如 unidataset://tables/sales_q3 或 unidoc://block/doc_1/blk_2 */
    protocolUri: string
    /** 目标分类 */
    category: DatasetCategory | 'block' | 'map' | 'custom'
    /** 数据实体唯一标识 */
    targetId: string
    /** 锚点定位（如代码切片行区间 10-45，表格视图名等） */
    anchor?: string
    /** 是否双向响应式联动 */
    bidirectional: boolean
    /** 本地快照缓存（离线降级与初次瞬时加载） */
    cachedSnapshot?: unknown
    /** 最近一次同步时间戳（毫秒） */
    lastSyncMs?: number
}

export interface DocBlock {
    id: string
    type: BlockType
    content?: string
    meta?: BlockMeta
    live?: LiveBindingContract
}

export interface UnidocDocument {
    version: number
    id: string
    title: string
    createdAt: number
    updatedAt: number
    blocks: DocBlock[]
    metadata?: Record<string, unknown>
}

export interface OutlineItem {
    id: string
    title: string
    level: number
    blockIndex: number
    type: BlockType
    isLiveBlock: boolean
}

export interface ReferencedResource {
    protocolUri: string
    category: DatasetCategory | 'block' | 'map' | 'custom'
    targetId: string
    blockId: string
    blockType: BlockType
    anchor?: string
    existsInVault?: boolean
    filePath?: string
}
