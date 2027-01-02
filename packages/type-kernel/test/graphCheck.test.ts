import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lower, type Signature, type OpenGraph } from '../dist/graph.js'
import { createGraphChecker, type GraphDiagnostic } from '../dist/graphCheck.js'

const pin = { workspace: 'lab', id: 'synthetic', revision: '1' }
const sig = { pin, types: ['A', 'B'], ops: [
  { id: 'id', inputs: ['A'], output: 'A' },
  { id: 'join', inputs: ['A', 'A'], output: 'A' },
  { id: 'mix', inputs: ['A', 'B'], output: 'A' },
  { id: 'flag', inputs: [], output: 'B' },
] } satisfies Signature

function fixture() {
  return {
    signature: { ...pin },
    inputs: [{ id: 'x', type: 'A' }, { id: 'y', type: 'A' }, { id: 'f', type: 'B' }],
    nodes: [
      { id: 'z', op: 'id', args: ['p'] },
      { id: 'p', op: 'join', args: ['a', 'a'] },
      { id: 'a', op: 'mix', args: ['x', 'f'] },
      { id: 'b', op: 'id', args: ['y'] },
    ],
    outputs: [{ source: 'z', type: 'A' }, { source: 'b', type: 'A' }],
  } satisfies OpenGraph
}

function sequence() {
  const checker = createGraphChecker()
  return (graph: OpenGraph, rechecked: number, diagnostics: GraphDiagnostic[] = [], signature: Signature = sig) => {
    const result = checker.check(signature, graph)
    assert.deepEqual(result, {
      ok: !diagnostics.length, diagnostics, rechecked, reused: graph.nodes.length - rechecked,
    })
    if (result.ok) lower(signature, graph)
    else assert.throws(() => lower(signature, graph), { code: diagnostics[0].code })
    return result
  }
}

test('invalidate reverse users on deletion, insertion, rewiring, repeated and reordered slots', () => {
  const check = sequence(), g = fixture()
  check(g, 4)
  check({ ...g, nodes: [...g.nodes].reverse() }, 0)
  const [a] = g.nodes.splice(2, 1)
  check(g, 2, [{ code: 'MISSING', at: 'p', slot: 0 }, { code: 'MISSING', at: 'p', slot: 1 }])
  g.nodes.push(a)
  check(g, 3)
  g.nodes[1].args = ['a', 'b']
  check(g, 2)
  g.nodes[1].args.reverse()
  check(g, 2)
  g.nodes[1].args = ['b', 'b']
  check(g, 2)
  g.nodes[2] = { id: 'b', op: 'flag', args: [] }
  check(g, 3, [{ code: 'TYPE', at: 'p', slot: 0 }, { code: 'TYPE', at: 'p', slot: 1 },
    { code: 'TYPE', at: 'outputs', slot: 1 }])
  // A source key can switch from an application to an input.
  g.nodes.splice(2, 1)
  g.inputs.push({ id: 'b', type: 'A' })
  check(g, 2)
  g.inputs.reverse()
  check(g, 3)
})

test('cache is private and detached from mutable snapshots and returned diagnostics', () => {
  const g = fixture(), check = sequence()
  check(g, 4)
  g.inputs[1].type = 'B'
  const bad = { code: 'TYPE', at: 'b', slot: 0 } as const
  const result = check(g, 1, [bad])
  result.diagnostics[0].at = 'corrupt'
  Reflect.set(result.diagnostics, 'length', 0)
  check(g, 0, [bad])
  g.nodes[2].args.reverse()
  check(g, 3, [{ code: 'TYPE', at: 'a', slot: 0 }, { code: 'TYPE', at: 'a', slot: 1 }, bad])
  g.nodes[2].args.reverse()
  check(g, 3, [bad])
  sequence()(g, 4, [bad])
  g.inputs[1].type = 'A'
  check(g, 1)
})

test('revalidate signature content, pin, global declarations and outputs even on a warm cache', () => {
  const s = structuredClone(sig), g = fixture(), check = sequence()
  check(g, 4, [], s)
  s.ops[2].inputs.reverse()
  check(g, 4, [{ code: 'TYPE', at: 'a', slot: 0 }, { code: 'TYPE', at: 'a', slot: 1 }], s)
  s.ops[2].inputs.reverse()
  check(g, 4, [], s)
  s.pin.revision = g.signature.revision = '2'
  check(g, 4, [], s)
  g.outputs.reverse()
  g.outputs[0].type = 'B'
  check(g, 0, [{ code: 'TYPE', at: 'outputs', slot: 0 }], s)
  g.outputs[0] = { source: '?', type: 'A' }
  check(g, 0, [{ code: 'MISSING', at: 'outputs', slot: 0 }], s)
  g.outputs[0].type = 'ghost'
  check(g, 0, [{ code: 'UNKNOWN_TYPE', at: 'outputs', slot: 0 }], s)
  g.outputs = []
  check(g, 0, [], s)

  const checker = createGraphChecker()
  for (const [signature, graph, code] of [
    [sig, g, 'STALE_SIGNATURE'],
    [s, { ...g, signature: { ...g.signature, workspace: '' } }, 'INVALID_PIN'],
    [{ ...s, ops: [...s.ops, s.ops[0]] }, g, 'DUPLICATE'],
    [{ ...s, types: ['A'] }, g, 'UNKNOWN_TYPE'],
    [s, { ...g, inputs: [...g.inputs, { id: 'z', type: 'A' }] }, 'DUPLICATE'],
    [s, { ...g, nodes: [...g.nodes, g.nodes[2]] }, 'DUPLICATE'],
    [s, { ...g, nodes: [{ id: 'bad\0id', op: 'flag', args: [] }] }, 'INVALID_ID'],
  ] as const) {
    assert.equal(checker.check(s, g).ok, true)
    const result = checker.check(signature, graph)
    assert.equal(result.ok, false)
    assert.equal(result.diagnostics[0].code, code)
    assert.equal(result.rechecked + result.reused, 0)
    assert.throws(() => lower(signature, graph))
    assert.equal(checker.check(s, g).rechecked, 4)
  }
})

