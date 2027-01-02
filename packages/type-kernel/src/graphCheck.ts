/** Incremental structural checks on complete decoded snapshots, under the same
 * authorization and pure first-order rules as lower. No external cache or change list. */
import { MediumError } from '@uni/unidataset/medium'
import { isGraphId, lower, type OpenGraph, type Signature } from './graph.js'

export type GraphDiagnostic = {
  code: 'STALE_SIGNATURE' | 'INVALID_PIN' | 'INVALID_ID' | 'DUPLICATE' | 'UNKNOWN_TYPE' |
    'UNKNOWN_OPERATOR' | 'ARITY' | 'TYPE' | 'MISSING' | 'CYCLE'
  at: string
  slot?: number
}

export type GraphCheckResult = {
  ok: boolean
  diagnostics: readonly GraphDiagnostic[]
  /** Counts current construction nodes only. Interface checks and indexing are unconditional. */
  rechecked: number
  reused: number
}

type Node = OpenGraph['nodes'][number]
type Row = Node | { position: number; type: string }
type Index = {
  signature: string
  rows: Map<string, Row>
  users: Map<string, string[]>
}
type Cache = Index & { results: Map<string, readonly GraphDiagnostic[]> }

function index(signature: Signature, graph: OpenGraph): Index | GraphDiagnostic {
  // Share pin, signature and input validation with the compiler. No application rows yet.
  try {
    lower(signature, { signature: graph.signature, inputs: graph.inputs, nodes: [], outputs: [] })
  } catch (error) {
    if (error instanceof MediumError) return { code: 'INVALID_PIN', at: 'signature' }
    if (error instanceof Error && 'code' in error && 'at' in error && typeof error.at === 'string')
      return { code: error.code as GraphDiagnostic['code'], at: error.at }
    throw error
  }

  const rows = new Map<string, Row>(), users = new Map<string, string[]>()
  for (const [position, input] of graph.inputs.entries()) rows.set(input.id, { position, type: input.type })
  for (const { id, op, args } of graph.nodes) {
    if (!isGraphId(id)) return { code: 'INVALID_ID', at: 'id' }
    if (rows.has(id)) return { code: 'DUPLICATE', at: id }
    rows.set(id, { id, op, args: [...args] })
    // Keep edges to absent keys too, so introducing a source invalidates its users.
    for (const key of args) {
      const list = users.get(key)
      if (list) list.push(id)
      else users.set(key, [id])
    }
  }
  // Exact ordered content, including same-pin changes. No references into the caller's arrays.
  const { workspace, id, revision } = signature.pin
  const schema = JSON.stringify([workspace, id, revision, [...signature.types],
    signature.ops.map(op => [op.id, [...op.inputs], op.output])])
  return { signature: schema, rows, users }
}

function sameRow(a: Row, b: Row | undefined) {
  if (!b) return false
  if ('position' in a) return 'position' in b && a.position === b.position && a.type === b.type
  return 'op' in b && a.op === b.op && a.args.length === b.args.length &&
    a.args.every((key, slot) => key === b.args[slot])
}

function affected(before: Cache | undefined, after: Index) {
  if (!before || before.signature !== after.signature) return new Set(after.rows.keys())
  const dirty = new Set<string>()
  for (const [key, row] of after.rows) if (!sameRow(row, before.rows.get(key))) dirty.add(key)
  for (const key of before.rows.keys()) if (!after.rows.has(key)) dirty.add(key)
  // Set iteration visits appended keys once. Both snapshots cover the entire graph.
  for (const key of dirty) {
    for (const user of before.users.get(key) ?? []) dirty.add(user)
    for (const user of after.users.get(key) ?? []) dirty.add(user)
  }
  return dirty
}

