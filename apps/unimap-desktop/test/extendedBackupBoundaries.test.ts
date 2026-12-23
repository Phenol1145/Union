import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/services/db'
import { sha256Hex } from '@/services/workbenchSession'
import {
  createDataBatchWorkbenchState,
  createSeedDataBatchDataset,
  createSeedDataBatchMindMap,
} from '../desktop/modules/data/state'
import { createDefaultTypedFieldRecord } from '../desktop/modules/data/uniditFieldEditor'
import {
  MapConflict,
  createHandoffDraft,
  openMap,
  renderDraft,
  saveMap,
} from '../desktop/shell/coeditFile'
import {
  WORKBENCH_MODULE_PARITY_MATRIX,
  getModuleParityEntry,
  verifyParityCatalogAlignment,
} from '../desktop/shell/moduleParity'
import { UNION_MODULES_CATALOG } from '../desktop/shell/modules'
import {
  DEFAULT_WORKSPACE_ID,
  WORKBENCH_SESSION_STORAGE_KEY,
  createDefaultSessionState,
  loadWorkbenchSession,
  openDocumentTab,
  saveWorkbenchSession,
} from '../desktop/shell/session'
import {
  WORKSPACE_BACKUP_BOUNDARY,
  backupLimit,
  exportWorkspace,
  importWorkspace,
  parseBackup,
  type WorkspaceCopy,
} from '../desktop/shell/workspaceBackup'

const EXPECTED_18_MODULES = [
  'unimap',
  'unikeys',
  'unidit',
  'unistorage',
  'unioffice',
  'unimanager',
  'unidesign',
  'unipapers',
  'unianki',
  'unilab',
  'unisearch',
  'uniagents',
  'unimcp',
  'unichem',
  'unidata',
  'uniidentity',
  'uniskills',
  'unitime',
] as const

