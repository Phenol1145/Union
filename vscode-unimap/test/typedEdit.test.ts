import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { MindMapDocument, MindMapNode } from '@uni/unimap-engine/model'
import { parseUmFile, serializeUmFile } from '@uni/unimap-engine/codec'
import {
    BUILTIN_TYPE_SCHEMAS,
    DEFAULT_TYPED_CONFIRM_NODE_THRESHOLD,
    NONE_TYPE_ID,
    addBlockViaEdgeSlot,
    appendBlockToEdgeHub,
    assignNodeType,
    countAffectedSubtreeNodes,
    filterVisibleTreeForLayout,
    getEdgeSlotChoices,
    getEffectiveNodeType,
    getTypeBadgeColor,
    getTypeBadgeLabel,
    insertSiblingUnderEdgeHub,
    isEdgeTypeNode,
    isEmptyEdgeTypeNode,
    isHiddenEmptyEdgeTypeNode,
    isSorryEdgeNode,
    isTypeCompatible,
    isTypedBlockNode,
    needsTypedOperationConfirm,
    resolveEnterBehavior,
    resolveTabBehavior,
    untypeNode,
} from '../../src/utils/typedNodes'
import { calculateNodeSize } from '../../src/utils/nodeContentMetrics'
import { computeLayout, flattenLayout } from '@uni/unimap-engine'

function makeNode(id: string, text: string, parentId?: string, children: MindMapNode[] = []): MindMapNode {
    return {
        id,
        text,
        parentId,
        children,
        isExpanded: true,
    }
}

function idSeq(prefix = 'gen') {
    let n = 0
    return () => `${prefix}-${++n}`
}

