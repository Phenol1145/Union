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

const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-85-session-compile-'))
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
  const executedCommands = []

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
    executedCommands,
    treeViews,
    customEditors,
    registerCommand(id, handler) {
      commands.set(id, handler)
      return { dispose: () => commands.delete(id) }
    },
    async executeCommand(id, ...args) {
      executedCommands.push({ id, args })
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
              dispose: () => {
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

function makeRichObservationType(overrides = {}) {
  return {
    id: 'observation',
    name: '实验观测',
    description: '覆盖全基本值类型、显式空值、独立指针与组合组件',
    badgeColor: '#2563eb',
    edgeStyle: 'solid',
    component: { id: 'builtin.report', version: '1' },
    slots: [
      { role: 'title', label: '标题', targetType: '*', valueType: 'text', multiplicity: '1', input: { kind: 'value', value: '007' } },
      { role: 'count', label: '样本数', targetType: '*', valueType: 'integer', multiplicity: '1', input: { kind: 'value', value: '42' } },
      { role: 'ratio', label: '置信度', targetType: '*', valueType: 'number', multiplicity: '1', input: { kind: 'value', value: '0.95' } },
      { role: 'verified', label: '已验证', targetType: '*', valueType: 'boolean', multiplicity: '1', input: { kind: 'value', value: 'true' } },
      { role: 'recorded_on', label: '记录日期', targetType: '*', valueType: 'date', multiplicity: '1', input: { kind: 'value', value: '2026-12-22' } },
      { role: 'nullable_note', label: '显式空备注', targetType: '*', valueType: 'null', multiplicity: '?', input: { kind: 'value', value: 'null' } },
      { role: 'source_ref', label: '来源指针', targetType: 'Torsion', valueType: 'integer', multiplicity: '?', input: { kind: 'ref', instanceId: 'M1@1', pointerId: 'ptr:torsion/M1' } },
      { role: 'anniversary', label: '纪念日域', targetType: 'date', multiplicity: '?' },
    ],
    template: {
      version: 1,
      fields: [
        { role: 'title', targetType: '*', valueType: 'text', multiplicity: '1', input: { kind: 'value', value: '007' } },
        { role: 'count', targetType: '*', valueType: 'integer', multiplicity: '1', input: { kind: 'value', value: '42' } },
        { role: 'ratio', targetType: '*', valueType: 'number', multiplicity: '1', input: { kind: 'value', value: '0.95' } },
        { role: 'verified', targetType: '*', valueType: 'boolean', multiplicity: '1', input: { kind: 'value', value: 'true' } },
        { role: 'recorded_on', targetType: '*', valueType: 'date', multiplicity: '1', input: { kind: 'value', value: '2026-12-22' } },
        { role: 'nullable_note', targetType: '*', valueType: 'null', multiplicity: '?', input: { kind: 'value', value: 'null' } },
        { role: 'source_ref', targetType: 'Torsion', valueType: 'integer', multiplicity: '?', input: { kind: 'ref', instanceId: 'M1@1', pointerId: 'ptr:torsion/M1' } },
        { role: 'anniversary', targetType: 'date', multiplicity: '?' },
      ],
    },
    ...overrides,
  }
}

test('1. empty window startup loads 0 unimap/unidit modules and 0 listeners', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-85-empty-'))
  try {
    const adapter = createMockVscodeAdapter({ globalStoragePath: tmpDir })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel.start()
    const diag = kernel.getDiagnostics()

    assert.equal(diag.totalLoadCount, 0)
    assert.equal(diag.totalSetupCount, 0)
    assert.deepEqual(diag.activatedModules, [])
    assert.equal(kernel.getLoadStats('unimap').loadCount, 0)
    assert.equal(kernel.getLoadStats('unidit').loadCount, 0)
    assert.equal(kernel.getPublicApi().frontendServices.bus.getListenerCount('union.unimap'), 0)
    assert.equal(kernel.getPublicApi().frontendServices.bus.getListenerCount('union.unidit'), 0)
    assert.equal(adapter.openedPanels.length, 0)

    await kernel.dispose()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('2. UniMap and UniDit reuse single Type Editor panel & session, focus existing view, and validate webview script', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-85-reuse-'))
  try {
    const adapter = createMockVscodeAdapter({
      globalStoragePath: tmpDir,
      workspaceFolders: [{ name: 'ws-shared', uri: { fsPath: path.join(tmpDir, 'ws'), toString: () => 'file:///ws' } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel.start()

    // Entry 1: open via UniMap
    const mapRes = await kernel.dispatchCommand('unimap.editNodeTypes', { typeId: 'observation' })
    assert.equal(mapRes.ok, true)
    assert.equal(mapRes.value.reused, false)
    assert.equal(adapter.openedPanels.length, 1)
    assert.equal(kernel.getLoadStats('unimap').loadCount, 1)
    assert.equal(kernel.getLoadStats('unidit').loadCount, 0)

    const panel = adapter.openedPanels[0]
    assert.equal(panel.viewType, 'unimap.sharedTypeEditor')
    assert.match(panel.webview.html, /<meta http-equiv="Content-Security-Policy"/)

    // Parse embedded webview script to ensure zero syntax errors
    const scriptMatch = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(panel.webview.html)
    assert.ok(scriptMatch, 'Shared type editor HTML must embed nonce-protected script')
    assert.doesNotThrow(() => new vm.Script(scriptMatch[1]))

    // Trigger Webview ready handshake
    await panel.simulateMessage({ type: 'ready' })
    const initMsg = panel.postedMessages.find(m => m.type === 'init')
    assert.ok(initMsg, 'Webview must receive init message after ready')

    const originalHtml = panel.webview.html
    // Entry 2: open via UniDit while UniMap panel is open -> must reuse and focus the SAME panel
    const ditRes = await kernel.dispatchCommand('unidit.types.edit', { id: 'observation' })
    assert.equal(ditRes.ok, true)
    assert.equal(ditRes.value.reused, true)
    assert.equal(ditRes.value.delegatedTo, 'union.unimap')
    assert.equal(adapter.openedPanels.length, 1)
    assert.equal(panel.revealCount, 1)
    assert.ok(panel.webview.html === originalHtml, 'refocusing the same type panel must not reload the webview and interrupt an edit')
    assert.equal(kernel.getLoadStats('unidit').loadCount, 1)

    // Entry 3: repeated entry via unidit.types.addSlot / editSlot / create also focuses same panel
    const addSlotRes = await kernel.dispatchCommand('unidit.types.addSlot', 'observation')
    assert.equal(addSlotRes.ok, true)
    assert.equal(addSlotRes.value.reused, true)
    assert.equal(adapter.openedPanels.length, 1)
    assert.equal(panel.revealCount, 2)

    // Active selection is shared on the host ContextBus
    const sel = kernel.getPublicApi().frontendServices.bus.activeSelection
    assert.equal(sel.kind, 'type')
    assert.equal(sel.typeId, 'observation')

    await kernel.dispose()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('3. roundtrip for text, integer, number(real), boolean, date, explicit-null, pointer, composite & zero coercion', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-85-roundtrip-'))
  try {
    const adapter = createMockVscodeAdapter({
      globalStoragePath: tmpDir,
      workspaceFolders: [{ name: 'ws-rt', uri: { fsPath: path.join(tmpDir, 'ws'), toString: () => 'file:///ws-rt' } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel.start()

    await kernel.dispatchCommand('unimap.editNodeTypes', { typeId: 'observation' })
    await kernel.dispatchCommand('unidit.types.refresh')

    const instances = [
      {
        id: 'M1@1',
        typeId: 'Torsion',
        valueType: 'integer',
        label: 'Torsion M1',
        reason: '已授权的 Torsion @1',
        preview: '{"angle":-4500}',
        pointerId: 'ptr:torsion/M1',
      },
    ]
    await kernel.getPublicApi().invokeContribution('event', 'unimap.typeSession', {
      action: 'setInstances',
      instances,
    })
    await kernel.getPublicApi().invokeContribution('event', 'unidit.typeSession', {
      action: 'setInstances',
      instances,
    })

    const panel = adapter.openedPanels[0]
    await panel.simulateMessage({ type: 'ready' })

    // Negative cases: reject invalid literals / coercion / reserved role / mismatched pointer / bad component
    const invalidEntry = makeRichObservationType({
      slots: [
        { role: 'sorry', label: '保留名', targetType: '*' },
        { role: 'bad_int', label: '坏整数', valueType: 'integer', input: { kind: 'value', value: '007' } },
        { role: 'bad_bool', label: '坏布尔', valueType: 'boolean', input: { kind: 'value', value: '1' } },
        { role: 'bad_date', label: '坏日期', valueType: 'date', input: { kind: 'value', value: '2026-02-30' } },
        { role: 'bad_null', label: '坏空值', valueType: 'null', input: { kind: 'value', value: '' } },
        { role: 'bad_ptr', label: '坏指针', targetType: 'observation', valueType: 'integer', input: { kind: 'ref', instanceId: 'M1@1' } },
      ],
      component: { id: 'builtin.table', version: '1' },
      template: undefined,
    })

    await panel.simulateMessage({
      type: 'save',
      typeId: 'observation',
      version: 1,
      entry: invalidEntry,
    })
    const errReply = [...panel.postedMessages].reverse().find(m => m.type === 'status' && m.state === 'error')
    assert.ok(errReply, 'Invalid entry must produce localized error status')
    assert.ok(Array.isArray(errReply.errors) && errReply.errors.length >= 6)
    assert.equal(errReply.errors.some(e => e.slotIndex === 0 && e.code === 'RESERVED_ROLE'), true)
    assert.equal(errReply.errors.some(e => e.slotIndex === 1 && e.code === 'INVALID_INTEGER'), true)
    assert.equal(errReply.errors.some(e => e.slotIndex === 2 && e.code === 'INVALID_BOOLEAN'), true)
    assert.equal(errReply.errors.some(e => e.slotIndex === 3 && e.code === 'INVALID_DATE'), true)
    assert.equal(errReply.errors.some(e => e.slotIndex === 4 && e.code === 'INVALID_EXPLICIT_NULL'), true)
    assert.equal(errReply.errors.some(e => e.slotIndex === 5 && e.code === 'POINTER_TARGET_MISMATCH'), true)

    // Positive roundtrip: all 6 basic valueTypes + pointer + composite component/template + domain date
    const validEntry = makeRichObservationType()
    await panel.simulateMessage({
      type: 'draft',
      typeId: 'observation',
      version: 1,
      entry: validEntry,
    })
    assert.ok(
      kernel.getPublicApi().frontendServices.typeEditor.getDraft('observation'),
      'Staged draft must exist before confirmed save',
    )

    await panel.simulateMessage({
      type: 'save',
      typeId: 'observation',
      version: 1,
      entry: validEntry,
    })
    const savedMsg = [...panel.postedMessages].reverse().find(m => m.type === 'saved')
    assert.ok(savedMsg, 'Valid rich entry must save successfully')

    // Verify UniDit Types TreeView sees the exact saved type without coercion
    const uniditTree = adapter.treeViews.get('unidit.types')
    const treeNodes = await uniditTree.provider.getChildren()
    const obsNode = treeNodes.find(n => n.kind === 'type' && n.type.id === 'observation')
    assert.ok(obsNode, 'UniDit types tree must contain saved observation type')
    const savedType = obsNode.type
    assert.equal(savedType.slots[0].input.value, '007') // string preserved, not coerced to 7
    assert.equal(savedType.slots[1].valueType, 'integer')
    assert.equal(savedType.slots[2].valueType, 'number')
    assert.equal(savedType.slots[3].valueType, 'boolean')
    assert.equal(savedType.slots[4].valueType, 'date')
    assert.equal(savedType.slots[5].valueType, 'null')
    assert.deepEqual(savedType.slots[5].input, { kind: 'value', value: 'null' })
    assert.deepEqual(savedType.slots[6].input, { kind: 'ref', instanceId: 'M1@1', pointerId: 'ptr:torsion/M1' })
    assert.equal(savedType.slots[7].targetType, 'date')
    assert.equal(savedType.slots[7].valueType, undefined) // domain named "date" not coerced to valueType
    assert.deepEqual(savedType.component, { id: 'builtin.report', version: '1' })
    assert.deepEqual(savedType.template, validEntry.template)

    // Confirmed save cleaned up the draft
    assert.equal(kernel.getPublicApi().frontendServices.typeEditor.getDraft('observation'), undefined)

    await kernel.dispose()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('4. disabling UniDit switches UniMap cleanly to explicit local-fallback and disposes UniDit listeners/fences', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-85-disable-'))
  try {
    const adapter = createMockVscodeAdapter({
      globalStoragePath: tmpDir,
      workspaceFolders: [{ name: 'ws-dis', uri: { fsPath: path.join(tmpDir, 'ws'), toString: () => 'file:///ws-dis' } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel.start()

    // Activate both modules
    await kernel.dispatchCommand('unimap.editNodeTypes', { typeId: 'observation' })
    await kernel.dispatchCommand('unidit.types.refresh')
    const services = kernel.getPublicApi().frontendServices
    assert.ok(services.bus.getListenerCount('union.unidit') >= 1)

    // Disable UniDit in workspace
    await kernel.setModuleEnabled('unidit', false)
    assert.equal(kernel.isModuleEnabled('unidit'), false)
    assert.equal(kernel.isModuleActive('unidit'), false)
    assert.equal(services.bus.getListenerCount('union.unidit'), 0)
    assert.equal(services.fence.inflightCountForModule('union.unidit'), 0)

    // UniDit command is intercepted cleanly
    const blocked = await kernel.dispatchCommand('unidit.types.edit', { id: 'observation' })
    assert.equal(blocked.ok, false)
    assert.equal(blocked.reason, 'MODULE_DISABLED')

    // UniMap stays operational and enters explicit local-fallback mode
    const fallbackRes = await kernel.dispatchCommand('unimap.editNodeTypes', { typeId: 'observation' })
    assert.equal(fallbackRes.ok, true)
    assert.equal(fallbackRes.value.providerMode, 'local-fallback')
    assert.equal(fallbackRes.value.fallbackReason, 'UNIDIT_DISABLED')
    assert.equal(fallbackRes.value.inlineFallbackAvailable, true)
    assert.equal(fallbackRes.value.sourceFilePath, 'UniMap/node-types.umt')

    const panel = adapter.openedPanels[0]
    const mode = panel.postedMessages.findLast(m => m.type === 'host-mode')
    assert.equal(mode?.providerMode, 'local-fallback')
    assert.equal(mode.fallbackReason, 'UNIDIT_DISABLED')

    // Basic edit & save in UniMap works even while UniDit is disabled
    await kernel.getPublicApi().invokeContribution('event', 'unimap.typeSession', {
      action: 'setInstances',
      instances: [
        {
          id: 'M1@1',
          typeId: 'Torsion',
          valueType: 'integer',
          label: 'Torsion M1',
          reason: '已授权的 Torsion @1',
          preview: '{"angle":-4500}',
          pointerId: 'ptr:torsion/M1',
        },
      ],
    })
    const entry = makeRichObservationType({ name: '本地回退修改版' })
    await panel.simulateMessage({ type: 'ready' })
    await panel.simulateMessage({ type: 'save', typeId: 'observation', version: 1, entry })
    const savedMsg = [...panel.postedMessages].reverse().find(m => m.type === 'saved')
    assert.ok(savedMsg)
    assert.equal(savedMsg.providerMode, 'local-fallback')

    // Re-enable UniDit -> resumes shared session without duplicate module load
    await kernel.setModuleEnabled('unidit', true)
    const reenabledRes = await kernel.dispatchCommand('unidit.types.edit', { id: 'observation' })
    assert.equal(reenabledRes.ok, true)
    assert.equal(reenabledRes.value.reused, true)
    assert.equal(kernel.getLoadStats('unidit').loadCount, 1)

    await kernel.dispose()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('5. doc switch fence, sidebar refresh, save failure, conflict, in-flight draft bump & crash recovery', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-85-recovery-'))
  try {
    const draftDir = path.join(tmpDir, 'shared-drafts')
    const adapter1 = createMockVscodeAdapter({
      globalStoragePath: tmpDir,
      workspaceFolders: [{ name: 'ws-rec', uri: { fsPath: path.join(tmpDir, 'ws'), toString: () => 'file:///ws-rec' } }],
    })
    const kernel1 = new SingleHostKernel({
      adapter: adapter1,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
      draftStorageDir: draftDir,
    })
    await kernel1.start()

    const services1 = kernel1.getPublicApi().frontendServices
    let headRev = 'rev-1'
    let failNextSave = false
    let triggerConflict = false
    let resolveDelayedSave = null
    let catalogTypes = [makeRichObservationType({ name: '初始观测' })]

    services1.typeEditor.setBackend({
      async getCatalog(workspaceId, endpoint) {
        return {
          workspaceId,
          endpoint,
          filePath: 'UniMap/node-types.umt',
          types: catalogTypes,
          revisions: { observation: headRev },
          pending: [],
          diagnostics: {},
          providerMode: 'shared-gateway',
        }
      },
      async saveType(params) {
        if (failNextSave) {
          throw new Error('EACCES: backup dir read-only')
        }
        if (triggerConflict) {
          return {
            status: 'conflict',
            workspaceId: params.workspaceId,
            endpoint: params.endpoint,
            typeId: params.typeId,
            requestId: params.requestId,
            generation: params.generation,
            revision: 'rev-remote-2',
            catalog: {
              workspaceId: params.workspaceId,
              endpoint: params.endpoint,
              filePath: 'UniMap/node-types.umt',
              types: [makeRichObservationType({ name: '远端并发修改' })],
              revisions: { observation: 'rev-remote-2' },
              pending: [],
              diagnostics: {},
              providerMode: 'shared-gateway',
            },
          }
        }
        if (resolveDelayedSave) {
          await new Promise(resolve => {
            resolveDelayedSave = resolve
          })
        }
        headRev = `rev-saved-${params.generation}`
        catalogTypes = [params.type]
        return {
          status: 'saved',
          workspaceId: params.workspaceId,
          endpoint: params.endpoint,
          typeId: params.typeId,
          requestId: params.requestId,
          generation: params.generation,
          revision: headRev,
          catalog: {
            workspaceId: params.workspaceId,
            endpoint: params.endpoint,
            filePath: 'UniMap/node-types.umt',
            types: catalogTypes,
            revisions: { observation: headRev },
            pending: [],
            diagnostics: {},
            providerMode: 'shared-gateway',
          },
        }
      },
    })

    // Open shared editor & also open two workspace documents (A -> B -> A)
    await kernel1.dispatchCommand('unimap.editNodeTypes', { typeId: 'observation' })
    await kernel1.dispatchCommand('unidit.types.refresh')
    const docA = services1.bus.openDocument({ fsPath: path.join(tmpDir, 'ws', 'a.md'), content: 'docA' })
    const docB = services1.bus.openDocument({ fsPath: path.join(tmpDir, 'ws', 'b.md'), content: 'docB', activate: false })
    services1.documents.stageDocumentDraft({ moduleId: 'union.unimap', docKey: docA.docKey, content: 'unrelated-doc-draft' })

    let resolvePreviewA
    const slowPreview = kernel1.getPublicApi().invokeContribution('event', 'unidit.typeSession', {
      action: 'requestDocPreview',
      docKey: docA.docKey,
      render: () => new Promise(resolve => {
        resolvePreviewA = resolve
      }),
    })
    // Switch doc A -> B -> A while preview is in flight
    services1.bus.setActiveDocument(docB.docKey)
    services1.bus.setActiveDocument(docA.docKey)
    resolvePreviewA({ html: '<p>STALE</p>' })
    const previewRes = await slowPreview
    assert.equal(previewRes.ok, false)
    assert.equal(previewRes.reason, 'STALE_EPOCH')

    // Stage draft v1 on observation
    const panel = adapter1.openedPanels[0]
    await panel.simulateMessage({ type: 'ready' })
    await panel.simulateMessage({
      type: 'draft',
      typeId: 'observation',
      version: 1,
      entry: makeRichObservationType({ name: '本地未保存草稿v1' }),
    })

    // Sidebar refresh must NOT wipe the staged draft
    await kernel1.dispatchCommand('unidit.types.refresh')
    assert.equal(services1.typeEditor.getDraft('observation')?.payload.entry.name, '本地未保存草稿v1')

    // Save failure preserves draft & records error; unrelated docA draft untouched
    failNextSave = true
    await panel.simulateMessage({
      type: 'save',
      typeId: 'observation',
      version: 1,
      entry: makeRichObservationType({ name: '本地未保存草稿v1' }),
    })
    const failStatus = [...panel.postedMessages].reverse().find(m => m.type === 'status' && m.state === 'error')
    assert.ok(failStatus)
    assert.match(failStatus.message, /EACCES/)
    assert.equal(services1.typeEditor.getDraft('observation')?.payload.entry.name, '本地未保存草稿v1')
    assert.ok(services1.drafts.readDraft({ workspaceId: services1.bus.activeWorkspace.workspaceId, docKey: docA.docKey, moduleId: 'union.unimap', kind: 'document' }))
    failNextSave = false

    // Conflict preserves local draft
    triggerConflict = true
    await panel.simulateMessage({
      type: 'save',
      typeId: 'observation',
      version: 1,
      entry: makeRichObservationType({ name: '本地未保存草稿v1' }),
    })
    const conflictStatus = [...panel.postedMessages].reverse().find(m => m.type === 'status' && m.state === 'conflict')
    assert.ok(conflictStatus)
    assert.equal(services1.typeEditor.getDraft('observation')?.payload.entry.name, '本地未保存草稿v1')
    triggerConflict = false

    // Simulate abnormal exit / host restart before save succeeds -> draft survives on disk and recovers in new kernel
    await kernel1.dispose()

    const adapter2 = createMockVscodeAdapter({
      globalStoragePath: tmpDir,
      workspaceFolders: [{ name: 'ws-rec', uri: { fsPath: path.join(tmpDir, 'ws'), toString: () => 'file:///ws-rec' } }],
    })
    const kernel2 = new SingleHostKernel({
      adapter: adapter2,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
      draftStorageDir: draftDir,
    })
    await kernel2.start()

    const services2 = kernel2.getPublicApi().frontendServices
    services2.typeEditor.setBackend({
      async getCatalog(workspaceId, endpoint) {
        return {
          workspaceId,
          endpoint,
          filePath: 'UniMap/node-types.umt',
          types: catalogTypes,
          revisions: { observation: headRev },
          pending: [],
          diagnostics: {},
          providerMode: 'shared-gateway',
        }
      },
      async saveType(params) {
        if (resolveDelayedSave) {
          await new Promise(resolve => {
            resolveDelayedSave = resolve
          })
        }
        headRev = `rev-recovered-${params.generation}`
        catalogTypes = [params.type]
        return {
          status: 'saved',
          workspaceId: params.workspaceId,
          endpoint: params.endpoint,
          typeId: params.typeId,
          requestId: params.requestId,
          generation: params.generation,
          revision: headRev,
          catalog: {
            workspaceId: params.workspaceId,
            endpoint: params.endpoint,
            filePath: 'UniMap/node-types.umt',
            types: catalogTypes,
            revisions: { observation: headRev },
            pending: [],
            diagnostics: {},
            providerMode: 'shared-gateway',
          },
        }
      },
    })

    // Reopen from UniDit entrypoint -> recovers the draft saved by UniMap before restart!
    await kernel2.dispatchCommand('unidit.types.edit', { id: 'observation' })
    const recoveredPanel = adapter2.openedPanels[0]
    await recoveredPanel.simulateMessage({ type: 'ready' })
    const initAfterCrash = recoveredPanel.postedMessages.find(m => m.type === 'init')
    assert.ok(initAfterCrash.drafts.some(d => d.typeId === 'observation' && d.entry.name === '本地未保存草稿v1'))

    // Test draftVersion guard: if newer draft v2 arrives while save for v1 is in flight, v2 is preserved!
    let releaseSave
    let holdNextSave = true
    services2.typeEditor.setBackend({
      async getCatalog(workspaceId, endpoint) {
        return {
          workspaceId,
          endpoint,
          filePath: 'UniMap/node-types.umt',
          types: catalogTypes,
          revisions: { observation: headRev },
          pending: [],
          diagnostics: {},
          providerMode: 'shared-gateway',
        }
      },
      async saveType(params) {
        if (holdNextSave) {
          holdNextSave = false
          await new Promise(resolve => {
            releaseSave = resolve
          })
        }
        headRev = `rev-inflight-${params.generation}`
        catalogTypes = [params.type]
        return {
          status: 'saved',
          workspaceId: params.workspaceId,
          endpoint: params.endpoint,
          typeId: params.typeId,
          requestId: params.requestId,
          generation: params.generation,
          revision: headRev,
          catalog: {
            workspaceId: params.workspaceId,
            endpoint: params.endpoint,
            filePath: 'UniMap/node-types.umt',
            types: catalogTypes,
            revisions: { observation: headRev },
            pending: [],
            diagnostics: {},
            providerMode: 'shared-gateway',
          },
        }
      },
    })

    const inflightSave = services2.typeEditor.saveType({ typeId: 'observation' })
    // User types newer edit (version 2) while save for version 1 is still in flight
    services2.typeEditor.stageDraft({
      typeId: 'observation',
      version: 2,
      entry: makeRichObservationType({ name: '保存期间新输入v2' }),
    })
    releaseSave()
    const receipt1 = await inflightSave
    assert.equal(receipt1.status, 'saved')
    // Draft v2 MUST NOT be deleted when v1 save completes!
    assert.equal(services2.typeEditor.getDraft('observation')?.payload.entry.name, '保存期间新输入v2')

    // Rebase and confirm save for latest draftVersion -> NOW draft is cleaned up
    services2.typeEditor.discardDraft('observation')
    services2.typeEditor.stageDraft({
      typeId: 'observation',
      version: 3,
      entry: makeRichObservationType({ name: '最终确认保存v3' }),
      revision: headRev,
    })
    const receipt2 = await services2.typeEditor.saveType({ typeId: 'observation' })
    assert.equal(receipt2.status, 'saved')
    assert.equal(services2.typeEditor.getDraft('observation'), undefined)
    // Unrelated docA draft still survives
    assert.ok(services2.drafts.readDraft({ workspaceId: services2.bus.activeWorkspace.workspaceId, docKey: docA.docKey, moduleId: 'union.unimap', kind: 'document' }))

    await kernel2.dispose()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('6. clean listener, command, and panel disposal when UniMap or UniDit is disabled', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-85-dispose-'))
  try {
    const adapter = createMockVscodeAdapter({
      globalStoragePath: tmpDir,
      workspaceFolders: [{ name: 'ws-disp', uri: { fsPath: path.join(tmpDir, 'ws'), toString: () => 'file:///ws-disp' } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel.start()

    // Open shared panel from UniDit (when UniMap is enabled but headless) -> UniDit owns the panel
    const res1 = await kernel.dispatchCommand('unidit.types.edit', { id: 'concept' })
    assert.equal(res1.ok, true)
    assert.equal(adapter.openedPanels.length, 1)
    const panel = adapter.openedPanels[0]
    assert.equal(panel.disposed, false)

    // Disable UniDit -> panel & listeners must dispose cleanly
    await kernel.setModuleEnabled('unidit', false)
    assert.equal(panel.disposed, true)
    const services = kernel.getPublicApi().frontendServices
    assert.equal(services.bus.getListenerCount('union.unidit'), 0)
    assert.equal(services.fence.inflightCountForModule('union.unidit'), 0)

    // UniMap still opens a clean local-fallback panel on demand
    const res2 = await kernel.dispatchCommand('unimap.editNodeTypes', { typeId: 'concept' })
    assert.equal(res2.ok, true)
    assert.equal(res2.value.providerMode, 'local-fallback')
    assert.equal(adapter.openedPanels.length, 2)
    assert.equal(adapter.openedPanels[1].disposed, false)

    // Disable UniMap -> cleans up UniMap panel & listeners cleanly
    await kernel.setModuleEnabled('unimap', false)
    assert.equal(adapter.openedPanels[1].disposed, true)
    assert.equal(services.bus.getListenerCount('union.unimap'), 0)
    assert.equal(services.fence.inflightCountForModule('union.unimap'), 0)

    await kernel.dispose()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test.after(() => {
  fs.rmSync(compileDir, { recursive: true, force: true })
})

test('UniMap/UniDit panel recompilation cannot silently skip strict checks or clear the draft on failure', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-type-compile-'))
  const adapter = createMockVscodeAdapter({
    globalStoragePath: dir,
    workspaceFolders: [{name: 'types', uri: { fsPath: path.join(dir, 'ws'), toString: () => 'file:///types' }}],
  })
  const kernel = new SingleHostKernel({ adapter, manifestReport, packageManifest, builtinBaseDir: path.join(compileDir, 'dist') })
  try {
    await kernel.start()
    await kernel.dispatchCommand('unimap.editNodeTypes', {typeId: 'A'})
    const panel = adapter.openedPanels[0]
    await panel.simulateMessage({type: 'ready'})
    const entry = { id:'A', name:'样本', slots:[{role:'mass',label:'质量',valueType:'number', multiplicity:'1'}] }
    const changed = { ...entry, slots: [] }
    const compile = { scope:'current', strict:true, keep:false, instances:'references' }
    const editor = kernel.getPublicApi().frontendServices.typeEditor
    await panel.simulateMessage({type:'save', typeId:'A', version:1, entry})
    const saved = panel.postedMessages.at(-1)
    assert.equal(saved.type,'saved')
    await panel.simulateMessage({type:'save', typeId:'A', version:2, revision:saved.revision, entry:changed,compile})
    assert.equal(panel.postedMessages.at(-1).state,'error')
    assert.match(panel.postedMessages.at(-1).message,/mass/)
    assert.equal(editor.currentCatalog.revisions.A,saved.revision)
    assert.deepEqual(editor.getDraft('A').payload.entry,changed)
    if (process.env.UNION_TEST_LEAN === '1') {
      await panel.simulateMessage({type:'save',typeId:'A',version:3,revision:saved.revision,entry:changed,
        compile:{...compile,strict:false,keep:true}})
      const receipt = panel.postedMessages.at(-1)
      assert.equal(receipt.type,'saved', receipt.message)
      assert.match(receipt.compileMessage,/\.olean/)
      assert.match(receipt.compileMessage,/mass/)
      assert.notEqual(receipt.revision,saved.revision)
      assert.equal(editor.getDraft('A'),undefined)
      assert.equal(fs.readdirSync(dir,{recursive:true,encoding:'utf8'}).filter(name=>name.endsWith('.olean')).length,1)
    }
  } finally {
    await kernel.dispose()
    fs.rmSync(dir,{recursive:true,force:true})
  }
})

test('reopening either editor panel in the same host inherits the last draft generation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-type-reopen-'))
  const adapter = createMockVscodeAdapter({
    globalStoragePath: dir,
    workspaceFolders: [{ name:'types', uri:{fsPath:path.join(dir,'ws'), toString:()=>'file:///types'} }],
  })
  const kernel = new SingleHostKernel({ adapter, manifestReport, packageManifest, builtinBaseDir:path.join(compileDir,'dist') })
  try {
    await kernel.start()
    const typeId = 'sample'
    const entry = {id:typeId,name:'首个定义',slots:[]}
    await kernel.dispatchCommand('unimap.editNodeTypes', { typeId })
    const first = adapter.openedPanels.at(-1)
    await first.simulateMessage({ type:'ready' })
    await first.simulateMessage({ type:'save',typeId,entry,version:7 })
    const saved = first.postedMessages.at(-1)
    assert.equal(saved.type, 'saved')
    first.dispose()
    await kernel.dispatchCommand('unidit.types.edit',{id:typeId})
    const second = adapter.openedPanels.at(-1)
    assert.notEqual(first,second)
    await second.simulateMessage({ type:'ready' })
    const init = second.postedMessages.find(m => m.type === 'init')
    const version = (init.versions[typeId] ?? 0) + 1
    const revision = init.revisions[typeId]
    const updated = { ...entry, name:'再次修改' }
    await second.simulateMessage({type:'draft',version,typeId,revision,entry:updated})
    await second.simulateMessage({type:'save',version,typeId,revision,entry:updated})
    assert.equal(second.postedMessages.at(-1).entry.name,'再次修改')
    assert.notEqual(second.postedMessages.at(-1).revision,saved.revision)
    const latest = second.postedMessages.filter(m=>m.type==='catalog').at(-1)
    assert.equal(latest.entries.find(t=>t.id===typeId).name, '再次修改')
  } finally {
    await kernel.dispose()
    fs.rmSync(dir,{recursive:true,force:true})
  }
})

async function draftPanel(dir, command) {
  const adapter = createMockVscodeAdapter({
    globalStoragePath: dir,
    workspaceFolders: [{ name: 'types', uri: { fsPath: path.join(dir, 'ws'), toString: () => 'file:///types' } }],
  })
  const kernel = new SingleHostKernel({ adapter, manifestReport, packageManifest, builtinBaseDir: path.join(compileDir, 'dist') })
  await kernel.start()
  await kernel.dispatchCommand(command)
  const panel = adapter.openedPanels.at(-1)
  await panel.simulateMessage({ type: 'ready' })
  return { kernel, panel, editor: kernel.getPublicApi().frontendServices.typeEditor }
}

for (const command of ['unimap.editNodeTypes', 'unidit.types.edit']) {
  test(command + ' recovers unsaved new types and failed recompilations after restart', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-new-type-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const { kernel, panel } = await draftPanel(dir, command)
    const first = { id: 'custom-type', name: '未保存的新类型', slots: [] }
    const second = { id: 'custom-type-2', name: '严格编译失败', slots: [
      { role: 'mass', label: '质量', valueType: 'number', multiplicity: '1', input: { kind: 'hole' } },
    ] }
    try {
      await panel.simulateMessage({ type: 'select', typeId: first.id })
      await panel.simulateMessage({ type: 'draft', typeId: first.id, entry: first, version: 5, revision: 'new' })
      await panel.simulateMessage({ type: 'select', typeId: second.id })
      await panel.simulateMessage({
        type: 'save', typeId: second.id, entry: second, version: 8, revision: 'new',
        compile: { scope: 'current', strict: true, keep: false, instances: 'references' },
      })
      assert.match(panel.postedMessages.at(-1).message, /待补全/)
    } finally {
      await kernel.dispose()
    }
    const reopened = await draftPanel(dir, command)
    t.after(() => reopened.kernel.dispose())
    const init = reopened.panel.postedMessages.find(m => m.type === 'init')
    assert.deepEqual(init.entries, [])
    assert.deepEqual(init.drafts.find(d => d.typeId === first.id)?.entry, first)
    assert.deepEqual(init.drafts.find(d => d.typeId === second.id)?.entry, second)
    assert.equal(init.versions[first.id], 5)
    assert.equal(init.versions[second.id], 8)
    await reopened.panel.simulateMessage({ type: 'select', typeId: first.id })
    await reopened.panel.simulateMessage({ type: 'recover', typeId: first.id })
    await reopened.panel.simulateMessage({ type: 'save', typeId: first.id, entry: first, version: 5, revision: 'new' })
    assert.equal(reopened.panel.postedMessages.at(-1).type, 'saved')
    assert.equal(reopened.editor.getDraft(first.id), undefined)
    assert.deepEqual(reopened.editor.getDraft(second.id).payload.entry, second)
  })

  test(command + ' rejects stale save messages without committing another draft', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-old-save-'))
    const { kernel, panel, editor } = await draftPanel(dir, command)
    t.after(async () => {
      await kernel.dispose()
      fs.rmSync(dir, { recursive: true, force: true })
    })
    const typeId = 'custom-type'
    const entry = { id: typeId, name: '尚未确认的草稿', slots: [] }
    await panel.simulateMessage({ type: 'select', typeId })
    await panel.simulateMessage({ type: 'draft', typeId, entry, version: 5, revision: 'new' })
    await panel.simulateMessage({ type: 'save', typeId, entry: { ...entry, name: '旧输入' }, version: 4, revision: 'new' })
    const result = panel.postedMessages.at(-1)
    assert.equal(result.type, 'status')
    assert.equal(result.state, 'error')
    assert.equal(result.version, 4)
    assert.equal(editor.currentCatalog.types.length, 0)
    assert.deepEqual(editor.getDraft(typeId).payload.entry, entry)
  })
}

test('both panels report cross-window draft conflicts without losing the other draft', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-parallel-editors-'))
  const a = await draftPanel(dir, 'unimap.editNodeTypes')
  const b = await draftPanel(dir, 'unidit.types.edit')
  t.after(async () => {
    await a.kernel.dispose()
    await b.kernel.dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  for (const [writer, other, typeId] of [[a, b, 'A'], [b, a, 'B']]) {
    const entry = { id: typeId, name: '另一窗口原稿', slots: [] }
    await writer.panel.simulateMessage({ type: 'draft', typeId, version: 1, entry })
    await other.panel.simulateMessage({ type: 'draft', typeId, version: 2, entry: { ...entry, name: '误覆盖' } })
    const message = other.panel.postedMessages.at(-1)
    assert.equal(message.type, 'status')
    assert.equal(message.state, 'error')
    assert.equal(message.version, 2)
    assert.match(message.message, /另一窗口/)
    assert.deepEqual(writer.editor.getDraft(typeId).payload.entry, entry)
  }
})
