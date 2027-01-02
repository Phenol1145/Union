import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import type { OpenGraph, Signature } from '@uni/type-kernel/graph'
import { encodeGraphShards, openGraphShards } from '../dist/graphConstruction/shards.js'

const pin = {workspace: 'lab', id: 'graph', revision: 'r1'}
const sig: Signature = {
  pin: {...pin, id: 'signature'}, types: ['bit'],
  ops: [{id: 'zero', inputs: [], output: 'bit'}, {id: 'pair', inputs: ['bit', 'bit'], output: 'bit'}],
}
const graph: OpenGraph = {
  signature: sig.pin,
  inputs: ['unused', '__proto__'].map(id => ({id, type: 'bit'})),
  nodes: [
    {id: 'z', op: 'pair', args: ['c', 'a']},
    {id: 'a', op: 'zero', args: []},
    {id: 'c', op: 'pair', args: ['__proto__', '__proto__']},
    {id: 'x', op: 'zero', args: []},
    {id: '图🌐', op: 'zero', args: []},
  ],
  outputs: ['z', '__proto__', 'z'].map(source => ({source, type: 'bit'})),
}

function fixture() {
  const encoded = encodeGraphShards(sig, pin, graph, 2)
  const blobs = new Map(encoded.blobs)
  const manifest = JSON.parse(blobs.get(encoded.manifestDigest)!)
  const reads: string[] = []
  const read = async (key: string) => { reads.push(key); return blobs.get(key) }
  function put(blob: unknown) {
    const body = JSON.stringify(blob)
    const digest = createHash('sha256').update(body).digest('hex')
    blobs.set(digest, body)
    return digest
  }
  return {blobs, read, reads, put, manifest, root: encoded.manifestDigest}
}

test('manifest first, at most one node chunk per lookup and exact original snapshot order', async () => {
  const {root, read, reads, manifest} = fixture()
  const view = await openGraphShards(sig, pin, root, read)
  assert.deepEqual(view.pin, pin)
  assert.deepEqual(view.signature, sig.pin)
  assert.deepEqual(view.inputs, graph.inputs)
  assert.deepEqual(view.outputs, graph.outputs)
  assert.deepEqual(await view.lookup('__proto__'), graph.inputs[1])
  assert.equal(await view.lookup('outside'), undefined)
  for (const id of ['a\0', 'a\ud800', ' a']) await assert.rejects(view.lookup(id), {code: 'INVALID_ID'})
  assert.deepEqual(reads, [root])
  assert.deepEqual(await view.lookup('c'), graph.nodes[2])
  assert.deepEqual(reads, [root, manifest.ranges[0].digest])
  assert.equal(await view.lookup('b'), undefined) // In the range [a,c].
  assert.deepEqual(await view.lookup('图🌐'), graph.nodes[4])
  assert.deepEqual(reads.slice(2), [manifest.ranges[0].digest, manifest.ranges[2].digest])
  const restored = await view.snapshot()
  assert.deepEqual(restored, graph)
  assert.ok(Object.isFrozen(restored.nodes[2].args) && Object.isFrozen(restored.outputs[0]))
})

test('empty graph and a direct input need only the manifest', async () => {
  for (const g of [
    {...graph, inputs: [], nodes: [], outputs: []},
    {...graph, nodes: [], outputs: [graph.outputs[1]]},
  ]) {
    const {blobs, manifestDigest} = encodeGraphShards(sig, pin, g)
    assert.equal(blobs.size, 1)
    const view = await openGraphShards(sig, pin, manifestDigest, key => blobs.get(key))
    assert.deepEqual(await view.snapshot(), g)
    assert.equal(await view.lookup('absent'), undefined)
  }
})

