import type { AnyDocument } from '@/types'
import { isUmDsl, parseUmDsl, serializeUmFile } from '@uni/unimap-engine'
import { canonicalContentDigest, sha256Hex } from './workbenchSession'

/**
 * .um / .olook 文件格式与命名规则（tripleVol / vscodeVol / gatewayVol 共用）
 * 标准格式为 .um（Unimap），向后兼容旧版 .olook（OneLook）。
 * 内容自动嗅探：统一 DSL（frontmatter / mindmap 开头）或旧版 JSON 包装均可解析。
 */

export interface UmFile {
    version: string
    app: string
    created: number
    modified: number
    document: AnyDocument
}

export type OLookFile = UmFile

export type UmSourceFormat = 'um-dsl' | 'um-json' | 'olook-json'

export interface LegacyFileInspection {
    sourceFileName: string
    sourceFormat: UmSourceFormat
    isLegacyOlook: boolean
    sourceDigest: string
    canonicalDocDigest: string
    targetUmFilename: string
    rawBackup: string
    wrapper: UmFile
    document: AnyDocument
}

export interface LegacyOlookConversionResult {
    targetUmFilename: string
    umContent: string
    canonicalDocDigest: string
    document: AnyDocument
    backup: {
        fileName: string
        format: UmSourceFormat
        raw: string
        sha256: string
    }
}

export class LegacyFileError extends Error {
    public readonly code: 'INVALID_LEGACY_FILE' | 'CORRUPT_PAYLOAD' | 'UNSUPPORTED_DOCUMENT'

    constructor(
        code: 'INVALID_LEGACY_FILE' | 'CORRUPT_PAYLOAD' | 'UNSUPPORTED_DOCUMENT',
        message: string,
    ) {
        super(message)
        this.name = 'LegacyFileError'
        this.code = code
    }
}

/** 探测文件原始格式：统一 DSL / Unimap JSON / 旧版 OneLook JSON */
export function detectUmFormat(raw: string): UmSourceFormat {
    if (isUmDsl(raw)) return 'um-dsl'
    let parsed: Partial<UmFile> | string | null = null
    try {
        parsed = JSON.parse(raw) as Partial<UmFile> | string
    } catch {
        throw new LegacyFileError('CORRUPT_PAYLOAD', '文件内容既不是有效的 .um DSL 也不是合法 JSON')
    }
    if (typeof parsed === 'string') {
        if (isUmDsl(parsed)) return 'um-dsl'
        throw new LegacyFileError('CORRUPT_PAYLOAD', '双重编码的字符串内容不是合法的 .um DSL')
    }
    if (!parsed || typeof parsed !== 'object') {
        throw new LegacyFileError('INVALID_LEGACY_FILE', '文件包装结构无效')
    }
    if (parsed.app === 'OneLook') return 'olook-json'
    if (parsed.app === 'Unimap') return 'um-json'
    throw new LegacyFileError('INVALID_LEGACY_FILE', `未知的文档应用标识: ${String(parsed.app)}`)
}

/** 校验并解析 .um 或 .olook 内容（DSL 与旧版 JSON 自动嗅探）；非法格式抛错 */
export function parseUm(raw: string, file: string): UmFile {
    if (isUmDsl(raw)) return parseUmDsl(raw, file)
    let wrapper: UmFile | string
    try {
        wrapper = JSON.parse(raw) as UmFile | string
    } catch {
        throw new Error(`无效的 Unimap 文件: ${file}`)
    }
    // 宿主 RPC 可能返回双重编码的原始文本：解开后再按 DSL 嗅探
    if (typeof wrapper === 'string') {
        if (isUmDsl(wrapper)) return parseUmDsl(wrapper, file)
        throw new Error(`无效的 Unimap 文件: ${file}`)
    }
    if ((wrapper?.app !== 'Unimap' && wrapper?.app !== 'OneLook') || !wrapper.document) {
        throw new Error(`无效的 Unimap 文件: ${file}`)
    }
    return wrapper
}

export const parseOlook = parseUm

export function makeWrapper(doc: AnyDocument): UmFile {
    return {
        version: '1.0.0',
        app: 'Unimap',
        created: doc.createdAt,
        modified: Date.now(),
        document: doc,
    }
}

