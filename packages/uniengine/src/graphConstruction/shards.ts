import { createHash } from 'node:crypto'
import { isGraphId, lower, type OpenGraph, type Signature } from '@uni/type-kernel/graph'
import { readPin, type Pin } from '@uni/unidataset/medium'

export type GraphShardRead = (digest: string) => string | undefined | Promise<string | undefined>
type Range = { first: string; last: string; count: number; digest: string }
type Input = OpenGraph['inputs'][number]
type Node = OpenGraph['nodes'][number]

const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const isDigest = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const isIndex = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0

function signatureHash(sig: Signature) {
  return hash(JSON.stringify([readPin(sig.pin), sig.types, sig.ops.map(op => [op.id, op.inputs, op.output])]))
}

/** The host resolves and authorizes both pins. The manifest pins this graph revision
 * while identical node chunks can be reused across revisions of the same graph. */
export function encodeGraphShards(signature: Signature, pin: Pin, graph: OpenGraph, shardSize = 256):
    { manifestDigest: string; blobs: ReadonlyMap<string, string> } {
  if (!Number.isSafeInteger(shardSize) || shardSize < 1) throw new RangeError('Invalid shard size')
  pin = readPin(pin)
  lower(signature, graph)
  if (pin.workspace !== signature.pin.workspace)
    throw Object.assign(new Error('WORKSPACE_MISMATCH'), { code: 'WORKSPACE_MISMATCH' })

  const blobs = new Map<string, string>()
  function put(value: unknown) {
    const text = JSON.stringify(value)
    const digest = hash(text)
    blobs.set(digest, text)
    return digest
  }
  const signatureDigest = signatureHash(signature)
  const ranges: Range[] = []
  // UTF-16 code unit order, independent of the host locale and of the DAG schedule.
  const sorted = graph.nodes.map(({id, op, args}, index) => ({index, id, op, args}))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  for (let i = 0; i < sorted.length; i += shardSize) {
    const rows = sorted.slice(i, i + shardSize)
    const digest = put({kind: 'graph-nodes', v: 1, workspace: pin.workspace, id: pin.id, signatureDigest, rows})
    ranges.push({first: rows[0].id, last: rows[rows.length - 1].id, count: rows.length, digest})
  }
  const manifestDigest = put({
    kind: 'graph-manifest', v: 1, pin, signature: readPin(graph.signature), signatureDigest,
    inputs: graph.inputs.map(({id, type}) => ({id, type})),
    outputs: graph.outputs.map(({source, type}) => ({source, type})),
    nodeCount: sorted.length, ranges,
  })
  return {manifestDigest, blobs}
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new TypeError('Invalid graph shard')
}

function fail(code: 'MISSING_SHARD' | 'CORRUPT_SHARD', digest: string, cause?: unknown): never {
  throw Object.assign(new Error(code, {cause}), {code, digest})
}

// Provider errors (e.g. authorization or I/O failures) must propagate unchanged.
async function load<T>(read: GraphShardRead, digest: string, decode: (obj: Record<string, unknown>) => T) {
  if (!isDigest(digest)) fail('CORRUPT_SHARD', digest)
  const text = await read(digest)
  if (text === undefined) fail('MISSING_SHARD', digest)
  if (typeof text !== 'string' || /[\uD800-\uDFFF]/u.test(text) || hash(text) !== digest)
    fail('CORRUPT_SHARD', digest)
  try {
    const obj = JSON.parse(text)
    check(obj && typeof obj === 'object' && !Array.isArray(obj))
    return decode(obj)
  } catch (cause) {
    fail('CORRUPT_SHARD', digest, cause)
  }
}

function samePin(raw: unknown, expected: Pin) {
  const pin = readPin(raw)
  return pin.workspace === expected.workspace && pin.id === expected.id && pin.revision === expected.revision
}

/** Open one authorized, trusted manifest digest. A point read checks local integrity
 * only. snapshot() checks all cross-shard dependencies and re-runs lower. */
