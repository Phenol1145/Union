/**
 * Union Icon Visual Guidance Standard — Shared Monochrome 16x16 SVG Icon Dictionary.
 *
 * Single-style monochrome Codicon-weight iconography (`viewBox="0 0 16 16"`, `fill="currentColor"`).
 * Zero colored Unicode emojis. Safe for both static HTML templates (`svgIcon`) and
 * DOM-only Webview rendering (`ICON_PATHS` + `document.createElementNS`).
 */

export type IconName =
    // Domains & Spaces
    | 'layers'
    | 'filter'
    | 'database'
    | 'library'
    | 'briefcase'
    | 'package'
    // Views & Forms
    | 'table'
    | 'grid'
    | 'masonry'
    | 'list'
    | 'board'
    | 'quote'
    // Actions
    | 'folder'
    | 'folder-add'
    | 'add'
    | 'save'
    | 'sync'
    | 'refresh'
    | 'copy'
    | 'open-file'
    | 'locate'
    | 'inspector'
    | 'lock'
    | 'edit'
    | 'trash'
    | 'close'
    | 'search'
    // File types
    | 'file'
    | 'file-pdf'
    | 'file-image'
    | 'file-code'
    | 'file-view'
    | 'file-table'
    | 'file-graph'
    | 'file-map'

