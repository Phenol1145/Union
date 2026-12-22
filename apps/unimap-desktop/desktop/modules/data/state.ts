import { reactive, shallowReactive } from 'vue'
import type { Dataset, MindMapDocument, MindMapNode, TableCellType } from '@/types'
import { createMindMapDocument, createMindMapNode, parseUmDsl, parseUmFile, serializeUmDsl, serializeUmFile } from '@uni/unimap-engine'
import {
  CrossWindowRevisionCoordinator,
  OfflineDocumentMirror,
  type ConflictDraftRecord,
} from '@/services/offlineMigration'
import {
  createWorkbenchBusinessSession,
  type StorageLike,
  type WorkbenchBusinessSession,
} from '@/services/workbenchSession'
import { parseCellViewUri } from '@/services/tableViews'
import {
  bindNodeTableView,
  formatRevisionPointerUri,
  parseRevisionPointerUri,
  resolveRevisionPointer,
  syncMapReferencesWithDatasets,
} from './revisionPointers'
import {
  buildAbstractSlice,
  cancelWriteback,
  commitWriteback,
  compileUniqueArtifact,
  ensureDatasetTensorBinding,
  openUniqueArtifact,
  prepareWritebackPreview,
  searchStorageCells,
} from './uniquePipeline'
import { UniditSharedTypeSession } from './uniditFieldEditor'
import type {
  AbstractSliceSelection,
  DataWorkbenchDatasetAdapter,
  DataWorkbenchDocumentAdapter,
  ReopenedUniqueArtifact,
  ResolvedRevisionPointer,
  RevisionMode,
  StorageCellRecord,
  UniditFieldType,
  UniditTypedFieldRecord,
  UniqueArtifactPackage,
  UniqueArtifactTarget,
  UniqueLossCode,
  WritebackCancelResult,
  WritebackCommitResult,
  WritebackPreview,
} from './types'

export const DEFAULT_DATA_BATCH_DATASET_ID = 'ds-workbench-data-128'
export const DEFAULT_DATA_BATCH_DOC_ID = 'map-workbench-data-128'

export function createSeedDataBatchDataset(now = Date.now()): Dataset {
  const colName = 'col-name'
  const colCode = 'col-code'
  const colFormula = 'col-formula'
  const colMetric = 'col-metric'

  const ds: Dataset = {
    id: DEFAULT_DATA_BATCH_DATASET_ID,
    name: '实验张量与多态单元格 (Storage/Data)',
    columns: [
      { id: colName, name: '样本名称' },
      { id: colCode, name: '核心代码 (多行)' },
      { id: colFormula, name: '数学公式 (KaTeX)' },
      { id: colMetric, name: '指标数值' },
    ],
    rows: [
      {
        id: 'row-gauss',
        cells: {
          [colName]: '正态分布核函数',
          [colCode]: 'function gaussian(x: number, sigma = 1): number {\n  const z = x / sigma\n  return Math.exp(-0.5 * z * z)\n}',
          [colFormula]: '\\begin{pmatrix}1 & 0 \\\\ 0 & \\sigma^2\\end{pmatrix}',
          [colMetric]: '0.95',
        },
        cellTypes: {
          [colCode]: { kind: 'code', language: 'typescript' },
          [colFormula]: { kind: 'formula' },
        },
      },
      {
        id: 'row-entropy',
        cells: {
          [colName]: '香农信息熵',
          [colCode]: 'def entropy(probs):\n    return -sum(p * log2(p) for p in probs if p > 0)',
          [colFormula]: 'H(X) = -\\sum_{i=1}^{n} p_i \\log_2 p_i',
          [colMetric]: '42',
        },
        cellTypes: {
          [colCode]: { kind: 'code', language: 'python' },
          [colFormula]: { kind: 'formula' },
        },
      },
    ],
    createdAt: now,
    updatedAt: now,
  }
  return ensureDatasetTensorBinding(ds)
}

