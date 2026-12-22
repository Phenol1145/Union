import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  ContractError, GrantStore, resolveOperation, validateManifest, validatePackages, validateResult,
} from '@uni/platform-contracts'

function fail(code, path) {
  throw new ContractError(code, path, '网关拒绝当前请求')
}
function sameAudience(a, b) {
  return a.userId === b.userId && a.workspaceId === b.workspaceId && a.taskId === b.taskId
}

// Only trusted host code can open sessions and install providers. The wire protocol never
// accepts a caller, a destination URL, grants or a list of approved packages from a client.
export function createGateway({approved = [], delegations = {}, delegatedOnly = [], audit = () => {}, onTrace} = {}) {
  const manifests = validatePackages(approved)
  const internal = new Set(delegatedOnly)
  const targets = new Map(Object.entries(delegations).map(([key,ids]) => [key, new Set(ids)]))
  const grants = new GrantStore()
  const routes = new Map()
  const providers = new Map()
  const sessions = new Set()
  const pending = new Set()
  let stopped = false

  function operations() {
    return Array.from(routes.values(), route => route.op)
  }
  function checkActive() {
    if (stopped) fail('UNAUTHORIZED', 'gateway')
  }
  function allowed(route, caller) {
    try {
      if (routes.get(route.op.id) !== route) return false
      grants.authorize(route.op, caller)
      return true
    } catch {
      return false
    }
  }
  function refresh() {
    for (const session of sessions) {
      for (const [id, sub] of session.subs) {
        if (!allowed(sub.route, session.caller)) session.subs.delete(id)
      }
    }
    for (const call of pending) {
      if (!sessions.has(call.session) || !allowed(call.route,call.caller)) call.controller.abort()
      // A parent may still hold data read by an earlier, completed delegation.
      for (const [route,caller] of call.dependencies ?? []) {
        if (!allowed(route,caller)) call.controller.abort()
      }
    }
  }
  function register(manifest, handler) {
    checkActive()
    const parsed = validateManifest(manifest)
    const pkg = manifests.find(m => m.id === parsed.id)
    if (!isDeepStrictEqual(pkg, parsed)) fail('FORBIDDEN', 'manifest')
    if (providers.has(pkg.id)) fail('CONFLICT', 'provider')
    if (pkg.operations.length && typeof handler !== 'function') fail('INVALID_PARAMS', 'handler')
    const registration = {pkg}
    providers.set(pkg.id, registration)
    for (const op of pkg.operations) routes.set(op.id, {op, handler})
    return () => {
      if (providers.get(pkg.id) !== registration) return
      providers.delete(pkg.id)
      for (const op of pkg.operations) routes.delete(op.id)
      refresh()
    }
  }
  function publish(route, caller, event) {
    for (const session of sessions) {
      const sub = session.subs.get(route.op.id)
      if (sub?.route !== route || !sameAudience(session.caller,caller) || !allowed(route,session.caller)) continue
      try { sub.send({operationId:route.op.id, event:structuredClone(event)}) }
      catch { session.subs.delete(route.op.id) }
    }
  }
  async function run(session, request, caller, stack = [], parent, dependencies = new Map(),
    chainId = onTrace ? randomUUID() : undefined) {
    let traceId = parent?.traceId ?? randomUUID()
    let op, record, code = 'OK'
    try {
      if (!sessions.has(session)) fail('UNAUTHORIZED','session')
      const prepared = grants.prepare(operations(),request,caller)
      op = prepared.operation
      if (!parent && internal.has(op.id)) fail('FORBIDDEN','operation')
      if (!parent && prepared.traceId && /^[\w.-]{1,100}$/.test(prepared.traceId)) traceId = prepared.traceId
      const route = routes.get(op.id)
      const controller = new AbortController()
      const signal = parent ? AbortSignal.any([controller.signal, parent.signal]) : controller.signal
      let finished = false
      function check() {
        if (finished || signal.aborted || !sessions.has(session) || !allowed(route, caller)) {
          fail('FORBIDDEN','operation')
        }
      }
      if (parent) dependencies.set(route, caller)
      record = {route, caller, controller, session, dependencies:parent ? undefined : dependencies}
      pending.add(record)
      const context = Object.freeze({
        userId: caller.userId, workspaceId: caller.workspaceId, taskId: caller.taskId,
        traceId, signal, idempotencyKey: prepared.idempotencyKey,
        publish(event) { check(); publish(route,caller,event) },
        async call(next, permissions) {
          check()
          const target = resolveOperation(operations(),next)
          if (target.id === op.id || stack.includes(target.id) || stack.length >= 31) fail('CONFLICT','delegation')
          if (!targets.get(op.id)?.has(target.id) || !Array.isArray(permissions) ||
              permissions.some(p => !op.permissions.includes(p) || p === 'local-admin')) fail('FORBIDDEN','delegation')
          return run(session,next,{...caller,local:false,delegatedPermissions:[...permissions]},
            [...stack,op.id],context,dependencies,chainId)
        },
      })
      try {
        const result = await route.handler(op,prepared.params,context)
        check()
        return validateResult(op,result)
      } finally {
        finished = true
        controller.abort()
      }
    } catch (error) {
      const rejected = error instanceof ContractError ? error : new ContractError('INTERNAL','provider','服务执行失败')
      code = rejected.code
      throw rejected
    } finally {
      if (record) pending.delete(record)
      // Only approved identifiers enter the audit log. Transport credentials, free text and arguments stay out.
      try { audit({traceId,operationId:op?.id,provider:op?.provider,code}) } catch { /* independent telemetry */ }
      // Only a trusted local sink may associate an accepted call with its authenticated principal.
      if (record && onTrace) {
        const {userId,workspaceId,taskId} = caller
        try { onTrace({chainId,traceId,userId,workspaceId,taskId,operationId:op.id,code}) }
        catch { /* telemetry failure cannot change a completed operation */ }
      }
    }
  }

  function open(principal) {
    checkActive()
    const caller = Object.freeze(structuredClone(principal))
    if (!caller?.userId) fail('UNAUTHORIZED','userId')
    const session = {caller, subs:new Map()}
    sessions.add(session)
    return Object.freeze({
      entry:caller.entry,
      call(request) { return run(session, request, caller) },
      subscribe(id, send) {
        if (!sessions.has(session)) fail('UNAUTHORIZED','session')
        if (internal.has(id)) fail('FORBIDDEN','operation')
        const route = routes.get(id)
        if (!route) fail('METHOD_NOT_FOUND','operationId')
        grants.authorize(route.op,caller)
        const sub = {route,send}
        session.subs.set(id,sub)
        return () => {
          if (session.subs.get(id)===sub) session.subs.delete(id)
        }
      },
      close() {
        sessions.delete(session)
        session.subs.clear()
        refresh()
      },
    })
  }
  return Object.freeze({
    register, open, operations,
    hosts:()=> Array.from(new Set(Array.from(providers.values(),p=>p.pkg.host))),
    grant(input) { checkActive(); grants.grant(input) },
    revoke(id) { const removed=grants.revoke(id); refresh(); return removed },
    close() {
      stopped=true
      for (const s of sessions) s.subs.clear()
      sessions.clear()
      routes.clear()
      providers.clear()
      refresh()
    },
  })
}
