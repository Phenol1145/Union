/**
 * 布局入口：computeLayout(root, options)
 */
import type { LayoutType, MindMapNode } from '../model/index.js'
import type { ComputeLayoutOptions, LayoutContext, LayoutNode } from './types.js'
import { buildLayoutTree, defaultMeasureNode, flattenLayout } from './measure.js'
import { layoutBtree } from './btree.js'
import { layoutMind } from './mind.js'
import { layoutFiletree } from './filetree.js'
import { layoutFishbone } from './fishbone.js'
import { layoutTianpan } from './tianpan.js'

export { flattenLayout }
export { generateConnectionPath, generateTreeConnectionPath } from './connections.js'
export type { LayoutAlgorithm, LayoutNode, LayoutOptions, ComputeLayoutOptions, MeasureNodeFn } from './types.js'
export { defaultMeasureNode } from './measure.js'

const DEFAULTS: Required<Pick<ComputeLayoutOptions, 'horizontalGap' | 'verticalGap' | 'nodeWidth' | 'nodeHeight' | 'indent' | 'useCustomPositions'>> = {
    horizontalGap: 60,
    verticalGap: 20,
    nodeWidth: 120,
    nodeHeight: 40,
    indent: 20,
    useCustomPositions: true,
}

function resolveContext(options: ComputeLayoutOptions): LayoutContext {
    return {
        horizontalGap: options.horizontalGap ?? DEFAULTS.horizontalGap,
        verticalGap: options.verticalGap ?? DEFAULTS.verticalGap,
        nodeWidth: options.nodeWidth ?? DEFAULTS.nodeWidth,
        nodeHeight: options.nodeHeight ?? DEFAULTS.nodeHeight,
        indent: options.indent ?? DEFAULTS.indent,
        useCustomPositions: options.useCustomPositions ?? DEFAULTS.useCustomPositions,
        measureNode: options.measureNode ?? defaultMeasureNode,
    }
}

/**
 * 统一布局入口：对根节点执行指定算法，返回带坐标的布局树。
 * 坐标语义：节点 x/y 为中心点；根节点默认位于 (0, 0)。
 */
export function computeLayout(root: MindMapNode, options: ComputeLayoutOptions = {}): LayoutNode {
    const ctx = resolveContext(options)
    const tree = buildLayoutTree(root, ctx)
    tree.x = options.centerX ?? 0
    tree.y = options.centerY ?? 0

    const algorithm = options.algorithm ?? 'mind'
    switch (algorithm) {
        case 'mind':
            layoutMind(tree, ctx, options.direction ?? 'both')
            break
        case 'mind-left':
            layoutMind(tree, ctx, 'left')
            break
        case 'mind-right':
            layoutMind(tree, ctx, 'right')
            break
        case 'btree-left':
        case 'btree-right':
        case 'btree-top':
        case 'btree-bottom':
            layoutBtree(tree, algorithm.slice('btree-'.length) as 'left' | 'right' | 'top' | 'bottom', ctx)
            break
        case 'filetree-down':
            layoutFiletree(tree, ctx, true)
            break
        case 'filetree-up':
            layoutFiletree(tree, ctx, false)
            break
        case 'fishbone':
            layoutFishbone(tree, ctx)
            break
        case 'tianpan':
            layoutTianpan(tree, ctx)
            break
        default: {
            const exhaustive: never = algorithm
            throw new Error(`未知布局算法: ${String(exhaustive)}`)
        }
    }

    return tree
}

/** 文档 LayoutType → 引擎算法：mind→mind（左右分列）、tree/org→自顶向下树、fishbone→鱼骨 */
export function algorithmForLayoutType(layoutType: LayoutType): ComputeLayoutOptions['algorithm'] {
    switch (layoutType) {
        case 'tree':
        case 'org':
            return 'btree-bottom'
        case 'fishbone':
            return 'fishbone'
        case 'mind':
        default:
            return 'mind'
    }
}

/** 按文档 LayoutType 布局（应用层 MindMapDocument.layout 字段的直接消费入口） */
export function computeLayoutForType(
    root: MindMapNode,
    layoutType: LayoutType,
    options: Omit<ComputeLayoutOptions, 'algorithm'> = {},
): LayoutNode {
    return computeLayout(root, { ...options, algorithm: algorithmForLayoutType(layoutType) })
}
