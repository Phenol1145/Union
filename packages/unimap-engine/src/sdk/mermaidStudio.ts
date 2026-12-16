/**
 * Mermaid 全谱系 Studio（@uni/unimap-engine/sdk/mermaidStudio）
 *
 * 覆盖全部 23 种 MERMAID_DIAGRAM_KINDS 的创作规格中心：
 * - 4 大家族分组（导图与流程 / 时序与进程 / 软件与系统架构 / 数据与决策）
 * - 每种图提供 starterDsl（已通过 mermaid v12 parse 校验的合法起点）与 snippets（可安全追加的片段）
 * - 可视化节点 / 连线构造器（buildMermaidNode / buildMermaidRelation）
 * - 四象限（quadrantChart）点位解析与重建（parseQuadrantPoints / rebuildQuadrantDsl）
 * - 通用块解析（parseMermaidBlocks：头行 + 内容/注释/空行块）
 *
 * 纯 TypeScript、零 UI 依赖：引擎 / VSCode 宿主 / 浏览器画布共用。
 */
import type { MermaidDiagramDocument, ThemeType } from '../model/index.js'
import { DIAGRAM_PARADIGM_BY_KIND } from './paradigms.js'
import { matchMermaidDiagramHeader, mermaidDiagramKindSpec } from '../codec/mermaid.js'

// ---------- 家族 ----------

/** 全谱系家族（QuickPick / 模板选择器的分组维度） */
export interface MermaidStudioFamily {
    id: string
    label: string
    description: string
}

export const MERMAID_STUDIO_FAMILIES: readonly MermaidStudioFamily[] = [
    { id: 'mind-flow', label: '导图与流程', description: '思维发散与流程编排（mindmap / flowchart）' },
    { id: 'sequence-process', label: '时序与进程', description: '时间轴上的交互与演进（sequence / gantt / timeline / git / journey）' },
    { id: 'software-architecture', label: '软件与系统架构', description: '结构建模与依赖关系（class / state / er / architecture / c4 / block / packet / requirement / ishikawa）' },
    { id: 'data-decision', label: '数据与决策', description: '数据可视化与决策分析（pie / xychart / quadrant / kanban / sankey / radar / treemap）' },
]

/** kind → 家族 id（全 23 种内建图类型全覆盖） */
export const MERMAID_STUDIO_FAMILY_BY_KIND: Readonly<Record<string, string>> = {
    mindmap: 'mind-flow',
    flowchart: 'mind-flow',
    sequence: 'sequence-process',
    gantt: 'sequence-process',
    timeline: 'sequence-process',
    git: 'sequence-process',
    journey: 'sequence-process',
    class: 'software-architecture',
    state: 'software-architecture',
    er: 'software-architecture',
    architecture: 'software-architecture',
    c4: 'software-architecture',
    block: 'software-architecture',
    packet: 'software-architecture',
    requirement: 'software-architecture',
    ishikawa: 'software-architecture',
    pie: 'data-decision',
    xychart: 'data-decision',
    quadrant: 'data-decision',
    kanban: 'data-decision',
    sankey: 'data-decision',
    radar: 'data-decision',
    treemap: 'data-decision',
}

// ---------- 规格中心 ----------

/** 可安全追加到 DSL 尾部的快捷片段 */
export interface MermaidStudioSnippet {
    label: string
    /** 完整 DSL 行（含缩进；多行片段用 \n 连接） */
    line: string
    description?: string
}

/** 单种图的全谱系创作规格 */
export interface MermaidStudioSpec {
    kind: string
    displayName: string
    /** 所属家族 id（MERMAID_STUDIO_FAMILIES） */
    family: string
    familyLabel: string
    /** 交互范式（tree / graph / sequence-matrix / data-chart） */
    paradigm: string
    /** 官方头关键字（首个为规范头） */
    headers: string[]
    description: string
    /** 新建文档的合法起点 DSL（不含 frontmatter） */
    starterDsl: string
    /** 快捷片段（appendMermaidSnippet 可安全追加到 starterDsl 尾部） */
    snippets: MermaidStudioSnippet[]
}

