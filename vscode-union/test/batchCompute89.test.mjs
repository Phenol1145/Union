import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSingleHostVsix } from '../scripts/build-vsix.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const unionDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(unionDir, '..')

const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-89-batch-compile-'))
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
const { createEngineHost } = await import(pathToFileURL(path.join(repoRoot, 'packages', 'engine-host', 'dist', 'index.js')).href)
const { createGateway } = await import(pathToFileURL(path.join(repoRoot, 'packages', 'unigateway', 'src', 'index.mjs')).href)
const { createEngineKernels } = await import(pathToFileURL(path.join(repoRoot, 'packages', 'uniengine', 'dist', 'kernels', 'index.js')).href)
const { KernelDatasetStore, createTensorPlugin, tensorManifest } = await import(pathToFileURL(path.join(repoRoot, 'packages', 'uniengine', 'dist', 'dataset', 'index.js')).href)
const { createLabResultsPlugin, labResultsManifest } = await import(pathToFileURL(path.join(repoRoot, 'packages', 'uniengine', 'dist', 'lab', 'index.js')).href)
const { TimeSubengine } = await import(pathToFileURL(path.join(repoRoot, 'packages', 'uniengine', 'dist', 'time', 'index.js')).href)
const { createFlowPlugin, flowManifest, javascriptFlow } = await import(pathToFileURL(path.join(repoRoot, 'packages', 'uniflowengine', 'src', 'index.mjs')).href)
const { createLabTasks } = await import(pathToFileURL(path.join(repoRoot, 'packages', 'gateway-client', 'dist', 'index.js')).href)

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
    onDidOpenTextDocument(listener) {
      openDocListeners.push(listener)
      return { dispose: () => {} }
    },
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
    async emitOpenTextDocument(doc) {
      for (const l of openDocListeners) {
        await l(doc)
      }
    },
  }
}

test('1. on-demand activation isolates unilab, unitime, unimanager and cleans panels on disable', async () => {
  const adapter = createMockVscodeAdapter({
    workspaceFolders: [{ name: 'ws-lazy', uri: { fsPath: '/tmp/ws-lazy', toString: () => 'file:///tmp/ws-lazy' } }],
  })
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()

  assert.deepEqual(kernel.getDiagnostics().activatedModules, [])
  assert.equal(kernel.getDiagnostics().startupSecretProbeCount, 0)

  // Activate only unilab via command
  const labRes = await adapter.executeCommand('unilab.openWorkbench')
  assert.equal(labRes.ok, true)
  assert.equal(kernel.getLoadStats('unilab').loadCount, 1)
  assert.equal(kernel.getLoadStats('unitime').loadCount, 0)
  assert.equal(kernel.getLoadStats('unimanager').loadCount, 0)
  assert.equal(adapter.openedPanels.length, 1)
  assert.equal(adapter.openedPanels[0].disposed, false)

  // Disable unilab -> panel disposed cleanly without affecting siblings
  await kernel.setModuleEnabled('unilab', false)
  assert.equal(adapter.openedPanels[0].disposed, true)
  assert.equal(kernel.isModuleActive('unilab'), false)

  // Trigger unitime via tree view
  const activitiesTree = await adapter.treeViews.get('unitime.activities').provider.getChildren()
  assert.ok(Array.isArray(activitiesTree) && activitiesTree.length > 0)
  assert.equal(kernel.getLoadStats('unitime').loadCount, 1)
  assert.equal(kernel.getLoadStats('unimanager').loadCount, 0)

  // Trigger unimanager via sidebar webview
  const mgrWv = { viewType: 'unimanager.sidebar', webview: { html: '', options: {} } }
  await adapter.webviewViews.get('unimanager.sidebar').resolveWebviewView(mgrWv, {}, {})
  assert.match(mgrWv.webview.html, /UniManager/)
  assert.equal(kernel.getLoadStats('unimanager').loadCount, 1)

  await kernel.dispose()
})

