import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as http from 'node:http'
import { createRequire } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSingleHostVsix } from '../scripts/build-vsix.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const unionDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(unionDir, '..')

const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-265-window-compile-'))
const compileRes = await buildSingleHostVsix({
  repoRoot,
  compileOnly: true,
  outDir: compileDir,
})
assert.equal(compileRes.ok, true)

// Provide minimal synthetic dist/map assets so UniMapEditors can resolve without full map frontend build
const mapDistDir = path.join(compileDir, 'dist', 'map')
fs.mkdirSync(mapDistDir, { recursive: true })
if (!fs.existsSync(path.join(mapDistDir, 'index.html'))) {
  fs.writeFileSync(
    path.join(mapDistDir, 'index.html'),
    '<!doctype html><html><head><title>Map</title></head><body><div id="map"></div></body></html>',
    'utf8',
  )
}
if (!fs.existsSync(path.join(mapDistDir, 'sidebar.html'))) {
  fs.writeFileSync(
    path.join(mapDistDir, 'sidebar.html'),
    '<!doctype html><html><body><div id="sidebar"></div></body></html>',
    'utf8',
  )
}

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
  }
}

function createInteractiveWebviewPanel(viewType, title, initialActive = true) {
  const disposeListeners = []
  const messageListeners = []
  const viewStateListeners = []
  const postedMessages = []
  let disposed = false
  let active = initialActive

  const panel = {
    viewType,
    title,
    postedMessages,
    get active() {
      return active
    },
    setActive(nextActive) {
      active = Boolean(nextActive)
      for (const l of [...viewStateListeners]) {
        l({ webviewPanel: panel })
      }
    },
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
        if (disposed) return false
        postedMessages.push(msg)
        return true
      },
      async emitMessage(msg) {
        for (const l of [...messageListeners]) {
          await l(msg)
        }
      },
    },
    reveal() {
      panel.setActive(true)
    },
    onDidChangeViewState(listener) {
      viewStateListeners.push(listener)
      return {
        dispose() {
          const idx = viewStateListeners.indexOf(listener)
          if (idx >= 0) viewStateListeners.splice(idx, 1)
        },
      }
    },
    onDidDispose(listener) {
      disposeListeners.push(listener)
      return {
        dispose() {
          const idx = disposeListeners.indexOf(listener)
          if (idx >= 0) disposeListeners.splice(idx, 1)
        },
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const l of [...disposeListeners]) l()
    },
  }
  return panel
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
      const panel = createInteractiveWebviewPanel(viewType, title, true)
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

const SYNTHETIC_CIF = `data_SyntheticPerovskite
_chemical_formula_sum 'SrTiO3'
_cell_length_a    3.9050
_cell_length_b    3.9050
_cell_length_c    3.9050
_cell_angle_alpha 90.0
_cell_angle_beta  90.0
_cell_angle_gamma 90.0
_symmetry_space_group_name_H-M 'P m -3 m'
loop_
  _atom_site_label
  _atom_site_type_symbol
  _atom_site_fract_x
  _atom_site_fract_y
  _atom_site_fract_z
  _atom_site_occupancy
  Sr1  Sr  0.00000  0.00000  0.00000  1.0
  Ti1  Ti  0.50000  0.50000  0.50000  1.0
  O1   O   0.50000  0.50000  0.00000  1.0
  O2   O   0.50000  0.00000  0.50000  1.0
  O3   O   0.00000  0.50000  0.50000  1.0
`

const SYNTHETIC_PDF_TEXT = `%PDF-1.7
% PAGE 1:
Quantum coherence in perovskite lattices enables deterministic photon emission.
% PAGE 2:
Offline retry idempotency guarantees single-commit provenance without duplicates.
`

function createSyntheticUmDoc(id, rootText) {
  return JSON.stringify(
    {
      app: 'Unimap',
      version: '1.0.0',
      created: 1,
      modified: 1,
      document: {
        id,
        name: rootText,
        type: 'mindmap',
        layout: 'mind',
        theme: 'light',
        version: '1.0.0',
        createdAt: 1,
        updatedAt: 1,
        root: { id: 'root', text: rootText, children: [], isExpanded: true },
      },
    },
    null,
    2,
  )
}

