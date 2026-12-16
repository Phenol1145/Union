import * as crypto from 'crypto'
import { COMMON_TIMEZONES, escapeHtml, safeJsonForScript } from './helpers'
import type { WorkbenchSnapshot, WorkbenchTab } from './types'

export interface RenderWorkbenchHtmlOptions {
    snapshot: WorkbenchSnapshot
    initialTab?: WorkbenchTab
    selectedTimetableId?: string | null
    nonce?: string
}

/** Monochrome 16x16 inline SVG icons (zero colored Unicode emojis). */
const ICONS = {
    clock: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><polyline points="8 4.5 8 8 10.5 9.5"/></svg>',
    tree: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="4" height="3" rx="0.6"/><rect x="10" y="6.5" width="4" height="3" rx="0.6"/><rect x="10" y="11" width="4" height="3" rx="0.6"/><path d="M4 5v7.5h6M4 8h6"/></svg>',
    timetable: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="12" height="10.5" rx="1.2"/><line x1="2" y1="6.5" x2="14" y2="6.5"/><line x1="5.5" y1="1.8" x2="5.5" y2="4"/><line x1="10.5" y1="1.8" x2="10.5" y2="4"/></svg>',
    refresh: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7"/><polyline points="13.5 2.5 13.5 5.5 10.5 5.5"/></svg>',
    play: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="4.5 3 13 8 4.5 13 4.5 3"/></svg>',
    pause: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="2.8" height="10" rx="0.5"/><rect x="9.2" y="3" width="2.8" height="10" rx="0.5"/></svg>',
    next: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="3 3.5 9.5 8 3 12.5 3 3.5"/><line x1="12" y1="3.5" x2="12" y2="12.5"/></svg>',
    stop: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1"/></svg>',
    plus: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="8" y1="3" x2="8" y2="13"/><line x1="3" y1="8" x2="13" y2="8"/></svg>',
    trash: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 4.5 13 4.5"/><path d="M5.5 4.5V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5"/><path d="M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5"/></svg>',
    edit: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.2 2.6l2.2 2.2-7.4 7.4-2.8.6.6-2.8 7.4-7.4z"/></svg>',
    pin: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2.5h4l-.6 3.5 2.1 2v1H8.7v4.5L8 14.5l-.7-1V9H4.5V8l2.1-2L6 2.5z"/></svg>',
    up: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 10 8 6 12 10"/></svg>',
    down: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 6 8 10 12 6"/></svg>',
    globe: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><ellipse cx="8" cy="8" rx="2.8" ry="6"/><line x1="2.2" y1="8" x2="13.8" y2="8"/></svg>',
    file: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2h5.5L13 5.5V14H4V2z"/><polyline points="9.5 2 9.5 5.5 13 5.5"/></svg>',
}

export function renderWorkbenchHtml(options: RenderWorkbenchHtmlOptions): string {
    const nonce = options.nonce || crypto.randomBytes(16).toString('base64')
    const initialTab: WorkbenchTab = options.initialTab || 'clock'
    const bootPayload = safeJsonForScript({
        snapshot: options.snapshot,
        initialTab,
        selectedTimetableId: options.selectedTimetableId ?? null,
        timeZones: COMMON_TIMEZONES,
    })

    const serverLabel = escapeHtml(options.snapshot.serverUrl || 'http://127.0.0.1:47290')

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${escapeHtml(nonce)}' 'unsafe-inline'; script-src 'nonce-${escapeHtml(nonce)}';">
<title>UniTime Workbench</title>
<style nonce="${escapeHtml(nonce)}">
:root {
    --ut-radius: 6px;
    --ut-radius-sm: 4px;
    --ut-border: var(--vscode-panel-border, var(--vscode-widget-border, rgba(128,128,128,0.28)));
    --ut-surface: var(--vscode-editorWidget-background, var(--vscode-sideBar-background));
    --ut-surface-2: var(--vscode-list-hoverBackground, rgba(128,128,128,0.08));
    --ut-fg: var(--vscode-foreground);
    --ut-muted: var(--vscode-descriptionForeground);
    --ut-accent: var(--vscode-button-background);
    --ut-accent-fg: var(--vscode-button-foreground);
    --ut-accent-hover: var(--vscode-button-hoverBackground);
    --ut-sec-bg: var(--vscode-button-secondaryBackground);
    --ut-sec-fg: var(--vscode-button-secondaryForeground);
    --ut-sec-hover: var(--vscode-button-secondaryHoverBackground);
    --ut-danger: var(--vscode-errorForeground, #f14c4c);
    --ut-warn: var(--vscode-editorWarning-foreground, #cca700);
    --ut-focus-color: var(--vscode-charts-blue, var(--vscode-button-background));
    --ut-break-color: var(--vscode-charts-green, var(--vscode-terminal-ansiGreen));
    --ut-input-bg: var(--vscode-input-background);
    --ut-input-fg: var(--vscode-input-foreground);
    --ut-input-border: var(--vscode-input-border, var(--ut-border));
}

* { box-sizing: border-box; }
html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    background: var(--vscode-editor-background);
    color: var(--ut-fg);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
    line-height: 1.45;
}

.ut-app {
    display: flex;
    flex-direction: column;
    min-height: 100vh;
}

.ut-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 18px;
    border-bottom: 1px solid var(--ut-border);
    background: var(--ut-surface);
    position: sticky;
    top: 0;
    z-index: 10;
}

.ut-brand {
    display: flex;
    align-items: center;
    gap: 8px;
    font-weight: 600;
    font-size: 14px;
}

.ut-tabs {
    display: flex;
    align-items: center;
    gap: 4px;
}

.ut-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border: 1px solid transparent;
    border-radius: var(--ut-radius-sm);
    background: transparent;
    color: var(--ut-muted);
    cursor: pointer;
    font-size: 13px;
    font-family: inherit;
}
.ut-tab:hover {
    background: var(--ut-surface-2);
    color: var(--ut-fg);
}
.ut-tab.active {
    background: var(--vscode-tab-activeBackground, var(--vscode-editor-background));
    color: var(--ut-fg);
    border-color: var(--ut-border);
    font-weight: 600;
}

.ut-header-right {
    display: flex;
    align-items: center;
    gap: 10px;
}

.ut-conn-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--ut-muted);
    padding: 3px 8px;
    border: 1px solid var(--ut-border);
    border-radius: 999px;
}
.ut-conn-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--ut-break-color);
}
.ut-conn-dot.offline {
    background: var(--ut-danger);
}

.ut-main {
    flex: 1;
    padding: 18px;
    max-width: 1120px;
    width: 100%;
    margin: 0 auto;
}

.ut-banner {
    padding: 9px 12px;
    border-radius: var(--ut-radius-sm);
    margin-bottom: 14px;
    border: 1px solid var(--ut-border);
    background: var(--ut-surface);
    font-size: 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}
.ut-banner.error {
    border-color: var(--ut-danger);
    color: var(--ut-danger);
}
.ut-banner.hint {
    border-color: var(--ut-focus-color);
    color: var(--ut-fg);
}

.ut-card {
    background: var(--ut-surface);
    border: 1px solid var(--ut-border);
    border-radius: var(--ut-radius);
    padding: 16px;
    margin-bottom: 16px;
}

.ut-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
}
.ut-card-title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
}

.ut-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: var(--ut-radius-sm);
    border: 1px solid transparent;
    background: var(--ut-sec-bg);
    color: var(--ut-sec-fg);
    cursor: pointer;
    font-size: 12px;
    font-family: inherit;
    white-space: nowrap;
}
.ut-btn:hover { background: var(--ut-sec-hover); }
.ut-btn.primary {
    background: var(--ut-accent);
    color: var(--ut-accent-fg);
}
.ut-btn.primary:hover { background: var(--ut-accent-hover); }
.ut-btn.danger {
    background: transparent;
    border-color: var(--ut-danger);
    color: var(--ut-danger);
}
.ut-btn.danger:hover {
    background: var(--ut-surface-2);
}
.ut-btn.ghost {
    background: transparent;
    color: var(--ut-muted);
    padding: 4px 7px;
}
.ut-btn.ghost:hover {
    background: var(--ut-surface-2);
    color: var(--ut-fg);
}
.ut-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
}

.ut-input, .ut-select {
    background: var(--ut-input-bg);
    color: var(--ut-input-fg);
    border: 1px solid var(--ut-input-border);
    border-radius: var(--ut-radius-sm);
    padding: 6px 9px;
    font-size: 12px;
    font-family: inherit;
    width: 100%;
}
.ut-input:focus, .ut-select:focus {
    outline: 1px solid var(--vscode-focusBorder);
}

.ut-label {
    display: block;
    font-size: 11px;
    color: var(--ut-muted);
    margin-bottom: 4px;
}

