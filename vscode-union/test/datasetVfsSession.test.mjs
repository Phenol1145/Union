import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const bundle = buildSync({
    entryPoints: [fileURLToPath(new URL('../../vscode-unimaterials/src/datasets/singleHostEngine.ts', import.meta.url))],
    platform: 'node', format: 'cjs', bundle: true, external: ['vscode'], write: false,
})
const output = {}
new Function('module', 'require', bundle.outputFiles[0].text)(output, createRequire(import.meta.url))
const { DatasetRuntimeController } = output.exports

const table = {
    id: 'same', name: '原表', columns: [{ id: 'c', name: 'A' }], rows: [{ id: 'r', cells: { c: 'first' } }],
}
const binding = { revision: 3, elements: [{ rowId: 'r', columnId: 'c', elementId: 'stable' }] }
const graph = { id: 'same', name: '原图', nodes: [{ id: 'start' }], edges: [] }
const request = (category = 'tables') => ({
    category, id: 'same', name: '别名', autoLoad: true,
    vfs: { resourceId: 'pointer:' + category, expectedVaultRoot: '/source' },
})

function fixture(t) {
    const calls = []
    const client = {
        dataset: {
            async read() { throw Error('unexpected dataset.read') },
            async save() { throw Error('unexpected dataset.save') },
        },
        async call(ns, method, params) {
            calls.push({ ns, method, params })
            if (method === 'readDataset') return client.read(params)
            if (method === 'saveDataset') return client.save(params)
            throw Error('unexpected method ' + ns + '.' + method)
        },
        read({ category }) {
            return { data: category === 'tables' ? { ...table, filePath: 'physical.ustd', tensorBinding: binding } : graph,
                hash: 'initial' }
        },
        save() { return { hash: 'saved', tensorBinding: { ...binding, revision: 4 } } },
    }
    const services = {
        'union.capabilities': { getModule() {} },
        'union.selection': { emitSelection() {} },
        'union.documents': {
            openDocument({ uri }) { return { docKey: uri } },
            stageDocumentDraft() {},
            saveDocument({ persist }) { return persist() },
        },
        'union.vscodeUi': {
            openSkeletonPanel() {
                const sent = []
                return {
                    sent, webview: {
                        onDidReceiveMessage(fn) { this.send = fn; return { dispose() {} } },
                        async postMessage(msg) { sent.push(msg); return true },
                    },
                    onDidDispose(fn) { this.dispose = fn; return { dispose() {} } },
                }
            },
        },
    }
    const api = { id: 'union.unistorage', hostService: name => services[name] }
    const controller = new DatasetRuntimeController({ api, shortId: 'unistorage' })
    controller.getGatewayClient = () => client
    t.after(() => controller.dispose())
    return { controller, calls, client }
}

test('a logical table uses one original snapshot on open and ready, and keeps element references across saves', async t => {
    const { controller, calls } = fixture(t)
    const input = request()
    const session = await controller.openSession(input)
    input.vfs.resourceId = 'mutated'
    const { panel, sessionId } = session
    await panel.webview.send({ type: 'ready' })
    const params = { category: 'tables', id: 'same', resourceId: 'pointer:tables', expectedVaultRoot: '/source', includeTensor: true }
    assert.deepEqual(calls, [{ ns: 'storage.vfs', method: 'readDataset', params }])
    assert.deepEqual(panel.sent[0].data, table)
    assert.equal((await controller.copyCellRef(sessionId, 'r', 'c')).uri, 'unidataset://tables/same#cell=r:c&element=stable')
    controller.setCellValue(sessionId, 'r', 'c', 'second')
    await controller.saveToGateway(sessionId)
    assert.equal((await controller.copyCellRef(sessionId, 'r', 'c')).revision, 4)
    assert.deepEqual(calls[1], { ns: 'storage.vfs', method: 'saveDataset', params: {
        ...params, expectedHash: 'initial',
        data: { ...table, rows: [{ id: 'r', cells: { c: 'second' } }], updatedAt: calls[1].params.data.updatedAt },
    } })
    await controller.saveToGateway(sessionId)
    assert.equal(calls[2].params.expectedHash, 'saved')
})

test('graph reopen and webview save cannot redirect the original or persist transport fields', async t => {
    const { controller, calls } = fixture(t)
    const original = await controller.openSession(request('graphs'))
    const { panel } = await controller.reopenSession(original.sessionId)
    await panel.webview.send({ type: 'ready' })
    const params = { category: 'graphs', id: 'same', resourceId: 'pointer:graphs', expectedVaultRoot: '/source', includeTensor: false }
    assert.deepEqual(calls, Array(2).fill({ ns: 'storage.vfs', method: 'readDataset', params }))
    const nodes = [...graph.nodes, { id: 'next' }]
    await panel.webview.send({ type: 'save', seq: 1, id: 'bad', category: 'tables', expectedHash: 'bad',
        data: { ...graph, id: 'bad', nodes, filePath: 'bad', tensorBinding: binding, vfs: {}, resourceId: 'bad', expectedHash: 'bad' } })
    assert.equal(panel.sent.at(-1).ok, true)
    assert.deepEqual(calls[2], { ns: 'storage.vfs', method: 'saveDataset', params: {
        ...params, expectedHash: 'initial', data: { ...graph, nodes, updatedAt: calls[2].params.data.updatedAt },
    } })
    const rename = await controller.editorCommand('unistorage.renameDatasetItem', { newName: '别名' })
    assert.equal(rename.ok, false)
})

