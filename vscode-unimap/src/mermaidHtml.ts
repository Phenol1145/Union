/**
 * Mermaid 实时编辑器 webview HTML 生成（纯函数，不依赖 vscode 模块，便于无头浏览器测试）
 *
 * 仿官方 mermaid.live 的干净双栏布局：
 * - 顶栏：.mmd 文件徽标 / 23 种图型模板选择器 / Mermaid 主题 / 缩放控制（固定图中心等比缩放）/
 *   复制源码 / 导出 SVG / 纯文本模式
 * - 左栏：源码栏（双层 Overlay 语法高亮：底层 #highlighting 渲染高亮 span，顶层透明文字 textarea #editor，
 *   两层字体栈 / 字号 / 行高 / 内边距 / white-space / tab-size / 连字 / 字距 / 抗锯齿完全一致，
 *   滚动与输入实时同步；等宽行号槽，Tab → 2 空格，Cmd/Ctrl+S 保存）
 * - 右栏：动态实时预览（~400ms 防抖渲染；打字期间保持上一次有效 SVG 平滑展示，
 *   不闪「渲染中…」；语法错误保留上次有效 SVG 并展示错误提示条；渲染后清理 Mermaid
 *   临时 dmmd-svg-* DOM 残留）
 *
 * 宿主通信协议（window.postMessage）：
 * - webview → host: { __mmdEditor: true, type: 'edit' | 'save' | 'exportSvg' | 'openAsPlainText' | 'ready', ... }
 * - host → webview: { __mmdEditor: true, type: 'setText', text }
 *
 * 文本同步（吞字 / 光标跳跃根因修复）：
 * - webview 每次编辑携带单调递增 seq；host 侧以 knownWebviewTexts 集合吞掉自身回声；
 * - webview 收到外部 setText 时，若 textarea 正聚焦且存在未同步的本地输入，
 *   不盲目覆盖，改为立即回传本地文本让文档收敛到用户输入。
 */

export interface MermaidTemplateOption {
    kind: string
    displayName: string
    family: string
    familyLabel: string
    starterDsl: string
}

export interface MermaidEditorHtmlOptions {
    /** 面板标题（缺省取文件名） */
    title: string
    /** .mmd 文件名徽标展示 */
    fileName: string
    /** 初始 Mermaid 源码 */
    initialText: string
    /** webview.cspSource */
    cspSource: string
    /** mermaid.min.js 的 webview 资源 URI（离线运行时） */
    mermaidScriptSrc: string
    /** 内联脚本 nonce（CSP script-src 'nonce-…'） */
    nonce: string
    /** 23 种图型模板（含 starterDsl）；缺省内置全部 23 种 */
    templates?: MermaidTemplateOption[]
}

/** 源码栏 / 高亮层 / 行号槽统一字体栈（CJK 等宽对齐关键：中英混排零亚像素偏差） */
export const MERMAID_EDITOR_FONT_STACK =
    'ui-monospace, "SF Mono", Monaco, Menlo, Consolas, "PingFang SC", "Microsoft YaHei", monospace'

/** 输入驱动的实时渲染防抖（ms）：高于人类击键间隔，避免打字中途频繁尝试渲染未闭合语法 */
export const MERMAID_RENDER_DEBOUNCE_MS = 400