export function createSeedDataBatchMindMap(ds: Dataset, now = Date.now()): MindMapDocument {
  ensureDatasetTensorBinding(ds)
  const codeCell = ds.rows[0].cells[ds.columns[1].id]
  const formulaCell = ds.rows[0].cells[ds.columns[2].id]
  const liveUri = `unidataset://tables/${encodeURIComponent(ds.id)}#cell=${encodeURIComponent(ds.rows[0].id)}:${encodeURIComponent(ds.columns[1].id)}`
  const formulaUri = `unidataset://tables/${encodeURIComponent(ds.id)}#cell=${encodeURIComponent(ds.rows[0].id)}:${encodeURIComponent(ds.columns[2].id)}`

  const liveNode: MindMapNode = createMindMapNode({
    id: 'node-live-code',
    parentId: 'root-data-128',
    text: codeCell,
    data: {
      code: { language: 'typescript' },
      tableView: parseCellViewUri(liveUri),
      pointerRef: {
        pointerId: formatRevisionPointerUri({
          datasetId: ds.id,
          rowId: ds.rows[0].id,
          columnId: ds.columns[1].id,
          elementId: ds.tensorBinding?.elements.find(
            e => e.rowId === ds.rows[0].id && e.columnId === ds.columns[1].id,
          )?.elementId,
          mode: 'live',
        }),
        projection: 'code',
      },
    },
  })

  const frozenNode: MindMapNode = createMindMapNode({
    id: 'node-frozen-formula',
    parentId: 'root-data-128',
    text: formulaCell,
    data: {
      math: { display: true },
      tableView: parseCellViewUri(formulaUri),
      pointerRef: {
        pointerId: formatRevisionPointerUri({
          datasetId: ds.id,
          rowId: ds.rows[0].id,
          columnId: ds.columns[2].id,
          elementId: ds.tensorBinding?.elements.find(
            e => e.rowId === ds.rows[0].id && e.columnId === ds.columns[2].id,
          )?.elementId,
          mode: 'frozen',
          revision: ds.tensorBinding?.revision ?? 1,
        }),
        projection: 'card',
      },
    },
  })

  const doc = createMindMapDocument({
    id: DEFAULT_DATA_BATCH_DOC_ID,
    name: 'Storage → Abstract → Unique 工作台导图',
    root: createMindMapNode({
      id: 'root-data-128',
      text: 'Storage → Abstract → Unique 工作台导图',
      children: [liveNode, frozenNode],
    }),
    createdAt: now,
    updatedAt: now,
  })
  bindNodeTableView(liveNode, ds, liveNode.data!.tableView!, false)
  bindNodeTableView(frozenNode, ds, frozenNode.data!.tableView!, true)
  return doc
}

export interface DataBatchWorkbenchOptions {
  readonly session?: WorkbenchBusinessSession
  readonly connection?: WorkbenchBusinessSession
  readonly disconnect?: () => void
  readonly coordinator?: CrossWindowRevisionCoordinator
  readonly offlineMirror?: OfflineDocumentMirror
  readonly storage?: StorageLike | null
  readonly workspaceId?: string
  readonly userId?: string
  readonly gatewayUrl?: string
  readonly gatewayToken?: string
  readonly isDisabled?: (moduleId: string) => boolean
}

