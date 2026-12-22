import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSingleHostVsix } from '../scripts/build-vsix.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const unionDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(unionDir, '..')

const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-83-manager-compile-'))
const compileRes = await buildSingleHostVsix({
  repoRoot,
  compileOnly: true,
  outDir: compileDir,
})
assert.equal(compileRes.ok, true)

const req = createRequire(path.join(repoRoot, 'package.json'))
const esbuild = req('esbuild')
const kernelBundlePath = path.join(compileDir, 'dist', 'kernel-with-manager.cjs')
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

const viewBundlePath = path.join(compileDir, 'dist', 'manager-view.cjs')
await esbuild.build({
  entryPoints: [path.join(unionDir, 'src', 'manager', 'managerView.ts')],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  external: ['vscode'],
  outfile: viewBundlePath,
  logLevel: 'silent',
})

const { SingleHostKernel } = await import(pathToFileURL(kernelBundlePath).href)
const { renderManagerHtml } = await import(pathToFileURL(viewBundlePath).href)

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
  const contexts = new Map()
  const warnings = []
  const errors = []
  const infos = []
  const openedPanels = []

  return {
    extensionId: 'union.union',
    version: '2.1.0',
    extensionPath: compileDir,
    globalStoragePath: options.globalStoragePath ?? path.join(compileDir, 'global-storage'),
    workspaceState,
    globalState,
    workspaceFolders: options.workspaceFolders ?? [],
    textDocuments: options.textDocuments ?? [],
    activeTextEditor: options.activeTextEditor,
    extensionsAll: options.extensionsAll ?? [
      { id: 'union.union', isActive: true, packageJSON: { version: '2.1.0' } },
    ],
    contexts,
    warnings,
    errors,
    infos,
    openedPanels,
    registerCommand(id, handler) {
      commands.set(id, handler)
      return { dispose: () => commands.delete(id) }
    },
    async executeCommand(id, ...args) {
      if (id === 'setContext') {
        contexts.set(String(args[0]), args[1])
        return undefined
      }
      if (id === 'vscode.openWith') {
        infos.push(`openWith:${String(args[1])}`)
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
      const msgListeners = []
      const postedMessages = []
      const panel = {
        viewType,
        title,
        postedMessages,
        webview: {
          html: '',
          options: {},
          onDidReceiveMessage(listener) {
            msgListeners.push(listener)
            return { dispose: () => {} }
          },
          async postMessage(msg) {
            postedMessages.push(msg)
            return true
          },
          async emitMessage(msg) {
            const results = []
            for (const l of msgListeners) {
              results.push(await l(msg))
            }
            return results
          },
        },
        onDidDispose(listener) {
          disposeListeners.push(listener)
          return { dispose: () => {} }
        },
        reveal() {},
        dispose() {
          for (const l of disposeListeners) l()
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

test('1. manager enumerates all 18 builtin/standalone + dynamic modules without loading any module', async () => {
  const adapter = createMockVscodeAdapter({
    workspaceFolders: [{ name: 'ws-enum', uri: { fsPath: '/tmp/ws-enum', toString: () => 'file:///tmp/ws-enum' } }],
    extensionsAll: [
      { id: 'union.union', isActive: true, packageJSON: { version: '2.1.0' } },
      { id: 'union.unichem', isActive: true, packageJSON: { version: '2.0.0' } },
    ],
  })
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()

  const mgr = kernel.getManagerService()
  // Register a dynamic subplugin view
  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'ext.dynamic-viewer',
      version: '0.4.0',
      apiVersion: 1,
      boundary: 'dynamic',
      dependencies: {},
      capabilities: ['view.render', 'selection.emit'],
      optionalCapabilities: ['proposal.emit'],
      resourceRoot: 'modules/unimap',
      activationTriggers: ['view:ext.dynamic-viewer.main'],
      sha256: 'a'.repeat(64),
    },
    load: async () => ({
      setup() {},
    }),
  })
  mgr.registerSourceMetadata('ext.dynamic-viewer', {
    publisher: 'trusted-lab',
    displayName: 'Dynamic Crystal Inspector',
    sourceLabel: 'UniGateway Signed Dynamic Package',
  })
  mgr.setBackendStatus('unilab', { status: 'offline', reason: 'FlowEngine offline in test' })

  const snapshot = await adapter.executeCommand('union.manager.getStatus')
  assert.equal(snapshot.summary.total, 19)
  assert.equal(snapshot.summary.builtinCount, 13)
  assert.equal(snapshot.summary.standaloneCount, 5)
  assert.equal(snapshot.summary.dynamicCount, 1)
  assert.equal(snapshot.summary.unloadedCount, 19)
  assert.equal(snapshot.summary.activeCount, 0)

  // Opening the manager UI must also load 0 functional modules
  const panel = await adapter.executeCommand('union.manager.open')
  assert.equal(panel.viewType, 'union.subpluginManager')
  assert.match(panel.webview.html, /role="listbox"/)
  assert.match(panel.webview.html, /aria-checked="true"/)

  const diag = kernel.getDiagnostics()
  assert.equal(diag.totalLoadCount, 0)
  assert.equal(diag.loadedBuiltinFiles.length, 0)
  assert.equal(diag.startupSecretProbeCount, 0)

  const unichem = snapshot.modules.find((m) => m.moduleId === 'unichem')
  assert.equal(unichem.sourceKind, 'standalone')
  assert.equal(unichem.publisher, 'union')
  assert.equal(unichem.loadState, 'unloaded')
  assert.ok(unichem.coexistenceWarning)
  assert.ok(unichem.staticLimitations.some((s) => s.kind === 'customEditor'))

  const unimap = snapshot.modules.find((m) => m.moduleId === 'unimap')
  assert.equal(unimap.sourceKind, 'builtin')
  assert.equal(unimap.permissions.autoEscalatePermissions, false)

  const dyn = snapshot.modules.find((m) => m.moduleId === 'ext.dynamic-viewer')
  assert.equal(dyn.sourceKind, 'dynamic')
  assert.equal(dyn.publisher, 'trusted-lab')
  assert.equal(dyn.sha256, 'a'.repeat(64))

  const unilab = snapshot.modules.find((m) => m.moduleId === 'unilab')
  assert.equal(unilab.backendStatus, 'offline')
  assert.equal(unilab.loadState, 'unloaded')

  await kernel.dispose()
})

test('2. parallel 2-workspace enable/disable isolation persists per workspace without cross-bleed', async () => {
  const wsAState = createMockMemento()
  const wsBState = createMockMemento()

  const adapterA = createMockVscodeAdapter({
    workspaceState: wsAState,
    workspaceFolders: [{ name: 'Workspace Alpha', uri: { fsPath: '/tmp/ws-alpha', toString: () => 'file:///tmp/ws-alpha' } }],
  })
  const adapterB = createMockVscodeAdapter({
    workspaceState: wsBState,
    workspaceFolders: [{ name: 'Workspace Beta', uri: { fsPath: '/tmp/ws-beta', toString: () => 'file:///tmp/ws-beta' } }],
  })

  const kernelA = new SingleHostKernel({
    adapter: adapterA,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  const kernelB = new SingleHostKernel({
    adapter: adapterB,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })

  await Promise.all([kernelA.start(), kernelB.start()])

  const resDisable = await adapterA.executeCommand('union.manager.setModuleEnabled', 'unichem', false)
  assert.equal(resDisable.ok, true)
  assert.equal(resDisable.status, 'disabled')
  assert.ok(resDisable.reloadNotice.includes('自定义编辑器'))
  assert.ok(resDisable.fallbackOpeners.length >= 1)

  const snapA = await adapterA.executeCommand('union.manager.getStatus')
  const snapB = await adapterB.executeCommand('union.manager.getStatus')
  assert.equal(snapA.modules.find((m) => m.moduleId === 'unichem').loadState, 'disabled')
  assert.equal(snapB.modules.find((m) => m.moduleId === 'unichem').loadState, 'unloaded')
  assert.equal(snapB.modules.find((m) => m.moduleId === 'unichem').enabled, true)

  await kernelA.dispose()

  // Reopen Workspace Alpha with persisted wsAState -> stays disabled while Workspace Beta stays enabled
  const adapterA2 = createMockVscodeAdapter({
    workspaceState: wsAState,
    workspaceFolders: [{ name: 'Workspace Alpha', uri: { fsPath: '/tmp/ws-alpha', toString: () => 'file:///tmp/ws-alpha' } }],
  })
  const kernelA2 = new SingleHostKernel({
    adapter: adapterA2,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernelA2.start()

  const snapA2 = await adapterA2.executeCommand('union.manager.getStatus')
  assert.equal(snapA2.modules.find((m) => m.moduleId === 'unichem').enabled, false)
  assert.equal(snapA2.modules.find((m) => m.moduleId === 'unichem').loadState, 'disabled')
  assert.equal(kernelB.isModuleEnabled('unichem'), true)

  await Promise.all([kernelA2.dispose(), kernelB.dispose()])
})

test('3. enabling module with disabled dependencies explains impact without auto-escalating permissions', async () => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()

  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'sample.dep-base',
      version: '1.0.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: {},
      capabilities: ['service.export'],
      optionalCapabilities: ['workspace.fs'],
      resourceRoot: 'modules/unimap',
      activationTriggers: ['explicit'],
    },
    load: async () => ({
      setup(api) {
        api.provide({ ok: true })
      },
    }),
  })
  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'sample.dep-child',
      version: '1.0.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: { 'sample.dep-base': '^1.0.0' },
      capabilities: ['command.register'],
      resourceRoot: 'modules/unimap',
      activationTriggers: ['command:sample.dep-child.run'],
    },
    load: async () => ({
      setup(api) {
        api.registerContribution('command', 'sample.dep-child.run', () => 'ok')
      },
    }),
  })
  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'sample.missing-dep',
      version: '1.0.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: { 'sample.nonexistent': '^1.0.0' },
      capabilities: ['view.render'],
      resourceRoot: 'modules/unimap',
      activationTriggers: ['explicit'],
    },
    load: async () => ({ setup() {} }),
  })

  await kernel.setModuleEnabled('sample.dep-base', false, { cascade: true })
  await kernel.setModuleEnabled('sample.dep-child', false)

  // Try enabling sample.dep-child without enableDependencies -> prompts with dependency impact
  const blocked = await adapter.executeCommand('union.manager.setModuleEnabled', 'sample.dep-child', true)
  assert.equal(blocked.ok, false)
  assert.equal(blocked.status, 'dependency-confirmation-required')
  assert.equal(blocked.code, 'DEPENDENCY_DISABLED')
  assert.deepEqual(blocked.enableImpact.disabledDependencies, ['sample.dep-base'])
  assert.equal(blocked.enableImpact.autoEscalatePermissions, false)
  assert.equal(kernel.isModuleEnabled('sample.dep-child'), false)

  // Confirm enabling with dependencies -> both enabled, still unloaded (loadCount === 0), no permission escalation
  const enabledRes = await adapter.executeCommand('union.manager.setModuleEnabled', 'sample.dep-child', true, {
    enableDependencies: true,
  })
  assert.equal(enabledRes.ok, true)
  assert.equal(enabledRes.status, 'enabled')
  assert.equal(kernel.isModuleEnabled('sample.dep-base'), true)
  assert.equal(kernel.isModuleEnabled('sample.dep-child'), true)
  assert.equal(kernel.getLoadStats('sample.dep-base').loadCount, 0)
  assert.equal(kernel.getLoadStats('sample.dep-child').loadCount, 0)

  // Missing dependency is strictly blocked
  const missingRes = await adapter.executeCommand('union.manager.setModuleEnabled', 'sample.missing-dep', true)
  assert.equal(missingRes.ok, false)
  assert.equal(missingRes.status, 'blocked')
  assert.equal(missingRes.code, 'MISSING_DEPENDENCY')

  await kernel.dispose()
})

