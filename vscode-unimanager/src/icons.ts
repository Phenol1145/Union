/**
 * Union Icon Visual Guidance Standard — UniManager Monochrome 16x16 SVG Icon Dictionary.
 *
 * Single-style monochrome Codicon-weight iconography (`viewBox="0 0 16 16"`, `fill="currentColor"`).
 * Zero colored Unicode emojis. Safe for both static HTML templates (`svgIcon`) and
 * DOM-only Webview rendering (`ICON_PATHS` + `document.createElementNS`).
 */

export type IconName =
    // Primary Tabs
    | 'board'
    | 'list'
    | 'cycle'
    | 'roadmap'
    // Actions
    | 'add'
    | 'folder-add'
    | 'folder-link'
    | 'file-code'
    | 'sync'
    | 'refresh'
    | 'package'
    | 'close'
    | 'folder'
    // Issue Types (12px compact tags)
    | 'type-epic'
    | 'type-story'
    | 'type-task'
    | 'type-bug'

export const ICON_PATHS: Readonly<Record<IconName, string>> = {
    // Primary Tabs
    board: 'M1.5 2.5h13a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm1.2 1.2v8.6h2.8V3.7H2.7zm4 0v6.2h2.6V3.7H6.7zm3.8 0v4.4h2.8V3.7h-2.8z',
    list: 'M2 3.2h1.6v1.6H2V3.2zm3 0h9v1.6H5V3.2zM2 7.2h1.6v1.6H2V7.2zm3 0h9v1.6H5V7.2zM2 11.2h1.6v1.6H2v-1.6zm3 0h9v1.6H5v-1.6z',
    cycle: 'M12.9 4.7A5.5 5.5 0 0 0 3.4 5.5H5v1.2H1.5V3.2h1.2v1.3A6.7 6.7 0 0 1 13.9 4l-1 .7zM3.1 11.3a5.5 5.5 0 0 0 9.5-.8H11V9.3h3.5v3.5h-1.2v-1.3A6.7 6.7 0 0 1 2.1 12l1-.7z',
    roadmap: 'M2 2.5h1.2v11H2v-11zm2.5 1.2h6.2v2.2H4.5V3.7zm2.4 3.5h6.8v2.2H6.9V7.2zm-1.2 3.5h5.6v2.2H5.7v-2.2z',

    // Actions
    add: 'M7.4 2.5h1.2v4.9h4.9v1.2H8.6v4.9H7.4V8.6H2.5V7.4h4.9V2.5z',
    'folder-add': 'M1.5 3A1.5 1.5 0 0 1 3 1.5h3.2l1.5 1.5H13A1.5 1.5 0 0 1 14.5 4.5v8A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5V3zm1.2 0v9.5c0 .17.13.3.3.3h10a.3.3 0 0 0 .3-.3v-8a.3.3 0 0 0-.3-.3H7.2L5.7 2.7H3a.3.3 0 0 0-.3.3zm4.7 3h1.2v2h2v1.2h-2v2H7.4v-2h-2V8h2V6z',
    'folder-link': 'M1.5 3A1.5 1.5 0 0 1 3 1.5h3.2l1.5 1.5H13A1.5 1.5 0 0 1 14.5 4.5V7h-1.2V4.5a.3.3 0 0 0-.3-.3H7.2L5.7 2.7H3a.3.3 0 0 0-.3.3v9.5c0 .17.13.3.3.3h4.5V14H3a1.5 1.5 0 0 1-1.5-1.5V3zm8.2 5.5h4.8v4.8h-1.2v-2.7l-3.4 3.4-.9-.9 3.4-3.4H9.7V8.5z',
    'file-code': 'M3.5 1.5h6l3 3v9a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zm.2 1.2v10.6h7.6V5.2H8.8V2.7H3.7zm3 4.8L5 9.2l1.7 1.7-.8.8L3.4 9.2l2.5-2.5.8.8zm2.6 0l.8-.8 2.5 2.5-2.5 2.5-.8-.8L11 9.2 9.3 7.5z',
    sync: 'M12.9 4.7A5.5 5.5 0 0 0 3.4 5.5H5v1.2H1.5V3.2h1.2v1.3A6.7 6.7 0 0 1 13.9 4l-1 .7zM3.1 11.3a5.5 5.5 0 0 0 9.5-.8H11V9.3h3.5v3.5h-1.2v-1.3A6.7 6.7 0 0 1 2.1 12l1-.7z',
    refresh: 'M13.5 8a5.5 5.5 0 1 1-1.3-3.6l-.9.8a4.3 4.3 0 1 0 1 2.8h1.2zM13.5 2v3.8H9.7V4.6h2.6V2h1.2z',
    package: 'M8 1.3L1.8 4.4v7.2L8 14.7l6.2-3.1V4.4L8 1.3zm0 1.3l4.6 2.3L8 7.2 3.4 4.9 8 2.6zM3 6l4.4 2.2v5L3 11V6zm5.6 7.2v-5L13 6v5l-4.4 2.2z',
    close: 'M3.7 2.8L8 7.1l4.3-4.3.9.9L8.9 8l4.3 4.3-.9.9L8 8.9l-4.3 4.3-.9-.9L7.1 8 2.8 3.7l.9-.9z',
    folder: 'M1.5 3A1.5 1.5 0 0 1 3 1.5h3.2l1.5 1.5H13A1.5 1.5 0 0 1 14.5 4.5v8A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5V3zm1.2 0v9.5c0 .17.13.3.3.3h10a.3.3 0 0 0 .3-.3v-8a.3.3 0 0 0-.3-.3H7.2L5.7 2.7H3a.3.3 0 0 0-.3.3z',

    // Issue Types
    'type-epic': 'M8.8 1.5L3.2 8.7h4.2l-.7 5.8 6.1-7.4H8.5l.3-5.6z',
    'type-story': 'M3.5 2A1.5 1.5 0 0 1 5 1.5h6A1.5 1.5 0 0 1 12.5 3v11.5L8 11.7l-4.5 2.8V2zm1.2.7v9.6L8 10.2l3.3 2.1V2.7H4.7z',
    'type-task': 'M2.5 2.5h11a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm.2 1.2v8.6h10.6V3.7H2.7zm4.3 6L4.6 7.4l.9-.9L7 8l3.6-3.5.9.9L7 9.7z',
    'type-bug': 'M6.2 2.2l1 1.2h1.6l1-1.2.9.8-.8 1c.7.4 1.3 1.1 1.5 2h2.1v1.2h-2v1.6h2V10h-2.1a4 4 0 0 1-1.2 2l1.3 1.2-.8.9-1.4-1.3a3.6 3.6 0 0 1-2.6 0l-1.4 1.3-.8-.9 1.3-1.2a4 4 0 0 1-1.2-2H2.5V8.8h2V7.2h-2V6h2.1c.2-.9.8-1.6 1.5-2l-.8-1 .9-.8zM6 6.2v3.6a2 2 0 1 0 4 0V6.2H6z',
}

function escapeAttr(raw: string): string {
    return String(raw || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/**
 * Render a monochrome 16x16 inline SVG icon string for static HTML templates.
 */
export function svgIcon(name: IconName, className?: string): string {
    const pathD = ICON_PATHS[name] || ICON_PATHS.board
    const extra = className ? escapeAttr(className.trim()) : ''
    const cls = extra
        ? (extra.split(/\s+/).includes('um-ico') ? extra : `um-ico ${extra}`)
        : 'um-ico'
    return `<svg class="${cls}" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="${pathD}"/></svg>`
}
