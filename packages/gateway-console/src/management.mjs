import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { createGateway } from '@uni/unigateway'
import { createPackageManager } from '@uni/gateway-packages'
import { recoverLocal, createUpdater } from '@uni/gateway-packages/update'
import { createSupervisor } from '@uni/gateway-supervisor'
import { resolveActiveServer } from '@uni/gateway-client'
import { MANAGEMENT_API_VERSION, SUPPORTED_MANAGEMENT_API_VERSIONS, validateChannelIsolation, validateManagementStatusPayload, validateManifest } from '@uni/platform-contracts'
import { attachRemote } from './remote.mjs'
import { openTrace } from './trace.mjs'

export function check(condition, code) {
  if (!condition) throw Object.assign(Error(code), { code })
}

const errorCode = error => /^[A-Z_]{2,40}$/.test(error?.code) ? error.code : 'INTERNAL'
const DEFAULT_PLAN_TTL_MS = 15 * 60 * 1000
const MAX_RETIRED_PLANS = 512

function computePlanDigest(plan) {
  return createHash('sha256')
    .update(JSON.stringify({ id: plan.id, mode: plan.mode, changes: plan.changes }))
    .digest('hex')
}

const defaultProfiles = {
  knowledge: ['unidataengine'], research: ['unidataengine', 'uniflowengine'], automation: ['uniflowengine'],
}

function policy(components) {
  const manifests = new Map()
  for (const item of components) for (const definition of item.approved ?? []) {
    const manifest = validateManifest(definition)
    for (const op of manifest.operations) {
      validateChannelIsolation('business-rpc', `${op.ns}.${op.method}`, 'business-session')
    }
    if (manifests.has(manifest.id)) check(isDeepStrictEqual(manifest, manifests.get(manifest.id)), 'CONFLICT')
    manifests.set(manifest.id, manifest)
  }
  return [...manifests.values()]
}

