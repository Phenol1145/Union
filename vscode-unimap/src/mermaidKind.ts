import { matchMermaidDiagramHeader } from '@uni/unimap-engine/codec'

/**
 * Mermaid 图类型 ↔ 迅捷图形编辑（canvas）能力判定（纯函数，无 vscode 依赖）
 *
 * Unimap 标准思维导图格式：`mindmap` / `unimap` 两种头关键字均视为思维导图，
 * 允许切换到图形画布（unimap.editor）；其余 20+ 种 Mermaid 图型只保留文本编辑。
 */

/** 新建 .mmd 导图的标准 Mermaid mindmap DSL 初始内容 */
export const DEFAULT_MINDMAP_MMD_DSL = 'mindmap\n  root((未命名导图))\n    分支一\n    分支二\n'

/** 文本图型能力分类 */
export type MermaidMindmapCapability = 'mindmap' | 'diagram' | 'unknown'

/** 首个非空、非 `%%` 整行注释的内容行（已 trim）；无则 null */
export function firstMermaidContentLine(text: string): string | null {
    for (const raw of (text ?? '').replace(/^\uFEFF/, '').split(/\r\n?|\n/)) {
        const t = raw.trim()
        if (!t || t.startsWith('%%')) continue
        return t
    }
    return null
}

/**
 * 跳过 YAML frontmatter（`---` … `---`）后的首个图头行；无 frontmatter 时
 * 与 firstMermaidContentLine 一致（.um DSL 常带 frontmatter，图头在其后）。
 */
function firstHeaderLine(text: string): string | null {
    const lines = (text ?? '').replace(/^\uFEFF/, '').split(/\r\n?|\n/)
    let i = 0
    // 跳过注释与空行，允许以 frontmatter 块开头
    while (i < lines.length) {
        const t = lines[i]!.trim()
        if (!t || t.startsWith('%%')) { i += 1; continue }
        if (t === '---') {
            let j = i + 1
            while (j < lines.length && lines[j]!.trim() !== '---') j += 1
            if (j >= lines.length) return null // 未闭合 frontmatter
            i = j + 1
            continue
        }
        return t
    }
    return null
}

/** Unimap 标准思维导图头（mindmap / unimap）→ true */
export function isMindmapHeader(header: string): boolean {
    return header === 'mindmap' || header === 'unimap'
}

/**
 * 判定文本的迅捷图形编辑能力：
 * - 'mindmap'：mindmap / unimap 头（含引擎注册表映射到 mindmap 的别名）
 * - 'diagram'：其他受支持的 Mermaid 图型（flowchart / sequence / gantt / …）
 * - 'unknown'：JSON 包装、frontmatter、空文本等（canvas 自行解析决定）
 */
export function mermaidMindmapCapability(text: string): MermaidMindmapCapability {
    const first = firstHeaderLine(text)
    if (first === null) return 'unknown'
    const m = /^([A-Za-z][A-Za-z0-9_-]*)/.exec(first)
    if (!m) return 'unknown'
    const header = m[1]!
    if (isMindmapHeader(header)) return 'mindmap'
    const kind = matchMermaidDiagramHeader(first)
    if (kind === 'mindmap') return 'mindmap'
    if (kind !== null) return 'diagram'
    return 'unknown'
}

/** 文本是否为 Unimap 标准思维导图（mindmap / unimap 头） */
export function isMindmapSource(text: string): boolean {
    return mermaidMindmapCapability(text) === 'mindmap'
}
