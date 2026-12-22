/**
 * LibreOffice 后端路由（纯逻辑，零 vscode 依赖，可被 node --test 直接单测）
 *
 * 打开 Office 文件时的决策链：
 * 1. `unidoc.libreofficeBackend = 'off'` 或扩展名不在 LibreOffice 检视矩阵 → 本地轻量解析；
 * 2. `'auto' | 'always'` → 先尝试远端 `office.inspect`（UniDataEngine + headless soffice），
 *    将远端结构化结果映射为本地 OfficeDocumentModel；
 * 3. 远端失败（Server 不可达 / LibreOffice 缺失 / 转换报错）时：
 *    - `'auto'`：优雅回落本地 `parseOfficeBuffer`（徽标 = 轻量本地解析）；
 *    - `'always'`：向上抛错（由调用方提示用户）。
 */
import type {
    OfficeIndexPointersResult,
    OfficeIndexToPointersInput,
    OfficeInspectResult,
    OfficeParseDocumentInput,
    OfficeParsedDocument,
    OfficeTargetFormat
} from '@uni/gateway-client'
import { detectOfficeFormat, detectOfficeType, parseOfficeBuffer } from './officeDispatcher'
import type { OfficeBackendKind, OfficeDocumentModel, OfficeFormat } from './types'

export type LibreOfficeBackendMode = 'auto' | 'always' | 'off'

/** 远端 office.inspect 可覆盖的文件扩展名矩阵 */
export const LIBREOFFICE_INSPECTABLE_EXTENSIONS: ReadonlySet<string> = new Set([
    'doc', 'docx', 'odt', 'rtf',
    'xls', 'xlsx', 'ods', 'csv',
    'ppt', 'pptx', 'odp'
])

/** office.* RPC 最小面（gateway-client OfficeApi 的结构子集，便于测试注入桩） */
export interface OfficeRpcLike {
    inspect(params: {
        path?: string
        contentBase64?: string
        fileName: string
        sofficePath?: string
    }): Promise<OfficeInspectResult>
    renderPreview(params: {
        contentBase64?: string
        fileName: string
        format?: 'html' | 'pdf'
        sofficePath?: string
    }): Promise<{ ok: boolean; format: string; html?: string; pdfBase64?: string }>
    convert(params: {
        contentBase64?: string
        fileName: string
        targetFormat: OfficeTargetFormat
        sofficePath?: string
    }): Promise<{ ok: boolean; dataBase64: string; format: OfficeTargetFormat; cached: boolean }>
    parseDocument?(params: OfficeParseDocumentInput): Promise<OfficeParsedDocument>
    indexToPointers?(params: OfficeIndexToPointersInput): Promise<OfficeIndexPointersResult>
}

/** 是否应尝试 LibreOffice 远端检视 */
export function shouldTryLibreOfficeInspect(fileName: string, mode: LibreOfficeBackendMode): boolean {
    if (mode === 'off') return false
    const ext = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase()
    return LIBREOFFICE_INSPECTABLE_EXTENSIONS.has(ext)
}

/** 远端结构化检视结果 → 本地 OfficeDocumentModel（查看器 / 数据集桥共用） */
export function officeInspectToModel(result: OfficeInspectResult, fileName: string): OfficeDocumentModel {
    const format = (detectOfficeFormat(fileName) ?? 'docx') as OfficeFormat
    if (result.kind === 'spreadsheet' && result.spreadsheet) {
        return {
            type: 'spreadsheet',
            format,
            fileName,
            sheets: result.spreadsheet.sheets.map((sheet) => ({
                name: sheet.name,
                rows: sheet.rows.map((row) => row.map((cell) => cell ?? ''))
            }))
        }
    }
    if (result.kind === 'presentation' && result.presentation) {
        return {
            type: 'presentation',
            format,
            fileName,
            title: result.presentation.title || fileName,
            slides: result.presentation.slides.map((slide) => ({
                index: slide.index,
                title: slide.title,
                bullets: slide.bullets ?? [],
                notes: slide.notes
            }))
        }
    }
    const doc = result.document
    return {
        type: 'document',
        format,
        fileName,
        title: doc?.title || fileName,
        headings: doc?.headings ?? [],
        paragraphs: doc?.paragraphs ?? [],
        rawText: doc?.rawText ?? ''
    }
}

/** 本地解析失败时的最小可用模型（保持查看器可打开） */
export function minimalModelFor(fileName: string): OfficeDocumentModel {
    const format = (detectOfficeFormat(fileName) ?? 'docx') as OfficeFormat
    const type = detectOfficeType(fileName)
    if (type === 'spreadsheet') {
        return { type: 'spreadsheet', format, fileName, sheets: [] }
    }
    if (type === 'presentation') {
        return { type: 'presentation', format, fileName, title: fileName, slides: [] }
    }
    return { type: 'document', format, fileName, title: fileName, headings: [], paragraphs: [], rawText: '' }
}

/** 本地轻量解析（带兜底：解析器异常时退化为最小模型） */
export function safeParseOfficeBuffer(buffer: Buffer, fileName: string): OfficeDocumentModel {
    try {
        return parseOfficeBuffer(buffer, fileName)
    } catch {
        return minimalModelFor(fileName)
    }
}

/** 按文件类型给出导出转换目标格式候选（QuickPick 顺序） */
export function pickConvertTargetFormats(fileName: string): OfficeTargetFormat[] {
    const type = detectOfficeType(fileName)
    if (type === 'spreadsheet') return ['pdf', 'xlsx', 'csv', 'html', 'ods']
    if (type === 'presentation') return ['pdf', 'pptx', 'odp', 'html', 'png']
    return ['pdf', 'docx', 'html', 'txt', 'odt']
}

