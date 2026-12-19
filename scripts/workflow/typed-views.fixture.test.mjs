import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import input from '../../docs/superpowers/specs/typed-views/measurement.json' with { type: 'json' }
import * as dataset from '../../packages/unidataset/dist/index.js'
import { buildTypedViewsFixture } from './typed-views.fixture.mjs'

test('选择固定到 M1 的修订，别名改指同值对象仍能区分身份', () => {
  assert.deepEqual(input.selection.measurement, { id: 'M1', revision: '1' })
  const { graph, snapshots } = buildTypedViewsFixture()
  const [first] = graph.candidates
  assert.deepEqual(first.target, { workspace: 'sample', id: 'M1', revision: '1' })
  assert.equal(graph.alias.name, 'current-measurement')
  assert.deepEqual(graph.alias.before, first.target)
  assert.deepEqual(graph.alias.after, graph.sameValue.target)
  assert.notEqual(graph.alias.after.id, first.target.id)
  assert.deepEqual(graph.sameValue.crystal, first.crystal)
  assert.equal(graph.sameValue.hundredths, first.hundredths)
  assert.deepEqual(snapshots.measurement.origin.target, first.target)
})

test('模拟别名重绑与候选升级不会修改已选快照', () => {
  const { graph, snapshots } = buildTypedViewsFixture()
  graph.alias.before.id = graph.alias.after.id
  graph.candidates[0].crystal.revision = '3'
  assert.equal(snapshots.measurement.origin.target.id, 'M1')
  assert.equal(snapshots.measurement.dependencies[0].revision, '2')
})

test('为校验器保留错版、越界和待填目标，展示快照只含选中的测量', () => {
  const { graph, draft, snapshots } = buildTypedViewsFixture()
  assert.deepEqual(graph.candidates.map(c => c.target.id), input.expected.visibleForCrystal)
  const [current, old, outOfRange] = graph.candidates
  assert.deepEqual(current.crystal, { workspace: 'sample', id: '7', revision: '2' })
  assert.deepEqual(graph.crystal, current.crystal)
  assert.deepEqual(graph.rangeInclusive, [-18000, 18000])
  assert.equal(current.hundredths, -4500)
  assert.equal(old.crystal.revision, '1')
  assert.equal(outOfRange.hundredths, 18100)
  assert.equal(draft.kind, 'hole')
  assert.deepEqual(draft.path, ['measurement'])
  assert.deepEqual(draft.expected, snapshots.measurement.schema)
  assert.deepEqual(snapshots.measurement.dependencies, [current.crystal])
  assert.doesNotMatch(JSON.stringify(snapshots), /"M[2345]"|18100|diagnostics|accepted/)
})

test('两个字段可固定到同一对象，重复原子角色保留顺序和各自位置', () => {
  const { graph, snapshots } = buildTypedViewsFixture()
  const [a, b] = graph.pair.fields
  assert.deepEqual([a.roleId, b.roleId], ['reference', 'current'])
  assert.notEqual(a.occurrenceId, b.occurrenceId)
  assert.equal(a.input.kind, 'ref')
  assert.deepEqual(a.input, b.input)
  assert.deepEqual(a.input.target, snapshots.measurement.origin.target)
  const fields = snapshots.measurement.content.fields
  const atoms = fields.filter(f => f.roleId === 'atom')
  assert.deepEqual(atoms.map(f => f.order), [0, 1, 2, 3])
  assert.equal(new Set(atoms.map(f => f.occurrenceId)).size, 4)
  assert.deepEqual(atoms.map(f => f.input.value), ['A', 'B', 'C', 'D'])
  assert.deepEqual(fields.find(f => f.roleId === 'hundredths').input,
    { v: 1, kind: 'value', type: 'integer', value: -4500 })
  assert.equal(fields.find(f => f.roleId === 'unit').input.value, '0.01 degree')
})

test('同名列依所选 ID 排序，区分数值和文本，源码空行与尾换行无损', () => {
  const { snapshots } = buildTypedViewsFixture()
  const { columns, rows } = snapshots.table.content.block
  assert.deepEqual(columns.map(c => [c.id, c.label]), [['k2', '编号'], ['k1', '编号']])
  assert.deepEqual(snapshots.table.origin.selection, { kind: 'cells', rows: ['r1'], columns: ['k2', 'k1'] })
  assert.deepEqual(rows[0].cells.map(c => c.value), input.table.expectedCells)
  assert.deepEqual(rows[0].cells.map(c => c.type), ['integer', 'text'])
  assert.equal(snapshots.code.content.block.language, 'text')
  assert.equal(snapshots.code.content.block.source, '  A\r\n\r\nB\r\n')
})

test('跨进程 JSON 无未选晶体、隐藏列或预期答案，图输入与快照均可直接读取', () => {
  const cli = fileURLToPath(new URL('./typed-views.fixture.mjs', import.meta.url))
  const raw = execFileSync(process.execPath, [cli], { encoding: 'utf8' })
  assert.doesNotMatch(raw, /HIDDEN_CELL_SENTINEL|"k3"|内部|"M4"|"expectedCells"|"accepted"/)
  const data = JSON.parse(raw)
  assert.deepEqual(data, buildTypedViewsFixture())
  assert.deepEqual(dataset.readMedium(data.graph.pair), data.graph.pair)
  assert.deepEqual(dataset.readMedium(data.draft), data.draft)
  for (const snapshot of Object.values(data.snapshots)) {
    assert.deepEqual(dataset.readSnapshot(snapshot), snapshot)
  }
})
