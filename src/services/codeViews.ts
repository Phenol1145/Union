import type { CodeSlice, MindMapDocument, MindMapNode, NodeData } from '@/types'

/**
 * 代码仓视图物化：视图节点（data.codeView）是「代码切片数据集」的只读引用，
 * data.codeBlock 是按切片物化出的渲染缓存（路径/语言/起始行/行数组）。
 * 数据集变化、刷新快照、文档打开时都重新物化（缺失数据集给占位块）。
 * 只读物化投影：绝不触碰底层源文件。
 */

export function isCodeViewNode(node: MindMapNode): boolean {
    return !!node.data?.codeView
}

/** 按切片生成渲染用代码块（纯函数）；切片缺失给占位 */
export function materializeCodeBlock(
    slice: CodeSlice | undefined,
    codeId: string,
): NonNullable<NodeData['codeBlock']> {
    if (!slice) {
        return {
            path: `⚠ 切片缺失（${codeId}）`,
            language: 'text',
            startLine: 1,
            lines: ['⚠ 代码切片已删除或未加载'],
        }
    }
    return {
        path: slice.path,
        language: slice.language,
        startLine: slice.startLine,
        lines: [...slice.lines],
    }
}

export function sameCodeBlock(a: NodeData['codeBlock'], b: NodeData['codeBlock']): boolean {
    if (!a || !b) return a === b
    if (a.path !== b.path || a.language !== b.language || a.startLine !== b.startLine) return false
    if (a.lines.length !== b.lines.length) return false
    return a.lines.every((line, i) => line === b.lines[i])
}

/**
 * 重新物化文档中所有代码仓视图节点。
 * @returns 有节点被更新的数量（调用方据此决定是否标记文档 updatedAt）
 */
export function syncDocumentCodeViews(doc: MindMapDocument, slicesById: Map<string, CodeSlice>): number {
    let changed = 0
    const walk = (node: MindMapNode) => {
        const view = node.data?.codeView
        if (view) {
            const next = materializeCodeBlock(slicesById.get(view.codeId), view.codeId)
            if (!sameCodeBlock(node.data!.codeBlock, next)) {
                node.data!.codeBlock = next
                changed += 1
            }
        }
        node.children.forEach(walk)
    }
    walk(doc.root)
    return changed
}

/** 当前文档中每个代码切片被多少视图引用（删除确认用） */
export function countCodeViewUsages(doc: MindMapDocument): Map<string, number> {
    const counts = new Map<string, number>()
    const walk = (node: MindMapNode) => {
        const codeId = node.data?.codeView?.codeId
        if (codeId) counts.set(codeId, (counts.get(codeId) ?? 0) + 1)
        node.children.forEach(walk)
    }
    walk(doc.root)
    return counts
}
