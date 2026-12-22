import { build, transformSync } from 'esbuild'
import { createRequire } from 'module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'url'
import path from 'path'
import vm from 'node:vm'
import { tableRendererDefines } from './tableRenderer.mjs'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const outdir = mkdtempSync(path.join(tmpdir(), 'unidataset-verify-'))
process.once('exit', () => rmSync(outdir, { recursive: true, force: true }))

await build({
  define: await tableRendererDefines(),
  entryPoints: [
    path.join(root, 'src/editorHtml.ts'),
    path.join(root, 'src/dynamicsHtml.ts'),
    path.join(root, 'src/queryConsoleHtml.ts'),
  ],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outdir,
  logLevel: 'silent',
})

const { buildEditorHtml } = require(path.join(outdir, 'editorHtml.js'))
const { buildDynamicsHtml } = require(path.join(outdir, 'dynamicsHtml.js'))
const { buildQueryConsoleHtml, QUERY_CONSOLE_PRESETS } = require(path.join(outdir, 'queryConsoleHtml.js'))
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))

let failures = 0
function check(name, cond) {
  if (cond) console.log(`  PASS  ${name}`)
  else { failures++; console.log(`  FAIL  ${name}`) }
}

const tableHtml = buildEditorHtml('table', 'tables', 'TableDB (多维结构化数据表)', 'n0')
const graphHtml = buildEditorHtml('graph', 'graphs', 'GraphDB (有向箭图与动力学网络)', 'n1')
const litHtml = buildEditorHtml('literature', 'literature', 'PaperVault (文献论文)', 'n3')
const dynHtml = buildDynamicsHtml('n2')
const qcHtml = buildQueryConsoleHtml('qc_nonce_01')
const markupOf = (html) => html.replace(/<script[\s\S]*?<\/script>/g, '')

// ============================================================
// [1] TableDB 编辑器：Table 模式零动力学（无页签 / 无按钮 / 无画布）
// ============================================================

console.log('\n[1] TableDB 编辑器：Table 模式零动力学')
const tableMarkup = markupOf(tableHtml)
const graphMarkup = markupOf(graphHtml)
const litMarkup = markupOf(litHtml)
check('markup 无「动力学」字样', !tableMarkup.includes('动力学'))
check('markup 无 dynBtn / zoteroBtn（按 kind 注入）', !tableMarkup.includes('id="dynBtn"') && !tableMarkup.includes('id="zoteroBtn"'))
check('无页签切换器 (ds-tab)', !tableHtml.includes('ds-tab'))
check('无动力学画布残留 (ddv-)', !tableHtml.includes('ddv-'))
check('无分组列选择器', !tableHtml.includes('分组列'))
check('Graph markup 注入动力学模拟按钮', graphMarkup.includes('id="dynBtn"') && graphMarkup.includes('动力学模拟'))
check('Literature markup 注入 Zotero 同步按钮', litMarkup.includes('id="zoteroBtn"'))
check('保留双模式键盘状态机 (hjkl/Space/F2)', tableHtml.includes('h: [0, -1]') && tableHtml.includes("e.key === 'F2'"))
check('保留 Enter 下插行 / Tab 右插列', tableHtml.includes('下插行') && tableHtml.includes('右插列'))
check('保留列移动/删除 + colLabel 只读列标', tableHtml.includes('左移') && tableHtml.includes('删除列') && tableHtml.includes('colLabel'))
check('列头只读（无 colNameInput / ds-col-head-main 残留）', !tableHtml.includes('colNameInput') && !tableHtml.includes('ds-col-head-main'))
check('行列首焦点环 + 对齐徽标样式', tableHtml.includes('.ds-col-head:focus') && tableHtml.includes('.ds-index-col[data-row-head]:focus') && tableHtml.includes('.ds-align-tag'))
check('底栏提示行列首 Space 轮换对齐', tableHtml.includes('行列首：Space 轮换对齐'))
check('保留 Markdown/$公式$ 支持', tableHtml.includes('$公式$'))
check('全高表格容器 (ds-grid-wrap)', tableHtml.includes('ds-grid-wrap'))
check('只读格光标样式 (cursor:default / caret-color:transparent)', tableHtml.includes('.ds-grid .cell[readonly] { cursor: default; caret-color: transparent; }'))
check('编辑格光标样式 (cursor:text / caret-color:auto)', /\.ds-grid \.cell\.editing\s*{[^}]*cursor: text; caret-color: auto;/s.test(tableHtml))

// ============================================================
// [2] Table DOM 行为（Node vm + 最小 DOM shim 实测）
// ============================================================

console.log('\n[2] Table DOM 行为（vm + DOM shim）')

function makeDom() {
  const posted = []

  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type
      Object.assign(this, init)
      this.defaultPrevented = false
      this._stopped = false
      this.target = null
      this.currentTarget = null
    }
    preventDefault() { this.defaultPrevented = true }
    stopPropagation() { this._stopped = true }
    stopImmediatePropagation() { this._stopped = true }
  }

  const selection = { removeAllCalls: 0, removeAllRanges() { this.removeAllCalls++ } }

  function parseSelector(sel) {
    let s = String(sel).trim()
    let tag = null
    const m = /^([a-zA-Z][a-zA-Z0-9-]*)/.exec(s)
    if (m) { tag = m[1].toLowerCase(); s = s.slice(m[1].length) }
    const classes = []
    const attrs = []
    let r
    while (s.length) {
      if ((r = /^\.([a-zA-Z0-9_-]+)/.exec(s))) { classes.push(r[1]); s = s.slice(r[0].length); continue }
      if ((r = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/.exec(s))) { attrs.push([r[1], r[2]]); s = s.slice(r[0].length); continue }
      return null
    }
    return { tag, classes, attrs }
  }

  // 复合选择器：空格分隔的「祖先 … 目标」链（贪婪自后向前匹配祖先）
  function matchesComplex(node, sel) {
    const parts = String(sel).trim().split(/\s+/).filter(Boolean)
    if (!parts.length) return false
    if (!node.matches(parts[parts.length - 1])) return false
    if (parts.length === 1) return true
    const need = parts.slice(0, -1)
    let ni = need.length - 1
    let anc = node.parentNode
    while (anc) {
      if (anc instanceof FakeNode && anc.matches(need[ni])) ni--
      if (ni < 0) return true
      anc = anc.parentNode
    }
    return false
  }

  class FakeNode {
    constructor(tag) {
      this.tagName = String(tag || '').toLowerCase()
      this.children = []
      this.parentNode = null
      this.attributes = {}
      this.className = ''
      this._listeners = {}
      this._text = ''
      this.style = {}
      this.tabIndex = -1
    }
    get classList() {
      const self = this
      return {
        add(c) { const s = self.className.split(/\s+/).filter(Boolean); if (!s.includes(c)) s.push(c); self.className = s.join(' ') },
        remove(c) { self.className = self.className.split(/\s+/).filter(Boolean).filter(x => x !== c).join(' ') },
        contains(c) { return self.className.split(/\s+/).filter(Boolean).includes(c) },
      }
    }
    appendChild(c) { c.parentNode = this; this.children.push(c); return c }
    setAttribute(k, v) { this.attributes[k] = String(v) }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null }
    addEventListener(type, fn, capture) { (this._listeners[type] = this._listeners[type] || []).push({ fn, capture: capture === true }) }
    set textContent(v) { this.children = []; this._text = String(v ?? '') }
    get textContent() { return this._text + this.children.map(c => c.textContent).join('') }
    matches(sel) {
      const p = parseSelector(sel)
      if (!p) return false
      if (p.tag && this.tagName !== p.tag) return false
      const cls = this.className.split(/\s+/).filter(Boolean)
      for (const c of p.classes) if (!cls.includes(c)) return false
      for (const [k, v] of p.attrs) {
        const actual = k === 'class' ? this.className : this.getAttribute(k)
        if (actual === null) return false
        if (v !== undefined && actual !== v) return false
      }
      return true
    }
    closest(sel) {
      let n = this
      while (n) { if (n instanceof FakeNode && n.matches(sel)) return n; n = n.parentNode }
      return null
    }
    querySelectorAll(sel) {
      const out = []
      const walk = n => { for (const c of n.children || []) { if (c instanceof FakeNode && matchesComplex(c, sel)) out.push(c); walk(c) } }
      walk(this)
      return out
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null }
    focus() { dom.activeElement = this; fire(this, new FakeEvent('focus'), false, true) }
    blur() {
      if (dom.activeElement === this) dom.activeElement = null
      fire(this, new FakeEvent('blur'), false, true)
    }
    select() {}
    scrollIntoView() {}
    setSelectionRange(a, b) { this._selRange = [a, b] }
  }

  function fire(node, ev, capture, onlyTarget) {
    const list = (node._listeners && node._listeners[ev.type]) || []
    for (const l of list) {
      if (!onlyTarget && node !== ev.target && l.capture !== capture) continue
      ev.currentTarget = node
      l.fn(ev)
      if (ev._stopped) break
    }
  }

  const dom = new FakeNode('#document')
  dom.activeElement = null
  dom.createElement = tag => new FakeNode(tag)
  dom.createTextNode = t => { const n = new FakeNode('#text'); n._text = String(t); return n }

  const win = new FakeNode('window')
  win.getSelection = () => selection

  function dispatch(target, ev) {
    ev.target = target
    const path = []
    let n = target
    while (n) { path.push(n); n = n.parentNode }
    if (target !== dom && !path.includes(dom)) path.push(dom)
    if (!path.includes(win)) path.push(win)
    for (let i = path.length - 1; i >= 0 && !ev._stopped; i--) fire(path[i], ev, true, false)
    for (let i = 0; i < path.length && !ev._stopped; i++) {
      if (path[i] === target) continue
      fire(path[i], ev, false, false)
    }
    return !ev.defaultPrevented
  }

  const byId = {}
  for (const id of ['name', 'status', 'bannerSlot', 'body', 'saveBtn', 'reloadBtn', 'autoSyncToggle']) byId[id] = new FakeNode(id === 'name' || id === 'body' ? 'div' : 'button')
  dom.appendChild(byId.body) // 挂进文档树，供按 .id 的树内搜索（如 #jsonEditor）
  // 头部固定元素走注册表；动态创建的元素（如 #jsonEditor）按 .id 属性在树内搜索
  dom.getElementById = id => {
    if (byId[id]) return byId[id]
    const walk = n => {
      for (const c of n.children || []) {
        if (c instanceof FakeNode && c.id === id) return c
        const r = walk(c)
        if (r) return r
      }
      return null
    }
    return walk(dom)
  }

  return { dom, win, byId, posted, FakeEvent, dispatch, selection }
}

