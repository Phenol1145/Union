import { createMindMapNode, nodeQuery, type AlgorithmQueryFilter, type MindMapNode } from './index.js'
import { classifyProblem, problemClassLabels, problemGroupsByClass, problemGroupLabels, type ProblemClass } from './problemClassification.js'

type Site = NonNullable<AlgorithmQueryFilter['site']>
type Item = {id:string; title:string; topics:readonly {id:string}[]; listings:readonly {site:string;externalId:string}[]}

function leaf(parentId:string, text:string, filter:AlgorithmQueryFilter) {
    return createMindMapNode({text,parentId,data:{query:{version:1,source:'algorithms',view:'list',filter}}})
}

/** Turn one complete site query into a navigable outline. Counts are a snapshot;
 * the folded leaves still resolve through the current graph revision. */
export function problemOutline(source:MindMapNode, problems:readonly Item[]):MindMapNode[] {
    const q=nodeQuery(source)
    if (!source.parentId || q?.source!=='algorithms' || !q.filter.site || Object.keys(q.filter).length!==1) {
        throw new TypeError('EXPECTED_SITE_QUERY')
    }
    if (!problems.length) throw new Error('EMPTY_SITE')
    const site=q.filter.site
    const ids=new Set<string>()
    const sizes=new Map<string,number>()
    for (const problem of problems) {
        if (ids.has(problem.id)) throw new Error('DUPLICATE_PROBLEM')
        if (!problem.listings.length || problem.listings.some(item=>item.site!==site)) throw new Error('UNEXPECTED_SITE')
        ids.add(problem.id)
        const {category,group}=classifyProblem(problem.topics.map(t=>t.id))
        for (const key of [category,category+'/'+group]) sizes.set(key,(sizes.get(key) ?? 0)+1)
    }
    const branches:MindMapNode[]=[]
    for (const category of Object.keys(problemClassLabels) as ProblemClass[]) {
        const size=sizes.get(category) ?? 0
        const branch=createMindMapNode({
            parentId:source.parentId,text:problemClassLabels[category]+' · '+size,
            isExpanded:category==='basic' || category==='syntax',
        })
        if (!size) branch.data={note:'本站暂无符合明确标签条件的题目，缺少依据的题目见待分类。'}
        for (const group of problemGroupsByClass[category]) {
            const count=sizes.get(category+'/'+group)
            if (!count) continue
            const label=problemGroupLabels[group]
            const child=createMindMapNode({parentId:branch.id,text:label+' · '+count,isExpanded:false})
            child.children.push(leaf(child.id,label+'题单',{site,category,group}))
            branch.children.push(child)
        }
        branches.push(branch)
    }
    const all=createMindMapNode({parentId:source.parentId,text:'全部题目 · '+ids.size,isExpanded:false})
    all.children.push({...source,parentId:all.id})
    branches.push(all)
    return branches
}

/** A title can be edited or annotated without losing the live problem identity. */
export function problemBranch(problem:Item, site?:Site):MindMapNode {
    const prefix=problem.listings.find(l=>l.site===site)?.externalId
    const title=problem.title.replace(/[\r\n\t]+/g,' ').trim()
    const branch=createMindMapNode({text:prefix ? prefix+' · '+title : title,isExpanded:false})
    branch.children.push(leaf(branch.id,'原题与分类',{...(site && {site}),problemId:problem.id}))
    return branch
}