/** 各家族规格清单（按家族顺序展开为 23 项） */
export const MERMAID_STUDIO_SPECS: readonly MermaidStudioSpec[] = buildSpecs()

function spec(
    kind: string,
    description: string,
    starterDsl: string,
    snippets: MermaidStudioSnippet[],
): MermaidStudioSpec {
    const base = mermaidDiagramKindSpec(kind)
    if (!base) throw new Error(`mermaidStudio: 未知图类型 ${kind}`)
    const familyId = MERMAID_STUDIO_FAMILY_BY_KIND[kind]!
    const family = MERMAID_STUDIO_FAMILIES.find(f => f.id === familyId)!
    return {
        kind,
        displayName: base.displayName,
        family: familyId,
        familyLabel: family.label,
        paradigm: DIAGRAM_PARADIGM_BY_KIND[kind] ?? 'graph',
        headers: [...base.headers],
        description,
        starterDsl,
        snippets,
    }
}

function buildSpecs(): MermaidStudioSpec[] {
    return [
        // ---------- 导图与流程 ----------
        spec('mindmap', '辐射式思维发散；缩进即层级，形态括号即形状', 'mindmap\n  root((中心主题))\n    分支一\n      子节点\n    分支二\n', [
            { label: '分支', line: '    新分支' },
            { label: '子节点', line: '      新子节点' },
        ]),
        spec('flowchart', '节点-边流程编排；TD/LR 定方向，形态括号定形状', 'flowchart TD\n    A([开始]) --> B{条件?}\n    B -- 是 --> C[执行]\n    B -- 否 --> D[结束]\n    C --> D\n', [
            { label: '节点', line: '    新节点[新节点]' },
            { label: '连线', line: '    a --> b' },
            { label: '判断', line: '    d{条件?}' },
            { label: '子图', line: '    subgraph 新分组\n    end' },
        ]),
        // ---------- 时序与进程 ----------
        spec('sequence', '参与者×消息的时序矩阵；autonumber 自动编号', 'sequenceDiagram\n    autonumber\n    actor 用户\n    participant 服务端\n    用户->>服务端: 请求\n    服务端-->>用户: 响应\n', [
            { label: '参与者', line: '    participant 新参与者' },
            { label: '消息', line: '    A->>B: 新消息' },
            { label: '回复', line: '    B-->>A: 回复' },
            { label: '激活', line: '    activate A' },
            { label: '备注', line: '    Note over A,B: 说明' },
            { label: '循环', line: '    loop 循环条件\n        A->>B: 动作\n    end' },
        ]),
        spec('gantt', '日历排期与里程碑；dateFormat 定基准格式', 'gantt\n    title 项目排期\n    dateFormat YYYY-MM-DD\n    section 阶段一\n    需求分析 :a1, 2026-01-01, 7d\n    里程碑 :milestone, 2026-01-08, 0d\n', [
            { label: '分区', line: '    section 新分区' },
            { label: '任务', line: '    新任务 :a1, 2026-01-01, 7d' },
            { label: '里程碑', line: '    里程碑 :milestone, 2026-01-15, 0d' },
        ]),
        spec('timeline', '时间轴事件流；一行一年份，` : ` 串多事件', 'timeline\n    title 发展历程\n    2024 : 立项\n    2025 : 发布\n    2026 : 迭代\n', [
            { label: '事件', line: '    2026 : 新事件' },
            { label: '多事件', line: '    2026 : 事件A : 事件B' },
        ]),
        spec('git', 'Git 分支拓扑（gitGraph）；commit / branch / merge 编排', 'gitGraph\n    commit id: "init"\n    branch feature\n    commit id: "feat"\n    checkout main\n    merge feature\n', [
            { label: '提交', line: '    commit id: "新提交"' },
            { label: '分支', line: '    branch 新分支' },
            { label: '切换', line: '    checkout main' },
            { label: '合并', line: '    merge 新分支' },
        ]),
        spec('journey', '用户旅程任务与满意度评分（0-5，多参与者）', 'journey\n    title 用户旅程\n    section 早晨\n      起床: 5: 我\n      通勤: 3: 我\n    section 工作\n      开会: 2: 我, 团队\n', [
            { label: '分区', line: '    section 新阶段' },
            { label: '任务', line: '      新任务: 5: 我' },
        ]),
        // ---------- 软件与系统架构 ----------
        spec('class', 'UML 类图：成员可见性、继承/组合/依赖与构造型', 'classDiagram\n    class 动物 {\n        +String name\n        +void eat()\n    }\n    class 猫 {\n        +void meow()\n    }\n    动物 <|-- 猫\n', [
            { label: '类', line: '    class 新类 {\n        +String field\n    }' },
            { label: '继承', line: '    基类 <|-- 派生类' },
            { label: '组合', line: '    整体 *-- 部分' },
            { label: '依赖', line: '    A ..> B' },
            { label: '接口', line: '    class 接口 {\n        <<interface>>\n    }' },
        ]),
        spec('state', '状态机（stateDiagram-v2）：迁移事件与起终态', 'stateDiagram-v2\n    [*] --> 待处理\n    待处理 --> 进行中: 开始\n    进行中 --> 已完成: 完成\n    已完成 --> [*]\n', [
            { label: '状态', line: '    s1' },
            { label: '迁移', line: '    s1 --> s2: 事件' },
            { label: '起始', line: '    [*] --> 新状态' },
            { label: '终止', line: '    新状态 --> [*]' },
            { label: '备注', line: '    note right of s1 : 说明' },
        ]),
        spec('er', '实体关系图：基数记法（||--o{）与属性键（PK/FK）', 'erDiagram\n    USER ||--o{ ORDER : places\n    USER {\n        string id PK\n        string name\n    }\n    ORDER {\n        string id PK\n        string userId FK\n    }\n', [
            { label: '关系', line: '    A ||--o{ B : 关系' },
            { label: '实体', line: '    新实体 {\n        string id PK\n    }' },
        ]),
        spec('architecture', '架构图（architecture-beta）：service/图标/边描述系统拓扑', 'architecture-beta\n    service client(server)[客户端]\n    service api(cloud)[接口服务]\n    service db(database)[数据库]\n    client --> api: HTTPS\n    api --> db: SQL\n', [
            { label: '服务', line: '    service 新服务(database)[说明]' },
            { label: '连线', line: '    服务A --> 服务B' },
            { label: '调用', line: '    client --> api: 请求' },
        ]),
        spec('c4', 'C4 模型（Context/Container/Component 视图族）', 'C4Context\n    title 系统上下文\n    Person(user, 用户, 系统使用者)\n    System(sys, 核心系统, 提供主要服务)\n    Rel(user, sys, 使用, https)\n', [
            { label: '系统', line: '    System(新系统, 系统名, 描述)' },
            { label: '人员', line: '    Person(新人, 姓名, 描述)' },
            { label: '关系', line: '    Rel(a, b, 关系)' },
        ]),
        spec('block', '块图（block-beta）：columns 网格布局 + 箭头', 'block-beta\n    columns 3\n    a["入口"] b["处理"] c["输出"]\n    d["归档"] e["分析"] f["复盘"]\n', [
            { label: '块', line: '    新块["标签"]' },
            { label: '箭头', line: '    a --> b' },
        ]),
        spec('packet', '网络包位段图（packet-beta）：位区间 × 字段名', 'packet-beta\n    title TCP 段\n    0-15: "源端口"\n    16-31: "目标端口"\n    32-63: "序号"\n', [
            { label: '字段', line: '    16-31: "新字段"' },
        ]),
        spec('requirement', '需求图：requirement/element 与 satisfies/traces 关系', 'requirementDiagram\n    requirement 性能要求 {\n        id: 1\n        text: 响应低于 200ms\n        risk: high\n        verifymethod: test\n    }\n    element 系统 {\n        type: software\n    }\n    系统 - satisfies -> 性能要求\n', [
            { label: '需求', line: '    requirement 新需求 {\n        id: 1\n        text: 需求文本\n        risk: medium\n        verifymethod: test\n    }' },
            { label: '元素', line: '    element 新元素 {\n        type: software\n    }' },
            { label: '关系', line: '    新元素 - satisfies -> 新需求' },
        ]),
        spec('ishikawa', '鱼骨图（ishikawa-beta）：主因主骨 + 要因支线', 'ishikawa-beta\n    effect(质量)\n    机器(设备状态)\n    机器 -> 校准偏差(未校准)\n    人员(操作规范)\n    人员 -> 培训不足(缺培训)\n', [
            { label: '主因', line: '    新主因(类别)' },
            { label: '要因', line: '    机器 -> 新要因(原因)' },
        ]),
        // ---------- 数据与决策 ----------
        spec('pie', '占比饼图；showData 展示数值', 'pie showData\n    title 占比\n    "A" : 40\n    "B" : 35\n    "C" : 25\n', [
            { label: '数据项', line: '    "新数据项" : 1' },
        ]),
        spec('xychart', 'XY 柱线组合图；x-axis 类目 + bar/line 序列', 'xychart-beta\n    title 趋势\n    x-axis [一月, 二月, 三月]\n    y-axis "数量" 0 --> 100\n    bar [30, 60, 85]\n    line [25, 50, 75]\n', [
            { label: '柱值', line: '    bar [10, 20]' },
            { label: '折线', line: '    line [10, 20]' },
        ]),
        spec('quadrant', '四象限决策图：x/y 轴 [0..1]，point 定位', 'quadrantChart\n    title 四象限\n    x-axis 低影响 --> 高影响\n    y-axis 低投入 --> 高投入\n    quadrant-1 优先推进\n    quadrant-2 伺机而动\n    quadrant-3 授权处理\n    quadrant-4 减少投入\n    关键任务: [0.8, 0.85]\n', [
            { label: '数据点', line: '    新点: [0.5, 0.5]' },
        ]),
        spec('kanban', '看板：顶层列 × 缩进条目；@{{ 任务 }} 可分配元数据', 'kanban\n    生产中\n        任务A\n    待办\n        任务B\n    完成\n        任务C\n', [
            { label: '新列', line: '    新列' },
            { label: '条目', line: '        新条目' },
        ]),
        spec('sankey', '桑基图（CSV 三列：来源,目标,流量）', 'sankey-beta\n    来源,目标,数值\n    能源,工业,300\n    能源,交通,200\n', [
            { label: '数据行', line: '    来源,目标,10' },
        ]),
        spec('radar', '雷达图（radar-beta）：axis 维度 + curve 序列 + max', 'radar-beta\n    title 能力雷达\n    axis 甲["维度一"], 乙["维度二"], 丙["维度三"]\n    curve c1["方案A"]: 3, 4, 5\n    curve c2["方案B"]: 4, 3, 4\n    max 5\n', [
            { label: '维度', line: '    axis 丁["维度四"]' },
            { label: '序列', line: '    curve c3["方案C"]: 3, 3, 3, 3' },
        ]),
        spec('treemap', '矩形树图（treemap-beta）：路径/键: 权重', 'treemap-beta\n    title 构成\n    根/分支A: 30\n    根/分支B: 45\n    根/分支B/子项: 20\n', [
            { label: '节点', line: '    根/新分支: 10' },
        ]),
    ]
}