function normalizeParsedDocument(doc: AnyDocument, fallbackTime: number): AnyDocument {
    const raw = doc as unknown as Record<string, unknown>
    if (typeof raw.id !== 'string' || !raw.id.trim()) {
        throw new LegacyFileError('UNSUPPORTED_DOCUMENT', '文档缺少有效的 id 字段')
    }
    const clone = JSON.parse(JSON.stringify(doc)) as AnyDocument & Record<string, unknown>
    if (typeof clone.name !== 'string' || !clone.name.trim()) {
        const rootText = (clone.root as { text?: unknown } | undefined)?.text
        clone.name = typeof rootText === 'string' && rootText.trim() ? rootText.trim() : '未命名导图'
    }
    if (typeof clone.createdAt !== 'number' || !Number.isFinite(clone.createdAt)) {
        clone.createdAt = fallbackTime
    }
    if (typeof clone.updatedAt !== 'number' || !Number.isFinite(clone.updatedAt)) {
        clone.updatedAt = clone.createdAt
    }
    if (!clone.version) {
        clone.version = '1.0.0'
    }
    // 旧版 OneLook 导图可能缺省 type 字段，显式补全以便统一索引与去重
    if (!clone.type && clone.root && typeof clone.root === 'object') {
        clone.type = 'mindmap'
    }
    if (clone.type !== 'flowchart' && clone.type !== 'diagram' && (!clone.root || typeof clone.root !== 'object')) {
        throw new LegacyFileError('UNSUPPORTED_DOCUMENT', '导图文档缺少有效的 root 节点')
    }
    return clone
}

/**
 * 显式检查并规范化旧版 `.olook` 或 `.um` 文件（不改动原始备份内容）。
 * 返回源格式、内容摘要、目标 `.um` 规范文件名与原始不可变备份。
 */
export function inspectLegacyUmOrOlook(fileName: string, raw: string): LegacyFileInspection {
    if (typeof raw !== 'string' || !raw.trim()) {
        throw new LegacyFileError('INVALID_LEGACY_FILE', `文件内容为空: ${fileName}`)
    }
    const sourceFormat = detectUmFormat(raw)
    let parsed: UmFile
    try {
        parsed = parseUm(raw, fileName)
    } catch (err) {
        throw new LegacyFileError(
            'CORRUPT_PAYLOAD',
            err instanceof Error ? err.message : `无法解析文档: ${fileName}`,
        )
    }
    const fallbackTs = typeof parsed.created === 'number' && Number.isFinite(parsed.created) ? parsed.created : Date.now()
    const normalized = normalizeParsedDocument(parsed.document, fallbackTs)
    const canonicalDocDigest = canonicalContentDigest({ ...normalized, updatedAt: 0 })
    return {
        sourceFileName: fileName,
        sourceFormat,
        isLegacyOlook: sourceFormat === 'olook-json' || /\.olook$/i.test(fileName),
        sourceDigest: sha256Hex(raw),
        canonicalDocDigest,
        targetUmFilename: filenameFor(normalized),
        rawBackup: raw,
        wrapper: {
            version: parsed.version || '1.0.0',
            app: parsed.app || 'Unimap',
            created: normalized.createdAt,
            modified: typeof parsed.modified === 'number' ? parsed.modified : normalized.updatedAt,
            document: normalized,
        },
        document: normalized,
    }
}

/**
 * 将 `.olook` / 旧版 `.um` 显式转换为标准 `.um` 文本，同时完整保留原始可回退备份副本。
 */
export function convertLegacyOlookToUm(fileName: string, raw: string): LegacyOlookConversionResult {
    const inspected = inspectLegacyUmOrOlook(fileName, raw)
    const umContent = serializeUmFile(inspected.document, {
        app: 'Unimap',
        modified: inspected.document.updatedAt,
    })
    return {
        targetUmFilename: inspected.targetUmFilename,
        umContent,
        canonicalDocDigest: inspected.canonicalDocDigest,
        document: inspected.document,
        backup: {
            fileName,
            format: inspected.sourceFormat,
            raw: inspected.rawBackup,
            sha256: inspected.sourceDigest,
        },
    }
}

function slug(name: string): string {
    const cleaned = (name || '')
        .trim()
        .replace(/[^\p{L}\p{N}_-]+/gu, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '')
        .slice(0, 40)
    return cleaned || 'map'
}

/**
 * 默认生成标准 .um 文件名：干净语义名 `${slug(doc.name)}.um`。
 * 与 @uni/unimap-engine filenameFor 保持一致（不含 id 后缀）；
 * 同名冲突由存储层（volBackend）追加 `(1)`、`(2)` 序号去重，
 * 确保 resolveFile 结果与磁盘物理文件名完全一致。
 */
export function filenameFor(doc: AnyDocument): string {
    return `${slug(doc.name)}.um`
}
