import {
    BASE_CSS,
    ICONS,
    WEBVIEW_BOOTSTRAP,
    cspMeta,
    escapeHtml,
    generateNonce,
    serializeBootData,
} from './uiShared'
import { BUILTIN_MODEL_IDS, TEMPLATE_PRESETS } from './editorHelpers'
import type { UniAnkiPresetArtifact, UniAnkiTemplateArtifact } from './artifactsHelpers'

/**
 * UniAnki 独立模板与预设编辑器 HTML（纯函数，零 vscode 依赖，支持 .uat 模板与 .uap 预设双模式）
 *
 * 严格遵循 UI 层次与安全规范：
 * - 三级视觉层次（L1 14-15px 600 / L2 11px uppercase / L3 13px+12px）
 * - 每个模式仅 1 个主按钮（.primary），其余为次级/幽灵/图标按钮
 * - 列表项操作按钮默认隐藏，:hover / :focus-within 显示
 * - 仅使用 --vscode-* 变量，零彩色 emoji，严格 nonce CSP，无 inline on*，无 confirm/alert/prompt
 */

export interface TemplateStudioState {
    mode: 'uat' | 'uap'
    templates: UniAnkiTemplateArtifact[]
    presets: UniAnkiPresetArtifact[]
    activeTemplate: UniAnkiTemplateArtifact | null
    activePreset: UniAnkiPresetArtifact | null
    isNew: boolean
    fallback?: boolean
    statusMessage?: string
}

export function renderTemplateStudioHtml(initial: TemplateStudioState, nonce = generateNonce()): string {
    const bootData = serializeBootData(initial)
    const presetDefsJson = serializeBootData(TEMPLATE_PRESETS)
    const builtinIdsJson = serializeBootData([...BUILTIN_MODEL_IDS])
    const presetChipsHtml = TEMPLATE_PRESETS.map(
        (p) => `<button type="button" class="uc-chip ts-preset-chip" data-preset="${escapeHtml(p.key)}" title="载入预设：${escapeHtml(p.label)}">${escapeHtml(p.label)}</button>`,
    ).join('')

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
${cspMeta(nonce)}
<title>UniAnki 模板与预设编辑器</title>
<style>
${BASE_CSS}
html, body { height: 100%; overflow: hidden; }
body { display: flex; flex-direction: column; }

#tsHeader {
  display: flex; align-items: center; gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,.25));
  flex-shrink: 0;
}
#tsTitle { margin: 0; font-size: 15px; font-weight: 600; color: var(--vscode-foreground, #333); }
#tsFileBadge { max-width: 240px; }
#tsStatusMsg {
  font-size: 12px; color: var(--vscode-descriptionForeground, #777);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.ts-spacer { flex: 1; }
#tsArtifactSwitch { max-width: 220px; }

#tsBody { flex: 1; min-height: 0; overflow: hidden; display: flex; }

/* .uat 两栏布局 */
#tsUatView {
  flex: 1; min-height: 0;
  display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(300px, 0.85fr);
}
#tsUatLeft {
  padding: 16px 20px; overflow-y: auto;
  display: flex; flex-direction: column; gap: 16px;
  border-right: 1px solid var(--vscode-panel-border, rgba(128,128,128,.25));
  min-width: 0;
}
#tsUatRight {
  padding: 16px 20px; overflow-y: auto;
  display: flex; flex-direction: column; gap: 16px;
  min-width: 0;
}

/* .uap 表单布局 */
#tsUapView {
  flex: 1; min-height: 0; overflow-y: auto;
  padding: 24px 20px;
}
.ts-uap-form {
  max-width: 600px; margin: 0 auto;
  display: flex; flex-direction: column; gap: 16px;
}

.ts-2col { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.ts-3col { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
.ts-row-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ts-preset-bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }

/* 字段行：操作按钮默认隐藏，hover / focus-within 显示 */
.ts-field-row {
  display: flex; align-items: center; gap: 4px; margin-bottom: 6px;
}
.ts-field-row input { flex: 1; }
.ts-field-actions {
  display: inline-flex; align-items: center; gap: 2px;
  opacity: 0; transition: opacity .12s ease;
}
.ts-field-row:hover .ts-field-actions,
.ts-field-row:focus-within .ts-field-actions { opacity: 1; }

.ts-insert-bar { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 6px; }
.ts-insert-chip {
  font-family: var(--vscode-editor-font-family, monospace);
  font-size: 11px; padding: 2px 7px; border-radius: 4px;
}

/* 卡面编辑卡片（最多 1 层边框） */
.ts-face-card {
  border: 1px solid var(--vscode-panel-border, rgba(128,128,128,.28));
  border-radius: 6px; padding: 12px;
  display: flex; flex-direction: column; gap: 8px;
  margin-bottom: 8px;
}
.ts-face-card .ts-face-del { opacity: 0; transition: opacity .12s ease; }
.ts-face-card:hover .ts-face-del,
.ts-face-card:focus-within .ts-face-del { opacity: 1; }
.ts-face-card textarea, #tsTplCss {
  width: 100%; min-height: 68px; resize: vertical;
  font-family: var(--vscode-editor-font-family, monospace);
  font-size: 12px; line-height: 1.5;
}

