import type { Dataset, MindMapDocument, MindMapNode, TableCellType } from '@/types'
import {
  createMindMapDocument,
  createMindMapNode,
  isMindMapDocument,
  parseUmFile,
  serializeUmFile,
} from '@uni/unimap-engine'
import {
  basic,
  parseBasic,
  readSelectionMedium,
  type BasicType,
} from '@uni/unidataset/medium'
import { makeTableCellPointerUri } from '@uni/unidataset/pointer'
import {
  CrossWindowRevisionCoordinator,
  RevisionConflictError,
  type ConflictDraftRecord,
  type RevisionCoordinatorScope,
} from '@/services/offlineMigration'
import {
  canonicalContentDigest,
  sha256Hex,
} from '@/services/workbenchSession'
import { formatRevisionPointerUri } from './revisionPointers'
import type {
  AbstractSliceCell,
  AbstractSliceSelection,
  DataWorkbenchDatasetAdapter,
  ReopenedUniqueArtifact,
  ReopenedUniqueNode,
  RevisionMode,
  StorageCellRecord,
  UniqueArtifactLoss,
  UniqueArtifactPackage,
  UniqueArtifactReceipt,
  UniqueArtifactTarget,
  UniqueLossCode,
  WritebackCancelResult,
  WritebackCommitResult,
  WritebackPreview,
} from './types'

export type UniquePipelineErrorCode =
  | 'EXPORT_DENIED'
  | 'INVALID_SELECTION'
  | 'STALE_CELL'
  | 'UNRESOLVED'
  | 'LOSS_NOT_CONFIRMED'
  | 'READBACK_FAILED'
  | 'UNSUPPORTED_TARGET'
  | 'REVISION_CONFLICT'
  | 'INVALID_VALUE'
  | 'NOT_FOUND'

export class UniquePipelineError extends Error {
  readonly code: UniquePipelineErrorCode
  readonly losses?: readonly UniqueArtifactLoss[]
  readonly preservedDraft?: ConflictDraftRecord

  constructor(
    code: UniquePipelineErrorCode,
    message: string,
    extra: {
      readonly losses?: readonly UniqueArtifactLoss[]
      readonly preservedDraft?: ConflictDraftRecord
    } = {},
  ) {
    super(message)
    this.name = 'UniquePipelineError'
    this.code = code
    if (extra.losses) this.losses = extra.losses
    if (extra.preservedDraft) this.preservedDraft = extra.preservedDraft
  }
}

export class WritebackConflictError extends UniquePipelineError {
  readonly baseRevision: number
  readonly currentRevision: number

  constructor(
    message: string,
    details: {
      readonly baseRevision: number
      readonly currentRevision: number
      readonly preservedDraft: ConflictDraftRecord
    },
  ) {
    super('REVISION_CONFLICT', message, { preservedDraft: details.preservedDraft })
    this.name = 'WritebackConflictError'
    this.baseRevision = details.baseRevision
    this.currentRevision = details.currentRevision
  }
}

const UNIQUE_TITLE = '单元格摘录'

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function unescapeHtml(raw: string): string {
  return raw
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&')
}

export function inferCellValueType(rawText: string, cellType?: TableCellType): BasicType {
  if (cellType?.kind === 'code' || cellType?.kind === 'formula') return 'text'
  if (rawText === 'null') return 'null'
  if (rawText === 'true' || rawText === 'false') return 'boolean'
  if (/^\d{4}-\d\d-\d\d$/.test(rawText)) {
    try {
      parseBasic('date', rawText)
      return 'date'
    } catch {
      return 'text'
    }
  }
  if (/^-?(?:0|[1-9]\d*)$/.test(rawText)) {
    const n = Number(rawText)
    if (Number.isSafeInteger(n)) return 'integer'
  }
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(rawText)) {
    const n = Number(rawText)
    if (Number.isFinite(n)) return 'number'
  }
  return 'text'
}

