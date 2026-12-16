import { test, describe } from 'node:test'
import assert from 'node:assert'
import {
    algorithmForLayoutType,
    computeLayout,
    computeLayoutForType,
    flattenLayout,
    type LayoutNode,
} from '../dist/layout/index.js'
import { createMindMapNode, type MindMapNode } from '../dist/model/index.js'

const GAP = 8

const opts = {
    horizontalGap: 60,
    verticalGap: GAP,
    // 固定测量，保证断言可复现
    measureNode: () => ({ width: 100, height: 40 }),
}

function node(id: string, children: MindMapNode[] = [], extra: Partial<MindMapNode> = {}): MindMapNode {
    return { ...createMindMapNode({ id, text: id, children }), ...extra }
}

/** 校验兄弟节点盒（含子树块近似：节点盒本身）纵向不重叠 */
function assertNoVerticalOverlap(a: LayoutNode, b: LayoutNode): void {
    const aTop = a.y - a.height / 2
    const aBottom = a.y + a.height / 2
    const bTop = b.y - b.height / 2
    const bBottom = b.y + b.height / 2
    assert.ok(aBottom <= bTop || bBottom <= aTop, `节点 ${a.id} 与 ${b.id} 纵向重叠`)
}

describe('computeLayout: mind（mind.js 迁移）', () => {
    test('3 子节点：前 2 右侧、第 3 左侧（half = ceil(3/2)）', () => {
        const root = node('r', [node('a'), node('b'), node('c')])
        const tree = computeLayout(root, { ...opts, algorithm: 'mind' })

        assert.strictEqual(tree.x, 0)
        assert.strictEqual(tree.y, 0)

        const [a, b, c] = tree.children
        assert.ok(a.x > 0, 'a 应在右侧')
        assert.ok(b.x > 0, 'b 应在右侧')
        assert.ok(c.x < 0, 'c 应在左侧')

        // 右侧兄弟纵向有序且不重叠
        assert.ok(a.y < b.y)
        assertNoVerticalOverlap(a, b)

        // 子节点水平间距：子中心 = 根半宽 + gap + 子半宽
        assert.strictEqual(a.x, tree.x + tree.width / 2 + 60 + a.width / 2)
        assert.strictEqual(c.x, tree.x - tree.width / 2 - 60 - c.width / 2)
    })

    test('direction=right：全部子节点在右侧', () => {
        const root = node('r', [node('a'), node('b'), node('c')])
        const tree = computeLayout(root, { ...opts, algorithm: 'mind', direction: 'right' })
        for (const child of tree.children) {
            assert.ok(child.x > 0)
        }
    })

    test('深层子树递归向右展开', () => {
        const root = node('r', [node('a', [node('a1'), node('a2')])])
        const tree = computeLayout(root, { ...opts, algorithm: 'mind' })
        const a = tree.children[0]
        const [a1, a2] = a.children
        assert.ok(a1.x > a.x)
        assert.ok(a2.x > a.x)
        assertNoVerticalOverlap(a1, a2)
    })

    test('大子树抬高自身块中心（子树块居中语义）', () => {
        const root = node('r', [
            node('big', [node('b1'), node('b2'), node('b3'), node('b4')]),
            node('small'),
        ])
        const tree = computeLayout(root, { ...opts, algorithm: 'mind', direction: 'right' })
        const [big, small] = tree.children
        // big 块 = 4×40 + 3×8 = 184，small 块 = 40，gap = 8：
        // 两节点中心距 ≥ 节点盒高之和的一半 + 垂直间隙
        assert.ok(small.y - big.y >= (big.height + small.height) / 2 + GAP - 1e-9)
        // big 的子节点全部落在 big 的子树块内（纵向范围内）
        const blockTop = big.y - 184 / 2
        const blockBottom = big.y + 184 / 2
        for (const child of big.children) {
            assert.ok(child.y >= blockTop - 1e-9 && child.y <= blockBottom + 1e-9)
        }
    })
})

describe('computeLayout: tree（btree-bottom，btree.js 迁移）', () => {
    test('子节点在根下方横向铺开、纵向低于根', () => {
        const root = node('r', [node('a'), node('b'), node('c')])
        const tree = computeLayout(root, { ...opts, algorithm: 'btree-bottom' })

        for (const child of tree.children) {
            assert.ok(child.y > tree.y + tree.height / 2, '子节点应在根下方')
        }
        const [a, b, c] = tree.children
        assert.ok(a.x < b.x && b.x < c.x, '子节点应按序横向排列')

        // 整体水平居中于根
        assert.ok(Math.abs((a.x + c.x) / 2 - tree.x) < 1e-9)

        // 兄弟水平间隙 ≥ gap
        assert.ok(b.x - a.x >= a.width / 2 + b.width / 2 - 1e-9)
    })

    test('computeLayoutForType("tree") 等价 btree-bottom', () => {
        const root = node('r', [node('a'), node('b')])
        const viaType = computeLayoutForType(root, 'tree', opts)
        const direct = computeLayout(root, { ...opts, algorithm: 'btree-bottom' })
        assert.deepStrictEqual(
            viaType.children.map(c => [c.x, c.y]),
            direct.children.map(c => [c.x, c.y]),
        )
    })

    test('algorithmForLayoutType 映射', () => {
        assert.strictEqual(algorithmForLayoutType('mind'), 'mind')
        assert.strictEqual(algorithmForLayoutType('tree'), 'btree-bottom')
        assert.strictEqual(algorithmForLayoutType('org'), 'btree-bottom')
        assert.strictEqual(algorithmForLayoutType('fishbone'), 'fishbone')
    })
})

