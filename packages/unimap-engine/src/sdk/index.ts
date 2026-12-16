/**
 * Diagram SDK（@uni/unimap-engine/sdk）
 *
 * 多图类型注册中心：以纯 TypeScript 方式扩展新的图类型（`registerDiagramType`），
 * 不引入任何 UI / DOM / VSCode 依赖。
 *
 * 核心概念：
 * - InteractionParadigm    四大交互范式（tree / graph / sequence-matrix / data-chart）
 * - DiagramDefinition      图类型定义（detect / parse / serialize / layout? / operations?）
 * - DiagramRegistry        注册中心（createDiagramRegistry 独立实例 / diagramRegistry 单例）
 *
 * 内建类型：
 * - mindmap（tree 范式，parseUmDsl / serializeUmDsl + computeLayoutForType）
 * - flowchart（graph 范式，标准 Mermaid `flowchart TD` 体 + `%% @pos` 位置保留）
 * - 21 种 Mermaid 多图（sequence / gantt / … / treemap，按范式归组）
 */
import type {
    AnyDocument,
    FlowDocument,
    FlowNodeKind,
    LayoutType,
    MermaidDiagramDocument,
    MindMapDocument,
    ThemeType,
} from '../model/index.js'
import { computeLayoutForType } from '../layout/index.js'
import type { ComputeLayoutOptions, LayoutNode } from '../layout/index.js'
import {
    matchMermaidDiagramHeader,
    mermaidDiagramKindSpec,
    parseFlowchartBody,
    parseUmDsl,
    serializeFlowchartBody,
    serializeUmDsl,
} from '../codec/mermaid.js'

// ---------- Mermaid 全谱系 Studio（23 种图类型 × 4 家族创作规格） ----------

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
} from './mermaidStudio.js'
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
} from './mermaidStudio.js'

// ---------- 交互范式 ----------

/**
 * 四大交互范式（定义于 paradigms 叶子模块，此处再导出保持公共 API 不变）：
 * - tree             树形导航（父子层级，mindmap / requirement / ishikawa）
 * - graph            节点-边导航（相邻跳转 + 连线，flowchart / class / state / er / …）
 * - sequence-matrix  行序导航（参与者×步骤矩阵，sequence / gantt / timeline / git / journey）
 * - data-chart       数据序列导航（图元=数据项，pie / xychart / kanban / …）
 */
export type { InteractionParadigm } from './paradigms.js'
export { INTERACTION_PARADIGMS, DIAGRAM_PARADIGM_BY_KIND } from './paradigms.js'
import { DIAGRAM_PARADIGM_BY_KIND } from './paradigms.js'
import type { InteractionParadigm } from './paradigms.js'

// ---------- 核心接口 ----------

/** 解析元信息（frontmatter 身份字段的宿主侧投影） */
export interface DiagramParseMeta {
    id?: string
    name?: string
    theme?: ThemeType
    createdAt?: number
    updatedAt?: number
    version?: string
}

export interface DiagramLayoutOptions {
    width?: number
    height?: number
    theme?: ThemeType
    [key: string]: unknown
}

/** 布局引擎：把文档计算为任意布局产物（树布局结果 / 图矩阵 / 数据序列几何） */
export interface DiagramLayoutEngine<TDoc, TLayout = unknown> {
    computeLayout(doc: TDoc, options?: DiagramLayoutOptions): TLayout
}

/** 操作上下文：宿主（画布 / 服务）向操作处理器暴露的文档读写与选区通道 */
export interface DiagramOperationContext<TDoc> {
    /** 获取当前文档快照 */
    getDoc(): TDoc
    /** 变异更新（宿主负责快照 / 脏标记 / 持久化） */
    updateDoc(fn: (doc: TDoc) => void): void
    /** 当前选中图元 id（节点 / 边 / 数据项） */
    getSelectedId(): string | null
    /** 设置选中图元 */
    select(id: string | null): void
    /** 用户可见的轻提示 */
    notify(msg: string): void
}

