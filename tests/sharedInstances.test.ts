import { describe, expect, it } from 'vitest'
import { createPinia } from 'pinia'
import { createMindMapDocument, createMindMapNode as node } from '@uni/unimap-engine'
import { useMapStore } from '@/stores/mapStore'
import { applySharedAction, createFollowSync, type SharedItem } from '@/services/sharedInstances'
import { dirtyTracker } from '@/services/db'

const id = 'f2b74119-fd10-4761-a3ce-c826f86b9289'
const revision = 'c387e82a-0b0d-4e3b-a1db-6f26164e5c92'
const follow = {id, mode:'follow' as const}
const pinned = {id, mode:'pinned' as const, revision}
function editor() {
    const store = useMapStore(createPinia())
    const root = node({id:'root', text:'主题', children:[
        node({id:'a', parentId:'root', text:'正文', style:{color:'#112233'}, position:{x:1,y:2},
            data:{typeId:'book', nodeKind:'block', entityView:{id:'source'}, note:'说明'},
            children:[node({id:'b', parentId:'a', text:'子节点'})]}),
    ]})
    store.loadDocument(createMindMapDocument({root}))
    return store
}
const item: SharedItem = {
    id, revision, shareStyle:false,
    node:node({id:'payload', text:'正文', data:{typeId:'book', note:'说明'}}),
}

