import type { UmtConfigFile, UnionTypeSchema, UnionTypeSlot } from './volFs'

/**
 * UniMap 节点类型可视化编辑器 Webview HTML 与纯函数工具集（零 vscode 依赖，便于无头单测）
 *
 * 安全与 UI 规范：
 * - 每次渲染注入随机 nonce CSP：`default-src 'none'; style-src 'nonce-...' 'unsafe-inline'; script-src 'nonce-...';`
 * - 零内联 on* 事件属性，全部通过非内联脚本的事件委托 / addEventListener 绑定
 * - DOMContentLoaded 就绪保护，兼容同步/异步脚本执行时机
 * - 仅使用 --vscode-* 主题变量与 16x16 单色 inline SVG 图标，零彩色 Unicode Emoji
 */

export interface NodeTypesEditorHtmlOptions {
    nonce: string
    initialConfig: UmtConfigFile
    filePath?: string
    initialSelectedId?: string
}

function slugifyToken(raw: string, fallback: string, separator: '-' | '_'): string {
    const cleaned = String(raw ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, separator)
        .replace(new RegExp(`^${separator}+|${separator}+$`, 'g'), '')
    return cleaned || fallback
}

/** 根据类型名称派生在现有集合中唯一的 slug ID（如 concept -> concept-2） */
export function deriveUniqueTypeId(name: string, existingIds: Iterable<string>): string {
    const taken = new Set<string>()
    for (const id of existingIds) {
        const trimmed = String(id ?? '').trim()
        if (trimmed) taken.add(trimmed)
    }
    const base = slugifyToken(name, 'custom-type', '-')
    if (!taken.has(base)) return base
    let idx = 2
    while (taken.has(`${base}-${idx}`)) idx += 1
    return `${base}-${idx}`
}

/** 根据槽位名称派生在当前类型内唯一的 role 标识（如 definition -> definition_2） */
export function deriveUniqueSlotRole(label: string, existingRoles: Iterable<string>): string {
    const taken = new Set<string>()
    for (const role of existingRoles) {
        const trimmed = String(role ?? '').trim()
        if (trimmed) taken.add(trimmed)
    }
    const base = slugifyToken(label, 'slot', '_')
    if (!taken.has(base)) return base
    let idx = 2
    while (taken.has(`${base}_${idx}`)) idx += 1
    return `${base}_${idx}`
}

type CanonicalMultiplicity = '1' | '?' | '*' | '+'

function normalizeMultiplicity(raw: unknown): CanonicalMultiplicity {
    if (raw === '1' || raw === '?' || raw === '*' || raw === '+') {
        return raw
    }
    if (raw === 'one') return '1'
    if (raw === 'many') return '*'
    return '*'
}

function normalizeSlot(raw: unknown, usedRoles: Set<string>): UnionTypeSlot | null {
    if (!raw || typeof raw !== 'object') return null
    const rec = raw as Record<string, unknown>
    const rawLabel = typeof rec.label === 'string' ? rec.label.trim() : ''
    const rawRole = typeof rec.role === 'string' ? rec.role.trim() : ''
    if (!rawRole && !rawLabel) return null

    const role = rawRole && !usedRoles.has(rawRole)
        ? rawRole
        : deriveUniqueSlotRole(rawRole || rawLabel, usedRoles)
    usedRoles.add(role)

    const label = rawLabel || role
    const rawTarget = typeof rec.targetType === 'string' ? rec.targetType.trim() : ''
    const targetType = rawTarget || '*'
    const multiplicity = normalizeMultiplicity(rec.multiplicity)

    const slot: UnionTypeSlot = {
        role,
        label,
        targetType,
        multiplicity,
    }
    if (typeof rec.color === 'string' && rec.color.trim()) {
        slot.color = rec.color.trim()
    }
    if (typeof rec.ankiField === 'string' && rec.ankiField.trim()) {
        slot.ankiField = rec.ankiField.trim()
    }
    return slot
}

