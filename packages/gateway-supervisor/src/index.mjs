import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateManifest } from '@uni/platform-contracts'
import { EngineProcess, remedies } from './process.mjs'
import { failure } from './ipc.mjs'
import { updateHooks } from './updates.mjs'

const defaults = {
  readyTimeoutMs: 20_000, stopTimeoutMs: 8_000, callTimeoutMs: 30_000,
  probeTimeoutMs: 1_000, restartLimit: 2, restartDelayMs: 250,
}

function localSpec(input, settings) {
  const { id, entry, approved, capabilityMap = {}, version } = input
  const path = entry instanceof URL && entry.protocol === 'file:' ? fileURLToPath(entry) : entry
  if (!['unidataengine', 'uniflowengine'].includes(id) || typeof path !== 'string' || !isAbsolute(path)
      || !Array.isArray(approved) || !capabilityMap || typeof capabilityMap !== 'object') {
    throw failure('INVALID_PARAMS', 'instance')
  }
  const optionalCapabilities = input.optionalCapabilities ?? []
  if (!Array.isArray(optionalCapabilities) || optionalCapabilities.some(name => name !== 'lean' || id !== 'unidataengine')) {
    throw failure('INVALID_PARAMS', 'optionalCapabilities')
  }
  const policy = approved.map(validateManifest)
  for (const [key, names] of Object.entries(capabilityMap)) {
    if (!policy.some(pkg => pkg.operations.some(op => op.id === key)) || !Array.isArray(names)
      || names.some(name => !Object.hasOwn(remedies, name))) throw failure('INVALID_PARAMS', 'capabilityMap')
  }
  const spec = {
    id, entry: path, approved: policy, version, autoStart: input.autoStart === true,
    optionalCapabilities: [...optionalCapabilities],
    options: structuredClone(input.options ?? {}), capabilityMap: structuredClone(capabilityMap),
  }
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = input[key] ?? settings[key] ?? fallback
    if (!Number.isSafeInteger(value) || value < (key === 'restartLimit' ? 0 : 1) || value > 2_147_483_647) {
      throw failure('INVALID_PARAMS', key)
    }
    spec[key] = value
  }
  return spec
}