const DEFAULT_TEMPLATES: MermaidTemplateOption[] = [
    { kind: 'mindmap', displayName: '思维导图', family: 'mind-flow', familyLabel: '导图与流程', starterDsl: 'mindmap\n  root((中心主题))\n    分支一\n      子节点\n    分支二\n' },
    { kind: 'flowchart', displayName: '流程图', family: 'mind-flow', familyLabel: '导图与流程', starterDsl: 'flowchart TD\n    A([开始]) --> B{条件?}\n    B -- 是 --> C[执行]\n    B -- 否 --> D[结束]\n    C --> D\n' },
    { kind: 'sequence', displayName: '时序图', family: 'sequence-process', familyLabel: '时序与进程', starterDsl: 'sequenceDiagram\n    autonumber\n    actor 用户\n    participant 服务端\n    用户->>服务端: 请求\n    服务端-->>用户: 响应\n' },
    { kind: 'gantt', displayName: '甘特图', family: 'sequence-process', familyLabel: '时序与进程', starterDsl: 'gantt\n    title 项目排期\n    dateFormat YYYY-MM-DD\n    section 阶段一\n    需求分析 :a1, 2026-01-01, 7d\n    里程碑 :milestone, 2026-01-08, 0d\n' },
    { kind: 'timeline', displayName: '时间线', family: 'sequence-process', familyLabel: '时序与进程', starterDsl: 'timeline\n    title 发展历程\n    2024 : 立项\n    2025 : 发布\n    2026 : 迭代\n' },
    { kind: 'git', displayName: 'Git 图', family: 'sequence-process', familyLabel: '时序与进程', starterDsl: 'gitGraph\n    commit id: "init"\n    branch feature\n    commit id: "feat"\n    checkout main\n    merge feature\n' },
    { kind: 'journey', displayName: '用户旅程', family: 'sequence-process', familyLabel: '时序与进程', starterDsl: 'journey\n    title 用户旅程\n    section 早晨\n      起床: 5: 我\n      通勤: 3: 我\n    section 工作\n      开会: 2: 我, 团队\n' },
    { kind: 'class', displayName: '类图', family: 'software-architecture', familyLabel: '软件与系统架构', starterDsl: 'classDiagram\n    class 动物 {\n        +String name\n        +void eat()\n    }\n    class 猫 {\n        +void meow()\n    }\n    动物 <|-- 猫\n' },
    { kind: 'state', displayName: '状态图', family: 'software-architecture', familyLabel: '软件与系统架构', starterDsl: 'stateDiagram-v2\n    [*] --> 待处理\n    待处理 --> 进行中: 开始\n    进行中 --> 已完成: 完成\n    已完成 --> [*]\n' },
    { kind: 'er', displayName: 'ER 图', family: 'software-architecture', familyLabel: '软件与系统架构', starterDsl: 'erDiagram\n    USER ||--o{ ORDER : places\n    USER {\n        string id PK\n        string name\n    }\n    ORDER {\n        string id PK\n        string userId FK\n    }\n' },
    { kind: 'architecture', displayName: '架构图', family: 'software-architecture', familyLabel: '软件与系统架构', starterDsl: 'architecture-beta\n    service client(server)[客户端]\n    service api(cloud)[接口服务]\n    service db(database)[数据库]\n    client --> api: HTTPS\n    api --> db: SQL\n' },
    { kind: 'c4', displayName: 'C4 图', family: 'software-architecture', familyLabel: '软件与系统架构', starterDsl: 'C4Context\n    title 系统上下文\n    Person(user, 用户, 系统使用者)\n    System(sys, 核心系统, 提供主要服务)\n    Rel(user, sys, 使用, https)\n' },
    { kind: 'block', displayName: '块图', family: 'software-architecture', familyLabel: '软件与系统架构', starterDsl: 'block-beta\n    columns 3\n    a["入口"] b["处理"] c["输出"]\n    d["归档"] e["分析"] f["复盘"]\n' },
    { kind: 'packet', displayName: '网络包图', family: 'software-architecture', familyLabel: '软件与系统架构', starterDsl: 'packet-beta\n    title TCP 段\n    0-15: "源端口"\n    16-31: "目标端口"\n    32-63: "序号"\n' },
    { kind: 'requirement', displayName: '需求图', family: 'software-architecture', familyLabel: '软件与系统架构', starterDsl: 'requirementDiagram\n    requirement 性能要求 {\n        id: 1\n        text: 响应低于 200ms\n        risk: high\n        verifymethod: test\n    }\n    element 系统 {\n        type: software\n    }\n    系统 - satisfies -> 性能要求\n' },
    { kind: 'ishikawa', displayName: '鱼骨图', family: 'software-architecture', familyLabel: '软件与系统架构', starterDsl: 'ishikawa-beta\n    effect(质量)\n    机器(设备状态)\n    机器 -> 校准偏差(未校准)\n    人员(操作规范)\n    人员 -> 培训不足(缺培训)\n' },
    { kind: 'pie', displayName: '饼图', family: 'data-decision', familyLabel: '数据与决策', starterDsl: 'pie showData\n    title 占比\n    "A" : 40\n    "B" : 35\n    "C" : 25\n' },
    { kind: 'xychart', displayName: 'XY 图', family: 'data-decision', familyLabel: '数据与决策', starterDsl: 'xychart-beta\n    title 趋势\n    x-axis [一月, 二月, 三月]\n    y-axis "数量" 0 --> 100\n    bar [30, 60, 85]\n    line [25, 50, 75]\n' },
    { kind: 'quadrant', displayName: '四象限图', family: 'data-decision', familyLabel: '数据与决策', starterDsl: 'quadrantChart\n    title 四象限\n    x-axis 低影响 --> 高影响\n    y-axis 低投入 --> 高投入\n    quadrant-1 优先推进\n    quadrant-2 伺机而动\n    quadrant-3 授权处理\n    quadrant-4 减少投入\n    关键任务: [0.8, 0.85]\n' },
    { kind: 'kanban', displayName: '看板', family: 'data-decision', familyLabel: '数据与决策', starterDsl: 'kanban\n    生产中\n        任务A\n    待办\n        任务B\n    完成\n        任务C\n' },
    { kind: 'sankey', displayName: '桑基图', family: 'data-decision', familyLabel: '数据与决策', starterDsl: 'sankey-beta\n    来源,目标,数值\n    能源,工业,300\n    能源,交通,200\n' },
    { kind: 'radar', displayName: '雷达图', family: 'data-decision', familyLabel: '数据与决策', starterDsl: 'radar-beta\n    title 能力雷达\n    axis 甲["维度一"], 乙["维度二"], 丙["维度三"]\n    curve c1["方案A"]: 3, 4, 5\n    curve c2["方案B"]: 4, 3, 4\n    max 5\n' },
    { kind: 'treemap', displayName: '树图', family: 'data-decision', familyLabel: '数据与决策', starterDsl: 'treemap-beta\n    title 构成\n    根/分支A: 30\n    根/分支B: 45\n    根/分支B/子项: 20\n' },
]

/** 转义 HTML 文本 / 属性字面量 */
function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/** JSON 内嵌 <script type="application/json">（不执行，天然规避 CSP 与转义问题） */
function jsonScriptTag(id: string, data: unknown): string {
    const json = JSON.stringify(data).replace(/</g, '\\u003c')
    return `<script type="application/json" id="${id}">${json}</script>`
}

/** 初始源码内嵌（JSON 载荷，运行时经 setText 装载，避免内联代码携带源码文本） */
function initialTextTag(text: string): string {
    return jsonScriptTag('__mmdInitialText', { text })
}

/**
 * Mermaid 语法高亮分词主正则（分词优先级：注释 > 字符串 > 十六进制色 > 箭头 > 图型关键字 >
 * 结构指令 > 数值 > 形状括号；箭头与关键字按“长者优先”排列，保证 --> 先于 ->、
 * stateDiagram-v2 先于 stateDiagram 命中）。以 .source 形式内嵌进 webview 脚本，
 * 规避模板字符串双重转义陷阱。mindmap / unimap 为 Unimap 标准思维导图头。
 */
