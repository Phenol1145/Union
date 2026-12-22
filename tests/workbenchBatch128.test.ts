import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { resolve } from 'node:path'
import { compileScript, compileTemplate, parse as parseSfc } from 'vue/compiler-sfc'
import { startUniEngineServer } from '../packages/uniengine/dist/gateway/server.js'
import { openUnique } from '../packages/uniengine/dist/abstract/unique/index.js'
import { createSdkBackedWorkbenchHost } from '../apps/unimap-desktop/desktop/adapters/sdkHostBridge.js'
import { defaultBusinessEntryLoader } from '../apps/unimap-desktop/desktop/adapters/standaloneHost.js'
import {
  DATA_BATCH_MODULE_IDS,
  UniditFieldValidationError,
  UniditSaveConflictError,
  UniquePipelineError,
  WritebackConflictError,
  bindNodeTableView,
  buildAbstractSlice,
  commitWriteback,
  compileUniqueArtifact,
  createDataBatchEntryLoaderFactory,
  createDataBatchWorkbenchState,
  createSeedDataBatchDataset,
  formatRevisionPointerUri,
  openUniqueArtifact,
  parseRevisionPointerUri,
  parseTypedFieldInput,
  prepareWritebackPreview,
  resolveRevisionPointer,
  searchStorageCells,
  syncMapReferencesWithDatasets,
} from '../apps/unimap-desktop/desktop/modules/data/index.js'
import { renderDisplayMath, renderLatex } from '@/utils/latex'
import type { StorageLike } from '@/services/workbenchSession'
import { isMindMapDocument, type Dataset } from '@/types'

const REPO_ROOT = resolve(__dirname, '..')
const DATA_MODULE_DIR = resolve(REPO_ROOT, 'apps/unimap-desktop/desktop/modules/data')

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike & { dump: () => Record<string, string> } {
  const map = new Map<string, string>(Object.entries(initial))
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
    dump: () => Object.fromEntries(map.entries()),
  }
}

