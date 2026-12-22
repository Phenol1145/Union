import { buildWebviewCsp, escapeHtml } from './labHelpers'
import { ICON_PATHS, svgIcon } from './icons'

/**
 * Build the UniLab 3-Tab Workbench Webview HTML (`traces`, `analytics`, `notebook`).
 * - Strict CSP with per-render cryptographic nonce
 * - Zero inline on* attributes
 * - DOM-only dynamic rendering + sanitized text/html preview (never injects raw scripts)
 * - Zero colored Unicode emojis
 */
export function buildWorkbenchHtml(
    nonce: string,
    cspSource = "'self'",
    initialTitle = 'UniLab Workbench',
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
    --fg: var(--vscode-editor-foreground, var(--vscode-foreground));
    --muted: var(--vscode-descriptionForeground);
    --border: var(--vscode-panel-border, var(--vscode-widget-border));
    --sidebar-bg: var(--vscode-sideBar-background);
    --hover-bg: var(--vscode-list-hoverBackground);
    --sel-bg: var(--vscode-list-activeSelectionBackground);
    --sel-fg: var(--vscode-list-activeSelectionForeground);
    --ok-fg: var(--vscode-testing-iconPassed, var(--vscode-charts-green));
    --err-fg: var(--vscode-errorForeground);
    --chart-accent: var(--vscode-charts-blue);
    --chart-line: var(--vscode-charts-purple);
    --chart-pos: var(--vscode-charts-green, var(--vscode-gitDecoration-addedResourceForeground));
    --chart-neg: var(--vscode-charts-red, var(--vscode-gitDecoration-deletedResourceForeground));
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
  [hidden] { display: none !important; }
  .ul-app { display: flex; flex-direction: column; height: 100vh; width: 100vw; }

  /* L1: page header */
  .ul-topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .ul-brand { display: flex; align-items: center; gap: 8px; }
  .ul-title { font-size: 14px; font-weight: 600; color: var(--vscode-foreground); }
  .ul-status { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--muted); }
  .ul-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); }
  .ul-status.ok .ul-dot { background: var(--ok-fg); }
  .ul-status.err .ul-dot { background: var(--err-fg); }
  .ul-tabs { display: flex; align-items: center; gap: 4px; }
  .ul-tab-btn {
    padding: 4px 12px;
    border: none;
    border-bottom: 2px solid transparent;
    border-radius: 0;
    background: transparent;
    color: var(--muted);
    font-size: 13px;
  }
  .ul-tab-btn:hover { color: var(--vscode-foreground); background: transparent; }
  .ul-tab-btn.active { color: var(--vscode-foreground); border-bottom-color: var(--vscode-focusBorder); }
  .ul-top-actions { display: flex; align-items: center; gap: 4px; }
  .ul-banner {
    padding: 4px 16px;
    font-size: 12px;
    border-bottom: 1px solid var(--border);
    display: none;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ul-banner.show { display: block; }
  .ul-banner.error { color: var(--err-fg); }
  .ul-banner.info { color: var(--muted); }

  button, input, select, textarea { font-family: inherit; font-size: 12px; }
  button {
    cursor: pointer;
    border: 1px solid transparent;
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    padding: 4px 8px;
    border-radius: 2px;
  }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button:focus-visible, select:focus-visible, input:focus-visible, textarea:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: 0;
  }
  button:disabled { opacity: .5; cursor: default; }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button.primary:hover { background: var(--vscode-button-hoverBackground); }
  button.compact { padding: 2px 8px; font-size: 12px; }
  button.ghost { background: transparent; color: var(--vscode-foreground); }
  button.ghost:hover { background: var(--vscode-toolbar-hoverBackground); }
  button.danger { color: var(--err-fg); }
  input, select, textarea {
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 2px;
    padding: 4px 8px;
  }
  .ul-mono { font-family: var(--vscode-editor-font-family); font-size: 12px; }
  .ul-muted { color: var(--muted); }
  .ul-small { font-size: 12px; }
  .ul-pill { display: inline-block; font-size: 12px; }
  .ul-pill.ok { color: var(--muted); }
  .ul-pill.err { color: var(--err-fg); }
  .ul-spacer { flex: 1 1 auto; }

  .ul-main { flex: 1 1 auto; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
  .ul-tab-pane { display: none; flex: 1 1 auto; min-height: 0; overflow: hidden; }
  .ul-tab-pane.active { display: flex; flex-direction: column; }
  .ul-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .ul-check-label { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--muted); cursor: pointer; }
  .ul-w-agent { width: 140px; }
  .ul-w-search { min-width: 180px; flex: 1 1 180px; }
  .ul-w-select { min-width: 200px; }
  .ul-w-session { min-width: 140px; }

  /* Traces split */
  .ul-split {
    display: grid;
    grid-template-columns: minmax(0, 1.35fr) minmax(320px, 0.9fr);
    flex: 1 1 auto;
    min-height: 0;
  }
  .ul-scroll-pane { overflow: auto; padding: 12px 16px; min-height: 0; }
  .ul-detail-pane {
    border-left: 1px solid var(--border);
    overflow: auto;
    padding: 12px 16px;
    min-height: 0;
  }
  table.ul-table { width: 100%; border-collapse: collapse; font-size: 13px; }
  table.ul-table th, table.ul-table td {
    text-align: left;
    padding: 4px 8px;
    vertical-align: top;
  }
  table.ul-table td { border-bottom: 1px solid var(--vscode-tree-tableColumnsBorder, transparent); }
  table.ul-table th {
    position: sticky;
    top: 0;
    background: var(--bg);
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: .04em;
    user-select: none;
  }
  table.ul-table th.sortable { cursor: pointer; }
  table.ul-table th.sortable:hover { color: var(--vscode-foreground); }
  table.ul-table td.ul-trunc { max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  table.ul-table tr.ul-row { cursor: pointer; }
  table.ul-table tr.ul-row:hover { background: var(--hover-bg); }
  table.ul-table tr.ul-row.selected { background: var(--sel-bg); color: var(--sel-fg); }

  /* L2 section label */
  .ul-box { margin-bottom: 16px; }
  .ul-box-title {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: .04em;
    color: var(--muted);
    margin-bottom: 8px;
  }
  .ul-detail-head { font-size: 13px; font-weight: 600; margin-bottom: 4px; }
  .ul-detail-meta { font-size: 12px; color: var(--muted); margin-bottom: 16px; }
  details.ul-details { font-size: 12px; color: var(--muted); margin-bottom: 16px; }
  details.ul-details summary { cursor: pointer; }
  pre.ul-pre {
    margin: 0;
    white-space: pre-wrap;
    word-break: break-word;
    font-family: var(--vscode-editor-font-family);
    font-size: 12px;
    max-height: 240px;
    overflow: auto;
    padding: 8px;
    background: var(--vscode-textCodeBlock-background);
    border-radius: 2px;
  }
  .ul-rich-img {
    max-width: 100%;
    height: auto;
    border-radius: 2px;
    background: var(--vscode-editor-background);
  }

  /* Analytics */
  .ul-kpi-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(100px, 1fr));
    gap: 16px;
    margin-bottom: 24px;
  }
  .ul-kpi-label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
  .ul-kpi-value { font-size: 15px; font-weight: 600; margin-top: 4px; }
  .ul-charts-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-bottom: 24px; }
  .ul-chart-card { min-width: 0; }
  .ul-chart-card.wide { grid-column: 1 / -1; }
  .ul-chart-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
    flex-wrap: wrap;
  }
  .ul-chart-head .ul-box-title { margin-bottom: 0; }
  .ul-chart-meta { display: inline-flex; align-items: center; gap: 12px; font-size: 12px; color: var(--muted); }
  .ul-legend { display: inline-flex; align-items: center; gap: 8px; }
  .ul-legend-item { display: inline-flex; align-items: center; gap: 4px; }
  .ul-swatch { width: 8px; height: 8px; border-radius: 1px; display: inline-block; }
  .ul-swatch.pos { background: var(--chart-pos); }
  .ul-swatch.neg { background: var(--chart-neg); }
  .ul-svg-chart { width: 100%; height: auto; display: block; color: var(--fg); }

  /* Notebook + Kernel Manager + Variable Inspector */
  .ul-w-kernel { min-width: 170px; max-width: 240px; }
  .ul-kernel-badges { display: inline-flex; align-items: center; gap: 4px; }
  .ul-kbadge {
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 2px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
  }
  .ul-kbadge.muted {
    background: transparent;
    border: 1px solid var(--border);
    color: var(--muted);
  }
  .ul-kbadge.lang {
    background: transparent;
    border: 1px solid var(--border);
    color: var(--fg);
    font-family: var(--vscode-editor-font-family);
    text-transform: lowercase;
  }
  .ul-kbadge.disabled {
    background: transparent;
    border: 1px solid var(--err-fg);
    color: var(--err-fg);
  }
  .ul-kernel-drawer {
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .ul-kernel-list { display: flex; flex-direction: column; gap: 4px; }
  .ul-kernel-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 8px;
    border-radius: 2px;
  }
  .ul-kernel-row:hover { background: var(--hover-bg); }
  .ul-kernel-row.disabled .ul-kernel-name { color: var(--muted); text-decoration: line-through; }
  .ul-kernel-row-main { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
  .ul-kernel-row-actions { display: flex; align-items: center; gap: 4px; opacity: 0; flex-shrink: 0; }
  .ul-kernel-row:hover .ul-kernel-row-actions,
  .ul-kernel-row:focus-within .ul-kernel-row-actions { opacity: 1; }
  .ul-kernel-form {
    display: grid;
    grid-template-columns: repeat(3, minmax(120px, 1fr));
    gap: 8px;
    align-items: center;
  }
  .ul-kernel-checks {
    grid-column: 1 / -1;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
  }
  .ul-nb-split {
    display: grid;
    grid-template-columns: minmax(0, 1.5fr) minmax(280px, 0.75fr);
    flex: 1 1 auto;
    min-height: 0;
  }
  .ul-inline-form {
    display: none;
    align-items: center;
    gap: 8px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--border);
  }
  .ul-inline-form.show { display: flex; }
  #notebookCellsPane {
    padding: 0;
  }
  .nb-empty-pad {
    padding: 12px 16px;
  }
  .nb-cells {
    display: flex;
    flex-direction: column;
    gap: 0;
  }
  .ul-cell, .nb-cell {
    margin: 0;
    padding: 6px 10px;
    border: none;
    border-bottom: 1px solid var(--border);
    border-left: 2px solid transparent;
    border-radius: 0;
    overflow: hidden;
  }
  .ul-cell:focus-within, .nb-cell:focus-within, .nb-cell.active {
    border-left: 2px solid var(--vscode-focusBorder);
  }
  .ul-cell-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 0 4px 0;
    min-height: 22px;
  }
  .ul-cell-actions { display: flex; align-items: center; gap: 4px; }
  .ul-cell-actions .ul-reveal { visibility: hidden; }
  .ul-cell:hover .ul-cell-actions .ul-reveal,
  .ul-cell:focus-within .ul-cell-actions .ul-reveal { visibility: visible; }
  .ul-cell-editor {
    width: 100%;
    min-height: 44px;
    border: none;
    border-radius: 0;
    resize: vertical;
    padding: 4px 6px;
    font-family: var(--vscode-editor-font-family);
    font-size: var(--vscode-editor-font-size, 13px);
    line-height: 1.4;
  }
  .ul-cell-outputs {
    border-top: 1px solid var(--border);
    margin-top: 4px;
    padding: 4px 0 0 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .ul-cell-outputs pre.ul-pre {
    padding: 4px 6px;
  }
  .ul-out-stderr { color: var(--err-fg); }
  .ul-out-err { color: var(--err-fg); border-left: 2px solid var(--err-fg); padding-left: 8px; }
  .ul-var-controls { display: flex; flex-direction: column; gap: 8px; margin-bottom: 8px; }
  .ul-var-btns { display: flex; flex-wrap: wrap; gap: 4px; }
  .ul-var-meta { margin-bottom: 12px; }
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
    gap: 5px;
  }
