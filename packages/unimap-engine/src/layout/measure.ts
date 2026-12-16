/**
 * 默认节点测量：纯文本宽度/高度估测（CJK 感知），
 * 算法对齐应用层 `src/utils/nodeContentMetrics.ts` 的纯文本分支。
 * 富内容（表格/图片/代码块）由宿主通过 options.measureNode 注入。
 */
import type { MindMapNode, PolymorphicProjection } from '../model/index.js'
import type { LayoutContext, LayoutNode, MeasureNodeFn } from './types.js'

const TEXT_WIDTH_PATTERN = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/

const MIN_NODE_WIDTH = 60
const MAX_TEXT_NODE_WIDTH = 300
const MIN_NODE_HEIGHT = 36
const LINE_HEIGHT_RATIO = 1.4

const POINTER_REF_PROJECTION_MIN_SIZES: Readonly<Record<PolymorphicProjection, { width: number; height: number }>> = {
    badge: { width: 180, height: 38 },
    card: { width: 280, height: 110 },
    citation: { width: 280, height: 110 },
    table: { width: 320, height: 160 },
    code: { width: 320, height: 160 },
    tree: { width: 320, height: 160 },
    cards: { width: 320, height: 160 },
    graph: { width: 320, height: 160 },
    markdown: { width: 320, height: 160 },
}

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value))
}

function estimateTextWidth(text: string, fontScale: number): number {
    let width = 0
    for (const char of text) {
        width += TEXT_WIDTH_PATTERN.test(char) ? 14 : 8
    }
    return width * fontScale
}

export const defaultMeasureNode: MeasureNodeFn = (node: MindMapNode) => {
    const fontSize = node.style?.fontSize || 14
    const fontScale = fontSize / 14
    const paddingX = clamp(Math.round(fontSize * 0.85), 10, 20)
    const paddingY = clamp(Math.round(fontSize * 0.55), 6, 14)

    const lines = (node.text || '').split('\n')
    let maxLineWidth = 0
    for (const line of lines) {
        maxLineWidth = Math.max(maxLineWidth, estimateTextWidth(line, fontScale))
    }

    let width = Math.round(clamp(maxLineWidth + paddingX * 2, MIN_NODE_WIDTH, MAX_TEXT_NODE_WIDTH))
    let height = Math.round(Math.max(MIN_NODE_HEIGHT, lines.length * fontSize * LINE_HEIGHT_RATIO + paddingY * 2))

    const pointerRef = node.data?.pointerRef
    if (pointerRef) {
        const minSize = POINTER_REF_PROJECTION_MIN_SIZES[pointerRef.projection] ?? POINTER_REF_PROJECTION_MIN_SIZES.card
        width = Math.max(width, minSize.width)
        height = Math.max(height, minSize.height)
    }

    return { width, height }
}

/** 构建布局树：折叠（isExpanded=false）的子树不参与布局 */
export function buildLayoutTree(node: MindMapNode, ctx: LayoutContext, parent?: LayoutNode): LayoutNode {
    const size = ctx.measureNode(node)
    const layoutNode: LayoutNode = {
        id: node.id,
        x: 0,
        y: 0,
        width: size.width,
        height: size.height,
        node,
        children: [],
        parent,
    }
    if (node.isExpanded && node.children.length > 0) {
        layoutNode.children = node.children.map(child => buildLayoutTree(child, ctx, layoutNode))
    }
    return layoutNode
}

/** 深度优先展平布局树 */
export function flattenLayout(root: LayoutNode): LayoutNode[] {
    const result: LayoutNode[] = []
    const traverse = (node: LayoutNode) => {
        result.push(node)
        node.children.forEach(traverse)
    }
    traverse(root)
    return result
}