const MERMAID_TOKEN_PATTERN =
    /(%%[^\n]*)|("[^"\n]*"|'[^'\n]*')|(#[0-9a-fA-F]{3,8}\b)|(-\.- >|-->>|-\.->|-->|---|==>|===|-\.-|->>|x--|o--|:::|->|-\.)|\b(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram-v2|stateDiagram|erDiagram|journey|gantt|pie|gitGraph|mindmap|unimap|timeline|quadrantChart|xychart-beta|sankey-beta|block-beta|packet-beta|kanban|architecture-beta|[Cc]4[Cc]ontext|requirementDiagram|ishikawa-beta|treemap-beta|radar-beta)\b|\b(subgraph|end|title|direction|TB|TD|BT|RL|LR|participant|actor|autonumber|loop|alt|else|opt|par|critical|break|rect|activate|deactivate|section|dateFormat|axis|classDef|class|style|click|callback|linkStyle|service|Person|System|Rel|columns|requirement|element|satisfies|effect)\b|\b(\d+(?:\.\d+)?)\b|(\[\[|\]\]|\(\(|\)\)|[\[\](){}])/g

export function renderMermaidEditorHtml(options: MermaidEditorHtmlOptions): string {
    const nonce = options.nonce
    const templates = options.templates && options.templates.length > 0 ? options.templates : DEFAULT_TEMPLATES
    const familyOrder: string[] = []
    const familyLabels: Record<string, string> = {}
    for (const t of templates) {
        if (!familyOrder.includes(t.family)) {
            familyOrder.push(t.family)
            familyLabels[t.family] = t.familyLabel
        }
    }
    const templateGroups = familyOrder
        .map(family => {
            const items = templates.filter(t => t.family === family)
            return `<optgroup label="${escapeHtml(familyLabels[family] ?? family)}">${items
                .map(t => `<option value="${escapeHtml(t.kind)}" title="${escapeHtml(t.kind)}">${escapeHtml(t.displayName)}</option>`)
                .join('')}</optgroup>`
        })
        .join('')

    const csp = [
        "default-src 'none'",
        `style-src 'unsafe-inline' ${options.cspSource}`,
        `img-src data: blob: ${options.cspSource}`,
        `font-src ${options.cspSource} data:`,
        `script-src 'nonce-${nonce}' ${options.cspSource}`,
        `connect-src ${options.cspSource}`,
    ].join('; ')

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(options.title)}</title>
${initialTextTag(options.initialText)}
${jsonScriptTag('__mmdTemplates', templates)}
<script nonce="${nonce}" src="${escapeHtml(options.mermaidScriptSrc)}"></script>
<style>
  :root { --border: rgba(125,125,135,0.32); --bg: var(--vscode-editor-background, #1e1e1e); --fg: var(--vscode-editor-foreground, #d4d4d4);
    --fg2: var(--vscode-descriptionForeground, #9d9d9d); --accent: var(--vscode-focusBorder, #3794ff);
    --err-bg: rgba(248,113,113,0.14); --err-fg: #f87171; --ok: #4ade80; --input-bg: var(--vscode-inputBackground, #2a2a2a); }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; padding: 0; }
  body { display: flex; flex-direction: column; background: var(--bg); color: var(--fg);
    font-family: var(--vscode-font-family, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif); font-size: 13px; overflow: hidden; }
  #toolbar { flex: none; display: flex; align-items: center; gap: 4px; height: 36px; padding: 0 12px;
    border-bottom: 1px solid var(--border); overflow-x: auto; overflow-y: hidden; white-space: nowrap; }
  .group { display: inline-flex; align-items: center; gap: 4px; }
  .group + .group { margin-left: 12px; }
  .badge { font-size: 13px; font-weight: 600; color: var(--fg); max-width: 220px; overflow: hidden; text-overflow: ellipsis; margin-right: 8px; }
  select, button.tool { border: 1px solid transparent; background: transparent; color: var(--fg);
    border-radius: 4px; font-size: 12px; padding: 3px 6px; cursor: pointer; font-family: inherit; }
  select { border-color: var(--border); background: var(--input-bg); }
  select:hover, button.tool:hover:not(:disabled) { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.15)); }
  select:focus-visible, button.tool:focus-visible { outline: 1px solid var(--accent); outline-offset: 1px; }
  button.tool.icon { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 24px; padding: 0; }
  button.tool.icon svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
  button.tool.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); font-weight: 600; padding: 3px 10px; }
  button.tool.primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
  button.tool:disabled { opacity: 0.45; cursor: default; }
  .zoom-pct { min-width: 44px; text-align: center; font-size: 11px; color: var(--fg2); }
  .spacer { flex: 1; min-width: 4px; }
  .status { font-size: 11px; color: var(--fg2); }
  .status.ok { color: var(--ok); }
  .status.err { color: var(--err-fg); }
  #body { flex: 1; display: flex; min-height: 0; }
  #source-pane { flex: none; width: 42%; min-width: 180px; display: flex; position: relative; border-right: 1px solid var(--border); }
  #gutter { flex: none; width: 44px; padding: 10px 6px 10px 0; text-align: right; color: var(--fg2); opacity: 0.75;
    font-family: ${MERMAID_EDITOR_FONT_STACK}; font-size: 12px; line-height: 1.55;
    overflow: hidden; user-select: none; border-right: 1px solid var(--border); background: color-mix(in srgb, var(--bg) 94%, #888); }
  #editor-wrap { flex: 1; position: relative; min-width: 0; }
  /* 双层 Overlay 严格同构：字体栈 / 字号 / 行高 / 内边距 / 换行 / 连字 / 字距 / 抗锯齿完全一致，
     保证 CJK 混排零亚像素偏差（光标与字符错位根因） */
  #highlighting, #editor { font-family: ${MERMAID_EDITOR_FONT_STACK}; font-size: 12px; line-height: 1.55;
    padding: 10px 10px 28px 10px; margin: 0; white-space: pre; overflow-wrap: normal; word-break: normal;
    tab-size: 2; box-sizing: border-box; font-variant-ligatures: none; font-kerning: none;
    letter-spacing: normal; word-spacing: normal; -webkit-font-smoothing: subpixel-antialiased;
    text-rendering: auto; }
  #highlighting { position: absolute; inset: 0; border: none; overflow: hidden; background: transparent;
    color: var(--fg); pointer-events: none; }
  #highlighting code { display: block; font: inherit; font-family: inherit; }
  #editor { position: relative; z-index: 1; width: 100%; height: 100%; resize: none; border: none; outline: none;
    background: transparent; color: transparent; caret-color: var(--fg); overflow: auto; }
  #editor::selection { background: var(--vscode-editor-selectionBackground, rgba(55,148,255,0.3)); color: transparent; }
  #editor-wrap.composing #highlighting { visibility: hidden; }
  #editor-wrap.composing #editor { color: var(--fg); }
  #highlighting .tok-comment { color: #6a9955; }
  #highlighting .tok-keyword { color: #c586c0; font-weight: bold; }
  #highlighting .tok-control { color: #569cd6; }
  #highlighting .tok-arrow { color: #dcdcaa; }
  #highlighting .tok-string { color: #ce9178; }
  #highlighting .tok-number { color: #b5cea8; }
  #highlighting .tok-bracket { color: #ffd700; }
  #highlighting .tok-color { color: var(--fg); }
  #divider { flex: none; width: 4px; cursor: col-resize; background: transparent; margin-left: -2px; margin-right: -2px; z-index: 5; }
  #divider:hover { background: color-mix(in srgb, var(--accent) 35%, transparent); }
  #preview-pane { flex: 1; position: relative; overflow: hidden; cursor: grab; min-width: 120px;
    background-image: linear-gradient(color-mix(in srgb, var(--border) 40%, transparent) 1px, transparent 1px),
      linear-gradient(90deg, color-mix(in srgb, var(--border) 40%, transparent) 1px, transparent 1px);
    background-size: 22px 22px; }
  #preview-pane:active { cursor: grabbing; }
  #svg-host { position: absolute; top: 50%; left: 50%; transform-origin: 0 0; display: inline-block; }
  #svg-host svg { max-width: none; display: block; }
  #error-pill { position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); max-width: calc(100% - 28px);
    display: none; padding: 8px 14px; border-radius: 8px; background: var(--err-bg); border: 1px solid var(--err-fg);
    color: var(--err-fg); font-size: 12px; white-space: pre-wrap; max-height: 150px; overflow: auto; z-index: 10; }
  #error-pill.show { display: block; }
  #rendering-pill { position: absolute; top: 10px; right: 12px; font-size: 11px; color: var(--fg2); display: none; }
  #rendering-pill.show { display: block; }
