import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createEngineKernels, DbKernel } from '../../packages/uniengine/dist/kernels/index.js'
import { KernelDatasetStore } from '../../packages/uniengine/dist/dataset/store.js'
import { basic, formatBasic, parseBasic, readSelectionMedium, readSnapshot } from '../../packages/unidataset/dist/medium/index.js'
import { compileBlock } from '../../packages/presentation/dist/index.js'
import { fromMapNode, fromTableCell } from '../../packages/unidataset/dist/pointer/constructors.js'
import { makeMapPointerUri, makeTableCellPointerUri, parsePointerUri } from '../../packages/unidataset/dist/pointer/uri.js'
import {
  createMindMapDocument, createMindMapNode, parseUmFile, serializeUmFile,
} from '../../packages/unimap-engine/dist/index.js'

const digest = value => createHash('sha256').update(value).digest('hex')
const isVersion = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const isId = value => typeof value === 'string' && /^[\p{L}\p{N}_-][\p{L}\p{N}_.:-]{0,127}$/u.test(value)

function check(condition, code = 'INVALID_INPUT') {
  if (!condition) throw Object.assign(new Error(code), { code })
}

function fields(input, keys) {
  check(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).length === keys.length && keys.every(key => Object.hasOwn(input, key)))
}

function string(value, max) {
  check(typeof value === 'string' && value.length <= max && value.isWellFormed() && !value.includes('\0'))
  return value
}

function body(text) {
  check(string(text, 32_768).trim())
  return text
}

// Both databases are dedicated to this workflow. A revision changes even for
// changes undone in the same millisecond or made by another SQLite connection.
function revisions(db, table) {
  db.sqlExec('CREATE TABLE IF NOT EXISTS forms_revision (id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL)')
  db.sqlExec('INSERT OR IGNORE INTO forms_revision VALUES (1, lower(hex(randomblob(32))))')
  for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
    db.sqlExec('CREATE TRIGGER IF NOT EXISTS revision_' + event + ' AFTER ' + event + ' ON ' + table +
      ' BEGIN UPDATE forms_revision SET token = lower(hex(randomblob(32))); END')
  }
}

// The allow-list is independent of the visible columns in any individual view.
const publicColumns = new Map([
  ['label', ['名称', 'text']], ['count', ['计数', 'integer']], ['ratio', ['比率', 'number']],
  ['verified', ['已核对', 'boolean']], ['observed', ['观察日期', 'date']], ['missing', ['显式空值', 'null']],
])

// Bridge the persisted selection envelope to the same immutable table block as #37.
// The local table and a detached document have different identities. A source URI
// in a map can never turn an artifact back into an authorized storage selection.
export function pilotSnapshot(input) {
  const medium = readSelectionMedium(input)
  check('value' in medium && isVersion(medium.source?.version), 'INVALID_VALUE')
  const { uri, version } = medium.source
  const pointer = parsePointerUri(uri)
  const { type, value } = medium.value
  let row, column, label, source
  if (pointer.kind === 'table_cell') {
    ;[row, column] = pointer.params.cell.split(':')
    const declaration = publicColumns.get(column)
    check(pointer.containerId === 'terms' && isId(row) && declaration?.[1] === type &&
      uri === makeTableCellPointerUri('terms', row + ':' + column), 'INVALID_VALUE')
    label = declaration[0]
    source = { target: { workspace: 'union-pilot', id: 'terms', revision: version } }
  } else {
    row = pointer.params.node
    check(pointer.kind === 'map_node' && isId(row) && isId(pointer.containerId) &&
      uri === makeMapPointerUri(pointer.containerId, row), 'INVALID_VALUE')
    column = 'text'
    label = '正文'
    source = { artifactDigest: version }
  }
  const schema = { workspace: 'union-pilot', id: 'Table', revision: '1' }
  const scalar = { ...schema, id: type }
  return readSnapshot({
    schema, dependencies: [scalar],
    origin: { ...source, selection: { kind: 'cells', rows: [row], columns: [column] } },
    content: { v: 1, kind: 'block', block: {
      kind: 'table', columns: [{ id: column, label, schema: scalar }],
      rows: [{ id: row, cells: [{ v: 1, kind: 'value', type, value }] }],
    } },
  })
}