export async function openGraphShards(signature: Signature, pin: Pin, manifestDigest: string, read: GraphShardRead) {
  pin = Object.freeze(readPin(pin))
  signature = structuredClone(signature)
  const sigPin = Object.freeze(readPin(signature.pin))
  const signatureDigest = signatureHash(signature)
  const types = new Set(signature.types)
  const arities = new Map(signature.ops.map(op => [op.id, op.inputs.length]))
  const ports = new Map<string, Input>()
  const {inputs, outputs, ranges, nodeCount} = await load(read, manifestDigest, m => {
    check(m.kind === 'graph-manifest' && m.v === 1 && samePin(m.pin, pin) && samePin(m.signature, sigPin))
    check(pin.workspace === sigPin.workspace && m.signatureDigest === signatureDigest)
    check(Array.isArray(m.inputs) && Array.isArray(m.outputs) && Array.isArray(m.ranges))
    const inputs = m.inputs.map(({id, type}): Input => {
      check(isGraphId(id) && !ports.has(id) && types.has(type))
      const input = Object.freeze({id, type})
      ports.set(id, input)
      return input
    })
    const outputs = m.outputs.map(({source, type}): OpenGraph['outputs'][number] => {
      check(isGraphId(source) && types.has(type))
      return Object.freeze({source, type})
    })
    let previous = '', nodeCount = 0
    const ranges = m.ranges.map(({first, last, count, digest}): Range => {
      check(isGraphId(first) && isGraphId(last) && first > previous && first <= last && isDigest(digest))
      check(isIndex(count) && count > 0 && (count === 1) === (first === last))
      check(!ports.has(first) && !ports.has(last))
      previous = last
      nodeCount += count
      return {first, last, count, digest}
    })
    check(nodeCount === m.nodeCount && nodeCount <= 0xffffffff)
    return {inputs: Object.freeze(inputs), outputs: Object.freeze(outputs), ranges, nodeCount}
  })

  function chunk(range: Range) {
    return load(read, range.digest, part => {
      check(part.kind === 'graph-nodes' && part.v === 1 && part.signatureDigest === signatureDigest)
      check(part.workspace === pin.workspace && part.id === pin.id)
      check(Array.isArray(part.rows) && part.rows.length === range.count)
      check(part.rows[0].id === range.first && part.rows[range.count - 1].id === range.last)
      let previous = ''
      const seen = new Set<number>()
      return part.rows.map(({index, id, op, args}): {index: number; node: Node} => {
        check(isIndex(index) && index < nodeCount && !seen.has(index))
        check(isGraphId(id) && id > previous && !ports.has(id))
        check(Array.isArray(args) && args.every(isGraphId) && args.length === arities.get(op))
        seen.add(index)
        previous = id
        return {index, node: Object.freeze({id, op, args: Object.freeze(args)})}
      })
    })
  }

  async function lookup(id: string): Promise<Node | Input | undefined> {
    if (!isGraphId(id)) throw Object.assign(new Error('INVALID_ID'), {code: 'INVALID_ID'})
    if (ports.has(id)) return ports.get(id)
    let lo = 0, hi = ranges.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      const range = ranges[mid]
      if (id < range.first) hi = mid
      else if (id > range.last) lo = mid + 1
      else return (await chunk(range)).find(row => row.node.id === id)?.node
    }
    return undefined
  }

  async function snapshot(): Promise<OpenGraph> {
    const nodes: Node[] = []
    for (const range of ranges) {
      for (const {index, node} of await chunk(range)) {
        if (nodes[index]) fail('CORRUPT_SHARD', range.digest)
        nodes[index] = node
      }
    }
    const graph = Object.freeze({signature: sigPin, inputs, outputs, nodes: Object.freeze(nodes)})
    try {
      lower(signature, graph)
    } catch (cause) {
      fail('CORRUPT_SHARD', manifestDigest, cause)
    }
    return graph
  }
  return Object.freeze({pin, signature: sigPin, inputs, outputs, lookup, snapshot})
}
