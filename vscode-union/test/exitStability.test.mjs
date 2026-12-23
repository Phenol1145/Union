import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSingleHostVsix } from '../scripts/build-vsix.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const unionDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(unionDir, '..')

const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-264-exit-compile-'))
const compileRes = await buildSingleHostVsix({
  repoRoot,
  compileOnly: true,
  outDir: compileDir,
})
assert.equal(compileRes.ok, true, 'Single-host extension compileOnly build must succeed')

const extensionEntryPath = path.join(compileDir, 'dist', 'extension.js')
assert.ok(fs.existsSync(extensionEntryPath), 'Compiled dist/extension.js must exist')

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

/**
 * Create an isolated fake UniGateway CLI link under `<fakeHome>/.union-vscode-gateway/link.json`.
 * Never touches the real user HOME or real CLI link.
 */
function createIsolatedBoundGateway(fakeHome, { workerScript }) {
  const realHome = fs.realpathSync(fakeHome)
  const payloadDir = path.join(realHome, 'gateway-payload')
  const runtimeDir = path.join(payloadDir, 'runtime')
  const binDir = path.join(payloadDir, 'bin')
  fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(binDir, { recursive: true, mode: 0o700 })

  const nodeWrapper = path.join(runtimeDir, 'node')
  fs.writeFileSync(
    nodeWrapper,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
    { mode: 0o700 },
  )
  const workerPath = path.join(binDir, 'unigateway-dynamic.mjs')
  fs.writeFileSync(workerPath, workerScript, { mode: 0o600 })

  const linkDir = path.join(realHome, '.union-vscode-gateway')
  fs.mkdirSync(linkDir, { recursive: true, mode: 0o700 })
  const linkFile = path.join(linkDir, 'link.json')
  fs.writeFileSync(
    linkFile,
    JSON.stringify({
      protocol: 1,
      payload: payloadDir,
      runtime: sha256File(nodeWrapper),
      worker: sha256File(workerPath),
    }),
    { mode: 0o600 },
  )
  return { linkFile, payloadDir, nodeWrapper, workerPath }
}

/**
 * Isolated child-process harness that loads the real compiled `dist/extension.js`
 * against a synthetic `vscode` module (including synthetic in-memory SecretStorage),
 * runs a scenario, and exits naturally WITHOUT `process.exit()` so any leaked timer,
 * socket, or child handle would keep the process alive and fail the timeout check.
 */
