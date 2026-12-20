// Exercise the same session, projection journal and local draft storage as the shared VS Code panel.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { tsImport } from 'tsx/esm/api'
import { renderDoc } from '../../packages/presentation/dist/index.js'
import { ProductExportService, TYPED_FEATURES, UniditSidecarEngine } from '../../packages/uniengine/dist/index.js'
import { freezeSelection } from '../../packages/uniengine/dist/gateway/typedSelection.js'
import { reopenOffline } from '../../packages/uniengine/dist/product/docExport.js'
import { scanCopy, readDatabase } from './inspect-legacy-copy.mjs'
import { typeId, catalog, canonical, openCopy, renamed, draftName, compareLegacy } from './typed-rollback.fixture.mjs'

const { SharedTypeSession } = await tsImport('../../vscode-unimap/src/sharedTypeSession.ts', import.meta.url)
const { TypeDrafts } = await tsImport('../../vscode-unimap/src/typeDrafts.ts', import.meta.url)
const endpoint = 'in-process'
const profile = root => ({ scheme: 'file', fsPath: join(root, 'profile') })
const disabled = { code: 'FEATURE_DISABLED' }
const definition = 'unidit.type:' + typeId

function openEditor(root, rollout) {
  const k = openCopy(join(root, 'workspace'))
  try {
    const engine = new UniditSidecarEngine(k, { rollout })
    const editor = engine.editor
    const messages = []
    const session = new SharedTypeSession({
      endpoint: () => endpoint, storage: profile(root),
      call: async (method, params) => editor[method](params), changed: async () => {},
    }, editor.get(), { typeId }, message => messages.push(message))
    return { k, engine, editor, session, messages, close() { session.dispose(); k.dispose() } }
  } catch (error) {
    k.dispose()
    throw error
  }
}

function draft(root, workspace) {
  const all = new TypeDrafts(profile(root), endpoint, workspace).load()
  assert.equal(all.size, 1)
  return all.get(typeId)
}

async function interrupt(root, rollout, workspace) {
  const { k, editor, session, messages, close } = openEditor(root, rollout)
  try {
    const state = editor.get()
    assert.equal(state.workspace, workspace)
    assert.deepEqual(Object.keys(state.diagnostics), [])
    const type = state.config.types.find(item => item.id === typeId)
    const entry = { ...type, name: renamed, component: { id: 'builtin.record', version: '1' } }
    const original = k.vault.readText(catalog)
    const write = k.vault.writeTextAtomic.bind(k.vault)
    let failed = 0
    k.vault.writeTextAtomic = (path, ...args) => {
      if (path !== catalog) return write(path, ...args)
      failed++
      throw new Error('INTERRUPTED')
    }
    await session.handle({ type: 'ready' })
    await session.handle({ type: 'save', typeId, entry, version: 1, revision: state.revisions[typeId] })
    assert.equal(failed, 1)
    const projection = messages.at(-1).state
    assert.equal(projection, 'pending')
    assert.ok(!messages.some(m => m.type === 'saved'))
    assert.equal(k.vault.readText(catalog), original)
    assert.equal(JSON.parse(k.vault.readText(canonical)).name, renamed)
    const committed = editor.get()
    assert.deepEqual(committed.pending, [typeId])
    const revision = committed.revisions[typeId]
    assert.notEqual(revision, state.revisions[typeId])
    assert.equal(draft(root, workspace).pendingVersion, 1)
    await session.handle({ type: 'draft', typeId, entry: { ...entry, name: draftName }, version: 2 })
    assert.equal(draft(root, workspace).entry.name, draftName)
    return { revision, projection }
  } finally { close() }
}

function publish(k, rollout, revision, productRoot, value) {
  const workspace = k.vault.vaultRoot
  const gate = target => rollout.require(workspace, typeId, target)
  gate('graph.revisions')
  const schema = { workspace, id: definition, revision }
  assert.ok(k.pointer.typed.read(schema))
  const pin = { workspace, id: 'sample-instance', revision: '1' }
  const origin = { target: pin, selection: { kind: 'object' } }
  const content = { v: 1, kind: 'record', schema, fields: [{
    order: 0, occurrenceId: 'title-1', roleId: 'title', input: { v: 1, kind: 'value', type: 'text', value },
  }] }
  const dependencies = [schema]
  k.pointer.typed.compose({ pin, content, dependencies, expectedHead: null })
  const snapshot = freezeSelection(origin, {
    generation: 1, currentGeneration: () => rollout.allows(workspace, typeId, 'graph.revisions') ? 1 : 2,
    grants: [{ operation: 'read', origin, schema, dependencies }],
    read(selected) {
      assert.deepEqual(selected, origin)
      gate('graph.revisions')
      return { origin, schema, dependencies: k.pointer.typed.dependenciesOf(pin), content: k.pointer.typed.read(pin) }
    },
  })
  const publisher = new ProductExportService({ workspaceRoot: workspace, productRoot })
  function deliver(target) {
    gate('views.template')
    gate('export.' + target)
    const doc = renderDoc({
      v: 1, id: 'sample-view', revision: '1', input: schema,
      root: { component: 'Text', key: 'name', props: { value: { path: [{ roleId: 'title' }] } } },
    }, snapshot)
    return publisher.publishDoc(doc, target, 'sample.' + target, {
      authorize: () => ['graph.revisions', 'views.template', 'export.' + target].every(t => rollout.allows(workspace, typeId, t)),
    })
  }
  assert.throws(() => deliver('html'), disabled)
  rollout.enable(typeId, 'views.template')
  rollout.enable(typeId, 'export.html')
  assert.throws(() => deliver('svg'), disabled)
  assert.deepEqual(deliver('html').losses, [])
  rollout.disable(typeId, 'export.html')
  assert.throws(() => deliver('html'), disabled)
  assert.ok(rollout.allows(workspace, typeId, 'views.template'))
}

