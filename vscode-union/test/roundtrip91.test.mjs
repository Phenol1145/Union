import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import { Socket } from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSingleHostVsix } from '../scripts/build-vsix.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const unionDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(unionDir, '..')

const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-91-compile-'))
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
const { startUniEngineServer } = await import(
  pathToFileURL(path.join(repoRoot, 'packages', 'uniengine', 'dist', 'gateway', 'server.js')).href
)
const { compileUnique, openUnique } = await import(
  pathToFileURL(path.join(repoRoot, 'packages', 'uniengine', 'dist', 'abstract', 'unique', 'index.js')).href
)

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
    getConfiguration(section) {
      const serverUrl = options.serverUrl
      return {
        get(key) {
          if (
            key === 'serverUrl' &&
            serverUrl &&
            ['unistorage', 'unidata', 'unidataset', 'unimap', 'unidit'].includes(section)
          ) {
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
      let revealCount = 0
      const panel = {
        viewType,
        title,
        postedMessages,
        messageListeners,
        get revealCount() {
          return revealCount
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
            postedMessages.push(msg)
            return true
          },
        },
        onDidDispose(listener) {
          disposeListeners.push(listener)
          return { dispose: () => {} }
        },
        reveal() {
          revealCount++
        },
        dispose() {
          if (disposed) return
          disposed = true
          for (const l of [...disposeListeners]) l()
        },
        async simulateMessage(msg) {
          for (const l of [...messageListeners]) {
            await l(msg)
          }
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

async function startIsolatedServer(baseDir) {
  const workspaceRoot = path.join(baseDir, 'workspace')
  fs.mkdirSync(workspaceRoot, { recursive: true })
  const running = await startUniEngineServer({
    isolated: true,
    host: '127.0.0.1',
    port: 0,
    vaultRoot: workspaceRoot,
    workspaceRoot,
    materialsRoot: path.join(baseDir, 'materials'),
    productRoot: path.join(baseDir, 'products'),
    kernelsDbPath: path.join(baseDir, 'kernels.sqlite'),
    registryPath: path.join(baseDir, 'registry.json'),
  })
  return {
    url: `http://${running.host}:${running.port}`,
    workspaceRoot,
    running,
    gateway: running.gateway,
    async close() {
      await running.dispose()
      await running.gateway.dispose()
    },
  }
}

function makeSampleTable() {
  const codeSource = 'function checked() {\n\treturn "<mark>literal</mark>";\n}\n'
  const matrixSource = String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`
  return {
    id: 'tab-rt-91',
    name: 'RoundtripMatrix91',
    columns: [
      { id: 'c_code', name: 'CodeCol' },
      { id: 'c_math', name: 'MathCol' },
      { id: 'c_str', name: 'StrCol', type: 'text' },
      { id: 'c_int', name: 'IntCol', type: 'integer' },
      { id: 'c_real', name: 'RealCol', type: 'number' },
      { id: 'c_bool', name: 'BoolCol', type: 'boolean' },
      { id: 'c_date', name: 'DateCol', type: 'date' },
      { id: 'c_null', name: 'NullCol', type: 'null' },
    ],
    rows: [
      {
        id: 'r1',
        cells: {
          c_code: codeSource,
          c_math: matrixSource,
          c_str: '007',
          c_int: 42,
          c_real: 0.95,
          c_bool: true,
          c_date: '2026-12-22',
          c_null: null,
        },
        cellTypes: {
          c_code: { kind: 'code', language: 'typescript' },
          c_math: { kind: 'formula' },
        },
      },
      {
        id: 'r2',
        cells: {
          c_code: 'const row2 = 2;\n',
          c_math: '$x^2$',
          c_str: 'alpha',
          c_int: 7,
          c_real: 3.14,
          c_bool: false,
          c_date: '2026-01-15',
          c_null: null,
        },
        cellTypes: {
          c_code: { kind: 'code', language: 'typescript' },
          c_math: { kind: 'formula' },
        },
      },
    ],
  }
}

test('1. UniStorage multiline code/KaTeX/scalar -> UniMap node pointer/view -> UniDit shared type roundtrip', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'union-91-t1-'))
  const gw = await startIsolatedServer(tmpBase)
  try {
    const initialTable = makeSampleTable()
    const seed = await gw.gateway.handle({
      ns: 'dataset',
      method: 'save',
      params: { category: 'tables', id: initialTable.id, data: initialTable, includeTensor: true },
    })
    assert.equal(seed.ok, true)

    const adapter = createMockVscodeAdapter({
      serverUrl: gw.url,
      globalStoragePath: path.join(tmpBase, 'global-storage'),
      workspaceFolders: [{ name: 'ws-91', uri: { fsPath: gw.workspaceRoot, toString: () => `file://${gw.workspaceRoot}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
      draftStorageDir: path.join(tmpBase, 'drafts'),
    })
    await kernel.start()

    // Empty startup must load 0 modules
    assert.equal(kernel.getDiagnostics().totalLoadCount, 0)

    const api = kernel.getPublicApi()

    // 1A) Open in UniStorage
    const stOpen = await adapter.executeCommand('unistorage.openDataset', {
      category: 'tables',
      id: initialTable.id,
      serverUrl: gw.url,
      autoLoad: true,
    })
    assert.equal(stOpen.ok, true)
    assert.equal(stOpen.moduleId, 'unistorage')
    const stSessionId = stOpen.value.sessionId
    assert.equal(stOpen.value.snapshot.binding.revision, 1)

    const renderedCode = await api.invokeContribution('event', 'unistorage.session', {
      action: 'renderCell',
      sessionId: stSessionId,
      rowId: 'r1',
      colId: 'c_code',
    })
    assert.equal(renderedCode.kind, 'code')
    assert.equal(renderedCode.language, 'typescript')
    assert.match(renderedCode.html, /hljs-keyword/)
    assert.ok(renderedCode.html.includes('&lt;mark&gt;'))

    const renderedMath = await api.invokeContribution('event', 'unistorage.session', {
      action: 'renderCell',
      sessionId: stSessionId,
      rowId: 'r1',
      colId: 'c_math',
    })
    assert.equal(renderedMath.kind, 'formula')
    assert.match(renderedMath.html, /katex-display/)
    assert.match(renderedMath.html, /mtable/)
    assert.doesNotMatch(renderedMath.html, /katex-error/)

    // Copy live & frozen cell references
    const liveCodeRef = await api.invokeContribution('event', 'unistorage.session', {
      action: 'copyRevisionCellRef',
      sessionId: stSessionId,
      rowId: 'r1',
      colId: 'c_code',
      mode: 'live',
    })
    assert.equal(liveCodeRef.ok, true)
    assert.match(liveCodeRef.revisionUri, /@rev:live$/)

    const frozenCodeRef = await api.invokeContribution('event', 'unistorage.session', {
      action: 'copyRevisionCellRef',
      sessionId: stSessionId,
      rowId: 'r1',
      colId: 'c_code',
      mode: 'frozen',
      revision: 1,
    })
    assert.equal(frozenCodeRef.ok, true)
    assert.match(frozenCodeRef.revisionUri, /@rev:1$/)

    const liveMathRef = await api.invokeContribution('event', 'unistorage.session', {
      action: 'copyRevisionCellRef',
      sessionId: stSessionId,
      rowId: 'r1',
      colId: 'c_math',
      mode: 'live',
    })
    assert.equal(liveMathRef.ok, true)

    // 1B) Lazily activate UniMap via command and mount node pointers & embedded table views
    assert.equal(kernel.getLoadStats('unimap').loadCount, 0)
    const mapOpenRes = await adapter.executeCommand('unimap.open')
    assert.equal(mapOpenRes.ok, true)
    assert.equal(kernel.getLoadStats('unimap').loadCount, 1)

    const mountedLiveCode = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'mountCellPointer',
      docId: 'map-91',
      nodeId: 'n-code-live',
      label: 'TS Checked (Live)',
      pointerUri: liveCodeRef.revisionUri,
      serverUrl: gw.url,
    })
    assert.equal(mountedLiveCode.ok, true)
    assert.equal(mountedLiveCode.tableView.cell, true)
    assert.equal(mountedLiveCode.tableView.revision, undefined)
    assert.equal(mountedLiveCode.table.rows[0][0], initialTable.rows[0].cells.c_code)
    assert.deepEqual(mountedLiveCode.table.cellTypes, [[{ kind: 'code', language: 'typescript' }]])

    const mountedFrozenCode = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'mountCellPointer',
      docId: 'map-91',
      nodeId: 'n-code-frozen',
      label: 'TS Checked (Frozen @rev:1)',
      pointerUri: frozenCodeRef.revisionUri,
      serverUrl: gw.url,
    })
    assert.equal(mountedFrozenCode.ok, true)
    assert.equal(mountedFrozenCode.tableView.revision, 1)

    const mountedMath = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'mountCellPointer',
      docId: 'map-91',
      nodeId: 'n-math-live',
      label: 'KaTeX Matrix',
      pointerUri: liveMathRef.revisionUri,
      serverUrl: gw.url,
    })
    assert.equal(mountedMath.ok, true)
    assert.deepEqual(mountedMath.table.cellTypes, [[{ kind: 'formula' }]])
    assert.match(mountedMath.state.renderedHtml, /mtable/)

    // 1C) Open shared type editor from UniMap, then focus from UniDit (single shared panel)
    const mapTypeRes = await kernel.dispatchCommand('unimap.editNodeTypes', { typeId: 'rt-node' })
    assert.equal(mapTypeRes.ok, true)
    assert.equal(mapTypeRes.value.reused, false)

    const typePanel = adapter.openedPanels.find(p => p.viewType === 'unimap.sharedTypeEditor')
    assert.ok(typePanel)
    await typePanel.simulateMessage({ type: 'ready' })

    const ditTypeRes = await kernel.dispatchCommand('unidit.types.edit', { id: 'rt-node' })
    assert.equal(ditTypeRes.ok, true)
    assert.equal(ditTypeRes.value.reused, true)
    assert.equal(ditTypeRes.value.delegatedTo, 'union.unimap')
    assert.equal(typePanel.revealCount, 1)

    // Negative validation: reject implicit coercion
    await typePanel.simulateMessage({
      type: 'save',
      typeId: 'rt-node',
      version: 1,
      entry: {
        id: 'rt-node',
        name: 'BadCoercion',
        slots: [
          { role: 'bad_int', label: 'BadInt', targetType: '*', valueType: 'integer', input: { kind: 'value', value: '007' } },
          { role: 'bad_bool', label: 'BadBool', targetType: '*', valueType: 'boolean', input: { kind: 'value', value: '1' } },
          { role: 'bad_date', label: 'BadDate', targetType: '*', valueType: 'date', input: { kind: 'value', value: '2026-02-30' } },
          { role: 'bad_null', label: 'BadNull', targetType: '*', valueType: 'null', input: { kind: 'value', value: '' } },
        ],
      },
    })
    const badStatus = [...typePanel.postedMessages].reverse().find(m => m.type === 'status' && m.state === 'error')
    assert.ok(badStatus)
    assert.equal(badStatus.errors.some(e => e.code === 'INVALID_INTEGER'), true)
    assert.equal(badStatus.errors.some(e => e.code === 'INVALID_BOOLEAN'), true)
    assert.equal(badStatus.errors.some(e => e.code === 'INVALID_DATE'), true)
    assert.equal(badStatus.errors.some(e => e.code === 'INVALID_EXPLICIT_NULL'), true)

    // Positive shared type save covering string, int, real, bool, date, explicit-null, and pointer
    const validTypeEntry = {
      id: 'rt-node',
      name: '跨模块节点类型',
      description: 'UniStorage + UniMap + UniDit roundtrip',
      component: { id: 'builtin.report', version: '1' },
      slots: [
        { role: 'str_val', label: '文本', targetType: '*', valueType: 'text', multiplicity: '1', input: { kind: 'value', value: '007' } },
        { role: 'int_val', label: '整数', targetType: '*', valueType: 'integer', multiplicity: '1', input: { kind: 'value', value: '42' } },
        { role: 'real_val', label: '实数', targetType: '*', valueType: 'number', multiplicity: '1', input: { kind: 'value', value: '0.95' } },
        { role: 'bool_val', label: '布尔', targetType: '*', valueType: 'boolean', multiplicity: '1', input: { kind: 'value', value: 'true' } },
        { role: 'date_val', label: '日期', targetType: '*', valueType: 'date', multiplicity: '1', input: { kind: 'value', value: '2026-12-22' } },
        { role: 'null_val', label: '显式空', targetType: '*', valueType: 'null', multiplicity: '?', input: { kind: 'value', value: 'null' } },
        { role: 'cell_ptr', label: '单元格指针', targetType: 'code', multiplicity: '1', input: { kind: 'ref', pointerId: liveCodeRef.uri } },
      ],
    }
    await typePanel.simulateMessage({ type: 'draft', typeId: 'rt-node', version: 1, entry: validTypeEntry })
    assert.ok(api.frontendServices.typeEditor.getDraft('rt-node'))
    await typePanel.simulateMessage({ type: 'save', typeId: 'rt-node', version: 1, entry: validTypeEntry })
    const savedMsg = [...typePanel.postedMessages].reverse().find(m => m.type === 'saved')
    assert.ok(savedMsg)
    assert.equal(api.frontendServices.typeEditor.getDraft('rt-node'), undefined)

    // Verify UniDit TreeView sees exact saved type without coercion
    const uniditTree = adapter.treeViews.get('unidit.types')
    const treeNodes = await uniditTree.provider.getChildren()
    const savedNode = treeNodes.find(n => n.kind === 'type' && n.type.id === 'rt-node')
    assert.ok(savedNode)
    assert.equal(savedNode.type.slots[0].input.value, '007')
    assert.equal(savedNode.type.slots[1].valueType, 'integer')
    assert.equal(savedNode.type.slots[2].valueType, 'number')
    assert.equal(savedNode.type.slots[3].valueType, 'boolean')
    assert.equal(savedNode.type.slots[4].valueType, 'date')
    assert.deepEqual(savedNode.type.slots[5].input, { kind: 'value', value: 'null' })
    assert.deepEqual(savedNode.type.slots[6].input, { kind: 'ref', pointerId: liveCodeRef.uri })

    await kernel.dispose()
  } finally {
    await gw.close()
    fs.rmSync(tmpBase, { recursive: true, force: true })
  }
})