// ---------- 查询 API ----------

/** 全部 23 种内建图类型 kind（家族序） */
export function listMermaidDiagramKinds(): string[] {
    return MERMAID_STUDIO_SPECS.map(s => s.kind)
}

/** 按 kind 取全谱系规格（含 starterDsl / snippets / 家族信息） */
export function getMermaidStudioSpec(kind: string): MermaidStudioSpec | undefined {
    return MERMAID_STUDIO_SPECS.find(s => s.kind === kind)
}

/** 按家族分组（QuickPick 分节展示用；家族顺序与 MERMAID_STUDIO_FAMILIES 一致） */
export function groupMermaidSpecsByFamily(): Array<{ family: MermaidStudioFamily; specs: MermaidStudioSpec[] }> {
    return MERMAID_STUDIO_FAMILIES.map(family => ({
        family,
        specs: MERMAID_STUDIO_SPECS.filter(s => s.family === family.id),
    }))
}

// ---------- 文档工厂 ----------

export interface CreateMermaidDiagramOptions {
    theme?: ThemeType
    /** 覆盖 starterDsl 的自定义图源 */
    dsl?: string
    id?: string
    createdAt?: number
    updatedAt?: number
}

let studioIdCounter = 0

function genStudioId(prefix: string): string {
    const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
    if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
        return `${prefix}_${cryptoObj.randomUUID()}`
    }
    studioIdCounter += 1
    return `${prefix}_${Date.now().toString(36)}_${studioIdCounter}`
}

