import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { tableRendererDefines } from '../scripts/tableRenderer.mjs'

const defines = await tableRendererDefines()
const script = JSON.parse(defines.__TABLE_RENDERER_JS__)
const css = JSON.parse(defines.__TABLE_RENDERER_CSS__)
// Same nonce script environment as the editor. Neither DOM nor runtime code generation is needed.
const { renderMathSpan, renderDisplayMath, renderCode, renderCellMathHtml, renderCellFormula } = vm.runInNewContext(
  script + '\nUniTableRenderer', {}, { contextCodeGeneration: { strings: false, wasm: false } },
)

test('bundles KaTeX fonts, highlight styles and both license notices inside the Webview', () => {
  assert.ok(!/[^\x00-\x7f]/.test(script), 'keep injected JavaScript ASCII-only')
  assert.ok(!/<\/script/i.test(script), 'renderer must not terminate the enclosing script element')
  assert.doesNotMatch(css, /<\/style|@import/i)
  assert.match(script, /Khan Academy/)
  assert.match(script, /Ivan Sagalaev/)
  assert.match(css, /\.hljs-keyword/)
  const urls = [...css.matchAll(/url\(([^)]+)\)/g)]
  assert.ok(urls.length > 0)
  for (const [, url] of urls) {
    assert.ok(url.startsWith('data:font/woff2;base64,d09GMg'), 'woff2 bytes must be inlined')
  }
})

test('renders matrices and aligned equations via the UniMap LaTeX renderer', () => {
  const matrix = renderCellFormula(String.raw`\begin{pmatrix}a & b \\ c & d\end{pmatrix}`)
  assert.match(matrix, /class="katex-display"/)
  assert.match(matrix, /class="mtable"/)
  assert.doesNotMatch(matrix, /katex-error/)
  const source = String.raw`f $x^2$ and $$\begin{aligned}a&=b\\c&=d\end{aligned}$$`
  const mixed = renderCellMathHtml(source)
  assert.equal(mixed.split('class="katex"').length - 1, 2)
  assert.match(mixed, /class="mtable"/)
  assert.doesNotMatch(mixed, /katex-error/)
})

test('malformed, untrusted and out-of-delimiter input is inert', () => {
  const malformed = renderDisplayMath(String.raw`\frac{<img>}`)
  assert.match(malformed, /katex-error/)
  assert.doesNotMatch(malformed, /<img/i)
  assert.doesNotMatch(renderMathSpan('<em>not a formula</em>'), /<em>/)
  assert.doesNotMatch(renderMathSpan(String.raw`$\href{https://example.invalid}{click}$`), /<a\b/)
  assert.doesNotMatch(renderDisplayMath(String.raw`\includegraphics{file:///image.png}`), /<img\b/)
})

test('highlights source as text, preserving newlines, escaping markup and accepting aliases', () => {
  const code = 'const value = "<img>";\nvalue'
  const js = renderCode(code, 'js')
  assert.match(js, /class="hljs-keyword">const/)
  assert.match(js, /\nvalue$/)
  assert.match(js, /&lt;img&gt;/)
  assert.doesNotMatch(js, /<img/)
  assert.equal(renderCode('<em>\n&', 'unknown'), '&lt;em&gt;\n&amp;')
})
