import { randomUUID } from 'node:crypto'

// The caller must already own a trusted session. No endpoint or credential comes from file data.
export function transferClient({ session, rpcUrl }) {
  let call
  if (typeof session?.call === 'function') {
    call = (ns, method, params) => session.call({ ns, method, params })
  } else {
    const url = new URL(rpcUrl)
    if (url.origin !== 'http://127.0.0.1:' + url.port || url.username || url.password || !session?.token) {
      throw new Error('Expected a local UniGateway session')
    }
    call = async (ns, method, params) => {
      const { token } = session
      const response = await fetch(url.origin + '/rpc', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45_000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ ns, method, params, auth: { token } }),
      })
      const body = await response.json()
      if (!response.ok || !body.ok) throw Object.assign(new Error('Request failed'), {
        code: body.error?.code ?? 'INTERNAL', path: body.error?.details?.path,
      })
      return body.result
    }
  }
  const forms = (method, params) => call('forms.transfer', method, params)
  const prepare = (method, params) => forms(method, { operationId: randomUUID(), ...params })
  const decide = (method, { operationId, inputRef }) => forms(method, { operationId, inputRef })
  const flow = (method, operationId) => call('flow', method, { operationId })
  return {
    call, close: () => session.close(),
    prepareIngest: params => prepare('prepareIngest', params),
    preview: params => prepare('preview', params),
    submit: async plan => call('flow', 'submit', await decide('confirm', plan)),
    cancel: plan => decide('cancel', plan),
    cancelJob: id => flow('cancel', id),
    run: id => flow('run', id),
    status: id => flow('status', id),
    reconcile: id => flow('reconcile', id),
    result: operationId => forms('result', { operationId }),
  }
}