test('4. pre-disable safety checks block/confirm on dirty docs, running ops, and dependents while preserving drafts', async () => {
  const adapter = createMockVscodeAdapter({
    workspaceFolders: [{ name: 'ws-safety', uri: { fsPath: '/tmp/ws-safety', toString: () => 'file:///tmp/ws-safety' } }],
  })
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()

  const api = kernel.getPublicApi()
  const mgr = kernel.getManagerService()

  // A) Dirty document + active bus listener on unimap
  await api.activateModule('union.unimap', 'explicit')
  const doc = api.frontendServices.bus.openDocument({
    fsPath: '/tmp/ws-safety/diagram.um',
    ownerModuleId: 'union.unimap',
    content: '{"nodes":[]}',
  })
  api.frontendServices.bus.updateDocument(doc.docKey, { content: '{"nodes":["unsaved"]}', dirty: true })
  let listenerFired = 0
  api.frontendServices.bus.subscribeDocument('unimap', () => {
    listenerFired++
  })

  const needConfirm = await mgr.setModuleEnabled('unimap', false)
  assert.equal(needConfirm.ok, false)
  assert.equal(needConfirm.status, 'confirmation-required')
  assert.equal(needConfirm.code, 'CONFIRMATION_REQUIRED')
  assert.equal(needConfirm.disableImpact.dirtyDocuments.length, 1)
  assert.equal(kernel.isModuleEnabled('unimap'), true)

  // Cancel preserves enabled state and dirty document
  const cancelled = await mgr.setModuleEnabled('unimap', false, { cancel: true })
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(kernel.isModuleEnabled('unimap'), true)
  assert.equal(api.frontendServices.bus.getDocument(doc.docKey)?.dirty, true)

  // Confirm disable preserves draft in DraftRecoveryService and cleans listeners
  const confirmed = await mgr.setModuleEnabled('unimap', false, { confirm: true })
  assert.equal(confirmed.ok, true)
  assert.equal(confirmed.status, 'disabled')
  assert.equal(kernel.isModuleEnabled('unimap'), false)
  assert.equal(kernel.isModuleActive('unimap'), false)
  assert.equal(api.frontendServices.bus.getListenerCount('unimap'), 0)
  assert.ok(confirmed.preservedDraftsCount >= 1)
  const drafts = api.frontendServices.drafts.listRecoverableDrafts({ moduleId: 'union.unimap' })
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].payload.content, '{"nodes":["unsaved"]}')
  assert.equal(listenerFired, 0)

  // B) Running inflight operation on unichem
  await api.activateModule('union.unichem', 'explicit')
  const fenceToken = api.frontendServices.fence.issueToken({ moduleId: 'union.unichem' })
  const stopTracked = mgr.registerRunningOperation({
    operationId: 'op-1',
    moduleId: 'union.unichem',
    label: 'CIF geometry analysis',
  })

  const blockedOp = await mgr.setModuleEnabled('unichem', false)
  assert.equal(blockedOp.ok, false)
  assert.equal(blockedOp.code, 'CONFIRMATION_REQUIRED')
  assert.equal(blockedOp.disableImpact.inflightOperations, 2)
  assert.equal(fenceToken.signal.aborted, false)

  const confirmedOp = await mgr.setModuleEnabled('unichem', false, { confirm: true })
  stopTracked()
  assert.equal(confirmedOp.ok, true)
  assert.equal(fenceToken.signal.aborted, true)

  // C) Active dependents: cascade=false blocks without mutating workspaceState; cascade=true disables both
  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'sample.core',
      version: '1.0.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: {},
      capabilities: ['service.export'],
      resourceRoot: 'modules/unidata',
      activationTriggers: ['explicit'],
    },
    load: async () => ({
      setup(sApi) {
        sApi.provide({ ready: true })
      },
    }),
  })
  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'sample.consumer-mod',
      version: '1.0.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: { 'sample.core': '^1.0.0' },
      capabilities: ['view.render'],
      resourceRoot: 'modules/unidata',
      activationTriggers: ['explicit'],
    },
    load: async () => ({ setup() {} }),
  })
  await api.activateModule('sample.consumer-mod', 'explicit')

  const noCascade = await mgr.setModuleEnabled('sample.core', false, { confirm: true, cascade: false })
  assert.equal(noCascade.ok, false)
  assert.equal(noCascade.code, 'DEPENDENTS_CONFLICT')
  assert.equal(kernel.isModuleEnabled('sample.core'), true)

  const withCascade = await mgr.setModuleEnabled('sample.core', false, { confirm: true, cascade: true })
  assert.equal(withCascade.ok, true)
  assert.equal(kernel.isModuleEnabled('sample.core'), false)
  assert.equal(kernel.isModuleEnabled('sample.consumer-mod'), false)
  assert.equal(kernel.isModuleActive('sample.core'), false)
  assert.equal(kernel.isModuleActive('sample.consumer-mod'), false)

  await kernel.dispose()
})

