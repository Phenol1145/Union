import { it, expect, vi } from 'vitest'
import { createRefTree, createRefNode } from '@/services/vault'
import { documentService } from '@/services/db'
import { createPinia } from 'pinia'
import { createMindMapNode as node, createMindMapDocument, serializeUmDsl, parseUmDsl } from '@uni/unimap-engine'
import { useMapStore } from '@/stores/mapStore'
import { assignNodeType, untypeNode, type UnionTypeSchema } from '@/utils/typedNodes'
import { projectEntityTree, entityRender, entityChoices } from '@/utils/entityViews'
import { previewCode } from '@/services/codeViews'
import { calculateNodeSize } from '@/utils/nodeContentMetrics'
import { getMathGeometry } from '@/utils/specialNodes'
import { constructRender } from '@uni/presentation'

const lens: UnionTypeSchema = {
    id: 'lens', name: '透镜', slots: [{ role: 'power', label: '光焦度', valueType: 'integer', multiplicity: '1' }],
    entityViews: [
        { id: 'eq', label: '公式', kind: 'math', role: 'power' },
        { id: 'grid', label: '参数表', kind: 'table' },
        { id: 'prog', label: '程序', kind: 'code', language: 'python' },
        { id: 'notes', label: '说明', kind: 'markdown' },
        { id: 'raw', label: '原文', kind: 'source' },
    ],
}
function example() {
    const root = node({id:'a', text:'**Lens**', data:{ math:{display:true}, ref:{docId:'d',nodeId:'n'} }})
    assignNodeType(root, lens, {createId: () => 'hub'})
    root.children[0].children.push(node({id:'p',text:'42',parentId:'hub',data:{valueType:'integer'}}))
    return root
}

it('keeps typed logic, links and original math intact through default and local render choices', () => {
    const a = example()
    const b = {...example(), id:'b', data:{...a.data, entityView:{id:'grid'}}}
    const root = node({children:[a,b]})
    const original = JSON.stringify(root)
    const [math, table] = projectEntityTree(root, [lens]).children
    expect(math.text).toBe('42')
    expect(math.data?.math?.display).toBe(true)
    expect(calculateNodeSize(math)).toEqual(getMathGeometry(node({text:'42'})))
    expect(table.data?.table).toMatchObject({header:['字段','值'], rows:[['正文','**Lens**'],['光焦度','42']]})
    expect(math.data?.ref).toEqual(table.data?.ref)
    expect(JSON.stringify(root)).toBe(original)
    a.children[0].children[0].text = '16'
    expect(projectEntityTree(root,[lens]).children[0].text).toBe('16')
    const renamed = {...lens, entityViews:lens.entityViews!.slice(1)}
    expect(entityRender(projectEntityTree(root,[renamed]).children[0])?.kind).toBe('table')
    expect(JSON.stringify(root)).not.toContain('"rows"')
})

it('uses a typed code payload and round-trips only the chosen id through DSL, undo and redo', () => {
    const root = example()
    root.text = 'a = 1\nprint(a)'
    const store = useMapStore(createPinia())
    store.loadDocument(createMindMapDocument({root}))
    store.updateNodeData('a', {entityView:{id:'prog'}})
    const code = projectEntityTree(store.document.root,[lens])
    expect(previewCode(code)).toMatchObject({source:root.text, language:'python'})
    const written = serializeUmDsl(store.document)
    const parsed = (parseUmDsl(written,'lens.um').document as typeof store.document).root
    expect(parsed.data?.entityView).toEqual({id:'prog'})
    expect(parsed.data?.math).toEqual({display:true})
    expect(parsed.data?.code).toBeUndefined()
    expect(parsed.text).toBe(root.text)
    store.undo()
    expect(store.document.root.data?.entityView).toBeUndefined()
    store.redo()
    expect(store.document.root.data?.entityView).toEqual({id:'prog'})
    assignNodeType(parsed, {...lens,id:'other'})
    expect(parsed.data?.entityView).toBeUndefined()
    parsed.data!.entityView = {id:'grid'}
    untypeNode(parsed)
    expect(parsed.data?.entityView).toBeUndefined()
    expect(parsed.data?.math).toEqual({display:true})
})

it('shows an explicit fallback for stale, ambiguous and invalid slot selections without inventing values', () => {
    const a = example()
    const projected = () => projectEntityTree(a,[lens])
    const hub = a.children[0]
    const value = hub.children.pop()!
    expect(projected().text).toBe('**Lens**')
    expect(entityRender(projected())?.issue).toContain('光焦度')
    hub.children.push(value)
    value.text = '1.5'
    expect(entityRender(projected())?.issue).toBeTruthy()
    value.text = '7'
    hub.children.push(node({id:'extra',text:'8'}))
    expect(entityRender(projected())?.issue).toBeTruthy()
    a.data!.entityView = {id:'missing'}
    expect(entityRender(projected())?.issue).toBeTruthy()
    expect(a.data!.entityView.id).toBe('missing')
    a.data!.entityView = {id:'raw'}
    expect(entityRender(projected())?.kind).toBe('source')
    expect(projected().data?.math).toBeUndefined()
    a.data!.entityView = {id:'notes'}
    expect(entityRender(projected())?.kind).toBe('markdown')
})

it('keeps pre-existing blocks native until a display is chosen, and rejects mismatched render payloads', () => {
    const a = example()
    const old = {...lens,entityViews:[]}
    expect(projectEntityTree(a,[old])).toBe(a)
    expect(entityChoices(a,old).map(v=>v.kind).sort()).toEqual(['code','markdown','math','source','table'])
    expect(() => constructRender('table',{header:['a'],rows:[['1','2']]})).toThrow()
    expect(() => constructRender('math',JSON.parse('{"source":"wrong"}'))).toThrow()
    expect(() => constructRender('code',{source:'x',language:'<bad>'})).toThrow()
    expect(constructRender('code',{source:'<script>',language:'js'}).kind).toBe('code')
})

it('keeps the picker usable when a legacy catalog contains invalid view metadata', () => {
    const a = example()
    for (const malformed of ['math', {kind:'math'}, [null]]) {
        const invalid = {...lens, entityViews: JSON.parse(JSON.stringify(malformed))}
        expect(entityChoices(a, invalid)).toEqual([])
        const view = projectEntityTree(a,[invalid])
        expect(view.text).toBe(a.text)
        expect(entityRender(view)?.issue).toBeTruthy()
    }
})

it('retains type identity across new references while each occurrence controls its own display', async () => {
    const root = example()
    delete root.data!.ref
    root.data!.entityView = {id:'grid'}
    const doc = createMindMapDocument({root})
    const pointer = {docId:doc.id,nodeId:root.id}
    const get = vi.spyOn(documentService,'get').mockResolvedValue(doc)
    try {
        const shallow = (await createRefNode(pointer,'parent'))!.node
        const deep = (await createRefTree(pointer,'parent'))!.root
        expect(shallow.data?.typeId).toBe('lens')
        expect(shallow.data?.entityView).toBeUndefined()
        expect(shallow.children).toHaveLength(0)
        expect(deep.data?.nodeKind).toBe('block')
        expect(deep.children[0].data?.edgeRole).toBe('power')
        expect(deep.children[0].children[0].data?.valueType).toBe('integer')
        expect(projectEntityTree(deep,[lens]).text).toBe('42')
        deep.data!.entityView = {id:'raw'}
        expect(entityRender(projectEntityTree(deep,[lens]))?.kind).toBe('source')
        expect(root.data?.entityView.id).toBe('grid')
    } finally { get.mockRestore() }
})