/* 右侧实时预览卡片 */
.ts-preview-card {
  border: 1px solid var(--vscode-panel-border, rgba(128,128,128,.28));
  border-radius: 6px; padding: 16px;
  min-height: 84px;
  background: var(--vscode-editor-background, #fff);
}
.ts-sample-grid { display: flex; flex-direction: column; gap: 8px; }
.ts-sample-row { display: flex; flex-direction: column; gap: 4px; }
.ts-sample-row span { font-size: 12px; color: var(--vscode-descriptionForeground, #777); }
.ts-sample-row input { width: 100%; }

/* 底部动作条 */
.ts-actions-bar {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding-top: 8px;
  border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,.22));
}
.ts-notice {
  font-size: 12px; color: var(--vscode-descriptionForeground, #777);
  padding: 6px 10px; border-radius: 4px;
  background: var(--vscode-badge-background, rgba(128,128,128,.12));
}
</style>
<style id="tsDynamicPreviewCss"></style>
</head>
<body>
<header id="tsHeader">
  <h1 id="tsTitle" class="uc-h1">模板与预设</h1>
  <span id="tsModeBadge" class="uc-badge">.uat</span>
  <span id="tsFileBadge" class="uc-badge" style="display:none"></span>
  <span id="tsStatusMsg"></span>
  <span class="ts-spacer"></span>
  <select id="tsArtifactSwitch" title="切换已有模板或预设"></select>
  <button id="tsOpenSourceBtn" type="button" class="uc-ghost" style="display:none" title="在编辑器中打开源文件">源文件</button>
</header>

<main id="tsBody">
  <!-- .uat 模板编辑模式 -->
  <section id="tsUatView" style="display:none">
    <div id="tsUatLeft">
      <div id="tsTplBuiltinNotice" class="ts-notice" style="display:none">内置模板不可直接覆盖，可点击「克隆」创建自定义副本。</div>

      <div class="uc-form-row">
        <label title="点击快速载入常用模板骨架">快速预设</label>
        <div id="tsTplPresetBar" class="ts-preset-bar">${presetChipsHtml}</div>
      </div>

      <div class="ts-2col">
        <div class="uc-form-row">
          <label for="tsTplName">名称</label>
          <input id="tsTplName" placeholder="例如：概念与推导" />
        </div>
        <div class="uc-form-row">
          <label for="tsTplType">类型</label>
          <select id="tsTplType">
            <option value="standard">Basic</option>
            <option value="cloze">Cloze</option>
          </select>
        </div>
      </div>

      <div class="uc-form-row">
        <div class="ts-row-head">
          <label>字段</label>
        </div>
        <div id="tsTplFieldsList"></div>
        <div style="display:flex;gap:6px;margin-top:4px">
          <input id="tsTplNewFieldInput" placeholder="输入新字段名" style="flex:1" />
          <button id="tsTplAddFieldBtn" type="button" class="uc-ghost">添加字段</button>
        </div>
      </div>

      <div class="uc-form-row">
        <div class="ts-row-head">
          <label title="Mustache 卡面模板（qfmt / afmt）">卡面模板</label>
          <button id="tsTplAddFaceBtn" type="button" class="uc-ghost">添加卡面</button>
        </div>
        <div id="tsTplInsertChips" class="ts-insert-bar" title="点击插入字段占位符"></div>
        <div id="tsTplFacesList"></div>
      </div>

      <div class="uc-form-row">
        <label for="tsTplCss">CSS 样式</label>
        <textarea id="tsTplCss" placeholder=".card { font-family: inherit; font-size: 15px; line-height: 1.65; }"></textarea>
      </div>

      <div class="ts-actions-bar">
        <button id="tsTplSaveBtn" type="button" class="primary">保存模板 (.uat)</button>
        <button id="tsTplExtractBtn" type="button" title="将当前模板提取为 UniDit 标准型 (.ud)">提取为 UniDit (.ud)</button>
        <button id="tsTplCloneBtn" type="button" title="克隆当前模板为新草稿">克隆</button>
        <span class="ts-spacer"></span>
        <button id="tsTplDeleteBtn" type="button" class="uc-ghost" title="删除模板">删除</button>
      </div>
    </div>

    <div id="tsUatRight">
      <div class="uc-form-row">
        <label>正面预览</label>
        <div id="tsTplPreviewFront" class="ts-preview-card uc-cardface card"></div>
      </div>
      <div class="uc-form-row">
        <label>背面预览</label>
        <div id="tsTplPreviewBack" class="ts-preview-card uc-cardface card"></div>
      </div>
      <div class="uc-form-row">
        <label title="修改示例字段即时预览卡面效果">示例输入</label>
        <div id="tsTplSampleInputs" class="ts-sample-grid"></div>
      </div>
    </div>
  </section>

  <!-- .uap 预设编辑模式 -->
  <section id="tsUapView" style="display:none">
    <div class="ts-uap-form">
      <div class="uc-form-row">
        <label for="tsPresetName">名称</label>
        <input id="tsPresetName" placeholder="例如：高频精读预设" />
      </div>

      <div class="uc-form-row">
        <label for="tsPresetDesc">描述</label>
        <input id="tsPresetDesc" placeholder="简短描述适用场景" />
      </div>

      <div class="uc-form-row">
        <label for="tsPresetDefaultTpl">默认模板</label>
        <select id="tsPresetDefaultTpl"></select>
      </div>

      <div class="ts-3col">
        <div class="uc-form-row">
          <label for="tsPresetNewLimit">每日新卡上限</label>
          <input id="tsPresetNewLimit" type="number" min="0" step="1" />
        </div>
        <div class="uc-form-row">
          <label for="tsPresetReviewLimit">每日复习上限</label>
          <input id="tsPresetReviewLimit" type="number" min="0" step="1" />
        </div>
        <div class="uc-form-row">
          <label for="tsPresetRetention" title="范围 0.70 – 0.99">目标保留率</label>
          <input id="tsPresetRetention" type="number" min="0.70" max="0.99" step="0.01" />
        </div>
      </div>

      <div class="uc-form-row">
        <label for="tsPresetTags">标签</label>
        <input id="tsPresetTags" placeholder="空格或逗号分隔，例如：math cs" />
      </div>

      <div class="ts-actions-bar">
        <button id="tsPresetSaveBtn" type="button" class="primary">保存预设 (.uap)</button>
        <span class="ts-spacer"></span>
        <button id="tsPresetDeleteBtn" type="button" class="uc-ghost" title="删除预设">删除</button>
      </div>
    </div>
  </section>
</main>

<script nonce="${nonce}">
${WEBVIEW_BOOTSTRAP}
let state = ${bootData};
const TEMPLATE_PRESETS = ${presetDefsJson};
const BUILTIN_IDS = ${builtinIdsJson};
const ICON_UP = ${serializeBootData(ICONS.up)};
const ICON_DOWN = ${serializeBootData(ICONS.down)};
const ICON_TRASH = ${serializeBootData(ICONS.trash)};

let tplDraft = null;
let presetDraft = null;
let sampleValues = {};
let activeFaceTextarea = null;

function el(id) { return document.getElementById(id); }
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function isBuiltin(id) { return !!id && BUILTIN_IDS.includes(id); }
function sanitizeField(raw) {
  return String(raw || '').replace(/[,{}]/g, '').replace(/\\s+/g, ' ').trim();
}
function basename(fp) {
  if (!fp) return '';
  const parts = String(fp).replace(/\\\\/g, '/').split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(fp);
}

function makeDefaultTplDraft(src) {
  if (src) {
    return {
      id: src.id || '',
      name: src.name || '',
      type: src.type === 'cloze' ? 'cloze' : 'standard',
      fields: Array.isArray(src.fields) && src.fields.length ? [...src.fields] : ['Front', 'Back'],
      templates: Array.isArray(src.templates) && src.templates.length
        ? src.templates.map((t, i) => ({
            name: t.name || ('Card ' + (i + 1)),
            qfmt: t.qfmt != null ? t.qfmt : (t.front || ''),
            afmt: t.afmt != null ? t.afmt : (t.back || ''),
          }))
        : [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}\\n<hr id="answer">\\n{{Back}}' }],
      css: typeof src.css === 'string' ? src.css : '.card { font-family: inherit; font-size: 15px; line-height: 1.65; }',
      filePath: src.filePath || '',
      builtin: !!src.builtin || isBuiltin(src.id),
    };
  }
  return {
    id: '',
    name: '',
    type: 'standard',
    fields: ['Front', 'Back'],
    templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}\\n<hr id="answer">\\n{{Back}}' }],
    css: '.card { font-family: inherit; font-size: 15px; line-height: 1.65; }',
    filePath: '',
    builtin: false,
  };
}

function makeDefaultPresetDraft(src) {
  const defaultTplId = (state.templates && state.templates[0] && state.templates[0].id) || 'basic';
  if (src) {
    return {
      id: src.id || '',
      name: src.name || '',
      description: src.description || '',
      defaultTemplateId: src.defaultTemplateId || defaultTplId,
      dailyNewLimit: typeof src.dailyNewLimit === 'number' ? src.dailyNewLimit : 20,
      dailyReviewLimit: typeof src.dailyReviewLimit === 'number' ? src.dailyReviewLimit : 200,
      desiredRetention: typeof src.desiredRetention === 'number' ? src.desiredRetention : 0.9,
      tags: Array.isArray(src.tags) ? [...src.tags] : [],
      filePath: src.filePath || '',
      builtin: !!src.builtin,
    };
  }
  return {
    id: '',
    name: '',
    description: '',
    defaultTemplateId: defaultTplId,
    dailyNewLimit: 20,
    dailyReviewLimit: 200,
    desiredRetention: 0.9,
    tags: [],
    filePath: '',
    builtin: false,
  };
}

function syncSampleValues() {
  if (!tplDraft) return;
  const next = {};
  (tplDraft.fields || []).forEach((f, idx) => {
    if (!f) return;
    if (sampleValues[f] !== undefined) {
      next[f] = sampleValues[f];
    } else if (tplDraft.type === 'cloze' && idx === 0) {
      next[f] = '示例文本，包含 {{c1::' + f + ' 关键填空}}。';
    } else {
      next[f] = '[示例 ' + f + ']';
    }
  });
  sampleValues = next;
}

function renderSide(source, isBack, frontHtml) {
  let out = String(source || '');
  out = out.replace(/\\{\\{#([^}]+)\\}\\}([\\s\\S]*?)\\{\\{\\/\\1\\}\\}/g, (_m, k, inner) => {
    const v = sampleValues[String(k).trim()];
    return v && String(v).trim() ? inner : '';
  });
  out = out.replace(/\\{\\{\\^([^}]+)\\}\\}([\\s\\S]*?)\\{\\{\\/\\1\\}\\}/g, (_m, k, inner) => {
    const v = sampleValues[String(k).trim()];
    return !v || !String(v).trim() ? inner : '';
  });
  out = out.replace(/\\{\\{cloze:([^}]+)\\}\\}/g, (_m, k) => {
    const raw = esc(sampleValues[String(k).trim()] || '');
    return raw.replace(/\\{\\{c(\\d+)::([^:}]+)(?:::([^}]+))?\\}\\}/g, (_cm, _n, ans, hint) =>
      isBack ? '<span class="cloze-reveal">' + ans + '</span>' : '<span class="cloze-blank">[' + (hint || '...') + ']</span>',
    );
  });
  if (isBack) {
    out = out.replace(/\\{\\{FrontSide\\}\\}/g, frontHtml);
  }
  out = out.replace(/\\{\\{([^}#/]+)\\}\\}/g, (_m, k) => {
    const key = String(k).trim();
    if (key === 'FrontSide') return '';
    const v = sampleValues[key];
    if (v === undefined) return '';
    const html = esc(v);
    if (tplDraft && tplDraft.type === 'cloze') {
      return html.replace(/\\{\\{c(\\d+)::([^:}]+)(?:::([^}]+))?\\}\\}/g, (_cm, _n, ans, hint) =>
        isBack ? '<span class="cloze-reveal">' + ans + '</span>' : '<span class="cloze-blank">[' + (hint || '...') + ']</span>',
      );
    }
    return html;
  });
  return out.replace(/\\n/g, '<br>');
}

