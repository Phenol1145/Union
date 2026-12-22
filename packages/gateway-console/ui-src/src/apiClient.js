import { ERROR_MESSAGES, UI_MANIFEST_META } from './constants.js'

export class UiApiError extends Error {
  constructor({ kind, code, message, httpStatus = null, details = {}, retryable = false }) {
    super(message || ERROR_MESSAGES[code] || code)
    this.name = 'UiApiError'
    this.kind = kind
    this.code = code
    this.httpStatus = httpStatus
    this.details = details
    this.retryable = retryable
  }
}

export function createApiClient({
  fetchImpl = (...args) => globalThis.fetch(...args),
  getToken = () => sessionStorage.getItem('local-session'),
  setToken = value => {
    if (value) sessionStorage.setItem('local-session', value)
    else sessionStorage.removeItem('local-session')
  },
  timeoutMs = 15000,
} = {}) {
  async function request(action, args = [], file = undefined) {
    const route = action === 'session' ? '/session' : file ? '/import' : '/manage'
    const token = getToken()
    const headers = {}
    if (token) headers.authorization = 'Bearer ' + token
    headers['content-type'] = file ? 'application/octet-stream' : 'application/json'

    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timer = controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null

    let response
    try {
      response = await fetchImpl(route, {
        method: 'POST',
        headers,
        body:
          file ??
          JSON.stringify({
            action,
            args,
            apiVersion: UI_MANIFEST_META.managementApiCompat.maxVersion,
            callerSurface: 'browser-ui',
          }),
        ...(controller ? { signal: controller.signal } : {}),
      })
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new UiApiError({
          kind: 'connection',
          code: 'TIMEOUT',
          message: ERROR_MESSAGES.TIMEOUT,
          retryable: true,
        })
      }
      throw new UiApiError({
        kind: 'connection',
        code: 'NETWORK_ERROR',
        message: ERROR_MESSAGES.NETWORK_ERROR,
        retryable: true,
      })
    } finally {
      if (timer) clearTimeout(timer)
    }

    let data = null
    try {
      data = await response.json()
    } catch {
      throw new UiApiError({
        kind: 'connection',
        code: response.status >= 500 ? 'HTTP_ERROR' : 'NETWORK_ERROR',
        httpStatus: response.status,
        message:
          response.status >= 500
            ? `管理服务返回异常状态（HTTP ${response.status}），无法解析响应。`
            : '无法解析本机管理服务响应，可能服务已停止或端口不可用。',
        retryable: true,
      })
    }

    if (!response.ok) {
      const rawErr = data?.error
      const code =
        typeof rawErr === 'string'
          ? rawErr
          : typeof rawErr?.code === 'string'
            ? rawErr.code
            : response.status === 401
              ? 'UNAUTHORIZED'
              : response.status === 403
                ? 'FORBIDDEN'
                : response.status === 426
                  ? 'UNSUPPORTED_API_VERSION'
                  : response.status >= 500
                    ? 'HTTP_ERROR'
                    : 'INVALID_REQUEST'

      const details =
        (typeof rawErr === 'object' && rawErr?.details) || data?.details || {}
      const msg =
        (typeof rawErr === 'object' && rawErr?.message) ||
        data?.message ||
        ERROR_MESSAGES[code] ||
        `操作未完成（${code}）`

      const kind =
        response.status >= 500
          ? 'connection'
          : code === 'UNSUPPORTED_API_VERSION' || response.status === 426
            ? 'version-incompatible'
            : code === 'UNAUTHORIZED' ||
                code === 'FORBIDDEN' ||
                code === 'LOCAL_CLI_ONLY' ||
                code === 'SCOPE_VIOLATION' ||
                code === 'INSTANCE_MISMATCH' ||
                response.status === 401 ||
                response.status === 403
              ? 'restricted'
              : 'action'

      throw new UiApiError({
        kind,
        code,
        message: msg,
        httpStatus: response.status,
        details,
        retryable: kind === 'connection' || code === 'BUSY' || code === 'TIMEOUT' || code === 'SOURCE_FAILED' || code === 'UNREACHABLE',
      })
    }

    return data
  }

  async function exchangeNonce(nonce) {
    setToken(nonce)
    try {
      const result = await request('session')
      if (!result?.token) {
        setToken('')
        throw new UiApiError({
          kind: 'restricted',
          code: 'UNAUTHORIZED',
          message: ERROR_MESSAGES.UNAUTHORIZED,
        })
      }
      setToken(result.token)
      return result.token
    } catch (err) {
      setToken('')
      throw err
    }
  }

  return {
    request,
    exchangeNonce,
    getToken,
    setToken,
  }
}
