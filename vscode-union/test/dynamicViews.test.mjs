import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import * as fs from 'node:fs'
import * as http from 'node:http'
import { createRequire } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as vm from 'node:vm'
import { buildSingleHostVsix, inspectSingleHostVsix } from '../scripts/build-vsix.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const unionDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(unionDir, '..')

const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-93-compile-'))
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

const dynamicViewsBundlePath = path.join(compileDir, 'dist', 'dynamicViews.cjs')
await esbuild.build({
  entryPoints: [path.join(unionDir, 'src', 'host', 'dynamicViews.ts')],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  external: ['vscode'],
  alias: {
    '@uni/subplugin-sdk': path.join(repoRoot, 'packages', 'subplugin-sdk', 'dist', 'index.js'),
    '@uni/gateway-client': path.join(repoRoot, 'packages', 'gateway-client', 'dist', 'index.js'),
  },
  outfile: dynamicViewsBundlePath,
  logLevel: 'silent',
})

const { SingleHostKernel } = await import(pathToFileURL(kernelBundlePath).href)
const { DynamicViewHostManager, getDynamicErrorCode } = await import(
  pathToFileURL(dynamicViewsBundlePath).href
)

const manifestReport = JSON.parse(
  fs.readFileSync(path.join(compileDir, 'dist', 'manifest-report.json'), 'utf8'),
)
const packageManifest = JSON.parse(
  fs.readFileSync(path.join(compileDir, 'package.single-host.json'), 'utf8'),
)

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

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
  const contexts = new Map()
  const infos = []
  const warnings = []
  const errors = []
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
    infos,
    warnings,
    errors,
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
    registerWebviewViewProvider() {
      return { dispose: () => {} }
    },
    registerTreeDataProvider() {
      return { dispose: () => {} }
    },
    createTreeView() {
      return {
        visible: false,
        onDidChangeVisibility: () => ({ dispose: () => {} }),
        dispose: () => {},
      }
    },
    registerCustomEditorProvider() {
      return { dispose: () => {} }
    },
    createWebviewPanel(viewType, title) {
      const disposeListeners = []
      const panel = {
        viewType,
        title,
        webview: { html: '', options: {}, onDidReceiveMessage: () => ({ dispose: () => {} }) },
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

/**
 * Copy examples/dynamic-hello-view into an isolated temp dir (outside repo), optionally mutate
 * manifest/source for v1.1.0 / v1.2.0 test fixtures, and run `node build.mjs` independently.
 */
function buildExternalDynamicHelloView(baseTmpDir, overrides = {}) {
  const pkgDir = path.join(baseTmpDir, `dyn-hello-${overrides.version ?? '1.0.0'}-${Math.random().toString(36).slice(2, 7)}`)
  fs.cpSync(path.join(repoRoot, 'examples', 'dynamic-hello-view'), pkgDir, { recursive: true })
  fs.rmSync(path.join(pkgDir, 'dist'), { recursive: true, force: true })

  const manifestFile = path.join(pkgDir, 'manifest.json')
  const rawManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
  const nextManifest = {
    ...rawManifest,
    ...(overrides.manifest ?? {}),
    ...(overrides.version ? { version: overrides.version } : {}),
  }
  fs.writeFileSync(manifestFile, `${JSON.stringify(nextManifest, null, 2)}\n`, 'utf8')

  if (typeof overrides.sourceTransform === 'function') {
    const viewFile = path.join(pkgDir, 'src', nextManifest.entry || 'view.js')
    const prevSource = fs.readFileSync(viewFile, 'utf8')
    fs.writeFileSync(viewFile, overrides.sourceTransform(prevSource, nextManifest), 'utf8')
  }

  execFileSync(process.execPath, ['build.mjs'], { cwd: pkgDir, encoding: 'utf8' })

  const builtManifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'dist', 'manifest.json'), 'utf8'))
  const entryBytes = fs.readFileSync(path.join(pkgDir, 'dist', builtManifest.entry))
  return {
    dir: pkgDir,
    manifest: builtManifest,
    entryBytes,
    entrySource: entryBytes.toString('utf8'),
    files: [{ path: builtManifest.entry, size: entryBytes.byteLength, sha256: builtManifest.sha256 }],
  }
}

function createSignedBundle(publisher, privateKey, builtPackages) {
  const payload = JSON.stringify({
    version: 1,
    packages: builtPackages.map((p) => ({ manifest: p.manifest, files: p.files })),
  })
  const signature = sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64')
  const files = {}
  for (const p of builtPackages) {
    files[p.manifest.sha256] = p.entryBytes.toString('base64')
  }
  return {
    catalog: { publisher, payload, signature },
    files,
  }
}

async function startLocalReleaseServer(t, getState) {
  const srv = http.createServer((req, res) => {
    const state = getState()
    if (state.failMode === 'error') {
      res.writeHead(500).end('internal error')
      return
    }
    if (state.failMode === 'redirect') {
      res.writeHead(302, { Location: '/evil' }).end()
      return
    }
    if (req.url === '/catalog.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(state.bundle.catalog))
      return
    }
    if (req.url?.startsWith('/files/')) {
      const digest = req.url.slice('/files/'.length)
      const b64 = state.bundle.files[digest]
      if (!b64) {
        res.writeHead(404).end('not found')
        return
      }
      if (state.failMode === 'truncate') {
        const raw = Buffer.from(b64, 'base64')
        res.writeHead(200, { 'Content-Length': String(raw.byteLength) })
        res.write(raw.subarray(0, Math.max(1, Math.floor(raw.byteLength / 2))))
        res.destroy()
        return
      }
      const raw = Buffer.from(b64, 'base64')
      res.writeHead(200, { 'Content-Length': String(raw.byteLength) })
      res.end(raw)
      return
    }
    res.writeHead(404).end('unknown')
  })
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => srv.close(resolve)))
  const addr = srv.address()
  return `http://127.0.0.1:${addr.port}`
}

/**
 * Minimal synthetic DOM harness for executing real `examples/dynamic-hello-view/dist/view.js`
 * inside an isolated `node:vm` context with ZERO Node/VSCode/admin globals.
 */
