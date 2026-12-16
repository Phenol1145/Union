import type { MindMapDocument } from '@/types'

const DEFAULT_NAME = '未命名导图'
const PLACEHOLDER_ROOT = '中心主题'
const MAX_NAME_LENGTH = 120

/**
 * 导图名称由根节点文本派生：取第一行有效内容，去掉标题/列表前缀。
 * 文件名（.olook）会再经过 slug 清洗，这里保留可读文本。
 */
export function deriveMindMapName(rootText: string): string {
    for (const rawLine of (rootText || '').split('\n')) {
        const line = rawLine.trim()
        if (!line) continue
        const cleaned = line
            .replace(/^#{1,6}\s+/, '')
            .replace(/^[-*+]\s+/, '')
            .trim()
        if (cleaned) return cleaned.slice(0, MAX_NAME_LENGTH)
    }
    return DEFAULT_NAME
}

/**
 * 强制 doc.name 与根节点文本一致。
 * 旧文档迁移：根节点仍是「中心主题」占位符时，用已有文件名回填根节点，
 * 保留用户通过旧重命名接口起的名字；其它情况以根节点为唯一来源。
 */
export function syncMindMapName(doc: MindMapDocument): boolean {
    if (!doc?.root) return false
    const text = typeof doc.root.text === 'string' ? doc.root.text : ''
    const trimmed = text.trim()

    if (!trimmed || trimmed === PLACEHOLDER_ROOT) {
        const existing = (doc.name || '').trim()
        doc.root.text = existing && existing !== PLACEHOLDER_ROOT ? existing : DEFAULT_NAME
    }

    const derived = doc.root.text || deriveMindMapName(doc.root.text)
    if (doc.name === derived) return false
    doc.name = derived
    return true
}
