import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MANAGEMENT_API_VERSION,
  ManagementContractError,
  SUPPORTED_MANAGEMENT_API_VERSIONS,
  validateChannelIsolation,
  validateManagementRequest,
} from '@uni/platform-contracts'
import { serveGateway } from '@uni/unigateway'
import {
  acquireStateLock,
  readPrivateDiscovery,
  removeDaemonFiles,
  statePaths,
  writeDaemonMetadata,
} from './daemon.mjs'
import { check, createManagement } from './management.mjs'

const key = () => randomBytes(32).toString('base64url')
const resources = new Map([['/', 'index.html'], ['/app.js', 'app.js'], ['/style.css', 'style.css']])
const mime = { '/': 'text/html', '/app.js': 'text/javascript', '/style.css': 'text/css' }
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost'])

const CANONICAL_ACTIONS = Object.freeze({
  status: 'status.read',
  'status.read': 'status.read',
  health: 'health.read',
  'health.read': 'health.read',
  capabilities: 'capabilities.read',
  'capabilities.read': 'capabilities.read',
  engines: 'engines.status',
  'engines.status': 'engines.status',
  packages: 'packages.list',
  'packages.list': 'packages.list',
  grants: 'grants.list',
  'grants.list': 'grants.list',
  logs: 'logs.read',
  'logs.read': 'logs.read',
  plan: 'plan.preview',
  'plan.preview': 'plan.preview',
  apply: 'plan.confirm',
  'plan.confirm': 'plan.confirm',
  probe: 'health.read',
  refresh: 'packages.list',
  start: 'service.start',
  restart: 'service.start',
  'service.start': 'service.start',
  stop: 'service.stop',
  'service.stop': 'service.stop',
  'daemon.stop': 'service.stop',
  connect: 'service.start',
  disconnect: 'service.stop',
  grant: 'grants.issue',
  'grants.issue': 'grants.issue',
  revoke: 'grants.revoke-all',
  'grants.revoke-all': 'grants.revoke-all',
  client: 'client.issue',
  'client.issue': 'client.issue',
  link: 'link.issue',
  'link.issue': 'link.issue',
  trace: 'trace.query',
  'trace.query': 'trace.query',
  import: 'raw-path.import',
  'raw-path.import': 'raw-path.import',
})

const CLI_SCOPES = Object.freeze([
  'management:read',
  'management:plan',
  'management:service',
  'management:credentials',
  'management:grants',
  'management:ui',
  'management:recovery',
])
const BROWSER_SCOPES = Object.freeze(['management:read', 'management:plan'])

function send(res, status, object) {
  if (res.destroyed) return
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(object))
}

function errorStatus(error) {
  const code = error?.code
  if (code === 'UNAUTHORIZED') return 401
  if (
    code === 'FORBIDDEN' ||
    code === 'LOCAL_CLI_ONLY' ||
    code === 'BUSINESS_RPC_FORBIDDEN' ||
    code === 'SCOPE_VIOLATION' ||
    code === 'UI_NOT_ATTACHED'
  ) {
    return 403
  }
  if (code === 'NOT_FOUND') return 404
  if (code === 'INSTANCE_MISMATCH' || code === 'PLAN_CONFLICT') return 409
  return 400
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

function resolveUiAssetsDir(uiDir) {
  const candidates = uiDir
    ? [resolve(uiDir)]
    : [
        fileURLToPath(new URL('../public', import.meta.url)),
        fileURLToPath(new URL('../dist-ui', import.meta.url)),
      ]
  for (const dir of candidates) {
    if (
      existsSync(join(dir, 'index.html')) &&
      existsSync(join(dir, 'app.js')) &&
      existsSync(join(dir, 'style.css')) &&
      statSync(join(dir, 'index.html')).isFile()
    ) {
      return dir
    }
  }
  check(false, 'UI_ASSETS_MISSING')
}

export async function requestConsole(stateDir, action, args, bytes) {
  const { discoveryFile } = statePaths(stateDir)
  const { origin, secret } = readPrivateDiscovery(discoveryFile)
  const response = await fetch(origin + (bytes ? '/import' : '/manage'), {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + secret,
      'Content-Type': bytes ? 'application/octet-stream' : 'application/json',
    },
    body: bytes ?? JSON.stringify({ action, args }),
  })
  const data = await response.json()
  check(response.ok, data.error ?? 'FAILED')
  return data
}

