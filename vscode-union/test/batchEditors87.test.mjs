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

const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-87-batch-compile-'))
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

test('1. empty startup loads 0 of unikeys, unioffice, and unidesign', async () => {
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
  assert.equal(kernel.getLoadStats('unikeys').loadCount, 0)
  assert.equal(kernel.getLoadStats('unioffice').loadCount, 0)
  assert.equal(kernel.getLoadStats('unidesign').loadCount, 0)

  await kernel.dispose()
})

test('2. UniKeys: isolated keybindings + .unikeys-bak, input/table-cell zero hijack, conflict detection, and zero leftover on disable', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-87-unikeys-'))
  try {
    const adapter = createMockVscodeAdapter({
      workspaceFolders: [{ name: 'keys-ws', uri: { fsPath: wsDir, toString: () => `file://${wsDir}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel.start()

    // Trigger UniKeys lazily via openStudio
    const isoKb = path.join(wsDir, 'isolated-user', 'keybindings.json')
    fs.mkdirSync(path.dirname(isoKb), { recursive: true })
    const origUserKb = JSON.stringify([{ key: 'g d', command: 'user.customDef', when: 'editorTextFocus' }], null, 2) + '\n'
    fs.writeFileSync(isoKb, origUserKb, 'utf8')

    const openRes = await adapter.executeCommand('unikeys.openStudio')
    assert.equal(openRes.ok, true)
    assert.equal(kernel.getLoadStats('unikeys').loadCount, 1)
    assert.equal(kernel.getLoadStats('unioffice').loadCount, 0)
    assert.equal(kernel.getLoadStats('unidesign').loadCount, 0)

    const api = kernel.getPublicApi()

    // Apply profile to isolated keybindings file (never user HOME!) + verify conflict detection & .unikeys-bak
    const apply1 = await adapter.executeCommand('unikeys.applyProfile', {
      preset: 'vim-navigation',
      keybindingsPath: isoKb,
    })
    assert.equal(apply1.ok, true)
    assert.equal(apply1.value.backupPath, `${isoKb}.unikeys-bak`)
    assert.equal(apply1.value.conflicts.length, 1)
    assert.equal(apply1.value.conflicts[0].existingCommand, 'user.customDef')
    assert.equal(fs.readFileSync(`${isoKb}.unikeys-bak`, 'utf8'), origUserKb)

    // Switch to second profile -> .unikeys-bak still preserves original user file
    const apply2 = await adapter.executeCommand('unikeys.switchProfile', {
      preset: 'unimap-chords',
      keybindingsPath: isoKb,
    })
    assert.equal(apply2.ok, true)
    assert.equal(fs.readFileSync(`${isoKb}.unikeys-bak`, 'utf8'), origUserKb)

    // Restore backup recovers original user file cleanly
    const restoreRes = await adapter.executeCommand('unikeys.restoreBackup', { keybindingsPath: isoKb })
    assert.equal(restoreRes.ok, true)
    assert.equal(fs.readFileSync(isoKb, 'utf8'), origUserKb)

    // Verify keybinding priority: editor Normal mode handles 'i', input/textarea/table-cell-editing/terminal NEVER hijacked
    const editorRes = await api.invokeContribution('event', 'unikeys.session', {
      action: 'resolveKeyPress',
      ctx: { focusTarget: 'editor', isComposing: false, unikeysMode: 'normal' },
      press: { key: 'i' },
    })
    assert.equal(editorRes.handled, true)
    assert.equal(editorRes.commandId, 'unikeys.enterInsertMode')

    for (const protectedTarget of ['input', 'textarea', 'contenteditable', 'table-cell-editing', 'terminal']) {
      const noHijack = await api.invokeContribution('event', 'unikeys.session', {
        action: 'resolveKeyPress',
        ctx: { focusTarget: protectedTarget, isComposing: false, unikeysMode: 'normal' },
        press: { key: 'i' },
      })
      assert.equal(noHijack.handled, false, `must not hijack key 'i' in ${protectedTarget}`)
    }

    const imeRes = await api.invokeContribution('event', 'unikeys.session', {
      action: 'resolveKeyPress',
      ctx: { focusTarget: 'editor', isComposing: true, unikeysMode: 'normal' },
      press: { key: 'j' },
    })
    assert.equal(imeRes.handled, false)
    assert.equal(imeRes.layer, 'ime')

    // Disable UniKeys -> zero leftover keybindings, zero bus listeners, panel disposed, commands blocked
    assert.ok(api.frontendServices.keybindings.listByModule('union.unikeys').length > 0)
    await kernel.setModuleEnabled('unikeys', false)

    assert.equal(api.frontendServices.keybindings.listByModule('union.unikeys').length, 0)
    assert.equal(api.frontendServices.bus.getListenerCount('union.unikeys'), 0)
    assert.equal(adapter.openedPanels.every((p) => p.disposed), true)

    const afterDisablePress = await api.frontendServices.keybindings.resolveKeyPress(
      { focusTarget: 'editor', isComposing: false, unikeysMode: 'normal' },
      { key: 'i' },
    )
    assert.equal(afterDisablePress.handled, false)
    assert.equal(afterDisablePress.layer, 'passthrough')

    const blockedCmd = await adapter.executeCommand('unikeys.openStudio')
    assert.equal(blockedCmd.ok, false)
    assert.equal(blockedCmd.reason, 'MODULE_DISABLED')

    await kernel.dispose()
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true })
  }
})

test('3. UniOffice: .docx/.xlsx/.pptx/.pdf/.md preview, synthetic spreadsheet export confirmation, read-only rejection & disabled fallback', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-87-unioffice-'))
  try {
    const adapter = createMockVscodeAdapter({
      workspaceFolders: [{ name: 'office-ws', uri: { fsPath: wsDir, toString: () => `file://${wsDir}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel.start()

    // Create & preview .docx, .xlsx, .pptx, .md via commands & .pdf via session
    const docxRes = await adapter.executeCommand('unidoc.newWord', {
      outputPath: path.join(wsDir, 'spec.docx'),
      title: 'Word Spec',
    })
    assert.equal(docxRes.ok, true)
    assert.equal(docxRes.value.preview.kind, 'document')
    assert.equal(kernel.getLoadStats('unioffice').loadCount, 1)

    const xlsxRes = await adapter.executeCommand('unidoc.newSheet', {
      outputPath: path.join(wsDir, 'budget.xlsx'),
      sheets: [
        { name: 'Summary', rows: [['Item', 'Cost'], ['Compute', '=100+20']] },
        { name: 'Detail', rows: [['Node', 'Count'], ['GPU', '4']] },
      ],
    })
    assert.equal(xlsxRes.ok, true)
    assert.equal(xlsxRes.value.preview.kind, 'spreadsheet')
    assert.equal(xlsxRes.value.preview.summary.sheets, 2)

    const pptxRes = await adapter.executeCommand('unidoc.newPresentation', {
      outputPath: path.join(wsDir, 'slides.pptx'),
      slides: [{ index: 1, title: 'Architecture', bullets: ['Single Host'] }],
    })
    assert.equal(pptxRes.ok, true)
    assert.equal(pptxRes.value.preview.kind, 'presentation')

    const mdPath = path.join(wsDir, 'notes.md')
    fs.writeFileSync(mdPath, '# Meeting Notes\n\n<script>alert(1)</script>\n', 'utf8')
    const mdRes = await adapter.executeCommand('unidoc.openOfficeFile', mdPath)
    assert.equal(mdRes.ok, true)
    assert.equal(mdRes.value.preview.kind, 'markdown')
    assert.ok(!mdRes.value.preview.html.includes('<script>alert(1)</script>'))

    const api = kernel.getPublicApi()
    const pdfPreview = await api.invokeContribution('event', 'unioffice.session', {
      action: 'previewBuffer',
      filePath: path.join(wsDir, 'paper.pdf'),
    })
    assert.equal(pdfPreview.kind, 'pdf')
    assert.equal(pdfPreview.summary.pages, 1)
    assert.ok(!pdfPreview.html.includes('fonts.googleapis.com'))

    // Export confirmation gate: unconfirmed CSV export returns confirmationRequired + lossy warnings
    const csvOut = path.join(wsDir, 'budget-export.csv')
    const unconfirmedCsv = await api.invokeContribution('event', 'unioffice.session', {
      action: 'exportConfirmed',
      filePath: path.join(wsDir, 'budget.xlsx'),
      targetPath: csvOut,
      targetFormat: 'csv',
      sheets: [
        { name: 'Summary', rows: [['Item', 'Cost'], ['Compute', '=100+20']] },
        { name: 'Detail', rows: [['Node', 'Count'], ['GPU', '4']] },
      ],
      confirmed: false,
      allowedRoot: wsDir,
    })
    assert.equal(unconfirmedCsv.ok, false)
    assert.equal(unconfirmedCsv.confirmationRequired, true)
    assert.equal(unconfirmedCsv.errorCode, 'CONFIRMATION_REQUIRED')
    assert.equal(unconfirmedCsv.plan.lossyWarnings.length, 2)
    assert.equal(fs.existsSync(csvOut), false)

    // Confirmed XLSX export writes cleanly and reopens via CustomEditor
    const xlsxExportPath = path.join(wsDir, 'reexported.xlsx')
    const confirmedXlsx = await api.invokeContribution('event', 'unioffice.session', {
      action: 'exportConfirmed',
      filePath: path.join(wsDir, 'budget.xlsx'),
      targetPath: xlsxExportPath,
      targetFormat: 'xlsx',
      sheets: [{ name: 'Summary', rows: [['Item', 'Cost'], ['Compute', '120']] }],
      confirmed: true,
      allowedRoot: wsDir,
    })
    assert.equal(confirmedXlsx.ok, true)
    assert.match(confirmedXlsx.sha256, /^[0-9a-f]{64}$/)

    const ce = adapter.customEditors.get('unidoc.officeViewer')
    const ceDoc = await ce.openCustomDocument(
      { fsPath: xlsxExportPath, scheme: 'file', toString: () => `file://${xlsxExportPath}` },
      {},
      {},
    )
    const cePanel = adapter.createWebviewPanel('unidoc.officeViewer', 'reexported.xlsx')
    await ce.resolveCustomEditor(ceDoc, cePanel, {})
    assert.match(cePanel.webview.html, /Compute/)
    assert.match(cePanel.webview.html, /120/)

    // Read-only path rejection preserves unsaved draft in union.documents
    const roMd = path.join(wsDir, 'readonly.md')
    fs.writeFileSync(roMd, '# Original\n', 'utf8')
    fs.chmodSync(roMd, 0o444)
    try {
      const openedRo = await api.invokeContribution('event', 'unioffice.session', {
        action: 'openAndPreview',
        filePath: roMd,
      })
      await api.invokeContribution('event', 'unioffice.session', {
        action: 'stageDraft',
        docKey: openedRo.docSnap.docKey,
        content: '# Unsaved Edit Content\n',
      })
      const saveFail = await api.invokeContribution('event', 'unioffice.session', {
        action: 'saveDocument',
        docKey: openedRo.docSnap.docKey,
        targetPath: roMd,
        allowedRoot: wsDir,
      })
      assert.equal(saveFail.ok, false)
      assert.equal(saveFail.draftPreserved, true)
      assert.equal(fs.readFileSync(roMd, 'utf8'), '# Original\n')
      const recovered = await api.invokeContribution('event', 'unioffice.session', {
        action: 'recoverDraft',
        docKey: openedRo.docSnap.docKey,
      })
      assert.equal(recovered.payload.content, '# Unsaved Edit Content\n')
    } finally {
      fs.chmodSync(roMd, 0o644)
    }

    // Disable UniOffice -> panels disposed, customEditor returns disabled fallback, loadCount stays 1
    await kernel.setModuleEnabled('unioffice', false)
    assert.equal(cePanel.disposed, true)
    const fallbackPanel = adapter.createWebviewPanel('unidoc.officeViewer', 'reexported.xlsx')
    await ce.resolveCustomEditor(ceDoc, fallbackPanel, {})
    assert.match(fallbackPanel.webview.html, /disabled in this workspace/)
    assert.equal(kernel.getLoadStats('unioffice').loadCount, 1)

    await kernel.dispose()
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true })
  }
})

test('4. UniDesign: SVG preview, XSS sanitization, constrained edits, sourceSha256 provenance, save/reopen, and read-only rejection', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-87-unidesign-'))
  try {
    const adapter = createMockVscodeAdapter({
      workspaceFolders: [{ name: 'design-ws', uri: { fsPath: wsDir, toString: () => `file://${wsDir}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel.start()

    // Trigger UniDesign lazily via command first
    const initDesign = await adapter.executeCommand('unidesign.refresh')
    assert.equal(initDesign.ok, true)
    assert.equal(kernel.getLoadStats('unidesign').loadCount, 1)

    const api = kernel.getPublicApi()
    const dirtySvg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" onload="alert(1)">' +
      '<script>fetch("https://evil.example")</script>' +
      '<foreignObject><body onload="pwn()"></body></foreignObject>' +
      '<rect x="10" y="10" width="100" height="60" fill="#3b82f6" onclick="evil()" />' +
      '</svg>'

    const previewRes = await api.invokeContribution('event', 'unidesign.session', {
      action: 'previewSvg',
      boardId: 'svg-xss-board',
      svgText: dirtySvg,
    })
    assert.equal(kernel.getLoadStats('unidesign').loadCount, 1)
    assert.match(previewRes.provenance.sourceSha256, /^[0-9a-f]{64}$/)
    assert.match(previewRes.provenance.sanitizedSha256, /^[0-9a-f]{64}$/)
    assert.ok(previewRes.provenance.strippedCount >= 4)
    assert.ok(!/<script/i.test(previewRes.provenance.sanitizedSvg))
    assert.ok(!/<foreignObject/i.test(previewRes.provenance.sanitizedSvg))
    assert.ok(!/onload=/i.test(previewRes.provenance.sanitizedSvg))
    assert.ok(!/onclick=/i.test(previewRes.provenance.sanitizedSvg))
    assert.ok(!previewRes.previewHtml.includes('fonts.googleapis.com'))

    // Create a board and apply constrained edit
    const createdBoard = await adapter.executeCommand('unidesign.createBoard', {
      boardId: 'arch-board',
      name: 'Architecture',
    })
    assert.equal(createdBoard.ok, true)

    const editRes = await api.invokeContribution('event', 'unidesign.session', {
      action: 'editNode',
      boardId: 'arch-board',
      edit: { nodeId: 'node_1', x: 45, width: 202, fill: '#10B981', snapGrid: true },
    })
    assert.equal(editRes.board.nodes[0].x, 48)
    assert.equal(editRes.board.nodes[0].width, 200)
    assert.equal(editRes.board.nodes[0].fill, '#10b981')
    assert.match(editRes.sourceSha256, /^[0-9a-f]{64}$/)

    // Invalid constrained edit fails cleanly
    await assert.rejects(
      () =>
        api.invokeContribution('event', 'unidesign.session', {
          action: 'editNode',
          boardId: 'arch-board',
          edit: { nodeId: 'node_1', fill: 'javascript:alert(1)' },
        }),
      /CONSTRAINT_VIOLATION/,
    )

    // Save SVG and reopen -> verifies roundtrip & provenance
    const savedSvgPath = path.join(wsDir, 'arch-board.svg')
    const saveOk = await api.invokeContribution('event', 'unidesign.session', {
      action: 'saveSvg',
      boardId: 'arch-board',
      outputPath: savedSvgPath,
      allowedRoot: wsDir,
    })
    assert.equal(saveOk.ok, true)
    assert.equal(fs.existsSync(savedSvgPath), true)

    const reopened = await api.invokeContribution('event', 'unidesign.session', {
      action: 'reopenSvg',
      filePath: savedSvgPath,
    })
    assert.equal(reopened.sourceSha256, saveOk.sanitizedSha256)
    assert.ok(reopened.sanitizedSvg.includes('fill="#10b981"'))

    // Read-only SVG path rejection preserves unsaved draft
    const roSvg = path.join(wsDir, 'readonly-board.svg')
    fs.writeFileSync(roSvg, '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8')
    fs.chmodSync(roSvg, 0o444)
    try {
      const roFail = await api.invokeContribution('event', 'unidesign.session', {
        action: 'saveSvg',
        boardId: 'arch-board',
        outputPath: roSvg,
        allowedRoot: wsDir,
      })
      assert.equal(roFail.ok, false)
      assert.equal(roFail.errorCode, 'READ_ONLY_PATH')
      assert.equal(roFail.draftPreserved, true)
      const draft = await api.invokeContribution('event', 'unidesign.session', {
        action: 'recoverDraft',
        boardId: 'arch-board',
      })
      assert.ok(draft?.payload?.content?.includes('#10b981'))
    } finally {
      fs.chmodSync(roSvg, 0o644)
    }

    // Sidebar webview & icon isolation check
    const sb = adapter.webviewViews.get('unidesign.sidebar')
    const mockSb = { viewType: 'unidesign.sidebar', webview: { html: '', options: {} } }
    await sb.resolveWebviewView(mockSb, {}, {})
    assert.match(mockSb.webview.html, /Content-Security-Policy/)
    assert.ok(!mockSb.webview.html.includes('fonts.googleapis.com'))

    await kernel.dispose()
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true })
  }
})

test('5. Cross-module switching, resource roots isolation, and single-disable sibling resilience', async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-87-isolation-'))
  try {
    const adapter = createMockVscodeAdapter({
      workspaceFolders: [{ name: 'iso-ws', uri: { fsPath: wsDir, toString: () => `file://${wsDir}` } }],
    })
    const kernel = new SingleHostKernel({
      adapter,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel.start()

    const api = kernel.getPublicApi()

    // Activate all three lazily in the same window
    await adapter.executeCommand('unikeys.openStudio')
    const officeFile = path.join(wsDir, 'doc.md')
    fs.writeFileSync(officeFile, '# UniOffice Doc\n', 'utf8')
    const officeCmd = await adapter.executeCommand('unidoc.openOfficeFile', officeFile)
    assert.equal(officeCmd.ok, true)
    const officeOpened = { docSnap: { docKey: officeCmd.value.docKey } }

    const designFile = path.join(wsDir, 'board.svg')
    const designCreated = await adapter.executeCommand('unidesign.createBoard', {
      boardId: 'iso-board',
      name: 'Iso Board',
      filePath: designFile,
    })
    assert.equal(designCreated.ok, true)

    // Active document is now UniDesign's board.svg -> fenced preview on UniOffice's doc.md must be rejected as STALE_DOCUMENT!
    const staleOfficePreview = await api.invokeContribution('event', 'unioffice.session', {
      action: 'requestFencedPreview',
      docKey: officeOpened.docSnap.docKey,
    })
    assert.equal(staleOfficePreview.ok, false)
    assert.equal(staleOfficePreview.stale, true)
    assert.equal(staleOfficePreview.reason, 'STALE_DOCUMENT')

    // Meanwhile fenced preview on active UniDesign board succeeds cleanly
    const activeDesignPreview = await api.invokeContribution('event', 'unidesign.session', {
      action: 'requestFencedPreview',
      boardId: 'iso-board',
    })
    assert.equal(activeDesignPreview.ok, true)

    // Resource roots isolation: each module resolves only within its own root, rejects cross-module traversal
    const keysRes = await api.invokeContribution('event', 'unikeys.session', {
      action: 'resolveResource',
      relPath: 'media/unikeys.svg',
    })
    assert.ok(keysRes.endsWith(path.join('modules', 'unikeys', 'media', 'unikeys.svg')))

    const officeRes = await api.invokeContribution('event', 'unioffice.session', {
      action: 'resolveResource',
      relPath: 'media/unidoc.svg',
    })
    assert.ok(officeRes.endsWith(path.join('modules', 'unioffice', 'media', 'unidoc.svg')))

    const designRes = await api.invokeContribution('event', 'unidesign.session', {
      action: 'resolveResource',
      relPath: 'media/unidesign.svg',
    })
    assert.ok(designRes.endsWith(path.join('modules', 'unidesign', 'media', 'unidesign.svg')))

    for (const [eventId, badRel] of [
      ['unikeys.session', '../unidesign/media/unidesign.svg'],
      ['unioffice.session', '../unikeys/media/editor.html'],
      ['unidesign.session', '../unioffice/media/unidoc.svg'],
      ['unidesign.session', '/etc/passwd'],
    ]) {
      await assert.rejects(
        () => api.invokeContribution('event', eventId, { action: 'resolveResource', relPath: badRel }),
        (err) => err?.code === 'BOUNDARY_VIOLATION',
      )
    }

    // Disabling UniKeys leaves UniOffice and UniDesign fully operational
    await kernel.setModuleEnabled('unikeys', false)
    const officeStillWorks = await adapter.executeCommand('unidoc.checkOfficeBackend')
    assert.equal(officeStillWorks.ok, true)
    const designStillWorks = await adapter.executeCommand('unidesign.refresh')
    assert.equal(designStillWorks.ok, true)

    await kernel.dispose()
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true })
  }
})

test.after(() => {
  fs.rmSync(compileDir, { recursive: true, force: true })
})
