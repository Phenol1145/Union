import { isDeepStrictEqual } from 'node:util'
import { Context } from 'cordis'
import { ContractError, validateManifest, validatePackages } from '@uni/platform-contracts'
import { Binding } from './binding.js'
import type { EngineHost, EnginePlugin, HostOptions } from './types.js'

export type * from './types.js'

function conflict(message: string): never {
  throw new ContractError('CONFLICT', 'host', message)
}

export function createEngineHost(options: HostOptions): EngineHost {
  const { id, gateway, platform = process.platform + '-' + process.arch, drainTimeoutMs = 5000 } = options
  if (id !== 'unidataengine' && id !== 'uniflowengine') {
    throw new ContractError('INVALID_PARAMS', 'id', '未知的后端宿主')
  }
  if (!Number.isSafeInteger(drainTimeoutMs) || drainTimeoutMs < 1 || drainTimeoutMs > 2_147_483_647) {
    throw new ContractError('INVALID_PARAMS', 'drainTimeoutMs', '卸载时限必须为正整数毫秒')
  }
  const runtime = validateManifest({
    schemaVersion: 1, id, host: id, version: options.version ?? '0.1.0', kind: 'runtime',
    platforms: ['*'], dependencies: {}, conflicts: [], operations: [],
  })
  const approved = options.approved.map(validateManifest)
  const root = new Context()
  const active = new Map<string, Binding>()
  let running = false
  let changing = false
  let draining = false

  async function transition(change: () => Promise<void>) {
    if (changing || draining) conflict('上次生命周期操作尚未结束')
    changing = true
    try { await change() } finally { changing = false }
  }

  function plan(incoming: readonly EnginePlugin[], replacing = new Set<string>()) {
    const plugins = incoming.map(({ manifest: raw, setup }) => {
      const manifest = validateManifest(raw)
      if (manifest.host !== id || !['plugin', 'kernel'].includes(manifest.kind)
        || !approved.some(item => isDeepStrictEqual(item, manifest))) {
        throw new ContractError('FORBIDDEN', 'manifest', '当前宿主未批准此清单')
      }
      if (typeof setup !== 'function') throw new ContractError('INVALID_PARAMS', 'setup', '缺少插件入口')
      return { manifest, setup }
    })
    const kept = [...active.values()].filter(binding => !replacing.has(binding.plugin.manifest.id))
    const all = [runtime, ...kept.map(b => b.plugin.manifest), ...plugins.map(p => p.manifest)]
    const sorted = validatePackages(all, { platform })
    const byId = new Map(plugins.map(p => [p.manifest.id, p]))
    return sorted.filter(pkg => byId.has(pkg.id)).map(pkg => byId.get(pkg.id)!)
  }

  async function drain(bindings: Binding[]) {
    if (!bindings.length) return
    const order = [...bindings].reverse()
    for (const binding of order) {
      binding.withdraw()
      active.delete(binding.plugin.manifest.id)
    }
    // Cordis waits for fiber.task() before reverting services. Keep the host locked
    // after a timeout until even an uncooperative task really releases its fiber.
    draining = true
    const cleanup = (async () => {
      try {
        for (const binding of order) {
          try { await binding.fiber.dispose() } catch (error) { binding.errors.push(error) }
        }
        const errors = order.flatMap(binding => binding.errors)
        if (errors.length) throw new AggregateError(errors, '插件清理失败')
      } finally {
        draining = false
      }
    })()
    let timer: NodeJS.Timeout
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new ContractError('TIMEOUT', 'drainTimeoutMs', '卸载超时，等待任务退出')
        for (const binding of order) binding.deadline.abort(error)
        reject(error)
      }, drainTimeoutMs)
    })
    try { await Promise.race([cleanup, timeout]) } finally { clearTimeout(timer!) }
  }

  async function install(plugins: EnginePlugin[]) {
    const staged: Binding[] = []
    try {
      for (const plugin of plugins) {
        const binding = new Binding(root, id, plugin)
        staged.push(binding)
        await binding.fiber
      }
      for (const binding of staged) {
        binding.register(gateway)
        active.set(binding.plugin.manifest.id, binding)
      }
    } catch (error) {
      try { await drain(staged) } catch (cleanup) {
        throw new AggregateError([error, cleanup], '挂载及清理失败')
      }
      throw error
    }
  }

  function dependents(target: string) {
    if (!active.has(target)) throw new ContractError('NOT_FOUND', 'id', '插件未挂载')
    const affected = new Set([target])
    // Map order is topological because every addition passed plan().
    for (const { plugin: { manifest } } of active.values()) {
      if (Object.keys(manifest.dependencies).some(dep => affected.has(dep))) affected.add(manifest.id)
    }
    return affected
  }

  return Object.freeze({
    id,
    list: () => [...active.values()].map(b => b.plugin.manifest),
    start: (plugins: readonly EnginePlugin[] = []) => transition(async () => {
      if (running) conflict('宿主已启动')
      await install(plan(plugins))
      running = true
    }),
    mount: (plugins: readonly EnginePlugin[]) => transition(async () => {
      if (!running) conflict('宿主未启动')
      await install(plan(plugins))
    }),
    unload: (target: string) => transition(async () => {
      if (dependents(target).size > 1) conflict('其他插件仍依赖此包')
      await drain([active.get(target)!])
    }),
    reload: (replacement: EnginePlugin) => transition(async () => {
      const manifest = validateManifest(replacement.manifest)
      const target = manifest.id
      const affected = dependents(target)
      const current = [...affected].map(key => active.get(key)!)
      const previous = current.map(binding => binding.plugin)
      const next = plan([{ manifest, setup: replacement.setup }, ...previous.slice(1)], affected)
      await drain(current)
      try { await install(next) } catch (error) {
        try { await install(previous) } catch (restore) {
          throw new AggregateError([error, restore], '重载与恢复均失败')
        }
        throw error
      }
    }),
    stop: () => transition(async () => {
      running = false
      await drain([...active.values()])
      await root.fiber.dispose()
    }),
  })
}
