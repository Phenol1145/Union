import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { tableRendererDefines } from '../scripts/tableRenderer.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

let tempDir
let cellMath
let editorHtml

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistorage-cellmath-'))
  await build({
    define: await tableRendererDefines(),
    entryPoints: [
      path.join(root, '..', 'src', 'utils', 'tableCell.ts'),
      path.join(root, 'src', 'datasets', 'editorHtml.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    entryNames: '[name]',
    outdir: tempDir,
    logLevel: 'silent',
  })
  cellMath = require(path.join(tempDir, 'tableCell.js'))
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
  it('renders text with multiple formulas and accepts bare display expressions', () => {
    const rendered = cellMath.renderCellMathHtml('Energy $E=mc^2$ and $$\\frac{a}{b}$$')
    assert.match(rendered, /Energy <span class="katex"/)
    assert.match(rendered, /katex-display/)
    assert.match(rendered, /mfrac/)
    const source = String.raw`\sqrt{x_1}+\alpha`
    const bare = cellMath.renderCellFormula(source)
    for (const enclosed of ['$' + source + '$', '$$' + source + '$$', '\\[' + source + '\\]']) {
      assert.equal(cellMath.renderCellFormula(enclosed), bare)
    }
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
    assert.match(mixedEscaped, /katex/)
  })
})

describe('buildEditorHtml table navigation & math integration', () => {
  it('embeds cell-math-display, strict nonce CSP, zero inline on*, and zero emojis', () => {
    const nonce = 'test-nonce-table-nav-math'
    const html = editorHtml.buildEditorHtml('table', 'tables', 'TableDB', nonce)
    const markupOnly = html.replace(/<script[\s\S]*?<\/script>/g, '')

    assert.ok(html.includes(`default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'`))
    assert.ok(!html.includes('unsafe-eval'))
    assert.ok(!/\son[a-z]+\s*=/i.test(markupOnly))
    assert.ok(html.includes('cell-math-display'))
    assert.match(html, /font-src data:/)
    assert.match(html, /data:font\/woff2;base64,/)
    const graph = editorHtml.buildEditorHtml('graph', 'graphs', 'GraphDB', nonce)
    assert.doesNotMatch(graph, /data:font\/woff2|font-src data:/)
    const scriptMatch = new RegExp(`<script nonce="${nonce}">\\s*([\\s\\S]*?)\\s*<\\/script>`).exec(html)
    assert.ok(scriptMatch && scriptMatch[1], 'inline script should exist')
    const scriptSrc = scriptMatch[1]
    assert.doesNotThrow(() => new vm.Script(scriptSrc, { filename: 'editor-inline.js' }))

    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u
    assert.equal(emojiRe.test(html), false, 'HTML output must contain zero colored Unicode emojis')
  })
})
