import { buildWebviewCsp, escapeHtml } from './designHelpers'

/** Monochrome inline icons (currentColor) used for icon-only buttons with title tooltips. */
const ICON_NEW_FILE = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5z"/><path d="M9.5 1.5V5H13"/><path d="M8 7.5v4M6 9.5h4"/></svg>'
const ICON_NEW_BOARD = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1"/><path d="M8 6v4M6 8h4"/></svg>'
const ICON_REFRESH = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M13 2.5v2.5h-2.5"/></svg>'
const ICON_UP = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V3M4 7l4-4 4 4"/></svg>'
const ICON_DOWN = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v10M4 9l4 4 4-4"/></svg>'
const ICON_DUP = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="8.5" height="8.5" rx="1"/><path d="M11 5V3.5a1 1 0 0 0-1-1H3.5a1 1 0 0 0-1 1V10a1 1 0 0 0 1 1H5"/></svg>'
const ICON_DEL = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4"/></svg>'
const ICON_PLUS = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>'
const ICON_MINUS = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h10"/></svg>'
const ICON_UNDO = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3L2 6l3 3"/><path d="M2 6h7.5a4 4 0 0 1 0 8H6"/></svg>'
const ICON_COPY = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="8.5" height="8.5" rx="1"/><path d="M11 5V3.5a1 1 0 0 0-1-1H3.5a1 1 0 0 0-1 1V10a1 1 0 0 0 1 1H5"/></svg>'

/**
 * Build the 3-tab UniDesign Studio webview HTML (`Canvas`, `Tokens`, `Components & Bake`).
 * - Strict CSP with per-render cryptographic nonce
 * - Zero inline on* attributes
 * - Full HTML escaping & zero colored Unicode emojis
 */
