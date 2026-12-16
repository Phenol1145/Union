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

function decodeEntities(raw) {
  return String(raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

class FakeClassList {
  constructor(el) {
    this.el = el
    this.set = new Set()
  }
  syncFromString(str) {
    this.set = new Set(String(str || '').split(/\s+/).filter(Boolean))
  }
  _syncToEl() {
    this.el._className = Array.from(this.set).join(' ')
  }
  add(...names) {
    for (const n of names) {
      if (n) this.set.add(n)
    }
    this._syncToEl()
  }
  remove(...names) {
    for (const n of names) this.set.delete(n)
    this._syncToEl()
  }
  toggle(name, force) {
    if (force === true) {
      this.set.add(name)
      this._syncToEl()
      return true
    }
    if (force === false) {
      this.set.delete(name)
      this._syncToEl()
      return false
    }
    if (this.set.has(name)) {
      this.set.delete(name)
      this._syncToEl()
      return false
    }
    this.set.add(name)
    this._syncToEl()
    return true
  }
  contains(name) {
    return this.set.has(name)
  }
}

class FakeElement {
  constructor(tagName, ownerDoc, namespaceURI = 'http://www.w3.org/1999/xhtml') {
    this.tagName = String(tagName || 'div').toUpperCase()
    this.nodeName = String(tagName || 'div')
    this.namespaceURI = namespaceURI
    this.ownerDocument = ownerDoc
    this.attributes = new Map()
    this.children = []
    this.parentNode = null
    this.style = {}
    this.listeners = new Map()
    this._className = ''
    this.classList = new FakeClassList(this)
    this._textContent = ''
    this._value = undefined
    this.checked = false
    this.selected = false
    this.title = ''
    this.colSpan = 1
    this.focused = false
  }

  get id() {
    return this.attributes.get('id') || ''
  }
  set id(v) {
    this.setAttribute('id', v)
  }

  get className() {
    return this._className
  }
  set className(v) {
    this._className = String(v || '')
    this.classList.syncFromString(this._className)
  }

  get firstChild() {
    return this.children[0] || null
  }

  get textContent() {
    if (this.children.length === 0) return this._textContent
    return this._textContent + this.children.map((c) => c.textContent).join('')
  }
  set textContent(v) {
    this.children = []
    this._textContent = String(v ?? '')
  }

  get value() {
    if (this.tagName === 'SELECT') {
      if (this._value !== undefined) return this._value
      const sel = this.children.find((c) => c.selected)
      if (sel) return sel.value
      return this.children[0] ? this.children[0].value : ''
    }
    return this._value !== undefined ? this._value : (this.attributes.get('value') || '')
  }
  set value(v) {
    this._value = String(v ?? '')
    if (this.tagName === 'SELECT') {
      for (const opt of this.children) {
        opt.selected = opt.value === this._value
      }
    }
  }

  setAttribute(k, v) {
    const key = String(k)
    const val = String(v)
    this.attributes.set(key, val)
    if (key === 'class') {
      this.className = val
    } else if (key === 'value' && this._value === undefined) {
      this._value = val
    } else if (key === 'checked') {
      this.checked = true
    }
  }

  getAttribute(k) {
    const key = String(k)
    if (key === 'class') return this._className
    return this.attributes.has(key) ? this.attributes.get(key) : null
  }

  removeAttribute(k) {
    this.attributes.delete(String(k))
  }

  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.children.push(child)
    return child
  }

  removeChild(child) {
    const idx = this.children.indexOf(child)
    if (idx !== -1) {
      this.children.splice(idx, 1)
      child.parentNode = null
    }
    return child
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this)
  }

  focus() {
    this.focused = true
  }

  select() {}

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 1000, height: 800 }
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(fn)
  }

  dispatchEvent(ev) {
    const eventObj = Object.assign(
      {
        type: '',
        target: this,
        currentTarget: this,
        defaultPrevented: false,
        _stopped: false,
        preventDefault() {
          this.defaultPrevented = true
        },
        stopPropagation() {
          this._stopped = true
        },
      },
      ev || {},
    )
    if (!eventObj.target) eventObj.target = this

    let cur = this
    while (cur && !eventObj._stopped) {
      eventObj.currentTarget = cur
      const list = cur.listeners.get(eventObj.type) || []
      for (const fn of list.slice()) {
        fn.call(cur, eventObj)
      }
      cur = cur.parentNode
    }
    if (!eventObj._stopped && this.ownerDocument) {
      this.ownerDocument._dispatchToDocAndWin(eventObj)
    }
    return !eventObj.defaultPrevented
  }

  matchesSelector(sel) {
    const s = sel.trim()
    if (!s) return false
    if (s.startsWith('#')) return this.id === s.slice(1)
    if (s.startsWith('.')) return this.classList.contains(s.slice(1))
    const attrEq = /^\[([a-zA-Z0-9_-]+)=["']([^"']*)["']\]$/.exec(s)
    if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2]
    const attrPresence = /^\[([a-zA-Z0-9_-]+)\]$/.exec(s)
    if (attrPresence) return this.getAttribute(attrPresence[1]) !== null
    return this.nodeName.toLowerCase() === s.toLowerCase()
  }

  querySelectorAll(selector) {
    const parts = String(selector).split(',').map((p) => p.trim()).filter(Boolean)
    const out = []
    const walk = (node) => {
      for (const ch of node.children) {
        if (parts.some((p) => ch.matchesSelector(p))) out.push(ch)
        walk(ch)
      }
    }
    walk(this)
    return out
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null
  }
}