function selectionText(medium) {
  const snapshot = pilotSnapshot(medium)
  const block = compileBlock({ kind: 'snapshot', snapshot })
  const { type, value } = block.rows[0].cells[0]
  return formatBasic({ type, value })
}

function seedTerms(store) {
  const now = Date.now()
  store.save('tables', 'terms', {
    meta: {
      id: 'terms', category: 'tables', title: '术语', version: 1, schemaVersion: '1.0.0',
      createdAt: now, updatedAt: now,
    },
    payload: {
      columns: [
        ...Array.from(publicColumns, ([key, [label, type]]) => ({ id: key, key, label, type })),
        { id: 'private', key: 'private', label: '内部备注', type: 'text' },
      ],
      rows: [
        { id: 'r1', cells: { label: '光合作用', count: 0, ratio: 0.125, verified: false, observed: '2024-02-29', missing: null, private: '隐藏备注 A' } },
        { id: 'r2', cells: { label: '细胞呼吸', count: 12, ratio: 0.875, verified: true, observed: '2025-03-01', missing: null, private: '隐藏备注 B' } },
      ],
      views: [{ id: 'public', name: '基础字段', type: 'table', visibleColumns: [...publicColumns.keys()] }],
    },
  }, { skipFileMirror: true })
}

function openSource(directory, seed) {
  const kernels = createEngineKernels({
    dbPath: join(directory, 'source.sqlite'), vaultRoot: join(directory, 'source-vault'),
  })
  const { db } = kernels
  try {
    db.transaction(() => {
      const store = new KernelDatasetStore(kernels)
      revisions(db, 'datasets')
      if (seed && !db.sqlQuery("SELECT 1 FROM datasets WHERE category='tables' AND id='terms'").length) {
        seedTerms(store)
      }
    })
    return kernels
  } catch (error) {
    kernels.dispose()
    throw error
  }
}

// Fixed projection independent of the caller and of any UI column settings.
// Keep the version and selected cell in the same SQLite read snapshot.
function cells(db, query, column = 'label', id = null) {
  check(publicColumns.has(column))
  const path = '$.cells.' + column
  // SQLite -> retains JSON booleans and null. A missing key gives SQL NULL,
  // a distinct state from the four bytes of JSON null.
  const rows = db.sqlQuery(`
    SELECT r.value ->> '$.id' AS id, c.value ->> '$.type' AS kind, v.token,
           r.value -> ? AS literal, json_type(r.value, ?) AS shape
    FROM datasets d, json_each(d.json, '$.payload.rows') r, json_each(d.json, '$.payload.columns') c, forms_revision v
    WHERE d.category = 'tables' AND d.id = 'terms' AND c.value ->> '$.key' = ?
      AND (? IS NULL OR r.value ->> '$.id' = ?)
      AND (literal IS NULL OR instr(CASE WHEN shape='text' THEN r.value ->> ? ELSE literal END, ?) > 0)
    ORDER BY r.key LIMIT 100`, [path, path, column, id, id, path, string(query, 256)])
  return rows.map(({ id, literal, kind, token, shape }) => {
    check(isId(id) && !id.includes(':') && kind === publicColumns.get(column)[1])
    check(shape !== 'object' && shape !== 'array')
    check(literal !== null, 'INVALID_VALUE')
    const value = basic(kind, JSON.parse(literal))
    const text = body(formatBasic(value))
    const version = digest(JSON.stringify([token, id, column, kind]))
    const uri = fromTableCell('terms', '术语', id + ':' + column, text).uri
    const medium = readSelectionMedium({version: 1, value, source: {uri, version}})
    return { id, text, kind, version, medium }
  })
}