export interface InspectOfficeOptions {
    fileName: string
    buffer: Buffer
    mode: LibreOfficeBackendMode
    sofficePath?: string
    /** 可注入的 office RPC 桩（缺省由调用方接 gatewayClient().office） */
    office: OfficeRpcLike
}

export interface InspectOfficeOutcome {
    model: OfficeDocumentModel
    backend: OfficeBackendKind
    /** 远端检视原始结果（LibreOffice 命中时保留，供高保真预览等复用） */
    remote?: OfficeInspectResult
    /** always 模式下远端失败的原因 */
    error?: unknown
}

/** 打开 Office 文件的统一入口：LibreOffice 远端检视 + 本地优雅回落 */
export async function inspectOfficeDocument(options: InspectOfficeOptions): Promise<InspectOfficeOutcome> {
    const { fileName, buffer, mode, sofficePath, office } = options

    if (!shouldTryLibreOfficeInspect(fileName, mode)) {
        return { model: safeParseOfficeBuffer(buffer, fileName), backend: 'local' }
    }

    try {
        const remote = await office.inspect({
            contentBase64: buffer.toString('base64'),
            fileName,
            sofficePath
        })
        if (!remote || remote.ok !== true) {
            throw new Error('office.inspect 返回异常结果')
        }
        return { model: officeInspectToModel(remote, fileName), backend: 'libreoffice', remote }
    } catch (err) {
        if (mode === 'always') {
            throw err
        }
        return {
            model: safeParseOfficeBuffer(buffer, fileName),
            backend: 'local',
            error: err
        }
    }
}

/** 远端 office.parseDocument 结构化结果 → 本地 OfficeDocumentModel */
export function officeParsedToModel(parsed: OfficeParsedDocument, fileName?: string): OfficeDocumentModel {
    const resolvedFileName = fileName || parsed.fileName
    const format = (detectOfficeFormat(resolvedFileName) ?? parsed.format ?? 'docx') as OfficeFormat
    if (parsed.kind === 'xlsx' || parsed.kind === 'csv') {
        return {
            type: 'spreadsheet',
            format,
            fileName: resolvedFileName,
            sheets: (parsed.sheets ?? []).map((sheet) => ({
                name: sheet.name,
                rows: sheet.rows.map((row) => row.map((cell) => cell ?? ''))
            }))
        }
    }
    if (parsed.kind === 'pptx') {
        return {
            type: 'presentation',
            format,
            fileName: resolvedFileName,
            title: parsed.title || resolvedFileName,
            slides: (parsed.slides ?? []).map((slide) => ({
                index: slide.index,
                title: slide.title,
                bullets: slide.bullets ?? [],
                notes: slide.notes
            }))
        }
    }
    return {
        type: 'document',
        format,
        fileName: resolvedFileName,
        title: parsed.title || resolvedFileName,
        headings: parsed.headings ?? [],
        paragraphs: parsed.paragraphs ?? [],
        rawText: parsed.rawText ?? ''
    }
}

export interface ParseDocumentGatewayOptions {
    fileName: string
    filePath?: string
    buffer?: Buffer
    indexToPointers?: boolean
    office: OfficeRpcLike
}

export interface ParseDocumentOutcome {
    model: OfficeDocumentModel
    source: 'gateway' | 'local'
    parsed?: OfficeParsedDocument
    error?: unknown
}

/**
 * 文档结构解析优先委托 UniDataEngine `office.parseDocument`；
 * 离线或远端不可用时平滑回退本地轻量解析器（绝不阻塞打开）。
 */
export async function parseDocumentWithGatewayFallback(
    options: ParseDocumentGatewayOptions
): Promise<ParseDocumentOutcome> {
    const { fileName, filePath, buffer, indexToPointers, office } = options
    if (typeof office.parseDocument === 'function') {
        try {
            const parsed = await office.parseDocument({
                filePath,
                fileName,
                contentBase64: buffer ? buffer.toString('base64') : undefined,
                indexToPointers
            })
            if (parsed && parsed.ok === true) {
                return {
                    model: officeParsedToModel(parsed, fileName),
                    source: 'gateway',
                    parsed
                }
            }
            throw new Error('office.parseDocument 返回异常结果')
        } catch (err) {
            return {
                model: buffer ? safeParseOfficeBuffer(buffer, fileName) : minimalModelFor(fileName),
                source: 'local',
                error: err
            }
        }
    }
    return {
        model: buffer ? safeParseOfficeBuffer(buffer, fileName) : minimalModelFor(fileName),
        source: 'local'
    }
}

export interface IndexDocumentPointersGatewayOptions {
    filePath: string
    fileName?: string
    buffer?: Buffer
    office: OfficeRpcLike
}

export interface IndexDocumentPointersOutcome {
    ok: boolean
    result?: OfficeIndexPointersResult
    error?: unknown
}

/**
 * 将 Office 文档结构索引至 UniDataEngine Pointer Kernel（`office.indexToPointers`）；
 * 离线或不可用时静默降级返回 `{ ok: false, error }`。
 */
export async function indexDocumentPointersWithGateway(
    options: IndexDocumentPointersGatewayOptions
): Promise<IndexDocumentPointersOutcome> {
    const { filePath, fileName, buffer, office } = options
    if (typeof office.indexToPointers !== 'function') {
        return { ok: false, error: new Error('gateway office.indexToPointers 不可用') }
    }
    try {
        const result = await office.indexToPointers({
            filePath,
            fileName,
            contentBase64: buffer ? buffer.toString('base64') : undefined
        })
        if (result && result.ok === true) {
            return { ok: true, result }
        }
        return { ok: false, error: new Error('office.indexToPointers 返回异常结果') }
    } catch (err) {
        return { ok: false, error: err }
    }
}
