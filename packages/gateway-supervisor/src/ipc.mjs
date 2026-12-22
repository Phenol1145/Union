import { randomUUID } from 'node:crypto'
import { ContractError } from '@uni/platform-contracts'

const codes = new Set(['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'METHOD_NOT_FOUND', 'INVALID_PARAMS',
  'CONFLICT', 'TIMEOUT', 'INTERNAL'])

export function failure(code = 'INTERNAL', path = 'process') {
  return new ContractError(code, path, '后端操作未完成')
}

// Only the two peers can deliver a response to an outstanding request. Never serialize
// arbitrary error messages, stack traces, module paths or command lines.
export function peer(channel, receive) {
  const pending = new Map()
  let closed = false

  function send(message, onError) {
    if (closed || !channel.connected) return onError?.(failure())
    try {
      channel.send(message, error => { if (error) onError?.(failure()) })
    } catch { onError?.(failure()) }
  }

  channel.on('message', async message => {
    if (closed || !message) return
    const { key, reply, type, data } = message
    if (reply) {
      const error = codes.has(message.code) ? failure(message.code, message.portBusy ? 'port' : 'provider') : undefined
      pending.get(reply)?.(error, data)
      return
    }
    try {
      const result = await receive(type, data)
      if (key) send({ reply: key, data: result }, () => send({ reply: key, code: 'INTERNAL' }))
    } catch (error) {
      if (!key) return
      const portBusy = type === 'boot' && error?.code === 'EADDRINUSE'
      const code = error instanceof ContractError && codes.has(error.code) ? error.code : 'INTERNAL'
      send({ reply: key, portBusy, code: portBusy ? 'CONFLICT' : code })
    }
  })

  return {
    notify(type, data) { send({ type, data }) },
    request(type, data, timeoutMs, signal) {
      return new Promise((resolve, reject) => {
        const key = randomUUID()
        const abort = () => settle(failure('FORBIDDEN', 'operation'))
        const timer = setTimeout(() => settle(failure('TIMEOUT')), timeoutMs)
        function settle(error, result) {
          if (!pending.delete(key)) return
          signal?.removeEventListener('abort', abort)
          clearTimeout(timer)
          if (error) reject(error)
          else resolve(result)
        }
        pending.set(key, settle)
        if (signal?.aborted) return abort()
        signal?.addEventListener('abort', abort, { once: true })
        send({ type, key, data }, settle)
      })
    },
    close(error = failure()) {
      closed = true
      for (const settle of pending.values()) settle(error)
    },
  }
}