/** 键盘操作定义（keys 供宿主注册快捷键） */
export interface DiagramActionDefinition<TDoc> {
    id: string
    label: string
    /** 触发键（主键 + 修饰，如 ['Tab'] / ['c', 'ctrl']) */
    keys?: string[]
    handler(ctx: DiagramOperationContext<TDoc>, payload?: unknown): void
}

/** 图类型定义（新图类型经 registerDiagramType 注册进入生态） */
export interface DiagramDefinition<TDoc extends AnyDocument = AnyDocument, TLayout = unknown> {
    /** 唯一类型标识（MermaidDiagramDocument.diagramKind 与其对齐） */
    kind: string
    displayName: string
    paradigm: InteractionParadigm
    /** DSL 体（不含 frontmatter）是否属于本类型 */
    detect(dslBody: string): boolean
    /** DSL 体 → 文档 */
    parse(dslBody: string, meta?: DiagramParseMeta): TDoc
    /** 文档 → DSL 体 */
    serialize(doc: TDoc): string
    /** 可选布局引擎 */
    layout?: DiagramLayoutEngine<TDoc, TLayout>
    /** 可选键盘操作集 */
    operations?: DiagramActionDefinition<TDoc>[]
}

// ---------- 注册中心 ----------

export interface DiagramRegistry {
    /** 注册图类型（kind 重复抛错） */
    register(def: DiagramDefinition<never>): void
    /** 按 DSL 体探测图类型 */
    detect(dslBody: string): DiagramDefinition<never> | null
    /** 按 kind 取图类型 */
    get(kind: string): DiagramDefinition<never> | null
    /** 全部已注册图类型 */
    list(): DiagramDefinition<never>[]
    /** 反注册（测试 / 热替换用） */
    unregister(kind: string): boolean
}

export function createDiagramRegistry(): DiagramRegistry {
    const defs = new Map<string, DiagramDefinition<never>>()
    return {
        register(def) {
            if (!def || typeof def.kind !== 'string' || !def.kind) {
                throw new Error('DiagramRegistry.register: kind 不能为空')
            }
            if (defs.has(def.kind)) {
                throw new Error(`DiagramRegistry.register: 图类型已存在: ${def.kind}`)
            }
            defs.set(def.kind, def as DiagramDefinition<never>)
        },
        detect(dslBody) {
            const first = firstBodyContentLine(dslBody ?? '')
            if (!first) return null
            const kind = matchMermaidDiagramHeader(first)
            if (kind) return (defs.get(kind) ?? null) as DiagramDefinition<never> | null
            // 自定义类型逐个 detect（无 Mermaid 头的方言）
            for (const def of defs.values()) {
                if (def.kind === 'mindmap' || def.kind === 'flowchart') continue
                try {
                    if (def.detect(dslBody)) return def
                } catch {
                    // 自定义 detect 异常按不匹配处理
                }
            }
            return null
        },
        get(kind) {
            return (defs.get(kind) ?? null) as DiagramDefinition<never> | null
        },
        list() {
            return Array.from(defs.values())
        },
        unregister(kind) {
            return defs.delete(kind)
        },
    }
}

function firstBodyContentLine(body: string): string | null {
    for (const raw of body.split(/\r\n?|\n/)) {
        const t = raw.trim()
        if (!t || t.startsWith('%%')) continue
        return t
    }
    return null
}

// ---------- DSL 体 ↔ frontmatter 的工具 ----------

/** 剥离统一 DSL 文本的 frontmatter（无 frontmatter 时原样返回） */
function stripFrontmatter(dsl: string): string {
    const t = (dsl ?? '').replace(/^\uFEFF/, '')
    const m = /^\s*---\n[\s\S]*?\n---\n?/.exec(t)
    return m ? t.slice(m[0].length).replace(/^\n+/, '') : t
}

function docVersionOf(meta: DiagramParseMeta | undefined, fallback: string): string | undefined {
    return meta?.version ?? fallback
}

// ---------- 内建图类型 ----------

