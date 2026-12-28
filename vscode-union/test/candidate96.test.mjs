import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSingleHostVsix, inspectSingleHostVsix } from '../scripts/build-vsix.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const unionDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(unionDir, '..')

const ALL_18_TRIGGER_COMMANDS = Object.freeze([
  ['uniagents', 'uniagents.openDashboard'],
  ['unianki', 'unianki.refresh'],
  ['unichem', 'unichem.openWorkbench'],
  ['unidata', 'unidataset.checkServer'],
  ['unidesign', 'unidesign.openStudio'],
  ['unidit', 'unidit.refreshVaultIndex'],
  ['uniidentity', 'uniidentity.openStudio'],
  ['unikeys', 'unikeys.openStudio'],
  ['unilab', 'unilab.openWorkbench'],
  ['unimanager', 'unimanager.openWorkbench'],
  ['unimap', 'unimap.open'],
  ['unimcp', 'uniconsole.open'],
  ['unioffice', 'unidoc.refreshOfficeWorkspace'],
  ['unipapers', 'unipapers.openPdfForAnnotation'],
  ['unisearch', 'unisearch.openBrowser'],
  ['uniskills', 'uniskills.openBrowser'],
  ['unistorage', 'unistorage.openWorkbench'],
  ['unitime', 'unitime.openWorkbench'],
])

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'union-96-unit-'))
const compileDirA = path.join(workRoot, 'compile-a')
const compileDirB = path.join(workRoot, 'compile-b')
await buildSingleHostVsix({ repoRoot, compileOnly: true, outDir: compileDirA })
await buildSingleHostVsix({ repoRoot, compileOnly: true, outDir: compileDirB })

const req = createRequire(path.join(repoRoot, 'package.json'))
const esbuild = req('esbuild')
const kernelBundlePath = path.join(compileDirA, 'dist', 'kernel.cjs')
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
  fs.readFileSync(path.join(compileDirA, 'dist', 'manifest-report.json'), 'utf8'),
)
const packageManifest = JSON.parse(
  fs.readFileSync(path.join(compileDirA, 'package.single-host.json'), 'utf8'),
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
  }
}

function createMockAdapter(options = {}) {
  const commands = new Map()
  const contexts = new Map()
  const duplicateCommands = []
  return {
    extensionId: 'union.union',
    version: '2.1.0',
    extensionPath: compileDirA,
    globalStoragePath: options.globalStoragePath ?? path.join(workRoot, `gs-${Math.random().toString(16).slice(2)}`),
    workspaceState: options.workspaceState ?? createMockMemento(),
    globalState: options.globalState ?? createMockMemento(),
    workspaceFolders: options.workspaceFolders ?? [
      { name: 'ws-96', uri: { fsPath: '/tmp/ws-96', toString: () => 'file:///tmp/ws-96' } },
    ],
    textDocuments: [],
    activeTextEditor: undefined,
    extensionsAll: [{ id: 'union.union', isActive: true, packageJSON: { version: '2.1.0' } }],
    commands,
    contexts,
    duplicateCommands,
    registerCommand(id, handler) {
      if (commands.has(id)) {
        duplicateCommands.push(id)
      }
      commands.set(id, handler)
      return { dispose: () => commands.delete(id) }
    },
    async executeCommand(id, ...args) {
      if (id === 'setContext') {
        contexts.set(String(args[0]), args[1])
        return undefined
      }
      if (id === 'vscode.openWith') return undefined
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
      const listeners = []
      const receivers = new Set()
      return {
        viewType,
        title,
        webview: {
          html: '', options: {},
          onDidReceiveMessage(listener) {
            receivers.add(listener)
            return { dispose: () => receivers.delete(listener) }
          },
          async postMessage() { return true },
        },
        onDidDispose(fn) {
          listeners.push(fn)
          return { dispose: () => {} }
        },
        dispose() {
          for (const l of listeners) l()
        },
      }
    },
    onDidOpenTextDocument: () => ({ dispose: () => {} }),
    onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
    onDidChangeWorkspaceFolders: () => ({ dispose: () => {} }),
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    showErrorMessage: async () => undefined,
  }
}

