import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { compileScript, compileTemplate, parse as parseSfc } from 'vue/compiler-sfc'
import { createWorkbenchAdapterRuntime, createWorkbenchHostServices } from '../apps/unimap-desktop/desktop/adapters/index.js'
import { createSdkBackedWorkbenchHost } from '../apps/unimap-desktop/desktop/adapters/sdkHostBridge.js'
import {
  EDITORS_BATCH_MODULE_IDS,
  UniChemWorkbenchService,
  UniDesignWorkbenchService,
  UniKeysWorkbenchService,
  UniOfficeWorkbenchService,
  buildSampleDiagramSvg,
  buildSampleDocxBytes,
  buildSamplePdfBytes,
  buildSamplePptxBytes,
  buildSampleXlsxBytes,
  createEditorsLoaderFactory,
  evaluateUniChemMeasurement,
  type UniChemStateSnapshot,
  type UniDesignBoardState,
  type UniDesignExportResult,
  type UniKeysArbitrationResult,
  type UniKeysSnapshot,
  type UniOfficeDocumentState,
  type UniOfficeExportResult,
} from '../apps/unimap-desktop/desktop/modules/editors/index.js'

const REPO_ROOT = resolve(__dirname, '..')
const EDITORS_DIR = resolve(REPO_ROOT, 'apps/unimap-desktop/desktop/modules/editors')

const SYNTHETIC_SRTIO3_CIF = `data_SrTiO3
_cell_length_a 3.905
_cell_length_b 3.905
_cell_length_c 3.905
_cell_angle_alpha 90.0
_cell_angle_beta 90.0
_cell_angle_gamma 90.0
_symmetry_space_group_name_H-M 'P m -3 m'
loop_
_atom_site_label
_atom_site_type_symbol
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
Sr1 Sr 0.0 0.0 0.0
Ti1 Ti 0.5 0.5 0.5
O1 O 0.5 0.5 0.0
O2 O 0.5 0.0 0.5
O3 O 0.0 0.5 0.5
`

const SYNTHETIC_NACL_VASP = `NaCl synthetic cubic
1.0
  5.64 0.0 0.0
  0.0 5.64 0.0
  0.0 0.0 5.64
Na Cl
1 1
Direct
  0.0 0.0 0.0
  0.5 0.5 0.5
`

const SYNTHETIC_TORSION_XYZ = `4
non-planar dihedral molecule
C 0.0 0.0 0.0
C 1.5 0.0 0.0
C 1.5 1.5 0.0
O 1.5 1.5 1.4
`

const SYNTHETIC_OCCLUDED_XYZ = `2
aligned along z-axis for occlusion test
Si 0.0 0.0 2.0
Ge 0.0 0.0 -2.0
`

const SYNTHETIC_DEGENERATE_XYZ = `6
coincident and collinear geometry test
C 0.0 0.0 0.0
C 1.5 0.0 0.0
C 3.0 0.0 0.0
O 3.0 1.5 0.0
N 0.0 0.0 0.0
S 4.0 0.0 0.0
`

