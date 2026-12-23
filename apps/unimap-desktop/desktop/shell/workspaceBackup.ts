import { db, type IndexedDbDataSnapshot } from '@/services/db'
import { sha256Hex } from '@/services/workbenchSession'
import { waitForWorkbenchWrites } from '@/services/workbenchWrites'
import type { Dataset, MindMapDocument, MindMapNode } from '@/types'
import { parseTypedFieldInput, UNIDIT_FIELD_TYPES } from '../modules/data/uniditFieldEditor'
import { parseRevisionPointerUri } from '../modules/data/revisionPointers'
import type { UniditTypedFieldRecord } from '../modules/data/types'
import {
  createWorkspaceEntry, DEFAULT_WORKSPACE_ID, WORKBENCH_SESSION_STORAGE_KEY,
  type WorkbenchSessionState, type WorkspaceEntry,
} from './session'

const collections = ['documents', 'datasets', 'graphs', 'codeSlices', 'literature'] as const
const slots = ['table', 'type'] as const
const slotKey = (workspace: string, slot: string) =>
  `union:workbench:data:v1:${encodeURIComponent(workspace)}:${slot}`
export const backupLimit = 32 * 1024 * 1024

export const WORKSPACE_BACKUP_BOUNDARY = Object.freeze({
  format: 'union.local-workspace.v1' as const,
  encoding: 'plaintext-json' as const,
  encrypted: false as const,
  maxBytes: backupLimit,
  maxMiB: 32 as const,
  includedCollections: Object.freeze([...collections]),
  includedSlots: Object.freeze([...slots]),
  excluded: Object.freeze([
    'drafts',
    'active-sessions',
    'auth-and-credentials',
    'gateway-config',
    'other-module-caches',
  ] as const),
})

export interface WorkspaceCopy {
  format: 'union.local-workspace.v1'
  name: string
  records: IndexedDbDataSnapshot
  table: { dataset: Dataset; doc: MindMapDocument } | null
  type: UniditTypedFieldRecord | null
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('工作区备份格式、摘要或引用无效。')
}

function exactKeys(value: object, names: readonly string[]) {
  check(Object.keys(value).length === names.length && names.every(k => Object.prototype.hasOwnProperty.call(value, k)))
}

function validateTree(value: unknown, depth = 0) {
  check(depth < 256)
  if (typeof value === 'number') check(Number.isFinite(value))
  if (!value || typeof value !== 'object') return
  for (const [key, target] of Object.entries(value)) {
    // Reject misplaced connection metadata or credentials even when nested inside a document.
    check(!/^(?:__proto__|constructor|prototype)$|(?:token|password|credential|secret|api[-_]?key|authorization|auth[-_]?header|bearer|cookie|gatewayUrl|connectionString|privateKey|grants?)s?$/i.test(key))
    validateTree(target, depth + 1)
  }
}

function keysOf(list: readonly { id: string }[]) {
  check(Array.isArray(list))
  const ids = new Set<string>()
  for (const item of list) {
    check(typeof item.id === 'string' && item.id.trim() && !ids.has(item.id))
    ids.add(item.id)
  }
  return ids
}

function validateTable(dataset: Dataset) {
  const cols = keysOf(dataset.columns)
  const rows = keysOf(dataset.rows)
  for (const row of dataset.rows) {
    for (const [id, text] of Object.entries(row.cells)) check(cols.has(id) && typeof text === 'string')
    for (const [id, type] of Object.entries(row.cellTypes ?? {})) {
      check(cols.has(id) && (type.kind === 'formula' || (type.kind === 'code' && typeof type.language === 'string')))
    }
  }
  const binding = dataset.tensorBinding
  if (binding) {
    check(Number.isSafeInteger(binding.revision) && binding.revision > 0)
    const elements = new Set<string>()
    for (const cell of binding.elements) {
      check(rows.has(cell.rowId) && cols.has(cell.columnId) && cell.elementId && !elements.has(cell.elementId))
      elements.add(cell.elementId)
    }
  }
  return { rows, cols }
}