function runTableEditor() {
  const h = makeDom()
  const ctx = vm.createContext({
    acquireVsCodeApi: () => ({ postMessage: m => h.posted.push(m) }),
    document: h.dom,
    window: h.win,
    setTimeout: () => 0,
    clearTimeout: () => {},
    console: { log() {}, error() {}, warn() {} },
  })
  const script = /<script nonce="n0">\s*([\s\S]*?)\s*<\/script>/.exec(tableHtml)[1]
  vm.runInContext(script, ctx, { filename: 'table-editor.js' })
  return h
}

// ============================================================
// [6] 辅助：可控假时钟 + 任意 kind 编辑器实例
// ============================================================

function makeFakeTimers() {
  const pending = []
  let nextId = 1
  return {
    setTimeout(fn, ms) { const id = nextId++; pending.push({ id, fn, ms: ms || 0 }); return id },
    clearTimeout(id) { const i = pending.findIndex(t => t.id === id); if (i >= 0) pending.splice(i, 1) },
    count() { return pending.length },
    advance() {
      const due = pending.splice(0, pending.length)
      for (const t of due) t.fn()
      return due.length
    },
  }
}

function runEditorWithTimers(kind, category = 'tables') {
  const h = makeDom()
  const timers = makeFakeTimers()
  const html = kind === 'table' ? tableHtml : buildEditorHtml(kind, category, 'X', 'n0')
  const ctx = vm.createContext({
    acquireVsCodeApi: () => ({ postMessage: m => h.posted.push(m) }),
    document: h.dom,
    window: h.win,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    console: { log() {}, error() {}, warn() {} },
  })
  const script = /<script nonce="n0">\s*([\s\S]*?)\s*<\/script>/.exec(html)[1]
  vm.runInContext(script, ctx, { filename: `${kind}-editor.js` })
  return { h, timers }
}

const h = runTableEditor()

// init：注入两列一行的 Dataset 载荷
h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', data: {
  name: '测试表',
  columns: [{ id: 'c1', name: 'A' }, { id: 'c2', name: 'B' }],
  rows: [{ id: 'r1', cells: { c1: 'v1', c2: 'v2' } }],
} } }))

// 通用最小表格载荷（[2b]/[6] 共用：两列一行）
const initTableData = {
  name: '自动同步测试表',
  columns: [{ id: 'c1', name: 'A' }, { id: 'c2', name: 'B' }],
  rows: [{ id: 'r1', cells: { c1: 'v0', c2: 'v2' } }],
}

const body = h.byId.body
const bodyChildren = () => body.children.map(c => c.className).filter(Boolean)
check('Table DOM 四段结构 bar/cell-controls/grid/footer（无页签容器）',
  JSON.stringify(bodyChildren()) === JSON.stringify(['ds-editor-bar', 'ds-cell-controls', 'ds-grid-wrap', 'ds-editor-footer']))
check('DOM 无 ds-tab 页签', body.querySelectorAll('.ds-tab').length === 0)
check('无动力学按钮元素', body.querySelectorAll('button').every(b => !b.textContent.includes('动力学')))
check('列头 A/B 列标渲染', body.querySelectorAll('.ds-col-no').length === 2)

const cell0 = body.querySelector('input.cell[data-r="r1"][data-c="c1"]')
let cell = cell0
check('单元格 input 存在且初始只读', !!cell && cell.readOnly === true)

const spaceEv = () => new h.FakeEvent('keydown', { key: ' ', code: 'Space', keyCode: 32, bubbles: true })
const inputEv = () => new h.FakeEvent('input', { bubbles: true })

// --- Space 进入编辑态 ---
h.dispatch(cell, spaceEv())
check('Space 进入编辑态（readOnly=false + editing 类）', cell.readOnly === false && cell.classList.contains('editing'))

// --- 捕获层 Shift+Enter：提交编辑 + 上插行 + 阻断传播 + 清选区 ---
cell.value = 'shift-enter-commit'
h.dispatch(cell, inputEv())
let markerRan = false
cell._listeners.keydown.push({ fn: () => { markerRan = true }, capture: false })
const shiftEnter = new h.FakeEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, shiftKey: true, bubbles: true })
h.dispatch(cell, shiftEnter)
check('Shift+Enter 捕获层 preventDefault', shiftEnter.defaultPrevented === true)
check('Shift+Enter 捕获层 stopPropagation（target 处理器未运行）', markerRan === false && shiftEnter._stopped === true)
const origCellAfterShiftEnter = body.querySelector('input.cell[data-r="r1"][data-c="c1"]')
check('Shift+Enter 提交草稿并退出编辑态', origCellAfterShiftEnter.readOnly === true && !origCellAfterShiftEnter.classList.contains('editing') && origCellAfterShiftEnter.value === 'shift-enter-commit')
check('Shift+Enter 上插行并聚焦新行', !!h.dom.activeElement && h.dom.activeElement !== origCellAfterShiftEnter && h.dom.activeElement.getAttribute('data-c') === 'c1')
check('Shift+Enter 清空文本选区', h.selection.removeAllCalls >= 1)

// --- 保存：draft 与上插行真正落库 ---
h.dispatch(h.byId.saveBtn, new h.FakeEvent('click', { bubbles: true }))
const saveMsg = h.posted.find(m => m.type === 'save')
check('保存载荷包含已提交草稿与上插新行', !!saveMsg && saveMsg.data.rows.length === 2 && saveMsg.data.rows[1].id === 'r1' && saveMsg.data.rows[1].cells.c1 === 'shift-enter-commit')
// 模拟宿主保存成功回执（复位 saving 标志，允许再次保存）
h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'save-result', ok: true } }))

// --- 布局态 Enter：下插行 ---
cell = origCellAfterShiftEnter
cell.focus()
h.dispatch(cell, new h.FakeEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }))
cell = body.querySelector('input.cell[data-r="r1"][data-c="c1"]')
h.dispatch(h.byId.saveBtn, new h.FakeEvent('click', { bubbles: true }))
const saveMsg2 = [...h.posted].reverse().find(m => m.type === 'save')
check('退出编辑态后 Enter 回归布局语义（下插行）', saveMsg2.data.rows.length === 3)
h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'save-result', ok: true } }))

// --- Tab / Shift+Tab 左右插列 ---
cell.focus()
h.dispatch(cell, new h.FakeEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, shiftKey: true, bubbles: true }))
const insertedLeftColId = h.dom.activeElement.getAttribute('data-c')
h.dispatch(h.byId.saveBtn, new h.FakeEvent('click', { bubbles: true }))
const saveMsgTabLeft = [...h.posted].reverse().find(m => m.type === 'save')
check('Shift+Tab 左插列并聚焦新列', saveMsgTabLeft.data.columns.length === 3 && saveMsgTabLeft.data.columns[0].id === insertedLeftColId)
h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'save-result', ok: true } }))

// --- Shift+Arrow 交换整列/整行并保留 ID ---
cell = body.querySelector('input.cell[data-r="r1"][data-c="c1"]')
cell.focus()
h.dispatch(cell, new h.FakeEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
h.dispatch(h.byId.saveBtn, new h.FakeEvent('click', { bubbles: true }))
const saveMsgSwap = [...h.posted].reverse().find(m => m.type === 'save')
check('Shift+ArrowRight 交换整列且保留列 ID', saveMsgSwap.data.columns[2].id === 'c1' && saveMsgSwap.data.columns[1].id === 'c2')
h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'save-result', ok: true } }))

// --- 编辑态提交（Tab 提交编辑并右插列） ---
cell = body.querySelector('input.cell[data-r="r1"][data-c="c1"]')
cell.focus()
h.dispatch(cell, spaceEv())
cell.value = 'direct-commit'
h.dispatch(cell, inputEv())
const directEnter = new h.FakeEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true })
h.dispatch(cell, directEnter)
cell = body.querySelector('input.cell[data-r="r1"][data-c="c1"]')
check('编辑态 Enter preventDefault + stopPropagation', directEnter.defaultPrevented === true && directEnter._stopped === true)
check('编辑态 Enter 提交退出', cell.readOnly === true && cell.value === 'direct-commit')

// --- blur 兜底：焦点离开自动提交 ---
h.dispatch(cell, spaceEv())
cell.value = 'blur-commit'
h.dispatch(cell, inputEv())
cell.blur()
check('blur 离开编辑格自动提交', cell.readOnly === true && cell.value === 'blur-commit')

// --- 输入法组合中 Enter 不提交 ---
h.dispatch(cell, spaceEv())
const imeEv = new h.FakeEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true })
h.dispatch(cell, imeEv)
check('输入法组合中 Enter 不误提交', cell.readOnly === false && !imeEv.defaultPrevented)
h.dispatch(cell, new h.FakeEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
check('Esc 捕获层放弃草稿回布局态', cell.readOnly === true && cell.value === 'blur-commit')

// --- 列头只读 A/B/C…：零输入框，Enter/Shift+Enter 陷阱不复存在 ---
check('列头零 <input>（.ds-col-head 内无输入框）', body.querySelectorAll('input').filter(i => i.closest('.ds-col-head')).length === 0)
check('thead 零 <input>', body.querySelector('thead').querySelectorAll('input').length === 0)
check('.ds-col-head input 数为 0（只读列标）', body.querySelectorAll('.ds-col-head input').length === 0)
check('只读列标渲染 A / B / C', JSON.stringify(body.querySelectorAll('.ds-col-no').map(x => x.textContent)) === JSON.stringify(['A', 'B', 'C']))

// --- 数据集标题 Enter：失焦不困住 ---
h.byId.name.focus()
const nameEnter = new h.FakeEvent('keydown', { key: 'Enter', shiftKey: true, keyCode: 13, bubbles: true })
h.dispatch(h.byId.name, nameEnter)
check('标题 Shift+Enter 失焦（焦点不被困住）', nameEnter.defaultPrevented === true && h.dom.activeElement === null)

// ============================================================
// [2b] 行/列首焦点 + Space 轮换对齐（left→center→right）
// ============================================================

console.log('\n[2b] 行/列首焦点 + Space 轮换对齐')

const spaceOn = (h, t) => h.dispatch(t, new h.FakeEvent('keydown', { key: ' ', code: 'Space', keyCode: 32, bubbles: true }))
const respondSave = (h, m) => h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'save-result', ok: true, savedAt: Date.now(), seq: m.seq, auto: true } }))
const lastSave = h => [...h.posted].reverse().find(m => m.type === 'save')

