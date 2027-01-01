import type { GraphDataset, NodeData, TableCellType } from '@/types'
import type { AlgorithmQueryResult } from './algorithmQuery'
import { classifyProblem, problemClassLabels, problemGroupLabels } from '@uni/unimap-engine'
import { parseGraphDefinition, type GraphDefinitionResult, type GvDomain } from './graphDefinition'

export interface QueryResult {
    columns: string[]
    rows: {
        id: string
        cells: string[]
        problemId?: string
        types?: (TableCellType | null)[]
        url?: string
        links?: {label:string; url:string}[]
    }[]
    nodes: { id:string; label:string; kind?:string }[]
    edges: { id:string; from:string; to:string; label?:string; directed?:boolean }[]
    warning?: string
}

export type AlgorithmQueryInput = AlgorithmQueryResult

type GraphView = NonNullable<NodeData['graphView']>
const empty = (columns: string[]): QueryResult => ({columns, rows:[], nodes:[], edges:[]})

// JSON tuples keep typed identities separate even when labels or constituent IDs collide.
const key = (...parts: (string | number | null)[]) => JSON.stringify(parts)

export function projectTable(table: NonNullable<NodeData['table']>, view?: NodeData['tableView']): QueryResult {
    const out = empty([...table.header])
    const values = new Set<string>()
    // A legacy selection can include the same source row or element more than once.
    const occurrences = new Map<string,number>()
    function occurrence(id: string) {
        const n = occurrences.get(id) ?? 0
        occurrences.set(id,n+1)
        return n ? key('occurrence',id,n) : id
    }
    const dataset = view?.datasetId ?? null
    table.rows.forEach((cells, r) => {
        const row = view?.rowIds[r] ?? r
        const id = occurrence(key('row', dataset, row))
        const types = table.cellTypes?.[r]?.map(type => type ? {...type} : null)
        out.rows.push({id, cells:[...cells], ...(types && {types})})
        out.nodes.push({id, label:`第 ${r+1} 行`, kind:'row'})
        cells.forEach((label, c) => {
            if (label === '') return
            // Equal text only denotes a shared value within this column and display type.
            const column = view?.columnIds[c] ?? c
            const type = types?.[c]
            const value = key('value',dataset,column,type?.kind ?? 'text',type?.kind === 'code' ? type.language : null,label)
            if (!values.has(value)) {
                values.add(value)
                out.nodes.push({id:value,label,kind:'value'})
            }
            const element = view?.elements?.[r]?.[c]
            out.edges.push({
                id:occurrence(element ? key('element',dataset,element) : key('cell',dataset,row,column)),
                from:id, to:value, directed:true, label:table.header[c] || `第 ${c+1} 列`,
            })
        })
    })
    return out
}

/** Match the legacy graph view, including its fallback when all requested types are unknown. */
export function selectGraph(graph: GraphDataset, view: GraphView, domain?: GvDomain): Pick<GraphDataset,'nodes'|'edges'> {
    if (graph.id !== view.graphId) return {nodes:[],edges:[]}
    const allow = view.nodeIds?.length ? new Set(view.nodeIds) : null
    let nodes = allow ? graph.nodes.filter(node=>allow.has(node.id)) : graph.nodes
    const neighborhood = domain?.neighborhood
    if (neighborhood) {
        // Traverse the full graph in either direction before applying any edge-type filters.
        const neighbors = new Map<string,string[]>()
        function link(a: string, b: string) {
            const list = neighbors.get(a)
            if (list) list.push(b)
            else neighbors.set(a,[b])
        }
        for (const {from,to} of graph.edges) {
            link(from,to)
            link(to,from)
        }
        const reach = new Set(neighborhood.from)
        let frontier = [...reach]
        for (let step=0; step < neighborhood.depth && frontier.length; step++) {
            const next: string[] = []
            for (const node of frontier) {
                for (const id of neighbors.get(node) ?? []) {
                    if (!reach.has(id)) { reach.add(id); next.push(id) }
                }
            }
            frontier = next
        }
        nodes = nodes.filter(node=>reach.has(node.id))
    }
    if (domain?.types?.length) {
        const names = new Set(domain.types)
        const want = new Set(graph.nodeTypes.filter(type=>names.has(type.name)).map(type=>type.id))
        if (want.size) nodes = nodes.filter(node=>node.typeIds.some(type=>want.has(type)))
    }
    if (domain?.props) {
        const filters = Object.entries(domain.props).map(([name,pattern]) => ({name,parts:pattern.split('*').filter(Boolean)}))
        nodes = nodes.filter(node => filters.every(({name,parts}) => {
            const text = typeof node.props?.[name] === 'string' ? node.props[name] : ''
            let start = 0
            for (const part of parts) {
                const match = text.indexOf(part,start)
                if (match < 0) return false
                start = match + part.length
            }
            return true
        }))
    }
    if (domain?.search) {
        const q = domain.search.toLowerCase()
        nodes = nodes.filter(node=>node.label.toLowerCase().includes(q))
    }
    const ids = new Set(nodes.map(node=>node.id))
    const types = view.edgeTypeIds?.length ? new Set(view.edgeTypeIds) : null
    const edges = graph.edges.filter(e => ids.has(e.from) && ids.has(e.to) && (!types || types.has(e.typeId)))
    return {nodes,edges}
}

