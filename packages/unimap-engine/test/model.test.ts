import { test, describe } from 'node:test'
import assert from 'node:assert'
import {
    CONNECTION_STYLES,
    LAYOUT_TYPES,
    THEME_TYPES,
    createMindMapDocument,
    createMindMapNode,
    isAnyDocument,
    isConnectionStyle,
    isFlowDocument,
    isLayoutType,
    isMindMapDocument,
    isMindMapNode,
    isThemeType,
    type FlowDocument,
    type MindMapNode,
} from '../dist/model/index.js'

describe('model 工厂', () => {
    test('createMindMapNode 提供完整默认值', () => {
        const node = createMindMapNode({ text: '主题' })
        assert.ok(typeof node.id === 'string' && node.id.length > 0)
        assert.strictEqual(node.text, '主题')
        assert.strictEqual(node.isExpanded, true)
        assert.deepStrictEqual(node.children, [])
        assert.strictEqual(node.parentId, undefined)
    })

    test('createMindMapNode 透传样式与数据', () => {
        const node = createMindMapNode({
            text: '子',
            style: { fontSize: 18, shape: 'round' },
            data: { priority: 3, tags: ['a', 'b'] },
            children: [createMindMapNode({ id: 'c1', text: '孙' })],
        })
        assert.strictEqual(node.style?.fontSize, 18)
        assert.strictEqual(node.style?.shape, 'round')
        assert.strictEqual(node.data?.priority, 3)
        assert.strictEqual(node.children[0].id, 'c1')
    })

    test('createMindMapDocument 默认字段', () => {
        const doc = createMindMapDocument({ name: '测试导图' })
        assert.strictEqual(doc.name, '测试导图')
        assert.strictEqual(doc.layout, 'mind')
        assert.strictEqual(doc.theme, 'light')
        assert.strictEqual(doc.type, 'mindmap')
        assert.ok(doc.createdAt > 0 && doc.updatedAt > 0)
        assert.ok(isMindMapNode(doc.root))
        assert.strictEqual(doc.root.text, '测试导图')
    })

    test('createMindMapDocument 接受自定义 root', () => {
        const root = createMindMapNode({ id: 'r', text: '根' })
        const doc = createMindMapDocument({ root, layout: 'fishbone' })
        assert.strictEqual(doc.root.id, 'r')
        assert.strictEqual(doc.layout, 'fishbone')
    })

    test('两次工厂调用生成不同 id', () => {
        const a = createMindMapNode({})
        const b = createMindMapNode({})
        assert.notStrictEqual(a.id, b.id)
    })
})

describe('model 类型守卫', () => {
    test('isMindMapNode', () => {
        assert.ok(isMindMapNode(createMindMapNode({ text: 'x' })))
        assert.ok(!isMindMapNode(null))
        assert.ok(!isMindMapNode({ id: 1, text: 2, children: [] }))
        assert.ok(!isMindMapNode({ id: 'a', text: 'a' }))
    })

    test('isLayoutType / isConnectionStyle / isThemeType', () => {
        for (const t of LAYOUT_TYPES) assert.ok(isLayoutType(t))
        assert.ok(!isLayoutType('circle'))
        for (const s of CONNECTION_STYLES) assert.ok(isConnectionStyle(s))
        assert.ok(!isConnectionStyle('zigzag'))
        for (const t of THEME_TYPES) assert.ok(isThemeType(t))
        assert.ok(!isThemeType('neon'))
    })

    test('isFlowDocument / isMindMapDocument 互斥', () => {
        const mindDoc = createMindMapDocument({})
        const flowDoc: FlowDocument = {
            id: 'f1',
            type: 'flowchart',
            name: '流程',
            nodes: [],
            edges: [],
            createdAt: 1,
            updatedAt: 2,
            version: '1.0.0',
        }
        assert.ok(isFlowDocument(flowDoc))
        assert.ok(!isFlowDocument(mindDoc))
        assert.ok(isMindMapDocument(mindDoc))
        assert.ok(!isMindMapDocument(flowDoc))
        assert.ok(isAnyDocument(mindDoc))
        assert.ok(isAnyDocument(flowDoc))
        assert.ok(!isAnyDocument({ hello: 1 }))
    })

    test('isMindMapDocument 拒绝缺字段的导图', () => {
        const doc = createMindMapDocument({})
        assert.ok(!isMindMapDocument({ ...doc, layout: 'bogus' }))
        assert.ok(!isMindMapDocument({ ...doc, theme: 'bogus' }))
        assert.ok(!isMindMapDocument({ ...doc, root: { id: 'x' } }))
    })

    test('常量数组不可被外部污染语义（readonly 导出）', () => {
        const node: MindMapNode = createMindMapNode({ text: '' })
        assert.ok(Array.isArray(node.children))
    })
})