// ---- 列首：k 从 (0,0) 聚焦 A；Space 轮换列对齐并自动同步持久化 ----
{
  const { h, timers } = runEditorWithTimers('table')
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', autoSync: true, autoSyncDelayMs: 200, data: initTableData } }))
  const body2 = h.byId.body
  const cellA = body2.querySelector('input.cell[data-r="r1"][data-c="c1"]')
  const headA = body2.querySelector('.ds-col-head[data-col-head="c1"]')
  const headB = body2.querySelector('.ds-col-head[data-col-head="c2"]')
  check('列头/行头 tabIndex=0 可聚焦', headA.tabIndex === 0 && body2.querySelector('td.ds-index-col[data-row-head="r1"]').tabIndex === 0)
  cellA.focus()
  h.dispatch(cellA, new h.FakeEvent('keydown', { key: 'k', keyCode: 75, bubbles: true }))
  check('k 从 (0,0) 聚焦列头 A', h.dom.activeElement === headA)
  spaceOn(h, headA) // undefined → center
  check('Space 列对齐 undefined→center（徽标 居中）', headA.querySelector('.ds-align-tag').textContent === '居中')
  check('列对齐应用到单元格 textAlign=center', cellA.style.textAlign === 'center')
  check('Space 不进入单元格编辑态（readOnly 保持）', cellA.readOnly === true && !cellA.classList.contains('editing'))
  check('轮换触发自动同步调度（markEdited）', timers.count() === 1)
  timers.advance()
  let save = h.posted.find(m => m.type === 'save')
  check('save 载荷持久化 columns[0].align=center', save.data.columns[0].id === 'c1' && save.data.columns[0].align === 'center')
  respondSave(h, save)
  spaceOn(h, headA) // center → right
  check('Space 列对齐 center→right（徽标 居右）', headA.querySelector('.ds-align-tag').textContent === '居右' && cellA.style.textAlign === 'right')
  timers.advance()
  save = lastSave(h)
  check('save 载荷持久化 columns[0].align=right', save.data.columns[0].align === 'right')
  respondSave(h, save)
  spaceOn(h, headA) // right → undefined
  check('Space 列对齐 right→默认（徽标清空 + textAlign 回 left）', headA.querySelector('.ds-align-tag').textContent === '' && cellA.style.textAlign === 'left')
  timers.advance()
  save = lastSave(h)
  check('默认左对齐不落 align 键（JSON 干净）', !('align' in save.data.columns[0]))
  respondSave(h, save)
  check('轮换全程焦点保持在列头', h.dom.activeElement === headA)
  // 列首横向移动 + j 进数据区
  h.dispatch(headA, new h.FakeEvent('keydown', { key: 'l', keyCode: 76, bubbles: true }))
  check('l 从列头 A → 列头 B', h.dom.activeElement === headB)
  h.dispatch(headB, new h.FakeEvent('keydown', { key: 'h', keyCode: 72, bubbles: true }))
  check('h 从列头 B → 列头 A', h.dom.activeElement === headA)
  h.dispatch(headA, new h.FakeEvent('keydown', { key: 'j', keyCode: 74, bubbles: true }))
  check('j 从列头进入数据格 (0,c)', h.dom.activeElement === cellA)
}

// ---- 行首：h 从 (0,0) 聚焦行头 1；Space 轮换行对齐；j/k 沿行首移动 ----
{
  const twoRows = {
    name: '行首测试',
    columns: [{ id: 'c1', name: 'A' }, { id: 'c2', name: 'B' }],
    rows: [{ id: 'r1', cells: { c1: 'a', c2: 'b' } }, { id: 'r2', cells: { c1: 'c', c2: 'd' } }],
  }
  const { h, timers } = runEditorWithTimers('table')
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', autoSync: true, autoSyncDelayMs: 200, data: twoRows } }))
  const body2 = h.byId.body
  const cellA = body2.querySelector('input.cell[data-r="r1"][data-c="c1"]')
  const cellB = body2.querySelector('input.cell[data-r="r1"][data-c="c2"]')
  cellA.focus()
  h.dispatch(cellA, new h.FakeEvent('keydown', { key: 'h', keyCode: 72, bubbles: true }))
  const rh1 = body2.querySelector('td.ds-index-col[data-row-head="r1"]')
  const rh2 = body2.querySelector('td.ds-index-col[data-row-head="r2"]')
  check('h 从 (0,0) 聚焦行头 1', h.dom.activeElement === rh1)
  spaceOn(h, rh1) // undefined → center
  check('Space 行对齐 undefined→center（徽标 居中）', rh1.querySelector('.ds-align-tag').textContent === '居中')
  check('行对齐应用到整行单元格 textAlign=center', cellA.style.textAlign === 'center' && cellB.style.textAlign === 'center')
  check('焦点保持在行头（不丢焦）', h.dom.activeElement === rh1)
  check('Space 不进入单元格编辑态', cellA.readOnly === true && !cellA.classList.contains('editing'))
  timers.advance()
  let save = h.posted.find(m => m.type === 'save')
  check('save 载荷持久化 rows[0].align=center', save.data.rows[0].id === 'r1' && save.data.rows[0].align === 'center')
  respondSave(h, save)
  spaceOn(h, rh1) // center → right
  spaceOn(h, rh1) // right → undefined
  check('Space 行对齐 center→right→默认（textAlign 回 left）', cellA.style.textAlign === 'left' && cellB.style.textAlign === 'left' && rh1.querySelector('.ds-align-tag').textContent === '')
  timers.advance()
  save = lastSave(h)
  check('默认行对齐不落 align 键', !('align' in save.data.rows[0]))
  respondSave(h, save)
  // j/k 沿行首移动 · l 进数据区
  h.dispatch(rh1, new h.FakeEvent('keydown', { key: 'j', keyCode: 74, bubbles: true }))
  check('j 从行头 1 → 行头 2', h.dom.activeElement === rh2)
  h.dispatch(rh2, new h.FakeEvent('keydown', { key: 'k', keyCode: 75, bubbles: true }))
  check('k 从行头 2 → 行头 1', h.dom.activeElement === rh1)
  h.dispatch(rh1, new h.FakeEvent('keydown', { key: 'l', keyCode: 76, bubbles: true }))
  check('l 从行头 1 进入数据格 (r,0)', h.dom.activeElement === cellA)
  // 点击行/列头聚焦；点击操作按钮不抢焦点
  h.dispatch(rh1, new h.FakeEvent('mousedown', { bubbles: true }))
  check('mousedown 点击行头聚焦', h.dom.activeElement === rh1)
  const headA = body2.querySelector('.ds-col-head[data-col-head="c1"]')
  h.dispatch(headA, new h.FakeEvent('mousedown', { bubbles: true }))
  check('mousedown 点击列头聚焦', h.dom.activeElement === headA)
  const opsBtn = body2.querySelectorAll('.ds-col-ops')[0].children[0]
  h.dispatch(opsBtn, new h.FakeEvent('mousedown', { bubbles: true }))
  check('点击列操作按钮不聚焦列头', h.dom.activeElement === headA)
}

// ---- init 载荷恢复对齐 + 行对齐覆盖列对齐 ----
{
  const { h } = runEditorWithTimers('table')
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', data: {
    name: '对齐恢复',
    columns: [{ id: 'c1', name: 'A', align: 'center' }, { id: 'c2', name: 'B' }, { id: 'c3', name: 'C', align: 'right' }],
    rows: [
      { id: 'r1', align: 'right', cells: { c1: '1', c2: '2', c3: '3' } },
      { id: 'r2', cells: { c1: '4', c2: '5', c3: '6' } },
    ],
  } } }))
  const b = h.byId.body
  const cell = (r, c) => b.querySelector('input.cell[data-r="' + r + '"][data-c="' + c + '"]')
  check('init 恢复：行对齐覆盖列对齐（r1 全行 right）', cell('r1', 'c1').style.textAlign === 'right' && cell('r1', 'c2').style.textAlign === 'right')
  check('init 恢复：无对齐默认 left', cell('r2', 'c2').style.textAlign === 'left')
  check('init 恢复：列对齐生效（r2c1=center / r2c3=right）', cell('r2', 'c1').style.textAlign === 'center' && cell('r2', 'c3').style.textAlign === 'right')
  check('init 恢复：列头对齐徽标（A 居中 / C 居右）', b.querySelector('.ds-col-head[data-col-head="c1"] .ds-align-tag').textContent === '居中' && b.querySelector('.ds-col-head[data-col-head="c3"] .ds-align-tag').textContent === '居右')
  check('init 恢复：行头对齐徽标（r1 居右 / r2 空）', b.querySelector('td.ds-index-col[data-row-head="r1"] .ds-align-tag').textContent === '居右' && b.querySelector('td.ds-index-col[data-row-head="r2"] .ds-align-tag').textContent === '')
  // 列轮换清除后行对齐仍覆盖（r1c1 保持 right，r2c1 回 left）
  const headC1 = b.querySelector('.ds-col-head[data-col-head="c1"]')
  spaceOn(h, headC1) // center → right
  spaceOn(h, headC1) // right → undefined
  check('列对齐清除后行对齐仍覆盖（r1c1=right · r2c1=left）', cell('r1', 'c1').style.textAlign === 'right' && cell('r2', 'c1').style.textAlign === 'left')
  // 保存后 name 兜底保留（Unimap tableView 兼容）
  h.dispatch(h.byId.saveBtn, new h.FakeEvent('click', { bubbles: true }))
  const sv = lastSave(h)
  check('保存载荷 name 保留（c.name || colLabel 兜底）', sv.data.columns.map(c => c.name).join(',') === 'A,B,C')
}

