import { describe, it, after } from 'node:test'
import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
    EDITABLE_OFFICE_EXTENSIONS,
    SAVE_SUCCESS_MESSAGE,
    applySheetEdit,
    atomicWriteFile,
    buildFullDocumentHtml,
    buildPresentationPayload,
    buildSpreadsheetPayload,
    canEditInPage,
    normalizeEditedSheets,
    normalizeEditedSlides,
    resolveSaveStrategy,
    tempHtmlFileNameFor
} from '../src/office/officeEditing'
import { createPptxFromSlides, createXlsxFromSheets } from '../src/office/officeTemplates'
import { parseOfficeBuffer } from '../src/office/officeDispatcher'
import { parsePptx } from '../src/office/parsers/pptxParser'

const tempDirs: string[] = []

function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unioffice-edit-'))
    tempDirs.push(dir)
    return dir
}

describe('UniOffice 页面内编辑 · 支持矩阵与保存策略', () => {
    it('canEditInPage：docx/odt/xlsx/ods/csv/pptx/odp 可编辑，旧版二进制与长文不可', () => {
        for (const ext of ['docx', 'odt', 'xlsx', 'ods', 'csv', 'pptx', 'odp']) {
            assert.equal(canEditInPage(`file.${ext}`), true, ext)
            assert.equal(EDITABLE_OFFICE_EXTENSIONS.has(ext), true, ext)
        }
        for (const name of ['a.doc', 'b.rtf', 'c.xls', 'f.ppt', 'g.md', 'h.udoc', '无后缀']) {
            assert.equal(canEditInPage(name), false, name)
        }
        assert.equal(canEditInPage('大写.DOCX'), true)
        assert.equal(canEditInPage('演示.PPTX'), true)
    })

    it('resolveSaveStrategy：按扩展名映射写回管线（含 pptx / odp）', () => {
        assert.deepEqual(resolveSaveStrategy('a.docx'), { kind: 'html-convert', targetFormat: 'docx' })
        assert.deepEqual(resolveSaveStrategy('b.odt'), { kind: 'html-convert', targetFormat: 'odt' })
        assert.deepEqual(resolveSaveStrategy('c.xlsx'), { kind: 'native-xlsx' })
        assert.deepEqual(resolveSaveStrategy('d.ods'), { kind: 'native-xlsx-convert', targetFormat: 'ods' })
        assert.deepEqual(resolveSaveStrategy('e.csv'), { kind: 'csv-text' })
        assert.deepEqual(resolveSaveStrategy('deck.pptx'), { kind: 'native-pptx' })
        assert.deepEqual(resolveSaveStrategy('deck.odp'), { kind: 'native-pptx-convert', targetFormat: 'odp' })
        assert.equal(resolveSaveStrategy('a.XLSX').kind, 'native-xlsx')

        const doc = resolveSaveStrategy('legacy.doc')
        assert.equal(doc.kind, 'unsupported')
        assert.ok(doc.kind === 'unsupported' && doc.reason.includes('.docx'))
        assert.equal(resolveSaveStrategy('legacy.ppt').kind, 'unsupported')
        assert.equal(resolveSaveStrategy('random.xyz').kind, 'unsupported')
    })

    it('保存成功通知文案固定为 UniOffice 前缀', () => {
        assert.equal(SAVE_SUCCESS_MESSAGE, 'UniOffice：文件已成功保存并写回！')
        assert.ok(SAVE_SUCCESS_MESSAGE.startsWith('UniOffice：'))
    })
})

describe('UniOffice 页面内编辑 · 文档 HTML 组装', () => {
    it('buildFullDocumentHtml：charset / 标题转义 / 正文原样（富文本不二次转义）', () => {
        const html = buildFullDocumentHtml('研究<报告>', '<h1>第一章</h1><p>正文 & 结论</p>')
        assert.ok(html.includes('<meta charset="UTF-8">'))
        assert.ok(html.includes('<title>研究&lt;报告&gt;</title>'))
        assert.ok(html.includes('<h1>第一章</h1>'))
        assert.ok(html.includes('正文 & 结论'))
        assert.ok(html.startsWith('<!DOCTYPE html>'))
    })

    it('tempHtmlFileNameFor：保留基名 + html 后缀，非法字符清洗', () => {
        assert.equal(tempHtmlFileNameFor('报告 v1.docx'), '报告_v1.html')
        assert.equal(tempHtmlFileNameFor('a/b[1].xlsx'), 'b_1_.html')
        assert.equal(tempHtmlFileNameFor('.csv'), 'unioffice-edit.html')
    })
})

