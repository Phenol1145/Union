import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { authorizeView, validateManifest, ViewHost } from '../dist/index.js'

const source = 'window.mountUnionView = () => () => {}'
const sha256 = createHash('sha256').update(source).digest('hex')
const editor = {
  id: 'unimap.node-editor', version: '1.0.0', apiVersion: 1, entry: 'view.js', sha256,
  input: 'catalog.v1', output: 'edit.v1', capabilities: ['selection.emit', 'edit.emit'],
}
const approval = { id: editor.id, version: editor.version, sha256, allow: editor.capabilities }

test('drafts require an explicit output contract and both selection and edit grants', async () => {
  assert.deepEqual(await authorizeView(editor, source, approval), editor)
  for (const change of [
    { output: 'selection.v1' }, { capabilities: ['selection.emit'] }, { capabilities: ['edit.emit'] },
    { capabilities: [...editor.capabilities, 'storage.write'] },
    { capabilities: ['selection.emit', 'edit.propose'] },
  ]) assert.throws(() => validateManifest({ ...editor, ...change }), /INVALID_CAPABILITY/)
  for (const allow of [['selection.emit'], ['edit.emit']]) {
    await assert.rejects(authorizeView(editor, source, { ...approval, allow }), /CAPABILITY_DENIED/)
  }
})

test('the host refuses to mount an editor without a draft handler', async () => {
  const host = new ViewHost()
  await assert.rejects(host.mount({ isConnected: true }, {
    manifest: editor, source, approval, input: { title: 'Map', items: [] }, onSelection() {},
  }), /MISSING_CAPABILITY_HANDLER/)
})

for (const [name, id, output, allow] of [
  ['unistorage-cell-picker', 'unistorage.cell-picker', 'selection.v1', ['selection.emit']],
  ['unimap-node-editor', 'unimap.node-editor', 'edit.v1', ['selection.emit', 'edit.emit']],
]) {
  test(name + ' builds outside the workspace and passes minimal SDK authorization', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'union-view-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const example = new URL('../../../examples/' + name + '/', import.meta.url)
    for (const file of ['manifest.json', 'build.mjs', 'src']) {
      const from = new URL(file, example)
      assert.ok(existsSync(from), 'missing ' + name + '/' + file)
      cpSync(from, join(dir, file), { recursive: true })
    }
    execFileSync(process.execPath, ['build.mjs'], { cwd: dir })
    const manifest = JSON.parse(readFileSync(join(dir, 'dist/manifest.json'), 'utf8'))
    const script = readFileSync(join(dir, 'dist/view.js'), 'utf8')
    const digest = createHash('sha256').update(script).digest('hex')
    const loaded = await authorizeView(manifest, script, { id, sha256: digest, version: manifest.version, allow })
    assert.equal(loaded.output, output)
    assert.deepEqual(new Set(loaded.capabilities), new Set(allow))
  })
}

// Supply only the iframe boundary; use the SDK's real MessageChannel, validation and revocation.
async function mountChannel(t, manifest = editor) {
  let guest
  const events = []
  const { promise: failed, resolve: onError } = Promise.withResolvers()
  const host = new ViewHost()
  const target = {
    isConnected: true,
    append(frame) {
      frame.parentElement = this
      frame.contentWindow = {
        postMessage(_bundle, _origin, [port]) {
          guest = port
          port.onmessage = ({ data }) => {
            if (data.kind === 'dispose') port.postMessage({ kind: 'disposed' })
          }
          port.postMessage({ kind: 'ready' })
        },
      }
      frame.onload()
    },
  }
  globalThis.window = globalThis
  globalThis.document = {
    createElement: () => ({ sandbox: new Set(), remove() {} }),
    querySelector: () => null,
  }
  t.after(async () => {
    await host.unmount(manifest.id)
    guest?.close()
    delete globalThis.document
    delete globalThis.window
  })
  const view = await host.mount(target, {
    manifest, source, approval,
    input: { title: 'Map', items: [{ id: 'a', label: 'First' }, { id: 'b', label: 'Second' }] },
    onSelection: item => events.push(item),
    onEdit: edit => events.push(edit),
    onError,
  })
  return { send: data => guest.postMessage(data), view, events, failed }
}

const select = { kind: 'select', id: 'a' }
const draft = { kind: 'edit', id: 'a', text: 'first\n第二行' }

test('a draft follows selection and retains all text until the selection changes', { timeout: 2000 }, async t => {
  const { send, events, failed } = await mountChannel(t)
  send(select)
  send(draft)
  send({ ...draft, text: '' })
  send({ ...select, id: 'b' })
  send(draft)
  assert.equal((await failed).message, 'INVALID_EDIT')
  assert.deepEqual(events, [{ id: 'a' }, { id: 'a', text: 'first\n第二行' }, { id: 'a', text: '' }, { id: 'b' }])
})

test('the selection-only contract cannot change content even when the host has a handler', { timeout: 2000 }, async t => {
  const { send, events, failed } = await mountChannel(t, {
    ...editor, output: 'selection.v1', capabilities: ['selection.emit'],
  })
  send(select)
  send(draft)
  assert.equal((await failed).message, 'CAPABILITY_DENIED')
  assert.deepEqual(events, [{ id: 'a' }])
})

for (const [label, message, code] of [
  ['before selection', draft, 'INVALID_EDIT'],
  ['non-string', { ...draft, text: { command: 'write' } }, 'INVALID_EDIT'],
  ['oversize', { ...draft, text: 'x'.repeat(2049) }, 'INVALID_EDIT'],
  ['extra fields', { ...draft, commit: true }, 'INVALID_MESSAGE'],
]) {
  test('refuse ' + label + ' draft', { timeout: 2000 }, async t => {
    const { send, events, failed } = await mountChannel(t)
    if (label !== 'before selection') send(select)
    send(message)
    assert.equal((await failed).message, code)
    assert.deepEqual(events, label === 'before selection' ? [] : [{ id: 'a' }])
  })
}

test('revocation stops delivery of queued selection and edit intents', { timeout: 2000 }, async t => {
  const { send, view, events } = await mountChannel(t)
  send(select)
  send(draft)
  await view.dispose()
  assert.deepEqual(events, [])
})