function ingest(db, input) {
  fields(input, Object.hasOwn(input ?? {}, 'column') ? ['id', 'version', 'column'] : ['id', 'version'])
  check(isId(input.id) && isVersion(input.version))
  const rows = cells(db, '', input.column, input.id)
  check(rows.length, 'NOT_FOUND')
  check(rows.length === 1)
  const [{ kind, version, medium }] = rows
  check(version === input.version, 'STALE_SOURCE')
  const text = selectionText(medium)
  const source = medium.source.uri
  // Text is the sole editable representation of the payload in a .um. A separate
  // basic type declares how to read it, independent of optional domain templates.
  const root = createMindMapNode({
    text, data: { valueType: medium.value.type, pointerRef: { pointerId: source, projection: 'card' } },
  })
  const raw = serializeUmFile(createMindMapDocument({ name: '选中单元格', root }))
  const parsed = parseUmFile(raw).document.root
  check(parsed.text === text && parsed.data?.valueType === kind && parsed.data?.pointerRef?.pointerId === source)
  check(isDeepStrictEqual(nodeValue(parsed), medium.value))
  return {
    raw, text, source, kind, version, medium, converter: 'union.cell-to-um@2',
    sha256: digest(raw), losses: ['其他记录', '未选列', '隐藏列'],
  }
}

function nodeValue(node, text = node.text) {
  // Legacy typeId values (even "integer") have never guaranteed a typed payload.
  const type = node.data?.valueType === undefined ? 'text' : node.data.valueType
  return parseBasic(type, text)
}

function nodeItem(document, node, version) {
  const value = nodeValue(node)
  const typeId = node.data?.typeId
  const uri = fromMapNode(document.id, node.id, document.name, node.text).uri
  const medium = readSelectionMedium({version: 1, value, source: {uri, version}, ...(typeId && {typeId})})
  return {id: node.id, text: formatBasic(value), kind: typeId ?? value.type, medium}
}

function mapText(raw) {
  const limit = 1024 * 1024
  check(Buffer.byteLength(string(raw, limit)) <= limit)
  return raw
}

function readMap(raw) {
  mapText(raw)
  let file, second
  try {
    file = parseUmFile(raw)
    // The DSL reader gives anonymous nodes random IDs on each parse. Detect
    // just those IDs and derive stable anchors from the artifact and tree order.
    second = raw.trimStart().startsWith('{') ? file.document : parseUmFile(raw).document
  } catch {
    check(false)
  }
  const doc = file.document
  check(file.app === 'Unimap' || file.app === 'OneLook')
  check((doc.type === undefined || doc.type === 'mindmap') && isId(doc.id))
  const inputVersion = digest(raw)
  if (doc.id !== second.id) doc.id = 'doc_' + inputVersion
  const index = new Map()
  const stack = [[doc.root, second.root]]
  while (stack.length) {
    const [node, other] = stack.pop()
    check(isId(node?.id) && Array.isArray(node.children))
    check(node.data?.typeId === undefined || isId(node.data.typeId))
    check(node.data === undefined || (node.data && typeof node.data === 'object' && !Array.isArray(node.data)))
    check(index.size + stack.length + node.children.length < 2048)
    body(node.text)
    nodeValue(node)
    if (node.id !== other.id) {
      node.id = 'node_' + inputVersion + '_' + index.size
      for (const child of node.children) child.parentId = node.id
    }
    check(!index.has(node.id))
    index.set(node.id, node)
    for (let i = node.children.length - 1; i >= 0; i--) stack.push([node.children[i], other.children[i]])
  }
  return { file, index, inputVersion }
}

function selected(raw, nodeId) {
  check(isId(nodeId))
  const { file, index, inputVersion } = readMap(raw)
  const node = index.get(nodeId)
  check(node, 'NOT_FOUND')
  return { file, node, inputVersion }
}

function edit(input) {
  fields(input, ['raw', 'nodeId', 'text'])
  const { file, node } = selected(input.raw, input.nodeId)
  node.text = body(formatBasic(nodeValue(node, string(input.text, 32_768))))
  const { document, app, version } = file
  // Preserve fields not expressible in DSL using the codec's JSON wrapper.
  try {
    if (!input.raw.trimStart().startsWith('{')) {
      const raw = serializeUmFile(document, { app, version })
      if (isDeepStrictEqual(parseUmFile(raw).document, document)) return { raw: mapText(raw) }
    }
    return { raw: mapText(serializeUmFile(document, { app, version, format: 'json' })) }
  } catch {
    check(false)
  }
}

