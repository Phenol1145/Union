import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
    createMindMapNode,
    fsTreeToMindMap,
    sanitizeFsName,
    splitNodeToSubtreeMaps,
} from '../dist/index.js'

describe('fstree: 导图与文件树双向转换', () => {
    test('sanitizeFsName: 安全清洗跨平台文件名', () => {
        assert.strictEqual(sanitizeFsName('  Hello/World?*:|"<>  '), 'Hello_World')
        assert.strictEqual(sanitizeFsName('第一章\n详细介绍'), '第一章')
        assert.strictEqual(sanitizeFsName('', 'default'), 'default')
    })

    test('splitNodeToSubtreeMaps: 将节点及其子树拆分为独立导图', () => {
        const root = createMindMapNode({
            text: '架构设计',
            children: [
                createMindMapNode({
                    text: '核心引擎',
                    children: [
                        createMindMapNode({ text: '布局模块' }),
                        createMindMapNode({ text: 'AST 模型' }),
                    ],
                }),
                createMindMapNode({
                    text: '桌面应用',
                    children: [
                        createMindMapNode({ text: 'TabBar' }),
                    ],
                }),
            ],
        })

        const res = splitNodeToSubtreeMaps(root)
        assert.strictEqual(res.folderName, '架构设计')
        assert.strictEqual(res.generatedMaps.length, 2)

        const map1 = res.generatedMaps[0]
        assert.strictEqual(map1.filename, '核心引擎.um')
        assert.strictEqual(map1.title, '核心引擎')
        assert.strictEqual(map1.document.root.text, '核心引擎')
        assert.strictEqual(map1.document.root.children.length, 2)
        assert.strictEqual(map1.wrapper.app, 'Unimap')

        const map2 = res.generatedMaps[1]
        assert.strictEqual(map2.filename, '桌面应用.um')
        assert.strictEqual(map2.document.root.children.length, 1)
    })

    test('splitNodeToSubtreeMaps: 处理重名子节点追加序号', () => {
        const root = createMindMapNode({
            text: '重复分类',
            children: [
                createMindMapNode({ text: '模块 A' }),
                createMindMapNode({ text: '模块 A' }),
                createMindMapNode({ text: '模块 A' }),
            ],
        })

        const res = splitNodeToSubtreeMaps(root)
        assert.strictEqual(res.generatedMaps.length, 3)
        assert.strictEqual(res.generatedMaps[0].filename, '模块 A.um')
        assert.strictEqual(res.generatedMaps[1].filename, '模块 A(1).um')
        assert.strictEqual(res.generatedMaps[1].document.root.text, '模块 A(1)')
        assert.strictEqual(res.generatedMaps[2].filename, '模块 A(2).um')
        assert.strictEqual(res.generatedMaps[2].document.root.text, '模块 A(2)')
    })

    test('fsTreeToMindMap: 文件树转思维导图', () => {
        const fsTree = {
            name: 'src',
            isDirectory: true,
            children: [
                {
                    name: 'components',
                    isDirectory: true,
                    children: [
                        { name: 'Button.vue', isDirectory: false, size: 1024 },
                        { name: 'Modal.vue', isDirectory: false, size: 2048 },
                    ],
                },
                {
                    name: 'index.ts',
                    isDirectory: false,
                    size: 512,
                },
            ],
        }

        const doc = fsTreeToMindMap(fsTree, { maxExpandDepth: 2 })
        assert.strictEqual(doc.name, 'src')
        assert.strictEqual(doc.root.text, 'src')
        assert.strictEqual(doc.root.children.length, 2)
        assert.strictEqual(doc.root.children[0].text, 'components')
        assert.strictEqual(doc.root.children[0].children.length, 2)
        assert.strictEqual(doc.root.children[0].data?.icon, '📁')
        assert.strictEqual(doc.root.children[1].text, 'index.ts')
        assert.strictEqual(doc.root.children[1].data?.icon, '📄')
    })
})
