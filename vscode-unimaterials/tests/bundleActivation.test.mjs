import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const distExtension = path.join(projectRoot, 'dist', 'extension.js')

const MOCK_VSCODE_SOURCE = [
  "'use strict'",
  'const registeredCommands = new Map()',
  'const editors = new Map(), clipboard = []',
  'const registeredTreeViews = []',
  'const registeredWebviewViews = []',
  'const shownStatusBars = []',
  'const createdPanels = []',
  'const saveDocListeners = []',
  'const configValues = new Map()',
  'class Disposable { constructor(fn) { this.fn = fn } dispose() { if (typeof this.fn === "function") this.fn() } }',
  'class EventEmitter {',
  '  constructor() { this.listeners = new Set() }',
  '  get event() { const self = this; return (l) => { self.listeners.add(l); return new Disposable(() => self.listeners.delete(l)) } }',
  '  fire(d) { for (const l of Array.from(this.listeners)) l(d) }',
  '  dispose() { this.listeners.clear() }',
  '}',
  'class ThemeIcon { constructor(id) { this.id = id } }',
  'class ThemeColor { constructor(id) { this.id = id } }',
  'class TreeItem { constructor(label, state) { this.label = label; this.collapsibleState = state } }',
  'class Uri { constructor(scheme, fsPath) { this.scheme = scheme; this.fsPath = fsPath } static file(p) { return new Uri("file", p) } }',
  'const extensionsChanged = new EventEmitter(), settingsChanged = new EventEmitter(), forwarded = []',
  'const extensions = { enabled: false, getExtension: id => id === "union.unidata" && extensions.enabled ? {} : undefined, onDidChange: extensionsChanged.event }',
  'const commands = {',
  '  registerCommand: (id, cb) => { if (registeredCommands.has(id)) throw Error("Duplicate " + id); registeredCommands.set(id, cb); return new Disposable(() => registeredCommands.delete(id)) },',
  '  executeCommand: async (...args) => { forwarded.push(args) },',
  '  getCommands: async () => Array.from(registeredCommands.keys()),',
  '}',
  'const window = {',
  '  createTreeView: (id, opts) => { registeredTreeViews.push({ id, opts }); return new Disposable() },',
  '  registerWebviewViewProvider: (id, provider, opts) => { registeredWebviewViews.push({ id, provider, opts }); return new Disposable() },',
  '  registerCustomEditorProvider: (id, provider) => { editors.set(id, provider); return new Disposable() },',
  '  onDidChangeActiveTextEditor: () => new Disposable(),',
  '  tabGroups: { onDidChangeTabs: () => new Disposable() },',
  '  createStatusBarItem: () => ({ name: "", text: "", tooltip: "", command: undefined, backgroundColor: undefined, show() { shownStatusBars.push(this) }, hide() {}, dispose() {} }),',
  '  createWebviewPanel: () => {',
  '    const events = []',
  '    let htmlVal = ""',
  '    let msgHandler = null',
  '    const webview = {',
  '      get html() { return htmlVal },',
  '      set html(v) { events.push("setHtml"); htmlVal = v },',
  '      postMessage: async () => true,',
  '      onDidReceiveMessage: (cb) => { events.push("onDidReceiveMessage"); msgHandler = cb; return new Disposable() },',
  '    }',
  '    const panel = { webview, events, triggerMessage: (m) => msgHandler && msgHandler(m), reveal() {}, onDidDispose: () => new Disposable() }',
  '    createdPanels.push(panel)',
  '    return panel',
  '  },',
  '  showInformationMessage: async () => undefined,',
  '  showWarningMessage: async () => undefined,',
  '  showErrorMessage: async () => undefined,',
  '  showQuickPick: async () => undefined,',
  '  showInputBox: async () => undefined,',
  '  showOpenDialog: async () => undefined,',
  '  withProgress: async (_opts, task) => task({}),',
  '}',
  'const workspace = {',
  '  getConfiguration: (section) => ({',
  '    get: (k, d) => { const v = configValues.get(section + "." + k); return v !== undefined ? v : d },',
  '    inspect: (k) => { const v = configValues.get(section + "." + k); return v !== undefined ? { globalValue: v } : undefined },',
  '    update: async (k, v) => { configValues.set(section + "." + k, v) },',
  '  }),',
  '  onDidChangeConfiguration: settingsChanged.event,',
  '  onDidSaveTextDocument: (cb) => { saveDocListeners.push(cb); return new Disposable() },',
  '  registerTextDocumentContentProvider: () => new Disposable(),',
  '}',
  'const env = { clipboard: { writeText: async text => { clipboard.push(text) } } }',
  'module.exports = {',
  '  Disposable, EventEmitter, ThemeIcon, ThemeColor, TreeItem, Uri,',
  '  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },',
  '  StatusBarAlignment: { Left: 1, Right: 2 },',
  '  ConfigurationTarget: { Global: 1, Workspace: 2 },',
  '  ProgressLocation: { Notification: 15 },',
  '  ViewColumn: { One: 1 },',
  '  commands, window, workspace, env, extensions,',
  '  __hooks: { extensionsChanged, settingsChanged, forwarded, extensions, editors, clipboard, registeredCommands, registeredTreeViews, registeredWebviewViews, shownStatusBars, createdPanels, saveDocListeners, configValues },',
  '}',
].join('\n')

