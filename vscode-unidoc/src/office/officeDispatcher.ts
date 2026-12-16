import { OfficeFileType, OfficeFormat, OfficeDocumentModel, SheetData } from './types'
import { parseXlsx } from './parsers/xlsxParser'
import { parseCsv } from './parsers/csvParser'
import { parseDocx } from './parsers/docxParser'
import { parsePptx } from './parsers/pptxParser'

export const SUPPORTED_OFFICE_EXTENSIONS = new Set<string>([
    'docx', 'doc', 'rtf', 'odt',
    'xlsx', 'xls', 'csv', 'ods',
    'pptx', 'ppt', 'odp',
    'udoc', 'unidoc', 'md'
])

export function detectOfficeFormat(fileName: string): OfficeFormat | null {
    const ext = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase()
    return SUPPORTED_OFFICE_EXTENSIONS.has(ext) ? (ext as OfficeFormat) : null
}

export function detectOfficeType(fileName: string): OfficeFileType {
    const ext = detectOfficeFormat(fileName)
    if (!ext) return 'document'

    switch (ext) {
        case 'xlsx':
        case 'xls':
        case 'csv':
        case 'ods':
            return 'spreadsheet'
        case 'pptx':
        case 'ppt':
        case 'odp':
            return 'presentation'
        case 'udoc':
        case 'unidoc':
        case 'md':
            return 'native'
        case 'docx':
        case 'doc':
        case 'rtf':
        case 'odt':
        default:
            return 'document'
    }
}

/**
 * 依据后缀分派并解析 Office 文件为结构化模型
 */
export function parseOfficeBuffer(buffer: Buffer, fileName: string): OfficeDocumentModel {
    const type = detectOfficeType(fileName)
    const ext = detectOfficeFormat(fileName) || 'docx'

    if (type === 'spreadsheet') {
        if (ext === 'csv') {
            const raw = buffer.toString('utf8')
            const rows = parseCsv(raw)
            return {
                type: 'spreadsheet',
                format: 'csv',
                fileName,
                sheets: [{ name: 'CSV', rows }]
            }
        }
        return parseXlsx(buffer, fileName)
    }

    if (type === 'presentation') {
        return parsePptx(buffer, fileName)
    }

    return parseDocx(buffer, fileName)
}

/**
 * 将电子表格工作表一键同步/转入远端 `tables` 数据集（UniEngine Gateway dataset.save）
 */
export function buildSheetDatasetPayload(
    datasetId: string,
    sheet: SheetData
): { id: string; payload: Record<string, unknown> } {
    const safeId = datasetId.replace(/[^A-Za-z0-9_.-]/g, '_') || 'sheet_table'
    const columns = sheet.rows[0] || ['Col1', 'Col2', 'Col3']
    const rows = sheet.rows.length > 1 ? sheet.rows.slice(1) : []

    return {
        id: safeId,
        payload: {
            id: safeId,
            title: sheet.name || safeId,
            category: 'tables',
            updatedAt: Date.now(),
            columns,
            rows,
        },
    }
}

/**
 * 文档选中文段摘录载荷（远端 literature 数据集）
 */
export function buildLiteratureExcerptPayload(
    docTitle: string,
    excerptText: string
): Record<string, unknown> {
    return {
        id: 'excerpt_' + Date.now().toString(36),
        title: `摘录自: ${docTitle}`,
        category: 'literature',
        createdAt: Date.now(),
        snippet: excerptText,
        sourceDoc: docTitle,
    }
}
