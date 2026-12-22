import { ContractError,validateManifest } from '@uni/platform-contracts'

const string = {type:'string'}
const provider = 'union.flow.network'
export const networkManifest = validateManifest({
  schemaVersion:1,id:provider,kind:'plugin',host:'uniflowengine',version:'1.0.0',platforms:['*'],
  dependencies:{},conflicts:[],operations:[{
    provider,id:'flow.network.request.v1',ns:'flow.network',method:'request',contractVersion:'1.0.0',
    mode:'sync',permissions:['network'],entries:['workflow'],
    input:{type:'object',properties:{provider:string,path:string,method:string,body:string,contentType:string},
      required:['provider','path','method']},
    output:{type:'object',properties:{status:{type:'integer'},body:string,contentType:string,path:string},
      required:['status','body','contentType','path']},
  }],
})

function reject(code='FORBIDDEN') {
  throw new ContractError(code,'network','无法完成已授权的联网请求')
}

function route({origin,prefix}) {
  const url = new URL(origin)
  const loopback = url.protocol==='http:' && ['127.0.0.1','[::1]'].includes(url.hostname)
  if (url.origin!==origin || (!loopback && url.protocol!=='https:') ||
      !/^\/(?:[\w.-]+\/)*$/.test(prefix) || new URL(prefix,origin).pathname!==prefix) reject('INVALID_PARAMS')
  return {origin,prefix}
}

function checked({origin,prefix},path) {
  if (typeof path!=='string' || !path.startsWith('/') || path.length>8192 || /[\\\s#]/.test(path)) reject()
  const url = new URL(path,origin)
  if (url.origin!==origin || url.username || url.password || !url.pathname.startsWith(prefix) ||
      /%(?:2e|5c|25|00)/i.test(url.pathname) ||
      [...url.searchParams.keys()].some(k=>/^(?:api[_-]?key|token|access_token|password|secret)$/i.test(k))) reject()
  // Crossref places the full percent-encoded DOI in one path segment.
  // Verify the decoded structure without changing the request target.
  if (/%2f/i.test(url.pathname)) {
    const decoded = decodeURIComponent(url.pathname)
    if (!/\/works\/10\.\d{4,9}\/[^/]+(?:\/[^/]+)*$/i.test(decoded) ||
        /(?:^|\/)\.{1,2}(?:\/|$)|[?#\x00-\x1f]/.test(decoded) ||
        !new URL(decoded,origin).pathname.startsWith(prefix)) reject()
  }
  return url
}

async function readLimited(response,maxBytes) {
  let size = 0
  const parts = []
  for await (const chunk of response.body ?? []) {
    size += chunk.length
    if (size>maxBytes) reject()
    parts.push(chunk)
  }
  return Buffer.concat(parts).toString('utf8')
}

// No caller-supplied origin, credentials, request headers, proxy, redirect policy
// or byte limit. Each redirect must satisfy the same local provider binding.
async function perform(target,p,signal,maxBytes) {
  if (!target.methods.includes(p.method) || Buffer.byteLength(p.body ?? '')>maxBytes ||
      (p.method==='GET' && p.body!==undefined)) reject()
  const headers = new Headers(target.headers)
  if (p.contentType) {
    if (!/^(application\/json|text\/plain)(;\s*charset=utf-8)?$/i.test(p.contentType)) reject()
    headers.set('Content-Type',p.contentType)
  }
  let url = checked(target,p.path)
  for (let hop=0;hop<=3;hop++) {
    signal.throwIfAborted()
    const response = await fetch(url,{method:p.method,headers,body:p.body,redirect:'manual',signal})
    if (response.status>=300 && response.status<400) {
      await response.body?.cancel()
      const location = response.headers.get('location')
      if (!location || p.method!=='GET') reject()
      const next = new URL(location,url)
      if (next.origin!==url.origin || next.username || next.password) reject()
      url = checked(target,next.pathname+next.search)
      continue
    }
    const body = await readLimited(response,maxBytes)
    const contentType = response.headers.get('content-type') ?? 'text/plain'
    const path = url.pathname+url.search
    const serialized = JSON.stringify([body,contentType,path])
    if (target.secrets.some(secret=>serialized.includes(secret))) reject()
    return {body,contentType,path,status:response.status}
  }
  reject()
}

export function createNetworkPlugin({providers,timeoutMs=15_000,maxBytes=1024*1024}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs<1 || timeoutMs>120_000 ||
      !Number.isSafeInteger(maxBytes) || maxBytes<1 || maxBytes>16*1024*1024) reject('INVALID_PARAMS')
  const approved = new Map()
  for (const [key,config] of Object.entries(providers)) {
    const {userId,workspaceId,taskId,methods=['GET']} = config
    if (!userId || !workspaceId || !taskId || !Array.isArray(methods) ||
        methods.some(m=>!['GET','POST','PATCH'].includes(m))) reject('INVALID_PARAMS')
    const headers = new Headers(config.headers)
    const secrets = []
    for (const [name,value] of headers) {
      if (!['accept','content-type','user-agent','anthropic-version'].includes(name)) {
        const key = value.replace(/^(Bearer|Token|Basic) /i,'')
        if (key) secrets.push(key,encodeURIComponent(key))
      }
    }
    approved.set(key,{...route(config),userId,workspaceId,taskId,methods:[...methods],headers,secrets})
  }
  return {
    manifest:networkManifest,
    setup:()=>async (_,p,ctx)=>{
      const target = approved.get(p.provider)
      if (!target || target.userId!==ctx.userId || target.workspaceId!==ctx.workspaceId ||
          target.taskId!==ctx.taskId) reject()
      const deadline = AbortSignal.timeout(timeoutMs)
      const signal = AbortSignal.any([deadline,ctx.signal])
      try { return await perform(target,p,signal,maxBytes) }
      catch (error) {
        if (error instanceof ContractError) throw error
        reject(deadline.aborted ? 'TIMEOUT' : ctx.signal.aborted ? 'FORBIDDEN' : 'INTERNAL')
      }
    },
  }
}

// Mount on the data side as webPolicy.transport. Opening one short-lived session
// per transfer lets a consumer abort a request without revoking unrelated work.
export function createFlowTransport({open,routes}) {
  const mappings = Object.entries(routes).map(([provider,spec])=>({provider,...route(spec)}))
  return async (input,init={})=>{
    const url = new URL(input)
    const matches = mappings.filter(r=>url.origin===r.origin && url.pathname.startsWith(r.prefix))
    if (matches.length!==1 || url.username || url.password || url.hash) reject()
    const [binding] = matches
    const path = url.pathname+url.search
    checked(binding,path)
    const params = {provider:binding.provider,path,method:init.method ?? 'GET'}
    if (init.body!=null) {
      if (typeof init.body!=='string') reject()
      params.body = init.body
      params.contentType = new Headers(init.headers).get('content-type') ?? 'text/plain'
    }
    init.signal?.throwIfAborted()
    const session = open()
    const close = ()=>session.close()
    init.signal?.addEventListener('abort',close,{once:true})
    try {
      const reply = await session.call({ns:'flow.network',method:'request',params})
      const response = new Response([204,205].includes(reply.status)?null:reply.body,{
        status:reply.status,headers:{'content-type':reply.contentType},
      })
      Object.defineProperty(response,'url',{value:checked(binding,reply.path).href})
      return response
    } finally {
      init.signal?.removeEventListener('abort',close)
      close()
    }
  }
}
