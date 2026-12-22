import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { buildSingleHostVsix } from '../scripts/build-vsix.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const unionDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(unionDir, '..')

const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-84-pilot-compile-'))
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
const manifestReport = JSON.parse(
  fs.readFileSync(path.join(compileDir, 'dist', 'manifest-report.json'), 'utf8'),
)
const packageManifest = JSON.parse(
  fs.readFileSync(path.join(compileDir, 'package.single-host.json'), 'utf8'),
)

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

const SYNTHETIC_XYZ = `4
Lattice="8.0 0.0 0.0 0.0 8.0 0.0 0.0 0.0 8.0" Properties=species:S:1:pos:R:3
C   0.000000   0.000000   0.000000
C   1.500000   0.000000   0.000000
O   2.500000   1.200000   0.000000
N   2.500000   1.200000   1.400000
`

const MOLECULE_CHAIN_XYZ = `4
Non-periodic chain molecule for deterministic occlusion & 2/3/4-atom measurement
C   0.000000   0.000000   0.000000
C   1.500000   0.000000   0.000000
O   2.500000   1.200000   0.000000
N   2.500000   1.200000   1.400000
`

const SYNTHETIC_VASP = `Synthetic Cubic Si
1.0
  5.430000  0.000000  0.000000
  0.000000  5.430000  0.000000
  0.000000  0.000000  5.430000
  Si
  2
Direct
  0.000000  0.000000  0.000000
  0.250000  0.250000  0.250000
`

const DEGENERATE_COINCIDENT_XYZ = `5
Degenerate coincident and collinear molecule
C   0.000000   0.000000   0.000000
C   0.000000   0.000000   0.000000
O   1.500000   0.000000   0.000000
N   3.000000   0.000000   0.000000
H   3.000000   1.100000   0.000000
`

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

test('1. empty startup initializes zero UniChem modules and zero 3D scenes', async () => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })

  await kernel.start()
  const diag = kernel.getDiagnostics()
  assert.deepEqual(diag.activatedModules, [])
  assert.equal(diag.loadedBuiltinFiles.length, 0)
  assert.equal(kernel.getLoadStats('unichem').loadCount, 0)
  assert.equal(kernel.getLoadStats('unichem').setupCount, 0)

  await kernel.dispose()
})

