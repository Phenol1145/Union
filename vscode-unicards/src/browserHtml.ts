import { BASE_CSS, ICONS, WEBVIEW_BOOTSTRAP, cspMeta, generateNonce, serializeBootData } from './uiShared'
import { AUTO_SAVE_DEBOUNCE_MS } from './editorHelpers'

/**
 * 卡片浏览器 + 专注编辑工作室 Webview HTML（纯函数，verify-html 可直接校验）
 *
 * - Multi-Lecture Pill Picker (#ucLecturePicker): M:N 多选 Lecture + 行内 + 新建 Lecture
 * - 700ms 防抖静默自动保存 (#ucAutoSaveStatus): 待保存... -> 保存中... -> 已自动保存 HH:MM:SS（零 DOM 重建/零焦点丢失）
 * - 模板管理入口 (#ucOpenTemplatesBtn / #ucEditModelInlineBtn): 打开独立模板与预设编辑器面板 (unianki.openTemplateStudio)
 */

export type BrowserViewMode = 'focused' | 'table'

export interface BrowserEditorState {
    noteId: string | null
    modelId: string
    deckId: string
    lectureIds: string[]
    lectureNames?: string[]
    fields: Record<string, string>
    tags: string
    sourcePointer: string
    ord: number
    previewFront: string
    previewBack: string
    dirty: boolean
}

export interface BrowserRow {
    cardId: string
    noteId: string
    deckName: string
    lectureIds?: string[]
    lectureNames?: string[]
    state: string
    suspended: boolean
    buried: boolean
    intervalDays: number
    stability: number
    lapses: number
    flag: number
    dueText: string
    frontPreview: string
}

export interface BrowserModelItem {
    id: string
    name: string
    type: string
    fields: string[]
    templates?: Array<{ name?: string; front: string; back: string }>
    css?: string
}

export interface BrowserLectureItem {
    id: string
    name: string
    description?: string
    noteCount?: number
}

export interface BrowserState {
    query: string
    lectureId?: string
    lectureName?: string
    lectures?: BrowserLectureItem[]
    decks: Array<{ id: string; name: string }>
    models: BrowserModelItem[]
    rows: BrowserRow[]
    total: number
    selectedNoteId: string | null
    selectedCardIds: string[]
    editor: BrowserEditorState | null
    message?: string
    viewMode?: BrowserViewMode
    activeIndex?: number
    deckName?: string
    openTemplateStudio?: boolean
}

const CHIP_TOKENS = ['lecture:', 'is:due', 'is:new', 'is:learn', 'is:review', 'is:suspended', 'is:leech']

