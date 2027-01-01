import type { EngineKernels } from '../kernels/index.js'
import { AlgorithmCatalog } from './catalog.js'
import { buildAlgorithmIndex } from './indexes.js'
import { classifyProblem, type AlgorithmQueryFilter } from '@uni/unimap-engine'
import type { Listing, Topic } from './model.js'

export interface AlgorithmQueryResult {
  revision: number
  problems: {
    id: string
    title: string
    topics: Topic[]
    listings: Omit<Listing, 'problemId'>[]
  }[]
}

// A filter change must not hydrate tens of thousands of graph records again.
// Keep only the latest public projection per open database and return fresh
// response objects, including fresh topic and listing objects, on every call.
function publicIndex(catalog: AlgorithmCatalog, workspace:string, revision:number) {
  const snapshot=catalog.read(revision)
  const topics = new Map(snapshot.topics.map(t=>[t.id,t]))
  const topicIds = new Map(snapshot.problems.map(p=>[p.id,p.topicIds]))
  const listings = new Map(snapshot.listings.map(l=>[l.id,l]))
  const {query}=buildAlgorithmIndex({...snapshot,progress:[],submissions:[],
    problems:snapshot.problems.map(({id,title,topicIds})=>({id,title,topicIds}))})
  const classes = new Map(snapshot.problems.map(p=>[p.id,classifyProblem(p.topicIds)]))
  return {workspace,revision,topics,topicIds,listings,query,classes,all:undefined as AlgorithmQueryResult | undefined}
}
const latest=new WeakMap<EngineKernels['db'],ReturnType<typeof publicIndex>>()

function currentIndex(kernels: EngineKernels) {
  const workspace=kernels.vault.vaultRoot
  const catalog=new AlgorithmCatalog(kernels.db,workspace)
  const revision=catalog.head()
  if (!revision) return undefined
  let index=latest.get(kernels.db)
  if (!index || index.revision!==revision || index.workspace!==workspace) {
    index=publicIndex(catalog,workspace,revision)
    latest.set(kernels.db,index)
  }
  return index
}

/** Internal input to the paged dataset adapters. Do not expose the cached objects through RPC. */
export function getPublicCatalog(kernels: EngineKernels): AlgorithmQueryResult {
  const index=currentIndex(kernels)
  if (!index) return {revision:0,problems:[]}
  return index.all ??= select(index,{})
}

/** Resolve a single revision. No persistent index writes and no raw catalog crossing the RPC boundary. */
export function queryPublicProblems(kernels: EngineKernels, filter: AlgorithmQueryFilter): AlgorithmQueryResult {
  const index=currentIndex(kernels)
  return index ? select(index,filter) : {revision:0,problems:[]}
}

function select(index: ReturnType<typeof publicIndex>, filter: AlgorithmQueryFilter): AlgorithmQueryResult {
  const {revision,topics,topicIds,listings,query,classes}=index
  let matches = query(filter)
  if (filter.category || filter.problemId) {
    matches=matches.filter(({problemId})=>{
      if (filter.problemId && problemId!==filter.problemId) return false
      const classification=classes.get(problemId)!
      return (!filter.category || filter.category===classification.category) &&
        (!filter.group || filter.group===classification.group)
    })
  }
  return {
    revision,
    problems: matches.map(({problemId:id,title,listingIds}) => ({
      id, title,
      topics: topicIds.get(id)!.map(topicId=>{
        const topic = topics.get(topicId)!
        return {id:topic.id,name:topic.name}
      }),
      listings: listingIds.map(listingId=>{
        const {id,site,externalId,url,difficulty,contest} = listings.get(listingId)!
        return {id,site,externalId,url,...(difficulty !== undefined && {difficulty}),...(contest !== undefined && {contest})}
      }),
    })),
  }
}
