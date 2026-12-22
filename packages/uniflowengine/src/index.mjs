import { createHash } from 'node:crypto'
import { validateManifest } from '@uni/platform-contracts'
import { fail, openJobs, snapshot } from './jobs.mjs'
import { createNetworkPlugin } from './network.mjs'
export { createNetworkPlugin, createFlowTransport, networkManifest } from './network.mjs'

const provider = 'union.flow.jobs'
const string = {type:'string'}
const identity = {operationId:string}
const submission = {...identity,flowId:string,projectId:string,revision:string,inputRef:string}
const result = {...identity,jobId:string,flowId:string,projectId:string,status:string,progress:{type:'integer'}}
function operation(method,permissions,properties = identity) {
  return {
    id:'flow.' + method + '.v1', ns:'flow', method, contractVersion:'1.0.0', provider,
    input:{type:'object',properties,required:Object.keys(properties)},
    output:{type:'object',properties:{...result,receiptId:string,resultRef:string,reason:string},required:Object.keys(result)},
    mode:method==='run' ? 'task' : 'sync',permissions,
    entries:method==='run' ? ['workflow'] : ['workflow','vscode','mcp'],
  }
}

export const flowManifest = validateManifest({
  schemaVersion:1,id:provider,kind:'plugin',host:'uniflowengine',version:'1.0.0',
  platforms:['*'],dependencies:{},conflicts:[],
  operations:[
    operation('submit',['write'],submission), operation('run',['read','write']),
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
    const flow = {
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
function outcome(value) {
  if (value?.status === 'rejected') return {status:'rejected'}
  if (value?.status === 'committed' && token(value.receiptId) &&
      (value.resultRef === undefined || token(value.resultRef))) {
    return {status:'committed',receiptId:value.receiptId,resultRef:value.resultRef}
  }
  return {status:'unknown',reason:'unconfirmed'}
}

function delegate(flow,row,ctx,readOnly) {
  const {operationId,projectId,revision,inputRef} = row
  const {permissions,...route} = readOnly ? flow.reconcile : flow.execute
  const params = readOnly ? {operationId,projectId} : {operationId,projectId,revision,inputRef}
  return ctx.call({...route,params,idempotencyKey:operationId},permissions).then(outcome, error => ({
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
        const interrupt = reason => stop.resolve({status:'unknown',reason})
        const abort = () => interrupt('interrupted')
        const timer = setTimeout(()=>interrupt('timeout'),timeoutMs)
        pending.set(operationId,interrupt)
        ctx.signal.addEventListener('abort',abort,{once:true})
        try {
          const response = await Promise.race([
            stop.promise,delegate(approved.get(flowId),row,ctx,readOnly),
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
        const row = jobs.access(method,p,ctx,approved)
        if (method==='run' && row.status==='queued') {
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
