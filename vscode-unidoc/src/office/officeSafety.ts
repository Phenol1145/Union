import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseDocument, serializeDocument } from '../core/document'
import { createEmptyDocx, createPptxFromSlides, createXlsxFromSheets } from './officeTemplates'
import { serializeCsv } from './parsers/csvParser'
import { parseOfficeBuffer } from './officeDispatcher'
import type { OfficeDocumentModel, SheetData, SlideItem } from './types'

export type OfficeSafetyErrorCode = 'UNSAFE_PATH' | 'READ_ONLY_PATH' | 'INVALID_FORMAT' | 'CONFIRMATION_REQUIRED'

export class OfficeSafetyError extends Error {
    readonly code: OfficeSafetyErrorCode
    readonly targetPath?: string

    constructor(code: OfficeSafetyErrorCode, message: string, targetPath?: string) {
        super(message)
        this.name = 'OfficeSafetyError'
        this.code = code
        this.targetPath = targetPath
    }
}

export function escapeOfficeHtml(raw: string): string {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/**
 * 校验目标写入/导出路径：
 * - 拒绝空路径、控制字符、符号链接、越出 allowedRoot 的目录穿越
 * - 拒绝只读文件（0444）与只读父目录（0555）
 */
export function assertWritableOutputPath(targetPath: string, allowedRoot?: string): string {
    if (typeof targetPath !== 'string' || !targetPath.trim() || /[\x00-\x1f\x7f]/.test(targetPath)) {
        throw new OfficeSafetyError('UNSAFE_PATH', '目标路径为空或包含非法控制字符', targetPath)
    }
    if (targetPath.split(/[\\/]/).includes('..')) {
        throw new OfficeSafetyError('UNSAFE_PATH', `禁止路径穿越片段: ${targetPath}`, targetPath)
    }

    const resolved = path.resolve(targetPath)
    if (allowedRoot) {
        const rootAbs = path.resolve(allowedRoot)
        const rel = path.relative(rootAbs, resolved)
        if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
            throw new OfficeSafetyError('UNSAFE_PATH', `目标路径越出允许根目录: ${targetPath}`, targetPath)
        }
    }

    if (fs.existsSync(resolved)) {
        const st = fs.lstatSync(resolved)
        if (st.isSymbolicLink() || !st.isFile()) {
            throw new OfficeSafetyError('UNSAFE_PATH', `目标路径为符号链接或非常规文件: ${resolved}`, resolved)
        }
        try {
            fs.accessSync(resolved, fs.constants.W_OK)
        } catch {
            throw new OfficeSafetyError('READ_ONLY_PATH', `目标文件为只读，拒绝写入: ${resolved}`, resolved)
        }
        return resolved
    }

    // Check nearest existing ancestor directory for writability and symlink safety
    let cursor = path.dirname(resolved)
    while (cursor && !fs.existsSync(cursor)) {
        const parent = path.dirname(cursor)
        if (parent === cursor) break
        cursor = parent
    }
    if (cursor && fs.existsSync(cursor)) {
        const dirStat = fs.lstatSync(cursor)
        if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
            throw new OfficeSafetyError('UNSAFE_PATH', `父目录为符号链接或无效目录: ${cursor}`, resolved)
        }
        try {
            fs.accessSync(cursor, fs.constants.W_OK)
        } catch {
            throw new OfficeSafetyError('READ_ONLY_PATH', `目标目录不可写，拒绝写入: ${cursor}`, resolved)
        }
    }

    return resolved
}

export interface PdfPreviewSummary {
    readonly fileName: string
    readonly version: string
    readonly pageCount: number
    readonly title: string
    readonly textSnippets: readonly string[]
    readonly sha256: string
}

/**
 * 轻量安全 PDF 预览解析（不执行脚本、不加载外部资源）
 */
export function parsePdfPreview(buffer: Buffer, fileName = 'document.pdf'): PdfPreviewSummary {
    const text = buffer.toString('latin1')
    const headerMatch = /%PDF-(\d+\.\d+)/.exec(text)
    if (!headerMatch) {
        throw new OfficeSafetyError('INVALID_FORMAT', `无效 PDF 文件头: ${fileName}`)
    }

    const pageMatches = text.match(/\/Type\s*\/Page\b(?!s)/g)
    const pageCount = Math.max(1, pageMatches ? pageMatches.length : 1)

    const titleMatch = /\/Title\s*\(([^)]{1,200})\)/.exec(text)
    const title = titleMatch ? titleMatch[1].replace(/\\([()\\])/g, '$1').trim() : fileName

    const snippets: string[] = []
    const tjRe = /\(([^()\\]{2,160})\)\s*Tj/g
    let m: RegExpExecArray | null
    while ((m = tjRe.exec(text)) !== null && snippets.length < 20) {
        const clean = m[1].replace(/[^\x20-\x7e\u4e00-\u9fa5]/g, ' ').trim()
        if (clean) snippets.push(clean)
    }

    return {
        fileName,
        version: headerMatch[1],
        pageCount,
        title: title || fileName,
        textSnippets: snippets,
        sha256: createHash('sha256').update(buffer).digest('hex'),
    }
}

