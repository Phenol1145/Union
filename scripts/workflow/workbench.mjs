// Single-user, loopback-only E1/E2 host. A view receives no server handle or workspace path.
import { parseArgs } from 'node:util'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildView } from '../../examples/workflow-views/build.mjs'
import catalog from '../../examples/workflow-views/catalog.json' with { type: 'json' }
import { openResearch } from './research.mjs'
import { openProfessional } from './professional.mjs'

const root = fileURLToPath(new URL('../../src/workflow/', import.meta.url))
const status = new Map(Object.entries({
  INVALID_INPUT: 400, NOT_FOUND: 404, INVALID_SELECTION: 409, STALE_SOURCE: 409,
  OPERATION_CONFLICT: 409, NOT_READY: 409, UNAVAILABLE: 503,
}))
const mime = { '.js':'text/javascript', '.css':'text/css', '.html':'text/html' }

function reply(res, code, data) {
  res.writeHead(code, { 'Content-Type':'application/json; charset=utf-8' }).end(JSON.stringify(data))
}

async function body(req) {
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > 128 * 1024) return
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(new TextDecoder('utf8', {fatal:true}).decode(Buffer.concat(chunks)))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch { /* reject malformed JSON without echoing user content */ }
}

export async function startWorkbench({ directory, web = join(root,'dist') } = {}) {
  const base = directory ?? await mkdtemp(join(tmpdir(),'union-desk-'))
  const folder = async name => {
    const dir = join(base,name)
    await mkdir(dir, {recursive:true,mode:0o700})
    return dir
  }
  let research, jobs, server, origin, closed
  async function shutdown() {
    if (server?.listening) await new Promise(resolve => server.close(resolve))
    try { await jobs?.close() } finally {
      await research?.close()
      if (directory == null) await rm(base, {recursive:true,force:true})
    }
  }
  const close = () => closed ??= shutdown()
  try {
    research = await openResearch({directory:await folder('research'),seed:true})
    jobs = await openProfessional({directory:await folder('jobs')})
    const routes = new Map()
    for (const name of ['search','lookup']) routes.set('/api/' + name, input => {
      if (Object.keys(input).length !== 1 || typeof input.query !== 'string' || input.query.length > 256) {
        throw Object.assign(Error(), {code:'INVALID_INPUT'})
      }
      return research[name](input.query)
    })
    for (const name of ['select','annotate','makeCard','export']) {
      routes.set('/api/' + name, input => research[name](input))
    }
    for (const name of ['submit','status','list','cancel','reopen','exportSvg']) {
      routes.set('/api/' + name, input => jobs[name](input))
    }
    async function handle(req,res) {
      const url = req.url
      res.setHeader('Cache-Control','no-store')
      res.setHeader('X-Content-Type-Options','nosniff')
      res.setHeader('Content-Security-Policy',"frame-ancestors 'none'; connect-src 'self'; base-uri 'none'; object-src 'none'; form-action 'none'")
      if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) {
        return reply(res,403,{error:'FORBIDDEN'})
      }
      if (req.method === 'GET') {
        const key = /^\/views\/([a-z]+)$/.exec(url)?.[1]
        if (key && Object.hasOwn(catalog,key)) return reply(res,200,await buildView(key))
        const file = url === '/' ? '/index.html' : url
        if (/^\/(index\.html|assets\/[\w-]+\.(?:js|css))$/.test(file)) {
          let bytes = await readFile(join(web,file)).catch(() => null)
          if (directory && bytes && file === '/index.html') {
            bytes = bytes.toString().replace('<html ', '<html data-storage="本机专用库 · 退出后保留" ')
          }
          if (bytes) return res.writeHead(200,{'Content-Type':mime[extname(file)]+'; charset=utf-8'}).end(bytes)
        }
      }
      const execute = req.method === 'POST' && routes.get(url)
      if (!execute) return reply(res,404,{error:'NOT_FOUND'})
      if (req.headers['x-union-workbench'] !== '1' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
        return reply(res,415,{error:'INVALID_INPUT'})
      }
      const input = await body(req)
      if (!input) return reply(res,400,{error:'INVALID_INPUT'})
      reply(res,200,await execute(input))
    }
    server = createServer((req,res) => {
      handle(req,res).catch(error => {
        const code = status.has(error?.code) ? error.code : 'UNAVAILABLE'
        reply(res,status.get(code),{error:code})
      })
    })
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    origin = 'http://127.0.0.1:' + server.address().port
    return {origin,close}
  } catch (error) {
    await close()
    throw error
  }
}

if (import.meta.main) {
  const { values } = parseArgs({options:{build:{type:'boolean'}, 'data-dir':{type:'string'}}})
  const directory = values['data-dir']
  if (directory !== undefined && !directory.trim()) throw Error('Expected a workbench directory')
  const {build} = await import('vite')
  const {default:vue} = await import('@vitejs/plugin-vue')
  await build({root, configFile:false, plugins:[vue()], logLevel:'warn'})
  if (!values.build) {
    const host = await startWorkbench({directory})
    console.log('Union Workbench ' + host.origin)
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => host.close())
  }
}
