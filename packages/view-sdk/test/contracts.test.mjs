import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { authorizeView, validateManifest, validateInput } from '../dist/index.js'

const source = 'window.mountUnionView = () => () => {}'
const sha256 = createHash('sha256').update(source).digest('hex')
const manifest = {
  id: 'demo.example', version: '1.0.0', apiVersion: 1, entry: 'view.js', sha256,
  input: 'catalog.v1', output: 'selection.v1', capabilities: ['selection.emit'],
}
const approval = { id: manifest.id, version: manifest.version, sha256, allow: ['selection.emit'] }

test('reject invalid API, path, shapes and undeclared capability vocabulary', () => {
  for (const fields of [
    { apiVersion: 2 }, { apiVersion: '1' }, { input: 'everything' }, { output: 'rpc' },
    { id: '__proto__' }, { entry: '../view.js' }, { entry: 'https://example.org/a.js' },
    { version: 'latest' }, { capabilities: ['constructor'] }, { capabilities: ['gateway.rpc'] },
    { capabilities: ['selection.emit', 'selection.emit'] }, { extra: true },
  ]) {
    assert.throws(() => validateManifest({ ...manifest, ...fields }))
  }
})

test('pin ID, version and source to a host approval', async () => {
  assert.deepEqual(await authorizeView(manifest, source, approval), manifest)
  for (const change of [{ id: 'other.app' }, { version: '1.0.1' }, { sha256: 'a'.repeat(64) }]) {
    await assert.rejects(authorizeView({ ...manifest, ...change }, source, approval), /UNAPPROVED_VIEW/)
  }
  await assert.rejects(authorizeView(manifest, source + ' ', approval), /INTEGRITY_MISMATCH/)
  await assert.rejects(authorizeView({ ...manifest, capabilities: ['task.observe'] }, source, approval),
    /CAPABILITY_DENIED/)
})

test('catalog is a closed schema with distinct IDs and no attached raw records', () => {
  const item = { id: 'a', label: 'demo' }
  assert.deepEqual(validateInput({ title: 'test', items: [item] }).items, [item])
  for (const items of [[item, item], [{ ...item, raw: {} }], [null], [{ ...item, id: '' }]]) {
    assert.throws(() => validateInput({ title: 'test', items }), /INVALID_INPUT/)
  }
})
