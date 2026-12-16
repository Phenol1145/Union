function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Build strict-CSP Skills Browser HTML for UniSkills.
 * - Per-render cryptographic nonce CSP (`default-src 'none'`)
 * - Zero inline `on*` handlers
 * - Zero colored Unicode emojis (monochrome 16x16 inline SVG / plain ASCII only)
 * - Uses `--vscode-*` theme variables exclusively
 * - Uses `DOMContentLoaded` boot guard
 */
export function buildSkillsBrowserHtml(
  nonce: string,
  cspSource: string,
  title = 'UniSkills Browser',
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
      margin-right: 4px;
    }
    .search-input {
      min-width: 200px;
      flex: 1;
      max-width: 340px;
      padding: 4px 8px;
      border-radius: 3px;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, var(--vscode-widget-border));
    }
    .source-select {
      padding: 4px 8px;
      border-radius: 3px;
      background: var(--vscode-dropdown-background);
      color: var(--vscode-dropdown-foreground);
      border: 1px solid var(--vscode-dropdown-border);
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
    .status-strip {
      padding: 6px 14px;
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      border-bottom: 1px solid var(--vscode-panel-border, var(--vscode-widget-border));
      background: var(--vscode-editorWidget-background);
    }
    .main {
      display: grid;
      grid-template-columns: 340px 1fr;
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
    .card-list {
      flex: 1;
      overflow-y: auto;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .skill-card {
      text-align: left;
      width: 100%;
      padding: 9px 10px;
      border-radius: 4px;
      border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border));
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
      cursor: pointer;
    }
    .skill-card:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .skill-card.active {
      border-color: var(--vscode-focusBorder);
      background: var(--vscode-list-activeSelectionBackground);
      color: var(--vscode-list-activeSelectionForeground);
    }
    .card-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 4px;
    }
    .card-name {
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      padding: 1px 6px;
      border-radius: 10px;
      font-size: 10px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      flex-shrink: 0;
    }
    .card-desc {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .skill-card.active .card-desc {
      color: var(--vscode-list-activeSelectionForeground);
      opacity: 0.85;
    }
    .detail-wrap {
      flex: 1;
      overflow-y: auto;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .detail-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--vscode-panel-border, var(--vscode-widget-border));
    }
    .detail-title {
      margin: 0 0 4px 0;
      font-size: 16px;
    }
    .detail-path {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      font-family: var(--vscode-editor-font-family, monospace);
      word-break: break-all;
    }
    .detail-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .meta-box {
      padding: 10px 12px;
      border-radius: 4px;
      border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border));
      background: var(--vscode-editorWidget-background);
      font-size: 12px;
      line-height: 1.5;
    }
    .meta-label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      color: var(--vscode-descriptionForeground);
      margin-bottom: 4px;
    }
    .instruction-body {
      margin: 0;
      padding: 12px;
      border-radius: 4px;
      border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border));
      background: var(--vscode-textCodeBlock-background, var(--vscode-editorWidget-background));
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: var(--vscode-editor-font-size, 12px);
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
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
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path></svg>
        <span>${safeTitle}</span>
      </span>
      <input type="search" id="searchInput" class="search-input" placeholder="Filter skills by name or description..." aria-label="Filter skills" />
      <select id="sourceFilter" class="source-select" aria-label="Filter by source">
        <option value="all">All Sources</option>
      </select>
      <span class="spacer"></span>
      <button type="button" class="btn btn-primary" id="btnNewSkill">New Skill</button>
      <button type="button" class="btn" id="btnMountExternal">Mount External Skills</button>
      <button type="button" class="btn" id="btnRefresh">Refresh</button>
    </header>

    <div class="status-strip" id="statusStrip">Loading skills...</div>

    <main class="main">
      <section class="pane pane-left">
        <div class="pane-header">
          <span>Discovered Skills</span>
          <span class="badge" id="skillCountBadge">0</span>
        </div>
        <div class="card-list" id="skillList"></div>
      </section>

      <section class="pane pane-right">
        <div class="pane-header">
          <span>Skill Inspector</span>
          <span class="badge" id="selectedSourceBadge">-</span>
        </div>
        <div class="detail-wrap" id="skillDetail"></div>
      </section>
    </main>
  </div>

  <script nonce="${safeNonce}">
    (function () {
      const vscode = acquireVsCodeApi();
      const state = {
        skills: [],
        selectedFile: '',
        query: '',
        source: 'all',
        rootPath: '',
        gatewayOnline: false,
      };

      function getEl(id) {
        return document.getElementById(id);
      }

      function getFilteredSkills() {
        const q = state.query.trim().toLowerCase();
        return state.skills.filter((s) => {
          if (state.source !== 'all' && s.sourceLabel !== state.source) return false;
          if (!q) return true;
          return (
            String(s.name || '').toLowerCase().includes(q) ||
            String(s.description || '').toLowerCase().includes(q) ||
            String(s.sourceLabel || '').toLowerCase().includes(q)
          );
        });
      }

      function renderSources() {
        const select = getEl('sourceFilter');
        if (!select) return;
        const sources = Array.from(new Set(state.skills.map((s) => s.sourceLabel))).sort();
        const prev = state.source;
        select.textContent = '';
        const allOpt = document.createElement('option');
        allOpt.value = 'all';
        allOpt.textContent = 'All Sources';
        select.appendChild(allOpt);
        for (const src of sources) {
          const opt = document.createElement('option');
          opt.value = src;
          opt.textContent = src;
          if (src === prev) opt.selected = true;
          select.appendChild(opt);
        }
      }

      function render() {
        const status = getEl('statusStrip');
        const list = getEl('skillList');
        const detail = getEl('skillDetail');
        const countBadge = getEl('skillCountBadge');
        const sourceBadge = getEl('selectedSourceBadge');
        if (!status || !list || !detail || !countBadge || !sourceBadge) return;

        status.textContent =
          'Primary Root: ' +
          (state.rootPath || '(unresolved)') +
          ' | Gateway: ' +
          (state.gatewayOnline ? 'Connected' : 'Offline Fallback') +
          ' | Total Skills: ' +
          state.skills.length;

        const filtered = getFilteredSkills();
        countBadge.textContent = String(filtered.length);
        list.textContent = '';

        if (filtered.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'empty-state';
          empty.textContent = state.skills.length === 0
            ? 'No skills discovered yet. Click "New Skill" or "Mount External Skills" to add ~/.agents/skills.'
            : 'No skills match your current filter.';
          list.appendChild(empty);
          detail.textContent = '';
          sourceBadge.textContent = '-';
          return;
        }

        let selected = filtered.find((s) => s.skillFile === state.selectedFile) || filtered[0];
        state.selectedFile = selected.skillFile;

        for (const skill of filtered) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'skill-card' + (skill.skillFile === selected.skillFile ? ' active' : '');
          btn.addEventListener('click', () => {
            state.selectedFile = skill.skillFile;
            render();
          });

          const top = document.createElement('div');
          top.className = 'card-top';
          const nameEl = document.createElement('span');
          nameEl.className = 'card-name';
          nameEl.textContent = skill.name;
          const badge = document.createElement('span');
          badge.className = 'badge';
          badge.textContent = skill.sourceLabel;
          top.appendChild(nameEl);
          top.appendChild(badge);

          const descEl = document.createElement('div');
          descEl.className = 'card-desc';
          descEl.textContent = skill.description || '(No description in frontmatter)';

          btn.appendChild(top);
          btn.appendChild(descEl);
          list.appendChild(btn);
        }

        sourceBadge.textContent = selected.sourceLabel;
        detail.textContent = '';

        const header = document.createElement('div');
        header.className = 'detail-header';

        const left = document.createElement('div');
        const h2 = document.createElement('h2');
        h2.className = 'detail-title';
        h2.textContent = selected.name;
        const pathEl = document.createElement('div');
        pathEl.className = 'detail-path';
        pathEl.textContent = selected.skillFile;
        left.appendChild(h2);
        left.appendChild(pathEl);

        const actions = document.createElement('div');
        actions.className = 'detail-actions';

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn btn-primary';
        copyBtn.textContent = 'Copy /skill ' + selected.name;
        copyBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'copySkillRef', name: selected.name });
        });

        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'btn';
        openBtn.textContent = 'Open SKILL.md';
        openBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'openSkillFile', skillFile: selected.skillFile });
        });

        actions.appendChild(copyBtn);
        actions.appendChild(openBtn);
        header.appendChild(left);
        header.appendChild(actions);
        detail.appendChild(header);

        const metaBox = document.createElement('div');
        metaBox.className = 'meta-box';
        const metaLabel = document.createElement('div');
        metaLabel.className = 'meta-label';
        metaLabel.textContent = 'Frontmatter Description';
        const metaText = document.createElement('div');
        metaText.textContent = selected.description || '(No description provided)';
        metaBox.appendChild(metaLabel);
        metaBox.appendChild(metaText);
        detail.appendChild(metaBox);

        const bodyLabel = document.createElement('div');
        bodyLabel.className = 'meta-label';
        bodyLabel.textContent = 'Instructions Preview';
        detail.appendChild(bodyLabel);

        const pre = document.createElement('pre');
        pre.className = 'instruction-body';
        pre.textContent = selected.body || '(Empty SKILL.md body)';
        detail.appendChild(pre);
      }

      function boot() {
        const search = getEl('searchInput');
        if (search) {
          search.addEventListener('input', () => {
            state.query = search.value;
            render();
          });
        }
        const sourceSel = getEl('sourceFilter');
        if (sourceSel) {
          sourceSel.addEventListener('change', () => {
            state.source = sourceSel.value;
            render();
          });
        }
        const bindClick = (id, msg) => {
          const el = getEl(id);
          if (el) el.addEventListener('click', () => vscode.postMessage(msg));
        };
        bindClick('btnNewSkill', { type: 'newSkill' });
        bindClick('btnMountExternal', { type: 'mountExternalSkills' });
        bindClick('btnRefresh', { type: 'refresh' });

        window.addEventListener('message', (event) => {
          const msg = event.data;
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'state') {
            state.skills = Array.isArray(msg.skills) ? msg.skills : [];
            if (typeof msg.selectedFile === 'string' && msg.selectedFile) {
              state.selectedFile = msg.selectedFile;
            }
            state.rootPath = typeof msg.rootPath === 'string' ? msg.rootPath : '';
            state.gatewayOnline = Boolean(msg.gatewayOnline);
            renderSources();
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
