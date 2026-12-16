import { createComposerSyntax } from './composerSyntax';
import { createMarkdownMath } from './markdownMath';
import { createSidebarGantt } from './sidebarGantt';

function createNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}

/**
 * Activity Bar 侧边栏专注对话视图 HTML（Kilo Code Chat View 风格）
 *
 * 设计约束：
 * - 严格基于 VSCode 原生主题 CSS 变量，高信息密度、低视觉噪音
 * - 零彩色 Unicode Emoji，仅纯文字与简洁单色 SVG
 * - 严格使用 acquireVsCodeApi()，零内联事件属性，禁止 alert/confirm/prompt
 */
export function getChatSidebarHtml(nonce: string = createNonce(), cspSource: string = ''): string {
  const csp = [
    "default-src 'none'",
    `style-src ${cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
    `img-src ${cspSource} data:`,
    `font-src ${cspSource}`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <title>UniAgents 对话</title>
  <style>
    :root {
      --bg: var(--vscode-sideBar-background, #1e1e1e);
      --surface: var(--vscode-editor-background, #181818);
      --input-bg: var(--vscode-input-background, #252526);
      --input-fg: var(--vscode-input-foreground, #cccccc);
      --input-border: var(--vscode-input-border, var(--vscode-panel-border, #3c3c3c));
      --fg: var(--vscode-foreground, #cccccc);
      --muted: var(--vscode-descriptionForeground, #999999);
      --border: var(--vscode-panel-border, #333333);
      --accent: var(--vscode-button-background, #0e639c);
      --accent-fg: var(--vscode-button-foreground, #ffffff);
      --accent-hover: var(--vscode-button-hoverBackground, #1177bb);
      --secondary-bg: var(--vscode-button-secondaryBackground, #3a3d41);
      --secondary-fg: var(--vscode-button-secondaryForeground, #ffffff);
      --focus: var(--vscode-focusBorder, #007fd4);
      --danger: var(--vscode-errorForeground, #f14c4c);
      --link: var(--vscode-textLink-foreground, #3794ff);
      --hover: var(--vscode-list-hoverBackground, rgba(255, 255, 255, 0.06));
      --badge-bg: var(--vscode-badge-background, #4d4d4d);
      --badge-fg: var(--vscode-badge-foreground, #ffffff);
      --font: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
      --mono: var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    html, body {
      height: 100%;
      width: 100%;
      background: var(--bg);
      color: var(--fg);
      font-family: var(--font);
      font-size: 12.5px;
      line-height: 1.5;
      overflow: hidden;
    }

    .chat-root {
      display: flex;
      flex-direction: column;
      height: 100vh;
      width: 100%;
      overflow: hidden;
    }

    /* ---------- 顶部精简头栏 ---------- */
    .top-header {
      flex-shrink: 0;
      border-bottom: 1px solid var(--border);
      background: var(--bg);
      padding: 8px 10px 7px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .header-row {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }

    .slot-picker-wrap {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 6px;
      background: var(--input-bg);
      border: 1px solid var(--input-border);
      border-radius: 5px;
      padding: 0 6px 0 8px;
      height: 28px;
    }

    .slot-picker-wrap:focus-within {
      border-color: var(--focus);
    }

    .status-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
      background: var(--muted);
    }

    .status-dot.IDLE { background: #3794ff; }
    .status-dot.RUNNING { background: #73c991; }
    .status-dot.STOPPING, .status-dot.TRANSITIONING { background: #cca700; }
    .status-dot.CRASHED, .status-dot.OFFLINE { background: var(--danger); }
    .status-dot.TERMINATED { background: #6e6e6e; }

    .slot-select {
      flex: 1;
      min-width: 0;
      border: none;
      background: transparent;
      color: var(--input-fg);
      font-family: var(--font);
      font-size: 12px;
      font-weight: 500;
      outline: none;
      cursor: pointer;
      text-overflow: ellipsis;
    }

    .slot-select option {
      background: var(--surface);
      color: var(--fg);
    }

    .icon-btn {
      width: 28px;
      height: 28px;
      padding: 0;
      border-radius: 5px;
      border: 1px solid var(--input-border);
      background: var(--input-bg);
      color: var(--muted);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      transition: color 0.12s, border-color 0.12s, background 0.12s;
    }

    .icon-btn:hover:not(:disabled) {
      color: var(--fg);
      border-color: var(--focus);
      background: var(--hover);
    }

    .icon-btn:focus-visible {
      outline: 1px solid var(--focus);
      outline-offset: 1px;
    }

    .icon-btn:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }

    .icon-btn svg {
      width: 14px;
      height: 14px;
    }

    /* 轻量反馈条 */
    .chat-toast {
      display: none;
      padding: 6px 10px;
      font-size: 11.5px;
      border-bottom: 1px solid var(--border);
      background: rgba(55, 148, 255, 0.12);
      color: var(--fg);
    }

    .chat-toast.error {
      background: rgba(241, 76, 76, 0.15);
      color: var(--danger);
    }

    /* 离线提示条 */
    .offline-banner {
      display: none;
      margin: 10px;
      padding: 12px;
      border-radius: 6px;
      border: 1px solid var(--danger);
      background: rgba(241, 76, 76, 0.1);
      flex-direction: column;
      gap: 8px;
    }

    .offline-title {
      font-weight: 600;
      color: var(--danger);
      font-size: 12px;
    }

    .offline-detail {
      font-size: 11.5px;
      color: var(--muted);
      word-break: break-all;
    }

    /* ---------- 中部消息区 ---------- */
    .messages-area {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 10px 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .msg-card {
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface);
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 5px;
      word-break: break-word;
    }

    .msg-card.user {
      background: rgba(14, 99, 156, 0.16);
      border-color: rgba(55, 148, 255, 0.35);
    }

    .msg-card.assistant {
      background: var(--surface);
      border-color: var(--border);
    }

    .msg-card.steer {
      background: rgba(204, 167, 0, 0.1);
      border-color: rgba(204, 167, 0, 0.45);
    }

    .msg-card.exit {
      background: rgba(241, 76, 76, 0.12);
      border-color: rgba(241, 76, 76, 0.5);
    }

    .msg-card.handover {
      background: rgba(138, 92, 246, 0.1);
      border-color: rgba(138, 92, 246, 0.4);
      border-style: dashed;
    }

    .msg-card.system {
      background: transparent;
      border-style: dashed;
      color: var(--muted);
    }

    .msg-card.aborted {
      border-left: 3px solid #cca700;
    }

    .msg-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 11px;
      color: var(--muted);
    }

    .msg-role-group {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }

    .msg-role-label {
      font-weight: 600;
      color: var(--fg);
      font-size: 11px;
    }

    .msg-card.user .msg-role-label { color: var(--link); }
    .msg-card.exit .msg-role-label { color: var(--danger); }
    .msg-card.handover .msg-role-label { color: #b794f4; }

    .msg-tag {
      font-family: var(--mono);
      font-size: 10px;
      padding: 1px 5px;
      border-radius: 3px;
      border: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.04);
      color: var(--muted);
    }

    .msg-body {
      font-size: 12.5px;
      line-height: 1.55;
      color: var(--fg);
    }

    .msg-body code {
      font-family: var(--mono);
      font-size: 11.5px;
      padding: 1px 4px;
      border-radius: 3px;
      background: rgba(128, 128, 128, 0.2);
    }

    .msg-body pre {
      margin: 6px 0;
      padding: 8px 10px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: rgba(0, 0, 0, 0.28);
      overflow-x: auto;
      font-family: var(--mono);
      font-size: 11.5px;
      line-height: 1.45;
    }

    .msg-body pre code {
      background: transparent;
      padding: 0;
    }

    /* 可折叠思考 / 工具步骤块 */
    .step-details {
      border-radius: 5px;
      border: 1px solid var(--border);
      background: var(--surface);
      padding: 5px 9px;
      font-size: 11.5px;
    }

    .step-details summary {
      cursor: pointer;
      color: var(--muted);
      font-weight: 500;
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      user-select: none;
    }

    .step-details summary::-webkit-details-marker { display: none; }

    .step-details-body {
      margin-top: 6px;
      padding-top: 6px;
      border-top: 1px solid var(--border);
      color: var(--muted);
      font-family: var(--mono);
      font-size: 11.5px;
      white-space: pre-wrap;
      word-break: break-word;
    }

    /* ptr:... 内联召回胶囊 */
    .ptr-row {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      margin-top: 2px;
    }

    .ptr-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid rgba(138, 92, 246, 0.55);
      background: rgba(138, 92, 246, 0.14);
      color: var(--fg);
      font-family: var(--mono);
      font-size: 10.5px;
      cursor: pointer;
      transition: background 0.12s, border-color 0.12s;
    }

    .ptr-chip:hover {
      background: rgba(138, 92, 246, 0.28);
      border-color: var(--focus);
    }

    /* Pointer 召回预览区 */
    .pointer-preview {
      display: none;
      flex-shrink: 0;
      margin: 0 10px 8px;
      border-radius: 6px;
      border: 1px solid rgba(138, 92, 246, 0.55);
      background: var(--surface);
      max-height: 150px;
      overflow-y: auto;
    }

    .pointer-preview-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 5px 8px;
      border-bottom: 1px solid var(--border);
      font-size: 11px;
      font-family: var(--mono);
      color: var(--muted);
    }

    .pointer-preview-body {
      padding: 7px 9px;
      font-family: var(--mono);
      font-size: 11px;
      white-space: pre-wrap;
      word-break: break-word;
      color: var(--fg);
    }

    /* 空状态极简引导 */
    .empty-state {
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: center;
      padding: 16px 6px;
      gap: 12px;
    }

    .empty-title {
      font-size: 14px;
      font-weight: 600;
      color: var(--fg);
    }

    .empty-sub {
      font-size: 11.5px;
      color: var(--muted);
    }

    .starter-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .starter-btn {
      width: 100%;
      text-align: left;
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--fg);
      font-family: var(--font);
      font-size: 12px;
      cursor: pointer;
      transition: border-color 0.12s, background 0.12s;
    }

    .starter-btn:hover {
      border-color: var(--focus);
      background: var(--hover);
    }

    .empty-actions {
      display: flex;
      gap: 6px;
    }

    /* ---------- 底部 Kilo Code 风格一体化复合输入舱 ---------- */
    .composer-dock {
      flex-shrink: 0;
      padding: 8px 10px 10px;
      border-top: 1px solid var(--border);
      background: var(--bg);
    }

    .composer-shell {
      display: flex;
      align-items: flex-end;
      gap: 4px;
      border-radius: 7px;
      border: 1px solid var(--vscode-focusBorder, #007fd4);
      background: var(--input-bg);
      box-shadow: 0 0 0 1px color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 18%, transparent);
      transition: border-color 0.2s ease, box-shadow 0.2s ease;
      overflow: hidden;
    }

    .composer-shell:focus-within {
      border-color: var(--vscode-focusBorder, #007fd4);
      box-shadow: 0 0 0 1px color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 36%, transparent);
    }

    @keyframes composerBorderBreathe {
      0%, 100% {
        border-color: var(--vscode-focusBorder, #007fd4);
        box-shadow: 0 0 0 1px color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 25%, transparent),
                    0 0 6px 0 color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 24%, transparent);
      }
      50% {
        border-color: color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 45%, transparent);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 48%, transparent),
                    0 0 12px 1px color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 40%, transparent);
      }
    }

    .composer-shell.is-running {
      animation: composerBorderBreathe 1.8s ease-in-out infinite;
    }

    @media (prefers-reduced-motion: reduce) {
      .composer-shell.is-running {
        animation: none;
        border-color: var(--vscode-focusBorder, #007fd4);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 35%, transparent);
      }
    }

    .composer-textarea {
      width: 100%;
      border: none;
      background: transparent;
      color: var(--input-fg);
      font-family: var(--font);
      font-size: 12.5px;
      line-height: 1.45;
      padding: 8px 10px;
      resize: none;
      outline: none;
      min-height: 44px;
      max-height: 160px;
      overflow-y: auto;
    }

    .pill-btn {
      height: 24px;
      padding: 0 7px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--muted);
      font-family: var(--font);
      font-size: 11px;
      cursor: pointer;
      max-width: 120px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      transition: color 0.12s, border-color 0.12s, background 0.12s;
    }

    .pill-btn:hover {
      color: var(--fg);
      border-color: var(--focus);
      background: var(--hover);
    }

    .btn-send {
      height: 26px;
      padding: 0 11px;
      margin: 0 6px 6px 0;
      border-radius: 4px;
      border: none;
      background: var(--accent);
      color: var(--accent-fg);
      font-family: var(--font);
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }

    .btn-send:hover { background: var(--accent-hover); }
    .btn-send:disabled { opacity: 0.45; cursor: not-allowed; }

    .btn-compact-action {
      height: 26px;
      padding: 0 10px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--secondary-bg);
      color: var(--secondary-fg);
      font-family: var(--font);
      font-size: 11.5px;
      cursor: pointer;
    }

    .btn-compact-action:hover {
      border-color: var(--focus);
    }

    /* ---------- UI polish：3 级层次、降噪与悬停显隐 ---------- */
    html, body { font-size: 13px; }
    .top-header { padding: 8px 12px; gap: 4px; }
    .offline-banner { margin: 8px 12px; padding: 8px 12px; border: none; border-left: 2px solid var(--danger); border-radius: 0; background: transparent; gap: 8px; }
    .messages-area { padding: 12px; gap: 12px; }
    .msg-card, .msg-card.assistant { border: none; background: transparent; padding: 0; gap: 4px; }
    .msg-card.user { background: var(--input-bg); padding: 8px 12px; border-radius: 6px; }
    .msg-card.steer, .msg-card.exit, .msg-card.handover, .msg-card.system { background: transparent; border: none; border-left: 2px solid var(--border); border-radius: 0; padding: 2px 0 2px 8px; }
    .msg-card.steer { border-left-color: var(--vscode-editorWarning-foreground, #cca700); }
    .msg-card.exit { border-left-color: var(--danger); }
    .msg-card.handover { border-left-style: dashed; color: var(--muted); }
    .msg-card.system { color: var(--muted); font-size: 12px; }
    .msg-card.aborted { border-left: 2px solid var(--vscode-editorWarning-foreground, #cca700); padding-left: 8px; }
    .msg-role-label, .msg-card.user .msg-role-label, .msg-card.handover .msg-role-label { color: var(--muted); font-size: 11px; letter-spacing: 0.04em; }
    .msg-card.exit .msg-role-label { color: var(--danger); }
    .msg-body { font-size: 13px; }
    .msg-time { opacity: 0; transition: opacity 0.12s; }
    .msg-card:hover .msg-time, .step-details:hover .msg-time, .msg-card:focus-within .msg-time { opacity: 1; }
    .msg-tag { border: none; background: transparent; padding: 0; }
    .step-details { border: none; background: transparent; padding: 0; font-size: 12px; }
    .step-details-body { border-top: none; margin-top: 4px; padding: 0 0 0 8px; border-left: 2px solid var(--border); }

    /* 独立可折叠思考过程卡片（与正式输出清晰分层） */
    .msg-thinking-card {
      border-radius: 5px;
      border: 1px solid var(--border);
      border-left: 2px solid var(--vscode-focusBorder, var(--muted));
      background: var(--vscode-editorWidget-background, rgba(128, 128, 128, 0.08));
      padding: 5px 9px;
      font-size: 12px;
      margin-bottom: 4px;
    }
    .msg-thinking-card summary {
      cursor: pointer;
      color: var(--muted);
      font-weight: 500;
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      user-select: none;
    }
    .msg-thinking-card summary::-webkit-details-marker { display: none; }
    .thinking-head-left {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }
    .thinking-icon {
      width: 12px;
      height: 12px;
      flex-shrink: 0;
      color: var(--muted);
    }
    .thinking-stats {
      font-family: var(--mono);
      font-size: 10.5px;
      color: var(--muted);
      opacity: 0.85;
    }
    .thinking-head-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .thinking-cue {
      font-size: 10.5px;
      color: var(--muted);
    }
    .thinking-cue::after { content: '展开'; }
    .msg-thinking-card[open] .thinking-cue::after { content: '折叠'; }
    .msg-thinking-body {
      margin-top: 6px;
      padding-top: 6px;
      border-top: 1px solid var(--border);
      color: var(--muted);
      font-size: 12px;
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-word;
    }

    /* 实时流式输出气泡与脉动光标 */
    .msg-streaming {
      border-left: 2px solid var(--vscode-focusBorder, var(--accent));
      padding-left: 8px;
    }
    .msg-streaming-status {
      font-size: 10.5px;
      color: var(--muted);
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .thinking-live-dot {
      display: inline-block;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--vscode-focusBorder, var(--accent));
      animation: uniStreamPulse 1.1s ease-in-out infinite;
    }
    .msg-streaming-body {
      min-height: 18px;
    }
    .msg-streaming-caret {
      display: inline-block;
      width: 2px;
      height: 1em;
      margin-left: 2px;
      vertical-align: text-bottom;
      background: var(--vscode-editorCursor-foreground, var(--vscode-focusBorder, currentColor));
      animation: uniStreamPulse 0.9s steps(2, start) infinite;
    }
    @keyframes uniStreamPulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.2; }
    }

    /* Markdown 与离线 LaTeX 数学排版 */
    .md-content > :first-child { margin-top: 0; }
    .md-content > :last-child { margin-bottom: 0; }
    .md-p { margin: 5px 0; }
    .md-h1, .md-h2, .md-h3, .md-h4 {
      font-weight: 600;
      color: var(--fg);
      margin: 10px 0 4px;
      line-height: 1.35;
    }
    .md-h1 { font-size: 15px; border-bottom: 1px solid var(--border); padding-bottom: 3px; }
    .md-h2 { font-size: 14px; }
    .md-h3 { font-size: 13px; }
    .md-h4 { font-size: 12.5px; color: var(--muted); }
    .md-list { margin: 5px 0; padding-left: 18px; }
    .md-list li { margin: 2px 0; }
    .md-quote {
      margin: 6px 0;
      padding: 3px 9px;
      border-left: 2px solid var(--vscode-focusBorder, var(--muted));
      color: var(--muted);
      background: var(--vscode-textBlockQuote-background, rgba(128, 128, 128, 0.08));
      border-radius: 0 3px 3px 0;
    }
    .md-hr { border: none; border-top: 1px solid var(--border); margin: 8px 0; }
    .md-link { color: var(--link); text-decoration: none; }
    .md-link:hover { text-decoration: underline; }
    .md-table-wrap { overflow-x: auto; margin: 6px 0; }
    .md-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    .md-table th, .md-table td {
      border: 1px solid var(--border);
      padding: 4px 7px;
    }
    .md-table th {
      background: var(--vscode-editorWidget-background, rgba(128, 128, 128, 0.12));
      font-weight: 600;
    }
    .md-code-block {
      margin: 6px 0;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--vscode-textCodeBlock-background, rgba(0, 0, 0, 0.25));
      overflow: hidden;
    }
    .md-code-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 3px 8px;
      border-bottom: 1px solid var(--border);
      background: var(--vscode-editorWidget-background, rgba(128, 128, 128, 0.1));
      font-family: var(--mono);
      font-size: 10.5px;
      color: var(--muted);
    }
    .md-copy-btn {
      border: 1px solid var(--border);
      background: transparent;
      color: var(--muted);
      font-family: var(--font);
      font-size: 10.5px;
      padding: 1px 6px;
      border-radius: 3px;
      cursor: pointer;
    }
    .md-copy-btn:hover { color: var(--fg); border-color: var(--focus); background: var(--hover); }
    .md-code-block pre {
      margin: 0;
      border: none;
      border-radius: 0;
      background: transparent;
      padding: 7px 9px;
    }
    .math-block {
      margin: 7px 0;
      padding: 7px 10px;
      border-radius: 4px;
      background: var(--vscode-editorWidget-background, rgba(128, 128, 128, 0.08));
      text-align: center;
      overflow-x: auto;
      font-family: Georgia, "Times New Roman", serif;
      font-size: 13.5px;
      line-height: 1.6;
    }
    .math-inline {
      font-family: Georgia, "Times New Roman", serif;
      font-size: 13px;
      padding: 0 1px;
    }
    .math-frac {
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      vertical-align: middle;
      margin: 0 2px;
      line-height: 1.15;
    }
    .math-num { border-bottom: 1px solid currentColor; padding: 0 3px 1px; font-size: 0.88em; }
    .math-den { padding: 1px 3px 0; font-size: 0.88em; }
    .math-sqrt { display: inline-flex; align-items: baseline; }
    .math-rad { font-size: 1.05em; margin-right: 1px; }
    .math-radicand { border-top: 1px solid currentColor; padding: 0 2px; }
    .math-root-idx { font-size: 0.7em; margin-right: -2px; }
    .math-rm, .math-op { font-style: normal; font-family: var(--font); font-size: 0.92em; }
    .math-op { margin: 0 2px; }
    .math-bf { font-weight: 700; font-style: normal; }
    .math-cal { font-style: italic; }
    .math-overline { text-decoration: overline; }
    .math-underline { text-decoration: underline; }
    .math-aligned { display: inline-table; vertical-align: middle; text-align: left; }
    .math-align-row { display: table-row; }
    .math-align-cell { display: table-cell; padding: 1px 4px; }
    .math-matrix { display: inline-flex; align-items: stretch; vertical-align: middle; margin: 0 2px; padding: 1px 5px; }
    .math-matrix-p { border-left: 1.5px solid currentColor; border-right: 1.5px solid currentColor; border-radius: 6px; }
    .math-matrix-b { border-left: 1.5px solid currentColor; border-right: 1.5px solid currentColor; }
    .math-matrix-v { border-left: 1px solid currentColor; border-right: 1px solid currentColor; }
    .math-matrix-cases { border-left: 2px solid currentColor; border-radius: 4px 0 0 4px; padding-left: 7px; }
    .math-mat-body { display: inline-table; border-collapse: collapse; }
    .math-mat-row { display: table-row; }
    .math-mat-cell { display: table-cell; padding: 1px 5px; text-align: center; }

    /* 底部思考强度选择器 */
    .thinking-select {
      height: 20px;
      padding: 0 6px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--muted);
      font-family: var(--font);
      font-size: 11px;
      cursor: pointer;
      outline: none;
      flex-shrink: 0;
    }
    .thinking-select:hover, .thinking-select:focus {
      color: var(--fg);
      border-color: var(--focus);
      background: var(--hover);
    }
    .thinking-select option {
      background: var(--surface);
      color: var(--fg);
    }
    .thinking-select:disabled { opacity: 0.45; cursor: not-allowed; }
    .ptr-chip { border-color: var(--border); background: transparent; color: var(--muted); }
    .ptr-chip:hover { background: var(--hover); color: var(--fg); }
    .pointer-preview { border-color: var(--border); margin: 0 12px 8px; }
    .empty-state { gap: 12px; padding: 16px 4px; }
    .empty-sub { font-size: 12px; }
    .starter-list { gap: 2px; }
    .starter-btn { border: none; background: transparent; padding: 6px 8px; }
    .starter-btn:hover { background: var(--hover); }
    .composer-dock { padding: 8px 12px 10px; border-top: none; }
    .composer-meta-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-top: 5px;
      min-width: 0;
    }
    .model-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      max-width: 100%;
      height: 20px;
      padding: 0 7px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--vscode-badge-background, transparent);
      background: transparent;
      color: var(--muted);
      font-family: var(--mono);
      font-size: 11px;
      cursor: pointer;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      transition: color 0.12s, border-color 0.12s, background 0.12s;
    }
    .model-chip:hover {
      color: var(--fg);
      border-color: var(--focus);
      background: var(--hover);
    }
    .model-chip:focus-visible {
      outline: 1px solid var(--focus);
      outline-offset: 1px;
    }
    .model-chip-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .pill-btn { border-color: transparent; }

    /* ---------- 顶部行为甘特图（DSH Trajectory timing overview 风格） ---------- */
    .gantt-panel { flex-shrink: 0; padding: 4px 12px 8px; border-bottom: 1px solid var(--border); display: none; }
    .gantt-head { display: flex; align-items: center; gap: 8px; height: 20px; min-width: 0; }
    .gantt-toggle {
      display: inline-flex; align-items: center; gap: 4px; padding: 0; border: none; background: transparent;
      color: var(--muted); font-family: var(--font); font-size: 11px; letter-spacing: 0.04em; cursor: pointer; flex-shrink: 0;
    }
    .gantt-toggle:hover { color: var(--fg); }
    .gantt-toggle:focus-visible { outline: 1px solid var(--focus); outline-offset: 1px; }
    .gantt-toggle svg { width: 10px; height: 10px; transition: transform 0.12s; }
    .gantt-panel.collapsed .gantt-toggle svg { transform: rotate(-90deg); }
    .gantt-panel.collapsed { padding-bottom: 4px; }
    .gantt-summary { margin-left: auto; min-width: 0; font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .gantt-mode-seg { display: inline-flex; align-items: center; border: 1px solid var(--border); border-radius: 3px; overflow: hidden; flex-shrink: 0; }
    .gantt-mode-btn { border: none; background: transparent; color: var(--muted); font: inherit; font-size: 10px; padding: 1px 6px; cursor: pointer; line-height: 1.4; }
    .gantt-mode-btn:hover { color: var(--fg); background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.12)); }
    .gantt-mode-btn.active { background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.22)); color: var(--fg); font-weight: 600; }
    .gantt-mode-btn:focus-visible { outline: 1px solid var(--focus); outline-offset: -1px; }
    .gantt-body { position: relative; margin-top: 2px; }
    .gantt-panel.collapsed .gantt-body { display: none; }
    .gantt-svg { display: block; width: 100%; overflow: visible; }
    .gantt-svg .g-track-label { fill: var(--vscode-descriptionForeground, #999999); font-size: 9.5px; font-family: var(--font); }
    .gantt-svg .g-row { fill: var(--vscode-editorWidget-background, rgba(128, 128, 128, 0.08)); }
    .gantt-svg .g-bar { opacity: 0.85; }
    .gantt-svg .g-bar.mappable { cursor: pointer; }
    .gantt-svg .g-bar:hover, .gantt-svg .g-bar.active { opacity: 1; stroke: var(--vscode-focusBorder, #007fd4); stroke-width: 1; }
    .gantt-svg .g-bar.reasoning { fill: var(--vscode-charts-blue, #3794ff); }
    .gantt-svg .g-bar.tool { fill: var(--vscode-charts-orange, #d18616); }
    .gantt-svg .g-bar.context { fill: var(--vscode-charts-purple, #b180d7); }
    .gantt-svg .g-turn { stroke: var(--vscode-descriptionForeground, #999999); stroke-width: 1; stroke-dasharray: 2 2; opacity: 0.55; }
    .gantt-svg .g-gap { stroke: var(--vscode-descriptionForeground, #999999); stroke-width: 1; stroke-dasharray: 1.5 2.5; opacity: 0.4; }
    .gantt-svg .g-live { fill: var(--vscode-charts-green, #89d185); }
    .gantt-empty { font-size: 11px; color: var(--muted); padding: 2px 0 0; }
    .gantt-tip {
      position: absolute; top: -2px; transform: translateY(-100%); z-index: 5; display: none; pointer-events: none;
      max-width: 240px; padding: 3px 6px; border-radius: 3px; font-size: 11px; line-height: 1.4; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      background: var(--vscode-editorHoverWidget-background, #252526); color: var(--vscode-editorHoverWidget-foreground, var(--fg));
      border: 1px solid var(--vscode-editorHoverWidget-border, var(--border));
    }
    .msg-flash { outline: 1px solid var(--focus); outline-offset: 2px; border-radius: 4px; }

    /* ---------- 结构化输入：token 高亮叠加层与候选弹层 ---------- */
    .composer-dock { position: relative; }
    .composer-input-wrap { position: relative; flex: 1; min-width: 0; }
    .composer-highlight {
      position: absolute; inset: 0; z-index: 0; pointer-events: none; overflow: hidden;
      padding: 8px 10px; font-family: var(--font); font-size: 12.5px; line-height: 1.45;
      white-space: pre-wrap; word-wrap: break-word; overflow-wrap: break-word; color: transparent;
    }
    .composer-input-wrap .composer-textarea { position: relative; z-index: 1; background: transparent; display: block; }
    .composer-highlight .tok { border-radius: 3px; background: var(--vscode-editor-wordHighlightStrongBackground, rgba(0, 73, 114, 0.72)); }
    .composer-highlight .tok-command { background: var(--vscode-editor-selectionHighlightBackground, rgba(173, 214, 255, 0.25)); }
    .composer-highlight .tok-skill { background: var(--vscode-editor-findMatchHighlightBackground, rgba(234, 92, 0, 0.33)); }
    .composer-popup {
      position: absolute; left: 12px; right: 12px; bottom: calc(100% - 4px); z-index: 20; display: none;
      max-height: 240px; overflow-y: auto; padding: 4px 0; border-radius: 6px;
      background: var(--vscode-editorSuggestWidget-background, var(--vscode-editorWidget-background, #252526));
      border: 1px solid var(--vscode-editorSuggestWidget-border, var(--border));
      box-shadow: 0 4px 12px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.36));
    }
    .cp-group { padding: 4px 8px 2px; font-size: 11px; letter-spacing: 0.04em; color: var(--muted); }
    .cp-item { display: flex; align-items: baseline; gap: 8px; padding: 3px 8px; cursor: pointer; min-width: 0; }
    .cp-item.active { background: var(--vscode-editorSuggestWidget-selectedBackground, var(--vscode-list-activeSelectionBackground, #04395e)); color: var(--vscode-editorSuggestWidget-selectedForeground, var(--vscode-list-activeSelectionForeground, var(--fg))); }
    .cp-item.disabled { cursor: default; color: var(--muted); }
    .cp-label { flex-shrink: 0; max-width: 60%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--mono); font-size: 12px; }
    .cp-detail { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; color: var(--muted); }
    .cp-item.active .cp-detail { color: inherit; opacity: 0.8; }
    .cleared-bar { align-self: center; border: none; background: transparent; color: var(--muted); font-family: var(--font); font-size: 11px; cursor: pointer; padding: 2px 6px; }
    .cleared-bar:hover { color: var(--fg); }
    .chat-active-tabs {
      display: none;
      align-items: center;
      gap: 2px;
      padding: 4px 8px 0;
      border-bottom: 1px solid var(--border);
      background: var(--vscode-sideBar-background, transparent);
      overflow-x: auto;
      scrollbar-width: none;
      flex-shrink: 0;
    }
    .chat-active-tabs::-webkit-scrollbar { display: none; }
    .chat-active-tab {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      max-width: 150px;
      height: 24px;
      padding: 0 6px 0 8px;
      border: 1px solid transparent;
      border-bottom: 2px solid transparent;
      border-radius: 4px 4px 0 0;
      background: transparent;
      color: var(--muted);
      font-family: var(--font);
      font-size: 11.5px;
      cursor: pointer;
      flex-shrink: 0;
      white-space: nowrap;
    }
    .chat-active-tab:hover {
      background: var(--vscode-list-hoverBackground, rgba(128, 128, 128, 0.14));
      color: var(--fg);
    }
    .chat-active-tab.active {
      background: var(--vscode-tab-activeBackground, var(--vscode-editor-background, transparent));
      color: var(--vscode-tab-activeForeground, var(--fg));
      border-bottom-color: var(--vscode-focusBorder, #007fd4);
      font-weight: 600;
    }
    .chat-tab-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      flex-shrink: 0;
      background: var(--vscode-testing-iconPassed, #388a34);
    }
    .chat-tab-dot.running {
      background: var(--vscode-progressBar-background, var(--vscode-focusBorder, #007fd4));
    }
    .chat-tab-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .chat-tab-close {
      border: none;
      background: transparent;
      color: inherit;
      font-size: 12px;
      line-height: 1;
      width: 16px;
      height: 16px;
      padding: 0;
      border-radius: 3px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      opacity: 0;
      flex-shrink: 0;
    }
    .chat-active-tab:hover .chat-tab-close,
    .chat-active-tab:focus-within .chat-tab-close,
    .chat-active-tab.active .chat-tab-close {
      opacity: 0.72;
    }
    .chat-tab-close:hover {
      opacity: 1 !important;
      background: var(--vscode-toolbar-hoverBackground, rgba(128, 128, 128, 0.25));
    }
  </style>
</head>
<body>
  <div class="chat-root">
    <!-- 顶部精简头栏：仅保留会话切换器，原生 view/title 承载新建/控制面板/设置等操作 -->
    <div class="top-header">
      <div class="header-row">
        <div class="slot-picker-wrap" id="chatSlotPickerWrap">
          <span class="status-dot IDLE" id="chatSlotStatusDot"></span>
          <select class="slot-select" id="chatSlotSelect" aria-label="切换当前会话 Slot">
            <option value="">暂无会话 Slot</option>
          </select>
        </div>
        <button type="button" class="icon-btn" id="btnRenameActiveSlot" title="重命名会话" aria-label="重命名会话" disabled>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M11.4 2.6a1.4 1.4 0 0 1 2 2L5.6 12.4 2.5 13.5l1.1-3.1 7.8-7.8z"/>
          </svg>
        </button>
      </div>
    </div>

    <!-- 多激活会话标签条：支持同时连接多个激活会话并单独断开（转为静默） -->
    <div class="chat-active-tabs" id="chatActiveTabs" role="tablist" aria-label="已激活会话"></div>

    <!-- 顶部行为甘特图：推理 / 工具 / 上下文三轨 + 轮次分界 -->
    <div class="gantt-panel" id="chatGanttPanel">
      <div class="gantt-head">
        <button class="gantt-toggle" id="btnChatGanttToggle" aria-expanded="true" aria-controls="chatGanttBody" title="折叠或展开行为时间线">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>
          <span>行为</span>
        </button>
        <div class="gantt-mode-seg" id="chatGanttModeSeg" role="group" aria-label="甘特图布局模式">
          <button class="gantt-mode-btn active" id="btnChatGanttModeTime" data-gantt-mode="time" aria-pressed="true" title="按真实起止时间比例排布">按时间长度</button>
          <button class="gantt-mode-btn" id="btnChatGanttModeSteps" data-gantt-mode="steps" aria-pressed="false" title="每步等宽顺序排布，便于检视短工具/思考步骤">按执行步数</button>
        </div>
        <span class="gantt-summary" id="chatGanttSummary"></span>
      </div>
      <div class="gantt-body" id="chatGanttBody">
        <div class="gantt-chart" id="chatGanttChart"></div>
        <div class="gantt-tip" id="chatGanttTip" role="tooltip"></div>
      </div>
    </div>

    <div class="chat-toast" id="chatToast"></div>

    <!-- 离线横幅 -->
    <div class="offline-banner" id="chatOfflineBanner">
      <div class="offline-title">UniEngine Server 离线</div>
      <div class="offline-detail" id="chatOfflineUrl">服务未启动或无法连接</div>
      <div>
        <button class="btn-compact-action" id="btnChatReconnect">重新连接</button>
      </div>
    </div>

    <!-- 中部专注消息流 -->
    <div class="messages-area" id="chatMessageList"></div>

    <!-- Pointer 召回预览区 -->
    <div class="pointer-preview" id="chatPointerPreview">
      <div class="pointer-preview-head">
        <span id="chatPointerPreviewTitle">召回内容</span>
        <button class="pill-btn" id="btnClosePointerPreview">关闭</button>
      </div>
      <div class="pointer-preview-body" id="chatPointerPreviewBody"></div>
    </div>

    <!-- 底部极简复合输入舱：全部操作均通过 / 命令完成 -->
    <div class="composer-dock">
      <div class="composer-popup" id="chatComposerPopup" role="listbox" aria-label="候选"></div>
      <div class="composer-shell" id="chatComposerBox">
        <div class="composer-input-wrap">
          <div class="composer-highlight" id="chatInputHighlight" aria-hidden="true"></div>
          <textarea
            class="composer-textarea"
            id="chatInput"
            rows="2"
            aria-autocomplete="list"
            aria-controls="chatComposerPopup"
            placeholder="输入消息，/ 命令 · @ 引用 · $ 技能"
          ></textarea>
        </div>
        <button class="btn-send" id="btnChatSend" title="发送消息 (Enter)">发送</button>
      </div>
      <div class="composer-meta-bar">
        <button type="button" class="model-chip" id="chatActiveModelChip" title="点击切换当前会话模型 (/model)">
          <span class="model-chip-label" id="chatActiveModelLabel">未选择模型</span>
        </button>
        <select class="thinking-select" id="chatThinkingSelect" aria-label="思考强度" title="调整当前会话的思考强度">
          <option value="off">思考: 关闭</option>
          <option value="low">思考: 低</option>
          <option value="medium" selected>思考: 中</option>
          <option value="high">思考: 高</option>
        </select>
      </div>
    </div>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const CS = (${createComposerSyntax.toString()})();
    const SG = (${createSidebarGantt.toString()})();
    const MM = (${createMarkdownMath.toString()})();

    let sidebarState = {
      online: true,
      serverUrl: '',
      slots: [],
      selectedSlotId: '',
      connectedSlotIds: [],
      selectedSlotDetail: null,
    };
    let lastMetaStateSig = null;
    let lastSelectHtml = null;
    let lastTabsHtml = null;
    let lastMessagesSig = null;
    let lastGanttHtml = null;

    const STARTER_PROMPTS = [
      '总结当前项目架构并列出核心模块',
      '检查最近改动并提出重构建议',
      '帮我规划下一步开发与验证步骤',
    ];

    function escapeHtml(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function renderRichText(text) {
      const escaped = escapeHtml(text);
      const parts = escaped.split(/\`\`\`/);
      for (let i = 0; i < parts.length; i++) {
        if (i % 2 === 1) {
          parts[i] = '<pre><code>' + parts[i].replace(/^\\n/, '') + '</code></pre>';
        } else {
          parts[i] = parts[i].replace(/\`([^\`]+)\`/g, '<code>$1</code>');
        }
      }
      return parts.join('').replace(/\\n/g, '<br/>');
    }

    function relTime(ts) {
      if (!ts) return '';
      const t = new Date(ts).getTime();
      if (isNaN(t)) return '';
      const d = Date.now() - t;
      if (d < 60000) return '刚刚';
      if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
      if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
      return Math.floor(d / 86400000) + ' 天前';
    }

    function fullTime(ts) {
      if (!ts) return '';
      const dt = new Date(ts);
      return isNaN(dt.getTime()) ? '' : dt.toLocaleString();
    }

    function shortPtr(pid) {
      const s = String(pid || '');
      return s.length > 14 ? ('ptr:…' + s.slice(-6)) : s;
    }

    function extractPointerIds(msg) {
      const seen = new Set();
      const out = [];
      if (Array.isArray(msg.pointerIds)) {
        msg.pointerIds.forEach(p => {
          const val = String(p || '').trim();
          if (val && !seen.has(val)) { seen.add(val); out.push(val); }
        });
      }
      const text = String(msg.content || '');
      const re = /ptr:[A-Za-z0-9_-]+/g;
      let m;
      while ((m = re.exec(text)) !== null) {
        if (!seen.has(m[0])) { seen.add(m[0]); out.push(m[0]); }
      }
      return out;
    }

    function orderedSlots() {
      const slots = sidebarState.slots || [];
      const byId = {};
      slots.forEach(item => { byId[item.slot.slotId] = item; });
      const childrenOf = {};
      const roots = [];
      slots.forEach(item => {
        const pid = item.slot.parentSlotId;
        if (pid && byId[pid]) {
          (childrenOf[pid] = childrenOf[pid] || []).push(item);
        } else {
          roots.push(item);
        }
      });
      const out = [];
      const visited = {};
      function visit(item, depth) {
        if (visited[item.slot.slotId]) return;
        visited[item.slot.slotId] = true;
        out.push({ item, depth });
        (childrenOf[item.slot.slotId] || []).forEach(c => visit(c, depth + 1));
      }
      roots.forEach(r => visit(r, 0));
      slots.forEach(s => visit(s, 0));
      return out;
    }

    function showToast(message, isError) {
      const box = document.getElementById('chatToast');
      if (!box) return;
      if (!message) {
        box.style.display = 'none';
        box.innerText = '';
        return;
      }
      box.style.display = 'block';
      box.className = isError ? 'chat-toast error' : 'chat-toast';
      box.innerText = message;
    }

    function renderHeader() {
      const select = document.getElementById('chatSlotSelect');
      const statusDot = document.getElementById('chatSlotStatusDot');
      const pickerWrap = document.getElementById('chatSlotPickerWrap');
      const offlineBanner = document.getElementById('chatOfflineBanner');
      const offlineUrl = document.getElementById('chatOfflineUrl');

      const online = sidebarState.online !== false;
      if (offlineBanner) {
        offlineBanner.style.display = online ? 'none' : 'flex';
      }
      if (offlineUrl) {
        offlineUrl.innerText = sidebarState.serverUrl
          ? ('无法连接 ' + sidebarState.serverUrl)
          : '服务未启动或无法连接';
      }

      const ordered = orderedSlots();
      if (select) {
        let nextSelectHtml = '';
        let nextSelectValue = '';
        if (ordered.length === 0) {
          nextSelectHtml = '<option value="">暂无会话 Slot</option>';
          nextSelectValue = '';
        } else {
          nextSelectHtml = ordered.map(({ item, depth }) => {
            const prefix = depth > 0 ? ('  '.repeat(depth) + '└─ ') : '';
            const st = item.slot.status;
            const label = prefix + item.slot.name + (st && st !== 'IDLE' ? ' · ' + st : '');
            return '<option value="' + escapeHtml(item.slot.slotId) + '">' + escapeHtml(label) + '</option>';
          }).join('');
          nextSelectValue = sidebarState.selectedSlotId || (ordered[0] && ordered[0].item.slot.slotId) || '';
        }
        if (nextSelectHtml !== lastSelectHtml) {
          lastSelectHtml = nextSelectHtml;
          select.innerHTML = nextSelectHtml;
        }
        if (select.value !== nextSelectValue) {
          select.value = nextSelectValue;
        }
      }

      const detail = sidebarState.selectedSlotDetail;
      const slot = detail && detail.slot;
      const ep = detail && detail.activeEpoch;

      if (statusDot) {
        statusDot.className = 'status-dot ' + (online ? (slot ? slot.status : 'IDLE') : 'OFFLINE');
      }

      if (pickerWrap) {
        if (!online) {
          pickerWrap.setAttribute('title', '服务离线');
        } else if (slot && ep) {
          const m = (ep.spec && ep.spec.model) || {};
          const fullModel = (m.provider ? m.provider + '/' : '') + (m.modelId || 'default');
          const presetTag = ep.spec && ep.spec.presetId ? (' · preset:' + ep.spec.presetId) : '';
          pickerWrap.setAttribute('title', fullModel + presetTag + ' · Epoch #' + ep.epochNumber);
        } else {
          pickerWrap.setAttribute('title', '切换会话（输入 /help 查看全部命令）');
        }
      }

      const btnRename = document.getElementById('btnRenameActiveSlot');
      if (btnRename) {
        btnRename.disabled = !online || !sidebarState.selectedSlotId;
      }

      renderActiveTabs();
    }

    function renderActiveTabs() {
      const strip = document.getElementById('chatActiveTabs');
      if (!strip) return;
      const byId = {};
      (sidebarState.slots || []).forEach(it => {
        if (it && it.slot && it.slot.slotId) byId[it.slot.slotId] = it.slot;
      });
      const connected = (Array.isArray(sidebarState.connectedSlotIds) ? sidebarState.connectedSlotIds : [])
        .filter(id => Boolean(byId[id]));
      if (connected.length === 0) {
        if (strip.style.display !== 'none') strip.style.display = 'none';
        if (lastTabsHtml !== '') {
          lastTabsHtml = '';
          strip.innerHTML = '';
        }
        return;
      }
      if (strip.style.display !== 'flex') strip.style.display = 'flex';
      const nextTabsHtml = connected.map(sid => {
        const sl = byId[sid];
        const isFocused = sid === sidebarState.selectedSlotId;
        const isRunning = sl.status === 'RUNNING';
        const dotHtml = isRunning ? '<span class="chat-tab-dot running" title="运行中"></span>' : '';
        return (
          '<div class="chat-active-tab' + (isFocused ? ' active' : '') + '" role="tab" aria-selected="' + (isFocused ? 'true' : 'false') + '" data-activate-tab="' + escapeHtml(sid) + '" title="' + escapeHtml(sl.name) + '">' +
            dotHtml +
            '<span class="chat-tab-name">' + escapeHtml(sl.name) + '</span>' +
            '<button type="button" class="chat-tab-close" data-disconnect-slot="' + escapeHtml(sid) + '" title="断开连接（转为静默）" aria-label="断开连接">×</button>' +
          '</div>'
        );
      }).join('');
      if (nextTabsHtml !== lastTabsHtml) {
        lastTabsHtml = nextTabsHtml;
        strip.innerHTML = nextTabsHtml;
      }
    }

    function renderMessages() {
      const list = document.getElementById('chatMessageList');
      if (!list) return;

      const detail = sidebarState.selectedSlotDetail;
      const ep = detail && detail.activeEpoch;
      const allMessages = (ep && Array.isArray(ep.messages)) ? ep.messages : [];
      const clearMark = sidebarState.selectedSlotId ? clearedMarks[sidebarState.selectedSlotId] : null;
      const hiddenCount = (clearMark && clearMark.epochId === ((ep && ep.epochId) || '') && clearMark.count <= allMessages.length)
        ? clearMark.count
        : 0;
      const messages = allMessages.slice(hiddenCount);
      const hasSlot = Boolean(detail && detail.slot);
      const messagesSig = JSON.stringify({
        slotId: sidebarState.selectedSlotId || '',
        slotName: hasSlot ? detail.slot.name : '',
        epochId: (ep && ep.epochId) || '',
        hiddenCount,
        messages: messages.map(m => ({
          id: m.id || '',
          role: m.role || '',
          step: m.step || '',
          urgency: m.urgency || '',
          aborted: Boolean(m.aborted),
          content: String(m.content || ''),
          pointerIds: Array.isArray(m.pointerIds) ? m.pointerIds : [],
          timestamp: m.timestamp || 0,
        })),
      });
      if (messagesSig === lastMessagesSig) return;
      lastMessagesSig = messagesSig;

      if (hiddenCount > 0 && messages.length === 0) {
        list.innerHTML = '<div class="empty-state"><div><div class="empty-sub">已清屏</div></div>' +
          '<button class="cleared-bar" data-action="show-history">显示较早的 ' + hiddenCount + ' 条消息</button></div>';
        return;
      }

      if (messages.length === 0) {
        const starterButtons = STARTER_PROMPTS.map(p =>
          '<button class="starter-btn" data-starter-prompt="' + escapeHtml(p) + '">' + escapeHtml(p) + '</button>'
        ).join('');
        list.innerHTML =
          '<div class="empty-state">' +
            '<div>' +
              '<div class="empty-title">' + (hasSlot ? escapeHtml(detail.slot.name) : 'UniAgents 对话') + '</div>' +
              '<div class="empty-sub">' + (hasSlot ? '暂无消息' : '选择提示或新建会话开始') +
              '</div>' +
            '</div>' +
            '<div class="starter-list">' + starterButtons + '</div>' +
            (!hasSlot
              ? '<div class="empty-actions"><button class="btn-send" data-action="spawn-root">新建会话</button></div>'
              : '') +
          '</div>';
        return;
      }

      const roleNames = {
        user: '你',
        assistant: 'Agent',
        system: '系统',
        steer: '插队指令',
        exit: '监督信号 EXIT',
        thinking: '思考过程',
        tool: '工具调用',
      };

      const htmlParts = messages.map((m, localIdx) => {
        const anchor = escapeHtml(SG.messageAnchor(m, localIdx + hiddenCount));
        const role = m.role || 'system';
        const ts = relTime(m.timestamp);
        const tsTitle = fullTime(m.timestamp);
        const content = String(m.content || '');
        const ptrs = extractPointerIds(m);
        const ptrHtml = ptrs.length > 0
          ? '<div class="ptr-row">' + ptrs.map(pid =>
              '<button class="ptr-chip" data-pointer-id="' + escapeHtml(pid) + '" title="召回 ' + escapeHtml(pid) + '">' + escapeHtml(shortPtr(pid)) + '</button>'
            ).join('') + '</div>'
          : '';

        if (role === 'thinking') {
          const stepLabel = '思考过程' + (m.step ? ' · ' + m.step : '');
          const lineCount = content ? content.split(/\\n/).length : 0;
          const statsText = content.length + ' 字' + (lineCount > 1 ? (' · ' + lineCount + ' 行') : '');
          return '<details class="step-details msg-thinking-card" data-msg-id="' + anchor + '">' +
            '<summary>' +
              '<span class="thinking-head-left">' +
                '<svg class="thinking-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="7" r="4.5"/><path d="M6.2 12.2h3.6M6.8 14h2.4"/></svg>' +
                '<span>' + escapeHtml(stepLabel) + '</span>' +
                '<span class="thinking-stats">' + escapeHtml(statsText) + '</span>' +
              '</span>' +
              '<span class="thinking-head-right">' +
                '<span class="thinking-cue"></span>' +
                '<span class="msg-time" title="' + escapeHtml(tsTitle) + '">' + escapeHtml(ts) + '</span>' +
              '</span>' +
            '</summary>' +
            '<div class="msg-thinking-body">' + escapeHtml(content) + '</div>' +
            ptrHtml +
          '</details>';
        }

        if (role === 'tool') {
          const stepLabel = '工具步骤' + (m.step ? ' · ' + m.step : '');
          return '<details class="step-details msg-tool-card" data-msg-id="' + anchor + '">' +
            '<summary>' +
              '<span>' + escapeHtml(stepLabel) + '</span>' +
              '<span class="msg-time" title="' + escapeHtml(tsTitle) + '">' + escapeHtml(ts) + '</span>' +
            '</summary>' +
            '<div class="step-details-body">' + escapeHtml(content) + '</div>' +
            ptrHtml +
          '</details>';
        }

        const isHandover = role === 'system' && (content.indexOf('[SeedContext') === 0 || m.step === 'seed');
        const cardClass = 'msg-card ' + (isHandover ? 'handover' : role) + (m.aborted ? ' aborted' : '');
        const label = isHandover ? '上下文交接 (Compact)' : (roleNames[role] || role);
        const tags = [];
        if (m.urgency) tags.push('<span class="msg-tag">' + escapeHtml(m.urgency) + '</span>');
        if (m.aborted) tags.push('<span class="msg-tag">aborted</span>');

        if (role === 'assistant') {
          const extracted = MM.extractThinkingBlocks(content);
          const thinkingHtml = extracted.thinking.map((blk, tIdx) => {
            const lineCount = blk ? blk.split(/\\n/).length : 0;
            const statsText = blk.length + ' 字' + (lineCount > 1 ? (' · ' + lineCount + ' 行') : '');
            const blkLabel = extracted.thinking.length > 1 ? ('思考过程 #' + (tIdx + 1)) : '思考过程';
            return '<details class="step-details msg-thinking-card">' +
              '<summary>' +
                '<span class="thinking-head-left">' +
                  '<svg class="thinking-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="7" r="4.5"/><path d="M6.2 12.2h3.6M6.8 14h2.4"/></svg>' +
                  '<span>' + escapeHtml(blkLabel) + '</span>' +
                  '<span class="thinking-stats">' + escapeHtml(statsText) + '</span>' +
                '</span>' +
                '<span class="thinking-head-right"><span class="thinking-cue"></span></span>' +
              '</summary>' +
              '<div class="msg-thinking-body">' + escapeHtml(blk) + '</div>' +
            '</details>';
          }).join('');
          const formalHtml = extracted.body
            ? '<div class="msg-body md-content">' + MM.renderMarkdownMath(extracted.body) + '</div>'
            : '';
          return '<div class="' + cardClass + '" data-msg-id="' + anchor + '">' +
            '<div class="msg-header">' +
              '<span class="msg-role-group">' +
                '<span class="msg-role-label">' + escapeHtml(label) + '</span>' +
                tags.join('') +
              '</span>' +
              '<span class="msg-time" title="' + escapeHtml(tsTitle) + '">' + escapeHtml(ts) + '</span>' +
            '</div>' +
            thinkingHtml +
            formalHtml +
            ptrHtml +
          '</div>';
        }

        return '<div class="' + cardClass + '" data-msg-id="' + anchor + '">' +
          '<div class="msg-header">' +
            '<span class="msg-role-group">' +
              '<span class="msg-role-label">' + escapeHtml(label) + '</span>' +
              tags.join('') +
            '</span>' +
            '<span class="msg-time" title="' + escapeHtml(tsTitle) + '">' + escapeHtml(ts) + '</span>' +
          '</div>' +
          '<div class="msg-body">' + renderRichText(content) + '</div>' +
          ptrHtml +
        '</div>';
      });

      list.innerHTML = (hiddenCount > 0
        ? '<button class="cleared-bar" data-action="show-history">显示较早的 ' + hiddenCount + ' 条消息</button>'
        : '') + htmlParts.join('');
      renderStreamingBubble(true);
      list.scrollTop = list.scrollHeight;
    }

    const streamingBuffers = Object.create(null);
    let streamingRafId = null;

    function isNearBottom(el) {
      if (!el) return true;
      const sh = typeof el.scrollHeight === 'number' ? el.scrollHeight : 0;
      const st = typeof el.scrollTop === 'number' ? el.scrollTop : 0;
      const ch = typeof el.clientHeight === 'number' ? el.clientHeight : 0;
      if (sh <= ch) return true;
      return (sh - st - ch) < 80;
    }

    function removeElementNode(el) {
      if (!el) return;
      if (typeof el.remove === 'function') {
        el.remove();
      } else if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
        el.parentNode.removeChild(el);
      } else if (el.parentNode && Array.isArray(el.parentNode.children)) {
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
      }
    }

    function renderStreamingBubble(skipAutoScroll) {
      const list = document.getElementById('chatMessageList');
      if (!list) return;
      const slotId = sidebarState.selectedSlotId || '';
      const buf = slotId ? streamingBuffers[slotId] : null;
      const existing = typeof list.querySelector === 'function' ? list.querySelector('.msg-streaming') : null;

      if (!buf || (!buf.thinking && !buf.text)) {
        if (existing) removeElementNode(existing);
        return;
      }

      const shouldScroll = !skipAutoScroll && isNearBottom(list);
      let el = existing;
      if (!el) {
        el = document.createElement('div');
        el.className = 'msg-card assistant msg-streaming';
        el.setAttribute('data-streaming-slot', slotId);
        list.appendChild(el);
      }

      const isThinkingPhase = buf.active && Boolean(buf.thinking) && !buf.text;
      const statusHtml = buf.active
        ? '<span class="msg-streaming-status"><span class="thinking-live-dot" aria-hidden="true"></span>' +
            (isThinkingPhase ? '思考中...' : '输出中...') +
          '</span>'
        : '<span class="msg-streaming-status">正在同步...</span>';

      let thinkingHtml = '';
      if (buf.thinking) {
        const tLines = buf.thinking.split(/\\n/).length;
        const tStats = buf.thinking.length + ' 字' + (tLines > 1 ? (' · ' + tLines + ' 行') : '');
        const tLabel = isThinkingPhase ? '思考中...' : '思考过程';
        const openAttr = buf.active && !buf.text ? ' open' : '';
        thinkingHtml =
          '<details class="step-details msg-thinking-card"' + openAttr + '>' +
            '<summary>' +
              '<span class="thinking-head-left">' +
                '<svg class="thinking-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="7" r="4.5"/><path d="M6.2 12.2h3.6M6.8 14h2.4"/></svg>' +
                '<span>' + escapeHtml(tLabel) + '</span>' +
                '<span class="thinking-stats">' + escapeHtml(tStats) + '</span>' +
              '</span>' +
              '<span class="thinking-head-right"><span class="thinking-cue"></span></span>' +
            '</summary>' +
            '<div class="msg-thinking-body">' + escapeHtml(buf.thinking) + '</div>' +
          '</details>';
      }

      const caretHtml = buf.active ? '<span class="msg-streaming-caret" aria-hidden="true"></span>' : '';
      const bodyHtml = buf.text
        ? '<div class="msg-body md-content msg-streaming-body">' + MM.renderMarkdownMath(buf.text) + caretHtml + '</div>'
        : (buf.active ? '<div class="msg-body msg-streaming-body">' + caretHtml + '</div>' : '');

      el.innerHTML =
        '<div class="msg-header">' +
          '<span class="msg-role-group">' +
            '<span class="msg-role-label">Agent</span>' +
            statusHtml +
          '</span>' +
        '</div>' +
        thinkingHtml +
        bodyHtml;

      if (shouldScroll) {
        list.scrollTop = list.scrollHeight;
      }
    }

    function scheduleStreamingRender() {
      if (typeof requestAnimationFrame === 'function') {
        if (streamingRafId !== null) return;
        streamingRafId = requestAnimationFrame(() => {
          streamingRafId = null;
          renderStreamingBubble(false);
        });
      } else {
        renderStreamingBubble(false);
      }
    }

    function handleStreamDelta(msg) {
      const slotId = typeof msg.slotId === 'string' ? msg.slotId : '';
      if (!slotId) return;
      const epochId = typeof msg.epochId === 'string' ? msg.epochId : '';
      const kind = msg.kind === 'thinking' ? 'thinking' : 'text';
      const delta = typeof msg.delta === 'string' ? msg.delta : '';
      const done = msg.done === true;

      let buf = streamingBuffers[slotId];
      if (!buf || (buf.done && !done) || (epochId && buf.epochId && buf.epochId !== epochId)) {
        buf = { epochId, thinking: '', text: '', active: !done, done };
        streamingBuffers[slotId] = buf;
      }
      if (epochId && !buf.epochId) buf.epochId = epochId;
      if (delta) {
        if (kind === 'thinking') buf.thinking += delta;
        else buf.text += delta;
        buf.active = true;
        buf.done = false;
      }
      if (done) {
        buf.active = false;
        buf.done = true;
        if (!buf.thinking && !buf.text) {
          delete streamingBuffers[slotId];
        }
      }
      if (slotId === sidebarState.selectedSlotId) {
        scheduleStreamingRender();
      }
    }

    function renderComposer() {
      const slot = sidebarState.selectedSlotDetail && sidebarState.selectedSlotDetail.slot;
      const status = slot ? slot.status : 'IDLE';
      const isRunning = status === 'RUNNING' || status === 'STOPPING' || status === 'TRANSITIONING';
      const isBlocked = !sidebarState.online || status === 'TERMINATED';

      const composerBox = document.getElementById('chatComposerBox');
      if (composerBox && composerBox.classList) {
        if (isRunning && sidebarState.online) composerBox.classList.add('is-running');
        else composerBox.classList.remove('is-running');
      }

      const btnSend = document.getElementById('btnChatSend');
      const input = document.getElementById('chatInput');
      const modelChip = document.getElementById('chatActiveModelChip');
      const modelLabel = document.getElementById('chatActiveModelLabel');

      if (btnSend) {
        btnSend.disabled = isBlocked;
        btnSend.innerText = isRunning ? '插队' : '发送';
      }
      if (input) {
        input.disabled = isBlocked;
        input.placeholder = !sidebarState.online
          ? '服务离线'
          : isRunning
            ? '运行中，可插队发送或 /stop 停止'
            : '输入消息，/ 命令 · @ 引用 · $ 技能';
      }
      if (modelChip && modelLabel) {
        const ep = sidebarState.selectedSlotDetail && sidebarState.selectedSlotDetail.activeEpoch;
        const m = ep && ep.spec && ep.spec.model;
        const activeModel =
          (m && (m.provider || m.modelId))
            ? ((m.provider ? m.provider + '/' : '') + (m.modelId || ''))
            : (composerCatalog.defaultModel || '');
        modelLabel.innerText = activeModel || '选择模型';
        modelChip.setAttribute(
          'title',
          activeModel
            ? ('当前模型：' + activeModel + '（点击触发 /model 切换）')
            : '点击触发 /model 选择模型'
        );
      }
      const thinkingSelect = document.getElementById('chatThinkingSelect');
      if (thinkingSelect) {
        const ep = sidebarState.selectedSlotDetail && sidebarState.selectedSlotDetail.activeEpoch;
        const rawThinking = ep && ep.spec && ep.spec.model && ep.spec.model.thinking;
        const validLevels = ['off', 'low', 'medium', 'high'];
        const normalized = validLevels.indexOf(String(rawThinking || '')) >= 0
          ? String(rawThinking)
          : (validLevels.indexOf(String(composerCatalog.defaultThinking || '')) >= 0
              ? String(composerCatalog.defaultThinking)
              : 'medium');
        if (thinkingSelect.value !== normalized) {
          thinkingSelect.value = normalized;
        }
        thinkingSelect.disabled = isBlocked;
      }
    }

    function renderAll() {
      renderHeader();
      renderGantt();
      renderMessages();
      renderComposer();
    }

    function autoResizeInput() {
      const input = document.getElementById('chatInput');
      if (!input || !input.style) return;
      input.style.height = 'auto';
      const h = Math.min(160, Math.max(44, input.scrollHeight || 44));
      input.style.height = h + 'px';
    }

    function extractMessageReferences(content) {
      return CS.buildReferences(CS.extractTokens(content, { knownSkills: skillNames() })).map(r => {
        if (r.kind !== 'agent') return r;
        const sid = slotIdForAgentName(r.value);
        return sid ? { kind: r.kind, value: r.value, slotId: sid } : r;
      });
    }

    function deliverWithUrgency(content, urgency) {
      const references = extractMessageReferences(content);
      const payload = sidebarState.selectedSlotId
        ? { command: 'metaDeliver', slotId: sidebarState.selectedSlotId, content, urgency }
        : { command: 'chatStarterPrompt', content, urgency };
      if (references.length > 0) payload.references = references;
      vscode.postMessage(payload);
    }

    function sendCurrentInput() {
      if (!sidebarState.online) return;
      const input = document.getElementById('chatInput');
      const content = (input && input.value ? input.value : '').trim();
      if (!content) return;
      closePopup();
      const slash = CS.parseSlashCommand(content);
      if (slash && slash.known) {
        if (runSlashCommand(slash)) {
          input.value = '';
          autoResizeInput();
          updateHighlight();
        }
        return;
      }
      deliverWithUrgency(content, 'step');
      input.value = '';
      autoResizeInput();
      updateHighlight();
    }

    function renderPointerPreview(pointerId, result) {
      const box = document.getElementById('chatPointerPreview');
      const title = document.getElementById('chatPointerPreviewTitle');
      const body = document.getElementById('chatPointerPreviewBody');
      if (!box || !body) return;
      const members = (result && result.members) || [];
      if (title) {
        title.innerText = '召回 ' + shortPtr(pointerId) + ' · ' + members.length + ' 条';
        title.setAttribute('title', pointerId);
      }
      const lines = members.map((m, idx) => {
        const p = (m.node && m.node.props) || {};
        return (idx + 1) + '. [' + (p.role || 'msg') + '] ' + (p.content || (m.node && m.node.label) || '');
      });
      body.innerText = lines.length > 0 ? lines.join('\\n') : '该指针下暂无折叠明细。';
      box.style.display = 'block';
    }

    // ---------- 本地持久化 UI 状态（甘特折叠、甘特模式、清屏标记） ----------
    const persistedUi = (vscode.getState && vscode.getState()) || {};
    let ganttCollapsed = Boolean(persistedUi.ganttCollapsed);
    let ganttMode = persistedUi.ganttMode === 'steps' ? 'steps' : 'time';
    let clearedMarks = (persistedUi.clearedMarks && typeof persistedUi.clearedMarks === 'object') ? persistedUi.clearedMarks : {};
    function saveUiState() {
      if (vscode.setState) vscode.setState({ ganttCollapsed, ganttMode, clearedMarks });
    }

    // ---------- 顶部行为甘特图 ----------
    let telemetrySessions = [];
    let ganttLayout = null;

    function hhmmss(ts) {
      const d = new Date(ts);
      if (isNaN(d.getTime())) return '';
      const p = (n) => (n < 10 ? '0' : '') + n;
      return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    }

    function ganttTipText(kind, item) {
      if (!item) return '';
      if (kind === 'live') return item.label + ' · 开始于 ' + hhmmss(item.startMs);
      const parts = [];
      if (ganttMode === 'steps' && typeof item.stepNumber === 'number') parts.push('#' + item.stepNumber);
      parts.push(item.label);
      const dur = SG.formatDuration(item.durationMs);
      if (dur) parts.push(dur);
      if (typeof item.tokens === 'number') parts.push(item.tokens + ' tokens');
      return parts.filter(Boolean).join(' · ');
    }

    function syncGanttModeButtons() {
      const timeBtn = document.getElementById('btnChatGanttModeTime');
      const stepsBtn = document.getElementById('btnChatGanttModeSteps');
      if (timeBtn) {
        timeBtn.className = 'gantt-mode-btn' + (ganttMode === 'time' ? ' active' : '');
        timeBtn.setAttribute('aria-pressed', ganttMode === 'time' ? 'true' : 'false');
      }
      if (stepsBtn) {
        stepsBtn.className = 'gantt-mode-btn' + (ganttMode === 'steps' ? ' active' : '');
        stepsBtn.setAttribute('aria-pressed', ganttMode === 'steps' ? 'true' : 'false');
      }
    }

    function renderGantt() {
      const panel = document.getElementById('chatGanttPanel');
      const chart = document.getElementById('chatGanttChart');
      const summary = document.getElementById('chatGanttSummary');
      const toggle = document.getElementById('btnChatGanttToggle');
      if (!panel || !chart) return;
      syncGanttModeButtons();
      const detail = sidebarState.selectedSlotDetail;
      const slot = detail && detail.slot;
      const ep = detail && detail.activeEpoch;
      if (!slot || sidebarState.online === false) {
        panel.style.display = 'none';
        ganttLayout = null;
        lastGanttHtml = null;
        return;
      }
      panel.style.display = 'block';
      panel.className = 'gantt-panel' + (ganttCollapsed ? ' collapsed' : '');
      if (toggle) toggle.setAttribute('aria-expanded', ganttCollapsed ? 'false' : 'true');

      const messages = (ep && Array.isArray(ep.messages)) ? ep.messages : [];
      const model = SG.buildModel({ sessions: telemetrySessions, slot, messages });
      const width = (chart.clientWidth && chart.clientWidth > 0) ? chart.clientWidth : 280;
      const lay = SG.layoutGantt(model, { width, mode: ganttMode });
      ganttLayout = lay;

      if (summary) {
        if (model.source === 'none') {
          summary.innerText = '暂无记录';
        } else {
          const bits = [lay.bars.length + ' 段', SG.formatDuration(lay.spanMs)];
          if (model.inflight.length > 0) bits.push('运行中');
          summary.innerText = bits.join(' · ');
        }
        summary.setAttribute('title', model.source === 'telemetry' ? '来源：遥测跨度' : '来源：消息时间戳');
      }
      if (ganttCollapsed) return;
      if (model.source === 'none') {
        const emptyGanttHtml = '<div class="gantt-empty">发送消息后显示行为时间线</div>';
        if (emptyGanttHtml !== lastGanttHtml) {
          lastGanttHtml = emptyGanttHtml;
          chart.innerHTML = emptyGanttHtml;
        }
        return;
      }

      const parts = [];
      parts.push('<svg class="gantt-svg" viewBox="0 0 ' + lay.width + ' ' + lay.height + '" width="' + lay.width + '" height="' + lay.height + '" role="img" aria-label="行为甘特图">');
      lay.tracks.forEach(t => {
        parts.push('<rect class="g-row" x="' + lay.plotX + '" y="' + t.y + '" width="' + lay.plotW + '" height="' + t.h + '" rx="2"/>');
        parts.push('<text class="g-track-label" x="0" y="' + (t.y + t.h - 2) + '">' + escapeHtml(t.label) + '</text>');
      });
      lay.turnLines.forEach(t => {
        const x = t.x.toFixed(1);
        parts.push('<line class="g-turn" x1="' + x + '" x2="' + x + '" y1="0" y2="' + lay.height + '"/>');
      });
      if (Array.isArray(lay.gapDividers)) {
        lay.gapDividers.forEach(g => {
          const x = g.x.toFixed(1);
          parts.push('<line class="g-gap" x1="' + x + '" x2="' + x + '" y1="0" y2="' + lay.height + '"/>');
        });
      }
      lay.bars.forEach(b => {
        parts.push('<rect class="g-bar ' + b.track + (b.msgId ? ' mappable' : '') + '" data-gantt-bar="' + b.index + '"' +
          (b.msgId ? ' data-gantt-msg="' + escapeHtml(b.msgId) + '"' : '') +
          ' x="' + b.x.toFixed(1) + '" y="' + b.y + '" width="' + b.w.toFixed(1) + '" height="' + b.h + '" rx="1.5"' +
          ' aria-label="' + escapeHtml(ganttTipText('bar', b)) + '"/>');
      });
      lay.markers.forEach(m => {
        parts.push('<rect class="g-live" data-gantt-live="' + m.index + '" x="' + (m.x - 1).toFixed(1) + '" y="' + (m.y - 1) + '" width="2" height="' + (m.h + 2) + '" aria-label="' + escapeHtml(ganttTipText('live', m)) + '"/>');
        parts.push('<circle class="g-live" data-gantt-live="' + m.index + '" cx="' + m.x.toFixed(1) + '" cy="' + (m.y + m.h / 2) + '" r="3"/>');
      });
      parts.push('</svg>');
      const nextGanttHtml = parts.join('');
      if (nextGanttHtml !== lastGanttHtml) {
        lastGanttHtml = nextGanttHtml;
        chart.innerHTML = nextGanttHtml;
      }
    }

    function hideGanttTip() {
      const tip = document.getElementById('chatGanttTip');
      if (tip) tip.style.display = 'none';
    }

    function showGanttTip(target) {
      const tip = document.getElementById('chatGanttTip');
      if (!tip || !ganttLayout || !target) return;
      const barIdx = target.getAttribute('data-gantt-bar');
      const liveIdx = target.getAttribute('data-gantt-live');
      let text = '';
      let x = 0;
      if (barIdx !== null) {
        const b = ganttLayout.bars[Number(barIdx)];
        if (!b) return;
        text = ganttTipText('bar', b);
        x = b.x + b.w / 2;
      } else if (liveIdx !== null) {
        const m = ganttLayout.markers[Number(liveIdx)];
        if (!m) return;
        text = ganttTipText('live', m);
        x = m.x;
      } else {
        return;
      }
      tip.innerText = text;
      tip.style.display = 'block';
      const pct = Math.max(0, Math.min(100, (x / ganttLayout.width) * 100));
      tip.style.left = pct > 60 ? 'auto' : (pct + '%');
      tip.style.right = pct > 60 ? ((100 - pct) + '%') : 'auto';
    }

    function scrollToMessage(msgId) {
      const list = document.getElementById('chatMessageList');
      if (!list || !msgId) return false;
      let el = list.querySelector('[data-msg-id="' + String(msgId).replace(/"/g, '') + '"]');
      if (!el) {
        const slotId = sidebarState.selectedSlotId;
        if (slotId && clearedMarks[slotId]) {
          delete clearedMarks[slotId];
          saveUiState();
          renderMessages();
          el = list.querySelector('[data-msg-id="' + String(msgId).replace(/"/g, '') + '"]');
        }
      }
      if (!el) return false;
      if (el.tagName === 'DETAILS') el.open = true;
      if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      if (el.classList) {
        el.classList.add('msg-flash');
        if (typeof setTimeout === 'function') setTimeout(() => el.classList.remove('msg-flash'), 1200);
      }
      return true;
    }

    // ---------- 结构化输入：/ 命令、@ 引用、$ 技能 ----------
    let composerCatalog = { loaded: false, pending: false, skills: [], presets: [], defaultPresetId: null, modelProfiles: [], activeProfileId: null, defaultModel: null, defaultThinking: 'medium' };
    let fileResults = { query: null, items: [], pending: false };
    let fileReqSeq = 0;
    let popupState = { open: false, match: null, flat: [], index: -1, dismissedKey: '' };

    function skillNames() {
      return (composerCatalog.skills || []).map(s => s.name);
    }

    function getCaret(input) {
      return (input && typeof input.selectionStart === 'number') ? input.selectionStart : String((input && input.value) || '').length;
    }

    function setCaret(input, pos) {
      if (input && typeof input.setSelectionRange === 'function') {
        try { input.setSelectionRange(pos, pos); } catch (e) { /* 忽略 */ }
      }
    }

    function updateHighlight() {
      const input = document.getElementById('chatInput');
      const hl = document.getElementById('chatInputHighlight');
      if (!input || !hl) return;
      const segs = CS.segmentForHighlight(input.value || '', { knownSkills: skillNames() });
      hl.innerHTML = segs.map(sg => sg.kind
        ? '<span class="tok tok-' + sg.kind + '">' + escapeHtml(sg.text) + '</span>'
        : escapeHtml(sg.text)).join('') + ' ';
      hl.scrollTop = input.scrollTop || 0;
    }

    function requestCatalog(force) {
      if (composerCatalog.pending && !force) return;
      composerCatalog.pending = true;
      vscode.postMessage({ command: 'composerCatalog', force: Boolean(force) });
    }

    function requestFiles(query) {
      if (fileResults.query === query && !fileResults.pending) return;
      fileReqSeq += 1;
      fileResults = { query, items: [], pending: true };
      vscode.postMessage({ command: 'composerFiles', requestId: fileReqSeq, query });
    }

    function placeholderItem(text) {
      return { label: text, detail: '', disabled: true };
    }

    function buildCandidateGroups(match) {
      const groups = [];
      const q = match.query || '';
      if (match.mode === 'command') {
        const items = CS.rankCandidates(q, CS.BUILTIN_COMMANDS, { keys: ['name'] }).map(c => ({
          label: '/' + c.name,
          detail: (c.args ? c.args + '  ' : '') + c.description,
          insert: '/' + c.name,
          keepOpen: Boolean(c.takesArgs),
          requireArg: Boolean(c.args && c.args.indexOf('<') === 0),
        }));
        if (items.length) groups.push({ label: '命令', items });
      } else if (match.mode === 'preset') {
        const items = CS.rankCandidates(q, composerCatalog.presets || [], { keys: ['id', 'name'] }).map(p => ({
          label: p.name || p.id,
          detail: (p.id === composerCatalog.defaultPresetId ? '默认 · ' : '') + (p.description || (p.name && p.name !== p.id ? p.id : '')),
          insert: CS.quoteIfNeeded(p.id),
        }));
        groups.push({ label: '预设', items: items.length ? items : [placeholderItem(composerCatalog.loaded ? '暂无可用预设' : '加载中')] });
      } else if (match.mode === 'model') {
        const ep = sidebarState.selectedSlotDetail && sidebarState.selectedSlotDetail.activeEpoch;
        const curM = ep && ep.spec && ep.spec.model;
        const curFull = curM && (curM.provider || curM.modelId)
          ? ((curM.provider ? curM.provider + '/' : '') + (curM.modelId || ''))
          : '';
        const items = CS.rankCandidates(q, composerCatalog.modelProfiles || [], { keys: ['id', 'name', 'provider', 'model'], limit: 40 }).map(p => {
          const full = (p.provider ? p.provider + '/' : '') + (p.model || '');
          const isCurrent = (curFull && (full === curFull || p.id === curFull)) ||
            (!curFull && p.id === composerCatalog.activeProfileId);
          const tags = [];
          if (isCurrent) tags.push('当前');
          if (p.configured) tags.push('[已配置]');
          const prefix = tags.length ? tags.join(' ') + ' · ' : '';
          return {
            label: p.name || p.id,
            detail: prefix + full,
            insert: CS.quoteIfNeeded(p.id),
          };
        });
        groups.push({ label: 'DSH 模型', items: items.length ? items : [placeholderItem(composerCatalog.loaded ? '暂无可用模型' : '加载中')] });
      } else if (match.mode === 'compact') {
        const items = CS.rankCandidates(q, CS.COMPACT_STRATEGIES, { keys: ['id', 'description'] }).map(s => ({
          label: s.label,
          detail: s.description,
          insert: s.id,
        }));
        if (items.length) groups.push({ label: '压缩策略', items });
      } else if (match.mode === 'stop') {
        const items = CS.rankCandidates(q, CS.STOP_URGENCIES, { keys: ['id', 'description'] }).map(u => ({
          label: u.label,
          detail: u.description,
          insert: u.id,
        }));
        if (items.length) groups.push({ label: '停止紧急度', items });
      } else if (match.mode === 'slot') {
        const slots = (sidebarState.slots || []).map(it => it.slot).filter(Boolean);
        const items = CS.rankCandidates(q, slots, { keys: ['name', 'slotId'], limit: 30 }).map(sl => ({
          label: sl.name || sl.slotId,
          detail: sl.status || '',
          insert: CS.quoteIfNeeded(sl.name || sl.slotId),
        }));
        groups.push({ label: '会话', items: items.length ? items : [placeholderItem('暂无会话')] });
      } else if (match.mode === 'new-arg') {
        const presetItems = (composerCatalog.presets || []).slice(0, 12).map(p => ({
          label: 'preset:' + p.id,
          detail: (p.id === composerCatalog.defaultPresetId ? '默认 · ' : '') + (p.name && p.name !== p.id ? p.name : (p.description || '')),
          insert: 'preset:' + CS.quoteIfNeeded(p.id),
        }));
        if (presetItems.length) {
          groups.push({ label: '预设', items: presetItems });
        } else {
          groups.push({ label: '新建参数', items: [placeholderItem(composerCatalog.loaded ? '可选输入名称或 preset:<id>' : '加载中')] });
        }
      } else if (match.mode === 'ref') {
        let scope = 'all';
        let rq = q;
        if (q.indexOf('file:') === 0) { scope = 'file'; rq = q.slice(5); }
        else if (q.indexOf('agent:') === 0) { scope = 'agent'; rq = q.slice(6); }
        rq = rq.replace(/^"/, '');
        if (scope !== 'agent') {
          const fileItems = (fileResults.query === rq ? fileResults.items : []).slice(0, scope === 'file' ? 30 : 8).map(f => ({
            label: f.label,
            detail: f.detail,
            title: f.path,
            insert: CS.formatToken('file', f.path),
          }));
          if (fileItems.length) groups.push({ label: '文件', items: fileItems });
          else if (scope === 'file') groups.push({ label: '文件', items: [placeholderItem(fileResults.pending ? '搜索中' : '无匹配文件')] });
        }
        if (scope !== 'file') {
          const seen = {};
          const agents = [];
          (sidebarState.slots || []).forEach(it => {
            const sl = it.slot || {};
            if (!sl.name || seen[sl.name]) return;
            seen[sl.name] = true;
            agents.push({ name: sl.name, slotId: sl.slotId, status: sl.status || '' });
          });
          (telemetrySessions || []).forEach(ss => {
            const nm = ss.displayName || ss.agentId;
            if (!nm || seen[nm]) return;
            seen[nm] = true;
            agents.push({ name: nm, slotId: '', status: ss.status || '' });
          });
          const agentItems = CS.rankCandidates(rq, agents, { keys: ['name'], limit: scope === 'agent' ? 30 : 6 }).map(a => ({
            label: a.name,
            detail: a.status,
            insert: CS.formatToken('agent', a.name),
          }));
          if (agentItems.length) groups.push({ label: '会话', items: agentItems });
        }
      } else if (match.mode === 'skill') {
        const items = CS.rankCandidates(q, composerCatalog.skills || [], { keys: ['name', 'description'], limit: 30 }).map(sk => ({
          label: '$' + sk.name,
          detail: sk.description || sk.source || '',
          insert: CS.formatToken('skill', sk.name),
        }));
        groups.push({ label: '技能', items: items.length ? items : [placeholderItem(composerCatalog.loaded ? '暂无可用技能' : '加载中')] });
      }
      return groups;
    }

    function closePopup() {
      popupState.open = false;
      popupState.flat = [];
      popupState.index = -1;
      const pop = document.getElementById('chatComposerPopup');
      if (pop) {
        pop.style.display = 'none';
        pop.innerHTML = '';
      }
    }

    function renderPopup(groups) {
      const pop = document.getElementById('chatComposerPopup');
      if (!pop) return;
      const flat = [];
      const html = [];
      groups.forEach(g => {
        html.push('<div class="cp-group">' + escapeHtml(g.label) + '</div>');
        g.items.forEach(it => {
          const idx = flat.length;
          flat.push(it);
          html.push('<div class="cp-item' + (it.disabled ? ' disabled' : '') + '" role="option" data-cp-index="' + idx + '"' +
            (it.title ? ' title="' + escapeHtml(it.title) + '"' : '') + '>' +
            '<span class="cp-label">' + escapeHtml(it.label) + '</span>' +
            (it.detail ? '<span class="cp-detail">' + escapeHtml(it.detail) + '</span>' : '') +
          '</div>');
        });
      });
      popupState.flat = flat;
      if (popupState.index < 0 || popupState.index >= flat.length || (flat[popupState.index] && flat[popupState.index].disabled)) {
        popupState.index = flat.findIndex(it => !it.disabled);
      }
      pop.innerHTML = html.join('');
      pop.style.display = 'block';
      popupState.open = true;
      syncPopupActive();
    }

    function syncPopupActive() {
      const pop = document.getElementById('chatComposerPopup');
      if (!pop) return;
      pop.querySelectorAll('[data-cp-index]').forEach(el => {
        const active = Number(el.getAttribute('data-cp-index')) === popupState.index;
        if (active) {
          el.classList.add('active');
          el.setAttribute('aria-selected', 'true');
          if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
        } else {
          el.classList.remove('active');
          el.setAttribute('aria-selected', 'false');
        }
      });
    }

    function movePopup(delta) {
      const flat = popupState.flat;
      if (!flat.length) return;
      let i = popupState.index;
      for (let n = 0; n < flat.length; n++) {
        i = (i + delta + flat.length) % flat.length;
        if (!flat[i].disabled) { popupState.index = i; break; }
      }
      syncPopupActive();
    }

    function refreshTrigger() {
      const input = document.getElementById('chatInput');
      if (!input) return;
      const value = input.value || '';
      const caret = getCaret(input);
      const key = value + '|' + caret;
      if (popupState.dismissedKey && popupState.dismissedKey === key) return;
      popupState.dismissedKey = '';
      const match = CS.detectTrigger(value, caret);
      if (!match) { closePopup(); return; }
      if (popupState.match && (popupState.match.mode !== match.mode || popupState.match.start !== match.start)) popupState.index = -1;
      popupState.match = match;
      if (match.mode === 'ref') {
        let rq = match.query;
        if (rq.indexOf('file:') === 0) rq = rq.slice(5);
        else if (rq.indexOf('agent:') === 0) rq = null;
        if (rq !== null) requestFiles(rq.replace(/^"/, ''));
      }
      if ((match.mode === 'skill' || match.mode === 'preset' || match.mode === 'model' || match.mode === 'new-arg') && !composerCatalog.loaded) requestCatalog(false);
      const groups = buildCandidateGroups(match);
      if (!groups.length) { closePopup(); return; }
      renderPopup(groups);
    }

    function acceptCandidate(index) {
      const input = document.getElementById('chatInput');
      const item = popupState.flat[index];
      if (!input || !item || item.disabled || !popupState.match) return false;
      const res = CS.applyCompletion(input.value || '', popupState.match, item.insert);
      input.value = res.text;
      setCaret(input, res.caret);
      autoResizeInput();
      updateHighlight();
      if (item.keepOpen) {
        popupState.index = -1;
        refreshTrigger();
      } else {
        closePopup();
      }
      return true;
    }

    function slotIdForAgentName(name) {
      const target = String(name || '').replace(/^"|"$/g, '').trim();
      const hit = (sidebarState.slots || []).find(it => it.slot && (it.slot.name === target || it.slot.slotId === target));
      return hit ? hit.slot.slotId : undefined;
    }

    function showHelpPanel() {
      const box = document.getElementById('chatPointerPreview');
      const title = document.getElementById('chatPointerPreviewTitle');
      const body = document.getElementById('chatPointerPreviewBody');
      if (!box || !body) return;
      if (title) {
        title.innerText = '命令与语法帮助';
        title.setAttribute('title', '');
      }
      const lines = CS.BUILTIN_COMMANDS.map(c => '/' + c.name + (c.args ? ' ' + c.args : '') + '  ' + c.description);
      lines.push('');
      lines.push('@file:路径  引用工作区文件');
      lines.push('@agent:名称  引用会话');
      lines.push('$技能  调用技能');
      body.innerText = lines.join('\\n');
      box.style.display = 'block';
    }

    /** 执行内置斜杠命令；返回 true 表示已处理并可清空输入框 */
    function runSlashCommand(cmd) {
      const slotId = sidebarState.selectedSlotId;
      const needSlot = () => {
        if (!slotId) { showToast('请先选择会话', true); return false; }
        return true;
      };
      switch (cmd.name) {
        case 'new': {
          const parsed = CS.parseNewCommandArgs(cmd.args || '');
          const payload = {
            command: 'metaSpawnSlot',
            name: parsed.name || ('对话会话 #' + ((sidebarState.slots || []).length + 1)),
          };
          if (parsed.presetId) payload.presetId = parsed.presetId;
          if (parsed.modelProfileId) payload.modelProfileId = parsed.modelProfileId;
          vscode.postMessage(payload);
          return true;
        }
        case 'fork': {
          if (!needSlot()) return false;
          const forkName = (cmd.args || '').trim();
          if (forkName) {
            vscode.postMessage({ command: 'metaFork', sourceId: slotId, name: forkName, compactStrategy: 'identity' });
          } else {
            vscode.postMessage({ command: 'metaQuickFork', sourceId: slotId });
          }
          return true;
        }
        case 'compact': {
          if (!needSlot()) return false;
          const rawStrategy = (cmd.args || '').trim().toLowerCase();
          const valid = ['pointer_fold', 'agentic', 'identity'];
          if (rawStrategy && valid.indexOf(rawStrategy) < 0) {
            showToast('不支持的压缩策略「' + rawStrategy + '」，可选：pointer_fold / agentic / identity', true);
            return false;
          }
          vscode.postMessage({
            command: 'metaQuickCompact',
            slotId,
            compactStrategy: rawStrategy || 'pointer_fold',
          });
          return true;
        }
        case 'stop': {
          if (!needSlot()) return false;
          const rawU = (cmd.args || '').trim().toLowerCase();
          const u = (rawU === 'immediate' || rawU === 'step' || rawU === 'turn') ? rawU : 'step';
          vscode.postMessage({ command: 'metaStop', slotId, urgency: u, reason: 'sidebar_slash_stop' });
          return true;
        }
        case 'steer':
          if (!cmd.args) { showToast('用法：/steer 指令内容', true); return false; }
          deliverWithUrgency(cmd.args, 'step');
          return true;
        case 'queue':
          if (!cmd.args) { showToast('用法：/queue 指令内容', true); return false; }
          deliverWithUrgency(cmd.args, 'turn');
          return true;
        case 'interrupt':
          if (!cmd.args) { showToast('用法：/interrupt 指令内容', true); return false; }
          deliverWithUrgency(cmd.args, 'immediate');
          return true;
        case 'rename': {
          if (!needSlot()) return false;
          const newName = (cmd.args || '').trim();
          if (!newName) { showToast('用法：/rename 新会话名称', true); return false; }
          vscode.postMessage({ command: 'metaRenameSlot', slotId, name: newName });
          return true;
        }
        case 'preset':
        case 'model': {
          const input = document.getElementById('chatInput');
          if (!cmd.args) {
            if (input) {
              input.value = '/' + cmd.name + ' ';
              setCaret(input, input.value.length);
              updateHighlight();
              requestCatalog(false);
              refreshTrigger();
            }
            return false;
          }
          const arg = cmd.args.replace(/^"|"$/g, '');
          if (cmd.name === 'preset') vscode.postMessage({ command: 'chatApplyPreset', slotId: slotId || undefined, presetId: arg });
          else vscode.postMessage({ command: 'chatApplyModelProfile', slotId: slotId || undefined, profileId: arg });
          return true;
        }
        case 'clear': {
          if (!needSlot()) return false;
          const ep = sidebarState.selectedSlotDetail && sidebarState.selectedSlotDetail.activeEpoch;
          const count = (ep && Array.isArray(ep.messages)) ? ep.messages.length : 0;
          clearedMarks[slotId] = { epochId: (ep && ep.epochId) || '', count };
          saveUiState();
          renderMessages();
          return true;
        }
        case 'archive':
          vscode.postMessage({ command: 'openControlCenter', section: 'archive', slotId: slotId || undefined });
          return true;
        case 'resume': {
          const matchedSlotId = cmd.args ? slotIdForAgentName(cmd.args) : undefined;
          vscode.postMessage({ command: 'openControlCenter', section: 'metaops', slotId: matchedSlotId || slotId || undefined });
          return true;
        }
        case 'help':
          showHelpPanel();
          return true;
        default:
          return false;
      }
    }

    // ---------- 事件绑定（全部 addEventListener，零内联 handler） ----------

    const slotSelect = document.getElementById('chatSlotSelect');
    if (slotSelect) {
      slotSelect.addEventListener('change', () => {
        const slotId = slotSelect.value;
        if (!slotId) return;
        sidebarState.selectedSlotId = slotId;
        vscode.postMessage({ command: 'metaSelectSlot', slotId });
      });
    }

    const btnRenameActiveSlot = document.getElementById('btnRenameActiveSlot');
    if (btnRenameActiveSlot) {
      btnRenameActiveSlot.addEventListener('click', () => {
        const sid = sidebarState.selectedSlotId;
        if (!sid) return;
        const curSlot = sidebarState.selectedSlotDetail && sidebarState.selectedSlotDetail.slot;
        vscode.postMessage({
          command: 'promptRenameSlot',
          slotId: sid,
          currentName: (curSlot && curSlot.name) || undefined,
        });
      });
    }

    const btnSend = document.getElementById('btnChatSend');
    if (btnSend) {
      btnSend.addEventListener('click', sendCurrentInput);
    }

    const activeModelChip = document.getElementById('chatActiveModelChip');
    if (activeModelChip) {
      activeModelChip.addEventListener('click', () => {
        const input = document.getElementById('chatInput');
        if (!input || input.disabled) return;
        input.value = '/model ';
        if (typeof input.focus === 'function') input.focus();
        setCaret(input, input.value.length);
        autoResizeInput();
        updateHighlight();
        requestCatalog(false);
        refreshTrigger();
      });
    }

    const thinkingSelectEl = document.getElementById('chatThinkingSelect');
    if (thinkingSelectEl) {
      thinkingSelectEl.addEventListener('change', () => {
        const level = thinkingSelectEl.value || 'medium';
        vscode.postMessage({
          command: 'chatSetThinkingLevel',
          slotId: sidebarState.selectedSlotId || undefined,
          thinking: level,
        });
      });
    }

    const btnReconnect = document.getElementById('btnChatReconnect');
    if (btnReconnect) {
      btnReconnect.addEventListener('click', () => {
        vscode.postMessage({ command: 'reconnectServer' });
      });
    }

    const btnClosePtr = document.getElementById('btnClosePointerPreview');
    if (btnClosePtr) {
      btnClosePtr.addEventListener('click', () => {
        const box = document.getElementById('chatPointerPreview');
        if (box) box.style.display = 'none';
      });
    }

    const chatInput = document.getElementById('chatInput');
    if (chatInput) {
      chatInput.addEventListener('input', () => {
        autoResizeInput();
        updateHighlight();
        refreshTrigger();
      });
      chatInput.addEventListener('keydown', (e) => {
        const composing = Boolean(e.isComposing) || e.keyCode === 229;
        if (popupState.open && !composing) {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            movePopup(e.key === 'ArrowDown' ? 1 : -1);
            return;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            popupState.dismissedKey = (chatInput.value || '') + '|' + getCaret(chatInput);
            closePopup();
            return;
          }
          if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
            const item = popupState.flat[popupState.index];
            const exactToken = popupState.match
              ? (chatInput.value || '').slice(popupState.match.start, popupState.match.end)
              : (chatInput.value || '').trim();
            const typedExact = item && e.key === 'Enter' &&
              exactToken === String(item.insert || '') &&
              (!item.requireArg || (popupState.match && popupState.match.mode !== 'command'));
            if (typedExact) {
              e.preventDefault();
              closePopup();
              sendCurrentInput();
              return;
            }
            if (item && !item.disabled) {
              e.preventDefault();
              acceptCandidate(popupState.index);
              return;
            }
            if (e.key === 'Tab') {
              e.preventDefault();
              return;
            }
          }
        }
        if (e.key === 'Enter' && !e.shiftKey && !composing) {
          e.preventDefault();
          sendCurrentInput();
        }
      });
      chatInput.addEventListener('keyup', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') refreshTrigger();
      });
      chatInput.addEventListener('click', refreshTrigger);
      chatInput.addEventListener('scroll', () => {
        const hl = document.getElementById('chatInputHighlight');
        if (hl) hl.scrollTop = chatInput.scrollTop || 0;
      });
      chatInput.addEventListener('blur', () => {
        if (typeof setTimeout === 'function') setTimeout(closePopup, 120);
        else closePopup();
      });
      chatInput.addEventListener('focus', () => {
        if (!composerCatalog.loaded) requestCatalog(false);
      });
    }

    const composerPopup = document.getElementById('chatComposerPopup');
    if (composerPopup) {
      composerPopup.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;
        const item = target.closest('[data-cp-index]');
        if (item) acceptCandidate(Number(item.getAttribute('data-cp-index')));
      });
      composerPopup.addEventListener('mousemove', (e) => {
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;
        const item = target.closest('[data-cp-index]');
        if (!item) return;
        const idx = Number(item.getAttribute('data-cp-index'));
        if (idx !== popupState.index && popupState.flat[idx] && !popupState.flat[idx].disabled) {
          popupState.index = idx;
          syncPopupActive();
        }
      });
    }

    const ganttToggle = document.getElementById('btnChatGanttToggle');
    if (ganttToggle) {
      ganttToggle.addEventListener('click', () => {
        ganttCollapsed = !ganttCollapsed;
        saveUiState();
        hideGanttTip();
        renderGantt();
      });
    }

    function setChatGanttMode(nextMode) {
      const normalized = nextMode === 'steps' ? 'steps' : 'time';
      if (normalized === ganttMode) return;
      ganttMode = normalized;
      saveUiState();
      hideGanttTip();
      renderGantt();
    }
    const btnChatGanttModeTime = document.getElementById('btnChatGanttModeTime');
    if (btnChatGanttModeTime) btnChatGanttModeTime.addEventListener('click', () => setChatGanttMode('time'));
    const btnChatGanttModeSteps = document.getElementById('btnChatGanttModeSteps');
    if (btnChatGanttModeSteps) btnChatGanttModeSteps.addEventListener('click', () => setChatGanttMode('steps'));

    const ganttChart = document.getElementById('chatGanttChart');
    if (ganttChart) {
      ganttChart.addEventListener('mouseover', (e) => {
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;
        const hit = target.closest('[data-gantt-bar]') || target.closest('[data-gantt-live]');
        if (hit) showGanttTip(hit);
        else hideGanttTip();
      });
      ganttChart.addEventListener('mouseleave', hideGanttTip);
      ganttChart.addEventListener('click', (e) => {
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;
        const hit = target.closest('[data-gantt-msg]');
        if (hit) scrollToMessage(hit.getAttribute('data-gantt-msg'));
      });
    }
    if (typeof ResizeObserver === 'function' && ganttChart) {
      let lastGanttWidth = 0;
      new ResizeObserver(() => {
        const w = ganttChart.clientWidth || 0;
        if (Math.abs(w - lastGanttWidth) >= 4) {
          lastGanttWidth = w;
          renderGantt();
        }
      }).observe(ganttChart);
    }


    const activeTabsEl = document.getElementById('chatActiveTabs');
    if (activeTabsEl) {
      activeTabsEl.addEventListener('click', (e) => {
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;
        const closeBtn = target.closest('[data-disconnect-slot]');
        if (closeBtn) {
          if (typeof e.stopPropagation === 'function') e.stopPropagation();
          const sid = closeBtn.getAttribute('data-disconnect-slot');
          if (sid) vscode.postMessage({ command: 'disconnectSlotFromSidebar', slotId: sid });
          return;
        }
        const tab = target.closest('[data-activate-tab]');
        if (tab) {
          const sid = tab.getAttribute('data-activate-tab');
          if (sid && sid !== sidebarState.selectedSlotId) {
            vscode.postMessage({ command: 'metaSelectSlot', slotId: sid });
          }
        }
      });
      activeTabsEl.addEventListener('dblclick', (e) => {
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;
        if (target.closest('[data-disconnect-slot]')) return;
        const tab = target.closest('[data-activate-tab]');
        if (tab) {
          const sid = tab.getAttribute('data-activate-tab');
          if (sid) {
            const hit = (sidebarState.slots || []).find(it => it && it.slot && it.slot.slotId === sid);
            vscode.postMessage({
              command: 'promptRenameSlot',
              slotId: sid,
              currentName: (hit && hit.slot && hit.slot.name) || undefined,
            });
          }
        }
      });
    }

    const msgList = document.getElementById('chatMessageList');
    if (msgList) {
      msgList.addEventListener('click', (e) => {
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;
        const ptrBtn = target.closest('[data-pointer-id]');
        if (ptrBtn) {
          const pointerId = ptrBtn.getAttribute('data-pointer-id');
          if (pointerId) {
            vscode.postMessage({ command: 'metaDecomposePointer', pointerId });
          }
          return;
        }
        const copyBtn = target.closest('[data-copy-code]');
        if (copyBtn) {
          const block = copyBtn.closest('.md-code-block');
          const codeEl = block && typeof block.querySelector === 'function' ? block.querySelector('code') : null;
          const codeText = codeEl ? (codeEl.innerText || codeEl.textContent || '') : '';
          if (codeText) {
            if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
              navigator.clipboard.writeText(codeText).catch(() => {
                vscode.postMessage({ command: 'copyText', text: codeText });
              });
            } else {
              vscode.postMessage({ command: 'copyText', text: codeText });
            }
            copyBtn.innerText = '已复制';
            if (typeof setTimeout === 'function') {
              setTimeout(() => { copyBtn.innerText = '复制'; }, 1400);
            }
          }
          return;
        }
        const starterBtn = target.closest('[data-starter-prompt]');
        if (starterBtn) {
          const prompt = starterBtn.getAttribute('data-starter-prompt');
          if (prompt) {
            vscode.postMessage({ command: 'chatStarterPrompt', content: prompt, urgency: 'step' });
          }
          return;
        }
        const historyBtn = target.closest('[data-action="show-history"]');
        if (historyBtn) {
          if (sidebarState.selectedSlotId) delete clearedMarks[sidebarState.selectedSlotId];
          saveUiState();
          renderMessages();
          return;
        }
        const spawnBtn = target.closest('[data-action="spawn-root"]');
        if (spawnBtn) {
          vscode.postMessage({
            command: 'metaSpawnSlot',
            name: '对话会话 #' + ((sidebarState.slots || []).length + 1),
          });
        }
      });
    }

    window.addEventListener('message', (event) => {
      const msg = event.data || {};
      if (msg.type === 'streamDelta') {
        handleStreamDelta(msg);
        return;
      }
      if (msg.type === 'metaState') {
        const nextOnline = msg.online !== false;
        const nextServerUrl = msg.serverUrl || sidebarState.serverUrl;
        const nextSlots = Array.isArray(msg.slots) ? msg.slots : [];
        const hasExplicitConnected = Array.isArray(msg.connectedSlotIds);
        const nextConnectedSlotIds = hasExplicitConnected
          ? msg.connectedSlotIds.filter(id => typeof id === 'string' && id)
          : (msg.selectedSlotId ? [msg.selectedSlotId] : []);
        let nextSelectedSlotId = msg.selectedSlotId || '';
        let nextSelectedSlotDetail = msg.selectedSlotDetail || null;
        if (hasExplicitConnected) {
          const connectedSet = new Set(nextConnectedSlotIds);
          if (nextSelectedSlotId && !connectedSet.has(nextSelectedSlotId)) {
            if (sidebarState.selectedSlotId && connectedSet.has(sidebarState.selectedSlotId)) {
              nextSelectedSlotId = sidebarState.selectedSlotId;
              nextSelectedSlotDetail =
                sidebarState.selectedSlotDetail &&
                sidebarState.selectedSlotDetail.slot &&
                sidebarState.selectedSlotDetail.slot.slotId === nextSelectedSlotId
                  ? sidebarState.selectedSlotDetail
                  : null;
            } else {
              nextSelectedSlotId = nextConnectedSlotIds[0] || '';
              nextSelectedSlotDetail =
                nextSelectedSlotDetail &&
                nextSelectedSlotDetail.slot &&
                nextSelectedSlotDetail.slot.slotId === nextSelectedSlotId
                  ? nextSelectedSlotDetail
                  : null;
            }
          }
        }
        if (msg.notice) showToast(msg.notice, false);
        else if (msg.error) showToast(msg.error, true);
        // Clear finalized streaming buffer once persisted metaState arrives
        let clearedFinalizedStream = false;
        if (nextSelectedSlotId && streamingBuffers[nextSelectedSlotId] && streamingBuffers[nextSelectedSlotId].done) {
          delete streamingBuffers[nextSelectedSlotId];
          clearedFinalizedStream = true;
        }
        const nextMetaSig = JSON.stringify({
          online: nextOnline,
          serverUrl: nextServerUrl,
          slots: nextSlots,
          selectedSlotId: nextSelectedSlotId,
          connectedSlotIds: nextConnectedSlotIds,
          selectedSlotDetail: nextSelectedSlotDetail,
        });
        if (nextMetaSig === lastMetaStateSig) {
          if (clearedFinalizedStream) renderStreamingBubble(true);
          return;
        }
        lastMetaStateSig = nextMetaSig;
        sidebarState.online = nextOnline;
        sidebarState.serverUrl = nextServerUrl;
        sidebarState.slots = nextSlots;
        sidebarState.selectedSlotId = nextSelectedSlotId;
        sidebarState.connectedSlotIds = nextConnectedSlotIds;
        sidebarState.selectedSlotDetail = nextSelectedSlotDetail;
        renderAll();
        renderStreamingBubble(true);
      } else if (msg.type === 'metaToast') {
        showToast(msg.message || '', msg.level === 'error');
      } else if (msg.type === 'metaPointerDecomposeResult') {
        renderPointerPreview(msg.pointerId, msg.result);
      } else if (msg.type === 'sidebarTelemetry') {
        telemetrySessions = Array.isArray(msg.sessions) ? msg.sessions : [];
        renderGantt();
      } else if (msg.type === 'composerCatalog') {
        composerCatalog = {
          loaded: true,
          pending: false,
          skills: Array.isArray(msg.skills) ? msg.skills : [],
          presets: Array.isArray(msg.presets) ? msg.presets : [],
          defaultPresetId: msg.defaultPresetId || null,
          modelProfiles: Array.isArray(msg.modelProfiles) ? msg.modelProfiles : [],
          activeProfileId: msg.activeProfileId || null,
          defaultModel: msg.defaultModel || null,
          defaultThinking: msg.defaultThinking || composerCatalog.defaultThinking || 'medium',
        };
        updateHighlight();
        renderComposer();
        if (popupState.open) refreshTrigger();
      } else if (msg.type === 'composerFiles') {
        if (msg.requestId === fileReqSeq) {
          fileResults = { query: msg.query || '', items: Array.isArray(msg.items) ? msg.items : [], pending: false };
          if (popupState.open || (popupState.match && popupState.match.mode === 'ref')) refreshTrigger();
        }
      }
    });

    renderAll();
    vscode.postMessage({ command: 'ready' });
  </script>
</body>
</html>`;
}
