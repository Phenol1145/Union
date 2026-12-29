/**
 * Webview 纯 HTML/JS 生成（无 vscode 依赖，可独立打包验证）
 *
 * 复刻 Unimap 成熟交互引擎：
 * - 表格编辑（DatasetEditorPanel.vue）：双模式键盘状态机
 *   （浏览态 Tab 右插列 · Shift+Tab 左插列 · Enter 下插行 · Shift+Enter 上插行 · hjkl/方向键移动 ·
 *    Space/F2/双击编辑 · Delete/Backspace 清空 · Alt+Enter 下插行 · Alt+Tab/Alt+Shift+Enter 右插列；
 *    编辑态 Enter / Shift+Enter 提交并退出编辑（不插行），Tab / Shift+Tab 先提交再右 / 左插列 · Esc 放弃草稿退回同格浏览态）
 *    + 格内 $LaTeX$ 公式渲染 + 右下角实时预览 + 列移动/删除 + 只读 A/B/C 列标
 *    + 浏览态或对应行列首 Shift+左右交换整列、Shift+上下交换整行，焦点跟随原数据
 *    + 行/列首键盘可达焦点（k 上出数据区到列首 · h 左出到行首）· Space 轮换行列对齐
 * - 文献摘录（LiteratureEditorPanel.vue）：元数据（标题/作者/年份/定位/DOI/路径/锚点）+
 *   原文摘录 + 上下文（contextBefore/After）卡片 + 「从 Zotero 同步文献库」
 * - 图谱编辑：干净固定列表格数据库编辑器（节点表 / 边表 / 类型定义），
 *   力学参数（bgMatrix/bgRadius/linkStrength/linkRadius/accelSplit）不在本编辑器呈现，
 *   由「动力学模拟」打开独立 Dynamics Simulation View（dynamicsHtml.ts）调参；
 *   collectGraph() 完整保留既有动力学参数不丢失
 * - 其余分类：JSON 结构化编辑回退
 */

import { TABLE_RENDERER_CSS, TABLE_RENDERER_JS } from './tableRendererBundle'

// esbuild embeds the UniMap renderer and fonts only in the TableDB Webview.
declare const __TABLE_RENDERER_JS__: string | undefined
declare const __TABLE_RENDERER_CSS__: string | undefined

export type EditorKind = 'table' | 'literature' | 'graph' | 'json'

/** 数据集分类 → 编辑器形态 */
export function editorKindOf(category: string): EditorKind {
    if (category === 'tables') return 'table'
    if (category === 'literature' || category === 'excerpts') return 'literature'
    if (category === 'graphs') return 'graph'
    return 'json'
}

/**
 * 生成自包含 Webview HTML（CSP：仅 nonce 脚本 + 内联样式）。
 * 注意：内嵌 JS 刻意避免模板字符串与 `${`（处于 TS 模板字面量内），字符串一律拼接；
 * 正则中的反斜杠在 TS 源里双写（\\d → 输出 \d）。
 */
export function buildEditorHtml(kind: EditorKind, category: string, categoryLabel: string, nonce: string): string {
    const csp = [
        "default-src 'none'",
        "style-src 'unsafe-inline'",
        `script-src 'nonce-${nonce}'`,
        ...(kind === 'table' ? ['font-src data:'] : []),
    ].join('; ')

    const rendererCss = kind === 'table'
        ? (typeof __TABLE_RENDERER_CSS__ === 'string' ? __TABLE_RENDERER_CSS__ : TABLE_RENDERER_CSS)
        : ''
    const rendererJs = kind === 'table'
        ? (typeof __TABLE_RENDERER_JS__ === 'string' ? __TABLE_RENDERER_JS__ : TABLE_RENDERER_JS)
        : ''

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>
  ${rendererCss}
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

  /* ---------- 顶栏 ---------- */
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
  #name {
    flex: 1 1 180px; min-width: 140px;
    font-size: 15px; font-weight: 600;
    padding: 4px 8px; border-radius: 5px;
    color: var(--vscode-input-foreground);
    background: transparent;
    border: 1px solid transparent;
    outline: none;
  }
  #name:hover, #name:focus {
    border-color: var(--vscode-input-border, var(--vscode-focusBorder));
    background: var(--vscode-input-background);
  }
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
  #status { font-size: 12px; color: var(--vscode-descriptionForeground); margin-left: 4px; white-space: nowrap; }
  #status.error { color: var(--vscode-errorForeground); opacity: 1; }
  #bannerSlot { flex: none; }
  .banner {
    display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
    padding: 8px 10px; margin: 8px 12px 0; border-radius: 5px; font-size: 12px;
    background: var(--vscode-editorWidget-background);
    border: 1px solid var(--vscode-editorWidget-border, var(--vscode-widget-border, rgba(128,128,128,.4)));
  }
  .banner button { padding: 3px 10px; }

  /* ---------- 表格编辑器 ---------- */
  #body { flex: 1; display: flex; flex-direction: column; min-height: 0; }
  .ds-editor-bar {
    display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
    padding: 6px 12px; flex: none;
  }
  .ds-editor-hint {
    flex: 1; font-size: 11px; color: var(--vscode-descriptionForeground);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .ds-office-companion {
    display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
  }
  .ds-uri-badge {
    padding: 2px 8px; border-radius: 4px; font-size: 11px;
    font-family: var(--vscode-editor-font-family, monospace);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
    color: var(--vscode-foreground);
    user-select: all;
    white-space: nowrap;
  }
  .ds-grid-wrap { flex: 1; overflow: auto; padding: 4px 12px 10px; }
  .ds-grid { border-collapse: collapse; font-size: 13px; min-width: 100%; }
  .ds-grid th, .ds-grid td {
    border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.35));
    padding: 0; position: relative; min-width: 120px; max-width: 280px;
  }
  .ds-grid .cell {
    width: 100%; border: none; background: transparent;
    padding: 7px 10px; font-size: 13px;
    color: var(--vscode-input-foreground);
    outline: none; box-sizing: border-box; font-family: inherit;
  }
  .ds-grid .cell:focus {
    background: color-mix(in srgb, var(--accent) 7%, transparent);
    box-shadow: inset 0 0 0 2px var(--vscode-widget-border, rgba(128,128,128,.5));
  }
  .ds-grid .cell[readonly]:focus {
    box-shadow: inset 0 0 0 2px var(--vscode-widget-border, rgba(128,128,128,.5));
    background: var(--vscode-input-background);
  }
  /* 布局态只读格：默认光标 + 隐藏插入符（退出编辑态后视觉上立即回到布局态） */
  .ds-grid .cell[readonly] { cursor: default; caret-color: transparent; }
  .ds-grid .cell.editing {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    box-shadow: inset 0 0 0 2px var(--accent);
    cursor: text; caret-color: auto;
  }
  /* Rendered content sizes the row. Keep the original control over the entire cell for navigation. */
  .ds-grid textarea.cell {
    display: block; resize: none; tab-size: 4; line-height: 1.45;
    font-family: var(--vscode-editor-font-family, monospace);
  }
  .ds-grid textarea.cell.editing { min-width: 210px; max-height: 36vh; }
  .ds-grid td.has-rendering:not(.is-editing) .cell {
    position: absolute; inset: 0; height: 100%; color: transparent; caret-color: transparent;
  }
  .ds-grid td.has-rendering:not(.is-editing) .cell::selection { background: transparent; color: transparent; }
  .cell-math-display {
    display: none; position: relative; padding: 7px 10px; pointer-events: none;
    font-size: 13px; line-height: 1.45; overflow-wrap: anywhere;
  }
  .ds-grid td.has-rendering:not(.is-editing) .cell-math-display { display: block; }
  .ds-grid .cell[data-kind="code"] + .cell-math-display {
    white-space: pre-wrap; font-family: var(--vscode-editor-font-family, monospace);
    tab-size: 4; text-align: left !important; max-height: 15em; overflow: hidden;
  }
  .cell-math-display .katex-display { margin: 0; }
  .ds-preview-body .katex-display { margin: .18em 0; min-width: max-content; }
  .ds-grid td:has(.katex, .katex-error) { max-width: none; }
  .ds-grid td:has([data-kind="code"]) { max-width: min(520px, 65vw); }
  .ds-cell-controls {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 5px 12px 8px;
  }
  .ds-cell-controls .ds-cell-address {
    min-width: 3em; text-align: center; font: 12px var(--vscode-editor-font-family, monospace);
    color: var(--vscode-textLink-foreground); font-weight: 600;
  }
  .ds-cell-controls select, .ds-cell-controls input {
    min-height: 25px; max-width: 125px; padding: 2px 6px; font: inherit;
    background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground);
    border: 1px solid var(--vscode-dropdown-border, transparent); border-radius: 4px;
  }
  .ds-cell-controls :disabled { opacity: .6; cursor: default; }
  .ds-cell-controls .ds-editor-hint { min-width: 100px; }
  /* 预览放在底栏右侧，让滚动区在最后一行也为它留出空间。 */
  .ds-math-preview {
    margin-left: auto; min-width: 0; width: min(380px, 48vw);
    padding: 8px 12px; border-radius: 8px;
    background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
    border: 1px solid var(--vscode-editorWidget-border, var(--vscode-widget-border, rgba(128,128,128,.4)));
    box-shadow: 0 2px 8px var(--vscode-widget-shadow, rgba(0,0,0,.12));
  }
  .ds-preview-heading {
    display: flex; align-items: center; justify-content: space-between;
    font-size: 11px; color: var(--vscode-descriptionForeground); font-weight: 600;
  }
  .ds-preview-cell { color: var(--vscode-textLink-foreground, var(--accent)); font-family: var(--vscode-editor-font-family, monospace); }
  .ds-preview-body {
    font-size: 16px; line-height: 1.6; padding: 6px 0 2px; text-align: center;
    overflow: auto; max-height: min(180px, 22vh); overflow-wrap: anywhere;
  }
  .ds-preview-body .katex { font-size: 1.18em; }
  .ds-editor-footer .ds-editor-hint {
    display: flex; flex-wrap: wrap; gap: 5px 18px; line-height: 1.45;
  }
  .ds-editor-footer .ds-editor-hint span { white-space: normal; }
  @media (max-width: 760px) {
    .ds-editor-footer:has(.ds-math-preview:not([hidden])) .ds-editor-hint { display: none; }
    .ds-math-preview { flex: 1; max-width: 380px; }
  }
  .ds-index-col {
    min-width: 46px !important; width: 46px;
    background: color-mix(in srgb, var(--vscode-editorWidget-background, rgba(128,128,128,.15)) 70%, transparent);
    text-align: center; color: var(--vscode-descriptionForeground);
    font-size: 11px; padding: 7px 4px !important; position: relative;
  }
  .ds-col-head {
    background: color-mix(in srgb, var(--vscode-editorWidget-background, rgba(128,128,128,.15)) 70%, transparent);
    min-width: 140px; cursor: default; text-align: center;
  }
  /* 只读列标 A/B/C…（主标签，居中，不可编辑） */
  .ds-col-no {
    display: block; text-align: center;
    padding: 8px 10px; font-size: 12.5px; font-weight: 600;
    color: var(--vscode-input-foreground);
    pointer-events: none; user-select: none;
  }
  /* 行/列首焦点环（键盘可达） */
  .ds-col-head:focus, .ds-index-col[data-row-head]:focus {
    outline: none;
    box-shadow: inset 0 0 0 2px var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  /* 非默认对齐徽标（居中/居右；空徽标隐藏） */
  .ds-align-tag {
    position: absolute; bottom: 1px; right: 3px;
    font-size: 9px; line-height: 1; padding: 1px 3px; border-radius: 3px;
    color: var(--vscode-descriptionForeground);
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    pointer-events: none;
  }
  .ds-align-tag:empty { display: none; }
  .ds-col-ops { display: none; position: absolute; top: 2px; left: 3px; gap: 2px; }
  .ds-col-head:hover .ds-col-ops { display: flex; }
  .ds-col-ops button, .ds-row-del {
    border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.4));
    background: var(--vscode-editor-background);
    border-radius: 3px; font-size: 9px; line-height: 1;
    padding: 2px 4px; cursor: pointer;
    color: var(--vscode-descriptionForeground);
  }
  .ds-col-ops button:hover { color: var(--accent); border-color: var(--accent); }
  .ds-col-ops button.danger:hover, .ds-row-del:hover { color: #dc2626; border-color: #dc2626; }
  .ds-row-del { display: none; position: absolute; top: 3px; right: 3px; }
  .ds-index-col:hover .ds-row-del { display: block; }
  .ds-add-col { border: none !important; background: transparent; min-width: 52px !important; width: 52px; }
  .ds-add-col button, .ds-add-row {
    border: none; background: transparent; color: var(--vscode-descriptionForeground);
    cursor: pointer; font-size: 12px; padding: 6px 8px; white-space: nowrap;
  }
  .ds-add-col button:hover, .ds-add-row:hover { color: var(--accent); }
  .ds-editor-footer {
    display: flex; align-items: center; gap: 12px; flex: none;
    padding: 8px 12px 10px;
    border-top: 1px solid var(--vscode-widget-border, rgba(128,128,128,.3));
  }
  .ds-add-row {
    border: 1px dashed var(--vscode-widget-border, rgba(128,128,128,.45)) !important;
    border-radius: 8px !important; padding: 5px 14px !important; font-size: 13px !important;
    color: var(--vscode-foreground) !important;
  }
  .ds-grid-empty {
    padding: 24px; text-align: center; color: var(--vscode-descriptionForeground); font-size: 13px;
  }

  /* ---------- 文献摘录卡片 ---------- */
  .lep { flex: 1; display: flex; flex-direction: column; min-height: 0; padding: 16px; gap: 16px; overflow-y: auto; }
  .lep-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; flex: none; }
  .lep-field { display: flex; flex-direction: column; gap: 4px; font-size: 11px; letter-spacing: .04em; color: var(--vscode-descriptionForeground); min-width: 0; }
  .lep-field input, .lep-field textarea {
    border: 1px solid var(--vscode-input-border, rgba(128,128,128,.4));
    border-radius: 6px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    padding: 6px 8px; font-size: 13px; outline: none; font-family: inherit; width: 100%;
  }
  .lep-field input:focus, .lep-field textarea:focus { border-color: var(--accent); }
  .lep-text {
    min-height: 150px; resize: vertical; line-height: 21px;
    font-family: 'Songti SC', 'Noto Serif CJK SC', Georgia, serif;
    font-style: italic;
  }
  .lep-ctx-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; flex: none; }
  .lep-ctx { min-height: 76px; resize: vertical; font-size: 12px; line-height: 18px; }
  .lep-meta-line { font-size: 11px; color: var(--vscode-descriptionForeground); flex: none; }
  .lit-list { display: flex; flex-direction: column; gap: 8px; }
  .paper-card {
    flex: none; display: flex; flex-direction: column; gap: 4px;
    padding: 8px 12px; border-radius: 6px; cursor: pointer;
    border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.22));
  }
  .paper-card:hover { background: var(--vscode-list-hoverBackground); }
  .paper-card:focus { outline: none; border-color: var(--vscode-focusBorder); }
  .paper-title { font-size: var(--vscode-font-size, 13px); font-weight: 600; line-height: 1.45; color: var(--vscode-foreground); }
  .paper-meta { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 12px; color: var(--vscode-descriptionForeground); }
  .paper-meta-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .paper-tags { display: inline-flex; gap: 4px; flex: none; margin-left: auto; }
  .paper-tag {
    font-size: 11px; padding: 0 6px; border-radius: 3px; white-space: nowrap;
    background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); opacity: .85;
  }
  .paper-abstract {
    display: none; font-size: 12px; line-height: 18px; white-space: pre-wrap;
    color: var(--vscode-foreground); opacity: .9;
    border-left: 2px solid var(--vscode-focusBorder); padding-left: 8px; margin-top: 4px;
  }
  .paper-expand-hint { font-size: 11px; color: var(--vscode-descriptionForeground); flex: none; }

  /* ---------- PaperVault 分页栏 ---------- */
  .lit-pager {
    flex: none; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    padding: 0 0 8px;
  }
  .lit-page-size { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--vscode-descriptionForeground); }
  .lit-page-size select {
    border: 1px solid var(--vscode-input-border, rgba(128,128,128,.4));
    border-radius: 5px; background: var(--vscode-input-background);
    color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
    padding: 3px 6px; font-size: 12px; outline: none; font-family: inherit;
  }
  .lit-page-size select:focus { border-color: var(--accent); }
  button.lit-nav {
    border: none; background: transparent;
    color: var(--vscode-descriptionForeground);
    border-radius: 4px; font-size: 12px; padding: 2px 8px; cursor: pointer;
    font-family: inherit; white-space: nowrap;
  }
  button.lit-nav:hover:not(:disabled) { color: var(--vscode-foreground); background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,.15)); }
  button.lit-nav:disabled { opacity: .45; cursor: default; }
  .lit-page-info { font-size: 12px; color: var(--vscode-foreground); white-space: nowrap; }
  .lit-page-summary { font-size: 11px; color: var(--vscode-descriptionForeground); margin-left: auto; white-space: nowrap; }

  /* ---------- 图谱固定列表格编辑器 ---------- */
  .gt-tabs {
    display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
    padding: 6px 12px 8px; flex: none;
    border-bottom: 1px solid var(--vscode-widget-border, rgba(128,128,128,.3));
  }
  .gt-tab {
    border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,.4)));
    background: transparent;
    color: var(--vscode-descriptionForeground);
    padding: 4px 14px; border-radius: 8px; cursor: pointer; font-size: 12px;
  }
  .gt-tab:hover { color: var(--accent); border-color: var(--accent); }
  .gt-tab.active {
    background: color-mix(in srgb, var(--accent) 14%, transparent);
    border-color: var(--accent); color: var(--accent); font-weight: 600;
  }
  .gt-hint {
    margin-left: auto; font-size: 11px; color: var(--vscode-descriptionForeground);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 52%;
  }
  .gm-scroll { flex: 1; overflow: auto; padding: 10px 16px 20px; display: flex; flex-direction: column; gap: 12px; }
  .gm-section { display: flex; flex-direction: column; gap: 6px; }
  .gm-sec-title {
    font-size: 11px; font-weight: 600; letter-spacing: .5px;
    text-transform: uppercase; color: var(--vscode-descriptionForeground);
  }
  .gm-hint { font-size: 11px; color: var(--vscode-descriptionForeground); }
  .gm-x {
    flex: none; border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.4));
    background: transparent; color: var(--vscode-descriptionForeground);
    border-radius: 4px; font-size: 11px; padding: 2px 7px; cursor: pointer;
  }
  .gm-x:hover { color: #dc2626; border-color: #dc2626; }
  .gm-add {
    align-self: flex-start;
    border: 1px dashed var(--vscode-widget-border, rgba(128,128,128,.45));
    background: transparent; color: var(--vscode-descriptionForeground);
    padding: 4px 12px; border-radius: 7px; cursor: pointer; font-size: 12px;
  }
  .gm-add:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
  .gm-add:disabled { opacity: .5; cursor: not-allowed; }
  .gft-wrap { overflow-x: auto; }
  .gft { border-collapse: collapse; font-size: 12.5px; width: 100%; min-width: 560px; }
  .gft th {
    border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.35));
    background: color-mix(in srgb, var(--vscode-editorWidget-background, rgba(128,128,128,.15)) 70%, transparent);
    padding: 6px 10px; font-weight: 600; font-size: 11.5px; text-align: left;
    white-space: nowrap; color: var(--vscode-descriptionForeground);
  }
  .gft td {
    border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.35));
    padding: 0; min-width: 90px;
  }
  .gft td.idx, .gft th.idx { width: 42px; min-width: 42px; max-width: 42px; text-align: center; }
  .gft td.idx { color: var(--vscode-descriptionForeground); font-size: 11px; }
  .gft td.ops, .gft th.ops { width: 58px; min-width: 58px; max-width: 58px; text-align: center; }
  .gft td.dir { white-space: nowrap; text-align: center; padding: 5px 8px; font-size: 12px; }
  .gft input[type="text"] {
    width: 100%; border: none; background: transparent;
    padding: 6px 9px; font-size: 12.5px; outline: none;
    color: var(--vscode-input-foreground); font-family: inherit; box-sizing: border-box;
  }
  .gft input[type="text"]:focus {
    background: color-mix(in srgb, var(--accent) 10%, transparent);
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .gft input[type="text"].invalid {
    color: var(--vscode-errorForeground, #dc2626);
    box-shadow: inset 0 0 0 1px #dc2626;
  }
  .gft select {
    width: 100%; border: none; background: transparent;
    padding: 5px 6px; font-size: 12.5px; outline: none; font-family: inherit;
    color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
  }
  .gft select:focus { background: color-mix(in srgb, var(--accent) 10%, transparent); }
  .gft input[type="color"] {
    width: 34px; height: 25px; padding: 1px 2px; border-radius: 5px; cursor: pointer;
    border: 1px solid var(--vscode-input-border, rgba(128,128,128,.4));
    background: var(--vscode-input-background);
  }
  .gft .dir-cell input { margin: 0; }
  .gv-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; vertical-align: middle; }
  .gft-empty { padding: 14px; text-align: center; color: var(--vscode-descriptionForeground); font-size: 12px; }

  /* ---------- JSON 回退 ---------- */
  #jsonEditor {
    flex: 1; width: 100%; min-height: 200px; resize: none;
    font-family: var(--vscode-editor-font-family, monospace); font-size: 12.5px; line-height: 1.5;
    padding: 10px; border-radius: 5px; tab-size: 2; margin: 10px 12px;
    color: var(--vscode-input-foreground); background: var(--vscode-input-background);
    border: 1px solid var(--vscode-input-border, transparent); outline: none;
    white-space: pre; overflow: auto;
  }
  #jsonEditor:focus { border-color: var(--accent); }
