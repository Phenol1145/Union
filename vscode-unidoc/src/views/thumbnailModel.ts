/**
 * UniOffice 缩略导航与活跃会话纯模型（零 vscode 依赖，可被 node --test 与 Webview 共用）
 */
import type { UnidocDocument } from '../core/types'
import type { DocumentModel, PresentationModel, SpreadsheetModel } from '../office/types'

export type ActiveEditorKind = 'document' | 'spreadsheet' | 'presentation' | 'unidoc' | 'none'

export interface ThumbnailEntry {
    index: number
    kind: 'page' | 'section' | 'sheet' | 'slide' | 'block'
    badge: string
    title: string
    preview: string
    meta?: string
}

export interface ActiveCellInfo {
    sheetIndex: number
    sheetName: string
    row: number
    col: number
    address: string
    value: string
}

export interface OfficeActiveSessionState {
    sessionId: string
    filePath: string
    fileName: string
    kind: ActiveEditorKind
    format: string
    backend: 'libreoffice' | 'local' | 'native'
    editable: boolean
    editMode: boolean
    dirty: boolean
    thumbnails: ThumbnailEntry[]
    activeThumbnailIndex: number
    activeCell?: ActiveCellInfo
    sheetCount?: number
    isCsv?: boolean
    slideTitle?: string
    docBlockCount?: number
}

export interface OfficeToolbarCommand {
    command: string
    payload?: Record<string, unknown>
}

export interface DocumentSectionItem {
    thumbIndex: number
    type: 'heading' | 'paragraph'
    level?: number
    text: string
}

const DOC_PAGE_SIZE = 6
const PREVIEW_MAX_CHARS = 76

