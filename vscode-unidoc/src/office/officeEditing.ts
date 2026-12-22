/**
 * UniOffice 页面内编辑与保存（纯逻辑，零 vscode 依赖，可被 node --test 直接单测）
 *
 * 双轨编辑之 A 轨（Webview 页面内直接编辑与保存）：
 * - 文档类（.docx / .odt）：Webview contenteditable 富文本 → 组装完整 HTML →
 *   UniDataEngine office.convert（headless soffice HTML→OOXML/ODF）→ 原子写回原文件；
 * - 电子表格类（.xlsx）：Webview 单元格编辑后的多工作表 → 本地多工作表 OOXML 打包 → 原子写回
 *   （保留全部工作表，避免 HTML→xlsx 链路塌缩为单表）；
 * - .ods：本地多工作表 xlsx → office.convert(xlsx→ods) → 原子写回；
 * - .csv：编辑后的行矩阵直接序列化 CSV 文本 → 原子写回（无需 LibreOffice）。
 * 旧版二进制（.doc / .rtf / .xls / .ppt 等）不支持页面内写回，走 B 轨（LibreOffice 桌面端联动）。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { serializeCsv } from './parsers/csvParser'
import { createPptxFromSlides, createXlsxFromSheets } from './officeTemplates'
import type { OfficeTargetFormat } from '@uni/gateway-client'
import type { SheetData, SlideItem } from './types'

/** 页面内编辑（A 轨）支持的扩展名矩阵 */
export const EDITABLE_OFFICE_EXTENSIONS: ReadonlySet<string> = new Set([
    'docx', 'odt',
    'xlsx', 'ods', 'csv',
    'pptx', 'odp'
])

/** 保存成功通知文案（对齐用户反馈波次的固定措辞） */
export const SAVE_SUCCESS_MESSAGE = 'UniOffice：文件已成功保存并写回！'

export type SaveStrategy =
    | { kind: 'html-convert'; targetFormat: OfficeTargetFormat }
    | { kind: 'native-xlsx' }
    | { kind: 'native-xlsx-convert'; targetFormat: OfficeTargetFormat }
    | { kind: 'native-pptx' }
    | { kind: 'native-pptx-convert'; targetFormat: OfficeTargetFormat }
    | { kind: 'csv-text' }
    | { kind: 'unsupported'; reason: string }

export function canEditInPage(fileName: string): boolean {
    const ext = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase()
    return EDITABLE_OFFICE_EXTENSIONS.has(ext)
}

/** 按扩展名决定保存策略（页面内编辑的写回管线） */
export function resolveSaveStrategy(fileName: string): SaveStrategy {
    const ext = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase()
    switch (ext) {
        case 'docx':
            return { kind: 'html-convert', targetFormat: 'docx' }
        case 'odt':
            return { kind: 'html-convert', targetFormat: 'odt' }
        case 'xlsx':
            return { kind: 'native-xlsx' }
        case 'ods':
            return { kind: 'native-xlsx-convert', targetFormat: 'ods' }
        case 'csv':
            return { kind: 'csv-text' }
        case 'pptx':
            return { kind: 'native-pptx' }
        case 'odp':
            return { kind: 'native-pptx-convert', targetFormat: 'odp' }
        case 'doc':
        case 'rtf':
            return { kind: 'unsupported', reason: '旧版二进制 Word 格式（.doc/.rtf）不支持页面内写回，请先经 LibreOffice 转换为 .docx，或直接在 LibreOffice 桌面端编辑。' }
        case 'xls':
            return { kind: 'unsupported', reason: '旧版二进制 Excel 格式（.xls）不支持页面内写回，请先经 LibreOffice 转换为 .xlsx，或直接在 LibreOffice 桌面端编辑。' }
        case 'ppt':
            return { kind: 'unsupported', reason: '旧版二进制 PowerPoint 格式（.ppt）不支持页面内写回，请先经 LibreOffice 转换为 .pptx，或直接在 LibreOffice 桌面端编辑。' }
        default:
            return { kind: 'unsupported', reason: `该文件类型（.${ext || '未知'}）不在页面内编辑支持矩阵内。` }
    }
}

function escapeHtmlText(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
}

/**
 * Webview 正文 contentHtml → 完整 HTML 文档（含 charset 与标题），
 * 供 headless soffice HTML→docx/odt 转换保真（缺 charset 时 CJK 会乱码）。
 */
export function buildFullDocumentHtml(title: string, contentHtml: string): string {
    const safeTitle = escapeHtmlText(title.trim() || '未命名文档')
    return [
        '<!DOCTYPE html>',
        '<html lang="zh-CN">',
        '<head>',
        '<meta charset="UTF-8">',
        `<title>${safeTitle}</title>`,
        '<style>body { font-family: "Noto Sans CJK SC", "Microsoft YaHei", sans-serif; }</style>',
        '</head>',
        '<body>',
        contentHtml,
        '</body>',
        '</html>'
    ].join('\n')
}

/** office.convert 调用使用的临时 HTML 文件名（LibreOffice 依扩展名识别输入格式） */
export function tempHtmlFileNameFor(fileName: string): string {
    let base = path.basename(fileName, path.extname(fileName)).replace(/[^\w\u4e00-\u9fa5.-]/g, '_')
    if (!base || base.startsWith('.') || base === '_') base = 'unioffice-edit'
    return `${base}.html`
}