describe('Union Workbench Batch #128 — UniStorage, UniData, UniMap, UniDit', () => {
  let vaultRoot = ''
  let server: Awaited<ReturnType<typeof startUniEngineServer>> | null = null
  let gatewayUrl = ''
  const gatewayToken = 'biz_sess_128_token_4421'

  beforeAll(async () => {
    vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'union-128-vault-'))
    server = await startUniEngineServer({
      host: '127.0.0.1',
      port: 0,
      vaultRoot,
      kernelsDbPath: ':memory:',
      token: gatewayToken,
      isolated: true,
    })
    gatewayUrl = `http://127.0.0.1:${server.port}`
  })

  afterAll(async () => {
    if (server) {
      await server.dispose()
      await server.gateway.dispose()
    }
    if (vaultRoot) {
      await fs.rm(vaultRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }).catch(() => undefined)
    }
  })

  it('1. integrates all 4 data modules into #127 Subplugin SDK host with lazy load, dep order, degradation, and SFC compile', async () => {
    const controller = createDataBatchWorkbenchState({ storage: createMemoryStorage() })
    const { host, runtime } = createSdkBackedWorkbenchHost()

    runtime.registerAllEntries(createDataBatchEntryLoaderFactory(controller, defaultBusinessEntryLoader))
    expect(host.listRegistered()).toHaveLength(18)
    // Zero eager module activation at registration time
    expect(host.listActive()).toHaveLength(0)

    // Activating unidit concurrently triggers unistorage -> unidit in dependency order
    const [r1, r2] = await Promise.all([
      runtime.trigger('command:unidit.open'),
      runtime.activateModule('unidit').then(() => ['union.unidit']),
    ])
    expect(r1).toEqual(['union.unidit'])
    expect(r2).toEqual(['union.unidit'])
    expect(host.isActive('union.unistorage')).toBe(true)
    expect(host.isActive('union.unidit')).toBe(true)
    expect(host.isActive('union.unidata')).toBe(false)

    // Execute real contributions on unidit & unistorage
    const uniditRes = await host.invokeContribution<{ moduleId: string; storageModuleId: string }>(
      'command',
      'unidit.open',
    )
    expect(uniditRes.moduleId).toBe('unidit')
    expect(uniditRes.storageModuleId).toBe('unistorage')

    const editedRec = await host.invokeContribution<{ fields: Array<{ role: string; value: unknown }> }>(
      'command',
      'unidit.editTypedField',
      { role: 'sampleSize', fieldType: 'int', rawInput: '256' },
    )
    expect(editedRec.fields.find(f => f.role === 'sampleSize')?.value).toBe(256)

    // Activate unidata & unimap
    await runtime.activateModule('unidata')
    await runtime.activateModule('unimap')
    const tabRes = await host.invokeContribution<{ docId: string; kind: string }>('command', 'unidata.open')
    expect(tabRes.kind).toBe('table')

    const upserted = await host.invokeContribution<Dataset>('command', 'unidata.upsertCell', {
      rowId: 'row-gauss',
      columnId: 'col-metric',
      value: '0.96',
    })
    expect(upserted.rows.find(r => r.id === 'row-gauss')?.cells['col-metric']).toBe('0.96')

    const ptrRes = await host.invokeContribution<{ status: string }>(
      'command',
      'unimap.inspectPointer',
      controller.state.searchResults[0].frozenPointer,
    )
    expect(ptrRes.status).toBe('resolved')

    // Cascade disable unistorage tears down unidit cleanly
    await expect(runtime.disableModule('unistorage')).rejects.toMatchObject({ code: 'CONFLICT' })
    const deactivated = await runtime.disableModule('unistorage', { cascade: true })
    expect(deactivated).toEqual(['union.unidit', 'union.unistorage'])

    // Degraded optional capability check (no gateway.client granted)
    const degradedRuntime = createSdkBackedWorkbenchHost({
      capabilityPolicy: ['view.render', 'command.register', 'storage.state', 'service.export', 'selection.emit'],
    }).runtime
    degradedRuntime.registerAllEntries(createDataBatchEntryLoaderFactory(controller, defaultBusinessEntryLoader))
    await degradedRuntime.activateModule('unistorage')
    const stats = degradedRuntime.getModuleStats('unistorage')
    expect(stats.state).toBe('active')
    expect(stats.degradedOptionalCapabilities).toContain('gateway.client')

    await runtime.dispose()
    await degradedRuntime.dispose()

    // Verify every Vue SFC in desktop/modules/data compiles cleanly and contains zero vscode imports
    const vueFiles = [
      'UniStoragePanel.vue',
      'UniDataPanel.vue',
      'UniMapPanel.vue',
      'UniDitPanel.vue',
      'DataWorkflowPanel.vue',
    ]
    for (const fileName of vueFiles) {
      const fullPath = resolve(DATA_MODULE_DIR, fileName)
      const source = readFileSync(fullPath, 'utf8')
      expect(source).not.toMatch(/acquireVsCodeApi|from ['"]vscode['"]/)
      const parsed = parseSfc(source, { filename: fullPath })
      expect(parsed.errors).toEqual([])
      const compiledScript = compileScript(parsed.descriptor, { id: `128-${fileName}` })
      expect(compiledScript.content.length).toBeGreaterThan(0)
      const compiledTemplate = compileTemplate({
        id: `128-${fileName}`,
        filename: fullPath,
        source: parsed.descriptor.template!.content,
        compilerOptions: { bindingMetadata: compiledScript.bindings },
      })
      expect(compiledTemplate.errors).toEqual([])
    }
    expect(DATA_BATCH_MODULE_IDS).toEqual(['unistorage', 'unidata', 'unimap', 'unidit'])
  })

  it('2. executes Storage -> Abstract -> Unique with multiline CRLF/LF code, KaTeX math, and loss confirmation', () => {
    const crlfCode = 'function calc(x: number) {\r\n  return x * 2\r\n}\r\n'
    const katexFormula = String.raw`\begin{pmatrix}1 & 2 \\ 3 & 4\end{pmatrix}`
    const ds = createSeedDataBatchDataset()
    ds.rows[0].cells[ds.columns[1].id] = crlfCode
    ds.rows[0].cells[ds.columns[2].id] = katexFormula

    // KaTeX renderer produces valid math output
    const mathHtml = renderDisplayMath(katexFormula)
    expect(mathHtml).toContain('katex')
    expect(renderLatex('Inline $E=mc^2$')).toContain('katex')

    // Search UniStorage cells
    const allCells = searchStorageCells([ds], { query: '' })
    expect(allCells.length).toBe(8)
    const codeCells = searchStorageCells([ds], { query: 'function calc' })
    expect(codeCells).toHaveLength(1)
    expect(codeCells[0].rawText).toBe(crlfCode)
    expect(codeCells[0].cellType).toEqual({ kind: 'code', language: 'typescript' })

    const formulaCells = searchStorageCells([ds], { query: 'pmatrix' })
    expect(formulaCells).toHaveLength(1)
    expect(formulaCells[0].cellType).toEqual({ kind: 'formula' })

    const metricCell = allCells.find(c => c.columnId === ds.columns[3].id && c.rowId === 'row-gauss')!
    expect(metricCell.valueType).toBe('number')

    // Build Abstract slice mixing live & frozen revision pointers
    const slice = buildAbstractSlice(
      [
        { cell: codeCells[0], mode: 'live' },
        { cell: formulaCells[0], mode: 'frozen', pinnedRevision: 1 },
        { cell: metricCell, mode: 'live' },
      ],
      { workspaceId: 'ws-local-default', datasetsById: new Map([[ds.id, ds]]) },
    )
    expect(slice.cells).toHaveLength(3)
    expect(slice.cells[0].revisionPointer).toContain('@rev:live')
    expect(slice.cells[1].revisionPointer).toContain('@rev:1')

    // Compile to Unique .um artifact (lossless code + KaTeX math + scalar)
    const umArtifact = compileUniqueArtifact(slice, {
      target: 'um',
      workspaceId: 'ws-local-default',
      actorUserId: 'user-1',
      includeSource: true,
    })
    expect(umArtifact.losses).toEqual([])
    expect(umArtifact.receipts).toHaveLength(3)
    expect(umArtifact.artifactId.startsWith('unique-')).toBe(true)

    // Interoperability check with Node @uni/unidataengine/product openUnique!
    const nodeOpened = openUnique({ target: 'um', content: Buffer.from(umArtifact.content, 'utf8') })
    expect(nodeOpened.values).toEqual([
      ['code', crlfCode],
      ['formula', katexFormula],
      ['number', '0.95'],
    ])

    // Negative: compiling formula cell to HTML without confirming formula.source fails with LOSS_NOT_CONFIRMED
    let lossErr: unknown
    try {
      compileUniqueArtifact(slice, {
        target: 'html',
        workspaceId: 'ws-local-default',
        actorUserId: 'user-1',
      })
    } catch (err) {
      lossErr = err
    }
    expect(lossErr).toBeInstanceOf(UniquePipelineError)
    expect((lossErr as UniquePipelineError).code).toBe('LOSS_NOT_CONFIRMED')
    expect((lossErr as UniquePipelineError).losses?.some(l => l.code === 'formula.source' && !l.confirmed)).toBe(true)

    // Positive: confirming formula.source succeeds for HTML
    const htmlArtifact = compileUniqueArtifact(slice, {
      target: 'html',
      workspaceId: 'ws-local-default',
      actorUserId: 'user-1',
      acceptedLosses: ['formula.source'],
    })
    const reopenedHtml = openUniqueArtifact({ target: 'html', content: htmlArtifact.content })
    expect(reopenedHtml.nodes[0].text).toBe(crlfCode)
    expect(reopenedHtml.nodes[1].text).toBe(katexFormula)

    // Negative: empty Abstract slice rejected
    expect(() => buildAbstractSlice([], { workspaceId: 'ws-local-default' })).toThrowError(UniquePipelineError)
  })

  it('3. resolves live vs frozen (@rev:<n>) pointers across row/col reorder, updates, and broken element IDs', () => {
    const controller = createDataBatchWorkbenchState({ storage: createMemoryStorage() })
    const ds = controller.getActiveDataset()
    const doc = controller.getActiveDocument()

    const codeCell = controller.state.searchResults.find(
      c => c.rowId === 'row-gauss' && c.columnId === 'col-code',
    )!
    const formulaCell = controller.state.searchResults.find(
      c => c.rowId === 'row-gauss' && c.columnId === 'col-formula',
    )!

    // Both live and @rev:1 frozen resolve cleanly before mutation
    expect(controller.inspectPointer(codeCell.livePointer)).toMatchObject({
      status: 'resolved',
      mode: 'live',
      sourceRevision: 1,
    })
    expect(controller.inspectPointer(formulaCell.frozenPointer)).toMatchObject({
      status: 'resolved',
      mode: 'frozen',
      pinnedRevision: 1,
      sourceRevision: 1,
    })

    // Reorder rows & columns -> stable elementId keeps both pointers resolved!
    controller.reorderDatasetRowsAndColumns(ds.id, true, true)
    expect(controller.inspectPointer(codeCell.livePointer).status).toBe('resolved')
    expect(controller.inspectPointer(formulaCell.frozenPointer).status).toBe('resolved')

    // Update source cells (advances revision to @rev:2)
    controller.updateCellValue(ds.id, 'row-gauss', 'col-code', 'const updated = 2\n')
    controller.updateCellValue(ds.id, 'row-gauss', 'col-formula', 'E = mc^2')

    // Live pointer & live UniMap tableView reflect @rev:3 value, while frozen @rev:1 preserves original snapshot
    const liveAfter = controller.inspectPointer(codeCell.livePointer)
    expect(liveAfter.status).toBe('resolved')
    expect(liveAfter.value).toBe('const updated = 2\n')
    expect(liveAfter.sourceRevision).toBe(3)

    const frozenAfter = controller.inspectPointer(formulaCell.frozenPointer)
    expect(frozenAfter.status).toBe('frozen-cached')
    expect(frozenAfter.pinnedRevision).toBe(1)
    expect(frozenAfter.value).toBe(formulaCell.rawText)

    syncMapReferencesWithDatasets(doc, controller.datasetAdapter.listDatasets())
    expect(doc.root.children[0].data?.table?.rows[0][0]).toBe('const updated = 2\n')
    expect(doc.root.children[1].data?.table?.rows[0][0]).toBe(formulaCell.rawText)

    // Re-bind frozen node explicitly to current revision (3)
    const rebound = bindNodeTableView(doc.root.children[1], controller.getActiveDataset(), doc.root.children[1].data!.tableView!, true)
    expect(rebound?.revision).toBe(3)
    expect(doc.root.children[1].data?.table?.rows[0][0]).toBe('E = mc^2')

    // .um DSL roundtrip preserves map bindings
    const dsl = controller.serializeActiveMapDsl()
    const reopenedDoc = controller.reopenMapFromDsl(dsl)
    expect(reopenedDoc.root.children[0].data?.pointerRef?.pointerId).toContain('@rev:live')
    expect(reopenedDoc.root.children[1].data?.pointerRef?.pointerId).toContain('@rev:1')

    // Negative: invalid @rev syntax & replaced elementId never silently redirect
    expect(parseRevisionPointerUri('unidataset://tables/t1#cell=r1:c1@rev:0')).toBeNull()
    expect(parseRevisionPointerUri('unidataset://tables/t1#cell=r1:c1@rev:-2')).toBeNull()
    expect(parseRevisionPointerUri('unidataset://tables/t1#cell=r1:c1@rev:abc')).toBeNull()

    const wrongElUri = formatRevisionPointerUri({
      datasetId: ds.id,
      rowId: 'row-gauss',
      columnId: 'col-code',
      elementId: 'tampered-element-id',
      mode: 'live',
    })
    const wrongResolved = resolveRevisionPointer(wrongElUri, {
      datasetsById: new Map([[ds.id, controller.getActiveDataset()]]),
    })
    expect(wrongResolved.status).toBe('broken')
  })

  it('4. validates all 7 UniDit typed field kinds (string/int/real/bool/date/null/pointer) & detects save conflicts', async () => {
    const controller = createDataBatchWorkbenchState({ storage: createMemoryStorage() })
    controller.uniditSession.loadIntoCoordinator('concept')

    // Positive: edit all 7 types cleanly
    controller.editUniditField('title', 'string', '量子纠缠熵')
    controller.editUniditField('sampleSize', 'int', '-42')
    controller.editUniditField('confidence', 'real', '3.14159')
    controller.editUniditField('verified', 'bool', 'false')
    controller.editUniditField('observedOn', 'date', '2024-02-29')
    controller.editUniditField('residual', 'null', 'null')
    controller.editUniditField(
      'sourceRef',
      'pointer',
      'unidataset://tables/ds-workbench-data-128#cell=row-gauss:col-formula@rev:1',
    )

    const saved = await controller.saveUniditRecord(1)
    expect(saved.revision).toBe(2)
    expect(saved.fields.find(f => f.role === 'title')?.value).toBe('量子纠缠熵')
    expect(saved.fields.find(f => f.role === 'sampleSize')?.value).toBe(-42)
    expect(saved.fields.find(f => f.role === 'confidence')?.value).toBe(3.14159)
    expect(saved.fields.find(f => f.role === 'verified')?.value).toBe(false)
    expect(saved.fields.find(f => f.role === 'observedOn')?.value).toBe('2024-02-29')
    expect(saved.fields.find(f => f.role === 'residual')?.value).toBeNull()
    expect(saved.fields.find(f => f.role === 'sourceRef')?.pointerRef?.revision).toBe(1)

    // Negative: strict rejection without silent coercion across all 7 types
    const invalidInputs: Array<[Parameters<typeof parseTypedFieldInput>[0], string]> = [
      ['string', '   '],
      ['int', '3.14'],
      ['int', '01'],
      ['real', 'NaN'],
      ['real', 'abc'],
      ['bool', 'yes'],
      ['date', '2023-02-29'],
      ['null', ''],
      ['null', 'undefined'],
      ['pointer', 'http://example.com/not-a-unipointer'],
      ['pointer', 'unidataset://tables/t1#cell=r1:c1@rev:0'],
    ]
    for (const [fieldType, bad] of invalidInputs) {
      expect(() => parseTypedFieldInput(fieldType, bad)).toThrowError(UniditFieldValidationError)
    }

    // Negative: stale expectedRevision triggers UniditSaveConflictError and preserves draft
    const staleDraft = {
      ...saved,
      fields: saved.fields.map(f => (f.role === 'title' ? { ...f, value: '冲突草稿标题', rawInput: '冲突草稿标题' } : f)),
    }
    await expect(controller.uniditSession.saveRecord(staleDraft, { expectedRevision: 1 })).rejects.toThrowError(
      UniditSaveConflictError,
    )
    expect(controller.uniditSession.getRecord('concept').fields.find(f => f.role === 'title')?.value).toBe('量子纠缠熵')
    expect(controller.uniditSession.getPreservedDraft('concept')?.status).toBe('conflict')
  })

  it('5. detects writeback conflict, supports user cancel with zero target overwrite, and preserves drafts', async () => {
    const controller = createDataBatchWorkbenchState({ storage: createMemoryStorage() })
    const metricCell = controller.state.searchResults.find(
      c => c.rowId === 'row-gauss' && c.columnId === 'col-metric',
    )!
    controller.toggleCellSelection(metricCell.cellKey, 'live')
    const artifact = controller.compileSelectedToUnique({ target: 'um' })

    // Case A: User cancels writeback preview -> target unchanged, draft preserved
    const cancelPreview = controller.startWritebackPreview({
      nodeId: 'c0',
      editedText: '0.88',
      datasetId: metricCell.datasetId,
      rowId: 'row-gauss',
      columnId: 'col-metric',
    })
    expect(cancelPreview.baseRevision).toBe(1)

    const cancelled = controller.cancelCurrentWriteback('用户主动取消写回')
    expect(cancelled.cancelled).toBe(true)
    expect(cancelled.targetUnchanged).toBe(true)
    expect(controller.getActiveDataset().rows[0].cells['col-metric']).toBe('0.95')
    expect(controller.getActiveDataset().tensorBinding?.revision).toBe(1)
    expect(controller.state.lastPreservedDraft?.status).toBe('unsaved')

    // Case B: Conflict when target advances from @rev:1 to @rev:2 after preview
    const stalePreview = prepareWritebackPreview({
      artifact,
      nodeId: 'c0',
      editedText: '0.77',
      receipt: artifact.receipts[0],
      targetDataset: controller.getActiveDataset(),
      rowId: 'row-gauss',
      columnId: 'col-metric',
    })
    controller.updateCellValue(metricCell.datasetId, 'row-gauss', 'col-metric', '0.99')
    expect(controller.getActiveDataset().tensorBinding?.revision).toBe(2)

    await expect(
      commitWriteback(stalePreview, {
        targetAdapter: controller.datasetAdapter,
        coordinator: controller.coordinator,
      }),
    ).rejects.toThrowError(WritebackConflictError)

    // Target MUST remain untouched at 0.99 (@rev:2), and conflict draft 0.77 is preserved
    expect(controller.getActiveDataset().rows[0].cells['col-metric']).toBe('0.99')
    expect(controller.getActiveDataset().tensorBinding?.revision).toBe(2)
    const conflictDraft = controller.coordinator.getPreservedDraft(`dataset:${metricCell.datasetId}`)
    expect(conflictDraft?.status).toBe('conflict')
    expect(conflictDraft && isMindMapDocument(conflictDraft.draftDocument)).toBe(true)
    if (conflictDraft && isMindMapDocument(conflictDraft.draftDocument)) {
      expect(conflictDraft.draftDocument.root.children[0].text).toBe('0.77')
    }

    // Explicit overwrite with current revision (2) succeeds and advances to @rev:3
    const committed = await commitWriteback(stalePreview, {
      targetAdapter: controller.datasetAdapter,
      coordinator: controller.coordinator,
      overwriteRevision: 2,
    })
    expect(committed.committed).toBe(true)
    expect(committed.newRevision).toBe(3)
    expect(controller.getActiveDataset().rows[0].cells['col-metric']).toBe('0.77')
    expect(controller.coordinator.getPreservedDraft(`dataset:${metricCell.datasetId}`)).toBeNull()

    // Negative: invalid numeric type writeback rejected
    expect(() =>
      prepareWritebackPreview({
        artifact,
        nodeId: 'c0',
        editedText: 'not-a-number',
        receipt: artifact.receipts[0],
        targetDataset: controller.getActiveDataset(),
        rowId: 'row-gauss',
        columnId: 'col-metric',
      }),
    ).toThrowError(UniquePipelineError)
  })

  it('6. reopens Unique .um artifact completely offline after disconnecting Gateway and rejects tampered artifacts', async () => {
    const storage = createMemoryStorage()
    const controller = createDataBatchWorkbenchState({ storage })

    const connected = await controller.session.connect({
      url: gatewayUrl,
      token: gatewayToken,
      tokenKind: 'business-session',
      workspaceId: 'ws-online-128',
      persist: false,
    })
    expect(connected).toBe(true)
    controller.refreshSessionSnapshot()
    expect(controller.state.sessionSnapshot.status).toBe('degraded')

    // Select multiline code + KaTeX formula cells and compile Unique .um while connected
    const codeCell = controller.state.searchResults.find(
      c => c.rowId === 'row-entropy' && c.columnId === 'col-code',
    )!
    const formulaCell = controller.state.searchResults.find(
      c => c.rowId === 'row-entropy' && c.columnId === 'col-formula',
    )!
    controller.toggleCellSelection(codeCell.cellKey, 'live')
    controller.toggleCellSelection(formulaCell.cellKey, 'frozen')

    const artifact = controller.compileSelectedToUnique({
      target: 'um',
      includeSource: true,
    })
    expect(artifact.target).toBe('um')

    // Disconnect Gateway & clear in-memory lastArtifact to force reopen purely from OfflineDocumentMirror!
    controller.disconnectGatewayAndClearLiveSources()
    expect(controller.state.sessionSnapshot.status).toBe('disconnected')
    controller.state.lastArtifact = null
    controller.datasetAdapter.listDatasets().forEach(ds => {
      // Simulate source dataset cleared/unavailable offline
      (ds as Dataset).rows = []
    })

    const reopened = controller.reopenOfflineUnique()
    expect(reopened.offlineVerified).toBe(true)
    expect(reopened.artifactId).toBe(artifact.artifactId)
    expect(reopened.nodes).toHaveLength(2)
    expect(reopened.nodes[0]).toMatchObject({
      kind: 'code',
      language: 'python',
      text: codeCell.rawText,
    })
    expect(reopened.nodes[1]).toMatchObject({
      kind: 'formula',
      text: formulaCell.rawText,
    })

    // Negative: tampering with .um artifact bytes fails integrity hash verification (READBACK_FAILED)
    const tampered = artifact.content.replace('def entropy(probs):', 'def tampered(probs):')
    expect(() => openUniqueArtifact({ target: 'um', content: tampered })).toThrowError(UniquePipelineError)
    try {
      openUniqueArtifact({ target: 'um', content: tampered })
    } catch (err) {
      expect((err as UniquePipelineError).code).toBe('READBACK_FAILED')
    }
  })
})
