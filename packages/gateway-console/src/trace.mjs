import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const limit = 256
const field = value => typeof value === 'string' && value.length > 0 && !value.includes('\0') && value === value.trim()
const digest = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const actor = ({userId,workspaceId,taskId}) => [userId,workspaceId,taskId]

function check(value,code = 'UNSAFE_STATE') {
  if (!value) throw Object.assign(Error(code),{code})
}

function privatePath(path, directory) {
  const info = lstatSync(path,{throwIfNoEntry:false})
  if (!info && !directory) return false
  check(directory ? info?.isDirectory() : info?.isFile() && info.nlink === 1 && info.size < 1024*1024)
  if (process.platform !== 'win32') check(info.uid === process.getuid() && (info.mode & 0o077) === 0)
  return true
}

function valid(row) {
  return row && Object.keys(row).length===6 && Number.isSafeInteger(row.at) &&
    /^[a-f0-9-]{36}$/.test(row.chainId) && /^[a-zA-Z0-9][\w.:-]{0,511}$/.test(row.operationId) &&
    /^[A-Z_]{2,40}$/.test(row.code) && /^[a-f0-9]{64}$/.test(row.subject) && /^[a-f0-9]{64}$/.test(row.reference)
}

export function openTrace(stateDir) {
  const dir = join(stateDir,'trace')
  const file = join(dir,'recent.json')
  mkdirSync(dir,{recursive:true,mode:0o700})
  privatePath(dir,true)
  let rows = privatePath(file,false) ? JSON.parse(readFileSync(file,'utf8')) : []
  check(Array.isArray(rows) && rows.length<=limit && rows.every(valid))
  let failed = false

  function record(event) {
    const identity = actor(event)
    if (!identity.every(field)) return
    const {chainId,operationId,code,traceId} = event
    // A fresh gateway-generated chain ID salts each request. Never store the caller's raw trace string.
    const row = { at:Date.now(), chainId, operationId, code,
      subject:digest([chainId,...identity]), reference:digest([chainId,traceId]) }
    const temp = join(dir,'.'+randomUUID())
    try {
      check(valid(row))
      privatePath(dir,true)
      privatePath(file,false)
      const next = [row,...rows.slice(0,limit-1)]
      writeFileSync(temp,JSON.stringify(next),{flag:'wx',mode:0o600,flush:true})
      renameSync(temp,file)
      rows = next
    } catch {
      failed = true
      try { unlinkSync(temp) } catch { /* temp file was not created */ }
    }
  }

  function match(query) {
    check(!failed,'TRACE_UNAVAILABLE')
    check(query && Object.getPrototypeOf(query)===Object.prototype &&
      Object.keys(query).every(k=>['userId','workspaceId','taskId','traceId'].includes(k)) &&
      actor(query).every(field) && (!Object.hasOwn(query,'traceId') || field(query.traceId)), 'INVALID_REQUEST')
    return rows.filter(row => row.subject===digest([row.chainId,...actor(query)]) &&
      (!query.traceId || row.reference===digest([row.chainId,query.traceId])))
      .map(({at,chainId,operationId,code})=>({at,chainId,operationId,code}))
  }
  return {record,match}
}
