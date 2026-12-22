/**
 * UniData SQL / openCypher 查询控制台纯 HTML/JS 生成器（零 vscode 依赖，可独立打包与单测）
 *
 * 安全基线：
 * - 严格 CSP：default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-<nonce>';
 * - 零内联事件属性（全部通过 addEventListener 绑定）
 * - 全部动态文本经 escapeHtml 或 textContent 安全渲染
 */

export interface QueryConsolePreset {
    id: string
    mode: 'sql' | 'cypher'
    label: string
    description: string
    query: string
}

export const QUERY_CONSOLE_PRESETS: readonly QueryConsolePreset[] = [
    {
        id: 'list-pointers',
        mode: 'sql',
        label: '列出 Pointer 节点',
        description: 'SQL: 查询最近更新的 Pointer 节点',
        query: 'SELECT id, kind, label, updated_at FROM nodes ORDER BY updated_at DESC LIMIT 50',
    },
    {
        id: 'tabledb-index',
        mode: 'sql',
        label: '统计 TableDB 索引',
        description: 'SQL: 检索 TableDB 别名与 Pointer 映射',
        query: "SELECT alias_uri, pointer_id FROM pointer_aliases WHERE alias_uri LIKE 'unidataset://tables/%' ORDER BY alias_uri ASC LIMIT 50",
    },
    {
        id: 'graph-explore',
        mode: 'cypher',
        label: '图谱关系探索',
        description: 'openCypher: 探索图谱节点与有向关系边',
        query: 'MATCH (a)-[r]->(b) RETURN a.id, a.label, type(r), b.id, b.label LIMIT 50',
    },
]

export function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

