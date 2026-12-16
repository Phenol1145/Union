import { describe, expect, it } from 'vitest'
import type { CodeSlice, LiteratureExcerpt, MindMapDocument, MindMapNode } from '../src/types'
import {
    countCodeViewUsages,
    materializeCodeBlock,
    sameCodeBlock,
    syncDocumentCodeViews,
} from '../src/services/codeViews'
import {
    countExcerptViewUsages,
    materializeExcerpt,
    sameExcerpt,
    syncDocumentExcerptViews,
} from '../src/services/literatureViews'
import { getCodeViewGeometry, getExcerptGeometry, hasAutoLayoutOnly } from '../src/utils/specialNodes'

/**
 * 视图物化单元测试：CodeBlock View / Excerpt View 的
 * 只读投影（真源 → 渲染缓存）、缺失占位、用量统计与几何。
 */

function node(partial: Partial<MindMapNode> & { id: string }): MindMapNode {
    return { text: '', children: [], isExpanded: true, ...partial }
}

function docWith(...nodes: MindMapNode[]): MindMapDocument {
    return {
        id: 'doc-1',
        name: '测试文档',
        root: node({ id: 'root', children: nodes }),
        layout: 'mind',
        theme: 'light',
        createdAt: 1,
        updatedAt: 1,
        version: '1.0.0',
    }
}

const slice: CodeSlice = {
    id: 'c1',
    name: '求和函数',
    path: 'src/sum.ts',
    language: 'typescript',
    startLine: 10,
    endLine: 12,
    lines: ['export function sum(a: number, b: number) {', '  return a + b', '}'],
    createdAt: 1,
    updatedAt: 1,
}

const excerpt: LiteratureExcerpt = {
    id: 'e1',
    name: '考工记·总叙',
    anchor: 'chapter-1',
    source: { title: '考工记', author: '佚名', year: '先秦', locator: 'p.3' },
    text: '天有时，地有气，材有美，工有巧。',
    contextBefore: '国有六职。',
    contextAfter: '合此四者，然后可以为良。',
    createdAt: 1,
    updatedAt: 1,
}

describe('CodeBlock 物化', () => {
    it('materializeCodeBlock：切片 → codeBlock 投影（含行拷贝）', () => {
        const block = materializeCodeBlock(slice, 'c1')
        expect(block).toEqual({ path: 'src/sum.ts', language: 'typescript', startLine: 10, lines: [...slice.lines] })
        // 行数组是拷贝：改投影不影响数据集
        block.lines.push('// hacked')
        expect(slice.lines.length).toBe(3)
    })

    it('materializeCodeBlock：缺失切片给占位', () => {
        const block = materializeCodeBlock(undefined, 'gone')
        expect(block.path).toContain('gone')
        expect(block.lines[0]).toContain('⚠')
    })

    it('syncDocumentCodeViews：首次物化、幂等跳过、删除后回落占位', () => {
        const view = node({ id: 'v1', data: { codeView: { codeId: 'c1' } } })
        const doc = docWith(view)
        const byId = new Map([[slice.id, slice]])

        expect(syncDocumentCodeViews(doc, byId)).toBe(1)
        expect(view.data?.codeBlock?.startLine).toBe(10)
        expect(view.data?.codeBlock?.lines).toHaveLength(3)
        // 内容不变 → 0（幂等）
        expect(syncDocumentCodeViews(doc, byId)).toBe(0)

        // 数据集删除 → 重新物化为占位
        expect(syncDocumentCodeViews(doc, new Map())).toBe(1)
        expect(view.data?.codeBlock?.path).toContain('⚠')
        expect(sameCodeBlock(view.data?.codeBlock, materializeCodeBlock(undefined, 'c1'))).toBe(true)
    })

    it('countCodeViewUsages：嵌套树与多引用计数', () => {
        const doc = docWith(
            node({ id: 'a', data: { codeView: { codeId: 'c1' } }, children: [node({ id: 'a1', data: { codeView: { codeId: 'c1' } } })] }),
            node({ id: 'b', data: { codeView: { codeId: 'c2' } } }),
        )
        const counts = countCodeViewUsages(doc)
        expect(counts.get('c1')).toBe(2)
        expect(counts.get('c2')).toBe(1)
    })
})

