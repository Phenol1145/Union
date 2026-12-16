import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { MindMapNode } from '@/types'
import { createMindMapDocument, createMindMapNode, serializeUmDsl, parseUmDsl } from '@uni/unimap-engine'
import {
    isMathNode,
    isTableNode,
    isCodeNode,
    hasAutoLayoutOnly,
    defaultMathData,
    defaultMathText,
    defaultTableData,
    defaultCodeData,
    defaultCodeText,
    getMathGeometry,
    MATH_MIN_WIDTH,
    MATH_MAX_WIDTH,
    MATH_MIN_HEIGHT,
    MATH_MAX_HEIGHT,
} from '@/utils/specialNodes'
import { extractMathFormula, renderDisplayMath } from '@/utils/latex'
import { calculateNodeSize } from '@/utils/nodeContentMetrics'
import { resolveNodeEditorKeyAction } from '@/services/editSession'
import { KEYMAP_ACTIONS, buildMatcher, matchSequence } from '@/services/keymap'

function makeNode(overrides: Partial<MindMapNode> = {}): MindMapNode {
    return {
        id: 'n1',
        text: '',
        children: [],
        isExpanded: true,
        ...overrides,
    }
}

describe('Dedicated Math Node & Special Nodes', () => {
    it('identifies math, table, and code nodes accurately', () => {
        const mathNode = makeNode({ text: defaultMathText(), data: { math: defaultMathData() } })
        const tableNode = makeNode({ text: '表格', data: { table: defaultTableData() } })
        const codeNode = makeNode({ text: defaultCodeText(), data: { code: defaultCodeData('python') } })
        const plainNode = makeNode({ text: '普通文本含行内公式 $E=mc^2$' })

        expect(isMathNode(mathNode)).toBe(true)
        expect(isTableNode(mathNode)).toBe(false)
        expect(isCodeNode(mathNode)).toBe(false)
        expect(hasAutoLayoutOnly(mathNode)).toBe(true)

        expect(isTableNode(tableNode)).toBe(true)
        expect(isMathNode(tableNode)).toBe(false)
        expect(isCodeNode(tableNode)).toBe(false)

        expect(isCodeNode(codeNode)).toBe(true)
        expect(isMathNode(codeNode)).toBe(false)
        expect(isTableNode(codeNode)).toBe(false)

        expect(isMathNode(plainNode)).toBe(false)
        expect(isTableNode(plainNode)).toBe(false)
        expect(isCodeNode(plainNode)).toBe(false)
    })

    it('extractMathFormula handles raw LaTeX, $$...$$, and \\[...\\]', () => {
        expect(extractMathFormula('  E = mc^2  ')).toBe('E = mc^2')
        expect(extractMathFormula('$$\n\\begin{aligned}\n  a &= b \\\\\n  c &= d\n\\end{aligned}\n$$')).toBe(
            '\\begin{aligned}\n  a &= b \\\\\n  c &= d\n\\end{aligned}',
        )
        expect(extractMathFormula('\\[ \\int_0^1 x^2 dx = \\frac{1}{3} \\]')).toBe(
            '\\int_0^1 x^2 dx = \\frac{1}{3}',
        )
        expect(extractMathFormula('   ')).toBe('')
    })

    it('renderDisplayMath renders KaTeX display HTML and MathML cleanly', () => {
        const html = renderDisplayMath('$$\\frac{a}{b} = c$$', { output: 'html' })
        expect(html).toContain('class="math-node-katex"')
        expect(html).toContain('katex-display')

        const mathml = renderDisplayMath('\\[E = mc^2\\]', { output: 'mathml' })
        expect(mathml).toContain('class="math-node-katex"')
        expect(mathml).toContain('katex-mathml-node')
        expect(mathml).toContain('<math')

        const empty = renderDisplayMath('   ')
        expect(empty).toContain('math-node-empty')
    })

    it('getMathGeometry scales from single-line to multi-line aligned formulas and matches calculateNodeSize', () => {
        const single = makeNode({
            text: 'E = mc^2',
            data: { math: defaultMathData() },
        })
        const aligned = makeNode({
            text: '\\begin{aligned}\n  \\mathcal{L}(\\theta) &= \\sum_{i=1}^{N} \\frac{1}{2} (y_i - f_\\theta(x_i))^2 \\\\\n  \\nabla_\\theta \\mathcal{L} &= -\\sum_{i=1}^{N} (y_i - f_\\theta(x_i)) \\nabla_\\theta f_\\theta(x_i) \\\\\n  \\theta_{t+1} &= \\theta_t - \\eta \\nabla_\\theta \\mathcal{L}\n\\end{aligned}',
            data: { math: defaultMathData() },
        })

        const singleGeo = getMathGeometry(single)
        const alignedGeo = getMathGeometry(aligned)

        expect(singleGeo.width).toBeGreaterThanOrEqual(MATH_MIN_WIDTH)
        expect(singleGeo.width).toBeLessThanOrEqual(MATH_MAX_WIDTH)
        expect(singleGeo.height).toBeGreaterThanOrEqual(MATH_MIN_HEIGHT)
        expect(singleGeo.height).toBeLessThanOrEqual(MATH_MAX_HEIGHT)

        expect(alignedGeo.height).toBeGreaterThan(singleGeo.height)
        expect(alignedGeo.width).toBeGreaterThan(singleGeo.width)
        expect(alignedGeo.width).toBeLessThanOrEqual(MATH_MAX_WIDTH)
        expect(alignedGeo.height).toBeLessThanOrEqual(MATH_MAX_HEIGHT)

        // Layout and rendering share exact geometry via calculateNodeSize
        expect(calculateNodeSize(single)).toEqual(singleGeo)
        expect(calculateNodeSize(aligned)).toEqual(alignedGeo)
    })

    it('preserves node.data.math = { display: true } via ::math(display) across .um DSL serialize/parse round-trip', () => {
        const multilineLatex = '\\begin{aligned}\n  E &= mc^2 \\\\\n  p &= \\gamma mv\n\\end{aligned}'
        const mathChild = createMindMapNode({
            id: 'math_1',
            text: multilineLatex,
            data: { math: defaultMathData() },
        })
        const inlineMathChild = createMindMapNode({
            id: 'math_inline',
            text: 'a^2 + b^2 = c^2',
            data: { math: { display: false } },
        })
        const root = createMindMapNode({
            id: 'root_1',
            text: '数学推导',
            children: [mathChild, inlineMathChild],
        })
        const doc = createMindMapDocument({ id: 'doc_math', name: '数学推导', root })
        const dsl = serializeUmDsl(doc)

        expect(dsl).toContain('::math(display)')
        expect(dsl).toContain('::math(inline)')
        expect(dsl).not.toContain('::data({"math"')

        const parsed = parseUmDsl(dsl, 'test.um')
        const parsedRoot = (parsed.document as typeof doc).root
        const parsedMath = parsedRoot.children[0]
        const parsedInline = parsedRoot.children[1]

        expect(parsedMath.id).toBe('math_1')
        expect(parsedMath.text).toBe(multilineLatex)
        expect(parsedMath.data?.math).toEqual({ display: true })
        expect(isMathNode(parsedMath)).toBe(true)

        expect(parsedInline.id).toBe('math_inline')
        expect(parsedInline.text).toBe('a^2 + b^2 = c^2')
        expect(parsedInline.data?.math).toEqual({ display: false })
        expect(isMathNode(parsedInline)).toBe(true)
    })

    it('keeps backward compatibility for ::math() and legacy string ::math(formula)', () => {
        const dsl = [
            'mindmap',
            '  root((数学))',
            '    ["E = mc^2"]::id(m_empty)::math()',
            '    ["Legacy"]::id(m_legacy)::math(E%20%3D%20mc%5E2)',
        ].join('\n')
        const parsed = parseUmDsl(dsl, 'legacy.um')
        const children = (parsed.document as { root: MindMapNode }).root.children

        expect(children[0].data?.math).toEqual({ display: true })
        expect(isMathNode(children[0])).toBe(true)
        expect(children[1].data?.math).toBe('E = mc^2')
        expect(isMathNode(children[1])).toBe(true)
    })

    it('resolves math editor keybindings cleanly (Enter newline, Cmd/Ctrl+Enter submit, Esc cancel)', () => {
        expect(resolveNodeEditorKeyAction('math', { key: 'Enter' })).toBe('newline')
        expect(resolveNodeEditorKeyAction('math', { key: 'Enter', shiftKey: true })).toBe('newline')
        expect(resolveNodeEditorKeyAction('math', { key: 'Enter', metaKey: true })).toBe('submit')
        expect(resolveNodeEditorKeyAction('math', { key: 'Enter', ctrlKey: true })).toBe('submit')
        expect(resolveNodeEditorKeyAction('math', { key: 'Escape' })).toBe('cancel')
    })

    it('registers f + Enter and f + Tab shortcuts for Math Nodes with zero layout conflicts', () => {
        const matcher = buildMatcher('layout')
        expect(matchSequence(matcher, ['f'])).toEqual({ pending: true })
        expect(matchSequence(matcher, ['f', 'Enter'])).toEqual({ actionId: 'layout:math-sibling' })
        expect(matchSequence(matcher, ['f', 'Tab'])).toEqual({ actionId: 'layout:math-child' })

        // Verify no duplicate or prefix-colliding sequences in layout mode
        const layoutSequences: Array<{ actionId: string; seq: string[] }> = []
        for (const action of KEYMAP_ACTIONS) {
            if (action.mode !== 'layout') continue
            layoutSequences.push({ actionId: action.id, seq: action.defaultSequence })
            for (const alias of action.aliases ?? []) {
                layoutSequences.push({ actionId: action.id, seq: alias })
            }
        }
        for (let i = 0; i < layoutSequences.length; i++) {
            for (let j = i + 1; j < layoutSequences.length; j++) {
                const a = layoutSequences[i]
                const b = layoutSequences[j]
                if (a.actionId === b.actionId) continue
                const minLen = Math.min(a.seq.length, b.seq.length)
                const samePrefix = a.seq.slice(0, minLen).join(' ') === b.seq.slice(0, minLen).join(' ')
                expect(samePrefix, `Conflict between ${a.actionId} (${a.seq.join(' ')}) and ${b.actionId} (${b.seq.join(' ')})`).toBe(false)
            }
        }

        // Verify MindMapCanvas.vue handles both layout:math-sibling and layout:math-child
        const canvasSource = fs.readFileSync(
            path.resolve(__dirname, '../src/components/editor/MindMapCanvas.vue'),
            'utf8',
        )
        expect(canvasSource).toContain("case 'layout:math-sibling':")
        expect(canvasSource).toContain("insertSpecialNode('math', 'sibling')")
        expect(canvasSource).toContain("case 'layout:math-child':")
        expect(canvasSource).toContain("insertSpecialNode('math', 'child')")
    })
})