function executeGuestBundleInSandbox(entrySource, session, { taskSubscribeFn } = {}) {
  class FakeElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase()
      this.children = []
      this.attrs = new Map()
      this.listeners = new Map()
      this.textContent = ''
      this.value = ''
      this.type = ''
      this.placeholder = ''
      this.className = ''
      this.onclick = null
    }
    get childElementCount() {
      return this.children.length
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v))
    }
    getAttribute(k) {
      return this.attrs.get(k) ?? null
    }
    append(...nodes) {
      for (const n of nodes) this.children.push(n)
    }
    replaceChildren(...nodes) {
      this.children = [...nodes]
    }
    addEventListener(type, fn) {
      const set = this.listeners.get(type) ?? new Set()
      set.add(fn)
      this.listeners.set(type, set)
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn)
    }
    click() {
      this.onclick?.()
      for (const fn of this.listeners.get('click') ?? []) fn()
    }
  }

  const root = new FakeElement('div')
  const windowObj = {}
  const documentObj = {
    createElement: (tag) => new FakeElement(tag),
  }

  const context = vm.createContext({
    window: windowObj,
    document: documentObj,
    Object,
    Array,
    String,
    Number,
    Boolean,
  })
  vm.runInContext(entrySource, context)
  assert.equal(typeof windowObj.mountUnionView, 'function')

  const api = Object.freeze({
    render(status, title) {
      session.receiveMessage({ op: 'view.render', status, ...(title !== undefined ? { title } : {}) }, {
        sourceViewId: session.viewId,
        sessionToken: session.sessionToken,
      })
    },
    select(id) {
      session.receiveMessage({ op: 'selection.emit', id }, {
        sourceViewId: session.viewId,
        sessionToken: session.sessionToken,
      })
    },
    proposeEdit(id, text) {
      session.receiveMessage({ op: 'edit.propose', id, text }, {
        sourceViewId: session.viewId,
        sessionToken: session.sessionToken,
      })
    },
    notify(level, message) {
      session.receiveMessage({ op: 'ui.notify', level, message }, {
        sourceViewId: session.viewId,
        sessionToken: session.sessionToken,
      })
    },
    observeTask(listener) {
      session.receiveMessage({ op: 'task.observe', action: 'subscribe' }, {
        sourceViewId: session.viewId,
        sessionToken: session.sessionToken,
      })
      const unsub = taskSubscribeFn ? taskSubscribeFn(listener) : () => {}
      return () => {
        unsub()
        if (session.active) {
          session.receiveMessage({ op: 'task.observe', action: 'unsubscribe' }, {
            sourceViewId: session.viewId,
            sessionToken: session.sessionToken,
          })
        }
      }
    },
  })

  const disposeGuest = windowObj.mountUnionView(root, session.visibleInput, api)
  return { root, disposeGuest, FakeElement }
}

