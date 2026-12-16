/**
 * Webview 共享样式与工具（纯函数，verify-html 可直接调用）
 */

import { randomBytes } from 'crypto'

/** CSP nonce（script-src 'nonce-…'）：随机 16 字节 base64；渲染函数可注入确定性值供测试 */
export function generateNonce(): string {
    return randomBytes(16).toString('base64')
}

export function escapeHtml(raw: string): string {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
}

/** 三方 webview 通用基础样式（VSCode 主题变量驱动，深浅色自适应） */
export const BASE_CSS = `
:root { --uc-accent: var(--vscode-button-background, #4f46e5); }
* { box-sizing: border-box; }
body.vscode-body, body {
  margin: 0; padding: 0;
  font-family: var(--vscode-font-family, -apple-system, 'Segoe UI', sans-serif);
  color: var(--vscode-foreground, #333);
  background: var(--vscode-editor-background, #fff);
  font-size: var(--vscode-font-size, 13px);
}
button, .uc-btn {
  font-family: inherit; font-size: 12px;
  padding: 4px 10px; border-radius: 4px; cursor: pointer;
  border: 1px solid var(--vscode-button-border, transparent);
  background: var(--vscode-button-secondaryBackground, #eee);
  color: var(--vscode-button-secondaryForeground, #333);
}
button.primary, .uc-btn.primary { background: var(--uc-accent); color: var(--vscode-button-foreground, #fff); }
button:disabled { opacity: .45; cursor: default; }
input, select, textarea {
  font-family: inherit; font-size: 12px;
  color: var(--vscode-input-foreground, #333);
  background: var(--vscode-input-background, #fff);
  border: 1px solid var(--vscode-input-border, #ccc);
  border-radius: 3px; padding: 4px 6px; outline: none;
}
input:focus, textarea:focus, select:focus { border-color: var(--uc-accent); }
.uc-chip {
  display: inline-flex; align-items: center; gap: 4px;
  border-radius: 10px; padding: 2px 9px; cursor: pointer; user-select: none;
  background: var(--vscode-badge-background, #eee);
  color: var(--vscode-badge-foreground, #555);
  font-size: 11px; border: 1px solid transparent;
}
.uc-chip.on { border-color: var(--uc-accent); color: var(--uc-accent); font-weight: 600; }
.uc-kbd {
  font-family: var(--vscode-editor-font-family, monospace);
  font-size: 10px; padding: 1px 4px; border-radius: 3px;
  background: var(--vscode-badge-background, rgba(128,128,128,.2)); opacity: .9;
}
/* 卡面 Markdown 渲染（与 @uni/unicards mdLite 输出对应） */
.uc-cardface { line-height: 1.75; font-size: 15px; }
.uc-cardface p { margin: .6em 0; }
.uc-cardface .cloze-blank {
  background: var(--vscode-inputValidation-infoBorder, #4f46e5);
  color: var(--vscode-editor-background, #fff);
  border-radius: 3px; padding: 0 6px; font-weight: 600;
}
.uc-cardface .cloze-reveal {
  background: rgba(79, 70, 229, .18);
  color: var(--uc-accent); border-radius: 3px; padding: 0 5px; font-weight: 700;
}
.uc-cardface .uc-code-inline {
  font-family: var(--vscode-editor-font-family, monospace); font-size: .92em;
  background: var(--vscode-textCodeBlock-background, rgba(128,128,128,.15));
  border-radius: 3px; padding: 1px 5px;
}
.uc-cardface .uc-code-block {
  font-family: var(--vscode-editor-font-family, monospace); font-size: 12.5px;
  background: var(--vscode-textCodeBlock-background, rgba(128,128,128,.12));
  border: 1px solid var(--vscode-panel-border, rgba(128,128,128,.25));
  border-radius: 6px; padding: 10px 12px; overflow-x: auto; margin: .6em 0;
}
/* KaTeX MathML（output:'mathml'）：原生 <math> 元素由 Chromium 内核渲染，零外部 CSS/字体，
   满足 CSP default-src 'none'（不引入 katex.css 与字体文件） */
.uc-cardface .uc-math { padding: 0 1px; }
.uc-cardface .uc-math .katex { font-size: 1.05em; }
.uc-cardface .uc-math-block {
  display: block; margin: .75em 0; padding: 4px 2px;
  text-align: center; overflow-x: auto;
}
.uc-cardface .uc-math-block .katex { font-size: 1.15em; }
.uc-cardface math { font-size: 1.05em; }
.uc-cardface .uc-math-block math { font-size: 1.15em; }
.uc-cardface .cloze-blank math, .uc-cardface .cloze-reveal math { font-size: 1em; }
.uc-cardface .uc-divider { border: none; border-top: 1px solid var(--vscode-panel-border, #ddd); margin: 1em 0; }
/* 表单行（快速编辑抽屉等）：label = L2 分区标题 */
.uc-form-row { display: flex; flex-direction: column; gap: 4px; }
.uc-form-row label, .uc-h2 {
  font-size: 11px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase;
  color: var(--vscode-descriptionForeground, #777); opacity: 1;
}
/* 三级视觉层次：L1 标题 / L2 分区 / L3 正文 + 次要信息 */
.uc-h1 { font-size: 14px; font-weight: 600; color: var(--vscode-foreground, #333); }
.uc-muted { font-size: 12px; color: var(--vscode-descriptionForeground, #777); }
/* 幽灵 / 图标按钮：次级操作默认弱化，不与唯一主按钮争夺注意力 */
button.uc-ghost, .uc-icon-btn {
  background: transparent; border-color: transparent;
  color: var(--vscode-foreground, #333);
}
button.uc-ghost:hover:not(:disabled), .uc-icon-btn:hover:not(:disabled) {
  background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,.15));
}
.uc-icon-btn { display: inline-flex; align-items: center; justify-content: center; padding: 3px 5px; line-height: 0; }
.uc-icon-btn svg { width: 16px; height: 16px; }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder, #4f46e5); outline-offset: 1px; }
.uc-badge {
  display: inline-flex; align-items: center; font-size: 11px; padding: 1px 7px; border-radius: 999px;
  background: var(--vscode-badge-background, rgba(128,128,128,.2));
  color: var(--vscode-badge-foreground, #333); white-space: nowrap;
  max-width: 220px; overflow: hidden; text-overflow: ellipsis;
}
`

