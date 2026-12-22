import test from 'node:test'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSingleHostVsix, inspectSingleHostVsix } from '../scripts/build-vsix.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const unionDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(unionDir, '..')

const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-80-unit-compile-'))
const compileRes = await buildSingleHostVsix({
  repoRoot,
  compileOnly: true,
  outDir: compileDir,
})
assert.equal(compileRes.ok, true)

// Bundle host/kernel.ts into CommonJS for unit testing with mock vscode adapter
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
const manifestReport = JSON.parse(
  fs.readFileSync(path.join(compileDir, 'dist', 'manifest-report.json'), 'utf8'),
)
const packageManifest = JSON.parse(
  fs.readFileSync(path.join(compileDir, 'package.single-host.json'), 'utf8'),
)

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
    dump() {
      return Object.fromEntries(store.entries())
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
  const openDocListeners = []
  const activeEditorListeners = []
  const workspaceFolderListeners = []
  const contexts = new Map()
  const warnings = []
  const errors = []
  const infos = []
  const openedPanels = []

  const adapter = {
    extensionId: 'union.union',
    version: '2.1.0',
    extensionPath: compileDir,
    globalStoragePath: options.globalStoragePath ?? path.join(compileDir, 'global-storage'),
    workspaceState,
    globalState,
    workspaceFolders: options.workspaceFolders ?? [],
    textDocuments: options.textDocuments ?? [],
    activeTextEditor: options.activeTextEditor,
    extensionsAll: options.extensionsAll ?? [{ id: 'union.union', isActive: true, packageJSON: { version: '2.1.0' } }],
    contexts,
    warnings,
    errors,
    infos,
    openedPanels,
    treeViews,
    webviewViews,
    customEditors,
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
      const visListeners = []
      const tv = {
        visible: false,
        onDidChangeVisibility(listener) {
          visListeners.push(listener)
          return { dispose: () => {} }
        },
        dispose() {
          treeViews.delete(viewId)
        },
        _setVisible(v) {
          tv.visible = v
          for (const l of visListeners) l({ visible: v })
        },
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
      const panel = {
        viewType,
        title,
        webview: { html: '', options: {} },
        onDidDispose(listener) {
          disposeListeners.push(listener)
          return { dispose: () => {} }
        },
        dispose() {
          for (const l of disposeListeners) l()
        },
      }
      openedPanels.push(panel)
      return panel
    },
    onDidOpenTextDocument(listener) {
      openDocListeners.push(listener)
      return { dispose: () => {} }
    },
    onDidChangeActiveTextEditor(listener) {
      activeEditorListeners.push(listener)
      return { dispose: () => {} }
    },
    onDidChangeWorkspaceFolders(listener) {
      workspaceFolderListeners.push(listener)
      return { dispose: () => {} }
    },
    async showInformationMessage(msg, ...items) {
      infos.push(msg)
      return options.onMessage?.('info', msg, items)
    },
    async showWarningMessage(msg, ...items) {
      warnings.push(msg)
      return options.onMessage?.('warn', msg, items)
    },
    async showErrorMessage(msg, ...items) {
      errors.push(msg)
      return options.onMessage?.('error', msg, items)
    },
    async focus(document) {
      adapter.activeTextEditor = document && {document}
      for (const fn of activeEditorListeners) await fn(adapter.activeTextEditor)
    },
    async emitOpenTextDocument(doc) {
      for (const l of openDocListeners) {
        await l(doc)
      }
    },
  }

  return adapter
}

test('1. empty window startup loads 0 functional modules and 0 builtin files', async () => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })

  await kernel.start()
  const diag = kernel.getDiagnostics()

  assert.equal(diag.hostKind, 'single-host')
  assert.equal(diag.extensionId, 'union.union')
  assert.deepEqual(diag.activatedModules, [])
  assert.equal(diag.registeredModules.length, 18)
  assert.equal(diag.loadedBuiltinFiles.length, 0)
  assert.equal(diag.totalLoadCount, 0)
  assert.equal(diag.totalSetupCount, 0)
  assert.equal(diag.startupSecretProbeCount, 0)
  assert.equal(diag.coexistenceWarnings.length, 0)

  for (const id of diag.registeredModules) {
    const stats = kernel.getLoadStats(id)
    assert.equal(stats.state, 'registered')
    assert.equal(stats.loadCount, 0)
    assert.equal(stats.setupCount, 0)
  }

  await kernel.dispose()
})

