import type {
    DesignBakeTarget,
    DesignBoardRecord,
    DesignShapeNode,
    DesignShapeType,
    W3CTokenLeaf,
    W3CTokenTree,
} from '@uni/gateway-client'

/** Escape HTML special characters for safe attribute/text interpolation. */
export function escapeHtml(raw: string): string {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/** Build strict Content-Security-Policy string for UniDesign webviews. */
export function buildWebviewCsp(cspSource: string, nonce: string): string {
    const safeSource = escapeHtml((cspSource || "'self'").trim())
    const safeNonce = escapeHtml(nonce)
    return `default-src 'none'; img-src ${safeSource} data:; style-src ${safeSource} 'unsafe-inline'; script-src 'nonce-${safeNonce}';`
}

/** Snap numeric coordinate/dimension to a grid step when enabled. */
export function snapValue(val: number, gridSize = 8, enabled = true): number {
    if (!Number.isFinite(val)) return 0
    if (!enabled || gridSize <= 1) return Math.round(val)
    return Math.round(val / gridSize) * gridSize
}

export function clamp(val: number, min: number, max: number): number {
    if (!Number.isFinite(val)) return min
    return Math.min(max, Math.max(min, val))
}

export interface FlattenedShapeEntry {
    node: DesignShapeNode
    depth: number
    parentId: string | null
}

/** Flatten hierarchical shape tree in paint order (top-level to nested). */
export function flattenShapeTree(
    nodes: readonly DesignShapeNode[] | undefined | null,
    depth = 0,
    parentId: string | null = null,
): FlattenedShapeEntry[] {
    if (!Array.isArray(nodes)) return []
    const out: FlattenedShapeEntry[] = []
    for (const node of nodes) {
        if (!node || typeof node !== 'object') continue
        out.push({ node, depth, parentId })
        if (Array.isArray(node.children) && node.children.length > 0) {
            out.push(...flattenShapeTree(node.children, depth + 1, node.id))
        }
    }
    return out
}

/** Find a shape node recursively by ID. */
export function findShapeNodeById(
    nodes: readonly DesignShapeNode[] | undefined | null,
    nodeId: string,
): DesignShapeNode | null {
    if (!Array.isArray(nodes) || !nodeId) return null
    for (const node of nodes) {
        if (node.id === nodeId) return node
        if (Array.isArray(node.children) && node.children.length > 0) {
            const hit = findShapeNodeById(node.children, nodeId)
            if (hit) return hit
        }
    }
    return null
}

/** Immutably patch a shape node by ID anywhere in the tree. */
export function updateShapeNodeById(
    nodes: readonly DesignShapeNode[],
    nodeId: string,
    patch: Partial<DesignShapeNode>,
): DesignShapeNode[] {
    return nodes.map((node) => {
        if (node.id === nodeId) {
            return { ...node, ...patch }
        }
        if (Array.isArray(node.children) && node.children.length > 0) {
            const nextChildren = updateShapeNodeById(node.children, nodeId, patch)
            if (nextChildren !== node.children) {
                return { ...node, children: nextChildren }
            }
        }
        return node
    })
}

/** Immutably delete a shape node by ID anywhere in the tree. */
export function deleteShapeNodeById(
    nodes: readonly DesignShapeNode[],
    nodeId: string,
): DesignShapeNode[] {
    const out: DesignShapeNode[] = []
    for (const node of nodes) {
        if (node.id === nodeId) continue
        if (Array.isArray(node.children) && node.children.length > 0) {
            out.push({
                ...node,
                children: deleteShapeNodeById(node.children, nodeId),
            })
        } else {
            out.push(node)
        }
    }
    return out
}

function cloneShapeWithFreshIds(node: DesignShapeNode, suffix: string, offset: number): DesignShapeNode {
    const cloned: DesignShapeNode = {
        ...node,
        id: `${node.id}-${suffix}`,
        name: `${node.name} Copy`,
        x: (node.x ?? 0) + offset,
        y: (node.y ?? 0) + offset,
        tokenBindings: node.tokenBindings ? { ...node.tokenBindings } : undefined,
        cssLayoutProps: node.cssLayoutProps ? { ...node.cssLayoutProps } : undefined,
        overrides: node.overrides ? { ...node.overrides } : undefined,
    }
    if (Array.isArray(node.children)) {
        cloned.children = node.children.map((ch, idx) => cloneShapeWithFreshIds(ch, `${suffix}-${idx + 1}`, 0))
    }
    return cloned
}

/** Immutably duplicate a shape node by ID with offset coordinates. */
export function duplicateShapeNodeById(
    nodes: readonly DesignShapeNode[],
    nodeId: string,
    offset = 16,
    suffix = Math.random().toString(36).slice(2, 6),
): { nodes: DesignShapeNode[]; duplicatedId: string | null } {
    let duplicatedId: string | null = null
    const out: DesignShapeNode[] = []
    for (const node of nodes) {
        if (node.id === nodeId) {
            const copy = cloneShapeWithFreshIds(node, suffix, offset)
            duplicatedId = copy.id
            out.push(node, copy)
            continue
        }
        if (Array.isArray(node.children) && node.children.length > 0) {
            const sub = duplicateShapeNodeById(node.children, nodeId, offset, suffix)
            if (sub.duplicatedId) duplicatedId = sub.duplicatedId
            out.push({ ...node, children: sub.nodes })
        } else {
            out.push(node)
        }
    }
    return { nodes: out, duplicatedId }
}

export type ReorderDirection = 'up' | 'down' | 'top' | 'bottom'

/** Reorder a shape node among its siblings. */
export function reorderShapeNodeById(
    nodes: readonly DesignShapeNode[],
    nodeId: string,
    direction: ReorderDirection,
): DesignShapeNode[] {
    const idx = nodes.findIndex((n) => n.id === nodeId)
    if (idx !== -1) {
        const copy = nodes.slice()
        const [item] = copy.splice(idx, 1)
        if (!item) return copy
        let targetIdx = idx
        if (direction === 'up') targetIdx = Math.max(0, idx - 1)
        else if (direction === 'down') targetIdx = Math.min(copy.length, idx + 1)
        else if (direction === 'top') targetIdx = 0
        else if (direction === 'bottom') targetIdx = copy.length
        copy.splice(targetIdx, 0, item)
        return copy
    }
    return nodes.map((node) => {
        if (Array.isArray(node.children) && node.children.length > 0) {
            return { ...node, children: reorderShapeNodeById(node.children, nodeId, direction) }
        }
        return node
    })
}

export interface CreateShapeOptions {
    id?: string
    name?: string
    x?: number
    y?: number
    width?: number
    height?: number
    materialPtrId?: string
    componentId?: string
}

/** Create a default DesignShapeNode for any supported shape type. */
export function createDefaultShapeNode(
    type: DesignShapeType,
    existingCount: number,
    opts: CreateShapeOptions = {},
): DesignShapeNode {
    const idx = existingCount + 1
    const id = opts.id || `shape-${type}-${Date.now().toString(36)}-${idx}`
    const x = opts.x ?? 40 + ((idx * 24) % 180)
    const y = opts.y ?? 40 + ((idx * 20) % 140)

    switch (type) {
        case 'frame':
            return {
                id,
                name: opts.name || `Frame ${idx}`,
                type: 'frame',
                x,
                y,
                width: opts.width ?? 240,
                height: opts.height ?? 160,
                fill: '#1e293b',
                stroke: '#475569',
                strokeWidth: 1,
                rx: 8,
                opacity: 1,
                visible: true,
                layoutMode: 'flex',
                cssLayoutProps: { flexDirection: 'row', gap: 12, padding: 16 },
                children: [],
            }
        case 'rect':
            return {
                id,
                name: opts.name || `Rect ${idx}`,
                type: 'rect',
                x,
                y,
                width: opts.width ?? 140,
                height: opts.height ?? 90,
                fill: '#3b82f6',
                stroke: '#1d4ed8',
                strokeWidth: 1,
                rx: 6,
                opacity: 1,
                visible: true,
            }
        case 'ellipse':
            return {
                id,
                name: opts.name || `Ellipse ${idx}`,
                type: 'ellipse',
                x,
                y,
                width: opts.width ?? 100,
                height: opts.height ?? 100,
                fill: '#10b981',
                stroke: '#047857',
                strokeWidth: 1,
                opacity: 1,
                visible: true,
            }
        case 'text':
            return {
                id,
                name: opts.name || `Text ${idx}`,
                type: 'text',
                x,
                y,
                width: opts.width ?? 180,
                height: opts.height ?? 36,
                text: 'Heading Text',
                fontSize: 20,
                fontFamily: 'Inter, system-ui, sans-serif',
                fontWeight: '600',
                fill: '#f8fafc',
                opacity: 1,
                visible: true,
            }
        case 'path':
            return {
                id,
                name: opts.name || `Path ${idx}`,
                type: 'path',
                x,
                y,
                width: opts.width ?? 120,
                height: opts.height ?? 80,
                pathData: 'M 10 60 Q 60 10 110 60 T 120 20',
                fill: 'none',
                stroke: '#f59e0b',
                strokeWidth: 2,
                opacity: 1,
                visible: true,
            }
        case 'line':
            return {
                id,
                name: opts.name || `Line ${idx}`,
                type: 'line',
                x,
                y,
                width: opts.width ?? 140,
                height: opts.height ?? 2,
                x2: x + (opts.width ?? 140),
                y2: y,
                stroke: '#94a3b8',
                strokeWidth: 2,
                opacity: 1,
                visible: true,
            }
        case 'image':
            return {
                id,
                name: opts.name || `Image ${idx}`,
                type: 'image',
                x,
                y,
                width: opts.width ?? 160,
                height: opts.height ?? 120,
                fill: '#334155',
                stroke: '#64748b',
                strokeWidth: 1,
                rx: 4,
                materialPtrId: opts.materialPtrId || '',
                opacity: 1,
                visible: true,
            }
        case 'component_instance':
            return {
                id,
                name: opts.name || `Instance ${idx}`,
                type: 'component_instance',
                x,
                y,
                width: opts.width ?? 160,
                height: opts.height ?? 60,
                fill: '#6366f1',
                stroke: '#4338ca',
                strokeWidth: 1,
                rx: 6,
                componentId: opts.componentId || '',
                opacity: 1,
                visible: true,
            }
    }
}

/** Resolve token binding value if present in flatValues. */
function resolveBoundProp(
    node: DesignShapeNode,
    prop: string,
    flatValues: Record<string, unknown>,
): unknown {
    const binding = node.tokenBindings?.[prop]
    if (!binding) return undefined
    const cleaned = binding.replace(/^\{|\}$/g, '').trim()
    if (cleaned in flatValues) return flatValues[cleaned]
    return undefined
}

function renderShapeMarkup(
    node: DesignShapeNode,
    flatValues: Record<string, unknown>,
): string {
    if (node.visible === false) return ''
    const x = Number(node.x ?? 0)
    const y = Number(node.y ?? 0)
    const w = Math.max(1, Number(node.width ?? 1))
    const h = Math.max(1, Number(node.height ?? 1))
    const opacity = Number(resolveBoundProp(node, 'opacity', flatValues) ?? node.opacity ?? 1)
    const fill = String(resolveBoundProp(node, 'fill', flatValues) ?? node.fill ?? '#3b82f6')
    const stroke = String(resolveBoundProp(node, 'stroke', flatValues) ?? node.stroke ?? 'none')
    const strokeWidth = Number(resolveBoundProp(node, 'strokeWidth', flatValues) ?? node.strokeWidth ?? 1)
    const rx = Number(resolveBoundProp(node, 'rx', flatValues) ?? node.rx ?? 0)
    const rot = Number(node.rotation ?? 0)
    const cx = x + w / 2
    const cy = y + h / 2
    const transform = rot !== 0 ? ` transform="rotate(${rot} ${cx} ${cy})"` : ''

    let body = ''
    if (node.type === 'rect' || node.type === 'frame' || node.type === 'component_instance') {
        body = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${escapeHtml(fill)}" stroke="${escapeHtml(stroke)}" stroke-width="${strokeWidth}" />`
    } else if (node.type === 'ellipse') {
        body = `<ellipse cx="${cx}" cy="${cy}" rx="${w / 2}" ry="${h / 2}" fill="${escapeHtml(fill)}" stroke="${escapeHtml(stroke)}" stroke-width="${strokeWidth}" />`
    } else if (node.type === 'text') {
        const fontSize = Number(resolveBoundProp(node, 'fontSize', flatValues) ?? node.fontSize ?? 16)
        const fontFamily = String(resolveBoundProp(node, 'fontFamily', flatValues) ?? node.fontFamily ?? 'sans-serif')
        const fontWeight = String(node.fontWeight ?? '400')
        const textVal = String(node.text ?? node.name ?? 'Text')
        body = `<text x="${x}" y="${y + fontSize}" font-size="${fontSize}" font-family="${escapeHtml(fontFamily)}" font-weight="${escapeHtml(fontWeight)}" fill="${escapeHtml(fill)}">${escapeHtml(textVal)}</text>`
    } else if (node.type === 'path') {
        const d = String(node.pathData || 'M 0 0 L 40 40')
        body = `<path d="${escapeHtml(d)}" transform="translate(${x} ${y})" fill="${escapeHtml(fill === '#3b82f6' && !node.fill ? 'none' : fill)}" stroke="${escapeHtml(stroke === 'none' ? '#f59e0b' : stroke)}" stroke-width="${strokeWidth}" />`
    } else if (node.type === 'line') {
        const x2 = Number(node.x2 ?? x + w)
        const y2 = Number(node.y2 ?? y)
        body = `<line x1="${x}" y1="${y}" x2="${x2}" y2="${y2}" stroke="${escapeHtml(stroke === 'none' ? '#94a3b8' : stroke)}" stroke-width="${Math.max(1, strokeWidth)}" />`
    } else if (node.type === 'image') {
        body = `<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${escapeHtml(fill)}" stroke="${escapeHtml(stroke)}" stroke-width="${strokeWidth}" /><line x1="${x}" y1="${y}" x2="${x + w}" y2="${y + h}" stroke="#64748b" stroke-width="1" stroke-dasharray="3 3" /><text x="${x + 8}" y="${y + 18}" font-size="11" fill="#cbd5e1">${escapeHtml(node.materialPtrId || node.name || 'Image')}</text></g>`
    }

    const childrenMarkup = Array.isArray(node.children)
        ? node.children.map((c) => renderShapeMarkup(c, flatValues)).join('')
        : ''

    return `<g data-node-id="${escapeHtml(node.id)}" opacity="${opacity}"${transform}>${body}${childrenMarkup}</g>`
}

/** Build fallback/preview SVG string for a board when server SVG is unavailable or for deterministic testing. */
export function buildFallbackBoardSvg(
    board: Pick<DesignBoardRecord, 'width' | 'height' | 'background' | 'nodes'>,
    flatValues: Record<string, unknown> = {},
): string {
    const w = Math.max(1, Number(board.width || 800))
    const h = Math.max(1, Number(board.height || 600))
    const bg = escapeHtml(board.background || '#0f172a')
    const nodesMarkup = (board.nodes || []).map((n) => renderShapeMarkup(n, flatValues)).join('')
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect x="0" y="0" width="${w}" height="${h}" fill="${bg}" />${nodesMarkup}</svg>`
}

export interface FlattenedTokenEntry {
    path: string
    type: string
    value: unknown
    description: string
    isAlias: boolean
}

function isTokenLeaf(val: unknown): val is W3CTokenLeaf {
    return Boolean(val && typeof val === 'object' && '$value' in (val as Record<string, unknown>))
}

/** Flatten a nested W3C DTCG token tree into dot-separated token entries. */
export function flattenW3CTokens(
    tree: W3CTokenTree | undefined | null,
    prefix = '',
    inheritedType = '',
): FlattenedTokenEntry[] {
    if (!tree || typeof tree !== 'object') return []
    const out: FlattenedTokenEntry[] = []
    for (const key of Object.keys(tree)) {
        if (key.startsWith('$')) continue
        const raw = tree[key]
        const nextPath = prefix ? `${prefix}.${key}` : key
        const groupType =
            raw && typeof raw === 'object' && typeof (raw as Record<string, unknown>).$type === 'string'
                ? String((raw as Record<string, unknown>).$type)
                : inheritedType

        if (isTokenLeaf(raw)) {
            const valStr = typeof raw.$value === 'string' ? raw.$value.trim() : ''
            const isAlias = /^\{[^}]+\}$/.test(valStr)
            out.push({
                path: nextPath,
                type: raw.$type || inheritedType || 'unknown',
                value: raw.$value,
                description: raw.$description || '',
                isAlias,
            })
        } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            out.push(...flattenW3CTokens(raw as W3CTokenTree, nextPath, groupType))
        }
    }
    return out
}

/** Immutably set a W3C token leaf at a dot-separated path. */
export function setW3CTokenAtPath(
    tree: W3CTokenTree,
    dotPath: string,
    leaf: W3CTokenLeaf,
): W3CTokenTree {
    const parts = dotPath
        .split('.')
        .map((p) => p.trim())
        .filter(Boolean)
    if (parts.length === 0) return tree

    const clone: W3CTokenTree = { ...tree }
    let cursor: Record<string, unknown> = clone
    for (let i = 0; i < parts.length - 1; i += 1) {
        const seg = parts[i]!
        const existing = cursor[seg]
        const nextObj =
            existing && typeof existing === 'object' && !Array.isArray(existing) && !('$value' in existing)
                ? { ...(existing as Record<string, unknown>) }
                : {}
        cursor[seg] = nextObj
        cursor = nextObj
    }
    const last = parts[parts.length - 1]!
    cursor[last] = { ...leaf }
    return clone
}

/** Immutably delete a W3C token leaf at a dot-separated path. */
export function deleteW3CTokenAtPath(tree: W3CTokenTree, dotPath: string): W3CTokenTree {
    const parts = dotPath
        .split('.')
        .map((p) => p.trim())
        .filter(Boolean)
    if (parts.length === 0) return tree

    function removeRec(node: Record<string, unknown>, idx: number): Record<string, unknown> {
        const key = parts[idx]!
        if (!(key in node)) return node
        const copy = { ...node }
        if (idx === parts.length - 1) {
            delete copy[key]
            return copy
        }
        const child = copy[key]
        if (child && typeof child === 'object' && !Array.isArray(child)) {
            const updatedChild = removeRec(child as Record<string, unknown>, idx + 1)
            const remainingKeys = Object.keys(updatedChild).filter((k) => !k.startsWith('$'))
            if (remainingKeys.length === 0) {
                delete copy[key]
            } else {
                copy[key] = updatedChild
            }
        }
        return copy
    }

    return removeRec(tree as Record<string, unknown>, 0) as W3CTokenTree
}

/** Validate and normalize a #RRGGBB or #RGB hex color. */
export function normalizeHexColor(raw: unknown): string | null {
    if (typeof raw !== 'string') return null
    const s = raw.trim()
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase()
    if (/^#[0-9a-fA-F]{3}$/.test(s)) {
        const r = s[1]!
        const g = s[2]!
        const b = s[3]!
        return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
    }
    if (/^#[0-9a-fA-F]{8}$/.test(s)) return s.slice(0, 7).toLowerCase()
    return null
}

const VALID_BAKE_TARGETS: ReadonlySet<DesignBakeTarget> = new Set([
    'svg',
    'tokens-json',
    'tokens-css',
    'tailwind',
    'ts',
    'html',
])

/** Normalize user/webview bake target aliases into valid DesignBakeTarget values. */
export function normalizeBakeTargets(raw: readonly string[] | undefined | null): DesignBakeTarget[] {
    if (!Array.isArray(raw) || raw.length === 0) {
        return ['svg', 'tokens-json', 'tokens-css', 'tailwind', 'ts', 'html']
    }
    const mapped: DesignBakeTarget[] = []
    for (const item of raw) {
        const key = String(item || '').trim().toLowerCase()
        const norm = key === 'w3c' ? 'tokens-json' : key === 'css' ? 'tokens-css' : key
        if (VALID_BAKE_TARGETS.has(norm as DesignBakeTarget) && !mapped.includes(norm as DesignBakeTarget)) {
            mapped.push(norm as DesignBakeTarget)
        }
    }
    return mapped.length > 0 ? mapped : ['svg', 'tokens-json', 'tokens-css', 'tailwind', 'ts', 'html']
}

export interface SanitizedSvgResult {
    readonly svg: string
    readonly strippedCount: number
    readonly warnings: readonly string[]
}

const DANGEROUS_SVG_TAGS_PAIRED_RE = /<\s*(script|foreignObject|iframe|object|embed|applet|meta|link|base)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi
const DANGEROUS_SVG_TAGS_SINGLE_RE = /<\s*(script|foreignObject|iframe|object|embed|applet|meta|link|base)\b[^>]*\/?>/gi
const INLINE_EVENT_ATTR_RE = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi
const DANGEROUS_URI_ATTR_RE = /\s+(href|xlink:href|src|action|formaction)\s*=\s*(?:"\s*(?:javascript:|vbscript:|data:(?:text\/html|image\/svg\+xml))[^"]*"|'\s*(?:javascript:|vbscript:|data:(?:text\/html|image\/svg\+xml))[^']*'|javascript:[^\s>]+|vbscript:[^\s>]+)/gi
const DANGEROUS_STYLE_EXPR_RE = /(?:expression\s*\(|javascript:|vbscript:|@import\b)/gi

/**
 * Sanitize raw SVG markup against XSS vectors:
 * - Removes <script>, <foreignObject>, <iframe>, <object>, <embed>, <applet>, <meta>, <link>, <base>
 * - Removes inline on* event handler attributes
 * - Removes javascript:/vbscript:/dangerous data: URI attributes and CSS expression()
 */
export function sanitizeSvgMarkup(rawSvg: string): SanitizedSvgResult {
    if (typeof rawSvg !== 'string' || !/<svg\b/i.test(rawSvg)) {
        throw new Error('INVALID_SVG: input must contain a valid <svg> root element')
    }
    let svg = rawSvg.trim()
    let strippedCount = 0
    const warnings: string[] = []

    svg = svg.replace(DANGEROUS_SVG_TAGS_PAIRED_RE, (_m, tag) => {
        strippedCount++
        warnings.push(`Stripped dangerous <${String(tag).toLowerCase()}> block`)
        return ''
    })
    svg = svg.replace(DANGEROUS_SVG_TAGS_SINGLE_RE, (_m, tag) => {
        strippedCount++
        warnings.push(`Stripped dangerous <${String(tag).toLowerCase()}> tag`)
        return ''
    })
    svg = svg.replace(INLINE_EVENT_ATTR_RE, () => {
        strippedCount++
        warnings.push('Stripped inline event handler attribute')
        return ''
    })
    svg = svg.replace(DANGEROUS_URI_ATTR_RE, (_m, attr) => {
        strippedCount++
        warnings.push(`Stripped unsafe URI in ${String(attr)}`)
        return ''
    })
    if (DANGEROUS_STYLE_EXPR_RE.test(svg)) {
        svg = svg.replace(DANGEROUS_STYLE_EXPR_RE, () => {
            strippedCount++
            warnings.push('Neutralized unsafe CSS expression/protocol')
            return 'blocked:'
        })
    }

    return {
        svg,
        strippedCount,
        warnings,
    }
}

export interface ConstrainedNodeEdit {
    readonly nodeId: string
    readonly x?: number
    readonly y?: number
    readonly width?: number
    readonly height?: number
    readonly rx?: number
    readonly opacity?: number
    readonly rotation?: number
    readonly fill?: string
    readonly stroke?: string
    readonly text?: string
    readonly snapGrid?: boolean
    readonly gridSize?: number
}

function validateSafePaint(raw: unknown, fieldName: string): string {
    if (typeof raw !== 'string') {
        throw new Error(`CONSTRAINT_VIOLATION: ${fieldName} must be a string`)
    }
    const trimmed = raw.trim()
    if (trimmed === 'none' || trimmed === 'transparent' || trimmed === 'currentColor') {
        return trimmed
    }
    const hex = normalizeHexColor(trimmed)
    if (!hex) {
        throw new Error(`CONSTRAINT_VIOLATION: ${fieldName} must be a hex color, none, transparent, or currentColor`)
    }
    return hex
}

/**
 * Apply constrained, bounds-checked edits to a DesignBoardRecord and render sanitized SVG.
 */
export function applyConstrainedBoardEdit(
    board: DesignBoardRecord,
    edit: ConstrainedNodeEdit,
    flatValues: Record<string, unknown> = {},
): { board: DesignBoardRecord; svg: string } {
    const existing = findShapeNodeById(board.nodes, edit.nodeId)
    if (!existing) {
        throw new Error(`NOT_FOUND: node "${edit.nodeId}" not found on board "${board.id}"`)
    }

    const patch: Partial<DesignShapeNode> = {}
    const useSnap = edit.snapGrid === true
    const grid = edit.gridSize ?? 8

    if (edit.x !== undefined) {
        if (!Number.isFinite(edit.x)) throw new Error('CONSTRAINT_VIOLATION: x must be finite')
        patch.x = clamp(useSnap ? snapValue(edit.x, grid, true) : edit.x, -10000, 10000)
    }
    if (edit.y !== undefined) {
        if (!Number.isFinite(edit.y)) throw new Error('CONSTRAINT_VIOLATION: y must be finite')
        patch.y = clamp(useSnap ? snapValue(edit.y, grid, true) : edit.y, -10000, 10000)
    }
    if (edit.width !== undefined) {
        if (!Number.isFinite(edit.width) || edit.width <= 0) {
            throw new Error('CONSTRAINT_VIOLATION: width must be a positive finite number')
        }
        patch.width = clamp(useSnap ? Math.max(1, snapValue(edit.width, grid, true)) : edit.width, 1, 10000)
    }
    if (edit.height !== undefined) {
        if (!Number.isFinite(edit.height) || edit.height <= 0) {
            throw new Error('CONSTRAINT_VIOLATION: height must be a positive finite number')
        }
        patch.height = clamp(useSnap ? Math.max(1, snapValue(edit.height, grid, true)) : edit.height, 1, 10000)
    }
    if (edit.rx !== undefined) {
        if (!Number.isFinite(edit.rx) || edit.rx < 0) {
            throw new Error('CONSTRAINT_VIOLATION: rx must be non-negative')
        }
        patch.rx = clamp(edit.rx, 0, 500)
    }
    if (edit.opacity !== undefined) {
        if (!Number.isFinite(edit.opacity)) throw new Error('CONSTRAINT_VIOLATION: opacity must be finite')
        patch.opacity = clamp(edit.opacity, 0, 1)
    }
    if (edit.rotation !== undefined) {
        if (!Number.isFinite(edit.rotation)) throw new Error('CONSTRAINT_VIOLATION: rotation must be finite')
        patch.rotation = clamp(edit.rotation, -360, 360)
    }
    if (edit.fill !== undefined) {
        patch.fill = validateSafePaint(edit.fill, 'fill')
    }
    if (edit.stroke !== undefined) {
        patch.stroke = validateSafePaint(edit.stroke, 'stroke')
    }
    if (edit.text !== undefined) {
        if (typeof edit.text !== 'string') {
            throw new Error('CONSTRAINT_VIOLATION: text must be a string')
        }
        patch.text = edit.text.slice(0, 2000)
    }

    const updatedNodes = updateShapeNodeById(board.nodes, edit.nodeId, patch)
    const nextBoard: DesignBoardRecord = {
        ...board,
        nodes: updatedNodes,
    }
    const rawSvg = buildFallbackBoardSvg(nextBoard, flatValues)
    const sanitized = sanitizeSvgMarkup(rawSvg)
    return { board: nextBoard, svg: sanitized.svg }
}
