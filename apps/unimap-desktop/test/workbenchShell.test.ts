import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  UNION_MODULES_CATALOG,
  WORKBENCH_PRIMARY_NAV,
  resolveMissingModulePrompt,
} from '../desktop/shell/modules'
import {
  DEFAULT_WORKSPACE_ID,
  activateDocumentTab,
  closeDocumentTab,
  createDefaultSessionState,
  createWorkspaceEntry,
  cycleDocumentTab,
  getActiveTab,
  getActiveWorkspaceState,
  loadWorkbenchSession,
  openDocumentTab,
  removeWorkspaceEntry,
  renameWorkspaceEntry,
  saveWorkbenchSession,
  switchWorkspaceEntry,
  toggleModuleDisabledState,
  type StorageLike,
} from '../desktop/shell/session'
import {
  SAMPLE_LITERATURE_ID,
  SAMPLE_MINDMAP_ID,
  SAMPLE_TABLE_ID,
  buildSampleLiteratureExcerpt,
  buildSampleMindMapDocument,
  buildSampleTableDataset,
} from '../desktop/shell/samples'
import { _resetGatewayStateForTest, gatewayVol } from '@/services/gatewayVol'
import { createResearchWorkbenchBatch } from '../desktop/modules/research/runtime'

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial))
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
  }
}

