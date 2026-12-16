import { ICON_PATHS, svgIcon } from './icons'

/** 转义 HTML 特殊字符，防止属性或文本上下文 XSS 注入 */
export function escapeHtml(raw: string): string {
    return String(raw)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/**
 * 构建 UniStorage 三域统一存储工作台 Webview HTML：
 * - 严格 CSP（default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-...'，零内联事件处理器）
 * - DOM API 构造（textContent + createElement），零 unescaped innerHTML 注入
 * - 顶部三域总览头与 Tab 切换（Materials / Workspace / Product）
 * - Tab 1 Materials: 原有三栏复合原料工作台完整保留（四视图 / 分面检索 / 导入栏 / 标签 DAG / 详情与导出）
 * - Tab 2 Workspace: 面包屑 / 扩展名过滤 / 新建文件夹 / 重命名 / 删除确认 / Pointer Lineage / Bake to Product
 * - Tab 3 Product: 面包屑 / 产物类型过滤 / 安全文本预览 / 打开与定位 / Promote to Materials
 */
export function buildWorkbenchHtml(nonce: string, initialTitle = 'UniStorage 三域存储工作台'): string {
    const safeNonce = escapeHtml(nonce)
    const safeTitle = escapeHtml(initialTitle)

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${safeNonce}';" />
<title>${safeTitle}</title>
<style>
  :root {
    --bg: var(--vscode-editor-background, #1e1e1e);
    --fg: var(--vscode-editor-foreground, #cccccc);
    --muted: var(--vscode-descriptionForeground, #8c8c8c);
    --border: var(--vscode-panel-border, #333333);
    --sidebar-bg: var(--vscode-sideBar-background, #252526);
    --input-bg: var(--vscode-input-background, #3c3c3c);
    --input-fg: var(--vscode-input-foreground, #cccccc);
    --input-border: var(--vscode-input-border, #454545);
    --btn-bg: var(--vscode-button-background, #0e639c);
    --btn-fg: var(--vscode-button-foreground, #ffffff);
    --btn-hover: var(--vscode-button-hoverBackground, #1177bb);
    --btn-sec-bg: var(--vscode-button-secondaryBackground, #3a3d41);
    --btn-sec-fg: var(--vscode-button-secondaryForeground, #ffffff);
    --badge-bg: var(--vscode-badge-background, #4d4d4d);
    --badge-fg: var(--vscode-badge-foreground, #ffffff);
    --sel-bg: var(--vscode-list-activeSelectionBackground, #094771);
    --sel-fg: var(--vscode-list-activeSelectionForeground, #ffffff);
    --hover-bg: var(--vscode-list-hoverBackground, #2a2d2e);
    --warn-fg: var(--vscode-editorWarning-foreground, #cca700);
    --err-fg: var(--vscode-errorForeground, #f48771);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    width: 100%;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
    font-size: var(--vscode-font-size, 13px);
    overflow: hidden;
  }
  button, input, select, textarea {
    font-family: inherit;
    font-size: 12px;
  }
  button {
    cursor: pointer;
    border: 1px solid var(--border);
    background: var(--btn-sec-bg);
    color: var(--btn-sec-fg);
    padding: 4px 8px;
    border-radius: 3px;
    line-height: 1.3;
  }
  button:hover { opacity: 0.92; }
  button.primary {
    background: var(--btn-bg);
    color: var(--btn-fg);
    border-color: var(--btn-bg);
  }
  button.primary:hover { background: var(--btn-hover); }
  button.danger {
    border-color: var(--err-fg);
    color: var(--err-fg);
  }
  button.compact { padding: 2px 6px; font-size: 11px; }
  button.active {
    background: var(--sel-bg);
    color: var(--sel-fg);
    border-color: var(--sel-bg);
  }
  input, select, textarea {
    background: var(--input-bg);
    color: var(--input-fg);
    border: 1px solid var(--input-border);
    border-radius: 3px;
    padding: 4px 6px;
  }
  .hidden { display: none !important; }
  .us-app {
    display: flex;
    flex-direction: column;
    height: 100vh;
    width: 100vw;
    overflow: hidden;
  }
  .us-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 12px;
    background: var(--sidebar-bg);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
    flex-wrap: wrap;
  }
  .us-brand-row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .us-brand {
    font-weight: 600;
    font-size: 14px;
    color: var(--vscode-foreground, var(--fg));
  }
  .us-tabs {
    display: flex;
    gap: 4px;
    align-items: center;
  }
  .us-tab-btn {
    padding: 4px 10px;
    font-weight: 600;
    background: transparent;
    border-color: transparent;
  }
  .us-tab-count { margin-left: 6px; font-weight: 400; opacity: 0.7; font-size: 11px; }
  button.ghost {
    background: transparent;
    border-color: transparent;
    color: var(--muted);
    padding: 0 6px;
    font-size: 14px;
    line-height: 1.2;
  }
  button.ghost:hover { color: var(--fg); background: var(--hover-bg); }
  .um-hover-actions { opacity: 0; transition: opacity 0.1s; }
  .um-row:hover .um-hover-actions, .um-row:focus-within .um-hover-actions,
  .um-chip:hover .um-hover-actions, .um-chip:focus-within .um-hover-actions { opacity: 1; }
  details.um-details { margin-top: 8px; font-size: 11px; color: var(--muted); }
  details.um-details summary { cursor: pointer; }
  details.um-details div { margin-top: 4px; }
  .um-view-title { font-size: 14px; font-weight: 600; line-height: 1.35; word-break: break-word; }
  .um-col-toggle { display: inline-flex; gap: 4px; align-items: center; font-size: 11px; color: var(--muted); margin-bottom: 8px; }
  .us-roots-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    font-size: 11px;
    color: var(--muted);
  }
  .us-root-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 4px;
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .us-root-pill strong { color: var(--fg); }
  .us-banner-wrap {
    padding: 6px 12px 0;
    flex-shrink: 0;
  }
  .us-banner-wrap:empty {
    padding: 0;
  }
  .us-tab-pane {
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .um-shell {
    display: grid;
    grid-template-columns: 240px minmax(0, 1fr) 340px;
    flex: 1 1 auto;
    min-height: 0;
    width: 100%;
  }
  .us-space-shell {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 380px;
    flex: 1 1 auto;
    min-height: 0;
    width: 100%;
  }
  .um-pane {
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
  }
  .um-left {
    background: var(--sidebar-bg);
    border-right: 1px solid var(--border);
  }
  .um-center {
    background: var(--bg);
  }
  .um-right {
    background: var(--sidebar-bg);
    border-left: 1px solid var(--border);
  }
  .um-scroll {
    flex: 1 1 auto;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 10px;
  }
  .um-section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    margin: 16px 0 4px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
  }
  .um-section-head:first-child { margin-top: 0; }
  .um-subview-group {
    margin: 6px 0 4px 4px;
    padding-left: 8px;
    border-left: 1px solid var(--border);
  }
  .um-subview-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    margin: 4px 0 2px;
    font-size: 11px;
    color: var(--muted);
  }
  .um-subview-title {
    font-weight: 600;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .um-subview-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }
  .um-subview-link {
    background: transparent;
    border-color: transparent;
    color: var(--muted);
    font-size: 10px;
    padding: 1px 4px;
  }
  .um-subview-link:hover {
    color: var(--fg);
    background: var(--hover-bg);
  }
  .um-nav-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    width: 100%;
    text-align: left;
    background: transparent;
    border: 1px solid transparent;
    color: var(--fg);
    padding: 5px 8px;
    border-radius: 4px;
    margin-bottom: 2px;
  }
  .um-nav-item:hover { background: var(--hover-bg); }
  .um-nav-item.active { background: var(--sel-bg); color: var(--sel-fg); }
  .um-nav-count {
    font-size: 10px;
    color: var(--muted);
    flex-shrink: 0;
  }
  .um-nav-item.active .um-nav-count { color: var(--sel-fg); }
  .um-dir-card {
    padding: 0 8px;
    color: var(--muted);
    font-size: 12px;
  }
  .um-dir-row {
    display: flex;
    flex-direction: column;
    margin-top: 4px;
  }
  .um-dir-label { color: var(--muted); font-size: 10px; }
  .um-dir-val {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 10px;
    word-break: break-all;
  }
  .um-inline-form {
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 6px;
    margin: 4px 0 8px;
    background: var(--bg);
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .um-inline-form.hidden { display: none; }
  .um-row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .um-topbar {
    border-bottom: 1px solid var(--border);
    padding: 8px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    background: var(--sidebar-bg);
  }
  .um-filter-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .um-filter-bar input[type="search"] {
    flex: 1 1 180px;
    min-width: 140px;
  }
  .um-action-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
    justify-content: space-between;
  }
  .um-btn-group { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
  .um-status-line {
    font-size: 11px;
    color: var(--muted);
    padding: 4px 12px;
    border-bottom: 1px solid var(--border);
    display: flex;
    justify-content: space-between;
    gap: 8px;
  }
  .us-breadcrumb {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
    font-size: 11px;
  }
  .us-crumb-sep { color: var(--muted); }
  .us-preview-pre {
    margin: 0;
    padding: 8px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--bg);
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11px;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 460px;
    overflow: auto;
  }
  /* 4 Views */
  .um-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 8px;
  }
  .um-masonry {
    column-count: 3;
    column-gap: 10px;
  }
  @media (max-width: 1100px) { .um-masonry { column-count: 2; } }
  .um-masonry .um-card {
    break-inside: avoid;
    margin-bottom: 10px;
  }
  .um-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .um-card {
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 10px 12px;
    background: var(--sidebar-bg);
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .um-card:hover { border-color: var(--btn-bg); }
  .um-card.selected {
    border-color: var(--btn-bg);
    background: var(--sel-bg);
    color: var(--sel-fg);
  }
  .um-card.selected .um-muted { color: var(--sel-fg); opacity: 0.85; }
  .um-card-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
  }
  .um-type-badge {
    display: inline-block;
    padding: 1px 5px;
    border-radius: 3px;
    font-size: 10px;
    font-weight: 600;
    background: var(--badge-bg);
    color: var(--badge-fg);
    text-transform: uppercase;
  }
  .um-title {
    font-weight: 600;
    font-size: var(--vscode-font-size, 13px);
    line-height: 1.35;
    word-break: break-word;
  }
  .um-muted { color: var(--muted); font-size: 12px; }
  .um-chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .um-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 6px;
    border-radius: 10px;
    font-size: 10px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
  }
  .um-chip button {
    border: none;
    background: transparent;
    color: inherit;
    padding: 0 2px;
    font-size: 10px;
  }
  .um-list-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 140px 48px 64px;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 4px;
    cursor: pointer;
  }
  .um-list-row:hover { background: var(--hover-bg); }
  .um-list-row.selected { background: var(--sel-bg); color: var(--sel-fg); }
  .um-table-wrap { width: 100%; overflow-x: auto; }
  table.um-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
  }
  table.um-table th, table.um-table td {
    border-bottom: 1px solid var(--border);
    padding: 6px 8px;
    text-align: left;
    vertical-align: top;
  }
  table.um-table th {
    position: sticky;
    top: 0;
    background: var(--sidebar-bg);
    color: var(--muted);
    font-weight: 600;
  }
  table.um-table tr.um-tr { cursor: pointer; }
  table.um-table tr.um-tr:hover { background: var(--hover-bg); }
  table.um-table tr.um-tr.selected { background: var(--sel-bg); color: var(--sel-fg); }
  /* Right Inspector */
  .um-field { display: flex; flex-direction: column; gap: 3px; margin-bottom: 8px; }
  .um-field label { font-size: 11px; color: var(--muted); }
  .um-path-badge {
    margin-bottom: 16px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .um-mono {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 10px;
    word-break: break-all;
  }
  .um-box {
    margin-bottom: 16px;
  }
  .um-att-item, .um-ann-item {
    border-top: 1px solid var(--border);
    padding-top: 6px;
    margin-top: 6px;
    font-size: 11px;
  }
  .um-att-item:first-child, .um-ann-item:first-child {
    border-top: none;
    padding-top: 0;
    margin-top: 0;
  }
  .um-empty {
    padding: 16px 12px;
    text-align: center;
    color: var(--muted);
  }
  .um-banner {
    padding: 6px 10px;
    margin-bottom: 6px;
    border-radius: 4px;
    border: 1px solid var(--border);
    background: var(--sidebar-bg);
    font-size: 11px;
  }
  .um-banner.error { color: var(--err-fg); border-color: var(--err-fg); }
  .um-tag-branch { padding-left: 10px; border-left: 1px dashed var(--border); margin-left: 6px; }
  .us-zone-strip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    padding: 6px 12px;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
  }
  .us-zone-label {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    color: var(--muted);
    margin-right: 4px;
  }
  .us-zone-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 7px;
    font-size: 11px;
    border-radius: 3px;
    background: transparent;
    border: 1px solid var(--border);
    color: var(--fg);
  }
  .us-zone-pill:hover { background: var(--hover-bg); }
  .us-zone-pill.is-empty { opacity: 0.6; color: var(--muted); }
  .us-zone-pill.active {
    background: var(--sel-bg);
    color: var(--sel-fg);
    border-color: var(--sel-bg);
    opacity: 1;
  }
  .us-zone-count { font-size: 10px; opacity: 0.75; }
  .us-empty-actions { margin-top: 8px; display: flex; justify-content: center; gap: 8px; }
  /* Top-level Two-Domain Switcher (Physical vs Views) */
  .us-domain-switcher {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--bg);
  }
  .us-domain-btn {
    padding: 3px 10px;
    font-weight: 600;
    font-size: 12px;
    background: transparent;
    border: 1px solid transparent;
    color: var(--muted);
    border-radius: 3px;
  }
  .us-domain-btn:hover { color: var(--fg); background: var(--hover-bg); }
  .us-domain-btn.active {
    background: var(--sel-bg);
    color: var(--sel-fg);
    border-color: var(--sel-bg);
  }
  .us-header-sep {
    width: 1px;
    height: 16px;
    background: var(--border);
    margin: 0 2px;
  }
  /* Physical Unique ID (physicalId) compact copyable box */
  .us-physical-id-box {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--bg);
    margin-top: 6px;
  }
  .us-physical-id-val {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11px;
    color: var(--fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1 1 auto;
  }
  /* Logical Views (Obsidian Bases-style) */
  .ub-view-badge {
    font-size: 10px;
    padding: 1px 5px;
    border-radius: 3px;
    border: 1px solid var(--border);
    color: var(--muted);
    flex-shrink: 0;
  }
  .um-nav-item.active .ub-view-badge {
    border-color: transparent;
    color: var(--sel-fg);
    opacity: 0.85;
  }
  .ub-scope-btn {
    padding: 2px 8px;
    font-size: 11px;
    border-radius: 3px;
    background: transparent;
    border: 1px solid var(--border);
    color: var(--muted);
  }
  .ub-scope-btn:hover { color: var(--fg); background: var(--hover-bg); }
  .ub-scope-btn.active {
    background: var(--sel-bg);
    color: var(--sel-fg);
    border-color: var(--sel-bg);
  }
  .ub-col-toggles {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    margin-bottom: 8px;
    font-size: 11px;
    color: var(--muted);
  }
  .ub-col-toggles label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
  }
  .ub-col-sep {
    width: 1px;
    height: 12px;
    background: var(--border);
    margin: 0 2px;
  }
  .ub-field-popover {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    margin-bottom: 10px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--vscode-editorWidget-background, var(--surface));
  }
  .ub-field-popover.hidden { display: none; }
  .ub-th-readonly {
    color: var(--muted);
    cursor: default;
  }
  .ub-th-appendable {
    color: var(--fg);
  }
  .ub-th-inner {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
  }
  .ub-th-icon {
    opacity: 0.65;
    flex-shrink: 0;
  }
  .ub-th-del {
    border: none;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    padding: 0 2px;
    font-size: 12px;
    line-height: 1;
    opacity: 0;
    transition: opacity 0.1s;
  }
  th:hover .ub-th-del,
  th:focus-within .ub-th-del { opacity: 0.85; }
  .ub-th-del:hover { color: var(--vscode-errorForeground, #f44336); opacity: 1; }
  .ub-cell-editable {
    cursor: text;
    border-radius: 3px;
    min-width: 72px;
  }
  .ub-cell-editable:hover {
    background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.12));
    box-shadow: inset 0 0 0 1px var(--vscode-focusBorder, rgba(128,128,128,0.35));
  }
  .ub-cell-editing {
    padding: 2px 4px !important;
  }
  .ub-inline-input,
  .ub-inline-select {
    width: 100%;
    min-width: 76px;
    padding: 2px 6px;
    font-size: 12px;
    font-family: inherit;
    color: var(--vscode-input-foreground, var(--fg));
    background: var(--vscode-input-background, var(--bg));
    border: 1px solid var(--vscode-focusBorder, var(--border));
    border-radius: 3px;
    outline: none;
  }
  .ub-group-section { margin-bottom: 16px; }
  .ub-group-head {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 8px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    color: var(--muted);
  }
  .ub-row-actions {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    opacity: 0;
    transition: opacity 0.1s;
    flex-shrink: 0;
  }
  .um-tr:hover .ub-row-actions,
  .um-tr:focus-within .ub-row-actions,
  .ub-list-row:hover .ub-row-actions,
  .ub-list-row:focus-within .ub-row-actions,
  .um-card:hover .ub-row-actions,
  .um-card:focus-within .ub-row-actions { opacity: 1; }
  .ub-list-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 160px 80px auto;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 4px;
    cursor: pointer;
  }
  .ub-list-row:hover { background: var(--hover-bg); }
  .ub-list-row.selected { background: var(--sel-bg); color: var(--sel-fg); }
  .ub-list-row.selected .um-muted { color: var(--sel-fg); opacity: 0.85; }
  .ub-board {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    overflow-x: auto;
    padding-bottom: 12px;
  }
  .ub-board-col {
    flex: 0 0 260px;
    min-width: 240px;
    background: var(--sidebar-bg);
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .ub-board-col-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    color: var(--muted);
    padding: 0 2px;
  }
  .ub-board-cards {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .ub-card-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    margin-top: 2px;
  }
  .ub-meta-grid {
    display: grid;
    grid-template-columns: 64px minmax(0, 1fr);
    gap: 4px 8px;
    font-size: 12px;
    margin-bottom: 12px;
  }
  .ub-meta-key { color: var(--muted); }
  .ub-prop-row {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-bottom: 4px;
  }
  .ub-prop-key {
    width: 84px;
    flex-shrink: 0;
    font-size: 11px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ub-prop-row input { flex: 1 1 auto; min-width: 0; }
  .ub-prop-row:hover .um-hover-actions,
  .ub-prop-row:focus-within .um-hover-actions { opacity: 1; }
  .ub-note-area {
    width: 100%;
    min-height: 58px;
    resize: vertical;
    line-height: 1.4;
  }
  .ub-prop-filter-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .ub-full-shell {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
    width: 100%;
    overflow: hidden;
  }
  .ub-header-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
  }
  .ub-header-left {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .ub-view-name {
    font-size: 14px;
    font-weight: 600;
    color: var(--fg);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ub-header-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .ub-filter-builder {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--border);
    background: var(--pane-bg);
  }
  .ub-filter-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .ub-filter-rules {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .ub-filter-add-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .ub-rule-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--bg);
    font-size: 12px;
    color: var(--fg);
  }
  .ub-rule-chip .ub-rule-op {
    color: var(--muted);
    font-size: 11px;
  }
  .ub-rule-chip .ub-rule-rm {
    background: transparent;
    border: none;
    color: var(--muted);
    cursor: pointer;
    padding: 0 2px;
    font-size: 11px;
  }
  .ub-rule-chip .ub-rule-rm:hover {
    color: var(--fg);
  }
  .us-mounts-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 12px;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
    flex-wrap: wrap;
    font-size: 12px;
  }
  .us-mounts-label {
    font-size: 11px;
    letter-spacing: 0.04em;
    color: var(--muted);
    flex-shrink: 0;
  }
  .us-mounts-chips {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    flex: 1 1 auto;
    min-width: 0;
  }
  .us-mount-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: 3px;
    border: 1px solid var(--border);
    background: var(--sidebar-bg);
    color: var(--fg);
    font-size: 11px;
    line-height: 1.4;
    cursor: pointer;
  }
  .us-mount-chip:hover {
    background: var(--hover-bg);
  }
  .us-mount-chip.is-missing {
    border-color: var(--warn-fg);
    color: var(--warn-fg);
  }
  .us-mount-zone {
    color: var(--muted);
    font-size: 10px;
  }
  .us-mount-rm {
    background: transparent;
    border: none;
    color: var(--muted);
    cursor: pointer;
    padding: 0 2px;
    font-size: 12px;
    line-height: 1;
    opacity: 0;
    transition: opacity 0.1s;
  }
  .us-mount-chip:hover .us-mount-rm,
  .us-mount-chip:focus-within .us-mount-rm {
    opacity: 1;
  }
  .us-mount-rm:hover {
    color: var(--err-fg);
  }
  .us-sys-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--border);
    background: var(--sidebar-bg);
  }
  .us-sys-toolbar-left,
  .us-sys-toolbar-right {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .us-sys-meta-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 14px;
    border-bottom: 1px solid var(--border);
    font-size: 11px;
    color: var(--muted);
    background: var(--bg);
  }
  .us-sys-badge {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 999px;
    border: 1px solid var(--border);
    font-size: 10px;
    font-weight: 500;
    color: var(--muted);
    background: var(--sidebar-bg);
  }
  .us-sys-badge-ro {
    color: var(--muted);
    border-style: dashed;
  }
  .us-sys-badge-rw {
    color: var(--link);
    border-color: var(--focus);
  }
  .us-sys-table-wrap {
    width: 100%;
    overflow-x: auto;
  }
  .us-sys-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }
  .us-sys-table th,
  .us-sys-table td {
    padding: 6px 8px;
    border-bottom: 1px solid var(--border);
    text-align: left;
    vertical-align: middle;
    max-width: 260px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .us-sys-table th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--sidebar-bg);
    font-size: 11px;
    font-weight: 600;
  }
  .us-sys-lock-tag {
    display: inline-block;
    margin-left: 4px;
    padding: 0 4px;
    border-radius: 3px;
    border: 1px solid var(--border);
    font-size: 10px;
    font-weight: 500;
    color: var(--muted);
  }
  .us-sys-cell-ro {
    color: var(--muted);
    cursor: default;
  }
  .us-sys-cell-rw {
    cursor: pointer;
  }
  .us-sys-cell-rw:hover {
    background: var(--hover);
  }
  .us-ico {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    fill: currentColor;
    vertical-align: -2px;
  }
  .us-ico-sm {
    width: 12px;
    height: 12px;
  }
  .us-btn-ico {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .us-file-cell {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    max-width: 100%;
  }
  .us-file-cell-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
</head>
<body>
<div class="us-app">
  <!-- 顶部双域切换（物理位置 / 逻辑视图）与三域存储总览 -->
  <header class="us-header">
    <div class="us-brand-row">
      <span class="us-brand">UniStorage</span>
      <div id="domainSwitcher" class="us-domain-switcher" role="tablist" aria-label="存储域切换">
        <button id="domainPhysical" class="us-domain-btn us-btn-ico active" type="button" data-domain="physical">${svgIcon('layers')}<span>物理位置</span></button>
        <button id="domainViews" class="us-domain-btn us-btn-ico" type="button" data-domain="views">${svgIcon('filter')}<span>逻辑视图</span></button>
        <button id="domainSystemTables" class="us-domain-btn us-btn-ico" type="button" data-domain="systemTables">${svgIcon('database')}<span>系统表</span></button>
      </div>
      <span id="headerSep" class="us-header-sep" aria-hidden="true"></span>
      <div id="physicalSpaceTabs" class="us-tabs" role="tablist" aria-label="三域存储切换">
        <button id="tabMaterials" class="us-tab-btn us-btn-ico active" type="button" data-space-tab="materials">${svgIcon('library')}<span>Materials</span></button>
        <button id="tabWorkspace" class="us-tab-btn us-btn-ico" type="button" data-space-tab="workspace">${svgIcon('briefcase')}<span>Workspace</span></button>
        <button id="tabProduct" class="us-tab-btn us-btn-ico" type="button" data-space-tab="product">${svgIcon('package')}<span>Product</span></button>
      </div>
    </div>
    <div class="us-brand-row">
      <div id="tripleStrip" class="us-roots-strip">
        <span class="us-root-pill"><strong>M:</strong><span id="stripMaterialsPath">-</span></span>
        <span class="us-root-pill"><strong>W:</strong><span id="stripWorkspacePath">-</span></span>
        <span class="us-root-pill"><strong>P:</strong><span id="stripProductPath">-</span></span>
      </div>
      <span id="serverStatusBadge" class="um-muted">连接中</span>
      <button id="btnEnsureZones" class="compact us-btn-ico" type="button" title="为所有未建目录的插件创建空文件夹">${svgIcon('sync', 'us-ico-sm')}<span>补齐空分区</span></button>
      <button id="btnGlobalRefresh" class="compact us-btn-ico" type="button" title="刷新全部">${svgIcon('refresh', 'us-ico-sm')}<span>刷新</span></button>
    </div>
  </header>

  <div id="mountsBar" class="us-mounts-bar" aria-label="当前资源集合已声明的物理目录">
    <span class="us-mounts-label">物理挂载</span>
    <div id="mountsChips" class="us-mounts-chips"></div>
    <button id="btnDeclareMount" class="compact us-btn-ico" type="button" title="将任意本地物理文件夹声明归属至当前抽象资源集合">${svgIcon('folder-add', 'us-ico-sm')}<span>+ 声明物理目录</span></button>
  </div>

  <div id="bannerSlot" class="us-banner-wrap"></div>

  <!-- Tab 1: Materials (完整保留三栏复合原料工作台) -->
  <section id="spaceMaterials" class="us-tab-pane">
    <div class="um-shell">
      <aside id="leftPane" class="um-pane um-left">
        <div class="um-scroll">
          <button id="btnRefreshAll" class="hidden" type="button">刷新</button>
          <div id="tripleDirBox" class="um-dir-card"></div>

          <div id="viewsSection">
            <div class="um-section-head"><span>视图</span></div>
            <div id="quickViewsList"></div>

            <div id="zoteroCollectionsGroup" class="um-subview-group">
              <div class="um-subview-head" title="来自 Zotero 的文献合集（逻辑视图；物理位置：Workspace/UniPapers）">
                <span class="um-subview-title">Zotero 文献合集</span>
                <div class="um-subview-actions">
                  <button id="btnJumpUniPapers" class="um-subview-link" type="button" title="物理位置：Workspace/UniPapers（点击前往）">UniPapers</button>
                  <button id="btnToggleNewCol" class="ghost" type="button" title="新建合集">+</button>
                </div>
              </div>
              <div id="newColForm" class="um-inline-form hidden">
                <input id="newColName" type="text" placeholder="合集名称" />
                <div class="um-row">
                  <button id="btnCreateCol" class="primary compact" type="button">创建</button>
                  <button id="btnCancelCol" class="compact" type="button">取消</button>
                </div>
              </div>
              <div id="collectionsList"></div>
            </div>
          </div>

          <div class="um-section-head">
            <span>智能合集</span>
            <button id="btnToggleNewSmart" class="ghost" type="button" title="按当前筛选新建智能合集">+</button>
          </div>
          <div id="newSmartForm" class="um-inline-form hidden">
            <input id="newSmartName" type="text" placeholder="智能合集名称" />
            <div class="um-row">
              <button id="btnCreateSmart" class="primary compact" type="button">保存当前筛选</button>
              <button id="btnCancelSmart" class="compact" type="button">取消</button>
            </div>
          </div>
          <div id="smartCollectionsList"></div>

          <div class="um-section-head">
            <span>标签</span>
            <button id="btnToggleNewTag" class="ghost" type="button" title="新建标签或子标签">+</button>
          </div>
          <div id="newTagForm" class="um-inline-form hidden">
            <input id="newTagName" type="text" placeholder="标签名称" />
            <select id="newTagParent">
              <option value="">顶级标签</option>
            </select>
            <div class="um-row">
              <button id="btnCreateTag" class="primary compact" type="button">创建</button>
              <button id="btnCancelTag" class="compact" type="button">取消</button>
            </div>
          </div>
          <div id="tagDagList"></div>
        </div>
      </aside>

      <main id="centerPane" class="um-pane um-center">
        <div class="um-topbar">
          <div class="um-filter-bar">
            <input id="searchInput" type="search" placeholder="搜索" title="标题、作者、DOI、arXiv、摘要" />
            <select id="assetTypeFilter" aria-label="类型过滤">
              <option value="">全部类型</option>
              <option value="paper">论文</option>
              <option value="pdf">PDF</option>
              <option value="image">图片</option>
              <option value="video">视频</option>
              <option value="audio">音频</option>
              <option value="webpage">网页</option>
              <option value="code">代码</option>
              <option value="document">文档</option>
              <option value="font">字体</option>
              <option value="archive">归档</option>
              <option value="other">其他</option>
            </select>
            <select id="tagFilter" aria-label="标签过滤">
              <option value="">全部标签</option>
            </select>
            <label class="um-row" style="gap:3px;font-size:11px;" title="包含子标签">
              <input id="includeSubtagsCheck" type="checkbox" checked />
              <span>含子标签</span>
            </label>
            <select id="triageFilter" aria-label="整理状态">
              <option value="">全部状态</option>
              <option value="inbox">待整理</option>
              <option value="curated">已整理</option>
              <option value="archived">已封存</option>
            </select>
            <select id="ratingFilter" aria-label="最低评分">
              <option value="0">不限评分</option>
              <option value="1">1+ 星</option>
              <option value="2">2+ 星</option>
              <option value="3">3+ 星</option>
              <option value="4">4+ 星</option>
              <option value="5">5 星</option>
            </select>
            <button id="clearFiltersBtn" class="compact" type="button">重置</button>
          </div>
          <div class="um-action-bar">
            <div class="um-btn-group">
              <button id="btnImportDoi" class="primary compact" type="button" title="按 DOI 或 arXiv 导入">导入 DOI</button>
              <button id="btnImportFile" class="compact" type="button" title="导入本地 PDF 或文件">文件</button>
              <button id="btnImportBibtex" class="compact" type="button" title="导入 BibTeX / RIS">BibTeX</button>
              <button id="btnSyncZotero" class="compact" type="button" title="同步 Zotero">Zotero</button>
              <button id="btnImportFolder" class="compact" type="button" title="导入文件夹">文件夹</button>
              <button id="btnMigrateLegacy" class="compact" type="button" title="迁移旧数据桶">迁移</button>
            </div>
            <div class="um-btn-group" role="tablist" aria-label="视图切换">
              <button id="viewGrid" class="compact us-btn-ico active" data-view="grid" type="button" title="Grid">${svgIcon('grid', 'us-ico-sm')}<span>网格</span></button>
              <button id="viewMasonry" class="compact us-btn-ico" data-view="masonry" type="button" title="Masonry">${svgIcon('masonry', 'us-ico-sm')}<span>瀑布流</span></button>
              <button id="viewList" class="compact us-btn-ico" data-view="list" type="button" title="List">${svgIcon('list', 'us-ico-sm')}<span>列表</span></button>
              <button id="viewCitation" class="compact us-btn-ico" data-view="citation" type="button" title="Citation Table">${svgIcon('quote', 'us-ico-sm')}<span>引文表</span></button>
            </div>
          </div>
        </div>
        <div id="matZonesStrip" class="us-zone-strip" aria-label="类型分区"></div>
        <div class="um-status-line">
          <span id="statusSummary"></span>
          <span id="activeScopeLabel">全部</span>
        </div>
        <div id="centerScroll" class="um-scroll">
          <div id="itemsContainer"></div>
        </div>
      </main>

      <aside id="rightPane" class="um-pane um-right">
        <div id="inspectorScroll" class="um-scroll">
          <div class="um-empty">选择一条原料查看详情</div>
        </div>
      </aside>
    </div>
  </section>

  <!-- Tab 2: Workspace (W) -->
  <section id="spaceWorkspace" class="us-tab-pane hidden">
    <div class="us-space-shell">
      <main class="um-pane um-center">
        <div class="um-topbar">
          <div class="um-action-bar">
            <div class="um-row">
              <button id="wsUpBtn" class="compact" type="button" title="上级目录">上级</button>
              <div id="wsBreadcrumbs" class="us-breadcrumb"></div>
            </div>
            <div class="um-btn-group">
              <button id="wsNewFolderBtn" class="primary compact us-btn-ico" type="button">${svgIcon('folder-add', 'us-ico-sm')}<span>新建文件夹</span></button>
              <button id="btnWsRefresh" class="compact us-btn-ico" type="button" title="刷新目录">${svgIcon('refresh', 'us-ico-sm')}<span>刷新</span></button>
            </div>
          </div>
          <div id="wsNewFolderForm" class="um-inline-form hidden">
            <div class="um-row">
              <input id="wsNewFolderInput" type="text" placeholder="文件夹名称" style="flex:1 1 auto;" />
              <button id="btnWsCreateFolder" class="primary compact" type="button">创建</button>
              <button id="btnWsCancelFolder" class="compact" type="button">取消</button>
            </div>
          </div>
          <div class="um-filter-bar">
            <input id="wsSearchInput" type="search" placeholder="过滤" title="按文件或目录名过滤" />
            <select id="wsExtFilter" aria-label="Workspace 扩展名过滤">
              <option value="all">全部类型</option>
              <option value=".um">.um / .olook / .mmd</option>
              <option value=".udoc">.udoc</option>
              <option value=".ipynb">.ipynb</option>
              <option value="office">Office</option>
              <option value=".md">Markdown</option>
              <option value="code">代码</option>
            </select>
          </div>
        </div>
        <div id="wsZonesStrip" class="us-zone-strip" aria-label="插件分区"></div>
        <div class="um-status-line">
          <span id="wsStatusSummary"></span>
          <span id="wsRootLabel"></span>
        </div>
        <div class="um-scroll">
          <div class="um-table-wrap">
            <table class="um-table">
              <thead>
                <tr><th>类型</th><th>名称</th><th>大小</th><th>修改时间</th></tr>
              </thead>
              <tbody id="wsTableBody"></tbody>
            </table>
          </div>
          <div id="wsEmptyNotice" class="um-empty hidden">无匹配项</div>
        </div>
      </main>
      <aside class="um-pane um-right">
        <div id="wsInspector" class="um-scroll">
          <div class="um-empty">选择文件查看详情</div>
        </div>
      </aside>
    </div>
  </section>

  <!-- Tab 3: Product (P) -->
  <section id="spaceProduct" class="us-tab-pane hidden">
    <div class="us-space-shell">
      <main class="um-pane um-center">
        <div class="um-topbar">
          <div class="um-action-bar">
            <div class="um-row">
              <button id="prodUpBtn" class="compact" type="button" title="上级目录">上级</button>
              <div id="prodBreadcrumbs" class="us-breadcrumb"></div>
            </div>
            <div class="um-btn-group">
              <button id="btnProdRefresh" class="compact us-btn-ico" type="button" title="刷新产物">${svgIcon('refresh', 'us-ico-sm')}<span>刷新</span></button>
            </div>
          </div>
          <div class="um-filter-bar">
            <input id="prodSearchInput" type="search" placeholder="过滤" title="按产物文件名过滤" />
            <select id="prodTypeFilter" aria-label="Product 产物类型过滤">
              <option value="all">全部类型</option>
              <option value=".apkg">.apkg</option>
              <option value=".annotations">.annotations</option>
              <option value="design">设计</option>
              <option value="reports">报告</option>
              <option value=".xlsx">.xlsx / .csv</option>
              <option value=".ipynb">.ipynb</option>
              <option value="bib">BibTeX / RIS</option>
            </select>
          </div>
        </div>
        <div id="prodZonesStrip" class="us-zone-strip" aria-label="插件分区"></div>
        <div class="um-status-line">
          <span id="prodStatusSummary"></span>
          <span id="prodRootLabel"></span>
        </div>
        <div class="um-scroll">
          <div class="um-table-wrap">
            <table class="um-table">
              <thead>
                <tr><th>类型</th><th>名称</th><th>大小</th><th>修改时间</th></tr>
              </thead>
              <tbody id="prodTableBody"></tbody>
            </table>
          </div>
          <div id="prodEmptyNotice" class="um-empty hidden">无匹配产物</div>
        </div>
      </main>
      <aside class="um-pane um-right">
        <div id="prodPreviewPane" class="um-scroll">
          <div class="um-empty">选择产物查看预览</div>
        </div>
      </aside>
    </div>
  </section>

  <!-- Domain 2: 逻辑视图 (Obsidian Bases V2 Full-Width Canvas — Views in Sidebar, Inspector in BottomPanel) -->
  <section id="domainViewsPane" class="us-tab-pane hidden">
    <div id="basesShell" class="ub-full-shell">
      <div id="basesToolbar" class="ub-header-bar">
        <div class="ub-header-left">
          <span id="basesActiveViewName" class="ub-view-name" title="Workspace/UniMaterials/*.usv">全部文件</span>
          <span id="basesStatusSummary" class="um-muted">0 项</span>
        </div>
        <div class="ub-header-controls">
          <div class="um-btn-group" role="tablist" aria-label="展现形式">
            <button id="baseLayoutTable" class="compact us-btn-ico active" type="button" data-base-layout="table">${svgIcon('table', 'us-ico-sm')}<span>表格</span></button>
            <button id="baseLayoutCards" class="compact us-btn-ico" type="button" data-base-layout="cards">${svgIcon('grid', 'us-ico-sm')}<span>卡片</span></button>
            <button id="baseLayoutList" class="compact us-btn-ico" type="button" data-base-layout="list">${svgIcon('list', 'us-ico-sm')}<span>列表</span></button>
            <button id="baseLayoutBoard" class="compact us-btn-ico" type="button" data-base-layout="board">${svgIcon('board', 'us-ico-sm')}<span>看板</span></button>
          </div>
          <select id="baseGroupBySelect" aria-label="分组方式">
            <option value="none">不分组</option>
            <option value="space">按空间</option>
            <option value="zone">按分区</option>
            <option value="triageStatus">按状态</option>
            <option value="ext">按扩展名</option>
          </select>
          <select id="baseSortBySelect" aria-label="排序方式">
            <option value="mtimeDesc">最近修改</option>
            <option value="nameAsc">名称</option>
            <option value="ratingDesc">评分</option>
            <option value="yearDesc">年份</option>
          </select>
          <button id="btnSaveBaseView" class="primary compact us-btn-ico" type="button" title="保存当前视图筛选规则与展现形式">${svgIcon('save', 'us-ico-sm')}<span>保存视图</span></button>
          <button id="btnOpenBottomInspector" class="compact us-btn-ico" type="button" title="聚焦底部面板查看文件快照与编辑属性">${svgIcon('inspector', 'us-ico-sm')}<span>在底栏查看快照</span></button>
        </div>
      </div>

      <div id="baseFilterBuilder" class="ub-filter-builder" aria-label="统一筛选规则构建器">
        <div class="ub-filter-top">
          <div class="um-btn-group" role="group" aria-label="空间范围">
            <button id="baseScopeMaterials" class="ub-scope-btn active" type="button" data-base-space="materials">Materials</button>
            <button id="baseScopeWorkspace" class="ub-scope-btn active" type="button" data-base-space="workspace">Workspace</button>
            <button id="baseScopeProduct" class="ub-scope-btn active" type="button" data-base-space="product">Product</button>
          </div>
          <input id="baseQueryInput" type="search" placeholder="快速搜索名称、路径、标签" style="flex:1 1 180px;max-width:300px;" />
          <select id="baseFilterCombinator" aria-label="规则组合逻辑">
            <option value="and">满足全部 AND</option>
            <option value="or">满足任一 OR</option>
          </select>
        </div>

        <div id="baseFilterRulesList" class="ub-filter-rules"></div>

        <div class="ub-filter-add-row">
          <select id="baseFilterField" aria-label="筛选字段">
            <option value="file.name">文件名 (file.name)</option>
            <option value="file.path">路径 (file.path)</option>
            <option value="file.space">空间 (file.space)</option>
            <option value="file.zone">分区 (file.zone)</option>
            <option value="file.ext">扩展名 (file.ext)</option>
            <option value="file.tags">标签 (file.tags)</option>
            <option value="status">状态 (status)</option>
            <option value="rating">评分 (rating)</option>
            <option value="note">注释 (note)</option>
            <option value="prop.__custom__">自定义属性 (prop.…)</option>
          </select>
          <input id="baseFilterCustomProp" class="hidden" type="text" list="storageMetaKeysList" placeholder="属性键名，如 project" style="width:130px;" />
          <select id="baseFilterOp" aria-label="筛选操作符">
            <option value="contains">包含</option>
            <option value="notContains">不包含</option>
            <option value="eq">等于</option>
            <option value="neq">不等于</option>
            <option value="matches">正则匹配 (matches)</option>
            <option value="notMatches">正则排除 (notMatches)</option>
            <option value="gt">大于</option>
            <option value="gte">大于等于</option>
            <option value="lt">小于</option>
            <option value="lte">小于等于</option>
            <option value="exists">存在</option>
            <option value="notExists">不存在</option>
          </select>
          <input id="baseFilterValue" type="text" placeholder="输入匹配值，正则如 ^2026|\\.um$" style="flex:1 1 180px;max-width:280px;" />
          <button id="btnAddBaseFilterRule" class="compact" type="button">+ 添加规则</button>
        </div>
      </div>

      <datalist id="storageMetaKeysList"></datalist>

      <div id="basesCanvasScroll" class="um-scroll" style="flex:1 1 auto;padding:12px 16px;">
        <div id="basesColToggles" class="ub-col-toggles hidden"></div>
        <div id="addFieldPopover" class="ub-field-popover hidden" role="dialog" aria-label="新增追加字段">
          <input id="newFieldLabel" type="text" placeholder="字段名称，如 优先级" style="width:140px;" />
          <input id="newFieldKey" type="text" placeholder="字段键（可选，如 priority）" style="width:150px;" />
          <select id="newFieldType" aria-label="字段类型">
            <option value="text">文本</option>
            <option value="tags">标签</option>
            <option value="number">数值</option>
            <option value="select">单选</option>
          </select>
          <input id="newFieldOptions" class="hidden" type="text" placeholder="选项，逗号分隔" style="width:160px;" />
          <button id="btnConfirmAddField" class="primary compact" type="button">添加</button>
          <button id="btnCancelAddField" class="compact" type="button">取消</button>
        </div>
        <div id="basesCanvas"></div>
      </div>
    </div>
  </section>

  <!-- Domain 3: 系统表 (Read-Only Core Columns + Appendable Inline-Editable Fields) -->
  <section id="domainSystemTablesPane" class="us-tab-pane hidden">
    <div id="sysTablesShell" class="ub-full-shell">
      <div id="sysTablesToolbar" class="us-sys-toolbar">
        <div class="us-sys-toolbar-left">
          <div class="um-btn-group" role="tablist" aria-label="系统表切换">
            <button id="sysTableBtnFiles" class="compact us-btn-ico active" type="button" data-sys-table="vault_files">${svgIcon('file-table', 'us-ico-sm')}<span>全局文件/文件夹表 (vault_files.ustd)</span></button>
            <button id="sysTableBtnMounts" class="compact us-btn-ico" type="button" data-sys-table="vault_plugin_mounts">${svgIcon('database', 'us-ico-sm')}<span>Vault-插件映射表 (vault_plugin_mounts.ustd)</span></button>
          </div>
          <input id="sysTableSearchInput" type="search" placeholder="筛选系统表行..." style="width:200px;" />
        </div>
        <div class="us-sys-toolbar-right">
          <button id="btnSysTableAddField" class="compact us-btn-ico" type="button" title="为当前系统表新增可编辑追加列">${svgIcon('add', 'us-ico-sm')}<span>+ 追加列</span></button>
          <button id="btnSysTableOpenUstd" class="compact us-btn-ico" type="button" title="在 VSCode 编辑器中打开当前系统表 .ustd 源文件">${svgIcon('open-file', 'us-ico-sm')}<span>打开 .ustd</span></button>
          <button id="btnSysTableSyncFiles" class="compact us-btn-ico" type="button" title="同步导出全部 TableDB (.ustd) 与 GraphDB (.usgd)">${svgIcon('sync', 'us-ico-sm')}<span>同步 .ustd/.usgd</span></button>
          <button id="btnSysTableRefresh" class="compact us-btn-ico" type="button" title="刷新当前系统表">${svgIcon('refresh', 'us-ico-sm')}<span>刷新</span></button>
        </div>
      </div>
      <div id="sysTablesMetaBar" class="us-sys-meta-bar">
        <span id="sysTableDescription">只读核心列由系统维护，可追加列支持点击单元格行内编辑并写回 .ustd。</span>
        <span id="sysTableStatusSummary">0 行</span>
      </div>
      <div id="sysTablesScroll" class="um-scroll" style="flex:1 1 auto;padding:12px 16px;">
        <div id="sysTableAddFieldPopover" class="ub-field-popover hidden" role="dialog" aria-label="系统表新增追加列">
          <input id="sysNewFieldLabel" type="text" placeholder="列名称，如 负责人" style="width:140px;" />
          <input id="sysNewFieldKey" type="text" placeholder="列键（可选，如 owner）" style="width:150px;" />
          <select id="sysNewFieldType" aria-label="列类型">
            <option value="text">文本</option>
            <option value="tags">标签</option>
            <option value="number">数值</option>
            <option value="select">单选</option>
          </select>
          <input id="sysNewFieldOptions" class="hidden" type="text" placeholder="选项，逗号分隔" style="width:160px;" />
          <button id="btnSysConfirmAddField" class="primary compact" type="button">添加</button>
          <button id="btnSysCancelAddField" class="compact" type="button">取消</button>
        </div>
        <div id="sysTableCanvas" class="us-sys-table-wrap"></div>
      </div>
    </div>
  </section>
</div>

<script nonce="${safeNonce}">
(function () {
  var vscode = acquireVsCodeApi();
  var ICON_PATHS = ${JSON.stringify(ICON_PATHS)};

  function createIconSvg(name, extraClass) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    var cls = extraClass ? ('us-ico ' + extraClass) : 'us-ico';
    svg.setAttribute('class', cls);
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(ns, 'path');
    path.setAttribute('fill-rule', 'evenodd');
    path.setAttribute('clip-rule', 'evenodd');
    path.setAttribute('d', ICON_PATHS[name] || ICON_PATHS.file);
    svg.appendChild(path);
    return svg;
  }

  function resolveFileIconName(entry) {
    var kind = String((entry && entry.kind) || '').trim().toLowerCase();
    if (kind === 'folder' || kind === 'dir' || kind === 'directory') return 'folder';
    if (kind === 'map') return 'file-map';
    var nameLower = String((entry && entry.name) || '').trim().toLowerCase();
    if (nameLower.slice(-11) === '.ubase.json') return 'file-view';
    var rawExt = String((entry && entry.ext) || '').trim().toLowerCase();
    var ext = rawExt ? (rawExt.charAt(0) === '.' ? rawExt : '.' + rawExt) : '';
    if (!ext && nameLower) {
      var dot = nameLower.lastIndexOf('.');
      if (dot > 0 && dot < nameLower.length - 1) ext = nameLower.slice(dot);
    }
    if (ext === '.usv') return 'file-view';
    if (ext === '.usgd') return 'file-graph';
    if (ext === '.ustd' || ext === '.xlsx' || ext === '.xls' || ext === '.csv' || ext === '.tsv') return 'file-table';
    if (ext === '.um' || ext === '.olook' || ext === '.mmd' || ext === '.mermaid') return 'file-map';
    if (ext === '.pdf') return 'file-pdf';
    if (/^\\.(png|jpe?g|gif|webp|svg|bmp|ico|avif|tiff?)$/.test(ext)) return 'file-image';
    if (/^\\.(tsx?|jsx?|mjs|cjs|py|rs|go|java|c|cpp|cc|h|hpp|cs|rb|php|sh|zsh|bash|json|ya?ml|toml|xml|html?|css|scss|less|sql|ipynb|md|markdown|mdx)$/.test(ext)) return 'file-code';
    return 'file';
  }

  function createFileCellContent(entry, displayText) {
    var wrap = document.createElement('span');
    wrap.className = 'us-file-cell';
    wrap.appendChild(createIconSvg(resolveFileIconName(entry)));
    var txt = document.createElement('span');
    txt.className = 'us-file-cell-text';
    txt.textContent = displayText;
    wrap.appendChild(txt);
    return wrap;
  }

  var state = {
    activeDomain: 'physical',
    activeTab: 'materials',
    baseViews: [
      { id: 'builtin:all-files', name: '全部文件', builtin: true, source: { spaces: ['materials', 'workspace', 'product'] }, layout: 'table', groupBy: 'none', sortBy: 'mtimeDesc' },
      { id: 'builtin:recent-workspace', name: '最近工作区', builtin: true, source: { spaces: ['workspace'] }, layout: 'list', groupBy: 'zone', sortBy: 'mtimeDesc' },
      { id: 'builtin:papers-library', name: '学术文献库', builtin: true, source: { spaces: ['materials'], zoneSlugs: ['papers'] }, layout: 'cards', groupBy: 'none', sortBy: 'yearDesc' },
      { id: 'builtin:triage-board', name: '整理看板', builtin: true, source: { spaces: ['materials', 'workspace'] }, layout: 'board', groupBy: 'triageStatus', sortBy: 'mtimeDesc' },
      { id: 'builtin:product-deliverables', name: '交付产物', builtin: true, source: { spaces: ['product'] }, layout: 'table', groupBy: 'zone', sortBy: 'mtimeDesc' }
    ],
    activeBaseViewId: 'builtin:all-files',
    activeBaseDraft: null,
    activeSystemTableId: 'vault_files',
    systemTables: [],
    systemTableSnapshot: null,
    systemTableSearch: '',
    baseItems: [],
    baseTotal: 0,
    selectedBasePhysicalId: null,
    baseTableCols: { name: true, space: true, zone: true, ext: true, mtime: true, tags: true, note: true, status: true, rating: true },
    storageSchema: {
      readonlyFields: [
        { key: 'name', label: '名称', valueType: 'text', readonly: true, builtin: true },
        { key: 'space', label: '资源集合', valueType: 'text', readonly: true, builtin: true },
        { key: 'zone', label: '分区', valueType: 'text', readonly: true, builtin: true },
        { key: 'ext', label: '扩展名', valueType: 'text', readonly: true, builtin: true },
        { key: 'mtime', label: '修改时间', valueType: 'date', readonly: true, builtin: true }
      ],
      appendableFields: [
        { key: 'tags', label: '标签', valueType: 'tags', readonly: false, builtin: true },
        { key: 'note', label: '批注', valueType: 'text', readonly: false, builtin: true },
        { key: 'status', label: '状态', valueType: 'select', readonly: false, builtin: true, options: ['inbox', 'to-read', 'reading', 'processed', 'archived'] },
        { key: 'rating', label: '评分', valueType: 'number', readonly: false, builtin: true }
      ]
    },
    metaKeys: [],
    entryMetaCache: {},
    metaRequested: {},
    serverUrl: '',
    roots: { materialsRoot: '', workspaceRoot: '', productRoot: '' },
    counts: { materials: 0, workspace: 0, product: 0 },
    storageZones: { zones: [] },
    storageMounts: [],
    activeMaterialZone: null,
    info: null,
    items: [],
    collections: [],
    smartCollections: [],
    tagTree: [],
    flatTags: [],
    selectedItemId: null,
    selectedDetail: null,
    viewMode: 'grid',
    activeNav: 'all',
    activeSmartId: null,
    filter: {
      query: '',
      assetTypes: [],
      triageStatuses: [],
      tagSlugs: [],
      includeSubtags: true,
      collectionId: '',
      minRating: 0
    },
    workspaceDir: '',
    workspaceEntries: [],
    workspaceExtFilter: 'all',
    workspaceQuery: '',
    selectedWorkspacePath: null,
    workspaceDetail: null,
    productDir: '',
    productEntries: [],
    productTypeFilter: 'all',
    productQuery: '',
    selectedProductPath: null,
    productDetail: null,
    showAuthorsCol: false
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function post(type, payload) {
    var msg = Object.assign(new Object(), payload || {}, { type: type });
    vscode.postMessage(msg);
  }

  function setBanner(text, isError) {
    var slot = document.getElementById('bannerSlot');
    if (!slot) return;
    slot.textContent = '';
    if (!text) return;
    slot.appendChild(el('div', 'um-banner' + (isError ? ' error' : ''), text));
  }

  window.addEventListener('error', function (ev) {
    setBanner('Webview 脚本错误: ' + (ev && ev.message ? ev.message : String(ev)), true);
  });

  function formatBytes(bytes) {
    if (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) return '-';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function formatTime(ms) {
    if (!ms || !isFinite(ms)) return '-';
    try { return new Date(ms).toLocaleString(); } catch (_e) { return '-'; }
  }

  function formatRelTime(ms) {
    if (!ms || !isFinite(ms)) return '-';
    var diff = Math.max(0, Date.now() - ms) / 1000;
    if (diff < 60) return '刚刚';
    if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
    if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
    if (diff < 86400 * 30) return Math.floor(diff / 86400) + ' 天前';
    try { return new Date(ms).toLocaleDateString(); } catch (_e) { return '-'; }
  }

  function baseName(p) {
    var clean = String(p || '').replace(/[\\\\/]+$/, '');
    var parts = clean.split(/[\\\\/]/);
    return parts[parts.length - 1] || clean;
  }

  var TYPE_LABELS = { paper: '论文', pdf: 'PDF', image: '图片', video: '视频', audio: '音频', webpage: '网页', code: '代码', document: '文档', font: '字体', archive: '归档', other: '其他' };
  var TRIAGE_LABELS = { inbox: '待整理', curated: '已整理', archived: '已封存' };
  var DEFAULT_MATERIAL_ZONES = [
    { slug: 'papers', name: 'Papers', label: '学术文献' },
    { slug: 'books', name: 'Books', label: '书籍专著' },
    { slug: 'documents', name: 'Documents', label: '文档资料' },
    { slug: 'datasets', name: 'Datasets', label: '数据集' },
    { slug: 'media', name: 'Media', label: '图片与媒体' },
    { slug: 'web', name: 'Web', label: '网页与剪藏' },
    { slug: 'code', name: 'Code', label: '代码与规范' },
    { slug: 'other', name: 'Other', label: '其他资料' }
  ];
  var DEFAULT_PLUGIN_ZONES = [
    { slug: 'unimaterials', name: 'UniMaterials', label: '逻辑视图与原料管理' },
    { slug: 'unimap', name: 'UniMap', label: '导图与知识画布' },
    { slug: 'unidata', name: 'UniData', label: '数据集与表格' },
    { slug: 'unioffice', name: 'UniOffice', label: '文档与办公套件' },
    { slug: 'unipapers', name: 'UniPapers', label: '论文与 PDF 批注' },
    { slug: 'unianki', name: 'UniAnki', label: '记忆卡与题库' },
    { slug: 'unilab', name: 'UniLab', label: '实验与 Notebook' },
    { slug: 'unidesign', name: 'UniDesign', label: '设计稿与样式 Token' },
    { slug: 'unimanager', name: 'UniManager', label: '项目与任务管理' },
    { slug: 'uniagents', name: 'UniAgents', label: '智能体与工作流' },
    { slug: 'unidit', name: 'UniDit', label: '文本与结构化编辑' }
  ];
  function typeLabel(t) { return TYPE_LABELS[t] || t || '其他'; }
  function triageLabel(t) { return TRIAGE_LABELS[t] || t || '待整理'; }

  function getSpaceZones(space) {
    var all = (state.storageZones && Array.isArray(state.storageZones.zones)) ? state.storageZones.zones : [];
    var matched = all.filter(function (z) { return z && z.space === space; });
    if (matched.length > 0) return matched;
    var defs = space === 'materials' ? DEFAULT_MATERIAL_ZONES : DEFAULT_PLUGIN_ZONES;
    var partitionBy = space === 'materials' ? 'type' : 'plugin';
    return defs.map(function (d) {
      return {
        space: space,
        partitionBy: partitionBy,
        slug: d.slug,
        name: d.name,
        plugin: d.name,
        label: d.label,
        relPath: d.name,
        absPath: d.name,
        exists: false,
        fileCount: 0,
        dirCount: 0
      };
    });
  }

  function findActiveZone(zones, relDir) {
    var clean = String(relDir || '').replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '');
    if (!clean) return null;
    var cleanLower = clean.toLowerCase();
    var first = cleanLower.split('/')[0];
    for (var i = 0; i < (zones || []).length; i++) {
      var z = zones[i];
      var zRel = String(z.relPath || '').replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '').split('/')[0].toLowerCase();
      var zName = String(z.name || '').trim().toLowerCase();
      var zPlugin = String(z.plugin || '').trim().toLowerCase();
      var zSlug = String(z.slug || '').trim().toLowerCase();
      if (zRel === first || zName === first || zPlugin === first || zSlug === first) {
        return z;
      }
    }
    for (var j = 0; j < (zones || []).length; j++) {
      var z2 = zones[j];
      if (!z2 || !Array.isArray(z2.extraRelPaths)) continue;
      for (var k = 0; k < z2.extraRelPaths.length; k++) {
        var extra = String(z2.extraRelPaths[k] || '').replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '').toLowerCase();
        if (!extra) continue;
        if (cleanLower === extra || cleanLower.indexOf(extra + '/') === 0) {
          return z2;
        }
      }
    }
    return null;
  }

  function matchesMaterialZoneItem(item, zone) {
    if (!zone) return true;
    var prefixes = {};
    var rel = String(zone.relPath || '').replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '').toLowerCase();
    if (rel) prefixes[rel] = true;
    if (zone.name) prefixes[String(zone.name).trim().toLowerCase()] = true;
    if (zone.plugin) prefixes[String(zone.plugin).trim().toLowerCase()] = true;
    if (zone.slug) prefixes[String(zone.slug).trim().toLowerCase()] = true;

    var candidates = [item.materialsRelPath, item.vaultRelPath];
    if (Array.isArray(item.attachments)) {
      for (var i = 0; i < item.attachments.length; i++) {
        candidates.push(item.attachments[i].materialsRelPath, item.attachments[i].vaultRelPath);
      }
    }
    for (var j = 0; j < candidates.length; j++) {
      var raw = candidates[j];
      if (!raw) continue;
      var clean = String(raw)
        .replace(/^materials:\\/\\/(?:file\\/)?/i, '')
        .replace(/^vault:\\/\\//i, '')
        .replace(/\\\\/g, '/')
        .replace(/^\\/+/, '')
        .toLowerCase();
      if (!clean) continue;
      var first = clean.split('/')[0];
      if (first && prefixes[first]) return true;
    }
    return false;
  }

  function renderZoneStrip(containerId, space, activeRelDir, onSelectZone) {
    var box = document.getElementById(containerId);
    if (!box) return;
    box.textContent = '';
    var zones = getSpaceZones(space);
    var activeZone = findActiveZone(zones, activeRelDir);

    box.appendChild(el('span', 'us-zone-label', space === 'materials' ? '类型分区' : '插件分区'));

    var allBtn = el('button', 'us-zone-pill' + (!activeZone ? ' active' : ''), '全部');
    allBtn.type = 'button';
    allBtn.setAttribute('data-zone-slug', 'all');
    allBtn.addEventListener('click', function () { onSelectZone(null); });
    box.appendChild(allBtn);

    zones.forEach(function (z) {
      var displayName = z.name || z.plugin || z.slug;
      var count = Number(z.fileCount) || 0;
      var isSelected = Boolean(activeZone && activeZone.slug === z.slug);
      var cls = 'us-zone-pill' + (isSelected ? ' active' : '') + (count === 0 ? ' is-empty' : '');
      var btn = el('button', cls);
      btn.type = 'button';
      btn.setAttribute('data-zone-slug', z.slug);
      btn.title = displayName + ' · ' + (z.label || '') + '\\n' + (z.absPath || z.relPath) + '\\n' + count + ' 个文件';
      btn.appendChild(el('span', '', displayName));
      btn.appendChild(el('span', 'us-zone-count', String(count)));
      btn.addEventListener('click', function () { onSelectZone(z); });
      box.appendChild(btn);
    });
  }

  function renderMaterialsZones() {
    renderZoneStrip('matZonesStrip', 'materials', state.activeMaterialZone || '', function (zone) {
      state.activeMaterialZone = zone ? zone.relPath : null;
      post('materialsSelectZone', { relPath: state.activeMaterialZone || '' });
      renderMaterialsZones();
      renderItems();
    });
  }

  function buildCrumbs(relDir) {
    var clean = String(relDir || '').replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '');
    if (!clean) return [];
    var parts = clean.split('/').filter(Boolean);
    var out = [];
    var acc = '';
    for (var i = 0; i < parts.length; i++) {
      acc = acc ? (acc + '/' + parts[i]) : parts[i];
      out.push({ label: parts[i], path: acc });
    }
    return out;
  }

  function matchesWorkspaceExt(name, kind, extFilter) {
    if (kind === 'folder') return true;
    if (!extFilter || extFilter === 'all') return true;
    var lower = String(name || '').toLowerCase();
    if (extFilter === '.um') return /\\.(um|olook|mmd|mermaid)$/.test(lower);
    if (extFilter === '.udoc') return /\\.udoc$/.test(lower);
    if (extFilter === '.ipynb') return /\\.ipynb$/.test(lower);
    if (extFilter === 'office') return /\\.(docx?|xlsx?|pptx?|csv|pdf)$/.test(lower);
    if (extFilter === '.md') return /\\.(md|markdown|mdx)$/.test(lower);
    if (extFilter === 'code') return /\\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|cpp|cc|c|h|hpp|json|yaml|yml|toml|sh|css|html|sql)$/.test(lower);
    return true;
  }

  function matchesProductType(relPath, name, entryType, typeFilter) {
    if (entryType === 'dir') return true;
    if (!typeFilter || typeFilter === 'all') return true;
    var lowerName = String(name || '').toLowerCase();
    var lowerRel = String(relPath || '').replace(/\\\\/g, '/').toLowerCase();
    if (typeFilter === '.apkg') return /\\.apkg$/.test(lowerName);
    if (typeFilter === '.annotations') return /\\.annotations(?:\\.json|\\.md)?$/.test(lowerName) || lowerRel.indexOf('annotations') !== -1;
    if (typeFilter === 'design') return /\\.(svg|css|tokens\\.json)$/.test(lowerName) || /(^|\\/)(design|tokens)\\//.test(lowerRel);
    if (typeFilter === 'reports') return /\\.(md|html|pdf|tex|bib|ris|json)$/.test(lowerName) || /(^|\\/)(reports?|bibliography)\\//.test(lowerRel);
    if (typeFilter === '.xlsx') return /\\.(xlsx?|csv)$/.test(lowerName);
    if (typeFilter === '.ipynb') return /\\.ipynb$/.test(lowerName);
    if (typeFilter === 'bib') return /\\.(bib|bibtex|ris|csl\\.json)$/.test(lowerName) || lowerRel.indexOf('bibliography') !== -1;
    return true;
  }

  function renderHeader() {
    var isViews = state.activeDomain === 'views';
    var isSys = state.activeDomain === 'systemTables';
    var isPhysical = !isViews && !isSys;
    var domPhys = document.getElementById('domainPhysical');
    var domViews = document.getElementById('domainViews');
    var domSys = document.getElementById('domainSystemTables');
    var physTabs = document.getElementById('physicalSpaceTabs');
    var headerSep = document.getElementById('headerSep');
    var viewsPane = document.getElementById('domainViewsPane');
    var sysPane = document.getElementById('domainSystemTablesPane');
    if (domPhys) domPhys.classList.toggle('active', isPhysical);
    if (domViews) domViews.classList.toggle('active', isViews);
    if (domSys) domSys.classList.toggle('active', isSys);
    if (physTabs) physTabs.classList.toggle('hidden', !isPhysical);
    if (headerSep) headerSep.classList.toggle('hidden', !isPhysical);
    if (viewsPane) viewsPane.classList.toggle('hidden', !isViews);
    if (sysPane) sysPane.classList.toggle('hidden', !isSys);

    var tabButtons = [
      ['tabMaterials', 'materials', 'spaceMaterials', 'Materials', state.counts.materials || 0, 'library'],
      ['tabWorkspace', 'workspace', 'spaceWorkspace', 'Workspace', state.counts.workspace || 0, 'briefcase'],
      ['tabProduct', 'product', 'spaceProduct', 'Product', state.counts.product || 0, 'package']
    ];
    for (var i = 0; i < tabButtons.length; i++) {
      var btn = document.getElementById(tabButtons[i][0]);
      var pane = document.getElementById(tabButtons[i][2]);
      var isActive = isPhysical && state.activeTab === tabButtons[i][1];
      if (btn) {
        btn.classList.toggle('active', state.activeTab === tabButtons[i][1]);
        btn.textContent = '';
        btn.appendChild(createIconSvg(tabButtons[i][5]));
        btn.appendChild(el('span', '', tabButtons[i][3]));
        btn.appendChild(el('span', 'us-tab-count', String(tabButtons[i][4])));
      }
      if (pane) pane.classList.toggle('hidden', !isActive);
    }

    var mPath = state.roots.materialsRoot || (state.info && state.info.materialsRoot) || '(未配置)';
    var wPath = state.roots.workspaceRoot || (state.info && state.info.workspaceRoot) || '(未配置)';
    var pPath = state.roots.productRoot || (state.info && state.info.productRoot) || '(未配置)';
    var elM = document.getElementById('stripMaterialsPath');
    var elW = document.getElementById('stripWorkspacePath');
    var elP = document.getElementById('stripProductPath');
    if (elM) { elM.textContent = baseName(mPath); elM.title = 'materialsRoot: ' + mPath; }
    if (elW) { elW.textContent = baseName(wPath); elW.title = 'workspaceRoot: ' + wPath; }
    if (elP) { elP.textContent = baseName(pPath); elP.title = 'productRoot: ' + pPath; }

    var badge = document.getElementById('serverStatusBadge');
    if (badge) {
      var online = Boolean(state.serverUrl || state.info);
      badge.textContent = online ? '已连接' : '离线';
      badge.title = state.serverUrl ? ('UniEngine Server: ' + state.serverUrl) : (online ? 'UniEngine Server 已连接' : 'UniEngine Server 未连接');
    }

    renderMountsBar();
  }

  function getMountsForActiveSpace() {
    var role = state.activeTab || 'materials';
    var list = Array.isArray(state.storageMounts)
      ? state.storageMounts.filter(function (m) { return m && m.role === role; })
      : [];
    if (list.length > 0) return list;
    var rootPath = role === 'materials'
      ? (state.roots.materialsRoot || (state.info && state.info.materialsRoot) || '')
      : role === 'workspace'
        ? (state.roots.workspaceRoot || (state.info && state.info.workspaceRoot) || '')
        : (state.roots.productRoot || (state.info && state.info.productRoot) || '');
    if (rootPath) {
      return [{ id: 'builtin:' + role, absPath: rootPath, role: role, label: baseName(rootPath), builtin: true, exists: true }];
    }
    return [];
  }

  function renderMountsBar() {
    var bar = document.getElementById('mountsBar');
    var chips = document.getElementById('mountsChips');
    if (!bar || !chips) return;
    var isPhysical = state.activeDomain === 'physical';
    bar.classList.toggle('hidden', !isPhysical);
    if (!isPhysical) return;

    chips.textContent = '';
    var mounts = getMountsForActiveSpace();
    if (!mounts.length) {
      chips.appendChild(el('span', 'um-muted', '暂无已声明物理目录'));
      return;
    }

    mounts.forEach(function (m) {
      var label = m.label || baseName(m.absPath) || m.absPath;
      var chip = el('span', 'us-mount-chip' + (m.exists === false ? ' is-missing' : ''));
      chip.setAttribute('data-mount-id', m.id || '');
      chip.setAttribute('data-mount-role', m.role || '');
      chip.title = (m.builtin ? '默认根目录 · ' : '自定义挂载 · ') + m.absPath + (m.zoneSlug ? ('\\n分区: ' + m.zoneSlug) : '') + (m.builtin ? '' : '\\n点击 × 仅取消逻辑归属，不删除磁盘文件');
      chip.appendChild(el('span', '', label));
      if (m.zoneSlug) {
        chip.appendChild(el('span', 'us-mount-zone', m.zoneSlug));
      } else if (m.builtin) {
        chip.appendChild(el('span', 'us-mount-zone', '默认'));
      }
      chip.addEventListener('click', function () {
        if (m.absPath) post('mountsRevealOs', { absPath: m.absPath, id: m.id });
      });
      if (!m.builtin) {
        var rm = el('button', 'us-mount-rm', '×');
        rm.type = 'button';
        rm.setAttribute('data-remove-mount-id', m.id || '');
        rm.title = '取消归属声明（不删除磁盘文件）';
        rm.addEventListener('click', function (ev) {
          if (ev && ev.stopPropagation) ev.stopPropagation();
          post('mountsRemove', { id: m.id, label: label, absPath: m.absPath });
        });
        chip.appendChild(rm);
      }
      chips.appendChild(chip);
    });
  }

  function renderPhysicalIdBox(physicalId, copyBtnId) {
    var box = el('div', 'us-physical-id-box');
    box.setAttribute('data-physical-id', physicalId);
    var val = el('span', 'us-physical-id-val', physicalId);
    val.title = 'Unique ID: ' + physicalId;
    var copyBtn = el('button', 'compact us-btn-ico');
    copyBtn.type = 'button';
    copyBtn.appendChild(createIconSvg('copy', 'us-ico-sm'));
    copyBtn.appendChild(el('span', '', '复制'));
    if (copyBtnId) copyBtn.id = copyBtnId;
    copyBtn.setAttribute('data-copy-physical-id', physicalId);
    copyBtn.title = '复制 Unique ID (' + physicalId + ')';
    copyBtn.addEventListener('click', function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      post('copyPhysicalId', { physicalId: physicalId });
    });
    box.appendChild(val);
    box.appendChild(copyBtn);
    return box;
  }

  var metaSaveTimers = {};

  function syncMetaKeysDatalist() {
    var dl = document.getElementById('storageMetaKeysList');
    if (dl) {
      dl.textContent = '';
      (state.metaKeys || []).forEach(function (k) {
        var opt = el('option');
        opt.value = k;
        dl.appendChild(opt);
      });
    }
    var fieldSel = document.getElementById('baseFilterField');
    if (fieldSel) {
      var prevVal = fieldSel.value || 'file.name';
      fieldSel.textContent = '';
      var stdFields = [
        ['file.name', '文件名 (file.name)'],
        ['file.path', '路径 (file.path)'],
        ['file.space', '空间 (file.space)'],
        ['file.zone', '分区 (file.zone)'],
        ['file.ext', '扩展名 (file.ext)'],
        ['file.tags', '标签 (file.tags)'],
        ['status', '状态 (status)'],
        ['rating', '评分 (rating)'],
        ['note', '注释 (note)']
      ];
      stdFields.forEach(function (pair) {
        var o = el('option', '', pair[1]);
        o.value = pair[0];
        fieldSel.appendChild(o);
      });
      (state.metaKeys || []).forEach(function (k) {
        var o = el('option', '', '属性: ' + k + ' (prop.' + k + ')');
        o.value = 'prop.' + k;
        fieldSel.appendChild(o);
      });
      var customOpt = el('option', '', '自定义属性 (prop.…)');
      customOpt.value = 'prop.__custom__';
      fieldSel.appendChild(customOpt);
      fieldSel.value = prevVal;
      if (!fieldSel.value) fieldSel.value = 'file.name';
    }
  }

  function formatPropValue(v) {
    if (Array.isArray(v)) return v.join(', ');
    if (v === undefined || v === null) return '';
    return String(v);
  }

  function parsePropValue(raw) {
    var s = String(raw || '').trim();
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (s !== '' && /^-?\\d+(?:\\.\\d+)?$/.test(s)) return Number(s);
    return s;
  }

  function renderEntryMetaEditor(container, opts) {
    var physicalId = opts && opts.physicalId ? String(opts.physicalId) : '';
    var entryKind = (opts && opts.entryKind) || 'file';
    var seed = (opts && opts.seed) || {};
    if (!physicalId) return;

    if (!state.metaRequested[physicalId]) {
      state.metaRequested[physicalId] = true;
      post('metaGet', { physicalId: physicalId });
    }

    var cached = state.entryMetaCache[physicalId] || {};
    var currentStatus = cached.status !== undefined ? (cached.status || '') : (seed.status || seed.triageStatus || '');
    var currentRating = cached.rating !== undefined ? Number(cached.rating || 0) : Number(seed.rating || 0);
    var currentTags = Array.isArray(cached.tags)
      ? cached.tags.slice()
      : (Array.isArray(seed.tags) ? seed.tags.slice() : []);
    var currentNote = cached.note !== undefined ? (cached.note || '') : (seed.note || '');
    var currentProps = Object.assign({}, seed.properties || {}, cached.properties || {});

    var wrap = el('div', 'um-box');
    wrap.setAttribute('data-meta-editor', physicalId);
    var head = el('div', 'um-section-head');
    head.appendChild(el('span', '', '属性与注释'));
    var saveBtn = el('button', 'compact', '保存属性');
    saveBtn.type = 'button';
    head.appendChild(saveBtn);
    wrap.appendChild(head);

    var topRow = el('div', 'um-row');
    topRow.style.marginBottom = '6px';
    var statusSel = el('select');
    statusSel.style.flex = '1 1 90px';
    [
      ['', '状态: 无'],
      ['inbox', '待整理'],
      ['active', '进行中'],
      ['done', '已完成'],
      ['archived', '已封存']
    ].forEach(function (pair) {
      var opt = el('option', '', pair[1]);
      opt.value = pair[0];
      statusSel.appendChild(opt);
    });
    statusSel.value = currentStatus;

    var ratingSel = el('select');
    ratingSel.style.flex = '1 1 80px';
    for (var r = 0; r <= 5; r++) {
      var ropt = el('option', '', r === 0 ? '未评分' : (String(r) + ' 星'));
      ropt.value = String(r);
      ratingSel.appendChild(ropt);
    }
    ratingSel.value = String(currentRating);
    topRow.appendChild(statusSel);
    topRow.appendChild(ratingSel);
    wrap.appendChild(topRow);

    var tagsField = el('div', 'um-field');
    tagsField.appendChild(el('label', '', '标签（逗号分隔）'));
    var tagsInput = el('input');
    tagsInput.type = 'text';
    tagsInput.placeholder = '例如: 重要, 待复核';
    tagsInput.value = currentTags.join(', ');
    tagsField.appendChild(tagsInput);
    wrap.appendChild(tagsField);

    var propsField = el('div', 'um-field');
    propsField.appendChild(el('label', '', '自定义属性'));
    var propsList = el('div');
    propsField.appendChild(propsList);

    function emitSave(silent) {
      if (metaSaveTimers[physicalId]) {
        clearTimeout(metaSaveTimers[physicalId]);
        delete metaSaveTimers[physicalId];
      }
      var parsedTags = tagsInput.value
        .split(/[,，;；]+/)
        .map(function (t) { return t.trim(); })
        .filter(Boolean);
      var payload = {
        physicalId: physicalId,
        entryKind: entryKind,
        status: statusSel.value || undefined,
        rating: Number(ratingSel.value) || 0,
        tags: parsedTags,
        note: noteArea.value,
        properties: Object.assign({}, currentProps),
        silent: Boolean(silent)
      };
      state.entryMetaCache[physicalId] = Object.assign({}, cached, payload, { updatedAt: Date.now() });
      post('metaUpsert', payload);
    }

    function scheduleAutoSave() {
      if (metaSaveTimers[physicalId]) clearTimeout(metaSaveTimers[physicalId]);
      metaSaveTimers[physicalId] = setTimeout(function () {
        emitSave(true);
      }, 700);
    }

    function rebuildPropRows() {
      propsList.textContent = '';
      var keys = Object.keys(currentProps);
      if (!keys.length) {
        propsList.appendChild(el('div', 'um-muted', '暂无属性'));
        return;
      }
      keys.forEach(function (k) {
        var row = el('div', 'ub-prop-row');
        var kEl = el('span', 'ub-prop-key', k);
        kEl.title = k;
        var vInp = el('input');
        vInp.type = 'text';
        vInp.value = formatPropValue(currentProps[k]);
        vInp.addEventListener('input', function () {
          currentProps[k] = parsePropValue(vInp.value);
          scheduleAutoSave();
        });
        var rmBtn = el('button', 'ghost um-hover-actions', 'x');
        rmBtn.type = 'button';
        rmBtn.title = '删除属性 ' + k;
        rmBtn.addEventListener('click', function () {
          delete currentProps[k];
          rebuildPropRows();
          emitSave(true);
        });
        row.appendChild(kEl);
        row.appendChild(vInp);
        row.appendChild(rmBtn);
        propsList.appendChild(row);
      });
    }
    rebuildPropRows();

    var addRow = el('div', 'um-row');
    addRow.style.marginTop = '4px';
    var addKey = el('input');
    addKey.type = 'text';
    addKey.setAttribute('list', 'storageMetaKeysList');
    addKey.placeholder = '属性键';
    addKey.style.width = '88px';
    var addVal = el('input');
    addVal.type = 'text';
    addVal.placeholder = '属性值';
    addVal.style.flex = '1 1 auto';
    var addBtn = el('button', 'compact', '+');
    addBtn.type = 'button';
    addBtn.title = '添加属性';
    addBtn.addEventListener('click', function () {
      var k = addKey.value.trim();
      if (!k) return;
      currentProps[k] = parsePropValue(addVal.value);
      addKey.value = '';
      addVal.value = '';
      rebuildPropRows();
      emitSave(true);
    });
    addRow.appendChild(addKey);
    addRow.appendChild(addVal);
    addRow.appendChild(addBtn);
    propsField.appendChild(addRow);
    wrap.appendChild(propsField);

    var noteField = el('div', 'um-field');
    noteField.appendChild(el('label', '', '注释'));
    var noteArea = el('textarea', 'ub-note-area');
    noteArea.placeholder = '记录该文件或文件夹的备注说明...';
    noteArea.value = currentNote;
    noteField.appendChild(noteArea);
    wrap.appendChild(noteField);

    statusSel.addEventListener('change', function () { emitSave(true); });
    ratingSel.addEventListener('change', function () { emitSave(true); });
    tagsInput.addEventListener('input', scheduleAutoSave);
    noteArea.addEventListener('input', scheduleAutoSave);
    saveBtn.addEventListener('click', function () { emitSave(false); });

    container.appendChild(wrap);
  }

  function switchDomain(domain, skipPost) {
    if (domain !== 'physical' && domain !== 'views' && domain !== 'systemTables') return;
    state.activeDomain = domain;
    renderHeader();
    if (domain === 'views') {
      renderBasesDomain();
    } else if (domain === 'systemTables') {
      renderSystemTablesDomain();
    } else if (state.activeTab === 'workspace') {
      renderWorkspaceTab();
    } else if (state.activeTab === 'product') {
      renderProductTab();
    }
    if (!skipPost) {
      post('switchDomain', {
        domain: domain,
        baseViewId: state.activeBaseViewId,
        tableId: state.activeSystemTableId
      });
    }
  }

  function switchTab(tab, skipPost) {
    if (tab !== 'materials' && tab !== 'workspace' && tab !== 'product') return;
    state.activeDomain = 'physical';
    state.activeTab = tab;
    renderHeader();
    if (tab === 'workspace') renderWorkspaceTab();
    else if (tab === 'product') renderProductTab();
    if (!skipPost) post('switchSpace', { space: tab });
  }

  // -------- Materials Space Logic (preserved) --------
  function flattenTags(nodes, depth, seen) {
    var out = [];
    var seenSet = seen || new Set();
    var d = depth || 0;
    for (var i = 0; i < (nodes || []).length; i++) {
      var n = nodes[i];
      if (!n || seenSet.has(n.id)) continue;
      seenSet.add(n.id);
      out.push(Object.assign({}, n, { depth: d }));
      if (Array.isArray(n.children) && n.children.length > 0) {
        out.push.apply(out, flattenTags(n.children, d + 1, seenSet));
      }
    }
    return out;
  }

  function formatCreators(creators) {
    if (!Array.isArray(creators)) return '';
    return creators.map(function (c) { return c && c.name ? c.name : ''; }).filter(Boolean).join(', ');
  }

  function storageSummary(item) {
    if (item.materialsRelPath) return { zone: 'materialsRoot', path: 'materials://file/' + item.materialsRelPath };
    if (item.vaultRelPath) return { zone: 'workspaceRoot', path: 'vault://' + item.vaultRelPath };
    if (item.sourceUrl) return { zone: 'URL', path: item.sourceUrl };
    return { zone: 'Pointer', path: 'kernels.db' };
  }

  function ratingStars(rating) {
    var n = Math.max(0, Math.min(5, Number(rating) || 0));
    return n > 0 ? ('*'.repeat(n) + ' (' + n + '/5)') : '-';
  }

  function sendSearch() {
    state.activeSmartId = null;
    post('search', { filter: state.filter });
  }

  function renderTripleDir() {
    var box = document.getElementById('tripleDirBox');
    box.textContent = '';
    if (!state.info) {
      box.appendChild(el('div', 'um-muted', '未连接 UniEngine Server'));
      return;
    }
    var c = state.info.counts || {};
    box.textContent = '附件 ' + (c.attachments || 0) + ' · 批注 ' + (c.annotations || 0);
    box.title = [
      'materialsRoot: ' + (state.info.materialsRoot || '-'),
      'workspaceRoot: ' + (state.info.workspaceRoot || '-'),
      'productRoot: ' + (state.info.productRoot || '-')
    ].join('\\n');
  }

  function renderQuickViews() {
    var root = document.getElementById('quickViewsList');
    root.textContent = '';
    var views = [
      { id: 'all', label: '全部', apply: { triageStatuses: [], assetTypes: [], collectionId: '', tagSlugs: [] } },
      { id: 'inbox', label: '收件箱', apply: { triageStatuses: ['inbox'], assetTypes: [], collectionId: '', tagSlugs: [] } },
      { id: 'curated', label: '已整理', apply: { triageStatuses: ['curated'], assetTypes: [], collectionId: '', tagSlugs: [] } },
      { id: 'papers', label: '论文', apply: { triageStatuses: [], assetTypes: ['paper'], collectionId: '', tagSlugs: [] } },
      { id: 'images', label: '图片', apply: { triageStatuses: [], assetTypes: ['image'], collectionId: '', tagSlugs: [] } },
      { id: 'webpages', label: '网页与文档', apply: { triageStatuses: [], assetTypes: ['webpage', 'document', 'code'], collectionId: '', tagSlugs: [] } },
      { id: 'audioVideo', label: '音视频', apply: { triageStatuses: [], assetTypes: ['audio', 'video'], collectionId: '', tagSlugs: [] } }
    ];
    views.forEach(function (v) {
      var btn = el('button', 'um-nav-item' + (state.activeNav === v.id ? ' active' : ''));
      btn.type = 'button';
      btn.appendChild(el('span', '', v.label));
      btn.addEventListener('click', function () {
        state.activeNav = v.id;
        state.activeSmartId = null;
        state.filter.triageStatuses = v.apply.triageStatuses.slice();
        state.filter.assetTypes = v.apply.assetTypes.slice();
        state.filter.collectionId = v.apply.collectionId;
        state.filter.tagSlugs = v.apply.tagSlugs.slice();
        syncFilterControls();
        renderLeftNav();
        sendSearch();
      });
      root.appendChild(btn);
    });
  }

  function renderCollectionTree(nodes, container, depth) {
    (nodes || []).forEach(function (col) {
      var btn = el('button', 'um-nav-item' + (state.activeNav === 'col:' + col.id ? ' active' : ''));
      btn.type = 'button';
      btn.style.paddingLeft = (8 + depth * 12) + 'px';
      btn.appendChild(el('span', '', col.name));
      btn.appendChild(el('span', 'um-nav-count', String((col.itemIds || []).length)));
      btn.addEventListener('click', function () {
        state.activeNav = 'col:' + col.id;
        state.activeSmartId = null;
        state.filter.collectionId = col.id;
        renderLeftNav();
        sendSearch();
      });
      container.appendChild(btn);
      if (Array.isArray(col.children) && col.children.length > 0) {
        renderCollectionTree(col.children, container, depth + 1);
      }
    });
  }

  function renderCollections() {
    var root = document.getElementById('collectionsList');
    root.textContent = '';
    if (!state.collections.length) {
      root.appendChild(el('div', 'um-muted um-dir-card', '暂无'));
      return;
    }
    renderCollectionTree(state.collections, root, 0);
  }

  function renderSmartCollections() {
    var root = document.getElementById('smartCollectionsList');
    root.textContent = '';
    if (!state.smartCollections.length) {
      root.appendChild(el('div', 'um-muted um-dir-card', '暂无'));
      return;
    }
    state.smartCollections.forEach(function (sc) {
      var row = el('div', 'um-row');
      row.style.marginBottom = '2px';
      var btn = el('button', 'um-nav-item' + (state.activeNav === 'smart:' + sc.id ? ' active' : ''));
      btn.type = 'button';
      btn.style.flex = '1 1 auto';
      btn.title = sc.name + ' (' + (sc.mode || 'ast') + ')';
      btn.appendChild(el('span', '', sc.name));
      btn.addEventListener('click', function () {
        state.activeNav = 'smart:' + sc.id;
        state.activeSmartId = sc.id;
        renderLeftNav();
        post('evalSmartCollection', { id: sc.id });
      });
      var del = el('button', 'ghost um-hover-actions', 'x');
      del.type = 'button';
      del.title = '删除智能合集';
      del.addEventListener('click', function () {
        post('deleteSmartCollection', { id: sc.id });
      });
      row.appendChild(btn);
      row.appendChild(del);
      root.appendChild(row);
    });
  }

  function renderTagBranch(nodes, container, depth) {
    (nodes || []).forEach(function (tag) {
      var btn = el('button', 'um-nav-item' + (state.activeNav === 'tag:' + tag.slug ? ' active' : ''));
      btn.type = 'button';
      btn.style.paddingLeft = (8 + depth * 12) + 'px';
      btn.title = '#' + tag.slug;
      btn.appendChild(el('span', '', tag.name));
      btn.addEventListener('click', function () {
        state.activeNav = 'tag:' + tag.slug;
        state.activeSmartId = null;
        state.filter.tagSlugs = [tag.slug];
        state.filter.includeSubtags = true;
        syncFilterControls();
        renderLeftNav();
        sendSearch();
      });
      container.appendChild(btn);
      if (Array.isArray(tag.children) && tag.children.length > 0) {
        var sub = el('div', 'um-tag-branch');
        renderTagBranch(tag.children, sub, depth + 1);
        container.appendChild(sub);
      }
    });
  }

  function renderTagDag() {
    var root = document.getElementById('tagDagList');
    root.textContent = '';
    if (!state.tagTree.length) {
      root.appendChild(el('div', 'um-muted um-dir-card', '暂无'));
      return;
    }
    renderTagBranch(state.tagTree, root, 0);
  }

  function syncTagDropdowns() {
    state.flatTags = flattenTags(state.tagTree, 0);
    var filterSel = document.getElementById('tagFilter');
    var prevFilter = state.filter.tagSlugs[0] || '';
    filterSel.textContent = '';
    filterSel.appendChild(el('option', '', '全部标签')).value = '';
    for (var i = 0; i < state.flatTags.length; i++) {
      var t = state.flatTags[i];
      var opt = el('option', '', '  '.repeat(t.depth) + t.name);
      opt.value = t.slug;
      filterSel.appendChild(opt);
    }
    filterSel.value = prevFilter;

    var parentSel = document.getElementById('newTagParent');
    var prevParent = parentSel.value;
    parentSel.textContent = '';
    parentSel.appendChild(el('option', '', '顶级标签')).value = '';
    for (var j = 0; j < state.flatTags.length; j++) {
      var t2 = state.flatTags[j];
      var opt2 = el('option', '', '  '.repeat(t2.depth) + t2.name);
      opt2.value = t2.id;
      parentSel.appendChild(opt2);
    }
    parentSel.value = prevParent;
  }

  function syncFilterControls() {
    document.getElementById('searchInput').value = state.filter.query || '';
    document.getElementById('assetTypeFilter').value =
      state.filter.assetTypes.length === 1 ? state.filter.assetTypes[0] : '';
    document.getElementById('tagFilter').value = state.filter.tagSlugs[0] || '';
    document.getElementById('includeSubtagsCheck').checked = state.filter.includeSubtags !== false;
    document.getElementById('triageFilter').value = state.filter.triageStatuses[0] || '';
    document.getElementById('ratingFilter').value = String(state.filter.minRating || 0);
  }

  function renderLeftNav() {
    renderTripleDir();
    renderQuickViews();
    renderCollections();
    renderSmartCollections();
    renderTagDag();
  }

  function selectItem(itemId) {
    state.selectedItemId = itemId;
    renderItems();
    post('selectItem', { id: itemId });
  }

  function renderCard(item) {
    var card = el('div', 'um-card' + (item.id === state.selectedItemId ? ' selected' : ''));
    card.appendChild(el('div', 'um-title', item.title || '(无标题)'));
    var metaParts = [];
    if (item.year) metaParts.push(String(item.year));
    if (item.venue) metaParts.push(item.venue);
    metaParts.push(typeLabel(item.assetType));
    card.appendChild(el('div', 'um-muted', metaParts.slice(0, 3).join(' · ')));
    if (Array.isArray(item.tags) && item.tags.length > 0) {
      var chips = el('div', 'um-chips');
      for (var i = 0; i < Math.min(3, item.tags.length); i++) {
        chips.appendChild(el('span', 'um-chip', '#' + item.tags[i].name));
      }
      if (item.tags.length > 3) chips.appendChild(el('span', 'um-muted', '+' + (item.tags.length - 3)));
      card.appendChild(chips);
    }
    card.addEventListener('click', function () { selectItem(item.id); });
    return card;
  }

  function renderItems() {
    var container = document.getElementById('itemsContainer');
    container.textContent = '';

    var matZones = getSpaceZones('materials');
    var activeZone = findActiveZone(matZones, state.activeMaterialZone || '');
    var visibleItems = activeZone
      ? (state.items || []).filter(function (it) { return matchesMaterialZoneItem(it, activeZone); })
      : (state.items || []);

    var summary = document.getElementById('statusSummary');
    summary.textContent = visibleItems.length + ' 条';
    var scopeLabel = document.getElementById('activeScopeLabel');
    var navLabels = { all: '全部', inbox: '收件箱', curated: '已整理', papers: '论文', images: '图片', webpages: '网页与文档', audioVideo: '音视频' };
    var baseScope = state.activeSmartId
      ? '智能合集'
      : (state.filter.collectionId ? '合集' : (String(state.activeNav).indexOf('tag:') === 0 ? '标签' : (navLabels[state.activeNav] || '')));
    scopeLabel.textContent = activeZone ? ((activeZone.name || activeZone.plugin) + (baseScope && baseScope !== '全部' ? ' · ' + baseScope : '')) : baseScope;

    if (!visibleItems.length) {
      var emptyWrap = el('div', 'um-empty');
      if (activeZone) {
        emptyWrap.appendChild(el('div', '', '当前分区 (' + (activeZone.name || activeZone.plugin) + ') 暂无原料'));
        var actions = el('div', 'us-empty-actions');
        var revealBtn = el('button', 'compact', '在系统中显示');
        revealBtn.type = 'button';
        revealBtn.addEventListener('click', function () {
          post('materialsRevealOs', { relPath: activeZone.relPath });
        });
        actions.appendChild(revealBtn);
        emptyWrap.appendChild(actions);
      } else {
        emptyWrap.textContent = '暂无原料，可从上方导入';
      }
      container.appendChild(emptyWrap);
      return;
    }

    if (state.viewMode === 'grid' || state.viewMode === 'masonry') {
      var wrap = el('div', state.viewMode === 'grid' ? 'um-grid' : 'um-masonry');
      visibleItems.forEach(function (item) { wrap.appendChild(renderCard(item)); });
      container.appendChild(wrap);
      return;
    }

    if (state.viewMode === 'list') {
      var listWrap = el('div', 'um-list');
      visibleItems.forEach(function (item) {
        var row = el('div', 'um-list-row' + (item.id === state.selectedItemId ? ' selected' : ''));
        row.appendChild(el('div', '', item.title || '(无标题)'));
        row.appendChild(el('span', 'um-muted', item.venue || ''));
        row.appendChild(el('span', 'um-muted', item.year ? String(item.year) : ''));
        row.appendChild(el('span', 'um-muted', typeLabel(item.assetType)));
        row.addEventListener('click', function () { selectItem(item.id); });
        listWrap.appendChild(row);
      });
      container.appendChild(listWrap);
      return;
    }

    var colToggle = el('label', 'um-col-toggle');
    var colCheck = el('input');
    colCheck.type = 'checkbox';
    colCheck.checked = Boolean(state.showAuthorsCol);
    colCheck.addEventListener('change', function () {
      state.showAuthorsCol = Boolean(colCheck.checked);
      renderItems();
    });
    colToggle.appendChild(colCheck);
    colToggle.appendChild(el('span', '', '显示作者列'));
    container.appendChild(colToggle);

    var showAuthors = Boolean(state.showAuthorsCol);
    var tblWrap = el('div', 'um-table-wrap');
    var table = el('table', 'um-table');
    var thead = el('thead');
    var hr = el('tr');
    var headers = showAuthors
      ? ['标题', '作者', '年份', '刊物', 'DOI / arXiv', '标签']
      : ['标题', '年份', '刊物', 'DOI / arXiv', '标签'];
    headers.forEach(function (h) {
      hr.appendChild(el('th', '', h));
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    var tbody = el('tbody');
    visibleItems.forEach(function (item) {
      var tr = el('tr', 'um-tr' + (item.id === state.selectedItemId ? ' selected' : ''));
      tr.appendChild(el('td', '', item.title || '(无标题)'));
      if (showAuthors) tr.appendChild(el('td', '', formatCreators(item.creators) || '-'));
      tr.appendChild(el('td', '', item.year ? String(item.year) : '-'));
      tr.appendChild(el('td', '', item.venue || '-'));
      tr.appendChild(el('td', '', item.doi || (item.arxivId ? 'arXiv:' + item.arxivId : '-')));
      tr.appendChild(el('td', '', (item.tags || []).map(function (t) { return t.name; }).join(', ') || '-'));
      tr.addEventListener('click', function () { selectItem(item.id); });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    tblWrap.appendChild(table);
    container.appendChild(tblWrap);
  }

  function renderInspector() {
    var scroll = document.getElementById('inspectorScroll');
    scroll.textContent = '';
    var item = state.selectedDetail;
    if (!item) {
      scroll.appendChild(el('div', 'um-empty', '选择一条原料查看详情'));
      return;
    }

    var headBox = el('div', 'um-path-badge');
    headBox.appendChild(el('div', 'um-view-title', item.title || '(无标题)'));
    var headMeta = [typeLabel(item.assetType)];
    if (item.year) headMeta.push(String(item.year));
    if (item.venue) headMeta.push(item.venue);
    headBox.appendChild(el('div', 'um-muted', headMeta.join(' · ')));
    var matPhysicalId = item.materialsRelPath
      ? ('materials://' + String(item.materialsRelPath).replace(/^materials:\\/\\/(?:file\\/)?/i, '').replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, ''))
      : (item.vaultRelPath
          ? ('workspace://' + String(item.vaultRelPath).replace(/^vault:\\/\\//i, '').replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, ''))
          : ('materials://item/' + item.id));
    headBox.appendChild(renderPhysicalIdBox(matPhysicalId, 'btnMatCopyPhysicalId'));
    var loc = storageSummary(item);
    var details = el('details', 'um-details');
    details.appendChild(el('summary', '', '存储详情'));
    details.appendChild(el('div', 'um-mono', loc.zone + ': ' + loc.path));
    details.appendChild(el('div', 'um-mono', 'Pointer: ' + item.pointerId));
    if (item.contentHash) details.appendChild(el('div', 'um-mono', 'contentHash: ' + item.contentHash.slice(0, 16) + '...'));
    details.appendChild(el('div', 'um-mono', 'ID: ' + item.id));
    headBox.appendChild(details);
    scroll.appendChild(headBox);

    var actionBox = el('div', 'um-box');
    var btnUniPapers = el('button', 'primary', '在 UniPapers 中打开');
    btnUniPapers.type = 'button';
    btnUniPapers.style.width = '100%';
    btnUniPapers.style.marginBottom = '6px';
    btnUniPapers.addEventListener('click', function () {
      post('openInUniPapers', { id: item.id });
    });
    actionBox.appendChild(btnUniPapers);

    var exportRow = el('div', 'um-row');
    exportRow.style.marginBottom = '6px';
    var exportFmt = el('select');
    exportFmt.style.flex = '1 1 auto';
    [
      ['bibtex', 'BibTeX'],
      ['csl-json', 'CSL-JSON'],
      ['ris', 'RIS'],
      ['markdown', 'Markdown']
    ].forEach(function (fmt) {
      var opt = el('option', '', fmt[1]);
      opt.value = fmt[0];
      exportFmt.appendChild(opt);
    });
    var btnExport = el('button', '', '导出');
    btnExport.title = '导出到 Product';
    btnExport.type = 'button';
    btnExport.addEventListener('click', function () {
      post('exportBibliography', { itemIds: [item.id], format: exportFmt.value });
    });
    exportRow.appendChild(exportFmt);
    exportRow.appendChild(btnExport);
    actionBox.appendChild(exportRow);

    var prefRow = el('div', 'um-row');
    var projSel = el('select');
    projSel.style.flex = '1 1 auto';
    ['card', 'badge', 'citation', 'tree', 'table', 'code', 'markdown'].forEach(function (p) {
      var opt = el('option', '', p);
      opt.value = p;
      projSel.appendChild(opt);
    });
    var btnCopyPref = el('button', '', '复制引用');
    btnCopyPref.title = '复制 pointerRef';
    btnCopyPref.type = 'button';
    btnCopyPref.addEventListener('click', function () {
      post('copyPointerRef', { id: item.id, projection: projSel.value });
    });
    prefRow.appendChild(projSel);
    prefRow.appendChild(btnCopyPref);
    actionBox.appendChild(prefRow);
    scroll.appendChild(actionBox);

    var metaBox = el('div', 'um-box');
    metaBox.appendChild(el('div', 'um-section-head', '元数据'));
    function addField(labelText, inputEl) {
      var f = el('div', 'um-field');
      f.appendChild(el('label', '', labelText));
      f.appendChild(inputEl);
      metaBox.appendChild(f);
      return inputEl;
    }

    var fTitle = addField('标题', el('input'));
    fTitle.value = item.title || '';
    var fCreators = addField('作者', el('input'));
    fCreators.placeholder = '逗号分隔';
    fCreators.value = formatCreators(item.creators);
    var fYear = addField('年份', el('input'));
    fYear.type = 'number';
    fYear.value = item.year ? String(item.year) : '';
    var fVenue = addField('刊物', el('input'));
    fVenue.value = item.venue || '';
    var fDoi = addField('DOI', el('input'));
    fDoi.value = item.doi || '';
    var fTriage = addField('整理状态', el('select'));
    ['inbox', 'curated', 'archived'].forEach(function (st) {
      var opt = el('option', '', triageLabel(st));
      opt.value = st;
      fTriage.appendChild(opt);
    });
    fTriage.value = item.triageStatus || 'inbox';

    var fRating = addField('评分', el('select'));
    for (var r = 0; r <= 5; r++) {
      var opt = el('option', '', r === 0 ? '未评分' : String(r) + ' 星');
      opt.value = String(r);
      fRating.appendChild(opt);
    }
    fRating.value = String(item.rating || 0);

    var fUrl = addField('来源 URL', el('input'));
    fUrl.value = item.sourceUrl || '';

    var saveMetaBtn = el('button', '', '保存');
    saveMetaBtn.type = 'button';
    saveMetaBtn.addEventListener('click', function () {
      post('updateMeta', {
        id: item.id,
        title: fTitle.value.trim(),
        creatorsText: fCreators.value,
        year: fYear.value.trim() ? Number(fYear.value.trim()) : null,
        venue: fVenue.value.trim() || null,
        doi: fDoi.value.trim() || null,
        triageStatus: fTriage.value,
        rating: Number(fRating.value) || 0,
        sourceUrl: fUrl.value.trim() || null
      });
    });
    metaBox.appendChild(saveMetaBtn);
    scroll.appendChild(metaBox);

    var tagBox = el('div', 'um-box');
    tagBox.appendChild(el('div', 'um-section-head', '标签'));
    var chips = el('div', 'um-chips');
    chips.style.marginBottom = '6px';
    if (!item.tags || !item.tags.length) {
      chips.appendChild(el('span', 'um-muted', '暂无标签'));
    } else {
      item.tags.forEach(function (t) {
        var chip = el('span', 'um-chip');
        chip.appendChild(el('span', '', '#' + t.name));
        var rm = el('button', 'um-hover-actions', 'x');
        rm.type = 'button';
        rm.title = '移除标签';
        rm.addEventListener('click', function () {
          post('unassignTag', { itemId: item.id, tagSlug: t.slug });
        });
        chip.appendChild(rm);
        chips.appendChild(chip);
      });
    }
    tagBox.appendChild(chips);
    var tagAddRow = el('div', 'um-row');
    var tagInput = el('input');
    tagInput.type = 'text';
    tagInput.placeholder = '添加标签';
    tagInput.style.flex = '1 1 auto';
    var tagAddBtn = el('button', 'compact', '添加');
    tagAddBtn.type = 'button';
    tagAddBtn.addEventListener('click', function () {
      var val = tagInput.value.trim();
      if (!val) return;
      post('assignTag', { itemId: item.id, tag: val });
      tagInput.value = '';
    });
    tagAddRow.appendChild(tagInput);
    tagAddRow.appendChild(tagAddBtn);
    tagBox.appendChild(tagAddRow);
    scroll.appendChild(tagBox);

    var colBox = el('div', 'um-box');
    colBox.appendChild(el('div', 'um-section-head', '合集'));
    var flatCols = [];
    (function walkCols(nodes) {
      (nodes || []).forEach(function (c) {
        flatCols.push(c);
        if (Array.isArray(c.children)) walkCols(c.children);
      });
    })(state.collections);
    var colById = new Map(flatCols.map(function (c) { return [c.id, c]; }));
    var colChips = el('div', 'um-chips');
    colChips.style.marginBottom = '6px';
    var assignedIds = item.collectionIds || [];
    if (!assignedIds.length) {
      colChips.appendChild(el('span', 'um-muted', '未加入'));
    } else {
      assignedIds.forEach(function (cid) {
        var c = colById.get(cid);
        var chip = el('span', 'um-chip');
        chip.appendChild(el('span', '', c ? c.name : cid));
        var rm = el('button', 'um-hover-actions', 'x');
        rm.type = 'button';
        rm.title = '移出合集';
        rm.addEventListener('click', function () {
          post('removeFromCollection', { itemId: item.id, collectionId: cid });
        });
        chip.appendChild(rm);
        colChips.appendChild(chip);
      });
    }
    colBox.appendChild(colChips);
    if (flatCols.length > 0) {
      var colRow = el('div', 'um-row');
      var colSel = el('select');
      colSel.style.flex = '1 1 auto';
      flatCols.forEach(function (c) {
        var opt = el('option', '', c.name);
        opt.value = c.id;
        colSel.appendChild(opt);
      });
      var colAddBtn = el('button', 'compact', '加入');
      colAddBtn.type = 'button';
      colAddBtn.addEventListener('click', function () {
        if (!colSel.value) return;
        post('addToCollection', { itemId: item.id, collectionId: colSel.value });
      });
      colRow.appendChild(colSel);
      colRow.appendChild(colAddBtn);
      colBox.appendChild(colRow);
    }
    scroll.appendChild(colBox);

    var attBox = el('div', 'um-box');
    var attHead = el('div', 'um-section-head');
    attHead.appendChild(el('span', '', '附件 ' + (item.attachments || []).length));
    var attachPdfBtn = el('button', 'ghost', '+');
    attachPdfBtn.title = '附加 PDF';
    attachPdfBtn.type = 'button';
    attachPdfBtn.addEventListener('click', function () {
      post('attachPdf', { materialId: item.id });
    });
    attHead.appendChild(attachPdfBtn);
    attBox.appendChild(attHead);
    if (!item.attachments || !item.attachments.length) {
      attBox.appendChild(el('div', 'um-muted', '暂无'));
    } else {
      item.attachments.forEach(function (att) {
        var row = el('div', 'um-att-item');
        row.appendChild(el('div', '', att.label));
        var p = att.materialsRelPath || att.vaultRelPath || att.sourceUrl || '';
        row.title = att.role + (p ? (': ' + p) : '');
        attBox.appendChild(row);
      });
    }
    scroll.appendChild(attBox);

    var annBox = el('div', 'um-box');
    annBox.appendChild(el('div', 'um-section-head', '批注 ' + (item.annotations || []).length));
    if (!item.annotations || !item.annotations.length) {
      annBox.appendChild(el('div', 'um-muted', '暂无'));
    } else {
      item.annotations.forEach(function (ann) {
        var row = el('div', 'um-ann-item');
        var pageStr = ann.locator && ann.locator.page ? ('p.' + ann.locator.page + ' ') : '';
        if (ann.quoteText) row.appendChild(el('div', '', pageStr + '"' + ann.quoteText + '"'));
        if (ann.note) row.appendChild(el('div', 'um-muted', ann.note));
        annBox.appendChild(row);
      });
    }
    var annForm = el('div', 'um-inline-form');
    annForm.style.border = 'none';
    annForm.style.padding = '0';
    annForm.style.background = 'transparent';
    var annQuote = el('input');
    annQuote.placeholder = '摘录';
    var annNote = el('input');
    annNote.placeholder = '笔记';
    var annSave = el('button', 'compact', '添加批注');
    annSave.type = 'button';
    annSave.addEventListener('click', function () {
      if (!annQuote.value.trim() && !annNote.value.trim()) return;
      post('addAnnotation', {
        materialId: item.id,
        quoteText: annQuote.value.trim() || undefined,
        note: annNote.value.trim() || undefined
      });
    });
    annForm.appendChild(annQuote);
    annForm.appendChild(annNote);
    annForm.appendChild(annSave);
    annBox.appendChild(annForm);
    scroll.appendChild(annBox);

    if (Array.isArray(item.whereUsed) && item.whereUsed.length > 0) {
      var wuBox = el('div', 'um-box');
      wuBox.appendChild(el('div', 'um-section-head', '被引用 ' + item.whereUsed.length));
      item.whereUsed.forEach(function (refNode) {
        var wuRow = el('div', '', refNode.label);
        wuRow.title = refNode.kind + ' · ' + refNode.id;
        wuBox.appendChild(wuRow);
      });
      scroll.appendChild(wuBox);
    }
    renderEntryMetaEditor(scroll, {
      physicalId: matPhysicalId,
      entryKind: 'material',
      seed: {
        status: item.triageStatus,
        rating: item.rating,
        tags: (item.tags || []).map(function (t) { return t.name; })
      }
    });
  }

  // -------- Workspace Space Logic --------
  function parentRelPath(relDir) {
    var clean = String(relDir || '').replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '');
    if (!clean) return '';
    var parts = clean.split('/').filter(Boolean);
    parts.pop();
    return parts.join('/');
  }

  function renderWorkspaceBreadcrumbs() {
    var upBtn = document.getElementById('wsUpBtn');
    if (upBtn) upBtn.disabled = !state.workspaceDir;

    var box = document.getElementById('wsBreadcrumbs');
    box.textContent = '';
    var rootBtn = el('button', 'compact', 'Workspace');
    rootBtn.type = 'button';
    rootBtn.addEventListener('click', function () {
      post('workspaceList', { dir: '' });
    });
    box.appendChild(rootBtn);
    buildCrumbs(state.workspaceDir).forEach(function (c) {
      box.appendChild(el('span', 'us-crumb-sep', '/'));
      var btn = el('button', 'compact', c.label);
      btn.type = 'button';
      btn.addEventListener('click', function () {
        post('workspaceList', { dir: c.path });
      });
      box.appendChild(btn);
    });
  }

  function renderWorkspaceEntries() {
    var tbody = document.getElementById('wsTableBody');
    tbody.textContent = '';
    var emptyNotice = document.getElementById('wsEmptyNotice');

    var q = (state.workspaceQuery || '').trim().toLowerCase();
    var filtered = (state.workspaceEntries || []).filter(function (entry) {
      if (!matchesWorkspaceExt(entry.name, entry.kind, state.workspaceExtFilter)) return false;
      if (q && entry.name.toLowerCase().indexOf(q) === -1 && entry.path.toLowerCase().indexOf(q) === -1) return false;
      return true;
    });

    document.getElementById('wsStatusSummary').textContent = filtered.length + ' 项';
    var wsRootEl = document.getElementById('wsRootLabel');
    wsRootEl.textContent = state.roots.workspaceRoot ? baseName(state.roots.workspaceRoot) : '';
    wsRootEl.title = state.roots.workspaceRoot || '';

    if (emptyNotice) {
      emptyNotice.classList.toggle('hidden', filtered.length > 0);
      if (!filtered.length) {
        emptyNotice.textContent = '';
        var activeWsZone = findActiveZone(getSpaceZones('workspace'), state.workspaceDir);
        if (activeWsZone && !q && state.workspaceExtFilter === 'all') {
          emptyNotice.appendChild(el('div', '', '当前分区 (' + (activeWsZone.name || activeWsZone.plugin) + ') 暂无文件'));
          var wsActions = el('div', 'us-empty-actions');
          var wsReveal = el('button', 'compact', '在系统中显示');
          wsReveal.type = 'button';
          wsReveal.addEventListener('click', function () {
            post('workspaceRevealOs', { relPath: activeWsZone.relPath });
          });
          wsActions.appendChild(wsReveal);
          emptyNotice.appendChild(wsActions);
        } else {
          emptyNotice.textContent = '无匹配项';
        }
      }
    }
    if (!filtered.length) {
      return;
    }

    filtered.forEach(function (entry) {
      var tr = el('tr', 'um-tr' + (entry.path === state.selectedWorkspacePath ? ' selected' : ''));
      var badge = el('span', 'um-type-badge', entry.kind === 'folder' ? 'DIR' : entry.kind === 'map' ? 'MAP' : 'FILE');
      var tdType = el('td');
      tdType.appendChild(badge);
      tr.appendChild(tdType);
      tr.title = entry.path;
      var wsNameTd = el('td');
      wsNameTd.appendChild(createFileCellContent({ kind: entry.kind, name: entry.name }, entry.name));
      tr.appendChild(wsNameTd);
      tr.appendChild(el('td', 'um-muted', entry.kind === 'folder' ? '-' : formatBytes(entry.size)));
      var wsTime = el('td', 'um-muted', formatRelTime(entry.mtimeMs));
      wsTime.title = formatTime(entry.mtimeMs);
      tr.appendChild(wsTime);
      tr.addEventListener('click', function () {
        if (entry.kind === 'folder') {
          state.selectedWorkspacePath = entry.path;
          post('workspaceList', { dir: entry.path });
          post('workspaceSelect', { relPath: entry.path, kind: 'folder' });
        } else {
          state.selectedWorkspacePath = entry.path;
          renderWorkspaceEntries();
          renderWorkspaceInspector();
          post('workspaceSelect', { relPath: entry.path, kind: entry.kind });
        }
      });
      tr.addEventListener('dblclick', function () {
        if (entry.kind !== 'folder') {
          post('workspaceOpenEditor', { relPath: entry.path });
        }
      });
      tbody.appendChild(tr);
    });
  }

  function renderWorkspaceInspector() {
    var scroll = document.getElementById('wsInspector');
    scroll.textContent = '';
    var selPath = state.selectedWorkspacePath;
    if (!selPath) {
      scroll.appendChild(el('div', 'um-empty', '选择文件查看详情'));
      return;
    }

    var entry = (state.workspaceEntries || []).find(function (e) { return e.path === selPath; });
    var detail = state.workspaceDetail;
    var kind = (detail && detail.kind) || (entry && entry.kind) || 'file';
    var name = selPath.split('/').pop() || selPath;

    var headBox = el('div', 'um-path-badge');
    var wsTitle = el('div', 'um-view-title', name);
    wsTitle.title = 'vault://' + selPath;
    headBox.appendChild(wsTitle);
    var wsMeta = [kind];
    if (entry && entry.size !== undefined) wsMeta.push(formatBytes(entry.size));
    headBox.appendChild(el('div', 'um-muted', wsMeta.join(' · ')));
    var wsPhysicalId = 'workspace://' + String(selPath).replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '');
    headBox.appendChild(renderPhysicalIdBox(wsPhysicalId, 'btnWsCopyPhysicalId'));
    scroll.appendChild(headBox);

    var actionBox = el('div', 'um-box');

    var btnRow = el('div', 'um-row');
    btnRow.style.marginBottom = '8px';
    if (kind !== 'folder') {
      var btnOpen = el('button', 'primary compact', '打开');
      btnOpen.title = '在编辑器中打开';
      btnOpen.id = 'btnWsOpenEditor';
      btnOpen.type = 'button';
      btnOpen.addEventListener('click', function () {
        post('workspaceOpenEditor', { relPath: selPath });
      });
      btnRow.appendChild(btnOpen);
    }
    var btnReveal = el('button', 'compact', '在系统中显示');
    btnReveal.id = 'btnWsRevealOs';
    btnReveal.type = 'button';
    btnReveal.addEventListener('click', function () {
      post('workspaceRevealOs', { relPath: selPath });
    });
    btnRow.appendChild(btnReveal);
    actionBox.appendChild(btnRow);

    var renameRow = el('div', 'um-row');
    renameRow.style.marginBottom = '8px';
    var renameInp = el('input');
    renameInp.id = 'wsRenameInput';
    renameInp.type = 'text';
    renameInp.value = name;
    renameInp.style.flex = '1 1 auto';
    var btnRename = el('button', 'compact', '重命名');
    btnRename.id = 'btnWsRename';
    btnRename.type = 'button';
    btnRename.addEventListener('click', function () {
      var next = renameInp.value.trim();
      if (!next || next === name) return;
      post('workspaceRename', { path: selPath, newName: next });
    });
    renameRow.appendChild(renameInp);
    renameRow.appendChild(btnRename);
    actionBox.appendChild(renameRow);

    if (kind !== 'folder') {
      var bakeBox = el('div', 'um-row');
      bakeBox.style.marginBottom = '8px';
      var bakeFmt = el('select');
      bakeFmt.id = 'wsBakeFormat';
      bakeFmt.style.flex = '1 1 auto';
      [
        ['markdown', 'Markdown'],
        ['html', 'HTML'],
        ['json', 'JSON'],
        ['mermaid', 'Mermaid']
      ].forEach(function (pair) {
        var opt = el('option', '', pair[1]);
        opt.value = pair[0];
        bakeFmt.appendChild(opt);
      });
      var btnBake = el('button', 'compact', '固化到 Product');
      btnBake.title = 'Bake to Product';
      btnBake.id = 'btnWsBake';
      btnBake.type = 'button';
      btnBake.addEventListener('click', function () {
        post('workspaceBake', { relPath: selPath, format: bakeFmt.value });
      });
      bakeBox.appendChild(bakeFmt);
      bakeBox.appendChild(btnBake);
      actionBox.appendChild(bakeBox);
    }

    var btnDel = el('button', 'danger compact', '删除');
    btnDel.title = '删除（需确认）';
    btnDel.id = 'btnWsDelete';
    btnDel.type = 'button';
    btnDel.addEventListener('click', function () {
      post('workspaceDelete', { path: selPath, kind: kind });
    });
    actionBox.appendChild(btnDel);
    scroll.appendChild(actionBox);

    var linBox = el('div', 'um-box');
    linBox.id = 'wsLineageBox';
    if (!detail) {
      linBox.appendChild(el('div', 'um-section-head', '被引用'));
      linBox.appendChild(el('div', 'um-muted', '加载中'));
    } else {
      var wuList = detail.whereUsed || [];
      linBox.appendChild(el('div', 'um-section-head', '被引用 ' + wuList.length));
      if (!wuList.length) {
        linBox.appendChild(el('div', 'um-muted', '暂无'));
      } else {
        wuList.forEach(function (w) {
          var wRow = el('div', '', w.label);
          wRow.title = w.kind + ' · ' + w.id;
          linBox.appendChild(wRow);
        });
      }
      var ptrDetails = el('details', 'um-details');
      ptrDetails.appendChild(el('summary', '', 'Pointer 详情'));
      if (detail.pointer) {
        ptrDetails.appendChild(el('div', 'um-mono', 'pointerId: ' + detail.pointer.id));
        ptrDetails.appendChild(el('div', 'um-mono', 'kind: ' + detail.pointer.kind + ' | label: ' + detail.pointer.label));
        if (detail.pointer.canonicalHash) {
          ptrDetails.appendChild(el('div', 'um-mono', 'canonicalHash: ' + String(detail.pointer.canonicalHash).slice(0, 20) + '...'));
        }
      } else {
        ptrDetails.appendChild(el('div', '', '未索引（可通过 vault.syncPointers 同步）'));
      }
      linBox.appendChild(ptrDetails);
    }
    scroll.appendChild(linBox);
    renderEntryMetaEditor(scroll, {
      physicalId: wsPhysicalId,
      entryKind: kind === 'folder' ? 'folder' : 'file'
    });
  }

  function renderWorkspaceZones() {
    renderZoneStrip('wsZonesStrip', 'workspace', state.workspaceDir, function (zone) {
      post('workspaceList', { dir: zone ? zone.relPath : '' });
    });
  }

  function renderWorkspaceTab() {
    renderWorkspaceZones();
    renderWorkspaceBreadcrumbs();
    renderWorkspaceEntries();
    renderWorkspaceInspector();
  }

  // -------- Product Space Logic --------
  function buildSafeSvgNode(rawSvg) {
    try {
      if (typeof DOMParser === 'undefined') return null;
      var doc = new DOMParser().parseFromString(String(rawSvg || ''), 'image/svg+xml');
      if (!doc || !doc.documentElement || (doc.querySelector && doc.querySelector('parsererror'))) return null;
      var rootTag = String(doc.documentElement.tagName || '').toLowerCase();
      if (rootTag !== 'svg') return null;

      var blockedTags = { script: 1, foreignobject: 1, iframe: 1, object: 1, embed: 1 };
      function cloneSafe(src) {
        if (!src) return null;
        if (src.nodeType === 3) {
          return document.createTextNode(src.textContent || '');
        }
        if (src.nodeType !== 1) return null;
        var tag = String(src.tagName || src.nodeName || '').toLowerCase();
        if (!tag || blockedTags[tag]) return null;
        var dst = document.createElementNS
          ? document.createElementNS('http://www.w3.org/2000/svg', tag)
          : document.createElement(tag);
        var attrs = src.attributes || [];
        for (var i = 0; i < attrs.length; i++) {
          var a = attrs[i];
          if (!a || !a.name) continue;
          var attrName = String(a.name).toLowerCase();
          var attrVal = String(a.value || '');
          if (attrName.indexOf('on') === 0) continue;
          if (/javascript:/i.test(attrVal)) continue;
          dst.setAttribute(a.name, attrVal);
        }
        var kids = src.childNodes || [];
        for (var j = 0; j < kids.length; j++) {
          var cloned = cloneSafe(kids[j]);
          if (cloned) dst.appendChild(cloned);
        }
        return dst;
      }

      var safeSvg = cloneSafe(doc.documentElement);
      if (safeSvg && safeSvg.style) {
        safeSvg.style.maxWidth = '100%';
        safeSvg.style.maxHeight = '240px';
      }
      return safeSvg;
    } catch (_e) {
      return null;
    }
  }

  function renderProductBreadcrumbs() {
    var upBtn = document.getElementById('prodUpBtn');
    if (upBtn) upBtn.disabled = !state.productDir;

    var box = document.getElementById('prodBreadcrumbs');
    box.textContent = '';
    var rootBtn = el('button', 'compact', 'Product');
    rootBtn.type = 'button';
    rootBtn.addEventListener('click', function () {
      post('productList', { relDir: '' });
    });
    box.appendChild(rootBtn);
    buildCrumbs(state.productDir).forEach(function (c) {
      box.appendChild(el('span', 'us-crumb-sep', '/'));
      var btn = el('button', 'compact', c.label);
      btn.type = 'button';
      btn.addEventListener('click', function () {
        post('productList', { relDir: c.path });
      });
      box.appendChild(btn);
    });
  }

  function renderProductEntries() {
    var tbody = document.getElementById('prodTableBody');
    tbody.textContent = '';
    var emptyNotice = document.getElementById('prodEmptyNotice');

    var q = (state.productQuery || '').trim().toLowerCase();
    var filtered = (state.productEntries || []).filter(function (entry) {
      if (!matchesProductType(entry.relPath, entry.name, entry.type, state.productTypeFilter)) return false;
      if (q && entry.name.toLowerCase().indexOf(q) === -1 && entry.relPath.toLowerCase().indexOf(q) === -1) return false;
      return true;
    });

    document.getElementById('prodStatusSummary').textContent = filtered.length + ' 项';
    var prodRootEl = document.getElementById('prodRootLabel');
    prodRootEl.textContent = state.roots.productRoot ? baseName(state.roots.productRoot) : '';
    prodRootEl.title = state.roots.productRoot || '';

    if (emptyNotice) {
      emptyNotice.classList.toggle('hidden', filtered.length > 0);
      if (!filtered.length) {
        emptyNotice.textContent = '';
        var activeProdZone = findActiveZone(getSpaceZones('product'), state.productDir);
        if (activeProdZone && !q && state.productTypeFilter === 'all') {
          emptyNotice.appendChild(el('div', '', '当前分区 (' + (activeProdZone.name || activeProdZone.plugin) + ') 暂无产物'));
          var prodActions = el('div', 'us-empty-actions');
          var prodReveal = el('button', 'compact', '在系统中显示');
          prodReveal.type = 'button';
          prodReveal.addEventListener('click', function () {
            post('productRevealOs', { relPath: activeProdZone.relPath });
          });
          prodActions.appendChild(prodReveal);
          emptyNotice.appendChild(prodActions);
        } else {
          emptyNotice.textContent = '无匹配产物';
        }
      }
    }
    if (!filtered.length) {
      return;
    }

    filtered.forEach(function (entry) {
      var tr = el('tr', 'um-tr' + (entry.relPath === state.selectedProductPath ? ' selected' : ''));
      var tdType = el('td');
      tdType.appendChild(el('span', 'um-type-badge', entry.type === 'dir' ? 'DIR' : 'OUT'));
      tr.appendChild(tdType);
      tr.title = entry.relPath;
      var prodNameTd = el('td');
      prodNameTd.appendChild(createFileCellContent({ kind: entry.type, name: entry.name }, entry.name));
      tr.appendChild(prodNameTd);
      tr.appendChild(el('td', 'um-muted', entry.type === 'dir' ? '-' : formatBytes(entry.size)));
      var prodTime = el('td', 'um-muted', formatRelTime(entry.mtimeMs));
      prodTime.title = formatTime(entry.mtimeMs);
      tr.appendChild(prodTime);
      tr.addEventListener('click', function () {
        if (entry.type === 'dir') {
          state.selectedProductPath = entry.relPath;
          post('productList', { relDir: entry.relPath });
        } else {
          state.selectedProductPath = entry.relPath;
          renderProductEntries();
          renderProductInspector();
          post('productSelect', { relPath: entry.relPath, entryType: 'file' });
        }
      });
      tr.addEventListener('dblclick', function () {
        if (entry.type === 'file') {
          post('productOpenEditor', { relPath: entry.relPath });
        }
      });
      tbody.appendChild(tr);
    });
  }

  function renderProductInspector() {
    var scroll = document.getElementById('prodPreviewPane');
    scroll.textContent = '';
    var detail = state.productDetail;
    var selPath = state.selectedProductPath || (detail && detail.relPath) || '';
    if (!selPath) {
      scroll.appendChild(el('div', 'um-empty', '选择产物查看预览'));
      return;
    }

    var entry = (state.productEntries || []).find(function (e) { return e.relPath === selPath; });
    var name = selPath.split('/').pop() || selPath;

    var headBox = el('div', 'um-path-badge');
    var prodTitle = el('div', 'um-view-title', name);
    prodTitle.title = 'product://' + selPath + (detail && detail.absPath ? ('\\n' + detail.absPath) : '');
    headBox.appendChild(prodTitle);
    var sizeVal = (detail && detail.size !== undefined) ? detail.size : (entry && entry.size);
    if (sizeVal !== undefined) headBox.appendChild(el('div', 'um-muted', formatBytes(sizeVal)));
    var prodPhysicalId = 'product://' + String(selPath).replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '');
    headBox.appendChild(renderPhysicalIdBox(prodPhysicalId, 'btnProdCopyPhysicalId'));
    scroll.appendChild(headBox);

    var actionBox = el('div', 'um-box');
    var btnPromote = el('button', 'primary', '提升到 Materials');
    btnPromote.title = 'Promote to Materials';
    btnPromote.id = 'btnProdPromote';
    btnPromote.type = 'button';
    btnPromote.style.width = '100%';
    btnPromote.style.marginBottom = '6px';
    btnPromote.addEventListener('click', function () {
      post('productPromote', { relPath: selPath });
    });
    actionBox.appendChild(btnPromote);

    var btnRow = el('div', 'um-row');
    var btnOpen = el('button', 'compact', '打开');
    btnOpen.title = '在编辑器中打开';
    btnOpen.id = 'btnProdOpenEditor';
    btnOpen.type = 'button';
    btnOpen.addEventListener('click', function () {
      post('productOpenEditor', { relPath: selPath });
    });
    var btnReveal = el('button', 'compact', '在系统中显示');
    btnReveal.id = 'btnProdRevealOs';
    btnReveal.type = 'button';
    btnReveal.addEventListener('click', function () {
      post('productRevealOs', { relPath: selPath });
    });
    var btnCopy = el('button', 'compact', '复制路径');
    btnCopy.id = 'btnProdCopyPath';
    btnCopy.type = 'button';
    btnCopy.addEventListener('click', function () {
      post('productCopyPath', { relPath: selPath });
    });
    btnRow.appendChild(btnOpen);
    btnRow.appendChild(btnReveal);
    btnRow.appendChild(btnCopy);
    actionBox.appendChild(btnRow);
    scroll.appendChild(actionBox);

    var previewBox = el('div', 'um-box');
    previewBox.appendChild(el('div', 'um-section-head', '预览'));
    if (!detail || detail.relPath !== selPath) {
      previewBox.appendChild(el('div', 'um-muted', '加载中'));
    } else if (detail.previewError) {
      previewBox.appendChild(el('div', 'um-muted', detail.previewError));
    } else {
      var rawContent = detail.content || '';
      if (/\\.svg$/i.test(selPath) && rawContent.trim()) {
        var svgNode = buildSafeSvgNode(rawContent);
        if (svgNode) {
          var svgWrap = el('div', 'um-box');
          svgWrap.appendChild(svgNode);
          previewBox.appendChild(svgWrap);
        }
      }
      var displayText = rawContent || '(空文件)';
      if (/\\.json$/i.test(selPath) && rawContent.trim()) {
        try {
          displayText = JSON.stringify(JSON.parse(rawContent), null, 2);
        } catch (_e) {
          displayText = rawContent;
        }
      }
      var pre = el('pre', 'us-preview-pre', displayText);
      pre.id = 'prodPreviewContent';
      previewBox.appendChild(pre);
    }
    scroll.appendChild(previewBox);
    renderEntryMetaEditor(scroll, {
      physicalId: prodPhysicalId,
      entryKind: (entry && entry.type === 'dir') ? 'folder' : 'file'
    });
  }

  function renderProductZones() {
    renderZoneStrip('prodZonesStrip', 'product', state.productDir, function (zone) {
      post('productList', { relDir: zone ? zone.relPath : '' });
    });
  }

  function renderProductTab() {
    renderProductZones();
    renderProductBreadcrumbs();
    renderProductEntries();
    renderProductInspector();
  }

  // -------- Logical Views (Obsidian Bases-style) Logic --------
  var BASE_LAYOUT_LABELS = { table: '表格', cards: '卡片', list: '列表', board: '看板' };
  var BASE_SPACE_LABELS = { materials: 'Materials', workspace: 'Workspace', product: 'Product' };
  var BASE_TRIAGE_LABELS = { inbox: '待整理', curated: '已整理', active: '进行中', done: '已完成', archived: '已封存', unassigned: '未分类' };

  function cloneBaseView(v) {
    if (!v) return null;
    var filter = v.filter || {};
    var fg = v.filterGroup || {};
    var rules = Array.isArray(fg.rules)
      ? fg.rules.map(function (r) { return Object.assign({}, r); })
      : [];
    var forms = Array.isArray(v.forms) && v.forms.length > 0
      ? v.forms.map(function (f) { return Object.assign({}, f); })
      : [{ id: 'form:' + (v.layout || 'table'), name: BASE_LAYOUT_LABELS[v.layout || 'table'] || '表格', type: v.layout || 'table', groupBy: v.groupBy || 'none', sortBy: v.sortBy || 'mtimeDesc' }];
    var activeFormId = v.activeFormId || forms[0].id;
    var activeForm = forms.find(function (f) { return f.id === activeFormId; }) || forms[0];
    return {
      id: v.id,
      name: v.name || '未命名视图',
      description: v.description || '',
      builtin: Boolean(v.builtin),
      filePath: v.filePath || undefined,
      source: {
        spaces: Array.isArray(v.source && v.source.spaces) ? v.source.spaces.slice() : ['materials', 'workspace', 'product'],
        zoneSlugs: Array.isArray(v.source && v.source.zoneSlugs) ? v.source.zoneSlugs.slice() : undefined,
        collectionId: (v.source && v.source.collectionId) || undefined
      },
      filter: {
        query: filter.query || '',
        exts: Array.isArray(filter.exts) ? filter.exts.slice() : undefined,
        tags: Array.isArray(filter.tags) ? filter.tags.slice() : undefined,
        triageStatus: Array.isArray(filter.triageStatus) ? filter.triageStatus.slice() : (filter.triageStatus || undefined),
        minRating: filter.minRating || undefined,
        properties: Array.isArray(filter.properties) ? filter.properties.map(function (p) { return Object.assign({}, p); }) : [],
        hasNote: Boolean(filter.hasNote)
      },
      filterGroup: {
        combinator: fg.combinator === 'or' ? 'or' : 'and',
        negate: Boolean(fg.negate),
        rules: rules
      },
      layout: activeForm.type || v.layout || 'table',
      columns: Array.isArray(activeForm.columns || v.columns) ? (activeForm.columns || v.columns).slice() : undefined,
      groupBy: activeForm.groupBy || v.groupBy || 'none',
      sortBy: activeForm.sortBy || v.sortBy || 'mtimeDesc',
      forms: forms,
      activeFormId: activeForm.id
    };
  }

  function syncDraftActiveForm(draft) {
    if (!draft) return;
    var layout = draft.layout || 'table';
    if (!Array.isArray(draft.forms) || draft.forms.length === 0) {
      draft.forms = [{ id: 'form:' + layout, name: BASE_LAYOUT_LABELS[layout] || layout, type: layout, groupBy: draft.groupBy || 'none', sortBy: draft.sortBy || 'mtimeDesc' }];
    }
    var found = draft.forms.find(function (f) { return f.type === layout; });
    if (!found) {
      found = { id: 'form:' + layout, name: BASE_LAYOUT_LABELS[layout] || layout, type: layout, groupBy: draft.groupBy || 'none', sortBy: draft.sortBy || 'mtimeDesc' };
      draft.forms.push(found);
    } else {
      found.groupBy = draft.groupBy || 'none';
      found.sortBy = draft.sortBy || 'mtimeDesc';
    }
    draft.activeFormId = found.id;
  }

  function evaluateFilterRuleClient(item, rule) {
    if (!rule || !rule.field) return true;
    var f = String(rule.field).trim();
    var vals = [];
    if (f === 'file.name') {
      if (item.name || item.title) vals = [String(item.name || item.title)];
    } else if (f === 'file.path') {
      if (item.relPath) vals = [String(item.relPath)];
    } else if (f === 'file.space') {
      if (item.space) vals = [String(item.space)];
    } else if (f === 'file.zone') {
      if (item.zoneSlug) vals.push(String(item.zoneSlug));
      if (item.zoneName) vals.push(String(item.zoneName));
    } else if (f === 'file.ext') {
      var ext = String(item.ext || '').trim().toLowerCase();
      if (ext) vals = [ext.charAt(0) === '.' ? ext : '.' + ext];
    } else if (f === 'file.tags') {
      vals = Array.isArray(item.tags) ? item.tags.map(function (t) { return String(t); }) : [];
    } else if (f === 'status') {
      var st = String(item.status || item.triageStatus || '').trim();
      if (st) vals = [st];
    } else if (f === 'rating') {
      if (typeof item.rating === 'number' && isFinite(item.rating)) vals = [item.rating];
    } else if (f === 'note') {
      var nt = String(item.note || '').trim();
      if (nt) vals = [nt];
    } else if (f.indexOf('prop.') === 0) {
      var key = f.slice(5).trim();
      var props = item.properties && typeof item.properties === 'object' ? item.properties : {};
      if (key && Object.prototype.hasOwnProperty.call(props, key) && props[key] !== undefined && props[key] !== null && props[key] !== '') {
        vals = Array.isArray(props[key]) ? props[key].map(function (x) { return String(x); }) : [props[key]];
      }
    }
    var present = vals.length > 0;
    var op = rule.op;
    if (op === 'exists') return present;
    if (op === 'notExists') return !present;
    var expected = String(rule.value || '').trim();
    var expectedLower = expected.toLowerCase();
    var strVals = vals.map(function (v) { return String(v); });
    var lowerVals = strVals.map(function (s) { return s.trim().toLowerCase(); });
    if (op === 'eq') {
      if (!present) return false;
      if (f === 'file.ext' && expectedLower && expectedLower.charAt(0) !== '.') expectedLower = '.' + expectedLower;
      return lowerVals.some(function (v) { return v === expectedLower; });
    }
    if (op === 'neq') {
      if (!present) return true;
      if (f === 'file.ext' && expectedLower && expectedLower.charAt(0) !== '.') expectedLower = '.' + expectedLower;
      return !lowerVals.some(function (v) { return v === expectedLower; });
    }
    if (op === 'contains') return present && lowerVals.some(function (v) { return v.indexOf(expectedLower) !== -1; });
    if (op === 'notContains') return !present || !lowerVals.some(function (v) { return v.indexOf(expectedLower) !== -1; });
    if (op === 'matches' || op === 'notMatches') {
      if (!expected) return op === 'matches';
      var re;
      try { re = new RegExp(expected, 'i'); } catch (e) { return op === 'notMatches'; }
      var ok = present && strVals.some(function (v) { return re.test(v); });
      return op === 'matches' ? ok : !ok;
    }
    if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
      if (!present || !expected) return false;
      var expNum = Number(expected);
      var expIsNum = isFinite(expNum);
      return vals.some(function (v) {
        var vNum = typeof v === 'number' ? v : Number(String(v));
        if (expIsNum && isFinite(vNum)) {
          if (op === 'gt') return vNum > expNum;
          if (op === 'gte') return vNum >= expNum;
          if (op === 'lt') return vNum < expNum;
          return vNum <= expNum;
        }
        var cmp = String(v).localeCompare(expected);
        if (op === 'gt') return cmp > 0;
        if (op === 'gte') return cmp >= 0;
        if (op === 'lt') return cmp < 0;
        return cmp <= 0;
      });
    }
    return true;
  }

  function evaluateFilterGroupClient(item, fg) {
    if (!fg || !Array.isArray(fg.rules) || !fg.rules.length) return true;
    var ok = fg.combinator === 'or'
      ? fg.rules.some(function (r) { return evaluateFilterRuleClient(item, r); })
      : fg.rules.every(function (r) { return evaluateFilterRuleClient(item, r); });
    return fg.negate ? !ok : ok;
  }

  function selectBaseEntry(entry) {
    if (!entry) return;
    state.selectedBasePhysicalId = entry.physicalId;
    renderBasesCanvas();
    post('selectEntryForInspector', { entry: entry });
  }

  function getActiveBaseView() {
    if (state.activeBaseDraft) return state.activeBaseDraft;
    var found = (state.baseViews || []).find(function (v) { return v.id === state.activeBaseViewId; });
    if (!found && state.baseViews && state.baseViews.length > 0) found = state.baseViews[0];
    state.activeBaseDraft = cloneBaseView(found || {
      id: 'builtin:all-files',
      name: '全部文件',
      builtin: true,
      source: { spaces: ['materials', 'workspace', 'product'] },
      filterGroup: { combinator: 'and', rules: [] },
      layout: 'table',
      groupBy: 'none',
      sortBy: 'mtimeDesc'
    });
    return state.activeBaseDraft;
  }

  function triggerBaseQuery() {
    var draft = getActiveBaseView();
    syncDraftActiveForm(draft);
    renderBasesToolbar();
    renderBasesCanvas();
    post('basesQuery', { view: draft, limit: 500 });
  }

  function groupBaseRecordsClient(items, groupBy) {
    if (!items || !items.length) return [];
    if (!groupBy || groupBy === 'none') {
      return [{ key: 'all', label: '全部', items: items.slice() }];
    }
    var groups = new Map();
    function ensure(k, lbl) {
      var g = groups.get(k);
      if (!g) {
        g = { key: k, label: lbl, items: [] };
        groups.set(k, g);
      }
      return g;
    }
    if (groupBy === 'space') {
      ['materials', 'workspace', 'product'].forEach(function (sp) {
        var matched = items.filter(function (it) { return it.space === sp; });
        if (matched.length > 0) groups.set(sp, { key: sp, label: BASE_SPACE_LABELS[sp] || sp, items: matched });
      });
      return Array.from(groups.values());
    }
    items.forEach(function (it) {
      var key = 'other';
      var label = '其他';
      if (groupBy === 'zone') {
        key = String(it.zoneSlug || it.zoneName || 'unassigned').toLowerCase();
        label = it.zoneName || it.zoneSlug || '未分区';
      } else if (groupBy === 'triageStatus') {
        var st = String(it.triageStatus || it.status || '').trim().toLowerCase();
        key = st || 'unassigned';
        label = BASE_TRIAGE_LABELS[key] || st || '未分类';
      } else if (groupBy === 'ext') {
        var extVal = String(it.ext || '').trim().toLowerCase();
        key = extVal || 'none';
        label = extVal || '无扩展名';
      }
      ensure(key, label).items.push(it);
    });
    return Array.from(groups.values());
  }

  function createBaseEntryActions(entry) {
    var wrap = el('span', 'ub-row-actions');
    var btnOpen = el('button', 'compact us-btn-ico');
    btnOpen.type = 'button';
    btnOpen.title = '打开文件';
    btnOpen.appendChild(createIconSvg('open-file', 'us-ico-sm'));
    btnOpen.appendChild(el('span', '', '打开'));
    btnOpen.addEventListener('click', function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      post('basesOpenEntry', { entry: entry });
    });
    var btnLocate = el('button', 'compact us-btn-ico');
    btnLocate.type = 'button';
    btnLocate.title = '切换到物理位置并选中该文件';
    btnLocate.appendChild(createIconSvg('locate', 'us-ico-sm'));
    btnLocate.appendChild(el('span', '', '定位物理位置'));
    btnLocate.addEventListener('click', function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      post('basesLocatePhysical', {
        physicalId: entry.physicalId,
        space: entry.space,
        relPath: entry.relPath,
        materialId: entry.materialId
      });
    });
    wrap.appendChild(btnOpen);
    wrap.appendChild(btnLocate);
    return wrap;
  }

  function renderBaseCard(entry) {
    var card = el('div', 'um-card' + (entry.physicalId === state.selectedBasePhysicalId ? ' selected' : ''));
    var cardTitle = el('div', 'um-title');
    cardTitle.appendChild(createFileCellContent(
      { kind: entry.kind, ext: entry.ext, name: entry.name || entry.title || entry.relPath },
      entry.title || entry.name || entry.relPath
    ));
    card.appendChild(cardTitle);
    var metaParts = [BASE_SPACE_LABELS[entry.space] || entry.space];
    if (entry.zoneName || entry.zoneSlug) metaParts.push(entry.zoneName || entry.zoneSlug);
    if (entry.year) metaParts.push(String(entry.year));
    else if (entry.ext) metaParts.push(entry.ext);
    card.appendChild(el('div', 'um-muted', metaParts.slice(0, 3).join(' · ')));

    var footer = el('div', 'ub-card-footer');
    var chips = el('div', 'um-chips');
    var tags = Array.isArray(entry.tags) ? entry.tags : [];
    for (var i = 0; i < Math.min(3, tags.length); i++) {
      chips.appendChild(el('span', 'um-chip', '#' + tags[i]));
    }
    if (tags.length > 3) chips.appendChild(el('span', 'um-muted', '+' + (tags.length - 3)));
    footer.appendChild(chips);
    footer.appendChild(createBaseEntryActions(entry));
    card.appendChild(footer);

    card.addEventListener('click', function () {
      selectBaseEntry(entry);
    });
    return card;
  }

  var BASE_FIELD_LABELS = {
    'file.name': '文件名',
    'file.path': '路径',
    'file.space': '空间',
    'file.zone': '分区',
    'file.ext': '扩展名',
    'file.tags': '标签',
    status: '状态',
    rating: '评分',
    note: '注释'
  };
  var BASE_OP_LABELS = {
    eq: '等于',
    neq: '不等于',
    contains: '包含',
    notContains: '不包含',
    matches: '正则匹配',
    notMatches: '正则排除',
    gt: '>',
    gte: '>=',
    lt: '<',
    lte: '<=',
    exists: '存在',
    notExists: '不存在'
  };

  function renderBasesToolbar() {
    var draft = getActiveBaseView();
    var spaces = (draft.source && draft.source.spaces) || [];
    [
      ['baseScopeMaterials', 'materials'],
      ['baseScopeWorkspace', 'workspace'],
      ['baseScopeProduct', 'product']
    ].forEach(function (pair) {
      var btn = document.getElementById(pair[0]);
      if (btn) btn.classList.toggle('active', spaces.indexOf(pair[1]) !== -1);
    });

    var qInp = document.getElementById('baseQueryInput');
    if (qInp && qInp.value !== ((draft.filter && draft.filter.query) || '')) {
      qInp.value = (draft.filter && draft.filter.query) || '';
    }

    [
      ['baseLayoutTable', 'table'],
      ['baseLayoutCards', 'cards'],
      ['baseLayoutList', 'list'],
      ['baseLayoutBoard', 'board']
    ].forEach(function (pair) {
      var btn = document.getElementById(pair[0]);
      if (btn) btn.classList.toggle('active', (draft.layout || 'table') === pair[1]);
    });

    var grpSel = document.getElementById('baseGroupBySelect');
    if (grpSel) grpSel.value = draft.groupBy || 'none';
    var sortSel = document.getElementById('baseSortBySelect');
    if (sortSel) sortSel.value = draft.sortBy || 'mtimeDesc';

    var combSel = document.getElementById('baseFilterCombinator');
    if (combSel) combSel.value = (draft.filterGroup && draft.filterGroup.combinator === 'or') ? 'or' : 'and';

    var rulesEl = document.getElementById('baseFilterRulesList');
    if (rulesEl) {
      rulesEl.textContent = '';
      var rules = (draft.filterGroup && Array.isArray(draft.filterGroup.rules)) ? draft.filterGroup.rules : [];
      rules.forEach(function (rule, idx) {
        var chip = el('span', 'ub-rule-chip');
        var fieldLabel = BASE_FIELD_LABELS[rule.field] || (rule.field && rule.field.indexOf('prop.') === 0 ? rule.field : rule.field);
        chip.appendChild(el('span', '', fieldLabel));
        chip.appendChild(el('span', 'ub-rule-op', BASE_OP_LABELS[rule.op] || rule.op));
        if (rule.op !== 'exists' && rule.op !== 'notExists') {
          chip.appendChild(el('span', '', String(rule.value || '')));
        }
        var rm = el('button', 'ub-rule-rm', 'x');
        rm.type = 'button';
        rm.title = '移除规则';
        rm.addEventListener('click', function () {
          draft.filterGroup.rules.splice(idx, 1);
          triggerBaseQuery();
        });
        chip.appendChild(rm);
        rulesEl.appendChild(chip);
      });
    }

    var nameEl = document.getElementById('basesActiveViewName');
    if (nameEl) {
      nameEl.textContent = draft.name || '逻辑视图';
      var fallbackUsv = (!draft.builtin && draft.id)
        ? ('UniMaterials/' + String(draft.id).replace(/[^a-zA-Z0-9_-]/g, '_') + '.usv')
        : '';
      var displayFilePath = draft.filePath || fallbackUsv;
      nameEl.title = displayFilePath ? ('Workspace/' + displayFilePath) : (draft.description || draft.name || '逻辑视图');
    }
  }

  function createTinySvg(kind) {
    return createIconSvg(kind === 'lock' ? 'lock' : 'edit', 'us-ico-sm ub-th-icon');
  }

  function getActiveTableColumns() {
    var schema = state.storageSchema || { readonlyFields: [], appendableFields: [] };
    var ro = Array.isArray(schema.readonlyFields) ? schema.readonlyFields : [];
    var ap = Array.isArray(schema.appendableFields) ? schema.appendableFields : [];
    return {
      readonlyFields: ro,
      appendableFields: ap,
      allFields: ro.concat(ap)
    };
  }

  function getEntryFieldRawValue(entry, col) {
    var key = col.key;
    if (key === 'name') return entry.title || entry.name || '';
    if (key === 'space') return BASE_SPACE_LABELS[entry.space] || entry.space || '';
    if (key === 'zone') return entry.zoneName || entry.zoneSlug || '';
    if (key === 'ext') return entry.ext || entry.materialType || entry.kind || '';
    if (key === 'mtime') return entry.mtimeMs || '';
    if (key === 'tags') return Array.isArray(entry.tags) ? entry.tags : [];
    if (key === 'note') return entry.note ? String(entry.note) : '';
    if (key === 'status') return entry.status || entry.triageStatus || '';
    if (key === 'rating') return (typeof entry.rating === 'number' && entry.rating > 0) ? entry.rating : '';
    var propKey = key.indexOf('prop.') === 0 ? key.slice(5) : key;
    var props = (entry.properties && typeof entry.properties === 'object') ? entry.properties : {};
    return props[propKey] !== undefined ? props[propKey] : '';
  }

  function formatEntryFieldDisplay(entry, col) {
    var key = col.key;
    var val = getEntryFieldRawValue(entry, col);
    if (key === 'mtime') return formatRelTime(entry.mtimeMs);
    if (key === 'tags' || col.valueType === 'tags') {
      var arr = Array.isArray(val) ? val : (val ? String(val).split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean) : []);
      if (!arr.length) return '-';
      return arr.slice(0, 3).join(', ') + (arr.length > 3 ? (' +' + (arr.length - 3)) : '');
    }
    if (key === 'note') {
      var s = val ? String(val).trim() : '';
      return s ? (s.length > 36 ? s.slice(0, 36) + '...' : s) : '-';
    }
    if (key === 'rating') {
      return (typeof val === 'number' && val > 0) ? String(val) : '-';
    }
    if (Array.isArray(val)) return val.length ? val.join(', ') : '-';
    var str = (val !== undefined && val !== null) ? String(val).trim() : '';
    return str || '-';
  }

  function applyOptimisticEntryField(entry, col, parsedValue) {
    var key = col.key;
    if (key === 'tags') {
      entry.tags = Array.isArray(parsedValue) ? parsedValue : [];
    } else if (key === 'note') {
      entry.note = parsedValue || undefined;
    } else if (key === 'status') {
      entry.status = parsedValue || undefined;
      entry.triageStatus = parsedValue || undefined;
    } else if (key === 'rating') {
      entry.rating = (typeof parsedValue === 'number' && parsedValue > 0) ? parsedValue : undefined;
    } else {
      var propKey = key.indexOf('prop.') === 0 ? key.slice(5) : key;
      if (!entry.properties || typeof entry.properties !== 'object') entry.properties = {};
      if (parsedValue === undefined || parsedValue === null || parsedValue === '') {
        delete entry.properties[propKey];
      } else {
        entry.properties[propKey] = parsedValue;
      }
    }
  }

  function parseClientInlineValue(col, rawText) {
    var key = col.key;
    if (col.valueType === 'tags' || key === 'tags') {
      return String(rawText || '').split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
    if (col.valueType === 'number' || key === 'rating') {
      var trimmed = String(rawText || '').trim();
      if (!trimmed) return undefined;
      var n = Number(trimmed);
      if (!isFinite(n)) return undefined;
      if (key === 'rating') return Math.max(0, Math.min(5, Math.round(n)));
      return n;
    }
    var clean = String(rawText || '').trim();
    return clean || undefined;
  }

  function startInlineCellEdit(td, entry, col) {
    if (td.classList.contains('ub-cell-editing')) return;
    var prevDisplay = formatEntryFieldDisplay(entry, col);
    var rawVal = getEntryFieldRawValue(entry, col);
    var initialStr = Array.isArray(rawVal) ? rawVal.join(', ') : (rawVal !== undefined && rawVal !== null ? String(rawVal) : '');

    td.classList.add('ub-cell-editing');
    td.textContent = '';

    var finished = false;
    function finish(commit, nextRaw) {
      if (finished) return;
      finished = true;
      td.classList.remove('ub-cell-editing');
      if (commit) {
        var parsedVal = parseClientInlineValue(col, nextRaw);
        applyOptimisticEntryField(entry, col, parsedVal);
        post('metaPatchField', {
          physicalId: entry.physicalId,
          field: col.key,
          value: parsedVal === undefined ? '' : parsedVal,
          entryKind: entry.kind || 'file'
        });
        td.textContent = formatEntryFieldDisplay(entry, col);
        var fullNote = getEntryFieldRawValue(entry, col);
        td.title = (col.key === 'note' && fullNote) ? String(fullNote) : '追加字段 · 点击编辑';
      } else {
        td.textContent = prevDisplay;
      }
    }

    var inputEl;
    if (col.valueType === 'select' || col.key === 'status') {
      inputEl = el('select', 'ub-inline-select');
      var opts = Array.isArray(col.options) && col.options.length
        ? col.options
        : ['inbox', 'to-read', 'reading', 'processed', 'archived'];
      var emptyOpt = el('option', '', '-');
      emptyOpt.value = '';
      inputEl.appendChild(emptyOpt);
      opts.forEach(function (optVal) {
        var o = el('option', '', String(optVal));
        o.value = String(optVal);
        inputEl.appendChild(o);
      });
      inputEl.value = initialStr;
      inputEl.addEventListener('change', function () { finish(true, inputEl.value); });
      inputEl.addEventListener('blur', function () { finish(true, inputEl.value); });
      inputEl.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
        else if (ev.key === 'Enter') { ev.preventDefault(); finish(true, inputEl.value); }
      });
    } else {
      inputEl = el('input', 'ub-inline-input');
      inputEl.type = (col.valueType === 'number' || col.key === 'rating') ? 'number' : 'text';
      if (col.key === 'rating') {
        inputEl.min = '0';
        inputEl.max = '5';
        inputEl.step = '1';
      }
      inputEl.value = initialStr;
      inputEl.placeholder = (col.valueType === 'tags' || col.key === 'tags') ? '标签1, 标签2' : '输入内容';
      inputEl.addEventListener('blur', function () { finish(true, inputEl.value); });
      inputEl.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
        else if (ev.key === 'Enter') { ev.preventDefault(); finish(true, inputEl.value); }
      });
    }

    inputEl.addEventListener('click', function (ev) { ev.stopPropagation(); });
    td.appendChild(inputEl);
    if (typeof inputEl.focus === 'function') inputEl.focus();
    if (typeof inputEl.select === 'function') inputEl.select();
  }

  function renderBasesColToggles(layout) {
    var box = document.getElementById('basesColToggles');
    var popover = document.getElementById('addFieldPopover');
    if (!box) return;
    box.classList.toggle('hidden', layout !== 'table');
    if (layout !== 'table') {
      if (popover) popover.classList.add('hidden');
      return;
    }
    box.textContent = '';
    var colInfo = getActiveTableColumns();
    colInfo.readonlyFields.forEach(function (col) {
      var lbl = el('label');
      lbl.title = '只读字段 · 来自物理文件';
      var cb = el('input');
      cb.type = 'checkbox';
      cb.checked = state.baseTableCols[col.key] !== false;
      cb.addEventListener('change', function () {
        state.baseTableCols[col.key] = Boolean(cb.checked);
        renderBasesCanvas();
      });
      lbl.appendChild(cb);
      lbl.appendChild(el('span', '', col.label));
      box.appendChild(lbl);
    });
    box.appendChild(el('span', 'ub-col-sep'));
    colInfo.appendableFields.forEach(function (col) {
      var lbl = el('label');
      lbl.title = '追加字段 · 点击单元格即可编辑';
      var cb = el('input');
      cb.type = 'checkbox';
      cb.checked = state.baseTableCols[col.key] !== false;
      cb.addEventListener('change', function () {
        state.baseTableCols[col.key] = Boolean(cb.checked);
        renderBasesCanvas();
      });
      lbl.appendChild(cb);
      lbl.appendChild(el('span', '', col.label));
      box.appendChild(lbl);
    });

    var addBtn = el('button', 'compact us-btn-ico');
    addBtn.id = 'btnAddAppendableField';
    addBtn.type = 'button';
    addBtn.title = '新增自定义追加字段列';
    addBtn.appendChild(createIconSvg('add', 'us-ico-sm'));
    addBtn.appendChild(el('span', '', '+ 追加字段'));
    addBtn.addEventListener('click', function () {
      if (!popover) return;
      var willShow = popover.classList.contains('hidden');
      popover.classList.toggle('hidden', !willShow);
      if (willShow) {
        var labelIn = document.getElementById('newFieldLabel');
        if (labelIn && typeof labelIn.focus === 'function') labelIn.focus();
      }
    });
    box.appendChild(addBtn);
  }

  function renderBaseTableGroup(items) {
    var cols = state.baseTableCols;
    var colInfo = getActiveTableColumns();
    var visibleReadonly = colInfo.readonlyFields.filter(function (c) { return cols[c.key] !== false; });
    var visibleAppendable = colInfo.appendableFields.filter(function (c) { return cols[c.key] !== false; });

    var wrap = el('div', 'um-table-wrap');
    var table = el('table', 'um-table');
    var thead = el('thead');
    var hr = el('tr');

    visibleReadonly.forEach(function (col) {
      var th = el('th', 'ub-th-readonly');
      th.title = '只读字段 · 来自物理文件';
      th.setAttribute('data-field-kind', 'readonly');
      th.setAttribute('data-field-key', col.key);
      var inner = el('span', 'ub-th-inner');
      inner.appendChild(createTinySvg('lock'));
      inner.appendChild(el('span', '', col.label));
      th.appendChild(inner);
      hr.appendChild(th);
    });

    visibleAppendable.forEach(function (col) {
      var th = el('th', 'ub-th-appendable');
      th.title = '追加字段 · 点击单元格即可编辑';
      th.setAttribute('data-field-kind', 'appendable');
      th.setAttribute('data-field-key', col.key);
      var inner = el('span', 'ub-th-inner');
      inner.appendChild(createTinySvg('edit'));
      inner.appendChild(el('span', '', col.label));
      if (!col.builtin) {
        var delBtn = el('button', 'ub-th-del', '×');
        delBtn.type = 'button';
        delBtn.title = '移除自定义字段';
        delBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          post('schemaDeleteField', { key: col.key });
        });
        inner.appendChild(delBtn);
      }
      th.appendChild(inner);
      hr.appendChild(th);
    });

    hr.appendChild(el('th', '', ''));
    thead.appendChild(hr);
    table.appendChild(thead);

    var tbody = el('tbody');
    items.forEach(function (entry) {
      var tr = el('tr', 'um-tr' + (entry.physicalId === state.selectedBasePhysicalId ? ' selected' : ''));
      tr.title = entry.relPath || entry.physicalId;

      visibleReadonly.forEach(function (col) {
        var displayVal = formatEntryFieldDisplay(entry, col);
        var td = el('td', col.key === 'name' ? 'ub-cell-readonly' : 'um-muted ub-cell-readonly');
        if (col.key === 'name') {
          td.appendChild(createFileCellContent(
            { kind: entry.kind, ext: entry.ext, name: entry.name || entry.title || displayVal },
            displayVal
          ));
        } else {
          td.textContent = displayVal;
        }
        if (col.key === 'mtime') td.title = formatTime(entry.mtimeMs);
        tr.appendChild(td);
      });

      visibleAppendable.forEach(function (col) {
        var displayVal = formatEntryFieldDisplay(entry, col);
        var td = el('td', 'ub-cell-editable' + (displayVal === '-' ? ' um-muted' : ''), displayVal);
        td.setAttribute('data-field-key', col.key);
        td.setAttribute('data-physical-id', entry.physicalId || '');
        var rawVal = getEntryFieldRawValue(entry, col);
        td.title = (col.key === 'note' && rawVal) ? String(rawVal) : '追加字段 · 点击编辑';
        td.addEventListener('click', function (ev) {
          ev.stopPropagation();
          startInlineCellEdit(td, entry, col);
        });
        tr.appendChild(td);
      });

      var actTd = el('td');
      actTd.appendChild(createBaseEntryActions(entry));
      tr.appendChild(actTd);

      tr.addEventListener('click', function () {
        selectBaseEntry(entry);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  function renderBasesCanvas() {
    var canvas = document.getElementById('basesCanvas');
    if (!canvas) return;
    canvas.textContent = '';

    var draft = getActiveBaseView();
    var layout = draft.layout || 'table';
    var rawItems = Array.isArray(state.baseItems) ? state.baseItems : [];
    var items = (draft.filterGroup && Array.isArray(draft.filterGroup.rules) && draft.filterGroup.rules.length > 0)
      ? rawItems.filter(function (it) { return evaluateFilterGroupClient(it, draft.filterGroup); })
      : rawItems;

    var summaryEl = document.getElementById('basesStatusSummary');
    if (summaryEl) summaryEl.textContent = items.length + ' 项';
    renderBasesColToggles(layout);

    if (!items.length) {
      var empty = el('div', 'um-empty');
      empty.appendChild(el('div', '', '当前逻辑视图暂无匹配条目'));
      canvas.appendChild(empty);
      return;
    }

    if (layout === 'board') {
      var effectiveGroup = (!draft.groupBy || draft.groupBy === 'none') ? 'space' : draft.groupBy;
      var boardGroups = groupBaseRecordsClient(items, effectiveGroup);
      var board = el('div', 'ub-board');
      boardGroups.forEach(function (g) {
        var col = el('div', 'ub-board-col');
        var head = el('div', 'ub-board-col-head');
        head.appendChild(el('span', '', g.label));
        head.appendChild(el('span', '', String(g.items.length)));
        col.appendChild(head);
        var cardsWrap = el('div', 'ub-board-cards');
        g.items.forEach(function (entry) {
          cardsWrap.appendChild(renderBaseCard(entry));
        });
        col.appendChild(cardsWrap);
        board.appendChild(col);
      });
      canvas.appendChild(board);
      return;
    }

    var groups = groupBaseRecordsClient(items, draft.groupBy || 'none');
    var showGroupHeads = Boolean(draft.groupBy && draft.groupBy !== 'none');

    groups.forEach(function (g) {
      var section = el('div', 'ub-group-section');
      if (showGroupHeads) {
        var gh = el('div', 'ub-group-head');
        gh.appendChild(el('span', '', g.label));
        gh.appendChild(el('span', '', String(g.items.length)));
        section.appendChild(gh);
      }

      if (layout === 'table') {
        section.appendChild(renderBaseTableGroup(g.items));
      } else if (layout === 'cards') {
        var grid = el('div', 'um-grid');
        g.items.forEach(function (entry) { grid.appendChild(renderBaseCard(entry)); });
        section.appendChild(grid);
      } else {
        var list = el('div', 'um-list');
        g.items.forEach(function (entry) {
          var row = el('div', 'ub-list-row' + (entry.physicalId === state.selectedBasePhysicalId ? ' selected' : ''));
          row.title = entry.relPath || entry.physicalId;
          var listTitleWrap = el('div');
          listTitleWrap.appendChild(createFileCellContent(
            { kind: entry.kind, ext: entry.ext, name: entry.name || entry.title || '' },
            entry.title || entry.name
          ));
          row.appendChild(listTitleWrap);
          var locText = (BASE_SPACE_LABELS[entry.space] || entry.space) + (entry.zoneName ? (' · ' + entry.zoneName) : '');
          row.appendChild(el('span', 'um-muted', locText));
          var tEl = el('span', 'um-muted', formatRelTime(entry.mtimeMs));
          tEl.title = formatTime(entry.mtimeMs);
          row.appendChild(tEl);
          row.appendChild(createBaseEntryActions(entry));
          row.addEventListener('click', function () {
            selectBaseEntry(entry);
          });
          list.appendChild(row);
        });
        section.appendChild(list);
      }

      canvas.appendChild(section);
    });
  }

  function renderBasesDomain() {
    renderBasesToolbar();
    renderBasesCanvas();
  }

  // -------- Domain 3: 系统表 (Read-Only Core + Appendable Inline Fields) --------
  function formatSysCellDisplay(col, val) {
    if (val === undefined || val === null || val === '') return '-';
    if (col.valueType === 'date' || col.key === 'mtimeMs' || col.key === 'updatedAt') {
      return typeof val === 'number' && val > 0 ? formatRelTime(val) : String(val);
    }
    if (col.valueType === 'boolean') {
      return val === true ? '是' : val === false ? '否' : String(val);
    }
    if (Array.isArray(val)) {
      return val.length ? val.join(', ') : '-';
    }
    return String(val);
  }

  function parseSysCellInput(col, rawText) {
    if (col.valueType === 'tags' || col.key === 'tags') {
      return String(rawText || '').split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
    if (col.valueType === 'number' || col.key === 'rating') {
      var trimmed = String(rawText || '').trim();
      if (!trimmed) return '';
      var n = Number(trimmed);
      if (!isFinite(n)) return '';
      if (col.key === 'rating') return Math.max(0, Math.min(5, Math.round(n)));
      return n;
    }
    return String(rawText || '').trim();
  }

  function startSystemTableCellEdit(td, tableId, row, col) {
    if (!col || col.readonly !== false) return;
    if (td.classList.contains('ub-cell-editing')) return;
    var curVal = row.cells ? row.cells[col.key] : '';
    var prevDisplay = formatSysCellDisplay(col, curVal);
    var initialStr = Array.isArray(curVal) ? curVal.join(', ') : (curVal !== undefined && curVal !== null ? String(curVal) : '');

    td.classList.add('ub-cell-editing');
    td.textContent = '';

    var finished = false;
    function finish(commit, nextRaw) {
      if (finished) return;
      finished = true;
      td.classList.remove('ub-cell-editing');
      if (commit) {
        var parsed = parseSysCellInput(col, nextRaw);
        if (!row.cells) row.cells = {};
        row.cells[col.key] = parsed;
        post('systemTablePatchRow', {
          tableId: tableId,
          rowKey: row.rowKey,
          field: col.key,
          value: parsed
        });
        td.textContent = formatSysCellDisplay(col, parsed);
      } else {
        td.textContent = prevDisplay;
      }
    }

    var inputEl;
    if (col.valueType === 'select') {
      inputEl = el('select', 'ub-inline-select');
      var opts = Array.isArray(col.options) && col.options.length ? col.options : ['active', 'paused', 'archived'];
      var emptyOpt = el('option', '', '-');
      emptyOpt.value = '';
      inputEl.appendChild(emptyOpt);
      opts.forEach(function (optVal) {
        var o = el('option', '', String(optVal));
        o.value = String(optVal);
        inputEl.appendChild(o);
      });
      inputEl.value = initialStr;
      inputEl.addEventListener('change', function () { finish(true, inputEl.value); });
      inputEl.addEventListener('blur', function () { finish(true, inputEl.value); });
      inputEl.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
        else if (ev.key === 'Enter') { ev.preventDefault(); finish(true, inputEl.value); }
      });
    } else {
      inputEl = el('input', 'ub-inline-input');
      inputEl.type = (col.valueType === 'number' || col.key === 'rating') ? 'number' : 'text';
      if (col.key === 'rating') {
        inputEl.min = '0';
        inputEl.max = '5';
        inputEl.step = '1';
      }
      inputEl.value = initialStr;
      inputEl.placeholder = (col.valueType === 'tags' || col.key === 'tags') ? '标签1, 标签2' : '输入追加值';
      inputEl.addEventListener('blur', function () { finish(true, inputEl.value); });
      inputEl.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
        else if (ev.key === 'Enter') { ev.preventDefault(); finish(true, inputEl.value); }
      });
    }

    inputEl.addEventListener('click', function (ev) { ev.stopPropagation(); });
    td.appendChild(inputEl);
    if (typeof inputEl.focus === 'function') inputEl.focus();
    if (typeof inputEl.select === 'function') inputEl.select();
  }

  function renderSystemTablesDomain() {
    var btnFiles = document.getElementById('sysTableBtnFiles');
    var btnMounts = document.getElementById('sysTableBtnMounts');
    if (btnFiles) btnFiles.classList.toggle('active', state.activeSystemTableId === 'vault_files');
    if (btnMounts) btnMounts.classList.toggle('active', state.activeSystemTableId === 'vault_plugin_mounts');

    var descEl = document.getElementById('sysTableDescription');
    var summaryEl = document.getElementById('sysTableStatusSummary');
    var canvas = document.getElementById('sysTableCanvas');
    if (!canvas) return;

    var snap = state.systemTableSnapshot;
    if (!snap || snap.tableId !== state.activeSystemTableId) {
      if (summaryEl) summaryEl.textContent = '加载中...';
      canvas.textContent = '';
      canvas.appendChild(el('div', 'um-muted', '正在加载系统表数据...'));
      return;
    }

    if (descEl) {
      descEl.textContent = (snap.description || '') + (snap.fileRelPath ? (' · ' + snap.fileRelPath) : '');
    }

    var q = String(state.systemTableSearch || '').trim().toLowerCase();
    var allRows = Array.isArray(snap.rows) ? snap.rows : [];
    var cols = Array.isArray(snap.columns) ? snap.columns : [];
    var filteredRows = q
      ? allRows.filter(function (row) {
          if (String(row.rowKey || '').toLowerCase().indexOf(q) !== -1) return true;
          var cells = row.cells || {};
          for (var ci = 0; ci < cols.length; ci++) {
            var v = cells[cols[ci].key];
            if (v !== undefined && v !== null && String(v).toLowerCase().indexOf(q) !== -1) return true;
          }
          return false;
        })
      : allRows;

    if (summaryEl) {
      summaryEl.textContent = filteredRows.length + ' / ' + allRows.length + ' 行' + (snap.fallback ? ' · 降级预览' : ' · 实时同步');
    }

    canvas.textContent = '';
    if (!cols.length) {
      canvas.appendChild(el('div', 'um-muted', '暂无列定义'));
      return;
    }

    var table = el('table', 'us-sys-table');
    var thead = el('thead');
    var headTr = el('tr');
    cols.forEach(function (col) {
      var isRo = col.readonly !== false;
      var th = el('th', isRo ? 'ub-th-readonly' : 'ub-th-appendable');
      th.setAttribute('data-sys-col', col.key);
      th.setAttribute('data-readonly', isRo ? 'true' : 'false');
      th.title = isRo ? '只读核心列 · 由系统自动维护' : '可追加列 · 点击单元格即可行内编辑';
      var thInner = el('span', 'ub-th-inner');
      thInner.appendChild(createIconSvg(isRo ? 'lock' : 'edit', 'us-ico-sm ub-th-icon'));
      thInner.appendChild(el('span', '', col.label || col.key));
      thInner.appendChild(el('span', 'us-sys-lock-tag ' + (isRo ? 'us-sys-badge-ro' : 'us-sys-badge-rw'), isRo ? '只读' : '可追加'));
      th.appendChild(thInner);
      headTr.appendChild(th);
    });
    thead.appendChild(headTr);
    table.appendChild(thead);

    var tbody = el('tbody');
    if (!filteredRows.length) {
      var emptyTr = el('tr');
      var emptyTd = el('td', 'um-muted', q ? '没有匹配的系统表行' : '当前系统表暂无数据行');
      emptyTd.setAttribute('colspan', String(cols.length));
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
    } else {
      filteredRows.forEach(function (row) {
        var tr = el('tr');
        tr.setAttribute('data-row-key', row.rowKey || '');
        cols.forEach(function (col) {
          var isRo = col.readonly !== false;
          var rawVal = row.cells ? row.cells[col.key] : '';
          var display = formatSysCellDisplay(col, rawVal);
          var td = el('td', isRo ? 'us-sys-cell-ro' : 'us-sys-cell-rw ub-cell-editable');
          if (snap.tableId === 'vault_files' && col.key === 'name') {
            td.appendChild(createFileCellContent(
              {
                kind: row.cells ? row.cells.kind : undefined,
                ext: row.cells ? row.cells.ext : undefined,
                name: String(rawVal || '')
              },
              display
            ));
          } else if (snap.tableId === 'vault_plugin_mounts' && col.key === 'relPath') {
            td.appendChild(createFileCellContent({ kind: 'folder', name: display }, display));
          } else {
            td.textContent = display;
          }
          td.setAttribute('data-sys-field', col.key);
          td.setAttribute('data-readonly', isRo ? 'true' : 'false');
          td.title = isRo
            ? ('只读核心列: ' + display)
            : ('点击编辑「' + (col.label || col.key) + '」: ' + display);
          if (!isRo) {
            td.addEventListener('click', function () {
              startSystemTableCellEdit(td, snap.tableId, row, col);
            });
          }
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
    }
    table.appendChild(tbody);
    canvas.appendChild(table);
  }

  function bindStaticControls() {
    document.getElementById('domainPhysical').addEventListener('click', function () { switchDomain('physical'); });
    document.getElementById('domainViews').addEventListener('click', function () { switchDomain('views'); });
    var domSysBtn = document.getElementById('domainSystemTables');
    if (domSysBtn) {
      domSysBtn.addEventListener('click', function () { switchDomain('systemTables'); });
    }
    var sysBtnFiles = document.getElementById('sysTableBtnFiles');
    if (sysBtnFiles) {
      sysBtnFiles.addEventListener('click', function () {
        state.activeSystemTableId = 'vault_files';
        renderSystemTablesDomain();
        post('systemTableQuery', { tableId: 'vault_files' });
      });
    }
    var sysBtnMounts = document.getElementById('sysTableBtnMounts');
    if (sysBtnMounts) {
      sysBtnMounts.addEventListener('click', function () {
        state.activeSystemTableId = 'vault_plugin_mounts';
        renderSystemTablesDomain();
        post('systemTableQuery', { tableId: 'vault_plugin_mounts' });
      });
    }
    var sysSearchIn = document.getElementById('sysTableSearchInput');
    if (sysSearchIn) {
      sysSearchIn.addEventListener('input', function () {
        state.systemTableSearch = String(sysSearchIn.value || '');
        renderSystemTablesDomain();
      });
    }
    var btnSysOpenUstd = document.getElementById('btnSysTableOpenUstd');
    if (btnSysOpenUstd) {
      btnSysOpenUstd.addEventListener('click', function () {
        post('openSystemTableFile', { tableId: state.activeSystemTableId });
      });
    }
    var btnSysSync = document.getElementById('btnSysTableSyncFiles');
    if (btnSysSync) {
      btnSysSync.addEventListener('click', function () {
        post('syncDbFiles');
      });
    }
    var btnSysRefresh = document.getElementById('btnSysTableRefresh');
    if (btnSysRefresh) {
      btnSysRefresh.addEventListener('click', function () {
        post('systemTableQuery', { tableId: state.activeSystemTableId });
      });
    }
    var btnSysAddField = document.getElementById('btnSysTableAddField');
    var sysAddPop = document.getElementById('sysTableAddFieldPopover');
    if (btnSysAddField && sysAddPop) {
      btnSysAddField.addEventListener('click', function () {
        sysAddPop.classList.toggle('hidden');
      });
    }
    var sysNewType = document.getElementById('sysNewFieldType');
    var sysNewOpts = document.getElementById('sysNewFieldOptions');
    if (sysNewType && sysNewOpts) {
      sysNewType.addEventListener('change', function () {
        sysNewOpts.classList.toggle('hidden', sysNewType.value !== 'select');
      });
    }
    var btnSysCancelField = document.getElementById('btnSysCancelAddField');
    if (btnSysCancelField && sysAddPop) {
      btnSysCancelField.addEventListener('click', function () {
        sysAddPop.classList.add('hidden');
      });
    }
    var btnSysConfirmField = document.getElementById('btnSysConfirmAddField');
    if (btnSysConfirmField) {
      btnSysConfirmField.addEventListener('click', function () {
        var labelIn = document.getElementById('sysNewFieldLabel');
        var keyIn = document.getElementById('sysNewFieldKey');
        var label = labelIn ? String(labelIn.value || '').trim() : '';
        if (!label) return;
        var key = keyIn ? String(keyIn.value || '').trim() : '';
        var valueType = sysNewType ? String(sysNewType.value || 'text') : 'text';
        var options = (valueType === 'select' && sysNewOpts)
          ? String(sysNewOpts.value || '').split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean)
          : undefined;
        post('systemTableAddField', {
          tableId: state.activeSystemTableId,
          label: label,
          key: key || undefined,
          valueType: valueType,
          options: options
        });
        if (labelIn) labelIn.value = '';
        if (keyIn) keyIn.value = '';
        if (sysNewOpts) sysNewOpts.value = '';
        if (sysAddPop) sysAddPop.classList.add('hidden');
      });
    }
    document.getElementById('tabMaterials').addEventListener('click', function () { switchTab('materials'); });
    document.getElementById('tabWorkspace').addEventListener('click', function () { switchTab('workspace'); });
    document.getElementById('tabProduct').addEventListener('click', function () { switchTab('product'); });
    document.getElementById('btnEnsureZones').addEventListener('click', function () { post('ensureZones'); });
    document.getElementById('btnGlobalRefresh').addEventListener('click', function () { post('refresh'); });
    var btnDeclareMount = document.getElementById('btnDeclareMount');
    if (btnDeclareMount) {
      btnDeclareMount.addEventListener('click', function () {
        post('mountsDeclare', { role: state.activeTab || 'materials' });
      });
    }
    var newFieldType = document.getElementById('newFieldType');
    var newFieldOptions = document.getElementById('newFieldOptions');
    if (newFieldType && newFieldOptions) {
      newFieldType.addEventListener('change', function () {
        newFieldOptions.classList.toggle('hidden', newFieldType.value !== 'select');
      });
    }
    var btnCancelAddField = document.getElementById('btnCancelAddField');
    if (btnCancelAddField) {
      btnCancelAddField.addEventListener('click', function () {
        var pop = document.getElementById('addFieldPopover');
        if (pop) pop.classList.add('hidden');
      });
    }
    var btnConfirmAddField = document.getElementById('btnConfirmAddField');
    if (btnConfirmAddField) {
      btnConfirmAddField.addEventListener('click', function () {
        var labelIn = document.getElementById('newFieldLabel');
        var keyIn = document.getElementById('newFieldKey');
        var typeIn = document.getElementById('newFieldType');
        var optsIn = document.getElementById('newFieldOptions');
        var pop = document.getElementById('addFieldPopover');
        var label = labelIn ? String(labelIn.value || '').trim() : '';
        var rawKey = keyIn ? String(keyIn.value || '').trim() : '';
        var valueType = typeIn ? String(typeIn.value || 'text') : 'text';
        var options = (valueType === 'select' && optsIn)
          ? String(optsIn.value || '').split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean)
          : undefined;
        if (!label && !rawKey) return;
        var finalKey = rawKey || label;
        post('schemaUpsertField', {
          field: {
            key: finalKey,
            label: label || rawKey,
            valueType: valueType,
            options: options
          }
        });
        if (labelIn) labelIn.value = '';
        if (keyIn) keyIn.value = '';
        if (optsIn) optsIn.value = '';
        if (pop) pop.classList.add('hidden');
      });
    }

    document.getElementById('btnRefreshAll').addEventListener('click', function () { post('refresh'); });
    document.getElementById('searchInput').addEventListener('input', function (e) {
      state.filter.query = e.target.value;
      sendSearch();
    });
    document.getElementById('assetTypeFilter').addEventListener('change', function (e) {
      state.filter.assetTypes = e.target.value ? [e.target.value] : [];
      sendSearch();
    });
    document.getElementById('tagFilter').addEventListener('change', function (e) {
      state.filter.tagSlugs = e.target.value ? [e.target.value] : [];
      sendSearch();
    });
    document.getElementById('includeSubtagsCheck').addEventListener('change', function (e) {
      state.filter.includeSubtags = Boolean(e.target.checked);
      sendSearch();
    });
    document.getElementById('triageFilter').addEventListener('change', function (e) {
      state.filter.triageStatuses = e.target.value ? [e.target.value] : [];
      sendSearch();
    });
    document.getElementById('ratingFilter').addEventListener('change', function (e) {
      state.filter.minRating = Number(e.target.value) || 0;
      sendSearch();
    });
    document.getElementById('clearFiltersBtn').addEventListener('click', function () {
      state.activeNav = 'all';
      state.activeSmartId = null;
      state.activeMaterialZone = null;
      state.filter = {
        query: '',
        assetTypes: [],
        triageStatuses: [],
        tagSlugs: [],
        includeSubtags: true,
        collectionId: '',
        minRating: 0
      };
      post('materialsSelectZone', { relPath: '' });
      syncFilterControls();
      renderLeftNav();
      renderMaterialsZones();
      sendSearch();
    });

    var viewButtons = [
      ['viewGrid', 'grid'],
      ['viewMasonry', 'masonry'],
      ['viewList', 'list'],
      ['viewCitation', 'citation']
    ];
    viewButtons.forEach(function (pair) {
      document.getElementById(pair[0]).addEventListener('click', function () {
        state.viewMode = pair[1];
        viewButtons.forEach(function (p2) {
          document.getElementById(p2[0]).classList.toggle('active', p2[1] === state.viewMode);
        });
        renderItems();
      });
    });

    document.getElementById('btnImportDoi').addEventListener('click', function () { post('runCommand', { command: 'unimaterials.ingestByIdentifier' }); });
    document.getElementById('btnImportFile').addEventListener('click', function () { post('runCommand', { command: 'unimaterials.importFile' }); });
    document.getElementById('btnImportBibtex').addEventListener('click', function () { post('runCommand', { command: 'unimaterials.importBibtex' }); });
    document.getElementById('btnSyncZotero').addEventListener('click', function () { post('runCommand', { command: 'unimaterials.syncZotero' }); });
    document.getElementById('btnImportFolder').addEventListener('click', function () { post('runCommand', { command: 'unimaterials.importFolder' }); });
    document.getElementById('btnMigrateLegacy').addEventListener('click', function () { post('runCommand', { command: 'unimaterials.migrateLegacyDatasets' }); });

    function toggleForm(formId, open) {
      document.getElementById(formId).classList.toggle('hidden', !open);
    }
    document.getElementById('btnToggleNewCol').addEventListener('click', function () {
      var f = document.getElementById('newColForm');
      toggleForm('newColForm', f.classList.contains('hidden'));
    });
    var btnJumpUniPapers = document.getElementById('btnJumpUniPapers');
    if (btnJumpUniPapers) {
      btnJumpUniPapers.addEventListener('click', function () {
        state.activeTab = 'workspace';
        state.workspaceDir = 'UniPapers';
        renderHeader();
        renderWorkspaceTab();
        post('switchSpace', { space: 'workspace', dir: 'UniPapers' });
      });
    }
    document.getElementById('btnCancelCol').addEventListener('click', function () { toggleForm('newColForm', false); });
    document.getElementById('btnCreateCol').addEventListener('click', function () {
      var inp = document.getElementById('newColName');
      var name = inp.value.trim();
      if (!name) return;
      post('createCollection', { name: name });
      inp.value = '';
      toggleForm('newColForm', false);
    });

    document.getElementById('btnToggleNewSmart').addEventListener('click', function () {
      var f = document.getElementById('newSmartForm');
      toggleForm('newSmartForm', f.classList.contains('hidden'));
    });
    document.getElementById('btnCancelSmart').addEventListener('click', function () { toggleForm('newSmartForm', false); });
    document.getElementById('btnCreateSmart').addEventListener('click', function () {
      var inp = document.getElementById('newSmartName');
      var name = inp.value.trim();
      if (!name) return;
      post('createSmartCollection', { name: name, filterAst: state.filter });
      inp.value = '';
      toggleForm('newSmartForm', false);
    });

    document.getElementById('btnToggleNewTag').addEventListener('click', function () {
      var f = document.getElementById('newTagForm');
      toggleForm('newTagForm', f.classList.contains('hidden'));
    });
    document.getElementById('btnCancelTag').addEventListener('click', function () { toggleForm('newTagForm', false); });
    document.getElementById('btnCreateTag').addEventListener('click', function () {
      var inp = document.getElementById('newTagName');
      var parentSel = document.getElementById('newTagParent');
      var name = inp.value.trim();
      if (!name) return;
      post('createTag', { name: name, parentTagId: parentSel.value || undefined });
      inp.value = '';
      toggleForm('newTagForm', false);
    });

    // Workspace controls
    document.getElementById('wsUpBtn').addEventListener('click', function () {
      if (!state.workspaceDir) return;
      post('workspaceList', { dir: parentRelPath(state.workspaceDir) });
    });
    document.getElementById('btnWsRefresh').addEventListener('click', function () {
      post('workspaceList', { dir: state.workspaceDir });
    });
    document.getElementById('wsNewFolderBtn').addEventListener('click', function () {
      var f = document.getElementById('wsNewFolderForm');
      toggleForm('wsNewFolderForm', f.classList.contains('hidden'));
    });
    document.getElementById('btnWsCancelFolder').addEventListener('click', function () {
      toggleForm('wsNewFolderForm', false);
    });
    document.getElementById('btnWsCreateFolder').addEventListener('click', function () {
      var inp = document.getElementById('wsNewFolderInput');
      var name = inp.value.trim();
      if (!name) return;
      post('workspaceNewFolder', { dir: state.workspaceDir, name: name });
      inp.value = '';
      toggleForm('wsNewFolderForm', false);
    });
    document.getElementById('wsSearchInput').addEventListener('input', function (e) {
      state.workspaceQuery = e.target.value;
      renderWorkspaceEntries();
    });
    document.getElementById('wsExtFilter').addEventListener('change', function (e) {
      state.workspaceExtFilter = e.target.value || 'all';
      renderWorkspaceEntries();
    });

    // Product controls
    document.getElementById('prodUpBtn').addEventListener('click', function () {
      if (!state.productDir) return;
      post('productList', { relDir: parentRelPath(state.productDir) });
    });
    document.getElementById('btnProdRefresh').addEventListener('click', function () {
      post('productList', { relDir: state.productDir });
    });
    document.getElementById('prodSearchInput').addEventListener('input', function (e) {
      state.productQuery = e.target.value;
      renderProductEntries();
    });
    document.getElementById('prodTypeFilter').addEventListener('change', function (e) {
      state.productTypeFilter = e.target.value || 'all';
      renderProductEntries();
    });

    // Logical Views (Bases V2) controls
    var btnOpenBottom = document.getElementById('btnOpenBottomInspector');
    if (btnOpenBottom) {
      btnOpenBottom.addEventListener('click', function () {
        post('focusBottomInspector');
      });
    }

    [
      ['baseScopeMaterials', 'materials'],
      ['baseScopeWorkspace', 'workspace'],
      ['baseScopeProduct', 'product']
    ].forEach(function (pair) {
      document.getElementById(pair[0]).addEventListener('click', function () {
        var draft = getActiveBaseView();
        var spaces = (draft.source && Array.isArray(draft.source.spaces)) ? draft.source.spaces.slice() : [];
        var idx = spaces.indexOf(pair[1]);
        if (idx === -1) spaces.push(pair[1]);
        else if (spaces.length > 1) spaces.splice(idx, 1);
        draft.source.spaces = spaces;
        triggerBaseQuery();
      });
    });

    document.getElementById('baseQueryInput').addEventListener('input', function (e) {
      var draft = getActiveBaseView();
      if (!draft.filter) draft.filter = {};
      draft.filter.query = e.target.value;
      triggerBaseQuery();
    });

    [
      ['baseLayoutTable', 'table'],
      ['baseLayoutCards', 'cards'],
      ['baseLayoutList', 'list'],
      ['baseLayoutBoard', 'board']
    ].forEach(function (pair) {
      document.getElementById(pair[0]).addEventListener('click', function () {
        var draft = getActiveBaseView();
        draft.layout = pair[1];
        syncDraftActiveForm(draft);
        renderBasesToolbar();
        renderBasesCanvas();
      });
    });

    document.getElementById('baseGroupBySelect').addEventListener('change', function (e) {
      var draft = getActiveBaseView();
      draft.groupBy = e.target.value || 'none';
      syncDraftActiveForm(draft);
      renderBasesCanvas();
    });

    document.getElementById('baseSortBySelect').addEventListener('change', function (e) {
      var draft = getActiveBaseView();
      draft.sortBy = e.target.value || 'mtimeDesc';
      syncDraftActiveForm(draft);
      triggerBaseQuery();
    });

    var combSel = document.getElementById('baseFilterCombinator');
    if (combSel) {
      combSel.addEventListener('change', function (e) {
        var draft = getActiveBaseView();
        if (!draft.filterGroup) draft.filterGroup = { combinator: 'and', rules: [] };
        draft.filterGroup.combinator = e.target.value === 'or' ? 'or' : 'and';
        triggerBaseQuery();
      });
    }

    var fieldSel = document.getElementById('baseFilterField');
    var customPropInp = document.getElementById('baseFilterCustomProp');
    var opSel = document.getElementById('baseFilterOp');
    var valInp = document.getElementById('baseFilterValue');

    if (fieldSel && customPropInp) {
      fieldSel.addEventListener('change', function () {
        customPropInp.classList.toggle('hidden', fieldSel.value !== 'prop.__custom__');
      });
    }
    if (opSel && valInp) {
      opSel.addEventListener('change', function () {
        var noVal = opSel.value === 'exists' || opSel.value === 'notExists';
        valInp.classList.toggle('hidden', noVal);
        valInp.placeholder = (opSel.value === 'matches' || opSel.value === 'notMatches')
          ? '输入正则，如 ^2026|\\\\.um$'
          : '输入匹配值';
      });
    }

    function addBaseFilterRule() {
      if (!fieldSel || !opSel) return;
      var field = fieldSel.value || 'file.name';
      if (field === 'prop.__custom__') {
        var customKey = customPropInp ? customPropInp.value.trim() : '';
        if (!customKey) return;
        field = customKey.indexOf('prop.') === 0 ? customKey : ('prop.' + customKey);
      }
      var op = opSel.value || 'contains';
      var val = valInp ? valInp.value.trim() : '';
      if (op !== 'exists' && op !== 'notExists' && !val) return;
      var draft = getActiveBaseView();
      if (!draft.filterGroup) draft.filterGroup = { combinator: 'and', rules: [] };
      if (!Array.isArray(draft.filterGroup.rules)) draft.filterGroup.rules = [];
      draft.filterGroup.rules.push({
        field: field,
        op: op,
        value: (op === 'exists' || op === 'notExists') ? undefined : val
      });
      if (valInp) valInp.value = '';
      if (customPropInp) customPropInp.value = '';
      triggerBaseQuery();
    }

    var btnAddRule = document.getElementById('btnAddBaseFilterRule');
    if (btnAddRule) {
      btnAddRule.addEventListener('click', addBaseFilterRule);
    }

    document.getElementById('btnSaveBaseView').addEventListener('click', function () {
      var draft = getActiveBaseView();
      syncDraftActiveForm(draft);
      post('basesUpsertView', { view: draft });
    });
  }

  window.addEventListener('message', function (event) {
    var msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'state') {
      if (msg.activeDomain === 'physical' || msg.activeDomain === 'views' || msg.activeDomain === 'systemTables') {
        state.activeDomain = msg.activeDomain;
      }
      if (typeof msg.activeSystemTableId === 'string' && msg.activeSystemTableId) {
        state.activeSystemTableId = msg.activeSystemTableId;
      }
      if (Array.isArray(msg.systemTables)) {
        state.systemTables = msg.systemTables;
      }
      if (msg.systemTableSnapshot && typeof msg.systemTableSnapshot === 'object') {
        state.systemTableSnapshot = msg.systemTableSnapshot;
      }
      var nextTab = msg.activeSpace || msg.activeTab;
      if (nextTab === 'materials' || nextTab === 'workspace' || nextTab === 'product') {
        state.activeTab = nextTab;
      }
      if (Array.isArray(msg.baseViews) && msg.baseViews.length > 0) {
        state.baseViews = msg.baseViews;
      }
      if (typeof msg.activeBaseViewId === 'string' && msg.activeBaseViewId) {
        if (state.activeBaseViewId !== msg.activeBaseViewId || !state.activeBaseDraft) {
          state.activeBaseViewId = msg.activeBaseViewId;
          var matchedView = state.baseViews.find(function (v) { return v.id === msg.activeBaseViewId; });
          if (matchedView) state.activeBaseDraft = cloneBaseView(matchedView);
        }
      }
      if (Array.isArray(msg.baseItems)) {
        state.baseItems = msg.baseItems;
        state.baseTotal = typeof msg.baseTotal === 'number' ? msg.baseTotal : msg.baseItems.length;
      }
      if (Array.isArray(msg.metaKeys)) {
        state.metaKeys = msg.metaKeys;
        syncMetaKeysDatalist();
      }
      if (msg.storageSchema && typeof msg.storageSchema === 'object') {
        state.storageSchema = msg.storageSchema;
      }
      state.info = msg.info || null;
      state.serverUrl = (msg.summary && msg.summary.serverUrl) || '';
      var mRoot = (msg.roots && msg.roots.materialsRoot) || (msg.summary && msg.summary.materialsRoot) || (state.info && state.info.materialsRoot) || '';
      var wRoot = (msg.roots && msg.roots.workspaceRoot) || (msg.summary && msg.summary.vaultRoot) || (state.info && state.info.workspaceRoot) || '';
      var pRoot = (msg.roots && msg.roots.productRoot) || (msg.summary && msg.summary.productRoot) || (state.info && state.info.productRoot) || '';
      state.roots = { materialsRoot: mRoot, workspaceRoot: wRoot, productRoot: pRoot };
      state.counts = {
        materials: (msg.counts && msg.counts.materials !== undefined) ? msg.counts.materials : ((state.info && state.info.counts && state.info.counts.items) || 0),
        workspace: (msg.counts && msg.counts.workspace !== undefined) ? msg.counts.workspace : ((msg.summary && msg.summary.vaultMapCount) || (Array.isArray(msg.workspaceEntries) ? msg.workspaceEntries.length : 0)),
        product: (msg.counts && msg.counts.product !== undefined) ? msg.counts.product : ((msg.summary && msg.summary.productInfo && msg.summary.productInfo.artifactCount) || (Array.isArray(msg.productEntries) ? msg.productEntries.length : 0))
      };
      state.items = Array.isArray(msg.items) ? msg.items : [];
      state.collections = Array.isArray(msg.collections) ? msg.collections : [];
      state.smartCollections = Array.isArray(msg.smartCollections) ? msg.smartCollections : [];
      state.tagTree = Array.isArray(msg.tagTree) ? msg.tagTree : [];
      if (msg.presetApplied && msg.filter) {
        state.filter = Object.assign({
          query: '',
          assetTypes: [],
          triageStatuses: [],
          tagSlugs: [],
          includeSubtags: true,
          collectionId: '',
          minRating: 0
        }, msg.filter);
        state.activeNav = msg.activeNav || 'all';
        state.activeSmartId = msg.activeSmartId || null;
        syncFilterControls();
      }
      if (msg.selectedDetail !== undefined) {
        state.selectedDetail = msg.selectedDetail;
        if (msg.selectedDetail) state.selectedItemId = msg.selectedDetail.id;
      } else if (state.selectedItemId && !state.items.some(function (i) { return i.id === state.selectedItemId; })) {
        state.selectedItemId = null;
        state.selectedDetail = null;
      }
      if (msg.storageZones && typeof msg.storageZones === 'object') {
        state.storageZones = msg.storageZones;
      }
      if (Array.isArray(msg.storageMounts)) {
        state.storageMounts = msg.storageMounts;
      }
      if (msg.activeMaterialZone !== undefined) {
        state.activeMaterialZone = msg.activeMaterialZone || null;
      }
      if (typeof msg.workspaceDir === 'string') state.workspaceDir = msg.workspaceDir;
      if (Array.isArray(msg.workspaceEntries)) state.workspaceEntries = msg.workspaceEntries;
      if (msg.selectedWorkspacePath !== undefined) state.selectedWorkspacePath = msg.selectedWorkspacePath;
      if (typeof msg.productDir === 'string') state.productDir = msg.productDir;
      if (Array.isArray(msg.productEntries)) state.productEntries = msg.productEntries;
      if (msg.selectedProductPath !== undefined) state.selectedProductPath = msg.selectedProductPath;

      setBanner(msg.error || '', Boolean(msg.error));
      renderHeader();
      syncTagDropdowns();
      renderLeftNav();
      renderMaterialsZones();
      renderItems();
      renderInspector();
      renderWorkspaceTab();
      renderProductTab();
      renderBasesDomain();
      renderSystemTablesDomain();
    } else if (msg.type === 'systemTableState') {
      if (Array.isArray(msg.tables)) state.systemTables = msg.tables;
      if (typeof msg.activeTableId === 'string' && msg.activeTableId) {
        state.activeSystemTableId = msg.activeTableId;
      }
      if (msg.snapshot && typeof msg.snapshot === 'object') {
        state.systemTableSnapshot = msg.snapshot;
      }
      renderSystemTablesDomain();
    } else if (msg.type === 'systemTableRowPatched') {
      if (state.systemTableSnapshot && state.systemTableSnapshot.tableId === msg.tableId && Array.isArray(state.systemTableSnapshot.rows)) {
        state.systemTableSnapshot.rows.forEach(function (r) {
          if (r && r.rowKey === msg.rowKey) {
            if (!r.cells) r.cells = {};
            r.cells[msg.field] = msg.value;
          }
        });
      }
    } else if (msg.type === 'basesState') {
      if (Array.isArray(msg.views) && msg.views.length > 0) state.baseViews = msg.views;
      if (typeof msg.activeViewId === 'string' && msg.activeViewId) {
        state.activeBaseViewId = msg.activeViewId;
        var mv = state.baseViews.find(function (v) { return v.id === msg.activeViewId; });
        if (mv) state.activeBaseDraft = cloneBaseView(mv);
      }
      if (Array.isArray(msg.items)) {
        state.baseItems = msg.items;
        state.baseTotal = typeof msg.total === 'number' ? msg.total : msg.items.length;
      }
      renderBasesDomain();
    } else if (msg.type === 'basesQueryResult') {
      if (msg.view && typeof msg.view === 'object') {
        state.activeBaseDraft = cloneBaseView(msg.view);
        if (msg.view.id) state.activeBaseViewId = msg.view.id;
      }
      if (Array.isArray(msg.items)) {
        state.baseItems = msg.items;
        state.baseTotal = typeof msg.total === 'number' ? msg.total : msg.items.length;
      }
      renderBasesDomain();
    } else if (msg.type === 'entryMeta') {
      if (msg.physicalId) {
        if (msg.meta) state.entryMetaCache[msg.physicalId] = msg.meta;
        if (state.activeDomain === 'physical') {
          if (state.activeTab === 'workspace' && state.selectedWorkspacePath && ('workspace://' + state.selectedWorkspacePath) === msg.physicalId) {
            renderWorkspaceInspector();
          } else if (state.activeTab === 'product' && state.selectedProductPath && ('product://' + state.selectedProductPath) === msg.physicalId) {
            renderProductInspector();
          }
        }
      }
    } else if (msg.type === 'metaKeys') {
      if (Array.isArray(msg.keys)) {
        state.metaKeys = msg.keys;
        syncMetaKeysDatalist();
      }
    } else if (msg.type === 'storageSchema') {
      if (msg.schema && typeof msg.schema === 'object') {
        state.storageSchema = msg.schema;
        if (typeof msg.addedFieldKey === 'string' && msg.addedFieldKey) {
          state.baseTableCols[msg.addedFieldKey] = true;
        }
        renderBasesCanvas();
      }
    } else if (msg.type === 'entryPatched') {
      if (msg.physicalId && msg.meta && Array.isArray(state.baseItems)) {
        state.entryMetaCache[msg.physicalId] = msg.meta;
        state.baseItems.forEach(function (it) {
          if (it && it.physicalId === msg.physicalId) {
            if (msg.meta.note !== undefined) it.note = msg.meta.note;
            if (msg.meta.tags !== undefined) it.tags = msg.meta.tags;
            if (msg.meta.status !== undefined) { it.status = msg.meta.status; it.triageStatus = msg.meta.status; }
            if (msg.meta.rating !== undefined) it.rating = msg.meta.rating;
            if (msg.meta.properties && typeof msg.meta.properties === 'object') {
              it.properties = Object.assign({}, it.properties || {}, msg.meta.properties);
            }
          }
        });
      }
    } else if (msg.type === 'items') {
      state.items = Array.isArray(msg.items) ? msg.items : [];
      setBanner(msg.error || '', Boolean(msg.error));
      renderItems();
    } else if (msg.type === 'itemDetail') {
      state.selectedDetail = msg.detail || null;
      if (state.selectedDetail) state.selectedItemId = state.selectedDetail.id;
      renderInspector();
    } else if (msg.type === 'workspaceState') {
      state.workspaceDir = msg.dir || '';
      state.workspaceEntries = Array.isArray(msg.entries) ? msg.entries : [];
      if (msg.selectedPath !== undefined) state.selectedWorkspacePath = msg.selectedPath;
      renderWorkspaceTab();
    } else if (msg.type === 'workspaceDetail') {
      state.workspaceDetail = msg.detail || null;
      renderWorkspaceInspector();
    } else if (msg.type === 'productState') {
      state.productDir = msg.relDir || '';
      state.productEntries = Array.isArray(msg.entries) ? msg.entries : [];
      if (msg.selectedPath !== undefined) state.selectedProductPath = msg.selectedPath;
      renderProductTab();
    } else if (msg.type === 'productPreview') {
      if (msg.relPath) state.selectedProductPath = msg.relPath;
      state.productDetail = msg.relPath ? {
        relPath: msg.relPath,
        absPath: msg.absPath || '',
        isBinary: Boolean(msg.isBinary),
        content: msg.readResult ? (msg.readResult.content || '') : '',
        size: msg.readResult ? msg.readResult.size : undefined,
        mtimeMs: msg.readResult ? msg.readResult.mtimeMs : undefined,
        previewError: msg.error || ''
      } : null;
      renderProductInspector();
    } else if (msg.type === 'productDetail') {
      state.productDetail = msg.detail || null;
      renderProductInspector();
    } else if (msg.type === 'notice') {
      setBanner(msg.text || '', Boolean(msg.isError));
    }
  });

  function init() {
    bindStaticControls();
    renderHeader();
    window.__umWorkbench = {
      getState: function () { return state; },
      switchTab: function (tab) { switchTab(tab); },
      switchDomain: function (domain) { switchDomain(domain); },
      selectBaseView: function (id) { selectBaseView(id); }
    };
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
