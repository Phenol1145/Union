import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { compileBlock, BlockRegistry } from '@uni/presentation'
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs'
import { validateManifest, validateBlockManifest, authorizeBlock } from '../dist/index.js'
import { prepareBlock } from '../dist/blocks.js'

const source = 'window.mountUnionView = () => () => {}'
const sha256 = createHash('sha256').update(source).digest('hex')
const identity = { id: 'org.union.block-view', version: '1.0.0' }
function options(kind = 'code') {
  const input = kind + '.v2'
  const scope = { documentId: 'doc-a', revision: '2', generation: 3 }
  return {
    manifest: { ...identity, sha256, apiVersion: 2, entry: 'view.js', input,
      output: 'proposal.v2', capabilities: ['selection.emit'] },
    approval: { ...identity, input, sha256, apiVersion: 2, allow: ['selection.emit'] },
    registry: new BlockRegistry([{ ...identity, kind, targets: ['preview'] }]),
    source, scope, current: () => scope, signal: new AbortController().signal,
    snapshot: buildTypedViewsFixture().snapshots[kind], onProposal: () => {},
  }
}

test('v2 negotiates the input kind and proposal capabilities independently of catalog.v1', async () => {
  const { manifest, approval } = options()
  assert.deepEqual(await authorizeBlock(manifest, source, approval), manifest)
  assert.throws(() => validateManifest(manifest), /INCOMPATIBLE_API/)
  for (const change of [{ apiVersion: 1 }, { apiVersion: 3 }, { input: 'catalog.v1' },
    { output: 'selection.v1' }, { output: 'edit.v1' }, { capabilities: ['selection.emit', 'edit.emit'] },
    { capabilities: ['task.observe'] }, { capabilities: ['edit.write'] },
    { capabilities: ['action.request', 'action.request'] }, { entry: '../outside.js' }, { version: 'latest' }]) {
    assert.throws(() => validateBlockManifest({ ...manifest, ...change }))
  }
  for (const change of [{ apiVersion: 1 }, { input: 'table.v2' }, { version: '1.0.1' }, { allow: [] }]) {
    await assert.rejects(authorizeBlock(manifest, source, { ...approval, ...change }))
  }
  await assert.rejects(authorizeBlock(manifest, source + ' ', approval), /INTEGRITY_MISMATCH/)
})

test('only the approved block projection enters the frame, preserving scalar types and exact source', async () => {
  const text = '  x\r\n\r\n</script>\n'
  assert.equal(compileBlock({ kind: 'code', source: text, language: 'text' }).source, text)
  const opt = options()
  opt.snapshot.content.block.source = text
  const code = await prepareBlock(opt)
  assert.deepEqual(code.input, { kind: 'code', language: 'text', source: text })
  const table = await prepareBlock(options('table'))
  assert.deepEqual(table.input.columns, [{ id: 'k2', label: '编号' }, { id: 'k1', label: '编号' }])
  assert.deepEqual(table.input.rows[0].cells, [{ type: 'integer', value: 0 }, { type: 'text', value: '007' }])
  assert.doesNotMatch(JSON.stringify(table.input), /workspace|dependencies|sample|origin|SENTINEL|schema|doc-a/)
  await assert.rejects(prepareBlock({ ...opt, snapshot: options('table').snapshot }), /INVALID_INPUT/)
  await assert.rejects(prepareBlock({ ...opt, snapshot: null }))
})

test('conflicting renderers require explicit choice and pin the selected package version', async () => {
  const opt = options()
  const first = { ...identity, kind: 'code', languages: ['text'], targets: ['preview'] }
  const registry = new BlockRegistry([first, { ...first, version: '2.0.0' }])
  await assert.rejects(prepareBlock({ ...opt, registry }), /VIEW_CHOICE_REQUIRED/)
  await assert.rejects(prepareBlock({ ...opt, registry, choice: { ...identity, version: '2.0.0' } }), /UNAPPROVED_VIEW/)
  assert.equal((await prepareBlock({ ...opt, registry, choice: identity })).manifest.version, '1.0.0')
})

