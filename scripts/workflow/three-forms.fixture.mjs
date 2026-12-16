// Executable contract for synthetic data only. The two fixed tables live in temporary DBs.
import { fromMapNode, fromTableCell } from '../../packages/unidataset/dist/pointer/constructors.js'
import {
  createMindMapDocument, createMindMapNode, parseUmFile, serializeUmFile,
} from '../../packages/unimap-engine/dist/index.js'

export function selectCell(db, id) {
  const [row] = db.sqlQuery('SELECT id, label FROM terms WHERE id = ?', [id])
  if (!row) throw new Error('Cell not found')
  return {
    pointer: fromTableCell('terms', 'Terms', row.id + ':label', row.label),
    text: row.label,
    kind: 'text',
  }
}

export function emitMap(medium) {
  if (!medium.text?.trim()) throw new Error('A reference alone cannot supply the artifact content')
  const root = createMindMapNode({
    text: medium.text,
    data: {
      nodeKind: 'block',
      typeId: medium.kind,
      pointerRef: { pointerId: medium.pointer.uri, projection: 'card' },
    },
  })
  return serializeUmFile(createMindMapDocument({ name: 'Selection', root }))
}

export function selectNode(raw, id) {
  const { document } = parseUmFile(raw)
  if (document.type !== 'mindmap') throw new Error('Expected a mind map')
  const remaining = [document.root]
  let selected
  while (remaining.length) {
    const node = remaining.pop()
    if (node.id === id) {
      if (selected) throw new Error('Ambiguous node ID')
      selected = node
    }
    remaining.push(...node.children)
  }
  if (!selected) throw new Error('Node not found')
  return {
    pointer: fromMapNode(document.id, id, document.name, selected.text),
    text: selected.text,
    kind: selected.data?.typeId ?? 'text',
  }
}

// Preview is pure. Discarding it requires no compensating write.
export function preview(medium, operation) {
  if (!operation?.trim()) throw new Error('An operation ID is required')
  return Object.freeze({ operation, source: medium.pointer.uri, kind: medium.kind, body: medium.text })
}

export function confirm(destination, { operation, source, kind, body }) {
  return destination.transaction(() => {
    const [previous] = destination.sqlQuery('SELECT * FROM collection WHERE operation = ?', [operation])
    if (previous) {
      if (previous.source !== source || previous.kind !== kind || previous.body !== body) {
        throw new Error('Operation conflict')
      }
      return 'replayed'
    }
    destination.sqlExec(
      'INSERT INTO collection (operation, source, kind, body) VALUES (?, ?, ?, ?)',
      [operation, source, kind, body],
    )
    return 'inserted'
  })
}