const HARNESS_SCRIPT = String.raw`
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')

const cfg = JSON.parse(process.env.UNION_EXIT_TEST_CONFIG)
const unhandledRejections = []
const uncaughtExceptions = []
process.on('unhandledRejection', (reason) => {
  unhandledRejections.push(String(reason?.stack || reason))
})
process.on('uncaughtException', (err) => {
  uncaughtExceptions.push(String(err?.stack || err))
})

// Synthetic in-memory SecretStorage & Memento (never touches system keychain)
function createMockMemento() {
  const store = new Map()
  return {
    keys: () => [...store.keys()],
    get: (k, def) => (store.has(k) ? store.get(k) : def),
    update: async (k, v) => {
      if (v === undefined) store.delete(k)
      else store.set(k, v)
    },
  }
}

const secretAccessLog = []
function createMockSecretStorage() {
  const store = new Map()
  return {
    async get(key) {
      secretAccessLog.push({ op: 'get', key })
      return store.get(key)
    },
    async store(key, value) {
      secretAccessLog.push({ op: 'store', key })
      store.set(key, value)
    },
    async delete(key) {
      secretAccessLog.push({ op: 'delete', key })
      store.delete(key)
    },
    onDidChange: () => ({ dispose() {} }),
  }
}

const commands = new Map()
const openDocListeners = []
const changeDocListeners = []
const saveDocListeners = []
const closeDocListeners = []
const activeEditorListeners = []
const wsFolderListeners = []

const mockVscode = {
  ViewColumn: { Active: 1 },
  Uri: {
    parse: (raw) => ({ scheme: 'file', fsPath: String(raw).replace(/^file:\/\//, ''), toString: () => String(raw) }),
    file: (fsPath) => ({ scheme: 'file', fsPath, toString: () => 'file://' + fsPath }),
  },
  workspace: {
    workspaceFolders: cfg.workspaceDir
      ? [{ name: 'isolated-ws', uri: { scheme: 'file', fsPath: cfg.workspaceDir, toString: () => 'file://' + cfg.workspaceDir } }]
      : [],
    textDocuments: [],
    onDidOpenTextDocument: (fn) => { openDocListeners.push(fn); return { dispose: () => {} } },
    onDidChangeTextDocument: (fn) => { changeDocListeners.push(fn); return { dispose: () => {} } },
    onDidSaveTextDocument: (fn) => { saveDocListeners.push(fn); return { dispose: () => {} } },
    onDidCloseTextDocument: (fn) => { closeDocListeners.push(fn); return { dispose: () => {} } },
    onDidChangeWorkspaceFolders: (fn) => { wsFolderListeners.push(fn); return { dispose: () => {} } },
    getConfiguration: () => ({ get: () => undefined }),
  },
  window: {
    activeTextEditor: undefined,
    registerWebviewViewProvider: () => ({ dispose: () => {} }),
    registerTreeDataProvider: () => ({ dispose: () => {} }),
    createTreeView: () => ({
      visible: false,
      onDidChangeVisibility: () => ({ dispose: () => {} }),
      dispose: () => {},
    }),
    registerCustomEditorProvider: () => ({ dispose: () => {} }),
    createWebviewPanel: (viewType, title) => ({
      viewType,
      title,
      webview: { html: '', options: {} },
      onDidDispose: () => ({ dispose: () => {} }),
      dispose: () => {},
    }),
    onDidChangeActiveTextEditor: (fn) => { activeEditorListeners.push(fn); return { dispose: () => {} } },
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    showErrorMessage: async () => undefined,
  },
  commands: {
    registerCommand: (id, fn) => {
      commands.set(id, fn)
      return { dispose: () => commands.delete(id) }
    },
    executeCommand: async (id, ...args) => {
      if (id === 'setContext') return undefined
      const fn = commands.get(id)
      return fn ? fn(...args) : undefined
    },
  },
  extensions: {
    all: [{ id: 'union.union', isActive: true, packageJSON: { version: '2.1.0' } }],
  },
}

const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return mockVscode
  return origLoad.apply(this, arguments)
}

const ext = require(cfg.extensionEntryPath)

function makeContext() {
  return {
    extension: { id: 'union.union', packageJSON: { version: '2.1.0' } },
    extensionPath: cfg.compileDir,
    globalStorageUri: { fsPath: cfg.globalStorageDir },
    workspaceState: createMockMemento(),
    globalState: createMockMemento(),
    secrets: createMockSecretStorage(),
    subscriptions: [],
  }
}

async function runScenario() {
  const report = { scenario: cfg.scenario, details: {} }
  const ctx = makeContext()

  if (cfg.scenario === 'empty') {
    const api = await ext.activate(ctx)
    const diag = api.getDiagnostics()
    assert.deepEqual(diag.activatedModules, [])
    assert.equal(diag.totalLoadCount, 0)
    assert.equal(diag.startupSecretProbeCount, 0)
    assert.equal(secretAccessLog.length, 0)
    // Idempotent & concurrent deactivate
    await Promise.all([ext.deactivate(), ext.deactivate()])
    // Disposing subscriptions after deactivate is a safe no-op
    for (const d of ctx.subscriptions) d.dispose()
    await ext.deactivate()
    report.details = {
      activatedModules: diag.activatedModules.length,
      secretAccessCount: secretAccessLog.length,
      activeGatewayProcs: ext.getActiveDynamicGatewayProcessCount(),
    }
  } else if (cfg.scenario === 'single-vsix') {
    const api = await ext.activate(ctx)
    await api.activateModule('union.unimap', 'test:exit')
    await api.activateModule('union.unidit', 'test:exit')
    await api.activateModule('union.unistorage', 'test:exit')

    // Register a slow async onDispose hook to verify out-of-order subscription disposal
    // does NOT cause deactivate() to return prematurely before cleanup completes.
    let asyncCleanupFinished = false
    api.registerSubplugin({
      manifest: {
        schemaVersion: 1,
        id: 'test.exit.async-cleanup',
        version: '1.0.0',
        apiVersion: 1,
        boundary: 'builtin',
        dependencies: {},
        capabilities: ['view.render'],
        optionalCapabilities: [],
        resourceRoot: 'modules/unimap',
        activationTriggers: ['command:test.exit.async'],
      },
      load: async () => ({
        setup: (subApi) => {
          subApi.onDispose(async () => {
            await new Promise((r) => setTimeout(r, 60))
            asyncCleanupFinished = true
          })
        },
      }),
    })
    await api.activateModule('test.exit.async-cleanup', 'test:exit')

    // Simulate VS Code 1.85 disposing context.subscriptions BEFORE awaiting deactivate()
    for (const d of ctx.subscriptions) d.dispose()
    await ext.deactivate()
    assert.equal(asyncCleanupFinished, true, 'deactivate() must await in-flight async disposal even if subscriptions disposed first')

    // Verify bounded timeout when a module hangs during dispose
    const ctx2 = makeContext()
    const api2 = await ext.activate(ctx2)
    api2.registerSubplugin({
      manifest: {
        schemaVersion: 1,
        id: 'test.exit.hung-cleanup',
        version: '1.0.0',
        apiVersion: 1,
        boundary: 'builtin',
        dependencies: {},
        capabilities: ['view.render'],
        optionalCapabilities: [],
        resourceRoot: 'modules/unimap',
        activationTriggers: ['command:test.exit.hung'],
      },
      load: async () => ({
        setup: (subApi) => {
          subApi.onDispose(() => new Promise(() => {})) // intentionally never resolves
        },
      }),
    })
    await api2.activateModule('test.exit.hung-cleanup', 'test:exit')
    const t0 = Date.now()
    await ext.deactivate({ timeoutMs: 120 })
    const elapsedMs = Date.now() - t0
    assert.ok(elapsedMs < 1500, 'bounded deactivate() must not hang on stuck onDispose: elapsed=' + elapsedMs)

    report.details = {
      asyncCleanupFinished,
      boundedDeactivateMs: elapsedMs,
      activeGatewayProcs: ext.getActiveDynamicGatewayProcessCount(),
    }
  } else if (cfg.scenario === 'unbound-dynamic') {
    const api = await ext.activate(ctx)
    const dynDir = path.join(cfg.globalStorageDir, 'dynamic-views')
    assert.equal(fs.existsSync(dynDir), false, 'unbound host must not create dynamic-views directory on activate')
    const listed = await mockVscode.commands.executeCommand('union.dynamicViews.list')
    assert.deepEqual(listed, [])
    await ext.deactivate()
    assert.equal(fs.existsSync(dynDir), false)
    report.details = {
      dynamicDirCreated: fs.existsSync(dynDir),
      activeGatewayProcs: ext.getActiveDynamicGatewayProcessCount(),
    }
  } else if (cfg.scenario === 'bound-dynamic') {
    const dynRoot = path.join(cfg.globalStorageDir, 'dynamic-views')
    if (cfg.mode === 'ok') {
      fs.mkdirSync(dynRoot, { recursive: true })
      await ext.activate(ctx)
      const listed = await mockVscode.commands.executeCommand('union.dynamicViews.list')
      assert.deepEqual(listed, [])
      await ext.deactivate()
      report.details = {
        replyOk: true,
        activeGatewayProcs: ext.getActiveDynamicGatewayProcessCount(),
      }
    } else if (cfg.mode === 'inflight-abort') {
      // Activate BEFORE creating dynamic-views so activate() does not block on the hung worker,
      // then create dynamic-views and trigger union.dynamicViews.list to spawn the hung worker.
      await ext.activate(ctx)
      fs.mkdirSync(dynRoot, { recursive: true })
      const pidFile = path.join(cfg.globalStorageDir, 'worker.pid')
      const inflight = mockVscode.commands.executeCommand('union.dynamicViews.list').catch((err) => ({
        rejected: true,
        code: err?.code,
        message: String(err?.message || err),
      }))
      const deadline = Date.now() + 5000
      while (!fs.existsSync(pidFile) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25))
      }
      assert.ok(fs.existsSync(pidFile), 'hung worker should have started and written pidFile')
      const workerPid = Number(fs.readFileSync(pidFile, 'utf8').trim())
      assert.ok(Number.isInteger(workerPid) && workerPid > 0)
      assert.equal(ext.getActiveDynamicGatewayProcessCount(), 1)

      const t0 = Date.now()
      await ext.deactivate({ timeoutMs: 800 })
      const teardownMs = Date.now() - t0
      const res = await inflight
      assert.equal(res.rejected, true)
      assert.equal(res.code, 'CANCELLED')
      assert.equal(ext.getActiveDynamicGatewayProcessCount(), 0)
      report.details = {
        workerPid,
        teardownMs,
        inflightCode: res.code,
        activeGatewayProcs: ext.getActiveDynamicGatewayProcessCount(),
      }
    }
  } else if (cfg.scenario === 'save-and-recover') {
    const savedFile = path.join(cfg.workspaceDir, 'saved-note.md')
    const draftFile = path.join(cfg.workspaceDir, 'unsaved-draft.md')
    fs.writeFileSync(savedFile, '# Initial\n', 'utf8')
    fs.writeFileSync(draftFile, '# Original Disk\n', 'utf8')

    // Phase 1: pre-close clean save + unsaved dirty doc flushed on deactivate
    const api1 = await ext.activate(ctx)
    await api1.activateModule('union.unidit', 'test:exit')
    const { bus, documents } = api1.frontendServices

    const savedDoc = bus.openDocument({
      uri: 'file://' + savedFile,
      fsPath: savedFile,
      scheme: 'file',
      languageId: 'markdown',
      ownerModuleId: 'union.unidit',
      content: '# Initial\n',
    })
    documents.stageDocumentDraft({
      moduleId: 'union.unidit',
      docKey: savedDoc.docKey,
      content: '# Saved Before Close\n',
    })
    const saveRes = await documents.saveDocument({
      moduleId: 'union.unidit',
      docKey: savedDoc.docKey,
      persist: async ({ content }) => {
        fs.writeFileSync(savedFile, content, 'utf8')
        return { revision: 'rev-saved-1' }
      },
    })
    assert.equal(saveRes.ok, true)
    assert.equal(saveRes.draftPreserved, false)

    // Unsaved dirty document (never saved to disk, only modified in bus)
    const dirtyDoc = bus.openDocument({
      uri: 'file://' + draftFile,
      fsPath: draftFile,
      scheme: 'file',
      languageId: 'markdown',
      ownerModuleId: 'union.unidit',
      content: '# Original Disk\n',
    })
    bus.updateDocument(dirtyDoc.docKey, {
      content: '# Unsaved Local Edit Before Crash/Close\n',
      dirty: true,
    })

    // Deactivate must flush dirty document draft and preserve saved file
    await ext.deactivate()
    assert.equal(fs.readFileSync(savedFile, 'utf8'), '# Saved Before Close\n')
    assert.equal(fs.readFileSync(draftFile, 'utf8'), '# Original Disk\n')

    // Phase 2: clean restart in fresh context against same globalStorageDir
    const ctx2 = makeContext()
    const api2 = await ext.activate(ctx2)
    const recoveredList = api2.frontendServices.drafts.listRecoverableDrafts({
      workspaceId: dirtyDoc.workspaceId,
    })
    assert.equal(recoveredList.length, 1, 'Expected exactly 1 recoverable draft for unsaved dirty doc')
    const recovered = api2.frontendServices.drafts.recoverDraft({
      workspaceId: dirtyDoc.workspaceId,
      docKey: dirtyDoc.docKey,
      moduleId: 'union.unidit',
      kind: 'document',
    })
    assert.equal(recovered?.payload?.content, '# Unsaved Local Edit Before Crash/Close\n')
    await ext.deactivate()

    report.details = {
      savedFileIntact: fs.readFileSync(savedFile, 'utf8') === '# Saved Before Close\n',
      recoveredCount: recoveredList.length,
      recoveredContentMatches: recovered?.payload?.content === '# Unsaved Local Edit Before Crash/Close\n',
      activeGatewayProcs: ext.getActiveDynamicGatewayProcessCount(),
    }
  } else {
    throw new Error('Unknown scenario: ' + cfg.scenario)
  }

  report.unhandledRejections = unhandledRejections
  report.uncaughtExceptions = uncaughtExceptions
  fs.writeFileSync(cfg.reportPath, JSON.stringify(report, null, 2))
}

runScenario().catch((err) => {
  fs.writeFileSync(
    cfg.reportPath,
    JSON.stringify({
      scenario: cfg.scenario,
      error: String(err?.stack || err),
      unhandledRejections,
      uncaughtExceptions,
    }, null, 2),
  )
  process.exitCode = 1
})
`