export function buildStudioHtml(
    nonce: string,
    cspSource = "'self'",
    title = 'UniDesign Studio',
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
  :root {
    --bg: var(--vscode-editor-background);
    --fg: var(--vscode-editor-foreground, var(--vscode-foreground));
    --muted: var(--vscode-descriptionForeground);
    --panel-bg: var(--vscode-sideBar-background, var(--vscode-editor-background));
    --border: var(--vscode-panel-border, var(--vscode-widget-border));
    --input-bg: var(--vscode-input-background);
    --input-fg: var(--vscode-input-foreground);
    --input-border: var(--vscode-input-border, transparent);
    --btn-bg: var(--vscode-button-background);
    --btn-fg: var(--vscode-button-foreground);
    --btn-hover: var(--vscode-button-hoverBackground);
    --btn-sec-bg: var(--vscode-button-secondaryBackground);
    --btn-sec-fg: var(--vscode-button-secondaryForeground);
    --btn-sec-hover: var(--vscode-button-secondaryHoverBackground);
    --hover-bg: var(--vscode-list-hoverBackground);
    --active-bg: var(--vscode-list-activeSelectionBackground);
    --active-fg: var(--vscode-list-activeSelectionForeground);
    --ok-fg: var(--vscode-testing-iconPassed, var(--vscode-descriptionForeground));
    --err-fg: var(--vscode-errorForeground);
    --warn-fg: var(--vscode-editorWarning-foreground);
    --accent: var(--vscode-focusBorder);
    --mono: var(--vscode-editor-font-family);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
  }
  .studio-root {
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    background: var(--panel-bg);
    border-bottom: 1px solid var(--border);
    flex-wrap: wrap;
  }
  .topbar-group {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  /* L1 */
  .brand {
    font-weight: 600;
    font-size: 14px;
    color: var(--vscode-foreground);
    margin-right: 8px;
  }
  .tab-bar {
    display: flex;
    gap: 4px;
  }
  .tab-btn {
    background: transparent;
    border: none;
    border-bottom: 2px solid transparent;
    border-radius: 0;
    color: var(--muted);
    padding: 4px 8px;
    cursor: pointer;
    font-size: 13px;
  }
  .tab-btn:hover { background: transparent; color: var(--vscode-foreground); }
  .tab-btn.active {
    color: var(--vscode-foreground);
    border-bottom-color: var(--accent);
    font-weight: 600;
  }
  .pill {
    font-size: 12px;
    padding: 0 4px;
    border: none;
    background: transparent;
    color: var(--muted);
  }
  .pill.ok { color: var(--muted); }
  .pill.err { color: var(--err-fg); }
  .pill.warn { color: var(--warn-fg); }
  .notice {
    display: none;
    padding: 4px 12px;
    font-size: 12px;
    background: var(--vscode-inputValidation-infoBackground, var(--vscode-editorWidget-background));
    border-bottom: 1px solid var(--accent);
  }
  .notice.error {
    background: var(--vscode-inputValidation-errorBackground, var(--vscode-editorWidget-background));
    border-bottom-color: var(--err-fg);
    color: var(--err-fg);
  }
  button {
    cursor: pointer;
    border: 1px solid transparent;
    background: var(--btn-sec-bg);
    color: var(--btn-sec-fg);
    padding: 4px 8px;
    border-radius: 2px;
    font-family: inherit;
    font-size: 12px;
  }
  button:hover { background: var(--btn-sec-hover); }
  button:focus-visible { outline: 1px solid var(--accent); outline-offset: 1px; }
  button.primary {
    background: var(--btn-bg);
    color: var(--btn-fg);
  }
  button.primary:hover { background: var(--btn-hover); }
  /* Format toggles reuse the .primary class as "selected" state: render as a segment, not a CTA. */
  button[data-format].primary {
    background: var(--btn-sec-bg);
    color: var(--btn-sec-fg);
    border-color: var(--accent);
  }
  button.sm { padding: 2px 8px; font-size: 12px; }
  button.ghost {
    background: transparent;
    color: var(--vscode-icon-foreground, var(--fg));
    padding: 2px 4px;
    line-height: 0;
  }
  button.ghost:hover { background: var(--vscode-toolbar-hoverBackground); }
  button.tool-btn { background: transparent; color: var(--fg); }
  button.tool-btn:hover { background: var(--vscode-toolbar-hoverBackground); }
  button.tool-btn.active {
    background: var(--vscode-toolbar-activeBackground, var(--btn-sec-bg));
    color: var(--vscode-foreground);
    border-color: var(--accent);
    font-weight: 600;
  }
  input, select, textarea {
    background: var(--input-bg);
    color: var(--input-fg);
    border: 1px solid var(--input-border);
    border-radius: 2px;
    padding: 4px 8px;
    font-family: inherit;
    font-size: 12px;
  }
  input:focus, select:focus, textarea:focus { outline: 1px solid var(--accent); outline-offset: -1px; }
  input[type="color"] {
    padding: 0 2px;
    height: 24px;
    width: 32px;
  }
  textarea { font-family: var(--mono); resize: vertical; }
  .pane {
    display: none;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  .pane.active {
    display: flex;
    flex-direction: column;
  }
  /* Tab 1: Canvas 3-column workbench */
  .canvas-grid {
    display: grid;
    grid-template-columns: 232px 1fr 288px;
    flex: 1;
    min-height: 0;
  }
  .side-col {
    background: var(--panel-bg);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow-y: auto;
    padding: 12px;
    gap: 24px;
  }
  .side-col.right {
    border-right: none;
    border-left: 1px solid var(--border);
  }
  /* L2 */
  .sec-title {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: .04em;
    color: var(--muted);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
    min-height: 20px;
  }
  .sec-title .pill { text-transform: none; letter-spacing: 0; font-weight: 400; }
  .sec-actions { display: flex; align-items: center; gap: 2px; }
  .card {
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--bg);
    padding: 12px;
  }
  .side-col .card {
    border: none;
    background: transparent;
    padding: 0;
  }
  details.adv { grid-column: 1 / -1; }
  details.adv > summary {
    cursor: pointer;
    font-size: 12px;
    color: var(--muted);
    margin: 4px 0;
  }
  details.adv[open] > summary { margin-bottom: 8px; }
  details.adv > .prop-grid { margin-top: 4px; }
  .layer-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .layer-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    padding: 2px 8px;
    min-height: 24px;
    border-radius: 2px;
    cursor: pointer;
    border: 1px solid transparent;
  }
  .layer-row:hover { background: var(--hover-bg); }
  .layer-row.selected {
    background: var(--active-bg);
    color: var(--active-fg);
  }
  /* Row actions: revealed on hover / keyboard focus only. */
  .layer-row > button,
  .layer-row > .tool-row { visibility: hidden; }
  .layer-row:hover > button,
  .layer-row:focus-within > button,
  .layer-row.selected > button,
  .layer-row:hover > .tool-row,
  .layer-row:focus-within > .tool-row { visibility: visible; }
  #tokensTbody td:last-child button { visibility: hidden; }
  #tokensTbody tr:hover td:last-child button,
  #tokensTbody tr:focus-within td:last-child button { visibility: visible; }
  .layer-main {
    display: flex;
    align-items: center;
    gap: 8px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
  }
  .layer-type {
    font-size: 11px;
    font-family: var(--mono);
    color: var(--muted);
    min-width: 32px;
  }
  .layer-row.selected .layer-type { color: inherit; opacity: .8; }
  .center-col {
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--vscode-editorGroup-emptyBackground, var(--vscode-editor-background));
  }
  .canvas-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 8px;
    background: var(--panel-bg);
    border-bottom: 1px solid var(--border);
    flex-wrap: wrap;
  }
  .tool-row {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
  }
  .tool-sep {
    width: 1px;
    height: 16px;
    background: var(--border);
    margin: 0 4px;
  }
  details.insert-menu { position: relative; }
  details.insert-menu > summary {
    list-style: none;
    cursor: pointer;
    font-size: 12px;
    padding: 2px 8px;
    border-radius: 2px;
    background: var(--btn-sec-bg);
    color: var(--btn-sec-fg);
  }
  details.insert-menu > summary::-webkit-details-marker { display: none; }
  details.insert-menu[open] > .insert-items {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 20;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 144px;
    padding: 4px;
    background: var(--vscode-menu-background, var(--vscode-editorWidget-background));
    color: var(--vscode-menu-foreground, var(--fg));
    border: 1px solid var(--vscode-menu-border, var(--border));
    border-radius: 4px;
    box-shadow: 0 4px 12px var(--vscode-widget-shadow);
  }
  .insert-items button {
    text-align: left;
    background: transparent;
    color: inherit;
  }
  .insert-items button:hover { background: var(--vscode-menu-selectionBackground, var(--hover-bg)); color: var(--vscode-menu-selectionForeground, inherit); }
  .inline-drawer {
    display: none;
    padding: 8px;
    background: var(--panel-bg);
    border-bottom: 1px solid var(--border);
    gap: 8px;
    flex-direction: column;
  }
  .inline-drawer.open { display: flex; }
  .viewport-stage {
    position: relative;
    flex: 1;
    overflow: hidden;
    outline: none;
    user-select: none;
    background-image: radial-gradient(var(--vscode-editorIndentGuide-background1, var(--vscode-editorIndentGuide-background)) 1px, transparent 1px);
    background-size: 16px 16px;
    cursor: default;
  }
  .viewport-stage.tool-hand { cursor: grab; }
  .viewport-stage.tool-panning { cursor: grabbing; }
  .viewport-stage.tool-draw { cursor: crosshair; }
  .viewport-transform {
    position: absolute;
    left: 0;
    top: 0;
    transform-origin: 0 0;
    box-shadow: 0 8px 24px var(--vscode-widget-shadow);
  }
  .svg-layer-host {
    position: relative;
    pointer-events: none;
  }
  .svg-overlay-host {
    position: absolute;
    left: 0;
    top: 0;
    overflow: visible;
    pointer-events: all;
  }
  .starter-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 5;
    padding: 16px;
  }
  .starter-card {
    background: var(--vscode-editorWidget-background, var(--panel-bg));
    border: 1px solid var(--vscode-editorWidget-border, var(--border));
    border-radius: 4px;
    padding: 24px;
    max-width: 400px;
    text-align: center;
    box-shadow: 0 8px 24px var(--vscode-widget-shadow);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .starter-title {
    font-size: 14px;
    font-weight: 600;
  }
  .starter-desc {
    font-size: 12px;
    color: var(--muted);
  }
  .inline-text-editor {
    position: absolute;
    z-index: 10;
    display: none;
    background: var(--input-bg);
    color: var(--input-fg);
    border: 1px solid var(--accent);
    border-radius: 2px;
    padding: 2px 8px;
    outline: none;
    min-width: 120px;
  }
  .prop-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .field.full { grid-column: 1 / -1; }
  .field label {
    font-size: 12px;
    color: var(--muted);
  }
  .field input, .field select { width: 100%; min-width: 0; }
  .color-row {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .color-row input[type="text"] { flex: 1; min-width: 0; }
  .color-row input[type="color"] { width: 32px; flex-shrink: 0; }
  /* Tab 2 & Tab 3 scrollable views */
  .scroll-pane {
    flex: 1;
    overflow-y: auto;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .two-col {
    display: grid;
    grid-template-columns: 1.15fr 0.85fr;
    gap: 16px;
  }
  .three-col {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 16px;
  }
  .stack { display: flex; flex-direction: column; gap: 16px; }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }
  th, td {
    text-align: left;
    padding: 4px 8px;
    border-bottom: 1px solid var(--border);
    vertical-align: middle;
  }
  th {
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: .04em;
  }
  .swatch {
    display: inline-block;
    width: 12px;
    height: 12px;
    border-radius: 2px;
    border: 1px solid var(--vscode-widget-border, var(--border));
    vertical-align: middle;
    margin-right: 4px;
  }
  pre.code-box {
    margin: 0;
    padding: 8px;
    background: var(--vscode-textCodeBlock-background, var(--input-bg));
    border-radius: 4px;
    font-family: var(--mono);
    font-size: 12px;
    overflow: auto;
    max-height: 440px;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .chk-label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    cursor: pointer;
  }
  .empty-hint {
    color: var(--muted);
    font-size: 12px;
    padding: 4px 0;
  }
</style>
</head>
<body>
<div class="studio-root">
  <div class="topbar">
    <div class="topbar-group">
      <span class="brand">UniDesign</span>
      <select id="fileSelect" title="File"></select>
      <select id="pageSelect" title="Page"></select>
      <select id="boardSelect" title="Board"></select>
      <button id="btnStudioNewFile" type="button" class="ghost" title="New file" aria-label="New file">${ICON_NEW_FILE}</button>
      <button id="btnStudioNewBoard" type="button" class="ghost" title="New board" aria-label="New board">${ICON_NEW_BOARD}</button>
    </div>
    <div class="topbar-group">
      <div class="tab-bar">
        <button id="tabBtnCanvas" type="button" class="tab-btn active" data-tab="canvas">Canvas</button>
        <button id="tabBtnTokens" type="button" class="tab-btn" data-tab="tokens">Tokens</button>
        <button id="tabBtnComponents" type="button" class="tab-btn" data-tab="components" title="Components, bake &amp; Penpot">Components</button>
      </div>
      <span id="connPill" class="pill">Connecting</span>
      <button id="btnStudioRefresh" type="button" class="ghost" title="Refresh" aria-label="Refresh">${ICON_REFRESH}</button>
    </div>
  </div>

  <div id="noticeBanner" class="notice"></div>

  <!-- TAB 1: CANVAS -->
  <div id="paneCanvas" class="pane active">
    <div class="canvas-grid">
      <!-- Left Layer Tree -->
      <div class="side-col">
        <div class="card">
          <div class="sec-title">
            <span>Layers <span id="layerCountBadge" class="pill">0</span></span>
            <span class="sec-actions">
              <button id="btnLayerUp" type="button" class="ghost" title="Move up" aria-label="Move up">${ICON_UP}</button>
              <button id="btnLayerDown" type="button" class="ghost" title="Move down" aria-label="Move down">${ICON_DOWN}</button>
              <button id="btnLayerDup" type="button" class="ghost" title="Duplicate" aria-label="Duplicate">${ICON_DUP}</button>
              <button id="btnLayerDel" type="button" class="ghost" title="Delete" aria-label="Delete">${ICON_DEL}</button>
            </span>
          </div>
          <div id="layerTreeList" class="layer-list">
            <div class="empty-hint">No active board.</div>
          </div>
        </div>
        <div class="card">
          <div class="sec-title">
            <span>Where used</span>
            <button id="btnLoadWhereUsed" type="button" class="sm" title="Find inbound pointer references">Find</button>
          </div>
          <div id="whereUsedList" class="empty-hint">Not queried.</div>
        </div>
      </div>

      <!-- Center SVG Viewport -->
      <div class="center-col">
        <div class="canvas-toolbar">
          <div class="tool-row">
            <div id="toolModeBar" class="tool-row">
              <button id="toolSelect" type="button" class="sm tool-btn active" data-tool="select" title="Select (V)">Select</button>
              <button id="toolHand" type="button" class="sm tool-btn" data-tool="hand" title="Hand (H)">Hand</button>
              <button id="toolRect" type="button" class="sm tool-btn" data-tool="rect" title="Rectangle (R)">Rect</button>
              <button id="toolFrame" type="button" class="sm tool-btn" data-tool="frame" title="Frame (F)">Frame</button>
              <button id="toolEllipse" type="button" class="sm tool-btn" data-tool="ellipse" title="Ellipse (O)">Ellipse</button>
              <button id="toolText" type="button" class="sm tool-btn" data-tool="text" title="Text (T)">Text</button>
              <button id="toolLine" type="button" class="sm tool-btn" data-tool="line" title="Line (L)">Line</button>
            </div>
            <span class="tool-sep"></span>
            <details class="insert-menu">
              <summary title="Insert a shape at the default position">Insert</summary>
              <div class="insert-items">
                <button id="btnAddFrame" type="button" class="sm">Frame</button>
                <button id="btnAddRect" type="button" class="sm">Rectangle</button>
                <button id="btnAddEllipse" type="button" class="sm">Ellipse</button>
                <button id="btnAddText" type="button" class="sm">Text</button>
                <button id="btnAddPath" type="button" class="sm">Path</button>
                <button id="btnAddLine" type="button" class="sm">Line</button>
                <button id="btnAddImage" type="button" class="sm">Image</button>
                <button id="btnAddInstance" type="button" class="sm">Component instance</button>
                <button id="btnImportSvg" type="button" class="sm">Import SVG…</button>
              </div>
            </details>
          </div>
          <div class="tool-row">
            <label class="chk-label" title="Snap to 8px grid"><input id="toggleSnapGrid" type="checkbox" checked /> Snap</label>
            <label class="chk-label" title="Show flex/grid layout overlay"><input id="toggleLayoutOverlay" type="checkbox" checked /> Layout</label>
            <span class="tool-sep"></span>
            <button id="btnZoomOut" type="button" class="ghost" title="Zoom out" aria-label="Zoom out">${ICON_MINUS}</button>
            <span id="zoomLabel" class="pill" title="Zoom">100%</span>
            <button id="btnZoomIn" type="button" class="ghost" title="Zoom in" aria-label="Zoom in">${ICON_PLUS}</button>
            <button id="btnZoomReset" type="button" class="sm" title="Reset zoom">Fit</button>
            <span class="tool-sep"></span>
            <button id="btnCanvasUndo" type="button" class="ghost" title="Undo" aria-label="Undo">${ICON_UNDO}</button>
            <button id="btnCanvasDup" type="button" class="ghost" title="Duplicate selection" aria-label="Duplicate selection">${ICON_DUP}</button>
            <button id="btnCanvasDel" type="button" class="ghost" title="Delete selection" aria-label="Delete selection">${ICON_DEL}</button>
          </div>
        </div>

        <div id="importSvgDrawer" class="inline-drawer">
          <div class="sec-title"><span>Import SVG</span></div>
          <div class="tool-row">
            <input id="importSvgName" type="text" placeholder="Board name" style="flex:1;" />
            <label class="chk-label"><input id="importSvgReplace" type="checkbox" /> Replace current board</label>
            <button id="btnRunImportSvg" type="button" class="sm">Import</button>
            <button id="btnCancelImportSvg" type="button" class="sm">Cancel</button>
          </div>
          <textarea id="importSvgText" rows="4" placeholder="Paste &lt;svg&gt;...&lt;/svg&gt;"></textarea>
        </div>

        <div id="canvasStage" class="viewport-stage" tabindex="0">
          <div id="canvasTransform" class="viewport-transform" style="display:none;">
            <div id="svgRenderHost" class="svg-layer-host"></div>
            <svg id="svgOverlayHost" class="svg-overlay-host" xmlns="http://www.w3.org/2000/svg"></svg>
            <input id="inlineTextEditor" class="inline-text-editor" type="text" />
          </div>
          <div id="canvasStarterOverlay" class="starter-overlay">
            <div class="starter-card">
              <div class="starter-title">No board yet</div>
              <div class="tool-row" style="justify-content:center;">
                <button id="btnStarterBlankBoard" type="button" class="primary">New Board</button>
                <button id="btnStarterWireframe" type="button" title="Start from a wireframe card template">From Template</button>
                <button id="btnStarterImportSvg" type="button">Import SVG</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Right Property Inspector -->
      <div class="side-col right">
        <div id="nodeInspectorCard" class="card">
          <div class="sec-title"><span>Shape</span><span id="propNodeTypeBadge" class="pill">none</span></div>
          <div id="noNodeSelectedHint" class="empty-hint">Select a shape to edit.</div>
          <div id="nodeInspectorFields" class="prop-grid" style="display:none;">
            <div class="field full"><label>Name</label><input id="propNodeName" type="text" /></div>
            <div class="field"><label>X</label><input id="propX" type="number" /></div>
            <div class="field"><label>Y</label><input id="propY" type="number" /></div>
            <div class="field"><label>W</label><input id="propW" type="number" /></div>
            <div class="field"><label>H</label><input id="propH" type="number" /></div>
            <div class="field"><label>Rotation</label><input id="propRot" type="number" /></div>
            <div class="field"><label title="0 to 1">Opacity</label><input id="propOpacity" type="number" step="0.05" min="0" max="1" /></div>
            <div class="field full">
              <label>Fill</label>
              <div class="color-row">
                <input id="propFillPicker" type="color" value="#3b82f6" />
                <input id="propFillHex" type="text" />
              </div>
            </div>
            <div class="field full">
              <label>Stroke</label>
              <div class="color-row">
                <input id="propStrokePicker" type="color" value="#1d4ed8" />
                <input id="propStrokeHex" type="text" />
              </div>
            </div>
            <div class="field"><label>Stroke width</label><input id="propStrokeWidth" type="number" min="0" /></div>
            <div class="field"><label>Radius</label><input id="propRx" type="number" min="0" /></div>
            <div class="field full"><label>Text</label><input id="propText" type="text" /></div>
            <div class="field"><label>Font size</label><input id="propFontSize" type="number" min="4" /></div>
            <div class="field"><label>Weight</label><input id="propFontWeight" type="text" /></div>
            <div class="field full"><label>Font family</label><input id="propFontFamily" type="text" /></div>
            <div class="field full"><label>Font material</label><select id="propFontMaterialSelect"></select></div>
            <div class="field full"><label>Image material</label><select id="propMaterialSelect"></select></div>
            <div class="field">
              <label>Layout</label>
              <select id="propLayoutMode">
                <option value="none">none</option>
                <option value="flex">flex</option>
                <option value="grid">grid</option>
              </select>
            </div>
            <div class="field"><label>&nbsp;</label><label class="chk-label"><input id="propNodeVisible" type="checkbox" checked /> Visible</label></div>
            <details class="adv">
              <summary>Advanced</summary>
              <div class="prop-grid">
                <div class="field full"><label>Path data (d)</label><input id="propPathData" type="text" /></div>
                <div class="field full"><label>Material pointer</label><input id="propMaterialPtrId" type="text" /></div>
                <div class="field full"><label>Layout props (JSON)</label><input id="propCssLayoutProps" type="text" /></div>
              </div>
            </details>
            <div class="field full"><button id="btnApplyNodeProps" type="button" class="primary">Apply</button></div>

            <div class="field full" style="margin-top:16px;">
              <div class="sec-title"><span>Token bindings</span></div>
              <div class="tool-row">
                <select id="bindPropSelect" style="width:88px;" title="Property">
                  <option value="fill">fill</option>
                  <option value="stroke">stroke</option>
                  <option value="opacity">opacity</option>
                  <option value="rx">rx</option>
                  <option value="fontSize">fontSize</option>
                  <option value="fontFamily">fontFamily</option>
                  <option value="width">width</option>
                  <option value="height">height</option>
                </select>
                <select id="bindTokenSelect" style="flex:1;min-width:0;" title="Token"></select>
                <button id="btnBindToken" type="button" class="sm">Bind</button>
              </div>
              <div id="tokenBindingsList" class="layer-list" style="margin-top:4px;"></div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="sec-title"><span>Board</span></div>
          <div class="prop-grid">
            <div class="field full"><label>Name</label><input id="boardNameInput" type="text" /></div>
            <div class="field"><label>W</label><input id="boardWidthInput" type="number" /></div>
            <div class="field"><label>H</label><input id="boardHeightInput" type="number" /></div>
            <div class="field full">
              <label>Background</label>
              <div class="color-row">
                <input id="boardBgPicker" type="color" value="#0f172a" />
                <input id="boardBgInput" type="text" value="#0f172a" />
              </div>
            </div>
            <div class="field">
              <label>Layout</label>
              <select id="boardLayoutModeSelect">
                <option value="none">none</option>
                <option value="flex">flex</option>
                <option value="grid">grid</option>
              </select>
            </div>
            <div class="field">
              <label>Token set</label>
              <select id="boardTokenSetSelect"></select>
            </div>
            <details class="adv">
              <summary>Advanced</summary>
              <div class="prop-grid">
                <div class="field full"><label>Layout props (JSON)</label><input id="boardCssLayoutInput" type="text" placeholder='{"flexDirection":"row","gap":12}' /></div>
              </div>
            </details>
            <div class="field full"><button id="btnSaveBoardMeta" type="button" class="sm">Save board</button></div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <!-- TAB 2: W3C DESIGN TOKENS -->
  <div id="paneTokens" class="pane">
    <div class="scroll-pane">
      <div class="card">
        <div class="tool-row" style="justify-content:space-between;gap:8px;">
          <div class="tool-row" style="gap:8px;">
            <select id="tokenSetSelect" title="Token set"></select>
            <label class="chk-label" style="color:var(--muted);">Inherits</label>
            <select id="tokenParentSetSelect" title="Parent set (inheritance)"></select>
            <input id="tokenThemeGroupInput" type="text" placeholder="Theme (e.g. dark)" title="Theme group" style="width:128px;" />
            <button id="btnSaveTokenSetMeta" type="button" class="sm">Save set</button>
          </div>
          <button id="btnToggleNewTokenSet" type="button" class="sm">New set</button>
        </div>
        <div id="newTokenSetForm" class="tool-row" style="display:none;margin-top:12px;gap:8px;">
          <input id="newTokenSetName" type="text" placeholder="Name" />
          <input id="newTokenSetSlug" type="text" placeholder="Slug (optional)" />
          <select id="newTokenSetParent" title="Parent set"></select>
          <button id="btnCreateTokenSet" type="button" class="sm">Create</button>
        </div>
      </div>

      <div class="two-col">
        <div class="stack">
          <div class="card">
            <div class="sec-title"><span>Tokens</span><span id="tokenEntryCount" class="pill">0</span></div>
            <table>
              <thead>
                <tr><th>Path</th><th>Type</th><th>Value</th><th>Resolved</th><th></th></tr>
              </thead>
              <tbody id="tokensTbody"></tbody>
            </table>
          </div>

          <div class="card">
            <div class="sec-title"><span>Edit token</span></div>
            <div class="prop-grid">
              <div class="field"><label>Path</label><input id="tokenPathInput" type="text" placeholder="color.brand.primary" title="Dot notation path" /></div>
              <div class="field">
                <label>Type</label>
                <select id="tokenTypeSelect">
                  <option value="color">color</option>
                  <option value="dimension">dimension</option>
                  <option value="fontFamily">fontFamily</option>
                  <option value="fontWeight">fontWeight</option>
                  <option value="number">number</option>
                  <option value="borderRadius">borderRadius</option>
                  <option value="shadow">shadow</option>
                  <option value="typography">typography</option>
                </select>
              </div>
              <div class="field full">
                <label title="Hex, dimension, or {group.token} alias">Value</label>
                <div class="color-row">
                  <input id="tokenColorPicker" type="color" value="#3b82f6" />
                  <input id="tokenValueInput" type="text" placeholder="#3b82f6 · 16px · {color.primary}" />
                </div>
              </div>
              <div class="field full"><label>Description</label><input id="tokenDescInput" type="text" placeholder="Optional" /></div>
              <div class="field full"><button id="btnUpsertToken" type="button" class="primary">Save token</button></div>
            </div>
          </div>

          <div class="card">
            <div class="sec-title"><span>Contrast</span><span id="contrastOutput" class="pill">-</span></div>
            <div class="tool-row" style="margin-bottom:8px;gap:8px;">
              <input id="contrastFgInput" type="text" value="#f8fafc" title="Foreground" style="width:96px;" />
              <input id="contrastBgInput" type="text" value="#0f172a" title="Background" style="width:96px;" />
              <button id="btnCheckContrast" type="button" class="sm" title="Check WCAG AA/AAA ratio">Check</button>
            </div>
            <div id="contrastPairsList" class="empty-hint">No contrast pairs.</div>
          </div>
        </div>

        <div class="card" style="display:flex;flex-direction:column;gap:8px;">
          <div class="sec-title">
            <span>Export</span>
            <div class="tool-row">
              <button id="btnCompileCss" type="button" class="sm primary" data-format="css">CSS</button>
              <button id="btnCompileTailwind" type="button" class="sm" data-format="tailwind">Tailwind</button>
              <button id="btnCompileTs" type="button" class="sm" data-format="ts">TS</button>
              <button id="btnCompileW3c" type="button" class="sm" data-format="w3c">W3C JSON</button>
              <button id="btnCopyCompiled" type="button" class="ghost" title="Copy to clipboard" aria-label="Copy to clipboard">${ICON_COPY}</button>
            </div>
          </div>
          <pre id="compiledTokenCode" class="code-box">// Select a token set.</pre>
          <div class="sec-title" style="margin-top:8px;"><span>Warnings</span></div>
          <div id="resolvedWarningsList" class="empty-hint">None</div>
        </div>
      </div>
    </div>
  </div>

  <!-- TAB 3: COMPONENTS & BAKE -->
  <div id="paneComponents" class="pane">
    <div class="scroll-pane">
      <div class="three-col">
        <!-- Master Components -->
        <div class="card" style="display:flex;flex-direction:column;gap:12px;">
          <div class="sec-title" style="margin-bottom:0;"><span>Components</span><span id="compCountBadge" class="pill">0</span></div>
          <div id="componentsList" class="layer-list">
            <div class="empty-hint">No components yet.</div>
          </div>
          <div class="tool-row" style="gap:8px;" title="Position for new instances">
            <label class="chk-label" style="color:var(--muted);">Insert at</label>
            <input id="instXInput" type="number" value="40" title="X" style="width:64px;" />
            <input id="instYInput" type="number" value="40" title="Y" style="width:64px;" />
          </div>
          <details class="adv">
            <summary>Edit component</summary>
            <div class="prop-grid">
              <div class="field"><label>Name</label><input id="compNameInput" type="text" placeholder="PrimaryButton" /></div>
              <div class="field"><label>Variant group</label><input id="compVariantGroupInput" type="text" placeholder="button" /></div>
              <input id="compIdInput" type="hidden" />
              <div class="field full">
                <label>Nodes (JSON)</label>
                <textarea id="compNodesJsonInput" rows="4" placeholder='[{"type":"rect","width":140,"height":40}]'></textarea>
              </div>
              <div class="field full tool-row">
                <button id="btnSnapshotSelectionToComp" type="button" class="sm">From selection</button>
                <button id="btnSaveComponent" type="button" class="sm">Save component</button>
              </div>
            </div>
          </details>
        </div>

        <!-- Bake to productRoot -->
        <div class="card" style="display:flex;flex-direction:column;gap:12px;">
          <div class="sec-title" style="margin-bottom:0;"><span>Bake</span></div>
          <div class="tool-row" style="gap:8px;">
            <label class="chk-label"><input id="bakeTargetSvg" type="checkbox" checked /> SVG</label>
            <label class="chk-label"><input id="bakeTargetW3c" type="checkbox" checked /> W3C</label>
            <label class="chk-label"><input id="bakeTargetCss" type="checkbox" checked /> CSS</label>
            <label class="chk-label"><input id="bakeTargetTailwind" type="checkbox" checked /> Tailwind</label>
            <label class="chk-label"><input id="bakeTargetTs" type="checkbox" checked /> TS</label>
            <label class="chk-label"><input id="bakeTargetHtml" type="checkbox" checked /> HTML</label>
          </div>
          <div class="prop-grid">
            <div class="field full"><label title="Relative to productRoot">Output dir</label><input id="bakeOutDirInput" type="text" placeholder="design/my-system" /></div>
            <div class="field full"><label>Spec title</label><input id="bakeTitleInput" type="text" placeholder="Design System Spec" /></div>
            <div class="field full"><label class="chk-label" title="Remove internal editor anchors from output"><input id="bakeStripAnchors" type="checkbox" checked /> Strip editor anchors</label></div>
            <div class="field full"><button id="btnRunBake" type="button" class="primary">Bake to productRoot</button></div>
          </div>
          <div id="bakeSummaryBox" class="empty-hint">Not baked yet.</div>
          <table>
            <thead><tr><th>Kind</th><th>Path</th><th>Size</th></tr></thead>
            <tbody id="bakeArtifactsTbody"></tbody>
          </table>
        </div>

        <!-- Penpot Bridge -->
        <div class="card" style="display:flex;flex-direction:column;gap:12px;">
          <div class="sec-title" style="margin-bottom:0;">
            <span>Penpot</span>
            <span id="penpotStatusBadge" class="pill">Unconfigured</span>
          </div>
          <div class="prop-grid">
            <div class="field full"><label>Base URL</label><input id="penpotBaseUrl" type="text" placeholder="https://design.penpot.app" /></div>
            <div class="field full"><label>Access token</label><input id="penpotAccessToken" type="password" placeholder="Optional" /></div>
            <details class="adv">
              <summary>Advanced</summary>
              <div class="prop-grid">
                <div class="field"><label>MCP URL</label><input id="penpotMcpUrl" type="text" placeholder="http://localhost:4401/mcp" /></div>
                <div class="field"><label>Plugin WS URL</label><input id="penpotPluginWsUrl" type="text" placeholder="ws://localhost:4402" /></div>
                <div class="field full"><label>Team ID</label><input id="penpotTeamId" type="text" placeholder="Optional" /></div>
              </div>
            </details>
            <div class="field full tool-row">
              <button id="btnSavePenpotConfig" type="button" class="sm">Save</button>
              <button id="btnRefreshPenpotStatus" type="button" class="sm">Check status</button>
            </div>
          </div>

          <div>
            <div class="sec-title"><span>Sync</span></div>
            <div class="prop-grid">
              <div class="field full"><label>Penpot file ID</label><input id="penpotPullFileId" type="text" placeholder="File to pull" /></div>
              <div class="field full"><label>Local name</label><input id="penpotPullName" type="text" placeholder="Optional" /></div>
              <div class="field full"><button id="btnPenpotPull" type="button" class="sm">Pull</button></div>
              <div class="field full"><label title="Commit comment or Penpot target ID">Push comment</label><input id="penpotPushComment" type="text" placeholder="Sync from UniDesign" /></div>
              <div class="field full"><button id="btnPenpotPush" type="button" class="sm">Push active file</button></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</div>

<script nonce="${safeNonce}">
(function () {
  const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage: function () {} };

  const state = {
    tab: 'canvas',
    tool: 'select',
    spacePressed: false,
    files: [],
    pages: [],
    boards: [],
    activeFileId: '',
    activePageId: '',
    activeBoardId: '',
    activeBoard: null,
    boardSvg: '',
    boardCss: '',
    boardRevision: 0,
    autoCreatingBoardRev: 0,
    selectedNodeId: '',
    tokenSets: [],
    activeTokenSetId: '',
    activeCompileFormat: 'css',
    resolvedTokens: null,
    projectedTokens: null,
    components: [],
    penpotStatus: null,
    imageMaterials: [],
    fontMaterials: [],
    zoom: 1,
    panX: 48,
    panY: 36,
    snapGrid: true,
    showLayoutOverlay: true,
    undoStack: [],
    drag: null,
    drawPreview: null,
    inspectorSaveTimer: null,
    inlineEditNodeId: '',
  };

  window.addEventListener('error', function (ev) {
    const detail = (ev && (ev.message || (ev.error && ev.error.message))) || 'Unexpected client error';
    showNotice('Client error: ' + detail, true);
  });

  window.addEventListener('unhandledrejection', function (ev) {
    const reason = ev && ev.reason;
    const detail = (reason && reason.message) ? reason.message : String(reason || 'Unhandled rejection');
    showNotice('Client error: ' + detail, true);
  });

  function post(type, payload) {
    vscode.postMessage(Object.assign({ type: type }, payload || {}));
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function showNotice(text, isError) {
    const el = document.getElementById('noticeBanner');
    if (!text) {
      el.style.display = 'none';
      el.textContent = '';
      el.className = 'notice';
      return;
    }
    el.style.display = 'block';
    el.textContent = String(text);
    el.className = isError ? 'notice error' : 'notice';
  }

  function switchTab(tab) {
    state.tab = tab;
    const tabs = ['canvas', 'tokens', 'components'];
    for (const t of tabs) {
      const btnId = t === 'canvas' ? 'tabBtnCanvas' : (t === 'tokens' ? 'tabBtnTokens' : 'tabBtnComponents');
      const paneId = t === 'canvas' ? 'paneCanvas' : (t === 'tokens' ? 'paneTokens' : 'paneComponents');
      document.getElementById(btnId).classList.toggle('active', t === tab);
      document.getElementById(paneId).classList.toggle('active', t === tab);
    }
    post('tabChanged', { tab: tab });
  }

  function cloneNodes(nodes) {
    return JSON.parse(JSON.stringify(Array.isArray(nodes) ? nodes : []));
  }

  function pushUndo() {
    if (!state.activeBoard) return;
    state.undoStack.push(cloneNodes(state.activeBoard.nodes));
    if (state.undoStack.length > 30) state.undoStack.shift();
  }

  function findNode(nodes, id) {
    if (!Array.isArray(nodes) || !id) return null;
    for (const n of nodes) {
      if (n.id === id) return n;
      if (Array.isArray(n.children)) {
        const hit = findNode(n.children, id);
        if (hit) return hit;
      }
    }
    return null;
  }

  function flattenNodes(nodes, depth) {
    const out = [];
    if (!Array.isArray(nodes)) return out;
    for (const n of nodes) {
      out.push({ node: n, depth: depth || 0 });
      if (Array.isArray(n.children) && n.children.length > 0) {
        const kids = flattenNodes(n.children, (depth || 0) + 1);
        for (const k of kids) out.push(k);
      }
    }
    return out;
  }

  function updateNodeInList(nodes, id, patch) {
    return (nodes || []).map(function (n) {
      if (n.id === id) return Object.assign({}, n, patch);
      if (Array.isArray(n.children)) {
        return Object.assign({}, n, { children: updateNodeInList(n.children, id, patch) });
      }
      return n;
    });
  }

  function deleteNodeInList(nodes, id) {
    const out = [];
    for (const n of (nodes || [])) {
      if (n.id === id) continue;
      if (Array.isArray(n.children)) {
        out.push(Object.assign({}, n, { children: deleteNodeInList(n.children, id) }));
      } else {
        out.push(n);
      }
    }
    return out;
  }

  function duplicateNodeInList(nodes, id) {
    let createdId = '';
    const out = [];
    for (const n of (nodes || [])) {
      if (n.id === id) {
        const copy = cloneNodes([n])[0];
        copy.id = n.id + '-copy-' + Math.random().toString(36).slice(2, 6);
        copy.name = (n.name || 'Shape') + ' Copy';
        copy.x = Number(n.x || 0) + 16;
        copy.y = Number(n.y || 0) + 16;
        createdId = copy.id;
        out.push(n, copy);
        continue;
      }
      if (Array.isArray(n.children)) {
        const res = duplicateNodeInList(n.children, id);
        if (res.createdId) createdId = res.createdId;
        out.push(Object.assign({}, n, { children: res.nodes }));
      } else {
        out.push(n);
      }
    }
    return { nodes: out, createdId: createdId };
  }

  function reorderNodeInList(nodes, id, dir) {
    const idx = (nodes || []).findIndex(function (n) { return n.id === id; });
    if (idx !== -1) {
      const copy = nodes.slice();
      const item = copy.splice(idx, 1)[0];
      const nextIdx = dir === 'up' ? Math.max(0, idx - 1) : Math.min(copy.length, idx + 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    }
    return (nodes || []).map(function (n) {
      if (Array.isArray(n.children)) {
        return Object.assign({}, n, { children: reorderNodeInList(n.children, id, dir) });
      }
      return n;
    });
  }

  function snap(val) {
    const n = Number(val || 0);
    if (!state.snapGrid) return Math.round(n);
    return Math.round(n / 8) * 8;
  }

  function commitBoardNodes(nextNodes, persist) {
    if (!state.activeBoard) return;
    state.boardRevision += 1;
    state.activeBoard.nodes = nextNodes;
    renderCanvasStage();
    renderLayerTree();
    renderNodeInspector();
    if (persist) {
      if (state.activeBoard.id && state.activeBoard.id !== '__pending__') {
        post('saveBoardNodes', {
          boardId: state.activeBoard.id,
          nodes: nextNodes,
          rev: state.boardRevision,
        });
      }
    }
  }

  function renderSelectors() {
    const fileSel = document.getElementById('fileSelect');
    clearNode(fileSel);
    if (state.files.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(No Files)';
      fileSel.appendChild(opt);
    } else {
      for (const f of state.files) {
        const opt = document.createElement('option');
        opt.value = f.id;
        opt.textContent = f.name || f.id;
        opt.selected = f.id === state.activeFileId;
        fileSel.appendChild(opt);
      }
    }

    const pageSel = document.getElementById('pageSelect');
    clearNode(pageSel);
    if (state.pages.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(No Pages)';
      pageSel.appendChild(opt);
    } else {
      for (const p of state.pages) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name || p.id;
        opt.selected = p.id === state.activePageId;
        pageSel.appendChild(opt);
      }
    }

    const boardSel = document.getElementById('boardSelect');
    clearNode(boardSel);
    if (state.boards.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(No Boards)';
      boardSel.appendChild(opt);
    } else {
      for (const b of state.boards) {
        const opt = document.createElement('option');
        opt.value = b.id;
        opt.textContent = b.name + ' (' + b.width + 'x' + b.height + ')';
        opt.selected = b.id === state.activeBoardId;
        boardSel.appendChild(opt);
      }
    }

    // Populate material pickers
    const imgSel = document.getElementById('propMaterialSelect');
    clearNode(imgSel);
    const imgDefault = document.createElement('option');
    imgDefault.value = '';
    imgDefault.textContent = 'None';
    imgSel.appendChild(imgDefault);
    for (const m of state.imageMaterials) {
      const opt = document.createElement('option');
      opt.value = m.pointerId || m.id;
      opt.textContent = m.title || m.pointerId || m.id;
      imgSel.appendChild(opt);
    }

    const fontSel = document.getElementById('propFontMaterialSelect');
    clearNode(fontSel);
    const fontDefault = document.createElement('option');
    fontDefault.value = '';
    fontDefault.textContent = 'None';
    fontSel.appendChild(fontDefault);
    for (const m of state.fontMaterials) {
      const opt = document.createElement('option');
      opt.value = m.title || '';
      opt.textContent = m.title || m.pointerId || m.id;
      fontSel.appendChild(opt);
    }
  }

  function renderLayerTree() {
    const host = document.getElementById('layerTreeList');
    clearNode(host);
    const board = state.activeBoard;
    if (!board) {
      document.getElementById('layerCountBadge').textContent = '0';
      const empty = document.createElement('div');
      empty.className = 'empty-hint';
      empty.textContent = 'No active board.';
      host.appendChild(empty);
      return;
    }
    const flat = flattenNodes(board.nodes || [], 0);
    document.getElementById('layerCountBadge').textContent = String(flat.length);
    if (flat.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-hint';
      empty.textContent = 'Empty board.';
      host.appendChild(empty);
      return;
    }

    for (const entry of flat) {
      const n = entry.node;
      const row = document.createElement('div');
      row.className = 'layer-row' + (n.id === state.selectedNodeId ? ' selected' : '');
      row.style.paddingLeft = (6 + entry.depth * 12) + 'px';

      const main = document.createElement('div');
      main.className = 'layer-main';
      const tag = document.createElement('span');
      tag.className = 'layer-type';
      tag.textContent = n.type === 'component_instance' ? 'comp' : n.type;
      const lbl = document.createElement('span');
      lbl.textContent = n.name || n.id;
      main.appendChild(tag);
      main.appendChild(lbl);

      const visBtn = document.createElement('button');
      visBtn.type = 'button';
      visBtn.className = 'sm';
      visBtn.textContent = n.visible === false ? 'Show' : 'Hide';
      visBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        pushUndo();
        const next = updateNodeInList(board.nodes || [], n.id, { visible: n.visible === false });
        commitBoardNodes(next, true);
      });

      row.appendChild(main);
      row.appendChild(visBtn);
      row.addEventListener('click', function () {
        state.selectedNodeId = n.id;
        renderLayerTree();
        renderCanvasStage();
        renderNodeInspector();
      });
      host.appendChild(row);
    }
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        el.setAttribute(k, String(attrs[k]));
      }
    }
    return el;
  }

  function getResolvedFlatTokens() {
    const flat = {};
    if (state.resolvedTokens && state.resolvedTokens.tokens) {
      for (const k of Object.keys(state.resolvedTokens.tokens)) {
        const entry = state.resolvedTokens.tokens[k];
        if (entry && 'value' in entry) flat[k] = entry.value;
      }
    }
    if (state.resolvedTokens && state.resolvedTokens.flatValues) {
      Object.assign(flat, state.resolvedTokens.flatValues);
    }
    return flat;
  }

  function resolveNodeProp(node, prop, flatTokens, fallback) {
    if (node && node.tokenBindings && node.tokenBindings[prop]) {
      const cleaned = String(node.tokenBindings[prop]).replace(/^\\{|\\}$/g, '').trim();
      if (cleaned && cleaned in flatTokens) return flatTokens[cleaned];
    }
    const direct = node ? node[prop] : undefined;
    if (typeof direct === 'string') {
      const m = /^\\{([^}]+)\\}$/.exec(direct.trim());
      if (m && m[1].trim() in flatTokens) return flatTokens[m[1].trim()];
    }
    return (direct !== undefined && direct !== '') ? direct : fallback;
  }

  function getNodeBounds(node) {
    const x = Number(node.x || 0);
    const y = Number(node.y || 0);
    if (node.type === 'line') {
      const x2 = Number(node.x2 !== undefined ? node.x2 : x + Number(node.width || 140));
      const y2 = Number(node.y2 !== undefined ? node.y2 : y);
      const minX = Math.min(x, x2);
      const minY = Math.min(y, y2);
      const spanW = Math.abs(x2 - x);
      const spanH = Math.abs(y2 - y);
      return {
        x: minX,
        y: spanYPad(minY, spanH),
        width: Math.max(12, spanW),
        height: Math.max(12, spanH),
      };
    }
    return {
      x: x,
      y: y,
      width: Math.max(12, Number(node.width || 24)),
      height: Math.max(12, Number(node.height || 24)),
    };
  }

  function spanYPad(minY, spanH) {
    return spanH < 12 ? minY - Math.round((12 - spanH) / 2) : minY;
  }

  function renderShapeToSvg(node, resolvedFlatTokens) {
    if (!node || node.visible === false) return null;
    const flat = resolvedFlatTokens || {};
    const x = Number(node.x || 0);
    const y = Number(node.y || 0);
    const w = Math.max(1, Number(node.width || 1));
    const h = Math.max(1, Number(node.height || 1));
    const opacity = Number(resolveNodeProp(node, 'opacity', flat, 1));
    const fill = String(resolveNodeProp(node, 'fill', flat, node.type === 'path' ? 'none' : '#3b82f6'));
    const strokeDefault = node.type === 'line' ? '#94a3b8' : (node.type === 'path' ? '#f59e0b' : 'none');
    const stroke = String(resolveNodeProp(node, 'stroke', flat, strokeDefault));
    const strokeWidth = Number(resolveNodeProp(node, 'strokeWidth', flat, (node.type === 'line' || node.type === 'path') ? 2 : 1));
    const rx = Number(resolveNodeProp(node, 'rx', flat, 0));
    const rot = Number(node.rotation || 0);
    const cx = x + w / 2;
    const cy = y + h / 2;

    const gAttrs = { 'data-node-id': node.id, opacity: isNaN(opacity) ? 1 : opacity };
    if (rot !== 0) {
      gAttrs.transform = 'rotate(' + rot + ' ' + cx + ' ' + cy + ')';
    }
    const g = svgEl('g', gAttrs);

    if (node.type === 'rect' || node.type === 'frame') {
      g.appendChild(svgEl('rect', {
        x: x,
        y: y,
        width: w,
        height: h,
        rx: rx,
        fill: fill,
        stroke: stroke,
        'stroke-width': strokeWidth,
      }));
    } else if (node.type === 'ellipse') {
      g.appendChild(svgEl('ellipse', {
        cx: cx,
        cy: cy,
        rx: w / 2,
        ry: h / 2,
        fill: fill,
        stroke: stroke,
        'stroke-width': strokeWidth,
      }));
    } else if (node.type === 'text') {
      const fontSize = Number(resolveNodeProp(node, 'fontSize', flat, 16));
      const fontFamily = String(resolveNodeProp(node, 'fontFamily', flat, 'Inter, system-ui, sans-serif'));
      const fontWeight = String(resolveNodeProp(node, 'fontWeight', flat, '400'));
      const align = String(node.textAlign || 'left').toLowerCase();
      const anchor = align === 'center' ? 'middle' : (align === 'right' ? 'end' : 'start');
      const tx = anchor === 'middle' ? x + w / 2 : (anchor === 'end' ? x + w : x);
      const rawText = String(node.text !== undefined ? node.text : (node.name || 'Text'));
      const lines = rawText.split(/\\r?\\n/);
      const textEl = svgEl('text', {
        x: tx,
        y: y + fontSize,
        'font-size': fontSize,
        'font-family': fontFamily,
        'font-weight': fontWeight,
        'text-anchor': anchor,
        fill: fill,
      });
      if (lines.length <= 1) {
        textEl.textContent = rawText;
      } else {
        for (let i = 0; i < lines.length; i += 1) {
          const tspan = svgEl('tspan', { x: tx, dy: i === 0 ? 0 : Math.round(fontSize * 1.3) });
          tspan.textContent = lines[i];
          textEl.appendChild(tspan);
        }
      }
      g.appendChild(textEl);
    } else if (node.type === 'path') {
      const d = String(node.pathData || 'M 0 0 L 40 40');
      g.appendChild(svgEl('path', {
        d: d,
        transform: 'translate(' + x + ' ' + y + ')',
        fill: fill,
        stroke: stroke,
        'stroke-width': strokeWidth,
      }));
    } else if (node.type === 'line') {
      const x2 = Number(node.x2 !== undefined ? node.x2 : x + w);
      const y2 = Number(node.y2 !== undefined ? node.y2 : y);
      g.appendChild(svgEl('line', {
        x1: x,
        y1: y,
        x2: x2,
        y2: y2,
        stroke: stroke === 'none' ? '#94a3b8' : stroke,
        'stroke-width': Math.max(1, strokeWidth),
      }));
    } else if (node.type === 'image') {
      g.appendChild(svgEl('rect', {
        x: x,
        y: y,
        width: w,
        height: h,
        rx: rx,
        fill: fill,
        stroke: stroke,
        'stroke-width': strokeWidth,
      }));
      g.appendChild(svgEl('line', {
        x1: x,
        y1: y,
        x2: x + w,
        y2: y + h,
        stroke: '#64748b',
        'stroke-width': 1,
        'stroke-dasharray': '3 3',
      }));
      g.appendChild(svgEl('line', {
        x1: x + w,
        y1: y,
        x2: x,
        y2: y + h,
        stroke: '#64748b',
        'stroke-width': 1,
        'stroke-dasharray': '3 3',
      }));
      const imgLbl = svgEl('text', { x: x + 8, y: y + 18, 'font-size': 11, fill: '#cbd5e1' });
      imgLbl.textContent = String(node.materialPtrId || node.name || 'Image');
      g.appendChild(imgLbl);
    } else if (node.type === 'component_instance') {
      const comp = (state.components || []).find(function (c) { return c.id === node.componentId; });
      if (comp && Array.isArray(comp.nodes) && comp.nodes.length > 0) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const cn of comp.nodes) {
          const cx0 = Number(cn.x || 0);
          const cy0 = Number(cn.y || 0);
          const cw0 = Math.max(1, Number(cn.width || 1));
          const ch0 = Math.max(1, Number(cn.height || 1));
          if (cx0 < minX) minX = cx0;
          if (cy0 < minY) minY = cy0;
          if (cx0 + cw0 > maxX) maxX = cx0 + cw0;
          if (cy0 + ch0 > maxY) maxY = cy0 + ch0;
        }
        const cw = Math.max(1, maxX - minX);
        const ch = Math.max(1, maxY - minY);
        const sx = w / cw;
        const sy = h / ch;
        const inner = svgEl('g', {
          transform: 'translate(' + x + ' ' + y + ') scale(' + sx + ' ' + sy + ') translate(' + (-minX) + ' ' + (-minY) + ')',
        });
        for (const cn of comp.nodes) {
          const ov = (node.overrides && node.overrides[cn.id] && typeof node.overrides[cn.id] === 'object')
            ? Object.assign({}, cn, node.overrides[cn.id])
            : cn;
          const childEl = renderShapeToSvg(ov, flat);
          if (childEl) inner.appendChild(childEl);
        }
        g.appendChild(inner);
        if (stroke && stroke !== 'none') {
          g.appendChild(svgEl('rect', {
            x: x,
            y: y,
            width: w,
            height: h,
            rx: rx,
            fill: 'none',
            stroke: stroke,
            'stroke-width': strokeWidth,
            'stroke-dasharray': '3 2',
          }));
        }
      } else {
        g.appendChild(svgEl('rect', {
          x: x,
          y: y,
          width: w,
          height: h,
          rx: rx,
          fill: fill,
          stroke: stroke,
          'stroke-width': strokeWidth,
        }));
        const instLbl = svgEl('text', {
          x: x + 8,
          y: y + Math.min(h - 6, 20),
          'font-size': 11,
          fill: '#e0e7ff',
          'font-family': 'Inter, system-ui, sans-serif',
        });
        instLbl.textContent = String(node.name || 'Instance');
        g.appendChild(instLbl);
      }
    }

    if (Array.isArray(node.children)) {
      for (const ch of node.children) {
        const childSvg = renderShapeToSvg(ch, flat);
        if (childSvg) g.appendChild(childSvg);
      }
    }

    return g;
  }

  function renderCanvasStage() {
    const transformEl = document.getElementById('canvasTransform');
    const starterEl = document.getElementById('canvasStarterOverlay');
    const renderHost = document.getElementById('svgRenderHost');
    const overlay = document.getElementById('svgOverlayHost');
    document.getElementById('zoomLabel').textContent = Math.round(state.zoom * 100) + '%';
    transformEl.style.transform = 'translate(' + state.panX + 'px, ' + state.panY + 'px) scale(' + state.zoom + ')';

    const board = state.activeBoard;
    clearNode(renderHost);
    clearNode(overlay);

    if (!board) {
      transformEl.style.display = 'none';
      if (starterEl) starterEl.style.display = 'flex';
      return;
    }

    transformEl.style.display = 'block';
    if (starterEl) starterEl.style.display = 'none';

    const bw = Math.max(1, Number(board.width || 800));
    const bh = Math.max(1, Number(board.height || 600));
    renderHost.style.width = bw + 'px';
    renderHost.style.height = bh + 'px';
    overlay.setAttribute('width', String(bw));
    overlay.setAttribute('height', String(bh));
    overlay.setAttribute('viewBox', '0 0 ' + bw + ' ' + bh);

    // Instant live client-side SVG rendering (zero stale server-SVG lag)
    const liveSvg = svgEl('svg', {
      xmlns: 'http://www.w3.org/2000/svg',
      width: bw,
      height: bh,
      viewBox: '0 0 ' + bw + ' ' + bh,
    });
    liveSvg.appendChild(svgEl('rect', {
      x: 0,
      y: 0,
      width: bw,
      height: bh,
      fill: board.background || '#0f172a',
    }));
    const flatTokens = getResolvedFlatTokens();
    for (const node of (board.nodes || [])) {
      const shapeEl = renderShapeToSvg(node, flatTokens);
      if (shapeEl) liveSvg.appendChild(shapeEl);
    }
    renderHost.appendChild(liveSvg);

    // Board Flex/Grid overlay badge & border
    if (state.showLayoutOverlay && board.layoutMode && board.layoutMode !== 'none') {
      overlay.appendChild(svgEl('rect', {
        x: 1,
        y: 1,
        width: bw - 2,
        height: bh - 2,
        fill: 'none',
        stroke: '#0ea5e9',
        'stroke-width': 1,
        'stroke-dasharray': '6 4',
        'pointer-events': 'none',
      }));
      const badge = svgEl('rect', { x: 6, y: 6, width: 84, height: 18, rx: 3, fill: '#0ea5e9', opacity: '0.9', 'pointer-events': 'none' });
      const label = svgEl('text', { x: 12, y: 18, fill: '#ffffff', 'font-size': '10', 'font-family': 'monospace', 'pointer-events': 'none' });
      label.textContent = 'BOARD:' + String(board.layoutMode).toUpperCase();
      overlay.appendChild(badge);
      overlay.appendChild(label);
    }

    // Interactive hit-targets & layout overlays for every node
    const flat = flattenNodes(board.nodes || [], 0);
    for (const entry of flat) {
      const n = entry.node;
      if (n.visible === false) continue;
      const b = getNodeBounds(n);

      const hit = svgEl('rect', {
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        fill: 'transparent',
        stroke: n.id === state.selectedNodeId ? 'none' : 'rgba(148,163,184,0.12)',
        'stroke-width': 1,
        'pointer-events': 'all',
        'data-hit-id': n.id,
        'data-node-type': n.type,
        style: state.tool === 'select' ? 'cursor:move;' : 'cursor:inherit;',
      });
      overlay.appendChild(hit);

      if (state.showLayoutOverlay && n.layoutMode && n.layoutMode !== 'none') {
        const nx = Number(n.x || 0);
        const ny = Number(n.y || 0);
        const nw = Math.max(8, Number(n.width || 24));
        const nh = Math.max(8, Number(n.height || 24));
        const frameOutline = svgEl('rect', {
          x: nx,
          y: ny,
          width: nw,
          height: nh,
          fill: 'none',
          stroke: '#38bdf8',
          'stroke-width': 1,
          'stroke-dasharray': '4 3',
          'pointer-events': 'none',
        });
        const tagBg = svgEl('rect', {
          x: nx,
          y: Math.max(0, ny - 15),
          width: 54,
          height: 14,
          rx: 2,
          fill: '#0284c7',
          'pointer-events': 'none',
        });
        const tagTxt = svgEl('text', {
          x: nx + 4,
          y: Math.max(10, ny - 5),
          fill: '#ffffff',
          'font-size': '9',
          'font-family': 'monospace',
          'pointer-events': 'none',
        });
        tagTxt.textContent = String(n.layoutMode).toUpperCase();
        overlay.appendChild(frameOutline);
        overlay.appendChild(tagBg);
        overlay.appendChild(tagTxt);
      }
    }

    // Selection box & 4 corner resize handles
    const sel = findNode(board.nodes || [], state.selectedNodeId);
    if (sel) {
      const sb = getNodeBounds(sel);
      const sx = sb.x;
      const sy = sb.y;
      const sw = sb.width;
      const sh = sb.height;
      overlay.appendChild(svgEl('rect', {
        x: sx,
        y: sy,
        width: sw,
        height: sh,
        fill: 'none',
        stroke: '#38bdf8',
        'stroke-width': 1.5,
        'pointer-events': 'none',
      }));
      const handles = [
        { k: 'nw', hx: sx - 4, hy: sy - 4, cur: 'nwse-resize' },
        { k: 'ne', hx: sx + sw - 4, hy: sy - 4, cur: 'nesw-resize' },
        { k: 'sw', hx: sx - 4, hy: sy + sh - 4, cur: 'nesw-resize' },
        { k: 'se', hx: sx + sw - 4, hy: sy + sh - 4, cur: 'nwse-resize' },
      ];
      for (const h of handles) {
        overlay.appendChild(svgEl('rect', {
          x: h.hx,
          y: h.hy,
          width: 8,
          height: 8,
          rx: 1,
          fill: '#ffffff',
          stroke: '#0284c7',
          'stroke-width': 1.5,
          'pointer-events': 'all',
          'data-handle': h.k,
          style: 'cursor:' + h.cur + ';',
        }));
      }
    }

    // Rubber-band preview during interactive draw gesture
    if (state.drawPreview) {
      const p = state.drawPreview;
      if (p.shapeType === 'line') {
        overlay.appendChild(svgEl('line', {
          x1: p.x1,
          y1: p.y1,
          x2: p.x2,
          y2: p.y2,
          stroke: '#38bdf8',
          'stroke-width': 2,
          'stroke-dasharray': '5 3',
          'pointer-events': 'none',
          'data-draw-preview': 'true',
        }));
      } else if (p.shapeType === 'ellipse') {
        overlay.appendChild(svgEl('ellipse', {
          x: p.x,
          y: p.y,
          cx: p.x + p.width / 2,
          cy: p.y + p.height / 2,
          rx: Math.max(1, p.width / 2),
          ry: Math.max(1, p.height / 2),
          fill: 'rgba(56, 189, 248, 0.14)',
          stroke: '#38bdf8',
          'stroke-width': 1.5,
          'stroke-dasharray': '5 3',
          'pointer-events': 'none',
          'data-draw-preview': 'true',
        }));
      } else {
        overlay.appendChild(svgEl('rect', {
          x: p.x,
          y: p.y,
          width: Math.max(1, p.width),
          height: Math.max(1, p.height),
          fill: 'rgba(56, 189, 248, 0.14)',
          stroke: '#38bdf8',
          'stroke-width': 1.5,
          'stroke-dasharray': '5 3',
          'pointer-events': 'none',
          'data-draw-preview': 'true',
        }));
      }
    }
  }

  function renderBoardInspector() {
    const b = state.activeBoard;
    document.getElementById('boardNameInput').value = b ? (b.name || '') : '';
    document.getElementById('boardWidthInput').value = b ? String(b.width || 800) : '800';
    document.getElementById('boardHeightInput').value = b ? String(b.height || 600) : '600';
    const bg = (b && b.background) ? b.background : '#0f172a';
    document.getElementById('boardBgInput').value = bg;
    if (/^#[0-9a-fA-F]{6}$/.test(bg)) document.getElementById('boardBgPicker').value = bg;
    document.getElementById('boardLayoutModeSelect').value = (b && b.layoutMode) ? b.layoutMode : 'none';
    document.getElementById('boardCssLayoutInput').value = b && b.cssLayoutProps ? JSON.stringify(b.cssLayoutProps) : '{}';

    const tsSel = document.getElementById('boardTokenSetSelect');
    clearNode(tsSel);
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = '(None)';
    tsSel.appendChild(noneOpt);
    for (const ts of state.tokenSets) {
      const opt = document.createElement('option');
      opt.value = ts.id;
      opt.textContent = ts.name || ts.slug;
      opt.selected = Boolean(b && b.tokenSetId === ts.id);
      tsSel.appendChild(opt);
    }
  }

  function renderNodeInspector() {
    const board = state.activeBoard;
    const node = board ? findNode(board.nodes || [], state.selectedNodeId) : null;
    const hint = document.getElementById('noNodeSelectedHint');
    const fields = document.getElementById('nodeInspectorFields');
    const badge = document.getElementById('propNodeTypeBadge');

    if (!node) {
      badge.textContent = 'none';
      hint.style.display = 'block';
      fields.style.display = 'none';
      return;
    }

    badge.textContent = node.type;
    hint.style.display = 'none';
    fields.style.display = 'grid';

    document.getElementById('propNodeName').value = node.name || '';
    document.getElementById('propX').value = String(node.x ?? 0);
    document.getElementById('propY').value = String(node.y ?? 0);
    document.getElementById('propW').value = String(node.width ?? 100);
    document.getElementById('propH').value = String(node.height ?? 100);
    document.getElementById('propRot').value = String(node.rotation ?? 0);
    document.getElementById('propOpacity').value = String(node.opacity ?? 1);

    const fill = node.fill || '#3b82f6';
    document.getElementById('propFillHex').value = fill;
    if (/^#[0-9a-fA-F]{6}$/.test(fill)) document.getElementById('propFillPicker').value = fill;

    const stroke = node.stroke || 'none';
    document.getElementById('propStrokeHex').value = stroke;
    if (/^#[0-9a-fA-F]{6}$/.test(stroke)) document.getElementById('propStrokePicker').value = stroke;

    document.getElementById('propStrokeWidth').value = String(node.strokeWidth ?? 1);
    document.getElementById('propRx').value = String(node.rx ?? 0);
    document.getElementById('propText').value = node.text || '';
    document.getElementById('propFontSize').value = String(node.fontSize ?? 16);
    document.getElementById('propFontWeight').value = String(node.fontWeight ?? '400');
    document.getElementById('propFontFamily').value = node.fontFamily || '';
    document.getElementById('propPathData').value = node.pathData || '';
    document.getElementById('propMaterialPtrId').value = node.materialPtrId || '';
    document.getElementById('propLayoutMode').value = node.layoutMode || 'none';
    document.getElementById('propNodeVisible').checked = node.visible !== false;
    document.getElementById('propCssLayoutProps').value = node.cssLayoutProps ? JSON.stringify(node.cssLayoutProps) : '{}';

    // Populate available tokens for binding
    const bindSel = document.getElementById('bindTokenSelect');
    clearNode(bindSel);
    const flatTok = state.resolvedTokens && state.resolvedTokens.tokens ? Object.keys(state.resolvedTokens.tokens) : [];
    const optEmpty = document.createElement('option');
    optEmpty.value = '';
    optEmpty.textContent = flatTok.length ? '-- Select Token --' : '(No resolved tokens)';
    bindSel.appendChild(optEmpty);
    for (const tp of flatTok) {
      const opt = document.createElement('option');
      opt.value = '{' + tp + '}';
      opt.textContent = tp;
      bindSel.appendChild(opt);
    }

    const bindList = document.getElementById('tokenBindingsList');
    clearNode(bindList);
    const bindings = node.tokenBindings || {};
    const keys = Object.keys(bindings);
    if (keys.length === 0) {
      const e = document.createElement('div');
      e.className = 'empty-hint';
      e.textContent = 'No token bindings.';
      bindList.appendChild(e);
    } else {
      for (const propKey of keys) {
        const row = document.createElement('div');
        row.className = 'layer-row';
        const txt = document.createElement('span');
        txt.textContent = propKey + ' -> ' + bindings[propKey];
        const unbind = document.createElement('button');
        unbind.type = 'button';
        unbind.className = 'sm';
        unbind.textContent = 'Unbind';
        unbind.addEventListener('click', function () {
          pushUndo();
          const nextBindings = Object.assign({}, bindings);
          delete nextBindings[propKey];
          const nextNodes = updateNodeInList(board.nodes || [], node.id, { tokenBindings: nextBindings });
          commitBoardNodes(nextNodes, true);
        });
        row.appendChild(txt);
        row.appendChild(unbind);
        bindList.appendChild(row);
      }
    }
  }

  function flattenW3CTree(tree, prefix, inheritedType) {
    const out = [];
    if (!tree || typeof tree !== 'object') return out;
    for (const k of Object.keys(tree)) {
      if (k.startsWith('$')) continue;
      const v = tree[k];
      const nextPath = prefix ? prefix + '.' + k : k;
      const gType = (v && typeof v === 'object' && typeof v.$type === 'string') ? v.$type : (inheritedType || '');
      if (v && typeof v === 'object' && '$value' in v) {
        out.push({ path: nextPath, type: v.$type || gType || 'unknown', value: v.$value, description: v.$description || '' });
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        const kids = flattenW3CTree(v, nextPath, gType);
        for (const item of kids) out.push(item);
      }
    }
    return out;
  }

  function setTokenAtPath(tree, dotPath, leaf) {
    const parts = dotPath.split('.').map(function (p) { return p.trim(); }).filter(Boolean);
    if (parts.length === 0) return tree;
    const root = JSON.parse(JSON.stringify(tree || {}));
    let cur = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i];
      if (!cur[seg] || typeof cur[seg] !== 'object' || '$value' in cur[seg]) cur[seg] = {};
      cur = cur[seg];
    }
    cur[parts[parts.length - 1]] = leaf;
    return root;
  }

  function deleteTokenAtPath(tree, dotPath) {
    const parts = dotPath.split('.').map(function (p) { return p.trim(); }).filter(Boolean);
    if (parts.length === 0) return tree;
    const root = JSON.parse(JSON.stringify(tree || {}));
    let cur = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      cur = cur[parts[i]];
      if (!cur || typeof cur !== 'object') return root;
    }
    delete cur[parts[parts.length - 1]];
    return root;
  }

  function renderTokensTab() {
    const setSel = document.getElementById('tokenSetSelect');
    const parentSel = document.getElementById('tokenParentSetSelect');
    const newParentSel = document.getElementById('newTokenSetParent');
    clearNode(setSel);
    clearNode(parentSel);
    clearNode(newParentSel);

    const noneParent1 = document.createElement('option');
    noneParent1.value = '';
    noneParent1.textContent = '(No Parent)';
    parentSel.appendChild(noneParent1);

    const noneParent2 = document.createElement('option');
    noneParent2.value = '';
    noneParent2.textContent = '(No Parent)';
    newParentSel.appendChild(noneParent2);

    if (state.tokenSets.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(No Token Sets)';
      setSel.appendChild(opt);
    } else {
      for (const ts of state.tokenSets) {
        const opt = document.createElement('option');
        opt.value = ts.id;
        opt.textContent = ts.name + ' [' + ts.slug + ']';
        opt.selected = ts.id === state.activeTokenSetId;
        setSel.appendChild(opt);

        if (ts.id !== state.activeTokenSetId) {
          const pOpt = document.createElement('option');
          pOpt.value = ts.id;
          pOpt.textContent = ts.name;
          parentSel.appendChild(pOpt);
        }
        const npOpt = document.createElement('option');
        npOpt.value = ts.id;
        npOpt.textContent = ts.name;
        newParentSel.appendChild(npOpt);
      }
    }

    const activeSet = state.tokenSets.find(function (t) { return t.id === state.activeTokenSetId; }) || null;
    if (activeSet) {
      parentSel.value = activeSet.parentSetId || '';
      document.getElementById('tokenThemeGroupInput').value = activeSet.themeGroup || '';
    }

    const tbody = document.getElementById('tokensTbody');
    clearNode(tbody);
    const entries = activeSet ? flattenW3CTree(activeSet.tokens, '', '') : [];
    document.getElementById('tokenEntryCount').textContent = String(entries.length);

    if (entries.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 5;
      td.className = 'empty-hint';
      td.textContent = activeSet ? 'No token entries in this set.' : 'Create or select a token set.';
      tr.appendChild(td);
      tbody.appendChild(tr);
    } else {
      const resolvedMap = (state.resolvedTokens && state.resolvedTokens.tokens) || {};
      for (const e of entries) {
        const tr = document.createElement('tr');
        const res = resolvedMap[e.path];
        const resolvedVal = res ? res.value : e.value;

        const tdPath = document.createElement('td');
        tdPath.textContent = e.path;
        const tdType = document.createElement('td');
        tdType.textContent = e.type;
        const tdRaw = document.createElement('td');
        tdRaw.textContent = typeof e.value === 'string' ? e.value : JSON.stringify(e.value);

        const tdRes = document.createElement('td');
        if (typeof resolvedVal === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(resolvedVal.trim())) {
          const sw = document.createElement('span');
          sw.className = 'swatch';
          sw.style.background = resolvedVal.trim();
          tdRes.appendChild(sw);
        }
        const resTxt = document.createElement('span');
        resTxt.textContent = typeof resolvedVal === 'string' ? resolvedVal : JSON.stringify(resolvedVal);
        tdRes.appendChild(resTxt);

        const tdAct = document.createElement('td');
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'sm';
        editBtn.textContent = 'Edit';
        editBtn.addEventListener('click', function () {
          document.getElementById('tokenPathInput').value = e.path;
          document.getElementById('tokenTypeSelect').value = e.type || 'color';
          document.getElementById('tokenValueInput').value = typeof e.value === 'string' ? e.value : JSON.stringify(e.value);
          document.getElementById('tokenDescInput').value = e.description || '';
        });
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'sm';
        delBtn.textContent = 'Delete';
        delBtn.style.marginLeft = '4px';
        delBtn.addEventListener('click', function () {
          if (!activeSet) return;
          const nextTree = deleteTokenAtPath(activeSet.tokens, e.path);
          post('saveTokenSet', { id: activeSet.id, tokens: nextTree });
        });
        tdAct.appendChild(editBtn);
        tdAct.appendChild(delBtn);

        tr.appendChild(tdPath);
        tr.appendChild(tdType);
        tr.appendChild(tdRaw);
        tr.appendChild(tdRes);
        tr.appendChild(tdAct);
        tbody.appendChild(tr);
      }
    }

    // Compiled preview & format buttons
    const fmtBtns = ['btnCompileCss', 'btnCompileTailwind', 'btnCompileTs', 'btnCompileW3c'];
    for (const id of fmtBtns) {
      const b = document.getElementById(id);
      b.classList.toggle('primary', b.getAttribute('data-format') === state.activeCompileFormat);
    }
    document.getElementById('compiledTokenCode').textContent =
      (state.projectedTokens && state.projectedTokens.code) || '// No compiled token output available.';

    const warns = (state.resolvedTokens && state.resolvedTokens.warnings) || [];
    document.getElementById('resolvedWarningsList').textContent = warns.length ? warns.join(' | ') : 'None';

    const pairsEl = document.getElementById('contrastPairsList');
    const pairs = (state.resolvedTokens && state.resolvedTokens.contrastPairs) || [];
    clearNode(pairsEl);
    if (pairs.length === 0) {
      pairsEl.textContent = 'No contrast pairs.';
    } else {
      for (const p of pairs) {
        const div = document.createElement('div');
        div.textContent = p.foregroundPath + ' (' + p.foregroundHex + ') on ' + p.backgroundPath + ' (' + p.backgroundHex + '): ' + Number(p.ratio).toFixed(2) + ':1 [AA:' + (p.aa ? 'PASS' : 'FAIL') + ' AAA:' + (p.aaa ? 'PASS' : 'FAIL') + ']';
        pairsEl.appendChild(div);
      }
    }
  }

  function renderComponentsAndBridgeTab() {
    const list = document.getElementById('componentsList');
    clearNode(list);
    document.getElementById('compCountBadge').textContent = String(state.components.length);
    if (state.components.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-hint';
      empty.textContent = 'No components yet.';
      list.appendChild(empty);
    } else {
      for (const c of state.components) {
        const row = document.createElement('div');
        row.className = 'layer-row';
        const main = document.createElement('div');
        main.className = 'layer-main';
        const nm = document.createElement('span');
        nm.textContent = c.name + (c.variantGroup ? ' [' + c.variantGroup + ']' : '');
        main.appendChild(nm);

        const acts = document.createElement('div');
        acts.className = 'tool-row';
        const instBtn = document.createElement('button');
        instBtn.type = 'button';
        instBtn.className = 'sm';
        instBtn.textContent = 'Insert';
        instBtn.title = 'Insert an instance on the active board';
        instBtn.addEventListener('click', function () {
          post('instantiateComponent', {
            componentId: c.id,
            boardId: state.activeBoardId,
            x: Number(document.getElementById('instXInput').value || 40),
            y: Number(document.getElementById('instYInput').value || 40),
          });
        });
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'sm';
        editBtn.textContent = 'Edit';
        editBtn.addEventListener('click', function () {
          document.getElementById('compIdInput').value = c.id;
          document.getElementById('compNameInput').value = c.name || '';
          document.getElementById('compVariantGroupInput').value = c.variantGroup || '';
          document.getElementById('compNodesJsonInput').value = JSON.stringify(c.nodes || [], null, 2);
        });
        acts.appendChild(instBtn);
        acts.appendChild(editBtn);
        row.appendChild(main);
        row.appendChild(acts);
        list.appendChild(row);
      }
    }

    const ps = state.penpotStatus;
    const badge = document.getElementById('penpotStatusBadge');
    if (!ps || !ps.configured) {
      badge.textContent = 'Unconfigured';
      badge.className = 'pill';
    } else if (ps.reachability === 'reachable') {
      badge.textContent = 'Live';
      badge.title = ps.latencyMs ? 'Latency ' + ps.latencyMs + ' ms' : '';
      badge.className = 'pill ok';
    } else if (ps.reachability === 'auth_error') {
      badge.textContent = 'Auth error';
      badge.className = 'pill err';
    } else {
      badge.textContent = 'Unreachable';
      badge.className = 'pill warn';
    }
    if (ps && ps.baseUrl && !document.getElementById('penpotBaseUrl').value) {
      document.getElementById('penpotBaseUrl').value = ps.baseUrl;
    }
    if (ps && ps.mcpUrl && !document.getElementById('penpotMcpUrl').value) {
      document.getElementById('penpotMcpUrl').value = ps.mcpUrl;
    }
    if (ps && ps.pluginWsUrl && !document.getElementById('penpotPluginWsUrl').value) {
      document.getElementById('penpotPluginWsUrl').value = ps.pluginWsUrl;
    }
  }

  function applyFullState(msg) {
    const conn = document.getElementById('connPill');
    conn.textContent = msg.connected ? 'Online' : 'Offline';
    conn.className = 'pill ' + (msg.connected ? 'ok' : 'err');
    conn.title = msg.serverUrl || '';

    if (msg.error) showNotice(msg.error, true);
    else showNotice('', false);

    const wasPending = Boolean(state.activeBoard && state.activeBoard.id === '__pending__');
    const localPendingNodes = wasPending && state.activeBoard ? cloneNodes(state.activeBoard.nodes || []) : null;
    const activeDragNodes = (state.drag && (state.drag.mode === 'move' || state.drag.mode === 'resize') && state.activeBoard)
      ? cloneNodes(state.activeBoard.nodes || [])
      : null;

    state.files = Array.isArray(msg.files) ? msg.files : [];
    state.pages = Array.isArray(msg.pages) ? msg.pages : [];
    state.boards = Array.isArray(msg.boards) ? msg.boards : [];
    state.activeFileId = msg.activeFileId || '';
    state.activePageId = msg.activePageId || '';
    state.activeBoardId = msg.activeBoardId || '';
    state.activeBoard = msg.activeBoard || null;
    state.boardSvg = msg.boardSvg || '';
    state.boardCss = msg.boardCss || '';
    state.tokenSets = Array.isArray(msg.tokenSets) ? msg.tokenSets : [];
    state.activeTokenSetId = msg.activeTokenSetId || '';
    if (msg.activeCompileFormat) state.activeCompileFormat = msg.activeCompileFormat;
    state.resolvedTokens = msg.resolvedTokens || null;
    state.projectedTokens = msg.projectedTokens || null;
    state.components = Array.isArray(msg.components) ? msg.components : [];
    state.penpotStatus = msg.penpotStatus || null;
    state.imageMaterials = Array.isArray(msg.imageMaterials) ? msg.imageMaterials : [];
    state.fontMaterials = Array.isArray(msg.fontMaterials) ? msg.fontMaterials : [];

    if (wasPending && state.activeBoard && localPendingNodes && state.boardRevision > state.autoCreatingBoardRev) {
      state.activeBoard.nodes = localPendingNodes;
      post('saveBoardNodes', {
        boardId: state.activeBoard.id,
        nodes: localPendingNodes,
        rev: state.boardRevision,
      });
    } else if (activeDragNodes && state.activeBoard && state.drag && state.drag.boardId === state.activeBoard.id) {
      state.activeBoard.nodes = activeDragNodes;
    }

    if (state.activeBoard && state.selectedNodeId && !findNode(state.activeBoard.nodes || [], state.selectedNodeId)) {
      state.selectedNodeId = '';
    }
    if (msg.tab) switchTab(msg.tab);

    renderSelectors();
    renderLayerTree();
    renderCanvasStage();
    renderBoardInspector();
    renderNodeInspector();
    renderTokensTab();
    renderComponentsAndBridgeTab();
  }

  function buildShapeNode(type, existingCount, opts) {
    const o = opts || {};
    const idx = existingCount + 1;
    const id = o.id || ('shape-' + type + '-' + Date.now().toString(36) + '-' + idx);
    const x = o.x !== undefined ? o.x : snap(40 + ((idx * 24) % 180));
    const y = o.y !== undefined ? o.y : snap(40 + ((idx * 20) % 140));
    let node = {
      id: id,
      name: o.name || (type + ' ' + idx),
      type: type,
      x: x,
      y: y,
      width: o.width !== undefined ? o.width : 140,
      height: o.height !== undefined ? o.height : 90,
      opacity: 1,
      visible: true,
    };
    if (type === 'frame') {
      node = Object.assign(node, {
        name: o.name || ('Frame ' + idx),
        width: o.width !== undefined ? o.width : 240,
        height: o.height !== undefined ? o.height : 160,
        fill: o.fill || '#1e293b',
        stroke: o.stroke || '#475569',
        strokeWidth: 1,
        rx: 8,
        layoutMode: 'flex',
        cssLayoutProps: { flexDirection: 'row', gap: 12 },
        children: [],
      });
    } else if (type === 'rect') {
      node = Object.assign(node, {
        name: o.name || ('Rect ' + idx),
        fill: o.fill || '#3b82f6',
        stroke: o.stroke || '#1d4ed8',
        strokeWidth: 1,
        rx: 6,
      });
    } else if (type === 'ellipse') {
      node = Object.assign(node, {
        name: o.name || ('Ellipse ' + idx),
        width: o.width !== undefined ? o.width : 100,
        height: o.height !== undefined ? o.height : 100,
        fill: o.fill || '#10b981',
        stroke: o.stroke || '#047857',
        strokeWidth: 1,
      });
    } else if (type === 'text') {
      node = Object.assign(node, {
        name: o.name || ('Text ' + idx),
        width: o.width !== undefined ? o.width : 180,
        height: o.height !== undefined ? o.height : 36,
        text: o.text || 'Heading Text',
        fontSize: o.fontSize || 20,
        fontFamily: 'Inter, sans-serif',
        fontWeight: '600',
        fill: o.fill || '#f8fafc',
      });
    } else if (type === 'path') {
      node = Object.assign(node, {
        name: o.name || ('Path ' + idx),
        width: o.width !== undefined ? o.width : 120,
        height: o.height !== undefined ? o.height : 80,
        pathData: 'M 10 60 Q 60 10 110 60',
        fill: 'none',
        stroke: '#f59e0b',
        strokeWidth: 2,
      });
    } else if (type === 'line') {
      const lw = o.width !== undefined ? o.width : 140;
      node = Object.assign(node, {
        name: o.name || ('Line ' + idx),
        width: lw,
        height: o.height !== undefined ? o.height : 4,
        x2: o.x2 !== undefined ? o.x2 : (x + lw),
        y2: o.y2 !== undefined ? o.y2 : y,
        stroke: '#94a3b8',
        strokeWidth: 2,
      });
    } else if (type === 'image') {
      const firstImg = state.imageMaterials[0];
      node = Object.assign(node, {
        name: o.name || ('Image ' + idx),
        width: o.width !== undefined ? o.width : 160,
        height: o.height !== undefined ? o.height : 120,
        fill: '#334155',
        stroke: '#64748b',
        strokeWidth: 1,
        materialPtrId: firstImg ? (firstImg.pointerId || firstImg.id) : '',
      });
    } else if (type === 'component_instance') {
      const firstComp = state.components[0];
      node = Object.assign(node, {
        name: o.name || ('Instance ' + idx),
        width: o.width !== undefined ? o.width : 160,
        height: o.height !== undefined ? o.height : 60,
        fill: '#6366f1',
        stroke: '#4338ca',
        strokeWidth: 1,
        componentId: firstComp ? firstComp.id : '',
      });
    }
    return node;
  }

  function buildWireframeStarterNodes() {
    const stamp = Date.now().toString(36);
    return [
      {
        id: 'card-frame-' + stamp,
        name: 'Card Frame',
        type: 'frame',
        x: 80,
        y: 64,
        width: 360,
        height: 240,
        fill: '#1e293b',
        stroke: '#334155',
        strokeWidth: 1,
        rx: 12,
        opacity: 1,
        visible: true,
        layoutMode: 'flex',
        cssLayoutProps: { flexDirection: 'column', gap: 12, padding: 20 },
        children: [],
      },
      {
        id: 'card-badge-' + stamp,
        name: 'Status Pill',
        type: 'rect',
        x: 104,
        y: 88,
        width: 84,
        height: 24,
        fill: '#0284c7',
        stroke: '#38bdf8',
        strokeWidth: 1,
        rx: 12,
        opacity: 1,
        visible: true,
      },
      {
        id: 'card-title-' + stamp,
        name: 'Card Title',
        type: 'text',
        x: 104,
        y: 126,
        width: 312,
        height: 32,
        text: 'UniDesign Starter Card',
        fontSize: 22,
        fontFamily: 'Inter, system-ui, sans-serif',
        fontWeight: '700',
        fill: '#f8fafc',
        opacity: 1,
        visible: true,
      },
      {
        id: 'card-subtitle-' + stamp,
        name: 'Card Subtitle',
        type: 'text',
        x: 104,
        y: 164,
        width: 312,
        height: 24,
        text: 'Drag, resize, or bind W3C tokens to customize.',
        fontSize: 13,
        fontFamily: 'Inter, system-ui, sans-serif',
        fontWeight: '400',
        fill: '#94a3b8',
        opacity: 1,
        visible: true,
      },
      {
        id: 'card-cta-' + stamp,
        name: 'Primary Action',
        type: 'rect',
        x: 104,
        y: 232,
        width: 136,
        height: 40,
        fill: '#3b82f6',
        stroke: '#2563eb',
        strokeWidth: 1,
        rx: 8,
        opacity: 1,
        visible: true,
      },
      {
        id: 'card-cta-label-' + stamp,
        name: 'CTA Label',
        type: 'text',
        x: 128,
        y: 242,
        width: 96,
        height: 20,
        text: 'Get Started',
        fontSize: 14,
        fontFamily: 'Inter, system-ui, sans-serif',
        fontWeight: '600',
        fill: '#ffffff',
        opacity: 1,
        visible: true,
      },
    ];
  }

  function ensureBoardAndCommitNodes(nextNodes, selectNodeId, boardOpts) {
    if (!state.activeBoard) {
      const bName = (boardOpts && boardOpts.name) || 'Board 1';
      state.boardRevision += 1;
      state.autoCreatingBoardRev = state.boardRevision;
      state.activeBoard = {
        id: '__pending__',
        name: bName,
        width: 800,
        height: 600,
        background: '#0f172a',
        layoutMode: 'none',
        cssLayoutProps: {},
        nodes: nextNodes,
      };
      state.selectedNodeId = selectNodeId || '';
      renderLayerTree();
      renderCanvasStage();
      renderBoardInspector();
      renderNodeInspector();
      post('autoCreateBoardAndNodes', {
        boardName: bName,
        width: 800,
        height: 600,
        background: '#0f172a',
        nodes: nextNodes,
        selectNodeId: state.selectedNodeId,
        rev: state.boardRevision,
      });
      return;
    }
    if (selectNodeId) state.selectedNodeId = selectNodeId;
    commitBoardNodes(nextNodes, true);
  }

  function addShapeOfType(type, customOpts) {
    if (state.activeBoard) pushUndo();
    const existing = state.activeBoard ? (state.activeBoard.nodes || []) : [];
    const node = buildShapeNode(type, existing.length, customOpts);
    ensureBoardAndCommitNodes(existing.concat([node]), node.id);
    return node;
  }

  function setTool(toolName) {
    state.tool = toolName || 'select';
    const toolBtns = document.querySelectorAll('.tool-btn');
    for (const b of toolBtns) {
      b.classList.toggle('active', b.getAttribute('data-tool') === state.tool);
    }
    const stageEl = document.getElementById('canvasStage');
    if (stageEl) {
      stageEl.classList.toggle('tool-hand', state.tool === 'hand' || state.spacePressed);
      stageEl.classList.toggle('tool-draw', state.tool !== 'select' && state.tool !== 'hand' && !state.spacePressed);
    }
    renderCanvasStage();
  }

  function hasAncestorId(el, targetId) {
    let cur = el;
    while (cur) {
      if (cur.id === targetId) return true;
      cur = cur.parentNode || null;
    }
    return false;
  }

  function clientToBoardCoords(stageEl, clientX, clientY) {
    const rect = stageEl && typeof stageEl.getBoundingClientRect === 'function'
      ? stageEl.getBoundingClientRect()
      : { left: 0, top: 0 };
    return {
      x: (clientX - rect.left - state.panX) / state.zoom,
      y: (clientY - rect.top - state.panY) / state.zoom,
    };
  }

  function openInlineTextEditor(node) {
    if (!node || node.type !== 'text') return;
    const editor = document.getElementById('inlineTextEditor');
    if (!editor) return;
    state.inlineEditNodeId = node.id;
    editor.style.display = 'block';
    editor.style.left = Number(node.x || 0) + 'px';
    editor.style.top = Number(node.y || 0) + 'px';
    editor.style.width = Math.max(120, Number(node.width || 180)) + 'px';
    editor.style.height = Math.max(28, Number(node.height || 36)) + 'px';
    editor.style.fontSize = Number(node.fontSize || 16) + 'px';
    editor.value = node.text !== undefined ? String(node.text) : (node.name || 'Text');
    if (typeof editor.focus === 'function') editor.focus();
    if (typeof editor.select === 'function') editor.select();
  }

  function commitInlineTextEditor() {
    const editor = document.getElementById('inlineTextEditor');
    const nodeId = state.inlineEditNodeId;
    if (!editor || !nodeId) return;
    state.inlineEditNodeId = '';
    editor.style.display = 'none';
    if (!state.activeBoard) return;
    const node = findNode(state.activeBoard.nodes || [], nodeId);
    if (!node) return;
    const nextText = editor.value;
    if (nextText === node.text) return;
    pushUndo();
    commitBoardNodes(updateNodeInList(state.activeBoard.nodes || [], nodeId, { text: nextText }), true);
  }

  function cancelInlineTextEditor() {
    const editor = document.getElementById('inlineTextEditor');
    state.inlineEditNodeId = '';
    if (editor) editor.style.display = 'none';
  }

  function readInspectorPatch(validateJson) {
    let cssLayoutProps;
    const rawCss = document.getElementById('propCssLayoutProps').value.trim();
    if (rawCss) {
      try {
        cssLayoutProps = JSON.parse(rawCss);
      } catch {
        if (validateJson) {
          showNotice('Invalid JSON in shape CSS layout props', true);
          return null;
        }
      }
    } else {
      cssLayoutProps = {};
    }
    const patch = {
      name: document.getElementById('propNodeName').value,
      x: Number(document.getElementById('propX').value || 0),
      y: Number(document.getElementById('propY').value || 0),
      width: Math.max(1, Number(document.getElementById('propW').value || 1)),
      height: Math.max(1, Number(document.getElementById('propH').value || 1)),
      rotation: Number(document.getElementById('propRot').value || 0),
      opacity: Math.max(0, Math.min(1, Number(document.getElementById('propOpacity').value || 1))),
      fill: document.getElementById('propFillHex').value.trim() || undefined,
      stroke: document.getElementById('propStrokeHex').value.trim() || undefined,
      strokeWidth: Number(document.getElementById('propStrokeWidth').value || 0),
      rx: Number(document.getElementById('propRx').value || 0),
      text: document.getElementById('propText').value,
      fontSize: Number(document.getElementById('propFontSize').value || 16),
      fontWeight: document.getElementById('propFontWeight').value,
      fontFamily: document.getElementById('propFontFamily').value,
      pathData: document.getElementById('propPathData').value,
      materialPtrId: document.getElementById('propMaterialPtrId').value.trim() || undefined,
      layoutMode: document.getElementById('propLayoutMode').value,
      visible: document.getElementById('propNodeVisible').checked,
    };
    if (cssLayoutProps !== undefined) patch.cssLayoutProps = cssLayoutProps;
    return patch;
  }

  function applyInspectorProps(immediatePersist) {
    if (!state.activeBoard || !state.selectedNodeId) return;
    const patch = readInspectorPatch(immediatePersist);
    if (!patch) return;

    if (immediatePersist || !state.inspectorSaveTimer) {
      pushUndo();
    }
    state.boardRevision += 1;
    state.activeBoard.nodes = updateNodeInList(state.activeBoard.nodes || [], state.selectedNodeId, patch);
    renderCanvasStage();
    renderLayerTree();
    if (immediatePersist) {
      renderNodeInspector();
    }

    if (state.inspectorSaveTimer) {
      clearTimeout(state.inspectorSaveTimer);
      state.inspectorSaveTimer = null;
    }

    if (immediatePersist) {
      if (state.activeBoard.id && state.activeBoard.id !== '__pending__') {
        post('saveBoardNodes', {
          boardId: state.activeBoard.id,
          nodes: state.activeBoard.nodes,
          rev: state.boardRevision,
        });
      }
      return;
    }

    const revAtSchedule = state.boardRevision;
    state.inspectorSaveTimer = setTimeout(function () {
      state.inspectorSaveTimer = null;
      if (!state.activeBoard || state.activeBoard.id === '__pending__') return;
      if (revAtSchedule !== state.boardRevision) return;
      post('saveBoardNodes', {
        boardId: state.activeBoard.id,
        nodes: state.activeBoard.nodes || [],
        rev: state.boardRevision,
      });
    }, 350);
  }

  function init() {
    // ---------- Event Bindings ----------
    for (const btn of document.querySelectorAll('.tab-btn')) {
      btn.addEventListener('click', function () {
        switchTab(btn.getAttribute('data-tab') || 'canvas');
      });
    }

    for (const toolBtn of document.querySelectorAll('.tool-btn')) {
      toolBtn.addEventListener('click', function () {
        setTool(toolBtn.getAttribute('data-tool') || 'select');
      });
    }

    document.getElementById('btnStarterBlankBoard').addEventListener('click', function () {
      ensureBoardAndCommitNodes([], '', { name: 'Board 1' });
    });
    document.getElementById('btnStarterWireframe').addEventListener('click', function () {
      const starterNodes = buildWireframeStarterNodes();
      ensureBoardAndCommitNodes(starterNodes, starterNodes[0].id, { name: 'Wireframe Card' });
    });
    document.getElementById('btnStarterImportSvg').addEventListener('click', function () {
      document.getElementById('importSvgDrawer').classList.add('open');
    });

    document.getElementById('fileSelect').addEventListener('change', function (e) {
      post('selectFile', { fileId: e.target.value });
    });
    document.getElementById('pageSelect').addEventListener('change', function (e) {
      post('selectPage', { pageId: e.target.value });
    });
    document.getElementById('boardSelect').addEventListener('change', function (e) {
      state.selectedNodeId = '';
      post('selectBoard', { boardId: e.target.value });
    });
    document.getElementById('btnStudioNewFile').addEventListener('click', function () {
      const nm = 'Design File ' + (state.files.length + 1);
      post('createFile', { name: nm });
    });
    document.getElementById('btnStudioNewBoard').addEventListener('click', function () {
      const nm = 'Board ' + (state.boards.length + 1);
      post('createBoard', { name: nm, width: 800, height: 600 });
    });
    document.getElementById('btnStudioRefresh').addEventListener('click', function () {
      post('refresh');
    });

    // Add shape toolbar buttons
    document.getElementById('btnAddFrame').addEventListener('click', function () { addShapeOfType('frame'); });
    document.getElementById('btnAddRect').addEventListener('click', function () { addShapeOfType('rect'); });
    document.getElementById('btnAddEllipse').addEventListener('click', function () { addShapeOfType('ellipse'); });
    document.getElementById('btnAddText').addEventListener('click', function () { addShapeOfType('text'); });
    document.getElementById('btnAddPath').addEventListener('click', function () { addShapeOfType('path'); });
    document.getElementById('btnAddLine').addEventListener('click', function () { addShapeOfType('line'); });
    document.getElementById('btnAddImage').addEventListener('click', function () { addShapeOfType('image'); });
    document.getElementById('btnAddInstance').addEventListener('click', function () { addShapeOfType('component_instance'); });

    // Import SVG drawer
    document.getElementById('btnImportSvg').addEventListener('click', function () {
      document.getElementById('importSvgDrawer').classList.toggle('open');
    });
    document.getElementById('btnCancelImportSvg').addEventListener('click', function () {
      document.getElementById('importSvgDrawer').classList.remove('open');
    });
    document.getElementById('btnRunImportSvg').addEventListener('click', function () {
      post('importSvg', {
        name: document.getElementById('importSvgName').value,
        svgText: document.getElementById('importSvgText').value,
        replaceCurrent: document.getElementById('importSvgReplace').checked,
      });
      document.getElementById('importSvgDrawer').classList.remove('open');
    });

    // Zoom & toggles
    document.getElementById('btnZoomOut').addEventListener('click', function () {
      state.zoom = Math.max(0.2, Math.round((state.zoom - 0.15) * 100) / 100);
      renderCanvasStage();
    });
    document.getElementById('btnZoomIn').addEventListener('click', function () {
      state.zoom = Math.min(4, Math.round((state.zoom + 0.15) * 100) / 100);
      renderCanvasStage();
    });
    document.getElementById('btnZoomReset').addEventListener('click', function () {
      state.zoom = 1;
      state.panX = 48;
      state.panY = 36;
      renderCanvasStage();
    });
    document.getElementById('toggleSnapGrid').addEventListener('change', function (e) {
      state.snapGrid = Boolean(e.target.checked);
    });
    document.getElementById('toggleLayoutOverlay').addEventListener('change', function (e) {
      state.showLayoutOverlay = Boolean(e.target.checked);
      renderCanvasStage();
    });

    // Undo / Dup / Del / Reorder
    function doDuplicateSelected() {
      if (!state.activeBoard || !state.selectedNodeId) return;
      pushUndo();
      const res = duplicateNodeInList(state.activeBoard.nodes || [], state.selectedNodeId);
      if (res.createdId) state.selectedNodeId = res.createdId;
      commitBoardNodes(res.nodes, true);
    }
    function doDeleteSelected() {
      if (!state.activeBoard || !state.selectedNodeId) return;
      pushUndo();
      const next = deleteNodeInList(state.activeBoard.nodes || [], state.selectedNodeId);
      state.selectedNodeId = '';
      commitBoardNodes(next, true);
    }
    document.getElementById('btnCanvasUndo').addEventListener('click', function () {
      if (!state.activeBoard || state.undoStack.length === 0) return;
      const prev = state.undoStack.pop();
      commitBoardNodes(prev, true);
    });
    document.getElementById('btnCanvasDup').addEventListener('click', doDuplicateSelected);
    document.getElementById('btnLayerDup').addEventListener('click', doDuplicateSelected);
    document.getElementById('btnCanvasDel').addEventListener('click', doDeleteSelected);
    document.getElementById('btnLayerDel').addEventListener('click', doDeleteSelected);
    document.getElementById('btnLayerUp').addEventListener('click', function () {
      if (!state.activeBoard || !state.selectedNodeId) return;
      pushUndo();
      commitBoardNodes(reorderNodeInList(state.activeBoard.nodes || [], state.selectedNodeId, 'up'), true);
    });
    document.getElementById('btnLayerDown').addEventListener('click', function () {
      if (!state.activeBoard || !state.selectedNodeId) return;
      pushUndo();
      commitBoardNodes(reorderNodeInList(state.activeBoard.nodes || [], state.selectedNodeId, 'down'), true);
    });

    // Inline text editor bindings
    const inlineEditor = document.getElementById('inlineTextEditor');
    inlineEditor.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        commitInlineTextEditor();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        cancelInlineTextEditor();
      }
    });
    inlineEditor.addEventListener('blur', function () {
      commitInlineTextEditor();
    });

    // Canvas pointer interactions: select, drag-move, corner-resize, draw tools, pan, wheel zoom
    const stageEl = document.getElementById('canvasStage');
    stageEl.addEventListener('mousedown', function (ev) {
      const target = ev.target;
      if (hasAncestorId(target, 'canvasStarterOverlay') || hasAncestorId(target, 'inlineTextEditor')) {
        return;
      }
      if (typeof stageEl.focus === 'function') stageEl.focus();

      // Middle mouse, Hand tool, or Space+drag always pans
      if (ev.button === 1 || state.tool === 'hand' || state.spacePressed) {
        stageEl.classList.add('tool-panning');
        state.drag = {
          mode: 'pan',
          startX: ev.clientX,
          startY: ev.clientY,
          origPanX: state.panX,
          origPanY: state.panY,
        };
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        return;
      }

      // Interactive draw tools
      if (state.tool === 'rect' || state.tool === 'frame' || state.tool === 'ellipse' || state.tool === 'text' || state.tool === 'line') {
        const pt = clientToBoardCoords(stageEl, ev.clientX, ev.clientY);
        state.drag = {
          mode: 'draw',
          shapeType: state.tool,
          startX: ev.clientX,
          startY: ev.clientY,
          startBoardX: pt.x,
          startBoardY: pt.y,
          curBoardX: pt.x,
          curBoardY: pt.y,
          moved: false,
        };
        state.drawPreview = {
          shapeType: state.tool,
          x: pt.x,
          y: pt.y,
          width: 1,
          height: 1,
          x1: pt.x,
          y1: pt.y,
          x2: pt.x,
          y2: pt.y,
        };
        renderCanvasStage();
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        return;
      }

      const handle = target && target.getAttribute ? target.getAttribute('data-handle') : null;
      const hitId = target && target.getAttribute ? target.getAttribute('data-hit-id') : null;

      if (handle && state.activeBoard && state.selectedNodeId) {
        const n = findNode(state.activeBoard.nodes || [], state.selectedNodeId);
        if (n) {
          pushUndo();
          state.drag = {
            mode: 'resize',
            handle: handle,
            boardId: state.activeBoard.id,
            nodeId: n.id,
            nodeType: n.type,
            startX: ev.clientX,
            startY: ev.clientY,
            origX: Number(n.x || 0),
            origY: Number(n.y || 0),
            origW: Number(n.width || 24),
            origH: Number(n.height || 24),
            moved: false,
          };
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          return;
        }
      }

      if (hitId && state.activeBoard) {
        state.selectedNodeId = hitId;
        renderLayerTree();
        renderCanvasStage();
        renderNodeInspector();
        const n = findNode(state.activeBoard.nodes || [], hitId);
        if (n) {
          pushUndo();
          state.drag = {
            mode: 'move',
            boardId: state.activeBoard.id,
            nodeId: n.id,
            nodeType: n.type,
            startX: ev.clientX,
            startY: ev.clientY,
            origX: Number(n.x || 0),
            origY: Number(n.y || 0),
            origX2: n.x2 !== undefined ? Number(n.x2) : undefined,
            origY2: n.y2 !== undefined ? Number(n.y2) : undefined,
            moved: false,
          };
        }
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        return;
      }

      // Clicking empty canvas background in Select mode deselects
      if (state.selectedNodeId) {
        state.selectedNodeId = '';
        renderLayerTree();
        renderCanvasStage();
        renderNodeInspector();
      }
    });

    stageEl.addEventListener('dblclick', function (ev) {
      const target = ev.target;
      const hitId = target && target.getAttribute ? target.getAttribute('data-hit-id') : null;
      if (hitId && state.activeBoard) {
        const hitNode = findNode(state.activeBoard.nodes || [], hitId);
        if (hitNode && hitNode.type === 'text') {
          openInlineTextEditor(hitNode);
        }
        return;
      }
      if (!hitId && state.tool === 'text') {
        const pt = clientToBoardCoords(stageEl, ev.clientX, ev.clientY);
        const created = addShapeOfType('text', { x: snap(pt.x), y: snap(pt.y) });
        setTool('select');
        openInlineTextEditor(created);
      }
    });

    stageEl.addEventListener('wheel', function (ev) {
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      const rect = typeof stageEl.getBoundingClientRect === 'function'
        ? stageEl.getBoundingClientRect()
        : { left: 0, top: 0 };
      const mx = (ev.clientX || 0) - rect.left;
      const my = (ev.clientY || 0) - rect.top;
      const oldZoom = state.zoom;
      const factor = ev.deltaY < 0 ? 1.1 : 0.9;
      const newZoom = Math.max(0.2, Math.min(4, Math.round(oldZoom * factor * 100) / 100));
      if (newZoom !== oldZoom) {
        state.panX = Math.round(mx - ((mx - state.panX) / oldZoom) * newZoom);
        state.panY = Math.round(my - ((my - state.panY) / oldZoom) * newZoom);
        state.zoom = newZoom;
        renderCanvasStage();
      }
    });

    window.addEventListener('mousemove', function (ev) {
      const d = state.drag;
      if (!d) return;
      const dx = (ev.clientX - d.startX) / state.zoom;
      const dy = (ev.clientY - d.startY) / state.zoom;

      if (d.mode === 'pan') {
        state.panX = d.origPanX + (ev.clientX - d.startX);
        state.panY = d.origPanY + (ev.clientY - d.startY);
        renderCanvasStage();
        return;
      }

      if (d.mode === 'draw') {
        const pt = clientToBoardCoords(stageEl, ev.clientX, ev.clientY);
        d.curBoardX = pt.x;
        d.curBoardY = pt.y;
        if (Math.abs(ev.clientX - d.startX) >= 4 || Math.abs(ev.clientY - d.startY) >= 4) {
          d.moved = true;
        }
        state.drawPreview = {
          shapeType: d.shapeType,
          x: Math.min(d.startBoardX, pt.x),
          y: Math.min(d.startBoardY, pt.y),
          width: Math.max(1, Math.abs(pt.x - d.startBoardX)),
          height: Math.max(1, Math.abs(pt.y - d.startBoardY)),
          x1: d.startBoardX,
          y1: d.startBoardY,
          x2: pt.x,
          y2: pt.y,
        };
        renderCanvasStage();
        return;
      }

      if (!state.activeBoard) return;
      if (Math.abs(ev.clientX - d.startX) > 1 || Math.abs(ev.clientY - d.startY) > 1) {
        d.moved = true;
      }
      if (d.mode === 'move') {
        const nx = snap(d.origX + dx);
        const ny = snap(d.origY + dy);
        const patch = { x: nx, y: ny };
        if (d.nodeType === 'line' && d.origX2 !== undefined && d.origY2 !== undefined) {
          patch.x2 = d.origX2 + (nx - d.origX);
          patch.y2 = d.origY2 + (ny - d.origY);
        }
        state.boardRevision += 1;
        state.activeBoard.nodes = updateNodeInList(state.activeBoard.nodes || [], d.nodeId, patch);
        renderCanvasStage();
        renderNodeInspector();
      } else if (d.mode === 'resize') {
        let nx = d.origX;
        let ny = d.origY;
        let nw = d.origW;
        let nh = d.origH;
        if (d.handle.indexOf('e') !== -1) nw = Math.max(8, snap(d.origW + dx));
        if (d.handle.indexOf('s') !== -1) nh = Math.max(8, snap(d.origH + dy));
        if (d.handle.indexOf('w') !== -1) {
          const right = d.origX + d.origW;
          nx = Math.min(right - 8, snap(d.origX + dx));
          nw = Math.max(8, right - nx);
        }
        if (d.handle.indexOf('n') !== -1) {
          const bottom = d.origY + d.origH;
          ny = Math.min(bottom - 8, snap(d.origY + dy));
          nh = Math.max(8, bottom - ny);
        }
        const patch = { x: nx, y: ny, width: nw, height: nh };
        if (d.nodeType === 'line') {
          patch.x2 = nx + nw;
          patch.y2 = ny + (nh <= 8 ? 0 : nh);
        }
        state.boardRevision += 1;
        state.activeBoard.nodes = updateNodeInList(state.activeBoard.nodes || [], d.nodeId, patch);
        renderCanvasStage();
        renderNodeInspector();
      }
    });

    window.addEventListener('mouseup', function () {
      const d = state.drag;
      state.drag = null;
      stageEl.classList.remove('tool-panning');

      if (d && d.mode === 'draw') {
        state.drawPreview = null;
        let coords;
        if (!d.moved) {
          coords = { x: snap(d.startBoardX), y: snap(d.startBoardY) };
        } else if (d.shapeType === 'line') {
          const sx = snap(d.startBoardX);
          const sy = snap(d.startBoardY);
          const ex = snap(d.curBoardX);
          const ey = snap(d.curBoardY);
          coords = {
            x: sx,
            y: sy,
            x2: ex,
            y2: ey,
            width: Math.max(8, Math.abs(ex - sx)),
            height: Math.max(4, Math.abs(ey - sy)),
          };
        } else {
          coords = {
            x: snap(Math.min(d.startBoardX, d.curBoardX)),
            y: snap(Math.min(d.startBoardY, d.curBoardY)),
            width: Math.max(12, snap(Math.abs(d.curBoardX - d.startBoardX))),
            height: Math.max(12, snap(Math.abs(d.curBoardY - d.startBoardY))),
          };
        }
        const created = addShapeOfType(d.shapeType, coords);
        setTool('select');
        if (!d.moved && d.shapeType === 'text') {
          openInlineTextEditor(created);
        }
        return;
      }

      if (d && (d.mode === 'move' || d.mode === 'resize')) {
        if (d.moved && state.activeBoard) {
          state.boardRevision += 1;
          if (state.activeBoard.id && state.activeBoard.id !== '__pending__') {
            post('saveBoardNodes', {
              boardId: state.activeBoard.id,
              nodes: state.activeBoard.nodes || [],
              rev: state.boardRevision,
            });
          }
        } else if (state.undoStack.length > 0) {
          state.undoStack.pop();
        }
      }
    });

    // Global keyboard shortcuts (tool switching, Space pan, Undo/Dup)
    window.addEventListener('keydown', function (ev) {
      const tag = ev.target && ev.target.tagName ? String(ev.target.tagName).toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (state.tab !== 'canvas') return;

      if (ev.code === 'Space' || ev.key === ' ') {
        state.spacePressed = true;
        stageEl.classList.add('tool-hand');
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && String(ev.key).toLowerCase() === 'z') {
        if (state.activeBoard && state.undoStack.length > 0) {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          commitBoardNodes(state.undoStack.pop(), true);
        }
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && String(ev.key).toLowerCase() === 'd') {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        doDuplicateSelected();
        return;
      }
      const k = String(ev.key || '').toLowerCase();
      if (k === 'v') setTool('select');
      else if (k === 'h') setTool('hand');
      else if (k === 'r') setTool('rect');
      else if (k === 'f') setTool('frame');
      else if (k === 'o') setTool('ellipse');
      else if (k === 't') setTool('text');
      else if (k === 'l') setTool('line');
      else if (ev.key === 'Escape') {
        state.drag = null;
        state.drawPreview = null;
        cancelInlineTextEditor();
        setTool('select');
      }
    });

    window.addEventListener('keyup', function (ev) {
      if (ev.code === 'Space' || ev.key === ' ') {
        state.spacePressed = false;
        stageEl.classList.toggle('tool-hand', state.tool === 'hand');
      }
    });

    // Keyboard nudging on Canvas stage
    stageEl.addEventListener('keydown', function (ev) {
      if (!state.activeBoard || !state.selectedNodeId) return;
      const step = ev.shiftKey ? 10 : 1;
      let dx = 0;
      let dy = 0;
      if (ev.key === 'ArrowLeft') dx = -step;
      else if (ev.key === 'ArrowRight') dx = step;
      else if (ev.key === 'ArrowUp') dy = -step;
      else if (ev.key === 'ArrowDown') dy = step;
      else if (ev.key === 'Delete' || ev.key === 'Backspace') {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        doDeleteSelected();
        return;
      } else {
        return;
      }
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      const n = findNode(state.activeBoard.nodes || [], state.selectedNodeId);
      if (!n) return;
      pushUndo();
      const patch = {
        x: Number(n.x || 0) + dx,
        y: Number(n.y || 0) + dy,
      };
      if (n.type === 'line' && n.x2 !== undefined && n.y2 !== undefined) {
        patch.x2 = Number(n.x2) + dx;
        patch.y2 = Number(n.y2) + dy;
      }
      commitBoardNodes(updateNodeInList(state.activeBoard.nodes || [], n.id, patch), true);
    });

    // Property inspector bindings (with debounced live updates)
    document.getElementById('boardBgPicker').addEventListener('input', function (e) {
      document.getElementById('boardBgInput').value = e.target.value;
    });
    document.getElementById('btnSaveBoardMeta').addEventListener('click', function () {
      if (!state.activeBoard) return;
      let cssProps = {};
      try {
        const raw = document.getElementById('boardCssLayoutInput').value.trim();
        if (raw) cssProps = JSON.parse(raw);
      } catch {
        showNotice('Invalid JSON in board CSS layout props', true);
        return;
      }
      state.boardRevision += 1;
      post('updateBoardMeta', {
        boardId: state.activeBoard.id,
        rev: state.boardRevision,
        name: document.getElementById('boardNameInput').value,
        width: Number(document.getElementById('boardWidthInput').value || 800),
        height: Number(document.getElementById('boardHeightInput').value || 600),
        background: document.getElementById('boardBgInput').value,
        layoutMode: document.getElementById('boardLayoutModeSelect').value,
        tokenSetId: document.getElementById('boardTokenSetSelect').value,
        cssLayoutProps: cssProps,
      });
    });

    document.getElementById('propFillPicker').addEventListener('input', function (e) {
      document.getElementById('propFillHex').value = e.target.value;
      applyInspectorProps(false);
    });
    document.getElementById('propStrokePicker').addEventListener('input', function (e) {
      document.getElementById('propStrokeHex').value = e.target.value;
      applyInspectorProps(false);
    });
    document.getElementById('propMaterialSelect').addEventListener('change', function (e) {
      if (e.target.value) {
        document.getElementById('propMaterialPtrId').value = e.target.value;
        applyInspectorProps(true);
      }
    });
    document.getElementById('propFontMaterialSelect').addEventListener('change', function (e) {
      if (e.target.value) {
        document.getElementById('propFontFamily').value = e.target.value;
        applyInspectorProps(true);
      }
    });

    const liveInputIds = [
      'propNodeName', 'propX', 'propY', 'propW', 'propH', 'propRot', 'propOpacity',
      'propFillHex', 'propStrokeHex', 'propStrokeWidth', 'propRx', 'propText',
      'propFontSize', 'propFontWeight', 'propFontFamily', 'propPathData',
      'propMaterialPtrId', 'propCssLayoutProps',
    ];
    for (const id of liveInputIds) {
      document.getElementById(id).addEventListener('input', function () {
        applyInspectorProps(false);
      });
    }
    document.getElementById('propLayoutMode').addEventListener('change', function () {
      applyInspectorProps(false);
    });
    document.getElementById('propNodeVisible').addEventListener('change', function () {
      applyInspectorProps(false);
    });

    document.getElementById('btnApplyNodeProps').addEventListener('click', function () {
      applyInspectorProps(true);
    });

    document.getElementById('btnBindToken').addEventListener('click', function () {
      if (!state.activeBoard || !state.selectedNodeId) return;
      const node = findNode(state.activeBoard.nodes || [], state.selectedNodeId);
      const prop = document.getElementById('bindPropSelect').value;
      const tok = document.getElementById('bindTokenSelect').value;
      if (!node || !prop || !tok) return;
      pushUndo();
      const nextBindings = Object.assign({}, node.tokenBindings || {});
      nextBindings[prop] = tok;
      commitBoardNodes(updateNodeInList(state.activeBoard.nodes || [], node.id, { tokenBindings: nextBindings }), true);
    });

    document.getElementById('btnLoadWhereUsed').addEventListener('click', function () {
      const target = (state.activeBoard && state.activeBoard.pointerId) || state.activeBoardId || state.activeFileId;
      if (target) post('whereUsed', { ptrOrId: target });
    });

    // Tab 2: Tokens events
    document.getElementById('tokenSetSelect').addEventListener('change', function (e) {
      post('selectTokenSet', { tokenSetId: e.target.value });
    });
    document.getElementById('btnToggleNewTokenSet').addEventListener('click', function () {
      const f = document.getElementById('newTokenSetForm');
      f.style.display = f.style.display === 'none' ? 'flex' : 'none';
    });
    document.getElementById('btnCreateTokenSet').addEventListener('click', function () {
      post('createTokenSet', {
        name: document.getElementById('newTokenSetName').value,
        slug: document.getElementById('newTokenSetSlug').value,
        parentSetId: document.getElementById('newTokenSetParent').value,
      });
      document.getElementById('newTokenSetForm').style.display = 'none';
    });
    document.getElementById('btnSaveTokenSetMeta').addEventListener('click', function () {
      if (!state.activeTokenSetId) return;
      post('saveTokenSet', {
        id: state.activeTokenSetId,
        parentSetId: document.getElementById('tokenParentSetSelect').value,
        themeGroup: document.getElementById('tokenThemeGroupInput').value,
      });
    });
    document.getElementById('tokenColorPicker').addEventListener('input', function (e) {
      document.getElementById('tokenValueInput').value = e.target.value;
    });
    document.getElementById('btnUpsertToken').addEventListener('click', function () {
      const activeSet = state.tokenSets.find(function (t) { return t.id === state.activeTokenSetId; });
      if (!activeSet) {
        showNotice('Create or select a token set first.', true);
        return;
      }
      const dotPath = document.getElementById('tokenPathInput').value.trim();
      if (!dotPath) {
        showNotice('Token path is required (e.g. color.primary).', true);
        return;
      }
      const tType = document.getElementById('tokenTypeSelect').value;
      const rawVal = document.getElementById('tokenValueInput').value.trim();
      const desc = document.getElementById('tokenDescInput').value.trim();
      let parsedVal = rawVal;
      if (tType === 'number' && rawVal !== '' && !isNaN(Number(rawVal))) {
        parsedVal = Number(rawVal);
      } else if ((rawVal.startsWith('{') && rawVal.includes(':')) || rawVal.startsWith('[')) {
        try { parsedVal = JSON.parse(rawVal); } catch {}
      }
      const leaf = { $type: tType, $value: parsedVal };
      if (desc) leaf.$description = desc;
      const nextTree = setTokenAtPath(activeSet.tokens, dotPath, leaf);
      post('saveTokenSet', { id: activeSet.id, tokens: nextTree });
    });

    document.getElementById('btnCheckContrast').addEventListener('click', function () {
      post('checkContrast', {
        fgHex: document.getElementById('contrastFgInput').value,
        bgHex: document.getElementById('contrastBgInput').value,
      });
    });

    for (const id of ['btnCompileCss', 'btnCompileTailwind', 'btnCompileTs', 'btnCompileW3c']) {
      document.getElementById(id).addEventListener('click', function (e) {
        const fmt = e.target.getAttribute('data-format') || 'css';
        state.activeCompileFormat = fmt;
        post('projectTokens', { format: fmt, tokenSetId: state.activeTokenSetId });
      });
    }
    document.getElementById('btnCopyCompiled').addEventListener('click', function () {
      const code = document.getElementById('compiledTokenCode').textContent || '';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        void navigator.clipboard.writeText(code);
        showNotice('Copied compiled token output to clipboard.', false);
      }
    });

    // Tab 3: Components, Bake & Penpot Bridge
    document.getElementById('btnSnapshotSelectionToComp').addEventListener('click', function () {
      if (!state.activeBoard) return;
      const sel = state.selectedNodeId ? findNode(state.activeBoard.nodes || [], state.selectedNodeId) : null;
      const nodes = sel ? [Object.assign({}, sel, { x: 0, y: 0 })] : (state.activeBoard.nodes || []);
      document.getElementById('compNodesJsonInput').value = JSON.stringify(nodes, null, 2);
    });
    document.getElementById('btnSaveComponent').addEventListener('click', function () {
      post('upsertComponent', {
        id: document.getElementById('compIdInput').value.trim() || undefined,
        name: document.getElementById('compNameInput').value.trim(),
        variantGroup: document.getElementById('compVariantGroupInput').value.trim(),
        nodesJson: document.getElementById('compNodesJsonInput').value,
      });
    });

    document.getElementById('btnRunBake').addEventListener('click', function () {
      const targets = [];
      if (document.getElementById('bakeTargetSvg').checked) targets.push('svg');
      if (document.getElementById('bakeTargetW3c').checked) targets.push('tokens-json');
      if (document.getElementById('bakeTargetCss').checked) targets.push('tokens-css');
      if (document.getElementById('bakeTargetTailwind').checked) targets.push('tailwind');
      if (document.getElementById('bakeTargetTs').checked) targets.push('ts');
      if (document.getElementById('bakeTargetHtml').checked) targets.push('html');
      post('bakeProduct', {
        fileId: state.activeFileId,
        targets: targets,
        outDirRelPath: document.getElementById('bakeOutDirInput').value,
        title: document.getElementById('bakeTitleInput').value,
        stripAnchors: document.getElementById('bakeStripAnchors').checked,
      });
    });

    document.getElementById('btnSavePenpotConfig').addEventListener('click', function () {
      post('penpotConfigure', {
        baseUrl: document.getElementById('penpotBaseUrl').value,
        accessToken: document.getElementById('penpotAccessToken').value,
        mcpUrl: document.getElementById('penpotMcpUrl').value,
        pluginWsUrl: document.getElementById('penpotPluginWsUrl').value,
        teamId: document.getElementById('penpotTeamId').value,
      });
    });
    document.getElementById('btnRefreshPenpotStatus').addEventListener('click', function () {
      post('penpotStatus');
    });
    document.getElementById('btnPenpotPull').addEventListener('click', function () {
      post('penpotPull', {
        penpotFileId: document.getElementById('penpotPullFileId').value,
        name: document.getElementById('penpotPullName').value,
      });
    });
    document.getElementById('btnPenpotPush').addEventListener('click', function () {
      post('penpotPush', {
        fileId: state.activeFileId,
        comment: document.getElementById('penpotPushComment').value,
      });
    });

    // Incoming extension messages
    window.addEventListener('message', function (event) {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      switch (msg.type) {
        case 'state':
          applyFullState(msg);
          break;
        case 'boardUpdated':
          if (msg.board) {
            if (state.drag && (state.drag.mode === 'move' || state.drag.mode === 'resize')) break;
            if (state.inspectorSaveTimer) break;
            if (typeof msg.rev === 'number' && msg.rev < state.boardRevision) break;
            if (state.activeBoardId && msg.board.id !== state.activeBoardId && state.activeBoard && state.activeBoard.id !== '__pending__') break;
            state.activeBoard = msg.board;
            state.boardSvg = msg.boardSvg || '';
            state.boardCss = msg.boardCss || '';
            renderLayerTree();
            renderCanvasStage();
            renderBoardInspector();
            renderNodeInspector();
          }
          break;
        case 'tokensUpdated':
          if (Array.isArray(msg.tokenSets)) state.tokenSets = msg.tokenSets;
          if (msg.activeTokenSetId !== undefined) state.activeTokenSetId = msg.activeTokenSetId;
          state.resolvedTokens = msg.resolvedTokens || null;
          state.projectedTokens = msg.projectedTokens || null;
          renderTokensTab();
          renderCanvasStage();
          renderNodeInspector();
          break;
        case 'tokensProjected':
          state.activeCompileFormat = msg.activeCompileFormat || state.activeCompileFormat;
          state.projectedTokens = msg.projectedTokens || null;
          renderTokensTab();
          break;
        case 'contrastResult': {
          const c = msg.contrast;
          const out = document.getElementById('contrastOutput');
          if (c) {
            out.textContent = Number(c.ratio).toFixed(2) + ':1 AA:' + (c.aa ? 'PASS' : 'FAIL') + ' AAA:' + (c.aaa ? 'PASS' : 'FAIL');
            out.className = 'pill ' + (c.aa ? 'ok' : 'err');
          }
          break;
        }
        case 'whereUsedResult': {
          const host = document.getElementById('whereUsedList');
          clearNode(host);
          const usages = (msg.result && msg.result.usages) || [];
          if (usages.length === 0) {
            host.textContent = 'No references.';
          } else {
            for (const u of usages) {
              const div = document.createElement('div');
              div.textContent = '[' + (u.relType || u.kind) + '] ' + (u.label || u.pointerId);
              host.appendChild(div);
            }
          }
          break;
        }
        case 'bakeResult': {
          const res = msg.result;
          const summary = document.getElementById('bakeSummaryBox');
          const tbody = document.getElementById('bakeArtifactsTbody');
          clearNode(tbody);
          if (res) {
            summary.textContent = 'Baked ' + res.artifacts.length + ' files to ' + res.outDirRelPath;
            summary.title = 'Stripped anchors: ' + (res.strippedAnchorsCount || 0);
            for (const a of (res.artifacts || [])) {
              const tr = document.createElement('tr');
              const td1 = document.createElement('td'); td1.textContent = a.kind;
              const td2 = document.createElement('td'); td2.textContent = a.relPath;
              const td3 = document.createElement('td'); td3.textContent = String(a.byteSize) + ' B';
              tr.appendChild(td1); tr.appendChild(td2); tr.appendChild(td3);
              tbody.appendChild(tr);
            }
          }
          break;
        }
        case 'penpotStatusResult':
          state.penpotStatus = msg.penpotStatus || null;
          renderComponentsAndBridgeTab();
          break;
        case 'notice':
          showNotice(msg.text, Boolean(msg.isError));
          break;
      }
    });

    try {
      const insertMenu = document.querySelector && document.querySelector('.insert-menu');
      if (insertMenu && insertMenu.addEventListener) {
        insertMenu.addEventListener('click', (ev) => {
          const t = ev && ev.target;
          if (t && t.closest && t.closest('button')) { insertMenu.removeAttribute('open'); }
        });
      }
    } catch (_) { /* non-critical */ }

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
