// Source: https://github.com/fex-team/kityminder/tree/dev/src/layout (BSD-3-Clause, see THIRD_PARTY_NOTICES.md)
/**
 * 鱼骨图布局（fish-bone-master + fish-bone-slave）
 *
 * 迁移自应用层 KityMinder 插件：
 * - `src/layout/fish-bone-master.js`：根节点的直接子节点交替分到脊骨
 *   上/下两侧，沿 x 依次排开（偶数索引在上，奇数在下）。
 * - `src/layout/fish-bone-slave.js`：分支节点的后代沿分支方向
 *   （远离脊骨一侧）纵向堆叠，横向挂在分支节点右侧。
 * 几何语义与应用层纯 TS 版 FishboneLayout（src/core/layout/layouts.ts）一致。
 */
import type { LayoutContext, LayoutNode } from './types.js'

export function layoutFishbone(root: LayoutNode, ctx: LayoutContext): void {
    const children = root.children
    if (children.length === 0) return

    let topY = root.y - ctx.verticalGap - root.height / 2
    let bottomY = root.y + ctx.verticalGap + root.height / 2
    let currentX = root.x + root.width / 2 + ctx.horizontalGap

    for (let i = 0; i < children.length; i++) {
        const child = children[i]
        const isTop = i % 2 === 0

        child.x = currentX + child.width / 2
        child.y = isTop ? topY : bottomY

        if (isTop) {
            topY -= ctx.verticalGap + child.height
        } else {
            bottomY += ctx.verticalGap + child.height
            currentX += ctx.horizontalGap * 2 + child.width
        }

        assignSlavePositions(child, isTop, ctx)
    }
}

/** slave：分支后代沿远离脊骨方向堆叠（fish-bone-slave.js） */
function assignSlavePositions(node: LayoutNode, isAbove: boolean, ctx: LayoutContext): void {
    const children = node.children
    if (children.length === 0) return

    const dir = isAbove ? -1 : 1
    let currentY = node.y + dir * (ctx.verticalGap / 2 + node.height / 2)

    for (const child of children) {
        child.x = node.x + node.width / 2 + ctx.horizontalGap / 2 + child.width / 2
        child.y = currentY + dir * child.height / 2
        currentY += dir * (ctx.verticalGap / 2 + child.height)

        assignSlavePositions(child, isAbove, ctx)
    }
}
