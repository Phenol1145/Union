import type { MindMapNode, NodeData } from '@/types'
import { nodeQuery } from '@uni/unimap-engine'
import { previewCode, sliceContent } from '@/services/codeViews'
import { extractMathFormula } from './latex'
import { canvasMathOutput, measureFormula } from './formulaMeasurement'
import { hasCellMath } from './tableCell'
import { entityRender } from './entityViews'

/**
 * 特殊节点（表格/代码块/公式）的判定与共享几何。
 * 布局（锚点定位）、尺寸计算、渲染三方必须使用同一套几何，集中在这一处。
 */

// ---------- 判定 ----------

/** Non-native projections have no editable table geometry or graph simulation. */
export function hasQueryPanel(node: MindMapNode): boolean {
    if (!node.data?.query && (!node.data?.tableView || node.data.table || node.data.tableView.cell)) return false
    const query = nodeQuery(node)
    if (!query || query.source === 'algorithms') return true
    if (query.source === 'graph') return query.view !== 'graph'
    return query.view !== 'table' || !(node.data?.table || node.data?.tableView?.cell)
}

export function isTableNode(node: MindMapNode): boolean {
    if (hasQueryPanel(node)) return false
    return !!node.data?.tableView?.cell || Array.isArray(node.data?.table?.header)
}

export function isCodeNode(node: MindMapNode): boolean {
    return !!node.data?.code
}

export function isMathNode(node: MindMapNode): boolean {
    return Boolean(node.data?.math)
}

/** 图视图节点：画布内 canvas 跑粒子生命模拟（几何走 getGraphGeometry） */
export function isGraphViewNode(node: MindMapNode): boolean {
    return !!node.data?.graphView && !hasQueryPanel(node)
}

/** 代码仓视图节点：数据集切片的只读物化投影（几何走 getCodeViewGeometry） */
export function isCodeViewNode(node: MindMapNode): boolean {
    return !!node.data?.codeView
}

/** 文献仓视图节点：摘录数据集的只读物化投影（几何走 getExcerptGeometry） */
export function isExcerptViewNode(node: MindMapNode): boolean {
    return !!node.data?.excerptView
}

export function getCellAnchor(node: MindMapNode): { row: number; col: number } | null {
    const anchor = node.data?.cellAnchor
    if (!anchor || !Number.isFinite(anchor.row) || !Number.isFinite(anchor.col)) return null
    return anchor
}

/**
 * 布局接管型节点：表格/代码块/图视图/表格锚点子节点/vault 引用节点。
 * 这类节点的位置由布局引擎计算（锚点对齐、子树排布），
 * 忽略拖拽产生的自由坐标——拖到空白处松手即回到自动布局。
 */
export function hasAutoLayoutOnly(node: MindMapNode): boolean {
    return (
        hasQueryPanel(node) ||
        isTableNode(node) ||
        isCodeNode(node) ||
        isMathNode(node) ||
        isGraphViewNode(node) ||
        isCodeViewNode(node) ||
        isExcerptViewNode(node) ||
        getCellAnchor(node) !== null ||
        node.data?.ref !== undefined
    )
}

// ---------- 图视图几何 ----------

export const GRAPH_VIEW_DEFAULT_WIDTH = 440
export const GRAPH_VIEW_DEFAULT_HEIGHT = 320

/**
 * 图视图尺寸：graphView.width/height 显式设置时尊重覆盖值；
 * 否则按可见节点数自适应——面积系数 area = clamp(sqrt(n/400), 1, 4)，
 * 440×320 起、上限 1760×1280（10 万节点也能摊开）。
 */
export function computeGraphViewSize(
  view: { width?: number; height?: number } | undefined,
  nodeCount: number,
): { width: number; height: number } {
  if (view?.width || view?.height) {
    return {
      width: Math.max(200, view.width ?? GRAPH_VIEW_DEFAULT_WIDTH),
      height: Math.max(140, view.height ?? GRAPH_VIEW_DEFAULT_HEIGHT),
    }
  }
  const area = Math.min(4, Math.max(1, Math.sqrt(Math.max(1, nodeCount) / 400)))
  return {
    width: Math.round(GRAPH_VIEW_DEFAULT_WIDTH * area),
    height: Math.round(GRAPH_VIEW_DEFAULT_HEIGHT * area),
  }
}

/**
 * 数据集节点数提供者：由 graphStore 注册（避免 utils 反向依赖 store）。
 * 布局（calculateNodeSize）与渲染器（GraphViewNode）共用，保证视图盒几何一致。
 */
let graphNodeCountProvider: ((graphId: string) => number) | null = null