/**
 * 创建指定类型的 Mermaid 图文档（starterDsl 起点，已通过 mermaid v12 parse 校验）。
 * 未知 kind 抛错；name 缺省取规格展示名。
 */
export function createMermaidDiagramDocument(
    kind: string,
    name?: string,
    options: CreateMermaidDiagramOptions = {},
): MermaidDiagramDocument {
    const studioSpec = getMermaidStudioSpec(kind)
    if (!studioSpec) throw new Error(`createMermaidDiagramDocument: 未知图类型 ${kind}`)
    const now = Date.now()
    const doc: MermaidDiagramDocument = {
        id: options.id ?? genStudioId('diagram'),
        type: 'diagram',
        diagramKind: kind,
        name: (name ?? '').trim() || studioSpec.displayName,
        dsl: (options.dsl ?? studioSpec.starterDsl).replace(/\s+$/, ''),
        createdAt: options.createdAt ?? now,
        updatedAt: options.updatedAt ?? now,
        version: '1.0.0',
    }
    if (options.theme !== undefined) doc.theme = options.theme
    return doc
}

// ---------- DSL 工具 ----------

/** 追加快捷片段到 DSL 尾部（保留既有行；多行片段按原样追加） */
export function appendMermaidSnippet(dsl: string, snippet: string | MermaidStudioSnippet): string {
    const line = typeof snippet === 'string' ? snippet : snippet.line
    if (!line) return dsl
    const base = (dsl ?? '').replace(/\s+$/, '')
    return base ? `${base}\n${line.replace(/\s+$/, '')}` : line.replace(/\s+$/, '')
}

