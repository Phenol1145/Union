import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { MindMapNode } from '@/types'
import { KEYMAP_ACTIONS } from '@/services/keymap'
import {
    canDeepBindTypedNode,
    countTypedDependencySubtree,
} from '@/utils/typedNodes'

function makeNode(
    id: string,
    text: string,
    data?: MindMapNode['data'],
    children: MindMapNode[] = [],
): MindMapNode {
    const node: MindMapNode = {
        id,
        text,
        children,
        isExpanded: true,
        ...(data ? { data } : {}),
    }
    for (const child of children) {
        child.parentId = id
    }
    return node
}

describe('UniMap 浅绑定 (y) 与类型化深度绑定 (Y) — 移除 a 选子树', () => {
    it('KEYMAP_ACTIONS 已移除 layout:select-tree-shelf (a)，并保留无冲突的 y 浅绑定与 Y 深度绑定', () => {
        const selectTree = KEYMAP_ACTIONS.find(a => a.id === 'layout:select-tree-shelf')
        expect(selectTree).toBeUndefined()

        const layoutActions = KEYMAP_ACTIONS.filter(a => a.mode === 'layout')
        expect(layoutActions.some(a => a.defaultSequence.join(' ') === 'a')).toBe(false)

        const shallow = layoutActions.find(a => a.id === 'layout:yank-shelf')
        expect(shallow).toBeDefined()
        expect(shallow?.defaultSequence).toEqual(['y'])
        expect(shallow?.label).toBe('浅绑定节点（放入缓存栏）')

        const deep = layoutActions.find(a => a.id === 'layout:yank-deep-typed')
        expect(deep).toBeDefined()
        expect(deep?.defaultSequence).toEqual(['Y'])
        expect(deep?.label).toBe('深度绑定类型化节点（含全部后续依赖）')

        // 同模式所有默认序列与别名均无冲突
        const seen = new Map<string, string>()
        for (const action of layoutActions) {
            for (const seq of [action.defaultSequence, ...(action.aliases ?? [])]) {
                const token = seq.join(' ')
                expect(seen.has(token), `快捷键序列冲突: "${token}" (${seen.get(token)} vs ${action.id})`).toBe(false)
                seen.set(token, action.id)
            }
        }
    })

    it('canDeepBindTypedNode 仅对类型化块节点返回 true，对普通节点与边类型枢纽返回 false', () => {
        const plain = makeNode('n-plain', '普通节点')
        const emptyData = makeNode('n-empty', '空数据节点', {})
        const blockNoType = makeNode('n-notype', '无 typeId 块', { nodeKind: 'block' } as MindMapNode['data'])
        const edgeHub = makeNode('n-edge', '定义', {
            nodeKind: 'edge-type',
            edgeRole: 'definition',
        } as MindMapNode['data'])
        const sorryHub = makeNode('n-sorry', 'Sorry', {
            nodeKind: 'edge-type',
            edgeRole: 'sorry',
        } as MindMapNode['data'])
        const typedBlock = makeNode('n-typed', '注意力机制', {
            nodeKind: 'block',
            typeId: 'concept',
        } as MindMapNode['data'])

        expect(canDeepBindTypedNode(null)).toBe(false)
        expect(canDeepBindTypedNode(undefined)).toBe(false)
        expect(canDeepBindTypedNode(plain)).toBe(false)
        expect(canDeepBindTypedNode(emptyData)).toBe(false)
        expect(canDeepBindTypedNode(blockNoType)).toBe(false)
        expect(canDeepBindTypedNode(edgeHub)).toBe(false)
        expect(canDeepBindTypedNode(sorryHub)).toBe(false)
        expect(canDeepBindTypedNode(typedBlock)).toBe(true)
    })

    it('countTypedDependencySubtree 精确统计类型化根节点及其嵌套依赖子树节点数', () => {
        expect(countTypedDependencySubtree(null)).toEqual({ totalNodes: 0, dependencyNodes: 0 })

        const soloTyped = makeNode('t-solo', '孤立概念', {
            nodeKind: 'block',
            typeId: 'concept',
        } as MindMapNode['data'])
        expect(countTypedDependencySubtree(soloTyped)).toEqual({ totalNodes: 1, dependencyNodes: 0 })

        // 嵌套类型化结构：
        // root (concept)
        //   ├── edge:definition
        //   │     └── leaf-def
        //   └── edge:related
        //         └── nested (concept)
        //               └── edge:example
        //                     ├── ex-1
        //                     └── ex-2
        // 共 8 个节点，7 个后续依赖节点
        const nestedTree = makeNode(
            't-root',
            'Transformer',
            { nodeKind: 'block', typeId: 'concept' } as MindMapNode['data'],
            [
                makeNode(
                    'e-def',
                    '定义',
                    { nodeKind: 'edge-type', edgeRole: 'definition' } as MindMapNode['data'],
                    [makeNode('n-def-1', '基于自注意力的序列架构')],
                ),
                makeNode(
                    'e-rel',
                    '关联概念',
                    { nodeKind: 'edge-type', edgeRole: 'related', targetType: 'concept' } as MindMapNode['data'],
                    [
                        makeNode(
                            't-nested',
                            'Self-Attention',
                            { nodeKind: 'block', typeId: 'concept' } as MindMapNode['data'],
                            [
                                makeNode(
                                    'e-ex',
                                    '例子',
                                    { nodeKind: 'edge-type', edgeRole: 'example' } as MindMapNode['data'],
                                    [
                                        makeNode('n-ex-1', 'Multi-Head Attention'),
                                        makeNode('n-ex-2', 'Causal Masking'),
                                    ],
                                ),
                            ],
                        ),
                    ],
                ),
            ],
        )

        expect(countTypedDependencySubtree(nestedTree)).toEqual({
            totalNodes: 8,
            dependencyNodes: 7,
        })
    })

    it('MindMapCanvas.vue 与 ContextMenu.vue 静态回归：已移除 treeSelectionRootId / layout:select-tree-shelf，接入浅/深度绑定', () => {
        const canvasPath = path.resolve(__dirname, '../src/components/editor/MindMapCanvas.vue')
        const canvasSrc = fs.readFileSync(canvasPath, 'utf8')
        expect(canvasSrc).not.toContain('treeSelectionRootId')
        expect(canvasSrc).not.toContain('layout:select-tree-shelf')
        expect(canvasSrc).not.toContain('tree-selection-layer')
        expect(canvasSrc).toContain("case 'layout:yank-deep-typed':")
        expect(canvasSrc).toContain('canDeepBindTypedNode(node)')
        expect(canvasSrc).toContain('countTypedDependencySubtree(node)')
        expect(canvasSrc).toContain('深度绑定仅适用于类型化节点（普通节点请按 y 进行浅绑定）')
        expect(canvasSrc).toContain("scope: 'tree'")
        expect(canvasSrc).toContain('@yank-shallow="yankNodeShallow"')
        expect(canvasSrc).toContain('@yank-deep-typed="yankTypedNodeDeep"')

        const menuPath = path.resolve(__dirname, '../src/components/editor/ContextMenu.vue')
        const menuSrc = fs.readFileSync(menuPath, 'utf8')
        expect(menuSrc).toContain('浅绑定节点')
        expect(menuSrc).toContain('深度绑定（含全部后续依赖）')
        expect(menuSrc).toContain("emit('yank-shallow', id)")
        expect(menuSrc).toContain("emit('yank-deep-typed', id)")
    })
})