/** 归一化 .umt 配置对象：补齐 schema 版本、清洗字段并去重类型 ID / 槽位 role */
export function normalizeUmtConfig(raw: unknown): UmtConfigFile {
    const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const rawTypes = Array.isArray(rec.types) ? rec.types : []
    const usedIds = new Set<string>()
    const types: UnionTypeSchema[] = []

    for (const item of rawTypes) {
        if (!item || typeof item !== 'object') continue
        const t = item as Record<string, unknown>
        const rawName = typeof t.name === 'string' ? t.name.trim() : ''
        const rawId = typeof t.id === 'string' ? t.id.trim() : ''
        if (!rawId && !rawName) continue

        const id = rawId && !usedIds.has(rawId)
            ? rawId
            : deriveUniqueTypeId(rawId || rawName, usedIds)
        usedIds.add(id)

        const name = rawName || id
        const usedRoles = new Set<string>()
        const rawSlots = Array.isArray(t.slots) ? t.slots : []
        const slots: UnionTypeSlot[] = []
        for (const s of rawSlots) {
            const normalized = normalizeSlot(s, usedRoles)
            if (normalized) slots.push(normalized)
        }

        const schema: UnionTypeSchema = {
            id,
            name,
            slots,
        }
        if (typeof t.description === 'string' && t.description.trim()) {
            schema.description = t.description.trim()
        }
        if (typeof t.badgeColor === 'string' && t.badgeColor.trim()) {
            schema.badgeColor = t.badgeColor.trim()
        }
        if (typeof t.edgeStyle === 'string' && t.edgeStyle.trim()) {
            schema.edgeStyle = t.edgeStyle.trim()
        }
        if (t.builtin === true) {
            schema.builtin = true
        }
        types.push(schema)
    }

    const result: UmtConfigFile = {
        kind: 'unimap.types',
        version: 1,
        types,
    }
    if (typeof rec.updatedAt === 'string' && rec.updatedAt.trim()) {
        result.updatedAt = rec.updatedAt.trim()
    }
    return result
}

