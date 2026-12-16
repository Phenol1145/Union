/**
 * .um（Unimap）/ .olook（OneLook）文件编解码
 *
 * 提取自应用层 `src/services/umFile.ts`，改为纯函数编解码器：
 * 标准格式为 .um，向后兼容旧版 .olook（同一包装结构）。
 * 统一 DSL（类 Mermaid 纯文本）为默认序列化格式，旧版 JSON 包装无缝读取。
 */
import type { AnyDocument, MindMapDocument } from '../model/index.js'
import { isUmDsl, parseUmDsl, serializeUmDsl } from './mermaid.js'

/** .um / .olook 包装结构 */
export interface UmFile {
    version: string
    app: string
    created: number
    modified: number
    document: AnyDocument
}

/** 旧版 .olook 别名（同一结构） */
export type OLookFile = UmFile

const VALID_APPS = new Set(['Unimap', 'OneLook'])

export interface SerializeUmOptions {
    /** 包装 app 标识，默认 'Unimap'（写兼容旧格式时可传 'OneLook'） */
    app?: 'Unimap' | 'OneLook'
    /** 包装版本号，默认 '1.0.0' */
    version?: string
    /** 修改时间戳，默认 Date.now() */
    modified?: number
    /** JSON 缩进（2 = pretty print），默认 0 */
    pretty?: number
    /** 输出格式：'dsl'（默认，统一类 Mermaid 纯文本）或 'json'（旧版 JSON 包装） */
    format?: 'dsl' | 'json'
}

/** 构造 .um 包装（不序列化为字符串） */
export function makeWrapper(doc: AnyDocument, options: SerializeUmOptions = {}): UmFile {
    return {
        version: options.version ?? '1.0.0',
        app: options.app ?? 'Unimap',
        created: doc.createdAt,
        modified: options.modified ?? Date.now(),
        document: doc,
    }
}

/**
 * 校验并解析 .um / .olook 内容（自动嗅探格式）：
 * - `{` 开头 → 旧版 JSON 包装
 * - 其余（`---` frontmatter / `mindmap` 头）→ 统一 DSL
 */
export function parseUmFile(raw: string, file = '<unknown>'): UmFile {
    if (isUmDsl(raw)) return parseUmDsl(raw, file)
    let wrapper: unknown
    try {
        wrapper = JSON.parse(raw)
    } catch (cause) {
        // 兼容 ES2020 lib（两参 Error 构造需 ES2022）：手动挂 cause，运行时行为一致
        const error = new Error(`无效的 Unimap 文件（JSON 解析失败）: ${file}`)
        ;(error as Error & { cause?: unknown }).cause = cause
        throw error
    }
    if (typeof wrapper === 'string') {
        // 宿主 RPC 可能返回双重编码的原始文本：解开后再按 DSL 嗅探
        if (isUmDsl(wrapper)) return parseUmDsl(wrapper, file)
        throw new Error(`无效的 Unimap 文件: ${file}`)
    }
    const w = wrapper as Partial<UmFile> | null
    if (!w || typeof w !== 'object' || !VALID_APPS.has(String(w.app)) || !w.document) {
        throw new Error(`无效的 Unimap 文件: ${file}`)
    }
    return w as UmFile
}

/**
 * 序列化文档为 .um 字符串（与 parseUmFile 互为逆操作）。
 * 默认输出统一 DSL（format: 'dsl'）；传 format: 'json' 输出旧版 JSON 包装。
 */
export function serializeUmFile(doc: AnyDocument, options: SerializeUmOptions = {}): string {
    if ((options.format ?? 'dsl') === 'json') {
        return JSON.stringify(makeWrapper(doc, options), null, options.pretty ?? 0)
    }
    return serializeUmDsl(doc, options)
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
 * 不再硬拼 `-id8` 后缀，保证显示名与磁盘物理文件名 100% 一致；
 * 同名冲突由存储层（VaultManager / volBackend）追加 `(1)`、`(2)` 序号去重。
 */
export function filenameFor(doc: AnyDocument): string {
    return `${slug(doc.name)}.um`
}

/** 判断解析结果是否为导图文档（区别于流程图 / Mermaid 多图文档） */
export function isMindMapFile(file: UmFile): file is UmFile & { document: MindMapDocument } {
    const t = (file.document as { type?: string }).type
    return t !== 'flowchart' && t !== 'diagram'
}
