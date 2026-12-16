// Source: https://github.com/fex-team/kityminder/tree/dev/src/layout (BSD-3-Clause, see THIRD_PARTY_NOTICES.md)
/**
 * 天盘（螺旋）布局（tianpan）
 *
 * 迁移自应用层 KityMinder 插件 `src/layout/tianpan.js`：
 * 根节点居中，直接子节点沿渐开线螺旋展开：
 *   x = r·(cosθ + sinθ·θ)，y = r·(sinθ − cosθ·θ)，θ₀ = 5，
 *   步进 Δθ = 0.9 − i·0.02，r = max(子树包络边长, 根宽, 50) / 1.5π。
 * 更深层后代以各子节点为锚点向右展开（btree-right）。
 */
import type { LayoutContext, LayoutNode } from './types.js'
import { axisSpecFor, placeChildrenOnSide, subtreeExtent } from './btree.js'

const MIN_RADIUS_BASE = 50

export function layoutTianpan(root: LayoutNode, ctx: LayoutContext): void {
    const children = root.children
    if (children.length === 0) return

    const spec = axisSpecFor('right', ctx)
    const memo = new WeakMap()

    let base = Math.max(root.width, MIN_RADIUS_BASE)
    for (const child of children) {
        const ext = subtreeExtent(child, spec, ctx, memo)
        base = Math.max(base, ext.p, ext.s)
    }
    const radius = base / 1.5 / Math.PI

    let theta = 5
    for (let i = 0; i < children.length; i++) {
        const child = children[i]
        const x = radius * (Math.cos(theta) + Math.sin(theta) * theta)
        const y = radius * (Math.sin(theta) - Math.cos(theta) * theta)
        theta += 0.9 - i * 0.02

        child.x = root.x + x
        child.y = root.y + y
        placeChildrenOnSide(child, 'right', ctx, memo)
    }
}
