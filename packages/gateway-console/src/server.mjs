import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import {
  MANAGEMENT_API_VERSION,
  ManagementContractError,
  SUPPORTED_MANAGEMENT_API_VERSIONS,
  negotiateManagementApiVersion,
  validateChannelIsolation,
  validateManagementRequest,
} from '@uni/platform-contracts'
import { serveGateway } from '@uni/unigateway'
import {
  inspectUiInstallation,
  installUi,
  planUiInstall,
  planUiRemove,
  removeUi,
  rollbackUi,
  setUiEnabled,
} from '@uni/gateway-packages/ui'
import {
  acquireStateLock,
  readPrivateDiscovery,
  removeDaemonFiles,
  statePaths,
  writeDaemonMetadata,
  writePrivateJsonAtomic,
} from './daemon.mjs'
import { check, createManagement } from './management.mjs'
import { DEFAULT_DIST_UI_DIR, loadUiBundle, readVerifiedUiAsset, resolveAttachedUi } from './uiLoader.mjs'

const key = () => randomBytes(32).toString('base64url')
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
  'plan.pending': 'plan.preview',
  'plan.cancel': 'plan.preview',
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
  'ui.install': 'ui.install',
  'ui.enable': 'ui.install',
  'ui.rollback': 'ui.install',
  'ui.remove': 'ui.remove',
  'ui.disable': 'ui.remove',
  'ui.revoke': 'credentials.rotate',
  'credentials.rotate': 'credentials.rotate',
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
const UI_COMPAT_BODY_KEYS = new Set(['action', 'args', 'apiVersion', 'callerSurface', 'instanceId', 'ttlMs', 'planDigest'])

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
    code === 'UI_NOT_ATTACHED' ||
    code === 'UI_DISABLED' ||
    code === 'UNTRUSTED_UI_PACKAGE' ||
    code === 'UNKNOWN_PUBLISHER' ||
    code === 'BAD_SIGNATURE'
  ) {
    return 403
  }
  if (code === 'NOT_FOUND' || code === 'UI_NOT_INSTALLED' || code === 'UI_ASSETS_MISSING') return 404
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

