// Synthetic contract only. Callers supply a disposable DbKernel and pre-acquired content.
import { createHash, randomUUID } from 'node:crypto'
import { readSnapshot } from '../../packages/unidataset/dist/medium/index.js'
import { PointerKernel } from '../../packages/uniengine/dist/kernels/pointer/index.js'
import {
  createMindMapDocument, createMindMapNode, serializeUmFile,
} from '../../packages/unimap-engine/dist/index.js'
import { selectNode } from './three-forms.fixture.mjs'

const pin = (id, revision = 1) => ({ workspace: 'sample', id, revision: String(revision) })
const digest = text => createHash('sha256').update(text).digest('hex')

// This example promises nonempty text. SQLite TEXT may truncate at a NUL.
function validText(input) {
  return typeof input === 'string' && input.trim() !== '' && !input.includes('\0') && input.isWellFormed()
}

function value(text) {
  if (!validText(text)) throw new Error('Expected non-empty text')
  return { v: 1, kind: 'value', type: 'text', value: text }
}

function rebuildIndex(db) {
  db.sqlExec('DELETE FROM resource_index')
  db.sqlExec(`INSERT INTO resource_index
    SELECT id, revision, kind, title || char(10) || body FROM resources`)
}

function extract(db, row, fields) {
  // Each cell and record field names one immutable value revision.
  const graph = new PointerKernel(db)
  const record = pin(randomUUID())
  const table = pin(randomUUID())
  const values = fields.map(key => ({ pin: pin(randomUUID()), expectedHead: null, content: value(row[key]) }))
  const cells = values.map(({ pin: target }) => ({ v: 1, kind: 'ref', target, selection: { kind: 'object' } }))
  const columns = fields.map(id => ({ id, label: id, schema: pin('text') }))
  graph.composeTyped([...values, {
    pin: record, expectedHead: null, content: {
      v: 1, kind: 'record', schema: pin('Excerpt'),
      fields: fields.map((id, order) => ({ occurrenceId: id, roleId: id, order, input: cells[order] })),
    },
  }, {
    pin: table, expectedHead: null, content: {
      v: 1, kind: 'block', block: { kind: 'table', columns, rows: [{ id: row.id, cells }] },
    },
  }])
  const content = graph.typed.read(table)
  const selected = content.block.rows[0]
  selected.cells = selected.cells.map(ref => graph.typed.read(ref.target))
  const snapshot = readSnapshot({
    origin: { target: pin(row.id, row.revision), selection: { kind: 'cells', rows: [row.id], columns: fields } },
    schema: pin('Table'), content, dependencies: [record, table],
  })
  return { record, table, snapshot }
}

function publish({ columns, rows }) {
  const children = rows[0].cells.map(({ type, value }, i) =>
    createMindMapNode({ id: columns[i].id, text: value, data: { nodeKind: 'block', typeId: type } }))
  const root = createMindMapNode({ text: '选定摘录', children })
  return serializeUmFile(createMindMapDocument({ name: '摘录', root }))
}

export function createStore(db, grants, seed = []) {
  db.sqlExec(`CREATE TABLE IF NOT EXISTS resources (
    id TEXT PRIMARY KEY, revision INTEGER NOT NULL, kind TEXT, locator TEXT,
    title TEXT, body TEXT NOT NULL, private_note TEXT, origin TEXT)`)
  db.sqlExec('CREATE TABLE IF NOT EXISTS resource_index (id TEXT PRIMARY KEY, revision INTEGER, kind TEXT, searchable TEXT)')
  db.sqlExec('CREATE TABLE IF NOT EXISTS receipts (operation TEXT PRIMARY KEY, fingerprint TEXT, revision INTEGER)')
  if (seed.length) db.transaction(() => {
    for (const r of seed) {
      db.sqlExec('INSERT INTO resources VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
        [r.id, r.revision, r.kind, r.locator, r.title, r.body, r.privateNote])
    }
    rebuildIndex(db)
  })

  function search(query) {
    return db.sqlQuery('SELECT id, revision, kind FROM resource_index WHERE instr(searchable, ?) > 0 ORDER BY id', [query])
      .filter(hit => grants.read.has(hit.id)).map(hit => ({ ...hit }))
  }

  function select({ id, revision }, fields) {
    if (!Array.isArray(fields) || !fields.length || new Set(fields).size !== fields.length ||
        !fields.every(key => key === 'title' || key === 'body')) throw new Error('Invalid selection')
    function read() {
      if (!grants.read.has(id)) throw new Error('Read denied')
      const [row] = db.sqlQuery(`SELECT id, revision, title, body FROM resources
        JOIN resource_index USING (id, revision) WHERE id = ? AND revision = ?`, [id, revision])
      if (!row) throw new Error('Missing or stale selection')
      return row
    }
    const { record, table, snapshot } = db.transaction(() => extract(db, read(), fields))
    return {
      record, table, snapshot,
      publish() {
        read()
        if (!grants.export.has(id)) throw new Error('Export denied')
        return publish(snapshot.content.block)
      },
    }
  }

  function preview(raw, { node, operation, target, expectedRevision }) {
    function authorize() {
      if (!grants.write.has(target)) throw new Error('Write denied')
    }
    authorize()
    if (!validText(operation)) throw new Error('Invalid operation ID')
    if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) {
      throw new Error('Invalid expected revision')
    }
    const { text, kind, pointer } = selectNode(raw, node)
    if (kind !== 'text') throw new Error('Only text nodes are supported')
    const snapshot = readSnapshot({
      origin: { artifactDigest: digest(raw), selection: { kind: 'object' } },
      schema: pin('text'), content: value(text), dependencies: [],
    })
    const origin = JSON.stringify({ ...snapshot.origin, node: pointer.uri })
    const fingerprint = digest(JSON.stringify([target, expectedRevision, origin, snapshot.content]))
    let cancelled = false
    function confirm() {
      if (cancelled) throw new Error('Preview cancelled')
      authorize()
      return db.transaction(() => {
        const [prior] = db.sqlQuery('SELECT * FROM receipts WHERE operation = ?', [operation])
        if (prior) {
          if (prior.fingerprint !== fingerprint) throw new Error('Operation conflict')
          return { operation, target, revision: prior.revision }
        }
        const [current] = db.sqlQuery('SELECT revision FROM resources WHERE id = ?', [target])
        if ((current?.revision ?? null) !== expectedRevision) throw new Error('Version conflict')
        const revision = (expectedRevision ?? 0) + 1
        db.sqlExec(`INSERT INTO resources (id, revision, kind, locator, title, body, origin)
          VALUES (?, ?, 'text', ?, '', ?, ?) ON CONFLICT(id) DO UPDATE SET
          revision = excluded.revision, body = excluded.body, origin = excluded.origin`,
          [target, revision, target, snapshot.content.value, origin])
        rebuildIndex(db)
        db.sqlExec('INSERT INTO receipts VALUES (?, ?, ?)', [operation, fingerprint, revision])
        const [verified] = db.sqlQuery(`SELECT 1 FROM resources
          JOIN resource_index USING (id, revision)
          JOIN receipts USING (revision)
          WHERE id = ? AND revision = ? AND body = ? AND origin = ? AND instr(searchable, body) > 0
            AND operation = ? AND fingerprint = ?`, [target, revision, text, origin, operation, fingerprint])
        if (!verified) throw new Error('Resource or index readback failed')
        return { operation, target, revision }
      })
    }
    return Object.freeze({ target, expectedRevision, operation, snapshot, confirm, cancel() { cancelled = true } })
  }

  return { search, select, preview }
}
