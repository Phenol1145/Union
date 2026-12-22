import { createHash } from 'node:crypto'
import { validateManifest } from '@uni/platform-contracts'
import { fail, openJobs, snapshot } from './jobs.mjs'
import { createNetworkPlugin } from './network.mjs'
import { executeCell, javascriptFlow } from './lab.mjs'
export { javascriptFlow } from './lab.mjs'
export { startLabWorker } from './lab.mjs'
export { createNetworkPlugin, createFlowTransport, networkManifest } from './network.mjs'

const provider = 'union.flow.jobs'
const string = {type:'string'}
const identity = {operationId:string}
const submission = {...identity,flowId:string,projectId:string,revision:string,inputRef:string}
const result = {...identity,jobId:string,flowId:string,projectId:string,status:string,progress:{type:'integer'}}
function operation(method,permissions,properties = identity) {
  const worker = method==='run' || method==='runCell'
  return {
    id:'flow.' + method + '.v1', ns:'flow', method, contractVersion:'1.0.0', provider,
    input:{type:'object',properties,required:Object.keys(properties)},
    output:{type:'object',properties:{...result,receiptId:string,resultRef:string,reason:string},required:Object.keys(result)},
    mode:worker ? 'task' : 'sync',permissions,
    entries:worker ? ['workflow'] : ['workflow','vscode','mcp'],
  }
}

export const flowManifest = validateManifest({
  schemaVersion:1,id:provider,kind:'plugin',host:'uniflowengine',version:'1.0.0',
  platforms:['*'],dependencies:{},conflicts:[],
  operations:[
    operation('submit',['write'],submission), operation('run',['read','write']),
    operation('runCell',['read','write','execute']),
    operation('status',['read']), operation('cancel',['write']), operation('reconcile',['read']),
  ],
})

const token = value => typeof value==='string' && /^[a-zA-Z0-9][\w.:-]{0,127}$/.test(value)
function target(config, readOnly) {
  const {ns,method,contractVersion,permissions} = config ?? {}
  if (!token(ns) || !token(method) || !/^\d+\.\d+\.\d+$/.test(contractVersion) ||
      !Array.isArray(permissions) || !permissions.length ||
      permissions.some(p => p !== 'read' && (readOnly || p !== 'write'))) fail('INVALID_PARAMS','target')
  return {ns,method,contractVersion,permissions:[...permissions]}
}
function bindings(flows) {
  const approved = new Map()
  for (const [name,config] of Object.entries(flows ?? {})) {
    if (!token(name) || !token(config?.projectId)) fail('INVALID_PARAMS','flows')
    if (config.kernel && (config.kernel!=='javascript' || !token(config.tensorId) ||
        name!=='cell.'+config.tensorId)) fail('INVALID_PARAMS','kernel')
    const flow = config.kernel ? javascriptFlow(config) : {
      projectId:config.projectId,execute:target(config.execute,false),reconcile:target(config.reconcile,true),
    }
    flow.binding = createHash('sha256').update(JSON.stringify(flow)).digest('hex')
    approved.set(name,flow)
  }
  if (!approved.size) fail('INVALID_PARAMS','flows')
  return approved
}

// Drop provider payloads. Only an explicit negative receipt proves no effect.
// Timeouts, missing results, validation failures and untrusted error text do not.
const cellErrors = new Set(['execution-error','unsupported-language','unavailable','async-unsupported',
  'source-changed','output-limit','timeout','invalid-cell','capacity'])
function outcome(value) {
  if (value?.status === 'rejected') {
    return {status:'rejected',...(cellErrors.has(value.reason) && {reason:value.reason})}
  }
  if (value?.status === 'committed' && token(value.receiptId) &&
      (value.resultRef === undefined || token(value.resultRef))) {
    return {status:'committed',receiptId:value.receiptId,resultRef:value.resultRef}
  }
  return {status:'unknown',reason:'unconfirmed'}
}

