import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSingleHostVsix } from '../scripts/build-vsix.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const unionDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(unionDir, '..')

const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-88-research-compile-'))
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
      let disposed = false
      const panel = {
        viewType,
        title,
        get disposed() {
          return disposed
        },
        webview: { html: '', options: {} },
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
      for (const l of openDocListeners) await l(doc)
    },
  }
}

test('1. empty startup loads zero research modules and triggers isolate target module', async () => {
  const draftDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-88-drafts-1-'))
  try {
    const adapter = createMockVscodeAdapter()
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
      draftStorageDir: draftDir,
    })
    await kernel.start()

    assert.equal(kernel.getLoadStats('unisearch').loadCount, 0)
    assert.equal(kernel.getLoadStats('unipapers').loadCount, 0)
    assert.equal(kernel.getLoadStats('unianki').loadCount, 0)
    assert.deepEqual(kernel.getDiagnostics().activatedModules, [])

    const searchView = adapter.webviewViews.get('unisearch.sidebar')
    const wv = { viewType: 'unisearch.sidebar', webview: { html: '', options: {} } }
    await searchView.resolveWebviewView(wv, {}, {})
    assert.match(wv.webview.html, /UniSearch/)
    assert.equal(kernel.getLoadStats('unisearch').loadCount, 1)
    assert.equal(kernel.getLoadStats('unipapers').loadCount, 0)
    assert.equal(kernel.getLoadStats('unianki').loadCount, 0)

    await kernel.dispose()
  } finally {
    fs.rmSync(draftDir, { recursive: true, force: true })
  }
})

