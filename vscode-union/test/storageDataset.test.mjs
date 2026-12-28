import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import * as fs from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { buildSingleHostVsix } from '../scripts/build-vsix.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const unionDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(unionDir, '..')

const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-86-compile-'))
const compileRes = await buildSingleHostVsix({
  repoRoot,
  compileOnly: true,
  outDir: compileDir,
})
assert.equal(compileRes.ok, true)

const req = createRequire(path.join(repoRoot, 'package.json'))
const esbuild = req('esbuild')
const kernelBundlePath = path.join(compileDir, 'dist', 'kernel.cjs')
await esbuild.build({
  entryPoints: [path.join(unionDir, 'src', 'host', 'kernel.ts')],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  external: ['vscode'],
  alias: {
    '@uni/subplugin-sdk': path.join(repoRoot, 'packages', 'subplugin-sdk', 'dist', 'index.js'),
    '@uni/gateway-client': path.join(repoRoot, 'packages', 'gateway-client', 'dist', 'index.js'),
  },
  outfile: kernelBundlePath,
  logLevel: 'silent',
})

const { SingleHostKernel } = await import(pathToFileURL(kernelBundlePath).href)
const { UniGateway } = await import(
  pathToFileURL(path.join(repoRoot, 'packages', 'uniengine', 'dist', 'gateway', 'index.js')).href
)
const { mountThinClientNamespaces } = await import(
  pathToFileURL(path.join(repoRoot, 'packages', 'uniengine', 'dist', 'gateway', 'extend.js')).href
)

const manifestReport = JSON.parse(
  fs.readFileSync(path.join(compileDir, 'dist', 'manifest-report.json'), 'utf8'),
)
const packageManifest = JSON.parse(
  fs.readFileSync(path.join(compileDir, 'package.single-host.json'), 'utf8'),
)

const SHARED_COMMANDS = [
  'unidataset.openDataset',
  'unidataset.openQueryConsole',
  'unidataset.createDatasetItem',
  'unidataset.refresh',
  'unidataset.openDynamics',
  'unidataset.renameDatasetItem',
  'unidataset.deleteDatasetItem',
  'unidataset.saveDatasetItem',
  'unidataset.reloadDatasetItem',
  'unidataset.exportTableToUniOffice',
]

function createMockMemento(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    get(key, defaultValue) {
      return store.has(key) ? store.get(key) : defaultValue
    },
    async update(key, value) {
      if (value === undefined) store.delete(key)
      else store.set(key, value)
    },
  }
}

function createMockVscodeAdapter(options = {}) {
  const workspaceState = options.workspaceState ?? createMockMemento()
  const globalState = options.globalState ?? createMockMemento()
  const commands = new Map()
  const treeViews = new Map()
  const webviewViews = new Map()
  const customEditors = new Map()
  const contexts = new Map()
  const infos = []
  const warnings = []
  const errors = []
  const openedPanels = []

  return {
    extensionId: 'union.union',
    version: '2.1.0',
    extensionPath: compileDir,
    globalStoragePath: path.join(compileDir, 'global-storage'),
    workspaceState,
    globalState,
    workspaceFolders: options.workspaceFolders ?? [],
    textDocuments: [],
    activeTextEditor: undefined,
    extensionsAll: [{ id: 'union.union', isActive: true, packageJSON: { version: '2.1.0' } }],
    contexts,
    infos,
    warnings,
    errors,
    openedPanels,
    treeViews,
    webviewViews,
    customEditors,
    getConfiguration(section) {
      const serverUrl = options.serverUrl
      return {
        get(key) {
          if (key === 'serverUrl' && serverUrl && (section === 'unistorage' || section === 'unidata' || section === 'unidataset' || section === 'unimap')) {
            return serverUrl
          }
          return undefined
        },
      }
    },
    registerCommand(id, handler) {
      commands.set(id, handler)
      return { dispose: () => commands.delete(id) }
    },
    async executeCommand(id, ...args) {
      if (id === 'setContext') {
        contexts.set(String(args[0]), args[1])
        return undefined
      }
      const fn = commands.get(id)
      if (!fn) throw new Error(`Command not found: ${id}`)
      return fn(...args)
    },
    registerWebviewViewProvider(viewId, provider) {
      webviewViews.set(viewId, provider)
      return { dispose: () => webviewViews.delete(viewId) }
    },
    registerTreeDataProvider(viewId, provider) {
      treeViews.set(viewId, { provider })
      return { dispose: () => treeViews.delete(viewId) }
    },
    createTreeView(viewId, opts) {
      const tv = {
        visible: false,
        onDidChangeVisibility: () => ({ dispose: () => {} }),
        dispose: () => treeViews.delete(viewId),
      }
      treeViews.set(viewId, { provider: opts.treeDataProvider, treeView: tv })
      return tv
    },
    registerCustomEditorProvider(viewType, provider) {
      customEditors.set(viewType, provider)
      return { dispose: () => customEditors.delete(viewType) }
    },
    createWebviewPanel(viewType, title) {
      const disposeListeners = []
      const messageListeners = []
      const postedMessages = []
      let disposed = false
      const panel = {
        viewType,
        title,
        postedMessages,
        messageListeners,
        get disposed() {
          return disposed
        },
        webview: {
          html: '',
          options: {},
          onDidReceiveMessage(listener) {
            messageListeners.push(listener)
            return {
              dispose() {
                const idx = messageListeners.indexOf(listener)
                if (idx >= 0) messageListeners.splice(idx, 1)
              },
            }
          },
          async postMessage(msg) {
            postedMessages.push(msg)
            return true
          },
          async _emitMessage(msg) {
            for (const l of [...messageListeners]) {
              await l(msg)
            }
          },
        },
        onDidDispose(listener) {
          disposeListeners.push(listener)
          return { dispose: () => {} }
        },
        dispose() {
          if (disposed) return
          disposed = true
          for (const l of [...disposeListeners]) l()
        },
      }
      openedPanels.push(panel)
      return panel
    },
    onDidOpenTextDocument: () => ({ dispose: () => {} }),
    onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
    onDidChangeWorkspaceFolders: () => ({ dispose: () => {} }),
    async showInformationMessage(msg) {
      infos.push(msg)
      return undefined
    },
    async showWarningMessage(msg) {
      warnings.push(msg)
      return undefined
    },
    async showErrorMessage(msg) {
      errors.push(msg)
      return undefined
    },
  }
}