function updateLivePreview() {
  if (!tplDraft) return;
  const face = (tplDraft.templates && tplDraft.templates[0]) || { qfmt: '', afmt: '' };
  const frontHtml = renderSide(face.qfmt, false, '');
  const backHtml = renderSide(face.afmt, true, frontHtml);
  el('tsTplPreviewFront').innerHTML = frontHtml || '<span class="uc-muted">（正面为空）</span>';
  el('tsTplPreviewBack').innerHTML = backHtml || '<span class="uc-muted">（背面为空）</span>';
  const styleEl = el('tsDynamicPreviewCss');
  if (styleEl) styleEl.textContent = tplDraft.css || '';
}

function renderSampleInputs() {
  if (!tplDraft) return;
  syncSampleValues();
  const box = el('tsTplSampleInputs');
  box.innerHTML = (tplDraft.fields || []).map((f, i) =>
    '<div class="ts-sample-row"><span>' + esc(f) + '</span>'
    + '<input class="ts-sample-inp" data-sample-field="' + esc(f) + '" id="tsSample-' + i + '" value="' + esc(sampleValues[f] || '') + '" /></div>',
  ).join('');
  for (const inp of box.querySelectorAll('input.ts-sample-inp')) {
    inp.oninput = () => {
      const f = inp.dataset.sampleField;
      if (f) sampleValues[f] = inp.value;
      updateLivePreview();
    };
  }
}

