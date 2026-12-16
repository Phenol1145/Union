import { test, describe } from 'node:test'
import assert from 'node:assert'
import {
    DIAGRAM_PARADIGM_BY_KIND,
    INTERACTION_PARADIGMS,
    createDiagramRegistry,
    detectDiagramType,
    diagramRegistry,
    getDiagramDefinition,
    listDiagramTypes,
    registerDiagramType,
    type DiagramDefinition,
} from '../dist/sdk/index.js'
import {
    createMindMapDocument,
    createMindMapNode,
    isFlowDocument,
    isMermaidDiagramDocument,
    isMindMapDocument,
    type FlowDocument,
    type MermaidDiagramDocument,
} from '../dist/index.js'

// ---------- 注册中心基础 ----------

describe('createDiagramRegistry：独立实例', () => {
    test('空注册中心 detect/get/list 均为空', () => {
        const reg = createDiagramRegistry()
        assert.strictEqual(reg.list().length, 0)
        assert.strictEqual(reg.get('mindmap'), null)
        assert.strictEqual(reg.detect('mindmap\n  root((x))'), null)
    })

    test('register / get / unregister 生命周期', () => {
        const reg = createDiagramRegistry()
        const def = makeCustomDef()
        reg.register(def as never)
        assert.strictEqual(reg.get('custom'), def)
        assert.strictEqual(reg.list().length, 1)
        assert.strictEqual(reg.unregister('custom'), true)
        assert.strictEqual(reg.get('custom'), null)
        assert.strictEqual(reg.unregister('custom'), false)
    })

    test('kind 重复注册抛错', () => {
        const reg = createDiagramRegistry()
        reg.register(makeCustomDef() as never)
        assert.throws(() => reg.register(makeCustomDef() as never), /图类型已存在: custom/)
    })

    test('register 参数校验（kind 为空抛错）', () => {
        const reg = createDiagramRegistry()
        assert.throws(() => reg.register(null as never), /kind 不能为空/)
        assert.throws(() => reg.register({ kind: '' } as never), /kind 不能为空/)
    })
})

function makeCustomDef(): DiagramDefinition<MermaidDiagramDocument> {
    return {
        kind: 'custom',
        displayName: '自定义图',
        paradigm: 'data-chart',
        detect: (dslBody: string) => dslBody.trimStart().startsWith('customdiag'),
        parse: (dslBody: string, meta) => ({
            id: meta?.id ?? 'c1',
            type: 'diagram',
            diagramKind: 'custom',
            name: meta?.name ?? '自定义',
            dsl: dslBody,
            createdAt: meta?.createdAt ?? 1,
            updatedAt: meta?.updatedAt ?? 2,
            version: meta?.version ?? '1.0.0',
        }),
        serialize: (doc: MermaidDiagramDocument) => doc.dsl,
    }
}

// ---------- 自定义图类型注册（语法解析器 + 自定义布局 + 操作） ----------