export function ensureDatasetTensorBinding(dataset: Dataset): Dataset {
  const existing = dataset.tensorBinding
  const revision = existing?.revision && existing.revision > 0 ? existing.revision : 1
  const byPair = new Map<string, string>()
  for (const el of existing?.elements ?? []) {
    byPair.set(JSON.stringify([el.rowId, el.columnId]), el.elementId)
  }
  const elements: { rowId: string; columnId: string; elementId: string }[] = []
  for (const row of dataset.rows) {
    for (const col of dataset.columns) {
      const key = JSON.stringify([row.id, col.id])
      const elementId = byPair.get(key) ?? `el_${dataset.id}_${row.id}_${col.id}`
      elements.push({ rowId: row.id, columnId: col.id, elementId })
    }
  }
  dataset.tensorBinding = { revision, elements }
  return dataset
}

export function resolveCellElementId(dataset: Dataset, rowId: string, columnId: string): string {
  const hit = dataset.tensorBinding?.elements.find(
    el => el.rowId === rowId && el.columnId === columnId,
  )
  return hit?.elementId ?? `el_${dataset.id}_${rowId}_${columnId}`
}

export function searchStorageCells(
  datasets: readonly Dataset[],
  options: {
    readonly query?: string
    readonly datasetId?: string
    readonly columnId?: string
    readonly includeCode?: boolean
    readonly includeFormula?: boolean
    readonly includeScalar?: boolean
  } = {},
): readonly StorageCellRecord[] {
  const q = (options.query ?? '').trim().toLowerCase()
  const includeCode = options.includeCode !== false
  const includeFormula = options.includeFormula !== false
  const includeScalar = options.includeScalar !== false
  const results: StorageCellRecord[] = []

  for (const ds of datasets) {
    if (options.datasetId && ds.id !== options.datasetId) continue
    const revision = ds.tensorBinding?.revision ?? 1
    const colMap = new Map(ds.columns.map(c => [c.id, c]))

    for (const row of ds.rows) {
      for (const col of ds.columns) {
        if (options.columnId && col.id !== options.columnId) continue
        if (!Object.prototype.hasOwnProperty.call(row.cells, col.id)) continue

        const rawText = String(row.cells[col.id] ?? '')
        const cellType = row.cellTypes?.[col.id]
        if (cellType?.kind === 'code' && !includeCode) continue
        if (cellType?.kind === 'formula' && !includeFormula) continue
        if (!cellType && !includeScalar) continue

        if (q) {
          const haystack = [
            ds.name,
            col.name,
            row.id,
            col.id,
            rawText,
            cellType?.kind === 'code' ? cellType.language : cellType?.kind ?? '',
          ]
            .join('\n')
            .toLowerCase()
          if (!haystack.includes(q)) continue
        }

        const valueType = inferCellValueType(rawText, cellType)
        const basicValue = valueType === 'text' ? basic('text', rawText) : parseBasic(valueType, rawText)
        const elementId = resolveCellElementId(ds, row.id, col.id)
        const pointerUri = makeTableCellPointerUri(ds.id, `${row.id}:${col.id}`)

        results.push(
          Object.freeze({
            cellKey: JSON.stringify([ds.id, row.id, col.id]),
            tensorId: ds.id,
            datasetId: ds.id,
            datasetName: colMap.get(col.id) ? ds.name : ds.name,
            rowId: row.id,
            columnId: col.id,
            columnName: col.name,
            elementId,
            revision,
            rawText,
            valueType,
            basicValue,
            ...(cellType ? { cellType: { ...cellType } } : {}),
            pointerUri,
            livePointer: formatRevisionPointerUri({
              datasetId: ds.id,
              rowId: row.id,
              columnId: col.id,
              elementId,
              mode: 'live',
            }),
            frozenPointer: formatRevisionPointerUri({
              datasetId: ds.id,
              rowId: row.id,
              columnId: col.id,
              elementId,
              mode: 'frozen',
              revision,
            }),
          }),
        )
      }
    }
  }

  return Object.freeze(results)
}