describe('Wave 1 增量类型化编辑（Block -> EdgeType -> Block + Sorry）', () => {
    const conceptSchema = BUILTIN_TYPE_SCHEMAS.find(t => t.id === 'concept')!
    const taskSchema = BUILTIN_TYPE_SCHEMAS.find(t => t.id === 'task')!

    it('assignNodeType：无子节点时预创建全部声明槽位边节点，且不创建冗余 Sorry 边', () => {
        const node = makeNode('n1', '微积分')
        const res = assignNodeType(node, conceptSchema, { createId: idSeq('slot') })

        expect(res.wrappedCount).toBe(0)
        expect(res.createdEdgeCount).toBe(4)
        expect(res.sorryHub).toBeUndefined()
        expect(isTypedBlockNode(node)).toBe(true)
        expect(node.data?.nodeKind).toBe('block')
        expect(node.data?.typeId).toBe('concept')
        expect(node.children.map(c => c.data?.edgeRole)).toEqual(['definition', 'example', 'related', 'contrast'])
        expect(node.children.every(c => isEmptyEdgeTypeNode(c) && !isSorryEdgeNode(c))).toBe(true)
        expect(getTypeBadgeLabel(node, BUILTIN_TYPE_SCHEMAS)).toBe('概念')
    })

    it('assignNodeType：已有普通子节点时，预创建全部声明槽位并将普通子节点无损包入末尾 Sorry 边枢纽', () => {
        const childA = makeNode('c1', '导数', 'n1')
        const childB = makeNode('c2', '积分', 'n1')
        const node = makeNode('n1', '微积分', undefined, [childA, childB])

        const res = assignNodeType(node, conceptSchema, { createId: idSeq('hub') })

        expect(res.wrappedCount).toBe(2)
        expect(res.createdEdgeCount).toBe(4)
        expect(res.sorryHub).toBeDefined()
        expect(node.children.map(c => c.data?.edgeRole)).toEqual([
            'definition',
            'example',
            'related',
            'contrast',
            'sorry',
        ])

        const hub = node.children[4]!
        expect(hub.id).toBe('hub-5')
        expect(hub.text).toBe('Sorry')
        expect(hub.parentId).toBe('n1')
        expect(isEdgeTypeNode(hub)).toBe(true)
        expect(isSorryEdgeNode(hub)).toBe(true)
        expect(hub.data).toEqual({ nodeKind: 'edge-type', edgeRole: 'sorry' })

        expect(hub.children.map(c => c.text)).toEqual(['导数', '积分'])
        expect(hub.children.every(c => c.parentId === hub.id)).toBe(true)
    })

    it('untypeNode：移除类型字段并 100% 无损拍平所有直接子级 edge-type（空边自动清除不留垃圾）', () => {
        const node = makeNode('n1', '微积分', undefined, [
            makeNode('c1', '导数', 'n1'),
            makeNode('c2', '积分', 'n1'),
        ])
        assignNodeType(node, conceptSchema, { createId: idSeq('h') })
        addBlockViaEdgeSlot(
            node,
            { role: 'definition', label: '定义', targetType: '*' },
            BUILTIN_TYPE_SCHEMAS,
            { createId: idSeq('d'), blockText: '研究变化率与累积量' },
        )

        expect(node.children).toHaveLength(5) // 4 声明槽位 + Sorry
        const untyped = untypeNode(node)

        expect(untyped.flattenedCount).toBe(5)
        expect(untyped.liftedCount).toBe(3)
        expect(node.data).toBeUndefined()
        expect(isTypedBlockNode(node)).toBe(false)
        expect(node.children.map(c => c.text)).toEqual(['研究变化率与累积量', '导数', '积分'])
        expect(node.children.every(c => c.parentId === 'n1')).toBe(true)
    })

    it('Tab/Enter 流转：同槽位复用预创建边类型枢纽，并按 targetType 自动预赋予子块类型', () => {
        const node = makeNode('n1', '线性代数')
        assignNodeType(node, conceptSchema, { createId: idSeq('a') })

        // Tab on typed block -> pick-edge-slot
        expect(resolveTabBehavior(node)).toBe('pick-edge-slot')

        const choices = getEdgeSlotChoices(node, BUILTIN_TYPE_SCHEMAS)
        expect(choices.some(c => c.role === 'related' && c.targetType === 'concept')).toBe(true)
        expect(choices[choices.length - 1]?.role).toBe('sorry')

        // 选择已预创建的 related 槽位 -> 复用该枢纽 + 预赋予 concept 类型的子块
        const first = addBlockViaEdgeSlot(
            node,
            { role: 'related', label: '关联概念', targetType: 'concept' },
            BUILTIN_TYPE_SCHEMAS,
            { createId: idSeq('r1'), blockText: '矩阵' },
        )
        expect(first.reusedEdge).toBe(true)
        expect(first.edgeHub.data).toEqual({
            nodeKind: 'edge-type',
            edgeRole: 'related',
            targetType: 'concept',
        })
        expect(first.newBlock.data).toEqual({ nodeKind: 'block', typeId: 'concept' })

        // 再次选择同一 related 槽位 -> 复用已有 edge-type 枢纽（同类型块连接同一个边类型节点）
        const second = addBlockViaEdgeSlot(
            node,
            { role: 'related', label: '关联概念', targetType: 'concept' },
            BUILTIN_TYPE_SCHEMAS,
            { createId: idSeq('r2'), blockText: '特征值' },
        )
        expect(second.reusedEdge).toBe(true)
        expect(second.edgeHub.id).toBe(first.edgeHub.id)
        expect(node.children).toHaveLength(4)
        expect(first.edgeHub.children.map(c => c.text)).toEqual(['矩阵', '特征值'])

        // Tab on edge-type hub -> add-block-under-edge（继承 targetType）
        expect(resolveTabBehavior(first.edgeHub)).toBe('add-block-under-edge')
        const third = appendBlockToEdgeHub(first.edgeHub, BUILTIN_TYPE_SCHEMAS, {
            createId: idSeq('r3'),
            text: '向量空间',
        })
        expect(third.data).toEqual({ nodeKind: 'block', typeId: 'concept' })

        // Enter on edge-type hub -> pick-edge-slot-on-parent
        expect(resolveEnterBehavior(first.edgeHub, node)).toBe('pick-edge-slot-on-parent')

        // Enter on block under edge-type hub -> add-sibling-under-edge（继承 targetType）
        expect(resolveEnterBehavior(first.newBlock, first.edgeHub)).toBe('add-sibling-under-edge')
        const sibling = insertSiblingUnderEdgeHub(first.edgeHub, first.newBlock.id, BUILTIN_TYPE_SCHEMAS, {
            createId: idSeq('r4'),
            text: '行列式',
        })
        expect(sibling.data).toEqual({ nodeKind: 'block', typeId: 'concept' })
        expect(first.edgeHub.children.map(c => c.text)).toEqual(['矩阵', '行列式', '特征值', '向量空间'])
    })

    it('hideEmptyEdgeTypes：布局层隐藏无连接空边类型节点，绝不修改底层 MindMapDocument', () => {
        const root = makeNode('r', '微积分')
        assignNodeType(root, conceptSchema, { createId: idSeq('e') })
        addBlockViaEdgeSlot(
            root,
            { role: 'definition', label: '定义', targetType: '*' },
            BUILTIN_TYPE_SCHEMAS,
            { createId: idSeq('b'), blockText: '变化率' },
        )

        // 显示全部：根 + 4 边枢纽 + 1 子块 = 6 个布局节点
        const fullTree = filterVisibleTreeForLayout(root, false)
        const fullFlat = flattenLayout(computeLayout(fullTree, { algorithm: 'mind' }))
        expect(fullFlat).toHaveLength(6)

        // 开启隐藏空边：仅保留根 + 有子块的 definition 边 + 子块 = 3 个布局节点
        const filteredTree = filterVisibleTreeForLayout(root, true)
        const filteredFlat = flattenLayout(computeLayout(filteredTree, { algorithm: 'mind' }))
        expect(filteredFlat.map(n => n.node.text)).toEqual(['微积分', '定义', '变化率'])
        expect(isHiddenEmptyEdgeTypeNode(root.children[0], true)).toBe(false)
        expect(isHiddenEmptyEdgeTypeNode(root.children[1], true)).toBe(true)

        // 底层文档树完全未被修改；关闭隐藏后立即恢复全部 6 个节点
        expect(root.children).toHaveLength(4)
        const restoredFlat = flattenLayout(computeLayout(filterVisibleTreeForLayout(root, false), { algorithm: 'mind' }))
        expect(restoredFlat).toHaveLength(6)
    })

    it('countAffectedSubtreeNodes 与 needsTypedOperationConfirm：默认阈值 20 与自定义阈值', () => {
        const buildTree = (childCount: number) => {
            const r = makeNode('root', '大节点')
            for (let i = 0; i < childCount; i++) {
                r.children.push(makeNode(`c-${i}`, `子节点 ${i}`, 'root'))
            }
            return r
        }

        const tree20 = buildTree(19) // 1 root + 19 children = 20
        expect(countAffectedSubtreeNodes(tree20)).toBe(20)
        expect(needsTypedOperationConfirm(tree20)).toBe(false)
        expect(needsTypedOperationConfirm(tree20, DEFAULT_TYPED_CONFIRM_NODE_THRESHOLD)).toBe(false)
        expect(needsTypedOperationConfirm(tree20, 10)).toBe(true)

        const tree21 = buildTree(20) // 1 root + 20 children = 21
        expect(countAffectedSubtreeNodes(tree21)).toBe(21)
        expect(needsTypedOperationConfirm(tree21)).toBe(true)
        expect(needsTypedOperationConfirm(tree21, 25)).toBe(false)
    })

    it('未类型化节点隐式为 None 类型（不写入 data.typeId）且不参与类型校验', () => {
        const plain = makeNode('p1', '普通节点')
        expect(getEffectiveNodeType(plain)).toBe(NONE_TYPE_ID)
        expect(plain.data).toBeUndefined()

        const typed = makeNode('t1', '概念节点')
        typed.data = { nodeKind: 'block', typeId: 'concept' }
        expect(getEffectiveNodeType(typed)).toBe('concept')

        expect(isTypeCompatible(NONE_TYPE_ID, 'concept')).toBe(true)
        expect(isTypeCompatible(undefined, 'concept')).toBe(true)
        expect(isTypeCompatible(null, 'concept')).toBe(true)
        expect(isTypeCompatible('concept', 'concept')).toBe(true)
        expect(isTypeCompatible('task', 'concept')).toBe(false)
        expect(isTypeCompatible('task', '*')).toBe(true)
        expect(isTypeCompatible('task', NONE_TYPE_ID)).toBe(true)
    })

    it('普通无类型节点保持 100% 原有 Tab / Enter 行为', () => {
        const root = makeNode('r', '普通导图')
        const plain = makeNode('p1', '普通节点', 'r')
        root.children.push(plain)

        expect(resolveTabBehavior(plain)).toBe('default')
        expect(resolveEnterBehavior(plain, root)).toBe('default')
    })

    it('边类型枢纽节点紧凑尺寸计算 & .um 序列化往返无损保留类型契约', () => {
        const root = makeNode('r', '项目任务')
        assignNodeType(root, taskSchema, { createId: idSeq('t') })
        const added = addBlockViaEdgeSlot(
            root,
            { role: 'subtask', label: '子任务', targetType: 'task' },
            BUILTIN_TYPE_SCHEMAS,
            { createId: idSeq('s'), blockText: '实现类型编辑' },
        )

        // 边类型枢纽节点高度为紧凑 24px（小于普通节点 36px）
        const edgeSize = calculateNodeSize(added.edgeHub)
        const blockSize = calculateNodeSize(added.newBlock)
        expect(edgeSize.height).toBe(24)
        expect(blockSize.height).toBeGreaterThanOrEqual(36)

        const doc: MindMapDocument = {
            id: 'doc-typed-1',
            name: '项目任务',
            root,
            layout: 'mind',
            theme: 'light',
            createdAt: 1,
            updatedAt: 2,
            version: '0.1.0',
        }
        const umText = serializeUmFile(doc)
        const parsed = parseUmFile(umText, 'typed.um')
        const parsedRoot = (parsed.document as MindMapDocument).root
        expect(parsedRoot.data?.nodeKind).toBe('block')
        expect(parsedRoot.data?.typeId).toBe('task')
        expect(parsedRoot.children[0]?.data?.nodeKind).toBe('edge-type')
        expect(parsedRoot.children[0]?.data?.edgeRole).toBe('subtask')
        expect(parsedRoot.children[0]?.data?.targetType).toBe('task')
        expect(parsedRoot.children[0]?.children[0]?.data?.nodeKind).toBe('block')
        expect(parsedRoot.children[0]?.children[0]?.data?.typeId).toBe('task')
    })

    it('getTypeBadgeColor：支持 .umt 扩展的 badgeColor 与缺失时优雅回退 undefined', () => {
        const umtCatalog = [
            {
                id: 'theorem',
                name: '定理',
                badgeColor: '#2563eb',
                edgeStyle: 'dashed',
                slots: [{ role: 'proof', label: '证明', color: '#10b981' }],
            },
            {
                id: 'plain-custom',
                name: '自定义无色',
                slots: [],
            },
        ]
        const thm = makeNode('t1', '拉格朗日中值定理')
        thm.data = { nodeKind: 'block', typeId: 'theorem' }
        expect(getTypeBadgeLabel(thm, umtCatalog)).toBe('定理')
        expect(getTypeBadgeColor(thm, umtCatalog)).toBe('#2563eb')

        const plainCustom = makeNode('t2', '普通自定义')
        plainCustom.data = { nodeKind: 'block', typeId: 'plain-custom' }
        expect(getTypeBadgeColor(plainCustom, umtCatalog)).toBeUndefined()

        const untyped = makeNode('t3', '未类型化')
        expect(getTypeBadgeColor(untyped, umtCatalog)).toBeUndefined()
    })
})
