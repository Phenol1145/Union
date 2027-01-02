import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { benchmark, build, checker, checkNode } from './graph-construction-bench.mjs'

test('ordered ports retain repeated uses, reject invalid slots, cycles and mistyped inputs', () => {
  const n = [0, 1, 'int'], b = [1, 2, 'bool']
  // [slot, sourceId, sourceType] for a fixture with node IDs in topological order.
  const check = (op, ports, bad = new Map()) => checkNode(3, op, 'int', ports, bad)
  assert.equal(check('step', [n, b]), undefined)
  assert.equal(check('add', [n, [1, 1, 'int']]), undefined)
  assert.equal(check('step', [n, [0, 2, 'bool']]), 'slot:1')
  assert.equal(check('step', [[0, 2, 'bool'], [1, 1, 'int']]), 'type:0')
  assert.equal(check('step', [n]), 'arity')
  assert.equal(check('step', [n, [1, 3, 'bool']]), 'source:1')
  assert.equal(check('step', [n, [1, 2, null]]), 'source:1')
  assert.equal(check('step', [n, b], new Map([[2, 'result']])), 'dependency:1')
  assert.equal(check('invented', []), 'operator')
  assert.equal(checkNode(3, 'step', 'bool', [n, b], new Map()), 'result')
})

test('indexed and flat lookups agree and invalidation matches fresh diagnostics after each edit', () => {
  const report = benchmark(1025, 3)
  assert.equal(report.nodes, 1025)
  assert.equal(report.ports, 32 * 30 * 2)
  assert.equal(report.lookup.byType.hits, 33)
  assert.equal(report.lookup.byId.hits, 1)
  assert.equal(report.lookup.uses.hits, 8)
  assert.equal(report.local.plan, 'closure')
  assert.equal(report.local.checked, 31)
  assert.equal(report.local.errors, 30)
  assert.equal(report.local.restoredErrors, 0)
  assert.equal(report.fanout.plan, 'full')
  assert.equal(report.fanout.checked, report.nodes)
  assert.equal(report.fanout.errors, 32 * 30)
  assert.equal(report.fanout.restoredErrors, 0)
  for (const metric of Object.values(report.lookup)) {
    assert.ok(metric.indexMs >= 0 && metric.scanMs >= 0 && metric.mapMs >= 0)
  }
  assert.ok(report.json.mapBuildMs >= 0)
  assert.ok(report.json.bytes > 0 && report.sqlite.bytes > 0)
})

test('a deep chain rechecks each descendant once while preserving independent diagnostics', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const length = 16384
  const nodes = [{ id: 0, op: 'input', type: 'int' }]
  const ports = []
  for (let id = 1; id < length; id++) {
    nodes.push({ id, op: 'add', type: 'int' })
    for (const slot of [0, 1]) ports.push({ owner: id, slot, source: id - 1 })
  }
  nodes.push({ id: length, op: 'add', type: 'int' })
  build(db, { nodes, ports })
  // Disable the full-scan fallback to exercise the entire iterative traversal.
  const validate = checker(db, nodes.length, nodes.length)
  const clean = validate.full()
  assert.deepEqual(clean, new Map([[length, 'arity']]))
  db.exec("UPDATE node SET type='bool' WHERE id=0")
  const invalid = validate.recheck(0, new Map(clean))
  assert.equal(invalid.plan, 'closure')
  assert.equal(invalid.checked, length)
  assert.equal(invalid.errors.get(1), 'type:0')
  assert.equal(invalid.errors.get(length - 1), 'dependency:0')
  assert.deepEqual(invalid.errors, validate.full())
  db.exec("UPDATE node SET type='int' WHERE id=0")
  assert.deepEqual(validate.recheck(0, invalid.errors).errors, clean)
})

test('the benchmark has no file arguments and refuses invalid synthetic sizes', () => {
  for (const size of [0, -1, 1.1, Infinity, '/tmp/example']) assert.throws(() => benchmark(size, 3), RangeError)
  assert.throws(() => benchmark(1025, 0), RangeError)
})
