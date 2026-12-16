import type { UniditBindingRecord } from '@uni/gateway-client'

/** 0-based inclusive line range inside a text document */
export interface BindingLineRange {
    startLine: number
    endLine: number
}

function escapeRegExp(raw: string): string {
    return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeHeadingSegment(seg: string): string {
    return seg
        .trim()
        .replace(/^#{1,6}\s+/, '')
        .replace(/[ \t]+#+\s*$/, '')
        .replace(/\s+/g, ' ')
        .toLowerCase()
}

function resolveSlotRange(lines: string[], slotId: string): BindingLineRange | null {
    const cleanId = slotId.trim()
    if (!cleanId) return null
    const escapedId = escapeRegExp(cleanId)

    const openers: Array<{ family: 'html' | 'c' | 'tex'; regex: RegExp }> = [
        { family: 'html', regex: new RegExp(`<!--\\s*unidit:slot\\s+${escapedId}\\s*-->`) },
        { family: 'c', regex: new RegExp(`/\\*\\s*@unidit:slot\\s+${escapedId}\\s*\\*/`) },
        { family: 'tex', regex: new RegExp(`%[ \\t]*@unidit:slot[ \\t]+${escapedId}(?=[ \\t]*$)`) },
    ]

    const closers: Record<'html' | 'c' | 'tex', RegExp> = {
        html: /<!--\s*\/unidit:slot\s*-->/,
        c: /\/\*\s*\/@unidit:slot\s*\*\//,
        tex: /^[ \t]*%[ \t]*\/@unidit:slot[ \t]*$/,
    }

    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]
        for (const opener of openers) {
            const m = opener.regex.exec(line)
            if (!m) continue
            const closeRe = closers[opener.family]
            // Allow single-line slot block where opener and closer sit on the same line
            const afterOpen = line.slice(m.index + m[0].length)
            if (opener.family !== 'tex' && closeRe.test(afterOpen)) {
                return { startLine: i, endLine: i }
            }
            for (let j = i + 1; j < lines.length; j += 1) {
                if (closeRe.test(lines[j])) {
                    return { startLine: i, endLine: j }
                }
            }
            return null
        }
    }
    return null
}

function resolveMarkdownHeadingRange(lines: string[], headingPath: string): BindingLineRange | null {
    const rawSegments = headingPath
        .split(/\s*(?:>|\/)\s*/)
        .map(normalizeHeadingSegment)
        .filter(Boolean)
    if (rawSegments.length === 0) return null

    interface HeadingEntry {
        lineIdx: number
        level: number
        title: string
        path: string[]
    }

    const headings: HeadingEntry[] = []
    const stack: Array<{ level: number; title: string }> = []
    let inFence = false
    let fenceChar: '`' | '~' = '`'
    let fenceLen = 0

    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]
        const trimmed = line.trim()

        if (!inFence) {
            const fm = /^[ \t]*(`{3,}|~{3,})/.exec(line)
            if (fm) {
                inFence = true
                fenceChar = fm[1][0] as '`' | '~'
                fenceLen = fm[1].length
                continue
            }
        } else {
            if (trimmed.length >= fenceLen && [...trimmed].every(ch => ch === fenceChar)) {
                inFence = false
            }
            continue
        }

        const atx = /^(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+[ \t]*)?$/.exec(trimmed)
        if (!atx) continue

        const level = atx[1].length
        const title = (atx[2] ?? '').replace(/[ \t]+#+\s*$/, '').trim()
        while (stack.length > 0 && stack[stack.length - 1].level >= level) {
            stack.pop()
        }
        stack.push({ level, title })
        headings.push({
            lineIdx: i,
            level,
            title,
            path: stack.map(s => s.title),
        })
    }

    let matchedIdx = -1
    for (let i = 0; i < headings.length; i += 1) {
        const h = headings[i]
        const normPath = h.path.map(normalizeHeadingSegment)
        if (rawSegments.length === 1) {
            if (normalizeHeadingSegment(h.title) === rawSegments[0]) {
                matchedIdx = i
                break
            }
        } else if (normPath.length >= rawSegments.length) {
            const tail = normPath.slice(normPath.length - rawSegments.length)
            if (tail.every((seg, idx) => seg === rawSegments[idx])) {
                matchedIdx = i
                break
            }
        }
    }

    if (matchedIdx < 0) return null
    const target = headings[matchedIdx]
    let endLineIdx = lines.length - 1
    for (let j = matchedIdx + 1; j < headings.length; j += 1) {
        if (headings[j].level <= target.level) {
            endLineIdx = Math.max(target.lineIdx, headings[j].lineIdx - 1)
            break
        }
    }
    while (endLineIdx > target.lineIdx && lines[endLineIdx].trim() === '') {
        endLineIdx -= 1
    }
    return { startLine: target.lineIdx, endLine: endLineIdx }
}