/** 生成 DSL 安全别名（保留字母/数字/下划线/CJK；其余字符折叠为 _，禁止空白打断词法） */
function safeAlias(id: string): string {
    const cleaned = (id ?? '')
        .trim()
        .replace(/[^\w\u4e00-\u9fa5]+/g, '_')
        .replace(/^_+|_+$/g, '')
    return cleaned || 'node'
}

/** label 转双引号安全字面量（引号/反斜杠/换行转义） */
function quoteLabel(label: string): string {
    return String(label ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\r?\n/g, ' ')
        .trim()
}

/** 可视化节点形态（flowchart 形态集；其它图类型按各自语法映射或忽略） */
export type MermaidNodeShape =
    | 'rect' | 'round' | 'stadium' | 'diamond' | 'hexagon' | 'circle' | 'subroutine' | 'cylinder'

/**
 * 可视化节点构造器：按图类型生成一行（或多行）合法节点声明。
 * - flowchart  | id + 形态括号
 * - class      | class id["label"]
 * - state      | state "label" as id
 * - er         | 大写实体块（含 id PK 属性占位）
 * - architecture | service id(icon)[label]
 * - c4         | System(id, name, desc)
 * - block      | id["label"]
 * - packet     | id 作为位区间（如 0-7）: "label"
 * - requirement | requirement id { text: label }
 * - ishikawa   | id(label) 主因声明
 * - sankey     | CSV 数据行 id,label,1（label 作为目标端）
 * - 其它/缺省  | id["label"]
 */