export function setGraphNodeCountProvider(provider: (graphId: string) => number): void {
  graphNodeCountProvider = provider
}

export function getGraphNodeCount(graphId: string): number {
  try {
    return graphNodeCountProvider?.(graphId) ?? 0
  } catch {
    return 0
  }
}

/** 图视图节点尺寸（布局锚点 / 尺寸计算 / 渲染三方同源） */
export function getGraphGeometry(node: MindMapNode): { width: number; height: number } {
  const view = node.data?.graphView
  return computeGraphViewSize(view, view ? getGraphNodeCount(view.graphId) : 0)
}

// ---------- 表格几何 ----------

export const TABLE_ROW_HEIGHT = 30
export const TABLE_MIN_COL_WIDTH = 64
export const TABLE_MAX_COL_WIDTH = 220
export const TABLE_CELL_PAD_X = 12

export interface TableGeometry {
    colWidths: number[]
    rowHeights: number[]
    width: number
    height: number
    rowCount: number // 含表头
    colCount: number
    /** 单元格中心相对表格左上角的坐标 */
    cellRect(row: number, col: number): { x: number; y: number; width: number; height: number }
}

function estimateCellWidth(text: string): number {
    let w = 0
    for (const ch of String(text ?? '')) {
        w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 14 : 8
    }
    return w
}

export function getTableGeometry(node: MindMapNode): TableGeometry | null {
    if (hasQueryPanel(node)) return null
    const compact = node.data?.tableView?.cell
    const table = node.data?.table ?? (compact ? { header: [''], rows: [['']] } : undefined)
    if (!table || !Array.isArray(table.header)) return null
    const colCount = Math.max(1, table.header.length)
    const rows = table.rows || []
    const rowCount = rows.length + 1
    const rowHeights = new Array<number>(rowCount).fill(TABLE_ROW_HEIGHT)
    const colWidths: number[] = []
    for (let c = 0; c < colCount; c++) {
        const min = compact ? 230 : TABLE_MIN_COL_WIDTH
        let width = Math.min(TABLE_MAX_COL_WIDTH, estimateCellWidth(table.header[c] ?? '') + TABLE_CELL_PAD_X * 2)
        for (const [r, row] of rows.entries()) {
            const value = row?.[c] ?? ''
            const type = table.cellTypes?.[r]?.[c]
            if (type?.kind === 'code') {
                const lines = sliceContent(value).lines
                const longest = lines.reduce((max, line) => Math.max(max, estimateCellWidth(line)), 0)
                width = Math.max(width, 160, Math.min(CODE_MAX_WIDTH, longest + 38))
                rowHeights[r + 1] = Math.max(rowHeights[r + 1], Math.min(CODE_MAX_HEIGHT, 36 + lines.length * CODE_LINE_HEIGHT))
            } else if (type?.kind === 'formula' || ((node.data?.tableView || entityRender(node)?.kind === 'table') && hasCellMath(value))) {
                const display = type?.kind === 'formula'
                const measured = measureFormula(value, {
                    kind: display ? 'display' : 'cell', fontSize: 13, lineHeight: display ? undefined : 28,
                })
                // LinkedTableView has 8px horizontal + 4px vertical inset, and collapsed borders.
                const size = measured ? {
                    width: Math.min(MATH_MAX_WIDTH, Math.ceil(measured.width) + 17),
                    height: Math.min(MATH_MAX_HEIGHT, Math.ceil(measured.height) + 9),
                } : mathGeometry(value)
                width = Math.max(width, size.width)
                rowHeights[r + 1] = Math.max(rowHeights[r + 1], size.height)
            } else {
                width = Math.max(width, Math.min(TABLE_MAX_COL_WIDTH, estimateCellWidth(value) + TABLE_CELL_PAD_X * 2))
            }
        }
        colWidths.push(Math.max(min, width))
    }

    const width = colWidths.reduce((a, b) => a + b, 0) + 2
    const height = rowHeights.reduce((a, b) => a + b, 0) + 2

    return {
        colWidths,
        rowHeights,
        width,
        height,
        rowCount,
        colCount,
        cellRect(row, col) {
            let x = 1
            for (let c = 0; c < col; c++) x += colWidths[c]
            return {
                x,
                y: 1 + rowHeights.slice(0, row).reduce((a, b) => a + b, 0),
                width: colWidths[col] ?? TABLE_MIN_COL_WIDTH,
                height: rowHeights[row] ?? TABLE_ROW_HEIGHT,
            }
        },
    }
}