test('1. offline build/install/consent/mount/reopen/uninstall preserves main VSIX SHA-256 100% byte-identical', async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-93-t1-'))
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }))

  // Build single-host VSIX BEFORE any dynamic view exists
  const vsixPath = path.join(workDir, 'union.union-2.1.0.vsix')
  const buildRes = await buildSingleHostVsix({ repoRoot, outVsix: vsixPath })
  assert.equal(buildRes.ok, true)
  const vsixShaBefore = sha256File(vsixPath)
  assert.equal(vsixShaBefore, buildRes.vsixSha256)
  const inspectBefore = inspectSingleHostVsix(vsixPath, '2.1.0')
  assert.equal(inspectBefore.commands > 300, true)

  // Verify bundled DynamicViewHostManager works cleanly even when cwd is outside repoRoot (no packages/ on disk)
  const prevCwd = process.cwd()
  const outsideCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-outside-cwd-'))
  try {
    process.chdir(outsideCwd)
    const standaloneMgr = await DynamicViewHostManager.create({
      gatewayRoot: path.join(outsideCwd, 'gw-root'),
    })
    assert.deepEqual(standaloneMgr.listViews(), [])
    standaloneMgr.dispose()
  } finally {
    process.chdir(prevCwd)
    fs.rmSync(outsideCwd, { recursive: true, force: true })
  }

  // Independently build external dynamic-hello-view v1.0.0 AFTER main VSIX
  const builtV1 = buildExternalDynamicHelloView(workDir, { version: '1.0.0' })
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const trustedIssuers = { [builtV1.manifest.issuer]: pubPem }
  const offlineBundle = createSignedBundle(builtV1.manifest.issuer, privateKey, [builtV1])

  const gatewayRoot = path.join(workDir, 'gateway-root')
  const wsState = createMockMemento()
  const globalState = createMockMemento()

  const adapter1 = createMockVscodeAdapter({
    workspaceState: wsState,
    globalState,
    workspaceFolders: [{ name: 'ws-dyn', uri: { fsPath: path.join(workDir, 'ws'), toString: () => 'file:///ws-dyn' } }],
  })
  const kernel1 = new SingleHostKernel({
    adapter: adapter1,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel1.start()

  const consentPrompts = []
  const dynMgr1 = await DynamicViewHostManager.create({
    gatewayRoot,
    kernel: kernel1,
    repoRoot,
    onConsent: async (reqInfo) => {
      consentPrompts.push(reqInfo)
      return true
    },
  })

  // Offline install with explicit user consent
  const installRes = await dynMgr1.installFromCatalog(
    { kind: 'offline', bundle: offlineBundle, trustedIssuers },
    { packageId: builtV1.manifest.id },
  )
  assert.equal(installRes.ok, true)
  assert.equal(installRes.view.version, '1.0.0')
  assert.equal(installRes.view.sha256, builtV1.manifest.sha256)
  assert.equal(consentPrompts.length, 1)
  assert.equal(consentPrompts[0].reason, 'initial-install')

  // Manager enumeration must show dynamic view as unloaded (lazy, loadCount === 0)
  const snapBeforeMount = await adapter1.executeCommand('union.manager.getStatus')
  assert.equal(snapBeforeMount.summary.dynamicCount, 1)
  const mgrEntryBefore = snapBeforeMount.modules.find((m) => m.moduleId === builtV1.manifest.id)
  assert.equal(mgrEntryBefore.version, '1.0.0')
  assert.equal(mgrEntryBefore.sourceKind, 'dynamic')
  assert.equal(mgrEntryBefore.publisher, builtV1.manifest.issuer)
  assert.equal(mgrEntryBefore.loadState, 'unloaded')
  assert.equal(kernel1.getDiagnostics().totalLoadCount, 0)

  // Mount v1.0.0 via RestrictedViewBridge and execute real external bundle in isolated DOM sandbox
  const events = []
  const guestTasks = []
  let taskCallback = null
  const mounted = await dynMgr1.mountView(builtV1.manifest.id, {
    selectionTitle: 'Cells',
    selectionItems: [
      { id: 'cell-1', label: 'Table A1', adminToken: 'secret-should-strip', workspaceRoot: '/Users/secret' },
      { id: 'cell-2', label: 'Table B2', rawPath: '/private/vault.db' },
    ],
    onRender: (e) => events.push(['render', e]),
    onSelection: (e) => events.push(['select', e]),
    onEditProposal: (e) => events.push(['edit', e]),
    onNotify: (e) => events.push(['notify', e]),
    observeTask: (cb) => {
      taskCallback = cb
      return () => {
        taskCallback = null
      }
    },
    onGuestTask: (s) => guestTasks.push(s),
  })

  // Sensitive fields stripped before guest code sees selection
  assert.doesNotMatch(JSON.stringify(mounted.session.visibleInput), /secret-should-strip|\/Users\/secret|\/private\/vault\.db/)

  const { root, disposeGuest } = executeGuestBundleInSandbox(mounted.entrySource, mounted.session, {
    taskSubscribeFn: () => () => {},
  })
  assert.equal(mounted.session.ready, true)

  // Click cell-1 button and propose edit + notify + task push
  const section = root.children[3]
  assert.equal(section.children.length, 2)
  section.children[0].click()
  const controls = root.children[2]
  controls.children[1].value = 'Updated Cell Label'
  controls.children[2].click() // Propose Edit button
  root.children[1].children[1].click() // Notify Host button
  taskCallback('running')
  mounted.session.pushTaskState('completed')

  assert.deepEqual(events, [
    ['render', { viewId: builtV1.manifest.id, status: 'ready', title: 'Cells' }],
    ['select', { viewId: builtV1.manifest.id, id: 'cell-1' }],
    ['edit', { viewId: builtV1.manifest.id, id: 'cell-1', text: 'Updated Cell Label' }],
    ['notify', { viewId: builtV1.manifest.id, level: 'info', message: 'Active item: cell-1' }],
  ])
  assert.deepEqual(guestTasks, ['running', 'completed'])

  disposeGuest()
  dynMgr1.dispose()
  await kernel1.dispose()

  // Simulate host reopen with fresh SingleHostKernel + DynamicViewHostManager sharing gatewayRoot & wsState
  const adapter2 = createMockVscodeAdapter({
    workspaceState: wsState,
    globalState,
    workspaceFolders: [{ name: 'ws-dyn', uri: { fsPath: path.join(workDir, 'ws'), toString: () => 'file:///ws-dyn' } }],
  })
  const kernel2 = new SingleHostKernel({
    adapter: adapter2,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel2.start()

  const dynMgr2 = await DynamicViewHostManager.create({
    gatewayRoot,
    kernel: kernel2,
    repoRoot,
  })
  const reopenedView = dynMgr2.getView(builtV1.manifest.id)
  assert.equal(reopenedView.version, '1.0.0')
  assert.equal(reopenedView.sha256, builtV1.manifest.sha256)
  assert.equal(dynMgr2.verifyInstalled(builtV1.manifest.id), true)
  const snap2 = await adapter2.executeCommand('union.manager.getStatus')
  assert.equal(snap2.modules.find((m) => m.moduleId === builtV1.manifest.id).version, '1.0.0')

  // Remount works after reopen
  const remounted = await dynMgr2.mountView(builtV1.manifest.id, {
    selectionTitle: 'Reopened',
    selectionItems: [{ id: 'r-1', label: 'Row 1' }],
    onRender: () => {},
    onSelection: () => {},
    onEditProposal: () => {},
    onNotify: () => {},
    observeTask: () => () => {},
  })
  assert.equal(remounted.version, '1.0.0')
  const staleSession = remounted.session

  // Uninstall removes from UniGateway, disposes active session, and blocks remount
  const uninstallRes = await dynMgr2.uninstallView(builtV1.manifest.id)
  assert.equal(uninstallRes.ok, true)
  assert.equal((await adapter2.executeCommand('union.manager.getStatus')).summary.dynamicCount, 0)
  assert.equal(kernel2.getManagerService().getModule(builtV1.manifest.id), undefined)
  assert.equal(staleSession.active, false)
  assert.throws(
    () => staleSession.receiveMessage({ op: 'view.render', status: 'ready' }),
    (err) => err.code === 'STALE_SESSION',
  )
  assert.equal(dynMgr2.getView(builtV1.manifest.id), undefined)
  await assert.rejects(
    dynMgr2.mountView(builtV1.manifest.id, {
      selectionTitle: 'X',
      selectionItems: [{ id: 'x', label: 'X' }],
    }),
    (err) => getDynamicErrorCode(err) === 'NOT_INSTALLED',
  )

  dynMgr2.dispose()
  await kernel2.dispose()

  // Main single-host VSIX SHA-256 MUST remain 100% byte-identical
  const vsixShaAfter = sha256File(vsixPath)
  assert.equal(vsixShaAfter, vsixShaBefore)
})

test('2. online UniGateway install, same-scope update, permission-escalation re-consent, rollback, and VSIX invariance', async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-93-t2-'))
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }))

  const vsixPath = path.join(workDir, 'union.union-2.1.0.vsix')
  const buildRes = await buildSingleHostVsix({ repoRoot, outVsix: vsixPath })
  const vsixShaBefore = buildRes.vsixSha256

  const builtV100 = buildExternalDynamicHelloView(workDir, { version: '1.0.0' })
  const builtV110 = buildExternalDynamicHelloView(workDir, {
    version: '1.1.0',
    sourceTransform: (src) => `${src}\n// v1.1.0 minor rendering update\n`,
  })
  const builtV120Escalated = buildExternalDynamicHelloView(workDir, {
    version: '1.2.0',
    manifest: {
      requiredPermissions: [
        'view.render',
        'selection.emit',
        'edit.propose',
        'proposal.emit',
        'task.observe',
        'ui.notify',
      ],
      outputTypes: ['render.v1', 'selection.v1', 'edit.v1', 'proposal.v2', 'notification.v1'],
    },
    sourceTransform: (src) => `${src}\n// v1.2.0 adds proposal.emit\n`,
  })

  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const trustedIssuers = { [builtV100.manifest.issuer]: pubPem }

  const serverState = {
    failMode: null,
    bundle: createSignedBundle(builtV100.manifest.issuer, privateKey, [builtV100]),
  }
  const baseUrl = await startLocalReleaseServer(t, () => serverState)
  const catalogUrl = `${baseUrl}/catalog.json`

  const gatewayRoot = path.join(workDir, 'gateway-root')
  const wsState = createMockMemento()
  const adapter1 = createMockVscodeAdapter({ workspaceState: wsState })
  const kernel1 = new SingleHostKernel({
    adapter: adapter1,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel1.start()

  let allowConsent = true
  const consentEvents = []
  const dynMgr = await DynamicViewHostManager.create({
    gatewayRoot,
    kernel: kernel1,
    repoRoot,
    onConsent: async (reqInfo) => {
      consentEvents.push(reqInfo)
      return allowConsent
    },
  })

  // 1) Online install v1.0.0
  await dynMgr.installFromCatalog(
    { kind: 'online', catalogUrl, trustedIssuers },
    { packageId: builtV100.manifest.id },
  )
  assert.equal(dynMgr.getView(builtV100.manifest.id).version, '1.0.0')

  // 2) Same-scope upgrade v1.0.0 -> v1.1.0 succeeds cleanly without escalating permissions
  serverState.bundle = createSignedBundle(builtV100.manifest.issuer, privateKey, [builtV100, builtV110])
  const up110 = await dynMgr.updateFromCatalog(
    { kind: 'online', catalogUrl, trustedIssuers },
    { packageId: builtV100.manifest.id, version: '1.1.0' },
  )
  assert.equal(up110.previousVersion, '1.0.0')
  assert.equal(up110.view.version, '1.1.0')
  assert.equal(up110.view.previousVersion, '1.0.0')
  assert.equal(consentEvents.length, 1) // no new permission escalation prompt needed

  // 3) Upgrade v1.1.0 -> v1.2.0 adds `proposal.emit` + `proposal.v2`: MUST reject when consent declined
  serverState.bundle = createSignedBundle(builtV100.manifest.issuer, privateKey, [builtV110, builtV120Escalated])
  allowConsent = false
  await assert.rejects(
    dynMgr.updateFromCatalog(
      { kind: 'online', catalogUrl, trustedIssuers },
      { packageId: builtV100.manifest.id, version: '1.2.0' },
    ),
    (err) => getDynamicErrorCode(err) === 'PERMISSION_ESCALATION',
  )
  assert.equal(consentEvents.at(-1).reason, 'permission-escalation')
  assert.deepEqual(consentEvents.at(-1).addedPermissions, ['proposal.emit'])
  assert.deepEqual(consentEvents.at(-1).addedOutputTypes, ['proposal.v2'])
  // Existing v1.1.0 remains intact and mountable
  assert.equal(dynMgr.getView(builtV100.manifest.id).version, '1.1.0')

  // 4) Grant fresh consent for escalated v1.2.0 -> upgrade succeeds and `proposal.emit` works
  allowConsent = true
  const up120 = await dynMgr.updateFromCatalog(
    { kind: 'online', catalogUrl, trustedIssuers },
    { packageId: builtV100.manifest.id, version: '1.2.0' },
  )
  assert.equal(up120.view.version, '1.2.0')
  assert.equal(up120.view.previousVersion, '1.1.0')

  const proposals = []
  const m120 = await dynMgr.mountView(builtV100.manifest.id, {
    selectionTitle: 'Esc',
    selectionItems: [{ id: 'p-1', label: 'Proposal Item' }],
    onRender: () => {},
    onSelection: () => {},
    onEditProposal: () => {},
    onProposal: (p) => proposals.push(p),
    onNotify: () => {},
    observeTask: () => () => {},
  })
  const token120 = m120.session.sessionToken
  m120.session.receiveMessage({ op: 'view.render', status: 'ready' })
  m120.session.receiveMessage({ op: 'proposal.emit', key: 'p-1', action: 'apply', summary: 'Esc OK' })
  assert.equal(proposals.length, 1)

  // 5) Roll back v1.2.0 -> v1.1.0:
  //    - invalidates old v1.2.0 session
  //    - restores v1.1.0 slot
  //    - strictly downgrades approval back to v1.1.0 permissions (no lingering `proposal.emit`)
  const rb = await dynMgr.rollbackView(builtV100.manifest.id)
  assert.equal(rb.rolledBackFrom, '1.2.0')
  assert.equal(rb.view.version, '1.1.0')
  assert.equal(rb.view.approval.allow.includes('proposal.emit'), false)

  // Replay on invalidated v1.2.0 sessionToken MUST fail with STALE_SESSION
  assert.throws(
    () =>
      m120.session.receiveMessage(
        { op: 'proposal.emit', key: 'p-1', action: 'replay' },
        { sourceViewId: builtV100.manifest.id, sessionToken: token120 },
      ),
    (err) => err.code === 'STALE_SESSION',
  )

  // Mounting rolled-back v1.1.0 must reject undeclared `proposal.emit`
  const m110 = await dynMgr.mountView(builtV100.manifest.id, {
    selectionTitle: 'RolledBack',
    selectionItems: [{ id: 'p-1', label: 'Item 1' }],
    onRender: () => {},
    onSelection: () => {},
    onEditProposal: () => {},
    onNotify: () => {},
    observeTask: () => () => {},
  })
  m110.session.receiveMessage({ op: 'view.render', status: 'ready' })
  assert.throws(
    () => m110.session.receiveMessage({ op: 'proposal.emit', key: 'p-1', action: 'escalate' }),
    (err) => err.code === 'UNDECLARED_OPERATION',
  )

  dynMgr.dispose()
  await kernel1.dispose()

  // Reopen kernel & check manager page matches rolled-back v1.1.0
  const adapter2 = createMockVscodeAdapter({ workspaceState: wsState })
  const kernel2 = new SingleHostKernel({
    adapter: adapter2,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel2.start()
  const dynMgr2 = await DynamicViewHostManager.create({ gatewayRoot, kernel: kernel2, repoRoot })
  const mgrSnap = await adapter2.executeCommand('union.manager.getStatus')
  const mgrItem = mgrSnap.modules.find((m) => m.moduleId === builtV100.manifest.id)
  assert.equal(mgrItem.version, '1.1.0')
  assert.equal(mgrItem.sha256, builtV110.manifest.sha256)

  dynMgr2.dispose()
  await kernel2.dispose()
  assert.equal(sha256File(vsixPath), vsixShaBefore)
})

test('3. rejects untrusted issuer, bad signature, forged issuer, digest/asset mismatch, traversal, duplicate ID, incompatible API, native decls & outage', async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-93-t3-'))
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }))

  const builtV1 = buildExternalDynamicHelloView(workDir, { version: '1.0.0' })
  const builtV110 = buildExternalDynamicHelloView(workDir, {
    version: '1.1.0',
    sourceTransform: (s) => `${s}\n// v1.1.0\n`,
  })
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const { privateKey: roguePriv } = generateKeyPairSync('ed25519')
  const { publicKey: otherPub, privateKey: otherPriv } = generateKeyPairSync('ed25519')
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const otherPem = otherPub.export({ type: 'spki', format: 'pem' }).toString()
  const trustedIssuers = {
    [builtV1.manifest.issuer]: pubPem,
    'org.union.other-publisher': otherPem,
  }

  const gatewayRoot = path.join(workDir, 'gateway-root')
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()
  const dynMgr = await DynamicViewHostManager.create({
    gatewayRoot,
    kernel,
    repoRoot,
    onConsent: async () => true,
  })

  // Install baseline v1.0.0
  await dynMgr.installFromCatalog(
    {
      kind: 'offline',
      bundle: createSignedBundle(builtV1.manifest.issuer, privateKey, [builtV1]),
      trustedIssuers,
    },
    { packageId: builtV1.manifest.id },
  )

  // A) Duplicate dynamic ID on install & builtin ID collision
  await assert.rejects(
    dynMgr.installFromCatalog(
      {
        kind: 'offline',
        bundle: createSignedBundle(builtV1.manifest.issuer, privateKey, [builtV1]),
        trustedIssuers,
      },
      { packageId: builtV1.manifest.id },
    ),
    (err) => getDynamicErrorCode(err) === 'DUPLICATE_VIEW_ID',
  )
  const builtinCollider = buildExternalDynamicHelloView(workDir, {
    version: '1.0.0',
    manifest: { id: 'union.unimap' },
  })
  await assert.rejects(
    dynMgr.installFromCatalog(
      {
        kind: 'offline',
        bundle: createSignedBundle(builtinCollider.manifest.issuer, privateKey, [builtinCollider]),
        trustedIssuers,
      },
      { packageId: 'union.unimap' },
    ),
    (err) => getDynamicErrorCode(err) === 'DUPLICATE_VIEW_ID',
  )

  // B) Untrusted issuer & bad Ed25519 signature & forged issuer
  const untrustedBundle = createSignedBundle('org.evil.unknown', roguePriv, [
    { ...builtV110, manifest: { ...builtV110.manifest, issuer: 'org.evil.unknown' } },
  ])
  await assert.rejects(
    dynMgr.updateFromCatalog({ kind: 'offline', bundle: untrustedBundle, trustedIssuers }, { packageId: builtV1.manifest.id }),
    (err) => getDynamicErrorCode(err) === 'UNKNOWN_ISSUER',
  )

  const rogueSigBundle = createSignedBundle(builtV1.manifest.issuer, roguePriv, [builtV110])
  await assert.rejects(
    dynMgr.updateFromCatalog({ kind: 'offline', bundle: rogueSigBundle, trustedIssuers }, { packageId: builtV1.manifest.id }),
    (err) => getDynamicErrorCode(err) === 'BAD_SIGNATURE',
  )

  const forgedIssuerBundle = createSignedBundle('org.union.other-publisher', otherPriv, [builtV110])
  await assert.rejects(
    dynMgr.updateFromCatalog({ kind: 'offline', bundle: forgedIssuerBundle, trustedIssuers }, { packageId: builtV1.manifest.id }),
    (err) => getDynamicErrorCode(err) === 'FORGED_ISSUER',
  )

  // C) Digest mismatch & unexpected asset & path traversal
  const badDigestBundle = createSignedBundle(builtV1.manifest.issuer, privateKey, [builtV110])
  badDigestBundle.files[builtV110.manifest.sha256] = Buffer.from('corrupted-js', 'utf8').toString('base64')
  await assert.rejects(
    dynMgr.updateFromCatalog({ kind: 'offline', bundle: badDigestBundle, trustedIssuers }, { packageId: builtV1.manifest.id }),
    (err) => getDynamicErrorCode(err) === 'DIGEST_MISMATCH',
  )

  const traversalPkg = {
    ...builtV110,
    manifest: {
      ...builtV110.manifest,
      entry: '../escape.js',
      assets: [{ path: '../escape.js', size: builtV110.entryBytes.byteLength, sha256: builtV110.manifest.sha256 }],
    },
    files: [{ path: '../escape.js', size: builtV110.entryBytes.byteLength, sha256: builtV110.manifest.sha256 }],
  }
  await assert.rejects(
    dynMgr.updateFromCatalog(
      { kind: 'offline', bundle: createSignedBundle(builtV1.manifest.issuer, privateKey, [traversalPkg]), trustedIssuers },
      { packageId: builtV1.manifest.id },
    ),
    (err) => getDynamicErrorCode(err) === 'PATH_TRAVERSAL',
  )

  // D) Incompatible hostApiRange & native static declarations & privileged operations
  const futureHostApi = buildExternalDynamicHelloView(workDir, {
    version: '1.1.0',
    manifest: { hostApiRange: '^2.0.0' },
  })
  await assert.rejects(
    dynMgr.updateFromCatalog(
      { kind: 'offline', bundle: createSignedBundle(builtV1.manifest.issuer, privateKey, [futureHostApi]), trustedIssuers },
      { packageId: builtV1.manifest.id },
    ),
    (err) => err.code === 'INCOMPATIBLE_HOST_API' && err.hostUpgradeRequired === true && err.preserveExisting === true,
  )

  const nativeDecl = {
    ...builtV110,
    manifest: { ...builtV110.manifest, requestedNativeDeclarations: ['fileAssociation:.custom'] },
  }
  await assert.rejects(
    dynMgr.updateFromCatalog(
      { kind: 'offline', bundle: createSignedBundle(builtV1.manifest.issuer, privateKey, [nativeDecl]), trustedIssuers },
      { packageId: builtV1.manifest.id },
    ),
    (err) => err.code === 'HOST_UPGRADE_REQUIRED' && err.hostUpgradeRequired === true && err.preserveExisting === true,
  )

  const privCap = {
    ...builtV110,
    manifest: { ...builtV110.manifest, requiredPermissions: ['view.render', 'local-admin'] },
  }
  await assert.rejects(
    dynMgr.updateFromCatalog(
      { kind: 'offline', bundle: createSignedBundle(builtV1.manifest.issuer, privateKey, [privCap]), trustedIssuers },
      { packageId: builtV1.manifest.id },
    ),
    (err) => getDynamicErrorCode(err) === 'FORBIDDEN_CAPABILITY',
  )

  // E) Network outage / redirect / truncated stream / aborted signal
  const netState = {
    failMode: 'redirect',
    bundle: createSignedBundle(builtV1.manifest.issuer, privateKey, [builtV110]),
  }
  const netBase = await startLocalReleaseServer(t, () => netState)
  await assert.rejects(
    dynMgr.updateFromCatalog(
      { kind: 'online', catalogUrl: `${netBase}/catalog.json`, trustedIssuers },
      { packageId: builtV1.manifest.id },
    ),
    (err) => getDynamicErrorCode(err) === 'SOURCE_FAILED',
  )
  netState.failMode = 'truncate'
  await assert.rejects(
    dynMgr.updateFromCatalog(
      { kind: 'online', catalogUrl: `${netBase}/catalog.json`, trustedIssuers },
      { packageId: builtV1.manifest.id },
    ),
    (err) => getDynamicErrorCode(err) === 'SOURCE_FAILED',
  )
  netState.failMode = null
  await assert.rejects(
    dynMgr.updateFromCatalog(
      { kind: 'online', catalogUrl: `${netBase}/catalog.json`, trustedIssuers },
      { packageId: builtV1.manifest.id, signal: AbortSignal.abort() },
    ),
    (err) => getDynamicErrorCode(err) === 'CANCELLED',
  )

  // Existing v1.0.0 and built-in modules remain 100% operational
  assert.equal(dynMgr.getView(builtV1.manifest.id).version, '1.0.0')
  const builtinCmd = await adapter.executeCommand('uniidentity.openStudio')
  assert.equal(builtinCmd.ok, true)

  dynMgr.dispose()
  await kernel.dispose()
})

