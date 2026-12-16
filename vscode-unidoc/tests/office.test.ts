import { describe, it } from 'node:test'
import * as assert from 'node:assert/strict'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import {
    detectOfficeFormat,
    detectOfficeType,
    parseOfficeBuffer,
    buildSheetDatasetPayload,
    buildLiteratureExcerptPayload
} from '../src/office/officeDispatcher'
import { parseCsv, serializeCsv } from '../src/office/parsers/csvParser'

describe('Unidoc Office Suite Hub Engine', () => {
    it('should correctly detect office formats and file types', () => {
        // Document formats
        assert.equal(detectOfficeFormat('report.docx'), 'docx')
        assert.equal(detectOfficeType('report.docx'), 'document')
        assert.equal(detectOfficeFormat('legacy.doc'), 'doc')
        assert.equal(detectOfficeType('legacy.doc'), 'document')
        assert.equal(detectOfficeFormat('notes.rtf'), 'rtf')
        assert.equal(detectOfficeType('notes.rtf'), 'document')
        assert.equal(detectOfficeFormat('open.odt'), 'odt')
        assert.equal(detectOfficeType('open.odt'), 'document')

        // Spreadsheet formats
        assert.equal(detectOfficeFormat('financial.xlsx'), 'xlsx')
        assert.equal(detectOfficeType('financial.xlsx'), 'spreadsheet')
        assert.equal(detectOfficeFormat('summary.xls'), 'xls')
        assert.equal(detectOfficeType('summary.xls'), 'spreadsheet')
        assert.equal(detectOfficeFormat('data.csv'), 'csv')
        assert.equal(detectOfficeType('data.csv'), 'spreadsheet')

        // Presentation formats
        assert.equal(detectOfficeFormat('pitch.pptx'), 'pptx')
        assert.equal(detectOfficeType('pitch.pptx'), 'presentation')
        assert.equal(detectOfficeFormat('slides.ppt'), 'ppt')
        assert.equal(detectOfficeType('slides.ppt'), 'presentation')

        // Native Unidoc formats
        assert.equal(detectOfficeFormat('spec.udoc'), 'udoc')
        assert.equal(detectOfficeType('spec.udoc'), 'native')
        assert.equal(detectOfficeFormat('doc.md'), 'md')
        assert.equal(detectOfficeType('doc.md'), 'native')
    })

    it('should parse RFC 4180 CSV correctly with quotes, commas and newlines', () => {
        const csvContent = `id,name,description,revenue\n1,"Alpha, Inc.","Core ""A"" enterprise",120000\n2,Beta Corp,"Line 1\nLine 2",85000`
        const rows = parseCsv(csvContent)

        assert.equal(rows.length, 3)
        assert.deepEqual(rows[0], ['id', 'name', 'description', 'revenue'])
        assert.equal(rows[1][1], 'Alpha, Inc.')
        assert.equal(rows[1][2], 'Core "A" enterprise')
        assert.equal(rows[2][2], 'Line 1\nLine 2')

        const serialized = serializeCsv(rows)
        const roundtrip = parseCsv(serialized)
        assert.deepEqual(roundtrip, rows)
    })

    it('should parse CSV buffer via officeDispatcher into SpreadsheetModel', () => {
        const csvData = Buffer.from('Quarter,Target,Actual\nQ1,100,105\nQ2,120,130', 'utf8')
        const model = parseOfficeBuffer(csvData, 'kpi_report.csv')

        assert.equal(model.type, 'spreadsheet')
        assert.equal(model.format, 'csv')
        assert.equal(model.sheets.length, 1)
        assert.equal(model.sheets[0].rows.length, 3)
        assert.deepEqual(model.sheets[0].rows[0], ['Quarter', 'Target', 'Actual'])
    })

    it('should parse RTF buffer via officeDispatcher into DocumentModel', () => {
        const rtfData = Buffer.from('{\\rtf1\\ansi\\b Project Roadmap\\b0\\par This is the executive summary paragraph.\\par}', 'utf8')
        const model = parseOfficeBuffer(rtfData, 'roadmap.rtf')

        assert.equal(model.type, 'document')
        assert.equal(model.format, 'rtf')
        assert.ok(model.paragraphs.length >= 1)
        assert.match(model.rawText, /Project Roadmap/)
    })

    it('should bridge sheet to remote tables dataset payload', async () => {
        const sheet = {
            name: 'Q3_Financials',
            rows: [
                ['Metric', 'Target', 'Status'],
                ['ARR', '$10M', 'Exceeded'],
                ['NDR', '125%', 'Normal']
            ]
        }

        const { id, payload } = buildSheetDatasetPayload('q3_fin', sheet as never)
        assert.equal(id, 'q3_fin')
        assert.equal(payload.category, 'tables')
        assert.deepEqual(payload.columns, ['Metric', 'Target', 'Status'])
        assert.equal((payload.rows as unknown[][]).length, 2)
        assert.deepEqual((payload.rows as unknown[][])[0], ['ARR', '$10M', 'Exceeded'])
    })

    it('should bridge text excerpt to remote literature payload', async () => {
        const docTitle = 'Annual Tech Strategy.docx'
        const snippet = 'Our decentralized block topology ensures continuous bi-directional sync.'

        const payload = buildLiteratureExcerptPayload(docTitle, snippet)
        assert.equal(payload.category, 'literature')
        assert.equal(payload.sourceDoc, docTitle)
        assert.equal(payload.snippet, snippet)
        assert.match(String(payload.id), /^excerpt_/)
    })
})
