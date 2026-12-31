// Offline, trusted host only. Accept a list of public metadata rows, never a graph patch.
import { readFileSync, mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { DbKernel } from '../../packages/uniengine/dist/kernels/index.js'
import { AlgorithmCatalog, AlgorithmTensorStore } from '../../packages/uniengine/dist/algorithms/index.js'

function check(ok, reason = 'INVALID_IMPORT_ROW') {
  if (!ok) throw new Error(reason)
}

function fields(value, keys) {
  check(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
  check(Object.keys(value).every(key=>keys.includes(key)))
}
function text(v) {return typeof v==='string' && v.trim()===v && !!v && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(v)}

function validate(row) {
  fields(row,['site','externalId','title','url','contest','difficulty','topics'])
  const {site,externalId:id,title,url,contest,difficulty,topics=[]}=row
  check(text(id) && text(title) && text(url))
  if (site==='codeforces') {
    check(text(contest) && /^\d+$/.test(contest) && id.startsWith(contest))
    const index=id.slice(contest.length)
    check(/^[A-Za-z0-9]+$/.test(index) && url==='https://codeforces.com/problemset/problem/'+contest+'/'+index)
  } else if (site==='luogu') {
    check(/^(?:P|B|CF)\d+[A-Za-z0-9]*$/.test(id) && url==='https://www.luogu.com.cn/problem/'+id)
  } else {
    check(site==='leetcode' && /^https:\/\/leetcode\.(?:com|cn)\/problems\/[a-zA-Z0-9_-]+\/?$/.test(url))
  }
  check(contest===undefined || text(contest))
  check(difficulty==null || text(difficulty) || (Number.isSafeInteger(difficulty) && difficulty>=0))
  check(Array.isArray(topics))
  for (const topic of topics) {
    fields(topic,['id','name'])
    check(text(topic.id) && topic.id.startsWith(site+':') && typeof topic.name==='string' && text(topic.name.trim()))
  }
}

const key = row=>row.site+':'+row.externalId
// Only Luogu's explicit CF identifiers denote the same source. Never match by title.
const identity = row=>row.site==='luogu' && /^CF\d+[A-Za-z0-9]*$/.test(row.externalId)
  ? 'codeforces:'+row.externalId.slice(2) : key(row)

function prepare(rows, before) {
  const existing=new Map(before.listings.map(row=>[key(row),row]))
  const owners=new Map()
  for (const listing of before.listings) {
    const alias=identity(listing)
    const owner=owners.get(alias)
    owners.set(alias,owner===undefined || owner===listing.problemId ? listing.problemId : null)
  }
  const oldProblems=new Map(before.problems.map(row=>[row.id,row]))
  const oldTopics=new Set(before.topics.map(row=>row.id))
  const usedListingIds=new Set(before.listings.map(row=>row.id))
  const topics=new Map(), problems=new Map(), listings=new Map()
  // Prefer the original title when a new problem arrives with a mirror.
  const ordered=rows.slice().sort((a,b)=>Number(a.site==='luogu')-Number(b.site==='luogu'))
  for (const row of ordered) {
    const {site,externalId,url,difficulty,contest}=row
    const alias=identity(row)
    check(!listings.has(key(row)),'DUPLICATE_LISTING')
    check(owners.get(alias)!==null,'OWNERSHIP_CONFLICT')
    const problemId=owners.get(alias) ?? alias
    check(owners.has(alias) || !oldProblems.has(problemId),'PROBLEM_ID_CONFLICT')
    owners.set(alias,problemId)
    const old=existing.get(key(row))
    const item=old ? {...old} : {id:key(row),site,externalId,problemId,url}
    check(old || !usedListingIds.has(item.id),'LISTING_ID_CONFLICT')
    check(item.problemId===problemId,'OWNERSHIP_CONFLICT')
    if (item.difficulty===undefined && difficulty!==undefined) item.difficulty=difficulty
    if (item.contest===undefined && contest!==undefined) item.contest=contest
    listings.set(key(row),item)
    const problem=problems.get(problemId) ?? structuredClone(oldProblems.get(problemId)) ??
      {id:problemId,title:row.title,topicIds:[]}
    for (const topic of row.topics ?? []) {
      if (!oldTopics.has(topic.id)) {
        const name=topic.name.trim()
        check(!topics.has(topic.id) || topics.get(topic.id).name===name,'TOPIC_CONFLICT')
        topics.set(topic.id,{id:topic.id,name})
      }
      if (!problem.topicIds.includes(topic.id)) problem.topicIds.push(topic.id)
    }
    problems.set(problemId,problem)
  }
  return {topics:[...topics.values()],problems:[...problems.values()],listings:[...listings.values()]}
}

export function importRows(db, workspace, rows, expectedRevision) {
  check(Array.isArray(rows) && rows.length>0,'EMPTY_IMPORT')
  for(const row of rows) validate(row)
  const catalog=new AlgorithmCatalog(db,workspace)
  check(catalog.head()===expectedRevision,'STALE_HEAD')
  const patch=prepare(rows,catalog.read(expectedRevision))
  return db.transaction(()=>{
    const snapshot=catalog.apply(patch,expectedRevision)
    const store=new AlgorithmTensorStore(db,workspace)
    const {revision,problems,listings,topics}=snapshot
    const {query}=store.rebuild(revision)
    const bySite=Object.fromEntries(['codeforces','leetcode','luogu'].map(site=>
      [site,query({site}).reduce((sum,row)=>sum+row.listingIds.length,0)]))
    return {revision,problems:problems.length,listings:listings.length,topics:topics.length,bySite}
  })
}

// The CLI deliberately creates a fresh workspace. An existing catalog needs an
// explicit host-selected database, workspace and compare-and-swap revision above.
if (import.meta.main) {
  const [dir,...files]=process.argv.slice(2)
  check(dir && files.length,'Usage: node scripts/workflow/algorithm-import.mjs NEW_VAULT ROWS.json ...')
  const rows=files.flatMap(file=>{
    const data=JSON.parse(readFileSync(file,'utf8'))
    check(Array.isArray(data),'EXPECTED_METADATA_ARRAY')
    return data
  })
  mkdirSync(dir,{mode:0o700})
  const workspace=realpathSync(dir)
  const db=new DbKernel({path:join(workspace,'.unimap','kernels.db')})
  try {console.log(JSON.stringify(importRows(db,workspace,rows,0)))}
  finally {db.close()}
}