export function createDataBatchWorkbenchState(options: DataBatchWorkbenchOptions = {}) {
  const session =
    options.session ??
    createWorkbenchBusinessSession({
      storage: options.storage,
      workspaceId: options.workspaceId ?? 'ws-local-default',
      userId: options.userId ?? 'workbench-local-user',
      moduleId: 'data-batch',
    })

  const coordinator =
    options.coordinator ??
    new CrossWindowRevisionCoordinator({
      storage: options.storage,
      enableBroadcast: false,
    })

  const offlineMirror =
    options.offlineMirror ?? new OfflineDocumentMirror(options.storage)

  const storage = options.storage === undefined && typeof window !== 'undefined' ? window.localStorage : options.storage
  const workspace = session.getScope().workspaceId
  const key = (kind: string) => `union:workbench:data:v1:${encodeURIComponent(workspace)}:${kind}`
  function assertEnabled(moduleId: string) {
    if (options.isDisabled?.(moduleId)) throw new Error(`${moduleId} 已禁用`)
  }
  function record<T>(kind: string) {
    const name = key(kind)
    let baseline = storage?.getItem(name) ?? null
    return {
      read: () => baseline ? JSON.parse(baseline) as T : null,
      write(value: T) {
        if (!storage) return
        const next = JSON.stringify(value)
        if (storage.getItem(name) !== baseline) {
          storage.setItem(`${name}:draft:${Date.now()}`, next)
          throw new Error('修订冲突，原版本未覆盖。已保留草稿，请重新加载。')
        }
        storage.setItem(name, next)
        baseline = next
      },
    }
  }
  const table = record<{ dataset: Dataset; doc: MindMapDocument }>('table')
  const type = record<UniditTypedFieldRecord>('type')
  const restored = table.read()
  const seedDs = restored?.dataset ?? createSeedDataBatchDataset()
  const seedDoc = restored?.doc ?? createSeedDataBatchMindMap(seedDs)

  const datasets = shallowReactive(new Map<string, Dataset>([[seedDs.id, seedDs]]))
  const docs = shallowReactive(new Map<string, MindMapDocument>([[seedDoc.id, seedDoc]]))
  const frozenSnapshots = new Map<
    string,
    { readonly value: string; readonly cellType?: TableCellType; readonly revision: number }
  >()
  let artifactWorkspace: string | null = null

  const uniditSession = new UniditSharedTypeSession({
    initialRecord: type.read() ?? undefined,
    coordinator,
    scope: currentScope(),
  })

  uniditSession.loadIntoCoordinator(uniditSession.listSchemas()[0].id)

  function currentScope(): { instanceKey: string; workspaceId: string } {
    const scope = session.getScope()
    const status = session.getStatus()
    return {
      instanceKey: status === 'connected' || status === 'degraded' ? session.getInstanceKey() : 'local-offline',
      workspaceId: scope.workspaceId,
    }
  }

  function snapshotFrozenFromDatasets(ds: Dataset) {
    const rev = ds.tensorBinding?.revision ?? 1
    for (const row of ds.rows) {
      for (const col of ds.columns) {
        if (!Object.prototype.hasOwnProperty.call(row.cells, col.id)) continue
        const elId = ds.tensorBinding?.elements.find(
          e => e.rowId === row.id && e.columnId === col.id,
        )?.elementId
        const ptr = formatRevisionPointerUri({
          datasetId: ds.id,
          rowId: row.id,
          columnId: col.id,
          elementId: elId,
          mode: 'frozen',
          revision: rev,
        })
        frozenSnapshots.set(ptr, {
          value: row.cells[col.id] ?? '',
          cellType: row.cellTypes?.[col.id],
          revision: rev,
        })
      }
    }
  }

  snapshotFrozenFromDatasets(seedDs)

  const datasetAdapter: DataWorkbenchDatasetAdapter = {
    getDataset: (id: string) => datasets.get(id),
    listDatasets: () => Array.from(datasets.values()),
    saveDataset: (ds: Dataset) => {
      assertEnabled('unidata')
      ensureDatasetTensorBinding(ds)
      if (ds.id === seedDs.id) {
        const doc = JSON.parse(JSON.stringify(docs.get(seedDoc.id))) as MindMapDocument
        syncMapReferencesWithDatasets(doc, [ds])
        table.write({ dataset: ds, doc })
      }
      datasets.set(ds.id, ds)
      snapshotFrozenFromDatasets(ds)
      // Keep UniMap views synchronized with updated datasets
      for (const doc of docs.values()) {
        syncMapReferencesWithDatasets(doc, Array.from(datasets.values()))
        offlineMirror.cacheDocument(doc, currentScope().instanceKey, currentScope().workspaceId)
      }
    },
  }

  const documentAdapter: DataWorkbenchDocumentAdapter = {
    getDocument: (id: string) => docs.get(id),
    listDocuments: () => Array.from(docs.values()),
    saveDocument: (doc: MindMapDocument) => {
      assertEnabled('unimap')
      docs.set(doc.id, doc)
      offlineMirror.cacheDocument(doc, currentScope().instanceKey, currentScope().workspaceId)
    },
  }

  const state = reactive({
    activeDatasetId: seedDs.id,
    activeDocId: seedDoc.id,
    activeTypeId: uniditSession.listSchemas()[0]?.id ?? 'concept',
    searchQuery: '',
    searchResults: searchStorageCells([seedDs]),
    selectedCellKeys: [] as string[],
    selectionModes: {} as Record<string, RevisionMode>,
    lastSlice: null as AbstractSliceSelection | null,
    lastArtifact: null as UniqueArtifactPackage | null,
    reopenedArtifact: null as ReopenedUniqueArtifact | null,
    writebackPreview: null as WritebackPreview | null,
    lastWritebackCommit: null as WritebackCommitResult | null,
    lastWritebackCancel: null as WritebackCancelResult | null,
    lastPreservedDraft: null as ConflictDraftRecord | null,
    activeTypeRecord: uniditSession.getRecord(uniditSession.listSchemas()[0]?.id ?? 'concept') as UniditTypedFieldRecord,
    pointerInspectInput: '',
    pointerInspectResult: null as ResolvedRevisionPointer | null,
    lastError: null as string | null,
    lastNotice: null as string | null,
    sessionSnapshot: (options.connection ?? session).toViewSnapshot(),
  })

  function refreshSessionSnapshot() {
    state.sessionSnapshot = (options.connection ?? session).toViewSnapshot()
  }

  function refreshSearch() {
    state.searchResults = searchStorageCells(datasetAdapter.listDatasets(), {
      query: state.searchQuery,
    })
  }

  function getActiveDataset(): Dataset {
    return datasetAdapter.getDataset(state.activeDatasetId) ?? seedDs
  }

  function getActiveDocument(): MindMapDocument {
    return documentAdapter.getDocument(state.activeDocId) ?? seedDoc
  }

  function toggleCellSelection(cellKey: string, mode: RevisionMode = 'live') {
    const idx = state.selectedCellKeys.indexOf(cellKey)
    if (idx >= 0) {
      state.selectedCellKeys.splice(idx, 1)
    } else {
      state.selectedCellKeys.push(cellKey)
      state.selectionModes[cellKey] = mode
    }
  }

  function setCellSelectionMode(cellKey: string, mode: RevisionMode) {
    state.selectionModes[cellKey] = mode
  }

  function updateCellValue(
    datasetId: string,
    rowId: string,
    columnId: string,
    value: string,
    cellType?: TableCellType,
  ): Dataset {
    const current = datasetAdapter.getDataset(datasetId)
    if (!current) {
      throw new Error(`数据集不存在: ${datasetId}`)
    }
    const next = JSON.parse(JSON.stringify(current)) as Dataset
    ensureDatasetTensorBinding(next)
    const row = next.rows.find(r => r.id === rowId)
    if (!row) throw new Error(`行不存在: ${rowId}`)
    row.cells[columnId] = value
    if (cellType) {
      row.cellTypes = { ...(row.cellTypes ?? {}), [columnId]: { ...cellType } }
    }
    next.tensorBinding!.revision += 1
    next.updatedAt = Date.now()
    datasetAdapter.saveDataset(next)
    refreshSearch()
    return next
  }

  function reorderDatasetRowsAndColumns(datasetId: string, reverseRows = true, reverseCols = true): Dataset {
    const current = datasetAdapter.getDataset(datasetId)
    if (!current) throw new Error(`数据集不存在: ${datasetId}`)
    const next = JSON.parse(JSON.stringify(current)) as Dataset
    ensureDatasetTensorBinding(next)
    if (reverseRows) next.rows.reverse()
    if (reverseCols) next.columns.reverse()
    next.updatedAt = Date.now()
    datasetAdapter.saveDataset(next)
    refreshSearch()
    return next
  }

  function compileSelectedToUnique(options: {
    readonly target?: UniqueArtifactTarget
    readonly acceptedLosses?: readonly UniqueLossCode[]
    readonly includeSource?: boolean
    readonly authorize?: (cell: { readonly elementId: string }) => boolean
  } = {}): UniqueArtifactPackage {
    state.lastError = null
    state.lastNotice = null

    assertEnabled('unistorage')
    const byKey = new Map<string, StorageCellRecord>(state.searchResults.map(c => [c.cellKey, c]))
    const chosen = state.selectedCellKeys
      .map(key => byKey.get(key))
      .filter((c): c is StorageCellRecord => Boolean(c))

    const scope = session.getScope()
    const slice = buildAbstractSlice(
      chosen.map(cell => ({
        cell,
        mode: state.selectionModes[cell.cellKey] ?? 'live',
      })),
      {
        workspaceId: scope.workspaceId,
        datasetsById: new Map(datasetAdapter.listDatasets().map(d => [d.id, d])),
      },
    )
    state.lastSlice = slice

    const artifact = compileUniqueArtifact(slice, {
      target: options.target ?? 'um',
      workspaceId: scope.workspaceId,
      actorUserId: scope.userId,
      acceptedLosses: options.acceptedLosses,
      includeSource: options.includeSource,
      authorize: options.authorize,
    })

    state.lastArtifact = artifact
    artifactWorkspace = scope.workspaceId

    if (artifact.target === 'um') {
      const parsed = parseUmFile(artifact.content, `${artifact.artifactId}.um`)
      offlineMirror.cacheDocument(parsed.document, 'unique-offline-artifact', scope.workspaceId)
    }
    state.lastNotice = `已生成 ${artifact.target.toUpperCase()} 独立制品 (${artifact.artifactId})`
    return artifact
  }

  function disconnectGatewayAndClearLiveSources(): void {
    if (options.disconnect) options.disconnect()
    else session.disconnect('断开网关，离线重开 Unique 制品')
    refreshSessionSnapshot()
  }

  function reopenOfflineUnique(artifactOrContent?: {
    readonly target: UniqueArtifactTarget
    readonly content: string
  }): ReopenedUniqueArtifact {
    state.lastError = null
    const input =
      artifactOrContent ??
      (state.lastArtifact && artifactWorkspace === currentScope().workspaceId
        ? { target: state.lastArtifact.target, content: state.lastArtifact.content }
        : null)
    if (!input) {
      const cached = offlineMirror.listCachedDocuments('unique-offline-artifact', currentScope().workspaceId)[0]
      if (!cached) {
        throw new Error('暂无可离线重开的 Unique 制品')
      }
      const raw = serializeUmFile(cached.doc, { format: 'json', modified: 0 })
      const reopened = openUniqueArtifact({ target: 'um', content: raw })
      state.reopenedArtifact = reopened
      return reopened
    }
    const reopened = openUniqueArtifact(input)
    state.reopenedArtifact = reopened
    return reopened
  }

  function inspectPointer(rawPointer: string): ResolvedRevisionPointer {
    state.pointerInspectInput = rawPointer
    const resolved = resolveRevisionPointer(rawPointer, {
      datasetsById: new Map(datasetAdapter.listDatasets().map(d => [d.id, d])),
      docsById: new Map(documentAdapter.listDocuments().map(d => [d.id, d])),
      frozenSnapshots,
    })
    state.pointerInspectResult = resolved
    return resolved
  }

  function startWritebackPreview(options: {
    readonly nodeId: string
    readonly editedText: string
    readonly datasetId?: string
    readonly rowId: string
    readonly columnId: string
  }): WritebackPreview {
    if (!state.lastArtifact) {
      throw new Error('请先生成 Unique 制品后再创建写回预览')
    }
    const ds = datasetAdapter.getDataset(options.datasetId ?? state.activeDatasetId)
    if (!ds) {
      throw new Error('目标数据集不存在')
    }
    const idx = Number(options.nodeId.replace(/^c/, ''))
    const receipt = state.lastArtifact.receipts[idx] ?? state.lastArtifact.receipts[0]
    if (!receipt) {
      throw new Error('未找到对应的单元格来源回执')
    }
    const preview = prepareWritebackPreview({
      artifact: state.lastArtifact,
      nodeId: options.nodeId,
      editedText: options.editedText,
      receipt,
      targetDataset: ds,
      rowId: options.rowId,
      columnId: options.columnId,
    })
    state.writebackPreview = preview
    state.lastWritebackCommit = null
    state.lastWritebackCancel = null
    return preview
  }

  function cancelCurrentWriteback(reason?: string): WritebackCancelResult {
    if (!state.writebackPreview) {
      throw new Error('当前没有待确认的写回预览')
    }
    const res = cancelWriteback(state.writebackPreview, {
      targetAdapter: datasetAdapter,
      coordinator,
      scope: currentScope(),
      reason,
    })
    state.lastWritebackCancel = res
    state.lastPreservedDraft = res.preservedDraft
    state.writebackPreview = null
    state.lastNotice = '已取消写回：原数据保持不变，编辑草稿已保留'
    return res
  }

  async function confirmCurrentWriteback(overwriteRevision?: number): Promise<WritebackCommitResult> {
    const preview = state.writebackPreview
    if (!preview) {
      throw new Error('当前没有待确认的写回预览')
    }
    try {
      const res = await commitWriteback(preview, {
        targetAdapter: datasetAdapter,
        coordinator,
        scope: currentScope(),
        overwriteRevision,
      })
      state.lastWritebackCommit = res
      state.lastPreservedDraft = null
      state.writebackPreview = null
      state.lastError = null
      state.lastNotice = `已确认写回至 @rev:${res.newRevision}`
      refreshSearch()
      return res
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      state.lastError = msg
      const draft = coordinator.getPreservedDraft(
        `dataset:${preview.targetDatasetId}`,
        currentScope(),
      )
      if (draft) state.lastPreservedDraft = draft
      throw err
    }
  }

  function editUniditField(
    role: string,
    fieldType: UniditFieldType,
    rawInput: string,
  ): UniditTypedFieldRecord {
    assertEnabled('unidit')
    const updated = uniditSession.updateField(state.activeTypeId, role, fieldType, rawInput)
    state.activeTypeRecord = updated
    return updated
  }

  async function saveUniditRecord(expectedRevision?: number, overwriteRevision?: number): Promise<UniditTypedFieldRecord> {
    assertEnabled('unidit')
    const saved = await uniditSession.saveRecord(state.activeTypeRecord, {
      remoteWrite: async record => type.write(record),
      expectedRevision: expectedRevision ?? state.activeTypeRecord.revision,
      overwriteRevision,
    })
    state.activeTypeRecord = saved
    return saved
  }

  function serializeActiveMapDsl(): string {
    return serializeUmDsl(getActiveDocument())
  }

  function reopenMapFromDsl(dsl: string): MindMapDocument {
    const parsed = parseUmDsl(dsl, 'reopened.um')
    const doc = parsed.document as MindMapDocument
    documentAdapter.saveDocument(doc)
    state.activeDocId = doc.id
    return doc
  }

  return {
    isDisabled: (id: string) => options.isDisabled?.(id) ?? false,
    state,
    session,
    coordinator,
    offlineMirror,
    datasetAdapter,
    documentAdapter,
    uniditSession,
    refreshSessionSnapshot,
    refreshSearch,
    getActiveDataset,
    getActiveDocument,
    toggleCellSelection,
    setCellSelectionMode,
    updateCellValue,
    reorderDatasetRowsAndColumns,
    compileSelectedToUnique,
    disconnectGatewayAndClearLiveSources,
    reopenOfflineUnique,
    inspectPointer,
    startWritebackPreview,
    cancelCurrentWriteback,
    confirmCurrentWriteback,
    editUniditField,
    saveUniditRecord,
    serializeActiveMapDsl,
    reopenMapFromDsl,
    parseRevisionPointerUri,
    formatRevisionPointerUri,
  }
}

export type DataBatchWorkbenchController = ReturnType<typeof createDataBatchWorkbenchState>