export const ICON_PATHS: Readonly<Record<IconName, string>> = {
    // Domains & Spaces
    layers: 'M8 1.5L1.5 5 8 8.5 14.5 5 8 1.5zM8 3.2L11.8 5 8 6.8 4.2 5 8 3.2zM2.4 7.7L1.5 8.2 8 11.7l6.5-3.5-.9-.5L8 10.7 2.4 7.7zm0 3L1.5 11.2 8 14.7l6.5-3.5-.9-.5L8 13.7 2.4 10.7z',
    filter: 'M1.5 2.5h13l-.4.8L9.5 8.7v4.8l-3 1.3V8.7L1.9 3.3l-.4-.8zm2 1.2L7.7 8.4v4.7l.6-.3V8.4l4.2-4.7h-9z',
    database: 'M8 1.5C4.4 1.5 2 2.5 2 3.9v8.2c0 1.4 2.4 2.4 6 2.4s6-1 6-2.4V3.9c0-1.4-2.4-2.4-6-2.4zm0 1.2c2.9 0 4.8.7 4.8 1.2S10.9 5.1 8 5.1 3.2 4.4 3.2 3.9 5.1 2.7 8 2.7zm4.8 3.1v2.1c0 .5-1.9 1.2-4.8 1.2s-4.8-.7-4.8-1.2V5.8c1.1.6 2.8.9 4.8.9s3.7-.3 4.8-.9zm0 3.7v2.6c0 .5-1.9 1.2-4.8 1.2s-4.8-.7-4.8-1.2V9.5c1.1.6 2.8.9 4.8.9s3.7-.3 4.8-.9z',
    library: 'M2 2.5h2.5v11H2v-11zm1.2 1.2v8.6h.1V3.7h-.1zM5.8 2.5h2.5v11H5.8v-11zm1.2 1.2v8.6h.1V3.7H7zm2.7.1l2.4-.6 2.6 10.3-2.4.6L9.7 3.8zm1.4.9l1.9 7.8.1-.1-1.9-7.7h-.1z',
    briefcase: 'M6 2a1.5 1.5 0 0 0-1.5 1.5V4H2.5A1.5 1.5 0 0 0 1 5.5v7A1.5 1.5 0 0 0 2.5 14h11a1.5 1.5 0 0 0 1.5-1.5v-7A1.5 1.5 0 0 0 13.5 4h-2v-.5A1.5 1.5 0 0 0 10 2H6zm0 1.2h4c.17 0 .3.13.3.3V4H5.7v-.5c0-.17.13-.3.3-.3zM2.5 5.2h11c.17 0 .3.13.3.3v2.3H2.2V5.5c0-.17.13-.3.3-.3zm-.3 3.8h4.3v1h3V9h4.3v3.5c0 .17-.13.3-.3.3h-11a.3.3 0 0 1-.3-.3V9z',
    package: 'M8 1.3L1.8 4.4v7.2L8 14.7l6.2-3.1V4.4L8 1.3zm0 1.3l4.6 2.3L8 7.2 3.4 4.9 8 2.6zM3 6l4.4 2.2v5L3 11V6zm5.6 7.2v-5L13 6v5l-4.4 2.2z',

    // Views & Forms
    table: 'M2 2.5h12A1 1 0 0 1 15 3.5v9a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm.2 3.3v2.5h3.6V5.8H2.2zm4.8 0v2.5h2.5V5.8H7zm3.7 0v2.5h3.1V5.8h-3.1zm-8.5 3.7v2.8h3.6V9.5H2.2zm4.8 0v2.8h2.5V9.5H7zm3.7 0v2.8h3.1V9.5h-3.1z',
    grid: 'M2 2h5v5H2V2zm1.2 1.2v2.6h2.6V3.2H3.2zM9 2h5v5H9V2zm1.2 1.2v2.6h2.6V3.2h-2.6zM2 9h5v5H2V9zm1.2 1.2v2.6h2.6v-2.6H3.2zM9 9h5v5H9V9zm1.2 1.2v2.6h2.6v-2.6h-2.6z',
    masonry: 'M2 2h5v6.5H2V2zm1.2 1.2v4.1h2.6V3.2H3.2zM9 2h5v4H9V2zm1.2 1.2v1.6h2.6V3.2h-2.6zM2 10h5v4H2v-4zm1.2 1.2v1.6h2.6v-1.6H3.2zM9 7.5h5V14H9V7.5zm1.2 1.2v4.1h2.6V8.7h-2.6z',
    list: 'M2 3.2h1.6v1.6H2V3.2zm3 0h9v1.6H5V3.2zM2 7.2h1.6v1.6H2V7.2zm3 0h9v1.6H5V7.2zM2 11.2h1.6v1.6H2v-1.6zm3 0h9v1.6H5v-1.6z',
    board: 'M1.5 2.5h13a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm1.2 1.2v8.6h2.8V3.7H2.7zm4 0v6.2h2.6V3.7H6.7zm3.8 0v4.4h2.8V3.7h-2.8z',
    quote: 'M2.5 4A1.5 1.5 0 0 1 4 2.5h2A1.5 1.5 0 0 1 7.5 4v3.5c0 2.6-1.4 4.5-3.8 5.5l-.6-1.1c1.7-.7 2.8-1.9 3-3.4H4A1.5 1.5 0 0 1 2.5 7V4zm6 0A1.5 1.5 0 0 1 10 2.5h2A1.5 1.5 0 0 1 13.5 4v3.5c0 2.6-1.4 4.5-3.8 5.5l-.6-1.1c1.7-.7 2.8-1.9 3-3.4H10A1.5 1.5 0 0 1 8.5 7V4z',

    // Actions
    folder: 'M1.5 3A1.5 1.5 0 0 1 3 1.5h3.2l1.5 1.5H13A1.5 1.5 0 0 1 14.5 4.5v8A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5V3zm1.2 0v9.5c0 .17.13.3.3.3h10a.3.3 0 0 0 .3-.3v-8a.3.3 0 0 0-.3-.3H7.2L5.7 2.7H3a.3.3 0 0 0-.3.3z',
    'folder-add': 'M1.5 3A1.5 1.5 0 0 1 3 1.5h3.2l1.5 1.5H13A1.5 1.5 0 0 1 14.5 4.5v8A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5V3zm1.2 0v9.5c0 .17.13.3.3.3h10a.3.3 0 0 0 .3-.3v-8a.3.3 0 0 0-.3-.3H7.2L5.7 2.7H3a.3.3 0 0 0-.3.3zm4.7 3h1.2v2h2v1.2h-2v2H7.4v-2h-2V8h2V6z',
    add: 'M7.4 2.5h1.2v4.9h4.9v1.2H8.6v4.9H7.4V8.6H2.5V7.4h4.9V2.5z',
    save: 'M2.5 2h8.8l2.7 2.7V13a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm.7 1.2v9.6h9.6V5.2l-2-2H10v3.3H4.8V3.2H3.2zm2.8 0v2.1h2.8V3.2H6zm-1.2 6h6.4v3.6H4.8V9.2z',
    sync: 'M12.9 4.7A5.5 5.5 0 0 0 3.4 5.5H5v1.2H1.5V3.2h1.2v1.3A6.7 6.7 0 0 1 13.9 4l-1 .7zM3.1 11.3a5.5 5.5 0 0 0 9.5-.8H11V9.3h3.5v3.5h-1.2v-1.3A6.7 6.7 0 0 1 2.1 12l1-.7z',
    refresh: 'M13.5 8a5.5 5.5 0 1 1-1.3-3.6l-.9.8a4.3 4.3 0 1 0 1 2.8h1.2zM13.5 2v3.8H9.7V4.6h2.6V2h1.2z',
    copy: 'M4 2.5A1.5 1.5 0 0 1 5.5 1h6A1.5 1.5 0 0 1 13 2.5v8a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 4 10.5v-8zm1.5-.3a.3.3 0 0 0-.3.3v8c0 .17.13.3.3.3h6a.3.3 0 0 0 .3-.3v-8a.3.3 0 0 0-.3-.3h-6zM2.5 5H3v1.2h-.3v7.3c0 .17.13.3.3.3h6.3V15H3a1.5 1.5 0 0 1-1.5-1.5V6A1 1 0 0 1 2.5 5z',
    'open-file': 'M3 2h5.5v1.2H3.2v9.6h9.6V7.5H14V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm6.8 0H14v4.2h-1.2V4.1L7.9 9 7 8.1l4.9-4.9H9.8V2z',
    locate: 'M7.4 1.5h1.2v1.6a5 5 0 0 1 4.3 4.3h1.6v1.2h-1.6a5 5 0 0 1-4.3 4.3v1.6H7.4v-1.6a5 5 0 0 1-4.3-4.3H1.5V7.4h1.6a5 5 0 0 1 4.3-4.3V1.5zM8 4.3a3.7 3.7 0 1 0 0 7.4 3.7 3.7 0 0 0 0-7.4zm0 2a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4z',
    inspector: 'M2 2.5h12a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm.2 1.2v4.6h11.6V3.7H2.2zm0 5.8v2.8h11.6V9.5H2.2z',
    lock: 'M5 7V5a3 3 0 0 1 6 0v2h1a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h1zm1.2 0h3.6V5a1.8 1.8 0 0 0-3.6 0v2zm-2 1.2v4.6h7.6V8.2H4.2z',
    edit: 'M11.6 1.8l2.6 2.6-8.4 8.4-3.4.8.8-3.4 8.4-8.4zm0 1.7L4.4 10.7l-.4 1.5 1.5-.4 7.2-7.2-1.1-1.1z',
    trash: 'M6 1.8h4l.6 1.2H13v1.2H3V3h2.4L6 1.8zM4 5.2h8l-.7 8.3a1 1 0 0 1-1 .9H5.7a1 1 0 0 1-1-.9L4 5.2zm1.3 1.2l.5 6.8h4.4l.5-6.8H5.3z',
    close: 'M3.7 2.8L8 7.1l4.3-4.3.9.9L8.9 8l4.3 4.3-.9.9L8 8.9l-4.3 4.3-.9-.9L7.1 8 2.8 3.7l.9-.9z',
    search: 'M6.8 2a4.8 4.8 0 1 0 3 8.5l3.2 3.2.9-.9-3.2-3.2A4.8 4.8 0 0 0 6.8 2zm0 1.2a3.6 3.6 0 1 1 0 7.2 3.6 3.6 0 0 1 0-7.2z',

    // File types
    file: 'M3.5 1.5h6l3 3v9a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zm.2 1.2v10.6h7.6V5.2H8.8V2.7H3.7zm6.3.3v1h1l-1-1z',
    'file-pdf': 'M3.5 1.5h6l3 3v9a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zm.2 1.2v10.6h7.6V5.2H8.8V2.7H3.7zM5 8h6v1.2H5V8zm0 2.4h4.2v1.2H5v-1.2z',
    'file-image': 'M2 2.5h12a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm.2 1.2v8.6h11.6V3.7H2.2zM5.3 5.5a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4zM3.2 11l2.8-2.8 2 2 2.2-2.2 2.6 3H3.2z',
    'file-code': 'M3.5 1.5h6l3 3v9a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zm.2 1.2v10.6h7.6V5.2H8.8V2.7H3.7zm3 4.8L5 9.2l1.7 1.7-.8.8L3.4 9.2l2.5-2.5.8.8zm2.6 0l.8-.8 2.5 2.5-2.5 2.5-.8-.8L11 9.2 9.3 7.5z',
    'file-view': 'M2 2.5h12a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm.2 1.2v8.6h11.6V3.7H2.2zm2.1 1.6h7.4l-2.6 3v2.5H6.9V8.3l-2.6-3z',
    'file-table': 'M2 2.5h12a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm.2 3v2.2h3.4V5.5H2.2zm4.6 0v2.2h2.4V5.5H6.8zm3.6 0v2.2h3.4V5.5h-3.4zm-8.2 3.4v3.4h3.4V8.9H2.2zm4.6 0v3.4h2.4V8.9H6.8zm3.6 0v3.4h3.4V8.9h-3.4z',
    'file-graph': 'M4 2.5a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zm8 1.5a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zM6.5 10.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zM5.6 4.8l4.7.8-.2 1.1-4.7-.8.2-1.1zm-.8 1.1l1.7 4.4-1.1.4-1.7-4.4 1.1-.4zm6.1 1.3l-3.4 3.6-.9-.8 3.4-3.6.9.8z',
    'file-map': 'M2 2.5h4.2v3.2H2V2.5zm1.2 1.2v.8h1.8v-.8H3.2zM9.8 2.5H14v3.2H9.8V2.5zm1.2 1.2v.8h1.8v-.8H11zM9.8 10.3H14v3.2H9.8v-3.2zm1.2 1.2v.8h1.8v-.8H11zM6.2 3.7h3.6v1.2H6.2V3.7zm1.2 1.2h1.2v6.6h1.2v1.2H7.4V4.9z',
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
    const pathD = ICON_PATHS[name] || ICON_PATHS.file
    const extra = className ? escapeAttr(className.trim()) : ''
    const cls = extra
        ? (extra.split(/\s+/).includes('us-ico') ? extra : `us-ico ${extra}`)
        : 'us-ico'
    return `<svg class="${cls}" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="${pathD}"/></svg>`
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif', '.tiff', '.tif'])
const CODE_EXTS = new Set([
    '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rs', '.go', '.java',
    '.c', '.cpp', '.cc', '.h', '.hpp', '.cs', '.rb', '.php', '.sh', '.zsh', '.bash',
    '.json', '.yaml', '.yml', '.toml', '.xml', '.html', '.htm', '.css', '.scss', '.less',
    '.sql', '.ipynb', '.md', '.markdown', '.mdx',
])
const MAP_EXTS = new Set(['.um', '.olook', '.mmd', '.mermaid'])
const TABLE_EXTS = new Set(['.ustd', '.xlsx', '.xls', '.csv', '.tsv'])

function normalizeExt(rawExt?: string, rawName?: string): string {
    const cleaned = String(rawExt || '').trim().toLowerCase()
    if (cleaned) {
        return cleaned.startsWith('.') ? cleaned : `.${cleaned}`
    }
    const name = String(rawName || '').trim().toLowerCase()
    if (!name) return ''
    if (name.endsWith('.ubase.json')) return '.usv'
    const dot = name.lastIndexOf('.')
    if (dot <= 0 || dot === name.length - 1) return ''
    return name.slice(dot)
}

/**
 * Resolve a file/folder entry into a semantic monochrome IconName.
 */
export function resolveFileIconName(entry: { kind?: string; ext?: string; name?: string }): IconName {
    const kind = String(entry?.kind || '').trim().toLowerCase()
    if (kind === 'folder' || kind === 'dir' || kind === 'directory') {
        return 'folder'
    }
    if (kind === 'map') {
        return 'file-map'
    }

    const nameLower = String(entry?.name || '').trim().toLowerCase()
    if (nameLower.endsWith('.ubase.json')) {
        return 'file-view'
    }

    const ext = normalizeExt(entry?.ext, entry?.name)
    if (ext === '.usv') return 'file-view'
    if (ext === '.usgd') return 'file-graph'
    if (TABLE_EXTS.has(ext)) return 'file-table'
    if (MAP_EXTS.has(ext)) return 'file-map'
    if (ext === '.pdf') return 'file-pdf'
    if (IMAGE_EXTS.has(ext)) return 'file-image'
    if (CODE_EXTS.has(ext)) return 'file-code'
    return 'file'
}
