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
  entryPoints: [fileURLToPath(new URL('../src/datasets/editorHtml.ts', import.meta.url))],
  bundle: true, format: 'cjs', write: false,
})
const module = { exports: {} }
vm.runInNewContext(outputFiles[0].text, { module })
const html = module.exports.buildEditorHtml('table', 'tables', 'TableDB', 'test')
const script = new vm.Script(/<script nonce="test">([\s\S]*?)<\/script>/.exec(html)[1])

// Exercise the Webview's own keyboard listeners and save messages on a two-by-two table.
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
  window.onmessage({ data: { type: 'init', autoSync: false, data: {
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

test('live math follows the draft, hides on Tab and saves only the original source', () => {
  const grid = table()
  const cell = grid.find('input.cell[data-r="x"][data-c="b"]')
  const preview = grid.find('.ds-math-preview')
  const body = grid.find('.ds-preview-body')
  cell.focus()
  grid.press('F2', false)
  for (const text of ['plain', '$5 and $10', '$x^2']) {
    cell.value = text
    cell.oninput()
    assert.equal(preview.hidden, true)
  }
  cell.value = '<img> $x^2$'
  cell.oninput()
  assert.equal(preview.hidden, false)
  assert.ok(body.innerHTML.includes('&lt;img&gt;'))
  assert.ok(body.innerHTML.includes('katex-html'))
  const formula = '$$\\frac{a}{b}$$'
  cell.value = formula
  cell.oninput()
  assert.ok(body.innerHTML.includes('mfrac'))
  assert.ok(!body.innerHTML.includes('&lt;img&gt;'))
  assert.ok(grid.focused === cell)
  grid.press('Tab', false)
  assert.equal(grid.find('.ds-math-preview').hidden, true)
  assert.equal(grid.save().rows[0].cells.b, formula)
})

test('formula cells accept unwrapped matrices and match the offline preview', () => {
  const source = String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`
  const grid = table([{ id: 'x', cells: { a: source, b: 'B' }, cellTypes: { a: { kind: 'formula' } } }])
  const cell = grid.find('.cell[data-r="x"][data-c="a"]')
  const rendered = cell.parentElement.querySelector('.cell-math-display').innerHTML
  assert.match(rendered ?? '', /katex-html/)
  assert.match(rendered, /mtable/)
  cell.focus()
  grid.press('F2', false)
  assert.equal(grid.find('.ds-preview-body').innerHTML, rendered)
  grid.press('Enter', false)
  const { rows } = grid.save()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].cells.a, source)
  assert.deepEqual(rows[0].cellTypes, { a: { kind: 'formula' } })
})

test('code cell type, language and source follow IDs through swaps; no formula parsing in code', () => {
  const source = 'const text = "$x^2$";\n  console.log("<img>", text)'
  const grid = table([
    { id: 'x', cells: { a: source, b: 'B' }, cellTypes: { a: { kind: 'code', language: 'javascript' } } },
    { id: 'y', cells: { a: '', b: '' } },
  ])
  const cell = grid.find('.cell[data-r="x"][data-c="a"]')
  assert.equal(cell.tagName, 'TEXTAREA')
  const rendered = cell.parentElement.querySelector('.cell-math-display').innerHTML
  assert.match(rendered, /hljs-keyword/)
  assert.doesNotMatch(rendered, /katex|<img>/)
  cell.focus()
  grid.press('ArrowRight', true)
  grid.press('ArrowDown', true)
  grid.press('F2', false)
  assert.equal(grid.focused.value, source)
  assert.equal(grid.find('.ds-math-preview').hidden, true)
  grid.press('Tab', true)
  const { rows } = grid.save()
  assert.equal(rows[1].cells.a, source)
  assert.deepEqual(rows[1].cellTypes, { a: { kind: 'code', language: 'javascript' } })
  assert.ok(!rows[0].cellTypes)
})

test('changing types keeps raw text and switching back clears the override', () => {
  const grid = table()
  grid.find('.cell[data-r="x"][data-c="a"]').focus()
  for (const kind of ['code', 'formula', 'text']) {
    const select = grid.find('.ds-cell-kind')
    assert.ok(select)
    select.value = kind
    select.onchange()
    assert.equal(grid.focused.value, '1')
    assert.equal(grid.focused.getAttribute('data-kind'), kind)
  }
  assert.ok(!grid.save().rows[0].cellTypes)
})

for (const [left, edit] of [[true, true], [false, true], [true, false], [false, false]]) {
  test(`${left ? 'Shift+Tab' : 'Tab'} inserts a blank column while ${edit ? 'editing' : 'browsing'}`, () => {
    const grid = table()
    const cell = grid.find('input.cell[data-r="y"][data-c="a"]')
    cell.focus()
    if (edit) {
      grid.press('F2', false)
      cell.value = 'edited'
      cell.oninput()
    }
    grid.press('Tab', left)
    const { columns, rows } = grid.save()
    const inserted = grid.focused.getAttribute('data-c')
    assert.ok(inserted && !['a', 'b'].includes(inserted), 'focus moves to the new column')
    assert.deepEqual(columns.map(c => c.id), left ? [inserted, 'a', 'b'] : ['a', inserted, 'b'])
    assert.ok(grid.focused === grid.find('input.cell[data-r="y"][data-c="' + inserted + '"]'))
    assert.deepEqual(rows.map(r => r.cells), [{ a: '1', b: '2', [inserted]: '' }, { a: edit ? 'edited' : '3', b: '4', [inserted]: '' }])
  })
}

for (const above of [true, false]) {
  for (const row of ['x', 'y']) {
    test(`${above ? 'Shift+Enter' : 'Enter'} commits edit at ${row} without inserting a new row`, () => {
      const grid = table()
      const cell = grid.find(`input.cell[data-r="${row}"][data-c="b"]`)
      cell.focus()
      grid.press('F2', false)
      cell.value = 'edited'
      cell.oninput()
      grid.press('Enter', above)
      assert.ok(grid.focused === cell, 'focus stays on the edited cell')
      assert.equal(grid.focused.readOnly, true)
      const { columns, rows } = grid.save()
      assert.deepEqual(columns.map(c => c.id), ['a', 'b'])
      const expected = [{ id: 'x', cells: { a: '1', b: '2' } }, { id: 'y', cells: { a: '3', b: '4' } }]
      const index = row === 'x' ? 0 : 1
      expected[index].cells.b = 'edited'
      assert.deepEqual(rows, expected)
    })

    test(`${above ? 'Shift+Enter' : 'Enter'} inserts a blank row at ${row} while browsing`, () => {
      const grid = table()
      const cell = grid.find(`input.cell[data-r="${row}"][data-c="b"]`)
      cell.focus()
      grid.press('Enter', above)
      const inserted = grid.focused.getAttribute('data-r')
      assert.ok(inserted && !['x', 'y'].includes(inserted), 'focus moves to the new row')
      assert.ok(grid.focused === grid.find(`input.cell[data-r="${inserted}"][data-c="b"]`))
      assert.equal(grid.focused.readOnly, true)
      const { columns, rows } = grid.save()
      assert.deepEqual(columns.map(c => c.id), ['a', 'b'])
      const expected = [{ id: 'x', cells: { a: '1', b: '2' } }, { id: 'y', cells: { a: '3', b: '4' } }]
      const index = row === 'x' ? 0 : 1
      expected.splice(above ? index : index + 1, 0, { id: inserted, cells: { a: '', b: '' } })
      assert.deepEqual(rows, expected)
    })
  }
}

test('plain arrow keys move focus without inserting or reordering, even at the bottom right', () => {
  const grid = table()
  grid.find('input.cell[data-r="x"][data-c="a"]').focus()
  for (const [key, row, col] of [
    ['Right', 'x', 'b'], ['Down', 'y', 'b'], ['Right', 'y', 'b'],
    ['Down', 'y', 'b'], ['Left', 'y', 'a'], ['Up', 'x', 'a'],
  ]) {
    grid.press('Arrow' + key, false)
    assert.ok(grid.focused === grid.find(`input.cell[data-r="${row}"][data-c="${col}"]`), key)
  }
  const { columns, rows } = grid.save()
  assert.deepEqual(columns.map(c => c.id), ['a', 'b'])
  assert.deepEqual(rows.map(r => r.id), ['x', 'y'])
})

for (const [key, cell, header] of [
  ['ArrowLeft', 'yb', 'data-col-head="b"'], ['ArrowRight', 'ya', 'data-col-head="a"'],
  ['ArrowUp', 'ya', 'data-row-head="y"'], ['ArrowDown', 'xa', 'data-row-head="x"'],
]) {
  for (const selector of [`input.cell[data-r="${cell[0]}"][data-c="${cell[1]}"]`, `[${header}]`]) {
    test(`Shift+${key} moves the whole row or column and follows ${selector}`, () => {
      const grid = table()
      grid.find(selector).focus()
      grid.press(key, true)
      const { columns, rows } = grid.save()
      const horizontal = key === 'ArrowLeft' || key === 'ArrowRight'
      assert.deepEqual(columns.map(c => c.id), horizontal ? ['b', 'a'] : ['a', 'b'])
      assert.deepEqual(rows.map(r => r.id), horizontal ? ['x', 'y'] : ['y', 'x'])
      assert.deepEqual(rows.find(r => r.id === 'y').cells, { a: '3', b: '4' })
      assert.ok(grid.focused === grid.find(selector), 'focus stays on the moved cell or header')
    })
  }
}

test('reordering the table preserves booleans, zero, explicit null, absent cells and graph references', () => {
  const ref = {v:1,kind:'ref',target:{id:'g',workspace:'w',revision:'7'},selection:{kind:'object'}}
  const rows = [{id:'x',cells:{a:0,b:false}}, {id:'y',cells:{a:null,b:ref}}, {id:'z',cells:{a:''}}]
  const grid = table(rows)
  grid.find('input.cell[data-r="x"][data-c="a"]').focus()
  grid.press('ArrowDown',true)
  assert.deepEqual(grid.save().rows,[rows[1],rows[0],rows[2]])
})

for (const [name,raw,match] of [
  ['fraction',String.raw`\frac{a}{b}`,/mfrac/],
  ['local macro',String.raw`\newcommand{\sample}[1]{\sqrt{#1}}\sample{x}`,/sqrt/],
  ['malformed formula',String.raw`\frac{a}{`,/katex-error.*title=/],
]) test('formula cell and preview keep identical KaTeX output for '+name,()=>{
  const grid=table([{ id:'x',cells:{a:raw,b:''},cellTypes:{a:{kind:'formula'}} }])
  const cell=grid.find('.cell[data-r="x"][data-c="a"]')
  const rendered=cell.parentElement.querySelector('.cell-math-display').innerHTML
  assert.match(rendered,match)
  cell.focus()
  grid.press('F2',false)
  assert.equal(grid.find('.ds-preview-body').innerHTML,rendered)
  assert.equal(grid.save().rows[0].cells.a,raw)
})