export interface NormalizedSheets {
    sheets: SheetData[]
}

/**
 * 归一化 Webview 提交的工作表数据：
 * 单元格转字符串、剔除 undefined/null、行矩阵矩形化（短行右侧补空），
 * 非法形状（非对象 / 空 / 非法 sheet 名）返回 undefined。
 */
export function normalizeEditedSheets(input: unknown): NormalizedSheets | undefined {
    if (!input || typeof input !== 'object') return undefined
    const raw = input as { sheets?: unknown }
    if (!Array.isArray(raw.sheets) || raw.sheets.length === 0) return undefined

    const sheets: SheetData[] = []
    for (const sheet of raw.sheets) {
        if (!sheet || typeof sheet !== 'object') return undefined
        const s = sheet as { name?: unknown; rows?: unknown }
        const name = typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 31) : `Sheet${sheets.length + 1}`
        if (!Array.isArray(s.rows)) return undefined
        const rows: string[][] = []
        for (const row of s.rows) {
            if (!Array.isArray(row)) return undefined
            rows.push(row.map((cell) => (cell === null || cell === undefined ? '' : String(cell))))
        }
        const width = rows.reduce((max, r) => Math.max(max, r.length), 0)
        sheets.push({
            name: name.replace(/[\\/?*[\]:]/g, '_'),
            rows: rows.map((r) => (r.length < width ? [...r, ...Array<string>(width - r.length).fill('')] : r))
        })
    }
    return { sheets }
}

/** 将编辑后的单个工作表替换进既有模型（越界/非法时原样返回） */
export function applySheetEdit(sheets: SheetData[], sheetIndex: number, rows: string[][]): SheetData[] {
    if (!Array.isArray(sheets) || !Number.isInteger(sheetIndex) || sheetIndex < 0 || sheetIndex >= sheets.length) {
        return sheets
    }
    return sheets.map((sheet, idx) => (idx === sheetIndex ? { ...sheet, rows } : sheet))
}

/** 电子表格编辑内容 → 待写回字节（csv 直写文本 / xlsx 本地多表 OOXML） */
export function buildSpreadsheetPayload(fileName: string, sheets: SheetData[]): { data: Buffer | string; encoding: 'binary' | 'utf8' } | undefined {
    const strategy = resolveSaveStrategy(fileName)
    if (strategy.kind === 'csv-text') {
        const primary = sheets[0] ?? { name: 'Sheet1', rows: [] }
        return { data: serializeCsv(primary.rows) + '\n', encoding: 'utf8' }
    }
    if (strategy.kind === 'native-xlsx' || strategy.kind === 'native-xlsx-convert') {
        return { data: createXlsxFromSheets(sheets), encoding: 'binary' }
    }
    return undefined
}

export interface NormalizedSlides {
    slides: SlideItem[]
}

/**
 * 归一化 Webview 提交的幻灯片数据：
 * 补齐 1-based index 与默认标题、剔除空要点、保留备注，非法形状返回 undefined。
 */
export function normalizeEditedSlides(input: unknown): NormalizedSlides | undefined {
    if (!input || typeof input !== 'object') return undefined
    const raw = input as { slides?: unknown }
    if (!Array.isArray(raw.slides) || raw.slides.length === 0) return undefined

    const slides: SlideItem[] = []
    for (let i = 0; i < raw.slides.length; i++) {
        const item = raw.slides[i]
        if (!item || typeof item !== 'object') return undefined
        const s = item as { title?: unknown; bullets?: unknown; notes?: unknown }
        if (s.bullets !== undefined && !Array.isArray(s.bullets)) return undefined
        const title =
            typeof s.title === 'string' && s.title.trim()
                ? s.title.trim()
                : `幻灯片 ${i + 1}`
        const bullets = Array.isArray(s.bullets)
            ? s.bullets
                  .map((b) => (b === null || b === undefined ? '' : String(b).trim()))
                  .filter(Boolean)
            : []
        const notes =
            typeof s.notes === 'string' && s.notes.trim()
                ? s.notes.trim()
                : undefined
        slides.push({
            index: i + 1,
            title,
            bullets,
            ...(notes ? { notes } : {})
        })
    }
    return { slides }
}

/** 演示文稿编辑内容 → 待写回字节（.pptx / .odp 前置 OOXML 包） */
export function buildPresentationPayload(
    fileName: string,
    slides: SlideItem[],
    docTitle?: string
): { data: Buffer; encoding: 'binary' } | undefined {
    const strategy = resolveSaveStrategy(fileName)
    if (strategy.kind === 'native-pptx' || strategy.kind === 'native-pptx-convert') {
        return { data: createPptxFromSlides(slides, docTitle), encoding: 'binary' }
    }
    return undefined
}

/** 原子写回：先写同目录临时文件再 rename（同文件系统下原子替换，失败清理临时文件） */
export async function atomicWriteFile(filePath: string, data: Buffer | string): Promise<void> {
    const dir = path.dirname(filePath)
    const tmpPath = path.join(dir, `.${path.basename(filePath)}.unioffice-tmp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`)
    try {
        await fs.promises.writeFile(tmpPath, data)
        await fs.promises.rename(tmpPath, filePath)
    } catch (err) {
        try {
            await fs.promises.unlink(tmpPath)
        } catch {
            // 临时文件本就不存在时忽略
        }
        throw err
    }
}
