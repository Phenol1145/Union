import { expect, it } from 'vitest'
import { createPinia } from 'pinia'
import {
  createMindMapDocument, createMindMapNode, parseUmDsl, serializeUmDsl, nodeQuery, readQuery,
  type MindMapDocument, type NodeData,
} from '@uni/unimap-engine'
import { useMapStore } from '@/stores/mapStore'
import { calculateNodeSize } from '@/utils/nodeContentMetrics'
import { getTableGeometry, isGraphViewNode, isTableNode, hasAutoLayoutOnly } from '@/utils/specialNodes'
import { canChooseDisplay, projectEntityTree } from '@/utils/entityViews'

const table = {header:['题名','编号'],rows:[['Example','1']]}
const graphView = {graphId:'g',definition:'domain: {}',nodeIds:['n'],edgeTypeIds:['e'],width:350,height:265}
const tableView = {datasetId:'t',rowIds:['r'],columnIds:['a','b'],elements:[['e1','e2']],revision:3}
const decode = (doc:MindMapDocument) => (parseUmDsl(serializeUmDsl(doc),'query.um').document as MindMapDocument).root

it('adapts old grids and selections without rewriting the source; undo restores its editor and anchors',()=>{
  for(const data of [{table},{table,tableView},{graphView}] as NodeData[]){
    const original = createMindMapNode({id:'root',text:'标题',data:structuredClone(data),children:[
      createMindMapNode({id:'note',text:'notes',data:{cellAnchor:{row:1,col:0}}}),
    ]})
    const before = JSON.stringify(original)
    const source = data.graphView ? 'graph' : data.tableView ? 'table' : 'inline'
    const q = nodeQuery(original)
    expect(q).toEqual({version:1,source,view:data.graphView ? 'graph':'table'})
    expect(JSON.stringify(original)).toBe(before)
    const store = useMapStore(createPinia())
    store.loadDocument(createMindMapDocument({root:original}))
    store.updateNodeData('root',{query:{...q!,view:'list'}})
    const active=store.document.root
    expect(isTableNode(active)).toBe(false)
    expect(isGraphViewNode(active)).toBe(false)
    expect(getTableGeometry(active)).toBeNull()
    expect(hasAutoLayoutOnly(active)).toBe(true)
    expect(calculateNodeSize(active).width).toBeGreaterThan(350)
    const loaded=decode(store.document)
    expect(loaded.data).toEqual({...data,query:{version:1,source,view:'list'}})
    expect(loaded.children[0].data?.cellAnchor).toEqual({row:1,col:0})
    store.undo()
    expect(store.document.root.data).toEqual(data)
    expect(isGraphViewNode(store.document.root)).toBe(!!data.graphView)
    expect(isTableNode(store.document.root)).toBe(!!data.table)
    store.redo()
    expect(nodeQuery(store.document.root)?.view).toBe('list')
  }
})

it('keeps only the algorithm selector and local display choice across DSL saves',()=>{
  for (const site of ['codeforces','leetcode','luogu'] as const) {
    const filter = {site,topicId:'array'}
    for(const view of ['table','list','graph'] as const){
      const query = {version:1,source:'algorithms',filter,view} as const
      const root = createMindMapNode({text:site,data:{query}})
      const loaded = decode(createMindMapDocument({root}))
      expect(nodeQuery(loaded)).toEqual(query)
      expect(loaded.data).toEqual({query})
      expect(calculateNodeSize(loaded).height).toBeGreaterThan(150)
      expect(isGraphViewNode(loaded)).toBe(false)
    }
  }
})

it('rejects foreign versions, implicit personal scopes, arbitrary requests and source conflicts',()=>{
  const q={version:1,view:'table',source:'algorithms',filter:{}}
  expect(readQuery(q)).toEqual(q)
  for(const bad of [null,{...q,version:2},{...q,view:'html'},{...q,source:'sql'},{...q,rows:[]},
    {...q,filter:{site:'all'}},{...q,filter:{accountId:'someone'}},{...q,filter:{difficulty:0}},
    {...q,filter:{site:'leetcode',topicId:' '}},{...q,filter:{site:'luogu',difficulty:-1}}]){
    expect(readQuery(bad)).toBeUndefined()
  }
  expect(nodeQuery(createMindMapNode({data:{table,query:readQuery(q)}}))).toBeUndefined()
  expect(nodeQuery(createMindMapNode({data:{code:{language:'ts'}}}))).toBeUndefined()
})

it('restores the entity presentation menu and removes query metadata only on ephemeral copies',()=>{
  for (const source of ['inline','table'] as const) {
    const data:NodeData={typeId:'thing',nodeKind:'block',entityView:{id:'@source'},table,
      ...(source==='table' ? {tableView} : {})}
    const root=createMindMapNode({text:'x',data})
    expect(canChooseDisplay(root)).toBe(true)
    root.data!.query={version:1,source,view:'list'}
    expect(canChooseDisplay(root)).toBe(false)
    root.data!.query.view='table'
    expect(canChooseDisplay(root)).toBe(true)
    const projected=projectEntityTree(root,[{id:'thing',name:'Thing',slots:[]}])
    expect(projected.data?.query).toBeUndefined()
    expect(projected.data?.table).toBeUndefined()
    expect(root.data!.query.view).toBe('table')
    expect(root.data!.table).toEqual(table)
  }
})

it('keeps typed table presentations separate from actual table queries',()=>{
  const root=createMindMapNode({text:'x',data:{typeId:'thing',nodeKind:'block',entityView:{id:'@table'}}})
  const projected=projectEntityTree(root,[{id:'thing',name:'Thing',slots:[]}])
  expect(projected.data?.table?.rows.length).toBe(1)
  expect(root.data?.table).toBeUndefined()
  expect(isTableNode(projected)).toBe(true)
})

it('keeps the last request on edit, rejects late results, and reuses results on view switches',async()=>{
  const {ref,effectScope,nextTick}=await import('vue')
  const {useProblemQuery}=await import('@/services/problemQuery')
  const source=ref<NodeData['query']>({version:1,source:'algorithms',view:'list',filter:{site:'luogu'}})
  const queue: {resolve:(result: {revision:number; problems:[]})=>void;reject:()=>void}[]=[]
  const scope=effectScope()
  const remote=scope.run(()=>useProblemQuery(()=>source.value,()=>new Promise((resolve,reject)=>queue.push({resolve,reject}))))!
  expect(queue.length).toBe(1)
  source.value={version:1,source:'algorithms',view:'table',filter:{site:'leetcode'}}
  await nextTick()
  expect(queue.length).toBe(2)
  queue[1].resolve({revision:2,problems:[]})
  await nextTick()
  queue[0].resolve({revision:1,problems:[]})
  await nextTick()
  expect(remote.result.value?.revision).toBe(2)
  source.value.view='graph'
  await nextTick()
  expect(queue.length).toBe(2)
  remote.refresh()
  await nextTick()
  expect(remote.result.value).toBeUndefined()
  queue[2].reject()
  await nextTick()
  expect(remote.status.value).toBe('failed')
  remote.refresh()
  await nextTick()
  source.value=undefined
  await nextTick()
  queue[3].resolve({revision:3,problems:[]})
  await nextTick()
  expect(remote.result.value).toBeUndefined()
  scope.stop()
})