export function buildAbstractSlice(
  selections: readonly {
    readonly cell: StorageCellRecord
    readonly mode: RevisionMode
    readonly pinnedRevision?: number
  }[],
  options: {
    readonly workspaceId: string
    readonly datasetsById?: ReadonlyMap<string, Dataset>
  },
): AbstractSliceSelection {
  if (!options.workspaceId || !options.workspaceId.trim()) {
    throw new UniquePipelineError('EXPORT_DENIED', '缺少合法的工作区标识')
  }
  if (!Array.isArray(selections) || selections.length === 0) {
    throw new UniquePipelineError('INVALID_SELECTION', '请至少选择一个单元格后再进入 Abstract 切片阶段')
  }

  const liveTensorHeads = new Map<string, number>()
  const sliceCells: AbstractSliceCell[] = []

  for (let i = 0; i < selections.length; i++) {
    const item = selections[i]
    const { cell, mode } = item
    const ds = options.datasetsById?.get(cell.datasetId)
    const currentRevision = ds?.tensorBinding?.revision ?? cell.revision

    if (mode === 'live') {
      const priorHead = liveTensorHeads.get(cell.tensorId)
      if (priorHead !== undefined && priorHead !== currentRevision) {
        throw new UniquePipelineError('STALE_CELL', '同一张量在一次实时切片中不能混用不同修订号')
      }
      liveTensorHeads.set(cell.tensorId, currentRevision)
    } else if (item.pinnedRevision !== undefined && item.pinnedRevision !== cell.revision) {
      throw new UniquePipelineError(
        'STALE_CELL',
        `固定修订 @rev:${item.pinnedRevision} 与单元格快照修订 @rev:${cell.revision} 不一致`,
      )
    }

    // Validate value & pointer through @uni/unidataset/medium
    const revision = mode === 'frozen' ? (item.pinnedRevision ?? cell.revision) : currentRevision
    readSelectionMedium({
      version: 1,
      value: cell.basicValue,
      source: { uri: cell.pointerUri, version: `rev:${revision}` },
    })

    const revisionPointer = formatRevisionPointerUri({
      datasetId: cell.datasetId,
      rowId: cell.rowId,
      columnId: cell.columnId,
      elementId: cell.elementId,
      mode,
      revision,
    })

    sliceCells.push(
      Object.freeze({
        order: i,
        tensorId: cell.tensorId,
        datasetId: cell.datasetId,
        elementId: cell.elementId,
        requestedMode: mode,
        revision,
        rawText: cell.rawText,
        valueType: cell.valueType,
        ...(cell.cellType ? { cellType: { ...cell.cellType } } : {}),
        pointerUri: cell.pointerUri,
        revisionPointer,
      }),
    )
  }

  const sliceId = `abs_${sha256Hex(JSON.stringify(sliceCells)).slice(0, 12)}`
  return Object.freeze({
    sliceId,
    workspaceId: options.workspaceId,
    createdAt: Date.now(),
    cells: Object.freeze(sliceCells),
  })
}

