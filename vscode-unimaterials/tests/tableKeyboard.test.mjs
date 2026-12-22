import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/datasets/editorHtml.ts', import.meta.url))],
  bundle: true, format: 'cjs', write: false,
})
const module = { exports: {} }
vm.runInNewContext(outputFiles[0].text, { module })
const html = module.exports.buildEditorHtml('table', 'tables', 'TableDB', 'test')
const script = new vm.Script(/<script nonce="test">([\s\S]*?)<\/script>/.exec(html)[1])

// Exercise the Webview's own keyboard listeners and save messages on a two-by-two table.
function table() {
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
  const elements = Object.fromEntries([...html.matchAll(/<(\w+) id="(\w+)"/g)].map(([, tag, id]) => [id, new Element(tag)]))
  const document = { getElementById: id => elements[id], createElement: tag => new Element(tag), addEventListener() {} }
  script.runInNewContext({ window, document, acquireVsCodeApi: () => ({ postMessage: m => messages.push(structuredClone(m)) }) })
  window.onmessage({ data: { type: 'init', autoSync: false, data: {
    columns: [{ id: 'a', name: 'One' }, { id: 'b', name: 'Two' }],
    rows: [{ id: 'x', cells: { a: '1', b: '2' } }, { id: 'y', cells: { a: '3', b: '4' } }],
  } } })
  return {
    find: selector => elements.body.querySelector(selector),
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