test('2. Reorder preserves elementId on live & frozen refs; source update diverges live vs frozen; writeback preview cancel/conflict/commit & crash recovery', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'union-91-t2-'))
  const gw = await startIsolatedServer(tmpBase)
  try {
    const initialTable = makeSampleTable()
    await gw.gateway.handle({
      ns: 'dataset',
      method: 'save',
      params: { category: 'tables', id: initialTable.id, data: initialTable, includeTensor: true },
    })

    const draftDir = path.join(tmpBase, 'drafts')
    const adapter1 = createMockVscodeAdapter({
      serverUrl: gw.url,
      globalStoragePath: path.join(tmpBase, 'gs1'),
      workspaceFolders: [{ name: 'ws-91-b', uri: { fsPath: gw.workspaceRoot, toString: () => `file://${gw.workspaceRoot}` } }],
    })
    const kernel1 = new SingleHostKernel({
      adapter: adapter1,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
      draftStorageDir: draftDir,
    })
    await kernel1.start()
    const api1 = kernel1.getPublicApi()

    const stOpen = await adapter1.executeCommand('unistorage.openDataset', {
      category: 'tables',
      id: initialTable.id,
      serverUrl: gw.url,
      autoLoad: true,
    })
    const stSid = stOpen.value.sessionId
    const elCodeR1 = stOpen.value.snapshot.binding.elements.find(e => e.rowId === 'r1' && e.columnId === 'c_code').elementId

    const liveRef = await api1.invokeContribution('event', 'unistorage.session', {
      action: 'copyRevisionCellRef',
      sessionId: stSid,
      rowId: 'r1',
      colId: 'c_code',
      mode: 'live',
    })
    const frozenRef = await api1.invokeContribution('event', 'unistorage.session', {
      action: 'copyRevisionCellRef',
      sessionId: stSid,
      rowId: 'r1',
      colId: 'c_code',
      mode: 'frozen',
      revision: 1,
    })
    const row2LiveRef = await api1.invokeContribution('event', 'unistorage.session', {
      action: 'copyRevisionCellRef',
      sessionId: stSid,
      rowId: 'r2',
      colId: 'c_str',
      mode: 'live',
    })

    await adapter1.executeCommand('unimap.open')
    await api1.invokeContribution('event', 'unimap.cellSession', {
      action: 'mountCellPointer',
      docId: 'doc-reorder',
      nodeId: 'n-live',
      pointerUri: liveRef.revisionUri,
      serverUrl: gw.url,
    })
    await adapter1.executeCommand('unimap.open')
    await api1.invokeContribution('event', 'unimap.cellSession', {
      action: 'mountCellPointer',
      docId: 'doc-reorder',
      nodeId: 'n-frozen',
      pointerUri: frozenRef.revisionUri,
      serverUrl: gw.url,
    })
    await adapter1.executeCommand('unimap.open')
    await api1.invokeContribution('event', 'unimap.cellSession', {
      action: 'mountCellPointer',
      docId: 'doc-reorder',
      nodeId: 'n-row2',
      pointerUri: row2LiveRef.revisionUri,
      serverUrl: gw.url,
    })

    // 2A) Row & column reorder in UniStorage -> elementId preserved on both live and frozen refs
    await api1.invokeContribution('event', 'unistorage.session', { action: 'setCursor', sessionId: stSid, rowIndex: 0, colIndex: 0 })
    await api1.invokeContribution('event', 'unistorage.session', { action: 'dispatchKey', sessionId: stSid, press: { key: 'ArrowRight', shift: true } })
    await api1.invokeContribution('event', 'unistorage.session', { action: 'dispatchKey', sessionId: stSid, press: { key: 'ArrowDown', shift: true } })
    const reorderedSave = await api1.invokeContribution('event', 'unistorage.session', {
      action: 'saveToGateway',
      sessionId: stSid,
      serverUrl: gw.url,
    })
    assert.equal(reorderedSave.binding.revision, 2)
    assert.equal(
      reorderedSave.binding.elements.find(e => e.rowId === 'r1' && e.columnId === 'c_code')?.elementId,
      elCodeR1,
    )

    const syncAfterReorder = await api1.invokeContribution('event', 'unimap.cellSession', {
      action: 'syncMapViews',
      docId: 'doc-reorder',
      serverUrl: gw.url,
    })
    assert.equal(syncAfterReorder.ok, true)
    assert.deepEqual(syncAfterReorder.warnings, [])
    const nLiveAfterReorder = syncAfterReorder.nodes.find(n => n.nodeId === 'n-live')
    const nFrozenAfterReorder = syncAfterReorder.nodes.find(n => n.nodeId === 'n-frozen')
    assert.equal(nLiveAfterReorder.elementId, elCodeR1)
    assert.equal(nFrozenAfterReorder.elementId, elCodeR1)
    assert.equal(nLiveAfterReorder.status, 'resolved')
    assert.equal(nFrozenAfterReorder.status, 'frozen-pinned')

    // 2B) Source update: live ref reflects new value; frozen ref preserves @rev:1 snapshot
    const updatedCode = 'function checkedV3() {\n\treturn "<mark>v3</mark>";\n}\n'
    await api1.invokeContribution('event', 'unistorage.session', {
      action: 'setCellValue',
      sessionId: stSid,
      rowId: 'r1',
      colId: 'c_code',
      value: updatedCode,
    })
    const updatedSave = await api1.invokeContribution('event', 'unistorage.session', {
      action: 'saveToGateway',
      sessionId: stSid,
      serverUrl: gw.url,
    })
    assert.equal(updatedSave.binding.revision, 3)

    const syncAfterUpdate = await api1.invokeContribution('event', 'unimap.cellSession', {
      action: 'syncMapViews',
      docId: 'doc-reorder',
      serverUrl: gw.url,
    })
    assert.equal(syncAfterUpdate.ok, true)
    assert.equal(syncAfterUpdate.nodes.find(n => n.nodeId === 'n-live').cachedValue, updatedCode)
    assert.equal(syncAfterUpdate.nodes.find(n => n.nodeId === 'n-frozen').cachedValue, initialTable.rows[0].cells.c_code)
    assert.equal(syncAfterUpdate.nodes.find(n => n.nodeId === 'n-frozen').pinnedRevision, 1)
    assert.equal(syncAfterUpdate.nodes.find(n => n.nodeId === 'n-frozen').sourceRevision, 3)
    assert.equal(syncAfterUpdate.nodes.find(n => n.nodeId === 'n-frozen').stale, true)

    // 2C) Writeback preview cancel: zero writes to Gateway, draft preserved
    const wbDraftValue = 'function cancelledEdit() {\n\treturn 0;\n}\n'
    const wbPrep = await api1.invokeContribution('event', 'unimap.cellSession', {
      action: 'prepareWriteback',
      docId: 'doc-reorder',
      nodeId: 'n-live',
      editedText: wbDraftValue,
      serverUrl: gw.url,
    })
    assert.equal(wbPrep.ok, true)
    assert.equal(wbPrep.preview.baseRevision, 3)

    const wbCancel = await api1.invokeContribution('event', 'unimap.cellSession', {
      action: 'cancelWriteback',
      operationId: wbPrep.preview.operationId,
    })
    assert.equal(wbCancel.ok, true)
    assert.equal(wbCancel.cancelled, true)
    assert.equal(wbCancel.targetUnchanged, true)
    assert.equal(wbCancel.draftPreserved, true)
    assert.equal(wbCancel.preservedContent, wbDraftValue)

    const dsCheckAfterCancel = await gw.gateway.handle({
      ns: 'dataset',
      method: 'read',
      params: { category: 'tables', id: initialTable.id, includeTensor: true },
    })
    assert.equal(dsCheckAfterCancel.result.tensorBinding.revision, 3)
    assert.equal(dsCheckAfterCancel.result.rows.find(r => r.id === 'r1').cells.c_code, updatedCode)

    // 2D) Writeback conflict when source advances externally
    const wbPrep2 = await api1.invokeContribution('event', 'unimap.cellSession', {
      action: 'prepareWriteback',
      docId: 'doc-reorder',
      nodeId: 'n-live',
      editedText: 'function conflictDraft() {}\n',
      serverUrl: gw.url,
    })
    assert.equal(wbPrep2.preview.baseRevision, 3)

    await api1.invokeContribution('event', 'unistorage.session', {
      action: 'setCellValue',
      sessionId: stSid,
      rowId: 'r1',
      colId: 'c_code',
      value: 'function externalRev4() {}\n',
    })
    await api1.invokeContribution('event', 'unistorage.session', {
      action: 'saveToGateway',
      sessionId: stSid,
      serverUrl: gw.url,
    })

    const wbConflict = await api1.invokeContribution('event', 'unimap.cellSession', {
      action: 'commitWriteback',
      operationId: wbPrep2.preview.operationId,
      serverUrl: gw.url,
    })
    assert.equal(wbConflict.ok, false)
    assert.equal(wbConflict.code, 'CONFLICT')
    assert.equal(wbConflict.targetUnchanged, true)
    assert.equal(wbConflict.draftPreserved, true)

    // 2E) Valid writeback commit succeeds and clears draft; restart preserves unconfirmed draft on another node
    const wbPrep3 = await api1.invokeContribution('event', 'unimap.cellSession', {
      action: 'prepareWriteback',
      docId: 'doc-reorder',
      nodeId: 'n-live',
      editedText: 'function committedRev5() {}\n',
      serverUrl: gw.url,
    })
    const wbCommit = await api1.invokeContribution('event', 'unimap.cellSession', {
      action: 'commitWriteback',
      operationId: wbPrep3.preview.operationId,
      serverUrl: gw.url,
    })
    assert.equal(wbCommit.ok, true)
    assert.equal(wbCommit.newRevision, 5)

    // Stage an unconfirmed writeback draft on n-row2 and restart host -> draft recovers cleanly!
    const wbPending = await api1.invokeContribution('event', 'unimap.cellSession', {
      action: 'prepareWriteback',
      docId: 'doc-reorder',
      nodeId: 'n-row2',
      editedText: 'beta-recovered',
      serverUrl: gw.url,
    })
    assert.equal(wbPending.ok, true)
    await kernel1.dispose()

    const adapter2 = createMockVscodeAdapter({
      serverUrl: gw.url,
      globalStoragePath: path.join(tmpBase, 'gs1'),
      workspaceFolders: [{ name: 'ws-91-b', uri: { fsPath: gw.workspaceRoot, toString: () => `file://${gw.workspaceRoot}` } }],
    })
    const kernel2 = new SingleHostKernel({
      adapter: adapter2,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
      draftStorageDir: draftDir,
    })
    await kernel2.start()
    await adapter2.executeCommand('unimap.open')
    const recoveredDraft = await kernel2.getPublicApi().invokeContribution('event', 'unimap.cellSession', {
      action: 'getWritebackDraft',
      docId: 'doc-reorder',
      nodeId: 'n-row2',
    })
    assert.equal(recoveredDraft.ok, true)
    assert.equal(recoveredDraft.draft.content, 'beta-recovered')

    await kernel2.dispose()
  } finally {
    await gw.close()
    fs.rmSync(tmpBase, { recursive: true, force: true })
  }
})