class FakeDocument {
  constructor() {
    this.readyState = 'complete'
    this.listeners = new Map()
    this.winListeners = new Map()
    this.body = new FakeElement('body', this)
  }

  _dispatchToDocAndWin(eventObj) {
    const docList = this.listeners.get(eventObj.type) || []
    for (const fn of docList.slice()) {
      if (eventObj._stopped) break
      fn.call(this, eventObj)
    }
    const winList = this.winListeners.get(eventObj.type) || []
    for (const fn of winList.slice()) {
      if (eventObj._stopped) break
      fn.call(null, eventObj)
    }
  }

  createElement(tag) {
    return new FakeElement(tag, this)
  }

  createElementNS(ns, tag) {
    return new FakeElement(tag, this, ns)
  }

  getElementById(id) {
    const walk = (node) => {
      if (node.id === id) return node
      for (const ch of node.children) {
        const hit = walk(ch)
        if (hit) return hit
      }
      return null
    }
    return walk(this.body)
  }

  querySelectorAll(selector) {
    return this.body.querySelectorAll(selector)
  }

  querySelector(selector) {
    return this.body.querySelector(selector)
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(fn)
  }
}

function hydrateDomFromHtml(html) {
  const doc = new FakeDocument()
  const bodyMatch = /<body>([\s\S]*)<\/body>/i.exec(html)
  const bodyMarkup = (bodyMatch ? bodyMatch[1] : html).replace(/<script[\s\S]*?<\/script>/gi, '')
  const voidTags = new Set([
    'meta', 'link', 'img', 'input', 'br', 'hr', 'source', 'track', 'wbr', 'area', 'base', 'col', 'embed', 'param',
  ])
  const stack = [doc.body]
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*?)(\/?)>/g
  let lastIndex = 0
  let m
  while ((m = tagRe.exec(bodyMarkup)) !== null) {
    const textChunk = bodyMarkup.slice(lastIndex, m.index)
    if (textChunk.trim() && stack.length > 0) {
      const top = stack[stack.length - 1]
      if (top.children.length === 0) top._textContent += decodeEntities(textChunk.trim())
    }
    lastIndex = tagRe.lastIndex

    const full = m[0]
    const tag = m[1].toLowerCase()
    const attrStr = m[2] || ''
    const selfClosing = m[3] === '/'

    if (full.startsWith('</')) {
      if (stack.length > 1) stack.pop()
      continue
    }

    const el = doc.createElement(tag)
    const attrRe = /([a-zA-Z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g
    let am
    while ((am = attrRe.exec(attrStr)) !== null) {
      const aName = am[1]
      const aVal = am[2] !== undefined ? am[2] : (am[3] !== undefined ? am[3] : '')
      if (aName === 'style') {
        for (const decl of aVal.split(';')) {
          const idx = decl.indexOf(':')
          if (idx !== -1) {
            const prop = decl.slice(0, idx).trim()
            const val = decl.slice(idx + 1).trim()
            if (prop) el.style[prop] = val
          }
        }
      } else {
        el.setAttribute(aName, decodeEntities(aVal))
      }
    }

    stack[stack.length - 1].appendChild(el)
    if (!selfClosing && !voidTags.has(tag)) {
      stack.push(el)
    }
  }
  return doc
}

function mountWebviewHtml(html) {
  const doc = hydrateDomFromHtml(html)
  const scriptMatch = /<script[^>]*>([\s\S]*?)<\/script>/i.exec(html)
  assert.ok(scriptMatch && scriptMatch[1], 'expected inline script block')
  const posted = []
  const errors = []

  const windowObj = {
    addEventListener(type, fn) {
      if (!doc.winListeners.has(type)) doc.winListeners.set(type, [])
      doc.winListeners.get(type).push(fn)
    },
    dispatchEvent(ev) {
      const list = doc.winListeners.get(ev.type) || []
      for (const fn of list.slice()) fn.call(windowObj, ev)
    },
  }

  const sandbox = {
    document: doc,
    window: windowObj,
    navigator: { clipboard: { writeText: async () => {} } },
    acquireVsCodeApi: () => ({
      postMessage: (msg) => posted.push(msg),
    }),
    setTimeout,
    clearTimeout,
    console,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Date,
    RegExp,
    Error,
    isNaN,
  }
  sandbox.window.setTimeout = setTimeout
  sandbox.window.clearTimeout = clearTimeout

  try {
    vm.runInNewContext(scriptMatch[1], sandbox, { filename: 'webview-inline.js' })
  } catch (err) {
    errors.push(err)
    throw err
  }

  return {
    doc,
    windowObj,
    posted,
    errors,
    sendMessage(data) {
      windowObj.dispatchEvent({ type: 'message', data })
    },
    click(id) {
      const el = doc.getElementById(id)
      assert.ok(el, `element #${id} not found`)
      el.dispatchEvent({ type: 'click' })
    },
  }
}

let tempDir
let buildSidebarHtml
let buildStudioHtml

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unidesign-interaction-'))
  await build({
    entryPoints: [
      path.join(root, 'src', 'sidebarHtml.ts'),
      path.join(root, 'src', 'studioHtml.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir: tempDir,
    logLevel: 'silent',
  })
  ;({ buildSidebarHtml } = require(path.join(tempDir, 'sidebarHtml.js')))
  ;({ buildStudioHtml } = require(path.join(tempDir, 'studioHtml.js')))
})

after(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('UniDesign Studio & Sidebar Webview Interactions', () => {
  it('auto-creates board and persists shape when clicking + Rect with activeBoard === null', () => {
    const html = buildStudioHtml('nonce-test-1', 'vscode-webview://studio')
    const env = mountWebviewHtml(html)

    assert.equal(env.posted[0].type, 'ready')

    env.sendMessage({
      type: 'state',
      connected: true,
      serverUrl: 'http://127.0.0.1:47290',
      files: [],
      pages: [],
      boards: [],
      activeFileId: '',
      activePageId: '',
      activeBoardId: '',
      activeBoard: null,
      tokenSets: [],
      components: [],
      imageMaterials: [],
      fontMaterials: [],
    })

    const starter = env.doc.getElementById('canvasStarterOverlay')
    assert.equal(starter.style.display, 'flex')

    env.click('btnAddRect')

    const autoMsg = env.posted.find((m) => m.type === 'autoCreateBoardAndNodes')
    assert.ok(autoMsg, 'expected autoCreateBoardAndNodes message')
    assert.equal(autoMsg.nodes.length, 1)
    assert.equal(autoMsg.nodes[0].type, 'rect')

    assert.equal(starter.style.display, 'none')
    const renderHost = env.doc.getElementById('svgRenderHost')
    assert.equal(renderHost.querySelectorAll('[data-node-id]').length, 1)
    assert.equal(env.doc.getElementById('layerTreeList').querySelectorAll('.layer-row').length, 1)
  })

  it('creates starter wireframe composition from #btnStarterWireframe when activeBoard is null', () => {
    const html = buildStudioHtml('nonce-test-2', 'vscode-webview://studio')
    const env = mountWebviewHtml(html)
    env.sendMessage({
      type: 'state',
      connected: true,
      files: [],
      pages: [],
      boards: [],
      activeBoard: null,
      tokenSets: [],
      components: [],
    })

    env.click('btnStarterWireframe')
    const autoMsg = env.posted.find((m) => m.type === 'autoCreateBoardAndNodes')
    assert.ok(autoMsg, 'expected autoCreateBoardAndNodes from starter wireframe')
    assert.ok(autoMsg.nodes.length >= 4, 'expected multiple starter shapes')
    assert.ok(env.doc.getElementById('svgRenderHost').querySelectorAll('[data-node-id]').length >= 4)
  })

  it('switches to Draw Rect tool, draws live rubber-band preview, creates shape, drag-moves, and corner-resizes', () => {
    const html = buildStudioHtml('nonce-test-3', 'vscode-webview://studio')
    const env = mountWebviewHtml(html)

    env.sendMessage({
      type: 'state',
      connected: true,
      files: [{ id: 'f1', name: 'Design System' }],
      pages: [{ id: 'p1', fileId: 'f1', name: 'Page 1' }],
      boards: [{ id: 'b1', fileId: 'f1', pageId: 'p1', name: 'Board 1', width: 800, height: 600, nodes: [] }],
      activeFileId: 'f1',
      activePageId: 'p1',
      activeBoardId: 'b1',
      activeBoard: {
        id: 'b1',
        fileId: 'f1',
        pageId: 'p1',
        name: 'Board 1',
        width: 800,
        height: 600,
        background: '#0f172a',
        layoutMode: 'none',
        cssLayoutProps: {},
        nodes: [],
      },
      tokenSets: [],
      components: [],
    })

    // 1. Switch to Draw Rect tool and draw from (96, 96) to (216, 176) in board space (panX=48, panY=36)
    env.click('toolRect')
    assert.ok(env.doc.getElementById('toolRect').classList.contains('active'))

    const stage = env.doc.getElementById('canvasStage')
    stage.dispatchEvent({ type: 'mousedown', button: 0, clientX: 144, clientY: 132 })
    env.windowObj.dispatchEvent({ type: 'mousemove', clientX: 264, clientY: 212 })

    const overlay = env.doc.getElementById('svgOverlayHost')
    assert.equal(overlay.querySelectorAll('[data-draw-preview="true"]').length, 1, 'rubber-band preview visible')

    env.windowObj.dispatchEvent({ type: 'mouseup', clientX: 264, clientY: 212 })

    const drawSave = env.posted.filter((m) => m.type === 'saveBoardNodes').pop()
    assert.ok(drawSave, 'expected saveBoardNodes after drawing rect')
    assert.equal(drawSave.nodes.length, 1)
    assert.equal(drawSave.nodes[0].type, 'rect')
    assert.equal(drawSave.nodes[0].x, 96)
    assert.equal(drawSave.nodes[0].y, 96)
    assert.equal(drawSave.nodes[0].width, 120)
    assert.equal(drawSave.nodes[0].height, 80)

    const renderHost = env.doc.getElementById('svgRenderHost')
    assert.equal(renderHost.querySelectorAll('[data-node-id]').length, 1)
    assert.equal(env.doc.getElementById('layerTreeList').querySelectorAll('.layer-row').length, 1)
    assert.ok(env.doc.getElementById('toolSelect').classList.contains('active'), 'reverts to Select tool after draw')

    // 2. Drag-move the newly created shape by (+40, +32)
    const hitEl = overlay.querySelector('[data-hit-id]')
    assert.ok(hitEl, 'expected interactive hit rect in overlay')
    hitEl.dispatchEvent({ type: 'mousedown', button: 0, clientX: 180, clientY: 160 })
    env.windowObj.dispatchEvent({ type: 'mousemove', clientX: 220, clientY: 192 })

    assert.equal(env.doc.getElementById('propX').value, '136')
    assert.equal(env.doc.getElementById('propY').value, '128')
    const movedSvgRect = renderHost.querySelector('[data-node-id]').querySelector('rect')
    assert.equal(movedSvgRect.getAttribute('x'), '136')
    assert.equal(movedSvgRect.getAttribute('y'), '128')

    env.windowObj.dispatchEvent({ type: 'mouseup', clientX: 220, clientY: 192 })
    const moveSave = env.posted.filter((m) => m.type === 'saveBoardNodes').pop()
    assert.equal(moveSave.nodes[0].x, 136)
    assert.equal(moveSave.nodes[0].y, 128)

    // 3. Corner resize using SE handle by (+48, +24)
    const seHandle = overlay.querySelector('[data-handle="se"]')
    assert.ok(seHandle, 'expected SE resize handle')
    seHandle.dispatchEvent({ type: 'mousedown', button: 0, clientX: 256, clientY: 208 })
    env.windowObj.dispatchEvent({ type: 'mousemove', clientX: 304, clientY: 232 })
    assert.equal(env.doc.getElementById('propW').value, '168')
    assert.equal(env.doc.getElementById('propH').value, '104')

    env.windowObj.dispatchEvent({ type: 'mouseup', clientX: 304, clientY: 232 })
    const resizeSave = env.posted.filter((m) => m.type === 'saveBoardNodes').pop()
    assert.equal(resizeSave.nodes[0].width, 168)
    assert.equal(resizeSave.nodes[0].height, 104)

    // 4. Live inspector update + stale boardUpdated guard
    const fillHexInput = env.doc.getElementById('propFillHex')
    fillHexInput.value = '#ef4444'
    fillHexInput.dispatchEvent({ type: 'input' })

    const liveRect = renderHost.querySelector('[data-node-id]').querySelector('rect')
    assert.equal(liveRect.getAttribute('fill'), '#ef4444', 'live client SVG updates immediately on inspector input')

    // Send a stale boardUpdated with older rev=1 -> must be ignored
    env.sendMessage({
      type: 'boardUpdated',
      rev: 1,
      board: {
        id: 'b1',
        name: 'Board 1',
        width: 800,
        height: 600,
        background: '#0f172a',
        nodes: [{ id: drawSave.nodes[0].id, name: 'Stale', type: 'rect', x: 0, y: 0, width: 10, height: 10, fill: '#000000' }],
      },
    })
    assert.equal(renderHost.querySelector('[data-node-id]').querySelector('rect').getAttribute('fill'), '#ef4444')

    // Commit immediately via Apply button and verify saveBoardNodes
    env.click('btnApplyNodeProps')
    const applySave = env.posted.filter((m) => m.type === 'saveBoardNodes').pop()
    assert.equal(applySave.nodes[0].fill, '#ef4444')

    // 5. Clicking empty canvas background deselects selectedNodeId
    stage.dispatchEvent({ type: 'mousedown', button: 0, clientX: 10, clientY: 10 })
    assert.equal(env.doc.getElementById('nodeInspectorFields').style.display, 'none')
  })

  it('supports live text editing via dblclick and token binding resolution in live SVG', () => {
    const html = buildStudioHtml('nonce-test-4', 'vscode-webview://studio')
    const env = mountWebviewHtml(html)

    env.sendMessage({
      type: 'state',
      connected: true,
      files: [{ id: 'f1', name: 'DS' }],
      pages: [{ id: 'p1', fileId: 'f1', name: 'P1' }],
      boards: [{ id: 'b1', fileId: 'f1', pageId: 'p1', name: 'B1', width: 800, height: 600, nodes: [] }],
      activeFileId: 'f1',
      activePageId: 'p1',
      activeBoardId: 'b1',
      resolvedTokens: {
        setId: 'ts1',
        tokens: { 'color.accent': { path: 'color.accent', value: '#22c55e' } },
        flatValues: { 'color.accent': '#22c55e' },
        warnings: [],
        contrastPairs: [],
      },
      activeBoard: {
        id: 'b1',
        name: 'B1',
        width: 800,
        height: 600,
        background: '#0f172a',
        nodes: [
          {
            id: 't1',
            name: 'Title',
            type: 'text',
            x: 40,
            y: 40,
            width: 200,
            height: 32,
            text: 'Initial',
            fontSize: 20,
            fill: '#000000',
            tokenBindings: { fill: '{color.accent}' },
          },
        ],
      },
      tokenSets: [],
      components: [],
    })

    const renderHost = env.doc.getElementById('svgRenderHost')
    const textEl = renderHost.querySelector('[data-node-id="t1"]').querySelector('text')
    assert.equal(textEl.getAttribute('fill'), '#22c55e', 'token binding resolved in live SVG')

    const hitText = env.doc.getElementById('svgOverlayHost').querySelector('[data-hit-id="t1"]')
    hitText.dispatchEvent({ type: 'dblclick' })

    const editor = env.doc.getElementById('inlineTextEditor')
    assert.equal(editor.style.display, 'block')
    editor.value = 'Updated Headline'
    editor.dispatchEvent({ type: 'keydown', key: 'Enter' })

    assert.equal(editor.style.display, 'none')
    const saveMsg = env.posted.filter((m) => m.type === 'saveBoardNodes').pop()
    assert.equal(saveMsg.nodes[0].text, 'Updated Headline')
    assert.equal(renderHost.querySelector('[data-node-id="t1"]').querySelector('text').textContent, 'Updated Headline')
  })

  it('sidebar renders overview and posts createFile & openStudio messages on click', () => {
    const html = buildSidebarHtml('nonce-sb-1', 'vscode-webview://sidebar')
    const env = mountWebviewHtml(html)

    assert.equal(env.posted[0].type, 'ready')

    env.sendMessage({
      type: 'overview',
      connected: true,
      serverUrl: 'http://127.0.0.1:47290',
      files: [{ id: 'f1', name: 'Design System', syncMode: 'local' }],
      pagesByFile: { f1: [{ id: 'p1', name: 'Page 1' }] },
      boardsByFile: { f1: [{ id: 'b1', pageId: 'p1', name: 'Hero', width: 1200, height: 800 }] },
      tokenSets: [],
      components: [],
      imageMaterials: [],
      fontMaterials: [],
    })

    assert.equal(env.doc.getElementById('kvFiles').textContent, '1')
    assert.equal(env.doc.getElementById('kvBoards').textContent, '1')
    assert.ok(env.doc.getElementById('sbTreeContainer').textContent.includes('Hero'))

    env.click('btnNewFile')
    env.click('btnOpenCanvas')

    assert.ok(env.posted.some((m) => m.type === 'createFile'))
    assert.ok(env.posted.some((m) => m.type === 'openStudio' && m.tab === 'canvas'))
  })

  it('attaches webview.onDidReceiveMessage BEFORE setting webview.html in both sidebarProvider and studioPanel', async () => {
    const sbSrc = fs.readFileSync(path.join(root, 'src', 'sidebarProvider.ts'), 'utf8')
    const stSrc = fs.readFileSync(path.join(root, 'src', 'studioPanel.ts'), 'utf8')

    assert.ok(
      sbSrc.indexOf('webviewView.webview.onDidReceiveMessage') < sbSrc.indexOf('webviewView.webview.html ='),
      'sidebarProvider must attach onDidReceiveMessage before assigning html',
    )
    assert.ok(
      stSrc.indexOf('panel.webview.onDidReceiveMessage') < stSrc.indexOf('panel.webview.html ='),
      'studioPanel must attach onDidReceiveMessage before assigning html',
    )
    assert.ok(
      stSrc.indexOf('void loadStudioState(panel, activeTab)') > stSrc.indexOf('panel.webview.html ='),
      'studioPanel must proactively call loadStudioState right after assigning html',
    )
  })
})
