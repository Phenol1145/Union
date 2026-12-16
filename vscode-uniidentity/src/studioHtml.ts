function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Build strict-CSP Studio HTML for UniIdentity.
 * - Per-render cryptographic nonce CSP (`default-src 'none'`)
 * - Zero inline `on*` handlers
 * - Zero colored Unicode emojis (monochrome 16x16 inline SVG / plain ASCII only)
 * - Uses `--vscode-*` theme variables exclusively
 * - Uses `DOMContentLoaded` boot guard
 */
export function buildIdentityStudioHtml(
  nonce: string,
  cspSource: string,
  title = 'UniIdentity Studio',
): string {
  const safeNonce = escapeHtml(nonce)
  const safeCsp = escapeHtml(cspSource)
  const safeTitle = escapeHtml(title)

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${safeCsp} data:; style-src ${safeCsp} 'unsafe-inline'; script-src 'nonce-${safeNonce}';" />
  <title>${safeTitle}</title>
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      height: 100%;
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size, 13px);
    }
    .app {
      display: flex;
      flex-direction: column;
      height: 100vh;
    }
    .toolbar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--vscode-panel-border, var(--vscode-widget-border));
      background: var(--vscode-sideBar-background);
      flex-wrap: wrap;
    }
    .toolbar-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-weight: 600;
      margin-right: 6px;
    }
    .toolbar select {
      min-width: 200px;
      max-width: 320px;
      padding: 4px 8px;
      background: var(--vscode-dropdown-background);
      color: var(--vscode-dropdown-foreground);
      border: 1px solid var(--vscode-dropdown-border);
      border-radius: 3px;
    }
    .spacer { flex: 1; }
    .btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 10px;
      border-radius: 3px;
      border: 1px solid var(--vscode-button-border, transparent);
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      cursor: pointer;
      font-size: 12px;
    }
    .btn:hover {
      background: var(--vscode-button-secondaryHoverBackground);
    }
    .btn-primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    .btn-primary:hover {
      background: var(--vscode-button-hoverBackground);
    }
    .btn-sm {
      padding: 2px 6px;
      font-size: 11px;
    }
    .status-strip {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 6px 14px;
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      border-bottom: 1px solid var(--vscode-panel-border, var(--vscode-widget-border));
      background: var(--vscode-editorWidget-background);
    }
    .main {
      display: grid;
      grid-template-columns: 320px 1fr;
      flex: 1;
      min-height: 0;
    }
    @media (max-width: 780px) {
      .main {
        grid-template-columns: 1fr;
        grid-template-rows: 260px 1fr;
      }
    }
    .pane {
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow: hidden;
    }
    .pane-left {
      border-right: 1px solid var(--vscode-panel-border, var(--vscode-widget-border));
      background: var(--vscode-sideBar-background);
    }
    .pane-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--vscode-descriptionForeground);
      border-bottom: 1px solid var(--vscode-panel-border, var(--vscode-widget-border));
    }
    .fragment-list {
      flex: 1;
      overflow-y: auto;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .fragment-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px;
      border-radius: 4px;
      border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border));
      background: var(--vscode-editor-background);
    }
    .fragment-row.disabled {
      opacity: 0.55;
    }
    .fragment-meta {
      flex: 1;
      min-width: 0;
    }
    .fragment-name {
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .fragment-sub {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
    }
    .fragment-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .preview-meta {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 7px;
      border-radius: 10px;
      font-size: 11px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
    }
    .preview-body {
      flex: 1;
      overflow: auto;
      margin: 0;
      padding: 14px;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: var(--vscode-editor-font-size, 12px);
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
    }
    .empty-state {
      padding: 24px 16px;
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
    }
  </style>
</head>
<body>
  <div class="app">
    <header class="toolbar">
      <span class="toolbar-title">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"></circle><path d="M5 20a7 7 0 0 1 14 0"></path><rect x="3" y="3" width="18" height="18" rx="3"></rect></svg>
        <span>${safeTitle}</span>
      </span>
      <select id="identitySelect" aria-label="Select Identity"></select>
      <button type="button" class="btn" id="btnNewIdentity">New Identity</button>
      <button type="button" class="btn" id="btnMountFolder">Mount Folder</button>
      <button type="button" class="btn" id="btnRefresh">Refresh</button>
      <span class="spacer"></span>
      <button type="button" class="btn btn-primary" id="btnCopyPrompt">Copy Prompt</button>
    </header>

    <div class="status-strip" id="statusStrip">Loading identities...</div>

    <main class="main">
      <section class="pane pane-left">
        <div class="pane-header">
          <span>Fragments &amp; Order</span>
          <button type="button" class="btn btn-sm" id="btnAddFragment">+ Fragment</button>
        </div>
        <div class="fragment-list" id="fragmentList"></div>
      </section>

      <section class="pane pane-right">
        <div class="pane-header">
          <span>Composed System Prompt Preview</span>
          <div class="preview-meta">
            <span class="badge" id="charCountBadge">0 chars</span>
            <span class="badge" id="tokenCountBadge">~0 tokens</span>
          </div>
        </div>
        <pre class="preview-body" id="promptPreview"></pre>
      </section>
    </main>
  </div>

  <script nonce="${safeNonce}">
    (function () {
      const vscode = acquireVsCodeApi();
      const state = {
        identities: [],
        selectedDir: '',
        composed: null,
        rootPath: '',
        gatewayOnline: false,
      };

      function getEl(id) {
        return document.getElementById(id);
      }

      function render() {
        const select = getEl('identitySelect');
        const list = getEl('fragmentList');
        const preview = getEl('promptPreview');
        const status = getEl('statusStrip');
        const charBadge = getEl('charCountBadge');
        const tokenBadge = getEl('tokenCountBadge');

        if (!select || !list || !preview || !status || !charBadge || !tokenBadge) return;

        status.textContent =
          'Root: ' +
          (state.rootPath || '(unresolved)') +
          ' | Gateway: ' +
          (state.gatewayOnline ? 'Connected' : 'Offline Fallback') +
          ' | Identities: ' +
          state.identities.length;

        select.textContent = '';
        if (state.identities.length === 0) {
          const opt = document.createElement('option');
          opt.value = '';
          opt.textContent = '(No identities found)';
          select.appendChild(opt);
        } else {
          for (const item of state.identities) {
            const opt = document.createElement('option');
            opt.value = item.dir;
            opt.textContent = item.meta.name + ' [' + item.sourceLabel + ']';
            if (item.dir === state.selectedDir) opt.selected = true;
            select.appendChild(opt);
          }
        }

        const current = state.identities.find((it) => it.dir === state.selectedDir) || state.identities[0] || null;
        list.textContent = '';

        if (!current) {
          const empty = document.createElement('div');
          empty.className = 'empty-state';
          empty.textContent = 'Click "New Identity" to scaffold SYSTEM.md, SOUL.md, and WORLD.md.';
          list.appendChild(empty);
          preview.textContent = '';
          charBadge.textContent = '0 chars';
          tokenBadge.textContent = '~0 tokens';
          return;
        }

        current.files.forEach((frag, idx) => {
          const row = document.createElement('div');
          row.className = 'fragment-row' + (frag.enabled ? '' : ' disabled');

          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.checked = Boolean(frag.enabled);
          checkbox.setAttribute('aria-label', 'Toggle ' + frag.filename);
          checkbox.addEventListener('change', () => {
            vscode.postMessage({
              type: 'toggleFragment',
              dir: current.dir,
              filename: frag.filename,
              enabled: checkbox.checked,
            });
          });

          const meta = document.createElement('div');
          meta.className = 'fragment-meta';
          const nameEl = document.createElement('div');
          nameEl.className = 'fragment-name';
          nameEl.textContent = frag.filename;
          const subEl = document.createElement('div');
          subEl.className = 'fragment-sub';
          subEl.textContent = frag.charCount + ' chars';
          meta.appendChild(nameEl);
          meta.appendChild(subEl);

          const actions = document.createElement('div');
          actions.className = 'fragment-actions';

          const upBtn = document.createElement('button');
          upBtn.type = 'button';
          upBtn.className = 'btn btn-sm';
          upBtn.textContent = 'Up';
          upBtn.disabled = idx === 0;
          upBtn.addEventListener('click', () => {
            vscode.postMessage({
              type: 'moveFragment',
              dir: current.dir,
              filename: frag.filename,
              direction: -1,
            });
          });

          const downBtn = document.createElement('button');
          downBtn.type = 'button';
          downBtn.className = 'btn btn-sm';
          downBtn.textContent = 'Down';
          downBtn.disabled = idx === current.files.length - 1;
          downBtn.addEventListener('click', () => {
            vscode.postMessage({
              type: 'moveFragment',
              dir: current.dir,
              filename: frag.filename,
              direction: 1,
            });
          });

          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'btn btn-sm';
          openBtn.textContent = 'Open';
          openBtn.addEventListener('click', () => {
            vscode.postMessage({
              type: 'openFile',
              absPath: frag.absPath,
            });
          });

          actions.appendChild(upBtn);
          actions.appendChild(downBtn);
          actions.appendChild(openBtn);

          row.appendChild(checkbox);
          row.appendChild(meta);
          row.appendChild(actions);
          list.appendChild(row);
        });

        const composed = state.composed;
        preview.textContent = composed && composed.prompt ? composed.prompt : '(No enabled non-empty fragments)';
        charBadge.textContent = (composed ? composed.charCount : 0) + ' chars';
        tokenBadge.textContent = '~' + (composed ? composed.estimatedTokens : 0) + ' tokens';
      }

      function boot() {
        const select = getEl('identitySelect');
        if (select) {
          select.addEventListener('change', () => {
            vscode.postMessage({ type: 'selectIdentity', dir: select.value });
          });
        }
        const bindClick = (id, msg) => {
          const el = getEl(id);
          if (el) el.addEventListener('click', () => vscode.postMessage(msg));
        };
        bindClick('btnNewIdentity', { type: 'newIdentity' });
        bindClick('btnMountFolder', { type: 'mountFolder' });
        bindClick('btnRefresh', { type: 'refresh' });
        bindClick('btnCopyPrompt', { type: 'copyPrompt' });

        const addFrag = getEl('btnAddFragment');
        if (addFrag) {
          addFrag.addEventListener('click', () => {
            if (state.selectedDir) {
              vscode.postMessage({ type: 'addFragment', dir: state.selectedDir });
            }
          });
        }

        window.addEventListener('message', (event) => {
          const msg = event.data;
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'state') {
            state.identities = Array.isArray(msg.identities) ? msg.identities : [];
            state.selectedDir = typeof msg.selectedDir === 'string' ? msg.selectedDir : '';
            state.composed = msg.composed || null;
            state.rootPath = typeof msg.rootPath === 'string' ? msg.rootPath : '';
            state.gatewayOnline = Boolean(msg.gatewayOnline);
            render();
          }
        });

        vscode.postMessage({ type: 'ready' });
      }

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
      } else {
        boot();
      }
    })();
  </script>
</body>
</html>`
}