export async function startConsole({
  stateDir,
  config = {},
  configFile,
  port = 0,
  rpcPort = 0,
  withUi = false,
  uiDir,
  host = '127.0.0.1',
}) {
  check(LOOPBACK_HOSTS.has(host), 'FORBIDDEN')
  const uiAttached = withUi === true
  const mode = uiAttached ? 'with-ui' : 'headless'
  const resolvedUiDir = uiAttached ? resolveUiAssetsDir(uiDir) : undefined

  const instanceId = `mgmt_${process.pid}_${randomBytes(6).toString('hex')}`
  const lock = await acquireStateLock(stateDir, instanceId)
  const resolvedStateDir = lock.paths.root

  let app
  try {
    app = await createManagement({ stateDir: resolvedStateDir, config })
  } catch (error) {
    lock.release()
    throw error
  }

  const secret = key()
  const sessions = new Set()
  const clientTokens = new Set()
  let origin, rpc, launch, owner, stopping

  function link() {
    check(uiAttached, 'UI_NOT_ATTACHED')
    launch = { nonce: key(), expires: Date.now() + 120_000 }
    return origin + '/#' + launch.nonce
  }

  function connectClient(caller) {
    const client = rpc.connect(caller)
    if (clientTokens.size >= 256) clientTokens.delete(clientTokens.values().next().value)
    clientTokens.add(client.token)
    return {
      token: client.token,
      close() {
        clientTokens.delete(client.token)
        client.close()
      },
    }
  }

  function buildHealth() {
    return app.health({
      instanceId,
      uiAttached,
      rpcAvailable: Boolean(rpc),
      stopping: Boolean(stopping),
    })
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    )
    if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) {
      return send(res, 403, { error: 'FORBIDDEN' })
    }
    try {
      if (req.method === 'GET' && req.url === '/health') {
        return send(res, 200, buildHealth())
      }
      if (req.method === 'GET' && uiAttached && resources.has(req.url)) {
        const page = readFileSync(join(resolvedUiDir, resources.get(req.url)))
        res.writeHead(200, { 'Content-Type': mime[req.url] + '; charset=utf-8' })
        return res.end(page)
      }
      if (req.method !== 'POST') return send(res, 404, { error: 'NOT_FOUND' })

      const auth = req.headers.authorization
      if (req.url === '/session') {
        if (!uiAttached) return send(res, 404, { error: 'NOT_FOUND' })
        if (launch && Date.now() < launch.expires && auth === 'Bearer ' + launch.nonce) {
          launch = undefined
          const token = key()
          if (sessions.size >= 16) sessions.delete(sessions.values().next().value)
          sessions.add('Bearer ' + token)
          return send(res, 200, { token })
        }
        return send(res, 401, { error: 'UNAUTHORIZED' })
      }

      let tokenKind
      if (auth === 'Bearer ' + secret) tokenKind = 'management-cli'
      else if (uiAttached && sessions.has(auth)) tokenKind = 'management-browser'
      else if (typeof auth === 'string' && auth.startsWith('Bearer ') && clientTokens.has(auth.slice(7))) {
        tokenKind = 'business-session'
      } else {
        return send(res, 401, { error: 'UNAUTHORIZED' })
      }

      if (req.url === '/import') {
        validateChannelIsolation('management-api', 'raw-path.import', tokenKind)
        return send(res, 200, await app.execute('import', [], await body(req, 388 * 1024 ** 2)))
      }
      if (req.url !== '/manage') return send(res, 404, { error: 'NOT_FOUND' })

      const parsed = JSON.parse(await body(req, 65536))
      check(parsed && typeof parsed === 'object' && !Array.isArray(parsed), 'INVALID_REQUEST')

      let rawAction
      let args = []
      if ('apiVersion' in parsed || 'instanceId' in parsed || 'callerSurface' in parsed) {
        const validated = validateManagementRequest(parsed, {
          instanceId,
          tokenKind,
          grantedScopes: tokenKind === 'management-browser' ? BROWSER_SCOPES : CLI_SCOPES,
        })
        rawAction = validated.action
        args = Array.isArray(validated.params?.args) ? validated.params.args : []
      } else {
        rawAction = parsed.action
        args = parsed.args ?? []
        const canonical = typeof rawAction === 'string' ? (CANONICAL_ACTIONS[rawAction] ?? rawAction) : rawAction
        validateChannelIsolation('management-api', canonical, tokenKind)
      }

      if (rawAction === 'daemon.stop') {
        send(res, 200, { stopped: true, instanceId, pid: process.pid })
        setImmediate(() => {
          void close()
        })
        return
      }
      if (rawAction === 'trace' || rawAction === 'trace.query') {
        check(Array.isArray(args) && args.length === 1, 'INVALID_REQUEST')
        return send(res, 200, app.trace(args[0]))
      }
      if (rawAction === 'client' || rawAction === 'client.issue') {
        check(Array.isArray(args) && args.length === 1, 'INVALID_REQUEST')
        const client = connectClient(args[0])
        const expires = Date.now() + 3600000
        setTimeout(() => client.close(), 3600000).unref()
        return send(res, 200, { url: rpc.url, token: client.token, expires })
      }
      if (rawAction === 'link' || rawAction === 'link.issue') {
        return send(res, 200, { url: link() })
      }
      if (rawAction === 'health' || rawAction === 'health.read') {
        return send(res, 200, buildHealth())
      }
      if (rawAction === 'capabilities' || rawAction === 'capabilities.read') {
        const h = buildHealth()
        return send(res, 200, {
          apiVersion: MANAGEMENT_API_VERSION,
          supportedApiVersions: [...SUPPORTED_MANAGEMENT_API_VERSIONS],
          capabilities: h.capabilities,
        })
      }
      if (rawAction === 'engines' || rawAction === 'engines.status') {
        return send(res, 200, buildHealth().engines)
      }
      if (rawAction === 'packages' || rawAction === 'packages.list') {
        const s = await app.execute('status')
        return send(res, 200, { installed: s.installed, catalog: s.catalog })
      }
      if (rawAction === 'grants' || rawAction === 'grants.list') {
        const s = await app.execute('status')
        return send(res, 200, s.grants)
      }

      const executeMap = {
        'status.read': 'status',
        'logs.read': 'logs',
        'plan.preview': 'plan',
        'plan.confirm': 'apply',
        'service.start': 'start',
        'service.stop': 'stop',
        'grants.issue': 'grant',
        'grants.revoke-all': 'revoke',
      }
      const mappedAction = executeMap[rawAction] ?? rawAction
      return send(res, 200, await app.execute(mappedAction, args))
    } catch (error) {
      const code =
        error instanceof ManagementContractError || /^[A-Z_]{2,40}$/.test(error?.code)
          ? error.code
          : 'INVALID_REQUEST'
      const payload = { error: code }
      if (error?.details?.supportedVersions) payload.supportedVersions = error.details.supportedVersions
      send(res, errorStatus(error), payload)
    }
  })

  function close() {
    return (stopping ??= (async () => {
      if (server.listening) {
        const done = new Promise(resolveClose => server.close(resolveClose))
        server.closeAllConnections()
        await done
      }
      clientTokens.clear()
      await rpc?.close()
      await app.close()
      if (owner) {
        removeDaemonFiles(resolvedStateDir, { instanceId, secret, pid: process.pid })
      } else {
        lock.release()
      }
    })())
  }

  try {
    rpc = await serveGateway({ gateway: app.gateway, stateDir: resolvedStateDir, port: rpcPort })
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen)
      server.listen(port, host, () => {
        server.off('error', rejectListen)
        resolveListen()
      })
    })
    const hostHeader = host === '::1' ? '[::1]' : host
    origin = `http://${hostHeader}:${server.address().port}`
    writeDaemonMetadata(
      resolvedStateDir,
      {
        pid: process.pid,
        instanceId,
        origin,
        rpcUrl: rpc.url,
        mode,
        uiAttached,
        requestedPort: port,
        requestedRpcPort: rpcPort,
        ...(configFile ? { configFile: resolve(configFile) } : {}),
        startedAt: new Date().toISOString(),
      },
      { pid: process.pid, instanceId, origin, secret },
    )
    owner = true
    return {
      instanceId,
      pid: process.pid,
      mode,
      uiAttached,
      origin,
      url: uiAttached ? link() : undefined,
      rpcUrl: rpc.url,
      health: buildHealth,
      close,
      connect: connectClient,
    }
  } catch (error) {
    await close()
    throw error
  }
}