test('encoding checks dead nodes, workspace and chunk size, and reuses unchanged chunks', () => {
  const dead = {id: 'dead', op: 'pair', args: ['dead', 'a']}
  assert.throws(() => encodeGraphShards(sig, pin, {...graph, nodes: [...graph.nodes, dead]}), {code: 'CYCLE'})
  assert.throws(() => encodeGraphShards(sig, {...pin, workspace: 'other'}, graph), {code: 'WORKSPACE_MISMATCH'})
  for (const n of [0, -1, 1.5, Infinity]) assert.throws(() => encodeGraphShards(sig, pin, graph, n), RangeError)
  const {root, manifest} = fixture()
  const next = encodeGraphShards(sig, {...pin, revision: 'r2'}, {
    ...graph, nodes: [{...graph.nodes[0], args: ['a', 'c']}, ...graph.nodes.slice(1)],
  }, 2)
  assert.notEqual(next.manifestDigest, root)
  assert.ok(next.blobs.has(manifest.ranges[0].digest))
  assert.ok(!next.blobs.has(manifest.ranges[1].digest))
  assert.ok(next.blobs.has(manifest.ranges[2].digest))
})

test('missing data is distinguishable from absence and provider failure', async () => {
  const {root, read, blobs, manifest} = fixture()
  const digest = manifest.ranges[0].digest
  blobs.delete(digest)
  const view = await openGraphShards(sig, pin, root, read)
  assert.deepEqual(await view.lookup('z'), graph.nodes[0])
  assert.equal(await view.lookup('outside'), undefined)
  await assert.rejects(view.lookup('b'), {code: 'MISSING_SHARD', digest})
  await assert.rejects(view.snapshot(), {code: 'MISSING_SHARD', digest})
  blobs.delete(root)
  await assert.rejects(openGraphShards(sig, pin, root, read), {code: 'MISSING_SHARD', digest: root})
  await assert.rejects(openGraphShards(sig, pin, root, () => { throw new Error('offline') }), /offline/)
})

test('manifest binds graph and signature pins plus signature content', async () => {
  const {root, read, blobs} = fixture()
  const bad = {code: 'CORRUPT_SHARD', digest: root}
  await assert.rejects(openGraphShards(sig, {...pin, revision: 'r2'}, root, read), bad)
  await assert.rejects(openGraphShards({...sig, pin: {...sig.pin, workspace: 'other'}}, pin, root, read), bad)
  await assert.rejects(openGraphShards({...sig, types: [...sig.types, 'other']}, pin, root, read), bad)
  blobs.set(root, blobs.get(root)! + ' ')
  await assert.rejects(openGraphShards(sig, pin, root, read), bad)
})

test('reject swapped blobs, overlapping ranges and a rehashed foreign chunk', async () => {
  const {root, read, put, blobs, manifest} = fixture()
  const [a, b] = manifest.ranges
  const part = JSON.parse(blobs.get(a.digest)!)
  blobs.set(a.digest, blobs.get(b.digest)!)
  const view = await openGraphShards(sig, pin, root, read)
  await assert.rejects(view.lookup('a'), {code: 'CORRUPT_SHARD', digest: a.digest})
  a.digest = put({...part, id: 'foreign'})
  const mixed = await openGraphShards(sig, pin, put(manifest), read)
  await assert.rejects(mixed.lookup('a'), {code: 'CORRUPT_SHARD', digest: a.digest})
  b.first = a.last
  await assert.rejects(openGraphShards(sig, pin, put(manifest), read), {code: 'CORRUPT_SHARD'})
})

test('validate local rows and recheck cross-shard slots when restoring', async () => {
  const {read, put, blobs, manifest} = fixture()
  const range = manifest.ranges[1]
  const part = JSON.parse(blobs.get(range.digest)!)
  for (const args of [['a'], ['a', 'bad\0'], ['a', 'missing'], ['z', 'a']]) {
    part.rows[1].args = args
    range.digest = put(part)
    const view = await openGraphShards(sig, pin, put(manifest), read)
    await assert.rejects(view.snapshot(), {code: 'CORRUPT_SHARD'})
    if (args.length === 1 || args[1] === 'bad\0')
      await assert.rejects(view.lookup('z'), {code: 'CORRUPT_SHARD', digest: range.digest})
  }
})