function runIsolatedSubprocess({ scenario, mode, homeDir, workspaceDir, globalStorageDir, timeoutMs = 15_000 }) {
  const reportPath = path.join(globalStorageDir, `report-${scenario}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`)
  const env = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    UNION_EXIT_TEST_CONFIG: JSON.stringify({
      scenario,
      mode,
      compileDir,
      extensionEntryPath,
      workspaceDir,
      globalStorageDir,
      reportPath,
    }),
  }
  const res = spawnSync(process.execPath, ['-e', HARNESS_SCRIPT], {
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
  })
  const report = fs.existsSync(reportPath)
    ? JSON.parse(fs.readFileSync(reportPath, 'utf8'))
    : null
  return { res, report }
}

test('exitStability: empty host repeated activate/deactivate exits cleanly with zero secret probes', () => {
  for (let i = 0; i < 3; i++) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `union-264-empty-${i}-`))
    const homeDir = path.join(root, 'home')
    const globalStorageDir = path.join(root, 'global-storage')
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(globalStorageDir, { recursive: true })
    try {
      const { res, report } = runIsolatedSubprocess({
        scenario: 'empty',
        homeDir,
        globalStorageDir,
      })
      assert.equal(res.status, 0, `empty run ${i} failed: stderr=${res.stderr} report=${JSON.stringify(report)}`)
      assert.equal(res.signal, null)
      assert.deepEqual(report.unhandledRejections, [])
      assert.deepEqual(report.uncaughtExceptions, [])
      assert.equal(report.details.activatedModules, 0)
      assert.equal(report.details.secretAccessCount, 0)
      assert.equal(report.details.activeGatewayProcs, 0)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
})