function delegate(flow,row,ctx,readOnly,signal) {
  const {operationId,projectId,revision,inputRef} = row
  const {permissions,...route} = readOnly ? flow.reconcile : flow.execute
  const params = readOnly ? {operationId,projectId} : {operationId,projectId,revision,inputRef}
  const call = flow.kernel && !readOnly ? executeCell(flow,row,ctx,signal) :
    ctx.call({...route,params,idempotencyKey:operationId},permissions)
  return call.then(outcome, error => ({
    status:'unknown',reason:error?.code==='FORBIDDEN' ? 'forbidden' : 'interrupted',
  }))
}

export function createFlowPlugin({dbPath,flows,timeoutMs=30_000}) {
  if (typeof dbPath !== 'string' || !dbPath || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 || timeoutMs > 2_147_483_647) fail('INVALID_PARAMS','options')
  const approved = bindings(flows)
  return {
    manifest:flowManifest,
    setup(api) {
      const jobs = openJobs(dbPath)
      const pending = new Map()
      api.onDispose(jobs.close)

      async function perform(row,ctx,readOnly) {
        const {operationId,flowId} = row
        if (pending.has(operationId)) return snapshot(row)
        const stop = Promise.withResolvers()
        const controller = new AbortController()
        const interrupt = reason => {
          stop.resolve({status:'unknown',reason})
          controller.abort()
        }
        const abort = () => interrupt('interrupted')
        const timer = setTimeout(()=>interrupt('timeout'),timeoutMs)
        pending.set(operationId,interrupt)
        ctx.signal.addEventListener('abort',abort,{once:true})
        try {
          const response = await Promise.race([
            stop.promise,delegate(approved.get(flowId),row,ctx,readOnly,controller.signal),
          ])
          const final = jobs.change(row,ctx,response.status,response)
          if (response.reason === 'forbidden') fail('FORBIDDEN','delegation')
          return snapshot(final)
        } finally {
          clearTimeout(timer)
          ctx.signal.removeEventListener('abort',abort)
          pending.delete(operationId)
        }
      }

      return async ({method},p,ctx) => {
        if (!ctx.workspaceId || !ctx.taskId) fail('FORBIDDEN','scope')
        for (const [key,value] of Object.entries(p)) {
          if (!token(value)) fail('INVALID_PARAMS',key)
        }
        if (method==='submit' && approved.get(p.flowId)?.kernel &&
            (!/^[1-9]\d*$/.test(p.revision) || !Number.isSafeInteger(Number(p.revision)))) {
          fail('INVALID_PARAMS','revision')
        }
        const row = jobs.access(method,p,ctx,approved)
        if (method==='submit' && row.status==='queued' && approved.get(row.flowId).kernel) {
          ctx.publish(snapshot(row))
        }
        if ((method==='run' || method==='runCell') && row.status==='queued') {
          if ((method==='runCell')!==Boolean(approved.get(row.flowId).kernel)) fail('FORBIDDEN','kernel')
          return perform(jobs.change(row,ctx,'running'),ctx,false)
        }
        if (method==='reconcile' && row.status==='unknown') return perform(row,ctx,true)
        if (method==='cancel') {
          if (row.status==='queued') return snapshot(jobs.change(row,ctx,'cancelled'))
          if (row.status==='running') {
            pending.get(row.operationId)?.('cancelled')
            return snapshot(jobs.change(row,ctx,'unknown',{reason:'cancelled'}))
          }
        }
        return snapshot(row)
      }
    },
  }
}

// Entry for the supervised engine worker. Only the trusted deployment supplies options.
export function createPlugins({options}) {
  const plugins = []
  if (options.flows) plugins.push(createFlowPlugin(options))
  if (options.network) plugins.push(createNetworkPlugin(options.network))
  if (!plugins.length) fail('INVALID_PARAMS','options')
  return plugins
}
