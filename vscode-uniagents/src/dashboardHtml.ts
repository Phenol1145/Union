import { createSidebarGantt } from './sidebarGantt';
import { createSessionStateModel } from './sessionStateModel';

function createNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}

/**
 * 中央核心控制面板 Webview HTML（Kilo Code Settings / Control Center 风格）
 *
 * 布局：左侧垂直导航栏 + 右侧宽敞主操作区
 * 5 大专注域（普通多轮对话已剥离至 Activity Bar 侧边栏）：
 * - meta：监督树（默认首屏 — PID 0 看门狗、DSH 微内核、Actor .um 监督树、实时调度与时间轴）
 * - metaops：会话操作（合并元操作与归档恢复：3 态生命周期 激活/静默/归档、剪裁、区间压缩、定点分叉与恢复/清除）
 * - presets：DSH Agent 预设（含唯一面向用户的 Kernel 策略配置）与 DSH profile 插件（含官方 LLM 适配器）
 * - settings：模型与服务设置（UniEngine Server、模型配置档案 CRUD、SecretStorage 密钥、连通性自检）
 * - telemetry：遥测与记忆图谱（全局指标、会话日志、三轨甘特、词云、Phase 3C 持久化记忆与 Pointer Cypher）
 *
 * 安全与样式约束：
 * - 零彩色 Unicode Emoji，仅纯文字与单色 SVG
 * - Nonce CSP + 严格使用 acquireVsCodeApi()，零内联事件属性，禁止 alert/confirm/prompt
 */
