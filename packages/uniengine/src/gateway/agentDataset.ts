import { isDeepStrictEqual } from 'node:util'
import { GatewayError, type GatewayRequest, type GatewayResponse, type UniGateway } from './index.js'
import { authenticateAgent, type AgentPrincipal, type DatasetGrant } from './agentAccess.js'
import { AgentJournal, type DocumentKey } from '../dataset/agentJournal.js'
import { applyAgentPatch, validateAgentDataset } from '../dataset/agentPatch.js'
import { sanitizeDatasetId, type KernelDatasetStore } from '../dataset/store.js'
import { buildDatasetDbFilePayload, datasetDbFileRelPath, isSplitDbCategory } from '../dataset/dbFiles.js'
import { MANAGER_DERIVED_FROM_REL } from '../manager/types.js'
import { AgentRegistry } from '../manager/agentRegistry.js'

type Params = Record<string,unknown>
const supported = ['list','read','save','patch','audit','changes','whoami']
const journals = new WeakMap<KernelDatasetStore,AgentJournal>()
function invalid():never { throw GatewayError.invalidParams('无效的数据集请求') }
function denied():never { throw new GatewayError('FORBIDDEN','Agent 无此操作权限') }
function number(value:unknown) {
  if (typeof value!=='number' || !Number.isSafeInteger(value) || value<0) invalid()
  return value
}

function snapshot(store:KernelDatasetStore, key:DocumentKey) {
  const {category,id}=key
  const entry=store.readEntry(category,id,{visibleOnly:true})
  if (!entry && store.exists(category,id)) denied()
  return entry
}

/** Do not adopt or overwrite an external edit, system table or linked file. */
function projection(store:KernelDatasetStore,key:DocumentKey,entry:ReturnType<typeof snapshot>) {
  const {category,id}=key
  const path=datasetDbFileRelPath(category,id)!
  const vault=store.kernels.vault
  try {
    if (vault.isExcludedProjection(path)) denied()
    const raw=vault.readProjectionText(path)
    if (raw===null && !entry) return {path,raw}
    if (raw && entry && vault.projectionIdentity(path)) {
      const doc=JSON.parse(raw)
      if (doc.systemTable || doc.readOnlyColumns?.length || doc.appendableColumns?.length ||
          (doc.accessMode!==undefined && doc.accessMode!=='read-write')) denied()
      const expected=buildDatasetDbFilePayload({...key,data:entry.data,name:entry.name,updatedAt:entry.updatedAt})!
      if (doc.category===category && doc.id===id && doc.kind===expected.kind && doc.version===expected.version &&
          doc.name===entry.name && isDeepStrictEqual(doc.data,entry.data)) return {path,raw}
    }
  } catch(e) { if (e instanceof GatewayError) throw e }
  throw GatewayError.conflict('镜像已变动或不可用，请先核对原件')
}

function write(gateway:UniGateway, store:KernelDatasetStore, journal:AgentJournal,
  agent:AgentPrincipal, grant:DatasetGrant, key:DocumentKey, method:string, p:Params,
  onRollback:(restore:()=>void)=>void) {
  const {category,id}=key
  const {vault}=store.kernels
  const expected=number(p.expectedRevision)
  const current=journal.revision(key)
  const entry=snapshot(store,key)
  let action:string
  if (method==='save') {
    action=entry?'replace':'create'
    if (!grant.allow.includes(action)) denied()
  } else {
    if (!Array.isArray(p.operations) || !p.operations.length || p.operations.length>100) invalid()
    const ops=p.operations.map(op=>{
      if (!op || typeof op.op!=='string') invalid()
      if (!grant.allow.includes(op.op)) denied()
      return op.op
    })
    action=[...new Set(ops)].join(',')
  }
  if (expected!==current) throw new GatewayError('CONFLICT','版本已变更，请重新读取并核对修改',{
    expectedRevision:expected,currentRevision:current,
  })
  if (method==='patch' && !entry) throw GatewayError.notFound('数据集不存在')
  const manager=gateway.services.manager?.store
  const taskId=p.taskId
  if (taskId!==undefined) {
    if (typeof taskId!=='string' || !grant.taskIds?.includes(taskId) || manager?.kernels!==store.kernels ||
        manager.getIssue(taskId)?.id!==taskId) denied()
    const assigned=new AgentRegistry(manager).get(agent.id).assignments.find(a=>a.issueId===taskId)
    if (!assigned || !['implementer','maintainer'].includes(assigned.role)) denied()
  }
  const original=projection(store,key,entry)
  let data:unknown
  try {
    // Some legacy mirrors repeat their canonical path inside the payload.
    // Keep it server-owned and outside the editable data on both passes.
    const existing=method==='patch'?entry!.data:undefined
    const legacy=existing && typeof existing==='object' && !Array.isArray(existing) &&
      Object.hasOwn(existing,'filePath') && (existing as Params).filePath===original.path
    const input=legacy?{...existing} as Params:existing
    if (legacy) delete (input as Params).filePath
    data=method==='patch'?applyAgentPatch(category,input,p.operations):p.data
    validateAgentDataset(category,id,data)
    if (legacy) data={...data as Params,filePath:original.path}
  } catch { throw GatewayError.invalidParams('数据集格式、稳定 ID 或增量操作不合法') }
  const saved=store.save(category,id,data,{skipFileMirror:true})
  const revision=journal.attribute(key,expected,agent.id,action,taskId)
  if (taskId) {
    const issue=manager!.getIssue(taskId)!
    manager!.addLink({srcIdOrAlias:issue.pointerId,dstIdOrAlias:saved.pointerId,relType:MANAGER_DERIVED_FROM_REL})
    manager!.addComment({issueIdOrIdentifier:taskId,authorRef:'agent:'+agent.id,
      bodyMd:`Dataset ${category}/${id} · r${revision} · ${action} · ${saved.pointerId}`})
  }
  // Last synchronous step before SQLite commit. A failed compare/write rolls back
  // the data, pointer, tensor version, journal entry and UniManager receipt together.
  const payload=buildDatasetDbFilePayload({...key,data,name:saved.name,updatedAt:saved.updatedAt})
  const next=JSON.stringify(payload,null,2)+'\n'
  try { vault.writeTextAtomic(original.path,next,original.raw) }
  catch { throw GatewayError.conflict('镜像保存失败，请核对原件后重试') }
  const identity=vault.projectionIdentity(original.path)
  // COMMIT itself can fail after the filesystem replacement (e.g. deferred
  // constraints). Never roll a third party edit back along with our transaction.
  onRollback(()=>{
    if (!identity || vault.projectionIdentity(original.path)!==identity || vault.readProjectionText(original.path)!==next)
      throw GatewayError.conflict('提交失败且镜像已变化，请先核对原件')
    if (original.raw===null) vault.deleteIfExists(original.path)
    else vault.writeTextAtomic(original.path,original.raw,next)
  })
  return {...key,revision,pointerId:saved.pointerId,...(taskId?{taskId}:{})}
}