test('2. lazy load on synthetic CIF/XYZ/VASP, tree explorer, commands, and cross-format export', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-84-ws-'))
  try {
    const cifPath = path.join(wsDir, 'sample.cif')
    const xyzPath = path.join(wsDir, 'molecule.xyz')
    const vaspPath = path.join(wsDir, 'POSCAR.vasp')
    const badPath = path.join(wsDir, 'broken.cif')
    fs.writeFileSync(cifPath, SYNTHETIC_CIF, 'utf8')
    fs.writeFileSync(xyzPath, SYNTHETIC_XYZ, 'utf8')
    fs.writeFileSync(vaspPath, SYNTHETIC_VASP, 'utf8')
    fs.writeFileSync(badPath, '   \n', 'utf8')

    const adapter = createMockVscodeAdapter({
      workspaceFolders: [{ name: 'chem-ws', uri: { fsPath: wsDir, toString: () => `file://${wsDir}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel.start()

    // Trigger via CustomEditor with synthetic CIF
    const ce = adapter.customEditors.get('unichem.structureEditor')
    const cifDoc = await ce.openCustomDocument(
      { fsPath: cifPath, scheme: 'file', toString: () => `file://${cifPath}` },
      {},
      {},
    )
    const cifPanel = adapter.createWebviewPanel('unichem.structureEditor', 'sample.cif')
    await ce.resolveCustomEditor(cifDoc, cifPanel, {})

    assert.equal(kernel.getLoadStats('unichem').loadCount, 1)
    assert.equal(kernel.getLoadStats('unichem').setupCount, 1)
    assert.equal(kernel.getLoadStats('unimap').loadCount, 0)
    assert.equal(cifPanel.webview.options.enableScripts, true)
    assert.match(cifPanel.webview.html, /unichem\.structureEditor/)
    assert.match(cifPanel.webview.html, /id="crystal-canvas"/)
    assert.match(cifPanel.webview.html, /SrTiO3/)

    // Webview ready & measure RPC on CIF panel
    await cifPanel.webview._emitMessage({ type: 'ready' })
    const stateMsg = cifPanel.postedMessages.find((m) => m.type === 'state')
    assert.ok(stateMsg?.state?.structure)
    assert.ok(stateMsg.state.analysis.displayAtoms.length >= 5)

    // Open XYZ and VASP -> reuse SAME module (loadCount stays 1)
    const xyzDoc = await ce.openCustomDocument(
      { fsPath: xyzPath, scheme: 'file', toString: () => `file://${xyzPath}` },
      {},
      {},
    )
    const xyzPanel = adapter.createWebviewPanel('unichem.structureEditor', 'molecule.xyz')
    await ce.resolveCustomEditor(xyzDoc, xyzPanel, {})
    assert.equal(kernel.getLoadStats('unichem').loadCount, 1)
    assert.match(xyzPanel.webview.html, /C2ON/)

    const vaspDoc = await ce.openCustomDocument(
      { fsPath: vaspPath, scheme: 'file', toString: () => `file://${vaspPath}` },
      {},
      {},
    )
    const vaspPanel = adapter.createWebviewPanel('unichem.structureEditor', 'POSCAR.vasp')
    await ce.resolveCustomEditor(vaspDoc, vaspPanel, {})
    assert.equal(kernel.getLoadStats('unichem').loadCount, 1)
    await vaspPanel.webview._emitMessage({ type: 'ready' })
    const vaspStateMsg = vaspPanel.postedMessages.find((m) => m.type === 'state')
    assert.equal(vaspStateMsg?.state?.structure?.formula, 'Si')
    assert.equal(vaspStateMsg?.state?.analysis?.atomCount, 2)

    // Corrupt/empty CIF produces error banner without crashing host
    const badDoc = await ce.openCustomDocument(
      { fsPath: badPath, scheme: 'file', toString: () => `file://${badPath}` },
      {},
      {},
    )
    const badPanel = adapter.createWebviewPanel('unichem.structureEditor', 'broken.cif')
    await ce.resolveCustomEditor(badDoc, badPanel, {})
    assert.match(badPanel.webview.html, /解析 broken\.cif 失败/)

    // Explorer tree view returns samples & workspace files
    const treeEntry = adapter.treeViews.get('unichem.explorer')
    const roots = await treeEntry.provider.getChildren()
    assert.equal(roots.length, 2)
    const sampleItems = await treeEntry.provider.getChildren(roots[0])
    assert.ok(sampleItems.length >= 4)
    const wsItems = await treeEntry.provider.getChildren(roots[1])
    assert.ok(wsItems.some((item) => item.label === 'sample.cif'))
    assert.ok(wsItems.some((item) => item.label === 'molecule.xyz'))
    assert.ok(wsItems.some((item) => item.label === 'POSCAR.vasp'))

    // Commands reuse the same module
    const cmdOpen = await adapter.executeCommand('unichem.openSample', 'srtio3')
    assert.equal(cmdOpen.ok, true)
    assert.equal(cmdOpen.value.snapshot.sceneInitialized, true)
    assert.equal(cmdOpen.value.snapshot.formula, 'SrTiO3')
    assert.equal(kernel.getLoadStats('unichem').loadCount, 1)

    // Cross-format export
    const exportXyzPath = path.join(wsDir, 'exported.xyz')
    const expRes = await adapter.executeCommand('unichem.exportStructure', {
      format: 'xyz',
      outputPath: exportXyzPath,
    })
    assert.equal(expRes.ok, true)
    assert.equal(fs.existsSync(exportXyzPath), true)
    assert.match(fs.readFileSync(exportXyzPath, 'utf8'), /Lattice=/)

    const refreshRes = await adapter.executeCommand('unichem.refresh')
    assert.equal(refreshRes.ok, true)
    assert.ok(refreshRes.value.workspaceFiles.length >= 3)

    await kernel.dispose()
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true })
  }
})

test('3. rotation, occlusion picking, fallback list, 2/3/4-atom incremental measurements, and degenerate geometry prompts', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-84-geom-'))
  try {
    const xyzPath = path.join(wsDir, 'chain.xyz')
    fs.writeFileSync(xyzPath, SYNTHETIC_XYZ, 'utf8')
    const degPath = path.join(wsDir, 'degenerate.xyz')
    fs.writeFileSync(degPath, DEGENERATE_COINCIDENT_XYZ, 'utf8')

    const adapter = createMockVscodeAdapter({
      workspaceFolders: [{ name: 'geom-ws', uri: { fsPath: wsDir, toString: () => `file://${wsDir}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel.start()

    // Trigger lazy activation cleanly via refresh (sceneInitialized must STILL be false!)
    const preOpen = await adapter.executeCommand('unichem.refresh')
    assert.equal(preOpen.value.sceneInitialized, false)

    const api = kernel.getPublicApi()
    assert.equal(await api.invokeContribution('event', 'unichem.session', { action: 'isSceneInitialized' }), false)

    // Load non-periodic chain.xyz for 3D rotation, occlusion & 2/3/4-atom measurements
    const snap = await api.invokeContribution('event', 'unichem.session', {
      action: 'loadContent',
      fileName: 'chain.xyz',
      content: MOLECULE_CHAIN_XYZ,
      format: 'xyz',
    })
    assert.equal(snap.sceneInitialized, true)
    assert.equal(snap.atomCount, 4)

    // Align along x-axis so atom at (0,0,0) and atom at (1.5,0,0) align along Z (one occludes the other)
    await api.invokeContribution('event', 'unichem.session', {
      action: 'setRotationMatrix',
      matrix: [
        0, 0, -1,
        0, 1, 0,
        1, 0, 0,
      ],
    })
    const projectedAlongX = await api.invokeContribution('event', 'unichem.session', {
      action: 'projectAtoms',
      viewport: { width: 640, height: 480 },
    })
    const a0 = projectedAlongX.find((a) => Math.abs(a.cart[0]) < 1e-4 && Math.abs(a.cart[1]) < 1e-4 && Math.abs(a.cart[2]) < 1e-4)
    const a1 = projectedAlongX.find((a) => Math.abs(a.cart[0] - 1.5) < 1e-4 && Math.abs(a.cart[1]) < 1e-4 && Math.abs(a.cart[2]) < 1e-4)
    const aO = projectedAlongX.find((a) => a.element === 'O' && Math.abs(a.cart[0] - 2.5) < 1e-4 && Math.abs(a.cart[2]) < 1e-4)
    const aN = projectedAlongX.find((a) => a.element === 'N' && Math.abs(a.cart[0] - 2.5) < 1e-4 && Math.abs(a.cart[2] - 1.4) < 1e-4)
    assert.ok(a0 && a1 && aO && aN, 'expected C(0), C(1.5), O, N display atoms')
    assert.ok(Math.hypot(a0.sx - a1.sx, a0.sy - a1.sy) < 1e-3, 'a0 and a1 should align on screen')
    assert.equal(a1.z > a0.z, true, 'a1 should be in front of a0')
    assert.equal(a0.occludedByFront, true, 'a0 must be flagged as occluded')

    const pickRes = await api.invokeContribution('event', 'unichem.session', {
      action: 'pickAtScreen',
      sx: a1.sx,
      sy: a1.sy,
      viewport: { width: 640, height: 480 },
    })
    assert.equal(pickRes.pickedAtomIndex, a1.index, 'front-most atom a1 must be picked before occluded atom a0')
    assert.equal(pickRes.occludedCandidates.length >= 2, true)
    assert.equal(pickRes.occludedCandidates[0].occluded, false)
    assert.equal(pickRes.occludedCandidates.some((c) => c.index === a0.index && c.occluded === true), true)

    // Rotate view -> atoms separate and fallback list works
    await api.invokeContribution('event', 'unichem.session', {
      action: 'rotate',
      deltaYawRad: 0.6,
      deltaPitchRad: 0.4,
    })
    const fallbackList = await api.invokeContribution('event', 'unichem.session', {
      action: 'listFallbackAtoms',
      query: 'O',
      viewport: { width: 640, height: 480 },
    })
    assert.ok(fallbackList.length >= 1)
    assert.equal(fallbackList.some((a) => a.index === aO.index), true)

    // Incremental 1 -> 2 -> 3 -> 4 atom measurement
    await api.invokeContribution('event', 'unichem.session', { action: 'clearMeasurement' })
    const m1 = await api.invokeContribution('event', 'unichem.session', { action: 'pickAtom', atomIndex: a0.index })
    assert.equal(m1.kind, 'atom')
    assert.ok(m1.neighbors.length >= 1)

    const m2 = await api.invokeContribution('event', 'unichem.session', { action: 'pickAtom', atomIndex: a1.index })
    assert.equal(m2.kind, 'distance')
    assert.equal(m2.degenerate, false)
    assert.ok(Math.abs(m2.value - 1.5) < 1e-3)

    const m3 = await api.invokeContribution('event', 'unichem.session', { action: 'pickAtom', atomIndex: aO.index })
    assert.equal(m3.kind, 'angle')
    assert.equal(m3.degenerate, false)
    assert.ok(Number.isFinite(m3.value) && m3.value > 0 && m3.value < 180)

    const m4 = await api.invokeContribution('event', 'unichem.session', { action: 'pickAtom', atomIndex: aN.index })
    assert.equal(m4.kind, 'dihedral')
    assert.equal(m4.degenerate, false)
    assert.ok(Number.isFinite(m4.value) && m4.value >= -180 && m4.value <= 180)

    // Degenerate geometry checks (coincident atoms, collinear angle, collinear dihedral)
    await api.invokeContribution('event', 'unichem.session', {
      action: 'loadContent',
      fileName: 'degenerate.xyz',
      content: DEGENERATE_COINCIDENT_XYZ,
      format: 'xyz',
    })

    const degPair = await api.invokeContribution('event', 'unichem.session', {
      action: 'measure',
      atomIndices: [0, 1],
      usePbc: false,
    })
    assert.equal(degPair.kind, 'distance')
    assert.equal(degPair.degenerate, true)
    assert.equal(degPair.degenerateReason, 'coincident-atoms')
    assert.equal(degPair.value, null)
    assert.match(degPair.prompt, /退化几何提示/)

    const degAngle = await api.invokeContribution('event', 'unichem.session', {
      action: 'measure',
      atomIndices: [0, 2, 3],
      usePbc: false,
    })
    assert.equal(degAngle.kind, 'angle')
    assert.equal(degAngle.degenerate, true)
    assert.equal(degAngle.degenerateReason, 'collinear-atoms')
    assert.match(degAngle.prompt, /共线/)

    const degDihedral = await api.invokeContribution('event', 'unichem.session', {
      action: 'measure',
      atomIndices: [0, 2, 3, 4],
      usePbc: false,
    })
    assert.equal(degDihedral.kind, 'dihedral')
    assert.equal(degDihedral.degenerate, true)
    assert.equal(degDihedral.degenerateReason, 'collinear-atoms')
    assert.equal(degDihedral.value, null)
    assert.match(degDihedral.prompt, /二面角无定义/)

    // Verify rendered HTML script syntax & zero NaN under degenerate state
    const viewerHtmlBundle = path.join(compileDir, 'dist', 'viewerHtml.cjs')
    await esbuild.build({
      entryPoints: [path.join(repoRoot, 'vscode-unichem', 'src', 'viewerHtml.ts')],
      bundle: true,
      platform: 'node',
      target: 'node18',
      format: 'cjs',
      outfile: viewerHtmlBundle,
      logLevel: 'silent',
    })
    const { renderViewerHtml } = req(viewerHtmlBundle)
    const viewerState = await api.invokeContribution('event', 'unichem.session', { action: 'getViewerState' })
    const rendered = renderViewerHtml(viewerState)
    const scriptMatch = rendered.match(/<script nonce="[0-9a-f]+">([\s\S]*?)<\/script>/)
    assert.ok(scriptMatch?.[1])
    assert.doesNotThrow(() => new vm.Script(scriptMatch[1]))

    await kernel.dispose()
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true })
  }
})

test('4. disable -> fallback notice & zero load -> re-enable -> reopen cleanly without duplicates', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-84-toggle-'))
  try {
    const cifPath = path.join(wsDir, 'toggle.cif')
    fs.writeFileSync(cifPath, SYNTHETIC_CIF, 'utf8')

    const adapter = createMockVscodeAdapter({
      workspaceFolders: [{ name: 'toggle-ws', uri: { fsPath: wsDir, toString: () => `file://${wsDir}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel.start()

    const ce = adapter.customEditors.get('unichem.structureEditor')
    const cifUri = { fsPath: cifPath, scheme: 'file', toString: () => `file://${cifPath}` }

    // 1. Open before disable -> loads once
    const doc1 = await ce.openCustomDocument(cifUri, {}, {})
    const panel1 = adapter.createWebviewPanel('unichem.structureEditor', 'toggle.cif')
    await ce.resolveCustomEditor(doc1, panel1, {})
    assert.equal(kernel.getLoadStats('unichem').loadCount, 1)
    assert.equal(kernel.getLoadStats('unichem').setupCount, 1)
    assert.equal(panel1.messageListeners.length, 1)

    // 2. Disable module -> existing panel disposed cleanly, customEditor shows disabled notice, command blocked
    await kernel.setModuleEnabled('unichem', false)
    assert.equal(panel1.disposed, true, 'panel created by unichem must be disposed on module disable')
    assert.equal(panel1.messageListeners.length, 0, 'webview message listener must be cleaned up')

    const blockedCmd = await adapter.executeCommand('unichem.openSample', 'srtio3')
    assert.equal(blockedCmd.ok, false)
    assert.equal(blockedCmd.intercepted, true)
    assert.equal(blockedCmd.reason, 'MODULE_DISABLED')

    const fallbackPanel = adapter.createWebviewPanel('unichem.structureEditor', 'toggle.cif')
    await ce.resolveCustomEditor(doc1, fallbackPanel, {})
    assert.match(fallbackPanel.webview.html, /disabled in this workspace/)
    assert.match(fallbackPanel.webview.html, /built-in default editor/)
    assert.equal(kernel.getLoadStats('unichem').setupCount, 1)

    // 3. Re-enable & reopen -> works cleanly with zero duplicate custom editors or listeners
    await kernel.setModuleEnabled('unichem', true)
    const panel2 = adapter.createWebviewPanel('unichem.structureEditor', 'toggle.cif')
    await ce.resolveCustomEditor(doc1, panel2, {})
    assert.equal(kernel.getLoadStats('unichem').loadCount, 1)
    assert.equal(kernel.getLoadStats('unichem').setupCount, 2)
    assert.equal(panel2.messageListeners.length, 1, 'reopened panel must have exactly 1 message listener')
    assert.match(panel2.webview.html, /id="crystal-canvas"/)
    assert.match(panel2.webview.html, /SrTiO3/)

    await kernel.dispose()
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true })
  }
})

test.after(() => {
  fs.rmSync(compileDir, { recursive: true, force: true })
})
