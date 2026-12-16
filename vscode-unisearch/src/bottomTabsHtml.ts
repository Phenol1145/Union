import { escapeHtml } from './searchHelpers'
import { svgIcon } from './icons'

/**
 * UniSearch BottomPanel Tab Manager webview (`unisearch.bottomTabs`).
 *
 * - Single-row horizontally scrollable strip of open browser tabs
 * - Strict nonce CSP, zero inline on* handlers, zero colored emoji, --vscode-* theme vars only
 * - DOMContentLoaded boot guard
 */
export function buildBottomTabsHtml(nonce: string, cspSource: string): string {
    const safeNonce = escapeHtml(nonce)
    const safeCsp = escapeHtml(cspSource)

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${safeCsp} data:; style-src ${safeCsp} 'unsafe-inline'; script-src 'nonce-${safeNonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>UniSearch 标签页管理</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    background: var(--vscode-panel-background, var(--vscode-editor-background));
    color: var(--vscode-foreground);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
    line-height: 1.4;
    overflow: hidden;
  }
  .bt-root {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 100%;
    padding: 8px 12px;
    min-width: 0;
  }
  .bt-controls {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .bt-primary-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 5px 10px;
    border: none;
    border-radius: 3px;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    font-family: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .bt-primary-btn:hover {
    background: var(--vscode-button-hoverBackground);
  }
  .bt-primary-btn:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: 1px;
  }
  .bt-mode-group {
    display: inline-flex;
    align-items: center;
    border: 1px solid var(--vscode-panel-border);
    border-radius: 3px;
    overflow: hidden;
    flex-shrink: 0;
  }
  .bt-mode-btn {
    border: none;
    background: transparent;
    color: var(--vscode-descriptionForeground);
    font-family: inherit;
    font-size: 11px;
    padding: 4px 8px;
    cursor: pointer;
    white-space: nowrap;
  }
  .bt-mode-btn:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-list-hoverBackground);
  }
  .bt-mode-btn.active {
    color: var(--vscode-foreground);
    background: var(--vscode-list-activeSelectionBackground, var(--vscode-toolbar-hoverBackground));
    font-weight: 500;
  }
  .bt-strip {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    overflow-x: auto;
    overflow-y: hidden;
    padding: 2px 0;
  }
  .bt-strip::-webkit-scrollbar {
    height: 4px;
  }
  .bt-strip::-webkit-scrollbar-thumb {
    background: var(--vscode-scrollbarSlider-background);
    border-radius: 2px;
  }
  .bt-tab {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 120px;
    max-width: 240px;
    padding: 5px 8px 5px 10px;
    border: 1px solid var(--vscode-panel-border);
    border-radius: 4px;
    background: var(--vscode-editor-background);
    color: var(--vscode-foreground);
    cursor: pointer;
    flex-shrink: 0;
    position: relative;
  }
  .bt-tab:hover,
  .bt-tab:focus-within {
    background: var(--vscode-list-hoverBackground);
  }
  .bt-tab.active {
    border-color: var(--vscode-focusBorder);
    box-shadow: inset 0 -2px 0 var(--vscode-focusBorder);
    background: var(--vscode-list-activeSelectionBackground, var(--vscode-editor-background));
    color: var(--vscode-list-activeSelectionForeground, var(--vscode-foreground));
  }
  .bt-tab-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .bt-tab-title {
    font-size: 12px;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bt-tab-domain {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bt-tab.active .bt-tab-domain {
    color: var(--vscode-list-activeSelectionForeground, var(--vscode-descriptionForeground));
    opacity: 0.8;
  }
  .bt-tab-close {
    opacity: 0;
    pointer-events: none;
    border: none;
    background: transparent;
    color: var(--vscode-descriptionForeground);
    width: 18px;
    height: 18px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 3px;
    cursor: pointer;
    flex-shrink: 0;
    font-size: 13px;
    line-height: 1;
  }
  .bt-tab:hover .bt-tab-close,
  .bt-tab:focus-within .bt-tab-close {
    opacity: 1;
    pointer-events: auto;
  }
  .bt-tab-close:hover {
    background: var(--vscode-toolbar-hoverBackground);
    color: var(--vscode-foreground);
  }
  .bt-tab.active .bt-tab-close {
    color: var(--vscode-list-activeSelectionForeground, var(--vscode-descriptionForeground));
  }
  .bt-empty {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    white-space: nowrap;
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
  .usr-btn-ico {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
</style>
</head>
<body>
  <div class="bt-root">
    <div class="bt-controls">
      <button id="btnBottomNewTab" class="bt-primary-btn" type="button" title="新建空白标签页">
        ${svgIcon('add', 'usr-ico-sm')}
        <span>新建标签</span>
      </button>

      <div id="bottomModeToggle" class="bt-mode-group" role="group" aria-label="浏览模式">
        <button id="bottomModeReader" class="bt-mode-btn usr-btn-ico active" type="button" data-bottom-mode="reader" title="轻量阅读器模式">${svgIcon('reader', 'usr-ico-sm')}<span>阅读器</span></button>
        <button id="bottomModeCdp" class="bt-mode-btn usr-btn-ico" type="button" data-bottom-mode="cdp" title="嵌入式实时浏览器模式">${svgIcon('globe', 'usr-ico-sm')}<span>实时浏览器</span></button>
      </div>
    </div>

    <div id="bottomTabsStrip" class="bt-strip" role="tablist" aria-label="已打开的网页标签">
      <div class="bt-empty">暂无打开的标签页</div>
    </div>
  </div>

<script nonce="${safeNonce}">
(function () {
  const vscode = acquireVsCodeApi();
  let currentMode = 'reader';

  function el(id) { return document.getElementById(id); }

  function extractHost(url) {
    if (!url) return '';
    try {
      const u = new URL(/^https?:\\/\\//i.test(url) ? url : 'https://' + url);
      return u.hostname.replace(/^www\\./i, '');
    } catch {
      return url;
    }
  }

  function tabDisplayTitle(tab) {
    if (tab && typeof tab.title === 'string' && tab.title.trim()) return tab.title.trim();
    if (tab && typeof tab.url === 'string' && tab.url.trim()) {
      return extractHost(tab.url.trim()) || tab.url.trim();
    }
    if (tab && typeof tab.query === 'string' && tab.query.trim()) return tab.query.trim();
    return '新标签页';
  }

  function tabDomainLabel(tab, displayTitle) {
    if (!tab) return '';
    if (tab.loading) return '加载中…';
    if (tab.url) {
      const host = extractHost(tab.url);
      return host && host !== displayTitle ? host : '';
    }
    if (tab.query && tab.query !== displayTitle) return tab.query;
    return '';
  }

  function renderMode(mode) {
    currentMode = mode === 'cdp' ? 'cdp' : 'reader';
    const rBtn = el('bottomModeReader');
    const cBtn = el('bottomModeCdp');
    if (rBtn) rBtn.classList.toggle('active', currentMode === 'reader');
    if (cBtn) cBtn.classList.toggle('active', currentMode === 'cdp');
  }

  function renderTabs(tabs, activeTabId) {
    const strip = el('bottomTabsStrip');
    if (!strip) return;
    strip.textContent = '';

    const list = Array.isArray(tabs) ? tabs : [];
    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'bt-empty';
      empty.textContent = '暂无打开的标签页';
      strip.appendChild(empty);
      return;
    }

    for (const tab of list) {
      const isActive = Boolean(activeTabId && tab.id === activeTabId);
      const displayTitle = tabDisplayTitle(tab);
      const domain = tabDomainLabel(tab, displayTitle);

      const pill = document.createElement('div');
      pill.className = 'bt-tab' + (isActive ? ' active' : '');
      pill.setAttribute('role', 'tab');
      pill.setAttribute('tabindex', '0');
      pill.setAttribute('aria-selected', String(isActive));
      pill.dataset.tabId = tab.id || '';
      pill.title = tab.url || tab.query || displayTitle;

      const main = document.createElement('div');
      main.className = 'bt-tab-main';

      const titleEl = document.createElement('div');
      titleEl.className = 'bt-tab-title';
      titleEl.textContent = displayTitle;
      main.appendChild(titleEl);

      if (domain) {
        const domainEl = document.createElement('div');
        domainEl.className = 'bt-tab-domain';
        domainEl.textContent = domain;
        main.appendChild(domainEl);
      }

      const closeBtn = document.createElement('button');
      closeBtn.className = 'bt-tab-close';
      closeBtn.type = 'button';
      closeBtn.title = '关闭标签页';
      closeBtn.setAttribute('aria-label', '关闭标签页');
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        vscode.postMessage({ type: 'closeTab', tabId: tab.id });
      });

      pill.appendChild(main);
      pill.appendChild(closeBtn);

      const activate = function () {
        vscode.postMessage({ type: 'selectTab', tabId: tab.id });
      };
      pill.addEventListener('click', activate);
      pill.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      });

      strip.appendChild(pill);
    }
  }

  function boot() {
    const newBtn = el('btnBottomNewTab');
    if (newBtn) {
      newBtn.addEventListener('click', function () {
        vscode.postMessage({ type: 'newTab' });
      });
    }

    const rBtn = el('bottomModeReader');
    if (rBtn) {
      rBtn.addEventListener('click', function () {
        if (currentMode === 'reader') return;
        renderMode('reader');
        vscode.postMessage({ type: 'switchBrowserMode', mode: 'reader' });
      });
    }

    const cBtn = el('bottomModeCdp');
    if (cBtn) {
      cBtn.addEventListener('click', function () {
        if (currentMode === 'cdp') return;
        renderMode('cdp');
        vscode.postMessage({ type: 'switchBrowserMode', mode: 'cdp' });
      });
    }

    window.addEventListener('message', function (event) {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'tabs') {
        renderTabs(msg.tabs || [], typeof msg.activeTabId === 'string' ? msg.activeTabId : '');
        if (msg.browserMode === 'reader' || msg.browserMode === 'cdp') {
          renderMode(msg.browserMode);
        }
      } else if (msg.type === 'mode') {
        if (msg.browserMode === 'reader' || msg.browserMode === 'cdp') {
          renderMode(msg.browserMode);
        }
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
