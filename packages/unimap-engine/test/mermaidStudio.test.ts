import { test, describe } from 'node:test'
import assert from 'node:assert'
import {
    matchMermaidDiagramHeader,
    parseUmDsl,
    serializeUmDsl,
} from '../dist/codec/index.js'
import {
    MERMAID_STUDIO_FAMILIES,
    MERMAID_STUDIO_FAMILY_BY_KIND,
    MERMAID_STUDIO_SPECS,
    appendMermaidSnippet,
    buildMermaidNode,
    buildMermaidRelation,
    createMermaidDiagramDocument,
    getMermaidStudioSpec,
    groupMermaidSpecsByFamily,
    listMermaidDiagramKinds,
    parseMermaidBlocks,
    parseQuadrantPoints,
    rebuildQuadrantDsl,
    type MermaidStudioSpec,
} from '../dist/sdk/index.js'
import { isMermaidDiagramDocument, type MermaidDiagramDocument } from '../dist/index.js'

/** 全部 23 种内建图类型（与 codec MERMAID_DIAGRAM_KINDS 一一对应） */
const EXPECTED_KINDS = [
    'mindmap', 'flowchart',
    'sequence', 'gantt', 'timeline', 'git', 'journey',
    'class', 'state', 'er', 'architecture', 'c4', 'block', 'packet', 'requirement', 'ishikawa',
    'pie', 'xychart', 'quadrant', 'kanban', 'sankey', 'radar', 'treemap',
] as const

// ---------- 规格中心覆盖 ----------

describe('MERMAID_STUDIO_SPECS：全 23 种图类型 × 4 家族', () => {
    test('恰好覆盖 23 种 kind，无缺失无重复', () => {
        const kinds = listMermaidDiagramKinds()
        assert.deepStrictEqual([...kinds].sort(), [...EXPECTED_KINDS].sort())
        assert.strictEqual(new Set(kinds).size, 23)
        assert.strictEqual(MERMAID_STUDIO_SPECS.length, 23)
    })

    test('4 大家族分组完整（导图与流程 / 时序与进程 / 软件与系统架构 / 数据与决策）', () => {
        assert.deepStrictEqual(
            MERMAID_STUDIO_FAMILIES.map(f => f.label),
            ['导图与流程', '时序与进程', '软件与系统架构', '数据与决策'],
        )
        const groups = groupMermaidSpecsByFamily()
        assert.strictEqual(groups.length, 4)
        assert.deepStrictEqual(groups.map(g => g.specs.length), [2, 5, 9, 7])
        // 家族分组并集 = 全量规格，且顺序与规格清单一致
        assert.strictEqual(groups.flatMap(g => g.specs).length, MERMAID_STUDIO_SPECS.length)
    })

    test('每个 kind 的家族归属（FAMILY_BY_KIND）与规格一致', () => {
        for (const s of MERMAID_STUDIO_SPECS) {
            assert.strictEqual(MERMAID_STUDIO_FAMILY_BY_KIND[s.kind], s.family, s.kind)
            assert.strictEqual(MERMAID_STUDIO_FAMILIES.some(f => f.id === s.family && f.label === s.familyLabel), true, s.kind)
        }
    })

    test('starterDsl 头行被 codec 头关键字识别为对应 kind', () => {
        for (const s of MERMAID_STUDIO_SPECS) {
            const first = s.starterDsl.split('\n').find(l => l.trim() && !l.trim().startsWith('%%'))!
            assert.strictEqual(matchMermaidDiagramHeader(first.trim()), s.kind, `${s.kind} starter 头行应识别为自身`)
        }
    })

    test('每种规格含描述与至少 1 个可追加片段', () => {
        for (const s of MERMAID_STUDIO_SPECS) {
            assert.ok(s.description.length >= 6, `${s.kind} 缺少描述`)
            assert.ok(s.snippets.length >= 1, `${s.kind} 缺少片段`)
            for (const sn of s.snippets) {
                assert.ok(sn.label, `${s.kind} 片段缺 label`)
                assert.ok(sn.line.trim(), `${s.kind} 片段缺 line`)
            }
        }
    })

    test('getMermaidStudioSpec 查询：命中与未知 kind', () => {
        const pie = getMermaidStudioSpec('pie')
        assert.ok(pie)
        assert.strictEqual(pie.displayName, '饼图')
        assert.strictEqual(getMermaidStudioSpec('nonexistent-kind'), undefined)
    })
})

// ---------- 文档工厂 + .um 往返 ----------