</style>
</head>
<body>
<div class="ul-app">
  <header class="ul-topbar">
    <div class="ul-brand">
      <span class="ul-title">UniLab</span>
      <span id="wbServerPill" class="ul-status"><span class="ul-dot"></span><span id="wbServerText">Connecting</span></span>
    </div>
    <nav class="ul-tabs" aria-label="UniLab Workbench Tabs">
      <button id="tabBtnTraces" class="ul-tab-btn ul-btn-ico active" type="button" data-tab="traces">${svgIcon('traces')}<span>Traces</span></button>
      <button id="tabBtnAnalytics" class="ul-tab-btn ul-btn-ico" type="button" data-tab="analytics">${svgIcon('analytics')}<span>Analytics</span></button>
      <button id="tabBtnNotebook" class="ul-tab-btn ul-btn-ico" type="button" data-tab="notebook">${svgIcon('notebook')}<span>Notebook</span></button>
    </nav>
    <div class="ul-top-actions">
      <button id="btnWbRefresh" class="ghost ul-btn-ico" type="button" title="Refresh all">${svgIcon('refresh', 'ul-ico-sm')}<span>Refresh</span></button>
    </div>
  </header>

  <div id="wbBanner" class="ul-banner"></div>

  <main class="ul-main">
    <!-- TAB 1: TRACES -->
    <section id="paneTraces" class="ul-tab-pane active" data-tab-pane="traces">
      <div class="ul-toolbar">
        <select id="filterSource" aria-label="Filter by source">
          <option value="">All sources</option>
          <option value="ptc">ptc</option>
          <option value="agent_tool">agent_tool</option>
          <option value="mcp">mcp</option>
          <option value="notebook">notebook</option>
        </select>
        <select id="filterOk" aria-label="Filter by status">
          <option value="">All status</option>
          <option value="true">OK</option>
          <option value="false">Error</option>
        </select>
        <input id="filterAgent" class="ul-w-agent" type="text" placeholder="Agent" aria-label="Filter by agent" />
        <input id="filterSearch" class="ul-w-search" type="text" placeholder="Search" title="Search tool name, code and output" aria-label="Search traces" />
        <button id="btnTracesApply" class="primary ul-btn-ico" type="button">${svgIcon('filter', 'ul-ico-sm')}<span>Filter</span></button>
        <button id="btnTracesResetFilter" class="ghost" type="button" title="Reset filters">Reset</button>
        <span class="ul-spacer"></span>
        <span id="tracesCountLabel" class="ul-muted ul-small" title="Shown / total traces">0</span>
        <label class="ul-check-label" title="Auto-refresh on live trace events">
          <input id="autoRefreshToggle" type="checkbox" checked />
          <span>Live</span>
        </label>
        <button id="btnTracesExport" class="ghost ul-btn-ico" type="button" title="Export traces as .ipynb">${svgIcon('export', 'ul-ico-sm')}<span>Export</span></button>
        <button id="btnTracesClear" class="ghost danger ul-btn-ico" type="button" title="Clear traces matching filters">${svgIcon('clear', 'ul-ico-sm')}<span>Clear</span></button>
      </div>

      <div class="ul-split">
        <div class="ul-scroll-pane">
          <table class="ul-table" id="tracesTable">
            <thead>
              <tr>
                <th class="sortable" data-sort="timestamp">Time</th>
                <th class="sortable" data-sort="source">Source</th>
                <th class="sortable" data-sort="toolName">Tool</th>
                <th class="sortable" data-sort="agentName">Agent</th>
                <th class="sortable" data-sort="durationMs">Duration</th>
                <th class="sortable" data-sort="ok">Status</th>
              </tr>
            </thead>
            <tbody id="tracesTbody"></tbody>
          </table>
        </div>
        <aside class="ul-detail-pane" id="traceInspector">
          <div class="ul-box-title">Details</div>
          <div id="traceInspectorBody" class="ul-muted ul-small">Select a trace to inspect.</div>
        </aside>
      </div>
    </section>

    <!-- TAB 2: ANALYTICS -->
    <section id="paneAnalytics" class="ul-tab-pane" data-tab-pane="analytics">
      <div class="ul-toolbar">
        <span class="ul-muted ul-small" title="Aggregated across traces matching the current Traces filters">Uses current trace filters</span>
        <span class="ul-spacer"></span>
        <button id="btnAnalyticsRefresh" class="primary ul-btn-ico" type="button">${svgIcon('refresh', 'ul-ico-sm')}<span>Refresh</span></button>
      </div>
      <div class="ul-scroll-pane">
        <div class="ul-kpi-grid">
          <div><div class="ul-kpi-label">Calls</div><div id="kpiTotalCalls" class="ul-kpi-value">0</div></div>
          <div><div class="ul-kpi-label">Success</div><div id="kpiSuccessRate" class="ul-kpi-value">0.0%</div></div>
          <div><div class="ul-kpi-label">Avg</div><div id="kpiAvgDuration" class="ul-kpi-value">-</div></div>
          <div><div class="ul-kpi-label">p50</div><div id="kpiP50Duration" class="ul-kpi-value">-</div></div>
          <div><div class="ul-kpi-label">p95</div><div id="kpiP95Duration" class="ul-kpi-value">-</div></div>
        </div>

        <div class="ul-charts-grid">
          <div class="ul-chart-card wide">
            <div class="ul-chart-head">
              <div class="ul-box-title">修改总量 (增量 / 减量)</div>
              <div class="ul-chart-meta">
                <span class="ul-legend">
                  <span class="ul-legend-item"><span class="ul-swatch pos"></span><span>新增</span></span>
                  <span class="ul-legend-item"><span class="ul-swatch neg"></span><span>删减</span></span>
                </span>
                <span id="divergingTotals" class="ul-mono">+0 / -0</span>
                <select id="divergingDaysSelect" aria-label="修改总量时间范围">
                  <option value="7">7 天</option>
                  <option value="14" selected>14 天</option>
                  <option value="30">30 天</option>
                </select>
              </div>
            </div>
            <div id="analyticsDivergingChart"><svg class="ul-svg-chart" viewBox="0 0 600 200" role="img" aria-label="Modification volume diverging bar chart"></svg></div>
          </div>
          <div class="ul-chart-card wide">
            <div class="ul-box-title">Calls over time</div>
            <div id="chartTimeSeries"><svg class="ul-svg-chart" viewBox="0 0 560 160" role="img" aria-label="Time-series call volume"></svg></div>
          </div>
          <div class="ul-chart-card">
            <div class="ul-box-title" title="Call count and average latency">Top tools</div>
            <div id="chartByTool"><svg class="ul-svg-chart" viewBox="0 0 440 120" role="img" aria-label="Top tools breakdown"></svg></div>
          </div>
          <div class="ul-chart-card">
            <div class="ul-box-title">Agents</div>
            <div id="chartByAgent"><svg class="ul-svg-chart" viewBox="0 0 440 120" role="img" aria-label="Agent breakdown"></svg></div>
          </div>
          <div class="ul-chart-card wide">
            <div class="ul-box-title">Sources</div>
            <div id="chartBySource"><svg class="ul-svg-chart" viewBox="0 0 440 90" role="img" aria-label="Source breakdown"></svg></div>
          </div>
        </div>

        <div class="ul-charts-grid">
          <div class="ul-chart-card">
            <div class="ul-box-title">Slowest calls</div>
            <table class="ul-table">
              <thead><tr><th>Tool</th><th>Source</th><th>Duration</th><th>Status</th></tr></thead>
              <tbody id="slowestCallsTbody"></tbody>
            </table>
          </div>
          <div class="ul-chart-card">
            <div class="ul-box-title">Recent errors</div>
            <table class="ul-table">
              <thead><tr><th>Time</th><th>Tool</th><th>Error</th></tr></thead>
              <tbody id="recentErrorsTbody"></tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <!-- TAB 3: NOTEBOOK + VARIABLE INSPECTOR -->
    <section id="paneNotebook" class="ul-tab-pane" data-tab-pane="notebook">
      <div class="ul-toolbar">
        <select id="notebookSelect" class="ul-w-select" aria-label="Select notebook">
          <option value="">Select notebook</option>
        </select>
        <button id="btnNewNotebook" class="ghost ul-btn-ico" type="button" title="Create a new .ipynb notebook">${svgIcon('add', 'ul-ico-sm')}<span>New</span></button>
        <select id="nbKernelSelect" class="ul-w-kernel" aria-label="Select kernel">
          <option value="python-default">Python 3 (Union IPython) [python]</option>
          <option value="python-sandbox">Python 3 (无状态沙箱) [python]</option>
          <option value="bash-default">Bash (Shell Kernel) [bash]</option>
          <option value="node-default">Node.js (JS/TS Kernel) [node]</option>
        </select>
        <span id="nbKernelBadges" class="ul-kernel-badges"></span>
        <button id="btnManageKernels" class="ghost ul-btn-ico" type="button" title="管理自定义 Kernel">${svgIcon('kernel', 'ul-ico-sm')}<span>管理 Kernel</span></button>
        <select id="nbLanguageSelect" aria-label="Default execution language">
          <option value="python">Python</option>
          <option value="node">Node</option>
          <option value="bash">Bash</option>
        </select>
        <select id="nbSessionSelect" class="ul-w-session" aria-label="Execution session">
          <option value="unilab-default">unilab-default</option>
        </select>
        <button id="btnAddCodeCell" class="ghost ul-btn-ico" type="button" title="Add code cell">${svgIcon('add', 'ul-ico-sm')}<span>Code</span></button>
        <button id="btnAddMdCell" class="ghost ul-btn-ico" type="button" title="Add markdown cell">${svgIcon('add', 'ul-ico-sm')}<span>Markdown</span></button>
        <span class="ul-spacer"></span>
        <span id="nbDirtyBadge" class="ul-muted ul-small"></span>
        <button id="btnSaveNotebook" class="primary ul-btn-ico" type="button">${svgIcon('save', 'ul-ico-sm')}<span>Save</span></button>
      </div>

      <div id="newNotebookForm" class="ul-inline-form">
        <input id="newNotebookPathInput" class="ul-w-select" type="text" placeholder="notebooks/experiment-1.ipynb" aria-label="New notebook path" />
        <button id="btnConfirmNewNotebook" class="compact" type="button">Create</button>
        <button id="btnCancelNewNotebook" class="compact ghost" type="button">Cancel</button>
      </div>

      <div id="kernelManagerDrawer" class="ul-kernel-drawer" hidden>
        <div class="ul-chart-head">
          <div class="ul-box-title">Kernel 管理</div>
          <button id="btnKernelClose" class="compact ghost" type="button">收起</button>
        </div>
        <div id="kernelList" class="ul-kernel-list"></div>
        <div id="kernelForm" class="ul-kernel-form">
          <input id="kfId" type="text" placeholder="id (e.g. py-ml)" aria-label="Kernel ID" />
          <input id="kfName" type="text" placeholder="显示名称" aria-label="Kernel Name" />
          <select id="kfLang" aria-label="Kernel Language">
            <option value="python">python</option>
            <option value="bash">bash</option>
            <option value="node">node</option>
            <option value="r">r</option>
            <option value="julia">julia</option>
          </select>
          <input id="kfCommand" type="text" placeholder="命令 (e.g. python3 / /bin/bash / node)" aria-label="Kernel Command" />
          <input id="kfArgs" type="text" placeholder="参数 (逗号或空格分隔)" aria-label="Kernel Args" />
          <input id="kfCwd" type="text" placeholder="工作目录 (可选)" aria-label="Kernel Working Directory" />
          <div class="ul-kernel-checks">
            <label class="ul-check-label"><input id="kfEnabled" type="checkbox" checked /><span>启用</span></label>
            <label class="ul-check-label"><input id="kfPersistent" type="checkbox" checked /><span>保持会话</span></label>
            <label class="ul-check-label"><input id="kfAllowBash" type="checkbox" checked /><span>允许 Bash</span></label>
            <label class="ul-check-label"><input id="kfAllowNetwork" type="checkbox" checked /><span>允许网络</span></label>
            <label class="ul-check-label"><input id="kfAllowFileWrite" type="checkbox" checked /><span>允许写文件</span></label>
            <span class="ul-spacer"></span>
            <button id="btnKernelSave" class="compact" type="button">保存 Kernel</button>
            <button id="btnKernelReset" class="compact ghost" type="button">重置</button>
          </div>
        </div>
      </div>

      <div class="ul-nb-split">
        <div class="ul-scroll-pane" id="notebookCellsPane">
          <div class="ul-muted ul-small">Select or create a notebook.</div>
        </div>

        <aside class="ul-detail-pane" id="varInspectorPane">
          <div class="ul-box-title">Variables</div>
          <div class="ul-var-controls">
            <select id="varSessionSelect" aria-label="Variable inspector session"></select>
            <div class="ul-var-btns">
              <button id="btnInspectVars" class="compact ul-btn-ico" type="button" title="Reload variables">${svgIcon('inspect', 'ul-ico-sm')}<span>Inspect</span></button>
              <button id="btnResetSession" class="compact ghost ul-btn-ico" type="button" title="Reset this session">${svgIcon('reset', 'ul-ico-sm')}<span>Reset</span></button>
              <button id="btnCloseSession" class="compact ghost danger ul-btn-ico" type="button" title="Close this session">${svgIcon('close', 'ul-ico-sm')}<span>Close</span></button>
            </div>
          </div>
          <div id="varSessionMeta" class="ul-muted ul-small ul-var-meta">No session selected</div>
          <table class="ul-table">
            <thead><tr><th>Name</th><th>Type</th><th>Preview</th></tr></thead>
            <tbody id="varsTbody"></tbody>
          </table>
        </aside>
      </div>
    </section>
  </main>