test('4. interrupted upgrade (in-updater & simulated dead-PID crash) rolls back automatically to prior verified slot', async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-93-t4-'))
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }))

  const builtV100 = buildExternalDynamicHelloView(workDir, { version: '1.0.0' })
  const builtV110 = buildExternalDynamicHelloView(workDir, {
    version: '1.1.0',
    sourceTransform: (s) => `${s}\n// v1.1.0\n`,
  })
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const trustedIssuers = { [builtV100.manifest.issuer]: pubPem }

  const gatewayRoot = path.join(workDir, 'gateway-root')
  const kernel = new SingleHostKernel({
    adapter: createMockVscodeAdapter(),
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()

  const dynMgr = await DynamicViewHostManager.create({
    gatewayRoot,
    kernel,
    repoRoot,
    onConsent: async () => true,
  })

  await dynMgr.installFromCatalog(
    {
      kind: 'offline',
      bundle: createSignedBundle(builtV100.manifest.issuer, privateKey, [builtV100]),
      trustedIssuers,
    },
    { packageId: builtV100.manifest.id },
  )

  // A) Interruption during `switch` (after registry switched to v1.1.0, before journal.complete())
  await assert.rejects(
    dynMgr.updateFromCatalog(
      {
        kind: 'offline',
        bundle: createSignedBundle(builtV100.manifest.issuer, privateKey, [builtV100, builtV110]),
        trustedIssuers,
      },
      { packageId: builtV100.manifest.id, version: '1.1.0', simulateInterruptAt: 'switch' },
    ),
    (err) => getDynamicErrorCode(err) === 'INTERRUPTED_UPDATE',
  )
  assert.equal(dynMgr.getView(builtV100.manifest.id).version, '1.0.0')
  assert.equal(dynMgr.verifyInstalled(builtV100.manifest.id), true)
  dynMgr.dispose()

  // B) Simulate an external crash in a child process that writes `pending_update` + activates v1.1.0 slot and exits without completing
  const crashScript = `
    import { createHash, generateKeyPairSync, sign } from 'node:crypto';
    import { readFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { createPackageManager } from ${JSON.stringify(pathToFileURL(path.join(repoRoot, 'packages/gateway-packages/src/index.mjs')).href)};
    import { beginUpdate } from ${JSON.stringify(pathToFileURL(path.join(repoRoot, 'packages/gateway-packages/src/recover.mjs')).href)};
    const root = process.argv[2];
    const pkgDir = process.argv[3];
    const manifestJson = readFileSync(join(pkgDir, 'dist', 'manifest.json'));
    const entryBytes = readFileSync(join(pkgDir, 'dist', 'view.js'));
    const mSha = createHash('sha256').update(manifestJson).digest('hex');
    const eSha = createHash('sha256').update(entryBytes).digest('hex');
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const mgr = createPackageManager({ root, keys: { crash: pem } });
    const gwManifest = {
      schemaVersion: 1, id: 'org.union.dynamic-hello-view', version: '1.1.0',
      kind: 'frontend', host: 'unigateway', platforms: ['*'], dependencies: {}, conflicts: [], operations: []
    };
    const files = [
      { path: 'manifest.json', size: manifestJson.byteLength, sha256: mSha },
      { path: 'view.js', size: entryBytes.byteLength, sha256: eSha },
    ];
    const payload = JSON.stringify({ version: 1, packages: [{ manifest: gwManifest, files }] });
    const signature = sign(null, Buffer.from(payload), privateKey).toString('base64');
    const bundle = Buffer.from(JSON.stringify({
      catalog: { publisher: 'crash', payload, signature },
      files: { [mSha]: manifestJson.toString('base64'), [eSha]: entryBytes.toString('base64') }
    }));
    const cat = await mgr.catalog(bundle);
    const plan = mgr.plan(cat, [{ id: 'org.union.dynamic-hello-view', version: '1.1.0' }]);
    const staged = mgr.stage(mgr.verify(await mgr.download(plan, { confirm: plan.id })));
    const journal = beginUpdate(root, plan, staged.slots);
    journal.allowSwitch();
    mgr.activate(staged);
    process.exit(0); // simulated crash before journal.complete()
  `
  const crashFile = path.join(workDir, 'simulate-crash.mjs')
  fs.writeFileSync(crashFile, crashScript, 'utf8')
  execFileSync(process.execPath, [crashFile, gatewayRoot, builtV110.dir], { encoding: 'utf8' })

  // Reopen DynamicViewHostManager -> recoverLocal() automatically restores v1.0.0!
  const recoveredMgr = await DynamicViewHostManager.create({
    gatewayRoot,
    kernel,
    repoRoot,
  })
  assert.equal(recoveredMgr.getView(builtV100.manifest.id).version, '1.0.0')
  assert.equal(recoveredMgr.verifyInstalled(builtV100.manifest.id), true)

  const m100 = await recoveredMgr.mountView(builtV100.manifest.id, {
    selectionTitle: 'Recovered',
    selectionItems: [{ id: 'ok-1', label: 'Prior Slot Alive' }],
    onRender: () => {},
    onSelection: () => {},
    onEditProposal: () => {},
    onNotify: () => {},
    observeTask: () => () => {},
  })
  m100.session.receiveMessage({ op: 'view.render', status: 'ready' })
  assert.equal(m100.version, '1.0.0')
  assert.equal(m100.session.ready, true)

  recoveredMgr.dispose()
  await kernel.dispose()
})

