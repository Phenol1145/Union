import { svgIcon } from './icons'

export function escapeInspectorHtml(raw: string): string {
    return String(raw || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/**
 * 构建 UniStorage 底部面板（文件快照与属性）Webview HTML
 *
 * 严格遵循 UI 层次规范：
 * - 3 级层次（L1 标题 14px / L2 分区标题 11px / L3 正文 12-13px）
 * - 水平三列紧凑布局（快照 | 属性 | 注释），适配 VS Code BottomPanel
 * - 单主按钮（打开），其余为次级或悬停操作
 * - 仅使用 --vscode-* 主题变量，严格 nonce CSP，零 inline on*，零彩色 emoji
 */
export function buildInspectorHtml(nonce: string, title = 'UniStorage 文件快照与属性'): string {
    const safeNonce = escapeInspectorHtml(nonce)
    const safeTitle = escapeInspectorHtml(title)

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${safeNonce}';" />
<title>${safeTitle}</title>
<style>
  :root {
    --bg: var(--vscode-panel-background, var(--vscode-editor-background));
    --bg-sub: var(--vscode-sideBar-background, var(--vscode-editor-background));
    --fg: var(--vscode-foreground);
    --fg-muted: var(--vscode-descriptionForeground);
    --border: var(--vscode-panel-border, var(--vscode-widget-border));
    --input-bg: var(--vscode-input-background);
    --input-fg: var(--vscode-input-foreground);
    --input-border: var(--vscode-input-border, var(--border));
    --btn-bg: var(--vscode-button-background);
    --btn-fg: var(--vscode-button-foreground);
    --btn-hover: var(--vscode-button-hoverBackground);
    --btn-sec-bg: var(--vscode-button-secondaryBackground);
    --btn-sec-fg: var(--vscode-button-secondaryForeground);
    --btn-sec-hover: var(--vscode-button-secondaryHoverBackground);
    --focus: var(--vscode-focusBorder);
    --hover: var(--vscode-list-hoverBackground);
    --err: var(--vscode-errorForeground);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
    font-size: var(--vscode-font-size, 13px);
    overflow-x: hidden;
  }
  .hidden { display: none !important; }
  .ins-empty {
    height: 100%;
    min-height: 84px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    color: var(--fg-muted);
    font-size: 12px;
    text-align: center;
  }
  .ins-grid {
    display: grid;
    grid-template-columns: minmax(220px, 1.05fr) minmax(260px, 1.35fr) minmax(220px, 1fr);
    gap: 16px;
    padding: 12px 16px;
    height: 100%;
    align-items: start;
  }
  @media (max-width: 780px) {
    .ins-grid {
      grid-template-columns: 1fr;
      gap: 12px;
    }
  }
  .ins-col {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .ins-l2 {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: .04em;
    text-transform: uppercase;
    color: var(--fg-muted);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .ins-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--fg);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ins-meta-line {
    font-size: 12px;
    color: var(--fg-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ins-id-row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--bg-sub);
    min-width: 0;
  }
  .ins-id-code {
    flex: 1 1 auto;
    min-width: 0;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11px;
    color: var(--fg);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ins-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
  }
  button {
    font: inherit;
    font-size: 12px;
    padding: 4px 10px;
    border-radius: 4px;
    border: 1px solid transparent;
    cursor: pointer;
    background: var(--btn-sec-bg);
    color: var(--btn-sec-fg);
    white-space: nowrap;
  }
  button:hover { background: var(--btn-sec-hover); }
  button:focus-visible { outline: 1px solid var(--focus); outline-offset: 1px; }
  button.primary {
    background: var(--btn-bg);
    color: var(--btn-fg);
  }
  button.primary:hover { background: var(--btn-hover); }
  button.compact {
    padding: 2px 8px;
    font-size: 11px;
  }
  button.ghost {
    background: transparent;
    color: var(--fg-muted);
    padding: 2px 6px;
    font-size: 11px;
  }
  button.ghost:hover {
    background: var(--hover);
    color: var(--fg);
  }
  input[type="text"], select, textarea {
    font: inherit;
    font-size: 12px;
    background: var(--input-bg);
    color: var(--input-fg);
    border: 1px solid var(--input-border);
    border-radius: 4px;
    padding: 4px 8px;
    min-width: 0;
  }
  input[type="text"]:focus, select:focus, textarea:focus {
    outline: 1px solid var(--focus);
    outline-offset: -1px;
  }
  .ins-std-fields {
    display: grid;
    grid-template-columns: 1fr 90px;
    gap: 6px;
  }
  .ins-props-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 120px;
    overflow-y: auto;
  }
  .ins-prop-row {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .ins-prop-row .ins-prop-k {
    width: 38%;
    flex: 0 0 38%;
  }
  .ins-prop-row .ins-prop-v {
    flex: 1 1 auto;
  }
  .ins-prop-rm {
    opacity: 0;
    transition: opacity .12s ease;
  }
  .ins-prop-row:hover .ins-prop-rm,
  .ins-prop-row:focus-within .ins-prop-rm {
    opacity: 1;
  }
  .ins-note-area {
    width: 100%;
    min-height: 112px;
    resize: vertical;
    line-height: 1.45;
  }
  .ins-save-status {
    font-size: 11px;
    color: var(--fg-muted);
    font-weight: 400;
    text-transform: none;
    letter-spacing: 0;
  }
  .ins-save-status.err { color: var(--err); }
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
  .ins-l2-title {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .ins-l2-right {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
</style>
</head>
<body>
  <div id="insEmpty" class="ins-empty">在 UniStorage 工作台或侧边栏选中文件/文件夹以查看快照与编辑属性</div>

  <div id="insContent" class="ins-grid hidden">
    <!-- Left Column: Snapshot -->
    <section class="ins-col" aria-label="文件快照">
      <div class="ins-l2"><span class="ins-l2-title">${svgIcon('inspector', 'us-ico-sm')}<span>文件快照</span></span></div>
      <div id="insTitle" class="ins-title"></div>
      <div id="insMetaLine" class="ins-meta-line"></div>
      <div class="ins-id-row">
        <code id="insPhysicalId" class="ins-id-code" data-physical-id=""></code>
        <button id="btnInsCopyId" class="compact us-btn-ico" type="button" title="复制物理唯一标识">${svgIcon('copy', 'us-ico-sm')}<span>复制</span></button>
      </div>
      <div class="ins-actions">
        <button id="btnInsOpen" class="primary us-btn-ico" type="button">${svgIcon('open-file', 'us-ico-sm')}<span>打开</span></button>
        <button id="btnInsLocate" class="us-btn-ico" type="button">${svgIcon('locate', 'us-ico-sm')}<span>定位物理位置</span></button>
        <button id="btnInsReveal" class="us-btn-ico" type="button">${svgIcon('folder', 'us-ico-sm')}<span>在系统中显示</span></button>
      </div>
    </section>

    <!-- Middle Column: Obsidian-style Properties -->
    <section class="ins-col" aria-label="属性">
      <div class="ins-l2">
        <span class="ins-l2-title">${svgIcon('list', 'us-ico-sm')}<span>属性</span></span>
        <div class="ins-l2-right">
          <button id="btnInsSave" class="ghost us-btn-ico" type="button" title="立即保存属性与注释">${svgIcon('save', 'us-ico-sm')}<span>保存</span></button>
          <button id="btnInsAddProp" class="ghost us-btn-ico" type="button" title="添加自定义属性">${svgIcon('add', 'us-ico-sm')}<span>添加属性</span></button>
        </div>
      </div>
      <div class="ins-std-fields">
        <select id="insStatus" aria-label="整理状态">
          <option value="">未分类</option>
          <option value="inbox">待整理</option>
          <option value="curated">已整理</option>
          <option value="archived">已封存</option>
        </select>
        <select id="insRating" aria-label="评分">
          <option value="0">无评分</option>
          <option value="1">1 星</option>
          <option value="2">2 星</option>
          <option value="3">3 星</option>
          <option value="4">4 星</option>
          <option value="5">5 星</option>
        </select>
      </div>
      <input id="insTags" type="text" placeholder="标签（逗号分隔）" aria-label="标签" />
      <div id="insPropsList" class="ins-props-list"></div>
      <datalist id="insMetaKeysList"></datalist>
    </section>

    <!-- Right Column: Note -->
    <section class="ins-col" aria-label="注释">
      <div class="ins-l2">
        <span class="ins-l2-title">${svgIcon('edit', 'us-ico-sm')}<span>注释</span></span>
        <span id="insSaveStatus" class="ins-save-status"></span>
      </div>
      <textarea id="insNote" class="ins-note-area" placeholder="为该文件或文件夹记录注释（自动保存）" aria-label="注释"></textarea>
    </section>
  </div>

<script nonce="${safeNonce}">
(function () {
  var vscode = acquireVsCodeApi();

  var SPACE_LABELS = { materials: 'Materials', workspace: 'Workspace', product: 'Product' };

  var state = {
    entry: null,
    meta: null,
    metaKeys: [],
    saving: false,
    savedAt: null,
    error: null,
    draftProps: [],
    dirty: false
  };

  var saveTimer = null;

  function post(type, payload) {
    vscode.postMessage(Object.assign({ type: type }, payload || {}));
  }

  function formatBytes(n) {
    if (typeof n !== 'number' || !isFinite(n) || n < 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function formatRelTime(ms) {
    if (!ms) return '';
    var diff = Date.now() - ms;
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
    if (diff < 2592000000) return Math.floor(diff / 86400000) + ' 天前';
    var d = new Date(ms);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function formatFullTime(ms) {
    if (!ms) return '';
    try { return new Date(ms).toLocaleString(); } catch (e) { return ''; }
  }

  function setStatus(text, isErr) {
    var el = document.getElementById('insSaveStatus');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('err', Boolean(isErr));
  }

  function syncDatalist() {
    var dl = document.getElementById('insMetaKeysList');
    if (!dl) return;
    dl.textContent = '';
    (state.metaKeys || []).forEach(function (k) {
      var opt = document.createElement('option');
      opt.value = k;
      dl.appendChild(opt);
    });
  }

  function collectPayload() {
    if (!state.entry) return null;
    var statusEl = document.getElementById('insStatus');
    var ratingEl = document.getElementById('insRating');
    var tagsEl = document.getElementById('insTags');
    var noteEl = document.getElementById('insNote');
    var props = {};
    (state.draftProps || []).forEach(function (pair) {
      var k = String(pair.key || '').trim();
      var v = String(pair.value || '').trim();
      if (!k) return;
      if (v === 'true') props[k] = true;
      else if (v === 'false') props[k] = false;
      else if (v !== '' && !isNaN(Number(v)) && /^-?\\d+(\\.\\d+)?$/.test(v)) props[k] = Number(v);
      else props[k] = v;
    });
    var tags = String(tagsEl ? tagsEl.value : '')
      .split(/[,，]/)
      .map(function (t) { return t.trim(); })
      .filter(Boolean);
    var ratingNum = Number(ratingEl ? ratingEl.value : 0) || 0;
    return {
      physicalId: state.entry.physicalId,
      entryKind: state.entry.kind === 'folder' || state.entry.kind === 'dir' ? 'folder' : (state.entry.materialId ? 'material' : 'file'),
      status: statusEl && statusEl.value ? statusEl.value : undefined,
      rating: ratingNum > 0 ? ratingNum : undefined,
      tags: tags,
      note: noteEl ? noteEl.value : '',
      properties: props
    };
  }

  function scheduleSave(immediate) {
    if (!state.entry) return;
    state.dirty = true;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    setStatus(immediate ? '保存中…' : '待保存…', false);
    var delay = immediate ? 0 : 700;
    saveTimer = setTimeout(function () {
      saveTimer = null;
      var payload = collectPayload();
      if (!payload) return;
      setStatus('保存中…', false);
      post('metaUpsert', payload);
    }, delay);
  }

  function renderPropsList() {
    var list = document.getElementById('insPropsList');
    if (!list) return;
    list.textContent = '';
    (state.draftProps || []).forEach(function (pair, idx) {
      var row = document.createElement('div');
      row.className = 'ins-prop-row';

      var kInp = document.createElement('input');
      kInp.type = 'text';
      kInp.className = 'ins-prop-k';
      kInp.setAttribute('list', 'insMetaKeysList');
      kInp.placeholder = '属性键';
      kInp.value = pair.key || '';
      kInp.addEventListener('input', function (e) {
        state.draftProps[idx].key = e.target.value;
        scheduleSave(false);
      });

      var vInp = document.createElement('input');
      vInp.type = 'text';
      vInp.className = 'ins-prop-v';
      vInp.placeholder = '属性值';
      vInp.value = pair.value || '';
      vInp.addEventListener('input', function (e) {
        state.draftProps[idx].value = e.target.value;
        scheduleSave(false);
      });

      var rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'ghost ins-prop-rm';
      rmBtn.textContent = 'x';
      rmBtn.title = '移除属性';
      rmBtn.addEventListener('click', function () {
        state.draftProps.splice(idx, 1);
        renderPropsList();
        scheduleSave(true);
      });

      row.appendChild(kInp);
      row.appendChild(vInp);
      row.appendChild(rmBtn);
      list.appendChild(row);
    });
  }

  function render() {
    var emptyEl = document.getElementById('insEmpty');
    var contentEl = document.getElementById('insContent');
    if (!state.entry) {
      if (emptyEl) emptyEl.classList.remove('hidden');
      if (contentEl) contentEl.classList.add('hidden');
      return;
    }
    if (emptyEl) emptyEl.classList.add('hidden');
    if (contentEl) contentEl.classList.remove('hidden');

    var e = state.entry;
    var titleEl = document.getElementById('insTitle');
    if (titleEl) {
      titleEl.textContent = e.title || e.name || e.relPath || e.physicalId;
      titleEl.title = e.relPath || e.physicalId;
    }

    var metaParts = [SPACE_LABELS[e.space] || e.space];
    if (e.zoneName || e.zoneSlug) metaParts.push(e.zoneName || e.zoneSlug);
    var sz = formatBytes(e.sizeBytes);
    if (sz) metaParts.push(sz);
    var relT = formatRelTime(e.mtimeMs);
    if (relT) metaParts.push(relT);
    var metaLineEl = document.getElementById('insMetaLine');
    if (metaLineEl) {
      metaLineEl.textContent = metaParts.join(' · ');
      metaLineEl.title = e.mtimeMs ? (e.relPath + ' · ' + formatFullTime(e.mtimeMs)) : (e.relPath || '');
    }

    var idEl = document.getElementById('insPhysicalId');
    if (idEl) {
      idEl.textContent = e.physicalId || '';
      idEl.title = e.physicalId || '';
      idEl.setAttribute('data-physical-id', e.physicalId || '');
    }

    var srcMeta = state.meta || {};
    var statusVal = srcMeta.status !== undefined ? srcMeta.status : (e.status || e.triageStatus || '');
    var ratingVal = srcMeta.rating !== undefined ? srcMeta.rating : (e.rating || 0);
    var tagsArr = Array.isArray(srcMeta.tags) ? srcMeta.tags : (Array.isArray(e.tags) ? e.tags : []);
    var noteVal = srcMeta.note !== undefined ? srcMeta.note : (e.note || '');
    var propsObj = (srcMeta.properties && typeof srcMeta.properties === 'object')
      ? srcMeta.properties
      : ((e.properties && typeof e.properties === 'object') ? e.properties : {});

    var statusEl = document.getElementById('insStatus');
    if (statusEl) statusEl.value = statusVal || '';
    var ratingEl = document.getElementById('insRating');
    if (ratingEl) ratingEl.value = String(ratingVal || 0);
    var tagsEl = document.getElementById('insTags');
    if (tagsEl) tagsEl.value = tagsArr.join(', ');
    var noteEl = document.getElementById('insNote');
    if (noteEl && noteEl.value !== noteVal) noteEl.value = noteVal;

    state.draftProps = Object.keys(propsObj).map(function (k) {
      var v = propsObj[k];
      return { key: k, value: Array.isArray(v) ? v.join(', ') : String(v) };
    });
    renderPropsList();
    syncDatalist();

    if (state.error) setStatus(state.error, true);
    else if (state.saving) setStatus('保存中…', false);
    else if (state.savedAt) setStatus('已保存', false);
    else setStatus('', false);
  }

  function bindEvents() {
    var btnCopy = document.getElementById('btnInsCopyId');
    if (btnCopy) {
      btnCopy.addEventListener('click', function () {
        if (!state.entry) return;
        post('copyPhysicalId', { physicalId: state.entry.physicalId });
      });
    }
    var btnOpen = document.getElementById('btnInsOpen');
    if (btnOpen) {
      btnOpen.addEventListener('click', function () {
        if (!state.entry) return;
        post('openEntry', { entry: state.entry });
      });
    }
    var btnLocate = document.getElementById('btnInsLocate');
    if (btnLocate) {
      btnLocate.addEventListener('click', function () {
        if (!state.entry) return;
        post('locatePhysical', { entry: state.entry });
      });
    }
    var btnReveal = document.getElementById('btnInsReveal');
    if (btnReveal) {
      btnReveal.addEventListener('click', function () {
        if (!state.entry) return;
        post('revealInOs', { space: state.entry.space, relPath: state.entry.relPath });
      });
    }
    var statusEl = document.getElementById('insStatus');
    if (statusEl) statusEl.addEventListener('change', function () { scheduleSave(true); });
    var ratingEl = document.getElementById('insRating');
    if (ratingEl) ratingEl.addEventListener('change', function () { scheduleSave(true); });
    var tagsEl = document.getElementById('insTags');
    if (tagsEl) tagsEl.addEventListener('input', function () { scheduleSave(false); });
    var noteEl = document.getElementById('insNote');
    if (noteEl) noteEl.addEventListener('input', function () { scheduleSave(false); });
    var btnAddProp = document.getElementById('btnInsAddProp');
    if (btnAddProp) {
      btnAddProp.addEventListener('click', function () {
        state.draftProps.push({ key: '', value: '' });
        renderPropsList();
      });
    }
    var btnSave = document.getElementById('btnInsSave');
    if (btnSave) {
      btnSave.addEventListener('click', function () {
        scheduleSave(true);
      });
    }
  }

  window.addEventListener('message', function (event) {
    var msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'state' && msg.state) {
      var prevId = state.entry ? state.entry.physicalId : null;
      var nextId = msg.state.entry ? msg.state.entry.physicalId : null;
      var switched = prevId !== nextId;
      state.entry = msg.state.entry || null;
      state.meta = msg.state.meta || null;
      state.metaKeys = Array.isArray(msg.state.metaKeys) ? msg.state.metaKeys : [];
      state.saving = Boolean(msg.state.saving);
      state.savedAt = msg.state.savedAt || null;
      state.error = msg.state.error || null;
      if (switched) {
        if (saveTimer) {
          clearTimeout(saveTimer);
          saveTimer = null;
        }
        state.dirty = false;
      }
      render();
    }
  });

  window.addEventListener('error', function (ev) {
    setStatus(ev && ev.message ? ev.message : '视图脚本异常', true);
  });

  function init() {
    bindEvents();
    render();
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
