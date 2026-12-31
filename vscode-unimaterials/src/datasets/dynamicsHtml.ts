/**
 * 独立动力学模拟视图 HTML 生成（无 vscode 依赖，可独立打包验证）
 *
 * GraphDataset 专属 physics 模拟引擎（graphPhysics 移植）：
 * 1. 通用短程排斥（R=26, F=1.4）+ 弱向心（0.0015）+ 阻尼 0.86 + 限速 + 墙钟退火（8s→4s）
 * 2. 背景力矩阵（bgMatrix 行受列施 · 非对称 i←j，力程 bgRadius，均匀网格 3×3 邻域枚举）
 * 3. 沿边力学定律（linkStrength -1..1 弹簧 · linkRadius 20..400 平衡半径 ·
 *    directed/accelSplit：from 得 F·split，to 得 F·(1-split)；无向边对称 0.5/0.5）
 * 4. 交互：s 吸引子 / S 排斥子 · 拖拽 sink 或直接拖节点 · Space 暂停 · R 重热 ·
 *    Del 删 sink · Esc 取消 · 图例 typeFilter/高亮 · hover/选中 tooltip（label/类型/props）
 *
 * 可折叠「动力学参数设置」抽屉：节点类型配色 + 背景力矩阵 + 背景力程 +
 * 边类型力学定律（linkStrength/linkRadius/directed/accelSplit）——
 * 改动实时作用于运行中的模拟（零重载），⌘S/Ctrl+S 经 dynamics-save 落库。
 */

export function buildDynamicsHtml(nonce: string): string {
    const csp = [
        "default-src 'none'",
        "style-src 'unsafe-inline'",
        `script-src 'nonce-${nonce}'`,
    ].join('; ')

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>
  :root { color-scheme: light dark; --accent: #3b82f6; }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0; display: flex; flex-direction: column;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
    overflow: hidden;
  }
  button { font-family: inherit; }
  .header {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    padding: 8px 16px; flex: none;
    border-bottom: 1px solid var(--vscode-widget-border, rgba(128,128,128,.2));
  }
  .header .badge {
    font-size: 11px; letter-spacing: .04em;
    color: var(--vscode-descriptionForeground);
    white-space: nowrap;
  }
  #title { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 40%; }
  #status { font-size: 12px; color: var(--vscode-descriptionForeground); margin-left: auto; white-space: nowrap; }
  #status.error { color: var(--vscode-errorForeground); opacity: 1; }
  button.act {
    padding: 4px 12px; border-radius: 4px; cursor: pointer;
    color: var(--vscode-button-foreground);
    background: var(--vscode-button-background);
    border: none; font-size: 12px; white-space: nowrap;
  }
  button.act:hover { background: var(--vscode-button-hoverBackground); }
  button.act.secondary {
    color: var(--vscode-button-secondaryForeground);
    background: var(--vscode-button-secondaryBackground);
  }
  button.act.secondary:hover { background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-secondaryBackground)); }
  button.act:disabled { opacity: .55; cursor: wait; }
  #bannerSlot { flex: none; }
  .banner {
    display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
    padding: 8px 10px; margin: 8px 12px 0; border-radius: 5px; font-size: 12px;
    background: var(--vscode-editorWidget-background);
    border: 1px solid var(--vscode-editorWidget-border, var(--vscode-widget-border, rgba(128,128,128,.4)));
  }
  .banner button { padding: 3px 10px; }

  .main { flex: 1; display: flex; min-height: 0; }
  .stage { flex: 1; position: relative; min-width: 0; outline: none; }
  canvas.sim { display: block; width: 100%; height: 100%; outline: none; }
  canvas.sim:focus { box-shadow: inset 0 0 0 2px var(--accent); }
  .sim-head {
    position: absolute; top: 0; left: 0; right: 0;
    display: flex; align-items: center; gap: 8px;
    padding: 4px 8px; font-size: 10px;
    color: var(--vscode-descriptionForeground); pointer-events: none;
  }
  .sim-badge {
    pointer-events: auto; cursor: pointer;
    border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.4));
    background: var(--vscode-editorWidget-background, rgba(128,128,128,.15));
    border-radius: 8px; padding: 0 6px; font-size: 10px;
    color: var(--vscode-foreground);
  }
  .sim-badge:hover { border-color: var(--accent); color: var(--accent); }
  .sim-warn {
    position: absolute; top: 26px; left: 8px; right: 8px;
    font-size: 11px; color: var(--vscode-editorWarning-foreground, #b45309);
    border-radius: 4px; padding: 4px 8px; pointer-events: none;
    background: var(--vscode-inputValidation-warningBackground, rgba(245, 158, 11, .12));
  }
  .sim-empty {
    position: absolute; inset: 0;
    display: flex; align-items: center; justify-content: center;
    color: var(--vscode-descriptionForeground); font-size: 13px;
    text-align: center; padding: 0 32px; line-height: 1.8; pointer-events: none;
  }
  .legend {
    position: absolute; left: 0; right: 0; bottom: 0;
    display: flex; align-items: center; gap: 4px; flex-wrap: wrap;
    padding: 4px 6px; font-size: 10px;
  }
  .chip {
    display: inline-flex; align-items: center; gap: 4px;
    border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.35));
    background: var(--vscode-editorWidget-background, rgba(128,128,128,.12));
    border-radius: 8px; padding: 1px 7px; font-size: 10px; max-width: 190px;
    color: var(--vscode-foreground);
  }
  .chip-name {
    display: inline-flex; align-items: center; gap: 4px;
    border: none; background: transparent; padding: 0;
    font-size: 10px; color: inherit; cursor: pointer;
    overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  }
  .chip.on {
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    border-color: var(--accent);
  }
  .chip.on .chip-name { color: var(--accent); font-weight: 600; }
  .chip-count { font-size: 9px; color: var(--vscode-descriptionForeground); font-variant-numeric: tabular-nums; }
  .dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex: none; }
  .legend-hint { color: var(--vscode-descriptionForeground); opacity: .85; margin-left: auto; white-space: nowrap; cursor: help; }

  /* ---------- 可折叠参数抽屉 ---------- */
  aside.drawer {
    flex: none; width: 316px; overflow-y: auto; overflow-x: hidden;
    border-left: 1px solid var(--vscode-widget-border, rgba(128,128,128,.3));
    padding: 12px 16px 24px; display: flex; flex-direction: column; gap: 16px;
  }
  aside.drawer.collapsed { display: none; }
  .sec { display: flex; flex-direction: column; gap: 5px; }
  .sec-title {
    font-size: 11px; font-weight: 600; letter-spacing: .04em;
    text-transform: uppercase; color: var(--vscode-descriptionForeground);
  }
  .prow { display: flex; align-items: center; gap: 6px; font-size: 12px; min-width: 0; }
  .prow label { font-size: 11px; color: var(--vscode-descriptionForeground); white-space: nowrap; display: inline-flex; align-items: center; gap: 4px; }
  .prow input[type="text"] { flex: 1; min-width: 0; }
  .prow input[type="number"] { width: 72px; }
  .prow input[type="color"] { width: 32px; height: 24px; padding: 1px 2px; border-radius: 5px; cursor: pointer; border: 1px solid var(--vscode-input-border, rgba(128,128,128,.4)); background: var(--vscode-input-background); }
  .prow .pname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
  input[type="text"], input[type="number"] {
    border: 1px solid var(--vscode-input-border, rgba(128,128,128,.4));
    border-radius: 5px; background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    padding: 4px 7px; font-size: 12px; outline: none; font-family: inherit;
  }
  input[type="text"]:focus, input[type="number"]:focus { border-color: var(--accent); }
  .law { display: flex; flex-direction: column; gap: 4px; padding: 8px; border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.22)); border-radius: 6px; }
  .law-title { font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hint { font-size: 11px; color: var(--vscode-descriptionForeground); line-height: 1.6; }
  .matrix-wrap { overflow-x: auto; }
  .matrix { border-collapse: collapse; font-size: 11px; }
  .matrix th { padding: 3px 6px; font-weight: 600; color: var(--vscode-descriptionForeground); white-space: nowrap; text-align: center; }
  .matrix td { border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.3)); padding: 0; }
  .matrix input { width: 46px; border: none; background: transparent; text-align: center; padding: 4px 1px; font-size: 11px; color: var(--vscode-input-foreground); outline: none; font-family: inherit; }
  .matrix input:focus { background: color-mix(in srgb, var(--accent) 12%, transparent); box-shadow: inset 0 0 0 2px var(--accent); }
  .gv-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 3px; vertical-align: middle; }