test('exitStability: single-VSIX host awaits out-of-order subscription teardown and bounds hung dispose', () => {
  for (let i = 0; i < 3; i++) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `union-264-single-${i}-`))
    const homeDir = path.join(root, 'home')
    const workspaceDir = path.join(root, 'ws')
    const globalStorageDir = path.join(root, 'global-storage')
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(workspaceDir, { recursive: true })
    fs.mkdirSync(globalStorageDir, { recursive: true })
    try {
      const { res, report } = runIsolatedSubprocess({
        scenario: 'single-vsix',
        homeDir,
        workspaceDir,
        globalStorageDir,
      })
      assert.equal(res.status, 0, `single-vsix run ${i} failed: stderr=${res.stderr} report=${JSON.stringify(report)}`)
      assert.equal(res.signal, null)
      assert.deepEqual(report.unhandledRejections, [])
      assert.deepEqual(report.uncaughtExceptions, [])
      assert.equal(report.details.asyncCleanupFinished, true)
      assert.ok(report.details.boundedDeactivateMs < 1500)
      assert.equal(report.details.activeGatewayProcs, 0)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
})

test('exitStability: unbound dynamic state exits cleanly without creating registry', () => {
  for (let i = 0; i < 2; i++) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `union-264-unbound-${i}-`))
    const homeDir = path.join(root, 'home')
    const workspaceDir = path.join(root, 'ws')
    const globalStorageDir = path.join(root, 'global-storage')
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(workspaceDir, { recursive: true })
    fs.mkdirSync(globalStorageDir, { recursive: true })
    try {
      const { res, report } = runIsolatedSubprocess({
        scenario: 'unbound-dynamic',
        homeDir,
        workspaceDir,
        globalStorageDir,
      })
      assert.equal(res.status, 0, `unbound run ${i} failed: stderr=${res.stderr} report=${JSON.stringify(report)}`)
      assert.equal(res.signal, null)
      assert.deepEqual(report.unhandledRejections, [])
      assert.deepEqual(report.uncaughtExceptions, [])
      assert.equal(report.details.dynamicDirCreated, false)
      assert.equal(report.details.activeGatewayProcs, 0)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
})