test('3. Source row/cell/dataset deletion -> MISSING_SOURCE without silent redirection; disabled UniDit/UniStorage fallback isolation', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'union-91-t3-'))
  const gw = await startIsolatedServer(tmpBase)
  try {
    const initialTable = makeSampleTable()
    await gw.gateway.handle({
      ns: 'dataset',
      method: 'save',
      params: { category: 'tables', id: initialTable.id, data: initialTable, includeTensor: true },
    })

    const adapter = createMockVscodeAdapter({
      serverUrl: gw.url,
      globalStoragePath: path.join(tmpBase, 'gs'),
      workspaceFolders: [{ name: 'ws-91-c', uri: { fsPath: gw.workspaceRoot, toString: () => `file://${gw.workspaceRoot}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
      draftStorageDir: path.join(tmpBase, 'drafts'),
    })
    await kernel.start()
    const api = kernel.getPublicApi()

    const stOpen = await adapter.executeCommand('unistorage.openDataset', {
      category: 'tables',
      id: initialTable.id,
      serverUrl: gw.url,
      autoLoad: true,
    })
    const stSid = stOpen.value.sessionId

    const r1Ref = await api.invokeContribution('event', 'unistorage.session', {
      action: 'copyRevisionCellRef',
      sessionId: stSid,
      rowId: 'r1',
      colId: 'c_code',
      mode: 'live',
    })
    const r2Ref = await api.invokeContribution('event', 'unistorage.session', {
      action: 'copyRevisionCellRef',
      sessionId: stSid,
      rowId: 'r2',
      colId: 'c_str',
      mode: 'live',
    })

    await adapter.executeCommand('unimap.open')
    await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'mountCellPointer',
      docId: 'doc-del',
      nodeId: 'n-r1',
      pointerUri: r1Ref.revisionUri,
      serverUrl: gw.url,
    })
    await adapter.executeCommand('unimap.open')
    await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'mountCellPointer',
      docId: 'doc-del',
      nodeId: 'n-r2',
      pointerUri: r2Ref.revisionUri,
      serverUrl: gw.url,
    })

    // 3A) Delete row r2 via UniStorage -> MISSING_SOURCE warning on n-r2, cache preserved, n-r1 healthy
    const delRow = await api.invokeContribution('event', 'unistorage.session', {
      action: 'deleteRow',
      sessionId: stSid,
      rowId: 'r2',
      serverUrl: gw.url,
    })
    assert.equal(delRow.ok, true)

    const syncAfterRowDel = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'syncMapViews',
      docId: 'doc-del',
      serverUrl: gw.url,
    })
    assert.equal(syncAfterRowDel.ok, true)
    assert.equal(syncAfterRowDel.warnings.length, 1)
    assert.equal(syncAfterRowDel.warnings[0].nodeId, 'n-r2')
    assert.equal(syncAfterRowDel.warnings[0].code, 'MISSING_SOURCE')
    assert.equal(syncAfterRowDel.warnings[0].preservedCache, true)
    assert.equal(syncAfterRowDel.nodes.find(n => n.nodeId === 'n-r2').cachedValue, 'alpha')
    assert.equal(syncAfterRowDel.nodes.find(n => n.nodeId === 'n-r1').status, 'resolved')

    // Re-insert a new row with the SAME id 'r2' -> new elementId -> MUST NOT silently redirect!
    const currentDs = await gw.gateway.handle({
      ns: 'dataset',
      method: 'read',
      params: { category: 'tables', id: initialTable.id, includeTensor: true },
    })
    const spoofedRows = [
      ...currentDs.result.rows,
      { id: 'r2', cells: { c_str: 'HIJACKED_REPLACEMENT' } },
    ]
    await gw.gateway.handle({
      ns: 'dataset',
      method: 'save',
      params: {
        category: 'tables',
        id: initialTable.id,
        data: { ...currentDs.result, rows: spoofedRows },
        includeTensor: true,
      },
    })
    const syncAfterIdReuse = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'syncMapViews',
      docId: 'doc-del',
      serverUrl: gw.url,
    })
    const r2AfterReuse = syncAfterIdReuse.nodes.find(n => n.nodeId === 'n-r2')
    assert.equal(r2AfterReuse.status, 'MISSING_SOURCE')
    assert.equal(r2AfterReuse.cachedValue, 'alpha') // never overwritten with HIJACKED_REPLACEMENT

    const inspectBroken = await adapter.executeCommand('unimap.inspectPointer', {
      uri: r2Ref.revisionUri,
      serverUrl: gw.url,
    })
    assert.equal(inspectBroken.ok, true)
    assert.equal(inspectBroken.value.ok, false)
    assert.equal(inspectBroken.value.code, 'MISSING_SOURCE')

    // 3B) Disabled UniDit -> UniMap switches cleanly to local-fallback, UniStorage & cellSession stay healthy
    await kernel.dispatchCommand('unidit.types.refresh')
    await kernel.setModuleEnabled('unidit', false)
    const blockedDit = await kernel.dispatchCommand('unidit.types.edit', { id: 'concept' })
    assert.equal(blockedDit.ok, false)
    assert.equal(blockedDit.reason, 'MODULE_DISABLED')

    const mapFallback = await kernel.dispatchCommand('unimap.editNodeTypes', { typeId: 'concept' })
    assert.equal(mapFallback.ok, true)
    assert.equal(mapFallback.value.providerMode, 'local-fallback')
    assert.equal(mapFallback.value.fallbackReason, 'UNIDIT_DISABLED')

    const syncWhileDitDisabled = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'syncMapViews',
      docId: 'doc-del',
      serverUrl: gw.url,
    })
    assert.equal(syncWhileDitDisabled.ok, true)
    assert.equal(syncWhileDitDisabled.nodes.find(n => n.nodeId === 'n-r1').status, 'resolved')

    await kernel.setModuleEnabled('unidit', true)

    // 3C) Disabled UniStorage -> explicit UNISTORAGE_DISABLED fallback without breaking UniMap/UniDit
    await kernel.setModuleEnabled('unistorage', false)
    const blockedStorage = await kernel.dispatchCommand('unistorage.openDataset', { id: initialTable.id })
    assert.equal(blockedStorage.ok, false)
    assert.equal(blockedStorage.reason, 'MODULE_DISABLED')

    const syncWhileStorageDisabled = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'syncMapViews',
      docId: 'doc-del',
      serverUrl: gw.url,
    })
    assert.equal(syncWhileStorageDisabled.ok, false)
    assert.equal(syncWhileStorageDisabled.fallback, true)
    assert.equal(syncWhileStorageDisabled.reason, 'UNISTORAGE_DISABLED')
    assert.equal(syncWhileStorageDisabled.preservedCachedViews, 2)

    const wbWhileStorageDisabled = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'prepareWriteback',
      docId: 'doc-del',
      nodeId: 'n-r1',
      editedText: 'should-not-write',
      serverUrl: gw.url,
    })
    assert.equal(wbWhileStorageDisabled.ok, false)
    assert.equal(wbWhileStorageDisabled.reason, 'UNISTORAGE_DISABLED')
    assert.equal(wbWhileStorageDisabled.targetUnchanged, true)

    // Sibling UniDit remains operational when UniStorage is disabled
    const ditWhileStorageDisabled = await kernel.dispatchCommand('unidit.types.refresh')
    assert.equal(ditWhileStorageDisabled.ok, true)

    // Re-enable UniStorage & delete entire dataset via command -> MISSING_SOURCE
    await kernel.setModuleEnabled('unistorage', true)
    const delDs = await adapter.executeCommand('unistorage.deleteDatasetItem', {
      category: 'tables',
      id: initialTable.id,
      serverUrl: gw.url,
    })
    assert.equal(delDs.ok, true)
    assert.equal(delDs.value.deleted, true)

    const syncAfterDatasetDel = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'syncMapViews',
      docId: 'doc-del',
      serverUrl: gw.url,
    })
    assert.equal(syncAfterDatasetDel.ok, true)
    assert.equal(syncAfterDatasetDel.warnings.length, 2)
    assert.ok(syncAfterDatasetDel.warnings.every(w => w.code === 'MISSING_SOURCE' && w.preservedCache === true))

    await kernel.dispose()
  } finally {
    await gw.close()
    fs.rmSync(tmpBase, { recursive: true, force: true })
  }
})

test('4. Compile Unique (.um, .html, .svg) + loss/auth negative checks + offline reopen with Gateway closed & network blocked', async t => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'union-91-t4-'))
  const gw = await startIsolatedServer(tmpBase)
  let kernel
  try {
    const initialTable = makeSampleTable()
    await gw.gateway.handle({
      ns: 'dataset',
      method: 'save',
      params: { category: 'tables', id: initialTable.id, data: initialTable, includeTensor: true },
    })

    const store = gw.gateway.services.datasetStore
    assert.ok(store, 'expected KernelDatasetStore on UniGateway')
    const tensor = store.tensors.read(initialTable.id)
    assert.ok(tensor)
    const codeEl = tensor.at(0, 0)
    const mathEl = tensor.at(0, 1)
    const strEl = tensor.at(0, 2)
    const intEl = tensor.at(0, 3)
    const realEl = tensor.at(0, 4)
    const boolEl = tensor.at(0, 5)
    const dateEl = tensor.at(0, 6)
    const nullEl = tensor.at(0, 7)

    const actor = { userId: 'local-user', workspaceId: gw.workspaceRoot, taskId: 'roundtrip-91' }
    let authorized = true
    const host = {
      workspace: gw.workspaceRoot,
      actor,
      authorize: req => authorized && req.userId === actor.userId && req.workspaceId === gw.workspaceRoot,
      resolveCell: (_actor, choice) => store.tensors.resolve(choice),
      authorizeGraph: req => authorized && req.userId === actor.userId,
      resolveGraph: (_actor, pin) => ({ pin, content: gw.gateway.services.kernels.pointer.typed.read(pin) }),
    }

    const cells = [
      tensor.ref(codeEl.id, 'live'),
      tensor.ref(mathEl.id, 'pinned'),
      tensor.ref(strEl.id, 'pinned'),
      tensor.ref(intEl.id, 'pinned'),
      tensor.ref(realEl.id, 'pinned'),
      tensor.ref(boolEl.id, 'pinned'),
      tensor.ref(dateEl.id, 'pinned'),
      tensor.ref(nullEl.id, 'pinned'),
    ]

    // Negative 1: HTML with formula requires formula.source; SVG with formula+code requires both formula.source and code.layout
    assert.throws(
      () => compileUnique({ target: 'html', cells }, host),
      err => err && err.code === 'LOSS_NOT_CONFIRMED' && err.losses.some(l => l.code === 'formula.source'),
    )
    assert.throws(
      () => compileUnique({ target: 'svg', cells }, host),
      err => err && err.code === 'LOSS_NOT_CONFIRMED' && err.losses.some(l => l.code === 'formula.source'),
    )
    assert.throws(
      () => compileUnique({ target: 'svg', cells, acceptedLosses: ['formula.source'] }, host),
      err => err && err.code === 'LOSS_NOT_CONFIRMED' && err.losses.some(l => l.code === 'code.layout' && !l.confirmed),
    )

    // Negative 2: Revoked export authorization fails cleanly
    authorized = false
    assert.throws(() => compileUnique({ target: 'um', cells }, host), { code: 'EXPORT_DENIED' })
    authorized = true

    // Positive compilation of .um, .html, .svg
    const umArtifact = compileUnique({ target: 'um', cells, includeSource: true }, host)
    const htmlArtifact = compileUnique({ target: 'html', cells, acceptedLosses: ['formula.source'] }, host)
    const svgArtifact = compileUnique({ target: 'svg', cells, acceptedLosses: ['formula.source', 'code.layout'] }, host)

    assert.equal(umArtifact.losses.length, 0)
    assert.equal(htmlArtifact.losses.some(l => l.code === 'formula.source' && l.confirmed), true)
    assert.equal(svgArtifact.losses.some(l => l.code === 'formula.source' && l.confirmed), true)
    assert.equal(svgArtifact.losses.some(l => l.code === 'code.layout' && l.confirmed), true)

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-91-offline-artifacts-'))
    const umPath = path.join(outDir, 'roundtrip.um')
    const htmlPath = path.join(outDir, 'roundtrip.html')
    const svgPath = path.join(outDir, 'roundtrip.svg')
    fs.writeFileSync(umPath, umArtifact.content)
    fs.writeFileSync(htmlPath, htmlArtifact.content)
    fs.writeFileSync(svgPath, svgArtifact.content)

    // Disconnect & dispose UniGateway + delete source vault/SQLite directory completely
    await gw.close()
    fs.rmSync(tmpBase, { recursive: true, force: true })

    // Block all outbound network requests in Node
    const denyNet = () => {
      throw new Error('OFFLINE_NETWORK_BLOCKED')
    }
    const fetchMock = t.mock.method(globalThis, 'fetch', denyNet)
    const socketMock = t.mock.method(Socket.prototype, 'connect', denyNet)

    try {
      // Offline reopen via @uni/unidataengine/product openUnique
      const reopenedUm = openUnique({ target: 'um', content: fs.readFileSync(umPath) })
      assert.deepEqual(reopenedUm.values, [
        ['code', initialTable.rows[0].cells.c_code],
        ['formula', initialTable.rows[0].cells.c_math],
        ['text', '007'],
        ['integer', '42'],
        ['number', '0.95'],
        ['boolean', 'true'],
        ['date', '2026-12-22'],
        ['null', 'null'],
      ])

      const reopenedHtml = openUnique({ target: 'html', content: fs.readFileSync(htmlPath) })
      assert.ok(reopenedHtml.values.some(([, v]) => v.includes('checked()')))
      assert.ok(reopenedHtml.values.some(([, v]) => v.includes(String.raw`\begin{pmatrix}`)))

      const reopenedSvg = openUnique({ target: 'svg', content: fs.readFileSync(svgPath) })
      assert.ok(reopenedSvg.values.some(([, v]) => v.includes('42')))
      assert.ok(reopenedSvg.values.some(([, v]) => v.includes(String.raw`\begin{pmatrix}`)))

      // Offline reopen inside SingleHostKernel UniMap builtin without Gateway
      const offlineWs = fs.mkdtempSync(path.join(os.tmpdir(), 'union-91-offline-ws-'))
      try {
        const adapter = createMockVscodeAdapter({
          globalStoragePath: path.join(offlineWs, 'gs'),
          workspaceFolders: [{ name: 'ws-offline', uri: { fsPath: offlineWs, toString: () => `file://${offlineWs}` } }],
        })
        kernel = new SingleHostKernel({
          adapter,
          manifestReport,
          packageManifest,
          builtinBaseDir: path.join(compileDir, 'dist'),
          draftStorageDir: path.join(offlineWs, 'drafts'),
        })
        await kernel.start()
        await adapter.executeCommand('unimap.open')
        const umReopenedInHost = await kernel.getPublicApi().invokeContribution('event', 'unimap.cellSession', {
          action: 'openOfflineUm',
          content: fs.readFileSync(umPath, 'utf8'),
        })
        assert.equal(umReopenedInHost.ok, true)
        assert.equal(umReopenedInHost.offlineVerified, true)
        assert.equal(umReopenedInHost.nodes.length, 8)
        assert.equal(umReopenedInHost.nodes[0].kind, 'code')
        assert.equal(umReopenedInHost.nodes[0].text, initialTable.rows[0].cells.c_code)
        assert.equal(umReopenedInHost.nodes[1].kind, 'formula')
        assert.equal(umReopenedInHost.nodes[1].text, initialTable.rows[0].cells.c_math)
        assert.equal(umReopenedInHost.nodes[2].kind, 'text')
        assert.equal(umReopenedInHost.nodes[2].text, '007')
        assert.equal(umReopenedInHost.nodes[3].kind, 'integer')
        assert.equal(umReopenedInHost.nodes[3].text, '42')
        assert.equal(umReopenedInHost.nodes[4].kind, 'number')
        assert.equal(umReopenedInHost.nodes[5].kind, 'boolean')
        assert.equal(umReopenedInHost.nodes[6].kind, 'date')
        assert.equal(umReopenedInHost.nodes[7].kind, 'null')
      } finally {
        await kernel?.dispose()
        fs.rmSync(offlineWs, { recursive: true, force: true })
      }

      assert.equal(fetchMock.mock.callCount(), 0)
      assert.equal(socketMock.mock.callCount(), 0)
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true })
    }
  } finally {
    await gw.close().catch(() => {})
    fs.rmSync(tmpBase, { recursive: true, force: true })
  }
})

test.after(() => {
  fs.rmSync(compileDir, { recursive: true, force: true })
})
