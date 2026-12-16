import { SimpleZipReader } from '../zipReader'
import { DocumentModel, DocHeading, OfficeFormat } from '../types'

export function parseDocx(buffer: Buffer, fileName: string): DocumentModel {
    const ext = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase() as OfficeFormat

    if (ext === 'rtf') {
        return parseRtf(buffer.toString('utf8'), fileName)
    }

    if (ext === 'odt') {
        return parseOdt(buffer, fileName)
    }

    try {
        const zip = new SimpleZipReader(buffer)
        const docXml = zip.readText('word/document.xml')

        if (!docXml) {
            return fallbackParseDoc(buffer, fileName, ext)
        }

        const paragraphs: string[] = []
        const headings: DocHeading[] = []

        const pMatches = docXml.match(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)
        if (pMatches) {
            for (const pXml of pMatches) {
                // 提取文本 run
                const tMatches = pXml.match(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)
                let text = ''
                if (tMatches) {
                    text = tMatches
                        .map((t) => t.replace(/<[^>]+>/g, ''))
                        .join('')
                }

                text = decodeXmlEntities(text.trim())
                if (!text) continue

                // 探测标题级别
                const styleMatch = pXml.match(/<w:pStyle\b[^>]*w:val="([^"]*)"/)
                if (styleMatch) {
                    const styleVal = styleMatch[1].toLowerCase()
                    const headingMatch = styleVal.match(/heading(\d)|标题(\d)/)
                    if (headingMatch) {
                        const level = parseInt(headingMatch[1] || headingMatch[2] || '1', 10)
                        headings.push({ level: Math.min(6, Math.max(1, level)), text })
                    }
                }

                paragraphs.push(text)
            }
        }

        const title = headings[0]?.text || paragraphs[0]?.slice(0, 40) || fileName

        return {
            type: 'document',
            format: ext || 'docx',
            fileName,
            title,
            headings,
            paragraphs: paragraphs.length > 0 ? paragraphs : ['(空文档)'],
            rawText: paragraphs.join('\n\n')
        }
    } catch {
        return fallbackParseDoc(buffer, fileName, ext)
    }
}

function parseOdt(buffer: Buffer, fileName: string): DocumentModel {
    try {
        const zip = new SimpleZipReader(buffer)
        const xml = zip.readText('content.xml')
        if (!xml) return fallbackParseDoc(buffer, fileName, 'odt')

        const paragraphs: string[] = []
        const headings: DocHeading[] = []

        const matches = xml.match(/<(text:h|text:p)\b[^>]*>([\s\S]*?)<\/\1>/g)
        if (matches) {
            for (const m of matches) {
                const isHeading = m.startsWith('<text:h')
                const text = decodeXmlEntities(m.replace(/<[^>]+>/g, '').trim())
                if (!text) continue

                if (isHeading) {
                    const levelMatch = m.match(/text:outline-level="(\d+)"/)
                    const level = levelMatch ? parseInt(levelMatch[1], 10) : 1
                    headings.push({ level, text })
                }
                paragraphs.push(text)
            }
        }

        return {
            type: 'document',
            format: 'odt',
            fileName,
            title: headings[0]?.text || fileName,
            headings,
            paragraphs,
            rawText: paragraphs.join('\n\n')
        }
    } catch {
        return fallbackParseDoc(buffer, fileName, 'odt')
    }
}

function parseRtf(text: string, fileName: string): DocumentModel {
    // 简易 RTF 控制字清洗
    const stripped = text
        .replace(/\\par\b/gi, '\n')
        .replace(/\\tab\b/gi, '\t')
        .replace(/\\[a-z0-9-]+\s?/gi, '')
        .replace(/[{}]/g, '')
        .trim()

    const paragraphs = stripped
        .split('\n')
        .map((p) => p.trim())
        .filter((p) => p.length > 0)

    return {
        type: 'document',
        format: 'rtf',
        fileName,
        title: paragraphs[0]?.slice(0, 40) || fileName,
        headings: [],
        paragraphs: paragraphs.length > 0 ? paragraphs : ['(空 RTF 文档)'],
        rawText: stripped
    }
}

function fallbackParseDoc(buffer: Buffer, fileName: string, format: OfficeFormat): DocumentModel {
    // 提取可读文本片段
    const str = buffer.toString('utf8').replace(/[^\x20-\x7E\u4e00-\u9fa5\r\n\t]/g, ' ')
    const lines = str
        .split(/[\r\n]+/)
        .map((l) => l.trim())
        .filter((l) => l.length > 4)

    return {
        type: 'document',
        format,
        fileName,
        title: fileName,
        headings: [],
        paragraphs: lines.length > 0 ? lines.slice(0, 50) : ['(二进制 Office 文档，已载入)'],
        rawText: lines.join('\n\n')
    }
}

function decodeXmlEntities(str: string): string {
    return str
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
}
