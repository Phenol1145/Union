// UniGateway GUI Onboarding (unigateway.onboarding-launcher@2.1.0) - standalone self-contained bundle
// Generated deterministically by packages/gateway-console/ui-onboarding/build.mjs
// --- src/constants.js ---
const ONBOARDING_UI_MANIFEST_META = Object.freeze({
  schemaVersion: 1,
  id: 'unigateway.onboarding-launcher',
  name: 'UniGateway GUI First-Launch Onboarding',
  kind: 'onboarding-launcher',
  version: '2.1.0',
  entrypoint: 'index.html',
  requiresManagementUi: false,
  contractRef: 'packages/platform-contracts/src/onboarding.ts',
  runtimeRequirements: Object.freeze({
    requiresSourceTree: false,
    requiresDevServer: false,
    requiresVsCode: false,
    requiresNetworkCdn: false,
    requiresManagementUi: false,
    supportedBrowsers: 'ES2022+',
  }),
})

const STEP_LABELS = Object.freeze({
  'verify-source': '[1/5] 校验安装源与签名摘要 (verify-source)',
  'prepare-dirs': '[2/5] 准备受管状态目录与权限 (prepare-dirs)',
  'install-packages': '[3/5] 安装与验证组件包 (install-packages)',
  'configure-services': '[4/5] 配置并启动本地/远端服务 (configure-services)',
  'probe-health': '[5/5] 探测服务 /health 与能力状态 (probe-health)',
})

const COMBINATION_CARDS = Object.freeze([
  {
    id: 'cli-only',
    title: '仅 CLI 与受管引擎 (cli-only)',
    badge: '[0 MB 界面下载]',
    summary: '只安装无头 UniGateway 核心与所选引擎，不安装管理 UI 或工作台。',
  },
  {
    id: 'cli-plus-ui',
    title: 'CLI + 可选管理 UI (cli-plus-ui)',
    badge: '[推荐管理台]',
    summary: '安装 UniGateway 核心、引擎与可选管理台，首开后即可图形化查看健康与日志。',
  },
  {
    id: 'cli-plus-workbench',
    title: 'CLI + Union 独立工作台 (cli-plus-workbench)',
    badge: '[直达工作区]',
    summary: '安装 UniGateway 核心与 18 模块 Union 独立工作台（无需 VS Code 或管理 UI）。',
  },
  {
    id: 'cli-plus-ui-workbench',
    title: 'CLI + 管理 UI + 独立工作台 (cli-plus-ui-workbench)',
    badge: '[完整图形体验]',
    summary: '同时安装管理 UI 与 Union 独立工作台，首开后可自由切换两个真实入口。',
  },
  {
    id: 'skip-for-now',
    title: '暂不安装并跳过 (skip-for-now)',
    badge: '[可跳过 · 零写入]',
    summary: '跳过首次安装并退出，不修改本机配置或目录。',
  },
])

const PURPOSE_CARDS = Object.freeze([
  {
    id: 'research',
    title: '科研计算（双引擎）',
    summary: '同时启用 UniDataEngine 与 UniFlowEngine，兼顾知识图谱表格与受控代码格工作流。',
    engines: ['unidataengine', 'uniflowengine'],
  },
  {
    id: 'knowledge',
    title: '数据与知识管理（单引擎）',
    summary: '仅启用 UniDataEngine，用于资料整理、文档快照、表格与知识检索。',
    engines: ['unidataengine'],
  },
  {
    id: 'automation',
    title: '自动化工作流（单引擎）',
    summary: '仅启用 UniFlowEngine，在隔离执行器中运行受控任务与工作流。',
    engines: ['uniflowengine'],
  },
  {
    id: 'attach-existing',
    title: '接入已有本地服务 (attach-existing)',
    summary: '复用当前运行中的 UniGateway 实例与已有工作区，不覆盖既有 0600 凭据。',
    engines: [],
  },
  {
    id: 'remote-attach',
    title: '连接远端 UniGateway 服务 (remote-attach)',
    summary: '探测并接入远端受控服务端点（非回环强制 TLS），无需强制安装本地引擎。',
    engines: [],
  },
])

const COMPONENT_LABELS = Object.freeze({
  unigateway: 'UniGateway 核心网关与 CLI',
  unidataengine: 'UniDataEngine 数据与知识引擎',
  uniflowengine: 'UniFlowEngine 工作流与计算引擎',
  'unigateway.management-ui': 'UniGateway 管理界面（可选 Web UI）',
  'union.workbench': 'Union 独立工作台（18 模块）',
  'unistorage.cell-picker': 'UniStorage 选区面板（可选视图）',
  'unimap.node-editor': 'UniMap 节点编辑器（可选视图）',
})

const ACTION_LABELS = Object.freeze({
  install: '安装',
  reuse: '复用已有',
  upgrade: '升级',
  skip: '跳过',
  'attach-remote': '接入远端',
  recover: '检查点恢复',
})

const PERMISSION_LABELS = Object.freeze({
  read: '读取',
  write: '写入',
  network: '联网',
  execute: '执行',
  'local-admin': '本机管理',
})

// --- src/apiClient.js ---
class OnboardingApiError extends Error {
  constructor({ code, message, details = {}, httpStatus = 400 }) {
    super(message || code)
    this.name = 'OnboardingApiError'
    this.code = code || 'INVALID_ONBOARDING_INPUT'
    this.details = details
    this.httpStatus = httpStatus
  }
}