test('2. UniSearch offline index, controlled FlowEngine web search, bypass rejection, and revoke/offline isolation', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-88-search-ws-'))
  const draftDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-88-search-drafts-'))
  try {
    const uswlPath = path.join(wsDir, 'papers.uswl')
    fs.writeFileSync(
      uswlPath,
      JSON.stringify({
        name: 'Sparse Attention Reading List',
        links: [{ url: 'https://arxiv.org/abs/2307.08691', title: 'FlashAttention-2', tags: ['attention'] }],
      }),
      'utf8',
    )

    const adapter = createMockVscodeAdapter({
      workspaceFolders: [{ name: 'search-ws', uri: { fsPath: wsDir, toString: () => `file://${wsDir}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
      draftStorageDir: draftDir,
    })
    await kernel.start()

    const hostApi = kernel.getPublicApi()

    // Trigger via .uswl language -> loads ONLY unisearch and indexes link offline
    await adapter.emitOpenTextDocument({
      languageId: 'unisearch-weblinks',
      uri: { scheme: 'file', fsPath: uswlPath, toString: () => `file://${uswlPath}` },
    })
    await kernel.activateModule('unisearch', 'language:unisearch-weblinks')
    assert.equal(kernel.getLoadStats('unisearch').loadCount, 1)
    assert.equal(kernel.getLoadStats('unipapers').loadCount, 0)

    // Add another offline snapshot
    await hostApi.invokeContribution('event', 'unisearch.session', {
      action: 'indexSnapshot',
      docId: 'snap-flash-3',
      title: 'FlashAttention-3 Synthetic Snapshot',
      snippet: 'Asynchronous Tensor Core WGMMA pipeline for long context.',
      tags: ['attention', 'gpu'],
    })

    // Offline search works with FlowEngine completely offline
    const offlineRes = await adapter.executeCommand('unisearch.quickSearch', {
      query: 'FlashAttention',
      mode: 'offline',
    })
    assert.equal(offlineRes.ok, true)
    assert.equal(offlineRes.value.hits.length, 2)

    // Direct network bypass attempts are strictly rejected
    for (const key of ['bypassFlowEngine', 'directFetch', 'rawFetch', 'fetchFn', 'externalUrl', 'unproxied', 'directNetwork']) {
      await assert.rejects(
        () =>
          hostApi.invokeContribution('event', 'unisearch.session', {
            action: 'searchWeb',
            query: 'FlashAttention',
            [key]: true,
          }),
        (err) => err?.code === 'DIRECT_NETWORK_BYPASS_FORBIDDEN',
      )
    }

    // FlowEngine offline rejects web search (never falls back to direct network)
    await assert.rejects(
      () =>
        hostApi.invokeContribution('event', 'unisearch.session', {
          action: 'searchWeb',
          query: 'FlashAttention',
        }),
      (err) => err?.code === 'FLOW_ENGINE_OFFLINE',
    )

    // Panel HTML surfaces explicit FLOW_ENGINE_OFFLINE alert instead of empty list
    const panelRes = await adapter.executeCommand('unisearch.openBrowser')
    assert.equal(panelRes.ok, true)
    assert.match(adapter.openedPanels.at(-1).webview.html, /FLOW_ENGINE_OFFLINE/)

    // Inject controlled FlowEngine transport -> web search succeeds
    let transportCalls = 0
    await hostApi.invokeContribution('event', 'unisearch.session', {
      action: 'setFlowTransport',
      online: true,
      transport: async ({ query, sessionId }) => {
        transportCalls++
        assert.ok(sessionId.length > 0)
        return {
          provider: 'flowengine-synthetic',
          hits: [
            {
              title: `FlowEngine Hit: ${query}`,
              url: 'https://arxiv.org/abs/2407.08608',
              snippet: 'Controlled search via FlowEngine execution backend.',
              tags: ['flowengine'],
            },
          ],
        }
      },
    })

    const webRes = await hostApi.invokeContribution('event', 'unisearch.session', {
      action: 'searchWeb',
      query: 'FlashAttention',
    })
    assert.equal(transportCalls, 1)
    assert.equal(webRes.provider, 'flowengine-synthetic')
    assert.equal(webRes.hits.length, 1)
    assert.equal(webRes.hits[0].origin, 'flowengine-web')

    // Capture web hit into offline index idempotently
    const cap1 = await hostApi.invokeContribution('event', 'unisearch.session', {
      action: 'captureHit',
      hit: webRes.hits[0],
    })
    const cap2 = await hostApi.invokeContribution('event', 'unisearch.session', {
      action: 'captureHit',
      hit: webRes.hits[0],
    })
    assert.equal(cap1.deduplicated, false)
    assert.equal(cap2.deduplicated, true)

    // Revoke web permission -> web search fails with SESSION_INVALIDATED, offline index still works
    await hostApi.invokeContribution('event', 'unisearch.session', { action: 'revokeWebGrant' })
    await assert.rejects(
      () =>
        hostApi.invokeContribution('event', 'unisearch.session', {
          action: 'searchWeb',
          query: 'FlashAttention',
        }),
      (err) => err?.code === 'SESSION_INVALIDATED',
    )
    assert.equal(transportCalls, 1)

    const stillOffline = await hostApi.invokeContribution('event', 'unisearch.session', {
      action: 'searchOffline',
      query: 'FlowEngine',
    })
    assert.equal(stillOffline.length, 1)

    // Re-grant & verify workspace switch during in-flight FlowEngine call discards stale results
    await hostApi.invokeContribution('event', 'unisearch.session', { action: 'grantWebAuth' })
    await hostApi.invokeContribution('event', 'unisearch.session', {
      action: 'setFlowTransport',
      online: true,
      transport: async ({ query }) => {
        hostApi.frontendServices.bus.switchWorkspace({
          workspaceId: path.join(wsDir, 'ws-other'),
          workspaceRoot: path.join(wsDir, 'ws-other'),
        })
        return {
          provider: 'flowengine-synthetic',
          hits: [{ title: query, url: 'https://arxiv.org/abs/1706.03762', snippet: 'stale' }],
        }
      },
    })
    await assert.rejects(
      () =>
        hostApi.invokeContribution('event', 'unisearch.session', {
          action: 'searchWeb',
          query: 'Attention',
        }),
      (err) => err?.code === 'STALE_WORKSPACE',
    )

    await kernel.dispose()
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true })
    fs.rmSync(draftDir, { recursive: true, force: true })
  }
})