test('Node 18 extension host activates Cordis without SQLite or a global Promise shim', () => {
  execFileSync(process.execPath, ['--no-experimental-sqlite', '-e', `
    delete Promise.withResolvers
    const assert = require('node:assert/strict')
    const Module = require('node:module')
    const original = Module._load
    const handlers = new Map()
    const noop = () => ({ dispose() {} })
    const state = { get: (_, fallback) => fallback, update: async () => {} }
    const vscode = {
      extensions: { all: [] }, ViewColumn: { Active: -1 },
      commands: { registerCommand: (name, cb) => { handlers.set(name, cb); return noop() }, executeCommand: async () => {} },
      workspace: { textDocuments: [], onDidOpenTextDocument: noop, onDidChangeWorkspaceFolders: noop,
        getConfiguration: () => ({ get: state.get }) },
      window: { showErrorMessage: async () => {}, registerCustomEditorProvider: noop, registerWebviewViewProvider: noop, registerTreeDataProvider: noop,
        onDidChangeActiveTextEditor: noop, createTreeView: () => ({ ...noop(), onDidChangeVisibility: noop }),
        createWebviewPanel: () => ({ webview: {}, onDidDispose: noop, ...noop() }) },
    }
    Module._load = function(id, ...args) { return id === 'vscode' ? vscode : original.call(this, id, ...args) }
    const root = process.argv[1]
    const extension = require(root + '/dist/extension.js')
    ;(async () => {
      await extension.activate({ extensionPath: root, extension: { id: 'union.union', packageJSON: { version: '2.1.0' } },
        globalState: state, workspaceState: state, subscriptions: [] })
      const result = await handlers.get('uniagents.openDashboard')()
      assert.equal(result.ok, true, JSON.stringify(result))
      assert.equal(Promise.withResolvers, undefined)
      await extension.deactivate()
    })().catch(error => { console.error(error); process.exitCode = 1 })
  `, compileDirA], { stdio: 'pipe', timeout: 15000 })
})

test('1. reproducible single-host compile + offline VSIX build with notices, provenance & inventory parity', async () => {
  // Two independent compile-only runs produce byte-identical JS, manifest, and report outputs
  for (const rel of [
    'package.single-host.json',
    'dist/extension.js',
    'dist/manifest-report.json',
    ...ALL_18_TRIGGER_COMMANDS.map(([id]) => `dist/builtins/${id}.js`),
  ]) {
    assert.equal(
      sha256File(path.join(compileDirA, rel)),
      sha256File(path.join(compileDirB, rel)),
      `Non-deterministic build output for ${rel}`,
    )
  }

  const outDir = path.join(workRoot, 'vsix-out')
  const outVsix = path.join(outDir, 'union.union-2.1.0.vsix')
  const res = await buildSingleHostVsix({ repoRoot, outVsix, version: '2.1.0' })

  assert.equal(res.ok, true)
  assert.equal(res.extensionId, 'union.union')
  assert.equal(res.version, '2.1.0')
  assert.equal(res.vsceVersion, '3.9.2')
  assert.match(res.vsixSha256, /^[0-9a-f]{64}$/)
  assert.equal(res.builtinModules.length, 18)
  assert.equal(res.builtinDetails.length, 18)
  assert.equal(res.inspection.moduleCount, 18)
  assert.equal(res.inspection.noticesCount, 10)
  const repeat = await buildSingleHostVsix({repoRoot, outDir: path.join(workRoot, 'repeat-vsix')})
  assert.equal(repeat.vsixSha256, res.vsixSha256, 'identical release inputs must produce identical VSIX bytes')

  // Reconcile with the frozen v2 baseline after excluding the retired command and two menu entries
  for (const [k, delta] of Object.entries(res.reconciliation.deltas)) {
    assert.equal(delta, 0, `Expected zero inventory delta for ${k}, got ${delta}`)
  }

  // Provenance records pnpm-lock.yaml SHA-256 and v2-inventory.json payloadSha256
  assert.equal(res.provenance.lockfile.sha256, sha256File(path.join(repoRoot, 'pnpm-lock.yaml')))
  const inv = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'scripts', 'platform', 'single-host', 'v2-inventory.json'), 'utf8'),
  )
  assert.equal(res.provenance.inventory.payloadSha256, inv.payloadSha256)

  // SHA256SUMS and .sha256 match
  assert.equal(
    fs.readFileSync(`${outVsix}.sha256`, 'utf8'),
    `${res.vsixSha256}  union.union-2.1.0.vsix\n`,
  )
  assert.equal(
    fs.readFileSync(path.join(outDir, 'SHA256SUMS'), 'utf8'),
    `${res.vsixSha256}  union.union-2.1.0.vsix\n`,
  )

  const inspected = inspectSingleHostVsix(outVsix, '2.1.0')
  assert.equal(inspected.commands, 351)
  assert.equal(inspected.views, 33)
  assert.equal(inspected.customEditors, 8)
  assert.equal(inspected.languages, 14)
  assert.equal(inspected.grammars, 11)
})