function initTarget(db) {
  db.sqlExec(`CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY, operation TEXT UNIQUE NOT NULL, source TEXT NOT NULL, text TEXT NOT NULL, kind TEXT NOT NULL
  )`)
  // A legacy row has no typed payload. Never guess a number from its rendered text.
  if (!db.sqlQuery('PRAGMA table_info(notes)').some(col => col.name === 'medium_json')) {
    db.sqlExec('ALTER TABLE notes ADD COLUMN medium_json TEXT')
  }
  revisions(db, 'notes')
  // Keep the operation receipt even if a later edit deletes its note.
  db.sqlExec(`CREATE TABLE IF NOT EXISTS forms_operations (
    operation TEXT PRIMARY KEY, request_hash TEXT NOT NULL, input_version TEXT NOT NULL, version TEXT NOT NULL, note_id TEXT
  )`)
  if (!db.sqlQuery('PRAGMA table_info(forms_operations)').some(col => col.name === 'medium_version')) {
    db.sqlExec('ALTER TABLE forms_operations ADD COLUMN medium_version INTEGER NOT NULL DEFAULT 0')
  }
  db.sqlExec(`CREATE TABLE IF NOT EXISTS forms_audit (
    operation TEXT NOT NULL, outcome TEXT NOT NULL, recorded_at INTEGER NOT NULL
  )`)
}

const losses = Object.freeze(['其他节点', '布局', '主题', '原库关联'])
const isOperation = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value)
const targetVersion = db => db.sqlQuery('SELECT token FROM forms_revision')[0].token
const receipt = (db, operation) => db.sqlQuery(
  'SELECT request_hash, version, note_id, medium_version FROM forms_operations WHERE operation = ?', [operation])[0]
const reservation = (db, operation) => db.sqlQuery(
  'SELECT request_hash, version FROM approvals.previews WHERE operation_hash = ?', [digest(operation)])[0]

function fingerprint(plan, schema = 1) {
  const {operation, target, version, intent, inputVersion, source, nodeId, text, kind, medium} = plan
  const fields = [operation, target, version, intent, inputVersion, source, nodeId, text, kind]
  if (schema === 1) fields.push(readSelectionMedium(medium))
  else check(schema === 0 && medium.value?.type === 'text', 'OPERATION_CONFLICT')
  return digest(JSON.stringify(fields))
}

function matches(medium, text, kind, source, inputVersion) {
  return 'value' in medium && medium.source?.uri === source && medium.source.version === inputVersion &&
    (medium.typeId ?? medium.value.type) === kind && formatBasic(medium.value) === text
}

function storedMedium(row) {
  try {
    if (row.medium_version === 0 && row.medium_json === null) {
      return readSelectionMedium({
        version: 1, value: basic('text', row.text), source: {uri: row.source, version: row.input_version},
        ...(row.kind !== 'text' && {typeId: row.kind}),
      })
    }
    if (row.medium_version === 1) return readSelectionMedium(JSON.parse(row.medium_json))
  } catch { /* a damaged receipt must not trigger a replacement write */ }
  check(false, 'OUTCOME_UNKNOWN')
}

// Read the receipt and its exact note in one snapshot. A missing note does
// not erase the receipt or allow another insert under the same operation.
function savedOperation(db, input) {
  fields(input, ['operation'])
  check(isOperation(input.operation))
  return db.sqlQuery(`
    SELECT o.operation, o.request_hash, o.version, o.input_version, o.note_id, o.medium_version, n.medium_json, n.id, n.text, n.kind, n.source
    FROM forms_operations o LEFT JOIN notes n ON n.id=o.note_id AND n.operation=o.operation
    WHERE o.operation=?`, [input.operation])[0]
}

function find(db, input) {
  const row = savedOperation(db, input)
  if (!row?.id) return []
  const { id, operation, source, text, kind } = row
  const {medium} = restore(row)
  return [{ id, operation, source, text, kind, medium }]
}

