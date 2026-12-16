import { escapeHtml } from './searchHelpers'
import { svgIcon } from './icons'

/**
 * In-editor UniSearch Research Browser & Agent Observer webview panel.
 *
 * - Two top tabs: 研究浏览 (Browser) & Agent 检索观察 (Observer)
 * - Strict nonce CSP, zero inline on* handlers, zero colored emoji, --vscode-* theme vars only
 * - DOMContentLoaded boot guard
 */
export function buildBrowserHtml(nonce: string, cspSource: string, title = 'UniSearch'): string {
    const safeNonce = escapeHtml(nonce)
    const safeCsp = escapeHtml(cspSource)
    const safeTitle = escapeHtml(title)

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${safeCsp} data:; style-src ${safeCsp} 'unsafe-inline'; script-src 'nonce-${safeNonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${safeTitle}</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    background: var(--vscode-editor-background);
    color: var(--vscode-foreground);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
    line-height: 1.5;
  }
  .app {
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }

  /* Top navigation bar (L1 + 2 tabs) */
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 0 16px;
    height: 40px;
    border-bottom: 1px solid var(--vscode-panel-border);
    flex-shrink: 0;
  }
  .topbar-left {
    display: flex;
    align-items: center;
    gap: 20px;
    min-width: 0;
  }
  .brand-title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    color: var(--vscode-foreground);
    white-space: nowrap;
  }
  .top-tabs {
    display: flex;
    align-items: stretch;
    gap: 4px;
    height: 40px;
  }
  .top-tab {
    border: none;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--vscode-descriptionForeground);
    font-family: inherit;
    font-size: 13px;
    padding: 0 12px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .top-tab:hover {
    color: var(--vscode-foreground);
  }
  .top-tab.active {
    color: var(--vscode-foreground);
    font-weight: 500;
    border-bottom-color: var(--vscode-focusBorder);
  }
  .conn-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    white-space: nowrap;
  }
  .status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--vscode-descriptionForeground);
  }
  .status-dot.ok {
    background: var(--vscode-testing-iconPassed, var(--vscode-charts-green));
  }
  .status-dot.error {
    background: var(--vscode-testing-iconFailed, var(--vscode-errorForeground));
  }
  .status-dot.running {
    background: var(--vscode-focusBorder, var(--vscode-charts-blue));
  }

  /* Notice bar */
  .notice-bar {
    display: none;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 6px 16px;
    font-size: 12px;
    background: var(--vscode-editorWidget-background);
    border-bottom: 1px solid var(--vscode-panel-border);
    flex-shrink: 0;
  }
  .notice-bar.visible { display: flex; }
  .notice-bar.error {
    color: var(--vscode-errorForeground);
  }

  /* Panes */
  .pane {
    display: none;
    flex: 1;
    min-height: 0;
    flex-direction: column;
    overflow: hidden;
  }
  .pane.active {
    display: flex;
  }

  .icon-btn {
    border: none;
    background: transparent;
    color: var(--vscode-foreground);
    width: 28px;
    height: 28px;
    border-radius: 3px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }
  .icon-btn:hover:not(:disabled) {
    background: var(--vscode-toolbar-hoverBackground);
  }
  .icon-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .icon-btn.active {
    color: var(--vscode-focusBorder);
  }
  .primary-btn {
    border: none;
    border-radius: 3px;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    font-family: inherit;
    font-size: 12px;
    font-weight: 500;
    padding: 6px 12px;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .primary-btn:hover:not(:disabled) {
    background: var(--vscode-button-hoverBackground);
  }
  .primary-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .secondary-btn {
    border: 1px solid var(--vscode-panel-border);
    border-radius: 3px;
    background: transparent;
    color: var(--vscode-foreground);
    font-family: inherit;
    font-size: 12px;
    padding: 4px 8px;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .secondary-btn:hover:not(:disabled) {
    background: var(--vscode-toolbar-hoverBackground);
  }
  .secondary-btn:disabled {
    opacity: 0.45;
    cursor: default;
  }
  [hidden] {
    display: none !important;
  }

  /* Address / Search Toolbar */
  .address-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--vscode-panel-border);
    flex-shrink: 0;
  }
  .nav-group {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .omnibox {
    flex: 1;
    min-width: 160px;
    padding: 6px 10px;
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 3px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    font-family: inherit;
    font-size: 13px;
    outline: none;
  }
  .omnibox::placeholder {
    color: var(--vscode-input-placeholderForeground);
  }
  .omnibox:focus {
    border-color: var(--vscode-focusBorder);
  }
  .mode-toggle {
    flex-shrink: 0;
  }
  .action-group {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .cdp-only {
    display: none;
  }
  .pane.cdp-mode .cdp-only {
    display: inline-flex;
  }
  .cdp-status-pill {
    align-items: center;
    gap: 5px;
    padding: 0 6px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    white-space: nowrap;
  }
  .cdp-secondary-btn {
    border: 1px solid var(--vscode-panel-border);
    border-radius: 3px;
    background: transparent;
    color: var(--vscode-foreground);
    font-family: inherit;
    font-size: 12px;
    padding: 5px 10px;
    cursor: pointer;
    white-space: nowrap;
  }
  .cdp-secondary-btn:hover {
    background: var(--vscode-list-hoverBackground);
  }

  /* CDP Live Viewport */
  .cdp-stage {
    display: none;
    flex: 1;
    min-height: 0;
    position: relative;
    overflow: hidden;
    background: var(--vscode-editor-background);
    align-items: center;
    justify-content: center;
    outline: none;
  }
  .pane.cdp-mode .cdp-stage {
    display: flex;
  }
  .cdp-canvas {
    display: block;
    width: 100%;
    height: 100%;
    outline: none;
    background: var(--vscode-editor-background);
    cursor: default;
  }
  .cdp-canvas:focus {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: -1px;
  }
  .cdp-ime-input {
    position: absolute;
    left: 8px;
    bottom: 8px;
    width: 1px;
    height: 1px;
    opacity: 0;
    border: none;
    padding: 0;
    margin: 0;
    pointer-events: none;
    background: transparent;
    color: transparent;
  }
  .cdp-overlay {
    position: absolute;
    inset: 0;
    display: none;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 24px;
    background: var(--vscode-editor-background);
    color: var(--vscode-descriptionForeground);
    font-size: 13px;
    text-align: center;
  }
  .cdp-overlay.visible {
    display: flex;
  }
  .cdp-overlay-text {
    max-width: 560px;
    margin: 0;
    word-break: break-word;
  }
  .cdp-overlay-text.error {
    color: var(--vscode-errorForeground);
  }
  .cdp-overlay-actions {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  /* Browser Content Area */
  .browser-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 20px 24px 32px 24px;
  }
  .pane.cdp-mode .browser-body {
    display: none;
  }
  .browser-container {
    max-width: 820px;
    margin: 0 auto;
  }
  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 12px;
    padding: 32px 0;
    color: var(--vscode-descriptionForeground);
  }
  .loading-line {
    font-size: 13px;
    color: var(--vscode-descriptionForeground);
    padding: 16px 0;
  }

  /* Start / New-Tab Page */
  .start-page {
    max-width: 760px;
    margin: 32px auto 0 auto;
    display: flex;
    flex-direction: column;
    gap: 24px;
  }
  .start-hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding: 8px 0 4px 0;
  }
  .start-title {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    color: var(--vscode-foreground);
  }
  .start-search-bar {
    width: 100%;
    max-width: 600px;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .start-search-input {
    flex: 1;
    min-width: 0;
    padding: 8px 12px;
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
    border-radius: 4px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    font-family: inherit;
    font-size: 13px;
    outline: none;
  }
  .start-search-input::placeholder {
    color: var(--vscode-input-placeholderForeground);
  }
  .start-search-input:focus {
    border-color: var(--vscode-focusBorder);
  }
  .start-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
  }
  @media (max-width: 640px) {
    .start-grid {
      grid-template-columns: 1fr;
    }
  }
  .start-card {
    border: 1px solid var(--vscode-panel-border);
    border-radius: 4px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .start-card-title {
    margin: 0;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    color: var(--vscode-descriptionForeground);
  }
  .start-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .start-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 6px;
    border-radius: 3px;
    cursor: pointer;
    min-width: 0;
  }
  .start-item:hover,
  .start-item:focus-visible {
    background: var(--vscode-list-hoverBackground);
    outline: none;
  }
  .start-item-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .start-item-title {
    font-size: 12px;
    color: var(--vscode-foreground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .start-item-meta {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .start-empty {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    padding: 4px 2px;
  }

  /* Search Results */
  .results-meta {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    margin-bottom: 16px;
  }
  .results-list {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .result-card {
    padding: 12px 14px;
    border: 1px solid var(--vscode-panel-border);
    border-radius: 4px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .result-card:hover {
    border-color: var(--vscode-focusBorder);
    background: var(--vscode-list-hoverBackground);
  }
  .result-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--vscode-textLink-foreground);
  }
  .result-domain {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .result-snippet {
    font-size: 13px;
    color: var(--vscode-foreground);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  /* Reader View */
  .reader-header {
    margin-bottom: 20px;
  }
  .reader-title {
    margin: 0 0 6px 0;
    font-size: 15px;
    font-weight: 600;
    color: var(--vscode-foreground);
  }
  .reader-meta {
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .reader-article {
    font-size: 13px;
    line-height: 1.65;
    color: var(--vscode-foreground);
    word-break: break-word;
  }
  .reader-article h1,
  .reader-article h2,
  .reader-article h3,
  .reader-article h4 {
    margin: 20px 0 8px 0;
    font-weight: 600;
    color: var(--vscode-foreground);
  }
  .reader-article h1 { font-size: 15px; }
  .reader-article h2 { font-size: 14px; }
  .reader-article h3, .reader-article h4 { font-size: 13px; }
  .reader-article p { margin: 0 0 12px 0; }
  .reader-article ul, .reader-article ol {
    margin: 0 0 12px 0;
    padding-left: 20px;
  }
  .reader-article li { margin-bottom: 4px; }
  .reader-article blockquote {
    margin: 12px 0;
    padding: 4px 12px;
    border-left: 2px solid var(--vscode-focusBorder);
    color: var(--vscode-descriptionForeground);
  }
  .reader-article pre {
    margin: 12px 0;
    padding: 12px;
    border-radius: 4px;
    background: var(--vscode-textCodeBlock-background);
    overflow-x: auto;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 12px;
  }
  .reader-article code {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 12px;
    padding: 1px 4px;
    border-radius: 3px;
    background: var(--vscode-textCodeBlock-background);
  }
  .reader-article pre code {
    padding: 0;
    background: transparent;
  }
  .reader-article hr {
    border: none;
    border-top: 1px solid var(--vscode-panel-border);
    margin: 16px 0;
  }
  .reader-link {
    color: var(--vscode-textLink-foreground);
    text-decoration: none;
    cursor: pointer;
  }
  .reader-link:hover {
    color: var(--vscode-textLink-activeForeground);
    text-decoration: underline;
  }

  /* Collapsible Page Links Drawer */
  .links-drawer {
    margin-top: 24px;
    border-top: 1px solid var(--vscode-panel-border);
    padding-top: 12px;
  }
  .links-drawer summary {
    cursor: pointer;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    color: var(--vscode-descriptionForeground);
    user-select: none;
  }
  .links-drawer-list {
    margin-top: 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .drawer-link-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 4px 6px;
    border-radius: 3px;
    cursor: pointer;
    font-size: 12px;
  }
  .drawer-link-row:hover {
    background: var(--vscode-list-hoverBackground);
  }
  .drawer-link-text {
    color: var(--vscode-textLink-foreground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .drawer-link-host {
    color: var(--vscode-descriptionForeground);
    font-size: 11px;
    flex-shrink: 0;
  }

  /* Observer Pane */
  .observer-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--vscode-panel-border);
    flex-shrink: 0;
  }
  .segmented {
    display: inline-flex;
    align-items: center;
    border: 1px solid var(--vscode-panel-border);
    border-radius: 3px;
    overflow: hidden;
  }
  .seg-btn {
    border: none;
    background: transparent;
    color: var(--vscode-descriptionForeground);
    font-family: inherit;
    font-size: 12px;
    padding: 4px 10px;
    cursor: pointer;
  }
  .seg-btn:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-list-hoverBackground);
  }
  .seg-btn.active {
    color: var(--vscode-foreground);
    background: var(--vscode-list-activeSelectionBackground, var(--vscode-toolbar-hoverBackground));
    font-weight: 500;
  }
  .observer-right-tools {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }
  .observer-split {
    flex: 1;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }
  .observer-list-pane {
    flex: 1;
    min-width: 0;
    overflow-y: auto;
    padding: 8px 12px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .obs-row {
    display: grid;
    grid-template-columns: 10px auto auto 1fr auto auto;
    align-items: center;
    gap: 8px;
    padding: 7px 10px;
    border-radius: 3px;
    cursor: pointer;
    font-size: 12px;
  }
  .obs-row:hover {
    background: var(--vscode-list-hoverBackground);
  }
  .obs-row.selected {
    background: var(--vscode-list-activeSelectionBackground, var(--vscode-list-hoverBackground));
    outline: 1px solid var(--vscode-focusBorder);
  }
  .obs-badge {
    padding: 1px 6px;
    border-radius: 3px;
    font-size: 11px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    white-space: nowrap;
  }
  .obs-kind {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    white-space: nowrap;
  }
  .obs-target {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--vscode-foreground);
  }
  .obs-latency {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    white-space: nowrap;
  }
  .obs-time {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    white-space: nowrap;
  }

  /* Inspector */
  .observer-inspector {
    width: 340px;
    flex-shrink: 0;
    border-left: 1px solid var(--vscode-panel-border);
    padding: 16px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .inspector-section-title {
    margin: 0;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    color: var(--vscode-descriptionForeground);
  }
  .inspector-main-title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    word-break: break-word;
  }
  .inspector-meta-grid {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 12px;
  }
  .inspector-kv {
    display: flex;
    justify-content: space-between;
    gap: 12px;
  }
  .inspector-k {
    color: var(--vscode-descriptionForeground);
    flex-shrink: 0;
  }
  .inspector-v {
    color: var(--vscode-foreground);
    text-align: right;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .inspector-snippet {
    font-size: 12px;
    color: var(--vscode-foreground);
    padding: 10px 12px;
    border: 1px solid var(--vscode-panel-border);
    border-radius: 4px;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .inspector-error {
    font-size: 12px;
    color: var(--vscode-errorForeground);
    padding: 10px 12px;
    border: 1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-panel-border));
    border-radius: 4px;
    word-break: break-word;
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
  <div class="app">
    <header class="topbar">
      <div class="topbar-left">
        <h1 class="brand-title">UniSearch</h1>
        <nav class="top-tabs" role="tablist" aria-label="视图切换">
          <button id="tabBtnBrowser" class="top-tab usr-btn-ico active" type="button" role="tab" aria-selected="true" data-tab="browser">${svgIcon('globe')}<span>研究浏览</span></button>
          <button id="tabBtnObserver" class="top-tab usr-btn-ico" type="button" role="tab" aria-selected="false" data-tab="observer">${svgIcon('eye')}<span>Agent 检索观察</span></button>
        </nav>
      </div>
      <div id="connBadge" class="conn-badge" title="UniEngine Gateway 连接状态">
        <span id="connDot" class="status-dot"></span>
        <span id="connLabel">连接中</span>
      </div>
    </header>

    <div id="browserNotice" class="notice-bar" role="status">
      <span id="browserNoticeText"></span>
      <button id="btnDismissNotice" class="icon-btn" type="button" title="关闭提示" aria-label="关闭提示">×</button>
    </div>

    <!-- Pane 1: Browser -->
    <section id="paneBrowser" class="pane active" aria-label="研究浏览">
      <div class="address-bar">
        <div class="nav-group">
          <button id="btnBack" class="icon-btn" type="button" title="后退" aria-label="后退" disabled>
            ${svgIcon('arrow-left')}
          </button>
          <button id="btnForward" class="icon-btn" type="button" title="前进" aria-label="前进" disabled>
            ${svgIcon('arrow-right')}
          </button>
          <button id="btnReload" class="icon-btn" type="button" title="重新加载" aria-label="重新加载" disabled>
            ${svgIcon('refresh')}
          </button>
        </div>

        <input id="omniboxInput" class="omnibox" type="text" placeholder="输入关键词搜索，或粘贴网址直接阅读" aria-label="地址或搜索框" />
        <button id="btnGo" class="secondary-btn" type="button" title="搜索或前往网页">前往</button>

        <div class="segmented mode-toggle" role="group" aria-label="浏览模式">
          <button id="modeBtnReader" class="seg-btn usr-btn-ico active" type="button" data-browser-mode="reader" title="轻量阅读器与搜索结果模式">${svgIcon('reader', 'usr-ico-sm')}<span>阅读器</span></button>
          <button id="modeBtnCdp" class="seg-btn usr-btn-ico" type="button" data-browser-mode="cdp" title="嵌入式实时浏览器视口">${svgIcon('globe', 'usr-ico-sm')}<span>实时浏览器</span></button>
        </div>

        <div class="action-group">
          <span id="cdpStatusIndicator" class="cdp-status-pill cdp-only" title="实时浏览器内核状态">
            <span id="cdpStatusDot" class="status-dot"></span>
            <span id="cdpStatusText">未启动</span>
          </span>
          <button id="btnCdpStop" class="icon-btn cdp-only" type="button" title="停止内核并释放内存" aria-label="停止内核" disabled>
            ${svgIcon('stop')}
          </button>
          <button id="btnAddToUswl" class="icon-btn" type="button" title="收入 .uswl 网址集合" aria-label="收入 .uswl 网址集合" disabled>
            ${svgIcon('link-add')}
          </button>
          <button id="btnSaveSnapshot" class="icon-btn" type="button" title="保存网页快照" aria-label="保存网页快照" disabled>
            ${svgIcon('snapshot')}
          </button>
          <button id="btnBookmark" class="icon-btn" type="button" title="收藏当前页面" aria-label="收藏当前页面" disabled>
            ${svgIcon('bookmark')}
          </button>
          <button id="btnClip" class="icon-btn" type="button" title="剪藏到 Materials" aria-label="剪藏到 Materials" disabled>
            ${svgIcon('clip')}
          </button>
          <button id="btnOpenExternal" class="icon-btn" type="button" title="在系统浏览器中外部打开" aria-label="外部打开" disabled>
            ${svgIcon('external')}
          </button>
        </div>
      </div>

      <main id="readerBody" class="browser-body">
        <div id="startPage" class="start-page">
          <div class="start-hero">
            <h2 class="start-title usr-btn-ico">${svgIcon('home')}<span>UniSearch 起始页</span></h2>
            <div class="start-search-bar">
              <input id="startSearchInput" class="start-search-input" type="text" placeholder="输入网址或研究关键词，回车开始…" aria-label="起始页搜索框" />
              <button id="btnStartSearch" class="primary-btn usr-btn-ico" type="button" title="开始检索或前往网页">${svgIcon('search', 'usr-ico-sm')}<span>搜索</span></button>
            </div>
          </div>

          <div class="start-grid">
            <section class="start-card" aria-label="网址集合">
              <h3 class="start-card-title">网址集合 (.uswl)</h3>
              <div id="startUswlList" class="start-list">
                <div class="start-empty">暂无网址集合</div>
              </div>
            </section>
            <section class="start-card" aria-label="最近 Agent 检索">
              <h3 class="start-card-title">最近 Agent 检索</h3>
              <div id="startAgentList" class="start-list">
                <div class="start-empty">暂无最近检索</div>
              </div>
            </section>
          </div>
        </div>

        <div id="browserContent" class="browser-container" hidden></div>
      </main>

      <div id="cdpViewportStage" class="cdp-stage" tabindex="0" aria-label="实时浏览器视口">
        <canvas id="cdpCanvas" class="cdp-canvas"></canvas>
        <input id="cdpImeInput" class="cdp-ime-input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" aria-label="实时浏览器文本输入" />
        <div id="cdpOverlay" class="cdp-overlay">
          <span id="cdpOverlayText" class="cdp-overlay-text">正在启动实时浏览器…</span>
          <div id="cdpOverlayActions" class="cdp-overlay-actions">
            <button id="btnCdpRetry" class="primary-btn" type="button">重试启动</button>
            <button id="btnCdpOverlayExternal" class="cdp-secondary-btn" type="button">外部打开</button>
          </div>
        </div>
      </div>
    </section>

    <!-- Pane 2: Agent Observer -->
    <section id="paneObserver" class="pane" aria-label="Agent 检索观察">
      <div class="observer-toolbar">
        <div class="segmented" role="group" aria-label="来源筛选">
          <button id="filterActorAgent" class="seg-btn active" type="button" data-actor-filter="agent">仅 Agent</button>
          <button id="filterActorAll" class="seg-btn" type="button" data-actor-filter="all">全部</button>
          <button id="filterActorUser" class="seg-btn" type="button" data-actor-filter="user">仅用户</button>
        </div>

        <div class="observer-right-tools">
          <span id="observerCount">0 条</span>
          <button id="btnObserverRefresh" class="icon-btn" type="button" title="刷新检索动态" aria-label="刷新检索动态">
            ${svgIcon('refresh')}
          </button>
        </div>
      </div>

      <div class="observer-split">
        <div id="observerEventsList" class="observer-list-pane">
          <div class="empty-state"><span>暂无检索记录。</span></div>
        </div>
        <aside id="observerInspector" class="observer-inspector" aria-label="检索详情">
          <div class="empty-state"><span>点击左侧任意记录查看检索详情。</span></div>
        </aside>
      </div>
    </section>
  </div>

<script nonce="${safeNonce}">
(function () {
  const vscode = acquireVsCodeApi();

  let state = {
    activeView: 'browser',
    browserMode: 'reader',
    connected: true,
    serverUrl: '',
    tabs: [],
    activeTabId: '',
    bookmarks: [],
    uswlCollections: [],
    observerActor: 'agent',
    events: [],
    selectedEventId: '',
    cdpStarting: false,
    cdpStatus: {
      running: false,
      available: true,
      binaryName: '',
      url: '',
      title: '',
      viewport: { width: 1280, height: 800 },
      screencastActive: false,
      hasFrame: false,
      lastError: '',
    },
  };

  let cdpHasDrawnFrame = false;
  let cdpFrameDecoding = false;
  let cdpPendingFrame = null;
  let cdpRafId = 0;
  let cdpLastMouseMoveAt = 0;
  let cdpResizeTimer = null;
  let cdpLastSentWidth = 0;
  let cdpLastSentHeight = 0;
  let cdpLastSentDpr = 1;
  let cdpImeComposing = false;
  const cdpWheelBatch = {
    dx: 0,
    dy: 0,
    x: 0,
    y: 0,
    modifiers: 0,
    timer: null,
  };
  const cdpFrameImg = new Image();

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

  function shortUrl(url, maxLen) {
    const limit = maxLen || 64;
    if (!url) return '';
    try {
      const u = new URL(/^https?:\\/\\//i.test(url) ? url : 'https://' + url);
      const host = u.hostname.replace(/^www\\./i, '');
      const p = u.pathname === '/' ? '' : u.pathname;
      const out = host + p;
      return out.length > limit ? out.slice(0, limit - 1) + '…' : out;
    } catch {
      return url.length > limit ? url.slice(0, limit - 1) + '…' : url;
    }
  }

  function extractHost(url) {
    if (!url) return '';
    try {
      const u = new URL(/^https?:\\/\\//i.test(url) ? url : 'https://' + url);
      return u.hostname.replace(/^www\\./i, '');
    } catch {
      return url;
    }
  }

  function showNotice(text, isError) {
    const bar = el('browserNotice');
    const txt = el('browserNoticeText');
    if (!bar || !txt) return;
    if (!text) {
      bar.classList.remove('visible', 'error');
      return;
    }
    txt.textContent = text;
    bar.classList.add('visible');
    if (isError) bar.classList.add('error');
    else bar.classList.remove('error');
  }

  function activeTab() {
    return state.tabs.find(function (t) { return t.id === state.activeTabId; }) || state.tabs[0] || null;
  }

  function setTopView(view) {
    state.activeView = view === 'observer' ? 'observer' : 'browser';
    const isBrowser = state.activeView === 'browser';
    const bBtn = el('tabBtnBrowser');
    const oBtn = el('tabBtnObserver');
    const bPane = el('paneBrowser');
    const oPane = el('paneObserver');
    if (bBtn) { bBtn.classList.toggle('active', isBrowser); bBtn.setAttribute('aria-selected', String(isBrowser)); }
    if (oBtn) { oBtn.classList.toggle('active', !isBrowser); oBtn.setAttribute('aria-selected', String(!isBrowser)); }
    if (bPane) bPane.classList.toggle('active', isBrowser);
    if (oPane) oPane.classList.toggle('active', !isBrowser);
  }

  function renderConnection() {
    const dot = el('connDot');
    const label = el('connLabel');
    const badge = el('connBadge');
    if (dot) {
      dot.className = 'status-dot ' + (state.connected ? 'ok' : 'error');
    }
    if (label) {
      label.textContent = state.connected ? '在线' : '离线';
    }
    if (badge) {
      badge.title = state.serverUrl || 'UniEngine Gateway';
    }
  }

  function renderToolbar() {
    const tab = activeTab();
    const isCdp = state.browserMode === 'cdp';
    const cdp = state.cdpStatus || {};
    const pane = el('paneBrowser');
    if (pane) pane.classList.toggle('cdp-mode', isCdp);

    const modeBtnReader = el('modeBtnReader');
    const modeBtnCdp = el('modeBtnCdp');
    if (modeBtnReader) modeBtnReader.classList.toggle('active', !isCdp);
    if (modeBtnCdp) modeBtnCdp.classList.toggle('active', isCdp);

    const omnibox = el('omniboxInput');
    const btnBack = el('btnBack');
    const btnForward = el('btnForward');
    const btnReload = el('btnReload');
    const btnBookmark = el('btnBookmark');
    const btnAddToUswl = el('btnAddToUswl');
    const btnSaveSnapshot = el('btnSaveSnapshot');
    const btnClip = el('btnClip');
    const btnExternal = el('btnOpenExternal');
    const btnCdpStop = el('btnCdpStop');
    const cdpStatusDot = el('cdpStatusDot');
    const cdpStatusText = el('cdpStatusText');
    const cdpStatusIndicator = el('cdpStatusIndicator');

    const cdpUrl = typeof cdp.url === 'string' && !/^about:/i.test(cdp.url) ? cdp.url : '';
    const currentUrl = isCdp
      ? (cdpUrl || (tab && tab.url ? tab.url : ''))
      : (tab && tab.kind === 'page' ? (tab.url || '') : '');
    const currentInput = isCdp
      ? (cdpUrl || (tab ? (tab.url || tab.query || '') : ''))
      : (tab ? (tab.url || tab.query || '') : '');

    if (omnibox) {
      omnibox.placeholder = isCdp
        ? '输入网址前往实时页面，或输入关键词搜索'
        : '输入关键词搜索，或粘贴网址直接阅读';
      if (document.activeElement !== omnibox) {
        omnibox.value = currentInput;
      }
    }

    if (isCdp) {
      const running = Boolean(cdp.running);
      if (btnBack) btnBack.disabled = !running;
      if (btnForward) btnForward.disabled = !running;
      if (btnReload) btnReload.disabled = !running;
      if (btnCdpStop) btnCdpStop.disabled = !running;

      if (cdpStatusDot && cdpStatusText) {
        if (state.cdpStarting) {
          cdpStatusDot.className = 'status-dot running';
          cdpStatusText.textContent = '启动中';
        } else if (running) {
          cdpStatusDot.className = 'status-dot ok';
          cdpStatusText.textContent = '运行中';
        } else if (cdp.available === false || cdp.lastError) {
          cdpStatusDot.className = 'status-dot error';
          cdpStatusText.textContent = '不可用';
        } else {
          cdpStatusDot.className = 'status-dot';
          cdpStatusText.textContent = '未启动';
        }
      }
      if (cdpStatusIndicator) {
        const vp = cdp.viewport || {};
        const tipParts = [];
        if (cdp.binaryName) tipParts.push(cdp.binaryName);
        if (vp.width && vp.height) tipParts.push(vp.width + 'x' + vp.height);
        if (cdp.lastError) tipParts.push(cdp.lastError);
        cdpStatusIndicator.title = tipParts.length > 0 ? tipParts.join(' · ') : '实时浏览器内核状态';
      }
    } else {
      if (btnBack) btnBack.disabled = !(tab && tab.canBack);
      if (btnForward) btnForward.disabled = !(tab && tab.canForward);
      if (btnReload) btnReload.disabled = !(tab && (tab.url || tab.query));
      if (btnCdpStop) btnCdpStop.disabled = true;
    }

    const hasPage = Boolean(currentUrl);
    if (btnAddToUswl) btnAddToUswl.disabled = !hasPage;
    if (btnSaveSnapshot) btnSaveSnapshot.disabled = isCdp ? !(cdp.running && hasPage) : !hasPage;
    if (btnBookmark) {
      btnBookmark.disabled = !hasPage;
      const isBookmarked = hasPage && state.bookmarks.some(function (b) { return b.url === currentUrl; });
      btnBookmark.classList.toggle('active', isBookmarked);
      btnBookmark.title = isBookmarked ? '取消收藏' : '收藏当前页面';
    }
    if (btnClip) btnClip.disabled = isCdp ? !(cdp.running && hasPage) : !hasPage;
    if (btnExternal) btnExternal.disabled = isCdp ? false : !hasPage;
  }

  function renderCdpOverlay() {
    const overlay = el('cdpOverlay');
    const textEl = el('cdpOverlayText');
    const actionsEl = el('cdpOverlayActions');
    const retryBtn = el('btnCdpRetry');
    if (!overlay || !textEl || !actionsEl) return;

    if (state.browserMode !== 'cdp') {
      overlay.classList.remove('visible');
      return;
    }

    const cdp = state.cdpStatus || {};
    if (cdp.running && cdpHasDrawnFrame) {
      overlay.classList.remove('visible');
      return;
    }

    overlay.classList.add('visible');
    if (state.cdpStarting) {
      textEl.textContent = '正在启动实时浏览器内核…';
      textEl.classList.remove('error');
      actionsEl.style.display = 'none';
      return;
    }
    if (cdp.running && !cdpHasDrawnFrame) {
      textEl.textContent = '正在同步实时画面…';
      textEl.classList.remove('error');
      actionsEl.style.display = 'none';
      return;
    }
    if (cdp.available === false || cdp.lastError) {
      textEl.textContent = cdp.lastError || '未检测到可用的 Chromium 内核，可重试或在外部浏览器打开。';
      textEl.classList.add('error');
      actionsEl.style.display = 'inline-flex';
      if (retryBtn) retryBtn.textContent = '重试启动';
      return;
    }
    textEl.textContent = '实时浏览器内核已停止。';
    textEl.classList.remove('error');
    actionsEl.style.display = 'inline-flex';
    if (retryBtn) retryBtn.textContent = '启动内核';
  }

  function getCdpDpr() {
    return Math.min(2, window.devicePixelRatio || 1);
  }

  function measureCdpStageSize() {
    const stage = el('cdpViewportStage');
    const dpr = getCdpDpr();
    if (!stage) return { width: 1280, height: 800, deviceScaleFactor: dpr };
    const rect = stage.getBoundingClientRect();
    const w = Math.round(rect.width || 0);
    const h = Math.round(rect.height || 0);
    if (w >= 200 && h >= 160) {
      return {
        width: Math.min(2560, Math.max(320, w)),
        height: Math.min(1600, Math.max(240, h)),
        deviceScaleFactor: dpr,
      };
    }
    return { width: 1280, height: 800, deviceScaleFactor: dpr };
  }

  function syncCanvasRetinaBuffer(canvas, fallbackW, fallbackH) {
    const stage = el('cdpViewportStage');
    const dpr = getCdpDpr();
    let cssWidth = fallbackW || 1280;
    let cssHeight = fallbackH || 800;
    if (stage) {
      const rect = stage.getBoundingClientRect();
      if (rect && rect.width >= 100 && rect.height >= 100) {
        cssWidth = rect.width;
        cssHeight = rect.height;
      }
    }
    const targetW = Math.max(1, Math.round(cssWidth * dpr));
    const targetH = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
  }

  function base64ToBlob(base64, mimeType) {
    const binStr = atob(base64);
    const len = binStr.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
      bytes[i] = binStr.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
  }

  function mapCanvasCoords(clientX, clientY) {
    const canvas = el('cdpCanvas');
    const vp = (state.cdpStatus && state.cdpStatus.viewport) || { width: 1280, height: 800 };
    const vpW = vp.width > 0 ? vp.width : 1280;
    const vpH = vp.height > 0 ? vp.height : 800;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    const normX = (clientX - rect.left) / rect.width;
    const normY = (clientY - rect.top) / rect.height;
    const x = Math.round(Math.max(0, Math.min(vpW, normX * vpW)));
    const y = Math.round(Math.max(0, Math.min(vpH, normY * vpH)));
    return { x: x, y: y };
  }

  function getEventModifiers(e) {
    return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
  }

  function mapMouseButton(btn) {
    if (btn === 0) return 'left';
    if (btn === 1) return 'middle';
    if (btn === 2) return 'right';
    return 'none';
  }

  function sendCdpInput(payload) {
    if (state.browserMode !== 'cdp' || !state.cdpStatus || !state.cdpStatus.running) return;
    vscode.postMessage({ type: 'cdpInput', payload: payload });
  }

  function paintCdpSourceToCanvas(source, fallbackW, fallbackH) {
    const canvas = el('cdpCanvas');
    if (canvas) {
      syncCanvasRetinaBuffer(canvas, fallbackW, fallbackH);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      }
    }
    cdpHasDrawnFrame = true;
    renderCdpOverlay();
  }

  function finishCdpFrameDecode() {
    cdpFrameDecoding = false;
    if (cdpPendingFrame && !cdpRafId) {
      cdpRafId = requestAnimationFrame(flushPendingCdpFrame);
    }
  }

  function decodeFrameWithImageFallback(frame, fmt) {
    cdpFrameImg.onload = function () {
      const vp = (state.cdpStatus && state.cdpStatus.viewport) || { width: 1280, height: 800 };
      paintCdpSourceToCanvas(cdpFrameImg, frame.width || vp.width, frame.height || vp.height);
      finishCdpFrameDecode();
    };
    cdpFrameImg.onerror = function () {
      finishCdpFrameDecode();
    };
    cdpFrameImg.src = 'data:image/' + fmt + ';base64,' + frame.data;
  }

  function flushPendingCdpFrame() {
    cdpRafId = 0;
    if (cdpFrameDecoding || !cdpPendingFrame) return;
    const frame = cdpPendingFrame;
    cdpPendingFrame = null;
    if (!frame || typeof frame.data !== 'string' || !frame.data) return;

    cdpFrameDecoding = true;
    const fmt = frame.format === 'png' ? 'png' : 'jpeg';
    const mime = 'image/' + fmt;

    if (typeof createImageBitmap === 'function' && typeof Blob === 'function') {
      try {
        const blob = base64ToBlob(frame.data, mime);
        createImageBitmap(blob).then(function (bitmap) {
          const vp = (state.cdpStatus && state.cdpStatus.viewport) || { width: 1280, height: 800 };
          paintCdpSourceToCanvas(bitmap, frame.width || vp.width, frame.height || vp.height);
          if (typeof bitmap.close === 'function') bitmap.close();
          finishCdpFrameDecode();
        }).catch(function () {
          decodeFrameWithImageFallback(frame, fmt);
        });
        return;
      } catch {
        // Fall through to Image() fallback
      }
    }
    decodeFrameWithImageFallback(frame, fmt);
  }

  function drawCdpFrame(frame) {
    if (!frame || typeof frame.data !== 'string' || !frame.data) return;
    cdpPendingFrame = frame;
    if (!cdpFrameDecoding && !cdpRafId) {
      cdpRafId = requestAnimationFrame(flushPendingCdpFrame);
    }
  }

  function renderStartPage() {
    const uswlList = el('startUswlList');
    if (uswlList) {
      uswlList.textContent = '';
      const cols = Array.isArray(state.uswlCollections) ? state.uswlCollections : [];
      const flatLinks = [];
      for (const col of cols) {
        const links = Array.isArray(col.links) ? col.links : [];
        for (const lk of links) {
          if (lk && lk.url) {
            flatLinks.push({ url: lk.url, title: lk.title || '', colName: col.name || '' });
          }
          if (flatLinks.length >= 6) break;
        }
        if (flatLinks.length >= 6) break;
      }

      if (flatLinks.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'start-empty';
        empty.textContent = '暂无网址集合';
        uswlList.appendChild(empty);
      } else {
        for (const item of flatLinks) {
          const row = document.createElement('div');
          row.className = 'start-item';
          row.setAttribute('role', 'button');
          row.setAttribute('tabindex', '0');
          row.title = item.url;

          const main = document.createElement('div');
          main.className = 'start-item-main';

          const title = document.createElement('div');
          title.className = 'start-item-title';
          title.textContent = item.title || shortUrl(item.url, 48);

          const meta = document.createElement('div');
          meta.className = 'start-item-meta';
          meta.textContent = [item.colName, extractHost(item.url)].filter(Boolean).join(' · ');

          main.appendChild(title);
          main.appendChild(meta);
          row.appendChild(main);

          const openLink = function () {
            vscode.postMessage({ type: 'fetchUrl', url: item.url, title: item.title });
          };
          row.addEventListener('click', openLink);
          row.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openLink();
            }
          });
          uswlList.appendChild(row);
        }
      }
    }

    const agentList = el('startAgentList');
    if (agentList) {
      agentList.textContent = '';
      const evs = (Array.isArray(state.events) ? state.events : [])
        .filter(function (ev) { return ev && ev.actor === 'agent'; })
        .slice(0, 5);

      if (evs.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'start-empty';
        empty.textContent = '暂无最近检索';
        agentList.appendChild(empty);
      } else {
        for (const ev of evs) {
          const row = document.createElement('div');
          row.className = 'start-item';
          row.setAttribute('role', 'button');
          row.setAttribute('tabindex', '0');
          row.title = ev.url || ev.query || ev.title || '';

          const main = document.createElement('div');
          main.className = 'start-item-main';

          const title = document.createElement('div');
          title.className = 'start-item-title';
          title.textContent = ev.query || ev.title || shortUrl(ev.url || '', 48) || '检索记录';

          const meta = document.createElement('div');
          meta.className = 'start-item-meta';
          const who = ev.agentName || 'Agent';
          const kindLabel = ev.kind === 'fetch' ? '读取' : '搜索';
          const rel = formatRelTime(ev.createdAt);
          meta.textContent = [who, kindLabel, rel].filter(Boolean).join(' · ');

          main.appendChild(title);
          main.appendChild(meta);
          row.appendChild(main);

          const inspect = function () {
            vscode.postMessage({ type: 'inspectEvent', eventId: ev.id || '' });
          };
          row.addEventListener('click', inspect);
          row.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              inspect();
            }
          });
          agentList.appendChild(row);
        }
      }
    }
  }

  function renderBrowserContent() {
    const startPage = el('startPage');
    const container = el('browserContent');
    if (!container) return;

    const tab = activeTab();
    const isStartState = !tab || (!tab.loading && !tab.error && tab.kind === 'empty' && !tab.url && !tab.query);

    if (startPage) {
      startPage.hidden = !isStartState;
    }
    container.hidden = isStartState;

    if (isStartState) {
      renderStartPage();
      return;
    }

    container.textContent = '';

    if (tab.loading) {
      const loading = document.createElement('div');
      loading.className = 'loading-line';
      loading.textContent = tab.loadingText || '正在加载…';
      container.appendChild(loading);
      return;
    }

    if (tab.error) {
      const errBox = document.createElement('div');
      errBox.className = 'inspector-error';
      errBox.textContent = tab.error;
      container.appendChild(errBox);
      return;
    }

    if (tab.kind === 'search') {
      const results = Array.isArray(tab.results) ? tab.results : [];
      const meta = document.createElement('div');
      meta.className = 'results-meta';
      const parts = ['共 ' + results.length + ' 条结果'];
      if (typeof tab.latencyMs === 'number') parts.push(tab.latencyMs + ' ms');
      meta.textContent = parts.join(' · ');
      container.appendChild(meta);

      if (results.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = '未找到匹配的检索结果。';
        container.appendChild(empty);
        return;
      }

      const list = document.createElement('div');
      list.className = 'results-list';
      for (const item of results) {
        const card = document.createElement('article');
        card.className = 'result-card';
        card.setAttribute('tabindex', '0');
        card.title = item.url || '';

        const title = document.createElement('div');
        title.className = 'result-title';
        title.textContent = item.title || shortUrl(item.url || '');

        const domain = document.createElement('div');
        domain.className = 'result-domain';
        domain.textContent = item.domain || shortUrl(item.url || '', 72);

        const snippet = document.createElement('div');
        snippet.className = 'result-snippet';
        snippet.textContent = item.snippet || '';

        card.appendChild(title);
        card.appendChild(domain);
        if (item.snippet) card.appendChild(snippet);

        const openResult = function () {
          if (!item.url) return;
          vscode.postMessage({ type: 'fetchUrl', url: item.url, title: item.title || '' });
        };
        card.addEventListener('click', openResult);
        card.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openResult();
          }
        });
        list.appendChild(card);
      }
      container.appendChild(list);
      return;
    }

    if (tab.kind === 'page') {
      const header = document.createElement('div');
      header.className = 'reader-header';

      const h = document.createElement('h2');
      h.className = 'reader-title';
      h.textContent = tab.title || shortUrl(tab.url || '');

      const meta = document.createElement('div');
      meta.className = 'reader-meta';
      const metaParts = [shortUrl(tab.url || '', 80)];
      if (typeof tab.latencyMs === 'number') metaParts.push(tab.latencyMs + ' ms');
      meta.textContent = metaParts.join(' · ');
      meta.title = tab.url || '';

      header.appendChild(h);
      header.appendChild(meta);
      container.appendChild(header);

      const article = document.createElement('article');
      article.className = 'reader-article';
      // safeHtml is pre-escaped & sanitized on the extension host via renderSafeMarkdownToHtml
      article.innerHTML = tab.safeHtml || '<p>暂无可阅读正文内容</p>';
      article.addEventListener('click', function (e) {
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;
        const anchor = target.closest('a[data-nav-url]');
        if (!anchor) return;
        e.preventDefault();
        const navUrl = anchor.getAttribute('data-nav-url');
        if (navUrl) {
          vscode.postMessage({ type: 'fetchUrl', url: navUrl, title: anchor.textContent || '' });
        }
      });
      container.appendChild(article);

      const links = Array.isArray(tab.links) ? tab.links : [];
      if (links.length > 0) {
        const drawer = document.createElement('details');
        drawer.id = 'pageLinksDrawer';
        drawer.className = 'links-drawer';

        const summary = document.createElement('summary');
        summary.textContent = '页面链接 (' + links.length + ')';
        drawer.appendChild(summary);

        const list = document.createElement('div');
        list.className = 'links-drawer-list';
        for (const lk of links.slice(0, 60)) {
          if (!lk || !lk.url) continue;
          const row = document.createElement('div');
          row.className = 'drawer-link-row';
          row.title = lk.url;

          const text = document.createElement('span');
          text.className = 'drawer-link-text';
          text.textContent = lk.text || shortUrl(lk.url, 56);

          const host = document.createElement('span');
          host.className = 'drawer-link-host';
          host.textContent = extractHost(lk.url);

          row.appendChild(text);
          row.appendChild(host);
          row.addEventListener('click', function () {
            vscode.postMessage({ type: 'fetchUrl', url: lk.url, title: lk.text || '' });
          });
          list.appendChild(row);
        }
        drawer.appendChild(list);
        container.appendChild(drawer);
      }
      return;
    }

    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = '输入关键词或网址开始研究浏览。';
    container.appendChild(empty);
  }

  function filteredObserverEvents() {
    const list = Array.isArray(state.events) ? state.events : [];
    if (state.observerActor === 'all') return list;
    return list.filter(function (ev) { return ev.actor === state.observerActor; });
  }

  function renderObserver() {
    const filterButtons = document.querySelectorAll('[data-actor-filter]');
    filterButtons.forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-actor-filter') === state.observerActor);
    });

    const filtered = filteredObserverEvents();
    const countEl = el('observerCount');
    if (countEl) countEl.textContent = filtered.length + ' 条';

    const listEl = el('observerEventsList');
    if (listEl) {
      listEl.textContent = '';
      if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = '暂无匹配的检索记录。';
        listEl.appendChild(empty);
      } else {
        for (const ev of filtered) {
          const row = document.createElement('div');
          row.className = 'obs-row' + (ev.id === state.selectedEventId ? ' selected' : '');
          row.setAttribute('role', 'button');
          row.setAttribute('tabindex', '0');
          row.title = ev.url || ev.query || '';

          const dot = document.createElement('span');
          const st = String(ev.status || '').toLowerCase();
          dot.className = 'status-dot ' + (st === 'ok' ? 'ok' : st === 'error' ? 'error' : 'running');

          const badge = document.createElement('span');
          badge.className = 'obs-badge';
          badge.textContent = ev.actor === 'user' ? '用户' : (ev.agentName || 'Agent');
          if (ev.agentSlotId) badge.title = ev.agentSlotId;

          const kind = document.createElement('span');
          kind.className = 'obs-kind';
          kind.textContent = ev.kind === 'fetch' ? '读取' : '搜索';

          const target = document.createElement('span');
          target.className = 'obs-target';
          target.textContent = ev.query || shortUrl(ev.url || '', 64) || ev.title || '—';
          if (ev.url) target.title = ev.url;

          const latency = document.createElement('span');
          latency.className = 'obs-latency';
          latency.textContent = typeof ev.latencyMs === 'number' ? (ev.latencyMs + ' ms') : '';

          const time = document.createElement('span');
          time.className = 'obs-time';
          time.textContent = formatRelTime(ev.createdAt);
          time.title = formatFullTime(ev.createdAt);

          row.appendChild(dot);
          row.appendChild(badge);
          row.appendChild(kind);
          row.appendChild(target);
          row.appendChild(latency);
          row.appendChild(time);

          const selectRow = function () {
            state.selectedEventId = ev.id;
            renderObserver();
          };
          row.addEventListener('click', selectRow);
          row.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              selectRow();
            }
          });
          listEl.appendChild(row);
        }
      }
    }

    renderInspector(filtered);
  }

  function renderInspector(filtered) {
    const panel = el('observerInspector');
    if (!panel) return;
    panel.textContent = '';

    const selected = filtered.find(function (ev) { return ev.id === state.selectedEventId; })
      || (state.events || []).find(function (ev) { return ev.id === state.selectedEventId; })
      || null;

    if (!selected) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = '点击左侧任意记录查看检索详情。';
      panel.appendChild(empty);
      return;
    }

    const secTitle = document.createElement('h3');
    secTitle.className = 'inspector-section-title';
    secTitle.textContent = '检索详情';
    panel.appendChild(secTitle);

    const mainTitle = document.createElement('div');
    mainTitle.className = 'inspector-main-title';
    mainTitle.textContent = selected.query || selected.title || selected.url || '未命名事件';
    panel.appendChild(mainTitle);

    const grid = document.createElement('div');
    grid.className = 'inspector-meta-grid';
    const kvRows = [
      ['来源', selected.actor === 'user' ? '用户' : (selected.agentName || 'Agent')],
      ['类型', selected.kind === 'fetch' ? '网页读取' : '关键词搜索'],
      ['状态', selected.status === 'ok' ? '完成' : selected.status === 'error' ? '失败' : '进行中'],
      ['耗时', typeof selected.latencyMs === 'number' ? (selected.latencyMs + ' ms') : '—'],
      ['时间', formatRelTime(selected.createdAt) || '—'],
    ];
    if (typeof selected.resultCount === 'number') {
      kvRows.push(['结果数', String(selected.resultCount)]);
    }
    if (selected.url) {
      kvRows.push(['目标网址', shortUrl(selected.url, 40)]);
    }
    for (const pair of kvRows) {
      const kv = document.createElement('div');
      kv.className = 'inspector-kv';
      const k = document.createElement('span');
      k.className = 'inspector-k';
      k.textContent = pair[0];
      const v = document.createElement('span');
      v.className = 'inspector-v';
      v.textContent = pair[1];
      if (pair[0] === '目标网址' && selected.url) v.title = selected.url;
      if (pair[0] === '时间') v.title = formatFullTime(selected.createdAt);
      kv.appendChild(k);
      kv.appendChild(v);
      grid.appendChild(kv);
    }
    panel.appendChild(grid);

    if (selected.snippet) {
      const snip = document.createElement('div');
      snip.className = 'inspector-snippet';
      snip.textContent = selected.snippet;
      panel.appendChild(snip);
    }

    if (selected.error) {
      const err = document.createElement('div');
      err.className = 'inspector-error';
      err.textContent = selected.error;
      panel.appendChild(err);
    }

    if (selected.url || selected.query) {
      const openBtn = document.createElement('button');
      openBtn.id = 'btnInspectOpenInBrowser';
      openBtn.className = 'primary-btn';
      openBtn.type = 'button';
      openBtn.textContent = '在浏览器中查看';
      openBtn.addEventListener('click', function () {
        vscode.postMessage({
          type: 'openEventInBrowser',
          url: selected.url || '',
          query: selected.query || '',
          title: selected.title || '',
        });
      });
      panel.appendChild(openBtn);
    }
  }

  function renderAll() {
    setTopView(state.activeView);
    renderConnection();
    renderToolbar();
    renderCdpOverlay();
    renderBrowserContent();
    renderObserver();
  }

  function submitOmnibox() {
    const omnibox = el('omniboxInput');
    if (!omnibox) return;
    const raw = String(omnibox.value || '').trim();
    if (!raw) return;
    vscode.postMessage({ type: 'navigate', input: raw });
  }

  function submitStartSearch() {
    const input = el('startSearchInput');
    if (!input) return;
    const raw = String(input.value || '').trim();
    if (!raw) return;
    input.value = '';
    vscode.postMessage({ type: 'navigate', input: raw });
  }

  function focusCdpInput() {
    const ime = el('cdpImeInput');
    if (ime && typeof ime.focus === 'function') {
      try {
        ime.focus({ preventScroll: true });
      } catch {
        ime.focus();
      }
    }
  }

  function scheduleCdpResize() {
    if (cdpResizeTimer) clearTimeout(cdpResizeTimer);
    cdpResizeTimer = setTimeout(function () {
      cdpResizeTimer = null;
      if (state.browserMode !== 'cdp' || !state.cdpStatus || !state.cdpStatus.running) return;
      const sz = measureCdpStageSize();
      if (sz.width === cdpLastSentWidth && sz.height === cdpLastSentHeight && sz.deviceScaleFactor === cdpLastSentDpr) return;
      cdpLastSentWidth = sz.width;
      cdpLastSentHeight = sz.height;
      cdpLastSentDpr = sz.deviceScaleFactor;
      const canvas = el('cdpCanvas');
      if (canvas) syncCanvasRetinaBuffer(canvas, sz.width, sz.height);
      vscode.postMessage({
        type: 'cdpResize',
        width: sz.width,
        height: sz.height,
        deviceScaleFactor: sz.deviceScaleFactor,
      });
    }, 300);
  }

  function bindCdpViewportEvents() {
    const stage = el('cdpViewportStage');
    const canvas = el('cdpCanvas');
    const imeInput = el('cdpImeInput');

    if (canvas) {
      canvas.addEventListener('mousedown', function (e) {
        focusCdpInput();
        const pt = mapCanvasCoords(e.clientX, e.clientY);
        sendCdpInput({
          type: 'mousePressed',
          x: pt.x,
          y: pt.y,
          button: mapMouseButton(e.button),
          clickCount: e.detail || 1,
          modifiers: getEventModifiers(e),
        });
      });

      canvas.addEventListener('mouseup', function (e) {
        const pt = mapCanvasCoords(e.clientX, e.clientY);
        sendCdpInput({
          type: 'mouseReleased',
          x: pt.x,
          y: pt.y,
          button: mapMouseButton(e.button),
          clickCount: e.detail || 1,
          modifiers: getEventModifiers(e),
        });
      });

      canvas.addEventListener('mousemove', function (e) {
        const now = Date.now();
        if (now - cdpLastMouseMoveAt < 33) return;
        cdpLastMouseMoveAt = now;
        const pt = mapCanvasCoords(e.clientX, e.clientY);
        sendCdpInput({
          type: 'mouseMoved',
          x: pt.x,
          y: pt.y,
          modifiers: getEventModifiers(e),
        });
      });

      canvas.addEventListener('wheel', function (e) {
        if (state.browserMode !== 'cdp' || !state.cdpStatus || !state.cdpStatus.running) return;
        e.preventDefault();
        const pt = mapCanvasCoords(e.clientX, e.clientY);
        cdpWheelBatch.dx += Number(e.deltaX || 0);
        cdpWheelBatch.dy += Number(e.deltaY || 0);
        cdpWheelBatch.x = pt.x;
        cdpWheelBatch.y = pt.y;
        cdpWheelBatch.modifiers = getEventModifiers(e);
        if (!cdpWheelBatch.timer) {
          cdpWheelBatch.timer = setTimeout(function () {
            cdpWheelBatch.timer = null;
            const dx = Math.round(cdpWheelBatch.dx);
            const dy = Math.round(cdpWheelBatch.dy);
            const x = cdpWheelBatch.x;
            const y = cdpWheelBatch.y;
            const modifiers = cdpWheelBatch.modifiers;
            cdpWheelBatch.dx = 0;
            cdpWheelBatch.dy = 0;
            if (dx !== 0 || dy !== 0) {
              sendCdpInput({
                type: 'mouseWheel',
                x: x,
                y: y,
                deltaX: dx,
                deltaY: dy,
                modifiers: modifiers,
              });
            }
          }, 50);
        }
      }, { passive: false });

      canvas.addEventListener('contextmenu', function (e) {
        if (state.browserMode === 'cdp') e.preventDefault();
      });
    }

    const handleKeyDown = function (e) {
      if (state.browserMode !== 'cdp' || !state.cdpStatus || !state.cdpStatus.running) return;
      if (e.isComposing || cdpImeComposing || e.key === 'Process' || e.keyCode === 229) return;
      const modifiers = getEventModifiers(e);
      const isPrintable = e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
      e.preventDefault();
      sendCdpInput({
        type: 'keyDown',
        key: e.key,
        code: e.code,
        text: isPrintable ? e.key : undefined,
        modifiers: modifiers,
      });
      if (imeInput) imeInput.value = '';
    };

    const handleKeyUp = function (e) {
      if (state.browserMode !== 'cdp' || !state.cdpStatus || !state.cdpStatus.running) return;
      if (e.isComposing || cdpImeComposing || e.key === 'Process' || e.keyCode === 229) return;
      sendCdpInput({
        type: 'keyUp',
        key: e.key,
        code: e.code,
        modifiers: getEventModifiers(e),
      });
    };

    if (imeInput) {
      imeInput.addEventListener('compositionstart', function () {
        cdpImeComposing = true;
      });
      imeInput.addEventListener('compositionend', function (e) {
        cdpImeComposing = false;
        const text = (e && typeof e.data === 'string' && e.data) || imeInput.value || '';
        imeInput.value = '';
        if (text) {
          sendCdpInput({ type: 'insertText', text: text });
        }
      });
      imeInput.addEventListener('paste', function (e) {
        if (state.browserMode !== 'cdp' || !state.cdpStatus || !state.cdpStatus.running) return;
        e.preventDefault();
        const text = e.clipboardData ? e.clipboardData.getData('text') : '';
        if (text) {
          sendCdpInput({ type: 'insertText', text: text });
        }
        imeInput.value = '';
      });
      imeInput.addEventListener('keydown', handleKeyDown);
      imeInput.addEventListener('keyup', handleKeyUp);
    }

    if (stage) {
      stage.addEventListener('keydown', function (e) {
        if (e.target === imeInput) return;
        handleKeyDown(e);
      });
      stage.addEventListener('keyup', function (e) {
        if (e.target === imeInput) return;
        handleKeyUp(e);
      });

      if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(function () {
          scheduleCdpResize();
        });
        ro.observe(stage);
      }
    }
  }

  function boot() {
    const tabBtnBrowser = el('tabBtnBrowser');
    if (tabBtnBrowser) {
      tabBtnBrowser.addEventListener('click', function () {
        setTopView('browser');
        vscode.postMessage({ type: 'switchView', view: 'browser' });
      });
    }
    const tabBtnObserver = el('tabBtnObserver');
    if (tabBtnObserver) {
      tabBtnObserver.addEventListener('click', function () {
        setTopView('observer');
        vscode.postMessage({ type: 'switchView', view: 'observer' });
      });
    }

    const modeBtnReader = el('modeBtnReader');
    if (modeBtnReader) {
      modeBtnReader.addEventListener('click', function () {
        if (state.browserMode === 'reader') return;
        state.browserMode = 'reader';
        renderToolbar();
        renderCdpOverlay();
        vscode.postMessage({ type: 'switchBrowserMode', mode: 'reader' });
      });
    }
    const modeBtnCdp = el('modeBtnCdp');
    if (modeBtnCdp) {
      modeBtnCdp.addEventListener('click', function () {
        if (state.browserMode === 'cdp') return;
        state.browserMode = 'cdp';
        renderToolbar();
        renderCdpOverlay();
        requestAnimationFrame(function () {
          const sz = measureCdpStageSize();
          cdpLastSentWidth = sz.width;
          cdpLastSentHeight = sz.height;
          cdpLastSentDpr = sz.deviceScaleFactor;
          const canvas = el('cdpCanvas');
          if (canvas) syncCanvasRetinaBuffer(canvas, sz.width, sz.height);
          vscode.postMessage({
            type: 'switchBrowserMode',
            mode: 'cdp',
            width: sz.width,
            height: sz.height,
            deviceScaleFactor: sz.deviceScaleFactor,
          });
        });
      });
    }

    const btnCdpStop = el('btnCdpStop');
    if (btnCdpStop) {
      btnCdpStop.addEventListener('click', function () {
        cdpHasDrawnFrame = false;
        vscode.postMessage({ type: 'cdpStop' });
      });
    }
    const btnCdpRetry = el('btnCdpRetry');
    if (btnCdpRetry) {
      btnCdpRetry.addEventListener('click', function () {
        const sz = measureCdpStageSize();
        cdpLastSentWidth = sz.width;
        cdpLastSentHeight = sz.height;
        cdpLastSentDpr = sz.deviceScaleFactor;
        vscode.postMessage({
          type: 'cdpStart',
          width: sz.width,
          height: sz.height,
          deviceScaleFactor: sz.deviceScaleFactor,
        });
      });
    }
    const btnCdpOverlayExternal = el('btnCdpOverlayExternal');
    if (btnCdpOverlayExternal) {
      btnCdpOverlayExternal.addEventListener('click', function () {
        vscode.postMessage({ type: 'openExternal' });
      });
    }

    const btnBack = el('btnBack');
    if (btnBack) btnBack.addEventListener('click', function () { vscode.postMessage({ type: 'back' }); });
    const btnForward = el('btnForward');
    if (btnForward) btnForward.addEventListener('click', function () { vscode.postMessage({ type: 'forward' }); });
    const btnReload = el('btnReload');
    if (btnReload) btnReload.addEventListener('click', function () { vscode.postMessage({ type: 'reload' }); });

    const btnGo = el('btnGo');
    if (btnGo) btnGo.addEventListener('click', submitOmnibox);

    const omnibox = el('omniboxInput');
    if (omnibox) {
      omnibox.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitOmnibox();
        }
      });
    }

    const btnStartSearch = el('btnStartSearch');
    if (btnStartSearch) btnStartSearch.addEventListener('click', submitStartSearch);

    const startSearchInput = el('startSearchInput');
    if (startSearchInput) {
      startSearchInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitStartSearch();
        }
      });
    }

    const btnAddToUswl = el('btnAddToUswl');
    if (btnAddToUswl) btnAddToUswl.addEventListener('click', function () { vscode.postMessage({ type: 'addToUswl' }); });
    const btnSaveSnapshot = el('btnSaveSnapshot');
    if (btnSaveSnapshot) btnSaveSnapshot.addEventListener('click', function () { vscode.postMessage({ type: 'saveSnapshot' }); });
    const btnBookmark = el('btnBookmark');
    if (btnBookmark) btnBookmark.addEventListener('click', function () { vscode.postMessage({ type: 'toggleBookmark' }); });
    const btnClip = el('btnClip');
    if (btnClip) btnClip.addEventListener('click', function () { vscode.postMessage({ type: 'clipCurrent' }); });
    const btnExternal = el('btnOpenExternal');
    if (btnExternal) btnExternal.addEventListener('click', function () { vscode.postMessage({ type: 'openExternal' }); });

    const btnDismissNotice = el('btnDismissNotice');
    if (btnDismissNotice) btnDismissNotice.addEventListener('click', function () { showNotice('', false); });

    const filterBtns = document.querySelectorAll('[data-actor-filter]');
    filterBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        const actor = btn.getAttribute('data-actor-filter') || 'agent';
        state.observerActor = actor;
        renderObserver();
        vscode.postMessage({ type: 'setObserverActor', actor: actor });
      });
    });

    const btnObserverRefresh = el('btnObserverRefresh');
    if (btnObserverRefresh) {
      btnObserverRefresh.addEventListener('click', function () {
        vscode.postMessage({ type: 'refreshObserver' });
      });
    }

    bindCdpViewportEvents();

    window.addEventListener('message', function (event) {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'state') {
        if (typeof msg.activeView === 'string') state.activeView = msg.activeView;
        if (msg.browserMode === 'reader' || msg.browserMode === 'cdp') state.browserMode = msg.browserMode;
        if (typeof msg.connected === 'boolean') state.connected = msg.connected;
        if (typeof msg.serverUrl === 'string') state.serverUrl = msg.serverUrl;
        if (Array.isArray(msg.tabs)) state.tabs = msg.tabs;
        if (typeof msg.activeTabId === 'string') state.activeTabId = msg.activeTabId;
        if (Array.isArray(msg.bookmarks)) state.bookmarks = msg.bookmarks;
        if (Array.isArray(msg.uswlCollections)) state.uswlCollections = msg.uswlCollections;
        if (typeof msg.observerActor === 'string') state.observerActor = msg.observerActor;
        if (Array.isArray(msg.events)) state.events = msg.events;
        if (typeof msg.selectedEventId === 'string') state.selectedEventId = msg.selectedEventId;
        if (typeof msg.cdpStarting === 'boolean') state.cdpStarting = msg.cdpStarting;
        if (msg.cdpStatus && typeof msg.cdpStatus === 'object') {
          if (!msg.cdpStatus.running) cdpHasDrawnFrame = false;
          state.cdpStatus = msg.cdpStatus;
        }
        renderAll();
      } else if (msg.type === 'cdpFrame') {
        const frame = msg.frame;
        if (frame && typeof frame === 'object') {
          if (frame.width > 0 && frame.height > 0 && state.cdpStatus) {
            state.cdpStatus.viewport = { width: frame.width, height: frame.height };
          }
          if (typeof frame.url === 'string' && frame.url && state.cdpStatus) {
            state.cdpStatus.url = frame.url;
          }
          if (typeof frame.title === 'string' && frame.title && state.cdpStatus) {
            state.cdpStatus.title = frame.title;
          }
          if (state.cdpStatus) {
            state.cdpStatus.running = true;
            state.cdpStatus.hasFrame = true;
          }
          drawCdpFrame(frame);
        }
      } else if (msg.type === 'notice') {
        showNotice(msg.text || '', Boolean(msg.isError));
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