// ============================================================
// [2c] 空表初始化兜底：任何表格打开即自带 1×1 空单元格起点
// ============================================================

console.log('\n[2c] 空表初始化 1×1 空单元格起点')
{
  // 完全空载荷：columns [] / rows [] → 种子 1 列 A + 1 行 1 空格（不置脏）
  const { h, timers } = runEditorWithTimers('table')
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', data: { name: '空表', columns: [], rows: [] } } }))
  const b = h.byId.body
  const seed = b.querySelector('input.cell')
  check('空载荷种子 1 列（列标 A）+ 1 行（行头 1）', b.querySelectorAll('.ds-col-head').length === 1 && b.querySelectorAll('td.ds-index-col[data-row-head]').length === 1 && b.querySelector('.ds-col-no').textContent === 'A')
  check('初始化自带 1 个空单元格（value === ""）', !!seed && seed.value === '' && b.querySelectorAll('input.cell').length === 1)
  check('初始化不置脏（无 dirty=true 上报 · 状态已同步）', !h.posted.some(m => m.type === 'dirty' && m.value === true) && h.byId.status.textContent === '已同步')
  check('初始化不调度自动同步', timers.count() === 0)
  // 从 1×1 起点构建第一行/第一列：Enter 下插第 2 行
  seed.focus()
  h.dispatch(seed, new h.FakeEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }))
  check('Enter 从 1×1 起点下插第 2 行', b.querySelectorAll('td.ds-index-col[data-row-head]').length === 2 && b.querySelectorAll('input.cell').length === 2)
  // Tab 右插列 B：在新聚焦格上（插行后焦点随新行）
  const cur = h.dom.activeElement
  check('插行后焦点落在第 2 行新格', !!cur && cur.getAttribute('data-r') !== null && cur !== seed)
  h.dispatch(cur, new h.FakeEvent('keydown', { key: 'Tab', keyCode: 9, bubbles: true }))
  check('Tab 从起点右插列 B（列标 A,B · 2×2 格）', JSON.stringify(b.querySelectorAll('.ds-col-no').map(x => x.textContent)) === JSON.stringify(['A', 'B']) && b.querySelectorAll('input.cell').length === 4)
  check('插列后焦点落在新列 B 格', h.dom.activeElement !== null && h.dom.activeElement.getAttribute('data-c') !== 'c1')
}

// ---- 既有空表（有列无行）同样补 1 行空格；列名保留不重置 ----
{
  const { h, timers } = runEditorWithTimers('table')
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', data: { name: '遗留空表', columns: [{ id: 'c1', name: '列 1' }], rows: [] } } }))
  const b = h.byId.body
  check('遗留空表补 1 行（保留既有列与列名）', b.querySelectorAll('td.ds-index-col[data-row-head]').length === 1 && b.querySelector('.ds-col-head[data-col-head="c1"]') !== null)
  check('遗留空表空单元格就绪（value === ""）', b.querySelector('input.cell[data-c="c1"]').value === '')
  check('遗留空表打开不置脏', !h.posted.some(m => m.type === 'dirty' && m.value === true) && timers.count() === 0)
  check('列标按位置渲染 A（与列名解耦）', b.querySelector('.ds-col-no').textContent === 'A')
}

// ---- newDatasetPayload('tables') 源级检查：新建即 1×1 空单元格 ----
const datasetsViewSrc = readFileSync(path.join(root, 'src/datasetsView.ts'), 'utf8')
check("newDatasetPayload('tables') 自带 1 列 {id:'c1',name:'A'} + 1 行 {id:'r1',cells:{c1:''}}",
  datasetsViewSrc.includes("columns: [{ id: 'c1', name: 'A' }]") && datasetsViewSrc.includes("rows: [{ id: 'r1', cells: { c1: '' } }]"))

// ============================================================
// [3] GraphDataset 编辑器：干净固定列表格（零动力学杂项）
// ============================================================

console.log('\n[3] GraphDataset 编辑器：干净固定列表格（零动力学杂项）')
check('子页签 [节点表]|[边表]|[类型定义]', graphHtml.includes('节点表') && graphHtml.includes('边表') && graphHtml.includes('类型定义'))
check('节点表固定列（#/label/{类型}/props/操作）', graphHtml.includes('节点名称 (label)') && graphHtml.includes('{类型1, 类型2}') && graphHtml.includes('属性 (props)') && graphHtml.includes('操作'))
check('节点 props 内联校验 (JSON/k=v)', graphHtml.includes('parsePropsText') && graphHtml.includes('k=v; k2=v2'))
check('＋ 新增节点 + Enter 加行', graphHtml.includes('＋ 新增节点') && graphHtml.includes('graphAddNode(idx + 1)'))
check('gft 文本输入 Shift+Enter/Esc 干净退出 (graphInputExit)', graphHtml.includes('function graphInputExit') && graphHtml.includes('input.blur()'))
check('label keydown 先走 graphInputExit（Shift+Enter 不加行）', graphHtml.includes('if (graphInputExit(e, label)) return;'))
check('边表固定列（起点/关系类型/方向/终点）', graphHtml.includes('起点 (from)') && graphHtml.includes('关系类型') && graphHtml.includes('方向') && graphHtml.includes('终点 (to)'))
check('方向列 有向 → / 无向 —', graphHtml.includes('有向 →') && graphHtml.includes('无向 —'))
check('边表底部快速加边行 (＋ 添加边)', graphHtml.includes('＋ 添加边'))
check('类型定义固定列（配色/类型名称 · 关系名称/有向）', graphHtml.includes('配色') && graphHtml.includes('类型名称') && graphHtml.includes('关系名称'))
check('类型配色 <input type="color">', graphHtml.includes('type="color"'))
check('大括号语法自动建类型 + farthest-point 选色', graphHtml.includes('parseBraceTypes') && graphHtml.includes('pickDistantColor'))
check('不显示任何 number 输入（bgMatrix/linkStrength 等零杂项）', !graphHtml.includes('type="number"'))
check('不显示背景力矩阵编辑器 (受＼施)', !graphHtml.includes('受＼施'))
check('不显示 bgRadius/linkStrength/accelSplit 输入构造器', !graphHtml.includes('graphNumInput'))
check('顶栏 动力学模拟 按钮 → open-dynamics', graphHtml.includes('>动力学模拟</button>') && graphHtml.includes("type: 'open-dynamics'"))
check('collectGraph 保留 bgMatrix/bgRadius', graphHtml.includes('data.bgMatrix = g.bgMatrix') && graphHtml.includes('data.bgRadius = g.bgRadius'))
check('collectGraph 保留 accelSplit/linkStrength/linkRadius', graphHtml.includes('accelSplit: t.accelSplit') && graphHtml.includes('linkStrength: t.params.linkStrength') && graphHtml.includes('linkRadius: t.params.linkRadius'))

// ============================================================
// [4] 独立动力学模拟视图 (unidataset.dynamics-view)
// ============================================================

console.log('\n[4] 独立动力学模拟视图 (unidataset.dynamics-view)')
check('包含 bgMatrix 背景力矩阵编辑', dynHtml.includes('bgMatrix') && dynHtml.includes('受＼施'))
check('包含 bgRadius 背景力程', dynHtml.includes('bgRadius'))
check('包含 linkStrength 沿边力', dynHtml.includes('linkStrength'))
check('包含 linkRadius 沿边半径', dynHtml.includes('linkRadius'))
check('包含 accelSplit 份额', dynHtml.includes('accelSplit'))
check('包含 directed 有向', dynHtml.includes('directed'))
check('graphPhysics 引擎 + 沿边力循环', dynHtml.includes('graphPhysics') && dynHtml.includes('st.eFrom[e]') && dynHtml.includes('fmag'))
check('背景力矩阵非对称 i←j 施力', dynHtml.includes('rowA') && dynHtml.includes('rowB'))
check('退火（8s→4s）+ 阻尼 0.86 + 限速', dynHtml.includes('8000') && dynHtml.includes('0.86'))
check('交互键 s/S/Space/R/Del/Esc', dynHtml.includes('placeSink(SINK_STRENGTH)') && dynHtml.includes('togglePause') && dynHtml.includes('reheat') && dynHtml.includes('deleteSink'))
check('直接拖节点 (nodeDrag)', dynHtml.includes('nodeDrag'))
check('图例 typeFilter/高亮', dynHtml.includes('typeMaskOf') && dynHtml.includes('focusSet'))
check('hover tooltip（label/类型/props）', dynHtml.includes('drawTooltip') && dynHtml.includes('属性: '))
check('节点多类型环渲染', dynHtml.includes('NODE_R + r2 * 2.2'))
check('有向箭头渲染', dynHtml.includes('箭头') || dynHtml.includes('eDirected[e]'))
check('可折叠「动力学参数设置」抽屉', dynHtml.includes('动力学参数设置') && dynHtml.includes('collapsed'))
check('「保存动力学参数」+ dynamics-save', dynHtml.includes('保存动力学参数') && dynHtml.includes('dynamics-save'))
check('实时调参零重载 (rebuildEdgeCache/markInteraction)', dynHtml.includes('rebuildEdgeCache') && dynHtml.includes('markInteraction'))

// ============================================================
// [5] package.json 命令体系：标题规范化 + 命令面板门控
// ============================================================