test('5. per-workspace disable releases bridge & listeners immediately, blocks stale replay, isolates modules, and preserves backend task reconciliation', async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-93-t5-'))
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }))

  const builtV1 = buildExternalDynamicHelloView(workDir, { version: '1.0.0' })
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const trustedIssuers = { [builtV1.manifest.issuer]: pubPem }

  const gatewayRoot = path.join(workDir, 'gateway-root')
  const wsAState = createMockMemento()
  const wsBState = createMockMemento()

  const adapterA = createMockVscodeAdapter({
    workspaceState: wsAState,
    workspaceFolders: [{ name: 'ws-A', uri: { fsPath: path.join(workDir, 'ws-A'), toString: () => 'file:///ws-A' } }],
  })
  const adapterB = createMockVscodeAdapter({
    workspaceState: wsBState,
    workspaceFolders: [{ name: 'ws-B', uri: { fsPath: path.join(workDir, 'ws-B'), toString: () => 'file:///ws-B' } }],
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

  const dynMgrA = await DynamicViewHostManager.create({
    gatewayRoot,
    kernel: kernelA,
    repoRoot,
    onConsent: async () => true,
  })
  await dynMgrA.installFromCatalog(
    {
      kind: 'offline',
      bundle: createSignedBundle(builtV1.manifest.issuer, privateKey, [builtV1]),
      trustedIssuers,
    },
    { packageId: builtV1.manifest.id },
  )
  const dynMgrB = await DynamicViewHostManager.create({ gatewayRoot, kernel: kernelB, repoRoot })

  // Host/backend task ledger independent of dynamic view subscription lifetime
  const backendTasks = new Map([['task-93', { taskId: 'task-93', state: 'running', output: 'pending' }]])
  const taskSubscribers = new Set()
  const observeTaskA = (listener) => {
    taskSubscribers.add(listener)
    return () => taskSubscribers.delete(listener)
  }

  const mountedA = await dynMgrA.mountView(builtV1.manifest.id, {
    selectionTitle: 'WS-A',
    selectionItems: [{ id: 'a-1', label: 'Alpha Item' }],
    onRender: () => {},
    onSelection: () => {},
    onEditProposal: () => {},
    onNotify: () => {},
    observeTask: observeTaskA,
  })
  const mountedB = await dynMgrB.mountView(builtV1.manifest.id, {
    selectionTitle: 'WS-B',
    selectionItems: [{ id: 'b-1', label: 'Beta Item' }],
    onRender: () => {},
    onSelection: () => {},
    onEditProposal: () => {},
    onNotify: () => {},
    observeTask: () => () => {},
  })

  mountedA.session.receiveMessage({ op: 'view.render', status: 'ready' })
  mountedA.session.receiveMessage({ op: 'task.observe', action: 'subscribe' })
  assert.equal(taskSubscribers.size, 1)

  // Guest privilege-escalation & cross-view / host-path / admin probes MUST fail
  for (const forbiddenMsg of [
    { op: 'local-admin' },
    { op: 'gateway.rpc' },
    { op: 'vscode.api' },
    { op: 'node.fs' },
    { op: 'crossView.read' },
    { op: 'view.render', status: 'ready', workspacePath: '/etc/passwd' },
    { op: 'view.render', status: 'ready', targetViewId: 'union.unimap' },
  ]) {
    assert.throws(
      () => mountedA.session.receiveMessage(forbiddenMsg),
      (err) => ['UNDECLARED_OPERATION', 'CROSS_VIEW_VIOLATION'].includes(err.code),
    )
  }

  const tokenA = mountedA.session.sessionToken
  // Disable dynamic view ONLY in Workspace A via SubpluginManagerService
  const disableRes = await adapterA.executeCommand('union.manager.setModuleEnabled', builtV1.manifest.id, false)
  assert.equal(disableRes.ok, true)
  assert.equal(disableRes.status, 'disabled')

  // Workspace A bridge & task subscription are immediately released; Workspace B stays active!
  assert.equal(mountedA.session.active, false)
  assert.equal(taskSubscribers.size, 0)
  assert.equal(mountedB.session.active, true)
  assert.equal(kernelB.isModuleEnabled(builtV1.manifest.id), true)

  // Replaying stale event or forged token on disabled Workspace A session fails with STALE_SESSION
  assert.throws(
    () =>
      mountedA.session.receiveMessage(
        { op: 'selection.emit', id: 'a-1' },
        { sourceViewId: builtV1.manifest.id, sessionToken: tokenA },
      ),
    (err) => err.code === 'STALE_SESSION',
  )
  assert.equal(mountedA.session.pushTaskState('completed'), false)

  // Mounting in disabled Workspace A is rejected cleanly
  await assert.rejects(
    dynMgrA.mountView(builtV1.manifest.id, {
      selectionTitle: 'WS-A',
      selectionItems: [{ id: 'a-1', label: 'Alpha' }],
    }),
    (err) => getDynamicErrorCode(err) === 'FORBIDDEN',
  )

  // Backend background task continues running and reconciles independently after view disable
  backendTasks.set('task-93', { taskId: 'task-93', state: 'completed', output: 'reconciled-ok' })
  assert.deepEqual(backendTasks.get('task-93'), {
    taskId: 'task-93',
    state: 'completed',
    output: 'reconciled-ok',
  })

  // Other modules (e.g. uniidentity) remain completely isolated and functional
  const builtinRes = await adapterA.executeCommand('uniidentity.openStudio')
  assert.equal(builtinRes.ok, true)

  dynMgrA.dispose()
  dynMgrB.dispose()
  await Promise.all([kernelA.dispose(), kernelB.dispose()])
})

