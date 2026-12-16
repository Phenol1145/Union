// 迷你雷达图（Minimap）纯几何逻辑：与渲染解耦，便于单元测试
// 迁移自应用层 `src/components/editor/mindMapRadar.ts`

/** 世界坐标矩形（x0/y0 左上，x1/y1 右下） */
export interface WorldRect {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** 渲染极限边界（世界坐标）：视口不允许整体飞出该范围，防止渲染范围无限扩大 */
export const RENDER_LIMIT_BOUNDS = {
  minX: -8000,
  minY: -8000,
  maxX: 8000,
  maxY: 8000,
} as const

/** 两矩形是否相交（含恰好贴边） */
export function rectsOverlap(a: WorldRect, b: WorldRect): boolean {
  return a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0
}

/** 同时框住两个矩形的最小外接矩形 */
export function unionRect(a: WorldRect, b: WorldRect): WorldRect {
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  }
}

/**
 * 雷达图观察范围：
 * - 导图内容与当前视口有重叠 → 只展示视口框（内容包含于其中）
 * - 无重叠 → 取能同时框住两者的最小矩形
 * - 空图（无内容包围盒）→ 只展示视口框
 */
export function radarViewBounds(content: WorldRect | null, viewport: WorldRect): WorldRect {
  if (!content || rectsOverlap(content, viewport)) return viewport
  return unionRect(content, viewport)
}

/** 从布局节点集合计算内容包围盒；无节点时返回 null */
export function nodesBBox(
  nodes: readonly { x: number; y: number; width: number; height: number }[],
): WorldRect | null {
  if (!nodes.length) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const n of nodes) {
    minX = Math.min(minX, n.x - n.width / 2)
    minY = Math.min(minY, n.y - n.height / 2)
    maxX = Math.max(maxX, n.x + n.width / 2)
    maxY = Math.max(maxY, n.y + n.height / 2)
  }
  return { x0: minX, y0: minY, x1: maxX, y1: maxY }
}

export interface RadarFit {
  /** 世界→像素统一缩放系数（保持宽高比） */
  k: number
  /** 世界坐标 → 雷达像素：px = (world - view.x0) * k + tx */
  tx: number
  ty: number
}

/** 将 world 矩形等比缩放地放进 w×h 像素区域（居中，四周留 pad） */
export function fitWorldToPx(world: WorldRect, w: number, h: number, pad = 0): RadarFit {
  const ww = Math.max(world.x1 - world.x0, 1e-6)
  const wh = Math.max(world.y1 - world.y0, 1e-6)
  const availW = Math.max(w - pad * 2, 1)
  const availH = Math.max(h - pad * 2, 1)
  const k = Math.min(availW / ww, availH / wh)
  const tx = pad + (availW - ww * k) / 2
  const ty = pad + (availH - wh * k) / 2
  return { k, tx, ty }
}

/**
 * 渲染边界钳制：保证视口中心始终落在 limits 内
 * （视口因此永远与渲染边界相交，不可能整体飞出界外）
 */
export function clampPanToRenderBounds(
  panX: number,
  panY: number,
  scale: number,
  viewW: number,
  viewH: number,
  limits: { minX: number; minY: number; maxX: number; maxY: number } = RENDER_LIMIT_BOUNDS,
): { panX: number; panY: number } {
  const s = scale > 0 ? scale : 1
  const wx = (viewW / 2 - panX) / s
  const wy = (viewH / 2 - panY) / s
  const cx = Math.min(Math.max(wx, limits.minX), limits.maxX)
  const cy = Math.min(Math.max(wy, limits.minY), limits.maxY)
  // 反解 pan：screen = world*s + pan → 中心钳制后 pan = 视口半径 - cx*s
  // （直接用中心坐标反解，避免先加减超大 pan 值造成的精度损失）
  return {
    panX: viewW / 2 - cx * s,
    panY: viewH / 2 - cy * s,
  }
}