function renderInsertChips() {
  if (!tplDraft) return;
  const bar = el('tsTplInsertChips');
  const tokens = (tplDraft.fields || []).map((f) =>
    tplDraft.type === 'cloze' ? '{{cloze:' + f + '}}' : '{{' + f + '}}',
  );
  tokens.push('{{FrontSide}}');
  bar.innerHTML = tokens.map((tok) =>
    '<button type="button" class="ts-insert-chip" data-insert="' + esc(tok) + '">' + esc(tok) + '</button>',
  ).join('');
  for (const btn of bar.querySelectorAll('button.ts-insert-chip')) {
    btn.onclick = () => {
      const tok = btn.dataset.insert || '';
      const target = activeFaceTextarea || el('tsFaceQfmt-0');
      if (!target) return;
      const start = typeof target.selectionStart === 'number' ? target.selectionStart : (target.value || '').length;
      const end = typeof target.selectionEnd === 'number' ? target.selectionEnd : start;
      const val = target.value || '';
      target.value = val.slice(0, start) + tok + val.slice(end);
      if (typeof target.oninput === 'function') target.oninput();
      if (typeof target.focus === 'function') target.focus();
      if (typeof target.setSelectionRange === 'function') {
        target.setSelectionRange(start + tok.length, start + tok.length);
      }
    };
  }
}