test('UniMap sidebar displays decoded filenames, keeps literal escapes and routes identical labels by session', async t => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter, manifestReport, packageManifest, builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()
  t.after(() => kernel.dispose())
  const bars = []
  for (const id of ['unimap.toolbar', 'unimap.bottomShelf']) {
    const bar = createInteractiveWebviewPanel(id, id)
    await adapter.webviewViews.get(id).resolveWebviewView(bar)
    bars.push(bar)
  }
  const provider = adapter.customEditors.get('unimap.editor')
  const query = 'vault=' + '2'.repeat(64) + '&resource=10000000-0000-4000-8000-000000000001'
  const labels = () => bars.map(bar => bar.postedMessages.at(-1)?.active)
  const ids = []
  for (const [scheme, dir, name] of [
    ['unimap-vault', '课件', '几何光学.um'],
    ['file', 'local', '几何光学.um'],
    ['file', 'local', '光路 #1 %20.um'],
  ]) {
    const panel = createInteractiveWebviewPanel('unimap.editor', name)
    const fsPath = '/' + dir + '/' + name
    const encoded = scheme + ':/' + encodeURIComponent(dir) + '/' + encodeURIComponent(name)
      + (scheme === 'file' ? '' : '?' + encodeURIComponent(query))
    await provider.resolveCustomEditor({
      uri: { scheme, path: fsPath, fsPath, query: scheme === 'file' ? '' : query, toString: () => encoded },
      getText: () => createSyntheticUmDoc('doc-' + dir, 'A different internal title'),
    }, panel)
    assert.deepEqual(labels(), [name, name], 'loading target must use the decoded file label')
    await panel.webview.emitMessage({ __onelookState: true, state: { docName: 'Internal title', dirty: true } })
    assert.deepEqual(labels(), [name, name])
    const { targetId, state } = bars[0].postedMessages.at(-1)
    assert.equal(state.dirty, true)
    assert.ok(targetId && !ids.includes(targetId))
    ids.push(targetId)
    const action = await kernel.getPublicApi().invokeContribution('command', 'unimap.addChildNode')
    assert.equal(action.targetUri, encoded)
    assert.equal(action.targetId, targetId)
    panel.dispose()
    assert.deepEqual(labels(), [undefined, undefined])
  }
})

test('a stored UUID stays out of the UniMap shelf and panel title before the catalog arrives', async t => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter, manifestReport, packageManifest, builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()
  t.after(() => kernel.dispose())
  const bar = createInteractiveWebviewPanel('unimap.bottomShelf', 'shelf')
  await adapter.webviewViews.get('unimap.bottomShelf').resolveWebviewView(bar)
  const id = '10000000-0000-4000-8000-000000000001'
  const query = 'vault=' + '2'.repeat(64) + '&resource=' + id
  const fsPath = '/UniMap/' + id + '.um'
  const panel = createInteractiveWebviewPanel('unimap.editor', id + '.um')
  await adapter.customEditors.get('unimap.editor').resolveCustomEditor({
    uri: { scheme: 'unimap-vault', path: fsPath, fsPath, query, toString: () => 'unimap-vault:' + fsPath + '?' + query },
    getText: () => createSyntheticUmDoc('doc-new', '几何光学'),
  }, panel)
  assert.equal(bar.postedMessages.at(-1)?.active, '几何光学.um')
  assert.equal(panel.title, '几何光学.um')
  panel.dispose()
})

