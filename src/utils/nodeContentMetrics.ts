import type { MindMapNode, PolymorphicProjection } from '@/types'
import { getCodeGeometry, getCodeViewGeometry, getExcerptGeometry, getTableGeometry, getGraphGeometry, getMathGeometry, isMathNode, hasQueryPanel } from './specialNodes'
import { canvasMathOutput, measureFormula } from './formulaMeasurement'
import { hasLatex } from './latex'
import { renderMarkdown } from './markdown'
import { isEdgeTypeNode } from './typedNodes'
import { entityRender } from './entityViews'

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

const TEXT_WIDTH_PATTERN = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/
const MARKDOWN_IMAGE_PATTERN = /!\[[^\]]*\]\(([^)]+)\)/g

const MIN_NODE_WIDTH = 60
const MAX_TEXT_NODE_WIDTH = 300
const MAX_IMAGE_NODE_WIDTH = 420
const MIN_NODE_HEIGHT = 36
const LINE_HEIGHT_RATIO = 1.4

export const NODE_IMAGE_WIDTH_DEFAULT = 220
export const NODE_IMAGE_WIDTH_MIN = 80
export const NODE_IMAGE_WIDTH_MAX = 260

const IMAGE_BASE_WIDTH = NODE_IMAGE_WIDTH_DEFAULT
const IMAGE_MIN_NODE_WIDTH = 220
const IMAGE_MIN_WIDTH = NODE_IMAGE_WIDTH_MIN
const IMAGE_MAX_WIDTH = NODE_IMAGE_WIDTH_MAX
const IMAGE_LAYOUT_HEIGHT_RATIO_FALLBACK = 0.68
const IMAGE_LAYOUT_HEIGHT_RATIO_MIN = 0.35
const IMAGE_LAYOUT_HEIGHT_RATIO_MAX = 1.2
const IMAGE_VERTICAL_GAP = 8

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value))
}

export function getNodeContentSpacing(fontSize = 14): {
    paddingX: number
    paddingY: number
    imageTextGap: number
} {
    const safeFontSize = Number.isFinite(fontSize) ? fontSize : 14
    const paddingX = clamp(Math.round(safeFontSize * 0.85), 10, 20)
    const paddingY = clamp(Math.round(safeFontSize * 0.55), 6, 14)
    const imageTextGap = clamp(Math.round(safeFontSize * 0.55), 6, 14)
    return { paddingX, paddingY, imageTextGap }
}

function estimateTextWidth(text: string): number {
    let width = 0
    for (const char of text) {
        width += TEXT_WIDTH_PATTERN.test(char) ? 14 : 8
    }
    return width
}

function getFontMetrics(node: MindMapNode) {
    const fontSize = node.style?.fontSize || 14
    const fontScale = fontSize / 14
    return { fontSize, fontScale }
}

function getMarkdownImageCount(text: string): number {
    if (!text) return 0
    let count = 0
    const matches = text.matchAll(MARKDOWN_IMAGE_PATTERN)
    for (const _ of matches) {
        count += 1
    }
    return count
}

function hasNodeDataImage(node: MindMapNode): boolean {
    const image = node.data?.image
    return typeof image === 'string' && image.trim().length > 0
}

export function normalizeNodeImageWidth(width?: number): number {
    if (typeof width !== 'number' || !Number.isFinite(width)) return NODE_IMAGE_WIDTH_DEFAULT
    return Math.max(IMAGE_MIN_WIDTH, Math.min(IMAGE_MAX_WIDTH, Math.round(width)))
}

export function normalizeNodeImageAspectRatio(aspectRatio?: number): number {
    if (typeof aspectRatio !== 'number' || !Number.isFinite(aspectRatio)) {
        return IMAGE_LAYOUT_HEIGHT_RATIO_FALLBACK
    }
    return clamp(aspectRatio, IMAGE_LAYOUT_HEIGHT_RATIO_MIN, IMAGE_LAYOUT_HEIGHT_RATIO_MAX)
}

export function estimateNodeImageHeight(width: number, aspectRatio?: number): number {
    const ratio = normalizeNodeImageAspectRatio(aspectRatio)
    return Math.max(1, Math.round(width * ratio))
}

const MAX_FORMULA_NODE_WIDTH = 900