function renderFieldsList() {
  if (!tplDraft) return;
  const box = el('tsTplFieldsList');
  box.innerHTML = (tplDraft.fields || []).map((f, idx) =>
    '<div class="ts-field-row" data-field-idx="' + idx + '">'
    + '<input class="ts-field-name-inp" data-idx="' + idx + '" value="' + esc(f) + '" />'
    + '<span class="ts-field-actions">'
    + '<button type="button" class="uc-icon-btn ts-field-up" data-idx="' + idx + '" title="上移" aria-label="上移">' + ICON_UP + '</button>'
    + '<button type="button" class="uc-icon-btn ts-field-down" data-idx="' + idx + '" title="下移" aria-label="下移">' + ICON_DOWN + '</button>'
    + '<button type="button" class="uc-icon-btn ts-field-del" data-idx="' + idx + '" title="删除字段" aria-label="删除字段">' + ICON_TRASH + '</button>'
    + '</span></div>',
  ).join('');

  for (const inp of box.querySelectorAll('input.ts-field-name-inp')) {
    inp.oninput = () => {
      const idx = Number(inp.dataset.idx);
      const oldName = tplDraft.fields[idx];
      const nextName = sanitizeField(inp.value) || inp.value;
      tplDraft.fields[idx] = nextName;
      if (oldName && oldName !== nextName && sampleValues[oldName] !== undefined) {
        sampleValues[nextName] = sampleValues[oldName];
      }
      renderInsertChips();
      renderSampleInputs();
      updateLivePreview();
    };
  }
  for (const btn of box.querySelectorAll('button.ts-field-up')) {
    btn.onclick = () => {
      const idx = Number(btn.dataset.idx);
      if (idx <= 0) return;
      const tmp = tplDraft.fields[idx - 1];
      tplDraft.fields[idx - 1] = tplDraft.fields[idx];
      tplDraft.fields[idx] = tmp;
      renderFieldsList();
      renderInsertChips();
      renderSampleInputs();
      updateLivePreview();
    };
  }
  for (const btn of box.querySelectorAll('button.ts-field-down')) {
    btn.onclick = () => {
      const idx = Number(btn.dataset.idx);
      if (idx >= tplDraft.fields.length - 1) return;
      const tmp = tplDraft.fields[idx + 1];
      tplDraft.fields[idx + 1] = tplDraft.fields[idx];
      tplDraft.fields[idx] = tmp;
      renderFieldsList();
      renderInsertChips();
      renderSampleInputs();
      updateLivePreview();
    };
  }
  for (const btn of box.querySelectorAll('button.ts-field-del')) {
    btn.onclick = () => {
      const idx = Number(btn.dataset.idx);
      if (tplDraft.fields.length <= 1) return;
      tplDraft.fields.splice(idx, 1);
      renderFieldsList();
      renderInsertChips();
      renderSampleInputs();
      updateLivePreview();
    };
  }
}

