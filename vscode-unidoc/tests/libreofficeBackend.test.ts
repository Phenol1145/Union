import { describe, it } from 'node:test'
import * as assert from 'node:assert/strict'
import type {
    OfficeIndexPointersResult,
    OfficeInspectResult,
    OfficeParsedDocument
} from '@uni/gateway-client'
import {
    LIBREOFFICE_INSPECTABLE_EXTENSIONS,
    indexDocumentPointersWithGateway,
    inspectOfficeDocument,
    minimalModelFor,
    officeInspectToModel,
    officeParsedToModel,
    parseDocumentWithGatewayFallback,
    pickConvertTargetFormats,
    safeParseOfficeBuffer,
    shouldTryLibreOfficeInspect,
    type OfficeRpcLike
} from '../src/office/backendRouting'
import { detectOfficeFormat, detectOfficeType } from '../src/office/officeDispatcher'
import type { DocumentModel, SpreadsheetModel } from '../src/office/types'

function makeStubOffice(behavior: {
    inspectImpl?: (params: { contentBase64?: string; fileName: string; sofficePath?: string }) => Promise<OfficeInspectResult>
} = {}): OfficeRpcLike & { calls: Array<{ fileName: string; contentBase64?: string; sofficePath?: string }> } {
    const calls: Array<{ fileName: string; contentBase64?: string; sofficePath?: string }> = []
    return {
        calls,
        inspect: async (params) => {
            calls.push(params)
            if (behavior.inspectImpl) return behavior.inspectImpl(params)
            throw new Error('stub inspect failure')
        },
        renderPreview: async () => ({ ok: true, format: 'html', html: '<html></html>' }),
        convert: async () => ({ ok: true, dataBase64: 'aGVsbG8=', format: 'pdf', cached: false })
    }
}

const DOC_INSPECT: OfficeInspectResult = {
    ok: true,
    kind: 'document',
    fileName: 'report.docx',
    backend: 'libreoffice',
    durationMs: 900,
    cached: false,
    document: {
        title: 'Remote Title',
        headings: [
            { level: 1, text: 'Chapter One' },
            { level: 2, text: 'Chapter Two' }
        ],
        paragraphs: ['Para one.', 'Para two.'],
        rawText: 'Para one.\nPara two.',
        htmlPreview: '<html><body>x</body></html>'
    }
}

const SHEET_INSPECT: OfficeInspectResult = {
    ok: true,
    kind: 'spreadsheet',
    fileName: 'book.xlsx',
    backend: 'libreoffice',
    durationMs: 1100,
    cached: false,
    spreadsheet: {
        sheets: [
            { name: 'Alpha', rows: [['id', 'val'], ['a1', '42']] },
            { name: 'Beta', rows: [['only']] }
        ]
    }
}

const SLIDES_INSPECT: OfficeInspectResult = {
    ok: true,
    kind: 'presentation',
    fileName: 'deck.pptx',
    backend: 'libreoffice',
    durationMs: 1300,
    cached: false,
    presentation: {
        title: 'Roadmap Vision',
        slides: [
            { index: 1, title: 'Roadmap Vision', bullets: ['Bullet one', 'Bullet two'] },
            { index: 2, title: 'Metrics', bullets: ['Retention up'], notes: 'speaker notes' }
        ]
    }
}

