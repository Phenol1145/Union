import { pathToFileURL } from 'node:url'
import { createEngineHost } from '@uni/engine-host'
import { failure, peer } from './ipc.mjs'

const routes = new Map()
const controllers = new Map()
let host, probe, callTimeoutMs, providerError

// The parent selects the entry once from its local deployment configuration.
// The operation channel has no path, eval, command, or process management method.
async function boot(spec) {
  if (host) throw failure('CONFLICT')
  const { id, entry, approved, options, version, stopTimeoutMs } = spec
  callTimeoutMs = spec.callTimeoutMs
  const gateway = {
    register(manifest, handler) {
      if (routes.has(manifest.id)) throw failure('CONFLICT')
      routes.set(manifest.id, { manifest, handler })
      return () => routes.delete(manifest.id)
    },
  }
  host = createEngineHost({ id, approved, gateway, version, drainTimeoutMs: stopTimeoutMs })
  const module = await import(pathToFileURL(entry).href)
  // A standalone runtime may bundle its own copy of the contracts package.
  if (typeof module.ContractError === 'function') providerError = module.ContractError
  const context = { id, approved, options }
  const plugins = await module.createPlugins(context)
  await host.start(plugins)
  probe = async () => module.probe ? await module.probe(context) : {}
  return { manifests: host.list(), checks: await probe() }
}

async function invoke({ callId, provider, operationId, params, scope }) {
  const route = routes.get(provider)
  const operation = route?.manifest.operations.find(op => op.id === operationId)
  if (!operation) throw failure('METHOD_NOT_FOUND')
  const controller = new AbortController()
  controllers.set(callId, controller)
  try {
    const { signal } = controller
    return await route.handler(operation, params, {
      ...scope, signal,
      call: (request, permissions) => ipc.request('delegate', { callId, request, permissions }, callTimeoutMs, signal),
      publish: event => ipc.notify('publish', { callId, event }),
    })
  } catch (error) {
    if (providerError && error instanceof providerError) throw failure(error.code, 'provider')
    throw error
  } finally {
    controllers.delete(callId)
  }
}

const ipc = peer(process, async (type, data) => {
  switch (type) {
    case 'boot': return boot(data)
    case 'probe': return probe()
    case 'invoke': return invoke(data)
    case 'cancel': return controllers.get(data.callId)?.abort()
    case 'shutdown':
      try { await host?.stop(); process.exit(0) }
      catch { process.exit(1) }
      break
    default: throw failure('FORBIDDEN')
  }
})

// An orphaned provider must never survive a gateway crash.
process.once('disconnect', () => process.exit(1))