test('1. Multi-editor focus & shortcut forwarding: active editor receives shortcuts, inactive editor untouched, and UniKeys transient state resets on restart', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-265-ws-focus-'))
  const mapAPath = path.join(wsDir, 'alpha.um')
  const mapBPath = path.join(wsDir, 'beta.um')
  fs.writeFileSync(mapAPath, createSyntheticUmDoc('doc-alpha', 'Alpha Map'), 'utf8')
  fs.writeFileSync(mapBPath, createSyntheticUmDoc('doc-beta', 'Beta Map'), 'utf8')
  const isolatedKeybindingsPath = path.join(wsDir, 'isolated-keybindings.json')

  const sharedWorkspaceState = createMockMemento()
  const adapter1 = createMockVscodeAdapter({
    workspaceState: sharedWorkspaceState,
    workspaceFolders: [{ name: 'ws-focus', uri: { fsPath: wsDir, toString: () => pathToFileURL(wsDir).href } }],
  })
  const kernel1 = new SingleHostKernel({
    adapter: adapter1,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel1.start()
  const api1 = kernel1.getPublicApi()

  // Open two UniMap custom editors side-by-side
  const provider = adapter1.customEditors.get('unimap.editor')
  assert.ok(provider, 'unimap.editor customEditor provider must be registered')

  const panelA = createInteractiveWebviewPanel('unimap.editor', 'alpha.um', true)
  const panelB = createInteractiveWebviewPanel('unimap.editor', 'beta.um', false)

  await provider.resolveCustomEditor({ uri: { fsPath: mapAPath, toString: () => pathToFileURL(mapAPath).href } }, panelA)
  await panelA.webview.emitMessage({ __onelookRpc: true, id: 1, op: 'init', args: {} })

  // Opening B initially inactive keeps A active; then activate B, then switch back to A
  await provider.resolveCustomEditor({ uri: { fsPath: mapBPath, toString: () => pathToFileURL(mapBPath).href } }, panelB)
  await panelB.webview.emitMessage({ __onelookRpc: true, id: 2, op: 'init', args: {} })

  // Explicitly focus A and blur B
  panelB.setActive(false)
  panelA.setActive(true)
  panelA.postedMessages.length = 0
  panelB.postedMessages.length = 0

  // Forward shortcut through UniKeys -> UniMap while A is focused
  const fwdToA = await adapter1.executeCommand('unikeys.mindmapAddChild')
  assert.equal(fwdToA.ok, true)
  const cmdMsgsA = panelA.postedMessages.filter((m) => m.__onelookCommand === true)
  const cmdMsgsB = panelB.postedMessages.filter((m) => m.__onelookCommand === true)
  assert.equal(cmdMsgsA.length, 1, 'Focused editor A must receive exactly 1 forwarded shortcut')
  assert.equal(cmdMsgsA[0].action, 'add-child')
  assert.equal(cmdMsgsB.length, 0, 'Inactive editor B must receive 0 shortcuts')

  // Switch focus to B and blur A
  panelA.setActive(false)
  panelB.setActive(true)
  panelA.postedMessages.length = 0
  panelB.postedMessages.length = 0

  const fwdToB = await adapter1.executeCommand('unikeys.mindmapNavRight')
  assert.equal(fwdToB.ok, true)
  const cmdMsgsA2 = panelA.postedMessages.filter((m) => m.__onelookCommand === true)
  const cmdMsgsB2 = panelB.postedMessages.filter((m) => m.__onelookCommand === true)
  assert.equal(cmdMsgsB2.length, 1, 'Focused editor B must receive exactly 1 forwarded shortcut')
  assert.equal(cmdMsgsB2[0].action, 'layout:nav-child')
  assert.equal(cmdMsgsA2.length, 0, 'Inactive editor A must remain untouched')

  // Verify UniKeys focus-scoped key resolution & input/table-cell guard
  api1.frontendServices.bus.setFocus({
    target: 'editor',
    panelId: 'panel-beta',
    docKey: pathToFileURL(mapBPath).href,
    unikeysMode: 'normal',
  })
  const keyResB = await api1.invokeContribution('event', 'unikeys.session', {
    action: 'resolveKeyPress',
    press: { key: 'i' },
  })
  assert.equal(keyResB.handled, true)
  const stateAfterI = await api1.invokeContribution('event', 'unikeys.session', { action: 'getState' })
  assert.equal(stateAfterI.mode, 'insert')
  assert.equal(stateAfterI.lastAction.targetPanelId, 'panel-beta')
  assert.equal(stateAfterI.transientState.persisted, false)
  assert.ok(stateAfterI.transientStateNotice.includes('窗口重启后将重置'))

  // Input & composing guards never hijack shortcuts
  const blockedInput = await api1.invokeContribution('event', 'unikeys.session', {
    action: 'resolveKeyPress',
    ctx: { focusTarget: 'input', isComposing: false, unikeysMode: 'normal', panelId: 'panel-beta' },
    press: { key: 'j' },
  })
  assert.equal(blockedInput.handled, false)
  const blockedTableEdit = await api1.invokeContribution('event', 'unikeys.session', {
    action: 'resolveKeyPress',
    ctx: { focusTarget: 'table-cell-editing', isComposing: false, unikeysMode: 'normal', panelId: 'panel-beta' },
    press: { key: 'j' },
  })
  assert.equal(blockedTableEdit.handled, false)

  // Verify UniKeys studio HTML surfaces transient notice and persisted keybindings survive restart
  await adapter1.executeCommand('unikeys.applyProfile', {
    preset: 'vim-navigation',
    keybindingsPath: isolatedKeybindingsPath,
  })
  assert.equal(fs.existsSync(isolatedKeybindingsPath), true)
  const kbShaBefore = sha256File(isolatedKeybindingsPath)

  await adapter1.executeCommand('unikeys.openStudio')
  const studioPanel = adapter1.openedPanels.find((p) => p.viewType === 'unikeys.editor')
  assert.ok(studioPanel)
  assert.ok(studioPanel.webview.html.includes('data-union-transient-notice="unikeys-session"'))
  assert.ok(studioPanel.webview.html.includes('data-persisted="false"'))

  // Activate hint overlay (transient), then restart kernel
  await adapter1.executeCommand('unikeys.hintJump')
  const beforeRestart = await api1.invokeContribution('event', 'unikeys.session', { action: 'getState' })
  assert.equal(beforeRestart.hintActive, true)
  assert.equal(beforeRestart.mode, 'insert')

  await kernel1.dispose()

  // Restart fresh kernel
  const adapter2 = createMockVscodeAdapter({
    workspaceState: sharedWorkspaceState,
    workspaceFolders: [{ name: 'ws-focus', uri: { fsPath: wsDir, toString: () => pathToFileURL(wsDir).href } }],
  })
  const kernel2 = new SingleHostKernel({
    adapter: adapter2,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel2.start()
  const api2 = kernel2.getPublicApi()
  await adapter2.executeCommand('unikeys.enterNormalMode')
  const afterRestart = await api2.invokeContribution('event', 'unikeys.session', { action: 'getState' })
  assert.equal(afterRestart.hintActive, false, 'Transient hint overlay must reset on restart')
  assert.equal(afterRestart.capturing, false, 'Transient sequence capture must reset on restart')
  assert.equal(sha256File(isolatedKeybindingsPath), kbShaBefore, 'Persisted keybindings file must remain intact')
  await kernel2.dispose()
})

test('2. UniChem 3D camera state is explicitly non-persistent, resets on restart, and never corrupts crystal source file', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-265-ws-chem-'))
  const cifPath = path.join(wsDir, 'synthetic-srtio3.cif')
  fs.writeFileSync(cifPath, SYNTHETIC_CIF, 'utf8')
  const originalCifSha = sha256File(cifPath)

  const sharedWorkspaceState = createMockMemento()
  const adapter1 = createMockVscodeAdapter({
    workspaceState: sharedWorkspaceState,
    workspaceFolders: [{ name: 'ws-chem', uri: { fsPath: wsDir, toString: () => pathToFileURL(wsDir).href } }],
  })
  const kernel1 = new SingleHostKernel({
    adapter: adapter1,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel1.start()
  const api1 = kernel1.getPublicApi()

  const ceProvider = adapter1.customEditors.get('unichem.structureEditor')
  assert.ok(ceProvider)
  const panel1 = createInteractiveWebviewPanel('unichem.structureEditor', 'synthetic-srtio3.cif', true)
  await ceProvider.resolveCustomEditor(
    { uri: { fsPath: cifPath, toString: () => pathToFileURL(cifPath).href } },
    panel1,
  )

  // Verify explicit transient notice in rendered HTML
  assert.ok(panel1.webview.html.includes('data-union-transient-notice="unichem-camera"'))
  assert.ok(panel1.webview.html.includes('data-persisted="false"'))
  assert.ok(panel1.webview.html.includes('窗口重启后将重置为默认视角'))

  // Update 3D camera via webview message & session bridge
  const initialSnap = await api1.invokeContribution('event', 'unichem.session', { action: 'getSnapshot' })
  assert.equal(initialSnap.cameraState.persisted, false)
  assert.equal(initialSnap.cameraState.modifiedInSession, false)
  assert.equal(initialSnap.cameraState.zoom, 1)

  await panel1.webview.emitMessage({
    type: 'updateCamera',
    deltaYawRad: 0.75,
    deltaPitchRad: -0.4,
    zoom: 1.8,
    panX: 42,
    panY: -18,
    displayStyle: 'polyhedral',
  })
  const cameraMsg = panel1.postedMessages.find((m) => m.type === 'cameraState')
  assert.ok(cameraMsg)
  assert.equal(cameraMsg.cameraState.persisted, false)
  assert.equal(cameraMsg.cameraState.modifiedInSession, true)
  assert.equal(cameraMsg.cameraState.zoom, 1.8)
  assert.equal(cameraMsg.cameraState.panX, 42)
  assert.equal(cameraMsg.cameraState.panY, -18)
  assert.equal(cameraMsg.cameraState.displayStyle, 'polyhedral')
  assert.ok(cameraMsg.transientStateNotice.includes('仅在当前会话生效'))

  // Verify crystal source file is untouched on disk
  assert.equal(sha256File(cifPath), originalCifSha, '3D camera manipulation must never mutate crystal source file')

  // Simulate window restart
  await kernel1.dispose()

  const adapter2 = createMockVscodeAdapter({
    workspaceState: sharedWorkspaceState,
    workspaceFolders: [{ name: 'ws-chem', uri: { fsPath: wsDir, toString: () => pathToFileURL(wsDir).href } }],
  })
  const kernel2 = new SingleHostKernel({
    adapter: adapter2,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel2.start()
  const api2 = kernel2.getPublicApi()

  const ceProvider2 = adapter2.customEditors.get('unichem.structureEditor')
  const panel2 = createInteractiveWebviewPanel('unichem.structureEditor', 'synthetic-srtio3.cif', true)
  await ceProvider2.resolveCustomEditor(
    { uri: { fsPath: cifPath, toString: () => pathToFileURL(cifPath).href } },
    panel2,
  )

  const restartedSnap = await api2.invokeContribution('event', 'unichem.session', { action: 'getSnapshot' })
  assert.equal(restartedSnap.cameraState.persisted, false)
  assert.equal(restartedSnap.cameraState.modifiedInSession, false, 'Camera state must reset cleanly on restart')
  assert.equal(restartedSnap.cameraState.zoom, 1)
  assert.equal(restartedSnap.cameraState.panX, 0)
  assert.equal(restartedSnap.cameraState.panY, 0)
  assert.equal(restartedSnap.cameraState.displayStyle, 'ball-stick')
  assert.deepEqual(restartedSnap.rotationMatrix, initialSnap.rotationMatrix)
  assert.equal(restartedSnap.formula, 'SrTiO3')
  assert.equal(sha256File(cifPath), originalCifSha, 'Crystal source file must stay byte-identical after restart')

  await kernel2.dispose()
})

test('3. UniPapers PDF annotations persist across restart while transient drafts disclose non-persistence and cancel/retry stays idempotent', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-265-ws-papers-'))
  const pdfPath = path.join(wsDir, 'synthetic-paper.pdf')
  fs.writeFileSync(pdfPath, SYNTHETIC_PDF_TEXT, 'utf8')
  const originalPdfSha = sha256File(pdfPath)

  const sharedWorkspaceState = createMockMemento()
  const adapter1 = createMockVscodeAdapter({
    workspaceState: sharedWorkspaceState,
    workspaceFolders: [{ name: 'ws-papers', uri: { fsPath: wsDir, toString: () => pathToFileURL(wsDir).href } }],
  })
  const kernel1 = new SingleHostKernel({
    adapter: adapter1,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel1.start()
  const api1 = kernel1.getPublicApi()

  const pdfProvider = adapter1.customEditors.get('unipapers.pdfViewer')
  assert.ok(pdfProvider)
  const panel1 = createInteractiveWebviewPanel('unipapers.pdfViewer', 'synthetic-paper.pdf', true)
  await pdfProvider.resolveCustomEditor(
    { uri: { fsPath: pdfPath, toString: () => pathToFileURL(pdfPath).href } },
    panel1,
  )
  const openedSnap = await api1.invokeContribution('event', 'unipapers.session', { action: 'getSnapshot' })
  const docId = openedSnap.activeDocId
  assert.ok(docId)

  // Verify explicit non-persistent notice in PDF reader HTML
  assert.ok(panel1.webview.html.includes('data-union-transient-notice="unipapers-draft"'))
  assert.ok(panel1.webview.html.includes('data-persisted="false"'))
  assert.ok(panel1.webview.html.includes('未保存的会话内批注草稿'))

  // Select passage and commit a persisted annotation with explicit idempotency key
  const sel = await api1.invokeContribution('event', 'unipapers.session', {
    action: 'selectPassage',
    docId,
    page: 1,
    selectedText: 'Quantum coherence in perovskite lattices',
  })
  const ann1 = await api1.invokeContribution('event', 'unipapers.session', {
    action: 'annotate',
    selection: sel,
    note: 'Persisted key finding',
    idempotencyKey: 'paper-op-1',
  })
  assert.equal(ann1.deduplicated, false)

  // Duplicate retry with same idempotencyKey writes strictly once
  const annDup = await api1.invokeContribution('event', 'unipapers.session', {
    action: 'annotate',
    selection: sel,
    note: 'Persisted key finding (retried payload)',
    idempotencyKey: 'paper-op-1',
  })
  assert.equal(annDup.deduplicated, true)
  assert.equal(annDup.annotation.id, ann1.annotation.id)

  // Cancelled annotation op produces 0 writes
  const cancelRes = await api1.invokeContribution('event', 'unipapers.session', {
    action: 'cancelAnnotationOp',
    idempotencyKey: 'paper-op-cancelled',
  })
  assert.equal(cancelRes.cancelled, true)
  assert.equal(cancelRes.writesPerformed, 0)
  await assert.rejects(
    () =>
      api1.invokeContribution('event', 'unipapers.session', {
        action: 'annotate',
        selection: sel,
        note: 'Should never be written after cancel',
        idempotencyKey: 'paper-op-cancelled',
      }),
    (err) => err?.code === 'CANCELLED',
  )

  // Create transient session-only draft & overlay
  await panel1.webview.emitMessage({
    type: 'draft',
    page: 1,
    note: 'Unsaved transient session note',
    startOffset: 0,
    endOffset: 17,
  })
  const overlay = await api1.invokeContribution('event', 'unipapers.session', {
    action: 'setTransientOverlay',
    docId,
    page: 1,
    note: 'Unsaved transient overlay',
  })
  assert.equal(overlay.persisted, false)
  assert.ok(overlay.notice.includes('窗口重启或关闭后将丢失'))

  const snap1 = await api1.invokeContribution('event', 'unipapers.session', { action: 'getSnapshot' })
  assert.equal(snap1.annotationCount, 1)
  assert.equal(snap1.transientOverlayCount, 1)
  assert.equal(sha256File(pdfPath), originalPdfSha, 'Original PDF must never be mutated')

  // Simulate window restart
  await kernel1.dispose()

  const adapter2 = createMockVscodeAdapter({
    workspaceState: sharedWorkspaceState,
    workspaceFolders: [{ name: 'ws-papers', uri: { fsPath: wsDir, toString: () => pathToFileURL(wsDir).href } }],
  })
  const kernel2 = new SingleHostKernel({
    adapter: adapter2,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel2.start()
  const api2 = kernel2.getPublicApi()

  const pdfProvider2 = adapter2.customEditors.get('unipapers.pdfViewer')
  const panel2 = createInteractiveWebviewPanel('unipapers.pdfViewer', 'synthetic-paper.pdf', true)
  await pdfProvider2.resolveCustomEditor(
    { uri: { fsPath: pdfPath, toString: () => pathToFileURL(pdfPath).href } },
    panel2,
  )

  const snap2 = await api2.invokeContribution('event', 'unipapers.session', { action: 'getSnapshot' })
  assert.equal(snap2.annotationCount, 1, 'Persisted annotation must survive window restart')
  assert.equal(snap2.transientOverlayCount, 0, 'Transient overlay must NOT persist across restart')
  assert.ok(panel2.webview.html.includes('Persisted key finding'))
  assert.equal(panel2.webview.html.includes('Unsaved transient session note'), false)
  assert.equal(sha256File(pdfPath), originalPdfSha, 'Original PDF must remain byte-identical after restart')

  await kernel2.dispose()
})

test('4. Offline writeback cancel safety (0 writes) and reconnect retry idempotency (strictly 1 write)', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-265-ws-offline-'))

  // Local mock UniGateway HTTP RPC server with controllable online/offline switch and strict write counter
  let online = true
  let saveWriteCount = 0
  let revision = 1
  const tableState = {
    id: 'tab-offline-265',
    name: 'Offline Retry Table',
    columns: [{ id: 'c1', name: 'Status' }],
    rows: [{ id: 'r1', cells: { c1: 'initial-value' } }],
    tensorBinding: {
      datasetId: 'tab-offline-265',
      revision: 1,
      elements: [{ elementId: 'el-r1-c1', rowId: 'r1', columnId: 'c1' }],
    },
  }

  const server = http.createServer((reqMsg, res) => {
    const chunks = []
    reqMsg.on('data', (c) => chunks.push(c))
    reqMsg.on('end', () => {
      if (!online) {
        res.writeHead(503, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: { code: 'UNAVAILABLE', message: 'Gateway offline' } }))
        return
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const ns = body.ns
      const method = body.method
      if (ns === 'dataset' && method === 'read') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: body.id, ns, method, ok: true, result: structuredClone(tableState) }))
        return
      }
      if (ns === 'dataset' && method === 'save') {
        saveWriteCount += 1
        revision += 1
        const nextData = body.params?.data
        if (nextData?.rows) {
          tableState.rows = structuredClone(nextData.rows)
        }
        tableState.tensorBinding.revision = revision
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            id: body.id,
            ns,
            method,
            ok: true,
            result: { tensorBinding: structuredClone(tableState.tensorBinding) },
          }),
        )
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: body.id, ns, method, ok: false, error: { code: 'NOT_FOUND', message: 'Unknown RPC' } }))
    })
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const serverUrl = `http://127.0.0.1:${port}`

  const adapter = createMockVscodeAdapter({
    workspaceFolders: [{ name: 'ws-offline', uri: { fsPath: wsDir, toString: () => pathToFileURL(wsDir).href } }],
  })
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })

  try {
    await kernel.start()
    const api = kernel.getPublicApi()
    await adapter.executeCommand('unistorage.openDataset', {
      category: 'tables',
      id: 'tab-offline-265',
      serverUrl,
      autoLoad: false,
    })
    await adapter.executeCommand('unimap.toggleEmptyEdgeTypes')

    // Activate UniMap and mount live cell pointer
    await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'createMapDoc',
      docId: 'map-offline',
      name: 'Offline Test Map',
    })
    const mounted = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'mountCellPointer',
      docId: 'map-offline',
      nodeId: 'n1',
      pointerUri: 'unidataset://tables/tab-offline-265#cell=r1:c1&element=el-r1-c1@rev:live',
      serverUrl,
    })
    assert.equal(mounted.ok, true, JSON.stringify(mounted))
    assert.equal(mounted.state.cachedValue, 'initial-value')

    // --- A. Cancel safety: cancelling a staged/queued writeback produces 0 writes even on stale retries ---
    const prepCancel = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'prepareWriteback',
      docId: 'map-offline',
      nodeId: 'n1',
      editedText: 'should-never-commit',
      idempotencyKey: 'idem-cancel-265',
      serverUrl,
    })
    assert.equal(prepCancel.ok, true)

    const cancelRes = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'cancelWriteback',
      operationId: prepCancel.preview.operationId,
      idempotencyKey: 'idem-cancel-265',
    })
    assert.equal(cancelRes.ok, true)
    assert.equal(cancelRes.cancelled, true)
    assert.equal(cancelRes.writesPerformed, 0)

    const retryAfterCancelByOp = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'commitWriteback',
      operationId: prepCancel.preview.operationId,
      idempotencyKey: 'idem-cancel-265',
      serverUrl,
    })
    assert.equal(retryAfterCancelByOp.ok, false)
    assert.equal(retryAfterCancelByOp.code, 'CANCELLED')
    assert.equal(retryAfterCancelByOp.writesPerformed, 0)

    const reprepareCancelled = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'prepareWriteback',
      docId: 'map-offline',
      nodeId: 'n1',
      editedText: 'should-never-commit',
      idempotencyKey: 'idem-cancel-265',
      serverUrl,
    })
    assert.equal(reprepareCancelled.ok, false)
    assert.equal(reprepareCancelled.code, 'CANCELLED')
    assert.equal(saveWriteCount, 0, 'Cancelled writeback must produce strictly 0 server writes')
    assert.equal(tableState.rows[0].cells.c1, 'initial-value')

    // --- B. Offline failure -> reconnect -> duplicate retries with same idempotencyKey write strictly ONCE ---
    const prepRetry = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'prepareWriteback',
      docId: 'map-offline',
      nodeId: 'n1',
      editedText: 'committed-after-reconnect',
      idempotencyKey: 'idem-retry-265',
      serverUrl,
    })
    assert.equal(prepRetry.ok, true)

    // Go offline before commit
    online = false
    const offlineAttempt = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'commitWriteback',
      operationId: prepRetry.preview.operationId,
      idempotencyKey: 'idem-retry-265',
      serverUrl,
    })
    assert.equal(offlineAttempt.ok, false)
    assert.equal(offlineAttempt.code, 'OFFLINE_RETRYABLE')
    assert.equal(offlineAttempt.retryable, true)
    assert.equal(offlineAttempt.queuedForRetry, true)
    assert.equal(offlineAttempt.draftPreserved, true)
    assert.equal(offlineAttempt.writesPerformed, 0)
    assert.equal(saveWriteCount, 0)

    // Reconnect and fire duplicate retries
    online = true
    const commit1 = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'commitWriteback',
      operationId: prepRetry.preview.operationId,
      idempotencyKey: 'idem-retry-265',
      serverUrl,
    })
    assert.equal(commit1.ok, true)
    assert.equal(commit1.committed, true)
    assert.equal(commit1.deduplicated, false)
    assert.equal(commit1.writesPerformed, 1)
    assert.equal(commit1.newRevision, 2)
    assert.equal(saveWriteCount, 1)

    const commitDupByOp = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'commitWriteback',
      operationId: prepRetry.preview.operationId,
      serverUrl,
    })
    assert.equal(commitDupByOp.ok, true)
    assert.equal(commitDupByOp.deduplicated, true)
    assert.equal(commitDupByOp.writesPerformed, 0)
    assert.equal(commitDupByOp.newRevision, 2)

    const commitDupByKey = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'commitWriteback',
      idempotencyKey: 'idem-retry-265',
      serverUrl,
    })
    assert.equal(commitDupByKey.ok, true)
    assert.equal(commitDupByKey.deduplicated, true)
    assert.equal(commitDupByKey.writesPerformed, 0)

    const reprepareCommitted = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'prepareWriteback',
      docId: 'map-offline',
      nodeId: 'n1',
      editedText: 'committed-after-reconnect',
      idempotencyKey: 'idem-retry-265',
      serverUrl,
    })
    assert.equal(reprepareCommitted.ok, true)
    assert.equal(reprepareCommitted.alreadyCommitted, true)
    assert.equal(reprepareCommitted.writesPerformed, 0)

    assert.equal(saveWriteCount, 1, 'Duplicate retries with same idempotencyKey must write strictly once')
    assert.equal(tableState.rows[0].cells.c1, 'committed-after-reconnect')

    // Sync after reconnect confirms clean state
    const synced = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'syncMapViews',
      docId: 'map-offline',
      serverUrl,
    })
    assert.equal(synced.ok, true)
    assert.equal(synced.nodes[0].cachedValue, 'committed-after-reconnect')
    assert.equal(synced.nodes[0].sourceRevision, 2)
  } finally {
    await kernel.dispose()
    await new Promise((resolve) => server.close(resolve))
  }
})

