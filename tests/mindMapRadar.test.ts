import { describe, expect, it } from 'vitest'
import {
  RENDER_LIMIT_BOUNDS,
  clampPanToRenderBounds,
  fitWorldToPx,
  nodesBBox,
  radarViewBounds,
  rectsOverlap,
  unionRect,
} from '../src/components/editor/mindMapRadar'

const rect = (x0: number, y0: number, x1: number, y1: number) => ({ x0, y0, x1, y1 })

describe('mindMapRadar geometry', () => {
  it('rectsOverlap detects overlap vs disjoint (edge-touch counts as overlap)', () => {
    expect(rectsOverlap(rect(0, 0, 10, 10), rect(5, 5, 20, 20))).toBe(true)
    expect(rectsOverlap(rect(0, 0, 10, 10), rect(10, 0, 20, 20))).toBe(true)
    expect(rectsOverlap(rect(0, 0, 10, 10), rect(11, 0, 20, 20))).toBe(false)
  })

  it('unionRect encloses both rects minimally', () => {
    const u = unionRect(rect(-5, -2, 3, 4), rect(10, 8, 20, 30))
    expect(u).toEqual(rect(-5, -2, 20, 30))
  })

  it('radarViewBounds: overlap → viewport only', () => {
    const v = rect(0, 0, 100, 100)
    const c = rect(10, 10, 60, 60)
    expect(radarViewBounds(c, v)).toBe(v)
  })

  it('radarViewBounds: disjoint → minimal union bbox of content and viewport', () => {
    const c = rect(0, 0, 100, 50)
    const v = rect(300, 200, 500, 350)
    expect(radarViewBounds(c, v)).toEqual(rect(0, 0, 500, 350))
  })

  it('radarViewBounds: empty content → viewport', () => {
    const v = rect(-10, -10, 10, 10)
    expect(radarViewBounds(null, v)).toBe(v)
  })

  it('nodesBBox computes outer bbox of node extents, null when empty', () => {
    expect(nodesBBox([])).toBeNull()
    const bbox = nodesBBox([
      { x: 0, y: 0, width: 100, height: 40 },
      { x: 200, y: -50, width: 60, height: 20 },
    ])
    expect(bbox).toEqual({ x0: -50, y0: -60, x1: 230, y1: 20 })
  })

  it('fitWorldToPx keeps aspect ratio and stays inside padded area', () => {
    const f = fitWorldToPx(rect(0, 0, 100, 50), 160, 110, 10)
    expect(f.k).toBeCloseTo(140 / 100) // width-constrained
    expect(0 * f.k + f.tx).toBeGreaterThanOrEqual(10)
    expect(100 * f.k + f.tx).toBeLessThanOrEqual(150)
    expect(0 * f.k + f.ty).toBeGreaterThanOrEqual(10)
    expect(50 * f.k + f.ty).toBeLessThanOrEqual(100)
  })

  it('clampPanToRenderBounds keeps viewport center inside limits after extreme pan', () => {
    const scale = 1
    const viewW = 800
    const viewH = 600

    // 中心在界内：不干预
    const keep = clampPanToRenderBounds(400, 300, scale, viewW, viewH)
    expect(keep.panX).toBe(400)
    expect(keep.panY).toBe(300)

    // 极限平移：中心被拉回边界（panX 正向巨大 → 视口中心世界坐标极小 → 钳到 minX）
    const clamped = clampPanToRenderBounds(40_000_000, 30_000_000, scale, viewW, viewH)
    expect((viewW / 2 - clamped.panX) / scale).toBeCloseTo(RENDER_LIMIT_BOUNDS.minX)
    expect((viewH / 2 - clamped.panY) / scale).toBeCloseTo(RENDER_LIMIT_BOUNDS.minY)

    // 缩放下同样成立（panX 负向巨大 → 钳到 maxX；panY 正向巨大 → 钳到 minY）
    const z = clampPanToRenderBounds(-9_000_000_000, 9_000_000_000, 0.25, 1920, 1080)
    expect((1920 / 2 - z.panX) / 0.25).toBeCloseTo(RENDER_LIMIT_BOUNDS.maxX)
    expect((1080 / 2 - z.panY) / 0.25).toBeCloseTo(RENDER_LIMIT_BOUNDS.minY)
  })
})
