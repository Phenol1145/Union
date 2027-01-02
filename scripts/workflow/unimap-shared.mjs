#!/usr/bin/env node
// Offline local maintenance. Reads existing VFS identities, never discovers or imports new files.
import { DatabaseSync } from 'node:sqlite'
import { resolve, join } from 'node:path'
import { lstatSync, realpathSync } from 'node:fs'
import { createEngineKernels } from '../../packages/uniengine/dist/kernels/index.js'
import { SharedInstances } from '../../packages/uniengine/dist/unidit/sharedInstances.js'

const [root, action, expected, ...other] = process.argv.slice(2)
if (!root || other.length || (action === undefined ? expected !== undefined :
  action !== '--apply' || !/^[0-9a-f]{64}$/.test(expected ?? ''))) {
  throw new Error('Usage: node scripts/workflow/unimap-shared.mjs VAULT [--apply PLAN_DIGEST]')
}
const vaultRoot = resolve(root)
const dbPath = join(vaultRoot,'.unimap','kernels.db')
if (realpathSync(dbPath) !== join(realpathSync(vaultRoot),'.unimap','kernels.db') ||
    !lstatSync(dbPath).isFile() || lstatSync(dbPath).nlink !== 1) {
  throw new Error('需要当前库的独立数据库文件')
}

// The normal DbKernel initialization may update old schemas. Planning uses a read-only
// connection and the same VaultKernel path, symlink and identity checks as the VFS.
function preflight() {
  const memory = createEngineKernels({vaultRoot})
  const sql = new DatabaseSync(dbPath,{readOnly:true})
  try {
    sql.exec('BEGIN')
    const db = {sqlQuery:(query,args=[]) => sql.prepare(query).all(...args)}
    return new SharedInstances({db,vault:memory.vault}).plan()
  } finally {
    sql.close()
    memory.dispose()
  }
}

const plan = preflight()
const summary = {
  documents:plan.documents,policies:plan.policies,inactivePolicies:plan.inactivePolicies,
  retired:plan.retired,
  groups:plan.ready.length, uses:plan.ready.reduce((n,g)=>n+g.members.length,0),
  resources:new Set(plan.ready.flatMap(g=>g.members.map(m=>m.resourceId))).size,
  review:plan.review.map(g=>({key:g.key,reasons:g.reasons})),digest:plan.digest,
}
if (action === undefined) {
  console.log(JSON.stringify(summary,null,2))
} else {
  if (expected !== plan.digest) throw new Error('计划已变更，请重新预检')
  const kernels = createEngineKernels({vaultRoot,dbPath})
  try {
    const service = new SharedInstances(kernels)
    const result = service.migrate(expected)
    console.log(JSON.stringify({...result,remaining:service.plan().ready.length},null,2))
  } finally {
    kernels.dispose()
  }
}