export function compileUniqueArtifact(
  slice: AbstractSliceSelection,
  options: {
    readonly target: UniqueArtifactTarget
    readonly workspaceId: string
    readonly actorUserId: string
    readonly acceptedLosses?: readonly UniqueLossCode[]
    readonly includeSource?: boolean
    readonly authorize?: (cell: AbstractSliceCell) => boolean
  },
): UniqueArtifactPackage {
  if (!options.actorUserId.trim() || !options.workspaceId.trim() || options.workspaceId !== slice.workspaceId) {
    throw new UniquePipelineError('EXPORT_DENIED', '工作区或用户身份校验失败，禁止导出 Unique 制品')
  }
  if (!['um', 'html', 'svg'].includes(options.target)) {
    throw new UniquePipelineError('UNSUPPORTED_TARGET', `不支持的 Unique 制品格式: ${options.target}`)
  }
  if (!slice.cells.length) {
    throw new UniquePipelineError('INVALID_SELECTION', 'Abstract 切片为空，无法生成 Unique 制品')
  }

  for (const cell of slice.cells) {
    if (options.authorize && options.authorize(cell) !== true) {
      throw new UniquePipelineError('EXPORT_DENIED', `单元格 ${cell.elementId} 未获导出授权`)
    }
  }

  const confirmed = new Set(options.acceptedLosses ?? [])
  const losses: UniqueArtifactLoss[] = []
  if (options.target !== 'um') {
    slice.cells.forEach((cell, i) => {
      if (cell.cellType?.kind === 'formula') {
        losses.push({
          key: `c${i}`,
          code: 'formula.source',
          reason: '当前静态组件不能排版 KaTeX 公式',
          replacement: '保留 LaTeX 原文',
          confirmed: confirmed.has('formula.source'),
        })
      }
      if (cell.cellType?.kind === 'code' && options.target === 'svg') {
        losses.push({
          key: `c${i}`,
          code: 'code.layout',
          reason: 'SVG 按行绘制静态代码文本',
          replacement: '保留逐行代码源码',
          confirmed: confirmed.has('code.layout'),
        })
      }
    })
  }

  if (losses.some(l => !l.confirmed)) {
    throw new UniquePipelineError(
      'LOSS_NOT_CONFIRMED',
      '存在未确认的静态渲染降级项（如 formula.source），请先确认降级后再生成',
      { losses },
    )
  }

  const includeSource = options.target === 'um' && options.includeSource === true
  let content = ''
  let artifactId = ''

  if (options.target === 'um') {
    const children: MindMapNode[] = slice.cells.map((cell, i) => {
      const data: MindMapNode['data'] =
        cell.cellType?.kind === 'code'
          ? { code: { language: cell.cellType.language } }
          : cell.cellType?.kind === 'formula'
            ? { math: { display: true } }
            : { valueType: cell.valueType }

      if (includeSource) {
        const sourceDigest = sha256Hex(JSON.stringify([slice.workspaceId, cell.tensorId, cell.elementId]))
        data.note = `来源 ${sourceDigest} · r${cell.revision}`
      }
      return createMindMapNode({
        id: `c${i}`,
        parentId: 'root',
        text: cell.rawText,
        data,
      })
    })

    const root = createMindMapNode({ id: 'root', text: UNIQUE_TITLE, children })
    // Exact same deterministic document ID formula as @uni/unidataengine/product compileUnique
    artifactId = `unique-${sha256Hex(JSON.stringify(root))}`
    const doc = createMindMapDocument({
      id: artifactId,
      name: UNIQUE_TITLE,
      root,
      createdAt: 0,
      updatedAt: 0,
    })
    content = serializeUmFile(doc, { format: 'json', modified: 0 })
    const readback = openUniqueArtifact({ target: 'um', content })
    if (
      readback.nodes.length !== children.length ||
      children.some((n, idx) => n.text !== readback.nodes[idx]?.text)
    ) {
      throw new UniquePipelineError('READBACK_FAILED', 'Unique .um 制品读回校验失败')
    }
  } else if (options.target === 'html') {
    const bodyItems = slice.cells
      .map((cell, idx) => {
        if (cell.cellType?.kind === 'code') {
          return `<article data-cell-key="c${idx}" data-kind="code" data-lang="${escapeHtml(cell.cellType.language)}"><pre><code>${escapeHtml(cell.rawText)}</code></pre></article>`
        }
        const kind = cell.cellType?.kind === 'formula' ? 'formula' : cell.valueType
        return `<article data-cell-key="c${idx}" data-kind="${escapeHtml(kind)}"><p>${escapeHtml(cell.rawText)}</p></article>`
      })
      .join('\n')
    content = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${UNIQUE_TITLE}</title></head><body><main>${bodyItems}</main></body></html>`
    artifactId = `unique-html-${sha256Hex(content).slice(0, 16)}`
  } else {
    const lineEls = slice.cells
      .map((cell, idx) => {
        const y = 32 + idx * 24
        return `<text x="16" y="${y}" data-cell-key="c${idx}" data-kind="${escapeHtml(cell.cellType?.kind ?? cell.valueType)}">${escapeHtml(cell.rawText)}</text>`
      })
      .join('')
    content = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 ${48 + slice.cells.length * 24}">${lineEls}</svg>`
    artifactId = `unique-svg-${sha256Hex(content).slice(0, 16)}`
  }

  const receipts: UniqueArtifactReceipt[] = slice.cells.map(cell => ({
    tensorId: cell.tensorId,
    elementId: cell.elementId,
    revision: cell.revision,
    mode: cell.requestedMode,
    pointerUri: cell.pointerUri,
  }))

  return Object.freeze({
    artifactId,
    target: options.target,
    content,
    digest: sha256Hex(content),
    losses: Object.freeze(losses),
    receipts: Object.freeze(receipts),
    includeSource,
    createdAt: Date.now(),
  })
}