test('core host loads without the optional SQLite runtime', () => {
  const run = spawnSync(process.execPath, ['--no-experimental-sqlite', '-e', 'require(process.argv[1])', kernelBundlePath], {encoding: 'utf8'})
  assert.equal(run.status, 0, run.stderr)
})

test('only the foreground document owns context and returning to it refreshes text', async t => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({adapter, manifestReport, packageManifest, builtinBaseDir:path.join(compileDir,'dist')})
  await kernel.start()
  t.after(() => kernel.dispose())
  const bus = kernel.getPublicApi().frontendServices.bus
  const doc = (folder, text) => ({
    languageId: 'unidit-type', getText: () => text,
    uri: {scheme:'file', fsPath: '/tmp/'+folder+'/same.ud', toString: () => 'file:///tmp/'+folder+'/same.ud'},
  })
  const a = doc('a','A1'), b = doc('b','B1')
  await adapter.focus(a)
  await adapter.emitOpenTextDocument(b)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(bus.activeDocument.content, 'A1')
  await adapter.focus(b)
  await adapter.focus(doc('a','A2'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(bus.activeDocument.content, 'A2')
  assert.equal(bus.activeDocument.dirty, false)
  await adapter.focus(undefined)
  assert.equal(bus.activeDocument, undefined)
})

test('2. command, view, customEditor, and language triggers lazily load ONLY target module once', async () => {
  const adapter = createMockVscodeAdapter({
    workspaceFolders: [{ name: 'ws-1', uri: { fsPath: '/tmp/ws-1', toString: () => 'file:///tmp/ws-1' } }],
  })
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()

  // A) onCommand trigger -> loads ONLY uniidentity once, even under concurrent calls
  const [c1, c2] = await Promise.all([
    adapter.executeCommand('uniidentity.openStudio'),
    adapter.executeCommand('uniidentity.refresh'),
  ])
  assert.equal(c1.ok, true)
  assert.equal(c1.moduleId, 'uniidentity')
  assert.equal(c2.ok, true)
  assert.equal(kernel.getLoadStats('uniidentity').loadCount, 1)
  assert.equal(kernel.getLoadStats('uniidentity').setupCount, 1)
  assert.deepEqual(kernel.getDiagnostics().activatedModules, ['union.uniidentity'])
  assert.equal(kernel.getLoadStats('unichem').loadCount, 0)
  assert.equal(kernel.getLoadStats('unimap').loadCount, 0)

  // B) onView (TreeView + WebviewView) -> loads ONLY target module once
  const uniskillsTree = adapter.treeViews.get('uniskills.tree')
  const treeItems = await uniskillsTree.provider.getChildren()
  assert.ok(Array.isArray(treeItems) && treeItems.length > 0)
  assert.equal(kernel.getLoadStats('uniskills').loadCount, 1)
  assert.equal(kernel.getLoadStats('uniagents').loadCount, 0)

  const agentsWebview = adapter.webviewViews.get('uniagents.chatView')
  const mockWv = { viewType: 'uniagents.chatView', webview: { html: '', options: {} } }
  await agentsWebview.resolveWebviewView(mockWv, {}, {})
  assert.match(mockWv.webview.html, /uniagents/)
  assert.equal(kernel.getLoadStats('uniagents').loadCount, 1)

  // C) onCustomEditor (file-restore) -> loads ONLY unichem once
  const ce = adapter.customEditors.get('unichem.structureEditor')
  const cifUri = { fsPath: '/tmp/ws-1/sample.cif', scheme: 'file', toString: () => 'file:///tmp/ws-1/sample.cif' }
  const customDoc = await ce.openCustomDocument(cifUri, {}, {})
  const cePanel = adapter.createWebviewPanel('unichem.structureEditor', 'sample.cif')
  await ce.resolveCustomEditor(customDoc, cePanel, {})
  await ce.resolveCustomEditor(customDoc, cePanel, {}) // reopen does not re-load
  assert.match(cePanel.webview.html, /unichem\.structureEditor/)
  assert.equal(kernel.getLoadStats('unichem').loadCount, 1)
  assert.equal(kernel.getLoadStats('unimap').loadCount, 0)

  // D) onLanguage -> loads ONLY unitime once
  await adapter.emitOpenTextDocument({
    languageId: 'unitime-plan',
    uri: { scheme: 'file', fsPath: '/tmp/ws-1/plan.utp', toString: () => 'file:///tmp/ws-1/plan.utp' },
    getText: () => '{}',
  })
  assert.equal(kernel.getLoadStats('unitime').loadCount, 1)
  assert.equal(kernel.getLoadStats('unipapers').loadCount, 0)

  // E) Runtime command alias unidataset.newDataset -> lazily loads unistorage once
  const aliasRes = await adapter.executeCommand('unidataset.newDataset')
  assert.equal(aliasRes.ok, true)
  assert.equal(aliasRes.moduleId, 'unistorage')
  assert.equal(kernel.getLoadStats('unistorage').loadCount, 1)

  // Unrelated modules remain completely unloaded
  assert.equal(kernel.getLoadStats('unimap').loadCount, 0)
  assert.equal(kernel.getLoadStats('unipapers').loadCount, 0)
  assert.equal(kernel.getLoadStats('unidata').loadCount, 0)

  await kernel.dispose()
})

test('3. dependency topological activation loads target + declared dependencies once, leaving siblings unloaded', async () => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()

  let baseLoads = 0
  let depLoads = 0
  let siblingLoads = 0

  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'sample.base',
      version: '1.0.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: {},
      capabilities: ['service.export'],
      resourceRoot: 'modules/unimap',
      activationTriggers: ['explicit'],
    },
    load: async () => {
      baseLoads++
      return {
        setup(api) {
          api.provide({ tag: 'base-svc' })
        },
      }
    },
  })

  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'sample.consumer',
      version: '1.0.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: { 'sample.base': '^1.0.0' },
      capabilities: ['command.register'],
      resourceRoot: 'modules/unimap',
      activationTriggers: ['command:sample.consumer.ping'],
    },
    load: async () => {
      depLoads++
      return {
        setup(api) {
          const svc = api.service('sample.base')
          api.registerContribution('command', 'sample.consumer.ping', () => svc)
        },
      }
    },
  })

  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'sample.sibling',
      version: '1.0.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: {},
      capabilities: ['command.register'],
      resourceRoot: 'modules/unimap',
      activationTriggers: ['command:sample.sibling.noop'],
    },
    load: async () => {
      siblingLoads++
      return { setup() {} }
    },
  })

  const res = await adapter.executeCommand('sample.consumer.ping')
  assert.equal(res.ok, true)
  assert.deepEqual(res.value, { tag: 'base-svc' })
  assert.equal(baseLoads, 1)
  assert.equal(depLoads, 1)
  assert.equal(siblingLoads, 0)
  assert.equal(kernel.getLoadStats('sample.base').loadCount, 1)
  assert.equal(kernel.getLoadStats('sample.consumer').loadCount, 1)
  assert.equal(kernel.getLoadStats('sample.sibling').loadCount, 0)

  await kernel.dispose()
})

