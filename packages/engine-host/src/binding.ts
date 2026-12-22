import { isDeepStrictEqual } from 'node:util'
import { Context, type Fiber } from 'cordis'
import { ContractError, validateParams, validateResult } from '@uni/platform-contracts'
import type { EngineId, EnginePlugin, Gateway, OperationContext, OperationHandler, PluginApi } from './types.js'

function slot(id: string) {
  return 'union:' + id
}

function forbidden(path: string): never {
  throw new ContractError('FORBIDDEN', path, '插件未获准使用此能力')
}

/** One component per plugin. The Cordis context and gateway never cross the plugin boundary. */
export class Binding {
  readonly fiber: Fiber
  readonly deadline = new AbortController()
  readonly errors: unknown[] = []
  #handler?: OperationHandler
  #unregister?: () => void
  #accepting = false

  constructor(root: Context, hostId: EngineId, readonly plugin: EnginePlugin) {
    const { manifest, setup } = plugin
    const dependencies = Object.keys(manifest.dependencies).filter(id => id !== hostId)
    this.fiber = root.use({
      name: manifest.id,
      inject: dependencies.map(slot),
      apply: async (ctx: Context) => {
        let configuring = true
        let service: unknown
        const api: PluginApi = {
          hostId,
          signal: ctx.fiber.signal,
          provide(value) {
            if (!configuring || value === undefined || service !== undefined) forbidden('provide')
            service = value
          },
          service(id) {
            if (!ctx.fiber.isLive || !dependencies.includes(id)) forbidden('dependencies')
            const value = ctx.get(slot(id))?.value
            if (value === undefined) throw new ContractError('NOT_FOUND', 'service', '依赖未提供服务')
            return value
          },
          onDispose: cleanup => {
            if (!configuring || typeof cleanup !== 'function') forbidden('onDispose')
            ctx.effect(() => async () => {
              try { await cleanup() } catch (error) { this.errors.push(error) }
            })
          },
        }
        try {
          const handler = await setup(Object.freeze(api))
          if (typeof handler === 'function') this.#handler = handler
          else if (manifest.operations.length || handler !== undefined) {
            throw new ContractError('INVALID_PARAMS', 'setup', '缺少有效的操作处理器')
          }
          // A service-less package still contributes an availability dependency.
          ctx.provide(slot(manifest.id), Object.freeze({ value: service }))
        } finally {
          configuring = false
        }
      },
    })
  }

  register(gateway: Gateway) {
    const { manifest } = this.plugin
    this.#unregister = gateway.register(manifest, async (op, raw, incoming) => {
      if (!this.#accepting) throw new ContractError('METHOD_NOT_FOUND', 'method', '提供者已停用')
      const trusted = manifest.operations.find(candidate => candidate.id === op.id)
      if (!trusted || !isDeepStrictEqual(trusted, op) || !this.#handler) forbidden('operation')
      const handler = this.#handler
      const params = validateParams(trusted, raw)
      const signal = AbortSignal.any([incoming.signal, this.deadline.signal])
      return this.fiber.task(async () => {
        let live = true
        const guard = () => {
          if (!live || signal.aborted) forbidden('context')
        }
        const context: OperationContext = {
          traceId: incoming.traceId,
          userId: incoming.userId,
          workspaceId: incoming.workspaceId,
          taskId: incoming.taskId,
          idempotencyKey: incoming.idempotencyKey,
          signal,
          async call(request, permissions) {
            guard()
            if (!Array.isArray(permissions) || !permissions.length) forbidden('permissions')
            const delegated = [...permissions]
            if (delegated.some(p => p === 'local-admin' || !trusted.permissions.includes(p))) forbidden('permissions')
            return incoming.call(request, delegated)
          },
          publish(event) {
            guard()
            return incoming.publish(event)
          },
        }
        try {
          signal.throwIfAborted()
          const result = await handler(trusted, params, Object.freeze(context))
          signal.throwIfAborted()
          return validateResult(trusted, result)
        } catch (error) {
          // A revoked caller cannot learn either a late result or a provider error.
          if (incoming.signal.aborted) forbidden('operation')
          this.deadline.signal.throwIfAborted()
          throw error
        } finally {
          live = false
        }
      })
    })
    this.#accepting = true
  }

  withdraw() {
    this.#accepting = false
    try { this.#unregister?.() } catch (error) { this.errors.push(error) }
  }
}