/** 生成最小合法 PDF 字节（供确定性导出/预览测试使用） */
export function buildMinimalPdfBuffer(title: string, lines: readonly string[]): Buffer {
    const safeLine = (s: string) =>
        String(s || '')
            .replace(/[^\x20-\x7e]/g, '?')
            .replace(/\\/g, '\\\\')
            .replace(/\(/g, '\\(')
            .replace(/\)/g, '\\)')
    const bodyLines = [safeLine(title), ...lines.slice(0, 12).map(safeLine)]
    const streamCmds = bodyLines
        .map((ln, idx) => `BT /F1 12 Tf 72 ${740 - idx * 18} Td (${ln}) Tj ET`)
        .join('\n')
    const streamBytes = Buffer.byteLength(streamCmds, 'latin1')

    const objects = [
        '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
        '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
        '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
        `4 0 obj\n<< /Length ${streamBytes} >>\nstream\n${streamCmds}\nendstream\nendobj\n`,
        '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
        `6 0 obj\n<< /Title (${safeLine(title)}) >>\nendobj\n`,
    ]

    let pdf = '%PDF-1.4\n'
    const offsets: number[] = [0]
    for (const obj of objects) {
        offsets.push(Buffer.byteLength(pdf, 'latin1'))
        pdf += obj
    }
    const xrefStart = Buffer.byteLength(pdf, 'latin1')
    pdf += `xref\n0 ${objects.length + 1}\n`
    pdf += '0000000000 65535 f \n'
    for (let i = 1; i < offsets.length; i++) {
        pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
    }
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
    return Buffer.from(pdf, 'latin1')
}

export interface OfficePreviewResult {
    readonly format: string
    readonly kind: 'document' | 'spreadsheet' | 'presentation' | 'pdf' | 'markdown'
    readonly title: string
    readonly html: string
    readonly sourceSha256: string
    readonly summary: {
        readonly sheets?: number
        readonly slides?: number
        readonly paragraphs?: number
        readonly pages?: number
        readonly blocks?: number
    }
}

/**
 * 为 .docx / .xlsx / .pptx / .pdf / .md / .udoc / .csv 生成严格 CSP、XSS 转义的统一预览 HTML
 */
export function renderOfficePreview(buffer: Buffer, fileName: string, nonce = 'unioffice-preview'): OfficePreviewResult {
    const ext = path.extname(fileName).replace(/^\./, '').toLowerCase()
    const sourceSha256 = createHash('sha256').update(buffer).digest('hex')
    const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${escapeOfficeHtml(nonce)}'; font-src 'self' data:; img-src data:;`

    const wrapHtml = (title: string, badge: string, bodyHtml: string): string => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${escapeOfficeHtml(title)}</title>
<style>
  body { font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif); padding: 16px; line-height: 1.5; }
  header { display: flex; gap: 8px; align-items: center; margin-bottom: 12px; }
  .badge { font-size: 11px; padding: 2px 6px; border: 1px solid currentColor; border-radius: 4px; }
  table { border-collapse: collapse; width: 100%; margin: 8px 0; }
  th, td { border: 1px solid rgba(128,128,128,0.3); padding: 4px 8px; text-align: left; }
</style>
</head>
<body data-module="unioffice" data-format="${escapeOfficeHtml(ext)}">
  <header>
    <h2>${escapeOfficeHtml(title)}</h2>
    <span class="badge">${escapeOfficeHtml(badge)}</span>
  </header>
  ${bodyHtml}