describe('UniStorage bundle activation & wiring smoke test', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistorage-bundle-'))
  const nodeRequire = createRequire(import.meta.url)
  const moduleApi = nodeRequire('node:module')
  const originalResolveFilename = moduleApi._resolveFilename

  let hooks
  let ext
  const subscriptions = []

  it('dist/extension.js exists and has zero external @uni/* imports', () => {
    assert.ok(fs.existsSync(distExtension), 'dist/extension.js missing')
    const bundleSrc = fs.readFileSync(distExtension, 'utf8')
    assert.ok(!/require\((['"])@uni\//.test(bundleSrc), 'bundle still contains require("@uni/...")')
  })

  it('activates cleanly in isolation, registers all declared commands + aliases, and mounts unistorage.nav', async () => {
    const isolatedExt = path.join(tempDir, 'extension.js')
    const mockVscodePath = path.join(tempDir, 'mockVscode.cjs')
    fs.copyFileSync(distExtension, isolatedExt)
    fs.writeFileSync(mockVscodePath, MOCK_VSCODE_SOURCE)
    const mockVscodeReal = fs.realpathSync(mockVscodePath)

    moduleApi._resolveFilename = function patchedResolve(request, ...rest) {
      if (request === 'vscode') return mockVscodeReal
      if (request === '@uni/gateway-client' || request.startsWith('@uni/')) {
        throw Object.assign(new Error(`Cannot find module '${request}'`), { code: 'MODULE_NOT_FOUND' })
      }
      return originalResolveFilename.apply(this, [request, ...rest])
    }

    const reqFromTemp = createRequire(path.join(tempDir, 'anchor.js'))
    ext = reqFromTemp('./extension.js')
    assert.equal(typeof ext.activate, 'function')
    assert.equal(typeof ext.deactivate, 'function')

    ext.activate({ subscriptions })

    hooks = reqFromTemp('./mockVscode.cjs').__hooks
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
    const declared = pkg.contributes.commands.map((c) => c.command)

    const provider = hooks.editors.get('unistorage.dataset-editor')
    let receive
    await provider.resolveCustomTextEditor({ uri: { path: '/tables/demo.unidataset', query: 'id=t%231' } }, {
      onDidChangeViewState() {}, onDidDispose() {},
      webview: { onDidReceiveMessage(handler) { receive = handler }, postMessage: async () => true },
    })
    receive({ type: 'copy-cell-ref', id: 'not-the-active-table', rowId: 'r:1', colId: 'col A/1' })
    assert.deepEqual(hooks.clipboard, ['unidataset://tables/t%231#cell=r%3A1:col%20A%2F1'])
    assert.equal(declared.length, 41)
    const missing = declared.filter((id) => !hooks.registeredCommands.has(id))
    assert.deepEqual(missing, [], `missing commands: ${missing.join(', ')}`)
    assert.ok(hooks.registeredCommands.has('unistorage.openWorkspaceEntry'))
    assert.ok(hooks.registeredCommands.has('unistorage.ensurePluginZones'))
    assert.ok(hooks.registeredCommands.has('unistorage.views.create'))
    assert.ok(hooks.registeredCommands.has('unistorage.views.openSourceFile'))
    assert.ok(hooks.registeredCommands.has('unistorage.views.delete'))
    assert.ok(hooks.registeredCommands.has('unistorage.mounts.declare'))
    assert.ok(hooks.registeredCommands.has('unistorage.mounts.remove'))
    assert.ok(hooks.registeredCommands.has('unistorage.focusBottomInspector'))
    assert.ok(hooks.registeredCommands.has('unistorage.openQueryConsole'))
    assert.ok(hooks.registeredCommands.has('unistorage.newDataset'))
    assert.ok(hooks.registeredCommands.has('unistorage.openSystemTable'))
    assert.ok(hooks.registeredCommands.has('unistorage.syncDbFiles'))
    assert.ok(hooks.registeredCommands.has('unistorage.openDbSourceFile'))
    assert.ok(hooks.registeredCommands.has('unidataset.openDataset'))
    assert.ok(hooks.registeredCommands.has('unidataset.openQueryConsole'))
    assert.ok(hooks.registeredCommands.has('unidataset.newDataset'))
    assert.ok(hooks.registeredCommands.has('unidataset.refresh'))
    assert.ok(hooks.saveDocListeners.length >= 1, 'expected onDidSaveTextDocument watcher for .usv files')
    // Trigger save event on a .usv file to ensure watcher executes cleanly
    hooks.saveDocListeners.forEach((cb) => cb({ uri: { fsPath: '/tmp/workspace/UniMaterials/demo.usv' }, fileName: '/tmp/workspace/UniMaterials/demo.usv' }))

    const navEntry = hooks.registeredTreeViews.find((t) => t.id === 'unistorage.nav')
    assert.ok(navEntry, 'unistorage.nav tree view should be registered')
    const datasetsEntry = hooks.registeredTreeViews.find((t) => t.id === 'unistorage.datasets')
    assert.ok(datasetsEntry, 'unistorage.datasets tree view should be registered')
    const dsRoots = await datasetsEntry.opts.treeDataProvider.getChildren()
    const sysGroup = dsRoots.find((n) => n.kind === 'systemTablesGroup')
    assert.ok(sysGroup, 'expected top-level systemTablesGroup node in unistorage.datasets')
    const sysGroupItem = datasetsEntry.opts.treeDataProvider.getTreeItem(sysGroup)
    assert.equal(sysGroupItem.label, '系统表 (Read-Only + Append)')
    assert.equal(sysGroupItem.contextValue, 'unidataset.systemTablesGroup')
    const sysChildren = await datasetsEntry.opts.treeDataProvider.getChildren(sysGroup)
    assert.equal(sysChildren.length, 2)
    assert.deepEqual(
      sysChildren.map((c) => c.tableId),
      ['vault_plugin_mounts', 'vault_files'],
    )
    const sysMountItem = datasetsEntry.opts.treeDataProvider.getTreeItem(sysChildren[0])
    assert.equal(sysMountItem.label, 'Vault-插件映射表 (.ustd)')
    assert.equal(sysMountItem.contextValue, 'unidataset.systemTable')
    assert.equal(sysMountItem.command.command, 'unistorage.openSystemTable')
    const tableCatNode = dsRoots.find((n) => n.kind === 'category' && n.category === 'tables')
    const graphCatNode = dsRoots.find((n) => n.kind === 'category' && n.category === 'graphs')
    assert.ok(tableCatNode && String(datasetsEntry.opts.treeDataProvider.getTreeItem(tableCatNode).description || '').includes('.ustd'))
    assert.ok(graphCatNode && String(datasetsEntry.opts.treeDataProvider.getTreeItem(graphCatNode).description || '').includes('.usgd'))
    const bottomInspectorEntry = hooks.registeredWebviewViews.find((w) => w.id === 'unistorage.bottomInspector')
    assert.ok(bottomInspectorEntry, 'unistorage.bottomInspector webview view provider should be registered')
    assert.equal(hooks.shownStatusBars.length, 1)

    // Verify bottomInspector registers onDidReceiveMessage BEFORE webview.html is set
    const insEvents = []
    let insHtmlVal = ''
    bottomInspectorEntry.provider.resolveWebviewView({
      webview: {
        options: {},
        get html() { return insHtmlVal },
        set html(v) { insEvents.push('setHtml'); insHtmlVal = v },
        postMessage: async () => true,
        onDidReceiveMessage: () => { insEvents.push('onDidReceiveMessage'); return { dispose() {} } },
      },
      onDidDispose: () => ({ dispose() {} }),
    })
    assert.deepEqual(insEvents, ['onDidReceiveMessage', 'setHtml'])
    assert.ok(insHtmlVal.includes('id="insPhysicalId"'))

    // Verify top-level 逻辑视图 (UniMaterials) (basesRoot) + 3 Physical Space Root nodes are returned even before server responds
    const roots = await navEntry.opts.treeDataProvider.getChildren()
    assert.equal(roots.length, 4)
    const basesRoot = roots.find((r) => r.kind === 'basesRoot')
    assert.ok(basesRoot, '逻辑视图 basesRoot node should exist at top level')
    const basesTreeItem = navEntry.opts.treeDataProvider.getTreeItem(basesRoot)
    assert.equal(basesTreeItem.label, '逻辑视图 (UniMaterials)')
    assert.equal(basesTreeItem.contextValue, 'unistorage.basesRoot')
    assert.ok(String(basesTreeItem.tooltip || '').includes('*.usv'), 'expected basesRoot tooltip to reference *.usv')
    const baseViewChildren = await navEntry.opts.treeDataProvider.getChildren(basesRoot)
    assert.equal(baseViewChildren.length, 5)
    assert.ok(baseViewChildren.every((c) => c.kind === 'baseView'))

    const spaceRoots = roots.filter((r) => r.kind === 'spaceRoot')
    assert.deepEqual(
      spaceRoots.map((r) => r.space),
      ['materials', 'workspace', 'product'],
    )
    for (const sr of spaceRoots) {
      const ti = navEntry.opts.treeDataProvider.getTreeItem(sr)
      assert.ok(String(ti.tooltip || '').includes('抽象资源集合 · 聚合所有已声明的物理目录'), `expected abstract collection tooltip on ${sr.space}`)
      assert.ok(String(ti.tooltip || '').includes('物理位置 · Unique ID 根'), `expected physical tooltip on ${sr.space}`)
    }
    const matChildren = await navEntry.opts.treeDataProvider.getChildren(spaceRoots[0])
    assert.ok(matChildren.some((n) => n.kind === 'mountsGroup' && n.space === 'materials'))
    const sections = matChildren.filter((n) => n.kind === 'section')
    assert.equal(sections.length, 4)
    assert.deepEqual(
      sections.map((s) => s.id),
      ['views', 'zones', 'smartCollections', 'tags'],
    )
    const viewsChildren = await navEntry.opts.treeDataProvider.getChildren(sections[0])
    assert.equal(viewsChildren.length, 8)
    assert.equal(viewsChildren.filter((n) => n.kind === 'filter').length, 7)
    const zoteroColNode = viewsChildren.find((n) => n.kind === 'section' && n.id === 'collections')
    assert.ok(zoteroColNode, 'Zotero 文献合集 should be nested inside 视图')
    assert.equal(zoteroColNode.label, 'Zotero 文献合集')
    const zoteroTreeItem = navEntry.opts.treeDataProvider.getTreeItem(zoteroColNode)
    assert.ok(String(zoteroTreeItem.tooltip || '').includes('Workspace/UniPapers'))
    const matZoneSection = sections.find((s) => s.id === 'zones')
    assert.ok(matZoneSection && matZoneSection.label.startsWith('类型分区'))
    const matZoneChildren = await navEntry.opts.treeDataProvider.getChildren(matZoneSection)
    assert.equal(matZoneChildren.length, 8)
    const wsChildren = await navEntry.opts.treeDataProvider.getChildren(spaceRoots[1])
    assert.equal(wsChildren.filter((n) => n.kind === 'pluginZone').length, 11)
    const wsOther = wsChildren.filter((n) => n.kind === 'otherGroup')
    assert.ok(wsOther.length === 0 || (wsOther.length === 1 && wsOther[0].workspaceEntries.length > 0))
    const prodChildren = await navEntry.opts.treeDataProvider.getChildren(spaceRoots[2])
    assert.equal(prodChildren.filter((n) => n.kind === 'pluginZone').length, 11)

    // Verify onDidReceiveMessage is registered BEFORE webview.html is assigned
    await hooks.registeredCommands.get('unistorage.openWorkbench')()
    assert.equal(hooks.createdPanels.length, 1)
    const panel = hooks.createdPanels[0]
    const msgIdx = panel.events.indexOf('onDidReceiveMessage')
    const htmlIdx = panel.events.indexOf('setHtml')
    assert.ok(msgIdx >= 0 && htmlIdx > msgIdx, `expected onDidReceiveMessage before setHtml, got ${JSON.stringify(panel.events)}`)
    assert.ok(panel.webview.html.includes('id="tabMaterials"'))
    assert.ok(panel.webview.html.includes('id="tabWorkspace"'))
    assert.ok(panel.webview.html.includes('id="tabProduct"'))

    await new Promise((r) => setTimeout(r, 30))
  })

  it('yields all shared aliases to UniData when enabled and reclaims them after removal', async () => {
    const legacy = [
      'openDataset', 'openQueryConsole', 'createDatasetItem', 'refresh', 'openDynamics',
      'renameDatasetItem', 'deleteDatasetItem', 'saveDatasetItem', 'reloadDatasetItem', 'exportTableToUniOffice',
    ]
    const payload = { category: 'tables', id: 'synthetic', name: 'Demo' }
    for (const name of [...legacy, 'newDataset']) {
      const target = { createDatasetItem: 'newDataset', refresh: 'refreshDatasets' }[name] || name
      await hooks.registeredCommands.get('unidataset.' + name)(payload)
      assert.deepEqual(hooks.forwarded.at(-1), ['unistorage.' + target, payload])
      assert.ok(hooks.registeredCommands.has('unistorage.' + target))
    }
    hooks.extensions.enabled = true
    hooks.extensionsChanged.fire()
    for (const name of legacy) assert.ok(!hooks.registeredCommands.has('unidataset.' + name))
    assert.ok(hooks.registeredCommands.has('unidataset.newDataset'))
    hooks.extensions.enabled = false
    hooks.extensionsChanged.fire()
    hooks.extensionsChanged.fire()
    for (const name of legacy) assert.ok(hooks.registeredCommands.has('unidataset.' + name))
  })

  it('retains existing sync preferences until explicit UniStorage settings override them', async () => {
    const messages = []
    const editor = hooks.editors.get('unistorage.dataset-editor')
    await editor.resolveCustomTextEditor({ uri: { path: '/tables/demo.unistorage-dataset', query: '' } }, {
      onDidChangeViewState() {}, onDidDispose() {},
      webview: { onDidReceiveMessage() {}, postMessage: async message => messages.push(message) },
    })
    const update = (section, autoSync, autoSyncDelayMs) => {
      hooks.configValues.set(section + '.autoSync', autoSync)
      hooks.configValues.set(section + '.autoSyncDelayMs', autoSyncDelayMs)
      hooks.settingsChanged.fire({ affectsConfiguration: key => key === section + '.autoSync' })
      assert.deepEqual(messages.at(-1), { type: 'config', autoSync, autoSyncDelayMs })
    }
    update('unidataset', false, 860)
    update('unistorage', true, 440)
  })

  it('executes workbench inline script cleanly in simulated DOM and handles 3-Space state & switching', () => {
    const panel = hooks.createdPanels[0]
    assert.ok(panel, 'expected workbench panel to exist')
    const scriptMatch = /<script nonce="[^"]+">\s*([\s\S]*?)\s*<\/script>/.exec(panel.webview.html)
    assert.ok(scriptMatch && scriptMatch[1], 'expected inline script in webview HTML')

    const elements = new Map()
    const windowListeners = new Map()
    const postedMessages = []

    function makeNode(tag) {
      const listeners = new Map()
      const children = []
      const classes = new Set()
      let text = ''
      const node = {
        tagName: String(tag || 'div').toUpperCase(),
        nodeName: String(tag || 'div').toLowerCase(),
        nodeType: 1,
        style: {},
        value: '',
        checked: false,
        disabled: false,
        colSpan: 1,
        attributes: [],
        childNodes: children,
        classList: {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          toggle: (c, force) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c)
              else classes.add(c)
            } else if (force) classes.add(c)
            else classes.delete(c)
          },
          contains: (c) => classes.has(c),
        },
        set className(v) {
          classes.clear()
          for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c)
        },
        get className() {
          return Array.from(classes).join(' ')
        },
        set textContent(v) {
          text = String(v ?? '')
          children.length = 0
        },
        get textContent() {
          return text || children.map((c) => c.textContent || '').join('')
        },
        appendChild: (c) => {
          children.push(c)
          return c
        },
        setAttribute: (k, v) => {
          node.attributes.push({ name: k, value: v })
        },
        addEventListener: (ev, cb) => {
          if (!listeners.has(ev)) listeners.set(ev, [])
          listeners.get(ev).push(cb)
        },
        dispatchEvent: (ev, payload) => {
          for (const cb of listeners.get(ev) || []) cb(payload || { target: node, stopPropagation() {} })
        },
        querySelector: () => null,
      }
      return node
    }

    const idMatches = Array.from(panel.webview.html.matchAll(/id="([^"]+)"/g)).map((m) => m[1])
    for (const id of idMatches) {
      elements.set(id, makeNode('div'))
    }
    elements.get('spaceWorkspace').classList.add('hidden')
    elements.get('spaceProduct').classList.add('hidden')

    const sandbox = {
      acquireVsCodeApi: () => ({
        postMessage: (m) => postedMessages.push(m),
      }),
      document: {
        readyState: 'complete',
        getElementById: (id) => {
          if (!elements.has(id)) elements.set(id, makeNode('div'))
          return elements.get(id)
        },
        createElement: (tag) => makeNode(tag),
        createElementNS: (_ns, tag) => makeNode(tag),
        createTextNode: (t) => ({ nodeType: 3, textContent: String(t || '') }),
        addEventListener: () => undefined,
      },
      window: {
        addEventListener: (ev, cb) => {
          if (!windowListeners.has(ev)) windowListeners.set(ev, [])
          windowListeners.get(ev).push(cb)
        },
      },
      DOMParser: class {
        parseFromString() {
          return {
            documentElement: makeNode('svg'),
            querySelector: () => null,
          }
        }
      },
      Map,
      Set,
      Array,
      Object,
      String,
      Number,
      Boolean,
      JSON,
      Date,
      Math,
    }

    vm.runInNewContext(scriptMatch[1], sandbox, { filename: 'workbench-dom-sim.js' })
    assert.deepEqual(postedMessages[0], { type: 'ready' })

    const onMessage = (windowListeners.get('message') || [])[0]
    assert.ok(onMessage, 'expected window message listener')

    onMessage({
      data: {
        type: 'state',
        activeSpace: 'materials',
        summary: {
          serverUrl: 'http://127.0.0.1:47290',
          vaultRoot: '/tmp/vault',
          materialsRoot: '/tmp/materials',
          productRoot: '/tmp/product',
          vaultMapCount: 4,
          productInfo: { artifactCount: 2 },
        },
        info: {
          materialsRoot: '/tmp/materials',
          workspaceRoot: '/tmp/vault',
          productRoot: '/tmp/product',
          counts: { items: 3, attachments: 1, annotations: 0, tags: 1, collections: 1, smartCollections: 0 },
        },
        items: [],
        collections: [],
        smartCollections: [],
        tagTree: [],
        storageMounts: [
          { id: 'builtin:materials', absPath: '/tmp/materials', role: 'materials', label: 'materials', builtin: true, exists: true },
          { id: 'm-custom-1', absPath: '/Users/demo/ExternalPapers', role: 'materials', zoneSlug: 'papers', label: 'ExternalPapers', builtin: false, exists: true },
          { id: 'builtin:workspace', absPath: '/tmp/vault', role: 'workspace', label: 'vault', builtin: true, exists: true },
          { id: 'builtin:product', absPath: '/tmp/product', role: 'product', label: 'product', builtin: true, exists: true },
        ],
        workspaceDir: '',
        workspaceEntries: [{ name: 'main.um', path: 'main.um', kind: 'map', mtimeMs: 1000 }],
        productDir: '',
        productEntries: [{ name: 'diagram.svg', relPath: 'diagram.svg', type: 'file', size: 120, mtimeMs: 1000 }],
      },
    })

    assert.equal(elements.get('stripMaterialsPath').textContent, 'materials')
    assert.equal(elements.get('stripMaterialsPath').title, 'materialsRoot: /tmp/materials')
    assert.equal(elements.get('stripWorkspacePath').textContent, 'vault')
    assert.equal(elements.get('stripWorkspacePath').title, 'workspaceRoot: /tmp/vault')
    assert.equal(elements.get('stripProductPath').textContent, 'product')
    assert.equal(elements.get('stripProductPath').title, 'productRoot: /tmp/product')
    assert.equal(elements.get('wsTableBody').childNodes.length, 1)
    assert.equal(elements.get('prodTableBody').childNodes.length, 1)
    assert.equal(elements.get('matZonesStrip').childNodes.length, 10)
    assert.equal(elements.get('wsZonesStrip').childNodes.length, 13)
    assert.equal(elements.get('prodZonesStrip').childNodes.length, 13)
    assert.equal(elements.get('mountsBar').classList.contains('hidden'), false)
    assert.equal(elements.get('mountsChips').childNodes.length, 2)

    // Trigger declare mount secondary button
    elements.get('btnDeclareMount').dispatchEvent('click')
    assert.deepEqual(postedMessages.at(-1), { type: 'mountsDeclare', role: 'materials' })

    // Trigger ensureZones secondary button
    elements.get('btnEnsureZones').dispatchEvent('click')
    assert.deepEqual(postedMessages.at(-1), { type: 'ensureZones' })

    // Jump from Zotero 文献合集 physical location link to Workspace/UniPapers
    elements.get('btnJumpUniPapers').dispatchEvent('click')
    assert.equal(elements.get('spaceWorkspace').classList.contains('hidden'), false)
    assert.deepEqual(postedMessages.at(-1), { type: 'switchSpace', space: 'workspace', dir: 'UniPapers' })

    // Switch to Workspace and Product tabs
    elements.get('tabWorkspace').dispatchEvent('click')
    assert.equal(elements.get('spaceWorkspace').classList.contains('hidden'), false)
    assert.equal(elements.get('spaceMaterials').classList.contains('hidden'), true)
    assert.deepEqual(postedMessages.at(-1), { type: 'switchSpace', space: 'workspace' })

    elements.get('tabProduct').dispatchEvent('click')
    assert.equal(elements.get('spaceProduct').classList.contains('hidden'), false)
    assert.deepEqual(postedMessages.at(-1), { type: 'switchSpace', space: 'product' })

    // Deliver productPreview with SVG + text
    onMessage({
      data: {
        type: 'productPreview',
        relPath: 'diagram.svg',
        absPath: '/tmp/product/diagram.svg',
        isBinary: false,
        readResult: { relPath: 'diagram.svg', content: '<svg><rect width="10" height="10"/></svg>', size: 42, mtimeMs: 1000 },
      },
    })
    assert.ok(elements.get('prodPreviewPane').childNodes.length >= 3)

    // Switch to Logical Views (Bases) domain and verify all 4 layouts + property filter
    elements.get('domainViews').dispatchEvent('click')
    assert.equal(elements.get('domainViewsPane').classList.contains('hidden'), false)
    assert.equal(elements.get('mountsBar').classList.contains('hidden'), true)
    assert.equal(elements.get('spaceProduct').classList.contains('hidden'), true)
    assert.equal(postedMessages.at(-1).type, 'switchDomain')
    assert.equal(postedMessages.at(-1).domain, 'views')

    onMessage({
      data: {
        type: 'basesState',
        views: [
          { id: 'builtin:all-files', name: '全部文件', builtin: true, source: { spaces: ['materials', 'workspace', 'product'] }, layout: 'table', groupBy: 'none', sortBy: 'mtimeDesc' },
        ],
        activeViewId: 'builtin:all-files',
        items: [
          {
            physicalId: 'workspace://Science&Tech/Engineer/信号系统.um',
            space: 'workspace',
            relPath: 'Science&Tech/Engineer/信号系统.um',
            name: '信号系统.um',
            ext: '.um',
            zoneSlug: 'unimap',
            zoneName: 'UniMap',
            kind: 'map',
            mtimeMs: Date.now() - 60000,
            tags: ['dsp'],
            note: '课程思维导图',
            properties: { priority: 'high' },
          },
        ],
        total: 1,
      },
    })
    assert.equal(elements.get('basesStatusSummary').textContent, '1 项')
    assert.ok(elements.get('basesCanvas').childNodes.length >= 1)

    for (const layoutBtnId of ['baseLayoutCards', 'baseLayoutList', 'baseLayoutBoard', 'baseLayoutTable']) {
      elements.get(layoutBtnId).dispatchEvent('click')
      assert.ok(elements.get('basesCanvas').childNodes.length >= 1, `expected canvas content for ${layoutBtnId}`)
    }

    // Add a Unified Filter Rule (regex matches on file.name) and switch combinator to OR
    elements.get('baseFilterField').value = 'file.name'
    elements.get('baseFilterOp').value = 'matches'
    elements.get('baseFilterValue').value = '\\.um$'
    elements.get('btnAddBaseFilterRule').dispatchEvent('click')
    assert.equal(postedMessages.at(-1).type, 'basesQuery')
    assert.deepEqual(
      JSON.parse(JSON.stringify(postedMessages.at(-1).view.filterGroup.rules)),
      [{ field: 'file.name', op: 'matches', value: '\\.um$' }],
    )

    elements.get('baseFilterCombinator').value = 'or'
    elements.get('baseFilterCombinator').dispatchEvent('change', { target: elements.get('baseFilterCombinator') })
    assert.equal(postedMessages.at(-1).type, 'basesQuery')
    assert.equal(postedMessages.at(-1).view.filterGroup.combinator, 'or')
  })

  after(() => {
    if (ext) ext.deactivate()
    for (const s of subscriptions) {
      if (s && typeof s.dispose === 'function') s.dispose()
    }
    moduleApi._resolveFilename = originalResolveFilename
    fs.rmSync(tempDir, { recursive: true, force: true })
  })
})