export function openUniqueArtifact(input: {
  readonly target: UniqueArtifactTarget
  readonly content: string
}): ReopenedUniqueArtifact {
  if (!input.content || typeof input.content !== 'string') {
    throw new UniquePipelineError('READBACK_FAILED', '制品内容为空，无法离线重开')
  }

  if (input.target === 'um') {
    let parsedDoc: MindMapDocument
    try {
      const parsed = parseUmFile(input.content, 'artifact.um')
      if (!isMindMapDocument(parsed.document)) {
        throw new Error('not mindmap')
      }
      parsedDoc = parsed.document
    } catch {
      throw new UniquePipelineError('READBACK_FAILED', '无法解析 Unique .um 制品字节流')
    }

    const expectedId = `unique-${sha256Hex(JSON.stringify(parsedDoc.root))}`
    if (parsedDoc.id !== expectedId) {
      throw new UniquePipelineError(
        'READBACK_FAILED',
        `Unique .um 完整性校验失败：期望 ${expectedId}，实际 ${parsedDoc.id}`,
      )
    }

    const nodes: ReopenedUniqueNode[] = parsedDoc.root.children.map(child => {
      const kind: ReopenedUniqueNode['kind'] = child.data?.code
        ? 'code'
        : child.data?.math
          ? 'formula'
          : (child.data?.valueType ?? 'text')
      return Object.freeze({
        id: child.id,
        kind,
        text: child.text,
        ...(child.data?.code ? { language: child.data.code.language } : {}),
        ...(child.data?.valueType ? { valueType: child.data.valueType } : {}),
        ...(child.data?.note ? { note: child.data.note } : {}),
      })
    })

    return Object.freeze({
      target: 'um',
      artifactId: parsedDoc.id,
      digest: sha256Hex(input.content),
      offlineVerified: true,
      title: parsedDoc.name || UNIQUE_TITLE,
      nodes: Object.freeze(nodes),
    })
  }

  if (input.target === 'html') {
    const matches = Array.from(
      input.content.matchAll(/<article data-cell-key="([^"]+)" data-kind="([^"]+)"[^>]*>(?:<pre><code>([\s\S]*?)<\/code><\/pre>|<p>([\s\S]*?)<\/p>)<\/article>/g),
    )
    if (matches.length === 0) {
      throw new UniquePipelineError('READBACK_FAILED', 'HTML 制品未包含有效单元格内容')
    }
    const nodes: ReopenedUniqueNode[] = matches.map(m => ({
      id: m[1],
      kind: (m[2] as ReopenedUniqueNode['kind']) || 'text',
      text: unescapeHtml(m[3] ?? m[4] ?? ''),
    }))
    return Object.freeze({
      target: 'html',
      artifactId: `unique-html-${sha256Hex(input.content).slice(0, 16)}`,
      digest: sha256Hex(input.content),
      offlineVerified: true,
      title: UNIQUE_TITLE,
      nodes: Object.freeze(nodes),
    })
  }

  if (input.target === 'svg') {
    const matches = Array.from(
      input.content.matchAll(/<text [^>]*data-cell-key="([^"]+)" data-kind="([^"]+)"[^>]*>([\s\S]*?)<\/text>/g),
    )
    if (matches.length === 0) {
      throw new UniquePipelineError('READBACK_FAILED', 'SVG 制品未包含有效单元格内容')
    }
    const nodes: ReopenedUniqueNode[] = matches.map(m => ({
      id: m[1],
      kind: (m[2] as ReopenedUniqueNode['kind']) || 'text',
      text: unescapeHtml(m[3] ?? ''),
    }))
    return Object.freeze({
      target: 'svg',
      artifactId: `unique-svg-${sha256Hex(input.content).slice(0, 16)}`,
      digest: sha256Hex(input.content),
      offlineVerified: true,
      title: UNIQUE_TITLE,
      nodes: Object.freeze(nodes),
    })
  }

  throw new UniquePipelineError('UNSUPPORTED_TARGET', `不支持的制品格式: ${input.target}`)
}