describe('computeLayout: fishbone（fish-bone-master/slave 迁移）', () => {
    test('根的子节点交替上下、沿脊骨向右排开', () => {
        const root = node('r', [node('a'), node('b'), node('c'), node('d')])
        const tree = computeLayout(root, { ...opts, algorithm: 'fishbone' })

        const [a, b, c, d] = tree.children
        assert.ok(a.y < tree.y, '偶数索引在脊骨上方')
        assert.ok(b.y > tree.y, '奇数索引在脊骨下方')
        assert.ok(c.y < tree.y)
        assert.ok(d.y > tree.y)

        // 上侧沿 x 递增、下侧沿 x 递增
        assert.ok(c.x > a.x)
        assert.ok(d.x > b.x)
        // 全部在根右侧
        for (const child of tree.children) assert.ok(child.x > tree.x)
    })

    test('slave：上分支的后代继续向上堆叠', () => {
        const root = node('r', [node('a', [node('a1'), node('a2')]), node('b')])
        const tree = computeLayout(root, { ...opts, algorithm: 'fishbone' })
        const a = tree.children[0]
        const [a1, a2] = a.children
        assert.ok(a1.y < a.y, '上分支子节点应远离脊骨（向上）')
        assert.ok(a2.y < a.y)
        assert.ok(a2.y < a1.y, '沿分支方向依次堆叠')
        assert.ok(a1.x > a.x)
    })

    test('slave：下分支的后代向下堆叠', () => {
        const root = node('r', [node('a'), node('b', [node('b1'), node('b2')])])
        const tree = computeLayout(root, { ...opts, algorithm: 'fishbone' })
        const b = tree.children[1]
        const [b1, b2] = b.children
        assert.ok(b1.y > b.y)
        assert.ok(b2.y > b1.y)
    })
})

describe('computeLayout: 其余算法', () => {
    test('filetree-down：子节点在父下方、按缩进左对齐', () => {
        const root = node('r', [node('a'), node('b')])
        const tree = computeLayout(root, { ...opts, algorithm: 'filetree-down', indent: 20 })
        const [a, b] = tree.children
        assert.ok(a.y > tree.y)
        assert.ok(b.y > a.y)
        assert.strictEqual(a.x, tree.x - tree.width / 2 + 20 + a.width / 2)
        assert.strictEqual(a.x, b.x, '兄弟节点左对齐')
    })

    test('tianpan：子节点散布在根周围（渐开线螺旋）', () => {
        const root = node('r', [node('a'), node('b'), node('c'), node('d'), node('e')])
        const tree = computeLayout(root, { ...opts, algorithm: 'tianpan' })
        const positions = new Set(tree.children.map(c => `${c.x.toFixed(3)},${c.y.toFixed(3)}`))
        assert.strictEqual(positions.size, tree.children.length, '子节点位置应互不相同')
        for (const child of tree.children) {
            assert.ok(Math.abs(child.x - tree.x) > 1 || Math.abs(child.y - tree.y) > 1, '子节点不应压在根上')
        }
    })

    test('折叠节点不参与布局', () => {
        const root = node('r', [node('a', [node('a1')], { isExpanded: false }), node('b')])
        const tree = computeLayout(root, { ...opts, algorithm: 'mind' })
        const a = tree.children[0]
        assert.strictEqual(a.children.length, 0, '折叠子节点应被剔除')

        const flat = flattenLayout(tree)
        assert.ok(!flat.some(n => n.id === 'a1'))
    })

    test('自定义 position 被尊重', () => {
        const root = node('r', [node('a', [], { position: { x: 500, y: -300 } })])
        const tree = computeLayout(root, { ...opts, algorithm: 'mind' })
        assert.strictEqual(tree.children[0].x, 500)
        assert.strictEqual(tree.children[0].y, -300)
    })

    test('自定义 position 可关闭', () => {
        const root = node('r', [node('a', [], { position: { x: 500, y: -300 } })])
        const tree = computeLayout(root, { ...opts, algorithm: 'mind', useCustomPositions: false })
        assert.notStrictEqual(tree.children[0].x, 500)
    })

    test('centerX/centerY 平移整个布局', () => {
        const root = node('r', [node('a'), node('b')])
        const tree = computeLayout(root, { ...opts, algorithm: 'mind', centerX: 1000, centerY: -200 })
        assert.strictEqual(tree.x, 1000)
        assert.strictEqual(tree.y, -200)
    })

    test('未知算法抛错', () => {
        const root = node('r')
        assert.throws(
            () => computeLayout(root, { algorithm: 'nope' as never }),
            /未知布局算法/,
        )
    })
})
