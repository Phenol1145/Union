// Source: https://github.com/fex-team/kityminder/tree/dev/src/layout (BSD-3-Clause, see THIRD_PARTY_NOTICES.md)
/**
 * 思维导图经典布局（mind）
 *
 * 迁移自应用层 KityMinder 插件 `src/layout/mind.js`：
 * 子节点前一半放右侧、其余放左侧（half = ceil(n/2)），
 * 两侧分别复用 left/right 方向布局，根节点连线出口为内容盒中心。
 * 本引擎中方向拆分由 btree.placeChildrenOnSide 承担。
 */
import type { LayoutContext, LayoutNode } from './types.js'
import { placeChildrenOnSide } from './btree.js'

export type MindDirection = 'both' | 'left' | 'right'

export function layoutMind(root: LayoutNode, ctx: LayoutContext, direction: MindDirection = 'both'): void {
    const children = root.children
    if (children.length === 0) return

    if (direction === 'both') {
        // mind.js 语义：前一半右侧、其余左侧（half = ceil(n/2)）
        const half = Math.ceil(children.length / 2)
        splitPlacement(root, children.slice(0, half), 'right', ctx)
        splitPlacement(root, children.slice(half), 'left', ctx)
    } else {
        placeChildrenOnSide(root, direction, ctx)
    }
}

/** 仅对 parent 的指定子集做单侧放置（保持 btree 的堆叠语义） */
function splitPlacement(
    parent: LayoutNode,
    children: LayoutNode[],
    dir: 'left' | 'right',
    ctx: LayoutContext,
): void {
    if (children.length === 0) return
    const original = parent.children
    parent.children = children
    placeChildrenOnSide(parent, dir, ctx)
    parent.children = original
}