// Some YAML errors are raised at conversion (e.g. missing anchors), after syntax parsing.
export function readGraphDefinition(text: string): GraphDefinitionResult {
    try { return parseGraphDefinition(text) }
    catch { return {ok:false,error:'无法读取图谱定义，请检查 YAML 引用。'} }
}

export function projectGraph(graph: GraphDataset, view: GraphView): QueryResult {
    const out = empty(['节点','类型','关系','属性'])
    const parsed = readGraphDefinition(view.definition ?? '')
    if (!parsed.ok) out.warning = parsed.error
    const {nodes,edges} = selectGraph(graph,view,parsed.ok ? parsed.def.domain : undefined)
    const byId = new Map(nodes.map(node=>[node.id,node]))
    const names = new Map(graph.nodeTypes.map(type=>[type.id,type.name]))
    const types = new Map(graph.edgeTypes.map(type=>[type.id,type]))
    const relations = new Map(nodes.map(node=>[node.id,[] as string[]]))
    const nodeId = (id: string) => key('node',graph.id,id)
    for (const edge of edges) {
        const {id,from,to,typeId} = edge
        const type = types.get(typeId)
        const label = type?.name ?? typeId
        const directed = type?.directed ?? false
        out.edges.push({id:key('edge',graph.id,id), from:nodeId(from), to:nodeId(to), label, directed})
        relations.get(from)!.push(`${label} ${directed ? '→' : '—'} ${byId.get(to)!.label}`)
        if (to !== from) relations.get(to)!.push(`${label} ${directed ? '←' : '—'} ${byId.get(from)!.label}`)
    }
    for (const node of nodes) {
        const id = nodeId(node.id)
        const kind = node.typeIds.map(type=>names.get(type) ?? type).join('、')
        const props = Object.entries(node.props ?? {}).map(([name,value])=>`${name} = ${value}`).join('\n')
        out.nodes.push({id,label:node.label,kind})
        out.rows.push({id,cells:[node.label,kind,relations.get(node.id)!.join('\n'),props]})
    }
    return out
}

const sites = new Map([
    ['codeforces',{name:'Codeforces',hosts:['codeforces.com','www.codeforces.com']}],
    ['luogu',{name:'洛谷',hosts:['luogu.com.cn','www.luogu.com.cn']}],
    ['leetcode',{name:'LeetCode',hosts:['leetcode.com','www.leetcode.com','leetcode.cn','www.leetcode.cn']}],
])

function siteUrl(site: string, text: string) {
    try {
        const uri = new URL(text)
        if (uri.protocol === 'https:' && !uri.username && !uri.password && !uri.port &&
            sites.get(site)?.hosts.includes(uri.hostname)) return uri.href
    } catch { /* Keep the listing as text. */ }
}

export function projectAlgorithms(input: AlgorithmQueryInput): QueryResult {
    const out = empty(['题目','站点题号','主题','站内难度','赛事','分类','算法依据'])
    const topics = new Set<string>()
    for (const problem of input.problems) {
        const id = key('problem',problem.id)
        out.nodes.push({id,label:problem.title,kind:'problem'})
        for (const topic of problem.topics) {
            const to = key('topic',topic.id)
            if (!topics.has(to)) {
                topics.add(to)
                out.nodes.push({id:to,label:topic.name,kind:'topic'})
            }
            out.edges.push({id:key('tag',problem.id,topic.id),from:id,to,label:'主题',directed:true})
        }
        const links: {label:string; url:string}[] = []
        const labels = problem.listings.map(listing=>{
            const to = key('listing',listing.id)
            const label = `${sites.get(listing.site)?.name ?? listing.site} ${listing.externalId}`
            out.nodes.push({id:to,label,kind:'listing'})
            out.edges.push({id:key('listed',problem.id,listing.id),from:id,to,label:'收录',directed:true})
            const url = siteUrl(listing.site,listing.url)
            if (url) links.push({label,url})
            return label
        })
        const {category, group, algorithms} = classifyProblem(problem.topics.map(topic=>topic.id))
        const cells = [
            problem.title, labels.join('\n'), problem.topics.map(topic=>topic.name).join('、'),
            problem.listings.map(item=>item.difficulty ?? '—').join('\n'),
            problem.listings.map(item=>item.contest ?? '—').join('\n'),
            problemClassLabels[category]+' · '+problemGroupLabels[group],
            algorithms.length ? algorithms.length+' 种 · '+algorithms.join('、')
                : category==='syntax' ? '语法标签' : '缺少明确的算法标签',
        ]
        const row: QueryResult['rows'][number] = {id,cells,problemId:problem.id}
        if (labels.length === 1 && links.length) row.url = links[0].url
        else if (links.length) row.links = links
        out.rows.push(row)
    }
    return out
}