test('3. UniPapers -> UniAnki PDF page/selection/annotation -> card provenance, deduplication, tab reopen, FSRS & moved/missing errors', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-88-papers-ws-'))
  const draftDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-88-papers-drafts-'))
  try {
    const pdfPath = path.join(wsDir, 'attention-synthetic.pdf')
    const originalPdfText = [
      '%PDF-1.4',
      '% PAGE 1',
      'Attention Is All You Need introduces the Transformer architecture without recurrence.',
      '% PAGE 2',
      'Scaled Dot-Product Attention computes softmax(Q K^T / sqrt(d_k)) V in parallel.',
    ].join('\n')
    fs.writeFileSync(pdfPath, originalPdfText, 'utf8')

    const adapter = createMockVscodeAdapter({
      workspaceFolders: [{ name: 'research-ws', uri: { fsPath: wsDir, toString: () => `file://${wsDir}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
      draftStorageDir: draftDir,
    })
    await kernel.start()

    const hostApi = kernel.getPublicApi()

    // 1. Open PDF via unipapers.pdfViewer customEditor
    const pdfEditor = adapter.customEditors.get('unipapers.pdfViewer')
    const pdfUri = { fsPath: pdfPath, scheme: 'file', toString: () => `file://${pdfPath}` }
    const customDoc = await pdfEditor.openCustomDocument(pdfUri, {}, {})
    const pdfPanel1 = adapter.createWebviewPanel('unipapers.pdfViewer', 'attention-synthetic.pdf')
    await pdfEditor.resolveCustomEditor(customDoc, pdfPanel1, {})
    assert.equal(kernel.getLoadStats('unipapers').loadCount, 1)
    assert.equal(kernel.getLoadStats('unianki').loadCount, 0)

    const pSnap0 = await hostApi.invokeContribution('event', 'unipapers.session', { action: 'getSnapshot' })
    const docId = pSnap0.activeDocId
    assert.ok(docId)

    // 2. Select passage on Page 2 & annotate
    const targetPhrase = 'softmax(Q K^T / sqrt(d_k)) V'
    const selection = await hostApi.invokeContribution('event', 'unipapers.session', {
      action: 'selectPassage',
      docId,
      page: 2,
      selectedText: targetPhrase,
    })
    assert.equal(selection.page, 2)
    assert.equal(selection.selectedText, targetPhrase)
    assert.match(selection.anchor, /^p=2;char=/)
    assert.match(selection.digest, /^[0-9a-f]{64}$/)

    // Verify selection was emitted to host contextBus
    const busSel = hostApi.frontendServices.bus.activeSelection
    assert.equal(busSel.kind, 'pdf-annotation')
    assert.equal(busSel.primaryId, selection.sourceUri)

    const ann1 = await hostApi.invokeContribution('event', 'unipapers.session', {
      action: 'annotate',
      selection,
      note: '关键缩放因子 sqrt(d_k) 防止梯度消失',
    })
    const ann2 = await hostApi.invokeContribution('event', 'unipapers.session', {
      action: 'annotate',
      selection,
      note: '关键缩放因子 sqrt(d_k) 防止梯度消失',
    })
    assert.equal(ann1.deduplicated, false)
    assert.equal(ann2.deduplicated, true)

    // TreeView groups annotations by page
    const annTree = adapter.treeViews.get('unipapers.annotationsView')
    const roots = await annTree.provider.getChildren()
    assert.equal(roots.length, 2)
    assert.equal(roots[1].label, '第 2 页')

    // Export product (.md + .json)
    const expRes = await adapter.executeCommand('unipapers.exportAnnotationsProduct', {
      docId,
      format: 'both',
      outDir: wsDir,
    })
    assert.equal(expRes.ok, true)
    assert.equal(expRes.value.count, 1)
    assert.equal(fs.existsSync(expRes.value.writtenPaths[0]), true)

    // 3. Close PDF tab and reopen -> restores exact Page 2, selection, and annotations
    pdfPanel1.dispose()
    const pdfPanel2 = adapter.createWebviewPanel('unipapers.pdfViewer', 'attention-synthetic.pdf')
    await pdfEditor.resolveCustomEditor(customDoc, pdfPanel2, {})
    assert.match(pdfPanel2.webview.html, /Page: <strong>2 \/ 2<\/strong>/)
    assert.match(pdfPanel2.webview.html, /softmax\(Q K\^T \/ sqrt\(d_k\)\) V/)

    // 4. Generate Anki card from active bus selection (without passing explicit selection)
    const cardRes1 = await adapter.executeCommand('unianki.newNote', {
      annotationId: ann1.annotation.id,
      modelId: 'basic',
    })
    assert.equal(cardRes1.ok, true)
    const gen1 = cardRes1.value
    assert.equal(gen1.deduplicated, false)
    assert.equal(gen1.cards.length, 1)
    assert.equal(gen1.provenance.docId, docId)
    assert.equal(gen1.provenance.page, 2)
    assert.equal(gen1.provenance.anchor, selection.anchor)
    assert.equal(gen1.provenance.digest, selection.digest)
    assert.equal(gen1.note.sourcePointer, selection.sourceUri)

    // Repeat card generation sequentially AND concurrently -> idempotent deduplication
    const [genDup1, genDup2] = await Promise.all([
      hostApi.invokeContribution('event', 'unianki.session', {
        action: 'generateCard',
        selection,
        annotationId: ann1.annotation.id,
        modelId: 'basic',
      }),
      hostApi.invokeContribution('event', 'unianki.session', {
        action: 'generateCard',
        selection,
        annotationId: ann1.annotation.id,
        modelId: 'basic',
      }),
    ])
    assert.equal(genDup1.deduplicated, true)
    assert.equal(genDup2.deduplicated, true)
    const allCards = await hostApi.invokeContribution('event', 'unianki.session', { action: 'listCards' })
    assert.equal(allCards.length, 1)

    // 5. FSRS-5 review + undo
    const cardId = gen1.cards[0].id
    const q1 = await hostApi.invokeContribution('event', 'unianki.session', { action: 'reviewQueue' })
    assert.equal(q1.length, 1)
    const rev1 = await hostApi.invokeContribution('event', 'unianki.session', {
      action: 'answerCard',
      cardId,
      rating: 3,
    })
    assert.equal(rev1.nextCard.reps, 1)
    const undo1 = await hostApi.invokeContribution('event', 'unianki.session', { action: 'undoReview' })
    assert.equal(undo1.restored, true)
    assert.equal(undo1.card.reps, 0)

    // 6. Jump back from card to UniPapers source -> locates Page 2 & exact text
    const jumpOk = await adapter.executeCommand('unianki.inspectCardLineage', { cardId })
    assert.equal(jumpOk.ok, true)
    assert.equal(jumpOk.value.page, 2)
    assert.equal(jumpOk.value.selectedText, targetPhrase)

    // 7. Mutate PDF page content on disk -> STALE_SOURCE
    fs.writeFileSync(pdfPath, originalPdfText.replace('sqrt(d_k)', 'sqrt(d_v)'), 'utf8')
    await assert.rejects(
      () => hostApi.invokeContribution('event', 'unianki.session', { action: 'jumpToSource', cardId }),
      (err) => err?.code === 'STALE_SOURCE',
    )

    // 8. Restore text and move PDF on disk -> PAPER_SOURCE_MOVED
    fs.writeFileSync(pdfPath, originalPdfText, 'utf8')
    const movedPdfPath = path.join(wsDir, 'attention-moved.pdf')
    fs.renameSync(pdfPath, movedPdfPath)
    await assert.rejects(
      () => hostApi.invokeContribution('event', 'unianki.session', { action: 'jumpToSource', cardId }),
      (err) => err?.code === 'PAPER_SOURCE_MOVED',
    )
    await assert.rejects(
      () =>
        hostApi.invokeContribution('event', 'unianki.session', {
          action: 'generateCard',
          selection,
          front: 'Another card from moved PDF',
        }),
      (err) => err?.code === 'PAPER_SOURCE_MOVED',
    )

    // 9. Delete moved PDF -> PAPER_SOURCE_MISSING
    fs.unlinkSync(movedPdfPath)
    await assert.rejects(
      () => hostApi.invokeContribution('event', 'unianki.session', { action: 'jumpToSource', cardId }),
      (err) => err?.code === 'PAPER_SOURCE_MISSING',
    )
    await assert.rejects(
      () =>
        hostApi.invokeContribution('event', 'unianki.session', {
          action: 'generateCard',
          selection,
          front: 'Another card from missing PDF',
        }),
      (err) => err?.code === 'PAPER_SOURCE_MISSING',
    )

    await kernel.dispose()
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true })
    fs.rmSync(draftDir, { recursive: true, force: true })
  }
})

test('4. UniStorage optional capability discovery: disabled, unauthorized, RPC failure, and duplicate mount', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-88-storage-ws-'))
  const draftDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-88-storage-drafts-'))
  try {
    const adapter = createMockVscodeAdapter({
      workspaceFolders: [{ name: 'storage-ws', uri: { fsPath: wsDir, toString: () => `file://${wsDir}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
      draftStorageDir: draftDir,
    })
    await kernel.start()

    const hostApi = kernel.getPublicApi()

    // A) UniStorage active then disabled -> explicit UNISTORAGE_DISABLED + fallbackMode: 'external' (never empty success)
    await kernel.activateModule('unistorage')
    await kernel.setModuleEnabled('unistorage', false)
    const pDisabled = await adapter.executeCommand('unipapers.selectWorkingDir', { mode: 'unistorage' })
    const aDisabled = await adapter.executeCommand('unianki.selectWorkingDir', { mode: 'unistorage' })
    assert.equal(pDisabled.value.ok, false)
    assert.equal(pDisabled.value.errorCode, 'UNISTORAGE_DISABLED')
    assert.equal(pDisabled.value.fallbackMode, 'external')
    assert.equal(aDisabled.value.ok, false)
    assert.equal(aDisabled.value.errorCode, 'UNISTORAGE_DISABLED')
    assert.equal(aDisabled.value.fallbackMode, 'external')

    const openMat = await adapter.executeCommand('unipapers.openUniMaterials')
    assert.equal(openMat.value.ok, false)
    assert.equal(openMat.value.errorCode, 'UNISTORAGE_DISABLED')
    assert.equal(openMat.value.alternativeAction.mode, 'external')

    // B) Re-enable UniStorage, simulate unauthorized -> UNISTORAGE_UNAUTHORIZED
    await kernel.setModuleEnabled('unistorage', true)
    await hostApi.invokeContribution('event', 'unipapers.session', {
      action: 'setStorageProbe',
      authorized: false,
    })
    await hostApi.invokeContribution('event', 'unianki.session', {
      action: 'setStorageProbe',
      authorized: false,
    })
    const pUnauth = await adapter.executeCommand('unipapers.selectWorkingDir', { mode: 'unistorage' })
    const aUnauth = await adapter.executeCommand('unianki.selectWorkingDir', { mode: 'unistorage' })
    assert.equal(pUnauth.value.errorCode, 'UNISTORAGE_UNAUTHORIZED')
    assert.equal(aUnauth.value.errorCode, 'UNISTORAGE_UNAUTHORIZED')

    // C) Authorized, but UniStorage RPC throws -> UNISTORAGE_RPC_FAILED (never empty success)
    await hostApi.invokeContribution('event', 'unipapers.session', {
      action: 'setStorageProbe',
      authorized: true,
      fetcher: async () => {
        throw new Error('ECONNREFUSED 127.0.0.1:47290')
      },
    })
    await hostApi.invokeContribution('event', 'unianki.session', {
      action: 'setStorageProbe',
      authorized: true,
      fetcher: async () => {
        throw new Error('ECONNREFUSED 127.0.0.1:47290')
      },
    })
    const pRpcErr = await adapter.executeCommand('unipapers.selectWorkingDir', { mode: 'unistorage' })
    const aRpcErr = await adapter.executeCommand('unianki.selectWorkingDir', { mode: 'unistorage' })
    assert.equal(pRpcErr.value.errorCode, 'UNISTORAGE_RPC_FAILED')
    assert.equal(aRpcErr.value.errorCode, 'UNISTORAGE_RPC_FAILED')

    // D) External folder mount & duplicate mount deduplication
    const extFolder = path.join(wsDir, 'local-papers')
    fs.mkdirSync(extFolder, { recursive: true })
    const m1 = await adapter.executeCommand('unipapers.selectWorkingDir', { mode: 'external', path: `${extFolder}/` })
    const m2 = await adapter.executeCommand('unipapers.selectWorkingDir', { mode: 'external', path: extFolder })
    assert.equal(m1.value.ok, true)
    assert.equal(m1.value.status, 'mounted')
    assert.equal(m1.value.deduplicated, false)
    assert.equal(m2.value.status, 'duplicate')
    assert.equal(m2.value.deduplicated, true)

    const am1 = await adapter.executeCommand('unianki.selectWorkingDir', { mode: 'external', path: `${extFolder}/` })
    const am2 = await adapter.executeCommand('unianki.selectWorkingDir', { mode: 'external', path: extFolder })
    assert.equal(am1.value.status, 'mounted')
    assert.equal(am2.value.status, 'duplicate')
    assert.equal(am2.value.deduplicated, true)

    await kernel.dispose()
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true })
    fs.rmSync(draftDir, { recursive: true, force: true })
  }
})

test('5. workspace isolation, module disable cleanup, and disabled-UniPapers jump guidance', async () => {
  const wsA = fs.mkdtempSync(path.join(os.tmpdir(), 'union-88-wsA-'))
  const wsB = fs.mkdtempSync(path.join(os.tmpdir(), 'union-88-wsB-'))
  const draftDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-88-ws-drafts-'))
  try {
    const pdfA = path.join(wsA, 'docA.pdf')
    fs.writeFileSync(pdfA, '%PDF-1.4\n% PAGE 1\nWorkspace A isolated paper text.', 'utf8')

    const adapter = createMockVscodeAdapter({
      workspaceFolders: [{ name: 'ws-A', uri: { fsPath: wsA, toString: () => `file://${wsA}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
      draftStorageDir: draftDir,
    })
    await kernel.start()

    const hostApi = kernel.getPublicApi()

    // Workspace A: index search item, open PDF, create card
    await adapter.executeCommand('unisearch.refresh')
    await hostApi.invokeContribution('event', 'unisearch.session', {
      action: 'indexSnapshot',
      docId: 'wsA-snap',
      title: 'Workspace A Only',
      snippet: 'Private to A',
    })
    const openA = await adapter.executeCommand('unipapers.openPdfForAnnotation', { fsPath: pdfA, docId: 'docA' })
    const selA = await hostApi.invokeContribution('event', 'unipapers.session', {
      action: 'selectPassage',
      docId: openA.value.docId,
      page: 1,
      selectedText: 'Workspace A isolated',
    })
    const cardARes = await adapter.executeCommand('unianki.newNote', {
      selection: selA,
    })
    assert.equal(cardARes.ok, true)
    const cardIdA = cardARes.value.cards[0].id

    // Disabling UniPapers while UniAnki stays active -> jumpBackToPaper reports UNIPAPERS_DISABLED cleanly
    await kernel.setModuleEnabled('unipapers', false)
    assert.equal(kernel.isModuleActive('unipapers'), false)
    assert.equal(kernel.isModuleActive('unianki'), true)
    assert.equal(hostApi.frontendServices.bus.getListenerCount('union.unipapers'), 0)

    await assert.rejects(
      () => hostApi.invokeContribution('event', 'unianki.session', { action: 'jumpToSource', cardId: cardIdA }),
      (err) => err?.code === 'UNIPAPERS_DISABLED',
    )

    // Switch to Workspace B -> zero leakage from Workspace A
    hostApi.frontendServices.bus.switchWorkspace({
      workspaceId: wsB,
      workspaceRoot: wsB,
      label: 'ws-B',
    })
    const searchB = await hostApi.invokeContribution('event', 'unisearch.session', {
      action: 'searchOffline',
      query: 'Workspace A Only',
    })
    assert.equal(searchB.length, 0)
    const cardsB = await hostApi.invokeContribution('event', 'unianki.session', { action: 'listCards' })
    assert.equal(cardsB.length, 0)

    await kernel.dispose()
  } finally {
    fs.rmSync(wsA, { recursive: true, force: true })
    fs.rmSync(wsB, { recursive: true, force: true })
    fs.rmSync(draftDir, { recursive: true, force: true })
  }
})

test.after(() => {
  fs.rmSync(compileDir, { recursive: true, force: true })
})

test('a compressed two-page PDF is readable and annotatable, including after reopening', async t => {
  const { deflateSync } = await import('node:zlib')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-real-pdf-'))
  const file = path.join(dir,'test.pdf')
  const chunks = ['%PDF-1.4\n']
  const offsets = []
  function object(content) {
    offsets.push(chunks.join('').length)
    chunks.push(offsets.length + ' 0 obj\n' + content + '\nendobj\n')
  }
  object('<< /Type /Catalog /Pages 2 0 R >>')
  object('<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>')
  for (const stream of [6,7]) {
    object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents '+stream+' 0 R >>')
  }
  object('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  for (const word of ['ALPHA','BETA']) {
    const data = deflateSync('BT /F1 12 Tf 50 750 Td ('+word+') Tj ET').toString('latin1')
    object('<< /Length '+data.length+' /Filter /FlateDecode >>\nstream\n'+data+'\nendstream')
  }
  const xref = chunks.join('').length
  chunks.push('xref\n0 8\n0000000000 65535 f \n', ...offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n'),
    'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n')
  fs.writeFileSync(file, chunks.join(''), 'latin1')
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({adapter, manifestReport, packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'), draftStorageDir: path.join(dir,'drafts')})
  await kernel.start()
  t.after(async () => { await kernel.dispose(); fs.rmSync(dir, {recursive:true, force:true}) })
  const provider = adapter.customEditors.get('unipapers.pdfViewer')
  const doc = await provider.openCustomDocument({fsPath:file, scheme:'file', toString:()=> 'file://'+file},{},{})
  const panel = adapter.createWebviewPanel('unipapers.pdfViewer','test.pdf')
  let send
  panel.webview.onDidReceiveMessage = fn => { send = fn; return {dispose(){}} }
  await provider.resolveCustomEditor(doc,panel,{})
  assert.match(panel.webview.html,/1 \/ 2/)
  assert.match(panel.webview.html,/ALPHA/)
  assert.doesNotMatch(panel.webview.html,/%PDF-1/)
  await t.test('opening a second reader keeps both page controls live and independent', async () => {
    const opened = await adapter.executeCommand('unipapers.openPdfForAnnotation', { fsPath:file })
    assert.equal(opened.ok, true)
    const second = adapter.openedPanels.at(-1)
    assert.notEqual(second, panel)
    await send({type:'page',page:2})
    assert.match(panel.webview.html,/BETA/)
    assert.match(second.webview.html,/ALPHA/)
    second.dispose()
    await send({type:'page',page:1})
    assert.match(panel.webview.html,/ALPHA/)
  })
  await t.test('changing pages preserves note and selection until a successful save', async () => {
    await send({type:'page',page:2})
    await send({type:'draft',page:2,startOffset:0,endOffset:4,note:'Second <page> & note'})
    await send({type:'page',page:1})
    assert.doesNotMatch(panel.webview.html,/Second &lt;page&gt;/)
    await send({type:'page',page:2})
    assert.match(panel.webview.html,/<textarea[^>]*>\s*Second &lt;page&gt; &amp; note<\/textarea>/)
    assert.match(panel.webview.html,/<blockquote[^>]*data-start="0" data-end="4">BETA<\/blockquote>/)
    await send({type:'annotate',page:2,startOffset:0,endOffset:4,selectedText:'BETA',note:'Second page note'})
    assert.doesNotMatch(panel.webview.html,/Second &lt;page&gt;/)
  })
  panel.dispose()
  const reopened = adapter.createWebviewPanel('unipapers.pdfViewer','test.pdf')
  await provider.resolveCustomEditor(doc,reopened,{})
  assert.match(reopened.webview.html,/2 \/ 2/)
  assert.match(reopened.webview.html,/Second page note/)
})
