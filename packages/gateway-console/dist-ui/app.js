// UniGateway Management UI (unigateway.management-ui@2.1.0) - standalone self-contained bundle
// Generated deterministically by packages/gateway-console/ui-src/build.mjs
// --- src/constants.js ---
const UI_MANIFEST_META = Object.freeze({
  schemaVersion: 1,
  id: 'unigateway.management-ui',
  name: 'UniGateway Management UI',
  kind: 'management-ui',
  version: '2.1.0',
  entrypoint: 'index.html',
  managementApiCompat: Object.freeze({
    protocol: 'unigateway-management-api',
    minVersion: 1,
    maxVersion: 1,
    supportedVersions: Object.freeze([1]),
    range: '>=1 <2',
    contractRef: 'packages/platform-contracts/src/gatewayManagement.ts',
  }),
  runtimeRequirements: Object.freeze({
    requiresSourceTree: false,
    requiresDevServer: false,
    requiresVsCode: false,
    requiresNetworkCdn: false,
    supportedBrowsers: 'ES2022+',
  }),
})

const OPERATIONAL_STATES = Object.freeze([
  'disconnected',
  'version-incompatible',
  'restricted',
  'engine-not-installed',
  'degraded',
  'connected',
])

const NAV_PAGES = Object.freeze([
  '概览',
  '软件包',
  '服务与健康',
  '路由',
  '权限',
  '日志',
  '更新',
  '远端连接',
])

const ICON_PATHS = Object.freeze({
  概览: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  软件包: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  服务与健康: 'M2 12h5l3-8 4 16 3-8h5',
  路由: 'M3 5h8l4 4m-2 6 3 4h5M3 19h5l8-14h5m-3-3 3 3-3 3m0 8 3 3-3 3',
  权限: 'M12 2 3 6v6c0 4.5 4 8 9 10 5-2 9-5.5 9-10V6zM8 12l3 3 5-6',
  日志: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h4',
  更新: 'M20 4v6h-6M4 20v-6h6M4 10a8 8 0 0 1 15-2M20 14a8 8 0 0 1-15 2',
  远端连接: 'M3 7h5v5H3zM16 7h5v5h-5zM8 9h8M5.5 12v5h13v-5M10 17v4h4v-4',
  knowledge: 'M12 6Q8 2 2 4v15q6-2 10 2 4-4 10-2V4Q16 2 12 6v15',
  research: 'M8 3h8M10 3v7L4 20q0 1 2 1h12q2 0 2-1l-6-10V3M8 14h8',
  automation: 'M13 2 4 14h7l-1 8 10-13h-8z',
})

const DISPLAY_NAMES = Object.freeze({
  unidataengine: 'UniDataEngine',
  uniflowengine: 'UniFlowEngine',
  'unistorage.cell-picker': 'UniStorage 选区面板',
  'unimap.node-editor': 'UniMap 节点编辑器',
})

const ENGINE_STATUS_TEXT = Object.freeze({
  'not-installed': '未安装',
  ready: '运行中',
  degraded: '部分能力不可用',
  stopped: '已停止',
  failed: '启动失败',
  restarting: '重启中',
  starting: '启动中',
  stopping: '停止中',
})

const PERMISSION_NAMES = Object.freeze({
  read: '读取',
  write: '写入',
  network: '联网',
  execute: '执行',
  'local-admin': '本机管理',
})

const CAPABILITY_LABELS = Object.freeze({
  library: '数据库',
  lean: 'Lean 类型核',
  executor: '执行器',
})

const SCENARIOS = Object.freeze({
  knowledge: ['知识管理', '整理资料，编辑文档，检索本地知识库。'],
  research: ['科研计算', '管理知识库，运行计算任务与研究工作流。'],
  automation: ['自动化', '编排工作流，运行已授权的自动化任务。'],
})

const ACTION_LABELS = Object.freeze({
  status: '读取本机管理状态',
  session: '建立浏览器管理会话',
  profile: '生成变更计划预览',
  plan: '生成变更计划预览',
  'plan.pending': '读取待确认变更计划',
  'plan.cancel': '取消待确认变更计划',
  apply: '校验并应用变更计划',
  import: '导入并验签离线发行包',
  refresh: '同步发行源目录',
  start: '启动受管引擎',
  stop: '停止受管引擎',
  restart: '重启受管引擎',
  probe: '探测引擎与远端健康状态',
  grant: '授予业务操作权限',
  revoke: '撤销业务操作权限',
  connect: '接入预配置远端',
  disconnect: '断开远端连接',
  logs: '读取脱敏操作日志',
})