test('4. per-workspace enable/disable persists per workspace, intercepts triggers, and re-enables cleanly', async () => {
  const wsAState = createMockMemento()
  const wsBState = createMockMemento()

  const adapterA1 = createMockVscodeAdapter({
    workspaceState: wsAState,
    workspaceFolders: [{ name: 'ws-A', uri: { fsPath: '/tmp/ws-A', toString: () => 'file:///tmp/ws-A' } }],
  })
  const kernelA1 = new SingleHostKernel({
    adapter: adapterA1,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernelA1.start()

  await kernelA1.setModuleEnabled('unipapers', false)
  assert.equal(adapterA1.contexts.get('union.module.unipapers.disabled'), true)
  assert.equal(kernelA1.isModuleEnabled('unipapers'), false)

  // Command interception without loading
  const cmdBlocked = await adapterA1.executeCommand('unipapers.openPdfForAnnotation')
  assert.equal(cmdBlocked.ok, false)
  assert.equal(cmdBlocked.intercepted, true)
  assert.equal(cmdBlocked.reason, 'MODULE_DISABLED')
  assert.equal(kernelA1.getLoadStats('unipapers').loadCount, 0)

  // CustomEditor interception without loading -> fallback HTML
  const pdfEditor = adapterA1.customEditors.get('unipapers.pdfViewer')
  const pdfPanel = adapterA1.createWebviewPanel('unipapers.pdfViewer', 'paper.pdf')
  await pdfEditor.resolveCustomEditor(
    { uri: { fsPath: '/tmp/ws-A/paper.pdf', scheme: 'file', toString: () => 'file:///tmp/ws-A/paper.pdf' } },
    pdfPanel,
    {},
  )
  assert.match(pdfPanel.webview.html, /disabled in this workspace/)
  assert.equal(kernelA1.getLoadStats('unipapers').loadCount, 0)
  await kernelA1.dispose()

  // Simulate reload of Workspace A with persisted wsAState -> stays disabled
  const adapterA2 = createMockVscodeAdapter({
    workspaceState: wsAState,
    workspaceFolders: [{ name: 'ws-A', uri: { fsPath: '/tmp/ws-A', toString: () => 'file:///tmp/ws-A' } }],
  })
  const kernelA2 = new SingleHostKernel({
    adapter: adapterA2,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernelA2.start()
  assert.equal(kernelA2.isModuleEnabled('unipapers'), false)
  assert.equal(adapterA2.contexts.get('union.module.unipapers.disabled'), true)

  // Re-enable in Workspace A -> now loads cleanly
  await kernelA2.setModuleEnabled('unipapers', true)
  assert.equal(adapterA2.contexts.get('union.module.unipapers.disabled'), false)
  const cmdOk = await adapterA2.executeCommand('unipapers.openPdfForAnnotation')
  assert.equal(cmdOk.ok, true)
  assert.equal(kernelA2.getLoadStats('unipapers').loadCount, 1)
  await kernelA2.dispose()

  // Workspace B has independent workspaceState -> unipapers remains enabled
  const adapterB = createMockVscodeAdapter({
    workspaceState: wsBState,
    workspaceFolders: [{ name: 'ws-B', uri: { fsPath: '/tmp/ws-B', toString: () => 'file:///tmp/ws-B' } }],
  })
  const kernelB = new SingleHostKernel({
    adapter: adapterB,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernelB.start()
  assert.equal(kernelB.isModuleEnabled('unipapers'), true)
  assert.equal(adapterB.contexts.get('union.module.unipapers.disabled'), false)
  await kernelB.dispose()
})

test('5. failing module isolates error, cleans partial resources, allows siblings, and retries cleanly', async () => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()

  let shouldFail = true
  let disposedPartial = false

  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'sample.flaky',
      version: '1.0.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: {},
      capabilities: ['command.register'],
      resourceRoot: 'modules/unichem',
      activationTriggers: ['command:sample.flaky.run'],
    },
    load: async () => ({
      setup(api) {
        api.onDispose(() => {
          disposedPartial = true
        })
        api.registerContribution('command', 'sample.flaky.run', () => 'ok-after-retry')
        if (shouldFail) {
          throw new Error('Synthetic setup crash (token=sk-1234567890abcdef)')
        }
      },
    }),
  })

  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'sample.healthy',
      version: '1.0.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: {},
      capabilities: ['command.register'],
      resourceRoot: 'modules/unimap',
      activationTriggers: ['command:sample.healthy.ping'],
    },
    load: async () => ({
      setup(api) {
        api.registerContribution('command', 'sample.healthy.ping', () => 'pong')
      },
    }),
  })

  // Trigger failing module -> isolated error, secret redacted, partial disposable rolled back
  const failRes = await adapter.executeCommand('sample.flaky.run')
  assert.equal(failRes.ok, false)
  assert.equal(failRes.reason, 'ACTIVATION_FAILED')
  assert.equal(failRes.errorMessage.includes('sk-1234567890abcdef'), false)
  assert.equal(disposedPartial, true)
  assert.equal(kernel.getLoadStats('sample.flaky').state, 'failed')
  assert.deepEqual(kernel.getDiagnostics().failedModules, ['sample.flaky'])

  // Sibling builtin AND sample modules still work completely normally
  const healthyRes = await adapter.executeCommand('sample.healthy.ping')
  assert.equal(healthyRes.ok, true)
  assert.equal(healthyRes.value, 'pong')
  const builtinRes = await adapter.executeCommand('uniidentity.openStudio')
  assert.equal(builtinRes.ok, true)

  // Clear fault and retry -> succeeds cleanly
  shouldFail = false
  await kernel.retryModule('sample.flaky', 'command:sample.flaky.run')
  assert.equal(kernel.getLoadStats('sample.flaky').state, 'active')
  const okAfterRetry = await adapter.executeCommand('sample.flaky.run')
  assert.equal(okAfterRetry.ok, true)
  assert.equal(okAfterRetry.value, 'ok-after-retry')

  await kernel.dispose()
})

