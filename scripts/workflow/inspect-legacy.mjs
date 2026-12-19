// Read only raw artifacts and the staged SQLite copy. getUmtConfig(), registry
// constructors and the card listing API can all create defaults in the source.
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { UNIMAP_TYPES_FILE, RESERVED_SORRY_ROLE } from '../../packages/uniengine/dist/unidit/projection.js'
import { parseUmFile } from '../../packages/unimap-engine/dist/codec/um.js'
import { backupLegacy, dbFile, readDatabase, restoreLegacy, scanCopy } from './inspect-legacy-copy.mjs'

export { backupLegacy, restoreLegacy }

const multiplicities = new Set(['1', '?', '*', '+', 'one', 'many'])
const present = value => typeof value === 'string' && value.trim().length > 0

function validType(type) {
  return present(type?.id) && present(type.name) && Array.isArray(type.slots) && type.slots.every(slot =>
    present(slot?.role) && present(slot.label) &&
    (slot.multiplicity === undefined || multiplicities.has(slot.multiplicity)),
  )
}

function semantics(type) {
  return {
    name: type.name, description: type.description,
    slots: type.slots.map(({ role, label, targetType, multiplicity }) => ({
      role, label, targetType, multiplicity: ({ one: '1', many: '*' })[multiplicity] ?? multiplicity,
    })),
  }
}

function summarizeMap(text) {
  const { document } = parseUmFile(text)
  const summary = { unclassified: 0, codeBlocks: 0, typed: 0 }
  if (['flowchart', 'diagram'].includes(document?.type)) return summary
  const stack = [document.root]
  while (stack.length) {
    const node = stack.pop()
    if (!Array.isArray(node?.children)) throw new Error('INVALID_MAP')
    if (node.data?.edgeRole === RESERVED_SORRY_ROLE) summary.unclassified += node.children.length
    if (node.data?.typeId) summary.typed++
    if (node.data?.codeBlock) summary.codeBlocks++
    for (const child of node.children) stack.push(child)
  }
  return summary
}

// The same role or field gets the same alias within a report. Do not print
// paths, free-form text, identifiers, template source, CSS or user data.
function aliases() {
  const groups = new Map()
  return (prefix, value) => {
    if (!present(value)) return null
    if (!groups.has(prefix)) groups.set(prefix, new Map())
    const names = groups.get(prefix)
    if (!names.has(value)) names.set(value, prefix + (names.size + 1))
    return names.get(value)
  }
}

function inspectGraph(db, report, alias, registry) {
  const { nodes } = db.prepare('SELECT count(*) AS nodes FROM nodes').get()
  const entries = db.prepare(`
    SELECT n.id AS owner, e.dst_id, e.order_index, e.props_json AS edge, n.props_json AS parent
    FROM nodes n LEFT JOIN edges e ON n.id = e.src_id AND e.rel_type = 'CONTAINS'
    ORDER BY n.id, e.order_index, e.id
  `)
  const graph = { nodes, contains: 0, positions: [] }
  let previous
  let expected
  let pending
  function checkRoles() {
    for (const role of pending ?? []) {
      report.review.push({ code: 'MISSING_ROLE', owner: previous, role })
    }
  }
  for (const row of entries.iterate()) {
    const owner = alias('N', row.owner)
    if (owner !== previous) {
      checkRoles()
      previous = owner
      expected = 0
      const type = registry.get(alias('T', JSON.parse(row.parent)?.typeId))
      pending = new Set(type?.slots
        .filter(slot => ['1', 'one', '+'].includes(slot.multiplicity))
        .map(slot => slot.role))
    }
    // A typed node without children can still be missing required roles.
    if (row.dst_id === null) continue
    graph.contains++
    const order = Number.isSafeInteger(row.order_index) ? row.order_index : null
    // An overwritten CONTAINS edge can leave a gap. Sparse custom ordering
    // is also legal, so report the evidence without inventing an old role.
    if (order !== expected) {
      report.irreversible.push({ code: 'AMBIGUOUS_POSITION', owner, order })
    }
    expected = order === null ? expected + 1 : order + 1
    const props = JSON.parse(row.edge)
    const role = alias('R', props?.role ?? props?.edgeRole)
    if (role) pending.delete(role)
    graph.positions.push({ owner, role, order, target: alias('N', row.dst_id) })
  }
  checkRoles()
  report.graph = graph
}