</style>
</head>
<body>
<div class="header">
  <span class="badge">动力学模拟</span>
  <span id="title">…</span>
  <span id="status"></span>
  <button id="autoSyncToggle" class="act secondary" title="切换本视图的自动同步（全局默认 unistorage.autoSync）">自动同步: 开</button>
  <button id="drawerBtn" class="act secondary" title="展开 / 折叠动力学参数设置">参数</button>
  <button id="reloadBtn" class="act secondary" title="丢弃未保存更改，重新拉取远端版本">重载</button>
  <button id="saveBtn" class="act" title="保存动力学参数 (⌘S / Ctrl+S)">保存</button>
</div>
<div id="bannerSlot"></div>
<div class="main">
  <div class="stage" id="stage">
    <canvas class="sim" id="canvas" tabindex="0"></canvas>
    <div class="sim-head">
      <span class="sim-badge" id="runBadge" title="暂停（Space）">运行</span>
      <span id="metaEl"></span>
    </div>
    <div class="sim-warn" id="warnEl" style="display:none"></div>
    <div class="sim-empty" id="emptyEl" style="display:none"></div>
    <div class="legend" id="legend"></div>
  </div>
  <aside class="drawer" id="drawer"></aside>
</div>
<script nonce="${nonce}">
(function () {
  'use strict';
  var vscode = acquireVsCodeApi();

  var MAX_NODES = 2000;
  var SINK_STRENGTH = 0.5;
  var SINK_RADIUS = 120;
  var REP_R = 26, REP_F = 1.4;
  var EDGE_F = 0.6;
  var NODE_R = 6;

  var stage = document.getElementById('stage');
  var canvas = document.getElementById('canvas');
  var drawer = document.getElementById('drawer');
  var drawerBtn = document.getElementById('drawerBtn');
  var titleEl = document.getElementById('title');
  var statusEl = document.getElementById('status');
  var bannerSlot = document.getElementById('bannerSlot');
  var runBadge = document.getElementById('runBadge');
  var metaEl = document.getElementById('metaEl');
  var warnEl = document.getElementById('warnEl');
  var emptyEl = document.getElementById('emptyEl');
  var legend = document.getElementById('legend');

  var data = null;
  var g = null;
  var dirty = false;
  var saving = false;

  // ---- 实时自动同步（Auto-Sync）状态 ----
  var editSeq = 0;         // 本地编辑序号（每次变更 +1）
  var inFlightSeq = 0;     // 已发出 dynamics-save 的序号（在途）
  var syncedSeq = 0;       // 已被远端确认的序号
  var autoSyncEnabled = true;
  var autoSyncDelayMs = 500;
  var autoSyncTimer = null;
  var retryTimer = null;

  var autoSyncToggle = document.getElementById('autoSyncToggle');

  function post(msg) { vscode.postMessage(msg); }
  function setStatus(text, isError) {
    statusEl.textContent = text || '';
    statusEl.className = isError ? 'error' : '';
  }
  function setDirty(v) {
    if (v === true) { markEdited(); return; }
    if (dirty === v) return;
    dirty = v;
    if (!v) post({ type: 'dirty', value: false });
  }
  /** 任何参数变更：editSeq++ → 置脏上报 → 防抖调度自动同步 */
  function markEdited() {
    editSeq++;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    if (!dirty) {
      dirty = true;
      post({ type: 'dirty', value: true });
    }
    setStatus(autoSyncEnabled ? '● 参数待自动同步' : '● 参数未保存', false);
    if (autoSyncEnabled) scheduleAutoSync(autoSyncDelayMs);
  }
  function clampAutoSyncDelay(v) {
    var n = Number(v);
    if (!isFinite(n)) n = 500;
    return Math.max(150, Math.min(10000, n));
  }
  function renderAutoSyncToggle() {
    if (!autoSyncToggle) return;
    autoSyncToggle.textContent = autoSyncEnabled ? '自动同步: 开' : '自动同步: 关';
  }
  if (autoSyncToggle) {
    autoSyncToggle.addEventListener('click', function () {
      autoSyncEnabled = !autoSyncEnabled;
      renderAutoSyncToggle();
      if (!autoSyncEnabled) {
        if (autoSyncTimer) { clearTimeout(autoSyncTimer); autoSyncTimer = null; }
      } else if (dirty && !saving && !autoSyncTimer) {
        scheduleAutoSync(50);
      }
    });
  }
  function resetSyncState() {
    editSeq = 0;
    inFlightSeq = 0;
    syncedSeq = 0;
    if (autoSyncTimer) { clearTimeout(autoSyncTimer); autoSyncTimer = null; }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  }
  function scheduleAutoSync(delay) {
    if (!autoSyncEnabled) return;
    if (autoSyncTimer) clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(function () {
      autoSyncTimer = null;
      doSave(true);
    }, delay);
  }
  function flushAutoSync() {
    if (!dirty || saving || !autoSyncEnabled) return;
    if (autoSyncTimer) { clearTimeout(autoSyncTimer); autoSyncTimer = null; }
    doSave(true);
  }
  window.addEventListener('blur', flushAutoSync);
  window.addEventListener('pagehide', flushAutoSync);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) flushAutoSync();
  });
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function isArray(x) { return Object.prototype.toString.call(x) === '[object Array]'; }
  function uid() { return 'd' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); }

  // ================= 模型规范化 =================

  var PALETTE = ['#ef4444', '#0f766e', '#f59e0b', '#1d4ed8', '#10b981', '#a21caf', '#84cc16', '#e11d48', '#14b8a6', '#b45309', '#8b5cf6', '#166534', '#f97316', '#0e7490', '#ec4899', '#4d7c0f'];

  function hexToHsl(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
    if (!m) return null;
    var v = parseInt(m[1], 16);
    var r = ((v >> 16) & 255) / 255, gr = ((v >> 8) & 255) / 255, b = (v & 255) / 255;
    var max = Math.max(r, gr, b), min = Math.min(r, gr, b);
    var l = (max + min) / 2, d = max - min;
    if (d === 0) return { h: 0, s: 0, l: l };
    var s = d / (1 - Math.abs(2 * l - 1));
    var h;
    if (max === r) h = 60 * (((gr - b) / d) % 6);
    else if (max === gr) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - gr) / d + 4);
    if (h < 0) h += 360;
    return { h: h, s: s, l: l };
  }
  function colorDistance(a, b) {
    var ca = hexToHsl(a), cb = hexToHsl(b);
    if (!ca || !cb) return 0;
    var dh = Math.abs(ca.h - cb.h);
    var dhn = Math.min(dh, 360 - dh) / 180;
    return dhn * 2 + Math.abs(ca.s - cb.s) * 0.8 + Math.abs(ca.l - cb.l) * 0.6;
  }
  function hslToHex(h, s, l) {
    var c = (1 - Math.abs(2 * l - 1)) * s;
    var x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    var m = l - c / 2;
    var r = 0, gr = 0, b = 0;
    if (h < 60) { r = c; gr = x; } else if (h < 120) { r = x; gr = c; } else if (h < 180) { gr = c; b = x; }
    else if (h < 240) { gr = x; b = c; } else if (h < 300) { r = x; b = c; } else { r = c; gr = x; }
    var to = function (v) { var t = Math.round((v + m) * 255).toString(16); return t.length === 1 ? '0' + t : t; };
    return '#' + to(r) + to(gr) + to(b);
  }
  function pickDistantColor(used) {
    if (!used.length) return PALETTE[0];
    var pool = PALETTE.slice();
    var exhausted = true;
    for (var i = 0; i < PALETTE.length; i++) {
      if (used.indexOf(PALETTE[i]) === -1) { exhausted = false; break; }
    }
    if (exhausted) {
      for (var p = 0; p < 24; p++) pool.push(hslToHex((137.5 * p) % 360, 0.72, p % 2 === 0 ? 0.55 : 0.38));
    }
    var best = pool[0], bestD = -1;
    for (var c = 0; c < pool.length; c++) {
      var min = Infinity;
      for (var u = 0; u < used.length; u++) {
        var d = colorDistance(pool[c], used[u]);
        if (d < min) min = d;
      }
      if (min > bestD) { bestD = min; best = pool[c]; }
    }
    return best;
  }

  function normGraph(d) {
    var nodeTypes = [];
    var rawTypes = isArray(d.nodeTypes) ? d.nodeTypes : [];
    for (var i = 0; i < rawTypes.length; i++) {
      var t = rawTypes[i];
      if (!t || typeof t !== 'object') continue;
      nodeTypes.push({
        id: (typeof t.id === 'string' && t.id) ? t.id : uid(),
        name: (typeof t.name === 'string' && t.name) ? t.name : ('类型 ' + (nodeTypes.length + 1)),
        color: (typeof t.color === 'string' && t.color) ? t.color : pickDistantColor(nodeTypes.map(function (x) { return x.color; })),
      });
    }
    var typeIds = nodeTypes.map(function (x) { return x.id; });

    var edgeTypes = [];
    var rawEdgeTypes = isArray(d.edgeTypes) ? d.edgeTypes : [];
    for (var j = 0; j < rawEdgeTypes.length; j++) {
      var et = rawEdgeTypes[j];
      if (!et || typeof et !== 'object') continue;
      var params = (et.params && typeof et.params === 'object') ? et.params : {};
      edgeTypes.push({
        id: (typeof et.id === 'string' && et.id) ? et.id : uid(),
        name: (typeof et.name === 'string' && et.name) ? et.name : ('关系 ' + (edgeTypes.length + 1)),
        directed: et.directed === true,
        accelSplit: typeof et.accelSplit === 'number' ? et.accelSplit : 0.5,
        params: {
          linkStrength: typeof params.linkStrength === 'number' ? params.linkStrength : 0.5,
          linkRadius: typeof params.linkRadius === 'number' ? params.linkRadius : 90,
        },
      });
    }
    var edgeTypeIds = edgeTypes.map(function (x) { return x.id; });

    var nodes = [];
    var rawNodes = isArray(d.nodes) ? d.nodes : [];
    for (var k = 0; k < rawNodes.length; k++) {
      var nd = rawNodes[k];
      if (!nd || typeof nd !== 'object') continue;
      var types = isArray(nd.typeIds) ? nd.typeIds.slice() : [];
      if (typeof nd.typeId === 'string') types = [nd.typeId];
      types = types.filter(function (x) { return typeIds.indexOf(x) !== -1; });
      if (!types.length && nodeTypes.length) types = [nodeTypes[0].id];
      var props = {};
      if (nd.props && typeof nd.props === 'object' && !isArray(nd.props)) {
        for (var pk in nd.props) props[pk] = nd.props[pk];
      }
      nodes.push({
        id: (typeof nd.id === 'string' && nd.id) ? nd.id : uid(),
        typeIds: types,
        label: (typeof nd.label === 'string' && nd.label) ? nd.label : ('节点 ' + (nodes.length + 1)),
        props: props,
      });
    }
    var nodeIdSet = {};
    for (var q = 0; q < nodes.length; q++) nodeIdSet[nodes[q].id] = true;

    var edges = [];
    var rawEdges = isArray(d.edges) ? d.edges : [];
    for (var m = 0; m < rawEdges.length; m++) {
      var ed = rawEdges[m];
      if (!ed || typeof ed !== 'object') continue;
      if (typeof ed.typeId !== 'string' || edgeTypeIds.indexOf(ed.typeId) === -1) continue;
      if (typeof ed.from !== 'string' || typeof ed.to !== 'string') continue;
      if (!(ed.from in nodeIdSet) || !(ed.to in nodeIdSet)) continue;
      edges.push({
        id: (typeof ed.id === 'string' && ed.id) ? ed.id : uid(),
        typeId: ed.typeId, from: ed.from, to: ed.to,
      });
    }

    var bgMatrix = {};
    if (d.bgMatrix && typeof d.bgMatrix === 'object') {
      for (var a in d.bgMatrix) {
        if (!d.bgMatrix[a] || typeof d.bgMatrix[a] !== 'object') continue;
        bgMatrix[a] = {};
        for (var b in d.bgMatrix[a]) {
          if (typeof d.bgMatrix[a][b] === 'number') bgMatrix[a][b] = d.bgMatrix[a][b];
        }
      }
    }

    return {
      nodeTypes: nodeTypes,
      edgeTypes: edgeTypes,
      nodes: nodes,
      edges: edges,
      bgMatrix: bgMatrix,
      bgRadius: typeof d.bgRadius === 'number' ? d.bgRadius : 140,
    };
  }

  function typeName(typeId) {
    for (var i = 0; i < g.nodeTypes.length; i++) if (g.nodeTypes[i].id === typeId) return g.nodeTypes[i].name;
    return '?';
  }
  function typeColor(typeId) {
    for (var i = 0; i < g.nodeTypes.length; i++) if (g.nodeTypes[i].id === typeId) return g.nodeTypes[i].color;
    return '#94a3b8';
  }

  // ================= 模拟状态 =================

  var st = {
    n: 0, ids: [], typeIdx: [], // typeIdx[i] = Int32Array of nodeTypes 下标
    px: null, py: null, vx: null, vy: null,
    w: 640, h: 420, rafId: 0, needsRender: true, paused: false,
    running: true, sleepFrames: 0, lastBadge: '',
    sinks: [], selSink: -1, hover: -1, sel: -1,
    sinkDrag: null, dragLive: { x: 0, y: 0 }, lastPtr: null,
    nodeDrag: -1, nodeDragPos: { x: 0, y: 0 },
    prevPos: new Map(), calmSince: 0, damping: 0.86,
    gridHead: null, gridNext: null, cell: 140, gcols: 1, grows: 1,
    focusSet: {}, truncated: false, labelColor: '#666', lastHoverScan: 0,
    eFrom: null, eTo: null, eStrength: null, eRadius: null, eSplit: null, eDirected: null, eCount: 0,
  };

  function markInteraction() { st.calmSince = performance.now(); st.damping = 0.86; }

  function rebuildEdgeCache() {
    var idx = {};
    for (var i = 0; i < st.n; i++) idx[st.ids[i]] = i;
    var m = g.edges.length;
    var eF = new Int32Array(m), eT = new Int32Array(m);
    var eS = new Float32Array(m), eR = new Float32Array(m), eSp = new Float32Array(m);
    var eD = new Uint8Array(m);
    var count = 0;
    for (var k = 0; k < m; k++) {
      var ed = g.edges[k];
      var a = idx[ed.from], b = idx[ed.to];
      if (a === undefined || b === undefined) continue;
      var et = null;
      for (var t = 0; t < g.edgeTypes.length; t++) if (g.edgeTypes[t].id === ed.typeId) { et = g.edgeTypes[t]; break; }
      if (!et) continue;
      eF[count] = a; eT[count] = b;
      eS[count] = et.params.linkStrength;
      eR[count] = et.params.linkRadius;
      eSp[count] = et.directed ? et.accelSplit : 0.5;
      eD[count] = et.directed ? 1 : 0;
      count++;
    }
    st.eFrom = eF; st.eTo = eT; st.eStrength = eS; st.eRadius = eR; st.eSplit = eSp; st.eDirected = eD; st.eCount = count;
  }

  function rebuildGrid() {
    st.cell = Math.max(40, Math.min(600, g.bgRadius));
    st.gcols = Math.max(1, Math.ceil(st.w / st.cell));
    st.grows = Math.max(1, Math.ceil(st.h / st.cell));
    var cells = st.gcols * st.grows;
    if (!st.gridHead || st.gridHead.length < cells) st.gridHead = new Int32Array(cells);
    st.gridHead.fill(-1, 0, cells);
    if (!st.gridNext || st.gridNext.length < st.n) st.gridNext = new Int32Array(st.n);
    for (var i = 0; i < st.n; i++) {
      var cx = Math.floor(st.px[i] / st.cell);
      var cy = Math.floor(st.py[i] / st.cell);
      if (cx < 0) cx = 0; else if (cx >= st.gcols) cx = st.gcols - 1;
      if (cy < 0) cy = 0; else if (cy >= st.grows) cy = st.grows - 1;
      var c = cy * st.gcols + cx;
      st.gridNext[i] = st.gridHead[c];
      st.gridHead[c] = i;
    }
  }

  function typeMaskOf(types) {
    var mask = new Uint8Array(g.nodeTypes.length);
    var keyToIdx = {};
    for (var i = 0; i < g.nodeTypes.length; i++) keyToIdx[g.nodeTypes[i].name] = i;
    for (var t = 0; t < types.length; t++) {
      var ti = keyToIdx[types[t]];
      if (ti !== undefined) mask[ti] = 1;
    }
    return mask;
  }

  function nodeHasType(i, tIdx) {
    var arr = st.typeIdx[i];
    for (var k = 0; k < arr.length; k++) if (arr[k] === tIdx) return true;
    return false;
  }

  function sinkPos(i) {
    return (st.sinkDrag && st.sinkDrag.index === i) ? st.dragLive : st.sinks[i];
  }

  function step() {
    var n = st.n;
    if (!n) return 0;
    rebuildGrid();
    var px = st.px, py = st.py, vx = st.vx, vy = st.vy;
    var budget = Math.max(64, Math.min(512, Math.floor(6000000 / n)));
    var bgR = st.cell;
    var nodeTypes = g.nodeTypes;
    var M = g.bgMatrix;

    // 网格 3×3 邻域对枚举：通用排斥 + 背景力矩阵（非对称 i←j）
    for (var i = 0; i < n; i++) {
      var xi = px[i], yi = py[i];
      var cx = Math.floor(xi / st.cell);
      var cy = Math.floor(yi / st.cell);
      if (cx < 0) cx = 0; else if (cx >= st.gcols) cx = st.gcols - 1;
      if (cy < 0) cy = 0; else if (cy >= st.grows) cy = st.grows - 1;
      var examined = 0, done = false;
      for (var gy = cy - 1; gy <= cy + 1 && !done; gy++) {
        if (gy < 0 || gy >= st.grows) continue;
        for (var gx = cx - 1; gx <= cx + 1 && !done; gx++) {
          if (gx < 0 || gx >= st.gcols) continue;
          var j = st.gridHead[gy * st.gcols + gx];
          while (j !== -1) {
            if (j > i) {
              if (++examined > budget) { done = true; break; }
              var dx = px[j] - xi, dy = py[j] - yi;
              var d2 = dx * dx + dy * dy;
              if (d2 < 1e-6) {
                dx = (((i + 1) * 2654435761) % 1000) / 1000 - 0.5;
                dy = (((j + 1) * 40503) % 1000) / 1000 - 0.5;
                d2 = dx * dx + dy * dy + 1e-6;
              }
              var dist = Math.sqrt(d2);
              var ux = dx / dist, uy = dy / dist;
              if (dist < REP_R) {
                var fr = -REP_F * (1 - dist / REP_R);
                vx[i] += fr * ux; vy[i] += fr * uy;
                vx[j] -= fr * ux; vy[j] -= fr * uy;
              }
              if (dist < bgR) {
                // 背景力矩阵：i 受 j（行=i类型 列=j类型），j 受 i（行=j类型 列=i类型）
                var ti = st.typeIdx[i], tj = st.typeIdx[j];
                var fi = 0, fj = 0;
                for (var a = 0; a < ti.length; a++) {
                  var rowA = M[nodeTypes[ti[a]].id];
                  for (var b = 0; b < tj.length; b++) {
                    if (rowA && typeof rowA[nodeTypes[tj[b]].id] === 'number') fi += rowA[nodeTypes[tj[b]].id];
                    var rowB = M[nodeTypes[tj[b]].id];
                    if (rowB && typeof rowB[nodeTypes[ti[a]].id] === 'number') fj += rowB[nodeTypes[ti[a]].id];
                  }
                }
                var norm = ti.length * tj.length || 1;
                fi /= norm; fj /= norm;
                if (fi) {
                  var fai = fi * (1 - dist / bgR);
                  vx[i] += fai * ux; vy[i] += fai * uy;
                }
                if (fj) {
                  var faj = fj * (1 - dist / bgR);
                  vx[j] -= faj * ux; vy[j] -= faj * uy;
                }
              }
            }
            j = st.gridNext[j];
          }
        }
      }
    }

    // 沿边力学定律：弹簧趋向 linkRadius，份额 split 分配（有向）/对称 0.5（无向）
    for (var e = 0; e < st.eCount; e++) {
      var a2 = st.eFrom[e], b2 = st.eTo[e];
      var edx = px[b2] - px[a2], edy = py[b2] - py[a2];
      var ed2 = edx * edx + edy * edy;
      if (ed2 < 1e-6) {
        edx = (((e + 3) * 2654435761) % 1000) / 1000 - 0.5;
        edy = (((a2 + 7) * 40503) % 1000) / 1000 - 0.5;
        ed2 = edx * edx + edy * edy + 1e-6;
      }
      var edist = Math.sqrt(ed2);
      var eux = edx / edist, euy = edy / edist;
      var fmag = EDGE_F * st.eStrength[e] * (edist - st.eRadius[e]) / Math.max(20, st.eRadius[e]);
      var wa = st.eSplit[e], wb = 1 - wa;
      vx[a2] += fmag * eux * wa; vy[a2] += fmag * euy * wa;
      vx[b2] -= fmag * eux * wb; vy[b2] -= fmag * euy * wb;
    }

    // sinks：F = strength·(1−d/radius)，沿粒子→中心单向施加；typeFilter 掩码
    for (var si = 0; si < st.sinks.length; si++) {
      var s = st.sinks[si];
      var sp = sinkPos(si);
      var r = s.radius, r2 = r * r;
      var mask = (s.types && s.types.length) ? typeMaskOf(s.types) : null;
      for (var p = 0; p < n; p++) {
        if (mask && !maskHasAny(p, mask)) continue;
        var ddx = sp.x - px[p], ddy = sp.y - py[p];
        var dd2 = ddx * ddx + ddy * ddy;
        if (dd2 < r2 && dd2 > 1e-6) {
          var dd = Math.sqrt(dd2);
          var F = s.strength * (1 - dd / r);
          vx[p] += F * (ddx / dd);
          vy[p] += F * (ddy / dd);
        }
      }
    }

    // 退火 + 向心 + 阻尼 + 限速 + 边界（拖拽中的节点钉住不动）
    var damp = 0.86;
    var calm = performance.now() - st.calmSince;
    if (calm > 8000) {
      var kk = Math.min(1, (calm - 8000) / 4000);
      damp = 0.86 + (0.01 - 0.86) * kk;
    }
    st.damping = damp;
    var energy = 0;
    for (var i2 = 0; i2 < n; i2++) {
      if (i2 === st.nodeDrag) {
        px[i2] = st.nodeDragPos.x; py[i2] = st.nodeDragPos.y;
        vx[i2] = 0; vy[i2] = 0;
        continue;
      }
      vx[i2] += (st.w / 2 - px[i2]) * 0.0015;
      vy[i2] += (st.h / 2 - py[i2]) * 0.0015;
      vx[i2] *= damp; vy[i2] *= damp;
      var v2 = vx[i2] * vx[i2] + vy[i2] * vy[i2];
      if (v2 > 16) {
        var sc = 4 / Math.sqrt(v2);
        vx[i2] *= sc; vy[i2] *= sc;
      }
      var x = px[i2] + vx[i2], y = py[i2] + vy[i2];
      if (x < 8) x = 8; else if (x > st.w - 8) x = st.w - 8;
      if (y < 8) y = 8; else if (y > st.h - 8) y = st.h - 8;
      px[i2] = x; py[i2] = y;
      energy += vx[i2] * vx[i2] + vy[i2] * vy[i2];
    }
    return energy / n;
  }

  function maskHasAny(p, mask) {
    var arr = st.typeIdx[p];
    for (var k = 0; k < arr.length; k++) if (mask[arr[k]]) return true;
    return false;
  }

  // ================= 渲染 =================

  function render() {
    var W = st.w, H = st.h, n = st.n;
    var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    var bw = Math.round(W * dpr), bh = Math.round(H * dpr);
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    var focusOn = false;
    for (var fk in st.focusSet) if (st.focusSet[fk]) { focusOn = true; break; }

    function nodeFocused(i) {
      if (!focusOn) return true;
      var arr = st.typeIdx[i];
      for (var k = 0; k < arr.length; k++) if (st.focusSet[arr[k]]) return true;
      return false;
    }

    // 边：线 + 有向箭头（远端变暗若端点不在聚焦集）
    if (n > 0 && st.px) {
      for (var e = 0; e < st.eCount; e++) {
        var a = st.eFrom[e], b = st.eTo[e];
        var ax = st.px[a], ay = st.py[a], bx = st.px[b], by = st.py[b];
        var on = nodeFocused(a) && nodeFocused(b);
        var ux = bx - ax, uy = by - ay;
        var dist = Math.sqrt(ux * ux + uy * uy) || 1;
        ux /= dist; uy /= dist;
        var ex = bx - ux * (NODE_R + 1), ey = by - uy * (NODE_R + 1);
        var sx = ax + ux * (NODE_R + 1), sy = ay + uy * (NODE_R + 1);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.strokeStyle = on ? 'rgba(128, 140, 160, 0.5)' : 'rgba(128, 140, 160, 0.12)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        if (st.eDirected[e]) {
          var pxp = -uy, pyp = ux;
          ctx.beginPath();
          ctx.moveTo(ex, ey);
          ctx.lineTo(ex - ux * 8 + pxp * 3.6, ey - uy * 8 + pyp * 3.6);
          ctx.lineTo(ex - ux * 8 - pxp * 3.6, ey - uy * 8 - pyp * 3.6);
          ctx.closePath();
          ctx.fillStyle = on ? 'rgba(128, 140, 160, 0.75)' : 'rgba(128, 140, 160, 0.15)';
          ctx.fill();
        }
      }

      // 节点：主色填充（首类型）+ 多类型同心环
      for (var i = 0; i < n; i++) {
        var arr2 = st.typeIdx[i];
        var on2 = nodeFocused(i);
        var x2 = st.px[i], y2 = st.py[i];
        ctx.globalAlpha = on2 ? 1 : 0.18;
        var primary = arr2.length ? typeColor(g.nodeTypes[arr2[0]].id) : '#94a3b8';
        ctx.beginPath();
        ctx.arc(x2, y2, NODE_R, 0, Math.PI * 2);
        ctx.fillStyle = primary;
        ctx.fill();
        for (var r2 = 1; r2 < arr2.length && r2 <= 3; r2++) {
          ctx.beginPath();
          ctx.arc(x2, y2, NODE_R + r2 * 2.2, 0, Math.PI * 2);
          ctx.strokeStyle = typeColor(g.nodeTypes[arr2[r2]].id);
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
    }

    // sinks：半径虚线圈 + 中心同心环 / 序号 / 选中圈
    for (var si = 0; si < st.sinks.length; si++) {
      var s = st.sinks[si];
      var sp = sinkPos(si);
      var attract = s.strength >= 0;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, s.radius, 0, Math.PI * 2);
      ctx.strokeStyle = attract ? 'rgba(37, 99, 235, 0.35)' : 'rgba(220, 38, 38, 0.35)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([6, 4]);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.textAlign = 'center';
    for (var si2 = 0; si2 < st.sinks.length; si2++) {
      var s2 = st.sinks[si2];
      var sp2 = sinkPos(si2);
      if (sp2.x < -24 || sp2.x > W + 24 || sp2.y < -24 || sp2.y > H + 24) continue;
      var attract2 = s2.strength >= 0;
      var col = attract2 ? '#2563eb' : '#dc2626';
      ctx.beginPath();
      ctx.arc(sp2.x, sp2.y, 8.5, 0, Math.PI * 2);
      ctx.strokeStyle = attract2 ? 'rgba(37, 99, 235, 0.45)' : 'rgba(220, 38, 38, 0.45)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(sp2.x, sp2.y, 5, 0, Math.PI * 2);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.font = '700 9px system-ui, sans-serif';
      ctx.fillStyle = col;
      ctx.fillText('S' + (si2 + 1), sp2.x, sp2.y - 11);
      if (st.selSink === si2) {
        ctx.beginPath();
        ctx.arc(sp2.x, sp2.y, 12.5, 0, Math.PI * 2);
        ctx.strokeStyle = '#1d4ed8';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([3, 2.5]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // 选中/hover 环 + label
    var hi = st.sel >= 0 ? st.sel : st.hover;
    if (hi >= 0 && hi < n && st.px) {
      var hx = st.px[hi], hy = st.py[hi];
      ctx.beginPath();
      ctx.arc(hx, hy, NODE_R + (st.sel >= 0 ? 4 : 3), 0, Math.PI * 2);
      ctx.strokeStyle = st.sel >= 0 ? '#1d4ed8' : 'rgba(29, 78, 216, 0.55)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.font = '10px system-ui, sans-serif';
      ctx.fillStyle = st.labelColor;
      ctx.fillText(shortLabel(hi), hx, hy + NODE_R + 14);
      if (st.hover >= 0 && st.hover !== st.sel) drawTooltip(ctx, st.hover);
    }
  }

  function shortLabel(i) {
    var s = g.nodes[i] ? String(g.nodes[i].label || '') : '';
    return s.length > 24 ? s.slice(0, 24) + '…' : s;
  }

  function drawTooltip(ctx, i) {
    var nd = g.nodes[i];
    if (!nd) return;
    var lines = [shortLabel(i)];
    var typeNames = nd.typeIds.map(function (id) { return typeName(id); }).join(', ');
    if (typeNames) lines.push('类型: ' + typeNames);
    var keys = Object.keys(nd.props || {});
    if (keys.length) {
      var bits = [];
      for (var k = 0; k < Math.min(keys.length, 4); k++) bits.push(keys[k] + '=' + String(nd.props[keys[k]]));
      var propsLine = bits.join('; ');
      lines.push('属性: ' + (propsLine.length > 46 ? propsLine.slice(0, 46) + '…' : propsLine));
      if (keys.length > 4) lines[lines.length - 1] += ' …';
    }
    var x = st.px[i], y = st.py[i];
    ctx.font = '10px system-ui, sans-serif';
    var maxW = 0;
    for (var l = 0; l < lines.length; l++) {
      var w = ctx.measureText(lines[l]).width;
      if (w > maxW) maxW = w;
    }
    var bw = maxW + 14, bh = lines.length * 14 + 8;
    var bx = x + 12, by = y - bh - 6;
    if (bx + bw > st.w - 6) bx = x - bw - 12;
    if (by < 6) by = y + 14;
    ctx.beginPath();
    ctx.fillStyle = 'rgba(24, 26, 32, 0.88)';
    ctx.strokeStyle = 'rgba(128, 140, 160, 0.5)';
    ctx.lineWidth = 1;
    roundRect(ctx, bx, by, bw, bh, 5);
    ctx.fill();
    ctx.stroke();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f1f5f9';
    for (var l2 = 0; l2 < lines.length; l2++) ctx.fillText(lines[l2], bx + 7, by + 17 + l2 * 14);
    ctx.textAlign = 'center';
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
  }

  function updateHead() {
    var text = st.paused ? '暂停' : (st.running ? '运行' : '休眠');
    if (text !== st.lastBadge) {
      st.lastBadge = text;
      runBadge.textContent = text;
      runBadge.title = st.paused ? '继续运行（Space）' : '暂停（Space）';
    }
  }

  function updateLegend() {
    legend.textContent = '';
    var activeSink = st.selSink !== -1;
    var selTypes = (activeSink && st.sinks[st.selSink] && st.sinks[st.selSink].types) ? st.sinks[st.selSink].types : [];
    var focusOn = false;
    for (var fk in st.focusSet) if (st.focusSet[fk]) { focusOn = true; break; }
    var counts = {};
    for (var i = 0; i < st.n; i++) {
      var arr = st.typeIdx[i];
      for (var k = 0; k < arr.length; k++) counts[arr[k]] = (counts[arr[k]] || 0) + 1;
    }
    for (var t = 0; t < g.nodeTypes.length; t++) {
      (function (ti) {
        var tpe = g.nodeTypes[ti];
        var isIn = activeSink ? (selTypes.indexOf(tpe.name) !== -1) : !!st.focusSet[ti];
        var chip = el('div', 'chip' + (((activeSink && selTypes.length) || (!activeSink && focusOn)) && isIn ? ' on' : ''));
        var nameBtn = el('button', 'chip-name');
        var dot = el('span', 'dot');
        dot.style.background = tpe.color;
        nameBtn.appendChild(dot);
        nameBtn.appendChild(document.createTextNode(tpe.name));
        nameBtn.appendChild(el('span', 'chip-count', String(counts[ti] || 0)));
        nameBtn.title = activeSink
          ? (isIn ? (tpe.name + '：在 S' + (st.selSink + 1) + ' 过滤集中（点击移除；空集 = 全部）') : (tpe.name + '：点击加入 S' + (st.selSink + 1) + ' 过滤集（空集 = 全部）'))
          : (tpe.name + '（' + (counts[ti] || 0) + '）：点击高亮/取消高亮该类型');
        nameBtn.addEventListener('mousedown', function (e) { e.preventDefault(); });
        nameBtn.addEventListener('click', function () { toggleLegend(ti); });
        chip.appendChild(nameBtn);
        legend.appendChild(chip);
      })(t);
    }
    var legendHint = el('span', 'legend-hint', activeSink ? ('S' + (st.selSink + 1)) : '快捷键');
    legendHint.title = activeSink
      ? ('S' + (st.selSink + 1) + '：点图例切 typeFilter · 拖拽移动 · Del 删除')
      : 's 吸引子 · S 排斥子 · 拖节点/sink · Space 暂停 · R 重热 · 点图例高亮';
    legend.appendChild(legendHint);
  }

  function toggleLegend(ti) {
    if (st.selSink !== -1) {
      var s = st.sinks[st.selSink];
      if (!s) return;
      var name = g.nodeTypes[ti].name;
      var set = s.types || [];
      var idx = set.indexOf(name);
      if (idx === -1) set.push(name); else set.splice(idx, 1);
      if (set.length) s.types = set; else delete s.types;
    } else {
      st.focusSet[ti] = !st.focusSet[ti];
    }
    markInteraction();
    updateLegend();
    st.needsRender = true;
  }

  // ================= 初始化 / re-init =================

  function reinit() {
    if (!g) {
      emptyEl.style.display = '';
      emptyEl.textContent = '等待数据…';
      return;
    }
    titleEl.textContent = String((data && data.name) || '图谱');
    if (!g.nodes.length) {
      st.n = 0; st.ids = []; st.typeIdx = [];
      st.px = st.py = st.vx = st.vy = null;
      st.prevPos.clear();
      metaEl.textContent = '0 节点 · 0 边 · ';
      warnEl.style.display = 'none';
      emptyEl.style.display = '';
      emptyEl.textContent = g.nodeTypes.length
        ? '空图谱：先在图谱表格编辑器里添加节点。'
        : '空图谱：先在图谱表格编辑器里添加节点与类型。';
      legend.textContent = '';
      st.needsRender = true;
      return;
    }
    emptyEl.style.display = 'none';

    var shown = g.nodes.slice(0, MAX_NODES);
    st.truncated = g.nodes.length > MAX_NODES;
    warnEl.style.display = st.truncated ? '' : 'none';
    warnEl.textContent = '共 ' + g.nodes.length + ' 个节点，仅模拟前 ' + MAX_NODES + ' 个（防止卡顿）';

    var n = shown.length;
    var ids = new Array(n);
    var typeIdx = new Array(n);
    var typeIdToIdx = {};
    for (var t = 0; t < g.nodeTypes.length; t++) typeIdToIdx[g.nodeTypes[t].id] = t;
    for (var i = 0; i < n; i++) {
      ids[i] = shown[i].id;
      var tset = shown[i].typeIds;
      var arr = [];
      for (var k = 0; k < tset.length; k++) {
        var ti = typeIdToIdx[tset[k]];
        if (ti !== undefined && arr.indexOf(ti) === -1) arr.push(ti);
      }
      typeIdx[i] = Int32Array.from(arr);
    }

    // 位置延续：旧节点 id 保持坐标；新节点低差异螺旋补位
    var px = new Float32Array(n), py = new Float32Array(n);
    var vx = new Float32Array(n), vy = new Float32Array(n);
    var maxR = Math.max(10, Math.min(st.w, st.h) / 2 - 10);
    var c = maxR / Math.sqrt(Math.max(1, n));
    var GA = 2.399963229728653;
    for (var i2 = 0; i2 < n; i2++) {
      var prev = st.prevPos.get(ids[i2]);
      if (prev) {
        px[i2] = prev[0]; py[i2] = prev[1];
      } else {
        var r = c * Math.sqrt(i2 + 0.5);
        var th = i2 * GA;
        px[i2] = st.w / 2 + r * Math.cos(th);
        py[i2] = st.h / 2 + r * Math.sin(th);
      }
    }
    st.prevPos.clear();
    for (var i3 = 0; i3 < n; i3++) st.prevPos.set(ids[i3], [px[i3], py[i3]]);

    st.n = n; st.ids = ids; st.typeIdx = typeIdx;
    st.px = px; st.py = py; st.vx = vx; st.vy = vy;
    st.sel = -1; st.hover = -1; st.nodeDrag = -1;
    st.running = true; st.sleepFrames = 0;
    st.focusSet = {};
    rebuildEdgeCache();

    st.labelColor = getComputedStyle(document.body).color || '#666';
    metaEl.textContent = n + ' 节点 · ' + st.eCount + ' 边 · ' + g.nodeTypes.length + ' 类型 · ';
    updateLegend();
    updateHead();
    markInteraction();
    st.needsRender = true;
  }

  function loop() {
    st.rafId = requestAnimationFrame(loop);
    if (!st.paused && st.n) {
      var energy = graphPhysics.step();
      if (energy < 0.0002) st.sleepFrames++; else st.sleepFrames = 0;
      st.running = st.sleepFrames < 30;
      updateHead();
      graphPhysics.render();
    } else if (st.needsRender) {
      st.needsRender = false;
      graphPhysics.render();
    }
  }

  // 引擎命名空间（graphPhysics：排斥 + 背景力矩阵 + 沿边力学定律 + 退火积分）
  var graphPhysics = {
    step: step,
    render: render,
    reinit: reinit,
    reheat: reheat,
    markInteraction: markInteraction,
  };

  function togglePause() {
    st.paused = !st.paused;
    updateHead();
    st.needsRender = true;
  }
  runBadge.addEventListener('mousedown', function (e) { e.preventDefault(); });
  runBadge.addEventListener('click', function (e) { e.stopPropagation(); togglePause(); });

  function reheat() {
    markInteraction();
    st.running = true; st.sleepFrames = 0;
    for (var i = 0; i < st.n; i++) {
      st.vx[i] += (Math.random() - 0.5) * 0.6;
      st.vy[i] += (Math.random() - 0.5) * 0.6;
    }
    updateHead();
    st.needsRender = true;
  }

  function placeSink(strength) {
    var p = st.lastPtr || { x: st.w / 2, y: st.h / 2 };
    st.sinks.push({
      x: Math.round(p.x * 10) / 10,
      y: Math.round(p.y * 10) / 10,
      strength: strength,
      radius: SINK_RADIUS,
    });
    st.selSink = st.sinks.length - 1;
    st.sel = -1;
    markInteraction();
    updateLegend();
    st.needsRender = true;
  }

  function deleteSink(idx) {
    st.sinks.splice(idx, 1);
    st.selSink = -1;
    markInteraction();
    updateLegend();
    st.needsRender = true;
  }

  function canvasPos(e) {
    var rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function nearestHit(pos, radius) {
    if (!st.px) return -1;
    var bestD = radius * radius, best = -1;
    for (var i = 0; i < st.n; i++) {
      var dx = st.px[i] - pos.x, dy = st.py[i] - pos.y;
      var d2 = dx * dx + dy * dy;
      if (d2 < bestD) { bestD = d2; best = i; }
    }
    return best;
  }

  function sinkHit(pos) {
    var r2 = 14 * 14;
    for (var i = st.sinks.length - 1; i >= 0; i--) {
      var sp = sinkPos(i);
      var dx = sp.x - pos.x, dy = sp.y - pos.y;
      if (dx * dx + dy * dy <= r2) return i;
    }
    return -1;
  }

  canvas.addEventListener('pointerdown', function (e) {
    var pos = canvasPos(e);
    st.lastPtr = pos;
    var si = sinkHit(pos);
    if (si !== -1) {
      st.selSink = si;
      st.sel = -1;
      st.nodeDrag = -1;
      var s = st.sinks[si];
      st.sinkDrag = { index: si, dx: pos.x - s.x, dy: pos.y - s.y };
      st.dragLive.x = s.x; st.dragLive.y = s.y;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { }
      markInteraction();
      updateLegend();
      st.needsRender = true;
      return;
    }
    if (st.selSink !== -1) { st.selSink = -1; updateLegend(); }
    var hit = nearestHit(pos, 12);
    st.sel = hit;
    if (hit >= 0) {
      st.nodeDrag = hit;
      st.nodeDragPos.x = st.px[hit]; st.nodeDragPos.y = st.py[hit];
      try { canvas.setPointerCapture(e.pointerId); } catch (err2) { }
    } else {
      st.nodeDrag = -1;
    }
    markInteraction();
    st.needsRender = true;
  });
  canvas.addEventListener('pointermove', function (e) {
    var pos = canvasPos(e);
    st.lastPtr = pos;
    if (st.sinkDrag) {
      st.dragLive.x = pos.x - st.sinkDrag.dx;
      st.dragLive.y = pos.y - st.sinkDrag.dy;
      st.needsRender = true;
      return;
    }
    if (st.nodeDrag >= 0) {
      st.nodeDragPos.x = Math.max(8, Math.min(st.w - 8, pos.x));
      st.nodeDragPos.y = Math.max(8, Math.min(st.h - 8, pos.y));
      st.needsRender = true;
      return;
    }
    var now = performance.now();
    if (now - st.lastHoverScan >= 100) {
      st.lastHoverScan = now;
      var hit = nearestHit(pos, 10);
      if (hit !== st.hover) { st.hover = hit; st.needsRender = true; }
    }
  });
  canvas.addEventListener('pointerup', function () {
    if (st.sinkDrag) {
      var i = st.sinkDrag.index;
      var s = st.sinks[i];
      st.sinkDrag = null;
      if (s) {
        s.x = Math.round(st.dragLive.x * 10) / 10;
        s.y = Math.round(st.dragLive.y * 10) / 10;
      }
      markInteraction();
      st.needsRender = true;
    }
    if (st.nodeDrag >= 0) {
      var j = st.nodeDrag;
      st.nodeDrag = -1;
      if (st.px && j < st.n) {
        st.prevPos.set(st.ids[j], [st.px[j], st.py[j]]);
        st.vx[j] = 0; st.vy[j] = 0;
      }
      markInteraction();
      st.needsRender = true;
    }
  });
  canvas.addEventListener('pointerleave', function () {
    if (st.hover !== -1) { st.hover = -1; st.needsRender = true; }
  });

  canvas.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 's') { e.preventDefault(); e.stopPropagation(); placeSink(SINK_STRENGTH); return; }
    if (e.key === 'S') { e.preventDefault(); e.stopPropagation(); placeSink(-SINK_STRENGTH); return; }
    if (e.key === ' ') { e.preventDefault(); e.stopPropagation(); togglePause(); return; }
    if (e.key === 'r' || e.key === 'R') { e.preventDefault(); e.stopPropagation(); reheat(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (st.selSink !== -1) { e.preventDefault(); e.stopPropagation(); deleteSink(st.selSink); }
      return;
    }
    if (e.key === 'Escape') {
      if (st.selSink !== -1 || st.sel >= 0) {
        e.preventDefault();
        e.stopPropagation();
        st.selSink = -1; st.sel = -1;
        updateLegend();
        st.needsRender = true;
      }
    }
  });

  function measure() {
    var w = Math.max(120, Math.floor(stage.clientWidth || 640));
    var h = Math.max(120, Math.floor(stage.clientHeight || 420));
    if (w === st.w && h === st.h) return;
    st.w = w; st.h = h;
    for (var i = 0; i < st.n; i++) {
      if (st.px[i] > st.w - 8) st.px[i] = st.w - 8;
      if (st.py[i] > st.h - 8) st.py[i] = st.h - 8;
    }
    markInteraction();
    st.needsRender = true;
  }
  var observer = new ResizeObserver(function () { measure(); });
  observer.observe(stage);

  // ================= 参数抽屉 =================

  drawerBtn.addEventListener('click', function () {
    drawer.classList.toggle('collapsed');
    var collapsed = drawer.classList.contains('collapsed');
    drawerBtn.textContent = collapsed ? '参数（已折叠）' : '参数';
    drawerBtn.title = collapsed ? '展开动力学参数设置' : '折叠动力学参数设置';
  });

  function numInput(value, min, max, step, onChange) {
    var input = document.createElement('input');
    input.type = 'number';
    input.step = String(step);
    input.min = String(min);
    input.max = String(max);
    input.value = String(value);
    input.addEventListener('change', function () {
      var v = parseFloat(input.value);
      if (isNaN(v)) v = min;
      v = Math.max(min, Math.min(max, v));
      input.value = String(v);
      onChange(v);
      setDirty(true);
    });
    return input;
  }

  function renderDrawer() {
    drawer.textContent = '';

    // ---- 节点类型配色 ----
    var secColors = el('div', 'sec');
    secColors.appendChild(el('div', 'sec-title', '节点类型配色'));
    if (!g.nodeTypes.length) secColors.appendChild(el('div', 'hint', '暂无节点类型'));
    for (var i = 0; i < g.nodeTypes.length; i++) {
      (function (idx) {
        var t = g.nodeTypes[idx];
        var row = el('div', 'prow');
        var color = document.createElement('input');
        color.type = 'color';
        color.value = t.color;
        color.addEventListener('input', function () {
          t.color = color.value;
          setDirty(true);
          st.needsRender = true;
          updateLegend();
        });
        row.appendChild(color);
        row.appendChild(el('span', 'pname', t.name));
        secColors.appendChild(row);
      })(i);
    }
    drawer.appendChild(secColors);

    // ---- 背景力矩阵 + 力程 ----
    var secBg = el('div', 'sec');
    var bgTitle = el('div', 'sec-title', '背景力矩阵');
    bgTitle.title = 'bgMatrix：行 = 受力类型，列 = 施力类型（受＼施，非对称）';
    secBg.appendChild(bgTitle);
    if (!g.nodeTypes.length) {
      secBg.appendChild(el('div', 'hint', '先有节点类型，矩阵才有维度'));
    } else if (g.nodeTypes.length > 16) {
      secBg.appendChild(el('div', 'hint', '类型超过 16 个，矩阵编辑器暂只支持 ≤16（数据仍生效）'));
    } else {
      var mwrap = el('div', 'matrix-wrap');
      var mt = el('table', 'matrix');
      var mthead = document.createElement('thead');
      var mthr = document.createElement('tr');
      mthr.appendChild(el('th', null, '受＼施'));
      for (var b2 = 0; b2 < g.nodeTypes.length; b2++) {
        (function (bj) {
          var th = el('th');
          th.title = g.nodeTypes[bj].name;
          var dot = el('span', 'gv-dot');
          dot.style.background = g.nodeTypes[bj].color;
          th.appendChild(dot);
          th.appendChild(document.createTextNode(g.nodeTypes[bj].name));
          mthr.appendChild(th);
        })(b2);
      }
      mthead.appendChild(mthr);
      mt.appendChild(mthead);
      var mtbody = document.createElement('tbody');
      for (var a2 = 0; a2 < g.nodeTypes.length; a2++) {
        (function (ai) {
          var tr = document.createElement('tr');
          var rowTh = el('th');
          rowTh.title = g.nodeTypes[ai].name;
          var dot2 = el('span', 'gv-dot');
          dot2.style.background = g.nodeTypes[ai].color;
          rowTh.appendChild(dot2);
          rowTh.appendChild(document.createTextNode(g.nodeTypes[ai].name));
          tr.appendChild(rowTh);
          for (var b3 = 0; b3 < g.nodeTypes.length; b3++) {
            (function (bj2) {
              var td = document.createElement('td');
              var aid = g.nodeTypes[ai].id;
              var bid = g.nodeTypes[bj2].id;
              var val = (g.bgMatrix[aid] && typeof g.bgMatrix[aid][bid] === 'number') ? g.bgMatrix[aid][bid] : 0;
              td.appendChild(numInput(val, -1, 1, 0.05, function (v) {
                if (!g.bgMatrix[aid]) g.bgMatrix[aid] = {};
                if (v === 0) {
                  delete g.bgMatrix[aid][bid];
                  if (!Object.keys(g.bgMatrix[aid]).length) delete g.bgMatrix[aid];
                } else {
                  g.bgMatrix[aid][bid] = v;
                }
                markInteraction();
              }));
              tr.appendChild(td);
            })(b3);
          }
          mtbody.appendChild(tr);
        })(a2);
      }
      mt.appendChild(mtbody);
      mwrap.appendChild(mt);
      secBg.appendChild(mwrap);
    }
    var radiusRow = el('div', 'prow');
    radiusRow.appendChild(el('label', null, '背景力程 bgRadius'));
    radiusRow.appendChild(numInput(g.bgRadius, 30, 600, 10, function (v) {
      g.bgRadius = v;
      markInteraction();
    }));
    secBg.appendChild(radiusRow);
    drawer.appendChild(secBg);

    // ---- 边类型力学定律 ----
    var secLaw = el('div', 'sec');
    secLaw.appendChild(el('div', 'sec-title', '边类型力学定律'));
    if (!g.edgeTypes.length) secLaw.appendChild(el('div', 'hint', '暂无边类型'));
    for (var e = 0; e < g.edgeTypes.length; e++) {
      (function (idx) {
        var et = g.edgeTypes[idx];
        var law = el('div', 'law');
        law.appendChild(el('div', 'law-title', et.name));
        var row1 = el('div', 'prow');
        var lsWrap = el('label', null, '沿边力');
        lsWrap.title = 'linkStrength -1..1：正=相吸趋向平衡半径，负=排斥';
        lsWrap.appendChild(numInput(et.params.linkStrength, -1, 1, 0.05, function (v) {
          et.params.linkStrength = v;
          rebuildEdgeCache();
          markInteraction();
        }));
        var lrWrap = el('label', null, '沿边半径');
        lrWrap.title = 'linkRadius 20..400：弹簧平衡半径';
        lrWrap.appendChild(numInput(et.params.linkRadius, 20, 400, 10, function (v) {
          et.params.linkRadius = v;
          rebuildEdgeCache();
          markInteraction();
        }));
        row1.appendChild(lsWrap);
        row1.appendChild(lrWrap);
        law.appendChild(row1);
        var row2 = el('div', 'prow');
        var dirLabel = el('label');
        dirLabel.title = '有向边：箭头 from→to；from 端受 F·份额，to 端受 F·(1-份额)';
        var dir = document.createElement('input');
        dir.type = 'checkbox';
        dir.checked = et.directed;
        dir.addEventListener('change', function () {
          et.directed = dir.checked;
          rebuildEdgeCache();
          setDirty(true);
          markInteraction();
        });
        dirLabel.appendChild(dir);
        dirLabel.appendChild(document.createTextNode('有向'));
        var splitWrap = el('label', null, '份额');
        splitWrap.title = 'accelSplit 0..1：from 端加速度份额（to 端 = 1-份额）';
        splitWrap.appendChild(numInput(et.accelSplit, 0, 1, 0.05, function (v) {
          et.accelSplit = v;
          rebuildEdgeCache();
          markInteraction();
        }));
        row2.appendChild(dirLabel);
        row2.appendChild(splitWrap);
        law.appendChild(row2);
        secLaw.appendChild(law);
      })(e);
    }
    drawer.appendChild(secLaw);

    var drawerHint = el('div', 'hint', '改动实时生效 · ⌘S 保存');
    drawerHint.title = '参数改动实时作用于运行中的模拟（零重载）；s/S 放吸引子/排斥子 · 拖拽节点或 sink · Space 暂停 · R 重热 · Del 删除选中 sink · ⌘S/Ctrl+S 保存。';
    drawer.appendChild(drawerHint);
  }

  // ================= 保存 =================

  function collectDynamics() {
    var out = {};
    for (var k in data) out[k] = data[k];
    out.nodeTypes = g.nodeTypes.map(function (t) { return { id: t.id, name: t.name, color: t.color }; });
    out.edgeTypes = g.edgeTypes.map(function (t) {
      return { id: t.id, name: t.name, directed: t.directed, accelSplit: t.accelSplit, params: { linkStrength: t.params.linkStrength, linkRadius: t.params.linkRadius } };
    });
    out.nodes = g.nodes.map(function (nd) { return { id: nd.id, typeIds: nd.typeIds.slice(), label: nd.label, props: nd.props }; });
    out.edges = g.edges.map(function (e) { return { id: e.id, typeId: e.typeId, from: e.from, to: e.to }; });
    out.bgMatrix = g.bgMatrix;
    out.bgRadius = g.bgRadius;
    return out;
  }

  function doSave(isAuto) {
    if (saving || !g || (isAuto && !dirty)) return;
    if (autoSyncTimer) { clearTimeout(autoSyncTimer); autoSyncTimer = null; }
    var auto = isAuto === true;
    saving = true;
    inFlightSeq = editSeq;
    setStatus('保存中…', false);
    document.getElementById('saveBtn').disabled = true;
    post({ type: 'dynamics-save', data: collectDynamics(), seq: editSeq, auto: auto });
  }

  document.getElementById('saveBtn').addEventListener('click', function () { doSave(); });
  document.getElementById('reloadBtn').addEventListener('click', function () {
    if (saving) return;
    if (dirty) { showConflictBanner(true); return; }
    post({ type: 'reload' });
  });

  window.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      doSave();
    }
  }, true);

  // ================= 横幅 =================

  function clearBanner() { bannerSlot.textContent = ''; }

  function showConflictBanner(manual) {
    bannerSlot.textContent = '';
    var bar = el('div', 'banner');
    bar.appendChild(el('span', null, manual ? '本地参数尚未保存，重载会丢弃这些更改。' : '图谱已被其他客户端更新，本地参数存在未保存更改。'));
    var keep = el('button', 'act', '保留本地');
    keep.addEventListener('click', clearBanner);
    var reload = el('button', 'act secondary', '丢弃本地并重载远端');
    reload.addEventListener('click', function () {
      if (saving) return;
      if (autoSyncTimer) { clearTimeout(autoSyncTimer); autoSyncTimer = null; }
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      clearBanner();
      post({ type: 'reload', discard: true });
    });
    bar.appendChild(keep);
    bar.appendChild(reload);
    bannerSlot.appendChild(bar);
  }

  function showDeletedBanner() {
    bannerSlot.textContent = '';
    var bar = el('div', 'banner');
    bar.appendChild(el('span', null, '该图谱已被其他客户端删除。'));
    var ok = el('button', 'act secondary', '知道了');
    ok.addEventListener('click', clearBanner);
    bar.appendChild(ok);
    bannerSlot.appendChild(bar);
  }

  // ================= 宿主消息 =================

  function applyData(next) {
    data = next || {};
    g = normGraph(data);
    renderDrawer();
    reinit();
  }

  window.addEventListener('message', function (event) {
    var msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'init') {
      clearBanner();
      resetSyncState();
      if (typeof msg.autoSync === 'boolean') autoSyncEnabled = msg.autoSync;
      if (typeof msg.autoSyncDelayMs === 'number') autoSyncDelayMs = clampAutoSyncDelay(msg.autoSyncDelayMs);
      renderAutoSyncToggle();
      if (msg.error) {
        setStatus('加载失败：' + msg.error, true);
      } else {
        applyData(msg.data || {});
        dirty = false;
        post({ type: 'dirty', value: false });
        if (!saving) setStatus('已同步', false);
      }
      return;
    }
    if (msg.type === 'config') {
      if (typeof msg.autoSync === 'boolean') autoSyncEnabled = msg.autoSync;
      if (typeof msg.autoSyncDelayMs === 'number') autoSyncDelayMs = clampAutoSyncDelay(msg.autoSyncDelayMs);
      renderAutoSyncToggle();
      if (!autoSyncEnabled && autoSyncTimer) { clearTimeout(autoSyncTimer); autoSyncTimer = null; }
      if (autoSyncEnabled && dirty && !saving && !autoSyncTimer) scheduleAutoSync(50);
      return;
    }
    if (msg.type === 'save-result') {
      saving = false;
      document.getElementById('saveBtn').disabled = false;
      if (msg.ok) {
        syncedSeq = Math.max(syncedSeq, typeof msg.seq === 'number' ? msg.seq : inFlightSeq);
        if (editSeq > syncedSeq) {
          // 在途期间又有调参：保持脏态并立即追补同步
          dirty = true;
          post({ type: 'dirty', value: true });
          if (autoSyncEnabled) scheduleAutoSync(50);
        } else {
          dirty = false;
          var t = msg.savedAt ? new Date(msg.savedAt) : new Date();
          var hh = ('0' + t.getHours()).slice(-2), mm = ('0' + t.getMinutes()).slice(-2), ss = ('0' + t.getSeconds()).slice(-2);
          setStatus((msg.auto ? '已自动同步 ' : '已保存 ') + hh + ':' + mm + ':' + ss, false);
          post({ type: 'dirty', value: false });
        }
      } else {
        dirty = true;
        setStatus((msg.auto ? '自动同步失败：' : '保存失败：') + (msg.error || '未知错误'), true);
        if (msg.conflict) {
          if (autoSyncTimer) { clearTimeout(autoSyncTimer); autoSyncTimer = null; }
          showConflictBanner();
        } else if (autoSyncEnabled) {
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = setTimeout(function () {
            retryTimer = null;
            if (dirty && !saving) doSave(true);
          }, Math.max(autoSyncDelayMs * 3, 2500));
        }
      }
      return;
    }
    if (msg.type === 'request-save') { doSave(); return; }
    if (msg.type === 'external-change') {
      if (msg.kind === 'deleted') { showDeletedBanner(); return; }
      if (msg.error) { setStatus('重载失败：' + msg.error, true); return; }
      if (msg.data) {
        clearBanner();
        resetSyncState();
        applyData(msg.data);
        dirty = false;
        post({ type: 'dirty', value: false });
        setStatus('已同步远端变更', false);
      } else {
        showConflictBanner();
      }
      return;
    }
  });

  // ================= 启动 =================

  measure();
  st.rafId = requestAnimationFrame(loop);
  renderAutoSyncToggle();
  setStatus('加载中…', false);
  post({ type: 'ready' });
})();
</script>
</body>
</html>`
}
