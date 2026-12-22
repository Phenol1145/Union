import { ContractError, operationsFor, validateManifest, validateParams, validateResult } from '@uni/platform-contracts'

function deny() {
  throw new ContractError('FORBIDDEN', 'operation', '入口未获准使用此操作')
}

function unavailable() {
  throw new ContractError('NOT_FOUND', 'capability', '业务能力不可用，请先连接已授权的后端。')
}

// The trusted adapter supplies a bound session and allowlist. Neither travels into a view or node input.
export function createEntry({ entry, manifests, session, allow = [], supported, filter = () => true }) {
  if (!['vscode', 'workflow', 'mcp'].includes(entry) || (session && session.entry !== entry)) deny()
  const allowed = new Set(allow)
  const declared = operationsFor(manifests.map(validateManifest).flatMap(pkg => pkg.operations), entry)
    .filter(op => allowed.has(op.id) && filter(op))
  const catalog = new Map(declared.map(op => [op.id, op]))
  if (catalog.size !== declared.length) throw new ContractError('CONFLICT', 'operations', '声明重复')
  const capabilities = new Set(supported ?? catalog.keys())
  const operations = Object.freeze(declared.filter(op => capabilities.has(op.id)))
  const watchers = new Map()
  let active = true

  function requireOperation(id) {
    if (!active || !catalog.has(id)) deny()
    if (!capabilities.has(id)) throw new ContractError('METHOD_NOT_FOUND', 'operation', '当前宿主不支持此操作')
    if (!session) unavailable()
    return catalog.get(id)
  }

  async function invoke(id, params, meta = {}) {
    const op = requireOperation(id)
    if (!meta || Object.getPrototypeOf(meta) !== Object.prototype ||
      Reflect.ownKeys(meta).some(key => !['traceId', 'idempotencyKey'].includes(key))) {
      throw new ContractError('INVALID_PARAMS', 'metadata', '不支持的请求字段')
    }
    const { ns, method, contractVersion } = op
    const value = await session.call({ ...meta, ns, method, contractVersion, params: validateParams(op, params) })
    return validateResult(op, value)
  }

  function observe(id, listener) {
    requireOperation(id)
    if (!session.subscribe) unavailable()
    watchers.get(id)?.()
    const off = session.subscribe(id, event => { if (active) listener(event) })
    const dispose = () => {
      if (watchers.get(id) !== dispose) return
      watchers.delete(id)
      off()
    }
    watchers.set(id, dispose)
    return dispose
  }

  function dispose() {
    if (!active) return
    active = false
    for (const off of watchers.values()) off()
    // The session is owned by the application. An accepted task outlives its view.
  }

  return Object.freeze({ entry, connected: !!session, operations, invoke, observe, dispose })
}

export function workflowNodes(options) {
  const adapter = createEntry({ ...options, entry: 'workflow' })
  const nodes = new Map(adapter.operations.map(op => [op.id, Object.freeze({
    operation: op,
    run: (params, meta) => adapter.invoke(op.id, params, meta),
  })]))
  return Object.freeze({ ...adapter, nodes, dispose() { nodes.clear(); adapter.dispose() } })
}

export function mountCommands({ commands, ...options }) {
  const adapter = createEntry({ ...options, entry: 'vscode' })
  const registrations = []
  function dispose() {
    adapter.dispose()
    for (const registration of registrations.splice(0).reverse()) registration.dispose()
  }
  try {
    for (const op of adapter.operations) {
      registrations.push(commands.registerCommand(op.id, params => adapter.invoke(op.id, params)))
    }
    return Object.freeze({ ...adapter, dispose })
  } catch (error) {
    dispose()
    throw error
  }
}
