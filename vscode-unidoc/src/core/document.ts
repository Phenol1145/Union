import { DocBlock, UnidocDocument, BlockType, OutlineItem, ReferencedResource, LiveBlockType } from './types'
import { parseProtocolUri, createLiveBinding } from './protocol'

function generateBlockId(): string {
    return 'blk_' + Math.random().toString(36).substring(2, 10) + Date.now().toString(36).slice(-4)
}

/**
 * 将原始内容解析为 UnidocDocument 结构
 * 兼容 `.udoc`, `.unidoc` (JSON) 及 `.md` (Markdown 结构化长文带活块)
 */
export function parseDocument(rawContent: string, fileName = 'Untitled.udoc'): UnidocDocument {
    const trimmed = rawContent.trim()
    const isMd = fileName.endsWith('.md') || (!trimmed.startsWith('{') && trimmed.includes('#'))

    if (!isMd && trimmed.startsWith('{') && trimmed.endsWith('}')) {
        try {
            const parsed = JSON.parse(trimmed)
            if (Array.isArray(parsed.blocks)) {
                return {
                    version: parsed.version || 1,
                    id: parsed.id || 'doc_' + Date.now(),
                    title: parsed.title || cleanDocTitle(fileName),
                    createdAt: parsed.createdAt || Date.now(),
                    updatedAt: parsed.updatedAt || Date.now(),
                    blocks: parsed.blocks.map((b: any) => ({
                        id: b.id || generateBlockId(),
                        type: b.type || 'paragraph',
                        content: typeof b.content === 'string' ? b.content : '',
                        meta: b.meta || {},
                        live: b.live
                    })),
                    metadata: parsed.metadata || {}
                }
            }
        } catch {
            // 解析失败则降级走 Markdown 解析
        }
    }

    return parseMarkdownToDocument(rawContent, cleanDocTitle(fileName))
}

function cleanDocTitle(fileName: string): string {
    return fileName
        .replace(/^.*[/\\]/, '')
        .replace(/\.(udoc|unidoc|md)$/i, '') || 'Untitled Document'
}

/**
 * 解析 Markdown 文本为流式块，提取 :::live-<type>{src="..."}::: 或注释注解活块
 */
export function parseMarkdownToDocument(mdText: string, title: string): UnidocDocument {
    const lines = mdText.split(/\r?\n/)
    const blocks: DocBlock[] = []
    let detectedTitle = title

    let i = 0
    while (i < lines.length) {
        const line = lines[i]

        // 1. 活块容器语法：:::live-<category>{src="...", caption="..."}
        const containerMatch = line.match(/^:::(live-[a-z]+)(?:\{([^}]*)\})?$/i)
        if (containerMatch) {
            const blockType = containerMatch[1].toLowerCase() as LiveBlockType
            const rawAttrs = containerMatch[2] || ''
            const attrs = parseDirectiveAttrs(rawAttrs)
            const src = attrs.src || attrs.uri || 'unidataset://tables/default'
            const caption = attrs.caption || attrs.title || ''

            const innerLines: string[] = []
            i++
            while (i < lines.length && !lines[i].startsWith(':::')) {
                innerLines.push(lines[i])
                i++
            }
            // 跳过闭合的 :::
            if (i < lines.length && lines[i].startsWith(':::')) {
                i++
            }

            blocks.push({
                id: generateBlockId(),
                type: blockType,
                content: innerLines.join('\n').trim(),
                meta: { caption },
                live: createLiveBinding(src)
            })
            continue
        }

        // 2. 活块 HTML 注释语法：<!-- unidoc:live src="..." type="..." caption="..." -->
        const commentMatch = line.match(/^<!--\s*unidoc:live\s+([^>]+)-->$/i)
        if (commentMatch) {
            const attrs = parseDirectiveAttrs(commentMatch[1])
            const blockType = (attrs.type as LiveBlockType) || 'live-table'
            const src = attrs.src || attrs.uri || 'unidataset://tables/default'
            const caption = attrs.caption || attrs.title || ''

            blocks.push({
                id: generateBlockId(),
                type: blockType,
                content: '',
                meta: { caption },
                live: createLiveBinding(src)
            })
            i++
            continue
        }

        // 3. 标题行 (# H1, ## H2, ...)
        const headingMatch = line.match(/^(#{1,6})\s+(.*)$/)
        if (headingMatch) {
            const level = headingMatch[1].length
            const text = headingMatch[2].trim()
            if (level === 1 && detectedTitle === title && text) {
                detectedTitle = text
            }
            blocks.push({
                id: generateBlockId(),
                type: 'heading',
                content: text,
                meta: { level }
            })
            i++
            continue
        }

        // 4. 代码块 (```ts ... ```)
        if (line.startsWith('```')) {
            const lang = line.slice(3).trim()
            const codeLines: string[] = []
            i++
            while (i < lines.length && !lines[i].startsWith('```')) {
                codeLines.push(lines[i])
                i++
            }
            if (i < lines.length && lines[i].startsWith('```')) {
                i++
            }
            blocks.push({
                id: generateBlockId(),
                type: 'code',
                content: codeLines.join('\n'),
                meta: { language: lang || 'plaintext' }
            })
            continue
        }

        // 5. 引用块 (> quote)
        if (line.startsWith('>')) {
            const quoteLines: string[] = []
            while (i < lines.length && lines[i].startsWith('>')) {
                quoteLines.push(lines[i].replace(/^>\s?/, ''))
                i++
            }
            blocks.push({
                id: generateBlockId(),
                type: 'blockquote',
                content: quoteLines.join('\n')
            })
            continue
        }

        // 6. 列表项 (- item, * item, 1. item)
        if (/^(\s*[-*+]|\s*\d+\.)\s+/.test(line)) {
            const listLines: string[] = []
            while (i < lines.length && /^(\s*[-*+]|\s*\d+\.)\s+/.test(lines[i])) {
                listLines.push(lines[i])
                i++
            }
            blocks.push({
                id: generateBlockId(),
                type: 'list',
                content: listLines.join('\n')
            })
            continue
        }

        // 7. 分割线 (--- or ***)
        if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
            blocks.push({
                id: generateBlockId(),
                type: 'divider',
                content: ''
            })
            i++
            continue
        }

        // 8. 普通段落或空白
        if (line.trim() === '') {
            i++
            continue
        }

        const paraLines: string[] = []
        while (
            i < lines.length &&
            lines[i].trim() !== '' &&
            !lines[i].startsWith('#') &&
            !lines[i].startsWith(':::') &&
            !lines[i].startsWith('```') &&
            !lines[i].startsWith('>') &&
            !/^(\s*[-*+]|\s*\d+\.)\s+/.test(lines[i]) &&
            !/^<!--\s*unidoc:live/i.test(lines[i])
        ) {
            paraLines.push(lines[i])
            i++
        }

        blocks.push({
            id: generateBlockId(),
            type: 'paragraph',
            content: paraLines.join('\n')
        })
    }

    return {
        version: 1,
        id: 'doc_' + Date.now(),
        title: detectedTitle,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        blocks: blocks.length > 0 ? blocks : [{ id: generateBlockId(), type: 'paragraph', content: '' }]
    }
}

