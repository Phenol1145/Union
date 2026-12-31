import type { EngineKernels } from '../kernels/index.js'
import { AlgorithmCatalog } from './catalog.js'
import { buildAlgorithmIndex } from './indexes.js'
import type { AlgorithmQueryFilter } from '@uni/unimap-engine'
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

/** Resolve a single revision. No persistent index writes and no raw catalog crossing the RPC boundary. */
export function queryPublicProblems(kernels: EngineKernels, filter: AlgorithmQueryFilter): AlgorithmQueryResult {
  const snapshot = new AlgorithmCatalog(kernels.db,kernels.vault.vaultRoot).read()
  const {revision} = snapshot
  if (!revision) return {revision, problems:[]}
  const topics = new Map(snapshot.topics.map(t=>[t.id,t]))
  const problems = new Map(snapshot.problems.map(p=>[p.id,p]))
  const listings = new Map(snapshot.listings.map(l=>[l.id,l]))
  const matches = buildAlgorithmIndex(snapshot).query(filter)
  return {
    revision,
    problems: matches.map(({problemId:id,title,listingIds}) => ({
      id, title,
      topics: problems.get(id)!.topicIds.map(topicId=>{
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