test('5. failed module surfaces sanitized error in manager and recovers cleanly via retryModule', async () => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()

  let shouldFail = true
  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'sample.recoverable',
      version: '1.2.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: {},
      capabilities: ['command.register'],
      resourceRoot: 'modules/unichem',
      activationTriggers: ['command:sample.recoverable.ping'],
    },
    load: async () => ({
      setup(sApi) {
        if (shouldFail) {
          throw new Error('Crash with secret token=sk-canary9876543210abcd')
        }
        sApi.registerContribution('command', 'sample.recoverable.ping', () => 'recovered-pong')
      },
    }),
  })

  const failCmd = await adapter.executeCommand('sample.recoverable.ping')
  assert.equal(failCmd.ok, false)

  const snapFail = await adapter.executeCommand('union.manager.getStatus')
  const modFail = snapFail.modules.find((m) => m.moduleId === 'sample.recoverable')
  assert.equal(modFail.loadState, 'failed')
  assert.ok(modFail.lastError)
  assert.equal(modFail.lastError.message.includes('sk-canary9876543210abcd'), false)

  shouldFail = false
  const retryRes = await adapter.executeCommand('union.manager.retryModule', 'sample.recoverable')
  assert.equal(retryRes.ok, true)
  assert.equal(retryRes.status, 'retried')
  const modOk = retryRes.snapshot.modules.find((m) => m.moduleId === 'sample.recoverable')
  assert.equal(modOk.loadState, 'active')
  assert.equal(modOk.lastError, undefined)

  // Also verify Webview panel message roundtrip
  const panel = kernel.openManager()
  await panel.webview.emitMessage({ type: 'refresh' })
  assert.ok(panel.postedMessages.some((m) => m.type === 'state'))

  await kernel.dispose()
})

