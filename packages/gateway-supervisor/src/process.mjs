import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { validateManifest, validateParams, validateResult } from '@uni/platform-contracts'
import { failure, peer } from './ipc.mjs'

export const remedies = {
  library: '检查工作区数据库文件、访问权限和格式，再重新探测。',
  lean: '检查已配置的 Lean 工具链及其可执行权限。',
  executor: '启动已批准的执行器并检查执行权限。',
}

function capabilities(checks, spec) {
  const names = new Set([...Object.keys(checks), ...Object.values(spec.capabilityMap).flat()])
  const report = {}
  for (const name of names) {
    if (!Object.hasOwn(remedies, name)) continue
    report[name] = checks[name] === true ? { available: true } : { available: false, recovery: remedies[name] }
  }
  return report
}

async function completedWithin(promise, ms) {
  let timer
  try {
    return await Promise.race([promise.then(() => true), new Promise(resolve => {
      timer = setTimeout(() => resolve(false), ms)
    })])
  } finally { clearTimeout(timer) }
}

export class EngineProcess {
  calls = new Map()
  registrations = []
  capabilities = {}
  ready = false
  paused = false
  stopping = false
  exited = Promise.withResolvers()

  constructor(spec, onCrash) {
    this.spec = spec
    // No inherited auth tokens, debugger flags, application loaders or plugin stdout in logs.
    this.child = fork(new URL('./worker.mjs', import.meta.url), [], {
      execArgv: [], env: { PATH: process.env.PATH }, serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    this.ipc = peer(this.child, (type, data) => this.relay(type, data))
    this.alive = !!this.child.pid
    const exit = code => {
      if (this.ended) return
      this.ended = true
      this.alive = false
      const unexpected = this.started && !this.stopping
      this.ready = false
      this.ipc.close()
      this.withdraw()
      this.exited.resolve(code)
      if (unexpected) onCrash()
    }
    this.child.once('exit', exit)
    this.child.once('error', () => {
      if (!this.child.pid) exit(1)
      else this.ipc.close()
    })
    this.child.once('disconnect', () => {
      if (!this.stopping && this.alive) {
        this.ready = false
        this.ipc.close()
        this.withdraw()
        this.child.kill('SIGTERM')
      }
    })
  }

  async boot() {
    const { manifests, checks } = await this.ipc.request('boot', this.spec, this.spec.readyTimeoutMs)
    this.manifests = manifests.map(validateManifest)
    for (const manifest of this.manifests) {
      if (!this.spec.approved.some(item => isDeepStrictEqual(item, manifest))) throw failure('FORBIDDEN', 'manifest')
    }
    if (!this.alive || !this.child.connected) throw failure()
    this.capabilities = capabilities(checks, this.spec)
    this.started = true
    this.ready = true
  }

  register(gateway) {
    if (!this.alive || !this.ready || !this.child.connected) throw failure()
    try {
      for (const manifest of this.manifests) {
        const dispose = gateway.register(manifest, (op, params, ctx) => this.invoke(op, params, ctx))
        this.registrations.push(dispose)
      }
    } catch (error) {
      this.withdraw()
      throw error
    }
  }

  withdraw() {
    for (const dispose of this.registrations.splice(0).reverse()) dispose()
  }

  async probe() {
    const checks = await this.ipc.request('probe', {}, this.spec.probeTimeoutMs)
    this.capabilities = capabilities(checks, this.spec)
  }

  relay(type, { callId, request, permissions, event }) {
    const current = this.calls.get(callId)
    if (!current || current.ctx.signal.aborted) throw failure('FORBIDDEN', 'operation')
    if (type === 'publish') return current.ctx.publish(event)
    if (type !== 'delegate' || !Array.isArray(permissions) || !permissions.length ||
        permissions.some(p => p === 'local-admin' || !current.op.permissions.includes(p))) {
      throw failure('FORBIDDEN', 'delegation')
    }
    return current.ctx.call(request, permissions)
  }

  async invoke(op, raw, ctx) {
    if (!this.alive || !this.ready || !this.registrations.length) throw failure('METHOD_NOT_FOUND')
    if (this.paused) throw failure('CONFLICT', 'drain')
    const map = this.spec.capabilityMap
    for (const name of Object.hasOwn(map, op.id) ? map[op.id] : []) {
      if (!this.capabilities[name]?.available) throw failure('NOT_FOUND', 'capabilities.' + name)
    }
    const { userId, workspaceId, taskId, traceId, idempotencyKey, signal } = ctx
    const scope = { userId, workspaceId, taskId, traceId, idempotencyKey }
    const params = validateParams(op, raw)
    const callId = randomUUID()
    this.calls.set(callId, { ctx, op })
    try {
      const value = await this.ipc.request('invoke', {
        provider: op.provider, operationId: op.id, callId, params, scope,
      }, this.spec.callTimeoutMs, signal)
      return validateResult(op, value)
    } catch (error) {
      this.ipc.notify('cancel', { callId })
      throw error
    } finally {
      this.calls.delete(callId)
    }
  }

  async terminate() {
    this.stopping = true
    this.withdraw()
    if (!this.alive) return
    this.child.kill('SIGTERM')
    if (!await completedWithin(this.exited.promise, 200)) {
      this.child.kill('SIGKILL')
      await this.exited.promise
    }
  }

  async stop() {
    this.stopping = true
    this.ready = false
    const unfinished = this.calls.size
    this.withdraw()
    this.ipc.notify('shutdown')
    const ended = await completedWithin(this.exited.promise, this.spec.stopTimeoutMs)
    if (!ended) {
      this.ipc.close(failure('TIMEOUT', 'shutdown'))
      await this.terminate()
    }
    return { forced: !ended, unfinished }
  }
}
