// Source: https://github.com/fex-team/kityminder/tree/dev/src/layout (BSD-3-Clause, see THIRD_PARTY_NOTICES.md)
/**
 * 四方向整洁树布局（btree）
 *
 * 迁移自应用层 KityMinder 插件 `src/layout/btree.js`
 * （left/right/top/bottom 四个方向注册的同一算法）：
 * 子节点沿父节点某一侧堆叠、整体垂直于伸展方向居中。
 * 原实现依赖 kity 矩阵与 Layout 基类的 align/stack/move；
 * 此处重写为纯函数，直接在中心坐标系上计算。
 */
import type { LayoutContext, LayoutNode } from './types.js'

export type Direction = 'left' | 'right' | 'top' | 'bottom'

/** 轴向描述：primary = 伸展方向（深度），secondary = 堆叠方向 */
interface AxisSpec {
    horizontal: boolean
    sign: 1 | -1
    /** 伸展方向间距（水平方向布局用 horizontalGap，垂直方向用 verticalGap） */
    gapP: number
    /** 堆叠方向间距 */
    gapS: number
}

export function axisSpecFor(dir: Direction, ctx: LayoutContext): AxisSpec {
    const horizontal = dir === 'left' || dir === 'right'
    return {
        horizontal,
        sign: dir === 'left' || dir === 'top' ? -1 : 1,
        gapP: horizontal ? ctx.horizontalGap : ctx.verticalGap,
        gapS: horizontal ? ctx.verticalGap : ctx.horizontalGap,
    }
}

/** 子树包络：p = 伸展方向总长，s = 堆叠方向总长 */
export interface SubtreeExtent {
    p: number
    s: number
}

function selfExtent(node: LayoutNode, spec: AxisSpec): SubtreeExtent {
    return spec.horizontal
        ? { p: node.width, s: node.height }
        : { p: node.height, s: node.width }
}

/** 计算子树包络（后序）；memo 按节点缓存（每个节点在一次布局中只属一个方向族） */
export function subtreeExtent(node: LayoutNode, spec: AxisSpec, ctx: LayoutContext, memo: WeakMap<LayoutNode, SubtreeExtent> = new WeakMap()): SubtreeExtent {
    const cached = memo.get(node)
    if (cached) return cached

    const self = selfExtent(node, spec)
    let result: SubtreeExtent
    if (node.children.length === 0) {
        result = self
    } else {
        let sSum = 0
        let pMax = 0
        for (const child of node.children) {
            const e = subtreeExtent(child, spec, ctx, memo)
            sSum += e.s
            pMax = Math.max(pMax, e.p)
        }
        sSum += (node.children.length - 1) * spec.gapS
        result = {
            p: self.p + spec.gapP + pMax,
            s: Math.max(self.s, sSum),
        }
    }
    memo.set(node, result)
    return result
}

/**
 * 将 node 的子节点（连同各自子树）放到 node 的 dir 侧。
 * 对应原 btree.js doLayout + Layout 基类 align/stack/move 的组合语义。
 */
export function placeChildrenOnSide(
    node: LayoutNode,
    dir: Direction,
    ctx: LayoutContext,
    memo: WeakMap<LayoutNode, SubtreeExtent> = new WeakMap(),
): void {
    const children = node.children
    if (children.length === 0) return

    const spec = axisSpecFor(dir, ctx)

    let totalS = 0
    for (const child of children) {
        totalS += subtreeExtent(child, spec, ctx, memo).s
    }
    totalS += (children.length - 1) * spec.gapS

    // 堆叠游标：以父节点次轴中心为基准整体居中
    let cursor = (spec.horizontal ? node.y : node.x) - totalS / 2

    for (const child of children) {
        const ext = subtreeExtent(child, spec, ctx, memo)
        const custom = ctx.useCustomPositions ? child.node.position : undefined
        if (custom) {
            child.x = custom.x
            child.y = custom.y
        } else {
            if (spec.horizontal) {
                child.y = cursor + ext.s / 2
                child.x = node.x + spec.sign * (node.width / 2 + spec.gapP + child.width / 2)
            } else {
                child.x = cursor + ext.s / 2
                child.y = node.y + spec.sign * (node.height / 2 + spec.gapP + child.height / 2)
            }
        }
        cursor += ext.s + spec.gapS
        placeChildrenOnSide(child, dir, ctx, memo)
    }
}

/** 单方向布局入口（root 位置由调用方固定） */
export function layoutBtree(root: LayoutNode, dir: Direction, ctx: LayoutContext): void {
    placeChildrenOnSide(root, dir, ctx)
}