test('6. Playwright Chromium verifies ARIA listbox/switches, keyboard navigation, filters, safety dialog, and zero external requests', async () => {
  const adapter = createMockVscodeAdapter({
    workspaceFolders: [{ name: 'ws-browser', uri: { fsPath: '/tmp/ws-browser', toString: () => 'file:///tmp/ws-browser' } }],
  })
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()

  let failOnce = true
  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'ext.dyn-ui',
      version: '0.9.0',
      apiVersion: 1,
      boundary: 'dynamic',
      dependencies: {},
      capabilities: ['view.render'],
      resourceRoot: 'modules/unimap',
      activationTriggers: ['explicit'],
      sha256: 'b'.repeat(64),
    },
    load: async () => ({
      setup() {
        if (failOnce) throw new Error('Synthetic dynamic init failure')
      },
    }),
  })
  await kernel.activateModule('ext.dyn-ui').catch(() => {})
  failOnce = false

  // Open dirty doc on unimap to trigger pre-disable safety check inside Chromium
  const bus = kernel.getPublicApi().frontendServices.bus
  const doc = bus.openDocument({
    fsPath: '/tmp/ws-browser/board.um',
    ownerModuleId: 'union.unimap',
    content: '{}',
  })
  bus.updateDocument(doc.docKey, { content: '{"dirty":true}', dirty: true })

  const mgr = kernel.getManagerService()
  const initialSnapshot = mgr.getSnapshot()
  const html = renderManagerHtml(initialSnapshot)
  const htmlFile = path.join(compileDir, 'manager-test.html')
  fs.writeFileSync(htmlFile, html, 'utf8')

  const safetyImpact = mgr.inspectDisableImpact('unimap')
  const pyScript = `
import json, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

html_path = sys.argv[1]
safety_impact = json.loads(sys.argv[2])

page_errors = []
console_errors = []
external_requests = []

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={'width': 1100, 'height': 800})
    page.on('pageerror', lambda err: page_errors.append(str(err)))
    page.on('console', lambda msg: console_errors.append(msg.text) if msg.type == 'error' else None)
    page.on('request', lambda req: external_requests.append(req.url) if not req.url.startswith(('http://127.0.0.1', 'data:', 'about:', 'file:')) else None)

    page.set_content(Path(html_path).read_text(encoding='utf-8'))

    # 1. Verify ARIA roles & labels
    listbox = page.get_by_role('listbox', name='Union Subplugin Modules')
    assert listbox.is_visible()
    options = page.locator('[role="option"]')
    opt_count = options.count()
    assert opt_count == 19, f'Expected 19 options, got {opt_count}'

    switches = page.locator('[role="switch"]')
    assert switches.count() == 19
    assert switches.first.get_attribute('aria-checked') == 'true'

    # 2. Keyboard navigation: ArrowDown, End, Home, Enter
    listbox.focus()
    first_id = listbox.get_attribute('aria-activedescendant')
    page.keyboard.press('ArrowDown')
    second_id = listbox.get_attribute('aria-activedescendant')
    assert first_id != second_id, 'ArrowDown must advance aria-activedescendant'

    page.keyboard.press('ArrowUp')
    assert listbox.get_attribute('aria-activedescendant') == first_id, 'ArrowUp must return to first option'

    page.keyboard.press('End')
    last_id = listbox.get_attribute('aria-activedescendant')
    assert last_id == 'mod-opt-ext.dyn-ui', f'Expected End to select dynamic failed item, got {last_id}'

    page.keyboard.press('Home')
    assert listbox.get_attribute('aria-activedescendant') == first_id

    page.keyboard.press('Enter')
    assert 'Inspecting' in page.locator('#live-status').inner_text()

    # 3. Filter tabs: Standalone & Dynamic & Failed
    page.get_by_role('tab', name='Standalone').click()
    assert page.locator('[role="option"]').count() == 5
    page.get_by_role('tab', name='Dynamic').click()
    assert page.locator('[role="option"]').count() == 1
    page.get_by_role('tab', name='Failed').click()
    assert page.locator('[role="option"]').count() == 1
    assert 'Retry Load' in page.locator('#detail-pane').inner_text()
    page.get_by_role('tab', name='All').click()

    # 4. Space key toggles selected module -> simulate host safety check dialog -> Escape cancels
    page.evaluate("""() => {
      window.__capturedMsgs = [];
      window.__unionManagerBridge = { postMessage: (m) => window.__capturedMsgs.push(m) };
    }""")
    page.locator('#mod-opt-unimap').click()
    listbox.focus()
    page.keyboard.press('Space')
    sent = page.evaluate("() => window.__capturedMsgs")
    assert any(m.get('type') == 'toggleEnable' and m.get('moduleId') == 'unimap' and m.get('enabled') is False for m in sent)

    page.evaluate("""(impact) => {
      window.__unionManagerReceiveMessage({
        type: 'actionResult',
        result: {
          ok: false,
          action: 'disable',
          status: 'confirmation-required',
          code: 'CONFIRMATION_REQUIRED',
          message: 'Dirty document check triggered',
          disableImpact: impact
        }
      });
    }""", safety_impact)

    dlg = page.get_by_role('alertdialog')
    assert dlg.is_visible(), 'Safety alertdialog must open on dirty doc'
    page.keyboard.press('Escape')
    assert not dlg.is_visible(), 'Escape must close safety dialog'
    sent_after = page.evaluate("() => window.__capturedMsgs")
    assert any(m.get('type') == 'cancelDisable' and m.get('moduleId') == 'unimap' for m in sent_after)

    # 4b. Re-trigger Space -> Confirm Disable -> verify switch aria-checked='false' & fallback opener button
    listbox.focus()
    page.keyboard.press('Space')
    page.evaluate("""(impact) => {
      window.__unionManagerReceiveMessage({
        type: 'actionResult',
        result: {
          ok: true,
          action: 'disable',
          status: 'confirmation-required',
          code: 'CONFIRMATION_REQUIRED',
          message: 'Confirm disable',
          disableImpact: impact
        }
      });
    }""", safety_impact)
    page.get_by_role('button', name='Confirm disabling module').click()
    assert not dlg.is_visible()
    sent_confirm = page.evaluate("() => window.__capturedMsgs")
    assert any(m.get('type') == 'confirmDisable' and m.get('moduleId') == 'unimap' for m in sent_confirm)

    # Simulate host posting updated disabled snapshot back to Webview
    page.evaluate("""() => {
      const s = structuredClone(window.__unionManagerGetState());
      const mod = s.modules.find((m) => m.moduleId === 'unimap');
      mod.enabled = false;
      mod.loadState = 'disabled';
      mod.loaded = false;
      window.__unionManagerReceiveMessage({
        type: 'state',
        snapshot: s,
        notice: 'Disabled UniMap; customEditors remain until reload.'
      });
    }""")
    unimap_switch = page.locator('#mod-opt-unimap [role="switch"]')
    assert unimap_switch.get_attribute('aria-checked') == 'false'
    assert page.get_by_role('button', name='Open files with built-in default text editor').is_visible()

    # 4c. Search input filters list cleanly
    search_box = page.get_by_role('searchbox', name='Filter subplugins by name, capability, or status')
    search_box.fill('unichem')
    assert page.locator('[role="option"]').count() == 1
    search_box.fill('')
    assert page.locator('[role="option"]').count() == 19

    # 5. Verify static limitations fallback text is rendered
    assert 'vscode.openWith' in page.locator('#global-static-limitations').inner_text()

    assert not page_errors, f'page_errors: {page_errors}'
    assert not console_errors, f'console_errors: {console_errors}'
    assert not external_requests, f'external_requests: {external_requests}'
    print(json.dumps({'ok': True, 'optionCount': opt_count, 'lastId': last_id}))
    browser.close()
`

  const out = execFileSync('python3', ['-I', '-B', '-c', pyScript, htmlFile, JSON.stringify(safetyImpact)], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const parsed = JSON.parse(out.trim())
  assert.equal(parsed.ok, true)
  assert.equal(parsed.optionCount, 19)

  await kernel.dispose()
})

test.after(() => {
  fs.rmSync(compileDir, { recursive: true, force: true })
})