function datasetAsCoordinatorDoc(ds: Dataset): MindMapDocument {
  return {
    id: `dataset:${ds.id}`,
    name: ds.name,
    type: 'mindmap',
    root: {
      id: `root-${ds.id}`,
      text: ds.name,
      isExpanded: true,
      children: ds.rows.map(r => ({
        id: r.id,
        text: JSON.stringify(r.cells),
        isExpanded: true,
        children: [],
      })),
    },
    layout: 'mind',
    theme: 'light',
    createdAt: ds.createdAt,
    updatedAt: ds.updatedAt,
    version: String(ds.tensorBinding?.revision ?? 1),
  }
}

export function prepareWritebackPreview(options: {
  readonly artifact: UniqueArtifactPackage
  readonly nodeId: string
  readonly editedText: string
  readonly receipt: UniqueArtifactReceipt
  readonly targetDataset: Dataset
  readonly rowId: string
  readonly columnId: string
}): WritebackPreview {
  const reopened = openUniqueArtifact({
    target: options.artifact.target,
    content: options.artifact.content,
  })
  const node = reopened.nodes.find(n => n.id === options.nodeId)
  if (!node) {
    throw new UniquePipelineError('NOT_FOUND', `制品中不存在节点: ${options.nodeId}`)
  }

  const valueType: BasicType = node.valueType ?? 'text'
  try {
    if (valueType !== 'text') {
      parseBasic(valueType, options.editedText)
    } else if (!options.editedText.length && node.kind !== 'text') {
      throw new Error('empty')
    }
  } catch {
    throw new UniquePipelineError(
      'INVALID_VALUE',
      `写回值 "${options.editedText}" 不符合基本类型 ${valueType}`,
    )
  }

  const row = options.targetDataset.rows.find(r => r.id === options.rowId)
  if (!row || !options.targetDataset.columns.some(c => c.id === options.columnId)) {
    throw new UniquePipelineError('NOT_FOUND', '目标数据集行列已被删除，无法创建写回预览')
  }

  const baseRevision = options.targetDataset.tensorBinding?.revision ?? options.receipt.revision
  const cellType = row.cellTypes?.[options.columnId]

  return Object.freeze({
    operationId: `wb_${Date.now().toString(36)}_${sha256Hex(options.nodeId + options.editedText).slice(0, 8)}`,
    artifactId: options.artifact.artifactId,
    artifactDigest: options.artifact.digest,
    nodeId: options.nodeId,
    targetDatasetId: options.targetDataset.id,
    targetRowId: options.rowId,
    targetColumnId: options.columnId,
    targetElementId: options.receipt.elementId,
    baseRevision,
    proposedValue: options.editedText,
    valueType,
    ...(cellType ? { cellType: { ...cellType } } : {}),
    createdAt: Date.now(),
  })
}

export function cancelWriteback(
  preview: WritebackPreview,
  options: {
    readonly targetAdapter: DataWorkbenchDatasetAdapter
    readonly coordinator: CrossWindowRevisionCoordinator
    readonly scope?: RevisionCoordinatorScope
    readonly reason?: string
  },
): WritebackCancelResult {
  const ds = options.targetAdapter.getDataset(preview.targetDatasetId)
  const currentRev = ds?.tensorBinding?.revision ?? preview.baseRevision
  const draftDoc = datasetAsCoordinatorDoc(
    ds ?? {
      id: preview.targetDatasetId,
      name: preview.targetDatasetId,
      columns: [{ id: preview.targetColumnId, name: preview.targetColumnId }],
      rows: [{ id: preview.targetRowId, cells: { [preview.targetColumnId]: preview.proposedValue } }],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      tensorBinding: {
        revision: preview.baseRevision,
        elements: [{ rowId: preview.targetRowId, columnId: preview.targetColumnId, elementId: preview.targetElementId }],
      },
    },
  )
  draftDoc.root.children.unshift({
    id: `draft-cell-${preview.targetRowId}-${preview.targetColumnId}`,
    text: preview.proposedValue,
    isExpanded: true,
    children: [],
  })

  const preservedDraft = options.coordinator.preserveDraft(draftDoc, {
    baseRevision: preview.baseRevision,
    currentRevision: currentRev,
    status: 'unsaved',
    reason: options.reason ?? '用户取消写回预览，目标数据保持不变且已保留草稿',
    scope: options.scope,
  })

  return Object.freeze({
    cancelled: true,
    operationId: preview.operationId,
    targetUnchanged: true,
    preservedDraft,
  })
}

