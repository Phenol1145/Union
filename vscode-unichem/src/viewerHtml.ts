import * as crypto from 'crypto'
import type { ViewerStatePayload } from './types'

export function escapeHtml(raw: string): string {
    return raw
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

export function safeJsonForScript(value: unknown): string {
    return JSON.stringify(value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029')
}

const ICONS = {
    cube: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2"/><polyline points="3 7 12 12 21 7"/><line x1="12" y1="12" x2="12" y2="22"/></svg>',
    reset: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>',
    save: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>',
    exportIcon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
    ruler: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21.3 8.7 8.7 21.3c-1 1-2.5 1-3.4 0l-2.6-2.6c-1-1-1-2.5 0-3.4L15.3 2.7c1-1 2.5-1 3.4 0l2.6 2.6c1 1 1 2.5 0 3.4Z"/><line x1="7.5" y1="10.5" x2="9.5" y2="12.5"/><line x1="10.5" y1="7.5" x2="12.5" y2="9.5"/><line x1="13.5" y1="4.5" x2="15.5" y2="6.5"/></svg>',
    chart: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/><line x1="2" y1="20" x2="22" y2="20"/></svg>',
    edit: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
    sliders: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>',
    plus: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    trash: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>',
}

export function renderViewerHtml(initialState: ViewerStatePayload): string {
    const nonce = crypto.randomBytes(16).toString('hex')
    const safeTitle = escapeHtml(initialState.title || 'UniChem 3D 晶体工作台')
    const safeViewType = escapeHtml(initialState.viewType || 'unichem.structureEditor')
    const initialJson = safeJsonForScript(initialState)

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="unichem-view-type" content="${safeViewType}" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}' 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<title>${safeTitle}</title>
<style nonce="${nonce}">
:root {
    --bg: var(--vscode-editor-background, #1e1e1e);
    --fg: var(--vscode-editor-foreground, #d4d4d4);
    --muted: var(--vscode-descriptionForeground, #999999);
    --panel: var(--vscode-sideBar-background, #252526);
    --card: var(--vscode-editorWidget-background, #2b2b2c);
    --border: var(--vscode-panel-border, #3c3c3c);
    --accent: var(--vscode-button-background, #0e639c);
    --accent-hover: var(--vscode-button-hoverBackground, #1177bb);
    --accent-fg: var(--vscode-button-foreground, #ffffff);
    --secondary: var(--vscode-button-secondaryBackground, #3a3d41);
    --secondary-hover: var(--vscode-button-secondaryHoverBackground, #45494e);
    --secondary-fg: var(--vscode-button-secondaryForeground, #ffffff);
    --input-bg: var(--vscode-input-background, #3c3c3c);
    --input-fg: var(--vscode-input-foreground, #cccccc);
    --input-border: var(--vscode-input-border, #555555);
    --danger: var(--vscode-errorForeground, #f48771);
    --badge-bg: var(--vscode-badge-background, #4d4d4d);
    --badge-fg: var(--vscode-badge-foreground, #ffffff);
}
* { box-sizing: border-box; }
html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    font-size: 12px;
}
.app {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
}
.topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 10px;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
    flex-wrap: wrap;
}
.topbar-group {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
}
.brand {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-weight: 600;
    font-size: 13px;
    margin-right: 4px;
}
.divider {
    width: 1px;
    height: 18px;
    background: var(--border);
    margin: 0 2px;
}
.btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    padding: 4px 8px;
    border-radius: 3px;
    border: 1px solid var(--border);
    background: var(--secondary);
    color: var(--secondary-fg);
    cursor: pointer;
    font-size: 11px;
    line-height: 1.2;
    white-space: nowrap;
}
.btn:hover:not(:disabled) { background: var(--secondary-hover); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.btn-primary {
    background: var(--accent);
    color: var(--accent-fg);
    border-color: var(--accent);
}
.btn-primary:hover:not(:disabled) { background: var(--accent-hover); }
.btn-axis {
    min-width: 28px;
    padding: 4px 6px;
    font-family: var(--vscode-editor-font-family, monospace);
    font-weight: 600;
}
.btn-active {
    background: var(--accent);
    color: var(--accent-fg);
    border-color: var(--accent);
}
.btn-icon {
    padding: 3px 5px;
}
.main {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
}
.viewport-wrap {
    position: relative;
    flex: 1;
    min-width: 280px;
    background: var(--bg);
    overflow: hidden;
}
#crystal-canvas {
    display: block;
    width: 100%;
    height: 100%;
    cursor: grab;
}
#crystal-canvas.dragging { cursor: grabbing; }
.viewport-hud-top {
    position: absolute;
    top: 10px;
    left: 10px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    pointer-events: none;
}
.hud-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 8px;
    border-radius: 3px;
    background: color-mix(in srgb, var(--card) 88%, transparent);
    border: 1px solid var(--border);
    font-size: 11px;
    color: var(--fg);
}
.hud-hint {
    position: absolute;
    bottom: 10px;
    right: 10px;
    padding: 3px 8px;
    border-radius: 3px;
    background: color-mix(in srgb, var(--card) 85%, transparent);
    border: 1px solid var(--border);
    color: var(--muted);
    font-size: 11px;
    pointer-events: none;
}
.error-banner {
    position: absolute;
    top: 10px;
    right: 10px;
    max-width: 380px;
    padding: 6px 10px;
    border-radius: 3px;
    background: var(--card);
    border: 1px solid var(--danger);
    color: var(--danger);
    font-size: 11px;
    display: none;
}
.error-banner.visible { display: block; }
.sidepanel {
    width: 360px;
    min-width: 320px;
    max-width: 440px;
    background: var(--panel);
    border-left: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    min-height: 0;
}
.tabs {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    border-bottom: 1px solid var(--border);
    background: var(--panel);
    flex-shrink: 0;
}
.tab-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    padding: 8px 4px;
    background: transparent;
    color: var(--muted);
    border: none;
    border-bottom: 2px solid transparent;
    cursor: pointer;
    font-size: 11px;
    font-weight: 500;
}
.tab-btn:hover { color: var(--fg); }
.tab-btn.active {
    color: var(--fg);
    border-bottom-color: var(--accent);
    background: color-mix(in srgb, var(--card) 55%, transparent);
}
.tab-body {
    flex: 1;
    overflow-y: auto;
    padding: 10px;
    display: none;
}
.tab-body.active { display: block; }
.section {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 8px 10px;
    margin-bottom: 10px;
}
.section-title {
    font-size: 11px;
    font-weight: 600;
    color: var(--fg);
    margin: 0 0 8px 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
}
.kv-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 4px 10px;
    font-size: 11px;
}
.kv-item {
    display: flex;
    justify-content: space-between;
    gap: 6px;
    padding: 2px 0;
    border-bottom: 1px dashed color-mix(in srgb, var(--border) 60%, transparent);
}
.kv-label { color: var(--muted); }
.kv-val {
    font-family: var(--vscode-editor-font-family, monospace);
    font-weight: 500;
}
.seg-group {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 4px;
    margin-bottom: 8px;
}
.seg-group-2 {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 4px;
    margin-bottom: 8px;
}
.field-grid-3 {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    margin-bottom: 6px;
}
.field-grid-2 {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 6px;
    margin-bottom: 6px;
}
.field-grid-4 {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 5px;
    margin-bottom: 6px;
}
.field {
    display: flex;
    flex-direction: column;
    gap: 2px;
}
.field label {
    font-size: 10px;
    color: var(--muted);
}
input[type="number"], input[type="text"], select {
    width: 100%;
    padding: 3px 6px;
    border-radius: 3px;
    border: 1px solid var(--input-border);
    background: var(--input-bg);
    color: var(--input-fg);
    font-size: 11px;
    font-family: var(--vscode-editor-font-family, monospace);
}
input[type="range"] {
    width: 100%;
    accent-color: var(--accent);
}
.row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
}
.row-between {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
}
.check-row {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    margin-top: 6px;
}
.check-label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    cursor: pointer;
}
.table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
}
.table th, .table td {
    padding: 4px 5px;
    border-bottom: 1px solid var(--border);
    text-align: left;
    font-family: var(--vscode-editor-font-family, monospace);
}
.table th {
    color: var(--muted);
    font-weight: 600;
    font-family: var(--vscode-font-family, sans-serif);
}
.edit-table input {
    padding: 2px 4px;
    font-size: 11px;
}
.log-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 150px;
    overflow-y: auto;
}
.log-item {
    padding: 4px 6px;
    border-radius: 3px;
    background: var(--bg);
    border: 1px solid var(--border);
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11px;
}
.plane-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 4px 6px;
    border-radius: 3px;
    background: var(--bg);
    border: 1px solid var(--border);
    margin-bottom: 4px;
    font-size: 11px;
}
.swatch {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 2px;
    margin-right: 4px;
    vertical-align: middle;
}
.chart-box {
    width: 100%;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 3px;
    padding: 6px;
    position: relative;
}
.chart-tooltip {
    font-size: 10px;
    color: var(--muted);
    min-height: 15px;
    margin-bottom: 4px;
    font-family: var(--vscode-editor-font-family, monospace);
}
.empty-note {
    color: var(--muted);
    font-size: 11px;
    padding: 4px 0;
}
.export-select {
    width: auto;
    min-width: 82px;
    padding: 3px 6px;
}
.degenerate-banner {
    margin-top: 6px;
    padding: 6px 8px;
    border-radius: 3px;
    border: 1px solid var(--danger);
    background: color-mix(in srgb, var(--danger) 12%, var(--bg));
    color: var(--danger);
    font-size: 11px;
    line-height: 1.4;
}
.prompt-banner {
    margin-top: 6px;
    padding: 5px 8px;
    border-radius: 3px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--muted);
    font-size: 11px;
    line-height: 1.4;
}
.atom-pick-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 170px;
    overflow-y: auto;
}
.atom-pick-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 4px 6px;
    border-radius: 3px;
    border: 1px solid var(--border);
    background: var(--bg);
    font-size: 11px;
}
.atom-pick-row.selected {
    border-color: var(--accent);
}
.badge-pill {
    display: inline-block;
    padding: 1px 5px;
    border-radius: 3px;
    background: var(--badge-bg);
    color: var(--badge-fg);
    font-size: 10px;
}
</style>
</head>
<body>
<div class="app">
    <div class="topbar">
        <div class="topbar-group">
            <span class="brand">${ICONS.cube}<span id="hdr-title">${safeTitle}</span></span>
            <div class="divider"></div>
            <button class="btn btn-axis" data-axis="a" title="沿 a 轴观察">a</button>
            <button class="btn btn-axis" data-axis="b" title="沿 b 轴观察">b</button>
            <button class="btn btn-axis" data-axis="c" title="沿 c 轴观察">c</button>
            <button class="btn btn-axis" data-axis="a*" title="沿倒易轴 a* 观察">a*</button>
            <button class="btn btn-axis" data-axis="b*" title="沿倒易轴 b* 观察">b*</button>
            <button class="btn btn-axis" data-axis="c*" title="沿倒易轴 c* 观察">c*</button>
            <button class="btn" id="btn-reset-view" title="重置默认视角">${ICONS.reset}<span>重置视角</span></button>
        </div>
        <div class="topbar-group">
            <button class="btn" id="btn-save-file" title="写回当前打开的文件">${ICONS.save}<span>保存写回</span></button>
            <select id="sel-export-fmt" class="export-select" aria-label="导出格式">
                <option value="cif">CIF</option>
                <option value="poscar">POSCAR</option>
                <option value="xyz">XYZ</option>
            </select>
            <button class="btn btn-primary" id="btn-export" title="跨格式导出晶体结构">${ICONS.exportIcon}<span>跨格式导出</span></button>
        </div>
    </div>

    <div class="main">
        <div class="viewport-wrap">
            <canvas id="crystal-canvas"></canvas>
            <div class="viewport-hud-top">
                <div class="hud-pill" id="hud-formula">加载中...</div>
                <div class="hud-pill" id="hud-selection" style="display:none;"></div>
            </div>
            <div class="error-banner" id="error-banner"></div>
            <div class="hud-hint">左键拖拽旋转 · 滚轮缩放 · Shift+拖拽/右键平移 · 点击原子测量 (最多4个)</div>
        </div>

        <aside class="sidepanel">
            <div class="tabs">
                <button class="tab-btn active" data-tab="style">${ICONS.sliders}<span>样式边界</span></button>
                <button class="tab-btn" data-tab="geometry">${ICONS.ruler}<span>几何测量</span></button>
                <button class="tab-btn" data-tab="planes">${ICONS.chart}<span>晶面谱图</span></button>
                <button class="tab-btn" data-tab="edit">${ICONS.edit}<span>结构编辑</span></button>
            </div>

            <!-- TAB 1: Style & Boundary -->
            <div class="tab-body active" id="tab-style">
                <div class="section">
                    <div class="section-title">晶体概览</div>
                    <div class="kv-grid" id="info-grid"></div>
                </div>

                <div class="section">
                    <div class="section-title">显示样式与投影</div>
                    <div class="seg-group" id="style-buttons">
                        <button class="btn btn-active" data-style="ball-stick">球棍</button>
                        <button class="btn" data-style="polyhedral">多面体</button>
                        <button class="btn" data-style="space-filling">空间填充</button>
                        <button class="btn" data-style="wireframe">线框</button>
                    </div>
                    <div class="seg-group-2" id="proj-buttons">
                        <button class="btn btn-active" data-proj="ortho">正交投影</button>
                        <button class="btn" data-proj="persp">透视投影</button>
                    </div>
                    <div class="field" style="margin-top:6px;">
                        <div class="row-between">
                            <label for="inp-bond-factor">成键容差系数 (Bond Factor)</label>
                            <span id="lbl-bond-factor" class="kv-val">1.15</span>
                        </div>
                        <input id="inp-bond-factor" type="range" min="0.80" max="1.50" step="0.01" value="1.15" />
                    </div>
                    <div class="check-row">
                        <label class="check-label"><input type="checkbox" id="chk-unitcell" checked /> 晶胞框</label>
                        <label class="check-label"><input type="checkbox" id="chk-labels" /> 元素标签</label>
                        <label class="check-label"><input type="checkbox" id="chk-poly-edges" checked /> 多面体棱线</label>
                    </div>
                </div>

                <div class="section">
                    <div class="section-title">
                        <span>边界范围 (Boundary)</span>
                    </div>
                    <div class="field-grid-2">
                        <div class="field"><label>xMin</label><input type="number" step="0.05" id="bnd-xmin" value="-0.05" /></div>
                        <div class="field"><label>xMax</label><input type="number" step="0.05" id="bnd-xmax" value="1.05" /></div>
                        <div class="field"><label>yMin</label><input type="number" step="0.05" id="bnd-ymin" value="-0.05" /></div>
                        <div class="field"><label>yMax</label><input type="number" step="0.05" id="bnd-ymax" value="1.05" /></div>
                        <div class="field"><label>zMin</label><input type="number" step="0.05" id="bnd-zmin" value="-0.05" /></div>
                        <div class="field"><label>zMax</label><input type="number" step="0.05" id="bnd-zmax" value="1.05" /></div>
                    </div>
                    <div class="row">
                        <button class="btn btn-primary" id="btn-apply-boundary">应用边界</button>
                        <button class="btn" id="btn-preset-std">标准 [-0.05..1.05]</button>
                        <button class="btn" id="btn-preset-222">2x2x2 显示</button>
                    </div>
                </div>

                <div class="section">
                    <div class="section-title">超胞变换 (Supercell)</div>
                    <div class="field-grid-3">
                        <div class="field"><label>na</label><input type="number" min="1" max="5" step="1" id="sc-na" value="2" /></div>
                        <div class="field"><label>nb</label><input type="number" min="1" max="5" step="1" id="sc-nb" value="2" /></div>
                        <div class="field"><label>nc</label><input type="number" min="1" max="5" step="1" id="sc-nc" value="2" /></div>
                    </div>
                    <button class="btn btn-primary" id="btn-supercell">生成超胞</button>
                </div>
            </div>

            <!-- TAB 2: Geometry -->
            <div class="tab-body" id="tab-geometry">
                <div class="section">
                    <div class="section-title">
                        <span>当前选择与测量结果</span>
                        <button class="btn" id="btn-clear-sel">清除选择</button>
                    </div>
                    <div id="geom-active" class="empty-note">在左侧 3D 视口点击 1-4 个原子进行坐标、键长、键角或二面角测量。</div>
                </div>

                <div class="section" id="geom-occluded-section" style="display:none;">
                    <div class="section-title">
                        <span>同位遮挡候选原子 (深度排序)</span>
                    </div>
                    <div id="geom-occluded" class="atom-pick-list"></div>
                </div>

                <div class="section">
                    <div class="section-title">
                        <span>备选原子列表 (遮挡安全拾取)</span>
                    </div>
                    <div class="field" style="margin-bottom:6px;">
                        <input type="text" id="inp-atom-filter" placeholder="按元素/标签/索引过滤原子 (如 Ti, O1, 0)" />
                    </div>
                    <div id="fallback-atom-list" class="atom-pick-list">
                        <div class="empty-note">暂无原子数据</div>
                    </div>
                </div>

                <div class="section">
                    <div class="section-title">
                        <span>测量记录</span>
                        <button class="btn" id="btn-clear-log">清空记录</button>
                    </div>
                    <div id="geom-log" class="log-list">
                        <div class="empty-note">暂无测量记录</div>
                    </div>
                </div>

                <div class="section">
                    <div class="section-title">键长统计 (Bond Statistics)</div>
                    <table class="table">
                        <thead>
                            <tr><th>元素对</th><th>数量</th><th>最小/均值/最大 (Å)</th></tr>
                        </thead>
                        <tbody id="bond-stats-body">
                            <tr><td colspan="3" class="empty-note">暂无成键数据</td></tr>
                        </tbody>
                    </table>
                </div>
            </div>

            <!-- TAB 3: Lattice Planes & XRD/RDF -->
            <div class="tab-body" id="tab-planes">
                <div class="section">
                    <div class="section-title">晶面截面 (h k l)</div>
                    <div class="field-grid-4">
                        <div class="field"><label>h</label><input type="number" step="1" id="pl-h" value="1" /></div>
                        <div class="field"><label>k</label><input type="number" step="1" id="pl-k" value="1" /></div>
                        <div class="field"><label>l</label><input type="number" step="1" id="pl-l" value="1" /></div>
                        <div class="field"><label>dOffset</label><input type="number" step="0.1" id="pl-d" value="1.0" /></div>
                    </div>
                    <div class="row" style="margin-bottom:8px;">
                        <button class="btn btn-primary" id="btn-add-plane">${ICONS.plus}<span>添加晶面</span></button>
                    </div>
                    <div id="planes-list">
                        <div class="empty-note">尚未添加晶面</div>
                    </div>
                </div>

                <div class="section">
                    <div class="section-title">模拟粉末 XRD (Cu Kα 1.5406 Å, 10–80°)</div>
                    <div class="chart-box">
                        <div class="chart-tooltip" id="xrd-tooltip">悬停衍射峰查看 (hkl) / 2θ / d / I%</div>
                        <svg id="xrd-svg" viewBox="0 0 320 140" width="100%" height="140"></svg>
                    </div>
                    <div style="margin-top:8px; max-height:170px; overflow-y:auto;">
                        <table class="table">
                            <thead>
                                <tr><th>(hkl)</th><th>2θ (°)</th><th>d (Å)</th><th>I (%)</th></tr>
                            </thead>
                            <tbody id="xrd-table-body">
                                <tr><td colspan="4" class="empty-note">暂无 XRD 峰数据</td></tr>
                            </tbody>
                        </table>
                    </div>
                </div>

                <div class="section">
                    <div class="section-title">径向分布函数 RDF g(r)</div>
                    <div class="chart-box">
                        <div class="chart-tooltip" id="rdf-tooltip">原子对距离分布曲线</div>
                        <svg id="rdf-svg" viewBox="0 0 320 120" width="100%" height="120"></svg>
                    </div>
                </div>
            </div>

            <!-- TAB 4: Structure Editor -->
            <div class="tab-body" id="tab-edit">
                <div class="section">
                    <div class="section-title">晶胞参数与空间群</div>
                    <div class="field" style="margin-bottom:6px;">
                        <label>空间群 (Space Group)</label>
                        <input type="text" id="ed-sg" value="" />
                    </div>
                    <div class="field-grid-3">
                        <div class="field"><label>a (Å)</label><input type="number" step="0.001" id="ed-a" /></div>
                        <div class="field"><label>b (Å)</label><input type="number" step="0.001" id="ed-b" /></div>
                        <div class="field"><label>c (Å)</label><input type="number" step="0.001" id="ed-c" /></div>
                        <div class="field"><label>α (°)</label><input type="number" step="0.01" id="ed-alpha" /></div>
                        <div class="field"><label>β (°)</label><input type="number" step="0.01" id="ed-beta" /></div>
                        <div class="field"><label>γ (°)</label><input type="number" step="0.01" id="ed-gamma" /></div>
                    </div>
                </div>

                <div class="section">
                    <div class="section-title">
                        <span>原子分数坐标表</span>
                        <button class="btn" id="btn-add-atom">${ICONS.plus}<span>添加原子</span></button>
                    </div>
                    <div style="max-height:260px; overflow-y:auto;">
                        <table class="table edit-table">
                            <thead>
                                <tr><th>元素</th><th>标签</th><th>u</th><th>v</th><th>w</th><th></th></tr>
                            </thead>
                            <tbody id="edit-atoms-body"></tbody>
                        </table>
                    </div>
                    <div class="row" style="margin-top:8px;">
                        <button class="btn btn-primary" id="btn-apply-edit">应用编辑</button>
                    </div>
                </div>
            </div>
        </aside>
    </div>
</div>

<script nonce="${nonce}">
(function () {
    const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage: function () {} };

    const CPK_COLORS = {
        H: '#ffffff', He: '#d9ffff', Li: '#cc80ff', Be: '#c2ff00', B: '#ffb5b5',
        C: '#606060', N: '#3050f8', O: '#e63946', F: '#90e050', Ne: '#b3e3f5',
        Na: '#ab5cf2', Mg: '#8aff00', Al: '#bfa6a6', Si: '#f0c8a0', P: '#ff8000',
        S: '#e8d44d', Cl: '#1ff01f', Ar: '#80d1e3', K: '#8f40d4', Ca: '#3dff00',
        Ti: '#7ec8e3', V: '#a6a6ab', Cr: '#8a99c7', Mn: '#9c7ac7', Fe: '#e06633',
        Co: '#f090a0', Ni: '#50d050', Cu: '#c88033', Zn: '#7d80b0', Ga: '#c28f8f',
        Ge: '#668f8f', As: '#bd80e3', Se: '#ffa100', Br: '#a62929', Sr: '#22c55e',
        Y: '#94ffff', Zr: '#94e0e0', Nb: '#73c2c9', Mo: '#54b5b5', Ag: '#c0c0c0',
        Sn: '#668080', I: '#940094', Ba: '#00c900', La: '#70d4ff', W: '#2194d6',
        Pt: '#d0d0e0', Au: '#ffd123', Pb: '#575961', Bi: '#9e4fb5'
    };

    const COV_RADII = {
        H: 0.31, C: 0.76, N: 0.71, O: 0.66, F: 0.57, Na: 1.66, Mg: 1.41, Al: 1.21,
        Si: 1.11, P: 1.07, S: 1.05, Cl: 1.02, K: 2.03, Ca: 1.76, Ti: 1.60, Fe: 1.32,
        Co: 1.26, Ni: 1.24, Cu: 1.32, Zn: 1.22, Sr: 1.95, Ba: 2.15, Au: 1.36
    };

    const VDW_RADII = {
        H: 1.20, C: 1.70, N: 1.55, O: 1.52, F: 1.47, Na: 2.27, Mg: 1.73, Al: 1.84,
        Si: 2.10, P: 1.80, S: 1.80, Cl: 1.75, K: 2.75, Ca: 2.31, Ti: 2.00, Fe: 2.00,
        Cu: 1.40, Zn: 1.39, Sr: 2.49, Ba: 2.68, Au: 1.66
    };

    const PLANE_PALETTE = ['#38bdf8', '#f59e0b', '#a855f7', '#10b981', '#f43f5e', '#eab308'];

    let state = ${initialJson};
    let displayStyle = 'ball-stick';
    let projectionMode = 'ortho';
    let showUnitCell = true;
    let showLabels = false;
    let showPolyEdges = true;

    // 3x3 row-major rotation matrix
    let rot = [
        0.866, 0.25, -0.433,
        0.0, 0.866, 0.5,
        0.5, -0.433, 0.75
    ];
    let zoom = 1.0;
    let panX = 0;
    let panY = 0;

    let selectedIndices = [];
    let activeMeasurement = null;
    let measurementLog = [];
    let projectedAtomHitList = [];
    let lastPickCandidates = [];
    let occludedAtomIndices = {};

    // Cached normalized scene data
    let scene = {
        atoms: [],
        bonds: [],
        polyhedra: [],
        planes: [],
        cellMatrix: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
        reciprocalMatrix: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
        center: [0, 0, 0],
        boundingRadius: 5,
        periodic: true
    };

    let canvas = null;
    let ctx = null;
    let rafPending = false;
    let dragMode = null; // 'rotate' | 'pan' | null
    let dragStartX = 0;
    let dragStartY = 0;
    let lastMouseX = 0;
    let lastMouseY = 0;
    let dragMoved = false;
    let bondSliderTimer = null;

    function el(id) { return document.getElementById(id); }

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function fmtNum(v, digits) {
        const n = Number(v);
        return Number.isFinite(n) ? n.toFixed(digits == null ? 3 : digits) : '-';
    }

    function normalizeElement(raw) {
        const cleaned = String(raw || 'X').replace(/[^A-Za-z]/g, '');
        if (!cleaned) return 'X';
        return cleaned.charAt(0).toUpperCase() + cleaned.slice(1).toLowerCase();
    }

    function elemColor(elem, explicit) {
        if (explicit && typeof explicit === 'string') return explicit;
        return CPK_COLORS[normalizeElement(elem)] || '#9ca3af';
    }

    function elemCovRadius(elem, explicit) {
        if (Number.isFinite(explicit) && explicit > 0) return explicit;
        return COV_RADII[normalizeElement(elem)] || 1.25;
    }

    function elemVdwRadius(elem, explicit) {
        if (Number.isFinite(explicit) && explicit > 0) return explicit;
        return VDW_RADII[normalizeElement(elem)] || 1.85;
    }

    // ---------- 3D Math Helpers ----------
    function vecAdd(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
    function vecSub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
    function vecScale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
    function vecDot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
    function vecCross(a, b) {
        return [
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0]
        ];
    }
    function vecLen(a) { return Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]); }
    function vecNorm(a) {
        const l = vecLen(a);
        return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
    }

    function matMul(A, B) {
        const C = new Array(9);
        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 3; c++) {
                C[r * 3 + c] =
                    A[r * 3 + 0] * B[0 * 3 + c] +
                    A[r * 3 + 1] * B[1 * 3 + c] +
                    A[r * 3 + 2] * B[2 * 3 + c];
            }
        }
        return C;
    }

    function matVec(M, v) {
        return [
            M[0] * v[0] + M[1] * v[1] + M[2] * v[2],
            M[3] * v[0] + M[4] * v[1] + M[5] * v[2],
            M[6] * v[0] + M[7] * v[1] + M[8] * v[2]
        ];
    }

    function rotX(rad) {
        const c = Math.cos(rad), s = Math.sin(rad);
        return [1, 0, 0, 0, c, -s, 0, s, c];
    }
    function rotY(rad) {
        const c = Math.cos(rad), s = Math.sin(rad);
        return [c, 0, s, 0, 1, 0, -s, 0, c];
    }

    function buildCellMatrixFromParams(cell) {
        if (!cell) return [[5, 0, 0], [0, 5, 0], [0, 0, 5]];
        if (Array.isArray(cell.matrix) && cell.matrix.length === 3) {
            return cell.matrix;
        }
        const a = Number(cell.a) || 5;
        const b = Number(cell.b) || 5;
        const c = Number(cell.c) || 5;
        const alpha = (Number(cell.alpha) || 90) * Math.PI / 180;
        const beta = (Number(cell.beta) || 90) * Math.PI / 180;
        const gamma = (Number(cell.gamma) || 90) * Math.PI / 180;
        const cosA = Math.cos(alpha), cosB = Math.cos(beta), cosG = Math.cos(gamma);
        const sinG = Math.sin(gamma) || 1;
        const ax = a, ay = 0, az = 0;
        const bx = b * cosG, by = b * sinG, bz = 0;
        const cx = c * cosB;
        const cy = c * (cosA - cosB * cosG) / sinG;
        const czSq = Math.max(0, c * c - cx * cx - cy * cy);
        const cz = Math.sqrt(czSq);
        return [[ax, ay, az], [bx, by, bz], [cx, cy, cz]];
    }

    function computeReciprocalMatrix(M) {
        const a = M[0], b = M[1], c = M[2];
        const bc = vecCross(b, c);
        const ca = vecCross(c, a);
        const ab = vecCross(a, b);
        const vol = vecDot(a, bc);
        if (Math.abs(vol) < 1e-9) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
        const f = 2 * Math.PI / vol;
        return [vecScale(bc, f), vecScale(ca, f), vecScale(ab, f)];
    }

    function fracToCart(u, v, w, M) {
        return [
            u * M[0][0] + v * M[1][0] + w * M[2][0],
            u * M[0][1] + v * M[1][1] + w * M[2][1],
            u * M[0][2] + v * M[1][2] + w * M[2][2]
        ];
    }

    // Compute intersection polygon of plane h*u + k*v + l*w = dOffset with unit cube [0,1]^3
    function computePlanePolygonCart(h, k, l, dOffset, M) {
        const edges = [
            [[0,0,0],[1,0,0]], [[0,1,0],[1,1,0]], [[0,0,1],[1,0,1]], [[0,1,1],[1,1,1]],
            [[0,0,0],[0,1,0]], [[1,0,0],[1,1,0]], [[0,0,1],[0,1,1]], [[1,0,1],[1,1,1]],
            [[0,0,0],[0,0,1]], [[1,0,0],[1,0,1]], [[0,1,0],[0,1,1]], [[1,1,0],[1,1,1]]
        ];
        const pts = [];
        for (let i = 0; i < edges.length; i++) {
            const p0 = edges[i][0], p1 = edges[i][1];
            const f0 = h * p0[0] + k * p0[1] + l * p0[2] - dOffset;
            const f1 = h * p1[0] + k * p1[1] + l * p1[2] - dOffset;
            if (Math.abs(f0) < 1e-7) pts.push(p0);
            if (Math.abs(f1) < 1e-7) pts.push(p1);
            if ((f0 < -1e-7 && f1 > 1e-7) || (f0 > 1e-7 && f1 < -1e-7)) {
                const t = -f0 / (f1 - f0);
                pts.push([
                    p0[0] + t * (p1[0] - p0[0]),
                    p0[1] + t * (p1[1] - p0[1]),
                    p0[2] + t * (p1[2] - p0[2])
                ]);
            }
        }
        // Deduplicate fractional points
        const uniq = [];
        for (let i = 0; i < pts.length; i++) {
            let dup = false;
            for (let j = 0; j < uniq.length; j++) {
                if (vecLen(vecSub(pts[i], uniq[j])) < 1e-5) { dup = true; break; }
            }
            if (!dup) uniq.push(pts[i]);
        }
        if (uniq.length < 3) return [];
        const cartPts = uniq.map(function (p) { return fracToCart(p[0], p[1], p[2], M); });
        // Order around centroid in plane
        let cx = 0, cy = 0, cz = 0;
        for (let i = 0; i < cartPts.length; i++) {
            cx += cartPts[i][0]; cy += cartPts[i][1]; cz += cartPts[i][2];
        }
        const ctr = [cx / cartPts.length, cy / cartPts.length, cz / cartPts.length];
        const n = vecNorm(vecCross(vecSub(cartPts[1], cartPts[0]), vecSub(cartPts[2], cartPts[0])));
        const ref = vecNorm(vecSub(cartPts[0], ctr));
        const bitan = vecCross(n, ref);
        cartPts.sort(function (a, b) {
            const da = vecSub(a, ctr), db = vecSub(b, ctr);
            return Math.atan2(vecDot(da, bitan), vecDot(da, ref)) - Math.atan2(vecDot(db, bitan), vecDot(db, ref));
        });
        return cartPts;
    }

    function getLattice(structure) {
        if (!structure) return null;
        return structure.lattice || structure.cell || null;
    }

    function getSites(structure) {
        if (!structure) return [];
        if (Array.isArray(structure.sites)) return structure.sites;
        if (Array.isArray(structure.atoms)) return structure.atoms;
        return [];
    }

    function rebuildScene() {
        const structure = state.structure;
        const analysis = state.analysis || {};
        const lat = getLattice(structure);
        const cellMatrix = analysis.cellMatrix || analysis.latticeMatrix || buildCellMatrixFromParams(lat);
        const reciprocalMatrix = analysis.reciprocalMatrix || computeReciprocalMatrix(cellMatrix);
        const periodic = structure ? (structure.periodic !== false) : true;

        let rawAtoms = Array.isArray(analysis.displayAtoms) ? analysis.displayAtoms : [];
        if (rawAtoms.length === 0 && structure) {
            const sites = getSites(structure);
            rawAtoms = sites.map(function (s, idx) {
                const c = (Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.z))
                    ? [s.x, s.y, s.z]
                    : fracToCart(s.u || 0, s.v || 0, s.w || 0, cellMatrix);
                return {
                    index: idx,
                    siteIndex: idx,
                    label: s.label || (s.element + (idx + 1)),
                    element: s.element || 'X',
                    u: s.u || 0,
                    v: s.v || 0,
                    w: s.w || 0,
                    x: c[0],
                    y: c[1],
                    z: c[2],
                    color: s.color,
                    covalentRadius: s.covalentRadius,
                    vdwRadius: s.vdwRadius
                };
            });
        }

        const atoms = rawAtoms.map(function (a, i) {
            const x = Number.isFinite(a.x) ? a.x : (Array.isArray(a.cart) ? a.cart[0] : 0);
            const y = Number.isFinite(a.y) ? a.y : (Array.isArray(a.cart) ? a.cart[1] : 0);
            const z = Number.isFinite(a.z) ? a.z : (Array.isArray(a.cart) ? a.cart[2] : 0);
            const u = Number.isFinite(a.u) ? a.u : (Array.isArray(a.frac) ? a.frac[0] : 0);
            const v = Number.isFinite(a.v) ? a.v : (Array.isArray(a.frac) ? a.frac[1] : 0);
            const w = Number.isFinite(a.w) ? a.w : (Array.isArray(a.frac) ? a.frac[2] : 0);
            const elem = normalizeElement(a.element);
            return {
                index: Number.isFinite(a.index) ? a.index : i,
                label: a.label || (elem + (i + 1)),
                element: elem,
                u: u, v: v, w: w,
                pos: [x, y, z],
                color: elemColor(elem, a.color),
                covRadius: elemCovRadius(elem, a.covalentRadius || a.radius),
                vdwRadius: elemVdwRadius(elem, a.vdwRadius)
            };
        });

        const rawBonds = Array.isArray(analysis.bonds) ? analysis.bonds : [];
        const bonds = [];
        for (let i = 0; i < rawBonds.length; i++) {
            const b = rawBonds[i];
            const ia = Number.isFinite(b.a) ? b.a : b.from;
            const ib = Number.isFinite(b.b) ? b.b : b.to;
            if (ia >= 0 && ib >= 0 && ia < atoms.length && ib < atoms.length) {
                bonds.push({
                    a: ia,
                    b: ib,
                    length: Number.isFinite(b.length) ? b.length : (b.distance || vecLen(vecSub(atoms[ia].pos, atoms[ib].pos)))
                });
            }
        }

        const rawPolys = Array.isArray(analysis.polyhedra) ? analysis.polyhedra : [];
        const polyhedra = rawPolys.map(function (p) {
            const centerAtom = atoms[p.centerIndex];
            const color = p.color || (centerAtom ? centerAtom.color : '#38bdf8');
            const tris = [];
            if (Array.isArray(p.triangles)) {
                for (let i = 0; i < p.triangles.length; i++) {
                    const t = p.triangles[i];
                    if (Array.isArray(t) && t.length === 3) tris.push(t);
                }
            } else if (Array.isArray(p.vertices) && Array.isArray(p.faces)) {
                for (let i = 0; i < p.faces.length; i++) {
                    const f = p.faces[i];
                    if (f.length >= 3) {
                        for (let j = 1; j < f.length - 1; j++) {
                            const v0 = p.vertices[f[0]], v1 = p.vertices[f[j]], v2 = p.vertices[f[j + 1]];
                            if (v0 && v1 && v2) tris.push([v0, v1, v2]);
                        }
                    }
                }
            } else if (Array.isArray(p.ligandIndices) && Array.isArray(p.faces)) {
                for (let i = 0; i < p.faces.length; i++) {
                    const f = p.faces[i];
                    if (f.length >= 3) {
                        for (let j = 1; j < f.length - 1; j++) {
                            const a0 = atoms[p.ligandIndices[f[0]]];
                            const a1 = atoms[p.ligandIndices[f[j]]];
                            const a2 = atoms[p.ligandIndices[f[j + 1]]];
                            if (a0 && a1 && a2) tris.push([a0.pos, a1.pos, a2.pos]);
                        }
                    }
                }
            }
            return {
                centerIndex: p.centerIndex,
                color: color,
                triangles: tris
            };
        });

        const rawPlanes = Array.isArray(analysis.planes) && analysis.planes.length > 0
            ? analysis.planes
            : (Array.isArray(state.planes) ? state.planes : []);
        const planes = rawPlanes.map(function (pl, idx) {
            const h = Number(pl.h) || 0;
            const k = Number(pl.k) || 0;
            const l = Number(pl.l) || 0;
            const dOff = Number.isFinite(Number(pl.dOffset)) ? Number(pl.dOffset) : 1.0;
            let poly = Array.isArray(pl.polygon) && pl.polygon.length >= 3
                ? pl.polygon
                : (Array.isArray(pl.vertices) && pl.vertices.length >= 3 ? pl.vertices : null);
            if (!poly && (h !== 0 || k !== 0 || l !== 0)) {
                poly = computePlanePolygonCart(h, k, l, dOff, cellMatrix);
            }
            return {
                h: h, k: k, l: l,
                dOffset: dOff,
                dSpacing: pl.dSpacing,
                color: pl.color || PLANE_PALETTE[idx % PLANE_PALETTE.length],
                polygon: poly || []
            };
        });

        // Compute bounding center & radius
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        function accPt(p) {
            if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
            if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
            if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
        }
        for (let i = 0; i < atoms.length; i++) accPt(atoms[i].pos);
        if (periodic) {
            for (let u = 0; u <= 1; u++) {
                for (let v = 0; v <= 1; v++) {
                    for (let w = 0; w <= 1; w++) {
                        accPt(fracToCart(u, v, w, cellMatrix));
                    }
                }
            }
        }
        if (!Number.isFinite(minX)) {
            minX = -2; maxX = 2; minY = -2; maxY = 2; minZ = -2; maxZ = 2;
        }
        const center = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
        const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 2.5);

        scene = {
            atoms: atoms,
            bonds: bonds,
            polyhedra: polyhedra,
            planes: planes,
            cellMatrix: cellMatrix,
            reciprocalMatrix: reciprocalMatrix,
            center: center,
            boundingRadius: span * 0.65,
            periodic: periodic
        };
    }

    // ---------- Camera & View Alignment ----------
    function setDefaultView() {
        rot = [
            0.866, 0.25, -0.433,
            0.0, 0.866, 0.5,
            0.5, -0.433, 0.75
        ];
        zoom = 1.0;
        panX = 0;
        panY = 0;
        scheduleRender();
    }

    function alignViewToAxis(axisName) {
        const M = scene.cellMatrix;
        const Rmat = scene.reciprocalMatrix;
        let viewDir = [0, 0, 1];
        let upHint = [0, 1, 0];
        if (axisName === 'a') { viewDir = M[0]; upHint = M[2]; }
        else if (axisName === 'b') { viewDir = M[1]; upHint = M[2]; }
        else if (axisName === 'c') { viewDir = M[2]; upHint = M[1]; }
        else if (axisName === 'a*') { viewDir = Rmat[0]; upHint = M[2]; }
        else if (axisName === 'b*') { viewDir = Rmat[1]; upHint = M[2]; }
        else if (axisName === 'c*') { viewDir = Rmat[2]; upHint = M[1]; }

        const zAxis = vecNorm(viewDir);
        let xAxis = vecCross(upHint, zAxis);
        if (vecLen(xAxis) < 1e-5) {
            xAxis = vecCross([1, 0, 0], zAxis);
            if (vecLen(xAxis) < 1e-5) xAxis = vecCross([0, 1, 0], zAxis);
        }
        xAxis = vecNorm(xAxis);
        const yAxis = vecNorm(vecCross(zAxis, xAxis));

        // Rows of rot map world -> camera (x right, y up, z toward viewer)
        rot = [
            xAxis[0], xAxis[1], xAxis[2],
            yAxis[0], yAxis[1], yAxis[2],
            zAxis[0], zAxis[1], zAxis[2]
        ];
        panX = 0;
        panY = 0;
        scheduleRender();
    }

    // ---------- Color Shading Utilities ----------
    function hexToRgb(hex) {
        const clean = String(hex || '#9ca3af').replace('#', '');
        const full = clean.length === 3
            ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
            : clean;
        const n = parseInt(full, 16);
        if (!Number.isFinite(n)) return [156, 163, 175];
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }

    function shadeColor(hex, factor, alpha) {
        const rgb = hexToRgb(hex);
        const r = Math.max(0, Math.min(255, Math.round(rgb[0] * factor)));
        const g = Math.max(0, Math.min(255, Math.round(rgb[1] * factor)));
        const b = Math.max(0, Math.min(255, Math.round(rgb[2] * factor)));
        return alpha == null ? ('rgb(' + r + ',' + g + ',' + b + ')') : ('rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')');
    }

    function tintWhite(hex, mix) {
        const rgb = hexToRgb(hex);
        const r = Math.round(rgb[0] + (255 - rgb[0]) * mix);
        const g = Math.round(rgb[1] + (255 - rgb[1]) * mix);
        const b = Math.round(rgb[2] + (255 - rgb[2]) * mix);
        return 'rgb(' + r + ',' + g + ',' + b + ')';
    }

    // ---------- 3D Canvas Renderer ----------
    function scheduleRender() {
        if (rafPending) return;
        rafPending = true;
        requestAnimationFrame(function () {
            rafPending = false;
            render3D();
        });
    }

    function projectPoint(worldPos, width, height, baseScale) {
        const rel = vecSub(worldPos, scene.center);
        const cam = matVec(rot, rel);
        let scale = baseScale * zoom;
        if (projectionMode === 'persp') {
            const camDist = scene.boundingRadius * 3.8;
            const depth = Math.max(0.5, camDist - cam[2]);
            scale = scale * (camDist / depth);
        }
        return {
            sx: width * 0.5 + panX + cam[0] * scale,
            sy: height * 0.5 + panY - cam[1] * scale,
            z: cam[2],
            scale: scale,
            cam: cam
        };
    }

    function drawBondHalf(p1, p2, color, radiusPx) {
        ctx.beginPath();
        ctx.moveTo(p1.sx, p1.sy);
        ctx.lineTo(p2.sx, p2.sy);
        ctx.strokeStyle = shadeColor(color, 0.85);
        ctx.lineWidth = Math.max(1.5, radiusPx * 2);
        ctx.lineCap = 'round';
        ctx.stroke();

        // Specular core highlight
        if (radiusPx > 2.2) {
            ctx.beginPath();
            ctx.moveTo(p1.sx, p1.sy);
            ctx.lineTo(p2.sx, p2.sy);
            ctx.strokeStyle = tintWhite(color, 0.45);
            ctx.lineWidth = Math.max(1, radiusPx * 0.55);
            ctx.stroke();
        }
    }

    function drawSphere(sx, sy, r, color, isSelected) {
        if (r < 1.2) return;
        const grad = ctx.createRadialGradient(
            sx - r * 0.32, sy - r * 0.32, r * 0.08,
            sx, sy, r
        );
        grad.addColorStop(0, tintWhite(color, 0.72));
        grad.addColorStop(0.45, color);
        grad.addColorStop(1, shadeColor(color, 0.38));

        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.lineWidth = isSelected ? 2.4 : 0.8;
        ctx.strokeStyle = isSelected ? '#facc15' : shadeColor(color, 0.25);
        ctx.stroke();
    }

    function drawAxesGizmo(height) {
        const ox = 54;
        const oy = height - 54;
        const len = 34;
        const axes = [
            { label: 'a', vec: vecNorm(scene.cellMatrix[0]), color: '#ef4444' },
            { label: 'b', vec: vecNorm(scene.cellMatrix[1]), color: '#22c55e' },
            { label: 'c', vec: vecNorm(scene.cellMatrix[2]), color: '#3b82f6' }
        ];
        const items = axes.map(function (ax) {
            const c = matVec(rot, ax.vec);
            return {
                label: ax.label,
                color: ax.color,
                ex: ox + c[0] * len,
                ey: oy - c[1] * len,
                z: c[2]
            };
        });
        items.sort(function (a, b) { return a.z - b.z; });

        ctx.save();
        ctx.beginPath();
        ctx.arc(ox, oy, 42, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(30, 30, 30, 0.48)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(160, 160, 160, 0.25)';
        ctx.lineWidth = 1;
        ctx.stroke();

        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            ctx.beginPath();
            ctx.moveTo(ox, oy);
            ctx.lineTo(it.ex, it.ey);
            ctx.strokeStyle = it.color;
            ctx.lineWidth = 2.2;
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(it.ex, it.ey, 2.8, 0, Math.PI * 2);
            ctx.fillStyle = it.color;
            ctx.fill();

            ctx.font = 'bold 11px sans-serif';
            ctx.fillStyle = it.color;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            const dx = it.ex - ox, dy = it.ey - oy;
            const dl = Math.sqrt(dx * dx + dy * dy) || 1;
            ctx.fillText(it.label, it.ex + (dx / dl) * 9, it.ey + (dy / dl) * 9);
        }
        ctx.restore();
    }

    function render3D() {
        if (!canvas || !ctx) return;
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(100, rect.width);
        const height = Math.max(100, rect.height);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
            canvas.width = Math.round(width * dpr);
            canvas.height = Math.round(height * dpr);
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        const baseScale = Math.min(width, height) / (scene.boundingRadius * 2.75);
        const drawables = [];
        projectedAtomHitList = [];

        // Project all atoms
        const projAtoms = scene.atoms.map(function (a) {
            return projectPoint(a.pos, width, height, baseScale);
        });

        // 1. Unit cell box edges
        if (showUnitCell && scene.periodic) {
            const M = scene.cellMatrix;
            const corners = [
                fracToCart(0,0,0,M), fracToCart(1,0,0,M), fracToCart(0,1,0,M), fracToCart(1,1,0,M),
                fracToCart(0,0,1,M), fracToCart(1,0,1,M), fracToCart(0,1,1,M), fracToCart(1,1,1,M)
            ].map(function (p) { return projectPoint(p, width, height, baseScale); });

            const cellEdges = [
                [0,1,'#ef4444',1.8], [0,2,'#22c55e',1.8], [0,4,'#3b82f6',1.8],
                [1,3,null,1.0], [1,5,null,1.0], [2,3,null,1.0], [2,6,null,1.0],
                [3,7,null,1.0], [4,5,null,1.0], [4,6,null,1.0], [5,7,null,1.0], [6,7,null,1.0]
            ];
            for (let i = 0; i < cellEdges.length; i++) {
                const e = cellEdges[i];
                const p0 = corners[e[0]], p1 = corners[e[1]];
                drawables.push({
                    kind: 'cellEdge',
                    z: (p0.z + p1.z) * 0.5,
                    p0: p0, p1: p1,
                    color: e[2] || 'rgba(160, 170, 185, 0.55)',
                    lw: e[3]
                });
            }
        }

        // 2. Lattice plane cross-sections
        for (let i = 0; i < scene.planes.length; i++) {
            const pl = scene.planes[i];
            if (!pl.polygon || pl.polygon.length < 3) continue;
            const pts = pl.polygon.map(function (pt) { return projectPoint(pt, width, height, baseScale); });
            let avgZ = 0;
            for (let j = 0; j < pts.length; j++) avgZ += pts[j].z;
            avgZ /= pts.length;
            drawables.push({
                kind: 'plane',
                z: avgZ,
                pts: pts,
                color: pl.color,
                label: '(' + pl.h + ' ' + pl.k + ' ' + pl.l + ')'
            });
        }

        // 3. Polyhedra faces (in polyhedral mode)
        const lightDir = vecNorm([0.35, 0.55, 0.76]);
        if (displayStyle === 'polyhedral') {
            for (let i = 0; i < scene.polyhedra.length; i++) {
                const poly = scene.polyhedra[i];
                for (let j = 0; j < poly.triangles.length; j++) {
                    const tri = poly.triangles[j];
                    const p0 = projectPoint(tri[0], width, height, baseScale);
                    const p1 = projectPoint(tri[1], width, height, baseScale);
                    const p2 = projectPoint(tri[2], width, height, baseScale);
                    const e1 = vecSub(p1.cam, p0.cam);
                    const e2 = vecSub(p2.cam, p0.cam);
                    const n = vecNorm(vecCross(e1, e2));
                    const ndl = Math.abs(vecDot(n, lightDir));
                    const shade = 0.45 + 0.55 * ndl;
                    drawables.push({
                        kind: 'polyTri',
                        z: (p0.z + p1.z + p2.z) / 3,
                        p0: p0, p1: p1, p2: p2,
                        color: poly.color,
                        shade: shade
                    });
                }
            }
        }

        // 4. Bonds (ball-stick, polyhedral, wireframe)
        if (displayStyle !== 'space-filling') {
            const bondRadFactor = displayStyle === 'wireframe' ? 0.08 : 0.14;
            for (let i = 0; i < scene.bonds.length; i++) {
                const b = scene.bonds[i];
                const a1 = scene.atoms[b.a], a2 = scene.atoms[b.b];
                const p1 = projAtoms[b.a], p2 = projAtoms[b.b];
                const mid = {
                    sx: (p1.sx + p2.sx) * 0.5,
                    sy: (p1.sy + p2.sy) * 0.5,
                    z: (p1.z + p2.z) * 0.5,
                    scale: (p1.scale + p2.scale) * 0.5
                };
                drawables.push({
                    kind: 'bondHalf',
                    z: (p1.z + mid.z) * 0.5,
                    p0: p1, p1: mid,
                    color: a1.color,
                    rPx: bondRadFactor * p1.scale
                });
                drawables.push({
                    kind: 'bondHalf',
                    z: (mid.z + p2.z) * 0.5,
                    p0: mid, p1: p2,
                    color: a2.color,
                    rPx: bondRadFactor * p2.scale
                });
            }
        }

        // 5. Atoms
        for (let i = 0; i < scene.atoms.length; i++) {
            const a = scene.atoms[i];
            const p = projAtoms[i];
            let rWorld = a.covRadius * 0.36;
            if (displayStyle === 'space-filling') rWorld = a.vdwRadius * 0.85;
            else if (displayStyle === 'wireframe') rWorld = 0.16;
            else if (displayStyle === 'polyhedral') rWorld = a.covRadius * 0.30;
            const rPx = Math.max(2.5, rWorld * p.scale);
            const selIdx = selectedIndices.indexOf(a.index);

            drawables.push({
                kind: 'atom',
                z: p.z,
                atom: a,
                p: p,
                rPx: rPx,
                selOrder: selIdx >= 0 ? (selIdx + 1) : 0
            });
            projectedAtomHitList.push({
                index: a.index,
                sx: p.sx,
                sy: p.sy,
                r: Math.max(rPx + 4, 9),
                z: p.z
            });
        }

        // Painter's algorithm sort (back to front)
        drawables.sort(function (a, b) { return a.z - b.z; });
        // Front to back for hit testing and occlusion flagging
        projectedAtomHitList.sort(function (a, b) { return b.z - a.z; });
        occludedAtomIndices = {};
        for (let i = 0; i < projectedAtomHitList.length; i++) {
            const front = projectedAtomHitList[i];
            for (let j = i + 1; j < projectedAtomHitList.length; j++) {
                const back = projectedAtomHitList[j];
                if (Math.hypot(front.sx - back.sx, front.sy - back.sy) <= Math.max((front.r - 4) * 0.75, 4)) {
                    occludedAtomIndices[back.index] = true;
                }
            }
        }

        for (let i = 0; i < drawables.length; i++) {
            const d = drawables[i];
            if (d.kind === 'cellEdge') {
                ctx.beginPath();
                ctx.moveTo(d.p0.sx, d.p0.sy);
                ctx.lineTo(d.p1.sx, d.p1.sy);
                ctx.strokeStyle = d.color;
                ctx.lineWidth = d.lw;
                ctx.stroke();
            } else if (d.kind === 'plane') {
                ctx.beginPath();
                ctx.moveTo(d.pts[0].sx, d.pts[0].sy);
                for (let j = 1; j < d.pts.length; j++) ctx.lineTo(d.pts[j].sx, d.pts[j].sy);
                ctx.closePath();
                ctx.fillStyle = shadeColor(d.color, 1.0, 0.28);
                ctx.fill();
                ctx.strokeStyle = shadeColor(d.color, 1.0, 0.85);
                ctx.lineWidth = 1.4;
                ctx.stroke();
            } else if (d.kind === 'polyTri') {
                ctx.beginPath();
                ctx.moveTo(d.p0.sx, d.p0.sy);
                ctx.lineTo(d.p1.sx, d.p1.sy);
                ctx.lineTo(d.p2.sx, d.p2.sy);
                ctx.closePath();
                ctx.fillStyle = shadeColor(d.color, d.shade, 0.52);
                ctx.fill();
                if (showPolyEdges) {
                    ctx.strokeStyle = shadeColor(d.color, 0.45, 0.85);
                    ctx.lineWidth = 0.8;
                    ctx.stroke();
                }
            } else if (d.kind === 'bondHalf') {
                drawBondHalf(d.p0, d.p1, d.color, d.rPx);
            } else if (d.kind === 'atom') {
                drawSphere(d.p.sx, d.p.sy, d.rPx, d.atom.color, d.selOrder > 0);
                if (showLabels) {
                    ctx.font = '600 10px sans-serif';
                    ctx.fillStyle = '#ffffff';
                    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
                    ctx.lineWidth = 2.5;
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.strokeText(d.atom.label, d.p.sx, d.p.sy - d.rPx - 6);
                    ctx.fillText(d.atom.label, d.p.sx, d.p.sy - d.rPx - 6);
                }
            }
        }

        // 6. Geometry selection overlay (dashed lines + numbered badges + live label)
        if (selectedIndices.length > 0) {
            const selPts = [];
            for (let i = 0; i < selectedIndices.length; i++) {
                const idx = selectedIndices[i];
                const found = scene.atoms.findIndex(function (a) { return a.index === idx; });
                if (found >= 0) selPts.push({ order: i + 1, p: projAtoms[found], atom: scene.atoms[found] });
            }

            if (selPts.length >= 2) {
                ctx.save();
                ctx.setLineDash([5, 4]);
                ctx.strokeStyle = '#facc15';
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.moveTo(selPts[0].p.sx, selPts[0].p.sy);
                for (let i = 1; i < selPts.length; i++) {
                    ctx.lineTo(selPts[i].p.sx, selPts[i].p.sy);
                }
                ctx.stroke();
                ctx.restore();
            }

            for (let i = 0; i < selPts.length; i++) {
                const sp = selPts[i];
                const bx = sp.p.sx + 10;
                const by = sp.p.sy - 10;
                ctx.beginPath();
                ctx.arc(bx, by, 8, 0, Math.PI * 2);
                ctx.fillStyle = '#facc15';
                ctx.fill();
                ctx.strokeStyle = '#1e1e1e';
                ctx.lineWidth = 1.2;
                ctx.stroke();
                ctx.font = 'bold 10px sans-serif';
                ctx.fillStyle = '#111111';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(String(sp.order), bx, by + 0.5);
            }

            if (activeMeasurement && activeMeasurement.summary && selPts.length >= 2) {
                const midP = selPts[Math.floor(selPts.length / 2)].p;
                const prevP = selPts[Math.floor(selPts.length / 2) - 1].p;
                const lx = (midP.sx + prevP.sx) * 0.5;
                const ly = (midP.sy + prevP.sy) * 0.5 - 14;
                ctx.font = '600 11px monospace';
                const tw = ctx.measureText(activeMeasurement.summary).width;
                ctx.fillStyle = 'rgba(24, 24, 27, 0.88)';
                ctx.fillRect(lx - tw * 0.5 - 6, ly - 9, tw + 12, 18);
                ctx.strokeStyle = '#facc15';
                ctx.lineWidth = 1;
                ctx.strokeRect(lx - tw * 0.5 - 6, ly - 9, tw + 12, 18);
                ctx.fillStyle = '#fef08a';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(activeMeasurement.summary, lx, ly);
            }
        }

        // 7. Bottom-left crystallographic axes gizmo
        drawAxesGizmo(height);
    }

    // ---------- Local Geometry Fallback Calculation ----------
    function computeLocalMeasurement(indices) {
        const COINCIDENT_EPS = 1e-5;
        const COLLINEAR_SIN_EPS = 1e-4;
        const picked = indices.map(function (idx) {
            return scene.atoms.find(function (a) { return a.index === idx; });
        }).filter(Boolean);

        if (picked.length === 0) return null;

        if (picked.length === 1) {
            const a = picked[0];
            const neighbors = scene.atoms
                .filter(function (o) { return o.index !== a.index; })
                .map(function (o) {
                    return { index: o.index, label: o.label, element: o.element, distance: vecLen(vecSub(o.pos, a.pos)) };
                })
                .sort(function (x, y) { return x.distance - y.distance; })
                .slice(0, 6);
            return {
                kind: 'atom',
                atomIndices: indices.slice(),
                atom: a,
                neighbors: neighbors,
                degenerate: false,
                prompt: '已选中 ' + a.label + '，继续选择第 2 个原子可测键长。',
                summary: a.label + ' (' + a.element + ')'
            };
        }

        if (picked.length === 2) {
            const d = vecLen(vecSub(picked[1].pos, picked[0].pos));
            if (picked[0].index === picked[1].index || !Number.isFinite(d) || d < COINCIDENT_EPS) {
                return {
                    kind: 'distance',
                    atomIndices: indices.slice(),
                    directDistance: 0,
                    pbcDistance: 0,
                    value: null,
                    unit: 'Å',
                    degenerate: true,
                    degenerateReason: 'coincident-atoms',
                    prompt: '退化几何提示：所选两原子重合或间距过近 (< 1e-5 Å)，请在备选原子列表改选不同原子。',
                    summary: picked[0].label + '-' + picked[1].label + ': 重合原子 (退化)'
                };
            }
            return {
                kind: 'distance',
                atomIndices: indices.slice(),
                directDistance: d,
                pbcDistance: d,
                value: d,
                unit: 'Å',
                degenerate: false,
                prompt: '2 原子键长已计算，继续选择第 3 个原子可测键角。',
                summary: picked[0].label + '-' + picked[1].label + ': ' + d.toFixed(3) + ' Å'
            };
        }

        if (picked.length === 3) {
            const v1 = vecSub(picked[0].pos, picked[1].pos);
            const v2 = vecSub(picked[2].pos, picked[1].pos);
            const len1 = vecLen(v1);
            const len2 = vecLen(v2);
            const len13 = vecLen(vecSub(picked[2].pos, picked[0].pos));
            if (
                picked[0].index === picked[1].index ||
                picked[1].index === picked[2].index ||
                picked[0].index === picked[2].index ||
                !Number.isFinite(len1) || !Number.isFinite(len2) ||
                len1 < COINCIDENT_EPS || len2 < COINCIDENT_EPS || len13 < COINCIDENT_EPS
            ) {
                return {
                    kind: 'angle',
                    atomIndices: indices.slice(),
                    angleDeg: null,
                    value: null,
                    unit: '°',
                    degenerate: true,
                    degenerateReason: 'coincident-atoms',
                    prompt: '退化几何提示：所选 3 原子存在重合或零长度向量，无法计算有效键角。',
                    summary: picked[0].label + '-' + picked[1].label + '-' + picked[2].label + ': 退化几何'
                };
            }
            const sinTheta = vecLen(vecCross(v1, v2)) / (len1 * len2);
            const cosT = Math.max(-1, Math.min(1, vecDot(v1, v2) / (len1 * len2)));
            const deg = Math.acos(cosT) * 180 / Math.PI;
            if (sinTheta < COLLINEAR_SIN_EPS) {
                return {
                    kind: 'angle',
                    atomIndices: indices.slice(),
                    angleDeg: deg,
                    value: deg,
                    unit: '°',
                    degenerate: true,
                    degenerateReason: 'collinear-atoms',
                    prompt: '退化几何提示：三原子近似共线 (' + deg.toFixed(2) + '°)，无法张成唯一平面；第 4 原子二面角将无定义。',
                    summary: picked[0].label + '-' + picked[1].label + '-' + picked[2].label + ': ' + deg.toFixed(2) + '° (共线退化)'
                };
            }
            return {
                kind: 'angle',
                atomIndices: indices.slice(),
                angleDeg: deg,
                value: deg,
                unit: '°',
                degenerate: false,
                prompt: '3 原子键角已计算，继续选择第 4 个原子可测二面角。',
                summary: picked[0].label + '-' + picked[1].label + '-' + picked[2].label + ': ' + deg.toFixed(2) + '°'
            };
        }

        // 4 atoms: dihedral angle with explicit collinearity & zero-vector protection
        const b1 = vecSub(picked[1].pos, picked[0].pos);
        const b2 = vecSub(picked[2].pos, picked[1].pos);
        const b3 = vecSub(picked[3].pos, picked[2].pos);
        const l1 = vecLen(b1);
        const l2 = vecLen(b2);
        const l3 = vecLen(b3);
        const uniq = new Set([picked[0].index, picked[1].index, picked[2].index, picked[3].index]);
        if (uniq.size < 4 || l1 < COINCIDENT_EPS || l2 < COINCIDENT_EPS || l3 < COINCIDENT_EPS) {
            return {
                kind: 'dihedral',
                atomIndices: indices.slice(),
                dihedralDeg: null,
                value: null,
                unit: '°',
                degenerate: true,
                degenerateReason: uniq.size < 4 ? 'coincident-atoms' : 'zero-length-vector',
                prompt: '退化几何提示：4 原子二面角选择存在重合原子或零长度键向量，无法定义二面角。',
                summary: '二面角: 退化几何 (重合/零向量)'
            };
        }
        const n1 = vecCross(b1, b2);
        const n2 = vecCross(b2, b3);
        const n1Len = vecLen(n1);
        const n2Len = vecLen(n2);
        const sin1 = n1Len / (l1 * l2);
        const sin2 = n2Len / (l2 * l3);
        if (sin1 < COLLINEAR_SIN_EPS || sin2 < COLLINEAR_SIN_EPS) {
            return {
                kind: 'dihedral',
                atomIndices: indices.slice(),
                dihedralDeg: null,
                value: null,
                unit: '°',
                degenerate: true,
                degenerateReason: 'collinear-atoms',
                prompt: '退化几何提示：相邻三原子共线，法向量退化为零，二面角无定义，请改选非共线原子。',
                summary: '二面角: 共线退化 (无定义)'
            };
        }
        const b2Unit = vecScale(b2, 1 / l2);
        const n1Unit = vecScale(n1, 1 / n1Len);
        const n2Unit = vecScale(n2, 1 / n2Len);
        const m1 = vecCross(n1Unit, b2Unit);
        const x = vecDot(n1Unit, n2Unit);
        const y = vecDot(m1, n2Unit);
        const dih = Math.atan2(y, x) * 180 / Math.PI;
        return {
            kind: 'dihedral',
            atomIndices: indices.slice(),
            dihedralDeg: dih,
            value: dih,
            unit: '°',
            degenerate: false,
            prompt: '4 原子有符号二面角已计算 ([-180°, 180°])。',
            summary: '二面角: ' + dih.toFixed(2) + '°'
        };
    }

    function recordMeasurementLogEntry(m) {
        if (!m || !m.summary || selectedIndices.length < 2) return;
        const key = selectedIndices.join(',');
        if (measurementLog.length > 0 && measurementLog[0].key === key) {
            measurementLog[0] = { key: key, text: m.summary };
        } else {
            measurementLog.unshift({ key: key, text: m.summary });
            if (measurementLog.length > 30) measurementLog.pop();
        }
    }

    function onPickAtom(atomIndex) {
        const existing = selectedIndices.indexOf(atomIndex);
        if (existing >= 0) {
            selectedIndices.splice(existing, 1);
        } else {
            if (selectedIndices.length >= 4) selectedIndices = [];
            selectedIndices.push(atomIndex);
        }

        if (selectedIndices.length === 0) {
            activeMeasurement = null;
            renderGeometryPanel();
            scheduleRender();
            return;
        }

        activeMeasurement = computeLocalMeasurement(selectedIndices);
        recordMeasurementLogEntry(activeMeasurement);
        renderGeometryPanel();
        scheduleRender();

        vscode.postMessage({
            type: 'measure',
            atomIndices: selectedIndices.slice(),
            displayAtoms: state.analysis && Array.isArray(state.analysis.displayAtoms) ? state.analysis.displayAtoms : undefined,
            usePbc: true
        });
    }

    // ---------- UI Panel Rendering ----------
    function renderAllPanels() {
        el('hdr-title').textContent = state.title || 'UniChem 3D 晶体工作台';
        el('btn-save-file').disabled = !state.canSave;

        const errEl = el('error-banner');
        if (state.error) {
            errEl.textContent = state.error;
            errEl.classList.add('visible');
        } else {
            errEl.textContent = '';
            errEl.classList.remove('visible');
        }

        const analysis = state.analysis || {};
        const structure = state.structure || {};
        const lat = getLattice(structure) || {};
        const formula = analysis.formula || structure.formula || '-';
        const sg = analysis.spaceGroup || structure.spaceGroup || '-';
        const atomCount = analysis.atomCount || scene.atoms.length;

        el('hud-formula').textContent = formula + ' · ' + sg + ' · ' + atomCount + ' 原子';

        const kvRows = [
            ['化学式', formula],
            ['空间群', sg],
            ['a (Å)', fmtNum(lat.a, 3)],
            ['b (Å)', fmtNum(lat.b, 3)],
            ['c (Å)', fmtNum(lat.c, 3)],
            ['α / β / γ', fmtNum(lat.alpha, 1) + ' / ' + fmtNum(lat.beta, 1) + ' / ' + fmtNum(lat.gamma, 1)],
            ['体积 (Å³)', fmtNum(analysis.volume != null ? analysis.volume : lat.volume, 2)],
            ['密度 (g/cm³)', fmtNum(analysis.densityGcm3 ?? analysis.density, 3)],
            ['显示原子数', String(scene.atoms.length)],
            ['化学键数', String(scene.bonds.length)]
        ];
        el('info-grid').innerHTML = kvRows.map(function (r) {
            return '<div class="kv-item"><span class="kv-label">' + esc(r[0]) + '</span><span class="kv-val">' + esc(r[1]) + '</span></div>';
        }).join('');

        // Sync boundary & bondFactor inputs
        const bnd = state.boundary || { xMin: -0.05, xMax: 1.05, yMin: -0.05, yMax: 1.05, zMin: -0.05, zMax: 1.05 };
        el('bnd-xmin').value = String(bnd.xMin);
        el('bnd-xmax').value = String(bnd.xMax);
        el('bnd-ymin').value = String(bnd.yMin);
        el('bnd-ymax').value = String(bnd.yMax);
        el('bnd-zmin').value = String(bnd.zMin);
        el('bnd-zmax').value = String(bnd.zMax);

        const bf = Number.isFinite(state.bondFactor) ? state.bondFactor : 1.15;
        el('inp-bond-factor').value = String(bf);
        el('lbl-bond-factor').textContent = bf.toFixed(2);

        renderGeometryPanel();
        renderBondStatsTable();
        renderPlanesList();
        renderXrdChart();
        renderRdfChart();
        renderEditTab();
    }

    function renderFallbackAtomList() {
        const listEl = el('fallback-atom-list');
        if (!listEl) return;
        const filterEl = el('inp-atom-filter');
        const q = filterEl ? String(filterEl.value || '').trim().toLowerCase() : '';
        const filtered = q
            ? scene.atoms.filter(function (a) {
                return a.label.toLowerCase().includes(q) ||
                    a.element.toLowerCase().includes(q) ||
                    String(a.index) === q;
            })
            : scene.atoms;

        if (filtered.length === 0) {
            listEl.innerHTML = '<div class="empty-note">无匹配原子</div>';
        } else {
            listEl.innerHTML = filtered.slice(0, 60).map(function (a) {
                const selPos = selectedIndices.indexOf(a.index);
                const isSel = selPos >= 0;
                const occBadge = occludedAtomIndices[a.index]
                    ? '<span class="badge-pill">被遮挡</span>'
                    : '';
                const selBadge = isSel
                    ? '<span class="badge-pill">#' + (selPos + 1) + '</span>'
                    : '';
                return '<div class="atom-pick-row' + (isSel ? ' selected' : '') + '">' +
                    '<span><strong>' + esc(a.label) + '</strong> (' + esc(a.element) + ' #' + esc(a.index) + ') ' +
                    occBadge + ' ' + selBadge + '</span>' +
                    '<button class="btn" data-pick-atom="' + esc(a.index) + '">' + (isSel ? '取消' : '选择') + '</button>' +
                    '</div>';
            }).join('');
        }

        const occSec = el('geom-occluded-section');
        const occEl = el('geom-occluded');
        if (occSec && occEl) {
            if (lastPickCandidates.length > 1) {
                occSec.style.display = 'block';
                occEl.innerHTML = lastPickCandidates.map(function (c, idx) {
                    const atom = scene.atoms.find(function (a) { return a.index === c.index; });
                    const lbl = atom ? (atom.label + ' (' + atom.element + ')') : ('#' + c.index);
                    const selPos = selectedIndices.indexOf(c.index);
                    return '<div class="atom-pick-row' + (selPos >= 0 ? ' selected' : '') + '">' +
                        '<span>' + esc(lbl) + ' · z=' + fmtNum(c.z, 2) +
                        (idx === 0 ? ' <span class="badge-pill">前景</span>' : ' <span class="badge-pill">后方被遮挡</span>') +
                        '</span>' +
                        '<button class="btn" data-pick-atom="' + esc(c.index) + '">' + (selPos >= 0 ? '取消' : '选取') + '</button>' +
                        '</div>';
                }).join('');
            } else {
                occSec.style.display = 'none';
                occEl.innerHTML = '';
            }
        }
    }

    function renderGeometryPanel() {
        const hudSel = el('hud-selection');
        const box = el('geom-active');

        if (!activeMeasurement || selectedIndices.length === 0) {
            hudSel.style.display = 'none';
            box.innerHTML = '<div class="empty-note">在左侧 3D 视口点击 1-4 个原子进行坐标、键长、键角或二面角测量。</div>';
        } else {
            hudSel.style.display = 'inline-flex';
            hudSel.textContent = activeMeasurement.summary || ('已选 ' + selectedIndices.length + ' 个原子');

            const m = activeMeasurement;
            let html = '';
            if (m.kind === 'atom' || selectedIndices.length === 1) {
                const a = m.atom || scene.atoms.find(function (x) { return x.index === selectedIndices[0]; });
                if (a) {
                    const pos = a.pos || [a.x || 0, a.y || 0, a.z || 0];
                    html += '<div class="kv-grid">';
                    html += '<div class="kv-item"><span class="kv-label">原子</span><span class="kv-val">' + esc(a.label + ' (' + a.element + ')') + '</span></div>';
                    html += '<div class="kv-item"><span class="kv-label">索引</span><span class="kv-val">#' + esc(a.index) + '</span></div>';
                    html += '<div class="kv-item"><span class="kv-label">分数坐标</span><span class="kv-val">' + fmtNum(a.u, 3) + ', ' + fmtNum(a.v, 3) + ', ' + fmtNum(a.w, 3) + '</span></div>';
                    html += '<div class="kv-item"><span class="kv-label">笛卡尔 (Å)</span><span class="kv-val">' + fmtNum(pos[0], 3) + ', ' + fmtNum(pos[1], 3) + ', ' + fmtNum(pos[2], 3) + '</span></div>';
                    html += '</div>';
                    if (Array.isArray(m.neighbors) && m.neighbors.length > 0) {
                        html += '<div style="margin-top:6px;font-size:10px;color:var(--muted);">最近邻原子</div>';
                        html += '<table class="table"><thead><tr><th>原子</th><th>元素</th><th>距离 (Å)</th></tr></thead><tbody>';
                        html += m.neighbors.slice(0, 6).map(function (nb) {
                            return '<tr><td>' + esc(nb.label) + '</td><td>' + esc(nb.element) + '</td><td>' + fmtNum(nb.distance, 3) + '</td></tr>';
                        }).join('');
                        html += '</tbody></table>';
                    }
                }
            } else if (m.kind === 'distance' || selectedIndices.length === 2) {
                const dDir = m.directDistance != null ? m.directDistance : m.value;
                const dPbc = m.pbcDistance != null ? m.pbcDistance : dDir;
                html += '<div class="kv-grid">';
                html += '<div class="kv-item"><span class="kv-label">直接距离</span><span class="kv-val">' + (m.degenerate ? '-' : fmtNum(dDir, 4) + ' Å') + '</span></div>';
                html += '<div class="kv-item"><span class="kv-label">PBC MIC 键长</span><span class="kv-val">' + (m.degenerate ? '-' : fmtNum(dPbc, 4) + ' Å') + '</span></div>';
                html += '</div>';
            } else if (m.kind === 'angle' || selectedIndices.length === 3) {
                const ang = m.angleDeg != null ? m.angleDeg : m.value;
                html += '<div class="kv-item"><span class="kv-label">键角 (1-2-3)</span><span class="kv-val">' + (ang == null ? '-' : fmtNum(ang, 2) + '°') + '</span></div>';
            } else {
                const dih = m.dihedralDeg != null ? m.dihedralDeg : m.value;
                html += '<div class="kv-item"><span class="kv-label">二面角 (1-2-3-4)</span><span class="kv-val">' + (m.degenerate || dih == null ? '-' : fmtNum(dih, 2) + '°') + '</span></div>';
            }
            if (m.degenerate && m.prompt) {
                html += '<div class="degenerate-banner" id="geom-degenerate-prompt">' + esc(m.prompt) + '</div>';
            } else if (m.prompt) {
                html += '<div class="prompt-banner" id="geom-status-prompt">' + esc(m.prompt) + '</div>';
            }
            box.innerHTML = html;
        }

        renderFallbackAtomList();

        // Render log
        const logEl = el('geom-log');
        if (measurementLog.length === 0) {
            logEl.innerHTML = '<div class="empty-note">暂无测量记录</div>';
        } else {
            logEl.innerHTML = measurementLog.map(function (item) {
                const text = typeof item === 'string' ? item : item.text;
                return '<div class="log-item">' + esc(text) + '</div>';
            }).join('');
        }
    }

    function renderBondStatsTable() {
        const tbody = el('bond-stats-body');
        const stats = state.analysis && Array.isArray(state.analysis.bondStats) ? state.analysis.bondStats : [];
        if (stats.length === 0) {
            tbody.innerHTML = '<tr><td colspan="3" class="empty-note">暂无成键统计数据</td></tr>';
            return;
        }
        tbody.innerHTML = stats.map(function (s) {
            const avg = s.avg != null ? s.avg : s.mean;
            return '<tr><td>' + esc(s.pair) + '</td><td>' + esc(s.count) + '</td><td>' +
                fmtNum(s.min, 3) + ' / ' + fmtNum(avg, 3) + ' / ' + fmtNum(s.max, 3) + '</td></tr>';
        }).join('');
    }

    function renderPlanesList() {
        const container = el('planes-list');
        if (scene.planes.length === 0) {
            container.innerHTML = '<div class="empty-note">尚未添加晶面</div>';
            return;
        }
        container.innerHTML = scene.planes.map(function (pl, idx) {
            const dStr = Number.isFinite(pl.dSpacing) ? ('d = ' + pl.dSpacing.toFixed(3) + ' Å') : ('offset ' + pl.dOffset);
            return '<div class="plane-item">' +
                '<span><span class="swatch" style="background:' + esc(pl.color) + '"></span>(' +
                esc(pl.h) + ' ' + esc(pl.k) + ' ' + esc(pl.l) + ') · ' + esc(dStr) + '</span>' +
                '<button class="btn btn-icon" data-del-plane="' + idx + '" title="删除晶面">${ICONS.trash}</button>' +
                '</div>';
        }).join('');
    }

    function renderXrdChart() {
        const svg = el('xrd-svg');
        const tbody = el('xrd-table-body');
        const rawXrd = state.analysis?.xrdPeaks ?? state.analysis?.xrd;
        const peaks = Array.isArray(rawXrd) ? rawXrd : (rawXrd && Array.isArray(rawXrd.peaks) ? rawXrd.peaks : []);

        if (peaks.length === 0) {
            svg.innerHTML = '<text x="160" y="72" text-anchor="middle" fill="var(--muted)" font-size="11">暂无 XRD 模拟数据</text>';
            tbody.innerHTML = '<tr><td colspan="4" class="empty-note">暂无 XRD 峰数据</td></tr>';
            return;
        }

        const minT = 10, maxT = 80;
        const padL = 28, padR = 10, padT = 10, padB = 22;
        const plotW = 320 - padL - padR;
        const plotH = 140 - padT - padB;
        let maxI = 0;
        for (let i = 0; i < peaks.length; i++) {
            if (peaks[i].intensity > maxI) maxI = peaks[i].intensity;
        }
        if (maxI <= 0) maxI = 100;

        let out = '';
        // Axes
        out += '<line x1="' + padL + '" y1="' + (padT + plotH) + '" x2="' + (padL + plotW) + '" y2="' + (padT + plotH) + '" stroke="var(--border)" stroke-width="1"/>';
        out += '<line x1="' + padL + '" y1="' + padT + '" x2="' + padL + '" y2="' + (padT + plotH) + '" stroke="var(--border)" stroke-width="1"/>';
        for (let t = 10; t <= 80; t += 10) {
            const x = padL + ((t - minT) / (maxT - minT)) * plotW;
            out += '<line x1="' + x.toFixed(1) + '" y1="' + (padT + plotH) + '" x2="' + x.toFixed(1) + '" y2="' + (padT + plotH + 4) + '" stroke="var(--muted)" stroke-width="1"/>';
            out += '<text x="' + x.toFixed(1) + '" y="' + (padT + plotH + 15) + '" text-anchor="middle" fill="var(--muted)" font-size="9">' + t + '</text>';
        }
        out += '<text x="8" y="' + (padT + plotH * 0.5) + '" text-anchor="middle" fill="var(--muted)" font-size="9" transform="rotate(-90 8 ' + (padT + plotH * 0.5) + ')">I%</text>';

        for (let i = 0; i < peaks.length; i++) {
            const pk = peaks[i];
            if (pk.twoTheta < minT || pk.twoTheta > maxT) continue;
            const x = padL + ((pk.twoTheta - minT) / (maxT - minT)) * plotW;
            const normI = (pk.intensity / maxI) * 100;
            const y = padT + plotH - (normI / 100) * plotH;
            const hklStr = Array.isArray(pk.hkl) ? ('(' + pk.hkl.join(' ') + ')') : String(pk.hkl || '');
            const info = hklStr + ' | 2θ=' + pk.twoTheta.toFixed(2) + '° | d=' + fmtNum(pk.dSpacing, 3) + 'Å | I=' + normI.toFixed(1) + '%';
            out += '<line class="xrd-stick" data-info="' + esc(info) + '" x1="' + x.toFixed(1) + '" y1="' + (padT + plotH) + '" x2="' + x.toFixed(1) + '" y2="' + y.toFixed(1) + '" stroke="#38bdf8" stroke-width="2"/>';
        }
        svg.innerHTML = out;

        // Top 15 peaks table sorted by intensity desc
        const top15 = peaks.slice().sort(function (a, b) { return b.intensity - a.intensity; }).slice(0, 15);
        tbody.innerHTML = top15.map(function (pk) {
            const hklStr = Array.isArray(pk.hkl) ? ('(' + pk.hkl.join(' ') + ')') : String(pk.hkl || '');
            const normI = (pk.intensity / maxI) * 100;
            return '<tr><td>' + esc(hklStr) + '</td><td>' + fmtNum(pk.twoTheta, 2) + '</td><td>' + fmtNum(pk.dSpacing, 3) + '</td><td>' + normI.toFixed(1) + '</td></tr>';
        }).join('');
    }

    function renderRdfChart() {
        const svg = el('rdf-svg');
        const rawRdf = state.analysis ? state.analysis.rdf : null;
        let pts = [];
        if (Array.isArray(rawRdf)) {
            pts = rawRdf;
        } else if (rawRdf && Array.isArray(rawRdf.points)) {
            pts = rawRdf.points;
        } else if (rawRdf && Array.isArray(rawRdf.r) && Array.isArray(rawRdf.g)) {
            const len = Math.min(rawRdf.r.length, rawRdf.g.length);
            for (let i = 0; i < len; i++) pts.push({ r: rawRdf.r[i], g: rawRdf.g[i] });
        }

        if (pts.length < 2) {
            svg.innerHTML = '<text x="160" y="62" text-anchor="middle" fill="var(--muted)" font-size="11">暂无 RDF 曲线数据</text>';
            return;
        }

        const padL = 28, padR = 10, padT = 10, padB = 20;
        const plotW = 320 - padL - padR;
        const plotH = 120 - padT - padB;
        const maxR = pts[pts.length - 1].r || 8;
        let maxG = 0;
        for (let i = 0; i < pts.length; i++) if (pts[i].g > maxG) maxG = pts[i].g;
        if (maxG <= 0) maxG = 1;

        let pathD = '';
        for (let i = 0; i < pts.length; i++) {
            const x = padL + (pts[i].r / maxR) * plotW;
            const y = padT + plotH - (pts[i].g / maxG) * plotH;
            pathD += (i === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1) + ' ';
        }

        let out = '';
        out += '<line x1="' + padL + '" y1="' + (padT + plotH) + '" x2="' + (padL + plotW) + '" y2="' + (padT + plotH) + '" stroke="var(--border)" stroke-width="1"/>';
        out += '<line x1="' + padL + '" y1="' + padT + '" x2="' + padL + '" y2="' + (padT + plotH) + '" stroke="var(--border)" stroke-width="1"/>';
        for (let rTick = 0; rTick <= Math.floor(maxR); rTick += Math.max(1, Math.round(maxR / 5))) {
            const x = padL + (rTick / maxR) * plotW;
            out += '<text x="' + x.toFixed(1) + '" y="' + (padT + plotH + 14) + '" text-anchor="middle" fill="var(--muted)" font-size="9">' + rTick + 'Å</text>';
        }
        out += '<path d="' + pathD + '" fill="none" stroke="#10b981" stroke-width="1.6"/>';
        svg.innerHTML = out;
    }

    function renderEditTab() {
        const structure = state.structure || {};
        const lat = getLattice(structure) || {};
        el('ed-sg').value = structure.spaceGroup || '';
        el('ed-a').value = lat.a != null ? String(lat.a) : '';
        el('ed-b').value = lat.b != null ? String(lat.b) : '';
        el('ed-c').value = lat.c != null ? String(lat.c) : '';
        el('ed-alpha').value = lat.alpha != null ? String(lat.alpha) : '90';
        el('ed-beta').value = lat.beta != null ? String(lat.beta) : '90';
        el('ed-gamma').value = lat.gamma != null ? String(lat.gamma) : '90';

        const sites = getSites(structure);
        const tbody = el('edit-atoms-body');
        tbody.innerHTML = sites.map(function (s, idx) {
            return '<tr data-row="' + idx + '">' +
                '<td><input type="text" class="ed-elem" value="' + esc(s.element || 'C') + '" /></td>' +
                '<td><input type="text" class="ed-label" value="' + esc(s.label || '') + '" /></td>' +
                '<td><input type="number" step="0.001" class="ed-u" value="' + esc(Number(s.u || 0).toFixed(4)) + '" /></td>' +
                '<td><input type="number" step="0.001" class="ed-v" value="' + esc(Number(s.v || 0).toFixed(4)) + '" /></td>' +
                '<td><input type="number" step="0.001" class="ed-w" value="' + esc(Number(s.w || 0).toFixed(4)) + '" /></td>' +
                '<td><button class="btn btn-icon" data-del-atom="' + idx + '" title="删除原子">${ICONS.trash}</button></td>' +
                '</tr>';
        }).join('');
    }

    function collectEditedStructure() {
        const base = state.structure ? JSON.parse(JSON.stringify(state.structure)) : {};
        const lat = {
            a: parseFloat(el('ed-a').value) || 5.0,
            b: parseFloat(el('ed-b').value) || 5.0,
            c: parseFloat(el('ed-c').value) || 5.0,
            alpha: parseFloat(el('ed-alpha').value) || 90,
            beta: parseFloat(el('ed-beta').value) || 90,
            gamma: parseFloat(el('ed-gamma').value) || 90
        };
        const rows = Array.from(el('edit-atoms-body').querySelectorAll('tr'));
        const sites = rows.map(function (tr, idx) {
            const elem = normalizeElement(tr.querySelector('.ed-elem').value || 'C');
            const label = (tr.querySelector('.ed-label').value || '').trim() || (elem + (idx + 1));
            const u = parseFloat(tr.querySelector('.ed-u').value) || 0;
            const v = parseFloat(tr.querySelector('.ed-v').value) || 0;
            const w = parseFloat(tr.querySelector('.ed-w').value) || 0;
            return { element: elem, label: label, u: u, v: v, w: w };
        });

        base.spaceGroup = el('ed-sg').value.trim() || 'P1';
        base.lattice = lat;
        base.cell = lat;
        base.sites = sites;
        base.atoms = sites;
        return base;
    }

    function readBoundaryInputs() {
        return {
            xMin: parseFloat(el('bnd-xmin').value),
            xMax: parseFloat(el('bnd-xmax').value),
            yMin: parseFloat(el('bnd-ymin').value),
            yMax: parseFloat(el('bnd-ymax').value),
            zMin: parseFloat(el('bnd-zmin').value),
            zMax: parseFloat(el('bnd-zmax').value)
        };
    }

    function requestReanalyze(overrides) {
        const boundary = (overrides && overrides.boundary) || readBoundaryInputs();
        const bondFactor = (overrides && overrides.bondFactor != null)
            ? overrides.bondFactor
            : parseFloat(el('inp-bond-factor').value);
        const planes = (overrides && overrides.planes) || state.planes || [];
        const structure = (overrides && overrides.structure) || state.structure;
        if (!structure) return;
        vscode.postMessage({
            type: 'analyze',
            structure: structure,
            boundary: boundary,
            bondFactor: bondFactor,
            planes: planes
        });
    }

    // ---------- Event Binding ----------
    function bindEvents() {
        // Tabs
        document.querySelectorAll('.tab-btn').forEach(function (btn) {
            btn.addEventListener('click', function () {
                const target = btn.getAttribute('data-tab');
                document.querySelectorAll('.tab-btn').forEach(function (b) { b.classList.remove('active'); });
                document.querySelectorAll('.tab-body').forEach(function (t) { t.classList.remove('active'); });
                btn.classList.add('active');
                const pane = el('tab-' + target);
                if (pane) pane.classList.add('active');
            });
        });

        // View axes
        document.querySelectorAll('.btn-axis').forEach(function (btn) {
            btn.addEventListener('click', function () {
                alignViewToAxis(btn.getAttribute('data-axis'));
            });
        });
        el('btn-reset-view').addEventListener('click', setDefaultView);

        // Save & Export
        el('btn-save-file').addEventListener('click', function () {
            if (!state.canSave || !state.structure) return;
            vscode.postMessage({ type: 'saveFile', structure: state.structure });
        });
        el('btn-export').addEventListener('click', function () {
            if (!state.structure) return;
            vscode.postMessage({
                type: 'exportStructure',
                format: el('sel-export-fmt').value,
                structure: state.structure
            });
        });

        // Display Style
        el('style-buttons').addEventListener('click', function (ev) {
            const btn = ev.target.closest('button[data-style]');
            if (!btn) return;
            displayStyle = btn.getAttribute('data-style');
            el('style-buttons').querySelectorAll('button').forEach(function (b) { b.classList.remove('btn-active'); });
            btn.classList.add('btn-active');
            scheduleRender();
        });

        // Projection
        el('proj-buttons').addEventListener('click', function (ev) {
            const btn = ev.target.closest('button[data-proj]');
            if (!btn) return;
            projectionMode = btn.getAttribute('data-proj');
            el('proj-buttons').querySelectorAll('button').forEach(function (b) { b.classList.remove('btn-active'); });
            btn.classList.add('btn-active');
            scheduleRender();
        });

        // Toggles
        el('chk-unitcell').addEventListener('change', function () { showUnitCell = this.checked; scheduleRender(); });
        el('chk-labels').addEventListener('change', function () { showLabels = this.checked; scheduleRender(); });
        el('chk-poly-edges').addEventListener('change', function () { showPolyEdges = this.checked; scheduleRender(); });

        // Bond factor slider
        el('inp-bond-factor').addEventListener('input', function () {
            const val = parseFloat(this.value) || 1.15;
            el('lbl-bond-factor').textContent = val.toFixed(2);
            clearTimeout(bondSliderTimer);
            bondSliderTimer = setTimeout(function () {
                requestReanalyze({ bondFactor: val });
            }, 220);
        });

        // Boundary buttons
        el('btn-apply-boundary').addEventListener('click', function () {
            requestReanalyze({ boundary: readBoundaryInputs() });
        });
        el('btn-preset-std').addEventListener('click', function () {
            const b = { xMin: -0.05, xMax: 1.05, yMin: -0.05, yMax: 1.05, zMin: -0.05, zMax: 1.05 };
            requestReanalyze({ boundary: b });
        });
        el('btn-preset-222').addEventListener('click', function () {
            const b = { xMin: -0.05, xMax: 2.05, yMin: -0.05, yMax: 2.05, zMin: -0.05, zMax: 2.05 };
            requestReanalyze({ boundary: b });
        });

        // Supercell
        el('btn-supercell').addEventListener('click', function () {
            if (!state.structure) return;
            const na = Math.max(1, Math.min(5, parseInt(el('sc-na').value, 10) || 1));
            const nb = Math.max(1, Math.min(5, parseInt(el('sc-nb').value, 10) || 1));
            const nc = Math.max(1, Math.min(5, parseInt(el('sc-nc').value, 10) || 1));
            vscode.postMessage({
                type: 'supercell',
                structure: state.structure,
                na: na, nb: nb, nc: nc,
                boundary: readBoundaryInputs(),
                bondFactor: parseFloat(el('inp-bond-factor').value) || 1.15
            });
        });

        // Geometry clear & fallback atom picking
        el('btn-clear-sel').addEventListener('click', function () {
            selectedIndices = [];
            activeMeasurement = null;
            lastPickCandidates = [];
            renderGeometryPanel();
            scheduleRender();
        });
        el('btn-clear-log').addEventListener('click', function () {
            measurementLog = [];
            renderGeometryPanel();
        });
        if (el('inp-atom-filter')) {
            el('inp-atom-filter').addEventListener('input', renderFallbackAtomList);
        }
        const handleAtomPickClick = function (ev) {
            const btn = ev.target.closest('button[data-pick-atom]');
            if (!btn) return;
            const idx = parseInt(btn.getAttribute('data-pick-atom'), 10);
            if (Number.isInteger(idx)) onPickAtom(idx);
        };
        if (el('fallback-atom-list')) el('fallback-atom-list').addEventListener('click', handleAtomPickClick);
        if (el('geom-occluded')) el('geom-occluded').addEventListener('click', handleAtomPickClick);

        // Planes
        el('btn-add-plane').addEventListener('click', function () {
            const h = parseInt(el('pl-h').value, 10) || 0;
            const k = parseInt(el('pl-k').value, 10) || 0;
            const l = parseInt(el('pl-l').value, 10) || 0;
            const dOffset = parseFloat(el('pl-d').value);
            if (h === 0 && k === 0 && l === 0) return;
            const next = (state.planes || []).concat([{
                h: h, k: k, l: l,
                dOffset: Number.isFinite(dOffset) ? dOffset : 1.0,
                color: PLANE_PALETTE[(state.planes || []).length % PLANE_PALETTE.length]
            }]);
            state.planes = next;
            requestReanalyze({ planes: next });
        });
        el('planes-list').addEventListener('click', function (ev) {
            const btn = ev.target.closest('button[data-del-plane]');
            if (!btn) return;
            const idx = parseInt(btn.getAttribute('data-del-plane'), 10);
            const next = (state.planes || []).filter(function (_, i) { return i !== idx; });
            state.planes = next;
            requestReanalyze({ planes: next });
        });

        // XRD hover tooltip
        el('xrd-svg').addEventListener('mouseover', function (ev) {
            const target = ev.target;
            if (target && target.classList && target.classList.contains('xrd-stick')) {
                el('xrd-tooltip').textContent = target.getAttribute('data-info') || '';
            }
        });

        // Edit Tab
        el('btn-add-atom').addEventListener('click', function () {
            const tbody = el('edit-atoms-body');
            const idx = tbody.querySelectorAll('tr').length;
            const tr = document.createElement('tr');
            tr.setAttribute('data-row', String(idx));
            tr.innerHTML =
                '<td><input type="text" class="ed-elem" value="O" /></td>' +
                '<td><input type="text" class="ed-label" value="O' + (idx + 1) + '" /></td>' +
                '<td><input type="number" step="0.001" class="ed-u" value="0.5000" /></td>' +
                '<td><input type="number" step="0.001" class="ed-v" value="0.5000" /></td>' +
                '<td><input type="number" step="0.001" class="ed-w" value="0.5000" /></td>' +
                '<td><button class="btn btn-icon" data-del-atom="' + idx + '" title="删除原子">${ICONS.trash}</button></td>';
            tbody.appendChild(tr);
        });
        el('edit-atoms-body').addEventListener('click', function (ev) {
            const btn = ev.target.closest('button[data-del-atom]');
            if (!btn) return;
            const tr = btn.closest('tr');
            if (tr) tr.remove();
        });
        el('btn-apply-edit').addEventListener('click', function () {
            const updated = collectEditedStructure();
            state.structure = updated;
            requestReanalyze({ structure: updated });
        });

        // Canvas interaction
        canvas.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
        canvas.addEventListener('mousedown', function (ev) {
            dragStartX = ev.clientX;
            dragStartY = ev.clientY;
            lastMouseX = ev.clientX;
            lastMouseY = ev.clientY;
            dragMoved = false;
            dragMode = (ev.button === 2 || ev.shiftKey) ? 'pan' : 'rotate';
            canvas.classList.add('dragging');
        });
        window.addEventListener('mousemove', function (ev) {
            if (!dragMode) return;
            const dx = ev.clientX - lastMouseX;
            const dy = ev.clientY - lastMouseY;
            lastMouseX = ev.clientX;
            lastMouseY = ev.clientY;
            if (Math.hypot(ev.clientX - dragStartX, ev.clientY - dragStartY) > 3) {
                dragMoved = true;
            }
            if (dragMode === 'rotate') {
                rot = matMul(rotX(dy * 0.008), matMul(rotY(dx * 0.008), rot));
            } else if (dragMode === 'pan') {
                panX += dx;
                panY += dy;
            }
            scheduleRender();
        });
        window.addEventListener('mouseup', function (ev) {
            if (!dragMode) return;
            const wasClick = !dragMoved && dragMode === 'rotate';
            dragMode = null;
            canvas.classList.remove('dragging');
            if (wasClick) {
                const rect = canvas.getBoundingClientRect();
                const mx = ev.clientX - rect.left;
                const my = ev.clientY - rect.top;
                const hits = [];
                for (let i = 0; i < projectedAtomHitList.length; i++) {
                    const a = projectedAtomHitList[i];
                    if (Math.hypot(mx - a.sx, my - a.sy) <= a.r) {
                        hits.push(a);
                    }
                }
                lastPickCandidates = hits;
                if (hits.length > 0) {
                    onPickAtom(hits[0].index);
                } else {
                    selectedIndices = [];
                    activeMeasurement = null;
                    renderGeometryPanel();
                    scheduleRender();
                }
            }
        });
        canvas.addEventListener('wheel', function (ev) {
            ev.preventDefault();
            const factor = ev.deltaY < 0 ? 1.1 : 0.91;
            zoom = Math.max(0.25, Math.min(8.0, zoom * factor));
            scheduleRender();
        }, { passive: false });

        window.addEventListener('resize', scheduleRender);

        // Extension host messages
        window.addEventListener('message', function (ev) {
            const msg = ev.data;
            if (!msg || typeof msg !== 'object') return;
            if (msg.type === 'state' && msg.state) {
                state = msg.state;
                selectedIndices = [];
                activeMeasurement = null;
                lastPickCandidates = [];
                rebuildScene();
                renderAllPanels();
                scheduleRender();
            } else if (msg.type === 'measurement' && msg.measurement) {
                activeMeasurement = msg.measurement;
                recordMeasurementLogEntry(activeMeasurement);
                renderGeometryPanel();
                scheduleRender();
            } else if (msg.type === 'error' && msg.message) {
                state.error = msg.message;
                renderAllPanels();
            }
        });
    }

    function boot() {
        canvas = el('crystal-canvas');
        ctx = canvas ? canvas.getContext('2d') : null;
        bindEvents();
        rebuildScene();
        renderAllPanels();
        scheduleRender();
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
