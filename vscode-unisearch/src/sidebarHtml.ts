import { escapeHtml } from './searchHelpers'
import { svgIcon } from './icons'

/**
 * Compact UniSearch Activity Bar sidebar webview (`unisearch.sidebar`) — Workspace Resource Explorer.
 *
 * - Strict nonce CSP, zero inline on* handlers, zero colored emoji, --vscode-* theme vars only
 * - Single primary CTA ("打开研究浏览器"), quick search input,
 *   .uswl link collections, saved snapshots, extracts, and live Agent retrieval feed
 */
export function buildSidebarHtml(nonce: string, cspSource: string): string {
    const safeNonce = escapeHtml(nonce)
    const safeCsp = escapeHtml(cspSource)

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${safeCsp} data:; style-src ${safeCsp} 'unsafe-inline'; script-src 'nonce-${safeNonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>UniSearch</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--vscode-sideBar-background);
    color: var(--vscode-foreground);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
    line-height: 1.45;
  }
  .sb-root {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 12px;
  }
  .sb-top {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .sb-primary-btn {
    width: 100%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 7px 12px;
    border: none;
    border-radius: 3px;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    font-family: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
  }
  .sb-primary-btn:hover {
    background: var(--vscode-button-hoverBackground);
  }
  .sb-primary-btn:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: 1px;
  }
  .sb-search-wrap {
    position: relative;
    display: flex;
    align-items: center;
  }
  .sb-search-icon {
    position: absolute;
    left: 8px;
    width: 14px;
    height: 14px;
    color: var(--vscode-descriptionForeground);
    pointer-events: none;
  }
  .sb-search-input {
    width: 100%;
    padding: 6px 8px 6px 28px;
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 3px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    font-family: inherit;
    font-size: 12px;
    outline: none;
  }
  .sb-search-input::placeholder {
    color: var(--vscode-input-placeholderForeground);
  }
  .sb-search-input:focus {
    border-color: var(--vscode-focusBorder);
  }
  .sb-offline {
    display: none;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border: 1px solid var(--vscode-inputValidation-warningBorder, var(--vscode-panel-border));
    border-radius: 3px;
    background: var(--vscode-inputValidation-warningBackground, transparent);
    font-size: 12px;
    color: var(--vscode-foreground);
  }
  .sb-offline.visible {
    display: flex;
  }
  .sb-offline-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sb-link-btn {
    border: none;
    background: transparent;
    color: var(--vscode-textLink-foreground);
    font-family: inherit;
    font-size: 12px;
    cursor: pointer;
    padding: 2px 4px;
    flex-shrink: 0;
  }
  .sb-link-btn:hover {
    color: var(--vscode-textLink-activeForeground);
    text-decoration: underline;
  }
  .sb-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .sb-section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .sb-section-heading {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .sb-section-title {
    margin: 0;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    color: var(--vscode-descriptionForeground);
  }
  .sb-section-count {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
  }
  .sb-icon-btn {
    border: none;
    background: transparent;
    color: var(--vscode-descriptionForeground);
    width: 22px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 3px;
    cursor: pointer;
    flex-shrink: 0;
  }
  .sb-icon-btn:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-toolbar-hoverBackground);
  }
  .sb-icon-btn:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: 1px;
  }
  .sb-section-action {
    border: none;
    background: transparent;
    color: var(--vscode-descriptionForeground);
    font-family: inherit;
    font-size: 11px;
    cursor: pointer;
    padding: 2px 4px;
    border-radius: 3px;
  }
  .sb-section-action:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-toolbar-hoverBackground);
  }
  .sb-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .sb-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 6px;
    border-radius: 3px;
    cursor: pointer;
    position: relative;
    min-width: 0;
  }
  .sb-row:hover,
  .sb-row:focus-within {
    background: var(--vscode-list-hoverBackground);
  }
  .sb-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--vscode-descriptionForeground);
  }
  .sb-dot.ok {
    background: var(--vscode-testing-iconPassed, var(--vscode-charts-green));
  }
  .sb-dot.error {
    background: var(--vscode-testing-iconFailed, var(--vscode-errorForeground));
  }
  .sb-dot.running {
    background: var(--vscode-focusBorder, var(--vscode-charts-blue));
  }
  .sb-file-icon {
    width: 13px;
    height: 13px;
    color: var(--vscode-descriptionForeground);
    flex-shrink: 0;
  }
  .sb-row-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .sb-row-title {
    font-size: 12px;
    color: var(--vscode-foreground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sb-row-meta {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sb-row-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }
  .sb-row-del {
    opacity: 0;
    pointer-events: none;
    border: none;
    background: transparent;
    color: var(--vscode-descriptionForeground);
    width: 20px;
    height: 20px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 3px;
    cursor: pointer;
    flex-shrink: 0;
  }
  .sb-row:hover .sb-row-del,
  .sb-row:focus-within .sb-row-del,
  .sb-col-summary:hover .sb-row-del,
  .sb-col-summary:focus-within .sb-row-del {
    opacity: 1;
    pointer-events: auto;
  }
  .sb-row-del:hover {
    background: var(--vscode-toolbar-hoverBackground);
    color: var(--vscode-foreground);
  }
  .sb-collection {
    border-radius: 3px;
  }
  .sb-col-summary {
    list-style: none;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 6px;
    border-radius: 3px;
    cursor: pointer;
    user-select: none;
    min-width: 0;
  }
  .sb-col-summary::-webkit-details-marker {
    display: none;
  }
  .sb-col-summary:hover,
  .sb-col-summary:focus-within {
    background: var(--vscode-list-hoverBackground);
  }
  .sb-col-chevron {
    width: 12px;
    height: 12px;
    color: var(--vscode-descriptionForeground);
    flex-shrink: 0;
    transition: transform 0.12s ease;
  }
  .sb-collection[open] > .sb-col-summary .sb-col-chevron {
    transform: rotate(90deg);
  }
  .sb-col-name {
    flex: 1;
    min-width: 0;
    font-size: 12px;
    font-weight: 500;
    color: var(--vscode-foreground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sb-col-count {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    flex-shrink: 0;
  }
  .sb-col-links {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-left: 16px;
    margin-top: 2px;
  }
  .sb-empty {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    padding: 4px 2px;
  }
  .usr-ico {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    fill: currentColor;
    vertical-align: -2px;
  }
  .usr-ico-sm {
    width: 12px;
    height: 12px;
  }
</style>
</head>
<body>
  <div class="sb-root">
    <div class="sb-top">
      <button id="btnOpenBrowser" class="sb-primary-btn" type="button" title="在编辑器中打开研究浏览器">
        ${svgIcon('globe')}
        <span>打开研究浏览器</span>
      </button>

      <div class="sb-search-wrap">
        ${svgIcon('search', 'sb-search-icon')}
        <input id="quickSearchInput" class="sb-search-input" type="text" placeholder="输入关键词或网址，回车检索" aria-label="快速搜索或打开网址" />
      </div>

      <div id="offlineBanner" class="sb-offline" role="status">
        <span id="offlineText" class="sb-offline-text">UniEngine 服务离线</span>
        <button id="btnReconnect" class="sb-link-btn" type="button" title="重新检测 UniEngine Server 连接">重试</button>
      </div>
    </div>

    <section class="sb-section" aria-label="网址集合">
      <div class="sb-section-head">
        <div class="sb-section-heading">
          <h2 class="sb-section-title">网址集合 (.uswl)</h2>
          <span id="uswlCount" class="sb-section-count">0</span>
        </div>
        <button id="btnCreateUswl" class="sb-icon-btn" type="button" title="新建网址集合 (.uswl)" aria-label="新建网址集合">
          ${svgIcon('add')}
        </button>
      </div>
      <div id="uswlList" class="sb-list">
        <div class="sb-empty">暂无网址集合</div>
      </div>
    </section>

    <section class="sb-section" aria-label="网页快照">
      <div class="sb-section-head">
        <div class="sb-section-heading">
          <h2 class="sb-section-title">网页快照</h2>
          <span id="snapshotsCount" class="sb-section-count">0</span>
        </div>
      </div>
      <div id="snapshotsList" class="sb-list">
        <div class="sb-empty">暂无网页快照</div>
      </div>
    </section>

    <section class="sb-section" aria-label="解析产物">
      <div class="sb-section-head">
        <div class="sb-section-heading">
          <h2 class="sb-section-title">解析产物</h2>
          <span id="extractsCount" class="sb-section-count">0</span>
        </div>
      </div>
      <div id="extractsList" class="sb-list">
        <div class="sb-empty">暂无解析产物</div>
      </div>
    </section>

    <section class="sb-section" aria-label="Agent 检索动态">
      <div class="sb-section-head">
        <h2 class="sb-section-title">AGENT 检索动态</h2>
        <button id="btnOpenObserver" class="sb-section-action" type="button" title="打开 Agent 检索观察面板">全部</button>
      </div>
      <div id="agentFeedList" class="sb-list">
        <div class="sb-empty">暂无 Agent 检索动态</div>
      </div>
    </section>
  </div>

<script nonce="${safeNonce}">
(function () {
  const vscode = acquireVsCodeApi();
  const expandedCollections = new Set();

  function el(id) { return document.getElementById(id); }

  function formatRelTime(ts) {
    if (ts === undefined || ts === null || ts === '') return '';
    const num = typeof ts === 'number' ? ts : Number(ts);
    const ms = Number.isFinite(num) && String(ts).trim() !== ''
      ? (num < 1e12 ? num * 1000 : num)
      : Date.parse(String(ts));
    if (!Number.isFinite(ms)) return '';
    const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (sec < 60) return '刚刚';
    const min = Math.floor(sec / 60);
    if (min < 60) return min + ' 分钟前';
    const hr = Math.floor(min / 60);
    if (hr < 24) return hr + ' 小时前';
    const day = Math.floor(hr / 24);
    if (day === 1) return '昨天';
    if (day < 30) return day + ' 天前';
    const d = new Date(ms);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function formatFullTime(ts) {
    if (!ts) return '';
    const num = typeof ts === 'number' ? ts : Number(ts);
    const ms = Number.isFinite(num) && String(ts).trim() !== ''
      ? (num < 1e12 ? num * 1000 : num)
      : Date.parse(String(ts));
    if (!Number.isFinite(ms)) return '';
    return new Date(ms).toLocaleString();
  }

  function shortUrl(url) {
    if (!url) return '';
    try {
      const u = new URL(/^https?:\\/\\//i.test(url) ? url : 'https://' + url);
      const host = u.hostname.replace(/^www\\./i, '');
      const p = u.pathname === '/' ? '' : u.pathname;
      const out = host + p;
      return out.length > 42 ? out.slice(0, 41) + '…' : out;
    } catch {
      return url.length > 42 ? url.slice(0, 41) + '…' : url;
    }
  }

  function createChevronSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'sb-col-chevron');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M9 18l6-6-6-6');
    svg.appendChild(path);
    return svg;
  }

  function createFileSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'sb-file-icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z');
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    poly.setAttribute('points', '14 2 14 8 20 8');
    svg.appendChild(path);
    svg.appendChild(poly);
    return svg;
  }

  function renderUswlCollections(collections) {
    const container = el('uswlList');
    const countEl = el('uswlCount');
    const list = Array.isArray(collections) ? collections : [];
    if (countEl) countEl.textContent = String(list.length);
    if (!container) return;
    container.textContent = '';

    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sb-empty';
      empty.textContent = '暂无网址集合';
      container.appendChild(empty);
      return;
    }

    for (const col of list) {
      const colKey = col.relPath || col.name || '';
      const links = Array.isArray(col.links) ? col.links : [];

      const details = document.createElement('details');
      details.className = 'sb-collection';
      if (expandedCollections.has(colKey)) {
        details.open = true;
      }
      details.addEventListener('toggle', function () {
        if (details.open) expandedCollections.add(colKey);
        else expandedCollections.delete(colKey);
      });

      const summary = document.createElement('summary');
      summary.className = 'sb-col-summary';
      summary.title = col.relPath || col.name || '';

      summary.appendChild(createChevronSvg());

      const nameEl = document.createElement('span');
      nameEl.className = 'sb-col-name';
      nameEl.textContent = col.name || '未命名集合';
      summary.appendChild(nameEl);

      const cntEl = document.createElement('span');
      cntEl.className = 'sb-col-count';
      cntEl.textContent = String(links.length);
      summary.appendChild(cntEl);

      const actions = document.createElement('span');
      actions.className = 'sb-row-actions';

      if (col.relPath) {
        const openSrcBtn = document.createElement('button');
        openSrcBtn.className = 'sb-row-del';
        openSrcBtn.type = 'button';
        openSrcBtn.title = '打开 .uswl 源文件';
        openSrcBtn.setAttribute('aria-label', '打开源文件');
        openSrcBtn.textContent = '…';
        openSrcBtn.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          vscode.postMessage({ type: 'openArtifactFile', relPath: col.relPath });
        });
        actions.appendChild(openSrcBtn);
      }

      const delColBtn = document.createElement('button');
      delColBtn.className = 'sb-row-del';
      delColBtn.type = 'button';
      delColBtn.title = '删除网址集合';
      delColBtn.setAttribute('aria-label', '删除网址集合');
      delColBtn.textContent = '×';
      delColBtn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        vscode.postMessage({ type: 'deleteUswlCollection', name: col.name, relPath: col.relPath || '' });
      });
      actions.appendChild(delColBtn);

      summary.appendChild(actions);
      details.appendChild(summary);

      const linksBox = document.createElement('div');
      linksBox.className = 'sb-col-links';

      if (links.length === 0) {
        const emptyLinks = document.createElement('div');
        emptyLinks.className = 'sb-empty';
        emptyLinks.textContent = '集合内暂无网址';
        linksBox.appendChild(emptyLinks);
      } else {
        for (const lk of links) {
          if (!lk || !lk.url) continue;
          const row = document.createElement('div');
          row.className = 'sb-row';
          row.setAttribute('role', 'button');
          row.setAttribute('tabindex', '0');
          row.title = lk.url;

          const main = document.createElement('div');
          main.className = 'sb-row-main';

          const title = document.createElement('div');
          title.className = 'sb-row-title';
          title.textContent = lk.title || shortUrl(lk.url);

          const meta = document.createElement('div');
          meta.className = 'sb-row-meta';
          meta.textContent = shortUrl(lk.url);

          main.appendChild(title);
          main.appendChild(meta);

          const removeBtn = document.createElement('button');
          removeBtn.className = 'sb-row-del';
          removeBtn.type = 'button';
          removeBtn.title = '从集合中移除';
          removeBtn.setAttribute('aria-label', '从集合中移除');
          removeBtn.textContent = '×';
          removeBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            vscode.postMessage({
              type: 'removeUswlLink',
              name: col.name,
              relPath: col.relPath || '',
              url: lk.url,
              id: lk.id || '',
            });
          });

          row.appendChild(main);
          row.appendChild(removeBtn);

          const openLink = function () {
            vscode.postMessage({ type: 'openUrl', url: lk.url, title: lk.title || '' });
          };
          row.addEventListener('click', openLink);
          row.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openLink();
            }
          });

          linksBox.appendChild(row);
        }
      }

      details.appendChild(linksBox);
      container.appendChild(details);
    }
  }

  function renderArtifactFiles(containerId, countId, files, emptyText) {
    const container = el(containerId);
    const countEl = el(countId);
    const list = Array.isArray(files) ? files : [];
    if (countEl) countEl.textContent = String(list.length);
    if (!container) return;
    container.textContent = '';

    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sb-empty';
      empty.textContent = emptyText;
      container.appendChild(empty);
      return;
    }

    for (const file of list) {
      const row = document.createElement('div');
      row.className = 'sb-row';
      row.setAttribute('role', 'button');
      row.setAttribute('tabindex', '0');
      const tipParts = [file.relPath || file.name || '', formatFullTime(file.mtimeMs)].filter(Boolean);
      row.title = tipParts.join(' · ');

      row.appendChild(createFileSvg());

      const main = document.createElement('div');
      main.className = 'sb-row-main';

      const title = document.createElement('div');
      title.className = 'sb-row-title';
      title.textContent = file.name || file.relPath || '未命名文件';
      main.appendChild(title);

      const rel = formatRelTime(file.mtimeMs);
      if (rel) {
        const meta = document.createElement('div');
        meta.className = 'sb-row-meta';
        meta.textContent = rel;
        main.appendChild(meta);
      }

      row.appendChild(main);

      const openFile = function () {
        if (!file.relPath) return;
        vscode.postMessage({ type: 'openArtifactFile', relPath: file.relPath });
      };
      row.addEventListener('click', openFile);
      row.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openFile();
        }
      });

      container.appendChild(row);
    }
  }

  function renderAgentFeed(events) {
    const container = el('agentFeedList');
    if (!container) return;
    container.textContent = '';
    const list = Array.isArray(events) ? events.slice(0, 5) : [];
    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sb-empty';
      empty.textContent = '暂无 Agent 检索动态';
      container.appendChild(empty);
      return;
    }

    for (const ev of list) {
      const row = document.createElement('div');
      row.className = 'sb-row';
      row.setAttribute('role', 'button');
      row.setAttribute('tabindex', '0');
      row.dataset.eventId = ev.id || '';
      const fullTooltip = [ev.query || ev.url || ev.title || '', formatFullTime(ev.createdAt)].filter(Boolean).join(' · ');
      row.title = fullTooltip;

      const dot = document.createElement('span');
      const st = String(ev.status || '').toLowerCase();
      dot.className = 'sb-dot ' + (st === 'ok' ? 'ok' : st === 'error' ? 'error' : 'running');

      const main = document.createElement('div');
      main.className = 'sb-row-main';

      const title = document.createElement('div');
      title.className = 'sb-row-title';
      title.textContent = ev.query || ev.title || shortUrl(ev.url || '') || '检索任务';

      const meta = document.createElement('div');
      meta.className = 'sb-row-meta';
      const who = ev.agentName || 'Agent';
      const kindLabel = ev.kind === 'fetch' ? '读取' : '搜索';
      const rel = formatRelTime(ev.createdAt);
      meta.textContent = [who, kindLabel, rel].filter(Boolean).join(' · ');

      main.appendChild(title);
      main.appendChild(meta);
      row.appendChild(dot);
      row.appendChild(main);

      const activate = function () {
        vscode.postMessage({ type: 'inspectEvent', eventId: ev.id || '' });
      };
      row.addEventListener('click', activate);
      row.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      });
      container.appendChild(row);
    }
  }

  function applyOverview(msg) {
    const banner = el('offlineBanner');
    const offlineText = el('offlineText');
    if (banner) {
      if (msg.connected === false) {
        banner.classList.add('visible');
        if (offlineText) {
          offlineText.textContent = 'UniEngine 服务离线';
          offlineText.title = msg.error || msg.serverUrl || '';
        }
      } else {
        banner.classList.remove('visible');
      }
    }
    const artifacts = msg.artifacts && typeof msg.artifacts === 'object' ? msg.artifacts : {};
    renderUswlCollections(artifacts.links || []);
    renderArtifactFiles('snapshotsList', 'snapshotsCount', artifacts.snapshots || [], '暂无网页快照');
    renderArtifactFiles('extractsList', 'extractsCount', artifacts.extracts || [], '暂无解析产物');
    renderAgentFeed(msg.agentEvents || []);
  }

  function boot() {
    const btnOpenBrowser = el('btnOpenBrowser');
    if (btnOpenBrowser) {
      btnOpenBrowser.addEventListener('click', function () {
        vscode.postMessage({ type: 'openBrowser' });
      });
    }

    const btnCreateUswl = el('btnCreateUswl');
    if (btnCreateUswl) {
      btnCreateUswl.addEventListener('click', function () {
        vscode.postMessage({ type: 'createUswlCollection' });
      });
    }

    const btnOpenObserver = el('btnOpenObserver');
    if (btnOpenObserver) {
      btnOpenObserver.addEventListener('click', function () {
        vscode.postMessage({ type: 'openObserver' });
      });
    }

    const btnReconnect = el('btnReconnect');
    if (btnReconnect) {
      btnReconnect.addEventListener('click', function () {
        vscode.postMessage({ type: 'reconnect' });
      });
    }

    const input = el('quickSearchInput');
    if (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          const val = String(input.value || '').trim();
          if (!val) return;
          vscode.postMessage({ type: 'quickSearch', input: val });
          input.value = '';
        }
      });
    }

    window.addEventListener('message', function (event) {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'overview') {
        applyOverview(msg);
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