describe('Excerpt 物化', () => {
    it('materializeExcerpt：摘录 → Zettelkasten 卡片投影', () => {
        const card = materializeExcerpt(excerpt, 'e1')
        expect(card.source.title).toBe('考工记')
        expect(card.anchor).toBe('chapter-1')
        expect(card.text).toContain('工有巧')
        expect(card.contextAfter).toContain('可以为良')
    })

    it('materializeExcerpt：缺失摘录给占位', () => {
        const card = materializeExcerpt(undefined, 'gone')
        expect(card.source.title).toContain('gone')
        expect(card.text).toContain('⚠')
    })

    it('syncDocumentExcerptViews：物化、幂等、更新正文触发重物化', () => {
        const view = node({ id: 'v2', data: { excerptView: { excerptId: 'e1' } } })
        const doc = docWith(view)
        const byId = new Map([[excerpt.id, excerpt]])

        expect(syncDocumentExcerptViews(doc, byId)).toBe(1)
        expect(syncDocumentExcerptViews(doc, byId)).toBe(0)

        const edited: LiteratureExcerpt = { ...excerpt, text: '改后的原文' }
        expect(syncDocumentExcerptViews(doc, new Map([[edited.id, edited]]))).toBe(1)
        expect(view.data?.excerpt?.text).toBe('改后的原文')
        expect(sameExcerpt(view.data?.excerpt, materializeExcerpt(edited, 'e1'))).toBe(true)
    })

    it('countExcerptViewUsages：正确计数', () => {
        const doc = docWith(
            node({ id: 'x', data: { excerptView: { excerptId: 'e1' } } }),
            node({ id: 'y', data: { excerptView: { excerptId: 'e1' } } }),
        )
        expect(countExcerptViewUsages(doc).get('e1')).toBe(2)
    })
})

describe('视图几何与布局接管', () => {
    it('getCodeViewGeometry：随行数增长，缺失占位也有安全尺寸', () => {
        const withBlock = node({ id: 'g1', data: { codeView: { codeId: 'c1' }, codeBlock: materializeCodeBlock(slice, 'c1') } })
        const geo = getCodeViewGeometry(withBlock)
        expect(geo.width).toBeGreaterThan(0)
        expect(geo.height).toBeGreaterThanOrEqual(24 + 3 * 19)

        const missing = node({ id: 'g2', data: { codeView: { codeId: 'nope' } } })
        expect(getCodeViewGeometry(missing).height).toBeGreaterThan(0)
    })

    it('getExcerptGeometry：正文折行影响高度，宽度固定', () => {
        const withExcerpt = node({ id: 'g3', data: { excerptView: { excerptId: 'e1' }, excerpt: materializeExcerpt(excerpt, 'e1') } })
        const geo = getExcerptGeometry(withExcerpt)
        expect(geo.width).toBe(340)
        expect(geo.height).toBeGreaterThanOrEqual(84)

        const long = node({
            id: 'g4',
            data: {
                excerptView: { excerptId: 'e1' },
                excerpt: materializeExcerpt({ ...excerpt, text: '长'.repeat(500) }, 'e1'),
            },
        })
        expect(getExcerptGeometry(long).height).toBeGreaterThan(geo.height)
    })

    it('hasAutoLayoutOnly：两类视图节点均接管布局', () => {
        expect(hasAutoLayoutOnly(node({ id: 'h1', data: { codeView: { codeId: 'c1' } } }))).toBe(true)
        expect(hasAutoLayoutOnly(node({ id: 'h2', data: { excerptView: { excerptId: 'e1' } } }))).toBe(true)
        expect(hasAutoLayoutOnly(node({ id: 'h3' }))).toBe(false)
    })
})