</style>
</head>
<body>
  <div id="toolbar">
    <span class="badge mmd" id="file-badge" title="${escapeHtml(options.fileName)}">${escapeHtml(options.fileName)}</span>
    <span class="group">
      <select id="template-select" title="套用模板（23 种 Mermaid 图型）">
        <option value="">模板</option>
        ${templateGroups}
      </select>
      <select id="theme-select" title="Mermaid 渲染主题">
        <option value="default">default</option>
        <option value="dark">dark</option>
        <option value="forest">forest</option>
        <option value="neutral">neutral</option>
      </select>
    </span>
    <span class="group">
      <button class="tool icon" id="zoom-out" title="缩小">−</button>
      <span class="zoom-pct" id="zoom-pct">100%</span>
      <button class="tool icon" id="zoom-in" title="放大">+</button>
      <button class="tool" id="zoom-fit" title="适应预览区">适应</button>
      <button class="tool" id="zoom-reset" title="重置缩放与平移">重置</button>
    </span>
    <span class="spacer"></span>
    <span class="status" id="syntax-status"></span>
    <span class="group">
      <button class="tool icon" id="copy-source" title="复制全部源码" aria-label="复制源码"><svg viewBox="0 0 16 16"><rect x="5" y="5" width="8.5" height="8.5" rx="1.5"/><path d="M3 10.5V3.5A1 1 0 0 1 4 2.5h6.5"/></svg></button>
      <button class="tool icon" id="export-svg" title="导出为 .svg 矢量图" aria-label="导出 SVG" disabled><svg viewBox="0 0 16 16"><path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/></svg></button>
      <button class="tool icon" id="open-as-text" title="以 VSCode 原生纯文本编辑器打开该文件" aria-label="原生纯文本"><svg viewBox="0 0 16 16"><path d="M4 2.5h5.5L12.5 5.5v8H4z"/><path d="M6 8h4.5M6 10.5h4.5"/></svg></button>
    </span>
  </div>
  <div id="body">
    <div id="source-pane">
      <div id="gutter">1</div>
      <div id="editor-wrap">
        <pre id="highlighting" aria-hidden="true"><code id="highlighting-code"></code></pre>
        <textarea id="editor" spellcheck="false" wrap="off" placeholder="输入 Mermaid 源码，右侧实时预览..."></textarea>
      </div>
    </div>
    <div id="divider" title="拖拽调整分栏"></div>
    <div id="preview-pane">
      <div id="svg-host"></div>
      <div id="rendering-pill">渲染中…</div>
      <div id="error-pill"></div>
    </div>
  </div>