export async function inspectLegacy(root) {
  const copy = await scanCopy(root)
  const report = {
    version: 1, catalog: 'missing', artifacts: [], types: [], templates: [], maps: [],
    graph: null, missing: [], review: [], irreversible: [],
  }
  const alias = aliases()
  const definitions = new Map()
  const registry = new Map()
  function addType(type, format, file) {
    const id = alias('T', type.id)
    const shape = semantics(type)
    const previous = definitions.get(id)
    if (previous && !isDeepStrictEqual(previous, shape)) {
      report.review.push({ code: 'TYPE_DIVERGENCE', id, format, file })
    }
    if (!previous) definitions.set(id, shape)
    const roles = new Set()
    const slots = type.slots.map(slot => {
      const role = alias('R', slot.role)
      if (roles.has(role) || slot.role === RESERVED_SORRY_ROLE) {
        report.review.push({ code: 'ROLE_REVIEW', id, role, file })
      }
      roles.add(role)
      return {
        role, multiplicity: slot.multiplicity ?? null, target: alias('T', slot.targetType),
        ankiField: alias('F', slot.ankiField),
      }
    })
    const summary = {
      id, format, file, slots,
      styled: Boolean(type.badgeColor || type.edgeStyle || type.slots.some(s => s.color)),
      projection: Boolean(type.ankiProjection),
    }
    report.types.push(summary)
    if (format === 'registry') registry.set(id, summary)
  }

  for (const path of copy.files) {
    const format = extname(path).slice(1).toLowerCase()
    if (!['ud', 'umt', 'uat', 'um'].includes(format)) continue
    const file = alias('A', path)
    const artifact = { file, format, status: 'ok' }
    report.artifacts.push(artifact)
    const bytes = await readFile(join(copy.root, path))
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (format === 'um') {
        report.maps.push({ file, ...summarizeMap(text) })
        continue
      }
      const data = JSON.parse(text)
      if (data.version !== 1) throw new Error('UNKNOWN_VERSION')
      if (format === 'ud') {
        if (data.kind !== 'unidit.type' || !validType(data)) throw new Error('INVALID_TYPE')
        addType(data, format, file)
      } else if (format === 'umt') {
        if (data.kind !== 'unimap.types' || !Array.isArray(data.types) || !data.types.every(validType)) {
          throw new Error('INVALID_CATALOG')
        }
        for (const type of data.types) addType(type, format, file)
        if (path === UNIMAP_TYPES_FILE) report.catalog = data.types.length ? 'populated' : 'empty'
      } else {
        if (data.kind !== 'unianki.template' || !present(data.id) ||
          !Array.isArray(data.fields) || !data.fields.length || !data.fields.every(present) ||
          !Array.isArray(data.templates) || !data.templates.length ||
          !data.templates.every(t => typeof t?.qfmt === 'string' && typeof t?.afmt === 'string')) {
          throw new Error('INVALID_TEMPLATE')
        }
        const fields = data.fields.map(name => name.trim())
        if (new Set(fields).size !== fields.length) throw new Error('DUPLICATE_FIELD')
        report.templates.push({
          file, source: alias('T', data.sourceTypeId), fields: fields.map(name => alias('F', name)),
          faces: data.templates.length, css: present(data.css), sourceSlots: Object.hasOwn(data, 'sourceSlots'),
        })
      }
    } catch {
      artifact.status = 'damaged'
      if (path === UNIMAP_TYPES_FILE) report.catalog = 'damaged'
      report.review.push({ code: 'DAMAGED_ARTIFACT', file })
    }
  }

  for (const format of ['ud', 'uat', 'um']) {
    if (!report.artifacts.some(file => file.format === format)) report.missing.push(format)
  }
  if (report.catalog === 'missing') report.missing.push('umt')
  if (copy.hasSidecar) {
    report.review.push({ code: 'DATABASE_SIDECAR' })
  } else if (!copy.files.includes(dbFile)) {
    report.missing.push('registry', 'graph')
  } else {
    try {
      await readDatabase(copy, db => {
        const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(t => t.name))
        if (tables.has('unidit_types')) {
          for (const row of db.prepare('SELECT id, name, description, slots_json, anki_projection_json FROM unidit_types ORDER BY id').iterate()) {
            const file = alias('D', row.id)
            try {
              const type = {
                id: row.id, name: row.name, description: row.description ?? undefined,
                slots: JSON.parse(row.slots_json), ankiProjection: JSON.parse(row.anki_projection_json),
              }
              if (!validType(type)) throw new Error('INVALID_TYPE')
              addType(type, 'registry', file)
            } catch {
              report.review.push({ code: 'DAMAGED_REGISTRY_ENTRY', file })
            }
          }
        } else report.missing.push('registry')
        if (tables.has('nodes') && tables.has('edges')) inspectGraph(db, report, alias, registry)
        else report.missing.push('graph')
      })
    } catch {
      report.review.push({ code: 'DAMAGED_DATABASE' })
    }
  }
  for (const template of report.templates) {
    const type = registry.get(template.source)
    const mapped = type?.slots.filter(s => s.ankiField) ?? []
    if (!type || mapped.length !== type.slots.length || mapped.some(s => !template.fields.includes(s.ankiField))) {
      report.review.push({ code: 'FIELD_MAPPING_REVIEW', file: template.file })
    }
  }
  return report
}

if (import.meta.main) {
  try {
    const [mode, root, destination, ...extra] = process.argv.slice(2)
    const action = new Map([['inspect', inspectLegacy], ['backup', backupLegacy], ['restore', restoreLegacy]]).get(mode)
    if (!action || !root || extra.length || (mode === 'inspect') === Boolean(destination)) {
      throw new Error('USAGE')
    }
    console.log(JSON.stringify(await action(root, destination), null, 2))
  } catch (error) {
    const message = error.code ?? error.message
    console.error(/^[A-Z_]+$/.test(message) ? message : 'LEGACY_OPERATION_FAILED')
    process.exitCode = 1
  }
}
