import { buildWebviewCsp, escapeHtml } from './managerHelpers'
import { svgIcon } from './icons'

/**
 * Build the UniManager Activity Bar sidebar webview HTML.
 * - Strict CSP with per-render cryptographic nonce
 * - Zero inline on* attributes
 * - Zero colored Unicode emojis
 * - 3-level type hierarchy (L1 title / L2 section / L3 body), --vscode-* theme vars only
 */
export function buildSidebarHtml(
    nonce: string,
    cspSource = "'self'",
    title = 'UniManager',
): string {
    const safeNonce = escapeHtml(nonce)
    const safeTitle = escapeHtml(title)
    const csp = buildWebviewCsp(cspSource, nonce)

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<title>${safeTitle}</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--vscode-sideBar-background);
    color: var(--vscode-foreground);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
  }
  .sb-wrap {
    padding: 8px 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .sb-top-bar {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .sb-top-bar select {
    flex: 1 1 auto;
    min-width: 0;
    padding: 3px 6px;
    font-size: 12px;
  }
  .sb-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--vscode-descriptionForeground);
  }
  .sb-dot.ok { background: var(--vscode-testing-iconPassed, var(--vscode-charts-green)); }
  .sb-dot.err { background: var(--vscode-errorForeground); }
  .sb-dot.warn { background: var(--vscode-editorWarning-foreground); }
  .sb-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
  }
  .sb-cycle-box.hidden { display: none; }
  .sb-sublinks {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .sb-sublinks button {
    flex: 1 1 0;
    background: transparent;
    color: var(--vscode-descriptionForeground);
    padding: 3px 4px;
    font-size: 11px;
  }
  .sb-sublinks button:hover {
    background: var(--vscode-list-hoverBackground);
    color: var(--vscode-foreground);
  }
  /* L1 */
  .sb-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .sb-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--vscode-foreground);
  }
  .sb-pill-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .sb-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }
  .sb-pill::before {
    content: '';
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--vscode-descriptionForeground);
  }
  .sb-pill.ok::before { background: var(--vscode-testing-iconPassed, var(--vscode-charts-green)); }
  .sb-pill.err::before { background: var(--vscode-errorForeground); }
  .sb-pill.warn::before { background: var(--vscode-editorWarning-foreground); }
  .sb-pill.hidden { display: none; }
  .sb-section {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  /* L2 */
  .sb-sec-head {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: .04em;
    color: var(--vscode-descriptionForeground);
    margin: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 20px;
  }
  .sb-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  select, input, textarea {
    width: 100%;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 2px;
    padding: 4px 8px;
    font-family: inherit;
    font-size: 13px;
  }
  select:focus, input:focus, textarea:focus, button:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: -1px;
  }
  button {
    cursor: pointer;
    border: 1px solid transparent;
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    padding: 4px 12px;
    border-radius: 2px;
    font-family: inherit;
    font-size: 13px;
    text-align: center;
  }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button.primary {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
  }
  button.primary:hover { background: var(--vscode-button-hoverBackground); }
  button.compact { padding: 2px 8px; font-size: 12px; }
  button.icon {
    background: transparent;
    color: var(--vscode-icon-foreground, var(--vscode-foreground));
    padding: 2px 4px;
    line-height: 0;
  }
  button.icon:hover { background: var(--vscode-toolbar-hoverBackground); }
  button.icon svg { width: 16px; height: 16px; fill: currentColor; }
  button.wide { width: 100%; }
  .sb-tab-grid {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    gap: 4px;
  }
  .sb-tab-grid .primary { grid-column: 1 / -1; }
  .sb-cycle-name {
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sb-progress-track {
    width: 100%;
    height: 4px;
    border-radius: 2px;
    background: color-mix(in srgb, var(--vscode-foreground) 12%, transparent);
    overflow: hidden;
  }
  .sb-progress-fill {
    height: 100%;
    background: var(--vscode-button-background);
    width: 0%;
    transition: width 0.2s ease;
  }
  .sb-stats {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }
  .sb-stats b { font-weight: 600; color: var(--vscode-foreground); }
  .sb-form {
    display: none;
    flex-direction: column;
    gap: 8px;
  }
  .sb-form.open { display: flex; }
  .sb-btn-row {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .sb-error {
    color: var(--vscode-errorForeground);
    font-size: 12px;
    word-break: break-word;
    display: none;
  }
  .sb-meta {
    font-size: 12px;
    font-weight: 400;
    text-transform: none;
    letter-spacing: 0;
    color: var(--vscode-descriptionForeground);
  }
  .sb-profile-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    min-height: 24px;
  }
  .sb-profile-row.hidden { display: none; }
  .sb-profile-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: transparent;
    color: var(--vscode-descriptionForeground);
    padding: 2px 4px;
    font-size: 12px;
    min-width: 0;
    flex: 1 1 auto;
    text-align: left;
    overflow: hidden;
  }
  .sb-profile-btn:hover {
    background: var(--vscode-list-hoverBackground);
    color: var(--vscode-foreground);
  }
  .sb-profile-btn svg {
    width: 14px;
    height: 14px;
    fill: currentColor;
    flex-shrink: 0;
  }
  .sb-profile-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sb-folder-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .sb-folder-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    border-radius: 2px;
    padding: 2px 4px;
  }
  .sb-folder-item:hover {
    background: var(--vscode-list-hoverBackground);
  }
  .sb-folder-open {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: transparent;
    color: var(--vscode-foreground);
    padding: 2px 0;
    font-size: 12px;
    min-width: 0;
    flex: 1 1 auto;
    text-align: left;
  }
  .sb-folder-open:hover {
    background: transparent;
  }
  .sb-folder-open svg {
    width: 14px;
    height: 14px;
    fill: currentColor;
    color: var(--vscode-descriptionForeground);
    flex-shrink: 0;
  }
  .sb-folder-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sb-folder-unlink {
    opacity: 0;
    transition: opacity .1s;
    flex-shrink: 0;
  }
  .sb-folder-item:hover .sb-folder-unlink,
  .sb-folder-item:focus-within .sb-folder-unlink {
    opacity: 1;
  }
  .sb-empty {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }
  .um-ico {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    fill: currentColor;
    vertical-align: -2px;
  }
  .um-ico-sm {
    width: 12px;
    height: 12px;
  }
  .um-btn-ico {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
  }