const ERROR_MESSAGES = Object.freeze({
  UNSUPPORTED_API_VERSION: '管理界面与本机守护进程的管理接口版本不兼容。',
  INSTANCE_MISMATCH: '目标实例标识与当前运行的管理守护进程不一致，请刷新连接。',
  UNAUTHORIZED: '管理会话已过期或未授权，请在本机终端重新获取一次性登录链接。',
  FORBIDDEN: '当前会话或凭据无权执行该操作。',
  LOCAL_CLI_ONLY: '该高危管理操作仅限本机 CLI 执行，浏览器界面禁止调用。',
  BUSINESS_RPC_FORBIDDEN: '业务 RPC 与管理通道严格隔离，禁止跨通道调用。',
  SCOPE_VIOLATION: '当前浏览器会话缺少执行该操作所需的管理作用域。',
  PLAN_EXPIRED: '变更计划已过期，请重新生成预览计划后再确认。',
  PLAN_INVALID: '变更计划或确认摘要格式无效，请重新生成计划。',
  PLAN_CONFLICT: '变更计划已被替换、消费或与目标实例不匹配，已阻止重复提交。',
  INVALID_REQUEST: '请求参数格式无效，请检查输入后重试。',
  NOT_FOUND: '未找到目标组件、授权或管理操作。',
  TIMEOUT: '本机管理请求超时，守护进程可能正在处理长任务或无响应。',
  INTERNAL: '本机管理守护进程内部状态异常。',
  NO_CHANGES: '所选组件版本已安装，无需变更。',
  NOT_INSTALLED: '请先安装目标组件后再执行操作。',
  PINNED: '当前组件版本已固定，请先解除固定或使用修复/显式版本。',
  NO_PREVIOUS: '没有可回退的上一版本槽位。',
  CONFLICT: '提供者、版本或依赖存在冲突，请检查组件与运行状态。',
  BUSY: '本机管理守护进程正在执行另一项操作，请稍候重试。',
  CONFIRMATION_REQUIRED: '必须明确确认与预览一致的计划 ID 后才能执行变更。',
  EADDRINUSE: '端口被占用，请检查是否已有其他实例占用监听端口。',
  SOURCE_FAILED: '无法访问配置的发行源，请重试或导入签名离线包。',
  INVALID_SOURCE: '尚未配置有效发行源，可先导入签名离线包。',
  INVALID_RELEASE: '离线发行包格式或清单无效，请导入有效的签名发行包。',
  DIGEST_MISMATCH: '受管文件校验摘要不匹配，请在“更新”页执行修复或重新安装。',
  CAPABILITY_FAILED: '候选能力检查未通过，已请求恢复原版本。',
  UNREACHABLE: '远端地址不可达，请检查网络与远端服务状态。',
  BAD_SIGNATURE: '发行包签名校验失败，已拒绝加载。',
  UNKNOWN_PUBLISHER: '发行包发布者不在本机受信公钥列表中。',
  NETWORK_ERROR: '无法连接到本机 UniGateway 管理服务。',
  HTTP_ERROR: '本机管理服务返回异常状态。',
})

const STATE_META = Object.freeze({
  disconnected: Object.freeze({
    badge: '未连接',
    tone: 'error',
    title: '未连接到本机 UniGateway 管理服务',
  }),
  'version-incompatible': Object.freeze({
    badge: '版本不兼容',
    tone: 'error',
    title: 'UI 与守护进程的管理接口版本不兼容',
  }),
  restricted: Object.freeze({
    badge: '权限受限',
    tone: 'warn',
    title: '当前操作或会话权限受限',
  }),
  'engine-not-installed': Object.freeze({
    badge: '引擎未安装',
    tone: 'info',
    title: '尚未安装本机引擎，请先选择用途并完成引导安装',
  }),
  degraded: Object.freeze({
    badge: '能力降级',
    tone: 'warn',
    title: '已连接，但部分引擎或能力处于降级/不可用状态',
  }),
  connected: Object.freeze({
    badge: '已连接',
    tone: 'ok',
    title: '已连接到本机 UniGateway 管理服务',
  }),
})

// --- src/stateModel.js ---
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, s => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[s])
}

function formatBytes(value) {
  const num = Number(value ?? 0)
  if (!Number.isFinite(num) || num <= 0) return '0 KB'
  return num >= 1048576 ? (num / 1048576).toFixed(1) + ' MB' : Math.ceil(num / 1024) + ' KB'
}