/** 表格行列增删后修正子节点锚点（越界收敛到边缘） */
export function clampCellAnchors(children: MindMapNode[], rowCount: number, colCount: number): void {
    for (const child of children) {
        const anchor = child.data?.cellAnchor
        if (!anchor) continue
        anchor.row = Math.max(0, Math.min(rowCount - 1, anchor.row))
        anchor.col = Math.max(0, Math.min(colCount - 1, anchor.col))
    }
}

// ---------- 代码块几何 ----------

export const CODE_LINE_HEIGHT = 19
export const CODE_FONT_WIDTH = 7.4 // 13px 等宽字体的近似字符宽
export const CODE_HEADER_HEIGHT = 22
export const CODE_MIN_WIDTH = 140
export const CODE_MAX_WIDTH = 460
export const CODE_MAX_HEIGHT = 360

export function getCodeGeometry(node: MindMapNode): { width: number; height: number } {
    const lines = sliceContent(previewCode(node).source).lines
    // 等宽字体里 CJK 字符宽度接近 ASCII 的两倍；宁可略高估也不截断行尾
    const lineWidth = (line: string) => {
        let w = 0
        for (const ch of line) {
            w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 14 : 8
        }
        return w
    }
    const maxWidth = lines.reduce((m, l) => Math.max(m, lineWidth(l)), 0)
    const width = Math.max(
        CODE_MIN_WIDTH,
        Math.min(CODE_MAX_WIDTH, maxWidth + 28)
    )
    const height = Math.min(
        CODE_MAX_HEIGHT,
        Math.max(CODE_HEADER_HEIGHT + CODE_LINE_HEIGHT, lines.length * CODE_LINE_HEIGHT + CODE_HEADER_HEIGHT + 16)
    )
    return { width, height }
}

// ---------- 代码仓视图几何（CodeBlock View：行号槽 + 切片主体） ----------

export const CODE_VIEW_LINE_HEIGHT = 19
export const CODE_VIEW_GUTTER_WIDTH = 44
export const CODE_VIEW_HEADER_HEIGHT = 24
export const CODE_VIEW_MIN_WIDTH = 240
export const CODE_VIEW_MAX_WIDTH = 520
export const CODE_VIEW_MAX_HEIGHT = 420

function codeViewLineWidth(line: string): number {
    let w = 0
    for (const ch of line) {
        w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 14 : 8
    }
    return w
}

/** 代码仓视图尺寸：由物化缓存 codeBlock（缺失给占位单行）推出，布局与渲染同源 */
export function getCodeViewGeometry(node: MindMapNode): { width: number; height: number } {
    const block = node.data?.codeBlock
    const lines = block?.lines?.length ? block.lines : ['⚠ 切片缺失']
    const maxLineW = lines.reduce((m, l) => Math.max(m, codeViewLineWidth(l)), 0)
    const headerExtra = codeViewLineWidth(block?.path ?? '') > 0 ? 96 : 0 // 路径 + 语言徽标 + 行区间 + 按钮的近似余量
    const width = Math.max(
        CODE_VIEW_MIN_WIDTH,
        Math.min(CODE_VIEW_MAX_WIDTH, maxLineW + CODE_VIEW_GUTTER_WIDTH + 28 + Math.min(headerExtra, 220))
    )
    const height = Math.min(
        CODE_VIEW_MAX_HEIGHT,
        Math.max(
            CODE_VIEW_HEADER_HEIGHT + CODE_VIEW_LINE_HEIGHT,
            lines.length * CODE_VIEW_LINE_HEIGHT + CODE_VIEW_HEADER_HEIGHT + 12,
        ),
    )
    return { width, height }
}

// ---------- 文献摘录视图几何（Excerpt View：Zettelkasten 引用卡片） ----------

export const EXCERPT_WIDTH = 340
export const EXCERPT_HEAD_HEIGHT = 30
export const EXCERPT_LINE_HEIGHT = 21
export const EXCERPT_MIN_HEIGHT = 84

/** 摘录视图尺寸：正文按固定宽度折行估算；上下文默认收起不计入 */
export function getExcerptGeometry(node: MindMapNode): { width: number; height: number } {
    const excerpt = node.data?.excerpt
    const text = excerpt?.text || '⚠ 摘录缺失'
    const contentWidth = EXCERPT_WIDTH - 36 // 左竖线 + 内边距
    let wrapped = 0
    for (const paragraph of text.split('\n')) {
        let w = 0
        let lines = 1
        for (const ch of paragraph) {
            w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 14 : 8
            if (w > contentWidth) {
                lines += 1
                w = 0
            }
        }
        wrapped += lines
    }
    wrapped = Math.min(wrapped, 12) // 超长摘录封顶（视图内可滚动）
    const height = Math.max(EXCERPT_MIN_HEIGHT, EXCERPT_HEAD_HEIGHT + wrapped * EXCERPT_LINE_HEIGHT + 26)
    return { width: EXCERPT_WIDTH, height }
}

