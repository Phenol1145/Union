import { readTensor } from '@uni/unidataset'
import { classifyProblem, problemClassLabels, problemGroupLabels } from '@uni/unimap-engine'
import type { EngineKernels } from '../kernels/index.js'
import { AlgorithmCatalog } from './catalog.js'
import { tensorId } from './indexes.js'
import type { Site } from './model.js'
import { getPublicCatalog, type AlgorithmQueryResult } from './publicQuery.js'

const axes = ['topic','difficulty','contest'] as const
type Axis = typeof axes[number]
const labels = {topic:'主题', difficulty:'站内难度', contest:'赛事'}
const sites = {codeforces:'Codeforces', leetcode:'LeetCode', luogu:'洛谷'}
const graphId = 'algorithm.problems'
const viewId = (axis:Axis) => 'algorithm.' + axis
type Problem = AlgorithmQueryResult['problems'][number]
type Listing = Problem['listings'][number]
type Descriptor = {
  id:string; name:string; category:'tables'|'graphs'; count:number; tensorId?:string
}
type Request = {
  id:string; offset:number; limit:number; search?:string; site?:Site
  expectedVaultScope?:string; expectedRevision?:number
}
type Node = {id:string; label:string; kind:'problem'|'listing'|'topic'}
type Edge = {id:string; from:string; to:string; label:string}
type Row = {item:Listing; problem:Problem; value:string; coordinate:string; element:string}

export function isVirtualDatasetId(id:unknown) {
  return id===graphId || axes.some(axis=>id===viewId(axis))
}

export function isDatasetPage(p:Record<string,unknown>):p is Record<string,unknown> & Request {
  return Object.keys(p).every(key=>['id','offset','limit','search','site','expectedRevision','expectedVaultScope'].includes(key))
    && isVirtualDatasetId(p.id)
    && typeof p.offset==='number' && Number.isSafeInteger(p.offset) && p.offset>=0
    && typeof p.limit==='number' && Number.isSafeInteger(p.limit) && p.limit>0 && p.limit<=100
    && (p.search===undefined || (typeof p.search==='string' && p.search.length<=200))
    && (p.site===undefined || (typeof p.site==='string' && Object.hasOwn(sites,p.site)))
    && (p.expectedVaultScope===undefined || typeof p.expectedVaultScope==='string')
    && (p.expectedRevision===undefined || (typeof p.expectedRevision==='number' &&
       Number.isSafeInteger(p.expectedRevision) && p.expectedRevision>0))
}

// The VFS must never manufacture physical mirrors of indexes. Discover only
// published, public tensors for the exact graph revision; refresh missing
// descriptors if a rebuild subsequently finishes without advancing the graph.
type Cache = {
  workspace:string; revision:number; descriptors?:Descriptor[]
  rows:Map<Axis,Row[]>
}
const latest = new WeakMap<EngineKernels['db'],Cache>()
function current({db,vault}:EngineKernels) {
  const workspace=vault.vaultRoot
  const revision=new AlgorithmCatalog(db,workspace).head()
  let state=latest.get(db)
  if (!state || state.workspace!==workspace || state.revision!==revision) {
    state={workspace,revision,rows:new Map()}
    latest.set(db,state)
  }
  return state
}

function describe({db}:EngineKernels,state:Cache) {
  if (state.descriptors) return state.descriptors
  const {workspace,revision}=state
  if (!revision) return []
  // A problem without a public listing is not part of the browsable graph.
  // Counting references avoids loading the entire catalog on sidebar expansion.
  const [{count}]=db.sqlQuery<{count:number}>(
    "SELECT count(DISTINCT link.target_id) AS count FROM typed_occurrences AS root " +
    "JOIN typed_occurrences AS link ON link.workspace=root.workspace AND " +
    "link.owner_id=root.target_id AND link.owner_revision=root.target_revision " +
    "WHERE root.workspace=? AND root.owner_id='algorithm-catalog/root' AND root.owner_revision=? " +
    "AND root.role='listings' AND link.role='problemId'",[workspace,String(revision)])
  const descriptors:Descriptor[]=[{id:graphId,category:'graphs',name:'AlgorithmProblem · 题目关系',count}]
  if (!db.sqlQuery("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='algorithm_tensor_versions'").length) {
    return descriptors
  }
  for (const axis of axes) {
    const id=tensorId(workspace,axis)
    const [row]=db.sqlQuery<{size:number}>(
      "SELECT json_array_length(snapshot,'$.cells') AS size FROM algorithm_tensor_versions WHERE tensor_id=? AND revision=?",
      [id,revision])
    if (row) descriptors.push({id:viewId(axis),category:'tables',count:row.size,tensorId:id,
      name:axis[0].toUpperCase()+axis.slice(1)+' · '+labels[axis]})
  }
  if (descriptors.length===axes.length+1) state.descriptors=descriptors
  return descriptors
}

export function listVirtualDatasets(kernels:EngineKernels, vaultScope:string) {
  const state=current(kernels)
  const datasets=describe(kernels,state).map(d=>({...d,virtual:true,readOnly:true}))
  return {revision:state.revision,vaultScope,datasets}
}

