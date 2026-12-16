import type { LiteratureExcerpt, MindMapDocument, MindMapNode, NodeData } from '@/types'

/**
 * 文献仓视图物化：视图节点（data.excerptView）是「文献摘录数据集」的只读引用，
 * data.excerpt 是物化出的渲染缓存（出处元数据 + 原文 + 上下文），
 * 供卡片盒（Zettelkasten）引用样式排版。摘录变化/文档打开时重新物化。
 */

export function isExcerptViewNode(node: MindMapNode): boolean {
    return !!node.data?.excerptView
}

/** 按摘录生成渲染用文摘卡片（纯函数）；摘录缺失给占位 */
export function materializeExcerpt(
    excerpt: LiteratureExcerpt | undefined,
    excerptId: string,
): NonNullable<NodeData['excerpt']> {
    if (!excerpt) {
        return {
            source: { title: `⚠ 摘录缺失（${excerptId}）` },
            text: '⚠ 文献摘录已删除或未加载',
        }
    }
    return {
        source: { ...excerpt.source },
        anchor: excerpt.anchor,
        text: excerpt.text,
        contextBefore: excerpt.contextBefore,
        contextAfter: excerpt.contextAfter,
    }
}

export function sameExcerpt(a: NodeData['excerpt'], b: NodeData['excerpt']): boolean {
    if (!a || !b) return a === b
    return (
        a.source.title === b.source.title &&
        a.source.author === b.source.author &&
        a.source.year === b.source.year &&
        a.source.locator === b.source.locator &&
        a.anchor === b.anchor &&
        a.text === b.text &&
        a.contextBefore === b.contextBefore &&
        a.contextAfter === b.contextAfter
    )
}

/**
 * 重新物化文档中所有文献仓视图节点。
 * @returns 有节点被更新的数量（调用方据此决定是否标记文档 updatedAt）
 */
export function syncDocumentExcerptViews(doc: MindMapDocument, excerptsById: Map<string, LiteratureExcerpt>): number {
    let changed = 0
    const walk = (node: MindMapNode) => {
        const view = node.data?.excerptView
        if (view) {
            const next = materializeExcerpt(excerptsById.get(view.excerptId), view.excerptId)
            if (!sameExcerpt(node.data!.excerpt, next)) {
                node.data!.excerpt = next
                changed += 1
            }
        }
        node.children.forEach(walk)
    }
    walk(doc.root)
    return changed
}

/** 当前文档中每条摘录被多少视图引用（删除确认用） */
export function countExcerptViewUsages(doc: MindMapDocument): Map<string, number> {
    const counts = new Map<string, number>()
    const walk = (node: MindMapNode) => {
        const excerptId = node.data?.excerptView?.excerptId
        if (excerptId) counts.set(excerptId, (counts.get(excerptId) ?? 0) + 1)
        node.children.forEach(walk)
    }
    walk(doc.root)
    return counts
}