test('unobservable nodes still reject malformed slots, unknown operators, arity and cycles', () => {
  const g = fixture(), check = sequence()
  g.outputs = []
  check(g, 4)
  g.nodes[2].args[0] = '\ud800'
  check(g, 3, [{ code: 'INVALID_ID', at: 'a', slot: 0 }])
  g.nodes[2].op = 'unknown'
  check(g, 3, [{ code: 'UNKNOWN_OPERATOR', at: 'a' }])
  g.nodes[2].op = 'id'
  check(g, 3, [{ code: 'ARITY', at: 'a' }])
  g.nodes[2].args = ['z']
  check(g, 3, [{ code: 'CYCLE', at: 'a', slot: 0 }])
  g.nodes[2].args = ['x']
  check(g, 4)
  g.nodes[3].args = ['b']
  check(g, 1, [{ code: 'CYCLE', at: 'b', slot: 0 }])
  check(g, 4, [{ code: 'CYCLE', at: 'b', slot: 0 }])
})

test('seeded edit sequences agree with lower and cold diagnostics, including invalid-to-valid transitions', () => {
  let seed = 17773
  const draw = (n: number) => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return Math.floor(seed / 4294967296 * n)
  }
  const checker = createGraphChecker()
  const g = fixture()
  const keys = ['x', 'y']
  g.nodes = Array.from({ length: 24 }, (_, i) => {
    const id = 'n' + i, args = [keys[draw(keys.length)], keys[draw(keys.length)]]
    keys.push(id)
    return { id, op: 'join', args }
  })
  g.outputs = [{ source: 'n23', type: 'A' }]
  assert.equal(checker.check(sig, g).ok, true)
  for (let i = 0; i < 512; i++) {
    const index = draw(g.nodes.length), node = g.nodes[index], slot = draw(2)
    const choices = keys.slice(0, index + 2).filter(id => id !== node.args[slot])
    node.args[slot] = choices[draw(choices.length)]
    // Independent forward pass over this DAG counts the exact changed cone.
    const changed = new Set([node.id])
    for (const row of g.nodes) if (row.args.some(key => changed.has(key))) changed.add(row.id)
    lower(sig, g)
    const valid = checker.check(sig, g)
    assert.equal(valid.ok, true)
    assert.equal(valid.rechecked, changed.size)

    const bad = structuredClone(g)
    const row = bad.nodes[draw(bad.nodes.length)]
    switch (draw(6)) {
      case 0: row.args[draw(2)] = row.id; break
      case 1: row.args[draw(2)] = 'f'; break
      case 2: row.args[draw(2)] = 'missing'; break
      case 3: row.args.pop(); break
      case 4: row.op = 'unknown'; break
      case 5: bad.outputs[0].source = 'f'; break
    }
    bad.nodes.reverse()
    assert.throws(() => lower(sig, bad))
    const rejected = checker.check(sig, bad)
    assert.equal(rejected.ok, false)
    assert.deepEqual(rejected.diagnostics, createGraphChecker().check(sig, bad).diagnostics)
    assert.equal(checker.check(sig, g).ok, true)
  }
})

test('20k repeated-use chain handles deep reverse propagation and deep cycles iteratively', () => {
  const n = 20000, check = sequence(), g = fixture()
  g.nodes = Array.from({ length: n }, (_, i) => {
    const key = i ? String(i) : 'x'
    return { id: String(i + 1), op: 'join', args: [key, key] }
  }).reverse()
  g.outputs = [{ source: String(n), type: 'A' }]
  check(g, n)
  check(g, 0)
  g.inputs[0].type = 'B'
  check(g, n, [{ code: 'TYPE', at: '1', slot: 0 }, { code: 'TYPE', at: '1', slot: 1 }])
  g.inputs[0].type = 'A'
  check(g, n)
  g.nodes[n - 1].args[0] = String(n)
  check(g, n, [{ code: 'CYCLE', at: '1', slot: 0 }])
})