export async function upgrade(root, rollout, ids) {
  const workspace = join(root, 'workspace')
  assert.throws(() => rollout.require(workspace, typeId, 'editor.shared'), disabled)
  rollout.enable(typeId, 'graph.revisions')
  rollout.enable(typeId, 'editor.shared')
  assert.throws(() => rollout.require(root, typeId, 'editor.shared'), disabled)
  assert.throws(() => rollout.require(workspace, 'task', 'editor.shared'), disabled)
  const { revision, projection } = await interrupt(root, rollout, workspace)
  const { k, engine, editor, session, messages, close } = openEditor(root, rollout)
  try {
    await session.handle({ type: 'ready' })
    assert.equal(messages[0].drafts[0].entry.name, draftName)
    assert.deepEqual(messages[0].pending, [typeId])
    await session.handle({ type: 'recover', typeId })
    await session.handle({ type: 'retry', typeId })
    assert.equal(messages.at(-1).type, 'saved')
    assert.equal(messages.at(-1).version, 1)
    assert.equal(messages.at(-1).revision, revision)
    const draftVersion = draft(root, workspace).version
    assert.equal(draftVersion, 2)
    const state = editor.get()
    assert.deepEqual(state.pending, [])
    assert.equal(state.config.types.find(t => t.id === typeId).component.id, 'builtin.record')
    const value = await compareLegacy(k, engine, ids, renamed)
    publish(k, rollout, revision, join(root, 'products'), value)
    return { revision, interrupted: { blocked: true, state: projection, retried: true, draftVersion } }
  } finally { close() }
}

// A restored DB keeps its original identity. Check pinned rows without pretending it belongs to a new path.
export async function verifyPreserved(root, workspace, revision) {
  const saved = draft(root, workspace)
  assert.equal(saved.entry.name, draftName)
  assert.equal(saved.version, 2)
  assert.equal(saved.revision, revision)
  const copy = await scanCopy(join(root, 'workspace'))
  await readDatabase(copy, db => {
    const rows = db.prepare('SELECT revision FROM unidit_editor_jobs WHERE workspace=? AND type_id=?').all(workspace, typeId)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].revision, revision)
    const read = db.prepare('SELECT content_json FROM typed_revisions WHERE workspace=? AND object_id=? AND revision=?')
    const type = JSON.parse(read.get(workspace, definition, revision).content_json)
    assert.equal(JSON.parse(type.fields[0].input.value).name, renamed)
    const instance = JSON.parse(read.get(workspace, 'sample-instance', '1').content_json)
    assert.deepEqual(instance.schema, { workspace, id: definition, revision })
    assert.equal(instance.fields[0].input.value, '007')
  })
  const content = await readFile(join(root, 'products/sample.html'), 'utf8')
  assert.deepEqual(reopenOffline({ target: 'html', content }).values, [['text', '007']])
}

export async function verifyDowngrade(root, rollout, ids, revision) {
  const sealed = { code: 'READ_ONLY' }
  const { k, engine, editor, close } = openEditor(root, rollout)
  try {
    const workspace = k.vault.vaultRoot
    const before = editor.get()
    const type = before.config.types.find(t => t.id === typeId)
    assert.equal(before.revisions[typeId], revision)
    const request = { workspace, typeId, revision, requestId: 'denied', generation: 3 }
    assert.throws(() => editor.save({ ...request, type: { ...type, name: 'forbidden' } }), sealed)
    assert.throws(() => editor.retry(request), sealed)
    assert.throws(() => engine.upsertType({ type }), sealed)
    assert.throws(() => engine.saveUmtConfig({ config: before.config }), sealed)
    assert.throws(() => rollout.enable(typeId, 'editor.shared'), sealed)
    assert.deepEqual(editor.get(), before)
    await compareLegacy(k, engine, ids, renamed)
    assert.equal(draft(root, workspace).entry.name, draftName)
    const enabled = TYPED_FEATURES.filter(t => rollout.allows(workspace, typeId, t)).length
    assert.equal(enabled, 0)
    return enabled
  } finally { close() }
}
