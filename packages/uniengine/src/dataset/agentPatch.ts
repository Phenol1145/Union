import { types } from 'node:util'
import { basic, isBasicType, readMedium } from '@uni/unidataset'

type RecordData = Record<string, unknown>
const reserved = new Set(['__proto__', 'constructor', 'prototype'])

function check(condition: unknown, code = 'INVALID_DATASET_PATCH'): asserts condition {
  if (!condition) throw new TypeError(code)
}

// Accept data descriptors only. JSON.stringify, object spread and structuredClone
// can all invoke user-supplied accessors before validation has a chance to run.
function copyJson(input: unknown, depth = 0): unknown {
  check(depth <= 64 && !types.isProxy(input), 'INVALID_JSON')
  if (input === null || typeof input === 'boolean' || Number.isFinite(input)) return input
  if (typeof input === 'string') {
    check(!/[\0\ud800-\udfff]/u.test(input), 'INVALID_STRING')
    return input
  }
  check(typeof input === 'object', 'INVALID_JSON')
  const keys = Reflect.ownKeys(input)
  const read = (key: string) => {
    const property = Object.getOwnPropertyDescriptor(input, key)
    check(property?.enumerable && 'value' in property, 'INVALID_JSON')
    return copyJson(property.value, depth + 1)
  }
  if (Array.isArray(input)) {
    check(Object.getPrototypeOf(input) === Array.prototype && keys.length === input.length + 1)
    return Array.from({length:input.length}, (_, i) => read(String(i)))
  }
  const prototype = Object.getPrototypeOf(input)
  check(prototype === Object.prototype || prototype === null, 'INVALID_JSON')
  const result: RecordData = {}
  for (const key of keys) {
    check(typeof key === 'string' && !reserved.has(key) && !/[\0\ud800-\udfff]/u.test(key), 'INVALID_KEY')
    result[key] = read(key)
  }
  return result
}

function record(input: unknown): RecordData {
  check(input !== null && typeof input === 'object' && !Array.isArray(input))
  return input as RecordData
}

function fields(item: RecordData, required: string[], optional: string[] = []) {
  check(required.every(k => Object.hasOwn(item,k)) &&
    Object.keys(item).every(k => required.includes(k) || optional.includes(k)), 'INVALID_FIELDS')
}

function id(value: unknown): string {
  check(typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value &&
    !reserved.has(value) && !Object.hasOwn(Object.prototype,value) && value !== '.' && value !== '..' &&
    !/[\/\\\x00-\x1f\x7f]|%(?:00|2e|2f|5c|25)/i.test(value), 'INVALID_ID')
  return value
}

function index(input: unknown) {
  check(Array.isArray(input))
  const result = new Map<string,RecordData>()
  for (const raw of input) {
    const item = record(raw)
    const key = id(item.id)
    check(!result.has(key), 'DUPLICATE_ID')
    result.set(key,item)
  }
  return result
}