test('ready during auto-load shares the same read and a later ready cannot clear a conflict', async t => {
    const { controller, calls, client } = fixture(t)
    let release
    client.read = () => new Promise(resolve => { release = resolve })
    const opening = controller.openSession(request('graphs'))
    const { panel, sessionId } = controller.getActiveSession()
    const ready = panel.webview.send({ type: 'ready' })
    await Promise.resolve()
    assert.equal(calls.length, 1)
    release({ data: graph, hash: 'first' })
    await Promise.all([opening, ready])
    client.read = () => ({ data: graph, hash: 'newer' })
    client.save = () => { throw Error('conflict') }
    await panel.webview.send({ type: 'save', seq: 1, data: graph })
    assert.equal(panel.sent.at(-1).ok, false)
    await panel.webview.send({ type: 'ready' })
    await assert.rejects(controller.saveToGateway(sessionId), /conflict/)
    assert.deepEqual(calls.slice(1).map(c => c.params.expectedHash), ['first', 'first'])
    await panel.webview.send({ type: 'reload' })
    await assert.rejects(controller.saveToGateway(sessionId), /conflict/)
    assert.equal(calls.at(-1).params.expectedHash, 'newer')
})

test('missing hashes, invalid targets and RPC errors fail closed with no legacy fallback', async t => {
    const { controller, calls, client } = fixture(t)
    const { sessionId } = await controller.openSession({ ...request(), autoLoad: false })
    await assert.rejects(controller.saveToGateway(sessionId))
    assert.equal(calls.length, 0)
    client.save = () => ({})
    await controller.loadFromGateway(sessionId)
    await assert.rejects(controller.saveToGateway(sessionId))
    await assert.rejects(controller.saveToGateway(sessionId))
    assert.equal(calls.length, 2)
    client.read = () => ({ data: table })
    await assert.rejects(controller.openSession(request()))
    client.read = () => ({ data: { ...table, id: 'other' }, hash: 'other' })
    await assert.rejects(controller.openSession(request()))
    client.read = () => { throw Error('method unavailable') }
    await assert.rejects(controller.openSession(request()), /method unavailable/)
    assert.deepEqual(calls.map(c => c.method), ['readDataset', 'saveDataset', 'readDataset', 'readDataset', 'readDataset'])
})

test('a physical graph session keeps its unbound read/save path', async t => {
    const { controller, calls, client } = fixture(t)
    client.dataset.read = async () => graph
    let saved
    client.dataset.save = async args => { saved = args }
    const { sessionId } = await controller.openSession({ category: 'graphs', id: 'same', autoLoad: true })
    await controller.saveToGateway(sessionId)
    assert.equal(saved.id, 'same')
    assert.deepEqual(saved.data.nodes, graph.nodes)
    assert.deepEqual(calls, [])
})

test('logical draft keys isolate vaults and replacement resources without depending on the display alias', async t => {
    const { controller } = fixture(t)
    const base = request()
    const key = async opts => (await controller.openSession({ ...base, ...opts })).docKey
    const first = await key({})
    assert.equal(await key({ name: '新别名' }), first)
    assert.notEqual(await key({ vfs: { ...base.vfs, expectedVaultRoot: '/other' } }), first)
    assert.notEqual(await key({ vfs: { ...base.vfs, resourceId: 'replacement' } }), first)
    assert.notEqual(await key({ vfs: undefined, autoLoad: false }), first)
    assert.doesNotMatch(first, /source/)
})

test('failed reload leaves dirty content intact, blocks saves and cannot silently reload on ready', async t => {
    const { controller, client, calls } = fixture(t)
    const { panel, sessionId } = await controller.openSession(request('graphs'))
    await panel.webview.send({ type: 'ready' })
    await panel.webview.send({ type: 'dirty', value: true })
    client.read = () => { throw Error('original not found') }
    await panel.webview.send({ type: 'reload' })
    assert.equal(panel.sent.at(-1).type, 'external-change')
    assert.equal(panel.sent.at(-1).error, 'original not found')
    assert.equal(controller.getSnapshot(sessionId).dirty, true)
    await panel.webview.send({ type: 'ready' })
    await assert.rejects(controller.saveToGateway(sessionId))
    assert.deepEqual(calls.map(c => c.method), ['readDataset', 'readDataset'])
})

test('external callers cannot send a bound session to a different server, including on reopen', async t => {
    const { controller, client } = fixture(t)
    controller.getGatewayClient = url => {
        assert.equal(url, 'http://original')
        return client
    }
    const { sessionId } = await controller.openSession({ ...request(), serverUrl: 'http://original' })
    await controller.loadFromGateway(sessionId, 'http://other')
    await controller.saveToGateway(sessionId, 'http://other')
    await controller.reopenSession(sessionId, { serverUrl: 'http://other' })
})

test('legacy direct edits require a current original session, even after leaving a logical view', async t => {
    const { controller } = fixture(t)
    const logical = await controller.openSession(request())
    const original = await controller.openSession({ category: 'tables', id: 'same' })
    assert.equal(controller.isOriginalSession(logical.sessionId), false)
    assert.equal(controller.isOriginalSession(original.sessionId), true)
    original.panel.dispose()
    assert.equal(controller.isOriginalSession(original.sessionId), false)
})