export async function requestConsole(stateDir, action, args, bytes, extra) {
  const { discoveryFile } = statePaths(stateDir)
  const { origin, secret } = readPrivateDiscovery(discoveryFile)
  const bodyPayload = bytes ?? JSON.stringify({ action, args, ...(extra && typeof extra === 'object' ? extra : {}) })
  const response = await fetch(origin + (bytes ? '/import' : '/manage'), {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + secret,
      'Content-Type': bytes ? 'application/octet-stream' : 'application/json',
    },
    body: bodyPayload,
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
  launchTtlMs = 120_000,
  sessionTtlMs = 3_600_000,
}) {
  check(LOOPBACK_HOSTS.has(host), 'FORBIDDEN')
  check(Number.isFinite(launchTtlMs) && launchTtlMs > 0, 'INVALID_REQUEST')
  check(Number.isFinite(sessionTtlMs) && sessionTtlMs > 0, 'INVALID_REQUEST')

  const initialUi = resolveAttachedUi({
    stateDir: resolve(stateDir),
    withUi: withUi === true,
    uiDir,
  })
  let activeUi = initialUi.attached ? initialUi : null
  let uiAttached = Boolean(activeUi)
  let mode = uiAttached ? 'with-ui' : 'headless'
  let uiReason = initialUi.reason ?? 'HEADLESS_MODE'
  let uiError = initialUi.error ?? null
  let uiGeneration = initialUi.generation ?? 0
  let uiBundleDigest = activeUi?.bundleDigest ?? null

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

  let currentSecret = key()
  const sessions = new Map()
  const pendingNonces = new Map()
  let pendingUiPlan = null
  const usedUiPlanIds = new Set()
  const clientTokens = new Set()
  const temporaryClients = new Map()
  let origin, rpc, owner, stopping, pidMetadata

  function invalidateUiSessions() {
    const count = sessions.size
    sessions.clear()
    pendingNonces.clear()
    return count
  }

  function syncPidMetadata() {
    if (!pidMetadata || !owner) return
    pidMetadata = { ...pidMetadata, mode, uiAttached }
    writePrivateJsonAtomic(statePaths(resolvedStateDir).pidFile, pidMetadata)
  }

  function rememberUiPlan(plan) {
    pendingUiPlan = plan
    return plan
  }

  function toContractPlan(plan) {
    if (!plan) return undefined
    return {
      planId: plan.planId,
      planDigest: plan.planDigest,
      instanceId: plan.instanceId,
      action: plan.action,
      expiresAt: plan.expiresAt,
      createdAt: plan.createdAt,
    }
  }

  function markUiPlanUsed(planId) {
    if (usedUiPlanIds.size >= 512) {
      usedUiPlanIds.delete(usedUiPlanIds.values().next().value)
    }
    usedUiPlanIds.add(planId)
    if (pendingUiPlan?.planId === planId) pendingUiPlan = null
  }

  function consumeUiPlanConfirmation(expectedAction, { validatedConfirmation, arg }) {
    if (validatedConfirmation) {
      check(
        pendingUiPlan &&
          pendingUiPlan.planId === validatedConfirmation.planId &&
          pendingUiPlan.action === expectedAction &&
          !usedUiPlanIds.has(validatedConfirmation.planId),
        'PLAN_CONFLICT',
      )
      check(Date.now() < pendingUiPlan.expiresAt, 'PLAN_EXPIRED')
      const stored = pendingUiPlan
      markUiPlanUsed(validatedConfirmation.planId)
      return stored
    }
    if (arg && typeof arg === 'object' && typeof arg.planId === 'string') {
      check(!usedUiPlanIds.has(arg.planId), 'PLAN_CONFLICT')
      check(pendingUiPlan && pendingUiPlan.planId === arg.planId && pendingUiPlan.action === expectedAction, 'PLAN_CONFLICT')
      check(Date.now() < pendingUiPlan.expiresAt, 'PLAN_EXPIRED')
      const stored = pendingUiPlan
      markUiPlanUsed(arg.planId)
      return stored
    }
    check(arg && typeof arg === 'object' && arg.confirm === true, 'CONFIRMATION_REQUIRED')
    return null
  }

  function link() {
    check(uiAttached && activeUi, 'UI_NOT_ATTACHED')
    const nonce = key()
    if (pendingNonces.size >= 16) pendingNonces.delete(pendingNonces.keys().next().value)
    pendingNonces.set(nonce, {
      nonce,
      expiresAt: Date.now() + launchTtlMs,
      generation: uiGeneration,
      bundleDigest: uiBundleDigest,
    })
    return origin + '/#' + nonce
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
    const base = app.health({
      instanceId,
      uiAttached,
      rpcAvailable: Boolean(rpc),
      stopping: Boolean(stopping),
    })
    if (uiAttached) return base

    const uiCap =
      uiError
        ? {
            available: false,
            reason: uiError,
            recovery: 'Reinstall or repair optional management UI via ui.install.',
          }
        : uiReason === 'UI_DISABLED'
          ? {
              available: false,
              reason: 'UI_DISABLED',
              recovery: 'Re-enable optional management UI via ui.enable or start with --with-ui.',
            }
          : {
              available: false,
              reason: 'HEADLESS_MODE',
              recovery: 'Install optional management UI via ui.install or start daemon with --with-ui.',
            }

    return {
      ...base,
      capabilities: {
        ...base.capabilities,
        ui: uiCap,
      },
    }
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    )
    if (
      'http://' + req.headers.host !== origin ||
      (req.headers.origin !== undefined && req.headers.origin !== origin)
    ) {
      return send(res, 403, { error: 'FORBIDDEN' })
    }
    try {
      const requestUrl = new URL(req.url, origin)
      const pathname = requestUrl.pathname

      if (req.method === 'GET' && pathname === '/health') {
        return send(res, 200, buildHealth())
      }
      if (req.method === 'GET' && uiAttached && activeUi) {
        let asset
        try {
          asset = readVerifiedUiAsset(activeUi, pathname)
        } catch (assetErr) {
          invalidateUiSessions()
          activeUi = null
          uiAttached = false
          mode = 'headless'
          uiReason = assetErr?.code ?? 'DIGEST_MISMATCH'
          uiError = assetErr?.code ?? 'DIGEST_MISMATCH'
          uiBundleDigest = null
          syncPidMetadata()
          return send(res, 403, { error: uiError })
        }
        if (asset) {
          res.writeHead(200, { 'Content-Type': asset.contentType })
          return res.end(asset.bytes)
        }
      }
      if (req.method !== 'POST') return send(res, 404, { error: 'NOT_FOUND' })

      const auth = req.headers.authorization
      if (pathname === '/session') {
        if (!uiAttached || !activeUi) return send(res, 404, { error: 'NOT_FOUND' })
        const provided = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : null
        const entry = provided ? pendingNonces.get(provided) : undefined
        if (entry) pendingNonces.delete(provided)
        if (
          entry &&
          Date.now() < entry.expiresAt &&
          entry.generation === uiGeneration &&
          entry.bundleDigest === uiBundleDigest
        ) {
          const token = key()
          const sessionId = 'sess_' + randomBytes(8).toString('hex')
          const expiresAt = Date.now() + sessionTtlMs
          if (sessions.size >= 16) sessions.delete(sessions.keys().next().value)
          sessions.set('Bearer ' + token, {
            sessionId,
            token,
            createdAt: Date.now(),
            expiresAt,
            generation: uiGeneration,
            bundleDigest: uiBundleDigest,
          })
          return send(res, 200, { token, sessionId, expiresAt, instanceId })
        }
        return send(res, 401, { error: 'UNAUTHORIZED' })
      }

      if (pathname === '/session/revoke') {
        if (!uiAttached) return send(res, 404, { error: 'NOT_FOUND' })
        if (typeof auth === 'string' && sessions.has(auth)) {
          sessions.delete(auth)
          return send(res, 200, { revoked: true })
        }
        return send(res, 401, { error: 'UNAUTHORIZED' })
      }

      let tokenKind
      if (auth === 'Bearer ' + currentSecret) {
        tokenKind = 'management-cli'
      } else if (uiAttached && activeUi && typeof auth === 'string' && sessions.has(auth)) {
        const sess = sessions.get(auth)
        if (
          Date.now() < sess.expiresAt &&
          sess.generation === uiGeneration &&
          sess.bundleDigest === uiBundleDigest
        ) {
          tokenKind = 'management-browser'
        } else {
          sessions.delete(auth)
          return send(res, 401, { error: 'UNAUTHORIZED' })
        }
      } else if (typeof auth === 'string' && auth.startsWith('Bearer ') && clientTokens.has(auth.slice(7))) {
        tokenKind = 'business-session'
      } else {
        return send(res, 401, { error: 'UNAUTHORIZED' })
      }

      if (pathname === '/import') {
        validateChannelIsolation('management-api', 'raw-path.import', tokenKind)
        return send(res, 200, await app.execute('import', [], await body(req, 388 * 1024 ** 2)))
      }
      if (pathname !== '/manage') return send(res, 404, { error: 'NOT_FOUND' })

      const parsed = JSON.parse(await body(req, 65536))
      check(parsed && typeof parsed === 'object' && !Array.isArray(parsed), 'INVALID_REQUEST')

      const parsedKeys = Object.keys(parsed)
      const isUiCompatBody =
        'args' in parsed &&
        parsedKeys.every(k => UI_COMPAT_BODY_KEYS.has(k))

      let rawAction
      let args = []
      let structuredParams = {}
      let validatedConfirmation

      if (('apiVersion' in parsed || 'instanceId' in parsed || 'callerSurface' in parsed) && !isUiCompatBody) {
        const canonicalInputAction =
          typeof parsed.action === 'string' ? (CANONICAL_ACTIONS[parsed.action] ?? parsed.action) : parsed.action
        let candidatePlan
        if ((canonicalInputAction === 'ui.install' || canonicalInputAction === 'ui.remove') && pendingUiPlan) {
          candidatePlan = toContractPlan(pendingUiPlan)
        } else if (canonicalInputAction === 'plan.confirm') {
          const currentPending = await app.execute('plan.pending')
          if (currentPending) {
            candidatePlan = {
              planId: currentPending.id,
              planDigest: currentPending.planDigest,
              instanceId,
              action: 'plan.confirm',
              expiresAt: currentPending.expiresAt,
              createdAt: currentPending.createdAt,
            }
          }
        }
        const validated = validateManagementRequest(
          { ...parsed, action: canonicalInputAction },
          {
            instanceId,
            tokenKind,
            grantedScopes: tokenKind === 'management-browser' ? BROWSER_SCOPES : CLI_SCOPES,
            ...(candidatePlan ? { plan: candidatePlan } : {}),
            usedPlanIds: usedUiPlanIds,
          },
        )
        rawAction = parsed.action
        structuredParams = validated.params
        validatedConfirmation = validated.confirmation
        args = Array.isArray(validated.params?.args)
          ? validated.params.args
          : validatedConfirmation?.planId
            ? [validatedConfirmation.planId]
            : []
      } else {
        if ('apiVersion' in parsed) {
          negotiateManagementApiVersion(parsed.apiVersion, 'apiVersion', SUPPORTED_MANAGEMENT_API_VERSIONS)
        }
        if ('instanceId' in parsed) {
          check(typeof parsed.instanceId === 'string' && parsed.instanceId.length > 0, 'INVALID_REQUEST')
          if (parsed.instanceId !== instanceId) {
            throw new ManagementContractError('INSTANCE_MISMATCH', 'instanceId', '请求目标实例与当前运行中的管理实例不一致')
          }
        }
        if ('callerSurface' in parsed) {
          check(parsed.callerSurface === 'cli' || parsed.callerSurface === 'browser-ui', 'INVALID_REQUEST')
          if (parsed.callerSurface === 'browser-ui' && tokenKind !== 'management-browser') {
            throw new ManagementContractError('FORBIDDEN', 'callerSurface', '浏览器来源仅允许浏览器管理会话')
          }
          if (parsed.callerSurface === 'cli' && tokenKind === 'management-browser') {
            throw new ManagementContractError('FORBIDDEN', 'callerSurface', '浏览器会话禁止使用 CLI 来源标识')
          }
        }
        rawAction = parsed.action
        args = parsed.args ?? []
        check(Array.isArray(args), 'INVALID_REQUEST')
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
        const grantId = parsed.untilGrantRevoked
        if (grantId !== undefined) {
          check(tokenKind !== 'management-browser' && typeof grantId === 'string' && !temporaryClients.has(grantId), 'INVALID_REQUEST')
          const grant = (await app.execute('status', [])).grants.find(item => item.id === grantId)
          check(grant && ['userId', 'workspaceId', 'taskId'].every(k => grant[k] === args[0][k]), 'FORBIDDEN')
        }
        const client = connectClient(args[0])
        const lifetime = grantId === undefined ? 3600000 : 60_000
        const expires = Date.now() + lifetime
        const close = () => {
          clearTimeout(timer)
          if (grantId !== undefined) temporaryClients.delete(grantId)
          client.close()
        }
        const timer = setTimeout(close, lifetime).unref()
        if (grantId !== undefined) temporaryClients.set(grantId, close)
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
      if (rawAction === 'status' || rawAction === 'status.read') {
        const s = await app.execute('status')
        const h = buildHealth()
        const uiInfo = inspectUiInstallation(resolvedStateDir, { verify: false })
        return send(res, 200, {
          ...s,
          status: h.status,
          instanceId,
          pid: process.pid,
          apiVersion: MANAGEMENT_API_VERSION,
          supportedApiVersions: [...SUPPORTED_MANAGEMENT_API_VERSIONS],
          mode,
          uiAttached,
          capabilities: h.capabilities,
          ui: {
            installed: uiInfo.installed,
            enabled: uiInfo.enabled,
            attached: uiAttached,
            version: activeUi?.manifest?.version ?? uiInfo.version ?? null,
            bundleDigest: uiBundleDigest ?? uiInfo.bundleDigest ?? null,
            generation: uiGeneration,
            error: uiError,
          },
        })
      }

      if (rawAction === 'plan' || rawAction === 'plan.preview') {
        if (parsed.ttlMs !== undefined) {
          check(Number.isSafeInteger(parsed.ttlMs) && parsed.ttlMs >= 0 && Number.isSafeInteger(Date.now() + parsed.ttlMs), 'INVALID_REQUEST')
        }
        const uiTarget =
          structuredParams?.target === 'ui' ||
          args[0] === 'ui-install' ||
          args[0] === 'ui-remove' ||
          (args[0] === 'ui' && (args[1] === 'install' || args[1] === 'remove'))
        if (uiTarget) {
          if (tokenKind === 'management-browser') {
            throw new ManagementContractError(
              'LOCAL_CLI_ONLY',
              'action',
              '管理 UI 安装与卸载计划仅限本机 CLI 发起',
            )
          }
          const isRemove =
            structuredParams?.mode === 'remove' || args[0] === 'ui-remove' || args[1] === 'remove'
          if (isRemove) {
            const plan = rememberUiPlan(planUiRemove({ stateDir: resolvedStateDir, instanceId, ttlMs: parsed.ttlMs }))
            return send(res, 200, plan)
          }
          const argOpts = args[0] === 'ui-install' ? args[1] : args[2]
          const opts = argOpts && typeof argOpts === 'object' ? argOpts : {}
          const sourceDir =
            structuredParams?.sourceDir ??
            opts.sourceDir ??
            (typeof argOpts === 'string' ? argOpts : undefined)
          const signedBundle = structuredParams?.signedBundle ?? opts.signedBundle
          const expectedDigest = structuredParams?.expectedDigest ?? opts.expectedDigest
          const plan = rememberUiPlan(
            planUiInstall({
              stateDir: resolvedStateDir,
              ttlMs: parsed.ttlMs,
              sourceDir: sourceDir ?? (signedBundle ? undefined : DEFAULT_DIST_UI_DIR),
              signedBundle,
              keys: config.keys,
              expectedDigest,
              instanceId,
            }),
          )
          return send(res, 200, plan)
        }
      }

      if (rawAction === 'ui.install' || rawAction === 'ui.enable' || rawAction === 'ui.rollback') {
        const arg = args[0] && typeof args[0] === 'object' ? args[0] : {}
        const opMode =
          rawAction === 'ui.enable'
            ? 'enable'
            : rawAction === 'ui.rollback'
              ? 'rollback'
              : structuredParams?.mode ?? arg.mode ?? 'install'

        let installedResult
        if (opMode === 'enable') {
          consumeUiPlanConfirmation('ui.install', { validatedConfirmation, arg })
          installedResult = setUiEnabled({
            stateDir: resolvedStateDir,
            enabled: true,
            supportedApiVersions: SUPPORTED_MANAGEMENT_API_VERSIONS,
          })
        } else if (opMode === 'rollback') {
          consumeUiPlanConfirmation('ui.install', { validatedConfirmation, arg })
          installedResult = rollbackUi({
            stateDir: resolvedStateDir,
            supportedApiVersions: SUPPORTED_MANAGEMENT_API_VERSIONS,
          })
        } else {
          const plan = consumeUiPlanConfirmation('ui.install', { validatedConfirmation, arg })
          const sourceDir = structuredParams?.sourceDir ?? arg.sourceDir
          const signedBundle = structuredParams?.signedBundle ?? arg.signedBundle
          const expectedDigest = structuredParams?.expectedDigest ?? arg.expectedDigest
          installedResult = installUi({
            stateDir: resolvedStateDir,
            sourceDir: sourceDir ?? (signedBundle || plan?.sourceDir ? undefined : DEFAULT_DIST_UI_DIR),
            signedBundle,
            keys: config.keys,
            expectedDigest,
            plan: plan ?? undefined,
            confirm: plan?.planId,
            supportedApiVersions: SUPPORTED_MANAGEMENT_API_VERSIONS,
          })
        }

        const loaded = loadUiBundle(installedResult.slotDir, {
          supportedApiVersions: SUPPORTED_MANAGEMENT_API_VERSIONS,
          expectedDigest: installedResult.bundleDigest,
        })
        const invalidatedSessions = invalidateUiSessions()
        activeUi = loaded
        uiAttached = true
        mode = 'with-ui'
        uiReason = null
        uiError = null
        uiGeneration = installedResult.generation
        uiBundleDigest = installedResult.bundleDigest
        syncPidMetadata()
        return send(res, 200, {
          installed: true,
          enabled: true,
          uiAttached: true,
          mode: 'with-ui',
          id: installedResult.id,
          version: installedResult.version,
          bundleDigest: installedResult.bundleDigest,
          generation: installedResult.generation,
          invalidatedSessions,
        })
      }

      if (rawAction === 'ui.remove' || rawAction === 'ui.disable') {
        const arg = args[0] && typeof args[0] === 'object' ? args[0] : {}
        const disableOnly =
          rawAction === 'ui.disable' ||
          structuredParams?.mode === 'disable' ||
          arg.mode === 'disable' ||
          arg.disable === true

        if (disableOnly) {
          consumeUiPlanConfirmation('ui.remove', { validatedConfirmation, arg })
          const disabledResult = setUiEnabled({
            stateDir: resolvedStateDir,
            enabled: false,
            supportedApiVersions: SUPPORTED_MANAGEMENT_API_VERSIONS,
          })
          const invalidatedSessions = invalidateUiSessions()
          activeUi = null
          uiAttached = false
          mode = 'headless'
          uiReason = 'UI_DISABLED'
          uiError = null
          uiGeneration = disabledResult.generation
          uiBundleDigest = null
          syncPidMetadata()
          return send(res, 200, {
            installed: true,
            enabled: false,
            uiAttached: false,
            mode: 'headless',
            generation: disabledResult.generation,
            invalidatedSessions,
          })
        }

        const plan = consumeUiPlanConfirmation('ui.remove', { validatedConfirmation, arg })
        const removedResult = removeUi({
          stateDir: resolvedStateDir,
          plan: plan ?? undefined,
          confirm: plan?.planId,
        })
        const invalidatedSessions = invalidateUiSessions()
        activeUi = null
        uiAttached = false
        mode = 'headless'
        uiReason = 'HEADLESS_MODE'
        uiError = null
        uiGeneration = removedResult.generation
        uiBundleDigest = null
        syncPidMetadata()
        return send(res, 200, {
          installed: false,
          enabled: false,
          uiAttached: false,
          mode: 'headless',
          generation: removedResult.generation,
          retained: removedResult.retained,
          invalidatedSessions,
        })
      }

      if (rawAction === 'credentials.rotate' || rawAction === 'ui.revoke') {
        const arg = args[0] && typeof args[0] === 'object' ? args[0] : {}
        const sessionsOnly = rawAction === 'ui.revoke' || structuredParams?.sessionsOnly === true || arg.sessionsOnly === true
        const invalidatedSessions = invalidateUiSessions()
        if (sessionsOnly) {
          return send(res, 200, { revoked: true, invalidatedSessions })
        }
        currentSecret = key()
        writePrivateJsonAtomic(statePaths(resolvedStateDir).discoveryFile, {
          pid: process.pid,
          instanceId,
          origin,
          secret: currentSecret,
        })
        return send(res, 200, { rotated: true, invalidatedSessions })
      }

      if (rawAction === 'plan.pending') {
        const pendingPlan = await app.execute('plan.pending', args)
        return send(res, 200, { pending: Boolean(pendingPlan), pendingPlan })
      }
      if (rawAction === 'plan.cancel') {
        return send(res, 200, await app.execute('plan.cancel', args))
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
      const meta = {
        createdBy: tokenKind === 'management-browser' ? 'browser-ui' : 'cli',
        ...(Number.isFinite(parsed.ttlMs) && parsed.ttlMs >= 0 ? { ttlMs: parsed.ttlMs } : {}),
        ...(typeof parsed.planDigest === 'string' && parsed.planDigest
          ? { planDigest: parsed.planDigest }
          : validatedConfirmation?.planDigest
            ? { planDigest: validatedConfirmation.planDigest }
            : {}),
      }
      const result = await app.execute(mappedAction, args, undefined, meta)
      if (mappedAction === 'revoke') temporaryClients.get(args[0])?.()
      return send(res, 200, result)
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
      invalidateUiSessions()
      clientTokens.clear()
      await rpc?.close()
      await app.close()
      if (owner) {
        removeDaemonFiles(resolvedStateDir, { instanceId, secret: currentSecret, pid: process.pid })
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
    pidMetadata = {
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
    }
    writeDaemonMetadata(resolvedStateDir, pidMetadata, {
      pid: process.pid,
      instanceId,
      origin,
      secret: currentSecret,
    })
    owner = true
    return {
      instanceId,
      pid: process.pid,
      get mode() {
        return mode
      },
      get uiAttached() {
        return uiAttached
      },
      origin,
      url: uiAttached ? link() : undefined,
      rpcUrl: rpc.url,
      health: buildHealth,
      revokeUiSessions: invalidateUiSessions,
      close,
      connect: connectClient,
    }
  } catch (error) {
    await close()
    throw error
  }
}
