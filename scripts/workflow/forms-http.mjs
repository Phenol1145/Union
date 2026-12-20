import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { tmpdir } from 'node:os'
import { openForms } from './forms-core.mjs'
import { createPilot, statuses } from './forms-pilot.mjs'

const types = new Map(Object.entries({
  '.js':'text/javascript', '.css':'text/css', '.html':'text/html', '.svg':'image/svg+xml',
  '.woff2':'font/woff2', '.woff':'font/woff', '.ttf':'font/ttf', '.png':'image/png',
}))
async function serveAsset(req,res,web) {
  const file = req.url === '/' ? '/index.html' : req.url
  const mime = types.get(extname(file))
  if (!mime || !/^\/(index\.html|favicon\.svg|logo\.svg|assets\/[\w.-]+)$/.test(file)) return res.writeHead(404).end()
  let contents
  try {
    contents = await readFile(join(web,file))
  } catch {
    return res.writeHead(404).end()
  }
  if (file === '/index.html') {
    contents = contents.toString().replace(/<link [^>]*https:\/\/fonts\.[^>]+>/g,'')
      .replace('</head>','<meta name="union-workflow" content="pilot"></head>')
  }
  res.writeHead(200,{'Content-Type':mime}).end(contents)
}

function respond(res,status,data) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(data))
}
async function handle(req,res,action,execute) {
  if (req.method !== 'POST' || !action) return respond(res,404,{error:'NOT_FOUND'})
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    return respond(res,415,{error:'INVALID_INPUT'})
  }
  let body
  try {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 3 * 1024 * 1024) return respond(res,413,{error:'INVALID_INPUT'})
      chunks.push(chunk)
    }
    body = JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)))
  } catch {
    return respond(res,400,{error:'INVALID_INPUT'})
  }
  try {
    respond(res,200,await execute(action,body))
  } catch (error) {
    const code = statuses.has(error.code) ? error.code : 'UNAVAILABLE'
    respond(res,statuses.get(code),{error:code})
  }
}

// The worker endpoint is only bound inside the isolated Compose adapter.
// A successful webhook reply alone is never considered proof of a write.
function worker(ids) {
  if (![ids.ingest,ids.produce].every(id => typeof id === 'string' && /^[\w-]{1,96}$/.test(id)) ||
      ids.ingest === ids.produce) throw new Error('Expected two distinct published workflows')
  return async (direction,body) => {
    const reply = await fetch('http://activepieces/api/v1/webhooks/' + ids[direction] + '/sync',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
      signal:AbortSignal.timeout(95000),redirect:'error',
    })
    if (!reply.ok) {
      await reply.body?.cancel()
      throw new Error('Worker failed')
    }
    return reply.json()
  }
}

export async function startPilot({web,flows,port=0,storage}) {
  if (flows && (!Number.isInteger(port) || port < 1024 || port > 65535)) throw new Error('Invalid port')
  const dispatch = flows ? worker(flows) : undefined
  // Only the host may supply a private data directory. Never delete host-owned storage.
  const directory = storage ?? await mkdtemp(join(tmpdir(),'union-pilot-'))
  const servers = []
  let pilot, origin
  async function listen(server,port) {
    servers.push(server)
    server.listen(port,flows ? '0.0.0.0' : '127.0.0.1')
    await once(server,'listening')
    return server.address().port
  }
  async function close() {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
    await pilot?.close()
    if (storage == null) await rm(directory,{recursive:true,force:true})
  }
  try {
    pilot = createPilot({forms:openForms({directory,seed:true}),dispatch})
    if (flows) {
      await listen(createServer((req,res) => {
        const flow = /^\/v1\/forms\/(ingest|produce)$/.exec(req.url)?.[1]
        return handle(req,res,flow,pilot.run)
      }),8787)
    }
    const local = await listen(createServer((req,res) => {
      res.setHeader('Cache-Control','no-store')
      res.setHeader('X-Content-Type-Options','nosniff')
      res.setHeader('Content-Security-Policy',"frame-ancestors 'none'; connect-src 'self'; base-uri 'none'; object-src 'none'")
      if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) {
        return respond(res,403,{error:'FORBIDDEN'})
      }
      if (req.method === 'GET') return serveAsset(req,res,web)
      const action = /^\/workflow\/([a-z]+)$/.exec(req.url)?.[1]
      return handle(req,res,action,pilot.request)
    }),flows ? 8788 : port)
    origin = 'http://127.0.0.1:' + (port || local)
    return {origin,close}
  } catch (error) {
    await close()
    throw error
  }
}