describe('Standalone Workbench Batch #129 (UniKeys, UniOffice, UniDesign, UniChem)', () => {
  it('keeps all editors modules browser-safe and compiles all 4 Vue SFC panels cleanly', () => {
    const tsFiles = ['shared.ts', 'unikeys.ts', 'unioffice.ts', 'unidesign.ts', 'unichem.ts', 'panels.ts', 'index.ts']
    const vueFiles = ['UniKeysPanel.vue', 'UniOfficePanel.vue', 'UniDesignPanel.vue', 'UniChemPanel.vue']

    for (const file of [...tsFiles, ...vueFiles]) {
      const src = readFileSync(resolve(EDITORS_DIR, file), 'utf8')
      expect(src, `${file} must not import vscode`).not.toMatch(/from\s+['"]vscode['"]/)
      expect(src, `${file} must not call acquireVsCodeApi`).not.toMatch(/acquireVsCodeApi/)
      expect(src, `${file} must not import node:*`).not.toMatch(/from\s+['"]node:/)
    }

    for (const file of vueFiles) {
      const vueSrc = readFileSync(resolve(EDITORS_DIR, file), 'utf8')
      const parsed = parseSfc(vueSrc, { filename: file })
      expect(parsed.errors, `${file} parse errors`).toEqual([])
      const script = compileScript(parsed.descriptor, { id: `batch129-${file}` })
      const tpl = compileTemplate({
        source: parsed.descriptor.template!.content,
        filename: file,
        id: `batch129-${file}`,
        compilerOptions: { bindingMetadata: script.bindings },
      })
      expect(tpl.errors, `${file} template errors`).toEqual([])
    }
  })

  it('registers all 4 editor modules lazily across both Browser Runtime and SDK Cordis Host with clean disable teardown', async () => {
    const loadCounts = new Map<string, number>()
    const baseFactory = createEditorsLoaderFactory()
    const countedFactory: typeof baseFactory = entry => {
      const inner = baseFactory(entry)
      return async () => {
        loadCounts.set(entry.moduleId, (loadCounts.get(entry.moduleId) ?? 0) + 1)
        return inner()
      }
    }

    // 1) Browser-safe standalone runtime
    const browserRuntime = createWorkbenchAdapterRuntime()
    browserRuntime.registerAllEntries(countedFactory)
    expect(browserRuntime.host.listActive()).toHaveLength(0)
    expect(loadCounts.size).toBe(0)

    // Triggering UniChem lazily loads ONLY unichem once even under concurrent calls
    const [t1, t2] = await Promise.all([
      browserRuntime.trigger('customEditor:unichem.crystal'),
      browserRuntime.activateModule('unichem').then(() => ['union.unichem']),
    ])
    expect(t1).toEqual(['union.unichem'])
    expect(t2).toEqual(['union.unichem'])
    expect(loadCounts.get('unichem')).toBe(1)
    expect(browserRuntime.host.listActive().map(m => m.id)).toEqual(['union.unichem'])

    // Lazy activation check: 3D scene is NOT initialized before opening a structure
    const initialChem = await browserRuntime.host.invokeContribution<UniChemStateSnapshot>('command', 'unichem.getState')
    expect(initialChem.sceneInitialized).toBe(false)

    // 2) @uni/subplugin-sdk Cordis-backed host
    const { host: sdkHost, runtime: sdkRuntime } = createSdkBackedWorkbenchHost()
    sdkRuntime.registerAllEntries(createEditorsLoaderFactory())
    expect(sdkHost.listActive()).toHaveLength(0)
    for (const id of EDITORS_BATCH_MODULE_IDS) {
      await sdkRuntime.activateModule(id)
    }
    expect(sdkHost.listActive()).toHaveLength(4)

    // Disabling UniKeys cleans contributions and blocks re-activation until re-enabled
    await sdkRuntime.disableModule('unikeys')
    expect(sdkHost.isActive('union.unikeys')).toBe(false)
    await expect(sdkHost.invokeContribution('command', 'unikeys.getState')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(sdkRuntime.activateModule('unikeys')).rejects.toMatchObject({ code: 'FORBIDDEN' })

    await sdkRuntime.enableModule('unikeys')
    expect(sdkHost.isActive('union.unikeys')).toBe(true)

    await browserRuntime.dispose()
    await sdkRuntime.dispose()
  })

  it('UniKeys arbitrates focus safely without hijacking inputs or table cell editors and releases cleanly on disable', async () => {
    const sharedStorage = new Map<string, string>()
    const runtime = createWorkbenchAdapterRuntime()
    runtime.registerAllEntries(createEditorsLoaderFactory({ fallbackStorage: sharedStorage }))
    await runtime.activateModule('unikeys')

    // Switch to J/K profile and load custom FSM mode
    await runtime.host.invokeContribution('command', 'unikeys.setProfile', 'jk')
    const modeRes = await runtime.host.invokeContribution<{ ok: boolean; brokenModeIds: string[] }>(
      'command',
      'unikeys.loadModes',
      [
        {
          id: 'outline-nav',
          entry: { from: 'layout', key: 'g' },
          entryState: 'root',
          states: [{ id: 'root' }, { id: 'child' }],
          transitions: [
            { from: 'root', key: 'n', to: 'child', do: [{ op: 'cursor.child' }] },
          ],
        },
        {
          id: 'broken-mode',
          entry: { from: 'layout', key: 'b' },
          entryState: 'entry',
          states: [{ id: 'entry' }, { id: 'dead' }],
          transitions: [{ from: 'entry', key: 'x', do: [{ op: 'unknown.op' }] }],
        },
      ],
    )
    expect(modeRes.ok).toBe(false)
    expect(modeRes.brokenModeIds).toEqual(['broken-mode'])

    // Positive: canvas focus uses jk bindings & FSM entry/escape
    const rCanvas = await runtime.host.invokeContribution<UniKeysArbitrationResult>(
      'command',
      'unikeys.dispatchKey',
      { focusTarget: 'canvas' },
      { key: 'j' },
    )
    expect(rCanvas.handled).toBe(true)
    expect(rCanvas.layer).toBe('profile')
    expect(rCanvas.action).toBe('cursor.next')

    const rFsmEnter = await runtime.host.invokeContribution<UniKeysArbitrationResult>(
      'command',
      'unikeys.dispatchKey',
      { focusTarget: 'canvas', builtinMode: 'layout' },
      { key: 'g' },
    )
    expect(rFsmEnter.handled).toBe(true)
    expect(rFsmEnter.layer).toBe('fsm')
    expect(rFsmEnter.modeId).toBe('outline-nav')

    // Negative: IME, terminal, text input, textarea, contenteditable, and table-cell-editing NEVER get hijacked!
    for (const focusTarget of ['input', 'textarea', 'contenteditable', 'terminal'] as const) {
      for (const key of ['j', 'k', 'g', 'ArrowDown', 'Enter']) {
        const res = await runtime.host.invokeContribution<UniKeysArbitrationResult>(
          'command',
          'unikeys.dispatchKey',
          { focusTarget },
          { key },
        )
        expect(res.handled, `Must not hijack '${key}' inside ${focusTarget}`).toBe(false)
      }
    }

    const imeRes = await runtime.host.invokeContribution<UniKeysArbitrationResult>(
      'command',
      'unikeys.dispatchKey',
      { focusTarget: 'canvas', isComposing: true },
      { key: 'j' },
    )
    expect(imeRes.handled).toBe(false)
    expect(imeRes.layer).toBe('ime')

    const cellTyping = await runtime.host.invokeContribution<UniKeysArbitrationResult>(
      'command',
      'unikeys.dispatchKey',
      { focusTarget: 'table-cell-editing' },
      { key: 'j' },
    )
    expect(cellTyping.handled).toBe(false)
    expect(cellTyping.layer).toBe('table-cell-editing')

    const cellCommit = await runtime.host.invokeContribution<UniKeysArbitrationResult>(
      'command',
      'unikeys.dispatchKey',
      { focusTarget: 'table-cell-editing' },
      { key: 'Enter' },
    )
    expect(cellCommit.handled).toBe(true)
    expect(cellCommit.action).toBe('table.commitCellAndExit')

    // Escape hatch resets/exits active FSM mode
    const escExit = await runtime.host.invokeContribution<UniKeysArbitrationResult>(
      'command',
      'unikeys.dispatchKey',
      { focusTarget: 'canvas' },
      { key: 'Escape' },
    )
    expect(escExit.handled).toBe(true)
    expect(escExit.action).toBe('escape-exit')

    // Workspace persistence & reopen
    const runtime2 = createWorkbenchAdapterRuntime()
    runtime2.registerAllEntries(createEditorsLoaderFactory({ fallbackStorage: sharedStorage }))
    await runtime2.activateModule('unikeys')
    const reopenedSnap = await runtime2.host.invokeContribution<UniKeysSnapshot>('command', 'unikeys.getState')
    expect(reopenedSnap.profile).toBe('jk')
    expect(reopenedSnap.modeCount).toBe(1)

    // Clean release on disable (direct service + runtime disable)
    const direct = new UniKeysWorkbenchService({ initialProfile: 'jk' })
    expect(direct.dispatchKey({ focusTarget: 'canvas' }, { key: 'j' }).handled).toBe(true)
    direct.dispose()
    const afterDispose = direct.dispatchKey({ focusTarget: 'canvas' }, { key: 'j' })
    expect(afterDispose.handled).toBe(false)
    expect(afterDispose.layer).toBe('disabled')

    await runtime.dispose()
    await runtime2.dispose()
  })

  it('UniOffice previews docx/xlsx/pptx/pdf/md, enforces lossy export confirmation, detects conflicts, and reopens offline', async () => {
    const sharedStorage = new Map<string, string>()
    const runtime = createWorkbenchAdapterRuntime()
    runtime.registerAllEntries(createEditorsLoaderFactory({ fallbackStorage: sharedStorage }))
    await runtime.activateModule('unioffice')

    const docxBytes = await buildSampleDocxBytes({
      title: '晶体实验报告',
      paragraphs: ['第一段实验说明', '第二段结论'],
      includeTable: true,
      includeComments: true,
    })
    const xlsxBytes = await buildSampleXlsxBytes()
    const pptxBytes = await buildSamplePptxBytes()
    const pdfBytes = buildSamplePdfBytes('PDF 论文预览', ['Line A', 'Line B'])

    const docDocx = await runtime.host.invokeContribution<UniOfficeDocumentState>('command', 'unioffice.openBuffer', {
      fileName: 'report.docx',
      content: docxBytes,
    })
    expect(docDocx.format).toBe('docx')
    expect(docDocx.features.hasTables).toBe(true)
    expect(docDocx.features.hasCommentsOrRevisions).toBe(true)

    const docXlsx = await runtime.host.invokeContribution<UniOfficeDocumentState>('command', 'unioffice.openBuffer', {
      fileName: 'metrics.xlsx',
      content: xlsxBytes,
    })
    expect(docXlsx.format).toBe('xlsx')
    expect(docXlsx.sheets).toHaveLength(2)
    expect(docXlsx.features.hasMultiSheet).toBe(true)
    expect(docXlsx.features.hasFormulas).toBe(true)

    const docPptx = await runtime.host.invokeContribution<UniOfficeDocumentState>('command', 'unioffice.openBuffer', {
      fileName: 'deck.pptx',
      content: pptxBytes,
    })
    expect(docPptx.format).toBe('pptx')
    expect(docPptx.slides).toHaveLength(2)
    expect(docPptx.slides[0]?.notes).toContain('讲者备注')

    const docPdf = await runtime.host.invokeContribution<UniOfficeDocumentState>('command', 'unioffice.openBuffer', {
      fileName: 'paper.pdf',
      content: pdfBytes,
    })
    expect(docPdf.format).toBe('pdf')
    expect(docPdf.pageCount).toBe(1)
    expect(docPdf.paragraphs).toContain('Line A')

    const docMd = await runtime.host.invokeContribution<UniOfficeDocumentState>('command', 'unioffice.openBuffer', {
      fileName: 'notes.md',
      content: '# 标题\n\n:::live-table{src="unidataset://tables/demo"}\n:::',
    })
    expect(docMd.format).toBe('md')
    expect(docMd.features.hasLiveBlocks).toBe(true)

    // Lossy export gate: MUST block unconfirmed lossy export and succeed after confirmation
    const unconfirmedDocxExport = await runtime.host.invokeContribution<UniOfficeExportResult>(
      'command',
      'unioffice.export',
      docDocx.docId,
      'md',
      { confirmed: false },
    )
    expect(unconfirmedDocxExport.exported).toBe(false)
    expect(unconfirmedDocxExport.confirmationRequired).toBe(true)
    expect(unconfirmedDocxExport.assessment.lostFeatures.length).toBeGreaterThan(0)

    const confirmedDocxExport = await runtime.host.invokeContribution<UniOfficeExportResult>(
      'command',
      'unioffice.export',
      docDocx.docId,
      'md',
      { confirmed: true },
    )
    expect(confirmedDocxExport.exported).toBe(true)
    if (confirmedDocxExport.exported) {
      expect(confirmedDocxExport.artifact.fileName).toBe('report.md')
      expect(confirmedDocxExport.artifact.sha256).toMatch(/^[a-f0-9]{64}$/)
    }

    // Lossy multi-sheet xlsx -> csv check
    const xlsxCsvBlocked = await runtime.host.invokeContribution<UniOfficeExportResult>(
      'command',
      'unioffice.export',
      docXlsx.docId,
      'csv',
      {},
    )
    expect(xlsxCsvBlocked.exported).toBe(false)
    expect(xlsxCsvBlocked.confirmationRequired).toBe(true)

    // Lossless md -> md needs no confirmation
    const mdLossless = await runtime.host.invokeContribution<UniOfficeExportResult>(
      'command',
      'unioffice.export',
      docMd.docId,
      'md',
      {},
    )
    expect(mdLossless.exported).toBe(true)
    expect(mdLossless.assessment.isLossy).toBe(false)

    // Save + revision conflict + offline reopen on fresh runtime
    const saved = await runtime.host.invokeContribution<UniOfficeDocumentState>(
      'command',
      'unioffice.save',
      docDocx.docId,
      { rawText: '第一段实验说明（离线修订）\n\n第二段结论', expectedRevision: 1 },
    )
    expect(saved.revision).toBe(2)

    await expect(
      runtime.host.invokeContribution('command', 'unioffice.save', docDocx.docId, {
        rawText: '过期窗口覆盖内容',
        expectedRevision: 1,
      }),
    ).rejects.toThrow(/冲突/)

    // Negative: invalid PDF / empty buffer rejected cleanly
    const direct = new UniOfficeWorkbenchService()
    await expect(direct.openFile({ fileName: 'bad.pdf', content: 'NOT-A-PDF' })).rejects.toThrow(/PDF/)
    await expect(direct.openFile({ fileName: 'empty.md', content: '' })).rejects.toThrow(/为空/)
    direct.dispose()

    // Reopen offline in a brand new runtime instance
    const runtimeReopened = createWorkbenchAdapterRuntime()
    runtimeReopened.registerAllEntries(createEditorsLoaderFactory({ fallbackStorage: sharedStorage }))
    await runtimeReopened.activateModule('unioffice')
    const reopenedDoc = await runtimeReopened.host.invokeContribution<UniOfficeDocumentState>(
      'command',
      'unioffice.reopen',
      docDocx.docId,
    )
    expect(reopenedDoc.revision).toBe(2)
    expect(reopenedDoc.rawText).toContain('离线修订')
    expect(reopenedDoc.offlineCached).toBe(true)

    await runtime.dispose()
    await runtimeReopened.dispose()
  })

  it('UniDesign previews SVG/diagrams, constrains edits, preserves source provenance, and gates lossy SVG export', async () => {
    const sharedStorage = new Map<string, string>()
    const runtime = createWorkbenchAdapterRuntime()
    runtime.registerAllEntries(createEditorsLoaderFactory({ fallbackStorage: sharedStorage }))
    await runtime.activateModule('unidesign')

    // Import SVG containing dangerous <script> and onclick= handler -> must sanitize!
    const dirtySvg = buildSampleDiagramSvg().replace(
      '</svg>',
      '<script>alert(1)</script><rect id="bad" onclick="evil()" x="10" y="10" width="20" height="20" fill="#ff0000" /></svg>',
    )
    const imported = await runtime.host.invokeContribution<{
      board: UniDesignBoardState
      strippedDangerousElements: boolean
    }>('command', 'unidesign.importSvg', {
      name: '架构图',
      svgText: dirtySvg,
      origin: 'imported-svg',
      sourcePath: 'diagrams/arch.svg',
    })
    expect(imported.strippedDangerousElements).toBe(true)
    expect(imported.board.previewSvg).not.toContain('<script')
    expect(imported.board.previewSvg).not.toContain('onclick=')

    const origSourceHash = imported.board.provenance.sourceSha256
    expect(origSourceHash).toMatch(/^[a-f0-9]{64}$/)

    // Constrained edit snaps x=29 -> 32 (gridSize=8) and preserves immutable sourceSha256
    const edited = await runtime.host.invokeContribution<UniDesignBoardState>(
      'command',
      'unidesign.editNode',
      imported.board.boardId,
      'box-input',
      { x: 29, fill: '#2563eb', opacity: 0.9, expectedRevision: 1 },
    )
    expect(edited.nodes.find(n => n.id === 'box-input')?.x).toBe(32)
    expect(edited.provenance.revision).toBe(2)
    expect(edited.provenance.sourceSha256).toBe(origSourceHash)
    expect(edited.provenance.currentSha256).not.toBe(imported.board.provenance.currentSha256)
    expect(edited.provenance.editedFields).toContain('box-input.x')
    expect(edited.provenance.sourcePath).toBe('diagrams/arch.svg')

    // Negative constrained edit checks
    const direct = new UniDesignWorkbenchService()
    const { board: b2 } = direct.importSvg({ name: 'B2', svgText: buildSampleDiagramSvg() })
    expect(() => direct.editNodeConstrained(b2.boardId, 'box-input', { fill: 'not-a-color' })).toThrow(/填充色/)
    expect(() => direct.editNodeConstrained(b2.boardId, 'box-input', { width: 0 })).toThrow(/宽度/)
    expect(() => direct.editNodeConstrained(b2.boardId, 'box-input', { opacity: 2 })).toThrow(/透明度/)
    expect(() => direct.editNodeConstrained(b2.boardId, 'lbl-title', { text: '<script>x</script>' })).toThrow(/脚本/)
    expect(() => direct.importSvg({ name: 'Invalid', svgText: '<div>not svg</div>' })).toThrow(/SVG/)
    direct.dispose()

    // Lossy export prompt for static .svg vs lossless .unidesign.json
    const svgBlocked = await runtime.host.invokeContribution<UniDesignExportResult>(
      'command',
      'unidesign.export',
      imported.board.boardId,
      'svg',
      { confirmed: false },
    )
    expect(svgBlocked.exported).toBe(false)
    expect(svgBlocked.confirmationRequired).toBe(true)

    const svgConfirmed = await runtime.host.invokeContribution<UniDesignExportResult>(
      'command',
      'unidesign.export',
      imported.board.boardId,
      'svg',
      { confirmed: true },
    )
    expect(svgConfirmed.exported).toBe(true)

    const jsonLossless = await runtime.host.invokeContribution<UniDesignExportResult>(
      'command',
      'unidesign.export',
      imported.board.boardId,
      'unidesign-json',
      {},
    )
    expect(jsonLossless.exported).toBe(true)
    expect(jsonLossless.assessment.isLossy).toBe(false)

    // Reopen offline in fresh runtime
    const runtime2 = createWorkbenchAdapterRuntime()
    runtime2.registerAllEntries(createEditorsLoaderFactory({ fallbackStorage: sharedStorage }))
    await runtime2.activateModule('unidesign')
    const reopened = await runtime2.host.invokeContribution<UniDesignBoardState>(
      'command',
      'unidesign.reopen',
      imported.board.boardId,
    )
    expect(reopened.provenance.revision).toBe(2)
    expect(reopened.provenance.sourceSha256).toBe(origSourceHash)
    expect(reopened.nodes.find(n => n.id === 'box-input')?.x).toBe(32)

    await runtime.dispose()
    await runtime2.dispose()
  })

  it('UniChem parses CIF/XYZ/VASP, measures 2/3/4 atoms, handles occlusion & fallback picking, and prompts on degenerate geometry without crashing', async () => {
    // 1. Degraded offline capability policy (no selection.emit, no customEditor.register, no workspace.fs)
    const runtime = createWorkbenchAdapterRuntime({
      capabilityPolicy: ['view.render', 'command.register', 'storage.state'],
    })
    runtime.registerAllEntries(createEditorsLoaderFactory())
    await runtime.activateModule('unichem')

    // Lazy activation: scene not initialized until crystal loaded
    let snap = await runtime.host.invokeContribution<UniChemStateSnapshot>('command', 'unichem.getState')
    expect(snap.sceneInitialized).toBe(false)

    // Parse CIF
    snap = await runtime.host.invokeContribution<UniChemStateSnapshot>('command', 'unichem.loadContent', {
      fileName: 'srtio3.cif',
      content: SYNTHETIC_SRTIO3_CIF,
    })
    expect(snap.sceneInitialized).toBe(true)
    expect(snap.format).toBe('cif')
    expect(snap.atomCount).toBe(5)

    // Parse VASP POSCAR
    snap = await runtime.host.invokeContribution<UniChemStateSnapshot>('command', 'unichem.loadContent', {
      fileName: 'nacl.vasp',
      content: SYNTHETIC_NACL_VASP,
    })
    expect(snap.format).toBe('poscar')
    expect(snap.atomCount).toBe(2)

    // Parse XYZ & verify incremental 1 -> 2 -> 3 -> 4 atom measurement
    snap = await runtime.host.invokeContribution<UniChemStateSnapshot>('command', 'unichem.loadContent', {
      fileName: 'torsion.xyz',
      content: SYNTHETIC_TORSION_XYZ,
    })
    expect(snap.format).toBe('xyz')
    expect(snap.atomCount).toBe(4)

    const m1 = await runtime.host.invokeContribution<ReturnType<typeof evaluateUniChemMeasurement> | null>(
      'command',
      'unichem.pickAtom',
      0,
    )
    expect(m1?.kind).toBe('atom')
    expect(m1?.neighbors?.length).toBe(3)

    const m2 = await runtime.host.invokeContribution<ReturnType<typeof evaluateUniChemMeasurement> | null>(
      'command',
      'unichem.pickAtom',
      1,
    )
    expect(m2?.kind).toBe('distance')
    expect(m2?.degenerate).toBe(false)
    expect(m2?.value).toBeCloseTo(1.5, 4)

    const m3 = await runtime.host.invokeContribution<ReturnType<typeof evaluateUniChemMeasurement> | null>(
      'command',
      'unichem.pickAtom',
      2,
    )
    expect(m3?.kind).toBe('angle')
    expect(m3?.degenerate).toBe(false)
    expect(m3?.value).toBeCloseTo(90, 2)

    const m4 = await runtime.host.invokeContribution<ReturnType<typeof evaluateUniChemMeasurement> | null>(
      'command',
      'unichem.pickAtom',
      3,
    )
    expect(m4?.kind).toBe('dihedral')
    expect(m4?.degenerate).toBe(false)
    expect(Math.abs(m4?.value ?? 0)).toBeCloseTo(90, 2)

    // 2. Occlusion-safe picking + fallback list + rotation separation
    const services = createWorkbenchHostServices()
    const chem = new UniChemWorkbenchService()
    chem.loadContent({ fileName: 'occluded.xyz', content: SYNTHETIC_OCCLUDED_XYZ })
    // Set identity rotation matrix so atom 0 (z=+2) is directly in front of atom 1 (z=-2) at viewport center
    chem.setRotationMatrix([1, 0, 0, 0, 1, 0, 0, 0, 1])
    const viewport = { width: 400, height: 400 }
    const pickCenter = chem.pickAtScreenPoint(200, 200, viewport)
    expect(pickCenter.pickedAtomIndex).toBe(0) // front-most atom wins
    expect(pickCenter.occludedCandidates).toHaveLength(2)
    expect(pickCenter.occludedCandidates[0]?.index).toBe(0)
    expect(pickCenter.occludedCandidates[0]?.occluded).toBe(false)
    expect(pickCenter.occludedCandidates[1]?.index).toBe(1)
    expect(pickCenter.occludedCandidates[1]?.occluded).toBe(true)

    const fallbackList = chem.listFallbackAtoms('Ge', viewport)
    expect(fallbackList).toHaveLength(1)
    expect(fallbackList[0]?.index).toBe(1)
    expect(fallbackList[0]?.occludedByFront).toBe(true)

    // Fallback selection allows picking the occluded rear atom directly
    const rearPick = chem.pickAtom(1, { toggle: false })
    expect(rearPick?.kind).toBe('distance')

    // Rotating the view separates the two atoms horizontally on screen
    chem.rotateView(Math.PI / 2, 0)
    const afterRotate = chem.projectAtoms(viewport)
    expect(Math.abs(afterRotate[0]!.sx - afterRotate[1]!.sx)).toBeGreaterThan(20)

    // 3. Degenerate geometry prompts (zero crash, zero NaN)
    chem.loadContent({ fileName: 'degenerate.xyz', content: SYNTHETIC_DEGENERATE_XYZ })
    // Coincident 2 atoms: atom 0 (0,0,0) and atom 4 (0,0,0)
    const degenCoincident = chem.measureExplicit([0, 4], { usePbc: false })
    expect(degenCoincident.degenerate).toBe(true)
    expect(degenCoincident.degenerateReason).toBe('coincident-atoms')
    expect(degenCoincident.value).toBeNull()
    expect(degenCoincident.prompt).toContain('重合')

    // Collinear 3 atoms: atom 0 (0,0,0) - atom 1 (1.5,0,0) - atom 2 (3.0,0,0)
    const degenCollinear3 = chem.measureExplicit([0, 1, 2], { usePbc: false })
    expect(degenCollinear3.degenerate).toBe(true)
    expect(degenCollinear3.degenerateReason).toBe('collinear-atoms')
    expect(degenCollinear3.value).toBeCloseTo(180, 2)
    expect(degenCollinear3.prompt).toContain('共线')

    // Collinear 4-atom dihedral: (0,1,2) collinear + atom 3 (3.0, 1.5, 0) -> undefined plane!
    const degenDihedral = chem.measureExplicit([0, 1, 2, 3], { usePbc: false })
    expect(degenDihedral.degenerate).toBe(true)
    expect(degenDihedral.degenerateReason).toBe('collinear-atoms')
    expect(degenDihedral.value).toBeNull()
    expect(degenDihedral.prompt).toContain('无定义')

    // Coincident 4-atom dihedral (0, 4, 1, 2)
    const degenDihedralCoincident = chem.measureExplicit([0, 4, 1, 2], { usePbc: false })
    expect(degenDihedralCoincident.degenerate).toBe(true)
    expect(degenDihedralCoincident.value).toBeNull()

    // Negative: malformed/empty crystal structure throws clean error without crashing
    expect(() => chem.loadContent({ fileName: 'empty.cif', content: '' })).toThrow(/为空/)
    expect(() => chem.loadContent({ fileName: 'bad.xyz', content: 'not-an-xyz' })).toThrow()

    chem.dispose()
    services.dispose()
    await runtime.dispose()
  })
})
