import { renderDisplayMath } from './latex'
import { renderCellFormula, renderCellMathHtml } from './tableCell'

/** The canvas uses native MathML inside WebKit SVG foreignObject. */
export const canvasMathOutput = typeof navigator !== 'undefined'
    && /AppleWebKit/i.test(navigator.userAgent)
    && !/(Chrome|Chromium|Edg|OPR)\//i.test(navigator.userAgent) ? 'mathml' : 'html'

type Options = {
    fontSize: number
    lineHeight?: number // CSS px
    output?: 'html' | 'mathml'
} & (
    | { kind: 'node' | 'display' }
    | { kind: 'cell'; textWidth?: number }
    | { kind: 'markdown'; textWidth: number; maxWidth: number; bold: boolean; render: () => string }
)
type Size = Readonly<{ width: number; height: number }>

const cache = new Map<string, Size>()
const listeners = new Set<() => void>()
let probe: HTMLDivElement | undefined
let fonts: FontFaceSet | undefined

function invalidate() {
    if (!cache.size) return
    cache.clear()
    for (const notify of listeners) notify()
}

function watchFonts() {
    if (typeof document === 'undefined' || fonts === document.fonts) return
    fonts?.removeEventListener('loadingdone', invalidate)
    fonts?.removeEventListener('loadingerror', invalidate)
    fonts = document.fonts
    fonts?.addEventListener('loadingdone', invalidate)
    fonts?.addEventListener('loadingerror', invalidate)
}

/** Trigger layout only, never a document edit. */
export function onFormulaMetricsChange(notify: () => void): () => void {
    watchFonts()
    listeners.add(notify)
    return () => { listeners.delete(notify) }
}

/**
 * Measure outside the zoomed SVG in CSS pixels. Never mount user source as HTML.
 * Padding, borders and scroll limits belong to the caller, not the formula.
 */
export function measureFormula(raw: string, opts: Options): Size | null {
    if (typeof document === 'undefined' || !document.body || !raw.trim()) return null
    const { kind, fontSize, lineHeight, output = 'html' } = opts
    const rich = opts.kind === 'markdown' ? opts : undefined
    const textWidth = opts.kind === 'cell' ? opts.textWidth : rich?.textWidth
    const key = [kind, fontSize, lineHeight, output, rich?.maxWidth, textWidth, rich?.bold, raw].join(':')
    const hit = cache.get(key)
    if (hit) return hit
    watchFonts()
    if (!probe || probe.ownerDocument !== document) {
        probe = document.createElement('div')
        probe.setAttribute('aria-hidden', 'true')
        probe.style.cssText = 'position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;contain:layout style;width:max-content;padding:0;border:0;margin:0'
    }
    const box = probe
    box.style.fontSize = fontSize + 'px'
    box.style.lineHeight = lineHeight ? lineHeight + 'px' : 'normal'
    box.style.fontWeight = rich?.bold ? 'bold' : 'normal'
    box.style.fontFamily = rich ? "'Inter', system-ui, sans-serif" : 'inherit'
    box.style.whiteSpace = kind === 'cell' && !textWidth ? 'pre' : 'normal'
    box.style.maxWidth = rich ? rich.maxWidth + 'px' : 'none'
    box.style.overflowWrap = textWidth ? 'anywhere' : 'normal'
    const html = opts.kind === 'markdown' ? opts.render()
        : kind === 'node' ? renderDisplayMath(raw, { output })
        : kind === 'cell' ? renderCellMathHtml(raw) : renderCellFormula(raw)
    // Do not trigger any attachment fetches while measuring mixed text.
    if (rich && (/<img\b/i.test(html) || !html.includes('class="katex'))) return null
    box.innerHTML = html
    for (const el of box.querySelectorAll<HTMLElement>('.katex-display, p, math')) el.style.margin = '0'
    for (const block of box.querySelectorAll<HTMLElement>('.katex-block, .katex-mathml-node')) {
        block.style.display = 'block'
        if (block.previousSibling?.nodeName === 'BR') block.style.marginTop = '6px'
    }
    if (output === 'mathml') {
        for (const el of box.querySelectorAll<HTMLElement>('.katex-mathml')) {
            el.style.cssText = 'display:inline-block;position:static;clip:auto;width:auto;height:auto;overflow:visible;padding:0;border:0;font-size:' + (rich ? '1.02em' : '1.04em')
        }
    }
    if (!box.isConnected) document.body.appendChild(box)
    // Short formulas in a long paragraph should not widen the normal text column.
    if (textWidth && box.getBoundingClientRect().width > textWidth) {
        const spans = Array.from(box.querySelectorAll<HTMLElement>('.katex, .katex-error'))
        for (const span of spans) {
            span.style.display = 'inline-block'
            span.style.width = 'max-content'
        }
        let widest = textWidth
        for (const span of spans) widest = Math.max(widest, span.getBoundingClientRect().width)
        for (const span of spans) {
            span.style.display = ''
            span.style.width = ''
        }
        box.style.maxWidth = Math.min(widest, rich?.maxWidth ?? Infinity) + 'px'
    }
    // KaTeX uses invisible vertical struts that can extend past the painted fraction.
    // The intrinsic box already includes the typeset baseline and depth.
    const { width, height } = box.getBoundingClientRect()
    box.replaceChildren()
    if (!(width > 0 && height > 0 && Number.isFinite(width + height))) return null
    // Sizes measured during font loading are provisional. loadingdone triggers a new layout.
    const size = { width, height }
    if (cache.size >= 512) cache.delete(cache.keys().next().value!)
    cache.set(key, size)
    return size
}