test('5. Headless Chromium verifies explicit non-persistent state notices render visibly in UniChem, UniPapers, and UniKeys webviews with zero external requests', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-265-ws-dom-'))
  const cifPath = path.join(wsDir, 'srtio3.cif')
  const pdfPath = path.join(wsDir, 'paper.pdf')
  fs.writeFileSync(cifPath, SYNTHETIC_CIF, 'utf8')
  fs.writeFileSync(pdfPath, SYNTHETIC_PDF_TEXT, 'utf8')

  const adapter = createMockVscodeAdapter({
    workspaceFolders: [{ name: 'ws-dom', uri: { fsPath: wsDir, toString: () => pathToFileURL(wsDir).href } }],
  })
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()

  const chemPanel = createInteractiveWebviewPanel('unichem.structureEditor', 'srtio3.cif', true)
  await adapter.customEditors
    .get('unichem.structureEditor')
    .resolveCustomEditor({ uri: { fsPath: cifPath, toString: () => pathToFileURL(cifPath).href } }, chemPanel)

  const pdfPanel = createInteractiveWebviewPanel('unipapers.pdfViewer', 'paper.pdf', true)
  await adapter.customEditors
    .get('unipapers.pdfViewer')
    .resolveCustomEditor({ uri: { fsPath: pdfPath, toString: () => pathToFileURL(pdfPath).href } }, pdfPanel)

  await adapter.executeCommand('unikeys.openStudio')
  const keysPanel = adapter.openedPanels.find((p) => p.viewType === 'unikeys.editor')
  assert.ok(keysPanel)

  const htmlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-265-html-'))
  const chemHtml = path.join(htmlDir, 'unichem.html')
  const pdfHtml = path.join(htmlDir, 'unipapers.html')
  const keysHtml = path.join(htmlDir, 'unikeys.html')
  fs.writeFileSync(chemHtml, chemPanel.webview.html, 'utf8')
  fs.writeFileSync(pdfHtml, pdfPanel.webview.html, 'utf8')
  fs.writeFileSync(keysHtml, keysPanel.webview.html, 'utf8')

  const pyCheck = `
import json, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

files = [
    ('unichem-camera', sys.argv[1]),
    ('unipapers-draft', sys.argv[2]),
    ('unikeys-session', sys.argv[3]),
]
results = {}
external_requests = []
page_errors = []

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    for notice_key, html_path in files:
        page = browser.new_page(viewport={'width': 1024, 'height': 720})
        page.on('pageerror', lambda err: page_errors.append(f'{notice_key}: {err}'))
        page.on('request', lambda req: external_requests.append(req.url) if not req.url.startswith(('http://127.0.0.1', 'data:', 'about:', 'file:')) else None)
        page.set_content(Path(html_path).read_text(encoding='utf-8'))
        loc = page.locator(f'[data-union-transient-notice="{notice_key}"]')
        assert loc.count() == 1, f'Missing notice element for {notice_key}'
        assert loc.is_visible(), f'Notice element not visible for {notice_key}'
        assert loc.get_attribute('data-persisted') == 'false'
        text = loc.inner_text().strip()
        assert len(text) > 10, f'Empty notice text for {notice_key}'
        results[notice_key] = text
        page.close()
    browser.close()

assert len(external_requests) == 0, f'Unexpected external requests: {external_requests}'
print(json.dumps({'ok': True, 'results': results, 'pageErrors': page_errors}, ensure_ascii=False))
`

  const pyRes = spawnSync('python3', ['-c', pyCheck, chemHtml, pdfHtml, keysHtml], {
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(pyRes.status, 0, `Playwright headless check failed: ${pyRes.stderr || pyRes.stdout}`)
  const parsed = JSON.parse(pyRes.stdout.trim())
  assert.equal(parsed.ok, true)
  assert.ok(parsed.results['unichem-camera'].includes('3D 相机视角'))
  assert.ok(parsed.results['unipapers-draft'].includes('未保存的会话内批注草稿'))
  assert.ok(parsed.results['unikeys-session'].includes('UniKeys 当前编辑模式'))

  await kernel.dispose()
})