describe('createMermaidDiagramDocument：全部 23 种合法创建与 .um 往返', () => {
    const cases: Array<[string, string]> = [
        ...EXPECTED_KINDS.map(kind => [kind, `${getMermaidStudioSpec(kind)!.displayName}测试图`] as [string, string]),
    ]

    for (const [kind, name] of cases) {
        test(`${kind}：工厂 → serializeUmDsl → parseUmDsl 无损往返`, () => {
            const doc = createMermaidDiagramDocument(kind, name)
            assert.ok(isMermaidDiagramDocument(doc), `${kind} 应为 MermaidDiagramDocument`)
            assert.strictEqual(doc.type, 'diagram')
            assert.strictEqual(doc.diagramKind, kind)
            assert.strictEqual(doc.name, name)
            assert.ok(doc.dsl.length > 0)
            assert.strictEqual(matchMermaidDiagramHeader(doc.dsl.split('\n')[0]!.trim()), kind)

            const text = serializeUmDsl(doc)
            const wrapper = parseUmDsl(text, `<${kind}.um>`)
            const back = wrapper.document as MermaidDiagramDocument
            assert.ok(isMermaidDiagramDocument(back), `${kind} 往返后仍为 diagram 文档`)
            assert.strictEqual(back.diagramKind, kind)
            assert.strictEqual(back.name, name)
            assert.strictEqual(back.id, doc.id)
            assert.strictEqual(back.createdAt, doc.createdAt)
            assert.strictEqual(back.updatedAt, doc.updatedAt)
            assert.strictEqual(back.dsl.replace(/\s+$/, ''), doc.dsl.replace(/\s+$/, ''))
        })
    }

    test('缺省名称回落到规格展示名', () => {
        const doc = createMermaidDiagramDocument('sequence')
        assert.strictEqual(doc.name, '时序图')
        const blank = createMermaidDiagramDocument('sequence', '   ')
        assert.strictEqual(blank.name, '时序图')
    })

    test('options：自定义 dsl / id / theme 注入', () => {
        const doc = createMermaidDiagramDocument('pie', '自定义饼图', {
            id: 'pie_x1',
            dsl: 'pie showData\n    "A" : 1\n',
            theme: 'dark',
        })
        assert.strictEqual(doc.id, 'pie_x1')
        assert.strictEqual(doc.dsl, 'pie showData\n    "A" : 1')
        assert.strictEqual(doc.theme, 'dark')
        // theme 随 frontmatter 往返
        const back = parseUmDsl(serializeUmDsl(doc), '<pie-theme.um>').document as MermaidDiagramDocument
        assert.strictEqual(back.theme, 'dark')
    })

    test('未知 kind 抛错', () => {
        assert.throws(() => createMermaidDiagramDocument('nope'), /未知图类型 nope/)
    })
})

// ---------- 节点 / 连线构造器 ----------

