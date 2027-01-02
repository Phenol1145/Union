// Isolated cost model for a single immutable graph revision. No production I/O,
// Lean proof checks, permission checks, or filesystem mirrors are timed here.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'

const width = 32
const signatures = new Map([['add', ['int', 'int']], ['step', ['int', 'bool']]])
const reverseQuery = 'SELECT owner,slot,source FROM port WHERE source=? ORDER BY owner,slot'

// A global flag fans out into all components. Each component also has a local
// integer and flag, a chain of steps, joins, and repeated uses of the same input.
function fixture(size) {
  const nodes = [{ id: 0, op: 'input', type: 'bool' }]
  const ports = []
  for (let id = 1; id < size; id++) {
    const offset = (id - 1) % width
    const base = id - offset
    if (offset < 2) {
      nodes.push({ id, op: 'input', type: offset ? 'bool' : 'int' })
      continue
    }
    const previous = offset === 2 ? base : id - 1
    const second = [base + 1, base, 0, previous][offset % 4]
    nodes.push({ id, op: offset % 2 ? 'add' : 'step', type: 'int' })
    ports.push({ owner: id, slot: 0, source: previous }, { owner: id, slot: 1, source: second })
  }
  return { nodes, ports }
}

// Preserve fixture order and every occurrence, including uses of the same source
// in two slots. The in-memory index retains references into the parsed JSON.
function indexJSON({ nodes, ports }) {
  const byId = new Map(), uses = new Map(), byType = new Map()
  function append(index, key, value) {
    if (!index.has(key)) index.set(key, [])
    index.get(key).push(value)
  }
  for (const n of nodes) {
    byId.set(n.id, n)
    append(byType, n.type, n.id)
  }
  for (const p of ports) append(uses, p.source, p)
  return { byId, uses, byType }
}

export function build(db, graph) {
  db.exec(`
    PRAGMA foreign_keys=ON;
    BEGIN;
    CREATE TABLE node(id INTEGER PRIMARY KEY, op TEXT NOT NULL, type TEXT NOT NULL) STRICT;
    CREATE TABLE port(
      owner INTEGER NOT NULL REFERENCES node(id), slot INTEGER NOT NULL,
      source INTEGER NOT NULL REFERENCES node(id), PRIMARY KEY(owner,slot)
    ) STRICT, WITHOUT ROWID;
  `)
  const node = db.prepare('INSERT INTO node VALUES(?,?,?)')
  const port = db.prepare('INSERT INTO port VALUES(?,?,?)')
  for (const n of graph.nodes) node.run(n.id, n.op, n.type)
  for (const p of graph.ports) port.run(p.owner, p.slot, p.source)
  db.exec(`
    CREATE INDEX by_source ON port(source,owner,slot);
    CREATE INDEX by_type ON node(type,id);
    COMMIT;
  `)
}

// The fixture assigns IDs in topological order. A general store must track
// topological order separately. Keep one deterministic diagnostic per bad node.
export function checkNode(id, op, type, ports, errors) {
  const input = op === 'input'
  const args = input ? [] : signatures.get(op)
  if (!args) return 'operator'
  if (type !== 'int' && !(input && type === 'bool')) return 'result'
  if (args.length !== ports.length) return 'arity'
  for (const [index, expected] of args.entries()) {
    const [slot, source, actual] = ports[index]
    if (slot !== index) return 'slot:' + index
    if (actual === null || source >= id) return 'source:' + index
    if (actual !== expected) return 'type:' + index
    if (errors.has(source)) return 'dependency:' + index
  }
}

export function checker(db, size, maxDirty = Math.floor(size / 5)) {
  const uses = db.prepare(reverseQuery)
  // Join once for a full pass. Use the same checks on indexed slices in the local pass.
  const query = `
    SELECT n.id,n.op,n.type,p.slot,p.source,s.type FROM node n
    LEFT JOIN port p ON p.owner=n.id LEFT JOIN node s ON s.id=p.source`
  const all = db.prepare(query + ' ORDER BY n.id,p.slot')
  const one = db.prepare(query + ' WHERE n.id=? ORDER BY p.slot')
  all.setReturnArrays(true)
  one.setReturnArrays(true)
  function check(rows, errors) {
    let id, op, type, ports
    function finish() {
      const reason = checkNode(id, op, type, ports, errors)
      if (reason) errors.set(id, reason)
      else errors.delete(id)
    }
    for (const [owner, name, result, slot, source, actual] of rows) {
      if (id !== owner) {
        if (id !== undefined) finish()
        id = owner
        op = name
        type = result
        ports = []
      }
      if (slot !== null) ports.push([slot, source, actual])
    }
    if (id !== undefined) finish()
  }

  function full() {
    const errors = new Map()
    check(all.iterate(), errors)
    return errors
  }

  // Conservative transitive invalidation. Switch to a full pass once the
  // discovered closure exceeds 20% of all nodes. This is an experiment setting,
  // not a tuned production threshold. No recursive JS stack for a deep graph.
  function recheck(root, errors) {
    const dirty = new Set([root])
    for (const source of dirty) {
      for (const { owner } of uses.iterate(source)) {
        dirty.add(owner)
        if (dirty.size > maxDirty) return { plan: 'full', checked: size, errors: full() }
      }
    }
    for (const id of [...dirty].sort((a, b) => a - b)) check(one.iterate(id), errors)
    return { plan: 'closure', checked: dirty.size, errors }
  }
  return { full, recheck }
}

