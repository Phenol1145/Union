// Source: https://github.com/fex-team/kityminder/tree/dev/src/layout (BSD-3-Clause, see THIRD_PARTY_NOTICES.md)
/**
 * 布局模块公共类型
 */
import type { MindMapNode } from '../model/index.js'

/** 布局结果节点：x/y 为节点中心坐标（与雷达几何 nodesBBox 语义一致） */
export interface LayoutNode {
    id: string
    x: number
    y: number
    width: number
    height: number
    node: MindMapNode
    children: LayoutNode[]
    parent?: LayoutNode
}

/** 应用层兼容的布局选项形状（与 src/core/layout/mindLayout.ts 保持一致） */
export interface LayoutOptions {
    horizontalGap: number
    verticalGap: number
    nodeWidth: number
    nodeHeight: number
    direction: 'right' | 'left' | 'both'
}

/** 节点测量函数：由宿主注入富内容测量（表格/图片/代码块等），引擎提供纯文本默认实现 */
export type MeasureNodeFn = (node: MindMapNode) => { width: number; height: number }

/**
 * 布局算法标识。
 * 迁移自应用层 KityMinder 布局插件（src/layout/*.js）：
 * - mind（mind.js：左右二分思维导图）
 * - btree-left/right/top/bottom（btree.js：四方向整洁树）
 * - filetree-down/up（filetree.js：缩进文件树）
 * - fishbone（fish-bone-master.js + fish-bone-slave.js：鱼骨图）
 * - tianpan（tianpan.js：天盘螺旋）
 */
export type LayoutAlgorithm =
    | 'mind'
    | 'mind-left'
    | 'mind-right'
    | 'btree-left'
    | 'btree-right'
    | 'btree-top'
    | 'btree-bottom'
    | 'filetree-down'
    | 'filetree-up'
    | 'fishbone'
    | 'tianpan'

export interface ComputeLayoutOptions {
    /** 布局算法，默认 'mind' */
    algorithm?: LayoutAlgorithm
    /** 根节点中心坐标，默认 (0, 0) */
    centerX?: number
    centerY?: number
    /** 水平间距（深度方向），默认 60 */
    horizontalGap?: number
    /** 垂直间距（兄弟堆叠方向），默认 20 */
    verticalGap?: number
    /** 兜底节点宽度（测量函数未提供时），默认 120 */
    nodeWidth?: number
    /** 兜底节点高度，默认 40 */
    nodeHeight?: number
    /** mind 算法方向：both/right/left，默认 'both' */
    direction?: 'right' | 'left' | 'both'
    /** filetree 缩进宽度，默认 20（与原 filetree.js 一致） */
    indent?: number
    /** 是否尊重节点的自定义 position（自由拖拽），默认 true */
    useCustomPositions?: boolean
    /** 节点测量函数，默认纯文本估测 */
    measureNode?: MeasureNodeFn
}

/** 内部布局上下文 */
export interface LayoutContext {
    horizontalGap: number
    verticalGap: number
    nodeWidth: number
    nodeHeight: number
    indent: number
    useCustomPositions: boolean
    measureNode: MeasureNodeFn
}