describe('registerDiagramType：自定义图类型全链路', () => {
    test('注册后 get / list / detect 可见', () => {
        registerDiagramType(makeCustomDef() as never)
        const def = getDiagramDefinition('custom')
        assert.ok(def)
        assert.strictEqual(def.displayName, '自定义图')
        assert.strictEqual(def.paradigm, 'data-chart')
        assert.ok(listDiagramTypes().some(d => d.kind === 'custom'))

        const detected = detectDiagramType('customdiag\n  a b c')
        assert.ok(detected)
        assert.strictEqual(detected.kind, 'custom')

        // 重复注册抛错（单例）
        assert.throws(() => registerDiagramType(makeCustomDef() as never), /图类型已存在/)
        // 清理单例，避免污染其它测试
        diagramRegistry.unregister('custom')
    })

    test('自定义 parse / serialize 与 meta 注入', () => {
        const reg = createDiagramRegistry()
        reg.register(makeCustomDef() as never)
        const def = reg.get('custom')!
        const doc = def.parse('customdiag\n  hello', { id: 'x9', name: '注入名' }) as MermaidDiagramDocument
        assert.strictEqual(doc.id, 'x9')
        assert.strictEqual(doc.name, '注入名')
        assert.strictEqual(doc.diagramKind, 'custom')
        assert.strictEqual(def.serialize(doc), 'customdiag\n  hello')
    })

    test('自定义布局引擎与键盘操作集', () => {
        const reg = createDiagramRegistry()
        const def: DiagramDefinition<FlowDocument, { cells: number }> = {
            kind: 'customflow',
            displayName: '自定义流程',
            paradigm: 'graph',
            detect: dslBody => dslBody.trimStart().startsWith('flowcustom'),
            parse: (dslBody: string) => ({
                id: 'cf', type: 'flowchart', name: 'CF',
                nodes: [{ id: 'a', kind: 'start', text: dslBody.trim() }],
                edges: [], createdAt: 1, updatedAt: 1, version: '1.0.0',
            }),
            serialize: () => 'flowcustom',
            layout: {
                computeLayout: (doc: FlowDocument) => ({ cells: doc.nodes.length }),
            },
            operations: [
                {
                    id: 'customflow.delete',
                    label: '删除首节点',
                    keys: ['x'],
                    handler: (ctx) => {
                        ctx.updateDoc(d => { d.nodes.shift() })
                    },
                },
            ],
        }
        reg.register(def as never)
        const got = reg.get('customflow')!
        const doc = got.parse('flowcustom A')
        assert.strictEqual(got.layout!.computeLayout(doc).cells, 1)
        assert.strictEqual(got.operations!.length, 1)
        assert.strictEqual(got.operations![0]!.keys![0], 'x')

        // 操作 handler 经 ctx 变异文档
        let snapshot = doc
        const ctx = {
            getDoc: () => snapshot,
            updateDoc: (fn: (d: FlowDocument) => void) => { fn(snapshot) },
            getSelectedId: () => null,
            select: () => {},
            notify: () => {},
        }
        got.operations![0]!.handler(ctx as never)
        assert.strictEqual(snapshot.nodes.length, 0)
    })

    test('自定义 detect 异常按不匹配处理（不炸注册中心）', () => {
        const reg = createDiagramRegistry()
        reg.register({
            kind: 'boom',
            displayName: '爆炸',
            paradigm: 'tree',
            detect: () => { throw new Error('boom') },
            parse: () => ({}) as never,
            serialize: () => '',
        } as never)
        assert.strictEqual(reg.detect('whatever'), null)
    })
})

// ---------- detectDiagramType：全部内建类型探测 ----------

