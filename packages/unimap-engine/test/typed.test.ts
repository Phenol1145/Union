import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
    NONE_TYPE_ID,
    SORRY_EDGE_ROLE,
    assignNodeType,
    createMindMapDocument,
    createMindMapNode,
    createTypedBlockForEdge,
    ensureEdgeTypeChild,
    getEffectiveNodeType,
    isEdgeTypeNode,
    isSorryEdgeNode,
    isTypeCompatible,
    isTypedBlockNode,
    parseUmFile,
    serializeUmFile,
    untypeNode,
} from '../dist/index.js'
import type { TypedSchemaLike } from '../dist/index.js'

const CONCEPT_SCHEMA: TypedSchemaLike = {
    id: 'concept',
    slots: [
        { role: 'definition', label: '定义' },
        { role: 'example', label: '例子' },
        { role: 'prerequisite', label: '前置概念', targetType: 'concept' },
        { role: 'reference', label: '参考', targetType: '*' },
    ],
}

const ARGUMENT_SCHEMA: TypedSchemaLike = {
    id: 'argument',
    slots: [
        { role: 'claim', label: '论点' },
        { role: 'evidence', label: '证据' },
    ],
}

describe('UniMap 增量类型化树原语 (typed.ts)', () => {
    it('assignNodeType -> sorry 包裹 -> 迁入具名边 -> createTypedBlockForEdge -> untypeNode 100% 无损扁平化', () => {
        const c1 = createMindMapNode({ id: 'c1', text: '定义草稿' })
        const c2 = createMindMapNode({ id: 'c2', text: '例子草稿' })
        const block = createMindMapNode({
            id: 'root-concept',
            text: '同伦类型论',
            data: { note: '保留备注' },
            children: [c1, c2],
        })

        assert.equal(isTypedBlockNode(block), false)
        assert.equal(isEdgeTypeNode(block), false)

        // 1) assignNodeType: 按声明顺序预创建全部槽位边节点，并将已有普通子节点收纳进末尾的 Sorry 边汇聚节点
        assignNodeType(block, CONCEPT_SCHEMA)
        assert.equal(isTypedBlockNode(block), true)
        assert.equal(block.data?.nodeKind, 'block')
        assert.equal(block.data?.typeId, 'concept')
        assert.equal(block.data?.note, '保留备注')
        assert.deepEqual(
            block.children.map((n) => n.data?.edgeRole),
            ['definition', 'example', 'prerequisite', 'reference', SORRY_EDGE_ROLE]
        )

        const sorryHub = block.children[4]!
        assert.equal(isEdgeTypeNode(sorryHub), true)
        assert.equal(isSorryEdgeNode(sorryHub), true)
        assert.equal(sorryHub.text, 'Sorry')
        assert.equal(sorryHub.data?.edgeRole, SORRY_EDGE_ROLE)
        assert.deepEqual(
            sorryHub.children.map((n) => n.id),
            ['c1', 'c2']
        )

        // 2) ensureEdgeTypeChild: 复用已预创建的具名边
        const defEdge = ensureEdgeTypeChild(block, CONCEPT_SCHEMA.slots[0]!)
        const defEdgeAgain = ensureEdgeTypeChild(block, CONCEPT_SCHEMA.slots[0]!)
        assert.strictEqual(defEdge, block.children[0])
        assert.strictEqual(defEdge, defEdgeAgain)
        assert.equal(isEdgeTypeNode(defEdge), true)
        assert.equal(isSorryEdgeNode(defEdge), false)
        assert.equal(defEdge.text, '定义')
        assert.equal(defEdge.data?.edgeRole, 'definition')
        assert.equal(defEdge.data?.targetType, undefined)

        // 3) 将 c1 从 Sorry 迁入 definition 边
        const moved = sorryHub.children.shift()!
        moved.parentId = defEdge.id
        defEdge.children.push(moved)

        // 4) ensureEdgeTypeChild 复用预创建槽位（带具体 targetType 与通配 '*'）
        const prereqEdge = ensureEdgeTypeChild(block, CONCEPT_SCHEMA.slots[2]!)
        assert.strictEqual(prereqEdge, block.children[2])
        assert.equal(prereqEdge.data?.targetType, 'concept')
        const typedChild = createTypedBlockForEdge(prereqEdge, '依赖类型')
        assert.equal(isTypedBlockNode(typedChild), true)
        assert.equal(typedChild.data?.typeId, 'concept')
        assert.equal(typedChild.parentId, prereqEdge.id)
        prereqEdge.children.push(typedChild)

        const refEdge = ensureEdgeTypeChild(block, CONCEPT_SCHEMA.slots[3]!)
        assert.strictEqual(refEdge, block.children[3])
        assert.equal(refEdge.data?.targetType, undefined)
        const untypedChild = createTypedBlockForEdge(refEdge, '普通参考')
        assert.equal(isTypedBlockNode(untypedChild), false)
        assert.equal(untypedChild.data, undefined)
        refEdge.children.push(untypedChild)

        // 5) untypeNode: 100% 无损扁平化全部直接边汇聚节点（空边自动清除不留垃圾）并清理类型元数据
        untypeNode(block)
        assert.equal(isTypedBlockNode(block), false)
        assert.equal(block.data?.nodeKind, undefined)
        assert.equal(block.data?.typeId, undefined)
        assert.equal(block.data?.note, '保留备注')
        assert.deepEqual(
            block.children.map((n) => n.text),
            ['定义草稿', '依赖类型', '普通参考', '例子草稿']
        )
        assert.ok(block.children.every((n) => !isEdgeTypeNode(n)))
        assert.ok(block.children.every((n) => n.parentId === block.id))
    })

    it('无子节点时 assignNodeType 预创建全部声明槽位且不创建空 Sorry，untypeNode 清理全部空边', () => {
        const leaf = createMindMapNode({ id: 'leaf-1', text: '纯概念' })
        assignNodeType(leaf, CONCEPT_SCHEMA)
        assert.deepEqual(
            leaf.children.map((c) => c.data?.edgeRole),
            ['definition', 'example', 'prerequisite', 'reference']
        )
        assert.ok(leaf.children.every((c) => !isSorryEdgeNode(c) && c.children.length === 0))

        untypeNode(leaf)
        assert.equal(leaf.children.length, 0)
        assert.equal(leaf.data, undefined)
    })

    it('切换类型时保留新类型有效槽位、补全缺失声明槽位，并将失效槽位下的孤儿子节点无损迁入 Sorry', () => {
        const node = createMindMapNode({ id: 'n1', text: '命题 A' })
        assignNodeType(node, CONCEPT_SCHEMA)
        const defEdge = ensureEdgeTypeChild(node, { role: 'definition', label: '定义' })
        defEdge.children.push(createMindMapNode({ id: 'd1', text: '旧定义内容' }))
        const claimEdge = ensureEdgeTypeChild(node, { role: 'claim', label: '论点' })
        claimEdge.children.push(createMindMapNode({ id: 'k1', text: '核心论点' }))

        // 切换至 argument：claim 保留，evidence 预创建，definition 的子节点迁入 Sorry
        assignNodeType(node, ARGUMENT_SCHEMA)
        assert.equal(node.data?.typeId, 'argument')
        assert.equal(node.children.length, 3)
        const roles = node.children.map((c) => c.data?.edgeRole)
        assert.deepEqual(roles, ['claim', 'evidence', 'sorry'])
        assert.deepEqual(
            node.children[0]!.children.map((c) => c.id),
            ['k1']
        )
        assert.deepEqual(node.children[1]!.children, [])
        assert.deepEqual(
            node.children[2]!.children.map((c) => c.id),
            ['d1']
        )
    })

    it('未类型化节点隐式为 None 类型（不写入 data.typeId）且不参与类型校验', () => {
        const plain = createMindMapNode({ id: 'plain-1', text: '自由节点' })
        assert.equal(getEffectiveNodeType(plain), NONE_TYPE_ID)
        assert.equal(plain.data, undefined)

        const typed = createMindMapNode({
            id: 'typed-1',
            text: '概念节点',
            data: { nodeKind: 'block', typeId: 'concept' },
        })
        assert.equal(getEffectiveNodeType(typed), 'concept')

        assert.equal(isTypeCompatible(NONE_TYPE_ID, 'concept'), true)
        assert.equal(isTypeCompatible(undefined, 'concept'), true)
        assert.equal(isTypeCompatible(null, 'concept'), true)
        assert.equal(isTypeCompatible('concept', 'concept'), true)
        assert.equal(isTypeCompatible('task', 'concept'), false)
        assert.equal(isTypeCompatible('task', '*'), true)
        assert.equal(isTypeCompatible('task', NONE_TYPE_ID), true)
    })

    it('.um DSL 与 JSON 双向往返无损保留 nodeKind / typeId / edgeRole / targetType 且兼容既有普通导图', () => {
        const root = createMindMapNode({
            id: 'root-1',
            text: '核心概念',
            children: [createMindMapNode({ id: 'raw-1', text: '待整理笔记' })],
        })
        assignNodeType(root, CONCEPT_SCHEMA)
        const prereq = ensureEdgeTypeChild(root, CONCEPT_SCHEMA.slots[2]!)
        prereq.children.push(createTypedBlockForEdge(prereq, '范畴论'))

        const doc = createMindMapDocument({
            id: 'doc-typed-1',
            name: '类型化测试导图',
            root,
        })

        // 默认 DSL 往返
        const dsl = serializeUmFile(doc)
        const parsedDsl = parseUmFile(dsl, 'typed.um')
        const dslRoot = (parsedDsl.document as typeof doc).root
        assert.equal(isTypedBlockNode(dslRoot), true)
        assert.equal(dslRoot.data?.typeId, 'concept')
        assert.deepEqual(
            dslRoot.children.map((c) => c.data?.edgeRole),
            ['definition', 'example', 'prerequisite', 'reference', 'sorry']
        )
        const dslPrereq = dslRoot.children[2]!
        const dslSorry = dslRoot.children[4]!
        assert.equal(isSorryEdgeNode(dslSorry), true)
        assert.equal(dslSorry.children[0]!.text, '待整理笔记')
        assert.equal(isEdgeTypeNode(dslPrereq), true)
        assert.equal(dslPrereq.data?.edgeRole, 'prerequisite')
        assert.equal(dslPrereq.data?.targetType, 'concept')
        assert.equal(isTypedBlockNode(dslPrereq.children[0]!), true)
        assert.equal(dslPrereq.children[0]!.data?.typeId, 'concept')

        // JSON 往返
        const jsonRaw = serializeUmFile(doc, { format: 'json', pretty: 2 })
        const parsedJson = parseUmFile(jsonRaw, 'typed.json.um')
        const jsonRoot = (parsedJson.document as typeof doc).root
        assert.equal(isTypedBlockNode(jsonRoot), true)
        assert.equal(jsonRoot.children[2]!.data?.targetType, 'concept')

        // 普通既有导图不受影响
        const plainDoc = createMindMapDocument({
            id: 'doc-plain',
            name: '普通导图',
            root: createMindMapNode({
                id: 'p-root',
                text: '中心',
                children: [createMindMapNode({ id: 'p-1', text: '分支一' })],
            }),
        })
        const parsedPlain = parseUmFile(serializeUmFile(plainDoc), 'plain.um')
        const plainRoot = (parsedPlain.document as typeof plainDoc).root
        assert.equal(isTypedBlockNode(plainRoot), false)
        assert.equal(plainRoot.data, undefined)
        assert.equal(plainRoot.children[0]!.text, '分支一')
    })
})
