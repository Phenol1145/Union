import { describe, expect, it } from 'vitest'
import type { GraphDataset, NodeData } from '@/types'
import { projectAlgorithms, projectGraph, projectTable, selectGraph, type QueryResult } from '@/services/queryProjection'

function checkIds(out: QueryResult) {
    expect(new Set(out.rows.map(row => row.id)).size).toBe(out.rows.length)
    expect(new Set(out.edges.map(edge => edge.id)).size).toBe(out.edges.length)
    const ids = new Set(out.nodes.map(node => node.id))
    expect(ids.size).toBe(out.nodes.length)
    for (const edge of out.edges) expect(ids.has(edge.from) && ids.has(edge.to)).toBe(true)
}

describe('query result projections', () => {
    it('retains linked cell types and stable row/element identity without sharing mutable data', () => {
        const source: NonNullable<NodeData['table']> = {
            header: ['A','A'], rows: [['x','x'],['x','x'],['','']],
            cellTypes: [[null,{kind:'formula'}],[null,{kind:'code',language:'ts'}],[null,null]],
        }
        const view = {datasetId:'table',rowIds:['r1','r2','r3'],columnIds:['c1','c2'],
            elements:[['a','b'],['c','d'],[null,null]],revision:4}
        const before = structuredClone({source,view})
        const out = projectTable(source,view)
        checkIds(out)
        expect(out.columns).toEqual(source.header)
        expect(out.rows.map(row=>row.cells)).toEqual(source.rows)
        expect(out.rows.map(row=>row.types)).toEqual(source.cellTypes)
        expect(out.nodes.filter(n=>n.kind==='row')).toHaveLength(3)
        expect(out.nodes.filter(n=>n.kind==='value')).toHaveLength(3)
        expect(out.edges).toHaveLength(4)
        const flip = projectTable({...source, rows:[...source.rows].reverse(),cellTypes:[...source.cellTypes!].reverse()},
            {...view,rowIds:[...view.rowIds].reverse(),elements:[...view.elements].reverse()})
        expect(flip.rows.map(row=>row.id)).toEqual(out.rows.map(row=>row.id).reverse())
        expect(flip.edges.map(e=>e.id).sort()).toEqual(out.edges.map(e=>e.id).sort())
        out.columns.reverse()
        out.rows[0].cells[0]='edited'
        out.rows[0].types![1]!.kind='code'
        expect({source,view}).toEqual(before)
    })

    it('keeps duplicate inline rows distinct, shares repeated values per column, handles empty views', () => {
        const out = projectTable({header:['A','A'],rows:[['0','0'],['0','0']]})
        checkIds(out)
        expect(out.nodes.filter(n=>n.kind==='value')).toHaveLength(2)
        expect(out.edges).toHaveLength(4)
        expect(projectTable({header:['A'],rows:[]})).toMatchObject({columns:['A'],rows:[],nodes:[],edges:[]})
    })

    it('keeps repeated linked row and column occurrences distinct in imported selections', () => {
        const out = projectTable({header:['A','A'],rows:[['0','0'],['0','0']]}, {
            datasetId:'t',rowIds:['r','r'],columnIds:['c','c'],elements:[['e','e'],['e','e']],
        })
        checkIds(out)
        expect(out.nodes.filter(n=>n.kind==='value')).toHaveLength(1)
        expect(out.edges).toHaveLength(4)
    })

    it('intersects legacy selectors and YAML, traversing all dataset edges for neighborhood', () => {
        const source = graph()
        const before = structuredClone(source)
        const view = {
            graphId:source.id, nodeIds:['b','c','d'], edgeTypeIds:['shown'],
            definition:'domain:\n  neighborhood: {from: [a], depth: 2}\n  types: [实数]\n  props: {file: "a*b"}\n  search: BETA',
        }
        const out = projectGraph(source,view)
        checkIds(out)
        expect(out.rows.map(row=>row.cells[0])).toEqual(['Beta','beta'])
        expect(out.rows[0].cells.join(' ')).toContain('a/b')
        expect(out.edges.map(e=>e.label)).toEqual(['蕴含','蕴含'])
        expect(out.edges.every(e=>e.directed)).toBe(true)
        expect(out.rows[0].cells.join(' ')).toContain('→')
        expect(out.rows[1].cells.join(' ')).toContain('←')
        expect(source).toEqual(before)
        const zero = selectGraph(source,view,{neighborhood:{from:['b'],depth:0}})
        expect(zero.nodes.map(n=>n.id)).toEqual(['b'])
        expect(zero.edges).toEqual([])
    })

    it('retains isolated nodes and undirected edges, reports invalid YAML and respects legacy scope', () => {
        const source = graph()
        const out = projectGraph(source,{graphId:source.id,nodeIds:['a','b','d'],definition:'domain: ['})
        checkIds(out)
        expect(out.warning).toBeTruthy()
        expect(projectGraph(source,{graphId:source.id,definition:'domain: *absent'}).warning).toBeTruthy()
        expect(out.rows.map(row=>row.cells[0])).toEqual(['Alpha','Beta','Isolated'])
        expect(out.edges).toHaveLength(1)
        expect(out.edges[0].directed).toBe(false)
        expect(projectGraph(source,{graphId:'unrelated'}).rows).toEqual([])
        expect(projectGraph(source,{graphId:source.id,definition:'domain: {search: unmatched}'}).rows).toEqual([])
        expect(projectGraph(source,{graphId:source.id,definition:'domain: {types: [absent]}'}).rows).toHaveLength(4)
    })

    it('treats legacy nodes with no property bag as having no properties', () => {
        const source = graph()
        Reflect.deleteProperty(source.nodes[0],'props')
        expect(projectGraph(source,{graphId:'g'}).rows).toHaveLength(4)
        expect(projectGraph(source,{graphId:'g',definition:'domain: {props: {file: b}}'}).rows).toHaveLength(3)
    })

    it('shows the stable problem and method evidence, independent of general topic count', () => {
        const p = {id:'source:1',title:'题目',listings:[],topics:[
            'codeforces:dp','leetcode:dynamic-programming','leetcode:binary-search','leetcode:array'
        ].map(id=>({id,name:id}))}
        const out = projectAlgorithms({revision:1,problems:[p]})
        expect(out.rows[0].problemId).toBe(p.id)
        expect(out.rows[0].cells[5]).toContain('高阶算法问题')
        expect(out.rows[0].cells[6]).toMatch(/^2 种/)
        expect(out.rows[0].cells[6]).toContain('动态规划')
        expect(out.rows[0].cells[6]).toContain('二分')
    })

    it('groups a problem once, retains its separate listings, site URLs, topics and missing difficulty', () => {
        const topic = {id:'same',name:'数论'}
        const p = {id:'same',title:'同名',topics:[topic],listings:[
            {id:'same',site:'codeforces' as const,externalId:'001A',difficulty:0,contest:'001',url:'https://codeforces.com/problemset/problem/1/A'},
            {id:'lg',site:'luogu' as const,externalId:'CF1A',difficulty:null,url:'https://www.luogu.com.cn/problem/CF1A'},
        ]}
        const q = {id:'other',title:'同名',topics:[topic],listings:[
            {id:'lc',site:'leetcode' as const,externalId:'1',difficulty:'Easy',url:'https://leetcode.com/problems/two-sum/'},
        ]}
        const input = {revision:1,problems:[p,q]}
        const before = structuredClone(input)
        const out = projectAlgorithms(input)
        checkIds(out)
        expect(out.rows).toHaveLength(2)
        expect(out.nodes.map(n=>n.kind).sort()).toEqual(['listing','listing','listing','problem','problem','topic'])
        expect(out.edges).toHaveLength(5)
        expect(out.rows[0].cells[1]).toBe('Codeforces 001A\n洛谷 CF1A')
        expect(out.rows[0].cells[3]).toContain('0')
        expect(out.rows[0].cells[3]).not.toContain('null')
        expect(out.rows[0].links?.map(x=>x.url)).toEqual(p.listings.map(x=>x.url))
        expect(out.rows[0].url).toBeUndefined()
        expect(out.rows[1].url).toBe(q.listings[0].url)
        expect(input).toEqual(before)
        const another = projectAlgorithms({revision:2,problems:[{...q,title:'改名'}]})
        expect(another.rows[0].id).toBe(out.rows[1].id)
        for (const url of ['javascript:alert(1)','https://leetcode.com.fake.invalid/','https://a@leetcode.com/']) {
            const invalid = projectAlgorithms({revision:1,problems:[{...q,listings:[{...q.listings[0],url}]}]})
            expect(invalid.rows[0].url).toBeUndefined()
            expect(invalid.rows[0].links ?? []).toEqual([])
        }
    })
})

function graph(): GraphDataset {
    const params = {linkStrength:1,linkRadius:1}
    return {
        id:'g',name:'Example',createdAt:0,updatedAt:0,bgMatrix:{},bgRadius:1,
        nodeTypes:[{id:'real',name:'实数',color:'#000'}],
        edgeTypes:[
            {id:'shown',name:'蕴含',directed:true,accelSplit:0.5,params},
            {id:'hidden',name:'等价',directed:false,accelSplit:0.5,params},
        ],
        nodes:[
            {id:'a',label:'Alpha',typeIds:[],props:{}},
            {id:'b',label:'Beta',typeIds:['real'],props:{file:'a/b'}},
            {id:'c',label:'beta',typeIds:['real'],props:{file:'a//b'}},
            {id:'d',label:'Isolated',typeIds:['real'],props:{file:'a/b'}},
        ],
        edges:[
            {id:'e1',typeId:'hidden',from:'a',to:'b'},
            {id:'e2',typeId:'shown',from:'b',to:'c'},
            {id:'e3',typeId:'shown',from:'b',to:'c'},
        ],
    }
}