describe('Unidoc LibreOffice 后端路由（backendRouting）', () => {
    it('ods / odp 纳入本地格式识别矩阵', () => {
        assert.equal(detectOfficeFormat('ledger.ods'), 'ods')
        assert.equal(detectOfficeType('ledger.ods'), 'spreadsheet')
        assert.equal(detectOfficeFormat('slides.odp'), 'odp')
        assert.equal(detectOfficeType('slides.odp'), 'presentation')
    })

    it('shouldTryLibreOfficeInspect：off 关闭、非矩阵扩展名跳过、矩阵内全部尝试', () => {
        for (const ext of ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'csv']) {
            assert.equal(shouldTryLibreOfficeInspect(`file.${ext}`, 'auto'), true, ext)
            assert.equal(shouldTryLibreOfficeInspect(`file.${ext}`, 'always'), true, ext)
        }
        assert.equal(shouldTryLibreOfficeInspect('report.docx', 'off'), false)
        assert.equal(shouldTryLibreOfficeInspect('note.md', 'auto'), false)
        assert.equal(shouldTryLibreOfficeInspect('spec.udoc', 'auto'), false)
        assert.equal(shouldTryLibreOfficeInspect('archive.xyz', 'always'), false)
        assert.equal(LIBREOFFICE_INSPECTABLE_EXTENSIONS.has('odp'), true)
    })

    it('officeInspectToModel：远端 document/spreadsheet/presentation 三态映射', () => {
        const doc = officeInspectToModel(DOC_INSPECT, 'report.docx')
        assert.equal(doc.type, 'document')
        assert.equal(doc.title, 'Remote Title')
        assert.deepEqual(doc.headings.map((h) => [h.level, h.text]), [[1, 'Chapter One'], [2, 'Chapter Two']])
        assert.deepEqual(doc.paragraphs, ['Para one.', 'Para two.'])

        const sheet = officeInspectToModel(SHEET_INSPECT, 'book.xlsx')
        assert.equal(sheet.type, 'spreadsheet')
        assert.deepEqual(sheet.sheets.map((s) => s.name), ['Alpha', 'Beta'])
        assert.deepEqual(sheet.sheets[0].rows[1], ['a1', '42'])

        const slides = officeInspectToModel(SLIDES_INSPECT, 'deck.pptx')
        assert.equal(slides.type, 'presentation')
        assert.equal(slides.slides[1].notes, 'speaker notes')
        assert.deepEqual(slides.slides[0].bullets, ['Bullet one', 'Bullet two'])
    })

    it('pickConvertTargetFormats：按文件类型给出合理候选', () => {
        assert.equal(pickConvertTargetFormats('a.docx')[0], 'pdf')
        assert.ok(pickConvertTargetFormats('a.docx').includes('docx'))
        assert.ok(pickConvertTargetFormats('a.xlsx').includes('xlsx'))
        assert.ok(pickConvertTargetFormats('a.xlsx').includes('csv'))
        assert.ok(pickConvertTargetFormats('a.pptx').includes('pptx'))
    })

    it('minimalModelFor / safeParseOfficeBuffer：本地解析兜底不抛错', () => {
        const minimal = minimalModelFor('broken.ods')
        assert.equal(minimal.type, 'spreadsheet')
        // 非 xlsx 二进制喂给本地 ods 解析也不崩（safeParse 兜底最小模型）
        const garbage = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02])
        const parsed = safeParseOfficeBuffer(garbage, 'broken.ods')
        assert.ok(parsed.type === 'spreadsheet' || parsed.type === 'document')
    })

    it('inspectOfficeDocument：远端命中 → backend=libreoffice 且模型来自远端', async () => {
        const stub = makeStubOffice({ inspectImpl: async () => DOC_INSPECT })
        const outcome = await inspectOfficeDocument({
            fileName: 'report.docx',
            buffer: Buffer.from('fake-docx'),
            mode: 'auto',
            sofficePath: '/opt/soffice',
            office: stub
        })
        assert.equal(outcome.backend, 'libreoffice')
        assert.equal((outcome.model as DocumentModel).title, 'Remote Title')
        assert.equal(outcome.remote?.kind, 'document')
        // 桥契约：contentBase64 + fileName + sofficePath 完整传给 office.inspect
        assert.equal(stub.calls.length, 1)
        assert.equal(stub.calls[0].fileName, 'report.docx')
        assert.equal(stub.calls[0].sofficePath, '/opt/soffice')
        assert.equal(Buffer.from(stub.calls[0].contentBase64 ?? '', 'base64').toString(), 'fake-docx')
    })

    it('inspectOfficeDocument：mode=off 不触达远端', async () => {
        const stub = makeStubOffice()
        const csv = Buffer.from('a,b\n1,2\n', 'utf8')
        const outcome = await inspectOfficeDocument({ fileName: 'local.csv', buffer: csv, mode: 'off', office: stub })
        assert.equal(outcome.backend, 'local')
        assert.deepEqual((outcome.model as SpreadsheetModel).sheets[0].rows, [['a', 'b'], ['1', '2']])
        assert.equal(stub.calls.length, 0)
    })

    it('inspectOfficeDocument：auto 模式远端失败 → 优雅回落本地解析', async () => {
        const stub = makeStubOffice() // inspect 抛错
        const csv = Buffer.from('q,w\ne,r\n', 'utf8')
        const outcome = await inspectOfficeDocument({ fileName: 'fallback.csv', buffer: csv, mode: 'auto', office: stub })
        assert.equal(outcome.backend, 'local')
        assert.deepEqual((outcome.model as SpreadsheetModel).sheets[0].rows, [['q', 'w'], ['e', 'r']])
        assert.ok(outcome.error instanceof Error)
        assert.equal(stub.calls.length, 1)
    })

    it('inspectOfficeDocument：always 模式远端失败 → 向上抛错（不静默回落）', async () => {
        const stub = makeStubOffice()
        await assert.rejects(
            () =>
                inspectOfficeDocument({
                    fileName: 'strict.doc',
                    buffer: Buffer.from('legacy-doc'),
                    mode: 'always',
                    office: stub
                }),
            /stub inspect failure/
        )
    })

    it('inspectOfficeDocument：远端返回 ok=false 视为失败（auto 回落）', async () => {
        const stub = makeStubOffice({
            inspectImpl: async () => ({ ...DOC_INSPECT, ok: false }) as OfficeInspectResult
        })
        const outcome = await inspectOfficeDocument({
            fileName: 'weird.docx',
            buffer: Buffer.from('x'),
            mode: 'auto',
            office: stub
        })
        assert.equal(outcome.backend, 'local')
    })
})