function parseDirectiveAttrs(attrStr: string): Record<string, string> {
    const result: Record<string, string> = {}
    const re = /([a-zA-Z0-9_-]+)=(?:"([^"]*)"|'([^']*)'|([^ \t\r\n]+))/g
    let match: RegExpExecArray | null
    while ((match = re.exec(attrStr)) !== null) {
        const key = match[1]
        const val = match[2] ?? match[3] ?? match[4] ?? ''
        result[key] = val
    }
    return result
}

/**
 * 序列化文档为标准字符串
 */
export function serializeDocument(doc: UnidocDocument, format: 'json' | 'markdown' = 'json'): string {
    if (format === 'json') {
        return JSON.stringify(doc, null, 2)
    }

    // 格式化为 Markdown
    const out: string[] = []
    for (const b of doc.blocks) {
        if (b.type.startsWith('live-')) {
            const src = b.live?.protocolUri || 'unidataset://tables/default'
            const caption = b.meta?.caption ? ` caption="${b.meta.caption}"` : ''
            out.push(`:::${b.type}{src="${src}"${caption}}`)
            if (b.content && b.content.trim()) {
                out.push(b.content.trim())
            }
            out.push(':::\n')
            continue
        }

        switch (b.type) {
            case 'heading': {
                const lvl = Math.max(1, Math.min(6, b.meta?.level || 1))
                out.push(`${'#'.repeat(lvl)} ${b.content || ''}\n`)
                break
            }
            case 'code': {
                const lang = b.meta?.language || ''
                out.push(`\`\`\`${lang}\n${b.content || ''}\n\`\`\`\n`)
                break
            }
            case 'blockquote': {
                const lines = (b.content || '').split('\n').map((l) => `> ${l}`)
                out.push(lines.join('\n') + '\n')
                break
            }
            case 'list': {
                out.push((b.content || '') + '\n')
                break
            }
            case 'divider': {
                out.push('---\n')
                break
            }
            case 'paragraph':
            default: {
                if (b.content && b.content.trim()) {
                    out.push(b.content.trim() + '\n')
                }
                break
            }
        }
    }

    return out.join('\n')
}

/**
 * 提取文档大纲结构（用于侧边栏 Outline 视图）
 */
export function extractOutline(doc: UnidocDocument): OutlineItem[] {
    const items: OutlineItem[] = []
    doc.blocks.forEach((b, idx) => {
        if (b.type === 'heading') {
            items.push({
                id: b.id,
                title: b.content || '无标题章节',
                level: b.meta?.level || 1,
                blockIndex: idx,
                type: 'heading',
                isLiveBlock: false
            })
        } else if (b.type.startsWith('live-')) {
            const label = b.meta?.caption || b.live?.targetId || b.type
            items.push({
                id: b.id,
                title: `[活块] ${label}`,
                level: 3,
                blockIndex: idx,
                type: b.type,
                isLiveBlock: true
            })
        }
    })
    return items
}

/**
 * 提取文档中引用的所有同 Vault 资源契约
 */
export function extractReferencedResources(doc: UnidocDocument): ReferencedResource[] {
    const res: ReferencedResource[] = []
    const seen = new Set<string>()

    for (const b of doc.blocks) {
        if (b.live && b.live.protocolUri) {
            const uri = b.live.protocolUri
            if (!seen.has(uri)) {
                seen.add(uri)
                const parsed = parseProtocolUri(uri)
                res.push({
                    protocolUri: uri,
                    category: parsed.category,
                    targetId: parsed.targetId,
                    blockId: b.id,
                    blockType: b.type,
                    anchor: parsed.anchor
                })
            }
        }
    }

    return res
}