function countBracesOutsideStrings(line: string): number {
    let delta = 0
    let quote: '"' | "'" | '`' | null = null
    let escaped = false
    for (let i = 0; i < line.length; i += 1) {
        const ch = line[i]
        if (escaped) {
            escaped = false
            continue
        }
        if (ch === '\\' && quote !== null) {
            escaped = true
            continue
        }
        if (quote !== null) {
            if (ch === quote) quote = null
            continue
        }
        if (ch === '/' && line[i + 1] === '/') break
        if (ch === '"' || ch === "'" || ch === '`') {
            quote = ch
            continue
        }
        if (ch === '{') delta += 1
        else if (ch === '}') delta -= 1
    }
    return delta
}

function findBlockEndLine(lines: string[], startLine: number): number {
    let depth = 0
    let seenOpen = false
    for (let i = startLine; i < lines.length; i += 1) {
        const line = lines[i]
        const delta = countBracesOutsideStrings(line)
        if (line.includes('{')) seenOpen = true
        depth += delta
        if (seenOpen && depth <= 0) {
            return i
        }
        if (!seenOpen && line.trimEnd().endsWith(';') && i >= startLine) {
            return i
        }
    }
    return startLine
}

function resolveSymbolRange(lines: string[], symbolPath: string): BindingLineRange | null {
    const clean = symbolPath.trim()
    if (!clean) return null

    const dotOrHash = clean.match(/^([^.#]+)[.#]([^.#]+)$/)
    const targetParent = dotOrHash ? dotOrHash[1] : null
    const targetMember = dotOrHash ? dotOrHash[2] : clean

    if (targetParent) {
        const parentRe = new RegExp(
            `^\\s*(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?(?:class|interface)\\s+${escapeRegExp(targetParent)}\\b`,
        )
        for (let i = 0; i < lines.length; i += 1) {
            if (!parentRe.test(lines[i])) continue
            const classEnd = findBlockEndLine(lines, i)
            const memberRe = new RegExp(
                `^\\s*(?:public|private|protected|static|async|readonly|override|get|set|\\s)*${escapeRegExp(targetMember)}\\s*(?:<[^>]*>)?\\s*(?:\\(|:|\\?)`,
            )
            for (let j = i + 1; j <= classEnd; j += 1) {
                if (memberRe.test(lines[j])) {
                    return { startLine: j, endLine: findBlockEndLine(lines, j) }
                }
            }
            return { startLine: i, endLine: classEnd }
        }
        return null
    }

    const escaped = escapeRegExp(targetMember)
    const topRe = new RegExp(
        `^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:function\\s+${escaped}\\b|class\\s+${escaped}\\b|interface\\s+${escaped}\\b|type\\s+${escaped}\\b|enum\\s+${escaped}\\b|(?:const|let|var)\\s+${escaped}\\b)`,
    )
    for (let i = 0; i < lines.length; i += 1) {
        if (topRe.test(lines[i])) {
            return { startLine: i, endLine: findBlockEndLine(lines, i) }
        }
    }
    return null
}

/**
 * Pure helper resolving a binding's 0-based inclusive line range inside `documentText`.
 * Supports Track 2 slot markers (HTML/MD, TS/JS, TeX) and Track 1 semantic anchors.
 */
export function resolveBindingRange(
    documentText: string,
    binding: Pick<UniditBindingRecord, 'anchorSpec' | 'dstRelPath'>,
): BindingLineRange | null {
    const normalized = (documentText ?? '').replace(/\r\n?/g, '\n')
    const lines = normalized.split('\n')
    if (lines.length === 0) return null

    const spec = binding.anchorSpec
    if (spec.kind === 'slot') {
        return resolveSlotRange(lines, spec.slotId)
    }

    if (spec.kind === 'md_heading' && spec.path && spec.path !== binding.dstRelPath) {
        const located = resolveMarkdownHeadingRange(lines, spec.path)
        if (located) return located
    }

    if (spec.kind === 'ast_symbol' && spec.path && spec.path !== binding.dstRelPath) {
        const located = resolveSymbolRange(lines, spec.path)
        if (located) return located
    }

    if (typeof spec.startLine === 'number' && Number.isFinite(spec.startLine) && spec.startLine >= 1) {
        const maxIdx = Math.max(0, lines.length - 1)
        const startLine = Math.min(Math.max(0, Math.floor(spec.startLine) - 1), maxIdx)
        const endLine =
            typeof spec.endLine === 'number' && Number.isFinite(spec.endLine) && spec.endLine >= spec.startLine
                ? Math.min(Math.max(startLine, Math.floor(spec.endLine) - 1), maxIdx)
                : startLine
        return { startLine, endLine }
    }

    if (spec.kind === 'unimap_node' && spec.nodeId) {
        const idx = lines.findIndex(line => line.includes(spec.nodeId!))
        if (idx >= 0) {
            return { startLine: idx, endLine: idx }
        }
    }

    return null
}
