import { BASE_CSS, ICONS, WEBVIEW_BOOTSTRAP, cspMeta, generateNonce, serializeBootData } from './uiShared'

/**
 * 复习会话 Webview HTML 生成（纯函数，可被 scripts/verify-html.mjs 直接校验）
 *
 * - Lecture-first 复习会话：展示当前 Lecture 与所属全部 Lecture pills（共享关系一目了然）
 * - 三阶段会话（session.phase）：start -> reviewing -> finished
 * - 内联快速编辑（Quick Edit）：E 键打开，⌘S 保存
 */

export interface ReviewItemState {
    cardId: string
    noteId: string
    front: string
    back: string
    sourcePointer?: string
    flag: number
    ord: number
    /** 笔记元数据（快速编辑用） */
    modelId: string
    deckId: string
    lectureIds?: string[]
    lectureNames?: string[]
    fields: Record<string, string>
    tags: string[]
    modelFields: string[]
    previews: Record<'1' | '2' | '3' | '4', { intervalText: string; nextState: string }>
}

/** 使用模式会话统计（开始 -> 复习中 -> 结束 三阶段状态机） */
export interface ReviewSessionState {
    phase: 'start' | 'reviewing' | 'finished'
    total: number
    done: number
    remaining: number
    ratings: { 1: number; 2: number; 3: number; 4: number }
    buried: number
    suspended: number
    startedAt: number | null
    finishedAt: number | null
}

export interface ReviewState {
    deckName: string
    lectureId?: string
    counts: { new: number; learning: number; due: number }
    queueCount?: number
    totalInDeck?: number
    lectures?: Array<{ id: string; name: string }>
    decks: Array<{ id: string; name: string }>
    models: Array<{ id: string; name: string; type: string; fields: string[] }>
    item: ReviewItemState | null
    flipped: boolean
    canUndo: boolean
    session?: ReviewSessionState
    message?: string
}