// ---------- 公式节点几何 ----------

export const MATH_MIN_WIDTH = 140
export const MATH_MAX_WIDTH = 620
export const MATH_MIN_HEIGHT = 54
export const MATH_MAX_HEIGHT = 480

function estimateMathLineWidth(line: string): number {
    const cleaned = line
        .replace(/\\(?:begin|end)\{[^}]*\}/g, ' ')
        .replace(/\\(?:d|t)?frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2')
        .replace(/\\(?:left|right|big|Big|bigg|Bigg)(?![A-Za-z])/g, ' ')
        .replace(/\\(?:text|mathrm|mathbf|mathit|mathsf|mathtt|operatorname)\{([^{}]*)\}/g, '$1')
        .replace(/\\[A-Za-z]+/g, 'xx')
        .replace(/[{}$&_^]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    let w = 0
    for (const ch of cleaned) {
        w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 16 : 9.5
    }
    return w
}

/** 公式节点尺寸（布局、拖拽包围盒与画布渲染共用） */
export function getMathGeometry(node: MindMapNode): { width: number; height: number } {
    const measured = measureFormula(node.text || '', {
        kind: 'node', fontSize: 14, output: canvasMathOutput,
    })
    if (!measured) return mathGeometry(node.text || '')
    // Keep the 14 × 10 px canvas padding. Ordinary nodes have a 60 × 36 px hit target.
    return {
        width: Math.max(60, Math.min(MATH_MAX_WIDTH, Math.ceil(measured.width) + 28)),
        height: Math.max(36, Math.min(MATH_MAX_HEIGHT, Math.ceil(measured.height) + 20)),
    }
}

function mathGeometry(text: string): { width: number; height: number } {
    const formula = extractMathFormula(text)
    if (!formula) {
        return { width: MATH_MIN_WIDTH, height: MATH_MIN_HEIGHT }
    }

    // 拆分逻辑行：先按 \\ 拆，再按换行拆；剥离仅包含 \begin{...} / \end{...} 的包装行
    const rawSegments = formula
        .split(/\\\\/g)
        .flatMap(seg => seg.split('\n'))
        .map(seg => seg.trim())
        .filter(seg => seg.length > 0 && !/^\\(?:begin|end)\{[^}]*\}$/.test(seg))

    const logicalLines = rawSegments.length > 0 ? rawSegments : [formula]
    const lineCount = logicalLines.length

    let maxLineWidth = 0
    let tallLineExtra = 0
    for (const line of logicalLines) {
        maxLineWidth = Math.max(maxLineWidth, estimateMathLineWidth(line))
        if (/\\(?:sum|int|iint|iiint|oint|prod|lim|bigcup|bigcap)(?![A-Za-z])/.test(line)) {
            tallLineExtra += 18
        } else if (/\\(?:d|t)?frac|\\binom|\\sqrt|\\over|\\underbrace/.test(line)) {
            tallLineExtra += 14
        }
    }

    const hasMatrixOrCases = /\\begin\{(?:pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|cases|dcases|rcases|array)\}/.test(formula)
    const hasAlignedEnv = /\\begin\{(?:aligned|align\*?|gather\*?|gathered|split)\}/.test(formula)

    const envWidthBonus = hasMatrixOrCases ? 56 : hasAlignedEnv ? 28 : 0
    const envHeightBonus = hasMatrixOrCases ? 18 : hasAlignedEnv ? 12 : 0

    const width = Math.max(
        MATH_MIN_WIDTH,
        Math.min(MATH_MAX_WIDTH, Math.ceil(maxLineWidth + envWidthBonus + 52)),
    )
    const height = Math.max(
        MATH_MIN_HEIGHT,
        Math.min(MATH_MAX_HEIGHT, Math.ceil(lineCount * 30 + tallLineExtra + envHeightBonus + 28)),
    )
    return { width, height }
}

// ---------- 默认数据 ----------

export function defaultTableData(): NodeData['table'] {
    return {
        header: ['列 1', '列 2', '列 3'],
        rows: [['', '', '']],
    }
}

/** 新建代码块的默认语言；传入文档记忆的语言可实现惰性继承 */
export function defaultCodeData(language = 'python'): NodeData['code'] {
    return { language }
}

export function defaultCodeText(): string {
    return 'def hello():\n    print("hello")\n\nhello()'
}

export function defaultMathData(): NonNullable<NodeData['math']> {
    return { display: true }
}

export function defaultMathText(): string {
    return '\\begin{aligned}\n  E &= mc^2\n\\end{aligned}'
}