describe('Union Workbench Shell — Session, Workspaces, Tabs & Modules', () => {
  it('starts in first-launch empty state without forcing a MindMap tab', () => {
    const storage = createMemoryStorage()
    const session = loadWorkbenchSession(storage)

    expect(session.firstLaunchDone).toBe(false)
    expect(session.activeWorkspaceId).toBe(DEFAULT_WORKSPACE_ID)
    expect(session.workspaces).toHaveLength(1)

    const wsState = getActiveWorkspaceState(session)
    expect(wsState.openTabs).toEqual([])
    expect(wsState.activeTabId).toBeNull()
    expect(wsState.activeNavId).toBe('home')
    expect(getActiveTab(session)).toBeNull()
  })

  it('opens Table and Literature samples directly without creating any MindMap tab and persists across reload', () => {
    const storage = createMemoryStorage()
    const session = loadWorkbenchSession(storage)
    session.firstLaunchDone = true

    const tableSample = buildSampleTableDataset()
    const litSample = buildSampleLiteratureExcerpt()

    openDocumentTab(session, {
      kind: 'table',
      docId: tableSample.id,
      title: tableSample.name,
      isSample: true,
    })
    openDocumentTab(session, {
      kind: 'literature',
      docId: litSample.id,
      title: litSample.name,
      isSample: true,
    })

    const wsBefore = getActiveWorkspaceState(session)
    expect(wsBefore.openTabs).toHaveLength(2)
    expect(wsBefore.openTabs.some(t => t.kind === 'mindmap')).toBe(false)
    expect(wsBefore.activeNavId).toBe('unipapers')
    expect(wsBefore.recentDocs.map(d => d.kind)).toEqual(['literature', 'table'])

    expect(saveWorkbenchSession(session, storage)).toBe(true)

    const reopened = loadWorkbenchSession(storage)
    expect(reopened.firstLaunchDone).toBe(true)
    const wsAfter = getActiveWorkspaceState(reopened)
    expect(wsAfter.openTabs).toHaveLength(2)
    expect(getActiveTab(reopened)?.kind).toBe('literature')
    expect(getActiveTab(reopened)?.docId).toBe(SAMPLE_LITERATURE_ID)
  })

  it('recovers gracefully from corrupt or partial persisted session JSON (negative case)', () => {
    const corruptStorage = createMemoryStorage({
      'union:workbench:session:v1': '{not-valid-json',
    })
    const recovered = loadWorkbenchSession(corruptStorage)
    expect(recovered.activeWorkspaceId).toBe(DEFAULT_WORKSPACE_ID)
    expect(getActiveWorkspaceState(recovered).openTabs).toEqual([])

    const partialStorage = createMemoryStorage({
      'union:workbench:session:v1': JSON.stringify({
        workspaces: [{ id: 'ws-a', name: 'A' }],
        activeWorkspaceId: 'missing-ws',
        workspaceStates: {
          'ws-a': {
            openTabs: [
              { kind: 'invalid-kind', docId: 'x' },
              { kind: 'table', docId: 'tbl-1', title: '实验表' },
            ],
            activeTabId: 'nonexistent-tab',
          },
        },
      }),
    })
    const normalized = loadWorkbenchSession(partialStorage)
    expect(normalized.activeWorkspaceId).toBe('ws-a')
    expect(getActiveWorkspaceState(normalized).openTabs).toHaveLength(1)
    expect(getActiveWorkspaceState(normalized).activeTabId).toBeNull()
    expect(getActiveWorkspaceState(normalized).activeNavId).toBe('home')
  })

  it('isolates tabs and recent docs across workspaces and prevents deleting last workspace', () => {
    const session = createDefaultSessionState()
    openDocumentTab(session, { kind: 'table', docId: 't-local', title: '本地表' })

    const wsB = createWorkspaceEntry(session, { name: '研究项目 B' })
    expect(session.activeWorkspaceId).toBe(wsB.id)
    expect(getActiveWorkspaceState(session).openTabs).toEqual([])

    openDocumentTab(session, { kind: 'literature', docId: 'l-b', title: '论文 B' })
    expect(getActiveWorkspaceState(session).openTabs).toHaveLength(1)

    expect(renameWorkspaceEntry(session, wsB.id, '研究项目 B-改')).toBe(true)
    expect(session.workspaces.find(w => w.id === wsB.id)?.name).toBe('研究项目 B-改')

    switchWorkspaceEntry(session, DEFAULT_WORKSPACE_ID)
    expect(getActiveWorkspaceState(session).openTabs.map(t => t.docId)).toEqual(['t-local'])

    expect(removeWorkspaceEntry(session, wsB.id)).toBe(true)
    expect(removeWorkspaceEntry(session, DEFAULT_WORKSPACE_ID)).toBe(false)
  })

  it('cycles and closes document tabs cleanly, returning to home empty state when last tab closes', () => {
    const session = createDefaultSessionState()
    const t1 = openDocumentTab(session, { kind: 'table', docId: 't1', title: '表1' })
    const t2 = openDocumentTab(session, { kind: 'literature', docId: 'l2', title: '文献2' })
    const t3 = openDocumentTab(session, { kind: 'mindmap', docId: 'm3', title: '导图3' })

    expect(getActiveTab(session)?.id).toBe(t3.id)
    expect(cycleDocumentTab(session, 1)?.id).toBe(t1.id)
    expect(cycleDocumentTab(session, -1)?.id).toBe(t3.id)

    activateDocumentTab(session, t2.id)
    expect(getActiveTab(session)?.id).toBe(t2.id)

    expect(closeDocumentTab(session, t2.id)?.id).toBe(t3.id)
    expect(closeDocumentTab(session, t3.id)?.id).toBe(t1.id)
    expect(closeDocumentTab(session, t1.id)).toBeNull()
    expect(getActiveWorkspaceState(session).activeNavId).toBe('home')
  })

  it('lists all 18 Union modules as ready and produces clear missing/disabled module prompts', () => {
    expect(UNION_MODULES_CATALOG).toHaveLength(18)
    expect(UNION_MODULES_CATALOG.every(m => m.availability === 'ready')).toBe(true)
    expect(WORKBENCH_PRIMARY_NAV.some(i => i.id === 'unidata')).toBe(true)
    expect(WORKBENCH_PRIMARY_NAV.some(i => i.id === 'unipapers')).toBe(true)

    for (const mod of UNION_MODULES_CATALOG) {
      expect(resolveMissingModulePrompt(mod.id, [])).toBeNull()
    }

    const session = createDefaultSessionState()
    expect(toggleModuleDisabledState(session, 'unidata')).toBe(true)
    const disabledPrompt = resolveMissingModulePrompt('unidata', session.disabledModules)
    expect(disabledPrompt).not.toBeNull()
    expect(disabledPrompt?.reasonCode).toBe('disabled')
    expect(disabledPrompt?.canReenable).toBe(true)

    const syntheticPendingPrompt = resolveMissingModulePrompt('synthetic-pending', [], [
      {
        ...UNION_MODULES_CATALOG[0],
        id: 'synthetic-pending',
        extensionId: 'union.synthetic-pending',
        availability: 'adapter-pending',
      },
    ])
    expect(syntheticPendingPrompt?.reasonCode).toBe('adapter-pending')
    expect(syntheticPendingPrompt?.canReenable).toBe(false)

    const unknownPrompt = resolveMissingModulePrompt('nonexistent-mod', [])
    expect(unknownPrompt).not.toBeNull()
    expect(unknownPrompt?.reasonCode).toBe('unknown')
  })

  it('builds deterministic offline sample documents with valid payloads', () => {
    const mm = buildSampleMindMapDocument(1000)
    const tbl = buildSampleTableDataset(1000)
    const lit = buildSampleLiteratureExcerpt(1000)

    expect(mm.id).toBe(SAMPLE_MINDMAP_ID)
    expect(mm.root.children.length).toBeGreaterThanOrEqual(3)
    expect(tbl.id).toBe(SAMPLE_TABLE_ID)
    expect(tbl.columns.length).toBeGreaterThanOrEqual(3)
    expect(tbl.rows.length).toBeGreaterThanOrEqual(3)
    expect(lit.id).toBe(SAMPLE_LITERATURE_ID)
    expect(lit.source.title).toContain('Attention')
  })

  it('keeps production index.html CDN-free and preserves OneLook MIT attribution in THIRD_PARTY_NOTICES.md', () => {
    const desktopRoot = resolve(__dirname, '..')
    const repoRoot = resolve(desktopRoot, '../..')

    const html = readFileSync(resolve(desktopRoot, 'index.html'), 'utf8')
    expect(html).not.toMatch(/https?:\/\/fonts\.googleapis\.com/i)
    expect(html).not.toMatch(/https?:\/\/fonts\.gstatic\.com/i)
    expect(html).toContain('Union Workbench')

    const notices = readFileSync(resolve(repoRoot, 'THIRD_PARTY_NOTICES.md'), 'utf8')
    expect(notices).toContain('OneLook')
    expect(notices).toContain('MIT')
  })

  it('synchronizes gatewayVol, researchBatch, and ComputeWorkbenchPanel key on workspace switch and omits URL ?token= hint (Gate 2 Track C)', () => {
    const desktopRoot = resolve(__dirname, '..')
    const shellSrc = readFileSync(resolve(desktopRoot, 'desktop/DesktopShell.vue'), 'utf8')
    const allModulesSrc = readFileSync(resolve(desktopRoot, 'desktop/shell/AllModulesWorkbench.vue'), 'utf8')

    // A fresh shell binds storage and the gateway before any new workspace is used.
    expect(shellSrc).toContain('gatewayVol.switchWorkspace')
    expect(shellSrc).toContain('syncGatewayWorkspaceScope(activeWorkspace.value)')
    expect(shellSrc).toContain('bindLocalWorkspace(session.activeWorkspaceId)')
    expect(shellSrc).toContain('await waitForWorkbenchWrites()')
    expect(shellSrc).toContain('location.reload()')

    // AllModulesWorkbench re-keys ComputeWorkbenchPanel by workspaceId and switches researchBatch workspace
    expect(allModulesSrc).toContain(':key="`compute-${workspaceId}-${gatewayUrl}-${gatewaySessionState}-${moduleId}`"')
    expect(allModulesSrc).toContain('researchBatch?.switchWorkspace(nextWorkspaceId)')

    // Real runtime verification: gatewayVol.switchWorkspace + researchBatch.switchWorkspace update scope cleanly
    _resetGatewayStateForTest()
    const switched = gatewayVol.switchWorkspace({ workspaceId: 'ws-track-c-2', persist: false })
    expect(switched.workspaceId).toBe('ws-track-c-2')
    expect(gatewayVol.getSessionSnapshot().scope.workspaceId).toBe('ws-track-c-2')

    const researchBatch = createResearchWorkbenchBatch({ workspaceId: 'ws-local-default', seedSynthetic: true })
    expect(researchBatch.store.getWorkspaceId()).toBe('ws-local-default')
    researchBatch.switchWorkspace('ws-track-c-2')
    expect(researchBatch.store.getWorkspaceId()).toBe('ws-track-c-2')
    researchBatch.dispose()
    _resetGatewayStateForTest()

    // (b) Gateway settings modal hint must NOT advertise ?token= or &token= URL query parameters
    expect(shellSrc).not.toMatch(/[?&]token=/)
    expect(shellSrc).not.toMatch(/[?&]amp;token=/)
  })
})
