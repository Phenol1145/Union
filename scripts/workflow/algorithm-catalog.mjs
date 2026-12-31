// Run with Node 24 after the workspace build. No network or existing library is needed.
import { DbKernel } from '../../packages/uniengine/dist/kernels/index.js'
import { AlgorithmCatalog, AlgorithmTensorStore } from '../../packages/uniengine/dist/algorithms/index.js'

// Only bibliographic metadata. Topic assignments, account IDs and practice history are illustrative.
const demo = {
  topics:[
    {id:'math',name:'数学'}, {id:'parity',name:'奇偶性'},
    {id:'array',name:'数组'}, {id:'hash-table',name:'哈希表'},
  ],
  problems:[
    {id:'watermelon',title:'Watermelon',topicIds:['math','parity']},
    {id:'two-sum',title:'Two Sum',topicIds:['array','hash-table']},
  ],
  listings:[
    {id:'cf-4a',site:'codeforces',externalId:'4A',problemId:'watermelon',
      contest:'4',url:'https://codeforces.com/problemset/problem/4/A'},
    {id:'lg-cf4a',site:'luogu',externalId:'CF4A',problemId:'watermelon',
      difficulty:null,url:'https://www.luogu.com.cn/problem/CF4A'},
    {id:'lc-1',site:'leetcode',externalId:'1',problemId:'two-sum',
      difficulty:'Easy',url:'https://leetcode.com/problems/two-sum/'},
  ],
  progress:[
    {accountId:'demo-a',listingId:'cf-4a',state:'accepted',review:true},
    {accountId:'demo-a',listingId:'lg-cf4a',state:'unattempted',review:false},
    {accountId:'demo-b',listingId:'cf-4a',state:'attempted',review:false},
  ],
  submissions:[
    {id:'example-1',accountId:'demo-a',listingId:'cf-4a',submittedAt:'2026-01-01T00:00:00Z',verdict:'AC'},
  ],
}

export function runAlgorithmDemo(db) {
  const workspace = 'algorithm-demo'
  const catalog = new AlgorithmCatalog(db, workspace)
  const store = new AlgorithmTensorStore(db, workspace, 'demo-a')
  const {revision} = catalog.apply(demo, 0)
  const {query} = store.rebuild(revision)
  const snapshot = catalog.read(revision)
  const bySite = Object.fromEntries(['codeforces','leetcode','luogu'].map(site=>[site,query({site})]))
  const queries = {
    bySite,
    mathAndParity:query({allTopicIds:['math','parity']}),
    acceptedOnCodeforces:query({site:'codeforces',state:'accepted'}),
    acceptedOnLuogu:query({site:'luogu',state:'accepted'}),
    unknown:query({state:'unknown'}),
  }
  const tensors = Object.fromEntries(['topic','difficulty','contest','progress']
    .map(view=>[view,store.read(view,revision).toJSON()]))
  return {snapshot,queries,tensors}
}

if (import.meta.main) {
  const db = new DbKernel({path:':memory:'})
  try { console.log(JSON.stringify(runAlgorithmDemo(db),null,2)) }
  finally { db.close() }
}
