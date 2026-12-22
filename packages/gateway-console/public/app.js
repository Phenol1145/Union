const $ = query => document.querySelector(query)
const content = $('#content')
const dialog = $('dialog')
const notice = $('#notice')
const escape = value => String(value ?? '').replace(/[&<>"']/g, s => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[s])
const paths = {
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
}
const names = { unidataengine: 'UniDataEngine', uniflowengine: 'UniFlowEngine',
  'unistorage.cell-picker': 'UniStorage 选区面板', 'unimap.node-editor': 'UniMap 节点编辑器' }
const statusText = {
  'not-installed': '未安装', ready: '运行中', degraded: '部分能力不可用', stopped: '已停止',
  failed: '启动失败', restarting: '重启中', starting: '启动中', stopping: '停止中',
}
const permissionNames = { read: '读取', write: '写入', network: '联网', execute: '执行', 'local-admin': '本机管理' }
const errors = {
  UNAUTHORIZED: '登录链接已失效，请在本机运行 link 获取新链接。', FORBIDDEN: '此操作未获授权。',
  NO_CHANGES: '所选版本已安装。', NOT_INSTALLED: '请先安装组件。', PINNED: '版本已固定。',
  NO_PREVIOUS: '没有保留的上一版。', CONFLICT: '提供者、版本或依赖冲突，请检查服务和组件。',
  BUSY: '请等待当前任务结束。', EADDRINUSE: '端口被占用，请检查其他实例。',
  SOURCE_FAILED: '无法访问发行源，请重试或导入离线包。', INVALID_SOURCE: '尚未配置发行源，可导入离线包。',
  DIGEST_MISMATCH: '文件校验失败，请在更新页修复。', CAPABILITY_FAILED: '候选能力检查失败，已请求恢复原版本。',
  UNREACHABLE: '远端不可达，请检查连接。', BAD_SIGNATURE: '发行签名无效。', UNKNOWN_PUBLISHER: '发布者不受信任。',
}
const scenario = {
  knowledge: ['知识管理', '整理资料，编辑文档，检索本地知识库。'],
  research: ['科研计算', '管理知识库，运行计算任务与研究工作流。'],
  automation: ['自动化', '编排工作流，运行已授权的自动化任务。'],
}
let page = '概览'
let state
let token = sessionStorage.getItem('local-session')
const icon = name => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name] || paths.软件包}"/></svg>`
const fmt = value => value >= 1048576 ? (value / 1048576).toFixed(1) + ' MB' : Math.ceil(value / 1024) + ' KB'
const button = (action, label, target = '', style = '') =>
  `<button class="${style}" data-action="${action}" data-id="${escape(target)}">${label}</button>`
const badge = (status, text) => `<span class="badge ${status}">${escape(text ?? statusText[status] ?? status)}</span>`
const permissions = values => values.map(p => permissionNames[p]).join('、') || '无'
const code = value => `<code>${escape(value)}</code>`
const label = id => escape(names[id] ?? id)
const empty = text => `<p class="empty">${text}</p>`
const panel = (title, body, action = '') => `<article><div class="heading"><h2>${title}</h2>${action}</div>${body}</article>`
const tools = () => `<div class="tools">${button('import', '导入离线包')}${button('refresh', '同步发行源')}</div>
  <input id="bundle" aria-label="选择签名离线包" type="file" hidden>`

