import { describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { resolve } from 'node:path'
import { compileScript, compileTemplate, parse as parseSfc } from 'vue/compiler-sfc'
import { createEngineHost } from '../packages/engine-host/dist/index.js'
import { createGateway } from '../packages/unigateway/src/index.mjs'
import { createEngineKernels } from '../packages/uniengine/dist/kernels/index.js'
import { KernelDatasetStore, createTensorPlugin, tensorManifest } from '../packages/uniengine/dist/dataset/index.js'
import { createLabResultsPlugin, labResultsManifest } from '../packages/uniengine/dist/lab/index.js'
import { openUnique } from '../packages/uniengine/dist/abstract/unique/index.js'
import { createFlowPlugin, flowManifest, javascriptFlow } from '../packages/uniflowengine/src/index.mjs'
import { createLabTasks } from '../packages/gateway-client/dist/index.js'
import {
  CrossWindowRevisionCoordinator,
  OfflineDocumentMirror,
  RevisionConflictError,
} from '@/services/offlineMigration'
import {
  createWorkbenchBusinessSession,
  type StorageLike,
} from '@/services/workbenchSession'
import type { MindMapDocument } from '@/types'
import {
  UNION_MODULES_CATALOG,
  resolveMissingModulePrompt,
} from '../apps/unimap-desktop/desktop/shell/modules'
import {
  WORKBENCH_BUSINESS_ENTRIES,
} from '../apps/unimap-desktop/desktop/adapters/catalog'
import {
  createAllModulesLoaderFactory,
  createAllModulesRuntime,
} from '../apps/unimap-desktop/desktop/panels/runtime'
import { createSdkBackedWorkbenchHost } from '../apps/unimap-desktop/desktop/adapters/sdkHostBridge'
import {
  buildAbstractSlice,
  compileUniqueArtifact,
  createDataBatchWorkbenchState,
  createSeedDataBatchDataset,
  searchStorageCells,
  syncMapReferencesWithDatasets,
} from '../apps/unimap-desktop/desktop/modules/data/index'
import {
  UniOfficeWorkbenchService,
  buildSampleDocxBytes,
} from '../apps/unimap-desktop/desktop/modules/editors/index'
import { createResearchWorkbenchBatch } from '../apps/unimap-desktop/desktop/modules/research/index'
import {
  ComputeModuleError,
  createUniLabRuntime,
  createUniManagerRuntime,
  createUniTimeRuntime,
  type UniLabFlowEngineClient,
  type UniManagerGatewayClient,
  type UniManagerMilestone,
  type UniManagerTask,
  type UniTimeEntry,
  type UniTimeGatewayClient,
  computeMilestoneHash,
  computeTaskHash,
} from '../apps/unimap-desktop/desktop/modules/compute/index'
import {
  AgentsBatchError,
  createAgentsWorkbenchBatchRuntime,
} from '../apps/unimap-desktop/desktop/modules/agents/index'

const REPO_ROOT = resolve(__dirname, '..')
const DESKTOP_ROOT = resolve(REPO_ROOT, 'apps/unimap-desktop')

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

function makeCoeditDoc(id: string, text: string, updatedAt = 1000): MindMapDocument {
  return {
    id,
    name: '协同共享导图',
    type: 'mindmap',
    root: {
      id: `root-${id}`,
      text,
      isExpanded: true,
      children: [],
    },
    layout: 'mind',
    theme: 'light',
    version: '1.0.0',
    createdAt: 1000,
    updatedAt,
  }
}

describe('Union Standalone Workbench Release Candidate (#133, review #111)', () => {
  it('1. registers all 18 live modules across 5 batches with zero eager loading, zero adapter-pending, and zero leaks', async () => {
    expect(UNION_MODULES_CATALOG).toHaveLength(18)
    expect(UNION_MODULES_CATALOG.every(m => m.availability === 'ready')).toBe(true)
    expect(WORKBENCH_BUSINESS_ENTRIES).toHaveLength(18)

    const registrySrc = readFileSync(resolve(DESKTOP_ROOT, 'desktop/panels/registry.ts'), 'utf8')
    expect(registrySrc).toContain('createAllModulesRuntime')
    expect(registrySrc).not.toMatch(/from\s+['"]vscode['"]|acquireVsCodeApi|from\s+['"]node:/)

    // Verify zero vscode / node:* leaks across shell + RC Vue files and clean SFC compilation
    const rcVueFiles = [
      'desktop/DesktopShell.vue',
      'desktop/shell/AllModulesWorkbench.vue',
      'desktop/modules/agents/AgentsWorkbenchPanel.vue',
    ]
    for (const rel of rcVueFiles) {
      const fullPath = resolve(DESKTOP_ROOT, rel)
      const src = readFileSync(fullPath, 'utf8')
      expect(src, `${rel} must not import vscode`).not.toMatch(/from\s+['"]vscode['"]|acquireVsCodeApi/)
      expect(src, `${rel} must not import node:*`).not.toMatch(/from\s+['"]node:/)
      const parsed = parseSfc(src, { filename: fullPath })
      expect(parsed.errors, `${rel} parse errors`).toEqual([])
      const script = compileScript(parsed.descriptor, { id: `rc133-${rel}` })
      const tpl = compileTemplate({
        id: `rc133-${rel}`,
        filename: fullPath,
        source: parsed.descriptor.template!.content,
        compilerOptions: { bindingMetadata: script.bindings },
      })
      expect(tpl.errors, `${rel} template errors`).toEqual([])
    }

    // 1A) Browser-safe standalone panel registry runtime registers all 18 with zero eager activation
    const storage = createMemoryStorage()
    const registry = createAllModulesRuntime({ workspaceId: 'ws-rc-133', storage })
    expect(registry.registeredManifests).toHaveLength(18)
    expect(registry.runtime.host.listRegistered()).toHaveLength(18)
    expect(registry.runtime.host.listActive()).toHaveLength(0)

    // Lazily activate each of the 18 entries and verify real command + view contributions
    for (const mod of UNION_MODULES_CATALOG) {
      expect(resolveMissingModulePrompt(mod.id, [])).toBeNull()
      await registry.runtime.activateModule(mod.id)
      expect(registry.runtime.host.isActive(mod.extensionId)).toBe(true)
      const viewRes = await registry.runtime.host.invokeContribution('view', `${mod.id}.main`)
      expect(viewRes).toBeTruthy()
      const openRes = await registry.runtime.host.invokeContribution('command', `${mod.id}.open`)
      expect(openRes).toBeTruthy()
    }
    expect(registry.runtime.host.listActive()).toHaveLength(18)

    // Disabling a module removes its contributions and shows missing-module prompt
    await registry.runtime.disableModule('unichem')
    expect(registry.runtime.host.isActive('union.unichem')).toBe(false)
    await expect(registry.runtime.host.invokeContribution('command', 'unichem.open')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    const disabledPrompt = resolveMissingModulePrompt('unichem', ['unichem'])
    expect(disabledPrompt?.reasonCode).toBe('disabled')
    expect(disabledPrompt?.canReenable).toBe(true)

    await registry.dispose()

    // 1B) @uni/subplugin-sdk Cordis-backed host parity across all 18 real batch loaders
    const { host: sdkHost, runtime: sdkRuntime } = createSdkBackedWorkbenchHost({ resourceBaseDir: REPO_ROOT })
    const { loaderFactory, disposeBatches } = createAllModulesLoaderFactory({ workspaceId: 'ws-rc-sdk', storage })
    sdkRuntime.registerAllEntries(loaderFactory)
    expect(sdkHost.listRegistered()).toHaveLength(18)
    expect(sdkHost.listActive()).toHaveLength(0)

    await sdkRuntime.trigger('command:unidit.open')
    expect(sdkHost.isActive('union.unistorage')).toBe(true)
    expect(sdkHost.isActive('union.unidit')).toBe(true)
    expect(sdkHost.isActive('union.unichem')).toBe(false)

    await sdkRuntime.dispose()
    await disposeBatches()

    // 1C) Attribution & standalone production dist check
    const notices = readFileSync(resolve(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8')
    expect(notices).toContain('OneLook')
    expect(notices).toContain('MIT')

    const distIndex = resolve(DESKTOP_ROOT, 'dist/index.html')
    if (existsSync(distIndex)) {
      const html = readFileSync(distIndex, 'utf8')
      expect(html).not.toMatch(/https?:\/\/fonts\.googleapis\.com/i)
      expect(html).not.toContain('localhost:5173')
      expect(html).not.toContain('vscode-webview:')
      const assetFiles = readdirSync(resolve(DESKTOP_ROOT, 'dist/assets'))
      expect(assetFiles.some(f => f.endsWith('.js'))).toBe(true)
    }
  })

  it('2. executes Workflow 1 end-to-end: UniStorage -> UniMap -> UniDit -> UniOffice/Unique offline reopen', async () => {
    const storage = createMemoryStorage()
    const dataCtrl = createDataBatchWorkbenchState({ storage })
    const ds = createSeedDataBatchDataset()
    const crlfCode = 'export function score(v: number) {\r\n  return v * 3\r\n}\r\n'
    const matrixLatex = String.raw`\begin{pmatrix}1 & 0 \\ 0 & 1\end{pmatrix}`
    ds.rows[0].cells[ds.columns[1].id] = crlfCode
    ds.rows[0].cells[ds.columns[2].id] = matrixLatex
    dataCtrl.datasetAdapter.saveDataset(ds)
    dataCtrl.state.activeDatasetId = ds.id
    dataCtrl.refreshSearch()

    // 1) UniStorage search & selection
    const codeCell = searchStorageCells([ds], { query: 'score' })[0]
    const formulaCell = searchStorageCells([ds], { query: 'pmatrix' })[0]
    const metricCell = searchStorageCells([ds], { query: '' }).find(
      c => c.rowId === 'row-gauss' && c.columnId === ds.columns[3].id,
    )!
    expect(codeCell.rawText).toBe(crlfCode)
    expect(formulaCell.rawText).toBe(matrixLatex)

    // 2) Reorder rows/columns in UniData -> stable elementId pointer survives!
    dataCtrl.reorderDatasetRowsAndColumns(ds.id, true, true)
    const liveResolved = dataCtrl.inspectPointer(codeCell.livePointer)
    const frozenResolved = dataCtrl.inspectPointer(formulaCell.frozenPointer)
    expect(liveResolved.status).toBe('resolved')
    expect(frozenResolved.status).toBe('resolved')

    // 3) Sync UniMap node references + edit typed fields via UniDit
    const mapDoc = dataCtrl.getActiveDocument()
    syncMapReferencesWithDatasets(mapDoc, dataCtrl.datasetAdapter.listDatasets())
    const editedType = dataCtrl.editUniditField('sampleSize', 'int', '512')
    expect(editedType.fields.find(f => f.role === 'sampleSize')?.value).toBe(512)
    const savedType = await dataCtrl.saveUniditRecord(editedType.revision)
    expect(savedType.revision).toBeGreaterThan(1)

    // 4) Compile Storage -> Abstract -> Unique (.um lossless + HTML loss-confirmation gate)
    const slice = buildAbstractSlice(
      [
        { cell: codeCell, mode: 'live' },
        { cell: formulaCell, mode: 'frozen', pinnedRevision: 1 },
        { cell: metricCell, mode: 'live' },
      ],
      { workspaceId: 'ws-local-default', datasetsById: new Map([[ds.id, dataCtrl.getActiveDataset()]]) },
    )
    const umArtifact = compileUniqueArtifact(slice, {
      target: 'um',
      workspaceId: 'ws-local-default',
      actorUserId: 'rc-tester',
      includeSource: true,
    })
    expect(umArtifact.losses).toEqual([])
    const nodeReopened = openUnique({ target: 'um', content: Buffer.from(umArtifact.content, 'utf8') })
    expect(nodeReopened.values).toEqual([
      ['code', crlfCode],
      ['formula', matrixLatex],
      ['number', '0.95'],
    ])

    // 5) UniOffice DOCX export with lossy confirmation & offline reopen
    const officeSvc = new UniOfficeWorkbenchService()
    const docxBytes = await buildSampleDocxBytes({ includeTable: true, includeComments: true })
    const openedDocx = await officeSvc.openFile({
      fileName: 'experiment-summary.docx',
      content: docxBytes,
      format: 'docx',
    })
    const gatedExport = officeSvc.exportDocument(openedDocx.docId, 'md', { confirmed: false })
    expect(gatedExport.exported).toBe(false)
    const confirmedExport = officeSvc.exportDocument(openedDocx.docId, 'md', { confirmed: true })
    expect(confirmedExport.exported).toBe(true)

    // 6) Disconnect gateway & clear live sources -> offline reopen of Unique + UniMap DSL + UniOffice
    dataCtrl.state.lastArtifact = umArtifact
    dataCtrl.disconnectGatewayAndClearLiveSources()
    const offlineUnique = dataCtrl.reopenOfflineUnique({ target: 'um', content: umArtifact.content })
    expect(offlineUnique.nodes.map(n => n.text)).toEqual([crlfCode, matrixLatex, '0.95'])

    const mapDsl = dataCtrl.serializeActiveMapDsl()
    const reopenedMap = dataCtrl.reopenMapFromDsl(mapDsl)
    expect(reopenedMap.root.children.length).toBeGreaterThanOrEqual(2)

    const offlineDocx = officeSvc.reopenOffline(openedDocx.docId)
    expect(offlineDocx.offlineCached).toBe(true)
    expect(offlineDocx.title).toBe(openedDocx.title)

    officeSvc.dispose()
  })

  it('3. executes Workflow 2 end-to-end: UniPapers -> UniAnki -> UniSearch -> UniLab/UniManager/UniTime single-settlement & zero leak', async () => {
    const storage = createMemoryStorage()
    const mirror = new OfflineDocumentMirror(storage)
    const secretCanary = 'sk-rc133-canary-secret-998811'
    const personalPathCanary = '/Users/private_alice/secret_vault/paper.pdf'

    // 1) UniSearch (offline + controlled FlowEngine) -> UniPapers (selection + annotation) -> UniAnki (idempotent card + jump-back)
    const bizSess = createWorkbenchBusinessSession({ storage, workspaceId: 'ws-wf2' })
    bizSess.configure({
      url: 'http://127.0.0.1:47290',
      token: 'biz_sess_wf2_token_7711',
      tokenKind: 'business-session',
      grants: {
        'flow.network': ['read', 'network'],
        'unisearch.offline': ['read'],
      },
      persist: false,
    })
    bizSess.updateHealthFromGateway({
      ok: true,
      services: [
        { id: 'unidataengine', status: 'healthy', available: true },
        { id: 'uniflowengine', status: 'healthy', available: true },
      ],
    })

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const research = createResearchWorkbenchBatch({
      workspaceId: 'ws-wf2',
      storage,
      seedSynthetic: true,
      businessSession: bizSess,
      flowTransport: async req => ({
        provider: 'flowengine-searxng',
        hits: [
          {
            title: `Controlled Result: ${req.query}`,
            url: 'https://scholar.example.org/chlorophyll',
            snippet: '叶绿素分子在光系统 II 反应中心参与电荷分离。',
            authors: ['Lin'],
            tags: ['photobiology'],
          },
        ],
      }),
    })

    const webRes = await research.search.searchWebControlled({ query: '叶绿素' })
    expect(webRes.hits).toHaveLength(1)
    expect(fetchSpy).not.toHaveBeenCalled()

    const offlineHits = research.search.searchOffline('叶绿素')
    expect(offlineHits.length).toBeGreaterThanOrEqual(1)
    const openedPaper = research.papers.openPaper(offlineHits[0].docId, offlineHits[0].page)
    const sel = research.papers.selectPassage({
      docId: openedPaper.paper.docId,
      page: openedPaper.page,
      selectedText: '叶绿素主要吸收红光和蓝紫光',
    })
    const ann = research.papers.annotateSelection({ selection: sel, note: '核心波段' })
    const card1 = await research.anki.generateCardFromSelection({
      selection: sel,
      annotationId: ann.annotation.id,
      front: '叶绿素吸收波段？',
      back: '红光与蓝紫光',
    })
    const card2 = await research.anki.generateCardFromSelection({
      selection: sel,
      annotationId: ann.annotation.id,
      front: '叶绿素吸收波段？',
      back: '红光与蓝紫光',
    })
    expect(card1.deduplicated).toBe(false)
    expect(card2.deduplicated).toBe(true)
    const jump = research.anki.jumpBackToPaper(card1.cards[0].id)
    expect(jump.docId).toBe(openedPaper.paper.docId)
    expect(jump.page).toBe(openedPaper.page)

    // 2) UniLab pinned-revision execution via real QuickJS FlowEngine -> exit/reopen reconcile without duplicate run
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'union-133-wf2-'))
    const store = new KernelDatasetStore(createEngineKernels({ vaultRoot: root, dbPath: path.join(root, 'data.sqlite') }))
    store.save('tables', 'book', {
      id: 'book',
      name: 'WF2 Lab',
      columns: [{ id: 'a', name: 'code' }],
      rows: [
        {
          id: 'r1',
          cells: { a: 'const total = 6 * 7\nconsole.log("wf2", total)' },
          cellTypes: { a: { kind: 'code', language: 'javascript' } },
        },
      ],
    })
    const tbl = store.tensors.read('book')
    const firstCell = tbl?.at(0, 0)
    expect(tbl).toBeDefined()
    expect(firstCell).toBeDefined()
    const jsRef = { ...tbl!.ref(firstCell!.id, 'pinned'), projectId: 'p' }
    const actor = { userId: 'researcher', workspaceId: 'ws-wf2', taskId: 'lab' }
    const approved = [flowManifest, tensorManifest, labResultsManifest]
    const gateway = createGateway({
      approved: approved as never[],
      delegations: {
        'flow.runCell.v1': ['tensor.resolve.v1', 'lab.saveResult.v1'],
        'flow.reconcile.v1': ['lab.findResult.v1'],
      },
    })
    const dataEngine = createEngineHost({ gateway, approved: approved as never[], id: 'unidataengine' })
    const flowEngine = createEngineHost({ gateway, approved: approved as never[], id: 'uniflowengine' })

    try {
      const allow = ({ tensorId, userId, taskId }: { tensorId: string; userId?: string; taskId?: string }) =>
        tensorId === 'book' && userId === actor.userId && taskId === actor.taskId
      await dataEngine.start([
        createTensorPlugin({ store, workspace: actor.workspaceId, authorize: allow }),
        createLabResultsPlugin({ store, workspace: actor.workspaceId, authorize: req => req.projectId === 'p' && allow(req) }),
      ])
      await flowEngine.start([
        createFlowPlugin({
          dbPath: path.join(root, 'jobs.sqlite'),
          flows: { 'cell.book': javascriptFlow({ projectId: 'p', tensorId: 'book', timeoutMs: 1500 }) },
        }),
      ])
      for (const m of approved) {
        for (const op of m.operations) {
          gateway.grant({ ...actor, id: op.id, operationId: op.id, permissions: op.permissions })
        }
      }
      const viewSession = gateway.open({ ...actor, entry: 'vscode' })
      const workerSession = gateway.open({ ...actor, entry: 'workflow' })
      const tasks = createLabTasks(viewSession)
      let submitCalls = 0
      const flowClient: UniLabFlowEngineClient = {
        isAvailable: () => true,
        submit: async input => {
          submitCalls += 1
          return tasks.submit({
            projectId: input.projectId,
            tensorId: input.flowId.replace(/^cell\./, ''),
            elementId: input.inputRef,
            revision: Number(input.revision),
            operationId: input.operationId,
          })
        },
        runCell: operationId =>
          workerSession.call({ ns: 'flow', method: 'runCell', params: { operationId } }) as Promise<
            Awaited<ReturnType<UniLabFlowEngineClient['status']>>
          >,
        status: operationId => tasks.status(operationId),
        cancel: operationId => tasks.cancel(operationId),
        reconcile: operationId => tasks.reconcile(operationId),
        findResult: params => tasks.result(params),
      }

      const opId = randomUUID()
      const lab1 = createUniLabRuntime({
        storage,
        mirror,
        scope: { instanceKey: 'http://127.0.0.1:47290', workspaceId: 'ws-wf2', userId: 'researcher' },
        flowClient,
        autoTriggerRunCell: true,
      })
      expect(() => lab1.executeLocalShellBypass('sh -c id')).toThrowError(ComputeModuleError)
      const submitted = await lab1.submitCell({
        operationId: opId,
        cell: {
          projectId: 'p',
          tensorId: 'book',
          elementId: jsRef.elementId,
          revision: jsRef.revision,
          formatKind: 'code',
          language: 'javascript',
        },
      })
      expect(submitted.output?.stdout).toBe('wf2 42\n')
      lab1.dispose()

      const lab2 = createUniLabRuntime({
        storage,
        mirror,
        scope: { instanceKey: 'http://127.0.0.1:47290', workspaceId: 'ws-wf2', userId: 'researcher' },
        flowClient,
      })
      const reconciled = await lab2.reconcileOperation(opId)
      expect(reconciled.output?.stdout).toBe('wf2 42\n')
      expect(submitCalls).toBe(1)
      lab2.dispose()
      viewSession.close()
      workerSession.close()
    } finally {
      await flowEngine.stop()
      await dataEngine.stop()
      gateway.close()
      store.kernels.dispose()
      await fs.rm(root, { recursive: true, force: true }).catch(() => undefined)
    }

    // 3) UniTime cross-window single-settlement (2 windows race -> settlementCount === 1)
    let nowMs = 1_700_000_000_000
    let settleCalls = 0
    const settledKeys = new Map<string, UniTimeEntry>()
    const timeGateway: UniTimeGatewayClient = {
      isConnected: () => true,
      settleSegment: async params => {
        settleCalls += 1
        const cached = settledKeys.get(params.idempotencyKey)
        if (cached) return { active: null, finished: false, entry: cached }
        const entry: UniTimeEntry = {
          id: 'srv-time-1',
          settlementId: params.settlementId,
          activityId: 'act-wf2',
          activityName: '文献研读',
          mode: 'plan',
          timetableId: 'classic-pomodoro',
          segmentId: 'focus-1',
          segmentTitle: '专注',
          slotIndex: params.slotIndex,
          startedAt: nowMs - params.elapsedSec * 1000,
          endedAt: nowMs,
          durationSec: Math.max(1, params.elapsedSec),
          synced: true,
          settledByWindowId: 'gateway',
          createdAt: nowMs,
        }
        settledKeys.set(params.idempotencyKey, entry)
        return { active: null, finished: true, entry }
      },
    }
    const timeScope = { instanceKey: 'http://127.0.0.1:47290', workspaceId: 'ws-wf2', userId: 'u1' }
    const timeWinA = createUniTimeRuntime({
      windowId: 'wf2-win-a',
      storage,
      mirror,
      scope: timeScope,
      gatewayClient: timeGateway,
      now: () => nowMs,
      enableBroadcast: false,
    })
    const timeWinB = createUniTimeRuntime({
      windowId: 'wf2-win-b',
      storage,
      mirror,
      scope: timeScope,
      gatewayClient: timeGateway,
      now: () => nowMs,
      enableBroadcast: false,
    })
    await timeWinA.startTimer({
      mode: 'plan',
      activityId: 'act-wf2',
      timetableId: 'classic-pomodoro',
      sessionId: 'wf2-session',
    })
    nowMs += 1_500_000
    const [resA, resB] = await Promise.all([
      timeWinA.autoAdvanceIfComplete(nowMs),
      timeWinB.autoAdvanceIfComplete(nowMs),
    ])
    expect([resA!.settled, resB!.settled].filter(Boolean)).toHaveLength(1)
    expect(settleCalls).toBe(1)
    expect(timeWinA.getSnapshot().stats.todayTotalSec).toBe(1500)
    timeWinA.dispose()
    timeWinB.dispose()

    // 4) UniManager offline history preservation
    const remoteTask: Omit<UniManagerTask, 'canonicalHash'> = {
      id: 't-wf2',
      projectId: 'proj-1',
      projectKey: 'UNION',
      identifier: 'UNION-133',
      title: 'Workbench RC Verification',
      descriptionMd: 'RC end-to-end verification task',
      stateGroup: 'started',
      stateName: 'In Progress',
      priority: 'high',
      milestoneId: 'ms-wf2',
      version: 1,
      updatedAt: nowMs,
    }
    const remoteMs: Omit<UniManagerMilestone, 'canonicalHash'> = {
      id: 'ms-wf2',
      projectId: 'proj-1',
      projectKey: 'UNION',
      name: 'Union 2.1 RC',
      description: 'Union 2.1 RC milestone',
      status: 'in-progress',
      targetDate: '2026-12-30',
      gateCriteria: 'All tests green',
      version: 1,
      updatedAt: nowMs,
    }
    let mgrOnline = true
    const mgrClient: UniManagerGatewayClient = {
      isConnected: () => mgrOnline,
      syncSnapshot: async () => ({
        projectId: 'proj-1',
        projectKey: 'UNION',
        tasks: [{ ...remoteTask, canonicalHash: computeTaskHash(remoteTask) }],
        milestones: [{ ...remoteMs, canonicalHash: computeMilestoneHash(remoteMs) }],
        syncedAt: nowMs,
      }),
      getTask: async () => ({ ...remoteTask, canonicalHash: computeTaskHash(remoteTask) }),
      getMilestone: async () => ({ ...remoteMs, canonicalHash: computeMilestoneHash(remoteMs) }),
      updateTask: async () => ({ ...remoteTask, canonicalHash: computeTaskHash(remoteTask) }),
      updateMilestone: async () => ({ ...remoteMs, canonicalHash: computeMilestoneHash(remoteMs) }),
      createTask: async p => ({
        operationId: p.operationId,
        status: 'committed',
        task: { ...remoteTask, canonicalHash: computeTaskHash(remoteTask) },
      }),
    }
    const mgr = createUniManagerRuntime({
      storage,
      mirror,
      scope: { instanceKey: 'http://127.0.0.1:47290', workspaceId: 'ws-wf2', userId: 'u1' },
      gatewayClient: mgrClient,
    })
    await mgr.syncState()
    mgrOnline = false
    const offlineMgrSnap = mgr.getSnapshot()
    expect(offlineMgrSnap.connected).toBe(false)
    expect(offlineMgrSnap.tasks).toHaveLength(1)
    mgr.dispose()

    // 5) Agents batch zero-leakage & revoke-replay rejection
    const agents = createAgentsWorkbenchBatchRuntime({ workspaceId: 'ws-wf2' })
    expect(agents.ledger.getStartupCredentialProbes()).toBe(0)
    const idSel = agents.uniidentity.selectIdentity('synth-architect')
    expect(idSel.grantedToolPermissions).toEqual([])
    expect(idSel.composed.mcpAuthorized).toBe(false)

    await expect(agents.unimcp.authorizeAndCallTool({ toolName: 'union_vault_info' })).rejects.toMatchObject({
      code: 'AUTHORIZATION_REQUIRED',
    })

    const grant = agents.authorize({
      identityId: idSel.identity.id,
      explicitUserConsent: true,
      permissions: ['agent.dispatch', 'mcp.read'],
      allowedNamespaces: ['vault'],
    })
    await agents.uniagents.dispatchTask({
      worker: 'union',
      objective: `Audit ${secretCanary} at ${personalPathCanary}`,
      grantId: grant.grantId,
    })
    const diagJson = JSON.stringify(agents.exportDiagnostics())
    expect(diagJson).not.toContain(secretCanary)
    expect(diagJson).not.toContain(personalPathCanary)

    agents.revokeSession('wf2-revoke')
    await expect(
      agents.unimcp.authorizeAndCallTool({ toolName: 'union_vault_info', grantId: grant.grantId }),
    ).rejects.toBeInstanceOf(AgentsBatchError)

    await agents.dispose()
    research.dispose()
  })

  it('4. detects VS Code co-editing REVISION_CONFLICT, preserves draft without silent overwrite, and resolves cleanly via reload or overwrite', async () => {
    const sharedStorage = createMemoryStorage()
    const scope = { instanceKey: 'http://127.0.0.1:47290', workspaceId: 'ws-coedit' }

    const workbenchCoord = new CrossWindowRevisionCoordinator({
      storage: sharedStorage,
      windowId: 'standalone-workbench',
      enableBroadcast: false,
    })
    const vscodeCoord = new CrossWindowRevisionCoordinator({
      storage: sharedStorage,
      windowId: 'vscode-union-host',
      enableBroadcast: false,
    })

    let sharedWorkspaceDoc = makeCoeditDoc('coedit-map-1', '初始共享节点 v1', 1000)

    // Both Standalone Workbench and VS Code open the same workspace document at revision 1
    const wbLoad = workbenchCoord.recordLoad(sharedWorkspaceDoc, scope)
    const vsLoad = vscodeCoord.recordLoad(sharedWorkspaceDoc, scope)
    expect(wbLoad.revision).toBe(1)
    expect(vsLoad.revision).toBe(1)

    // VS Code edits and commits revision 2 to the shared workspace
    const vsUpdatedDoc = makeCoeditDoc('coedit-map-1', 'VS Code 宿主保存的节点 v2', 2000)
    const vsSave = await vscodeCoord.saveWithConflictCheck(
      vsUpdatedDoc,
      async d => {
        sharedWorkspaceDoc = d as MindMapDocument
        return d
      },
      { scope, readRemoteDoc: async () => sharedWorkspaceDoc },
    )
    expect(vsSave.revision).toBe(2)

    // Standalone Workbench tries to save stale local edit -> MUST throw REVISION_CONFLICT and preserve draft!
    const wbStaleEdit = makeCoeditDoc('coedit-map-1', '工作台未合并本地编辑', 2500)
    let conflictErr: RevisionConflictError | null = null
    try {
      await workbenchCoord.saveWithConflictCheck(
        wbStaleEdit,
        async d => {
          sharedWorkspaceDoc = d as MindMapDocument
          return d
        },
        { scope, readRemoteDoc: async () => sharedWorkspaceDoc },
      )
    } catch (err) {
      conflictErr = err as RevisionConflictError
    }

    expect(conflictErr).toBeInstanceOf(RevisionConflictError)
    expect(conflictErr!.code).toBe('REVISION_CONFLICT')
    expect(conflictErr!.baseRevision).toBe(1)
    expect(conflictErr!.currentRevision).toBe(2)
    // Shared workspace doc MUST NOT be silently overwritten!
    expect(sharedWorkspaceDoc.root.text).toBe('VS Code 宿主保存的节点 v2')
    const preserved = workbenchCoord.getPreservedDraft('coedit-map-1', scope)
    expect(preserved).not.toBeNull()
    expect((preserved!.draftDocument as MindMapDocument).root.text).toBe('工作台未合并本地编辑')

    // Resolution Path A: Reload VS Code's latest revision and discard conflict draft
    const reloaded = workbenchCoord.recordLoad(sharedWorkspaceDoc, scope)
    expect(reloaded.revision).toBe(2)
    workbenchCoord.discardDraft('coedit-map-1', scope)
    expect(workbenchCoord.getPreservedDraft('coedit-map-1', scope)).toBeNull()

    // Resolution Path B: Explicit overwrite after a new conflict cleans draft ONLY after confirmed persistence
    const vsUpdatedDocV3 = makeCoeditDoc('coedit-map-1', 'VS Code 宿主保存的节点 v3', 3000)
    const vsSaveV3 = await vscodeCoord.saveWithConflictCheck(
      vsUpdatedDocV3,
      async d => {
        sharedWorkspaceDoc = d as MindMapDocument
        return d
      },
      { scope, readRemoteDoc: async () => sharedWorkspaceDoc },
    )
    expect(vsSaveV3.revision).toBe(3)

    const wbMergeEdit = makeCoeditDoc('coedit-map-1', '工作台合并后显式覆盖 v4', 3500)
    await expect(
      workbenchCoord.saveWithConflictCheck(
        wbMergeEdit,
        async d => {
          sharedWorkspaceDoc = d as MindMapDocument
          return d
        },
        { scope, readRemoteDoc: async () => sharedWorkspaceDoc },
      ),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT', currentRevision: 3 })

    // If writeFn fails during explicit overwrite, draft stays preserved
    await expect(
      workbenchCoord.saveWithConflictCheck(
        wbMergeEdit,
        async () => {
          throw new Error('EACCES: read-only workspace')
        },
        { scope, overwriteRevision: 3, readRemoteDoc: async () => sharedWorkspaceDoc },
      ),
    ).rejects.toThrow(/EACCES/)
    expect(workbenchCoord.getPreservedDraft('coedit-map-1', scope)).not.toBeNull()

    // Confirmed explicit overwrite advances revision to 4 and cleans up preserved draft
    const overwriteSave = await workbenchCoord.saveWithConflictCheck(
      wbMergeEdit,
      async d => {
        sharedWorkspaceDoc = d as MindMapDocument
        return d
      },
      { scope, overwriteRevision: 3, readRemoteDoc: async () => sharedWorkspaceDoc },
    )
    expect(overwriteSave.revision).toBe(4)
    expect(sharedWorkspaceDoc.root.text).toBe('工作台合并后显式覆盖 v4')
    expect(workbenchCoord.getPreservedDraft('coedit-map-1', scope)).toBeNull()

    workbenchCoord.dispose()
    vscodeCoord.dispose()
  })
})