async function startIsolatedGateway(baseDir) {
  const workspaceRoot = path.join(baseDir, 'workspace')
  fs.mkdirSync(workspaceRoot, { recursive: true })
  const gateway = await UniGateway.createDefault({
    workspaceRoot,
    materialsRoot: path.join(baseDir, 'materials'),
    productRoot: path.join(baseDir, 'products'),
    kernelsDbPath: path.join(baseDir, 'kernels.sqlite'),
    registryPath: path.join(baseDir, 'registry.json'),
  })
  mountThinClientNamespaces(gateway)

  const server = createServer(async (reqMessage, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (reqMessage.url === '/health') {
      return res.end(JSON.stringify({ ok: true, vaultRoot: workspaceRoot }))
    }
    if (reqMessage.url !== '/rpc' || reqMessage.method !== 'POST') {
      return res.writeHead(404).end()
    }
    let body = ''
    for await (const chunk of reqMessage) {
      body += chunk
    }
    const { ns, method, params, id } = JSON.parse(body)
    const result = await gateway.handle({ ns, method, params, id })
    res.end(JSON.stringify(result))
  })
  server.on('upgrade', (_, socket) => socket.destroy())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  const url = `http://127.0.0.1:${addr.port}`
  return {
    url,
    gateway,
    async close() {
      server.close()
      server.closeAllConnections()
      await gateway.dispose()
    },
  }
}

