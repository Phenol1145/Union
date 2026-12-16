import { test, describe } from 'node:test'
import assert from 'node:assert'
import {
    RENDER_LIMIT_BOUNDS,
    clampPanToRenderBounds,
    fitWorldToPx,
    nodesBBox,
    radarViewBounds,
    rectsOverlap,
    unionRect,
    type WorldRect,
} from '../dist/geometry/index.js'

describe('nodesBBox', () => {
    test('空集合返回 null', () => {
        assert.strictEqual(nodesBBox([]), null)
    })

    test('中心坐标语义：x/y 为中心，正确求 min/max', () => {
        const bbox = nodesBBox([
            { x: 0, y: 0, width: 10, height: 20 },
            { x: 100, y: -50, width: 10, height: 10 },
        ])
        assert.deepStrictEqual(bbox, { x0: -5, y0: -55, x1: 105, y1: 10 })
    })

    test('单节点包围盒即节点盒', () => {
        const bbox = nodesBBox([{ x: 10, y: 10, width: 4, height: 6 }])
        assert.deepStrictEqual(bbox, { x0: 8, y0: 7, x1: 12, y1: 13 })
    })
})

describe('rectsOverlap / unionRect', () => {
    test('相交与相离', () => {
        const a: WorldRect = { x0: 0, y0: 0, x1: 10, y1: 10 }
        assert.ok(rectsOverlap(a, { x0: 5, y0: 5, x1: 15, y1: 15 }))
        assert.ok(rectsOverlap(a, { x0: 10, y0: 10, x1: 20, y1: 20 }), '恰好贴边算相交')
        assert.ok(!rectsOverlap(a, { x0: 10.1, y0: 0, x1: 20, y1: 10 }))
    })

    test('unionRect 取最小外接', () => {
        const u = unionRect({ x0: -10, y0: 0, x1: 5, y1: 5 }, { x0: 0, y0: -7, x1: 20, y1: 1 })
        assert.deepStrictEqual(u, { x0: -10, y0: -7, x1: 20, y1: 5 })
    })
})

describe('radarViewBounds', () => {
    const viewport: WorldRect = { x0: 0, y0: 0, x1: 100, y1: 100 }

    test('内容与视口重叠 → 只展示视口', () => {
        assert.deepStrictEqual(radarViewBounds({ x0: 50, y0: 50, x1: 150, y1: 150 }, viewport), viewport)
    })

    test('内容与视口相离 → 取并集外接框', () => {
        const bounds = radarViewBounds({ x0: 300, y0: 400, x1: 500, y1: 600 }, viewport)
        assert.deepStrictEqual(bounds, { x0: 0, y0: 0, x1: 500, y1: 600 })
    })

    test('空图（null）→ 只展示视口', () => {
        assert.deepStrictEqual(radarViewBounds(null, viewport), viewport)
    })
})

describe('clampPanToRenderBounds', () => {
    const viewW = 800
    const viewH = 600

    test('视口中心在界内时不钳制', () => {
        const scale = 1
        const panX = viewW / 2 // 中心 world x = 0
        const panY = viewH / 2
        const clamped = clampPanToRenderBounds(panX, panY, scale, viewW, viewH)
        assert.strictEqual(clamped.panX, panX)
        assert.strictEqual(clamped.panY, panY)
    })

    test('视口中心飞出界外时被拉回边界', () => {
        const scale = 1
        // 中心 world x = (800/2 - (-10^9))/1 → 远超 maxX
        const clamped = clampPanToRenderBounds(-1e9, -1e9, scale, viewW, viewH)
        const cx = (viewW / 2 - clamped.panX) / scale
        const cy = (viewH / 2 - clamped.panY) / scale
        assert.strictEqual(cx, RENDER_LIMIT_BOUNDS.maxX)
        assert.strictEqual(cy, RENDER_LIMIT_BOUNDS.maxY)
    })

    test('负方向同样钳制', () => {
        const scale = 2
        const clamped = clampPanToRenderBounds(1e9, 1e9, scale, viewW, viewH)
        const cx = (viewW / 2 - clamped.panX) / scale
        const cy = (viewH / 2 - clamped.panY) / scale
        assert.strictEqual(cx, RENDER_LIMIT_BOUNDS.minX)
        assert.strictEqual(cy, RENDER_LIMIT_BOUNDS.minY)
    })

    test('非正 scale 按 1 处理', () => {
        const clamped = clampPanToRenderBounds(400, 300, 0, viewW, viewH)
        assert.strictEqual(clamped.panX, 400)
        assert.strictEqual(clamped.panY, 300)
    })

    test('自定义 limits 生效', () => {
        const clamped = clampPanToRenderBounds(-1e9, -1e9, 1, 100, 100, { minX: -10, minY: -10, maxX: 10, maxY: 10 })
        assert.strictEqual(clamped.panX, 50 - 10)
        assert.strictEqual(clamped.panY, 50 - 10)
    })
})

describe('fitWorldToPx', () => {
    test('等比缩放并居中（宽受限）', () => {
        const fit = fitWorldToPx({ x0: 0, y0: 0, x1: 200, y1: 100 }, 100, 100)
        assert.strictEqual(fit.k, 0.5)
        assert.strictEqual(fit.tx, 0)
        assert.strictEqual(fit.ty, 25)
    })

    test('高受限时取高度比例', () => {
        const fit = fitWorldToPx({ x0: 0, y0: 0, x1: 50, y1: 100 }, 100, 50)
        assert.strictEqual(fit.k, 0.5)
        assert.strictEqual(fit.tx, 37.5)
        assert.strictEqual(fit.ty, 0)
    })

    test('pad 收缩可用区域', () => {
        const fit = fitWorldToPx({ x0: 0, y0: 0, x1: 100, y1: 100 }, 100, 100, 10)
        assert.strictEqual(fit.k, 0.8)
        assert.strictEqual(fit.tx, 10)
        assert.strictEqual(fit.ty, 10)
    })
})
