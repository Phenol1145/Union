import type { CodeSlice, MindMapDocument, MindMapNode, NodeData } from '@/types'
import { inspectBlock } from '@uni/presentation'

/**
 * 代码仓视图物化：视图节点（data.codeView）是「代码切片数据集」的只读引用，
 * data.codeBlock 是按切片物化出的渲染缓存（路径/语言/起始行/行数组）。
 * 文档打开时保留已有缓存，只有显式编辑或刷新切片后才替换。
 * 只读物化投影：绝不触碰底层源文件。
 */

export function isCodeViewNode(node: MindMapNode): boolean {
    return !!node.data?.codeView
}

/** 旧版行数组只负责布局和兼容读取。 */
export function sliceContent(source: string) {
    const lines = source.split(/\r\n?|\n/)
    if (source && lines[lines.length - 1] === '') lines.pop()
    return { source, lines }
}

function placeholder(cache: NodeData['codeBlock']) {
    return cache?.path?.startsWith('⚠ 切片缺失（') && cache.source === undefined &&
        cache.lines.length === 1 && cache.lines[0] === '⚠ 代码切片已删除或未加载'
}

interface CodePreview {
    status: 'live' | 'conflict' | 'cached' | 'missing'
    source: string
    language: string
    firstLine: number
    title?: string
}

/** Local, read-only preview. Detached caches are never used for typed delivery. */
export function previewCode(node: MindMapNode, slice?: CodeSlice): CodePreview {
    const cache = node.data?.codeBlock
    const missing: CodePreview = { status: 'missing', language: 'text', firstLine: 1, source: '' }
    try {
        const { block, title, diagnostics } = inspectBlock({ kind: 'unimap', node, slice })
        if (block.kind !== 'code') return missing
        return {
            status: diagnostics.includes('CACHE_CONFLICT') && !placeholder(cache) ? 'conflict' : 'live',
            title, language: block.language, source: block.source, firstLine: block.firstLine ?? 1,
        }
    } catch {
        if (!node.data?.codeView || !cache || placeholder(cache) || !cache.lines?.length) return missing
        return {
            status: 'cached', title: node.text, language: cache.language, firstLine: cache.startLine,
            source: cache.source ?? cache.lines.join('\n'),
        }
    }
}

export function materializeCodeBlock(
    slice: CodeSlice | undefined,
    codeId: string,
): NodeData['codeBlock'] {
    if (!slice || slice.id !== codeId || (!slice.lines.length && slice.source === undefined)) return
    return {
        path: slice.path,
        language: slice.language,
        startLine: slice.startLine,
        ...(slice.source === undefined ? { lines: [...slice.lines] } : sliceContent(slice.source)),
    }
}

export function sameCodeBlock(a: NodeData['codeBlock'], b: NodeData['codeBlock']): boolean {
    if (!a || !b) return a === b
    if (a.path !== b.path || a.language !== b.language || a.startLine !== b.startLine) return false
    if (a.source !== b.source || a.lines.length !== b.lines.length) return false
    return a.lines.every((line, i) => line === b.lines[i])
}

/**
 * 重新物化文档中所有代码仓视图节点。
 * @returns 有节点被更新的数量（调用方据此决定是否标记文档 updatedAt）
 */
export function syncDocumentCodeViews(doc: MindMapDocument, slicesById: Map<string, CodeSlice>, refreshedId?: string): number {
    let changed = 0
    const walk = (node: MindMapNode) => {
        const view = node.data?.codeView
        const cached = node.data?.codeBlock
        if (view && (!cached || placeholder(cached) || view.codeId === refreshedId)) {
            const next = materializeCodeBlock(slicesById.get(view.codeId), view.codeId)
            if (next && !sameCodeBlock(cached, next)) {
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
