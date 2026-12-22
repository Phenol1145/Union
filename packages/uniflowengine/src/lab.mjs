import { Worker } from 'node:worker_threads'
import { fail } from './jobs.mjs'

// The host owns this scoped session. A view can submit and then disconnect.
// On provider restart establish a fresh subscription and resume known queued IDs.
export function startLabWorker(session,onError=()=>{}) {
  const resume = operationId=>session.call({ns:'flow',method:'runCell',params:{operationId}})
  const unsubscribe = session.subscribe('flow.submit.v1',({event})=>{
    if (event.status==='queued' && event.flowId.startsWith('cell.')) {
      resume(event.operationId).catch(error=>onError({operationId:event.operationId,code:error?.code ?? 'INTERNAL'}))
    }
  })
  return {resume,close(){unsubscribe();session.close()}}
}

export function javascriptFlow({projectId,tensorId,timeoutMs=1000}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs<1 || timeoutMs>10000) fail('INVALID_PARAMS','timeoutMs')
  return {
    projectId,tensorId,timeoutMs,kernel:'javascript',
    execute:{ns:'abstract.tensor',method:'resolve',contractVersion:'1.0.0',permissions:['read']},
    reconcile:{ns:'lab',method:'findResult',contractVersion:'1.0.0',permissions:['read']},
  }
}

let workers = 0
async function evaluate(source,timeoutMs,signal) {
  if (workers>=4) return {reason:'capacity'}
  signal.throwIfAborted()
  const worker = new Worker(new URL('./lab-worker.mjs',import.meta.url),{
    workerData:{source,timeoutMs},env:{},execArgv:[],
    resourceLimits:{maxOldGenerationSizeMb:48,maxYoungGenerationSizeMb:8,stackSizeMb:2},
  })
  workers++
  const done = Promise.withResolvers()
  const stop = reason=>done.resolve({reason})
  const abort = ()=>stop('cancelled')
  signal.addEventListener('abort',abort,{once:true})
  let timer = setTimeout(()=>stop('unavailable'),5000)
  worker.on('message',event=>{
    if (!event.ready) return done.resolve(event)
    clearTimeout(timer)
    timer = setTimeout(()=>stop('timeout'),timeoutMs+20)
  })
  worker.once('error',()=>stop('unavailable'))
  worker.once('exit',()=>stop('execution-error'))
  try {
    return await done.promise
  } finally {
    signal.removeEventListener('abort',abort)
    clearTimeout(timer)
    try { await worker.terminate() } finally { workers-- }
  }
}

export async function executeCell(flow,row,ctx,signal) {
  const revision = Number(row.revision)
  const {operationId,projectId,inputRef:elementId} = row
  const ref = {tensorId:flow.tensorId,elementId,revision}
  const {permissions,...target} = flow.execute
  const cell = await ctx.call({...target,params:ref},permissions)
  signal.throwIfAborted()
  if (cell.tensorId!==ref.tensorId || cell.elementId!==elementId || cell.revision!==revision ||
      cell.format?.kind!=='code') return {status:'rejected',reason:'invalid-cell'}
  if (!['javascript','js'].includes(cell.format.language?.toLowerCase())) {
    return {status:'rejected',reason:'unsupported-language'}
  }
  const medium = JSON.parse(cell.valueJson)
  if (medium?.v!==1 || medium.kind!=='value' || medium.type!=='text' ||
      typeof medium.value!=='string' || Buffer.byteLength(medium.value)>65536) {
    return {status:'rejected',reason:'invalid-cell'}
  }
  const result = await evaluate(medium.value,flow.timeoutMs,signal)
  signal.throwIfAborted()
  if (result.reason) return {status:'rejected',reason:result.reason}
  return ctx.call({ns:'lab',method:'saveResult',contractVersion:'1.0.0',idempotencyKey:operationId,
    params:{operationId,projectId,...ref,...result}},['write'])
}