test('2. UniLab: pinned-revision execution via real FlowEngine (QuickJS), zero shell bypass, and deactivate/reopen reconciliation', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-89-lab-'))
  const stateDir = path.join(root, 'host-state')
  const store = new KernelDatasetStore(createEngineKernels({ vaultRoot: root, dbPath: path.join(root, 'data.sqlite') }))
  store.save('tables', 'book', {
    id: 'book',
    name: 'Batch Compute Cells',
    columns: [{ id: 'a', name: 'code' }],
    rows: [
      {
        id: 'r1',
        cells: { a: 'const x = 19; const y = 23; console.log("result", x + y)' },
        cellTypes: { a: { kind: 'code', language: 'javascript' } },
      },
      {
        id: 'r2',
        cells: { a: 'print("blocked-python")' },
        cellTypes: { a: { kind: 'code', language: 'python' } },
      },
    ],
  })

  const table = store.tensors.read('book')
  const jsCell = table.at(0, 0)
  const pyCell = table.at(1, 0)
  const jsRefRaw = table.ref(jsCell.id, 'pinned')
  const pyRefRaw = table.ref(pyCell.id, 'pinned')
  const jsRef = { ...jsRefRaw, revision: Number(jsRefRaw.revision), projectId: 'p-lab' }
  const pyRef = { ...pyRefRaw, revision: Number(pyRefRaw.revision), projectId: 'p-lab' }

  const actor = { userId: 'researcher', workspaceId: 'ws-lab-89', taskId: 'lab' }
  const approved = [flowManifest, tensorManifest, labResultsManifest]
  const audit = []
  const gateway = createGateway({
    approved,
    audit: (record) => audit.push(record),
    delegations: {
      'flow.runCell.v1': ['tensor.resolve.v1', 'lab.saveResult.v1'],
      'flow.reconcile.v1': ['lab.findResult.v1'],
    },
  })
  const dataEngine = createEngineHost({ gateway, approved, id: 'unidataengine' })
  const flowEngine = createEngineHost({ gateway, approved, id: 'uniflowengine' })

  t.after(async () => {
    await flowEngine.stop().catch(() => {})
    await dataEngine.stop().catch(() => {})
    gateway.close()
    store.kernels.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  })

  const allow = ({ tensorId, userId, taskId }) =>
    tensorId === 'book' && userId === actor.userId && taskId === actor.taskId
  await dataEngine.start([
    createTensorPlugin({ store, workspace: actor.workspaceId, authorize: allow }),
    createLabResultsPlugin({ store, workspace: actor.workspaceId, authorize: (req) => req.projectId === 'p-lab' && allow(req) }),
  ])
  await flowEngine.start([
    createFlowPlugin({
      dbPath: path.join(root, 'jobs.sqlite'),
      flows: { 'cell.book': javascriptFlow({ projectId: 'p-lab', tensorId: 'book', timeoutMs: 1500 }) },
    }),
  ])
  for (const manifest of approved) {
    for (const op of manifest.operations) {
      gateway.grant({ ...actor, id: op.id, operationId: op.id, permissions: op.permissions })
    }
  }

  const viewSession = gateway.open({ ...actor, entry: 'vscode' })
  const workerSession = gateway.open({ ...actor, entry: 'workflow' })
  const tasks = createLabTasks(viewSession)

  let flowOnline = true
  let submitCalls = 0
  let runCellCalls = 0
  const flowClient = {
    isAvailable: () => flowOnline,
    resolveTensor: ({ tensorId, elementId, revision }) =>
      viewSession.call({ ns: 'abstract.tensor', method: 'resolve', params: { tensorId, elementId, revision } }),
    submit: async (input) => {
      submitCalls += 1
      return tasks.submit({
        projectId: input.projectId,
        tensorId: input.flowId.replace(/^cell\./, ''),
        elementId: input.inputRef,
        revision: Number(input.revision),
        operationId: input.operationId,
      })
    },
    runCell: async (operationId) => {
      runCellCalls += 1
      return workerSession.call({ ns: 'flow', method: 'runCell', params: { operationId } })
    },
    status: (opId) => tasks.status(opId),
    cancel: (opId) => tasks.cancel(opId),
    reconcile: (opId) => tasks.reconcile(opId),
    findResult: (params) => tasks.result(params),
  }

  const wsFolder = { name: 'ws-lab-89', uri: { fsPath: '/tmp/ws-lab-89', toString: () => 'file:///tmp/ws-lab-89' } }
  const adapter1 = createMockVscodeAdapter({ workspaceFolders: [wsFolder] })
  const kernel1 = new SingleHostKernel({
    adapter: adapter1,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel1.start()
  await kernel1.activateModule('unilab', 'explicit')
  const api1 = kernel1.getPublicApi()

  await api1.invokeContribution('event', 'unilab.session', {
    action: 'configure',
    flowClient,
    stateDir,
    userId: actor.userId,
    workspaceId: actor.workspaceId,
    autoTriggerRunCell: true,
  })

  // 1) Preview NEVER executes code
  const preview = await api1.invokeContribution('event', 'unilab.session', {
    action: 'previewCell',
    cell: {
      ...jsRef,
      formatKind: 'code',
      language: 'javascript',
      sourcePreview: 'const x = 19; const y = 23; console.log("result", x + y)',
    },
  })
  assert.equal(preview.executed, false)
  assert.equal(preview.executableCandidate, true)
  assert.equal(submitCalls, 0)
  assert.equal(audit.length, 0)

  // 2) Negative: reject 'live' revision, unsupported language, non-code format, and local terminal bypass
  await assert.rejects(
    api1.invokeContribution('event', 'unilab.session', {
      action: 'runCell',
      cell: { ...jsRef, revision: 'live', formatKind: 'code', language: 'javascript' },
    }),
    (err) => err.code === 'PINNED_REVISION_REQUIRED',
  )
  await assert.rejects(
    api1.invokeContribution('event', 'unilab.session', {
      action: 'runCell',
      cell: { ...pyRef, formatKind: 'code', language: 'python' },
    }),
    (err) => err.code === 'UNSUPPORTED_LANGUAGE',
  )
  await assert.rejects(
    api1.invokeContribution('event', 'unilab.session', {
      action: 'runCell',
      cell: { ...jsRef, formatKind: 'markdown', language: 'javascript' },
    }),
    (err) => err.code === 'INVALID_INPUT',
  )
  await assert.rejects(
    api1.invokeContribution('command', 'unilab.localTerminal', 'node -e "process.exit(1)"'),
    (err) => err.code === 'FORBIDDEN',
  )
  await assert.rejects(
    api1.invokeContribution('event', 'unilab.session', {
      action: 'localTerminal',
      command: 'bash -c id',
    }),
    (err) => err.code === 'FORBIDDEN',
  )

  // 3) Positive: run pinned revision via FlowEngine (QuickJS)
  const opId = `lab-op-${randomUUID()}`
  const outcome = await api1.invokeContribution('event', 'unilab.session', {
    action: 'runCell',
    operationId: opId,
    cell: {
      ...jsRef,
      formatKind: 'code',
      language: 'javascript',
      sourcePreview: 'const x = 19; const y = 23; console.log("result", x + y)',
    },
  })
  assert.equal(outcome.operationId, opId)
  assert.equal(outcome.deduplicated, false)
  assert.equal(outcome.task.status, 'committed')
  assert.equal(outcome.output.stdout, 'result 42\n')
  assert.equal(submitCalls, 1)
  assert.equal(runCellCalls, 1)

  // Edited source differing from pinned revision is rejected before submission
  await assert.rejects(
    api1.invokeContribution('event', 'unilab.session', {
      action: 'runCell',
      cell: {
        ...jsRef,
        formatKind: 'code',
        language: 'javascript',
        sourcePreview: 'console.log("tampered")',
      },
    }),
    (err) => err.code === 'SOURCE_CHANGED',
  )

  const resolveCountBeforeReopen = audit.filter((e) => e.operationId === 'tensor.resolve.v1').length
  assert.ok(resolveCountBeforeReopen >= 1)

  // 4) Deactivate/dispose frontend host and reopen in a new SingleHostKernel -> reconcile by operationId without re-running!
  await kernel1.deactivateModule('unilab')
  await kernel1.dispose()

  const adapter2 = createMockVscodeAdapter({ workspaceFolders: [wsFolder] })
  const kernel2 = new SingleHostKernel({
    adapter: adapter2,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel2.start()
  await kernel2.activateModule('unilab', 'explicit')
  const api2 = kernel2.getPublicApi()

  await api2.invokeContribution('event', 'unilab.session', {
    action: 'configure',
    flowClient,
    stateDir,
    userId: actor.userId,
    workspaceId: actor.workspaceId,
  })

  const reconciled = await api2.invokeContribution('event', 'unilab.session', {
    action: 'reconcile',
    operationId: opId,
  })
  assert.equal(reconciled.source, 'flow-engine')
  assert.equal(reconciled.task.status, 'committed')
  assert.equal(reconciled.output.stdout, 'result 42\n')
  // Zero duplicate submissions or executions!
  assert.equal(submitCalls, 1)
  assert.equal(runCellCalls, 1)
  assert.equal(audit.filter((e) => e.operationId === 'tensor.resolve.v1').length, resolveCountBeforeReopen)

  // Duplicate submit with same operationId deduplicates without re-executing
  const dupSubmit = await api2.invokeContribution('event', 'unilab.session', {
    action: 'runCell',
    operationId: opId,
    cell: { ...jsRef, formatKind: 'code', language: 'javascript' },
  })
  assert.equal(dupSubmit.deduplicated, true)
  assert.equal(submitCalls, 1)
  assert.equal(runCellCalls, 1)

  // 5) Offline FlowEngine -> history readable offline, new execution strictly refused (no local bypass!)
  flowOnline = false
  const offlineReconcile = await api2.invokeContribution('event', 'unilab.session', {
    action: 'reconcile',
    operationId: opId,
  })
  assert.equal(offlineReconcile.offline, true)
  assert.equal(offlineReconcile.source, 'offline-mirror')
  assert.equal(offlineReconcile.output.stdout, 'result 42\n')

  await assert.rejects(
    api2.invokeContribution('event', 'unilab.session', {
      action: 'runCell',
      cell: { ...jsRef, formatKind: 'code', language: 'javascript' },
    }),
    (err) => err.code === 'FLOW_ENGINE_UNAVAILABLE',
  )

  await kernel2.dispose()
})

test('3. UniTime: multi-window single-settlement (settlementCount === 1, zero duplicate reward), timeout, cancel, and workspace switch', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-89-time-'))
  const stateDir = path.join(root, 'time-state')
  let nowMs = 1_750_000_000_000
  const kernels = createEngineKernels({ vaultRoot: root, dbPath: path.join(root, 'time.sqlite') })
  const timeEngine = new TimeSubengine({ db: kernels.db, vault: kernels.vault, now: () => nowMs })

  t.after(() => {
    kernels.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  })

  const rootAct = timeEngine.createActivity({ name: 'Union 2.1' }).activity
  let backendSettleCalls = 0
  const seenKeys = new Map()

  const sharedGateway = {
    isConnected: () => true,
    clockStart: async (params) => {
      const res = timeEngine.clockStart({
        mode: params.mode,
        activityId: rootAct.id,
        timetableId: params.timetableId,
        note: params.note,
      })
      return { active: res.active }
    },
    settleSegment: async (params) => {
      if (seenKeys.has(params.idempotencyKey)) {
        return seenKeys.get(params.idempotencyKey)
      }
      backendSettleCalls += 1
      await new Promise((r) => setTimeout(r, 15))
      const res = params.action === 'stop'
        ? { ...timeEngine.clockStop({ discard: params.discard }), finished: true }
        : timeEngine.clockNextSegment()
      seenKeys.set(params.idempotencyKey, res)
      return res
    },
  }

  const wsFolder = { name: 'ws-time-1', uri: { fsPath: '/tmp/ws-time-1', toString: () => 'file:///tmp/ws-time-1' } }
  const kernelA = new SingleHostKernel({
    adapter: createMockVscodeAdapter({ workspaceFolders: [wsFolder] }),
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  const kernelB = new SingleHostKernel({
    adapter: createMockVscodeAdapter({ workspaceFolders: [wsFolder] }),
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernelA.start()
  await kernelB.start()
  await kernelA.activateModule('unitime', 'explicit')
  await kernelB.activateModule('unitime', 'explicit')

  const apiA = kernelA.getPublicApi()
  const apiB = kernelB.getPublicApi()

  await apiA.invokeContribution('event', 'unitime.session', {
    action: 'configure',
    gatewayClient: sharedGateway,
    stateDir,
    userId: 'alice',
    workspaceId: 'ws-time-1',
    now: () => nowMs,
  })
  await apiB.invokeContribution('event', 'unitime.session', {
    action: 'configure',
    gatewayClient: sharedGateway,
    stateDir,
    userId: 'alice',
    workspaceId: 'ws-time-1',
    now: () => nowMs,
  })

  // Start pomodoro in Window A, recover exact same timer record in Window B
  const started = await apiA.invokeContribution('event', 'unitime.session', {
    action: 'startTimer',
    mode: 'plan',
    activityId: rootAct.id,
    timetableId: 'classic-pomodoro',
    sessionId: 'pom-89-shared',
  })
  await apiB.invokeContribution('event', 'unitime.session', {
    action: 'recoverTimerRecord',
    sessionId: 'pom-89-shared',
    active: started.active,
  })

  // Advance clock 25 minutes -> both windows trigger timeout settlement concurrently!
  nowMs += 25 * 60 * 1000
  const [resA, resB] = await Promise.all([
    apiA.invokeContribution('event', 'unitime.session', { action: 'checkTimeout', nowMs }),
    apiB.invokeContribution('event', 'unitime.session', { action: 'checkTimeout', nowMs }),
  ])

  assert.ok(resA && resB)
  const settledFlags = [resA.settled, resB.settled].filter(Boolean)
  assert.equal(settledFlags.length, 1, 'exactly one window must perform the settlement')
  assert.equal(resA.settlementCount, 1)
  assert.equal(resB.settlementCount, 1)
  assert.equal(resA.rewardCount, 1)
  assert.equal(resB.rewardCount, 1)
  assert.equal(backendSettleCalls, 1, 'backend settleSegment must only execute once across both windows')
  assert.equal(resA.entry.id, resB.entry.id)

  const entriesA = await apiA.invokeContribution('event', 'unitime.session', { action: 'listEntries' })
  const entriesB = await apiB.invokeContribution('event', 'unitime.session', { action: 'listEntries' })
  assert.equal(entriesA.length, 1)
  assert.equal(entriesB.length, 1)

  // Sequential duplicate attempt in Window B stays deduplicated
  const dupB = await apiB.invokeContribution('event', 'unitime.session', {
    action: 'settle',
    sessionId: 'pom-89-shared',
    settlementId: resA.settlementId,
    nowMs,
  })
  assert.equal(dupB.settled, false)
  assert.equal(dupB.deduplicated, true)
  assert.equal(dupB.settlementCount, 1)
  assert.equal(backendSettleCalls, 1)

  // Cancel test: start another session -> cancel in Window A -> zero reward & Window B cannot settle
  const started2 = await apiA.invokeContribution('event', 'unitime.session', {
    action: 'startTimer',
    mode: 'free',
    activityId: rootAct.id,
    sessionId: 'free-cancel-89',
  })
  await apiB.invokeContribution('event', 'unitime.session', {
    action: 'recoverTimerRecord',
    sessionId: 'free-cancel-89',
    active: started2.active,
  })
  nowMs += 120_000
  const cancelRes = await apiA.invokeContribution('event', 'unitime.session', {
    action: 'cancel',
    sessionId: 'free-cancel-89',
  })
  assert.equal(cancelRes.cancelled, true)
  assert.equal(cancelRes.settlementCount, 0)
  assert.equal(cancelRes.rewardCount, 0)
  assert.equal(cancelRes.entry, null)

  const afterCancelB = await apiB.invokeContribution('event', 'unitime.session', {
    action: 'settle',
    sessionId: 'free-cancel-89',
  })
  assert.equal(afterCancelB.cancelled, true)
  assert.equal(afterCancelB.settlementCount, 0)
  assert.equal(afterCancelB.entry, null)

  // Workspace switch isolates entries
  const ws2State = await apiA.invokeContribution('event', 'unitime.session', {
    action: 'switchWorkspace',
    workspaceId: 'ws-time-2',
  })
  assert.equal(ws2State.workspaceId, 'ws-time-2')
  assert.equal(ws2State.entries.length, 0)
  assert.equal(ws2State.active, null)

  await kernelA.dispose()
  await kernelB.dispose()
})

test('4. UniManager: conflict detection, milestone linking, offline history, credential/workspace isolation, and UniStorage missing prompt', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-89-mgr-'))
  const stateDir = path.join(root, 'mgr-state')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  let online = true
  const tasksDb = new Map([
    [
      'task-1',
      {
        id: 'task-1',
        workspaceId: 'ws-mgr-A',
        projectId: 'proj-1',
        projectKey: 'UNI',
        identifier: 'UNI-101',
        title: 'Migrate Compute Batch',
        descriptionMd: '',
        stateGroup: 'unstarted',
        stateName: 'Todo',
        priority: 'high',
        milestoneId: null,
        version: 1,
        canonicalHash: 'hash-task-v1',
        updatedAt: 1000,
      },
    ],
    [
      'task-wsB',
      {
        id: 'task-wsB',
        workspaceId: 'ws-mgr-B',
        projectId: 'proj-B',
        projectKey: 'OTH',
        identifier: 'OTH-1',
        title: 'Other Workspace Secret Task',
        descriptionMd: '',
        stateGroup: 'backlog',
        stateName: 'Backlog',
        priority: 'low',
        milestoneId: null,
        version: 1,
        canonicalHash: 'hash-oth-v1',
        updatedAt: 1000,
      },
    ],
  ])
  const milestonesDb = new Map([
    [
      'ms-1',
      {
        id: 'ms-1',
        workspaceId: 'ws-mgr-A',
        projectId: 'proj-1',
        projectKey: 'UNI',
        name: 'Union 2.1 Beta Gate',
        description: 'Wave 4 migration gate',
        status: 'planned',
        targetDate: '2026-12-30',
        gateCriteria: 'All 18 modules migrated',
        version: 1,
        canonicalHash: 'hash-ms-v1',
        updatedAt: 1000,
      },
    ],
  ])

  const gatewayClient = {
    isConnected: () => online,
    syncSnapshot: async ({ workspaceId }) => ({
      projectId: 'proj-1',
      projectKey: 'UNI',
      tasks: [...tasksDb.values()].filter((t) => t.workspaceId === workspaceId),
      milestones: [...milestonesDb.values()].filter((m) => m.workspaceId === workspaceId),
      syncedAt: Date.now(),
    }),
    getTask: async (id) => tasksDb.get(id) ?? null,
    getMilestone: async (id) => milestonesDb.get(id) ?? null,
    updateTask: async ({ taskId, patch }) => {
      const cur = tasksDb.get(taskId)
      const next = {
        ...cur,
        ...patch,
        version: cur.version + 1,
        canonicalHash: `hash-task-v${cur.version + 1}`,
        updatedAt: Date.now(),
      }
      tasksDb.set(taskId, next)
      return next
    },
    updateMilestone: async ({ milestoneId, patch }) => {
      const cur = milestonesDb.get(milestoneId)
      const next = {
        ...cur,
        ...patch,
        version: cur.version + 1,
        canonicalHash: `hash-ms-v${cur.version + 1}`,
        updatedAt: Date.now(),
      }
      milestonesDb.set(milestoneId, next)
      return next
    },
  }

  const wsFolderA = { name: 'ws-mgr-A', uri: { fsPath: '/tmp/ws-mgr-A', toString: () => 'file:///tmp/ws-mgr-A' } }
  const kernelA = new SingleHostKernel({
    adapter: createMockVscodeAdapter({ workspaceFolders: [wsFolderA] }),
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  const kernelB = new SingleHostKernel({
    adapter: createMockVscodeAdapter({ workspaceFolders: [wsFolderA] }),
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernelA.start()
  await kernelB.start()
  await kernelA.activateModule('unimanager', 'explicit')
  await kernelB.activateModule('unimanager', 'explicit')

  const apiA = kernelA.getPublicApi()
  const apiB = kernelB.getPublicApi()

  await apiA.invokeContribution('event', 'unimanager.session', {
    action: 'configure',
    gatewayClient,
    stateDir,
    userId: 'alice',
    workspaceId: 'ws-mgr-A',
  })
  await apiB.invokeContribution('event', 'unimanager.session', {
    action: 'configure',
    gatewayClient,
    stateDir,
    userId: 'bob',
    workspaceId: 'ws-mgr-A',
  })

  // 1) Sync & link task to milestone
  await apiA.invokeContribution('event', 'unimanager.session', { action: 'sync' })
  await apiB.invokeContribution('event', 'unimanager.session', { action: 'sync' })

  const linked = await apiA.invokeContribution('event', 'unimanager.session', {
    action: 'linkMilestone',
    taskId: 'task-1',
    milestoneId: 'ms-1',
    expectedVersion: 1,
  })
  assert.equal(linked.milestoneId, 'ms-1')
  assert.equal(linked.version, 2)

  // 2) Concurrent stale update in Window B (still on v1) -> STALE_EDIT_CONFLICT + draft preserved
  await assert.rejects(
    apiB.invokeContribution('event', 'unimanager.session', {
      action: 'updateTask',
      taskId: 'task-1',
      expectedVersion: 1,
      patch: { stateGroup: 'started', stateName: 'In Progress' },
    }),
    (err) => err.code === 'STALE_EDIT_CONFLICT',
  )
  const draftB = await apiB.invokeContribution('event', 'unimanager.session', {
    action: 'getPreservedDraft',
    entityKind: 'task',
    entityId: 'task-1',
  })
  assert.ok(draftB)
  assert.equal(draftB.baseVersion, 1)
  assert.equal(tasksDb.get('task-1').version, 2, 'remote must NOT be silently overwritten')

  // Milestone conflict check
  const updatedMs = await apiA.invokeContribution('event', 'unimanager.session', {
    action: 'updateMilestone',
    milestoneId: 'ms-1',
    expectedVersion: 1,
    patch: { status: 'in-progress' },
  })
  assert.equal(updatedMs.version, 2)

  await assert.rejects(
    apiB.invokeContribution('event', 'unimanager.session', {
      action: 'updateMilestone',
      milestoneId: 'ms-1',
      expectedVersion: 1,
      patch: { status: 'completed' },
    }),
    (err) => err.code === 'STALE_EDIT_CONFLICT',
  )

  // 3) Offline history readability + mutation rejection
  online = false
  const offlineSnap = await apiA.invokeContribution('event', 'unimanager.session', { action: 'getSnapshot' })
  assert.equal(offlineSnap.connected, false)
  assert.equal(offlineSnap.offlineReadOnly, true)
  assert.ok(offlineSnap.history.length >= 2)
  const offlineHist = await apiA.invokeContribution('event', 'unimanager.session', { action: 'listHistory' })
  assert.ok(offlineHist.some((h) => h.action === 'updateMilestone'))

  await assert.rejects(
    apiA.invokeContribution('event', 'unimanager.session', {
      action: 'updateTask',
      taskId: 'task-1',
      patch: { title: 'Offline edit' },
    }),
    (err) => err.code === 'OFFLINE_READ_ONLY',
  )

  // 4) Workspace & credential isolation
  online = true
  await assert.rejects(
    apiA.invokeContribution('event', 'unimanager.session', {
      action: 'updateTask',
      taskId: 'task-wsB',
      patch: { title: 'Cross-ws hijack' },
    }),
    (err) => err.code === 'FORBIDDEN',
  )
  await assert.rejects(
    apiA.invokeContribution('event', 'unimanager.session', {
      action: 'configure',
      adminToken: 'mgmt_secret_canary_999',
    }),
    (err) => err.code === 'FORBIDDEN',
  )
  await apiB.invokeContribution('event', 'unimanager.session', { action: 'revokeSession' })
  await assert.rejects(
    apiB.invokeContribution('event', 'unimanager.session', { action: 'getSnapshot' }),
    (err) => err.code === 'FORBIDDEN',
  )

  // 5) UniStorage availability discovery & understandable prompt when disabled (both active->disabled and persisted disabled)
  const adapterC = createMockVscodeAdapter({
    workspaceFolders: [wsFolderA],
    workspaceState: createMockMemento({ 'union.host.disabledModules': ['unistorage'] }),
  })
  const kernelC = new SingleHostKernel({
    adapter: adapterC,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernelC.start()
  const linkDisabled = await adapterC.executeCommand('unimanager.linkWorkspaceFolder')
  assert.equal(linkDisabled.ok, true)
  assert.equal(linkDisabled.value.uniStorageAvailable, false)
  assert.equal(linkDisabled.value.reasonCode, 'unistorage-disabled')
  assert.match(linkDisabled.value.prompt, /UniStorage/)
  assert.equal(linkDisabled.value.mountModes.length, 1)
  assert.equal(linkDisabled.value.mountModes[0].mode, 'external')
  assert.ok(adapterC.infos.some((m) => m.includes('UniStorage')))

  const linkForceStorage = await adapterC.executeCommand('unimanager.linkWorkspaceFolder', { mode: 'unistorage' })
  assert.equal(linkForceStorage.ok, true)
  assert.equal(linkForceStorage.value.ok, false)
  assert.equal(linkForceStorage.value.errorCode, 'UNISTORAGE_UNAVAILABLE')
  assert.match(linkForceStorage.value.prompt, /UniStorage/)

  // Re-enable unistorage -> now available via host capability registry; disable again after activation -> disabled prompt
  await kernelC.setModuleEnabled('unistorage', true)
  const linkEnabled = await adapterC.executeCommand('unimanager.linkWorkspaceFolder')
  assert.equal(linkEnabled.value.uniStorageAvailable, true)
  assert.equal(linkEnabled.value.reasonCode, 'ok')
  assert.equal(linkEnabled.value.mountModes.length, 2)

  await kernelC.activateModule('unistorage', 'explicit')
  await kernelC.setModuleEnabled('unistorage', false)
  const linkDisabledAfterActive = await adapterC.executeCommand('unimanager.linkWorkspaceFolder')
  assert.equal(linkDisabledAfterActive.value.uniStorageAvailable, false)
  assert.equal(linkDisabledAfterActive.value.reasonCode, 'unistorage-disabled')

  assert.equal(kernelA.getDiagnostics().startupSecretProbeCount, 0)
  assert.equal(kernelC.getDiagnostics().startupSecretProbeCount, 0)

  await kernelA.dispose()
  await kernelB.dispose()
  await kernelC.dispose()
})

test.after(() => {
  fs.rmSync(compileDir, { recursive: true, force: true })
})
