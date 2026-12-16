import type { PointerNodeSummaryRow } from '../gateway'
import { DatasetCategory, ScoredEntity, VaultEntity } from './types'
import { buildUnidatasetUri } from './unidatasetProtocol'

export interface VaultIndexGatewayAdapter {
    listDataset?: (category: string) => Promise<unknown[]>
    queryPointerNodes?: () => Promise<PointerNodeSummaryRow[]>
}

const POINTER_KIND_META: Record<string, { category: DatasetCategory; subtitle: string; tags: string[] }> = {
    'quote.paper': {
        category: 'literature',
        subtitle: 'Pointer 论文节点 (quote.paper)',
        tags: ['pointer', 'quote.paper', 'paper', 'literature'],
    },
    'card.deck': {
        category: 'cards',
        subtitle: 'Pointer 记忆卡牌组 (card.deck)',
        tags: ['pointer', 'card.deck', 'deck', 'unicards'],
    },
    'office.doc': {
        category: 'docs',
        subtitle: 'Pointer Office 文档 (office.doc)',
        tags: ['pointer', 'office.doc', 'office', 'doc'],
    },
    'dataset.tables': {
        category: 'tables',
        subtitle: 'Pointer 数据表节点 (dataset.tables)',
        tags: ['pointer', 'dataset.tables', 'table'],
    },
    'dataset.graphs': {
        category: 'graphs',
        subtitle: 'Pointer 导图/图谱节点 (dataset.graphs)',
        tags: ['pointer', 'dataset.graphs', 'graph'],
    },
}

/** 将 Pointer Kernel SQL 节点行映射为 Unidit 补全实体 */
export function pointerRowToEntity(row: PointerNodeSummaryRow): VaultEntity | null {
    if (!row || typeof row !== 'object') return null
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    const kind = typeof row.kind === 'string' ? row.kind.trim() : ''
    const label = typeof row.label === 'string' ? row.label.trim() : ''
    if (!id || !label) return null
    const meta = POINTER_KIND_META[kind]
    if (!meta) return null

    const uri = id.startsWith('ptr:') ? id : buildUnidatasetUri(meta.category, id)
    return {
        id,
        category: meta.category,
        title: label,
        subtitle: meta.subtitle,
        tags: [...meta.tags],
        uri,
        mtime: Date.now(),
        raw: { pointerKind: kind, source: 'pointer-kernel' },
    }
}

/**
 * 预置种子实体库（确保零配置开箱即用，支持 VSCode、Unidoc、Unimap、Unipapers 实体示范）
 */
