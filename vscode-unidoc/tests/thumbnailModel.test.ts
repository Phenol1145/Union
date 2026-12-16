import { describe, it } from 'node:test'
import * as assert from 'node:assert/strict'
import {
    buildDocumentLayout,
    buildDocumentThumbnails,
    buildPresentationThumbnails,
    buildSpreadsheetThumbnails,
    buildUnidocThumbnails,
    clampThumbnailIndex,
    computeCenteredScrollLeft,
    formatRelativePosition,
    isBracketNextKey,
    isBracketPrevKey,
    stepThumbnailIndex
} from '../src/views/thumbnailModel'
import type { DocumentModel, PresentationModel, SpreadsheetModel } from '../src/office/types'
import type { UnidocDocument } from '../src/core/types'

describe('UniOffice 缩略图与导航纯模型（thumbnailModel）', () => {
    it('buildDocumentThumbnails：按标题顺序匹配章节并统计段数，含前置段落与回退分片', () => {
        const docWithHeadings: DocumentModel = {
            type: 'document',
            format: 'docx',
            fileName: 'report.docx',
            title: '年度报告',
            headings: [
                { level: 1, text: '第一章 背景' },
                { level: 2, text: '第二章 方法' }
            ],
            paragraphs: [
                '第一章 背景',
                '背景第一段。',
                '背景第二段。',
                '第二章 方法',
                '方法细节说明。'
            ],
            rawText: ''
        }
        const thumbs = buildDocumentThumbnails(docWithHeadings)
        assert.equal(thumbs.length, 2)
        assert.equal(thumbs[0].kind, 'section')
        assert.equal(thumbs[0].badge, 'H1')
        assert.equal(thumbs[0].title, '第一章 背景')
        assert.equal(thumbs[0].meta, '2段')
        assert.match(thumbs[0].preview, /背景第一段/)

        assert.equal(thumbs[1].badge, 'H2')
        assert.equal(thumbs[1].meta, '1段')

        const layout = buildDocumentLayout(docWithHeadings)
        assert.equal(layout.items.length, 5)
        assert.equal(layout.items[0].thumbIndex, 0)
        assert.equal(layout.items[3].thumbIndex, 1)

        // 回退路径：headings 未命中 paragraphs 时均匀分片
        const unmatchedDoc: DocumentModel = {
            type: 'document',
            format: 'docx',
            fileName: 'fallback.docx',
            title: 'Fallback',
            headings: [
                { level: 1, text: '未知章节 A' },
                { level: 2, text: '未知章节 B' }
            ],
            paragraphs: ['P1', 'P2', 'P3'],
            rawText: ''
        }
        const fallbackThumbs = buildDocumentThumbnails(unmatchedDoc)
        assert.equal(fallbackThumbs.length, 2)
        assert.equal(fallbackThumbs[0].meta, '2段')
        assert.equal(fallbackThumbs[1].meta, '1段')
    })

    it('buildDocumentThumbnails：无标题时按约 6 段分页，空文档至少保留 P1', () => {
        const longDoc: DocumentModel = {
            type: 'document',
            format: 'docx',
            fileName: 'plain.docx',
            title: '纯正文',
            headings: [],
            paragraphs: ['1', '2', '3', '4', '5', '6', '7', '8'],
            rawText: ''
        }
        const pages = buildDocumentThumbnails(longDoc)
        assert.equal(pages.length, 2)
        assert.equal(pages[0].badge, 'P1')
        assert.equal(pages[0].meta, '6段')
        assert.equal(pages[1].badge, 'P2')
        assert.equal(pages[1].meta, '2段')

        const emptyDoc: DocumentModel = {
            type: 'document',
            format: 'docx',
            fileName: 'empty.docx',
            title: '空',
            headings: [],
            paragraphs: [],
            rawText: ''
        }
        const emptyPages = buildDocumentThumbnails(emptyDoc)
        assert.equal(emptyPages.length, 1)
        assert.equal(emptyPages[0].badge, 'P1')
        assert.equal(emptyPages[0].title, '正文页 1')
    })

    it('buildSpreadsheetThumbnails：按工作表生成卡片、首行预览与行列维度', () => {
        const sheetModel: SpreadsheetModel = {
            type: 'spreadsheet',
            format: 'xlsx',
            fileName: 'metrics.xlsx',
            sheets: [
                { name: '总览', rows: [['指标', 'Q1', 'Q2'], ['延迟', '4.2ms', '3.8ms']] },
                { name: '空表', rows: [] }
            ]
        }
        const thumbs = buildSpreadsheetThumbnails(sheetModel)
        assert.equal(thumbs.length, 2)
        assert.equal(thumbs[0].kind, 'sheet')
        assert.equal(thumbs[0].badge, '表1')
        assert.equal(thumbs[0].title, '总览')
        assert.equal(thumbs[0].preview, '指标 | Q1 | Q2')
        assert.equal(thumbs[0].meta, '2行×3列')

        assert.equal(thumbs[1].badge, '表2')
        assert.equal(thumbs[1].preview, '(空工作表)')
        assert.equal(thumbs[1].meta, '0行×0列')
    })

    it('buildPresentationThumbnails：按幻灯片生成 S1..Sn 卡片、前两条要点与要点数', () => {
        const pptModel: PresentationModel = {
            type: 'presentation',
            format: 'pptx',
            fileName: 'deck.pptx',
            title: '汇报',
            slides: [
                { index: 1, title: '开篇', bullets: ['背景介绍', '问题定义', '额外要点'] },
                { index: 2, title: '', bullets: [], notes: '口头补充' }
            ]
        }
        const thumbs = buildPresentationThumbnails(pptModel)
        assert.equal(thumbs.length, 2)
        assert.equal(thumbs[0].kind, 'slide')
        assert.equal(thumbs[0].badge, 'S1')
        assert.equal(thumbs[0].title, '开篇')
        assert.equal(thumbs[0].preview, '背景介绍 · 问题定义')
        assert.equal(thumbs[0].meta, '3要点')

        assert.equal(thumbs[1].badge, 'S2')
        assert.equal(thumbs[1].title, '幻灯片 2')
        assert.equal(thumbs[1].preview, '口头补充')
        assert.equal(thumbs[1].meta, '0要点')
    })

    it('buildUnidocThumbnails：有标题按章节分组，无标题逐块，空文档至少保留 B1', () => {
        const udocWithHeadings: UnidocDocument = {
            version: 1,
            id: 'd1',
            title: '长文',
            createdAt: 1,
            updatedAt: 1,
            blocks: [
                { id: 'b1', type: 'heading', content: '概述', meta: { level: 1 } },
                { id: 'b2', type: 'paragraph', content: '第一段说明' },
                { id: 'b3', type: 'heading', content: '细节', meta: { level: 2 } }
            ]
        }
        const secThumbs = buildUnidocThumbnails(udocWithHeadings)
        assert.equal(secThumbs.length, 2)
        assert.equal(secThumbs[0].badge, 'H1')
        assert.equal(secThumbs[0].meta, '2块')
        assert.equal(secThumbs[1].badge, 'H2')

        const udocNoHeadings: UnidocDocument = {
            version: 1,
            id: 'd2',
            title: '无标题',
            createdAt: 1,
            updatedAt: 1,
            blocks: [{ id: 'b1', type: 'paragraph', content: '独立段落' }]
        }
        const blockThumbs = buildUnidocThumbnails(udocNoHeadings)
        assert.equal(blockThumbs.length, 1)
        assert.equal(blockThumbs[0].badge, 'B1')

        const emptyUnidoc: UnidocDocument = {
            version: 1,
            id: 'd3',
            title: '空白长文',
            createdAt: 1,
            updatedAt: 1,
            blocks: []
        }
        const emptyThumbs = buildUnidocThumbnails(emptyUnidoc)
        assert.equal(emptyThumbs.length, 1)
        assert.equal(emptyThumbs[0].badge, 'B1')
        assert.equal(emptyThumbs[0].title, '空白长文')
    })

    it('索引钳制、步进、居中滚动、相对位置文案与中英文括号快捷键识别', () => {
        assert.equal(clampThumbnailIndex(-3, 5), 0)
        assert.equal(clampThumbnailIndex(10, 5), 4)
        assert.equal(clampThumbnailIndex(2, 0), 0)

        assert.equal(stepThumbnailIndex(0, -1, 5), 0)
        assert.equal(stepThumbnailIndex(0, 1, 5), 1)
        assert.equal(stepThumbnailIndex(4, 1, 5), 4)
        assert.equal(stepThumbnailIndex(0, 1, 0), 0)

        assert.equal(computeCenteredScrollLeft(200, 100, 400, 1000), 50)
        assert.equal(computeCenteredScrollLeft(10, 100, 400, 1000), 0)
        assert.equal(computeCenteredScrollLeft(900, 100, 400, 1000), 600)

        assert.equal(formatRelativePosition(0, 0), '0 / 0')
        assert.equal(formatRelativePosition(1, 8), '2 / 8')
        assert.equal(formatRelativePosition(99, 8), '8 / 8')

        assert.equal(isBracketPrevKey({ key: '[' }), true)
        assert.equal(isBracketPrevKey({ key: '【' }), true)
        assert.equal(isBracketPrevKey({ code: 'BracketLeft', shiftKey: false }), true)
        assert.equal(isBracketPrevKey({ key: '{', code: 'BracketLeft', shiftKey: true }), false)

        assert.equal(isBracketNextKey({ key: ']' }), true)
        assert.equal(isBracketNextKey({ key: '】' }), true)
        assert.equal(isBracketNextKey({ code: 'BracketRight', shiftKey: false }), true)
        assert.equal(isBracketNextKey({ key: '}', code: 'BracketRight', shiftKey: true }), false)
    })
})