const mindmapLayoutEngine: DiagramLayoutEngine<MindMapDocument, LayoutNode> = {
    computeLayout(doc: MindMapDocument, options?: DiagramLayoutOptions) {
        const layoutOpts = { ...(options ?? {}) } as ComputeLayoutOptions
        return computeLayoutForType(doc.root, (doc.layout ?? 'mind') as LayoutType, layoutOpts)
    },
}

const mindmapDefinition: DiagramDefinition<MindMapDocument, LayoutNode> = {
    kind: 'mindmap',
    displayName: '思维导图',
    paradigm: 'tree',
    detect(dslBody) {
        const first = firstBodyContentLine(dslBody)
        return first !== null && matchMermaidDiagramHeader(first) === 'mindmap'
    },
    parse(dslBody, meta) {
        const body = ensureMindmapHeader(stripFrontmatter(dslBody))
        const wrapper = parseUmDsl(body, '<mindmap-sdk>')
        const doc = wrapper.document as MindMapDocument
        if (meta?.name !== undefined) doc.name = meta.name
        if (meta?.id !== undefined) doc.id = meta.id
        if (meta?.theme !== undefined) doc.theme = meta.theme
        return doc
    },
    serialize(doc) {
        return stripFrontmatter(serializeUmDsl(doc)).replace(/^\n+/, '')
    },
    layout: mindmapLayoutEngine,
    operations: [
        {
            id: 'mindmap.toggle-collapse',
            label: '展开/折叠节点',
            keys: ['Space'],
            handler(ctx) {
                const doc = ctx.getDoc()
                const id = ctx.getSelectedId()
                if (!id) {
                    ctx.notify('未选中节点')
                    return
                }
                ctx.updateDoc(d => {
                    const walk = (node: typeof d.root): boolean => {
                        if (node.id === id) {
                            node.isExpanded = !node.isExpanded
                            return true
                        }
                        return node.children.some(walk)
                    }
                    walk(d.root ?? doc.root)
                })
            },
        },
    ],
}

function ensureMindmapHeader(body: string): string {
    const first = firstBodyContentLine(body)
    if (first && matchMermaidDiagramHeader(first) === 'mindmap') return body
    return `mindmap\n${body}`
}

const flowchartDefinition: DiagramDefinition<FlowDocument> = {
    kind: 'flowchart',
    displayName: '流程图',
    paradigm: 'graph',
    detect(dslBody) {
        const first = firstBodyContentLine(dslBody)
        return first !== null && matchMermaidDiagramHeader(first) === 'flowchart'
    },
    parse(dslBody, meta) {
        const body = stripFrontmatter(dslBody)
        const doc = parseFlowchartBody(body.split(/\r\n?|\n/), metaRecord(meta), '<flowchart-sdk>')
        return doc
    },
    serialize(doc) {
        return serializeFlowchartBody(doc).replace(/\n$/, '')
    },
    operations: [
        {
            id: 'flowchart.set-kind',
            label: '切换节点类型',
            keys: ['1', '2', '3', '4', '5', '6'],
            handler(ctx, payload) {
                const kind = payload as FlowNodeKind
                const id = ctx.getSelectedId()
                if (!id || !kind) {
                    ctx.notify('未选中节点或类型缺失')
                    return
                }
                ctx.updateDoc(d => {
                    const node = d.nodes.find(n => n.id === id)
                    if (node) node.kind = kind
                })
            },
        },
        {
            id: 'flowchart.delete-selection',
            label: '删除选中节点/边',
            keys: ['Delete', 'Backspace'],
            handler(ctx) {
                const id = ctx.getSelectedId()
                if (!id) return
                ctx.updateDoc(d => {
                    const nodeIdx = d.nodes.findIndex(n => n.id === id)
                    if (nodeIdx >= 0) {
                        d.nodes.splice(nodeIdx, 1)
                        d.edges = d.edges.filter(e => e.from !== id && e.to !== id)
                        return
                    }
                    const edgeIdx = d.edges.findIndex(e => e.id === id)
                    if (edgeIdx >= 0) d.edges.splice(edgeIdx, 1)
                })
                ctx.select(null)
            },
        },
    ],
}