function checkApiCompatibility(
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

function classifyError(error) {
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

function normalizeSnapshot(raw) {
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

function deriveOperationalState({ snapshot = null, lastError = null, hasToken = true } = {}) {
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

// --- src/apiClient.js ---
class UiApiError extends Error {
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

function createApiClient({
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

// --- src/views.js ---
const icon = name =>
  `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${ICON_PATHS[name] || ICON_PATHS.软件包}"/></svg>`

const actionButton = (action, label, target = '', style = '', disabled = false) =>
  `<button type="button" class="${escapeHtml(style)}" data-action="${escapeHtml(action)}" data-id="${escapeHtml(target)}"${disabled ? ' disabled aria-disabled="true"' : ''}>${label}</button>`

const badge = (status, text) =>
  `<span class="badge ${escapeHtml(status)}">${escapeHtml(text ?? ENGINE_STATUS_TEXT[status] ?? status)}</span>`

const permissionsText = values =>
  Array.isArray(values) && values.length
    ? values.map(p => escapeHtml(PERMISSION_NAMES[p] ?? p)).join('、')
    : '无'

const codeTag = value => `<code>${escapeHtml(value)}</code>`
const displayName = id => escapeHtml(DISPLAY_NAMES[id] ?? id)
const emptyState = text => `<p class="empty">${escapeHtml(text)}</p>`
const capBadge = (kind, text) => `<span class="badge cap-badge cap-${escapeHtml(kind)}">${escapeHtml(text)}</span>`
const panel = (title, body, action = '') =>
  `<article><div class="heading"><h2>${escapeHtml(title)}</h2>${action}</div>${body}</article>`

function renderTable(headers, rows, fallback = '当前没有记录') {
  if (!rows.length) return emptyState(fallback)
  return `<div class="scroll"><table><thead><tr>${headers.map(h => `<th scope="col">${escapeHtml(h)}</th>`).join('')}</tr></thead>` +
    `<tbody>${rows.map(row => `<tr>${row.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
}

const bundleTools = () =>
  `<div class="tools">${capBadge('cli-only', '导入仅限本机 CLI')}` +
  `<button type="button" data-action="import" data-id="" data-surface="local-cli-only" title="仅限本机 CLI：unigateway import &lt;bundle&gt;">导入离线包</button>` +
  `${actionButton('refresh', '同步发行源')}</div>` +
  `<input id="bundle" aria-label="选择签名离线包" type="file" hidden>`

function renderNav(activePage) {
  return NAV_PAGES.map(name => {
    const selected = activePage === name
    return `<button type="button" role="tab" aria-selected="${selected ? 'true' : 'false'}"${selected ? ' aria-current="page"' : ''} class="${selected ? 'selected' : ''}" data-action="page" data-id="${escapeHtml(name)}">${icon(name)}<span>${escapeHtml(name)}</span></button>`
  }).join('')
}

function renderStateBanner(derived) {
  const { state, badge: badgeLabel, tone, title, summary, reasons, nextSteps } = derived
  const reasonsHtml = reasons.length
    ? `<ul class="state-reasons">${reasons.map(r => `<li>${escapeHtml(r)}</li>`).join('')}</ul>`
    : ''
  const stepsHtml = nextSteps.length
    ? `<div class="state-steps"><strong>下一步建议：</strong><ol>${nextSteps.map(step => {
        const cmd = step.command ? ` ${codeTag(step.command)}` : ''
        const btn = step.action
          ? ' ' + actionButton(step.action, escapeHtml(step.label ?? '执行'), step.actionTarget ?? '', 'step-btn')
          : ''
        return `<li><span>${escapeHtml(step.text)}${cmd}</span>${btn}</li>`
      }).join('')}</ol></div>`
    : ''

  return `<section id="state-panel" class="state-banner tone-${escapeHtml(tone)}" data-ui-state="${escapeHtml(state)}" aria-label="连接与运行状态">
    <div class="state-head">
      <div class="state-title-wrap">
        <span class="state-pill tone-${escapeHtml(tone)}">${escapeHtml(badgeLabel)}</span>
        <h2>${escapeHtml(title)}</h2>
      </div>
      <span class="api-tag">UI v${escapeHtml(UI_MANIFEST_META.version)} · 接口 v${escapeHtml(UI_MANIFEST_META.managementApiCompat.maxVersion)}</span>
    </div>
    <p class="state-summary">${escapeHtml(summary)}</p>
    ${reasonsHtml}
    ${stepsHtml}
  </section>`
}

function renderPendingPlanBanner(state) {
  const pending = state?.pendingPlan
  if (!pending || !pending.id) return ''
  const changes = Array.isArray(pending.changes) ? pending.changes : []
  const targetsText = changes.map(c => `${c.id} (${c.from ?? '—'} -> ${c.to ?? '移除'})`).join('、') || '无'
  const sourceLabel = pending.createdBy === 'cli' ? 'CLI 发起' : pending.createdBy === 'browser-ui' ? '浏览器发起' : '待确认'
  return `<section id="pending-plan-panel" class="pending-plan-card" data-plan-id="${escapeHtml(pending.id)}" aria-label="待确认变更计划">
    <div class="state-head">
      <div class="state-title-wrap">
        <span class="state-pill tone-info">待确认计划</span>
        <h2>${escapeHtml(pending.mode ?? 'plan')} · ${escapeHtml(sourceLabel)}</h2>
      </div>
      <div class="tools">
        ${actionButton('inspect-pending', '检查并确认计划', pending.id, 'primary')}
        ${actionButton('cancel-pending', '放弃待确认计划', pending.id)}
      </div>
    </div>
    <p class="state-summary">计划 ID：<code id="pending-plan-id">${escapeHtml(pending.id)}</code>${pending.planDigest ? ` · 摘要：<code>${escapeHtml(pending.planDigest.slice(0, 16))}…</code>` : ''}</p>
    <p class="panel-note">受影响变更：${escapeHtml(targetsText)} · 所需权限：${permissionsText(pending.permissions)}</p>
  </section>`
}

function renderOnboarding(state) {
  const cards = Object.entries(state.profiles).map(([name, pkgs], i) => `
    <label class="choice">
      <input type="radio" name="profile" value="${escapeHtml(name)}" ${i === 0 ? 'checked' : ''}>
      ${icon(name)}<strong>${escapeHtml(SCENARIOS[name]?.[0] ?? name)}</strong>
      <small>${escapeHtml(SCENARIOS[name]?.[1] ?? '')}</small>
      <span>${pkgs.map(displayName).join(' · ')}</span>
    </label>`).join('')
  const frontends = new Set(state.catalog.filter(pkg => pkg.kind === 'frontend').map(pkg => pkg.id))
  const optional = [...frontends].map(id =>
    `<label class="extra-check"><input type="checkbox" name="extra" value="${escapeHtml(id)}">${displayName(id)}</label>`).join(' ')
  return `<div class="hero"><p>首次设置</p><h2>选择你需要的工作环境</h2>
    <p>先检查依赖和所需权限，确认后再安装。已有工作区和 VS Code 设置会保留。</p>
    <svg class="diagram" viewBox="0 0 240 130" aria-hidden="true">
      <g stroke="#78b59d" stroke-width="1.4" fill="none"><path d="m14 64 48-28 48 28-48 28zM110 64l48-28 48 28-48 28z"/>
      <path d="M14 64v16l48 28 48-28 48 28 48-28V64M62 92v16m96-16v16M110 38v42"/></g>
      <path d="M110 5 165 36 110 68 55 36Z" fill="#9bd5b8"/><path d="M55 36v13l55 32V68Z" fill="#569179"/>
      <path d="M165 36v13l-55 32V68Z" fill="#77b59b"/>
    </svg></div>
    <article><div class="heading"><h2>选择用途</h2>${bundleTools()}</div>
      <div class="choices">${cards}</div>
      ${optional ? `<div class="extras"><span>可选前端</span> ${optional}</div>` : ''}
      <div class="heading bottom"><small>${state.catalog.length ? '已核验 ' + state.catalog.length + ' 个发行包' : '先导入离线包或同步发行源。'}</small>
        ${actionButton('profile', '查看安装计划', '', 'primary')}</div></article>
    <div class="subtle">已有远端服务？${actionButton('page', '查看远端连接', '远端连接', 'link')}</div>`
}

function renderServices(state) {
  return panel(
    '本机引擎',
    `<p class="panel-note">${capBadge('cli-only', '启停仅限本机 CLI')} <code>unigateway start|stop|restart &lt;id&gt;</code> · 浏览器支持状态查看、安装计划与 <code>probe</code> 健康探测。</p>` +
      renderTable(
        ['名称', '版本', '状态', '操作'],
        state.engines.map(e => [
          `<strong>${displayName(e.id)}</strong>`,
          escapeHtml(e.version ?? '—'),
          badge(e.status),
          e.status === 'not-installed'
            ? actionButton('plan', '安装', 'install ' + e.id)
            : (e.alive
                ? actionButton('stop', '停止', e.id) + actionButton('restart', '重启', e.id)
                : actionButton('start', '启动', e.id)) + actionButton('probe', '探测', e.id),
        ]),
        '部署配置尚未指定可管理的引擎。',
      ),
    capBadge('cli-only', '控制仅限 CLI'),
  )
}

function renderReports(state) {
  return state.engines.filter(e => e.version || e.status !== 'not-installed').map(e => {
    const issues = Object.entries(e.capabilities ?? {}).map(([id, c]) => [
      escapeHtml(CAPABILITY_LABELS[id] ?? id),
      c.available ? badge('ready', '可用') : badge('failed', '不可用'),
      escapeHtml(c.recovery ?? c.reason ?? '—'),
    ])
    const facts = `进程 ${e.alive ? '存活' : '未启动'}　服务 ${e.ready ? '就绪' : '未就绪'}　进行中 ${e.pending ?? 0}　重启 ${e.restarts ?? 0} 次`
    const alert = e.lastError
      ? `<p class="alert">${escapeHtml(e.lastError)}　${escapeHtml(ERROR_MESSAGES[e.lastError] ?? '')}</p>`
      : ''
    return panel(
      DISPLAY_NAMES[e.id] ?? e.id,
      `<div class="facts">${escapeHtml(facts)}</div>${alert}${renderTable(['能力', '结果', '处理建议'], issues, '未报告单项能力。')}`,
      capBadge('readonly', '只读诊断'),
    )
  }).join('')
}

function renderPackages(state) {
  return (
    panel(
      '已安装组件',
      renderTable(
        ['名称', '当前版本', '类型', '操作'],
        state.installed.map(pkg => [
          displayName(pkg.id),
          codeTag(pkg.version),
          escapeHtml(pkg.kind),
          actionButton('plan', '卸载', 'remove ' + pkg.id),
        ]),
      ),
      actionButton('page', '检查更新', '更新'),
    ) +
    panel(
      '发行目录',
      renderTable(
        ['组件', '版本', '发布者', '空间', '操作'],
        state.catalog.map(pkg => [
          displayName(pkg.id),
          codeTag(pkg.version),
          escapeHtml(pkg.publisher),
          formatBytes(pkg.bytes),
          actionButton('plan', '查看计划', 'install ' + pkg.id + '@' + pkg.version),
        ]),
        '导入离线包，或从预配置的发行源同步目录。',
      ),
      bundleTools(),
    )
  )
}

function renderAccess(state) {
  const options = state.routes
    .filter(r => !Array.isArray(r.permissions) || !r.permissions.includes('local-admin'))
    .map(r => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.id)} · ${permissionsText(r.permissions)}</option>`)
    .join('')
  return (
    panel(
      '按操作授权',
      (options
        ? `<form id="grant">
            <label>用户 ID<input name="userId" required></label>
            <label>工作区 ID<input name="workspaceId" placeholder="可选"></label>
            <label>任务 ID<input name="taskId" placeholder="需指定工作区"></label>
            <label>业务操作<select name="operationId">${options}</select></label>
            <button type="submit" class="primary">授予权限</button>
          </form><small>留空工作区将覆盖该用户的所有工作区。实时守护进程中授权签发与撤销仅限本机 CLI（<code>unigateway grant / revoke</code>）。</small>`
        : emptyState('请先运行一个已声明业务操作的服务。')),
      capBadge('cli-only', '签发/撤销仅限本机 CLI'),
    ) +
    panel(
      '当前授权',
      renderTable(
        ['用户', '工作区 / 任务', '操作', '权限', ''],
        state.grants.map(g => [
          escapeHtml(g.userId),
          escapeHtml((g.workspaceId ?? '全部') + ' / ' + (g.taskId ?? '全部')),
          codeTag(g.operationId),
          permissionsText(g.permissions),
          actionButton('revoke', '撤销', g.id),
        ]),
      ),
      capBadge('readonly', '只读视图'),
    )
  )
}

function renderLogs(state, limit) {
  const rows = state.history.slice(0, limit).map(row => [
    escapeHtml(new Date(row.at).toLocaleString()),
    displayName(row.id ?? 'UniGateway'),
    codeTag(row.event),
    codeTag(row.code ?? '—'),
  ])
  return panel(
    '操作日志',
    renderTable(['本地时间', '组件', '事件', '结果'], rows),
    limit ? actionButton('page', '全部日志', '日志') : actionButton('export', '导出日志'),
  )
}

function renderWorkspaceContent(page, state, derived) {
  const banner = renderStateBanner(derived)
  if (!derived.canRenderData) {
    return banner +
      `<article class="blocked-card"><h2>当前页面数据暂不可用（${escapeHtml(derived.badge)}）</h2>` +
      `<p>为避免误导，UI 不会在未连接、版本不兼容或未认证状态下显示空表格或虚假零值。</p>` +
      `<div class="tools">${actionButton('retry', '重试连接', '', 'primary')}</div></article>`
  }

  const active = state.engines.filter(e => e.alive).length
  const views = {
    概览: () =>
      !state.installed.length && derived.state === 'engine-not-installed'
        ? renderOnboarding(state)
        : `<div class="metrics">${[
            ['运行中的引擎', active],
            ['业务路由', state.routes.length],
            ['已安装组件', state.installed.length],
          ].map(([name, count]) => `<article><small>${escapeHtml(name)}</small><b>${escapeHtml(count)}</b></article>`).join('')}</div>` +
          renderServices(state) +
          renderLogs(state, 4),
    软件包: () => renderPackages(state),
    服务与健康: () => renderServices(state) + renderReports(state),
    路由: () =>
      panel(
        '当前路由',
        renderTable(
          ['方法', '版本', '提供者', '入口', '权限'],
          state.routes.map(r => [
            codeTag((r.ns ?? '') + '.' + (r.method ?? '')),
            codeTag(r.contractVersion ?? '—'),
            codeTag(r.provider ?? '—'),
            escapeHtml((r.entries ?? []).join(' · ')),
            permissionsText(r.permissions),
          ]),
        ),
        capBadge('readonly', '只读视图'),
      ),
    权限: () => renderAccess(state),
    日志: () => renderLogs(state),
    更新: () =>
      panel(
        '更新与恢复',
        renderTable(
          ['组件', '版本', '上一版', '操作'],
          state.installed.map(p => [
            displayName(p.id),
            codeTag(p.version),
            codeTag(p.previous ?? '—'),
            actionButton('plan', '升级', 'update ' + p.id) +
              actionButton('plan', '修复', 'repair ' + p.id) +
              (p.previous ? actionButton('plan', '回退', 'rollback ' + p.id) : ''),
          ]),
        ),
        bundleTools(),
      ),
    远端连接: () =>
      panel(
        '预配置的远端',
        `<p class="panel-note">${capBadge('cli-only', '接入/断开仅限本机 CLI')} <code>unigateway connect|disconnect &lt;id&gt;</code> · 浏览器支持状态查看与 <code>probe</code> 探测。</p>` +
          renderTable(
            ['名称', '网络', '路由', '操作'],
            state.remote.map(r => [
              displayName(r.id),
              r.connected ? '可达' : '未连通',
              r.attached ? '已接入' : '未接入',
              actionButton(r.attached ? 'disconnect' : 'connect', r.attached ? '断开' : '连接', r.id) +
                actionButton('probe', '探测', r.id),
            ]),
            '当前没有预配置的远端。请由本机管理员提供地址和授权范围。',
          ),
        capBadge('readonly', '只读与探测'),
      ),
  }

  const renderer = views[page] ?? views.概览
  return banner + renderPendingPlanBanner(state) + renderer()
}

// --- src/main.js ---
const $ = query => document.querySelector(query)
const content = $('#content')
const dialog = $('dialog')
const notice = $('#notice')
const busyBar = $('#busy-bar')
const busyText = $('#busy-text')
const navEl = $('nav')
const connectionEl = $('.connection')
const refreshBtn = $('#refresh')

const api = createApiClient()
let page = '概览'
let snapshot = null
let lastError = null
let lastFailedTask = null
let busyDepth = 0
let busyTimer = null
let busyStartedAt = 0
let lastFocusedBeforeDialog = null

function updateConnectionIndicator(derived) {
  if (!connectionEl) return
  connectionEl.dataset.state = derived.state
  connectionEl.innerHTML = `<span class="dot tone-${escapeHtml(derived.tone)}"></span>${escapeHtml(derived.badge)} · 仅限本地`
}

function render() {
  $('#page-title').textContent = page
  navEl.innerHTML = renderNav(page)
  const derived = deriveOperationalState({
    snapshot,
    lastError,
    hasToken: Boolean(api.getToken()),
  })
  updateConnectionIndicator(derived)
  content.innerHTML = renderWorkspaceContent(page, snapshot, derived)
  if (snapshot?.catalogError && !lastError) {
    setNotice('离线发行包不可用 · ' + snapshot.catalogError + '。请导入有效的发行包或同步发行源。', false)
  }
}

function setNotice(message, allowRetry = false) {
  if (!message) {
    notice.innerHTML = ''
    return
  }
  const retryHtml =
    allowRetry && lastFailedTask
      ? ' <button type="button" class="retry-inline" data-action="retry">重试</button>'
      : ''
  notice.innerHTML = `<span>${escapeHtml(message)}</span>${retryHtml}`
}

function startBusy(label, triggerEl) {
  busyDepth += 1
  if (triggerEl && triggerEl.tagName === 'BUTTON') {
    triggerEl.setAttribute('aria-busy', 'true')
    triggerEl.disabled = true
  }
  if (busyDepth === 1) {
    busyStartedAt = Date.now()
    busyBar.hidden = false
    busyBar.dataset.busy = 'true'
    const updateElapsed = () => {
      const elapsedSec = ((Date.now() - busyStartedAt) / 1000).toFixed(1)
      busyText.textContent = `${label}…（已耗时 ${elapsedSec}s）`
    }
    updateElapsed()
    busyTimer = setInterval(updateElapsed, 200)
  } else {
    busyText.textContent = `${label}…`
  }
}

function stopBusy(triggerEl) {
  busyDepth = Math.max(0, busyDepth - 1)
  if (triggerEl && triggerEl.tagName === 'BUTTON') {
    triggerEl.removeAttribute('aria-busy')
    triggerEl.disabled = false
  }
  if (busyDepth === 0) {
    if (busyTimer) {
      clearInterval(busyTimer)
      busyTimer = null
    }
    busyBar.hidden = true
    busyBar.dataset.busy = 'false'
    busyText.textContent = ''
  }
}

async function refresh() {
  const data = await api.request('status')
  snapshot = normalizeSnapshot(data)
  lastError = null
  render()
}

async function run(work, label = '正在处理管理请求', triggerEl = null) {
  if (busyDepth > 0 && triggerEl) return
  setNotice('')
  startBusy(label, triggerEl)
  const retryRunner = () => run(work, label, null)
  try {
    await work()
    lastFailedTask = null
  } catch (error) {
    if (dialog.open) dialog.close()
    if (error?.code === 'PLAN_CONFLICT' || error?.code === 'PLAN_EXPIRED') {
      try {
        const latest = await api.request('status')
        snapshot = normalizeSnapshot(latest)
        lastError = null
        lastFailedTask = null
        render()
        setNotice(`${error?.message ?? '变更计划冲突'} 已自动刷新最新状态。`, false)
        return
      } catch (refreshError) {
        lastError = refreshError
        lastFailedTask = retryRunner
        render()
        setNotice(refreshError?.message ?? '操作未完成，请重试。', true)
        return
      }
    }
    lastError = error
    lastFailedTask = retryRunner
    render()
    setNotice(error?.message ?? '操作未完成，请重试。', true)
  } finally {
    stopBusy(triggerEl)
  }
}

function openDialog(triggerEl) {
  lastFocusedBeforeDialog = triggerEl ?? document.activeElement
  dialog.showModal()
  const focusTarget = $('#accept') ?? $('#cancel')
  focusTarget?.focus()
}

dialog.addEventListener('close', () => {
  if (lastFocusedBeforeDialog && typeof lastFocusedBeforeDialog.focus === 'function') {
    lastFocusedBeforeDialog.focus()
  }
  lastFocusedBeforeDialog = null
})

function showPlanDialog(plan, triggerEl) {
  const remove = plan.mode === 'remove'
  const starts =
    !remove &&
    Array.isArray(plan.changes) &&
    snapshot &&
    plan.changes.some(p => snapshot.engines.some(engine => engine.id === p.id))
  const permsText = values =>
    Array.isArray(values) && values.length
      ? values.map(p => PERMISSION_NAMES[p] ?? p).join('、')
      : '无'

  $('#dialog-title').textContent = remove ? '确认卸载' : '检查安装计划'
  $('#details').innerHTML =
    `<p>计划 ID　<code id="dialog-plan-id">${escapeHtml(plan.id)}</code></p>` +
    (plan.planDigest
      ? `<p>计划摘要　<code id="dialog-plan-digest">${escapeHtml(plan.planDigest)}</code></p>`
      : '') +
    (plan.createdBy
      ? `<p>发起端　<code>${escapeHtml(plan.createdBy === 'cli' ? 'CLI' : '浏览器 UI')}</code></p>`
      : '') +
    renderTable(
      ['组件', '当前版本', '目标版本', '依赖', '权限'],
      (plan.changes ?? []).map(row => [
        `<code>${escapeHtml(row.id)}</code>`,
        `<code>${escapeHtml(row.from ?? '—')}</code>`,
        `<code>${escapeHtml(row.to ?? '移除')}</code>`,
        `<code>${escapeHtml(
          Object.entries(row.dependencies ?? {})
            .map(([id, range]) => id + ' ' + range)
            .join('、') || '无',
        )}</code>`,
        escapeHtml(permsText(row.permissions)),
      ]),
    ) +
    `<p>所需空间　${escapeHtml(formatBytes(plan.bytes))}</p>` +
    `<p>受影响组件　${escapeHtml((plan.affected ?? []).join('、'))}</p>` +
    `<small>${remove ? '只移除受管文件，保留工作区和用户数据。' : '安装不会自动授予调用权限。'}</small>`

  const acceptBtn = $('#accept')
  acceptBtn.disabled = false
  acceptBtn.textContent = remove ? '确认卸载' : starts ? '确认安装并启动' : '确认安装'
  let submitting = false
  acceptBtn.onclick = () => {
    if (submitting || busyDepth > 0) return
    submitting = true
    acceptBtn.disabled = true
    run(async () => {
      dialog.close()
      await api.request('apply', [plan.id])
      await refresh()
    }, ACTION_LABELS.apply).finally(() => {
      submitting = false
      acceptBtn.disabled = false
    })
  }
  openDialog(triggerEl)
}

async function preview(args, triggerEl) {
  const plan = await api.request('plan', args)
  if (snapshot) snapshot = { ...snapshot, pendingPlan: plan }
  showPlanDialog(plan, triggerEl)
}

async function dispatch(action, id, triggerEl) {
  switch (action) {
    case 'page':
      page = id
      render()
      return
    case 'clear-error':
      lastError = null
      lastFailedTask = null
      setNotice('')
      render()
      return
    case 'retry':
      if (lastFailedTask) return lastFailedTask()
      return refresh()
    case 'refresh-status':
      return refresh()
    case 'profile': {
      const name = $('input[name="profile"]:checked')?.value
      const extra = [...document.querySelectorAll('input[name="extra"]:checked')].map(item => item.value)
      const list = [...new Set([...(snapshot?.profiles?.[name] ?? []), ...extra])]
      return preview(['install', ...list], triggerEl)
    }
    case 'plan':
      return preview(id.split(' '), triggerEl)
    case 'inspect-pending': {
      const pendingRes = await api.request('plan.pending')
      const pendingPlan = pendingRes?.pendingPlan ?? snapshot?.pendingPlan
      if (!pendingPlan) {
        await refresh()
        setNotice('当前没有待确认的变更计划（可能已被其他端确认或取消）。', false)
        return
      }
      if (snapshot) snapshot = { ...snapshot, pendingPlan }
      return showPlanDialog(pendingPlan, triggerEl)
    }
    case 'cancel-pending':
      await api.request('plan.cancel', id ? [id] : [])
      return refresh()
    case 'import':
      return $('#bundle')?.click()
    case 'export': {
      const file = new Blob([JSON.stringify(await api.request('logs'), null, 2)], {
        type: 'application/json',
      })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(file)
      link.download = 'unigateway-events.json'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
      return
    }
    default: {
      const data = await api.request(action, id ? [id] : [])
      if (action === 'refresh' || action === 'apply') {
        snapshot = normalizeSnapshot(data)
        lastError = null
        render()
      } else {
        await refresh()
      }
    }
  }
}

document.addEventListener('click', event => {
  const target = event.target.closest('[data-action]')
  if (!target) return
  const action = target.dataset.action
  if (action === 'page' || action === 'clear-error' || action === 'import') {
    dispatch(action, target.dataset.id, target)
    return
  }
  if (action === 'retry') {
    if (lastFailedTask) lastFailedTask()
    else run(refresh, ACTION_LABELS.status, target)
    return
  }
  const label = ACTION_LABELS[action] ?? '执行操作'
  run(() => dispatch(action, target.dataset.id, target), label, target)
})

navEl.addEventListener('keydown', event => {
  const tabs = [...navEl.querySelectorAll('button[role="tab"]')]
  if (!tabs.length) return
  const currentIdx = tabs.indexOf(document.activeElement)
  if (currentIdx < 0) return

  let nextIdx = -1
  if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIdx = (currentIdx + 1) % tabs.length
  else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft')
    nextIdx = (currentIdx - 1 + tabs.length) % tabs.length
  else if (event.key === 'Home') nextIdx = 0
  else if (event.key === 'End') nextIdx = tabs.length - 1

  if (nextIdx >= 0) {
    event.preventDefault()
    const targetName = tabs[nextIdx].dataset.id
    if (NAV_PAGES.includes(targetName)) {
      page = targetName
      render()
      const updatedTabs = [...navEl.querySelectorAll('button[role="tab"]')]
      updatedTabs[nextIdx]?.focus()
    }
  }
})

document.addEventListener('change', event => {
  if (event.target.id === 'bundle' && event.target.files?.length) {
    const file = event.target.files[0]
    run(async () => {
      const data = await api.request('import', [], file)
      snapshot = normalizeSnapshot(data)
      lastError = null
      render()
    }, ACTION_LABELS.import)
  }
})

document.addEventListener('submit', event => {
  event.preventDefault()
  const form = event.target
  const grant = Object.fromEntries([...new FormData(form)].filter(([, value]) => value))
  const route = snapshot?.routes.find(r => r.id === grant.operationId)
  grant.permissions = route?.permissions ?? []
  run(async () => {
    await api.request('grant', [grant])
    await refresh()
  }, ACTION_LABELS.grant)
})

refreshBtn.onclick = () => run(refresh, ACTION_LABELS.status, refreshBtn)
$('#cancel').onclick = () => dialog.close()

async function initFromHashOrRefresh() {
  if (location.hash && location.hash.length > 1) {
    const nonce = location.hash.slice(1)
    history.replaceState(null, '', location.pathname + location.search)
    await api.exchangeNonce(nonce)
  }
  await refresh()
}

window.addEventListener('hashchange', () => {
  if (location.hash && location.hash.length > 1) {
    run(initFromHashOrRefresh, ACTION_LABELS.session)
  }
})

run(initFromHashOrRefresh, ACTION_LABELS.status)