function renderFacesList() {
  if (!tplDraft) return;
  const box = el('tsTplFacesList');
  box.innerHTML = (tplDraft.templates || []).map((t, idx) =>
    '<div class="ts-face-card" data-face-idx="' + idx + '">'
    + '<div class="ts-row-head">'
    + '<input class="ts-face-name" data-idx="' + idx + '" value="' + esc(t.name) + '" style="flex:1" />'
    + '<button type="button" class="uc-icon-btn ts-face-del" data-idx="' + idx + '" title="删除卡面" aria-label="删除卡面">' + ICON_TRASH + '</button>'
    + '</div>'
    + '<div class="uc-form-row"><label>正面 (qfmt)</label>'
    + '<textarea id="tsFaceQfmt-' + idx + '" class="ts-face-qfmt" data-idx="' + idx + '">' + esc(t.qfmt) + '</textarea></div>'
    + '<div class="uc-form-row"><label>背面 (afmt)</label>'
    + '<textarea id="tsFaceAfmt-' + idx + '" class="ts-face-afmt" data-idx="' + idx + '">' + esc(t.afmt) + '</textarea></div>'
    + '</div>',
  ).join('');

  for (const inp of box.querySelectorAll('input.ts-face-name')) {
    inp.oninput = () => {
      const idx = Number(inp.dataset.idx);
      tplDraft.templates[idx].name = inp.value;
    };
  }
  for (const ta of box.querySelectorAll('textarea.ts-face-qfmt')) {
    ta.onfocus = () => { activeFaceTextarea = ta; };
    ta.oninput = () => {
      const idx = Number(ta.dataset.idx);
      tplDraft.templates[idx].qfmt = ta.value;
      updateLivePreview();
    };
  }
  for (const ta of box.querySelectorAll('textarea.ts-face-afmt')) {
    ta.onfocus = () => { activeFaceTextarea = ta; };
    ta.oninput = () => {
      const idx = Number(ta.dataset.idx);
      tplDraft.templates[idx].afmt = ta.value;
      updateLivePreview();
    };
  }
  for (const btn of box.querySelectorAll('button.ts-face-del')) {
    btn.onclick = () => {
      const idx = Number(btn.dataset.idx);
      if (tplDraft.templates.length <= 1) return;
      tplDraft.templates.splice(idx, 1);
      renderFacesList();
      updateLivePreview();
    };
  }
}

function renderArtifactSwitcher() {
  const sel = el('tsArtifactSwitch');
  const opts = [];
  if (state.templates && state.templates.length) {
    opts.push('<optgroup label="模板 (.uat)">');
    for (const t of state.templates) {
      const val = 'uat:' + t.id;
      const selected = state.mode === 'uat' && tplDraft && tplDraft.id === t.id ? ' selected' : '';
      opts.push('<option value="' + esc(val) + '"' + selected + '>' + esc(t.name) + '</option>');
    }
    opts.push('</optgroup>');
  }
  if (state.presets && state.presets.length) {
    opts.push('<optgroup label="预设 (.uap)">');
    for (const p of state.presets) {
      const val = 'uap:' + p.id;
      const selected = state.mode === 'uap' && presetDraft && presetDraft.id === p.id ? ' selected' : '';
      opts.push('<option value="' + esc(val) + '"' + selected + '>' + esc(p.name) + '</option>');
    }
    opts.push('</optgroup>');
  }
  sel.innerHTML = opts.join('');
}

function renderHeader() {
  const isUat = state.mode === 'uat';
  const active = isUat ? tplDraft : presetDraft;
  const fallbackTitle = isUat ? '新建模板' : '新建预设';
  el('tsTitle').textContent = (active && active.name) ? active.name : fallbackTitle;
  el('tsModeBadge').textContent = isUat ? '.uat' : '.uap';
  const fp = active && active.filePath ? active.filePath : '';
  const badge = el('tsFileBadge');
  if (fp) {
    badge.style.display = '';
    badge.textContent = basename(fp);
    badge.title = fp;
    el('tsOpenSourceBtn').style.display = '';
  } else {
    badge.style.display = 'none';
    badge.textContent = '';
    badge.title = '';
    el('tsOpenSourceBtn').style.display = 'none';
  }
  el('tsStatusMsg').textContent = state.statusMessage || '';
  renderArtifactSwitcher();
}

function renderUatMode() {
  if (!tplDraft) tplDraft = makeDefaultTplDraft(state.activeTemplate);
  el('tsUatView').style.display = '';
  el('tsUapView').style.display = 'none';

  const ro = isBuiltin(tplDraft.id);
  el('tsTplBuiltinNotice').style.display = ro ? '' : 'none';
  el('tsTplName').value = tplDraft.name || '';
  el('tsTplType').value = tplDraft.type === 'cloze' ? 'cloze' : 'standard';
  el('tsTplCss').value = tplDraft.css || '';
  el('tsTplSaveBtn').disabled = ro;
  el('tsTplDeleteBtn').disabled = ro || !tplDraft.id;
  el('tsTplExtractBtn').disabled = !tplDraft.id && !tplDraft.filePath;

  renderFieldsList();
  renderInsertChips();
  renderFacesList();
  renderSampleInputs();
  updateLivePreview();
}