</style>
</head>
<body>
<div class="header">
  <span class="badge">${escapeHtml(categoryLabel)}</span>
  <input id="name" type="text" placeholder="数据集名称" spellcheck="false">
  <button id="saveBtn" class="act" title="保存 (⌘S / Ctrl+S)">保存</button>
  <button id="reloadBtn" class="act secondary" title="丢弃未保存更改，重新拉取远端版本">重载</button>
  ${kind === 'graph' ? '<button id="dynBtn" class="act secondary" title="打开独立动力学模拟视图（力学参数调参）">动力学模拟</button>' : ''}
  ${category === 'literature' ? '<button id="zoteroBtn" class="act secondary" title="从本地 Zotero 拉取整库并覆盖本集合">同步 Zotero</button>' : ''}
  <button id="autoSyncToggle" class="act secondary" title="切换本编辑器的自动同步（全局默认 unidataset.autoSync）">自动同步: 开</button>
  <span id="status"></span>
</div>
<div id="bannerSlot"></div>
<div id="body"></div>
<script nonce="${nonce}">
(function () {
  'use strict';
  var vscode = acquireVsCodeApi();
  var kind = ${JSON.stringify(kind)};
  var category = ${JSON.stringify(category)};

  // ================= 基础状态 =================

  var data = null;
  var datasetId = '';
  var readonlyLegacy = false;
  var dirty = false;
  var saving = false;
  var zoteroBusy = false;

  // ---- 实时自动同步（Auto-Sync）状态 ----
  var editSeq = 0;         // 本地编辑序号（每次变更 +1）
  var inFlightSeq = 0;     // 已发出 save 的序号（在途）
  var syncedSeq = 0;       // 已被远端确认的序号
  var autoSyncEnabled = true;
  var autoSyncDelayMs = 500;
  var autoSyncTimer = null;
  var retryTimer = null;

  var nameInput = document.getElementById('name');
  var statusEl = document.getElementById('status');
  var bannerSlot = document.getElementById('bannerSlot');
  var bodyEl = document.getElementById('body');
  var zoteroBtn = document.getElementById('zoteroBtn');
  var dynBtn = document.getElementById('dynBtn');
  var autoSyncToggle = document.getElementById('autoSyncToggle');

  if (dynBtn) dynBtn.addEventListener('click', function () { post({ type: 'open-dynamics' }); });
  if (zoteroBtn) {
    zoteroBtn.addEventListener('click', function () {
      if (zoteroBusy) return;
      zoteroBusy = true;
      zoteroBtn.disabled = true;
      setStatus('Zotero 同步中…', false);
      post({ type: 'sync-zotero' });
    });
  }
  document.getElementById('saveBtn').addEventListener('click', function () { doSave(); });
  document.getElementById('reloadBtn').addEventListener('click', function () { post({ type: 'reload' }); });
  nameInput.addEventListener('input', function () { setDirty(true); });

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

  /** 重置同步序列与定时器（init / 远端数据应用时调用） */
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

  /** 切走前即冲即走：取消待发定时器，立即把脏改动发往远端 */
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

  // 表格模型（Unimap Dataset：columns [{id,name}] / rows [{id,cells}]）
  var cols = [];
  var rows = [];

  // 单元格编辑态由行列 ID 标记，按键只作用于当前聚焦的单元格。
  var editingCell = null;
  var draft = '';

  // 图谱模型
  var g = null;
  var graphTab = 'nodes';
  var pendingFocusNodeId = null;

  // Zotero 文献卡片墙状态（过滤词跨重渲染保留 + 摘要展开集合）
  var litFilter = '';
  var litExpanded = {};
  // PaperVault 分页状态（整库同步后 >100 篇分页浏览）
  var litPageSize = 50;
  var litPage = 1;

  // 捕获阶段统一处理插行和插列，避免 Tab 离开表格或一次操作触发两次插入。
  window.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      doSave();
      return;
    }
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    var enterKey = e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter';
    var tabKey = e.key === 'Tab' || e.code === 'Tab';
    var ae = document.activeElement;
    if (ae === nameInput && (enterKey || e.key === 'Escape')) {
      e.preventDefault();
      e.stopPropagation();
      ae.blur();
      return;
    }
    if (kind !== 'table' || !ae || ae !== e.target || !ae.matches('.cell')) return;
    if (editingCell && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancelEdit(true);
      clearSelection();
      return;
    }
    if (editingCell && ae.tagName === 'TEXTAREA' && enterKey && e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      ae.setRangeText('\\n', ae.selectionStart, ae.selectionEnd, 'end');
      ae.dispatchEvent(new Event('input'));
      return;
    }
    if ((!enterKey && !tabKey) || e.ctrlKey || e.metaKey || (editingCell && e.altKey)) return;
    var pos = findCellCoords(ae.getAttribute('data-r'), ae.getAttribute('data-c'));
    if (pos.r < 0 || pos.c < 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (editingCell) {
      commitEdit(true);
      clearSelection();
      if (enterKey) return;
    }
    // 保留浏览态 Alt+Enter 下插行、Alt+Tab / Alt+Shift+Enter 右插列。
    var column = tabKey || (e.altKey && e.shiftKey);
    insertAtCell(pos.r, pos.c, column, e.shiftKey && !e.altKey);
  }, true);

  /** 清空文本选区（退出编辑态后不残留高亮） */
  function clearSelection() {
    try {
      var sel = window.getSelection && window.getSelection();
      if (sel && sel.removeAllRanges) sel.removeAllRanges();
    } catch (err) { /* noop */ }
  }

  function post(msg) { vscode.postMessage(msg); }

  function setStatus(text, isError) {
    statusEl.textContent = text || '';
    statusEl.className = isError ? 'error' : '';
  }

  function renderStatus() {
    if (saving) { setStatus('保存中…', false); return; }
    if (zoteroBusy) { setStatus('Zotero 同步中…', false); return; }
    if (dirty) { setStatus(autoSyncEnabled ? '● 待自动同步…' : '● 未保存更改', false); return; }
    setStatus('已同步', false);
  }

  function setDirty(v) {
    if (v === true) { markEdited(); return; }
    if (dirty === v) { renderStatus(); return; }
    dirty = v;
    post({ type: 'dirty', value: v });
    renderStatus();
  }

  /** 任何编辑变更：editSeq++ → 置脏上报 → 防抖调度自动同步 */
  function markEdited() {
    editSeq++;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    if (!dirty) {
      dirty = true;
      post({ type: 'dirty', value: true });
    }
    if (autoSyncEnabled) scheduleAutoSync(autoSyncDelayMs);
    renderStatus();
  }

  function nameVal() { return nameInput.value.trim(); }

  function uid() { return 'r' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); }

  function isArray(x) { return Object.prototype.toString.call(x) === '[object Array]'; }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  /** A/B/C… 列标（与表格习惯一致） */
  function colLabel(n) {
    var s = '';
    do {
      s = String.fromCharCode(65 + (n % 26)) + s;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return s;
  }

  /** 对齐归一：仅 'center'|'right' 有效（'left'/非法 → undefined，默认左对齐不落库） */
  function normAlign(v) { return (v === 'center' || v === 'right') ? v : undefined; }
  /** 轮换顺序：left(未设) → center → right → left(未设) */
  function nextAlign(v) { return v === 'center' ? 'right' : (v === 'right' ? undefined : 'center'); }
  function alignTagText(v) { return v === 'center' ? '居中' : (v === 'right' ? '居右' : ''); }

  // ============ 数据规范化（兼容旧 vscode 载荷 {key,title,type}+{c1:v} 与 Unimap {id,name}+{id,cells}） ============

  function normColumns(raw) {
    var out = [];
    if (isArray(raw)) {
      for (var i = 0; i < raw.length; i++) {
        var c = raw[i];
        if (typeof c === 'string') {
          out.push({ id: uid(), name: c });
        } else if (c && typeof c === 'object') {
          var id = (typeof c.id === 'string' && c.id) ? c.id : ((typeof c.key === 'string' && c.key) ? c.key : uid());
          var name = (typeof c.name === 'string' && c.name) ? c.name
            : ((typeof c.title === 'string' && c.title) ? c.title
              : ((typeof c.key === 'string' && c.key) ? c.key : '列 ' + (i + 1)));
          var col = { id: id, name: name };
          var al = normAlign(c.align);
          if (al) col.align = al;
          out.push(col);
        }
      }
    }
    return out;
  }

  function normRows(raw) {
    var out = [];
    if (isArray(raw)) {
      for (var i = 0; i < raw.length; i++) {
        var r = raw[i];
        var row = { id: (r && typeof r === 'object' && typeof r.id === 'string' && r.id) ? r.id : uid(), cells: {} };
        var rowAlign = (r && typeof r === 'object') ? normAlign(r.align) : undefined;
        if (isArray(r)) {
          for (var j = 0; j < cols.length && j < r.length; j++) row.cells[cols[j].id] = String(r[j] == null ? '' : r[j]);
        } else if (r && typeof r === 'object' && r.cells && typeof r.cells === 'object') {
          for (var k in r.cells) {
            if (Object.prototype.hasOwnProperty.call(r.cells, k)) row.cells[k] = r.cells[k];
          }
        } else if (r && typeof r === 'object') {
          for (var c2 = 0; c2 < cols.length; c2++) {
            var col = cols[c2];
            var v = r[col.id];
            if (v === undefined) v = r[col.name];
            row.cells[col.id] = (v === undefined || v === null) ? '' : String(v);
          }
        }
        if (rowAlign) row.align = rowAlign;
        if (r && r.cellTypes && typeof r.cellTypes === 'object') {
          for (var field of cols) {
            var type = r.cellTypes[field.id];
            if (type && (type.kind === 'code' || type.kind === 'formula')) setCellType(row, field.id, type.kind, type.language);
          }
        }
        out.push(row);
      }
    }
    return out;
  }

  /** 空表兜底：至少 1 列 + 1 行（1 个空单元格），作为构建第一行/第一列的起点（不置脏） */
  function ensureSeedCell() {
    if (cols.length === 0) cols.push({ id: 'c1', name: 'A' });
    if (rows.length === 0) {
      var cells = {};
      for (var i = 0; i < cols.length; i++) cells[cols[i].id] = '';
      rows.push({ id: uid(), cells: cells });
    }
  }

  function applyData(next) {
    data = next || {};
    var meta = (data.meta && typeof data.meta === 'object') ? data.meta : {};
    nameInput.value = String(data.name || data.title || meta.title || meta.name || '');
    if (kind === 'table') {
      cols = normColumns(data.columns);
      rows = normRows(data.rows);
      ensureSeedCell();
      renderTableView();
    } else if (kind === 'literature') {
      renderLiteratureView();
    } else if (kind === 'graph') {
      g = null;
      renderGraphView();
    } else {
      renderJsonView();
    }
  }

  // ================= UniMap KaTeX / code rendering =================
${rendererJs}

  function setCellType(row, colId, kind, language) {
    if (kind === 'text') {
      if (row.cellTypes) delete row.cellTypes[colId];
      return;
    }
    if (!row.cellTypes) row.cellTypes = Object.create(null);
    row.cellTypes[colId] = kind === 'code'
      ? { kind: 'code', language: typeof language === 'string' && language.trim() || 'plaintext' }
      : { kind: 'formula' };
  }

  function mathMarkup(input, text) {
    if (!text) return '';
    var kind = input.getAttribute('data-kind');
    if (kind === 'code') return '';
    if (kind === 'formula') return UniTableRenderer.renderCellFormula(text);
    return UniTableRenderer.hasCellMath(text) ? UniTableRenderer.renderCellMathHtml(text) : '';
  }

  // Let the grid scroll as a whole. Keep the input in front for navigation and editing.
  var formulaCells = new Map();
  function sizeFormulaCell(source, displayEl) {
    var size = source && UniTableRenderer.measureFormula(source.text, {
      kind: source.kind, fontSize: 13, lineHeight: 13 * 1.45,
      textWidth: source.kind === 'cell' ? 260 : undefined
    });
    // The renderer excludes padding. The display box uses border-box and 7px 10px padding.
    displayEl.style.minWidth = size ? Math.ceil(size.width + 20) + 'px' : '';
    // Mixed text can reflow when another row sets a wider column.
    displayEl.style.minHeight = size && source.kind === 'display' ? Math.ceil(size.height + 14) + 'px' : '';
  }
  if (kind === 'table') {
    var stopMeasuring = UniTableRenderer.onFormulaMetricsChange(function () {
      formulaCells.forEach(sizeFormulaCell);
    });
    window.addEventListener('pagehide', stopMeasuring);
  }

  function syncCellDisplay(td, input, text, align) {
    var displayEl = td.querySelector('.cell-math-display');
    displayEl.style.textAlign = align;
    var cellKind = input.getAttribute('data-kind');
    var html = text && cellKind === 'code'
      ? UniTableRenderer.renderCode(text, input.getAttribute('data-language'))
      : mathMarkup(input, text);
    if (html) {
      displayEl.innerHTML = html;
      td.classList.add('has-rendering');
    } else {
      displayEl.textContent = '';
      td.classList.remove('has-rendering');
    }
    if (html && cellKind !== 'code') {
      var source = { text: text, kind: cellKind === 'formula' ? 'display' : 'cell' };
      formulaCells.set(displayEl, source);
      sizeFormulaCell(source, displayEl);
    } else if (formulaCells.delete(displayEl)) {
      sizeFormulaCell(null, displayEl);
    }
  }

  var mathPreview, previewCell, previewBody;
  function updateMathPreview(input) {
    var html = input && mathMarkup(input, input.value);
    if (!html) {
      mathPreview.hidden = true;
      previewBody.textContent = '';
      return;
    }
    previewBody.innerHTML = html;
    mathPreview.hidden = false;
    input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // ================= 表格编辑器（DatasetEditorPanel 移植） =================

  function attrId(id) { return typeof CSS === 'undefined' ? id : CSS.escape(id); }
  function cellInput(rowId, colId) {
    return bodyEl.querySelector('.cell[data-r="' + attrId(rowId) + '"][data-c="' + attrId(colId) + '"]');
  }

  function rowHeadEl(rowId) { return bodyEl.querySelector('td.ds-index-col[data-row-head="' + attrId(rowId) + '"]'); }
  function colHeadEl(colId) { return bodyEl.querySelector('.ds-col-head[data-col-head="' + attrId(colId) + '"]'); }
  function focusRowHeader(rowId) { var td = rowHeadEl(rowId); if (td) td.focus(); }
  function focusColHeader(colId) { var th = colHeadEl(colId); if (th) th.focus(); }

  function focusCell(rowId, colId, select) {
    var input = cellInput(rowId, colId);
    if (!input) return;
    input.focus();
    if (select) input.select();
  }

  // Format for the text control only. Moving rows must never coerce stored values.
  function displayValue(value) {
    if (value == null) return '';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }

  function cellValue(rowId, colId) {
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].id === rowId) return displayValue(rows[i].cells[colId]);
    }
    return '';
  }

  /** 有效单元格对齐：行覆盖列，列覆盖默认左 */
  function cellAlign(r, c) {
    var ra = rows[r] ? rows[r].align : undefined;
    if (ra === 'center' || ra === 'right') return ra;
    var ca = cols[c] ? cols[c].align : undefined;
    if (ca === 'center' || ca === 'right') return ca;
    return 'left';
  }

  function findCellCoords(rowId, colId) {
    var r = -1, c = -1;
    for (var i = 0; i < rows.length; i++) if (rows[i].id === rowId) { r = i; break; }
    for (var j = 0; j < cols.length; j++) if (cols[j].id === colId) { c = j; break; }
    return { r: r, c: c };
  }

  /** 焦点跟随新行或新列，另一轴保持不变。 */
  function insertAtCell(rowIdx, colIdx, column, before) {
    var offset = before ? 0 : 1;
    var row = column ? rows[rowIdx] : insertRow(rowIdx + offset);
    var col = column ? insertColumn(colIdx + offset) : cols[colIdx];
    focusCell(row.id, col.id, false);
  }

  function isEditing(rowId, colId) { return editingCell && editingCell.rowId === rowId && editingCell.colId === colId; }

  function startEdit(rowId, colId) {
    if (editingCell) commitEdit(false);
    var input = cellInput(rowId, colId);
    if (!input) return;
    draft = cellValue(rowId, colId);
    editingCell = { rowId: rowId, colId: colId };
    var td = input.parentElement;
    if (td) td.classList.add('is-editing');
    input.readOnly = false;
    input.classList.add('editing');
    input.value = draft;
    if (input.tagName === 'TEXTAREA') input.rows = Math.max(3, Math.min(12, draft.split('\\n').length + 1));
    input.focus();
    input.select();
    var pos = findCellCoords(rowId, colId);
    previewCell.textContent = colLabel(pos.c) + (pos.r + 1);
    updateMathPreview(input);
  }

  function endEditDom(rowId, colId) {
    updateMathPreview(null);
    var input = cellInput(rowId, colId);
    if (input) {
      var val = cellValue(rowId, colId);
      input.readOnly = true;
      input.classList.remove('editing');
      input.value = val;
      if (input.tagName === 'TEXTAREA') input.rows = 1;
      var td = input.parentElement;
      if (td) {
        td.classList.remove('is-editing');
        syncCellDisplay(td, input, val, input.style.textAlign || 'left');
      }
    }
  }

  function commitEdit(markDirty) {
    if (!editingCell) return;
    var rowId = editingCell.rowId;
    var colId = editingCell.colId;
    if (cellValue(rowId, colId) !== draft) {
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].id === rowId) { rows[i].cells[colId] = draft; break; }
      }
      if (markDirty !== false) setDirty(true);
    }
    editingCell = null;
    endEditDom(rowId, colId);
  }

  function cancelEdit(refocus) {
    if (!editingCell) return;
    var rowId = editingCell.rowId;
    var colId = editingCell.colId;
    editingCell = null;
    endEditDom(rowId, colId);
    if (refocus) {
      // Esc 时草稿可能已自动保存或仍在传输，需让原值成为最新的一次编辑。
      if (cellValue(rowId, colId) !== draft) markEdited();
      focusCell(rowId, colId, false);
    }
  }

  /** 布局态焦点移动：hjkl 与方向键同义（和画布一致）；上/左出界进入列首/行首 */
  function moveFocus(r, c, deltaRow, deltaCol) {
    var nr = r + deltaRow;
    var nc = c + deltaCol;
    if (nc < 0) { focusRowHeader(rows[r].id); return; }
    if (nr < 0) { focusColHeader(cols[c].id); return; }
    focusCell(rows[Math.min(rows.length - 1, nr)].id, cols[Math.min(cols.length - 1, nc)].id, true);
  }

  function handleCellKeydown(e, rowIndex, colIndex, rowId, colId) {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;

    if (isEditing(rowId, colId)) return;

    // —— 布局态 ——
    if (handleGridSwap(e, rowIndex, colIndex)) return;
    var moveKeys = {
      h: [0, -1], ArrowLeft: [0, -1],
      j: [1, 0], ArrowDown: [1, 0],
      k: [-1, 0], ArrowUp: [-1, 0],
      l: [0, 1], ArrowRight: [0, 1],
    };
    var move = moveKeys[e.key];
    if (move && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      moveFocus(rowIndex, colIndex, move[0], move[1]);
      return;
    }
    if ((e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) || e.key === 'F2') {
      e.preventDefault();
      startEdit(rowId, colId);
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      if (cellValue(rowId, colId) !== '') {
        if (rows[rowIndex]) rows[rowIndex].cells[colId] = '';
        var inp = cellInput(rowId, colId);
        if (inp) {
          inp.value = '';
          syncCellDisplay(inp.parentElement, inp, '', cellAlign(rowIndex, colIndex));
        }
        markEdited();
      }
      return;
    }
  }

  /** 行/列首对齐徽标（渲染即建空徽标 :empty 隐藏；轮换只改文本不重建 DOM，焦点不丢） */
  function setHeadAlignTag(headEl, align) {
    if (!headEl) return;
    var tag = headEl.querySelector('.ds-align-tag');
    if (!tag) { tag = el('span', 'ds-align-tag'); headEl.appendChild(tag); }
    tag.textContent = alignTagText(align);
  }

  /** Space 轮换行对齐：就地把整行 textAlign + 徽标更新（不重渲染，不丢焦点），自动同步持久化 */
  function cycleRowAlign(rowIdx) {
    var row = rows[rowIdx];
    if (!row) return;
    row.align = nextAlign(row.align);
    for (var c = 0; c < cols.length; c++) {
      var input = cellInput(row.id, cols[c].id);
      if (input) {
        var al = cellAlign(rowIdx, c);
        input.style.textAlign = al;
        var mathEl = input.parentElement && input.parentElement.querySelector('.cell-math-display');
        if (mathEl) mathEl.style.textAlign = al;
      }
    }
    setHeadAlignTag(rowHeadEl(row.id), row.align);
    markEdited();
  }

  /** Space 轮换列对齐：就地把整列 textAlign + 徽标更新（行对齐仍覆盖列对齐） */
  function cycleColAlign(colIdx) {
    var col = cols[colIdx];
    if (!col) return;
    col.align = nextAlign(col.align);
    for (var r = 0; r < rows.length; r++) {
      var input = cellInput(rows[r].id, col.id);
      if (input) {
        var al = cellAlign(r, colIdx);
        input.style.textAlign = al;
        var mathEl = input.parentElement && input.parentElement.querySelector('.cell-math-display');
        if (mathEl) mathEl.style.textAlign = al;
      }
    }
    setHeadAlignTag(colHeadEl(col.id), col.align);
    markEdited();
  }

  /** 行首 (r,-1)：j/k 沿行首移动 · l 进数据区 (r,0) · Space 轮换行对齐 */
  function handleRowHeadKeydown(e, rowIdx) {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.target !== e.currentTarget) return;
    if (handleGridSwap(e, rowIdx, -1)) return;
    if (e.key === ' ' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      cycleRowAlign(rowIdx);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'j' || e.key === 'ArrowDown') {
      e.preventDefault();
      focusRowHeader(rows[Math.min(rows.length - 1, rowIdx + 1)].id);
    } else if (e.key === 'k' || e.key === 'ArrowUp') {
      e.preventDefault();
      focusRowHeader(rows[Math.max(0, rowIdx - 1)].id);
    } else if (e.key === 'l' || e.key === 'ArrowRight') {
      e.preventDefault();
      if (cols.length) focusCell(rows[rowIdx].id, cols[0].id, true);
    }
  }

  /** 列首 (-1,c)：h/l 沿列首移动 · j 进数据区 (0,c) · Space 轮换列对齐 */
  function handleColHeadKeydown(e, colIdx) {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.target !== e.currentTarget) return;
    if (handleGridSwap(e, -1, colIdx)) return;
    if (e.key === ' ' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      cycleColAlign(colIdx);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'h' || e.key === 'ArrowLeft') {
      e.preventDefault();
      focusColHeader(cols[Math.max(0, colIdx - 1)].id);
    } else if (e.key === 'l' || e.key === 'ArrowRight') {
      e.preventDefault();
      focusColHeader(cols[Math.min(cols.length - 1, colIdx + 1)].id);
    } else if (e.key === 'j' || e.key === 'ArrowDown') {
      e.preventDefault();
      if (rows.length) focusCell(rows[0].id, cols[colIdx].id, true);
    }
  }

  function insertRow(at) {
    var row = { id: uid(), cells: {} };
    for (var i = 0; i < cols.length; i++) row.cells[cols[i].id] = '';
    var idx = Math.max(0, Math.min(rows.length, at === undefined ? rows.length : at));
    rows.splice(idx, 0, row);
    setDirty(true);
    renderTableView();
    return row;
  }

  function insertColumn(at) {
    var idx = Math.max(0, Math.min(cols.length, at === undefined ? cols.length : at));
    var column = { id: uid(), name: colLabel(idx) };
    cols.splice(idx, 0, column);
    for (var r = 0; r < rows.length; r++) rows[r].cells[column.id] = rows[r].cells[column.id] || '';
    setDirty(true);
    renderTableView();
    return column;
  }

  function removeColumn(idx) {
    var key = cols[idx].id;
    cols.splice(idx, 1);
    for (var i = 0; i < rows.length; i++) {
      delete rows[i].cells[key];
      setCellType(rows[i], key, 'text');
    }
    setDirty(true);
    renderTableView();
  }

  /** 交换整行或整列，保留 ID、单元格和对齐。越界不重绘、不触发保存。 */
  function swapAdjacent(items, idx, delta) {
    var next = idx + delta;
    if (!items[idx] || !items[next]) return false;
    var item = items[idx];
    items[idx] = items[next];
    items[next] = item;
    setDirty(true);
    renderTableView();
    return true;
  }

  function handleGridSwap(e, rowIdx, colIdx) {
    if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
    var horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
    var vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';
    if (!horizontal && !vertical) return false;
    // 行首、列首仅处理对应轴，不能借用之前的单元格选区。
    if (horizontal ? colIdx < 0 : rowIdx < 0) return true;
    e.preventDefault();
    e.stopPropagation();
    var row = rows[rowIdx];
    var col = cols[colIdx];
    var delta = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
    if (swapAdjacent(horizontal ? cols : rows, horizontal ? colIdx : rowIdx, delta)) {
      if (row && col) focusCell(row.id, col.id, false);
      else if (row) focusRowHeader(row.id);
      else if (col) focusColHeader(col.id);
    }
    return true;
  }

  function removeRow(idx) {
    rows.splice(idx, 1);
    setDirty(true);
    renderTableView();
  }

  // 每次重绘重新绑定，工具栏始终针对最后聚焦的有效格，不依赖屏幕坐标。
  function buildCellControls() {
    var controls = el('div', 'ds-cell-controls');
    var address = el('span', 'ds-cell-address', '—');
    var kind = el('select', 'ds-cell-kind');
    kind.setAttribute('aria-label', '单元格类型');
    kind.disabled = true;
    for (var pair of [['text', '文本'], ['formula', '公式'], ['code', '代码']]) {
      var option = el('option', null, pair[1]);
      option.value = pair[0];
      kind.appendChild(option);
    }
    var language = el('input', 'ds-cell-language');
    language.setAttribute('aria-label', '代码语言');
    language.setAttribute('list', 'ds-languages');
    language.spellcheck = false;
    language.hidden = true;
    var list = el('datalist');
    list.id = 'ds-languages';
    for (var name of ['plaintext', 'python', 'javascript', 'typescript', 'json', 'sql', 'bash', 'rust', 'cpp', 'java', 'go', 'html', 'css', 'yaml']) {
      var lang = el('option');
      lang.value = name;
      list.appendChild(lang);
    }
    var copy = el('button', 'act secondary ds-cell-copy', '复制单元格引用');
    copy.title = '复制后在 UniMap 选中父节点并粘贴';
    copy.disabled = true;
    var hint = el('span', 'ds-editor-hint', '选中单元格后可设置类型或复制引用');
    for (var part of [address, kind, language, list, copy, hint]) controls.appendChild(part);
    bodyEl.appendChild(controls);
    var row, col;
    kind.addEventListener('change', function () {
      if (!row || !col) return;
      setCellType(row, col.id, kind.value, language.value);
      markEdited();
      renderTableView();
      focusCell(row.id, col.id, false);
    });
    language.addEventListener('change', function () {
      if (!row || !col || kind.value !== 'code') return;
      setCellType(row, col.id, 'code', language.value);
      language.value = row.cellTypes[col.id].language;
      var input = cellInput(row.id, col.id);
      input.setAttribute('data-language', language.value);
      syncCellDisplay(input.parentElement, input, input.value, input.style.textAlign);
      markEdited();
    });
    language.addEventListener('keydown', function (e) {
      if (!e.isComposing && e.key === 'Enter') {
        e.preventDefault();
        focusCell(row.id, col.id, false);
      }
    });
    copy.addEventListener('click', function () {
      if (!row || !col || !datasetId) return;
      post({ type: 'copy-cell-ref', rowId: row.id, colId: col.id });
    });
    return function (r, c) {
      row = rows[r];
      col = cols[c];
      var type = row.cellTypes && row.cellTypes[col.id];
      address.textContent = colLabel(c) + (r + 1);
      kind.disabled = false;
      kind.value = type ? type.kind : 'text';
      language.hidden = kind.value !== 'code';
      language.value = language.hidden ? '' : type.language;
      copy.disabled = !datasetId;
      hint.textContent = kind.value === 'code' ? '粘贴多行源码 · Alt+Enter 换行 · 仅高亮'
        : kind.value === 'formula' ? '直接输入 LaTeX · Alt+Enter 换行' : '支持 $行内公式$ 和 $$块级公式$$';
    };
  }

  function renderTableView() {
    cancelEdit(false);
    formulaCells.clear();
    bodyEl.textContent = '';

    var bar = el('div', 'ds-editor-bar');
    var mdHint = el('span', 'ds-editor-hint', 'TableDB');
    mdHint.title = '单元格支持 Markdown 与 $公式$';
    bar.appendChild(mdHint);
    var companion = el('div', 'ds-office-companion');
    var uriText = 'unidataset://tables/' + (datasetId || 'unsaved');
    var uriBadge = el('span', 'ds-uri-badge', uriText);
    uriBadge.id = 'tableUriBadge';
    uriBadge.title = 'UniOffice 协议引用 URI';
    companion.appendChild(uriBadge);
    var copyRefBtn = el('button', 'act secondary', '复制 UniOffice 活块引用');
    copyRefBtn.id = 'copyLiveRefBtn';
    copyRefBtn.title = '复制 :::live-table 活块引用以粘贴至 UniOffice (.udoc / .md)';
    copyRefBtn.addEventListener('click', function () {
      post({ type: 'copy-live-ref', id: datasetId, name: nameVal() });
    });
    companion.appendChild(copyRefBtn);
    var exportXlsxBtn = el('button', 'act secondary', '导出至 UniOffice (.xlsx)');
    exportXlsxBtn.id = 'exportXlsxBtn';
    exportXlsxBtn.title = '将当前 TableDB 导出为 .xlsx 电子表格并在 UniOffice 中打开';
    exportXlsxBtn.addEventListener('click', function () {
      post({ type: 'export-xlsx', id: datasetId, name: nameVal(), data: collectTable(true) });
    });
    companion.appendChild(exportXlsxBtn);
    bar.appendChild(companion);
    bodyEl.appendChild(bar);

    var selectCell = buildCellControls();
    var wrap = el('div', 'ds-grid-wrap');
    var table = el('table', 'ds-grid');

    var thead = document.createElement('thead');
    var hr = document.createElement('tr');
    hr.appendChild(el('th', 'ds-index-col', '#'));
    for (var i = 0; i < cols.length; i++) {
      (function (idx) {
        var colId = cols[idx].id;
        var th = document.createElement('th');
        th.className = 'ds-col-head';
        th.tabIndex = 0;
        th.setAttribute('data-col-head', colId);
        // 只读列标 A/B/C…（name 保底由 collectTable 落库，保证 Unimap tableView 兼容）
        th.appendChild(el('span', 'ds-col-no', colLabel(idx)));
        th.appendChild(el('span', 'ds-align-tag', alignTagText(cols[idx].align)));
        var ops = el('div', 'ds-col-ops');
        var left = el('button', null, '←');
        left.title = '左移';
        left.addEventListener('click', function () { swapAdjacent(cols, idx, -1); });
        var right = el('button', null, '→');
        right.title = '右移';
        right.addEventListener('click', function () { swapAdjacent(cols, idx, 1); });
        var del = el('button', 'danger', '×');
        del.title = '删除列';
        del.addEventListener('click', function () { removeColumn(idx); });
        ops.appendChild(left); ops.appendChild(right); ops.appendChild(del);
        th.appendChild(ops);
        th.addEventListener('mousedown', function (e) {
          if (e.target !== th && e.target.closest && e.target.closest('.ds-col-ops')) return;
          if (e.preventDefault) e.preventDefault();
          th.focus();
        });
        th.addEventListener('keydown', function (e) { handleColHeadKeydown(e, idx); });
        hr.appendChild(th);
      })(i);
    }
    var addColTh = document.createElement('th');
    addColTh.className = 'ds-add-col';
    var addCol = el('button', null, '＋列');
    addCol.title = '添加列';
    addCol.addEventListener('click', function () { focusColumnAfter(insertColumn(cols.length)); });
    addColTh.appendChild(addCol);
    hr.appendChild(addColTh);
    thead.appendChild(hr);
    table.appendChild(thead);

    var tbody = document.createElement('tbody');
    if (rows.length === 0 && cols.length === 0) {
      var emptyTr = document.createElement('tr');
      var emptyTd = document.createElement('td');
      emptyTd.colSpan = 2;
      emptyTd.appendChild(el('div', 'ds-grid-empty', '空数据集：先「＋列」添加列'));
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
    } else {
      for (var r = 0; r < rows.length; r++) {
        (function (rowIdx) {
          var rowId = rows[rowIdx].id;
          var tr = document.createElement('tr');
          var noTd = document.createElement('td');
          noTd.className = 'ds-index-col';
          noTd.tabIndex = 0;
          noTd.setAttribute('data-row-head', rowId);
          noTd.appendChild(el('span', null, String(rowIdx + 1)));
          noTd.appendChild(el('span', 'ds-align-tag', alignTagText(rows[rowIdx].align)));
          var delRow = el('button', 'ds-row-del', '×');
          delRow.title = '删除行';
          delRow.addEventListener('click', function () { removeRow(rowIdx); });
          noTd.appendChild(delRow);
          noTd.addEventListener('mousedown', function (e) {
            if (e.target !== noTd && e.target.closest && e.target.closest('.ds-row-del')) return;
            if (e.preventDefault) e.preventDefault();
            noTd.focus();
          });
          noTd.addEventListener('keydown', function (e) { handleRowHeadKeydown(e, rowIdx); });
          tr.appendChild(noTd);
          for (var c = 0; c < cols.length; c++) {
            (function (colIdx) {
              var colId = cols[colIdx].id;
              var td = document.createElement('td');
              var type = rows[rowIdx].cellTypes && rows[rowIdx].cellTypes[colId];
              var source = displayValue(rows[rowIdx].cells[colId]);
              var multiline = type || source.indexOf('\\n') >= 0;
              var input = document.createElement(multiline ? 'textarea' : 'input');
              if (multiline) input.rows = 1;
              else input.type = 'text';
              input.setAttribute('data-kind', type ? type.kind : 'text');
              if (type && type.kind === 'code') input.setAttribute('data-language', type.language);
              input.addEventListener('focus', function () { selectCell(rowIdx, colIdx); });
              input.className = 'cell';
              input.spellcheck = false;
              input.readOnly = true;
              input.setAttribute('data-r', rowId);
              input.setAttribute('data-c', colId);
              input.value = source;
              input.style.textAlign = cellAlign(rowIdx, colIdx);
              input.addEventListener('input', function () {
                if (isEditing(rowId, colId)) {
                  draft = input.value;
                  markEdited();
                  updateMathPreview(input);
                }
              });
              input.addEventListener('keydown', function (e) { handleCellKeydown(e, rowIdx, colIdx, rowId, colId); });
              input.addEventListener('blur', function () { if (isEditing(rowId, colId)) commitEdit(true); });
              input.addEventListener('mousedown', function (e) { if (!isEditing(rowId, colId)) { e.preventDefault(); input.focus(); } });
              input.addEventListener('dblclick', function () { startEdit(rowId, colId); });
              td.appendChild(input);
              var mathDisplay = el('div', 'cell-math-display');
              td.appendChild(mathDisplay);
              syncCellDisplay(td, input, input.value, cellAlign(rowIdx, colIdx));
              tr.appendChild(td);
            })(c);
          }
          tr.appendChild(el('td', 'ds-add-col'));
          tbody.appendChild(tr);
        })(r);
      }
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    bodyEl.appendChild(wrap);

    var footer = el('div', 'ds-editor-footer');
    var addRowBtn = el('button', 'ds-add-row', '＋ 添加行');
    addRowBtn.addEventListener('click', function () { focusRowAfter(insertRow(rows.length)); });
    footer.appendChild(addRowBtn);
    var keyHint = el('span', 'ds-editor-hint');
    keyHint.appendChild(el('span', null, 'Enter 下插行 · Shift+Enter 上插行'));
    keyHint.appendChild(el('span', null, 'Tab 右插列 · Shift+Tab 左插列'));
    keyHint.appendChild(el('span', null, '方向键移动 · Shift+方向键交换行列'));
    keyHint.title = '浏览态 Enter 下插行 · Shift+Enter 上插行 · Tab 右插列 · Shift+Tab 左插列 ｜ 方向键 / hjkl 移动 · Shift+←/→ 交换列 · Shift+↑/↓ 交换行 ｜ 行列首：Space 轮换对齐 ｜ Space / F2 / 双击编辑 · 编辑态 Enter 提交退出编辑 · Esc 放弃 ｜ 支持 $LaTeX$';
    footer.appendChild(keyHint);
    mathPreview = el('aside', 'ds-math-preview');
    mathPreview.hidden = true;
    mathPreview.setAttribute('aria-label', '公式预览');
    mathPreview.addEventListener('mousedown', function (e) { e.preventDefault(); });
    var heading = el('div', 'ds-preview-heading');
    heading.appendChild(el('span', null, '公式预览'));
    previewCell = el('span', 'ds-preview-cell');
    heading.appendChild(previewCell);
    previewBody = el('div', 'ds-preview-body');
    mathPreview.appendChild(heading);
    mathPreview.appendChild(previewBody);
    footer.appendChild(mathPreview);
    bodyEl.appendChild(footer);
  }

  function focusRowAfter(row) { if (row && cols.length) focusCell(row.id, cols[0].id, true); }
  function focusColumnAfter(col) { if (col && rows.length) focusCell(rows[0].id, col.id, true); }

  /** 列载荷：id/name（name 兜底 colLabel，Unimap tableView 兼容）+ 非默认 align */
  function tableColumnsPayload() {
    return cols.map(function (c, i) {
      var o = { id: c.id, name: c.name || colLabel(i) };
      if (c.align === 'center' || c.align === 'right') o.align = c.align;
      return o;
    });
  }

  /** 行载荷：id/cells 克隆 + 非默认 align */
  function tableRowsPayload() {
    return rows.map(function (r) {
      var cells = {};
      for (var k in r.cells) cells[k] = r.cells[k];
      var o = { id: r.id, cells: cells };
      if (r.cellTypes && Object.keys(r.cellTypes).length) o.cellTypes = Object.assign(Object.create(null), r.cellTypes);
      if (r.align === 'center' || r.align === 'right') o.align = r.align;
      return o;
    });
  }

  /**
   * 汇总表格载荷。
   * - keepEditing 省略/false（手动保存）：commitEdit 落草稿（沿用既有语义）。
   * - keepEditing=true（自动同步）：绝不触碰 editingCell/readOnly/焦点/选区——
   *   克隆 rows/cells 后把活动格 draft 非破坏性 overlay 到克隆载荷上。
   */
  function collectTable(keepEditing) {
    if (keepEditing === true) {
      data.name = nameVal();
      data.columns = tableColumnsPayload();
      data.rows = tableRowsPayload();
      if (editingCell) {
        var rowId = editingCell.rowId;
        var colId = editingCell.colId;
        for (var i = 0; i < data.rows.length; i++) {
          if (data.rows[i].id === rowId && cellValue(rowId, colId) !== draft) { data.rows[i].cells[colId] = draft; break; }
        }
      }
      return data;
    }
    commitEdit(false);
    data.name = nameVal();
    data.columns = tableColumnsPayload();
    data.rows = tableRowsPayload();
    return data;
  }

  // ================= 文献摘录卡片（LiteratureEditorPanel 移植） =================

  function litStr(v) { return (v === undefined || v === null) ? '' : String(v); }

  /** 相对时间（完整时间放 tooltip） */
  function relTime(ts) {
    var diff = Math.max(0, Date.now() - ts);
    var m = Math.floor(diff / 60000);
    if (m < 1) return '刚刚';
    if (m < 60) return m + ' 分钟前';
    var h = Math.floor(m / 60);
    if (h < 24) return h + ' 小时前';
    var d = Math.floor(h / 24);
    if (d < 30) return d + ' 天前';
    return new Date(ts).toLocaleDateString();
  }

  function litField(label, placeholder, value, onInput) {
    var wrap = el('label', 'lep-field');
    wrap.appendChild(el('span', null, label));
    var input = document.createElement('input');
    input.type = 'text';
    input.spellcheck = false;
    input.placeholder = placeholder || '';
    input.value = value;
    input.addEventListener('input', function () { onInput(input.value); setDirty(true); });
    wrap.appendChild(input);
    return wrap;
  }

  function litArea(label, value, onInput, serif) {
    var wrap = el('label', 'lep-field');
    wrap.appendChild(el('span', null, label));
    var ta = document.createElement('textarea');
    ta.spellcheck = false;
    ta.value = value;
    ta.className = serif ? 'lep-text' : 'lep-ctx';
    ta.addEventListener('input', function () { onInput(ta.value); setDirty(true); });
    wrap.appendChild(ta);
    return wrap;
  }

  function renderLiteratureView() {
    bodyEl.textContent = '';
    if (!data.source || typeof data.source !== 'object') data.source = {};
    if (!isArray(data.tags)) data.tags = [];

    // Zotero 同步集合载荷（payload.papers[]）：只读文献卡片墙（全库搜索过滤 + 分页浏览 + 点击展开摘要），
    // 避免误编辑集合；条目级修改请在 Zotero 中完成后重新同步（顶栏同步按钮）
    var papers = (data.payload && isArray(data.payload.papers)) ? data.payload.papers : null;
    if (papers) {
      var pane0 = el('div', 'lep');
      pane0.title = 'Zotero 同步集合（只读）：条目编辑请在 Zotero 中修改后重新同步';

      var searchWrap = el('label', 'lep-field');
      searchWrap.appendChild(el('span', null, '搜索过滤'));
      var searchInput = document.createElement('input');
      searchInput.type = 'text';
      searchInput.spellcheck = false;
      searchInput.placeholder = '关键词…';
      searchInput.title = '覆盖全库：标题 / 作者 / 年份 / 期刊 / 标签 / DOI / citekey';
      searchInput.value = litFilter;
      searchInput.addEventListener('input', function () {
        litFilter = searchInput.value;
        litPage = 1; // 搜索词变化重置回第 1 页
        renderPapersList(listHost, papers);
      });
      searchWrap.appendChild(searchInput);
      pane0.appendChild(searchWrap);

      var listHost = el('div', 'lit-list');
      pane0.appendChild(listHost);
      renderPapersList(listHost, papers);
      bodyEl.appendChild(pane0);
      return;
    }

    var pane = el('div', 'lep');
    var grid = el('div', 'lep-grid');
    grid.appendChild(litField('文献标题', '文献标题', litStr(data.source.title), function (v) { data.source.title = v; }));
    grid.appendChild(litField('作者', '作者', litStr(data.source.author), function (v) { data.source.author = v; }));
    grid.appendChild(litField('年份', '2026', litStr(data.source.year), function (v) { data.source.year = v; }));
    grid.appendChild(litField('定位', '页码 / 章节 / URL', litStr(data.source.locator), function (v) { data.source.locator = v; }));
    grid.appendChild(litField('DOI', '10.1000/xyz123', litStr(data.source.doi), function (v) { data.source.doi = v; }));
    grid.appendChild(litField('源文件路径', 'docs/原典.md（可空）', litStr(data.path), function (v) { data.path = v; }));
    grid.appendChild(litField('锚点', 'chapter-3 / L120（可空）', litStr(data.anchor), function (v) { data.anchor = v; }));
    grid.appendChild(litField('标签', 'tag1, tag2', data.tags.join(', '), function (v) {
      data.tags = v.split(/[,，]/).map(function (x) { return x.trim(); }).filter(Boolean);
    }));
    pane.appendChild(grid);

    pane.appendChild(litArea('原文摘录', litStr(data.text), function (v) { data.text = v; }, true));

    var ctxGrid = el('div', 'lep-ctx-grid');
    ctxGrid.appendChild(litArea('上文', litStr(data.contextBefore), function (v) { data.contextBefore = v; }, false));
    ctxGrid.appendChild(litArea('下文', litStr(data.contextAfter), function (v) { data.contextAfter = v; }, false));
    pane.appendChild(ctxGrid);

    var meta = el('div', 'lep-meta-line');
    if (typeof data.createdAt === 'number') {
      meta.textContent = '创建于 ' + relTime(data.createdAt);
      meta.title = new Date(data.createdAt).toLocaleString() + ' · 摘录以 Markdown 存储，可含 $公式$';
    } else {
      meta.textContent = '';
    }
    pane.appendChild(meta);

    bodyEl.appendChild(pane);
  }

  // ---- Zotero 文献卡片墙：全库过滤 + 分页 + 点击展开摘要（纯前端，不动集合数据） ----

  var LIT_PAGE_SIZES = [20, 50, 100, 200];

  function renderPapersList(host, papers) {
    host.textContent = '';
    var query = litFilter.trim();
    var matched = [];
    for (var i = 0; i < papers.length; i++) {
      if (paperMatches(papers[i], query)) matched.push(papers[i]);
    }
    var total = matched.length;
    var pageCount = Math.max(1, Math.ceil(total / litPageSize));
    if (litPage > pageCount) litPage = pageCount;
    if (litPage < 1) litPage = 1;
    var startIdx = (litPage - 1) * litPageSize;
    var endIdx = Math.min(startIdx + litPageSize, total);
    var shownFrom = total > 0 ? (startIdx + 1) : 0;

    // ---- 分页栏：页大小 + 首页/上一页/页码/下一页/末页 + 汇总 ----
    var pager = el('div', 'lit-pager');

    var sizeWrap = el('label', 'lit-page-size');
    sizeWrap.appendChild(el('span', null, '每页'));
    var sizeSel = document.createElement('select');
    for (var si = 0; si < LIT_PAGE_SIZES.length; si++) {
      var opt = document.createElement('option');
      opt.value = String(LIT_PAGE_SIZES[si]);
      opt.textContent = LIT_PAGE_SIZES[si] + ' 篇';
      if (LIT_PAGE_SIZES[si] === litPageSize) opt.selected = true;
      sizeSel.appendChild(opt);
    }
    sizeSel.value = String(litPageSize);
    sizeSel.addEventListener('change', function () {
      litPageSize = parseInt(sizeSel.value, 10) || 50;
      litPage = 1;
      renderPapersList(host, papers);
    });
    sizeWrap.appendChild(sizeSel);
    pager.appendChild(sizeWrap);

    function navBtn(text, targetPage, disabled) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'lit-nav';
      b.textContent = text;
      b.disabled = disabled === true;
      b.addEventListener('click', function () {
        litPage = targetPage();
        renderPapersList(host, papers);
      });
      return b;
    }
    pager.appendChild(navBtn('首页', function () { return 1; }, litPage <= 1));
    pager.appendChild(navBtn('上一页', function () { return litPage - 1; }, litPage <= 1));
    pager.appendChild(el('span', 'lit-page-info', '第 ' + litPage + ' / ' + pageCount + ' 页'));
    pager.appendChild(navBtn('下一页', function () { return litPage + 1; }, litPage >= pageCount));
    pager.appendChild(navBtn('末页', function () { return pageCount; }, litPage >= pageCount));

    var summaryText = query
      ? ('共 ' + papers.length + ' 篇（匹配 ' + total + ' 篇）· 显示 ' + shownFrom + '–' + endIdx)
      : ('共 ' + papers.length + ' 篇 · 显示 ' + shownFrom + '–' + endIdx);
    pager.appendChild(el('span', 'lit-page-summary', summaryText));
    host.appendChild(pager);

    if (!total) {
      host.appendChild(el('div', 'lep-meta-line', '无匹配文献'));
      return;
    }
    for (var pi = startIdx; pi < endIdx; pi++) {
      host.appendChild(buildPaperCard(matched[pi]));
    }
  }

  function paperHaystack(p) {
    var bits = [p.title, p.citekey, p.doi, p.url, p.publicationTitle, p.year];
    if (isArray(p.creators)) bits.push(p.creators.join(' '));
    if (isArray(p.tags)) bits.push(p.tags.join(' '));
    var out = [];
    for (var i = 0; i < bits.length; i++) out.push(litStr(bits[i]));
    return out.join(' \\n ').toLowerCase();
  }

  function paperMatches(p, query) {
    if (!query) return true;
    return paperHaystack(p).indexOf(query.toLowerCase()) !== -1;
  }

  function buildPaperCard(p) {
    // 卡片只保留：标题 + 1 行元信息（年份 · 期刊 · 类型，≤3 token）+ ≤3 标签；
    // 作者 / DOI / citekey / URL 不上卡片（仍参与搜索，完整定位信息放 tooltip）
    var card = el('div', 'paper-card');
    card.tabIndex = 0;
    var pid = litStr(p.id || p.zoteroKey || p.citekey || p.title);
    var tipBits = [p.doi ? ('DOI ' + litStr(p.doi)) : '', p.citekey ? litStr(p.citekey) : '', p.url ? litStr(p.url) : ''].filter(Boolean);
    card.title = tipBits.length ? tipBits.join('\\n') : '';
    card.appendChild(el('div', 'paper-title', litStr(p.title) || '（无标题）'));
    var bits = [];
    if (p.year) bits.push(String(p.year));
    if (p.publicationTitle) bits.push(litStr(p.publicationTitle));
    if (p.itemType) bits.push(litStr(p.itemType));
    var metaLine = el('div', 'paper-meta');
    var metaText = el('span', 'paper-meta-text', bits.slice(0, 3).join(' · '));
    metaLine.appendChild(metaText);
    var abs = null;
    var hint = null;
    if (p.abstract) {
      hint = el('span', 'paper-expand-hint', litExpanded[pid] === true ? '▾ 摘要' : '▸ 摘要');
      metaLine.appendChild(hint);
    }
    if (isArray(p.tags) && p.tags.length) {
      var tagWrap = el('span', 'paper-tags');
      var shownTags = p.tags.slice(0, 3);
      for (var ti = 0; ti < shownTags.length; ti++) tagWrap.appendChild(el('span', 'paper-tag', litStr(shownTags[ti])));
      if (p.tags.length > 3) {
        var more = el('span', 'paper-tag', '+' + (p.tags.length - 3));
        more.title = p.tags.slice(3).join(', ');
        tagWrap.appendChild(more);
      }
      metaLine.appendChild(tagWrap);
    }
    if (bits.length || hint || (isArray(p.tags) && p.tags.length)) card.appendChild(metaLine);
    if (p.abstract) {
      abs = el('div', 'paper-abstract', litStr(p.abstract));
      abs.style.display = litExpanded[pid] === true ? 'block' : 'none';
      card.appendChild(abs);
    }
    function toggleAbstract() {
      var next = !(litExpanded[pid] === true);
      litExpanded[pid] = next;
      if (abs) abs.style.display = next ? 'block' : 'none';
      if (hint) hint.textContent = next ? '▾ 摘要' : '▸ 摘要';
    }
    card.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('a')) return;
      toggleAbstract();
    });
    card.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleAbstract();
      }
    });
    return card;
  }

  // ================= 图谱固定列表格编辑器 =================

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

  /** farthest-point 选色（pickDistantColor 移植） */
  function pickDistantColor(used) {
    if (!used.length) return PALETTE[0];
    var pool = PALETTE.slice();
    var exhausted = true;
    for (var i = 0; i < PALETTE.length; i++) {
      if (used.indexOf(PALETTE[i]) === -1) { exhausted = false; break; }
    }
    if (exhausted) {
      for (var p = 0; p < 24; p++) {
        pool.push(hslToHex((137.5 * p) % 360, 0.72, p % 2 === 0 ? 0.55 : 0.38));
      }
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

    var nodeLabels = {};
    var nodes = [];
    var rawNodes = isArray(d.nodes) ? d.nodes : [];
    for (var k = 0; k < rawNodes.length; k++) {
      var nd = rawNodes[k];
      if (!nd || typeof nd !== 'object') continue;
      var id = (typeof nd.id === 'string' && nd.id) ? nd.id : uid();
      var types = isArray(nd.typeIds) ? nd.typeIds.slice() : [];
      if (typeof nd.typeId === 'string') types = [nd.typeId];
      types = types.filter(function (x) { return typeIds.indexOf(x) !== -1; });
      if (!types.length && nodeTypes.length) types = [nodeTypes[0].id];
      var label = (typeof nd.label === 'string' && nd.label) ? nd.label : ('节点 ' + (nodes.length + 1));
      nodeLabels[id] = label;
      var props = {};
      if (nd.props && typeof nd.props === 'object' && !isArray(nd.props)) {
        for (var pk in nd.props) props[pk] = nd.props[pk];
      }
      nodes.push({ id: id, typeIds: types, label: label, props: props });
    }

    var edges = [];
    var rawEdges = isArray(d.edges) ? d.edges : [];
    for (var m = 0; m < rawEdges.length; m++) {
      var ed = rawEdges[m];
      if (!ed || typeof ed !== 'object') continue;
      if (typeof ed.typeId !== 'string' || edgeTypeIds.indexOf(ed.typeId) === -1) continue;
      if (typeof ed.from !== 'string' || typeof ed.to !== 'string') continue;
      if (!(ed.from in nodeLabels) || !(ed.to in nodeLabels)) continue;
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

  /** {名字1, 名字2} 大括号语法 —— 不存在的类型名自动创建（farthest-point 选色） */
  function parseBraceTypes(s) {
    var inner = s.trim().replace(/^\\{/, '').replace(/\\}$/, '');
    var names = inner.split(/[,，]/).map(function (x) { return x.trim(); }).filter(Boolean);
    if (!names.length && g.nodeTypes.length) return [g.nodeTypes[0].id];
    var ids = [];
    for (var i = 0; i < names.length; i++) {
      var found = null;
      for (var t = 0; t < g.nodeTypes.length; t++) if (g.nodeTypes[t].name === names[i]) { found = g.nodeTypes[t].id; break; }
      if (!found) {
        var nt = { id: uid(), name: names[i], color: pickDistantColor(g.nodeTypes.map(function (x) { return x.color; })) };
        g.nodeTypes.push(nt);
        found = nt.id;
      }
      if (ids.indexOf(found) === -1) ids.push(found);
    }
    return ids;
  }

  function braceTypeList(typeIds) {
    var names = typeIds.map(function (id) { return typeName(id); });
    return '{' + names.join(', ') + '}';
  }

  /** props 内联编辑：JSON 对象 或 k=v; k2=v2（校验失败标红不落值） */
  function propsToText(props) {
    var keys = Object.keys(props || {});
    if (!keys.length) return '';
    try { return JSON.stringify(props); } catch (e) { return ''; }
  }

  function parsePropsText(s) {
    var t = String(s).trim();
    if (!t) return {};
    if (t.charAt(0) === '{') {
      var v = JSON.parse(t);
      if (!v || typeof v !== 'object' || isArray(v)) throw new Error('props 需为 JSON 对象');
      var out = {};
      for (var k in v) out[k] = v[k];
      return out;
    }
    var pairs = {};
    var parts = t.split(/[;；]/);
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].trim();
      if (!p) continue;
      var eq = p.indexOf('=');
      if (eq <= 0) throw new Error('格式：JSON 对象 或 k=v; k2=v2');
      pairs[p.slice(0, eq).trim()] = p.slice(eq + 1).trim();
    }
    return pairs;
  }

  function graphAddNodeType() {
    g.nodeTypes.push({
      id: uid(),
      name: '类型 ' + (g.nodeTypes.length + 1),
      color: pickDistantColor(g.nodeTypes.map(function (x) { return x.color; })),
    });
    setDirty(true);
    renderGraphView();
  }

  function graphRemoveNodeType(idx) {
    var id = g.nodeTypes[idx].id;
    g.nodeTypes.splice(idx, 1);
    var fallback = g.nodeTypes.length ? g.nodeTypes[0].id : null;
    var kept = [];
    for (var i = 0; i < g.nodes.length; i++) {
      var n = g.nodes[i];
      n.typeIds = n.typeIds.filter(function (x) { return x !== id; });
      if (n.typeIds.length) { kept.push(n); continue; }
      if (fallback) { n.typeIds = [fallback]; kept.push(n); }
    }
    g.nodes = kept;
    if (g.bgMatrix[id]) delete g.bgMatrix[id];
    for (var a in g.bgMatrix) delete g.bgMatrix[a][id];
    setDirty(true);
    renderGraphView();
  }

  function graphAddEdgeType() {
    g.edgeTypes.push({
      id: uid(),
      name: '关系 ' + (g.edgeTypes.length + 1),
      directed: false,
      accelSplit: 0.5,
      params: { linkStrength: 0.5, linkRadius: 90 },
    });
    setDirty(true);
    renderGraphView();
  }

  function graphRemoveEdgeType(idx) {
    var id = g.edgeTypes[idx].id;
    g.edgeTypes.splice(idx, 1);
    g.edges = g.edges.filter(function (e) { return e.typeId !== id; });
    setDirty(true);
    renderGraphView();
  }

  function graphAddNode(at) {
    if (!g.nodeTypes.length) {
      g.nodeTypes.push({ id: uid(), name: '类型 1', color: pickDistantColor([]) });
    }
    var nd = { id: uid(), typeIds: [g.nodeTypes[0].id], label: '节点 ' + (g.nodes.length + 1), props: {} };
    var idx = Math.max(0, Math.min(g.nodes.length, at === undefined ? g.nodes.length : at));
    g.nodes.splice(idx, 0, nd);
    setDirty(true);
    pendingFocusNodeId = nd.id;
    renderGraphView();
    return nd;
  }

  function graphRemoveNode(idx) {
    var id = g.nodes[idx].id;
    g.nodes.splice(idx, 1);
    g.edges = g.edges.filter(function (e) { return e.from !== id && e.to !== id; });
    setDirty(true);
    renderGraphView();
  }

  function graphAddEdge(typeId, from, to) {
    if (!typeId || !from || !to || from === to) return false;
    var type = null;
    for (var i = 0; i < g.edgeTypes.length; i++) if (g.edgeTypes[i].id === typeId) { type = g.edgeTypes[i]; break; }
    if (!type) return false;
    var dup = g.edges.some(function (e) {
      if (e.typeId !== typeId) return false;
      return type.directed ? (e.from === from && e.to === to) : ((e.from === from && e.to === to) || (e.from === to && e.to === from));
    });
    if (dup) return false;
    g.edges.push({ id: uid(), typeId: typeId, from: from, to: to });
    setDirty(true);
    renderGraphView();
    return true;
  }

  function graphRemoveEdge(idx) {
    g.edges.splice(idx, 1);
    setDirty(true);
    renderGraphView();
  }

  // ---- 子页签：[节点表] | [边表] | [类型定义] ----

  function switchGraphTab(tab) {
    if (graphTab === tab) return;
    graphTab = tab;
    renderGraphView();
  }

  function renderGraphTabs(content) {
    var bar = el('div', 'gt-tabs');
    var tabs = [['nodes', '节点表'], ['edges', '边表'], ['types', '类型定义']];
    for (var i = 0; i < tabs.length; i++) {
      (function (t) {
        var b = el('button', 'gt-tab' + (graphTab === t[0] ? ' active' : ''), t[1]);
        b.addEventListener('click', function () { switchGraphTab(t[0]); });
        bar.appendChild(b);
      })(tabs[i]);
    }
    bar.title = graphTab === 'types'
      ? '力学参数（沿边力 / 背景力矩阵）在「动力学模拟」视图中调参'
      : '固定列表格数据库编辑 · 顶栏「动力学模拟」打开独立模拟视图';
    bodyEl.appendChild(bar);
    bodyEl.appendChild(content);
  }

  function nodeSelectOptions(sel, selectedId) {
    for (var i = 0; i < g.nodes.length; i++) {
      var o = document.createElement('option');
      o.value = g.nodes[i].id;
      o.textContent = g.nodes[i].label;
      if (g.nodes[i].id === selectedId) o.selected = true;
      sel.appendChild(o);
    }
  }

  /** .gft 固定列文本输入：Shift+Enter / Esc 干净退出编辑（失焦，不新增行） */
  function graphInputExit(e, input) {
    if (e.isComposing || e.keyCode === 229) return false;
    if ((e.key === 'Enter' && e.shiftKey) || e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      input.blur();
      return true;
    }
    return false;
  }

  function renderNodeTable(scroll) {
    var sec = el('div', 'gm-section');
    sec.appendChild(el('div', 'gm-sec-title', '节点表（' + g.nodes.length + '）'));
    var wrap = el('div', 'gft-wrap');
    var table = el('table', 'gft');
    var thead = document.createElement('thead');
    var hr = document.createElement('tr');
    var heads = ['#', '节点名称 (label)', '节点类型 ({类型1, 类型2})', '属性 (props)', '操作'];
    var headsCls = ['idx', '', '', '', 'ops'];
    for (var h = 0; h < heads.length; h++) {
      var th = el('th', headsCls[h] || null, heads[h]);
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    table.appendChild(thead);

    var tbody = document.createElement('tbody');
    if (!g.nodes.length) {
      var tr0 = document.createElement('tr');
      var td0 = document.createElement('td');
      td0.colSpan = 5;
      td0.appendChild(el('div', 'gft-empty', '空图谱：先「＋ 新增节点」（无类型时自动创建默认类型）'));
      tr0.appendChild(td0);
      tbody.appendChild(tr0);
    }
    var shown = g.nodes.slice(0, 500);
    for (var n = 0; n < shown.length; n++) {
      (function (idx) {
        var nd = g.nodes[idx];
        var tr = document.createElement('tr');
        tr.appendChild(el('td', 'idx', String(idx + 1)));

        // label（Enter = 向下新增节点行）
        var labelTd = document.createElement('td');
        var label = document.createElement('input');
        label.type = 'text';
        label.spellcheck = false;
        label.placeholder = '节点名称';
        label.value = nd.label;
        label.setAttribute('data-node-label', nd.id);
        label.addEventListener('input', function () { nd.label = label.value; setDirty(true); });
        label.addEventListener('keydown', function (e) {
          if (graphInputExit(e, label)) return;
          if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            graphAddNode(idx + 1);
          }
        });
        labelTd.appendChild(label);
        tr.appendChild(labelTd);

        // 类型 {类型1, 类型2}（不存在自动创建）
        var typesTd = document.createElement('td');
        var types = document.createElement('input');
        types.type = 'text';
        types.spellcheck = false;
        types.title = '{名字1, 名字2}——不存在的类型名会自动创建并配色';
        types.placeholder = '{类型}';
        types.value = braceTypeList(nd.typeIds);
        types.addEventListener('keydown', function (e) { graphInputExit(e, types); });
        types.addEventListener('change', function () {
          nd.typeIds = parseBraceTypes(types.value);
          types.value = braceTypeList(nd.typeIds);
          setDirty(true);
          renderGraphView();
        });
        typesTd.appendChild(types);
        tr.appendChild(typesTd);

        // props（JSON 对象 / k=v; k2=v2，校验失败标红）
        var propsTd = document.createElement('td');
        var props = document.createElement('input');
        props.type = 'text';
        props.spellcheck = false;
        props.title = 'JSON 对象 或 k=v; k2=v2（留空 = 无属性）';
        props.placeholder = '{"k": "v"} 或 k=v; k2=v2';
        props.value = propsToText(nd.props);
        props.addEventListener('keydown', function (e) { graphInputExit(e, props); });
        props.addEventListener('change', function () {
          try {
            nd.props = parsePropsText(props.value);
            props.classList.remove('invalid');
            props.value = propsToText(nd.props);
            setDirty(true);
            setStatus('', false);
          } catch (err) {
            props.classList.add('invalid');
            setStatus('属性格式错误：' + ((err && err.message) ? err.message : err), true);
          }
        });
        propsTd.appendChild(props);
        tr.appendChild(propsTd);

        var opsTd = document.createElement('td');
        opsTd.className = 'ops';
        var del = el('button', 'gm-x', '删除');
        del.title = '删除节点（连带删除其全部边）';
        del.addEventListener('click', function () { graphRemoveNode(idx); });
        opsTd.appendChild(del);
        tr.appendChild(opsTd);

        tbody.appendChild(tr);
      })(n);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    sec.appendChild(wrap);

    var addBtn = el('button', 'gm-add', '＋ 新增节点');
    addBtn.addEventListener('click', function () { graphAddNode(g.nodes.length); });
    sec.appendChild(addBtn);
    if (g.nodes.length > 500) {
      sec.appendChild(el('div', 'gm-hint', '… 共 ' + g.nodes.length + ' 个节点，仅显示前 500 个（性能保护）'));
    }
    scroll.appendChild(sec);
  }

  function renderEdgeTable(scroll) {
    var sec = el('div', 'gm-section');
    var edgeSecTitle = el('div', 'gm-sec-title', '边表（' + g.edges.length + '）');
    edgeSecTitle.title = '方向由关系类型的有向性决定';
    sec.appendChild(edgeSecTitle);
    var wrap = el('div', 'gft-wrap');
    var table = el('table', 'gft');
    var thead = document.createElement('thead');
    var hr = document.createElement('tr');
    var heads = ['#', '起点 (from)', '关系类型', '方向', '终点 (to)', '操作'];
    var headsCls = ['idx', '', '', 'dir', '', 'ops'];
    for (var h = 0; h < heads.length; h++) {
      var th = el('th', headsCls[h] || null, heads[h]);
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    table.appendChild(thead);

    var tbody = document.createElement('tbody');
    var hasDeps = g.nodes.length >= 2 && g.edgeTypes.length > 0;
    if (!g.edges.length && !hasDeps) {
      var tr0 = document.createElement('tr');
      var td0 = document.createElement('td');
      td0.colSpan = 6;
      td0.appendChild(el('div', 'gft-empty', g.edgeTypes.length
        ? (g.nodes.length < 2 ? '先在「节点表」建至少 2 个节点，再回来连线' : '在下方快速加边行选择两端与关系即可连线')
        : '先在「类型定义」建关系类型，再回来连线'));
      tr0.appendChild(td0);
      tbody.appendChild(tr0);
    }
    var shown = g.edges.slice(0, 500);
    for (var e = 0; e < shown.length; e++) {
      (function (idx) {
        var ed = g.edges[idx];
        var tr = document.createElement('tr');
        tr.appendChild(el('td', 'idx', String(idx + 1)));

        var mkSelect = function (selectedId, onChange) {
          var sel = document.createElement('select');
          nodeSelectOptions(sel, selectedId);
          sel.addEventListener('change', function () {
            onChange(sel.value);
            setDirty(true);
            renderGraphView();
          });
          return sel;
        };

        var fromTd = document.createElement('td');
        fromTd.appendChild(mkSelect(ed.from, function (v) { ed.from = v; }));
        tr.appendChild(fromTd);

        var typeTd = document.createElement('td');
        var typeSel = document.createElement('select');
        for (var t = 0; t < g.edgeTypes.length; t++) {
          var o = document.createElement('option');
          o.value = g.edgeTypes[t].id;
          o.textContent = g.edgeTypes[t].name;
          if (g.edgeTypes[t].id === ed.typeId) o.selected = true;
          typeSel.appendChild(o);
        }
        typeSel.addEventListener('change', function () { ed.typeId = typeSel.value; setDirty(true); renderGraphView(); });
        typeTd.appendChild(typeSel);
        tr.appendChild(typeTd);

        var dirTd = document.createElement('td');
        dirTd.className = 'dir';
        var et = null;
        for (var t2 = 0; t2 < g.edgeTypes.length; t2++) if (g.edgeTypes[t2].id === ed.typeId) { et = g.edgeTypes[t2]; break; }
        dirTd.textContent = (et && et.directed) ? '有向 →' : '无向 —';
        tr.appendChild(dirTd);

        var toTd = document.createElement('td');
        toTd.appendChild(mkSelect(ed.to, function (v) { ed.to = v; }));
        tr.appendChild(toTd);

        var opsTd = document.createElement('td');
        opsTd.className = 'ops';
        var del = el('button', 'gm-x', '删除');
        del.addEventListener('click', function () { graphRemoveEdge(idx); });
        opsTd.appendChild(del);
        tr.appendChild(opsTd);

        tbody.appendChild(tr);
      })(e);
    }
    table.appendChild(tbody);

    // 底部内联快速加边行：起点 + 关系 + 终点 + ＋ 添加边
    if (hasDeps) {
      var tfoot = document.createElement('tfoot');
      var ftr = document.createElement('tr');
      ftr.appendChild(el('td', 'idx', '＋'));
      var fromTd = document.createElement('td');
      var fromSel = document.createElement('select');
      nodeSelectOptions(fromSel, g.nodes.length ? g.nodes[0].id : '');
      fromTd.appendChild(fromSel);
      ftr.appendChild(fromTd);
      var typeTd = document.createElement('td');
      var typeSel = document.createElement('select');
      for (var ft = 0; ft < g.edgeTypes.length; ft++) {
        var o3 = document.createElement('option');
        o3.value = g.edgeTypes[ft].id;
        o3.textContent = g.edgeTypes[ft].name;
        typeSel.appendChild(o3);
      }
      typeTd.appendChild(typeSel);
      ftr.appendChild(typeTd);
      ftr.appendChild(el('td', 'dir', '连线'));
      var toTd = document.createElement('td');
      var toSel = document.createElement('select');
      nodeSelectOptions(toSel, g.nodes.length > 1 ? g.nodes[1].id : '');
      toTd.appendChild(toSel);
      ftr.appendChild(toTd);
      var addTd = document.createElement('td');
      addTd.className = 'ops';
      var addBtn = el('button', 'gm-add', '＋ 添加边');
      addBtn.addEventListener('click', function () {
        if (!graphAddEdge(typeSel.value, fromSel.value, toSel.value)) {
          setStatus('加边失败：需要不同的两端且不得重复', true);
        }
      });
      addTd.appendChild(addBtn);
      ftr.appendChild(addTd);
      tfoot.appendChild(ftr);
      table.appendChild(tfoot);
    }

    wrap.appendChild(table);
    sec.appendChild(wrap);
    if (g.edges.length > 500) {
      sec.appendChild(el('div', 'gm-hint', '… 共 ' + g.edges.length + ' 条边，仅显示前 500 条（性能保护）'));
    }
    scroll.appendChild(sec);
  }

  function renderTypeTables(scroll) {
    // ---- 节点类型固定列：配色 | 类型名称 | 操作 ----
    var secNT = el('div', 'gm-section');
    var ntTitle = el('div', 'gm-sec-title', '节点类型（' + g.nodeTypes.length + '）');
    ntTitle.title = '节点可多标签';
    secNT.appendChild(ntTitle);
    var wrapNT = el('div', 'gft-wrap');
    var tableNT = el('table', 'gft');
    var theadNT = document.createElement('thead');
    var hrNT = document.createElement('tr');
    var headsNT = ['配色', '类型名称', '操作'];
    var headsClsNT = ['', '', 'ops'];
    for (var h1 = 0; h1 < headsNT.length; h1++) hrNT.appendChild(el('th', headsClsNT[h1] || null, headsNT[h1]));
    theadNT.appendChild(hrNT);
    tableNT.appendChild(theadNT);
    var tbodyNT = document.createElement('tbody');
    if (!g.nodeTypes.length) {
      var trn = document.createElement('tr');
      var tdn = document.createElement('td');
      tdn.colSpan = 3;
      tdn.appendChild(el('div', 'gft-empty', '暂无节点类型：新增节点或在节点表用 {新类型} 语法自动创建'));
      trn.appendChild(tdn);
      tbodyNT.appendChild(trn);
    }
    for (var i = 0; i < g.nodeTypes.length; i++) {
      (function (idx) {
        var t = g.nodeTypes[idx];
        var tr = document.createElement('tr');
        var colorTd = document.createElement('td');
        colorTd.className = 'dir-cell';
        colorTd.style.textAlign = 'center';
        var color = document.createElement('input');
        color.type = 'color';
        color.value = t.color;
        color.title = '类型配色';
        color.addEventListener('input', function () { t.color = color.value; setDirty(true); });
        colorTd.appendChild(color);
        tr.appendChild(colorTd);
        var nameTd = document.createElement('td');
        var name = document.createElement('input');
        name.type = 'text';
        name.spellcheck = false;
        name.value = t.name;
        name.addEventListener('input', function () { t.name = name.value; setDirty(true); });
        name.addEventListener('keydown', function (e) { graphInputExit(e, name); });
        nameTd.appendChild(name);
        tr.appendChild(nameTd);
        var opsTd = document.createElement('td');
        opsTd.className = 'ops';
        var del = el('button', 'gm-x', '删除');
        del.title = '删除节点';
        del.addEventListener('click', function () { graphRemoveNodeType(idx); });
        opsTd.appendChild(del);
        tr.appendChild(opsTd);
        tbodyNT.appendChild(tr);
      })(i);
    }
    tableNT.appendChild(tbodyNT);
    wrapNT.appendChild(tableNT);
    secNT.appendChild(wrapNT);
    var addNT = el('button', 'gm-add', '＋ 节点类型');
    addNT.addEventListener('click', graphAddNodeType);
    secNT.appendChild(addNT);
    scroll.appendChild(secNT);

    // ---- 边类型固定列：关系名称 | 有向 | 操作 ----
    var secET = el('div', 'gm-section');
    var etTitle = el('div', 'gm-sec-title', '边类型（' + g.edgeTypes.length + '）');
    etTitle.title = '有向性决定边表方向列与模拟箭头';
    secET.appendChild(etTitle);
    var wrapET = el('div', 'gft-wrap');
    var tableET = el('table', 'gft');
    var theadET = document.createElement('thead');
    var hrET = document.createElement('tr');
    var headsET = ['关系名称', '有向', '操作'];
    var headsClsET = ['', 'dir', 'ops'];
    for (var h2 = 0; h2 < headsET.length; h2++) hrET.appendChild(el('th', headsClsET[h2] || null, headsET[h2]));
    theadET.appendChild(hrET);
    tableET.appendChild(theadET);
    var tbodyET = document.createElement('tbody');
    if (!g.edgeTypes.length) {
      var tre = document.createElement('tr');
      var tde = document.createElement('td');
      tde.colSpan = 3;
      tde.appendChild(el('div', 'gft-empty', '暂无边类型：先建关系类型，才能在边表连线'));
      tre.appendChild(tde);
      tbodyET.appendChild(tre);
    }
    for (var j = 0; j < g.edgeTypes.length; j++) {
      (function (idx) {
        var et = g.edgeTypes[idx];
        var tr = document.createElement('tr');
        var nameTd = document.createElement('td');
        var name = document.createElement('input');
        name.type = 'text';
        name.spellcheck = false;
        name.value = et.name;
        name.addEventListener('input', function () { et.name = name.value; setDirty(true); });
        name.addEventListener('keydown', function (e) { graphInputExit(e, name); });
        nameTd.appendChild(name);
        tr.appendChild(nameTd);
        var dirTd = document.createElement('td');
        dirTd.className = 'dir';
        var dirLabel = el('label');
        dirLabel.title = '有向边：物理上 from/to 端按份额分配受力；无向边物理对称';
        var dir = document.createElement('input');
        dir.type = 'checkbox';
        dir.checked = et.directed;
        dir.addEventListener('change', function () { et.directed = dir.checked; setDirty(true); renderGraphView(); });
        dirLabel.appendChild(dir);
        dirLabel.appendChild(document.createTextNode(' 有向'));
        dirTd.appendChild(dirLabel);
        tr.appendChild(dirTd);
        var opsTd = document.createElement('td');
        opsTd.className = 'ops';
        var del = el('button', 'gm-x', '删除');
        del.addEventListener('click', function () { graphRemoveEdgeType(idx); });
        opsTd.appendChild(del);
        tr.appendChild(opsTd);
        tbodyET.appendChild(tr);
      })(j);
    }
    tableET.appendChild(tbodyET);
    wrapET.appendChild(tableET);
    secET.appendChild(wrapET);
    var addET = el('button', 'gm-add', '＋ 边类型');
    addET.addEventListener('click', graphAddEdgeType);
    secET.appendChild(addET);
    scroll.appendChild(secET);

    scroll.title = '力学参数（沿边力 linkStrength / 沿边半径 linkRadius / 份额 accelSplit / 背景力矩阵 bgMatrix）保存不丢失，在「动力学模拟」视图中调整。';
  }

  function renderGraphView() {
    bodyEl.textContent = '';
    if (!g) g = normGraph(data);

    var scroll = el('div', 'gm-scroll');
    if (graphTab === 'nodes') renderNodeTable(scroll);
    else if (graphTab === 'edges') renderEdgeTable(scroll);
    else renderTypeTables(scroll);
    renderGraphTabs(scroll);

    if (pendingFocusNodeId) {
      var input = bodyEl.querySelector('input[data-node-label="' + pendingFocusNodeId + '"]');
      pendingFocusNodeId = null;
      if (input) { input.focus(); input.select(); }
    }
  }

  function collectGraph() {
    data.name = nameVal();
    data.nodeTypes = g.nodeTypes.map(function (t) { return { id: t.id, name: t.name, color: t.color }; });
    data.edgeTypes = g.edgeTypes.map(function (t) {
      return { id: t.id, name: t.name, directed: t.directed, accelSplit: t.accelSplit, params: { linkStrength: t.params.linkStrength, linkRadius: t.params.linkRadius } };
    });
    data.nodes = g.nodes.map(function (n) { return { id: n.id, typeIds: n.typeIds.slice(), label: n.label, props: n.props }; });
    data.edges = g.edges.map(function (e) { return { id: e.id, typeId: e.typeId, from: e.from, to: e.to }; });
    data.bgMatrix = g.bgMatrix;
    data.bgRadius = g.bgRadius;
    return data;
  }

  // ================= JSON 回退 =================

  function renderJsonView() {
    bodyEl.textContent = '';
    var ta = document.createElement('textarea');
    ta.id = 'jsonEditor';
    ta.spellcheck = false;
    ta.value = JSON.stringify(data || {}, null, 2);
    ta.addEventListener('input', function () { setDirty(true); });
    bodyEl.appendChild(ta);
  }

  function collectJson() {
    var ta = document.getElementById('jsonEditor');
    if (!ta) return data;
    return JSON.parse(ta.value);
  }

  // ================= 保存 =================

  function doSave(isAuto) {
    if (saving) return;
    var auto = isAuto === true;
    var payload;
    try {
      if (kind === 'table') payload = collectTable(auto);
      else if (kind === 'graph') payload = collectGraph();
      else if (kind === 'json') payload = collectJson();
      else payload = data;
    } catch (e) {
      // 自动同步下 JSON 未写完：柔和提示、不置错、不夺焦，待有效后下一次输入自动补发
      if (auto) { setStatus('JSON 未闭合，待有效后自动同步', false); return; }
      setStatus('JSON 解析失败：' + ((e && e.message) ? e.message : e), true);
      return;
    }
    // Zotero 文献集合墙（payload.papers）：保存时把顶栏标题同步回 meta.title（不破坏 meta/payload 结构）
    if (data.payload && isArray(data.payload.papers) && data.meta && typeof data.meta === 'object') {
      data.meta.title = nameVal();
    }
    saving = true;
    inFlightSeq = editSeq;
    renderStatus();
    post({ type: 'save', data: payload, name: nameVal(), seq: editSeq, auto: auto });
  }

  // ================= 横幅（冲突 / 删除提示） =================

  function clearBanner() { bannerSlot.textContent = ''; }

  function showConflictBanner() {
    bannerSlot.textContent = '';
    var bar = el('div', 'banner');
    bar.appendChild(el('span', null, '远端已更新，本地有未保存更改'));
    var keep = el('button', 'act', '保留本地');
    keep.addEventListener('click', clearBanner);
    var reload = el('button', 'act secondary', '丢弃并重载');
    reload.addEventListener('click', function () {
      clearBanner();
      post({ type: 'reload' });
    });
    bar.appendChild(keep);
    bar.appendChild(reload);
    bannerSlot.appendChild(bar);
  }

  function showDeletedBanner() {
    bannerSlot.textContent = '';
    var bar = el('div', 'banner');
    bar.appendChild(el('span', null, '远端已删除此数据集，保存将重新创建'));
    var ok = el('button', 'act secondary', '知道了');
    ok.addEventListener('click', clearBanner);
    bar.appendChild(ok);
    bannerSlot.appendChild(bar);
  }

  function showLegacyReadonlyBanner() {
    bannerSlot.textContent = '';
    var bar = el('div', 'banner');
    bar.appendChild(el('span', null, '旧桶归档条目（只读）'));
    var mig = el('button', 'act', '迁移至 UniMaterials');
    mig.addEventListener('click', function () {
      post({ type: 'migrate-to-unimaterials' });
    });
    var ok = el('button', 'act secondary', '关闭');
    ok.addEventListener('click', clearBanner);
    bar.appendChild(mig);
    bar.appendChild(ok);
    bannerSlot.appendChild(bar);
  }

  // ================= 宿主消息 =================

  window.addEventListener('message', function (event) {
    var msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'init') {
      clearBanner();
      resetSyncState();
      datasetId = String(msg.id || (msg.data && msg.data.id) || (msg.data && msg.data.meta && msg.data.meta.id) || '');
      readonlyLegacy = msg.readonlyLegacy === true;
      if (typeof msg.autoSync === 'boolean') autoSyncEnabled = msg.autoSync;
      if (typeof msg.autoSyncDelayMs === 'number') autoSyncDelayMs = clampAutoSyncDelay(msg.autoSyncDelayMs);
      renderAutoSyncToggle();
      if (msg.error) {
        setStatus('加载失败：' + msg.error, true);
        applyData({ name: nameInput.value || '' });
      } else {
        applyData(msg.data || {});
        dirty = false;
        renderStatus();
        if (readonlyLegacy) showLegacyReadonlyBanner();
      }
      return;
    }
    if (msg.type === 'config') {
      if (typeof msg.autoSync === 'boolean') autoSyncEnabled = msg.autoSync;
      if (typeof msg.autoSyncDelayMs === 'number') autoSyncDelayMs = clampAutoSyncDelay(msg.autoSyncDelayMs);
      renderAutoSyncToggle();
      if (!autoSyncEnabled && autoSyncTimer) { clearTimeout(autoSyncTimer); autoSyncTimer = null; }
      if (autoSyncEnabled && dirty && !saving && !autoSyncTimer) scheduleAutoSync(50);
      renderStatus();
      return;
    }
    if (msg.type === 'save-result') {
      saving = false;
      if (msg.ok) {
        syncedSeq = Math.max(syncedSeq, typeof msg.seq === 'number' ? msg.seq : inFlightSeq);
        if (editSeq > syncedSeq) {
          // 在途期间又有编辑：保持脏态并立即追补同步
          dirty = true;
          post({ type: 'dirty', value: true });
          if (autoSyncEnabled) scheduleAutoSync(50);
          renderStatus();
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
        if (autoSyncEnabled) {
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = setTimeout(function () {
            retryTimer = null;
            if (dirty && !saving) doSave(true);
          }, Math.max(autoSyncDelayMs * 3, 2500));
        }
      }
      return;
    }
    if (msg.type === 'zotero-result') {
      zoteroBusy = false;
      if (zoteroBtn) zoteroBtn.disabled = false;
      if (msg.ok) {
        setStatus('Zotero 同步完成' + (msg.summary ? ('：' + msg.summary) : ''), false);
        if (msg.data && !dirty) {
          resetSyncState();
          applyData(msg.data);
          dirty = false;
          post({ type: 'dirty', value: false });
        }
      } else {
        setStatus('Zotero 同步失败：' + (msg.error || '未知错误'), true);
      }
      return;
    }
    if (msg.type === 'external-change') {
      if (msg.kind === 'deleted') { showDeletedBanner(); return; }
      if (msg.error) { setStatus('重载失败：' + msg.error, true); return; }
      if (msg.data) {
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
    if (msg.type === 'request-save') { doSave(); }
  });

  renderStatus();
  renderAutoSyncToggle();
  post({ type: 'ready' });
})();
</script>
</body>
</html>`
}

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}