<script nonce="${nonce}">
(function () {
  'use strict';
  var vscode = null;
  try { vscode = (typeof acquireVsCodeApi === 'function') ? acquireVsCodeApi() : null; } catch (e) { vscode = null; }

  var editorEl = document.getElementById('editor');
  var editorWrapEl = document.getElementById('editor-wrap');
  var gutterEl = document.getElementById('gutter');
  var highlightingEl = document.getElementById('highlighting');
  var highlightingCodeEl = document.getElementById('highlighting-code');
  var svgHost = document.getElementById('svg-host');
  var previewPane = document.getElementById('preview-pane');
  var errorPill = document.getElementById('error-pill');
  var renderingPill = document.getElementById('rendering-pill');
  var syntaxStatus = document.getElementById('syntax-status');
  var zoomPct = document.getElementById('zoom-pct');
  var themeSelect = document.getElementById('theme-select');
  var templateSelect = document.getElementById('template-select');

  var templates = [];
  try { templates = JSON.parse(document.getElementById('__mmdTemplates').textContent) || []; } catch (e) { templates = []; }

  var RENDER_DEBOUNCE_MS = ${MERMAID_RENDER_DEBOUNCE_MS};

  var state = {
    text: '',
    /** 最近一次已同步到宿主的文本（外部 setText 回填或 edit 发出时更新） */
    hostText: '',
    /** webview 编辑序列号（单调递增，随 edit 消息发送，宿主丢弃过期消息） */
    editSeq: 0,
    theme: 'default',
    zoom: 1,
    panX: 0,
    panY: 0,
    lastValidSvg: '',
    lastRenderedText: null,
    renderSeq: 0,
    renderTimer: null,
    editTimer: null,
    isComposing: false
  };

  // ---------- 宿主通信 ----------

  function postToHost(msg) {
    if (vscode) { vscode.postMessage(msg); }
    else if (window.parent && window.parent !== window) { window.parent.postMessage(msg, '*'); }
  }

  window.addEventListener('message', function (event) {
    var msg = event.data;
    if (!msg || msg.__mmdEditor !== true) return;
    if (msg.type === 'setText' && typeof msg.text === 'string') applyExternalText(msg.text);
  });

  // ---------- 源码栏：行号 / 语法高亮 / Tab / 光标保持 ----------

  function updateGutter() {
    var lines = state.text.split('\\n');
    var total = Math.max(lines.length, 1);
    var frag = document.createDocumentFragment();
    for (var i = 1; i <= total; i++) {
      var div = document.createElement('div');
      div.textContent = String(i);
      frag.appendChild(div);
    }
    gutterEl.textContent = '';
    gutterEl.appendChild(frag);
  }

  // ---------- Mermaid 语法高亮分词器（纯原生、零依赖、单遍扫描） ----------

  // 分词优先级与长者优先规则见模块级 MERMAID_TOKEN_PATTERN 注释
  var MERMAID_TOKEN_RE = /${MERMAID_TOKEN_PATTERN.source}/g;

  function escapeHtmlText(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** 对源码做 HTML 转义 + 分词，产出带 tok-* span 的高亮 HTML（XSS 安全：每段文本先转义再拼接） */
  function highlightMermaid(code) {
    var out = [];
    var last = 0;
    MERMAID_TOKEN_RE.lastIndex = 0;
    var m;
    while ((m = MERMAID_TOKEN_RE.exec(code)) !== null) {
      if (m.index > last) out.push(escapeHtmlText(code.slice(last, m.index)));
      var text = escapeHtmlText(m[0]);
      if (m[1] !== undefined) out.push('<span class="tok-comment">' + text + '</span>');
      else if (m[2] !== undefined) out.push('<span class="tok-string">' + text + '</span>');
      else if (m[3] !== undefined) out.push('<span class="tok-color" style="border-bottom: 2px solid ' + text + '">' + text + '</span>');
      else if (m[4] !== undefined) out.push('<span class="tok-arrow">' + text + '</span>');
      else if (m[5] !== undefined) out.push('<span class="tok-keyword">' + text + '</span>');
      else if (m[6] !== undefined) out.push('<span class="tok-control">' + text + '</span>');
      else if (m[7] !== undefined) out.push('<span class="tok-number">' + text + '</span>');
      else out.push('<span class="tok-bracket">' + text + '</span>');
      last = m.index + m[0].length;
    }
    out.push(escapeHtmlText(code.slice(last)));
    return out.join('');
  }

  /** 底层高亮层与顶层 textarea 内容同步（尾部零宽空格对齐末行换行占位） */
  function updateHighlight() {
    highlightingCodeEl.innerHTML = highlightMermaid(state.text) + '\\u200b';
  }

  editorEl.addEventListener('scroll', function () {
    gutterEl.scrollTop = editorEl.scrollTop;
    highlightingEl.scrollTop = editorEl.scrollTop;
    highlightingEl.scrollLeft = editorEl.scrollLeft;
  });

  editorEl.addEventListener('compositionstart', function () {
    state.isComposing = true;
    if (editorWrapEl) editorWrapEl.classList.add('composing');
  });

  editorEl.addEventListener('compositionend', function () {
    state.isComposing = false;
    if (editorWrapEl) editorWrapEl.classList.remove('composing');
    onTextChanged(false);
  });

  editorEl.addEventListener('keydown', function (event) {
    if (event.isComposing || state.isComposing || event.keyCode === 229) {
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      insertAtCursor('  ');
      return;
    }
    if ((event.metaKey || event.ctrlKey) && (event.key === 's' || event.key === 'S')) {
      event.preventDefault();
      flushEdit();
      postToHost({ __mmdEditor: true, type: 'save', text: state.text, seq: state.editSeq });
    }
  });

  function insertAtCursor(str) {
    var start = editorEl.selectionStart;
    var end = editorEl.selectionEnd;
    var value = editorEl.value;
    editorEl.value = value.slice(0, start) + str + value.slice(end);
    editorEl.selectionStart = editorEl.selectionEnd = start + str.length;
    onTextChanged(false);
  }

  editorEl.addEventListener('input', function () {
    if (state.isComposing) {
      state.text = editorEl.value;
      updateGutter();
      return;
    }
    onTextChanged(false);
  });

  function onTextChanged(fromHost) {
    state.text = editorEl.value;
    updateGutter();
    updateHighlight();
    scheduleRender();
    if (!fromHost) scheduleEditPost();
  }

  /** 宿主 / undo / redo / 外部变更回填：保留光标（公共前后缀感知） */
  function applyExternalText(text) {
    if (text === state.text) { state.hostText = text; return; }
    if (state.isComposing) return;
    // 吞字防线：textarea 聚焦且存在未同步到宿主的本地输入时，不盲目覆盖，
    // 立即回传本地最新文本让文档收敛到用户正在编辑的内容
    var focused = document.activeElement === editorEl;
    var hasUnsyncedLocal = state.text !== state.hostText;
    if (focused && hasUnsyncedLocal && text !== state.text) {
      scheduleEditPostNow();
      setStatus('', '已保留本地未保存编辑');
      return;
    }
    var old = state.text;
    var prefix = 0;
    var minLen = Math.min(old.length, text.length);
    while (prefix < minLen && old.charAt(prefix) === text.charAt(prefix)) prefix++;
    var suffix = 0;
    while (suffix < minLen - prefix && old.charAt(old.length - 1 - suffix) === text.charAt(text.length - 1 - suffix)) suffix++;
    var cursor = editorEl.selectionStart;
    var delta = text.length - old.length;
    if (cursor >= old.length - suffix) cursor += delta;
    else if (cursor > prefix) cursor = prefix + Math.max(0, cursor - prefix - (old.length - suffix - prefix));
    editorEl.value = text;
    state.text = text;
    state.hostText = text;
    if (cursor >= 0 && cursor <= text.length) editorEl.selectionStart = editorEl.selectionEnd = cursor;
    updateGutter();
    updateHighlight();
    scheduleRender();
  }

  // ---------- 编辑回传宿主（防抖 200ms；seq 单调递增供宿主丢弃过期消息） ----------

  function scheduleEditPost() {
    if (state.editTimer) clearTimeout(state.editTimer);
    state.editTimer = setTimeout(flushEdit, 200);
  }

  /** 立即回传（外部 setText 冲突时保本地输入） */
  function scheduleEditPostNow() {
    if (state.editTimer) clearTimeout(state.editTimer);
    state.editTimer = null;
    flushEdit();
  }

  function flushEdit() {
    if (state.editTimer) { clearTimeout(state.editTimer); state.editTimer = null; }
    if (state.text === state.hostText) return; // 无新改动：不再回传（避免回环）
    state.editSeq += 1;
    state.hostText = state.text;
    postToHost({ __mmdEditor: true, type: 'edit', text: state.text, seq: state.editSeq });
  }

  // ---------- 实时渲染（输入防抖 400ms；错误保留上次有效 SVG；不闪「渲染中」） ----------

  function scheduleRender(delay) {
    if (state.renderTimer) clearTimeout(state.renderTimer);
    state.renderTimer = setTimeout(function () {
      state.renderTimer = null;
      renderNow();
    }, delay === undefined ? RENDER_DEBOUNCE_MS : delay);
  }

  function setStatus(kind, message) {
    syntaxStatus.className = 'status' + (kind ? ' ' + kind : '');
    syntaxStatus.textContent = message;
  }

  /** 清理 Mermaid 渲染过程在 body 上遗留的临时 dmmd-svg-* 容器节点 */
  function cleanupMermaidTempDom() {
    var leftovers = document.querySelectorAll('[id^="dmmd-svg-"]');
    for (var i = 0; i < leftovers.length; i++) {
      var node = leftovers[i];
      if (node.parentNode) node.parentNode.removeChild(node);
    }
  }

  /** 平滑替换预览 SVG：模板解析后一次性换入（无中间空白帧），保留缩放平移变换 */
  function swapSvg(svgMarkup) {
    var tpl = document.createElement('template');
    tpl.innerHTML = svgMarkup;
    var parsed = tpl.content.firstChild ? tpl.content.childNodes : [];
    var frag = document.createDocumentFragment();
    for (var i = 0; i < parsed.length; i++) frag.appendChild(parsed[i].cloneNode(true));
    svgHost.replaceChildren(frag);
  }

  function renderNow() {
    var rawTrimmed = state.text.trim();
    if (!rawTrimmed) {
      state.lastValidSvg = '';
      svgHost.replaceChildren();
      errorPill.className = '';
      errorPill.textContent = '';
      document.getElementById('export-svg').disabled = true;
      setStatus('', '等待输入…');
      return;
    }
    var source = sanitizeForMermaidRender(state.text);
    if (!source) {
      state.lastValidSvg = '';
      svgHost.replaceChildren();
      errorPill.className = '';
      errorPill.textContent = '';
      document.getElementById('export-svg').disabled = true;
      setStatus('', '等待输入…');
      return;
    }
    var mermaidApi = (typeof mermaid !== 'undefined') ? mermaid : null;
    if (!mermaidApi) {
      showError('mermaid 运行时未加载（请检查扩展 media/mermaid/mermaid.min.js）');
      return;
    }
    var seq = ++state.renderSeq;
    // 打字期间不闪「渲染中…」：仅在没有可展示内容（首次加载）时提示
    if (!state.lastValidSvg) renderingPill.className = 'show';
    try {
      mermaidApi.initialize({ startOnLoad: false, securityLevel: 'loose', theme: state.theme });
    } catch (e) { /* initialize 容错 */ }
    Promise.resolve()
      .then(function () { return mermaidApi.parse(source, { suppressErrors: true }); })
      .then(function (check) {
        if (check === undefined || check === false) throw new Error('Mermaid 语法无法解析');
        return mermaidApi.render('mmd-svg-' + seq, source);
      })
      .then(function (result) {
        cleanupMermaidTempDom();
        if (seq !== state.renderSeq) return;
        renderingPill.className = '';
        state.lastValidSvg = result.svg;
        state.lastRenderedText = state.text;
        swapSvg(result.svg);
        errorPill.className = '';
        errorPill.textContent = '';
        document.getElementById('export-svg').disabled = false;
        setStatus('ok', '语法 OK');
      })
      .catch(function (err) {
        cleanupMermaidTempDom();
        if (seq !== state.renderSeq) return;
        renderingPill.className = '';
        var message = (err && err.message) ? err.message : String(err);
        showError(message);
      });
  }

  function showError(message) {
    errorPill.textContent = '语法错误（保留上次有效渲染）\\n' + message;
    errorPill.className = 'show';
    setStatus('err', '语法错误');
  }

  // ---------- 迅捷编辑模式（图形画布）：仅 mindmap / unimap 开放 ----------

  var MINDMAP_HEADERS = ('mindmap unimap').split(' ');
  /** 图头关键字按长度降序匹配（stateDiagram-v2 先于 stateDiagram 命中） */
  var DIAGRAM_HEADER_LIST = [
    'stateDiagram-v2', 'sequenceDiagram', 'architecture-beta', 'requirementDiagram',
    'classDiagram', 'erDiagram', 'stateDiagram', 'gitGraph', 'quadrantChart',
    'xychart-beta', 'sankey-beta', 'block-beta', 'packet-beta', 'ishikawa-beta',
    'treemap-beta', 'radar-beta', 'C4Context', 'C4Container', 'C4Component',
    'C4Dynamic', 'C4Deployment', 'flowchart', 'mindmap', 'unimap', 'timeline',
    'journey', 'gantt', 'kanban', 'graph', 'pie', 'class', 'state'
  ].sort(function (a, b) { return b.length - a.length; });
  var DIAGRAM_HEADER_RE = new RegExp('^(' + DIAGRAM_HEADER_LIST.join('|') + ')\\\\b');

  /** 跳过 YAML frontmatter（--- ... --- / ...）、空行与 %% 整行注释，返回图头行及正文起始索引 */
  function stripFrontmatterInfo(text) {
    var normalized = String(text || '').replace(/^\\uFEFF/, '').replace(/\\r\\n?/g, '\\n');
    var lines = normalized.split('\\n');
    var i = 0;
    while (i < lines.length) {
      var t = lines[i].trim();
      if (!t || t.indexOf('%%') === 0) { i += 1; continue; }
      if (t === '---') {
        var j = i + 1;
        while (j < lines.length && lines[j].trim() !== '---' && lines[j].trim() !== '...') j += 1;
        if (j >= lines.length) return { bodyStart: lines.length, headerLine: null, lines: lines };
        i = j + 1;
        continue;
      }
      return { bodyStart: i, headerLine: t, lines: lines };
    }
    return { bodyStart: lines.length, headerLine: null, lines: lines };
  }

  /** 剥离单行中的 Unimap ::directive(...) / ::collapsed 尾注（跳过引号字面量，保留官方 :::class） */
  function stripUnimapDirectivesFromLine(line) {
    var out = '';
    var inQuote = false;
    var i = 0;
    while (i < line.length) {
      var ch = line.charAt(i);
      if (inQuote) {
        out += ch;
        if (ch === '\\\\' && i + 1 < line.length) {
          out += line.charAt(i + 1);
          i += 2;
          continue;
        }
        if (ch === '"') inQuote = false;
        i += 1;
        continue;
      }
      if (ch === '"') {
        inQuote = true;
        out += ch;
        i += 1;
        continue;
      }
      if (ch === ':' && line.charAt(i + 1) === ':' && line.charAt(i + 2) === ':') {
        out += ':::';
        i += 3;
        continue;
      }
      if (ch === ':' && line.charAt(i + 1) === ':' && /[a-zA-Z]/.test(line.charAt(i + 2))) {
        var j = i + 2;
        while (j < line.length && /[\\w-]/.test(line.charAt(j))) j += 1;
        if (line.charAt(j) === '(') {
          var depth = 0;
          var pInQuote = false;
          while (j < line.length) {
            var pc = line.charAt(j);
            if (pInQuote) {
              if (pc === '\\\\') { j += 2; continue; }
              if (pc === '"') pInQuote = false;
              j += 1;
              continue;
            }
            if (pc === '"') { pInQuote = true; j += 1; continue; }
            if (pc === '(') { depth += 1; j += 1; continue; }
            if (pc === ')') {
              depth -= 1;
              j += 1;
              if (depth === 0) break;
              continue;
            }
            j += 1;
          }
        }
        i = j;
        continue;
      }
      out += ch;
      i += 1;
    }
    return out.replace(/[ \\t]+$/, '');
  }

  /** 检测当前源码的 Mermaid 图类型头（跳过 YAML frontmatter、空行与 %% 整行注释）；未识别返回 null */
  function detectDiagramKind(text) {
    var info = stripFrontmatterInfo(text);
    if (!info.headerLine) return null;
    var m = DIAGRAM_HEADER_RE.exec(info.headerLine);
    if (!m) return null;
    var header = m[1];
    for (var k = 0; k < MINDMAP_HEADERS.length; k++) {
      if (header === MINDMAP_HEADERS[k]) return 'mindmap';
    }
    return header;
  }

  /** 渲染前清洗：剥离 YAML frontmatter 与 mindmap 中的 Unimap ::directive(...) 尾注，并将 unimap 头映射为 mindmap */
  function sanitizeForMermaidRender(text) {
    var info = stripFrontmatterInfo(text);
    if (!info.headerLine) return String(text || '').trim();
    var kind = detectDiagramKind(text);
    var bodyLines = info.lines.slice(info.bodyStart);
    if (kind !== 'mindmap') {
      return bodyLines.join('\\n').trim();
    }
    var cleaned = [];
    for (var idx = 0; idx < bodyLines.length; idx++) {
      var raw = bodyLines[idx];
      if (idx === 0) {
        cleaned.push(raw.replace(/^([ \\t]*)unimap\\b/, '$1mindmap'));
        continue;
      }
      var trimmed = raw.trim();
      if (!trimmed) { cleaned.push(''); continue; }
      if (trimmed.indexOf('%%') === 0 || /^::icon\\s*\\(/.test(trimmed)) {
        cleaned.push(raw);
        continue;
      }
      var stripped = stripUnimapDirectivesFromLine(raw);
      if (!stripped.trim()) continue;
      cleaned.push(stripped);
    }
    return cleaned.join('\\n').trim();
  }

  // ---------- 平移 / 缩放（固定关于视口中心等比缩放，绝不随鼠标位置漂移） ----------

  function applyTransform() {
    svgHost.style.transform = 'translate(' + state.panX + 'px, ' + state.panY + 'px) scale(' + state.zoom + ')';
    zoomPct.textContent = Math.round(state.zoom * 100) + '%';
  }

  function setZoom(next) {
    next = Math.min(4, Math.max(0.15, Math.round(next * 100) / 100));
    var cx = previewPane.clientWidth / 2;
    var cy = previewPane.clientHeight / 2;
    var ratio = next / state.zoom;
    state.panX = cx - (cx - state.panX) * ratio;
    state.panY = cy - (cy - state.panY) * ratio;
    state.zoom = next;
    applyTransform();
  }

  document.getElementById('zoom-in').addEventListener('click', function () { setZoom(state.zoom + 0.1); });
  document.getElementById('zoom-out').addEventListener('click', function () { setZoom(state.zoom - 0.1); });
  document.getElementById('zoom-reset').addEventListener('click', function () {
    state.zoom = 1; state.panX = 0; state.panY = 0; applyTransform();
  });
  document.getElementById('zoom-fit').addEventListener('click', function () {
    var svg = svgHost.querySelector('svg');
    if (!svg) return;
    var vb = svg.viewBox && svg.viewBox.baseVal;
    var w = (vb && vb.width) ? vb.width : (svg.clientWidth || 800);
    var h = (vb && vb.height) ? vb.height : (svg.clientHeight || 600);
    var fit = Math.min((previewPane.clientWidth - 48) / w, (previewPane.clientHeight - 48) / h, 3);
    state.zoom = Math.max(0.15, Math.round(fit * 100) / 100);
    state.panX = 0; state.panY = 0;
    applyTransform();
  });

  previewPane.addEventListener('wheel', function (event) {
    event.preventDefault();
    var delta = event.deltaY > 0 ? -0.1 : 0.1;
    setZoom(state.zoom + delta);
  }, { passive: false });

  var panning = false;
  var panStart = { x: 0, y: 0, panX: 0, panY: 0 };
  previewPane.addEventListener('mousedown', function (event) {
    if (event.button !== 0) return;
    panning = true;
    panStart = { x: event.clientX, y: event.clientY, panX: state.panX, panY: state.panY };
  });
  window.addEventListener('mousemove', function (event) {
    if (!panning) return;
    state.panX = panStart.panX + (event.clientX - panStart.x);
    state.panY = panStart.panY + (event.clientY - panStart.y);
    applyTransform();
  });
  window.addEventListener('mouseup', function () { panning = false; });

  // ---------- 分栏拖拽 ----------

  var divider = document.getElementById('divider');
  var sourcePane = document.getElementById('source-pane');
  var resizing = false;
  divider.addEventListener('mousedown', function (event) {
    event.preventDefault();
    resizing = true;
  });
  window.addEventListener('mousemove', function (event) {
    if (!resizing) return;
    var body = document.getElementById('body').getBoundingClientRect();
    var pct = ((event.clientX - body.left) / body.width) * 100;
    pct = Math.min(75, Math.max(15, pct));
    sourcePane.style.width = pct + '%';
  });
  window.addEventListener('mouseup', function () { resizing = false; });

  // ---------- 工具栏动作 ----------

  themeSelect.addEventListener('change', function () {
    state.theme = themeSelect.value;
    renderNow();
  });

  templateSelect.addEventListener('change', function () {
    var kind = templateSelect.value;
    templateSelect.value = '';
    if (!kind) return;
    for (var i = 0; i < templates.length; i++) {
      if (templates[i].kind === kind) {
        editorEl.value = templates[i].starterDsl;
        onTextChanged(false);
        flushEdit();
        return;
      }
    }
  });

  document.getElementById('copy-source').addEventListener('click', function () {
    var done = function () { setStatus('ok', '已复制源码'); };
    var fail = function () {
      editorEl.select();
      try { document.execCommand('copy'); done(); } catch (e) { setStatus('err', '复制失败'); }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(state.text).then(done, fail);
    } else { fail(); }
  });

  document.getElementById('export-svg').addEventListener('click', function () {
    if (!state.lastValidSvg) return;
    flushEdit();
    postToHost({ __mmdEditor: true, type: 'exportSvg', svg: state.lastValidSvg });
  });

  document.getElementById('open-as-text').addEventListener('click', function () {
    flushEdit();
    postToHost({ __mmdEditor: true, type: 'openAsPlainText', text: state.text, seq: state.editSeq });
  });

  // ---------- 初始化 ----------

  var initialText = '';
  try { initialText = (JSON.parse(document.getElementById('__mmdInitialText').textContent) || {}).text || ''; } catch (e) { initialText = ''; }
  editorEl.value = initialText;
  state.text = initialText;
  state.hostText = initialText;
  updateGutter();
  updateHighlight();
  applyTransform();
  renderNow();
  postToHost({ __mmdEditor: true, type: 'ready' });

  // 无头测试钩子（不影响生产行为）
  window.__mmd = {
    getText: function () { return state.text; },
    setText: function (text) { editorEl.value = text; onTextChanged(false); },
    applyExternalText: applyExternalText,
    renderNow: renderNow,
    highlightMermaid: highlightMermaid,
    highlightHtml: function () { return highlightingCodeEl.innerHTML; },
    hasSvg: function () { return !!svgHost.querySelector('svg'); },
    detectDiagramKind: detectDiagramKind,
    sanitizeForMermaidRender: sanitizeForMermaidRender,
    flushEdit: flushEdit,
    state: state
  };
})();
</script>
</body>
</html>`
}

export { DEFAULT_TEMPLATES as MERMAID_EDITOR_DEFAULT_TEMPLATES }