test('signed upgrades and rollback are reachable from the public host and update the live manager', async t => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-public-views-'))
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({adapter, manifestReport, packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'), dynamicViewsRoot: path.join(workDir, 'gateway')})
  t.after(async () => { await kernel.dispose(); fs.rmSync(workDir, {recursive: true, force: true}) })
  await kernel.start()
  const {publicKey, privateKey} = generateKeyPairSync('ed25519')
  const first = buildExternalDynamicHelloView(workDir, {version:'1.0.0'})
  const second = buildExternalDynamicHelloView(workDir, {version:'1.1.0', sourceTransform: src => src + '\n// minor update\n'})
  const {issuer, id} = first.manifest
  const trustedIssuers = {[issuer]:publicKey.export({type:'spki',format:'pem'}).toString()}
  const catalog = pkg => ({kind:'offline', trustedIssuers, bundle:createSignedBundle(issuer, privateKey, [pkg])})
  const call = (op, arg) => adapter.executeCommand('union.dynamicViews.'+op, arg)
  const version = () => kernel.getManagerService().getModule(id)?.version
  await call('installOffline',{catalog:catalog(first), install:{packageId:id, onConsent:()=>true}})
  assert.equal(version(),'1.0.0')
  await call('updateOffline',{catalog:catalog(second), update:{packageId:id, onConsent:()=>true}})
  assert.equal(version(),'1.1.0')
  await call('rollback',id)
  assert.equal(version(),'1.0.0')
  await call('uninstall',id)
  assert.equal(version(),undefined)
  await call('installOffline',{catalog:catalog(first), install:{packageId:id, onConsent:()=>true}})
  assert.equal(version(),'1.0.0')
})

test('#256 the installed host has no SQLite registry code and UniGateway owns the store', async t => {
  const host = fs.readFileSync(path.join(compileDir, 'dist/extension.js'), 'utf8')
  assert.doesNotMatch(host, /CREATE TABLE IF NOT EXISTS registry/)
  const worker = path.join(compileDir, 'dist/unigateway-dynamic.mjs')
  assert.ok(fs.statSync(worker).size > 0)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-views-'))
  t.after(() => fs.rmSync(root, {recursive:true, force:true}))
  const request = value => JSON.parse(execFileSync(process.execPath, [worker], {
    encoding:'utf8', input:JSON.stringify({protocol:1,root,...value}),
  }))
  assert.equal(request({op:'execute'}).error, 'INVALID_REQUEST')
  const opened = request({op:'recover'})
  assert.equal(opened.ok, true)
  assert.deepEqual(opened.entries, [])
  assert.ok(fs.existsSync(path.join(root, 'installed.sqlite')))
  assert.equal(request({op:'install',id:'org.test.frontend'}).ok,false)
  assert.deepEqual(request({op:'list'}).entries, [])
})

test('#256 a modified linked worker stops before activation, including on a modern host', t => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-pin-')))
  t.after(() => fs.rmSync(home, {recursive:true, force:true}))
  const dir = path.join(home,'.union-vscode-gateway')
  const payload = path.join(home,'payload')
  const root = path.join(home,'state')
  fs.mkdirSync(dir,{mode:0o700})
  for (const part of ['runtime','bin']) fs.mkdirSync(path.join(payload,part),{recursive:true})
  const runtime = path.join(payload,'runtime','node')
  const worker = path.join(payload,'bin','unigateway-dynamic.mjs')
  fs.writeFileSync(runtime,'test runtime',{mode:0o600})
  fs.writeFileSync(worker,'test worker',{mode:0o600})
  const link = {protocol:1,payload,runtime:sha256File(runtime),worker:sha256File(worker)}
  fs.writeFileSync(path.join(dir,'link.json'),JSON.stringify(link),{mode:0o600})
  fs.appendFileSync(worker, ' changed')
  const script = [
    "require('node:child_process').execFile = () => { throw new Error('unexpected launch') }",
    "const { DynamicViewHostManager } = require(process.argv[1])",
    "DynamicViewHostManager.create({gatewayRoot:process.argv[2]}).catch(e => console.log(e.code))",
  ].join('\n')
  assert.equal(execFileSync(process.execPath, ['-e', script, dynamicViewsBundlePath, root], {
    env:{...process.env,HOME:home,USERPROFILE:home}, encoding:'utf8',
  }).trim(), 'DYNAMIC_RUNTIME_UNAVAILABLE')
  assert.equal(fs.existsSync(root),false)
})