test('6. #94 coexistence detection + #95 (user, workspace, module) state isolation', async () => {
  const adapter = createMockVscodeAdapter({
    extensionsAll: [
      { id: 'union.union', isActive: true, packageJSON: { version: '2.1.0' } },
      { id: 'union.unichem', isActive: true, packageJSON: { version: '2.0.0' } },
      { id: 'union.unimaterials', isActive: false, packageJSON: { version: '2.0.0' } },
      { id: 'ms-python.python', isActive: true, packageJSON: { version: '2025.0.0' } },
    ],
  })
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()

  const diag = kernel.getDiagnostics()
  assert.equal(diag.coexistenceWarnings.length, 2)
  assert.deepEqual(
    diag.coexistenceWarnings.map((w) => [w.extensionId, w.moduleId]),
    [
      ['union.unichem', 'unichem'],
      ['union.unimaterials', 'unistorage'],
    ],
  )
  assert.equal(diag.startupSecretProbeCount, 0)

  // Isolated state per (userId, workspaceId, moduleId)
  const s1 = kernel.getIsolatedState({ userId: 'alice', workspaceId: 'ws-1', moduleId: 'unichem' })
  const s2 = kernel.getIsolatedState({ userId: 'bob', workspaceId: 'ws-1', moduleId: 'unichem' })
  const s3 = kernel.getIsolatedState({ userId: 'alice', workspaceId: 'ws-2', moduleId: 'unichem' })
  assert.notEqual(s1.scopeDigest, s2.scopeDigest)
  assert.notEqual(s1.scopeDigest, s3.scopeDigest)
  await s1.setWorkspaceValue('lastCif', 'alpha.cif')
  assert.equal(s1.getWorkspaceValue('lastCif'), 'alpha.cif')
  assert.equal(s2.getWorkspaceValue('lastCif'), undefined)
  assert.equal(s3.getWorkspaceValue('lastCif'), undefined)

  await kernel.dispose()
})