describe('detectDiagramType 与内建 23 类型', () => {
    test('内建类型总数 = 23（mindmap + flowchart + 21 Mermaid 多图）', () => {
        const kinds = listDiagramTypes().map(d => d.kind).sort()
        assert.strictEqual(kinds.length, 23)
        assert.deepStrictEqual(kinds, [
            'architecture', 'block', 'c4', 'class', 'er', 'flowchart', 'gantt', 'git',
            'ishikawa', 'journey', 'kanban', 'mindmap', 'packet', 'pie', 'quadrant',
            'radar', 'requirement', 'sankey', 'sequence', 'state', 'timeline', 'treemap', 'xychart',
        ])
    })

    test('全部内建类型按官方头关键字探测命中', () => {
        const cases: Array<[string, string]> = [
            ['mindmap', 'mindmap\n  root((x))'],
            ['flowchart', 'flowchart TD\n  a-->b'],
            ['flowchart', 'graph LR\n  a-->b'],
            ['sequence', 'sequenceDiagram\n  a->>b: hi'],
            ['gantt', 'gantt\n  title t'],
            ['timeline', 'timeline\n  2026: 事件'],
            ['git', 'gitGraph\n  commit'],
            ['journey', 'journey\n  title 旅程'],
            ['class', 'classDiagram\n  A <|-- B'],
            ['state', 'stateDiagram-v2\n  [*] --> S'],
            ['state', 'stateDiagram\n  [*] --> S'],
            ['er', 'erDiagram\n  A ||--o{ B : r'],
            ['architecture', 'architecture-beta\n  service a()'],
            ['c4', 'C4Context\n  Person(p, 人)'],
            ['c4', 'C4Container\n  Container(c, c)'],
            ['block', 'block-beta\n  a --> b'],
            ['packet', 'packet-beta\n  0-15: 版本'],
            ['requirement', 'requirementDiagram\n  requirement r {'],
            ['ishikawa', 'ishikawa-beta\n  主因'],
            ['pie', 'pie title x\n  "a": 1'],
            ['xychart', 'xychart-beta\n  bar [1]'],
            ['quadrant', 'quadrantChart\n  title x'],
            ['kanban', 'kanban\n  Todo'],
            ['sankey', 'sankey-beta\n  a,b,1'],
            ['radar', 'radar-beta\n  axis a'],
            ['treemap', 'treemap-beta\n  a: 1'],
        ]
        for (const [kind, dsl] of cases) {
            const def = detectDiagramType(dsl)
            assert.ok(def, `未探测到: ${dsl.split('\n')[0]}`)
            assert.strictEqual(def.kind, kind, `${dsl.split('\n')[0]} -> ${kind}`)
        }
    })

    test('stateDiagram-v2 长者优先于 stateDiagram', () => {
        assert.strictEqual(detectDiagramType('stateDiagram-v2\n  [*] --> S')!.kind, 'state')
    })

    test('%% 注释头与空行跳过后仍可探测', () => {
        assert.strictEqual(detectDiagramType("%%{init: {'theme':'dark'}}%%\n\npie\n  \"a\":1")!.kind, 'pie')
    })

    test('未注册内容返回 null', () => {
        assert.strictEqual(detectDiagramType(''), null)
        assert.strictEqual(detectDiagramType('%% only comment'), null)
        assert.strictEqual(detectDiagramType('random text'), null)
    })
})

// ---------- 内建定义行为 ----------