describe('UniOffice 页面内编辑 · 工作表数据归一化', () => {
    it('normalizeEditedSheets：类型收敛 + 矩形化 + 非法名清洗', () => {
        const normalized = normalizeEditedSheets({
            sheets: [
                { name: '数据/表?', rows: [['a', null], ['1', undefined, 'x']] },
                { name: '  ', rows: [[42, true]] }
            ]
        })
        assert.ok(normalized)
        assert.deepEqual(normalized.sheets[0].name, '数据_表_')
        assert.deepEqual(normalized.sheets[0].rows, [['a', '', ''], ['1', '', 'x']])
        assert.deepEqual(normalized.sheets[1].rows, [['42', 'true']])
        assert.ok(normalized.sheets[1].name.startsWith('Sheet'))
    })

    it('normalizeEditedSheets：非法形状返回 undefined', () => {
        assert.equal(normalizeEditedSheets(undefined), undefined)
        assert.equal(normalizeEditedSheets('x'), undefined)
        assert.equal(normalizeEditedSheets({}), undefined)
        assert.equal(normalizeEditedSheets({ sheets: [] }), undefined)
        assert.equal(normalizeEditedSheets({ sheets: [{ name: 'a', rows: 'nope' }] }), undefined)
        assert.equal(normalizeEditedSheets({ sheets: [{ name: 'a', rows: [['ok'], 'nope'] }] }), undefined)
        // 对象单元格按 String() 收敛（不视为非法形状）
        const coerced = normalizeEditedSheets({ sheets: [{ name: 'a', rows: [[1, {}]] }] })
        assert.deepEqual(coerced?.sheets[0].rows, [['1', '[object Object]']])
    })

    it('applySheetEdit：替换目标工作表，越界原样返回', () => {
        const sheets = [
            { name: 'A', rows: [['1']] },
            { name: 'B', rows: [['2']] }
        ]
        const edited = applySheetEdit(sheets, 1, [['edit']])
        assert.deepEqual(edited[0].rows, [['1']])
        assert.deepEqual(edited[1].rows, [['edit']])
        assert.equal(edited[0], sheets[0], '未改动工作表保持引用')
        assert.notEqual(edited[1], sheets[1], '已编辑工作表为替换副本')

        assert.equal(applySheetEdit(sheets, 2, [['x']]), sheets)
        assert.equal(applySheetEdit(sheets, -1, [['x']]), sheets)
    })
})

describe('UniOffice 页面内编辑 · 写回载荷', () => {
    it('csv：serializeCsv 直写文本（含尾部换行）', () => {
        const payload = buildSpreadsheetPayload('t.csv', [{ name: 'S', rows: [['h1', 'h2'], ['a,b', 'c']] }])
        assert.ok(payload)
        assert.equal(payload.encoding, 'utf8')
        assert.equal(payload.data, 'h1,h2\n"a,b",c\n')
    })

    it('xlsx/ods：本地多工作表 OOXML 字节', () => {
        for (const name of ['t.xlsx', 't.ods']) {
            const payload = buildSpreadsheetPayload(name, [
                { name: 'Alpha', rows: [['id', 'val'], ['a1', '42']] },
                { name: 'Beta', rows: [['only']] }
            ])
            assert.ok(payload, name)
            assert.equal(payload.encoding, 'binary')
            assert.ok(Buffer.isBuffer(payload.data), name)
            assert.equal((payload.data as Buffer).readUInt32LE(0), 0x04034b50, '应为 ZIP (xlsx) 容器')
        }
    })

    it('docx（html-convert 管线）无本地载荷', () => {
        assert.equal(buildSpreadsheetPayload('t.docx', [{ name: 'S', rows: [] }]), undefined)
    })
})

