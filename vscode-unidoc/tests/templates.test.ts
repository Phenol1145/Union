import { describe, it } from 'node:test'
import * as assert from 'node:assert/strict'
import { createEmptyDocx, createEmptyXlsx, createEmptyPptx, createEmptyCsv } from '../src/office/officeTemplates'
import { parseDocx } from '../src/office/parsers/docxParser'
import { parseXlsx } from '../src/office/parsers/xlsxParser'
import { parsePptx } from '../src/office/parsers/pptxParser'
import { parseCsv } from '../src/office/parsers/csvParser'
import { SimpleZipReader } from '../src/office/zipReader'

describe('Unidoc Office Template Generators', () => {
    it('should generate a minimal docx parseable by parseDocx with heading and paragraph', () => {
        const buffer = createEmptyDocx('季度研究报告')
        assert.ok(Buffer.isBuffer(buffer))
        assert.ok(buffer.length > 0)

        // ZIP 结构与 OOXML 必备部件齐备
        const zip = new SimpleZipReader(buffer)
        const names = zip.getFileNames()
        for (const required of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml']) {
            assert.ok(names.includes(required), `docx 缺少部件: ${required}`)
        }

        const model = parseDocx(buffer, 'report.docx')
        assert.equal(model.type, 'document')
        assert.equal(model.format, 'docx')
        assert.equal(model.title, '季度研究报告')
        assert.ok(model.headings.length >= 1)
        assert.equal(model.headings[0].level, 1)
        assert.equal(model.headings[0].text, '季度研究报告')
        assert.ok(model.paragraphs.length >= 2)
        assert.match(model.rawText, /季度研究报告/)
    })

    it('should generate a docx with default title when omitted', () => {
        const buffer = createEmptyDocx()
        const model = parseDocx(buffer, 'default.docx')
        assert.equal(model.headings[0].text, '新建文档')
    })

    it('should generate a minimal xlsx parseable by parseXlsx with sheet and cells', () => {
        const buffer = createEmptyXlsx('财务表')
        assert.ok(Buffer.isBuffer(buffer))

        const zip = new SimpleZipReader(buffer)
        const names = zip.getFileNames()
        for (const required of [
            '[Content_Types].xml',
            '_rels/.rels',
            'xl/workbook.xml',
            'xl/_rels/workbook.xml.rels',
            'xl/sharedStrings.xml',
            'xl/worksheets/sheet1.xml'
        ]) {
            assert.ok(names.includes(required), `xlsx 缺少部件: ${required}`)
        }

        // 工作簿命名有效
        const workbookXml = zip.readText('xl/workbook.xml') || ''
        assert.match(workbookXml, /name="财务表"/)

        const model = parseXlsx(buffer, 'financial.xlsx')
        assert.equal(model.type, 'spreadsheet')
        assert.equal(model.format, 'xlsx')
        assert.equal(model.sheets.length, 1)
        // Wave 0.2.1：本地解析器现在读取 workbook.xml 声明的工作表名（编辑写回往返保真）
        assert.equal(model.sheets[0].name, '财务表')
        assert.ok(model.sheets[0].rows.length >= 1)
        assert.deepEqual(model.sheets[0].rows[0], ['列1', '列2', '列3', '列4'])
    })

    it('should generate an xlsx with custom headers', () => {
        const buffer = createEmptyXlsx('数据表', ['指标', '目标', '实际'])
        const model = parseXlsx(buffer, 'custom.xlsx')
        assert.deepEqual(model.sheets[0].rows[0], ['指标', '目标', '实际'])
    })

    it('should generate a minimal pptx parseable by parsePptx with slide and title', () => {
        const buffer = createEmptyPptx('产品战略发布')
        assert.ok(Buffer.isBuffer(buffer))

        const zip = new SimpleZipReader(buffer)
        const names = zip.getFileNames()
        for (const required of [
            '[Content_Types].xml',
            '_rels/.rels',
            'ppt/presentation.xml',
            'ppt/_rels/presentation.xml.rels',
            'ppt/slides/slide1.xml'
        ]) {
            assert.ok(names.includes(required), `pptx 缺少部件: ${required}`)
        }

        const model = parsePptx(buffer, 'deck.pptx')
        assert.equal(model.type, 'presentation')
        assert.equal(model.format, 'pptx')
        assert.equal(model.slides.length, 1)
        assert.equal(model.slides[0].index, 1)
        assert.equal(model.slides[0].title, '产品战略发布')
        assert.equal(model.title, '产品战略发布')
    })

    it('should generate a pptx with default slide title when omitted', () => {
        const buffer = createEmptyPptx()
        const model = parsePptx(buffer, 'default.pptx')
        assert.equal(model.slides[0].title, '新建演示文稿')
    })

    it('should generate a minimal UTF-8 CSV with headers parseable by parseCsv', () => {
        const csv = createEmptyCsv(['姓名', '部门', '职级'])
        assert.equal(typeof csv, 'string')

        const rows = parseCsv(csv)
        assert.equal(rows.length, 1)
        assert.deepEqual(rows[0], ['姓名', '部门', '职级'])
    })

    it('should generate a CSV with default headers when omitted', () => {
        const rows = parseCsv(createEmptyCsv())
        assert.deepEqual(rows[0], ['列1', '列2', '列3'])
    })

    it('should produce valid ZIP archives readable end-to-end by SimpleZipReader', () => {
        for (const buffer of [createEmptyDocx(), createEmptyXlsx(), createEmptyPptx()]) {
            const zip = new SimpleZipReader(buffer)
            const contentTypes = zip.readText('[Content_Types].xml')
            assert.ok(contentTypes)
            assert.match(contentTypes, /<Types /)
        }
    })
})
