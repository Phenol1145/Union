// Keep the missing executable and the simulated iframe confined to the disposable child.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual as equal, promisify } from 'node:util'
import { BlockRegistry, renderDoc } from '../../packages/presentation/dist/index.js'
import { TypedConstruction } from '../../packages/uniengine/dist/gateway/typedConstruction.js'
import { freezeSelection } from '../../packages/uniengine/dist/gateway/typedSelection.js'
import { DbKernel } from '../../packages/uniengine/dist/kernels/db/index.js'
import { TypedGraph } from '../../packages/uniengine/dist/kernels/pointer/typedGraph.js'
import { ProductExportService } from '../../packages/uniengine/dist/product/index.js'
import { ViewHost } from '../../packages/view-sdk/dist/index.js'
import { buildTypedViewsFixture } from './typed-views.fixture.mjs'

const grant = ({ origin, schema, dependencies }) => ({ operation: 'read', origin, schema, dependencies })

async function offline(db, store, { draft, snapshots: { measurement } }) {
  const { schema, origin, dependencies, content } = measurement
  const [crystal] = dependencies
  const document = { ...origin.target, id: 'draft' }
  const output = { ...origin.target, id: 'confirmed' }
  store.compose([
    { pin: document, content: draft, expectedHead: null },
    { pin: crystal, content: { v: 1, kind: 'value', type: 'text', value: crystal.id }, expectedHead: null },
    { pin: origin.target, content, dependencies, expectedHead: null },
  ])
  const roleId = 'measurement'
  const service = new TypedConstruction(db, {
    scope: {
      generation: 1, currentGeneration: () => 1,
      grants: [{ ...grant(measurement), roleId, unit: '0.01 degree' }],
    },
    currentDraft: () => ({
      document, id: document.id, roleId, path: draft.path, version: 1, expected: { schema, crystal },
    }),
    canWrite: pin => equal(pin, output),
  })
  const reply = await service.check(origin.target, { saveAs: { pin: output, expectedHead: null } })
  assert.equal(reply.result.status, 'unavailable')
  const { code } = reply.result.diagnostics[0]
  assert.equal(code, 'KERNEL_UNAVAILABLE')
  assert.ok(!('evidence' in reply.result))
  assert.deepEqual(await service.registerChecked(reply), { status: 'denied', code: 'ACCESS_DENIED' })
  assert.equal(store.head(output), undefined)
  assert.deepEqual(store.head(document), document)
  assert.deepEqual(store.read(document), draft)
  const registered = db.sqlQuery('SELECT count(*) AS n FROM typed_checks')[0].n
  assert.equal(registered, 0)
  return { blocked: true, code, registered }
}

function cycle(store, { graph: { pair } }) {
  const origins = ['a', 'b'].map(id => ({ target: { ...pair.schema, id }, selection: { kind: 'object' } }))
  const batch = origins.map(({ target }, index) => ({
    pin: target, expectedHead: null,
    content: { ...pair, fields: [{ ...pair.fields[0], input: { v: 1, kind: 'ref', ...origins[1 - index] } }] },
  }))
  // Containment is invalid at write time. Ordinary links are legal until materialization.
  assert.throws(() => store.compose(batch.map(row => ({ ...row, contains: [pair.fields[0].occurrenceId] }))),
    { code: 'CONTAINMENT_CYCLE' })
  for (const { target } of origins) assert.equal(store.head(target), undefined)
  store.compose(batch)
  const reads = []
  const code = 'CYCLIC_REFERENCE'
  assert.throws(() => freezeSelection(origins[0], {
    generation: 1, currentGeneration: () => 1,
    grants: origins.map(origin => grant({ origin, schema: pair.schema, dependencies: [] })),
    read(origin) {
      reads.push(origin)
      return { origin, schema: pair.schema, dependencies: [], content: store.read(origin.target) }
    },
  }), { code, message: code })
  assert.deepEqual(reads, origins)
  return { blocked: true, code, reads: reads.length }
}