function restore(row) {
  check(row, 'NOT_FOUND')
  check(row.note_id !== null, 'STALE_TARGET')
  const { id, operation, source, text, kind, version, input_version: inputVersion } = row
  const nodeId = parsePointerUri(source)?.params?.node
  check(id && isId(nodeId) && isVersion(version) && isVersion(inputVersion), 'OUTCOME_UNKNOWN')
  const medium = storedMedium(row)
  check(matches(medium, text, kind, source, inputVersion), 'OUTCOME_UNKNOWN')
  const plan = {
    operation, target: 'notes', intent: 'insert', inputVersion, source, nodeId, text, kind, medium, losses, version,
  }
  check(fingerprint(plan, row.medium_version) === row.request_hash, 'OUTCOME_UNKNOWN')
  return Object.freeze(plan)
}

function preview(db, input) {
  fields(input, ['raw', 'nodeId', 'target', 'operation'])
  const { raw, nodeId, target, operation } = input
  check(isOperation(operation) && target === 'notes')
  const { file: { document }, node, inputVersion } = selected(raw, nodeId)
  const {kind,medium} = nodeItem(document, node, inputVersion)
  const text = selectionText(medium)
  const source = medium.source.uri
  return db.transaction(() => {
    // A completed operation, including a legacy receipt, owns its original version.
    const previous = receipt(db, operation)
    const held = previous ? null : reservation(db, operation)
    const plan = {
      operation, target, intent: 'insert', inputVersion, source, nodeId, text, kind, medium, losses,
      version: previous?.version ?? held?.version ?? targetVersion(db),
    }
    const hash = fingerprint(plan, previous?.medium_version)
    if (previous) {
      check(previous.request_hash === hash, 'OPERATION_CONFLICT')
      check(previous.note_id, 'STALE_TARGET')
    } else if (held) {
      check(held.request_hash === hash, 'OPERATION_CONFLICT')
      check(held.version === targetVersion(db), 'STALE_TARGET')
    } else {
      db.sqlExec('INSERT INTO approvals.previews (operation_hash, request_hash, version) VALUES (?, ?, ?)',
        [digest(operation), hash, plan.version])
    }
    return Object.freeze(plan)
  })
}

function cancel(db, input) {
  fields(input, ['operation'])
  const { operation } = input
  check(isOperation(operation))
  return db.transaction(() => {
    check(!receipt(db, operation), 'OPERATION_CONFLICT')
    // Keep the ID permanently reserved. Even the original input must not reopen it.
    const result = db.sqlExec(
      'UPDATE approvals.previews SET request_hash = NULL WHERE operation_hash = ? AND request_hash IS NOT NULL',
      [digest(operation)])
    check(result.changes, 'NOT_FOUND')
    return { cancelled: true }
  })
}