</div>

<script nonce="${safeNonce}">
(function () {
  const vscode = acquireVsCodeApi();

  const state = {
    activeTab: 'traces',
    autoRefresh: true,
    traces: [],
    totalTraces: 0,
    selectedTraceId: null,
    sortBy: 'timestamp',
    sortDir: 'desc',
    analytics: null,
    changeSeries: null,
    changeSeriesDays: 14,
    notebooks: [],
    currentRelPath: '',
    currentNotebook: null,
    dirty: false,
    sessions: [],
    activeSessionId: 'unilab-default',
    kernels: [],
    activeKernelId: 'python-default',
    variables: [],
    language: 'python',
    runningCellIndex: null
  };

  function post(type, payload) {
    vscode.postMessage(Object.assign({ type: type }, payload || {}));
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function setBanner(text, isError) {
    const el = document.getElementById('wbBanner');
    if (!text) {
      el.className = 'ul-banner';
      el.textContent = '';
      return;
    }
    el.className = 'ul-banner show ' + (isError ? 'error' : 'info');
    el.textContent = String(text);
  }

  function fmtDur(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '-';
    if (ms < 1) return ms.toFixed(2) + ' ms';
    if (ms < 1000) return Math.round(ms) + ' ms';
    return (ms / 1000).toFixed(2) + ' s';
  }

  function fmtPct(rate) {
    if (typeof rate !== 'number' || !Number.isFinite(rate)) return '0.0%';
    const pct = rate <= 1 ? rate * 100 : rate;
    return pct.toFixed(1) + '%';
  }

  function fmtTime(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '-';
    const d = new Date(ts);
    function p(n) { return String(n).padStart(2, '0'); }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function relTime(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '-';
    const diff = Math.max(0, Date.now() - ts) / 1000;
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    return Math.floor(diff / 86400) + 'd ago';
  }

  function fullTime(ts) {
    return typeof ts === 'number' && ts > 0 ? new Date(ts).toLocaleString() : '';
  }

  function basename(p) {
    const str = String(p || '');
    const parts = str.split(/[\\\\/]/);
    return parts[parts.length - 1] || str;
  }

  function sanitizeHtmlText(raw) {
    return String(raw || '')
      .replace(/<script[\\s\\S]*?>[\\s\\S]*?<\\/script>/gi, '')
      .replace(/<style[\\s\\S]*?>[\\s\\S]*?<\\/style>/gi, '')
      .replace(/<(iframe|object|embed|link|meta|base)[^>]*>([\\s\\S]*?<\\/\\1>)?/gi, '')
      .replace(/\\son[a-z]+\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)/gi, '')
      .replace(/javascript\\s*:/gi, 'blocked:')
      .trim();
  }

  function switchTab(tab) {
    state.activeTab = tab;
    const btns = document.querySelectorAll('.ul-tab-btn');
    for (const b of btns) {
      b.classList.toggle('active', b.getAttribute('data-tab') === tab);
    }
    const panes = document.querySelectorAll('.ul-tab-pane');
    for (const p of panes) {
      p.classList.toggle('active', p.getAttribute('data-tab-pane') === tab);
    }
    post('tabChanged', { tab: tab });
  }

  function currentFilter() {
    return {
      source: document.getElementById('filterSource').value || '',
      ok: document.getElementById('filterOk').value || '',
      agentName: document.getElementById('filterAgent').value || '',
      search: document.getElementById('filterSearch').value || ''
    };
  }

  function sortedTraces() {
    const dir = state.sortDir === 'asc' ? 1 : -1;
    const field = state.sortBy;
    return state.traces.slice().sort(function (a, b) {
      if (field === 'timestamp') return ((a.timestamp || 0) - (b.timestamp || 0)) * dir;
      if (field === 'durationMs') return ((a.durationMs || 0) - (b.durationMs || 0)) * dir;
      if (field === 'ok') return ((a.ok ? 1 : 0) - (b.ok ? 1 : 0)) * dir;
      return String(a[field] || '').localeCompare(String(b[field] || '')) * dir;
    });
  }

  function renderRichOutputs(container, richOutputs) {
    if (!Array.isArray(richOutputs) || richOutputs.length === 0) return;
    for (const ro of richOutputs) {
      if (!ro || !ro.mimeType) continue;
      const box = document.createElement('div');
      box.className = 'ul-box';
      const title = document.createElement('div');
      title.className = 'ul-box-title';
      title.textContent = ro.mimeType;
      box.appendChild(title);

      if (ro.mimeType === 'image/png' && ro.data) {
        const img = document.createElement('img');
        img.className = 'ul-rich-img';
        const dataStr = String(ro.data);
        img.src = dataStr.startsWith('data:') ? dataStr : 'data:image/png;base64,' + dataStr;
        img.alt = 'image/png output';
        box.appendChild(img);
      } else if (ro.mimeType === 'text/html') {
        const pre = document.createElement('pre');
        pre.className = 'ul-pre';
        pre.textContent = sanitizeHtmlText(ro.data);
        box.appendChild(pre);
      } else {
        const pre = document.createElement('pre');
        pre.className = 'ul-pre';
        pre.textContent = String(ro.data || '');
        box.appendChild(pre);
      }
      container.appendChild(box);
    }
  }

  function renderTraceInspector() {
    const body = document.getElementById('traceInspectorBody');
    clearNode(body);
    const trace = state.traces.find(function (t) { return t.id === state.selectedTraceId; });
    if (!trace) {
      const empty = document.createElement('div');
      empty.className = 'ul-muted';
      empty.textContent = 'Select a trace to inspect.';
      body.appendChild(empty);
      return;
    }

    const head = document.createElement('div');
    head.className = 'ul-detail-head';
    head.textContent = trace.toolName || '-';
    body.appendChild(head);

    const meta = document.createElement('div');
    meta.className = 'ul-detail-meta';
    meta.textContent = [
      trace.ok ? 'OK' : 'Error',
      fmtDur(trace.durationMs),
      trace.source,
      trace.agentName,
      relTime(trace.timestamp)
    ].filter(function (x) { return x && x !== '-'; }).join(' \u00b7 ');
    meta.title = fullTime(trace.timestamp);
    body.appendChild(meta);

    const more = document.createElement('details');
    more.className = 'ul-details';
    const summary = document.createElement('summary');
    summary.textContent = 'More';
    more.appendChild(summary);
    const extra = [
      'ID: ' + trace.id,
      'Time: ' + fullTime(trace.timestamp),
      trace.sessionId ? 'Session: ' + trace.sessionId : '',
      trace.language ? 'Language: ' + trace.language : ''
    ].filter(Boolean);
    for (const line of extra) {
      const div = document.createElement('div');
      div.className = 'ul-mono';
      div.textContent = line;
      more.appendChild(div);
    }
    body.appendChild(more);

    if (trace.codeOrArgs) {
      const argBox = document.createElement('div');
      argBox.className = 'ul-box';
      const t = document.createElement('div');
      t.className = 'ul-box-title';
      t.textContent = 'Input';
      const pre = document.createElement('pre');
      pre.className = 'ul-pre';
      pre.textContent = trace.codeOrArgs;
      argBox.appendChild(t);
      argBox.appendChild(pre);
      body.appendChild(argBox);
    }

    if (trace.outputPreview) {
      const outBox = document.createElement('div');
      outBox.className = 'ul-box';
      const t = document.createElement('div');
      t.className = 'ul-box-title';
      t.textContent = 'Output';
      const pre = document.createElement('pre');
      pre.className = 'ul-pre';
      pre.textContent = trace.outputPreview;
      outBox.appendChild(t);
      outBox.appendChild(pre);
      body.appendChild(outBox);
    }

    if (trace.error) {
      const errBox = document.createElement('div');
      errBox.className = 'ul-box';
      const t = document.createElement('div');
      t.className = 'ul-box-title';
      t.textContent = 'Error';
      const pre = document.createElement('pre');
      pre.className = 'ul-pre ul-out-err';
      pre.textContent = trace.error;
      errBox.appendChild(t);
      errBox.appendChild(pre);
      body.appendChild(errBox);
    }

    renderRichOutputs(body, trace.richOutputs);
  }

  function renderTraces() {
    const tbody = document.getElementById('tracesTbody');
    clearNode(tbody);
    const list = sortedTraces();
    document.getElementById('tracesCountLabel').textContent = list.length === state.totalTraces ? String(list.length) : list.length + ' / ' + state.totalTraces;

    if (list.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.className = 'ul-muted';
      td.textContent = 'No traces match current filters.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      renderTraceInspector();
      return;
    }

    for (const t of list) {
      const tr = document.createElement('tr');
      tr.className = 'ul-row' + (t.id === state.selectedTraceId ? ' selected' : '');

      const cells = [
        [relTime(t.timestamp), fullTime(t.timestamp), 'ul-muted ul-small'],
        [t.source || '-', '', 'ul-muted ul-small'],
        [t.toolName || '-', t.toolName || '', 'ul-trunc'],
        [t.agentName || '-', t.agentName || '', 'ul-trunc'],
        [fmtDur(t.durationMs), '', 'ul-small']
      ];
      for (const c of cells) {
        const td = document.createElement('td');
        td.className = c[2];
        td.textContent = c[0];
        if (c[1]) td.title = c[1];
        tr.appendChild(td);
      }
      const statusTd = document.createElement('td');
      const pill = document.createElement('span');
      pill.className = 'ul-pill ' + (t.ok ? 'ok' : 'err');
      pill.textContent = t.ok ? 'OK' : 'Error';
      statusTd.appendChild(pill);
      tr.appendChild(statusTd);

      tr.addEventListener('click', function () {
        state.selectedTraceId = t.id;
        renderTraces();
      });
      tbody.appendChild(tr);
    }
    renderTraceInspector();
  }

  // ---------- Pure SVG DOM Builders ----------
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs, textContent) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        el.setAttribute(k, String(attrs[k]));
      }
    }
    if (textContent !== undefined) el.textContent = String(textContent);
    return el;
  }

  function renderTimeSeriesSvg(containerId, buckets) {
    const host = document.getElementById(containerId);
    clearNode(host);
    const width = 560;
    const height = 175;
    const padL = 36;
    const padR = 14;
    const padT = 14;
    const padB = 26;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height,
      class: 'ul-svg-chart',
      role: 'img',
      'aria-label': 'Time-series call volume'
    });

    svg.appendChild(svgEl('line', { x1: padL, y1: padT, x2: padL, y2: padT + plotH, stroke: 'currentColor', 'stroke-opacity': '0.25' }));
    svg.appendChild(svgEl('line', { x1: padL, y1: padT + plotH, x2: padL + plotW, y2: padT + plotH, stroke: 'currentColor', 'stroke-opacity': '0.25' }));

    if (!Array.isArray(buckets) || buckets.length === 0) {
      svg.appendChild(svgEl('text', { x: width / 2, y: height / 2, 'text-anchor': 'middle', fill: 'currentColor', 'fill-opacity': '0.6', 'font-size': '11' }, 'No time-series data'));
      host.appendChild(svg);
      return;
    }

    const maxCalls = Math.max(1, ...buckets.map(function (b) { return b.totalCalls || 0; }));
    svg.appendChild(svgEl('text', { x: padL - 4, y: padT + 8, 'text-anchor': 'end', fill: 'currentColor', 'fill-opacity': '0.6', 'font-size': '10' }, maxCalls));
    svg.appendChild(svgEl('text', { x: padL - 4, y: padT + plotH, 'text-anchor': 'end', fill: 'currentColor', 'fill-opacity': '0.6', 'font-size': '10' }, '0'));

    const step = plotW / buckets.length;
    const barW = Math.max(4, Math.min(28, step * 0.65));
    const pts = [];

    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      const xc = padL + step * i + step / 2;
      const x = xc - barW / 2;
      const totalH = (Math.max(0, b.totalCalls) / maxCalls) * plotH;
      const errH = (Math.max(0, b.errorCalls) / maxCalls) * plotH;
      const yTotal = padT + plotH - totalH;
      const yErr = padT + plotH - errH;

      const rect = svgEl('rect', {
        x: x.toFixed(1),
        y: yTotal.toFixed(1),
        width: barW.toFixed(1),
        height: totalH.toFixed(1),
        rx: '2',
        fill: 'var(--chart-accent)',
        'fill-opacity': '0.75'
      });
      rect.appendChild(svgEl('title', {}, b.label + ': ' + b.totalCalls + ' calls, ' + b.errorCalls + ' errors (' + Math.round(b.avgDurationMs) + ' ms avg)'));
      svg.appendChild(rect);

      if (errH > 0) {
        svg.appendChild(svgEl('rect', {
          x: x.toFixed(1),
          y: yErr.toFixed(1),
          width: barW.toFixed(1),
          height: errH.toFixed(1),
          rx: '2',
          fill: 'var(--err-fg)',
          'fill-opacity': '0.9'
        }));
      }
      pts.push(xc.toFixed(1) + ',' + yTotal.toFixed(1));

      if (buckets.length <= 8 || i === 0 || i === buckets.length - 1 || i % Math.ceil(buckets.length / 6) === 0) {
        svg.appendChild(svgEl('text', {
          x: xc.toFixed(1),
          y: height - 7,
          'text-anchor': 'middle',
          fill: 'currentColor',
          'fill-opacity': '0.65',
          'font-size': '9'
        }, b.label));
      }
    }

    if (pts.length > 1) {
      svg.appendChild(svgEl('polyline', {
        fill: 'none',
        stroke: 'var(--chart-line)',
        'stroke-width': '1.5',
        points: pts.join(' ')
      }));
    }
    host.appendChild(svg);
  }

  function renderBarsSvg(containerId, rows, ariaLabel) {
    const host = document.getElementById(containerId);
    clearNode(host);
    const width = 440;
    const rowH = 24;
    const padL = 132;
    const padR = 76;
    const padT = 8;
    const padB = 8;
    const plotW = width - padL - padR;
    const slice = Array.isArray(rows) ? rows.slice(0, 10) : [];
    const height = Math.max(64, padT + padB + slice.length * rowH);
    const svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height,
      class: 'ul-svg-chart',
      role: 'img',
      'aria-label': ariaLabel
    });

    if (slice.length === 0) {
      svg.appendChild(svgEl('text', { x: width / 2, y: 36, 'text-anchor': 'middle', fill: 'currentColor', 'fill-opacity': '0.6', 'font-size': '11' }, 'No data available'));
      host.appendChild(svg);
      return;
    }

    const maxVal = Math.max(1, ...slice.map(function (r) { return r.value || 0; }));
    for (let i = 0; i < slice.length; i++) {
      const r = slice[i];
      const y = padT + i * rowH;
      const barW = Math.max(2, (Math.max(0, r.value) / maxVal) * plotW);
      const shortLabel = r.label.length > 18 ? r.label.slice(0, 17) + '...' : r.label;
      svg.appendChild(svgEl('text', { x: padL - 8, y: y + 15, 'text-anchor': 'end', fill: 'currentColor', 'font-size': '11' }, shortLabel));
      svg.appendChild(svgEl('rect', { x: padL, y: y + 4, width: plotW, height: 14, rx: 2, fill: 'currentColor', 'fill-opacity': '0.08' }));
      const bar = svgEl('rect', { x: padL, y: y + 4, width: barW.toFixed(1), height: 14, rx: 2, fill: 'var(--chart-accent)', 'fill-opacity': '0.82' });
      bar.appendChild(svgEl('title', {}, r.label + ': ' + r.value + (r.sublabel ? ' (' + r.sublabel + ')' : '')));
      svg.appendChild(bar);
      if (typeof r.secondaryValue === 'number' && r.secondaryValue > 0) {
        const errW = Math.min(barW, Math.max(2, (r.secondaryValue / maxVal) * plotW));
        svg.appendChild(svgEl('rect', { x: padL, y: y + 4, width: errW.toFixed(1), height: 14, rx: 2, fill: 'var(--err-fg)', 'fill-opacity': '0.9' }));
      }
      const suffix = r.sublabel ? r.value + ' (' + r.sublabel + ')' : String(r.value);
      svg.appendChild(svgEl('text', { x: padL + plotW + 6, y: y + 15, 'text-anchor': 'start', fill: 'currentColor', 'fill-opacity': '0.75', 'font-size': '10' }, suffix));
    }
    host.appendChild(svg);
  }

  function renderDivergingBarChart() {
    const host = document.getElementById('analyticsDivergingChart');
    const totalsEl = document.getElementById('divergingTotals');
    const daysSel = document.getElementById('divergingDaysSelect');
    if (daysSel) daysSel.value = String(state.changeSeriesDays || 14);
    if (!host) return;
    clearNode(host);

    const report = state.changeSeries;
    const buckets = report && Array.isArray(report.buckets) ? report.buckets : [];
    const totals = report && report.totals ? report.totals : { added: 0, deleted: 0, net: 0 };
    if (totalsEl) {
      const netPrefix = totals.net > 0 ? '+' : '';
      totalsEl.textContent = '+' + totals.added + ' / -' + totals.deleted + ' (净 ' + netPrefix + totals.net + ')';
    }

    const width = 600;
    const height = 200;
    const padL = 44;
    const padR = 16;
    const padT = 18;
    const padB = 28;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const halfH = plotH / 2;
    const midY = padT + halfH;

    const svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height,
      class: 'ul-svg-chart',
      role: 'img',
      'aria-label': 'Modification volume diverging bar chart'
    });

    svg.appendChild(svgEl('line', { x1: padL, y1: padT, x2: padL, y2: padT + plotH, stroke: 'currentColor', 'stroke-opacity': '0.22' }));
    svg.appendChild(svgEl('line', { x1: padL, y1: midY.toFixed(1), x2: padL + plotW, y2: midY.toFixed(1), stroke: 'currentColor', 'stroke-opacity': '0.45' }));

    if (buckets.length === 0) {
      svg.appendChild(svgEl('text', { x: width / 2, y: (midY - 8).toFixed(1), 'text-anchor': 'middle', fill: 'currentColor', 'fill-opacity': '0.6', 'font-size': '11' }, '暂无修改数据'));
      host.appendChild(svg);
      return;
    }

    let maxAbs = 1;
    for (const b of buckets) {
      const a = Math.max(0, Number(b.added) || 0);
      const d = Math.max(0, Number(b.deleted) || 0);
      if (a > maxAbs) maxAbs = a;
      if (d > maxAbs) maxAbs = d;
    }

    svg.appendChild(svgEl('text', { x: padL - 6, y: padT + 8, 'text-anchor': 'end', fill: 'var(--chart-pos)', 'font-size': '10' }, '+' + maxAbs));
    svg.appendChild(svgEl('text', { x: padL - 6, y: (midY + 3).toFixed(1), 'text-anchor': 'end', fill: 'currentColor', 'fill-opacity': '0.6', 'font-size': '10' }, '0'));
    svg.appendChild(svgEl('text', { x: padL - 6, y: padT + plotH, 'text-anchor': 'end', fill: 'var(--chart-neg)', 'font-size': '10' }, '-' + maxAbs));

    const step = plotW / buckets.length;
    const barW = Math.max(4, Math.min(26, step * 0.62));
    const stride = buckets.length <= 10 ? 1 : Math.ceil(buckets.length / 8);

    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      const added = Math.max(0, Number(b.added) || 0);
      const deleted = Math.max(0, Number(b.deleted) || 0);
      const net = added - deleted;
      const netPrefix = net > 0 ? '+' : '';
      const tip = (b.date || b.label || '') + ' \u00b7 +' + added + ' / -' + deleted + ' (净变化 ' + netPrefix + net + ')';
      const xc = padL + step * i + step / 2;
      const x = xc - barW / 2;
      const posH = added > 0 ? Math.max(2, (added / maxAbs) * (halfH - 2)) : 0;
      const negH = deleted > 0 ? Math.max(2, (deleted / maxAbs) * (halfH - 2)) : 0;

      if (posH > 0) {
        const posRect = svgEl('rect', {
          x: x.toFixed(1),
          y: (midY - posH).toFixed(1),
          width: barW.toFixed(1),
          height: posH.toFixed(1),
          rx: '1.5',
          fill: 'var(--chart-pos)',
          'fill-opacity': '0.85'
        });
        posRect.appendChild(svgEl('title', {}, tip));
        svg.appendChild(posRect);
      }
      if (negH > 0) {
        const negRect = svgEl('rect', {
          x: x.toFixed(1),
          y: midY.toFixed(1),
          width: barW.toFixed(1),
          height: negH.toFixed(1),
          rx: '1.5',
          fill: 'var(--chart-neg)',
          'fill-opacity': '0.85'
        });
        negRect.appendChild(svgEl('title', {}, tip));
        svg.appendChild(negRect);
      }
      if (posH === 0 && negH === 0) {
        const zeroRect = svgEl('rect', {
          x: x.toFixed(1),
          y: (midY - 1).toFixed(1),
          width: barW.toFixed(1),
          height: '2',
          fill: 'currentColor',
          'fill-opacity': '0.18'
        });
        zeroRect.appendChild(svgEl('title', {}, tip));
        svg.appendChild(zeroRect);
      }

      if (i === 0 || i === buckets.length - 1 || i % stride === 0) {
        svg.appendChild(svgEl('text', {
          x: xc.toFixed(1),
          y: height - 8,
          'text-anchor': 'middle',
          fill: 'currentColor',
          'fill-opacity': '0.65',
          'font-size': '9'
        }, b.label || (b.date ? b.date.slice(5) : '')));
      }
    }

    host.appendChild(svg);
  }

  function renderAnalytics() {
    renderDivergingBarChart();
    const r = state.analytics;
    document.getElementById('kpiTotalCalls').textContent = r ? String(r.totalCalls || 0) : '0';
    document.getElementById('kpiSuccessRate').textContent = r ? fmtPct(r.successRate) : '0.0%';
    document.getElementById('kpiAvgDuration').textContent = r ? fmtDur(r.avgDurationMs) : '-';
    document.getElementById('kpiP50Duration').textContent = r ? fmtDur(r.p50DurationMs) : '-';
    document.getElementById('kpiP95Duration').textContent = r ? fmtDur(r.p95DurationMs) : '-';

    renderTimeSeriesSvg('chartTimeSeries', r ? r.timeSeries : []);
    renderBarsSvg('chartByTool', (r && r.byTool ? r.byTool : []).map(function (t) {
      return { label: t.toolName, value: t.totalCalls, secondaryValue: t.errorCalls, sublabel: fmtDur(t.avgDurationMs) };
    }), 'Top tools breakdown');
    renderBarsSvg('chartByAgent', (r && r.byAgent ? r.byAgent : []).map(function (a) {
      return { label: a.agentName || '(none)', value: a.totalCalls, secondaryValue: a.errorCalls, sublabel: fmtPct(a.successRate) };
    }), 'Agent breakdown');
    renderBarsSvg('chartBySource', (r && r.bySource ? r.bySource : []).map(function (s) {
      return { label: s.source, value: s.totalCalls, secondaryValue: s.errorCalls, sublabel: fmtDur(s.avgDurationMs) };
    }), 'Source breakdown');

    const slowTbody = document.getElementById('slowestCallsTbody');
    clearNode(slowTbody);
    const slowest = r && Array.isArray(r.slowestCalls) ? r.slowestCalls : [];
    if (slowest.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4;
      td.className = 'ul-muted';
      td.textContent = 'No calls recorded.';
      tr.appendChild(td);
      slowTbody.appendChild(tr);
    } else {
      for (const c of slowest) {
        const tr = document.createElement('tr');
        for (const val of [c.toolName, c.source, fmtDur(c.durationMs), c.ok ? 'OK' : 'Error']) {
          const td = document.createElement('td');
          td.className = 'ul-trunc';
          td.title = String(val || '');
          td.textContent = val;
          tr.appendChild(td);
        }
        slowTbody.appendChild(tr);
      }
    }

    const errTbody = document.getElementById('recentErrorsTbody');
    clearNode(errTbody);
    const errs = r && Array.isArray(r.recentErrors) ? r.recentErrors : [];
    if (errs.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 3;
      td.className = 'ul-muted';
      td.textContent = 'No recent errors.';
      tr.appendChild(td);
      errTbody.appendChild(tr);
    } else {
      for (const e of errs) {
        const tr = document.createElement('tr');
        const errCells = [[relTime(e.timestamp), fullTime(e.timestamp)], [e.toolName, e.toolName], [e.error || 'Error', e.error || '']];
        for (const c of errCells) {
          const td = document.createElement('td');
          td.className = 'ul-trunc';
          td.textContent = c[0];
          if (c[1]) td.title = String(c[1]);
          tr.appendChild(td);
        }
        errTbody.appendChild(tr);
      }
    }
  }

  // ---------- Notebook & Variable Inspector ----------
  const FALLBACK_KERNELS = [
    { id: 'python-default', name: 'Python 3 (Union IPython)', language: 'python', command: 'python3', args: [], enabled: true, persistentSession: true, allowBash: true, allowNetwork: true, allowFileWrite: true, builtin: true },
    { id: 'python-sandbox', name: 'Python 3 (无状态沙箱)', language: 'python', command: 'python3', args: [], enabled: true, persistentSession: false, allowBash: false, allowNetwork: false, allowFileWrite: false, builtin: true },
    { id: 'bash-default', name: 'Bash (Shell Kernel)', language: 'bash', command: '/bin/bash', args: ['-c'], enabled: true, persistentSession: true, allowBash: true, allowNetwork: true, allowFileWrite: true, builtin: true },
    { id: 'node-default', name: 'Node.js (JS/TS Kernel)', language: 'node', command: 'node', args: ['-e'], enabled: true, persistentSession: true, allowBash: false, allowNetwork: true, allowFileWrite: true, builtin: true }
  ];

  function markDirty(flag) {
    state.dirty = Boolean(flag);
    document.getElementById('nbDirtyBadge').textContent = state.dirty ? 'Unsaved' : '';
  }

  function resetKernelForm() {
    document.getElementById('kfId').value = '';
    document.getElementById('kfName').value = '';
    document.getElementById('kfLang').value = 'python';
    document.getElementById('kfCommand').value = 'python3';
    document.getElementById('kfArgs').value = '';
    document.getElementById('kfCwd').value = '';
    document.getElementById('kfEnabled').checked = true;
    document.getElementById('kfPersistent').checked = true;
    document.getElementById('kfAllowBash').checked = true;
    document.getElementById('kfAllowNetwork').checked = true;
    document.getElementById('kfAllowFileWrite').checked = true;
  }

  function populateKernelForm(k) {
    document.getElementById('kfId').value = k.id || '';
    document.getElementById('kfName').value = k.name || '';
    document.getElementById('kfLang').value = k.language || 'python';
    document.getElementById('kfCommand').value = k.command || '';
    document.getElementById('kfArgs').value = Array.isArray(k.args) ? k.args.join(' ') : '';
    document.getElementById('kfCwd').value = k.cwd || '';
    document.getElementById('kfEnabled').checked = k.enabled !== false;
    document.getElementById('kfPersistent').checked = Boolean(k.persistentSession);
    document.getElementById('kfAllowBash').checked = Boolean(k.allowBash);
    document.getElementById('kfAllowNetwork').checked = Boolean(k.allowNetwork);
    document.getElementById('kfAllowFileWrite').checked = Boolean(k.allowFileWrite);
  }

  function effectiveKernelsList() {
    return Array.isArray(state.kernels) && state.kernels.length > 0 ? state.kernels : FALLBACK_KERNELS;
  }

  function renderKernelSelector() {
    const sel = document.getElementById('nbKernelSelect');
    const badgesEl = document.getElementById('nbKernelBadges');
    if (!sel) return;
    clearNode(sel);
    const list = effectiveKernelsList();
    for (const k of list) {
      const opt = document.createElement('option');
      opt.value = k.id;
      const disabledSuffix = k.enabled === false ? ' (已禁用)' : '';
      opt.textContent = (k.name || k.id) + ' [' + (k.language || 'python') + ']' + disabledSuffix;
      if (k.id === state.activeKernelId) opt.selected = true;
      sel.appendChild(opt);
    }
    const active = list.find(function (k) { return k.id === state.activeKernelId; }) || list[0] || null;
    if (badgesEl) {
      clearNode(badgesEl);
      if (active) {
        const bLang = document.createElement('span');
        bLang.className = 'ul-kbadge lang';
        bLang.textContent = active.language || 'python';
        badgesEl.appendChild(bLang);

        if (active.enabled === false) {
          const bDis = document.createElement('span');
          bDis.className = 'ul-kbadge disabled';
          bDis.textContent = '已禁用';
          badgesEl.appendChild(bDis);
        }

        const b1 = document.createElement('span');
        b1.className = 'ul-kbadge' + (active.persistentSession ? '' : ' muted');
        b1.textContent = active.persistentSession ? '持久' : '无状态';
        const b2 = document.createElement('span');
        b2.className = 'ul-kbadge' + (active.allowBash ? '' : ' muted');
        b2.textContent = active.allowBash ? 'Bash 开' : 'Bash 关';
        badgesEl.appendChild(b1);
        badgesEl.appendChild(b2);
      }
    }
    renderKernelManager();
  }

  function renderKernelManager() {
    const listEl = document.getElementById('kernelList');
    if (!listEl) return;
    clearNode(listEl);
    const list = effectiveKernelsList();
    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ul-muted ul-small';
      empty.textContent = '暂无可用 Kernel。';
      listEl.appendChild(empty);
      return;
    }
    for (const k of list) {
      const isEnabled = k.enabled !== false;
      const row = document.createElement('div');
      row.className = 'ul-kernel-row' + (isEnabled ? '' : ' disabled');
      row.setAttribute('data-kernel-id', k.id);

      const main = document.createElement('div');
      main.className = 'ul-kernel-row-main';

      const langBadge = document.createElement('span');
      langBadge.className = 'ul-kbadge lang';
      langBadge.textContent = k.language || 'python';
      main.appendChild(langBadge);

      const nameSpan = document.createElement('span');
      nameSpan.className = 'ul-kernel-name';
      nameSpan.textContent = k.name || k.id;
      nameSpan.title = k.id + ' · ' + k.command + (Array.isArray(k.args) && k.args.length ? ' ' + k.args.join(' ') : '');
      main.appendChild(nameSpan);

      const statusBadge = document.createElement('span');
      statusBadge.className = 'ul-kbadge ' + (isEnabled ? 'muted' : 'disabled');
      statusBadge.textContent = isEnabled ? '已启用' : '已禁用';
      main.appendChild(statusBadge);

      const meta = document.createElement('span');
      meta.className = 'ul-muted ul-small';
      meta.textContent = [
        k.persistentSession ? '持久' : '无状态',
        k.allowBash ? 'Bash 开' : 'Bash 关',
        k.builtin ? '内置' : ''
      ].filter(Boolean).join(' \u00b7 ');
      main.appendChild(meta);
      row.appendChild(main);

      const actions = document.createElement('div');
      actions.className = 'ul-kernel-row-actions';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'compact ghost';
      toggleBtn.setAttribute('data-kernel-toggle', k.id);
      toggleBtn.textContent = isEnabled ? '禁用' : '启用';
      toggleBtn.title = isEnabled ? '禁用此 Kernel' : '启用此 Kernel';
      toggleBtn.addEventListener('click', function () {
        post('upsertKernel', {
          kernel: {
            id: k.id,
            name: k.name || k.id,
            language: k.language || 'python',
            command: k.command || 'python3',
            args: Array.isArray(k.args) ? k.args : [],
            cwd: k.cwd || undefined,
            enabled: !isEnabled,
            persistentSession: Boolean(k.persistentSession),
            allowBash: Boolean(k.allowBash),
            allowNetwork: k.allowNetwork !== false,
            allowFileWrite: k.allowFileWrite !== false,
            description: k.description || undefined
          }
        });
      });
      actions.appendChild(toggleBtn);

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'compact ghost';
      editBtn.textContent = '编辑';
      editBtn.addEventListener('click', function () {
        populateKernelForm(k);
        document.getElementById('kfName').focus();
      });
      actions.appendChild(editBtn);

      if (!k.builtin) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'compact ghost danger';
        delBtn.textContent = '删除';
        delBtn.addEventListener('click', function () {
          post('deleteKernel', { id: k.id });
        });
        actions.appendChild(delBtn);
      }
      row.appendChild(actions);
      listEl.appendChild(row);
    }
  }

  function syncNotebookSelectors() {
    renderKernelSelector();
    const nbSel = document.getElementById('notebookSelect');
    clearNode(nbSel);
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = state.notebooks.length > 0 ? 'Select notebook' : 'No notebooks';
    nbSel.appendChild(placeholder);
    for (const nb of state.notebooks) {
      const opt = document.createElement('option');
      opt.value = nb.relPath;
      opt.textContent = nb.relPath;
      if (nb.relPath === state.currentRelPath) opt.selected = true;
      nbSel.appendChild(opt);
    }

    const ids = new Set(['unilab-default']);
    if (state.activeSessionId) ids.add(state.activeSessionId);
    for (const s of state.sessions) {
      if (s && s.sessionId) ids.add(s.sessionId);
    }

    for (const selId of ['nbSessionSelect', 'varSessionSelect']) {
      const sel = document.getElementById(selId);
      const prev = state.activeSessionId || sel.value || 'unilab-default';
      clearNode(sel);
      for (const id of ids) {
        const opt = document.createElement('option');
        opt.value = id;
        const found = state.sessions.find(function (s) { return s.sessionId === id; });
        opt.textContent = found && !found.alive ? id + ' (stopped)' : id;
        if (id === prev) opt.selected = true;
        sel.appendChild(opt);
      }
    }
  }

  function renderNotebookOutputs(container, outputs) {
    if (!Array.isArray(outputs) || outputs.length === 0) return;
    const outWrap = document.createElement('div');
    outWrap.className = 'ul-cell-outputs';

    for (const out of outputs) {
      if (!out) continue;
      if (out.outputType === 'stream') {
        const pre = document.createElement('pre');
        pre.className = 'ul-pre' + (out.name === 'stderr' ? ' ul-out-stderr' : '');
        pre.textContent = out.text || '';
        outWrap.appendChild(pre);
      } else if (out.outputType === 'error') {
        const errDiv = document.createElement('div');
        errDiv.className = 'ul-out-err';
        const head = document.createElement('div');
        head.className = 'ul-mono';
        head.textContent = (out.ename || 'Error') + ': ' + (out.evalue || '');
        errDiv.appendChild(head);
        if (Array.isArray(out.traceback) && out.traceback.length > 0) {
          const pre = document.createElement('pre');
          pre.className = 'ul-pre';
          pre.textContent = out.traceback.join('\\n');
          errDiv.appendChild(pre);
        }
        outWrap.appendChild(errDiv);
      } else if (out.outputType === 'display_data' || out.outputType === 'execute_result') {
        const data = out.data || {};
        if (typeof data['image/png'] === 'string' && data['image/png']) {
          const img = document.createElement('img');
          img.className = 'ul-rich-img';
          const png = data['image/png'];
          img.src = png.startsWith('data:') ? png : 'data:image/png;base64,' + png;
          img.alt = 'Notebook output image';
          outWrap.appendChild(img);
        }
        if (typeof data['text/html'] === 'string' && data['text/html']) {
          const box = document.createElement('div');
          box.className = 'ul-box';
          const lbl = document.createElement('div');
          lbl.className = 'ul-box-title';
          lbl.textContent = 'text/html';
          const pre = document.createElement('pre');
          pre.className = 'ul-pre';
          pre.textContent = sanitizeHtmlText(data['text/html']);
          box.appendChild(lbl);
          box.appendChild(pre);
          outWrap.appendChild(box);
        }
        if (typeof data['text/plain'] === 'string' && data['text/plain']) {
          const pre = document.createElement('pre');
          pre.className = 'ul-pre';
          pre.textContent = data['text/plain'];
          outWrap.appendChild(pre);
        }
      }
    }

    if (outWrap.childNodes.length > 0) {
      container.appendChild(outWrap);
    }
  }

  function renderNotebookCells() {
    const pane = document.getElementById('notebookCellsPane');
    clearNode(pane);

    if (!state.currentNotebook) {
      const empty = document.createElement('div');
      empty.className = 'ul-muted nb-empty-pad';
      empty.textContent = 'Select or create a notebook.';
      pane.appendChild(empty);
      return;
    }

    const cells = Array.isArray(state.currentNotebook.cells) ? state.currentNotebook.cells : [];
    if (cells.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ul-muted nb-empty-pad';
      empty.textContent = 'No cells yet.';
      pane.appendChild(empty);
      return;
    }

    const cellsList = document.createElement('div');
    cellsList.className = 'nb-cells';

    cells.forEach(function (cell, idx) {
      const card = document.createElement('div');
      card.className = 'ul-cell nb-cell';

      const head = document.createElement('div');
      head.className = 'ul-cell-head';

      const badge = document.createElement('span');
      badge.className = 'ul-mono ul-muted';
      badge.title = 'Cell ' + (idx + 1);
      const execStr = cell.cellType === 'code'
        ? 'In [' + (typeof cell.executionCount === 'number' ? cell.executionCount : ' ') + ']'
        : 'Markdown';
      badge.textContent = execStr;
      head.appendChild(badge);

      const actions = document.createElement('div');
      actions.className = 'ul-cell-actions';

      if (cell.cellType === 'code') {
        const runBtn = document.createElement('button');
        runBtn.type = 'button';
        runBtn.className = 'compact ul-btn-ico';
        const runSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        runSvg.setAttribute('class', 'ul-ico ul-ico-sm');
        runSvg.setAttribute('viewBox', '0 0 16 16');
        runSvg.setAttribute('fill', 'currentColor');
        runSvg.setAttribute('aria-hidden', 'true');
        const runPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        runPath.setAttribute('fill-rule', 'evenodd');
        runPath.setAttribute('clip-rule', 'evenodd');
        runPath.setAttribute('d', ${JSON.stringify(ICON_PATHS.play)});
        runSvg.appendChild(runPath);
        runBtn.appendChild(runSvg);
        const runLbl = document.createElement('span');
        runLbl.textContent = state.runningCellIndex === idx ? 'Running' : 'Run';
        runBtn.appendChild(runLbl);
        runBtn.disabled = state.runningCellIndex === idx;
        runBtn.addEventListener('click', function () {
          if (state.dirty) {
            setBanner('Save the notebook and verify the linked revision first.', true);
            return;
          }
          state.runningCellIndex = idx;
          renderNotebookCells();
          post('executeCell', {relPath:state.currentRelPath, cellIndex:idx});
        });
        actions.appendChild(runBtn);
        if (cell.metadata && cell.metadata.unionCell) {
          ['checkCell', 'cancelCell'].forEach(function (action) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'compact ghost';
            button.textContent = action === 'checkCell' ? 'Result' : 'Cancel';
            button.addEventListener('click', function () {
              if (state.dirty) return setBanner('Save changes before selecting a linked cell.', true);
              post(action, {relPath:state.currentRelPath, cellIndex:idx});
            });
            actions.appendChild(button);
          });
        }
      }

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'compact ghost ul-reveal';
      toggleBtn.textContent = cell.cellType === 'code' ? 'Markdown' : 'Code';
      toggleBtn.title = cell.cellType === 'code' ? 'Convert to markdown' : 'Convert to code';
      toggleBtn.addEventListener('click', function () {
        cell.cellType = cell.cellType === 'code' ? 'markdown' : 'code';
        markDirty(true);
        renderNotebookCells();
      });
      actions.appendChild(toggleBtn);

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'compact ghost ul-reveal';
      upBtn.textContent = 'Up';
      upBtn.title = 'Move up';
      upBtn.disabled = idx === 0;
      upBtn.addEventListener('click', function () {
        if (idx === 0) return;
        const tmp = cells[idx - 1];
        cells[idx - 1] = cells[idx];
        cells[idx] = tmp;
        markDirty(true);
        renderNotebookCells();
      });
      actions.appendChild(upBtn);

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'compact ghost ul-reveal';
      downBtn.textContent = 'Down';
      downBtn.title = 'Move down';
      downBtn.disabled = idx === cells.length - 1;
      downBtn.addEventListener('click', function () {
        if (idx >= cells.length - 1) return;
        const tmp = cells[idx + 1];
        cells[idx + 1] = cells[idx];
        cells[idx] = tmp;
        markDirty(true);
        renderNotebookCells();
      });
      actions.appendChild(downBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'compact ghost danger ul-reveal';
      delBtn.title = 'Delete cell';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', function () {
        cells.splice(idx, 1);
        markDirty(true);
        renderNotebookCells();
      });
      actions.appendChild(delBtn);

      head.appendChild(actions);
      card.appendChild(head);

      const textarea = document.createElement('textarea');
      textarea.className = 'ul-cell-editor';
      textarea.value = cell.source || '';
      textarea.addEventListener('input', function (e) {
        cell.source = e.target.value;
        markDirty(true);
      });
      card.appendChild(textarea);

      if (cell.cellType === 'code') {
        renderNotebookOutputs(card, cell.outputs);
      }

      cellsList.appendChild(card);
    });
    pane.appendChild(cellsList);
  }

  function renderVariables() {
    const tbody = document.getElementById('varsTbody');
    clearNode(tbody);
    const sess = state.sessions.find(function (s) { return s.sessionId === state.activeSessionId; });
    document.getElementById('varSessionMeta').textContent = sess
      ? [sess.kernelKind, 'In[' + (sess.executionCount || 0) + ']', sess.alive ? 'alive' : 'stopped'].filter(Boolean).join(' \u00b7 ')
      : 'Not started';

    if (!Array.isArray(state.variables) || state.variables.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 3;
      td.className = 'ul-muted';
      td.textContent = 'No variables.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    for (const v of state.variables) {
      const tr = document.createElement('tr');
      for (const val of [v.name || '-', v.type || '-', v.preview || '']) {
        const td = document.createElement('td');
        td.className = 'ul-mono ul-trunc';
        td.textContent = val;
        td.title = val;
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
  }

  // ---------- Event Bindings ----------
  document.getElementById('tabBtnTraces').addEventListener('click', function () { switchTab('traces'); });
  document.getElementById('tabBtnAnalytics').addEventListener('click', function () {
    switchTab('analytics');
    post('loadAnalytics', { filter: currentFilter() });
  });
  document.getElementById('tabBtnNotebook').addEventListener('click', function () {
    switchTab('notebook');
    post('inspectVars', { sessionId: state.activeSessionId });
  });

  document.getElementById('btnWbRefresh').addEventListener('click', function () {
    post('refresh', { filter: currentFilter(), relPath: state.currentRelPath, sessionId: state.activeSessionId });
  });

  document.getElementById('btnTracesApply').addEventListener('click', function () {
    post('loadTraces', { filter: currentFilter() });
  });
  document.getElementById('filterSource').addEventListener('change', function () {
    post('loadTraces', { filter: currentFilter() });
  });
  document.getElementById('filterOk').addEventListener('change', function () {
    post('loadTraces', { filter: currentFilter() });
  });
  document.getElementById('filterSearch').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') post('loadTraces', { filter: currentFilter() });
  });
  document.getElementById('filterAgent').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') post('loadTraces', { filter: currentFilter() });
  });
  document.getElementById('btnTracesResetFilter').addEventListener('click', function () {
    document.getElementById('filterSource').value = '';
    document.getElementById('filterOk').value = '';
    document.getElementById('filterAgent').value = '';
    document.getElementById('filterSearch').value = '';
    post('loadTraces', { filter: currentFilter() });
  });
  document.getElementById('btnTracesClear').addEventListener('click', function () {
    post('clearTraces', { filter: currentFilter() });
  });
  document.getElementById('btnTracesExport').addEventListener('click', function () {
    post('exportTracesNotebook', { filter: currentFilter() });
  });
  document.getElementById('autoRefreshToggle').addEventListener('change', function (e) {
    state.autoRefresh = Boolean(e.target.checked);
    post('setAutoRefresh', { enabled: state.autoRefresh });
  });

  for (const th of document.querySelectorAll('#tracesTable th.sortable')) {
    th.addEventListener('click', function () {
      const sortKey = th.getAttribute('data-sort') || 'timestamp';
      if (state.sortBy === sortKey) {
        state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sortBy = sortKey;
        state.sortDir = 'desc';
      }
      renderTraces();
    });
  }

  document.getElementById('btnAnalyticsRefresh').addEventListener('click', function () {
    post('loadAnalytics', { filter: currentFilter() });
  });
  document.getElementById('divergingDaysSelect').addEventListener('change', function (e) {
    const days = Number(e.target.value) || 14;
    state.changeSeriesDays = days;
    post('loadChangeSeries', { days: days });
  });

  document.getElementById('nbKernelSelect').addEventListener('change', function (e) {
    state.activeKernelId = e.target.value || 'python-default';
    const found = effectiveKernelsList().find(function (k) { return k.id === state.activeKernelId; });
    if (found && (found.language === 'python' || found.language === 'node' || found.language === 'bash')) {
      state.language = found.language;
      document.getElementById('nbLanguageSelect').value = state.language;
    }
    renderKernelSelector();
    post('selectKernel', { kernelId: state.activeKernelId });
  });
  document.getElementById('btnManageKernels').addEventListener('click', function () {
    const drawer = document.getElementById('kernelManagerDrawer');
    drawer.hidden = !drawer.hidden;
    if (!drawer.hidden) {
      renderKernelManager();
    }
  });
  document.getElementById('btnKernelClose').addEventListener('click', function () {
    document.getElementById('kernelManagerDrawer').hidden = true;
  });
  document.getElementById('btnKernelReset').addEventListener('click', function () {
    resetKernelForm();
  });
  document.getElementById('kfLang').addEventListener('change', function (e) {
    const lang = e.target.value;
    const cmdInput = document.getElementById('kfCommand');
    const argsInput = document.getElementById('kfArgs');
    const curCmd = cmdInput.value.trim();
    if (!curCmd || curCmd === 'python3' || curCmd === '/bin/bash' || curCmd === 'node') {
      if (lang === 'bash') {
        cmdInput.value = '/bin/bash';
        if (!argsInput.value.trim()) argsInput.value = '-c';
      } else if (lang === 'node') {
        cmdInput.value = 'node';
        if (!argsInput.value.trim()) argsInput.value = '-e';
      } else if (lang === 'python') {
        cmdInput.value = 'python3';
      }
    }
  });
  document.getElementById('btnKernelSave').addEventListener('click', function () {
    const id = document.getElementById('kfId').value.trim();
    const name = document.getElementById('kfName').value.trim();
    const language = document.getElementById('kfLang').value || 'python';
    const defaultCmd = language === 'bash' ? '/bin/bash' : language === 'node' ? 'node' : 'python3';
    const command = document.getElementById('kfCommand').value.trim() || defaultCmd;
    const rawArgs = document.getElementById('kfArgs').value.trim();
    const args = rawArgs ? rawArgs.split(/[\\s,]+/).filter(Boolean) : [];
    const cwd = document.getElementById('kfCwd').value.trim() || undefined;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
      setBanner('Kernel ID 必须匹配 ^[a-z0-9][a-z0-9-]*$', true);
      return;
    }
    if (!name) {
      setBanner('Kernel 名称不能为空', true);
      return;
    }
    post('upsertKernel', {
      kernel: {
        id: id,
        name: name,
        language: language,
        command: command,
        args: args,
        cwd: cwd,
        enabled: document.getElementById('kfEnabled').checked,
        persistentSession: document.getElementById('kfPersistent').checked,
        allowBash: document.getElementById('kfAllowBash').checked,
        allowNetwork: document.getElementById('kfAllowNetwork').checked,
        allowFileWrite: document.getElementById('kfAllowFileWrite').checked
      }
    });
  });

  document.getElementById('notebookSelect').addEventListener('change', function (e) {
    const relPath = e.target.value;
    if (relPath) {
      post('openNotebook', { relPath: relPath });
    }
  });
  document.getElementById('btnNewNotebook').addEventListener('click', function () {
    const form = document.getElementById('newNotebookForm');
    form.classList.toggle('show');
    if (form.classList.contains('show')) {
      document.getElementById('newNotebookPathInput').focus();
    }
  });
  document.getElementById('btnCancelNewNotebook').addEventListener('click', function () {
    document.getElementById('newNotebookForm').classList.remove('show');
  });
  document.getElementById('btnConfirmNewNotebook').addEventListener('click', function () {
    const inp = document.getElementById('newNotebookPathInput');
    const relPath = inp.value.trim();
    if (!relPath) return;
    post('createNotebook', { relPath: relPath, language: state.language });
    inp.value = '';
    document.getElementById('newNotebookForm').classList.remove('show');
  });
  document.getElementById('btnSaveNotebook').addEventListener('click', function () {
    if (!state.currentNotebook) return;
    post('saveNotebook', { relPath: state.currentRelPath, notebook: state.currentNotebook });
  });
  document.getElementById('nbLanguageSelect').addEventListener('change', function (e) {
    state.language = e.target.value || 'python';
  });
  document.getElementById('nbSessionSelect').addEventListener('change', function (e) {
    state.activeSessionId = e.target.value || 'unilab-default';
    document.getElementById('varSessionSelect').value = state.activeSessionId;
    post('inspectVars', { sessionId: state.activeSessionId });
  });
  document.getElementById('varSessionSelect').addEventListener('change', function (e) {
    state.activeSessionId = e.target.value || 'unilab-default';
    document.getElementById('nbSessionSelect').value = state.activeSessionId;
    post('inspectVars', { sessionId: state.activeSessionId });
  });
  document.getElementById('btnAddCodeCell').addEventListener('click', function () {
    if (!state.currentNotebook) {
      state.currentNotebook = { nbformat: 4, nbformatMinor: 5, metadata: {}, cells: [] };
    }
    state.currentNotebook.cells.push({
      id: 'cell-' + Date.now().toString(36),
      cellType: 'code',
      source: '',
      executionCount: null,
      outputs: [],
      metadata: {}
    });
    markDirty(true);
    renderNotebookCells();
  });
  document.getElementById('btnAddMdCell').addEventListener('click', function () {
    if (!state.currentNotebook) {
      state.currentNotebook = { nbformat: 4, nbformatMinor: 5, metadata: {}, cells: [] };
    }
    state.currentNotebook.cells.push({
      id: 'cell-' + Date.now().toString(36),
      cellType: 'markdown',
      source: '',
      metadata: {}
    });
    markDirty(true);
    renderNotebookCells();
  });
  document.getElementById('btnInspectVars').addEventListener('click', function () {
    post('inspectVars', { sessionId: state.activeSessionId });
  });
  document.getElementById('btnResetSession').addEventListener('click', function () {
    post('resetSession', { sessionId: state.activeSessionId });
  });
  document.getElementById('btnCloseSession').addEventListener('click', function () {
    post('closeSession', { sessionId: state.activeSessionId });
  });

  window.addEventListener('message', function (event) {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'state') {
      const pill = document.getElementById('wbServerPill');
      document.getElementById('wbServerText').textContent = msg.connected ? 'Online' : 'Offline';
      pill.className = 'ul-status ' + (msg.connected ? 'ok' : 'err');
      pill.title = msg.serverUrl || '';

      if (msg.tab) switchTab(msg.tab);
      if (Array.isArray(msg.traces)) {
        state.traces = msg.traces;
        state.totalTraces = typeof msg.totalTraces === 'number' ? msg.totalTraces : msg.traces.length;
        renderTraces();
      }
      if (msg.changeSeries !== undefined) {
        state.changeSeries = msg.changeSeries;
      }
      if (typeof msg.changeSeriesDays === 'number') {
        state.changeSeriesDays = msg.changeSeriesDays;
      }
      if (msg.analytics !== undefined || msg.changeSeries !== undefined) {
        if (msg.analytics !== undefined) state.analytics = msg.analytics;
        renderAnalytics();
      }
      if (Array.isArray(msg.notebooks)) {
        state.notebooks = msg.notebooks;
      }
      if (Array.isArray(msg.kernels)) {
        state.kernels = msg.kernels;
      }
      if (typeof msg.activeKernelId === 'string' && msg.activeKernelId) {
        state.activeKernelId = msg.activeKernelId;
      }
      if (Array.isArray(msg.sessions)) {
        state.sessions = msg.sessions;
      }
      if (typeof msg.activeSessionId === 'string' && msg.activeSessionId) {
        state.activeSessionId = msg.activeSessionId;
      }
      if (msg.notebook !== undefined) {
        state.currentNotebook = msg.notebook;
        state.currentRelPath = msg.relPath || '';
        markDirty(false);
        renderNotebookCells();
      }
      if (Array.isArray(msg.variables)) {
        state.variables = msg.variables;
      }
      syncNotebookSelectors();
      renderVariables();
      if (msg.error) setBanner(msg.error, true);
      else if (msg.notice) setBanner(msg.notice, false);
    } else if (msg.type === 'traces') {
      state.traces = Array.isArray(msg.traces) ? msg.traces : [];
      state.totalTraces = typeof msg.total === 'number' ? msg.total : state.traces.length;
      renderTraces();
    } else if (msg.type === 'analytics') {
      state.analytics = msg.report || null;
      if (msg.changeSeries !== undefined) state.changeSeries = msg.changeSeries;
      if (typeof msg.changeSeriesDays === 'number') state.changeSeriesDays = msg.changeSeriesDays;
      renderAnalytics();
    } else if (msg.type === 'changeSeries') {
      state.changeSeries = msg.changeSeries || null;
      if (typeof msg.changeSeriesDays === 'number') state.changeSeriesDays = msg.changeSeriesDays;
      renderDivergingBarChart();
    } else if (msg.type === 'kernels') {
      state.kernels = Array.isArray(msg.kernels) ? msg.kernels : [];
      if (typeof msg.activeKernelId === 'string' && msg.activeKernelId) {
        state.activeKernelId = msg.activeKernelId;
      }
      renderKernelSelector();
      if (msg.notice) setBanner(msg.notice, false);
    } else if (msg.type === 'notebookOpened') {
      state.currentRelPath = msg.relPath || '';
      state.currentNotebook = msg.notebook || null;
      if (Array.isArray(msg.notebooks)) state.notebooks = msg.notebooks;
      markDirty(false);
      syncNotebookSelectors();
      renderNotebookCells();
    } else if (msg.type === 'notebookSaved') {
      state.currentRelPath = msg.relPath || state.currentRelPath;
      if (msg.notebook) state.currentNotebook = msg.notebook;
      if (Array.isArray(msg.notebooks)) state.notebooks = msg.notebooks;
      markDirty(false);
      syncNotebookSelectors();
      setBanner('Saved ' + basename(state.currentRelPath), false);
    } else if (msg.type === 'cellExecuted') {
      state.runningCellIndex = null;
      if (msg.notebook) {
        state.currentNotebook = msg.notebook;
        markDirty(false);
      }
      if (typeof msg.sessionId === 'string' && msg.sessionId) {
        state.activeSessionId = msg.sessionId;
      }
      if (Array.isArray(msg.sessions)) state.sessions = msg.sessions;
      if (Array.isArray(msg.variables)) state.variables = msg.variables;
      syncNotebookSelectors();
      renderNotebookCells();
      renderVariables();
      if (msg.error) setBanner(msg.error, true);
      else setBanner('Cell executed in ' + fmtDur(msg.durationMs), false);
    } else if (msg.type === 'variables') {
      if (typeof msg.sessionId === 'string' && msg.sessionId) state.activeSessionId = msg.sessionId;
      state.variables = Array.isArray(msg.variables) ? msg.variables : [];
      if (Array.isArray(msg.sessions)) state.sessions = msg.sessions;
      syncNotebookSelectors();
      renderVariables();
    } else if (msg.type === 'notice') {
      state.runningCellIndex = null;
      setBanner(msg.text || '', Boolean(msg.isError));
      if (state.currentNotebook) renderNotebookCells();
    }
  });

  post('ready');
})();
</script>
</body>
</html>`
}