function renderUapMode() {
  if (!presetDraft) presetDraft = makeDefaultPresetDraft(state.activePreset);
  el('tsUatView').style.display = 'none';
  el('tsUapView').style.display = '';

  el('tsPresetName').value = presetDraft.name || '';
  el('tsPresetDesc').value = presetDraft.description || '';
  const tplSel = el('tsPresetDefaultTpl');
  const templates = state.templates || [];
  tplSel.innerHTML = templates.map((t) =>
    '<option value="' + esc(t.id) + '"' + (t.id === presetDraft.defaultTemplateId ? ' selected' : '') + '>' + esc(t.name) + '</option>',
  ).join('') || '<option value="basic">Basic</option>';
  tplSel.value = presetDraft.defaultTemplateId || (templates[0] && templates[0].id) || 'basic';

  el('tsPresetNewLimit').value = String(presetDraft.dailyNewLimit ?? 20);
  el('tsPresetReviewLimit').value = String(presetDraft.dailyReviewLimit ?? 200);
  el('tsPresetRetention').value = String(presetDraft.desiredRetention ?? 0.9);
  el('tsPresetTags').value = (presetDraft.tags || []).join(' ');
  el('tsPresetDeleteBtn').disabled = !presetDraft.id || !!presetDraft.builtin;
}

function render() {
  if (state.mode === 'uap') {
    presetDraft = makeDefaultPresetDraft(state.activePreset);
    renderUapMode();
  } else {
    tplDraft = makeDefaultTplDraft(state.activeTemplate);
    sampleValues = {};
    renderUatMode();
  }
  renderHeader();
}

function saveTemplate() {
  if (!tplDraft) return;
  tplDraft.name = (el('tsTplName').value || '').trim();
  tplDraft.type = el('tsTplType').value === 'cloze' ? 'cloze' : 'standard';
  tplDraft.css = el('tsTplCss').value || '';
  if (!tplDraft.name) {
    el('tsStatusMsg').textContent = '请填写模板名称';
    return;
  }
  if (isBuiltin(tplDraft.id)) {
    el('tsStatusMsg').textContent = '内置模板不可覆盖，请先克隆';
    return;
  }
  const fields = (tplDraft.fields || []).map(sanitizeField).filter(Boolean);
  if (!fields.length) {
    el('tsStatusMsg').textContent = '请至少添加一个有效字段';
    return;
  }
  el('tsStatusMsg').textContent = '正在保存模板...';
  post({
    type: 'saveTemplate',
    artifact: {
      id: tplDraft.id || undefined,
      name: tplDraft.name,
      type: tplDraft.type,
      fields,
      templates: tplDraft.templates,
      css: tplDraft.css,
      filePath: tplDraft.filePath || undefined,
    },
  });
}