console.log('\n[5] package.json 命令体系：UniOffice 数据库伴侣收敛 + 命令面板门控')
const cmds = pkg.contributes.commands
const titleOf = (id) => cmds.find(c => c.command === id)?.title
const viewTitleMenus = pkg.contributes.menus['view/title'] || []
const editorTitleMenus = pkg.contributes.menus['editor/title'] || []
check('命令已全部注册（20 条）', cmds.length === 20)
check('全部命令 title 以 "UniData: " 开头', cmds.every(c => c.title.startsWith('UniData: ')))
check('版本号已升至 2.0.0', pkg.version === '2.0.0')
check('package 脚本使用 npx --yes @vscode/vsce', pkg.scripts.package.includes('npx --yes @vscode/vsce'))
check('displayName 更名 UniData (UniOffice 数据库伴侣)', pkg.displayName === 'UniData (UniOffice 数据库伴侣)')
check('activitybar 标题 UniData', pkg.contributes.viewsContainers.activitybar[0].title === 'UniData')
check('视图名 UniData (TableDB & GraphDB)', pkg.contributes.views['unidataset-sidebar'][0].name === 'UniData (TableDB & GraphDB)')
check('customEditors displayName UniData 数据文档', pkg.contributes.customEditors[0].displayName === 'UniData 数据文档')
check('refresh 标准化', titleOf('unidataset.refresh') === 'UniData: 刷新数据集列表')
check('openDataset 标准化', titleOf('unidataset.openDataset') === 'UniData: 打开数据集...')
check('createDatasetItem 标准化', titleOf('unidataset.createDatasetItem') === 'UniData: 新建数据集...')
check('renameDatasetItem 标准化', titleOf('unidataset.renameDatasetItem') === 'UniData: 重命名数据集')
check('deleteDatasetItem 标准化', titleOf('unidataset.deleteDatasetItem') === 'UniData: 删除数据集')
check('saveDatasetItem 标准化', titleOf('unidataset.saveDatasetItem') === 'UniData: 保存当前数据集')
check('reloadDatasetItem 新增注册', titleOf('unidataset.reloadDatasetItem') === 'UniData: 重载当前数据集')
check('openDynamics 标准化 (Graph)', titleOf('unidataset.openDynamics') === 'UniData: 打开动力学模拟视图 (Graph)')

// ---- 5.4 Phase M3：UniData 收敛命令（Query Console / Migrate / UniOffice Export） ----
check('openQueryConsole 注册 + $(terminal) + view/title navigation@0 + editor/title navigation@0',
  titleOf('unidataset.openQueryConsole') === 'UniData: 打开 SQL / openCypher 查询控制台' &&
  cmds.find(c => c.command === 'unidataset.openQueryConsole')?.icon === '$(terminal)' &&
  viewTitleMenus.some(m => m.command === 'unidataset.openQueryConsole' && m.group === 'navigation@0' && m.when.includes('unidataset.datasets')) &&
  editorTitleMenus.some(m => m.command === 'unidataset.openQueryConsole' && m.group === 'navigation@0' && m.when.includes('unidataset.dataset-editor')))
check('migrateToUniMaterials 注册 + $(export) + legacyArchiveGroup inline/context 入口',
  titleOf('unidataset.migrateToUniMaterials') === 'UniData: 一键迁移旧文献/网页/素材桶至 UniMaterials' &&
  cmds.find(c => c.command === 'unidataset.migrateToUniMaterials')?.icon === '$(export)' &&
  ctx0(pkg).some(m => m.command === 'unidataset.migrateToUniMaterials' && m.when.includes('unidataset.legacyArchiveGroup') && m.group === 'inline@0') &&
  ctx0(pkg).some(m => m.command === 'unidataset.migrateToUniMaterials' && m.when.includes('unidataset.legacyArchiveGroup') && m.group === '1_migration@0'))
check('exportTableToUniOffice 注册 + $(file-symlink-file) + item context + TableDB editor/title 入口',
  titleOf('unidataset.exportTableToUniOffice') === 'UniData: 导出为 UniOffice 表格 (.xlsx) / 复制活块引用' &&
  cmds.find(c => c.command === 'unidataset.exportTableToUniOffice')?.icon === '$(file-symlink-file)' &&
  ctx0(pkg).some(m => m.command === 'unidataset.exportTableToUniOffice' && m.when.includes('unidataset.item')) &&
  editorTitleMenus.some(m => m.command === 'unidataset.exportTableToUniOffice' && m.when.includes("unidataset.activeKind == 'table'")))
check('syncZotero 与 importFolderAsVault 已从 view/title 主工具栏与右键菜单移除，并在命令面板隐藏',
  !viewTitleMenus.some(m => m.command === 'unidataset.syncZotero' || m.command === 'unidataset.importFolderAsVault') &&
  !ctx0(pkg).some(m => m.command === 'unidataset.syncZotero' || m.command === 'unidataset.importFolderAsVault') &&
  (pkg.contributes.menus.commandPalette || []).some(m => m.command === 'unidataset.syncZotero' && m.when === 'false') &&
  (pkg.contributes.menus.commandPalette || []).some(m => m.command === 'unidataset.importFolderAsVault' && m.when === 'false'))

// ---- 5.5 Wave6：虚拟文件夹 / .sort 索引命令体系 ----
check('createVirtualFolder 注册 + view/title nav 入口', titleOf('unidataset.createVirtualFolder') === 'UniData: 新建虚拟文件夹' &&
  viewTitleMenus.some(m => m.command === 'unidataset.createVirtualFolder' && m.group.startsWith('navigation')))
check('rebuildVaultIndex 注册 + sortFolder 右键入口', titleOf('unidataset.rebuildVaultIndex') === 'UniData: 重建 .sort 索引' &&
  ctx0(pkg).some(m => m.command === 'unidataset.rebuildVaultIndex' && m.when.includes('unidataset.sortFolder')))
check('assignVirtualFolder 注册 + item/graphItem 右键入口', titleOf('unidataset.assignVirtualFolder') === 'UniData: 放入虚拟文件夹...' &&
  ctx0(pkg).some(m => m.command === 'unidataset.assignVirtualFolder' && m.when.includes('unidataset.item') && m.when.includes('unidataset.graphItem')))
check('assignVirtualFolder 命令面板隐藏（仅树右键）',
  (pkg.contributes.menus.commandPalette || []).some(m => m.command === 'unidataset.assignVirtualFolder' && m.when === 'false'))

// ---- 5.5b Phase 5：Pointer Kernel 双范式检索 + 解构/复用溯源命令 ----
check('queryPointer 注册（UniData: Pointer 双范式检索 (Cypher / SQL)）',
  titleOf('unidataset.queryPointer') === 'UniData: Pointer 双范式检索 (Cypher / SQL)')
check('queryPointer view/title 入口',
  viewTitleMenus.some(m => m.command === 'unidataset.queryPointer' && m.when.includes('unidataset.datasets')))
check('decomposePointer 注册（UniData: 解构 Pointer 结构与复用溯源 (Decompose / WhereUsed)）',
  titleOf('unidataset.decomposePointer') === 'UniData: 解构 Pointer 结构与复用溯源 (Decompose / WhereUsed)')
check('decomposePointer 右键菜单覆盖数据集项与虚拟文件夹（item/graphItem/legacyItem/virtualFolderItem/sortFolder/virtualFolder）',
  ctx0(pkg).some(m =>
    m.command === 'unidataset.decomposePointer' &&
    m.when.includes('unidataset.item') &&
    m.when.includes('unidataset.graphItem') &&
    m.when.includes('unidataset.legacyItem') &&
    m.when.includes('unidataset.virtualFolderItem') &&
    m.when.includes('unidataset.sortFolder') &&
    m.when.includes('unidataset.virtualFolder')
  ))

// ---- 5.6 分类去 Dataset 后缀 + 聚焦 TableDB/GraphDB ----
const datasetsViewSrc5 = readFileSync(path.join(root, 'src/datasetsView.ts'), 'utf8')
const extensionSrc5 = readFileSync(path.join(root, 'src/extension.ts'), 'utf8')
check('CATEGORY_CONFIG 更新为 TableDB/GraphDB 聚焦命名', datasetsViewSrc5.includes("'TableDB (多维结构化数据表)'") && datasetsViewSrc5.includes("'GraphDB (有向箭图与动力学网络)'"))
check('CATEGORY_CONFIG 保留 CodeVault/PaperVault/DocVault/WebVault/MaterialVault/MixedVault 导出',
  datasetsViewSrc5.includes("'CodeVault (代码仓切片)'") && datasetsViewSrc5.includes("'PaperVault (文献论文)'") &&
  datasetsViewSrc5.includes("'DocVault (知识文档)'") && datasetsViewSrc5.includes("'WebVault (网页快照)'") &&
  datasetsViewSrc5.includes("'MaterialVault (创意素材)'") && datasetsViewSrc5.includes("'MixedVault (混合库)'"))
check('无旧 Dataset 命名残留（TableDataset/GraphDataset/CodeDataset/PaperDataset）',
  !/TableDataset|GraphDataset|CodeDataset|PaperDataset|DocDataset|WebDataset|MaterialDataset|MixedDataSet/.test(datasetsViewSrc5))
check('状态栏与提示统一 UniData 文案', extensionSrc5.includes('UniData · ') && extensionSrc5.includes('UniData Server 离线') && extensionSrc5.includes("'$(database) UniData'"))
check('.sort 虚拟文件夹渲染（sortFolder contextValue + Vault 索引库描述）', datasetsViewSrc5.includes("'unidataset.sortFolder'") && datasetsViewSrc5.includes('Vault 索引库') && datasetsViewSrc5.includes("'unidataset.virtualFolder'"))
check('O(1) 单项读取优先使用 dataset.read，且清理过时 .unimap/datasets 物理路径注释',
  datasetsViewSrc5.includes('api.read({ category, id') &&
  !datasetsViewSrc5.includes('.unimap/datasets/<category>') &&
  !extensionSrc5.includes('.unimap/datasets/literature/papers.json'))

function ctx0(p) { return p.contributes.menus['view/item/context'] }

const cp = pkg.contributes.menus.commandPalette || []
const cpWhen = (id) => cp.find(m => m.command === id)?.when
check('rename 命令面板隐藏（仅树右键）', cpWhen('unidataset.renameDatasetItem') === 'false')
check('delete 命令面板隐藏（仅树右键）', cpWhen('unidataset.deleteDatasetItem') === 'false')
check('save 仅数据集编辑器激活时可见', cpWhen('unidataset.saveDatasetItem') === "activeCustomEditorId == 'unidataset.dataset-editor'")
check('reload 仅数据集编辑器激活时可见', cpWhen('unidataset.reloadDatasetItem') === "activeCustomEditorId == 'unidataset.dataset-editor'")
check('openDynamics 门控：Table/Literature 编辑器中隐藏', cpWhen('unidataset.openDynamics') === "activeCustomEditorId != 'unidataset.dataset-editor' || unidataset.activeKind == 'graph'")