test('2. negative VSIX inspection rejects missing notices, lockfile leak, node_modules bloat, and secret canary', () => {
  const validVsix = path.join(workRoot, 'vsix-out', 'union.union-2.1.0.vsix')
  const py = process.platform === 'win32' ? 'python' : 'python3'

  const mutateArchive = (mode, targetVsix) => {
    execFileSync(
      py,
      [
        '-I',
        '-B',
        '-c',
        `
import sys, zipfile
src, dst, mode = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(src, 'r') as zin, zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as zout:
    for info in zin.infolist():
        if mode == 'omit-notices' and info.filename.lower() == 'extension/third_party_notices.md':
            continue
        if mode == 'omit-builtin' and info.filename == 'extension/dist/builtins/unimap.js':
            continue
        zout.writestr(info, zin.read(info))
    if mode == 'leak-lockfile':
        zout.writestr('extension/pnpm-lock.yaml', 'lockfileVersion: 9.0\\n')
    elif mode == 'leak-node-modules':
        zout.writestr('extension/node_modules/evil/index.js', 'module.exports={}\\n')
    elif mode == 'leak-secret':
        zout.writestr('extension/readme.md', 'token=ghp_' + 'A'*36 + '\\n')
`,
        validVsix,
        targetVsix,
        mode,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
  }

  for (const mode of ['omit-notices', 'omit-builtin', 'leak-lockfile', 'leak-node-modules', 'leak-secret']) {
    const badPath = path.join(workRoot, `bad-${mode}.vsix`)
    mutateArchive(mode, badPath)
    assert.throws(() => inspectSingleHostVsix(badPath, '2.1.0'), `Expected inspectSingleHostVsix to reject ${mode}`)
  }
})

test('3. setModuleEnabled(false) updates frontendServices.modules immediately even before activation (#89/#90/#91 fix)', async () => {
  const adapter = createMockAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDirA, 'dist'),
  })
  await kernel.start()
  const api = kernel.getPublicApi()

  // Before activation: all 18 start registered & enabled=true
  for (const [shortId, cmdId] of ALL_18_TRIGGER_COMMANDS) {
    const canonicalId = `union.${shortId}`
    const before = api.frontendServices.modules.getModule(canonicalId)
    assert.equal(before?.state, 'registered', `${canonicalId} should start registered`)
    assert.equal(before?.enabled, true, `${canonicalId} should start enabled=true`)

    // Disable while NEVER activated yet
    await kernel.setModuleEnabled(shortId, false)
    assert.equal(kernel.isModuleEnabled(shortId), false)
    assert.equal(kernel.getLoadStats(canonicalId).loadCount, 0, `${canonicalId} must stay unloaded`)
    assert.equal(adapter.contexts.get(`union.module.${shortId}.disabled`), true)

    const afterDisable = api.frontendServices.modules.getModule(canonicalId)
    assert.equal(afterDisable?.state, 'disabled', `${canonicalId} must transition to disabled immediately`)
    assert.equal(afterDisable?.enabled, false, `union.capabilities.getModule(${canonicalId}).enabled must be false`)
    assert.equal(api.frontendServices.modules.hasCapability(canonicalId, 'view.render'), false)

    const blocked = await adapter.executeCommand(cmdId)
    assert.equal(blocked.ok, false)
    assert.equal(blocked.intercepted, true)
    assert.equal(blocked.reason, 'MODULE_DISABLED')
    assert.equal(kernel.getLoadStats(canonicalId).loadCount, 0)

    // Re-enable cleanly
    await kernel.setModuleEnabled(shortId, true)
    assert.equal(kernel.isModuleEnabled(shortId), true)
    assert.equal(adapter.contexts.get(`union.module.${shortId}.disabled`), false)
    const afterEnable = api.frontendServices.modules.getModule(canonicalId)
    assert.equal(afterEnable?.state, 'registered')
    assert.equal(afterEnable?.enabled, true)
  }

  await kernel.dispose()
})

