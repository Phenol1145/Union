/**
 * Union Icon Visual Guidance Standard — UniLab Monochrome 16x16 SVG Icon Dictionary.
 *
 * Single-style monochrome Codicon-weight iconography (`viewBox="0 0 16 16"`, `fill="currentColor"`).
 * Zero colored Unicode emojis. Safe for both static HTML templates (`svgIcon`) and
 * DOM-only Webview rendering (`ICON_PATHS` + `document.createElementNS`).
 */

export type IconName =
    // Primary Tabs & Domains
    | 'traces'
    | 'analytics'
    | 'notebook'
    | 'kernel'
    | 'beaker'
    // Actions
    | 'play'
    | 'add'
    | 'export'
    | 'save'
    | 'refresh'
    | 'reset'
    | 'clear'
    | 'filter'
    | 'inspect'
    | 'close'

export const ICON_PATHS: Readonly<Record<IconName, string>> = {
    // Primary Tabs & Domains
    traces: 'M1.5 8.6h2.6l1.8-4.8 2.4 7.4 1.9-4.1h1.3l.9 1.5h2.1V7.4h-1.4L12.1 5.9h-2.7L8.4 8.2 6 1.5 3.3 7.4H1.5v1.2z',
    analytics: 'M2 13.5h12v1.2H2v-1.2zm1-5.5h2.2v4.3H3V8zm3.9-3.5h2.2v7.8H6.9V4.5zm3.9-2.5H13v10.3h-2.2V2z',
    notebook: 'M3.5 1.5h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zm.2 1.2v10.6h1.5V2.7H3.7zm2.7 0v10.6h5.9V2.7H6.4zm1.2 2h3.5v1.2H7.6V4.7zm0 2.5h3.5v1.2H7.6V7.2z',
    kernel: 'M5 1.5h1.2v1.8h3.6V1.5H11v1.8h1a1 1 0 0 1 1 1v1h1.5v1.2H13v3h1.5v1.2H13v1a1 1 0 0 1-1 1h-1v1.8H9.8v-1.8H6.2v1.8H5v-1.8H4a1 1 0 0 1-1-1v-1H1.5V9.5H3v-3H1.5V5.3H3v-1a1 1 0 0 1 1-1h1V1.5zm-.8 3v7h7.6v-7H4.2zm1.8 1.8h4v3.4H6V6.3z',
    beaker: 'M5.5 1.8h5V3H9.8v3.1l3.3 5.7A1.5 1.5 0 0 1 11.8 14H4.2a1.5 1.5 0 0 1-1.3-2.2l3.3-5.7V3H5.5V1.8zm1.9 1.2v3.4L4 12.4c-.1.2 0 .4.2.4h7.6c.2 0 .3-.2.2-.4l-3.4-6V3H7.4z',

    // Actions
    play: 'M4 2.5l9.2 5.5L4 13.5v-11zm1.2 2.1v6.8L10.8 8 5.2 4.6z',
    add: 'M7.4 2.5h1.2v4.9h4.9v1.2H8.6v4.9H7.4V8.6H2.5V7.4h4.9V2.5z',
    export: 'M8 1.8l3.8 3.8-.9.9-2.3-2.3v6.3H7.4V4.2L5.1 6.5l-.9-.9L8 1.8zM2.5 10.5h1.2v2.3h8.6v-2.3h1.2v2.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-2.5z',
    save: 'M2.5 2h8.8l2.7 2.7V13a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm.7 1.2v9.6h9.6V5.2l-2-2H10v3.3H4.8V3.2H3.2zm2.8 0v2.1h2.8V3.2H6zm-1.2 6h6.4v3.6H4.8V9.2z',
    refresh: 'M13.5 8a5.5 5.5 0 1 1-1.3-3.6l-.9.8a4.3 4.3 0 1 0 1 2.8h1.2zM13.5 2v3.8H9.7V4.6h2.6V2h1.2z',
    reset: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9L10.3 5.7h3.7V2l-1.2 1.2A6.7 6.7 0 1 0 14.7 8h-1.2z',
    clear: 'M6 1.8h4l.6 1.2H13v1.2H3V3h2.4L6 1.8zM4 5.2h8l-.7 8.3a1 1 0 0 1-1 .9H5.7a1 1 0 0 1-1-.9L4 5.2zm1.3 1.2l.5 6.8h4.4l.5-6.8H5.3z',
    filter: 'M1.5 2.5h13l-.4.8L9.5 8.7v4.8l-3 1.3V8.7L1.9 3.3l-.4-.8zm2 1.2L7.7 8.4v4.7l.6-.3V8.4l4.2-4.7h-9z',
    inspect: 'M6.8 2a4.8 4.8 0 1 0 3 8.5l3.2 3.2.9-.9-3.2-3.2A4.8 4.8 0 0 0 6.8 2zm0 1.2a3.6 3.6 0 1 1 0 7.2 3.6 3.6 0 0 1 0-7.2z',
    close: 'M3.7 2.8L8 7.1l4.3-4.3.9.9L8.9 8l4.3 4.3-.9.9L8 8.9l-4.3 4.3-.9-.9L7.1 8 2.8 3.7l.9-.9z',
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
    const pathD = ICON_PATHS[name] || ICON_PATHS.beaker
    const extra = className ? escapeAttr(className.trim()) : ''
    const cls = extra
        ? (extra.split(/\s+/).includes('ul-ico') ? extra : `ul-ico ${extra}`)
        : 'ul-ico'
    return `<svg class="${cls}" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="${pathD}"/></svg>`
}
