import { describe, it } from 'node:test'
import * as assert from 'node:assert/strict'
import {
    applyClipboardPaste,
    colLetterToIndex,
    deleteCol,
    deleteRow,
    evaluateCell,
    evaluateFormula,
    evaluateSheet,
    expandRange,
    indexToColLetter,
    insertCol,
    insertRow,
    isFormulaError,
    parseCellRef,
    parseClipboardTsv,
    sortSheetByCol
} from '../src/office/formulaEngine'
import { createXlsxFromSheets } from '../src/office/officeTemplates'
import { parseXlsx } from '../src/office/parsers/xlsxParser'

describe('UniOffice 公式引擎 · 坐标与区域解析', () => {
    it('indexToColLetter / colLetterToIndex 双向一致', () => {
        assert.equal(indexToColLetter(0), 'A')
        assert.equal(indexToColLetter(25), 'Z')
        assert.equal(indexToColLetter(26), 'AA')
        assert.equal(indexToColLetter(701), 'ZZ')

        assert.equal(colLetterToIndex('A'), 0)
        assert.equal(colLetterToIndex('z'), 25)
        assert.equal(colLetterToIndex('AA'), 26)
        assert.equal(colLetterToIndex('ZZ'), 701)
        assert.equal(colLetterToIndex('123'), -1)
    })

    it('parseCellRef 支持大小写与绝对引用符 $，非法坐标返回 null', () => {
        assert.deepEqual(parseCellRef('A1'), { row: 0, col: 0 })
        assert.deepEqual(parseCellRef('$B$12'), { row: 11, col: 1 })
        assert.deepEqual(parseCellRef('zz999'), { row: 998, col: 701 })
        assert.equal(parseCellRef('A0'), null)
        assert.equal(parseCellRef('1A'), null)
        assert.equal(parseCellRef(''), null)
    })

    it('expandRange 按行优先展开区域并兼容倒序端点', () => {
        assert.deepEqual(expandRange('A1:B2'), [
            { row: 0, col: 0 },
            { row: 0, col: 1 },
            { row: 1, col: 0 },
            { row: 1, col: 1 }
        ])
        assert.deepEqual(expandRange('B2:A1'), expandRange('A1:B2'))
        assert.equal(expandRange('A1'), null)
        assert.equal(expandRange('A0:B2'), null)
    })
})

describe('UniOffice 公式引擎 · 算术表达式与内置函数', () => {
    it('四则运算、括号优先级、一元负号与浮点精度收敛', () => {
        assert.equal(evaluateFormula('=1 + 2 * 3'), '7')
        assert.equal(evaluateFormula('=(1 + 2) * 3'), '9')
        assert.equal(evaluateFormula('=-5 + 12 / 4'), '-2')
        assert.equal(evaluateFormula('=-(2 + 3) * -4'), '20')
        assert.equal(evaluateFormula('=0.1 + 0.2'), '0.3')
    })

    it('SUM / AVERAGE / AVG / COUNT / MIN / MAX 区域与多参求值（大小写不敏感）', () => {
        const rows = [
            ['项目', 'Q1', 'Q2'],
            ['A', '10', '20'],
            ['B', '30', '40'],
            ['C', '文本', '']
        ]
        assert.equal(evaluateFormula('=SUM(B2:C3)', rows), '100')
        assert.equal(evaluateFormula('=sum(B2:B4, 5)', rows), '45')
        assert.equal(evaluateFormula('=AVERAGE(B2:C3)', rows), '25')
        assert.equal(evaluateFormula('=avg(B2:B3)', rows), '20')
        assert.equal(evaluateFormula('=COUNT(B2:C4)', rows), '4')
        assert.equal(evaluateFormula('=MIN(B2:C3)', rows), '10')
        assert.equal(evaluateFormula('=MAX(B2:C3)', rows), '40')
    })

    it('IF / ROUND / ABS / CONCAT 函数及惰性分支防除零', () => {
        const rows = [
            ['10', '0', 'Uni', 'Office'],
            ['25', '5', '-3.14159', '']
        ]
        assert.equal(evaluateFormula('=IF(A1>5, "高", "低")', rows), '高')
        assert.equal(evaluateFormula('=IF(A1<5, "高", "低")', rows), '低')
        // 未命中分支包含 A1/B1（除零），惰性求值不应触发 #DIV/0!
        assert.equal(evaluateFormula('=IF(B1=0, 0, A1/B1)', rows), '0')
        assert.equal(evaluateFormula('=IF(B2<>0, A2/B2, 0)', rows), '5')
        assert.equal(evaluateFormula('=ROUND(C2, 2)', rows), '-3.14')
        assert.equal(evaluateFormula('=ABS(C2)', rows), '3.14159')
        assert.equal(evaluateFormula('=CONCAT(C1, "-", D1, " ", A1)', rows), 'Uni-Office 10')
    })

    it('链式依赖与整表求值 evaluateSheet', () => {
        const rows = [
            ['10', '20', '=A1+B1'],
            ['30', '40', '=A2+B2'],
            ['=SUM(A1:A2)', '=SUM(B1:B2)', '=SUM(C1:C2)']
        ]
        const evaluated = evaluateSheet(rows)
        assert.deepEqual(evaluated, [
            ['10', '20', '30'],
            ['30', '40', '70'],
            ['40', '60', '100']
        ])
        assert.equal(evaluateCell(rows, 2, 2), '100')
    })

    it('错误处理：#CYCLE! / #DIV/0! / #VALUE! / #REF! / #ERR!', () => {
        // 直接自引用与间接循环引用
        const cycleRows = [
            ['=B1+1', '=A1+1'],
            ['=A2', '']
        ]
        assert.equal(evaluateCell(cycleRows, 0, 0), '#CYCLE!')
        assert.equal(evaluateCell(cycleRows, 0, 1), '#CYCLE!')
        assert.equal(evaluateCell(cycleRows, 1, 0), '#CYCLE!')

        // 除零
        assert.equal(evaluateFormula('=10/0'), '#DIV/0!')
        assert.equal(evaluateFormula('=AVERAGE(A1:A2)', [['text'], ['']]), '#DIV/0!')

        // 类型与未知函数错误
        assert.equal(evaluateFormula('=UNKNOWNFN(1, 2)'), '#VALUE!')
        assert.equal(evaluateFormula('="abc" + 1'), '#VALUE!')

        // 非法引用与语法错误
        assert.equal(evaluateFormula('=NOTAREF'), '#REF!')
        assert.equal(evaluateFormula('=(1 + 2'), '#ERR!')
        assert.equal(evaluateFormula('="unterminated'), '#ERR!')

        assert.equal(isFormulaError('#CYCLE!'), true)
        assert.equal(isFormulaError('#DIV/0!'), true)
        assert.equal(isFormulaError('42'), false)
    })
})