function savePreset() {
  if (!presetDraft) return;
  const name = (el('tsPresetName').value || '').trim();
  if (!name) {
    el('tsStatusMsg').textContent = '请填写预设名称';
    return;
  }
  const retention = Number(el('tsPresetRetention').value);
  if (!Number.isFinite(retention) || retention < 0.7 || retention > 0.99) {
    el('tsStatusMsg').textContent = '目标保留率须在 0.70 – 0.99 之间';
    return;
  }
  const dailyNewLimit = Math.max(0, Math.floor(Number(el('tsPresetNewLimit').value) || 0));
  const dailyReviewLimit = Math.max(0, Math.floor(Number(el('tsPresetReviewLimit').value) || 0));
  const tags = String(el('tsPresetTags').value || '')
    .split(/[\\s,，;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  el('tsStatusMsg').textContent = '正在保存预设...';
  post({
    type: 'savePreset',
    artifact: {
      id: presetDraft.id || undefined,
      name,
      description: (el('tsPresetDesc').value || '').trim(),
      defaultTemplateId: el('tsPresetDefaultTpl').value || 'basic',
      dailyNewLimit,
      dailyReviewLimit,
      desiredRetention: Math.round(retention * 100) / 100,
      tags,
      filePath: presetDraft.filePath || undefined,
    },
  });
}

function ucBoot() {
  el('tsArtifactSwitch').onchange = () => {
    const val = el('tsArtifactSwitch').value || '';
    const idx = val.indexOf(':');
    if (idx > 0) {
      post({ type: 'switchArtifact', kind: val.slice(0, idx), id: val.slice(idx + 1) });
    }
  };
  el('tsOpenSourceBtn').onclick = () => {
    const active = state.mode === 'uap' ? presetDraft : tplDraft;
    if (active && active.filePath) {
      post({ type: 'openSource', filePath: active.filePath });
    }
  };

  // .uat 控件事件
  for (const btn of el('tsTplPresetBar').querySelectorAll('button.ts-preset-chip')) {
    btn.onclick = () => {
      const preset = TEMPLATE_PRESETS.find((p) => p.key === btn.dataset.preset);
      if (!preset) return;
      tplDraft = makeDefaultTplDraft({
        id: '',
        name: preset.name,
        type: preset.type,
        fields: [...preset.fields],
        templates: preset.templates.map((t) => ({ name: t.name, qfmt: t.front, afmt: t.back })),
        css: preset.css,
        builtin: false,
      });
      sampleValues = {};
      state.statusMessage = '已载入预设「' + preset.label + '」';
      renderUatMode();
      renderHeader();
    };
  }
  el('tsTplName').oninput = () => {
    if (tplDraft) {
      tplDraft.name = el('tsTplName').value;
      el('tsTitle').textContent = tplDraft.name.trim() || '新建模板';
    }
  };
  el('tsTplType').onchange = () => {
    if (tplDraft) {
      tplDraft.type = el('tsTplType').value === 'cloze' ? 'cloze' : 'standard';
      renderInsertChips();
      updateLivePreview();
    }
  };
  el('tsTplCss').oninput = () => {
    if (tplDraft) {
      tplDraft.css = el('tsTplCss').value;
      updateLivePreview();
    }
  };
  el('tsTplAddFieldBtn').onclick = () => {
    if (!tplDraft) return;
    const inp = el('tsTplNewFieldInput');
    const name = sanitizeField(inp.value);
    if (!name) return;
    if (!tplDraft.fields.includes(name)) tplDraft.fields.push(name);
    inp.value = '';
    renderFieldsList();
    renderInsertChips();
    renderSampleInputs();
    updateLivePreview();
  };
  el('tsTplAddFaceBtn').onclick = () => {
    if (!tplDraft) return;
    const n = tplDraft.templates.length + 1;
    const f0 = tplDraft.fields[0] || 'Front';
    tplDraft.templates.push({ name: 'Card ' + n, qfmt: '{{' + f0 + '}}', afmt: '{{FrontSide}}\\n<hr id="answer">' });
    renderFacesList();
    updateLivePreview();
  };
  el('tsTplSaveBtn').onclick = saveTemplate;
  el('tsTplCloneBtn').onclick = () => {
    if (!tplDraft) return;
    tplDraft = makeDefaultTplDraft({
      ...tplDraft,
      id: '',
      name: (tplDraft.name || '模板') + ' (副本)',
      filePath: '',
      builtin: false,
    });
    state.statusMessage = '已克隆为可编辑副本';
    renderUatMode();
    renderHeader();
  };
  el('tsTplExtractBtn').onclick = () => {
    if (!tplDraft) return;
    post({ type: 'extractToUnidit', id: tplDraft.id, filePath: tplDraft.filePath || undefined });
  };
  el('tsTplDeleteBtn').onclick = () => {
    if (!tplDraft || !tplDraft.id || isBuiltin(tplDraft.id)) return;
    post({ type: 'deleteTemplate', id: tplDraft.id });
  };

  // .uap 控件事件
  el('tsPresetName').oninput = () => {
    if (presetDraft) {
      presetDraft.name = el('tsPresetName').value;
      el('tsTitle').textContent = presetDraft.name.trim() || '新建预设';
    }
  };
  el('tsPresetSaveBtn').onclick = savePreset;
  el('tsPresetDeleteBtn').onclick = () => {
    if (!presetDraft || !presetDraft.id || presetDraft.builtin) return;
    post({ type: 'deletePreset', id: presetDraft.id });
  };

  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && String(e.key || '').toLowerCase() === 's') {
      e.preventDefault();
      if (state.mode === 'uap') savePreset();
      else saveTemplate();
    }
  });

  render();
  post({ type: 'ready' });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ucBoot); else ucBoot();

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg) return;
  if (msg.type === 'state' && msg.state) {
    state = msg.state;
    render();
  } else if (msg.type === 'status') {
    state.statusMessage = msg.message || '';
    el('tsStatusMsg').textContent = state.statusMessage;
  }
});

window.__ucTemplateStudio = {
  setState(next) { state = next; render(); },
  getState() { return state; },
  getDraft() { return state.mode === 'uap' ? presetDraft : tplDraft; },
};
</script>
</body>
</html>`
}