/** KaTeX 里常见的命令 → 单个可见字符（用于估算排版宽度） */
const LATEX_SYMBOLS: Record<string, string> = {
    int: '∫', iint: '∬', iiint: '∭', oint: '∮', sum: '∑', prod: '∏',
    infty: '∞', partial: '∂', nabla: '∇', forall: '∀', exists: '∃',
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
    zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
    lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
    tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
    Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    times: '×', cdot: '·', pm: '±', mp: '∓', div: '÷', ast: '∗',
    leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈',
    equiv: '≡', sim: '∼', simeq: '≃', propto: '∝',
    to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐',
    leftrightarrow: '↔', implies: '⟹', iff: '⟺', mapsto: '↦',
    in: '∈', notin: '∉', subset: '⊂', supset: '⊃', subseteq: '⊆', supseteq: '⊇',
    cup: '∪', cap: '∩', setminus: '∖', emptyset: '∅', varnothing: '∅',
    cdots: '⋯', ldots: '…', dots: '…', vdots: '⋮', ddots: '⋱',
}

/** 公式源码 → 可见字符的近似文本（只用于估算宽高，不参与渲染） */
function latexToPlainText(formula: string): string {
    let text = formula
    text = text.replace(/\\(?:begin|end)\{[^}]*\}/g, ' ')
    text = text.replace(/\\(?:d|t)?frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2')
    text = text.replace(/\\sqrt(?:\[[^\]]*\])?\{([^{}]*)\}/g, '√$1')
    for (const cmd of ['text', 'mathrm', 'mathbf', 'mathit', 'mathsf', 'mathtt', 'operatorname']) {
        text = text.replace(new RegExp(`\\\\${cmd}\\{([^{}]*)\\}`, 'g'), '$1')
    }
    text = text.replace(/\\(?:left|right|big|Big|bigg|Bigg)(?![A-Za-z])/g, ' ')
    text = text.replace(/\\(?:quad|qquad)(?![A-Za-z])/g, ' ')
    text = text.replace(/\\[,;! ]/g, ' ')
    text = text.replace(/\\([A-Za-z]+)/g, (_, name: string) => LATEX_SYMBOLS[name] ?? 'x')
    text = text.replace(/\\\\/g, ' ')
    text = text.replace(/\\([{}%$&#_])/g, '$1')
    text = text.replace(/[{}$&_^]/g, '')
    text = text.replace(/[ \t\f\v]+/g, ' ').replace(/\n+/g, ' ')
    return text.trim()
}

function plainTextWidth(text: string, fontSize: number): number {
    let width = 0
    for (const char of text) {
        width += TEXT_WIDTH_PATTERN.test(char) ? 14 : 7
    }
    return width * (fontSize / 14)
}

const FORMULA_ENV_RE = /\\begin\{(aligned|align\*?|alignat\*?|alignedat|gather\*?|gathered|split|cases|dcases|rcases|matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|array)\}([\s\S]*?)\\end\{\1\}/g

interface FormulaEnvironment {
    name: string
    body: string
}

function formulaEnvironmentParts(formula: string): { outside: string; environments: FormulaEnvironment[] } {
    const environments: FormulaEnvironment[] = []
    let outside = formula
    for (const match of formula.matchAll(FORMULA_ENV_RE)) {
        environments.push({ name: match[1] ?? '', body: match[2] ?? '' })
        outside = outside.replace(match[0], ' ')
    }
    return { outside, environments }
}

/** 公式行数：环境内按 \\ 分行，环境外有内容则算一行 */
function formulaRowCount(formula: string): number {
    const { outside, environments } = formulaEnvironmentParts(formula)
    let rows = 0
    for (const env of environments) {
        rows += (env.body.match(/\\\\/g)?.length ?? 0) + 1
    }
    const outsidePlain = latexToPlainText(outside)
    if (outsidePlain) {
        rows += (outside.match(/\\\\/g)?.length ?? 0) + 1
    }
    return Math.max(1, rows)
}

const MATRIX_ENV = /^(?:p|b|B|v|V)?matrix$|^array$/

function environmentWidth(env: FormulaEnvironment, fontSize: number): number {
    let widestRow = 0
    let columns = 1
    for (const row of env.body.split(/\\\\/g)) {
        widestRow = Math.max(widestRow, plainTextWidth(latexToPlainText(row), fontSize))
        columns = Math.max(columns, row.split('&').length)
    }
    if (MATRIX_ENV.test(env.name)) {
        // 矩阵的列间距和左右括号不体现在字符数里
        return widestRow + columns * fontSize * 0.7 + fontSize * 0.8
    }
    if (env.name === 'cases' || env.name === 'dcases' || env.name === 'rcases') {
        return widestRow + fontSize * 0.6
    }
    return widestRow
}

/** 公式宽度：环境取最宽一行；环境外的同行内容叠加，再加安全余量 */
function formulaWidth(formula: string, fontSize: number): number {
    const { outside, environments } = formulaEnvironmentParts(formula)
    const outsideWidth = plainTextWidth(latexToPlainText(outside), fontSize)
    let envWidth = 0
    for (const env of environments) {
        envWidth = Math.max(envWidth, environmentWidth(env, fontSize))
    }
    const combined = outsideWidth > 0 && envWidth > 0
        ? outsideWidth + envWidth
        : Math.max(outsideWidth, envWidth)
    return combined * 1.12 + fontSize * 0.8
}

function formulaHeight(formula: string, fontSize: number, display: boolean): number {
    const rows = display ? formulaRowCount(formula) : 1
    let height = rows * fontSize * LINE_HEIGHT_RATIO
    if (display) height += fontSize * 0.45
    if (/\\(?:int|iint|iiint|sum|prod|lim)(?![A-Za-z])/.test(formula)) {
        height += fontSize * 1.1
    } else if (/\\(?:frac|dfrac|tfrac|sqrt|binom|over|underbrace)(?![A-Za-z])/.test(formula)) {
        height += fontSize * 0.5
    }
    // 嵌套环境（如 align 里再套 aligned）会额外增加行距和分组高度
    if ((formula.match(/\\begin\{/g)?.length ?? 0) >= 2) {
        height += fontSize * 1.4
    }
    // 大型运算符（大并/大交等）会撑高所在行
    if (/\\(?:bigcup|bigcap|bigvee|bigwedge|biguplus|coprod)(?![A-Za-z])/.test(formula)) {
        height += fontSize * 0.6
    }
    return height
}

interface LatexLayoutMetrics {
    displayWidth: number
    displayHeight: number
    displayCount: number
    inlineMaxWidth: number
    inlineMaxHeight: number
}

/** 分析一段节点文本里的块级/行内公式尺寸 */
function analyzeLatex(text: string, fontSize: number): LatexLayoutMetrics {
    const metrics: LatexLayoutMetrics = {
        displayWidth: 0,
        displayHeight: 0,
        displayCount: 0,
        inlineMaxWidth: 0,
        inlineMaxHeight: 0,
    }
    if (!text || !text.includes('$')) return metrics

    for (const match of text.matchAll(/\$\$([\s\S]+?)\$\$/g)) {
        const formula = match[1] ?? ''
        metrics.displayWidth = Math.max(metrics.displayWidth, formulaWidth(formula, fontSize))
        metrics.displayHeight += formulaHeight(formula, fontSize, true)
        metrics.displayCount += 1
    }
    // 块级公式先移除，否则 $$...$$ 中间那段会被行内公式正则再次匹配
    const remaining = text.replace(/\$\$[\s\S]+?\$\$/g, ' ')
    for (const match of remaining.matchAll(/\$([^$\n]+?)\$/g)) {
        const formula = match[1] ?? ''
        metrics.inlineMaxWidth = Math.max(metrics.inlineMaxWidth, formulaWidth(formula, fontSize))
        metrics.inlineMaxHeight = Math.max(metrics.inlineMaxHeight, formulaHeight(formula, fontSize, false))
    }
    return metrics
}


function stripMarkdownForMeasure(text: string): string {
    if (!text) return ''

    // 块级公式单独计算宽高；这里移除源码，避免把 \begin{aligned} 等
    // LaTeX 命令行当成普通文本行数/字符数，导致节点过高。
    let measured = text
        .replace(/^[ \t]*\$\$[\s\S]*?\$\$[ \t]*$/gm, '')
        .replace(/\$\$[\s\S]+?\$\$/g, ' ')
        .replace(/\$([^$\n]+?)\$/g, (_, formula: string) => ` ${latexToPlainText(formula)} `)

    return measured
        .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/^\s*[-+*]\s+/gm, '')
        .replace(/^\s*\d+\.\s+/gm, '')
        // 成对强调标记不占可见宽度；落单的 * 是字面量（如 C*代数），要计入
        .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
        .replace(/\*(?=\S)([^*\n]*?\S)\*/g, '$1')
        .replace(/~~(?=\S)([^~\n]*?\S)~~/g, '$1')
        .replace(/`([^`\n]+)`/g, '$1')
        .replace(/[`~>#_]/g, '')
        .replace(/[ \t\f\v]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}

function estimateWrappedLineCount(text: string, contentWidth: number, fontScale: number): number {
    if (!text.trim()) return 0

    const lines = text.split('\n')
    let total = 0
    for (const line of lines) {
        const lineText = line.trim()
        if (!lineText) {
            total += 1
            continue
        }
        const lineWidth = estimateTextWidth(lineText) * fontScale
        total += Math.max(1, Math.ceil(lineWidth / contentWidth))
    }
    return Math.max(1, total)
}

/** 估算文本是否超出单行宽度（需走可换行的富文本渲染分支） */
export function willTextWrap(text: string): boolean {
    const longestLine = (text || '').split('\n').reduce((a, b) => (estimateTextWidth(b) > estimateTextWidth(a) ? b : a), '')
    return estimateTextWidth(longestLine) > MAX_TEXT_NODE_WIDTH - 28
}

/**
 * 估算文本中 LaTeX 公式的渲染高度（px）。
 * 块级公式按环境/行数估算；行内公式只影响所在行高度。
 */
export function estimateLatexHeight(text: string, fontSize = 14): number {
    const metrics = analyzeLatex(text, fontSize)
    return Math.max(metrics.displayHeight, metrics.inlineMaxHeight)
}

export function hasMarkdownImage(text: string): boolean {
    return /!\[[^\]]*\]\(([^)]+)\)/.test(text)
}

