import { randomBytes } from 'node:crypto'
import type { VscodeDisposable, VscodeWebviewPanelLike } from '../host/types.js'
import { sanitizeServiceMessage } from '../services/types.js'
import type {
  ManagerSnapshot,
  ManagerToggleResult,
  SubpluginManagerService,
} from './managerService.js'

export interface RenderManagerHtmlOptions {
  readonly nonce?: string
  readonly cspSource?: string
  readonly initialSelectedId?: string
}

export type ManagerWebviewInboundMessage =
  | { readonly type: 'ready' }
  | { readonly type: 'refresh' }
  | { readonly type: 'toggleEnable'; readonly moduleId: string; readonly enabled: boolean }
  | { readonly type: 'confirmDisable'; readonly moduleId: string; readonly cascade: boolean }
  | { readonly type: 'cancelDisable'; readonly moduleId: string }
  | { readonly type: 'confirmEnableDeps'; readonly moduleId: string }
  | { readonly type: 'cancelEnable'; readonly moduleId: string }
  | { readonly type: 'retry'; readonly moduleId: string }
  | { readonly type: 'openFallbackEditor'; readonly moduleId: string }

function escapeHtml(raw: string): string {
  return String(raw)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function serializeJsonForHtml(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029')
}

export function createCspNonce(): string {
  return randomBytes(16).toString('hex')
}

export function renderManagerHtml(
  snapshot: ManagerSnapshot,
  options: RenderManagerHtmlOptions = {},
): string {
  const nonce = options.nonce ?? createCspNonce()
  const styleSrc = options.cspSource ? `${options.cspSource} 'nonce-${nonce}'` : `'nonce-${nonce}'`
  const scriptSrc = `'nonce-${nonce}'`
  const initialSelectedId =
    options.initialSelectedId ?? snapshot.modules[0]?.moduleId ?? ''

  const embeddedSnapshot = serializeJsonForHtml(snapshot)
  const embeddedInitialId = serializeJsonForHtml(initialSelectedId)

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${escapeHtml(styleSrc)}; script-src ${escapeHtml(scriptSrc)};" />
  <title>Union Subplugin Manager</title>
  <style nonce="${escapeHtml(nonce)}">
    :root {
      color-scheme: light dark;
      --bg: var(--vscode-editor-background, #14171c);
      --fg: var(--vscode-editor-foreground, #e8ecf2);
      --muted: var(--vscode-descriptionForeground, #9aa4b2);
      --border: var(--vscode-panel-border, #2c3340);
      --surface: var(--vscode-sideBar-background, #1b2028);
      --surface-alt: var(--vscode-editorWidget-background, #212733);
      --accent: var(--vscode-button-background, #2f81f7);
      --accent-fg: var(--vscode-button-foreground, #ffffff);
      --focus: var(--vscode-focusBorder, #58a6ff);
      --ok: #2ea043;
      --warn: #d29922;
      --err: #f85149;
      --info: #58a6ff;
      --neutral: #6e7681;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      background: var(--bg);
      color: var(--fg);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 13px;
      line-height: 1.45;
    }
    button, input {
      font: inherit;
      color: inherit;
    }
    button:focus-visible, input:focus-visible, [role="listbox"]:focus-visible, [role="tab"]:focus-visible {
      outline: 2px solid var(--focus);
      outline-offset: 2px;
    }
    .header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--border);
    }
    .header h1 {
      margin: 0 0 4px 0;
      font-size: 18px;
      font-weight: 600;
    }
    .meta-line {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      color: var(--muted);
      font-size: 12px;
    }
    .summary-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin: 12px 0;
    }
    .stat-chip {
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface);
      font-size: 12px;
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      margin-bottom: 12px;
    }
    .search-input {
      flex: 1 1 220px;
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface);
    }
    .filter-tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .tab-btn {
      padding: 5px 10px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface);
      cursor: pointer;
      font-size: 12px;
    }
    .tab-btn[aria-selected="true"] {
      background: var(--accent);
      color: var(--accent-fg);
      border-color: var(--accent);
    }
    .btn {
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface-alt);
      cursor: pointer;
      font-size: 12px;
    }
    .btn-primary {
      background: var(--accent);
      color: var(--accent-fg);
      border-color: var(--accent);
    }
    .btn-danger {
      background: #9e2a2b;
      color: #ffffff;
      border-color: #c93b3d;
    }
    .live-banner {
      margin-bottom: 12px;
      padding: 8px 12px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface-alt);
      min-height: 34px;
    }
    .live-banner[data-kind="warning"] { border-color: var(--warn); }
    .live-banner[data-kind="error"] { border-color: var(--err); }
    .live-banner[data-kind="info"] { border-color: var(--info); }
    .layout {
      display: grid;
      grid-template-columns: minmax(300px, 1.1fr) minmax(320px, 1fr);
      gap: 14px;
      align-items: start;
    }
    @media (max-width: 780px) {
      .layout { grid-template-columns: 1fr; }
    }
    .listbox {
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface);
      max-height: 62vh;
      overflow-y: auto;
    }
    .mod-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding: 10px 12px;
      border-bottom: 1px solid var(--border);
      cursor: pointer;
    }
    .mod-row:last-child { border-bottom: none; }
    .mod-row[aria-selected="true"] {
      background: rgba(47, 129, 247, 0.16);
      box-shadow: inset 3px 0 0 var(--accent);
    }
    .mod-main {
      min-width: 0;
      flex: 1;
    }
    .mod-title-line {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      font-weight: 600;
    }
    .mod-subline {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 3px;
      font-size: 11.5px;
      color: var(--muted);
    }
    .badge {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 500;
      border: 1px solid var(--border);
      background: var(--surface-alt);
    }
    .badge-builtin { border-color: #388bfd; color: #79c0ff; }
    .badge-standalone { border-color: #a371f7; color: #d2a8ff; }
    .badge-dynamic { border-color: #3fb950; color: #7ee787; }
    .badge-active { border-color: var(--ok); color: #7ee787; }
    .badge-unloaded { border-color: var(--neutral); color: #b1bac4; }
    .badge-disabled { border-color: var(--warn); color: #e3b341; }
    .badge-failed { border-color: var(--err); color: #ffa198; }
    .badge-warn { border-color: var(--warn); color: #e3b341; }
    .badge-err { border-color: var(--err); color: #ffa198; }
    .toggle-switch {
      flex: 0 0 auto;
      min-width: 68px;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface-alt);
      cursor: pointer;
      font-size: 11.5px;
      font-weight: 600;
    }
    .toggle-switch[aria-checked="true"] {
      border-color: var(--ok);
      background: rgba(46, 160, 67, 0.22);
      color: #7ee787;
    }
    .toggle-switch[aria-checked="false"] {
      border-color: var(--neutral);
      color: var(--muted);
    }
    .detail-pane {
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface);
      padding: 14px;
    }
    .detail-pane h2 {
      margin: 0 0 6px 0;
      font-size: 16px;
    }
    .detail-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      margin: 10px 0;
    }
    .kv {
      padding: 7px 9px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface-alt);
    }
    .kv-label {
      font-size: 11px;
      color: var(--muted);
      display: block;
    }
    .kv-value {
      font-weight: 600;
      word-break: break-word;
    }
    .section {
      margin-top: 12px;
      padding-top: 10px;
      border-top: 1px solid var(--border);
    }
    .section h3 {
      margin: 0 0 6px 0;
      font-size: 12.5px;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .actions-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin: 10px 0;
    }
    .callout {
      margin-top: 8px;
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface-alt);
      font-size: 12px;
    }
    .callout-err { border-color: var(--err); }
    .callout-warn { border-color: var(--warn); }
    .callout ul { margin: 4px 0 0 18px; padding: 0; }
    .pill-list {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .dialog-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.6);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      z-index: 100;
    }
    .dialog-backdrop[hidden] {
      display: none;
    }
    .dialog-card {
      width: min(520px, 100%);
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--bg);
      padding: 16px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
    }
    .dialog-card h2 {
      margin: 0 0 8px 0;
      font-size: 15px;
    }
    .dialog-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 14px;
    }
    .empty-msg {
      padding: 18px;
      text-align: center;
      color: var(--muted);
    }
    .muted-note {
      margin-top: 6px;
      font-size: 12px;
      color: var(--muted);
    }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11.5px;
    }
  </style>
</head>
<body>
  <header class="header">
    <div>
      <h1>Union Subplugin Manager</h1>
      <div class="meta-line" id="host-meta">
        <span>Host: <code>${escapeHtml(snapshot.extensionId)}</code> v${escapeHtml(snapshot.version)}</span>
        <span>Workspace: <strong id="workspace-label">${escapeHtml(snapshot.workspaceLabel)}</strong> (<code>${escapeHtml(snapshot.workspaceId)}</code>)</span>
        <span>Manifest: <code>${escapeHtml(snapshot.manifestSha256.slice(0, 12))}</code></span>
      </div>
    </div>
    <div>
      <button type="button" class="btn" id="refresh-btn" aria-label="Refresh subplugin list">Refresh</button>
    </div>
  </header>

  <section class="summary-strip" id="summary-strip" aria-label="Module summary counts"></section>

  <div class="toolbar">
    <input
      type="search"
      id="search-input"
      class="search-input"
      aria-label="Filter subplugins by name, capability, or status"
      placeholder="Search modules, capabilities, publisher, or status..."
    />
    <div class="filter-tabs" role="tablist" aria-label="Filter modules by source or load state" id="filter-tabs">
      <button type="button" class="tab-btn" role="tab" data-filter="all" aria-selected="true">All</button>
      <button type="button" class="tab-btn" role="tab" data-filter="builtin" aria-selected="false">Builtin</button>
      <button type="button" class="tab-btn" role="tab" data-filter="standalone" aria-selected="false">Standalone</button>
      <button type="button" class="tab-btn" role="tab" data-filter="dynamic" aria-selected="false">Dynamic</button>
      <button type="button" class="tab-btn" role="tab" data-filter="active" aria-selected="false">Active</button>
      <button type="button" class="tab-btn" role="tab" data-filter="unloaded" aria-selected="false">Unloaded</button>
      <button type="button" class="tab-btn" role="tab" data-filter="disabled" aria-selected="false">Disabled</button>
      <button type="button" class="tab-btn" role="tab" data-filter="failed" aria-selected="false">Failed</button>
    </div>
  </div>

  <div id="live-status" class="live-banner" role="status" aria-live="polite" data-kind="info">
    Ready. Enumerating modules does not activate or load any functional module.
  </div>

  <main class="layout">
    <section aria-label="Subplugin list">
      <div
        id="module-listbox"
        class="listbox"
        role="listbox"
        tabindex="0"
        aria-label="Union Subplugin Modules"
      ></div>
    </section>

    <section id="detail-pane" class="detail-pane" role="region" aria-label="Selected subplugin details"></section>
  </main>

  <section class="section" aria-label="Static VS Code manifest limitations">
    <h3>Static Contribution Boundaries &amp; Fallback Openers</h3>
    <div class="callout" id="global-static-limitations"></div>
  </section>

  <div id="safety-dialog" class="dialog-backdrop" hidden>
    <div class="dialog-card" role="alertdialog" aria-modal="true" aria-labelledby="safety-dialog-title">
      <h2 id="safety-dialog-title">Pre-Disable Safety Check</h2>
      <div id="safety-dialog-body"></div>
      <div id="safety-cascade-row" class="callout callout-warn" hidden>
        <label>
          <input type="checkbox" id="safety-cascade-checkbox" checked />
          Also disable dependent modules (cascade)
        </label>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn" id="safety-cancel-btn" aria-label="Cancel disabling module">Cancel</button>
        <button type="button" class="btn btn-danger" id="safety-confirm-btn" aria-label="Confirm disabling module">Confirm Disable</button>
      </div>
    </div>
  </div>

  <div id="dep-dialog" class="dialog-backdrop" hidden>
    <div class="dialog-card" role="alertdialog" aria-modal="true" aria-labelledby="dep-dialog-title">
      <h2 id="dep-dialog-title">Dependency Impact Confirmation</h2>
      <div id="dep-dialog-body"></div>
      <div class="dialog-actions">
        <button type="button" class="btn" id="dep-cancel-btn" aria-label="Cancel enabling module">Cancel</button>
        <button type="button" class="btn btn-primary" id="dep-confirm-btn" aria-label="Confirm enabling module and dependencies">Enable Required Dependencies &amp; Module</button>
      </div>
    </div>
  </div>

  <script nonce="${escapeHtml(nonce)}">
    (function () {
      const vscodeApi = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
      let state = ${embeddedSnapshot};
      let selectedId = ${embeddedInitialId};
      let activeFilter = 'all';
      let searchQuery = '';
      let pendingDisableImpact = null;
      let pendingEnableImpact = null;

      function esc(val) {
        return String(val == null ? '' : val)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      function sendToHost(msg) {
        if (vscodeApi) {
          vscodeApi.postMessage(msg);
          return;
        }
        if (window.__unionManagerBridge && typeof window.__unionManagerBridge.postMessage === 'function') {
          window.__unionManagerBridge.postMessage(msg);
          return;
        }
        window.postMessage({ __unionManagerOutbound: true, payload: msg }, '*');
      }

      function setBanner(text, kind) {
        const el = document.getElementById('live-status');
        el.dataset.kind = kind || 'info';
        el.textContent = text;
      }

      function getFilteredModules() {
        const q = searchQuery.trim().toLowerCase();
        return (state.modules || []).filter(function (m) {
          if (activeFilter === 'builtin' && m.sourceKind !== 'builtin') return false;
          if (activeFilter === 'standalone' && m.sourceKind !== 'standalone') return false;
          if (activeFilter === 'dynamic' && m.sourceKind !== 'dynamic') return false;
          if (activeFilter === 'active' && m.loadState !== 'active') return false;
          if (activeFilter === 'unloaded' && m.loadState !== 'unloaded') return false;
          if (activeFilter === 'disabled' && m.loadState !== 'disabled') return false;
          if (activeFilter === 'failed' && m.loadState !== 'failed') return false;
          if (!q) return true;
          const hay = [
            m.moduleId,
            m.canonicalId,
            m.displayName,
            m.sourceKind,
            m.publisher,
            m.loadState,
            (m.permissions && m.permissions.required || []).join(' '),
            (m.dependencyIds || []).join(' ')
          ].join(' ').toLowerCase();
          return hay.indexOf(q) !== -1;
        });
      }

      function renderSummary() {
        const s = state.summary || {};
        const chips = [
          'Total: ' + (s.total || 0),
          'Builtin: ' + (s.builtinCount || 0),
          'Standalone: ' + (s.standaloneCount || 0),
          'Dynamic: ' + (s.dynamicCount || 0),
          'Active: ' + (s.activeCount || 0),
          'Unloaded: ' + (s.unloadedCount || 0),
          'Disabled: ' + (s.disabledCount || 0),
          'Failed: ' + (s.failedCount || 0),
        ];
        document.getElementById('summary-strip').innerHTML = chips
          .map(function (c) { return '<span class="stat-chip">' + esc(c) + '</span>'; })
          .join('');
        const wsLabel = document.getElementById('workspace-label');
        if (wsLabel) wsLabel.textContent = state.workspaceLabel || state.workspaceId || '';
      }

      function renderGlobalStaticLimitations() {
        const sl = state.staticLimitations || {};
        const hiddenList = (sl.controllableHiddenViaWhen || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('');
        const staticList = (sl.staticEntriesRemainingRegistered || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('');
        const fallbackList = (sl.fallbackOpeners || []).map(function (f) {
          return '<li><strong>' + esc(f.mechanism) + '</strong>: ' + esc(f.whenModuleDisabled) + '</li>';
        }).join('');
        document.getElementById('global-static-limitations').innerHTML =
          '<div>' + esc(sl.summary || '') + '</div>' +
          '<ul>' + hiddenList + staticList + fallbackList + '</ul>';
      }

      function renderListbox() {
        const listEl = document.getElementById('module-listbox');
        const visible = getFilteredModules();
        if (visible.length === 0) {
          listEl.removeAttribute('aria-activedescendant');
          listEl.innerHTML = '<div class="empty-msg">No matching Union modules.</div>';
          renderDetail(null);
          return;
        }
        let selected = visible.find(function (m) { return m.moduleId === selectedId; });
        if (!selected) {
          selected = visible[0];
          selectedId = selected.moduleId;
        }
        listEl.setAttribute('aria-activedescendant', 'mod-opt-' + selected.moduleId);
        listEl.innerHTML = visible.map(function (m) {
          const isSel = m.moduleId === selected.moduleId;
          const warnBadges = [];
          if ((m.missingDependencies || []).length > 0 || (m.disabledDependencies || []).length > 0) {
            warnBadges.push('<span class="badge badge-warn">Deps Blocked</span>');
          }
          if (m.permissions && (m.permissions.degraded || []).length > 0) {
            warnBadges.push('<span class="badge badge-warn">Perms Degraded</span>');
          }
          if (m.backendStatus === 'offline') {
            warnBadges.push('<span class="badge badge-err">Backend Offline</span>');
          }
          if (m.coexistenceWarning) {
            warnBadges.push('<span class="badge badge-warn">Legacy Coexistence</span>');
          }
          const optionAria = m.displayName + ', ' + m.sourceKind + ', ' + m.loadState + ', ' + (m.enabled ? 'enabled' : 'disabled');
          const switchAria = 'Toggle ' + m.displayName + ' (' + (m.enabled ? 'enabled' : 'disabled') + ')';
          return (
            '<div id="mod-opt-' + esc(m.moduleId) + '" class="mod-row" role="option" ' +
              'data-module-id="' + esc(m.moduleId) + '" ' +
              'aria-selected="' + (isSel ? 'true' : 'false') + '" ' +
              'aria-label="' + esc(optionAria) + '">' +
              '<div class="mod-main">' +
                '<div class="mod-title-line">' +
                  '<span>' + esc(m.displayName) + '</span>' +
                  '<code>' + esc(m.canonicalId) + '</code>' +
                  '<span class="badge">v' + esc(m.version) + '</span>' +
                  '<span class="badge badge-' + esc(m.sourceKind) + '">' + esc(m.sourceKind) + '</span>' +
                  '<span class="badge badge-' + esc(m.loadState) + '">' + esc(m.loadState) + '</span>' +
                  warnBadges.join('') +
                '</div>' +
                '<div class="mod-subline">' +
                  '<span>Publisher: ' + esc(m.publisher) + '</span>' +
                  '<span>Loaded: ' + (m.loaded ? 'yes' : 'no') + ' (loads=' + esc(m.loadCount) + ')</span>' +
                  '<span>Deps: ' + esc((m.dependencyIds || []).length) + '</span>' +
                  '<span>Perms: ' + esc((m.permissions && m.permissions.required || []).length) + '</span>' +
                '</div>' +
              '</div>' +
              '<button type="button" class="toggle-switch" role="switch" tabindex="-1" ' +
                'aria-checked="' + (m.enabled ? 'true' : 'false') + '" ' +
                'aria-label="' + esc(switchAria) + '" ' +
                'data-action="toggle" data-module-id="' + esc(m.moduleId) + '">' +
                (m.enabled ? 'Enabled' : 'Disabled') +
              '</button>' +
            '</div>'
          );
        }).join('');

        renderDetail(selected);
      }

      function renderDetail(m) {
        const pane = document.getElementById('detail-pane');
        if (!m) {
          pane.innerHTML = '<div class="empty-msg">Select a module from the list to inspect details.</div>';
          return;
        }
        const perms = m.permissions || {};
        const contrib = m.contributions || {};
        const metrics = m.activeMetrics || {};
        const errorBlock = m.lastError
          ? '<div class="callout callout-err" role="alert"><strong>Activation Error (' + esc(m.lastError.code || 'ERROR') + '):</strong> ' + esc(m.lastError.message) + '</div>'
          : '';
        const coexBlock = m.coexistenceWarning
          ? '<div class="callout callout-warn"><strong>Legacy Extension Coexistence:</strong> ' + esc(m.coexistenceWarning.reason) + '</div>'
          : '';
        const backendBlock = m.backendStatus === 'offline' || m.backendStatus === 'degraded'
          ? '<div class="callout callout-err"><strong>Backend ' + esc(m.backendStatus) + ':</strong> ' + esc(m.backendNote || 'UniGateway/Engine endpoint unreachable.') + '</div>'
          : '';

        const fallbackBtn = !m.enabled && (contrib.customEditors || []).length > 0
          ? '<button type="button" class="btn" data-action="fallback-editor" data-module-id="' + esc(m.moduleId) + '" aria-label="Open files with built-in default text editor">Open with Built-in Text Editor</button>'
          : '';

        const retryBtn = (m.loadState === 'failed' || m.backendStatus === 'offline')
          ? '<button type="button" class="btn btn-primary" data-action="retry" data-module-id="' + esc(m.moduleId) + '" aria-label="Retry loading ' + esc(m.displayName) + '">Retry Load</button>'
          : '';

        const staticItems = (m.staticLimitations || []).map(function (s) {
          return '<li><code>' + esc(s.kind) + ':' + esc(s.id) + '</code> — ' + esc(s.note) + '</li>';
        }).join('');

        pane.innerHTML =
          '<h2>' + esc(m.displayName) + ' <code>' + esc(m.canonicalId) + '</code></h2>' +
          '<div class="meta-line">' +
            '<span class="badge badge-' + esc(m.sourceKind) + '">' + esc(m.sourceKind) + ' (' + esc(m.membership) + ')</span>' +
            '<span class="badge badge-' + esc(m.loadState) + '">state: ' + esc(m.loadState) + '</span>' +
            '<span>Source: ' + esc(m.sourceLabel) + '</span>' +
          '</div>' +
          '<div class="actions-row">' +
            '<button type="button" class="btn ' + (m.enabled ? 'btn-danger' : 'btn-primary') + '" data-action="toggle" data-module-id="' + esc(m.moduleId) + '" aria-label="' + (m.enabled ? 'Disable ' : 'Enable ') + esc(m.displayName) + '">' +
              (m.enabled ? 'Disable in Workspace' : 'Enable in Workspace') +
            '</button>' +
            retryBtn +
            fallbackBtn +
          '</div>' +
          errorBlock + coexBlock + backendBlock +
          '<div class="detail-grid">' +
            '<div class="kv"><span class="kv-label">Version &amp; Publisher</span><span class="kv-value">v' + esc(m.version) + ' / ' + esc(m.publisher) + '</span></div>' +
            '<div class="kv"><span class="kv-label">Boundary &amp; Root</span><span class="kv-value">' + esc(m.boundary) + ' / ' + esc(m.resourceRoot) + '</span></div>' +
            '<div class="kv"><span class="kv-label">Install / Enable / Loaded</span><span class="kv-value">installed=' + m.installed + ', enabled=' + m.enabled + ', loaded=' + m.loaded + ' (' + m.loadCount + '/' + m.setupCount + '/' + m.disposeCount + ')</span></div>' +
            '<div class="kv"><span class="kv-label">Backend / Runtime Metrics</span><span class="kv-value">backend=' + esc(m.backendStatus) + ', listeners=' + (metrics.activeListeners || 0) + ', dirty=' + (metrics.dirtyDocuments || 0) + ', ops=' + (metrics.inflightOperations || 0) + ', drafts=' + (metrics.recoverableDrafts || 0) + '</span></div>' +
          '</div>' +
          '<div class="section">' +
            '<h3>Dependencies &amp; Dependents</h3>' +
            '<div>Dependencies: ' + ((m.dependencyIds || []).length ? (m.dependencyIds || []).map(function (d) { return '<code>' + esc(d) + '</code>'; }).join(', ') : 'None') + '</div>' +
            '<div>Missing: ' + ((m.missingDependencies || []).length ? esc(m.missingDependencies.join(', ')) : 'None') + ' | Disabled: ' + ((m.disabledDependencies || []).length ? esc(m.disabledDependencies.join(', ')) : 'None') + '</div>' +
            '<div>Dependents: ' + ((m.dependents || []).length ? (m.dependents || []).map(function (d) { return '<code>' + esc(d) + '</code>'; }).join(', ') : 'None') + '</div>' +
          '</div>' +
          '<div class="section">' +
            '<h3>Permissions (No Auto-Escalation)</h3>' +
            '<div class="pill-list">' +
              ((perms.required || []).map(function (p) { return '<span class="badge">' + esc(p) + '</span>'; }).join('') || '<span class="badge">None</span>') +
            '</div>' +
            '<div class="muted-note">Optional: ' + esc((perms.optional || []).join(', ') || 'None') + ' | Degraded: ' + esc((perms.degraded || []).join(', ') || 'None') + ' | Auto-escalate: false</div>' +
          '</div>' +
          '<div class="section">' +
            '<h3>Declared Contributions</h3>' +
            '<div>Commands: ' + (contrib.commands || []).length + ' | Views: ' + (contrib.views || []).length + ' | CustomEditors: ' + (contrib.customEditors || []).length + ' | Languages: ' + (contrib.languages || []).length + ' | Keybindings: ' + (contrib.keybindingCommands || []).length + ' | Configs: ' + (contrib.configurationKeys || []).length + '</div>' +
          '</div>' +
          '<div class="section">' +
            '<h3>Static Declarations &amp; Disable Behavior</h3>' +
            (staticItems ? '<div class="callout"><ul>' + staticItems + '</ul></div>' : '<div class="callout">All views and menus hide cleanly via context keys; no static customEditors/languages registered.</div>') +
          '</div>';
      }

      function openSafetyDialog(impact) {
        pendingDisableImpact = impact;
        const dlg = document.getElementById('safety-dialog');
        const body = document.getElementById('safety-dialog-body');
        const cascadeRow = document.getElementById('safety-cascade-row');
        const cascadeCheck = document.getElementById('safety-cascade-checkbox');
        const reasons = (impact.blockReasons || []).map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('');
        const dirtyDocs = [].concat(impact.dirtyDocuments || [], impact.dirtyWorkspaceFiles || []);
        const deps = [].concat(impact.activeDependents || [], impact.enabledDependents || []);
        const reloadList = (impact.reloadRequiredFor || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('');
        const fallbackList = (impact.fallbackOpeners || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('');

        body.innerHTML =
          '<p>Disabling <strong>' + esc(impact.displayName) + '</strong> (<code>' + esc(impact.canonicalId) + '</code>) requires confirmation:</p>' +
          '<div class="callout callout-warn"><ul>' + reasons + '</ul></div>' +
          (dirtyDocs.length ? '<p>Dirty unsaved documents (' + dirtyDocs.length + ') will be backed up as recoverable drafts and never discarded.</p>' : '') +
          (impact.inflightOperations > 0 ? '<p>Inflight operations (' + impact.inflightOperations + ') will be cancelled cleanly via WebviewOperationFence.</p>' : '') +
          (reloadList ? '<div class="callout"><strong>Static declarations persisting until reload:</strong><ul>' + reloadList + '</ul></div>' : '') +
          (fallbackList ? '<div class="callout"><strong>Fallback openers:</strong><ul>' + fallbackList + '</ul></div>' : '');

        if (deps.length > 0) {
          cascadeRow.hidden = false;
          cascadeCheck.checked = true;
        } else {
          cascadeRow.hidden = true;
        }
        dlg.hidden = false;
        document.getElementById('safety-cancel-btn').focus();
      }

      function closeSafetyDialog() {
        document.getElementById('safety-dialog').hidden = true;
        pendingDisableImpact = null;
      }

      function openDepDialog(impact) {
        pendingEnableImpact = impact;
        const dlg = document.getElementById('dep-dialog');
        const body = document.getElementById('dep-dialog-body');
        body.innerHTML =
          '<p>Enabling <strong>' + esc(impact.displayName) + '</strong> requires enabling disabled dependencies:</p>' +
          '<div class="callout callout-warn">' +
            '<div>Dependencies: <code>' + esc((impact.disabledDependencies || []).join(', ')) + '</code></div>' +
            '<div>Required Permissions: <code>' + esc((impact.requiredPermissions || []).join(', ') || 'None') + '</code></div>' +
            '<div>Permissions are strictly bounded and will NOT auto-escalate.</div>' +
          '</div>';
        dlg.hidden = false;
        document.getElementById('dep-cancel-btn').focus();
      }

      function closeDepDialog() {
        document.getElementById('dep-dialog').hidden = true;
        pendingEnableImpact = null;
      }

      function selectByOffset(offset) {
        const visible = getFilteredModules();
        if (visible.length === 0) return;
        let idx = visible.findIndex(function (m) { return m.moduleId === selectedId; });
        if (idx < 0) idx = 0;
        const nextIdx = Math.max(0, Math.min(visible.length - 1, idx + offset));
        selectedId = visible[nextIdx].moduleId;
        renderListbox();
        const opt = document.getElementById('mod-opt-' + selectedId);
        if (opt && typeof opt.scrollIntoView === 'function') {
          opt.scrollIntoView({ block: 'nearest' });
        }
      }

      function selectBoundary(first) {
        const visible = getFilteredModules();
        if (visible.length === 0) return;
        selectedId = first ? visible[0].moduleId : visible[visible.length - 1].moduleId;
        renderListbox();
      }

      function triggerToggle(moduleId) {
        const m = (state.modules || []).find(function (x) { return x.moduleId === moduleId || x.canonicalId === moduleId; });
        if (!m) return;
        sendToHost({ type: 'toggleEnable', moduleId: m.moduleId, enabled: !m.enabled });
      }

      document.getElementById('refresh-btn').addEventListener('click', function () {
        sendToHost({ type: 'refresh' });
      });

      document.getElementById('search-input').addEventListener('input', function (e) {
        searchQuery = e.target.value || '';
        renderListbox();
      });

      document.getElementById('filter-tabs').addEventListener('click', function (e) {
        const btn = e.target.closest('[data-filter]');
        if (!btn) return;
        activeFilter = btn.dataset.filter || 'all';
        document.querySelectorAll('#filter-tabs [role="tab"]').forEach(function (t) {
          t.setAttribute('aria-selected', t === btn ? 'true' : 'false');
        });
        renderListbox();
      });

      document.getElementById('module-listbox').addEventListener('click', function (e) {
        const toggleBtn = e.target.closest('[data-action="toggle"]');
        if (toggleBtn) {
          selectedId = toggleBtn.dataset.moduleId;
          renderListbox();
          triggerToggle(toggleBtn.dataset.moduleId);
          return;
        }
        const row = e.target.closest('[role="option"]');
        if (row) {
          selectedId = row.dataset.moduleId;
          renderListbox();
        }
      });

      document.getElementById('module-listbox').addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          selectByOffset(1);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          selectByOffset(-1);
        } else if (e.key === 'Home') {
          e.preventDefault();
          selectBoundary(true);
        } else if (e.key === 'End') {
          e.preventDefault();
          selectBoundary(false);
        } else if (e.key === ' ') {
          e.preventDefault();
          if (selectedId) triggerToggle(selectedId);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const m = (state.modules || []).find(function (x) { return x.moduleId === selectedId; });
          if (m) {
            setBanner('Inspecting ' + m.displayName + ' (' + m.sourceKind + ', ' + m.loadState + ')', 'info');
          }
        }
      });

      document.getElementById('detail-pane').addEventListener('click', function (e) {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;
        const modId = btn.dataset.moduleId;
        if (action === 'toggle') triggerToggle(modId);
        else if (action === 'retry') sendToHost({ type: 'retry', moduleId: modId });
        else if (action === 'fallback-editor') sendToHost({ type: 'openFallbackEditor', moduleId: modId });
      });

      document.getElementById('safety-cancel-btn').addEventListener('click', function () {
        const modId = pendingDisableImpact && pendingDisableImpact.moduleId;
        closeSafetyDialog();
        if (modId) sendToHost({ type: 'cancelDisable', moduleId: modId });
        document.getElementById('module-listbox').focus();
      });

      document.getElementById('safety-confirm-btn').addEventListener('click', function () {
        if (!pendingDisableImpact) return;
        const modId = pendingDisableImpact.moduleId;
        const cascade = Boolean(document.getElementById('safety-cascade-checkbox').checked);
        closeSafetyDialog();
        sendToHost({ type: 'confirmDisable', moduleId: modId, cascade: cascade });
        document.getElementById('module-listbox').focus();
      });

      document.getElementById('dep-cancel-btn').addEventListener('click', function () {
        const modId = pendingEnableImpact && pendingEnableImpact.moduleId;
        closeDepDialog();
        if (modId) sendToHost({ type: 'cancelEnable', moduleId: modId });
        document.getElementById('module-listbox').focus();
      });

      document.getElementById('dep-confirm-btn').addEventListener('click', function () {
        if (!pendingEnableImpact) return;
        const modId = pendingEnableImpact.moduleId;
        closeDepDialog();
        sendToHost({ type: 'confirmEnableDeps', moduleId: modId });
        document.getElementById('module-listbox').focus();
      });

      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
          if (!document.getElementById('safety-dialog').hidden) {
            e.preventDefault();
            document.getElementById('safety-cancel-btn').click();
          } else if (!document.getElementById('dep-dialog').hidden) {
            e.preventDefault();
            document.getElementById('dep-cancel-btn').click();
          }
        }
      });

      function handleInboundMessage(msg) {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'state' && msg.snapshot) {
          state = msg.snapshot;
          renderSummary();
          renderGlobalStaticLimitations();
          renderListbox();
          if (msg.notice) {
            setBanner(msg.notice, msg.noticeKind || 'info');
          }
        } else if (msg.type === 'actionResult' && msg.result) {
          const res = msg.result;
          if (res.snapshot) {
            state = res.snapshot;
            renderSummary();
            renderListbox();
          }
          if (res.status === 'confirmation-required' && res.disableImpact) {
            openSafetyDialog(res.disableImpact);
            setBanner(res.message, 'warning');
          } else if (res.status === 'dependency-confirmation-required' && res.enableImpact) {
            openDepDialog(res.enableImpact);
            setBanner(res.message, 'warning');
          } else {
            setBanner(res.message, res.ok ? 'info' : res.status === 'cancelled' ? 'info' : 'error');
          }
        }
      }

      window.addEventListener('message', function (event) {
        if (event.data && event.data.__unionManagerOutbound) return;
        handleInboundMessage(event.data);
      });
      window.__unionManagerReceiveMessage = handleInboundMessage;
      window.__unionManagerGetState = function () { return state; };

      renderSummary();
      renderGlobalStaticLimitations();
      renderListbox();
    })();
  </script>