const ctx = pkg.contributes.menus['view/item/context']
check('graphItem 内联动力学模拟入口', ctx.some(m => m.command === 'unidataset.openDynamics' && m.when.includes('unidataset.graphItem') && m.group === 'inline@2'))
check('graphItem 右键菜单入口', ctx.some(m => m.command === 'unidataset.openDynamics' && m.group === '1_modification@2'))
const renameWhen = ctx.find(m => m.command === 'unidataset.renameDatasetItem')?.when
const delWhen = ctx.filter(m => m.command === 'unidataset.deleteDatasetItem').every(m => m.when.includes('unidataset.graphItem'))
check('rename/delete when 覆盖 graphItem', renameWhen.includes('unidataset.graphItem') && delWhen)
check('customEditors *.unidataset 选择器保留', JSON.stringify(pkg.contributes.customEditors).includes('*.unidataset'))
check('keybindings ⌘S/Ctrl+S 绑定保存命令', JSON.stringify(pkg.contributes.keybindings).includes('unidataset.saveDatasetItem'))

// ============================================================
// [6] 实时自动同步 (Auto-Sync)
// ============================================================

console.log('\n[6] 实时自动同步 (Auto-Sync)')

const jsonHtml = buildEditorHtml('json', 'docs', 'DocDataset', 'n0')
const props6 = pkg.contributes.configuration.properties
const datasetEditorSrc = readFileSync(path.join(root, 'src/datasetEditor.ts'), 'utf8')
const dynamicsViewSrc = readFileSync(path.join(root, 'src/dynamicsView.ts'), 'utf8')
const extensionSrc = readFileSync(path.join(root, 'src/extension.ts'), 'utf8')
// ---- 6.0 静态结构：设置注册 / 宿主管线 / flush 触发 / 工具栏开关 ----
check('设置注册 unidataset.autoSync（boolean 默认开）', props6['unidataset.autoSync']?.type === 'boolean' && props6['unidataset.autoSync']?.default === true)
check('设置注册 unidataset.autoSyncDelayMs（默认 500 · 150..10000）', props6['unidataset.autoSyncDelayMs']?.type === 'number' && props6['unidataset.autoSyncDelayMs']?.default === 500 && props6['unidataset.autoSyncDelayMs']?.minimum === 150 && props6['unidataset.autoSyncDelayMs']?.maximum === 10000)
check('datasetEditor init 携带 autoSync 配置 + save-result 回传 seq/auto', datasetEditorSrc.includes('readAutoSyncConfig()') && /save-result', ok: true, savedAt: Date\.now\(\), seq, auto/.test(datasetEditorSrc))
check('extension.ts onDidChangeConfiguration 广播 autoSync 配置', extensionSrc.includes("e.affectsConfiguration('unidataset.autoSync')") && extensionSrc.includes('broadcastAutoSyncConfig()') && extensionSrc.includes('broadcastDynamicsAutoSyncConfig()'))
check('dynamicsView init/save 结果同样携带 autoSync 配置与 seq/auto', dynamicsViewSrc.includes('readAutoSyncConfig()') && /save-result', ok: true, savedAt: Date\.now\(\), seq, auto/.test(dynamicsViewSrc))
check('编辑器 flush 触发（blur/pagehide/visibilitychange）', tableHtml.includes('pagehide') && tableHtml.includes('visibilitychange') && tableHtml.includes("window.addEventListener('blur', flushAutoSync)"))
check('工具栏 #autoSyncToggle（开/关文案）', tableMarkup.includes('id="autoSyncToggle"') && tableHtml.includes('自动同步: 开') && tableHtml.includes('自动同步: 关'))
check('失败退避重试 max(delay×3, 2500ms)', tableHtml.includes('Math.max(autoSyncDelayMs * 3, 2500)') && tableHtml.includes('自动同步失败：'))
check('JSON 未闭合柔和提示（不夺焦不置错）', jsonHtml.includes('JSON 未闭合，待有效后自动同步'))
check('动力学视图 flush + config + seq/auto 配套', dynHtml.includes('pagehide') && dynHtml.includes('visibilitychange') && dynHtml.includes("msg.type === 'config'") && dynHtml.includes('seq: editSeq') && dynHtml.includes('已自动同步 '))

const cellOf = (h, col) => h.byId.body.querySelector(`input.cell[data-r="r1"][data-c="${col}"]`)
const keydownSpace = h => new h.FakeEvent('keydown', { key: ' ', code: 'Space', keyCode: 32, bubbles: true })
const fireInput = h => new h.FakeEvent('input', { bubbles: true })

// ---- 6.1 活动单元格实时自动同步（不退出编辑态） ----
{
  const { h, timers } = runEditorWithTimers('table')
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', autoSync: true, autoSyncDelayMs: 200, data: initTableData } }))
  const cell = cellOf(h, 'c1')
  h.dispatch(cell, keydownSpace(h))
  cell.value = 'live-draft'
  h.dispatch(cell, fireInput(h))
  check('6.1 编辑中 input → dirty 置位并上报宿主', h.posted.some(m => m.type === 'dirty' && m.value === true))
  check('6.1 防抖定时器已调度（500ms 默认被 init 覆写为 200ms）', timers.count() === 1)
  timers.advance()
  const autoSave = h.posted.find(m => m.type === 'save')
  check('6.1 定时到点发出自动保存（auto=true + seq=1）', !!autoSave && autoSave.auto === true && autoSave.seq === 1)
  check('6.1 自动保存载荷含活动格 live draft（非破坏 overlay）', autoSave?.data?.rows?.[0]?.cells?.c1 === 'live-draft')
  check('6.1 自动保存不退出编辑态（readOnly=false + editing 类）', cell.readOnly === false && cell.classList.contains('editing'))
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'save-result', ok: true, savedAt: Date.now(), seq: 1, auto: true } }))
  check('6.1 save-result(seq=1) 清 dirty 并提示已自动同步', [...h.posted].reverse().find(m => m.type === 'dirty')?.value === false && h.byId.status.textContent.includes('已自动同步'))
  check('6.1 保存后编辑态依旧保持', cell.readOnly === false && cell.classList.contains('editing'))
}

// ---- 6.2 在途竞态：保存期间继续编辑 → 追补同步 ----
{
  const { h, timers } = runEditorWithTimers('table')
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', autoSync: true, autoSyncDelayMs: 200, data: initTableData } }))
  const cell = cellOf(h, 'c1')
  h.dispatch(cell, keydownSpace(h))
  cell.value = 'v-one'
  h.dispatch(cell, fireInput(h))
  timers.advance() // 发出 save seq=1（在途）
  // 在途期间第二次编辑（seq=2）
  cell.value = 'v-two'
  h.dispatch(cell, fireInput(h))
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'save-result', ok: true, savedAt: Date.now(), seq: 1, auto: true } }))
  check('6.2 在途回执(seq=1)后 dirty 保持 true（未被误清）', ![...h.posted].some(m => m.type === 'dirty' && m.value === false))
  check('6.2 追补同步已调度（50ms 快速跟进）', timers.count() === 1)
  timers.advance()
  const saves = h.posted.filter(m => m.type === 'save')
  check('6.2 追补 save(seq=2) 发出且携带最新草稿', saves.length === 2 && saves[1].seq === 2 && saves[1].data.rows[0].cells.c1 === 'v-two')
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'save-result', ok: true, savedAt: Date.now(), seq: 2, auto: true } }))
  check('6.2 最终回执(seq=2) 清 dirty=false', [...h.posted].reverse().find(m => m.type === 'dirty')?.value === false)
}

// ---- 6.3 autoSync 关闭：只标脏不自动保存，手动保存不受影响 ----
{
  const { h, timers } = runEditorWithTimers('table')
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', autoSync: false, autoSyncDelayMs: 200, data: initTableData } }))
  const cell = cellOf(h, 'c1')
  h.dispatch(cell, keydownSpace(h))
  cell.value = 'manual-only'
  h.dispatch(cell, fireInput(h))
  check('6.3 关闭时编辑仍标脏', h.posted.some(m => m.type === 'dirty' && m.value === true))
  check('6.3 关闭时不调度自动同步定时器', timers.count() === 0)
  timers.advance()
  check('6.3 推进时钟不产生自动 save', !h.posted.some(m => m.type === 'save'))
  h.dispatch(h.byId.saveBtn, new h.FakeEvent('click', { bubbles: true }))
  const manual = h.posted.find(m => m.type === 'save')
  check('6.3 saveBtn 手动保存照常（auto=false）', !!manual && manual.auto === false && manual.data.rows[0].cells.c1 === 'manual-only')
  // config 消息热切换 + 工具栏开关同效
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'save-result', ok: true, savedAt: Date.now(), seq: manual.seq, auto: false } }))
  h.dispatch(h.byId.autoSyncToggle, new h.FakeEvent('click', { bubbles: true }))
  check('6.3 #autoSyncToggle 点击切换文案', h.byId.autoSyncToggle.textContent === '自动同步: 开')
}

// ---- 6.4 切走即冲（window blur 立即 flush） ----
{
  const { h, timers } = runEditorWithTimers('table')
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', autoSync: true, autoSyncDelayMs: 10000, data: initTableData } }))
  h.byId.name.value = '改名了'
  h.dispatch(h.byId.name, fireInput(h))
  check('6.4 长防抖下定时器待发', timers.count() === 1)
  h.dispatch(h.win, new h.FakeEvent('blur'))
  const flushSave = h.posted.find(m => m.type === 'save')
  check('6.4 window blur 立即 flush 出 save（不等 10s）', !!flushSave && flushSave.auto === true && flushSave.data.name === '改名了')
  check('6.4 flush 取消了待发定时器', timers.count() === 0)
  h.dom.hidden = true
  h.dispatch(h.dom, new h.FakeEvent('visibilitychange'))
  check('6.4 visibilitychange(hidden) 无脏改动时不重复 save', h.posted.filter(m => m.type === 'save').length === 1)
}