function createMemoryWebStorage() {
  const store = new Map<string, string>()
  return {
    store,
    get length() {
      return store.size
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
    snapshot: () => JSON.stringify(Array.from(store.entries()).sort(([a], [b]) => a.localeCompare(b))),
  }
}

function createSampleCopy(name = 'Local Workspace A'): WorkspaceCopy {
  const dataset = createSeedDataBatchDataset(1700000000000)
  const doc = createSeedDataBatchMindMap(dataset, 1700000000000)
  return {
    format: 'union.local-workspace.v1',
    name,
    records: {
      documents: [doc],
      datasets: [dataset],
      graphs: [],
      codeSlices: [],
      literature: [
        {
          id: 'lit-reopen-1',
          name: 'Saved Excerpt',
          source: { title: 'Test Paper', author: 'Author A' },
          text: 'Persisted literature passage for reopen verification.',
          tags: ['boundary'],
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
        },
      ],
    },
    table: { dataset, doc },
    type: createDefaultTypedFieldRecord(),
  }
}

function encodeEnvelope(payload: unknown): string {
  return JSON.stringify({ payload, digest: sha256Hex(JSON.stringify(payload)) })
}

function createMockUmFile(initialBody: string, initialMtime = 1700000001000) {
  let bytes = initialBody
  let mtime = initialMtime
  let pending = ''
  let writableCalls = 0
  let abortCalls = 0

  const handle = {
    name: 'project-map.um',
    getFile: async () => new File([bytes], 'project-map.um', { lastModified: mtime }),
    createWritable: async (options: { mode: string }) => {
      writableCalls += 1
      expect(options.mode).toBe('exclusive')
      return {
        write: async (text: string) => {
          pending = text
        },
        close: async () => {
          bytes = pending
          mtime += 1000
        },
        abort: async () => {
          abortCalls += 1
          pending = ''
        },
      }
    },
  }

  return {
    handle: handle as unknown as FileSystemFileHandle,
    externalModify: (nextBody: string, nextMtime = mtime + 5000) => {
      bytes = nextBody
      mtime = nextMtime
    },
    externalTouchMtime: (nextMtime = mtime + 5000) => {
      mtime = nextMtime
    },
    read: () => bytes,
    getMtime: () => mtime,
    getWritableCalls: () => writableCalls,
    getAbortCalls: () => abortCalls,
  }
}

describe('Extended workbench scenarios & 32 MiB plaintext backup boundaries (#266)', () => {
  const originalLocalStorage = globalThis.localStorage
  const originalSessionStorage = globalThis.sessionStorage

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: originalSessionStorage,
      configurable: true,
      writable: true,
    })
  })

  describe('1. Directory reopen & data retention', () => {
    it('reopens a saved workspace directory with tabs, table edits, and typed revisions intact', async () => {
      const storage = createMemoryWebStorage()
      const session = createDefaultSessionState(1000)
      session.firstLaunchDone = true
      openDocumentTab(session, { kind: 'table', docId: 'tbl-reopen', title: '实验数据表' })
      openDocumentTab(session, { kind: 'literature', docId: 'lit-reopen', title: '论文摘录' })
      expect(saveWorkbenchSession(session, storage)).toBe(true)

      const firstOpen = createDataBatchWorkbenchState({ storage, workspaceId: DEFAULT_WORKSPACE_ID })
      const dsId = firstOpen.getActiveDataset().id
      firstOpen.updateCellValue(dsId, 'row-gauss', 'col-name', 'Reopened-Cell-Value')
      const field = firstOpen.state.activeTypeRecord.fields[0]
      firstOpen.editUniditField(field.role, field.fieldType, 'Reopened-Type-Value')
      await firstOpen.saveUniditRecord()

      // Simulate full directory/session reopen
      const reopenedSession = loadWorkbenchSession(storage)
      expect(reopenedSession.workspaceStates[DEFAULT_WORKSPACE_ID].openTabs.map(t => t.docId)).toEqual([
        'tbl-reopen',
        'lit-reopen',
      ])
      const reopenedData = createDataBatchWorkbenchState({ storage, workspaceId: DEFAULT_WORKSPACE_ID })
      expect(reopenedData.getActiveDataset().rows[0].cells['col-name']).toBe('Reopened-Cell-Value')
      expect(reopenedData.state.activeTypeRecord.fields[0].rawInput).toBe('Reopened-Type-Value')
      expect(reopenedData.state.activeTypeRecord.revision).toBe(2)
    })
  })

  describe('2. Stale copy, concurrent modification conflict rejection & manual handoff', () => {
    const sampleUm = '{"root":{"data":{"text":"baseline-v1"},"children":[]},"meta":{"keep":12345678901234567}}'

    it('rejects stale copy write when external content/size/digest changed and preserves external file', async () => {
      const f = createMockUmFile(sampleUm, 10000)
      const baseline = await openMap(f.handle)
      expect(baseline.size).toBe(new Blob([sampleUm]).size)
      expect(baseline.lastModified).toBe(10000)
      expect(baseline.digest).toBe(sha256Hex(sampleUm))

      const externalBody = sampleUm.replace('baseline-v1', 'vscode-edited-v2')
      f.externalModify(externalBody, 20000)

      let caught: unknown
      try {
        await saveMap(baseline, 'workbench-stale-edit')
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(MapConflict)
      const conflict = caught as MapConflict
      expect(conflict.code).toBe('REVISION_CONFLICT')
      expect(conflict.diagnostic?.stage).toBe('pre-write')
      expect(conflict.diagnostic?.expectedDigest).toBe(baseline.digest)
      expect(conflict.diagnostic?.actualDigest).toBe(sha256Hex(externalBody))
      expect(f.read()).toBe(externalBody)
      expect(f.getWritableCalls()).toBe(0)
    })

    it('rejects write when external mtime changed even if byte length is identical', async () => {
      const f = createMockUmFile(sampleUm, 10000)
      const baseline = await openMap(f.handle)

      f.externalTouchMtime(25000)

      let caught: unknown
      try {
        await saveMap(baseline, 'stale-mtime-write')
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(MapConflict)
      const conflict = caught as MapConflict
      expect(conflict.diagnostic?.stage).toBe('pre-write')
      expect(conflict.diagnostic?.expectedLastModified).toBe(10000)
      expect(conflict.diagnostic?.actualLastModified).toBe(25000)
      expect(f.read()).toBe(sampleUm)
      expect(f.getWritableCalls()).toBe(0)
    })

    it('rejects concurrent modification occurring during staged write and aborts stream without overwriting', async () => {
      const f = createMockUmFile(sampleUm, 10000)
      const baseline = await openMap(f.handle)
      const externalConcurrent = sampleUm.replace('baseline-v1', 'concurrent-v2')

      const origCreateWritable = f.handle.createWritable.bind(f.handle)
      f.handle.createWritable = async options => {
        const stream = await origCreateWritable(options)
        const origWrite = stream.write.bind(stream)
        stream.write = async data => {
          await origWrite(data)
          f.externalModify(externalConcurrent, 30000)
        }
        return stream
      }

      let caught: unknown
      try {
        await saveMap(baseline, 'workbench-raced-edit')
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(MapConflict)
      expect((caught as MapConflict).diagnostic?.stage).toBe('pre-commit')
      expect(f.getAbortCalls()).toBe(1)
      expect(f.read()).toBe(externalConcurrent)
    })

    it('manual handoff builds an explicit draft copy while leaving the original file completely intact', async () => {
      const f = createMockUmFile(sampleUm, 10000)
      const baseline = await openMap(f.handle)
      const handoff = createHandoffDraft(baseline, 'manual-handoff-title')

      expect(handoff.fileName).toBe('project-map-draft.um')
      expect(handoff.mimeType).toBe('application/json')
      expect(handoff.content).toBe(renderDraft(baseline, 'manual-handoff-title'))
      expect(handoff.baseDigest).toBe(baseline.digest)
      expect(handoff.digest).toBe(sha256Hex(handoff.content))
      expect(handoff.size).toBe(new Blob([handoff.content]).size)
      // Original handle must remain untouched
      expect(f.getWritableCalls()).toBe(0)
      expect(f.read()).toBe(sampleUm)
      expect(f.getMtime()).toBe(10000)
    })
  })

  describe('3. Plaintext 32 MiB backup boundary, oversized rejection, restore cancel & zero credential leakage', () => {
    it('explicitly declares plaintext format, 32 MiB cap, and exclusions for drafts, sessions, and auth', () => {
      expect(WORKSPACE_BACKUP_BOUNDARY.format).toBe('union.local-workspace.v1')
      expect(WORKSPACE_BACKUP_BOUNDARY.encoding).toBe('plaintext-json')
      expect(WORKSPACE_BACKUP_BOUNDARY.encrypted).toBe(false)
      expect(WORKSPACE_BACKUP_BOUNDARY.maxBytes).toBe(32 * 1024 * 1024)
      expect(WORKSPACE_BACKUP_BOUNDARY.maxBytes).toBe(backupLimit)
      expect(WORKSPACE_BACKUP_BOUNDARY.excluded).toContain('drafts')
      expect(WORKSPACE_BACKUP_BOUNDARY.excluded).toContain('active-sessions')
      expect(WORKSPACE_BACKUP_BOUNDARY.excluded).toContain('auth-and-credentials')
    })

    it('rejects oversized (> 32 MiB) backup on parse and export before emitting partial data', async () => {
      // 1) parseBackup rejection (> 32 MiB)
      const hugeText = 'x'.repeat(backupLimit + 64)
      expect(() => parseBackup(hugeText)).toThrow(/BACKUP_SIZE_EXCEEDED|32 MiB/)

      // 2) exportWorkspace rejection (> 32 MiB)
      const localStore = createMemoryWebStorage()
      Object.defineProperty(globalThis, 'localStorage', {
        value: localStore,
        configurable: true,
        writable: true,
      })

      const oversizedText = 'A'.repeat(backupLimit + 1024)
      vi.spyOn(db, 'transaction').mockImplementation(async () => ({
        documents: [],
        datasets: [],
        graphs: [],
        codeSlices: [],
        literature: [
          {
            id: 'lit-oversized',
            name: 'Huge Literature',
            source: { title: 'Huge' },
            text: oversizedText,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      }))

      const ws = createDefaultSessionState().workspaces[0]
      await expect(exportWorkspace(ws)).rejects.toThrow(/BACKUP_SIZE_EXCEEDED|32 MiB/)
    })

    it('cancelling restore leaves original directory, session, and localStorage byte-identical (0 writes)', async () => {
      const localStore = createMemoryWebStorage()
      Object.defineProperty(globalThis, 'localStorage', {
        value: localStore,
        configurable: true,
        writable: true,
      })

      const session = createDefaultSessionState(2000)
      localStore.setItem(WORKBENCH_SESSION_STORAGE_KEY, JSON.stringify(session))
      localStore.setItem('union:workbench:data:v1:ws-local-default:table', '{"sentinel":"original"}')
      const beforeSnapshot = localStore.snapshot()

      const controller = new AbortController()
      controller.abort()

      const copy = createSampleCopy('Cancelled Import')
      await expect(importWorkspace(copy, session, { signal: controller.signal })).rejects.toThrow(
        /BACKUP_RESTORE_CANCELLED/,
      )
      expect(localStore.snapshot()).toBe(beforeSnapshot)
    })

    it('exports zero credentials, drafts, or active session secrets from localStorage, sessionStorage, or env', async () => {
      const localStore = createMemoryWebStorage()
      const sessionStore = createMemoryWebStorage()
      Object.defineProperty(globalThis, 'localStorage', {
        value: localStore,
        configurable: true,
        writable: true,
      })
      Object.defineProperty(globalThis, 'sessionStorage', {
        value: sessionStore,
        configurable: true,
        writable: true,
      })

      const syntheticToken = 'SYNTHETIC_SECRET_TOKEN_9981_DO_NOT_EXPORT'
      const syntheticDraft = 'SYNTHETIC_UNCOMMITTED_DRAFT_9982'
      const syntheticSessionMarker = 'SYNTHETIC_ACTIVE_SESSION_9983'

      // Plant synthetic secrets, drafts, active sessions, and foreign workspace data
      localStore.setItem('gatewayToken', syntheticToken)
      localStore.setItem('union:workbench:draft:doc-1', JSON.stringify({ text: syntheticDraft }))
      localStore.setItem(
        WORKBENCH_SESSION_STORAGE_KEY,
        JSON.stringify({ ...createDefaultSessionState(), activeNavId: syntheticSessionMarker }),
      )
      localStore.setItem('union:workbench:data:v1:foreign-ws:table', JSON.stringify({ leak: 'foreign-9984' }))
      sessionStore.setItem('auth_bearer', syntheticToken)
      process.env.UNION_SYNTHETIC_BACKUP_SECRET = syntheticToken

      const copy = createSampleCopy('本地默认工作区')
      localStore.setItem(
        `union:workbench:data:v1:${encodeURIComponent(DEFAULT_WORKSPACE_ID)}:table`,
        JSON.stringify(copy.table),
      )
      localStore.setItem(
        `union:workbench:data:v1:${encodeURIComponent(DEFAULT_WORKSPACE_ID)}:type`,
        JSON.stringify(copy.type),
      )

      vi.spyOn(db, 'transaction').mockImplementation(async () => copy.records)

      try {
        const ws = createDefaultSessionState().workspaces[0]
        const blob = await exportWorkspace(ws)
        const text = await blob.text()

        expect(text).not.toContain(syntheticToken)
        expect(text).not.toContain(syntheticDraft)
        expect(text).not.toContain(syntheticSessionMarker)
        expect(text).not.toContain('foreign-9984')
        expect(text).toContain('Persisted literature passage for reopen verification.')

        // Round-trip parse validates plaintext JSON + SHA-256 digest
        const parsed = parseBackup(text)
        expect(parsed.format).toBe('union.local-workspace.v1')
        expect(parsed.records.literature[0].id).toBe('lit-reopen-1')
      } finally {
        delete process.env.UNION_SYNTHETIC_BACKUP_SECRET
      }
    })

    it.each([
      'token',
      'password',
      'credential',
      'secret',
      'apiKey',
      'authorization',
      'authHeader',
      'bearer',
      'cookie',
      'gatewayUrl',
      'connectionString',
      'privateKey',
      'grants',
    ])('rejects nested secret/auth key "%s" in parseBackup and importWorkspace even with valid digest', async key => {
      const poisoned = createSampleCopy('Poisoned')
      Object.assign(poisoned.records.literature[0], { [key]: 'synthetic-secret-value' })
      expect(() => parseBackup(encodeEnvelope(poisoned))).toThrow()
      await expect(importWorkspace(poisoned, createDefaultSessionState())).rejects.toThrow()
    })
  })

  describe('4. 18-module parity manifest validation', () => {
    it('aligns 1:1 with UNION_MODULES_CATALOG for all 18 modules with honest standalone & VS Code boundaries', () => {
      const alignment = verifyParityCatalogAlignment()
      expect(alignment.aligned).toBe(true)
      expect(alignment.missingInParity).toEqual([])
      expect(alignment.extraInParity).toEqual([])
      expect(WORKBENCH_MODULE_PARITY_MATRIX).toHaveLength(18)
      expect(UNION_MODULES_CATALOG).toHaveLength(18)

      for (const moduleId of EXPECTED_18_MODULES) {
        const entry = getModuleParityEntry(moduleId)
        expect(entry, `Missing parity entry for ${moduleId}`).toBeDefined()
        expect(entry!.supportedStandaloneOps.length).toBeGreaterThan(0)
        expect(entry!.vscodeDifferences.length).toBeGreaterThan(0)
        expect(entry!.unverifiedOrUnsupported.length).toBeGreaterThan(0)
        expect(entry!.backupScopeNote.trim().length).toBeGreaterThan(0)
      }

      const backedUp = WORKBENCH_MODULE_PARITY_MATRIX.filter(m => m.includedInLocalBackup).map(m => m.moduleId).sort()
      expect(backedUp).toEqual(['unidata', 'unidit', 'unimap', 'unipapers', 'unistorage'])
    })
  })
})