describe('UniOffice 公式引擎 · 纯表操作与剪贴板粘贴', () => {
    it('insertRow / deleteRow 不可变且保持列宽', () => {
        const base = [
            ['H1', 'H2'],
            ['a', '1'],
            ['b', '2']
        ]
        const inserted = insertRow(base, 0)
        assert.deepEqual(inserted, [
            ['H1', 'H2'],
            ['', ''],
            ['a', '1'],
            ['b', '2']
        ])
        assert.equal(base.length, 3, '原数组不得被就地修改')

        const deleted = deleteRow(inserted, 1)
        assert.deepEqual(deleted, base)
    })

    it('insertCol / deleteCol 不可变操作', () => {
        const base = [
            ['A', 'B'],
            ['1', '2']
        ]
        const inserted = insertCol(base, 0)
        assert.deepEqual(inserted, [
            ['A', '', 'B'],
            ['1', '', '2']
        ])
        assert.deepEqual(base[0], ['A', 'B'])

        const deleted = deleteCol(inserted, 1)
        assert.deepEqual(deleted, base)
    })

    it('sortSheetByCol 数值/文本排序，保留或包含首行，空值置底', () => {
        const base = [
            ['名称', '分值'],
            ['Gamma', '100'],
            ['Alpha', '20'],
            ['Empty', ''],
            ['Beta', '5']
        ]
        const asc = sortSheetByCol(base, 1, 'asc', true)
        assert.deepEqual(asc, [
            ['名称', '分值'],
            ['Beta', '5'],
            ['Alpha', '20'],
            ['Gamma', '100'],
            ['Empty', '']
        ])

        const desc = sortSheetByCol(base, 1, 'desc', true)
        assert.deepEqual(desc, [
            ['名称', '分值'],
            ['Gamma', '100'],
            ['Alpha', '20'],
            ['Beta', '5'],
            ['Empty', '']
        ])

        // 不保留表头时全部参与排序
        const noHeader = sortSheetByCol([['30'], ['10'], ['20']], 0, 'asc', false)
        assert.deepEqual(noHeader, [['10'], ['20'], ['30']])
    })

    it('parseClipboardTsv 与 applyClipboardPaste 支持 TSV/CSV 与引号字段', () => {
        const tsv = '10\t20\t=A1+B1\r\n"hello\tworld"\t40\t50\r\n'
        const parsed = parseClipboardTsv(tsv)
        assert.deepEqual(parsed, [
            ['10', '20', '=A1+B1'],
            ['hello\tworld', '40', '50']
        ])

        const csvFallback = 'x,y\n1,"a,b"'
        assert.deepEqual(parseClipboardTsv(csvFallback), [
            ['x', 'y'],
            ['1', 'a,b']
        ])

        const base = [['H1', 'H2']]
        const pasted = applyClipboardPaste(base, 1, 1, [
            ['10', '20'],
            ['30', '40']
        ])
        assert.deepEqual(pasted, [
            ['H1', 'H2'],
            ['', '10', '20'],
            ['', '30', '40']
        ])
    })

    it('OOXML .xlsx 公式往返：createXlsxFromSheets 写入 <f> 标签且 parseXlsx 还原公式文本', () => {
        const buf = createXlsxFromSheets([
            {
                name: '公式表',
                rows: [
                    ['10', '20', '=SUM(A1:B1)'],
                    ['30', '40', '=AVERAGE(A2:B2)']
                ]
            }
        ])
        const parsed = parseXlsx(buf, 'formulas.xlsx')
        assert.equal(parsed.sheets[0].rows[0][2], '=SUM(A1:B1)')
        assert.equal(parsed.sheets[0].rows[1][2], '=AVERAGE(A2:B2)')
        const evaluated = evaluateSheet(parsed.sheets[0].rows)
        assert.equal(evaluated[0][2], '30')
        assert.equal(evaluated[1][2], '35')
    })
})