function createOnboardingApiClient({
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

// --- src/views.js ---
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatBytes(bytes) {
  const num = Number(bytes ?? 0)
  if (!Number.isFinite(num) || num <= 0) return '0 B'
  if (num >= 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`
  if (num >= 1024) return `${(num / 1024).toFixed(1)} KB`
  return `${num} B`
}

const PROGRESS_STAGES = Object.freeze([
  { id: 'entry', label: '1. 环境检测' },
  { id: 'purpose', label: '2. 用途与源' },
  { id: 'components', label: '3. 组合与组件' },
  { id: 'path', label: '4. 路径与权限' },
  { id: 'review', label: '5. 计划确认' },
  { id: 'complete', label: '6. 完成交接' },
])

function renderStepper(screenState) {
  let activeIdx = 0
  if (screenState === 'entry' || screenState === 'detecting' || screenState === 'recovery-prompt') activeIdx = 0
  else if (screenState === 'purpose-selection') activeIdx = 1
  else if (screenState === 'component-selection') activeIdx = 2
  else if (screenState === 'target-and-path') activeIdx = 3
  else if (screenState === 'plan-review' || screenState === 'confirming' || screenState === 'applying' || screenState === 'verifying-first-result') activeIdx = 4
  else if (screenState === 'completed' || screenState === 'cancelled') activeIdx = 5

  return `<ol class="stepper" aria-label="引导步骤">${PROGRESS_STAGES.map((st, idx) => {
    const cls = idx < activeIdx ? 'done' : idx === activeIdx ? 'current' : 'todo'
    return `<li class="step-pill ${cls}">${escapeHtml(st.label)}</li>`
  }).join('')}</ol>`
}

function renderPermissions(perms) {
  if (!Array.isArray(perms) || perms.length === 0) return '无新增业务权限'
  return perms.map(p => escapeHtml(PERMISSION_LABELS[p] ?? p)).join('、')
}

function renderErrorBanner(errorInfo) {
  if (!errorInfo) return ''
  const steps = Array.isArray(errorInfo.recoverySteps) ? errorInfo.recoverySteps : []
  const cliCmd = errorInfo.cliFallback || './unigateway quickstart --cli'
  return `<section class="alert-card tone-error" role="alert" aria-live="assertive" data-testid="onboarding-error-banner">
    <div class="alert-head">
      <span class="cue-tag tag-err">[错误:${escapeHtml(errorInfo.code)}]</span>
      <strong>${escapeHtml(errorInfo.title || errorInfo.code)}</strong>
    </div>
    <p>${escapeHtml(errorInfo.message)}</p>
    ${steps.length ? `<ul class="recovery-list">${steps.map(s => `<li>${escapeHtml(s)}</li>`).join('')}</ul>` : ''}
    <div class="cli-fallback-box">
      <span>CLI 回退命令：</span>
      <code data-testid="error-cli-fallback">${escapeHtml(cliCmd)}</code>
    </div>
  </section>`
}

function renderEntryAndDetection(model) {
  const det = model.detection
  const snap = det?.snapshot
  const installedCount = snap?.installedComponentIds?.length ?? 0
  const uiStatus = det?.uiAvailable ? '[已就绪]' : '[未安装 · 可跳过]'
  const wbStatus = det?.workbenchAvailable ? '[已构建 · 可直达]' : '[未附带 · 可跳过]'

  return `<section class="card hero-card" data-testid="screen-entry">
    <div class="hero-tag">UNIGATEWAY ${escapeHtml(ONBOARDING_UI_MANIFEST_META.version)} · [已内置] · 无需预装管理 UI</div>
    <h1>UniGateway 首次设置与入口交接</h1>
    <p class="lead">直接复用终端设置计划（共享 SHA-256 <code>planDigest</code>），在确认安装前零写入、零下载，不修改 VS Code 或个人资料库。</p>
    <div class="fact-grid">
      <div class="fact-item"><small>平台与运行时</small><strong>${snap ? `${escapeHtml(snap.platformId)} · Node ${escapeHtml(snap.nodeMajor)}` : '检测中…'}</strong><span class="cue-tag">${snap?.runtimeVerified ? '[OK]' : '[WARN]'}</span></div>
      <div class="fact-item"><small>可用磁盘空间</small><strong>${snap ? escapeHtml(formatBytes(snap.availableDiskBytes)) : '—'}</strong><span class="cue-tag">[安全可写]</span></div>
      <div class="fact-item"><small>已有状态与工作区</small><strong>${snap?.existingGatewayRunning ? `运行中 (${escapeHtml(snap.existingInstanceId ?? 'local')})` : installedCount ? `已装 ${installedCount} 项` : '空白首装'} · 工作区 ${escapeHtml(snap?.existingWorkspaceCount ?? 0)} 个</strong><span class="cue-tag">${snap?.interruptedCheckpointPresent ? '[发现中断检查点]' : '[保留工作区]'}</span></div>
      <div class="fact-item"><small>可选界面可用性</small><strong>管理 UI ${escapeHtml(uiStatus)} / 工作台 ${escapeHtml(wbStatus)}</strong><span class="cue-tag">[可跳过]</span></div>
    </div>
    ${det?.onboardingCompleted ? `<div class="info-banner" data-testid="reentry-banner">
      <strong>[已检测到完成状态]</strong> 当前状态目录已完成首次引导。您可以直接打开已安装的日常入口，或继续增量添加组件。
      <div class="btn-row">
        ${det.installedComponents?.includes('unigateway.management-ui') ? '<button type="button" class="primary" data-action="handoff-ui" data-testid="reentry-open-ui-btn">打开管理台</button>' : ''}
        ${det.installedComponents?.includes('union.workbench') ? '<button type="button" class="primary" data-action="handoff-workbench" data-testid="reentry-open-wb-btn">打开 Union 工作台</button>' : ''}
      </div>
    </div>` : ''}
    <div class="footer-actions">
      <button type="button" class="ghost" data-action="cancel" data-testid="cancel-btn">安全退出（零写入）</button>
      <div class="btn-row">
        <button type="button" data-action="refresh-detect" data-testid="redetect-btn">重新只读检测</button>
        <button type="button" class="primary" data-action="begin-setup" data-testid="begin-setup-btn">${det?.onboardingCompleted ? '增装或接入其他组件' : '开始首次设置'}</button>
      </div>
    </div>
  </section>`
}

function renderRecoveryPrompt(model) {
  const cp = model.resumeInfo?.checkpoint ?? model.detection?.checkpoint
  const remaining = model.resumeInfo?.remainingApplySteps ?? []
  return `<section class="card" role="alertdialog" aria-labelledby="s03-title" data-testid="screen-recovery">
    <div class="cue-tag tag-warn">[S03 · 不会删除工作区]</div>
    <h1 id="s03-title">检测到未完成的安装检查点</h1>
    <p class="lead">上次安装已保留 0600 恢复检查点，可跳过已通过校验的步骤从断点续装，或改用新的隔离目录。</p>
    <div class="detail-box">
      <div><strong>计划 ID：</strong><code data-testid="resume-plan-id">${escapeHtml(cp?.planId ?? '未知')}</code></div>
      <div><strong>已完成步骤：</strong><code>${escapeHtml((cp?.completedSteps ?? []).join(', ') || '无')}</code></div>
      <div><strong>待执行步骤：</strong><code>${escapeHtml(remaining.join(', ') || 'verifying-first-result')}</code></div>
      <div><strong>上次错误：</strong><code>${escapeHtml(cp?.lastErrorCode ?? 'INSTALL_INTERRUPTED')}</code></div>
    </div>
    <div class="footer-actions">
      <button type="button" class="ghost" data-action="cancel" data-testid="cancel-btn">安全退出（保留检查点）</button>
      <div class="btn-row">
        <button type="button" data-action="choose-fresh-isolated" data-testid="recovery-isolated-btn">改用新隔离目录</button>
        <button type="button" class="primary" data-action="choose-resume" data-testid="recovery-resume-btn">从检查点续装</button>
      </div>
    </div>
  </section>`
}

function renderPurposeSelection(model) {
  const det = model.detection
  const snap = det?.snapshot
  const existingRunning = Boolean(snap?.existingGatewayRunning || (snap?.installedComponentIds?.length ?? 0) > 0)
  const bundleLabel = model.stagedBundle
    ? `已导入离线包：${escapeHtml(model.stagedBundle.filename)}（${model.stagedBundle.packageIds.length} 个组件已验签）`
    : det?.bundlePath
      ? `已配置离线包：${escapeHtml(det.bundlePath)}`
      : snap?.networkAvailable
        ? '已配置受控发行源（可联网拉取）'
        : '尚未导入离线包（若需安装引擎请先导入签名离线包）'

  const cardsHtml = PURPOSE_CARDS.map(card => {
    const selected = model.selectedPurpose === card.id
    const disabledAttach = card.id === 'attach-existing' && !existingRunning
    const extraHint =
      card.id === 'attach-existing'
        ? existingRunning
          ? `检测到实例 ${snap?.existingInstanceId ?? 'local'}`
          : '当前目录暂无运行实例'
        : card.engines.length
          ? card.engines.map(id => COMPONENT_LABELS[id] ?? id).join(' + ')
          : '不强制安装本地引擎'

    return `<label class="choice-card ${selected ? 'selected' : ''} ${disabledAttach ? 'muted' : ''}" data-testid="purpose-card-${escapeHtml(card.id)}">
      <input type="radio" name="purpose" value="${escapeHtml(card.id)}" ${selected ? 'checked' : ''} ${disabledAttach ? 'disabled' : ''}>
      <div class="choice-body">
        <strong>${escapeHtml(card.title)}</strong>
        <p>${escapeHtml(card.summary)}</p>
        <span class="choice-meta">${escapeHtml(extraHint)}</span>
      </div>
    </label>`
  }).join('')

  return `<section class="card" data-testid="screen-purpose">
    <div class="card-head">
      <div>
        <div class="cue-tag">[S04 · 用途与安装源]</div>
        <h1>选择使用用途与连接方式</h1>
      </div>
      <div class="source-pill" data-testid="bundle-status-pill">${bundleLabel}</div>
    </div>

    <div class="choice-grid" role="radiogroup" aria-label="选择用途">${cardsHtml}</div>

    ${model.selectedPurpose === 'remote-attach' ? `<div class="subpanel" data-testid="remote-config-panel">
      <h2>远端 UniGateway 连接配置</h2>
      <div class="form-grid">
        <label>远端别名 (remoteId)
          <input type="text" id="remote-id-input" data-testid="remote-id-input" value="${escapeHtml(model.remoteId)}" placeholder="lab-remote">
        </label>
        <label>远端管理端点地址（非回环强制 TLS）
          <input type="text" id="remote-url-input" data-testid="remote-url-input" value="${escapeHtml(model.remoteUrl)}" placeholder="输入远端端点地址">
        </label>
      </div>
      <div class="btn-row">
        <button type="button" data-action="probe-remote" data-testid="probe-remote-btn">探测远端 /health</button>
        ${model.verifiedRemote ? `<span class="cue-tag tag-ok" data-testid="remote-verified-badge">[已连通 API v${escapeHtml(model.verifiedRemote.apiVersion)}]</span>` : ''}
      </div>
    </div>` : ''}

    <div class="subpanel" data-testid="offline-import-panel">
      <div class="panel-row">
        <div>
          <h2>本地离线包导入 / 受控下载</h2>
          <p class="muted-text">支持直接上传或指定签名离线发行包（<code>.json</code>），在确认安装前仅作内存验签，不写入状态目录。</p>
        </div>
        <div class="btn-row">
          <input type="file" id="bundle-file-input" data-testid="bundle-file-input" accept=".json,application/json" hidden>
          <button type="button" data-action="trigger-bundle-upload" data-testid="import-bundle-btn">导入本地离线包文件…</button>
        </div>
      </div>
      <div class="inline-form">
        <input type="text" id="bundle-path-input" data-testid="bundle-path-input" value="${escapeHtml(model.bundlePathInput)}" placeholder="或输入本机签名离线包绝对路径">
        <button type="button" data-action="import-bundle-path" data-testid="import-bundle-path-btn">校验路径离线包</button>
      </div>
    </div>

    <div class="footer-actions">
      <button type="button" class="ghost" data-action="cancel" data-testid="cancel-btn">取消（零写入）</button>
      <div class="btn-row">
        <button type="button" data-action="back" data-testid="back-btn">上一步</button>
        <button type="button" class="primary" data-action="next-purpose" data-testid="next-purpose-btn">下一步：选择组件与界面</button>
      </div>
    </div>
  </section>`
}

function renderComponentSelection(model) {
  const installed = new Set(model.detection?.snapshot?.installedComponentIds ?? [])
  const combosHtml = COMBINATION_CARDS.map(combo => {
    const selected = model.selectedCombination === combo.id
    return `<label class="choice-card ${selected ? 'selected' : ''}" data-testid="combo-card-${escapeHtml(combo.id)}">
      <input type="radio" name="combination" value="${escapeHtml(combo.id)}" ${selected ? 'checked' : ''}>
      <div class="choice-body">
        <div class="choice-title-row">
          <strong>${escapeHtml(combo.title)}</strong>
          <span class="cue-tag">${escapeHtml(combo.badge)}</span>
        </div>
        <p>${escapeHtml(combo.summary)}</p>
      </div>
    </label>`
  }).join('')

  const isSkip = model.selectedCombination === 'skip-for-now'
  const enginesHtml = ['unidataengine', 'uniflowengine'].map(id => {
    const checked = !isSkip && model.selectedEngines.includes(id)
    const statusTag = installed.has(id) ? '[已安装/复用]' : checked ? '[已选]' : '[可跳过]'
    return `<label class="check-row" data-testid="engine-check-${escapeHtml(id)}">
      <input type="checkbox" name="engine" value="${escapeHtml(id)}" ${checked ? 'checked' : ''} ${isSkip ? 'disabled' : ''}>
      <span><strong>${escapeHtml(COMPONENT_LABELS[id])}</strong></span>
      <span class="cue-tag">${escapeHtml(statusTag)}</span>
    </label>`
  }).join('')

  const frontendsHtml = ['unistorage.cell-picker', 'unimap.node-editor'].map(id => {
    const checked = !isSkip && model.selectedFrontends.includes(id)
    return `<label class="check-row">
      <input type="checkbox" name="frontend" value="${escapeHtml(id)}" ${checked ? 'checked' : ''} ${isSkip ? 'disabled' : ''}>
      <span>${escapeHtml(COMPONENT_LABELS[id])}</span>
      <span class="cue-tag">${checked ? '[已选]' : '[可跳过]'}</span>
    </label>`
  }).join('')

  return `<section class="card" data-testid="screen-components">
    <div class="cue-tag">[S05 · 四种组合与可选组件]</div>
    <h1>选择安装组合与可选组件</h1>
    <p class="lead">支持仅命令行、只装管理 UI、只装 Union 独立工作台、两者全选或暂不安装。未选组件保持未安装。</p>

    <div class="choice-grid" role="radiogroup" aria-label="安装组合">${combosHtml}</div>

    <div class="subpanel">
      <h2>受管引擎与可选视图</h2>
      <div class="check-list">${enginesHtml}</div>
      <div class="check-list">${frontendsHtml}</div>
    </div>

    <div class="footer-actions">
      <button type="button" class="ghost" data-action="cancel" data-testid="cancel-btn">取消（零写入）</button>
      <div class="btn-row">
        <button type="button" data-action="back" data-testid="back-btn">上一步</button>
        <button type="button" class="primary" data-action="next-components" data-testid="next-components-btn">下一步：安装位置与权限</button>
      </div>
    </div>
  </section>`
}

function renderTargetAndPath(model) {
  const pathCheck = model.pathValidation
  return `<section class="card" data-testid="screen-path">
    <div class="cue-tag">[S06 · 隔离目录与权限边界]</div>
    <h1>确认安装路径与权限说明</h1>
    <p class="lead">所有状态与组件写入受管目录（POSIX <code>0700</code> / 凭据 <code>0600</code>），绝不探测系统钥匙串或修改个人 Vault / VS Code 目录。</p>

    <div class="subpanel">
      <label class="field-block">受管状态根目录 (stateDir)
        <div class="inline-form">
          <input type="text" id="install-path-input" data-testid="install-path-input" value="${escapeHtml(model.installPath)}">
          <button type="button" data-action="validate-path" data-testid="validate-path-btn">校验路径</button>
        </div>
      </label>
      ${pathCheck ? `<p class="cue-tag ${pathCheck.valid ? 'tag-ok' : 'tag-err'}" data-testid="path-validation-status">${pathCheck.valid ? `[安全可写] ${escapeHtml(pathCheck.resolvedPath)}` : `[不安全路径] ${escapeHtml(pathCheck.message)}`}</p>` : ''}
    </div>

    <div class="detail-box">
      <div><strong>工作区保全：</strong>现有工作区（<code>${escapeHtml(model.detection?.snapshot?.existingWorkspaceCount ?? 0)}</code> 个）将被完整保留。</div>
      <div><strong>权限约束：</strong>安装不自动授予业务操作权限；管理凭据文件仅限当前用户 <code>0600</code> 读取。</div>
    </div>

    <div class="footer-actions">
      <button type="button" class="ghost" data-action="cancel" data-testid="cancel-btn">取消（零写入）</button>
      <div class="btn-row">
        <button type="button" data-action="back" data-testid="back-btn">上一步</button>
        <button type="button" class="primary" data-action="preview-plan" data-testid="preview-plan-btn">生成变更计划预览</button>
      </div>
    </div>
  </section>`
}

function renderPlanReview(model) {
  const plan = model.plan
  const rows = (plan?.items ?? []).map(item => `<tr>
    <td><code>${escapeHtml(item.id)}</code></td>
    <td><span class="cue-tag">${escapeHtml(ACTION_LABELS[item.action] ?? item.action)}</span></td>
    <td><code>${escapeHtml(item.fromVersion ?? '未安装')} → ${escapeHtml(item.toVersion ?? '跳过')}</code></td>
    <td>${escapeHtml(item.sourceType)} · ${escapeHtml(item.publisher)}</td>
    <td><code>${escapeHtml(item.sha256 ? item.sha256.slice(0, 12) + '…' : '—')}</code></td>
    <td>${escapeHtml(formatBytes(item.downloadBytes))} / ${escapeHtml(formatBytes(item.diskRequiredBytes))}</td>
  </tr>`).join('')

  const depsHtml = (plan?.optionalDependencyStatus ?? []).map(dep =>
    `<li><span class="cue-tag">${dep.available ? '[OK]' : '[WARN]'}</span> <strong>${escapeHtml(dep.id)}</strong>：${escapeHtml(dep.available ? '已就绪' : dep.degradedBehavior)}</li>`,
  ).join('')

  return `<section class="card" data-testid="screen-plan-review">
    <div class="cue-tag">[S07 · S08 变更计划预览与显式确认]</div>
    <h1>确认安装变更计划</h1>
    <div class="detail-box">
      <div><strong>计划 ID：</strong><code data-testid="plan-id">${escapeHtml(plan.planId)}</code></div>
      <div><strong>计划摘要 (SHA-256)：</strong><code data-testid="plan-digest">${escapeHtml(plan.planDigest)}</code></div>
      <div><strong>实例 ID：</strong><code>${escapeHtml(plan.instanceId)}</code> · <strong>旅程：</strong><code>${escapeHtml(plan.journey)}</code> · <strong>组合：</strong><code>${escapeHtml(plan.combination)}</code></div>
      <div><strong>安装路径：</strong><code>${escapeHtml(plan.installPath)}</code> [安全可写]</div>
      <div><strong>所需权限：</strong>${renderPermissions(plan.requiredPermissions)}</div>
      <div><strong>未选组件（保持未安装）：</strong><code>${escapeHtml(plan.unselectedComponents.join(', ') || '无')}</code></div>
      <div><strong>空间预算：</strong>下载 ${escapeHtml(formatBytes(plan.totalDownloadBytes))} · 占用 ${escapeHtml(formatBytes(plan.totalDiskRequiredBytes))} + 缓冲 ${escapeHtml(formatBytes(plan.safetyBufferBytes))} &lt;= 可用 ${escapeHtml(formatBytes(plan.availableDiskBytes))}</div>
    </div>

    <div class="table-wrap">
      <table>
        <thead><tr><th>组件</th><th>操作</th><th>版本变更</th><th>来源</th><th>SHA-256</th><th>下载 / 磁盘</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>

    ${depsHtml ? `<ul class="dep-list">${depsHtml}</ul>` : ''}

    <div class="confirm-box">
      <label class="check-row">
        <input type="checkbox" id="confirm-plan-check" data-testid="confirm-plan-checkbox" ${model.confirmChecked ? 'checked' : ''}>
        <span>我已核对以上计划 ID、安装路径与声明权限，确认开始安装。</span>
      </label>
      ${plan.requiresExistingStateAck ? `<label class="check-row">
        <input type="checkbox" id="confirm-existing-check" data-testid="confirm-existing-checkbox" ${model.existingAckChecked ? 'checked' : ''}>
        <span>已知悉保留现有 ${escapeHtml(plan.existingWorkspaceCount)} 个工作区与已有实例状态。</span>
      </label>` : ''}
    </div>

    <div class="footer-actions">
      <button type="button" class="ghost" data-action="cancel" data-testid="cancel-btn">拒绝并取消（零写入）</button>
      <div class="btn-row">
        <button type="button" data-action="back" data-testid="back-btn">返回修改（零写入）</button>
        <button type="button" class="primary" data-action="confirm-apply" data-testid="confirm-apply-btn">确认并执行安装</button>
      </div>
    </div>
  </section>`
}

function renderApplying(model) {
  const steps = Object.entries(STEP_LABELS).map(([stepId, label]) => {
    const done = model.completedSteps.includes(stepId)
    const active = model.activeStep === stepId
    const cue = done ? '[已完成]' : active ? '[执行中…]' : '[等待中]'
    return `<li class="apply-step ${done ? 'done' : active ? 'active' : ''}"><span>${escapeHtml(label)}</span><span class="cue-tag">${cue}</span></li>`
  }).join('')
  return `<section class="card" role="progressbar" aria-live="polite" data-testid="screen-applying">
    <div class="cue-tag">[S09 · S10 检查点分步执行与首验]</div>
    <h1>正在校验并配置 UniGateway…</h1>
    <p class="lead">每一步完成都会原子落盘 <code>0600</code> 检查点，中断后可从断点安全续装。</p>
    <ul class="apply-list">${steps}</ul>
  </section>`
}

function renderCompleted(model) {
  const res = model.applyResult
  const plan = res?.plan ?? model.plan
  const installedIds = (plan?.items ?? []).filter(i => i.action !== 'skip').map(i => i.id)
  const hasUi = installedIds.includes('unigateway.management-ui')
  const hasWorkbench = installedIds.includes('union.workbench')
  const isSkipped = plan?.combination === 'skip-for-now'

  return `<section class="card" data-testid="screen-completed">
    <div class="cue-tag tag-ok">[S11 · ${isSkipped ? '已跳过安装' : '引导完成与实际交接'}]</div>
    <h1>${isSkipped ? '已跳过首次安装（未写入配置）' : 'UniGateway 设置已完成并验证通过'}</h1>
    <div class="detail-box">
      <div><strong>实例 ID：</strong><code data-testid="completed-instance-id">${escapeHtml(plan?.instanceId ?? '—')}</code></div>
      <div><strong>安装组合：</strong><code data-testid="completed-combination">${escapeHtml(plan?.combination ?? '—')}</code></div>
      <div><strong>已启用组件：</strong><code data-testid="completed-installed">${escapeHtml(installedIds.join(', ') || '无')}</code></div>
      <div><strong>未安装组件：</strong><code data-testid="completed-unselected">${escapeHtml((plan?.unselectedComponents ?? []).join(', ') || '无')}</code></div>
      <div><strong>首验结果：</strong><span data-testid="first-result-detail">${escapeHtml(res?.evidence?.detail ?? '完成')}</span></div>
      ${res?.optionalCapabilitiesMissing?.length ? `<div><strong>可选能力提示：</strong>${res.optionalCapabilitiesMissing.map(c => `${escapeHtml(c.target)}/${escapeHtml(c.capability)} (${escapeHtml(c.recovery)})`).join('；')}</div>` : ''}
    </div>

    <div class="handoff-grid" data-testid="handoff-actions">
      ${hasUi ? `<div class="handoff-card">
        <h3>UniGateway 管理台</h3>
        <p>已随本机实例挂载并启用，可在浏览器直接查看真实引擎状态、健康与日志。</p>
        <button type="button" class="primary" data-action="handoff-ui" data-testid="handoff-open-ui-btn">打开 UniGateway 管理台</button>
      </div>` : ''}
      ${hasWorkbench ? `<div class="handoff-card">
        <h3>Union 独立工作台</h3>
        <p>18 模块独立桌面工作台已就绪，可直接切换工作区、新建/保存并重开文档。</p>
        <button type="button" class="primary" data-action="handoff-workbench" data-testid="handoff-open-workbench-btn">打开 Union 独立工作台</button>
      </div>` : ''}
      <div class="handoff-card">
        <h3>命令行与日常管理</h3>
        <p><code>./unigateway status</code> · <code>./unigateway probe</code> · <code>./unigateway stop</code></p>
        <p class="muted-text">关闭引导窗口不会停止后台服务或已启动的引擎。</p>
      </div>
    </div>

    ${model.handoffUrls.managementUi ? `<div class="info-banner" data-testid="handoff-ui-link-box">管理台入口已签发（一次性启动链接已就绪） <a href="${escapeHtml(model.handoffUrls.managementUi)}" data-testid="handoff-ui-anchor">立即前往管理台</a></div>` : ''}
    ${model.handoffUrls.workbench ? `<div class="info-banner" data-testid="handoff-wb-link-box">工作台已启动：<a href="${escapeHtml(model.handoffUrls.workbench)}" data-testid="handoff-wb-anchor">立即前往 Union 工作台</a></div>` : ''}

    <div class="footer-actions">
      <span></span>
      <button type="button" data-action="close-launcher" data-testid="close-launcher-btn">关闭引导窗口（保持后台运行）</button>
    </div>
  </section>`
}

function renderCancelled(model) {
  return `<section class="card" role="status" data-testid="screen-cancelled">
    <div class="cue-tag">[S12 · 安全取消]</div>
    <h1>已安全取消引导（未做任何更改）</h1>
    <p class="lead">本次会话写入 <strong>0 B</strong>，下载 <strong>0 B</strong>，未修改目标目录、已有工作区或 VS Code 配置。</p>
    <p>如需重新开始，可随时在终端运行 <code>./unigateway quickstart</code>。</p>
  </section>`
}

function renderFailed(model) {
  return `<section class="card" data-testid="screen-failed">
    <div class="cue-tag tag-err">[S13 · 故障恢复与 CLI 出口]</div>
    <h1>引导未能完成</h1>
    ${renderErrorBanner(model.errorInfo)}
    <div class="footer-actions">
      <button type="button" class="ghost" data-action="cancel" data-testid="cancel-btn">安全退出</button>
      <div class="btn-row">
        ${!model.writesPerformed ? '<button type="button" data-action="back-from-error" data-testid="error-back-btn">返回修改选项</button>' : ''}
        <button type="button" class="primary" data-action="retry-detect" data-testid="error-retry-btn">重新检测并恢复</button>
      </div>
    </div>
  </section>`
}

// --- src/main.js ---
const $ = sel => document.querySelector(sel)
const appRoot = $('#onboarding-app')
const stepperHost = $('#stepper-host')
const errorHost = $('#error-host')
const statusEl = $('#launcher-status')
const api = createOnboardingApiClient()

const model = {
  screen: 'entry',
  detection: null,
  resumeInfo: null,
  selectedPurpose: 'research',
  selectedCombination: 'cli-plus-ui',
  selectedEngines: ['unidataengine', 'uniflowengine'],
  selectedFrontends: [],
  installPath: '',
  pathValidation: null,
  bundlePathInput: '',
  stagedBundle: null,
  remoteId: 'remote-1',
  remoteUrl: '',
  verifiedRemote: null,
  plan: null,
  confirmChecked: true,
  existingAckChecked: true,
  completedSteps: [],
  activeStep: null,
  writesPerformed: false,
  applyResult: null,
  errorInfo: null,
  resumedMode: false,
  handoffUrls: {
    managementUi: '',
    workbench: '',
  },
}

function setStatus(text) {
  if (statusEl) statusEl.textContent = text
}

function setError(err) {
  if (!err) {
    model.errorInfo = null
    return
  }
  model.errorInfo = {
    code: err.code || 'INVALID_ONBOARDING_INPUT',
    title: err.details?.title || err.code || '错误',
    message: err.message || '操作失败',
    recoverySteps: err.details?.recoverySteps || (err.details?.recoveryHint ? [err.details.recoveryHint] : []),
    cliFallback: err.details?.cliFallback || './unigateway quickstart --cli',
  }
}

function render() {
  stepperHost.innerHTML = renderStepper(model.screen)
  errorHost.innerHTML = model.screen === 'failed' ? '' : renderErrorBanner(model.errorInfo)

  let html = ''
  switch (model.screen) {
    case 'entry':
    case 'detecting':
      html = renderEntryAndDetection(model)
      break
    case 'recovery-prompt':
      html = renderRecoveryPrompt(model)
      break
    case 'purpose-selection':
      html = renderPurposeSelection(model)
      break
    case 'component-selection':
      html = renderComponentSelection(model)
      break
    case 'target-and-path':
      html = renderTargetAndPath(model)
      break
    case 'plan-review':
    case 'confirming':
      html = renderPlanReview(model)
      break
    case 'applying':
    case 'verifying-first-result':
      html = renderApplying(model)
      break
    case 'completed':
      html = renderCompleted(model)
      break
    case 'cancelled':
      html = renderCancelled(model)
      break
    case 'failed':
      html = renderFailed(model)
      break
    default:
      html = renderEntryAndDetection(model)
  }
  appRoot.innerHTML = html
}

async function runDetect() {
  setStatus('正在只读检测本机环境…')
  const det = await api.detect({
    stateDir: model.installPath || undefined,
    bundlePath: model.bundlePathInput || undefined,
  })
  model.detection = det
  if (!model.installPath) model.installPath = det.stateDir
  if (det.bundlePath && !model.bundlePathInput) model.bundlePathInput = det.bundlePath
  setStatus(`已连接本机引导服务 · v${ONBOARDING_UI_MANIFEST_META.version}`)
  return det
}

function syncEnginesFromPurpose(purposeId) {
  const card = PURPOSE_CARDS.find(c => c.id === purposeId)
  if (card) model.selectedEngines = [...card.engines]
}

async function handleBeginSetup() {
  setError(null)
  const det = model.detection || (await runDetect())
  if (det.checkpoint || det.checkpointError) {
    const res = await api.getResumeInfo({ stateDir: det.stateDir })
    model.resumeInfo = res
    model.screen = 'recovery-prompt'
    render()
    return
  }
  if (det.snapshot?.existingGatewayRunning || (det.snapshot?.installedComponentIds?.length ?? 0) > 0) {
    model.selectedPurpose = 'attach-existing'
    model.selectedEngines = []
  } else {
    model.selectedPurpose = 'research'
    syncEnginesFromPurpose('research')
  }
  model.screen = 'purpose-selection'
  render()
}

async function handlePreviewPlan() {
  setError(null)
  const pathInput = $('#install-path-input')?.value?.trim() ?? model.installPath
  model.installPath = pathInput
  const check = await api.validatePath(pathInput)
  model.pathValidation = check
  if (!check.valid) {
    setError({ code: check.code, message: check.message, details: check.details })
    render()
    return
  }

  let journey = 'fresh-install'
  let profile = model.selectedPurpose
  if (model.selectedPurpose === 'attach-existing') {
    journey = 'attach-existing'
    profile = 'custom'
  } else if (model.selectedPurpose === 'remote-attach') {
    journey = 'remote-attach'
    profile = 'custom'
  } else if (
    model.detection?.snapshot?.existingGatewayRunning ||
    (model.detection?.snapshot?.installedComponentIds?.length ?? 0) > 0
  ) {
    journey = 'add-component'
  }

  const res = await api.buildPlan({
    journey,
    profile,
    combination: model.selectedCombination,
    engines: model.selectedCombination === 'skip-for-now' ? [] : model.selectedEngines,
    frontends: model.selectedCombination === 'skip-for-now' ? [] : model.selectedFrontends,
    installPath: pathInput,
    bundlePath: model.bundlePathInput || undefined,
    stagedBundleId: model.stagedBundle?.stagedBundleId,
    remoteTarget:
      model.selectedPurpose === 'remote-attach'
        ? { remoteId: model.remoteId || 'remote-1', endpointUrl: model.remoteUrl }
        : undefined,
  })
  model.plan = res.plan
  model.detection = res.detection ?? model.detection
  model.resumedMode = false
  model.confirmChecked = false
  model.existingAckChecked = !res.plan.requiresExistingStateAck
  model.screen = 'plan-review'
  render()
}

async function handleConfirmApply() {
  setError(null)
  const plan = model.plan
  if (!plan) return

  const confirmBox = $('#confirm-plan-check')
  const existingBox = $('#confirm-existing-check')
  model.confirmChecked = confirmBox ? confirmBox.checked : model.confirmChecked
  model.existingAckChecked = existingBox ? existingBox.checked : model.existingAckChecked

  model.screen = 'applying'
  model.completedSteps = []
  model.activeStep = 'verify-source'
  render()

  try {
    const res = await api.applyPlan({
      planId: plan.planId,
      planDigest: plan.planDigest,
      confirmed: model.confirmChecked,
      acceptedInstallPath: plan.installPath,
      acceptedPermissions: plan.requiredPermissions,
      acknowledgedExistingState: plan.requiresExistingStateAck ? model.existingAckChecked : true,
      resumed: model.resumedMode,
      stagedBundleId: model.stagedBundle?.stagedBundleId,
      bundlePath: model.bundlePathInput || undefined,
    })
    model.writesPerformed = Boolean(res.writesPerformed)
    model.completedSteps = res.executedSteps ?? []
    model.activeStep = null
    model.applyResult = res
    model.screen = 'completed'
    render()
  } catch (err) {
    if (err.code === 'MISSING_CONFIRMATION') {
      model.screen = 'plan-review'
      setError(err)
      render()
      return
    }
    model.writesPerformed = Boolean(err.details?.writesPerformed)
    setError(err)
    model.screen = 'failed'
    render()
  }
}

async function dispatch(action) {
  try {
    if (action === 'refresh-detect' || action === 'retry-detect') {
      setError(null)
      await runDetect()
      model.screen = 'entry'
      render()
      return
    }
    if (action === 'begin-setup') {
      await handleBeginSetup()
      return
    }
    if (action === 'choose-resume') {
      setError(null)
      const info = model.resumeInfo ?? (await api.getResumeInfo({ stateDir: model.installPath }))
      model.plan = info.plan
      model.resumedMode = true
      model.confirmChecked = true
      model.existingAckChecked = true
      model.screen = 'plan-review'
      render()
      return
    }
    if (action === 'choose-fresh-isolated') {
      setError(null)
      model.installPath = `${model.detection?.stateDir || '~/.union/console'}-isolated`
      model.resumedMode = false
      model.screen = 'purpose-selection'
      render()
      return
    }
    if (action === 'trigger-bundle-upload') {
      $('#bundle-file-input')?.click()
      return
    }
    if (action === 'import-bundle-path') {
      setError(null)
      const pathVal = $('#bundle-path-input')?.value?.trim() || ''
      model.bundlePathInput = pathVal
      const res = await api.importBundlePath(pathVal)
      model.stagedBundle = res
      await runDetect()
      render()
      return
    }
    if (action === 'probe-remote') {
      setError(null)
      model.remoteId = $('#remote-id-input')?.value?.trim() || 'remote-1'
      model.remoteUrl = $('#remote-url-input')?.value?.trim() || ''
      const res = await api.probeRemote({ remoteId: model.remoteId, endpointUrl: model.remoteUrl })
      model.verifiedRemote = res.remoteTarget
      render()
      return
    }
    if (action === 'next-purpose') {
      setError(null)
      if (model.selectedPurpose === 'remote-attach') {
        model.remoteId = $('#remote-id-input')?.value?.trim() || model.remoteId || 'remote-1'
        model.remoteUrl = $('#remote-url-input')?.value?.trim() || model.remoteUrl
        if (!model.verifiedRemote) {
          const res = await api.probeRemote({ remoteId: model.remoteId, endpointUrl: model.remoteUrl })
          model.verifiedRemote = res.remoteTarget
        }
      }
      model.screen = 'component-selection'
      render()
      return
    }
    if (action === 'next-components') {
      setError(null)
      model.screen = 'target-and-path'
      render()
      return
    }
    if (action === 'validate-path') {
      setError(null)
      const pathInput = $('#install-path-input')?.value?.trim() ?? ''
      model.installPath = pathInput
      const res = await api.validatePath(pathInput)
      model.pathValidation = res
      if (!res.valid) setError({ code: res.code, message: res.message, details: res.details })
      render()
      return
    }
    if (action === 'preview-plan') {
      await handlePreviewPlan()
      return
    }
    if (action === 'confirm-apply') {
      await handleConfirmApply()
      return
    }
    if (action === 'cancel') {
      setError(null)
      await api.cancelOnboarding({ planId: model.plan?.planId })
      model.screen = 'cancelled'
      render()
      return
    }
    if (action === 'back') {
      setError(null)
      if (model.screen === 'purpose-selection') model.screen = 'entry'
      else if (model.screen === 'component-selection') model.screen = 'purpose-selection'
      else if (model.screen === 'target-and-path') model.screen = 'component-selection'
      else if (model.screen === 'plan-review' || model.screen === 'confirming') {
        model.screen = model.resumedMode ? 'recovery-prompt' : 'target-and-path'
      }
      render()
      return
    }
    if (action === 'back-from-error') {
      setError(null)
      model.screen = 'component-selection'
      render()
      return
    }
    if (action === 'handoff-ui') {
      setError(null)
      const res = await api.handoffManagementUi()
      model.handoffUrls.managementUi = res.url
      render()
      window.open(res.url, '_blank', 'noopener,noreferrer')
      return
    }
    if (action === 'handoff-workbench') {
      setError(null)
      const res = await api.handoffWorkbench()
      model.handoffUrls.workbench = res.url
      render()
      window.open(res.url, '_blank', 'noopener,noreferrer')
      return
    }
    if (action === 'close-launcher') {
      await api.closeLauncher()
      setStatus('引导窗口可安全关闭（后台服务继续运行）')
    }
  } catch (err) {
    setError(err)
    render()
  }
}

document.addEventListener('click', event => {
  const btn = event.target.closest('[data-action]')
  if (!btn) return
  void dispatch(btn.dataset.action)
})

document.addEventListener('change', event => {
  const t = event.target
  if (t.name === 'purpose') {
    model.selectedPurpose = t.value
    syncEnginesFromPurpose(t.value)
    render()
    return
  }
  if (t.name === 'combination') {
    model.selectedCombination = t.value
    render()
    return
  }
  if (t.name === 'engine') {
    const checked = [...document.querySelectorAll('input[name="engine"]:checked')].map(el => el.value)
    model.selectedEngines = checked
    render()
    return
  }
  if (t.name === 'frontend') {
    model.selectedFrontends = [...document.querySelectorAll('input[name="frontend"]:checked')].map(el => el.value)
    render()
    return
  }
  if (t.id === 'confirm-plan-check') {
    model.confirmChecked = t.checked
    return
  }
  if (t.id === 'confirm-existing-check') {
    model.existingAckChecked = t.checked
    return
  }
  if (t.id === 'bundle-file-input' && t.files?.length) {
    const file = t.files[0]
    setError(null)
    api
      .uploadBundleBytes(file)
      .then(async res => {
        model.stagedBundle = res
        await runDetect()
        render()
      })
      .catch(err => {
        setError(err)
        render()
      })
  }
})

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && model.screen !== 'applying' && model.screen !== 'completed' && model.screen !== 'cancelled') {
    void dispatch('cancel')
  }
})

async function boot() {
  try {
    if (location.hash && location.hash.length > 1) {
      const nonce = location.hash.slice(1)
      history.replaceState(null, '', location.pathname + location.search)
      await api.exchangeNonce(nonce)
    }
    await runDetect()
    render()
  } catch (err) {
    setError(err)
    model.screen = 'failed'
    render()
  }
}

void boot()
