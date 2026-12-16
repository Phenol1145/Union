import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

let tempDir
let cellMath
let editorHtml

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistorage-cellmath-'))
  await build({
    entryPoints: [
      path.join(root, 'src', 'datasets', 'cellMath.ts'),
      path.join(root, 'src', 'datasets', 'editorHtml.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir: tempDir,
    logLevel: 'silent',
  })
  cellMath = require(path.join(tempDir, 'cellMath.js'))
  editorHtml = require(path.join(tempDir, 'editorHtml.js'))
})

after(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('hasCellMath', () => {
  it('detects inline $...$ and display $$...$$ math spans', () => {
    assert.equal(cellMath.hasCellMath('$x^2$'), true)
    assert.equal(cellMath.hasCellMath('$$\\frac{a}{b}$$'), true)
    assert.equal(cellMath.hasCellMath('Energy $E = mc^2$ in J'), true)
  })

  it('returns false for escaped dollars, currency, and plain text', () => {
    assert.equal(cellMath.hasCellMath('\\$100'), false)
    assert.equal(cellMath.hasCellMath('Price is \\$50 and \\$60'), false)
    assert.equal(cellMath.hasCellMath('$5 and $10'), false)
    assert.equal(cellMath.hasCellMath('plain text without math'), false)
    assert.equal(cellMath.hasCellMath(''), false)
  })
})

describe('renderCellMathHtml', () => {
  it('renders superscripts, fractions, Greek letters, operators, and roots', () => {
    const emc2 = cellMath.renderCellMathHtml('$E = mc^2$')
    assert.ok(emc2.includes('cm-math'))
    assert.ok(emc2.includes('<sup>2</sup>'))

    const frac = cellMath.renderCellMathHtml('$\\frac{a+b}{c}$')
    assert.ok(frac.includes('cm-frac'))
    assert.ok(frac.includes('<span class="cm-num">a+b</span>'))
    assert.ok(frac.includes('<span class="cm-den">c</span>'))

    const greek = cellMath.renderCellMathHtml('$\\alpha + \\beta \\le \\infty$')
    assert.ok(greek.includes('\u03B1'))
    assert.ok(greek.includes('\u03B2'))
    assert.ok(greek.includes('\u2264'))
    assert.ok(greek.includes('\u221E'))

    const rootHtml = cellMath.renderCellMathHtml('$\\sqrt{x_1}$')
    assert.ok(rootHtml.includes('cm-sqrt'))
    assert.ok(rootHtml.includes('<sub>1</sub>'))

    const styled = cellMath.renderCellMathHtml('$\\mathbf{x} + \\hat{y} + \\bar{z} + \\text{ok}$')
    assert.ok(styled.includes('cm-bf'))
    assert.ok(styled.includes('cm-accent'))
    assert.ok(styled.includes('cm-bar'))
    assert.ok(styled.includes('cm-text'))
  })

  it('strictly escapes XSS payloads in both text and math tokens', () => {
    const rawPayload = '<img onerror=alert(1)>'
    const plainEscaped = cellMath.renderCellMathHtml(rawPayload)
    assert.ok(!plainEscaped.includes('<img'))
    assert.ok(plainEscaped.includes('&lt;img onerror=alert(1)&gt;'))

    const mixedEscaped = cellMath.renderCellMathHtml('<img onerror=alert(1)> $x + \\text{<script>evil()</script>}$')
    assert.ok(!mixedEscaped.includes('<img'))
    assert.ok(!mixedEscaped.includes('<script>'))
    assert.ok(mixedEscaped.includes('&lt;img onerror=alert(1)&gt;'))
    assert.ok(mixedEscaped.includes('&lt;script&gt;evil()&lt;/script&gt;'))
  })

  it('inline webview script matches TypeScript renderer output', () => {
    const sandbox = {}
    vm.createContext(sandbox)
    vm.runInContext(cellMath.CELL_MATH_INLINE_JS, sandbox)
    const samples = [
      '$E = mc^2$',
      '$$\\frac{a+b}{c}$$',
      '$\\alpha + \\beta \\le \\infty$',
      '$\\sqrt{x_1}$',
      '\\$100',
      '<img onerror=alert(1)> $x^2$',
    ]
    for (const sample of samples) {
      assert.equal(sandbox.hasCellMath(sample), cellMath.hasCellMath(sample))
      assert.equal(sandbox.renderCellMathHtml(sample), cellMath.renderCellMathHtml(sample))
    }
  })
})

describe('buildEditorHtml table navigation & math integration', () => {
  it('embeds cell-math-display, Tab/Enter cell stepping, strict nonce CSP, zero inline on*, and zero emojis', () => {
    const nonce = 'test-nonce-table-nav-math'
    const html = editorHtml.buildEditorHtml('table', 'tables', 'TableDB', nonce)
    const markupOnly = html.replace(/<script[\s\S]*?<\/script>/g, '')

    assert.ok(html.includes(`default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'`))
    assert.ok(!html.includes('unsafe-eval'))
    assert.ok(!/\son[a-z]+\s*=/i.test(markupOnly))
    assert.ok(html.includes('cell-math-display'))
    assert.ok(html.includes('syncCellMathDisplay'))
    assert.ok(html.includes('function stepCell('))
    assert.ok(html.includes('Tab/Shift+Tab 左右切格'))
    assert.ok(html.includes('Enter/Shift+Enter 上下切格'))
    assert.ok(html.includes('编辑态：Enter 提交退回浏览 · Esc 放弃'))

    const scriptMatch = new RegExp(`<script nonce="${nonce}">\\s*([\\s\\S]*?)\\s*<\\/script>`).exec(html)
    assert.ok(scriptMatch && scriptMatch[1], 'inline script should exist')
    const scriptSrc = scriptMatch[1]
    assert.doesNotThrow(() => new vm.Script(scriptSrc, { filename: 'editor-inline.js' }))

    // Edit mode Enter commits and exits back to Browse mode on the SAME cell (no stepCell)
    const editEnterBlock = /if \(editingCell\)\s*\{[\s\S]*?if \(enterKey && !e\.altKey && !e\.ctrlKey && !e\.metaKey\)\s*\{([\s\S]*?)return;\s*\}/.exec(scriptSrc)
    assert.ok(editEnterBlock && editEnterBlock[1], 'capture keydown should handle edit-mode Enter')
    assert.ok(editEnterBlock[1].includes('commitEdit(true);'))
    assert.ok(editEnterBlock[1].includes('focusCell(eRowId, eColId, false);'))
    assert.ok(editEnterBlock[1].includes('clearSelection();'))
    assert.ok(!editEnterBlock[1].includes('stepCell('), 'edit-mode Enter must stay on the same cell')

    // handleCellKeydown Edit mode Enter also exits to Browse mode on the SAME cell
    const cellEditEnterBlock = /if \(isEditing\(rowId, colId\)\)\s*\{[\s\S]*?if \(e\.key === 'Enter' && !e\.altKey && !e\.ctrlKey && !e\.metaKey\)\s*\{([\s\S]*?)\}/.exec(scriptSrc)
    assert.ok(cellEditEnterBlock && cellEditEnterBlock[1], 'handleCellKeydown should handle edit-mode Enter')
    assert.ok(cellEditEnterBlock[1].includes('commitEdit(true);'))
    assert.ok(cellEditEnterBlock[1].includes('focusCell(rowId, colId, false);'))
    assert.ok(!cellEditEnterBlock[1].includes('stepCell('), 'handleCellKeydown edit-mode Enter must not step rows')

    // Capture-phase keydown handles Browse mode Tab and Enter with preventDefault + stopPropagation + stepCell
    const browseCaptureBlock = /if \(kind === 'table' && !editingCell && !e\.ctrlKey && !e\.metaKey && \(enterKey \|\| tabKey\)\)\s*\{([\s\S]*?)\n  \}, true\);/.exec(scriptSrc)
    assert.ok(browseCaptureBlock && browseCaptureBlock[1], 'capture keydown should handle browse-mode Tab and Enter')
    assert.ok(browseCaptureBlock[1].includes('e.preventDefault();'))
    assert.ok(browseCaptureBlock[1].includes('e.stopPropagation();'))
    assert.ok(browseCaptureBlock[1].includes('stepCell(bCoords.r, bCoords.c, 0, e.shiftKey ? -1 : 1, { wrap: true, autoAppendRow: !e.shiftKey });'))
    assert.ok(browseCaptureBlock[1].includes('stepCell(bCoords.r, bCoords.c, e.shiftKey ? -1 : 1, 0, { autoAppendRow: !e.shiftKey });'))

    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u
    assert.equal(emojiRe.test(html), false, 'HTML output must contain zero colored Unicode emojis')
  })
})
