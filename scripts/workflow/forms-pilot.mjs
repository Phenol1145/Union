// One synthetic workspace per process. No general RPC, path, URL or SQL comes from a view.
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { UniGateway, GatewayError } from '../../packages/uniengine/dist/gateway/index.js'

export const statuses = new Map([
  ['INVALID_INPUT',400], ['INVALID_VALUE',422], ['NOT_FOUND',404], ['STALE_SOURCE',409], ['STALE_TARGET',409],
  ['OPERATION_CONFLICT',409], ['OUTCOME_UNKNOWN',503], ['UNAVAILABLE',503],
])
const inputs = new Map(Object.entries({
  search:['query'], ingest:['id','version'], nodes:['raw'], edit:['raw','nodeId','text'],
  preview:['raw','nodeId','target','operation'], recover:['operation'], confirm:['operation'], cancel:['operation'], lookup:['query'],
}))
function fail(code) {
  throw Object.assign(new Error(code),{code})
}
function check(input,fields) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== fields.length ||
      !fields.every(key => Object.hasOwn(input,key) && typeof input[key] === 'string')) fail('INVALID_INPUT')
}

// Dispatch can cross the Activepieces HTTP boundary. The in-process variant is used for
// offline development. The worker sees a short-lived ID, never a document or preview.
export function createPilot({forms,dispatch}) {
  const token = randomUUID()
  const gateway = new UniGateway({auth:{required:true,tokens:[token]}})
  const previews = new Map()
  const jobs = new Map()
  let closed = false
  for (const action of [...inputs.keys(),'find']) {
    gateway.registerMethod('forms',action,params => {
      const input = action === 'lookup' ? params.query : action === 'nodes' ? params.raw : params
      try {
        if (action === 'search') return forms.search(params.query,params.column)
        return forms[action](input)
      } catch (error) {
        const code = statuses.has(error.code) ? error.code : 'UNAVAILABLE'
        throw new GatewayError(statuses.get(code) === 409 ? 'CONFLICT' : 'INVALID_PARAMS',code)
      }
    })
  }
  async function call(method,params) {
    const response = await gateway.handle({ns:'forms',method,params,auth:{token},client:'union-pilot'})
    if (!response.ok) fail(statuses.has(response.error.message) ? response.error.message : 'UNAVAILABLE')
    return response.result
  }
  async function run(flow,body) {
    check(body,['job'])
    const entry = jobs.get(body.job)
    if (!entry || entry.flow !== flow || closed) fail('NOT_FOUND')
    // A worker may redeliver the same HTTP step while the first request is pending.
    entry.task ??= call(flow === 'ingest' ? 'ingest' : 'confirm',entry.input)
    try {
      entry.value = await entry.task
      return {job:body.job,done:true}
    } catch (error) {
      entry.error = error
      throw error
    }
  }
  async function submit(flow,input) {
    if (jobs.size >= 32) fail('UNAVAILABLE')
    const job = randomUUID()
    const entry = {flow,input}
    jobs.set(job,entry)
    const unavailable = flow === 'produce' ? 'OUTCOME_UNKNOWN' : 'UNAVAILABLE'
    try {
      const reply = await (dispatch ?? run)(flow,{job})
      if (reply?.job !== job || reply.done !== true || !entry.value) fail(unavailable)
      return entry.value
    } catch {
      // Preserve a known domain failure even when the HTTP piece reports a generic 500.
      if (entry.error) throw entry.error
      fail(unavailable)
    } finally {
      jobs.delete(job)
    }
  }
  async function request(action,input) {
    if (closed) fail('UNAVAILABLE')
    if (!inputs.has(action)) fail('NOT_FOUND')
    if (action === 'lookup' && input && Object.hasOwn(input,'operation')) {
      check(input,['operation'])
      return call('find',input)
    }
    const column = (action === 'search' || action === 'ingest') && input && Object.hasOwn(input,'column')
    check(input,column ? [...inputs.get(action),'column'] : inputs.get(action))
    if (action === 'ingest') return submit('ingest',input)
    const {operation} = input
    if (action === 'preview') {
      if (input.target !== 'notes') fail('INVALID_INPUT')
      if (!previews.has(operation) && previews.size >= 256) fail('UNAVAILABLE')
      const preview = await call('preview',input)
      const previous = previews.get(operation)
      if (previous && !isDeepStrictEqual(previous.data,preview)) fail('OPERATION_CONFLICT')
      if (!previous) {
        if (previews.size >= 256) fail('UNAVAILABLE')
        previews.set(operation,{data:structuredClone(preview),submitted:false})
      }
      return preview
    }
    const entry = previews.get(operation)
    if (action === 'cancel') {
      if (entry?.submitted) fail('OPERATION_CONFLICT')
      const result = await call('cancel',input)
      previews.delete(operation)
      return result
    }
    if (action === 'recover' && entry?.submitted) return structuredClone(entry.data)
    if (action === 'confirm') {
      // A completed operation is recoverable from its durable receipt. An operation
      // that never reached the worker can only be retried from its original snapshot.
      if (entry) entry.submitted = true
      const snapshot = entry?.data ?? await call('recover',input)
      try {
        const receipt = await submit('produce',snapshot)
        previews.delete(operation)
        return receipt
      } catch (error) {
        if (['STALE_TARGET','OPERATION_CONFLICT','NOT_FOUND'].includes(error.code)) previews.delete(operation)
        throw error
      }
    }
    return call(action,input)
  }
  return {
    request, run, audit:() => gateway.getAuditLog(),
    async close() {
      if (closed) return
      closed = true
      jobs.clear()
      previews.clear()
      await gateway.dispose()
      forms.close()
    },
  }
}
