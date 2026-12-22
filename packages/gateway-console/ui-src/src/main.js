import { ACTION_LABELS, NAV_PAGES, PERMISSION_NAMES } from './constants.js'
import { createApiClient } from './apiClient.js'
import {
  deriveOperationalState,
  escapeHtml,
  formatBytes,
  normalizeSnapshot,
} from './stateModel.js'
import { renderNav, renderTable, renderWorkspaceContent } from './views.js'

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
