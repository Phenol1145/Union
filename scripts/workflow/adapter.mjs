import { timingSafeEqual } from 'node:crypto'
import { GatewayClientError, GatewayRemoteClient } from '../../packages/gateway-client/dist/index.js'

const fields = {
  read: ['identifier'], target: [], status: ['operationId'],
  create: ['operationId', 'inputVersion', 'targetVersion', 'title'],
}
const routes = new Map(Object.keys(fields).map(action => ['/v1/issues/' + action, action]))
const digest = /^[0-9a-f]{64}$/
const operationId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const issueId = /^iss_[0-9A-HJKMNP-TV-Z]{26}$/
const maxBytes = 16 * 1024
const validSecret = value => typeof value === 'string' && /^[!-~]{24,256}$/.test(value)

function grants(permissions, gatewayToken) {
  if (!Array.isArray(permissions) || permissions.length === 0) throw new Error('Missing grants')
  const seen = new Set()
  return permissions.map(({ token, actions, flowId }) => {
    if (!validSecret(token) || token === gatewayToken || seen.has(token) ||
        !Array.isArray(actions) || !actions.length || actions.some(a => a !== 'read' && a !== 'create') ||
        (actions.includes('create') && (typeof flowId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(flowId) ||
          flowId === gatewayToken || permissions.some(grant => grant.token === flowId)))) {
      throw new Error('Invalid workflow grant')
    }
    seen.add(token)
    return { bearer: Buffer.from('Bearer ' + token), actions: new Set(actions), flowId }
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
    if (!grant.actions.has(action === 'read' ? 'read' : 'create')) return fail(403, 'FORBIDDEN')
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
    const keys = fields[action]
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== keys.length ||
        !keys.every(key => Object.hasOwn(input, key) && typeof input[key] === 'string')) return fail(400, 'INVALID_INPUT')
    if (action === 'read' && !identifierPattern.test(input.identifier)) return fail(403, 'WRONG_TARGET')
    if (keys.includes('operationId') && !operationId.test(input.operationId)) return fail(400, 'INVALID_OPERATION')
    if (action === 'create') {
      if (!digest.test(input.inputVersion) || !digest.test(input.targetVersion)) return fail(400, 'INVALID_VERSION')
      if (!input.title || input.title !== input.title.trim() || input.title.length > 200 || /[\r\n\0]/.test(input.title)) {
        return fail(400, 'INVALID_TITLE')
      }
    }
    const scope = { projectId, projectKey, flowId: grant.flowId }
    const sameProject = item => item?.projectId === projectId && item.projectKey === projectKey
    const validId = item => typeof item.identifier === 'string' && identifierPattern.test(item.identifier)
    const uncertain = () => reply(res, 503, { error: 'OUTCOME_UNKNOWN', operationId: input.operationId })
    const invalid = () => action === 'create' ? uncertain() : fail(502, 'INVALID_RESULT')
    try {
      if (action === 'read') {
        const item = await client.manager.issueGet({ idOrIdentifier: input.identifier })
        if (item === null) return fail(404, 'NOT_FOUND')
        if (!sameProject(item) || item.identifier !== input.identifier || typeof item.title !== 'string') return invalid()
        return reply(res, 200, { identifier: item.identifier, title: item.title })
      }
      // Dedicated RPCs fail closed against pre-migration servers. Never fall back
      // to issueCreate, which does not provide atomic receipts.
      const params = { ...scope, ...input }
      const item = action === 'target' ? await client.manager.workflowTarget(scope)
        : action === 'status' ? await client.manager.workflowStatus(params)
        : await client.manager.workflowIssueCreate(params)
      if (!sameProject(item) || item.flowId !== grant.flowId) return invalid()
      if (action === 'target') {
        if (typeof item.targetVersion !== 'string' || !digest.test(item.targetVersion)) return invalid()
        return reply(res, 200, { targetVersion: item.targetVersion })
      }
      if (item.operationId !== input.operationId) return invalid()
      if (action === 'status' && ['not_found', 'stale', 'unknown'].includes(item.status)) {
        return reply(res, 200, { status: item.status, operationId: input.operationId })
      }
      if (item.status !== 'committed' || !validId(item) || typeof item.issueId !== 'string' || !issueId.test(item.issueId) ||
          typeof item.inputVersion !== 'string' || !digest.test(item.inputVersion) ||
          typeof item.targetVersion !== 'string' || !digest.test(item.targetVersion)) return invalid()
      const { identifier, inputVersion, targetVersion } = item
      if (action === 'status') {
        return reply(res, 200, { status: 'committed', operationId: input.operationId, identifier, inputVersion, targetVersion })
      }
      if (inputVersion !== input.inputVersion || targetVersion !== input.targetVersion ||
          typeof item.replayed !== 'boolean') return invalid()
      return reply(res, item.replayed ? 200 : 201, { identifier, title: input.title })
    } catch (error) {
      // Only protocol-defined errors are safe to expose. An interrupted write
      // might have committed. Reconcile it under the same operation ID.
      if (error instanceof GatewayClientError && error.code === 'CONFLICT' &&
          ['STALE_TARGET', 'OPERATION_CONFLICT', 'OUTCOME_UNKNOWN'].includes(error.message)) {
        return fail(409, error.message)
      }
      return action === 'create' ? uncertain() : fail(502, 'GATEWAY_FAILURE')
    }
  }
}
