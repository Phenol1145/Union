import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const treeModule = buildSync({
    entryPoints: [fileURLToPath(new URL('../src/builtins/unistorageDatasets.ts', import.meta.url))],
    platform: 'node', format: 'esm', bundle: true, write: false,
})
const { createDatasetTree } = await import('data:text/javascript;base64,' +
    Buffer.from(treeModule.outputFiles[0].contents).toString('base64'))

const code = {
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    TreeItem: class {
        constructor(label, collapsibleState) { Object.assign(this, { label, collapsibleState }) }
    },
    ThemeIcon: class { constructor(id) { this.id = id } },
}

test('system rows expand and open the two distinct tables even before connecting', async () => {
    const { children } = createDatasetTree(code, () => assert.fail('unexpected RPC'))
    const roots = await children()
    assert.deepEqual(roots.map(item => item.id), [
        'unistorage.datasets:systemTables', 'unistorage.datasets:tables', 'unistorage.datasets:graphs',
    ])
    assert.ok(roots.every(row => row.collapsibleState > 0))
    const system = await children(roots[0])
    assert.deepEqual(system.map(row => row.command?.command), ['unistorage.openSystemTable', 'unistorage.openSystemTable'])
    assert.deepEqual(system.map(row => row.command.arguments[0]), [
        { tableId: 'vault_plugin_mounts' }, { tableId: 'vault_files' },
    ])
    assert.deepEqual(await children(system[0]), [])
})

test('table and graph with the same ID open by category and never forward untrusted fields', async () => {
    const requests = []
    const dataset = {
        async list({ category }) {
            requests.push(category)
            return category === 'tables'
                ? [{ id: 'shared', name: '表', serverUrl: 'invalid', rows: [{ secret: true }] }, { name: 'missing id' }]
                : [{ meta: { id: 'shared', title: '图' }, payload: {} }]
        },
    }
    const { children } = createDatasetTree(code, () => ({ dataset }))
    const [, tables, graphs] = await children()
    const rows = await children(tables)
    assert.deepEqual(requests, ['tables'])
    assert.equal(rows.length, 1)
    const [table] = rows
    const [graph] = await children(graphs)
    assert.notEqual(table.id, graph.id)
    assert.equal(table.contextValue, 'unidataset.item')
    assert.equal(graph.contextValue, 'unidataset.graphItem')
    assert.equal(table.command.command, 'unistorage.openDataset')
    assert.equal(graph.command.command, 'unistorage.openDataset')
    assert.deepEqual(table.command.arguments, [{ category: 'tables', id: 'shared', name: '表' }])
    assert.deepEqual(graph.command.arguments, [{ category: 'graphs', id: 'shared', name: '图' }])
    assert.deepEqual(await children(table), [])
    assert.deepEqual(requests, ['tables', 'graphs'])
})

test('only confirmed retired .sort entries are suppressed, and user tables remain visible', async () => {
    const dataset = {
        async list() {
            return [
                { id: 'sort_table_vault', name: 'Vault', virtualFolder: '.sort' },
                { id: 'sort_table_mine', name: 'Mine', virtualFolder: '.sort' },
            ]
        },
        async listVirtualFolders() {
            return { folders: [{ system: true, id: '.sort', items: [{ category: 'tables', id: 'sort_table_vault' }] }] }
        },
    }
    const { children } = createDatasetTree(code, () => ({ dataset }))
    const [, tables] = await children()
    assert.deepEqual((await children(tables)).map(row => row.datasetId), ['sort_table_mine'])
})

test('connection failure offers retry without leaking details, and the next expansion fetches fresh rows', async () => {
    let rows
    const dataset = {
        async list() {
            if (!rows) throw new Error('secret backend URL')
            return rows
        },
    }
    const { children } = createDatasetTree(code, () => ({ dataset }))
    const [, , graphs] = await children()
    const [error] = await children(graphs)
    assert.equal(error.command.command, 'unistorage.refreshDatasets')
    assert.doesNotMatch(JSON.stringify(error), /secret backend URL/)
    rows = []
    const [empty] = await children(graphs)
    assert.equal(empty.command.command, 'unistorage.newDataset')
    assert.deepEqual(empty.command.arguments, [{ category: 'graphs' }])
    rows = [{ id: 'fresh', title: '新增' }]
    const [item] = await children(graphs)
    assert.equal(item.datasetId, 'fresh')
    assert.equal(item.label, '新增')
})