async function probeUrl(url, timeoutMs) {
  const response = await fetch(new URL('/health', url), { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' })
  await response.body?.cancel()
  return response.ok
}

function remoteUrl(url) {
  if (typeof url !== 'string' || !URL.canParse(url)) throw failure('INVALID_PARAMS', 'remote')
  const target = new URL(url)
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password ||
      target.search || target.hash) throw failure('INVALID_PARAMS', 'remote')
  return url
}

/** Instantiate in the trusted local management process only. Never publish these methods as business RPCs. */
export function createSupervisor(settings) {
  const { gateway, instances = [], remote = [], probeRemote = probeUrl, resolveServer } = settings
  const rows = new Map()
  const staged = new Set()
  let closed = false
  function add(row) {
    if (rows.has(row.id)) throw failure('CONFLICT', 'id')
    rows.set(row.id, { ...row, logs: [], restarts: 0, status: 'stopped' })
  }
  for (const item of instances) add({ id: item.id, kind: 'local', spec: localSpec(item, settings) })
  for (const item of remote) {
    if (typeof item.id !== 'string' || !/^[\w.-]+$/.test(item.id)) throw failure('INVALID_PARAMS', 'remote')
    const url = item.url === 'auto' ? 'auto' : remoteUrl(item.url)
    add({ id: item.id, kind: 'remote', url, connected: false })
  }

  function get(id, local = false) {
    const row = rows.get(id)
    if (!row) throw failure('NOT_FOUND', 'id')
    if (local && row.kind !== 'local') throw failure('FORBIDDEN', 'remote')
    return row
  }

  function log(row, event) {
    row.logs.push({ at: Date.now(), event, pending: row.worker?.calls.size ?? 0 })
    if (row.logs.length > 200) row.logs.shift()
  }

  function inspect(id) {
    const row = get(id)
    const { kind, worker, restarts, status, lastError } = row
    if (kind === 'remote') return { id, kind, connected: row.connected, alive: null, ready: null }
    return {
      id, kind, pid: worker?.alive ? worker.child.pid : undefined, status, restarts, lastError,
      alive: worker?.alive ?? false, ready: worker?.ready ?? false, pending: worker?.calls.size ?? 0,
      capabilities: worker?.ready ? structuredClone(worker.capabilities) : {},
    }
  }

  function refresh(row) {
    row.status = Object.values(row.worker.capabilities).every(c => c.available) ? 'ready' : 'degraded'
    row.lastError = undefined
    log(row, row.status)
  }

  function onCrash(row, worker) {
    if (row.worker !== worker || row.updating || closed) return
    row.lastError = 'UNEXPECTED_EXIT'
    log(row, 'unexpected-exit')
    if (row.restarts >= row.spec.restartLimit) {
      row.status = 'failed'
      log(row, 'restart-limit')
      return
    }
    row.status = 'restarting'
    row.timer = setTimeout(() => {
      if (closed || row.worker !== worker) return
      row.restarts++
      start(row.id, true).catch(() => { /* launch has recorded the failure */ })
    }, row.spec.restartDelayMs)
  }

  async function start(id, automatic = false) {
    const row = get(id, true)
    if (closed || row.updating || row.worker?.alive || row.status === 'starting' || row.status === 'stopping') {
      throw failure('CONFLICT', 'instance')
    }
    clearTimeout(row.timer)
    if (!automatic) row.restarts = 0
    row.status = 'starting'
    const worker = new EngineProcess(row.spec, () => onCrash(row, worker))
    row.worker = worker
    log(row, 'starting')
    try {
      await worker.boot()
      if (closed || row.worker !== worker || worker.stopping) throw failure('CONFLICT', 'shutdown')
      worker.register(gateway)
      refresh(row)
      return inspect(id)
    } catch (error) {
      await worker.terminate()
      if (row.worker === worker && row.status === 'starting') {
        row.status = 'failed'
        row.lastError = error.path === 'port' ? 'EADDRINUSE' : error.code === 'TIMEOUT' ? 'READY_TIMEOUT' : 'START_FAILED'
        log(row, row.lastError)
      }
      throw error
    }
  }

  async function stop(id, internal = false) {
    const row = get(id, true)
    if (row.updating && !internal) throw failure('CONFLICT', 'update')
    clearTimeout(row.timer)
    if (row.status === 'stopping') throw failure('CONFLICT', 'instance')
    row.status = 'stopping'
    log(row, 'stopping')
    const report = row.worker?.alive ? await row.worker.stop() : { forced: false, unfinished: 0 }
    row.status = 'stopped'
    row.worker = undefined
    log(row, report.forced ? 'forced-stop' : 'stopped')
    return report
  }

  async function probe(id) {
    const row = get(id)
    if (row.kind === 'remote') {
      try {
        // An active-server.json row is a connection hint. Its PID, paths and token are never adopted.
        const url = row.url === 'auto' ? remoteUrl((await resolveServer('auto', { selfHeal: false })).url) : row.url
        row.connected = await probeRemote(url, settings.probeTimeoutMs ?? defaults.probeTimeoutMs) === true
      }
      catch { row.connected = false }
    } else if (row.worker?.started && row.worker.alive && !row.worker.stopping && !row.updating) {
      const worker = row.worker
      try {
        await worker.probe()
        if (row.worker === worker && worker.alive && !worker.stopping && !row.updating) {
          if (!worker.ready) {
            worker.ready = true
            worker.register(gateway)
          }
          refresh(row)
        }
      } catch {
        if (row.worker === worker && worker.alive && !worker.stopping && !row.updating) {
          row.lastError = 'PROBE_FAILED'
          row.status = 'degraded'
          worker.ready = false
          worker.withdraw()
          worker.capabilities = {}
          log(row, 'probe-failed')
        }
      }
    }
    return inspect(id)
  }

  function updates({ resolveSlots }) {
    return updateHooks({
      resolveSlots, gateway, start, stop, refresh, onCrash, staged,
      select(input) {
        const next = localSpec(input, settings)
        const row = get(next.id, true)
        if (closed || row.updating || ['starting', 'stopping', 'restarting'].includes(row.status)) {
          throw failure('CONFLICT', 'instance')
        }
        return { row, next, previous: row.spec, original: row.worker, running: row.worker?.alive }
      },
    })
  }

  return Object.freeze({
    start: id => start(id), stop: id => stop(id), probe, inspect, updates,
    list: () => Array.from(rows.keys(), inspect),
    logs: id => structuredClone(get(id).logs),
    health: () => ({ ok: !closed, serviceId: 'unigateway' }),
    async restart(id) { await stop(id); return start(id) },
    async boot() {
      const auto = [...rows.values()].filter(row => row.spec?.autoStart)
      await Promise.allSettled(auto.map(row => start(row.id)))
      return auto.map(row => inspect(row.id))
    },
    async close() {
      closed = true
      await Promise.all([...staged].map(worker => worker.stop()))
      staged.clear()
      await Promise.all([...rows.values()].filter(row => row.kind === 'local').map(row => stop(row.id, true)))
    },
  })
}