test('an intent can only address a selected row or block in the same live document revision', async () => {
  const opt = options('table')
  const events = []
  const session = await prepareBlock({ ...opt, onProposal: e => events.push(e) })
  const message = { kind: 'select', key: 'r1' }
  for (const [extra, reason] of [
    [{ documentId: 'another' }, 'INVALID_MESSAGE'], [{ key: 'r2' }, 'INVALID_SELECTION'],
    [{ kind: 'proposeEdit' }, 'CAPABILITY_DENIED'], [{ kind: 'requestAction' }, 'CAPABILITY_DENIED'],
    [{ kind: 'write' }, 'INVALID_MESSAGE'], [{ payload: 'raw' }, 'INVALID_MESSAGE'],
  ]) assert.throws(() => session.receive({ ...message, ...extra }), new RegExp(reason))
  assert.equal(events.length, 0)
  session.receive(message)
  assert.deepEqual(events, [{ ...opt.scope, event: 'select', key: 'r1' }])
  for (const key of ['documentId', 'revision', 'generation']) {
    const before = opt.scope[key]
    opt.scope[key] = key === 'generation' ? 4 : 'stale'
    assert.throws(() => session.receive(message), /STALE_SESSION/)
    opt.scope[key] = before
  }
  assert.equal(events.length, 1)
})

test('revocation during async integrity checks and after negotiation prevents delivery', async () => {
  const ctrl = new AbortController()
  const opt = { ...options(), signal: ctrl.signal }
  const original = await prepareBlock(opt)
  const pending = prepareBlock(opt)
  ctrl.abort()
  await assert.rejects(pending, /STALE_SESSION/)
  assert.throws(() => original.receive({ kind: 'select', key: 'block' }), /STALE_SESSION/)
  await assert.rejects(prepareBlock({ ...options(), onProposal: undefined }), /MISSING_CAPABILITY_HANDLER/)
})

test('the standalone guest builds outside this repository with no installed packages', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'union-view-v2-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  cpSync(new URL('../../../examples/block-view/', import.meta.url), dir, { recursive: true,
    filter: path => !/(?:dist|node_modules)$/.test(path) })
  execFileSync(process.execPath, ['build.mjs'], { cwd: dir })
  const manifest = JSON.parse(readFileSync(join(dir, 'dist/manifest.json'), 'utf8'))
  const bundle = readFileSync(join(dir, 'dist/view.js'), 'utf8')
  await authorizeBlock(manifest, bundle, { ...options().approval, sha256: manifest.sha256 })
})

test('the SDK rejects accessors, undeclared transport keys and sparse capabilities before loading code', () => {
  const { manifest } = options()
  let accessed = false
  const getter = { ...manifest, get id() { accessed = true; return identity.id } }
  const accessList = [...manifest.capabilities]
  Object.defineProperty(accessList, 0, { get() { accessed = true; return 'selection.emit' } })
  for (const bad of [getter, { ...manifest, capabilities: accessList },
    { ...manifest, capabilities: Array(1) }, { ...manifest, [Symbol('opaque')]: 'field' }]) {
    assert.throws(() => validateBlockManifest(bad))
  }
  assert.equal(accessed, false)
})

test('a read-only view receives no edit permission and a declared edit stays a scoped proposal', async () => {
  const opt = options()
  opt.manifest.capabilities = []
  const view = await prepareBlock({ ...opt, onProposal: undefined })
  assert.throws(() => view.receive({ kind: 'proposeEdit', key: 'block' }), /CAPABILITY_DENIED/)
  const events = []
  opt.manifest.capabilities = ['edit.propose', 'action.request']
  opt.approval.allow = ['edit.propose', 'action.request']
  const editor = await prepareBlock({ ...opt, onProposal: e => events.push(e) })
  editor.receive({ kind: 'proposeEdit', key: 'block' })
  editor.receive({ kind: 'requestAction', key: 'block' })
  assert.deepEqual(events.map(e => e.event), ['proposeEdit', 'requestAction'])
  assert.ok(events.every(e => e.documentId === opt.scope.documentId))
  assert.throws(() => editor.receive({ kind: 'proposeEdit', key: 'block', value: 'replace' }), /INVALID_MESSAGE/)
})