// Hydrate only an opened tensor and retain lightweight references to the
// public projection rather than every nested Medium value or account data.
function tensorRows(kernels:EngineKernels, state:Cache, axis:Axis, problems:Problem[]):Row[] {
  const cached=state.rows.get(axis)
  if (cached) return cached
  const id=tensorId(state.workspace,axis)
  const [row]=kernels.db.sqlQuery<{snapshot:string}>(
    'SELECT snapshot FROM algorithm_tensor_versions WHERE tensor_id=? AND revision=?',[id,state.revision])
  const tensor=readTensor(JSON.parse(row.snapshot))
  if (tensor.id!==id || tensor.revision!==state.revision) throw new Error('INVALID_ALGORITHM_TENSOR')
  const {axes,cells}=tensor.toJSON()
  if (axes.length!==3 || axes[0].id!=='site' || axes[1].id!==axis || axes[2].id!=='listing') {
    throw new Error('INVALID_ALGORITHM_AXIS')
  }
  const listings=new Map<string,{problem:Problem;item:Listing}>()
  for (const problem of problems) for(const item of problem.listings) listings.set(item.id,{problem,item})
  const rows=cells.map(({at,id:element,value})=>{
    const [site,coordinate,listing]=at
    const ref=listings.get(listing)
    if (!ref || ref.item.site!==site || value.kind!=='ref' || value.target.workspace!==state.workspace ||
        value.target.id!==(axis==='topic'?'algorithm-problem/'+ref.problem.id:'algorithm-listing/'+listing)) {
      throw new Error('INVALID_ALGORITHM_REFERENCE')
    }
    const {problem,item}=ref
    const key:unknown=JSON.parse(coordinate)
    const topic=axis==='topic'?problem.topics.find(t=>t.id===key):undefined
    if (axis==='topic' ? (!topic && (key!==null || problem.topics.length)) : key!==(item[axis]??null)) {
      throw new Error('INVALID_ALGORITHM_COORDINATE')
    }
    const label=axis==='topic' ? topic?.name??'未分类' : String(key??'未提供')
    return {item,problem,value:label,coordinate:topic?.id??label,element}
  })
  state.rows.set(axis,rows)
  return rows
}

function match(needle:string,...strings:string[]) {
  return strings.some(s=>s.toLowerCase().includes(needle))
}

// Catalog revisions are immutable. Memoize classifications by the same
// public objects shared with the query cache, without exposing their contents.
const classes=new WeakMap<Problem,ReturnType<typeof classifyProblem>>()
function classification(p:Problem) {
  let result=classes.get(p)
  if (!result) {
    result=classifyProblem(p.topics.map(t=>t.id))
    classes.set(p,result)
  }
  return result
}

function graphPage(problems:Problem[],request:Request,search:string) {
  const columns=['题目','站点题号','主题','站内难度','赛事','分类','分组','题目 ID','原题链接']
  const rows:string[][]=[]
  const nodes=new Map<string,Node>()
  const edges:Edge[]=[]
  const ids=new Set(problems.map(p=>p.id))
  let total=0
  for (const p of problems) {
    const items=request.site?p.listings.filter(l=>l.site===request.site):p.listings
    if (!items.length) continue
    if (search) {
      const {category,group,algorithms}=classification(p)
      if (!match(search,p.id,p.title,problemClassLabels[category],problemGroupLabels[group],...algorithms) &&
          !p.topics.some(t=>match(search,t.name,t.id)) &&
          !items.some(l=>match(search,l.id,l.externalId,l.site,sites[l.site],String(l.difficulty??''),l.contest??''))) continue
    }
    if (++total<=request.offset || rows.length>=request.limit) continue
    const {category,group}=classification(p)
    const name=(l:Listing)=>sites[l.site]+' '+l.externalId
    rows.push([p.title,items.map(name).join('\n'),p.topics.map(t=>t.name).join('、'),
      items.map(l=>l.difficulty??'—').join('\n'),items.map(l=>l.contest??'—').join('\n'),
      problemClassLabels[category],problemGroupLabels[group],p.id,items.map(l=>l.url).join('\n')])
    nodes.set(p.id,{id:p.id,label:p.title,kind:'problem'})
    function connect(kind:'topic'|'listing',key:string,label:string) {
      let id=kind+':'+key
      while(ids.has(id)) id=':'+id
      nodes.set(id,{id,label,kind})
      edges.push({id:JSON.stringify([p.id,id]),from:p.id,to:id,label:kind==='topic'?'主题':'收录'})
    }
    for(const t of p.topics) connect('topic',t.id,t.name)
    for(const l of items) connect('listing',l.id,name(l))
  }
  return {total,columns,rows,nodes:[...nodes.values()],edges}
}

function tensorPage(axis:Axis,source:Row[],request:Request,search:string) {
  const columns=['题目','站点','题号',labels[axis],'题目 ID','收录 ID','元素 ID','原题链接']
  const rows:string[][]=[]
  let total=0
  for (const {item,problem,value,coordinate,element} of source) {
    if (request.site && request.site!==item.site) continue
    if (search && !match(search,problem.title,problem.id,item.externalId,item.id,item.site,
        sites[item.site],value,coordinate,element)) continue
    if (++total<=request.offset || rows.length>=request.limit) continue
    rows.push([problem.title,sites[item.site],item.externalId,value,problem.id,item.id,element,item.url])
  }
  return {total,columns,rows,nodes:[],edges:[]}
}

export function virtualDatasetPage(kernels:EngineKernels,vaultScope:string,request:Request) {
  const state=current(kernels)
  if ((request.expectedRevision!==undefined && request.expectedRevision!==state.revision) ||
      (request.expectedVaultScope!==undefined && request.expectedVaultScope!==vaultScope)) return 'conflict'
  const descriptor=describe(kernels,state).find(d=>d.id===request.id)
  if (!descriptor) return 'not_found'
  const {revision,problems}=getPublicCatalog(kernels)
  if (revision!==state.revision) return 'conflict'
  const axis=axes.find(a=>viewId(a)===request.id)
  const search=request.search?.trim().toLowerCase()??''
  const data=axis ? tensorPage(axis,tensorRows(kernels,state,axis,problems),request,search)
    : graphPage(problems,request,search)
  return {...descriptor,vaultScope,revision,offset:request.offset,virtual:true,readOnly:true,...data}
}