export function renderReviewHtml(initial: ReviewState, nonce: string = generateNonce()): string {
    const bootData = serializeBootData(initial)
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
${cspMeta(nonce)}
<title>UniAnki 复习</title>
<style>
${BASE_CSS}
body { display: flex; flex-direction: column; height: 100vh; }
#ucHeader {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap; flex-shrink: 0;
  padding: 8px 14px; border-bottom: 1px solid var(--vscode-panel-border, #ddd);
  background: var(--vscode-sideBar-background, transparent);
}
#ucDeckName { font-weight: 600; font-size: 14px; }
.uc-count { font-size: 12px; color: var(--vscode-descriptionForeground, #777); font-variant-numeric: tabular-nums; }
.uc-lec-pills { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.uc-lec-pill {
  font-size: 11px; padding: 1px 7px; border-radius: 999px;
  background: var(--vscode-badge-background, rgba(128,128,128,.2));
  color: var(--vscode-badge-foreground, #333);
  white-space: nowrap; max-width: 180px; overflow: hidden; text-overflow: ellipsis;
}
.uc-lec-shared {
  font-size: 11px; padding: 1px 7px; border-radius: 999px;
  border: 1px solid var(--vscode-focusBorder, #4f46e5);
  color: var(--vscode-foreground, #333);
  white-space: nowrap;
}
.uc-hdr-actions { display: inline-flex; align-items: center; gap: 4px; }
.uc-hdr-actions select { font-size: 12px; }
#ucMsg {
  display: none; padding: 6px 14px; font-size: 12px; flex-shrink: 0;
  border-bottom: 1px solid var(--vscode-inputValidation-warningBorder, #ddd);
  background: var(--vscode-inputValidation-warningBackground, rgba(180,83,9,.12));
}
#ucMsg:not(:empty) { display: block; }
.uc-modebar {
  display: inline-flex; gap: 3px; align-items: center; padding: 2px;
  border: 1px solid var(--vscode-panel-border, #ddd); border-radius: 6px;
}
.uc-mode {
  border: none; background: transparent; padding: 3px 9px; border-radius: 4px; font-size: 11px;
  color: var(--vscode-foreground, #333);
}
.uc-mode.uc-mode-on { background: var(--uc-accent); color: var(--vscode-button-foreground, #fff); font-weight: 600; }
#ucProgress {
  display: flex; align-items: center; gap: 12px; flex-shrink: 0;
  padding: 8px 16px 0;
}
#ucProgressTrack {
  flex: 1; height: 4px; border-radius: 2px; overflow: hidden;
  background: var(--vscode-editorWidget-border, rgba(128,128,128,.22));
}
#ucProgressFill {
  height: 100%; width: 0%; border-radius: 2px;
  background: var(--vscode-progressBar-background, var(--uc-accent)); transition: width .25s ease;
}
#ucProgressText { font-size: 12px; color: var(--vscode-descriptionForeground, #777); white-space: nowrap; font-variant-numeric: tabular-nums; }
#ucStage {
  flex: 1; min-height: 0; display: flex; align-items: flex-start; justify-content: center;
  padding: 24px 32px; overflow-y: auto; position: relative;
}
#ucCardBox { max-width: 760px; width: 100%; margin: auto; }
#ucCard {
  max-width: 760px; width: 100%; min-height: 220px;
  border: 1px solid var(--vscode-panel-border, #ddd); border-radius: 8px;
  background: var(--vscode-editor-background, #fff);
  padding: 32px; cursor: pointer; user-select: none;
}
#ucCard .uc-face { display: none; }
#ucCard.flipped #ucFront { display: none; }
#ucCard.flipped #ucBackFace { display: block; }
#ucCard:not(.flipped) #ucFront { display: block; }
#ucFooter {
  display: flex; align-items: center; justify-content: center; gap: 8px;
  flex-wrap: wrap; flex-shrink: 0;
  padding: 12px 16px; border-top: 1px solid var(--vscode-panel-border, #ddd);
}
#ucFooter:empty { display: none; }
#ucFooter .uc-rate {
  min-width: 105px; max-width: 175px; flex: 1 1 110px;
  padding: 8px 10px; display: flex; flex-direction: column; gap: 2px; align-items: center;
  font-size: 13px; border-top-width: 2px;
}
#ucFlipBtn { min-width: 220px; }
.uc-rate small { font-size: 11px; opacity: .75; font-variant-numeric: tabular-nums; }
.uc-rate-1 { border-top-color: var(--vscode-errorForeground, #b91c1c); }
.uc-rate-2 { border-top-color: var(--vscode-editorWarning-foreground, #b45309); }
.uc-rate-3 { background: var(--vscode-button-background, #4f46e5); color: var(--vscode-button-foreground, #fff); }
.uc-rate-4 { border-top-color: var(--vscode-testing-iconPassed, #059669); }
#ucStart { max-width: 480px; width: 100%; margin: auto; text-align: center; }
.uc-start-title { font-size: 15px; font-weight: 600; margin: 0 0 16px; }
.uc-start-sub { font-size: 12px; color: var(--vscode-descriptionForeground, #777); margin: 8px 0 0; }
.uc-hero-num { font-size: 40px; font-weight: 600; line-height: 1; font-variant-numeric: tabular-nums; }
.uc-hero-label { font-size: 12px; color: var(--vscode-descriptionForeground, #777); margin-top: 4px; }
.uc-pills { display: flex; gap: 12px; flex-wrap: wrap; justify-content: center; margin: 12px 0 0; }
.uc-pill { font-size: 12px; color: var(--vscode-descriptionForeground, #777); font-variant-numeric: tabular-nums; }
.uc-start-actions { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; margin: 24px 0 0; }
#ucStartBtn { font-size: 13px; padding: 7px 20px; }
#ucStartEmpty { margin-top: 8px; }
#ucStartEmpty .uc-start-empty-line { font-size: 13px; color: var(--vscode-descriptionForeground, #777); margin: 8px 0 0; }
#ucFinished { max-width: 560px; width: 100%; margin: auto; text-align: center; }
#ucFinished h2 { margin: 0; font-size: 15px; font-weight: 600; }
.uc-fin-grid {
  display: grid; grid-template-columns: repeat(2, minmax(180px, 1fr)); gap: 16px 24px;
  text-align: left; margin: 24px 0 0;
}
.uc-fin-cell { padding: 0; }
.uc-fin-label { font-size: 11px; font-weight: 600; letter-spacing: .04em; color: var(--vscode-descriptionForeground, #777); }
.uc-fin-value { font-size: 13px; margin-top: 4px; font-variant-numeric: tabular-nums; }
.uc-src { margin-top: 24px; font-size: 12px; color: var(--vscode-descriptionForeground, #777); }
.uc-src a { cursor: pointer; color: var(--vscode-textLink-foreground, inherit); }
.uc-src a:hover { text-decoration: underline; }
#ucQuickEdit {
  display: none; position: fixed; inset: 0; z-index: 30;
  align-items: flex-start; justify-content: center;
  background: rgba(0,0,0,.35); padding: 28px 16px; overflow-y: auto;
}
#ucQuickEdit.open { display: flex; }
#ucQuickEdit .uc-qe-card {
  width: 560px; max-width: 96%;
  background: var(--vscode-editor-background, #fff);
  border: 1px solid var(--vscode-panel-border, #ddd); border-radius: 10px;
  box-shadow: 0 10px 36px rgba(0,0,0,.28);
  padding: 16px 18px; display: flex; flex-direction: column; gap: 10px;
}
.uc-qe-head { display: flex; align-items: center; gap: 8px; }
.uc-qe-head h3 { margin: 0; font-size: 14px; flex: 1; }
#ucQeFields { display: flex; flex-direction: column; gap: 8px; }
#ucQeFields textarea { min-height: 64px; resize: vertical; font-family: inherit; }
.uc-qe-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.uc-qe-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
</style>
</head>
<body>
<div id="ucHeader">
  <div id="ucModeBar" class="uc-modebar">
    <button id="ucModeUse" class="uc-mode uc-mode-on" title="当前：使用模式（学习 / 复习）">使用模式</button>
    <button id="ucModeEdit" class="uc-mode" title="切换到编辑模式（卡片浏览器）">编辑模式</button>
  </div>
  <span id="ucDeckName">Lecture</span>
  <span class="uc-count" id="ucCounts"></span>
  <div id="ucCardLectures" class="uc-lec-pills"></div>
  <span style="flex:1"></span>
  <div class="uc-hdr-actions">
    <button id="ucUndoBtn" class="uc-ghost" title="撤销上次作答 (Z / Cmd+Z)">撤销</button>
    <span id="ucCardActions" class="uc-hdr-actions">
      <select id="ucFlagSel" title="旗帜标记 (0-7)">
        <option value="0">无旗标</option><option value="1">[红]</option><option value="2">[橙]</option>
        <option value="3">[绿]</option><option value="4">[蓝]</option><option value="5">[紫]</option>
        <option value="6">[黄]</option><option value="7">[黑]</option>
      </select>
      <button id="ucBuryBtn" class="uc-ghost" title="埋藏到明天 (B)">埋藏</button>
      <button id="ucSuspendBtn" class="uc-ghost" title="暂停/中止该卡片 (S)">暂停</button>
      <button id="ucEditBtn" class="uc-ghost" title="快速编辑笔记 (E)">编辑</button>
      <button id="ucEndBtn" title="结束本轮复习并查看摘要">结束本轮</button>
    </span>
  </div>
</div>
<div id="ucProgress" style="display:none">
  <div id="ucProgressTrack"><div id="ucProgressFill"></div></div>
  <span id="ucProgressText"></span>
</div>
<div id="ucMsg"></div>
<div id="ucStage">
  <div id="ucCardBox" style="max-width:760px;width:100%">
    <div id="ucCard">
      <div id="ucFront" class="uc-face uc-cardface"></div>
      <div id="ucBackFace" class="uc-face uc-cardface"></div>
      <div id="ucSrc" class="uc-src"></div>
    </div>
  </div>
  <div id="ucStart" style="display:none">
    <div class="uc-start-title" id="ucStartDeck">Lecture</div>
    <div id="ucStartReady">
      <div class="uc-hero-num" id="ucPillQueue">0</div>
      <div class="uc-hero-label">本轮待学</div>
      <div class="uc-pills">
        <span class="uc-pill" id="ucPillNew">新卡 0</span>
        <span class="uc-pill" id="ucPillLearn">学习中 0</span>
        <span class="uc-pill" id="ucPillDue">待复习 0</span>
        <span class="uc-pill" id="ucPillTotal">共 0 张</span>
      </div>
      <div class="uc-start-actions">
        <button class="primary" id="ucStartBtn" title="Space 翻面 · 1-4 评分 · B 埋藏 · S 暂停">开始学习 / 复习</button>
        <button id="ucStartEditBtn" class="uc-ghost" title="在卡片浏览器中编辑当前 Lecture">编辑模式</button>
      </div>
      <div id="ucStartHint" class="uc-start-sub"></div>
    </div>
    <div id="ucStartEmpty" style="display:none">
      <div class="uc-start-empty-line">暂无待学卡片</div>
      <div class="uc-start-actions">
        <button class="primary" id="ucSeedBtn">导入演示牌组</button>
        <button id="ucNewDeckBtn">新建 Lecture</button>
        <button id="ucEmptyEditBtn" class="uc-ghost">进入编辑模式</button>
      </div>
    </div>
  </div>
  <div id="ucFinished" style="display:none">
    <h2>本轮学习完成</h2>
    <div class="uc-fin-grid" id="ucFinGrid"></div>
    <div class="uc-start-actions">
      <button class="primary" id="ucRestartBtn">再来一轮</button>
      <button id="ucBackStartBtn">返回开始页</button>
      <button id="ucFinEditBtn" class="uc-ghost">编辑模式</button>
      <button id="ucStatsBtn" class="uc-ghost">查看统计</button>
    </div>
  </div>
</div>
<div id="ucFooter"></div>
<div id="ucQuickEdit">
  <div class="uc-qe-card">
    <div class="uc-qe-head">
      <h3 id="ucQeTitle" class="uc-h1">编辑卡片</h3>
      <button id="ucQeClose" class="uc-icon-btn" title="关闭 (Esc)" aria-label="关闭">${ICONS.close}</button>
    </div>
    <div class="uc-qe-row">
      <div class="uc-form-row"><label>牌组</label><select id="ucQeDeck"></select></div>
      <div class="uc-form-row"><label>类型</label><select id="ucQeModel"></select></div>
    </div>
    <div id="ucQeFields"></div>
    <div class="uc-form-row"><label>标签</label><input id="ucQeTags" placeholder="空格分隔" /></div>
    <div class="uc-form-row"><label>来源</label><input id="ucQeSource" placeholder="src/notes/euler.md" title="sourcePointer（可选来源指针）" /></div>
    <div class="uc-qe-actions">
      <button class="primary" id="ucQeSave" title="⌘S">保存并刷新</button>
      <button id="ucQeCancel" title="Esc">取消 (Esc)</button>
      <span style="flex:1"></span>
      <button id="ucQeBrowserBtn" class="uc-ghost">在卡片浏览器中打开</button>
    </div>
  </div>
</div>
<script nonce="${nonce}">
${WEBVIEW_BOOTSTRAP}
let state = ${bootData};
let quickEditOpen = false;   // 快速编辑抽屉开合
let rateBusy = false;        // 双击防抖：rate 发出后锁定，收到新 state 解锁
let qe = null;               // 快速编辑工作副本

function el(id) { return document.getElementById(id); }
function esc(s) { return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function isTypingTarget(t) { return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT'); }

/** 会话状态（缺省回退为空 start 态，保证迟到/旧状态不炸） */
function session() {
  return state.session || { phase: 'start', total: 0, done: 0, remaining: 0,
    ratings: { 1: 0, 2: 0, 3: 0, 4: 0 }, buried: 0, suspended: 0, startedAt: null, finishedAt: null };
}
function phase() { return session().phase || 'start'; }

/** 用时格式化：62_000 -> '1 分 2 秒' */
function fmtDur(ms) {
  if (!(ms >= 0)) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return s + ' 秒';
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return m + ' 分' + (r > 0 ? ' ' + r + ' 秒' : '');
  const h = Math.floor(m / 60);
  return h + ' 时 ' + (m % 60) + ' 分';
}

/** 翻面：纯本地状态切换；文本选中或点击嵌套交互元素时不触发 */
function doFlip(ev) {
  if (phase() !== 'reviewing' || !state.item || state.flipped) return;
  if (ev && ev.target && ev.target.closest && ev.target.closest('a, button, input, textarea, select')) return;
  if (typeof window.getSelection === 'function') {
    const sel = window.getSelection();
    if (sel && String(sel)) return;
  }
  state.flipped = true;
  render();
}

/** 评分（带双击防抖） */
function postRate(rating) {
  if (rateBusy || phase() !== 'reviewing' || !state.item) return;
  rateBusy = true;
  post({ type: 'rate', rating: Number(rating) });
}

// ---------- 快速编辑（Quick Edit） ----------

function openQuickEdit() {
  if (phase() !== 'reviewing' || !state.item) return;
  qe = {
    noteId: state.item.noteId,
    modelId: state.item.modelId,
    deckId: state.item.deckId,
    lectureIds: (state.item.lectureIds || []).slice(),
    fields: Object.assign({}, state.item.fields),
    tags: (state.item.tags || []).join(' '),
    sourcePointer: state.item.sourcePointer || '',
  };
  quickEditOpen = true;
  renderQuickEdit();
}

function closeQuickEdit() {
  quickEditOpen = false;
  qe = null;
  el('ucQuickEdit').classList.remove('open');
}

function renderQuickEdit() {
  const box = el('ucQuickEdit');
  if (!quickEditOpen || !qe) { box.classList.remove('open'); return; }
  box.classList.add('open');
  el('ucQeTitle').textContent = '编辑卡片';
  el('ucQeDeck').innerHTML = (state.decks || []).map((d) =>
    '<option value="' + esc(d.id) + '"' + (d.id === qe.deckId ? ' selected' : '') + '>' + esc(d.name) + '</option>').join('');
  el('ucQeModel').innerHTML = (state.models || []).map((m) =>
    '<option value="' + esc(m.id) + '"' + (m.id === qe.modelId ? ' selected' : '') + '>' + esc(m.name) + '</option>').join('');
  const model = (state.models || []).find((m) => m.id === qe.modelId);
  const names = model ? model.fields : Object.keys(qe.fields);
  el('ucQeFields').innerHTML = names.map((name) =>
    '<div class="uc-form-row"><label>' + esc(name) + '</label><textarea data-field="' + esc(name) + '">'
    + esc(qe.fields[name] || '') + '</textarea></div>').join('');
  el('ucQeTags').value = qe.tags;
  el('ucQeSource').value = qe.sourcePointer;
  for (const ta of el('ucQeFields').querySelectorAll('textarea')) {
    ta.oninput = () => { qe.fields[ta.dataset.field] = ta.value; };
  }
}

function quickSave() {
  if (!qe) return;
  qe.deckId = el('ucQeDeck').value || qe.deckId;
  qe.modelId = el('ucQeModel').value || qe.modelId;
  qe.tags = el('ucQeTags').value.trim();
  qe.sourcePointer = el('ucQeSource').value.trim();
  for (const ta of el('ucQeFields').querySelectorAll('textarea')) {
    qe.fields[ta.dataset.field] = ta.value;
  }
  post({ type: 'quickSave', editor: {
    noteId: qe.noteId, modelId: qe.modelId, deckId: qe.deckId,
    lectureIds: qe.lectureIds,
    fields: Object.assign({}, qe.fields), tags: qe.tags, sourcePointer: qe.sourcePointer,
  } });
  closeQuickEdit();
}

function renderRates() {
  const footer = el('ucFooter');
  if (phase() !== 'reviewing' || !state.item) {
    footer.innerHTML = '';
    return;
  }
  if (!state.flipped) {
    footer.innerHTML = '<button class="primary" id="ucFlipBtn" style="min-width:220px;padding:10px">显示答案 <span class="uc-kbd">Space</span></button>';
    el('ucFlipBtn').onclick = () => doFlip();
    return;
  }
  const names = { 1: '重来', 2: '困难', 3: '良好', 4: '简单' };
  let html = '';
  for (const r of ['1','2','3','4']) {
    const p = state.item.previews[r];
    html += '<button class="uc-rate uc-rate-' + r + '" data-rate="' + r + '" title="快捷键 ' + r + '">'
      + '<span>' + names[r] + '</span><small>' + (p ? p.intervalText : '') + '</small></button>';
  }
  footer.innerHTML = html;
  for (const btn of footer.querySelectorAll('button[data-rate]')) {
    btn.onclick = () => postRate(btn.dataset.rate);
  }
}

/** 开始页面：标题 + 计数 pills + 开始按钮（空队列 -> 空态引导） */
function renderStart() {
  const box = el('ucStart');
  if (phase() !== 'start') { box.style.display = 'none'; return; }
  box.style.display = '';
  el('ucStartDeck').textContent = state.deckName;
  el('ucPillNew').textContent = '新卡 ' + state.counts.new;
  el('ucPillLearn').textContent = '学习中 ' + state.counts.learning;
  el('ucPillDue').textContent = '待复习 ' + state.counts.due;
  const q = state.queueCount || 0;
  el('ucPillQueue').textContent = String(q);
  const totalPill = el('ucPillTotal');
  if (state.totalInDeck && state.totalInDeck > 0) {
    totalPill.style.display = '';
    totalPill.textContent = '共 ' + state.totalInDeck + ' 张';
  } else {
    totalPill.style.display = 'none';
  }
  el('ucStartBtn').disabled = q === 0;
  el('ucStartReady').style.display = q === 0 ? 'none' : '';
  el('ucStartEmpty').style.display = q === 0 ? '' : 'none';
  el('ucStartHint').textContent = '';
}

/** 复习中顶部进度条：进度 done / total（剩余 N 张） */
function renderProgress() {
  const bar = el('ucProgress');
  if (phase() !== 'reviewing') { bar.style.display = 'none'; return; }
  bar.style.display = 'flex';
  const s = session();
  const total = Math.max(0, s.total || 0);
  const done = Math.max(0, s.done || 0);
  const remaining = typeof s.remaining === 'number' ? s.remaining : Math.max(0, total - done);
  el('ucProgressFill').style.width = Math.round(done / Math.max(1, total) * 100) + '%';
  el('ucProgressText').textContent = '进度 ' + done + ' / ' + total + '（剩余 ' + remaining + ' 张）';
}

function finCell(label, value) {
  return '<div class="uc-fin-cell"><div class="uc-fin-label">' + label + '</div><div class="uc-fin-value">' + value + '</div></div>';
}

/** 结束页面：本轮统计摘要 + 后续动作 */
function renderFinished() {
  const box = el('ucFinished');
  if (phase() !== 'finished') { box.style.display = 'none'; return; }
  box.style.display = '';
  const s = session();
  const r = s.ratings || { 1: 0, 2: 0, 3: 0, 4: 0 };
  const dur = (s.startedAt != null && s.finishedAt != null) ? fmtDur(s.finishedAt - s.startedAt) : '—';
  el('ucFinGrid').innerHTML = ''
    + finCell('已完成', s.done + ' / ' + s.total + ' 张')
    + finCell('用时', dur)
    + finCell('评分分布', '重来 ' + r[1] + ' · 困难 ' + r[2] + ' · 良好 ' + r[3] + ' · 简单 ' + r[4])
    + finCell('埋藏 / 暂停', s.buried + ' / ' + s.suspended);
}

function renderCardLectures(item) {
  const host = el('ucCardLectures');
  if (!item || !Array.isArray(item.lectureNames) || item.lectureNames.length === 0) {
    host.innerHTML = '';
    return;
  }
  const names = item.lectureNames;
  const shown = names.slice(0, 2);
  let html = shown.map((name) => '<span class="uc-lec-pill" title="' + esc(name) + '">' + esc(String(name).split('::').pop()) + '</span>').join('');
  if (names.length > 1) {
    html += '<span class="uc-lec-shared" title="共享于 ' + names.length + ' 个 Lectures（同一 FSRS 调度）：' + esc(names.join(', ')) + '">'
      + (names.length > shown.length ? '+' + (names.length - shown.length) + ' · ' : '') + '共享 ' + names.length + '</span>';
  }
  host.innerHTML = html;
}

function render() {
  el('ucDeckName').textContent = state.deckName;
  el('ucCounts').textContent = '新 ' + state.counts.new + ' · 学 ' + state.counts.learning + ' · 复 ' + state.counts.due;
  el('ucCounts').style.display = phase() === 'start' ? 'none' : '';
  el('ucUndoBtn').disabled = !state.canUndo;
  el('ucMsg').textContent = state.message || '';
  const reviewing = phase() === 'reviewing' && !!state.item;
  el('ucBuryBtn').disabled = !reviewing;
  el('ucSuspendBtn').disabled = !reviewing;
  el('ucEditBtn').disabled = !reviewing;
  el('ucFlagSel').disabled = !reviewing;
  el('ucEndBtn').disabled = phase() !== 'reviewing';
  el('ucCardActions').style.display = phase() === 'reviewing' ? '' : 'none';
  renderCardLectures(reviewing ? state.item : null);
  renderProgress();
  renderStart();
  renderFinished();
  const card = el('ucCard');
  const box = el('ucCardBox');
  if (reviewing) {
    box.style.display = '';
    card.classList.toggle('flipped', !!state.flipped);
    el('ucFront').innerHTML = state.item.front;
    el('ucBackFace').innerHTML = state.item.back;
    el('ucSrc').innerHTML = state.item.sourcePointer
      ? '<a id="ucSrcLink" title="' + esc(state.item.sourcePointer) + '">' + esc(String(state.item.sourcePointer).split(/[\\\\/]/).pop() || state.item.sourcePointer) + '</a> · <a id="ucLineageLink" title="查看 Pointer 跨模态血缘溯源">血缘</a>'
      : '';
    const link = el('ucSrcLink');
    if (link) link.onclick = () => post({ type: 'source' });
    const lineageLink = el('ucLineageLink');
    if (lineageLink) lineageLink.onclick = () => post({ type: 'inspectLineage', noteId: state.item.noteId, sourcePointer: state.item.sourcePointer });
    el('ucFlagSel').value = String(state.item.flag);
  } else {
    box.style.display = 'none';
  }
  renderRates();
}

function applyState(next) {
  const editingNote = quickEditOpen && qe ? qe.noteId : null;
  state = next;
  rateBusy = false;
  if (quickEditOpen && (!state.item || state.item.noteId !== editingNote)) closeQuickEdit();
  render();
}

function ucBoot() {
  el('ucUndoBtn').onclick = () => post({ type: 'undo' });
  el('ucBuryBtn').onclick = () => post({ type: 'bury' });
  el('ucSuspendBtn').onclick = () => post({ type: 'suspend' });
  el('ucEditBtn').onclick = () => { if (quickEditOpen) closeQuickEdit(); else openQuickEdit(); };
  el('ucEndBtn').onclick = () => post({ type: 'endSession' });
  el('ucFlagSel').onchange = () => post({ type: 'flag', flag: Number(el('ucFlagSel').value) });
  el('ucModeEdit').onclick = () => post({ type: 'switchMode', mode: 'edit' });
  el('ucModeUse').onclick = () => {};
  el('ucStartBtn').onclick = () => post({ type: 'startSession' });
  el('ucStartEditBtn').onclick = () => post({ type: 'switchToEdit' });
  el('ucEmptyEditBtn').onclick = () => post({ type: 'switchToEdit' });
  el('ucRestartBtn').onclick = () => post({ type: 'restartSession' });
  el('ucBackStartBtn').onclick = () => post({ type: 'backToStart' });
  el('ucFinEditBtn').onclick = () => post({ type: 'switchToEdit' });
  el('ucStatsBtn').onclick = () => post({ type: 'openStats' });
  el('ucSeedBtn').onclick = () => post({ type: 'seedDemo' });
  el('ucNewDeckBtn').onclick = () => post({ type: 'createDeck' });
  el('ucQeClose').onclick = closeQuickEdit;
  el('ucQeCancel').onclick = closeQuickEdit;
  el('ucQeSave').onclick = quickSave;
  el('ucQeBrowserBtn').onclick = () => { closeQuickEdit(); post({ type: 'edit' }); };
  el('ucQeTags').oninput = () => { if (qe) qe.tags = el('ucQeTags').value; };
  el('ucQeSource').oninput = () => { if (qe) qe.sourcePointer = el('ucQeSource').value; };
  el('ucQeDeck').onchange = () => { if (qe) qe.deckId = el('ucQeDeck').value; };
  el('ucQeModel').onchange = () => {
    if (!qe) return;
    qe.modelId = el('ucQeModel').value;
    const model = (state.models || []).find((m) => m.id === qe.modelId);
    const kept = {};
    for (const f of (model ? model.fields : [])) kept[f] = qe.fields[f] || '';
    qe.fields = kept;
    renderQuickEdit();
  };
  el('ucCard').onclick = doFlip;
  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 's') {
      if (quickEditOpen) { e.preventDefault(); quickSave(); }
      return;
    }
    if (e.key === 'Escape' && quickEditOpen) { e.preventDefault(); closeQuickEdit(); return; }
    if (quickEditOpen) return;
    if (isTypingTarget(e.target)) return;
    const k = e.key.toLowerCase();
    if (phase() === 'reviewing' && (k === ' ' || k === 'enter')) {
      e.preventDefault();
      doFlip();
      return;
    }
    if (['1','2','3','4'].includes(k) && phase() === 'reviewing' && state.item && state.flipped) { postRate(k); return; }
    if (k === 'z') { post({ type: 'undo' }); return; }
    if (phase() !== 'reviewing') return;
    if (k === 'b') { post({ type: 'bury' }); return; }
    if (k === 's') { post({ type: 'suspend' }); return; }
    if (k === 'e') { openQuickEdit(); return; }
  });
  render();
  post({ type: 'ready' });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ucBoot); else ucBoot();

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (msg && msg.type === 'state' && msg.state) { applyState(msg.state); }
});

window.__ucReview = {
  setState(next) { applyState(next); },
  getState() { return state; },
};
</script>
</body>
</html>`
}
