import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { tableRendererDefines } from '../scripts/tableRenderer.mjs'

const define = await tableRendererDefines()
define.__TABLE_RENDERER_JS__ = JSON.stringify(JSON.parse(define.__TABLE_RENDERER_JS__) +
  '\nif (window.metrics) UniTableRenderer = { ...UniTableRenderer, ...window.metrics };')
const { outputFiles } = await build({
  define,
  entryPoints: [fileURLToPath(new URL('../src/editorHtml.ts', import.meta.url))],
  bundle: true, format: 'cjs', write: false,
})
const module = { exports: {} }
vm.runInNewContext(outputFiles[0].text, { module })
const html = module.exports.buildEditorHtml('table', 'tables', 'TableDB', 'test')
const script = new vm.Script(/<script nonce="test">([\s\S]*?)<\/script>/.exec(html)[1])

function table(initialRows, metrics) {
  const messages = []
  class Element {
    children = []
    attrs = {}
    style = {}
    className = ''
    classList = {
      contains: name => this.className.split(' ').includes(name),
      add: name => { this.className += ' ' + name },
      remove: name => { this.className = this.className.split(' ').filter(c => c !== name).join(' ') },
    }
    constructor(tag) { this.tagName = tag.toUpperCase() }
    set textContent(_) { this.children = [] }
    appendChild(child) { this.children.push(child); child.parentElement = this }
    setAttribute(key, value) { this.attrs[key] = value }
    getAttribute(key) { return this.attrs[key] }
    addEventListener(type, fn) { this['on' + type] = fn }
    focus() { document.activeElement = this; this.onfocus?.() }
    select() {}
    scrollIntoView() {}
    matches(selector) {
      const cls = /\.([\w-]+)/.exec(selector)?.[1]
      return (!cls || this.classList.contains(cls)) &&
        [...selector.matchAll(/\[([\w-]+)="([^"]+)"\]/g)].every(([, key, value]) => this.attrs[key] === value)
    }
    querySelector(selector) {
      for (const child of this.children) {
        const hit = child.matches(selector) ? child : child.querySelector(selector)
        if (hit) return hit
      }
    }
  }
  const window = new Element('window')
  window.metrics = metrics
  const elements = Object.fromEntries([...html.matchAll(/<(\w+) id="(\w+)"/g)].map(([, tag, id]) => [id, new Element(tag)]))
  const document = { getElementById: id => elements[id], createElement: tag => new Element(tag), addEventListener() {} }
  script.runInNewContext({ window, document, acquireVsCodeApi: () => ({ postMessage: m => messages.push(structuredClone(m)) }) })
  window.onmessage({ data: { type: 'init', id: 'tab-1', autoSync: false, data: {
    columns: [{ id: 'a', name: 'One' }, { id: 'b', name: 'Two' }],
    rows: initialRows ?? [{ id: 'x', cells: { a: '1', b: '2' } }, { id: 'y', cells: { a: '3', b: '4' } }],
  } } })
  return {
    find: selector => elements.body.querySelector(selector),
    messages,
    get focused() { return document.activeElement },
    press(key, shiftKey) {
      const target = document.activeElement
      const event = {
        target, key, shiftKey, currentTarget: window,
        preventDefault() { this.defaultPrevented = true },
        stopPropagation() { this.stopped = true },
      }
      window.onkeydown(event)
      event.currentTarget = target
      if (!event.stopped) target.onkeydown(event)
      assert.ok(event.defaultPrevented, key)
    },
    save() {
      elements.saveBtn.onclick()
      return messages.find(m => m.type === 'save').data
    },
  }
}

test('font changes resize rendered formulas in place without editing the draft or measuring code', () => {
  // The VM has no layout engine. Supply browser measurements, leaving the real renderer and editor intact.
  let remeasure
  let width = 370
  const grid = table([
    { id: 'x', cells: { a: 'x^2', b: 'value $x$' }, cellTypes: { a: { kind: 'formula' } } },
    { id: 'y', cells: { a: '$code$', b: 'plain' }, cellTypes: { a: { kind: 'code' } } },
  ], {
    measureFormula(text, { kind }) {
      if (text === 'x^2' && kind === 'display') return { width, height: 61 }
      if (text === 'value $x$' && kind === 'cell') return { width: width + 50, height: 25 }
      assert.fail('unexpected measurement ' + kind + ' ' + text)
    },
    onFormulaMetricsChange(cb) { remeasure = cb; return () => {} },
  })
  const cell = grid.find('.cell[data-r="x"][data-c="a"]')
  const display = cell.parentElement.querySelector('.cell-math-display')
  const mixed = grid.find('.cell[data-r="x"][data-c="b"]').parentElement.querySelector('.cell-math-display')
  assert.equal(display.style.minWidth, '390px', 'formula plus horizontal padding')
  assert.equal(display.style.minHeight, '75px', 'formula plus vertical padding')
  assert.equal(mixed.style.minWidth, '440px')
  cell.focus()
  grid.press('F2', false)
  cell.value = 'draft'
  cell.oninput()
  width = 740
  remeasure()
  assert.equal(mixed.style.minWidth, '810px')
  assert.equal(grid.focused, cell)
  assert.equal(cell.value, 'draft')
  assert.equal(grid.find('.ds-math-preview').hidden, false)
  grid.press('Escape', false)
  assert.equal(display.style.minWidth, '760px')
  assert.equal(cell.value, 'x^2')
  grid.press('ArrowRight', false)
  grid.press('F2', false)
  grid.focused.value = 'plain'
  grid.focused.oninput()
  grid.press('Enter', false)
  remeasure()
  assert.equal(mixed.style.minWidth, '')
  assert.equal(mixed.style.minHeight, '')
})

test('UniData TableDB renders matrix KaTeX formula and multiline code cell and emits copy-cell-ref', () => {
  const source = 'function checked() {\n  return "<mark>literal</mark>";\n}\n'
  const matrix = String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`
  const grid = table([{
    id: 'r1',
    cells: { a: source, b: matrix },
    cellTypes: { a: { kind: 'code', language: 'typescript' }, b: { kind: 'formula' } },
  }])
  const codeCell = grid.find('.cell[data-r="r1"][data-c="a"]')
  assert.equal(codeCell.tagName, 'TEXTAREA')
  const codeRendered = codeCell.parentElement.querySelector('.cell-math-display').innerHTML
  assert.match(codeRendered, /hljs-keyword/)
  assert.ok(codeRendered.includes('&lt;mark&gt;'))
  assert.ok(!codeRendered.includes('<mark>'))

  const mathCell = grid.find('.cell[data-r="r1"][data-c="b"]')
  const mathRendered = mathCell.parentElement.querySelector('.cell-math-display').innerHTML
  assert.match(mathRendered, /katex-html/)
  assert.match(mathRendered, /mtable/)

  mathCell.focus()
  grid.press('F2', false)
  assert.equal(grid.find('.ds-preview-body').innerHTML, mathRendered)
  grid.press('Tab', false)

  grid.find('.cell[data-r="r1"][data-c="a"]').focus()
  grid.find('.ds-cell-copy').onclick()
  assert.deepEqual(grid.messages.at(-1), { type: 'copy-cell-ref', rowId: 'r1', colId: 'a' })
})

test('UniData TableDB Shift+Arrow swaps rows and columns while preserving cellTypes and values', () => {
  const grid = table([
    { id: 'r1', cells: { a: 'top', b: 'B1' }, cellTypes: { a: { kind: 'formula' } } },
    { id: 'r2', cells: { a: 'bot', b: 'B2' } },
  ])
  grid.find('.cell[data-r="r1"][data-c="a"]').focus()
  grid.press('ArrowRight', true)
  grid.press('ArrowDown', true)
  const saved = grid.save()
  assert.deepEqual(saved.columns.map(c => c.id), ['b', 'a'])
  assert.deepEqual(saved.rows.map(r => r.id), ['r2', 'r1'])
  assert.deepEqual(saved.rows[1].cellTypes, { a: { kind: 'formula' } })
})
