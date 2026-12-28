import assert from 'node:assert/strict'
import test from 'node:test'
import { createStorageNav, datasetTarget } from '../src/builtins/unistorageNav.ts'

const code = {
    TreeItemCollapsibleState: { None: 0, Collapsed: 1 },
    TreeItem: class {
        constructor(label, collapsibleState) { Object.assign(this, {label,collapsibleState}) }
    },
    ThemeIcon: class { constructor(id) { this.id = id } },
}

test('logical views and all three spaces have working actions, query lazily, and load again on refresh',async () => {
    let loads = 0
    const views = [{id:'foo', name:'已归档', serverUrl:'bad', builtin:false}]
    const client = {
        storage: {
            views: { list: async () => { loads++; return {views,vaultScope:'vault='+'a'.repeat(64)} } },
            zones: { list: async () => ({zones:[{space:'materials',label:'文献',relPath:'Papers'}]}) },
        },
        vault: { listEntries: async ({dir}) => dir
            ? [{kind:'map',path:'a/test.um'},{kind:'map',path:'../bad.um'},{kind:'map',path:'a/nested/skip.um'}]
            : [{kind:'folder',path:'a'}] },
        product: { list: async () => [{type:'file',relPath:'out.pdf'}] },
    }
    const nav = createStorageNav(code, () => client)
    const [bases,materials,workspace,product] = await nav.children()
    assert.equal(loads,0)
    for (const item of [bases,materials,workspace,product]) {
        assert.ok(item.collapsibleState)
        assert.ok(item.command?.command)
    }
    const selected = (await nav.children(bases))[0]
    assert.deepEqual(selected.command.arguments,[{domain:'views',baseViewId:'foo'}])
    assert.equal(selected.vaultScope,'vault='+'a'.repeat(64))
    assert.equal(selected.serverUrl,undefined)
    views.push({id:'bar',name:'技术'})
    assert.equal((await nav.children(bases)).length,2)
    assert.equal(loads,2)
    const [zone] = await nav.children(materials)
    assert.deepEqual(zone.command.arguments,[{tab:'materials',materialZone:'Papers'}])
    const [dir] = await nav.children(workspace)
    const maps = await nav.children(dir)
    assert.equal(maps.length,1)
    assert.deepEqual(maps[0].command.arguments,[{tab:'workspace',workspaceFile:'a/test.um'}])
    assert.deepEqual(await nav.children(maps[0]),[])
    const [pdf] = await nav.children(product)
    assert.deepEqual(pdf.command.arguments,[{tab:'product',productFile:'out.pdf'}])
})
test('a missing connection produces retry instead of synthetic data',async () => {
    const nav=createStorageNav(code,()=>{ throw Error('offline') })
    for (const item of await nav.children()) {
        const [retry] = await nav.children(item)
        assert.equal(retry.command.command,'unistorage.checkServer')
    }
})
test('tree item IDs are never sent as dataset IDs for context menu commands', () => {
    assert.deepEqual(datasetTarget({kind:'item',id:'unistorage.datasets:tables:x',datasetId:'x',name:'X',category:'tables',serverUrl:'bad'}),
        {id:'x',name:'X',category:'tables'})
    assert.deepEqual(datasetTarget({kind:'category',category:'graphs',id:'unistorage.datasets:graphs'}), {category:'graphs'})
    const direct={category:'tables',id:'real',serverUrl:'explicit'}
    assert.equal(datasetTarget(direct),direct)
})

test('new logical views persist a valid unique ID before opening, with no file operation on cancel or vault switch',async () => {
    const saved = []
    let root = 'one', name = '研究', layout = 'table', switchVault = false
    const remote = {
        server:{info:async () => ({vaultRoot:root})},
        storage:{views:{
            upsert:async ({view}) => {saved.push(view);return {view}},
            get:async ({id})=>({view:saved.find(v=>v.id===id)}),
        }},
    }
    const nav = createStorageNav({...code,window:{
        showInputBox:async () => name,
        showQuickPick:async choices => {
            if (switchVault) root='two'
            return choices.find(c=>c.layout===layout)
        },
    }},()=>remote)
    const view = await nav.createView()
    assert.match(view.id,/^[a-z0-9][a-z0-9-]*$/)
    assert.equal(view.name,'研究')
    assert.equal((await nav.createView()).id===view.id,false)
    layout = ''
    assert.equal(await nav.createView(),undefined)
    name = undefined
    assert.equal(await nav.createView(),undefined)
    name = 'new'
    layout = 'list'
    switchVault = true
    await assert.rejects(nav.createView())
    assert.equal(saved.length,2)
})