describe('公共实例', () => {
    it('keeps pins read-only across text, properties and shared style but allows local view and child edits', () => {
        const store = editor()
        const target = store.findNode('a')!
        target.data!.shared = {...pinned, shareStyle:true}
        store.updateNodeText('a', '不可写')
        store.updateNodeData('a', {note:'不可写'})
        store.updateNodeStyle('a', {color:'#999999'})
        expect(target.text).toBe('正文')
        expect(target.data?.note).toBe('说明')
        expect(target.style?.color).toBe('#112233')
        expect(store.canUndo).toBe(false)
        store.updateNodeData('a', {entityView:{id:'list'}})
        store.addChild('a', '本地')
        expect(target.data?.entityView).toEqual({id:'list'})
        expect(target.children[1].text).toBe('本地')
        target.data!.shared = pinned
        store.updateNodeStyle('a', {color:'#999999'})
        expect(target.style?.color).toBe('#999999')
    })
    it('mirrors a single edit within one history step without changing local views or pins', () => {
        const store = editor()
        const parent = store.findNode('a')!
        parent.data!.shared = follow
        for (const mode of ['follow','pinned'] as const) applySharedAction(store, 'a', {kind:'insert', mode, item})
        const [,live,snapshot] = parent.children
        const sync = createFollowSync()
        sync(store.document.root)
        store.updateNodeText(live.id, '新内容')
        sync(store.document.root)
        expect(parent.text).toBe('新内容')
        expect(parent.data?.entityView).toEqual({id:'source'})
        expect(parent.style?.color).toBe('#112233')
        expect(snapshot.text).toBe('正文')
        store.undo()
        sync(store.document.root)
        expect(store.findNode('a')?.text).toBe('正文')
        expect(store.findNode(live.id)?.text).toBe('正文')
        store.redo()
        sync(store.document.root)
        expect(store.findNode('a')?.text).toBe('新内容')
        expect(store.findNode(live.id)?.text).toBe('新内容')
        store.updateNodeData('a', {note:'新说明'})
        sync(store.document.root)
        expect(store.findNode(live.id)?.data?.note).toBe('新说明')
    })
    it('never picks a winner between concurrent edits, a fresh insert and a dirty instance, or after reload', () => {
        const store = editor()
        const parent = store.findNode('a')!
        parent.data!.shared = follow
        const sync = createFollowSync()
        sync(store.document.root)
        parent.text = '未保存'
        applySharedAction(store, 'a', {kind:'insert', mode:'follow', item})
        const live = parent.children[1]
        sync(store.document.root)
        expect(live.text).toBe('正文')
        expect(parent.text).toBe('未保存')
        parent.text = '正文'
        sync(store.document.root)
        parent.text = '甲'
        live.text = '乙'
        sync(store.document.root)
        expect([parent.text,live.text]).toEqual(['甲','乙'])
        parent.text = '丙'
        sync(store.document.root)
        expect([parent.text,live.text]).toEqual(['丙','乙'])
        store.loadDocument(JSON.parse(JSON.stringify(store.document)))
        sync(store.document.root)
        expect(store.findNode(live.id)?.text).toBe('乙')
    })
    it('keeps the last common value across a temporary invalid edit and mirrors the corrected typed value', () => {
        const store = editor()
        const parent = store.findNode('a')!
        parent.text = '5'
        parent.data = {valueType:'integer', shared:follow}
        const numeric = {...item, node:node({text:'5', data:{valueType:'integer'}})}
        applySharedAction(store, 'a', {kind:'insert', mode:'follow', item:numeric})
        const live = parent.children[1]
        const sync = createFollowSync()
        sync(store.document.root)
        store.updateNodeText(live.id, '暂未完成')
        sync(store.document.root)
        expect(parent.text).toBe('5')
        store.updateNodeText(live.id, '-13')
        sync(store.document.root)
        expect(parent.text).toBe('-13')
    })
    it('publishes in place with a new v4 id, without sharing style or local structure, and supports undo', () => {
        const store = editor()
        const target = store.findNode('a')!
        const before = JSON.parse(JSON.stringify(target))
        applySharedAction(store, 'a', {kind:'publish'})
        const binding = target.data?.shared
        expect(binding).toEqual({mode:'follow', id:expect.stringMatching(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)})
        expect(target).toMatchObject(before)
        expect(() => applySharedAction(store, 'a', {kind:'publish'})).toThrow()
        store.undo()
        expect(store.findNode('a')).toEqual(before)
        store.redo()
        expect(store.findNode('a')?.data?.shared).toEqual(binding)
        applySharedAction(store, 'a', {kind:'detach'})
        expect(store.findNode('a')).toEqual(before)
    })
    it.each([{ref:{docId:'d', nodeId:'n'}}, {query:{source:'graph' as const, version:1 as const,view:'graph' as const}},
        {nodeKind:'edge-type' as const}, {codeView:{codeId:'c'}}])('refuses incompatible publication %j before history', data => {
        const store = editor()
        store.findNode('a')!.data = data
        expect(() => applySharedAction(store, 'a', {kind:'publish'})).toThrow()
        expect(store.canUndo).toBe(false)
    })
    it('inserts independent local occurrences and gives ordinary recursive paste only unbound copies', () => {
        const store = editor()
        const parent = store.findNode('a')!
        parent.data!.shared = follow
        parent.isExpanded = false
        const styled = {...item, shareStyle:true, node:{...item.node, style:{color:'#222222'}}}
        for (const mode of ['follow','pinned','copy'] as const) {
            applySharedAction(store, 'a', {kind:'insert', mode, item:styled})
        }
        const [, live, snapshot, copy] = parent.children
        expect(parent.isExpanded).toBe(true)
        expect(new Set([live.id,snapshot.id,copy.id,styled.node.id]).size).toBe(4)
        expect(live).toMatchObject({text:'正文',parentId:'a',children:[],data:{shared:{...follow,shareStyle:true}}})
        expect(snapshot.data?.shared).toEqual({...pinned,shareStyle:true})
        expect(copy.data?.shared).toBeUndefined()
        expect(copy.style).toEqual(styled.node.style)
        expect(copy.data?.typeId).toBe('book')
        expect(store.focusedId).toBe(copy.id)
        live.data!.note = '修改'
        expect(styled.node.data?.note).toBe('说明')
        expect(snapshot.data?.note).toBe('说明')
        store.copyNode('a')
        const pasted = store.pasteNode('root')!
        expect(JSON.stringify(pasted)).not.toContain('"shared"')
        expect(pasted.children[1].data?.note).toBe('修改')
        expect(parent.data?.shared).toEqual(follow)
        store.undo()
        expect(store.findNode(pasted.id)).toBeNull()
    })
    it('does not pin mismatched revisions or silently replace an unsaved local edit on rejoin', () => {
        const store = editor()
        const target = store.findNode('a')!
        target.data!.shared = follow
        const next = {...item, revision:crypto.randomUUID(), node:node({text:'新正文', data:{typeId:'book'}})}
        expect(() => applySharedAction(store, 'a', {kind:'pin',item:next})).toThrow()
        expect(() => applySharedAction(store, 'a', {kind:'pin',item:{...item,id:crypto.randomUUID()}})).toThrow()
        expect(store.canUndo).toBe(false)
        applySharedAction(store, 'a', {kind:'pin',item})
        expect(target.data?.shared).toEqual(pinned)
        dirtyTracker.markSaved(store.document)
        target.text = '未保存的正文'
        expect(() => applySharedAction(store, 'a', {kind:'rejoin',item:next})).toThrow()
        expect(target.text).toBe('未保存的正文')
        expect(target.data?.shared).toEqual(pinned)
        target.text = '正文'
        applySharedAction(store, 'a', {kind:'rejoin',item:next})
        expect(target.data?.shared).toEqual(follow)
        expect(target.text).toBe('新正文')
        expect(target.data?.note).toBeUndefined()
        expect(target.position).toEqual({x:1,y:2})
        expect(target.style).toEqual({color:'#112233'})
        expect(target.data?.entityView).toEqual({id:'source'})
        expect(target.children[0].id).toBe('b')
        store.undo()
        expect(store.findNode('a')?.data?.shared).toEqual(pinned)
        expect(store.findNode('a')?.text).toBe('正文')
    })
})