</style>
</head>
<body>
<div class="sb-wrap">
  <div class="sb-section">
    <div class="sb-top-bar">
      <span id="sbConnStatus" class="sb-dot" title="Connecting"></span>
      <span id="sbPlaneBadge" class="sb-pill hidden" title="Plane bridge">Plane</span>
      <select id="sbProjectSelect" aria-label="Select UniManager project">
        <option value="">No projects</option>
      </select>
      <span id="kvSbProjects" class="sb-sr-only">0</span>
      <button id="btnSbToggleNewProject" class="icon" type="button" title="New project" aria-label="New project">${svgIcon('folder-add')}</button>
      <span id="sbProfileRow" class="sb-pill-row hidden">
        <button id="btnSbOpenProfile" class="icon" type="button" title="打开项目档案 (.umpp)" aria-label="打开项目档案">
          ${svgIcon('file-code')}
          <span id="sbProfileName" class="sb-sr-only">.umpp</span>
        </button>
        <button id="btnSbSyncProfile" class="icon" type="button" title="同步 .umpp 档案" aria-label="同步 .umpp 档案">
          ${svgIcon('sync')}
        </button>
      </span>
      <button id="btnSbRefresh" class="icon" type="button" title="Refresh" aria-label="Refresh">${svgIcon('refresh')}</button>
    </div>
    <div id="sbNewProjectForm" class="sb-form">
      <input id="sbNewProjKey" type="text" placeholder="Key, e.g. UNI" />
      <input id="sbNewProjName" type="text" placeholder="Name" />
      <input id="sbNewProjDesc" type="text" placeholder="Description (optional)" />
      <div class="sb-btn-row">
        <button id="btnSbCreateProject" class="compact" type="button">Create</button>
        <button id="btnSbCancelProject" class="compact" type="button">Cancel</button>
      </div>
    </div>
    <div id="sbErrorBox" class="sb-error"></div>
    <button id="btnOpenKanban" class="primary um-btn-ico" type="button" data-open-tab="kanban">${svgIcon('board')}<span>Open Board</span></button>
    <div class="sb-sublinks">
      <button id="btnOpenList" class="um-btn-ico" type="button" data-open-tab="list">${svgIcon('list', 'um-ico-sm')}<span>List</span></button>
      <button id="btnOpenCycles" class="um-btn-ico" type="button" data-open-tab="cycles">${svgIcon('cycle', 'um-ico-sm')}<span>Cycles</span></button>
      <button id="btnOpenRoadmap" class="um-btn-ico" type="button" data-open-tab="roadmap">${svgIcon('roadmap', 'um-ico-sm')}<span>Roadmap</span></button>
    </div>
    <div id="sbCycleBox" class="sb-cycle-box hidden">
      <div class="sb-sec-head">
        <span id="sbCycleName" class="sb-cycle-name">No active cycle</span>
        <span id="sbCyclePointsText" class="sb-meta">0 / 0 pts</span>
      </div>
      <div class="sb-progress-track">
        <div id="sbCycleProgressBar" class="sb-progress-fill"></div>
      </div>
    </div>
    <div class="sb-stats">
      <b id="kvSbIssues">0</b> issues &middot; <b id="kvSbModules">0</b> modules &middot; <b id="kvSbMilestones">0</b> milestones
    </div>
  </div>

  <div id="sbFoldersSection" class="sb-section">
    <div class="sb-sec-head">
      <span>关联文件夹 <span id="kvSbFolders" class="sb-meta">0</span></span>
      <button id="btnSbLinkFolder" class="icon" type="button" title="引用 UniStorage Workspace 文件夹" aria-label="引用 UniStorage Workspace 文件夹">${svgIcon('folder-link')}</button>
    </div>
    <div id="sbFolderList" class="sb-folder-list">
      <div class="sb-empty">未关联文件夹</div>
    </div>
  </div>

  <div class="sb-section">
    <div class="sb-sec-head">
      <span>Actions</span>
    </div>
    <div class="sb-btn-row">
      <button id="btnSbToggleNewIssue" class="compact um-btn-ico" type="button">${svgIcon('add', 'um-ico-sm')}<span>New Issue</span></button>
      <button id="btnSbBakeReport" class="compact um-btn-ico" type="button" title="Bake a status report into the product folder">${svgIcon('package', 'um-ico-sm')}<span>Bake Report</span></button>
    </div>
    <div id="sbNewIssueForm" class="sb-form">
      <input id="sbNewIssueTitle" type="text" placeholder="Issue title" />
      <select id="sbNewIssueType" aria-label="Issue type" title="Issue type">
        <option value="task" selected>Task</option>
        <option value="epic">Epic</option>
        <option value="story">Story</option>
        <option value="bug">Bug</option>
      </select>
      <select id="sbNewIssuePriority" aria-label="Priority" title="Priority">
        <option value="medium">Medium</option>
        <option value="urgent">Urgent</option>
        <option value="high">High</option>
        <option value="low">Low</option>
        <option value="none">No priority</option>
      </select>
      <div class="sb-btn-row">
        <button id="btnSbCreateIssue" class="compact" type="button">Create</button>
        <button id="btnSbCancelIssue" class="compact" type="button">Cancel</button>
      </div>
    </div>
  </div>
