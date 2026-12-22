import { describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { compileScript, compileTemplate, parse as parseSfc } from 'vue/compiler-sfc'
import { createWorkbenchBusinessSession } from '@/services/workbenchSession'
import {
  createStandaloneWorkbenchHost,
  createWorkbenchAdapterRuntime,
  createWorkbenchHostServices,
} from '../apps/unimap-desktop/desktop/adapters/index.js'
import { createSdkBackedWorkbenchHost } from '../apps/unimap-desktop/desktop/adapters/sdkHostBridge.js'
import {
  ResearchWorkbenchError,
  adaptWorkbenchStorage,
  createMemoryStorage,
  createResearchWorkbenchBatch,
  type FlowEngineSearchTransport,
} from '../apps/unimap-desktop/desktop/modules/research/index.js'

const REPO_ROOT = resolve(__dirname, '..')
const RESEARCH_DIR = resolve(REPO_ROOT, 'apps/unimap-desktop/desktop/modules/research')

function makeConnectedSession(options: {
  flowOnline?: boolean
  grants?: Record<string, readonly ('read' | 'write' | 'network' | 'execute')[]>
  token?: string
  workspaceId?: string
} = {}) {
  const flowOnline = options.flowOnline ?? true
  const session = createWorkbenchBusinessSession({
    storage: createMemoryStorage(),
    workspaceId: options.workspaceId ?? 'ws-research-1',
  })
  session.configure({
    url: 'http://127.0.0.1:47290',
    token: options.token ?? 'biz_sess_research_token_1234',
    tokenKind: 'business-session',
    grants: options.grants,
    persist: false,
  })
  session.updateHealthFromGateway({
    ok: true,
    services: [
      { id: 'unidataengine', status: 'healthy', available: true },
      {
        id: 'uniflowengine',
        status: flowOnline ? 'healthy' : 'unavailable',
        available: flowOnline,
      },
    ],
  })
  return session
}

describe('Standalone Workbench Research Batch (#130: UniSearch, UniPapers, UniAnki)', () => {
  it('completes offline Search -> PDF Page/Selection/Annotation -> Card Generation with provenance, idempotency, and jump-back', async () => {
    const storage = createMemoryStorage()
    const batch = createResearchWorkbenchBatch({
      workspaceId: 'ws-alpha',
      storage,
      seedSynthetic: true,
      nowMs: 1_700_000_000_000,
    })

    // 1. Offline local index search works with zero network/gateway
    const hits = batch.search.searchOffline('叶绿素')
    expect(hits.length).toBe(1)
    expect(hits[0].origin).toBe('offline-index')
    expect(hits[0].docId).toBe('paper-leaves')
    expect(hits[0].page).toBe(8)

    // 2. Open synthetic PDF page in UniPapers & select exact span
    const opened = batch.papers.openPaper(hits[0].docId, hits[0].page)
    expect(opened.paper.sourcePath).toBe('papers/leaves-handbook.pdf')
    expect(opened.page).toBe(8)

    const selection = batch.papers.selectPassage({
      docId: 'paper-leaves',
      page: 8,
      selectedText: '叶绿素主要吸收红光和蓝紫光',
      nowMs: 1_700_000_001_000,
    })
    expect(selection.docId).toBe('paper-leaves')
    expect(selection.page).toBe(8)
    expect(selection.anchor).toBe('p=8;char=0-13')
    expect(selection.digest).toMatch(/^[a-f0-9]{64}$/)
    expect(selection.sourceUri).toBe('unipapers://paper-leaves#page=8&anchor=p=8;char=0-13')

    // 3. Idempotent annotation creation
    const ann1 = batch.papers.annotateSelection({
      selection,
      note: '  重点：红光与蓝紫光波段吸收峰  ',
      tags: ['optics'],
      nowMs: 1_700_000_002_000,
    })
    const ann2 = batch.papers.annotateSelection({
      selection,
      note: '重点：红光与蓝紫光波段吸收峰',
      tags: ['optics'],
      nowMs: 1_700_000_003_000,
    })
    expect(ann1.deduplicated).toBe(false)
    expect(ann2.deduplicated).toBe(true)
    expect(ann2.annotation.id).toBe(ann1.annotation.id)
    expect(batch.papers.listAnnotations('paper-leaves')).toHaveLength(1)

    // 4. Card generation via @uni/unicards with full provenance & concurrent/sequential idempotent deduplication
    const [cardRes1, cardRes2] = await Promise.all([
      batch.anki.generateCardFromSelection({
        selection,
        annotationId: ann1.annotation.id,
        modelId: 'basic',
        front: '叶绿素主要吸收哪些波段的光？',
        back: '主要吸收**红光**和**蓝紫光**。',
        nowMs: 1_700_000_004_000,
      }),
      batch.anki.generateCardFromSelection({
        selection,
        annotationId: ann1.annotation.id,
        modelId: 'basic',
        front: '叶绿素主要吸收哪些波段的光？',
        back: '主要吸收**红光**和**蓝紫光**。',
        nowMs: 1_700_000_004_000,
      }),
    ])
    const cardRes3 = await batch.anki.generateCardFromSelection({
      selection,
      annotationId: ann1.annotation.id,
      modelId: 'basic',
      front: '叶绿素主要吸收哪些波段的光？',
      back: '主要吸收**红光**和**蓝紫光**。',
      nowMs: 1_700_000_005_000,
    })

    expect(cardRes1.deduplicated).toBe(false)
    expect(cardRes2.deduplicated).toBe(true)
    expect(cardRes3.deduplicated).toBe(true)
    expect(cardRes2.note.id).toBe(cardRes1.note.id)
    expect(cardRes3.cards[0].id).toBe(cardRes1.cards[0].id)
    expect(batch.anki.listNotes()).toHaveLength(1)
    expect(batch.anki.listCards()).toHaveLength(1)

    expect(cardRes1.note.sourcePointer).toBe(selection.sourceUri)
    expect(cardRes1.provenance.docId).toBe('paper-leaves')
    expect(cardRes1.provenance.page).toBe(8)
    expect(cardRes1.provenance.anchor).toBe(selection.anchor)
    expect(cardRes1.provenance.digest).toBe(selection.digest)
    expect(cardRes1.provenance.annotationId).toBe(ann1.annotation.id)
    expect(cardRes1.rendered[0].back).toContain('<strong>红光</strong>')

    // 5. Anki DSL query via @uni/unicards works on generated cards
    const dslQueue = batch.anki.getReviewQueue({
      query: 'tag:doc:paper-leaves is:new',
      nowMs: 1_700_000_005_000,
    })
    expect(dslQueue).toHaveLength(1)
    expect(dslQueue[0].provenance?.docId).toBe('paper-leaves')

    // 6. Jump back from UniAnki card to exact UniPapers page & span
    const jumpRes = batch.anki.jumpBackToPaper(cardRes1.cards[0].id)
    expect(jumpRes.ok).toBe(true)
    expect(jumpRes.docId).toBe('paper-leaves')
    expect(jumpRes.page).toBe(8)
    expect(jumpRes.anchor).toBe(selection.anchor)
    expect(jumpRes.digest).toBe(selection.digest)
    expect(jumpRes.selectedText).toBe('叶绿素主要吸收红光和蓝紫光')

    batch.dispose()
  })

  it('enforces controlled FlowEngine web search and blocks all offline/unauthorized/direct-bypass attempts', async () => {
    const storage = createMemoryStorage()
    const globalFetchSpy = vi.spyOn(globalThis, 'fetch')
    const transportSpy = vi.fn<FlowEngineSearchTransport>(async req => ({
      provider: 'flowengine-searxng',
      hits: [
        {
          title: `Result for ${req.query}`,
          url: 'https://scholar.example.org/papers/photosynthesis-2026',
          snippet: 'Photosystem II splits water molecules during light-dependent reactions.',
          authors: ['A. Researcher'],
          tags: ['photosynthesis'],
        },
      ],
    }))

    const batch = createResearchWorkbenchBatch({
      workspaceId: 'ws-net',
      storage,
      seedSynthetic: true,
      flowTransport: transportSpy,
    })

    try {
      // Case 1: No session authority -> UNAUTHORIZED, zero bypass calls
      await expect(batch.search.searchWebControlled({ query: 'photosystem II' })).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      })
      expect(transportSpy).not.toHaveBeenCalled()
      expect(globalFetchSpy).not.toHaveBeenCalled()

      // Case 2: FlowEngine offline -> FLOW_ENGINE_OFFLINE, offline index still works
      const offlineSession = makeConnectedSession({ flowOnline: false })
      batch.setSessionAuthority({
        getGeneration: () => offlineSession.getGeneration(),
        getViewSnapshot: () => offlineSession.toViewSnapshot(),
      })
      await expect(batch.search.searchWebControlled({ query: 'photosystem II' })).rejects.toMatchObject({
        code: 'FLOW_ENGINE_OFFLINE',
      })
      expect(transportSpy).not.toHaveBeenCalled()
      expect(batch.search.searchOffline('叶绿素').length).toBe(1)

      // Case 3: Direct unproxied bypass parameter -> DIRECT_NETWORK_BYPASS_FORBIDDEN
      const onlineSession = makeConnectedSession({ flowOnline: true })
      batch.setSessionAuthority({
        getGeneration: () => onlineSession.getGeneration(),
        getViewSnapshot: () => onlineSession.toViewSnapshot(),
      })
      await expect(
        batch.search.searchWebControlled({
          query: 'photosystem II',
          bypassFlowEngine: true,
        }),
      ).rejects.toMatchObject({ code: 'DIRECT_NETWORK_BYPASS_FORBIDDEN' })
      await expect(
        batch.search.searchWebControlled({
          query: 'photosystem II',
          fetchFn: globalThis.fetch,
        }),
      ).rejects.toMatchObject({ code: 'DIRECT_NETWORK_BYPASS_FORBIDDEN' })
      expect(transportSpy).not.toHaveBeenCalled()

      // Case 4: Missing network grant -> FORBIDDEN
      const readOnlySession = makeConnectedSession({
        flowOnline: true,
        grants: { 'unisearch.offline': ['read'] },
      })
      const readOnlyBatch = createResearchWorkbenchBatch({
        workspaceId: 'ws-net-ro',
        storage: createMemoryStorage(),
        flowTransport: transportSpy,
        businessSession: readOnlySession,
      })
      await expect(readOnlyBatch.search.searchWebControlled({ query: 'photosystem II' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
      expect(transportSpy).not.toHaveBeenCalled()
      readOnlyBatch.dispose()

      // Case 5: Capability policy denied gateway.client -> CAPABILITY_DENIED
      await expect(
        batch.search.searchWebControlled({
          query: 'photosystem II',
          hasGatewayCapability: false,
        }),
      ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' })
      expect(transportSpy).not.toHaveBeenCalled()

      // Case 6: Authorized FlowEngine search succeeds and can capture into workspace
      const res = await batch.search.searchWebControlled({ query: 'photosystem II', limit: 5 })
      expect(transportSpy).toHaveBeenCalledTimes(1)
      expect(globalFetchSpy).not.toHaveBeenCalled()
      expect(res.provider).toBe('flowengine-searxng')
      expect(res.hits).toHaveLength(1)
      expect(res.hits[0].origin).toBe('flowengine-web')

      const captured = batch.search.captureHitToWorkspace(res.hits[0])
      expect(captured.deduplicated).toBe(false)
      expect(batch.papers.getPaper(captured.paper.docId)).not.toBeNull()
      expect(batch.search.searchOffline('Photosystem II').length).toBe(1)

      // Case 7: Session revoked blocks subsequent web search
      onlineSession.revoke('revoked by user')
      await expect(batch.search.searchWebControlled({ query: 'photosystem II' })).rejects.toMatchObject({
        code: 'SESSION_INVALIDATED',
      })
      expect(transportSpy).toHaveBeenCalledTimes(1)

      // Case 8: Mid-flight session generation change or workspace switch discards stale results
      const slowSession = makeConnectedSession({ flowOnline: true })
      batch.setSessionAuthority({
        getGeneration: () => slowSession.getGeneration(),
        getViewSnapshot: () => slowSession.toViewSnapshot(),
      })
      batch.setFlowTransport(async req => {
        slowSession.revoke('revoked mid-flight')
        return {
          provider: 'flowengine-searxng',
          hits: [{ title: req.query, url: 'https://example.org/late', snippet: 'late' }],
        }
      })
      await expect(batch.search.searchWebControlled({ query: 'photosystem II' })).rejects.toMatchObject({
        code: 'SESSION_INVALIDATED',
      })
    } finally {
      globalFetchSpy.mockRestore()
      batch.dispose()
    }
  })

  it('reports explicit moved, missing, and stale source errors when jumping back to moved/deleted/modified papers', async () => {
    const batch = createResearchWorkbenchBatch({
      workspaceId: 'ws-prov',
      storage: createMemoryStorage(),
      seedSynthetic: true,
      nowMs: 1_700_000_000_000,
    })

    const selLeaves = batch.papers.selectPassage({
      docId: 'paper-leaves',
      page: 8,
      selectedText: '叶绿素主要吸收红光和蓝紫光',
    })
    const cardLeaves = await batch.anki.generateCardFromSelection({
      selection: selLeaves,
      front: 'Q1',
      back: 'A1',
    })

    const selCells = batch.papers.selectPassage({
      docId: 'paper-cells',
      page: 2,
      selectedText: '有氧呼吸通过糖酵解',
    })
    const cardCells = await batch.anki.generateCardFromSelection({
      selection: selCells,
      front: 'Q2',
      back: 'A2',
    })

    // Move paper-leaves to a new virtual path -> jumping back from card provenance explicitly reports PAPER_SOURCE_MOVED
    batch.papers.movePaper('paper-leaves', 'papers/archive/leaves-moved.pdf')
    let movedErr: unknown
    try {
      batch.anki.jumpBackToPaper(cardLeaves.cards[0].id)
    } catch (err) {
      movedErr = err
    }
    expect(movedErr).toBeInstanceOf(ResearchWorkbenchError)
    expect((movedErr as ResearchWorkbenchError).code).toBe('PAPER_SOURCE_MOVED')
    expect((movedErr as ResearchWorkbenchError).details).toMatchObject({
      docId: 'paper-leaves',
      expectedPath: 'papers/leaves-handbook.pdf',
      actualPath: 'papers/archive/leaves-moved.pdf',
    })

    // Annotating or making new card from stale pre-move selection is also rejected explicitly
    expect(() =>
      batch.papers.annotateSelection({ selection: selLeaves, note: 'stale' }),
    ).toThrowError(ResearchWorkbenchError)
    await expect(
      batch.anki.generateCardFromSelection({ selection: selLeaves, front: 'Q3', back: 'A3' }),
    ).rejects.toMatchObject({ code: 'PAPER_SOURCE_MOVED' })

    // External move mark also triggers PAPER_SOURCE_MOVED
    batch.papers.markPaperMoved('paper-leaves', 'papers/external/elsewhere.pdf')
    expect(() => batch.papers.openPaper('paper-leaves', 8)).toThrowError(ResearchWorkbenchError)

    // Delete paper-cells -> jumping back explicitly reports PAPER_SOURCE_MISSING
    expect(batch.papers.deletePaper('paper-cells')).toBe(true)
    let missingErr: unknown
    try {
      batch.anki.jumpBackToPaper(cardCells.cards[0].id)
    } catch (err) {
      missingErr = err
    }
    expect(missingErr).toBeInstanceOf(ResearchWorkbenchError)
    expect((missingErr as ResearchWorkbenchError).code).toBe('PAPER_SOURCE_MISSING')
    expect((missingErr as ResearchWorkbenchError).details).toMatchObject({
      docId: 'paper-cells',
      expectedPath: 'papers/cell-respiration.pdf',
    })

    // Stale digest check: re-registering paper with altered text at same path fails jumpToSource with STALE_SOURCE
    batch.papers.registerPaper({
      docId: 'paper-stale',
      title: 'Stale Paper',
      sourcePath: 'papers/stale.pdf',
      pages: [{ page: 1, text: 'Original sentence for provenance test.' }],
    })
    const selStale = batch.papers.selectPassage({
      docId: 'paper-stale',
      page: 1,
      selectedText: 'Original sentence',
    })
    batch.papers.registerPaper({
      docId: 'paper-stale',
      title: 'Stale Paper',
      sourcePath: 'papers/stale.pdf',
      pages: [{ page: 1, text: 'Modified sentence for provenance test.' }],
    })
    expect(() =>
      batch.papers.jumpToSource({
        docId: selStale.docId,
        page: selStale.page,
        anchor: selStale.anchor,
        digest: selStale.digest,
        expectedPath: selStale.sourcePath,
      }),
    ).toThrowError(ResearchWorkbenchError)
    try {
      batch.papers.jumpToSource({
        docId: selStale.docId,
        page: selStale.page,
        anchor: selStale.anchor,
        digest: selStale.digest,
        expectedPath: selStale.sourcePath,
      })
    } catch (err) {
      expect((err as ResearchWorkbenchError).code).toBe('STALE_SOURCE')
    }

    batch.dispose()
  })

  it('persists FSRS-5 review progress, undo, workspace isolation, and idempotency across workbench restart', async () => {
    const sharedStorage = createMemoryStorage()
    const t0 = 1_700_000_000_000

    const batch1 = createResearchWorkbenchBatch({
      workspaceId: 'ws-persist-a',
      storage: sharedStorage,
      seedSynthetic: true,
      nowMs: t0,
    })

    const sel = batch1.papers.selectPassage({
      docId: 'paper-leaves',
      page: 3,
      selectedText: '将光能转化为 ATP 与 NADPH 中的化学能',
      nowMs: t0 + 1000,
    })
    batch1.papers.annotateSelection({
      selection: sel,
      note: '光反应能量转换',
      nowMs: t0 + 2000,
    })
    const generated = await batch1.anki.generateCardFromSelection({
      selection: sel,
      modelId: 'cloze',
      front: '光反应将光能转化为 {{c1::ATP 与 NADPH}} 中的化学能。',
      nowMs: t0 + 3000,
    })
    const cardId = generated.cards[0].id
    expect(generated.cards[0].state).toBe('new')

    // Review Good (3) -> Undo -> Review Easy (4, graduates to review)
    const r1 = batch1.anki.reviewCard({ cardId, rating: 3, nowMs: t0 + 5000 })
    expect(r1.nextCard.state).toBe('learning')
    expect(r1.nextCard.reps).toBe(1)
    expect(batch1.anki.getStats(t0 + 5000).revlogCount).toBe(1)

    const undone = batch1.anki.undoLastReview()
    expect(undone.restored).toBe(true)
    expect(undone.card?.state).toBe('new')
    expect(batch1.anki.getStats(t0 + 5000).revlogCount).toBe(0)

    const r2 = batch1.anki.reviewCard({ cardId, rating: 4, nowMs: t0 + 6000 })
    expect(r2.nextCard.state).toBe('review')
    expect(r2.nextCard.intervalDays).toBeGreaterThanOrEqual(1)
    expect(r2.nextCard.stability).toBeGreaterThan(0)
    expect(r2.nextCard.due).toBeGreaterThan(t0 + 6000)

    // Switch to another workspace: completely isolated
    batch1.switchWorkspace('ws-persist-b', { seedSynthetic: false, nowMs: t0 + 7000 })
    expect(batch1.anki.listCards()).toHaveLength(0)
    expect(batch1.papers.listAnnotations()).toHaveLength(0)
    batch1.dispose()

    // Restart: new batch instance on same storage restores ws-persist-a FSRS progress & annotations
    const batch2 = createResearchWorkbenchBatch({
      workspaceId: 'ws-persist-a',
      storage: sharedStorage,
      seedSynthetic: true,
      nowMs: t0 + 8000,
    })

    expect(batch2.papers.listAnnotations('paper-leaves')).toHaveLength(1)
    const restoredCards = batch2.anki.listCards()
    expect(restoredCards).toHaveLength(1)
    expect(restoredCards[0].id).toBe(cardId)
    expect(restoredCards[0].state).toBe('review')
    expect(restoredCards[0].intervalDays).toBe(r2.nextCard.intervalDays)
    expect(restoredCards[0].stability).toBe(r2.nextCard.stability)
    expect(restoredCards[0].reps).toBe(1)
    expect(batch2.anki.getStats(t0 + 8000).revlogCount).toBe(1)
    // Not due immediately after graduating
    expect(batch2.anki.getReviewQueue({ nowMs: t0 + 8000 })).toHaveLength(0)
    // Becomes due once due timestamp is reached
    expect(batch2.anki.getReviewQueue({ nowMs: r2.nextCard.due + 1000 })).toHaveLength(1)

    // Repeated card generation after restart STILL deduplicates
    const duplicateAfterRestart = await batch2.anki.generateCardFromSelection({
      selection: sel,
      modelId: 'cloze',
      front: '光反应将光能转化为 {{c1::ATP 与 NADPH}} 中的化学能。',
      nowMs: t0 + 9000,
    })
    expect(duplicateAfterRestart.deduplicated).toBe(true)
    expect(batch2.anki.listCards()).toHaveLength(1)

    batch2.dispose()
  })

  it('integrates cleanly into #127 Standalone Workbench SDK & Browser hosts with lazy loading, capability degradation, and disable/remount cleanup', async () => {
    const services = createWorkbenchHostServices({ activeWorkspaceId: 'ws-sdk-130' })
    const storage = adaptWorkbenchStorage(services.storage)
    const session = makeConnectedSession({ flowOnline: true, workspaceId: 'ws-sdk-130' })
    const batch = createResearchWorkbenchBatch({
      workspaceId: 'ws-sdk-130',
      storage,
      files: services.files,
      selectionAdapter: services.selection,
      businessSession: session,
      flowTransport: async req => ({
        provider: 'flowengine-mock',
        hits: [{ title: `Web:${req.query}`, url: 'https://example.org/w1', snippet: 'Web snippet' }],
      }),
    })

    // 1. SDK-backed host (#78 + #127)
    const { host: sdkHost, runtime: sdkRuntime, services: sdkServices } = createSdkBackedWorkbenchHost({
      resourceBaseDir: REPO_ROOT,
    })
    batch.bindToRuntime(sdkRuntime)

    expect(sdkHost.listRegistered()).toHaveLength(18)
    // Zero eager module activations at startup
    expect(sdkHost.listActive()).toHaveLength(0)

    // Triggering unisearch loads ONLY union.unisearch
    await sdkRuntime.trigger('command:unisearch.open')
    expect(sdkHost.listActive().map(m => m.id)).toEqual(['union.unisearch'])

    const offlineHits = await sdkHost.invokeContribution<readonly { docId: string; page: number }[]>(
      'command',
      'unisearch.searchOffline',
      'ATP 合酶',
    )
    expect(offlineHits).toHaveLength(1)
    expect(offlineHits[0].docId).toBe('paper-cells')

    // Triggering unipapers loads union.unipapers on demand
    await sdkRuntime.trigger('command:unipapers.open')
    expect(sdkHost.isActive('union.unipapers')).toBe(true)
    const sel = await sdkHost.invokeContribution<{ docId: string; page: number; anchor: string; digest: string; sourcePath: string }>(
      'command',
      'unipapers.selectPassage',
      { docId: 'paper-cells', page: 5, selectedText: 'ATP 合酶' },
    )
    expect(sdkServices.selection.getSelection()?.moduleId).toBe('unipapers')

    // Triggering unianki loads union.unianki on demand & executes generate/answer/jump
    await sdkRuntime.trigger('command:unianki.open')
    const cardCreated = await sdkHost.invokeContribution<{ cards: { id: string }[] }>(
      'command',
      'unianki.generateCard',
      { selection: sel, front: 'ATP 合酶位于哪里？', back: '线粒体内膜' },
    )
    await sdkHost.invokeContribution('command', 'unianki.answerCard', {
      cardId: cardCreated.cards[0].id,
      rating: 3,
    })
    const jumped = await sdkHost.invokeContribution<{ ok: boolean; page: number }>(
      'command',
      'unianki.jumpToSource',
      cardCreated.cards[0].id,
    )
    expect(jumped.ok).toBe(true)
    expect(jumped.page).toBe(5)

    // Disabling unianki removes its contributions; remounting restores them
    await sdkRuntime.disableModule('unianki')
    expect(sdkHost.isActive('union.unianki')).toBe(false)
    await expect(sdkHost.invokeContribution('command', 'unianki.open')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    await sdkRuntime.enableModule('unianki')
    expect(sdkHost.isActive('union.unianki')).toBe(true)

    // 2. Degraded capability policy (no gateway.client): offline search works, web search is denied cleanly
    const degradedHost = createStandaloneWorkbenchHost({
      hostServices: services.toSubpluginHostServices(),
      capabilityPolicy: ['view.render', 'command.register', 'storage.state'],
    })
    const degradedRuntime = createWorkbenchAdapterRuntime({
      host: degradedHost,
      capabilityPolicy: ['view.render', 'command.register', 'storage.state'],
    })
    batch.bindToRuntime(degradedRuntime)
    await degradedRuntime.activateModule('unisearch')
    const degradedOffline = await degradedHost.invokeContribution<readonly unknown[]>(
      'command',
      'unisearch.searchOffline',
      '叶绿素',
    )
    expect(degradedOffline).toHaveLength(1)
    await expect(
      degradedHost.invokeContribution('command', 'unisearch.searchWeb', { query: 'chlorophyll' }),
    ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' })

    await degradedRuntime.dispose()
    await sdkRuntime.dispose()
    batch.dispose()
    services.dispose()
  })

  it('keeps research modules free of vscode/node built-ins and compiles ResearchWorkbenchPanel.vue cleanly', () => {
    const files = readdirSync(RESEARCH_DIR).filter(name => name.endsWith('.ts') || name.endsWith('.vue'))
    expect(files.length).toBeGreaterThanOrEqual(7)

    for (const file of files) {
      const src = readFileSync(resolve(RESEARCH_DIR, file), 'utf8')
      expect(src, `${file} must not import vscode`).not.toMatch(/from\s+['"]vscode['"]/)
      expect(src, `${file} must not require vscode`).not.toMatch(/require\(['"]vscode['"]\)/)
      expect(src, `${file} must not call acquireVsCodeApi`).not.toMatch(/acquireVsCodeApi/)
      expect(src, `${file} must not import node:*`).not.toMatch(/from\s+['"]node:/)
    }

    const vueSrc = readFileSync(resolve(RESEARCH_DIR, 'ResearchWorkbenchPanel.vue'), 'utf8')
    const parsed = parseSfc(vueSrc, { filename: 'ResearchWorkbenchPanel.vue' })
    expect(parsed.errors).toEqual([])
    const script = compileScript(parsed.descriptor, { id: 'research-workbench-panel' })
    expect(script.content).toContain('createResearchWorkbenchBatch')
    const tpl = compileTemplate({
      source: parsed.descriptor.template!.content,
      filename: 'ResearchWorkbenchPanel.vue',
      id: 'research-workbench-panel',
      compilerOptions: { bindingMetadata: script.bindings },
    })
    expect(tpl.errors).toEqual([])
    expect(tpl.code).toContain('research-workbench-panel')
    expect(tpl.code).toContain('unianki-jump-source-btn')
  })
})