// ---- 6.5 JSON 回退：未闭合柔和提示，有效后自动补发 ----
{
  const { h, timers } = runEditorWithTimers('json', 'docs')
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', autoSync: true, autoSyncDelayMs: 200, data: { name: 'J', a: 1 } } }))
  const ta = h.dom.getElementById('jsonEditor')
  check('6.5 #jsonEditor textarea 已渲染', !!ta)
  ta.value = '{"a": 1'
  h.dispatch(ta, fireInput(h))
  timers.advance()
  check('6.5 JSON 未闭合不自动保存、不置 saving', !h.posted.some(m => m.type === 'save'))
  check('6.5 JSON 未闭合柔和提示', h.byId.status.textContent.includes('JSON 未闭合，待有效后自动同步'))
  ta.value = '{"a": 2}'
  h.dispatch(ta, fireInput(h))
  timers.advance()
  const jsonSave = h.posted.find(m => m.type === 'save')
  check('6.5 JSON 有效后自动补发且载荷已解析', !!jsonSave && jsonSave.data.a === 2 && jsonSave.auto === true)
}

// ---- 6.6 失败退避重试 ----
{
  const { h, timers } = runEditorWithTimers('table')
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', autoSync: true, autoSyncDelayMs: 200, data: initTableData } }))
  h.byId.name.value = 'retry-me'
  h.dispatch(h.byId.name, fireInput(h))
  timers.advance()
  check('6.6 首次自动保存已发出', h.posted.filter(m => m.type === 'save').length === 1)
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'save-result', ok: false, error: '网络错误', seq: 1, auto: true } }))
  check('6.6 失败保持脏态 + 错误提示', h.byId.status.textContent.includes('自动同步失败：网络错误') && ![...h.posted].some(m => m.type === 'dirty' && m.value === false))
  check('6.6 退避重试定时器已调度', timers.count() === 1)
  timers.advance()
  check('6.6 重试再次发出自动保存', h.posted.filter(m => m.type === 'save').length === 2 && h.posted.filter(m => m.type === 'save')[1].auto === true)
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'save-result', ok: true, savedAt: Date.now(), seq: 1, auto: true } }))
  check('6.6 重试成功后清脏', [...h.posted].reverse().find(m => m.type === 'dirty')?.value === false)
}

// ============================================================
// [7] Phase M3 收敛：旧桶归档折叠 + UniMaterials 迁移接线 + 文献卡片墙兼容
// ============================================================

console.log('\n[7] Phase M3 收敛与文献卡片墙兼容')
check('侧边栏移除顶层 literatureCategory，收敛为 legacyArchiveGroup + legacyItem',
  !datasetsViewSrc.includes("'unidataset.literatureCategory'") &&
  datasetsViewSrc.includes("'unidataset.legacyArchiveGroup'") &&
  datasetsViewSrc.includes("'unidataset.legacyItem'") &&
  datasetsViewSrc.includes('旧桶归档（已迁至 UniMaterials）'))
check('extension.ts 移除启动期 Zotero 自动同步，旧入口跳转提示 UniMaterials',
  !extensionSrc.includes('maybeAutoSyncZoteroOnStartup') &&
  extensionSrc.includes('unimaterials.openWorkbench'))
check('migrateToUniMaterials 命令调用 materials.migrateLegacyDatasets({ categories: [\'literature\', \'web\', \'materials\'] })',
  extensionSrc.includes('materials.migrateLegacyDatasets') &&
  extensionSrc.includes("'literature', 'web', 'materials'") &&
  extensionSrc.includes('unimaterials.openWorkbench'))
check('WS 广播监听 syncZotero → literature/papers 联动刷新保留', extensionSrc.includes("ev.method === 'syncZotero'") && extensionSrc.includes("isZoteroSync ? 'literature' : null") && extensionSrc.includes("isZoteroSync ? 'papers' : null"))
check('文献卡片墙：搜索过滤 + 点击展开摘要（只读检视保留）', litHtml.includes('搜索过滤') && litHtml.includes('renderPapersList') && litHtml.includes('toggleAbstract') && litHtml.includes('paper-expand-hint'))
check('payload.papers 集合呈现 + 单篇摘录字段双兼容', litHtml.includes('data.payload && isArray(data.payload.papers)') && litHtml.includes('文献标题') && litHtml.includes('原文摘录'))
check('编辑器内同步入口 limit 5000（datasetEditor handleSyncZotero）', datasetEditorSrc.includes('syncZotero') && datasetEditorSrc.includes('limit: 5000'))

// ============================================================
// [8] meta 包装载荷兜底（Zotero papers 集合：meta.id / meta.title）
// ============================================================

console.log('\n[8] meta 包装载荷兜底（extractDatasetId / applyData meta.title）')
const dvJs = transformSync(datasetsViewSrc, { loader: 'ts' }).code
const fnMatch = /function extractDatasetId\([\s\S]*?\n\}/.exec(dvJs)
const extractDatasetId = fnMatch ? vm.runInNewContext(`(${fnMatch[0]})`) : null
check('extractDatasetId 导出且可独立执行', typeof extractDatasetId === 'function')
check("extractDatasetId 解析 meta.id === 'papers'", extractDatasetId?.({ meta: { id: 'papers', title: 'Zotero 文献库' }, payload: { papers: [] } }) === 'papers')
check('extractDatasetId 顶层 id 优先', extractDatasetId?.({ id: 'uuid-1', meta: { id: 'papers' } }) === 'uuid-1')
check('extractDatasetId 双缺省空串兜底', extractDatasetId?.({ name: 'n' }) === '')
check('loadDataset 经 extractDatasetId 精确匹配', datasetsViewSrc.includes('extractDatasetId(x) === id'))
check("listCategoryItems 经 extractDatasetId（'(unknown)' 兜底）", datasetsViewSrc.includes("extractDatasetId(obj) || '(unknown)'"))
check('takenDatasetNames 经 extractDatasetId 排除自身', /^ {8}const id = extractDatasetId\(obj\)$/m.test(datasetsViewSrc))

{
  const { h } = runEditorWithTimers('literature', 'literature')
  const papersPayload = {
    meta: { id: 'papers', title: 'Zotero 文献库', updatedAt: 1 },
    payload: { papers: [{ title: 'P1', creators: ['甲'], year: 2026, abstract: '摘要' }] },
  }
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', data: papersPayload } }))
  check("applyData 解析 meta.title === 'Zotero 文献库'", h.byId.name.value === 'Zotero 文献库')
  check('文献卡片墙正常渲染（搜索过滤 + 篇数统计）', h.byId.body.textContent.includes('搜索过滤') && h.byId.body.textContent.includes('1 篇'))
  h.byId.name.value = '我的文献库'
  h.dispatch(h.byId.name, fireInput(h))
  h.dispatch(h.byId.saveBtn, new h.FakeEvent('click', { bubbles: true }))
  const ps = [...h.posted].reverse().find(m => m.type === 'save')
  check('保存载荷同步 meta.title（meta.id/payload.papers 不破坏）',
    ps?.data?.meta?.title === '我的文献库' && ps?.data?.meta?.id === 'papers' && ps?.data?.payload?.papers?.length === 1)
  check('保存消息 name 字段同步顶栏标题', ps?.name === '我的文献库')
}

// ============================================================
// [9] PaperVault 分页浏览（>100 篇整库分页，不再只显示 top100）
// ============================================================

console.log('\n[9] PaperVault 分页浏览')
check('分页控件静态注入（页大小 select + 首页/上一页/下一页/末页 + 汇总）',
  litHtml.includes('lit-pager') && litHtml.includes('lit-page-size') && litHtml.includes("'首页'") &&
  litHtml.includes("'上一页'") && litHtml.includes("'下一页'") && litHtml.includes("'末页'") &&
  litHtml.includes('lit-page-info') && litHtml.includes('lit-page-summary'))
check('页大小档位 20/50/100/200（默认 50）', litHtml.includes('var LIT_PAGE_SIZES = [20, 50, 100, 200];') && litHtml.includes('var litPageSize = 50;'))
check('搜索重置回第 1 页', litHtml.includes('litPage = 1; // 搜索词变化重置回第 1 页'))

{
  // 130 篇文献（>100）：默认每页 50 → 3 页（50/50/30）
  const { h } = runEditorWithTimers('literature', 'literature')
  const papers = Array.from({ length: 130 }, (_, i) => ({ title: `论文 ${i + 1}`, creators: [`作者${i}`], year: 2020 + (i % 6) }))
  const papersPayload = {
    meta: { id: 'papers', title: 'Zotero 文献库', updatedAt: 1 },
    payload: { papers },
  }
  h.dispatch(h.win, new h.FakeEvent('message', { data: { type: 'init', data: papersPayload } }))
  const body = h.byId.body
  const cardCount = () => body.querySelectorAll('.paper-card').length
  const summaryText = () => (body.querySelector('.lit-page-summary') || {})._text || ''
  const pageText = () => (body.querySelector('.lit-page-info') || {})._text || ''
  const navOf = (label) => body.querySelectorAll('.lit-nav').find(b => b.textContent === label)
  const pagerText = () => body.textContent

  check('130 篇全量载入（顶部统计含 130 篇）', pagerText().includes('130 篇'))
  check('默认每页 50：第 1 页渲染 50 张卡片', cardCount() === 50)
  check('汇总显示 1–50', summaryText().includes('共 130 篇 · 显示 1–50'))
  check('页码指示 第 1 / 3 页', pageText() === '第 1 / 3 页')

  // 首页按钮在首页禁用
  check('首页/上一页在第 1 页禁用', navOf('首页').disabled === true && navOf('上一页').disabled === true)

  // 下一页 → 第 2 页（51–100）
  h.dispatch(navOf('下一页'), new h.FakeEvent('click', { bubbles: true }))
  check('下一页 → 第 2 页渲染 50 张卡片', cardCount() === 50)
  check('汇总显示 51–100', summaryText().includes('显示 51–100') && pageText() === '第 2 / 3 页')

  // 末页 → 第 3 页（101–130，仅 30 张）
  h.dispatch(navOf('末页'), new h.FakeEvent('click', { bubbles: true }))
  check('末页 → 第 3 页渲染 30 张卡片', cardCount() === 30)
  check('汇总显示 101–130 + 末页禁用', summaryText().includes('显示 101–130') && navOf('末页').disabled === true && navOf('下一页').disabled === true)

  // 首页 → 回到第 1 页
  h.dispatch(navOf('首页'), new h.FakeEvent('click', { bubbles: true }))
  check('首页 → 回到第 1 页', pageText() === '第 1 / 3 页' && cardCount() === 50)

  // 页大小切换为 100 → 第 1 页 100 张
  const sizeSel = body.querySelector('.lit-pager select')
  check('页大小 select 存在且值为 50', !!sizeSel && sizeSel.value === '50')
  sizeSel.value = '100'
  h.dispatch(sizeSel, new h.FakeEvent('change', { bubbles: true }))
  check('页大小 100 → 单页渲染 100 张（第 1 / 2 页）', cardCount() === 100 && pageText() === '第 1 / 2 页')

  // 搜索过滤覆盖全库并重置页码（在第 2 页状态下搜索）
  h.dispatch(navOf('下一页'), new h.FakeEvent('click', { bubbles: true }))
  const searchInput = body.querySelector('input')
  check('搜索输入框存在', !!searchInput)
  searchInput.value = '论文 12'
  h.dispatch(searchInput, new h.FakeEvent('input', { bubbles: true }))
  check('搜索重置回第 1 页 + 匹配计数（匹配篇数 < 页大小 → 单页）',
    pageText() === '第 1 / 1 页' && summaryText().includes('共 130 篇（匹配') && cardCount() < 50)
}

