import { createHash } from 'node:crypto'
import { readTensor, type TensorCell } from '@uni/unidataset'
import type { Pin } from '@uni/unidataset/medium'
import type { AlgorithmSnapshot, PracticeState, Site } from './model.js'

export interface AlgorithmFilter {
  site?: Site
  topicId?: string | null
  allTopicIds?: readonly string[]
  difficulty?: string | number | null
  contest?: string | null
  state?: PracticeState | 'unknown'
  review?: boolean
}

export interface AlgorithmMatch { problemId: string; title: string; listingIds: string[] }

export type AlgorithmView = 'topic' | 'difficulty' | 'contest' | 'progress'
export function tensorId(workspace: string, name: AlgorithmView, accountId?: string) {
  const scope = name === 'progress' ? accountId ?? null : null
  return 'algorithm.' + name + '.' + createHash('sha256')
    .update(JSON.stringify([workspace, name, scope])).digest('hex')
}

// JSON scalar coordinates distinguish absent metadata, "null", 800 and "800".
const coordinate = (value: string | number | null | undefined) => JSON.stringify(value ?? null)

/**
 * Derive immutable views from a validated graph snapshot. The trusted caller must
 * authorize the account before selecting it. These are not persistent indexes.
 * Storage is proportional to listings + topic memberships + visible progress.
 * OrderedTensor sorts nonempty cells; posting lists keep query intersections
 * proportional to the narrowest selection instead of rescanning the tensor.
 */
export function buildAlgorithmIndex(snapshot: AlgorithmSnapshot, accountId?: string) {
  const {workspace, revision} = snapshot
  const problems = new Map(snapshot.problems.map(p => [p.id, p]))
  const labels = new Map(snapshot.topics.map(t => [coordinate(t.id), t.name]))
  const rows = new Map<string, {problemId:string; title:string}>()
  const visible = new Map(snapshot.progress.filter(p => accountId !== undefined && p.accountId === accountId)
    .map(p => [p.listingId, p]))
  const postings = new Map<string, Set<string>>()
  function include(axis: string, item: string, listing: string) {
    const key = JSON.stringify([axis, item])
    let entries = postings.get(key)
    if (!entries) postings.set(key, entries = new Set())
    entries.add(listing)
  }

  function projection(name: AlgorithmView, dimensions: string[]) {
    const id = tensorId(workspace,name,accountId)
    const cells: TensorCell[] = []
    const axes = [...dimensions, 'listing'].map(axis => ({id: axis, members: new Map<string, string>()}))
    return {
      add(listing: string, keys: string[], target: Pin) {
        const at = [...keys, listing]
        at.forEach((item, i) => {
          const {id: axis, members} = axes[i]
          if (!members.has(item)) {
            const label = axis === 'topic' ? labels.get(item) ?? '未分类'
              : axis === 'contest' || axis === 'difficulty' ? String(JSON.parse(item) ?? '未提供') : item
            members.set(item, label)
          }
          if (axis !== 'listing') include(axis, item, listing)
        })
        // Moving a listing to another rating or practice state keeps its ID.
        const element = name === 'topic' ? JSON.stringify([listing,keys[1]]) : listing
        cells.push({ id: element, at, value: {v:1, kind:'ref', target, selection:{kind:'object'}} })
      },
      build() {
        return readTensor({ v:1, id, revision, cells, axes: axes.map(({id, members}) => ({
          id, items: Array.from(members, ([id,label]) => ({id,label})),
        })) })
      },
    }
  }

  const topics = projection('topic', ['site','topic'])
  const difficulties = projection('difficulty', ['site','difficulty'])
  const contests = projection('contest', ['site','contest'])
  const progress = projection('progress', ['state','review'])
  for (const {id,site,problemId,difficulty,contest} of snapshot.listings) {
    const problem = problems.get(problemId)!
    const listing = snapshot.listingPins[id]
    rows.set(id, {problemId,title:problem.title})
    for (const tag of problem.topicIds.length ? problem.topicIds : [null]) {
      topics.add(id,[site,coordinate(tag)],snapshot.problemPins[problemId])
    }
    difficulties.add(id,[site,coordinate(difficulty)],listing)
    contests.add(id,[site,coordinate(contest)],listing)
    const entry = visible.get(id)
    if (entry) progress.add(id,[entry.state,String(entry.review)],listing)
    else if (accountId !== undefined) include('state','unknown',id)
  }

  function query(filter: AlgorithmFilter = {}): AlgorithmMatch[] {
    if ((filter.difficulty != null || filter.contest != null) && !filter.site)
      throw new TypeError('SITE_REQUIRED')
    const groups: Set<string>[] = []
    function select(axis: string, item: string) {
      groups.push(postings.get(JSON.stringify([axis,item])) ?? new Set())
    }
    if (filter.site !== undefined) select('site',filter.site)
    if (filter.topicId !== undefined) select('topic',coordinate(filter.topicId))
    for (const id of filter.allTopicIds ?? []) select('topic',coordinate(id))
    if (filter.difficulty !== undefined) select('difficulty',coordinate(filter.difficulty))
    if (filter.contest !== undefined) select('contest',coordinate(filter.contest))
    if (filter.state !== undefined) select('state',filter.state)
    if (filter.review !== undefined) select('review',String(filter.review))
    groups.sort((a,b) => a.size - b.size)
    const matches = new Map<string,AlgorithmMatch>()
    for (const id of groups[0] ?? rows.keys()) {
      if (!groups.every(group => group.has(id))) continue
      const row = rows.get(id)!
      const match = matches.get(row.problemId)
      if (match) match.listingIds.push(id)
      else matches.set(row.problemId,{...row,listingIds:[id]})
    }
    return [...matches.values()]
  }

  return {byTopic:topics.build(), byDifficulty:difficulties.build(), byContest:contests.build(),
    byProgress:progress.build(), query}
}