const SEED_ENTITIES: VaultEntity[] = [
    // 导图节点 (graphs)
    {
        id: 'transformer-architecture',
        category: 'graphs',
        title: '注意力机制核心节点 (Multi-Head Self-Attention)',
        subId: 'node_mha_01',
        subtitle: 'UniMap 导图 · 核心注意力拓扑结构',
        tags: ['attention', 'neural-network', 'deep-learning'],
        uri: buildUnidatasetUri('graphs', 'transformer-architecture', 'node=node_mha_01'),
    },
    {
        id: 'unidit-subsystem-map',
        category: 'graphs',
        title: 'UniDit 双核模块架构拓扑 (Completion + Ghost)',
        subId: 'node_core_arch',
        subtitle: 'UniMap 导图 · 输入法中枢设计模型（Hint Jump 已迁移至 UniKeys）',
        tags: ['unidit', 'architecture', 'input-hub'],
        uri: buildUnidatasetUri('graphs', 'unidit-subsystem-map', 'node=node_core_arch'),
    },
    // 长文段落 (docs)
    {
        id: 'unidit-whitepaper',
        category: 'docs',
        title: 'UniDit: 强化智能输入法中枢设计白皮书 §3.2',
        subId: 'section_engine',
        subtitle: 'Unidoc 规范文档 · 毫秒级无感智能补全管线',
        tags: ['unidit', 'whitepaper', 'specification'],
        uri: buildUnidatasetUri('docs', 'unidit-whitepaper', 'section=section_engine'),
    },
    {
        id: 'vector-state-spec',
        category: 'docs',
        title: '视窗代数与状态向量理论推导',
        subId: 'para_vector_algebra',
        subtitle: 'Unidoc 数学规范 · S in {0, 1, 2}^7 状态定义',
        tags: ['math', 'vector', 'state-machine'],
        uri: buildUnidatasetUri('docs', 'vector-state-spec', 'section=para_vector_algebra'),
    },
    // 表格条目 (tables)
    {
        id: 'evaluation-benchmark',
        category: 'tables',
        title: '模型微调效果评测基准表 (Accuracy / Latency)',
        subId: 'row_qwen_7b',
        subtitle: '表格条目 · Qwen-2.5-7B 微调与推理延迟指标',
        tags: ['benchmark', 'metrics', 'llm'],
        uri: buildUnidatasetUri('tables', 'evaluation-benchmark', 'row=row_qwen_7b'),
    },
    {
        id: 'experiment-matrix',
        category: 'tables',
        title: '消融实验消解矩阵 (Ablation Matrix #4)',
        subId: 'row_ablation_04',
        subtitle: '表格条目 · 幽灵文本采纳率与击键命中耗时',
        tags: ['ablation', 'experiment', 'ghost-text'],
        uri: buildUnidatasetUri('tables', 'experiment-matrix', 'row=row_ablation_04'),
    },
    // 代码切片 (code)
    {
        id: 'tensor-ops-slice',
        category: 'code',
        title: 'FlashAttention2 算子切片 (flash_attn_func)',
        subId: 'L45-L89',
        subtitle: '代码切片 · src/ops/flash_attn.cu (L45-89)',
        tags: ['cuda', 'flash-attention', 'gpu'],
        uri: buildUnidatasetUri('code', 'tensor-ops-slice', 'L45-L89'),
    },
    {
        id: 'macro-registry-ts',
        category: 'code',
        title: '高频宏卡片注册与幽灵预判展开引擎实现',
        subId: 'L12-L68',
        subtitle: '代码切片 · src/ghost/macroRegistry.ts',
        tags: ['macro', 'ghost-text', 'typescript'],
        uri: buildUnidatasetUri('code', 'macro-registry-ts', 'L12-L68'),
    },
    // Zotero 论文文献 (literature / papers)
    {
        id: 'vaswani2017attention',
        category: 'literature',
        title: 'Vaswani et al. (2017): Attention Is All You Need',
        subId: 'vaswani2017attention',
        subtitle: 'NeurIPS 2017 · 提出 Transformer 与 Self-Attention 机制',
        tags: ['transformer', 'nlp', 'citations'],
        uri: buildUnidatasetUri('literature', 'vaswani2017attention', 'cite=vaswani2017attention'),
    },
    {
        id: 'he2016deep',
        category: 'literature',
        title: 'He et al. (2016): Deep Residual Learning for Image Recognition',
        subId: 'he2016deep',
        subtitle: 'CVPR 2016 · 提出 ResNet 残差学习架构',
        tags: ['resnet', 'cv', 'deep-learning'],
        uri: buildUnidatasetUri('literature', 'he2016deep', 'cite=he2016deep'),
    },
]

export class VaultIndex {
    private entities: VaultEntity[] = []
    private initialized = false

    constructor(
        initialEntities?: VaultEntity[],
        private readonly gatewayAdapter?: VaultIndexGatewayAdapter,
    ) {
        if (initialEntities && initialEntities.length > 0) {
            this.entities = [...initialEntities]
            this.initialized = true
        } else {
            this.entities = [...SEED_ENTITIES]
        }
    }

    public getAll(): VaultEntity[] {
        return this.entities
    }

    public addEntity(entity: VaultEntity): void {
        const idx = this.entities.findIndex(e => e.id === entity.id && e.subId === entity.subId)
        if (idx >= 0) {
            this.entities[idx] = entity
        } else {
            this.entities.push(entity)
        }
    }

