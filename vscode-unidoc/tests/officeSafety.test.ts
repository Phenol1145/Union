import { afterEach, describe, it } from 'node:test'
import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
    assertWritableOutputPath,
    buildMinimalPdfBuffer,
    executeConfirmedOfficeExport,
    parsePdfPreview,
    renderOfficePreview,
} from '../src/office/officeSafety'
import { createEmptyDocx, createPptxFromSlides, createXlsxFromSheets } from '../src/office/officeTemplates'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
}

afterEach(() => {
    while (tempDirs.length > 0) {
        fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
})

describe('UniOffice Safety, Preview & Confirmed Export', () => {
    it('renders XSS-escaped previews for .docx, .xlsx, .pptx, .pdf, and .md', () => {
        const docx = createEmptyDocx('Quarterly <script>alert(1)</script> Report')
        const docxPreview = renderOfficePreview(docx, 'report.docx', 'nonce-1')
        assert.equal(docxPreview.kind, 'document')
        assert.ok(!docxPreview.html.includes('<script>alert(1)</script>'))
        assert.ok(docxPreview.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))

        const xlsx = createXlsxFromSheets([{ name: 'Data', rows: [['Metric', 'Val'], ['Score', '42']] }])
        const xlsxPreview = renderOfficePreview(xlsx, 'metrics.xlsx', 'nonce-2')
        assert.equal(xlsxPreview.kind, 'spreadsheet')
        assert.equal(xlsxPreview.summary.sheets, 1)
        assert.ok(xlsxPreview.html.includes('Score'))

        const pptx = createPptxFromSlides([{ index: 1, title: 'Deck <img onerror=x>', bullets: ['Point A'] }])
        const pptxPreview = renderOfficePreview(pptx, 'deck.pptx', 'nonce-3')
        assert.equal(pptxPreview.kind, 'presentation')
        assert.ok(!pptxPreview.html.includes('<img onerror=x>'))

        const pdf = buildMinimalPdfBuffer('Sample PDF', ['Hello UniOffice PDF'])
        const pdfMeta = parsePdfPreview(pdf, 'sample.pdf')
        assert.equal(pdfMeta.pageCount, 1)
        assert.equal(pdfMeta.title, 'Sample PDF')
        const pdfPreview = renderOfficePreview(pdf, 'sample.pdf', 'nonce-4')
        assert.equal(pdfPreview.kind, 'pdf')
        assert.ok(pdfPreview.html.includes('Hello UniOffice PDF'))

        const mdPreview = renderOfficePreview(Buffer.from('# Heading\n\nBody <script>x</script>', 'utf8'), 'note.md', 'nonce-5')
        assert.equal(mdPreview.kind, 'markdown')
        assert.ok(!mdPreview.html.includes('<script>x</script>'))
    })

    it('requires explicit confirmation before export and supports confirmed .xlsx/.csv reopen', async () => {
        const ws = makeTempDir('unioffice-export-')
        const outCsv = path.join(ws, 'exported.csv')
        const unconfirmed = await executeConfirmedOfficeExport({
            sourceFileName: 'workbook.xlsx',
            targetFormat: 'csv',
            outputPath: outCsv,
            sheets: [
                { name: 'Sheet1', rows: [['Item', 'Qty'], ['Total', '=SUM(B1:B1)']] },
                { name: 'Sheet2', rows: [['Extra']] },
            ],
            confirmed: false,
            allowedRoot: ws,
        })
        assert.equal(unconfirmed.ok, false)
        assert.equal(unconfirmed.confirmationRequired, true)
        assert.equal(unconfirmed.errorCode, 'CONFIRMATION_REQUIRED')
        assert.equal(unconfirmed.plan.lossyWarnings.length, 2)
        assert.equal(fs.existsSync(outCsv), false)

        const outXlsx = path.join(ws, 'exported.xlsx')
        const confirmed = await executeConfirmedOfficeExport({
            sourceFileName: 'workbook.xlsx',
            targetFormat: 'xlsx',
            outputPath: outXlsx,
            sheets: [{ name: 'Budget', rows: [['Item', 'Amount'], ['Server', '120']] }],
            confirmed: true,
            allowedRoot: ws,
        })
        assert.equal(confirmed.ok, true)
        assert.match(confirmed.sha256 ?? '', /^[0-9a-f]{64}$/)
        const reopened = renderOfficePreview(fs.readFileSync(outXlsx), 'exported.xlsx')
        assert.equal(reopened.kind, 'spreadsheet')
        assert.ok(reopened.html.includes('Budget'))
        assert.ok(reopened.html.includes('120'))
    })

    it('rejects read-only files and unsafe path traversal', async () => {
        const ws = makeTempDir('unioffice-ro-')
        const roFile = path.join(ws, 'locked.xlsx')
        fs.writeFileSync(roFile, 'locked', 'utf8')
        fs.chmodSync(roFile, 0o444)

        try {
            assert.throws(
                () => assertWritableOutputPath(path.join(ws, '..', 'escape.xlsx'), ws),
                { code: 'UNSAFE_PATH' },
            )
            assert.throws(
                () => assertWritableOutputPath('../escape.xlsx', ws),
                { code: 'UNSAFE_PATH' },
            )
            const roExport = await executeConfirmedOfficeExport({
                sourceFileName: 'src.xlsx',
                targetFormat: 'xlsx',
                outputPath: roFile,
                confirmed: true,
                allowedRoot: ws,
            })
            assert.equal(roExport.ok, false)
            assert.equal(roExport.errorCode, 'READ_ONLY_PATH')
            assert.equal(fs.readFileSync(roFile, 'utf8'), 'locked')
        } finally {
            fs.chmodSync(roFile, 0o644)
        }
    })
})