function table(headers, rows, fallback = '当前没有记录') {
  if (!rows.length) return empty(fallback)
  return `<div class="scroll"><table><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => `<tr>${row.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
}

function onboarding() {
  const cards = Object.entries(state.profiles).map(([name, packages], i) => `
    <label class="choice">
      <input type="radio" name="profile" value="${escape(name)}" ${i ? '' : 'checked'}>
      ${icon(name)}<strong>${escape(scenario[name]?.[0] ?? name)}</strong>
      <small>${escape(scenario[name]?.[1] ?? '')}</small>
      <span>${packages.map(label).join(' · ')}</span>
    </label>`).join('')
  const frontends = new Set(state.catalog.filter(pkg => pkg.kind === 'frontend').map(pkg => pkg.id))
  const optional = [...frontends].map(id =>
    `<label><input type="checkbox" name="extra" value="${escape(id)}">${label(id)}</label>`).join(' ')
  return `<div class="hero"><p>首次设置</p><h2>选择你需要的工作环境</h2>
    <p>先检查依赖和所需权限，确认后再安装。已有工作区和 VS Code 设置会保留。</p>
    <svg class="diagram" viewBox="0 0 240 130" aria-hidden="true">
      <g stroke="#78b59d" stroke-width="1.4" fill="none"><path d="m14 64 48-28 48 28-48 28zM110 64l48-28 48 28-48 28z"/>
      <path d="M14 64v16l48 28 48-28 48 28 48-28V64M62 92v16m96-16v16M110 38v42"/></g>
      <path d="M110 5 165 36 110 68 55 36Z" fill="#9bd5b8"/><path d="M55 36v13l55 32V68Z" fill="#569179"/>
      <path d="M165 36v13l-55 32V68Z" fill="#77b59b"/>
    </svg></div>
    <article><div class="heading"><h2>选择用途</h2>${tools()}</div>
      <div class="choices">${cards}</div>
      ${optional ? `<div class="extras">可选前端　${optional}</div>` : ''}
      <div class="heading bottom"><small>${state.catalog.length ? '已核验 ' + state.catalog.length + ' 个发行包' : '先导入离线包或同步发行源。'}</small>
        ${button('profile', '查看安装计划', '', 'primary')}</div></article>
    <div class="subtle">已有远端服务？${button('page', '查看远端连接', '远端连接', 'link')}</div>`
}

function services() {
  return panel('本机引擎', table(['名称', '版本', '状态', '操作'], state.engines.map(e => [
    `<strong>${label(e.id)}</strong>`, escape(e.version ?? '—'), badge(e.status),
    e.status === 'not-installed' ? button('plan', '安装', 'install ' + e.id) :
      (e.alive ? button('stop', '停止', e.id) + button('restart', '重启', e.id)
        : button('start', '启动', e.id)) + button('probe', '探测', e.id),
  ]), '部署配置尚未指定可管理的引擎。'))
}

function reports() {
  return state.engines.filter(e => e.version).map(e => {
    const issues = Object.entries(e.capabilities).map(([id, c]) => [
      escape({ library: '数据库', lean: 'Lean', executor: '执行器' }[id] ?? id),
      c.available ? badge('ready', '可用') : badge('failed', '不可用'), escape(c.recovery ?? '—'),
    ])
    return panel(label(e.id), `<div class="facts">进程 ${e.alive ? '存活' : '未启动'}　服务 ${e.ready ? '就绪' : '未就绪'}　进行中 ${e.pending}　重启 ${e.restarts} 次</div>
      ${e.lastError ? `<p class="alert">${escape(e.lastError)}　${escape(errors[e.lastError])}</p>` : ''}
      ${table(['能力', '结果', '处理建议'], issues, '未报告单项能力。')}`)
  }).join('')
}

function packages() {
  return panel('已安装组件', table(['名称', '当前版本', '类型', '操作'], state.installed.map(pkg =>
    [label(pkg.id), code(pkg.version), escape(pkg.kind), button('plan', '卸载', 'remove ' + pkg.id)])),
    button('page', '检查更新', '更新')) +
    panel('发行目录', table(['组件', '版本', '发布者', '空间', '操作'], state.catalog.map(pkg => [
      label(pkg.id), code(pkg.version), escape(pkg.publisher), fmt(pkg.bytes),
      button('plan', '查看计划', 'install ' + pkg.id + '@' + pkg.version),
    ]), '导入离线包，或从预配置的发行源同步目录。'), tools())
}

function access() {
  const options = state.routes.filter(r => !r.permissions.includes('local-admin')).map(r =>
    `<option value="${escape(r.id)}">${escape(r.id)} · ${permissions(r.permissions)}</option>`).join('')
  return panel('按操作授权', options ? `<form id="grant">
    <label>用户 ID<input name="userId" required></label>
    <label>工作区 ID<input name="workspaceId" placeholder="可选"></label>
    <label>任务 ID<input name="taskId" placeholder="需指定工作区"></label>
    <label>业务操作<select name="operationId">${options}</select></label>
    <button class="primary">授予权限</button></form><small>留空工作区将覆盖该用户的所有工作区。本次新增授权仅在当前进程生效。</small>`
    : empty('请先运行一个已声明业务操作的服务。')) +
    panel('当前授权', table(['用户', '工作区 / 任务', '操作', '权限', ''], state.grants.map(g => [
      escape(g.userId), escape((g.workspaceId ?? '全部') + ' / ' + (g.taskId ?? '全部')),
      code(g.operationId), permissions(g.permissions), button('revoke', '撤销', g.id),
    ])))
}

function logs(limit) {
  return panel('操作日志', table(['本地时间', '组件', '事件', '结果'], state.history.slice(0, limit).map(row => [
    escape(new Date(row.at).toLocaleString()), label(row.id ?? 'UniGateway'), code(row.event), code(row.code ?? '—'),
  ])), limit ? button('page', '全部日志', '日志') : button('export', '导出日志'))
}

function render() {
  $('h1').textContent = page
  $('nav').innerHTML = Object.keys(paths).slice(0, 8).map(name =>
    button('page', icon(name) + name, name, page === name ? 'selected' : '')).join('')
  const active = state.engines.filter(e => e.alive).length
  const views = {
    概览: () => !state.installed.length ? onboarding() :
      `<div class="metrics">${[['运行中的引擎', active], ['业务路由', state.routes.length], ['已安装组件', state.installed.length]].map(
        ([name, count]) => `<article><small>${name}</small><b>${count}</b></article>`).join('')}</div>` + services() + logs(4),
    软件包: packages, 服务与健康: () => services() + reports(),
    路由: () => panel('当前路由', table(['方法', '版本', '提供者', '入口', '权限'], state.routes.map(r =>
      [code(r.ns + '.' + r.method), code(r.contractVersion), code(r.provider), escape(r.entries.join(' · ')), permissions(r.permissions)]))),
    权限: access, 日志: () => logs(),
    更新: () => panel('更新与恢复', table(['组件', '版本', '上一版', '操作'], state.installed.map(p =>
      [label(p.id), code(p.version), code(p.previous ?? '—'), button('plan', '升级', 'update ' + p.id) +
        button('plan', '修复', 'repair ' + p.id) + (p.previous ? button('plan', '回退', 'rollback ' + p.id) : '')])), tools()),
    远端连接: () => panel('预配置的远端', table(['名称', '网络', '路由', '操作'], state.remote.map(r =>
      [label(r.id), r.connected ? '可达' : '未连通', r.attached ? '已接入' : '未接入',
        button(r.attached ? 'disconnect' : 'connect', r.attached ? '断开' : '连接', r.id) + button('probe', '探测', r.id)]),
    '当前没有预配置的远端。请由本机管理员提供地址和授权范围。')),
  }
  content.innerHTML = views[page]()
  if (state.catalogError) {
    notice.textContent = '离线发行包不可用 · ' + state.catalogError + '。请导入有效的发行包或同步发行源。'
  }
}

async function send(action, args = [], file) {
  const route = action === 'session' ? '/session' : file ? '/import' : '/manage'
  const res = await fetch(route, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': file ? 'application/octet-stream' : 'application/json' },
    body: file || JSON.stringify({ action, args }),
  })
  const data = await res.json()
  if (!res.ok) throw Error(data.error)
  return data
}