function metaRecord(meta: DiagramParseMeta | undefined): Record<string, unknown> {
    if (!meta) return {}
    const out: Record<string, unknown> = {}
    if (meta.id !== undefined) out.id = meta.id
    if (meta.name !== undefined) out.name = meta.name
    if (meta.theme !== undefined) out.theme = meta.theme
    if (meta.createdAt !== undefined) out.createdAt = meta.createdAt
    if (meta.updatedAt !== undefined) out.updatedAt = meta.updatedAt
    if (meta.version !== undefined) out.version = meta.version
    return out
}

/** Mermaid 多图（sequence / gantt / pie / …）的通用定义工厂 */
function mermaidDiagramDefinition(kind: string, displayName: string, paradigm: InteractionParadigm): DiagramDefinition<MermaidDiagramDocument> {
    return {
        kind,
        displayName,
        paradigm,
        detect(dslBody) {
            const first = firstBodyContentLine(dslBody)
            if (first === null) return false
            if (matchMermaidDiagramHeader(first) === kind) return true
            // 头关键字别名（如 c4 的 C4Container）经 spec 表判定
            const hit = matchMermaidDiagramHeader(first)
            return hit !== null && mermaidDiagramKindSpec(hit)?.kind === kind
        },
        parse(dslBody, meta) {
            const dsl = stripFrontmatter(dslBody).replace(/\s+$/, '')
            const now = Date.now()
            const version = docVersionOf(meta, '1.0.0')
            const doc: MermaidDiagramDocument = {
                id: meta?.id ?? genSdkId('diagram'),
                type: 'diagram',
                diagramKind: kind,
                name: meta?.name ?? mermaidDiagramKindSpec(kind)?.displayName ?? kind,
                dsl,
                createdAt: meta?.createdAt ?? now,
                updatedAt: meta?.updatedAt ?? now,
                version: version ?? '1.0.0',
            }
            if (meta?.theme !== undefined) doc.theme = meta.theme
            return doc
        },
        serialize(doc) {
            return doc.dsl
        },
    }
}

let sdkIdCounter = 0

function genSdkId(prefix: string): string {
    const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
    if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
        return `${prefix}_${cryptoObj.randomUUID()}`
    }
    sdkIdCounter += 1
    return `${prefix}_${Date.now().toString(36)}_${sdkIdCounter}`
}

// ---------- 单例注册中心（内建类型全量注册） ----------

/** 单例注册中心：内建 mindmap / flowchart + 全部 Mermaid 多图 */
export const diagramRegistry: DiagramRegistry = createDiagramRegistry()

function registerBuiltins(registry: DiagramRegistry): void {
    registry.register(mindmapDefinition as unknown as DiagramDefinition<never>)
    registry.register(flowchartDefinition as unknown as DiagramDefinition<never>)
    for (const [kind, paradigm] of Object.entries(DIAGRAM_PARADIGM_BY_KIND)) {
        if (kind === 'mindmap' || kind === 'flowchart') continue
        const spec = mermaidDiagramKindSpec(kind)
        if (!spec) continue
        registry.register(
            mermaidDiagramDefinition(kind, spec.displayName, paradigm) as unknown as DiagramDefinition<never>,
        )
    }
}

registerBuiltins(diagramRegistry)

/** 向单例注册中心注册自定义图类型（kind 重复抛错） */
export function registerDiagramType(def: DiagramDefinition<never>): void {
    diagramRegistry.register(def)
}

/** 按 DSL 体探测图类型定义（单例） */
export function detectDiagramType(dslBody: string): DiagramDefinition<never> | null {
    return diagramRegistry.detect(dslBody)
}

/** 按 kind 获取图类型定义（单例） */
export function getDiagramDefinition(kind: string): DiagramDefinition<never> | null {
    return diagramRegistry.get(kind)
}

/** 全部已注册图类型（单例） */
export function listDiagramTypes(): DiagramDefinition<never>[] {
    return diagramRegistry.list()
}
