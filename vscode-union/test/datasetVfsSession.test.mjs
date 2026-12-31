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

function fixture(t, shortId = 'unistorage') {
    const calls = []
    const panels = []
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
            openSkeletonPanel(opts) {
                const sent = []
                const panel = {
                    ...opts, reveal() { this.revealed = true },
                    sent, webview: {
                        onDidReceiveMessage(fn) { this.send = fn; return { dispose() {} } },
                        async postMessage(msg) { sent.push(msg); return true },
                    },
                    onDidDispose(fn) { this.dispose = fn; return { dispose() {} } },
                }
                panels.push(panel)
                return panel
            },
        },
    }
    const api = { id: 'union.' + shortId, hostService: name => services[name] }
    const controller = new DatasetRuntimeController({ api, shortId })
    controller.getGatewayClient = () => client
    t.after(() => controller.dispose())
    return { controller, calls, client, panels }
}

const network = {
    ...graph, name:'Network', extra:'keep', bgRadius:120,
    nodeTypes: [{ id:'n', name:'N', color:'#112233', custom:1 }],
    edgeTypes: [{ id:'e', directed:true, params:{ linkStrength:0.5, custom:2 } }],
    nodes:[{id:'a', props:{x:42}}, {id:'b'}], edges:[{id:'ab',from:'a',to:'b',typeId:'e',notes:'keep'}],
}

test('graph toolbar starts a scripted simulation bound to the original graph and saves only parameters', async t => {
    const { controller, panels, calls, client } = fixture(t)
    client.read = () => ({ data:{...network,filePath:'never.usgd'}, hash:'v1' })
    const original = await controller.openSession(request('graphs'))
    const editor = original.panel.webview
    await editor.send({type:'open-dynamics', id:'wrong'})
    assert.equal(panels.length, 2)
    const sim = panels[1]
    assert.equal(sim.viewType, 'unistorage.dynamics')
    assert.equal(sim.webview.options.enableScripts, true)
    assert.match(sim.webview.html,/requestAnimationFrame/)
    await sim.webview.send({type:'ready'})
    assert.deepEqual(sim.sent[0].data,network)
    await editor.send({type:'open-dynamics'})
    assert.equal(panels.length, 2)
    assert.ok(sim.revealed)
    const edit = {type:'dynamics-save',seq:7,auto:true,data:{
        id:'fake', nodes:[], edges:[], extra:'wrong', name:'wrong', filePath:'bad', bgRadius:210,
        nodeTypes:[{id:'n', name:'wrong', color:'#abcdef'}], bgMatrix:{n:{n:0.3}},
        edgeTypes:[{id:'e',directed:false,params:{linkStrength:-0.2,custom:999}}],
    }}
    await sim.webview.send(edit)
    assert.equal(sim.sent.at(-1).ok,true)
    assert.equal(sim.sent.at(-1).seq,7)
    const {ns,method,params} = calls.at(-1)
    assert.equal(ns,'storage.vfs')
    assert.equal(method,'saveDataset')
    assert.equal(params.expectedHash,'v1')
    assert.equal(params.expectedVaultRoot,'/source')
    assert.equal(params.resourceId,'pointer:graphs')
    assert.deepEqual(params.data,{...network,updatedAt:params.data.updatedAt,bgRadius:210,
        bgMatrix:{n:{n:0.3}},nodeTypes:[{...network.nodeTypes[0],color:'#abcdef'}],
        edgeTypes:[{id:'e',directed:false,params:{linkStrength:-0.2,custom:2}}]})
    assert.equal(original.panel.sent.at(-1).data.bgRadius,210)
    assert.equal(original.vfsHash,'saved')
    client.save = () => { throw Object.assign(Error('stale'),{code:'CONFLICT'}) }
    await sim.webview.send({...edit,seq:8})
    assert.equal(calls.at(-1).params.expectedHash,'saved')
    assert.ok(sim.sent.some(msg=>msg.type==='save-result' && !msg.ok && msg.seq===8))
    client.read = () => ({data:{...network,bgRadius:99},hash:'v3'})
    await sim.webview.send({type:'reload'})
    assert.equal(sim.sent.at(-1).type,'external-change')
    assert.equal(sim.sent.at(-1).data,undefined)
    await sim.webview.send({type:'reload',discard:true})
    assert.equal(sim.sent.at(-1).data.bgRadius,99)
    await sim.webview.send(edit)
    assert.equal(calls.at(-1).params.expectedHash,'v3')
    sim.dispose()
    await editor.send({type:'open-dynamics'})
    assert.equal(panels.length,3)
})

test('setting a force back to zero removes that cell without discarding unrelated graph metadata', async t => {
    const { controller, client, panels, calls } = fixture(t)
    const data = { ...network, bgMatrix: { n: { n: 0.6, legacy: 0.2 }, extra: { n: 0.3 } } }
    client.read = () => ({ data, hash:'initial' })
    await controller.openDynamics(request('graphs'))
    const sim = panels[0].webview
    await sim.send({type:'ready'})
    // The renderer represents zero by omitting an entry in its sparse matrix.
    await sim.send({type:'dynamics-save',data:{bgMatrix:{}}})
    assert.deepEqual(calls.at(-1).params.data.bgMatrix,{ n:{legacy:0.2}, extra:{n:0.3} })
    assert.equal(data.bgMatrix.n.n,0.6)
})

test('physical UniData simulation resolves its pointer and refuses missing versions and out-of-scope targets', async t => {
    const {controller,client,panels,calls}=fixture(t,'unidata')
    client.server={info:async()=>({vaultRoot:'/source'})}
    client.pointer={resolvePointer:async args=>{
        assert.equal(args.idOrAlias,'unidataset://graphs/same')
        return {id:'abc'}
    }}
    assert.equal((await controller.openDynamics(request())).ok,false)
    assert.equal(panels.length,0)
    const editor = await controller.openSession({category:'tables',id:'same'})
    await editor.panel.webview.send({type:'open-dynamics'})
    assert.equal(panels.length,1)
    assert.equal((await controller.openDynamics({category:'graphs',id:'same'})).ok,true)
    const sim=panels[1]
    assert.equal(sim.viewType,'unidata.dynamics')
    client.read=()=>({data:network})
    await sim.webview.send({type:'ready'})
    assert.ok(sim.sent.at(-1).error)
    assert.equal(calls[0].params.resourceId,'abc')
    await sim.webview.send({type:'dynamics-save',data:{bgRadius:120}})
    assert.equal(sim.sent.at(-1).ok,false)
    assert.equal(calls.length,1)
})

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
