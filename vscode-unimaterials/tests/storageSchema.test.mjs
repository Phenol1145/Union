import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistorage-schema-test-'))
const require = createRequire(import.meta.url)

let helpers

before(async () => {
  await build({
    entryPoints: [path.join(root, 'src', 'materialsHelpers.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(tempDir, 'materialsHelpers.js'),
    external: ['@uni/gateway-client'],
    logLevel: 'silent',
  })
  helpers = require(path.join(tempDir, 'materialsHelpers.js'))
})

after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('Storage field schema categorization (readonly vs appendable)', () => {
  it('categorizes physical file columns as readonly and annotation/prop columns as appendable', () => {
    for (const key of ['name', 'space', 'zone', 'ext', 'mtime', 'file.name', 'relPath', 'physicalId']) {
      assert.equal(helpers.isReadonlyStorageField(key), true, `${key} should be readonly`)
      assert.equal(helpers.categorizeStorageField(key), 'readonly')
    }
    for (const key of ['tags', 'note', 'status', 'rating', 'prop.priority', 'prop.reviewer']) {
      assert.equal(helpers.isReadonlyStorageField(key), false, `${key} should be appendable`)
      assert.equal(helpers.categorizeStorageField(key), 'appendable')
    }
  })

  it('normalizes custom appendable field keys to prop.* while keeping built-in appendable keys intact', () => {
    assert.equal(helpers.normalizeStorageFieldKey('tags'), 'tags')
    assert.equal(helpers.normalizeStorageFieldKey('note'), 'note')
    assert.equal(helpers.normalizeStorageFieldKey('status'), 'status')
    assert.equal(helpers.normalizeStorageFieldKey('rating'), 'rating')
    assert.equal(helpers.normalizeStorageFieldKey('priority'), 'prop.priority')
    assert.equal(helpers.normalizeStorageFieldKey('prop.reviewer'), 'prop.reviewer')
    assert.equal(helpers.normalizeStorageFieldKey('  project phase  '), 'prop.project_phase')
  })

  it('normalizes server schema, preserves built-in fields, and merges extra metaKeys', () => {
    const schema = helpers.normalizeStorageSchema(
      {
        readonlyFields: [{ key: 'name', label: '名称', valueType: 'text', readonly: true }],
        appendableFields: [
          { key: 'priority', label: '优先级', valueType: 'select', options: ['高', '中', '低'] },
        ],
      },
      ['reviewer'],
    )
    assert.deepEqual(
      schema.readonlyFields.map((f) => f.key),
      ['name', 'space', 'zone', 'ext', 'mtime'],
    )
    assert.equal(schema.readonlyFields.every((f) => f.readonly === true), true)
    assert.ok(schema.appendableFields.some((f) => f.key === 'tags' && f.builtin === true))
    assert.ok(schema.appendableFields.some((f) => f.key === 'note' && f.label === '批注'))
    assert.ok(schema.appendableFields.some((f) => f.key === 'status' && f.valueType === 'select'))
    assert.ok(schema.appendableFields.some((f) => f.key === 'rating' && f.valueType === 'number'))
    const prio = schema.appendableFields.find((f) => f.key === 'prop.priority')
    assert.ok(prio)
    assert.deepEqual(prio.options, ['高', '中', '低'])
    assert.equal(prio.readonly, false)
    assert.ok(schema.appendableFields.some((f) => f.key === 'prop.reviewer'))
  })
})

describe('Inline field parsing & patch helpers', () => {
  it('parses tags, numbers, rating bounds, and text cleanly', () => {
    assert.deepEqual(helpers.parseInlineFieldValue('tags', 'tags', 'ai, llm， agents, ai'), ['ai', 'llm', 'agents'])
    assert.equal(helpers.parseInlineFieldValue('rating', 'number', '7'), 5)
    assert.equal(helpers.parseInlineFieldValue('rating', 'number', '-2'), 0)
    assert.equal(helpers.parseInlineFieldValue('prop.score', 'number', '42.5'), 42.5)
    assert.equal(helpers.parseInlineFieldValue('prop.score', 'number', 'not-a-num'), undefined)
    assert.equal(helpers.parseInlineFieldValue('note', 'text', '  important paper  '), 'important paper')
    assert.equal(helpers.parseInlineFieldValue('note', 'text', '   '), undefined)
  })

  it('applies meta field patches to StorageEntryRecord and ignores readonly fields', () => {
    const entry = {
      physicalId: 'workspace://UniPapers/demo.pdf',
      space: 'workspace',
      relPath: 'UniPapers/demo.pdf',
      name: 'demo.pdf',
      kind: 'file',
      tags: ['old'],
      properties: { existing: 'yes' },
    }
    const unchanged = helpers.applyMetaFieldPatchToEntry(entry, 'name', 'hacked.pdf')
    assert.equal(unchanged.name, 'demo.pdf')

    const withNote = helpers.applyMetaFieldPatchToEntry(entry, 'note', '重点精读')
    assert.equal(withNote.note, '重点精读')

    const withStatus = helpers.applyMetaFieldPatchToEntry(withNote, 'status', 'reading')
    assert.equal(withStatus.status, 'reading')
    assert.equal(withStatus.triageStatus, 'reading')

    const withProp = helpers.applyMetaFieldPatchToEntry(withStatus, 'prop.priority', '高')
    assert.equal(withProp.properties.priority, '高')
    assert.equal(withProp.properties.existing, 'yes')

    const clearedProp = helpers.applyMetaFieldPatchToEntry(withProp, 'prop.priority', '')
    assert.equal('priority' in clearedProp.properties, false)
  })

  it('degrades gracefully when storage.schema.* and storage.meta.patchField RPCs are unavailable', async () => {
    const failingClient = {
      async call() {
        throw new Error('METHOD_NOT_FOUND')
      },
    }
    const schema = await helpers.fetchStorageSchema(failingClient, ['customKey'])
    assert.equal(schema.fallback, true)
    assert.equal(schema.readonlyFields.length, 5)
    assert.ok(schema.appendableFields.some((f) => f.key === 'prop.customKey'))

    const upserted = await helpers.upsertStorageSchemaField(failingClient, {
      key: 'priority',
      label: '优先级',
      valueType: 'select',
      options: ['高', '低'],
    })
    assert.equal(upserted.fallback, true)
    assert.equal(upserted.field.key, 'prop.priority')

    const deletedBuiltin = await helpers.deleteStorageSchemaField(failingClient, 'tags')
    assert.equal(deletedBuiltin.ok, false)

    const deletedCustom = await helpers.deleteStorageSchemaField(failingClient, 'prop.priority')
    assert.equal(deletedCustom.ok, true)
    assert.equal(deletedCustom.fallback, true)

    const patched = await helpers.patchStorageEntryMetaField(
      failingClient,
      { physicalId: 'workspace://UniMap/a.um', field: 'note', value: '已审阅' },
      null,
    )
    assert.equal(patched.physicalId, 'workspace://UniMap/a.um')
    assert.equal(patched.note, '已审阅')

    await assert.rejects(
      () =>
        helpers.patchStorageEntryMetaField(failingClient, {
          physicalId: 'workspace://UniMap/a.um',
          field: 'name',
          value: 'x',
        }),
      /只读字段不可编辑/,
    )
  })
})
