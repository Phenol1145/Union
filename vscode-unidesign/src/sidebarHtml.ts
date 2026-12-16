import { buildWebviewCsp, escapeHtml } from './designHelpers'

const ICON_NEW_FILE = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><path d="M9.5 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5z"/><path d="M9.5 1.5V5H13"/><path d="M8 7.5v4M6 9.5h4"/></svg>'
const ICON_NEW_BOARD = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1"/><path d="M8 6v4M6 8h4"/></svg>'
const ICON_BAKE = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><path d="M8 2v8M5 7l3 3 3-3"/><path d="M2.5 11v2.5h11V11"/></svg>'
const ICON_REFRESH = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M13 2.5v2.5h-2.5"/></svg>'

/**
 * Build the UniDesign Activity Bar sidebar webview HTML.
 * - Strict CSP with per-render cryptographic nonce
 * - Zero inline on* attributes
 * - Zero colored Unicode emojis
 */
export function buildSidebarHtml(
    nonce: string,
    cspSource = "'self'",
    title = 'UniDesign',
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
  .sb-header-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .sb-status {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    margin-right: 4px;
  }
  .sb-status.err { color: var(--vscode-errorForeground); }
  .sb-status.warn { color: var(--vscode-editorWarning-foreground); }
  .sb-status.hidden { display: none; }
  /* L2 */
  .sb-sec-head {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: .04em;
    color: var(--vscode-descriptionForeground);
    margin: 0 0 8px 0;
  }
  .sb-summary {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    margin-top: 8px;
  }
  .sb-summary b { font-weight: 600; color: var(--vscode-foreground); }
  .sb-nav {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .sb-nav-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  button {
    cursor: pointer;
    border: 1px solid transparent;
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    padding: 4px 8px;
    border-radius: 2px;
    font-family: inherit;
    font-size: 13px;
    line-height: 18px;
    text-align: center;
  }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
  button.primary {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
  }
  button.primary:hover { background: var(--vscode-button-hoverBackground); }
  button.icon {
    background: transparent;
    color: var(--vscode-icon-foreground, var(--vscode-foreground));
    padding: 4px;
    line-height: 0;
  }
  button.icon:hover { background: var(--vscode-toolbar-hoverBackground); }
  .sb-tree {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .sb-file-node { display: flex; flex-direction: column; }
  .sb-page-label {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    margin: 4px 0 0 12px;
  }
  .sb-list-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    text-align: left;
    background: transparent;
    color: var(--vscode-foreground);
    padding: 2px 8px 2px 20px;
    border-radius: 2px;
  }
  .sb-list-item.file { padding-left: 4px; font-weight: 600; }
  .sb-list-item:hover { background: var(--vscode-list-hoverBackground); }
  .sb-item-main {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sb-item-meta {
    font-size: 12px;
    font-weight: 400;
    color: var(--vscode-descriptionForeground);
    flex-shrink: 0;
    visibility: hidden;
  }
  .sb-list-item:hover .sb-item-meta,
  .sb-list-item:focus-visible .sb-item-meta { visibility: visible; }
  .sb-hidden { display: none; }
  .sb-empty {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    color: var(--vscode-descriptionForeground);
    font-size: 12px;
  }
  .sb-empty.inline { padding-left: 20px; }
  .sb-error {
    color: var(--vscode-errorForeground);
    font-size: 12px;
    word-break: break-word;
    margin-top: 8px;
  }
  details.sb-details { font-size: 12px; color: var(--vscode-descriptionForeground); }
  details.sb-details summary { cursor: pointer; }
  .sb-kv-grid {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 4px 12px;
    margin-top: 8px;
  }
  .sb-v { color: var(--vscode-foreground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
</head>
<body>
<div class="sb-wrap">
  <div class="sb-header">
    <span class="sb-title">UniDesign</span>
    <div class="sb-header-actions">
      <span id="sbConnStatus" class="sb-status">Connecting</span>
      <button id="btnNewFile" type="button" class="icon" title="New file" aria-label="New file">${ICON_NEW_FILE}</button>
      <button id="btnNewBoard" type="button" class="icon" title="New board" aria-label="New board">${ICON_NEW_BOARD}</button>
      <button id="btnQuickBake" type="button" class="icon" title="Bake to productRoot" aria-label="Bake to productRoot">${ICON_BAKE}</button>
      <button id="btnSidebarRefresh" type="button" class="icon" title="Refresh" aria-label="Refresh">${ICON_REFRESH}</button>
    </div>
  </div>

  <div>
    <div class="sb-nav">
      <button id="btnOpenCanvas" class="primary" type="button">Open Canvas</button>
      <div class="sb-nav-row">
        <button id="btnOpenTokens" type="button">Tokens</button>
        <button id="btnOpenComponents" type="button">Components</button>
      </div>
    </div>
    <div class="sb-summary">
      <b id="kvFiles">0</b> files · <b id="kvBoards">0</b> boards · <b id="kvTokenSets">0</b> token sets · <b id="kvComponents">0</b> components
    </div>
    <div id="sbErrorBox" class="sb-error" style="display:none;"></div>
  </div>

  <div>
    <div class="sb-sec-head">Files<span id="sbTreeCount" class="sb-hidden">0</span></div>
    <div id="sbTreeContainer" class="sb-tree">
      <div class="sb-empty">Loading…</div>
    </div>
  </div>

  <details class="sb-details">
    <summary>Details</summary>
    <div class="sb-kv-grid">
      <span>Server</span><span id="sbServerUrl" class="sb-v">-</span>
      <span>Penpot</span><span id="sbPenpotStatus" class="sb-v">-</span>
      <span>Pages</span><span id="kvPages" class="sb-v">0</span>
      <span>Materials</span><span id="kvMaterials" class="sb-v">0</span>
    </div>
  </details>
</div>

<script nonce="${safeNonce}">
(function () {
  const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage: function () {} };

  function showSidebarError(msg) {
    const errEl = document.getElementById('sbErrorBox');
    if (!errEl) return;
    errEl.style.display = 'block';
    errEl.textContent = String(msg || 'Unknown sidebar error');
  }

  window.addEventListener('error', function (ev) {
    const detail = (ev && (ev.message || (ev.error && ev.error.message))) || 'Unexpected error';
    showSidebarError('Client error: ' + detail);
  });

  window.addEventListener('unhandledrejection', function (ev) {
    const reason = ev && ev.reason;
    const detail = (reason && reason.message) ? reason.message : String(reason || 'Unhandled rejection');
    showSidebarError('Client error: ' + detail);
  });

  function post(type, payload) {
    vscode.postMessage(Object.assign({ type: type }, payload || {}));
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function renderOverview(msg) {
    const connEl = document.getElementById('sbConnStatus');
    const penpotEl = document.getElementById('sbPenpotStatus');
    const errEl = document.getElementById('sbErrorBox');
    const connected = Boolean(msg && msg.connected);

    connEl.textContent = connected ? 'Online' : 'Offline';
    connEl.className = 'sb-status ' + (connected ? 'hidden' : 'err');
    connEl.title = (msg && msg.serverUrl) ? String(msg.serverUrl) : '';
    document.getElementById('sbServerUrl').textContent = (msg && msg.serverUrl) ? String(msg.serverUrl) : '-';

    const penpot = msg && msg.penpotStatus ? msg.penpotStatus : null;
    if (!penpot || !penpot.configured) {
      penpotEl.textContent = 'Local only';
    } else if (penpot.reachability === 'reachable') {
      penpotEl.textContent = 'Live';
    } else if (penpot.reachability === 'auth_error') {
      penpotEl.textContent = 'Auth error';
    } else {
      penpotEl.textContent = 'Unreachable';
    }

    if (msg && msg.error) {
      errEl.style.display = 'block';
      errEl.textContent = String(msg.error);
    } else {
      errEl.style.display = 'none';
      errEl.textContent = '';
    }

    const files = Array.isArray(msg && msg.files) ? msg.files : [];
    const pagesByFile = (msg && msg.pagesByFile) || {};
    const boardsByFile = (msg && msg.boardsByFile) || {};
    const tokenSets = Array.isArray(msg && msg.tokenSets) ? msg.tokenSets : [];
    const components = Array.isArray(msg && msg.components) ? msg.components : [];
    const imgMats = Array.isArray(msg && msg.imageMaterials) ? msg.imageMaterials : [];
    const fontMats = Array.isArray(msg && msg.fontMaterials) ? msg.fontMaterials : [];

    const counts = (msg && msg.health && msg.health.counts) || (msg && msg.info && msg.info.counts) || null;
    const totalPages = counts ? counts.pages : Object.values(pagesByFile).reduce(function (acc, arr) { return acc + (Array.isArray(arr) ? arr.length : 0); }, 0);
    const totalBoards = counts ? counts.boards : Object.values(boardsByFile).reduce(function (acc, arr) { return acc + (Array.isArray(arr) ? arr.length : 0); }, 0);

    document.getElementById('kvFiles').textContent = String(counts ? counts.files : files.length);
    document.getElementById('kvPages').textContent = String(totalPages);
    document.getElementById('kvBoards').textContent = String(totalBoards);
    document.getElementById('kvTokenSets').textContent = String(counts ? counts.tokenSets : tokenSets.length);
    document.getElementById('kvComponents').textContent = String(counts ? counts.components : components.length);
    document.getElementById('kvMaterials').textContent = String(imgMats.length + fontMats.length);

    const treeContainer = document.getElementById('sbTreeContainer');
    document.getElementById('sbTreeCount').textContent = String(files.length);
    clearNode(treeContainer);

    // Exactly one primary button per view: the empty-state CTA takes over when there are no files.
    document.getElementById('btnOpenCanvas').className = files.length === 0 ? '' : 'primary';

    if (files.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sb-empty';
      const line = document.createElement('span');
      line.textContent = 'No design files yet.';
      const cta = document.createElement('button');
      cta.type = 'button';
      cta.className = 'primary';
      cta.textContent = 'New File';
      cta.addEventListener('click', function () { post('createFile'); });
      empty.appendChild(line);
      empty.appendChild(cta);
      treeContainer.appendChild(empty);
      return;
    }

    for (const file of files) {
      const card = document.createElement('div');
      card.className = 'sb-file-node';

      const titleBtn = document.createElement('button');
      titleBtn.type = 'button';
      titleBtn.className = 'sb-list-item file';
      titleBtn.title = 'Open ' + (file.name || 'file') + ' in Canvas';
      const titleSpan = document.createElement('span');
      titleSpan.className = 'sb-item-main';
      titleSpan.textContent = file.name || 'Untitled';
      titleBtn.appendChild(titleSpan);
      if (file.syncMode && file.syncMode !== 'local') {
        const modeSpan = document.createElement('span');
        modeSpan.className = 'sb-item-meta';
        modeSpan.textContent = file.syncMode;
        titleBtn.appendChild(modeSpan);
      }
      titleBtn.addEventListener('click', function () {
        post('openStudio', { tab: 'canvas', fileId: file.id });
      });
      card.appendChild(titleBtn);

      const pages = Array.isArray(pagesByFile[file.id]) ? pagesByFile[file.id] : [];
      const boards = Array.isArray(boardsByFile[file.id]) ? boardsByFile[file.id] : [];

      if (pages.length === 0 && boards.length === 0) {
        const emptyBoards = document.createElement('div');
        emptyBoards.className = 'sb-empty inline';
        emptyBoards.textContent = 'No boards';
        card.appendChild(emptyBoards);
      } else if (pages.length <= 1) {
        // Single-page files: skip the redundant page label.
        for (const b of boards) {
          card.appendChild(makeBoardButton(file.id, b.pageId, b));
        }
      } else {
        for (const p of pages) {
          const pLabel = document.createElement('div');
          pLabel.className = 'sb-page-label';
          pLabel.textContent = p.name || 'Page';
          card.appendChild(pLabel);

          const pBoards = boards.filter(function (b) { return b.pageId === p.id; });
          for (const b of pBoards) {
            card.appendChild(makeBoardButton(file.id, p.id, b));
          }
        }
      }
      treeContainer.appendChild(card);
    }
  }

  function makeBoardButton(fileId, pageId, board) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sb-list-item';
    btn.title = (board.name || 'Board') + ' (' + (board.width || 0) + ' x ' + (board.height || 0) + ')';
    const main = document.createElement('span');
    main.className = 'sb-item-main';
    main.textContent = board.name || 'Board';
    const meta = document.createElement('span');
    meta.className = 'sb-item-meta';
    meta.textContent = (board.width || 0) + ' x ' + (board.height || 0);
    btn.appendChild(main);
    btn.appendChild(meta);
    btn.addEventListener('click', function () {
      post('openStudio', { tab: 'canvas', fileId: fileId, pageId: pageId, boardId: board.id });
    });
    return btn;
  }

  function init() {
    document.getElementById('btnOpenCanvas').addEventListener('click', function () {
      post('openStudio', { tab: 'canvas' });
    });
    document.getElementById('btnOpenTokens').addEventListener('click', function () {
      post('openStudio', { tab: 'tokens' });
    });
    document.getElementById('btnOpenComponents').addEventListener('click', function () {
      post('openStudio', { tab: 'components' });
    });
    document.getElementById('btnNewFile').addEventListener('click', function () {
      post('createFile');
    });
    document.getElementById('btnNewBoard').addEventListener('click', function () {
      post('createBoard');
    });
    document.getElementById('btnQuickBake').addEventListener('click', function () {
      post('bakeProduct');
    });
    document.getElementById('btnSidebarRefresh').addEventListener('click', function () {
      post('refresh');
    });

    window.addEventListener('message', function (event) {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'overview') {
        renderOverview(msg);
      }
    });

    post('ready');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
</script>
</body>
</html>`
}
