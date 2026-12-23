import { randomUUID } from 'node:crypto'
import { ContractError } from '@uni/platform-contracts'

// A preconfigured credential belongs to one remote principal. The management
// request selects only its local alias. It can never supply a target URL.
export function attachRemote(gateway, remote) {
  const { id, url, caller, token, approved, timeoutMs = 30000 } = remote
  const base = new URL(url)
  if (!caller?.userId || !token || !approved?.length || base.username || base.password ||
      (base.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))) {
    throw new ContractError('FORBIDDEN', 'remote', '请先配置受信远端及其调用者范围')
  }
  const routes = []
  const detach = () => routes.splice(0).forEach(remove => remove())
  async function forward(op, params, ctx) {
    if (ctx.userId !== caller.userId || ctx.workspaceId !== caller.workspaceId || ctx.taskId !== caller.taskId ||
        op.permissions.includes('local-admin')) throw new ContractError('FORBIDDEN', 'remote', '远端身份不匹配')
    const request = {
      id: randomUUID(), ns: op.ns, method: op.method, contractVersion: op.contractVersion, params,
      traceId: ctx.traceId, idempotencyKey: ctx.idempotencyKey, auth: { token },
    }
    const signal = ctx.signal
      ? AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs)
    let response
    try {
      response = await fetch(new URL('/rpc', base), {
        method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        signal, body: JSON.stringify(request),
      })
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new ContractError('TIMEOUT', 'remote', '远端请求超时')
      }
      throw new ContractError('UNREACHABLE', 'remote', '远端连接中断或不可达')
    }
    let body
    try {
      body = await response.json()
    } catch {
      if (!response.ok && [502, 503, 504].includes(response.status)) {
        throw new ContractError('UNREACHABLE', 'remote', `远端服务暂不可用 (HTTP ${response.status})`)
      }
      throw new ContractError('UNREACHABLE', 'remote', '远端响应中断或格式无效')
    }
    if (!body || typeof body !== 'object' || body.id !== request.id || body.ns !== op.ns || body.method !== op.method) {
      if (!response.ok && [502, 503, 504].includes(response.status)) {
        throw new ContractError('UNREACHABLE', 'remote', `远端服务暂不可用 (HTTP ${response.status})`)
      }
      throw new ContractError('INTERNAL', 'remote', '远端响应不匹配')
    }
    if (!response.ok || body.ok !== true) {
      const code = ['FORBIDDEN','UNAUTHORIZED','METHOD_NOT_FOUND','NOT_FOUND','CONFLICT','TIMEOUT','INVALID_PARAMS']
        .includes(body.error?.code) ? body.error.code : (response.status === 503 ? 'UNREACHABLE' : 'INTERNAL')
      throw new ContractError(code, 'remote', '远端请求失败')
    }
    return body.result
  }
  try {
    for (const manifest of approved) routes.push(gateway.register(manifest, forward))
    return { id, detach }
  } catch (error) {
    detach()
    throw error
  }
}