test('4. all 18 real migrated builtins activate & deactivate individually and together with zero duplicates', async () => {
  // Part A: Individual activate + deactivate for each of the 18 modules in isolation
  for (const [shortId, cmdId] of ALL_18_TRIGGER_COMMANDS) {
    const adapter = createMockAdapter()
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDirA, 'dist'),
    })
    await kernel.start()
    assert.deepEqual(adapter.duplicateCommands, [], `Duplicate commands registered for ${shortId}`)

    const res = await adapter.executeCommand(cmdId)
    assert.equal(res.ok, true, `${shortId} command ${cmdId} failed: ${JSON.stringify(res)}`)
    assert.equal(res.moduleId, shortId)
    assert.equal(kernel.isModuleActive(shortId), true)
    assert.equal(kernel.getLoadStats(shortId).loadCount, 1)
    assert.equal(kernel.getLoadStats(shortId).setupCount, 1)

    const diagActive = kernel.getDiagnostics()
    assert.deepEqual(diagActive.activatedModules, [`union.${shortId}`])
    assert.equal(diagActive.totalLoadCount, 1)
    assert.equal(diagActive.failedModules.length, 0)

    const deactivated = await kernel.deactivateModule(shortId)
    assert.deepEqual(deactivated, [`union.${shortId}`])
    assert.equal(kernel.isModuleActive(shortId), false)
    assert.deepEqual(kernel.getDiagnostics().activatedModules, [])

    await kernel.dispose()
  }

  // Part B: Activate all 18 together in a single host, then deactivate & re-activate
  const adapter = createMockAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDirA, 'dist'),
  })
  await kernel.start()
  assert.deepEqual(adapter.duplicateCommands, [], 'Host startup must register zero duplicate commands')

  for (const [shortId, cmdId] of ALL_18_TRIGGER_COMMANDS) {
    const res = await adapter.executeCommand(cmdId)
    assert.equal(res.ok, true, `Co-activation failed for ${shortId} (${cmdId})`)
    assert.equal(kernel.getLoadStats(shortId).loadCount, 1)
    assert.equal(kernel.getLoadStats(shortId).setupCount, 1)
  }

  const coDiag = kernel.getDiagnostics()
  assert.equal(coDiag.activatedModules.length, 18)
  assert.equal(coDiag.loadedBuiltinFiles.length, 18)
  assert.equal(coDiag.totalLoadCount, 18)
  assert.equal(coDiag.totalSetupCount, 18)
  assert.equal(coDiag.failedModules.length, 0)
  assert.equal(coDiag.startupSecretProbeCount, 0)

  // Deactivate all 18
  for (const [shortId] of ALL_18_TRIGGER_COMMANDS) {
    await kernel.deactivateModule(shortId)
    assert.equal(kernel.isModuleActive(shortId), false)
  }
  assert.deepEqual(kernel.getDiagnostics().activatedModules, [])

  // Re-activate unimap cleanly after full teardown (cached bundle loadCount=1, setupCount=2)
  const reOpen = await adapter.executeCommand('unimap.open')
  assert.equal(reOpen.ok, true)
  assert.equal(kernel.isModuleActive('unimap'), true)
  assert.equal(kernel.getLoadStats('unimap').loadCount, 1)
  assert.equal(kernel.getLoadStats('unimap').setupCount, 2)

  await kernel.dispose()
})

test.after(() => {
  fs.rmSync(workRoot, { recursive: true, force: true })
})