describe('LibreOffice 桥契约（OfficeApi 结构面）', () => {
    it('stub 满足 gateway-client office.* 调用面且参数序列化无损', async () => {
        const stub = makeStubOffice({ inspectImpl: async () => SHEET_INSPECT })
        const preview = await stub.renderPreview({ fileName: 'a.docx', format: 'html' })
        assert.equal(preview.format, 'html')
        const converted = await stub.convert({ fileName: 'a.docx', targetFormat: 'pdf' })
        assert.equal(converted.format, 'pdf')
        assert.equal(Buffer.from(converted.dataBase64, 'base64').toString(), 'hello')
    })

    it('parseDocumentWithGatewayFallback / indexDocumentPointersWithGateway：优先委托 Gateway，离线平滑回退本地解析', async () => {
        const parsedStub: OfficeParsedDocument = {
            ok: true,
            kind: 'docx',
            format: 'docx',
            fileName: 'spec.docx',
            filePath: 'docs/spec.docx',
            contentHash: 'abc123',
            title: 'Gateway Parsed Spec',
            summary: 'Gateway summary',
            rawText: 'Gateway Parsed Spec\n\nBody paragraph.',
            headings: [{ level: 1, text: 'Gateway Parsed Spec' }],
            paragraphs: ['Gateway Parsed Spec', 'Body paragraph.'],
            sections: [
                {
                    index: 1,
                    title: 'Gateway Parsed Spec',
                    level: 1,
                    paragraphs: ['Body paragraph.'],
                    text: 'Gateway Parsed Spec\n\nBody paragraph.'
                }
            ],
            sheets: [],
            slides: [],
            backend: 'pure-js',
            durationMs: 2
        }

        const indexedStub: OfficeIndexPointersResult = {
            ok: true,
            kind: 'docx',
            filePath: 'docs/spec.docx',
            fileName: 'spec.docx',
            contentHash: 'abc123',
            docPointerId: 'ptr:01TESTDOC',
            docNode: {
                id: 'ptr:01TESTDOC',
                kind: 'office.doc',
                label: 'Gateway Parsed Spec',
                props: {},
                contentHash: 'abc123',
                createdAt: 1,
                updatedAt: 1
            },
            aliases: ['unidoc://docs/spec.docx', 'vault://docs/spec.docx'],
            children: [],
            childKind: 'office.section',
            childCount: 0,
            decomposed: {
                root: {
                    id: 'ptr:01TESTDOC',
                    kind: 'office.doc',
                    label: 'Gateway Parsed Spec',
                    props: {},
                    contentHash: 'abc123',
                    createdAt: 1,
                    updatedAt: 1
                },
                members: [],
                internalEdges: []
            }
        }

        const modelFromParsed = officeParsedToModel(parsedStub)
        assert.equal(modelFromParsed.type, 'document')
        assert.equal(modelFromParsed.title, 'Gateway Parsed Spec')

        const onlineOffice: OfficeRpcLike = {
            ...makeStubOffice(),
            parseDocument: async () => parsedStub,
            indexToPointers: async () => indexedStub
        }
        const onlineRes = await parseDocumentWithGatewayFallback({
            filePath: 'docs/spec.docx',
            fileName: 'spec.docx',
            buffer: Buffer.from('raw'),
            indexToPointers: true,
            office: onlineOffice
        })
        assert.equal(onlineRes.source, 'gateway')
        assert.equal((onlineRes.model as DocumentModel).title, 'Gateway Parsed Spec')

        const indexOk = await indexDocumentPointersWithGateway({
            filePath: 'docs/spec.docx',
            fileName: 'spec.docx',
            office: onlineOffice
        })
        assert.equal(indexOk.ok, true)
        assert.equal(indexOk.result?.docPointerId, 'ptr:01TESTDOC')

        // 离线回退本地解析器
        const offlineOffice: OfficeRpcLike = {
            ...makeStubOffice(),
            parseDocument: async () => {
                throw new Error('ECONNREFUSED')
            },
            indexToPointers: async () => {
                throw new Error('ECONNREFUSED')
            }
        }
        const csvBuf = Buffer.from('k,v\na,1\n', 'utf8')
        const fallbackRes = await parseDocumentWithGatewayFallback({
            filePath: 'metrics.csv',
            fileName: 'metrics.csv',
            buffer: csvBuf,
            office: offlineOffice
        })
        assert.equal(fallbackRes.source, 'local')
        assert.deepEqual((fallbackRes.model as SpreadsheetModel).sheets[0].rows, [
            ['k', 'v'],
            ['a', '1']
        ])

        const indexOffline = await indexDocumentPointersWithGateway({
            filePath: 'metrics.csv',
            office: offlineOffice
        })
        assert.equal(indexOffline.ok, false)
    })
})
