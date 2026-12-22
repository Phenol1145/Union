import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, writeFile, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { WebSocketServer } from 'ws'
import { ContractError } from '@uni/platform-contracts'

const labels = {unigateway:'UniGateway',unidataengine:'UniDataEngine',uniflowengine:'UniFlowEngine'}
const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x)
function send(res, status, body) {
  if (res.destroyed) return
  res.writeHead(status, {'Content-Type':'application/json', 'Cache-Control':'no-store'})
  res.end(JSON.stringify(body))
}
async function parse(req, limit) {
  let size=0
  const chunks=[]
  for await (const chunk of req) {
    size+=chunk.length
    if (size>limit) throw new Error('payload too large')
    chunks.push(chunk)
  }
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!isObject(body) || typeof body.ns!=='string' || !body.ns || typeof body.method!=='string' ||
      !body.method || ('params' in body && !isObject(body.params))) throw new Error('invalid request')
  return body
}

// Use the existing client discovery chain without overriding a user's active instance.
async function announce(stateDir, url, port) {
  if (!stateDir) return async()=>{}
  const folder=join(stateDir,'instances')
  const file=join(folder,process.pid+'.json')
  const row=JSON.stringify({
    id:'gateway_'+port+'_'+process.pid, serviceId:'unigateway', displayName:labels.unigateway,
    host:'127.0.0.1', port, pid:process.pid, serverUrl:url, wsUrl:url.replace('http:','ws:')+'/ws',
    startedAt:new Date().toISOString(),
  })
  await mkdir(folder,{mode:0o700,recursive:true})
  await writeFile(file,row,{flag:'wx',mode:0o600})
  return async()=>{
    try {
      if (await readFile(file,'utf8')===row) await unlink(file)
    } catch (err) { if (err.code!=='ENOENT') throw err }
  }
}

export async function serveGateway({gateway, port=0, stateDir, origins=[], maxBytes=8*1024*1024}) {
  const sessions=new Map()
  let stopped=false
  const permitted=req=> !req.headers.origin || origins.includes(req.headers.origin)
  const health=()=>({
    ok:true, service:'uniengine-gateway',serviceId:'unigateway',displayName:labels.unigateway,
    version:'0.1.0', methods:gateway.operations().length, ts:Date.now(),
    services:[...new Set(['unigateway',...gateway.hosts()])].map(id=>({id,displayName:labels[id]})),
  })
  const http=createServer(async(req,res)=>{
    if (!permitted(req)) return send(res,403,{ok:false})
    if(req.headers.origin) {
      res.setHeader('Access-Control-Allow-Origin',req.headers.origin)
      res.setHeader('Vary','Origin')
      res.setHeader('Access-Control-Allow-Headers','authorization,content-type')
      res.setHeader('Access-Control-Allow-Methods','POST, GET, OPTIONS')
      if(req.method==='OPTIONS') {res.writeHead(204); res.end();return}
    }
    if (req.url==='/health' && req.method==='GET') return send(res,200,health())
    if (req.url!=='/rpc' || req.method!=='POST') return send(res,404,{ok:false})
    let body
    try { body=await parse(req,maxBytes) } catch {
      return send(res,400,{ok:false,error:{code:'INVALID_PARAMS',message:'无效的请求'}})
    }
    const {ns,method,auth}=body
    const header={id:typeof body.id==='string'?body.id:randomUUID(),ns,method}
    const record=sessions.get(auth?.token)
    if (!record || req.headers.authorization!=='Bearer '+auth.token) {
      return send(res,401,{...header,ok:false,error:{code:'UNAUTHORIZED',message:'需要会话授权'}})
    }
    const start=Date.now()
    try {
      const result=await record.session.call(body)
      send(res,200,{...header,ok:true,result,durationMs:Date.now()-start})
    } catch(error) {
      const code=error instanceof ContractError ? error.code : 'INTERNAL'
      send(res,200,{...header,ok:false,error:{code,message:'操作未完成',details:error.details},durationMs:Date.now()-start})
    }
  })
  const ws=new WebSocketServer({noServer:true,maxPayload:8192,perMessageDeflate:false})
  http.on('upgrade',(req,socket,head)=>{
    if (req.url!=='/ws' || !permitted(req)) return socket.destroy()
    ws.handleUpgrade(req,socket,head,stream=>{
      let owner, release
      const timeout=setTimeout(()=>stream.terminate(),5000)
      stream.on('error',()=>stream.terminate())
      stream.on('close',()=>{
        clearTimeout(timeout)
        release?.()
        if (owner?.stream===stream) owner.stream=undefined
      })
      stream.on('message',(bytes,binary)=>{
        try {
          const msg=JSON.parse(bytes.toString())
          const record=sessions.get(msg.token)
          if (binary || !record || msg.type!=='subscribe' || (owner&&owner!==record)) throw Error()
          const dispose=record.session.subscribe(msg.operationId, event=>{
            if (stream.bufferedAmount>maxBytes) return stream.terminate()
            stream.send(JSON.stringify({type:'operation',...event}))
          })
          clearTimeout(timeout)
          release?.()
          release=dispose
          if (record.stream && record.stream!==stream) record.stream.close(1000)
          record.stream=stream
          owner=record
          stream.send(JSON.stringify({type:'subscribed',operationId:msg.operationId}))
        } catch { stream.close(1008) }
      })
    })
  })
  await new Promise((resolve,reject)=>{
    http.once('error',reject)
    http.listen(port,'127.0.0.1',()=>{http.off('error',reject); resolve()})
  })
  const bound=http.address().port
  const url='http://127.0.0.1:'+bound
  let unpublish
  try { unpublish=await announce(stateDir,url,bound) }
  catch (err) { http.close(); ws.close(); throw err }
  return {
    url, port:bound,
    // A trusted client adapter exchanges an authenticated principal for a bounded session.
    // No network method issues credentials or accepts local management principals.
    connect(caller) {
      if (stopped || caller.local || caller.entry==='local-admin') {
        throw new ContractError('FORBIDDEN','entry','管理权限仅限本机管理端')
      }
      const token=randomBytes(32).toString('base64url')
      const record={session:gateway.open(caller)}
      sessions.set(token,record)
      return { token, close() {
        sessions.delete(token)
        record.session.close()
        record.stream?.close(1000)
      }}
    },
    async close() {
      if (stopped) return
      stopped=true
      for(const record of sessions.values()) record.session.close()
      sessions.clear()
      for(const stream of ws.clients) stream.terminate()
      ws.close()
      const done=new Promise(resolve=>http.close(resolve))
      http.closeAllConnections()
      await done
      await unpublish()
    },
  }
}