.ut-grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
}
@media (max-width: 720px) {
    .ut-grid-2 { grid-template-columns: 1fr; }
}

/* World Clock Bar */
.ut-worldclock-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    flex-wrap: wrap;
    padding: 12px 16px;
}
.ut-wc-left {
    display: flex;
    align-items: baseline;
    gap: 14px;
    flex-wrap: wrap;
}
.ut-wc-time {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 26px;
    font-weight: 700;
    letter-spacing: 0.04em;
    font-variant-numeric: tabular-nums;
    line-height: 1.1;
}
.ut-wc-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
}
.ut-wc-date {
    font-size: 12px;
    font-weight: 500;
    color: var(--ut-fg);
}
.ut-wc-tz {
    font-size: 11px;
    color: var(--ut-muted);
    font-family: var(--vscode-editor-font-family, monospace);
}
.ut-wc-right {
    display: flex;
    align-items: center;
    gap: 8px;
}
.ut-wc-tz-label {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    color: var(--ut-muted);
    white-space: nowrap;
}
.ut-wc-select {
    width: auto;
    min-width: 210px;
    max-width: 280px;
}

/* Clock Tab */
.ut-clock-hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 18px 12px 12px;
}
.ut-clock-status {
    font-size: 11px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--ut-muted);
    margin-bottom: 6px;
}
.ut-clock-readout {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 52px;
    font-weight: 700;
    letter-spacing: 0.04em;
    line-height: 1.1;
    margin: 4px 0 10px;
}
.ut-clock-readout.overtime {
    color: var(--ut-warn);
}
.ut-clock-meta {
    font-size: 13px;
    color: var(--ut-fg);
    margin-bottom: 12px;
}
.ut-clock-submeta {
    font-size: 12px;
    color: var(--ut-muted);
    margin-top: 2px;
}
.ut-clock-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 8px;
    margin-top: 10px;
}

.ut-mode-toggle {
    display: inline-flex;
    border: 1px solid var(--ut-border);
    border-radius: var(--ut-radius-sm);
    overflow: hidden;
}
.ut-mode-btn {
    padding: 5px 14px;
    border: none;
    background: transparent;
    color: var(--ut-muted);
    cursor: pointer;
    font-size: 12px;
    font-family: inherit;
}
.ut-mode-btn.active {
    background: var(--ut-accent);
    color: var(--ut-accent-fg);
    font-weight: 600;
}

.ut-timeline {
    display: flex;
    width: 100%;
    gap: 4px;
    margin: 12px 0 6px;
    min-height: 30px;
}
.ut-timeline-seg {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 4px 6px;
    border-radius: var(--ut-radius-sm);
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    border: 1px solid var(--ut-border);
    opacity: 0.72;
}
.ut-timeline-seg.focus {
    background: color-mix(in srgb, var(--ut-focus-color) 24%, transparent);
}
.ut-timeline-seg.break {
    background: color-mix(in srgb, var(--ut-break-color) 24%, transparent);
}
.ut-timeline-seg.current {
    opacity: 1;
    border-color: var(--ut-fg);
    font-weight: 600;
}
.ut-timeline-seg.done {
    opacity: 0.42;
}

.ut-stats-row {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 14px;
}
.ut-stat-box {
    border: 1px solid var(--ut-border);
    border-radius: var(--ut-radius-sm);
    padding: 10px 12px;
    background: var(--vscode-editor-background);
}
.ut-stat-label {
    font-size: 11px;
    color: var(--ut-muted);
}
.ut-stat-val {
    font-size: 18px;
    font-weight: 600;
    margin-top: 2px;
}

.ut-entry-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
}
.ut-entry-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
    border: 1px solid var(--ut-border);
    border-radius: var(--ut-radius-sm);
    background: var(--vscode-editor-background);
}
.ut-entry-main {
    min-width: 0;
    flex: 1;
}
.ut-entry-title {
    font-weight: 500;
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
}
.ut-entry-sub {
    font-size: 11px;
    color: var(--ut-muted);
    margin-top: 2px;
}
.ut-badge {
    display: inline-flex;
    align-items: center;
    padding: 1px 6px;
    border-radius: 999px;
    font-size: 10px;
    border: 1px solid var(--ut-border);
    color: var(--ut-muted);
}
.ut-badge.accent {
    border-color: var(--ut-focus-color);
    color: var(--ut-fg);
}

/* Activities Tree Tab */
.ut-tree-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
}
.ut-tree-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
    border: 1px solid var(--ut-border);
    border-radius: var(--ut-radius-sm);
    background: var(--vscode-editor-background);
}
.ut-tree-left {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1;
}
.ut-tree-name {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.ut-tree-metrics {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
}
.ut-prop-bar-wrap {
    width: 72px;
    height: 6px;
    border-radius: 999px;
    background: var(--ut-surface-2);
    overflow: hidden;
}
.ut-prop-bar {
    height: 100%;
    background: var(--ut-focus-color);
    border-radius: 999px;
}
.ut-tree-durations {
    font-size: 11px;
    color: var(--ut-muted);
    min-width: 118px;
    text-align: right;
    font-family: var(--vscode-editor-font-family, monospace);
}
.ut-tree-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
}

/* Inline dialog bar */
.ut-inline-dialog {
    border: 1px solid var(--ut-focus-color);
    border-radius: var(--ut-radius-sm);
    padding: 12px;
    margin-bottom: 12px;
    background: var(--vscode-editor-background);
}
.ut-inline-dialog-title {
    font-weight: 600;
    margin-bottom: 8px;
    font-size: 12px;
}
.ut-inline-dialog-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
}

/* TimeTables Split Editor */
.ut-tt-layout {
    display: grid;
    grid-template-columns: 240px minmax(0, 1fr);
    gap: 14px;
    align-items: start;
}
@media (max-width: 780px) {
    .ut-tt-layout { grid-template-columns: 1fr; }
}
.ut-tt-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
}
.ut-tt-item {
    text-align: left;
    padding: 9px 10px;
    border: 1px solid var(--ut-border);
    border-radius: var(--ut-radius-sm);
    background: var(--vscode-editor-background);
    color: var(--ut-fg);
    cursor: pointer;
    font-family: inherit;
}
.ut-tt-item:hover { background: var(--ut-surface-2); }
.ut-tt-item.selected {
    border-color: var(--ut-focus-color);
    background: var(--ut-surface-2);
}
.ut-tt-item-name { font-weight: 600; font-size: 12px; }
.ut-tt-item-sub { font-size: 11px; color: var(--ut-muted); margin-top: 2px; }

.ut-seg-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 12px 0;
}
.ut-seg-row {
    display: grid;
    grid-template-columns: minmax(110px, 1.3fr) 92px 78px minmax(110px, 1.1fr) auto auto;
    gap: 6px;
    align-items: center;
    padding: 8px;
    border: 1px solid var(--ut-border);
    border-radius: var(--ut-radius-sm);
    background: var(--vscode-editor-background);
}
@media (max-width: 860px) {
    .ut-seg-row { grid-template-columns: 1fr 1fr; }
}
.ut-checkbox-label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    color: var(--ut-muted);
    white-space: nowrap;
}
.ut-empty {
    text-align: center;
    color: var(--ut-muted);
    padding: 20px 12px;
    font-size: 12px;
}
.ut-hidden { display: none !important; }
</style>
</head>
<body>
<div class="ut-app">
    <header class="ut-header">
        <div class="ut-brand">
            ${ICONS.clock}
            <span>UniTime</span>
        </div>
        <nav class="ut-tabs" role="tablist" aria-label="UniTime Views">
            <button type="button" class="ut-tab" data-tab="clock" role="tab">${ICONS.clock}<span>时钟</span></button>
            <button type="button" class="ut-tab" data-tab="activities" role="tab">${ICONS.tree}<span>事项树</span></button>
            <button type="button" class="ut-tab" data-tab="timetables" role="tab">${ICONS.timetable}<span>时间表</span></button>
        </nav>
        <div class="ut-header-right">
            <span class="ut-conn-pill" id="ut-conn-pill" title="${serverLabel}">
                <span class="ut-conn-dot" id="ut-conn-dot"></span>
                <span id="ut-conn-text">已连接</span>
            </span>
            <button type="button" class="ut-btn ghost" data-action="refresh" title="刷新数据">${ICONS.refresh}</button>
        </div>
    </header>

    <main class="ut-main">
        <div id="ut-error-banner" class="ut-banner error ut-hidden"></div>
        <section id="ut-panel-clock" class="ut-tab-panel"></section>
        <section id="ut-panel-activities" class="ut-tab-panel ut-hidden"></section>
        <section id="ut-panel-timetables" class="ut-tab-panel ut-hidden"></section>
    </main>