export function buildQueryConsoleHtml(nonce: string): string {
    const safeNonce = escapeHtml(nonce)
    const csp = [
        "default-src 'none'",
        "style-src 'unsafe-inline'",
        `script-src 'nonce-${safeNonce}'`,
    ].join('; ')

    const presetButtons = QUERY_CONSOLE_PRESETS.map(p =>
        `<button type="button" class="preset-btn" data-preset-id="${escapeHtml(p.id)}" title="${escapeHtml(p.description)}">${escapeHtml(p.label)}</button>`,
    ).join('')

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>UniStorage 查询控制台 (SQL / openCypher)</title>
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

  .qc-header {
    display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
    padding: 12px 16px 8px; flex: none;
  }
  .qc-title { font-size: 14px; font-weight: 600; }
  .qc-modes {
    display: inline-flex; border-radius: 6px; overflow: hidden;
    border: 1px solid var(--vscode-input-border, rgba(128,128,128,.4));
  }
  .mode-btn {
    border: none; background: transparent; cursor: pointer;
    color: var(--vscode-descriptionForeground);
    padding: 4px 12px; font-size: 12px;
  }
  .mode-btn.active {
    background: var(--vscode-toolbar-activeBackground, rgba(128,128,128,.22));
    color: var(--vscode-foreground);
    font-weight: 600;
  }
  .qc-limit-wrap {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: 12px; color: var(--vscode-descriptionForeground);
  }
  #limitInput {
    width: 72px; padding: 3px 6px; border-radius: 4px;
    border: 1px solid var(--vscode-input-border, rgba(128,128,128,.4));
    background: var(--vscode-input-background); color: var(--vscode-input-foreground);
    font-size: 12px; outline: none;
  }
  #runBtn {
    padding: 5px 14px; border-radius: 4px; border: none; cursor: pointer;
    background: var(--vscode-button-background); color: var(--vscode-button-foreground);
    font-size: 12px; font-weight: 600;
  }
  #runBtn:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
  #runBtn:disabled { opacity: .55; cursor: wait; }
  #status { font-size: 12px; color: var(--vscode-descriptionForeground); margin-left: auto; }
  #status.error { color: var(--vscode-errorForeground); }

  .qc-presets {
    display: flex; align-items: center; gap: 4px; flex-wrap: wrap;
    padding: 0 16px 8px; flex: none;
  }
  .qc-presets-label { font-size: 11px; letter-spacing: .04em; color: var(--vscode-descriptionForeground); margin-right: 4px; }
  .preset-btn {
    border: none; background: transparent;
    color: var(--vscode-textLink-foreground, var(--vscode-foreground));
    border-radius: 4px; padding: 2px 8px; font-size: 12px; cursor: pointer;
  }
  .preset-btn:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,.15)); }

  .qc-editor-wrap { padding: 0 16px 8px; flex: none; display: flex; flex-direction: column; gap: 4px; }
  #queryInput {
    width: 100%; min-height: 92px; max-height: 220px; resize: vertical;
    font-family: var(--vscode-editor-font-family, monospace); font-size: 12.5px; line-height: 1.5;
    padding: 8px 10px; border-radius: 5px; outline: none;
    color: var(--vscode-input-foreground); background: var(--vscode-input-background);
    border: 1px solid var(--vscode-input-border, rgba(128,128,128,.4));
  }
  #queryInput:focus { border-color: var(--accent); }

  .qc-bridge-bar {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    padding: 8px 16px; flex: none;
    border-bottom: 1px solid var(--vscode-widget-border, rgba(128,128,128,.2));
  }
  .act-secondary {
    padding: 4px 11px; border-radius: 4px; cursor: pointer; border: none; font-size: 12px;
    color: var(--vscode-button-secondaryForeground);
    background: var(--vscode-button-secondaryBackground);
  }
  .act-secondary:hover:not(:disabled) {
    background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-secondaryBackground));
  }
  .act-secondary:disabled { opacity: .45; cursor: not-allowed; }
  .qc-uri-badge {
    display: none; font-size: 11px; max-width: 280px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    font-family: var(--vscode-editor-font-family, monospace);
    color: var(--vscode-descriptionForeground);
  }
  .qc-uri-badge.visible { display: inline-block; }
  #resultMeta { font-size: 12px; color: var(--vscode-descriptionForeground); margin-left: auto; }

  .qc-result-wrap { flex: 1; min-height: 0; overflow: auto; padding: 12px 16px 16px; }
  .qc-empty { padding: 24px 12px; text-align: center; color: var(--vscode-descriptionForeground); font-size: 12px; }
  table.qc-table { border-collapse: collapse; width: 100%; font-size: 12.5px; }
  table.qc-table th, table.qc-table td {
    border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.35));
    padding: 5px 9px; text-align: left; vertical-align: top;
    max-width: 360px; word-break: break-word;
  }
  table.qc-table th {
    position: sticky; top: 0;
    background: var(--vscode-editorWidget-background, rgba(128,128,128,.16));
    font-weight: 600; font-size: 11.5px;
  }
  table.qc-table td.idx, table.qc-table th.idx {
    width: 44px; text-align: center; color: var(--vscode-descriptionForeground); font-size: 11px;
  }
</style>
</head>
<body>
<div class="qc-header">
  <span class="qc-title">UniStorage 查询控制台</span>
  <div class="qc-modes" role="group" aria-label="查询模式">
    <button type="button" id="modeSqlBtn" class="mode-btn active" data-mode="sql" title="SQL (只读 SELECT)">SQL</button>
    <button type="button" id="modeCypherBtn" class="mode-btn" data-mode="cypher" title="openCypher (图谱 MATCH)">Cypher</button>
  </div>
  <label class="qc-limit-wrap" title="最大返回行数（1–2000）">
    <span>上限</span>
    <input id="limitInput" type="number" min="1" max="2000" value="200">
  </label>
  <button type="button" id="runBtn" title="运行查询 (Cmd/Ctrl+Enter)">运行</button>
  <span id="status"></span>
</div>
<div class="qc-presets">
  <span class="qc-presets-label">示例</span>
  ${presetButtons}
</div>
<div class="qc-editor-wrap">
  <textarea id="queryInput" spellcheck="false" placeholder="输入只读 SQL（SELECT / WITH / EXPLAIN）或 openCypher（MATCH ... RETURN ...）">${escapeHtml(QUERY_CONSOLE_PRESETS[0]!.query)}</textarea>