export function renderBrowserHtml(initial: BrowserState, nonce: string = generateNonce()): string {
    const bootData = serializeBootData(initial)
    const chips = CHIP_TOKENS.map((t) => `<span class="uc-chip" data-token="${t}">${t}</span>`).join('')

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
${cspMeta(nonce)}
<title>UniAnki 卡片浏览器</title>
<style>
${BASE_CSS}
body { display: flex; flex-direction: column; height: 100vh; overflow: hidden; }
#ucTopBar {
  display: flex; flex-direction: column; gap: 6px;
  padding: 8px 12px; border-bottom: 1px solid var(--vscode-panel-border, #ddd);
  flex-shrink: 0;
}
.uc-top-row {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
}
#ucSearch { flex: 1; min-width: 220px; }
#ucChips { display: flex; gap: 6px; flex-wrap: wrap; }
#ucMsgTop { font-size: 12px; color: var(--vscode-descriptionForeground, #777); max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.uc-modebar {
  display: inline-flex; gap: 3px; align-items: center; padding: 2px;
  border: 1px solid var(--vscode-panel-border, #ddd); border-radius: 6px;
}
.uc-mode {
  border: none; background: transparent; padding: 3px 9px; border-radius: 4px; font-size: 11px;
  color: var(--vscode-foreground, #333);
}
.uc-mode.uc-mode-on { background: var(--uc-accent); color: var(--vscode-button-foreground, #fff); font-weight: 600; }
.uc-lecture-badge {
  font-size: 14px; font-weight: 600; max-width: 260px;
  color: var(--vscode-foreground, #333);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.uc-pos-pill {
  font-size: 12px; font-variant-numeric: tabular-nums;
  color: var(--vscode-descriptionForeground, #777);
  padding: 0 2px; white-space: nowrap;
}
.uc-nav-group { display: inline-flex; align-items: center; gap: 0; }
.uc-chip { background: transparent; border-color: var(--vscode-widget-border, rgba(128,128,128,.3)); color: var(--vscode-descriptionForeground, #777); }
.uc-spacer { flex: 1; }
#ucMain { flex: 1; display: flex; min-height: 0; }
#ucTableWrap { flex: 1; overflow: auto; }
table.uc-table { border-collapse: collapse; width: 100%; font-size: 12px; }
.uc-table th, .uc-table td { text-align: left; padding: 6px 10px; border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,.25)); vertical-align: top; }
.uc-table th { position: sticky; top: 0; background: var(--vscode-editor-background, #fff); font-size: 11px; font-weight: 600; letter-spacing: .04em; color: var(--vscode-descriptionForeground, #777); cursor: pointer; user-select: none; }
.uc-table td.uc-num { color: var(--vscode-descriptionForeground, #777); font-variant-numeric: tabular-nums; }
.uc-table td.uc-actcell { white-space: nowrap; }
.uc-table .uc-rowact { visibility: hidden; background: transparent; border-color: transparent; color: var(--vscode-textLink-foreground, inherit); padding: 2px 6px; }
.uc-table tr:hover .uc-rowact, .uc-table tr:focus-within .uc-rowact, .uc-table tr.sel .uc-rowact { visibility: visible; }
.uc-table tr.sel { background: var(--vscode-list-activeSelectionBackground, rgba(79,70,229,.15)); }
.uc-table tr:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,.08)); }
.uc-state-new { color: var(--vscode-charts-blue, #0e7490); } .uc-state-learning, .uc-state-relearning { color: var(--vscode-charts-orange, #b45309); } .uc-state-review { color: var(--vscode-charts-green, #15803d); }
.uc-flagcell { font-size: 11px; }
.uc-flag-tag { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; white-space: nowrap; }
.uc-flag-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; flex-shrink: 0; }
.uc-shared-badge {
  display: inline-block; font-size: 11px;
  padding: 0 6px; border-radius: 999px;
  background: var(--vscode-badge-background, rgba(128,128,128,.2));
  color: var(--vscode-badge-foreground, #333); white-space: nowrap;
}
#ucDrawer {
  width: 420px; min-width: 300px; max-width: 48vw; flex-shrink: 0;
  border-left: 1px solid var(--vscode-panel-border, #ddd);
  display: flex; flex-direction: column; overflow-y: auto; padding: 12px 16px; gap: 12px;
  background: var(--vscode-sideBar-background, rgba(128,128,128,.04));
}
.uc-drawer-head {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
}
.uc-drawer-head-left { display: flex; align-items: center; gap: 8px; }
#ucDrawer h3 { margin: 0; font-size: 14px; font-weight: 600; }
#ucDirtyBadge { display: none !important; } /* 与自动保存状态重复，仅保留 DOM 钩子 */
.uc-dirty-badge {
  font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 4px;
  background: rgba(245, 158, 11, 0.16); border: 1px solid rgba(245, 158, 11, 0.45);
  color: #f59e0b;
}
.uc-autosave-status {
  font-size: 12px; color: var(--vscode-descriptionForeground, #777); font-variant-numeric: tabular-nums;
}
.uc-autosave-pending, .uc-autosave-saving, .uc-autosave-saved { color: var(--vscode-descriptionForeground, #777); }
.uc-autosave-error { color: var(--vscode-errorForeground, #ef4444); font-weight: 600; cursor: pointer; }
.uc-studio-grid { display: flex; flex-direction: column; gap: 16px; }
.uc-studio-left, .uc-studio-right { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.uc-lecture-picker { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.uc-lec-pill-btn {
  display: inline-flex; align-items: center; gap: 4px;
  font-size: 12px; padding: 2px 8px; border-radius: 999px;
  border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.35));
  background: transparent; color: var(--vscode-descriptionForeground, #777);
}
.uc-lec-pill-btn.on {
  border-color: var(--vscode-focusBorder, var(--uc-accent));
  color: var(--vscode-foreground, #333);
  font-weight: 600;
}
.uc-lec-inline-add {
  font-size: 12px; padding: 2px 8px; border-radius: 999px;
  background: transparent; color: var(--vscode-textLink-foreground, inherit);
  border: 1px dashed var(--vscode-widget-border, rgba(128,128,128,.45));
}
.uc-author-toolbar { display: flex; align-items: center; gap: 2px; flex-wrap: wrap; margin-bottom: -8px; }
.uc-author-toolbar button {
  font-size: 12px; padding: 2px 8px; font-family: var(--vscode-editor-font-family, monospace);
  background: transparent; border-color: transparent; color: var(--vscode-descriptionForeground, #777);
}
.uc-author-toolbar button:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,.15)); color: var(--vscode-foreground, #333); }
#ucFields { display: flex; flex-direction: column; gap: 12px; }
.uc-form-row textarea { min-height: 64px; resize: vertical; font-family: inherit; }
.uc-2col { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.uc-telemetry-bar {
  display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
  font-size: 12px; color: var(--vscode-descriptionForeground, #777);
}
.uc-telemetry-bar:empty { display: none; }
.uc-tel-item { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.uc-tel-label { opacity: 1; }
.uc-tel-val { color: var(--vscode-foreground, #333); font-variant-numeric: tabular-nums; }
#ucPreview {
  border: 1px solid var(--vscode-panel-border, #ccc); border-radius: 6px;
  padding: 12px 16px; background: var(--vscode-editor-background, #fff);
  min-height: 120px; overflow-y: auto;
}
#ucDrawerActions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
#ucEmptyTable { padding: 32px; text-align: center; color: var(--vscode-descriptionForeground, #777); }

/* 专注全视口 2 列卡片编辑工作室（uc-layout-focused） */
#ucMain.uc-layout-focused #ucDrawer {
  width: 100%; min-width: 0; max-width: none; flex: 1;
  border-left: none; padding: 14px 18px;
  background: var(--vscode-editor-background, #1e1e1e);
  overflow: hidden;
}
#ucMain.uc-layout-focused .uc-studio-grid {
  display: grid;
  grid-template-columns: minmax(340px, 1.15fr) minmax(300px, 1fr);
  gap: 18px;
  flex: 1;
  min-height: 0;
}
#ucMain.uc-layout-focused .uc-studio-left {
  overflow-y: auto;
  padding-right: 4px;
}
#ucMain.uc-layout-focused .uc-studio-right {
  overflow-y: auto;
  border-left: 1px solid var(--vscode-panel-border, rgba(128,128,128,.25));
  padding-left: 18px;
}
#ucMain.uc-layout-focused .uc-form-row textarea {
  min-height: 112px;
  font-size: 13px;
  line-height: 1.55;
  padding: 7px 9px;
}
#ucMain.uc-layout-focused #ucPreview {
  flex: 1;
  min-height: 240px;
}
</style>
</head>
<body>
<div id="ucTopBar">
  <div class="uc-top-row">
    <div id="ucModeBar" class="uc-modebar">
      <button id="ucModeUse" class="uc-mode" title="切换到使用模式（学习 / 复习当前 Lecture）">使用模式</button>
      <button id="ucModeEdit" class="uc-mode uc-mode-on" title="当前：编辑模式（卡片编辑与浏览）">编辑模式</button>
    </div>
    <span id="ucActiveLectureBadge" class="uc-lecture-badge" title="当前 Lecture 范围">全部 Lectures</span>
    <div class="uc-nav-group">
      <button id="ucPrevCardBtn" class="uc-icon-btn" title="上一张卡片 ([ / Alt+[)" aria-label="上一张">${ICONS.prev}</button>
      <span id="ucPosPill" class="uc-pos-pill" title="当前卡片相对位置">0 / 0</span>
      <button id="ucNextCardBtn" class="uc-icon-btn" title="下一张卡片 (] / Alt+])" aria-label="下一张">${ICONS.next}</button>
    </div>
    <span class="uc-spacer"></span>
    <button id="ucNewBtn" class="primary">新建卡片</button>
    <button id="ucNewDeckBtn" class="uc-ghost" title="新建 Lecture（支持 Course::Lecture 层级）">新建 Lecture</button>
    <button id="ucOpenTemplatesBtn" class="uc-ghost" type="button" title="打开模板工坊 (Template Studio)">模板工坊</button>
    <button id="ucToggleTableBtn" class="uc-ghost" title="切换专注编辑 / 表格总览">表格总览</button>
    <button id="ucFocusStripBtn" class="uc-icon-btn" title="聚焦底部卡片缩略条" aria-label="底栏卡片条">${ICONS.strip}</button>
    <button id="ucRefreshBtn" class="uc-icon-btn" title="重新检索" aria-label="刷新">${ICONS.refresh}</button>
  </div>
  <div class="uc-top-row" id="ucFilterRow">
    <input id="ucSearch" placeholder='检索，如 lecture:CS101 is:due -is:suspended tag:数学' />
    <div id="ucChips">${chips}</div>
    <span id="ucMsgTop"></span>
  </div>
</div>
<div id="ucMain" class="uc-layout-table">
  <div id="ucTableWrap">
    <table class="uc-table">
      <thead><tr>
        <th style="width:40%">正面</th><th>Lecture</th><th>状态</th><th>到期</th><th>间隔</th><th title="FSRS 稳定性">稳定性</th><th>失误</th><th>旗标</th><th></th>
      </tr></thead>
      <tbody id="ucTBody"></tbody>
    </table>
    <div id="ucEmptyTable" style="display:none">没有匹配的卡片</div>
  </div>
  <div id="ucDrawer" style="display:none">
    <div class="uc-drawer-head">
      <div class="uc-drawer-head-left">
        <h3 id="ucEditorTitle">新建记忆卡</h3>
        <span id="ucDirtyBadge" class="uc-dirty-badge" style="display:none">未保存</span>
      </div>
      <span id="ucAutoSaveStatus" class="uc-autosave-status"></span>
    </div>
    <div class="uc-studio-grid">
      <div class="uc-studio-left">
        <div class="uc-form-row">
          <label title="M:N 多选，跨 Lecture 共享同一 FSRS 调度">Lectures</label>
          <div id="ucLecturePicker" class="uc-lecture-picker"></div>
        </div>
        <div class="uc-form-row">
          <label>模板</label>
          <div style="display:flex;gap:4px;align-items:center">
            <select id="ucModelSel" style="flex:1"></select>
            <button id="ucEditModelInlineBtn" class="uc-ghost" type="button" title="在模板工坊中编辑或新建模板">管理</button>
          </div>
        </div>
        <div class="uc-author-toolbar">
          <button id="ucClozeBtn" type="button" title="包裹完形填空 {{c1::…}} (⌘⇧C)">{{c}}</button>
          <button id="ucMathInlineBtn" type="button" title="插入或包裹行内公式 $...$">$x$</button>
          <button id="ucMathBlockBtn" type="button" title="插入或包裹块级公式 $$...$$">$$</button>
          <button id="ucCodeInlineBtn" type="button" title="插入或包裹行内代码">\`code\`</button>
        </div>
        <div id="ucFields"></div>
        <div class="uc-form-row">
          <label>标签</label>
          <input id="ucTags" placeholder="空格分隔" />
        </div>
        <div class="uc-form-row">
          <label title="sourcePointer（可选来源指针）">来源</label>
          <div style="display:flex;gap:4px;align-items:center">
            <input id="ucSource" style="flex:1" placeholder="src/notes/euler.md 或 unimap://导图#节点" />
            <button id="ucLineageBtn" class="uc-ghost" type="button" title="查看卡片跨模态血缘溯源 (Pointer Lineage)">血缘</button>
          </div>
        </div>
        <div id="ucDrawerActions">
          <button id="ucSaveBtn" class="primary" title="⌘S">保存</button>
          <button id="ucSaveNextBtn" type="button" title="保存当前卡片并切换到下一张 (⌘Enter)">保存并下一张</button>
          <span class="uc-spacer"></span>
          <button id="ucSuspendCardBtn" class="uc-ghost" type="button">暂停</button>
          <button id="ucBuryCardBtn" class="uc-ghost" type="button">埋藏</button>
          <button id="ucDeleteNoteBtn" class="uc-icon-btn" title="删除笔记" aria-label="删除笔记">${ICONS.trash}</button>
          <button id="ucCloseEditorBtn" class="uc-icon-btn" title="关闭编辑器" aria-label="关闭">${ICONS.close}</button>
        </div>
      </div>
      <div class="uc-studio-right">
        <div id="ucTelemetryBar" class="uc-telemetry-bar"></div>
        <div class="uc-form-row" style="flex:1;min-height:0">
          <label>预览</label>
          <div id="ucPreview" class="uc-cardface"><span style="opacity:.5">输入内容后显示…</span></div>
        </div>
      </div>
    </div>
  </div>
</div>

<script nonce="${nonce}">
${WEBVIEW_BOOTSTRAP}
let state = ${bootData};
const AUTO_SAVE_MS = ${AUTO_SAVE_DEBOUNCE_MS};

let searchTimer = null;
let previewTimer = null;
let draftSyncTimer = null;
let autoSaveTimer = null;
let editRevision = 0;
let lastFocusedField = null;

function el(id) { return document.getElementById(id); }
function esc(s) { return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

function stateLabel(s) {
  return { new: '新卡', learning: '学习中', review: '复习', relearning: '重学' }[s] || s;
}

function hasNonEmptyFields(fields) {
  if (!fields || typeof fields !== 'object') return false;
  return Object.values(fields).some((v) => typeof v === 'string' && v.trim().length > 0);
}

function formatHms(ts) {
  const d = new Date(ts || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function setAutoSaveStatus(text, cls) {
  const node = el('ucAutoSaveStatus');
  if (!node) return;
  node.textContent = text || '';
  node.className = 'uc-autosave-status' + (cls ? (' ' + cls) : '');
}

function getActiveRow() {
  if (!state.editor || !state.editor.noteId) return null;
  const cardId = state.selectedCardIds && state.selectedCardIds[0];
  if (cardId) {
    const byCard = state.rows.find((r) => r.cardId === cardId);
    if (byCard) return byCard;
  }
  return state.rows.find((r) => r.noteId === state.editor.noteId) || null;
}

function resolveActiveIndex() {
  const isNewDraft = !!(state.editor && !state.editor.noteId);
  if (isNewDraft || !Array.isArray(state.rows) || state.rows.length === 0) return -1;
  const cardId = state.selectedCardIds && state.selectedCardIds[0];
  if (cardId) {
    const byCard = state.rows.findIndex((r) => r.cardId === cardId);
    if (byCard >= 0) return byCard;
  }
  const hasValidIdx = typeof state.activeIndex === 'number'
    && Number.isInteger(state.activeIndex)
    && state.activeIndex >= 0
    && state.activeIndex < state.rows.length;
  if (state.selectedNoteId) {
    if (hasValidIdx && state.rows[state.activeIndex].noteId === state.selectedNoteId) {
      return state.activeIndex;
    }
    const byNote = state.rows.findIndex((r) => r.noteId === state.selectedNoteId);
    if (byNote >= 0) return byNote;
  }
  return hasValidIdx ? state.activeIndex : -1;
}

function formatPosText() {
  const isNewDraft = !!(state.editor && !state.editor.noteId);
  if (isNewDraft) return '新建草稿';
  const total = typeof state.total === 'number' ? state.total : state.rows.length;
  if (!total || total <= 0) return '0 / 0';
  const idx = resolveActiveIndex();
  if (idx < 0) return '0 / ' + total;
  return (Math.min(total - 1, idx) + 1) + ' / ' + total;
}

function renderTopControls() {
  const isFocused = state.viewMode === 'focused';
  const main = el('ucMain');
  main.classList.toggle('uc-layout-focused', isFocused);
  main.classList.toggle('uc-layout-table', !isFocused);
  el('ucTableWrap').style.display = (isFocused && state.editor) ? 'none' : '';
  el('ucToggleTableBtn').textContent = isFocused ? '表格总览' : '专注编辑';
  el('ucPosPill').textContent = formatPosText();
  el('ucActiveLectureBadge').textContent = state.lectureName || state.deckName || '全部 Lectures';

  const total = state.rows.length;
  const idx = resolveActiveIndex();
  const isNewDraft = !!(state.editor && !state.editor.noteId);
  el('ucPrevCardBtn').disabled = total === 0 || (!isNewDraft && idx <= 0);
  el('ucNextCardBtn').disabled = total === 0 || (!isNewDraft && idx >= total - 1);
}

function renderRows() {
  const tbody = el('ucTBody');
  const flags = [
    null,
    { label: '红', color: '#dc2626' },
    { label: '橙', color: '#ea580c' },
    { label: '绿', color: '#16a34a' },
    { label: '蓝', color: '#2563eb' },
    { label: '紫', color: '#9333ea' },
    { label: '黄', color: '#ca8a04' },
    { label: '黑', color: '#475569' },
  ];
  tbody.innerHTML = state.rows.map((row) => {
    const sel = state.selectedCardIds.includes(row.cardId) ? ' class="sel"' : '';
    const st = row.suspended ? '[暂停] ' : (row.buried ? '[埋藏] ' : '');
    const fl = flags[row.flag];
    const flagHtml = fl
      ? '<span class="uc-flag-tag"><span class="uc-flag-dot" style="background:' + fl.color + '"></span>' + fl.label + '</span>'
      : '';
    const lecNames = Array.isArray(row.lectureNames) ? row.lectureNames : [];
    const lecFull = lecNames.length > 0 ? lecNames.join(', ') : (row.deckName || '');
    const lecFirst = lecNames.length > 0 ? lecNames[0] : (row.deckName || '');
    const lecShort = String(lecFirst).split('::').pop() || lecFirst;
    const sharedTag = lecNames.length > 1
      ? ' <span class="uc-shared-badge" title="共享于 ' + lecNames.length + ' 个 Lectures">+' + (lecNames.length - 1) + '</span>'
      : '';
    return '<tr data-card="' + row.cardId + '" data-note="' + row.noteId + '"' + sel + '>'
      + '<td><div class="uc-cardface" style="font-size:13px">' + row.frontPreview + '</div></td>'
      + '<td title="' + esc(lecFull) + '">' + esc(lecShort) + sharedTag + '</td>'
      + '<td class="uc-state-' + esc(row.state) + '">' + st + stateLabel(row.state) + '</td>'
      + '<td class="uc-num">' + esc(row.dueText) + '</td>'
      + '<td class="uc-num">' + (row.intervalDays >= 1 ? row.intervalDays + 'd' : '—') + '</td>'
      + '<td class="uc-num">' + (row.stability > 0 ? row.stability.toFixed(1) : '—') + '</td>'
      + '<td class="uc-num">' + (row.lapses > 0 ? row.lapses : '') + '</td>'
      + '<td class="uc-flagcell">' + flagHtml + '</td>'
      + '<td class="uc-actcell"><button class="uc-rowact" data-act="suspend" data-card="' + row.cardId + '">' + (row.suspended ? '恢复' : '暂停') + '</button> '
      + '<button class="uc-rowact" data-act="bury" data-card="' + row.cardId + '">埋藏</button> '
      + '<button class="uc-rowact" data-act="edit" data-note="' + row.noteId + '">编辑</button></td>'
      + '</tr>';
  }).join('');
  el('ucEmptyTable').style.display = state.rows.length === 0 ? '' : 'none';
  for (const tr of tbody.querySelectorAll('tr')) {
    tr.onclick = (ev) => {
      if (ev.target.closest('button')) return;
      flushTimers();
      const noteId = tr.dataset.note;
      const cardId = tr.dataset.card;
      const pending = state.editor && state.editor.dirty ? collectEditor() : undefined;
      post({ type: 'select', noteId, cardId, editor: pending });
    };
  }
  for (const btn of tbody.querySelectorAll('button.uc-rowact')) {
    btn.onclick = (ev) => {
      ev.stopPropagation();
      const act = btn.dataset.act;
      if (act === 'edit') {
        flushTimers();
        const pending = state.editor && state.editor.dirty ? collectEditor() : undefined;
        post({ type: 'select', noteId: btn.dataset.note, editor: pending });
        return;
      }
      post({ type: 'action', action: act, cardIds: [btn.dataset.card] });
    };
  }
}

function chipState() {
  const q = state.query || '';
  for (const chip of document.querySelectorAll('.uc-chip')) {
    chip.classList.toggle('on', q.includes(chip.dataset.token));
  }
}

function previewHtml(editor) {
  return (editor.previewFront || '<span style="opacity:.5">正面预览…</span>')
    + '<hr class="uc-divider" style="border:none;border-top:1px solid var(--vscode-panel-border,#ddd);margin:8px 0">'
    + (editor.previewBack || '<span style="opacity:.5">背面预览…</span>');
}

function renderTelemetry(row) {
  const bar = el('ucTelemetryBar');
  const editorLecIds = (state.editor && Array.isArray(state.editor.lectureIds)) ? state.editor.lectureIds : [];
  const lecNames = row && Array.isArray(row.lectureNames) && row.lectureNames.length > 0
    ? row.lectureNames
    : editorLecIds.map((id) => {
        const found = (state.lectures || []).find((l) => l.id === id);
        return found ? found.name : id;
      });
  const sharedHtml = lecNames.length > 1
    ? '<span class="uc-tel-item"><span class="uc-shared-badge" title="共享于 ' + lecNames.length + ' 个 Lectures：' + esc(lecNames.join(', ')) + '">共享 ' + lecNames.length + '</span></span>'
    : '';
  if (!row) {
    bar.innerHTML = sharedHtml
      + '<span class="uc-tel-item" title="输入内容后自动保存生成调度卡片"><span class="uc-tel-val">新建草稿</span></span>';
    return;
  }
  const flagLabels = ['无', '红', '橙', '绿', '蓝', '紫', '黄', '黑'];
  const statusPrefix = row.suspended ? '[暂停] ' : (row.buried ? '[埋藏] ' : '');
  bar.innerHTML = sharedHtml
    + '<span class="uc-tel-item"><span class="uc-tel-val">' + esc(statusPrefix + stateLabel(row.state)) + '</span></span>'
    + '<span class="uc-tel-item"><span class="uc-tel-label">到期</span><span class="uc-tel-val">' + esc(row.dueText) + '</span></span>'
    + '<span class="uc-tel-item"><span class="uc-tel-label">间隔</span><span class="uc-tel-val">' + (row.intervalDays >= 1 ? row.intervalDays + 'd' : '—') + '</span></span>'
    + '<span class="uc-tel-item" title="FSRS 稳定性"><span class="uc-tel-label">稳定性</span><span class="uc-tel-val">' + (row.stability > 0 ? row.stability.toFixed(1) : '—') + '</span></span>'
    + (row.lapses > 0 ? '<span class="uc-tel-item"><span class="uc-tel-label">失误</span><span class="uc-tel-val">' + row.lapses + '</span></span>' : '')
    + (row.flag > 0 ? '<span class="uc-tel-item"><span class="uc-tel-label">旗标</span><span class="uc-tel-val">' + esc(flagLabels[row.flag] || '无') + '</span></span>' : '');
}

function renderLecturePicker() {
  const picker = el('ucLecturePicker');
  if (!picker || !state.editor) return;
  const lectures = Array.isArray(state.lectures) ? state.lectures : [];
  const selectedIds = Array.isArray(state.editor.lectureIds) ? state.editor.lectureIds : [];
  const pillsHtml = lectures.map((lec) => {
    const on = selectedIds.includes(lec.id);
    return '<button type="button" class="uc-lec-pill-btn' + (on ? ' on' : '') + '" aria-pressed="' + (on ? 'true' : 'false') + '" data-lecture-id="' + esc(lec.id) + '" title="' + esc(lec.name) + '">'
      + esc(lec.name) + '</button>';
  }).join('');
  picker.innerHTML = pillsHtml
    + '<button type="button" id="ucInlineNewLectureBtn" class="uc-lec-inline-add" title="新建 Lecture 并加入当前卡片">+ 新建</button>';

  const addBtn = el('ucInlineNewLectureBtn');
  if (addBtn) {
    addBtn.onclick = () => post({ type: 'createLecture', assignToEditor: true });
  }
  if (typeof picker.querySelectorAll === 'function') {
    for (const btn of picker.querySelectorAll('button.uc-lec-pill-btn')) {
      btn.onclick = () => toggleEditorLecture(btn.dataset.lectureId);
    }
  }
}

function toggleEditorLecture(lectureId) {
  if (!state.editor || !lectureId) return;
  const current = Array.isArray(state.editor.lectureIds) ? state.editor.lectureIds.slice() : [];
  const idx = current.indexOf(lectureId);
  if (idx >= 0) current.splice(idx, 1);
  else current.push(lectureId);
  state.editor.lectureIds = current;
  state.editor.lectureNames = current.map((id) => {
    const found = (state.lectures || []).find((l) => l.id === id);
    return found ? found.name : id;
  });
  renderLecturePicker();
  renderTelemetry(getActiveRow());
  if (state.editor.noteId) {
    setAutoSaveStatus('保存中...', 'uc-autosave-saving');
    post({ type: 'setNoteLectures', noteId: state.editor.noteId, lectureIds: current });
  } else {
    markDirty();
  }
}

function renderEditor() {
  const drawer = el('ucDrawer');
  const editor = state.editor;
  if (!editor) { drawer.style.display = 'none'; return; }
  drawer.style.display = '';
  const active = document.activeElement;
  const focusId = active && active.id ? active.id : null;
  const selStart = active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
  const selEnd = active && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;
  el('ucEditorTitle').textContent = editor.noteId ? '编辑记忆卡' : '新建记忆卡';
  el('ucDirtyBadge').style.display = editor.dirty ? '' : 'none';
  if (!editor.dirty) {
    if (!editor.noteId && !hasNonEmptyFields(editor.fields)) {
      setAutoSaveStatus('草稿未填内容（不自动创建）', '');
    } else if (!el('ucAutoSaveStatus').textContent) {
      setAutoSaveStatus('已同步', 'uc-autosave-saved');
    }
  }
  renderLecturePicker();
  const model = state.models.find((m) => m.id === editor.modelId);
  el('ucModelSel').innerHTML = state.models.map((m) =>
    '<option value="' + esc(m.id) + '"' + (m.id === editor.modelId ? ' selected' : '') + '>' + esc(m.name) + '</option>').join('');
  const isCloze = !!model && model.type === 'cloze';
  const fieldsHtml = (model ? model.fields : Object.keys(editor.fields)).map((name) =>
    '<div class="uc-form-row"><label>' + esc(name)
    + '</label><textarea id="ucField-' + esc(name) + '" data-field="' + esc(name) + '"' + (isCloze && name === 'Text' ? ' placeholder="{{c1::答案::提示}}"' : '') + '>'
    + esc(editor.fields[name] || '') + '</textarea></div>').join('');
  el('ucFields').innerHTML = fieldsHtml;
  el('ucTags').value = editor.tags;
  el('ucSource').value = editor.sourcePointer || '';
  el('ucLineageBtn').disabled = !editor.noteId && !(editor.sourcePointer && editor.sourcePointer.trim());
  el('ucClozeBtn').style.display = isCloze ? '' : 'none';
  el('ucDeleteNoteBtn').style.display = editor.noteId ? '' : 'none';
  const activeRow = getActiveRow();
  el('ucSuspendCardBtn').disabled = !activeRow;
  el('ucSuspendCardBtn').textContent = activeRow && activeRow.suspended ? '恢复' : '暂停';
  el('ucBuryCardBtn').disabled = !activeRow;
  el('ucBuryCardBtn').textContent = activeRow && activeRow.buried ? '取消埋藏' : '埋藏';
  renderTelemetry(activeRow);
  el('ucPreview').innerHTML = previewHtml(editor);
  el('ucSaveBtn').disabled = !editor.dirty;
  for (const ta of el('ucFields').querySelectorAll('textarea')) {
    ta.onfocus = () => { lastFocusedField = ta.dataset.field; };
    ta.onblur = () => { syncDraftToHost(true); };
    ta.oninput = () => {
      lastFocusedField = ta.dataset.field;
      state.editor.fields[ta.dataset.field] = ta.value;
      markDirty();
      schedulePreview();
    };
  }
  if (focusId) {
    const target = document.getElementById(focusId);
    if (target && typeof target.focus === 'function') {
      target.focus();
      if (selStart !== null && selEnd !== null && typeof target.setSelectionRange === 'function') {
        target.setSelectionRange(selStart, selEnd);
      }
    }
  }
}

function collectEditor() {
  const editor = state.editor;
  if (!editor) return null;
  return {
    noteId: editor.noteId,
    modelId: el('ucModelSel').value || editor.modelId,
    deckId: editor.deckId || 'default',
    lectureIds: Array.isArray(editor.lectureIds) ? editor.lectureIds.slice() : [],
    fields: Object.assign({}, editor.fields),
    tags: el('ucTags').value.trim(),
    sourcePointer: el('ucSource').value.trim(),
    ord: editor.ord,
  };
}

function flushTimers() {
  if (draftSyncTimer) { clearTimeout(draftSyncTimer); draftSyncTimer = null; }
  if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
}

function syncDraftToHost(immediate) {
  if (!state.editor) return;
  if (draftSyncTimer) clearTimeout(draftSyncTimer);
  const send = () => {
    const ed = collectEditor();
    if (ed) post({ type: 'editorDraft', editor: ed, dirty: !!state.editor.dirty });
  };
  if (immediate) send();
  else draftSyncTimer = setTimeout(send, 150);
}

function scheduleAutoSave() {
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  const scheduledRev = editRevision;
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    if (!state.editor || !state.editor.dirty) return;
    if (state.editor.noteId === null && !hasNonEmptyFields(state.editor.fields)) {
      setAutoSaveStatus('草稿未填内容（不自动创建）', '');
      return;
    }
    const ed = collectEditor();
    if (!ed) return;
    setAutoSaveStatus('保存中...', 'uc-autosave-saving');
    post({
      type: 'saveNote',
      editor: ed,
      silent: true,
      autoSave: true,
      revision: scheduledRev,
    });
  }, AUTO_SAVE_MS);
}

function markDirty() {
  if (!state.editor) return;
  const wasDirty = !!state.editor.dirty;
  editRevision += 1;
  state.editor.dirty = true;
  el('ucSaveBtn').disabled = false;
  el('ucDirtyBadge').style.display = '';
  setAutoSaveStatus('待保存...', 'uc-autosave-pending');
  syncDraftToHost(!wasDirty);
  scheduleAutoSave();
}

function schedulePreview() {
  if (previewTimer) clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    const editor = collectEditor();
    if (editor) post({ type: 'preview', modelId: editor.modelId, fields: editor.fields, ord: editor.ord });
  }, 250);
}

function targetTextarea() {
  const model = state.models.find((m) => m.id === (el('ucModelSel').value || state.editor?.modelId));
  const fieldName = (lastFocusedField && state.editor?.fields && Object.prototype.hasOwnProperty.call(state.editor.fields, lastFocusedField))
    ? lastFocusedField
    : (model ? model.fields[0] : Object.keys(state.editor?.fields || {})[0]);
  if (!fieldName) return null;
  return { fieldName, ta: el('ucField-' + fieldName) };
}

function wrapSnippet(prefix, suffix, placeholder) {
  if (!state.editor) return;
  const target = targetTextarea();
  if (!target || !target.ta) return;
  const ta = target.ta;
  const fieldName = target.fieldName;
  const start = ta.selectionStart || 0;
  const end = ta.selectionEnd || 0;
  const text = ta.value || '';
  const selected = text.slice(start, end) || placeholder;
  const insert = prefix + selected + suffix;
  ta.value = text.slice(0, start) + insert + text.slice(end);
  state.editor.fields[fieldName] = ta.value;
  ta.focus();
  ta.selectionStart = ta.selectionEnd = start + insert.length;
  markDirty();
  schedulePreview();
}

/** 完形填空包裹：选中文本 -> {{cN::text}}（N 自动递增） */
function wrapCloze() {
  const model = state.models.find((m) => m.id === el('ucModelSel').value);
  if (!model) return;
  const fieldName = model.fields[0];
  const ta = el('ucField-' + fieldName);
  if (!ta) return;
  const start = ta.selectionStart || 0;
  const end = ta.selectionEnd || 0;
  const text = ta.value || '';
  const selected = text.slice(start, end) || '';
  const nums = [];
  for (const m of text.matchAll(/\\{\\{c(\\d+)::/g)) nums.push(Number(m[1]));
  const next = (nums.length ? Math.max.apply(null, nums) : 0) + 1;
  const insert = selected ? '{{c' + next + '::' + selected + '}}' : '{{c' + next + '::答案}}';
  ta.value = text.slice(0, start) + insert + text.slice(end);
  state.editor.fields[fieldName] = ta.value;
  ta.focus();
  ta.selectionStart = ta.selectionEnd = start + insert.length;
  markDirty();
  schedulePreview();
}

// ---------- 独立模板编辑器入口 ----------

function openTemplateStudio(preferredModelId) {
  post({ type: 'openTemplateStudio', modelId: preferredModelId || undefined });
}

function isEditableTarget(target) {
  if (!target) return false;
  const tag = String(target.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!target.isContentEditable;
}

function render() {
  el('ucSearch').value = state.query;
  el('ucMsgTop').textContent = state.message || '';
  chipState();
  renderTopControls();
  renderRows();
  renderEditor();
}

function ucBoot() {
  el('ucModeUse').onclick = () => post({ type: 'switchMode', mode: 'use' });
  el('ucModeEdit').onclick = () => {};
  el('ucPrevCardBtn').onclick = () => {
    flushTimers();
    const pending = state.editor && state.editor.dirty ? collectEditor() : undefined;
    post({ type: 'stepCard', delta: -1, editor: pending });
  };
  el('ucNextCardBtn').onclick = () => {
    flushTimers();
    const pending = state.editor && state.editor.dirty ? collectEditor() : undefined;
    post({ type: 'stepCard', delta: 1, editor: pending });
  };
  el('ucFocusStripBtn').onclick = () => post({ type: 'focusStrip' });
  el('ucToggleTableBtn').onclick = () => post({ type: 'toggleViewMode' });
  el('ucOpenTemplatesBtn').onclick = () => openTemplateStudio();
  el('ucEditModelInlineBtn').onclick = () => openTemplateStudio(state.editor && state.editor.modelId);
  el('ucSearch').oninput = () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => post({ type: 'search', query: el('ucSearch').value }), 300);
  };
  for (const chip of document.querySelectorAll('.uc-chip')) {
    chip.onclick = () => {
      const token = chip.dataset.token;
      const q = el('ucSearch').value;
      if (token === 'lecture:') {
        if (/(?:^|\\s)-?lecture:(?:"[^"]*"|\\S*)/i.test(q)) {
          el('ucSearch').value = q.replace(/(?:^|\\s)-?lecture:(?:"[^"]*"|\\S*)/gi, '').replace(/\\s+/g, ' ').trim();
          post({ type: 'search', query: el('ucSearch').value });
        } else if (state.lectureName && state.lectureName !== '全部 Lectures') {
          const lecTok = state.lectureName.includes(' ') ? ('lecture:"' + state.lectureName + '"') : ('lecture:' + state.lectureName);
          el('ucSearch').value = (q.trim() + ' ' + lecTok).trim();
          post({ type: 'search', query: el('ucSearch').value });
        } else {
          el('ucSearch').value = (q.trim() + ' lecture:').trim();
          if (typeof el('ucSearch').focus === 'function') el('ucSearch').focus();
        }
        return;
      }
      el('ucSearch').value = q.includes(token) ? q.replace(token, '').replace(/\\s+/g, ' ').trim() : (q.trim() + ' ' + token).trim();
      post({ type: 'search', query: el('ucSearch').value });
    };
  }
  el('ucRefreshBtn').onclick = () => post({ type: 'search', query: el('ucSearch').value });
  el('ucNewBtn').onclick = () => {
    flushTimers();
    const pending = state.editor && state.editor.dirty ? collectEditor() : undefined;
    post({ type: 'newNote', editor: pending });
  };
  el('ucNewDeckBtn').onclick = () => post({ type: 'createLecture' });
  el('ucCloseEditorBtn').onclick = () => {
    flushTimers();
    const pending = state.editor && state.editor.dirty ? collectEditor() : undefined;
    post({ type: 'closeEditor', editor: pending });
  };
  el('ucSaveBtn').onclick = () => {
    flushTimers();
    const editor = collectEditor();
    if (editor) {
      setAutoSaveStatus('保存中...', 'uc-autosave-saving');
      post({ type: 'saveNote', editor });
    }
  };
  el('ucSaveNextBtn').onclick = () => {
    flushTimers();
    const editor = collectEditor();
    if (editor) post({ type: 'saveNote', editor, advanceAfter: true });
  };
  el('ucSuspendCardBtn').onclick = () => {
    const row = getActiveRow();
    if (row) post({ type: 'action', action: row.suspended ? 'unsuspend' : 'suspend', cardIds: [row.cardId] });
  };
  el('ucBuryCardBtn').onclick = () => {
    const row = getActiveRow();
    if (row) post({ type: 'action', action: row.buried ? 'unbury' : 'bury', cardIds: [row.cardId] });
  };
  el('ucDeleteNoteBtn').onclick = () => {
    const editor = collectEditor();
    if (editor && editor.noteId) post({ type: 'action', action: 'delete', noteIds: [editor.noteId] });
  };
  el('ucClozeBtn').onclick = wrapCloze;
  el('ucMathInlineBtn').onclick = () => wrapSnippet('$', '$', 'x^2');
  el('ucMathBlockBtn').onclick = () => wrapSnippet('\\n$$\\n', '\\n$$\\n', '\\\\int_a^b f(x)\\\\,dx');
  el('ucCodeInlineBtn').onclick = () => wrapSnippet('\`', '\`', 'code');
  el('ucModelSel').onchange = () => {
    if (!state.editor) return;
    const model = state.models.find((m) => m.id === el('ucModelSel').value);
    state.editor.modelId = el('ucModelSel').value;
    const kept = {};
    for (const f of (model ? model.fields : [])) kept[f] = state.editor.fields[f] || '';
    state.editor.fields = kept;
    renderEditor();
    markDirty();
    schedulePreview();
  };
  el('ucTags').onblur = () => { syncDraftToHost(true); };
  el('ucTags').oninput = () => {
    if (state.editor) {
      state.editor.tags = el('ucTags').value;
      markDirty();
    }
  };
  el('ucSource').onblur = () => { syncDraftToHost(true); };
  el('ucSource').oninput = () => {
    if (state.editor) {
      state.editor.sourcePointer = el('ucSource').value;
      el('ucLineageBtn').disabled = !state.editor.noteId && !el('ucSource').value.trim();
      markDirty();
    }
  };
  el('ucLineageBtn').onclick = () => {
    const editor = collectEditor();
    if (editor && (editor.noteId || editor.sourcePointer)) {
      post({ type: 'inspectLineage', noteId: editor.noteId || undefined, sourcePointer: editor.sourcePointer || undefined });
    }
  };

  el('ucAutoSaveStatus').onclick = () => {
    if (el('ucAutoSaveStatus').className.includes('uc-autosave-error') && state.editor) {
      const ed = collectEditor();
      if (ed) {
        setAutoSaveStatus('保存中...', 'uc-autosave-saving');
        post({ type: 'saveNote', editor: ed, silent: true, autoSave: true, revision: editRevision });
      }
    }
  };

  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      flushTimers();
      const editor = collectEditor();
      if (editor) {
        setAutoSaveStatus('保存中...', 'uc-autosave-saving');
        post({ type: 'saveNote', editor });
      }
      return;
    }
    if (mod && e.key === 'Enter') {
      e.preventDefault();
      flushTimers();
      const editor = collectEditor();
      if (editor) post({ type: 'saveNote', editor, advanceAfter: true });
      return;
    }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'c') { e.preventDefault(); wrapCloze(); return; }
    if (!mod && !e.altKey && !isEditableTarget(document.activeElement) && !isEditableTarget(e.target)) {
      if (e.key === '[' || e.key === '【' || (e.code === 'BracketLeft' && !e.shiftKey)) {
        e.preventDefault();
        flushTimers();
        const pending = state.editor && state.editor.dirty ? collectEditor() : undefined;
        post({ type: 'stepCard', delta: -1, editor: pending });
      } else if (e.key === ']' || e.key === '】' || (e.code === 'BracketRight' && !e.shiftKey)) {
        e.preventDefault();
        flushTimers();
        const pending = state.editor && state.editor.dirty ? collectEditor() : undefined;
        post({ type: 'stepCard', delta: 1, editor: pending });
      }
    }
  });
  render();
  if (state.openTemplateStudio) openTemplateStudio();
  post({ type: 'ready' });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ucBoot); else ucBoot();

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg) return;
  if (msg.type === 'state' && msg.state) {
    state = msg.state;
    render();
  } else if (msg.type === 'preview' && state.editor) {
    state.editor.previewFront = msg.previewFront || '';
    state.editor.previewBack = msg.previewBack || '';
    el('ucPreview').innerHTML = previewHtml(state.editor);
  } else if (msg.type === 'autoSaved') {
    if (msg.ok) {
      if (state.editor) {
        state.editor.noteId = msg.noteId || state.editor.noteId;
        if (Array.isArray(msg.lectureIds)) state.editor.lectureIds = msg.lectureIds;
        if (Array.isArray(msg.lectureNames)) state.editor.lectureNames = msg.lectureNames;
        const stale = typeof msg.revision === 'number' && msg.revision !== editRevision;
        if (!stale) {
          state.editor.dirty = false;
          el('ucDirtyBadge').style.display = 'none';
          el('ucSaveBtn').disabled = true;
          setAutoSaveStatus('已自动保存 ' + formatHms(msg.savedAt), 'uc-autosave-saved');
        } else {
          setAutoSaveStatus('待保存...', 'uc-autosave-pending');
        }
        el('ucEditorTitle').textContent = state.editor.noteId ? '编辑记忆卡' : '新建记忆卡';
        el('ucDeleteNoteBtn').style.display = state.editor.noteId ? '' : 'none';
        el('ucLineageBtn').disabled = !state.editor.noteId && !(state.editor.sourcePointer && state.editor.sourcePointer.trim());
      }
      if (msg.noteId) state.selectedNoteId = msg.noteId;
      if (Array.isArray(msg.cardIds)) state.selectedCardIds = msg.cardIds;
      if (Array.isArray(msg.rows)) state.rows = msg.rows;
      if (typeof msg.total === 'number') state.total = msg.total;
      if (typeof msg.activeIndex === 'number') state.activeIndex = msg.activeIndex;
      if (Array.isArray(msg.lectures)) state.lectures = msg.lectures;
      renderTopControls();
      renderRows();
      renderLecturePicker();
      renderTelemetry(getActiveRow());
    } else {
      setAutoSaveStatus('保存失败（重试）', 'uc-autosave-error');
      if (msg.error) el('ucMsgTop').textContent = msg.error;
    }
  } else if (msg.type === 'lecturesUpdated') {
    if (state.editor && state.editor.noteId === msg.noteId) {
      state.editor.lectureIds = msg.lectureIds || [];
      state.editor.lectureNames = msg.lectureNames || [];
    }
    if (Array.isArray(msg.lectures)) state.lectures = msg.lectures;
    if (Array.isArray(msg.rows)) state.rows = msg.rows;
    if (typeof msg.total === 'number') state.total = msg.total;
    if (typeof msg.activeIndex === 'number') state.activeIndex = msg.activeIndex;
    renderTopControls();
    renderRows();
    renderLecturePicker();
    renderTelemetry(getActiveRow());
    setAutoSaveStatus('已自动保存 ' + formatHms(msg.savedAt), 'uc-autosave-saved');
  }
});

window.__ucBrowser = {
  setState(next) { state = next; render(); },
  getState() { return state; },
  openTemplateStudio(id) { openTemplateStudio(id); },
};
</script>
</body>
</html>`
}