export function calculateNodeSize(node: MindMapNode): { width: number; height: number } {
    if (hasQueryPanel(node)) return {width: 500, height: node.data?.query?.view === 'graph' ? 342 : 256}
    if (entityRender(node)?.kind === 'source') {
        const lines = node.text.split(/\r\n?|\n/)
        const width = lines.reduce((w,line) => Math.max(w, estimateTextWidth(line)), 0)
        return {width: clamp(width + 28, 80, 620), height: clamp(lines.length * 19 + 16, 36, 480)}
    }
    // 表格/代码块节点：几何由 specialNodes 统一计算（布局锚点与渲染同源）
    if (node.data?.table || node.data?.tableView?.cell) {
        const geo = getTableGeometry(node)
        if (geo) return { width: geo.width, height: geo.height }
    }
    if (node.data?.code) {
        return getCodeGeometry(node)
    }
    if (isMathNode(node)) {
        return getMathGeometry(node)
    }
    if (node.data?.graphView) {
        return getGraphGeometry(node)
    }
    // 代码仓/文献仓视图节点：几何由物化缓存推出（specialNodes 统一计算）
    if (node.data?.codeView) {
        return getCodeViewGeometry(node)
    }
    if (node.data?.excerptView) {
        return getExcerptGeometry(node)
    }
    // 边类型枢纽节点（edge-type / Sorry）：紧凑胶囊尺寸，视觉上轻量不抢内容块焦点
    if (isEdgeTypeNode(node)) {
        const label = (node.text || 'Sorry').trim() || 'Sorry'
        const textWidth = estimateTextWidth(label) * (11 / 14)
        const width = Math.max(48, Math.min(180, Math.ceil(textWidth + 20)))
        return { width, height: 24 }
    }

    const { fontSize, fontScale } = getFontMetrics(node)
    const { paddingX, paddingY, imageTextGap } = getNodeContentSpacing(fontSize)
    const totalPaddingX = paddingX * 2
    const totalPaddingY = paddingY * 2
    const iconWidth = node.data?.icon ? 24 : 0
    const markdownImageCount = getMarkdownImageCount(node.text)
    const hasDataImage = hasNodeDataImage(node)
    const imageCount = markdownImageCount + (hasDataImage ? 1 : 0)
    // Measure the rendered paragraph, including surrounding text and line breaks, once.
    if (!imageCount && !node.data?.pointerRef && hasLatex(node.text)) {
        const px = node.style?.fontSize || 13
        const measured = measureFormula(node.text, {
            kind: 'markdown', fontSize: px, lineHeight: px * LINE_HEIGHT_RATIO,
            output: canvasMathOutput, bold: node.style?.fontWeight === 'bold',
            textWidth: MAX_TEXT_NODE_WIDTH - totalPaddingX - iconWidth,
            maxWidth: MAX_FORMULA_NODE_WIDTH - totalPaddingX - iconWidth,
            render: () => renderMarkdown(node.text, { mathOutput: canvasMathOutput }),
        })
        if (measured) return {
            width: Math.max(MIN_NODE_WIDTH, Math.min(MAX_FORMULA_NODE_WIDTH, Math.ceil(measured.width) + totalPaddingX + iconWidth)),
            height: Math.max(MIN_NODE_HEIGHT, Math.ceil(measured.height) + totalPaddingY),
        }
    }
    const measuredText = stripMarkdownForMeasure(node.text)
    const textWidth = estimateTextWidth(measuredText) * fontScale
    const latex = analyzeLatex(node.text, fontSize)
    const formulaWidth = Math.max(latex.displayWidth, latex.inlineMaxWidth)
    const hasWideFormula = formulaWidth > MAX_TEXT_NODE_WIDTH - totalPaddingX

    // Keep text layout stable: image width control should not change node text wrapping width.
    const preferredDataImageWidth = hasDataImage ? IMAGE_BASE_WIDTH : 0
    const preferredImageContentWidth = Math.max(
        markdownImageCount > 0 ? IMAGE_BASE_WIDTH : 0,
        preferredDataImageWidth
    )
    const maxWidth = hasWideFormula
        ? MAX_FORMULA_NODE_WIDTH
        : imageCount > 0 ? MAX_IMAGE_NODE_WIDTH : MAX_TEXT_NODE_WIDTH
    const imagePreferredWidth = imageCount > 0 ? preferredImageContentWidth + totalPaddingX + iconWidth : 0
    const formulaPreferredWidth = formulaWidth + totalPaddingX + iconWidth
    const baseWidth = Math.max(
        textWidth + totalPaddingX + iconWidth,
        formulaPreferredWidth,
        imagePreferredWidth
    )
    const width = Math.max(
        imageCount > 0 ? IMAGE_MIN_NODE_WIDTH : MIN_NODE_WIDTH,
        Math.min(maxWidth, baseWidth)
    )

    const contentWidth = Math.max(1, width - totalPaddingX - iconWidth)
    const lineCount = estimateWrappedLineCount(measuredText, contentWidth, fontScale)
    const lineHeight = fontSize * LINE_HEIGHT_RATIO
    const textHeight = lineCount > 0 ? lineHeight * lineCount : 0

    const imageHeights: number[] = []
    if (markdownImageCount > 0) {
        const markdownImageWidth = Math.max(IMAGE_MIN_WIDTH, Math.min(contentWidth, IMAGE_BASE_WIDTH))
        const markdownImageHeight = estimateNodeImageHeight(markdownImageWidth)
        for (let i = 0; i < markdownImageCount; i++) {
            imageHeights.push(markdownImageHeight)
        }
    }
    if (hasDataImage) {
        const chosenImageWidth = normalizeNodeImageWidth(node.data?.imageWidth)
        const dataImageWidth = Math.max(IMAGE_MIN_WIDTH, Math.min(contentWidth, chosenImageWidth))
        imageHeights.push(estimateNodeImageHeight(dataImageWidth, node.data?.imageAspectRatio))
    }
    const imageHeight = imageHeights.length > 0
        ? imageHeights.reduce((total, h) => total + h, 0) + Math.max(0, imageHeights.length - 1) * IMAGE_VERTICAL_GAP
        : 0

    // 文本与块级公式是上下排列的：文本行高（含行内公式）加块级公式高度，
    // 不再把 LaTeX 源码本身当成文本行来撑高节点。
    const formulaGap = latex.displayHeight > 0 && textHeight > 0 ? fontSize * 0.5 : 0
    const contentHeight = Math.max(textHeight, latex.inlineMaxHeight) + latex.displayHeight + formulaGap
    const gapBetweenTextAndImage = contentHeight > 0 && imageHeight > 0 ? imageTextGap : 0
    const height = Math.max(
        MIN_NODE_HEIGHT,
        Math.ceil(contentHeight + imageHeight + gapBetweenTextAndImage + totalPaddingY)
    )

    const pointerRef = node.data?.pointerRef
    if (pointerRef) {
        const minSize = POINTER_REF_PROJECTION_MIN_SIZES[pointerRef.projection] ?? POINTER_REF_PROJECTION_MIN_SIZES.card
        return {
            width: Math.max(width, minSize.width),
            height: Math.max(height, minSize.height),
        }
    }

    return { width, height }
}
