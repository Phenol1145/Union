import { ERROR_MESSAGES, STATE_META, UI_MANIFEST_META } from './constants.js'

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, s => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[s])
}

export function formatBytes(value) {
  const num = Number(value ?? 0)
  if (!Number.isFinite(num) || num <= 0) return '0 KB'
  return num >= 1048576 ? (num / 1048576).toFixed(1) + ' MB' : Math.ceil(num / 1024) + ' KB'
}

export function checkApiCompatibility(
  payload,
  supportedVersions = UI_MANIFEST_META.managementApiCompat.supportedVersions,
) {
  if (!payload || typeof payload !== 'object') {
    return {
      compatible: false,
      compatMode: 'unknown',
      uiSupportedVersions: [...supportedVersions],
      serverApiVersion: null,
      serverSupportedVersions: [],
      reason: '缺少管理服务版本信息。',
    }
  }

  const hasApiVersion = Object.hasOwn(payload, 'apiVersion') && payload.apiVersion !== undefined
  const hasSupportedList =
    Object.hasOwn(payload, 'supportedApiVersions') && payload.supportedApiVersions !== undefined

  if (!hasApiVersion && !hasSupportedList) {
    return {
      compatible: true,
      compatMode: 'legacy-v1',
      uiSupportedVersions: [...supportedVersions],
      serverApiVersion: 1,
      serverSupportedVersions: [1],
      reason: null,
    }
  }

  const serverVersion = hasApiVersion ? payload.apiVersion : null
  const serverSupported = Array.isArray(payload.supportedApiVersions)
    ? payload.supportedApiVersions.filter(v => Number.isSafeInteger(v) && v > 0)
    : Number.isSafeInteger(serverVersion) && serverVersion > 0
      ? [serverVersion]
      : []

  const versionMatches =
    !hasApiVersion || (Number.isSafeInteger(serverVersion) && supportedVersions.includes(serverVersion))
  const intersection = serverSupported.filter(v => supportedVersions.includes(v))
  const compatible = versionMatches && intersection.length > 0

  return {
    compatible,
    compatMode: compatible ? 'negotiated-v1' : 'incompatible',
    uiSupportedVersions: [...supportedVersions],
    serverApiVersion: serverVersion,
    serverSupportedVersions: serverSupported,
    reason: compatible
      ? null
      : `UI 支持管理接口 v${supportedVersions.join('/v')}，但服务端报告 ${
          serverSupported.length ? 'v' + serverSupported.join('/v') : String(serverVersion ?? '未知版本')
        }。`,
  }
}

export function classifyError(error) {
  if (!error) return null
  const code = typeof error.code === 'string' && error.code ? error.code : 'INTERNAL'
  const httpStatus = typeof error.httpStatus === 'number' ? error.httpStatus : null
  const details = error.details && typeof error.details === 'object' ? error.details : {}
  const message =
    typeof error.message === 'string' && error.message && error.message !== code
      ? error.message
      : ERROR_MESSAGES[code] ?? `操作未完成（${code}）。`

  let kind = error.kind
  if (!kind) {
    if (
      code === 'NETWORK_ERROR' ||
      code === 'TIMEOUT' ||
      code === 'HTTP_ERROR' ||
      (httpStatus !== null && httpStatus >= 500)
    ) {
      kind = 'connection'
    } else if (code === 'UNSUPPORTED_API_VERSION' || httpStatus === 426) {
      kind = 'version-incompatible'
    } else if (
      code === 'UNAUTHORIZED' ||
      code === 'FORBIDDEN' ||
      code === 'LOCAL_CLI_ONLY' ||
      code === 'SCOPE_VIOLATION' ||
      code === 'INSTANCE_MISMATCH' ||
      httpStatus === 401 ||
      httpStatus === 403
    ) {
      kind = 'restricted'
    } else {
      kind = 'action'
    }
  }

  return {
    kind,
    code,
    message,
    httpStatus,
    details,
    retryable: Boolean(error.retryable ?? (kind === 'connection' || code === 'BUSY' || code === 'TIMEOUT' || code === 'SOURCE_FAILED' || code === 'UNREACHABLE')),
  }
}

