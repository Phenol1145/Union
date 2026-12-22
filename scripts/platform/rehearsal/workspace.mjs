import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createEngineKernels } from '../../../packages/uniengine/dist/kernels/index.js'
import { KernelDatasetStore } from '../../../packages/uniengine/dist/dataset/store.js'
import { LocalDraft } from '../../../vscode-unimap/src/localDraft.ts'

export const baseline = '6e747ee29338a608371e8521404b27ef6719c003'
const fingerprint = 'ed4ca3694e382ccebf7c5fc5151549ed659fc1b8c5638e5d2eb2a886c449e01c'
const sources = ['packages/uniengine/package.json', 'packages/uniengine/src/dataset/store.ts',
  'packages/uniengine/src/kernels/pointer/typedGraph.ts', 'packages/unimap-engine/src/codec/um.ts',
  'vscode-unimap/src/localDraft.ts']

// This is a revision check on an explicitly trusted sibling build, not a trust decision about arbitrary code.
export async function loadLegacy(root) {
  const digest = createHash('sha256')
  for (const file of sources) digest.update(await readFile(resolve(root, file)))
  if (digest.digest('hex') !== fingerprint) throw Error('LEGACY_MISMATCH')
  const load = file => import(pathToFileURL(resolve(root, file)).href)
  const kernels = await load('packages/uniengine/dist/kernels/index.js')
  const dataset = await load('packages/uniengine/dist/dataset/store.js')
  const editor = await load('vscode-unimap/src/localDraft.ts')
  const codec = await load('packages/unimap-engine/dist/index.js')
  assert.notEqual(kernels.createEngineKernels, createEngineKernels)
  assert.notEqual(dataset.KernelDatasetStore, KernelDatasetStore)
  return { ...kernels, ...dataset, ...editor, codec }
}

export const actor = { workspaceId: 'rehearsal', userId: 'local', taskId: 'upgrade' }
const identity = 'unimap://rehearsal/document'
const pin = (id, revision = 'r1') => ({ workspace: actor.workspaceId, id, revision })
const ref = target => ({ v: 1, kind: 'ref', target, selection: { kind: 'object' } })
const text = value => ({ v: 1, kind: 'value', type: 'text', value })
const value = revision => revision === 'r1' ? 'before' : 'after'
const title = 'hidden-annotation'
const label = 'source'
const columns = [{ id: 'a', name: 'ref' }, { id: 'b', name: 'plain' }]
function table(revision) {
  const rows = [{ id: 'first', cells: { a: ref(pin(label, revision)), b: '007' } },
    { id: 'second', cells: { b: title } }]
  const old = revision === 'r1'
  return { id: 'study', name: 'Table', columns: old ? columns : [...columns].reverse(), rows: old ? rows : rows.reverse() }
}
const pending = revision => ({ base: 'document.um', content: 'pending-' + revision })

function record(graph, revision) {
  const expectedHead = revision === 'r1' ? null : 'r1'
  const target = pin(label, revision)
  graph.compose([
    { pin: target, expectedHead, content: text(value(revision)) },
    { pin: pin('record', revision), expectedHead, content: {
      v: 1, kind: 'record', schema: pin('pair'), fields: ['left', 'right'].map((roleId, order) =>
        ({ occurrenceId: 'v' + order, roleId, order, input: ref(target) })),
    } },
  ])
}

function checkGraph(graph, revision) {
  const target = pin(label, revision)
  const fields = graph.read(pin('record', revision)).fields
  assert.deepEqual(fields.map(f => f.input), [ref(target), ref(target)])
  assert.deepEqual(graph.usesOf(target).map(u => u.role).sort(), ['left', 'right'])
  assert.deepEqual(graph.read(target), text(value(revision)))
}

export function openWorkspace(root, runtime = { createEngineKernels, KernelDatasetStore, LocalDraft }) {
  const vaultRoot = join(root, 'workspace')
  const kernels = runtime.createEngineKernels({ vaultRoot, dbPath: join(vaultRoot, '.unimap', 'kernels.db') })
  return { kernels, graph: kernels.pointer.typed, store: new runtime.KernelDatasetStore(kernels),
    draft: new runtime.LocalDraft(join(root, 'profile'), identity) }
}

export async function seed(root, legacy) {
  await mkdir(root)
  await mkdir(join(root, 'products'))
  const { kernels, graph, store, draft } = openWorkspace(root, legacy)
  try {
    record(graph, 'r1')
    store.save('tables', 'study', table('r1'))
    draft.write(pending('r1'))
    const { createMindMapDocument, createMindMapNode, serializeUmFile } = legacy.codec
    const map = createMindMapDocument({ root: createMindMapNode({ text: 'baseline' }) })
    const raw = serializeUmFile(map, { format: 'json', app: 'OneLook' })
    await writeFile(join(root, 'workspace/document.um'), raw)
    await writeFile(join(root, 'workspace/source.md'), '旧原文\r\n\r\n')
    await writeFile(join(root, 'products/old.um'), raw)
  } finally { kernels.dispose() }
}

export async function verifyOld(root, legacy) {
  const { kernels, graph, store, draft } = openWorkspace(root, legacy)
  try {
    checkGraph(graph, 'r1')
    assert.equal(graph.head(pin(label)).revision, 'r1')
    assert.deepEqual(store.read('tables', 'study'), table('r1'))
    assert.equal(store.tensors, undefined)
    assert.deepEqual(draft.read(), pending('r1'))
    const map = legacy.codec.parseUmFile(await readFile(join(root, 'products/old.um'), 'utf8'))
    assert.equal(map.document.root.text, 'baseline')
    assert.equal(await readFile(join(root, 'workspace/source.md'), 'utf8'), '旧原文\r\n\r\n')
  } finally { kernels.dispose() }
}

export function migrate({ graph, store, draft }) {
  assert.deepEqual(draft.read(), pending('r1'))
  checkGraph(graph, 'r1')
  assert.deepEqual(store.read('tables', 'study'), table('r1'))
  const first = store.tensors.read('study')
  const element = first.at(0, 0).id
  const choices = [first.ref(element, 'pinned'), first.ref(element, 'live')]
  record(graph, 'r2')
  store.save('tables', 'study', table('r2'))
  draft.write(pending('r2'))
  return choices
}

export function verifyCurrent({ graph, store, draft, kernels }, choices) {
  const db = kernels.db
  assert.equal(db.sqlQuery('PRAGMA quick_check')[0].quick_check, 'ok')
  assert.equal(db.sqlQuery('PRAGMA foreign_key_check').length, 0)
  assert.deepEqual(draft.read(), pending('r2'))
  assert.deepEqual(store.read('tables', 'study'), table('r2'))
  assert.equal(graph.head(pin(label)).revision, 'r2')
  for (const [i, revision] of ['r1', 'r2'].entries()) {
    checkGraph(graph, revision)
    const tensor = store.tensors.read('study', i + 1)
    const expected = table(revision)
    assert.deepEqual(tensor.toJSON().axes.map(a => a.items.map(it => it.id)),
      [expected.rows.map(r => r.id), expected.columns.map(c => c.id)])
    const resolved = store.tensors.resolve(choices[i])
    assert.equal(resolved.revision, i + 1)
    assert.equal(tensor.at(i, i).id, choices[i].elementId)
    assert.deepEqual(resolved.value, ref(pin(label, revision)))
    assert.deepEqual(graph.read(resolved.value.target), text(value(revision)))
  }
  assert.throws(() => store.restoreTable('study', 1, 1), /STALE/)
  assert.equal(store.tensors.read('study').revision, 2)
}
