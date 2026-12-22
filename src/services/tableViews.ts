import type { Dataset, MindMapDocument, MindMapNode, NodeData, TableCellType } from '@/types'
import { parsePointerUri } from '@uni/unidataset/pointer'
import { parseStrictFragment } from '../../packages/unidataset/src/protocol/fragments'

/**
 * 表视图物化：视图节点（data.tableView）是「数据集 + 行/列选取」的引用，
 * data.table 是按选取渲染的缓存——几何/布局/渲染全部复用自由表格的管线。
 * 选区不可用时保留已有缓存。
 */

export type TableViewDef = NonNullable<NodeData['tableView']>

/** Only a complete, single-cell pointer is a paste command. Other text keeps its ordinary meaning. */
export function parseCellViewUri(text: string): TableViewDef | undefined {
    if (!/^unidataset:\/\/tables\/[^\s/?#]+#cell=[^\s/?#]+$/.test(text)) return
    const [base, element, ...rest] = text.split('&element=')
    if (rest.length || (element !== undefined && (!element || element.includes('&')))) return
    const uri = parsePointerUri(base)
    if (uri?.kind !== 'table_cell' || !uri.containerId.trim() || !uri.fragment) return
    try {
        const anchor = parseStrictFragment(uri.fragment)
        if (anchor.type === 'table-cell') {
            const id = element === undefined ? undefined : decodeURIComponent(element)
            if (id !== undefined && (!id.trim() || id.includes('\0'))) return
            return { datasetId: uri.containerId, rowIds: [anchor.rowId], columnIds: [anchor.colKey], cell: true,
                ...(id && {elements:[[id]]}) }
        }
    } catch { /* An incomplete or ambiguous anchor is ordinary text. */ }
}

function selectById<T extends { id: string }>(items: T[], ids: string[]): T[] | undefined {
    if (!Array.isArray(items) || !Array.isArray(ids)) return
    const index = new Map<string, T | undefined>()
    for (const item of items) {
        if (item) index.set(item.id, index.has(item.id) ? undefined : item)
    }
    const result: T[] = []
    for (const id of ids) {
        const item = index.get(id)
        if (!item) return
        result.push(item)
    }
    return result
}

function copyCellType(type?: TableCellType): TableCellType | null {
    if (type?.kind === 'formula') return { kind: 'formula' }
    if (type?.kind === 'code') return { kind: 'code', language: typeof type.language === 'string' ? type.language : 'text' }
    return null
}

export function isTableViewNode(node: MindMapNode): boolean {
    return !!node.data?.tableView
}

// Each view remembers the IDs of just its selection. A sparse position never adopts a later element.
export function bindView(dataset: Dataset, view: TableViewDef, pin = false): TableViewDef | undefined {
    if (dataset.id !== view.datasetId) return
    const binding = dataset.tensorBinding
    if (!binding) return binding === null || view.elements || pin || view.revision ? undefined : view
    const byPosition = new Map<string,string>()
    const ids = new Set<string>()
    for (const { rowId, columnId, elementId } of binding.elements) {
        const key = JSON.stringify([rowId,columnId])
        if (byPosition.has(key) || !elementId || ids.has(elementId)) return
        byPosition.set(key,elementId)
        ids.add(elementId)
    }
    const elements = view.rowIds.map(row => view.columnIds.map(col => byPosition.get(JSON.stringify([row,col])) ?? null))
    if (view.elements && JSON.stringify(view.elements) !== JSON.stringify(elements)) return
    if (view.cell && !elements[0]?.[0]) return
    const { revision: _old, ...selection } = view
    return { ...selection, elements, ...(pin && {revision:binding.revision}) }
}

/** 按数据集 + 选取生成渲染用 header/rows（纯函数） */
export function materializeViewTable(
    dataset: Dataset | undefined,
    view: TableViewDef,
): NodeData['table'] {
    if (!dataset || dataset.id !== view.datasetId) return
    if (view.revision !== undefined && dataset.tensorBinding?.revision !== view.revision) return
    if (view.elements && !bindView(dataset,view)) return
    const cols = selectById(dataset.columns, view.columnIds)
    const rows = selectById(dataset.rows, view.rowIds)
    if (!cols?.length || !rows || rows.some(row => !row.cells)) return
    if (view.cell && (rows.length !== 1 || cols.length !== 1 ||
        !Object.prototype.hasOwnProperty.call(rows[0].cells, cols[0].id))) return

    const table: NonNullable<NodeData['table']> = {
        header: cols.map(c => c.name),
        rows: rows.map(r => cols.map(c => Object.prototype.hasOwnProperty.call(r.cells, c.id)
            ? String(r.cells[c.id] ?? '') : '')),
    }
    if (rows.some(r => r.cellTypes)) {
        const types = rows.map(r => cols.map(c => copyCellType(r.cellTypes?.[c.id])))
        if (types.some(row => row.some(Boolean))) table.cellTypes = types
    }
    return table
}

function sameTable(a: NodeData['table'], b: NodeData['table']): boolean {
    if (!a || !b) return a === b
    if (a.header.length !== b.header.length || a.rows.length !== b.rows.length) return false
    if (a.header.some((h, i) => h !== b.header[i])) return false
    if (JSON.stringify(a.cellTypes) !== JSON.stringify(b.cellTypes)) return false
    return a.rows.every((row, r) => row.length === b.rows[r].length && row.every((cell, c) => cell === b.rows[r][c]))
}

/**
 * 重新物化文档中所有表视图节点。
 * @returns 有节点被更新的数量（调用方据此决定是否标记文档 updatedAt）
 */
export function syncDocumentViewNodes(doc: MindMapDocument, datasetsById: Map<string, Dataset>): number {
    let changed = 0
    const walk = (node: MindMapNode) => {
        const view = node.data?.tableView
        if (view) {
            const dataset = datasetsById.get(view.datasetId)
            const next = materializeViewTable(dataset, view)
            if (next && !view.elements && dataset?.tensorBinding) {
                const bound = bindView(dataset,view)
                if (bound) {
                    node.data!.tableView = bound
                    if (sameTable(node.data!.table,next)) changed += 1
                }
            }
            if (next && !sameTable(node.data!.table, next)) {
                node.data!.table = next
                changed += 1
            }
        }
        node.children.forEach(walk)
    }
    walk(doc.root)
    return changed
}

/** 当前文档中每个数据集被多少视图引用（删除确认用） */
export function countViewUsages(doc: MindMapDocument): Map<string, number> {
    const counts = new Map<string, number>()
    const walk = (node: MindMapNode) => {
        const datasetId = node.data?.tableView?.datasetId
        if (datasetId) counts.set(datasetId, (counts.get(datasetId) ?? 0) + 1)
        node.children.forEach(walk)
    }
    walk(doc.root)
    return counts
}