export function normalizeSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const engines = Array.isArray(raw.engines) ? raw.engines : []
  const installed = Array.isArray(raw.installed) ? raw.installed : []
  const catalog = Array.isArray(raw.catalog) ? raw.catalog : []
  const routes = Array.isArray(raw.routes) ? raw.routes : []
  const grants = Array.isArray(raw.grants) ? raw.grants : []
  const remote = Array.isArray(raw.remote) ? raw.remote : []
  const history = Array.isArray(raw.history) ? raw.history : []
  const profiles =
    raw.profiles && typeof raw.profiles === 'object'
      ? raw.profiles
      : {
          knowledge: ['unidataengine'],
          research: ['unidataengine', 'uniflowengine'],
          automation: ['uniflowengine'],
        }
  const capabilities =
    raw.capabilities && typeof raw.capabilities === 'object' && !Array.isArray(raw.capabilities)
      ? raw.capabilities
      : {}
  const pendingPlan =
    raw.pendingPlan && typeof raw.pendingPlan === 'object' && !Array.isArray(raw.pendingPlan)
      ? raw.pendingPlan
      : null

  return {
    status: typeof raw.status === 'string' ? raw.status : null,
    instanceId: typeof raw.instanceId === 'string' ? raw.instanceId : null,
    pid: typeof raw.pid === 'number' ? raw.pid : null,
    apiVersion: raw.apiVersion,
    supportedApiVersions: raw.supportedApiVersions,
    mode: typeof raw.mode === 'string' ? raw.mode : null,
    uiAttached: typeof raw.uiAttached === 'boolean' ? raw.uiAttached : null,
    restricted: raw.restricted === true,
    restrictionReason: typeof raw.restrictionReason === 'string' ? raw.restrictionReason : null,
    grantedScopes: Array.isArray(raw.grantedScopes) ? raw.grantedScopes : null,
    requiredScopes: Array.isArray(raw.requiredScopes) ? raw.requiredScopes : null,
    catalogError: typeof raw.catalogError === 'string' && raw.catalogError ? raw.catalogError : null,
    profiles,
    installed,
    catalog,
    engines,
    routes,
    grants,
    remote,
    pendingPlan,
    history,
    capabilities,
  }
}

