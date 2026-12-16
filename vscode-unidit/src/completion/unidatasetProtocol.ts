import { DatasetCategory, VaultEntity } from './types'

/**
 * unidataset:// 协议工具库
 *
 * 规范：
 * - 导图节点：unidataset://graphs/<id>#node=<nodeId>
 * - 文档段落：unidataset://docs/<id>#section=<sectionId>
 * - 表格条目：unidataset://tables/<id>#row=<rowId>
 * - 代码切片：unidataset://code/<id>#L<startLine>-L<endLine>
 * - 论文引文：unidataset://literature/<id>#cite=<citeKey>
 */

export function buildUnidatasetUri(
    category: DatasetCategory,
    id: string,
    fragment?: string,
): string {
    const cleanId = encodeURIComponent(id.trim())
    const base = `unidataset://${category}/${cleanId}`
    if (!fragment) {
        return base
    }
    const cleanFrag = fragment.startsWith('#') ? fragment.slice(1) : fragment
    return `${base}#${cleanFrag}`
}

export interface ParsedUnidatasetUri {
    category: DatasetCategory
    id: string
    fragment?: string
    params: Record<string, string>
}

export function parseUnidatasetUri(uriString: string): ParsedUnidatasetUri | null {
    if (!uriString.startsWith('unidataset://')) {
        return null
    }
    try {
        const url = new URL(uriString)
        const category = url.hostname as DatasetCategory
        const id = decodeURIComponent(url.pathname.replace(/^\//, ''))
        const fragment = url.hash ? url.hash.slice(1) : undefined

        const params: Record<string, string> = {}
        if (fragment) {
            const parts = fragment.split('&')
            for (const part of parts) {
                const [k, v] = part.split('=')
                if (k) {
                    params[decodeURIComponent(k)] = v ? decodeURIComponent(v) : ''
                }
            }
        }

        return { category, id, fragment, params }
    } catch {
        return null
    }
}

/**
 * 格式化为 Markdown 绑定引用
 * 选中后自动插入格式化的绑定引用，例如：
 * - [节点名](unidataset://graphs/<id>#node=<id>)
 * - [@Vaswani2017](unidataset://literature/1706.03762#cite=vaswani2017)
 */
export function formatMarkdownReference(entity: VaultEntity): string {
    // 论文类如果是 @ 触发或引文，可带上 @ 前缀保持学术引用惯例
    let displayTitle = entity.title.trim()
    if (entity.category === 'literature' || entity.category === 'papers') {
        if (entity.subId && !displayTitle.startsWith('@')) {
            displayTitle = `@${displayTitle}`
        }
    }
    return `[${displayTitle}](${entity.uri})`
}