function run(gateway:UniGateway, store:KernelDatasetStore, agent:AgentPrincipal, method:string,p:Params) {
  const manager=gateway.services.manager?.store
  if (!manager || manager.kernels!==store.kernels) denied()
  const identity=new AgentRegistry(manager).get(agent.id)
  if (identity.status!=='active') denied()
  if (method==='whoami') return identity
  const category=p.category
  if (typeof category!=='string' || !isSplitDbCategory(category) || !supported.includes(method)) invalid()
  let journal=journals.get(store)
  if (!journal) {
    store.ensureMigrated()
    journal=new AgentJournal(store.kernels.db)
    journals.set(store,journal)
  }
  const log=journal
  const allowed=agent.grants.filter(g=>g.category===category && !/^_system_/i.test(g.id))
  if (method==='list') {
    return log.db.transaction(()=>{
      const items=allowed.flatMap(g=>{
        const entry=store.readEntry(category,g.id,{visibleOnly:true})
        return entry?[{category,id:g.id,revision:log.revision(g),name:entry.name,pointerId:entry.pointerId}]:[]
      })
      log.record({category,id:''},agent.id,method,'ok')
      return {items}
    })
  }
  const id=p.id
  if (typeof id!=='string'||!id.trim()||id.length>180||id!==sanitizeDatasetId(id)) invalid()
  const key:DocumentKey={category,id}
  const grant=allowed.find(g=>g.id===id)
  let restoreMirror:(()=>void)|undefined
  try {
    const result=log.db.transaction(()=>{
      if (!grant) denied()
      if (method==='changes'||method==='audit') {
        if (method==='audit' && !grant.allow.includes('audit')) denied()
        const limit=number(p.limit??50)
        if (limit<1 || limit>100) invalid()
        return log.page(key,number(p.after??0),limit,method==='audit',grant.taskIds)
      }
      if (method==='read') {
        const entry=snapshot(store,key)
        if (!entry) throw GatewayError.notFound('数据集不存在')
        log.record(key,agent.id,method,'ok')
        return {...key,revision:log.revision(key),data:entry.data,pointerId:entry.pointerId}
      }
      return write(gateway,store,log,agent,grant,key,method,p,restore=>{restoreMirror=restore})
    })
    restoreMirror=undefined
    if (method==='patch'||method==='save') gateway.emitGatewayEvent({
      type:'rpc',ns:'dataset',method:'save',ok:true,client:'agent:'+agent.id,detail:{category,id},ts:Date.now(),
    })
    if ((method==='patch'||method==='save') && p.taskId) {
      gateway.emitGatewayEvent({type:'manager.updated',issueId:p.taskId,ts:Date.now()})
    }
    return result
  } catch(error) {
    restoreMirror?.()
    const code=error instanceof GatewayError?error.code:'INTERNAL'
    log.record(key,agent.id,method,code,Number.isSafeInteger(p.expectedRevision)?p.expectedRevision as number:undefined)
    throw error
  }
}

/** The dedicated header is consumed at the HTTP boundary, never forwarded to
 * middleware, tools, the generic RPC dispatcher, event broadcasts or logs. */
export function agentDatasetRpc(gateway:UniGateway,file:string,token:string,request:GatewayRequest):GatewayResponse {
  const {ns,method,id}=request
  const start=Date.now()
  try {
    if (ns!=='agentDataset'||!supported.includes(method)||typeof id!=='string') denied()
    const store=gateway.services.datasetStore
    if (!store) denied()
    const principal=authenticateAgent(file,store.kernels.vault.vaultRoot,token)
    const result=run(gateway,store,principal,method,request.params??{})
    return {ns,method,id,ok:true,result,durationMs:Date.now()-start}
  } catch (e) {
    const failure=e instanceof GatewayError ? e : GatewayError.internal('无法完成数据集操作')
    return {ns,method,id,ok:false,error:{code:failure.code,message:failure.message,details:failure.details},durationMs:Date.now()-start}
  }
}
