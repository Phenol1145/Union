import type { Dataset, MindMapDocument, MindMapNode, TableCellType } from '@/types'
import {
  makeMapPointerUri,
  makeTableCellPointerUri,
  parsePointerUri,
} from '@uni/unidataset/pointer'
import {
  bindView,
  materializeViewTable,
  parseCellViewUri,
  syncDocumentViewNodes,
  type TableViewDef,
} from '@/services/tableViews'
import type { ResolvedRevisionPointer, RevisionMode, RevisionPointerRef } from './types'

const REV_SUFFIX_RE = /@rev:(live|[1-9]\d*)$/i

export function formatRevisionPointerUri(options: {
  readonly datasetId: string
  readonly rowId: string
  readonly columnId: string
  readonly elementId?: string
  readonly mode: RevisionMode
  readonly revision?: number
}): string {
  const base = makeTableCellPointerUri(options.datasetId, `${options.rowId}:${options.columnId}`)
  const withElement = options.elementId
    ? `${base}&element=${encodeURIComponent(options.elementId)}`
    : base
  if (options.mode === 'frozen') {
    if (!Number.isSafeInteger(options.revision) || (options.revision ?? 0) < 1) {
      throw new Error('INVALID_REVISION: 固定修订指针必须提供正整数版本号')
    }
    return `${withElement}@rev:${options.revision}`
  }
  return `${withElement}@rev:live`
}

export function formatMapNodeRevisionPointerUri(options: {
  readonly docId: string
  readonly nodeId: string
  readonly mode: RevisionMode
  readonly revision?: number
}): string {
  const base = makeMapPointerUri(options.docId, options.nodeId)
  if (options.mode === 'frozen') {
    if (!Number.isSafeInteger(options.revision) || (options.revision ?? 0) < 1) {
      throw new Error('INVALID_REVISION: 固定修订指针必须提供正整数版本号')
    }
    return `${base}@rev:${options.revision}`
  }
  return `${base}@rev:live`
}

export function parseRevisionPointerUri(rawInput: string): RevisionPointerRef | null {
  if (typeof rawInput !== 'string') return null
  const trimmed = rawInput.trim()
  if (!trimmed || /[\s\x00-\x1f\x7f]/.test(trimmed)) return null

  let mode: RevisionMode = 'live'
  let revision: number | undefined
  let withoutRev = trimmed

  const revMatch = REV_SUFFIX_RE.exec(trimmed)
  if (revMatch) {
    withoutRev = trimmed.slice(0, revMatch.index)
    if (revMatch[1].toLowerCase() === 'live') {
      mode = 'live'
    } else {
      const parsedRev = Number(revMatch[1])
      if (!Number.isSafeInteger(parsedRev) || parsedRev < 1) return null
      mode = 'frozen'
      revision = parsedRev
    }
  } else if (trimmed.includes('@rev:')) {
    return null
  }

  let baseUri = withoutRev
  let elementId: string | undefined
  const elementMarker = '&element='
  const elementIdx = withoutRev.indexOf(elementMarker)
  if (elementIdx >= 0) {
    baseUri = withoutRev.slice(0, elementIdx)
    const encodedEl = withoutRev.slice(elementIdx + elementMarker.length)
    if (!encodedEl || encodedEl.includes('&')) return null
    try {
      elementId = decodeURIComponent(encodedEl)
    } catch {
      return null
    }
    if (!elementId.trim() || elementId.includes('\0')) return null
  }

  const parsed = parsePointerUri(baseUri)
  if (!parsed) return null

  if (parsed.kind === 'table_cell') {
    const cellView = parseCellViewUri(withoutRev)
    if (!cellView) return null
    return Object.freeze({
      raw: trimmed,
      baseUri,
      protocol: 'unidataset',
      kind: 'table_cell',
      datasetId: cellView.datasetId,
      rowId: cellView.rowIds[0],
      columnId: cellView.columnIds[0],
      ...(elementId ? { elementId } : {}),
      mode,
      ...(revision !== undefined ? { revision } : {}),
    })
  }

  if (parsed.kind === 'map_node') {
    const nodeId = parsed.params.node
    if (!nodeId || !nodeId.trim()) return null
    return Object.freeze({
      raw: trimmed,
      baseUri,
      protocol: 'unimap',
      kind: 'map_node',
      docId: parsed.containerId,
      nodeId,
      mode,
      ...(revision !== undefined ? { revision } : {}),
    })
  }

  return Object.freeze({
    raw: trimmed,
    baseUri,
    protocol: parsed.protocol,
    kind: parsed.kind,
    ...(parsed.protocol === 'unidataset' ? { datasetId: parsed.containerId } : { docId: parsed.containerId }),
    ...(elementId ? { elementId } : {}),
    mode,
    ...(revision !== undefined ? { revision } : {}),
  })
}