</div>

<script nonce="${escapeHtml(nonce)}">
(function () {
    const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage: function () {} };
    const BOOT = ${bootPayload};
    const ICONS = ${safeJsonForScript(ICONS)};
    const TIMEZONES = Array.isArray(BOOT.timeZones) ? BOOT.timeZones : [];

    const state = {
        snapshot: BOOT.snapshot,
        activeTab: BOOT.initialTab || 'clock',
        serverOffsetMs: (BOOT.snapshot && BOOT.snapshot.serverNow ? BOOT.snapshot.serverNow - Date.now() : 0),
        clockMode: (BOOT.snapshot && BOOT.snapshot.active && BOOT.snapshot.active.mode) || 'free',
        selectedActivityId: '',
        selectedTimetableId: BOOT.selectedTimetableId || '',
        noteDraft: '',
        // Inline dialog state for Activities tab (create / rename / delete confirm)
        activityDialog: null,
        // Pending delete confirmation for entries
        confirmDeleteEntryId: null,
        // Timetable editor draft
        ttEditorId: BOOT.selectedTimetableId || null,
        ttDraft: null,
        ttConfirmDeleteId: null,
        tickerId: null,
        wcTickerId: null,
    };

    function esc(s) {
        if (s === null || s === undefined) return '';
        return String(s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatDuration(sec) {
        if (!Number.isFinite(sec) || sec <= 0) return '0m';
        const total = Math.floor(sec);
        if (total < 60) return total + 's';
        const minsTotal = Math.floor(total / 60);
        const h = Math.floor(minsTotal / 60);
        const m = minsTotal % 60;
        if (h <= 0) return m + 'm';
        return m > 0 ? (h + 'h ' + m + 'm') : (h + 'h');
    }

    function formatClock(sec) {
        const safe = Number.isFinite(sec) ? Math.max(0, Math.floor(sec)) : 0;
        const h = Math.floor(safe / 3600);
        const m = Math.floor((safe % 3600) / 60);
        const s = safe % 60;
        const mm = String(m).padStart(2, '0');
        const ss = String(s).padStart(2, '0');
        if (h > 0) return String(h).padStart(2, '0') + ':' + mm + ':' + ss;
        return mm + ':' + ss;
    }

    function formatWallClockLocal(nowMs, tz) {
        const safeMs = Number.isFinite(nowMs) ? nowMs : Date.now();
        const date = new Date(safeMs);
        const trimmed = typeof tz === 'string' ? tz.trim() : '';
        let activeTz;
        let isCustom = false;
        if (trimmed) {
            try {
                new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
                activeTz = trimmed;
                isCustom = true;
            } catch (_err) {
                activeTz = undefined;
                isCustom = false;
            }
        }
        const baseOpts = activeTz ? { timeZone: activeTz } : {};
        let resolvedTimeZone = activeTz || 'UTC';
        const map = {};
        function tryFormatParts(opts) {
            try {
                const fmt = new Intl.DateTimeFormat('en-US', opts);
                resolvedTimeZone = (fmt.resolvedOptions && fmt.resolvedOptions().timeZone) || activeTz || 'UTC';
                const parts = fmt.formatToParts(date);
                for (let i = 0; i < parts.length; i++) {
                    if (parts[i].type !== 'literal') map[parts[i].type] = parts[i].value;
                }
                return Boolean(map.year && map.month && map.day && map.hour && map.minute);
            } catch (_err) {
                return false;
            }
        }
        const ok = tryFormatParts(Object.assign({}, baseOpts, {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hourCycle: 'h23',
        })) || tryFormatParts(Object.assign({}, baseOpts, {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
        }));
        const year = ok ? (map.year || '1970') : String(date.getUTCFullYear()).padStart(4, '0');
        const month = ok ? (map.month || '01') : String(date.getUTCMonth() + 1).padStart(2, '0');
        const day = ok ? (map.day || '01') : String(date.getUTCDate()).padStart(2, '0');
        const rawHour = ok ? (map.hour || '00') : String(date.getUTCHours()).padStart(2, '0');
        const hour = rawHour === '24' ? '00' : rawHour;
        const minute = ok ? (map.minute || '00') : String(date.getUTCMinutes()).padStart(2, '0');
        const second = ok ? (map.second || '00') : String(date.getUTCSeconds()).padStart(2, '0');

        let weekdayStr = '';
        try {
            weekdayStr = new Intl.DateTimeFormat('zh-CN', Object.assign({}, baseOpts, { weekday: 'short' })).format(date);
        } catch (_err) {
            weekdayStr = '';
        }

        let offsetLabel = 'UTC+00:00';
        const asUtcMs = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
        if (Number.isFinite(asUtcMs)) {
            const truncatedNowMs = Math.floor(safeMs / 1000) * 1000;
            const diffMin = Math.round((asUtcMs - truncatedNowMs) / 60000);
            if (Number.isFinite(diffMin)) {
                const sign = diffMin >= 0 ? '+' : '-';
                const absMin = Math.abs(diffMin);
                const offH = String(Math.floor(absMin / 60)).padStart(2, '0');
                const offM = String(absMin % 60).padStart(2, '0');
                offsetLabel = 'UTC' + sign + offH + ':' + offM;
            }
        }

        return {
            timeStr: hour + ':' + minute + ':' + second,
            shortTimeStr: hour + ':' + minute,
            dateStr: year + '-' + month + '-' + day,
            weekdayStr: weekdayStr,
            offsetLabel: offsetLabel,
            resolvedTimeZone: resolvedTimeZone,
            isCustom: isCustom,
        };
    }

    function formatTimeOfDay(ts) {
        if (!Number.isFinite(ts)) return '--:--';
        const tz = (state.snapshot && state.snapshot.timeZone) || '';
        return formatWallClockLocal(ts, tz).shortTimeStr;
    }

    function computeLiveDisplay(active) {
        const nowMs = Date.now() + state.serverOffsetMs;
        const base = Number.isFinite(active.accumulatedSec) ? Math.max(0, active.accumulatedSec) : 0;
        let elapsedSec = base;
        if (active.status === 'running') {
            const resumed = Number.isFinite(active.lastResumedAt) ? active.lastResumedAt : nowMs;
            elapsedSec = Math.floor(base + Math.max(0, (nowMs - resumed) / 1000));
        } else {
            const fallback = Number.isFinite(active.elapsedSec) ? active.elapsedSec : base;
            elapsedSec = Math.max(0, Math.floor(base > 0 ? base : fallback));
        }
        if (active.mode === 'plan' && active.currentSegment && active.currentSegment.durationSec > 0) {
            const target = Math.floor(active.currentSegment.durationSec);
            if (elapsedSec < target) {
                return {
                    elapsedSec: elapsedSec,
                    remainingSec: target - elapsedSec,
                    overtimeSec: 0,
                    isSegmentComplete: false,
                    displayText: formatClock(target - elapsedSec),
                };
            }
            const overtime = elapsedSec - target;
            return {
                elapsedSec: elapsedSec,
                remainingSec: 0,
                overtimeSec: overtime,
                isSegmentComplete: true,
                displayText: overtime > 0 ? ('+' + formatClock(overtime)) : '00:00',
            };
        }
        return {
            elapsedSec: elapsedSec,
            isSegmentComplete: false,
            displayText: formatClock(elapsedSec),
        };
    }

    function flattenTree(nodes, depth, parentPath) {
        const out = [];
        const list = Array.isArray(nodes) ? nodes : [];
        for (let i = 0; i < list.length; i++) {
            const n = list[i];
            if (!n) continue;
            const p = parentPath.concat([n.name]);
            out.push({ node: n, depth: depth, pathNames: p });
            if (Array.isArray(n.children) && n.children.length > 0) {
                const sub = flattenTree(n.children, depth + 1, p);
                for (let j = 0; j < sub.length; j++) out.push(sub[j]);
            }
        }
        return out;
    }

    function resolveDefaultLeaf(flat, activityId) {
        if (!activityId) return null;
        const map = {};
        for (let i = 0; i < flat.length; i++) {
            if (flat[i] && flat[i].id) map[flat[i].id] = flat[i];
        }
        const start = map[activityId];
        if (!start) return null;
        const seen = {};
        seen[start.id] = true;
        let cur = start;
        while (cur.defaultChildId && map[cur.defaultChildId] && !seen[cur.defaultChildId]) {
            seen[cur.defaultChildId] = true;
            cur = map[cur.defaultChildId];
        }
        return {
            requestedId: start.id,
            targetId: cur.id,
            targetName: cur.name,
            isRedirected: cur.id !== start.id,
        };
    }

    function ensureSelections() {
        const flat = (state.snapshot && state.snapshot.flat) || [];
        const timetables = (state.snapshot && state.snapshot.timetables) || [];
        if (!state.selectedActivityId || !flat.some(function (a) { return a.id === state.selectedActivityId; })) {
            const activeId = state.snapshot && state.snapshot.active && state.snapshot.active.requestedActivityId;
            state.selectedActivityId = activeId || (flat[0] ? flat[0].id : '');
        }
        if (!state.selectedTimetableId || !timetables.some(function (t) { return t.id === state.selectedTimetableId; })) {
            const activeTtId = state.snapshot && state.snapshot.active && state.snapshot.active.timetableId;
            state.selectedTimetableId = activeTtId || (timetables[0] ? timetables[0].id : '');
        }
        if (state.ttEditorId !== '__new__') {
            if (!state.ttEditorId || !timetables.some(function (t) { return t.id === state.ttEditorId; })) {
                state.ttEditorId = timetables[0] ? timetables[0].id : null;
                state.ttDraft = null;
            }
            if (state.ttEditorId && !state.ttDraft) {
                loadTimetableDraft(state.ttEditorId);
            }
        }
    }

    function loadTimetableDraft(ttId) {
        const timetables = (state.snapshot && state.snapshot.timetables) || [];
        const found = timetables.find(function (t) { return t.id === ttId; });
        if (!found) {
            state.ttDraft = null;
            return;
        }
        state.ttEditorId = found.id;
        state.ttDraft = {
            id: found.id,
            name: found.name || '',
            description: found.description || '',
            repeatCount: Math.max(1, Number(found.repeatCount) || 1),
            builtin: Boolean(found.builtin),
            segments: (found.segments || []).map(function (s, idx) {
                return {
                    id: s.id || ('seg-' + (idx + 1)),
                    title: s.title || '',
                    kind: s.kind === 'break' ? 'break' : 'focus',
                    durationMin: Math.max(1, Math.round((Number(s.durationSec) || 60) / 60)),
                    activityId: s.activityId || '',
                    autoAdvance: Boolean(s.autoAdvance),
                };
            }),
        };
    }

    function createNewTimetableDraft() {
        state.ttEditorId = '__new__';
        state.ttConfirmDeleteId = null;
        state.ttDraft = {
            id: '',
            name: '自定义时间表',
            description: '',
            repeatCount: 1,
            builtin: false,
            segments: [
                { id: 'seg-1', title: '专注', kind: 'focus', durationMin: 25, activityId: '', autoAdvance: false },
                { id: 'seg-2', title: '短休', kind: 'break', durationMin: 5, activityId: '', autoAdvance: false },
            ],
        };
    }

    function renderActivityOptions(selectedId, allowEmpty) {
        const flatTree = flattenTree(state.snapshot.tree || [], 0, []);
        let html = allowEmpty ? '<option value="">（沿用当前事项）</option>' : '';
        for (let i = 0; i < flatTree.length; i++) {
            const item = flatTree[i];
            const indent = item.depth > 0 ? ('\u00a0\u00a0'.repeat(item.depth) + '└ ') : '';
            const sel = item.node.id === selectedId ? ' selected' : '';
            const suffix = item.node.isDefaultBucket ? ' [默认]' : '';
            html += '<option value="' + esc(item.node.id) + '"' + sel + '>' + indent + esc(item.node.name) + suffix + '</option>';
        }
        return html;
    }

    function renderHeaderStatus() {
        const snap = state.snapshot;
        const dot = document.getElementById('ut-conn-dot');
        const text = document.getElementById('ut-conn-text');
        const pill = document.getElementById('ut-conn-pill');
        const errEl = document.getElementById('ut-error-banner');
        if (dot) dot.className = 'ut-conn-dot' + (snap.connected ? '' : ' offline');
        if (text) text.textContent = snap.connected ? '已连接' : '离线';
        if (pill) pill.title = snap.serverUrl || '';
        if (errEl) {
            if (snap.error) {
                errEl.textContent = snap.error;
                errEl.classList.remove('ut-hidden');
            } else {
                errEl.textContent = '';
                errEl.classList.add('ut-hidden');
            }
        }
        const tabs = document.querySelectorAll('.ut-tab');
        for (let i = 0; i < tabs.length; i++) {
            const t = tabs[i];
            const isAct = t.getAttribute('data-tab') === state.activeTab;
            t.classList.toggle('active', isAct);
            t.setAttribute('aria-selected', isAct ? 'true' : 'false');
        }
        const panels = ['clock', 'activities', 'timetables'];
        for (let i = 0; i < panels.length; i++) {
            const p = document.getElementById('ut-panel-' + panels[i]);
            if (p) p.classList.toggle('ut-hidden', panels[i] !== state.activeTab);
        }
    }

    function renderTimeline(timetable, currentSlotIndex) {
        if (!timetable || !Array.isArray(timetable.segments) || timetable.segments.length === 0) {
            return '';
        }
        const totalDur = timetable.segments.reduce(function (s, seg) {
            return s + Math.max(60, Number(seg.durationSec) || 60);
        }, 0);
        const segCount = timetable.segments.length;
        const activeModIndex = typeof currentSlotIndex === 'number' ? (currentSlotIndex % segCount) : -1;

        let html = '<div class="ut-timeline">';
        for (let i = 0; i < segCount; i++) {
            const seg = timetable.segments[i];
            const weight = Math.max(1, Math.round(((Number(seg.durationSec) || 60) / totalDur) * 100));
            const cls = 'ut-timeline-seg ' + (seg.kind === 'break' ? 'break' : 'focus')
                + (i === activeModIndex ? ' current' : '')
                + (activeModIndex >= 0 && i < activeModIndex ? ' done' : '');
            const min = Math.round((Number(seg.durationSec) || 0) / 60);
            html += '<div class="' + cls + '" style="flex:' + weight + ' 1 0" title="' + esc(seg.title) + ' (' + min + 'm)">'
                + esc(seg.title) + ' ' + min + 'm</div>';
        }
        html += '</div>';
        return html;
    }

    function renderWorldClockBar() {
        const tz = (state.snapshot && state.snapshot.timeZone) || '';
        const wc = formatWallClockLocal(Date.now() + state.serverOffsetMs, tz);
        const hasPreset = TIMEZONES.some(function (item) { return item.value === tz; });
        let optionsHtml = '';
        for (let i = 0; i < TIMEZONES.length; i++) {
            const item = TIMEZONES[i];
            const sel = item.value === tz ? ' selected' : '';
            optionsHtml += '<option value="' + esc(item.value) + '"' + sel + '>' + esc(item.label) + '</option>';
        }
        if (tz && !hasPreset) {
            optionsHtml += '<option value="' + esc(tz) + '" selected>' + esc(tz) + ' (自定义)</option>';
        }
        optionsHtml += '<option value="__custom__">自定义时区…</option>';

        return '<div class="ut-card ut-worldclock-bar">'
            + '<div class="ut-wc-left">'
            + '<div class="ut-wc-time" id="ut-wc-time">' + esc(wc.timeStr) + '</div>'
            + '<div class="ut-wc-meta">'
            + '<div class="ut-wc-date" id="ut-wc-date">' + esc(wc.dateStr + (wc.weekdayStr ? (' ' + wc.weekdayStr) : '')) + '</div>'
            + '<div class="ut-wc-tz" id="ut-wc-tz">' + esc(wc.resolvedTimeZone + ' · ' + wc.offsetLabel) + '</div>'
            + '</div>'
            + '</div>'
            + '<div class="ut-wc-right">'
            + '<label class="ut-wc-tz-label" for="ut-wc-tz-select">' + ICONS.globe + '<span>目标时区</span></label>'
            + '<select id="ut-wc-tz-select" class="ut-select ut-wc-select" data-field="worldclock-tz">'
            + optionsHtml
            + '</select>'
            + '</div>'
            + '</div>';
    }

    function updateWorldClockDom() {
        const timeEl = document.getElementById('ut-wc-time');
        if (!timeEl) return;
        const tz = (state.snapshot && state.snapshot.timeZone) || '';
        const wc = formatWallClockLocal(Date.now() + state.serverOffsetMs, tz);
        timeEl.textContent = wc.timeStr;
        const dateEl = document.getElementById('ut-wc-date');
        if (dateEl) dateEl.textContent = wc.dateStr + (wc.weekdayStr ? (' ' + wc.weekdayStr) : '');
        const tzEl = document.getElementById('ut-wc-tz');
        if (tzEl) tzEl.textContent = wc.resolvedTimeZone + ' · ' + wc.offsetLabel;
    }

    function renderClockTab() {
        const el = document.getElementById('ut-panel-clock');
        if (!el) return;
        const snap = state.snapshot;
        const active = snap.active;
        const timetables = snap.timetables || [];
        const flat = snap.flat || [];
        const stats = snap.stats || { todayTotalSec: 0, allTimeTotalSec: 0, todaySessionCount: 0 };

        let heroHtml = '';
        if (active) {
            const live = computeLiveDisplay(active);
            const statusText = active.status === 'paused'
                ? '已暂停'
                : (live.isSegmentComplete ? '当前分段已到期' : (active.mode === 'plan' ? '计划计时中' : '自由计时中'));
            const pathLabel = (active.resolvedPathNames && active.resolvedPathNames.length > 0)
                ? active.resolvedPathNames.join(' / ')
                : (active.resolvedActivityName || active.requestedActivityName);
            const segInfo = active.mode === 'plan' && active.currentSegment
                ? ('时间表：' + esc(active.timetableName || '计划') + ' · 第 ' + ((active.slotIndex || 0) + 1)
                    + (active.totalSlots ? ('/' + active.totalSlots) : '') + ' 段 · ' + esc(active.currentSegment.title))
                : '自由模式（正向计时）';
            const activeTt = timetables.find(function (t) { return t.id === active.timetableId; });

            heroHtml = '<div class="ut-card">'
                + '<div class="ut-clock-hero">'
                + '<div class="ut-clock-status" id="ut-live-status">' + esc(statusText) + '</div>'
                + '<div class="ut-clock-readout' + (live.isSegmentComplete ? ' overtime' : '') + '" id="ut-live-readout">' + esc(live.displayText) + '</div>'
                + '<div class="ut-clock-meta">' + esc(pathLabel)
                + '<div class="ut-clock-submeta">' + segInfo + (active.note ? (' · ' + esc(active.note)) : '') + '</div>'
                + '</div>'
                + (active.mode === 'plan' && activeTt ? renderTimeline(activeTt, active.slotIndex) : '')
                + '<div class="ut-clock-controls">'
                + (active.status === 'running'
                    ? '<button type="button" class="ut-btn primary" data-action="clock-pause">' + ICONS.pause + '<span>暂停</span></button>'
                    : '<button type="button" class="ut-btn primary" data-action="clock-resume">' + ICONS.play + '<span>继续</span></button>')
                + (active.mode === 'plan'
                    ? '<button type="button" class="ut-btn" data-action="clock-next">' + ICONS.next + '<span>下一段</span></button>'
                    : '')
                + '<button type="button" class="ut-btn" data-action="clock-stop-save">' + ICONS.stop + '<span>结束并保存</span></button>'
                + '<button type="button" class="ut-btn danger" data-action="clock-stop-discard">' + ICONS.trash + '<span>放弃</span></button>'
                + '</div>'
                + '</div>'
                + '</div>';
        } else {
            const leafHint = resolveDefaultLeaf(flat, state.selectedActivityId);
            const selectedTt = timetables.find(function (t) { return t.id === state.selectedTimetableId; });
            const hasActivities = flat.length > 0;

            heroHtml = '<div class="ut-card">'
                + '<div class="ut-card-header">'
                + '<h3 class="ut-card-title">开始新计时</h3>'
                + '<div class="ut-mode-toggle">'
                + '<button type="button" class="ut-mode-btn' + (state.clockMode === 'free' ? ' active' : '') + '" data-action="set-mode" data-mode="free">自由计时</button>'
                + '<button type="button" class="ut-mode-btn' + (state.clockMode === 'plan' ? ' active' : '') + '" data-action="set-mode" data-mode="plan">计划模式</button>'
                + '</div>'
                + '</div>'
                + '<div class="ut-clock-hero" style="padding-top:6px;">'
                + '<div class="ut-clock-status">空闲</div>'
                + '<div class="ut-clock-readout">00:00</div>'
                + '</div>'
                + '<div class="ut-grid-2">'
                + '<div>'
                + '<label class="ut-label" for="ut-clock-activity">选择事项</label>'
                + '<select id="ut-clock-activity" class="ut-select" data-field="clock-activity">'
                + (hasActivities ? renderActivityOptions(state.selectedActivityId, false) : '<option value="">暂无事项（请先在事项树新建）</option>')
                + '</select>'
                + '</div>'
                + (state.clockMode === 'plan'
                    ? '<div>'
                        + '<label class="ut-label" for="ut-clock-timetable">选择时间表</label>'
                        + '<select id="ut-clock-timetable" class="ut-select" data-field="clock-timetable">'
                        + timetables.map(function (tt) {
                            const sel = tt.id === state.selectedTimetableId ? ' selected' : '';
                            return '<option value="' + esc(tt.id) + '"' + sel + '>' + esc(tt.name) + '</option>';
                        }).join('')
                        + '</select>'
                        + '</div>'
                    : '<div>'
                        + '<label class="ut-label" for="ut-clock-note">备注（可选）</label>'
                        + '<input id="ut-clock-note" class="ut-input" data-field="clock-note" placeholder="本次专注目标..." value="' + esc(state.noteDraft) + '">'
                        + '</div>')
                + '</div>'
                + (state.clockMode === 'plan'
                    ? '<div style="margin-top:10px;">'
                        + '<label class="ut-label" for="ut-clock-note">备注（可选）</label>'
                        + '<input id="ut-clock-note" class="ut-input" data-field="clock-note" placeholder="本次计划目标..." value="' + esc(state.noteDraft) + '">'
                        + '</div>'
                    : '')
                + (leafHint && leafHint.isRedirected
                    ? '<div class="ut-banner hint" style="margin-top:12px;margin-bottom:0;">直接计时将自动归入默认子事项：<strong>' + esc(leafHint.targetName) + '</strong></div>'
                    : '')
                + (state.clockMode === 'plan' && selectedTt ? renderTimeline(selectedTt, -1) : '')
                + '<div class="ut-clock-controls" style="margin-top:14px;">'
                + '<button type="button" class="ut-btn primary" data-action="clock-start"' + (!hasActivities ? ' disabled' : '') + '>' + ICONS.play + '<span>开始计时</span></button>'
                + '</div>'
                + '</div>';
        }

        const statsHtml = '<div class="ut-stats-row">'
            + '<div class="ut-stat-box"><div class="ut-stat-label">今日累计</div><div class="ut-stat-val">' + esc(formatDuration(stats.todayTotalSec)) + '</div></div>'
            + '<div class="ut-stat-box"><div class="ut-stat-label">今日记录数</div><div class="ut-stat-val">' + esc(String(stats.todaySessionCount || 0)) + '</div></div>'
            + '<div class="ut-stat-box"><div class="ut-stat-label">历史总计</div><div class="ut-stat-val">' + esc(formatDuration(stats.allTimeTotalSec)) + '</div></div>'
            + '</div>';

        const entries = snap.entries || [];
        let entriesHtml = '<div class="ut-card">'
            + '<div class="ut-card-header"><h3 class="ut-card-title">今日计时记录</h3><span class="ut-badge">' + entries.length + ' 条</span></div>';
        if (entries.length === 0) {
            entriesHtml += '<div class="ut-empty">今日暂无计时记录</div>';
        } else {
            entriesHtml += '<div class="ut-entry-list">';
            for (let i = 0; i < entries.length; i++) {
                const e = entries[i];
                const isConfirming = state.confirmDeleteEntryId === e.id;
                entriesHtml += '<div class="ut-entry-row">'
                    + '<div class="ut-entry-main">'
                    + '<div class="ut-entry-title">'
                    + '<span>' + esc(e.activityName || e.activityId) + '</span>'
                    + '<span class="ut-badge">' + (e.mode === 'plan' ? '计划' : '自由') + '</span>'
                    + (e.slotTitle ? ('<span class="ut-badge">' + esc(e.slotTitle) + '</span>') : '')
                    + '</div>'
                    + '<div class="ut-entry-sub">' + formatTimeOfDay(e.startedAt) + ' - ' + formatTimeOfDay(e.endedAt)
                    + ' · ' + esc(formatDuration(e.durationSec))
                    + (e.note ? (' · ' + esc(e.note)) : '') + '</div>'
                    + '</div>'
                    + (isConfirming
                        ? '<div class="ut-tree-actions">'
                            + '<button type="button" class="ut-btn danger" data-action="entry-delete-confirm" data-id="' + esc(e.id) + '">确认删除</button>'
                            + '<button type="button" class="ut-btn ghost" data-action="entry-delete-cancel">取消</button>'
                            + '</div>'
                        : '<button type="button" class="ut-btn ghost" data-action="entry-delete-ask" data-id="' + esc(e.id) + '" title="删除记录">' + ICONS.trash + '</button>')
                    + '</div>';
            }
            entriesHtml += '</div>';
        }
        entriesHtml += '</div>';

        el.innerHTML = renderWorldClockBar() + heroHtml + statsHtml + entriesHtml;
    }

    function renderActivitiesTab() {
        const el = document.getElementById('ut-panel-activities');
        if (!el) return;
        const flatTree = flattenTree(state.snapshot.tree || [], 0, []);
        const flat = state.snapshot.flat || [];
        const defaultByParent = {};
        for (let i = 0; i < flat.length; i++) {
            if (flat[i] && flat[i].id) defaultByParent[flat[i].id] = flat[i].defaultChildId || null;
        }
        let maxTotal = 1;
        for (let i = 0; i < flatTree.length; i++) {
            if (flatTree[i].node.totalSec > maxTotal) maxTotal = flatTree[i].node.totalSec;
        }

        let dialogHtml = '';
        if (state.activityDialog) {
            const d = state.activityDialog;
            if (d.kind === 'create-root' || d.kind === 'create-child' || d.kind === 'rename') {
                const title = d.kind === 'create-root'
                    ? '新建顶层事项'
                    : (d.kind === 'create-child' ? ('新建子事项（父事项：' + esc(d.parentName || '') + '）') : ('重命名事项：' + esc(d.originalName || '')));
                dialogHtml = '<div class="ut-inline-dialog">'
                    + '<div class="ut-inline-dialog-title">' + title + '</div>'
                    + '<div class="ut-inline-dialog-row">'
                    + '<input id="ut-act-dialog-input" class="ut-input" style="flex:1;min-width:180px;" placeholder="输入事项名称..." value="' + esc(d.value || '') + '">'
                    + '<button type="button" class="ut-btn primary" data-action="act-dialog-submit">确定</button>'
                    + '<button type="button" class="ut-btn ghost" data-action="act-dialog-cancel">取消</button>'
                    + '</div>'
                    + '</div>';
            } else if (d.kind === 'delete') {
                dialogHtml = '<div class="ut-inline-dialog">'
                    + '<div class="ut-inline-dialog-title">确认删除事项「' + esc(d.name || '') + '」及其所有子事项？</div>'
                    + '<div class="ut-inline-dialog-row">'
                    + '<button type="button" class="ut-btn danger" data-action="act-dialog-submit">确认删除</button>'
                    + '<button type="button" class="ut-btn ghost" data-action="act-dialog-cancel">取消</button>'
                    + '</div>'
                    + '</div>';
            }
        }

        let rowsHtml = '';
        if (flatTree.length === 0) {
            rowsHtml = '<div class="ut-empty">暂无事项，点击右上角「+ 顶层事项」开始创建。</div>';
        } else {
            rowsHtml = '<div class="ut-tree-list">';
            for (let i = 0; i < flatTree.length; i++) {
                const item = flatTree[i];
                const n = item.node;
                const isDef = Boolean(n.parentId && (n.isDefaultBucket || defaultByParent[n.parentId] === n.id));
                const pct = Math.min(100, Math.round((Math.max(0, n.totalSec) / maxTotal) * 100));
                const padLeft = 10 + item.depth * 20;

                rowsHtml += '<div class="ut-tree-row" style="padding-left:' + padLeft + 'px;">'
                    + '<div class="ut-tree-left">'
                    + '<span class="ut-tree-name" title="' + esc(item.pathNames.join(' / ')) + '">' + esc(n.name) + '</span>'
                    + (isDef ? '<span class="ut-badge accent">默认落点</span>' : '')
                    + '</div>'
                    + '<div class="ut-tree-metrics">'
                    + '<div class="ut-prop-bar-wrap" title="历史占比 ' + pct + '%"><div class="ut-prop-bar" style="width:' + pct + '%"></div></div>'
                    + '<div class="ut-tree-durations">今日 ' + esc(formatDuration(n.todaySec)) + ' / 总 ' + esc(formatDuration(n.totalSec)) + '</div>'
                    + '</div>'
                    + '<div class="ut-tree-actions">'
                    + (!n.parentId
                        ? '<button type="button" class="ut-btn ghost" data-action="act-open-uti" data-id="' + esc(n.id) + '" title="打开 .uti 源文件">' + ICONS.file + '<span>打开 .uti</span></button>'
                        : '')
                    + '<button type="button" class="ut-btn ghost" data-action="act-start" data-id="' + esc(n.id) + '" title="立即开始自由计时">' + ICONS.play + '</button>'
                    + '<button type="button" class="ut-btn ghost" data-action="act-create-child" data-id="' + esc(n.id) + '" data-name="' + esc(n.name) + '" title="新建子事项">' + ICONS.plus + '</button>'
                    + '<button type="button" class="ut-btn ghost" data-action="act-rename" data-id="' + esc(n.id) + '" data-name="' + esc(n.name) + '" title="重命名">' + ICONS.edit + '</button>'
                    + (n.parentId && !isDef
                        ? '<button type="button" class="ut-btn ghost" data-action="act-set-default" data-id="' + esc(n.id) + '" data-parent="' + esc(n.parentId) + '" title="设为默认落点">' + ICONS.pin + '</button>'
                        : '')
                    + '<button type="button" class="ut-btn ghost" data-action="act-delete" data-id="' + esc(n.id) + '" data-name="' + esc(n.name) + '" title="删除事项">' + ICONS.trash + '</button>'
                    + '</div>'
                    + '</div>';
            }
            rowsHtml += '</div>';
        }

        el.innerHTML = '<div class="ut-card">'
            + '<div class="ut-card-header">'
            + '<h3 class="ut-card-title">事项树（汇总时长与默认落点）</h3>'
            + '<button type="button" class="ut-btn primary" data-action="act-create-root">' + ICONS.plus + '<span>顶层事项</span></button>'
            + '</div>'
            + dialogHtml
            + rowsHtml
            + '</div>';
    }

    function renderTimetablesTab() {
        const el = document.getElementById('ut-panel-timetables');
        if (!el) return;
        const timetables = state.snapshot.timetables || [];

        let listHtml = '<div class="ut-card" style="padding:12px;">'
            + '<div class="ut-card-header" style="margin-bottom:10px;">'
            + '<h3 class="ut-card-title">预设列表</h3>'
            + '<button type="button" class="ut-btn primary" data-action="tt-new">' + ICONS.plus + '<span>新建</span></button>'
            + '</div>'
            + '<div class="ut-tt-list">';
        for (let i = 0; i < timetables.length; i++) {
            const tt = timetables[i];
            const segs = tt.segments || [];
            const rep = Math.max(1, Number(tt.repeatCount) || 1);
            const totalMin = Math.round((segs.reduce(function (s, x) { return s + (Number(x.durationSec) || 0); }, 0) * rep) / 60);
            const selected = state.ttEditorId === tt.id;
            listHtml += '<button type="button" class="ut-tt-item' + (selected ? ' selected' : '') + '" data-action="tt-select" data-id="' + esc(tt.id) + '">'
                + '<div class="ut-tt-item-name">' + esc(tt.name) + (tt.builtin ? ' <span class="ut-badge">内置</span>' : '') + '</div>'
                + '<div class="ut-tt-item-sub">' + segs.length + ' 段' + (rep > 1 ? (' ×' + rep) : '') + ' · ' + totalMin + 'm</div>'
                + '</button>';
        }
        if (timetables.length === 0) {
            listHtml += '<div class="ut-empty">暂无时间表</div>';
        }
        listHtml += '</div></div>';

        let editorHtml = '';
        const draft = state.ttDraft;
        if (!draft) {
            editorHtml = '<div class="ut-card"><div class="ut-empty">选择左侧时间表或点击「新建」开始编辑</div></div>';
        } else {
            const segsHtml = draft.segments.map(function (seg, idx) {
                return '<div class="ut-seg-row" data-seg-idx="' + idx + '">'
                    + '<input class="ut-input" data-seg-field="title" data-seg-idx="' + idx + '" placeholder="分段名称" value="' + esc(seg.title) + '">'
                    + '<select class="ut-select" data-seg-field="kind" data-seg-idx="' + idx + '">'
                    + '<option value="focus"' + (seg.kind === 'focus' ? ' selected' : '') + '>专注</option>'
                    + '<option value="break"' + (seg.kind === 'break' ? ' selected' : '') + '>休息</option>'
                    + '</select>'
                    + '<input type="number" min="1" max="600" class="ut-input" data-seg-field="durationMin" data-seg-idx="' + idx + '" value="' + esc(String(seg.durationMin)) + '" title="时长（分钟）">'
                    + '<select class="ut-select" data-seg-field="activityId" data-seg-idx="' + idx + '">'
                    + renderActivityOptions(seg.activityId || '', true)
                    + '</select>'
                    + '<label class="ut-checkbox-label"><input type="checkbox" data-seg-field="autoAdvance" data-seg-idx="' + idx + '"' + (seg.autoAdvance ? ' checked' : '') + '>自动切段</label>'
                    + '<div class="ut-tree-actions">'
                    + '<button type="button" class="ut-btn ghost" data-action="tt-seg-up" data-seg-idx="' + idx + '"' + (idx === 0 ? ' disabled' : '') + ' title="上移">' + ICONS.up + '</button>'
                    + '<button type="button" class="ut-btn ghost" data-action="tt-seg-down" data-seg-idx="' + idx + '"' + (idx === draft.segments.length - 1 ? ' disabled' : '') + ' title="下移">' + ICONS.down + '</button>'
                    + '<button type="button" class="ut-btn ghost" data-action="tt-seg-del" data-seg-idx="' + idx + '"' + (draft.segments.length <= 1 ? ' disabled' : '') + ' title="删除分段">' + ICONS.trash + '</button>'
                    + '</div>'
                    + '</div>';
            }).join('');

            const isConfirmDel = Boolean(draft.id && state.ttConfirmDeleteId === draft.id);
            editorHtml = '<div class="ut-card">'
                + '<div class="ut-card-header">'
                + '<h3 class="ut-card-title">' + (draft.id ? '编辑时间表' : '新建时间表') + '</h3>'
                + (draft.id
                    ? '<div class="ut-tree-actions" style="gap:6px;">'
                        + '<button type="button" class="ut-btn" data-action="tt-open-utp" data-id="' + esc(draft.id) + '" title="打开 .utp 源文件">' + ICONS.file + '<span>打开 .utp</span></button>'
                        + '<button type="button" class="ut-btn primary" data-action="tt-start-plan" data-id="' + esc(draft.id) + '">' + ICONS.play + '<span>以此时间表开始计时</span></button>'
                        + '</div>'
                    : '')
                + '</div>'
                + '<div class="ut-grid-2">'
                + '<div><label class="ut-label">名称</label><input class="ut-input" data-tt-field="name" value="' + esc(draft.name) + '"></div>'
                + '<div><label class="ut-label">循环次数</label><input type="number" min="1" max="99" class="ut-input" data-tt-field="repeatCount" value="' + esc(String(draft.repeatCount)) + '"></div>'
                + '</div>'
                + '<div style="margin-top:10px;"><label class="ut-label">说明（可选）</label><input class="ut-input" data-tt-field="description" value="' + esc(draft.description) + '"></div>'
                + '<div style="margin-top:14px;display:flex;align-items:center;justify-content:space-between;">'
                + '<span class="ut-label" style="margin:0;">分段列表（标题 / 类型 / 分钟 / 绑定事项 / 自动切段）</span>'
                + '<button type="button" class="ut-btn" data-action="tt-seg-add">' + ICONS.plus + '<span>添加分段</span></button>'
                + '</div>'
                + '<div class="ut-seg-list">' + segsHtml + '</div>'
                + '<div class="ut-inline-dialog-row" style="justify-content:space-between;margin-top:14px;">'
                + '<button type="button" class="ut-btn primary" data-action="tt-save">保存时间表</button>'
                + (draft.id
                    ? (isConfirmDel
                        ? '<div class="ut-tree-actions">'
                            + '<button type="button" class="ut-btn danger" data-action="tt-delete-confirm" data-id="' + esc(draft.id) + '">确认删除</button>'
                            + '<button type="button" class="ut-btn ghost" data-action="tt-delete-cancel">取消</button>'
                            + '</div>'
                        : '<button type="button" class="ut-btn danger" data-action="tt-delete-ask" data-id="' + esc(draft.id) + '">' + ICONS.trash + '<span>删除时间表</span></button>')
                    : '')
                + '</div>'
                + '</div>';
        }

        el.innerHTML = '<div class="ut-tt-layout">' + listHtml + editorHtml + '</div>';
    }

    function syncTicker() {
        const active = state.snapshot && state.snapshot.active;
        if (active && active.status === 'running') {
            if (!state.tickerId) {
                state.tickerId = setInterval(function () {
                    const cur = state.snapshot && state.snapshot.active;
                    if (!cur || cur.status !== 'running') {
                        clearInterval(state.tickerId);
                        state.tickerId = null;
                        return;
                    }
                    const readout = document.getElementById('ut-live-readout');
                    const statusEl = document.getElementById('ut-live-status');
                    if (readout) {
                        const live = computeLiveDisplay(cur);
                        readout.textContent = live.displayText;
                        readout.classList.toggle('overtime', live.isSegmentComplete);
                        if (statusEl && live.isSegmentComplete) {
                            statusEl.textContent = '当前分段已到期';
                        }
                    }
                }, 1000);
            }
        } else if (state.tickerId) {
            clearInterval(state.tickerId);
            state.tickerId = null;
        }
    }

    function renderAll() {
        ensureSelections();
        renderHeaderStatus();
        renderClockTab();
        renderActivitiesTab();
        renderTimetablesTab();
        syncTicker();
    }

    function handleClick(ev) {
        const target = ev.target && ev.target.closest ? ev.target.closest('[data-tab], [data-action]') : null;
        if (!target) return;

        const tab = target.getAttribute('data-tab');
        if (tab) {
            state.activeTab = tab;
            renderHeaderStatus();
            vscode.postMessage({ type: 'tabChanged', tab: tab });
            return;
        }

        const action = target.getAttribute('data-action');
        if (!action) return;

        if (action === 'refresh') {
            vscode.postMessage({ type: 'refresh' });
            return;
        }
        if (action === 'set-mode') {
            state.clockMode = target.getAttribute('data-mode') === 'plan' ? 'plan' : 'free';
            renderClockTab();
            return;
        }
        if (action === 'clock-start') {
            if (!state.selectedActivityId) return;
            vscode.postMessage({
                type: 'clock.start',
                mode: state.clockMode,
                activityId: state.selectedActivityId,
                timetableId: state.clockMode === 'plan' ? state.selectedTimetableId : undefined,
                note: state.noteDraft || undefined,
            });
            return;
        }
        if (action === 'clock-pause') { vscode.postMessage({ type: 'clock.pause' }); return; }
        if (action === 'clock-resume') { vscode.postMessage({ type: 'clock.resume' }); return; }
        if (action === 'clock-next') { vscode.postMessage({ type: 'clock.nextSegment' }); return; }
        if (action === 'clock-stop-save') { vscode.postMessage({ type: 'clock.stop', discard: false }); return; }
        if (action === 'clock-stop-discard') { vscode.postMessage({ type: 'clock.stop', discard: true }); return; }

        if (action === 'entry-delete-ask') {
            state.confirmDeleteEntryId = target.getAttribute('data-id');
            renderClockTab();
            return;
        }
        if (action === 'entry-delete-cancel') {
            state.confirmDeleteEntryId = null;
            renderClockTab();
            return;
        }
        if (action === 'entry-delete-confirm') {
            const id = target.getAttribute('data-id');
            state.confirmDeleteEntryId = null;
            if (id) vscode.postMessage({ type: 'entries.delete', id: id });
            return;
        }

        // Activities actions
        if (action === 'act-create-root') {
            state.activityDialog = { kind: 'create-root', value: '' };
            renderActivitiesTab();
            const inp = document.getElementById('ut-act-dialog-input');
            if (inp) inp.focus();
            return;
        }
        if (action === 'act-create-child') {
            state.activityDialog = {
                kind: 'create-child',
                parentId: target.getAttribute('data-id'),
                parentName: target.getAttribute('data-name') || '',
                value: '',
            };
            renderActivitiesTab();
            const inp = document.getElementById('ut-act-dialog-input');
            if (inp) inp.focus();
            return;
        }
        if (action === 'act-rename') {
            state.activityDialog = {
                kind: 'rename',
                id: target.getAttribute('data-id'),
                originalName: target.getAttribute('data-name') || '',
                value: target.getAttribute('data-name') || '',
            };
            renderActivitiesTab();
            const inp = document.getElementById('ut-act-dialog-input');
            if (inp) inp.focus();
            return;
        }
        if (action === 'act-delete') {
            state.activityDialog = {
                kind: 'delete',
                id: target.getAttribute('data-id'),
                name: target.getAttribute('data-name') || '',
            };
            renderActivitiesTab();
            return;
        }
        if (action === 'act-dialog-cancel') {
            state.activityDialog = null;
            renderActivitiesTab();
            return;
        }
        if (action === 'act-dialog-submit') {
            const d = state.activityDialog;
            if (!d) return;
            const inp = document.getElementById('ut-act-dialog-input');
            const val = inp ? inp.value.trim() : '';
            if (d.kind === 'create-root') {
                if (!val) return;
                vscode.postMessage({ type: 'activities.create', name: val });
            } else if (d.kind === 'create-child') {
                if (!val || !d.parentId) return;
                vscode.postMessage({ type: 'activities.create', name: val, parentId: d.parentId });
            } else if (d.kind === 'rename') {
                if (!val || !d.id) return;
                vscode.postMessage({ type: 'activities.update', id: d.id, name: val });
            } else if (d.kind === 'delete' && d.id) {
                vscode.postMessage({ type: 'activities.delete', id: d.id });
            }
            state.activityDialog = null;
            renderActivitiesTab();
            return;
        }
        if (action === 'act-set-default') {
            const childId = target.getAttribute('data-id');
            const parentId = target.getAttribute('data-parent');
            if (childId && parentId) {
                vscode.postMessage({ type: 'activities.setDefaultChild', parentId: parentId, childId: childId });
            }
            return;
        }
        if (action === 'act-start') {
            const id = target.getAttribute('data-id');
            if (id) {
                state.selectedActivityId = id;
                state.activeTab = 'clock';
                vscode.postMessage({ type: 'clock.start', mode: 'free', activityId: id });
            }
            return;
        }
        if (action === 'act-open-uti') {
            const id = target.getAttribute('data-id');
            if (id) vscode.postMessage({ type: 'file.openUti', activityId: id });
            return;
        }

        // TimeTables actions
        if (action === 'tt-select') {
            const id = target.getAttribute('data-id');
            state.ttConfirmDeleteId = null;
            if (id) loadTimetableDraft(id);
            renderTimetablesTab();
            return;
        }
        if (action === 'tt-new') {
            createNewTimetableDraft();
            renderTimetablesTab();
            return;
        }
        if (action === 'tt-seg-add' && state.ttDraft) {
            state.ttDraft.segments.push({
                id: 'seg-' + Date.now(),
                title: '专注',
                kind: 'focus',
                durationMin: 25,
                activityId: '',
                autoAdvance: false,
            });
            renderTimetablesTab();
            return;
        }
        if (action === 'tt-seg-up' && state.ttDraft) {
            const idx = Number(target.getAttribute('data-seg-idx'));
            if (idx > 0 && idx < state.ttDraft.segments.length) {
                const tmp = state.ttDraft.segments[idx - 1];
                state.ttDraft.segments[idx - 1] = state.ttDraft.segments[idx];
                state.ttDraft.segments[idx] = tmp;
                renderTimetablesTab();
            }
            return;
        }
        if (action === 'tt-seg-down' && state.ttDraft) {
            const idx = Number(target.getAttribute('data-seg-idx'));
            if (idx >= 0 && idx < state.ttDraft.segments.length - 1) {
                const tmp = state.ttDraft.segments[idx + 1];
                state.ttDraft.segments[idx + 1] = state.ttDraft.segments[idx];
                state.ttDraft.segments[idx] = tmp;
                renderTimetablesTab();
            }
            return;
        }
        if (action === 'tt-seg-del' && state.ttDraft) {
            const idx = Number(target.getAttribute('data-seg-idx'));
            if (state.ttDraft.segments.length > 1 && idx >= 0 && idx < state.ttDraft.segments.length) {
                state.ttDraft.segments.splice(idx, 1);
                renderTimetablesTab();
            }
            return;
        }
        if (action === 'tt-save' && state.ttDraft) {
            const d = state.ttDraft;
            const name = (d.name || '').trim();
            if (!name) return;
            const segments = d.segments.map(function (s, idx) {
                return {
                    id: s.id || ('seg-' + (idx + 1)),
                    title: (s.title || '').trim() || (s.kind === 'break' ? '休息' : '专注'),
                    kind: s.kind === 'break' ? 'break' : 'focus',
                    durationSec: Math.max(60, Math.round((Number(s.durationMin) || 1) * 60)),
                    activityId: s.activityId || null,
                    autoAdvance: Boolean(s.autoAdvance),
                };
            });
            vscode.postMessage({
                type: 'timetables.upsert',
                id: d.id || undefined,
                name: name,
                description: (d.description || '').trim() || undefined,
                repeatCount: Math.max(1, Number(d.repeatCount) || 1),
                segments: segments,
            });
            return;
        }
        if (action === 'tt-delete-ask') {
            state.ttConfirmDeleteId = target.getAttribute('data-id');
            renderTimetablesTab();
            return;
        }
        if (action === 'tt-delete-cancel') {
            state.ttConfirmDeleteId = null;
            renderTimetablesTab();
            return;
        }
        if (action === 'tt-delete-confirm') {
            const id = target.getAttribute('data-id');
            state.ttConfirmDeleteId = null;
            state.ttDraft = null;
            state.ttEditorId = null;
            if (id) vscode.postMessage({ type: 'timetables.delete', id: id });
            return;
        }
        if (action === 'tt-open-utp') {
            const ttId = target.getAttribute('data-id');
            if (ttId) vscode.postMessage({ type: 'file.openUtp', timetableId: ttId });
            return;
        }
        if (action === 'tt-start-plan') {
            const ttId = target.getAttribute('data-id');
            if (!ttId) return;
            state.selectedTimetableId = ttId;
            state.clockMode = 'plan';
            state.activeTab = 'clock';
            if (state.selectedActivityId) {
                vscode.postMessage({
                    type: 'clock.start',
                    mode: 'plan',
                    activityId: state.selectedActivityId,
                    timetableId: ttId,
                });
            } else {
                renderAll();
            }
            return;
        }
    }

    function handleInputOrChange(ev) {
        const target = ev.target;
        if (!target || !target.getAttribute) return;

        const field = target.getAttribute('data-field');
        if (field === 'worldclock-tz') {
            if (ev.type !== 'change') return;
            const val = target.value;
            if (val === '__custom__') {
                renderClockTab();
                vscode.postMessage({ type: 'timezone.promptCustom' });
                return;
            }
            if (state.snapshot) {
                state.snapshot.timeZone = val;
            }
            renderClockTab();
            vscode.postMessage({ type: 'timezone.set', timeZone: val });
            return;
        }
        if (field === 'clock-activity') {
            state.selectedActivityId = target.value;
            renderClockTab();
            return;
        }
        if (field === 'clock-timetable') {
            state.selectedTimetableId = target.value;
            renderClockTab();
            return;
        }
        if (field === 'clock-note') {
            state.noteDraft = target.value;
            return;
        }

        const ttField = target.getAttribute('data-tt-field');
        if (ttField && state.ttDraft) {
            if (ttField === 'repeatCount') {
                state.ttDraft.repeatCount = Math.max(1, Number(target.value) || 1);
            } else {
                state.ttDraft[ttField] = target.value;
            }
            return;
        }

        const segField = target.getAttribute('data-seg-field');
        if (segField && state.ttDraft) {
            const idx = Number(target.getAttribute('data-seg-idx'));
            const seg = state.ttDraft.segments[idx];
            if (!seg) return;
            if (segField === 'autoAdvance') {
                seg.autoAdvance = Boolean(target.checked);
            } else if (segField === 'durationMin') {
                seg.durationMin = Math.max(1, Number(target.value) || 1);
            } else {
                seg[segField] = target.value;
            }
        }
    }

    function handleKeydown(ev) {
        if (ev.key === 'Enter' && ev.target && ev.target.id === 'ut-act-dialog-input') {
            const submitBtn = document.querySelector('[data-action="act-dialog-submit"]');
            if (submitBtn) submitBtn.click();
        } else if (ev.key === 'Escape' && state.activityDialog) {
            state.activityDialog = null;
            renderActivitiesTab();
        }
    }

    function boot() {
        document.addEventListener('click', handleClick);
        document.addEventListener('change', handleInputOrChange);
        document.addEventListener('input', handleInputOrChange);
        document.addEventListener('keydown', handleKeydown);

        window.addEventListener('message', function (event) {
            const msg = event.data;
            if (!msg || typeof msg !== 'object') return;
            if (msg.type === 'snapshot' && msg.snapshot) {
                state.snapshot = msg.snapshot;
                if (msg.snapshot.serverNow) {
                    state.serverOffsetMs = msg.snapshot.serverNow - Date.now();
                }
                if (msg.selectTab) {
                    state.activeTab = msg.selectTab;
                }
                if (msg.selectTimetableId) {
                    state.ttEditorId = msg.selectTimetableId;
                    loadTimetableDraft(msg.selectTimetableId);
                } else if (state.ttEditorId && state.ttEditorId !== '__new__' && msg.reloadDraft) {
                    loadTimetableDraft(state.ttEditorId);
                }
                renderAll();
            }
        });

        renderAll();

        // Local 1s wall-clock ticker purely in browser JS (zero RPC polling)
        if (!state.wcTickerId) {
            state.wcTickerId = setInterval(updateWorldClockDom, 1000);
        }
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
