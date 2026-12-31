import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { DocumentKey } from '../dataset/agentJournal.js'
import { sanitizeDatasetId } from '../dataset/store.js'
import { GatewayError } from './index.js'

const actions = new Set(['read','audit','create','replace','setCell','addNode','updateNode',
  'deleteNode','addEdge','updateEdge','deleteEdge'])
export interface DatasetGrant extends DocumentKey {
  allow:string[]
  taskIds?:string[]
}
export interface AgentPrincipal {id:string; grants:DatasetGrant[]}

function validGrant(grant:DatasetGrant) {
  return grant && (grant.category==='tables'||grant.category==='graphs') &&
    typeof grant.id==='string' && grant.id.length<=180 && grant.id===sanitizeDatasetId(grant.id) &&
    Array.isArray(grant.allow) && grant.allow.includes('read') && grant.allow.every(a=>actions.has(a)) &&
    (grant.taskIds===undefined || (Array.isArray(grant.taskIds) &&
      grant.taskIds.every(id=>typeof id==='string' && id.length>0 && id.length<=128)))
}

/** Re-read on every request, including polls. Revocation does not require a server restart. */
export function authenticateAgent(file:string, root:string, token:string):AgentPrincipal {
  try {
    if (!/^[A-Za-z0-9_-]{32,256}$/.test(token) || !isAbsolute(file)) throw new Error()
    const stat=lstatSync(file)
    if (!stat.isFile() || stat.size>1024*1024 || stat.nlink!==1 ||
        (process.platform!=='win32' && ((stat.mode&0o077)!==0 || stat.uid!==process.getuid?.()))) throw new Error()
    const doc=JSON.parse(readFileSync(file,'utf8'))
    if (doc?.version!==1 || !isAbsolute(doc.vaultRoot) || resolve(doc.vaultRoot)!==resolve(root) ||
        !Array.isArray(doc.agents)) throw new Error()
    const hash=createHash('sha256').update(token).digest('hex')
    const ids=new Set<string>(), hashes=new Set<string>()
    let principal:AgentPrincipal | undefined
    for (const item of doc.agents) {
      if (typeof item.id!=='string' || !/^[A-Za-z0-9_-]{1,64}$/.test(item.id) || item.id==='local' ||
          typeof item.sha256!=='string' || !/^[a-f0-9]{64}$/.test(item.sha256) ||
          ids.has(item.id) || hashes.has(item.sha256) || !Array.isArray(item.grants) ||
          !item.grants.every(validGrant) ||
          new Set(item.grants.map((g:DatasetGrant)=>g.category+'/'+g.id)).size!==item.grants.length) throw new Error()
      ids.add(item.id)
      hashes.add(item.sha256)
      if (item.sha256===hash) principal={id:item.id,grants:item.grants}
    }
    if (principal) return principal
  } catch { /* no grant contents, local paths or credentials in errors */ }
  throw GatewayError.unauthorized('Agent 未获当前资料库授权')
}