function findNodeById(node: MindMapNode, targetId: string): MindMapNode | undefined {
  if (node.id === targetId) return node
  for (const child of node.children ?? []) {
    const hit = findNodeById(child, targetId)
    if (hit) return hit
  }
  return undefined
}

export function resolveRevisionPointer(
  rawOrRef: string | RevisionPointerRef,
  context: {
    readonly datasetsById: ReadonlyMap<string, Dataset>
    readonly docsById?: ReadonlyMap<string, MindMapDocument>
    readonly frozenSnapshots?: ReadonlyMap<
      string,
      { readonly value: string; readonly cellType?: TableCellType; readonly revision: number }
    >
  },
): ResolvedRevisionPointer {
  const ref = typeof rawOrRef === 'string' ? parseRevisionPointerUri(rawOrRef) : rawOrRef
  if (!ref) {
    return Object.freeze({
      pointer: {
        raw: typeof rawOrRef === 'string' ? rawOrRef : '',
        baseUri: '',
        protocol: 'unidataset' as const,
        kind: 'invalid',
        mode: 'live' as const,
      },
      status: 'broken' as const,
      mode: 'live' as const,
      reason: '无效的指针 URI 或修订标识（仅支持 @rev:live 或正整数 @rev:<n>）',
    })
  }

  if (ref.kind === 'table_cell' && ref.datasetId && ref.rowId && ref.columnId) {
    const dataset = context.datasetsById.get(ref.datasetId)
    if (!dataset) {
      if (ref.mode === 'frozen' && ref.revision !== undefined) {
        const cached = context.frozenSnapshots?.get(ref.raw) ?? context.frozenSnapshots?.get(ref.baseUri)
        if (cached && cached.revision === ref.revision) {
          return Object.freeze({
            pointer: ref,
            status: 'frozen-cached',
            mode: 'frozen',
            pinnedRevision: ref.revision,
            value: cached.value,
            cellType: cached.cellType,
            reason: '源数据集当前不可达，已从固定修订缓存读取',
          })
        }
      }
      return Object.freeze({
        pointer: ref,
        status: 'not-found',
        mode: ref.mode,
        pinnedRevision: ref.revision,
        reason: `未找到目标数据集: ${ref.datasetId}`,
      })
    }

    const view: TableViewDef = {
      datasetId: ref.datasetId,
      rowIds: [ref.rowId],
      columnIds: [ref.columnId],
      cell: true,
      ...(ref.elementId ? { elements: [[ref.elementId]] } : {}),
      ...(ref.mode === 'frozen' && ref.revision !== undefined ? { revision: ref.revision } : {}),
    }

    // Check element binding integrity explicitly to prevent silent cell redirection
    if (ref.elementId) {
      const bound = dataset.tensorBinding?.elements.find(
        e => e.rowId === ref.rowId && e.columnId === ref.columnId,
      )
      if (!dataset.tensorBinding || !bound || bound.elementId !== ref.elementId) {
        if (ref.mode === 'frozen' && ref.revision !== undefined) {
          const cached = context.frozenSnapshots?.get(ref.raw)
          if (cached && cached.revision === ref.revision) {
            return Object.freeze({
              pointer: ref,
              status: 'frozen-cached',
              mode: 'frozen',
              sourceRevision: dataset.tensorBinding?.revision,
              pinnedRevision: ref.revision,
              value: cached.value,
              cellType: cached.cellType,
              reason: '源元素已变更或替换，固定修订保留原始快照且不静默重定向',
            })
          }
        }
        return Object.freeze({
          pointer: ref,
          status: 'broken',
          mode: ref.mode,
          sourceRevision: dataset.tensorBinding?.revision,
          pinnedRevision: ref.revision,
          reason: '目标单元格元素 ID 不匹配或已被删除，拒绝静默重定向至其他元素',
        })
      }
    }

    const sourceRev = dataset.tensorBinding?.revision ?? 1
    if (ref.mode === 'frozen' && ref.revision !== undefined && dataset.tensorBinding && sourceRev !== ref.revision) {
      const cached = context.frozenSnapshots?.get(ref.raw)
      if (cached && cached.revision === ref.revision) {
        return Object.freeze({
          pointer: ref,
          status: 'frozen-cached',
          mode: 'frozen',
          sourceRevision: sourceRev,
          pinnedRevision: ref.revision,
          value: cached.value,
          cellType: cached.cellType,
          reason: `固定修订 @rev:${ref.revision}（当前源版本为 @rev:${sourceRev}）`,
        })
      }
      return Object.freeze({
        pointer: ref,
        status: 'stale',
        mode: 'frozen',
        sourceRevision: sourceRev,
        pinnedRevision: ref.revision,
        reason: `源修订已更新至 @rev:${sourceRev}，无法直接物化固定修订 @rev:${ref.revision}`,
      })
    }

    const table = materializeViewTable(dataset, view)
    if (!table) {
      return Object.freeze({
        pointer: ref,
        status: 'broken',
        mode: ref.mode,
        sourceRevision: sourceRev,
        pinnedRevision: ref.revision,
        reason: '单元格行列坐标不存在或存在重复 ID',
      })
    }

    const value = table.rows[0]?.[0] ?? ''
    const cellType = table.cellTypes?.[0]?.[0] ?? undefined
    return Object.freeze({
      pointer: ref,
      status: 'resolved',
      mode: ref.mode,
      sourceRevision: sourceRev,
      ...(ref.revision !== undefined ? { pinnedRevision: ref.revision } : {}),
      value,
      ...(cellType ? { cellType } : {}),
    })
  }

  if (ref.kind === 'map_node' && ref.docId && ref.nodeId) {
    const doc = context.docsById?.get(ref.docId)
    if (!doc) {
      return Object.freeze({
        pointer: ref,
        status: 'not-found',
        mode: ref.mode,
        pinnedRevision: ref.revision,
        reason: `未找到导图文档: ${ref.docId}`,
      })
    }
    const node = findNodeById(doc.root, ref.nodeId)
    if (!node) {
      return Object.freeze({
        pointer: ref,
        status: 'broken',
        mode: ref.mode,
        pinnedRevision: ref.revision,
        reason: `导图节点不存在: ${ref.nodeId}`,
      })
    }
    return Object.freeze({
      pointer: ref,
      status: 'resolved',
      mode: ref.mode,
      pinnedRevision: ref.revision,
      nodeText: node.text,
      value: node.text,
      ...(node.data?.code
        ? { cellType: { kind: 'code', language: node.data.code.language } as TableCellType }
        : node.data?.math
          ? { cellType: { kind: 'formula' } as TableCellType }
          : {}),
    })
  }

  return Object.freeze({
    pointer: ref,
    status: 'not-found',
    mode: ref.mode,
    pinnedRevision: ref.revision,
    reason: `暂不支持的指针类型: ${ref.kind}`,
  })
}

export function bindNodeTableView(
  node: MindMapNode,
  dataset: Dataset,
  view: TableViewDef,
  pinRevision: boolean,
): TableViewDef | undefined {
  const bound = bindView(dataset, view, pinRevision)
  if (!bound) return undefined
  const table = materializeViewTable(dataset, bound)
  if (!table) return undefined
  node.data = {
    ...(node.data ?? {}),
    tableView: bound,
    table,
  }
  return bound
}

export function syncMapReferencesWithDatasets(
  doc: MindMapDocument,
  datasets: readonly Dataset[],
): number {
  const byId = new Map(datasets.map(d => [d.id, d]))
  return syncDocumentViewNodes(doc, byId)
}