</div>

<script nonce="${safeNonce}">
(function () {
  const vscode = acquireVsCodeApi();
  const SVG_NS = 'http://www.w3.org/2000/svg';
  let currentProjectKey = '';
  let currentProjectId = '';

  function post(type, payload) {
    vscode.postMessage(Object.assign({ type: type }, payload || {}));
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function makeIconSvg(pathD) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', pathD);
    svg.appendChild(p);
    return svg;
  }

  function basename(raw) {
    if (!raw) return '';
    const cleaned = String(raw).replace(/[\\\\/]+$/, '');
    const parts = cleaned.split(/[\\\\/]/);
    return parts[parts.length - 1] || cleaned;
  }

  function renderProfileAndFolders(msg) {
    const profileRow = document.getElementById('sbProfileRow');
    const profileName = document.getElementById('sbProfileName');
    const openBtn = document.getElementById('btnSbOpenProfile');
    const folderList = document.getElementById('sbFolderList');
    const folderCount = document.getElementById('kvSbFolders');
    const hasProject = Boolean(currentProjectKey);

    profileRow.classList.toggle('hidden', !hasProject);
    const filePath = (msg && msg.activeProfilePath) ? String(msg.activeProfilePath) : '';
    profileName.textContent = basename(filePath) || (currentProjectKey ? (currentProjectKey + '.umpp') : '.umpp 档案');
    openBtn.title = filePath ? ('打开项目档案: ' + filePath) : '打开项目档案 (.umpp)';

    const folders = Array.isArray(msg && msg.workspaceFolders) ? msg.workspaceFolders : [];
    folderCount.textContent = String(folders.length);
    clearNode(folderList);
    if (folders.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sb-empty';
      empty.textContent = hasProject ? '未关联文件夹' : '请先选择项目';
      folderList.appendChild(empty);
      return;
    }

    for (const f of folders) {
      const row = document.createElement('div');
      row.className = 'sb-folder-item';

      const openFolderBtn = document.createElement('button');
      openFolderBtn.type = 'button';
      openFolderBtn.className = 'sb-folder-open';
      const tipParts = [f.physicalId || ''];
      if (f.absPath) tipParts.push(f.absPath);
      openFolderBtn.title = tipParts.filter(Boolean).join(String.fromCharCode(10));
      openFolderBtn.appendChild(makeIconSvg('M1.5 3h4.3l1.2 1.5h7.5v8.5h-13V3zm1 1v8h11V5.5H6.5L5.3 4H2.5z'));
      const labelSpan = document.createElement('span');
      labelSpan.className = 'sb-folder-label';
      labelSpan.textContent = f.label || basename(f.absPath || f.relPath) || f.physicalId;
      openFolderBtn.appendChild(labelSpan);
      openFolderBtn.addEventListener('click', function () {
        post('openWorkspaceFolder', {
          physicalId: f.physicalId,
          absPath: f.absPath || '',
          label: f.label || ''
        });
      });

      const unlinkBtn = document.createElement('button');
      unlinkBtn.type = 'button';
      unlinkBtn.className = 'icon sb-folder-unlink';
      unlinkBtn.title = '取消关联';
      unlinkBtn.setAttribute('aria-label', '取消关联');
      unlinkBtn.appendChild(makeIconSvg('M8 7.3l3.6-3.7.7.7L8.7 8l3.6 3.6-.7.7L8 8.7l-3.6 3.6-.7-.7L7.3 8 3.7 4.4l.7-.7z'));
      unlinkBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        post('unlinkWorkspaceFolder', {
          projectId: currentProjectId,
          projectKey: currentProjectKey,
          physicalId: f.physicalId
        });
      });

      row.appendChild(openFolderBtn);
      row.appendChild(unlinkBtn);
      folderList.appendChild(row);
    }
  }

  function renderOverview(msg) {
    const connEl = document.getElementById('sbConnStatus');
    const planeEl = document.getElementById('sbPlaneBadge');
    const errEl = document.getElementById('sbErrorBox');
    const connected = Boolean(msg && msg.connected);
    connEl.textContent = '';
    connEl.className = 'sb-dot ' + (connected ? 'ok' : 'err');
    connEl.title = (connected ? 'Online' : 'Offline') + ((msg && msg.serverUrl) ? (' - ' + String(msg.serverUrl)) : '');

    const plane = msg && msg.planeStatus ? msg.planeStatus : null;
    if (plane && plane.configured) {
      planeEl.textContent = 'Plane';
      planeEl.title = plane.online === false ? 'Plane bridge offline' : 'Plane bridge connected';
      planeEl.className = 'sb-pill ' + (plane.online === false ? 'warn' : 'ok');
    } else {
      planeEl.textContent = 'Plane';
      planeEl.title = 'Local mode';
      planeEl.className = 'sb-pill hidden';
    }

    if (msg && msg.error) {
      errEl.style.display = 'block';
      errEl.textContent = String(msg.error);
    } else {
      errEl.style.display = 'none';
      errEl.textContent = '';
    }

    const projects = Array.isArray(msg && msg.projects) ? msg.projects : [];
    currentProjectKey = (msg && msg.activeProjectKey) ? String(msg.activeProjectKey) : (projects[0] ? projects[0].key : '');
    const activeProj = projects.find(function (p) { return p.key === currentProjectKey; }) || null;
    currentProjectId = (msg && msg.activeProjectId) ? String(msg.activeProjectId) : (activeProj ? activeProj.id : '');

    const sel = document.getElementById('sbProjectSelect');
    clearNode(sel);
    if (projects.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No projects';
      sel.appendChild(opt);
    } else {
      for (const p of projects) {
        const opt = document.createElement('option');
        opt.value = p.key;
        opt.textContent = p.name + ' (' + p.key + ')';
        if (p.key === currentProjectKey) opt.selected = true;
        sel.appendChild(opt);
      }
    }

    const cycle = msg && msg.activeCycle ? msg.activeCycle : null;
    const pts = (msg && msg.activeCyclePoints) ? msg.activeCyclePoints : { total: 0, completed: 0 };
    const totalPts = Number(pts.total || 0);
    const donePts = Number(pts.completed || 0);
    const pct = totalPts > 0 ? Math.min(100, Math.round((donePts / totalPts) * 100)) : 0;

    const cycleBox = document.getElementById('sbCycleBox');
    const cycleEl = document.getElementById('sbCycleName');
    if (cycleBox) cycleBox.classList.toggle('hidden', !cycle);
    cycleEl.textContent = cycle ? cycle.name : 'No active cycle';
    cycleEl.title = cycle ? (cycle.name + ' - ' + cycle.status) : '';
    document.getElementById('sbCyclePointsText').textContent = donePts + ' / ' + totalPts + ' pts';
    document.getElementById('sbCycleProgressBar').style.width = pct + '%';

    document.getElementById('kvSbIssues').textContent = String((msg && msg.issuesCount) || 0);
    document.getElementById('kvSbModules').textContent = String((msg && msg.modulesCount) || 0);
    document.getElementById('kvSbMilestones').textContent = String((msg && msg.milestonesCount) || 0);
    document.getElementById('kvSbProjects').textContent = String(projects.length);

    renderProfileAndFolders(msg);
  }

  document.getElementById('sbProjectSelect').addEventListener('change', function (e) {
    const key = e.target.value;
    if (key) {
      currentProjectKey = key;
      post('selectProject', { projectKey: key });
    }
  });

  document.getElementById('btnSbToggleNewProject').addEventListener('click', function () {
    document.getElementById('sbNewProjectForm').classList.toggle('open');
  });
  document.getElementById('btnSbCancelProject').addEventListener('click', function () {
    document.getElementById('sbNewProjectForm').classList.remove('open');
  });
  document.getElementById('btnSbCreateProject').addEventListener('click', function () {
    const key = document.getElementById('sbNewProjKey').value.trim().toUpperCase();
    const name = document.getElementById('sbNewProjName').value.trim();
    const description = document.getElementById('sbNewProjDesc').value.trim();
    if (!key || !name) return;
    post('createProject', { key: key, name: name, description: description });
    document.getElementById('sbNewProjKey').value = '';
    document.getElementById('sbNewProjName').value = '';
    document.getElementById('sbNewProjDesc').value = '';
    document.getElementById('sbNewProjectForm').classList.remove('open');
  });

  document.getElementById('btnSbToggleNewIssue').addEventListener('click', function () {
    const form = document.getElementById('sbNewIssueForm');
    const opened = form.classList.toggle('open');
    if (opened) document.getElementById('sbNewIssueTitle').focus();
  });
  document.getElementById('btnSbCancelIssue').addEventListener('click', function () {
    document.getElementById('sbNewIssueForm').classList.remove('open');
  });
  function submitSbCreateIssue() {
    const title = document.getElementById('sbNewIssueTitle').value.trim();
    const issueType = document.getElementById('sbNewIssueType').value || 'task';
    const priority = document.getElementById('sbNewIssuePriority').value;
    if (!title) return;
    post('createIssue', {
      projectKey: currentProjectKey,
      title: title,
      issueType: issueType,
      priority: priority,
      stateGroup: 'unstarted',
      stateName: 'Todo'
    });
    document.getElementById('sbNewIssueTitle').value = '';
    document.getElementById('sbNewIssueType').value = 'task';
    document.getElementById('sbNewIssueForm').classList.remove('open');
  }
  document.getElementById('btnSbCreateIssue').addEventListener('click', submitSbCreateIssue);
  document.getElementById('sbNewIssueTitle').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      submitSbCreateIssue();
    } else if (e.key === 'Escape') {
      document.getElementById('sbNewIssueForm').classList.remove('open');
    }
  });

  document.getElementById('btnOpenKanban').addEventListener('click', function () {
    post('openWorkbench', { tab: 'kanban', projectKey: currentProjectKey });
  });
  document.getElementById('btnOpenList').addEventListener('click', function () {
    post('openWorkbench', { tab: 'list', projectKey: currentProjectKey });
  });
  document.getElementById('btnOpenCycles').addEventListener('click', function () {
    post('openWorkbench', { tab: 'cycles', projectKey: currentProjectKey });
  });
  document.getElementById('btnOpenRoadmap').addEventListener('click', function () {
    post('openWorkbench', { tab: 'roadmap', projectKey: currentProjectKey });
  });
  document.getElementById('btnSbBakeReport').addEventListener('click', function () {
    post('bakeProduct', { projectKey: currentProjectKey, kind: 'report' });
  });
  document.getElementById('btnSbRefresh').addEventListener('click', function () {
    post('refresh');
  });
  document.getElementById('btnSbOpenProfile').addEventListener('click', function () {
    post('openProfileFile', { projectId: currentProjectId, projectKey: currentProjectKey });
  });
  document.getElementById('btnSbSyncProfile').addEventListener('click', function () {
    post('syncProfileFile', { projectId: currentProjectId, projectKey: currentProjectKey });
  });
  document.getElementById('btnSbLinkFolder').addEventListener('click', function () {
    post('linkWorkspaceFolder', { projectId: currentProjectId, projectKey: currentProjectKey });
  });

  window.addEventListener('message', function (event) {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'overview') {
      renderOverview(msg);
    }
  });

  post('ready');
})();
</script>
</body>
</html>`
}