function validate(copy: WorkspaceCopy) {
  validateTree(copy)
  exactKeys(copy, ['format', 'name', 'records', ...slots])
  check(copy.format === 'union.local-workspace.v1' && typeof copy.name === 'string' && copy.name.trim())
  const { records, table, type } = copy
  exactKeys(records, collections)
  for (const name of collections) {
    keysOf(records[name])
    for (const row of records[name]) check(typeof row.name === 'string')
  }
  for (const item of records.literature) {
    check(typeof item.source.title === 'string' && typeof item.text === 'string')
  }
  for (const code of records.codeSlices) {
    check(Array.isArray(code.lines) && code.lines.every(line => typeof line === 'string'))
  }
  for (const graph of records.graphs) {
    const ids = keysOf(graph.nodes)
    const nodeTypes = keysOf(graph.nodeTypes)
    const edgeTypes = keysOf(graph.edgeTypes)
    for (const node of graph.nodes) check(node.typeIds.every(id => nodeTypes.has(id)))
    for (const edge of graph.edges) check(ids.has(edge.from) && ids.has(edge.to) && edgeTypes.has(edge.typeId))
  }
  const datasets = new Map(records.datasets.map(item => [item.id, validateTable(item)]))
  const maps = new Map<string, Set<string>>()
  const refs: { docId: string; nodeId: string }[] = []
  function validateMap(doc: MindMapDocument) {
    const ids = new Set<string>()
    maps.set(doc.id, ids)
    function visit(node: MindMapNode) {
      check(node.id && typeof node.text === 'string' && !ids.has(node.id) && Array.isArray(node.children))
      ids.add(node.id)
      const data = node.data
      if (data?.ref) refs.push(data.ref)
      if (data?.tableView) {
        const view = data.tableView
        const ds = datasets.get(view.datasetId)
        check(ds && view.rowIds.every(r => ds.rows.has(r)) && view.columnIds.every(c => ds.cols.has(c)))
      }
      if (data?.excerptView) check(records.literature.some(r => r.id === data.excerptView!.excerptId))
      if (data?.codeView) check(records.codeSlices.some(r => r.id === data.codeView!.codeId))
      if (data?.graphView) check(records.graphs.some(r => r.id === data.graphView!.graphId))
      if (data?.pointerRef?.pointerId.startsWith('unidataset://tables/')) {
        const ptr = parseRevisionPointerUri(data.pointerRef.pointerId)
        check(ptr?.kind === 'table_cell')
        const ds = datasets.get(ptr.datasetId!)
        check(ds?.rows.has(ptr.rowId!) && ds.cols.has(ptr.columnId!))
      }
      node.children.forEach(visit)
    }
    visit(doc.root)
  }
  for (const doc of records.documents) {
    if (doc.type === 'diagram') check(typeof doc.dsl === 'string')
    else if (doc.type === 'flowchart') {
      const ids = keysOf(doc.nodes)
      for (const edge of doc.edges) check(ids.has(edge.from) && ids.has(edge.to))
    } else {
      check(!doc.type || doc.type === 'mindmap')
      validateMap(doc)
    }
  }
  if (table !== null) {
    exactKeys(table, ['dataset', 'doc'])
    check(table.dataset.id && table.doc.id && table.dataset.tensorBinding)
    datasets.set(table.dataset.id, validateTable(table.dataset))
    validateMap(table.doc)
  }
  for (const ref of refs) check(maps.get(ref.docId)?.has(ref.nodeId))
  if (type !== null) {
    check(type.typeId && Number.isSafeInteger(type.revision) && type.revision > 0 && Array.isArray(type.fields))
    for (const f of type.fields) {
      check(UNIDIT_FIELD_TYPES.includes(f.fieldType))
      const typed = parseTypedFieldInput(f.fieldType, f.rawInput)
      check(typed.value === f.value && JSON.stringify(typed.pointerRef) === JSON.stringify(f.pointerRef))
    }
  }
}

export function parseBackup(text: string): WorkspaceCopy {
  if (new Blob([text]).size > backupLimit) {
    throw new Error('BACKUP_SIZE_EXCEEDED · 备份超过 32 MiB 上限，已拒绝解析。')
  }
  const envelope = JSON.parse(text)
  exactKeys(envelope, ['payload', 'digest'])
  validate(envelope.payload)
  check(sha256Hex(JSON.stringify(envelope.payload)) === envelope.digest)
  return envelope.payload
}

