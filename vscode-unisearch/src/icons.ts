/**
 * Union Icon Visual Guidance Standard — UniSearch Monochrome 16x16 SVG Icon Dictionary.
 *
 * Single-style monochrome Codicon-weight iconography (`viewBox="0 0 16 16"`, `fill="currentColor"`).
 * Zero colored Unicode emojis. Safe for both static HTML templates (`svgIcon`) and
 * DOM-only Webview rendering (`ICON_PATHS`).
 */

export type IconName =
    // Navigation
    | 'arrow-left'
    | 'arrow-right'
    | 'refresh'
    | 'home'
    // Modes & Views
    | 'reader'
    | 'globe'
    | 'eye'
    | 'search'
    // Actions
    | 'link-add'
    | 'snapshot'
    | 'bookmark'
    | 'clip'
    | 'external'
    | 'stop'
    | 'add'
    | 'close'

export const ICON_PATHS: Readonly<Record<IconName, string>> = {
    // Navigation
    'arrow-left': 'M10.4 3.3L5.7 8l4.7 4.7-.9.9L3.9 8l5.6-5.6.9.9z',
    'arrow-right': 'M5.6 3.3L10.3 8l-4.7 4.7.9.9L12.1 8 6.5 2.4l-.9.9z',
    refresh: 'M13.5 8a5.5 5.5 0 1 1-1.3-3.6l-.9.8a4.3 4.3 0 1 0 1 2.8h1.2zM13.5 2v3.8H9.7V4.6h2.6V2h1.2z',
    home: 'M8 1.6L1.8 7.2l.8.9 1-.9V14h3.6v-3.8h1.6V14h3.6V7.2l1 .9.8-.9L8 1.6zm3.2 11.2H10V9H6v3.8H4.8V6.1L8 3.2l3.2 2.9v6.7z',

    // Modes & Views
    reader: 'M2.5 2.5h4.3c1 0 1.7.4 2.2 1 .5-.6 1.2-1 2.2-1h2.3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-2.5c-.8 0-1.5.3-2 .8l-.5.5-.5-.5c-.5-.5-1.2-.8-2-.8H2.5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm.2 1.2v8.6H6c.7 0 1.4.2 1.9.6V4.5c-.4-.5-1-.8-1.8-.8H2.7zm6.4 9.2c.5-.4 1.2-.6 1.9-.6h2.3V3.7h-2.1c-.8 0-1.4.3-2.1.8v8.4z',
    globe: 'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zm4.7 4h-2.1c-.3-1.1-.7-2-1.2-2.6a5.3 5.3 0 0 1 3.3 2.6zM8 2.7c.7.7 1.3 1.7 1.6 2.8H6.4C6.7 4.4 7.3 3.4 8 2.7zM2.7 8c0-.5.1-1 .2-1.4h2.2c-.1.5-.1 1-.1 1.4s0 .9.1 1.4H2.9C2.8 9 2.7 8.5 2.7 8zm.6 2.5h2.1c.3 1.1.7 2 1.2 2.6a5.3 5.3 0 0 1-3.3-2.6zm2.1-5H3.3a5.3 5.3 0 0 1 3.3-2.6c-.5.6-.9 1.5-1.2 2.6zM8 13.3c-.7-.7-1.3-1.7-1.6-2.8h3.2c-.3 1.1-.9 2.1-1.6 2.8zm1.8-3.9H6.2c-.1-.5-.1-.9-.1-1.4s0-.9.1-1.4h3.6c.1.5.1.9.1 1.4s0 .9-.1 1.4zm-.4 3.7c.5-.6.9-1.5 1.2-2.6h2.1a5.3 5.3 0 0 1-3.3 2.6zm1.5-3.7c.1-.5.1-.9.1-1.4s0-.9-.1-1.4h2.2c.1.4.2.9.2 1.4s-.1 1-.2 1.4h-2.2z',
    eye: 'M8 3.2C4.3 3.2 1.8 6.4 1.3 8c.5 1.6 3 4.8 6.7 4.8s6.2-3.2 6.7-4.8c-.5-1.6-3-4.8-6.7-4.8zm0 8.4C5.1 11.6 3.1 9.3 2.5 8 3.1 6.7 5.1 4.4 8 4.4s4.9 2.3 5.5 3.6c-.6 1.3-2.6 3.6-5.5 3.6zm0-6A2.4 2.4 0 1 0 8 10.4 2.4 2.4 0 0 0 8 5.6zm0 3.6a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4z',
    search: 'M6.8 2a4.8 4.8 0 1 0 3 8.5l3.2 3.2.9-.9-3.2-3.2A4.8 4.8 0 0 0 6.8 2zm0 1.2a3.6 3.6 0 1 1 0 7.2 3.6 3.6 0 0 1 0-7.2z',

    // Actions
    'link-add': 'M6.4 9.6a3 3 0 0 1 0-4.2l2.1-2.1a3 3 0 0 1 4.2 4.2l-1.2 1.2-.9-.9 1.2-1.2a1.8 1.8 0 1 0-2.5-2.5L7.2 6.2a1.8 1.8 0 0 0 0 2.5l-.8.9zm3.2-3.2a3 3 0 0 1 0 4.2l-2.1 2.1a3 3 0 0 1-4.2-4.2l1.2-1.2.9.9-1.2 1.2a1.8 1.8 0 1 0 2.5 2.5l2.1-2.1a1.8 1.8 0 0 0 0-2.5l.8-.9zm2.3 3.6h1.2v1.8h1.8V13h-1.8v1.8h-1.2V13h-1.8v-1.2h1.8V10z',
    snapshot: 'M2.5 2h8.8l2.7 2.7V13a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm.7 1.2v9.6h9.6V5.2l-2-2H10v3.3H4.8V3.2H3.2zm2.8 0v2.1h2.8V3.2H6zm-1.2 6h6.4v3.6H4.8V9.2z',
    bookmark: 'M3.5 2A1.5 1.5 0 0 1 5 1.5h6A1.5 1.5 0 0 1 12.5 3v11.5L8 11.7l-4.5 2.8V2zm1.2.7v9.6L8 10.2l3.3 2.1V2.7H4.7z',
    clip: 'M3.5 1.5h6l3 3v9a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zm.2 1.2v10.6h7.6V5.2H8.8V2.7H3.7zm3.7 4.2h1.2v1.8h1.8v1.2H8.6v1.8H7.4V9.9H5.6V8.7h1.8V6.9z',
    external: 'M3 2h5.5v1.2H3.2v9.6h9.6V7.5H14V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm6.8 0H14v4.2h-1.2V4.1L7.9 9 7 8.1l4.9-4.9H9.8V2z',
    stop: 'M3.5 3.5h9v9h-9v-9zm1.2 1.2v6.6h6.6V4.7H4.7z',
    add: 'M7.4 2.5h1.2v4.9h4.9v1.2H8.6v4.9H7.4V8.6H2.5V7.4h4.9V2.5z',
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
    const pathD = ICON_PATHS[name] || ICON_PATHS.globe
    const extra = className ? escapeAttr(className.trim()) : ''
    const cls = extra
        ? (extra.split(/\s+/).includes('usr-ico') ? extra : `usr-ico ${extra}`)
        : 'usr-ico'
    return `<svg class="${cls}" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="${pathD}"/></svg>`
}
