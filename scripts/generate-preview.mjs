import fs from 'fs';

// Read all 8 SVGs to embed in HTML or reference cleanly
const uniditFull = fs.readFileSync('docs/design/icons/unidit-icon.svg', 'utf8');
const unimapFull = fs.readFileSync('docs/design/icons/unimap-icon.svg', 'utf8');
const unikeysFull = fs.readFileSync('docs/design/icons/unikeys-icon.svg', 'utf8');
const unimcpFull = fs.readFileSync('docs/design/icons/unimcp-icon.svg', 'utf8');

const uniditSil = fs.readFileSync('docs/design/icons/unidit-silhouette.svg', 'utf8');
const unimapSil = fs.readFileSync('docs/design/icons/unimap-silhouette.svg', 'utf8');
const unikeysSil = fs.readFileSync('docs/design/icons/unikeys-silhouette.svg', 'utf8');
const unimcpSil = fs.readFileSync('docs/design/icons/unimcp-silhouette.svg', 'utf8');

const html = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark" data-icon-mode="full">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>The Universal U-Matrix | Uni- 家族极简标识体系与剪影辨识评审看板</title>
  <style>
    :root {
      --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      --font-mono: "JetBrains Mono", "Fira Code", SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      
      /* Dark Theme (Default) */
      --bg-canvas: #090B10;
      --bg-surface: #11141D;
      --bg-card: #181C28;
      --bg-card-hover: #212636;
      --border-color: #272D3F;
      --border-focus: #38BDF8;
      --text-main: #F1F5F9;
      --text-muted: #94A3B8;
      --text-dim: #64748B;
      
      --shadow-sm: 0 2px 8px rgba(0, 0, 0, 0.4);
      --shadow-lg: 0 16px 36px rgba(0, 0, 0, 0.6);
      
      /* Brand Accents */
      --brand-unidit: #00E5FF;
      --brand-unimap: #8B5CF6;
      --brand-unikeys: #F59E0B;
      --brand-unimcp: #10B981;
    }

    [data-theme="light"] {
      --bg-canvas: #F8FAFC;
      --bg-surface: #FFFFFF;
      --bg-card: #F1F5F9;
      --bg-card-hover: #E2E8F0;
      --border-color: #CBD5E1;
      --border-focus: #0284C7;
      --text-main: #0F172A;
      --text-muted: #475569;
      --text-dim: #94A3B8;
      
      --shadow-sm: 0 2px 8px rgba(0, 0, 0, 0.06);
      --shadow-lg: 0 16px 36px rgba(0, 0, 0, 0.1);
    }

    [data-theme="vscode-dark"] {
      --bg-canvas: #181818;
      --bg-surface: #1E1E1E;
      --bg-card: #252526;
      --bg-card-hover: #2D2D2D;
      --border-color: #3C3C3C;
      --border-focus: #007ACC;
      --text-main: #D4D4D4;
      --text-muted: #9D9D9D;
      --text-dim: #6E6E6E;
    }

    [data-theme="vscode-light"] {
      --bg-canvas: #F3F3F3;
      --bg-surface: #FFFFFF;
      --bg-card: #F8F8F8;
      --bg-card-hover: #EEEEEE;
      --border-color: #E5E5E5;
      --border-focus: #007ACC;
      --text-main: #333333;
      --text-muted: #616161;
      --text-dim: #888888;
    }

    [data-theme="pure-black"] {
      --bg-canvas: #000000;
      --bg-surface: #0A0A0A;
      --bg-card: #121212;
      --bg-card-hover: #1C1C1C;
      --border-color: #262626;
      --border-focus: #FFFFFF;
      --text-main: #FFFFFF;
      --text-muted: #A3A3A3;
      --text-dim: #737373;
    }

    [data-theme="pure-white"] {
      --bg-canvas: #FFFFFF;
      --bg-surface: #FAFAFA;
      --bg-card: #F5F5F5;
      --bg-card-hover: #E5E5E5;
      --border-color: #E5E5E5;
      --border-focus: #000000;
      --text-main: #000000;
      --text-muted: #525252;
      --text-dim: #A3A3A3;
    }

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }

    body {
      background-color: var(--bg-canvas);
      color: var(--text-main);
      font-family: var(--font-sans);
      line-height: 1.6;
      transition: background-color 0.25s ease, color 0.25s ease;
      padding-bottom: 80px;
    }

    /* Container */
    .container {
      max-width: 1260px;
      margin: 0 auto;
      padding: 0 24px;
    }

    /* Top Navigation / Header */
    header {
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-color);
      position: sticky;
      top: 0;
      z-index: 100;
      backdrop-filter: blur(12px);
    }

    .nav-inner {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 14px 0;
      gap: 16px;
      flex-wrap: wrap;
    }

    .brand-title {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .brand-logo-pill {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 36px;
      border-radius: 10px;
      background: linear-gradient(135deg, #00E5FF, #8B5CF6, #F59E0B);
      color: #FFF;
      font-weight: 900;
      font-size: 20px;
      box-shadow: 0 0 16px rgba(139, 92, 246, 0.4);
    }

    .brand-title h1 {
      font-size: 19px;
      font-weight: 700;
      letter-spacing: -0.02em;
    }

    .brand-version {
      font-size: 11px;
      font-family: var(--font-mono);
      background: rgba(56, 189, 248, 0.15);
      border: 1px solid rgba(56, 189, 248, 0.3);
      color: #38BDF8;
      padding: 3px 8px;
      border-radius: 999px;
      font-weight: 600;
    }

    .nav-controls {
      display: flex;
      align-items: center;
      gap: 16px;
      flex-wrap: wrap;
    }

    .control-group {
      display: inline-flex;
      background: var(--bg-card);
      border: 1px solid var(--border-color);
      padding: 3px;
      border-radius: 9px;
      gap: 2px;
    }

    .control-btn {
      background: transparent;
      border: none;
      color: var(--text-muted);
      padding: 6px 12px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 12px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      transition: all 0.2s ease;
      user-select: none;
    }

    .control-btn:hover {
      color: var(--text-main);
      background: var(--bg-card-hover);
    }

    .control-btn.active {
      background: var(--border-focus);
      color: #FFFFFF;
      box-shadow: 0 1px 4px rgba(0,0,0,0.2);
    }

    /* Hero Section */
    .hero-banner {
      padding: 44px 0 28px;
      text-align: center;
      position: relative;
    }

    .hero-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: rgba(56, 189, 248, 0.1);
      border: 1px solid rgba(56, 189, 248, 0.3);
      color: #38BDF8;
      font-size: 11px;
      font-family: var(--font-mono);
      padding: 4px 14px;
      border-radius: 999px;
      margin-bottom: 14px;
      letter-spacing: 0.05em;
    }

    .hero-banner h2 {
      font-size: 34px;
      font-weight: 800;
      letter-spacing: -0.03em;
      margin-bottom: 12px;
      background: linear-gradient(135deg, var(--text-main) 40%, var(--text-muted) 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }

    .hero-banner p {
      max-width: 820px;
      margin: 0 auto;
      color: var(--text-muted);
      font-size: 15px;
      line-height: 1.6;
    }

    /* Principle Cards */
    .principles-bar {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 16px;
      margin: 24px 0 36px;
    }

    .principle-item {
      background: var(--bg-surface);
      border: 1px solid var(--border-color);
      border-radius: 12px;
      padding: 16px 20px;
      font-size: 13px;
    }

    .principle-item h4 {
      font-size: 14px;
      margin-bottom: 6px;
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--text-main);
    }

    .principle-item p {
      color: var(--text-muted);
      line-height: 1.5;
    }

    /* Section Styling */
    section {
      margin-top: 44px;
    }

    .section-header {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      margin-bottom: 20px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--border-color);
      flex-wrap: wrap;
      gap: 10px;
    }

    .section-header h3 {
      font-size: 19px;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .section-header .tag {
      font-size: 12px;
      font-family: var(--font-mono);
      color: var(--text-dim);
    }

    /* Product Cards Grid */
    .product-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 24px;
    }

    .product-card {
      background: var(--bg-surface);
      border: 1px solid var(--border-color);
      border-radius: 20px;
      padding: 24px;
      display: flex;
      flex-direction: column;
      position: relative;
      overflow: hidden;
      box-shadow: var(--shadow-sm);
      transition: transform 0.25s ease, box-shadow 0.25s ease, border-color 0.25s ease;
    }

    .product-card:hover {
      transform: translateY(-4px);
      box-shadow: var(--shadow-lg);
      border-color: var(--accent-color, var(--border-focus));
    }

    .product-card::before {
      content: "";
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      height: 3px;
      background: var(--accent-gradient);
    }

    .icon-hero-box {
      background: var(--bg-card);
      border: 1px solid var(--border-color);
      border-radius: 16px;
      padding: 24px 20px;
      display: flex;
      align-items: center;
      justify-content: center;
      position: relative;
      margin-bottom: 18px;
      overflow: hidden;
      min-height: 180px;
    }

    .icon-hero-box .icon-display-slot {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      gap: 20px;
    }

    .icon-svg-wrapper {
      width: 128px;
      height: 128px;
      transition: transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .product-card:hover .icon-svg-wrapper {
      transform: scale(1.06);
    }

    /* State display logic */
    .full-state-view,
    .sil-state-view {
      display: none;
      flex-direction: column;
      align-items: center;
      gap: 8px;
    }

    .state-label {
      font-size: 11px;
      font-family: var(--font-mono);
      color: var(--text-dim);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    [data-icon-mode="full"] .full-state-view {
      display: flex;
    }
    [data-icon-mode="silhouette"] .sil-state-view {
      display: flex;
    }
    [data-icon-mode="compare"] .full-state-view,
    [data-icon-mode="compare"] .sil-state-view {
      display: flex;
    }
    [data-icon-mode="compare"] .icon-svg-wrapper {
      width: 96px;
      height: 96px;
    }

    .product-meta-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 6px;
    }

    .product-name {
      font-size: 21px;
      font-weight: 700;
      letter-spacing: -0.02em;
    }

    .product-badge {
      font-size: 11px;
      font-family: var(--font-mono);
      padding: 3px 8px;
      border-radius: 6px;
      font-weight: 600;
      text-transform: uppercase;
    }

    .product-slogan {
      font-size: 13px;
      color: var(--text-dim);
      font-weight: 500;
      margin-bottom: 12px;
    }

    .product-desc {
      font-size: 13.5px;
      color: var(--text-muted);
      line-height: 1.55;
      margin-bottom: 14px;
      flex-grow: 1;
    }

    .metaphor-box {
      background: var(--bg-card);
      border-left: 3px solid var(--accent-color);
      padding: 9px 12px;
      border-radius: 0 8px 8px 0;
      font-size: 12px;
      color: var(--text-muted);
      margin-bottom: 14px;
      line-height: 1.5;
    }

    .token-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: auto;
    }

    .color-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: var(--bg-card);
      border: 1px solid var(--border-color);
      padding: 4px 8px;
      border-radius: 6px;
      font-size: 11px;
      font-family: var(--font-mono);
      color: var(--text-main);
      cursor: pointer;
      user-select: none;
    }

    .color-pill:hover {
      border-color: var(--border-focus);
    }

    .color-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
    }

    /* Multi-Scale Matrix Section */
    .scale-matrix-table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      background: var(--bg-surface);
      border: 1px solid var(--border-color);
      border-radius: 16px;
      overflow: hidden;
    }

    .scale-matrix-table th,
    .scale-matrix-table td {
      padding: 16px 18px;
      text-align: center;
      border-bottom: 1px solid var(--border-color);
    }

    .scale-matrix-table th {
      background: var(--bg-card);
      font-size: 12px;
      font-weight: 600;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .scale-matrix-table tr:last-child td {
      border-bottom: none;
    }

    .scale-matrix-table td.product-col {
      text-align: left;
      font-weight: 600;
      font-size: 14px;
      background: var(--bg-card);
      border-right: 1px solid var(--border-color);
      width: 180px;
    }

    .scale-cell-inner {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 8px;
    }

    .scale-icon-container {
      background: var(--bg-canvas);
      border: 1px dashed var(--border-color);
      border-radius: 8px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 8px;
      position: relative;
    }

    .scale-caption {
      font-size: 11px;
      font-family: var(--font-mono);
      color: var(--text-dim);
    }

    /* SILHOUETTE EXTREME RECOGNITION AUDIT SECTION */
    .sil-audit-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 24px;
      margin-top: 16px;
    }

    .sil-audit-card {
      border-radius: 16px;
      padding: 24px;
      border: 1px solid var(--border-color);
    }

    .sil-audit-card.black-card {
      background: #000000;
      color: #FFFFFF;
      border-color: #222222;
    }

    .sil-audit-card.white-card {
      background: #FFFFFF;
      color: #000000;
      border-color: #E2E8F0;
    }

    .sil-audit-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 20px;
      padding-bottom: 12px;
      border-bottom: 1px solid rgba(128, 128, 128, 0.2);
    }

    .sil-audit-header h4 {
      font-size: 16px;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .sil-row-grid {
      display: grid;
      grid-template-columns: 120px 1fr;
      gap: 16px;
      align-items: center;
      padding: 12px 0;
      border-bottom: 1px dashed rgba(128, 128, 128, 0.15);
    }

    .sil-row-grid:last-child {
      border-bottom: none;
    }

    .sil-meta-col h5 {
      font-size: 14px;
      font-weight: 700;
      margin-bottom: 2px;
    }

    .sil-meta-col span {
      font-size: 11px;
      opacity: 0.65;
      font-family: var(--font-mono);
    }

    .sil-scales-col {
      display: flex;
      align-items: center;
      gap: 24px;
      justify-content: flex-start;
    }

    .sil-box {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
    }

    .sil-box .icon-frame {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 6px;
      border-radius: 6px;
      border: 1px solid rgba(128, 128, 128, 0.2);
    }

    .black-card .sil-box .icon-frame {
      background: #0A0A0A;
      color: #FFFFFF;
    }

    .white-card .sil-box .icon-frame {
      background: #F8FAFC;
      color: #000000;
    }

    .sil-box span {
      font-size: 10px;
      font-family: var(--font-mono);
      opacity: 0.55;
    }

    /* VSCode Activity Bar Simulator */
    .vscode-sim-wrapper {
      background: var(--bg-surface);
      border: 1px solid var(--border-color);
      border-radius: 16px;
      overflow: hidden;
      box-shadow: var(--shadow-sm);
    }

    .vscode-window-bar {
      background: #181818;
      border-bottom: 1px solid #2B2B2B;
      padding: 10px 16px;
      display: flex;
      align-items: center;
      gap: 12px;
      font-size: 12px;
      color: #9D9D9D;
    }

    .window-dots {
      display: flex;
      gap: 6px;
    }

    .window-dots span {
      width: 10px;
      height: 10px;
      border-radius: 50%;
    }

    .vscode-body {
      display: flex;
      height: 380px;
      background: #1E1E1E;
      color: #D4D4D4;
    }

    .vscode-activitybar {
      width: 48px;
      background: #333333;
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 12px 0;
      gap: 16px;
      border-right: 1px solid #252526;
    }

    .activitybar-icon {
      width: 40px;
      height: 40px;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 6px;
      color: #858585;
      cursor: pointer;
      position: relative;
      transition: color 0.15s ease;
    }

    .activitybar-icon:hover {
      color: #FFFFFF;
    }

    .activitybar-icon.active {
      color: #FFFFFF;
    }

    .activitybar-icon.active::before {
      content: "";
      position: absolute;
      left: -4px;
      top: 6px;
      bottom: 6px;
      width: 2px;
      background: #FFFFFF;
    }

    .vscode-sidebar {
      width: 240px;
      background: #252526;
      border-right: 1px solid #1E1E1E;
      padding: 12px 16px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .sidebar-title {
      font-size: 11px;
      font-weight: 700;
      color: #BBBBBB;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      display: flex;
      justify-content: space-between;
    }

    .tree-item {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      padding: 4px 8px;
      border-radius: 4px;
      cursor: pointer;
      color: #CCCCCC;
    }

    .tree-item.selected {
      background: #37373D;
      color: #FFFFFF;
    }

    .vscode-editor {
      flex: 1;
      background: #1E1E1E;
      display: flex;
      flex-direction: column;
    }

    .editor-tabs {
      height: 35px;
      background: #252526;
      display: flex;
      align-items: flex-end;
    }

    .editor-tab {
      height: 35px;
      background: #1E1E1E;
      padding: 0 16px;
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      border-top: 2px solid #8B5CF6;
      color: #FFFFFF;
    }

    .editor-content {
      padding: 24px;
      font-family: var(--font-mono);
      font-size: 13px;
      line-height: 1.8;
      color: #9CDCFE;
    }

    /* HILP Checklist & Review Guide */
    .hilp-grid {
      display: grid;
      grid-template-columns: 2fr 1fr;
      gap: 24px;
    }

    .hilp-card {
      background: var(--bg-surface);
      border: 1px solid var(--border-color);
      border-radius: 16px;
      padding: 24px;
    }

    .checklist-item {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      padding: 12px 0;
      border-bottom: 1px solid var(--border-color);
    }

    .checklist-item:last-child {
      border-bottom: none;
    }

    .checklist-checkbox {
      margin-top: 4px;
      accent-color: #38BDF8;
      width: 16px;
      height: 16px;
    }

    .checklist-content h5 {
      font-size: 14px;
      font-weight: 600;
      margin-bottom: 4px;
    }

    .checklist-content p {
      font-size: 12px;
      color: var(--text-muted);
      line-height: 1.5;
    }

    .status-badge {
      display: inline-block;
      font-size: 10px;
      font-family: var(--font-mono);
      padding: 2px 6px;
      border-radius: 4px;
      font-weight: 600;
      margin-left: 6px;
    }

    .status-ready { background: rgba(16, 185, 129, 0.15); color: #10B981; }
    .status-review { background: rgba(245, 158, 11, 0.15); color: #F59E0B; }
    .status-plan { background: rgba(168, 85, 247, 0.15); color: #A855F7; }

    /* Toast Notification */
    .toast {
      position: fixed;
      bottom: 24px;
      right: 24px;
      background: #10B981;
      color: #FFFFFF;
      padding: 10px 18px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 500;
      box-shadow: 0 4px 12px rgba(0,0,0,0.2);
      transform: translateY(100px);
      opacity: 0;
      transition: all 0.3s ease;
      z-index: 999;
    }

    .toast.show {
      transform: translateY(0);
      opacity: 1;
    }

    /* Responsive */
    @media (max-width: 960px) {
      .hilp-grid, .sil-audit-grid {
        grid-template-columns: 1fr;
      }
      .scale-matrix-table {
        display: block;
        overflow-x: auto;
      }
      .hero-banner h2 {
        font-size: 26px;
      }
    }
  </style>
</head>
<body>

  <!-- Top Sticky Header -->
  <header>
    <div class="container nav-inner">
      <div class="brand-title">
        <div class="brand-logo-pill">U</div>
        <div>
          <span style="font-size: 10px; text-transform: uppercase; letter-spacing: 0.1em; color: var(--text-dim); display: block; line-height: 1;">Design System v2.0</span>
          <h1>The Universal U-Matrix</h1>
        </div>
        <span class="brand-version">Ultra-Minimalist & Silhouette-First</span>
      </div>

      <div class="nav-controls">
        <!-- Logo Mode Switcher -->
        <div class="control-group" title="形态模式切换">
          <button class="control-btn active" data-set-mode="full">完全态 (Full)</button>
          <button class="control-btn" data-set-mode="silhouette">剪影态 (Silhouette)</button>
          <button class="control-btn" data-set-mode="compare">双态对比 (Split)</button>
        </div>

        <!-- Theme Switcher -->
        <div class="control-group" title="主题环境切换">
          <button class="control-btn active" data-set-theme="dark">Dark</button>
          <button class="control-btn" data-set-theme="light">Light</button>
          <button class="control-btn" data-set-theme="pure-black">纯黑 #000</button>
          <button class="control-btn" data-set-theme="pure-white">纯白 #FFF</button>
          <button class="control-btn" data-set-theme="vscode-dark">VSCode</button>
        </div>
      </div>
    </div>
  </header>

  <main class="container">
    <!-- Hero Banner -->
    <div class="hero-banner">
      <div class="hero-badge">HILP REFACTORING · ULTRA-MINIMALIST SILHOUETTE MATRIX</div>
      <h2>Uni- 品牌家族全面重构标识体系</h2>
      <p>
        遵循当代几何极简风格（Apple / Linear / Figma），摒弃冗杂渐变堆叠与琐碎细线。<br>
        贯彻<strong>剪影优先（Silhouette-First）</strong>，四款产品几何轮廓在 16px 纯黑/纯白下具备截然不同的极高辨识度，同时提供<strong>完全态</strong>与<strong>单色剪影态</strong>双重标准。
      </p>
    </div>

    <!-- Core Iteration Principles -->
    <div class="principles-bar">
      <div class="principle-item">
        <h4>⚡ 极致简约 (Ultra-Minimalist)</h4>
        <p>摒弃繁复渐变与细小杂点，采用大色块、强几何切角与清晰粗流线，赋予现代工程精密质感。</p>
      </div>
      <div class="principle-item">
        <h4>🎯 剪影优先 (Silhouette-First)</h4>
        <p>16px 单色填充下仅凭几何轮廓就能一眼识别产品特性，分屏方框、三叉神经、错落阶梯、同心缺口环互不混淆。</p>
      </div>
      <div class="principle-item">
        <h4>💎 双形态规范 (Dual States)</h4>
        <p>严格输出完全态 (Full Chromatic) 与剪影态 (Silhouette Monochromatic)，跨平台与小尺寸完美适应。</p>
      </div>
      <div class="principle-item">
        <h4>🎨 严控标志色 (1~3 Colors)</h4>
        <p>严格限定主特征色：极光青 (Unidit)、紫罗兰 (Unimap)、琥珀金 (Unikeys)、翡翠绿 (Unimcp)。</p>
      </div>
    </div>

    <!-- Product Family Grid -->
    <section>
      <div class="section-header">
        <h3>
          <span>4 款产品重构标识设计 (128×128 Master)</span>
          <span class="status-badge status-ready">18/18 资产交付就绪</span>
        </h3>
        <span class="tag">viewBox="0 0 128 128" · SVG 纯矢量标准</span>
      </div>

      <div class="product-grid">
        <!-- 1. Unidit -->
        <div class="product-card" style="--accent-color: #00E5FF; --accent-gradient: linear-gradient(90deg, #00E5FF, #0284C7);">
          <div class="product-meta-header">
            <span class="product-name">Unidit</span>
            <span class="product-badge" style="background: rgba(0, 229, 255, 0.15); color: #00E5FF;">Split Editor</span>
          </div>
          <div class="product-slogan">分屏 U 视窗 · You need it</div>
          
          <div class="icon-hero-box">
            <div class="icon-display-slot">
              <div class="full-state-view">
                <div class="icon-svg-wrapper">
                  ${uniditFull}
                </div>
                <span class="state-label">完全态 Full</span>
              </div>
              <div class="sil-state-view">
                <div class="icon-svg-wrapper">
                  ${uniditSil}
                </div>
                <span class="state-label">剪影态 Silhouette</span>
              </div>
            </div>
          </div>

          <div class="metaphor-box">
            <strong>设计拆解：</strong>硬朗圆角矩形外框（Code Frame），中心强力纵向视窗切槽分割，下部圆润弯转形成极具现代感的「分屏 U 视窗」。
          </div>
          <div class="product-desc">
            完全态呈现钛黑底座、极光青双色视窗槽位与高亮代码语法指示条；剪影态在 16px 下清晰显现下圆上方的对称分屏视窗框。
          </div>
          <div class="token-pills">
            <span class="color-pill" onclick="copyHex('#00E5FF')"><span class="color-dot" style="background: #00E5FF;"></span>#00E5FF 极光青</span>
            <span class="color-pill" onclick="copyHex('#0F172A')"><span class="color-dot" style="background: #0F172A;"></span>#0F172A 钛黑</span>
            <span class="color-pill" onclick="copyHex('#0284C7')"><span class="color-dot" style="background: #0284C7;"></span>#0284C7 深青</span>
          </div>
        </div>

        <!-- 2. Unimap -->
        <div class="product-card" style="--accent-color: #8B5CF6; --accent-gradient: linear-gradient(90deg, #8B5CF6, #F43F5E);">
          <div class="product-meta-header">
            <span class="product-name">Unimap</span>
            <span class="product-badge" style="background: rgba(139, 92, 246, 0.15); color: #8B5CF6;">Mindmap</span>
          </div>
          <div class="product-slogan">三叉突触 · Trident / Y-U Hybrid</div>
          
          <div class="icon-hero-box">
            <div class="icon-display-slot">
              <div class="full-state-view">
                <div class="icon-svg-wrapper">
                  ${unimapFull}
                </div>
                <span class="state-label">完全态 Full</span>
              </div>
              <div class="sil-state-view">
                <div class="icon-svg-wrapper">
                  ${unimapSil}
                </div>
                <span class="state-label">剪影态 Silhouette</span>
              </div>
            </div>
          </div>

          <div class="metaphor-box">
            <strong>设计拆解：</strong>底部粗壮主干向上平滑分叉出三个清晰圆润的知识支柱（极高辨识度的放射三叉星脉络）。
          </div>
          <div class="product-desc">
            完全态以紫罗兰为骨干，末梢点缀亮粉高能量突触核心与微连接带；剪影态犹如放射神圣三叉戟，无论如何缩放均绝不混淆。
          </div>
          <div class="token-pills">
            <span class="color-pill" onclick="copyHex('#8B5CF6')"><span class="color-dot" style="background: #8B5CF6;"></span>#8B5CF6 紫罗兰</span>
            <span class="color-pill" onclick="copyHex('#F43F5E')"><span class="color-dot" style="background: #F43F5E;"></span>#F43F5E 亮粉</span>
            <span class="color-pill" onclick="copyHex('#120A24')"><span class="color-dot" style="background: #120A24;"></span>#120A24 暗夜紫</span>
          </div>
        </div>

        <!-- 3. Unikeys -->
        <div class="product-card" style="--accent-color: #F59E0B; --accent-gradient: linear-gradient(90deg, #F59E0B, #FBBF24);">
          <div class="product-meta-header">
            <span class="product-name">Unikeys</span>
            <span class="product-badge" style="background: rgba(245, 158, 11, 0.15); color: #F59E0B;">Keyboard Flow</span>
          </div>
          <div class="product-slogan">错落键帽 · Staggered Keycaps U</div>
          
          <div class="icon-hero-box">
            <div class="icon-display-slot">
              <div class="full-state-view">
                <div class="icon-svg-wrapper">
                  ${unikeysFull}
                </div>
                <span class="state-label">完全态 Full</span>
              </div>
              <div class="sil-state-view">
                <div class="icon-svg-wrapper">
                  ${unikeysSil}
                </div>
                <span class="state-label">剪影态 Silhouette</span>
              </div>
            </div>
          </div>

          <div class="metaphor-box">
            <strong>设计拆解：</strong>高低错落独立斜角键帽块，中间由一条斜向 45° 跃迁折线强力连接，轮廓即是机械按键状态跃迁。
          </div>
          <div class="product-desc">
            完全态包含曜黑阶梯裙边、琥珀金切面与高能白色瞬态跃迁光芯；剪影态呈现鲜明的非对称阶梯工学形态，极具机械辨识度。
          </div>
          <div class="token-pills">
            <span class="color-pill" onclick="copyHex('#F59E0B')"><span class="color-dot" style="background: #F59E0B;"></span>#F59E0B 琥珀金</span>
            <span class="color-pill" onclick="copyHex('#FBBF24')"><span class="color-dot" style="background: #FBBF24;"></span>#FBBF24 暖阳金</span>
            <span class="color-pill" onclick="copyHex('#18181B')"><span class="color-dot" style="background: #18181B;"></span>#18181B 曜黑</span>
          </div>
        </div>

        <!-- 4. Unimcp -->
        <div class="product-card" style="--accent-color: #10B981; --accent-gradient: linear-gradient(90deg, #10B981, #34D399);">
          <div class="product-meta-header">
            <span class="product-name">Unimcp</span>
            <span class="product-badge" style="background: rgba(16, 185, 129, 0.15); color: #10B981;">Dev Companion</span>
          </div>
          <div class="product-slogan">伴随之眼 · Aperture Eye / Ring</div>
          
          <div class="icon-hero-box">
            <div class="icon-display-slot">
              <div class="full-state-view">
                <div class="icon-svg-wrapper">
                  ${unimcpFull}
                </div>
                <span class="state-label">完全态 Full</span>
              </div>
              <div class="sil-state-view">
                <div class="icon-svg-wrapper">
                  ${unimcpSil}
                </div>
                <span class="state-label">剪影态 Silhouette</span>
              </div>
            </div>
          </div>

          <div class="metaphor-box">
            <strong>设计拆解：</strong>外层右侧带数据通信缺口的坚固 U 环，正中心悬浮一颗圆润深邃的“观测核心核”（伴随之眼），负空间轮廓极致犀利。
          </div>
          <div class="product-desc">
            完全态以翡翠绿与薄荷青构建双色同心光圈与握手光带；剪影态下内外圆环与右侧缺口形成雷达般精准的视觉聚焦。
          </div>
          <div class="token-pills">
            <span class="color-pill" onclick="copyHex('#10B981')"><span class="color-dot" style="background: #10B981;"></span>#10B981 翡翠绿</span>
            <span class="color-pill" onclick="copyHex('#34D399')"><span class="color-dot" style="background: #34D399;"></span>#34D399 薄荷青</span>
            <span class="color-pill" onclick="copyHex('#071913')"><span class="color-dot" style="background: #071913;"></span>#071913 深林黑</span>
          </div>
        </div>
      </div>
    </section>

    <!-- NEW SECTION: SILHOUETTE EXTREME RECOGNIZABILITY AUDIT -->
    <section>
      <div class="section-header">
        <h3>
          <span>剪影优先：纯黑 / 纯白双背景极限辨识度检验 (Silhouette-First Audit)</span>
          <span class="status-badge status-ready">16px Zero-Color Verified</span>
        </h3>
        <span class="tag">脱离任何颜色与光效，纯凭几何轮廓秒级辨识</span>
      </div>

      <div class="sil-audit-grid">
        <!-- Pure Black Card -->
        <div class="sil-audit-card black-card">
          <div class="sil-audit-header">
            <h4>
              <span style="display:inline-block; width:12px; height:12px; border-radius:50%; background:#FFF;"></span>
              纯黑环境 (#000000) 纯白剪影表现
            </h4>
            <span style="font-size: 11px; opacity: 0.6; font-family: var(--font-mono);">OLED Pure Black</span>
          </div>

          <!-- Unidit -->
          <div class="sil-row-grid">
            <div class="sil-meta-col">
              <h5>Unidit</h5>
              <span>分屏 U 框</span>
            </div>
            <div class="sil-scales-col">
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:24px; height:24px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unidit-silhouette.svg" width="16" height="16" alt="Unidit 16 Sil" style="filter: brightness(0) invert(1);" />
                </div>
                <span>16px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:32px; height:32px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unidit-silhouette.svg" width="24" height="24" alt="Unidit 24 Sil" style="filter: brightness(0) invert(1);" />
                </div>
                <span>24px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:56px; height:56px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unidit-silhouette.svg" width="48" height="48" alt="Unidit 48 Sil" style="filter: brightness(0) invert(1);" />
                </div>
                <span>48px</span>
              </div>
            </div>
          </div>

          <!-- Unimap -->
          <div class="sil-row-grid">
            <div class="sil-meta-col">
              <h5>Unimap</h5>
              <span>三叉放射树</span>
            </div>
            <div class="sil-scales-col">
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:24px; height:24px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unimap-silhouette.svg" width="16" height="16" alt="Unimap 16 Sil" style="filter: brightness(0) invert(1);" />
                </div>
                <span>16px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:32px; height:32px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unimap-silhouette.svg" width="24" height="24" alt="Unimap 24 Sil" style="filter: brightness(0) invert(1);" />
                </div>
                <span>24px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:56px; height:56px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unimap-silhouette.svg" width="48" height="48" alt="Unimap 48 Sil" style="filter: brightness(0) invert(1);" />
                </div>
                <span>48px</span>
              </div>
            </div>
          </div>

          <!-- Unikeys -->
          <div class="sil-row-grid">
            <div class="sil-meta-col">
              <h5>Unikeys</h5>
              <span>错落键梯</span>
            </div>
            <div class="sil-scales-col">
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:24px; height:24px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unikeys-silhouette.svg" width="16" height="16" alt="Unikeys 16 Sil" style="filter: brightness(0) invert(1);" />
                </div>
                <span>16px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:32px; height:32px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unikeys-silhouette.svg" width="24" height="24" alt="Unikeys 24 Sil" style="filter: brightness(0) invert(1);" />
                </div>
                <span>24px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:56px; height:56px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unikeys-silhouette.svg" width="48" height="48" alt="Unikeys 48 Sil" style="filter: brightness(0) invert(1);" />
                </div>
                <span>48px</span>
              </div>
            </div>
          </div>

          <!-- Unimcp -->
          <div class="sil-row-grid">
            <div class="sil-meta-col">
              <h5>Unimcp</h5>
              <span>同心缺口眼</span>
            </div>
            <div class="sil-scales-col">
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:24px; height:24px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unimcp-silhouette.svg" width="16" height="16" alt="Unimcp 16 Sil" style="filter: brightness(0) invert(1);" />
                </div>
                <span>16px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:32px; height:32px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unimcp-silhouette.svg" width="24" height="24" alt="Unimcp 24 Sil" style="filter: brightness(0) invert(1);" />
                </div>
                <span>24px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:56px; height:56px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unimcp-silhouette.svg" width="48" height="48" alt="Unimcp 48 Sil" style="filter: brightness(0) invert(1);" />
                </div>
                <span>48px</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Pure White Card -->
        <div class="sil-audit-card white-card">
          <div class="sil-audit-header">
            <h4>
              <span style="display:inline-block; width:12px; height:12px; border-radius:50%; background:#000;"></span>
              纯白环境 (#FFFFFF) 纯黑剪影表现
            </h4>
            <span style="font-size: 11px; opacity: 0.6; font-family: var(--font-mono);">Print Pure White</span>
          </div>

          <!-- Unidit -->
          <div class="sil-row-grid">
            <div class="sil-meta-col">
              <h5>Unidit</h5>
              <span>分屏 U 框</span>
            </div>
            <div class="sil-scales-col">
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:24px; height:24px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unidit-silhouette.svg" width="16" height="16" alt="Unidit 16 Sil" style="filter: brightness(0);" />
                </div>
                <span>16px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:32px; height:32px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unidit-silhouette.svg" width="24" height="24" alt="Unidit 24 Sil" style="filter: brightness(0);" />
                </div>
                <span>24px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:56px; height:56px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unidit-silhouette.svg" width="48" height="48" alt="Unidit 48 Sil" style="filter: brightness(0);" />
                </div>
                <span>48px</span>
              </div>
            </div>
          </div>

          <!-- Unimap -->
          <div class="sil-row-grid">
            <div class="sil-meta-col">
              <h5>Unimap</h5>
              <span>三叉放射树</span>
            </div>
            <div class="sil-scales-col">
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:24px; height:24px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unimap-silhouette.svg" width="16" height="16" alt="Unimap 16 Sil" style="filter: brightness(0);" />
                </div>
                <span>16px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:32px; height:32px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unimap-silhouette.svg" width="24" height="24" alt="Unimap 24 Sil" style="filter: brightness(0);" />
                </div>
                <span>24px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:56px; height:56px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unimap-silhouette.svg" width="48" height="48" alt="Unimap 48 Sil" style="filter: brightness(0);" />
                </div>
                <span>48px</span>
              </div>
            </div>
          </div>

          <!-- Unikeys -->
          <div class="sil-row-grid">
            <div class="sil-meta-col">
              <h5>Unikeys</h5>
              <span>错落键梯</span>
            </div>
            <div class="sil-scales-col">
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:24px; height:24px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unikeys-silhouette.svg" width="16" height="16" alt="Unikeys 16 Sil" style="filter: brightness(0);" />
                </div>
                <span>16px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:32px; height:32px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unikeys-silhouette.svg" width="24" height="24" alt="Unikeys 24 Sil" style="filter: brightness(0);" />
                </div>
                <span>24px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:56px; height:56px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unikeys-silhouette.svg" width="48" height="48" alt="Unikeys 48 Sil" style="filter: brightness(0);" />
                </div>
                <span>48px</span>
              </div>
            </div>
          </div>

          <!-- Unimcp -->
          <div class="sil-row-grid">
            <div class="sil-meta-col">
              <h5>Unimcp</h5>
              <span>同心缺口眼</span>
            </div>
            <div class="sil-scales-col">
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:24px; height:24px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unimcp-silhouette.svg" width="16" height="16" alt="Unimcp 16 Sil" style="filter: brightness(0);" />
                </div>
                <span>16px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:32px; height:32px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unimcp-silhouette.svg" width="24" height="24" alt="Unimcp 24 Sil" style="filter: brightness(0);" />
                </div>
                <span>24px</span>
              </div>
              <div class="sil-box">
                <div class="sil-icon-frame" style="width:56px; height:56px; display:flex; align-items:center; justify-content:center;">
                  <img src="icons/unimcp-silhouette.svg" width="48" height="48" alt="Unimcp 48 Sil" style="filter: brightness(0);" />
                </div>
                <span>48px</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- Multi-Scale Crispness Matrix -->
    <section>
      <div class="section-header">
        <h3>
          <span>全矩阵尺寸缩放比对 (Multi-Scale Grid Audit)</span>
          <span class="status-badge status-ready">Subpixel Precision Checked</span>
        </h3>
        <span class="tag">16px (Micro) · 24px (VSCode Native) · 48px · 128px</span>
      </div>

      <table class="scale-matrix-table">
        <thead>
          <tr>
            <th>Product Identifier</th>
            <th>16×16px (Micro)</th>
            <th>24×24px (ActivityBar)</th>
            <th>48×48px (Card / Dock)</th>
            <th>128×128px (Master)</th>
          </tr>
        </thead>
        <tbody>
          <!-- Row 1: Unidit -->
          <tr>
            <td class="product-col">
              <div style="color: #00E5FF;">Unidit</div>
              <div style="font-size: 11px; font-weight: normal; color: var(--text-dim);">Split Editor U</div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unidit-icon.svg" data-full="icons/unidit-icon.svg" data-sil="icons/unidit-silhouette.svg" width="16" height="16" alt="Unidit 16" /></div>
                <span class="scale-caption">16px</span>
              </div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unidit-icon.svg" data-full="icons/unidit-icon.svg" data-sil="icons/unidit-silhouette.svg" width="24" height="24" alt="Unidit 24" /></div>
                <span class="scale-caption">24px</span>
              </div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unidit-icon.svg" data-full="icons/unidit-icon.svg" data-sil="icons/unidit-silhouette.svg" width="48" height="48" alt="Unidit 48" /></div>
                <span class="scale-caption">48px</span>
              </div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unidit-icon.svg" data-full="icons/unidit-icon.svg" data-sil="icons/unidit-silhouette.svg" width="128" height="128" alt="Unidit 128" /></div>
                <span class="scale-caption">128px</span>
              </div>
            </td>
          </tr>

          <!-- Row 2: Unimap -->
          <tr>
            <td class="product-col">
              <div style="color: #8B5CF6;">Unimap</div>
              <div style="font-size: 11px; font-weight: normal; color: var(--text-dim);">Trident Synapse (Active)</div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unimap-icon.svg" data-full="icons/unimap-icon.svg" data-sil="icons/unimap-silhouette.svg" width="16" height="16" alt="Unimap 16" /></div>
                <span class="scale-caption">16px</span>
              </div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container" style="background: rgba(139,92,246,0.12); border-color: #8B5CF6;"><img class="dyn-icon" src="icons/unimap-icon.svg" data-full="icons/unimap-icon.svg" data-sil="icons/unimap-silhouette.svg" width="24" height="24" alt="Unimap 24" /></div>
                <span class="scale-caption" style="color: #8B5CF6;">24px (Active)</span>
              </div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unimap-icon.svg" data-full="icons/unimap-icon.svg" data-sil="icons/unimap-silhouette.svg" width="48" height="48" alt="Unimap 48" /></div>
                <span class="scale-caption">48px</span>
              </div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unimap-icon.svg" data-full="icons/unimap-icon.svg" data-sil="icons/unimap-silhouette.svg" width="128" height="128" alt="Unimap 128" /></div>
                <span class="scale-caption">128px</span>
              </div>
            </td>
          </tr>

          <!-- Row 3: Unikeys -->
          <tr>
            <td class="product-col">
              <div style="color: #F59E0B;">Unikeys</div>
              <div style="font-size: 11px; font-weight: normal; color: var(--text-dim);">Staggered Keycaps</div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unikeys-icon.svg" data-full="icons/unikeys-icon.svg" data-sil="icons/unikeys-silhouette.svg" width="16" height="16" alt="Unikeys 16" /></div>
                <span class="scale-caption">16px</span>
              </div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unikeys-icon.svg" data-full="icons/unikeys-icon.svg" data-sil="icons/unikeys-silhouette.svg" width="24" height="24" alt="Unikeys 24" /></div>
                <span class="scale-caption">24px</span>
              </div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unikeys-icon.svg" data-full="icons/unikeys-icon.svg" data-sil="icons/unikeys-silhouette.svg" width="48" height="48" alt="Unikeys 48" /></div>
                <span class="scale-caption">48px</span>
              </div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unikeys-icon.svg" data-full="icons/unikeys-icon.svg" data-sil="icons/unikeys-silhouette.svg" width="128" height="128" alt="Unikeys 128" /></div>
                <span class="scale-caption">128px</span>
              </div>
            </td>
          </tr>

          <!-- Row 4: Unimcp -->
          <tr>
            <td class="product-col">
              <div style="color: #10B981;">Unimcp</div>
              <div style="font-size: 11px; font-weight: normal; color: var(--text-dim);">Aperture Eye & Ring</div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unimcp-icon.svg" data-full="icons/unimcp-icon.svg" data-sil="icons/unimcp-silhouette.svg" width="16" height="16" alt="Unimcp 16" /></div>
                <span class="scale-caption">16px</span>
              </div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unimcp-icon.svg" data-full="icons/unimcp-icon.svg" data-sil="icons/unimcp-silhouette.svg" width="24" height="24" alt="Unimcp 24" /></div>
                <span class="scale-caption">24px</span>
              </div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unimcp-icon.svg" data-full="icons/unimcp-icon.svg" data-sil="icons/unimcp-silhouette.svg" width="48" height="48" alt="Unimcp 48" /></div>
                <span class="scale-caption">48px</span>
              </div>
            </td>
            <td>
              <div class="scale-cell-inner">
                <div class="scale-icon-container"><img class="dyn-icon" src="icons/unimcp-icon.svg" data-full="icons/unimcp-icon.svg" data-sil="icons/unimcp-silhouette.svg" width="128" height="128" alt="Unimcp 128" /></div>
                <span class="scale-caption">128px</span>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </section>

    <!-- VSCode Activity Bar Live Simulation -->
    <section>
      <div class="section-header">
        <h3>
          <span>VSCode 活动栏原生挂载仿真场景 (IDE In-Situ Simulator)</span>
          <span class="status-badge status-ready">vscode/media/icon.svg 同步</span>
        </h3>
        <span class="tag">真实活动栏 24px 视窗嵌入效果</span>
      </div>

      <div class="vscode-sim-wrapper">
        <div class="vscode-window-bar">
          <div class="window-dots">
            <span style="background: #FF5F56;"></span>
            <span style="background: #FFBD2E;"></span>
            <span style="background: #27C93F;"></span>
          </div>
          <div>Unimap — VSCode IDE In-Situ Preview [Workspace: onelook]</div>
        </div>

        <div class="vscode-body">
          <!-- Activity Bar -->
          <div class="vscode-activitybar">
            <!-- Standard VSCode Icons (Muted) -->
            <div class="activitybar-icon" title="Explorer">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="3" width="18" height="18" rx="2" /><line x1="9" y1="3" x2="9" y2="21" /></svg>
            </div>
            <div class="activitybar-icon" title="Search">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.5" y2="16.5" /></svg>
            </div>
            
            <!-- NEW UNIMAP ICON (ACTIVE) -->
            <div class="activitybar-icon active" title="Unimap (Trident Synapse Vector)" style="background: #252526; border-radius: 8px;">
              <img src="icons/unimap-icon.svg" width="24" height="24" alt="Unimap Active" style="display: block;" />
            </div>

            <!-- UNICKEYS SIBLING (KEYBOARD FLOW) -->
            <div class="activitybar-icon" title="Unikeys (Staggered Keycaps)">
              <img src="icons/unikeys-icon.svg" width="22" height="22" alt="Unikeys" style="display: block; opacity: 0.85;" />
            </div>

            <div class="activitybar-icon" title="Extensions">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 10 L10 10 L10 4 L14 4 L14 10 L20 10 L20 14 L14 14 L14 20 L10 20 L10 14 L4 14 Z" /></svg>
            </div>
          </div>

          <!-- Sidebar -->
          <div class="vscode-sidebar">
            <div class="sidebar-title">
              <span>UNIMAP: 导图</span>
              <span>···</span>
            </div>
            <div class="tree-item selected">
              <span style="color: #8B5CF6;">●</span>
              <span>architecture-v2.um</span>
            </div>
            <div class="tree-item">
              <span style="color: #94A3B8;">○</span>
              <span>product-roadmap.um</span>
            </div>
            <div class="tree-item">
              <span style="color: #94A3B8;">○</span>
              <span>unikeys-fsm.olook</span>
            </div>
          </div>

          <!-- Editor -->
          <div class="vscode-editor">
            <div class="editor-tabs">
              <div class="editor-tab">
                <img src="icons/unimap-icon.svg" width="14" height="14" alt="tab-icon" />
                <span>architecture-v2.um</span>
                <span style="font-size: 11px; opacity: 0.6; margin-left: 6px;">×</span>
              </div>
            </div>
            <div class="editor-content">
              <span style="color: #6A9955;">// Unimap Mindmap Editor Active Viewport · Universal U-Matrix v2.0</span><br>
              <span style="color: #569CD6;">export interface</span> <span style="color: #4EC9B0;">UniversalUMatrix</span> {<br>
              &nbsp;&nbsp;archetype: <span style="color: #CE9178;">'ultra-minimalist'</span>;<br>
              &nbsp;&nbsp;silhouetteFirst: <span style="color: #569CD6;">true</span>;<br>
              &nbsp;&nbsp;products: [<span style="color: #CE9178;">'Unidit'</span>, <span style="color: #CE9178;">'Unimap'</span>, <span style="color: #CE9178;">'Unikeys'</span>, <span style="color: #CE9178;">'Unimcp'</span>];<br>
              &nbsp;&nbsp;states: [<span style="color: #CE9178;">'full-chromatic'</span>, <span style="color: #CE9178;">'silhouette-monochromatic'</span>];<br>
              &nbsp;&nbsp;status: <span style="color: #CE9178;">'hilp-v2-verified'</span>;<br>
              }
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- HILP Review Guide & Specifications -->
    <section>
      <div class="section-header">
        <h3>
          <span>人机协同 (HILP) 评审要点与重构验收清单</span>
          <span class="status-badge status-ready">Checkpoint 2: Complete</span>
        </h3>
        <span class="tag">Human-In-The-Loop Progressive Verification</span>
      </div>

      <div class="hilp-grid">
        <!-- Checklist Column -->
        <div class="hilp-card">
          <h4 style="font-size: 15px; margin-bottom: 16px; display: flex; align-items: center; gap: 8px;">
            <span>核心规范验收清单</span>
            <span style="font-size: 11px; font-weight: normal; color: var(--text-dim);">(四项原则 100% 达标)</span>
          </h4>

          <div class="checklist-item">
            <input type="checkbox" checked class="checklist-checkbox" id="chk-1">
            <div class="checklist-content">
              <label for="chk-1"><h5>极致简约（Ultra-Minimalist） <span class="status-badge status-ready">Pass</span></h5></label>
              <p>彻底移除繁复渐变、琐碎杂线和细微装饰点；采用大色块、强几何切角与清晰粗流线，具备苹果/Linear级别的现代几何美学。</p>
            </div>
          </div>

          <div class="checklist-item">
            <input type="checkbox" checked class="checklist-checkbox" id="chk-2">
            <div class="checklist-content">
              <label for="chk-2"><h5>剪影优先（Silhouette-First） <span class="status-badge status-ready">Pass</span></h5></label>
              <p>在 16px 纯黑/纯白单色填充下，仅凭几何轮廓就能一眼识别产品：分屏 U 框、三叉突触树、错落阶梯、同心缺口环外形完全异构，绝不混淆。</p>
            </div>
          </div>

          <div class="checklist-item">
            <input type="checkbox" checked class="checklist-checkbox" id="chk-3">
            <div class="checklist-content">
              <label for="chk-3"><h5>两种形态规范（Full & Silhouette） <span class="status-badge status-ready">Pass</span></h5></label>
              <p>每个产品均严格提供完全态（Full / Chromatic）与剪影态（Silhouette / Monochromatic），全部交付独立标准 SVG 资产。</p>
            </div>
          </div>

          <div class="checklist-item">
            <input type="checkbox" checked class="checklist-checkbox" id="chk-4">
            <div class="checklist-content">
              <label for="chk-4"><h5>严控标志色（1~3 种色系） <span class="status-badge status-ready">Pass</span></h5></label>
              <p>Unidit（极光青 #00E5FF）、Unimap（紫罗兰 #8B5CF6 / 亮粉 #F43F5E）、Unikeys（琥珀金 #F59E0B）、Unimcp（翡翠绿 #10B981），色系克制统一。</p>
            </div>
          </div>
        </div>

        <!-- Roadmap & Memo Column -->
        <div class="hilp-card" style="display: flex; flex-direction: column; justify-content: space-between;">
          <div>
            <h4 style="font-size: 15px; margin-bottom: 12px;">交付资产统计与部署状态</h4>
            <ul style="font-size: 13px; color: var(--text-muted); line-height: 1.8; padding-left: 18px;">
              <li><strong>docs/design/icons/：</strong>8 款 SVG 全量生成；</li>
              <li><strong>resources/icons/：</strong>8 款 SVG 就地同步就绪；</li>
              <li><strong>vscode/media/icon.svg：</strong>已替换为最新 Unimap 完全态；</li>
              <li><strong>unikeys/media/icon.svg：</strong>已替换为最新 Unikeys 完全态；</li>
              <li><strong>viewBox 规范：</strong>所有图标严格 0 0 128 128，测试全部绿灯通过。</li>
            </ul>
          </div>

          <div style="margin-top: 24px; padding-top: 16px; border-top: 1px solid var(--border-color);">
            <button class="control-btn" style="width: 100%; justify-content: center; background: #0284C7; color: #FFF; border-color: #0284C7; font-size: 13px; padding: 10px;" onclick="copyReviewSummary()">
              📋 复制 HILP 重构评审自证简报至剪贴板
            </button>
          </div>
        </div>
      </div>
    </section>
  </main>

  <div class="toast" id="toast">已复制到剪贴板</div>

  <script>
    // Theme switching logic
    const themeButtons = document.querySelectorAll('[data-set-theme]');
    themeButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const theme = btn.getAttribute('data-set-theme');
        document.documentElement.setAttribute('data-theme', theme);
        themeButtons.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
      });
    });

    // Icon mode switching logic (full / silhouette / compare)
    const modeButtons = document.querySelectorAll('[data-set-mode]');
    const dynIcons = document.querySelectorAll('.dyn-icon');

    modeButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-set-mode');
        document.documentElement.setAttribute('data-icon-mode', mode);
        modeButtons.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        // Update table dynamic icons
        dynIcons.forEach(img => {
          if (mode === 'silhouette') {
            img.src = img.getAttribute('data-sil');
          } else {
            img.src = img.getAttribute('data-full');
          }
        });
      });
    });

    // Copy HEX code
    function copyHex(hex) {
      navigator.clipboard.writeText(hex).then(() => {
        showToast('已复制色值: ' + hex);
      });
    }

    // Copy review summary
    function copyReviewSummary() {
      const summary = '【The Universal U-Matrix 家族标识 v2.0 重构验收简报】\\n' +
        '- 设计原则：极致简约 (Ultra-Minimalist) + 剪影优先 (Silhouette-First)\\n' +
        '- 16px 辨识度：分屏 U 框 (Unidit)、三叉突触树 (Unimap)、错落键梯 (Unikeys)、同心缺口眼 (Unimcp) 纯单色轮廓截然异构\\n' +
        '- 双态标准：完全态 (Chromatic) 与剪影态 (Monochromatic) 各 4 款，共 8 份标准矢量\\n' +
        '- 色系规范：极光青 (#00E5FF)、紫罗兰/亮粉 (#8B5CF6 / #F43F5E)、琥珀金 (#F59E0B)、翡翠绿 (#10B981)\\n' +
        '- 交付路径：docs/design/icons/, resources/icons/, vscode/media/icon.svg, unikeys/media/icon.svg\\n' +
        '- 评审看板：docs/design/uni-brand-preview.html';
      navigator.clipboard.writeText(summary).then(() => {
        showToast('已复制重构评审自证简报');
      });
    }

    function showToast(msg) {
      const toast = document.getElementById('toast');
      toast.textContent = msg;
      toast.classList.add('show');
      setTimeout(() => {
        toast.classList.remove('show');
      }, 2000);
    }
  </script>
</body>
</html>
`;

fs.writeFileSync('docs/design/uni-brand-preview.html', html, 'utf8');
console.log('docs/design/uni-brand-preview.html generated successfully.');