function truncateText(text: string, maxChars: number = PREVIEW_MAX_CHARS): string {
    const clean = text.replace(/\s+/g, ' ').trim()
    if (!clean) return ''
    return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}...` : clean
}

function joinPreview(items: string[], separator: string = ' · ', fallback: string = ''): string {
    const cleaned = items.map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
    if (cleaned.length === 0) return fallback
    return truncateText(cleaned.slice(0, 2).join(separator))
}

/**
 * 将 DocumentModel 拆解为章节/分页缩略图与带 thumbIndex 映射的渲染块序列，
 * 确保侧边/底部缩略图索引与编辑器正文 DOM 块 1:1 对齐。
 */
export function buildDocumentLayout(model: DocumentModel): {
    thumbnails: ThumbnailEntry[]
    items: DocumentSectionItem[]
} {
    const paragraphs = Array.isArray(model.paragraphs) ? model.paragraphs : []
    const headings = Array.isArray(model.headings) ? model.headings : []

    if (headings.length > 0) {
        let searchFrom = 0
        const matchedIndices: number[] = []
        let allMatched = true
        for (const h of headings) {
            const target = h.text.trim()
            let found = -1
            for (let i = searchFrom; i < paragraphs.length; i++) {
                if (paragraphs[i].trim() === target) {
                    found = i
                    break
                }
            }
            if (found === -1) {
                allMatched = false
                break
            }
            matchedIndices.push(found)
            searchFrom = found + 1
        }

        if (allMatched && matchedIndices.length === headings.length) {
            const thumbnails: ThumbnailEntry[] = []
            const items: DocumentSectionItem[] = []

            // 若首个标题之前存在前置段落，归入第 0 个章节并计入段落数
            const firstStart = matchedIndices[0]
            for (let p = 0; p < firstStart; p++) {
                items.push({ thumbIndex: 0, type: 'paragraph', text: paragraphs[p] })
            }

            for (let k = 0; k < headings.length; k++) {
                const h = headings[k]
                const start = matchedIndices[k]
                const end = k + 1 < matchedIndices.length ? matchedIndices[k + 1] : paragraphs.length
                const bodyParas = paragraphs.slice(start + 1, end)
                const level = Math.min(6, Math.max(1, h.level || 1))
                const preambleCount = k === 0 ? firstStart : 0
                const sectionParaCount = bodyParas.length + preambleCount

                items.push({ thumbIndex: k, type: 'heading', level, text: h.text })
                for (const bp of bodyParas) {
                    items.push({ thumbIndex: k, type: 'paragraph', text: bp })
                }

                const previewParas = k === 0 && firstStart > 0
                    ? [...paragraphs.slice(0, firstStart), ...bodyParas]
                    : bodyParas

                thumbnails.push({
                    index: k,
                    kind: 'section',
                    badge: `H${level}`,
                    title: h.text.trim() || `章节 ${k + 1}`,
                    preview: joinPreview(previewParas, ' ', h.text.trim() || '(空章节)'),
                    meta: `${sectionParaCount}段`
                })
            }

            return { thumbnails, items }
        }

        // 回退：标题未在 paragraphs 中逐条匹配时，均匀分配段落到各标题卡片
        const thumbnails: ThumbnailEntry[] = []
        const items: DocumentSectionItem[] = []
        const chunkSize = paragraphs.length > 0 ? Math.ceil(paragraphs.length / headings.length) : 0

        for (let k = 0; k < headings.length; k++) {
            const h = headings[k]
            const level = Math.min(6, Math.max(1, h.level || 1))
            const start = k * chunkSize
            const slice = chunkSize > 0 ? paragraphs.slice(start, start + chunkSize) : []

            items.push({ thumbIndex: k, type: 'heading', level, text: h.text })
            for (const p of slice) {
                items.push({ thumbIndex: k, type: 'paragraph', text: p })
            }

            thumbnails.push({
                index: k,
                kind: 'section',
                badge: `H${level}`,
                title: h.text.trim() || `章节 ${k + 1}`,
                preview: joinPreview(slice, ' ', h.text.trim() || '(空章节)'),
                meta: `${slice.length}段`
            })
        }

        return { thumbnails, items }
    }

    // 无标题结构时，按每页约 6 段分页
    if (paragraphs.length === 0) {
        return {
            thumbnails: [
                {
                    index: 0,
                    kind: 'page',
                    badge: 'P1',
                    title: '正文页 1',
                    preview: '(空白文档)',
                    meta: '0段'
                }
            ],
            items: []
        }
    }

    const thumbnails: ThumbnailEntry[] = []
    const items: DocumentSectionItem[] = []
    const pageCount = Math.ceil(paragraphs.length / DOC_PAGE_SIZE)

    for (let page = 0; page < pageCount; page++) {
        const start = page * DOC_PAGE_SIZE
        const chunk = paragraphs.slice(start, start + DOC_PAGE_SIZE)
        for (const p of chunk) {
            items.push({ thumbIndex: page, type: 'paragraph', text: p })
        }
        thumbnails.push({
            index: page,
            kind: 'page',
            badge: `P${page + 1}`,
            title: `正文页 ${page + 1}`,
            preview: joinPreview(chunk, ' ', '(空白页)'),
            meta: `${chunk.length}段`
        })
    }

    return { thumbnails, items }
}

export function buildDocumentThumbnails(model: DocumentModel): ThumbnailEntry[] {
    return buildDocumentLayout(model).thumbnails
}

export function buildSpreadsheetThumbnails(model: SpreadsheetModel): ThumbnailEntry[] {
    const sheets = Array.isArray(model.sheets) ? model.sheets : []
    return sheets.map((sheet, idx) => {
        const rows = Array.isArray(sheet.rows) ? sheet.rows : []
        const maxCol = rows.reduce((max, r) => Math.max(max, r.length), 0)
        const firstNonEmpty = rows.find((row) => row.some((cell) => String(cell ?? '').trim() !== ''))
        const preview = firstNonEmpty
            ? truncateText(
                  firstNonEmpty
                      .map((cell) => String(cell ?? '').trim())
                      .filter(Boolean)
                      .join(' | ')
              )
            : '(空工作表)'
        return {
            index: idx,
            kind: 'sheet',
            badge: `表${idx + 1}`,
            title: sheet.name?.trim() || `Sheet${idx + 1}`,
            preview,
            meta: `${rows.length}行×${maxCol}列`
        }
    })
}

export function buildPresentationThumbnails(model: PresentationModel): ThumbnailEntry[] {
    const slides = Array.isArray(model.slides) ? model.slides : []
    return slides.map((slide, idx) => {
        const bullets = Array.isArray(slide.bullets) ? slide.bullets : []
        const fallback = slide.notes?.trim() ? truncateText(slide.notes) : '(无要点)'
        return {
            index: idx,
            kind: 'slide',
            badge: `S${idx + 1}`,
            title: slide.title?.trim() || `幻灯片 ${idx + 1}`,
            preview: joinPreview(bullets, ' · ', fallback),
            meta: `${bullets.length}要点`
        }
    })
}

export function buildUnidocLayout(doc: UnidocDocument): {
    thumbnails: ThumbnailEntry[]
    blockThumbIndices: number[]
} {
    const blocks = Array.isArray(doc.blocks) ? doc.blocks : []
    if (blocks.length === 0) {
        return {
            thumbnails: [
                {
                    index: 0,
                    kind: 'block',
                    badge: 'B1',
                    title: doc.title?.trim() || '未命名文档',
                    preview: '(空白文档)',
                    meta: '0块'
                }
            ],
            blockThumbIndices: []
        }
    }

    const hasHeading = blocks.some((b) => b.type === 'heading')
    if (hasHeading) {
        const thumbnails: ThumbnailEntry[] = []
        const blockThumbIndices: number[] = new Array(blocks.length).fill(0)

        let currentSectionIdx = -1
        let currentBuckets: {
            kind: 'block' | 'section'
            badge: string
            title: string
            snippets: string[]
            count: number
        }[] = []

        blocks.forEach((b, idx) => {
            if (b.type === 'heading') {
                const level = Math.min(6, Math.max(1, Number(b.meta?.level) || 1))
                currentSectionIdx = currentBuckets.length
                currentBuckets.push({
                    kind: 'section',
                    badge: `H${level}`,
                    title: b.content?.trim() || `章节 ${currentSectionIdx + 1}`,
                    snippets: [],
                    count: 1
                })
                blockThumbIndices[idx] = currentSectionIdx
            } else {
                if (currentSectionIdx === -1) {
                    currentSectionIdx = 0
                    currentBuckets.push({
                        kind: 'block',
                        badge: 'B1',
                        title: doc.title?.trim() || '导言',
                        snippets: [],
                        count: 0
                    })
                }
                const bucket = currentBuckets[currentSectionIdx]
                bucket.count += 1
                const text = b.content?.trim() || b.meta?.caption || b.live?.targetId || ''
                if (text) bucket.snippets.push(String(text))
                blockThumbIndices[idx] = currentSectionIdx
            }
        })

        currentBuckets.forEach((bucket, idx) => {
            thumbnails.push({
                index: idx,
                kind: bucket.kind,
                badge: bucket.badge,
                title: bucket.title,
                preview: joinPreview(bucket.snippets, ' · ', bucket.title),
                meta: `${bucket.count}块`
            })
        })

        return { thumbnails, blockThumbIndices }
    }

    const blockThumbIndices: number[] = []
    const thumbnails: ThumbnailEntry[] = blocks.map((b, idx) => {
        blockThumbIndices.push(idx)
        const titleCandidate = b.meta?.caption || b.live?.targetId || b.content?.trim() || b.type
        const previewCandidate = b.content?.trim() || b.live?.protocolUri || `(${b.type})`
        return {
            index: idx,
            kind: 'block',
            badge: `B${idx + 1}`,
            title: truncateText(String(titleCandidate), 28) || `块 ${idx + 1}`,
            preview: truncateText(String(previewCandidate)),
            meta: b.type
        }
    })

    return { thumbnails, blockThumbIndices }
}

export function buildUnidocThumbnails(doc: UnidocDocument): ThumbnailEntry[] {
    return buildUnidocLayout(doc).thumbnails
}

export function clampThumbnailIndex(index: number, total: number): number {
    if (!Number.isFinite(total) || total <= 0) return 0
    if (!Number.isFinite(index)) return 0
    const maxIndex = Math.floor(total) - 1
    return Math.max(0, Math.min(maxIndex, Math.trunc(index)))
}

export function stepThumbnailIndex(current: number, delta: -1 | 1, total: number): number {
    if (!Number.isFinite(total) || total <= 0) return 0
    const safeCurrent = clampThumbnailIndex(current, total)
    return clampThumbnailIndex(safeCurrent + delta, total)
}

export function computeCenteredScrollLeft(
    itemLeft: number,
    itemWidth: number,
    viewportWidth: number,
    scrollWidth: number
): number {
    if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return 0
    const maxScroll = Math.max(0, (Number.isFinite(scrollWidth) ? scrollWidth : 0) - viewportWidth)
    const target = itemLeft + itemWidth / 2 - viewportWidth / 2
    if (!Number.isFinite(target)) return 0
    return Math.max(0, Math.min(maxScroll, target))
}

export function formatRelativePosition(activeIndex: number, total: number): string {
    if (!Number.isFinite(total) || total <= 0) return '0 / 0'
    const safeTotal = Math.floor(total)
    return `${clampThumbnailIndex(activeIndex, safeTotal) + 1} / ${safeTotal}`
}

export function isBracketPrevKey(e: { key?: string; code?: string; shiftKey?: boolean }): boolean {
    return e.key === '[' || e.key === '【' || (e.code === 'BracketLeft' && !e.shiftKey)
}

export function isBracketNextKey(e: { key?: string; code?: string; shiftKey?: boolean }): boolean {
    return e.key === ']' || e.key === '】' || (e.code === 'BracketRight' && !e.shiftKey)
}