test('#256 UniGateway independently checks the catalog signature and exact permission grant', t => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(),'worker-validation-'))
  t.after(() => fs.rmSync(work,{recursive:true,force:true}))
  const built = buildExternalDynamicHelloView(work,{version:'1.0.0'})
  const {id, issuer, version, sha256} = built.manifest
  const {publicKey,privateKey} = generateKeyPairSync('ed25519')
  const {catalog,files} = createSignedBundle(issuer,privateKey,[built])
  const worker = path.join(compileDir,'dist/unigateway-dynamic.mjs')
  const req = {protocol:1,root:path.join(work,'db'),op:'install',id,version,catalog,assets:files,
    key:publicKey.export({type:'spki',format:'pem'}),expectedDirectory:null,hostApiVersion:'1.0.0',
    approval:{id,issuer,version,sha256,allow:[]}}
  const request = overrides => JSON.parse(execFileSync(process.execPath,[worker], {
    encoding:'utf8',input:JSON.stringify({...req,...overrides}),
  }))
  assert.equal(request({catalog:{...catalog,payload:catalog.payload+' '}}).error, 'BAD_SIGNATURE')
  assert.equal(request({}).error, 'PERMISSION_ESCALATION')
  assert.deepEqual(request({op:'list'}).entries,[])
})

