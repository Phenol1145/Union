import { buildWebviewCsp, escapeHtml } from './labHelpers'
import { svgIcon } from './icons'

/**
 * Build the UniLab Activity Bar sidebar webview HTML.
 * - Strict CSP with per-render cryptographic nonce
 * - Zero inline on* attributes
 * - Zero colored Unicode emojis
 * - 3-level visual hierarchy (L1 title / L2 section label / L3 body)
 */
export function buildSidebarHtml(
    nonce: string,
    cspSource = "'self'",
    title = 'UniLab',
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
    color: var(--vscode-sideBar-foreground, var(--vscode-foreground));
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
  }
  .sb-wrap {
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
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
  .sb-header-right { display: flex; align-items: center; gap: 4px; }
  .sb-status {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .sb-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--vscode-descriptionForeground);
  }
  .sb-status.ok .sb-dot { background: var(--vscode-testing-iconPassed, var(--vscode-charts-green)); }
  .sb-status.err .sb-dot { background: var(--vscode-errorForeground); }
  .sb-section { display: flex; flex-direction: column; gap: 8px; }
  .sb-sec-head {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: .04em;
    color: var(--vscode-descriptionForeground);
    margin: 0;
  }
  .sb-stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
  }
  .sb-stat { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .sb-stat-v { font-size: 13px; font-weight: 600; }
  .sb-stat-k { font-size: 12px; color: var(--vscode-descriptionForeground); }
  details.sb-details { font-size: 12px; color: var(--vscode-descriptionForeground); }
  details.sb-details summary { cursor: pointer; outline: none; }
  details.sb-details summary:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
  .sb-kv-grid {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 4px 12px;
    margin-top: 8px;
  }
  .sb-v {
    color: var(--vscode-foreground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sb-btn-col { display: flex; flex-direction: column; gap: 8px; }
  .sb-btn-row { display: flex; flex-wrap: wrap; gap: 4px; }
  button {
    cursor: pointer;
    border: 1px solid transparent;
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    padding: 4px 8px;
    border-radius: 2px;
    font-family: inherit;
    font-size: 12px;
  }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
  button.primary {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    width: 100%;
    padding: 6px 8px;
    font-size: 13px;
  }
  button.primary:hover { background: var(--vscode-button-hoverBackground); }
  button.link {
    background: transparent;
    color: var(--vscode-textLink-foreground);
    padding: 0 4px;
  }
  button.link:hover { color: var(--vscode-textLink-activeForeground); background: transparent; }
  button.icon {
    background: transparent;
    color: var(--vscode-icon-foreground, var(--vscode-foreground));
    padding: 4px;
    line-height: 0;
  }
  button.icon:hover { background: var(--vscode-toolbar-hoverBackground); }
  .sb-list { display: flex; flex-direction: column; }
  .sb-list-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    text-align: left;
    background: transparent;
    color: var(--vscode-foreground);
    padding: 4px 8px;
    margin: 0 -8px;
    width: calc(100% + 16px);
    font-size: 13px;
  }
  .sb-list-item:hover { background: var(--vscode-list-hoverBackground); }
  .sb-item-main {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sb-item-main.stopped { color: var(--vscode-descriptionForeground); }
  .sb-lang-badge {
    font-size: 10px;
    padding: 0 4px;
    border-radius: 2px;
    border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border));
    color: var(--vscode-descriptionForeground);
    flex-shrink: 0;
    margin-right: 4px;
  }
  .sb-item-left {
    display: inline-flex;
    align-items: center;
    min-width: 0;
    overflow: hidden;
  }
  .sb-item-meta {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    flex-shrink: 0;
    opacity: 0;
  }
  .sb-list-item:hover .sb-item-meta,
  .sb-list-item:focus-within .sb-item-meta,
  .sb-list-item:focus-visible .sb-item-meta { opacity: 1; }
  .sb-empty {
    color: var(--vscode-descriptionForeground);
    font-size: 12px;
  }
  .sb-error {
    color: var(--vscode-errorForeground);
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  [hidden] { display: none !important; }
  .ul-ico {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    fill: currentColor;
    vertical-align: -2px;
  }
  .ul-ico-sm {
    width: 12px;
    height: 12px;
  }
  .ul-btn-ico {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
  }
</style>
</head>
<body>
<div class="sb-wrap">
  <div class="sb-header">
    <span class="sb-title">UniLab</span>
    <span class="sb-header-right">
      <span id="sbConnStatus" class="sb-status"><span class="sb-dot"></span><span id="sbConnText">Connecting</span></span>
      <button id="btnSidebarRefresh" class="icon" type="button" title="Refresh" aria-label="Refresh">
        ${svgIcon('refresh')}
      </button>
    </span>
  </div>
  <div id="sbErrorBox" class="sb-error" hidden></div>

  <div class="sb-btn-col">
    <button id="btnOpenTraces" class="primary ul-btn-ico" type="button" data-open-tab="traces" title="Open workbench on Traces">${svgIcon('beaker')}<span>Open Workbench</span></button>
    <div class="sb-btn-row">
      <button id="btnOpenAnalytics" class="ul-btn-ico" type="button" data-open-tab="analytics">${svgIcon('analytics', 'ul-ico-sm')}<span>Analytics</span></button>
      <button id="btnOpenNotebook" class="ul-btn-ico" type="button" data-open-tab="notebook">${svgIcon('notebook', 'ul-ico-sm')}<span>Notebook</span></button>
      <button id="btnSidebarExport" class="ul-btn-ico" type="button" title="Export traces as .ipynb">${svgIcon('export', 'ul-ico-sm')}<span>Export</span></button>
      <button id="btnSidebarReset" class="ul-btn-ico" type="button" title="Reset the default IPython session">${svgIcon('reset', 'ul-ico-sm')}<span>Reset</span></button>
    </div>
  </div>

  <div class="sb-section">
    <div class="sb-stats">
      <div class="sb-stat"><span id="kvTraces" class="sb-stat-v">0</span><span class="sb-stat-k">Traces</span></div>
      <div class="sb-stat"><span id="kvSessions" class="sb-stat-v">0</span><span class="sb-stat-k">Sessions</span></div>
      <div class="sb-stat"><span id="kvNotebooks" class="sb-stat-v">0</span><span class="sb-stat-k">Notebooks</span></div>
    </div>
    <details class="sb-details">
      <summary>Runtime</summary>
      <div class="sb-kv-grid">
        <span>IPython</span><span id="kvIpython" class="sb-v">-</span>
        <span>nbformat</span><span id="kvNbformat" class="sb-v">-</span>
        <span>Backend</span><span id="kvBackendMode" class="sb-v">-</span>
      </div>
    </details>
  </div>

  <div class="sb-section">
    <h2 class="sb-sec-head">Kernels</h2>
    <div id="sbKernelsList" class="sb-list">
      <div class="sb-empty">No kernels configured.</div>
    </div>
  </div>

  <div class="sb-section">
    <h2 class="sb-sec-head">Recent Notebooks</h2>
    <div id="sbNotebooksList" class="sb-list">
      <div class="sb-empty">No notebooks.</div>
    </div>
  </div>

  <div class="sb-section">
    <h2 class="sb-sec-head">Sessions</h2>
    <div id="sbSessionsList" class="sb-list">
      <div class="sb-empty">No active sessions.</div>
    </div>
  </div>
</div>

<script nonce="${safeNonce}">
(function () {
  const vscode = acquireVsCodeApi();

  function post(type, payload) {
    vscode.postMessage(Object.assign({ type: type }, payload || {}));
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function basename(p) {
    const s = String(p || '');
    const parts = s.split(/[\\\\/]/);
    return parts[parts.length - 1] || s;
  }

  function relTime(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '';
    const diff = Math.max(0, Date.now() - ts) / 1000;
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    return Math.floor(diff / 86400) + 'd ago';
  }

  function fullTime(ts) {
    return typeof ts === 'number' && ts > 0 ? new Date(ts).toLocaleString() : '';
  }

  function emptyLine(container, text) {
    const empty = document.createElement('div');
    empty.className = 'sb-empty';
    empty.textContent = text;
    container.appendChild(empty);
  }

  function renderOverview(msg) {
    const connEl = document.getElementById('sbConnStatus');
    const errEl = document.getElementById('sbErrorBox');
    const connected = Boolean(msg && msg.connected);
    document.getElementById('sbConnText').textContent = connected ? 'Online' : 'Offline';
    connEl.className = 'sb-status ' + (connected ? 'ok' : 'err');
    connEl.title = (msg && msg.serverUrl) ? String(msg.serverUrl) : '';

    if (msg && msg.error) {
      errEl.hidden = false;
      errEl.textContent = String(msg.error);
      errEl.title = String(msg.error);
    } else {
      errEl.hidden = true;
      errEl.textContent = '';
      errEl.title = '';
    }

    const labHealth = msg && msg.labHealth ? msg.labHealth : null;
    const ptcHealth = msg && msg.ptcHealth ? msg.ptcHealth : null;
    const ipy = (labHealth && labHealth.ptc && labHealth.ptc.ipython) || (ptcHealth && ptcHealth.ipython) || null;
    const backendMode = (labHealth && labHealth.ptc && labHealth.ptc.backendMode) || (ptcHealth && ptcHealth.backendMode) || '-';
    const sessions = Array.isArray(msg && msg.sessions) ? msg.sessions : [];
    const notebooks = Array.isArray(msg && msg.notebooks) ? msg.notebooks : [];
    const kernels = Array.isArray(msg && msg.kernels) ? msg.kernels : [];

    // Kernels
    const kernelsContainer = document.getElementById('sbKernelsList');
    if (kernelsContainer) {
      clearNode(kernelsContainer);
      if (kernels.length === 0) {
        emptyLine(kernelsContainer, 'No kernels configured.');
      } else {
        for (const k of kernels) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'sb-list-item';
          const isEnabled = k.enabled !== false;
          const policyText = [
            isEnabled ? '' : '已禁用',
            k.persistentSession ? '持久' : '无状态',
            k.allowBash ? 'Bash 开' : 'Bash 关'
          ].filter(Boolean).join(' · ');
          btn.title = [k.name, k.language, k.command, isEnabled ? '已启用' : '已禁用', policyText].filter(Boolean).join('\\n');
          const left = document.createElement('span');
          left.className = 'sb-item-left';
          const langBadge = document.createElement('span');
          langBadge.className = 'sb-lang-badge';
          langBadge.textContent = k.language || 'python';
          const main = document.createElement('span');
          main.className = 'sb-item-main' + (isEnabled ? '' : ' stopped');
          main.textContent = k.name || k.id;
          left.appendChild(langBadge);
          left.appendChild(main);
          const meta = document.createElement('span');
          meta.className = 'sb-item-meta';
          meta.textContent = policyText;
          btn.appendChild(left);
          btn.appendChild(meta);
          btn.addEventListener('click', function () {
            post('openWorkbench', { tab: 'notebook', kernelId: k.id });
          });
          kernelsContainer.appendChild(btn);
        }
      }
    }

    document.getElementById('kvIpython').textContent = ipy && ipy.available
      ? (ipy.ipythonVersion || ipy.pythonVersion || 'ready')
      : 'unavailable';
    document.getElementById('kvNbformat').textContent = ipy && ipy.nbformatVersion ? String(ipy.nbformatVersion) : '-';
    document.getElementById('kvBackendMode').textContent = String(backendMode);
    document.getElementById('kvSessions').textContent = String(sessions.length);
    document.getElementById('kvTraces').textContent = labHealth ? String(labHealth.totalTraces || 0) : '0';
    document.getElementById('kvNotebooks').textContent = labHealth ? String(labHealth.notebookCount || notebooks.length) : String(notebooks.length);

    // Recent notebooks
    const nbContainer = document.getElementById('sbNotebooksList');
    clearNode(nbContainer);
    if (notebooks.length === 0) {
      emptyLine(nbContainer, 'No notebooks in workspace.');
    } else {
      for (const nb of notebooks.slice(0, 8)) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sb-list-item';
        const path = nb.relPath || nb.name || '';
        const when = fullTime(nb.mtimeMs);
        btn.title = path + (when ? '\\n' + when : '');
        const main = document.createElement('span');
        main.className = 'sb-item-main';
        main.textContent = basename(path) || 'notebook.ipynb';
        const meta = document.createElement('span');
        meta.className = 'sb-item-meta';
        meta.textContent = relTime(nb.mtimeMs) || (typeof nb.size === 'number' ? Math.max(1, Math.round(nb.size / 1024)) + ' KB' : '');
        btn.appendChild(main);
        btn.appendChild(meta);
        btn.addEventListener('click', function () {
          post('openWorkbench', { tab: 'notebook', relPath: nb.relPath });
        });
        nbContainer.appendChild(btn);
      }
    }

    // Active PTC sessions
    const sessContainer = document.getElementById('sbSessionsList');
    clearNode(sessContainer);
    if (sessions.length === 0) {
      emptyLine(sessContainer, 'No active sessions.');
    } else {
      for (const s of sessions) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sb-list-item';
        const when = fullTime(s.lastActiveMs);
        btn.title = [
          s.sessionId,
          s.kernelKind ? 'Kernel: ' + s.kernelKind : '',
          'In[' + (s.executionCount || 0) + '], ' + (s.variablesCount || 0) + ' vars',
          s.alive ? '' : 'Stopped',
          when ? 'Last active: ' + when : ''
        ].filter(Boolean).join('\\n');
        const main = document.createElement('span');
        main.className = 'sb-item-main' + (s.alive ? '' : ' stopped');
        main.textContent = s.sessionId;
        const meta = document.createElement('span');
        meta.className = 'sb-item-meta';
        meta.textContent = s.alive ? (relTime(s.lastActiveMs) || (s.variablesCount || 0) + ' vars') : 'stopped';
        btn.appendChild(main);
        btn.appendChild(meta);
        btn.addEventListener('click', function () {
          post('openWorkbench', { tab: 'notebook', sessionId: s.sessionId });
        });
        sessContainer.appendChild(btn);
      }
    }
  }

  document.getElementById('btnOpenTraces').addEventListener('click', function () {
    post('openWorkbench', { tab: 'traces' });
  });
  document.getElementById('btnOpenAnalytics').addEventListener('click', function () {
    post('openWorkbench', { tab: 'analytics' });
  });
  document.getElementById('btnOpenNotebook').addEventListener('click', function () {
    post('openWorkbench', { tab: 'notebook' });
  });
  document.getElementById('btnSidebarRefresh').addEventListener('click', function () {
    post('refresh');
  });
  document.getElementById('btnSidebarExport').addEventListener('click', function () {
    post('exportTracesNotebook');
  });
  document.getElementById('btnSidebarReset').addEventListener('click', function () {
    post('resetSession');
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
