import { buildWebviewCsp, escapeHtml } from './managerHelpers'
import { ICON_PATHS, svgIcon } from './icons'

/**
 * Build the UniManager 4-Tab Workbench Webview HTML (`kanban`, `list`, `cycles`, `roadmap`).
 * - Strict CSP with per-render cryptographic nonce
 * - Zero inline on* attributes
 * - DOM-only dynamic rendering and inline SVG charts
 * - Zero colored Unicode emojis
 */
export function buildWorkbenchHtml(
    nonce: string,
    cspSource = "'self'",
    initialTitle = 'UniManager Workbench',
): string {
    const safeNonce = escapeHtml(nonce)
    const safeTitle = escapeHtml(initialTitle)
    const csp = buildWebviewCsp(cspSource, nonce)

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<title>${safeTitle}</title>
<style>
  :root {
    --bg: var(--vscode-editor-background);
    --fg: var(--vscode-editor-foreground);
    --muted: var(--vscode-descriptionForeground);
    --border: var(--vscode-panel-border);
    --sidebar-bg: var(--vscode-sideBar-background);
    --input-bg: var(--vscode-input-background);
    --input-fg: var(--vscode-input-foreground);
    --input-border: var(--vscode-input-border, transparent);
    --btn-bg: var(--vscode-button-background);
    --btn-fg: var(--vscode-button-foreground);
    --btn-hover: var(--vscode-button-hoverBackground);
    --btn-sec-bg: var(--vscode-button-secondaryBackground);
    --btn-sec-fg: var(--vscode-button-secondaryForeground);
    --btn-sec-hover: var(--vscode-button-secondaryHoverBackground);
    --sel-bg: var(--vscode-list-activeSelectionBackground);
    --sel-fg: var(--vscode-list-activeSelectionForeground);
    --hover-bg: var(--vscode-list-hoverBackground);
    --ok-fg: var(--vscode-testing-iconPassed, var(--vscode-charts-green));
    --warn-fg: var(--vscode-editorWarning-foreground);
    --err-fg: var(--vscode-errorForeground);
    --accent: var(--vscode-focusBorder);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
    overflow: hidden;
  }
  .um-app {
    display: flex;
    flex-direction: column;
    height: 100vh;
    width: 100vw;
    position: relative;
  }
  .um-topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
    flex-wrap: wrap;
  }
  .um-brand-group {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .um-brand {
    font-weight: 600;
    font-size: 14px;
  }
  .um-tabs {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .um-tab-btn {
    padding: 4px 8px;
    border-radius: 0;
    border: none;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    font-weight: 400;
  }
  .um-tab-btn:hover { background: transparent; color: var(--fg); }
  .um-tab-btn.active {
    color: var(--fg);
    border-bottom-color: var(--accent);
  }
  .um-top-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .um-project-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 16px;
    border-bottom: 1px solid var(--border);
    background: var(--sidebar-bg);
    flex-shrink: 0;
    flex-wrap: wrap;
    min-height: 30px;
  }
  .um-project-bar.hidden { display: none; }
  .um-profile-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .um-bar-sep {
    width: 1px;
    height: 14px;
    background: var(--border);
    flex-shrink: 0;
  }
  .um-folder-chips {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    flex: 1 1 auto;
    min-width: 0;
  }
  .um-folder-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 6px;
    border-radius: 2px;
    border: 1px solid var(--border);
    background: var(--bg);
    font-size: 12px;
    max-width: 220px;
  }
  .um-folder-chip:hover { border-color: var(--accent); }
  .um-chip-open {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: transparent;
    color: var(--fg);
    padding: 1px 0;
    font-size: 12px;
    min-width: 0;
    overflow: hidden;
  }
  .um-chip-open:hover { background: transparent; }
  .um-chip-open svg {
    width: 13px;
    height: 13px;
    fill: currentColor;
    color: var(--muted);
    flex-shrink: 0;
  }
  .um-chip-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .um-closure-bar {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 5px 16px;
    border-bottom: 1px solid var(--border);
    background: var(--sidebar-bg);
    flex-shrink: 0;
  }
  .um-closure-bar.hidden { display: none; }
  .um-closure-head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    min-height: 24px;
  }
  .um-closure-title {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .um-closure-chips {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    flex: 1 1 auto;
    min-width: 0;
  }
  .um-closure-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 7px;
    border-radius: 2px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
    font-size: 11px;
    cursor: pointer;
  }
  .um-closure-chip:hover { border-color: var(--accent); }
  .um-closure-chip.active {
    border-color: var(--accent);
    background: var(--vscode-list-activeSelectionBackground, var(--bg));
    color: var(--vscode-list-activeSelectionForeground, var(--fg));
  }
  .um-closure-details {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: 2px;
    background: var(--bg);
    font-size: 12px;
  }
  .um-closure-details.hidden { display: none; }
  .um-closure-detail-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-bottom: 4px;
    border-bottom: 1px solid var(--border);
  }
  .um-closure-detail-list {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .um-closure-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 6px;
    border-radius: 2px;
    border: 1px solid var(--border);
    background: var(--sidebar-bg);
    color: var(--fg);
    font-size: 11px;
    cursor: pointer;
    max-width: 280px;
  }
  .um-closure-item:hover { border-color: var(--accent); }
  .um-closure-item-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .um-closure-tag {
    display: inline-block;
    padding: 0 4px;
    border-radius: 2px;
    font-size: 10px;
    line-height: 15px;
    border: 1px solid var(--border);
    color: var(--muted);
    background: var(--bg);
    flex-shrink: 0;
  }
  .um-closure-tag.writable {
    border-color: var(--accent);
    color: var(--fg);
  }
  .um-chip-unlink {
    background: transparent;
    color: var(--muted);
    padding: 0 2px;
    line-height: 0;
    opacity: 0;
    transition: opacity .1s;
    flex-shrink: 0;
  }
  .um-chip-unlink:hover {
    background: transparent;
    color: var(--err-fg);
  }
  .um-chip-unlink svg {
    width: 12px;
    height: 12px;
    fill: currentColor;
  }
  .um-folder-chip:hover .um-chip-unlink,
  .um-folder-chip:focus-within .um-chip-unlink { opacity: 1; }
  .um-banner {
    padding: 4px 16px;
    font-size: 12px;
    background: var(--sidebar-bg);
    border-bottom: 1px solid var(--border);
    display: none;
    flex-shrink: 0;
  }
  .um-banner.show { display: block; }
  .um-banner.error { color: var(--err-fg); }
  .um-banner.info { color: var(--fg); }

  button, input, select, textarea {
    font-family: inherit;
    font-size: 13px;
  }
  button {
    cursor: pointer;
    border: 1px solid transparent;
    background: var(--btn-sec-bg);
    color: var(--btn-sec-fg);
    padding: 4px 12px;
    border-radius: 2px;
  }
  button:hover { background: var(--btn-sec-hover); }
  button:disabled { opacity: 0.4; cursor: default; }
  button.primary {
    background: var(--btn-bg);
    color: var(--btn-fg);
  }
  button.primary:hover { background: var(--btn-hover); }
  button.compact { padding: 2px 8px; font-size: 12px; }
  button.danger { color: var(--err-fg); }
  button.icon {
    background: transparent;
    color: var(--vscode-icon-foreground, var(--fg));
    padding: 2px 4px;
    line-height: 0;
  }
  button.icon:hover { background: var(--vscode-toolbar-hoverBackground); }
  button.icon svg { width: 16px; height: 16px; fill: currentColor; }
  button:focus-visible, input:focus, select:focus, textarea:focus, .um-card:focus {
    outline: 1px solid var(--accent);
    outline-offset: -1px;
  }
  input, select, textarea {
    background: var(--input-bg);
    color: var(--input-fg);
    border: 1px solid var(--input-border);
    border-radius: 2px;
    padding: 4px 8px;
  }
  .um-mono {
    font-family: var(--vscode-editor-font-family);
    font-size: 12px;
  }
  .um-muted { color: var(--muted); font-size: 12px; }
  .um-pill {
    display: inline-block;
    padding: 0 8px;
    border-radius: 10px;
    font-size: 11px;
    line-height: 18px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    white-space: nowrap;
  }
  .um-pill.plain { background: transparent; color: var(--muted); padding: 0; }
  .um-status {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    color: var(--muted);
  }
  .um-status::before {
    content: '';
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--muted);
  }
  .um-status.ok::before { background: var(--ok-fg); }
  .um-status.warn::before { background: var(--warn-fg); }
  .um-status.err::before { background: var(--err-fg); }
  .um-status.hidden { display: none; }
  .um-row-actions { display: flex; gap: 4px; opacity: 0; transition: opacity .1s; }
  .um-subcard:hover .um-row-actions, .um-subcard:focus-within .um-row-actions,
  .um-link-row:hover .um-row-actions, .um-link-row:focus-within .um-row-actions { opacity: 1; }
  .um-empty { color: var(--muted); font-size: 12px; padding: 8px 0; }
  .um-meta-line { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  details.um-details > summary { cursor: pointer; list-style: none; }
  details.um-details > summary::-webkit-details-marker { display: none; }
  details.um-details > summary .um-box-title::before { content: '\\25B8'; margin-right: 4px; }
  details.um-details[open] > summary .um-box-title::before { content: '\\25BE'; }
  .um-pill.ok, .um-pill.warn, .um-pill.err, .um-pill.accent { background: transparent; color: var(--muted); padding: 0; }
  .um-pill.err { color: var(--err-fg); }
  .um-pill.warn { color: var(--warn-fg); }

  .um-main {
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .um-tab-pane {
    display: none;
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
  }
  .um-tab-pane.active {
    display: flex;
    flex-direction: column;
  }
  .um-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .um-toolbar.hidden { display: none; }
  .um-toolbar .um-spacer { flex: 1 1 auto; }
  .um-inline-form {
    display: none;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 16px;
    background: var(--sidebar-bg);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .um-inline-form.open { display: flex; }
  .um-scroll-pane {
    overflow: auto;
    padding: 16px;
    flex: 1 1 auto;
    min-height: 0;
  }

  /* Kanban Module Quick-Filter Strip & Issue Type Tags */
  .um-module-strip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 6px 16px;
    background: var(--sidebar-bg);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .um-module-pills {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    flex: 1 1 auto;
    min-width: 0;
  }
  .um-mod-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 10px;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
    font-size: 12px;
    line-height: 18px;
    cursor: pointer;
    white-space: nowrap;
  }
  .um-mod-pill:hover {
    border-color: var(--accent);
    background: var(--hover-bg);
  }
  .um-mod-pill.active {
    background: var(--btn-bg);
    color: var(--btn-fg);
    border-color: var(--btn-bg);
  }
  .um-mod-pill .um-mod-count {
    font-size: 11px;
    opacity: 0.78;
  }
  .um-mod-quick-form {
    display: none;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .um-mod-quick-form.open {
    display: inline-flex;
  }
  .um-type-tag {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 10px;
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: .04em;
    padding: 0 5px;
    border-radius: 2px;
    border: 1px solid var(--border);
    color: var(--muted);
    line-height: 16px;
    white-space: nowrap;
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
    gap: 5px;
  }
  .um-type-tag.epic {
    font-weight: 700;
    border-color: var(--fg);
    color: var(--fg);
  }
  .um-type-tag.story {
    color: var(--fg);
  }
  .um-type-tag.bug {
    color: var(--err-fg);
    border-color: var(--err-fg);
  }

  /* Kanban Board */
  .um-kanban-wrap {
    flex: 1 1 auto;
    min-height: 0;
    overflow-x: auto;
    overflow-y: hidden;
    padding: 12px 16px;
    display: flex;
    gap: 12px;
    align-items: stretch;
  }
  .um-kanban-col {
    width: 270px;
    min-width: 250px;
    flex-shrink: 0;
    background: var(--sidebar-bg);
    border: 1px solid transparent;
    border-radius: 4px;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .um-kanban-col.drag-over {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .um-col-head {
    padding: 8px 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-shrink: 0;
  }
  .um-col-title {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: .04em;
    color: var(--muted);
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .um-col-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 0 8px 8px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .um-card {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 8px 12px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 4px;
    position: relative;
  }
  .um-card:hover { border-color: var(--accent); }
  .um-card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
  }
  .um-card-title {
    font-size: 13px;
    line-height: 1.35;
    word-break: break-word;
  }
  .um-card-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .um-card-actions {
    position: absolute;
    top: 4px;
    right: 4px;
    display: flex;
    align-items: center;
    gap: 4px;
    opacity: 0;
    transition: opacity .1s;
  }
  .um-card:hover .um-card-actions, .um-card:focus-within .um-card-actions { opacity: 1; }
  .um-col-quick-add {
    padding: 4px 8px 8px;
    display: flex;
    gap: 4px;
    flex-shrink: 0;
  }
  .um-col-quick-add input { flex: 1 1 auto; min-width: 0; }

  /* Tables & Cards */
  table.um-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  table.um-table th, table.um-table td {
    text-align: left;
    padding: 4px 8px;
    border-bottom: 1px solid var(--border);
    vertical-align: middle;
  }
  table.um-table th {
    position: sticky;
    top: 0;
    background: var(--bg);
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: .04em;
  }
  table.um-table tr.um-row { cursor: pointer; }
  table.um-table tr.um-row:hover { background: var(--hover-bg); }

  .um-grid-2 {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
    gap: 24px;
    margin-bottom: 24px;
  }
  .um-box {
    margin-bottom: 24px;
  }
  .um-grid-2 > .um-box { margin-bottom: 0; }
  .um-box-title {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: .04em;
    color: var(--muted);
    margin: 0 0 8px 0;
    min-height: 24px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .um-box-title .um-mono, .um-box-title .um-count { font-family: inherit; font-size: 12px; font-weight: 400; text-transform: none; letter-spacing: 0; }
  .um-kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(100px, 1fr));
    gap: 8px;
    margin-bottom: 12px;
  }
  .um-kpi-card { padding: 0; }
  .um-kpi-label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
  .um-kpi-value { font-size: 15px; font-weight: 600; margin-top: 4px; }

  .um-progress-track {
    width: 100%;
    height: 4px;
    border-radius: 2px;
    background: color-mix(in srgb, var(--fg) 12%, transparent);
    overflow: hidden;
  }
  .um-progress-fill {
    height: 100%;
    background: var(--btn-bg);
    width: 0%;
  }

  /* Slide-over Issue Detail Drawer */
  .um-drawer {
    position: fixed;
    top: 42px;
    right: 0;
    bottom: 0;
    width: 460px;
    max-width: 92vw;
    background: var(--sidebar-bg);
    border-left: 1px solid var(--border);
    box-shadow: -4px 0 16px var(--vscode-widget-shadow);
    display: none;
    flex-direction: column;
    z-index: 40;
  }
  .um-drawer.open { display: flex; }
  .um-drawer-head {
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .um-drawer-id { font-size: 14px; font-weight: 600; }
  .um-drawer-body {
    flex: 1 1 auto;
    overflow-y: auto;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .um-field-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px 12px;
  }
  .um-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .um-field label {
    font-size: 11px;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: .04em;
  }
  .um-list-col {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .um-subcard {
    border-bottom: 1px solid var(--border);
    padding: 8px 0;
  }
  .um-drawer-body > .um-subcard { border-bottom: none; padding: 0; }
  .um-row-flex { display: flex; gap: 4px; align-items: center; }
</style>
</head>
<body>
<div class="um-app">
  <header class="um-topbar">
    <div class="um-brand-group">
      <span class="um-brand">UniManager</span>
      <select id="wbProjectSelect" aria-label="Select Project" style="min-width:160px;">
        <option value="">No projects</option>
      </select>
      <button id="btnWbNewProject" class="icon" type="button" title="New project" aria-label="New project">${svgIcon('folder-add')}</button>
    </div>
    <nav class="um-tabs" aria-label="UniManager Workbench Tabs">
      <button id="tabBtnKanban" class="um-tab-btn um-btn-ico active" type="button" data-tab="kanban">${svgIcon('board')}<span>Kanban</span></button>
      <button id="tabBtnList" class="um-tab-btn um-btn-ico" type="button" data-tab="list">${svgIcon('list')}<span>List</span></button>
      <button id="tabBtnCycles" class="um-tab-btn um-btn-ico" type="button" data-tab="cycles">${svgIcon('cycle')}<span>Cycles</span></button>
      <button id="tabBtnRoadmap" class="um-tab-btn um-btn-ico" type="button" data-tab="roadmap">${svgIcon('roadmap')}<span>Roadmap</span></button>
    </nav>
    <div class="um-top-actions">
      <span id="wbPlaneBadge" class="um-status hidden" title="Local mode">Plane</span>
      <span id="wbConnStatus" class="um-status">Connecting</span>
      <button id="btnWbRefresh" class="icon" type="button" title="Refresh" aria-label="Refresh">${svgIcon('refresh')}</button>
    </div>
  </header>

  <div id="wbNewProjForm" class="um-inline-form">
    <input id="wbNewProjKey" type="text" placeholder="Key, e.g. UNI" style="width:112px;" />
    <input id="wbNewProjName" type="text" placeholder="Name" style="width:176px;" />
    <input id="wbNewProjDesc" type="text" placeholder="Description (optional)" style="width:224px;" />
    <button id="btnWbConfirmProject" class="compact" type="button">Create</button>
    <button id="btnWbCancelProject" class="compact" type="button">Cancel</button>
  </div>

  <div id="wbProfileBar" class="um-project-bar hidden">
    <div class="um-profile-actions">
      <button id="btnWbOpenProfile" class="compact um-btn-ico" type="button" title="打开项目档案 (.umpp)">${svgIcon('file-code', 'um-ico-sm')}<span>打开 .umpp</span></button>
      <button id="btnWbSyncProfile" class="icon" type="button" title="同步 .umpp 档案" aria-label="同步 .umpp 档案">${svgIcon('sync')}</button>
    </div>
    <span class="um-bar-sep" aria-hidden="true"></span>
    <div id="wbFolderChips" class="um-folder-chips"></div>
    <button id="btnWbLinkFolder" class="compact um-btn-ico" type="button" title="引用 UniStorage Workspace 文件夹">${svgIcon('folder-link', 'um-ico-sm')}<span>引用 Workspace 文件夹</span></button>
  </div>

  <div id="wbClosureBar" class="um-closure-bar hidden">
    <div class="um-closure-head">
      <span class="um-closure-title">${svgIcon('package', 'um-ico-sm')}<span>项目关联制品 (.union/*.usv)</span></span>
      <div id="wbClosureChips" class="um-closure-chips"></div>
      <button id="btnWbInitClosure" class="compact um-btn-ico hidden" type="button" title="在项目关联目录中初始化 .union/unimap.usv 闭包">${svgIcon('add', 'um-ico-sm')}<span>初始化 .union 闭包</span></button>
    </div>
    <div id="wbClosureDetails" class="um-closure-details hidden"></div>
  </div>

  <div id="wbBanner" class="um-banner"></div>

  <main class="um-main">
    <!-- TAB 1: KANBAN -->
    <section id="paneKanban" class="um-tab-pane active" data-tab-pane="kanban">
      <div class="um-toolbar">
        <select id="kanbanCycleFilter" aria-label="Filter Kanban by cycle">
          <option value="">All Cycles</option>
        </select>
        <select id="kanbanTypeFilter" aria-label="Filter Kanban by issue type">
          <option value="">All Types</option>
          <option value="epic">Epic</option>
          <option value="story">Story</option>
          <option value="task">Task</option>
          <option value="bug">Bug</option>
        </select>
        <input id="kanbanSearchInput" type="text" placeholder="Filter" style="min-width:192px;" />
        <span id="kanbanStatsText" class="um-muted">0 issues</span>
        <span class="um-spacer"></span>
        <button id="btnKanbanNewIssue" class="primary um-btn-ico" type="button">${svgIcon('add')}<span>New Issue</span></button>
      </div>
      <div id="kanbanNewIssueForm" class="um-inline-form">
        <input id="kanbanNewTitle" type="text" placeholder="Issue title" style="min-width:240px;" />
        <select id="kanbanNewType" aria-label="Issue type">
          <option value="task" selected>Task</option>
          <option value="epic">Epic</option>
          <option value="story">Story</option>
          <option value="bug">Bug</option>
        </select>
        <select id="kanbanNewState" aria-label="Initial state"></select>
        <select id="kanbanNewPriority" aria-label="Priority">
          <option value="medium">Medium</option>
          <option value="urgent">Urgent</option>
          <option value="high">High</option>
          <option value="low">Low</option>
          <option value="none">No priority</option>
        </select>
        <button id="btnConfirmKanbanIssue" class="compact" type="button">Create</button>
        <button id="btnCancelKanbanIssue" class="compact" type="button">Cancel</button>
      </div>
      <div id="kanbanModuleStrip" class="um-module-strip" aria-label="Kanban Module Filter">
        <div id="kanbanModulePills" class="um-module-pills"></div>
        <div id="kanbanQuickModuleForm" class="um-mod-quick-form">
          <input id="kanbanQuickModuleName" type="text" placeholder="Module name (e.g. UniMap)" style="width:176px;" />
          <button id="btnConfirmKanbanModule" class="compact" type="button">Add</button>
          <button id="btnCancelKanbanModule" class="compact" type="button">Cancel</button>
        </div>
        <button id="btnKanbanAddModule" class="compact um-btn-ico" type="button" title="Create a new module">${svgIcon('add', 'um-ico-sm')}<span>Module</span></button>
      </div>
      <div id="kanbanBoard" class="um-kanban-wrap"></div>
    </section>

    <!-- TAB 2: LIST & TRIAGE -->
    <section id="paneList" class="um-tab-pane" data-tab-pane="list">
      <div class="um-toolbar">
        <select id="listFilterType" aria-label="Filter issue type">
          <option value="">All Types</option>
          <option value="epic">Epic</option>
          <option value="story">Story</option>
          <option value="task">Task</option>
          <option value="bug">Bug</option>
        </select>
        <select id="listFilterStateGroup" aria-label="Filter stateGroup">
          <option value="">All states</option>
          <option value="backlog">backlog</option>
          <option value="unstarted">unstarted</option>
          <option value="started">started</option>
          <option value="completed">completed</option>
          <option value="cancelled">cancelled</option>
        </select>
        <select id="listFilterPriority" aria-label="Filter priority">
          <option value="">All priorities</option>
          <option value="urgent">urgent</option>
          <option value="high">high</option>
          <option value="medium">medium</option>
          <option value="low">low</option>
          <option value="none">none</option>
        </select>
        <select id="listFilterAssignee" aria-label="Filter assignee">
          <option value="">All Assignees</option>
        </select>
        <select id="listFilterCycle" aria-label="Filter cycle">
          <option value="">All Cycles</option>
        </select>
        <select id="listFilterModule" aria-label="Filter module">
          <option value="">All Modules</option>
        </select>
        <input id="listFilterSearch" type="text" placeholder="Search" title="Search identifier, title, description, labels" style="min-width:192px;" />
        <button id="btnListResetFilter" class="compact" type="button">Reset</button>
      </div>

      <div id="bulkToolbar" class="um-toolbar hidden">
        <span id="bulkSelectedCount">0 selected</span>
        <select id="bulkTypeSelect" aria-label="Bulk set issue type">
          <option value="">Set Type...</option>
          <option value="epic">epic</option>
          <option value="story">story</option>
          <option value="task">task</option>
          <option value="bug">bug</option>
        </select>
        <select id="bulkStateSelect" aria-label="Bulk set state">
          <option value="">Set State...</option>
        </select>
        <select id="bulkPrioritySelect" aria-label="Bulk set priority">
          <option value="">Set Priority...</option>
          <option value="urgent">urgent</option>
          <option value="high">high</option>
          <option value="medium">medium</option>
          <option value="low">low</option>
          <option value="none">none</option>
        </select>
        <select id="bulkCycleSelect" aria-label="Bulk assign cycle">
          <option value="">Assign Cycle...</option>
        </select>
        <select id="bulkModuleSelect" aria-label="Bulk assign module">
          <option value="">Assign Module...</option>
        </select>
        <button id="btnApplyBulkUpdate" class="primary" type="button">Apply</button>
      </div>

      <div class="um-scroll-pane">
        <table class="um-table">
          <thead>
            <tr>
              <th style="width:28px;"><input id="chkSelectAllIssues" type="checkbox" aria-label="Select all issues" /></th>
              <th>ID</th>
              <th>Type</th>
              <th>Title</th>
              <th>State</th>
              <th>Priority</th>
              <th>Assignees</th>
              <th>Pts</th>
              <th>Cycle</th>
            </tr>
          </thead>
          <tbody id="listIssuesTbody"></tbody>
        </table>
      </div>
    </section>

    <!-- TAB 3: CYCLES & BURNDOWN -->
    <section id="paneCycles" class="um-tab-pane" data-tab-pane="cycles">
      <div class="um-toolbar">
        <input id="cycleNameInput" type="text" placeholder="Cycle name" style="width:160px;" />
        <input id="cycleGoalInput" type="text" placeholder="Goal (optional)" style="width:192px;" />
        <input id="cycleStartInput" type="date" aria-label="Cycle start date" title="Start date" />
        <input id="cycleEndInput" type="date" aria-label="Cycle end date" title="End date" />
        <button id="btnCreateCycle" class="primary" type="button">Create Cycle</button>
      </div>
      <div class="um-scroll-pane">
        <div class="um-grid-2">
          <div class="um-box">
            <div class="um-box-title"><span>Cycles <span id="cyclesCountLabel" class="um-count">0</span></span></div>
            <div id="cyclesListPane" class="um-list-col"></div>
          </div>
          <div class="um-box">
            <div class="um-box-title">
              <span>Burndown</span>
              <span id="burndownCycleTitle" class="um-count">None</span>
            </div>
            <div class="um-kpi-grid">
              <div class="um-kpi-card"><div class="um-kpi-label">Total</div><div id="kpiCycleTotalPts" class="um-kpi-value">0</div></div>
              <div class="um-kpi-card"><div class="um-kpi-label">Done</div><div id="kpiCycleDonePts" class="um-kpi-value">0</div></div>
              <div class="um-kpi-card"><div class="um-kpi-label">Remaining</div><div id="kpiCycleRemainPts" class="um-kpi-value">0</div></div>
              <div class="um-kpi-card"><div class="um-kpi-label">Issues</div><div id="kpiCycleCount" class="um-kpi-value">0/0</div></div>
            </div>
            <div id="burndownChartWrap">
              <svg id="burndownSvg" viewBox="0 0 620 220" width="100%" height="220" role="img" aria-label="Cycle burndown chart"></svg>
            </div>
          </div>
        </div>

        <div class="um-box">
          <div class="um-box-title">
            <span>Blocking Chain</span>
            <div class="um-row-flex">
              <select id="blockingIssueSelect" aria-label="Select issue for blocking chain"></select>
              <button id="btnLoadBlockingChain" class="compact" type="button" title="Trace upstream blockers and downstream blocked issues">Trace</button>
            </div>
          </div>
          <div id="blockingChainPane" class="um-empty">Pick an issue to trace its blockers.</div>
        </div>
      </div>
    </section>

    <!-- TAB 4: MODULES, ROADMAP & SYNC/BAKE -->
    <section id="paneRoadmap" class="um-tab-pane" data-tab-pane="roadmap">
      <div class="um-scroll-pane">
        <div class="um-box">
          <div class="um-box-title">
            <span>Timeline</span>
            <div class="um-row-flex">
              <select id="bakeKindSelect" aria-label="Bake product kind" title="Artifact to bake">
                <option value="report">Status Report</option>
                <option value="burndown">Burndown Snapshot</option>
                <option value="release-notes">Release Notes</option>
              </select>
              <button id="btnBakeProduct" class="primary compact um-btn-ico" type="button" title="Bake into the product folder">${svgIcon('package', 'um-ico-sm')}<span>Bake</span></button>
            </div>
          </div>
          <div id="bakeResultBox" class="um-meta-line" style="margin-bottom:8px;"></div>
          <div id="roadmapGanttWrap">
            <svg id="roadmapGanttSvg" viewBox="0 0 720 180" width="100%" height="180" role="img" aria-label="Roadmap Gantt timeline"></svg>
          </div>
        </div>

        <div class="um-grid-2">
          <div class="um-box">
            <div class="um-box-title"><span>Modules <span id="modulesCountLabel" class="um-count">0</span></span></div>
            <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px;">
              <input id="modNameInput" type="text" placeholder="New module" style="flex:1 1 120px;" />
              <input id="modStartInput" type="date" aria-label="Module start date" title="Start date" />
              <input id="modTargetInput" type="date" aria-label="Module target date" title="Target date" />
              <button id="btnCreateModule" class="compact" type="button">Add</button>
            </div>
            <div id="modulesGrid" class="um-list-col"></div>
          </div>

          <div class="um-box">
            <div class="um-box-title"><span>Milestones <span id="milestonesCountLabel" class="um-count">0</span></span></div>
            <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px;">
              <input id="msNameInput" type="text" placeholder="New milestone" style="flex:1 1 120px;" />
              <input id="msGateInput" type="text" placeholder="Gate criteria" style="flex:1 1 120px;" />
              <input id="msTargetInput" type="date" aria-label="Milestone target date" title="Target date" />
              <button id="btnCreateMilestone" class="compact" type="button">Add</button>
            </div>
            <div id="milestonesList" class="um-list-col"></div>
          </div>
        </div>

        <details class="um-box um-details" id="planeBridgeBox">
          <summary title="Webhook endpoint: POST /webhooks/plane">
            <div class="um-box-title">
              <span>Plane Sync</span>
              <span id="planeStatusDetail" class="um-count">Not checked</span>
            </div>
          </summary>
          <div class="um-field-grid" style="margin-bottom:8px;">
            <div class="um-field">
              <label for="planeBaseUrlInput">Plane Base URL</label>
              <input id="planeBaseUrlInput" type="text" placeholder="https://plane.example.com" />
            </div>
            <div class="um-field">
              <label for="planeWorkspaceInput">Workspace Slug</label>
              <input id="planeWorkspaceInput" type="text" placeholder="my-workspace" />
            </div>
            <div class="um-field">
              <label for="planeTokenInput">API Token</label>
              <input id="planeTokenInput" type="password" placeholder="plane_api_..." />
            </div>
            <div class="um-field">
              <label for="planeWebhookSecretInput">Webhook Secret</label>
              <input id="planeWebhookSecretInput" type="password" placeholder="Optional" />
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
            <button id="btnPlaneConfigure" class="compact" type="button">Save</button>
            <button id="btnPlaneCheckStatus" class="compact" type="button">Check Status</button>
            <select id="planeSyncDirSelect" aria-label="Plane sync direction" title="Sync direction">
              <option value="bidi">Two-way</option>
              <option value="pull">Pull</option>
              <option value="push">Push</option>
            </select>
            <button id="btnPlaneSync" class="compact" type="button">Sync Now</button>
          </div>
        </details>
      </div>
    </section>
  </main>

  <!-- SLIDE-OVER ISSUE DETAIL DRAWER -->
  <aside id="issueDetailDrawer" class="um-drawer" aria-label="Issue Detail Drawer">
    <div class="um-drawer-head">
      <div>
        <span id="detailIdentifier" class="um-drawer-id">ISSUE</span>
        <span id="detailPointerId" hidden></span>
      </div>
      <div class="um-row-flex">
        <button id="btnDetailSave" class="primary compact" type="button">Save</button>
        <button id="btnDetailDelete" class="danger compact" type="button">Delete</button>
        <button id="btnDetailClose" class="icon" type="button" title="Close" aria-label="Close">${svgIcon('close')}</button>
      </div>
    </div>
    <div class="um-drawer-body">
      <div class="um-field">
        <label for="detailTitleInput">Title</label>
        <input id="detailTitleInput" type="text" />
      </div>
      <div class="um-field-grid">
        <div class="um-field">
          <label for="detailTypeSelect">Type</label>
          <select id="detailTypeSelect">
            <option value="epic">epic</option>
            <option value="story">story</option>
            <option value="task">task</option>
            <option value="bug">bug</option>
          </select>
        </div>
        <div class="um-field">
          <label for="detailStateSelect">State</label>
          <select id="detailStateSelect"></select>
        </div>
        <div class="um-field">
          <label for="detailPrioritySelect">Priority</label>
          <select id="detailPrioritySelect">
            <option value="urgent">urgent</option>
            <option value="high">high</option>
            <option value="medium">medium</option>
            <option value="low">low</option>
            <option value="none">none</option>
          </select>
        </div>
        <div class="um-field">
          <label for="detailPointsInput">Points</label>
          <input id="detailPointsInput" type="number" min="0" step="1" />
        </div>
        <div class="um-field">
          <label for="detailParentSelect">Parent Epic / Issue</label>
          <select id="detailParentSelect" aria-label="Parent Epic or Issue"></select>
        </div>
        <div class="um-field">
          <label for="detailStartDateInput">Start Date</label>
          <input id="detailStartDateInput" type="date" />
        </div>
        <div class="um-field">
          <label for="detailDueDateInput">Due Date</label>
          <input id="detailDueDateInput" type="date" />
        </div>
        <div class="um-field">
          <label for="detailCycleSelect">Cycle</label>
          <select id="detailCycleSelect"></select>
        </div>
        <div class="um-field">
          <label for="detailModuleSelect">Module</label>
          <select id="detailModuleSelect"></select>
        </div>
        <div class="um-field">
          <label for="detailMilestoneSelect">Milestone</label>
          <select id="detailMilestoneSelect"></select>
        </div>
        <div class="um-field">
          <label for="detailLabelsInput" title="Comma separated">Labels</label>
          <input id="detailLabelsInput" type="text" placeholder="backend, v1" />
        </div>
      </div>

      <div class="um-field">
        <label for="detailAssigneesInput" title="Comma separated human:* / agent:* refs">Assignees</label>
        <div class="um-row-flex">
          <input id="detailAssigneesInput" type="text" placeholder="human:alice, agent:coder" style="flex:1 1 auto;" />
          <select id="detailAssigneePicker" aria-label="Add assignee option" style="max-width:160px;">
            <option value="">Add...</option>
          </select>
        </div>
      </div>

      <div class="um-field">
        <label for="detailDescriptionInput" title="Markdown">Description</label>
        <textarea id="detailDescriptionInput" rows="5"></textarea>
      </div>

      <div class="um-subcard">
        <div class="um-box-title"><span>Agent</span></div>
        <div class="um-row-flex" style="margin-bottom:4px;">
          <select id="detailAgentSelect" aria-label="UniAgents slot or type" style="flex:1 1 auto;"></select>
          <button id="btnDispatchAgent" class="compact" type="button" title="Dispatch this issue to UniAgents">Dispatch</button>
        </div>
        <input id="detailAgentInstructions" type="text" placeholder="Instructions (optional)" style="width:100%;" />
      </div>

      <div class="um-subcard">
        <div class="um-box-title"><span>Links</span></div>
        <div class="um-row-flex" style="margin-bottom:8px;">
          <select id="detailLinkRelType" aria-label="Link relation type">
            <option value="BLOCKS">BLOCKS</option>
            <option value="IMPLEMENTS">IMPLEMENTS</option>
            <option value="DERIVED_FROM">DERIVED_FROM</option>
          </select>
          <input id="detailLinkTarget" type="text" placeholder="Target, e.g. UNI-2" title="Issue identifier or ptr:..." style="flex:1 1 auto;" />
          <button id="btnAddLink" class="compact" type="button">Add</button>
        </div>
        <div id="detailLinksList" class="um-list-col"></div>
      </div>

      <div class="um-subcard">
        <div class="um-box-title"><span>Comments</span></div>
        <div id="detailCommentsList" class="um-list-col" style="margin-bottom:8px;"></div>
        <div class="um-row-flex">
          <input id="detailCommentInput" type="text" placeholder="Add a comment" title="Markdown supported" style="flex:1 1 auto;" />
          <button id="btnAddComment" class="compact" type="button">Post</button>
        </div>
      </div>
    </div>
  </aside>
</div>

<script nonce="${safeNonce}">
(function () {
  const vscode = acquireVsCodeApi();
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const DEFAULT_STATES = [
    { id: 'backlog', name: 'Backlog', group: 'backlog', color: '#a3a3a3', sequence: 1000 },
    { id: 'todo', name: 'Todo', group: 'unstarted', color: '#3b82f6', sequence: 2000 },
    { id: 'in_progress', name: 'In Progress', group: 'started', color: '#f59e0b', sequence: 3000 },
    { id: 'in_review', name: 'In Review', group: 'started', color: '#8b5cf6', sequence: 3500 },
    { id: 'done', name: 'Done', group: 'completed', color: '#10b981', sequence: 4000 },
    { id: 'cancelled', name: 'Cancelled', group: 'cancelled', color: '#ef4444', sequence: 5000 }
  ];

  const state = {
    activeTab: 'kanban',
    projects: [],
    activeProjectId: '',
    activeProjectKey: '',
    activeProfile: null,
    activeProfilePath: '',
    workspaceFolders: [],
    projectClosures: [],
    expandedClosureKey: '',
    issues: [],
    cycles: [],
    activeCycleId: '',
    burndown: null,
    modules: [],
    moduleSummaries: {},
    milestones: [],
    agentOptions: [],
    planeStatus: null,
    selectedIds: new Set(),
    selectedIssueDetail: null,
    activeModuleFilter: '',
    dragIssueId: null
  };

  function normalizeIssueType(raw) {
    if (raw === 'epic' || raw === 'story' || raw === 'task' || raw === 'bug') return raw;
    return 'task';
  }

  const ICON_PATHS = ${JSON.stringify(ICON_PATHS)};

  function makeTypeIconSvg(typeKey) {
    const pathD = ICON_PATHS['type-' + typeKey] || ICON_PATHS['type-task'];
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'um-ico um-ico-sm');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('fill-rule', 'evenodd');
    p.setAttribute('clip-rule', 'evenodd');
    p.setAttribute('d', pathD);
    svg.appendChild(p);
    return svg;
  }

  function makeTypeTag(rawType) {
    const t = normalizeIssueType(rawType);
    const span = document.createElement('span');
    span.className = 'um-type-tag ' + t;
    span.title = 'Issue type: ' + t;
    span.appendChild(makeTypeIconSvg(t));
    const lbl = document.createElement('span');
    lbl.textContent = t.toUpperCase();
    span.appendChild(lbl);
    return span;
  }

  function post(type, payload) {
    vscode.postMessage(Object.assign({ type: type }, payload || {}));
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function svgEl(tag, attrs, text) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        el.setAttribute(k, String(attrs[k]));
      }
    }
    if (text !== undefined) el.textContent = String(text);
    return el;
  }

  function setBanner(text, isError) {
    const el = document.getElementById('wbBanner');
    if (!text) {
      el.className = 'um-banner';
      el.textContent = '';
      return;
    }
    el.className = 'um-banner show ' + (isError ? 'error' : 'info');
    el.textContent = String(text);
  }

  function relTime(ts) {
    const t = typeof ts === 'number' ? ts : Date.parse(ts);
    if (!Number.isFinite(t)) return '';
    const diff = Math.round((Date.now() - t) / 1000);
    const abs = Math.abs(diff);
    if (abs < 45) return 'just now';
    const units = [[60, 'minute'], [3600, 'hour'], [86400, 'day'], [2592000, 'month'], [31536000, 'year']];
    let label = '';
    for (let i = units.length - 1; i >= 0; i -= 1) {
      if (abs >= units[i][0]) {
        const n = Math.round(abs / units[i][0]);
        label = n + ' ' + units[i][1] + (n === 1 ? '' : 's');
        break;
      }
    }
    return diff >= 0 ? label + ' ago' : 'in ' + label;
  }

  function emptyLine(text) {
    const em = document.createElement('div');
    em.className = 'um-empty';
    em.textContent = text;
    return em;
  }

  function updateBulkCount() {
    document.getElementById('bulkSelectedCount').textContent = state.selectedIds.size + ' selected';
    document.getElementById('bulkToolbar').classList.toggle('hidden', state.selectedIds.size === 0);
  }

  function activeProject() {
    return state.projects.find(function (p) { return p.key === state.activeProjectKey; }) || null;
  }

  function workflowStates() {
    const proj = activeProject();
    const list = (proj && Array.isArray(proj.workflowStates) && proj.workflowStates.length > 0)
      ? proj.workflowStates
      : DEFAULT_STATES;
    return list.slice().sort(function (a, b) { return (a.sequence || 0) - (b.sequence || 0); });
  }

  function switchTab(tab) {
    state.activeTab = tab;
    const btns = document.querySelectorAll('.um-tab-btn');
    for (const b of btns) b.classList.toggle('active', b.getAttribute('data-tab') === tab);
    const panes = document.querySelectorAll('.um-tab-pane');
    for (const p of panes) p.classList.toggle('active', p.getAttribute('data-tab-pane') === tab);
    post('tabChanged', { tab: tab });
  }

  function populateSelectOptions() {
    const projSel = document.getElementById('wbProjectSelect');
    clearNode(projSel);
    if (state.projects.length === 0) {
      const o = document.createElement('option');
      o.value = '';
      o.textContent = 'No projects';
      projSel.appendChild(o);
    } else {
      for (const p of state.projects) {
        const o = document.createElement('option');
        o.value = p.key;
        o.textContent = p.name + ' (' + p.key + ')';
        if (p.key === state.activeProjectKey) o.selected = true;
        projSel.appendChild(o);
      }
    }

    const states = workflowStates();
    const defaultTodoState = states.find(function (st) {
      return st.group === 'unstarted' || String(st.name || '').toLowerCase() === 'todo';
    });
    const defaultTodoVal = defaultTodoState ? (defaultTodoState.group + '::' + defaultTodoState.name) : '';
    const stateTargets = [
      { id: 'kanbanNewState', empty: null, defaultVal: defaultTodoVal },
      { id: 'bulkStateSelect', empty: 'State...', defaultVal: '' },
      { id: 'detailStateSelect', empty: null, defaultVal: '' }
    ];
    for (const t of stateTargets) {
      const sel = document.getElementById(t.id);
      const prev = sel.value;
      const wanted = prev || t.defaultVal || '';
      clearNode(sel);
      if (t.empty) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = t.empty;
        sel.appendChild(opt);
      }
      for (const st of states) {
        const opt = document.createElement('option');
        opt.value = st.group + '::' + st.name;
        opt.textContent = st.name;
        opt.title = st.group;
        if (wanted && opt.value === wanted) opt.selected = true;
        sel.appendChild(opt);
      }
    }

    const cycleTargets = [
      { id: 'kanbanCycleFilter', empty: 'All Cycles', noneOpt: false },
      { id: 'listFilterCycle', empty: 'All Cycles', noneOpt: false },
      { id: 'bulkCycleSelect', empty: 'Cycle...', noneOpt: true },
      { id: 'detailCycleSelect', empty: 'No cycle', noneOpt: false }
    ];
    for (const t of cycleTargets) {
      const sel = document.getElementById(t.id);
      const prev = sel.value;
      clearNode(sel);
      const opt0 = document.createElement('option');
      opt0.value = '';
      opt0.textContent = t.empty;
      sel.appendChild(opt0);
      if (t.noneOpt) {
        const optNone = document.createElement('option');
        optNone.value = '__none__';
        optNone.textContent = 'Clear cycle';
        sel.appendChild(optNone);
      }
      for (const c of state.cycles) {
        const o = document.createElement('option');
        o.value = c.id;
        o.textContent = c.name;
        o.title = c.status;
        if (o.value === prev) o.selected = true;
        sel.appendChild(o);
      }
    }

    const modTargets = [
      { id: 'listFilterModule', empty: 'All Modules', noneOpt: false },
      { id: 'bulkModuleSelect', empty: 'Module...', noneOpt: true },
      { id: 'detailModuleSelect', empty: 'No module', noneOpt: false }
    ];
    for (const t of modTargets) {
      const sel = document.getElementById(t.id);
      const prev = sel.value;
      clearNode(sel);
      const opt0 = document.createElement('option');
      opt0.value = '';
      opt0.textContent = t.empty;
      sel.appendChild(opt0);
      if (t.noneOpt) {
        const optNone = document.createElement('option');
        optNone.value = '__none__';
        optNone.textContent = 'Clear module';
        sel.appendChild(optNone);
      }
      for (const m of state.modules) {
        const o = document.createElement('option');
        o.value = m.id;
        o.textContent = m.name;
        if (o.value === prev) o.selected = true;
        sel.appendChild(o);
      }
    }

    const msSel = document.getElementById('detailMilestoneSelect');
    const prevMs = msSel.value;
    clearNode(msSel);
    const ms0 = document.createElement('option');
    ms0.value = '';
    ms0.textContent = 'No milestone';
    msSel.appendChild(ms0);
    for (const ms of state.milestones) {
      const o = document.createElement('option');
      o.value = ms.id;
      o.textContent = ms.name;
      o.title = ms.status;
      if (o.value === prevMs) o.selected = true;
      msSel.appendChild(o);
    }

    // Assignee filter & picker
    const knownAssignees = new Set();
    for (const it of state.issues) {
      for (const ref of (it.assigneeRefs || [])) knownAssignees.add(ref);
    }
    for (const ag of state.agentOptions) knownAssignees.add(ag.ref);

    const listAsgSel = document.getElementById('listFilterAssignee');
    const prevAsg = listAsgSel.value;
    clearNode(listAsgSel);
    const a0 = document.createElement('option');
    a0.value = '';
    a0.textContent = 'All Assignees';
    listAsgSel.appendChild(a0);
    const aUn = document.createElement('option');
    aUn.value = '__unassigned__';
    aUn.textContent = 'Unassigned';
    listAsgSel.appendChild(aUn);
    for (const ref of Array.from(knownAssignees).sort()) {
      const o = document.createElement('option');
      o.value = ref;
      o.textContent = ref;
      if (ref === prevAsg) o.selected = true;
      listAsgSel.appendChild(o);
    }

    const picker = document.getElementById('detailAssigneePicker');
    clearNode(picker);
    const p0 = document.createElement('option');
    p0.value = '';
    p0.textContent = 'Add...';
    picker.appendChild(p0);
    const pHuman = document.createElement('option');
    pHuman.value = 'human:vscode';
    pHuman.textContent = 'human:vscode';
    picker.appendChild(pHuman);
    for (const ag of state.agentOptions) {
      const o = document.createElement('option');
      o.value = ag.ref;
      o.textContent = ag.label;
      o.title = ag.ref;
      picker.appendChild(o);
    }

    const agentSel = document.getElementById('detailAgentSelect');
    clearNode(agentSel);
    const agAuto = document.createElement('option');
    agAuto.value = '';
    agAuto.textContent = 'Auto';
    agentSel.appendChild(agAuto);
    for (const ag of state.agentOptions) {
      const o = document.createElement('option');
      o.value = ag.ref;
      o.textContent = ag.label;
      agentSel.appendChild(o);
    }

    const blockSel = document.getElementById('blockingIssueSelect');
    const prevBlk = blockSel.value;
    clearNode(blockSel);
    for (const it of state.issues) {
      const o = document.createElement('option');
      o.value = it.identifier;
      o.textContent = it.identifier + ' - ' + it.title;
      if (it.identifier === prevBlk) o.selected = true;
      blockSel.appendChild(o);
    }
  }

  function renderKanbanModuleStrip() {
    const pillsWrap = document.getElementById('kanbanModulePills');
    clearNode(pillsWrap);

    if (state.activeModuleFilter && !state.modules.some(function (m) { return m.id === state.activeModuleFilter; })) {
      state.activeModuleFilter = '';
    }

    const cycleFilter = document.getElementById('kanbanCycleFilter').value;
    const typeFilter = document.getElementById('kanbanTypeFilter').value;
    const countBase = state.issues.filter(function (it) {
      if (cycleFilter && it.cycleId !== cycleFilter) return false;
      if (typeFilter && normalizeIssueType(it.issueType) !== typeFilter) return false;
      return true;
    });

    const modCounts = new Map();
    for (const it of countBase) {
      if (it.moduleId) {
        modCounts.set(it.moduleId, (modCounts.get(it.moduleId) || 0) + 1);
      }
    }

    function makePill(id, label, count) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'um-mod-pill' + (state.activeModuleFilter === id ? ' active' : '');
      btn.setAttribute('data-module-pill', id || '__all__');
      const lblSpan = document.createElement('span');
      lblSpan.textContent = label;
      const cntSpan = document.createElement('span');
      cntSpan.className = 'um-mod-count';
      cntSpan.textContent = String(count);
      btn.appendChild(lblSpan);
      btn.appendChild(cntSpan);
      btn.addEventListener('click', function () {
        state.activeModuleFilter = id;
        renderKanban();
      });
      return btn;
    }

    pillsWrap.appendChild(makePill('', 'All Modules', countBase.length));
    for (const mod of state.modules) {
      pillsWrap.appendChild(makePill(mod.id, mod.name, modCounts.get(mod.id) || 0));
    }
  }

  function renderKanban() {
    renderKanbanModuleStrip();
    const board = document.getElementById('kanbanBoard');
    const savedQuickDrafts = new Map();
    let focusedQuickStateId = null;
    let focusedSelectionStart = null;
    let focusedSelectionEnd = null;
    const prevInputs = board.querySelectorAll('input[data-quick-add-state]');
    for (const inp of prevInputs) {
      const sid = inp.getAttribute('data-quick-add-state');
      if (!sid) continue;
      if (inp.value) savedQuickDrafts.set(sid, inp.value);
      if (document.activeElement === inp) {
        focusedQuickStateId = sid;
        focusedSelectionStart = typeof inp.selectionStart === 'number' ? inp.selectionStart : null;
        focusedSelectionEnd = typeof inp.selectionEnd === 'number' ? inp.selectionEnd : null;
      }
    }
    clearNode(board);
    const states = workflowStates();
    if (!activeProject()) {
      board.appendChild(emptyLine('No project selected.'));
      document.getElementById('kanbanStatsText').textContent = '0 issues';
      return;
    }

    const cycleFilter = document.getElementById('kanbanCycleFilter').value;
    const typeFilter = document.getElementById('kanbanTypeFilter').value;
    const moduleFilter = state.activeModuleFilter || '';
    const search = document.getElementById('kanbanSearchInput').value.trim().toLowerCase();
    const filtered = state.issues.filter(function (it) {
      if (cycleFilter && it.cycleId !== cycleFilter) return false;
      if (moduleFilter && it.moduleId !== moduleFilter) return false;
      if (typeFilter && normalizeIssueType(it.issueType) !== typeFilter) return false;
      if (search) {
        const hay = (it.identifier + ' ' + it.title + ' ' + (it.labels || []).join(' ')).toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    document.getElementById('kanbanStatsText').textContent = filtered.length + (filtered.length === 1 ? ' issue' : ' issues');

    const byName = new Map();
    const firstByGroup = new Map();
    const buckets = new Map();
    for (const st of states) {
      buckets.set(st.id, []);
      byName.set((st.name || '').toLowerCase(), st);
      if (!firstByGroup.has(st.group)) firstByGroup.set(st.group, st);
    }
    for (const it of filtered) {
      const target = byName.get((it.stateName || '').toLowerCase()) || firstByGroup.get(it.stateGroup) || states[0];
      buckets.get(target.id).push(it);
    }

    const cycleMap = new Map(state.cycles.map(function (c) { return [c.id, c]; }));
    const modMap = new Map(state.modules.map(function (m) { return [m.id, m]; }));

    states.forEach(function (st, colIdx) {
      const col = document.createElement('div');
      col.className = 'um-kanban-col';
      col.setAttribute('data-state-id', st.id);

      col.addEventListener('dragover', function (e) {
        e.preventDefault();
        col.classList.add('drag-over');
      });
      col.addEventListener('dragleave', function () {
        col.classList.remove('drag-over');
      });
      col.addEventListener('drop', function (e) {
        e.preventDefault();
        col.classList.remove('drag-over');
        const issueId = e.dataTransfer ? e.dataTransfer.getData('text/plain') : state.dragIssueId;
        const targetId = issueId || state.dragIssueId;
        state.dragIssueId = null;
        if (!targetId) return;
        post('updateIssue', {
          idOrIdentifier: targetId,
          patch: { stateGroup: st.group, stateName: st.name }
        });
      });

      const colIssues = (buckets.get(st.id) || []).slice().sort(function (a, b) {
        return (a.sortOrder || 0) - (b.sortOrder || 0) || (a.sequenceId || 0) - (b.sequenceId || 0);
      });

      const head = document.createElement('div');
      head.className = 'um-col-head';
      const titleSpan = document.createElement('span');
      titleSpan.className = 'um-col-title';
      titleSpan.textContent = st.name;
      titleSpan.title = st.group;

      const countSpan = document.createElement('span');
      countSpan.className = 'um-muted';
      const pts = colIssues.reduce(function (s, it) { return s + (Number(it.estimatePoints) || 0); }, 0);
      countSpan.textContent = String(colIssues.length);
      countSpan.title = colIssues.length + ' issues' + (pts > 0 ? ', ' + pts + ' pts' : '');

      head.appendChild(titleSpan);
      head.appendChild(countSpan);
      col.appendChild(head);

      const body = document.createElement('div');
      body.className = 'um-col-body';
      for (const it of colIssues) {
        const card = document.createElement('div');
        card.className = 'um-card';
        card.setAttribute('draggable', 'true');
        card.setAttribute('tabindex', '0');

        card.addEventListener('dragstart', function (e) {
          state.dragIssueId = it.identifier;
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', it.identifier);
          }
        });
        card.addEventListener('click', function () {
          post('loadIssueDetail', { idOrIdentifier: it.identifier });
        });
        card.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') {
            post('loadIssueDetail', { idOrIdentifier: it.identifier });
          } else if (e.key === 'ArrowRight' && colIdx < states.length - 1) {
            const nextSt = states[colIdx + 1];
            post('updateIssue', { idOrIdentifier: it.identifier, patch: { stateGroup: nextSt.group, stateName: nextSt.name } });
          } else if (e.key === 'ArrowLeft' && colIdx > 0) {
            const prevSt = states[colIdx - 1];
            post('updateIssue', { idOrIdentifier: it.identifier, patch: { stateGroup: prevSt.group, stateName: prevSt.name } });
          }
        });

        const cardTop = document.createElement('div');
        cardTop.className = 'um-card-top';
        cardTop.appendChild(makeTypeTag(it.issueType));
        card.appendChild(cardTop);

        const titleEl = document.createElement('div');
        titleEl.className = 'um-card-title';
        titleEl.textContent = it.title;
        card.appendChild(titleEl);

        const metaTokens = [it.identifier];
        if (it.priority && it.priority !== 'none') metaTokens.push(it.priority);
        if (typeof it.estimatePoints === 'number') metaTokens.push(it.estimatePoints + ' pts');
        else if (it.moduleId && modMap.has(it.moduleId)) metaTokens.push(modMap.get(it.moduleId).name);
        const metaEl = document.createElement('div');
        metaEl.className = 'um-meta-line';
        metaEl.textContent = metaTokens.slice(0, 3).join(' \u00b7 ');
        if (it.priority === 'urgent') metaEl.style.color = 'var(--err-fg)';
        card.appendChild(metaEl);

        const tipParts = [];
        if (it.cycleId && cycleMap.has(it.cycleId)) tipParts.push('Cycle: ' + cycleMap.get(it.cycleId).name);
        if (it.moduleId && modMap.has(it.moduleId)) tipParts.push('Module: ' + modMap.get(it.moduleId).name);
        if ((it.assigneeRefs || []).length > 0) tipParts.push('Assignees: ' + it.assigneeRefs.join(', '));
        if (tipParts.length > 0) card.title = tipParts.join(String.fromCharCode(10));

        const labels = it.labels || [];
        if (labels.length > 0) {
          const pills = document.createElement('div');
          pills.className = 'um-card-pills';
          for (const lbl of labels.slice(0, 3)) {
            const p = document.createElement('span');
            p.className = 'um-pill';
            p.textContent = lbl;
            pills.appendChild(p);
          }
          if (labels.length > 3) {
            const more = document.createElement('span');
            more.className = 'um-pill plain';
            more.textContent = '+' + (labels.length - 3);
            more.title = labels.slice(3).join(', ');
            pills.appendChild(more);
          }
          card.appendChild(pills);
        }

        const acts = document.createElement('div');
        acts.className = 'um-card-actions';
        const btnPrev = document.createElement('button');
        btnPrev.type = 'button';
        btnPrev.className = 'icon';
        btnPrev.textContent = '\u2039';
        btnPrev.style.lineHeight = '1';
        btnPrev.title = 'Move to previous state';
        btnPrev.disabled = colIdx === 0;
        btnPrev.addEventListener('click', function (e) {
          e.stopPropagation();
          if (colIdx > 0) {
            const prevSt = states[colIdx - 1];
            post('updateIssue', { idOrIdentifier: it.identifier, patch: { stateGroup: prevSt.group, stateName: prevSt.name } });
          }
        });

        const btnNext = document.createElement('button');
        btnNext.type = 'button';
        btnNext.className = 'icon';
        btnNext.textContent = '\u203a';
        btnNext.style.lineHeight = '1';
        btnNext.title = 'Move to next state';
        btnNext.disabled = colIdx === states.length - 1;
        btnNext.addEventListener('click', function (e) {
          e.stopPropagation();
          if (colIdx < states.length - 1) {
            const nextSt = states[colIdx + 1];
            post('updateIssue', { idOrIdentifier: it.identifier, patch: { stateGroup: nextSt.group, stateName: nextSt.name } });
          }
        });

        acts.appendChild(btnPrev);
        acts.appendChild(btnNext);
        card.appendChild(acts);

        body.appendChild(card);
      }
      col.appendChild(body);

      const quick = document.createElement('div');
      quick.className = 'um-col-quick-add';
      const qIn = document.createElement('input');
      qIn.type = 'text';
      qIn.placeholder = 'Add issue';
      qIn.setAttribute('aria-label', 'Add issue to ' + st.name);
      qIn.setAttribute('data-quick-add-state', st.id);
      if (savedQuickDrafts.has(st.id)) {
        qIn.value = savedQuickDrafts.get(st.id);
      }
      const qBtn = document.createElement('button');
      qBtn.type = 'button';
      qBtn.className = 'compact';
      qBtn.textContent = '+';
      qBtn.title = 'Add issue';
      function submitQuick() {
        const title = qIn.value.trim();
        if (!title) return;
        if (!state.activeProjectKey) {
          setBanner('请先创建或选择一个项目', true);
          return;
        }
        qIn.value = '';
        post('createIssue', {
          projectKey: state.activeProjectKey,
          title: title,
          issueType: typeFilter || 'task',
          stateGroup: st.group,
          stateName: st.name,
          cycleId: cycleFilter || undefined,
          moduleId: moduleFilter || undefined
        });
      }
      qBtn.addEventListener('click', submitQuick);
      qIn.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          submitQuick();
        }
      });
      quick.appendChild(qIn);
      quick.appendChild(qBtn);
      col.appendChild(quick);

      board.appendChild(col);
      if (focusedQuickStateId === st.id) {
        qIn.focus();
        if (focusedSelectionStart !== null && focusedSelectionEnd !== null) {
          try { qIn.setSelectionRange(focusedSelectionStart, focusedSelectionEnd); } catch (_) {}
        }
      }
    });
  }

  function renderListTab() {
    const tp = document.getElementById('listFilterType').value;
    const sg = document.getElementById('listFilterStateGroup').value;
    const pr = document.getElementById('listFilterPriority').value;
    const asg = document.getElementById('listFilterAssignee').value;
    const cy = document.getElementById('listFilterCycle').value;
    const mod = document.getElementById('listFilterModule').value;
    const q = document.getElementById('listFilterSearch').value.trim().toLowerCase();

    const filtered = state.issues.filter(function (it) {
      if (tp && normalizeIssueType(it.issueType) !== tp) return false;
      if (sg && it.stateGroup !== sg) return false;
      if (pr && it.priority !== pr) return false;
      if (cy && it.cycleId !== cy) return false;
      if (mod && it.moduleId !== mod) return false;
      if (asg === '__unassigned__' && (it.assigneeRefs || []).length > 0) return false;
      if (asg && asg !== '__unassigned__' && !(it.assigneeRefs || []).includes(asg)) return false;
      if (q) {
        const hay = (it.identifier + ' ' + it.title + ' ' + (it.descriptionMd || '') + ' ' + (it.labels || []).join(' ')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const tbody = document.getElementById('listIssuesTbody');
    clearNode(tbody);
    const cycleMap = new Map(state.cycles.map(function (c) { return [c.id, c.name]; }));
    const modMap = new Map(state.modules.map(function (m) { return [m.id, m.name]; }));

    for (const it of filtered) {
      const tr = document.createElement('tr');
      tr.className = 'um-row';
      tr.addEventListener('click', function () {
        post('loadIssueDetail', { idOrIdentifier: it.identifier });
      });

      const tdChk = document.createElement('td');
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = state.selectedIds.has(it.identifier);
      chk.addEventListener('click', function (e) { e.stopPropagation(); });
      chk.addEventListener('change', function () {
        if (chk.checked) state.selectedIds.add(it.identifier);
        else state.selectedIds.delete(it.identifier);
        updateBulkCount();
      });
      tdChk.appendChild(chk);

      const tdId = document.createElement('td');
      tdId.className = 'um-muted';
      tdId.textContent = it.identifier;

      const tdType = document.createElement('td');
      tdType.appendChild(makeTypeTag(it.issueType));

      const tdTitle = document.createElement('td');
      tdTitle.textContent = it.title;

      const tdState = document.createElement('td');
      const stPill = document.createElement('span');
      stPill.textContent = it.stateName;
      stPill.title = it.stateGroup;
      tdState.appendChild(stPill);

      const tdPrio = document.createElement('td');
      tdPrio.textContent = it.priority;

      const tdAsg = document.createElement('td');
      tdAsg.textContent = (it.assigneeRefs || []).join(', ') || '-';

      const tdPts = document.createElement('td');
      tdPts.className = 'um-muted';
      tdPts.textContent = typeof it.estimatePoints === 'number' ? String(it.estimatePoints) : '-';

      const tdRel = document.createElement('td');
      const relParts = [];
      if (it.cycleId && cycleMap.has(it.cycleId)) relParts.push(cycleMap.get(it.cycleId));
      if (it.moduleId && modMap.has(it.moduleId)) relParts.push(modMap.get(it.moduleId));
      tdRel.textContent = relParts[0] || '-';
      if (relParts.length > 1) tdRel.title = relParts.join(' / ');
      tdRel.className = 'um-muted';

      tr.appendChild(tdChk);
      tr.appendChild(tdId);
      tr.appendChild(tdType);
      tr.appendChild(tdTitle);
      tr.appendChild(tdState);
      tr.appendChild(tdPrio);
      tr.appendChild(tdAsg);
      tr.appendChild(tdPts);
      tr.appendChild(tdRel);
      tbody.appendChild(tr);
    }
    if (filtered.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 9;
      td.className = 'um-empty';
      td.textContent = state.issues.length === 0 ? 'No issues yet.' : 'No issues match the filters.';
      tr.appendChild(td);
      tbody.appendChild(tr);
    }

    updateBulkCount();
  }

  function renderBurndownChart(report) {
    const svg = document.getElementById('burndownSvg');
    clearNode(svg);
    const W = 620;
    const H = 220;
    const padL = 44;
    const padR = 20;
    const padT = 18;
    const padB = 34;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    if (!report || !Array.isArray(report.series) || report.series.length === 0) {
      document.getElementById('burndownCycleTitle').textContent = report && report.cycle ? report.cycle.name : 'None';
      document.getElementById('kpiCycleTotalPts').textContent = String(report ? report.totalPoints : 0);
      document.getElementById('kpiCycleDonePts').textContent = String(report ? report.completedPoints : 0);
      document.getElementById('kpiCycleRemainPts').textContent = String(report ? report.remainingPoints : 0);
      document.getElementById('kpiCycleCount').textContent = report ? (report.completedCount + '/' + report.totalCount) : '0/0';
      svg.appendChild(svgEl('text', {
        x: W / 2, y: H / 2, 'text-anchor': 'middle', fill: 'currentColor', opacity: '0.6', 'font-size': '12'
      }, 'No burndown data yet'));
      return;
    }

    document.getElementById('burndownCycleTitle').textContent = report.cycle.name;
    document.getElementById('burndownCycleTitle').title = report.cycle.status;
    document.getElementById('kpiCycleTotalPts').textContent = String(report.totalPoints);
    document.getElementById('kpiCycleDonePts').textContent = String(report.completedPoints);
    document.getElementById('kpiCycleRemainPts').textContent = String(report.remainingPoints);
    document.getElementById('kpiCycleCount').textContent = report.completedCount + '/' + report.totalCount;

    const series = report.series;
    let maxY = Math.max(1, report.totalPoints || 0);
    for (const pt of series) {
      maxY = Math.max(maxY, pt.idealRemainingPoints, pt.actualRemainingPoints);
    }
    const n = series.length;
    function xAt(i) { return n === 1 ? padL + innerW / 2 : padL + (i / (n - 1)) * innerW; }
    function yAt(v) { return padT + innerH - Math.max(0, Math.min(1, v / maxY)) * innerH; }

    for (let s = 0; s <= 4; s += 1) {
      const val = (maxY * s) / 4;
      const y = yAt(val);
      svg.appendChild(svgEl('line', {
        x1: padL, y1: y.toFixed(1), x2: padL + innerW, y2: y.toFixed(1),
        stroke: 'currentColor', 'stroke-opacity': '0.14', 'stroke-width': '1'
      }));
      svg.appendChild(svgEl('text', {
        x: padL - 6, y: (y + 4).toFixed(1), 'text-anchor': 'end', fill: 'currentColor', opacity: '0.65', 'font-size': '10'
      }, Math.round(val)));
    }

    svg.appendChild(svgEl('line', { x1: padL, y1: padT, x2: padL, y2: padT + innerH, stroke: 'currentColor', 'stroke-opacity': '0.3' }));
    svg.appendChild(svgEl('line', { x1: padL, y1: padT + innerH, x2: padL + innerW, y2: padT + innerH, stroke: 'currentColor', 'stroke-opacity': '0.3' }));

    const idealPts = series.map(function (pt, i) { return xAt(i).toFixed(1) + ',' + yAt(pt.idealRemainingPoints).toFixed(1); }).join(' ');
    const actualPts = series.map(function (pt, i) { return xAt(i).toFixed(1) + ',' + yAt(pt.actualRemainingPoints).toFixed(1); }).join(' ');
    const areaPts = [xAt(0).toFixed(1) + ',' + (padT + innerH).toFixed(1)]
      .concat(series.map(function (pt, i) { return xAt(i).toFixed(1) + ',' + yAt(pt.actualRemainingPoints).toFixed(1); }))
      .concat([xAt(n - 1).toFixed(1) + ',' + (padT + innerH).toFixed(1)]).join(' ');

    svg.appendChild(svgEl('polygon', { points: areaPts, style: 'fill: var(--vscode-charts-blue); fill-opacity: 0.14' }));
    svg.appendChild(svgEl('polyline', { fill: 'none', style: 'stroke: var(--vscode-descriptionForeground)', 'stroke-width': '1.5', 'stroke-dasharray': '4,4', points: idealPts }));
    svg.appendChild(svgEl('polyline', { fill: 'none', style: 'stroke: var(--vscode-charts-blue)', 'stroke-width': '2', points: actualPts }));

    const step = Math.max(1, Math.ceil(n / 6));
    series.forEach(function (pt, i) {
      const cx = xAt(i).toFixed(1);
      const cy = yAt(pt.actualRemainingPoints).toFixed(1);
      const c = svgEl('circle', { cx: cx, cy: cy, r: '3', style: 'fill: var(--vscode-charts-blue)' });
      c.appendChild(svgEl('title', null, pt.date + ': actual ' + pt.actualRemainingPoints + ' pts, ideal ' + pt.idealRemainingPoints.toFixed(1) + ' pts, completed ' + pt.completedCount));
      svg.appendChild(c);
      if (i % step === 0 || i === n - 1) {
        svg.appendChild(svgEl('text', {
          x: cx, y: H - 10, 'text-anchor': 'middle', fill: 'currentColor', opacity: '0.65', 'font-size': '10'
        }, pt.date.slice(5)));
      }
    });
  }

  function renderCyclesTab() {
    const pane = document.getElementById('cyclesListPane');
    clearNode(pane);
    document.getElementById('cyclesCountLabel').textContent = String(state.cycles.length);
    if (state.cycles.length === 0) {
      pane.appendChild(emptyLine('No cycles yet.'));
    } else {
      for (const cy of state.cycles) {
        const card = document.createElement('div');
        card.className = 'um-subcard';
        const row = document.createElement('div');
        row.style.display = 'flex';
        row.style.justifyContent = 'space-between';
        row.style.alignItems = 'center';
        row.style.gap = '6px';

        const left = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent = cy.name;
        const badge = document.createElement('span');
        title.style.fontWeight = '400';
        badge.className = 'um-status ' + (cy.status === 'active' ? 'ok' : '');
        badge.style.marginLeft = '8px';
        badge.textContent = cy.status;
        left.appendChild(title);
        left.appendChild(badge);
        const dates = document.createElement('div');
        dates.className = 'um-meta-line';
        dates.textContent = cy.startDate + ' \u2013 ' + cy.endDate;
        if (cy.goal) dates.title = cy.goal;
        left.appendChild(dates);

        const acts = document.createElement('div');
        acts.className = 'um-row-actions';

        const btnView = document.createElement('button');
        btnView.type = 'button';
        btnView.className = 'compact';
        btnView.textContent = 'Burndown';
        btnView.addEventListener('click', function () {
          post('selectCycle', { cycleId: cy.id });
        });
        acts.appendChild(btnView);

        if (cy.status !== 'active') {
          const btnAct = document.createElement('button');
          btnAct.type = 'button';
          btnAct.className = 'compact';
          btnAct.textContent = 'Activate';
          btnAct.addEventListener('click', function () {
            post('updateCycle', { id: cy.id, status: 'active' });
          });
          acts.appendChild(btnAct);
        }
        if (cy.status !== 'completed') {
          const btnDone = document.createElement('button');
          btnDone.type = 'button';
          btnDone.className = 'compact';
          btnDone.textContent = 'Complete';
          btnDone.addEventListener('click', function () {
            post('updateCycle', { id: cy.id, status: 'completed' });
          });
          acts.appendChild(btnDone);
        }

        row.appendChild(left);
        row.appendChild(acts);
        card.appendChild(row);
        pane.appendChild(card);
      }
    }
    renderBurndownChart(state.burndown);
  }

  function renderRoadmapGantt() {
    const svg = document.getElementById('roadmapGanttSvg');
    clearNode(svg);
    const mods = state.modules || [];
    const mss = state.milestones || [];
    const totalRows = mods.length + mss.length;
    const W = 720;
    const rowH = 28;
    const padL = 160;
    const padR = 24;
    const padT = 28;
    const padB = 22;
    const H = Math.max(140, padT + padB + Math.max(1, totalRows) * rowH);
    const innerW = W - padL - padR;
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('height', String(H));

    if (totalRows === 0) {
      svg.appendChild(svgEl('text', {
        x: W / 2, y: H / 2, 'text-anchor': 'middle', fill: 'currentColor', opacity: '0.6', 'font-size': '12'
      }, 'No modules or milestones yet'));
      return;
    }

    const dates = [];
    function parseMs(s) {
      if (!s) return null;
      const t = Date.parse(s);
      return Number.isFinite(t) ? t : null;
    }
    for (const m of mods) {
      const s = parseMs(m.startDate);
      const t = parseMs(m.targetDate);
      if (s !== null) dates.push(s);
      if (t !== null) dates.push(t);
    }
    for (const ms of mss) {
      const t = parseMs(ms.targetDate);
      if (t !== null) dates.push(t);
    }
    const dayMs = 86400000;
    const now = Date.now();
    let minMs = dates.length > 0 ? Math.min.apply(null, dates) : now - 7 * dayMs;
    let maxMs = dates.length > 0 ? Math.max.apply(null, dates) : now + 21 * dayMs;
    if (maxMs <= minMs) {
      minMs -= 3 * dayMs;
      maxMs += 11 * dayMs;
    } else {
      const span = maxMs - minMs;
      minMs -= Math.round(span * 0.05);
      maxMs += Math.round(span * 0.08);
    }
    const spanMs = Math.max(dayMs, maxMs - minMs);
    function xAt(ms) { return padL + ((ms - minMs) / spanMs) * innerW; }
    function fmtShort(ms) {
      const d = new Date(ms);
      return String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
    }

    for (let i = 0; i <= 4; i += 1) {
      const tick = minMs + (spanMs * i) / 4;
      const x = xAt(tick).toFixed(1);
      svg.appendChild(svgEl('line', { x1: x, y1: padT, x2: x, y2: H - padB, stroke: 'currentColor', 'stroke-opacity': '0.14' }));
      svg.appendChild(svgEl('text', { x: x, y: '16', 'text-anchor': 'middle', fill: 'currentColor', opacity: '0.7', 'font-size': '10' }, fmtShort(tick)));
    }

    const modColors = { backlog: 'var(--vscode-descriptionForeground)', planned: 'var(--vscode-charts-blue)', 'in-progress': 'var(--vscode-charts-yellow)', paused: 'var(--vscode-charts-purple)', completed: 'var(--vscode-charts-green)', cancelled: 'var(--vscode-charts-red)' };
    const msColors = { planned: 'var(--vscode-charts-blue)', 'in-progress': 'var(--vscode-charts-yellow)', completed: 'var(--vscode-charts-green)', missed: 'var(--vscode-charts-red)' };

    let rowIdx = 0;
    for (const m of mods) {
      const y = padT + rowIdx * rowH;
      const sMs = parseMs(m.startDate) || parseMs(m.targetDate) || (minMs + spanMs * 0.1);
      const eMs = parseMs(m.targetDate) || (sMs + 7 * dayMs);
      const x1 = xAt(Math.min(sMs, eMs));
      const x2 = Math.max(x1 + 10, xAt(Math.max(sMs, eMs)));
      svg.appendChild(svgEl('rect', { x: 0, y: y, width: W, height: rowH, fill: 'currentColor', 'fill-opacity': rowIdx % 2 === 0 ? '0.03' : '0' }));
      svg.appendChild(svgEl('text', { x: 8, y: y + 18, fill: 'currentColor', 'font-size': '11' }, m.name.slice(0, 20)));
      const bar = svgEl('rect', { x: x1.toFixed(1), y: y + 8, width: (x2 - x1).toFixed(1), height: 12, rx: 2, style: 'fill: ' + (modColors[m.status] || 'var(--vscode-charts-blue)') + '; fill-opacity: 0.85' });
      bar.appendChild(svgEl('title', null, m.name + ' - ' + m.status + ' (' + (m.startDate || '?') + ' \u2013 ' + (m.targetDate || '?') + ')'));
      svg.appendChild(bar);
      rowIdx += 1;
    }

    for (const ms of mss) {
      const y = padT + rowIdx * rowH;
      const tMs = parseMs(ms.targetDate) || (minMs + spanMs * 0.5);
      const cx = xAt(tMs);
      const cy = y + 14;
      svg.appendChild(svgEl('rect', { x: 0, y: y, width: W, height: rowH, fill: 'currentColor', 'fill-opacity': rowIdx % 2 === 0 ? '0.03' : '0' }));
      svg.appendChild(svgEl('text', { x: 8, y: y + 18, fill: 'currentColor', 'font-size': '11' }, ms.name.slice(0, 20)));
      const pts = cx.toFixed(1) + ',' + (cy - 7).toFixed(1) + ' ' + (cx + 7).toFixed(1) + ',' + cy.toFixed(1) + ' ' + cx.toFixed(1) + ',' + (cy + 7).toFixed(1) + ' ' + (cx - 7).toFixed(1) + ',' + cy.toFixed(1);
      const dia = svgEl('polygon', { points: pts, style: 'fill: ' + (msColors[ms.status] || 'var(--vscode-charts-blue)') });
      dia.appendChild(svgEl('title', null, ms.name + ' - ' + ms.status));
      svg.appendChild(dia);
      svg.appendChild(svgEl('text', { x: (cx + 11).toFixed(1), y: y + 17, fill: 'currentColor', opacity: '0.75', 'font-size': '10' }, ms.targetDate || ms.status));
      rowIdx += 1;
    }
  }

  function renderRoadmapTab() {
    renderRoadmapGantt();

    const modGrid = document.getElementById('modulesGrid');
    clearNode(modGrid);
    document.getElementById('modulesCountLabel').textContent = String(state.modules.length);
    if (state.modules.length === 0) modGrid.appendChild(emptyLine('No modules yet.'));
    for (const mod of state.modules) {
      const sum = state.moduleSummaries[mod.id] || null;
      const pct = sum ? Math.round(sum.completionPercent || 0) : 0;
      const card = document.createElement('div');
      card.className = 'um-subcard';
      const head = document.createElement('div');
      head.style.display = 'flex';
      head.style.justifyContent = 'space-between';
      head.style.alignItems = 'center';
      head.style.marginBottom = '4px';

      const nameEl = document.createElement('span');
      nameEl.textContent = mod.name;
      const stSel = document.createElement('select');
      for (const s of ['backlog', 'planned', 'in-progress', 'paused', 'completed', 'cancelled']) {
        const o = document.createElement('option');
        o.value = s;
        o.textContent = s;
        if (s === mod.status) o.selected = true;
        stSel.appendChild(o);
      }
      stSel.addEventListener('change', function () {
        post('updateModule', { id: mod.id, status: stSel.value });
      });
      head.appendChild(nameEl);
      head.appendChild(stSel);

      stSel.setAttribute('aria-label', 'Module status');
      const meta = document.createElement('div');
      meta.className = 'um-meta-line';
      meta.textContent = sum
        ? (pct + '% \u00b7 ' + sum.completedCount + '/' + sum.totalCount + ' issues' + (sum.blockedCount ? ' \u00b7 ' + sum.blockedCount + ' blocked' : ''))
        : (mod.startDate || '-') + ' \u2013 ' + (mod.targetDate || '-');
      meta.title = (mod.startDate || '-') + ' \u2013 ' + (mod.targetDate || '-');

      const track = document.createElement('div');
      track.className = 'um-progress-track';
      track.style.marginTop = '4px';
      const fill = document.createElement('div');
      fill.className = 'um-progress-fill';
      fill.style.width = Math.min(100, Math.max(0, pct)) + '%';
      track.appendChild(fill);

      card.appendChild(head);
      card.appendChild(meta);
      card.appendChild(track);
      modGrid.appendChild(card);
    }

    const msList = document.getElementById('milestonesList');
    clearNode(msList);
    document.getElementById('milestonesCountLabel').textContent = String(state.milestones.length);
    if (state.milestones.length === 0) msList.appendChild(emptyLine('No milestones yet.'));
    for (const ms of state.milestones) {
      const card = document.createElement('div');
      card.className = 'um-subcard';
      const head = document.createElement('div');
      head.style.display = 'flex';
      head.style.justifyContent = 'space-between';
      head.style.alignItems = 'center';

      const title = document.createElement('span');
      title.textContent = ms.name;
      const sel = document.createElement('select');
      sel.setAttribute('aria-label', 'Milestone status');
      for (const s of ['planned', 'in-progress', 'completed', 'missed']) {
        const o = document.createElement('option');
        o.value = s;
        o.textContent = s;
        if (s === ms.status) o.selected = true;
        sel.appendChild(o);
      }
      sel.addEventListener('change', function () {
        post('updateMilestone', { id: ms.id, status: sel.value });
      });
      head.appendChild(title);
      head.appendChild(sel);

      const meta = document.createElement('div');
      meta.className = 'um-meta-line';
      meta.textContent = ms.targetDate || 'No target date';
      if (ms.gateCriteria) meta.title = 'Gate: ' + ms.gateCriteria;
      card.appendChild(head);
      card.appendChild(meta);
      msList.appendChild(card);
    }

    const plane = state.planeStatus;
    const planeDetail = document.getElementById('planeStatusDetail');
    if (plane && plane.configured) {
      planeDetail.textContent = plane.online === false ? 'Offline' : 'Connected';
      planeDetail.title = (plane.baseUrl || '') + ' / ' + (plane.workspaceSlug || '');
    } else {
      planeDetail.textContent = 'Local';
      planeDetail.title = 'Plane bridge not configured';
    }
  }

  function renderIssueDetail(detail) {
    state.selectedIssueDetail = detail || null;
    const drawer = document.getElementById('issueDetailDrawer');
    if (!detail || !detail.issue) {
      drawer.classList.remove('open');
      return;
    }
    const it = detail.issue;
    drawer.classList.add('open');

    document.getElementById('detailIdentifier').textContent = it.identifier;
    document.getElementById('detailIdentifier').title = it.pointerId || '';
    document.getElementById('detailPointerId').textContent = it.pointerId || '';
    document.getElementById('detailTitleInput').value = it.title || '';
    document.getElementById('detailTypeSelect').value = normalizeIssueType(it.issueType);
    document.getElementById('detailStateSelect').value = it.stateGroup + '::' + it.stateName;
    document.getElementById('detailPrioritySelect').value = it.priority || 'none';
    document.getElementById('detailPointsInput').value = it.estimatePoints !== null && it.estimatePoints !== undefined ? String(it.estimatePoints) : '';

    const parentSel = document.getElementById('detailParentSelect');
    clearNode(parentSel);
    const parentNone = document.createElement('option');
    parentNone.value = '';
    parentNone.textContent = 'No parent';
    parentSel.appendChild(parentNone);
    const parentCandidates = state.issues
      .filter(function (cand) { return cand.id !== it.id; })
      .slice()
      .sort(function (a, b) {
        const aEpic = normalizeIssueType(a.issueType) === 'epic' ? 0 : 1;
        const bEpic = normalizeIssueType(b.issueType) === 'epic' ? 0 : 1;
        if (aEpic !== bEpic) return aEpic - bEpic;
        return (a.sequenceId || 0) - (b.sequenceId || 0);
      });
    for (const cand of parentCandidates) {
      const opt = document.createElement('option');
      opt.value = cand.id;
      const cType = normalizeIssueType(cand.issueType).toUpperCase();
      opt.textContent = '[' + cType + '] ' + cand.identifier + ' - ' + cand.title;
      if (it.parentIssueId && (cand.id === it.parentIssueId || cand.identifier === it.parentIssueId)) {
        opt.selected = true;
      }
      parentSel.appendChild(opt);
    }
    if (it.parentIssueId && !parentSel.value) {
      const orphan = document.createElement('option');
      orphan.value = it.parentIssueId;
      orphan.textContent = it.parentIssueId;
      orphan.selected = true;
      parentSel.appendChild(orphan);
    }

    document.getElementById('detailStartDateInput').value = it.startDate || '';
    document.getElementById('detailDueDateInput').value = it.dueDate || '';
    document.getElementById('detailCycleSelect').value = it.cycleId || '';
    document.getElementById('detailModuleSelect').value = it.moduleId || '';
    document.getElementById('detailMilestoneSelect').value = it.milestoneId || '';
    document.getElementById('detailLabelsInput').value = (it.labels || []).join(', ');
    document.getElementById('detailAssigneesInput').value = (it.assigneeRefs || []).join(', ');
    document.getElementById('detailDescriptionInput').value = it.descriptionMd || '';

    const linksList = document.getElementById('detailLinksList');
    clearNode(linksList);
    const graph = detail.graph;
    const nodeLabelMap = new Map();
    if (graph && Array.isArray(graph.nodes)) {
      for (const n of graph.nodes) nodeLabelMap.set(n.id, n.label || n.id);
    }
    const edges = (graph && Array.isArray(graph.edges)) ? graph.edges : [];
    if (edges.length === 0) {
      linksList.appendChild(emptyLine('No links.'));
    } else {
      for (const edge of edges) {
        const row = document.createElement('div');
        row.className = 'um-link-row';
        row.style.display = 'flex';
        row.style.justifyContent = 'space-between';
        row.style.alignItems = 'center';
        row.style.gap = '8px';
        const lbl = document.createElement('span');
        const relLbl = String(edge.relType || '').toLowerCase().replace(/_/g, ' ');
        lbl.textContent = (nodeLabelMap.get(edge.srcId) || edge.srcId) + ' ' + relLbl + ' ' + (nodeLabelMap.get(edge.dstId) || edge.dstId);
        const rmWrap = document.createElement('span');
        rmWrap.className = 'um-row-actions';
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'icon';
        rm.title = 'Remove link';
        rm.setAttribute('aria-label', 'Remove link');
        rm.textContent = '\u00d7';
        rm.style.lineHeight = '1';
        rmWrap.appendChild(rm);
        rm.addEventListener('click', function () {
          post('removeLink', { linkId: edge.id, issueIdOrIdentifier: it.identifier });
        });
        row.appendChild(lbl);
        row.appendChild(rmWrap);
        linksList.appendChild(row);
      }
    }

    const commentsList = document.getElementById('detailCommentsList');
    clearNode(commentsList);
    const comments = Array.isArray(detail.comments) ? detail.comments : [];
    if (comments.length === 0) {
      commentsList.appendChild(emptyLine('No comments.'));
    } else {
      for (const cm of comments) {
        const box = document.createElement('div');
        box.className = 'um-subcard';
        const meta = document.createElement('div');
        meta.className = 'um-meta-line';
        meta.textContent = cm.authorRef + ' \u00b7 ' + relTime(cm.createdAt);
        meta.title = new Date(cm.createdAt).toLocaleString();
        const body = document.createElement('div');
        body.style.marginTop = '4px';
        body.textContent = cm.bodyMd;
        box.appendChild(meta);
        box.appendChild(body);
        commentsList.appendChild(box);
      }
    }
  }

  function renderProfileBar() {
    const bar = document.getElementById('wbProfileBar');
    const openBtn = document.getElementById('btnWbOpenProfile');
    const chipsWrap = document.getElementById('wbFolderChips');
    const proj = activeProject();
    if (!proj) {
      bar.classList.add('hidden');
      clearNode(chipsWrap);
      return;
    }
    bar.classList.remove('hidden');
    openBtn.title = state.activeProfilePath
      ? ('打开项目档案: ' + state.activeProfilePath)
      : ('打开项目档案 (' + proj.key + '.umpp)');

    clearNode(chipsWrap);
    const folders = Array.isArray(state.workspaceFolders) ? state.workspaceFolders : [];
    if (folders.length === 0) {
      const hint = document.createElement('span');
      hint.className = 'um-muted';
      hint.textContent = '未关联文件夹';
      chipsWrap.appendChild(hint);
      return;
    }

    for (const f of folders) {
      const chip = document.createElement('span');
      chip.className = 'um-folder-chip';

      const openFolderBtn = document.createElement('button');
      openFolderBtn.type = 'button';
      openFolderBtn.className = 'um-chip-open';
      const tipParts = [f.physicalId || ''];
      if (f.absPath) tipParts.push(f.absPath);
      openFolderBtn.title = tipParts.filter(Boolean).join(String.fromCharCode(10));
      const icon = svgEl('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' });
      icon.appendChild(svgEl('path', { d: 'M1.5 3h4.3l1.2 1.5h7.5v8.5h-13V3zm1 1v8h11V5.5H6.5L5.3 4H2.5z' }));
      openFolderBtn.appendChild(icon);
      const lbl = document.createElement('span');
      lbl.className = 'um-chip-label';
      lbl.textContent = f.label || f.physicalId;
      openFolderBtn.appendChild(lbl);
      openFolderBtn.addEventListener('click', function () {
        post('openWorkspaceFolder', {
          physicalId: f.physicalId,
          absPath: f.absPath || '',
          label: f.label || ''
        });
      });

      const unlinkBtn = document.createElement('button');
      unlinkBtn.type = 'button';
      unlinkBtn.className = 'um-chip-unlink';
      unlinkBtn.title = '取消关联';
      unlinkBtn.setAttribute('aria-label', '取消关联');
      const closeIcon = svgEl('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' });
      closeIcon.appendChild(svgEl('path', { d: 'M8 7.3l3.6-3.7.7.7L8.7 8l3.6 3.6-.7.7L8 8.7l-3.6 3.6-.7-.7L7.3 8 3.7 4.4l.7-.7z' }));
      unlinkBtn.appendChild(closeIcon);
      unlinkBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        post('unlinkWorkspaceFolder', {
          projectId: state.activeProjectId || proj.id,
          projectKey: state.activeProjectKey,
          physicalId: f.physicalId
        });
      });

      chip.appendChild(openFolderBtn);
      chip.appendChild(unlinkBtn);
      chipsWrap.appendChild(chip);
    }
  }

  function renderClosureBar() {
    const bar = document.getElementById('wbClosureBar');
    const chipsWrap = document.getElementById('wbClosureChips');
    const initBtn = document.getElementById('btnWbInitClosure');
    const detailsWrap = document.getElementById('wbClosureDetails');
    const proj = activeProject();
    const folders = Array.isArray(state.workspaceFolders) ? state.workspaceFolders : [];
    const closures = Array.isArray(state.projectClosures) ? state.projectClosures : [];
    const firstLinkedDir = (folders.find(function (f) { return Boolean(f && f.absPath); }) || {}).absPath || '';

    clearNode(chipsWrap);
    clearNode(detailsWrap);

    if (!proj || (closures.length === 0 && !firstLinkedDir)) {
      bar.classList.add('hidden');
      initBtn.classList.add('hidden');
      detailsWrap.classList.add('hidden');
      state.expandedClosureKey = '';
      return;
    }

    bar.classList.remove('hidden');

    if (closures.length === 0) {
      const hint = document.createElement('span');
      hint.className = 'um-muted';
      hint.textContent = '未发现 .union/*.usv 闭包';
      chipsWrap.appendChild(hint);
      initBtn.classList.remove('hidden');
      detailsWrap.classList.add('hidden');
      state.expandedClosureKey = '';
      return;
    }

    initBtn.classList.add('hidden');
    let expandedClosure = null;

    for (const c of closures) {
      const key = (c.projectDir || '') + '::' + (c.plugin || '') + '::' + (c.viewPath || '');
      const isExpanded = state.expandedClosureKey === key;
      if (isExpanded) expandedClosure = c;

      const chipBtn = document.createElement('button');
      chipBtn.type = 'button';
      chipBtn.className = 'um-closure-chip' + (isExpanded ? ' active' : '');
      chipBtn.title = c.viewPath || c.projectDir || '';

      const ico = svgEl('svg', { class: 'um-ico um-ico-sm', viewBox: '0 0 16 16', fill: 'currentColor', 'aria-hidden': 'true' });
      ico.appendChild(svgEl('path', { 'fill-rule': 'evenodd', 'clip-rule': 'evenodd', d: ICON_PATHS['file-code'] || ICON_PATHS.package }));
      chipBtn.appendChild(ico);

      const text = document.createElement('span');
      text.textContent = (c.name || c.plugin || 'Closure') + ': ' + (c.writableCount || 0) + ' 可写 · ' + (c.readonlyCount || 0) + ' 只读引用';
      chipBtn.appendChild(text);

      chipBtn.addEventListener('click', function () {
        state.expandedClosureKey = state.expandedClosureKey === key ? '' : key;
        renderClosureBar();
      });

      chipsWrap.appendChild(chipBtn);
    }

    if (!expandedClosure) {
      detailsWrap.classList.add('hidden');
      return;
    }

    detailsWrap.classList.remove('hidden');

    const head = document.createElement('div');
    head.className = 'um-closure-detail-head';
    const meta = document.createElement('span');
    meta.className = 'um-muted';
    meta.textContent = (expandedClosure.name || expandedClosure.plugin) + ' · ' + (expandedClosure.viewPath || expandedClosure.projectDir);
    head.appendChild(meta);

    if (expandedClosure.viewPath) {
      const openUsvBtn = document.createElement('button');
      openUsvBtn.type = 'button';
      openUsvBtn.className = 'compact um-btn-ico';
      openUsvBtn.textContent = '打开 .usv';
      openUsvBtn.title = expandedClosure.viewPath;
      openUsvBtn.addEventListener('click', function () {
        post('openClosureFile', { absPath: expandedClosure.viewPath });
      });
      head.appendChild(openUsvBtn);
    }
    detailsWrap.appendChild(head);

    const list = document.createElement('div');
    list.className = 'um-closure-detail-list';
    const writableFiles = Array.isArray(expandedClosure.writableFiles) ? expandedClosure.writableFiles : [];
    const readonlyRefs = Array.isArray(expandedClosure.readonlyRefs) ? expandedClosure.readonlyRefs : [];

    function appendResourceItem(entry, isWritable) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'um-closure-item';
      btn.title = entry.absPath || entry.relPath || entry.label || '';

      const tag = document.createElement('span');
      tag.className = 'um-closure-tag ' + (isWritable ? 'writable' : 'readonly');
      tag.textContent = isWritable ? '可写' : '只读';
      btn.appendChild(tag);

      const lbl = document.createElement('span');
      lbl.className = 'um-closure-item-label';
      lbl.textContent = entry.label || entry.relPath || entry.absPath || '(unnamed)';
      btn.appendChild(lbl);

      btn.addEventListener('click', function () {
        const targetPath = entry.absPath || expandedClosure.viewPath || '';
        if (targetPath) {
          post('openClosureFile', { absPath: targetPath });
        }
      });
      list.appendChild(btn);
    }

    for (const wf of writableFiles) appendResourceItem(wf, true);
    for (const rr of readonlyRefs) appendResourceItem(rr, false);

    if (writableFiles.length === 0 && readonlyRefs.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'um-muted';
      empty.textContent = '当前闭包暂无可写文件或只读引用条目';
      list.appendChild(empty);
    }

    detailsWrap.appendChild(list);
  }

  function renderAll() {
    populateSelectOptions();
    renderProfileBar();
    renderClosureBar();
    renderKanban();
    renderListTab();
    renderCyclesTab();
    renderRoadmapTab();
    if (state.selectedIssueDetail) {
      renderIssueDetail(state.selectedIssueDetail);
    }
  }

  // Event listeners
  document.querySelectorAll('.um-tab-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      switchTab(btn.getAttribute('data-tab'));
    });
  });

  document.getElementById('wbProjectSelect').addEventListener('change', function (e) {
    if (e.target.value) {
      state.activeModuleFilter = '';
      post('selectProject', { projectKey: e.target.value });
    }
  });
  document.getElementById('btnWbRefresh').addEventListener('click', function () { post('refresh'); });
  document.getElementById('btnWbOpenProfile').addEventListener('click', function () {
    const proj = activeProject();
    post('openProfileFile', { projectId: state.activeProjectId || (proj ? proj.id : ''), projectKey: state.activeProjectKey });
  });
  document.getElementById('btnWbSyncProfile').addEventListener('click', function () {
    const proj = activeProject();
    post('syncProfileFile', { projectId: state.activeProjectId || (proj ? proj.id : ''), projectKey: state.activeProjectKey });
  });
  document.getElementById('btnWbLinkFolder').addEventListener('click', function () {
    const proj = activeProject();
    post('linkWorkspaceFolder', { projectId: state.activeProjectId || (proj ? proj.id : ''), projectKey: state.activeProjectKey });
  });
  document.getElementById('btnWbInitClosure').addEventListener('click', function () {
    const folders = Array.isArray(state.workspaceFolders) ? state.workspaceFolders : [];
    const firstDir = (folders.find(function (f) { return Boolean(f && f.absPath); }) || {}).absPath || '';
    post('initProjectClosure', { projectDir: firstDir, plugin: 'unimap' });
  });
  document.getElementById('btnWbNewProject').addEventListener('click', function () {
    document.getElementById('wbNewProjForm').classList.toggle('open');
  });
  document.getElementById('btnWbCancelProject').addEventListener('click', function () {
    document.getElementById('wbNewProjForm').classList.remove('open');
  });
  document.getElementById('btnWbConfirmProject').addEventListener('click', function () {
    const key = document.getElementById('wbNewProjKey').value.trim().toUpperCase();
    const name = document.getElementById('wbNewProjName').value.trim();
    const description = document.getElementById('wbNewProjDesc').value.trim();
    if (!key || !name) return;
    post('createProject', { key: key, name: name, description: description });
    document.getElementById('wbNewProjKey').value = '';
    document.getElementById('wbNewProjName').value = '';
    document.getElementById('wbNewProjDesc').value = '';
    document.getElementById('wbNewProjForm').classList.remove('open');
  });

  document.getElementById('kanbanCycleFilter').addEventListener('change', renderKanban);
  document.getElementById('kanbanTypeFilter').addEventListener('change', renderKanban);
  document.getElementById('kanbanSearchInput').addEventListener('input', renderKanban);
  document.getElementById('btnKanbanAddModule').addEventListener('click', function () {
    const form = document.getElementById('kanbanQuickModuleForm');
    const opened = form.classList.toggle('open');
    if (opened) document.getElementById('kanbanQuickModuleName').focus();
  });
  document.getElementById('btnCancelKanbanModule').addEventListener('click', function () {
    document.getElementById('kanbanQuickModuleName').value = '';
    document.getElementById('kanbanQuickModuleForm').classList.remove('open');
  });
  function submitKanbanQuickModule() {
    const name = document.getElementById('kanbanQuickModuleName').value.trim();
    if (!name) return;
    if (!state.activeProjectKey) {
      setBanner('请先创建或选择一个项目', true);
      return;
    }
    post('createModule', { name: name });
    document.getElementById('kanbanQuickModuleName').value = '';
    document.getElementById('kanbanQuickModuleForm').classList.remove('open');
  }
  document.getElementById('btnConfirmKanbanModule').addEventListener('click', submitKanbanQuickModule);
  document.getElementById('kanbanQuickModuleName').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      submitKanbanQuickModule();
    } else if (e.key === 'Escape') {
      document.getElementById('kanbanQuickModuleName').value = '';
      document.getElementById('kanbanQuickModuleForm').classList.remove('open');
    }
  });
  document.getElementById('btnKanbanNewIssue').addEventListener('click', function () {
    const form = document.getElementById('kanbanNewIssueForm');
    const opened = form.classList.toggle('open');
    if (opened) document.getElementById('kanbanNewTitle').focus();
  });
  document.getElementById('btnCancelKanbanIssue').addEventListener('click', function () {
    document.getElementById('kanbanNewIssueForm').classList.remove('open');
  });
  function submitKanbanNewIssue() {
    const title = document.getElementById('kanbanNewTitle').value.trim();
    if (!title) return;
    if (!state.activeProjectKey) {
      setBanner('请先创建或选择一个项目', true);
      return;
    }
    const rawState = document.getElementById('kanbanNewState').value.split('::');
    const priority = document.getElementById('kanbanNewPriority').value;
    const issueType = document.getElementById('kanbanNewType').value || 'task';
    const cycleFilter = document.getElementById('kanbanCycleFilter').value;
    post('createIssue', {
      projectKey: state.activeProjectKey,
      title: title,
      issueType: issueType,
      stateGroup: rawState[0] || undefined,
      stateName: rawState[1] || undefined,
      priority: priority,
      cycleId: cycleFilter || undefined,
      moduleId: state.activeModuleFilter || undefined
    });
    document.getElementById('kanbanNewTitle').value = '';
    document.getElementById('kanbanNewType').value = 'task';
    document.getElementById('kanbanNewIssueForm').classList.remove('open');
  }
  document.getElementById('btnConfirmKanbanIssue').addEventListener('click', submitKanbanNewIssue);
  document.getElementById('kanbanNewTitle').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      submitKanbanNewIssue();
    } else if (e.key === 'Escape') {
      document.getElementById('kanbanNewIssueForm').classList.remove('open');
    }
  });

  ['listFilterType', 'listFilterStateGroup', 'listFilterPriority', 'listFilterAssignee', 'listFilterCycle', 'listFilterModule'].forEach(function (id) {
    document.getElementById(id).addEventListener('change', renderListTab);
  });
  document.getElementById('listFilterSearch').addEventListener('input', renderListTab);
  document.getElementById('btnListResetFilter').addEventListener('click', function () {
    document.getElementById('listFilterType').value = '';
    document.getElementById('listFilterStateGroup').value = '';
    document.getElementById('listFilterPriority').value = '';
    document.getElementById('listFilterAssignee').value = '';
    document.getElementById('listFilterCycle').value = '';
    document.getElementById('listFilterModule').value = '';
    document.getElementById('listFilterSearch').value = '';
    renderListTab();
  });
  document.getElementById('chkSelectAllIssues').addEventListener('change', function (e) {
    if (e.target.checked) {
      for (const it of state.issues) state.selectedIds.add(it.identifier);
    } else {
      state.selectedIds.clear();
    }
    renderListTab();
  });
  document.getElementById('btnApplyBulkUpdate').addEventListener('click', function () {
    if (state.selectedIds.size === 0) return;
    const patch = {};
    const tp = document.getElementById('bulkTypeSelect').value;
    if (tp) patch.issueType = tp;
    const stRaw = document.getElementById('bulkStateSelect').value;
    if (stRaw) {
      const parts = stRaw.split('::');
      patch.stateGroup = parts[0];
      patch.stateName = parts[1];
    }
    const prio = document.getElementById('bulkPrioritySelect').value;
    if (prio) patch.priority = prio;
    const cy = document.getElementById('bulkCycleSelect').value;
    if (cy) patch.cycleId = cy;
    const mod = document.getElementById('bulkModuleSelect').value;
    if (mod) patch.moduleId = mod;
    post('bulkUpdateIssues', {
      issueIdsOrIdentifiers: Array.from(state.selectedIds),
      patch: patch
    });
    state.selectedIds.clear();
    updateBulkCount();
  });

  document.getElementById('btnCreateCycle').addEventListener('click', function () {
    const name = document.getElementById('cycleNameInput').value.trim();
    const goal = document.getElementById('cycleGoalInput').value.trim();
    const startDate = document.getElementById('cycleStartInput').value;
    const endDate = document.getElementById('cycleEndInput').value;
    if (!name || !startDate || !endDate) return;
    post('createCycle', { name: name, goal: goal, startDate: startDate, endDate: endDate });
    document.getElementById('cycleNameInput').value = '';
    document.getElementById('cycleGoalInput').value = '';
  });
  document.getElementById('btnLoadBlockingChain').addEventListener('click', function () {
    const id = document.getElementById('blockingIssueSelect').value;
    if (id) post('loadBlockingChain', { issueIdOrIdentifier: id });
  });

  document.getElementById('btnCreateModule').addEventListener('click', function () {
    const name = document.getElementById('modNameInput').value.trim();
    const startDate = document.getElementById('modStartInput').value || null;
    const targetDate = document.getElementById('modTargetInput').value || null;
    if (!name) return;
    post('createModule', { name: name, startDate: startDate, targetDate: targetDate });
    document.getElementById('modNameInput').value = '';
  });
  document.getElementById('btnCreateMilestone').addEventListener('click', function () {
    const name = document.getElementById('msNameInput').value.trim();
    const gateCriteria = document.getElementById('msGateInput').value.trim();
    const targetDate = document.getElementById('msTargetInput').value || null;
    if (!name) return;
    post('createMilestone', { name: name, gateCriteria: gateCriteria, targetDate: targetDate });
    document.getElementById('msNameInput').value = '';
    document.getElementById('msGateInput').value = '';
  });
  document.getElementById('btnBakeProduct').addEventListener('click', function () {
    const kind = document.getElementById('bakeKindSelect').value;
    post('bakeProduct', { kind: kind, cycleId: state.activeCycleId || undefined });
  });
  document.getElementById('btnPlaneConfigure').addEventListener('click', function () {
    const baseUrl = document.getElementById('planeBaseUrlInput').value.trim();
    const workspaceSlug = document.getElementById('planeWorkspaceInput').value.trim();
    const apiToken = document.getElementById('planeTokenInput').value.trim();
    const webhookSecret = document.getElementById('planeWebhookSecretInput').value.trim();
    if (!baseUrl || !workspaceSlug || !apiToken) return;
    post('planeConfigure', { baseUrl: baseUrl, workspaceSlug: workspaceSlug, apiToken: apiToken, webhookSecret: webhookSecret || undefined });
  });
  document.getElementById('btnPlaneCheckStatus').addEventListener('click', function () { post('planeStatus'); });
  document.getElementById('btnPlaneSync').addEventListener('click', function () {
    post('planeSync', { direction: document.getElementById('planeSyncDirSelect').value });
  });

  // Detail Drawer listeners
  document.getElementById('btnDetailClose').addEventListener('click', function () {
    state.selectedIssueDetail = null;
    document.getElementById('issueDetailDrawer').classList.remove('open');
    post('closeIssueDetail');
  });
  document.getElementById('detailAssigneePicker').addEventListener('change', function (e) {
    const val = e.target.value;
    if (!val) return;
    const input = document.getElementById('detailAssigneesInput');
    const cur = input.value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (!cur.includes(val)) cur.push(val);
    input.value = cur.join(', ');
    e.target.value = '';
  });
  document.getElementById('btnDetailSave').addEventListener('click', function () {
    if (!state.selectedIssueDetail || !state.selectedIssueDetail.issue) return;
    const it = state.selectedIssueDetail.issue;
    const stParts = document.getElementById('detailStateSelect').value.split('::');
    const ptsRaw = document.getElementById('detailPointsInput').value.trim();
    const labels = document.getElementById('detailLabelsInput').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    const assignees = document.getElementById('detailAssigneesInput').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    post('updateIssue', {
      idOrIdentifier: it.identifier,
      patch: {
        title: document.getElementById('detailTitleInput').value.trim(),
        issueType: document.getElementById('detailTypeSelect').value || 'task',
        stateGroup: stParts[0],
        stateName: stParts[1],
        priority: document.getElementById('detailPrioritySelect').value,
        estimatePoints: ptsRaw === '' ? null : Number(ptsRaw),
        parentIssueId: document.getElementById('detailParentSelect').value || null,
        startDate: document.getElementById('detailStartDateInput').value || null,
        dueDate: document.getElementById('detailDueDateInput').value || null,
        cycleId: document.getElementById('detailCycleSelect').value || null,
        moduleId: document.getElementById('detailModuleSelect').value || null,
        milestoneId: document.getElementById('detailMilestoneSelect').value || null,
        labels: labels,
        assigneeRefs: assignees,
        descriptionMd: document.getElementById('detailDescriptionInput').value
      }
    });
  });
  document.getElementById('btnDetailDelete').addEventListener('click', function () {
    if (!state.selectedIssueDetail || !state.selectedIssueDetail.issue) return;
    const id = state.selectedIssueDetail.issue.identifier;
    state.selectedIssueDetail = null;
    document.getElementById('issueDetailDrawer').classList.remove('open');
    post('deleteIssue', { idOrIdentifier: id });
  });
  document.getElementById('btnDispatchAgent').addEventListener('click', function () {
    if (!state.selectedIssueDetail || !state.selectedIssueDetail.issue) return;
    post('dispatchAgent', {
      issueIdOrIdentifier: state.selectedIssueDetail.issue.identifier,
      agentRef: document.getElementById('detailAgentSelect').value || undefined,
      instructions: document.getElementById('detailAgentInstructions').value.trim() || undefined
    });
  });
  document.getElementById('btnAddLink').addEventListener('click', function () {
    if (!state.selectedIssueDetail || !state.selectedIssueDetail.issue) return;
    const dst = document.getElementById('detailLinkTarget').value.trim();
    if (!dst) return;
    post('addLink', {
      issueIdOrIdentifier: state.selectedIssueDetail.issue.identifier,
      srcIdOrAlias: state.selectedIssueDetail.issue.identifier,
      dstIdOrAlias: dst,
      relType: document.getElementById('detailLinkRelType').value
    });
    document.getElementById('detailLinkTarget').value = '';
  });
  document.getElementById('btnAddComment').addEventListener('click', function () {
    if (!state.selectedIssueDetail || !state.selectedIssueDetail.issue) return;
    const bodyMd = document.getElementById('detailCommentInput').value.trim();
    if (!bodyMd) return;
    post('addComment', {
      issueIdOrIdentifier: state.selectedIssueDetail.issue.identifier,
      bodyMd: bodyMd
    });
    document.getElementById('detailCommentInput').value = '';
  });

  window.addEventListener('message', function (event) {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'state') {
      const connEl = document.getElementById('wbConnStatus');
      connEl.textContent = msg.connected ? 'Online' : 'Offline';
      connEl.className = 'um-status ' + (msg.connected ? 'ok' : 'err');
      connEl.title = msg.serverUrl || '';

      const planeEl = document.getElementById('wbPlaneBadge');
      if (msg.planeStatus && msg.planeStatus.configured) {
        planeEl.textContent = 'Plane';
        planeEl.title = msg.planeStatus.online === false ? 'Plane bridge offline' : 'Plane bridge connected';
        planeEl.className = 'um-status ' + (msg.planeStatus.online === false ? 'warn' : 'ok');
      } else {
        planeEl.textContent = 'Plane';
        planeEl.title = 'Local mode';
        planeEl.className = 'um-status hidden';
      }

      if (msg.error) setBanner(msg.error, true);
      else setBanner('', false);

      if (msg.tab) switchTab(msg.tab);
      state.projects = Array.isArray(msg.projects) ? msg.projects : [];
      state.activeProjectKey = msg.activeProjectKey || '';
      const activeProj = state.projects.find(function (p) { return p.key === state.activeProjectKey; }) || null;
      state.activeProjectId = msg.activeProjectId || (activeProj ? activeProj.id : '');
      state.activeProfile = msg.activeProfile || null;
      state.activeProfilePath = msg.activeProfilePath || '';
      state.workspaceFolders = Array.isArray(msg.workspaceFolders) ? msg.workspaceFolders : [];
      state.projectClosures = Array.isArray(msg.projectClosures) ? msg.projectClosures : [];
      state.issues = Array.isArray(msg.issues) ? msg.issues : [];
      state.cycles = Array.isArray(msg.cycles) ? msg.cycles : [];
      state.activeCycleId = msg.activeCycleId || '';
      state.burndown = msg.burndown || null;
      state.modules = Array.isArray(msg.modules) ? msg.modules : [];
      state.moduleSummaries = msg.moduleSummaries || {};
      state.milestones = Array.isArray(msg.milestones) ? msg.milestones : [];
      state.agentOptions = Array.isArray(msg.agentOptions) ? msg.agentOptions : [];
      state.planeStatus = msg.planeStatus || null;
      if (msg.selectedIssueDetail !== undefined) {
        state.selectedIssueDetail = msg.selectedIssueDetail;
      }
      renderAll();
    } else if (msg.type === 'issueDetail') {
      renderIssueDetail(msg.detail);
    } else if (msg.type === 'burndown') {
      state.activeCycleId = msg.cycleId || state.activeCycleId;
      state.burndown = msg.burndown || null;
      renderBurndownChart(state.burndown);
    } else if (msg.type === 'blockingChain') {
      const pane = document.getElementById('blockingChainPane');
      clearNode(pane);
      const chain = msg.chain;
      if (!chain) {
        pane.textContent = 'No blocking data.';
        return;
      }
      pane.className = '';
      const up = (chain.upstreamBlockers || []).map(function (n) { return n.label || n.id; }).join(', ') || 'none';
      const down = (chain.downstreamBlocked || []).map(function (n) { return n.label || n.id; }).join(', ') || 'none';
      const upEl = document.createElement('div');
      upEl.textContent = 'Blocked by: ' + up;
      const downEl = document.createElement('div');
      downEl.textContent = 'Blocks: ' + down;
      pane.appendChild(upEl);
      pane.appendChild(downEl);
      if (chain.hasCycle) {
        const cyc = document.createElement('div');
        cyc.style.color = 'var(--warn-fg)';
        cyc.textContent = 'Circular dependency detected';
        pane.appendChild(cyc);
      }
    } else if (msg.type === 'bakeResult') {
      const bakeBox = document.getElementById('bakeResultBox');
      bakeBox.textContent = msg.message || '';
      bakeBox.title = Array.isArray(msg.paths) ? msg.paths.join(String.fromCharCode(10)) : '';
      if (msg.message) setBanner(msg.message, false);
    } else if (msg.type === 'planeStatus') {
      state.planeStatus = msg.status || null;
      renderRoadmapTab();
      if (msg.message) setBanner(msg.message, false);
    } else if (msg.type === 'planeSyncResult' || msg.type === 'notice') {
      if (msg.message) setBanner(msg.message, false);
    } else if (msg.type === 'error') {
      setBanner(msg.message || 'Unknown error', true);
    }
  });

  post('ready');
})();
</script>
</body>
</html>`
}
