import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'

const routes = {
  ingest:'/v1/forms/ingest',produce:'/v1/forms/produce',
  read:'/v1/issues/read',issue:'/v1/issues/create',
}

// The issuer runs next to the trusted worker. The only input to a public
// callback is an unmalleable reference to one already approved operation.
export function createFlowTickets({run,ttlMs=90_000,now=Date.now}) {
  const pending = new Map()
  function issue(flowId,operationId) {
    if (!Object.hasOwn(routes,flowId)) throw new Error('Unknown flow')
    for (const [id,item] of pending) if (item.expiry<=now()) pending.delete(id)
    const ticket = randomUUID()
    pending.set(ticket,{route:routes[flowId],operationId,expiry:now()+ttlMs})
    return {ticket}
  }
  async function redeem(url,body) {
    const item = pending.get(body?.ticket)
    if (!item || item.expiry<=now() || item.route!==url || Object.keys(body).length!==1) {
      throw new Error('Invalid callback')
    }
    pending.delete(body.ticket)
    const {status} = await run(item.operationId)
    return {status}
  }
  const server = createServer(async(req,res)=>{
    try {
      if (req.method!=='POST' || !/^application\/json\b/i.test(req.headers['content-type'])) {
        return res.writeHead(400).end()
      }
      let data = ''
      for await (const chunk of req) {
        if (data.length+chunk.length>256) return res.writeHead(413).end()
        data += chunk.toString('utf8')
      }
      const reply = await redeem(req.url,JSON.parse(data))
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(reply))
    } catch {
      res.writeHead(403).end()
    }
  })
  return {issue,redeem,server}
}
