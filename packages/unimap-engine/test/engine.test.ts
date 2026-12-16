/**
 * 引擎综合测试：根入口导出面、全算法精确坐标、默认测量、连线路径、
 * 编解码别名与端到端管线（模型 → 布局 → 几何 → 编解码）。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert'
import * as engine from '../dist/index.js'
import type { MindMapNode, WorldRect } from '../dist/index.js'

const {
    // model
    createMindMapDocument,
    createMindMapNode,
    isMindMapDocument,
    isFlowDocument,
    isAnyDocument,
    // layout
    computeLayout,
    computeLayoutForType,
    flattenLayout,
    defaultMeasureNode,
    generateConnectionPath,
    generateTreeConnectionPath,
    // geometry
    nodesBBox,
    radarViewBounds,
    fitWorldToPx,
    clampPanToRenderBounds,
    // codec
    filenameFor,
    isMindMapFile,
    makeWrapper,
    makeOlookWrapper,
    olookFilenameFor,
    parseUmFile,
    parseOlookFile,
    serializeOlookFile,
    serializeUmFile,
} = engine

// ---------- 测试工具 ----------

const GAP_V = 8
const opts = {
    horizontalGap: 60,
    verticalGap: GAP_V,
    measureNode: () => ({ width: 100, height: 40 }),
}

function node(id: string, children: MindMapNode[] = [], extra: Partial<MindMapNode> = {}): MindMapNode {
    return { ...createMindMapNode({ id, text: id, children }), ...extra }
}

function assertClose(actual: number, expected: number, msg?: string): void {
    assert.ok(Math.abs(actual - expected) < 1e-9, `${msg ?? '数值'}: 期望 ${expected}, 实际 ${actual}`)
}

// ---------- 根入口导出面 ----------

describe('根入口（index.ts）导出完整', () => {
    test('四大模块的全部公开符号均可从根入口访问', () => {
        const fns = [
            // model
            'createMindMapNode', 'createMindMapDocument',
            'isMindMapNode', 'isMindMapDocument', 'isFlowDocument', 'isAnyDocument',
            'isLayoutType', 'isConnectionStyle', 'isThemeType',
            // layout
            'computeLayout', 'computeLayoutForType', 'algorithmForLayoutType',
            'flattenLayout', 'defaultMeasureNode',
            'generateConnectionPath', 'generateTreeConnectionPath',
            // geometry
            'rectsOverlap', 'unionRect', 'radarViewBounds', 'nodesBBox',
            'fitWorldToPx', 'clampPanToRenderBounds',
            // codec
            'filenameFor', 'isMindMapFile', 'makeWrapper', 'parseUmFile', 'serializeUmFile',
            'filenameForOlook', 'makeOlookWrapper', 'olookFilenameFor', 'parseOlookFile', 'serializeOlookFile',
        ]
        for (const name of fns) {
            assert.strictEqual(typeof (engine as Record<string, unknown>)[name], 'function', `${name} 应从根入口导出`)
        }
    })

    test('常量导出内容正确', () => {
        assert.deepStrictEqual(engine.LAYOUT_TYPES, ['mind', 'tree', 'fishbone', 'org'])
        assert.deepStrictEqual(engine.CONNECTION_STYLES, ['curve', 'straight', 'polyline'])
        assert.deepStrictEqual(engine.THEME_TYPES, ['light', 'dark', 'fresh'])
        assert.deepStrictEqual(engine.RENDER_LIMIT_BOUNDS, { minX: -8000, minY: -8000, maxX: 8000, maxY: 8000 })
    })
})

// ---------- 默认节点测量 ----------

describe('defaultMeasureNode（CJK 感知纯文本估测）', () => {
    test('空文本 → 最小尺寸', () => {
        assert.deepStrictEqual(defaultMeasureNode(node('')), { width: 60, height: 36 })
    })

    test('ASCII 文本宽度 = 字符数 × 8 + 内边距', () => {
        // 5×8 + 2×12 = 64
        assert.deepStrictEqual(defaultMeasureNode(node('hello')), { width: 64, height: 36 })
    })

    test('CJK 字符按双倍宽度计（14/字），不足最小宽度时取 60', () => {
        // 2×14 + 24 = 52 → 钳制到 60
        assert.deepStrictEqual(defaultMeasureNode(node('你好')), { width: 60, height: 36 })
    })

    test('超长文本钳制到最大宽度 300', () => {
        assert.strictEqual(defaultMeasureNode(node('a'.repeat(40))).width, 300)
    })

    test('多行文本高度按行数叠加', () => {
        // max(36, 3 × 14 × 1.4 + 2×8 = 74.8) → 75
        assert.deepStrictEqual(defaultMeasureNode(node('a\nb\nc')), { width: 60, height: 75 })
    })

    test('fontSize 缩放同时作用于字宽与内边距', () => {
        // 字宽 2×8×2=32，paddingX 钳制 20 → 32+40=72；高 max(36, 28×1.4+28=67.2) → 67
        assert.deepStrictEqual(
            defaultMeasureNode(node('hi', [], { style: { fontSize: 28 } })),
            { width: 72, height: 67 },
        )
    })

    test('引擎布局使用注入的测量函数', () => {
        const tree = computeLayout(node('r', [node('a')]), {
            ...opts,
            measureNode: () => ({ width: 50, height: 30 }),
        })
        assert.strictEqual(tree.width, 50)
        assert.strictEqual(tree.height, 30)
        assert.strictEqual(tree.children[0].width, 50)
    })

    test('pointerRef 按投影类型分配确定性最小尺寸且尊重更大文本尺寸', () => {
        const withPref = (
            text: string,
            projection: engine.PolymorphicProjection,
        ) => defaultMeasureNode(createMindMapNode({
            id: `pref-${projection}`,
            text,
            data: { pointerRef: { pointerId: 'p1', projection } },
        }))

        assert.deepStrictEqual(withPref('tag', 'badge'), { width: 180, height: 38 })
        assert.deepStrictEqual(withPref('tag', 'card'), { width: 280, height: 110 })
        assert.deepStrictEqual(withPref('tag', 'citation'), { width: 280, height: 110 })
        for (const proj of ['table', 'code', 'tree', 'cards', 'graph', 'markdown'] as const) {
            assert.deepStrictEqual(withPref('tag', proj), { width: 320, height: 160 })
        }

        // 更长/多行文本尺寸更大时应被保留
        const wideBadge = withPref('a'.repeat(40), 'badge')
        assert.strictEqual(wideBadge.width, 300)
        assert.strictEqual(wideBadge.height, 38)

        const tallCard = withPref(Array.from({ length: 10 }, (_, i) => `L${i}`).join('\n'), 'card')
        assert.strictEqual(tallCard.width, 280)
        assert.ok(tallCard.height > 110)
    })
})

// ---------- 连线路径 ----------

describe('连线路径生成', () => {
    const from = { x: 0, y: 0, width: 10 }
    const to = { x: 100, y: 20, width: 10 }

    test('straight：起终点直线', () => {
        assert.strictEqual(generateConnectionPath(from, to, 'straight'), 'M 5 0 L 95 20')
    })

    test('polyline：中点垂直二段折线', () => {
        assert.strictEqual(generateConnectionPath(from, to, 'polyline'), 'M 5 0 L 50 0 L 50 20 L 95 20')
    })

    test('curve：水平控制偏移的三次贝塞尔', () => {
        assert.strictEqual(generateConnectionPath(from, to, 'curve'), 'M 5 0 C 50 0, 50 20, 95 20')
    })

    test('缺省样式为 curve', () => {
        assert.strictEqual(generateConnectionPath(from, to), generateConnectionPath(from, to, 'curve'))
    })

    test('树形连线：方形折线过中点', () => {
        assert.strictEqual(
            generateTreeConnectionPath({ x: 0, y: 0, height: 10 }, { x: 20, y: 50, height: 10 }),
            'M 0 5 L 0 25 L 20 25 L 20 45',
        )
    })
})

// ---------- 布局算法精确坐标 ----------

describe('computeLayout 各算法精确坐标（固定测量 100×40, hGap=60, vGap=8）', () => {
    test('mind（both）：4 子节点右侧 2 个、左侧 2 个，各自居中堆叠', () => {
        const tree = computeLayout(node('r', [node('a'), node('b'), node('c'), node('d')]), { ...opts, algorithm: 'mind' })
        const [a, b, c, d] = tree.children
        assert.deepStrictEqual([a.x, a.y], [160, -24])
        assert.deepStrictEqual([b.x, b.y], [160, 24])
        assert.deepStrictEqual([c.x, c.y], [-160, -24])
        assert.deepStrictEqual([d.x, d.y], [-160, 24])
    })

    test('mind-right / btree-right：三子节点右侧堆叠居中', () => {
        const root = node('r', [node('a'), node('b'), node('c')])
        for (const algorithm of ['mind-right', 'btree-right'] as const) {
            const tree = computeLayout(root, { ...opts, algorithm })
            assert.deepStrictEqual(tree.children.map(n => [n.x, n.y]), [[160, -48], [160, 0], [160, 48]])
        }
    })

    test('mind-left / btree-left：镜像到左侧', () => {
        const root = node('r', [node('a'), node('b'), node('c')])
        for (const algorithm of ['mind-left', 'btree-left'] as const) {
            const tree = computeLayout(root, { ...opts, algorithm })
            assert.deepStrictEqual(tree.children.map(n => [n.x, n.y]), [[-160, -48], [-160, 0], [-160, 48]])
        }
    })

    test('btree-bottom：子节点在根下方横向铺开', () => {
        const tree = computeLayout(node('r', [node('a'), node('b'), node('c')]), { ...opts, algorithm: 'btree-bottom' })
        assert.deepStrictEqual(tree.children.map(n => [n.x, n.y]), [[-160, 48], [0, 48], [160, 48]])
    })

    test('btree-top：子节点在根上方横向铺开', () => {
        const tree = computeLayout(node('r', [node('a'), node('b'), node('c')]), { ...opts, algorithm: 'btree-top' })
        assert.deepStrictEqual(tree.children.map(n => [n.x, n.y]), [[-160, -48], [0, -48], [160, -48]])
    })

    test('filetree-down / filetree-up：缩进对齐 + 纵向堆叠（up 为镜像）', () => {
        const down = computeLayout(node('r', [node('a'), node('b')]), { ...opts, algorithm: 'filetree-down', indent: 20 })
        assert.deepStrictEqual(down.children.map(n => [n.x, n.y]), [[20, 48], [20, 96]])

        const up = computeLayout(node('r', [node('a'), node('b')]), { ...opts, algorithm: 'filetree-up', indent: 20 })
        assert.deepStrictEqual(up.children.map(n => [n.x, n.y]), [[20, -48], [20, -96]])
    })

    test('fishbone：偶上奇下、成对沿脊骨右移，slave 沿远离脊骨方向堆叠', () => {
        const root = node('r', [
            node('a', [node('a1'), node('a2')]),
            node('b'),
            node('c'),
            node('d'),
        ])
        const tree = computeLayout(root, { ...opts, algorithm: 'fishbone' })
        const [a, b, c, d] = tree.children
        assert.deepStrictEqual([a.x, a.y], [160, -28])
        assert.deepStrictEqual([b.x, b.y], [160, 28])
        assert.deepStrictEqual([c.x, c.y], [380, -76])
        assert.deepStrictEqual([d.x, d.y], [380, 76])
        // 上分支 slave：向右偏移 130、向上依次堆叠
        assert.deepStrictEqual(a.children.map(n => [n.x, n.y]), [[290, -72], [290, -116]])
    })

    test('tianpan：渐开线螺旋公式独立复算', () => {
        const root = node('r', [node('a'), node('b'), node('c'), node('d'), node('e')])
        const tree = computeLayout(root, { ...opts, algorithm: 'tianpan' })
        // base = max(根宽 100, MIN 50, 子树包络 100) = 100
        const r = 100 / 1.5 / Math.PI
        let theta = 5
        for (let i = 0; i < tree.children.length; i++) {
            const ex = r * (Math.cos(theta) + Math.sin(theta) * theta)
            const ey = r * (Math.sin(theta) - Math.cos(theta) * theta)
            assertClose(tree.children[i].x, ex, `tianpan child[${i}].x`)
            assertClose(tree.children[i].y, ey, `tianpan child[${i}].y`)
            theta += 0.9 - i * 0.02
        }
    })

    test('tianpan：深层后代向右展开（btree-right 锚定）', () => {
        const tree = computeLayout(node('r', [node('a', [node('a1')])]), { ...opts, algorithm: 'tianpan' })
        const a = tree.children[0]
        assert.ok(a.children[0].x > a.x, '孙节点应在子节点右侧')
    })

    test('centerX/centerY 平移：所有坐标整体偏移', () => {
        const tree = computeLayout(node('r', [node('a'), node('b'), node('c')]),
            { ...opts, algorithm: 'btree-bottom', centerX: 100, centerY: 50 })
        assert.strictEqual(tree.x, 100)
        assert.strictEqual(tree.y, 50)
        assert.deepStrictEqual(tree.children.map(n => [n.x, n.y]), [[-60, 98], [100, 98], [260, 98]])
    })
})

// ---------- 布局树结构 ----------

describe('布局树结构与展平', () => {
    test('parent 链路正确指向包含节点', () => {
        const tree = computeLayout(node('r', [node('a', [node('a1')])]), { ...opts, algorithm: 'mind' })
        assert.strictEqual(tree.children[0].parent, tree)
        assert.strictEqual(tree.children[0].children[0].parent, tree.children[0])
    })

    test('flattenLayout 深度优先先序遍历', () => {
        const tree = computeLayout(
            node('r', [node('a', [node('a1'), node('a2')]), node('b')]),
            { ...opts, algorithm: 'mind' },
        )
        assert.deepStrictEqual(flattenLayout(tree).map(n => n.id), ['r', 'a', 'a1', 'a2', 'b'])
    })

    test('布局节点携带原始 MindMapNode 引用与测量尺寸', () => {
        const root = node('r', [node('a')])
        const tree = computeLayout(root, { ...opts, algorithm: 'mind' })
        assert.strictEqual(tree.node, root)
        assert.strictEqual(tree.width, 100)
        assert.strictEqual(tree.height, 40)
    })

    test('computeLayoutForType：mind/tree/org/fishbone 分发正确', () => {
        const root = node('r', [node('a'), node('b')])
        const mind = computeLayoutForType(root, 'mind', opts)
        // mind-both：half=1 → a 右、b 左；两侧各单子节点，均以根为中心
        assert.deepStrictEqual(mind.children.map(c => [c.x, c.y]), [[160, 0], [-160, 0]])
        for (const t of ['tree', 'org'] as const) {
            const tree = computeLayoutForType(root, t, opts)
            assert.strictEqual(engine.algorithmForLayoutType(t), 'btree-bottom')
            assert.ok(tree.children.every(c => c.y > tree.y))
        }
        const fish = computeLayoutForType(root, 'fishbone', opts)
        assert.ok(fish.children[0].y < fish.y && fish.children[1].y > fish.y)
    })
})

// ---------- 编解码补充覆盖 ----------

describe('codec 补充：包装选项、错误 cause、别名', () => {
    test('makeWrapper 选项透传（version/app/modified）', () => {
        const doc = createMindMapDocument({ id: 'w1', name: '选项' })
        const w = makeWrapper(doc, { version: '2.0.0', app: 'OneLook', modified: 42 })
        assert.strictEqual(w.version, '2.0.0')
        assert.strictEqual(w.app, 'OneLook')
        assert.strictEqual(w.modified, 42)
        assert.strictEqual(w.created, doc.createdAt)
    })

    test('非法 JSON 抛错并附带 cause', () => {
        assert.throws(() => parseUmFile('{broken', 'bad.um'), (err: unknown) => {
            assert.match((err as Error).message, /（JSON 解析失败）: bad\.um/)
            return (err as Error & { cause?: unknown }).cause instanceof SyntaxError
        })
    })

    test('isMindMapFile 区分导图与流程图文档', () => {
        const mind = parseUmFile(serializeUmFile(createMindMapDocument({ id: 'm1', name: '导图' })))
        assert.ok(isMindMapFile(mind))
        assert.ok(isMindMapDocument(mind.document))

        const flow = parseUmFile(serializeUmFile({
            id: 'f1', type: 'flowchart', name: '流程',
            nodes: [{ id: 'n1', kind: 'start', text: '开始' }], edges: [], createdAt: 1, updatedAt: 2, version: '1.0.0',
        }))
        assert.ok(!isMindMapFile(flow))
        assert.ok(isFlowDocument(flow.document))
        assert.ok(isAnyDocument(flow.document))
    })

    test('olook 别名族：OneLook 标识与 .olook 扩展名', () => {
        const doc = createMindMapDocument({ id: 'o1', name: '旧版' })
        assert.strictEqual(parseOlookFile(serializeOlookFile(doc, { modified: 5 })).app, 'OneLook')
        assert.ok(olookFilenameFor(doc).endsWith('.olook'))
        assert.strictEqual(makeOlookWrapper(doc, { app: 'OneLook' }).app, 'OneLook')
        assert.strictEqual(engine.filenameForOlook(doc), filenameFor(doc))
    })

    test('filenameFor：空名称有兜底（干净语义名，无 id 后缀）', () => {
        assert.strictEqual(filenameFor(createMindMapDocument({ id: '', name: '' })), 'map.um')
    })
})

// ---------- 端到端管线 ----------

describe('端到端：模型 → 布局 → 几何 → 编解码', () => {
    test('完整管线往返一致', () => {
        const doc = createMindMapDocument({
            id: 'e2e-doc',
            name: '管线演示',
            root: node('r', [node('a', [node('a1')]), node('b'), node('c')]),
        })

        // 布局（文档 layout 字段驱动）
        const tree = computeLayoutForType(doc.root, doc.layout, opts)
        const flat = flattenLayout(tree)
        assert.deepStrictEqual(flat.map(n => n.id), ['r', 'a', 'a1', 'b', 'c'])

        // 几何：精确包围盒（右 [a(-24), b(24)]，左 [c(0)]；a1 挂在 a 右侧 y=-24）
        const bbox = nodesBBox(flat)
        assert.ok(bbox)
        assert.deepStrictEqual(bbox, { x0: -210, y0: -44, x1: 370, y1: 44 })

        // 雷达：重叠视口 → 只展示视口；适配系数为正
        const viewport: WorldRect = { x0: -500, y0: -500, x1: 500, y1: 500 }
        assert.strictEqual(radarViewBounds(bbox, viewport), viewport)
        const fit = fitWorldToPx(viewport, 200, 200)
        assert.deepStrictEqual(fit, { k: 0.2, tx: 0, ty: 0 })

        // 视口中心钳制在渲染边界内
        const clamped = clampPanToRenderBounds(1e9, 1e9, 1, 800, 600)
        assert.ok((800 / 2 - clamped.panX) / 1 >= engine.RENDER_LIMIT_BOUNDS.minX)
        assert.ok((600 / 2 - clamped.panY) / 1 <= engine.RENDER_LIMIT_BOUNDS.maxY)

        // 编解码往返（DSL 默认格式；解析回填 parentId，基线同步注入）
        const parsed = parseUmFile(serializeUmFile(doc, { modified: 99 }), 'e2e.um')
        assert.ok(isMindMapFile(parsed))
        assert.ok(isMindMapDocument(parsed.document))
        const baseline = JSON.parse(JSON.stringify(doc)) as typeof doc
        const walkBaseline = (n: MindMapNode, parentId?: string): void => {
            if (parentId) n.parentId = parentId
            for (const child of n.children) walkBaseline(child, n.id)
        }
        walkBaseline(baseline.root)
        assert.deepStrictEqual(parsed.document, baseline)
        assert.ok(filenameFor(doc).endsWith('.um'))
    })

    test('几何辅助与布局联动：bbox 框住全部节点盒', () => {
        const tree = computeLayoutForType(
            node('r', [node('a', [node('a1')]), node('b')]),
            'tree',
            opts,
        )
        const bbox = nodesBBox(flattenLayout(tree))
        assert.ok(bbox)
        for (const n of flattenLayout(tree)) {
            assert.ok(n.x - n.width / 2 >= bbox.x0 - 1e-9 && n.x + n.width / 2 <= bbox.x1 + 1e-9)
            assert.ok(n.y - n.height / 2 >= bbox.y0 - 1e-9 && n.y + n.height / 2 <= bbox.y1 + 1e-9)
        }
    })
})