async function plugin(snapshot) {
  const source = 'window.mountUnionView = () => { throw Error() }'
  const identity = { id: 'union.broken-view', version: '1.0.0' }
  const approved = {
    ...identity, apiVersion: 2, input: 'table.v2', sha256: createHash('sha256').update(source).digest('hex'),
  }
  const scope = { documentId: 'sample', revision: '1', generation: 1 }
  const errors = []
  const inputs = []
  let proposals = 0
  let removed = 0
  // Inject the iframe's failed response on the real SDK channel, followed by stale events.
  globalThis.window = { setTimeout }
  globalThis.document = {
    querySelector: () => null,
    createElement: () => ({
      sandbox: new Set(), remove() { removed++ },
      contentWindow: {
        postMessage(payload, _, [port]) {
          inputs.push(payload)
          port.postMessage({ kind: 'failed' })
          port.postMessage({ kind: 'ready' })
          port.postMessage({ kind: 'select', key: 'r1' })
          port.close()
        },
      },
    }),
  }
  const target = { isConnected: true, append(frame) { frame.parentElement = this; frame.onload() } }
  const host = new ViewHost()
  const code = 'MOUNT_FAILED'
  // Retrying the same ID exercises removal of both pending and active registrations.
  for (let i = 0; i < 2; i++) {
    await assert.rejects(host.mountBlock(target, {
      snapshot, scope, source, current: () => scope, signal: new AbortController().signal,
      registry: new BlockRegistry([{ ...identity, kind: 'table', targets: ['preview'] }]),
      manifest: { ...approved, entry: 'view.js', output: 'proposal.v2', capabilities: ['selection.emit'] },
      approval: { ...approved, allow: ['selection.emit'] },
      onProposal() { proposals++ }, onError(error) { errors.push(error.message) },
    }), { message: code })
  }
  const projection = {
    kind: 'table', columns: [{ id: 'k2', label: '编号' }, { id: 'k1', label: '编号' }],
    rows: [{ id: 'r1', cells: [{ type: 'integer', value: 0 }, { type: 'text', value: '007' }] }],
  }
  const envelope = { source, input: projection, capabilities: ['selection.emit'] }
  assert.deepEqual(inputs, [envelope, envelope])
  assert.deepEqual(errors, [code, code])
  assert.equal(removed, 2)
  assert.equal(proposals, 0)
  return { blocked: true, code, proposals }
}

function revoked(root, table) {
  const reads = []
  let generation = 1
  const scope = {
    generation, currentGeneration: () => generation, grants: [grant(table)],
    read(origin) { reads.push(origin); return table },
  }
  const snapshot = freezeSelection(table.origin, scope)
  const doc = renderDoc({
    v: 1, id: 'table', revision: '1', input: snapshot.schema,
    root: { component: 'Table', key: 'block', props: { block: { path: [] } } },
  }, snapshot)
  const productRoot = join(root, 'files')
  const workspaceRoot = join(root, 'source')
  mkdirSync(productRoot)
  mkdirSync(workspaceRoot)
  const publisher = new ProductExportService({ workspaceRoot, productRoot })
  const exportCode = 'EXPORT_DENIED'
  assert.throws(() => publisher.publishDoc(doc, 'html', 'table.html', {
    authorize() {
      // Revoke once the publisher has staged the bytes, before the final rename.
      if (readdirSync(productRoot).length) generation++
      return scope.generation === generation
    },
  }), { code: exportCode })
  assert.equal(generation, 2)
  assert.deepEqual(readdirSync(productRoot), [])
  const code = 'ACCESS_REVOKED'
  assert.throws(() => freezeSelection(table.origin, scope), { code, message: code })
  assert.deepEqual(reads, [table.origin])
  return { blocked: true, code, reads: reads.length, exportCode }
}

export async function probeFaults() {
  const { stdout } = await promisify(execFile)(process.execPath, [fileURLToPath(import.meta.url)], {
    timeout: 15_000, env: { TMPDIR: tmpdir(), TEMP: tmpdir(), SystemRoot: process.env.SystemRoot },
  })
  return JSON.parse(stdout)
}

if (import.meta.main) {
  const root = mkdtempSync(join(tmpdir(), 'typed-faults-'))
  process.env.PATH = root
  const db = new DbKernel({ path: ':memory:' })
  try {
    const fixture = buildTypedViewsFixture()
    const store = new TypedGraph(db)
    const result = {
      offline: await offline(db, store, fixture),
      cycle: cycle(store, fixture),
      revoked: revoked(root, fixture.snapshots.table),
      plugin: await plugin(fixture.snapshots.table),
    }
    console.log(JSON.stringify(result))
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
}