test('exitStability: bound dynamic CLI state exits cleanly and terminates in-flight hung workers on deactivate', () => {
  // 1. Healthy bound dynamic worker
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-264-bound-ok-'))
    const homeDir = path.join(root, 'home')
    const workspaceDir = path.join(root, 'ws')
    const globalStorageDir = path.join(root, 'global-storage')
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(workspaceDir, { recursive: true })
    fs.mkdirSync(globalStorageDir, { recursive: true })
    try {
      createIsolatedBoundGateway(homeDir, {
        workerScript: `
let data = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (c) => { data += c })
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify({
    protocol: 1,
    ok: true,
    entries: [],
    recovery: { restored: false },
    retained: [],
  }))
})
`,
      })
      const { res, report } = runIsolatedSubprocess({
        scenario: 'bound-dynamic',
        mode: 'ok',
        homeDir,
        workspaceDir,
        globalStorageDir,
      })
      assert.equal(res.status, 0, `bound ok failed: stderr=${res.stderr} report=${JSON.stringify(report)}`)
      assert.equal(res.signal, null)
      assert.deepEqual(report.unhandledRejections, [])
      assert.deepEqual(report.uncaughtExceptions, [])
      assert.equal(report.details.replyOk, true)
      assert.equal(report.details.activeGatewayProcs, 0)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }

  // 2. In-flight hung bound dynamic worker terminated by deactivate()
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-264-bound-abort-'))
    const homeDir = path.join(root, 'home')
    const workspaceDir = path.join(root, 'ws')
    const globalStorageDir = path.join(root, 'global-storage')
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(workspaceDir, { recursive: true })
    fs.mkdirSync(globalStorageDir, { recursive: true })
    try {
      const pidFile = path.join(globalStorageDir, 'worker.pid')
      createIsolatedBoundGateway(homeDir, {
        workerScript: `
import fs from 'node:fs'
let data = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (c) => { data += c })
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), 'utf8')
  setTimeout(() => {
    process.stdout.write(JSON.stringify({ protocol: 1, ok: true, entries: [], recovery: { restored: false }, retained: [] }))
  }, 30_000)
})
`,
      })
      const { res, report } = runIsolatedSubprocess({
        scenario: 'bound-dynamic',
        mode: 'inflight-abort',
        homeDir,
        workspaceDir,
        globalStorageDir,
      })
      assert.equal(res.status, 0, `bound abort failed: stderr=${res.stderr} report=${JSON.stringify(report)}`)
      assert.equal(res.signal, null)
      assert.deepEqual(report.unhandledRejections, [])
      assert.deepEqual(report.uncaughtExceptions, [])
      assert.equal(report.details.inflightCode, 'CANCELLED')
      assert.equal(report.details.activeGatewayProcs, 0)
      assert.ok(report.details.teardownMs < 2000, `Expected prompt worker termination, got ${report.details.teardownMs}ms`)
      assert.equal(isPidAlive(report.details.workerPid), false, 'Hung dynamic worker PID must not linger after deactivate()')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
})

test('exitStability: pre-close save intact, dirty document draft flushed on teardown, and recovered on clean restart', () => {
  for (let i = 0; i < 2; i++) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `union-264-recover-${i}-`))
    const homeDir = path.join(root, 'home')
    const workspaceDir = path.join(root, 'ws')
    const globalStorageDir = path.join(root, 'global-storage')
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(workspaceDir, { recursive: true })
    fs.mkdirSync(globalStorageDir, { recursive: true })
    try {
      const { res, report } = runIsolatedSubprocess({
        scenario: 'save-and-recover',
        homeDir,
        workspaceDir,
        globalStorageDir,
      })
      assert.equal(res.status, 0, `save-and-recover run ${i} failed: stderr=${res.stderr} report=${JSON.stringify(report)}`)
      assert.equal(res.signal, null)
      assert.deepEqual(report.unhandledRejections, [])
      assert.deepEqual(report.uncaughtExceptions, [])
      assert.equal(report.details.savedFileIntact, true)
      assert.equal(report.details.recoveredCount, 1)
      assert.equal(report.details.recoveredContentMatches, true)
      assert.equal(report.details.activeGatewayProcs, 0)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
})

test.after(() => {
  fs.rmSync(compileDir, { recursive: true, force: true })
})
