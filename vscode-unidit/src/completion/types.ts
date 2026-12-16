/**
 * Unidit Vault 知识实体类型定义与元数据模型
 */

export type DatasetCategory =
    | 'graphs'      // 导图节点、概念图元
    | 'docs'        // 长文段落、分节说明、Office 文档
    | 'tables'      // 数据表格条目、行记录
    | 'code'        // 代码切片、符号索引
    | 'literature'  // Zotero / Pointer 论文文献、学术引文
    | 'papers'      // 学术论文别名，映射到 literature
    | 'cards'       // Unicards 记忆卡牌组（card.deck）

export interface VaultEntity {
    /** 实体主 ID，如 mind-arch-2026, vaswani2017attention, tbl-metrics */
    id: string
    /** 实体所属分类 */
    category: DatasetCategory
    /** 实体标题或主显示名（如节点文本、论文标题、切片名称） */
    title: string
    /** 子标识符（如 nodeId, paraId, rowId, L12-L34, citeKey） */
    subId?: string
    /** 附加摘要或副标题（作者、语言、字段摘要） */
    subtitle?: string
    /** 关联标签 */
    tags?: string[]
    /** 完整的 unidataset:// 协议定位 URL */
    uri: string
    /** 最后修改时间戳（毫秒） */
    mtime?: number
    /** 原始负载扩展字段 */
    raw?: Record<string, unknown>
}

export type TriggerKind =
    | 'wikilink'       // [[ 触发
    | 'tag'            // # 触发
    | 'citation'       // @ 触发
    | 'abbreviation'   // grp:, doc:, tbl:, code:, lit:, paper: 触发
    | 'fuzzy'          // 普通单词输入

export interface MatchContext {
    triggerKind: TriggerKind
    query: string
    categoryFilter?: DatasetCategory
    startColumn: number
    endColumn: number
}

export interface ScoredEntity {
    entity: VaultEntity
    score: number
    matchedRanges?: [number, number][]
}