function escapeHtml(text: string): string {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

function safeJsonForScript(data: unknown): string {
    return JSON.stringify(data)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029')
}

const ICONS = {
    plus: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>',
    save: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 2.5h8.2L13.5 4.8V13a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5Z"/><path d="M5.5 2.5v3.5h5V2.5"/><path d="M5 13.5V9.5h6v4"/></svg>',
    download: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v7.5M5 7.5 8 10.5l3-3"/><path d="M3 12.5h10"/></svg>',
    upload: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 10.5V3M5 5.5 8 2.5l3 3"/><path d="M3 12.5h10"/></svg>',
    code: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9 3.5 7 12.5"/></svg>',
    trash: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M6.8 7v4M9.2 7v4"/></svg>',
    up: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10 8 6l4 4"/></svg>',
    down: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>',
    structure: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="4.5" height="3.5" rx="0.8"/><rect x="9.5" y="2" width="4.5" height="3.5" rx="0.8"/><rect x="9.5" y="10.5" width="4.5" height="3.5" rx="0.8"/><path d="M4.25 5.5V12.25H9.5M4.25 8.5h3V3.75h2.25"/></svg>',
}

/** 渲染 UniMap 节点类型可视化编辑器 Webview HTML */
export function renderNodeTypesEditorHtml(opts: NodeTypesEditorHtmlOptions): string {
    const nonce = escapeHtml(opts.nonce)
    const normalized = normalizeUmtConfig(opts.initialConfig)
    const filePath = (opts.filePath || 'UniMap/node-types.umt').trim()
    const initialState = {
        config: normalized,
        filePath,
        selectedId: opts.initialSelectedId && normalized.types.some(t => t.id === opts.initialSelectedId)
            ? opts.initialSelectedId
            : (normalized.types[0]?.id ?? ''),
        persistedIds: normalized.types.map(t => t.id),
    }

    const csp = `default-src 'none'; style-src 'nonce-${nonce}' 'unsafe-inline'; script-src 'nonce-${nonce}';`

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <title>UniMap 节点类型编辑器</title>
  <style nonce="${nonce}">
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size, 13px);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
    }
    .nte-app {
      display: flex;
      flex-direction: column;
      height: 100vh;
      width: 100%;
    }
    .nte-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 16px;
      border-bottom: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.25));
      background: var(--vscode-sideBar-background, var(--vscode-editor-background));
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .nte-brand {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .nte-brand-icon {
      display: inline-flex;
      color: var(--vscode-focusBorder, var(--vscode-foreground));
      flex-shrink: 0;
    }
    .nte-brand-text {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .nte-title {
      font-size: 13px;
      font-weight: 600;
      line-height: 1.3;
    }
    .nte-filepath {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      font-family: var(--vscode-editor-font-family, monospace);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .nte-toolbar-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .nte-status {
      font-size: 11px;
      padding: 3px 8px;
      border-radius: 10px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      max-width: 280px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .nte-status[data-level="ok"] {
      background: var(--vscode-editorInfo-background, var(--vscode-badge-background));
      color: var(--vscode-charts-green, var(--vscode-foreground));
      border: 1px solid var(--vscode-charts-green, var(--vscode-panel-border));
    }
    .nte-status[data-level="error"] {
      background: var(--vscode-inputValidation-errorBackground, rgba(220, 38, 38, 0.15));
      color: var(--vscode-errorForeground, var(--vscode-foreground));
      border: 1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
    }
    .nte-status[data-level="dirty"] {
      background: var(--vscode-inputValidation-warningBackground, var(--vscode-badge-background));
      color: var(--vscode-foreground);
      border: 1px solid var(--vscode-inputValidation-warningBorder, var(--vscode-focusBorder));
    }
    .nte-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 26px;
      padding: 0 10px;
      font-family: inherit;
      font-size: 12px;
      border-radius: 3px;
      border: 1px solid var(--vscode-panel-border, transparent);
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      cursor: pointer;
      white-space: nowrap;
    }
    .nte-btn:hover:not(:disabled) {
      background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-secondaryBackground));
    }
    .nte-btn:focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 1px;
    }
    .nte-btn:disabled {
      opacity: 0.45;
      cursor: default;
    }
    .nte-btn-primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border-color: transparent;
      font-weight: 500;
    }
    .nte-btn-primary:hover:not(:disabled) {
      background: var(--vscode-button-hoverBackground);
    }
    .nte-btn-danger {
      background: transparent;
      color: var(--vscode-errorForeground);
      border-color: var(--vscode-errorForeground);
    }
    .nte-btn-danger:hover:not(:disabled) {
      background: var(--vscode-inputValidation-errorBackground, rgba(220, 38, 38, 0.12));
    }
    .nte-btn-icon {
      width: 24px;
      height: 24px;
      padding: 0;
      justify-content: center;
    }
    .nte-body {
      display: flex;
      flex: 1;
      min-height: 0;
    }
    .nte-sidebar {
      width: 248px;
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      border-right: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.25));
      background: var(--vscode-sideBar-background, var(--vscode-editor-background));
      min-height: 0;
    }
    .nte-sidebar-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 12px;
      border-bottom: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.2));
    }
    .nte-sidebar-title {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--vscode-descriptionForeground);
    }
    .nte-type-list {
      flex: 1;
      overflow-y: auto;
      padding: 6px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .nte-type-item {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 9px;
      border: 1px solid transparent;
      border-radius: 4px;
      background: transparent;
      color: var(--vscode-foreground);
      cursor: pointer;
      text-align: left;
      font-family: inherit;
    }
    .nte-type-item:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .nte-type-item.active {
      background: var(--vscode-list-activeSelectionBackground);
      color: var(--vscode-list-activeSelectionForeground);
      border-color: var(--vscode-focusBorder);
    }
    .nte-type-item-main {
      display: flex;
      flex-direction: column;
      min-width: 0;
      gap: 2px;
    }
    .nte-type-item-name {
      font-size: 13px;
      font-weight: 500;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .nte-type-item-id {
      font-size: 11px;
      opacity: 0.78;
      font-family: var(--vscode-editor-font-family, monospace);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .nte-badge {
      flex-shrink: 0;
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 9px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
    }
    .nte-main {
      flex: 1;
      min-width: 0;
      overflow-y: auto;
      padding: 18px 22px 32px;
    }
    .nte-empty {
      height: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      color: var(--vscode-descriptionForeground);
      text-align: center;
    }
    .nte-section {
      margin-bottom: 22px;
    }
    .nte-section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 10px;
    }
    .nte-section-title {
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--vscode-descriptionForeground);
    }
    .nte-form-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }
    .nte-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .nte-field-full {
      grid-column: 1 / -1;
    }
    .nte-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--vscode-foreground);
    }
    .nte-hint {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
    }
    .nte-input, .nte-select {
      width: 100%;
      height: 28px;
      padding: 4px 8px;
      font-family: inherit;
      font-size: 12px;
      color: var(--vscode-input-foreground);
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border, rgba(128, 128, 128, 0.35)));
      border-radius: 3px;
      outline: none;
    }
    .nte-input:focus, .nte-select:focus {
      border-color: var(--vscode-focusBorder);
    }
    .nte-input[readonly] {
      opacity: 0.72;
      cursor: default;
    }
    .nte-input-mono {
      font-family: var(--vscode-editor-font-family, monospace);
    }
    .nte-slots-table {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .nte-slots-header, .nte-slot-row {
      display: grid;
      grid-template-columns: minmax(100px, 1.1fr) minmax(100px, 1fr) minmax(120px, 1.1fr) 124px 86px;
      gap: 8px;
      align-items: center;
    }
    .nte-slots-header {
      padding: 0 6px 4px;
      font-size: 11px;
      font-weight: 600;
      color: var(--vscode-descriptionForeground);
      border-bottom: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.2));
    }
    .nte-slot-row {
      padding: 6px;
      border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.2));
      border-radius: 4px;
      background: var(--vscode-sideBar-background, transparent);
    }
    .nte-slot-ops {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 4px;
    }
    .nte-slots-empty {
      padding: 16px;
      text-align: center;
      font-size: 12px;
      color: var(--vscode-descriptionForeground);
      border: 1px dashed var(--vscode-panel-border, rgba(128, 128, 128, 0.3));
      border-radius: 4px;
    }
    .nte-danger-zone {
      padding-top: 14px;
      border-top: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.25));
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .nte-confirm-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      width: 100%;
      padding: 10px 12px;
      border-radius: 4px;
      background: var(--vscode-inputValidation-errorBackground, rgba(220, 38, 38, 0.12));
      border: 1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
      flex-wrap: wrap;
    }
    .nte-confirm-text {
      font-size: 12px;
      color: var(--vscode-foreground);
    }
    .nte-confirm-actions {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    @media (max-width: 720px) {
      .nte-sidebar { width: 190px; }
      .nte-form-grid { grid-template-columns: 1fr; }
      .nte-slots-header { display: none; }
      .nte-slot-row { grid-template-columns: 1fr 1fr; }
    }
  </style>
</head>
<body>
  <div class="nte-app">
    <header class="nte-toolbar">
      <div class="nte-brand">
        <span class="nte-brand-icon">${ICONS.structure}</span>
        <div class="nte-brand-text">
          <div class="nte-title">UniMap 节点类型编辑器</div>
          <div class="nte-filepath" id="nte-filepath">${escapeHtml(filePath)}</div>
        </div>
      </div>
      <div class="nte-toolbar-actions">
        <span class="nte-status" id="nte-status" data-level="info">已加载</span>
        <button type="button" class="nte-btn nte-btn-primary" id="btn-save">${ICONS.save}<span>保存并同步画布</span></button>
        <button type="button" class="nte-btn" id="btn-import">${ICONS.download}<span>从 UniDit 导入…</span></button>
        <button type="button" class="nte-btn" id="btn-extract">${ICONS.upload}<span>提取到 UniDit (.ud)</span></button>
        <button type="button" class="nte-btn" id="btn-open-source">${ICONS.code}<span>打开 .umt 源码</span></button>
      </div>
    </header>

    <div class="nte-body">
      <aside class="nte-sidebar">
        <div class="nte-sidebar-head">
          <span class="nte-sidebar-title" id="nte-type-count">节点类型 (0)</span>
          <button type="button" class="nte-btn" id="btn-new-type">${ICONS.plus}<span>新建类型</span></button>
        </div>
        <div class="nte-type-list" id="nte-type-list" role="listbox" aria-label="节点类型列表"></div>
      </aside>

      <main class="nte-main" id="nte-main"></main>
    </div>
  </div>

  <script id="nte-initial-state" type="application/json" nonce="${nonce}">${safeJsonForScript(initialState)}</script>
  <script nonce="${nonce}">
    (function () {
      const vscode = acquireVsCodeApi();

      const ICON_PLUS = ${JSON.stringify(ICONS.plus)};
      const ICON_TRASH = ${JSON.stringify(ICONS.trash)};
      const ICON_UP = ${JSON.stringify(ICONS.up)};
      const ICON_DOWN = ${JSON.stringify(ICONS.down)};

      let config = { kind: 'unimap.types', version: 1, types: [] };
      let filePath = 'UniMap/node-types.umt';
      let selectedId = '';
      let persistedIds = new Set();
      let dirty = false;
      let confirmingDeleteId = '';

      function slugify(raw, fallback, sep) {
        const cleaned = String(raw || '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, sep)
          .replace(new RegExp('^' + sep + '+|' + sep + '+$', 'g'), '');
        return cleaned || fallback;
      }

      function uniqueId(baseName) {
        const used = new Set(config.types.map(t => t.id));
        const base = slugify(baseName, 'custom-type', '-');
        if (!used.has(base)) return base;
        let n = 2;
        while (used.has(base + '-' + n)) n += 1;
        return base + '-' + n;
      }

      function uniqueRole(typeObj, baseLabel) {
        const used = new Set((typeObj.slots || []).map(s => s.role));
        const base = slugify(baseLabel, 'slot', '_');
        if (!used.has(base)) return base;
        let n = 2;
        while (used.has(base + '_' + n)) n += 1;
        return base + '_' + n;
      }

      function getSelectedType() {
        return config.types.find(t => t.id === selectedId) || null;
      }

      function setStatus(level, message) {
        const el = document.getElementById('nte-status');
        if (!el) return;
        el.dataset.level = level;
        el.textContent = message;
        el.title = message;
      }

      function markDirty() {
        dirty = true;
        setStatus('dirty', '有未保存修改');
      }

      function escapeText(str) {
        return String(str == null ? '' : str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      }

      function updateToolbarButtons() {
        const extractBtn = document.getElementById('btn-extract');
        if (extractBtn) {
          const current = getSelectedType();
          extractBtn.disabled = !current || !persistedIds.has(current.id) || dirty;
          extractBtn.title = !current
            ? '请先选择一个节点类型'
            : (dirty || !persistedIds.has(current.id))
              ? '请先点击「保存并同步画布」后再提取到 UniDit'
              : '将当前选中类型提取并保存为 UniDit 标准型 (.ud)';
        }
      }

      function renderSidebar() {
        const listEl = document.getElementById('nte-type-list');
        const countEl = document.getElementById('nte-type-count');
        const pathEl = document.getElementById('nte-filepath');
        if (pathEl) pathEl.textContent = filePath;
        if (countEl) countEl.textContent = '节点类型 (' + config.types.length + ')';
        if (!listEl) return;

        if (config.types.length === 0) {
          listEl.innerHTML = '<div class="nte-slots-empty">暂无节点类型，点击上方「新建类型」开始定义</div>';
          return;
        }

        const parts = [];
        for (const t of config.types) {
          const isActive = t.id === selectedId;
          const slotCount = Array.isArray(t.slots) ? t.slots.length : 0;
          parts.push(
            '<button type="button" class="nte-type-item' + (isActive ? ' active' : '') + '" data-select-id="' + escapeText(t.id) + '" role="option" aria-selected="' + (isActive ? 'true' : 'false') + '">' +
              '<span class="nte-type-item-main">' +
                '<span class="nte-type-item-name">' + escapeText(t.name || t.id) + '</span>' +
                '<span class="nte-type-item-id">' + escapeText(t.id) + '</span>' +
              '</span>' +
              '<span class="nte-badge">' + slotCount + ' 槽位</span>' +
            '</button>'
          );
        }
        listEl.innerHTML = parts.join('');
      }

      function buildTargetOptionsHtml(currentTarget) {
        const selected = currentTarget || '*';
        const options = ['<option value="*"' + (selected === '*' ? ' selected' : '') + '>* (任意类型)</option>'];
        let matched = selected === '*';
        for (const t of config.types) {
          const isSel = selected === t.id;
          if (isSel) matched = true;
          options.push(
            '<option value="' + escapeText(t.id) + '"' + (isSel ? ' selected' : '') + '>' +
              escapeText(t.name || t.id) + ' (' + escapeText(t.id) + ')' +
            '</option>'
          );
        }
        if (!matched) {
          options.push('<option value="' + escapeText(selected) + '" selected>' + escapeText(selected) + '</option>');
        }
        return options.join('');
      }

      function normalizeMultiplicity(raw) {
        if (raw === '1' || raw === '?' || raw === '*' || raw === '+') return raw;
        if (raw === 'one') return '1';
        if (raw === 'many') return '*';
        return '*';
      }

      function renderEditor() {
        const mainEl = document.getElementById('nte-main');
        if (!mainEl) return;
        const current = getSelectedType();
        if (!current) {
          mainEl.innerHTML =
            '<div class="nte-empty">' +
              '<div>未选择任何节点类型</div>' +
              '<button type="button" class="nte-btn nte-btn-primary" data-action="create-type">' + ICON_PLUS + '<span>新建节点类型</span></button>' +
            '</div>';
          updateToolbarButtons();
          return;
        }

        const isPersisted = persistedIds.has(current.id);
        const slots = Array.isArray(current.slots) ? current.slots : [];
        let slotsHtml = '';
        if (slots.length === 0) {
          slotsHtml = '<div class="nte-slots-empty">当前类型尚无槽位。点击「添加槽位」定义边类型关系。</div>';
        } else {
          const rows = [
            '<div class="nte-slots-header">' +
              '<span>名称 (label)</span>' +
              '<span>角色 (role)</span>' +
              '<span>目标类型 (targetType)</span>' +
              '<span>基数</span>' +
              '<span style="text-align:right">操作</span>' +
            '</div>'
          ];
          slots.forEach((slot, idx) => {
            const mult = normalizeMultiplicity(slot.multiplicity);
            rows.push(
              '<div class="nte-slot-row" data-slot-index="' + idx + '">' +
                '<input type="text" class="nte-input" data-slot-field="label" data-slot-index="' + idx + '" value="' + escapeText(slot.label) + '" placeholder="槽位显示名称" />' +
                '<input type="text" class="nte-input nte-input-mono" data-slot-field="role" data-slot-index="' + idx + '" value="' + escapeText(slot.role) + '" placeholder="role_id" />' +
                '<select class="nte-select" data-slot-field="targetType" data-slot-index="' + idx + '">' + buildTargetOptionsHtml(slot.targetType) + '</select>' +
                '<select class="nte-select" data-slot-field="multiplicity" data-slot-index="' + idx + '">' +
                  '<option value="*"' + (mult === '*' ? ' selected' : '') + '>任意多值 (*)</option>' +
                  '<option value="1"' + (mult === '1' ? ' selected' : '') + '>必选单值 (1)</option>' +
                  '<option value="?"' + (mult === '?' ? ' selected' : '') + '>可选单值 (?)</option>' +
                  '<option value="+"' + (mult === '+' ? ' selected' : '') + '>至少一个 (+)</option>' +
                '</select>' +
                '<div class="nte-slot-ops">' +
                  '<button type="button" class="nte-btn nte-btn-icon" data-slot-op="up" data-slot-index="' + idx + '" title="上移槽位"' + (idx === 0 ? ' disabled' : '') + '>' + ICON_UP + '</button>' +
                  '<button type="button" class="nte-btn nte-btn-icon" data-slot-op="down" data-slot-index="' + idx + '" title="下移槽位"' + (idx === slots.length - 1 ? ' disabled' : '') + '>' + ICON_DOWN + '</button>' +
                  '<button type="button" class="nte-btn nte-btn-icon nte-btn-danger" data-slot-op="delete" data-slot-index="' + idx + '" title="删除槽位">' + ICON_TRASH + '</button>' +
                '</div>' +
              '</div>'
            );
          });
          slotsHtml = '<div class="nte-slots-table">' + rows.join('') + '</div>';
        }

        const deleteSectionHtml = confirmingDeleteId === current.id
          ? '<div class="nte-confirm-bar">' +
              '<span class="nte-confirm-text">确定删除类型「' + escapeText(current.name || current.id) + '」(' + escapeText(current.id) + ')？删除后点击「保存并同步画布」生效。</span>' +
              '<div class="nte-confirm-actions">' +
                '<button type="button" class="nte-btn" data-action="cancel-delete-type">取消</button>' +
                '<button type="button" class="nte-btn nte-btn-danger" data-action="confirm-delete-type">' + ICON_TRASH + '<span>确认删除</span></button>' +
              '</div>' +
            '</div>'
          : '<span class="nte-hint">删除类型仅从当前 .umt 目录移除，不影响导图已有节点文本内容。</span>' +
            '<button type="button" class="nte-btn nte-btn-danger" data-action="ask-delete-type">' + ICON_TRASH + '<span>删除此类型</span></button>';

        mainEl.innerHTML =
          '<section class="nte-section">' +
            '<div class="nte-section-head"><span class="nte-section-title">基本信息</span></div>' +
            '<div class="nte-form-grid">' +
              '<label class="nte-field">' +
                '<span class="nte-label">名称 (name)</span>' +
                '<input type="text" class="nte-input" id="field-name" value="' + escapeText(current.name) + '" placeholder="例如：概念 / 论文笔记" />' +
              '</label>' +
              '<label class="nte-field">' +
                '<span class="nte-label">类型 ID (id)</span>' +
                '<input type="text" class="nte-input nte-input-mono" id="field-id" value="' + escapeText(current.id) + '"' + (isPersisted ? ' readonly' : '') + ' placeholder="例如：concept" />' +
                '<span class="nte-hint">' + (isPersisted ? '已保存类型的 ID 已锁定，避免破坏已有导图引用' : '建议使用小写字母、数字和短横线 (slug)') + '</span>' +
              '</label>' +
              '<label class="nte-field nte-field-full">' +
                '<span class="nte-label">描述 (description)</span>' +
                '<input type="text" class="nte-input" id="field-desc" value="' + escapeText(current.description || '') + '" placeholder="简短说明该类型的结构与用途" />' +
              '</label>' +
            '</div>' +
          '</section>' +
          '<section class="nte-section">' +
            '<div class="nte-section-head">' +
              '<span class="nte-section-title">槽位列表 (Slots · ' + slots.length + ')</span>' +
              '<button type="button" class="nte-btn" data-action="add-slot">' + ICON_PLUS + '<span>添加槽位</span></button>' +
            '</div>' +
            slotsHtml +
          '</section>' +
          '<section class="nte-danger-zone">' + deleteSectionHtml + '</section>';

        updateToolbarButtons();
      }

      function renderAll() {
        renderSidebar();
        renderEditor();
      }

      function createNewType() {
        const id = uniqueId('new-type');
        const nextType = {
          id,
          name: '新节点类型',
          description: '',
          slots: [
            { role: 'detail', label: '详情', targetType: '*', multiplicity: '*' }
          ],
        };
        config.types.push(nextType);
        selectedId = id;
        confirmingDeleteId = '';
        markDirty();
        renderAll();
        const nameInput = document.getElementById('field-name');
        if (nameInput) {
          nameInput.focus();
          nameInput.select();
        }
      }

      function saveConfig() {
        // 基本校验：非空且无重复 ID
        const seen = new Set();
        for (const t of config.types) {
          const cleanId = String(t.id || '').trim();
          const cleanName = String(t.name || '').trim();
          if (!cleanId) {
            selectedId = t.id;
            renderAll();
            setStatus('error', '存在空的类型 ID，请填写后再保存');
            return;
          }
          if (seen.has(cleanId)) {
            selectedId = t.id;
            renderAll();
            setStatus('error', '存在重复的类型 ID: ' + cleanId);
            return;
          }
          seen.add(cleanId);
          if (!cleanName) {
            t.name = cleanId;
          }
        }
        setStatus('info', '正在保存并同步画布…');
        vscode.postMessage({ type: 'save', config });
      }

      function bindEvents() {
        document.getElementById('btn-save')?.addEventListener('click', saveConfig);
        document.getElementById('btn-new-type')?.addEventListener('click', createNewType);
        document.getElementById('btn-import')?.addEventListener('click', () => {
          setStatus('info', '正在打开 UniDit 导入选择器…');
          vscode.postMessage({ type: 'import-unidit' });
        });
        document.getElementById('btn-extract')?.addEventListener('click', () => {
          const current = getSelectedType();
          if (!current) return;
          setStatus('info', '正在提取「' + (current.name || current.id) + '」到 UniDit…');
          vscode.postMessage({ type: 'extract-unidit', typeId: current.id });
        });
        document.getElementById('btn-open-source')?.addEventListener('click', () => {
          vscode.postMessage({ type: 'open-source' });
        });

        document.getElementById('nte-type-list')?.addEventListener('click', (ev) => {
          const btn = ev.target && ev.target.closest ? ev.target.closest('[data-select-id]') : null;
          if (!btn) return;
          const nextId = btn.getAttribute('data-select-id') || '';
          if (nextId && nextId !== selectedId) {
            selectedId = nextId;
            confirmingDeleteId = '';
            renderAll();
          }
        });

        const mainEl = document.getElementById('nte-main');
        mainEl?.addEventListener('input', (ev) => {
          const target = ev.target;
          if (!target) return;
          const current = getSelectedType();
          if (!current) return;

          if (target.id === 'field-name') {
            current.name = target.value;
            markDirty();
            renderSidebar();
            updateToolbarButtons();
            return;
          }
          if (target.id === 'field-id' && !persistedIds.has(current.id)) {
            const oldId = current.id;
            const nextId = target.value.trim();
            current.id = nextId;
            selectedId = nextId;
            // 同步更新其他槽位对旧 ID 的引用
            if (oldId && nextId && oldId !== nextId) {
              for (const t of config.types) {
                for (const s of (t.slots || [])) {
                  if (s.targetType === oldId) s.targetType = nextId;
                }
              }
            }
            markDirty();
            renderSidebar();
            updateToolbarButtons();
            return;
          }
          if (target.id === 'field-desc') {
            current.description = target.value;
            markDirty();
            return;
          }

          const slotField = target.getAttribute && target.getAttribute('data-slot-field');
          if (slotField) {
            const idx = Number(target.getAttribute('data-slot-index'));
            if (!Number.isInteger(idx) || !current.slots[idx]) return;
            current.slots[idx][slotField] = target.value;
            markDirty();
          }
        });

        mainEl?.addEventListener('change', (ev) => {
          const target = ev.target;
          if (!target) return;
          const current = getSelectedType();
          if (!current) return;
          const slotField = target.getAttribute && target.getAttribute('data-slot-field');
          if (slotField) {
            const idx = Number(target.getAttribute('data-slot-index'));
            if (!Number.isInteger(idx) || !current.slots[idx]) return;
            current.slots[idx][slotField] = target.value;
            markDirty();
          }
        });

        mainEl?.addEventListener('click', (ev) => {
          const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
          if (!btn) return;
          const action = btn.getAttribute('data-action');
          if (action === 'create-type') {
            createNewType();
            return;
          }
          const current = getSelectedType();
          if (!current) return;

          if (action === 'add-slot') {
            if (!Array.isArray(current.slots)) current.slots = [];
            const role = uniqueRole(current, 'slot');
            current.slots.push({
              role,
              label: '新槽位',
              targetType: '*',
              multiplicity: '*',
            });
            markDirty();
            renderAll();
            return;
          }
          if (action === 'ask-delete-type') {
            confirmingDeleteId = current.id;
            renderEditor();
            return;
          }
          if (action === 'cancel-delete-type') {
            confirmingDeleteId = '';
            renderEditor();
            return;
          }
          if (action === 'confirm-delete-type') {
            const idx = config.types.findIndex(t => t.id === current.id);
            if (idx >= 0) {
              config.types.splice(idx, 1);
              selectedId = config.types[Math.min(idx, config.types.length - 1)]?.id || '';
              confirmingDeleteId = '';
              markDirty();
              renderAll();
            }
            return;
          }

          const slotOp = btn.getAttribute('data-slot-op');
          if (slotOp) {
            const idx = Number(btn.getAttribute('data-slot-index'));
            if (!Number.isInteger(idx) || !current.slots[idx]) return;
            if (slotOp === 'up' && idx > 0) {
              const tmp = current.slots[idx - 1];
              current.slots[idx - 1] = current.slots[idx];
              current.slots[idx] = tmp;
              markDirty();
              renderEditor();
            } else if (slotOp === 'down' && idx < current.slots.length - 1) {
              const tmp = current.slots[idx + 1];
              current.slots[idx + 1] = current.slots[idx];
              current.slots[idx] = tmp;
              markDirty();
              renderEditor();
            } else if (slotOp === 'delete') {
              current.slots.splice(idx, 1);
              markDirty();
              renderAll();
            }
          }
        });

        window.addEventListener('keydown', (ev) => {
          if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
            ev.preventDefault();
            saveConfig();
          }
        });

        window.addEventListener('message', (ev) => {
          const msg = ev.data;
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'reload' && msg.config) {
            config = msg.config;
            if (typeof msg.filePath === 'string' && msg.filePath) {
              filePath = msg.filePath;
            }
            persistedIds = new Set((config.types || []).map(t => t.id));
            if (msg.selectId && config.types.some(t => t.id === msg.selectId)) {
              selectedId = msg.selectId;
            } else if (!config.types.some(t => t.id === selectedId)) {
              selectedId = config.types[0]?.id || '';
            }
            dirty = false;
            confirmingDeleteId = '';
            renderAll();
            setStatus('ok', msg.message || '已同步最新类型配置');
            return;
          }
          if (msg.type === 'status') {
            if (Array.isArray(msg.savedIds)) {
              persistedIds = new Set(msg.savedIds);
              dirty = false;
              renderAll();
            }
            setStatus(msg.level || 'info', msg.message || '');
          }
        });
      }

      function boot() {
        const stateEl = document.getElementById('nte-initial-state');
        if (stateEl && stateEl.textContent) {
          try {
            const parsed = JSON.parse(stateEl.textContent);
            if (parsed.config) config = parsed.config;
            if (typeof parsed.filePath === 'string') filePath = parsed.filePath;
            if (typeof parsed.selectedId === 'string') selectedId = parsed.selectedId;
            if (Array.isArray(parsed.persistedIds)) persistedIds = new Set(parsed.persistedIds);
          } catch {
            // 忽略损坏的初始状态
          }
        }
        bindEvents();
        renderAll();
        setStatus('info', '已加载 ' + config.types.length + ' 个类型');
      }

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
      } else {
        boot();
      }
    })();
  </script>
</body>
</html>`
}

export { createSharedEditor } from './sharedTypeEditorState'
export { renderSharedTypeEditorHtml } from './sharedTypeEditorView'