</div>
<div class="qc-bridge-bar">
  <button type="button" id="saveAsTableBtn" class="act-secondary" disabled>存为 TableDB 数据表</button>
  <button type="button" id="copyLiveBlockBtn" class="act-secondary" disabled title="复制 UniOffice 活块引用">复制活块引用</button>
  <span id="savedUriBadge" class="qc-uri-badge"></span>
  <span id="resultMeta"></span>
</div>
<div id="resultHost" class="qc-result-wrap">
  <div class="qc-empty">输入查询后按 Cmd/Ctrl+Enter 运行</div>
</div>
<script nonce="${safeNonce}">
(function () {
  'use strict';
  var vscode = acquireVsCodeApi();
  var presets = ${JSON.stringify(QUERY_CONSOLE_PRESETS)};

  var mode = 'sql';
  var running = false;
  var lastResult = null;
  var savedTable = null;

  var modeSqlBtn = document.getElementById('modeSqlBtn');
  var modeCypherBtn = document.getElementById('modeCypherBtn');
  var limitInput = document.getElementById('limitInput');
  var runBtn = document.getElementById('runBtn');
  var statusEl = document.getElementById('status');
  var queryInput = document.getElementById('queryInput');
  var saveAsTableBtn = document.getElementById('saveAsTableBtn');
  var copyLiveBlockBtn = document.getElementById('copyLiveBlockBtn');
  var savedUriBadge = document.getElementById('savedUriBadge');
  var resultMeta = document.getElementById('resultMeta');
  var resultHost = document.getElementById('resultHost');

  function setMode(next) {
    mode = next === 'cypher' ? 'cypher' : 'sql';
    if (modeSqlBtn) modeSqlBtn.className = 'mode-btn' + (mode === 'sql' ? ' active' : '');
    if (modeCypherBtn) modeCypherBtn.className = 'mode-btn' + (mode === 'cypher' ? ' active' : '');
  }

  function setStatus(text, isError) {
    if (!statusEl) return;
    statusEl.textContent = text || '';
    statusEl.className = isError ? 'error' : '';
  }

  function formatCell(val) {
    if (val === null || val === undefined) return '';
    if (typeof val === 'string') return val;
    if (typeof val === 'number' || typeof val === 'boolean') return String(val);
    try { return JSON.stringify(val); } catch (e) { return String(val); }
  }

  function updateBridgeButtons() {
    var hasRows = !!(lastResult && Array.isArray(lastResult.columns) && lastResult.columns.length > 0);
    if (saveAsTableBtn) saveAsTableBtn.disabled = !hasRows;
    if (copyLiveBlockBtn) copyLiveBlockBtn.disabled = !hasRows && !savedTable;
    if (savedUriBadge) {
      if (savedTable && savedTable.protocolUri) {
        savedUriBadge.textContent = savedTable.protocolUri;
        savedUriBadge.title = savedTable.protocolUri;
        savedUriBadge.className = 'qc-uri-badge visible';
      } else {
        savedUriBadge.textContent = '';
        savedUriBadge.className = 'qc-uri-badge';
      }
    }
  }

  function renderResult(res) {
    lastResult = res;
    savedTable = null;
    resultHost.textContent = '';
    var cols = Array.isArray(res.columns) ? res.columns : [];
    var rows = Array.isArray(res.rows) ? res.rows : [];
    var count = typeof res.rowCount === 'number' ? res.rowCount : rows.length;
    var dur = typeof res.durationMs === 'number' ? res.durationMs : 0;
    if (resultMeta) {
      resultMeta.textContent = String(res.mode || mode).toUpperCase() + ' · ' + count + ' 行 · ' + dur + ' ms';
    }
    updateBridgeButtons();

    if (cols.length === 0 || rows.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'qc-empty';
      empty.textContent = '0 行结果';
      resultHost.appendChild(empty);
      return;
    }

    var table = document.createElement('table');
    table.className = 'qc-table';
    var thead = document.createElement('thead');
    var hr = document.createElement('tr');
    var idxTh = document.createElement('th');
    idxTh.className = 'idx';
    idxTh.textContent = '#';
    hr.appendChild(idxTh);
    for (var c = 0; c < cols.length; c++) {
      var th = document.createElement('th');
      th.textContent = String(cols[c]);
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    table.appendChild(thead);

    var tbody = document.createElement('tbody');
    for (var r = 0; r < rows.length; r++) {
      var tr = document.createElement('tr');
      var idxTd = document.createElement('td');
      idxTd.className = 'idx';
      idxTd.textContent = String(r + 1);
      tr.appendChild(idxTd);
      var row = Array.isArray(rows[r]) ? rows[r] : [];
      for (var j = 0; j < cols.length; j++) {
        var td = document.createElement('td');
        td.textContent = formatCell(row[j]);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    resultHost.appendChild(table);
  }

  function runQuery() {
    if (running) return;
    var query = queryInput ? queryInput.value.trim() : '';
    if (!query) {
      setStatus('请输入查询语句', true);
      return;
    }
    var limit = limitInput ? parseInt(limitInput.value, 10) : 200;
    if (!isFinite(limit) || limit <= 0) limit = 200;
    if (limit > 2000) limit = 2000;
    running = true;
    if (runBtn) runBtn.disabled = true;
    setStatus('运行中…', false);
    vscode.postMessage({ type: 'run-query', mode: mode, query: query, limit: limit });
  }

  if (modeSqlBtn) modeSqlBtn.addEventListener('click', function () { setMode('sql'); });
  if (modeCypherBtn) modeCypherBtn.addEventListener('click', function () { setMode('cypher'); });
  if (runBtn) runBtn.addEventListener('click', runQuery);

  var presetBtns = document.querySelectorAll('.preset-btn');
  for (var i = 0; i < presetBtns.length; i++) {
    (function (btn) {
      btn.addEventListener('click', function () {
        var pid = btn.getAttribute('data-preset-id');
        for (var j = 0; j < presets.length; j++) {
          if (presets[j].id === pid) {
            setMode(presets[j].mode);
            if (queryInput) {
              queryInput.value = presets[j].query;
              queryInput.focus();
            }
            break;
          }
        }
      });
    })(presetBtns[i]);
  }

  if (queryInput) {
    queryInput.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        runQuery();
      }
    });
  }

  if (saveAsTableBtn) {
    saveAsTableBtn.addEventListener('click', function () {
      if (!lastResult) return;
      vscode.postMessage({
        type: 'save-as-table',
        columns: lastResult.columns || [],
        rows: lastResult.rows || [],
        mode: lastResult.mode || mode,
        query: queryInput ? queryInput.value.trim() : '',
      });
    });
  }

  if (copyLiveBlockBtn) {
    copyLiveBlockBtn.addEventListener('click', function () {
      vscode.postMessage({
        type: 'copy-live-block',
        id: savedTable ? savedTable.id : '',
        name: savedTable ? savedTable.name : '',
        columns: lastResult ? (lastResult.columns || []) : [],
        rows: lastResult ? (lastResult.rows || []) : [],
        mode: lastResult ? (lastResult.mode || mode) : mode,
        query: queryInput ? queryInput.value.trim() : '',
      });
    });
  }

  window.addEventListener('message', function (event) {
    var msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'query-result') {
      running = false;
      if (runBtn) runBtn.disabled = false;
      if (msg.ok && msg.result) {
        setStatus('', false);
        renderResult(msg.result);
      } else {
        setStatus('查询失败：' + (msg.error || '未知错误'), true);
      }
      return;
    }
    if (msg.type === 'saved-table') {
      if (msg.ok) {
        savedTable = {
          id: String(msg.id || ''),
          name: String(msg.name || ''),
          protocolUri: String(msg.protocolUri || ''),
        };
        updateBridgeButtons();
        setStatus('已保存至 TableDB', false);
      } else if (msg.error) {
        setStatus('保存失败：' + msg.error, true);
      }
      return;
    }
    if (msg.type === 'copied-live-block' && msg.ok) {
      setStatus('已复制活块引用', false);
    }
  });

  updateBridgeButtons();
})();
</script>
</body>
</html>`
}