export function buildMermaidNode(kind: string, id: string, label: string, shape: MermaidNodeShape = 'rect'): string {
    const alias = safeAlias(id || label)
    const text = quoteLabel(label || alias)
    switch (kind) {
        case 'flowchart': {
            switch (shape) {
                case 'round': return `    ${alias}(${text})`
                case 'stadium': return `    ${alias}([${text}])`
                case 'diamond': return `    ${alias}{${text}}`
                case 'hexagon': return `    ${alias}{{${text}}}`
                case 'circle': return `    ${alias}(((${text})))`
                case 'subroutine': return `    ${alias}[[${text}]]`
                case 'cylinder': return `    ${alias}[(${text})]`
                default: return `    ${alias}[${text}]`
            }
        }
        case 'class':
            return `    class ${alias}["${text}"]`
        case 'state':
            return `    state "${text}" as ${alias}`
        case 'er':
            return `    ${alias.toUpperCase()} {\n        string id PK\n    }`
        case 'architecture':
            return `    service ${alias}(database)[${text}]`
        case 'c4':
            return `    System(${alias}, ${text}, ${text})`
        case 'block':
            return `    ${alias}["${text}"]`
        case 'packet':
            return `    ${id || '0-7'}: "${text}"`
        case 'requirement':
            return `    requirement ${alias} {\n        id: 1\n        text: ${text}\n        risk: medium\n        verifymethod: test\n    }`
        case 'ishikawa':
            return `    ${alias}(${text})`
        case 'sankey':
            return `    ${alias},${text},1`
        default:
            return `    ${alias}["${text}"]`
    }
}

/** 可视化连线形态（对应各图类型的边语法子集） */
export type MermaidRelationStyle = 'solid' | 'dashed' | 'thick' | 'inherit' | 'compose' | 'aggregate' | 'depend' | 'one-to-many' | 'many-to-one'

/**
 * 可视化连线构造器：按图类型生成合法边声明（两端引用已声明的节点）。
 * packet 不支持连线（返回空串，调用方跳过）。
 */
export function buildMermaidRelation(
    kind: string,
    from: string,
    to: string,
    label?: string,
    style: MermaidRelationStyle = 'solid',
): string {
    const a = safeAlias(from)
    const b = safeAlias(to)
    const text = label !== undefined && label.trim() !== '' ? quoteLabel(label) : ''
    switch (kind) {
        case 'flowchart': {
            const arrow = style === 'dashed' ? '-.->' : style === 'thick' ? '==>' : '-->'
            return text ? `    ${a} ${arrow}|${text}| ${b}` : `    ${a} ${arrow} ${b}`
        }
        case 'class': {
            const link = style === 'inherit' ? '<|--'
                : style === 'compose' ? '*--'
                : style === 'aggregate' ? 'o--'
                : style === 'depend' ? '..>'
                : style === 'dashed' ? '..'
                : '--'
            return text ? `    ${a} ${link} ${b} : ${text}` : `    ${a} ${link} ${b}`
        }
        case 'state':
            return text ? `    ${a} --> ${b} : ${text}` : `    ${a} --> ${b}`
        case 'er': {
            const card = style === 'many-to-one' ? '}o--||' : '||--o{'
            return `    ${a.toUpperCase()} ${card} ${b.toUpperCase()} : ${text || 'relates'}`
        }
        case 'architecture':
            return text ? `    ${a} --> ${b}: ${text}` : `    ${a} --> ${b}`
        case 'c4':
            return `    Rel(${a}, ${b}, ${text || 'uses'})`
        case 'block':
            return `    ${a} --> ${b}`
        case 'requirement':
            return `    ${a} - satisfies -> ${b}`
        case 'ishikawa':
            return `    ${a} -> ${b}`
        case 'sankey':
            return `    ${a},${b},1`
        default:
            return text ? `    ${a} --> ${b} : ${text}` : `    ${a} --> ${b}`
    }
}

// ---------- 四象限（quadrantChart）编辑 ----------

/** 四象限数据点（x/y ∈ [0..1]） */
export interface QuadrantPoint {
    label: string
    x: number
    y: number
}

