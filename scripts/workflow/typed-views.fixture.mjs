// Shared synthetic inputs for GraphDB, Lean and Vue. Components receive only snapshots.*.content.
// Expected outcomes and the unselected cells remain in the source fixture.
import source from '../../docs/superpowers/specs/typed-views/measurement.json' with { type: 'json' }

const pin = (id, revision = '1') => ({ workspace: source.selection.workspace, id, revision })
const value = (type, raw) => ({ v: 1, kind: 'value', type, value: raw })
const candidate = item => ({
  target: pin(item.id, item.revision),
  crystal: pin(item.crystal, item.crystalRevision),
  hundredths: item.hundredths,
})

function measurementSnapshot(selected) {
  const schema = pin('Torsion')
  const inputs = [
    ...source.selection.atoms.map(atom => ['atom', value('text', atom)]),
    ['hundredths', value('integer', selected.hundredths)],
    ['unit', value('text', source.selection.unit)],
  ]
  const fields = inputs.map(([roleId, input], order) => ({
    occurrenceId: 'field-' + order, roleId, order, input,
  }))
  return {
    schema,
    origin: { target: { ...selected.target }, selection: { kind: 'object' } },
    dependencies: [{ ...selected.crystal }],
    content: { v: 1, kind: 'record', schema, fields },
  }
}

// I1 seeds every crystal before the gateway filters by role, permission and target.
export function buildPilotInputs() {
  const candidates = source.candidates.map(item => measurementSnapshot(candidate(item)))
  const twin = measurementSnapshot(candidate(source.sameValue))
  const selected = candidates.find(item => item.origin.target.id === source.selection.measurement.id)
  const replacement = measurementSnapshot({
    target: { ...selected.origin.target, revision: '2' },
    crystal: selected.dependencies[0],
    hundredths: 1234,
  })
  return { candidates, twin, replacement }
}

function tableSnapshot() {
  const { columns, types, row, selectedColumns } = source.table
  const cells = selectedColumns.map(id => {
    const index = columns.findIndex(([key]) => key === id)
    const [, label] = columns[index]
    const type = types[id]
    return { column: { id, label, schema: pin(type) }, input: value(type, row[index]) }
  })
  const selection = { kind: 'cells', rows: ['r1'], columns: [...selectedColumns] }
  const block = {
    kind: 'table',
    columns: cells.map(c => c.column),
    rows: [{ id: 'r1', cells: cells.map(c => c.input) }],
  }
  return {
    schema: pin('Table'),
    origin: { target: pin('sample-table'), selection },
    dependencies: block.columns.map(column => column.schema),
    content: { v: 1, kind: 'block', block },
  }
}

export function buildTypedViewsFixture() {
  const { measurement, crystal, rangeInclusive } = source.selection
  const candidates = source.candidates.filter(item => item.crystal === crystal.id).map(candidate)
  const selected = candidates.find(({ target }) =>
    target.id === measurement.id && target.revision === measurement.revision)
  if (!selected) throw new Error('The selected fixture revision is missing')

  const fields = source.pair.map(({ occurrenceId, roleId, order, target }) => ({
    occurrenceId, roleId, order,
    input: { v: 1, kind: 'ref', target: pin(...target.split('@')), selection: { kind: 'object' } },
  }))
  const sameValue = candidate(source.sameValue)
  const { language, source: code } = source.code
  return {
    fixture: source.fixture,
    graph: {
      crystal: pin(crystal.id, crystal.revision),
      rangeInclusive: [...rangeInclusive],
      candidates,
      pair: { v: 1, kind: 'record', schema: pin('Pair'), fields },
      sameValue,
      alias: { name: source.alias, before: { ...selected.target }, after: { ...sameValue.target } },
    },
    draft: { v: 1, kind: 'hole', expected: pin('Torsion'), path: ['measurement'] },
    snapshots: {
      measurement: measurementSnapshot(selected),
      table: tableSnapshot(),
      code: {
        schema: pin('Code'),
        origin: { target: pin('sample-code'), selection: { kind: 'object' } },
        dependencies: [],
        content: { v: 1, kind: 'block', block: { kind: 'code', language, source: code } },
      },
    },
  }
}

if (import.meta.main) console.log(JSON.stringify(buildTypedViewsFixture()))