// The controller owns this snapshot. The wire-level confirmation accepts
// an operation ID only, never a replacement note or a client-supplied plan.
function confirm(db, plan) {
  fields(plan, ['operation', 'target', 'intent', 'inputVersion', 'source', 'nodeId', 'text', 'kind', 'medium', 'losses', 'version'])
  const { operation, target, version, inputVersion, source, nodeId, text, kind } = plan
  check(isOperation(operation) && isId(target) && isVersion(version) && isVersion(inputVersion))
  check(plan.intent === 'insert' && isDeepStrictEqual(plan.losses, losses) && isId(kind) && isId(nodeId))
  const pointer = parsePointerUri(string(source, 4096))
  check(isId(pointer?.containerId) && makeMapPointerUri(pointer.containerId, nodeId) === source)
  body(text)
  const medium = readSelectionMedium(plan.medium)
  // DbKernel uses BEGIN IMMEDIATE. Receipt lookup, version check, insertion,
  // read-back and audit are serialized across separate workers and processes.
  const result = db.transaction(() => {
    const audit = (outcome, value) => {
      db.sqlExec('INSERT INTO forms_audit VALUES (?, ?, ?)', [operation, outcome, Date.now()])
      return value
    }
    const previous = receipt(db, operation)
    const hash = fingerprint(plan, previous?.medium_version)
    if (previous && (previous.request_hash !== hash || previous.version !== version)) {
      return audit('conflict', 'OPERATION_CONFLICT')
    }
    check(target === 'notes')
    check(matches(medium, text, kind, source, inputVersion), 'INVALID_VALUE')
    const payload = previous?.medium_version === 0 ? null : JSON.stringify(medium)
    let id = previous?.note_id
    if (!previous) {
      // Another connection can cancel while a job is queued. Recheck under the write lock.
      const held = reservation(db, operation)
      check(held?.request_hash, 'NOT_FOUND')
      check(held.request_hash === hash && held.version === version, 'OPERATION_CONFLICT')
      id = version === targetVersion(db) ? randomUUID() : null
      if (id) {
        db.sqlExec('INSERT INTO notes (id, operation, source, text, kind, medium_json) VALUES (?, ?, ?, ?, ?, ?)',
          [id, operation, source, text, kind, payload])
      }
      db.sqlExec('INSERT INTO forms_operations (operation,request_hash,input_version,version,note_id,medium_version) VALUES (?, ?, ?, ?, ?, 1)', [operation, hash, inputVersion, version, id])
    }
    if (!id) return audit('stale', 'STALE_TARGET')
    const found = db.sqlQuery('SELECT 1 FROM notes WHERE id=? AND operation=? AND source=? AND text=? AND kind=? AND medium_json IS ?',
      [id, operation, source, text, kind, payload])
    // A failed first read-back must roll back the new note and receipt.
    // On replay retain the original receipt even if its note has disappeared.
    if (!previous) check(found.length, 'OUTCOME_UNKNOWN')
    if (!found.length) return audit('unknown', 'OUTCOME_UNKNOWN')
    return audit(previous ? 'replayed' : 'committed', { id, operation, replayed: Boolean(previous) })
  })
  check(typeof result !== 'string', result)
  return result
}

export function openForms({ directory, seed = false }) {
  check(string(directory, 4096).trim() && typeof seed === 'boolean')
  const db = new DbKernel({ path: join(directory, 'target.sqlite') })
  let source
  try {
    db.transaction(() => initTarget(db))
    // BEGIN IMMEDIATE locks both files. Preview and cancel write only these digests,
    // while confirmation writes only target.sqlite, preserving its single-file atomicity.
    db.sqlExec('ATTACH DATABASE ? AS approvals', [join(directory, 'approvals.sqlite')])
    db.sqlExec(`CREATE TABLE IF NOT EXISTS approvals.previews (
      operation_hash TEXT PRIMARY KEY, request_hash TEXT, version TEXT NOT NULL
    )`)
    if (seed) source = openSource(directory, true)
  } catch (error) {
    db.close()
    throw error
  }
  const sourceDb = () => {
    check(!db.isClosed(), 'UNAVAILABLE')
    return (source ??= openSource(directory, false)).db
  }
  return {
    search: (query, column) => cells(sourceDb(), query, column),
    ingest: input => ingest(sourceDb(), input),
    nodes(raw) {
      const {file,index,inputVersion} = readMap(raw)
      return Array.from(index.values(), node => nodeItem(file.document, node, inputVersion))
    },
    edit,
    preview: input => preview(db, input),
    cancel: input => cancel(db, input),
    confirm: plan => confirm(db, plan),
    find: input => find(db, input),
    recover: input => restore(savedOperation(db, input)),
    lookup: query => db.sqlQuery(`
      SELECT n.id, n.operation, n.source, n.text, n.kind, n.medium_json,
             o.input_version, o.medium_version, o.request_hash, o.version, o.note_id
      FROM notes n LEFT JOIN forms_operations o ON o.operation=n.operation AND o.note_id=n.id
      WHERE instr(n.text, ?) > 0 ORDER BY n.rowid DESC LIMIT 100`, [string(query, 256)]).map(row => {
        const {id,operation,source,text,kind} = row
        // Keep damaged rows discoverable, but never claim a usable value for them.
        try {
          const {medium} = restore(row)
          return {id,operation,source,text,kind,medium}
        } catch { /* report below */ }
        return {id,operation,source,text,kind,integrity:'conflict'}
      }),
    close() {
      source?.dispose()
      db.close()
    },
  }
}