export async function commitWriteback(
  preview: WritebackPreview,
  options: {
    readonly targetAdapter: DataWorkbenchDatasetAdapter
    readonly coordinator: CrossWindowRevisionCoordinator
    readonly scope?: RevisionCoordinatorScope
    readonly overwriteRevision?: number
  },
): Promise<WritebackCommitResult> {
  const currentDs = options.targetAdapter.getDataset(preview.targetDatasetId)
  if (!currentDs) {
    throw new UniquePipelineError('NOT_FOUND', `目标数据集不存在: ${preview.targetDatasetId}`)
  }

  const currentRevision = currentDs.tensorBinding?.revision ?? 1
  const currentEl = resolveCellElementId(currentDs, preview.targetRowId, preview.targetColumnId)
  if (currentEl !== preview.targetElementId) {
    const draftDoc = datasetAsCoordinatorDoc(currentDs)
    draftDoc.root.children.unshift({
      id: `conflict-cell-${preview.targetRowId}-${preview.targetColumnId}`,
      text: preview.proposedValue,
      isExpanded: true,
      children: [],
    })
    const preserved = options.coordinator.preserveDraft(draftDoc, {
      baseRevision: preview.baseRevision,
      currentRevision,
      status: 'conflict',
      reason: '目标单元格元素标识已变更，已中止写回并保留草稿',
      scope: options.scope,
    })
    throw new WritebackConflictError('目标单元格已被替换，拒绝静默写回', {
      baseRevision: preview.baseRevision,
      currentRevision,
      preservedDraft: preserved,
    })
  }

  const expectedRev = options.overwriteRevision ?? preview.baseRevision
  if (currentRevision !== expectedRev) {
    const draftDoc = datasetAsCoordinatorDoc(currentDs)
    draftDoc.root.children.unshift({
      id: `conflict-cell-${preview.targetRowId}-${preview.targetColumnId}`,
      text: preview.proposedValue,
      isExpanded: true,
      children: [],
    })
    const preserved = options.coordinator.preserveDraft(draftDoc, {
      baseRevision: expectedRev,
      currentRevision,
      status: 'conflict',
      reason: `写回版本冲突（预览基于 @rev:${expectedRev}，目标已更新至 @rev:${currentRevision}），原数据未覆写且已保留草稿`,
      scope: options.scope,
    })
    throw new WritebackConflictError(
      `写回冲突：目标已更新至 @rev:${currentRevision}（预期 @rev:${expectedRev}），原数据保持不变，草稿已保留`,
      {
        baseRevision: expectedRev,
        currentRevision,
        preservedDraft: preserved,
      },
    )
  }

  const nextDataset = JSON.parse(JSON.stringify(currentDs)) as Dataset
  ensureDatasetTensorBinding(nextDataset)
  const targetRow = nextDataset.rows.find(r => r.id === preview.targetRowId)
  if (!targetRow) {
    throw new UniquePipelineError('NOT_FOUND', `目标行不存在: ${preview.targetRowId}`)
  }
  targetRow.cells[preview.targetColumnId] = preview.proposedValue
  nextDataset.updatedAt = Date.now()
  nextDataset.tensorBinding!.revision = currentRevision + 1

  const coordDoc = datasetAsCoordinatorDoc(nextDataset)
  try {
    await options.coordinator.saveWithConflictCheck(
      coordDoc,
      async () => {
        await options.targetAdapter.saveDataset(nextDataset)
      },
      {
        overwriteRevision: options.overwriteRevision !== undefined
          ? options.coordinator.getSharedRevision(coordDoc.id, options.scope)?.revision
          : undefined,
        scope: options.scope,
      },
    )
  } catch (err) {
    if (err instanceof RevisionConflictError) {
      throw new WritebackConflictError(err.message, {
        baseRevision: err.baseRevision,
        currentRevision: err.currentRevision,
        preservedDraft: err.preservedDraft,
      })
    }
    throw err
  }

  return Object.freeze({
    committed: true,
    operationId: preview.operationId,
    targetDatasetId: nextDataset.id,
    newRevision: nextDataset.tensorBinding!.revision,
    writtenValue: preview.proposedValue,
    targetDigest: canonicalContentDigest(nextDataset),
  })
}
