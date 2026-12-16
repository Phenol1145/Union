import type { AnyDocument } from '@/types'
import { isUmDsl, parseUmDsl } from '@uni/unimap-engine'

/**
 * .um / .olook 文件格式与命名规则（tripleVol / vscodeVol 共用）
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