function format(value: unknown) {
  const data = record(value)
  if (data.kind === 'formula') fields(data,['kind'])
  else {
    fields(data,['kind','language'])
    check(data.kind === 'code' && typeof data.language === 'string' &&
      /^[a-z0-9][a-z0-9_+#.-]{0,63}$/i.test(data.language), 'INVALID_CELL_FORMAT')
  }
}

function validateCell(column: RecordData, value: unknown, cellType: unknown) {
  const type = column.type
  if (cellType !== undefined) format(cellType)
  if (cellType !== undefined || type === 'formula') {
    check(typeof value === 'string' && (!type || type === 'text' || type === 'formula'), 'INVALID_CELL_TYPE')
  } else if (value !== null) {
    if (typeof value === 'object') {
      check((!type || type === 'relation') && readMedium(value).kind === 'ref', 'INVALID_REFERENCE')
    } else if (type !== undefined) {
      const expected = type === 'select' ? 'text' : type
      check(isBasicType(expected), 'INVALID_CELL_TYPE')
      basic(expected,value)
    }
  }
}

function patchTable(body: RecordData, operations: RecordData[], typed: boolean) {
  const columns = index(body.columns)
  const rows = index(body.rows)
  const byKey = new Map<string,RecordData>()
  const storageKey = (column: RecordData) => id(typed ? column.key : column.id)
  for (const column of columns.values()) {
    const key = storageKey(column)
    check(!byKey.has(key), 'DUPLICATE_COLUMN_KEY')
    check(typeof (column.label ?? column.name ?? column.id) === 'string', 'INVALID_COLUMN')
    check(column.type === undefined || isBasicType(column.type) || column.type === 'select' ||
      column.type === 'formula' || column.type === 'relation', 'INVALID_COLUMN_TYPE')
    byKey.set(key,column)
  }
  const changed = new Set<string>()
  for (const op of operations) {
    check(op.op === 'setCell', 'INVALID_OPERATION')
    fields(op,['op','rowId','columnId','value'],['cellType'])
    const row = rows.get(id(op.rowId))
    const column = columns.get(id(op.columnId))
    check(row && column, 'MISSING_COORDINATE')
    const key = storageKey(column)
    const at = op.rowId + '\0' + key
    check(!changed.has(at), 'DUPLICATE_COORDINATE')
    changed.add(at)
    const cells = record(row.cells)
    // References are separate Medium values. A scalar update must never replace
    // a reference or manufacture a new binding, even in an untyped legacy column.
    check(column.type !== 'relation' && (cells[key] === null || typeof cells[key] !== 'object') &&
      (op.value === null || typeof op.value !== 'object'), 'REFERENCE_CELL')
    cells[key] = op.value
    if (op.cellType !== undefined) {
      const formats = row.cellTypes === undefined ? {} : record(row.cellTypes)
      if (op.cellType === null) delete formats[key]
      else formats[key] = op.cellType
      if (Object.keys(formats).length) row.cellTypes = formats
      else delete row.cellTypes
    }
  }
  // Validate the complete result, including untouched rows. A malformed snapshot
  // would invalidate live tensor references even when only one cell was changed.
  for (const row of rows.values()) {
    const cells = record(row.cells)
    const formats = row.cellTypes === undefined ? {} : record(row.cellTypes)
    for (const key of Object.keys(formats)) check(Object.hasOwn(cells,key),'ORPHAN_FORMAT')
    for (const [key,value] of Object.entries(cells)) {
      const column = byKey.get(key)
      check(column,'MISSING_COLUMN')
      validateCell(column,value,Object.hasOwn(formats,key) ? formats[key] : undefined)
    }
  }
}

function validateCanvasTypes(value: unknown, types: Map<string,RecordData>) {
  check(Array.isArray(value) && value.length > 0 && new Set(value).size === value.length &&
    value.every(key => types.has(id(key))), 'INVALID_NODE_TYPES')
}

const edgeKinds = new Set(['prerequisite','depends','derives','references'])

function patchGraph(body: RecordData, operations: RecordData[]) {
  const nodes = index(body.nodes)
  const edges = index(body.edges)
  const canvas = body.nodeTypes !== undefined || body.edgeTypes !== undefined
  const nodeTypes = canvas ? index(body.nodeTypes) : new Map<string,RecordData>()
  const edgeTypes = canvas ? index(body.edgeTypes) : new Map<string,RecordData>()
  const clusters = body.clusters === undefined ? [] : [...index(body.clusters).values()]
  const source = canvas ? 'from' : 'source'
  const target = canvas ? 'to' : 'target'
  const blocked = new Set([...nodes.keys(),...edges.keys()])
  const clustered = new Set<string>()
  for (const cluster of clusters) {
    check(Array.isArray(cluster.nodeIds) && new Set(cluster.nodeIds).size === cluster.nodeIds.length,
      'INVALID_CLUSTER')
    for (const key of cluster.nodeIds) {
      check(nodes.has(id(key)), 'DANGLING_CLUSTER')
      clustered.add(key)
    }
  }
  for (const node of nodes.values()) {
    check(node.label === undefined || typeof node.label === 'string', 'INVALID_LABEL')
    if (node.category !== undefined) id(node.category)
    if (node.properties !== undefined) record(node.properties)
    if (canvas) {
      validateCanvasTypes(node.typeIds,nodeTypes)
      if (node.props !== undefined) check(Object.values(record(node.props)).every(v => typeof v === 'string'))
    } else check(!('typeIds' in node || 'typeId' in node), 'INVALID_NODE_TYPES')
  }

  function endpoints(edge: RecordData) {
    check(nodes.has(id(edge[source])) && nodes.has(id(edge[target])), 'DANGLING_EDGE')
    if (canvas) {
      check(edge[source] !== edge[target] && edgeTypes.has(id(edge.typeId)), 'INVALID_CANVAS_EDGE')
      check(!('source' in edge || 'target' in edge))
    } else {
      check(!('from' in edge || 'to' in edge || 'typeId' in edge))
      if (edge.kind !== undefined) check(edgeKinds.has(id(edge.kind)), 'INVALID_EDGE_KIND')
      if (edge.weight !== undefined) check(Number.isFinite(edge.weight), 'INVALID_WEIGHT')
      if (edge.label !== undefined) check(typeof edge.label === 'string', 'INVALID_LABEL')
      if (edge.directed !== undefined) check(typeof edge.directed === 'boolean', 'INVALID_DIRECTION')
    }
  }
  for (const edge of edges.values()) endpoints(edge)
  for (const operation of operations) {
    const {op, id:rawId, ...changes} = operation
    const key = id(rawId)
    const add = op === 'addNode' || op === 'addEdge'
    if (add) {
      check(!blocked.has(key), 'DUPLICATE_ID')
      blocked.add(key)
    }
    switch (op) {
      case 'addNode':
      case 'updateNode': {
        fields(changes,[],canvas ? ['label','typeIds'] : ['label','category'])
        check((add || nodes.has(key)) && Object.keys(changes).length, 'INVALID_NODE')
        if (add || 'label' in changes) check(typeof changes.label === 'string' && changes.label.trim(),'INVALID_LABEL')
        if ('category' in changes) id(changes.category)
        if (canvas && (add || 'typeIds' in changes)) validateCanvasTypes(changes.typeIds,nodeTypes)
        const node = add ? {id:key,...(canvas && {props:{}})} : nodes.get(key)!
        nodes.set(key,{...node,...changes})
        break
      }
      case 'deleteNode':
        fields(changes,[])
        check(!clustered.has(key), 'NODE_IN_CLUSTER')
        for (const edge of edges.values()) check(edge[source] !== key && edge[target] !== key, 'NODE_IN_USE')
        check(nodes.delete(key), 'MISSING_NODE')
        break
      case 'addEdge':
      case 'updateEdge': {
        fields(changes,[],canvas ? ['source','target','typeId'] : ['source','target','label','kind','weight','directed'])
        check((add || edges.has(key)) && Object.keys(changes).length,'INVALID_EDGE')
        const edge: RecordData = add ? {id:key,...(!canvas && {directed:true})} : edges.get(key)!
        if ('source' in changes) edge[source] = changes.source
        if ('target' in changes) edge[target] = changes.target
        delete changes.source
        delete changes.target
        Object.assign(edge,changes)
        endpoints(edge)
        edges.set(key,edge)
        break
      }
      case 'deleteEdge':
        fields(changes,[])
        check(edges.delete(key), 'MISSING_EDGE')
        break
      default: throw new TypeError('INVALID_OPERATION')
    }
  }
  if (canvas) {
    const seen = new Set<string>()
    for (const edge of edges.values()) {
      const type = edgeTypes.get(id(edge.typeId))!
      check(typeof type.directed === 'boolean','INVALID_DIRECTION')
      const pair = [id(edge.from),id(edge.to)]
      if (!type.directed) pair.sort()
      const key = JSON.stringify([type.id,...pair])
      check(!seen.has(key),'DUPLICATE_EDGE')
      seen.add(key)
    }
  }
  body.nodes = [...nodes.values()]
  body.edges = [...edges.values()]
}

type Category = 'tables' | 'graphs'
const managedKeys = ['tensorBinding','filePath','accessMode','systemTable','appendableColumns',
  'readOnlyColumns','pointerId','resourceId','agentId','taskId','expectedRevision']

function prepare(category: Category, data: unknown, operations: RecordData[], expectedId?: string) {
  check(category === 'tables' || category === 'graphs', 'INVALID_CATEGORY')
  const next = record(copyJson(data))
  const typed = 'payload' in next
  const body = typed ? record(next.payload) : next
  const meta = typed ? record(next.meta) : next
  const foreign = category === 'tables' ? ['nodes','edges'] : ['columns','rows']
  check(!foreign.some(k => Object.hasOwn(body,k)) &&
    (!typed || !['columns','rows','nodes','edges'].some(k => Object.hasOwn(next,k))), 'AMBIGUOUS_DATASET')
  const key = id(meta.id)
  // The kernel would normalize unsafe identifiers before resolving their files.
  // Require an exact match here, including every repeated ID in a typed envelope.
  check(/^[\p{L}\p{N}_-]+$/u.test(key) && !/^_system_/i.test(key) &&
    (expectedId === undefined || key === expectedId), 'INVALID_DATASET_ID')
  for (const part of typed ? [next,meta,body] : [next]) {
    check((part.id === undefined || part.id === key) &&
      (part.category === undefined || part.category === category) &&
      !managedKeys.some(field => Object.hasOwn(part,field)) && part.virtualFolder !== '.sort', 'INVALID_METADATA')
  }
  if (typed) {
    check(Number.isSafeInteger(meta.version) && Number(meta.version) > 0, 'INVALID_VERSION')
    if (operations.length) {
      check(Number.isSafeInteger(Number(meta.version) + 1), 'INVALID_VERSION')
      meta.version = Number(meta.version) + 1
    }
  } else check(!('meta' in next), 'INVALID_METADATA')
  if (category === 'tables') patchTable(body,operations,typed)
  else patchGraph(body,operations)
  return next
}

/** Validate complete replacements with the same shape and reference checks as patches. */
export function validateAgentDataset(category: Category, datasetId: string, data: unknown): void {
  prepare(category,data,[],id(datasetId))
}

/** Apply a bounded, ordered batch to a detached copy. No generated IDs, clock, storage or execution. */
export function applyAgentPatch(category: Category, data: unknown, operations: unknown): unknown {
  check(!types.isProxy(operations) && Array.isArray(operations) && operations.length > 0 &&
    operations.length <= 100, 'INVALID_BATCH')
  return prepare(category,data,(copyJson(operations) as unknown[]).map(record))
}