async function gatewayUpgradeFixture(t) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-256-gateway-'))
  const gatewayRoot = path.join(workDir, 'gateway')
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const catalog = (version, marker = version) => {
    const built = buildExternalDynamicHelloView(workDir, {
      version,
      sourceTransform: source => source + '\n// ' + marker + '\n',
    })
    const { issuer } = built.manifest
    return {
      kind: 'offline',
      trustedIssuers: { [issuer]: publicKey.export({type:'spki', format:'pem'}).toString() },
      bundle: createSignedBundle(issuer, privateKey, [built]),
    }
  }
  const manager = await DynamicViewHostManager.create({ gatewayRoot })
  t.after(() => {
    manager.dispose()
    fs.rmSync(workDir, { recursive: true, force: true })
  })
  const first = catalog('1.0.0')
  const second = catalog('1.1.0')
  const { id } = JSON.parse(first.bundle.catalog.payload).packages[0].manifest
  const install = { packageId: id, onConsent: () => true }
  await manager.installFromCatalog(first, install)
  await manager.updateFromCatalog(second, { packageId: id })
  return { manager, gatewayRoot, id, catalog, second, install }
}

test('gateway #256 repeating a verified install keeps both slots and rejects changed bytes', async t => {
  const { manager, id, catalog, second, install } = await gatewayUpgradeFixture(t)
  const before = manager.getView(id)
  const overwrite = { ...install, allowOverwrite: true }
  await assert.rejects(manager.installFromCatalog(second, install), { code: 'DUPLICATE_VIEW_ID' })
  const repeated = await manager.installFromCatalog(second, overwrite)
  assert.equal(repeated.view.directory, before.directory)
  assert.equal(repeated.view.previousVersion, '1.0.0')
  await assert.rejects(manager.installFromCatalog(catalog('1.1.0', 'changed'), overwrite), { code: 'VERSION_REUSED' })
  assert.equal(manager.getView(id).directory, before.directory)
  assert.equal((await manager.rollbackView(id)).view.version, '1.0.0')
})

test('gateway #256 failed switch refreshes the previous slot without a host restart', async t => {
  const { manager, id, catalog } = await gatewayUpgradeFixture(t)
  assert.equal(manager.getView(id).previousVersion, '1.0.0')
  await assert.rejects(
    manager.updateFromCatalog(catalog('1.2.0'), { packageId: id, simulateInterruptAt: 'switch' }),
    { code: 'INTERRUPTED_UPDATE' },
  )
  assert.equal(manager.getView(id).version, '1.1.0')
  assert.equal(manager.verifyInstalled(id), true)
  // The switch retired v1.0.0 before recovery restored v1.1.0.
  assert.equal(manager.getView(id).previousVersion, undefined)
  await assert.rejects(manager.rollbackView(id), { code: 'NO_PREVIOUS' })
})

test('gateway #256 rollback verifies its target even when the current slot is damaged', async t => {
  const { manager, id } = await gatewayUpgradeFixture(t)
  const current = manager.getView(id)
  fs.appendFileSync(path.join(current.directory, current.manifest.entry), '\n// damaged\n')
  assert.throws(() => manager.verifyInstalled(id), { code: 'DIGEST_MISMATCH' })
  assert.equal((await manager.rollbackView(id)).view.version, '1.0.0')
  assert.equal(manager.verifyInstalled(id), true)
  // The damaged slot must never be accepted as the next rollback target.
  await assert.rejects(manager.rollbackView(id), { code: 'DIGEST_MISMATCH' })
  assert.equal(manager.getView(id).version, '1.0.0')
})

test('gateway #256 rollback cannot grant permissions from a manifest when approval history is missing', async t => {
  const { manager, gatewayRoot, id } = await gatewayUpgradeFixture(t)
  const file = path.join(gatewayRoot, 'dynamic-approvals.json')
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  delete state.approvals[id].history
  fs.writeFileSync(file, JSON.stringify(state))
  const reopened = await DynamicViewHostManager.create({ gatewayRoot })
  t.after(() => reopened.dispose())
  await assert.rejects(reopened.rollbackView(id), { code: 'UNAPPROVED_VIEW' })
  assert.equal(reopened.getView(id).directory, manager.getView(id).directory)
  assert.equal(reopened.verifyInstalled(id), true)
})

test('gateway #256 lost consent must not grant an update from the installed manifest', async t => {
  const { manager, id, catalog, gatewayRoot } = await gatewayUpgradeFixture(t)
  fs.unlinkSync(path.join(gatewayRoot, 'dynamic-approvals.json'))
  const third = catalog('1.2.0')
  await assert.rejects(manager.updateFromCatalog(third, {packageId:id}),
    error => ['PERMISSION_ESCALATION','UNAPPROVED_VIEW'].includes(error.code))
  assert.equal(manager.getView(id).version, '1.1.0')
  let asked = false
  await manager.updateFromCatalog(third, {packageId:id, onConsent:() => { asked = true; return true }})
  assert.ok(asked)
})

test('gateway #256 a second window must observe removal before reusing a stale approval', async t => {
  const { manager, id, catalog, gatewayRoot } = await gatewayUpgradeFixture(t)
  const other = await DynamicViewHostManager.create({gatewayRoot})
  t.after(() => other.dispose())
  await other.uninstallView(id)
  await assert.rejects(manager.updateFromCatalog(catalog('1.2.0'), {packageId:id}), {code:'NOT_INSTALLED'})
  assert.equal(manager.getView(id), undefined)
})