// The previous cache is acyclic. Any new cycle touches a dirty row, hence all
// its members are dirty by reverse closure. Report an actual back edge and slot.
function cycle(rows: Index['rows'], dirty: Set<string>): GraphDiagnostic | undefined {
  const active = new Set<string>(), done = new Set<string>()
  const stack: { node: Node; slot: number }[] = []
  function enter(node: Node) {
    active.add(node.id)
    stack.push({ node, slot: 0 })
  }
  for (const row of rows.values()) {
    if (!('op' in row) || !dirty.has(row.id) || done.has(row.id)) continue
    enter(row)
    while (stack.length) {
      const frame = stack[stack.length - 1]
      const { id, args } = frame.node
      if (frame.slot === args.length) {
        stack.pop()
        active.delete(id)
        done.add(id)
        continue
      }
      const slot = frame.slot++, key = args[slot]
      if (active.has(key)) return { code: 'CYCLE', at: id, slot }
      if (!dirty.has(key) || done.has(key)) continue
      const source = rows.get(key)
      if (source && 'op' in source) enter(source)
    }
  }
}

function checkSnapshot(signature: Signature, graph: OpenGraph, next: Index, before?: Cache) {
  const ops = new Map(signature.ops.map(op => [op.id, op]))
  const types = new Set(signature.types)
  const dirty = affected(before, next)
  const diagnostics: GraphDiagnostic[] = []
  const results: Cache['results'] = new Map()
  let rechecked = 0

  function port(errors: GraphDiagnostic[], key: string, expected: string, at: string, slot: number) {
    const source = next.rows.get(key)
    if (!isGraphId(key)) errors.push({ code: 'INVALID_ID', at, slot })
    else if (!source) errors.push({ code: 'MISSING', at, slot })
    else {
      const actual = 'op' in source ? ops.get(source.op)?.output : source.type
      // An unknown operator is diagnosed once at its declaration.
      if (actual !== undefined && actual !== expected) errors.push({ code: 'TYPE', at, slot })
    }
  }

  function checkNode({ id: at, op, args }: Node): GraphDiagnostic[] {
    rechecked++
    if (!isGraphId(op)) return [{ code: 'INVALID_ID', at }]
    const decl = ops.get(op)
    if (!decl) return [{ code: 'UNKNOWN_OPERATOR', at }]
    if (args.length !== decl.inputs.length) return [{ code: 'ARITY', at }]
    const errors: GraphDiagnostic[] = []
    for (const [slot, arg] of args.entries()) port(errors, arg, decl.inputs[slot], at, slot)
    return errors
  }

  for (const node of next.rows.values()) {
    if (!('op' in node)) continue
    const hit = dirty.has(node.id) ? undefined : before?.results.get(node.id)
    const errors = hit ?? checkNode(node)
    results.set(node.id, errors)
    for (const error of errors) diagnostics.push({ ...error })
  }
  for (const [slot, output] of graph.outputs.entries()) {
    if (!isGraphId(output.type)) diagnostics.push({ code: 'INVALID_ID', at: 'outputs', slot })
    else if (!types.has(output.type)) diagnostics.push({ code: 'UNKNOWN_TYPE', at: 'outputs', slot })
    else port(diagnostics, output.source, output.type, 'outputs', slot)
  }
  const loop = cycle(next.rows, dirty)
  if (loop) diagnostics.push(loop)
  return {
    cache: loop ? undefined : { ...next, results },
    result: { ok: !diagnostics.length, diagnostics, rechecked, reused: results.size - rechecked },
  }
}

/** Holds one private acyclic snapshot, including local failures. Invalid global
 * declarations abort before node checks. They and cycles discard the cache. */
export function createGraphChecker() {
  let previous: Cache | undefined
  return {
    check(signature: Signature, graph: OpenGraph): GraphCheckResult {
      const next = index(signature, graph)
      if ('code' in next) {
        previous = undefined
        return { ok: false, diagnostics: [next], rechecked: 0, reused: 0 }
      }
      const { cache, result } = checkSnapshot(signature, graph, next, previous)
      previous = cache
      return result
    },
  }
}
