// Source: https://github.com/fex-team/kityminder/tree/dev/src/layout (BSD-3-Clause, see THIRD_PARTY_NOTICES.md)
/**
 * 缩进文件树布局（filetree）
 *
 * 迁移自应用层 KityMinder 插件 `src/layout/filetree.js`
 * （filetree-down / filetree-up）：父节点在下（或上）方展开子节点列表，
 * 子节点按父节点左侧 + indent 对齐、纵向堆叠；堆叠以「子树块」为单位。
 */
import type { LayoutContext, LayoutNode } from './types.js'

/** 子树块尺寸（width 含 indent 前缀，height 含全部后代） */
export interface FiletreeExtent {
    width: number
    height: number
}

export function filetreeExtent(node: LayoutNode, ctx: LayoutContext, memo: WeakMap<LayoutNode, FiletreeExtent> = new WeakMap()): FiletreeExtent {
    const cached = memo.get(node)
    if (cached) return cached

    let result: FiletreeExtent
    if (node.children.length === 0) {
        result = { width: node.width, height: node.height }
    } else {
        let childHeightSum = 0
        let maxChildWidth = 0
        for (const child of node.children) {
            const e = filetreeExtent(child, ctx, memo)
            childHeightSum += e.height
            maxChildWidth = Math.max(maxChildWidth, e.width)
        }
        childHeightSum += (node.children.length - 1) * ctx.verticalGap
        result = {
            width: Math.max(node.width, ctx.indent + maxChildWidth),
            height: node.height + ctx.verticalGap + childHeightSum,
        }
    }
    memo.set(node, result)
    return result
}

/** down = 子节点在父节点下方（filetree-down）；up = 上方（filetree-up） */
export function layoutFiletree(root: LayoutNode, ctx: LayoutContext, down: boolean): void {
    assignFiletree(root, ctx, down, new WeakMap())
}

function assignFiletree(node: LayoutNode, ctx: LayoutContext, down: boolean, memo: WeakMap<LayoutNode, FiletreeExtent>): void {
    const children = node.children
    if (children.length === 0) return

    const sign = down ? 1 : -1
    // 游标 = 当前子树块的近端边（down：块顶；up：块底），始于父节点近端边 + gap
    let cursor = node.y + sign * (node.height / 2 + ctx.verticalGap)

    for (const child of children) {
        const custom = ctx.useCustomPositions ? child.node.position : undefined
        if (custom) {
            child.x = custom.x
            child.y = custom.y
        } else {
            child.y = cursor + sign * child.height / 2
            child.x = node.x - node.width / 2 + ctx.indent + child.width / 2
        }
        cursor += sign * (filetreeExtent(child, ctx, memo).height + ctx.verticalGap)
        assignFiletree(child, ctx, down, memo)
    }
}
