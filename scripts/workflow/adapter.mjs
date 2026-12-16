import { timingSafeEqual } from 'node:crypto'
import { GatewayRemoteClient } from '../../packages/gateway-client/dist/index.js'

const routes = new Map([['/v1/issues/read', 'read'], ['/v1/issues/create', 'create']])
const maxBytes = 16 * 1024
const validSecret = value => typeof value === 'string' && /^[!-~]{24,256}$/.test(value)

function grants(permissions, gatewayToken) {
  if (!Array.isArray(permissions) || permissions.length === 0) throw new Error('Missing grants')
  const seen = new Set()
  return permissions.map(({ token, actions }) => {
    if (!validSecret(token) || token === gatewayToken || seen.has(token) ||
        !Array.isArray(actions) || !actions.length || actions.some(a => a !== 'read' && a !== 'create')) {
      throw new Error('Invalid workflow grant')
    }
    seen.add(token)
    return { bearer: Buffer.from('Bearer ' + token), actions: new Set(actions) }
  })
}

function reply(res, code, value) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

// One server-side project per instance. The caller never controls the RPC
// namespace, upstream URL, authentication, workspace, or extra parameters.
export function createAdapter({ gatewayUrl, gatewayToken, projectId, projectKey, permissions }) {
  if (!validSecret(gatewayToken) || typeof projectKey !== 'string' || !/^[A-Z][A-Z0-9_]{0,15}$/.test(projectKey) ||
      typeof projectId !== 'string' || !/^proj_[0-9A-HJKMNP-TV-Z]{26}$/.test(projectId)) {
    throw new Error('Invalid gateway configuration')
  }
  const endpoint = new URL(gatewayUrl)
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      endpoint.pathname !== '/' || !(endpoint.protocol === 'https:' ||
        (endpoint.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(endpoint.hostname)))) {
    throw new Error('Use an explicit HTTPS or loopback gateway origin')
  }
  const allowed = grants(permissions, gatewayToken)
  const client = new GatewayRemoteClient({
    serverUrl: endpoint.origin, token: gatewayToken, client: 'union-workflow',
    timeoutMs: 8000,
    fetchFn: (url, init) => fetch(url, {
      ...init, redirect: 'error',
      signal: AbortSignal.any([init.signal, AbortSignal.timeout(8000)]),
    }),
  })
  const identifierPattern = new RegExp('^' + projectKey + '-[1-9][0-9]{0,14}$')

  return async function handle(req, res) {
    const fail = (status, error) => reply(res, status, { error })
    const action = routes.get(req.url)
    if (req.method !== 'POST' || !action) return fail(404, 'NOT_FOUND')
    const supplied = Buffer.from(req.headers.authorization ?? '')
    const grant = allowed.find(({ bearer }) => bearer.length === supplied.length && timingSafeEqual(bearer, supplied))
    if (!grant) return fail(401, 'UNAUTHORIZED')
    if (!grant.actions.has(action)) return fail(403, 'FORBIDDEN')
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) return fail(415, 'JSON_REQUIRED')
    if (Number(req.headers['content-length']) > maxBytes) return fail(413, 'TOO_LARGE')
    let input
    try {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > maxBytes) return fail(413, 'TOO_LARGE')
        chunks.push(chunk)
      }
      input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      return fail(400, 'INVALID_JSON')
    }
    const key = action === 'read' ? 'identifier' : 'title'
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 1 ||
        !Object.hasOwn(input, key) || typeof input[key] !== 'string') return fail(400, 'INVALID_INPUT')
    if (action === 'read' && !identifierPattern.test(input.identifier)) return fail(403, 'WRONG_TARGET')
    if (action === 'create' && (!input.title.trim() || input.title.length > 200 || /[\r\n\0]/.test(input.title))) {
      return fail(400, 'INVALID_TITLE')
    }
    try {
      const item = action === 'read'
        ? await client.manager.issueGet({ idOrIdentifier: input.identifier })
        : await client.manager.issueCreate({ projectIdOrKey: projectId, expectedProjectKey: projectKey, title: input.title.trim() })
      if (action === 'read' && item === null) return fail(404, 'NOT_FOUND')
      if (item?.projectId !== projectId || item?.projectKey !== projectKey ||
          typeof item.identifier !== 'string' || !identifierPattern.test(item.identifier) ||
          typeof item.title !== 'string' ||
          (action === 'read' ? input.identifier !== item.identifier : input.title.trim() !== item.title)) {
        return fail(502, 'INVALID_RESULT')
      }
      return reply(res, action === 'read' ? 200 : 201, { identifier: item.identifier, title: item.title })
    } catch {
      // Upstream error messages can include private data. Never echo or log them.
      return fail(502, 'GATEWAY_FAILURE')
    }
  }
}