/** 单色内联 SVG 图标（stroke = currentColor，跟随主题；零 emoji） */
const svg = (d: string): string =>
    `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
export const ICONS = {
    prev: svg('<path d="M10 3.5 5.5 8l4.5 4.5"/>'),
    next: svg('<path d="M6 3.5 10.5 8 6 12.5"/>'),
    up: svg('<path d="M3.5 10 8 5.5l4.5 4.5"/>'),
    down: svg('<path d="M3.5 6 8 10.5 12.5 6"/>'),
    close: svg('<path d="M4 4l8 8M12 4l-8 8"/>'),
    refresh: svg('<path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3"/>'),
    strip: svg('<rect x="2" y="9.5" width="12" height="4" rx="1"/><path d="M2 3h12M2 6h8"/>'),
    trash: svg('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>'),
}


/** 安全序列化注入内联 <script> 的 JSON：转义 <、>、U+2028、U+2029，防闭合脚本标签或破坏脚本语法 */
export function serializeBootData(data: unknown): string {
    return JSON.stringify(data)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029')
}

/** webview 标准脚本前缀：acquireVsCodeApi 守卫（Node vm 校验时可注入桩） */
export const WEBVIEW_BOOTSTRAP = `
const vscode = (typeof acquireVsCodeApi === 'function')
  ? acquireVsCodeApi()
  : { postMessage: (m) => { window.__ucSent = window.__ucSent || []; window.__ucSent.push(m); } };
function post(msg) { vscode.postMessage(msg); }
`

/** 严格 nonce CSP meta（default-src 'none' + 内联样式 + 仅 nonce 脚本），与 VSCode webview 宿主 CSP 同构 */
export function cspMeta(nonce: string): string {
    return `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">`
}