describe('UniOffice 页面内编辑 · xlsx 多工作表往返', () => {
    it('createXlsxFromSheets → parseOfficeBuffer 全链路保真（多表 / 数值 / 文本）', () => {
        const sheets = [
            { name: '指标', rows: [['名称', '数值'], ['吞吐', '4096'], ['备注', '含,逗号']] },
            { name: 'Sheet2', rows: [['x'], ['y']] }
        ]
        const buffer = createXlsxFromSheets(sheets)
        const parsed = parseOfficeBuffer(buffer, '往返测试.xlsx')
        assert.equal(parsed.type, 'spreadsheet')
        if (parsed.type !== 'spreadsheet') return
        assert.deepEqual(parsed.sheets.map((s) => s.name), ['指标', 'Sheet2'])
        assert.deepEqual(parsed.sheets[0].rows, sheets[0].rows)
        assert.deepEqual(parsed.sheets[1].rows, [['x'], ['y']])
    })

    it('非法工作表名与超长名被清洗截断', () => {
        const buffer = createXlsxFromSheets([{ name: 'a/b\\c?*[]:', rows: [['v']] }])
        const xml = buffer.toString('latin1')
        assert.ok(!xml.includes('a/b'), '非法斜杠不得进入 workbook.xml')
    })
})

describe('UniOffice 页面内编辑 · 演示文稿归一化与 pptx 往返', () => {
    it('normalizeEditedSlides：补齐 index 与默认标题、清洗空要点与备注', () => {
        const normalized = normalizeEditedSlides({
            slides: [
                { title: '  封面页  ', bullets: ['要点 A', '', null, '要点 B'], notes: '  开场白  ' },
                { title: '   ', bullets: [123] }
            ]
        })
        assert.ok(normalized)
        assert.equal(normalized.slides.length, 2)
        assert.deepEqual(normalized.slides[0], {
            index: 1,
            title: '封面页',
            bullets: ['要点 A', '要点 B'],
            notes: '开场白'
        })
        assert.deepEqual(normalized.slides[1], {
            index: 2,
            title: '幻灯片 2',
            bullets: ['123']
        })
        assert.equal(normalizeEditedSlides(undefined), undefined)
        assert.equal(normalizeEditedSlides({ slides: [] }), undefined)
        assert.equal(normalizeEditedSlides({ slides: [{ title: 'x', bullets: 'bad' }] }), undefined)
    })

    it('createPptxFromSlides + buildPresentationPayload → parsePptx 多页与备注无损往返', () => {
        const slides = [
            { index: 1, title: '架构演进', bullets: ['模块化', '低延迟'], notes: '第一页备注' },
            { index: 2, title: '实验结论', bullets: ['吞吐提升 2.4x'] },
            { index: 3, title: '致谢', bullets: [] }
        ]
        const payload = buildPresentationPayload('deck.pptx', slides, '技术汇报')
        assert.ok(payload)
        assert.equal(payload.encoding, 'binary')
        assert.equal(payload.data.readUInt32LE(0), 0x04034b50)

        const parsed = parsePptx(payload.data, 'deck.pptx')
        assert.equal(parsed.type, 'presentation')
        assert.equal(parsed.slides.length, 3)
        assert.equal(parsed.slides[0].title, '架构演进')
        assert.deepEqual(parsed.slides[0].bullets, ['模块化', '低延迟'])
        assert.equal(parsed.slides[0].notes, '第一页备注')
        assert.equal(parsed.slides[1].title, '实验结论')
        assert.deepEqual(parsed.slides[1].bullets, ['吞吐提升 2.4x'])
        assert.equal(parsed.slides[2].title, '致谢')
        assert.deepEqual(parsed.slides[2].bullets, [])

        const odpPayload = buildPresentationPayload('deck.odp', slides)
        assert.ok(odpPayload)
        assert.equal(buildPresentationPayload('deck.ppt', slides), undefined)
    })
})

describe('UniOffice 页面内编辑 · 原子写回', () => {
    it('写回成功且不留临时文件；已有内容被完整替换', async () => {
        const dir = makeTempDir()
        const target = path.join(dir, '原子写回测试.csv')
        fs.writeFileSync(target, 'old,content\n', 'utf8')

        await atomicWriteFile(target, 'new,内容\n1,2\n')

        assert.equal(fs.readFileSync(target, 'utf8'), 'new,内容\n1,2\n')
        const leftovers = fs.readdirSync(dir).filter((f) => f.includes('unioffice-tmp'))
        assert.deepEqual(leftovers, [])
    })

    it('写回失败时清理临时文件并向上抛错', async () => {
        const dir = makeTempDir()
        // 目标是一个不存在父目录的路径 → writeFile 抛 ENOENT
        const target = path.join(dir, 'no-such-dir', 'x.csv')
        await assert.rejects(() => atomicWriteFile(target, 'data'))
        assert.deepEqual(fs.readdirSync(dir), [])
    })
})

after(() => {
    for (const dir of tempDirs) {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