    /**
     * 从 UniEngine Gateway 拉取各分类数据集并融合 Pointer Kernel 已对齐节点（薄客户端，零本地扫描）
     * 任一通道离线或失败时静默降级，绝不中断补全索引。
     */
    public async refresh(_vaultRoot?: string, adapterOverride?: VaultIndexGatewayAdapter): Promise<number> {
        const loaded: VaultEntity[] = [...SEED_ENTITIES]
        const seenKeys = new Set<string>(loaded.map(e => `${e.category}::${e.id}::${e.subId ?? ''}::${e.uri}`))
        const pushUnique = (entity: VaultEntity): void => {
            const key = `${entity.category}::${entity.id}::${entity.subId ?? ''}::${entity.uri}`
            if (seenKeys.has(key)) return
            seenKeys.add(key)
            loaded.push(entity)
        }

        const adapter = adapterOverride ?? this.gatewayAdapter
        let gatewayMod: typeof import('../gateway') | null = null
        const getGateway = async (): Promise<typeof import('../gateway')> => {
            if (!gatewayMod) gatewayMod = await import('../gateway')
            return gatewayMod
        }

        const categories: DatasetCategory[] = ['graphs', 'docs', 'tables', 'code', 'literature']
        for (const cat of categories) {
            try {
                const items = adapter?.listDataset
                    ? await adapter.listDataset(cat)
                    : await (await getGateway()).datasetGatewayList(cat)
                for (const json of items) {
                    try {
                        const fileId = String((json as any)?.id ?? '')
                        if (!fileId) continue
                        for (const entity of this.parseJsonToEntities(cat, fileId, json)) {
                            pushUnique(entity)
                        }
                    } catch {
                        // 忽略损坏项
                    }
                }
            } catch {
                // 服务端不可达：保留种子实体，静默降级
            }
        }

        // Best-effort 融合 Pointer Kernel 跨模态节点（quote.paper / card.deck / office.doc / dataset.tables / dataset.graphs）
        try {
            const pointerRows = adapter?.queryPointerNodes
                ? await adapter.queryPointerNodes()
                : await (await getGateway()).pointerGatewayQueryNodes()
            if (Array.isArray(pointerRows)) {
                for (const row of pointerRows) {
                    const entity = pointerRowToEntity(row)
                    if (entity) pushUnique(entity)
                }
            }
        } catch {
            // Pointer SQL 不可达或离线：静默回退原有数据集 + 种子实体索引
        }

        this.entities = loaded
        this.initialized = true
        return this.entities.length
    }

    private parseJsonToEntities(cat: DatasetCategory, fileId: string, json: any): VaultEntity[] {
        const results: VaultEntity[] = []
        if (!json || typeof json !== 'object') return results

        // 1. 标准单实体格式
        if (typeof json.title === 'string' && json.title.trim()) {
            results.push({
                id: json.id || fileId,
                category: cat,
                title: json.title,
                subId: json.subId || json.nodeId || json.sectionId,
                subtitle: json.subtitle || json.description || json.abstract,
                tags: Array.isArray(json.tags) ? json.tags : [],
                uri: json.uri || buildUnidatasetUri(cat, fileId, json.subId ? `sub=${json.subId}` : undefined),
                mtime: typeof json.mtime === 'number' ? json.mtime : Date.now(),
            })
        }

        // 2. 如果包含 items 或 rows 数组（如 tables / literature 集合）
        const list = Array.isArray(json.items) ? json.items : Array.isArray(json.rows) ? json.rows : []
        for (const item of list) {
            if (item && typeof item === 'object' && typeof item.title === 'string') {
                const subId = item.id || item.key || item.rowId
                results.push({
                    id: fileId,
                    category: cat,
                    title: item.title,
                    subId,
                    subtitle: item.subtitle || item.description,
                    tags: Array.isArray(item.tags) ? item.tags : [],
                    uri: buildUnidatasetUri(cat, fileId, subId ? `id=${subId}` : undefined),
                    mtime: Date.now(),
                })
            }
        }

        return results
    }

    /**
     * 极速检索匹配算法
     */
    public search(query: string, categoryFilter?: DatasetCategory): ScoredEntity[] {
        const q = query.trim().toLowerCase()
        const scored: ScoredEntity[] = []

        for (const entity of this.entities) {
            // 分类过滤检查（支持 literature 与 papers 别名兼容）
            if (categoryFilter) {
                const normalizedFilter = categoryFilter === 'papers' ? 'literature' : categoryFilter
                const normalizedCat = entity.category === 'papers' ? 'literature' : entity.category
                if (normalizedCat !== normalizedFilter) {
                    continue
                }
            }

            let score = 0
            const titleLower = entity.title.toLowerCase()
            const subtitleLower = (entity.subtitle || '').toLowerCase()
            const idLower = entity.id.toLowerCase()
            const tags = (entity.tags || []).map(t => t.toLowerCase())

            if (!q) {
                // 空查询，按基础权重排序
                score = 50
            } else if (titleLower === q) {
                score = 100
            } else if (titleLower.startsWith(q)) {
                score = 90
            } else if (idLower.startsWith(q)) {
                score = 85
            } else if (titleLower.includes(q)) {
                score = 75
            } else if (idLower.includes(q)) {
                score = 70
            } else if (tags.some(t => t.includes(q))) {
                score = 65
            } else if (subtitleLower.includes(q)) {
                score = 55
            } else {
                // 字母缩写模糊匹配 (e.g. mha -> Multi-Head Self-Attention)
                const acronym = titleLower.split(/[\s\-_():]+/).map(w => w[0]).join('')
                if (acronym.includes(q)) {
                    score = 60
                }
            }

            if (score > 0) {
                scored.push({ entity, score })
            }
        }

        return scored.sort((a, b) => b.score - a.score)
    }
}
