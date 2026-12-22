export class OnboardingApiError extends Error {
  constructor({ code, message, details = {}, httpStatus = 400 }) {
    super(message || code)
    this.name = 'OnboardingApiError'
    this.code = code || 'INVALID_ONBOARDING_INPUT'
    this.details = details
    this.httpStatus = httpStatus
  }
}

export function createOnboardingApiClient({
  fetchImpl = (...args) => globalThis.fetch(...args),
  timeoutMs = 30000,
} = {}) {
  // Keep ephemeral bearer token in closure memory only (never in URL or DOM)
  let sessionToken = ''

  async function postJson(route, payload = {}) {
    const headers = { 'content-type': 'application/json' }
    if (sessionToken) headers.authorization = 'Bearer ' + sessionToken

    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timer = controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null
    let response
    try {
      response = await fetchImpl(route, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        ...(controller ? { signal: controller.signal } : {}),
      })
    } catch (err) {
      throw new OnboardingApiError({
        code: err?.name === 'AbortError' ? 'INSTALL_INTERRUPTED' : 'NETWORK_UNAVAILABLE',
        message: '无法连接本机 GUI 引导服务，可切换为终端 CLI 向导继续。',
      })
    } finally {
      if (timer) clearTimeout(timer)
    }

    let data = null
    try {
      data = await response.json()
    } catch {
      throw new OnboardingApiError({
        code: 'INVALID_ONBOARDING_INPUT',
        message: `引导服务返回无效响应 (HTTP ${response.status})`,
        httpStatus: response.status,
      })
    }

    if (!response.ok || data?.ok === false) {
      throw new OnboardingApiError({
        code: data?.code || data?.error || 'INVALID_ONBOARDING_INPUT',
        message: data?.message || data?.error || '操作未完成',
        details: data?.details || {},
        httpStatus: response.status,
      })
    }
    return data
  }

  async function exchangeNonce(nonce) {
    sessionToken = nonce
    try {
      const res = await postJson('/api/session', {})
      if (!res?.token) {
        sessionToken = ''
        throw new OnboardingApiError({
          code: 'PERMISSION_DENIED',
          message: '引导会话认证失败，请重新打开首开入口。',
          httpStatus: 401,
        })
      }
      sessionToken = res.token
      return res
    } catch (err) {
      sessionToken = ''
      throw err
    }
  }

  async function uploadBundleBytes(file) {
    const buf = await file.arrayBuffer()
    const headers = {
      'content-type': 'application/octet-stream',
      'x-bundle-filename': encodeURIComponent(file.name || 'offline-bundle.json'),
    }
    if (sessionToken) headers.authorization = 'Bearer ' + sessionToken
    const response = await fetchImpl('/api/import-bundle', {
      method: 'POST',
      headers,
      body: buf,
    })
    const data = await response.json()
    if (!response.ok || data?.ok === false) {
      throw new OnboardingApiError({
        code: data?.code || 'UNVERIFIED_ARTIFACT',
        message: data?.message || '离线包校验失败',
        details: data?.details || {},
        httpStatus: response.status,
      })
    }
    return data
  }

  return {
    hasToken: () => Boolean(sessionToken),
    exchangeNonce,
    detect: opts => postJson('/api/detect', opts),
    importBundlePath: bundlePath => postJson('/api/import-bundle-path', { bundlePath }),
    uploadBundleBytes,
    probeRemote: remoteTarget => postJson('/api/probe-remote', { remoteTarget }),
    validatePath: installPath => postJson('/api/validate-path', { installPath }),
    buildPlan: input => postJson('/api/plan', input),
    getResumeInfo: opts => postJson('/api/resume-info', opts),
    applyPlan: input => postJson('/api/apply', input),
    cancelOnboarding: input => postJson('/api/cancel', input),
    handoffManagementUi: () => postJson('/api/handoff/management-ui', {}),
    handoffWorkbench: () => postJson('/api/handoff/workbench', {}),
    closeLauncher: () => postJson('/api/close', {}),
  }
}