export function deriveOperationalState({ snapshot = null, lastError = null, hasToken = true } = {}) {
  const normalizedError = classifyError(lastError)
  const compat = snapshot
    ? checkApiCompatibility(snapshot)
    : {
        compatible: true,
        compatMode: 'pending',
        uiSupportedVersions: [...UI_MANIFEST_META.managementApiCompat.supportedVersions],
        serverApiVersion: null,
        serverSupportedVersions: [],
        reason: null,
      }

  // 1. Disconnected: connection/network failure, server stopped/error without live link, or missing initial connection
  if (
    normalizedError?.kind === 'connection' ||
    (!snapshot && !normalizedError && !hasToken) ||
    snapshot?.status === 'stopped' ||
    snapshot?.status === 'error'
  ) {
    const reasons = []
    if (normalizedError) reasons.push(`${normalizedError.code}: ${normalizedError.message}`)
    else if (snapshot?.status === 'stopped' || snapshot?.status === 'error') {
      reasons.push(`管理服务报告状态为 ${snapshot.status}。`)
    } else {
      reasons.push('未检测到有效管理会话令牌或活动连接。')
    }
    return {
      state: 'disconnected',
      ...STATE_META.disconnected,
      summary: '无法从本机 UniGateway 守护进程读取有效状态，请勿将连接异常误判为空数据。',
      reasons,
      nextSteps: [
        { text: '在本机终端确认或启动守护进程', command: 'unigateway start' },
        { text: '若需独立打开本机管理界面，请运行带界面模式或获取一次性登录链接', command: 'unigateway link' },
        { text: '确认服务恢复后点击重新连接', action: 'retry', label: '重新连接' },
      ],
      canRenderData: false,
      compat,
      error: normalizedError,
    }
  }

  // 2. Version Incompatible: server returned UNSUPPORTED_API_VERSION or incompatible apiVersion/supportedApiVersions
  if (normalizedError?.kind === 'version-incompatible' || (snapshot && !compat.compatible)) {
    const supportedByServer =
      normalizedError?.details?.supportedVersions ?? compat.serverSupportedVersions
    const serverDesc =
      Array.isArray(supportedByServer) && supportedByServer.length
        ? 'v' + supportedByServer.join('/v')
        : compat.serverApiVersion != null
          ? 'v' + compat.serverApiVersion
          : '未知版本'
    return {
      state: 'version-incompatible',
      ...STATE_META['version-incompatible'],
      summary: `当前 UI 仅兼容管理接口 v${UI_MANIFEST_META.managementApiCompat.supportedVersions.join('/v')}，检测到服务端协议为 ${serverDesc}。`,
      reasons: [compat.reason ?? normalizedError?.message ?? '管理接口版本协商失败。'],
      nextSteps: [
        { text: '请通过本机 CLI 升级或对齐 UniGateway UI 组件版本', command: 'unigateway ui update' },
        { text: '升级期间可继续使用本机 CLI 查看状态与计划', command: 'unigateway status' },
        { text: '版本对齐后点击重试检测', action: 'retry', label: '重试检测' },
      ],
      canRenderData: false,
      compat,
      error: normalizedError,
    }
  }

  // 3. Restricted: auth expired, forbidden, local-cli-only rejection, scope violation, instance mismatch, or snapshot.restricted
  const missingPlanScope =
    Array.isArray(snapshot?.grantedScopes) && !snapshot.grantedScopes.includes('management:read')
  if (normalizedError?.kind === 'restricted' || snapshot?.restricted || missingPlanScope) {
    const code = normalizedError?.code ?? (snapshot?.restricted ? 'SCOPE_VIOLATION' : 'UNAUTHORIZED')
    const reasons = []
    if (normalizedError) reasons.push(`${normalizedError.code}: ${normalizedError.message}`)
    if (snapshot?.restrictionReason) reasons.push(snapshot.restrictionReason)
    if (Array.isArray(snapshot?.grantedScopes)) {
      reasons.push(
        `当前会话已授予作用域：${snapshot.grantedScopes.length ? snapshot.grantedScopes.join('、') : '无'}`,
      )
    }
    const hardLocked =
      !snapshot || code === 'UNAUTHORIZED' || code === 'INSTANCE_MISMATCH' || missingPlanScope
    const nextSteps = []
    if (code === 'UNAUTHORIZED') {
      nextSteps.push({ text: '在本机终端重新生成一次性浏览器启动链接', command: 'unigateway link' })
    } else if (code === 'LOCAL_CLI_ONLY') {
      nextSteps.push({
        text: '该操作受浏览器安全边界限制，请改用本机 CLI 执行（如 start/stop/ui/rotate/rollback）',
        command: 'unigateway status',
      })
    } else if (code === 'INSTANCE_MISMATCH') {
      nextSteps.push({ text: '当前页面绑定了旧的管理实例，请刷新并重新连接最新实例', action: 'refresh', label: '刷新连接' })
    } else {
      nextSteps.push({ text: '请由本机管理员使用 CLI 检查或授予所需作用域', command: 'unigateway status' })
    }
    if (normalizedError) {
      nextSteps.push({ text: '核实权限后可重新尝试或恢复只读视图', action: hardLocked ? 'retry' : 'clear-error', label: hardLocked ? '重试连接' : '返回当前视图' })
    }
    return {
      state: 'restricted',
      ...STATE_META.restricted,
      summary:
        code === 'LOCAL_CLI_ONLY'
          ? '所请求的操作仅限本机 CLI 执行，浏览器界面不得代为提权或绕过确认边界。'
          : '当前浏览器会话未获得完整管理权限，请先完成本机认证或使用 CLI。',
      reasons: reasons.length ? reasons : ['权限校验未通过。'],
      nextSteps,
      canRenderData: !hardLocked,
      compat,
      error: normalizedError,
    }
  }

  if (!snapshot) {
    return {
      state: 'disconnected',
      ...STATE_META.disconnected,
      summary: '尚未获取本机管理状态快照。',
      reasons: [normalizedError ? `${normalizedError.code}: ${normalizedError.message}` : '连接尚未初始化。'],
      nextSteps: [{ text: '点击重新连接以读取本机状态', action: 'retry', label: '重新连接' }],
      canRenderData: false,
      compat,
      error: normalizedError,
    }
  }

  // 4. Engine Not Installed
  const installedEngines = snapshot.engines.filter(e => e.status !== 'not-installed')
  const hasAnyInstalledPackage = snapshot.installed.length > 0 || installedEngines.length > 0
  if (!hasAnyInstalledPackage) {
    const reasons = ['当前状态目录中尚未安装 UniDataEngine 或 UniFlowEngine 运行时。']
    if (snapshot.catalogError) {
      reasons.push(`离线发行包状态异常（${snapshot.catalogError}），需导入有效离线包或同步发行源。`)
    }
    return {
      state: 'engine-not-installed',
      ...STATE_META['engine-not-installed'],
      summary: '已完成与本机管理守护进程的连接。请选择工作环境并检查安装计划后再安装引擎。',
      reasons,
      nextSteps: [
        { text: '选择下方用途卡片并点击“查看安装计划”，或先导入签名离线包', action: 'import', label: '导入离线包' },
        { text: '也可先同步管理员配置的发行源目录', action: 'refresh', label: '同步发行源' },
      ],
      canRenderData: true,
      compat,
      error: normalizedError,
    }
  }

  // 5. Degraded: gateway degraded, any engine failed/degraded/stopped(when installed), missing capability, or catalogError
  const degradedReasons = []
  const nextSteps = []
  if (snapshot.status === 'degraded') {
    degradedReasons.push('管理守护进程报告整体状态为 degraded。')
  }
  if (snapshot.catalogError) {
    degradedReasons.push(`发行目录不可用（${snapshot.catalogError}）：${ERROR_MESSAGES[snapshot.catalogError] ?? snapshot.catalogError}`)
    nextSteps.push({ text: '导入有效的签名离线包或同步发行源以恢复安装/更新能力', action: 'import', label: '导入离线包' })
  }
  for (const [capName, cap] of Object.entries(snapshot.capabilities ?? {})) {
    if (cap && cap.available === false) {
      degradedReasons.push(
        `网关能力 ${capName} 不可用：${cap.reason ?? '未就绪'}${cap.recovery ? '（建议：' + cap.recovery + '）' : ''}`,
      )
    }
  }
  for (const engine of snapshot.engines) {
    if (engine.status === 'not-installed') continue
    if (engine.status === 'degraded' || engine.status === 'failed' || engine.status === 'stopped' || engine.lastError) {
      const errText = engine.lastError ? ` [${engine.lastError}] ${ERROR_MESSAGES[engine.lastError] ?? ''}` : ''
      degradedReasons.push(`引擎 ${engine.id} 状态为 ${engine.status}${errText}`)
      if (engine.status === 'stopped' || engine.status === 'failed') {
        nextSteps.push({
          text: `尝试启动或探测引擎 ${engine.id}`,
          action: engine.lastError === 'DIGEST_MISMATCH' ? 'page' : 'start',
          actionTarget: engine.lastError === 'DIGEST_MISMATCH' ? '更新' : engine.id,
          label: engine.lastError === 'DIGEST_MISMATCH' ? '前往更新页修复' : `启动 ${engine.id}`,
        })
      }
    }
    for (const [capId, cap] of Object.entries(engine.capabilities ?? {})) {
      if (cap && cap.available === false) {
        degradedReasons.push(
          `${engine.id} 能力 ${capId} 不可用：${cap.reason ?? '未满足依赖'}${cap.recovery ? '（建议：' + cap.recovery + '）' : ''}`,
        )
      }
    }
  }

  if (degradedReasons.length > 0) {
    if (!nextSteps.length) {
      nextSteps.push({ text: '前往“服务与健康”检查单项能力与修复建议', action: 'page', actionTarget: '服务与健康', label: '查看服务与健康' })
    }
    nextSteps.push({ text: '排查完成后刷新本机状态', action: 'refresh-status', label: '刷新状态' })
    return {
      state: 'degraded',
      ...STATE_META.degraded,
      summary: '管理服务已连接，但部分引擎能力受限或处于非就绪状态。其余可用能力仍可继续工作。',
      reasons: degradedReasons,
      nextSteps,
      canRenderData: true,
      compat,
      error: normalizedError,
    }
  }

  // 6. Connected
  const activeCount = snapshot.engines.filter(e => e.alive && e.ready).length
  return {
    state: 'connected',
    ...STATE_META.connected,
    summary: `已连接本机管理接口 v${compat.serverApiVersion ?? 1}，当前 ${activeCount} 个引擎运行就绪，共 ${snapshot.routes.length} 条业务路由。`,
    reasons: [],
    nextSteps: [],
    canRenderData: true,
    compat,
    error: normalizedError,
  }
}