export async function exportWorkspace(workspace: WorkspaceEntry) {
  const expected = workspace.id === DEFAULT_WORKSPACE_ID ? 'OneLookDB' : 'OneLookDB:' + encodeURIComponent(workspace.id)
  check(workspace.kind === 'local' && db.name === expected)
  await waitForWorkbenchWrites()
  // The ordinary offline migration reader treats I/O errors as empty lists.
  // Backups must fail instead of silently producing an incomplete archive.
  const records = await db.transaction('r', db.tables, async () => ({
    documents: await db.documents.toArray(), datasets: await db.datasets.toArray(),
    graphs: await db.graphs.toArray(), codeSlices: await db.codeSlices.toArray(),
    literature: await db.literature.toArray(),
  }))
  const read = (slot: string) => JSON.parse(localStorage.getItem(slotKey(workspace.id, slot)) ?? 'null')
  const payload: WorkspaceCopy = {
    format: 'union.local-workspace.v1', name: workspace.name, records, table: read('table'), type: read('type'),
  }
  validate(payload)
  const serialized = JSON.stringify({ payload, digest: sha256Hex(JSON.stringify(payload)) })
  const archive = new Blob([serialized], { type: 'application/json' })
  if (archive.size > backupLimit) throw new Error('BACKUP_SIZE_EXCEEDED · 备份超过 32 MiB，未导出。')
  return archive
}

export interface ImportWorkspaceOptions {
  signal?: AbortSignal
}

export async function importWorkspace(
  copy: WorkspaceCopy,
  session: WorkbenchSessionState,
  options?: ImportWorkspaceOptions,
) {
  if (options?.signal?.aborted) {
    throw new Error('BACKUP_RESTORE_CANCELLED · 工作区恢复已取消，未写入任何数据。')
  }
  validate(copy)
  await waitForWorkbenchWrites()
  if (options?.signal?.aborted) {
    throw new Error('BACKUP_RESTORE_CANCELLED · 工作区恢复已取消，未写入任何数据。')
  }
  const before = localStorage.getItem(WORKBENCH_SESSION_STORAGE_KEY)
  const next: WorkbenchSessionState = JSON.parse(before ?? JSON.stringify(session))
  const recent = copy.records.documents.filter(doc => !doc.type || doc.type === 'mindmap')
  const entry = createWorkspaceEntry(next, { name: copy.name + ' · 副本', kind: 'local' })
  check(next.workspaces.filter(ws => ws.id === entry.id).length === 1)
  next.workspaceStates[entry.id].recentDocs = recent.map(doc => ({
    id: 'mindmap:' + doc.id, kind: 'mindmap', docId: doc.id, title: doc.name,
    workspaceId: entry.id, openedAt: doc.updatedAt,
  }))
  // Reuse the app's DB schema. Never retarget the current page or merge IDs.
  const Database = db.constructor as new (name: string) => typeof db
  const target = new Database('OneLookDB:' + encodeURIComponent(entry.id))
  let created = false
  const added: string[] = []
  target.on('populate', () => { created = true })
  try {
    await target.open()
    check(created)
    await target.transaction('rw', target.tables, async () => {
      for (const name of collections) await target.table(name).bulkAdd(copy.records[name])
    })
    for (const slot of slots) {
      const key = slotKey(entry.id, slot)
      check(localStorage.getItem(key) === null)
      if (copy[slot] !== null) {
        localStorage.setItem(key, JSON.stringify(copy[slot]))
        added.push(key)
      }
    }
    if (options?.signal?.aborted) {
      throw new Error('BACKUP_RESTORE_CANCELLED · 工作区恢复已取消，未写入任何数据。')
    }
    // Only publish the workspace after every indexed record and typed value
    // has succeeded. An intervening update to the directory aborts the import.
    check(localStorage.getItem(WORKBENCH_SESSION_STORAGE_KEY) === before)
    localStorage.setItem(WORKBENCH_SESSION_STORAGE_KEY, JSON.stringify(next))
    return entry
  } catch (error) {
    for (const key of added) localStorage.removeItem(key)
    if (created) await target.delete()
    throw error
  } finally {
    target.close()
  }
}
