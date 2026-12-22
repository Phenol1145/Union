import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistorage-systables-test-'))
const require = createRequire(import.meta.url)

let helpers

before(async () => {
  await build({
    entryPoints: [path.join(root, 'src', 'systemTablesHelpers.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(tempDir, 'systemTablesHelpers.js'),
    logLevel: 'silent',
  })
  helpers = require(path.join(tempDir, 'systemTablesHelpers.js'))
})

after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('.ustd / .usgd manifest & path resolution', () => {
  it('registers .ustd and .usgd languages and grammars in package.json', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    assert.equal(pkg.version, '0.6.7')

    const ustdLang = pkg.contributes.languages.find((l) => l.id === 'unistorage-table-db')
    const usgdLang = pkg.contributes.languages.find((l) => l.id === 'unistorage-graph-db')
    assert.ok(ustdLang, 'unistorage-table-db language missing')
    assert.ok(usgdLang, 'unistorage-graph-db language missing')
    assert.ok(ustdLang.extensions.includes('.ustd'))
    assert.ok(usgdLang.extensions.includes('.usgd'))
    assert.ok(ustdLang.aliases.includes('UniStorage Table Database (.ustd)'))
    assert.ok(usgdLang.aliases.includes('UniStorage Graph Database (.usgd)'))

    const ustdGrammar = pkg.contributes.grammars.find((g) => g.language === 'unistorage-table-db')
    const usgdGrammar = pkg.contributes.grammars.find((g) => g.language === 'unistorage-graph-db')
    assert.ok(ustdGrammar && fs.existsSync(path.resolve(root, ustdGrammar.path)))
    assert.ok(usgdGrammar && fs.existsSync(path.resolve(root, usgdGrammar.path)))
  })

  it('resolves .ustd and .usgd relative paths for tables, graphs, and system tables', () => {
    assert.equal(helpers.getDatasetFileExtension('tables'), '.ustd')
    assert.equal(helpers.getDatasetFileExtension('graphs'), '.usgd')
    assert.equal(helpers.getDatasetFileExtension('excerpts'), null)
    assert.equal(helpers.resolveDatasetDbFileRelPath('tables', 'abc-123'), 'UniMaterials/tables/abc-123.ustd')
    assert.equal(helpers.resolveDatasetDbFileRelPath('graphs', 'g-9'), 'UniMaterials/graphs/g-9.usgd')
    assert.equal(
      helpers.resolveDatasetDbFileRelPath('systemTable', 'vault_plugin_mounts'),
      'UniMaterials/tables/vault_plugin_mounts.ustd',
    )
    assert.equal(
      helpers.resolveDatasetDbFileRelPath('systemTable', 'vault_files'),
      'UniMaterials/tables/vault_files.ustd',
    )
  })
})

describe('System Tables read-only vs appendable column enforcement', () => {
  it('distinguishes readonly core columns from appendable editable columns', () => {
    const fileCols = helpers.DEFAULT_SYSTEM_TABLE_COLUMNS.vault_files
    const nameCol = fileCols.find((c) => c.key === 'name')
    const tagsCol = fileCols.find((c) => c.key === 'tags')
    const noteCol = fileCols.find((c) => c.key === 'note')

    assert.equal(helpers.isSystemTableColumnReadonly(nameCol), true)
    assert.equal(helpers.canEditSystemTableCell(nameCol), false)
    assert.equal(helpers.isSystemTableColumnReadonly(tagsCol), false)
    assert.equal(helpers.canEditSystemTableCell(tagsCol), true)
    assert.equal(helpers.canEditSystemTableCell(noteCol), true)
    assert.equal(helpers.canEditSystemTableCell(undefined), false)
  })

  it('parses inline cell inputs for tags, rating, numbers, booleans, and text', () => {
    assert.deepEqual(helpers.parseSystemTableCellValue({ key: 'tags', valueType: 'tags' }, 'a, b， a'), ['a', 'b'])
    assert.equal(helpers.parseSystemTableCellValue({ key: 'rating', valueType: 'number' }, '9'), 5)
    assert.equal(helpers.parseSystemTableCellValue({ key: 'rating', valueType: 'number' }, '-1'), 0)
    assert.equal(helpers.parseSystemTableCellValue({ key: 'score', valueType: 'number' }, '12.5'), 12.5)
    assert.equal(helpers.parseSystemTableCellValue({ key: 'note', valueType: 'text' }, '  important  '), 'important')
  })

  it('blocks patching read-only columns and calls storage.systemTables.patchRow for appendable columns', async () => {
    const calls = []
    const okClient = {
      async call(ns, method, params) {
        calls.push({ ns, method, params })
        return { ok: true }
      },
    }

    await assert.rejects(
      () =>
        helpers.patchSystemTableRow(okClient, {
          tableId: 'vault_files',
          rowKey: 'workspace://demo.md',
          field: 'name',
          value: 'hacked.md',
        }),
      /只读核心列不可编辑/,
    )

    const res = await helpers.patchSystemTableRow(okClient, {
      tableId: 'vault_files',
      rowKey: 'workspace://demo.md',
      field: 'note',
      value: '已审核',
    })
    assert.equal(res.ok, true)
    assert.equal(res.fallback, false)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].ns, 'storage')
    assert.equal(calls[0].method, 'systemTables.patchRow')
    assert.equal(calls[0].params.tableId, 'vault_files')
    assert.equal(calls[0].params.rowKey, 'workspace://demo.md')
    assert.equal(calls[0].params.field, 'note')
    assert.equal(calls[0].params.value, '已审核')
  })

  it('degrades gracefully when daemon has not been restarted yet (METHOD_NOT_FOUND)', async () => {
    const failingClient = {
      async call() {
        throw new Error('METHOD_NOT_FOUND')
      },
    }

    const listRes = await helpers.fetchSystemTablesList(failingClient)
    assert.equal(listRes.fallback, true)
    assert.deepEqual(
      listRes.tables.map((t) => t.id),
      ['vault_plugin_mounts', 'vault_files'],
    )

    const queryRes = await helpers.querySystemTable(
      failingClient,
      'vault_plugin_mounts',
      [{ rowKey: 'v:workspace:unimap', cells: { vaultName: 'demo', pluginId: 'UniMap', space: 'workspace' } }],
    )
    assert.equal(queryRes.fallback, true)
    assert.equal(queryRes.rows.length, 1)
    assert.ok(queryRes.columns.some((c) => c.key === 'pluginId' && c.readonly === true))
    assert.ok(queryRes.columns.some((c) => c.key === 'note' && c.readonly === false))

    const patchRes = await helpers.patchSystemTableRow(failingClient, {
      tableId: 'vault_plugin_mounts',
      rowKey: 'v:workspace:unimap',
      field: 'owner',
      value: 'alice',
    })
    assert.equal(patchRes.ok, true)
    assert.equal(patchRes.fallback, true)

    const syncRes = await helpers.syncDatasetDbFiles(failingClient)
    assert.equal(syncRes.ok, false)
    assert.equal(syncRes.fallback, true)
  })

  it('normalizes dataset.syncFiles response counts cleanly', async () => {
    const syncClient = {
      async call(ns, method) {
        assert.equal(ns, 'dataset')
        assert.equal(method, 'syncFiles')
        return {
          tablesCount: 3,
          graphsCount: 2,
          paths: [
            'UniMaterials/tables/a.ustd',
            'UniMaterials/tables/b.ustd',
            'UniMaterials/tables/c.ustd',
            'UniMaterials/graphs/g1.usgd',
            'UniMaterials/graphs/g2.usgd',
          ],
        }
      },
    }
    const res = await helpers.syncDatasetDbFiles(syncClient)
    assert.equal(res.ok, true)
    assert.equal(res.fallback, false)
    assert.equal(res.tablesCount, 3)
    assert.equal(res.graphsCount, 2)
    assert.equal(res.totalCount, 5)
  })
})
