import { WEBVIEW_BOOTSTRAP, cspMeta, generateNonce, serializeBootData } from './uiShared'
import type { CardStripState } from './cardStripHub'

/**
 * UniAnki 底部单行横向卡片缩略导航条 HTML（unianki.bottomCards）
 *
 * 严格遵循 per-render nonce CSP 与零内联事件绑定，展示当前 Lecture 徽章、
 * `lecture:` 快捷过滤 chip 及多 Lecture 共享徽章。
 */

const STRIP_CHIP_TOKENS = ['lecture:', 'is:due', 'is:new', 'is:suspended', 'is:leech']

export function renderCardStripHtml(initial: CardStripState, nonce: string = generateNonce()): string {
    const bootData = serializeBootData(initial)
    const chipsHtml = STRIP_CHIP_TOKENS
        .map((t) => `<span class="uc-chip strip-chip" data-token="${t}">${t}</span>`)
        .join('')

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
${cspMeta(nonce)}
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>UniAnki 卡片缩略导航</title>
<style>
  :root { --uc-accent: var(--vscode-button-background, #4f46e5); }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    height: 100%;
    width: 100%;
    overflow: hidden;
    font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    font-size: 12px;
    color: var(--vscode-foreground, #e2e8f0);
    background: var(--vscode-panel-background, var(--vscode-editor-background, #1e1e1e));
  }
  body {
    display: flex;
    flex-direction: column;
  }
  .strip-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 12px;
    border-bottom: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.25));
    background: var(--vscode-editorWidget-background, rgba(0, 0, 0, 0.12));
    flex-shrink: 0;
    min-height: 32px;
    flex-wrap: wrap;
  }
  .header-left {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
  }
  .deck-badge {
    font-size: 12px;
    font-weight: 600;
    padding: 2px 0;
    color: var(--vscode-foreground);
    white-space: nowrap;
    max-width: 200px;
    overflow: hidden;
    text-overflow: ellipsis;
    flex-shrink: 0;
  }
  #ucStripSearch {
    width: 190px;
    min-width: 120px;
    max-width: 260px;
    font-family: inherit;
    font-size: 11px;
    padding: 3px 7px;
    border-radius: 4px;
    color: var(--vscode-input-foreground, #e2e8f0);
    background: var(--vscode-input-background, rgba(15, 23, 42, 0.7));
    border: 1px solid var(--vscode-input-border, rgba(148, 163, 184, 0.35));
    outline: none;
  }
  #ucStripSearch:focus {
    border-color: var(--uc-accent);
  }
  .strip-chips {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-wrap: nowrap;
  }
  .uc-chip {
    display: inline-flex;
    align-items: center;
    border-radius: 10px;
    padding: 1px 7px;
    cursor: pointer;
    user-select: none;
    background: transparent;
    color: var(--vscode-descriptionForeground, #94a3b8);
    font-size: 11px;
    border: 1px solid var(--vscode-widget-border, rgba(148, 163, 184, 0.28));
    white-space: nowrap;
  }
  .uc-chip.on {
    border-color: var(--uc-accent);
    color: var(--vscode-foreground);
    font-weight: 600;
  }
  .header-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .strip-btn {
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 4px;
    cursor: pointer;
    border: 1px solid var(--vscode-button-border, transparent);
    background: var(--uc-accent);
    color: var(--vscode-button-foreground, #fff);
    white-space: nowrap;
  }
  .op-hint {
    font-size: 11px;
    color: var(--vscode-descriptionForeground, #94a3b8);
    white-space: nowrap;
  }
  .pos-counter {
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--vscode-descriptionForeground, #22C55E);
    white-space: nowrap;
  }
  .strip-viewport {
    flex: 1;
    display: flex;
    flex-direction: row;
    flex-wrap: nowrap;
    align-items: center;
    overflow-x: auto;
    overflow-y: hidden;
    gap: 10px;
    padding: 8px 14px;
    scroll-behavior: smooth;
  }
  .strip-viewport::-webkit-scrollbar { height: 6px; }
  .strip-viewport::-webkit-scrollbar-track { background: transparent; }
  .strip-viewport::-webkit-scrollbar-thumb {
    background: var(--vscode-scrollbarSlider-background, rgba(148, 163, 184, 0.35));
    border-radius: 3px;
  }
  .strip-viewport::-webkit-scrollbar-thumb:hover {
    background: var(--vscode-scrollbarSlider-hoverBackground, rgba(148, 163, 184, 0.55));
  }
  .empty-state {
    width: 100%;
    text-align: center;
    color: var(--vscode-descriptionForeground, #94a3b8);
    font-size: 12px;
  }
  .thumb-card {
    flex: 0 0 auto;
    width: 176px;
    height: 92px;
    border-radius: 6px;
    border: 1px solid var(--vscode-widget-border, rgba(148, 163, 184, 0.28));
    background: var(--vscode-sideBar-background, rgba(30, 41, 59, 0.55));
    padding: 6px 8px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    cursor: pointer;
    user-select: none;
    transition: border-color 0.15s ease, transform 0.15s ease, box-shadow 0.15s ease;
    position: relative;
    overflow: hidden;
  }
  .thumb-card:hover {
    border-color: var(--vscode-focusBorder, rgba(139, 92, 246, 0.7));
  }
  .thumb-card.active {
    border-color: var(--vscode-focusBorder, #22C55E);
    box-shadow: 0 0 0 1px var(--vscode-focusBorder, #22C55E);
    background: var(--vscode-list-inactiveSelectionBackground, rgba(128, 128, 128, 0.12));
  }
  .card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 5px;
  }
  .card-top-left {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }
  .card-idx {
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: var(--vscode-descriptionForeground, #94a3b8);
    flex-shrink: 0;
  }
  .card-state {
    font-size: 11px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .st-new { color: var(--vscode-charts-blue, #38bdf8); }
  .st-learning, .st-relearning { color: var(--vscode-charts-orange, #f59e0b); }
  .st-review { color: var(--vscode-charts-green, #4ade80); }
  .shared-lec-badge {
    font-size: 10px;
    padding: 0 5px;
    border-radius: 999px;
    background: var(--vscode-badge-background, rgba(148, 163, 184, 0.18));
    color: var(--vscode-badge-foreground, #e2e8f0);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .flag-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    display: inline-block;
  }
  .card-snippet {
    font-size: 12px;
    line-height: 1.32;
    color: var(--vscode-foreground, #e2e8f0);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }
  .card-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 10px;
    color: var(--vscode-descriptionForeground, #94a3b8);
  }
  .card-deck {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .card-due {
    white-space: nowrap;
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }
</style>
</head>
<body tabindex="0">
<div class="strip-header">
  <div class="header-left">
    <span class="deck-badge" id="ucStripDeck">全部 Lectures</span>
    <input id="ucStripSearch" type="text" placeholder="检索 lecture: / is:due / tag:" />
    <div class="strip-chips" id="ucStripChips">${chipsHtml}</div>
  </div>
  <div class="header-right">
    <span class="pos-counter" id="ucStripPos" title="[ / ] 或 【 / 】 / Alt+[ ] 切卡 · 点击编辑">0 / 0</span>
    <button id="ucStripNewBtn" class="strip-btn" type="button" title="新建卡片">+ 新建</button>
  </div>
</div>
<div class="strip-viewport" id="ucStripViewport">
  <div class="empty-state">暂无匹配卡片</div>
</div>
<script nonce="${nonce}">
${WEBVIEW_BOOTSTRAP}
let state = ${bootData};
let searchTimer = null;

function el(id) { return document.getElementById(id); }
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function stateLabel(s) {
  return { new: '新卡', learning: '学习中', review: '复习', relearning: '重学' }[s] || s || '';
}

function flagColor(flag) {
  return ['', '#dc2626', '#ea580c', '#16a34a', '#2563eb', '#9333ea', '#ca8a04', '#475569'][flag] || '';
}

function formatPos(activeIndex, total, isNewDraft) {
  if (isNewDraft) return '新建草稿';
  if (!total || total <= 0) return '0 / 0';
  if (typeof activeIndex !== 'number' || activeIndex < 0) return '0 / ' + total;
  var clamped = Math.min(total - 1, Math.trunc(activeIndex));
  return (clamped + 1) + ' / ' + total;
}

function resolveSingleActiveCardIndex(items, st) {
  if (!st || st.isNewDraft || !Array.isArray(items) || items.length === 0) return -1;
  if (st.selectedCardId) {
    var byCard = items.findIndex(function (r) { return r && r.cardId === st.selectedCardId; });
    if (byCard >= 0) return byCard;
  }
  var hasValidIdx = typeof st.activeIndex === 'number'
    && Number.isInteger(st.activeIndex)
    && st.activeIndex >= 0
    && st.activeIndex < items.length;
  if (st.selectedNoteId) {
    if (hasValidIdx && items[st.activeIndex] && items[st.activeIndex].noteId === st.selectedNoteId) {
      return st.activeIndex;
    }
    var byNote = items.findIndex(function (r) { return r && r.noteId === st.selectedNoteId; });
    if (byNote >= 0) return byNote;
  }
  return hasValidIdx ? st.activeIndex : -1;
}

function computeCenteredScrollLeft(itemLeft, itemWidth, viewportWidth, scrollWidth) {
  if (!viewportWidth || viewportWidth <= 0) return 0;
  var maxScroll = Math.max(0, (scrollWidth || 0) - viewportWidth);
  var target = (itemLeft || 0) + (itemWidth || 0) / 2 - viewportWidth / 2;
  return Math.max(0, Math.min(maxScroll, target));
}

function centerActiveCard() {
  var viewport = el('ucStripViewport');
  if (!viewport || typeof viewport.querySelector !== 'function') return;
  var activeCard = viewport.querySelector('.thumb-card.active');
  if (!activeCard) return;
  if (typeof activeCard.scrollIntoView === 'function') {
    activeCard.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }
  var targetLeft = computeCenteredScrollLeft(
    activeCard.offsetLeft,
    activeCard.offsetWidth,
    viewport.clientWidth,
    viewport.scrollWidth
  );
  if (typeof viewport.scrollTo === 'function') {
    viewport.scrollTo({ left: targetLeft, behavior: 'smooth' });
  } else {
    viewport.scrollLeft = targetLeft;
  }
}

function isEditableElement(target) {
  if (!target) return false;
  var tag = String(target.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!target.isContentEditable;
}

function syncChipState() {
  var q = state.query || '';
  var chips = document.querySelectorAll('.strip-chip');
  for (var i = 0; i < chips.length; i++) {
    var chip = chips[i];
    chip.classList.toggle('on', q.includes(chip.dataset.token));
  }
}

function render() {
  var deckEl = el('ucStripDeck');
  var searchEl = el('ucStripSearch');
  var posEl = el('ucStripPos');
  var viewport = el('ucStripViewport');
  var rows = Array.isArray(state.rows) ? state.rows : [];
  var total = typeof state.total === 'number' ? state.total : rows.length;

  deckEl.textContent = state.lectureName || state.deckName || '全部 Lectures';
  if (document.activeElement !== searchEl && searchEl.value !== (state.query || '')) {
    searchEl.value = state.query || '';
  }
  var resolvedActiveIndex = resolveSingleActiveCardIndex(rows, state);
  posEl.textContent = formatPos(resolvedActiveIndex, total, !!state.isNewDraft);
  syncChipState();

  if (rows.length === 0) {
    viewport.innerHTML = '<div class="empty-state">' + esc(state.message || '暂无匹配卡片') + '</div>';
    return;
  }

  viewport.innerHTML = rows.map(function (row, idx) {
    var isActive = idx === resolvedActiveIndex;
    var prefix = row.suspended ? '[暂停] ' : (row.buried ? '[埋藏] ' : '');
    var fc = flagColor(row.flag);
    var flagDot = fc ? '<span class="flag-dot" style="background:' + fc + '"></span>' : '';
    var ivl = '';
    var lecNames = Array.isArray(row.lectureNames) ? row.lectureNames : [];
    var primaryLabel = lecNames.length > 0
      ? (String(lecNames[0]).split('::').pop() || lecNames[0])
      : (String(row.deckName || '').split('::').pop() || row.deckName || '');
    var sharedBadge = lecNames.length > 1
      ? '<span class="shared-lec-badge" title="共享于 ' + lecNames.length + ' 个 Lectures：' + esc(lecNames.join(', ')) + '">共享 ' + lecNames.length + '</span>'
      : '';
    return '<div class="thumb-card' + (isActive ? ' active' : '') + '"'
      + ' data-index="' + idx + '"'
      + ' data-card="' + esc(row.cardId) + '"'
      + ' data-note="' + esc(row.noteId) + '">'
      + '<div class="card-top">'
      + '<div class="card-top-left">'
      + '<span class="card-idx">#' + (idx + 1) + '</span>'
      + '<span class="card-state st-' + esc(row.state) + '">' + esc(prefix + stateLabel(row.state)) + '</span>'
      + '</div>'
      + sharedBadge
      + flagDot
      + '</div>'
      + '<div class="card-snippet">' + esc(row.snippet || '(空白卡片)') + '</div>'
      + '<div class="card-footer">'
      + '<span class="card-deck" title="' + esc(lecNames.join(', ') || row.deckName || '') + '">' + ((state.lectureName && state.lectureName !== '全部 Lectures' && state.lectureName !== '全部牌组') ? '' : esc(primaryLabel)) + '</span>'
      + '<span class="card-due">' + esc(ivl + (row.dueText || '')) + '</span>'
      + '</div>'
      + '</div>';
  }).join('');

  if (typeof viewport.querySelectorAll === 'function') {
    var cards = viewport.querySelectorAll('.thumb-card');
    for (var i = 0; i < cards.length; i++) {
      (function (card) {
        card.onclick = function () {
          post({
            type: 'SELECT_CARD',
            noteId: card.dataset.note,
            cardId: card.dataset.card,
          });
        };
      })(cards[i]);
    }
  }

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(centerActiveCard);
  } else {
    centerActiveCard();
  }
}

function ucBoot() {
  var searchEl = el('ucStripSearch');
  searchEl.oninput = function () {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      post({ type: 'SEARCH', query: searchEl.value });
    }, 280);
  };
  searchEl.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      if (searchTimer) clearTimeout(searchTimer);
      post({ type: 'SEARCH', query: searchEl.value });
    }
  });

  var chips = document.querySelectorAll('.strip-chip');
  for (var i = 0; i < chips.length; i++) {
    (function (chip) {
      chip.onclick = function () {
        var token = chip.dataset.token;
        var q = searchEl.value || '';
        if (token === 'lecture:') {
          if (/(?:^|\\s)-?lecture:(?:"[^"]*"|\\S*)/i.test(q)) {
            searchEl.value = q.replace(/(?:^|\\s)-?lecture:(?:"[^"]*"|\\S*)/gi, '').replace(/\\s+/g, ' ').trim();
            post({ type: 'SEARCH', query: searchEl.value });
          } else if (state.lectureName && state.lectureName !== '全部 Lectures' && state.lectureName !== '全部牌组') {
            var lecTok = state.lectureName.includes(' ') ? ('lecture:"' + state.lectureName + '"') : ('lecture:' + state.lectureName);
            searchEl.value = (q.trim() + ' ' + lecTok).trim();
            post({ type: 'SEARCH', query: searchEl.value });
          } else {
            searchEl.value = (q.trim() + ' lecture:').trim();
            if (typeof searchEl.focus === 'function') searchEl.focus();
          }
          return;
        }
        searchEl.value = q.includes(token)
          ? q.replace(token, '').replace(/\\s+/g, ' ').trim()
          : (q.trim() + ' ' + token).trim();
        post({ type: 'SEARCH', query: searchEl.value });
      };
    })(chips[i]);
  }

  el('ucStripNewBtn').onclick = function () {
    post({ type: 'NEW_NOTE' });
  };

  var viewport = el('ucStripViewport');
  viewport.addEventListener('wheel', function (e) {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      viewport.scrollLeft = (viewport.scrollLeft || 0) + e.deltaY;
    }
  }, { passive: false });

  document.addEventListener('keydown', function (e) {
    if (isEditableElement(document.activeElement) || isEditableElement(e.target)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    var prev = e.key === '[' || e.key === '【' || (e.code === 'BracketLeft' && !e.shiftKey) || e.key === 'ArrowLeft';
    var next = e.key === ']' || e.key === '】' || (e.code === 'BracketRight' && !e.shiftKey) || e.key === 'ArrowRight';
    if (prev) {
      e.preventDefault();
      post({ type: 'STEP_CARD', delta: -1 });
    } else if (next) {
      e.preventDefault();
      post({ type: 'STEP_CARD', delta: 1 });
    }
  });

  render();
  post({ type: 'READY' });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ucBoot); else ucBoot();

window.addEventListener('message', function (event) {
  var msg = event.data;
  if (!msg) return;
  if ((msg.type === 'STRIP_STATE' || msg.type === 'state') && msg.state) {
    state = msg.state;
    render();
  }
});

window.__ucStrip = {
  setState: function (next) { state = next; render(); },
  getState: function () { return state; },
};
</script>
</body>
</html>`
}
