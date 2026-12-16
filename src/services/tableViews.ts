import type { Dataset, MindMapDocument, MindMapNode, NodeData } from '@/types'

/**
 * 表视图物化：视图节点（data.tableView）是「数据集 + 行/列选取」的引用，
 * data.table 是按选取渲染的缓存——几何/布局/渲染全部复用自由表格的管线。
 * 数据集变化、视图选取变化、文档打开时都重新物化（缺失数据集给占位表）。
 */

export interface TableViewDef {
    datasetId: string
    rowIds: string[]
    columnIds: string[]
}

export function isTableViewNode(node: MindMapNode): boolean {
    return !!node.data?.tableView
}

/** 按数据集 + 选取生成渲染用 header/rows（纯函数） */
export function materializeViewTable(
    dataset: Dataset | undefined,
    view: TableViewDef,
): { header: string[]; rows: string[][] } {
    if (!dataset) {
        return { header: ['⚠ 数据集缺失'], rows: [] }
    }
    const colById = new Map(dataset.columns.map(c => [c.id, c]))
    const cols = view.columnIds.map(id => colById.get(id)).filter((c): c is NonNullable<typeof c> => !!c)
    const rowById = new Map(dataset.rows.map(r => [r.id, r]))
    const rows = view.rowIds.map(id => rowById.get(id)).filter((r): r is NonNullable<typeof r> => !!r)

    if (!cols.length) return { header: ['（空视图：未选择列）'], rows: [] }
    return {
        header: cols.map(c => c.name),
        rows: rows.map(r => cols.map(c => r.cells[c.id] ?? '')),
    }
}

function sameTable(a: NodeData['table'], b: NodeData['table']): boolean {
    if (!a || !b) return a === b
    if (a.header.length !== b.header.length || a.rows.length !== b.rows.length) return false
    if (a.header.some((h, i) => h !== b.header[i])) return false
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
            const next = materializeViewTable(datasetsById.get(view.datasetId), view)
            if (!sameTable(node.data!.table, next)) {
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