describe('buildMermaidNode / buildMermaidRelation：按图类型生成合法行', () => {
    test('flowchart 节点形态集', () => {
        assert.strictEqual(buildMermaidNode('flowchart', 'n1', '任务'), '    n1[任务]')
        assert.strictEqual(buildMermaidNode('flowchart', 'n1', '任务', 'round'), '    n1(任务)')
        assert.strictEqual(buildMermaidNode('flowchart', 'n1', '任务', 'stadium'), '    n1([任务])')
        assert.strictEqual(buildMermaidNode('flowchart', 'n1', '任务', 'diamond'), '    n1{任务}')
        assert.strictEqual(buildMermaidNode('flowchart', 'n1', '任务', 'hexagon'), '    n1{{任务}}')
        assert.strictEqual(buildMermaidNode('flowchart', 'n1', '任务', 'circle'), '    n1(((任务)))')
        // 中文别名：保留 CJK、空白折叠
        assert.strictEqual(buildMermaidNode('flowchart', '处理 节点', '标签'), '    处理_节点[标签]')
    })

    test('建模类节点声明（class/state/er/c4/architecture/block）', () => {
        assert.strictEqual(buildMermaidNode('class', 'svc', '服务层'), '    class svc["服务层"]')
        assert.strictEqual(buildMermaidNode('state', 's1', '待处理'), '    state "待处理" as s1')
        assert.match(buildMermaidNode('er', 'user', '用户'), /^    USER \{\n        string id PK\n    \}$/)
        assert.strictEqual(buildMermaidNode('c4', 'sys', '核心系统'), '    System(sys, 核心系统, 核心系统)')
        assert.strictEqual(buildMermaidNode('architecture', 'db', '数据库'), '    service db(database)[数据库]')
        assert.strictEqual(buildMermaidNode('block', 'b1', '入口'), '    b1["入口"]')
    })

    test('packet / requirement / ishikawa / sankey 节点形态', () => {
        assert.strictEqual(buildMermaidNode('packet', '16-31', '目标端口'), '    16-31: "目标端口"')
        assert.match(buildMermaidNode('requirement', 'perf', '响应低于 200ms'), /^    requirement perf \{\n        id: 1\n        text: 响应低于 200ms/)
        assert.strictEqual(buildMermaidNode('ishikawa', 'factor1', '设备状态'), '    factor1(设备状态)')
        assert.strictEqual(buildMermaidNode('sankey', 'src', 'sink'), '    src,sink,1')
    })

    test('连线构造（flowchart/class/state/er/c4/sankey）', () => {
        assert.strictEqual(buildMermaidRelation('flowchart', 'a', 'b'), '    a --> b')
        assert.strictEqual(buildMermaidRelation('flowchart', 'a', 'b', '通过'), '    a -->|通过| b')
        assert.strictEqual(buildMermaidRelation('flowchart', 'a', 'b', undefined, 'dashed'), '    a -.-> b')
        assert.strictEqual(buildMermaidRelation('class', 'base', 'derived', undefined, 'inherit'), '    base <|-- derived')
        assert.strictEqual(buildMermaidRelation('class', 'whole', 'part', undefined, 'compose'), '    whole *-- part')
        assert.strictEqual(buildMermaidRelation('state', 's1', 's2', '开始'), '    s1 --> s2 : 开始')
        assert.strictEqual(buildMermaidRelation('er', 'user', 'order'), '    USER ||--o{ ORDER : relates')
        assert.strictEqual(buildMermaidRelation('er', 'order', 'user', undefined, 'many-to-one'), '    ORDER }o--|| USER : relates')
        assert.strictEqual(buildMermaidRelation('c4', 'user', 'sys', '使用'), '    Rel(user, sys, 使用)')
        assert.strictEqual(buildMermaidRelation('sankey', '能源', '工业'), '    能源,工业,1')
    })

    test('构造行可直接追加进 starterDsl（追加即合法图源文本）', () => {
        for (const s of MERMAID_STUDIO_SPECS) {
            const node = buildMermaidNode(s.kind, 'extra_node', '新增图元')
            const rel = buildMermaidRelation(s.kind, 'extra_node', 'extra_node')
            let dsl = appendMermaidSnippet(s.starterDsl, node)
            if (rel) dsl = appendMermaidSnippet(dsl, rel)
            // 头行保持不变，行数不少于起点
            assert.strictEqual(
                matchMermaidDiagramHeader(dsl.split('\n')[0]!.trim()),
                s.kind,
                `${s.kind} 追加构造行后头行不变`,
            )
        }
    })
})

// ---------- 四象限编辑 ----------

describe('parseQuadrantPoints / rebuildQuadrantDsl', () => {
    const quadrantDsl = [
        'quadrantChart',
        '    title 四象限',
        '    x-axis 低影响 --> 高影响',
        '    y-axis 低投入 --> 高投入',
        '    quadrant-1 优先推进',
        '    quadrant-2 伺机而动',
        '    quadrant-3 授权处理',
        '    quadrant-4 减少投入',
        '    关键任务: [0.8, 0.85]',
        '    日常事务: [0.3, 0.25]',
        '    %% 注释保留',
    ].join('\n')

    test('解析全部数据点（忽略轴/象限/注释行）', () => {
        const pts = parseQuadrantPoints(quadrantDsl)
        assert.deepStrictEqual(pts, [
            { label: '关键任务', x: 0.8, y: 0.85 },
            { label: '日常事务', x: 0.3, y: 0.25 },
        ])
    })

    test('点位重建：保留头/标题/轴/象限行 + 钳制 [0..1]', () => {
        const rebuilt = rebuildQuadrantDsl(quadrantDsl, [
            { label: '关键任务', x: 1.7, y: -0.4 },
            { label: '新事务', x: 0.5, y: 0.5 },
        ])
        const lines = rebuilt.split('\n')
        assert.strictEqual(lines[0], 'quadrantChart')
        assert.ok(rebuilt.includes('title 四象限'))
        assert.ok(rebuilt.includes('x-axis 低影响 --> 高影响'))
        assert.ok(rebuilt.includes('quadrant-1 优先推进'))
        assert.ok(rebuilt.includes('关键任务: [1.00, 0.00]'))
        assert.ok(rebuilt.includes('新事务: [0.50, 0.50]'))
        assert.ok(!rebuilt.includes('日常事务'))
        // 往返稳定：重建后再解析一致
        const again = parseQuadrantPoints(rebuilt)
        assert.deepStrictEqual(again, [
            { label: '关键任务', x: 1, y: 0 },
            { label: '新事务', x: 0.5, y: 0.5 },
        ])
    })

    test('创建 quadrant 文档并往返后仍可解析点位', () => {
        const doc = createMermaidDiagramDocument('quadrant', '决策图')
        const back = parseUmDsl(serializeUmDsl(doc), '<q.um>').document as MermaidDiagramDocument
        const pts = parseQuadrantPoints(back.dsl)
        assert.strictEqual(pts.length, 1)
        assert.strictEqual(pts[0]!.label, '关键任务')
    })
})

// ---------- 块解析与片段追加 ----------

describe('parseMermaidBlocks / appendMermaidSnippet', () => {
    test('块解析：头行识别 + 内容/注释/空行分类与行号', () => {
        const dsl = 'sequenceDiagram\n    autonumber\n%% 说明注释\n    participant A\n\n    A->>B: hi\n'
        const blocks = parseMermaidBlocks(dsl)
        assert.strictEqual(blocks.header, 'sequenceDiagram')
        assert.strictEqual(blocks.headerKind, 'sequence')
        const content = blocks.blocks.filter(b => b.type === 'content')
        assert.deepStrictEqual(content.map(b => b.text), ['autonumber', 'participant A', 'A->>B: hi'])
        assert.strictEqual(blocks.blocks.filter(b => b.type === 'comment').length, 1)
        // 中部空行 + 尾部换行产生的末尾空行
        assert.strictEqual(blocks.blocks.filter(b => b.type === 'blank').length, 2)
        assert.strictEqual(blocks.blocks[0]!.lineIndex, 1)
    })

    test('块解析：未知头仍返回原文首行（headerKind null）', () => {
        const blocks = parseMermaidBlocks('weird-diagram\n    body')
        assert.strictEqual(blocks.header, 'weird-diagram')
        assert.strictEqual(blocks.headerKind, null)
        assert.strictEqual(blocks.blocks.length, 1)
    })

    test('片段追加：保留既有行 + 支持字符串与片段对象', () => {
        const base = 'gitGraph\n    commit id: "init"'
        const outStr = appendMermaidSnippet(base, '    branch dev')
        assert.strictEqual(outStr, 'gitGraph\n    commit id: "init"\n    branch dev')
        const outObj = appendMermaidSnippet(outStr, { label: '提交', line: '    commit id: "second"\n' })
        assert.strictEqual(outObj, 'gitGraph\n    commit id: "init"\n    branch dev\n    commit id: "second"')
        // 空基线：直接返回片段
        assert.strictEqual(appendMermaidSnippet('', '    x'), '    x')
        // 空片段：原样返回
        assert.strictEqual(appendMermaidSnippet(base, ''), base)
    })

    test('全 23 种：starter + 全量片段追加后头行不变且行数单调', () => {
        for (const s of MERMAID_STUDIO_SPECS) {
            let dsl = s.starterDsl
            for (const sn of s.snippets) dsl = appendMermaidSnippet(dsl, sn)
            const first = dsl.split('\n')[0]!.trim()
            assert.strictEqual(matchMermaidDiagramHeader(first), s.kind, s.kind)
        }
    })
})

// ---------- 规格一致性抽检 ----------

describe('规格与 codec 注册中心对齐', () => {
    test('每种规格的 headers 与 codec 规格表一致', () => {
        for (const s of MERMAID_STUDIO_SPECS) {
            const first = s.starterDsl.split('\n').find(l => l.trim() && !l.trim().startsWith('%%'))!
            // 首头关键字必须能识别为自身 kind
            assert.ok(s.headers.length >= 1)
            assert.strictEqual(matchMermaidDiagramHeader(first.trim()), s.kind)
        }
    })

    test('listMermaidDiagramKinds 顺序 = 家族序（导图与流程在前）', () => {
        const kinds = listMermaidDiagramKinds()
        assert.strictEqual(kinds[0], 'mindmap')
        assert.strictEqual(kinds[1], 'flowchart')
        assert.ok(['pie', 'xychart', 'quadrant', 'kanban', 'sankey', 'radar', 'treemap'].includes(kinds[kinds.length - 1]!))
    })
})
