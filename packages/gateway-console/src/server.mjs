import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveGateway } from '@uni/unigateway'
import { createManagement, check } from './management.mjs'

const key = () => randomBytes(32).toString('base64url')
const resources = new Map([['/', 'index.html'], ['/app.js', 'app.js'], ['/style.css', 'style.css']])
const mime = { '/': 'text/html', '/app.js': 'text/javascript', '/style.css': 'text/css' }

function send(res, status, object) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(object))
}

async function body(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    check(size <= limit, 'SIZE_LIMIT')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function privateFile(file) {
  const stat = lstatSync(file)
  check(stat.isFile() && stat.nlink === 1 && (process.platform === 'win32' || (stat.mode & 0o077) === 0),
    'UNSAFE_STATE')
  const info = JSON.parse(readFileSync(file, 'utf8'))
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(info.origin) && Number.isSafeInteger(info.pid) && info.pid > 0 &&
    /^[a-zA-Z0-9_-]{43}$/.test(info.secret), 'INVALID_STATE')
  return info
}

export async function requestConsole(stateDir, action, args, bytes) {
  const { origin, secret } = privateFile(join(stateDir, 'console.json'))
  const response = await fetch(origin + (bytes ? '/import' : '/manage'), {
    method: 'POST', redirect: 'error',
    headers: { Authorization: 'Bearer ' + secret, 'Content-Type': bytes ? 'application/octet-stream' : 'application/json' },
    body: bytes ?? JSON.stringify({ action, args }),
  })
  const data = await response.json()
  check(response.ok, data.error ?? 'FAILED')
  return data
}

export async function startConsole({ stateDir, config = {}, port = 0, rpcPort = 0 }) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  check(lstatSync(stateDir).isDirectory(), 'UNSAFE_STATE')
  const file = join(stateDir, 'console.json')
  if (lstatSync(file, { throwIfNoEntry: false })) {
    const previous = privateFile(file)
    try { process.kill(previous.pid, 0); check(false, 'ALREADY_RUNNING') }
    catch (error) {
      if (error.code !== 'ESRCH') throw error
      unlinkSync(file)
    }
  }
  const app = await createManagement({ stateDir, config })
  const secret = key()
  const sessions = new Set()
  let origin, rpc, launch, owner
  function link() {
    launch = { nonce: key(), expires: Date.now() + 120_000 }
    return origin + '/#' + launch.nonce
  }
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) {
      return send(res, 403, { error: 'FORBIDDEN' })
    }
    try {
      if (req.method === 'GET' && resources.has(req.url)) {
        const page = readFileSync(new URL('../public/' + resources.get(req.url), import.meta.url))
        res.writeHead(200, { 'Content-Type': mime[req.url] + '; charset=utf-8' })
        return res.end(page)
      }
      if (req.method !== 'POST') return send(res, 404, { error: 'NOT_FOUND' })
      const auth = req.headers.authorization
      if (req.url === '/session' && launch && Date.now() < launch.expires && auth === 'Bearer ' + launch.nonce) {
        launch = undefined
        const token = key()
        if (sessions.size >= 16) sessions.delete(sessions.values().next().value)
        sessions.add('Bearer ' + token)
        return send(res, 200, { token })
      }
      const cli = auth === 'Bearer ' + secret
      if (!cli && !sessions.has(auth)) return send(res, 401, { error: 'UNAUTHORIZED' })
      if (req.url === '/import') return send(res, 200, await app.execute('import', [], await body(req, 388 * 1024 ** 2)))
      if (req.url !== '/manage') return send(res, 404, { error: 'NOT_FOUND' })
      const { action, args } = JSON.parse(await body(req, 65536))
      if (action === 'trace') {
        if (!cli) return send(res, 403, { error: 'FORBIDDEN' })
        check(Array.isArray(args) && args.length === 1, 'INVALID_REQUEST')
        return send(res, 200, app.trace(args[0]))
      }
      if (action === 'client' && cli) {
        check(Array.isArray(args) && args.length === 1, 'INVALID_REQUEST')
        const client = rpc.connect(args[0])
        const expires = Date.now() + 3600000
        setTimeout(() => client.close(), 3600000).unref()
        return send(res, 200, {url:rpc.url, token:client.token, expires})
      }
      if (action === 'link' && cli) return send(res, 200, { url: link() })
      return send(res, 200, await app.execute(action, args))
    } catch (error) {
      const code = /^[A-Z_]{2,40}$/.test(error?.code) ? error.code : 'INVALID_REQUEST'
      send(res, 400, { error: code })
    }
  })
  let stopping
  function close() {
    return stopping ??= (async () => {
      if (server.listening) {
        const done = new Promise(resolve => server.close(resolve))
        server.closeAllConnections()
        await done
      }
      await rpc?.close()
      await app.close()
      if (owner && lstatSync(file, { throwIfNoEntry: false }) && privateFile(file).secret === secret) unlinkSync(file)
    })()
  }
  try {
    rpc = await serveGateway({ gateway: app.gateway, stateDir, port: rpcPort })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', resolve)
    })
    origin = 'http://127.0.0.1:' + server.address().port
    writeFileSync(file, JSON.stringify({ pid: process.pid, origin, secret }), { flag: 'wx', mode: 0o600 })
    owner = true
    return { url: link(), rpcUrl: rpc.url, close, connect: caller => rpc.connect(caller) }
  } catch (error) { await close(); throw error }
}