async function refresh() {
  state = await send('status')
  render()
}

async function run(work) {
  notice.textContent = ''
  try { await work() }
  catch (error) {
    if (dialog.open) dialog.close()
    notice.textContent = errors[error.message] ?? ('操作未完成 · ' + error.message)
  }
}

async function preview(args) {
  const plan = await send('plan', args)
  const remove = args[0] === 'remove'
  const starts = plan.changes.some(p => state.engines.some(engine => engine.id === p.id))
  $('#dialog-title').textContent = remove ? '确认卸载' : '检查安装计划'
  $('#details').innerHTML = table(['组件', '当前版本', '目标版本', '依赖', '权限'], plan.changes.map(row => [
    code(row.id), code(row.from ?? '—'), code(row.to ?? '移除'),
    code(Object.entries(row.dependencies).map(([id, range]) => id + ' ' + range).join('、') || '无'),
    permissions(row.permissions),
  ])) + `<p>所需空间　${fmt(plan.bytes)}</p><p>受影响组件　${plan.affected.map(label).join('、')}</p>
    <small>${remove ? '只移除受管文件，保留工作区和用户数据。' : '安装不会自动授予调用权限。'}</small>`
  $('#accept').textContent = remove ? '确认卸载' : starts ? '确认安装并启动' : '确认安装'
  $('#accept').onclick = () => run(async () => {
    dialog.close()
    notice.textContent = '正在校验并应用计划…'
    await send('apply', [plan.id])
    await refresh()
    notice.textContent = ''
  })
  dialog.showModal()
}

async function dispatch(action, id) {
  switch (action) {
    case 'page': page = id; render(); return
    case 'profile': {
      const name = $('input[name="profile"]:checked')?.value
      const extra = [...document.querySelectorAll('input[name="extra"]:checked')].map(item => item.value)
      return preview(['install', ...new Set([...state.profiles[name], ...extra])])
    }
    case 'plan': return preview(id.split(' '))
    case 'import': return $('#bundle').click()
    case 'export': {
      const file = new Blob([JSON.stringify(await send('logs'), null, 2)], { type: 'application/json' })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(file)
      link.download = 'unigateway-events.json'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
      return
    }
    default:
      await send(action, [id])
      await refresh()
  }
}

document.addEventListener('click', event => {
  const target = event.target.closest('[data-action]')
  if (target) run(() => dispatch(target.dataset.action, target.dataset.id))
})
document.addEventListener('change', event => {
  if (event.target.id === 'bundle' && event.target.files.length) run(async () => {
    await send('import', [], event.target.files[0])
    await refresh()
  })
})
document.addEventListener('submit', event => {
  event.preventDefault()
  const grant = Object.fromEntries([...new FormData(event.target)].filter(([, value]) => value))
  grant.permissions = state.routes.find(route => route.id === grant.operationId).permissions
  run(async () => {
    await send('grant', [grant])
    await refresh()
  })
})
$('#refresh').onclick = () => run(refresh)
$('#cancel').onclick = () => dialog.close()

run(async () => {
  if (location.hash) {
    token = location.hash.slice(1)
    history.replaceState(null, '', '/')
    token = (await send('session')).token
    sessionStorage.setItem('local-session', token)
  }
  await refresh()
})