test('7. single-host VSIX builder produces valid offline VSIX while preserving v2.0.0 legacy baseline', async () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'union-80-vsix-test-'))
  try {
    const outVsix = path.join(tmpOut, 'union.union-2.1.0.vsix')
    const res = await buildSingleHostVsix({ repoRoot, outVsix, version: '2.1.0' })
    assert.equal(res.ok, true)
    assert.equal(fs.existsSync(outVsix), true)
    assert.equal(fs.existsSync(`${outVsix}.sha256`), true)
    assert.match(res.vsixSha256, /^[0-9a-f]{64}$/)

    const inspected = inspectSingleHostVsix(outVsix, '2.1.0')
    assert.equal(inspected.commands, 352)
    assert.equal(inspected.views, 33)
    assert.equal(inspected.customEditors, 8)
    assert.equal(inspected.languages, 14)

    // Legacy v2.0.0 vscode-union/package.json remains intact for pack.py & basic/plugins
    const legacyUnion = JSON.parse(
      fs.readFileSync(path.join(unionDir, 'package.json'), 'utf8'),
    )
    assert.equal(Array.isArray(legacyUnion.extensionPack), true)
    assert.equal(legacyUnion.extensionPack.length, 13)
    assert.equal(legacyUnion.main, undefined)
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true })
  }
})

test.after(() => {
  fs.rmSync(compileDir, { recursive: true, force: true })
})

test('UniKeys proxies actually forward sidebar, browse and map actions exactly once', async t => {
  const adapter = createMockVscodeAdapter()
  const calls = []
  const execute = adapter.executeCommand
  adapter.executeCommand = async (id, ...args) => {
    if (id.startsWith('unikeys.') || id === 'setContext') return execute(id, ...args)
    calls.push(id)
  }
  const kernel = new SingleHostKernel({adapter, manifestReport, packageManifest, builtinBaseDir:path.join(compileDir,'dist')})
  await kernel.start()
  t.after(() => kernel.dispose())
  await adapter.executeCommand('unikeys.sidebarNavDown')
  await adapter.executeCommand('unikeys.browse.toggleSidebar')
  await adapter.executeCommand('unikeys.mindmapAddChild')
  assert.deepEqual(calls, ['list.focusDown','workbench.action.toggleSidebarVisibility','unimap.addChildNode'])
})