describe('内建图类型定义行为', () => {
    test('mindmap：parse / serialize / layout / operations 全链路', () => {
        const def = getDiagramDefinition('mindmap')!
        assert.strictEqual(def.paradigm, 'tree')
        const doc = def.parse('mindmap\n  root((中心))\n    甲\n    乙', { name: 'SDK 名' }) as never as import('../dist/index.js').MindMapDocument
        assert.ok(isMindMapDocument(doc))
        assert.strictEqual(doc.name, 'SDK 名')
        assert.strictEqual(doc.root.children.length, 2)
        const out = def.serialize(doc)
        assert.ok(out.includes('mindmap'))
        assert.ok(out.includes('甲'))
        // 布局引擎可用
        const layout = def.layout!.computeLayout(doc)
        assert.ok(layout && typeof layout === 'object')
        // 操作：Space 展开/折叠
        assert.ok(def.operations!.some(op => op.id === 'mindmap.toggle-collapse' && op.keys!.includes('Space')))
        const target = doc.root.children[0]!
        const ctx = {
            getDoc: () => doc,
            updateDoc: (fn: (d: typeof doc) => void) => { fn(doc) },
            getSelectedId: () => target.id,
            select: () => {},
            notify: () => {},
        }
        def.operations!.find(op => op.id === 'mindmap.toggle-collapse')!.handler(ctx as never)
        assert.strictEqual(target.isExpanded, false)
    })

    test('flowchart：parse / serialize / 操作集', () => {
        const def = getDiagramDefinition('flowchart')!
        assert.strictEqual(def.paradigm, 'graph')
        const doc = def.parse('flowchart TD\n  a(["开"]) --> b["关"] %% @edge(e0)') as FlowDocument
        assert.ok(isFlowDocument(doc))
        assert.strictEqual(doc.nodes.length, 2)
        const out = def.serialize(doc)
        assert.ok(out.startsWith('flowchart TD'))
        assert.ok(out.includes('@edge(e0)'))
        // 键位表：1..6 切类型 / Delete 删除
        const setKind = def.operations!.find(op => op.id === 'flowchart.set-kind')!
        assert.deepStrictEqual(setKind.keys, ['1', '2', '3', '4', '5', '6'])
        const del = def.operations!.find(op => op.id === 'flowchart.delete-selection')!
        const ctx = {
            getDoc: () => doc,
            updateDoc: (fn: (d: FlowDocument) => void) => { fn(doc) },
            getSelectedId: () => doc.nodes[0]!.id,
            select: (id: string | null) => { selected = id },
            notify: () => {},
        }
        let selected: string | null = doc.nodes[0]!.id
        setKind.handler(ctx as never, 'decision')
        assert.strictEqual(doc.nodes[0]!.kind, 'decision')
        del.handler(ctx as never)
        assert.strictEqual(doc.nodes.length, 1)
        assert.strictEqual(doc.edges.length, 0)
        assert.strictEqual(selected, null)
    })

    test('Mermaid 多图定义：parse meta 自愈 / serialize 原文返回', () => {
        const def = getDiagramDefinition('sequence')!
        assert.strictEqual(def.paradigm, 'sequence-matrix')
        const meta = { id: 'sq1', name: '登录时序', theme: 'dark' as const, createdAt: 5, updatedAt: 6 }
        const doc = def.parse('sequenceDiagram\n  a->>b: hi', meta)
        assert.ok(isMermaidDiagramDocument(doc))
        assert.strictEqual(doc.id, 'sq1')
        assert.strictEqual(doc.name, '登录时序')
        assert.strictEqual(doc.theme, 'dark')
        assert.strictEqual(doc.createdAt, 5)
        assert.strictEqual(def.serialize(doc), 'sequenceDiagram\n  a->>b: hi')
        // meta 缺省时 id 自动生成、name 取 spec 展示名
        const auto = def.parse('sequenceDiagram\n  a->>b: hi')
        assert.ok(auto.id.length > 0)
        assert.strictEqual(auto.name, '时序图')
    })

    test('frontmatter 包裹的 DSL 体同样可探测与解析', () => {
        const def = getDiagramDefinition('pie')!
        const doc = def.parse('---\nname: x\n---\n\npie title T\n  "a": 1') as MermaidDiagramDocument
        assert.strictEqual(doc.diagramKind, 'pie')
        assert.ok(doc.dsl.startsWith('pie title T'))
    })
})

// ---------- 范式映射 ----------

describe('交互范式表', () => {
    test('INTERACTION_PARADIGMS 四范式齐备', () => {
        assert.deepStrictEqual([...INTERACTION_PARADIGMS], ['tree', 'graph', 'sequence-matrix', 'data-chart'])
    })

    test('DIAGRAM_PARADIGM_BY_KIND 覆盖全部内建类型且值合法', () => {
        const valid = new Set<string>(INTERACTION_PARADIGMS)
        for (const def of listDiagramTypes()) {
            const p = DIAGRAM_PARADIGM_BY_KIND[def.kind]
            assert.ok(p, `${def.kind} 缺范式映射`)
            assert.ok(valid.has(p), `${def.kind} 范式非法: ${p}`)
            assert.strictEqual(def.paradigm, p, `${def.kind} 定义与映射表一致`)
        }
    })

    test('范式分组数量：tree 3 / graph 8 / sequence-matrix 5 / data-chart 7', () => {
        const count = (p: string) => listDiagramTypes().filter(d => d.paradigm === p).length
        assert.strictEqual(count('tree'), 3)
        assert.strictEqual(count('graph'), 8)
        assert.strictEqual(count('sequence-matrix'), 5)
        assert.strictEqual(count('data-chart'), 7)
    })
})