export async function createManagement({ stateDir, config }) {
  const root = join(stateDir, 'packages')
  const { engines = [], remote = [], profiles = defaultProfiles } = config
  const approved = policy([...engines, ...remote])
  const operations = approved.flatMap(pkg => pkg.operations)
  const trace = openTrace(stateDir)
  const gateway = createGateway({ approved, delegations: config.delegations, delegatedOnly: config.delegatedOnly,
    onTrace: trace.record })
  const manager = createPackageManager({ root, keys: config.keys ?? {}, source: config.source })
  recoverLocal(root)
  const grants = new Map()
  const attached = new Map()
  const faults = new Map()
  const retiredPlans = new Map()
  const history = []
  const byId = new Map(engines.map(engine => [engine.id, engine]))
  let catalog, catalogError, pending, busy = false

  function rememberRetiredPlan(id, reason) {
    if (!id) return
    if (retiredPlans.size >= MAX_RETIRED_PLANS) {
      retiredPlans.delete(retiredPlans.keys().next().value)
    }
    retiredPlans.set(id, reason)
  }

  function retirePending(reason) {
    if (!pending) return null
    const oldId = pending.id
    rememberRetiredPlan(oldId, reason)
    pending = undefined
    return oldId
  }

  function sanitizePendingPlan(value) {
    if (!value) return null
    return {
      id: value.id,
      planId: value.id,
      mode: value.mode,
      changes: value.changes,
      permissions: value.permissions,
      affected: value.affected,
      bytes: value.bytes,
      planDigest: value.planDigest,
      createdAt: value.createdAt,
      expiresAt: value.expiresAt,
      createdBy: value.createdBy,
    }
  }

  function record(action, code, id) {
    history.push({ at: Date.now(), event: action, code, id: byId.has(id) ? id : undefined })
    if (history.length > 200) history.shift()
  }

  function installed(id) {
    return manager.list().find(row => row.manifest.id === id)
  }

  function spec(engine, directory, version) {
    const dataRoot = join(stateDir, 'data', engine.id)
    return {
      ...engine, version, autoStart: false,
      entry: join(directory ?? root, 'bin/entry.mjs'),
      options: { ...engine.options, dataRoot },
    }
  }

  const supervisor = createSupervisor({
    gateway, remote, resolveServer: resolveActiveServer,
    instances: engines.map(engine => {
      const current = installed(engine.id)
      return spec(engine, current?.directory, current?.manifest.version)
    }),
  })

  function makeDataRoot(id) {
    mkdirSync(join(stateDir, 'data', id), { recursive: true, mode: 0o700 })
  }

  const hooks = supervisor.updates({
    resolveSlots: ({ plan, slots }) => slots.filter(slot => byId.has(slot.id)).map(({ id, directory }) => {
      makeDataRoot(id)
      const { to } = plan.changes.find(change => change.id === id)
      return spec(byId.get(id), directory, to)
    }),
  })
  const updater = createUpdater({ manager, root, ...hooks })

  function grant(raw) {
    const item = { ...raw, id: raw?.id ?? randomUUID() }
    const operation = operations.find(op => op.id === item.operationId)
    check(operation && Array.isArray(item.permissions) &&
      item.permissions.every(p => p !== 'local-admin' && operation.permissions.includes(p)), 'FORBIDDEN')
    gateway.grant(item)
    grants.set(item.id, structuredClone(item))
    return { id: item.id }
  }

  async function start(id, restart = false) {
    check(byId.has(id), 'NOT_FOUND')
    check(installed(id), 'NOT_INSTALLED')
    try {
      manager.verifyInstalled(id)
      makeDataRoot(id)
      faults.delete(id)
      return await (restart ? supervisor.restart(id) : supervisor.start(id))
    } catch (error) {
      if (!supervisor.inspect(id).ready) faults.set(id, supervisor.inspect(id).lastError ?? errorCode(error))
      throw error
    }
  }

  function view() {
    const installed = manager.list().map(({ manifest, pinned, previous }) => ({
      id: manifest.id, kind: manifest.kind, version: manifest.version, previous: previous?.manifest.version, pinned,
    }))
    return {
      profiles, installed, catalogError,
      catalog: catalog?.packages.map(({ manifest, files, publisher }) => ({
        id: manifest.id, version: manifest.version, kind: manifest.kind, publisher,
        permissions: [...new Set(manifest.operations.flatMap(o => o.permissions))],
        dependencies: manifest.dependencies, bytes: files.reduce((sum, file) => sum + file.size, 0),
      })) ?? [],
      engines: engines.map(({ id, autoStart }) => {
        const current = installed.find(item => item.id === id)
        const row = supervisor.inspect(id)
        return {
          ...row, autoStart: autoStart === true, version: current?.version,
          status: !current ? 'not-installed' : faults.has(id) ? 'failed' : row.status,
          lastError: faults.get(id) ?? row.lastError,
        }
      }),
      routes: gateway.operations().map(({ id, provider, ns, method, permissions, contractVersion, entries }) =>
        ({ id, provider, ns, method, permissions, contractVersion, entries })),
      grants: [...grants.values()],
      remote: remote.map(({ id }) => ({ ...supervisor.inspect(id), attached: attached.has(id) })),
      pendingPlan: sanitizePendingPlan(pending),
      history: logs(),
    }
  }

  function logs() {
    return [...history, ...engines.flatMap(({ id }) => supervisor.logs(id).map(event => ({ ...event, id })))]
      .sort((a, b) => b.at - a.at).slice(0, 200)
  }

  async function plan([mode, ...items], meta = {}) {
    check(items.length && items.every(item => typeof item === 'string'), 'INVALID_REQUEST')
    let value
    if (mode === 'remove') value = manager.planRemove(items)
    else if (mode === 'rollback') {
      check(items.length === 1, 'INVALID_REQUEST')
      value = manager.planRollback(items[0])
    } else {
      check(['install', 'repair', 'update'].includes(mode), 'INVALID_REQUEST')
      check(!catalogError, catalogError)
      catalog ??= await manager.catalog()
      const requests = items.map(item => {
        const [id, version] = item.split('@')
        if (mode !== 'install') check(installed(id), 'NOT_INSTALLED')
        return { id, version, repair: mode === 'repair' }
      })
      value = manager.plan(catalog, requests)
    }
    check(value.changes.length, 'NO_CHANGES')
    const changes = value.changes.map(change => {
      const engine = byId.get(change.id)
      if (!engine) return change
      check(change.kind === 'runtime' && change.host === change.id, 'INVALID_RUNTIME')
      const extra = engine.approved.flatMap(pkg => pkg.operations.flatMap(op => op.permissions))
      return { ...change, permissions: [...new Set([...change.permissions, ...extra])] }
    })
    const permissions = [...new Set(changes.flatMap(row => row.permissions))]
    const createdAt = Date.now()
    const ttlMs = Number.isFinite(meta?.ttlMs) && meta.ttlMs >= 0 ? meta.ttlMs : DEFAULT_PLAN_TTL_MS
    const expiresAt = createdAt + ttlMs
    const createdBy = meta?.createdBy === 'browser-ui' ? 'browser-ui' : 'cli'
    const planDigest = computePlanDigest({ id: value.id, mode, changes })
    retirePending('replaced')
    pending = Object.assign(Object.create(null), value, {
      mode,
      changes,
      permissions,
      planDigest,
      createdAt,
      expiresAt,
      createdBy,
    })
    // Keep handle association in WeakMap on `value` for manager.apply / updater.update while returning rich plan metadata
    const handle = pending
    pending._handle = value
    return {
      ...value,
      planId: value.id,
      mode,
      changes,
      permissions,
      planDigest,
      createdAt,
      expiresAt,
      createdBy,
    }
  }

  async function apply(confirm, meta = {}) {
    if (typeof confirm === 'string' && retiredPlans.has(confirm)) {
      const reason = retiredPlans.get(confirm)
      check(reason !== 'expired', 'PLAN_EXPIRED')
      check(false, 'PLAN_CONFLICT')
    }
    check(pending && confirm === pending.id, 'CONFIRMATION_REQUIRED')
    if (meta?.planDigest && meta.planDigest !== pending.planDigest) {
      check(false, 'PLAN_CONFLICT')
    }
    if (Date.now() >= pending.expiresAt) {
      retirePending('expired')
      check(false, 'PLAN_EXPIRED')
    }
    const plan = pending
    const managerPlan = plan._handle ?? plan
    pending = undefined
    rememberRetiredPlan(plan.id, 'used')
    const targets = plan.changes.filter(change => byId.has(change.id))
    if (targets[0]?.to === null) {
      const stopped = []
      try {
        for (const { id } of targets) {
          const row = supervisor.inspect(id)
          check(!row.pending, 'BUSY')
          if (row.alive) { await supervisor.stop(id); stopped.push(id) }
        }
        await manager.apply(managerPlan, { confirm })
        const removed = new Set(targets.flatMap(({ id }) =>
          byId.get(id).approved.flatMap(pkg => pkg.operations.map(op => op.id))))
        for (const [key, grant] of grants) {
          if (removed.has(grant.operationId)) {
            gateway.revoke(key)
            grants.delete(key)
          }
        }
      } catch (error) {
        await Promise.allSettled(stopped.map(id => start(id)))
        throw error
      }
    } else if (targets.length) {
      await updater.update(managerPlan, { confirm })
    } else {
      await manager.apply(managerPlan, { confirm })
    }
    for (const { id } of targets) faults.delete(id)
    return view()
  }

  function cancelPendingPlan(targetId) {
    if (typeof targetId === 'string' && retiredPlans.has(targetId)) {
      check(false, 'PLAN_CONFLICT')
    }
    if (!pending) {
      return { cancelled: false, planId: targetId ?? null }
    }
    if (typeof targetId === 'string' && targetId !== pending.id) {
      check(false, 'PLAN_CONFLICT')
    }
    const cancelledId = retirePending('cancelled')
    return { cancelled: true, planId: cancelledId }
  }

  async function command(action, args, bytes, meta = {}) {
    const [id] = args
    switch (action) {
      case 'import':
        check(bytes instanceof Uint8Array, 'INVALID_REQUEST')
        // fall through: both operations replace the current source after verification
      case 'refresh':
        retirePending('replaced')
        catalog = await manager.catalog(action === 'import' ? bytes : undefined)
        catalogError = undefined
        return view()
      case 'plan': return plan(args, meta)
      case 'plan.cancel': return cancelPendingPlan(id)
      case 'apply': return apply(id, meta)
      case 'start': return start(id)
      case 'restart': return start(id, true)
      case 'stop': return supervisor.stop(id)
      case 'probe': return supervisor.probe(id)
      case 'grant': return grant(id)
      case 'revoke':
        check(gateway.revoke(id), 'NOT_FOUND')
        grants.delete(id)
        return { revoked: true }
      case 'connect': {
        const config = remote.find(item => item.id === id)
        check(config && !attached.has(id), 'INVALID_REQUEST')
        check((await supervisor.probe(id)).connected, 'UNREACHABLE')
        attached.set(id, attachRemote(gateway, config))
        return { connected: true }
      }
      case 'disconnect':
        check(attached.has(id), 'NOT_FOUND')
        attached.get(id).detach()
        attached.delete(id)
        return { connected: false }
      default: check(false, 'UNKNOWN_COMMAND')
    }
  }

  async function execute(action, args = [], bytes, meta = {}) {
    if (action === 'status') return view()
    if (action === 'logs') return logs()
    if (action === 'plan.pending') return sanitizePendingPlan(pending)
    check(['import','refresh','plan','plan.cancel','apply','start','restart','stop','probe','grant','revoke','connect','disconnect']
      .includes(action) && Array.isArray(args), 'UNKNOWN_COMMAND')
    check(!busy, 'BUSY')
    busy = true
    try {
      const result = await command(action, args, bytes, meta)
      record(action, 'OK', args[0])
      return result
    } catch (error) {
      record(action, errorCode(error), args[0])
      throw error
    } finally { busy = false }
  }

  function sanitizeEngineSummary(row, current) {
    const summary = {
      id: row.id,
      status: !current ? 'not-installed' : faults.has(row.id) ? 'failed' : row.status,
      alive: Boolean(row.alive),
      ready: Boolean(row.ready),
      autoStart: row.autoStart === true,
    }
    if (current?.version !== undefined) summary.version = current.version
    if (typeof row.pending === 'number') summary.pending = row.pending
    if (typeof row.restarts === 'number') summary.restarts = row.restarts
    const lastError = faults.get(row.id) ?? row.lastError
    if (typeof lastError === 'string' && lastError.trim()) summary.lastError = lastError
    if (row.capabilities && typeof row.capabilities === 'object') {
      summary.capabilities = row.capabilities
    }
    return summary
  }

  function health({ instanceId, uiAttached = false, rpcAvailable = true, stopping = false } = {}) {
    const snapshot = view()
    const engineRows = snapshot.engines.map(row => {
      const current = snapshot.installed.find(item => item.id === row.id)
      return sanitizeEngineSummary(row, current)
    })
    let overallStatus = 'ready'
    if (stopping) overallStatus = 'stopping'
    else if (
      catalogError ||
      engineRows.some(e => e.status === 'failed' || e.status === 'degraded') ||
      !rpcAvailable
    ) {
      overallStatus = 'degraded'
    }
    const capabilities = {
      managementApi: { available: true },
      businessRpc: rpcAvailable
        ? { available: true }
        : { available: false, reason: 'RPC_UNAVAILABLE', recovery: 'Restart management daemon to rebind business RPC listener.' },
      ui: uiAttached
        ? { available: true }
        : { available: false, reason: 'HEADLESS_MODE', recovery: 'Start daemon with --with-ui to attach optional management UI.' },
      catalog: catalogError
        ? { available: false, reason: String(catalogError), recovery: 'Import a valid signed offline bundle or refresh configured source.' }
        : { available: true },
    }
    return validateManagementStatusPayload({
      status: overallStatus,
      instanceId,
      pid: process.pid,
      stateRoot: stateDir,
      apiVersion: MANAGEMENT_API_VERSION,
      supportedApiVersions: [...SUPPORTED_MANAGEMENT_API_VERSIONS],
      capabilities,
      engines: engineRows,
      uiAttached: Boolean(uiAttached),
      mode: uiAttached ? 'with-ui' : 'headless',
    })
  }

  async function close() {
    for (const item of attached.values()) item.detach()
    await supervisor.close()
    gateway.close()
    manager.close()
  }

  try {
    if (config.offline) {
      try { catalog = await manager.catalog(readFileSync(config.offline)) }
      catch (error) {
        catalogError = errorCode(error)
        record('catalog', catalogError)
      }
    }
    for (const item of config.grants ?? []) grant(item)
    for (const { id, autoStart } of engines) {
      if (autoStart && installed(id)) {
        try { await start(id) } catch (error) { record('start', errorCode(error), id) }
      }
    }
    return { gateway, manager, execute, health, trace: trace.match, close }
  } catch (error) {
    await close()
    throw error
  }
}
