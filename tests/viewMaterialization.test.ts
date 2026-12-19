import { describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import * as vscode from '../src/services/vscodeVol'
import { useCodeStore } from '../src/stores/codeStore'
import { useMapStore } from '../src/stores/mapStore'
import { parseUmDsl } from '@uni/unimap-engine'
import type { CodeSlice, Dataset, LiteratureExcerpt, MindMapDocument, MindMapNode } from '../src/types'
import {
    countCodeViewUsages,
    materializeCodeBlock,
    previewCode,
    sliceContent,
    sameCodeBlock,
    syncDocumentCodeViews,
} from '../src/services/codeViews'
import { materializeViewTable, syncDocumentViewNodes } from '../src/services/tableViews'
import {
    countExcerptViewUsages,
    materializeExcerpt,
    sameExcerpt,
    syncDocumentExcerptViews,
} from '../src/services/literatureViews'
import { getCodeGeometry, getCodeViewGeometry, getExcerptGeometry, hasAutoLayoutOnly } from '../src/utils/specialNodes'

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
        block!.lines.push('// hacked')
        expect(slice.lines.length).toBe(3)
    })

    it('缺失、错配或尚无内容的切片不能物化为警告代码', () => {
        expect(materializeCodeBlock(undefined, 'gone')).toBeUndefined()
        expect(materializeCodeBlock(slice, 'gone')).toBeUndefined()
        expect(materializeCodeBlock({ ...slice, lines: [] }, 'c1')).toBeUndefined()
    })

    it('syncDocumentCodeViews：首次物化、幂等跳过、断源时保留缓存并注明', () => {
        const view = node({ id: 'v1', data: { codeView: { codeId: 'c1' } } })
        const doc = docWith(view)
        const byId = new Map([[slice.id, slice]])

        expect(syncDocumentCodeViews(doc, byId)).toBe(1)
        expect(view.data?.codeBlock?.startLine).toBe(10)
        expect(view.data?.codeBlock?.lines).toHaveLength(3)
        // 内容不变 → 0（幂等）
        expect(syncDocumentCodeViews(doc, byId)).toBe(0)

        expect(syncDocumentCodeViews(doc, new Map())).toBe(0)
        expect(sameCodeBlock(view.data?.codeBlock, materializeCodeBlock(slice, 'c1'))).toBe(true)
        expect(previewCode(view)).toMatchObject({ status: 'cached', source: slice.lines.join('\n') })
    })

    it('重新打开不覆盖冲突缓存，预览只展示切片，明确刷新后更新缓存', () => {
        const view = node({ id: 'v', data: { codeView: { codeId: 'c1' }, codeBlock: materializeCodeBlock(slice, 'c1') } })
        const doc = docWith(view)
        const raw = '⚠ syntax\r\n\r\n\t</pre><script>throw 1</script>\n'
        const live = { ...slice, ...sliceContent(raw) }
        expect(live.lines).toEqual(['⚠ syntax', '', '\t</pre><script>throw 1</script>'])
        const current = new Map([[live.id, live]])
        expect(syncDocumentCodeViews(doc, current)).toBe(0)
        expect(view.data?.codeBlock?.lines).toEqual(slice.lines)
        expect(previewCode(view, live)).toMatchObject({ status: 'conflict', source: raw, firstLine: 10 })
        expect(syncDocumentCodeViews(doc, current, live.id)).toBe(1)
        expect(view.data?.codeBlock?.source).toBe(raw)
        expect(previewCode(view, live)).toMatchObject({ status: 'live', source: raw })
        expect(syncDocumentCodeViews(doc, new Map())).toBe(0)
        expect(previewCode(view)).toMatchObject({ status: 'cached', source: raw })
    })

    it('新旧宿主刷新保留可用原文，拒绝挂起期间已更改选区的旧回复', async () => {
        setActivePinia(createPinia())
        vi.useFakeTimers()
        vi.stubGlobal('window', { setTimeout })
        try {
            vi.spyOn(vscode.vscodeVol, 'active', 'get').mockReturnValue(true)
            const read = vi.spyOn(vscode, 'readCodeSliceSource')
            const store = useCodeStore()
            const map = useMapStore()
            const view = map.document.root
            view.data = { codeView: { codeId: 'c1' } }
            store.slices = [structuredClone(slice)]
            const source = '  a\r\n\r\nb\n'
            read.mockResolvedValueOnce({ source, lines: ['  a', '', 'b'], mtimeMs: 1 })
            expect(await store.refreshFromSource('c1')).toBe(true)
            expect(view.data.codeBlock?.source).toBe(source)
            read.mockResolvedValueOnce({ lines: ['x', 'y', 'z'], mtimeMs: 2 })
            expect(await store.refreshFromSource('c1')).toBe(true)
            expect(view.data.codeBlock?.source).toBeUndefined()
            expect(previewCode(view, store.byId('c1')).source).toBe('x\ny\nz')
            read.mockResolvedValueOnce({ lines: ['old path'], mtimeMs: 3 })
            const pending = store.refreshFromSource('c1')
            store.updateMeta('c1', { path: 'changed.ts' })
            expect(await pending).toBe(false)
            expect(store.byId('c1')?.lines).toEqual(['x', 'y', 'z'])
        } finally {
            vi.clearAllTimers()
            vi.useRealTimers()
            vi.unstubAllGlobals()
            vi.restoreAllMocks()
        }
    })

    it('旧版占位文本不进入高亮，合法的警告符号仍属源码', () => {
        const cache = { path: '⚠ 切片缺失（c1）', language: 'text', startLine: 1, lines: ['⚠ 代码切片已删除或未加载'] }
        const view = node({ id: 'v', data: { codeView: { codeId: 'c1' }, codeBlock: cache } })
        expect(previewCode(view)).toMatchObject({ status: 'missing', source: '' })
        const plain = node({ id: 'c', text: '⚠ text\r\n', data: { code: { language: 'text' } } })
        expect(previewCode(plain)).toMatchObject({ status: 'live', source: plain.text })
    })

    it('导图解析后按围栏正文布局与预览，标题单独保存', () => {
        const doc = parseUmDsl('mindmap\n  root((标题))\n    ~~~unknown\r\n      A\r\n\r\n    B\n    ~~~').document as MindMapDocument
        expect(previewCode(doc.root)).toMatchObject({
            status: 'live', title: '标题', language: 'unknown', source: '  A\r\n\r\nB\n',
        })
        expect(getCodeGeometry(doc.root).height).toBeGreaterThanOrEqual(22 + 3 * 19)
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

describe('关联表预览', () => {
    it('数据源或选定行丢失时保留原表，不以占位或部分选区覆盖', () => {
        const tableView = { datasetId: 'd1', rowIds: ['r1'], columnIds: ['k2', 'k1'] }
        const dataset: Dataset = { id: 'd1', name: 'D', createdAt: 0, updatedAt: 0,
            columns: [{ id: 'k1', name: 'A' }, { id: 'k2', name: 'A' }],
            rows: [{ id: 'r1', cells: { k1: '007', k2: '0' } }],
        }
        const view = node({ id: 'v', data: { tableView } })
        const doc = docWith(view)
        expect(materializeViewTable(undefined, tableView)).toBeUndefined()
        expect(syncDocumentViewNodes(doc, new Map([['d1', dataset]]))).toBe(1)
        expect(syncDocumentViewNodes(doc, new Map())).toBe(0)
        expect(syncDocumentViewNodes(doc, new Map([['d1', { ...dataset, rows: [] }]]))).toBe(0)
        expect(view.data?.table).toEqual({ header: ['A', 'A'], rows: [['0', '007']] })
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
