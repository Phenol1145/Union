import {
  CAPABILITY_LABELS,
  DISPLAY_NAMES,
  ENGINE_STATUS_TEXT,
  ERROR_MESSAGES,
  ICON_PATHS,
  NAV_PAGES,
  PERMISSION_NAMES,
  SCENARIOS,
  UI_MANIFEST_META,
} from './constants.js'
import { escapeHtml, formatBytes } from './stateModel.js'

const icon = name =>
  `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${ICON_PATHS[name] || ICON_PATHS.软件包}"/></svg>`

export const actionButton = (action, label, target = '', style = '', disabled = false) =>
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

export function renderTable(headers, rows, fallback = '当前没有记录') {
  if (!rows.length) return emptyState(fallback)
  return `<div class="scroll"><table><thead><tr>${headers.map(h => `<th scope="col">${escapeHtml(h)}</th>`).join('')}</tr></thead>` +
    `<tbody>${rows.map(row => `<tr>${row.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
}

const bundleTools = () =>
  `<div class="tools">${capBadge('cli-only', '导入仅限本机 CLI')}` +
  `<button type="button" data-action="import" data-id="" data-surface="local-cli-only" title="仅限本机 CLI：unigateway import &lt;bundle&gt;">导入离线包</button>` +
  `${actionButton('refresh', '同步发行源')}</div>` +
  `<input id="bundle" aria-label="选择签名离线包" type="file" hidden>`

export function renderNav(activePage) {
  return NAV_PAGES.map(name => {
    const selected = activePage === name
    return `<button type="button" role="tab" aria-selected="${selected ? 'true' : 'false'}"${selected ? ' aria-current="page"' : ''} class="${selected ? 'selected' : ''}" data-action="page" data-id="${escapeHtml(name)}">${icon(name)}<span>${escapeHtml(name)}</span></button>`
  }).join('')
}

export function renderStateBanner(derived) {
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

export function renderPendingPlanBanner(state) {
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

export function renderWorkspaceContent(page, state, derived) {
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