test('1. single-module vs co-enabled vs runtime toggle command ownership (10 shared unidataset.* + unistorage.*)', async () => {
  // 1A) Co-enabled + runtime toggle: UniStorage active -> UniData active -> disable UniData -> re-enable UniData
  const adapter1 = createMockVscodeAdapter({
    workspaceFolders: [{ name: 'ws-co', uri: { fsPath: '/tmp/ws-co', toString: () => 'file:///tmp/ws-co' } }],
  })
  const kernel1 = new SingleHostKernel({
    adapter: adapter1,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel1.start()

  assert.equal(kernel1.getLoadStats('unistorage').loadCount, 0)
  assert.equal(kernel1.getLoadStats('unidata').loadCount, 0)

  const api1 = kernel1.getPublicApi()

  // Activate UniStorage while UniData is enabled (not yet active): UniStorage MUST NOT claim the 10 shared commands
  const aliasNew = await adapter1.executeCommand('unidataset.newDataset')
  assert.equal(aliasNew.ok, true)
  assert.equal(aliasNew.moduleId, 'unistorage')
  assert.equal(kernel1.getLoadStats('unistorage').loadCount, 1)
  assert.equal(kernel1.getLoadStats('unidata').loadCount, 0)

  const ownershipCo = await api1.invokeContribution('event', 'unistorage.session', { action: 'ownershipSnapshot' })
  assert.equal(ownershipCo.mode, 'co-enabled')
  assert.equal(ownershipCo.unidataOwned, true)
  assert.deepEqual(ownershipCo.ownedSharedAliases, [])
  assert.deepEqual(ownershipCo.exclusiveAliases, ['unidataset.newDataset'])
  assert.equal(ownershipCo.declaredCommandsCount, 50)

  // Activate UniData: zero duplicate registration, UniData owns all 19 unidataset.* commands
  const udRefresh = await adapter1.executeCommand('unidataset.refresh')
  assert.equal(udRefresh.ok, true)
  assert.equal(udRefresh.moduleId, 'unidata')
  assert.equal(kernel1.getLoadStats('unidata').loadCount, 1)

  for (const cmdId of SHARED_COMMANDS) {
    const fwd = await api1.frontendServices.modules.forwardCommand('host', cmdId)
    assert.equal(fwd.ok, true, `expected ${cmdId} to forward cleanly in co-enabled mode`)
    assert.equal(fwd.targetModuleId, 'union.unidata')
  }
  const fwdNew = await api1.frontendServices.modules.forwardCommand('host', 'unidataset.newDataset')
  assert.equal(fwdNew.ok, true)
  assert.equal(fwdNew.targetModuleId, 'union.unistorage')

  // Runtime toggle: disable UniData -> UniStorage immediately reclaims the 10 shared unidataset.* commands
  await kernel1.setModuleEnabled('unidata', false)
  const ownershipAfterDisable = await api1.invokeContribution('event', 'unistorage.session', { action: 'ownershipSnapshot' })
  assert.equal(ownershipAfterDisable.mode, 'unistorage-only')
  assert.deepEqual(ownershipAfterDisable.ownedSharedAliases.sort(), [...SHARED_COMMANDS].sort())

  for (const cmdId of SHARED_COMMANDS) {
    const fwd = await api1.frontendServices.modules.forwardCommand('host', cmdId)
    assert.equal(fwd.ok, true, `expected reclaimed ${cmdId} to route to unistorage`)
    assert.equal(fwd.targetModuleId, 'union.unistorage')
    // Also verify real host command dispatch (`adapter.executeCommand`) routes to unistorage when unidata is disabled
    const directRes = await adapter1.executeCommand(cmdId)
    assert.equal(directRes.ok, true, `expected executeCommand(${cmdId}) to succeed via unistorage fallback`)
    assert.equal(directRes.moduleId, 'unistorage')
  }

  // Runtime toggle: re-enable & re-activate UniData -> UniStorage yields shared commands with zero CONFLICT
  await kernel1.setModuleEnabled('unidata', true)
  const udReopened = await adapter1.executeCommand('unidataset.openDataset')
  assert.equal(udReopened.ok, true)
  assert.equal(udReopened.moduleId, 'unidata')

  const ownershipAfterReenable = await api1.invokeContribution('event', 'unistorage.session', { action: 'ownershipSnapshot' })
  assert.equal(ownershipAfterReenable.mode, 'co-enabled')
  assert.deepEqual(ownershipAfterReenable.ownedSharedAliases, [])

  for (const cmdId of SHARED_COMMANDS) {
    const fwd = await api1.frontendServices.modules.forwardCommand('host', cmdId)
    assert.equal(fwd.ok, true)
    assert.equal(fwd.targetModuleId, 'union.unidata')
  }

  // 1B) UniStorage-only from cold start (UniData persisted disabled) + parallel isolated host check
  const wsOnlyState = createMockMemento({ 'union.host.disabledModules': ['unidata'] })
  const adapter2 = createMockVscodeAdapter({
    workspaceState: wsOnlyState,
    workspaceFolders: [{ name: 'ws-storage-only', uri: { fsPath: '/tmp/ws-storage-only', toString: () => 'file:///tmp/ws-storage-only' } }],
  })
  const kernel2 = new SingleHostKernel({
    adapter: adapter2,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel2.start()

  await adapter2.executeCommand('unistorage.refreshDatasets')
  assert.equal(kernel2.getLoadStats('unidata').loadCount, 0)
  const api2 = kernel2.getPublicApi()
  const snap2 = await api2.invokeContribution('event', 'unistorage.session', { action: 'ownershipSnapshot' })
  assert.equal(snap2.mode, 'unistorage-only')
  assert.deepEqual(snap2.ownedSharedAliases.sort(), [...SHARED_COMMANDS].sort())

  // Re-enabling UniData after cold-start UniStorage-only delegates cleanly through ContributionRegistry router too
  await kernel2.setModuleEnabled('unidata', true)
  const afterColdReenable = await adapter2.executeCommand('unidataset.openDataset')
  assert.equal(afterColdReenable.ok, true)
  assert.equal(afterColdReenable.moduleId, 'unidata')

  // 1C) UniData-only (UniStorage disabled) -> UniData detects UniStorage absence via capability table
  await kernel2.setModuleEnabled('unistorage', false)
  const migrateFallback = await adapter2.executeCommand('unidataset.migrateToUniMaterials')
  assert.equal(migrateFallback.ok, true)
  assert.equal(migrateFallback.value.fallback, true)
  assert.equal(migrateFallback.value.reason, 'UNISTORAGE_DISABLED')

  await kernel1.dispose()
  await kernel2.dispose()
})

test('2. TableDB keyboard state machine (Tab/Shift+Tab/Enter/Shift+Enter/Arrow/Shift+Arrow) + #81 keybindingService priority + Webview DOM', async () => {
  const adapter = createMockVscodeAdapter({
    workspaceFolders: [{ name: 'ws-kbd', uri: { fsPath: '/tmp/ws-kbd', toString: () => 'file:///tmp/ws-kbd' } }],
  })
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()
  const api = kernel.getPublicApi()

  // Trigger customEditor unistorage.dataset-editor lazily
  const ce = adapter.customEditors.get('unistorage.dataset-editor')
  const docUri = { fsPath: '/tmp/ws-kbd/table.unistorage-dataset', scheme: 'unistorage-dataset', toString: () => 'unistorage-dataset:/tables/Demo.unistorage-dataset?id=tab-kbd' }
  const ceDoc = await ce.openCustomDocument(docUri, {}, {})
  const cePanel = adapter.createWebviewPanel('unistorage.dataset-editor', 'Demo')
  await ce.resolveCustomEditor(ceDoc, cePanel, {})

  assert.equal(kernel.getLoadStats('unistorage').loadCount, 1)
  assert.equal(cePanel.webview.options.enableScripts, true)
  assert.match(cePanel.webview.html, /default-src 'none'/)
  assert.match(cePanel.webview.html, /data:font\/woff2/)

  // Execute the REAL Webview inline <script> inside Node vm DOM shim to verify Tab/Shift+Tab/Enter/Shift+Enter/Arrow/Shift+Arrow/KaTeX/code
  const scriptMatch = /<script nonce="([0-9a-f]+)">([\s\S]*?)<\/script>/.exec(cePanel.webview.html)
  assert.ok(scriptMatch?.[2], 'expected nonced inline script in TableDB webview')
  const posted = []
  class DomEl {
    children = []
    attrs = {}
    style = {}
    className = ''
    hidden = false
    innerHTML = ''
    readOnly = false
    classList = {
      contains: name => this.className.split(' ').includes(name),
      add: name => { if (!this.classList.contains(name)) this.className = (this.className + ' ' + name).trim() },
      remove: name => { this.className = this.className.split(' ').filter(c => c !== name).join(' ') },
    }
    constructor(tag) { this.tagName = tag.toUpperCase() }
    set textContent(v) { this.children = []; this._text = String(v ?? '') }
    get textContent() { return (this._text ?? '') + this.children.map(c => c.textContent).join('') }
    appendChild(c) { this.children.push(c); c.parentElement = this; return c }
    setAttribute(k, v) { this.attrs[k] = String(v) }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null }
    addEventListener(type, fn) { this['on' + type] = fn }
    focus() { docShim.activeElement = this; this.onfocus?.() }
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
      return null
    }
  }
  const winShim = new DomEl('window')
  const byId = Object.fromEntries([...cePanel.webview.html.matchAll(/<(\w+) id="(\w+)"/g)].map(([, tag, id]) => [id, new DomEl(tag)]))
  const docShim = { getElementById: id => byId[id], createElement: tag => new DomEl(tag), addEventListener() {}, activeElement: null }
  new vm.Script(scriptMatch[2]).runInNewContext({
    window: winShim,
    document: docShim,
    acquireVsCodeApi: () => ({ postMessage: m => posted.push(structuredClone(m)) }),
  })
  winShim.onmessage({
    data: {
      type: 'init',
      id: 'tab-kbd',
      autoSync: false,
      data: {
        id: 'tab-kbd',
        name: 'Kbd',
        columns: [{ id: 'c1', name: 'A' }, { id: 'c2', name: 'B' }],
        rows: [
          { id: 'r1', cells: { c1: 'v1', c2: String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}` }, cellTypes: { c2: { kind: 'formula' } } },
          { id: 'r2', cells: { c1: 'const x = 1;\nconst y = 2;', c2: 'v4' }, cellTypes: { c1: { kind: 'code', language: 'typescript' } } },
        ],
      },
    },
  })
  const pressDom = (key, shiftKey = false) => {
    const target = docShim.activeElement
    const ev = { target, key, shiftKey, currentTarget: winShim, preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.stopped = true } }
    winShim.onkeydown(ev)
    ev.currentTarget = target
    if (!ev.stopped) target.onkeydown(ev)
    assert.equal(ev.defaultPrevented, true, `expected ${key} (shift=${shiftKey}) to be handled`)
  }
  const c11 = byId.body.querySelector('.cell[data-r="r1"][data-c="c1"]')
  assert.match(byId.body.querySelector('.cell[data-r="r1"][data-c="c2"]').parentElement.querySelector('.cell-math-display').innerHTML, /katex-html/)
  assert.match(byId.body.querySelector('.cell[data-r="r2"][data-c="c1"]').parentElement.querySelector('.cell-math-display').innerHTML, /hljs-keyword/)
  c11.focus()
  pressDom('Tab', false) // insert col right
  pressDom('Tab', true)  // insert col left
  pressDom('Enter', false) // insert row below
  pressDom('Enter', true)  // insert row above
  byId.saveBtn.onclick()
  const domSaved = posted.find(m => m.type === 'save').data
  assert.equal(domSaved.columns.length, 4)
  assert.equal(domSaved.rows.length, 4)

  // Controller + #81 keybindingService priority verification
  const session = await api.invokeContribution('event', 'unistorage.session', {
    action: 'openTableSession',
    id: 'tab-ctrl',
    autoLoad: false,
  })
  await api.invokeContribution('event', 'unistorage.session', {
    action: 'setCellValue',
    sessionId: session.sessionId,
    rowId: 'r1',
    colId: 'c1',
    value: 'initial',
  })

  // Enter edit mode via F2, type 'h'/'j'/'k'/'l' + Shift+ArrowLeft selection -> MUST NOT be hijacked
  const f2 = await api.invokeContribution('event', 'unistorage.session', {
    action: 'dispatchKey',
    sessionId: session.sessionId,
    press: { key: 'F2' },
  })
  assert.equal(f2.resolution.action, 'table.enterCellEdit')
  assert.equal(f2.snapshot.mode, 'editing')

  for (const ch of ['h', 'j', 'k', 'l']) {
    const typed = await api.invokeContribution('event', 'unistorage.session', {
      action: 'dispatchKey',
      sessionId: session.sessionId,
      press: { key: ch },
    })
    assert.equal(typed.resolution.handled, false)
    assert.equal(typed.resolution.layer, 'table-cell-editing')
  }
  const shiftLeftInEdit = await api.invokeContribution('event', 'unistorage.session', {
    action: 'dispatchKey',
    sessionId: session.sessionId,
    press: { key: 'ArrowLeft', shift: true },
  })
  assert.equal(shiftLeftInEdit.resolution.handled, false)
  assert.equal(shiftLeftInEdit.resolution.layer, 'table-cell-editing')
  assert.equal(shiftLeftInEdit.snapshot.editingDraft, 'initialhjkl')

  // Escape discards draft back to original
  const esc = await api.invokeContribution('event', 'unistorage.session', {
    action: 'dispatchKey',
    sessionId: session.sessionId,
    press: { key: 'Escape' },
  })
  assert.equal(esc.resolution.action, 'table.discardCellAndExit')
  assert.equal(esc.snapshot.mode, 'nav')
  assert.equal(esc.snapshot.rows[0].cells.c1, 'initial')

  // In nav mode: Tab inserts col right, Shift+Tab inserts col left, Enter inserts row below, Shift+Enter inserts row above
  const tabRight = await api.invokeContribution('event', 'unistorage.session', {
    action: 'dispatchKey',
    sessionId: session.sessionId,
    press: { key: 'Tab' },
  })
  assert.equal(tabRight.snapshot.columns.length, 2)
  assert.equal(tabRight.snapshot.cursor.colIndex, 1)

  const shiftTabLeft = await api.invokeContribution('event', 'unistorage.session', {
    action: 'dispatchKey',
    sessionId: session.sessionId,
    press: { key: 'Tab', shift: true },
  })
  assert.equal(shiftTabLeft.snapshot.columns.length, 3)
  assert.equal(shiftTabLeft.snapshot.cursor.colIndex, 1)

  const enterBelow = await api.invokeContribution('event', 'unistorage.session', {
    action: 'dispatchKey',
    sessionId: session.sessionId,
    press: { key: 'Enter' },
  })
  assert.equal(enterBelow.snapshot.rows.length, 2)
  assert.equal(enterBelow.snapshot.cursor.rowIndex, 1)

  const shiftEnterAbove = await api.invokeContribution('event', 'unistorage.session', {
    action: 'dispatchKey',
    sessionId: session.sessionId,
    press: { key: 'Enter', shift: true },
  })
  assert.equal(shiftEnterAbove.snapshot.rows.length, 3)
  assert.equal(shiftEnterAbove.snapshot.cursor.rowIndex, 1)

  // Shift+ArrowLeft / Shift+ArrowUp swap column/row in nav mode via keybindingService Layer 6
  const origColAt1 = shiftEnterAbove.snapshot.columns[1].id
  const origRowAt1 = shiftEnterAbove.snapshot.rows[1].id
  const swapLeft = await api.invokeContribution('event', 'unistorage.session', {
    action: 'dispatchKey',
    sessionId: session.sessionId,
    press: { key: 'ArrowLeft', shift: true },
  })
  assert.equal(swapLeft.resolution.handled, true)
  assert.equal(swapLeft.resolution.bindingId, 'unistorage.table.swapColLeft')
  assert.equal(swapLeft.snapshot.columns[0].id, origColAt1)
  assert.equal(swapLeft.snapshot.cursor.colIndex, 0)

  const swapUp = await api.invokeContribution('event', 'unistorage.session', {
    action: 'dispatchKey',
    sessionId: session.sessionId,
    press: { key: 'ArrowUp', shift: true },
  })
  assert.equal(swapUp.resolution.handled, true)
  assert.equal(swapUp.resolution.bindingId, 'unistorage.table.swapRowUp')
  assert.equal(swapUp.snapshot.rows[0].id, origRowAt1)
  assert.equal(swapUp.snapshot.cursor.rowIndex, 0)

  // Disabling module disposes all keybindings & open panels cleanly
  assert.equal(api.frontendServices.keybindings.listByModule('union.unistorage').length, 4)
  await kernel.setModuleEnabled('unistorage', false)
  assert.equal(api.frontendServices.keybindings.listByModule('union.unistorage').length, 0)
  assert.equal(cePanel.disposed, true)

  await kernel.dispose()
})

test('3. Real UniGateway end-to-end: KaTeX matrix + multiline TS code + row/col reorder + stable elementId + save & reopen', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'union-86-gw-'))
  const gw = await startIsolatedGateway(tmpBase)
  try {
    const codeSource = 'function checked() {\n\treturn "<mark>literal</mark>";\n}\n'
    const matrixSource = String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`
    const initialTable = {
      id: 'tab-probe',
      name: 'SyntheticMatrixCode',
      columns: [
        { id: 'c1', name: 'CodeCol' },
        { id: 'c2', name: 'MathCol' },
      ],
      rows: [
        {
          id: 'r1',
          cells: { c1: codeSource, c2: matrixSource },
          cellTypes: { c1: { kind: 'code', language: 'typescript' }, c2: { kind: 'formula' } },
        },
        {
          id: 'r2',
          cells: { c1: 'plain', c2: '$x^2$' },
        },
      ],
    }

    const seed = await gw.gateway.handle({
      ns: 'dataset',
      method: 'save',
      params: { category: 'tables', id: 'tab-probe', data: initialTable, includeTensor: true },
    })
    assert.equal(seed.ok, true)

    const adapter = createMockVscodeAdapter({
      serverUrl: gw.url,
      workspaceFolders: [{ name: 'ws-gw', uri: { fsPath: path.join(tmpBase, 'workspace'), toString: () => `file://${path.join(tmpBase, 'workspace')}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel.start()
    const api = kernel.getPublicApi()

    // Open in UniData via unidataset.openDataset
    const opened = await adapter.executeCommand('unidataset.openDataset', {
      category: 'tables',
      id: 'tab-probe',
      name: 'SyntheticMatrixCode',
      serverUrl: gw.url,
      autoLoad: true,
    })
    assert.equal(opened.ok, true)
    assert.equal(opened.moduleId, 'unidata')
    const sessionId = opened.value.sessionId
    const snap1 = opened.value.snapshot
    assert.equal(snap1.binding.revision, 1)

    const elCodeBefore = snap1.binding.elements.find(e => e.rowId === 'r1' && e.columnId === 'c1')?.elementId
    const elMathBefore = snap1.binding.elements.find(e => e.rowId === 'r1' && e.columnId === 'c2')?.elementId
    assert.ok(elCodeBefore && elMathBefore)

    // Verify KaTeX matrix & multiline TypeScript rendering (HTML escaped, language preserved)
    const renderedCode = await api.invokeContribution('event', 'unidata.session', {
      action: 'renderCell',
      sessionId,
      rowId: 'r1',
      colId: 'c1',
    })
    assert.equal(renderedCode.kind, 'code')
    assert.equal(renderedCode.language, 'typescript')
    assert.match(renderedCode.html, /hljs-keyword/)
    assert.ok(renderedCode.html.includes('&lt;mark&gt;'))
    assert.ok(!renderedCode.html.includes('<mark>'))

    const renderedMath = await api.invokeContribution('event', 'unidata.session', {
      action: 'renderCell',
      sessionId,
      rowId: 'r1',
      colId: 'c2',
    })
    assert.equal(renderedMath.kind, 'formula')
    assert.match(renderedMath.html, /katex-display/)
    assert.match(renderedMath.html, /mtable/)
    assert.doesNotMatch(renderedMath.html, /katex-error/)

    // Copy stable cell references
    const refCode = await api.invokeContribution('event', 'unidata.session', {
      action: 'copyCellRef',
      sessionId,
      rowId: 'r1',
      colId: 'c1',
    })
    assert.equal(refCode.ok, true)
    assert.equal(refCode.elementId, elCodeBefore)
    assert.equal(refCode.uri, `unidataset://tables/tab-probe#cell=r1:c1&element=${encodeURIComponent(elCodeBefore)}`)

    // Negative test: non-existent cell ref rejected cleanly
    const badRef = await api.invokeContribution('event', 'unidata.session', {
      action: 'copyCellRef',
      sessionId,
      rowId: 'missing-row',
      colId: 'c1',
    })
    assert.equal(badRef.ok, false)
    assert.equal(badRef.reason, 'UNSAVED_OR_INVALID_CELL')

    // Reorder columns & rows via Shift+ArrowRight and Shift+ArrowDown, update code cell, and save
    await api.invokeContribution('event', 'unidata.session', {
      action: 'setCursor',
      sessionId,
      rowIndex: 0,
      colIndex: 0,
    })
    await api.invokeContribution('event', 'unidata.session', {
      action: 'dispatchKey',
      sessionId,
      press: { key: 'ArrowRight', shift: true },
    })
    await api.invokeContribution('event', 'unidata.session', {
      action: 'dispatchKey',
      sessionId,
      press: { key: 'ArrowDown', shift: true },
    })
    const updatedCode = 'function checkedV2() {\n\treturn "<mark>updated</mark>";\n}\n'
    await api.invokeContribution('event', 'unidata.session', {
      action: 'setCellValue',
      sessionId,
      rowId: 'r1',
      colId: 'c1',
      value: updatedCode,
    })

    const saved = await api.invokeContribution('event', 'unidata.session', {
      action: 'saveToGateway',
      sessionId,
      serverUrl: gw.url,
    })
    assert.equal(saved.ok, true)
    assert.equal(saved.binding.revision, 2)

    const elCodeAfter = saved.binding.elements.find(e => e.rowId === 'r1' && e.columnId === 'c1')?.elementId
    const elMathAfter = saved.binding.elements.find(e => e.rowId === 'r1' && e.columnId === 'c2')?.elementId
    assert.equal(elCodeAfter, elCodeBefore, 'elementId for r1:c1 must stay identical across row/col reorder & update')
    assert.equal(elMathAfter, elMathBefore, 'elementId for r1:c2 must stay identical across row/col reorder')

    // Verify backend pointer.resolve resolves updated source & cellType via unidataset:// URI
    const resolved = await gw.gateway.handle({
      ns: 'pointer',
      method: 'resolve',
      params: { uri: refCode.uri.split('&element=')[0] },
    })
    assert.equal(resolved.ok, true)
    assert.equal(resolved.result.status, 'resolved')
    assert.equal(resolved.result.data, updatedCode)
    assert.deepEqual(resolved.result.cellType, { kind: 'code', language: 'typescript' })

    // Reopen session from UniGateway and verify persistence of order, formula, code language, and elementId
    const reopened = await api.invokeContribution('event', 'unidata.session', {
      action: 'reopenSession',
      sessionId,
      serverUrl: gw.url,
    })
    assert.deepEqual(reopened.columns.map(c => c.id), ['c2', 'c1'])
    assert.deepEqual(reopened.rows.map(r => r.id), ['r2', 'r1'])
    assert.equal(reopened.rows[1].cells.c1, updatedCode)
    assert.equal(reopened.rows[1].cells.c2, matrixSource)
    assert.deepEqual(reopened.rows[1].cellTypes, {
      c1: { kind: 'code', language: 'typescript' },
      c2: { kind: 'formula' },
    })
    assert.equal(
      reopened.binding.elements.find(e => e.rowId === 'r1' && e.columnId === 'c1')?.elementId,
      elCodeBefore,
    )

    // Also verify UniStorage-only fallback opens and reads the exact same table when UniData is disabled
    await kernel.setModuleEnabled('unidata', false)
    const stOpened = await adapter.executeCommand('unistorage.openDataset', {
      category: 'tables',
      id: 'tab-probe',
      serverUrl: gw.url,
      autoLoad: true,
    })
    assert.equal(stOpened.ok, true)
    assert.equal(stOpened.moduleId, 'unistorage')
    const stSession = stOpened.value.snapshot
    assert.equal(stSession.moduleId, 'unistorage')
    assert.equal(stSession.rows[1].cells.c1, updatedCode)
    assert.equal(
      stSession.binding.elements.find(e => e.rowId === 'r1' && e.columnId === 'c2')?.elementId,
      elMathBefore,
    )

    // And shared command unidataset.openDataset forwards cleanly via UniStorage when UniData is disabled
    const fwdAfterDisable = await api.frontendServices.modules.forwardCommand('host', 'unidataset.openDataset', [{
      category: 'tables',
      id: 'tab-probe',
      serverUrl: gw.url,
      autoLoad: true,
    }])
    assert.equal(fwdAfterDisable.ok, true)
    assert.equal(fwdAfterDisable.targetModuleId, 'union.unistorage')
    assert.equal(fwdAfterDisable.value.snapshot.rows[1].cells.c2, matrixSource)

    await kernel.dispose()
  } finally {
    await gw.close()
    fs.rmSync(tmpBase, { recursive: true, force: true })
  }
})

test.after(() => {
  fs.rmSync(compileDir, { recursive: true, force: true })
})

test('#73: custom editors load documents, route actions only to the active map and isolate files', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-map-edit-'))
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({ adapter, manifestReport, packageManifest, builtinBaseDir: path.join(compileDir, 'dist') })
  await kernel.start()
  t.after(async () => {
    await kernel.dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const map = { root: { data: { text: 'QA-MAP-ROOT', extra: true }, children: [] }, template: 'default', theme: 'fresh-blue', version: '1.4.43' }
  const open = async (kind, name, content) => {
    const fsPath = path.join(dir, name)
    fs.writeFileSync(fsPath, content)
    const uri = { fsPath, scheme: 'file', toString: () => pathToFileURL(fsPath).href }
    const panel = adapter.createWebviewPanel(kind, name)
    const ed = adapter.customEditors.get(kind)
    const doc = await ed.openCustomDocument(uri, {}, {})
    await ed.resolveCustomEditor(doc, panel, {})
    assert.equal(panel.webview.options.enableScripts, true, panel.webview.html.slice(0, 180))
    assert.ok(panel.messageListeners.length > 0)
    return panel
  }
  const mmd = await open('unimap.mermaidEditor', 'sample.mmd', 'graph TD; A[QA-MERMAID]-->B;')
  assert.match(mmd.webview.html, /QA-MERMAID/)
  assert.match(mmd.webview.html, /mermaid\.min\.js/)
  await mmd.webview._emitMessage({ __mmdEditor: true, type: 'ready' })
  assert.match(mmd.postedMessages.at(-1).text, /QA-MERMAID/)
  mmd.dispose()

  const { stageMapAssets } = await import('../scripts/stage-map.mjs')
  await stageMapAssets(compileDir)
  const p = await open('unimap.editor', 'first.um', JSON.stringify(map))
  assert.match(p.webview.html, /assets\/.*\.js/)
  assert.doesNotMatch(p.webview.html, /<link[^>]+https:/)
  const rpc = async (op, args) => {
    await p.webview._emitMessage({ __onelookRpc: true, op, id: 1, args })
    return p.postedMessages.at(-1)
  }
  const init = (await rpc('init')).result
  assert.equal(init.document.document.root.text, 'QA-MAP-ROOT')
  assert.equal(init.mode, 'editor')
  const first = await adapter.executeCommand('unimap.addChildNode', 'QA-CHILD')
  assert.equal(first.value.ok, true)
  assert.equal(p.postedMessages.at(-1).action, 'add-child')
  assert.equal(p.postedMessages.at(-1).payload, 'QA-CHILD')
  await adapter.executeCommand('unimap.undo')
  assert.equal(p.postedMessages.at(-1).action, 'undo')
  const foreign = path.join(dir, 'not-this-file.um')
  assert.equal((await rpc('write', { file: foreign, content: init.document })).ok, false)
  assert.equal(fs.existsSync(foreign), false)

  const wrapped = structuredClone(init.document)
  wrapped.document.root.text = 'second'
  const p2 = await open('unimap.editor', 'second.um', JSON.stringify(wrapped))
  await p2.webview._emitMessage({ __onelookRpc: true, op: 'init', id: 2 })
  assert.equal(p2.postedMessages.at(-1).result.document.document.root.text, 'second')
  const count = p.postedMessages.length
  await adapter.executeCommand('unimap.addChildNode', 'B')
  assert.equal(p2.postedMessages.at(-1).payload, 'B')
  assert.equal(p.postedMessages.length, count)
  p2.dispose()
  p.dispose()
  assert.equal(p.messageListeners.length, 0)
  assert.equal((await adapter.executeCommand('unimap.undo')).value.ok, false)
})

test('#73: UniStorage workbench ready, search and edits reach an isolated gateway, disposed listeners stop', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-wb-edit-'))
  const gw = await startIsolatedGateway(dir)
  const adapter = createMockVscodeAdapter({ serverUrl: gw.url })
  const kernel = new SingleHostKernel({ adapter, manifestReport, packageManifest, builtinBaseDir: path.join(compileDir, 'dist') })
  await kernel.start()
  t.after(async () => {
    await kernel.dispose()
    await gw.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await adapter.executeCommand('unistorage.openWorkbench', { serverUrl: gw.url })
  const p = adapter.openedPanels.at(-1)
  await p.webview._emitMessage({ type: 'ready' })
  assert.equal(p.postedMessages.at(-1)?.type, 'state')
  assert.equal(p.postedMessages.at(-1).error, undefined)
  await p.webview._emitMessage({ type: 'search', filter: 'qa-empty-query' })
  assert.deepEqual(p.postedMessages.at(-1), { type: 'items', items: [] })
  await p.webview._emitMessage({ type: 'createCollection', name: 'QA-Collection' })
  assert.ok(JSON.stringify(p.postedMessages.at(-1).collections).includes('QA-Collection'))
  await p.webview._emitMessage({ type: 'runCommand', command: 'unimap.open' })
  assert.equal(kernel.getLoadStats('unimap').loadCount, 0)
  assert.equal(p.postedMessages.at(-1).isError, true)
  await kernel.setModuleEnabled('unistorage', false)
  assert.equal(p.messageListeners.length, 0)
  assert.equal(p.disposed, true)
})

test('#73: dataset actions ask the live webview for edits, persist typed cells and rename by ID across modules', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-table-edit-'))
  const gw = await startIsolatedGateway(dir)
  const adapter = createMockVscodeAdapter({ serverUrl: gw.url })
  const kernel = new SingleHostKernel({ adapter, manifestReport, packageManifest, builtinBaseDir: path.join(compileDir, 'dist') })
  await kernel.start()
  t.after(async () => {
    await kernel.dispose()
    await gw.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const options = { category: 'tables', serverUrl: gw.url }
  const created = await adapter.executeCommand('unistorage.newDataset', { ...options, name: 'Cell test' })
  assert.ok(created.value.sessionId)
  const id = created.value.snapshot.id
  const panel = adapter.openedPanels.at(-1)
  await panel.webview._emitMessage({ type: 'ready' })
  const data = panel.postedMessages.at(-1).data
  assert.equal(data.name, 'Cell test')
  await panel.webview._emitMessage({ type: 'dirty', value: true })
  await adapter.executeCommand('unistorage.saveDatasetItem')
  assert.equal(panel.postedMessages.at(-1).type, 'request-save')
  data.columns.push({ id: 'c2', name: 'B' })
  data.rows.push({ id: 'r2', cells: { c1: null } }, { id: 'r3', cells: { c1: false, c2: 0 } })
  data.rows[0].cells = { c1: 'x^2', c2: 'const n = 2;\nreturn n;' }
  data.rows[0].cellTypes = { c1: { kind: 'formula' }, c2: { kind: 'code', language: 'typescript' } }
  await panel.webview._emitMessage({ type: 'save', data, seq: 1 })
  assert.equal(panel.postedMessages.at(-1).ok, true)
  panel.dispose()
  const rename = await adapter.executeCommand('unidataset.renameDatasetItem', { ...options, id, newName: 'Renamed table' })
  assert.equal(rename.value.name, 'Renamed table')
  const reopened = await adapter.executeCommand('unidataset.openDataset', { ...options, id })
  assert.equal(reopened.value.snapshot.name, 'Renamed table')
  assert.deepEqual(reopened.value.snapshot.rows[0].cells, data.rows[0].cells)
  assert.deepEqual(reopened.value.snapshot.rows[1].cells, { c1: null }, 'missing cell must stay absent')
  assert.deepEqual(reopened.value.snapshot.rows[2].cells, { c1: false, c2: 0 })
  assert.deepEqual(reopened.value.snapshot.rows[0].cellTypes, data.rows[0].cellTypes)
  const conflict = await adapter.executeCommand('unistorage.newDataset', { ...options, id, name: 'no overwrite' })
  assert.equal(conflict.value.ok, false)
})

test('dataset pickers omit only owned legacy indices and keep user names, ordering and both system tables', async () => {
  const { outputFiles } = await esbuild.build({
    entryPoints: [path.join(repoRoot, 'vscode-unimaterials/src/datasets/singleHostEngine.ts')],
    write: false, bundle: true, platform: 'node', format: 'cjs', external: ['vscode'],
  })
  const picks = []
  const vscode = { window: { showQuickPick: async entries => { picks.push(entries); return undefined } } }
  const mod = { exports: {} }
  vm.compileFunction(outputFiles[0].text, ['module', 'require'])(mod, id => id === 'vscode' ? vscode : req(id))
  const { DatasetRuntimeController } = mod.exports
  for (const shortId of ['unidata', 'unistorage']) {
    const controller = new DatasetRuntimeController({
      shortId, api: { id: 'union.' + shortId, hostService: () => ({ getModule: () => null }) },
    })
    for (const category of ['tables', 'graphs']) {
      const prefix = category === 'tables' ? 'sort_table_' : 'sort_graph_'
      const retired = { id: prefix + 'demo', name: 'Demo', virtualFolder: '.sort' }
      const users = [
        { id: 'custom', name: '.sort' },
        { id: prefix + 'notes', name: 'Notes', virtualFolder: '.sort' },
        { id: prefix + 'other', name: 'Other' },
        { id: 'vault_files', name: 'Files' },
        { id: 'vault_plugin_mounts', name: 'Mounts' },
      ]
      const values = [users[0], retired, ...users.slice(1)]
      const folders = [{ id: '.sort', system: true, items: [retired, users[2]].map(({ id }) => ({ id, category })) }]
      let unavailable = false
      const data = {
        list: async () => values,
        listVirtualFolders: async () => {
          if (unavailable) throw new Error('METHOD_NOT_FOUND')
          return { folders }
        },
        read: async () => ({ id: 'rename', name: 'Before' }),
        save: async () => {},
      }
      controller.getGatewayClient = () => ({ dataset: data })
      const command = shortId === 'unidata' ? 'unidataset' : 'unistorage'
      await controller.editorCommand(command + '.openDataset', { category })
      assert.deepEqual(picks.pop().map(item => item.id), users.map(item => item.id))
      const rename = await controller.editorCommand(command + '.renameDatasetItem', {
        category, id: 'rename', newName: 'Demo',
      })
      assert.equal(rename.name, 'Demo', 'hidden system indices should not reserve user-facing names')
      unavailable = true
      await controller.editorCommand(command + '.openDataset', { category })
      assert.deepEqual(picks.pop().map(item => item.id), values.map(item => item.id), 'missing evidence must preserve visible user data')
    }
  }
})