const round = ms => Number(ms.toFixed(6))

function measure(fn, rounds) {
  fn() // Warm the JS and SQLite caches before collecting measurements.
  const times = []
  let result
  for (let i = 0; i < rounds; i++) {
    const start = performance.now()
    result = fn()
    times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  return { result, ms: round((times[(rounds - 1) >> 1] + times[rounds >> 1]) / 2) }
}

function compare(scan, inMemory, indexed, rounds) {
  const flat = measure(scan, rounds)
  const map = measure(inMemory, rounds)
  const sql = measure(indexed, rounds)
  assert.deepEqual(map.result, flat.result)
  // node:sqlite returns records without Object.prototype.
  assert.deepEqual(sql.result.map(row => ({ ...row })), flat.result)
  return { hits: flat.result.length, scanMs: flat.ms, mapMs: map.ms, indexMs: sql.ms }
}

// Both validators read the same uncommitted type edit. Roll it back and run
// invalidation again against the previous errors to test diagnostic removal.
function edit(db, validate, root, rounds) {
  const clean = validate.full()
  assert.equal(clean.size, 0)
  db.exec('BEGIN')
  let baseline, local
  try {
    const changed = db.prepare("UPDATE node SET type=? WHERE id=? AND op='input'")
    assert.equal(changed.run(root === 0 ? 'int' : 'bool', root).changes, 1)
    baseline = measure(validate.full, rounds)
    local = measure(() => validate.recheck(root, new Map(clean)), rounds)
    assert.ok(baseline.result.size > 0)
    assert.deepEqual(local.result.errors, baseline.result)
  } finally {
    db.exec('ROLLBACK')
  }
  const { plan, checked, errors } = local.result
  const count = errors.size
  const restored = validate.recheck(root, errors)
  assert.deepEqual(restored.errors, validate.full())
  assert.deepEqual(restored.errors, clean)
  return {
    root, plan, checked, errors: count, restoredErrors: restored.errors.size,
    fullMs: baseline.ms, incrementalMs: local.ms,
  }
}

export function benchmark(size, rounds = 5) {
  if (!Number.isSafeInteger(size) || size < 257 || size > 1_000_000 ||
      !Number.isSafeInteger(rounds) || rounds < 1 || rounds > 99) throw new RangeError('Invalid size or rounds')
  const dir = mkdtempSync(join(tmpdir(), 'union-construction-'))
  let db
  try {
    const file = join(dir, 'fixture.json')
    const path = join(dir, 'indexed.sqlite')
    const graph = fixture(size)
    const root = 1 + Math.floor(size / (2 * width)) * width
    const jsonStart = performance.now()
    writeFileSync(file, JSON.stringify(graph), { flush: true })
    const json = { bytes: statSync(file).size, buildMs: round(performance.now() - jsonStart) }
    const start = performance.now()
    db = new DatabaseSync(path)
    build(db, graph)
    const sqlite = { bytes: statSync(path).size, buildMs: round(performance.now() - start) }

    // A warm in-memory array scan and reading/parsing an entire file are
    // different costs. Do not attribute parsing overhead to every JSON lookup.
    const loaded = measure(() => JSON.parse(readFileSync(file, 'utf8')), rounds)
    json.readParseMs = loaded.ms
    const { nodes, ports } = loaded.result
    const { result: map, ms: mapBuildMs } = measure(() => indexJSON(loaded.result), rounds)
    json.mapBuildMs = mapBuildMs
    const node = db.prepare('SELECT id,op,type FROM node WHERE id=?')
    const uses = db.prepare(reverseQuery)
    const typed = db.prepare('SELECT id FROM node WHERE type=? ORDER BY id')
    // Return a fresh result list in each case. Parsed rows can be shared in JS,
    // whereas SQLite materializes rows on each call.
    const lookup = {
      byId: compare(() => [nodes.find(n => n.id === root)],
        () => [map.byId.get(root)], () => node.all(root), rounds),
      uses: compare(() => ports.filter(p => p.source === root),
        () => map.uses.get(root).slice(), () => uses.all(root), rounds),
      byType: compare(() => nodes.filter(n => n.type === 'bool').map(n => ({ id: n.id })),
        () => map.byType.get('bool').map(id => ({ id })), () => typed.all('bool'), rounds),
    }
    const validate = checker(db, size)
    return {
      nodes: size, ports: ports.length, json, sqlite, lookup,
      local: edit(db, validate, root, rounds),
      fanout: edit(db, validate, 0, rounds),
    }
  } finally {
    db?.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const [sizes = '10000,100000', count = '5', ...extra] = process.argv.slice(2)
  if (extra.length) throw new Error('Usage: graph-construction-bench.mjs [size,size,...] [rounds]')
  const rounds = Number(count)
  console.log(JSON.stringify({
    node: process.version, sqlite: process.versions.sqlite, platform: process.platform, arch: process.arch,
    rounds, method: 'synthetic DAG, warm medians except one-time disk builds, structural checks only',
    results: sizes.split(',').map(size => benchmark(Number(size), rounds)),
  }, null, 2))
}