</body>
</html>`

    if (ext === 'pdf') {
        const pdf = parsePdfPreview(buffer, fileName)
        const lines = pdf.textSnippets.length > 0
            ? `<ul>${pdf.textSnippets.map((s) => `<li>${escapeOfficeHtml(s)}</li>`).join('')}</ul>`
            : '<p>No extractable text runs (image/vector PDF)</p>'
        return {
            format: 'pdf',
            kind: 'pdf',
            title: pdf.title,
            html: wrapHtml(pdf.title, `PDF v${pdf.version} · ${pdf.pageCount} page(s)`, lines),
            sourceSha256,
            summary: { pages: pdf.pageCount },
        }
    }

    if (ext === 'md' || ext === 'udoc' || ext === 'unidoc') {
        const raw = buffer.toString('utf8')
        const doc = parseDocument(raw, fileName)
        const body = doc.blocks
            .map((b) => {
                if (b.type === 'heading') {
                    const lvl = Math.min(6, Math.max(1, Number(b.meta?.level) || 1))
                    return `<h${lvl}>${escapeOfficeHtml(b.content ?? '')}</h${lvl}>`
                }
                if (b.type.startsWith('live-')) {
                    return `<div class="live-block" data-uri="${escapeOfficeHtml(b.live?.protocolUri || '')}">${escapeOfficeHtml(b.meta?.caption || b.type)}</div>`
                }
                return `<p>${escapeOfficeHtml(b.content ?? '')}</p>`
            })
            .join('\n')
        return {
            format: ext,
            kind: 'markdown',
            title: doc.title,
            html: wrapHtml(doc.title, ext.toUpperCase(), body),
            sourceSha256,
            summary: { blocks: doc.blocks.length },
        }
    }

    const model: OfficeDocumentModel = parseOfficeBuffer(buffer, fileName)
    if (model.type === 'spreadsheet') {
        const tablesHtml = model.sheets
            .map((sheet) => {
                const rowsHtml = sheet.rows
                    .map((row) => `<tr>${row.map((c) => `<td>${escapeOfficeHtml(c)}</td>`).join('')}</tr>`)
                    .join('')
                return `<section><h3>${escapeOfficeHtml(sheet.name)}</h3><table>${rowsHtml}</table></section>`
            })
            .join('')
        return {
            format: model.format,
            kind: 'spreadsheet',
            title: fileName,
            html: wrapHtml(fileName, `${model.format.toUpperCase()} · ${model.sheets.length} sheet(s)`, tablesHtml),
            sourceSha256,
            summary: { sheets: model.sheets.length },
        }
    }

    if (model.type === 'presentation') {
        const slidesHtml = model.slides
            .map(
                (s) =>
                    `<section><h3>Slide ${s.index}: ${escapeOfficeHtml(s.title)}</h3><ul>${s.bullets.map((b) => `<li>${escapeOfficeHtml(b)}</li>`).join('')}</ul></section>`,
            )
            .join('')
        return {
            format: model.format,
            kind: 'presentation',
            title: model.title,
            html: wrapHtml(model.title, `${model.format.toUpperCase()} · ${model.slides.length} slide(s)`, slidesHtml),
            sourceSha256,
            summary: { slides: model.slides.length },
        }
    }

    const parasHtml = model.paragraphs.map((p) => `<p>${escapeOfficeHtml(p)}</p>`).join('')
    return {
        format: model.format,
        kind: 'document',
        title: model.title,
        html: wrapHtml(model.title, `${model.format.toUpperCase()} · ${model.paragraphs.length} paragraph(s)`, parasHtml),
        sourceSha256,
        summary: { paragraphs: model.paragraphs.length },
    }
}

export type OfficeExportTarget = 'xlsx' | 'csv' | 'docx' | 'pptx' | 'md' | 'pdf'

export interface ExportPlanOptions {
    readonly sourceFileName: string
    readonly targetFormat: OfficeExportTarget
    readonly outputPath: string
    readonly sheets?: readonly SheetData[]
    readonly slides?: readonly SlideItem[]
    readonly contentText?: string
    readonly hasLiveBlocks?: boolean
}

export interface ExportConfirmationPlan {
    readonly sourceFileName: string
    readonly targetFormat: OfficeExportTarget
    readonly outputPath: string
    readonly requiresConfirmation: boolean
    readonly lossyWarnings: readonly string[]
}

export function buildExportConfirmationPlan(opts: ExportPlanOptions): ExportConfirmationPlan {
    const warnings: string[] = []
    const srcExt = path.extname(opts.sourceFileName).replace(/^\./, '').toLowerCase()
    if (opts.targetFormat === 'csv') {
        if (opts.sheets && opts.sheets.length > 1) {
            warnings.push(`导出 CSV 仅保留首个工作表，其余 ${opts.sheets.length - 1} 个工作表将被忽略`)
        }
        const hasFormula = opts.sheets?.some((s) => s.rows.some((r) => r.some((c) => c.startsWith('='))))
        if (hasFormula) {
            warnings.push('导出 CSV 将按文本导出公式表达式，不再保留公式计算语义')
        }
    }
    if (opts.targetFormat === 'md' && (srcExt === 'udoc' || srcExt === 'unidoc' || opts.hasLiveBlocks)) {
        warnings.push('导出为纯 Markdown 后，动态活块将转为静态容器指令文本')
    }
    if (opts.targetFormat === 'pdf') {
        warnings.push('导出为 PDF 后将转换为固定版式只读文档')
    }
    return {
        sourceFileName: opts.sourceFileName,
        targetFormat: opts.targetFormat,
        outputPath: opts.outputPath,
        requiresConfirmation: true,
        lossyWarnings: warnings,
    }
}

export interface ConfirmedExportInput extends ExportPlanOptions {
    readonly confirmed?: boolean
    readonly allowedRoot?: string
}

export interface ConfirmedExportResult {
    readonly ok: boolean
    readonly confirmationRequired?: boolean
    readonly plan: ExportConfirmationPlan
    readonly outputPath?: string
    readonly bytes?: number
    readonly sha256?: string
    readonly errorCode?: OfficeSafetyErrorCode
    readonly errorMessage?: string
}

/**
 * 带显式确认与不可写/越界路径拦截的安全导出执行器。
 */
export async function executeConfirmedOfficeExport(input: ConfirmedExportInput): Promise<ConfirmedExportResult> {
    const plan = buildExportConfirmationPlan(input)
    if (input.confirmed !== true) {
        return {
            ok: false,
            confirmationRequired: true,
            plan,
            errorCode: 'CONFIRMATION_REQUIRED',
            errorMessage: '导出操作需要用户显式确认 (confirmed: true)',
        }
    }

    let safePath: string
    try {
        safePath = assertWritableOutputPath(input.outputPath, input.allowedRoot)
    } catch (err) {
        const safetyErr = err instanceof OfficeSafetyError ? err : new OfficeSafetyError('UNSAFE_PATH', String(err))
        return {
            ok: false,
            plan,
            errorCode: safetyErr.code,
            errorMessage: safetyErr.message,
        }
    }

    let data: Buffer
    switch (input.targetFormat) {
        case 'xlsx': {
            const sheets = input.sheets && input.sheets.length > 0
                ? input.sheets.map((s) => ({ name: s.name, rows: s.rows.map((r) => [...r]) }))
                : [{ name: 'Sheet1', rows: [['Col1', 'Col2'], ['A', '1']] }]
            data = createXlsxFromSheets(sheets)
            break
        }
        case 'csv': {
            const firstSheet = input.sheets?.[0] ?? { name: 'Sheet1', rows: [['Col1', 'Col2']] }
            data = Buffer.from(serializeCsv(firstSheet.rows) + '\n', 'utf8')
            break
        }
        case 'docx': {
            data = createEmptyDocx(path.basename(safePath, '.docx'))
            break
        }
        case 'pptx': {
            const slides = input.slides && input.slides.length > 0
                ? [...input.slides]
                : [{ index: 1, title: path.basename(safePath, '.pptx'), bullets: ['Slide 1'] }]
            data = createPptxFromSlides(slides, path.basename(safePath, '.pptx'))
            break
        }
        case 'md': {
            const doc = parseDocument(input.contentText ?? `# ${path.basename(safePath, '.md')}\n`, input.sourceFileName)
            data = Buffer.from(serializeDocument(doc, 'markdown'), 'utf8')
            break
        }
        case 'pdf': {
            const lines = (input.contentText ?? 'Exported from UniOffice').split(/\r?\n/).filter(Boolean)
            data = buildMinimalPdfBuffer(path.basename(safePath, '.pdf'), lines)
            break
        }
    }

    const dir = path.dirname(safePath)
    await fs.promises.mkdir(dir, { recursive: true })
    const tmpPath = path.join(dir, `.${path.basename(safePath)}.unioffice-export-${Date.now().toString(36)}`)
    try {
        await fs.promises.writeFile(tmpPath, data)
        await fs.promises.rename(tmpPath, safePath)
    } catch (err) {
        await fs.promises.unlink(tmpPath).catch(() => {})
        return {
            ok: false,
            plan,
            errorCode: 'READ_ONLY_PATH',
            errorMessage: err instanceof Error ? err.message : String(err),
        }
    }

    return {
        ok: true,
        plan,
        outputPath: safePath,
        bytes: data.byteLength,
        sha256: createHash('sha256').update(data).digest('hex'),
    }
}