export function getDashboardHtml(
  initialSection: 'meta' | 'metaops' | 'settings' | 'presets' | 'telemetry' | 'archive' = 'meta'
): string {
  const initialStateFilter = initialSection === 'archive' ? 'archived' : 'all';
  const safeInitialSection =
    initialSection === 'metaops' || initialSection === 'archive'
      ? 'metaops'
      : initialSection === 'settings' ||
        initialSection === 'presets' ||
        initialSection === 'telemetry'
        ? initialSection
        : 'meta';
  const nonce = createNonce();

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>UniAgents 控制中心</title>
  <style>
    :root {
      --bg: var(--vscode-editor-background, #1e1e1e);
      --sidebar-bg: var(--vscode-sideBar-background, #252526);
      --card-bg: var(--vscode-sideBar-background, #252526);
      --input-bg: var(--vscode-input-background, #2a2a2c);
      --input-fg: var(--vscode-input-foreground, #cccccc);
      --input-border: var(--vscode-input-border, var(--vscode-panel-border, #3c3c3c));
      --fg: var(--vscode-editor-foreground, #cccccc);
      --muted: var(--vscode-descriptionForeground, #999999);
      --border: var(--vscode-panel-border, #333333);
      --accent: var(--vscode-button-background, #0e639c);
      --accent-fg: var(--vscode-button-foreground, #ffffff);
      --accent-hover: var(--vscode-button-hoverBackground, #1177bb);
      --secondary-bg: var(--vscode-button-secondaryBackground, #3a3d41);
      --secondary-fg: var(--vscode-button-secondaryForeground, #ffffff);
      --focus: var(--vscode-focusBorder, #007fd4);
      --danger: var(--vscode-errorForeground, #f14c4c);
      --danger-bg: rgba(241, 76, 76, 0.14);
      --ok: #73c991;
      --ok-bg: rgba(115, 201, 145, 0.14);
      --warn: #cca700;
      --warn-bg: rgba(204, 167, 0, 0.14);
      --link: var(--vscode-textLink-foreground, #3794ff);
      --hover: var(--vscode-list-hoverBackground, rgba(255, 255, 255, 0.05));
      --badge-bg: var(--vscode-badge-background, #4d4d4d);
      --badge-fg: var(--vscode-badge-foreground, #ffffff);
      --indent-guide: rgba(140, 140, 140, 0.28);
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
      font-size: 13px;
      line-height: 1.5;
      overflow: hidden;
    }

    .app-shell {
      display: flex;
      height: 100vh;
      width: 100vw;
      overflow: hidden;
    }

    /* ---------- 左侧垂直导航栏（Kilo Code Settings 风格） ---------- */
    .left-nav {
      width: 204px;
      flex-shrink: 0;
      background: var(--sidebar-bg);
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .nav-brand {
      padding: 14px 14px 12px;
      border-bottom: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .nav-brand-title {
      font-size: 13.5px;
      font-weight: 600;
      color: var(--fg);
      letter-spacing: 0.1px;
    }

    .nav-brand-status {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: var(--muted);
    }

    .dot {
      display: inline-block;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--muted);
      flex-shrink: 0;
    }

    .dot.ok { background: var(--ok); }
    .dot.down { background: var(--danger); }
    .dot.warn { background: var(--warn); }
    .dot.idle { background: var(--link); }

    .nav-group-label {
      padding: 12px 14px 5px;
      font-size: 10.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: var(--muted);
    }

    .nav-list {
      flex: 1;
      padding: 0 8px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      overflow-y: auto;
    }

    .nav-item {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 5px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--fg);
      font-family: var(--font);
      font-size: 12.5px;
      cursor: pointer;
      text-align: left;
      transition: background 0.12s, border-color 0.12s;
    }

    .nav-item:hover {
      background: var(--hover);
    }

    .nav-item.active {
      background: rgba(14, 99, 156, 0.22);
      border-color: rgba(55, 148, 255, 0.4);
      font-weight: 600;
    }

    .nav-item-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .nav-item svg {
      width: 15px;
      height: 15px;
      flex-shrink: 0;
      color: var(--muted);
    }

    .nav-item.active svg {
      color: var(--link);
    }

    .nav-badge {
      font-size: 10.5px;
      font-family: var(--mono);
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--badge-bg);
      color: var(--badge-fg);
      flex-shrink: 0;
    }

    .nav-badge.alert {
      background: var(--danger-bg);
      color: var(--danger);
      border: 1px solid rgba(241, 76, 76, 0.4);
    }

    .nav-footer {
      padding: 10px 12px;
      border-top: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-size: 11px;
      color: var(--muted);
    }

    .nav-server-url {
      font-family: var(--mono);
      font-size: 10.5px;
      word-break: break-all;
      color: var(--muted);
    }

    /* ---------- 右侧主内容区 ---------- */
    .main-stage {
      flex: 1;
      min-width: 0;
      height: 100%;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .section-pane {
      display: none;
      width: 100%;
      height: 100%;
      flex-direction: column;
      overflow: hidden;
    }

    .section-pane.active {
      display: flex;
    }

    .scroll-pane {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 18px 22px 24px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }

    .page-header {
      padding: 14px 22px 12px;
      border-bottom: 1px solid var(--border);
      background: var(--bg);
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      flex-shrink: 0;
    }

    .page-title {
      font-size: 15px;
      font-weight: 600;
      color: var(--fg);
    }

    .page-desc {
      font-size: 12px;
      color: var(--muted);
      margin-top: 2px;
    }

    /* ---------- 通用表单与按钮组件 ---------- */
    .card {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 11px;
    }

    .card.highlight {
      border-color: var(--focus);
    }

    .card-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    .card-title {
      font-size: 13.5px;
      font-weight: 600;
      color: var(--fg);
    }

    .muted-text {
      font-size: 11.5px;
      color: var(--muted);
    }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      height: 28px;
      padding: 0 11px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--fg);
      font-family: var(--font);
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.12s, border-color 0.12s, opacity 0.12s;
    }

    .btn:hover { background: var(--hover); border-color: var(--focus); }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }

    .btn-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: var(--accent-fg);
      font-weight: 500;
    }

    .btn-primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }

    .btn-secondary {
      background: var(--secondary-bg);
      border-color: transparent;
      color: var(--secondary-fg);
    }

    .btn-secondary:hover { border-color: var(--focus); }

    .btn-warn {
      background: var(--warn-bg);
      border-color: rgba(204, 167, 0, 0.55);
      color: #e2c08d;
    }

    .btn-warn:hover { background: rgba(204, 167, 0, 0.28); }

    .btn-danger {
      background: var(--danger-bg);
      border-color: rgba(241, 76, 76, 0.55);
      color: var(--danger);
    }

    .btn-danger:hover { background: var(--danger); color: #ffffff; }

    .btn-ok {
      background: var(--ok-bg);
      border-color: rgba(115, 201, 145, 0.55);
      color: var(--ok);
    }

    .btn-ok:hover { background: var(--ok); color: #181818; }

    .btn-sm {
      height: 24px;
      padding: 0 8px;
      font-size: 11px;
    }

    input, select, textarea {
      background: var(--input-bg);
      color: var(--input-fg);
      border: 1px solid var(--input-border);
      border-radius: 4px;
      padding: 5px 8px;
      font-family: var(--font);
      font-size: 12px;
      outline: none;
    }

    input:focus, select:focus, textarea:focus {
      border-color: var(--focus);
    }

    textarea.settings-textarea {
      width: 100%;
      min-height: 64px;
      resize: vertical;
      line-height: 1.45;
    }

    .pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--badge-bg);
      color: var(--badge-fg);
      white-space: nowrap;
    }

    .pill.ok, .pill.RUNNING { background: var(--ok-bg); color: var(--ok); }
    .pill.down, .pill.CRASHED { background: var(--danger-bg); color: var(--danger); }
    .pill.warn, .pill.STOPPING { background: var(--warn-bg); color: #e2c08d; }
    .pill.IDLE { background: rgba(55, 148, 255, 0.16); color: var(--link); }
    .pill.TRANSITIONING { background: rgba(138, 92, 246, 0.2); color: #c4b5fd; }
    .pill.TERMINATED { background: rgba(128, 128, 128, 0.2); color: var(--muted); }

    .mono-chip {
      font-family: var(--mono);
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.04);
      color: var(--fg);
    }

    .mono-chip.model {
      border-color: rgba(55, 148, 255, 0.45);
      background: rgba(55, 148, 255, 0.12);
      color: var(--link);
    }

    .mono-chip.ptr {
      border-color: rgba(138, 92, 246, 0.55);
      background: rgba(138, 92, 246, 0.14);
      color: #d6bcfa;
      cursor: pointer;
    }

    .mono-chip.ptr:hover {
      border-color: var(--focus);
      background: rgba(138, 92, 246, 0.26);
    }

    /* ---------- 1. 元操作与监督树 (meta) ---------- */
    .pid0-wrap {
      display: flex;
      flex-direction: column;
      border-bottom: 1px solid var(--border);
      background: var(--card-bg);
      flex-shrink: 0;
    }

    .pid0-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
      padding: 10px 18px;
    }

    .dsh-kernel-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      padding: 6px 18px 8px;
      border-top: 1px dashed rgba(128, 128, 128, 0.28);
      background: rgba(255, 255, 255, 0.015);
      font-size: 11.5px;
    }

    .dsh-kernel-left {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .dsh-kernel-info {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--muted);
    }

    .pid0-left {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    .pid0-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    .meta-toast {
      display: none;
      padding: 7px 18px;
      font-size: 12px;
      border-bottom: 1px solid var(--border);
      background: rgba(55, 148, 255, 0.14);
      color: var(--fg);
      flex-shrink: 0;
    }

    .meta-toast.error {
      background: var(--danger-bg);
      color: var(--danger);
    }

    .meta-workspace {
      flex: 1;
      min-height: 0;
      display: flex;
      overflow: hidden;
    }

    .meta-tree-pane {
      width: 348px;
      flex-shrink: 0;
      border-right: 1px solid var(--border);
      background: var(--bg);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .pane-subhead {
      padding: 8px 12px;
      border-bottom: 1px solid var(--border);
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      color: var(--muted);
      background: var(--card-bg);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .spawn-box {
      padding: 7px 12px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      gap: 8px;
      background: var(--card-bg);
      flex-shrink: 0;
    }

    .spawn-box-label {
      font-size: 11px;
      color: var(--muted);
      white-space: nowrap;
      flex-shrink: 0;
    }

    .spawn-box select {
      flex: 1;
      min-width: 0;
      height: 24px;
      font-size: 11.5px;
    }

    .tree-hint-bar {
      padding: 6px 10px;
      border-top: 1px solid var(--border);
      background: var(--card-bg);
      font-size: 10.5px;
      color: var(--muted);
      font-family: var(--mono);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      flex-shrink: 0;
    }

    .um-modal-drawer {
      display: none;
      flex-direction: column;
      gap: 8px;
      padding: 10px 12px;
      border-bottom: 1px solid var(--border);
      background: var(--card-bg);
      flex-shrink: 0;
    }

    .um-editor-textarea {
      width: 100%;
      min-height: 140px;
      max-height: 220px;
      resize: vertical;
      font-family: var(--mono);
      font-size: 11.5px;
      line-height: 1.5;
      tab-size: 2;
    }

    .slot-tree {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      outline: none;
      padding: 4px 0;
    }

    .slot-tree:focus {
      box-shadow: inset 0 0 0 1px rgba(0, 127, 212, 0.45);
    }

    .um-tree-row {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-height: 30px;
      padding: 4px 8px 4px calc(10px + var(--depth, 0) * 18px);
      border-bottom: 1px solid rgba(128, 128, 128, 0.12);
      border-left: 2px solid transparent;
      cursor: pointer;
      transition: background 0.1s;
      background-image: repeating-linear-gradient(
        to right,
        transparent 0,
        transparent 17px,
        var(--indent-guide) 17px,
        var(--indent-guide) 18px
      );
      background-position: 10px 0;
      background-size: calc(var(--depth, 0) * 18px) 100%;
      background-repeat: no-repeat;
    }

    .um-tree-row:hover {
      background-color: var(--hover);
    }

    .um-tree-row.active {
      background-color: rgba(14, 99, 156, 0.22);
      border-left-color: var(--accent);
    }

    .um-row-main {
      display: flex;
      align-items: center;
      gap: 4px;
      min-width: 0;
      flex: 1;
    }

    .um-chevron {
      width: 18px;
      height: 18px;
      padding: 0;
      border: none;
      border-radius: 3px;
      background: transparent;
      color: var(--muted);
      font-size: 11px;
      line-height: 18px;
      text-align: center;
      cursor: pointer;
      flex-shrink: 0;
    }

    .um-chevron:hover {
      background: rgba(255, 255, 255, 0.08);
      color: var(--fg);
    }

    .um-leaf-dot {
      display: inline-block;
      width: 18px;
      text-align: center;
      font-size: 11px;
      color: var(--muted);
      flex-shrink: 0;
      user-select: none;
    }

    .um-node-name {
      font-size: 12.5px;
      font-weight: 500;
      color: var(--fg);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .um-tree-row.active .um-node-name {
      font-weight: 600;
    }

    .um-row-meta {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-shrink: 0;
    }

    .um-row-spec {
      font-family: var(--mono);
      font-size: 10.5px;
      color: var(--muted);
      max-width: 112px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .um-chat-btn {
      height: 20px;
      padding: 0 6px;
      font-size: 10.5px;
      opacity: 0.72;
    }

    .um-tree-row:hover .um-chat-btn,
    .um-tree-row.active .um-chat-btn {
      opacity: 1;
    }

    .tree-inline-edit {
      flex: 1;
      min-width: 90px;
      height: 22px;
      padding: 2px 6px;
      font-size: 12px;
      font-family: var(--font);
      border: 1px solid var(--focus);
      background: var(--input-bg);
      color: var(--input-fg);
      border-radius: 3px;
    }

    .meta-detail-pane {
      flex: 1;
      min-width: 0;
      overflow-y: auto;
      padding: 16px 18px 24px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .title-inline {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .slot-heading {
      font-size: 15px;
      font-weight: 600;
    }

    .spec-badges {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .controls-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }

    .divider-v {
      width: 1px;
      height: 18px;
      background: var(--border);
      margin: 0 2px;
    }

    .grid-2 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
      gap: 14px;
    }

    .form-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .form-row label {
      min-width: 88px;
      font-size: 11.5px;
      color: var(--muted);
    }

    .form-row input, .form-row select {
      flex: 1;
      min-width: 120px;
    }

    .timeline-box {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 230px;
      overflow-y: auto;
      font-size: 12px;
    }

    .epoch-row {
      padding: 8px 10px;
      border-radius: 5px;
      border: 1px solid var(--border);
      background: var(--bg);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .epoch-row.active {
      border-color: rgba(55, 148, 255, 0.5);
      background: rgba(55, 148, 255, 0.08);
    }

    .ptr-preview {
      display: none;
      padding: 9px 11px;
      border-radius: 5px;
      border: 1px dashed rgba(138, 92, 246, 0.6);
      background: rgba(138, 92, 246, 0.08);
      font-family: var(--mono);
      font-size: 11.5px;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .meta-stream {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 5px;
      padding: 8px 10px;
      max-height: 180px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-size: 12px;
    }

    .meta-msg {
      padding: 6px 8px;
      border-radius: 4px;
      border-left: 3px solid var(--border);
      background: rgba(255, 255, 255, 0.02);
    }

    .meta-msg.user { border-left-color: var(--link); }
    .meta-msg.assistant { border-left-color: var(--ok); }
    .meta-msg.steer { border-left-color: var(--warn); }
    .meta-msg.exit { border-left-color: var(--danger); color: var(--danger); }

    .meta-msg-head {
      display: flex;
      justify-content: space-between;
      font-size: 10.5px;
      color: var(--muted);
      margin-bottom: 2px;
    }

    /* ---------- 2. 设置域 (settings) ---------- */
    .settings-grid {
      display: flex;
      flex-direction: column;
      gap: 16px;
      max-width: 920px;
    }

    .settings-row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    .settings-row label {
      min-width: 112px;
      font-size: 12px;
      color: var(--muted);
    }

    .data-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }

    .data-table th {
      text-align: left;
      padding: 7px 9px;
      border-bottom: 1px solid var(--border);
      color: var(--muted);
      font-weight: 600;
    }

    .data-table td {
      padding: 8px 9px;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
    }

    .apikey-zone {
      border: 1px dashed var(--border);
      border-radius: 6px;
      padding: 12px;
      background: var(--bg);
      display: flex;
      flex-direction: column;
      gap: 9px;
    }

    .dsh-provider-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .dsh-provider-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 5px;
      border: 1px solid var(--border);
      background: var(--vscode-input-background, transparent);
      color: var(--fg);
      font-size: 12px;
      font-family: var(--mono);
      cursor: pointer;
    }

    .dsh-provider-chip:hover {
      border-color: var(--focus);
    }

    .dsh-provider-chip.active {
      border-color: var(--focus);
      background: var(--vscode-list-activeSelectionBackground, var(--ok-bg));
      color: var(--vscode-list-activeSelectionForeground, var(--fg));
      font-weight: 600;
    }

    .dsh-badge-configured {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 11px;
      font-family: var(--font);
      background: var(--ok-bg);
      color: var(--ok);
      font-weight: 600;
    }

    .dsh-badge-unconfigured {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 11px;
      font-family: var(--font);
      border: 1px solid var(--border);
      color: var(--muted);
    }

    .dsh-meta-kv {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: 5px;
      background: var(--bg);
      font-size: 12px;
    }

    .dsh-meta-kv code {
      font-family: var(--mono);
      font-size: 11.5px;
      color: var(--fg);
    }

    .dsh-probe-box {
      display: none;
      padding: 8px 10px;
      border-radius: 5px;
      border: 1px solid var(--border);
      font-size: 12px;
      background: var(--bg);
    }

    .dsh-probe-box.ok {
      border-color: var(--ok);
      color: var(--ok);
    }

    .dsh-probe-box.err {
      border-color: var(--danger);
      color: var(--danger);
    }

    .check-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .check-item {
      display: flex;
      gap: 10px;
      align-items: flex-start;
      border: 1px solid var(--border);
      border-radius: 5px;
      padding: 9px 12px;
      background: var(--bg);
      font-size: 12px;
    }

    .check-pill {
      font-size: 10.5px;
      font-weight: 700;
      padding: 2px 8px;
      border-radius: 999px;
      flex-shrink: 0;
    }

    .check-pill.PASS { background: var(--ok-bg); color: var(--ok); }
    .check-pill.WARN { background: var(--warn-bg); color: #e2c08d; }
    .check-pill.FAIL { background: var(--danger-bg); color: var(--danger); }

    .check-detail { color: var(--muted); margin-top: 2px; }
    .check-hint { color: var(--link); margin-top: 2px; }

    /* ---------- 3. 遥测与记忆图谱 (telemetry) ---------- */
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 10px;
    }

    .kpi-card {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 11px 13px;
    }

    .kpi-label { font-size: 11px; color: var(--muted); }
    .kpi-value { font-size: 18px; font-weight: 600; margin-top: 3px; font-family: var(--mono); }

    .subtab-bar {
      display: flex;
      gap: 6px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 8px;
      flex-wrap: wrap;
    }

    .subtab-btn {
      height: 27px;
      padding: 0 12px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--fg);
      font-size: 12px;
      cursor: pointer;
    }

    .subtab-btn.active {
      background: var(--accent);
      border-color: var(--accent);
      color: var(--accent-fg);
    }

    .filter-bar {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      padding: 9px 12px;
      border-radius: 5px;
      border: 1px solid var(--border);
      background: var(--bg);
      font-size: 12px;
    }

    .log-box {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 5px;
      padding: 10px;
      font-family: var(--mono);
      font-size: 11.5px;
      height: 220px;
      overflow-y: auto;
      line-height: 1.5;
    }

    .session-split {
      display: grid;
      grid-template-columns: 260px 1fr;
      gap: 12px;
      min-height: 240px;
    }

    .session-mini-list {
      border: 1px solid var(--border);
      border-radius: 5px;
      background: var(--bg);
      overflow-y: auto;
      max-height: 260px;
    }

    .session-mini-item {
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
      cursor: pointer;
      font-size: 12px;
    }

    .session-mini-item:hover { background: var(--hover); }
    .session-mini-item.active { background: rgba(14, 99, 156, 0.22); border-left: 3px solid var(--accent); }

    .gantt-chart {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px;
      border-radius: 5px;
      border: 1px solid var(--border);
      background: var(--bg);
    }

    .gantt-mode-seg {
      display: inline-flex;
      align-items: center;
      border: 1px solid var(--border);
      border-radius: 4px;
      overflow: hidden;
      flex-shrink: 0;
    }

    .gantt-mode-btn {
      border: none;
      background: transparent;
      color: var(--muted);
      font: inherit;
      font-size: 11px;
      padding: 3px 9px;
      cursor: pointer;
    }

    .gantt-mode-btn:hover {
      color: var(--fg);
      background: var(--hover);
    }

    .gantt-mode-btn.active {
      background: var(--vscode-button-secondaryBackground, rgba(128, 128, 128, 0.22));
      color: var(--fg);
      font-weight: 600;
    }

    .gantt-svg {
      display: block;
      width: 100%;
      overflow: visible;
    }

    .gantt-svg .g-track-label {
      fill: var(--vscode-descriptionForeground, #999999);
      font-size: 11px;
      font-family: var(--font);
    }

    .gantt-svg .g-row {
      fill: var(--vscode-editorWidget-background, rgba(128, 128, 128, 0.08));
    }

    .gantt-svg .g-bar {
      opacity: 0.88;
      cursor: default;
    }

    .gantt-svg .g-bar:hover {
      opacity: 1;
      stroke: var(--vscode-focusBorder, #007fd4);
      stroke-width: 1;
    }

    .gantt-svg .g-bar.reasoning { fill: var(--vscode-charts-blue, #3794ff); }
    .gantt-svg .g-bar.tool { fill: var(--vscode-charts-orange, #d18616); }
    .gantt-svg .g-bar.context { fill: var(--vscode-charts-purple, #b180d7); }
    .gantt-svg .g-turn { stroke: var(--vscode-descriptionForeground, #999999); stroke-width: 1; stroke-dasharray: 2 2; opacity: 0.55; }
    .gantt-svg .g-live { fill: var(--vscode-charts-green, #89d185); }

    .gantt-tip {
      display: none;
      position: absolute;
      bottom: calc(100% + 4px);
      z-index: 20;
      max-width: 320px;
      padding: 4px 8px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--vscode-editorHoverWidget-background, var(--surface));
      color: var(--vscode-editorHoverWidget-foreground, var(--fg));
      font-size: 11px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: none;
    }

    .gantt-meta-line {
      font-size: 11px;
      color: var(--muted);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .word-cloud-canvas {
      min-height: 220px;
      padding: 18px;
      border-radius: 5px;
      border: 1px solid var(--border);
      background: var(--bg);
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: center;
      gap: 8px 12px;
      line-height: 1.35;
    }

    .cloud-tag {
      padding: 2px 6px;
      border-radius: 4px;
      color: var(--fg);
      transition: background 0.12s, opacity 0.12s;
      cursor: default;
    }

    .cloud-tag:hover {
      background: var(--hover);
      opacity: 1 !important;
    }

    .subtab-spacer {
      flex: 1;
    }
    }

    /* ---------- 4. 归档与恢复 (archive) ---------- */
    .lb-empty {
      padding: 28px;
      text-align: center;
      color: var(--muted);
      border: 1px dashed var(--border);
      border-radius: 6px;
      background: var(--bg);
    }

    .lb-remaining { font-family: var(--mono); }
    .lb-remaining.urgent { color: var(--danger); }

    /* ---------- UI polish：3 级层次（L1 标题 / L2 分区 / L3 正文）、降噪与悬停显隐 ---------- */
    .card-title, .bar-label { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .card { padding: 16px; gap: 12px; }
    .slot-heading, .page-title { font-size: 15px; font-weight: 600; }
    .nav-brand-title { font-size: 14px; }
    .nav-item.active { background: var(--vscode-list-activeSelectionBackground, rgba(14, 99, 156, 0.22)); color: var(--vscode-list-activeSelectionForeground, var(--fg)); border-color: transparent; }
    .nav-server-url, .dsh-kernel-info, #metaDshProfile { display: none; }
    .pid0-bar { padding: 8px 16px; gap: 8px; }
    .pid0-left { gap: 8px; }
    .dsh-kernel-bar { padding: 0 16px 8px; border-top: none; background: transparent; }
    .meta-detail-pane { padding: 16px; gap: 16px; }
    .grid-2 { gap: 16px; }
    .um-tree-row { border-bottom: none; min-height: 28px; }
    .um-row-spec { max-width: 120px; }
    .um-chat-btn { opacity: 0; transition: opacity 0.12s; }
    .um-tree-row:hover .um-chat-btn, .um-tree-row:focus-within .um-chat-btn, .um-tree-row.active .um-chat-btn { opacity: 1; }
    .epoch-row { border: none; border-left: 2px solid var(--border); border-radius: 0; background: transparent; padding: 4px 8px; }
    .epoch-row.active { border-left-color: var(--focus); }
    .mono-chip.model { border-color: var(--border); background: transparent; color: var(--fg); }
    .mono-chip.ptr { border-color: var(--border); background: transparent; color: var(--muted); }
    .mono-chip.ptr:hover { background: var(--hover); color: var(--fg); }
    .apikey-zone { border: none; padding: 0; background: transparent; }
    .lb-actions { opacity: 0; transition: opacity 0.12s; }
    .data-table tr:hover .lb-actions, .data-table tr:focus-within .lb-actions { opacity: 1; }
    /* ---------- 预设与插件 (presets) ---------- */
    .pp-section { display: flex; flex-direction: column; gap: 8px; }
    .pp-section + .pp-section { margin-top: 16px; }
    .pp-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 24px; }
    .pp-label { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); font-weight: 600; }
    .pp-list { display: flex; flex-direction: column; }
    .pp-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px; border-radius: 4px; cursor: pointer; min-height: 32px; }
    .pp-row:hover { background: var(--hover); }
    .pp-row.active { background: var(--vscode-list-inactiveSelectionBackground, var(--hover)); }
    .pp-row:focus-visible { outline: 1px solid var(--focus); outline-offset: -1px; }
    .pp-main { display: flex; align-items: baseline; gap: 8px; min-width: 0; flex: 1; overflow: hidden; }
    .pp-name { font-size: 13px; color: var(--fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .pp-meta { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .pp-tree-branch { display: flex; flex-direction: column; }
    .pp-tree-children { margin-left: 16px; padding-left: 10px; border-left: 1px solid var(--border); display: flex; flex-direction: column; gap: 2px; margin-bottom: 4px; }
    .pp-tree-children.collapsed { display: none; }
    .pp-tree-leaf { display: flex; align-items: baseline; gap: 8px; padding: 3px 6px; font-size: 12px; color: var(--muted); }
    .pp-leaf-key { font-size: 11px; color: var(--muted); min-width: 68px; flex-shrink: 0; }
    .pp-leaf-val { font-size: 12px; color: var(--fg); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pp-fold-btn { border: none; background: transparent; color: var(--muted); font: inherit; font-size: 11px; width: 16px; height: 16px; padding: 0; cursor: pointer; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; border-radius: 2px; }
    .pp-fold-btn:hover { color: var(--fg); background: var(--hover); }
    .pp-group-row { display: flex; align-items: center; gap: 6px; padding: 4px 6px; font-size: 12px; font-weight: 600; color: var(--muted); cursor: pointer; border-radius: 4px; }
    .pp-group-row:hover { background: var(--hover); color: var(--fg); }
    .pp-tag-builtin { font-size: 10.5px; padding: 1px 6px; border-radius: 3px; border: 1px solid var(--border); color: var(--muted); flex-shrink: 0; }
    .pp-tag-official { font-size: 10.5px; padding: 1px 6px; border-radius: 3px; border: 1px solid var(--vscode-focusBorder, var(--accent)); color: var(--vscode-textLink-foreground, var(--fg)); background: var(--vscode-badge-background, rgba(14, 99, 156, 0.14)); flex-shrink: 0; }
    .pill.state-active { background: var(--vscode-testing-iconPassed, #388a34); color: var(--vscode-button-foreground, #ffffff); border-color: transparent; }
    .pill.state-silent { background: transparent; color: var(--muted); border: 1px solid var(--border); }
    .pill.state-archived { background: transparent; color: var(--vscode-editorWarning-foreground, var(--muted)); border: 1px solid var(--vscode-editorWarning-foreground, var(--border)); }
    .session-filter-pills { display: flex; flex-wrap: wrap; gap: 4px; }
    .session-filter-pill { border: 1px solid var(--border); background: transparent; color: var(--muted); border-radius: 999px; padding: 2px 8px; font-size: 11px; font-family: inherit; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
    .session-filter-pill:hover { color: var(--fg); background: var(--hover); }
    .session-filter-pill.active { background: var(--vscode-button-secondaryBackground, var(--hover)); color: var(--fg); border-color: var(--vscode-focusBorder, var(--border)); font-weight: 600; }
    .kernel-policy-bar { display: flex; flex-direction: column; gap: 8px; padding: 8px 10px; border-radius: 4px; border: 1px solid var(--border); background: var(--bg); }
    .kernel-policy-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .kernel-policy-grid { display: flex; align-items: center; gap: 10px 14px; flex-wrap: wrap; font-size: 12px; color: var(--fg); }
    .kernel-toggle-item { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; font-size: 12px; color: var(--fg); white-space: nowrap; }
    .kernel-toggle-item input[type="checkbox"] { width: auto; min-width: auto; flex: none; margin: 0; }
    .kernel-select-inline { width: auto; min-width: 140px; max-width: 220px; flex: none; padding: 2px 6px; font-size: 12px; }

    /* ---------- 1b. 元操作专页 (metaops · pi /resume + timeline) ---------- */
    .metaops-workspace {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: 320px 1fr;
      overflow: hidden;
    }
    .metaops-list-pane {
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--sidebar-bg);
    }
    .metaops-search-box {
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      border-bottom: 1px solid var(--border);
    }
    .metaops-filter-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: var(--muted);
    }
    .metaops-filter-left {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .metaops-session-list {
      flex: 1;
      overflow-y: auto;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      outline: none;
    }
    .metaops-session-row {
      position: relative;
      padding: 8px 10px;
      border-radius: 4px;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 3px;
      border: 1px solid transparent;
    }
    .metaops-session-row:hover {
      background: var(--hover);
    }
    .metaops-session-row.active {
      background: var(--vscode-list-activeSelectionBackground, rgba(14, 99, 156, 0.22));
      color: var(--vscode-list-activeSelectionForeground, var(--fg));
      border-color: var(--focus);
    }
    .metaops-session-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .metaops-session-name {
      font-size: 13px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .metaops-session-preview {
      font-size: 12px;
      color: var(--muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .metaops-session-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 11px;
      color: var(--muted);
    }
    .metaops-detail-pane {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .metaops-timeline {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-height: 360px;
      overflow-y: auto;
    }
    .metaops-msg-row {
      position: relative;
      padding: 8px 10px;
      border-radius: 4px;
      border: 1px solid transparent;
      border-left: 2px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .metaops-msg-row:hover {
      background: var(--hover);
    }
    .metaops-msg-row.in-range {
      background: rgba(14, 99, 156, 0.12);
      border-color: var(--focus);
    }
    .metaops-msg-row.cut-point {
      border-bottom: 2px dashed var(--warn);
    }
    .metaops-msg-row.role-user { border-left-color: var(--link); }
    .metaops-msg-row.role-assistant { border-left-color: var(--ok); }
    .metaops-msg-row.role-tool { border-left-color: var(--muted); }
    .metaops-msg-row.role-steer { border-left-color: var(--warn); }
    .metaops-msg-row.role-exit { border-left-color: var(--danger); }
    .metaops-msg-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 11px;
      color: var(--muted);
    }
    .metaops-msg-preview {
      font-size: 13px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .metaops-msg-row.expanded .metaops-msg-preview {
      white-space: pre-wrap;
      word-break: break-word;
    }
    .row-hover-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.12s ease;
    }
    .metaops-session-row:hover .row-hover-actions,
    .metaops-session-row:focus-within .row-hover-actions,
    .metaops-msg-row:hover .row-hover-actions,
    .metaops-msg-row:focus-within .row-hover-actions {
      opacity: 1;
      pointer-events: auto;
    }
    .metaops-op-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding-top: 8px;
      border-top: 1px solid var(--border);
    }
    .metaops-preview-box {
      display: none;
      padding: 12px;
      border-radius: 4px;
      border: 1px solid var(--focus);
      background: var(--sidebar-bg);
      flex-direction: column;
      gap: 8px;
    }
    .metaops-advanced > summary {
      cursor: pointer;
      font-size: 11px;
      letter-spacing: 0.04em;
      color: var(--muted);
      padding: 4px 0;
      user-select: none;
    }
    .metaops-advanced-body {
      margin-top: 12px;
    }
    .pp-tag { font-size: 11px; color: var(--muted); border: 1px solid var(--border); border-radius: 3px; padding: 0 4px; line-height: 16px; }
    .pp-end { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
    .pp-actions { display: flex; gap: 4px; opacity: 0; transition: opacity 0.12s; }
    .pp-row:hover .pp-actions, .pp-row:focus-within .pp-actions { opacity: 1; }
    .pp-empty, .pp-error { font-size: 12px; color: var(--muted); padding: 6px 8px; }
    .pp-error { color: var(--danger); }
    .pp-form { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid var(--border); border-radius: 6px; margin-top: 4px; }
    .pp-form-title { font-size: 13px; font-weight: 600; color: var(--fg); }
    .pp-field { display: flex; align-items: center; gap: 8px; }
    .pp-field label { width: 88px; flex-shrink: 0; font-size: 12px; color: var(--muted); }
    .pp-field input { flex: 1; min-width: 0; }
    .pp-chips { display: none; flex-wrap: wrap; gap: 4px; padding-left: 96px; }
    .pp-chip { font-size: 11px; font-family: var(--mono); background: transparent; color: var(--muted); border: 1px dashed var(--border); border-radius: 3px; padding: 1px 6px; cursor: pointer; }
    .pp-chip:hover { color: var(--fg); border-color: var(--focus); }
    .pp-form-actions { display: flex; gap: 8px; justify-content: flex-end; }
    .pp-install { display: flex; gap: 8px; align-items: center; margin-top: 4px; }
    .pp-install input { flex: 1; min-width: 0; }
    .pp-switch { position: relative; width: 26px; height: 14px; border-radius: 7px; border: 1px solid var(--border); background: var(--input-bg); cursor: pointer; padding: 0; flex-shrink: 0; }
    .pp-switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 8px; height: 8px; border-radius: 50%; background: var(--muted); transition: left 0.12s; }
    .pp-switch.on { background: var(--accent); border-color: var(--accent); }
    .pp-switch.on::after { left: 14px; background: var(--accent-fg); }
    .pp-switch:disabled { opacity: 0.5; cursor: default; }
    .pp-log summary { font-size: 12px; color: var(--muted); cursor: pointer; padding: 4px 0; }
    .pp-log .log-box { height: 140px; white-space: pre-wrap; margin-top: 4px; }
  </style>
</head>
<body>
  <div class="app-shell">
    <!-- 左侧垂直导航栏 -->
    <aside class="left-nav">
      <div class="nav-brand">
        <div class="nav-brand-title">UniAgents</div>
        <div class="nav-brand-status">
          <span class="dot idle" id="navOnlineDot"></span>
          <span id="navServerStatus">连接中...</span>
        </div>
      </div>

      <div class="nav-group-label">控制</div>
      <nav class="nav-list" aria-label="控制中心导航">
        <button class="nav-item active" id="navMeta" data-section="meta">
          <span class="nav-item-left">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2" y="2" width="5" height="5" rx="1"/>
              <rect x="9" y="2" width="5" height="5" rx="1"/>
              <rect x="2" y="9" width="5" height="5" rx="1"/>
              <path d="M9 11.5h5M11.5 9v5"/>
            </svg>
            <span>监督树</span>
          </span>
          <span class="nav-badge" id="navBadgeMeta">0</span>
        </button>

        <button class="nav-item" id="navMetaops" data-section="metaops">
          <span class="nav-item-left">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 4h10M3 8h6M3 12h10"/>
              <circle cx="12" cy="8" r="2"/>
            </svg>
            <span>会话操作</span>
          </span>
          <span class="nav-badge" id="navBadgeMetaops">0</span>
        </button>

        <button class="nav-item" id="navPresets" data-section="presets">
          <span class="nav-item-left">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M8 2l6 3-6 3-6-3 6-3z"/>
              <path d="M2 8l6 3 6-3"/>
              <path d="M2 11l6 3 6-3"/>
            </svg>
            <span>预设与插件</span>
          </span>
        </button>

        <button class="nav-item" id="navSettings" data-section="settings">
          <span class="nav-item-left">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="8" cy="8" r="2.4"/>
              <path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2"/>
            </svg>
            <span>模型设置</span>
          </span>
        </button>

        <div class="nav-group-label" style="padding-left: 6px;">观测</div>

        <button class="nav-item" id="navTelemetry" data-section="telemetry">
          <span class="nav-item-left">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2 12.5h12M3.5 10l3-3.5 2.5 2 3.5-4.5"/>
            </svg>
            <span>遥测</span>
          </span>
          <span class="nav-badge" id="navBadgeTelemetry">0</span>
        </button>
      </nav>

      <div class="nav-footer">
        <div class="nav-server-url" id="navServerUrl">server: auto</div>
        <button class="btn btn-sm" id="btnNavRefresh" title="刷新全部状态">刷新</button>
      </div>
    </aside>

    <!-- 右侧主操作区 -->
    <main class="main-stage">
      <!-- ==================== 1. 监督树 (meta · 默认首屏) ==================== -->
      <section class="section-pane active" id="panelMeta">
        <div class="pid0-wrap">
          <div class="pid0-bar">
            <div class="pid0-left">
              <span class="bar-label" title="PID 0 看门狗">看门狗</span>
              <span class="pill ok" id="metaPid0Badge">检测中</span>
              <span class="muted-text" id="metaPid0Stats">Slot: 0 · 运行: 0 · 崩溃: 0</span>
            </div>
            <div class="pid0-actions">
              <button class="btn btn-sm" id="btnMetaRefresh">刷新</button>
              <button class="btn btn-sm" id="btnMetaOpenMetaops" title="切换到会话操作（激活/静默/归档、剪裁、压缩、分叉与恢复）">会话操作</button>
            </div>
          </div>
          <div class="dsh-kernel-bar" id="metaDshPanel">
            <div class="dsh-kernel-left">
              <span class="dot idle" id="metaDshHealthDot"></span>
              <span class="bar-label" title="DSH 微内核">DSH</span>
              <span class="pill" id="metaDshHealthBadge">待探活</span>
              <span class="mono-chip" id="metaDshVersion">v-</span>
              <span class="mono-chip" id="metaDshProfile">union-micro-kernel</span>
              <span class="mono-chip model" id="metaDshActiveSlot">slot-a</span>
              <span class="dsh-kernel-info" id="metaDshInfo">engine: - · profile: union-micro-kernel · activeSlot: -</span>
            </div>
            <div class="pid0-actions">
              <button class="btn btn-sm" id="btnDshProbe" title="探活 DSH 微内核">探活</button>
              <button class="btn btn-sm" id="btnDshSwitchSlot" title="在 Slot A / B 之间切换">切换槽位</button>
            </div>
          </div>
        </div>
        <div class="meta-toast" id="metaToast"></div>

        <div class="meta-workspace">
          <!-- 左栏：Actor 监督树 (.um 大纲) -->
          <div class="meta-tree-pane">
            <div class="pane-subhead">
              <span title="Actor 监督树 (.um 大纲)">监督树</span>
            </div>
            <div class="spawn-box">
              <label class="spawn-box-label" for="metaNewSlotModel" title="按 Enter / Tab 新建会话时默认使用的模型">新建默认模型</label>
              <select id="metaNewSlotModel" aria-label="新建默认模型">
                <option value="" disabled selected>请先在「设置」中注册 Provider</option>
              </select>
            </div>
            <div class="slot-tree" id="metaSlotTree" tabindex="0" role="tree" aria-label="Actor 监督树大纲"></div>
            <div class="tree-hint-bar" id="metaTreeHintBar">Tab 子会话 · Enter 新根/平级会话 · Shift+Tab 升级 · F2 改名 · ↑↓←→ 导航/折叠</div>
          </div>

          <!-- 右栏：当前节点概览、调度与纪元事件 -->
          <div class="meta-detail-pane">
            <div class="card">
              <div class="card-head">
                <div>
                  <div class="title-inline">
                    <span class="slot-heading" id="metaSelectedName">未选择会话</span>
                    <span class="mono-chip model" id="metaSelectedEpochBadge">Epoch #-</span>
                    <span class="pill IDLE" id="metaSelectedStatus">-</span>
                  </div>
                  <div class="muted-text" id="metaSelectedSub" style="margin-top: 4px;"></div>
                </div>
                <div class="controls-row">
                  <button class="btn btn-secondary btn-sm" id="btnMetaOpenInSidebar">在侧边栏对话</button>
                  <button class="btn btn-sm" id="btnMetaSimulateCrash" title="调试：模拟 Slot 崩溃">模拟崩溃</button>
                </div>
              </div>

              <div class="spec-badges" id="metaSpecBadges"></div>
            </div>

            <!-- 纪元时间轴 & 监督事件日志 -->
            <div class="grid-2">
              <div class="card">
                <div class="card-title">纪元历史</div>
                <div class="timeline-box" id="metaEpochTimeline"></div>
                <div class="ptr-preview" id="metaPointerPreview"></div>
              </div>

              <div class="card">
                <div class="card-title">监督事件</div>
                <div class="timeline-box" id="metaSupervisionLog"></div>
                <div class="meta-stream" id="metaMessageStream"></div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- ==================== 1b. 会话操作 (metaops · 合并归档与元操作) ==================== -->
      <section class="section-pane" id="panelMetaops">
        <div class="page-header">
          <div class="title-inline">
            <div class="page-title">会话操作</div>
            <span class="muted-text" id="metaopsSessionCount">0 个会话</span>
          </div>
          <div class="controls-row">
            <button class="btn btn-sm" id="btnMetaopsRefresh">刷新</button>
            <button class="btn btn-sm" id="btnMetaViewUm">.um 大纲</button>
            <button class="btn btn-sm" id="btnPurgeExpired" title="清理全部已过期归档会话">清理过期</button>
            <span class="divider-v"></span>
            <button class="btn btn-sm" id="btnMetaPid0Recover" title="PID 0 恢复崩溃 Slot (recover)">恢复</button>
            <button class="btn btn-sm" id="btnMetaPid0Rollback" title="回滚至归档 Epoch (rollback)">回滚</button>
            <button class="btn btn-sm" id="btnMetaPid0ResetEnv" title="重置安全环境 (reset_env)">重置环境</button>
          </div>
        </div>

        <div class="um-modal-drawer" id="metaUmModal" style="display: none; margin: 0 16px 8px;">
          <div class="card-head">
            <span class="card-title">.um 大纲同步</span>
            <div class="controls-row">
              <button class="btn btn-sm" id="btnMetaCopyUm">复制 .um</button>
              <button class="btn btn-secondary btn-sm" id="btnMetaSyncUm">从 .um 同步</button>
              <button class="btn btn-sm" id="btnMetaCloseUm">关闭</button>
            </div>
          </div>
          <textarea id="metaUmTextarea" class="um-editor-textarea" spellcheck="false" placeholder="每层缩进 2 个空格，如:&#10;Coordinator [IDLE · Epoch #1 · deepseek/deepseek-reasoner]&#10;  Worker [IDLE · Epoch #1 · deepseek/deepseek-chat]"></textarea>
        </div>

        <div class="meta-toast" id="metaopsToast"></div>

        <div class="metaops-workspace">
          <!-- 左栏：3 态会话列表（激活 / 静默 / 归档） -->
          <div class="metaops-list-pane">
            <div class="metaops-search-box">
              <input id="metaopsSearchInput" placeholder="搜索会话、预设或消息 (/)" aria-label="搜索会话" />
              <div class="session-filter-pills" id="metaopsStateFilters" role="tablist" aria-label="会话状态筛选">
                <button type="button" class="session-filter-pill active" id="btnFilterAll" data-session-filter="all">全部 <span id="countFilterAll">0</span></button>
                <button type="button" class="session-filter-pill" id="btnFilterActive" data-session-filter="active" title="侧边栏正在连接该会话">激活 <span id="countFilterActive">0</span></button>
                <button type="button" class="session-filter-pill" id="btnFilterSilent" data-session-filter="silent" title="未被连接但未丢弃的会话">静默 <span id="countFilterSilent">0</span></button>
                <button type="button" class="session-filter-pill" id="btnFilterArchived" data-session-filter="archived" title="进入丢弃缓存的已归档会话">归档 <span id="countFilterArchived">0</span></button>
              </div>
            </div>
            <div class="metaops-session-list" id="metaopsSessionList" tabindex="0" role="listbox" aria-label="已存储会话列表"></div>
          </div>

          <!-- 右栏：消息时间轴、剪裁、区间压缩、定点分叉与归档管理 -->
          <div class="metaops-detail-pane">
            <div class="card">
              <div class="card-head">
                <div>
                  <div class="title-inline">
                    <span class="slot-heading" id="metaopsSelectedName">未选择会话</span>
                    <select id="metaopsEpochSelect" aria-label="选择纪元"></select>
                    <span class="pill state-silent" id="metaopsSelectedStatus">-</span>
                  </div>
                  <div class="muted-text" id="metaopsTokenStats" style="margin-top: 4px;">请选择左侧会话查看消息时间轴</div>
                </div>
                <div class="controls-row" id="metaopsHeaderActions">
                  <button class="btn btn-primary btn-sm" id="btnMetaopsActivate" style="display: none;" title="在侧边栏连接并激活该会话">激活到侧边栏</button>
                  <button class="btn btn-primary btn-sm" id="btnMetaopsResume" style="display: none;" title="从归档恢复会话">恢复会话</button>
                  <button class="btn btn-sm" id="btnMetaopsArchive" style="display: none;" title="归档该会话至丢弃缓存">归档</button>
                  <button class="btn btn-danger btn-sm" id="btnMetaopsPurge" style="display: none;" title="彻底清除该归档会话">彻底清除</button>
                </div>
              </div>
            </div>

            <!-- 消息时间轴 + 剪裁 / 区间压缩控制 -->
            <div class="card" id="metaopsTimelineCard">
              <div class="card-head">
                <div class="title-inline">
                  <span class="card-title">消息时间轴</span>
                  <span class="mono-chip" id="metaopsRangeBadge">全部消息</span>
                </div>
                <div class="controls-row">
                  <button class="btn btn-sm" id="btnMetaopsClearRange">清除选区</button>
                  <button class="btn btn-sm" id="btnMetaopsTrimUntil" title="无损截断至所选消息，旧纪元经 SUPERSEDES 保留">截断至此</button>
                  <button class="btn btn-sm" id="btnMetaopsTrimDrop" title="无损移除所选区间，旧纪元经 SUPERSEDES 保留">移除区间</button>
                </div>
              </div>

              <div class="metaops-timeline" id="metaopsMessageTimeline"></div>

              <div class="metaops-op-bar">
                <select id="metaopsCompactStrategy" aria-label="压缩策略">
                  <option value="agentic" selected>agentic (语义摘要)</option>
                  <option value="pointer_fold">pointer_fold (指针折叠可召回)</option>
                  <option value="identity">identity (全量原样)</option>
                </select>
                <input id="metaopsCompactInstruction" placeholder="压缩指令（可选，如：保留关键决策与文件路径）" style="flex: 1; min-width: 180px;" />
                <button class="btn btn-sm" id="btnMetaopsCompactPreview" title="干跑预览压缩摘要与 Token 节省">预览压缩</button>
                <button class="btn btn-secondary btn-sm" id="btnMetaopsCompactApply" title="应用区间压缩生成新 Epoch">应用压缩</button>
              </div>

              <div class="metaops-preview-box" id="metaopsCompactPreviewBox">
                <div class="card-head">
                  <span class="bar-label">压缩预览</span>
                  <div class="controls-row">
                    <span class="mono-chip" id="metaopsCompactPreviewStats">0 → 0 tok</span>
                    <button class="btn btn-secondary btn-sm" id="btnMetaopsCompactConfirm">确认应用</button>
                    <button class="btn btn-sm" id="btnMetaopsCompactDismiss">关闭</button>
                  </div>
                </div>
                <div class="muted-text" id="metaopsCompactPreviewSummary"></div>
              </div>
            </div>

            <!-- 迁移自监督树的高级元操作表单：属性变换 (transform) & 纪元分叉 (fork) -->
            <details class="metaops-advanced" id="metaopsAdvancedForms">
              <summary>属性变换与纪元分叉</summary>
              <div class="metaops-advanced-body grid-2">
                <div class="card" id="cardTransform">
                  <div class="card-title" title="停机 → compact → 归档旧 Epoch → 创建新 Epoch (SUPERSEDES) → 排空邮箱">属性变换</div>
                  <div class="form-row">
                    <label for="metaTxProvider">Provider</label>
                    <input id="metaTxProvider" placeholder="deepseek" />
                    <label for="metaTxModelId" style="min-width: 56px;">Model</label>
                    <input id="metaTxModelId" placeholder="deepseek-chat" />
                  </div>
                  <div class="form-row">
                    <label for="metaTxThinking">思考深度</label>
                    <select id="metaTxThinking">
                      <option value="off">off</option>
                      <option value="medium" selected>medium</option>
                      <option value="high">high</option>
                    </select>
                    <label for="metaTxStopUrgency" style="min-width: 64px;">停机紧急度</label>
                    <select id="metaTxStopUrgency">
                      <option value="step" selected>step (步末)</option>
                      <option value="immediate">immediate (强停)</option>
                      <option value="turn">turn (轮末)</option>
                    </select>
                  </div>
                  <div class="form-row">
                    <label for="metaTxSkills">Skills</label>
                    <input id="metaTxSkills" placeholder="逗号分隔，如 union-micro-kernel" />
                  </div>
                  <div class="form-row">
                    <label for="metaTxPlugins">Plugins</label>
                    <input id="metaTxPlugins" placeholder="逗号分隔，如 uniagents-meta" />
                  </div>
                  <div class="form-row">
                    <label for="metaTxMcpServers">MCP Servers</label>
                    <input id="metaTxMcpServers" placeholder="逗号分隔，如 uni-mcp" />
                  </div>
                  <div class="form-row">
                    <label for="metaTxTools">Tools</label>
                    <input id="metaTxTools" placeholder="逗号分隔，如 vault_read, ptc_execute" />
                  </div>
                  <div class="form-row">
                    <label for="metaTxCompactStrategy">Compact 策略</label>
                    <select id="metaTxCompactStrategy">
                      <option value="agentic" selected>agentic (语义摘要)</option>
                      <option value="pointer_fold">pointer_fold (指针折叠可召回)</option>
                      <option value="identity">identity (全量原样)</option>
                    </select>
                    <label for="metaTxActor" style="min-width: 44px;">Actor</label>
                    <select id="metaTxActor">
                      <option value="user" selected>user</option>
                      <option value="supervisor">supervisor</option>
                      <option value="self">self</option>
                    </select>
                    <label style="min-width: auto; display: inline-flex; align-items: center; gap: 4px;">
                      <input type="checkbox" id="metaTxApproved" style="flex: none; min-width: auto;" />
                      approved
                    </label>
                  </div>
                  <button class="btn btn-secondary" id="btnMetaTransform" title="原子属性变换 (transform)">执行变换</button>
                </div>

                <div class="card" id="cardFork">
                  <div class="card-title" title="从活跃或历史归档 Epoch 无损派生新 Slot (FORKED_FROM)">分叉</div>
                  <div class="form-row">
                    <label for="metaForkSource">源 Epoch</label>
                    <select id="metaForkSource"></select>
                  </div>
                  <div class="form-row">
                    <label for="metaForkCompactStrategy">Compact 策略</label>
                    <select id="metaForkCompactStrategy">
                      <option value="identity" selected>identity (全量原样)</option>
                      <option value="agentic">agentic (语义摘要)</option>
                      <option value="pointer_fold">pointer_fold (指针折叠)</option>
                    </select>
                  </div>
                  <div class="form-row">
                    <label for="metaForkName">新会话名称</label>
                    <input id="metaForkName" placeholder="新会话名称" />
                  </div>
                  <button class="btn btn-secondary" id="btnMetaFork" title="独立复制新会话 (fork)">分叉为新会话</button>
                </div>
              </div>
            </details>
          </div>
        </div>
      </section>

      <!-- ==================== 2. 模型与服务设置 (settings) ==================== -->
      <section class="section-pane" id="panelSettings">
        <div class="page-header">
          <div>
            <div class="page-title">模型设置</div>
          </div>
          <button class="btn btn-sm" id="btnRefreshDshProviders" title="重新从 DSH 拉取全部 Provider 与凭证状态">刷新 Providers</button>
        </div>

        <div class="scroll-pane">
          <div class="settings-grid">
            <div class="card">
              <div class="card-title">Server 连接</div>
              <div class="settings-row">
                <label for="settingsServerUrl">Server URL</label>
                <input id="settingsServerUrl" placeholder="auto 或 http://127.0.0.1:7800" title="auto 自动发现活跃实例，或填写 http://host:port" style="min-width: 280px; flex: 1;" />
                <button class="btn btn-secondary" id="btnSaveServerUrl">保存并重连</button>
                <span class="pill" id="serverHealthBadge">检测中...</span>
              </div>
              <div class="muted-text" id="serverResolvedUrl"></div>
            </div>

            <div class="card" id="dshProvidersCard">
              <div class="settings-row" style="justify-content: space-between;">
                <div class="card-title" style="margin: 0;">DSH Providers &amp; Models</div>
                <span class="pill" id="dshDefaultModelBadge">默认模型：自动选择</span>
              </div>
              <div class="muted-text" id="dshProvidersSubtitle">正在加载 DSH Provider 目录...</div>
              <div class="meta-toast" id="dshSettingsToast"></div>

              <div>
                <div class="muted-text" style="margin-bottom: 6px;">已配置凭证的 Providers（点击快速切换）</div>
                <div class="dsh-provider-chips" id="dshConfiguredProviders">
                  <span class="muted-text">暂无已配置凭证的 Provider</span>
                </div>
              </div>

              <div class="settings-row">
                <label for="dshProviderSearch">搜索 Provider</label>
                <input id="dshProviderSearch" placeholder="按名称或 ID 过滤全部 DSH Providers（如 zai-coding-cn / deepseek / qwen / kimi / google）" style="min-width: 280px; flex: 1;" />
              </div>

              <div class="settings-row">
                <label for="dshProviderSelect">选择 Provider</label>
                <select id="dshProviderSelect" style="min-width: 260px; flex: 1;"></select>
                <span class="dsh-badge-unconfigured" id="dshProviderCredBadge">[未配置]</span>
              </div>

              <div class="dsh-meta-kv" id="dshProviderMetaBox">
                <div><span class="muted-text">官方 Base URL：</span><code id="dshProviderBaseUrl">-</code></div>
                <div><span class="muted-text">环境变量：</span><code id="dshProviderEnvVar">-</code></div>
              </div>

              <div class="settings-row">
                <label for="dshModelSelect">选择模型</label>
                <select id="dshModelSelect" style="min-width: 260px; flex: 1;"></select>
                <button class="btn btn-primary" id="btnDshSetDefaultModel">设为默认模型</button>
                <button class="btn btn-secondary" id="btnDshProbeProvider">测试连通性</button>
              </div>

              <div class="dsh-probe-box" id="dshProbeResult"></div>

              <div class="apikey-zone" id="dshCredZone">
                <div class="card-title" title="通过 agents.dsh.setCredential 写入 DSH 凭证库，绝不明文回显">API Key 凭证（写入 DSH）</div>
                <div class="settings-row">
                  <input id="dshApiKeyInput" type="password" placeholder="输入所选 Provider 的 API Key" style="flex: 1; min-width: 240px;" />
                  <button class="btn" id="btnToggleDshApiKeyVis" title="显示 / 隐藏">显示</button>
                  <button class="btn btn-secondary" id="btnSaveDshApiKey" title="保存至 DSH 凭证库">保存到 DSH</button>
                </div>
                <div class="muted-text" id="dshApiKeyHint">选择任意 Provider 后输入密钥即可生效，无需手动填写 Base URL 或环境变量名。</div>
              </div>
            </div>

            <div class="card">
              <div class="card-title">就绪自检</div>
              <div class="settings-row">
                <button class="btn btn-secondary" id="btnRunCheck" title="Server → DSH Provider 目录 → API Key → Provider Endpoint">运行自检</button>
              </div>
              <div class="check-list" id="settingsCheckResult">
                <div class="muted-text">尚未运行</div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- ==================== 2b. DSH 预设与插件 (presets) ==================== -->
      <section class="section-pane" id="panelPresets">
        <div class="page-header">
          <div>
            <div class="page-title">预设与插件</div>
          </div>
          <button class="btn btn-sm" id="btnPresetsRefresh" title="刷新预设与插件">刷新</button>
        </div>
        <div class="meta-toast" id="presetsToast"></div>

        <div class="scroll-pane">
          <div class="pp-section" id="presetSection">
            <div class="pp-head">
              <span class="pp-label" title="DSH Agent 预设：会话创建时使用的模型、技能、插件与工具组合">预设</span>
              <button class="btn btn-secondary btn-sm" id="btnPresetNew">新建</button>
            </div>
            <div class="pp-list" id="presetList"><div class="pp-empty">加载中...</div></div>
            <div class="pp-form" id="presetForm" style="display: none;">
              <div class="pp-form-title" id="presetFormTitle">新建预设</div>
              <div class="pp-field"><label for="presetFormId">ID</label><input id="presetFormId" placeholder="小写字母、数字与连字符" /></div>
              <div class="pp-field"><label for="presetFormName">名称</label><input id="presetFormName" /></div>
              <div class="pp-field"><label for="presetFormDesc">描述</label><input id="presetFormDesc" /></div>
              <div class="pp-field"><label for="presetFormModel">模型</label><input id="presetFormModel" placeholder="留空使用默认模型" /></div>
              <div class="pp-field"><label for="presetFormSkills">技能</label><input id="presetFormSkills" placeholder="逗号分隔" /></div>
              <div class="pp-chips" id="presetSkillSuggest"></div>
              <div class="pp-field"><label for="presetFormPlugins">插件</label><input id="presetFormPlugins" placeholder="逗号分隔" /></div>
              <div class="pp-field"><label for="presetFormMcp">MCP 服务</label><input id="presetFormMcp" placeholder="逗号分隔" /></div>
              <div class="pp-field"><label for="presetFormTools">工具</label><input id="presetFormTools" placeholder="逗号分隔" /></div>
              <div class="kernel-policy-bar" id="presetKernelBar">
                <span class="bar-label">Kernel 策略</span>
                <div class="kernel-policy-grid">
                  <label class="kernel-toggle-item"><input type="checkbox" id="presetFormKernelEnabled" /><span>启用 Kernel</span></label>
                  <select class="kernel-select-inline" id="presetFormKernelId" aria-label="预设 Kernel 选择">
                    <option value="python-default">python-default</option>
                    <option value="python-sandbox">python-sandbox</option>
                  </select>
                  <label class="kernel-toggle-item" title="开启为保持会话，关闭为无状态"><input type="checkbox" id="presetFormKernelPersistent" checked /><span>保持会话</span></label>
                  <label class="kernel-toggle-item"><input type="checkbox" id="presetFormKernelBash" /><span>允许 Bash</span></label>
                  <label class="kernel-toggle-item"><input type="checkbox" id="presetFormKernelNetwork" /><span>允许网络</span></label>
                  <label class="kernel-toggle-item"><input type="checkbox" id="presetFormKernelFileWrite" checked /><span>允许写文件</span></label>
                </div>
              </div>
              <div class="pp-form-actions">
                <button class="btn btn-sm" id="btnPresetCancel">取消</button>
                <button class="btn btn-primary btn-sm" id="btnPresetSave">保存</button>
              </div>
            </div>
          </div>

          <div class="pp-section" id="pluginSection">
            <div class="pp-head">
              <span class="pp-label">插件</span>
              <span class="pp-meta" id="pluginProfile"></span>
            </div>
            <div class="pp-list" id="pluginList"><div class="pp-empty">加载中...</div></div>
            <div class="pp-install">
              <input id="pluginSpecInput" placeholder="npm 包名、版本或本地路径" />
              <button class="btn btn-secondary btn-sm" id="btnPluginInstall">安装</button>
            </div>
            <details class="pp-log" id="pluginLogDetails" style="display: none;">
              <summary>操作日志</summary>
              <pre class="log-box" id="pluginLog"></pre>
            </details>
          </div>
        </div>
      </section>

      <!-- ==================== 3. 遥测与记忆图谱 (telemetry) ==================== -->
      <section class="section-pane" id="panelTelemetry">
        <div class="page-header">
          <div>
            <div class="page-title">遥测</div>
          </div>
          <div class="controls-row">
            <button class="btn btn-sm" id="btnRefreshMemories" title="刷新持久化记忆">刷新</button>
            <button class="btn btn-primary btn-sm" id="btnInspectMemoryGraph" title="检视 Pointer Cypher 记忆图谱">记忆图谱</button>
          </div>
        </div>

        <div class="scroll-pane">
          <div class="kpi-grid">
            <div class="kpi-card">
              <div class="kpi-label">并发活跃会话</div>
              <div class="kpi-value" id="statActiveCount">0</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">会话总数</div>
              <div class="kpi-value" id="statTotalCount">0</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">Token 消耗总量</div>
              <div class="kpi-value" id="statTotalTokens">0</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">会话估算内存</div>
              <div class="kpi-value" id="statTotalMemory">0 MB</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">持久化记忆条目</div>
              <div class="kpi-value" id="statPersistedMemory">0</div>
            </div>
          </div>

          <div class="card">
            <div class="subtab-bar">
              <button class="subtab-btn active" id="subTabTelemetrySessions" data-telemetry-tab="sessions">会话与日志</button>
              <button class="subtab-btn" id="subTabTelemetryGantt" data-telemetry-tab="gantt">甘特图</button>
              <button class="subtab-btn" id="subTabTelemetryCloud" data-telemetry-tab="cloud">词云</button>
              <span class="subtab-spacer"></span>
              <button class="btn btn-sm" id="btnOpenUniLabChanges" title="在 UniLab 面板查看文件变更柱状图">在 UniLab 查看变更柱状图</button>
            </div>

            <!-- 子视图：会话与日志 -->
            <div id="viewTelemetrySessions">
              <div class="session-split">
                <div class="session-mini-list" id="telemetrySessionList"></div>
                <div style="display: flex; flex-direction: column; gap: 8px;">
                  <div class="card-head">
                    <strong id="telemetrySessionTitle">未选择会话</strong>
                    <span class="muted-text" id="telemetrySessionMeta"></span>
                  </div>
                  <div class="log-box" id="telemetryLogBox"></div>
                </div>
              </div>
            </div>

            <!-- 子视图：三轨甘特图 -->
            <div id="viewTelemetryGantt" style="display: none;">
              <div class="filter-bar" style="margin-bottom: 10px;">
                <label for="ganttAgentFilter">目标 Agent</label>
                <select id="ganttAgentFilter"><option value="*">合并全量</option></select>
                <div class="gantt-mode-seg" id="dashGanttModeSeg" role="group" aria-label="甘特图布局模式">
                  <button class="gantt-mode-btn active" id="btnDashGanttModeTime" data-dash-gantt-mode="time" aria-pressed="true" title="按真实起止时间比例排布">按时间长度</button>
                  <button class="gantt-mode-btn" id="btnDashGanttModeSteps" data-dash-gantt-mode="steps" aria-pressed="false" title="每步等宽顺序排布，便于检视短工具/思考步骤">按执行步数</button>
                </div>
              </div>
              <div class="gantt-chart" id="ganttChart"></div>
            </div>

            <!-- 子视图：词云 -->
            <div id="viewTelemetryCloud" style="display: none;">
              <div class="filter-bar" style="margin-bottom: 10px;">
                <label for="cloudAgentFilter">Agent 范围</label>
                <select id="cloudAgentFilter"><option value="*">全部 Agent</option></select>
                <label for="cloudTimeFilter">时间窗口</label>
                <select id="cloudTimeFilter">
                  <option value="300000">最近 5 分钟</option>
                  <option value="3600000">最近 1 小时</option>
                  <option value="86400000">最近 24 小时</option>
                  <option value="0">全部历史</option>
                </select>
                <label for="cloudModeFilter">分词模式</label>
                <select id="cloudModeFilter">
                  <option value="natural">自然分词</option>
                  <option value="monitored">关键词监控</option>
                </select>
              </div>
              <div class="word-cloud-canvas" id="wordCloudCanvas"></div>
            </div>
          </div>

          <!-- Phase 3C 持久化历史记忆 -->
          <div class="card">
            <div class="card-head">
              <div class="title-inline">
                <span class="card-title" title="DB + Pointer">持久化记忆</span>
              </div>
            </div>
            <div class="log-box" id="persistedMemoryBox" style="height: 170px;"></div>
          </div>
        </div>
      </section>
    </main>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const SG = (${createSidebarGantt.toString()})();
    const SSM = (${createSessionStateModel.toString()})();

    const persistedDashUi = (vscode.getState && vscode.getState()) || {};
    let dashGanttMode = persistedDashUi.dashGanttMode === 'steps' ? 'steps' : 'time';
    let dashGanttLayout = null;
    function saveDashUiState() {
      if (vscode.setState) vscode.setState({ dashGanttMode });
    }

    let availableKernels = [
      { id: 'python-default', name: 'python-default', language: 'python', persistentSession: true, allowBash: true, allowNetwork: false, allowFileWrite: true, builtin: true },
      { id: 'python-sandbox', name: 'python-sandbox', language: 'python', persistentSession: false, allowBash: false, allowNetwork: false, allowFileWrite: false, builtin: true },
    ];
    const presetCollapsedIds = new Set();
    const pluginGroupCollapsed = new Set();

    function populateKernelSelects() {
      const list = Array.isArray(availableKernels) && availableKernels.length
        ? availableKernels
        : [{ id: 'python-default', name: 'python-default' }, { id: 'python-sandbox', name: 'python-sandbox' }];
      ['presetFormKernelId'].forEach(selId => {
        const sel = document.getElementById(selId);
        if (!sel) return;
        const prev = sel.value;
        sel.innerHTML = list.map(k =>
          '<option value="' + escapeHtml(k.id) + '">' + escapeHtml(k.name || k.id) + (k.language ? (' (' + escapeHtml(k.language) + ')') : '') + '</option>'
        ).join('');
        if (prev && list.some(k => k.id === prev)) sel.value = prev;
      });
    }

    function fillKernelPolicyControls(prefix, kp) {
      const policy = (kp && typeof kp === 'object') ? kp : {};
      const enEl = document.getElementById(prefix + 'KernelEnabled');
      const idEl = document.getElementById(prefix + 'KernelId');
      const perEl = document.getElementById(prefix + 'KernelPersistent');
      const bashEl = document.getElementById(prefix + 'KernelBash');
      const netEl = document.getElementById(prefix + 'KernelNetwork');
      const fwEl = document.getElementById(prefix + 'KernelFileWrite');
      if (enEl) enEl.checked = Boolean(policy.enabled);
      if (idEl) {
        const kid = policy.kernelId || (availableKernels[0] && availableKernels[0].id) || 'python-default';
        if (kid && !Array.from(idEl.options || []).some(o => o.value === kid)) {
          const opt = document.createElement('option');
          opt.value = kid;
          opt.text = kid;
          idEl.appendChild(opt);
        }
        idEl.value = kid;
      }
      if (perEl) perEl.checked = policy.persistentSession !== false;
      if (bashEl) bashEl.checked = Boolean(policy.allowBash);
      if (netEl) netEl.checked = Boolean(policy.allowNetwork);
      if (fwEl) fwEl.checked = policy.allowFileWrite !== false;
    }

    function readKernelPolicyControls(prefix) {
      const enEl = document.getElementById(prefix + 'KernelEnabled');
      const idEl = document.getElementById(prefix + 'KernelId');
      const perEl = document.getElementById(prefix + 'KernelPersistent');
      const bashEl = document.getElementById(prefix + 'KernelBash');
      const netEl = document.getElementById(prefix + 'KernelNetwork');
      const fwEl = document.getElementById(prefix + 'KernelFileWrite');
      const kernelId = idEl ? String(idEl.value || '').trim() : '';
      return {
        enabled: Boolean(enEl && enEl.checked),
        ...(kernelId ? { kernelId } : {}),
        persistentSession: perEl ? Boolean(perEl.checked) : true,
        allowBash: Boolean(bashEl && bashEl.checked),
        allowNetwork: Boolean(netEl && netEl.checked),
        allowFileWrite: fwEl ? Boolean(fwEl.checked) : true,
      };
    }

    function formatKernelPolicySummary(kp) {
      if (!kp || !kp.enabled) return '未启用';
      const flags = [
        kp.kernelId || 'python-default',
        kp.persistentSession !== false ? '保持会话' : '无状态',
      ];
      if (kp.allowBash) flags.push('Bash');
      if (kp.allowNetwork) flags.push('网络');
      if (kp.allowFileWrite !== false) flags.push('写文件');
      return flags.join(' · ');
    }

    let currentSection = '${safeInitialSection}';
    let currentTelemetryTab = 'sessions';
    let rawSessions = [];
    let selectedTelemetryAgentId = '';
    let persistedMemories = [];
    let lostBufferSessions = [];

    // 设置状态（DSH 原生 Providers & Models）
    let settingsState = null;
    let dshProviders = [];
    let selectedDshProviderId = '';
    let selectedDshModelId = '';
    let dshProviderQuery = '';

    // 元操作状态
    let metaSlots = [];
    let metaSelectedSlotId = '';
    let metaSelectedDetail = null;
    let metaPid0Report = null;
    let metaDshKernel = null;
    let metaLastPrefilledEpochId = '';
    const metaCollapsedSlotIds = new Set();
    let metaTreeInlineDraft = null;
    let metaPendingRenameAfterSpawn = false;
    let metaPrevSlotIds = new Set();
    let metaUmOpen = false;
    let metaUmTextCache = '';
    let metaInlineHandled = false;

    function escapeHtml(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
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

    function parseCommaList(val) {
      return String(val || '')
        .split(/[,，]/)
        .map(s => s.trim())
        .filter(Boolean);
    }

    // ---------- 左侧导航切换 ----------

    function switchSection(section, focusHint) {
      let target =
        section === 'metaops' ||
        section === 'settings' ||
        section === 'presets' ||
        section === 'telemetry'
          ? section
          : section === 'archive'
            ? 'metaops'
            : 'meta';
      if (section === 'archive' || (target === 'metaops' && focusHint === 'archived')) {
        metaopsStateFilter = 'archived';
      } else if (target === 'metaops' && (focusHint === 'all' || focusHint === 'active' || focusHint === 'silent')) {
        metaopsStateFilter = focusHint;
      } else if (section === 'metaops' && !focusHint) {
        metaopsStateFilter = 'all';
      }
      if (target === 'meta' && (focusHint === 'transform' || focusHint === 'fork')) {
        target = 'metaops';
      }
      currentSection = target;

      const navMap = {
        meta: ['navMeta', 'panelMeta'],
        metaops: ['navMetaops', 'panelMetaops'],
        presets: ['navPresets', 'panelPresets'],
        settings: ['navSettings', 'panelSettings'],
        telemetry: ['navTelemetry', 'panelTelemetry'],
      };

      Object.keys(navMap).forEach(key => {
        const [navId, panelId] = navMap[key];
        const navEl = document.getElementById(navId);
        const panelEl = document.getElementById(panelId);
        if (navEl) navEl.className = key === target ? 'nav-item active' : 'nav-item';
        if (panelEl) {
          panelEl.className = key === target ? 'section-pane active' : 'section-pane';
          panelEl.style.display = key === target ? 'flex' : 'none';
        }
      });

      if (target === 'meta') {
        vscode.postMessage({ command: 'metaRefresh', slotId: metaSelectedSlotId || undefined });
      } else if (target === 'metaops') {
        vscode.postMessage({ command: 'metaRefresh', slotId: metaSelectedSlotId || undefined });
        vscode.postMessage({ command: 'loadLostBuffer' });
        requestMetaopsSessions();
        renderMetaopsSessionList();
        const adv = document.getElementById('metaopsAdvancedForms');
        const txCard = document.getElementById('cardTransform');
        const forkCard = document.getElementById('cardFork');
        if (adv && (focusHint === 'transform' || focusHint === 'fork')) {
          adv.open = true;
        }
        if (txCard) txCard.className = focusHint === 'transform' ? 'card highlight' : 'card';
        if (forkCard) forkCard.className = focusHint === 'fork' ? 'card highlight' : 'card';
      } else if (target === 'settings') {
        vscode.postMessage({ command: 'settingsRequestState' });
      } else if (target === 'presets') {
        vscode.postMessage({ command: 'presetsRequestState' });
      } else if (target === 'telemetry') {
        vscode.postMessage({ command: 'refreshTelemetry' });
        if (currentTelemetryTab === 'gantt') renderGanttChart();
        else if (currentTelemetryTab === 'cloud') requestWordCloud();
      }
    }

    function switchTelemetryTab(tab) {
      const safeTab = (tab === 'gantt' || tab === 'cloud') ? tab : 'sessions';
      currentTelemetryTab = safeTab;
      const tabs = [
        ['sessions', 'subTabTelemetrySessions', 'viewTelemetrySessions'],
        ['gantt', 'subTabTelemetryGantt', 'viewTelemetryGantt'],
        ['cloud', 'subTabTelemetryCloud', 'viewTelemetryCloud'],
      ];
      tabs.forEach(([key, btnId, viewId]) => {
        const btn = document.getElementById(btnId);
        const view = document.getElementById(viewId);
        if (btn) btn.className = key === safeTab ? 'subtab-btn active' : 'subtab-btn';
        if (view) view.style.display = key === safeTab ? 'block' : 'none';
      });
      if (safeTab === 'gantt') renderGanttChart();
      else if (safeTab === 'cloud') requestWordCloud();
    }

    // ---------- 2b. 预设与插件 (DSH presets / plugins) ----------

    let presetsState = { presets: [], defaultId: '', plugins: [], profile: '', skills: [], errors: {} };
    let presetEditId = null; // null 未打开表单；'' 新建
    let presetFormLoadedId = null;
    let pluginLogText = '';
    const PRESET_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

    function showPresetsToast(message, isError) {
      const box = document.getElementById('presetsToast');
      if (!box) return;
      if (!message) {
        box.style.display = 'none';
        box.innerText = '';
        return;
      }
      box.style.display = 'block';
      box.className = isError ? 'meta-toast error' : 'meta-toast';
      box.innerText = message;
    }

    function ppSetVal(id, val) {
      const el = document.getElementById(id);
      if (el) el.value = val == null ? '' : String(val);
    }

    function ppGetVal(id) {
      const el = document.getElementById(id);
      return el ? String(el.value || '').trim() : '';
    }

    function applyPresetsState(msg) {
      presetsState = {
        presets: Array.isArray(msg.presets) ? msg.presets : [],
        defaultId: msg.defaultId || '',
        plugins: Array.isArray(msg.plugins) ? msg.plugins : [],
        profile: msg.profile || '',
        skills: Array.isArray(msg.skills) ? msg.skills : [],
        errors: msg.errors || {},
      };
      if (Array.isArray(msg.kernels) && msg.kernels.length > 0) {
        availableKernels = msg.kernels;
      }
      populateKernelSelects();
      syncMetaDefaultModelOptions();
      let force = false;
      if (msg.focusPresetId) {
        presetEditId = msg.focusPresetId;
        force = true;
      } else if (presetEditId && !presetsState.presets.some(p => p.id === presetEditId)) {
        presetEditId = null;
      }
      renderPresetList();
      renderPresetForm(force);
      renderPluginList();
    }

    function renderPresetList() {
      const box = document.getElementById('presetList');
      if (!box) return;
      const err = presetsState.errors && presetsState.errors.presets;
      if (err) {
        box.innerHTML = '<div class="pp-error">' + escapeHtml(err) + '</div>';
        return;
      }
      if (!presetsState.presets.length) {
        box.innerHTML = '<div class="pp-empty">暂无预设</div>';
        return;
      }
      box.innerHTML = presetsState.presets.map(p => {
        const id = escapeHtml(p.id);
        const isDefault = p.id === presetsState.defaultId;
        const isBuiltin = Boolean(p.builtin);
        const collapsed = presetCollapsedIds.has(p.id);
        const meta = [p.id, p.model].filter(Boolean).map(escapeHtml).join(' · ');
        const leaves = [];
        leaves.push('<div class="pp-tree-leaf"><span class="pp-leaf-key">Model</span><span class="pp-leaf-val">' + escapeHtml(p.model || '默认模型') + '</span></div>');
        leaves.push('<div class="pp-tree-leaf"><span class="pp-leaf-key">Kernel 策略</span><span class="pp-leaf-val">' + escapeHtml(formatKernelPolicySummary(p.kernelPolicy)) + '</span></div>');
        if (Array.isArray(p.plugins) && p.plugins.length) {
          leaves.push('<div class="pp-tree-leaf"><span class="pp-leaf-key">Plugins</span><span class="pp-leaf-val" title="' + escapeHtml(p.plugins.join(', ')) + '">' + escapeHtml(p.plugins.join(', ')) + '</span></div>');
        }
        if (Array.isArray(p.skills) && p.skills.length) {
          leaves.push('<div class="pp-tree-leaf"><span class="pp-leaf-key">Skills</span><span class="pp-leaf-val" title="' + escapeHtml(p.skills.join(', ')) + '">' + escapeHtml(p.skills.join(', ')) + '</span></div>');
        }
        if (Array.isArray(p.mcpServers) && p.mcpServers.length) {
          leaves.push('<div class="pp-tree-leaf"><span class="pp-leaf-key">MCP</span><span class="pp-leaf-val" title="' + escapeHtml(p.mcpServers.join(', ')) + '">' + escapeHtml(p.mcpServers.join(', ')) + '</span></div>');
        }
        if (Array.isArray(p.tools) && p.tools.length) {
          leaves.push('<div class="pp-tree-leaf"><span class="pp-leaf-key">Tools</span><span class="pp-leaf-val" title="' + escapeHtml(p.tools.join(', ')) + '">' + escapeHtml(p.tools.join(', ')) + '</span></div>');
        }
        return '<div class="pp-tree-branch" data-preset-branch="' + id + '">' +
          '<div class="pp-row' + (p.id === presetEditId ? ' active' : '') + '" data-preset-row="' + id + '" tabindex="0" title="' + escapeHtml(p.description || '') + '">' +
            '<div class="pp-main">' +
              '<button class="pp-fold-btn" data-preset-fold="' + id + '" aria-expanded="' + (collapsed ? 'false' : 'true') + '" title="' + (collapsed ? '展开详情' : '折叠详情') + '">' + (collapsed ? '▸' : '▾') + '</button>' +
              '<span class="pp-name">' + escapeHtml(p.name || p.id) + '</span>' +
              (isDefault ? '<span class="pp-tag">默认</span>' : '') +
              (isBuiltin ? '<span class="pp-tag-builtin">内置兜底</span>' : '') +
              '<span class="pp-meta">' + meta + '</span>' +
            '</div>' +
            '<div class="pp-actions">' +
              (isDefault
                ? '<button class="btn btn-sm" data-preset-default="">取消默认</button>'
                : '<button class="btn btn-sm" data-preset-default="' + id + '">设为默认</button>') +
              (isBuiltin ? '' : '<button class="btn btn-sm btn-danger" data-preset-delete="' + id + '">删除</button>') +
            '</div>' +
          '</div>' +
          '<div class="pp-tree-children' + (collapsed ? ' collapsed' : '') + '">' + leaves.join('') + '</div>' +
        '</div>';
      }).join('');
    }

    function renderPresetForm(force) {
      const form = document.getElementById('presetForm');
      if (!form) return;
      if (presetEditId === null) {
        form.style.display = 'none';
        presetFormLoadedId = null;
        return;
      }
      form.style.display = 'flex';
      if (!force && presetFormLoadedId === presetEditId) {
        renderSkillSuggest();
        return;
      }
      presetFormLoadedId = presetEditId;
      const isNew = presetEditId === '';
      const p = isNew ? {} : (presetsState.presets.find(x => x.id === presetEditId) || { id: presetEditId });
      const join = (arr) => Array.isArray(arr) ? arr.join(', ') : '';
      ppSetVal('presetFormId', p.id || '');
      const idEl = document.getElementById('presetFormId');
      if (idEl) idEl.disabled = !isNew;
      ppSetVal('presetFormName', p.name || '');
      ppSetVal('presetFormDesc', p.description || '');
      ppSetVal('presetFormModel', p.model || '');
      ppSetVal('presetFormSkills', join(p.skills));
      ppSetVal('presetFormPlugins', join(p.plugins));
      ppSetVal('presetFormMcp', join(p.mcpServers));
      ppSetVal('presetFormTools', join(p.tools));
      populateKernelSelects();
      fillKernelPolicyControls('presetForm', p.kernelPolicy);
      const title = document.getElementById('presetFormTitle');
      if (title) title.innerText = isNew ? '新建预设' : (p.name || p.id || '');
      renderSkillSuggest();
    }

    function renderSkillSuggest() {
      const box = document.getElementById('presetSkillSuggest');
      if (!box) return;
      const chosen = new Set(parseCommaList(ppGetVal('presetFormSkills')));
      const items = (presetsState.skills || []).filter(s => s && s.name && !chosen.has(s.name)).slice(0, 12);
      box.innerHTML = items.map(s =>
        '<button class="pp-chip" data-skill-suggest="' + escapeHtml(s.name) + '" title="' + escapeHtml(s.description || s.source || '') + '">' + escapeHtml(s.name) + '</button>'
      ).join('');
      box.style.display = items.length ? 'flex' : 'none';
    }

    function readPresetForm() {
      const preset = {
        id: ppGetVal('presetFormId'),
        name: ppGetVal('presetFormName'),
        skills: parseCommaList(ppGetVal('presetFormSkills')),
        plugins: parseCommaList(ppGetVal('presetFormPlugins')),
        mcpServers: parseCommaList(ppGetVal('presetFormMcp')),
        tools: parseCommaList(ppGetVal('presetFormTools')),
        kernelPolicy: readKernelPolicyControls('presetForm'),
      };
      const desc = ppGetVal('presetFormDesc');
      const model = ppGetVal('presetFormModel');
      if (desc) preset.description = desc;
      if (model) preset.model = model;
      if (!preset.name) preset.name = preset.id;
      return preset;
    }

    function renderPluginList() {
      const profileName = presetsState.profile || 'headless';
      const profileEl = document.getElementById('pluginProfile');
      if (profileEl) {
        profileEl.innerText = presetsState.profile || '';
        profileEl.setAttribute('title', presetsState.profile ? ('DSH profile: ' + presetsState.profile) : '');
      }
      const box = document.getElementById('pluginList');
      if (!box) return;
      const err = presetsState.errors && presetsState.errors.plugins;
      if (err) {
        box.innerHTML = '<div class="pp-error">' + escapeHtml(err) + '</div>';
        return;
      }
      if (!presetsState.plugins.length) {
        box.innerHTML = '<div class="pp-empty">暂无插件</div>';
        return;
      }
      const bundles = presetsState.plugins.filter(pl => pl.source === 'bundle');
      const packages = presetsState.plugins.filter(pl => pl.source !== 'bundle');
      const renderPluginNode = (pl) => {
        const name = escapeHtml(pl.name);
        const isOfficialLlm = Boolean(pl.official) || pl.category === 'llm-adapter';
        const officialTag = isOfficialLlm ? '<span class="pp-tag-official" title="官方 DSH LLM 适配器插件">官方 LLM</span>' : '';
        const meta = [pl.version, pl.source === 'bundle' ? '内置' : (pl.source === 'package' ? '包' : pl.source)].filter(Boolean).map(escapeHtml).join(' · ');
        const childLeaves = [];
        if (Array.isArray(pl.children) && pl.children.length) {
          childLeaves.push('<div class="pp-tree-leaf"><span class="pp-leaf-key">子依赖</span><span class="pp-leaf-val" title="' + escapeHtml(pl.children.join(', ')) + '">' + escapeHtml(pl.children.join(', ')) + '</span></div>');
        }
        if (Array.isArray(pl.tools) && pl.tools.length) {
          childLeaves.push('<div class="pp-tree-leaf"><span class="pp-leaf-key">工具</span><span class="pp-leaf-val" title="' + escapeHtml(pl.tools.join(', ')) + '">' + escapeHtml(pl.tools.join(', ')) + '</span></div>');
        }
        return '<div class="pp-tree-branch">' +
          '<div class="pp-row" data-plugin-row="' + name + '" title="' + escapeHtml(pl.description || '') + '">' +
            '<div class="pp-main">' +
              '<span class="pp-name">' + name + '</span>' +
              officialTag +
              '<span class="pp-meta">' + meta + '</span>' +
            '</div>' +
            '<div class="pp-end">' +
              '<div class="pp-actions"><button class="btn btn-sm btn-danger" data-plugin-remove="' + name + '">移除</button></div>' +
              '<button class="pp-switch' + (pl.enabled ? ' on' : '') + '" data-plugin-toggle="' + name + '" data-enabled="' + (pl.enabled ? '1' : '0') + '" title="' + (pl.enabled ? '已启用，点击停用' : '已停用，点击启用') + '" aria-pressed="' + (pl.enabled ? 'true' : 'false') + '"></button>' +
            '</div>' +
          '</div>' +
          (childLeaves.length ? ('<div class="pp-tree-children">' + childLeaves.join('') + '</div>') : '') +
        '</div>';
      };
      const renderGroup = (key, title, list) => {
        if (!list.length) return '';
        const collapsed = pluginGroupCollapsed.has(key);
        return '<div class="pp-tree-branch">' +
          '<div class="pp-group-row" data-plugin-group-fold="' + key + '">' +
            '<span>' + (collapsed ? '▸' : '▾') + '</span>' +
            '<span>' + escapeHtml(title) + '</span>' +
            '<span class="pp-meta">' + list.length + '</span>' +
          '</div>' +
          '<div class="pp-tree-children' + (collapsed ? ' collapsed' : '') + '">' +
            list.map(renderPluginNode).join('') +
          '</div>' +
        '</div>';
      };
      box.innerHTML =
        '<div class="pp-tree-branch" data-plugin-profile-root="' + escapeHtml(profileName) + '">' +
          '<div class="pp-group-row">' +
            '<span>▾</span>' +
            '<span>Profile (' + escapeHtml(profileName) + ')</span>' +
            '<span class="pp-meta">' + presetsState.plugins.length + ' 个插件</span>' +
          '</div>' +
          '<div class="pp-tree-children">' +
            renderGroup('bundles', 'Bundles (内置)', bundles) +
            renderGroup('packages', 'Packages (扩展包)', packages) +
          '</div>' +
        '</div>';
    }

    function appendPluginLog(op, target, log) {
      const head = '[' + new Date().toLocaleTimeString() + '] ' + op + (target ? (' ' + target) : '');
      pluginLogText = (pluginLogText ? pluginLogText + '\\n\\n' : '') + head + '\\n' + String(log || '').trim();
      const pre = document.getElementById('pluginLog');
      if (pre) pre.innerText = pluginLogText;
      const det = document.getElementById('pluginLogDetails');
      if (det) det.style.display = 'block';
    }

    function applyPresetsOpResult(msg) {
      if (msg.op === 'install') {
        const btn = document.getElementById('btnPluginInstall');
        if (btn) { btn.disabled = false; btn.innerText = '安装'; }
        if (msg.ok) ppSetVal('pluginSpecInput', '');
      }
      if (msg.log) appendPluginLog(msg.op, msg.target, msg.log);
      if (msg.ok) showPresetsToast('', false);
      else showPresetsToast(msg.error || '操作失败', true);
    }

    function requestPluginInstall() {
      const spec = ppGetVal('pluginSpecInput');
      if (!spec) return;
      const btn = document.getElementById('btnPluginInstall');
      if (btn) { btn.disabled = true; btn.innerText = '安装中'; }
      vscode.postMessage({ command: 'pluginInstall', spec });
    }

    // ---------- 1. 元操作与监督树 ----------

    function showMetaToast(message, isError) {
      ['metaToast', 'metaopsToast'].forEach((id) => {
        const box = document.getElementById(id);
        if (!box) return;
        if (!message) {
          box.style.display = 'none';
          box.innerText = '';
          return;
        }
        box.style.display = 'block';
        box.className = isError ? 'meta-toast error' : 'meta-toast';
        box.innerText = message;
      });
    }

    // ---------- 1b. 会话操作 (metaops · 3 态生命周期 激活/静默/归档 + 剪裁/压缩/分叉/恢复) ----------
    let metaopsSessions = [];
    let metaopsTotal = 0;
    let metaopsSelectedSlotId = '';
    let metaopsSelectedEpochId = '';
    let metaopsDetail = null;
    let metaopsRangeStartId = '';
    let metaopsRangeEndId = '';
    let metaopsExpandedMsgIds = new Set();
    let metaopsCompactPreview = null;
    let metaopsStateFilter = '${initialStateFilter}';
    let activeSidebarSlotIds = [];

    const SESSION_STATE_META = {
      active: { label: '激活', cls: 'state-active', title: '侧边栏正在连接该会话' },
      silent: { label: '静默', cls: 'state-silent', title: '未被连接但未丢弃的会话' },
      archived: { label: '归档', cls: 'state-archived', title: '已进入丢弃缓存' },
    };

    function formatRelativeTime(ts) {
      if (!ts || !Number.isFinite(ts)) return '-';
      const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
      if (diffSec < 60) return '刚刚';
      const diffMin = Math.floor(diffSec / 60);
      if (diffMin < 60) return diffMin + ' 分钟前';
      const diffHour = Math.floor(diffMin / 60);
      if (diffHour < 24) return diffHour + ' 小时前';
      const diffDay = Math.floor(diffHour / 24);
      return diffDay + ' 天前';
    }

    function requestMetaopsSessions() {
      const qEl = document.getElementById('metaopsSearchInput');
      const query = qEl ? String(qEl.value || '').trim() : '';
      vscode.postMessage({
        command: 'metaopsListSessions',
        query: query || undefined,
        includeArchived: true,
        limit: 80,
      });
    }

    function requestMetaopsSessionDetail(slotId, epochId) {
      if (!slotId && !epochId) return;
      vscode.postMessage({
        command: 'metaopsGetSession',
        slotId: slotId || undefined,
        epochId: epochId || undefined,
      });
    }

    function getUnifiedMetaopsSessions() {
      const byId = new Map();
      const merged = [];
      (Array.isArray(metaopsSessions) ? metaopsSessions : []).forEach(s => {
        if (!s || !s.slotId) return;
        const copy = Object.assign({}, s);
        byId.set(copy.slotId, copy);
        merged.push(copy);
      });
      const qEl = document.getElementById('metaopsSearchInput');
      const q = qEl ? String(qEl.value || '').trim().toLowerCase() : '';
      (Array.isArray(lostBufferSessions) ? lostBufferSessions : []).forEach(lb => {
        if (!lb || !lb.agentId) return;
        const existing = byId.get(lb.agentId);
        if (existing) {
          existing.archived = true;
          existing.inLostBuffer = true;
          existing.archivedAt = lb.archivedAt;
          existing.expireAt = lb.expireAt;
        } else {
          const name = lb.displayName || lb.agentId;
          if (q && !name.toLowerCase().includes(q) && !String(lb.agentTypeName || '').toLowerCase().includes(q) && !lb.agentId.toLowerCase().includes(q)) {
            return;
          }
          const item = {
            slotId: lb.agentId,
            agentId: lb.agentId,
            name,
            parentSlotId: null,
            status: 'ARCHIVED',
            archived: true,
            inLostBuffer: true,
            source: 'lost_buffer',
            archivedAt: lb.archivedAt,
            expireAt: lb.expireAt,
            modelLabel: lb.agentTypeName || '',
            messageCount: 0,
            totalTokensEstimate: (lb.totalTokens && lb.totalTokens.total) || 0,
            lastMessagePreview: lb.currentObjective || '',
            lastMessageAt: lb.archivedAt || lb.lastActiveMs || 0,
            updatedAt: lb.archivedAt || lb.lastActiveMs || 0,
          };
          byId.set(item.slotId, item);
          merged.push(item);
        }
      });
      return merged.map(s => {
        s.displayState = SSM.resolveSessionDisplayState(s, activeSidebarSlotIds);
        return s;
      });
    }

    function orderMetaopsSessionsByTree(sessions) {
      const list = Array.isArray(sessions) ? sessions : [];
      const byId = new Map();
      list.forEach(s => byId.set(s.slotId, s));
      const childrenMap = new Map();
      const roots = [];
      list.forEach(s => {
        if (s.parentSlotId && byId.has(s.parentSlotId) && s.parentSlotId !== s.slotId) {
          const arr = childrenMap.get(s.parentSlotId) || [];
          arr.push(s);
          childrenMap.set(s.parentSlotId, arr);
        } else {
          roots.push(s);
        }
      });
      const out = [];
      const visited = new Set();
      function walk(items, depth) {
        items.forEach(item => {
          if (visited.has(item.slotId)) return;
          visited.add(item.slotId);
          out.push({ session: item, depth });
          const kids = childrenMap.get(item.slotId) || [];
          if (kids.length) walk(kids, depth + 1);
        });
      }
      walk(roots, 0);
      list.forEach(s => {
        if (!visited.has(s.slotId)) {
          visited.add(s.slotId);
          out.push({ session: s, depth: 0 });
        }
      });
      return out;
    }

    function renderMetaopsSessionList() {
      const listEl = document.getElementById('metaopsSessionList');
      const badgeEl = document.getElementById('navBadgeMetaops');
      const countEl = document.getElementById('metaopsSessionCount');
      const unified = getUnifiedMetaopsSessions();
      const counts = { all: unified.length, active: 0, silent: 0, archived: 0 };
      unified.forEach(s => {
        if (s.displayState === 'active') counts.active += 1;
        else if (s.displayState === 'archived') counts.archived += 1;
        else counts.silent += 1;
      });

      const setCount = (id, n) => { const el = document.getElementById(id); if (el) el.innerText = String(n); };
      setCount('countFilterAll', counts.all);
      setCount('countFilterActive', counts.active);
      setCount('countFilterSilent', counts.silent);
      setCount('countFilterArchived', counts.archived);

      [
        ['all', 'btnFilterAll'],
        ['active', 'btnFilterActive'],
        ['silent', 'btnFilterSilent'],
        ['archived', 'btnFilterArchived'],
      ].forEach(([key, id]) => {
        const btn = document.getElementById(id);
        if (btn) btn.className = metaopsStateFilter === key ? 'session-filter-pill active' : 'session-filter-pill';
      });

      const purgeExpBtn = document.getElementById('btnPurgeExpired');
      if (purgeExpBtn) {
        purgeExpBtn.style.display = (metaopsStateFilter === 'archived' || counts.archived > 0) ? 'inline-flex' : 'none';
      }

      if (badgeEl) badgeEl.innerText = String(counts.all);
      if (countEl) countEl.innerText = String(counts.all) + ' 个会话';
      if (!listEl) return;

      const filtered = metaopsStateFilter === 'all'
        ? unified
        : unified.filter(s => s.displayState === metaopsStateFilter);
      const ordered = orderMetaopsSessionsByTree(filtered);
      if (!ordered.length) {
        const emptyText = metaopsStateFilter === 'archived'
          ? '暂无归档会话'
          : metaopsStateFilter === 'active'
            ? '暂无激活会话'
            : metaopsStateFilter === 'silent'
              ? '暂无静默会话'
              : '暂无匹配的会话';
        listEl.innerHTML = '<div class="muted-text" style="padding: 12px;">' + emptyText + '</div>';
        if (!unified.some(s => s.slotId === metaopsSelectedSlotId)) {
          metaopsSelectedSlotId = '';
          metaopsDetail = null;
          renderMetaopsSessionDetail();
        }
        return;
      }

      if (!metaopsSelectedSlotId || !filtered.some(s => s.slotId === metaopsSelectedSlotId)) {
        const first = ordered[0].session;
        metaopsSelectedSlotId = first.slotId;
        metaopsSelectedEpochId = '';
        if (first.source === 'lost_buffer') {
          metaopsDetail = null;
          renderMetaopsSessionDetail();
        } else {
          requestMetaopsSessionDetail(metaopsSelectedSlotId);
        }
      }

      listEl.innerHTML = ordered.map(({ session, depth }) => {
        const isSelected = session.slotId === metaopsSelectedSlotId;
        const padLeft = 10 + Math.min(depth, 5) * 14;
        const fullTimeStr = session.lastMessageAt ? new Date(session.lastMessageAt).toLocaleString() : '';
        const relTimeStr = formatRelativeTime(session.lastMessageAt || session.updatedAt);
        const chipLabel = session.presetId ? session.presetId : session.modelLabel;
        const stMeta = SESSION_STATE_META[session.displayState] || SESSION_STATE_META.silent;
        const statePill = '<span class="pill ' + stMeta.cls + '" title="' + escapeHtml(stMeta.title) + '">' + stMeta.label + '</span>';

        let rowActions = '';
        if (session.displayState === 'active') {
          rowActions =
            '<button class="btn btn-sm" data-session-disconnect="' + escapeHtml(session.slotId) + '" title="断开侧边栏连接（转为静默）">断开</button>' +
            '<button class="btn btn-sm" data-session-archive="' + escapeHtml(session.slotId) + '" title="归档至丢弃缓存">归档</button>';
        } else if (session.displayState === 'silent') {
          rowActions =
            '<button class="btn btn-sm" data-session-activate="' + escapeHtml(session.slotId) + '" title="连接到侧边栏并激活">激活到侧边栏</button>' +
            '<button class="btn btn-sm" data-session-archive="' + escapeHtml(session.slotId) + '" title="归档至丢弃缓存">归档</button>';
        } else {
          const isLbOnly = session.source === 'lost_buffer';
          rowActions =
            '<button class="btn btn-sm" data-session-restore="' + escapeHtml(session.slotId) + '" data-lb-only="' + (isLbOnly ? '1' : '0') + '" title="从丢弃缓存恢复会话">恢复会话</button>' +
            '<button class="btn btn-danger btn-sm" data-session-purge="' + escapeHtml(session.slotId) + '" title="彻底清除该归档会话">彻底清除</button>';
        }

        const metaSummary = session.inLostBuffer && session.expireAt
          ? (relTimeStr + ' · 剩余 ' + formatRemaining(Math.max(0, session.expireAt - Date.now())))
          : (relTimeStr + ' · ' + (session.messageCount || 0) + ' 条 · ~' + (session.totalTokensEstimate || 0) + ' tok');

        return (
          '<div class="metaops-session-row' + (isSelected ? ' active' : '') + '" role="option" aria-selected="' + (isSelected ? 'true' : 'false') + '" data-metaops-slot="' + escapeHtml(session.slotId) + '" data-session-state="' + escapeHtml(session.displayState) + '" style="padding-left:' + padLeft + 'px;">' +
            '<div class="metaops-session-top">' +
              '<span class="metaops-session-name" title="' + escapeHtml(session.name) + '">' + escapeHtml(session.name) + '</span>' +
              '<div class="controls-row">' +
                statePill +
                (chipLabel ? ('<span class="mono-chip model" title="' + escapeHtml(session.modelLabel || chipLabel) + '">' + escapeHtml(chipLabel) + '</span>') : '') +
              '</div>' +
            '</div>' +
            '<div class="metaops-session-preview">' + escapeHtml(session.lastMessagePreview || (session.displayState === 'archived' ? '已归档至丢弃缓存' : '暂无消息')) + '</div>' +
            '<div class="metaops-session-meta">' +
              '<span title="' + escapeHtml(fullTimeStr) + '">' + escapeHtml(metaSummary) + '</span>' +
              '<div class="row-hover-actions">' + rowActions + '</div>' +
            '</div>' +
          '</div>'
        );
      }).join('');
    }

    function updateMetaopsRangeBadge() {
      const badge = document.getElementById('metaopsRangeBadge');
      if (!badge) return;
      if (!metaopsDetail || !Array.isArray(metaopsDetail.messages)) {
        badge.innerText = '全部消息';
        return;
      }
      const msgs = metaopsDetail.messages;
      const sIdx = metaopsRangeStartId ? msgs.findIndex(m => m.id === metaopsRangeStartId) : -1;
      const eIdx = metaopsRangeEndId ? msgs.findIndex(m => m.id === metaopsRangeEndId) : -1;
      if (sIdx >= 0 && eIdx >= 0) {
        const a = Math.min(sIdx, eIdx) + 1;
        const b = Math.max(sIdx, eIdx) + 1;
        badge.innerText = '区间 #' + a + '..#' + b;
      } else if (eIdx >= 0) {
        badge.innerText = '截断点 #' + (eIdx + 1);
      } else if (sIdx >= 0) {
        badge.innerText = '起点 #' + (sIdx + 1);
      } else {
        badge.innerText = '全部消息';
      }
    }

    function updateMetaopsHeaderButtons(displayState) {
      const btnActivate = document.getElementById('btnMetaopsActivate');
      const btnResume = document.getElementById('btnMetaopsResume');
      const btnArchive = document.getElementById('btnMetaopsArchive');
      const btnPurge = document.getElementById('btnMetaopsPurge');
      if (btnActivate) btnActivate.style.display = displayState === 'silent' ? 'inline-flex' : 'none';
      if (btnResume) btnResume.style.display = displayState === 'archived' ? 'inline-flex' : 'none';
      if (btnArchive) btnArchive.style.display = (displayState === 'active' || displayState === 'silent') ? 'inline-flex' : 'none';
      if (btnPurge) btnPurge.style.display = displayState === 'archived' ? 'inline-flex' : 'none';
    }

    function renderMetaopsSessionDetail() {
      const nameEl = document.getElementById('metaopsSelectedName');
      const epSel = document.getElementById('metaopsEpochSelect');
      const statusEl = document.getElementById('metaopsSelectedStatus');
      const statsEl = document.getElementById('metaopsTokenStats');
      const timelineEl = document.getElementById('metaopsMessageTimeline');

      const unified = getUnifiedMetaopsSessions();
      const selectedSummary = unified.find(s => s.slotId === metaopsSelectedSlotId) || null;

      if (!metaopsDetail || !metaopsDetail.slot || !metaopsDetail.epoch) {
        if (selectedSummary && selectedSummary.source === 'lost_buffer') {
          const stMeta = SESSION_STATE_META.archived;
          if (nameEl) nameEl.innerText = selectedSummary.name;
          if (epSel) epSel.innerHTML = '';
          if (statusEl) {
            statusEl.innerText = stMeta.label;
            statusEl.className = 'pill ' + stMeta.cls;
          }
          const remaining = selectedSummary.expireAt ? Math.max(0, selectedSummary.expireAt - Date.now()) : 0;
          if (statsEl) {
            statsEl.innerText = '归档于 ' + formatRelativeTime(selectedSummary.archivedAt) +
              (selectedSummary.expireAt ? (' · 剩余保护期 ' + formatRemaining(remaining)) : '');
          }
          updateMetaopsHeaderButtons('archived');
          if (timelineEl) {
            timelineEl.innerHTML = '<div class="muted-text" style="padding: 12px;">该会话位于丢弃缓存中，保护期内可点击「恢复会话」还原，或点击「彻底清除」永久移除。</div>';
          }
          updateMetaopsRangeBadge();
          return;
        }
        if (nameEl) nameEl.innerText = '未选择会话';
        if (epSel) epSel.innerHTML = '';
        if (statusEl) { statusEl.innerText = '-'; statusEl.className = 'pill state-silent'; }
        if (statsEl) statsEl.innerText = '请选择左侧会话查看消息时间轴';
        updateMetaopsHeaderButtons(null);
        if (timelineEl) timelineEl.innerHTML = '<div class="muted-text" style="padding: 12px;">暂无消息</div>';
        updateMetaopsRangeBadge();
        return;
      }

      const slot = metaopsDetail.slot;
      const epoch = metaopsDetail.epoch;
      const msgs = Array.isArray(metaopsDetail.messages) ? metaopsDetail.messages : [];
      const epochs = Array.isArray(metaopsDetail.allEpochs) ? metaopsDetail.allEpochs : [];
      const displayState = SSM.resolveSessionDisplayState(
        { slotId: slot.slotId, archived: Boolean(epoch.archived || (selectedSummary && selectedSummary.archived)), status: slot.status },
        activeSidebarSlotIds
      );
      const stMeta = SESSION_STATE_META[displayState] || SESSION_STATE_META.silent;

      if (nameEl) nameEl.innerText = slot.name;
      if (statusEl) {
        statusEl.innerText = stMeta.label;
        statusEl.className = 'pill ' + stMeta.cls;
        statusEl.setAttribute('title', stMeta.title);
      }
      updateMetaopsHeaderButtons(displayState);
      if (epSel) {
        epSel.innerHTML = epochs.map(ep => {
          const label = 'Epoch #' + ep.epochNumber + (ep.archived ? ' (归档)' : ' (活跃)') + ' · ' + ep.messageCount + ' 条';
          const selected = ep.epochId === epoch.epochId ? ' selected' : '';
          return '<option value="' + escapeHtml(ep.epochId) + '"' + selected + '>' + escapeHtml(label) + '</option>';
        }).join('');
      }
      if (statsEl) {
        const model = epoch.spec && epoch.spec.model ? (epoch.spec.model.provider + '/' + epoch.spec.model.modelId) : '-';
        statsEl.innerText = msgs.length + ' 条消息 · ~' + (metaopsDetail.totalTokensEstimate || 0) + ' tok · ' + model;
      }

      if (!timelineEl) return;
      if (!msgs.length) {
        timelineEl.innerHTML = '<div class="muted-text" style="padding: 12px;">当前纪元暂无消息</div>';
        updateMetaopsRangeBadge();
        return;
      }

      const sIdx = metaopsRangeStartId ? msgs.findIndex(m => m.id === metaopsRangeStartId) : -1;
      const eIdx = metaopsRangeEndId ? msgs.findIndex(m => m.id === metaopsRangeEndId) : -1;
      const hasRange = sIdx >= 0 && eIdx >= 0;
      const rMin = hasRange ? Math.min(sIdx, eIdx) : -1;
      const rMax = hasRange ? Math.max(sIdx, eIdx) : -1;

      timelineEl.innerHTML = msgs.map((m, i) => {
        const inRange = hasRange ? (i >= rMin && i <= rMax) : (i === sIdx || i === eIdx);
        const isCut = m.id === metaopsRangeEndId;
        const expanded = metaopsExpandedMsgIds.has(m.id);
        const fullTime = m.timestamp ? new Date(m.timestamp).toLocaleString() : '';
        const relTime = formatRelativeTime(m.timestamp);
        const bodyText = expanded ? m.content : m.preview;
        return (
          '<div class="metaops-msg-row role-' + escapeHtml(m.role) + (inRange ? ' in-range' : '') + (isCut ? ' cut-point' : '') + (expanded ? ' expanded' : '') + '" data-metaops-msg="' + escapeHtml(m.id) + '">' +
            '<div class="metaops-msg-head">' +
              '<div class="title-inline">' +
                '<span class="mono-chip">#' + (i + 1) + '</span>' +
                '<span class="pill">' + escapeHtml(m.role) + '</span>' +
                '<span>~' + (m.tokenEstimate || 0) + ' tok</span>' +
                '<span title="' + escapeHtml(fullTime) + '">' + escapeHtml(relTime) + '</span>' +
              '</div>' +
              '<div class="row-hover-actions">' +
                '<button class="btn btn-sm" data-msg-range-start="' + escapeHtml(m.id) + '" title="设为压缩/移除起点">起点</button>' +
                '<button class="btn btn-sm" data-msg-range-end="' + escapeHtml(m.id) + '" title="设为截断点或压缩终点">终点</button>' +
                '<button class="btn btn-sm" data-msg-trim-until="' + escapeHtml(m.id) + '" title="无损截断至此消息（保留旧 Epoch）">截断至此</button>' +
                '<button class="btn btn-sm" data-msg-fork-at="' + escapeHtml(m.id) + '" title="从本条消息分叉为新会话">从此分叉</button>' +
              '</div>' +
            '</div>' +
            '<div class="metaops-msg-preview">' + escapeHtml(bodyText) + '</div>' +
          '</div>'
        );
      }).join('');
      updateMetaopsRangeBadge();
    }

    function renderMetaopsCompactPreview(preview) {
      metaopsCompactPreview = preview || null;
      const box = document.getElementById('metaopsCompactPreviewBox');
      const statsEl = document.getElementById('metaopsCompactPreviewStats');
      const sumEl = document.getElementById('metaopsCompactPreviewSummary');
      if (!box) return;
      if (!preview) {
        box.style.display = 'none';
        return;
      }
      box.style.display = 'flex';
      if (statsEl) {
        statsEl.innerText =
          preview.strategy + ' · 压缩 ' + preview.compactedCount + ' 条 · ' +
          preview.tokensBefore + ' → ' + preview.tokensAfter + ' tok';
      }
      if (sumEl) {
        sumEl.innerText = preview.summary || '';
      }
    }

    function isSlotArchived(item) {
      if (!item || !item.slot) return true;
      const slot = item.slot;
      if (slot.archivedAt != null) return true;
      if (slot.status === 'ARCHIVED') return true;
      if (Array.isArray(lostBufferSessions) && lostBufferSessions.some(lb => lb && lb.agentId === slot.slotId)) {
        return true;
      }
      return false;
    }

    function applyMetaState(msg) {
      const prevIds = metaPrevSlotIds;
      metaSlots = (Array.isArray(msg.slots) ? msg.slots : []).filter(
        item => !isSlotArchived(item)
      );
      metaPrevSlotIds = new Set(metaSlots.map(s => s.slot.slotId));
      metaPid0Report = msg.pid0 || null;
      metaDshKernel = msg.online === false
        ? null
        : (msg.dshKernel || (msg.pid0 && msg.pid0.dshKernel) || null);
      if (Array.isArray(msg.kernels) && msg.kernels.length > 0) {
        availableKernels = msg.kernels;
      }
      populateKernelSelects();
      syncMetaDefaultModelOptions();
      if (Array.isArray(msg.connectedSlotIds)) {
        activeSidebarSlotIds = msg.connectedSlotIds.filter(id => typeof id === 'string' && id);
      } else if (msg.activeSidebarSlotId || msg.selectedSlotId) {
        activeSidebarSlotIds = [msg.activeSidebarSlotId || msg.selectedSlotId];
      } else {
        activeSidebarSlotIds = [];
      }
      if (msg.selectedSlotId) metaSelectedSlotId = msg.selectedSlotId;
      else if (metaSlots.length > 0 && !metaSlots.some(s => s.slot.slotId === metaSelectedSlotId)) {
        metaSelectedSlotId = metaSlots[0].slot.slotId;
      }
      metaSelectedDetail = msg.selectedSlotDetail || null;
      if (metaPendingRenameAfterSpawn && metaSelectedSlotId) {
        const added = metaSlots.find(s => !prevIds.has(s.slot.slotId));
        const targetSlotId = added ? added.slot.slotId : metaSelectedSlotId;
        const targetItem = findMetaSlotItem(targetSlotId);
        metaSelectedSlotId = targetSlotId;
        metaPendingRenameAfterSpawn = false;
        if (targetItem) {
          metaInlineHandled = false;
          metaTreeInlineDraft = {
            mode: 'rename',
            slotId: targetItem.slot.slotId,
            defaultName: targetItem.slot.name,
          };
        }
      }
      if (msg.notice) showMetaToast(msg.notice, false);
      else if (msg.error) showMetaToast(msg.error, true);

      updateNavConnection(msg.online !== false, msg.serverUrl);
      renderMetaPid0Bar();
      renderMetaSlotTree();
      renderMetaDetail();
      if (metaopsSessions.length || lostBufferSessions.length) {
        renderMetaopsSessionList();
        renderMetaopsSessionDetail();
      }
      if (metaUmOpen) {
        const ta = document.getElementById('metaUmTextarea');
        if (ta && !metaUmTextCache) {
          ta.value = formatLocalUmOutline();
        }
      }
    }

    function updateNavConnection(online, serverUrl) {
      const dot = document.getElementById('navOnlineDot');
      const label = document.getElementById('navServerStatus');
      const urlEl = document.getElementById('navServerUrl');
      if (dot) dot.className = 'dot ' + (online ? 'ok' : 'down');
      if (label) label.innerText = online ? '在线' : '离线';
      if (urlEl && serverUrl) urlEl.innerText = serverUrl;
      if (label && serverUrl) label.setAttribute('title', serverUrl);
    }

    function renderMetaPid0Bar() {
      const badge = document.getElementById('metaPid0Badge');
      const stats = document.getElementById('metaPid0Stats');
      const navBadge = document.getElementById('navBadgeMeta');
      const dshDot = document.getElementById('metaDshHealthDot');
      const dshBadge = document.getElementById('metaDshHealthBadge');
      const dshVersion = document.getElementById('metaDshVersion');
      const dshProfile = document.getElementById('metaDshProfile');
      const dshActiveSlot = document.getElementById('metaDshActiveSlot');
      const dshInfo = document.getElementById('metaDshInfo');
      const p = metaPid0Report;
      const dsh = metaDshKernel || (p && p.dshKernel) || null;

      if (dshBadge && dshInfo) {
        if (!dsh) {
          if (dshDot) dshDot.className = 'dot idle';
          dshBadge.innerText = '待探活';
          dshBadge.className = 'pill';
          if (dshVersion) dshVersion.innerText = 'v-';
          if (dshProfile) dshProfile.innerText = 'union-micro-kernel';
          if (dshActiveSlot) dshActiveSlot.innerText = 'slot-a';
          dshInfo.innerText = 'engine: - · profile: union-micro-kernel · activeSlot: -';
        } else {
          const isMicro = dsh.engine === 'dsh-micro-kernel';
          if (dshDot) dshDot.className = 'dot ' + (dsh.healthy ? 'ok' : 'down');
          dshBadge.innerText = dsh.engine || (dsh.healthy ? 'dsh-micro-kernel' : 'builtin-fallback');
          dshBadge.className = dsh.healthy ? (isMicro ? 'pill ok' : 'pill warn') : 'pill down';
          if (dshVersion) dshVersion.innerText = 'v' + (dsh.dshVersion || 'builtin');
          if (dshProfile) dshProfile.innerText = dsh.profile || 'union-micro-kernel';
          if (dshActiveSlot) dshActiveSlot.innerText = dsh.activeSlot || 'slot-a';
          dshInfo.innerText =
            (dsh.healthy ? '健康' : '异常') +
            ' · ' + (dsh.dshVersion || 'builtin') +
            ' · ' + (dsh.profile || 'union-micro-kernel') +
            ' · active=' + (dsh.activeSlot || '-');
        }
      }

      if (!p) {
        if (badge) { badge.innerText = '等待报告'; badge.className = 'pill'; }
        if (stats) stats.innerText = 'Slot: 0 · 运行: 0 · 崩溃: 0';
        if (navBadge) { navBadge.innerText = String(metaSlots.length); navBadge.className = 'nav-badge'; }
        return;
      }
      if (badge) {
        if (p.healthy) {
          badge.innerText = '健康';
          badge.className = 'pill ok';
        } else {
          badge.innerText = '告警';
          badge.className = 'pill down';
        }
      }
      if (stats) {
        stats.innerText =
          'Slot: ' + p.totalSlots +
          ' · 运行: ' + p.activeSlots +
          ' · 崩溃: ' + p.crashedSlots;
        stats.setAttribute('title', '空闲: ' + p.idleSlots + ' · 总 Epoch: ' + p.totalEpochs);
      }
      if (navBadge) {
        navBadge.innerText = p.crashedSlots > 0 ? (p.crashedSlots + ' 崩溃') : String(p.totalSlots);
        navBadge.className = p.crashedSlots > 0 ? 'nav-badge alert' : 'nav-badge';
      }
    }

    function findMetaSlotItem(slotId) {
      if (!slotId) return null;
      return metaSlots.find(s => s.slot.slotId === slotId) || null;
    }

    function orderedMetaTreeItems(ignoreCollapse) {
      const byId = {};
      const unique = [];
      metaSlots.forEach(item => {
        const sid = item && item.slot && item.slot.slotId;
        if (!sid || byId[sid] || isSlotArchived(item)) return;
        byId[sid] = item;
        unique.push(item);
      });
      const childrenOf = {};
      const roots = [];
      unique.forEach(item => {
        const pid = item.slot.parentSlotId;
        if (pid && pid !== item.slot.slotId && byId[pid]) {
          (childrenOf[pid] = childrenOf[pid] || []).push(item);
        } else {
          roots.push(item);
        }
      });
      const out = [];
      const visited = {};
      function visit(item, depth, parentSlotId, prevSiblingSlotId, emit) {
        const sid = item.slot.slotId;
        if (visited[sid]) return;
        visited[sid] = true;
        const rawKids = childrenOf[sid] || [];
        const kids = rawKids.filter(k => !visited[k.slot.slotId]);
        const hasChildren = kids.length > 0;
        const isCollapsed = !ignoreCollapse && hasChildren && metaCollapsedSlotIds.has(sid);
        if (emit) {
          out.push({
            item,
            depth,
            parentSlotId: parentSlotId || null,
            prevSiblingSlotId: prevSiblingSlotId || null,
            hasChildren,
            isCollapsed,
            childCount: kids.length,
          });
        }
        const childEmit = emit && !isCollapsed;
        kids.forEach((child, idx) => {
          visit(child, depth + 1, sid, idx > 0 ? kids[idx - 1].slot.slotId : null, childEmit);
        });
      }
      roots.forEach((r, idx) => visit(r, 0, null, idx > 0 ? roots[idx - 1].slot.slotId : null, true));
      let prevFallbackId = roots.length > 0 ? roots[roots.length - 1].slot.slotId : null;
      unique.forEach(item => {
        if (!visited[item.slot.slotId]) {
          visit(item, 0, null, prevFallbackId, true);
          prevFallbackId = item.slot.slotId;
        }
      });
      return out;
    }

    function formatLocalUmOutline() {
      const rows = orderedMetaTreeItems(true);
      if (!rows.length) return '';
      return rows.map(row => {
        const slot = row.item.slot;
        const ep = row.item.activeEpoch;
        const indent = '  '.repeat(row.depth);
        const m = (ep && ep.spec && ep.spec.model) || {};
        const modelStr = (m.provider || '-') + '/' + (m.modelId || '-');
        return indent + slot.name + ' [' + (slot.status || 'IDLE') + ' · Epoch #' + (ep ? ep.epochNumber : 1) + ' · ' + modelStr + ']';
      }).join('\\n');
    }

    function startTreeInlineSpawn(relation) {
      const selected = findMetaSlotItem(metaSelectedSlotId);
      const rows = orderedMetaTreeItems(false);
      const selectedRow = rows.find(r => r.item.slot.slotId === metaSelectedSlotId) || null;
      let parentSlotId = null;
      let depth = 0;
      let defaultName = 'Agent-' + (metaSlots.length + 1);
      if (relation === 'child' && selected) {
        parentSlotId = selected.slot.slotId;
        metaCollapsedSlotIds.delete(parentSlotId);
        depth = selectedRow ? (selectedRow.depth + 1) : 1;
        defaultName = selected.slot.name + '.sub';
      } else if (relation === 'sibling' && selected) {
        parentSlotId = selected.slot.parentSlotId || null;
        depth = selectedRow ? selectedRow.depth : 0;
        defaultName = 'Peer-' + (metaSlots.length + 1);
      }
      metaInlineHandled = false;
      metaTreeInlineDraft = {
        mode: 'spawn',
        parentSlotId,
        depth,
        defaultName,
        afterSlotId: selected ? selected.slot.slotId : null,
      };
      renderMetaSlotTree();
    }

    function startTreeInlineRename(slotId) {
      const item = findMetaSlotItem(slotId);
      if (!item) return;
      metaInlineHandled = false;
      metaTreeInlineDraft = {
        mode: 'rename',
        slotId: item.slot.slotId,
        defaultName: item.slot.name,
      };
      renderMetaSlotTree();
    }

    function cancelTreeInlineEdit() {
      if (!metaTreeInlineDraft) return;
      metaInlineHandled = true;
      metaTreeInlineDraft = null;
      renderMetaSlotTree();
      const treeEl = document.getElementById('metaSlotTree');
      if (treeEl && typeof treeEl.focus === 'function') treeEl.focus();
    }

    function commitTreeInlineEdit(rawValue) {
      if (!metaTreeInlineDraft || metaInlineHandled) return;
      metaInlineHandled = true;
      const draft = metaTreeInlineDraft;
      const name = String(rawValue == null ? '' : rawValue).trim() || draft.defaultName;
      metaTreeInlineDraft = null;
      renderMetaSlotTree();
      if (draft.mode === 'spawn') {
        vscode.postMessage({
          command: 'metaSpawnSlot',
          name,
          parentSlotId: draft.parentSlotId || undefined,
          spec: pickSpawnSpec(),
          inlineEdit: true,
        });
      } else if (draft.mode === 'rename' && draft.slotId) {
        if (name && name !== draft.defaultName) {
          vscode.postMessage({
            command: 'meta.renameSlot',
            slotId: draft.slotId,
            name,
          });
        }
      }
      const treeEl = document.getElementById('metaSlotTree');
      if (treeEl && typeof treeEl.focus === 'function') treeEl.focus();
    }

    function renderDraftRowHtml(draft) {
      return '<div class="um-tree-row um-draft-row" data-depth="' + draft.depth + '" style="--depth:' + draft.depth + ';">' +
        '<div class="um-row-main">' +
          '<span class="um-leaf-dot">•</span>' +
          '<input class="tree-inline-edit" id="metaTreeInlineInput" data-inline-draft="spawn" value="' + escapeHtml(draft.defaultName) + '" placeholder="名称，Enter 确认 / Esc 取消" />' +
        '</div>' +
        '<div class="um-row-meta"><span class="pill IDLE">NEW</span></div>' +
      '</div>';
    }

    function renderMetaSlotTree() {
      const container = document.getElementById('metaSlotTree');
      if (!container) return;
      const rows = orderedMetaTreeItems(false);
      if (!rows.length && !metaTreeInlineDraft) {
        container.innerHTML = '<div style="padding: 12px; color: var(--muted); font-size: 12px;">暂无会话，按 Enter 创建</div>';
        return;
      }
      const chunks = [];
      let draftInserted = false;

      rows.forEach(({ item, depth, hasChildren, isCollapsed }) => {
        const slot = item.slot;
        const ep = item.activeEpoch;
        const activeClass = slot.slotId === metaSelectedSlotId ? ' active' : '';
        const modelId = ep && ep.spec && ep.spec.model ? ep.spec.model.modelId : '-';
        const mailboxBadge = (slot.mailbox && slot.mailbox.length > 0) ? (' · 邮箱 ' + slot.mailbox.length) : '';
        const specTitle = 'Epoch #' + (ep ? ep.epochNumber : '-') + ' · ' + ((ep && ep.spec && ep.spec.model && ep.spec.model.provider) || '-') + '/' + modelId;
        const statusPill = (slot.status && slot.status !== 'IDLE') ? ('<span class="pill ' + escapeHtml(slot.status) + '">' + escapeHtml(slot.status) + '</span>') : '';
        const toggleHtml = hasChildren
          ? '<button type="button" class="um-chevron" data-toggle-collapse="' + escapeHtml(slot.slotId) + '" aria-label="折叠或展开子节点">' + (isCollapsed ? '▸' : '▾') + '</button>'
          : '<span class="um-leaf-dot">•</span>';
        const isRenaming = metaTreeInlineDraft && metaTreeInlineDraft.mode === 'rename' && metaTreeInlineDraft.slotId === slot.slotId;
        const nameHtml = isRenaming
          ? '<input class="tree-inline-edit" id="metaTreeInlineInput" data-inline-draft="rename" value="' + escapeHtml(metaTreeInlineDraft.defaultName) + '" />'
          : '<span class="um-node-name">' + escapeHtml(slot.name) + '</span>';

        chunks.push(
          '<div class="um-tree-row' + activeClass + '" data-slot-id="' + escapeHtml(slot.slotId) + '" data-depth="' + depth + '" style="--depth:' + depth + ';" role="treeitem" aria-expanded="' + (hasChildren ? (isCollapsed ? 'false' : 'true') : 'false') + '">' +
            '<div class="um-row-main">' +
              toggleHtml +
              nameHtml +
            '</div>' +
            '<div class="um-row-meta">' +
              '<span class="um-row-spec" title="' + escapeHtml(specTitle) + '">' + escapeHtml(modelId + mailboxBadge) + '</span>' +
              statusPill +
              '<button type="button" class="btn btn-sm um-chat-btn" data-rename-slot="' + escapeHtml(slot.slotId) + '" title="重命名会话 (F2)">重命名</button>' +
              '<button type="button" class="btn btn-sm um-chat-btn" data-archive-slot="' + escapeHtml(slot.slotId) + '" title="归档该会话至丢弃缓存">归档</button>' +
            '</div>' +
          '</div>'
        );

        if (metaTreeInlineDraft && metaTreeInlineDraft.mode === 'spawn' && metaTreeInlineDraft.afterSlotId === slot.slotId) {
          chunks.push(renderDraftRowHtml(metaTreeInlineDraft));
          draftInserted = true;
        }
      });

      if (metaTreeInlineDraft && metaTreeInlineDraft.mode === 'spawn' && !draftInserted) {
        chunks.push(renderDraftRowHtml(metaTreeInlineDraft));
      }

      container.innerHTML = chunks.join('');

      if (metaTreeInlineDraft) {
        const inlineInp = container.querySelector('#metaTreeInlineInput');
        if (inlineInp) {
          if (typeof inlineInp.focus === 'function') inlineInp.focus();
          if (typeof inlineInp.select === 'function') inlineInp.select();
          inlineInp.addEventListener('blur', () => {
            if (!metaInlineHandled && metaTreeInlineDraft) {
              cancelTreeInlineEdit();
            }
          });
        }
      }
    }

    function renderMetaDetail() {
      const nameEl = document.getElementById('metaSelectedName');
      const epBadge = document.getElementById('metaSelectedEpochBadge');
      const statusEl = document.getElementById('metaSelectedStatus');
      const subEl = document.getElementById('metaSelectedSub');
      const specBox = document.getElementById('metaSpecBadges');
      const msgBox = document.getElementById('metaMessageStream');
      const forkSel = document.getElementById('metaForkSource');
      const epTimeline = document.getElementById('metaEpochTimeline');
      const supLog = document.getElementById('metaSupervisionLog');

      if (!metaSelectedDetail || !metaSelectedDetail.slot) {
        if (nameEl) nameEl.innerText = '未选择会话';
        if (epBadge) epBadge.innerText = 'Epoch #-';
        if (statusEl) { statusEl.innerText = '-'; statusEl.className = 'pill IDLE'; }
        if (subEl) { subEl.innerText = ''; subEl.setAttribute('title', ''); }
        if (specBox) specBox.innerHTML = '';
        if (msgBox) msgBox.innerHTML = '';
        if (forkSel) forkSel.innerHTML = '';
        if (epTimeline) epTimeline.innerHTML = '<div class="muted-text">暂无纪元历史</div>';
        if (supLog) supLog.innerHTML = '<div class="muted-text">暂无监督事件</div>';
        return;
      }

      const slot = metaSelectedDetail.slot;
      const ep = metaSelectedDetail.activeEpoch;
      const allEpochs = metaSelectedDetail.allEpochs || [ep];
      const events = metaSelectedDetail.supervisionEvents || [];

      if (nameEl) nameEl.innerText = slot.name;
      if (epBadge) epBadge.innerText = 'Epoch #' + ep.epochNumber;
      if (statusEl) {
        statusEl.innerText = slot.status;
        statusEl.className = 'pill ' + slot.status;
      }
      if (subEl) {
        const parentStr = slot.parentSlotId ? '子会话' : '根会话';
        const policyStr = slot.restartPolicy
          ? (' · ' + slot.restartPolicy.strategy + ' ' + (slot.restartTimestamps || []).length + '/' + slot.restartPolicy.maxRestarts)
          : '';
        subEl.innerText = parentStr + policyStr;
        subEl.setAttribute('title', 'Slot: ' + slot.slotId + ' · Epoch: ' + ep.epochId + (slot.parentSlotId ? ' · 父: ' + slot.parentSlotId : ''));
      }

      if (specBox) {
        const m = (ep.spec && ep.spec.model) || {};
        const env = (ep.spec && ep.spec.env) || {};
        const chips = [
          '<span class="mono-chip model" title="thinking=' + escapeHtml(m.thinking || 'medium') + '">' + escapeHtml((m.provider || '-') + '/' + (m.modelId || '-')) + '</span>',
        ];
        [['skills', env.skills], ['plugins', env.plugins], ['mcp', env.mcpServers], ['tools', env.tools]].forEach(([k, list]) => {
          const arr = Array.isArray(list) ? list : [];
          if (arr.length > 0) {
            chips.push('<span class="mono-chip" title="' + escapeHtml(arr.join(', ')) + '">' + k + ' ' + arr.length + '</span>');
          }
        });
        if (slot.mailbox && slot.mailbox.length > 0) {
          chips.push('<span class="mono-chip">邮箱 ' + slot.mailbox.length + '</span>');
        }
        specBox.innerHTML = chips.join('');
      }

      // 切换 Slot 或升级 Epoch 时同步预填 transform 表单
      if (metaLastPrefilledEpochId !== ep.epochId) {
        metaLastPrefilledEpochId = ep.epochId;
        const m = (ep.spec && ep.spec.model) || {};
        const env = (ep.spec && ep.spec.env) || {};
        document.getElementById('metaTxProvider').value = m.provider || 'deepseek';
        document.getElementById('metaTxModelId').value = m.modelId || 'deepseek-reasoner';
        document.getElementById('metaTxThinking').value = m.thinking || 'medium';
        document.getElementById('metaTxSkills').value = (env.skills || []).join(', ');
        document.getElementById('metaTxPlugins').value = (env.plugins || []).join(', ');
        document.getElementById('metaTxMcpServers').value = (env.mcpServers || []).join(', ');
        document.getElementById('metaTxTools').value = (env.tools || []).join(', ');
      }

      if (forkSel) {
        const prevVal = forkSel.value;
        forkSel.innerHTML = allEpochs.map(e => {
          const stateLabel = e.archived ? '[已归档]' : '[活跃]';
          const modelName = e.spec && e.spec.model ? e.spec.model.modelId : '-';
          return '<option value="' + escapeHtml(e.epochId) + '">Epoch #' + e.epochNumber + ' ' + stateLabel + ' · ' + escapeHtml(modelName) + '</option>';
        }).join('');
        forkSel.value = (prevVal && allEpochs.some(e => e.epochId === prevVal)) ? prevVal : ep.epochId;
      }

      if (epTimeline) {
        epTimeline.innerHTML = allEpochs.map(e => {
          const statusTag = e.archived ? '[已归档]' : '[活跃]';
          const lineage = e.supersedesEpochId
            ? ('SUPERSEDES ' + e.supersedesEpochId)
            : (e.forkedFromEpochId ? ('FORKED_FROM ' + e.forkedFromEpochId) : '');
          const summary = String(e.compactSummary || '');
          const shortSummary = summary.length > 120 ? summary.slice(0, 120) + '...' : summary;
          const ptrs = Array.isArray(e.preservedPointers) ? e.preservedPointers : [];
          const ptrHtml = ptrs.length > 0
            ? '<div class="spec-badges">' + ptrs.map(pid =>
                '<button class="mono-chip ptr" data-pointer-id="' + escapeHtml(pid) + '" title="召回 ' + escapeHtml(pid) + '">' + escapeHtml(shortPtr(pid)) + '</button>'
              ).join('') + '</div>'
            : '';
          return '<div class="epoch-row' + (e.archived ? '' : ' active') + '" title="' + escapeHtml(lineage) + '">' +
            '<div><strong>Epoch #' + e.epochNumber + ' ' + statusTag + '</strong> · ' +
              escapeHtml((e.spec && e.spec.model && e.spec.model.modelId) || '-') +
              ' · ' + (e.messages || []).length + ' 条' +
            '</div>' +
            (summary
              ? '<div class="muted-text" title="' + escapeHtml(summary) + '">' + escapeHtml(shortSummary) + '</div>'
              : '') +
            ptrHtml +
          '</div>';
        }).join('');
      }

      if (supLog) {
        if (events.length === 0) {
          supLog.innerHTML = '<div class="muted-text">暂无监督事件</div>';
        } else {
          supLog.innerHTML = events.map(ev => {
            const ts = relTime(ev.timestamp);
            return '<div class="epoch-row"><div><strong>' + escapeHtml(ev.kind) + '</strong> ' +
              escapeHtml(ev.summary) + ' <span class="muted-text" title="' + escapeHtml(fullTime(ev.timestamp)) + '">' + escapeHtml(ts) + '</span></div></div>';
          }).join('');
        }
      }

      if (msgBox) {
        const messages = ep.messages || [];
        if (messages.length === 0) {
          msgBox.innerHTML = '';
        } else {
          msgBox.innerHTML = messages.map(m => {
            const ts = relTime(m.timestamp);
            const urgTag = m.urgency ? (' · ' + m.urgency) : '';
            const ptrs = Array.isArray(m.pointerIds) ? m.pointerIds : [];
            const ptrHtml = ptrs.length > 0
              ? '<div class="spec-badges" style="margin-top:4px;">' + ptrs.map(pid =>
                  '<button class="mono-chip ptr" data-pointer-id="' + escapeHtml(pid) + '" title="召回 ' + escapeHtml(pid) + '">' + escapeHtml(shortPtr(pid)) + '</button>'
                ).join('') + '</div>'
              : '';
            return '<div class="meta-msg ' + escapeHtml(m.role || 'system') + '">' +
              '<div class="meta-msg-head">' +
                '<strong>' + escapeHtml((m.role || 'system').toUpperCase() + urgTag) + '</strong>' +
                '<span title="' + escapeHtml(fullTime(m.timestamp)) + '">' + escapeHtml(ts) + '</span>' +
              '</div>' +
              '<div>' + escapeHtml(m.content || '') + '</div>' +
              ptrHtml +
            '</div>';
          }).join('');
          msgBox.scrollTop = msgBox.scrollHeight;
        }
      }
    }

    function renderMetaPointerPreview(pointerId, result) {
      const box = document.getElementById('metaPointerPreview');
      if (!box) return;
      const members = (result && result.members) || [];
      const lines = [
        '召回 ' + shortPtr(pointerId) + ' · ' + members.length + ' 条',
      ];
      members.forEach((m, idx) => {
        const p = (m.node && m.node.props) || {};
        lines.push('  ' + (idx + 1) + '. [' + (p.role || 'msg') + '] ' + (p.content || (m.node && m.node.label) || ''));
      });
      box.style.display = 'block';
      box.innerText = lines.join('\\n');
    }

    // ---------- 2. 模型与服务设置（DSH 原生 Providers & Models） ----------

    function showDshSettingsToast(message, isError) {
      const box = document.getElementById('dshSettingsToast');
      if (!box) return;
      if (!message) {
        box.style.display = 'none';
        box.innerText = '';
        return;
      }
      box.style.display = 'block';
      box.className = isError ? 'meta-toast error' : 'meta-toast';
      box.innerText = message;
    }

    function getSelectedDshProvider() {
      return dshProviders.find(p => p.id === selectedDshProviderId) || dshProviders[0] || null;
    }

    function applySettingsState(msg) {
      settingsState = msg;
      document.getElementById('settingsServerUrl').value = msg.serverUrl || 'auto';
      const badge = document.getElementById('serverHealthBadge');
      if (badge) {
        badge.innerText = msg.online ? '在线' : '离线';
        badge.className = msg.online ? 'pill ok' : 'pill down';
      }
      document.getElementById('serverResolvedUrl').innerText = msg.resolvedServerUrl ? ('解析为 ' + msg.resolvedServerUrl) : '';
      updateNavConnection(Boolean(msg.online), msg.resolvedServerUrl || msg.serverUrl);

      dshProviders = Array.isArray(msg.dshProviders) ? msg.dshProviders : [];
      const defaultModel = typeof msg.defaultModel === 'string' ? msg.defaultModel.trim() : '';
      const defBadge = document.getElementById('dshDefaultModelBadge');
      if (defBadge) {
        defBadge.innerText = defaultModel ? ('默认模型：' + defaultModel) : '默认模型：自动选择已配置 Provider';
      }
      const subEl = document.getElementById('dshProvidersSubtitle');
      if (subEl) {
        const confCount = dshProviders.filter(p => p.configured).length;
        const srcText = msg.dshProvidersFromServer ? '来源：DSH 微内核目录' : '来源：内建回退目录';
        subEl.innerText = '共 ' + dshProviders.length + ' 个 Provider · 已配置凭证 ' + confCount + ' 个 · ' + srcText;
      }

      if (msg.focusProviderId && dshProviders.some(p => p.id === msg.focusProviderId)) {
        selectedDshProviderId = msg.focusProviderId;
      } else if (!dshProviders.some(p => p.id === selectedDshProviderId)) {
        const defSlash = defaultModel.indexOf('/');
        const defProv = defSlash > 0 ? defaultModel.slice(0, defSlash) : '';
        if (defProv && dshProviders.some(p => p.id === defProv)) {
          selectedDshProviderId = defProv;
          selectedDshModelId = defaultModel.slice(defSlash + 1);
        } else {
          selectedDshProviderId = (dshProviders[0] && dshProviders[0].id) || '';
        }
      }
      renderDshProvidersPanel();
      syncMetaDefaultModelOptions();
    }

    function syncMetaDefaultModelOptions() {
      const sel = document.getElementById('metaNewSlotModel');
      if (!sel) return;
      const prevVal = (sel.value || '').trim();
      const configuredProviders = (Array.isArray(dshProviders) ? dshProviders : []).filter(
        p => p && p.configured === true && p.enabled !== false
      );
      const defaultModel =
        settingsState && typeof settingsState.defaultModel === 'string'
          ? settingsState.defaultModel.trim()
          : '';

      const validValues = [];
      const groupsHtml = [];

      configuredProviders.forEach(p => {
        const pid = String(p.id || '').trim();
        if (!pid) return;
        const seen = new Set();
        const items = [];
        const addModel = (mid, label) => {
          const cleanId = String(mid || '').trim();
          if (!cleanId || seen.has(cleanId)) return;
          seen.add(cleanId);
          items.push({ id: cleanId, label: String(label || cleanId).trim() || cleanId });
        };
        if (p.defaultModel) addModel(p.defaultModel, p.defaultModel);
        const models = Array.isArray(p.models) ? p.models : [];
        models.forEach(m => {
          if (typeof m === 'string') addModel(m, m);
          else if (m && m.id) addModel(m.id, m.name || m.id);
        });
        if (defaultModel && defaultModel.startsWith(pid + '/')) {
          const defMid = defaultModel.slice(pid.length + 1).trim();
          if (defMid) addModel(defMid, defMid);
        }
        if (items.length === 0) return;

        const groupLabel = p.label && p.label !== pid ? (pid + ' · ' + p.label) : pid;
        const opts = items.map(m => {
          const full = pid + '/' + m.id;
          validValues.push(full);
          const text = m.label && m.label !== m.id ? (m.id + ' · ' + m.label) : (pid + ' / ' + m.id);
          return '<option value="' + escapeHtml(full) + '">' + escapeHtml(text) + '</option>';
        }).join('');
        groupsHtml.push('<optgroup label="' + escapeHtml(groupLabel) + '">' + opts + '</optgroup>');
      });

      if (validValues.length === 0) {
        sel.innerHTML = '<option value="" disabled>请先在「设置」中注册 Provider</option>';
        sel.value = '';
        return;
      }

      sel.innerHTML = groupsHtml.join('');
      if (prevVal && validValues.includes(prevVal)) {
        sel.value = prevVal;
      } else if (defaultModel && validValues.includes(defaultModel)) {
        sel.value = defaultModel;
      } else {
        sel.value = validValues[0];
      }
    }

    function renderDshProvidersPanel() {
      const chipsBox = document.getElementById('dshConfiguredProviders');
      const selectEl = document.getElementById('dshProviderSelect');
      const configured = dshProviders.filter(p => p.configured);

      if (chipsBox) {
        if (configured.length === 0) {
          chipsBox.innerHTML = '<span class="muted-text">暂无已配置凭证的 Provider，请在下方选择 Provider 并保存 API Key</span>';
        } else {
          chipsBox.innerHTML = configured.map(p => {
            const active = p.id === selectedDshProviderId ? ' active' : '';
            return '<button type="button" class="dsh-provider-chip' + active + '" data-dsh-provider="' + escapeHtml(p.id) + '" title="' + escapeHtml(p.defaultBaseURL || p.label) + '">' +
              '<span>' + escapeHtml(p.id) + '</span>' +
              '<span class="dsh-badge-configured">[已配置]</span>' +
            '</button>';
          }).join('');
        }
      }

      const q = (dshProviderQuery || '').trim().toLowerCase();
      const filtered = q
        ? dshProviders.filter(p =>
            p.id.toLowerCase().includes(q) ||
            (p.label && p.label.toLowerCase().includes(q)) ||
            (p.defaultBaseURL && p.defaultBaseURL.toLowerCase().includes(q))
          )
        : dshProviders;

      if (selectEl) {
        if (filtered.length === 0) {
          selectEl.innerHTML = '<option value="">无匹配 Provider</option>';
          selectEl.value = '';
        } else {
          selectEl.innerHTML = filtered.map(p => {
            const tag = p.configured ? '[已配置] ' : '';
            const label = p.label && p.label !== p.id ? (p.id + ' · ' + p.label) : p.id;
            return '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(tag + label) + '</option>';
          }).join('');
          if (filtered.some(p => p.id === selectedDshProviderId)) {
            selectEl.value = selectedDshProviderId;
          } else {
            selectedDshProviderId = filtered[0].id;
            selectEl.value = selectedDshProviderId;
          }
        }
      }

      renderSelectedDshProviderDetail();
    }

    function renderSelectedDshProviderDetail() {
      const p = getSelectedDshProvider();
      const baseEl = document.getElementById('dshProviderBaseUrl');
      const envEl = document.getElementById('dshProviderEnvVar');
      const credBadge = document.getElementById('dshProviderCredBadge');
      const modelSel = document.getElementById('dshModelSelect');
      const keyInput = document.getElementById('dshApiKeyInput');
      const keyHint = document.getElementById('dshApiKeyHint');

      if (keyInput) {
        keyInput.value = '';
        keyInput.type = 'password';
      }

      if (!p) {
        if (baseEl) baseEl.innerText = '-';
        if (envEl) envEl.innerText = '-';
        if (credBadge) {
          credBadge.className = 'dsh-badge-unconfigured';
          credBadge.innerText = '[未配置]';
        }
        if (modelSel) modelSel.innerHTML = '<option value="">暂无可用模型</option>';
        return;
      }

      if (baseEl) baseEl.innerText = p.defaultBaseURL || '(DSH 内置端点)';
      if (envEl) envEl.innerText = p.envVar || '(无需环境变量)';
      if (credBadge) {
        if (p.configured) {
          credBadge.className = 'dsh-badge-configured';
          credBadge.innerText = '[已配置]' + (p.apiKeyMask ? ' · ' + p.apiKeyMask : '');
        } else {
          credBadge.className = 'dsh-badge-unconfigured';
          credBadge.innerText = '[未配置]';
        }
      }
      if (keyHint) {
        keyHint.innerText = p.configured
          ? ('当前 ' + p.id + ' 已配置凭证' + (p.credentialSource ? '（' + p.credentialSource + '）' : '') + '，输入新密钥可覆盖更新。')
          : ('为 ' + p.id + ' 保存 API Key 到 DSH 凭证库，无需手动填写 Base URL。');
      }

      const models = Array.isArray(p.models) ? p.models : [];
      if (modelSel) {
        if (models.length === 0) {
          const fallbackModel = p.defaultModel || 'default';
          modelSel.innerHTML = '<option value="' + escapeHtml(fallbackModel) + '">' + escapeHtml(fallbackModel) + '</option>';
          selectedDshModelId = fallbackModel;
          modelSel.value = fallbackModel;
        } else {
          modelSel.innerHTML = models.map(m => {
            const id = typeof m === 'string' ? m : m.id;
            const label = typeof m === 'string' ? m : (m.name && m.name !== m.id ? (m.id + ' · ' + m.name) : m.id);
            return '<option value="' + escapeHtml(id) + '">' + escapeHtml(label) + '</option>';
          }).join('');
          const hasCurrent = models.some(m => (typeof m === 'string' ? m : m.id) === selectedDshModelId);
          if (!hasCurrent) {
            selectedDshModelId = p.defaultModel || (typeof models[0] === 'string' ? models[0] : models[0].id) || '';
          }
          modelSel.value = selectedDshModelId;
        }
      }
    }

    function renderDshProbeResult(msg) {
      const box = document.getElementById('dshProbeResult');
      if (!box) return;
      box.style.display = 'block';
      const target = (msg.provider || '') + (msg.modelId ? '/' + msg.modelId : '');
      const latency = typeof msg.latencyMs === 'number' ? (' · ' + msg.latencyMs + 'ms') : '';
      if (msg.ok) {
        box.className = 'dsh-probe-box ok';
        box.innerText = '[PASS] ' + target + latency + (msg.detail ? ' · ' + msg.detail : ' · 连通正常');
      } else {
        box.className = 'dsh-probe-box err';
        box.innerText = '[FAIL] ' + target + ' · ' + (msg.error || msg.detail || '连通性测试失败');
      }
    }

    function renderCheckResult(result) {
      const box = document.getElementById('settingsCheckResult');
      if (!box) return;
      if (!result || !result.steps) {
        box.innerHTML = '<div class="muted-text">自检未返回结果</div>';
        return;
      }
      const items = result.steps.map(s => {
        return '<div class="check-item" data-step-id="' + escapeHtml(s.id) + '">' +
          '<span class="check-pill ' + escapeHtml(s.status) + '">' + escapeHtml(s.status) + '</span>' +
          '<div><strong>' + escapeHtml(s.title) + '</strong>' +
          '<div class="check-detail">' + escapeHtml(s.detail || '') + '</div>' +
          (s.hint ? '<div class="check-hint">建议：' + escapeHtml(s.hint) + '</div>' : '') +
          '</div></div>';
      }).join('');
      const title = result.profileName ? (escapeHtml(result.profileName) + ' · ') : '';
      box.innerHTML = items + '<div class="muted-text">' + title + escapeHtml(relTime(result.ranAtMs || Date.now())) + '</div>';
    }

    // ---------- 3. 遥测与记忆图谱 ----------

    function applyTelemetryData(msg) {
      rawSessions = Array.isArray(msg.sessions) ? msg.sessions : [];
      if (Array.isArray(msg.persistedMemories)) {
        persistedMemories = msg.persistedMemories;
      }
      updateNavConnection(msg.online !== false, msg.serverUrl);

      const stats = msg.stats || {};
      const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.innerText = String(val); };
      setTxt('statActiveCount', stats.activeSessionCount || 0);
      setTxt('statTotalCount', stats.totalSessionCount || rawSessions.length);
      setTxt('statTotalTokens', (stats.totalTokens || 0).toLocaleString());
      setTxt('statTotalMemory', (((stats.totalMemoryBytes || 0) / (1024 * 1024)).toFixed(1)) + ' MB');
      setTxt('statPersistedMemory', persistedMemories.length);
      setTxt('navBadgeTelemetry', rawSessions.length);
      if (typeof msg.archivedCount === 'number') {
        setTxt('navBadgeArchive', msg.archivedCount);
      }

      if (rawSessions.length === 0) {
        selectedTelemetryAgentId = '';
      } else if (!selectedTelemetryAgentId || !rawSessions.some(s => s.agentId === selectedTelemetryAgentId)) {
        selectedTelemetryAgentId = rawSessions[0].agentId;
      }

      updateTelemetryDropdowns();
      renderTelemetrySessions();
      renderPersistedMemories();
      if (currentSection === 'telemetry') {
        if (currentTelemetryTab === 'gantt') renderGanttChart();
        else if (currentTelemetryTab === 'cloud') requestWordCloud();
      }
    }

    function updateTelemetryDropdowns() {
      ['cloudAgentFilter', 'ganttAgentFilter'].forEach(id => {
        const sel = document.getElementById(id);
        if (!sel) return;
        const prev = sel.value || '*';
        sel.innerHTML = '<option value="*">全部 Agent</option>' + rawSessions.map(s =>
          '<option value="' + escapeHtml(s.agentId) + '">' + escapeHtml(s.displayName || s.agentId) + '</option>'
        ).join('');
        sel.value = (prev === '*' || rawSessions.some(s => s.agentId === prev)) ? prev : '*';
      });
    }

    function renderTelemetrySessions() {
      const list = document.getElementById('telemetrySessionList');
      const title = document.getElementById('telemetrySessionTitle');
      const meta = document.getElementById('telemetrySessionMeta');
      const logBox = document.getElementById('telemetryLogBox');
      if (!list) return;

      if (rawSessions.length === 0) {
        list.innerHTML = '<div style="padding: 12px;" class="muted-text">暂无活跃会话</div>';
        if (title) title.innerText = '暂无活跃会话';
        if (meta) meta.innerText = '';
        if (logBox) logBox.innerHTML = '<div class="muted-text">暂无日志</div>';
        return;
      }

      const tokenTotalOf = (s) =>
        typeof s.totalTokens === 'number'
          ? s.totalTokens
          : ((s.totalTokens && s.totalTokens.total) || 0);

      list.innerHTML = rawSessions.map(s => {
        const active = s.agentId === selectedTelemetryAgentId ? ' active' : '';
        return '<div class="session-mini-item' + active + '" data-telemetry-agent="' + escapeHtml(s.agentId) + '">' +
          '<div style="display:flex;justify-content:space-between;gap:6px;">' +
            '<strong>' + escapeHtml(s.displayName || s.agentId) + '</strong>' +
            '<span class="pill ' + escapeHtml(s.status || 'IDLE') + '">' + escapeHtml(s.status || 'IDLE') + '</span>' +
          '</div>' +
          '<div class="muted-text">' + escapeHtml(s.agentTypeName || 'SessionSlot') + ' · ' + tokenTotalOf(s) + ' tok</div>' +
        '</div>';
      }).join('');

      const cur = rawSessions.find(s => s.agentId === selectedTelemetryAgentId) || rawSessions[0];
      if (cur) {
        if (title) title.innerText = cur.displayName || cur.agentId;
        if (meta) {
          meta.innerText = tokenTotalOf(cur) + ' tokens';
          meta.setAttribute('title', cur.agentId);
        }
        if (logBox) {
          const logs = Array.isArray(cur.logs) ? cur.logs : [];
          logBox.innerHTML = logs.map(l => '<div>' + escapeHtml(l) + '</div>').join('') || '<div class="muted-text">暂无执行日志</div>';
          logBox.scrollTop = logBox.scrollHeight;
        }
      }
    }

    function renderPersistedMemories() {
      const countEl = document.getElementById('persistedMemoryCount');
      const box = document.getElementById('persistedMemoryBox');
      if (countEl) countEl.innerText = persistedMemories.length + ' 条';
      if (!box) return;
      if (!persistedMemories.length) {
        box.innerHTML = '<div class="muted-text">暂无持久化记忆</div>';
        return;
      }
      box.innerHTML = persistedMemories.slice(0, 30).map(m => {
        const ts = relTime(m.createdAt);
        const text = String(m.content || '').replace(/\\s+/g, ' ').trim();
        const short = text.length > 140 ? text.slice(0, 140) + '...' : text;
        return '<div title="' + escapeHtml(m.senderId || '') + '"><strong>' + escapeHtml(m.topic || 'memory') + '</strong> ' +
          escapeHtml(short) +
          (ts ? ' <span class="muted-text" title="' + escapeHtml(fullTime(m.createdAt)) + '">' + escapeHtml(ts) + '</span>' : '') +
        '</div>';
      }).join('');
    }

    function syncDashGanttModeButtons() {
      const timeBtn = document.getElementById('btnDashGanttModeTime');
      const stepsBtn = document.getElementById('btnDashGanttModeSteps');
      if (timeBtn) {
        timeBtn.className = 'gantt-mode-btn' + (dashGanttMode === 'time' ? ' active' : '');
        timeBtn.setAttribute('aria-pressed', dashGanttMode === 'time' ? 'true' : 'false');
      }
      if (stepsBtn) {
        stepsBtn.className = 'gantt-mode-btn' + (dashGanttMode === 'steps' ? ' active' : '');
        stepsBtn.setAttribute('aria-pressed', dashGanttMode === 'steps' ? 'true' : 'false');
      }
    }

    function dashGanttTipText(kind, item) {
      if (!item) return '';
      if (kind === 'live') return item.label + ' · 进行中';
      const parts = [];
      if (dashGanttMode === 'steps' && typeof item.stepNumber === 'number') parts.push('#' + item.stepNumber);
      parts.push(item.label);
      const dur = SG.formatDuration(item.durationMs);
      if (dur) parts.push(dur);
      if (typeof item.tokens === 'number') parts.push(item.tokens + ' tokens');
      return parts.filter(Boolean).join(' · ');
    }

    function renderGanttChart() {
      const chart = document.getElementById('ganttChart');
      if (!chart) return;
      syncDashGanttModeButtons();
      const filter = (document.getElementById('ganttAgentFilter') && document.getElementById('ganttAgentFilter').value) || '*';
      const activeSessions = rawSessions.filter(s => filter === '*' || s.agentId === filter);
      const allSpans = [];
      activeSessions.forEach(s => {
        (s.ganttSpans || []).forEach(span => {
          allSpans.push(span);
        });
      });
      if (allSpans.length === 0) {
        dashGanttLayout = null;
        chart.innerHTML = '<div class="muted-text">暂无甘特执行记录</div>';
        return;
      }
      const model = SG.fromTelemetry(allSpans, []);
      const width = (chart.clientWidth && chart.clientWidth > 160) ? (chart.clientWidth - 24) : 640;
      const lay = SG.layoutGantt(model, {
        width,
        labelWidth: 56,
        rowHeight: 16,
        rowGap: 6,
        padTop: 6,
        mode: dashGanttMode,
      });
      dashGanttLayout = lay;

      const modeText = dashGanttMode === 'steps' ? '按执行步数（等宽顺序）' : ('按时间长度 · 跨度 ' + (SG.formatDuration(lay.spanMs) || '0ms'));
      const parts = [];
      parts.push('<div class="gantt-meta-line"><span>' + escapeHtml(lay.bars.length + ' 段' + (lay.markers.length ? (' · ' + lay.markers.length + ' 进行中') : '')) + '</span><span>' + escapeHtml(modeText) + '</span></div>');
      parts.push('<svg class="gantt-svg" viewBox="0 0 ' + lay.width + ' ' + lay.height + '" width="' + lay.width + '" height="' + lay.height + '" role="img" aria-label="遥测三轨甘特图">');
      lay.tracks.forEach(t => {
        parts.push('<rect class="g-row" x="' + lay.plotX + '" y="' + t.y + '" width="' + lay.plotW + '" height="' + t.h + '" rx="2"/>');
        parts.push('<text class="g-track-label" x="0" y="' + (t.y + t.h - 3) + '">' + escapeHtml(t.label) + '</text>');
      });
      lay.bars.forEach(b => {
        const tip = dashGanttTipText('bar', b);
        parts.push('<rect class="g-bar ' + b.track + '" data-dash-gantt-bar="' + b.index + '" x="' + b.x.toFixed(1) + '" y="' + b.y + '" width="' + b.w.toFixed(1) + '" height="' + b.h + '" rx="2" aria-label="' + escapeHtml(tip) + '"><title>' + escapeHtml(tip) + '</title></rect>');
      });
      lay.markers.forEach(m => {
        const tip = dashGanttTipText('live', m);
        parts.push('<rect class="g-live" data-dash-gantt-live="' + m.index + '" x="' + (m.x - 1).toFixed(1) + '" y="' + (m.y - 1) + '" width="2" height="' + (m.h + 2) + '" aria-label="' + escapeHtml(tip) + '"><title>' + escapeHtml(tip) + '</title></rect>');
        parts.push('<circle class="g-live" data-dash-gantt-live="' + m.index + '" cx="' + m.x.toFixed(1) + '" cy="' + (m.y + m.h / 2) + '" r="3.5"><title>' + escapeHtml(tip) + '</title></circle>');
      });
      parts.push('</svg>');
      parts.push('<div class="gantt-tip" id="dashGanttTip" role="tooltip"></div>');
      chart.innerHTML = parts.join('');
    }

    function requestWordCloud() {
      const agentFilter = (document.getElementById('cloudAgentFilter') && document.getElementById('cloudAgentFilter').value) || '*';
      const timeMs = parseInt((document.getElementById('cloudTimeFilter') && document.getElementById('cloudTimeFilter').value) || '0', 10);
      const mode = (document.getElementById('cloudModeFilter') && document.getElementById('cloudModeFilter').value) || 'natural';
      vscode.postMessage({
        command: 'getWordCloud',
        options: {
          agentFilter: [agentFilter],
          timeHorizonMs: isNaN(timeMs) ? 0 : timeMs,
          monitoredWords: mode === 'monitored' ? ['unimap', 'ptc', 'kernel', 'token', 'memory', 'agent', 'gantt'] : undefined,
        },
      });
    }

    // ---------- 4. 归档与恢复 (archive) ----------

    function formatRemaining(ms) {
      if (ms <= 0) return '已到期';
      const min = Math.floor(ms / 60000);
      if (min < 60) return min + ' 分钟';
      const hours = Math.floor(min / 60);
      if (hours < 24) return hours + ' 小时 ' + (min % 60) + ' 分钟';
      const days = Math.floor(hours / 24);
      return days + ' 天 ' + (hours % 24) + ' 小时';
    }

    function renderLostBuffer() {
      renderMetaopsSessionList();
      renderMetaopsSessionDetail();
    }

    // ---------- 统一事件绑定（全 addEventListener，零内联 handler） ----------

    function on(id, event, fn) {
      const el = document.getElementById(id);
      if (el) el.addEventListener(event, fn);
    }

    // 左侧导航
    on('navMeta', 'click', () => switchSection('meta'));
    on('navMetaops', 'click', () => switchSection('metaops'));
    on('btnMetaOpenMetaops', 'click', () => switchSection('metaops'));
    on('navSettings', 'click', () => switchSection('settings'));
    on('navPresets', 'click', () => switchSection('presets'));

    // 会话操作 (metaops) 交互绑定
    on('btnMetaopsRefresh', 'click', () => {
      requestMetaopsSessions();
      vscode.postMessage({ command: 'loadLostBuffer' });
      if (metaopsSelectedSlotId) requestMetaopsSessionDetail(metaopsSelectedSlotId, metaopsSelectedEpochId);
    });
    on('metaopsSearchInput', 'input', () => {
      requestMetaopsSessions();
      renderMetaopsSessionList();
    });
    function setMetaopsStateFilter(nextFilter) {
      if (nextFilter === 'all' || nextFilter === 'active' || nextFilter === 'silent' || nextFilter === 'archived') {
        metaopsStateFilter = nextFilter;
        renderMetaopsSessionList();
      }
    }
    on('btnFilterAll', 'click', () => setMetaopsStateFilter('all'));
    on('btnFilterActive', 'click', () => setMetaopsStateFilter('active'));
    on('btnFilterSilent', 'click', () => setMetaopsStateFilter('silent'));
    on('btnFilterArchived', 'click', () => setMetaopsStateFilter('archived'));

    on('metaopsSessionList', 'click', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      const actBtn = target.closest('[data-session-activate]');
      if (actBtn) {
        const sid = actBtn.getAttribute('data-session-activate');
        if (sid) vscode.postMessage({ command: 'openSlotInSidebar', slotId: sid });
        return;
      }
      const discBtn = target.closest('[data-session-disconnect]');
      if (discBtn) {
        const sid = discBtn.getAttribute('data-session-disconnect');
        if (sid) vscode.postMessage({ command: 'disconnectSlotFromSidebar', slotId: sid });
        return;
      }
      const archBtn = target.closest('[data-session-archive]');
      if (archBtn) {
        const sid = archBtn.getAttribute('data-session-archive');
        if (sid) vscode.postMessage({ command: 'archiveSession', slotId: sid, agentId: sid });
        return;
      }
      const restoreBtn = target.closest('[data-session-restore]');
      if (restoreBtn) {
        const sid = restoreBtn.getAttribute('data-session-restore');
        const isLbOnly = restoreBtn.getAttribute('data-lb-only') === '1';
        if (sid) {
          if (isLbOnly) vscode.postMessage({ command: 'restoreSession', agentId: sid });
          else vscode.postMessage({ command: 'metaopsResume', slotId: sid });
        }
        return;
      }
      const purgeBtn = target.closest('[data-session-purge]');
      if (purgeBtn) {
        const sid = purgeBtn.getAttribute('data-session-purge');
        if (sid) vscode.postMessage({ command: 'purgeSession', agentId: sid });
        return;
      }
      const resumeBtn = target.closest('[data-metaops-resume]');
      if (resumeBtn) {
        const sid = resumeBtn.getAttribute('data-metaops-resume');
        if (sid) vscode.postMessage({ command: 'metaopsResume', slotId: sid });
        return;
      }
      const row = target.closest('[data-metaops-slot]');
      if (row) {
        const sid = row.getAttribute('data-metaops-slot');
        if (sid) {
          metaopsSelectedSlotId = sid;
          metaopsSelectedEpochId = '';
          metaopsRangeStartId = '';
          metaopsRangeEndId = '';
          renderMetaopsCompactPreview(null);
          renderMetaopsSessionList();
          const unified = getUnifiedMetaopsSessions();
          const found = unified.find(s => s.slotId === sid);
          if (found && found.source === 'lost_buffer') {
            metaopsDetail = null;
            renderMetaopsSessionDetail();
          } else {
            requestMetaopsSessionDetail(sid);
          }
        }
      }
    });

    on('metaopsSessionList', 'keydown', (e) => {
      const unified = getUnifiedMetaopsSessions();
      const filtered = metaopsStateFilter === 'all' ? unified : unified.filter(s => s.displayState === metaopsStateFilter);
      const ordered = orderMetaopsSessionsByTree(filtered);
      if (!ordered.length) return;
      if (e.key === '/') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const inp = document.getElementById('metaopsSearchInput');
        if (inp && typeof inp.focus === 'function') inp.focus();
        return;
      }
      const idx = ordered.findIndex(o => o.session.slotId === metaopsSelectedSlotId);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const nextIdx =
          idx < 0
            ? 0
            : e.key === 'ArrowDown'
              ? Math.min(ordered.length - 1, idx + 1)
              : Math.max(0, idx - 1);
        const nextItem = ordered[nextIdx].session;
        const nextSid = nextItem.slotId;
        if (nextSid && nextSid !== metaopsSelectedSlotId) {
          metaopsSelectedSlotId = nextSid;
          metaopsSelectedEpochId = '';
          metaopsRangeStartId = '';
          metaopsRangeEndId = '';
          renderMetaopsCompactPreview(null);
          renderMetaopsSessionList();
          if (nextItem.source === 'lost_buffer') {
            metaopsDetail = null;
            renderMetaopsSessionDetail();
          } else {
            requestMetaopsSessionDetail(nextSid);
          }
        }
        return;
      }
      if (e.key === 'Enter' && metaopsSelectedSlotId) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        vscode.postMessage({ command: 'metaopsResume', slotId: metaopsSelectedSlotId });
      }
    });

    on('metaopsEpochSelect', 'change', () => {
      const sel = document.getElementById('metaopsEpochSelect');
      const epId = sel ? sel.value : '';
      if (epId) {
        metaopsSelectedEpochId = epId;
        metaopsRangeStartId = '';
        metaopsRangeEndId = '';
        renderMetaopsCompactPreview(null);
        requestMetaopsSessionDetail(metaopsSelectedSlotId, epId);
      }
    });

    on('btnMetaopsActivate', 'click', () => {
      const sid = metaopsSelectedSlotId || metaSelectedSlotId;
      if (!sid) {
        showMetaToast('请先在左侧选择目标会话', true);
        return;
      }
      vscode.postMessage({ command: 'openSlotInSidebar', slotId: sid });
    });

    on('btnMetaopsArchive', 'click', () => {
      const sid = metaopsSelectedSlotId || metaSelectedSlotId;
      if (!sid) {
        showMetaToast('请先在左侧选择目标会话', true);
        return;
      }
      vscode.postMessage({ command: 'archiveSession', slotId: sid, agentId: sid });
    });

    on('btnMetaopsResume', 'click', () => {
      const sid = metaopsSelectedSlotId || metaSelectedSlotId;
      if (!sid) {
        showMetaToast('请先在左侧选择目标会话', true);
        return;
      }
      const unified = getUnifiedMetaopsSessions();
      const found = unified.find(s => s.slotId === sid);
      if (found && found.source === 'lost_buffer') {
        vscode.postMessage({ command: 'restoreSession', agentId: sid });
      } else {
        vscode.postMessage({ command: 'metaopsResume', slotId: sid });
      }
    });

    on('btnMetaopsPurge', 'click', () => {
      const sid = metaopsSelectedSlotId || metaSelectedSlotId;
      if (!sid) {
        showMetaToast('请先在左侧选择目标归档会话', true);
        return;
      }
      vscode.postMessage({ command: 'purgeSession', agentId: sid });
    });

    on('metaopsMessageTimeline', 'click', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      const startBtn = target.closest('[data-msg-range-start]');
      if (startBtn) {
        metaopsRangeStartId = startBtn.getAttribute('data-msg-range-start') || '';
        renderMetaopsSessionDetail();
        return;
      }
      const endBtn = target.closest('[data-msg-range-end]');
      if (endBtn) {
        metaopsRangeEndId = endBtn.getAttribute('data-msg-range-end') || '';
        renderMetaopsSessionDetail();
        return;
      }
      const trimBtn = target.closest('[data-msg-trim-until]');
      if (trimBtn) {
        const msgId = trimBtn.getAttribute('data-msg-trim-until') || '';
        if (msgId && metaopsSelectedSlotId) {
          vscode.postMessage({
            command: 'metaopsTrim',
            slotId: metaopsSelectedSlotId,
            keepUntilMessageId: msgId,
          });
        }
        return;
      }
      const forkBtn = target.closest('[data-msg-fork-at]');
      if (forkBtn) {
        const msgId = forkBtn.getAttribute('data-msg-fork-at') || '';
        if (msgId && metaopsSelectedSlotId) {
          vscode.postMessage({
            command: 'metaopsForkAt',
            slotId: metaopsSelectedSlotId,
            epochId: metaopsSelectedEpochId || undefined,
            messageId: msgId,
          });
        }
        return;
      }
      const row = target.closest('[data-metaops-msg]');
      if (row) {
        const msgId = row.getAttribute('data-metaops-msg') || '';
        if (msgId) {
          if (metaopsExpandedMsgIds.has(msgId)) metaopsExpandedMsgIds.delete(msgId);
          else metaopsExpandedMsgIds.add(msgId);
          renderMetaopsSessionDetail();
        }
      }
    });

    on('btnMetaopsClearRange', 'click', () => {
      metaopsRangeStartId = '';
      metaopsRangeEndId = '';
      renderMetaopsCompactPreview(null);
      renderMetaopsSessionDetail();
    });

    on('btnMetaopsTrimUntil', 'click', () => {
      const cutId = metaopsRangeEndId || metaopsRangeStartId;
      if (!metaopsSelectedSlotId || !cutId) {
        showMetaToast('请先在消息时间轴中选择截断点（悬停点击“终点”或“截断至此”）', true);
        return;
      }
      vscode.postMessage({
        command: 'metaopsTrim',
        slotId: metaopsSelectedSlotId,
        keepUntilMessageId: cutId,
      });
    });

    on('btnMetaopsTrimDrop', 'click', () => {
      if (!metaopsSelectedSlotId || !metaopsRangeStartId || !metaopsRangeEndId) {
        showMetaToast('请先在消息时间轴中同时设置“起点”与“终点”区间', true);
        return;
      }
      vscode.postMessage({
        command: 'metaopsTrim',
        slotId: metaopsSelectedSlotId,
        dropRange: { fromId: metaopsRangeStartId, toId: metaopsRangeEndId },
      });
    });

    function triggerMetaopsCompact(dryRun) {
      if (!metaopsSelectedSlotId) {
        showMetaToast('请先选择目标会话', true);
        return;
      }
      const stratEl = document.getElementById('metaopsCompactStrategy');
      const instEl = document.getElementById('metaopsCompactInstruction');
      vscode.postMessage({
        command: 'metaopsCompactRange',
        slotId: metaopsSelectedSlotId,
        fromId: metaopsRangeStartId || undefined,
        toId: metaopsRangeEndId || undefined,
        strategy: stratEl ? stratEl.value : 'agentic',
        instruction: instEl ? String(instEl.value || '').trim() || undefined : undefined,
        dryRun: Boolean(dryRun),
      });
    }

    on('btnMetaopsCompactPreview', 'click', () => triggerMetaopsCompact(true));
    on('btnMetaopsCompactApply', 'click', () => triggerMetaopsCompact(false));
    on('btnMetaopsCompactConfirm', 'click', () => {
      renderMetaopsCompactPreview(null);
      triggerMetaopsCompact(false);
    });
    on('btnMetaopsCompactDismiss', 'click', () => renderMetaopsCompactPreview(null));

    // 预设与插件事件
    on('btnPresetsRefresh', 'click', () => vscode.postMessage({ command: 'presetsRequestState' }));
    on('btnPresetNew', 'click', () => {
      presetEditId = '';
      renderPresetList();
      renderPresetForm(true);
    });
    on('btnPresetCancel', 'click', () => {
      presetEditId = null;
      renderPresetList();
      renderPresetForm();
    });
    on('btnPresetSave', 'click', () => {
      const preset = readPresetForm();
      if (!PRESET_ID_RE.test(preset.id)) {
        showPresetsToast('ID 仅限小写字母、数字与连字符', true);
        return;
      }
      showPresetsToast('', false);
      vscode.postMessage({ command: 'presetUpsert', preset });
    });
    on('presetList', 'click', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      const foldBtn = target.closest('[data-preset-fold]');
      if (foldBtn) {
        const fid = foldBtn.getAttribute('data-preset-fold');
        if (fid) {
          if (presetCollapsedIds.has(fid)) presetCollapsedIds.delete(fid);
          else presetCollapsedIds.add(fid);
          renderPresetList();
        }
        return;
      }
      const defBtn = target.closest('[data-preset-default]');
      if (defBtn) {
        vscode.postMessage({ command: 'presetSetDefault', id: defBtn.getAttribute('data-preset-default') || '' });
        return;
      }
      const delBtn = target.closest('[data-preset-delete]');
      if (delBtn) {
        const id = delBtn.getAttribute('data-preset-delete');
        if (id) vscode.postMessage({ command: 'presetDelete', id });
        return;
      }
      const row = target.closest('[data-preset-row]');
      if (row) {
        presetEditId = row.getAttribute('data-preset-row') || null;
        renderPresetList();
        renderPresetForm(true);
      }
    });
    on('presetList', 'keydown', (e) => {
      if (e.key !== 'Enter') return;
      const target = e.target;
      if (!target || typeof target.closest !== 'function' || target.closest('button')) return;
      const row = target.closest('[data-preset-row]');
      if (row) {
        presetEditId = row.getAttribute('data-preset-row') || null;
        renderPresetList();
        renderPresetForm(true);
      }
    });
    on('presetSkillSuggest', 'click', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      const chip = target.closest('[data-skill-suggest]');
      if (!chip) return;
      const list = parseCommaList(ppGetVal('presetFormSkills'));
      const name = chip.getAttribute('data-skill-suggest');
      if (name && list.indexOf(name) < 0) list.push(name);
      ppSetVal('presetFormSkills', list.join(', '));
      renderSkillSuggest();
    });
    on('presetFormSkills', 'input', renderSkillSuggest);
    on('pluginList', 'click', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      const groupBtn = target.closest('[data-plugin-group-fold]');
      if (groupBtn) {
        const gkey = groupBtn.getAttribute('data-plugin-group-fold');
        if (gkey) {
          if (pluginGroupCollapsed.has(gkey)) pluginGroupCollapsed.delete(gkey);
          else pluginGroupCollapsed.add(gkey);
          renderPluginList();
        }
        return;
      }
      const toggle = target.closest('[data-plugin-toggle]');
      if (toggle) {
        const name = toggle.getAttribute('data-plugin-toggle');
        const enabled = toggle.getAttribute('data-enabled') !== '1';
        toggle.disabled = true;
        if (name) vscode.postMessage({ command: 'pluginSetEnabled', name, enabled });
        return;
      }
      const rm = target.closest('[data-plugin-remove]');
      if (rm) {
        const name = rm.getAttribute('data-plugin-remove');
        if (name) vscode.postMessage({ command: 'pluginRemove', name });
      }
    });
    on('btnPluginInstall', 'click', requestPluginInstall);
    on('pluginSpecInput', 'keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) requestPluginInstall();
    });
    on('navTelemetry', 'click', () => switchSection('telemetry'));
    on('btnNavRefresh', 'click', () => {
      vscode.postMessage({ command: 'metaRefresh', slotId: metaSelectedSlotId || undefined });
      vscode.postMessage({ command: 'refreshTelemetry' });
      vscode.postMessage({ command: 'refreshMemories' });
      if (currentSection === 'settings') vscode.postMessage({ command: 'settingsRequestState' });
      if (currentSection === 'metaops') {
        requestMetaopsSessions();
        vscode.postMessage({ command: 'loadLostBuffer' });
      }
    });

    // 元操作栏
    on('btnMetaRefresh', 'click', () => {
      vscode.postMessage({ command: 'metaRefresh', slotId: metaSelectedSlotId || undefined });
    });

    function pickSpawnSpec() {
      const sel = document.getElementById('metaNewSlotModel');
      const val = sel ? String(sel.value || '').trim() : '';
      const slash = val.indexOf('/');
      if (slash > 0 && slash < val.length - 1) {
        return {
          model: {
            provider: val.slice(0, slash),
            modelId: val.slice(slash + 1),
            thinking: 'medium',
          },
        };
      }
      return undefined;
    }

    on('btnMetaOpenInSidebar', 'click', () => {
      if (metaSelectedSlotId) {
        vscode.postMessage({ command: 'openSlotInSidebar', slotId: metaSelectedSlotId });
      }
    });

    on('btnMetaSimulateCrash', 'click', () => {
      if (metaSelectedSlotId) {
        vscode.postMessage({ command: 'metaSimulateCrash', slotId: metaSelectedSlotId, reason: 'ui_crash_drill' });
      }
    });

    function pickRepairTarget() {
      if (metaSelectedDetail && metaSelectedDetail.slot && metaSelectedDetail.slot.status === 'CRASHED') {
        return metaSelectedDetail.slot.slotId;
      }
      if (metaPid0Report && Array.isArray(metaPid0Report.crashedSlotIds) && metaPid0Report.crashedSlotIds.length > 0) {
        return metaPid0Report.crashedSlotIds[0];
      }
      return metaSelectedSlotId;
    }

    on('btnMetaPid0Recover', 'click', () => {
      const target = pickRepairTarget();
      if (target) vscode.postMessage({ command: 'metaPid0Repair', slotId: target, action: 'recover' });
    });
    on('btnMetaPid0Rollback', 'click', () => {
      const target = pickRepairTarget();
      if (target) vscode.postMessage({ command: 'metaPid0Repair', slotId: target, action: 'rollback' });
    });
    on('btnMetaPid0ResetEnv', 'click', () => {
      const target = pickRepairTarget();
      if (target) vscode.postMessage({ command: 'metaPid0Repair', slotId: target, action: 'reset_env' });
    });

    on('btnMetaTransform', 'click', () => {
      if (!metaSelectedSlotId) {
        showMetaToast('请先选中目标会话 Slot', true);
        return;
      }
      vscode.postMessage({
        command: 'metaTransform',
        slotId: metaSelectedSlotId,
        specPatch: {
          model: {
            provider: document.getElementById('metaTxProvider').value.trim() || 'deepseek',
            modelId: document.getElementById('metaTxModelId').value.trim() || 'deepseek-chat',
            thinking: document.getElementById('metaTxThinking').value || 'medium',
          },
          env: {
            skills: parseCommaList(document.getElementById('metaTxSkills').value),
            plugins: parseCommaList(document.getElementById('metaTxPlugins').value),
            mcpServers: parseCommaList(document.getElementById('metaTxMcpServers').value),
            tools: parseCommaList(document.getElementById('metaTxTools').value),
          },
        },
        stopUrgency: document.getElementById('metaTxStopUrgency').value || 'step',
        compactStrategy: document.getElementById('metaTxCompactStrategy').value || 'agentic',
        actor: document.getElementById('metaTxActor').value || 'user',
        approved: Boolean(document.getElementById('metaTxApproved').checked),
      });
    });

    on('btnMetaFork', 'click', () => {
      const sourceId = (document.getElementById('metaForkSource').value || metaSelectedSlotId || '').trim();
      if (!sourceId) {
        showMetaToast('请先选中可复制的源 Slot 或 Epoch', true);
        return;
      }
      const nameInput = document.getElementById('metaForkName');
      vscode.postMessage({
        command: 'metaFork',
        sourceId,
        name: (nameInput.value || '').trim() || undefined,
        compactStrategy: document.getElementById('metaForkCompactStrategy').value || 'identity',
      });
      nameInput.value = '';
    });

    // DSH 微内核控制按钮
    on('btnDshProbe', 'click', () => {
      vscode.postMessage({ command: 'meta.dshProbe' });
    });
    on('btnDshSwitchSlot', 'click', () => {
      const dsh = metaDshKernel || (metaPid0Report && metaPid0Report.dshKernel) || null;
      const targetSlot = dsh && dsh.activeSlot === 'slot-b' ? 'slot-a' : 'slot-b';
      vscode.postMessage({ command: 'meta.dshSwitchSlot', targetSlot });
    });

    // .um 大纲查看 / 复制 / 同步面板
    function toggleUmDrawer(open) {
      metaUmOpen = open;
      const modal = document.getElementById('metaUmModal');
      const ta = document.getElementById('metaUmTextarea');
      if (modal) modal.style.display = open ? 'flex' : 'none';
      if (open && ta) {
        ta.value = metaUmTextCache || formatLocalUmOutline();
      }
    }

    on('btnMetaViewUm', 'click', () => {
      const nextOpen = !metaUmOpen;
      metaUmTextCache = '';
      toggleUmDrawer(nextOpen);
      if (nextOpen) {
        vscode.postMessage({ command: 'meta.exportUm' });
      }
    });
    on('btnMetaCloseUm', 'click', () => toggleUmDrawer(false));
    on('btnMetaCopyUm', 'click', () => {
      const ta = document.getElementById('metaUmTextarea');
      const umText = (ta && ta.value) ? ta.value : formatLocalUmOutline();
      vscode.postMessage({ command: 'meta.copyUm', umText });
    });
    on('btnMetaSyncUm', 'click', () => {
      const ta = document.getElementById('metaUmTextarea');
      const umText = (ta && ta.value) ? ta.value : '';
      vscode.postMessage({ command: 'meta.syncUm', umText });
    });

    function spawnTreeRelation(relation) {
      const rows = orderedMetaTreeItems(false);
      const selectedRow = rows.find(r => r.item.slot.slotId === metaSelectedSlotId) || null;
      let parentSlotId = null;
      let defaultName = 'Root-' + (metaSlots.length + 1);
      if (relation === 'child' && selectedRow) {
        parentSlotId = selectedRow.item.slot.slotId;
        metaCollapsedSlotIds.delete(parentSlotId);
        defaultName = selectedRow.item.slot.name + '.sub';
      } else if (relation === 'sibling' && selectedRow) {
        if (selectedRow.depth === 0 || !selectedRow.parentSlotId) {
          parentSlotId = null;
          defaultName = 'Root-' + (metaSlots.length + 1);
        } else {
          parentSlotId = selectedRow.parentSlotId;
          defaultName = 'Peer-' + (metaSlots.length + 1);
        }
      }
      metaPendingRenameAfterSpawn = true;
      vscode.postMessage({
        command: 'metaSpawnSlot',
        name: defaultName,
        parentSlotId,
        spec: pickSpawnSpec(),
      });
    }

    // 监督树事件委托：折叠/展开、重命名、归档、选中检视、双击改名与键盘大纲快捷键
    on('metaSlotTree', 'click', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      if (target.closest('.tree-inline-edit')) return;
      const toggleBtn = target.closest('[data-toggle-collapse]');
      if (toggleBtn) {
        const sid = toggleBtn.getAttribute('data-toggle-collapse');
        if (sid) {
          if (metaCollapsedSlotIds.has(sid)) metaCollapsedSlotIds.delete(sid);
          else metaCollapsedSlotIds.add(sid);
          renderMetaSlotTree();
        }
        return;
      }
      const renameBtn = target.closest('[data-rename-slot]');
      if (renameBtn) {
        const slotId = renameBtn.getAttribute('data-rename-slot');
        if (slotId) {
          const item = findMetaSlotItem(slotId);
          vscode.postMessage({
            command: 'promptRenameSlot',
            slotId,
            currentName: (item && item.slot && item.slot.name) || undefined,
          });
        }
        return;
      }
      const archiveBtn = target.closest('[data-archive-slot]');
      if (archiveBtn) {
        const slotId = archiveBtn.getAttribute('data-archive-slot');
        if (slotId) {
          vscode.postMessage({ command: 'archiveSession', slotId, agentId: slotId });
        }
        return;
      }
      const item = target.closest('[data-slot-id]');
      if (item) {
        const slotId = item.getAttribute('data-slot-id');
        if (slotId) {
          metaSelectedSlotId = slotId;
          renderMetaSlotTree();
          vscode.postMessage({ command: 'metaSelectSlot', slotId });
        }
      }
    });

    on('metaSlotTree', 'dblclick', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      if (target.closest('.tree-inline-edit') || target.closest('button')) return;
      const item = target.closest('[data-slot-id]');
      if (item) {
        const slotId = item.getAttribute('data-slot-id');
        if (slotId) startTreeInlineRename(slotId);
      }
    });

    on('metaSlotTree', 'keydown', (e) => {
      const target = e.target;
      const inlineInput = target && typeof target.closest === 'function' ? target.closest('.tree-inline-edit') : null;
      if (inlineInput) {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          if (typeof e.stopPropagation === 'function') e.stopPropagation();
          commitTreeInlineEdit(inlineInput.value);
          return;
        }
        if (e.key === 'Escape') {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          if (typeof e.stopPropagation === 'function') e.stopPropagation();
          cancelTreeInlineEdit();
          return;
        }
        return;
      }

      const tag = target && target.tagName ? String(target.tagName).toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Tab' && e.shiftKey) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const rows = orderedMetaTreeItems(false);
        const selectedRow = rows.find(r => r.item.slot.slotId === metaSelectedSlotId);
        if (!selectedRow || selectedRow.depth === 0 || !selectedRow.parentSlotId) {
          showMetaToast('当前会话已位于监督树顶层，无法继续升级', false);
          return;
        }
        const parentRow = rows.find(r => r.item.slot.slotId === selectedRow.parentSlotId);
        const nextParentId = parentRow ? parentRow.parentSlotId : null;
        vscode.postMessage({
          command: 'meta.reparentSlot',
          slotId: selectedRow.item.slot.slotId,
          parentSlotId: nextParentId,
        });
        return;
      }

      if (e.key === 'Tab' && !e.shiftKey) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        spawnTreeRelation('child');
        return;
      }

      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
        if (tag === 'BUTTON') return;
        if (typeof e.preventDefault === 'function') e.preventDefault();
        spawnTreeRelation('sibling');
        return;
      }

      if (e.key === 'F2') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        if (metaSelectedSlotId) startTreeInlineRename(metaSelectedSlotId);
        return;
      }

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const rows = orderedMetaTreeItems(false);
        if (!rows.length) return;
        const idx = rows.findIndex(r => r.item.slot.slotId === metaSelectedSlotId);
        let nextIdx = 0;
        if (idx === -1) {
          nextIdx = e.key === 'ArrowDown' ? 0 : rows.length - 1;
        } else {
          nextIdx = e.key === 'ArrowDown'
            ? Math.min(rows.length - 1, idx + 1)
            : Math.max(0, idx - 1);
        }
        const nextId = rows[nextIdx].item.slot.slotId;
        if (nextId && nextId !== metaSelectedSlotId) {
          metaSelectedSlotId = nextId;
          renderMetaSlotTree();
          vscode.postMessage({ command: 'metaSelectSlot', slotId: nextId });
        }
        return;
      }

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const rows = orderedMetaTreeItems(false);
        const idx = rows.findIndex(r => r.item.slot.slotId === metaSelectedSlotId);
        if (idx === -1) return;
        const row = rows[idx];
        if (e.key === 'ArrowLeft') {
          if (row.hasChildren && !row.isCollapsed) {
            metaCollapsedSlotIds.add(row.item.slot.slotId);
            renderMetaSlotTree();
          } else if (row.parentSlotId) {
            metaSelectedSlotId = row.parentSlotId;
            renderMetaSlotTree();
            vscode.postMessage({ command: 'metaSelectSlot', slotId: row.parentSlotId });
          }
        } else {
          if (row.hasChildren && row.isCollapsed) {
            metaCollapsedSlotIds.delete(row.item.slot.slotId);
            renderMetaSlotTree();
          } else if (row.hasChildren) {
            const nextRow = rows[idx + 1];
            const childRow = (nextRow && nextRow.parentSlotId === row.item.slot.slotId)
              ? nextRow
              : rows.find(r => r.parentSlotId === row.item.slot.slotId);
            if (childRow) {
              metaSelectedSlotId = childRow.item.slot.slotId;
              renderMetaSlotTree();
              vscode.postMessage({ command: 'metaSelectSlot', slotId: childRow.item.slot.slotId });
            }
          }
        }
      }
    });

    // Pointer 召回事件委托（时间轴 & 消息预览）
    function handlePointerDelegate(e) {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      const btn = target.closest('[data-pointer-id]');
      if (btn) {
        const pointerId = btn.getAttribute('data-pointer-id');
        if (pointerId) vscode.postMessage({ command: 'metaDecomposePointer', pointerId });
      }
    }
    on('metaEpochTimeline', 'click', handlePointerDelegate);
    on('metaMessageStream', 'click', handlePointerDelegate);

    // 设置页事件（DSH Providers & Models）
    on('btnSaveServerUrl', 'click', () => {
      vscode.postMessage({
        command: 'saveServerUrl',
        serverUrl: document.getElementById('settingsServerUrl').value.trim() || 'auto',
      });
    });

    on('btnRefreshDshProviders', 'click', () => {
      vscode.postMessage({ command: 'dshRefreshProviders', provider: selectedDshProviderId });
    });

    on('dshConfiguredProviders', 'click', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      const chip = target.closest('[data-dsh-provider]');
      if (!chip) return;
      const pid = chip.getAttribute('data-dsh-provider');
      if (!pid) return;
      selectedDshProviderId = pid;
      selectedDshModelId = '';
      const probeBox = document.getElementById('dshProbeResult');
      if (probeBox) probeBox.style.display = 'none';
      renderDshProvidersPanel();
    });

    on('dshProviderSearch', 'input', () => {
      const inp = document.getElementById('dshProviderSearch');
      dshProviderQuery = inp ? inp.value : '';
      renderDshProvidersPanel();
    });

    on('dshProviderSelect', 'change', () => {
      const sel = document.getElementById('dshProviderSelect');
      selectedDshProviderId = sel ? sel.value : '';
      selectedDshModelId = '';
      const probeBox = document.getElementById('dshProbeResult');
      if (probeBox) probeBox.style.display = 'none';
      renderDshProvidersPanel();
    });

    on('dshModelSelect', 'change', () => {
      const sel = document.getElementById('dshModelSelect');
      selectedDshModelId = sel ? sel.value : '';
    });

    on('btnDshSetDefaultModel', 'click', () => {
      const p = getSelectedDshProvider();
      if (!p) return;
      const modelSel = document.getElementById('dshModelSelect');
      const modelId = (modelSel && modelSel.value) || selectedDshModelId || p.defaultModel || '';
      if (!modelId) return;
      vscode.postMessage({
        command: 'dshSetDefaultModel',
        provider: p.id,
        modelId,
        model: p.id + '/' + modelId,
      });
    });

    on('btnDshProbeProvider', 'click', () => {
      const p = getSelectedDshProvider();
      if (!p) return;
      const modelSel = document.getElementById('dshModelSelect');
      const modelId = (modelSel && modelSel.value) || selectedDshModelId || p.defaultModel || '';
      const probeBox = document.getElementById('dshProbeResult');
      if (probeBox) {
        probeBox.style.display = 'block';
        probeBox.className = 'dsh-probe-box';
        probeBox.innerText = '正在测试 ' + p.id + (modelId ? '/' + modelId : '') + ' 连通性...';
      }
      vscode.postMessage({
        command: 'dshProbeProvider',
        provider: p.id,
        modelId,
        baseUrl: p.defaultBaseURL || '',
      });
    });

    on('btnToggleDshApiKeyVis', 'click', () => {
      const input = document.getElementById('dshApiKeyInput');
      if (input) input.type = input.type === 'password' ? 'text' : 'password';
    });

    on('btnSaveDshApiKey', 'click', () => {
      const p = getSelectedDshProvider();
      const input = document.getElementById('dshApiKeyInput');
      const apiKey = (input && input.value ? input.value : '').trim();
      if (!p || !apiKey) return;
      vscode.postMessage({ command: 'dshSetCredential', provider: p.id, apiKey });
      input.value = '';
      input.type = 'password';
    });

    on('btnRunCheck', 'click', () => {
      const p = getSelectedDshProvider();
      const modelSel = document.getElementById('dshModelSelect');
      const modelId = (modelSel && modelSel.value) || selectedDshModelId || (p && p.defaultModel) || '';
      document.getElementById('settingsCheckResult').innerHTML =
        '<div class="muted-text">正在检测：UniEngine Server → DSH Provider 目录 → API Key 凭证 → Provider Endpoint...</div>';
      vscode.postMessage({
        command: 'runReadinessCheck',
        provider: p ? p.id : '',
        modelId,
        baseUrl: p ? (p.defaultBaseURL || '') : '',
        envVar: p ? (p.envVar || '') : '',
      });
    });

    // 遥测与记忆图谱事件
    on('subTabTelemetrySessions', 'click', () => switchTelemetryTab('sessions'));
    on('subTabTelemetryGantt', 'click', () => switchTelemetryTab('gantt'));
    on('subTabTelemetryCloud', 'click', () => switchTelemetryTab('cloud'));
    on('btnOpenUniLabChanges', 'click', () => vscode.postMessage({ command: 'openUniLabWorkbench' }));
    on('ganttAgentFilter', 'change', renderGanttChart);
    function setDashGanttMode(nextMode) {
      const normalized = nextMode === 'steps' ? 'steps' : 'time';
      if (normalized === dashGanttMode) return;
      dashGanttMode = normalized;
      saveDashUiState();
      renderGanttChart();
    }
    on('btnDashGanttModeTime', 'click', () => setDashGanttMode('time'));
    on('btnDashGanttModeSteps', 'click', () => setDashGanttMode('steps'));
    on('cloudAgentFilter', 'change', requestWordCloud);
    on('cloudTimeFilter', 'change', requestWordCloud);
    on('cloudModeFilter', 'change', requestWordCloud);
    on('btnRefreshMemories', 'click', () => vscode.postMessage({ command: 'refreshMemories' }));
    on('btnInspectMemoryGraph', 'click', () => vscode.postMessage({ command: 'inspectMemoryGraph' }));
    on('telemetrySessionList', 'click', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      const item = target.closest('[data-telemetry-agent]');
      if (item) {
        selectedTelemetryAgentId = item.getAttribute('data-telemetry-agent') || '';
        renderTelemetrySessions();
      }
    });

    // 过期归档清理事件
    on('btnPurgeExpired', 'click', () => vscode.postMessage({ command: 'purgeExpired' }));

    // 消息总线接收扩展宿主更新
    window.addEventListener('message', (event) => {
      const msg = event.data || {};
      if (msg.type === 'updateData') {
        applyTelemetryData(msg);
      } else if (msg.type === 'metaState') {
        applyMetaState(msg);
      } else if (msg.type === 'metaopsSessionsUpdate') {
        metaopsSessions = Array.isArray(msg.sessions) ? msg.sessions : [];
        metaopsTotal = typeof msg.total === 'number' ? msg.total : metaopsSessions.length;
        renderMetaopsSessionList();
      } else if (msg.type === 'metaopsSessionDetailUpdate') {
        metaopsDetail = msg.detail || null;
        if (metaopsDetail && metaopsDetail.slot) {
          metaopsSelectedSlotId = metaopsDetail.slot.slotId;
        }
        if (metaopsDetail && metaopsDetail.epoch) {
          metaopsSelectedEpochId = metaopsDetail.epoch.epochId;
        }
        renderMetaopsSessionDetail();
      } else if (msg.type === 'metaopsCompactPreview') {
        renderMetaopsCompactPreview(msg.preview || null);
      } else if (msg.type === 'metaToast') {
        showMetaToast(msg.message || '', msg.level === 'error');
      } else if (msg.type === 'metaPointerDecomposeResult') {
        renderMetaPointerPreview(msg.pointerId, msg.result);
      } else if (msg.type === 'umSnapshot' || msg.type === 'metaUmExportResult') {
        metaUmTextCache = typeof msg.umText === 'string' ? msg.umText : '';
        const ta = document.getElementById('metaUmTextarea');
        if (ta) ta.value = metaUmTextCache;
        toggleUmDrawer(true);
      } else if (msg.type === 'settingsState' || msg.type === 'settingsUpdate') {
        applySettingsState(msg);
      } else if (msg.type === 'dshCatalog') {
        const list = Array.isArray(msg.providers) ? msg.providers : (Array.isArray(msg.dshProviders) ? msg.dshProviders : null);
        if (list) {
          dshProviders = list;
          syncMetaDefaultModelOptions();
        }
      } else if (msg.type === 'dshOpResult') {
        showDshSettingsToast(msg.ok ? (msg.message || '操作成功') : (msg.error || '操作失败'), !msg.ok);
      } else if (msg.type === 'dshProbeResult') {
        renderDshProbeResult(msg);
      } else if (msg.type === 'presetsState') {
        applyPresetsState(msg);
      } else if (msg.type === 'presetsOpResult') {
        applyPresetsOpResult(msg);
      } else if (msg.type === 'openPresets') {
        switchSection('presets');
      } else if (msg.type === 'settingsCheckResult') {
        renderCheckResult(msg.result);
      } else if (msg.type === 'lostBufferUpdate') {
        lostBufferSessions = Array.isArray(msg.sessions) ? msg.sessions : [];
        renderLostBuffer();
        renderMetaSlotTree();
      } else if (msg.type === 'openSection') {
        switchSection(msg.section || 'meta', msg.focus || null);
      } else if (msg.type === 'openMetaOps') {
        switchSection('meta', msg.focus || null);
      } else if (msg.type === 'openSettings') {
        switchSection('settings');
      } else if (msg.type === 'openLostBuffer') {
        switchSection('metaops', 'archived');
      } else if (msg.type === 'wordCloudResult') {
        const canvas = document.getElementById('wordCloudCanvas');
        if (!canvas) return;
        if (!msg.words || !msg.words.length) {
          canvas.innerHTML = '<span class="muted-text">所选范围内暂无高频词</span>';
          return;
        }
        const vals = msg.words.map(w => Number(w.value) || 0);
        const minVal = Math.min.apply(null, vals);
        const maxVal = Math.max.apply(null, vals);
        canvas.innerHTML = msg.words.map(w => {
          const v = Number(w.value) || 0;
          const ratio = maxVal <= minVal ? 0.5 : Math.max(0, Math.min(1, (v - minVal) / (maxVal - minVal)));
          const fontSize = (Math.round((11 + ratio * 17) * 10) / 10).toFixed(1);
          const opacity = (Math.round((0.65 + ratio * 0.35) * 100) / 100).toFixed(2);
          const fontWeight = ratio >= 0.7 ? 700 : (ratio >= 0.35 ? 600 : 400);
          return '<span class="cloud-tag" data-cloud-count="' + v + '" title="出现 ' + v + ' 次" style="font-size:' + fontSize + 'px;opacity:' + opacity + ';font-weight:' + fontWeight + ';">' + escapeHtml(w.text) + '</span>';
        }).join('');
      }
    });

    populateKernelSelects();
    switchSection(currentSection);
    vscode.postMessage({ command: 'ready' });
  </script>
</body>
</html>`;
}
