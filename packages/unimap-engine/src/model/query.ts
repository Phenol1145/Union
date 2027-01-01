import type { MindMapNode, NodeData } from './index.js'
import { isProblemGroup, problemClassLabels, type ProblemClass } from './problemClassification.js'

export type QueryView = 'table' | 'list' | 'graph'
export interface AlgorithmQueryFilter {
    site?: 'codeforces' | 'luogu' | 'leetcode'
    category?: ProblemClass
    group?: string
    problemId?: string
    topicId?: string
    difficulty?: number | string
    contest?: string
}

// A selector references the existing local grid, tableView or graphView fields.
// This keeps each binding (including stable cell IDs and pins) in one place.
export type NodeQuery = { version: 1; view: QueryView } & (
    { source: 'inline' | 'table' | 'graph' } |
    { source: 'algorithms'; filter: AlgorithmQueryFilter }
)

function object(value: unknown, keys: string[]): value is Record<string,unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).every(key => keys.includes(key))
}

const id = (v: unknown): v is string => typeof v === 'string' && !!v.trim() &&
  v === v.trim() && !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(v)

export function isAlgorithmQueryFilter(value: unknown): value is AlgorithmQueryFilter {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  if (![null,Object.prototype].includes(Object.getPrototypeOf(value))) return false
  const filter = value as Record<string,unknown>
  for (const key of Reflect.ownKeys(filter)) {
    const field = Object.getOwnPropertyDescriptor(filter,key)
    if (!field?.enumerable || !('value' in field)) return false
    const item: unknown = field.value
    switch (key) {
      case 'site':
        if (item !== 'codeforces' && item !== 'leetcode' && item !== 'luogu') return false
        break
      case 'category':
        if (typeof item !== 'string' || !Object.prototype.hasOwnProperty.call(problemClassLabels,item)) return false
        break
      case 'problemId':
      case 'group':
      case 'topicId':
      case 'contest':
        if (!id(item)) return false
        break
      case 'difficulty':
        if (!id(item) && !(typeof item === 'number' && Number.isSafeInteger(item) && item >= 0)) return false
        break
      default: return false
    }
  }
  const has = (key:string) => Object.prototype.hasOwnProperty.call(filter,key)
  if (has('group') && (!has('category') || !isProblemGroup(filter.category,filter.group))) return false
  return has('site') || (!has('contest') && !has('difficulty'))
}

/** Files are untrusted. Never interpret a malformed selector as a broader request. */
export function readQuery(raw: unknown): NodeQuery | undefined {
    if (!object(raw,['version','source','view','filter']) || raw.version !== 1) return
    const { source, view, filter } = raw
    if (view !== 'list' && view !== 'table' && view !== 'graph') return
    if (source === 'inline' || source === 'table' || source === 'graph') {
        if (filter === undefined) return {version:1,source,view}
        return
    }
    if (source !== 'algorithms' || !isAlgorithmQueryFilter(filter)) return
    return {version:1,source,view,filter:{...filter}}
}

export function nodeQuery(node: Pick<MindMapNode,'data'>): NodeQuery | undefined {
    const data = node.data
    if (!data) return
    const source = data.tableView ? 'table' : data.table ? 'inline' : data.graphView ? 'graph' : undefined
    if (data.query !== undefined) {
        const query = readQuery(data.query)
        if (query && query.source === (source ?? 'algorithms') && !(data.graphView && source !== 'graph')) return query
        return
    }
    if (source) return {version:1,source,view:source === 'graph' ? 'graph' : 'table'}
}

/** KityMinder allows extensions in a separate envelope. Copy only validated data fields. */
export function queryExtension(raw: Record<string,unknown>): Partial<NodeData> | undefined {
    const query = readQuery(raw.query)
    if (!query) return
    const out: NodeData = {query}
    const ids = (a:unknown) => Array.isArray(a) && a.every(id)
    if (query.source === 'graph') {
        const g = raw.graphView
        if (!object(g,['graphId','definition','width','height','nodeIds','edgeTypeIds']) || !id(g.graphId)
            || [g.width,g.height].some(n=>n !== undefined && !(typeof n === 'number' && Number.isFinite(n) && n>0))
            || (g.definition !== undefined && typeof g.definition !== 'string')
            || [g.nodeIds,g.edgeTypeIds].some(a=>a !== undefined && !ids(a))) return
        out.graphView = g as NodeData['graphView']
    }
    if (query.source === 'table') {
        const t = raw.tableView
        if (!object(t,['datasetId','rowIds','columnIds','cell','elements','revision']) || !id(t.datasetId)
            || !ids(t.rowIds) || !ids(t.columnIds) || (t.cell !== undefined && t.cell !== true)
            || (t.revision !== undefined && !(typeof t.revision === 'number' && Number.isSafeInteger(t.revision) && t.revision>0))
            || (t.elements !== undefined && !(Array.isArray(t.elements) && t.elements.every(row =>
                Array.isArray(row) && row.every(v=>v === null || id(v)))))) return
        out.tableView = t as NodeData['tableView']
    }
    if (query.source === 'inline' || (query.source === 'table' && raw.table !== undefined)) {
        const table = raw.table
        const strings = (a:unknown) => Array.isArray(a) && a.every(s=>typeof s === 'string')
        if (!object(table,['header','rows','cellTypes']) || !strings(table.header)
            || !Array.isArray(table.rows) || !table.rows.every(strings)) return
        if (table.cellTypes !== undefined && !(Array.isArray(table.cellTypes) && table.cellTypes.every(row =>
            Array.isArray(row) && row.every(t => t === null || (object(t,['kind']) && t.kind === 'formula')
            || (object(t,['kind','language']) && t.kind === 'code' && typeof t.language === 'string'))))) return
        out.table = table as NodeData['table']
    }
    return out
}