// ============================================================
// [10] TableDB UniOffice 伴侣栏（协议 URI 徽标 / 活块引用 / .xlsx 导出）
// ============================================================

console.log('\n[10] TableDB UniOffice 伴侣栏')
{
  const { h } = runEditorWithTimers('table')
  h.dispatch(h.win, new h.FakeEvent('message', {
    data: {
      type: 'init',
      id: 'kpi_q4',
      readonlyLegacy: false,
      data: {
        id: 'kpi_q4',
        name: 'Q4 指标表',
        columns: [{ id: 'c1', name: '指标' }, { id: 'c2', name: '数值' }],
        rows: [{ id: 'r1', cells: { c1: 'QPS', c2: '12500' } }],
      },
    },
  }))
  const uriBadge = h.dom.getElementById('tableUriBadge')
  const copyBtn = h.dom.getElementById('copyLiveRefBtn')
  const xlsxBtn = h.dom.getElementById('exportXlsxBtn')
  check('TableDB 显示协议 URI 徽标 unidataset://tables/kpi_q4', !!uriBadge && uriBadge.textContent === 'unidataset://tables/kpi_q4')
  check('TableDB 注入「复制 UniOffice 活块引用」与「导出至 UniOffice (.xlsx)」按钮',
    !!copyBtn && copyBtn.textContent.includes('复制 UniOffice 活块引用') &&
    !!xlsxBtn && xlsxBtn.textContent.includes('导出至 UniOffice (.xlsx)'))
  h.dispatch(copyBtn, new h.FakeEvent('click', { bubbles: true }))
  const copyMsg = h.posted.find(m => m.type === 'copy-live-ref')
  check('点击活块引用按钮上报 copy-live-ref', !!copyMsg && copyMsg.id === 'kpi_q4' && copyMsg.name === 'Q4 指标表')
  h.dispatch(xlsxBtn, new h.FakeEvent('click', { bubbles: true }))
  const xlsxMsg = h.posted.find(m => m.type === 'export-xlsx')
  check('点击导出 .xlsx 按钮上报 export-xlsx 并携带表数据', !!xlsxMsg && xlsxMsg.id === 'kpi_q4' && xlsxMsg.data?.rows?.length === 1)
}

// ============================================================
// [11] SQL / openCypher 查询控制台安全与 DOM 行为
// ============================================================

console.log('\n[11] SQL / openCypher 查询控制台安全与 DOM 行为')
{
  const qcMarkup = markupOf(qcHtml)
  check('queryConsoleHtml 包含严格 CSP 与 nonce',
    qcHtml.includes("default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-qc_nonce_01'") &&
    qcHtml.includes('<script nonce="qc_nonce_01">'))
  check('queryConsoleHtml 零内联事件处理器 (on*=)', !/\son[a-z]+\s*=/i.test(qcMarkup))
  check('queryConsoleHtml XSS 转义：恶意 nonce 被转义', !buildQueryConsoleHtml('"><script>alert(1)</script>').includes('<script>alert(1)'))
  check('queryConsoleHtml 包含 SQL / openCypher 模式切换与 3 组快捷示例',
    qcMarkup.includes('SQL (只读 SELECT)') &&
    qcMarkup.includes('openCypher (图谱 MATCH)') &&
    QUERY_CONSOLE_PRESETS.some(p => p.label === '列出 Pointer 节点') &&
    QUERY_CONSOLE_PRESETS.some(p => p.label === '统计 TableDB 索引') &&
    QUERY_CONSOLE_PRESETS.some(p => p.mode === 'cypher' && p.query.includes('MATCH (a)-[r]->(b)')))

  // VM 执行 queryConsoleHtml 行为校验
  const posted = []
  const listeners = new Map()
  const FakeEl = function (tag) {
    this.tagName = String(tag).toLowerCase()
    this.children = []
    this.attributes = {}
    this.className = ''
    this._text = ''
    this.disabled = false
    this.value = ''
    this._listeners = {}
  }
  FakeEl.prototype.appendChild = function (c) { c.parentNode = this; this.children.push(c); return c }
  FakeEl.prototype.setAttribute = function (k, v) { this.attributes[k] = String(v) }
  FakeEl.prototype.getAttribute = function (k) { return this.attributes[k] ?? null }
  FakeEl.prototype.addEventListener = function (t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn) }
  FakeEl.prototype.focus = function () {}
  Object.defineProperty(FakeEl.prototype, 'textContent', {
    get() { return this._text + this.children.map(c => c.textContent).join('') },
    set(v) { this.children = []; this._text = String(v ?? '') },
  })
  const emitEl = (el, t, ev = {}) => { for (const fn of (el._listeners[t] || [])) fn({ preventDefault() {}, ...ev }) }

  const qcById = {}
  for (const id of ['modeSqlBtn', 'modeCypherBtn', 'limitInput', 'runBtn', 'status', 'queryInput', 'saveAsTableBtn', 'copyLiveBlockBtn', 'savedUriBadge', 'resultMeta', 'resultHost']) {
    qcById[id] = new FakeEl(id === 'queryInput' ? 'textarea' : id === 'limitInput' ? 'input' : 'div')
  }
  qcById.queryInput.value = QUERY_CONSOLE_PRESETS[0].query
  qcById.limitInput.value = '200'
  const presetEls = QUERY_CONSOLE_PRESETS.map(p => {
    const b = new FakeEl('button')
    b.setAttribute('data-preset-id', p.id)
    return b
  })
  const qcDoc = {
    getElementById: (id) => qcById[id] || null,
    querySelectorAll: (sel) => (sel === '.preset-btn' ? presetEls : []),
    createElement: (tag) => new FakeEl(tag),
  }
  const qcWin = {
    addEventListener: (t, fn) => { (listeners.get(t) || listeners.set(t, []).get(t)).push(fn) },
  }
  const qcScript = /<script nonce="qc_nonce_01">\s*([\s\S]*?)\s*<\/script>/.exec(qcHtml)[1]
  vm.runInContext(qcScript, vm.createContext({
    acquireVsCodeApi: () => ({ postMessage: m => posted.push(m) }),
    document: qcDoc,
    window: qcWin,
    console: { log() {}, error() {}, warn() {} },
  }))

  // 点击 openCypher 示例并 Ctrl+Enter 运行
  emitEl(presetEls[2], 'click')
  check('点击图谱示例切换到 cypher 模式并填充 MATCH 语句',
    qcById.modeCypherBtn.className.includes('active') && qcById.queryInput.value.includes('MATCH (a)-[r]->(b)'))
  emitEl(qcById.queryInput, 'keydown', { ctrlKey: true, key: 'Enter' })
  check('Ctrl+Enter 发出 run-query 消息', posted[0]?.type === 'run-query' && posted[0]?.mode === 'cypher')

  // 宿主返回查询结果
  for (const fn of (listeners.get('message') || [])) {
    fn({
      data: {
        type: 'query-result',
        ok: true,
        result: {
          mode: 'cypher',
          columns: ['a.id', 'a.label'],
          rows: [['ptr:1', '<script>xss</script>']],
          rowCount: 1,
          durationMs: 3,
        },
      },
    })
  }
  check('查询结果渲染表格并启用存为 TableDB / 复制活块引用按钮',
    qcById.resultHost.children[0]?.tagName === 'table' &&
    qcById.saveAsTableBtn.disabled === false &&
    qcById.copyLiveBlockBtn.disabled === false &&
    qcById.resultMeta.textContent.includes('CYPHER · 1 行 · 3 ms'))

  emitEl(qcById.saveAsTableBtn, 'click')
  check('点击存为 TableDB 发出 save-as-table 消息',
    posted.some(m => m.type === 'save-as-table' && m.columns[0] === 'a.id' && m.rows.length === 1))

  for (const fn of (listeners.get('message') || [])) {
    fn({ data: { type: 'saved-table', ok: true, id: 'graph_nodes', name: '图谱节点', protocolUri: 'unidataset://tables/graph_nodes' } })
  }
  check('保存成功后显示协议徽标 unidataset://tables/graph_nodes',
    qcById.savedUriBadge.textContent === 'unidataset://tables/graph_nodes' &&
    qcById.savedUriBadge.className.includes('visible'))

  emitEl(qcById.copyLiveBlockBtn, 'click')
  check('点击复制 UniOffice 活块引用携带已保存 id',
    posted.some(m => m.type === 'copy-live-block' && m.id === 'graph_nodes' && m.name === '图谱节点'))
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECKS FAILED'}`)
process.exit(failures === 0 ? 0 : 1)