const QUADRANT_POINT_RE = /^\s*([\w\u4e00-\u9fa5][\w\u4e00-\u9fa5 .-]*)\s*:\s*\[\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\]\s*$/

/** 解析 quadrantChart DSL 内全部数据点（`label: [x, y]` 行） */
export function parseQuadrantPoints(dsl: string): QuadrantPoint[] {
    const points: QuadrantPoint[] = []
    for (const line of (dsl ?? '').split(/\r\n?|\n/)) {
        const m = QUADRANT_POINT_RE.exec(line)
        if (!m) continue
        // 排除 point 轴声明等非数据行（形如 point xxx: [..] 不存在；quadrant-1 行已过滤）
        if (/^point\s/i.test(line.trim())) continue
        const x = Number.parseFloat(m[2]!)
        const y = Number.parseFloat(m[3]!)
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue
        points.push({ label: m[1]!.trim(), x, y })
    }
    return points
}

/**
 * 以新点位集合重建 quadrantChart DSL：
 * 保留头行 / title / 轴 / 象限命名行，替换全部数据点行（x/y 钳制到 [0..1]）。
 */
export function rebuildQuadrantDsl(dsl: string, points: QuadrantPoint[]): string {
    const lines = (dsl ?? '').split(/\r\n?|\n/)
    const head = lines[0]?.trim() ?? 'quadrantChart'
    const preserved: string[] = []
    for (let i = 1; i < lines.length; i++) {
        const line = lines[i]!
        const t = line.trim()
        if (!t) continue
        if (QUADRANT_POINT_RE.test(line) && !/^point\s/i.test(t)) continue
        if (/^(title|x-axis|y-axis|quadrant-\d)\b/.test(t) || t.startsWith('%%')) preserved.push(t)
    }
    const clamp01 = (n: number): number => Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0
    const pointLines = points.map(p => `    ${String(p.label ?? '').trim() || '未命名'}: [${clamp01(+p.x).toFixed(2)}, ${clamp01(+p.y).toFixed(2)}]`)
    return [head, ...preserved, ...pointLines].join('\n')
}

// ---------- 通用块解析 ----------

/** DSL 内容块（头行之后逐行分类；块级信息供元素探测 / 行编辑使用） */
export interface MermaidBlock {
    type: 'comment' | 'blank' | 'content'
    /** 去缩进文本（comment 含 %% 前缀） */
    text: string
    /** 原始缩进空格数 */
    indent: number
    /** 在原文中的行号（0 基，含头行偏移） */
    lineIndex: number
}

export interface MermaidBlocks {
    /** 头行（如 sequenceDiagram / flowchart TD；未识别时为首个非空非注释行） */
    header: string
    /** 头行识别出的图类型 kind（null 表示未匹配） */
    headerKind: string | null
    /** 头行之下的全部行块 */
    blocks: MermaidBlock[]
}

/** 解析 DSL 为头行 + 分类行块（不解析语义，仅结构分块） */
export function parseMermaidBlocks(dsl: string): MermaidBlocks {
    const lines = (dsl ?? '').replace(/\r\n?/g, '\n').split('\n')
    let headerIdx = -1
    let header = ''
    for (let i = 0; i < lines.length; i++) {
        const t = lines[i]!.trim()
        if (!t || t.startsWith('%%')) continue
        headerIdx = i
        header = t
        break
    }
    const headerKind = header ? matchMermaidDiagramHeader(header) : null
    const blocks: MermaidBlock[] = []
    if (headerIdx >= 0) {
        for (let i = headerIdx + 1; i < lines.length; i++) {
            const raw = lines[i]!
            const text = raw.trim()
            const indent = raw.match(/^ */)?.[0].length ?? 0
            if (!text) {
                blocks.push({ type: 'blank', text: '', indent, lineIndex: i })
            } else if (text.startsWith('%%')) {
                blocks.push({ type: 'comment', text, indent, lineIndex: i })
            } else {
                blocks.push({ type: 'content', text, indent, lineIndex: i })
            }
        }
    }
    return { header, headerKind, blocks }
}