</body>
</html>`
}

export class ManagerWebviewController {
  readonly #service: SubpluginManagerService
  readonly #onFallbackOpenRequested?: (moduleId: string) => Promise<void> | void
  #activePanel: VscodeWebviewPanelLike | undefined
  #subDisposable: { dispose(): void } | undefined
  #msgDisposable: VscodeDisposable | undefined
  #disposeListener: VscodeDisposable | undefined

  constructor(options: {
    readonly service: SubpluginManagerService
    readonly onFallbackOpenRequested?: (moduleId: string) => Promise<void> | void
  }) {
    this.#service = options.service
    this.#onFallbackOpenRequested = options.onFallbackOpenRequested
  }

  get activePanel(): VscodeWebviewPanelLike | undefined {
    return this.#activePanel
  }

  open(
    createPanel: (viewType: string, title: string, options: Record<string, unknown>) => VscodeWebviewPanelLike,
    options: { readonly initialSelectedId?: string } = {},
  ): VscodeWebviewPanelLike {
    if (this.#activePanel) {
      this.#activePanel.reveal?.(undefined, false)
      void this.#activePanel.webview.postMessage?.({
        type: 'state',
        snapshot: this.#service.getSnapshot(),
      })
      return this.#activePanel
    }

    const panel = createPanel('union.subpluginManager', 'Union Subplugin Manager', {
      enableScripts: true,
      retainContextWhenHidden: true,
    })
    panel.webview.options = { enableScripts: true }
    const snapshot = this.#service.getSnapshot()
    panel.webview.html = renderManagerHtml(snapshot, {
      initialSelectedId: options.initialSelectedId,
    })

    this.#activePanel = panel
    this.#subDisposable = this.#service.subscribe((nextSnapshot) => {
      void panel.webview.postMessage?.({
        type: 'state',
        snapshot: nextSnapshot,
      })
    })

    if (panel.webview.onDidReceiveMessage) {
      this.#msgDisposable = panel.webview.onDidReceiveMessage((raw) => {
        void this.handleMessage(raw, panel)
      })
    }

    this.#disposeListener = panel.onDidDispose(() => {
      this.#cleanupPanelRefs()
    })

    return panel
  }

  async handleMessage(
    raw: unknown,
    panel: VscodeWebviewPanelLike | undefined = this.#activePanel,
  ): Promise<ManagerToggleResult | undefined> {
    if (!raw || typeof raw !== 'object') return undefined
    const msg = raw as Partial<ManagerWebviewInboundMessage>

    const post = (payload: unknown) => {
      void panel?.webview.postMessage?.(payload)
    }

    try {
      if (msg.type === 'ready' || msg.type === 'refresh') {
        post({ type: 'state', snapshot: this.#service.getSnapshot() })
        return undefined
      }
      if (msg.type === 'toggleEnable' && typeof msg.moduleId === 'string') {
        const result = await this.#service.setModuleEnabled(msg.moduleId, Boolean(msg.enabled))
        post({ type: 'actionResult', result })
        return result
      }
      if (msg.type === 'confirmDisable' && typeof msg.moduleId === 'string') {
        const result = await this.#service.setModuleEnabled(msg.moduleId, false, {
          confirm: true,
          cascade: msg.cascade !== false,
        })
        post({ type: 'actionResult', result })
        return result
      }
      if (msg.type === 'cancelDisable' && typeof msg.moduleId === 'string') {
        const result = await this.#service.setModuleEnabled(msg.moduleId, false, {
          cancel: true,
        })
        post({ type: 'actionResult', result })
        return result
      }
      if (msg.type === 'confirmEnableDeps' && typeof msg.moduleId === 'string') {
        const result = await this.#service.setModuleEnabled(msg.moduleId, true, {
          enableDependencies: true,
        })
        post({ type: 'actionResult', result })
        return result
      }
      if (msg.type === 'cancelEnable' && typeof msg.moduleId === 'string') {
        const result = await this.#service.setModuleEnabled(msg.moduleId, true, {
          cancel: true,
        })
        post({ type: 'actionResult', result })
        return result
      }
      if (msg.type === 'retry' && typeof msg.moduleId === 'string') {
        const result = await this.#service.retryModule(msg.moduleId)
        post({ type: 'actionResult', result })
        return result
      }
      if (msg.type === 'openFallbackEditor' && typeof msg.moduleId === 'string') {
        await this.#onFallbackOpenRequested?.(msg.moduleId)
        post({
          type: 'state',
          snapshot: this.#service.getSnapshot(),
          notice: `Triggered built-in default editor fallback for ${msg.moduleId}.`,
          noticeKind: 'info',
        })
        return undefined
      }
    } catch (err) {
      post({
        type: 'state',
        snapshot: this.#service.getSnapshot(),
        notice: sanitizeServiceMessage(err instanceof Error ? err.message : String(err)),
        noticeKind: 'error',
      })
    }
    return undefined
  }

  #cleanupPanelRefs(): void {
    this.#activePanel = undefined
    this.#subDisposable?.dispose()
    this.#subDisposable = undefined
    this.#msgDisposable?.dispose()
    this.#msgDisposable = undefined
    this.#disposeListener?.dispose()
    this.#disposeListener = undefined
  }

  dispose(): void {
    const p = this.#activePanel
    this.#cleanupPanelRefs()
    p?.dispose()
  }
}
