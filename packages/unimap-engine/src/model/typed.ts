/**
 * UniMap 增量类型化树原语（Incremental Typed Tree Primitives）
 *
 * 将任意自由导图节点平滑演进为「类型化块节点（block） + 边类型汇聚节点（edge-type） + 通用逃生舱（sorry）」：
 * - 普通节点可无损升级为类型化块节点，原有子节点自动收纳至唯一的 `Sorry` 边汇聚节点下；
 * - 任何已类型化块节点可 100% 无损退回为普通自由节点，直接边汇聚节点下的全部子节点按原顺序提升回父节点；
 * - 零外部运行时依赖，所有字段经 `node.data` 持久化并原生往返于 `.um` DSL / JSON 编解码。
 */
import { createMindMapNode } from './index.js'
import type { MindMapNode, NodeData } from './index.js'

/** 通用保留逃生边角色：始终隐式存在，用于承接未归类或孤儿节点 */
export const SORRY_EDGE_ROLE = 'sorry' as const

/** 未类型化普通节点的隐式类型 ID：不参与类型校验，且不会写回 node.data.typeId */
export const NONE_TYPE_ID = 'none' as const

/** 槽位最小规格（与 UniDit UnionTypeSlot 结构兼容，无跨包硬耦合） */
export interface TypedSlotSpec {
    role: string
    label: string
    targetType?: string
}

/** 类型模板最小规格（与 UniDit UnionTypeSchema 结构兼容） */
export interface TypedSchemaLike {
    id: string
    slots: ReadonlyArray<TypedSlotSpec>
}

/** 判断节点是否为边类型汇聚节点（edge-type hub） */
export function isEdgeTypeNode(node: MindMapNode): boolean {
    return node.data?.nodeKind === 'edge-type'
}

/** 判断节点是否为已绑定具体类型 ID 的类型化块节点（typed block） */
export function isTypedBlockNode(node: MindMapNode): boolean {
    return (
        node.data?.nodeKind === 'block' &&
        typeof node.data?.typeId === 'string' &&
        node.data.typeId.trim().length > 0
    )
}

/** 判断节点是否为 `Sorry` 保留逃生边汇聚节点 */
export function isSorryEdgeNode(node: MindMapNode): boolean {
    return isEdgeTypeNode(node) && node.data?.edgeRole === SORRY_EDGE_ROLE
}

/**
 * 获取节点的有效类型 ID：
 * - 已类型化块节点返回其 `data.typeId`；
 * - 未类型化节点隐式视为 `NONE_TYPE_ID` (`'none'`)，且绝不写入 `node.data.typeId`。
 */
export function getEffectiveNodeType(node: MindMapNode | null | undefined): string {
    if (node && isTypedBlockNode(node)) {
        return node.data!.typeId!.trim()
    }
    return NONE_TYPE_ID
}

/**
 * 校验实际节点类型与目标槽位类型是否兼容：
 * - 实际类型为缺失或 `'none'`（未类型化节点）时始终返回 `true`（不参与类型校验）；
 * - 期望目标类型为缺失、`'*'` 或 `'none'` 时始终返回 `true`；
 * - 其余情况要求精确匹配 `actualTypeId === expectedTargetType`。
 */
export function isTypeCompatible(
    actualTypeId: string | undefined | null,
    expectedTargetType?: string | null,
): boolean {
    const actual = typeof actualTypeId === 'string' ? actualTypeId.trim() : ''
    if (!actual || actual === NONE_TYPE_ID) return true
    const expected = typeof expectedTargetType === 'string' ? expectedTargetType.trim() : ''
    if (!expected || expected === '*' || expected === NONE_TYPE_ID) return true
    return actual === expected
}

function normalizeTargetType(targetType: string | undefined): string | undefined {
    if (typeof targetType !== 'string') return undefined
    const trimmed = targetType.trim()
    if (!trimmed || trimmed === '*') return undefined
    return trimmed
}

function setParentIdIfUsed(child: MindMapNode, parentId: string): void {
    child.parentId = parentId
}

/**
 * 为节点赋予（或切换）类型模板：
 * 1. 将 `node.data` 设为 `{ ...node.data, nodeKind: 'block', typeId: typeSchema.id }`（并清理残留的 edgeRole/targetType）；
 * 2. 保留 `edgeRole` 属于 `typeSchema.slots` 或 `'sorry'` 的直接边汇聚子节点（并同步 slot 的 `targetType`）；
 * 3. 按 `typeSchema.slots` 声明顺序预创建全部缺失的边类型汇聚节点；
 * 4. 将所有直接非边汇聚子节点，以及不再属于新 `typeSchema.slots` 的旧边汇聚节点下的孤儿子节点，
 *    全部按顺序无损收纳进唯一的 `'sorry'` 边汇聚节点（`text: 'Sorry'`）下；若无孤儿且原本无 `Sorry` 节点则不创建空 `Sorry`。
 */
export function assignNodeType(node: MindMapNode, typeSchema: TypedSchemaLike): MindMapNode {
    const typeId = typeSchema.id.trim()
    if (!typeId) {
        throw new Error('assignNodeType: typeSchema.id 不能为空')
    }

    const nextData: NodeData = { ...(node.data ?? {}) }
    if (nextData.typeId !== typeId) delete nextData.entityView
    delete nextData.edgeRole
    delete nextData.targetType
    nextData.nodeKind = 'block'
    nextData.typeId = typeId
    node.data = nextData

    const declaredSlots: TypedSlotSpec[] = []
    const slotByRole = new Map<string, TypedSlotSpec>()
    for (const slot of typeSchema.slots) {
        const role = typeof slot.role === 'string' ? slot.role.trim() : ''
        if (role && role !== SORRY_EDGE_ROLE && !slotByRole.has(role)) {
            const normalizedSlot: TypedSlotSpec = { ...slot, role }
            slotByRole.set(role, normalizedSlot)
            declaredSlots.push(normalizedSlot)
        }
    }

    const existingSlotHubs = new Map<string, MindMapNode>()
    let sorryHub: MindMapNode | null = null
    const orphans: MindMapNode[] = []

    for (const child of node.children ?? []) {
        if (isEdgeTypeNode(child)) {
            const role = typeof child.data?.edgeRole === 'string' ? child.data.edgeRole.trim() : ''
            if (!role || role === SORRY_EDGE_ROLE) {
                if (!sorryHub) {
                    sorryHub = child
                    sorryHub.parentId = node.id
                    sorryHub.data = {
                        ...(sorryHub.data ?? {}),
                        nodeKind: 'edge-type',
                        edgeRole: SORRY_EDGE_ROLE,
                    }
                } else {
                    for (const grand of child.children ?? []) {
                        orphans.push(grand)
                    }
                }
            } else if (slotByRole.has(role)) {
                const matchedSlot = slotByRole.get(role)!
                if (!existingSlotHubs.has(role)) {
                    const normalizedTarget = normalizeTargetType(matchedSlot.targetType)
                    const edgeData: NodeData = { ...(child.data ?? {}), nodeKind: 'edge-type', edgeRole: role }
                    if (normalizedTarget) {
                        edgeData.targetType = normalizedTarget
                    } else {
                        delete edgeData.targetType
                    }
                    child.data = edgeData
                    child.parentId = node.id
                    existingSlotHubs.set(role, child)
                } else {
                    const primary = existingSlotHubs.get(role)!
                    for (const grand of child.children ?? []) {
                        setParentIdIfUsed(grand, primary.id)
                        primary.children.push(grand)
                    }
                }
            } else {
                // 不再属于新类型槽位的旧边汇聚节点：将其下子节点视为孤儿无损迁入 Sorry
                for (const grand of child.children ?? []) {
                    orphans.push(grand)
                }
            }
        } else {
            orphans.push(child)
        }
    }

    const nextChildren: MindMapNode[] = []
    for (const slot of declaredSlots) {
        const existing = existingSlotHubs.get(slot.role)
        if (existing) {
            nextChildren.push(existing)
        } else {
            const normalizedTarget = normalizeTargetType(slot.targetType)
            const edgeData: NodeData = {
                nodeKind: 'edge-type',
                edgeRole: slot.role,
            }
            if (normalizedTarget) {
                edgeData.targetType = normalizedTarget
            }
            const hub = createMindMapNode({
                text: slot.label || slot.role,
                parentId: node.id,
                data: edgeData,
                children: [],
            })
            nextChildren.push(hub)
        }
    }

    if (orphans.length > 0) {
        if (!sorryHub) {
            sorryHub = createMindMapNode({
                text: 'Sorry',
                parentId: node.id,
                data: {
                    nodeKind: 'edge-type',
                    edgeRole: SORRY_EDGE_ROLE,
                },
                children: [],
            })
        }
        for (const orphan of orphans) {
            setParentIdIfUsed(orphan, sorryHub.id)
            sorryHub.children.push(orphan)
        }
        sorryHub.isExpanded = true
    }

    if (sorryHub) {
        nextChildren.push(sorryHub)
    }

    node.children = nextChildren
    node.isExpanded = true
    return node
}

/**
 * 取消节点的类型绑定（100% 无损扁平化）：
 * 1. 从 `node.data` 中清除 `nodeKind` / `typeId` / `edgeRole` / `targetType`（若 `node.data` 变空则移除）；
 * 2. 遍历直接子节点，将所有 `'edge-type'` 汇聚节点（含 `'sorry'`）剥离，
 *    把它们的子节点按原顺序直接提升至 `node.children` 中；其余普通子节点保持原位。
 */
export function untypeNode(node: MindMapNode): MindMapNode {
    if (node.data) {
        const nextData: NodeData = { ...node.data }
        delete nextData.nodeKind
        delete nextData.typeId
        delete nextData.entityView
        delete nextData.edgeRole
        delete nextData.targetType
        if (Object.keys(nextData).length === 0) {
            delete node.data
        } else {
            node.data = nextData
        }
    }

    const flattened: MindMapNode[] = []
    for (const child of node.children ?? []) {
        if (isEdgeTypeNode(child)) {
            for (const grand of child.children ?? []) {
                setParentIdIfUsed(grand, node.id)
                flattened.push(grand)
            }
        } else {
            setParentIdIfUsed(child, node.id)
            flattened.push(child)
        }
    }
    node.children = flattened
    return node
}

/**
 * 在类型化父块下确保存在指定 `slot.role` 的直接边类型汇聚节点：
 * - 若已存在同 `edgeRole` 的直接边汇聚子节点，直接复用并返回；
 * - 否则新建并追加至 `parentBlock.children` 后返回。
 */
export function ensureEdgeTypeChild(parentBlock: MindMapNode, slot: TypedSlotSpec): MindMapNode {
    const role = slot.role.trim()
    if (!role) {
        throw new Error('ensureEdgeTypeChild: slot.role 不能为空')
    }
    const existing = (parentBlock.children ?? []).find(
        (child) => isEdgeTypeNode(child) && child.data?.edgeRole === role
    )
    if (existing) {
        return existing
    }

    const normalizedTarget = normalizeTargetType(slot.targetType)
    const data: NodeData = {
        nodeKind: 'edge-type',
        edgeRole: role,
    }
    if (normalizedTarget) {
        data.targetType = normalizedTarget
    }

    const hub = createMindMapNode({
        text: slot.label,
        parentId: parentBlock.id,
        data,
        children: [],
    })
    parentBlock.children.push(hub)
    return hub
}

/**
 * 为边类型汇聚节点创建一个子块节点（纯工厂，不自动修改 `edgeNode.children`）：
 * - 若 `edgeNode.data.targetType` 为具体类型 ID（非空且非 `'*'`），则新节点携带 `{ nodeKind: 'block', typeId: targetType }`；
 * - 否则返回普通无类型节点。
 */
export function createTypedBlockForEdge(edgeNode: MindMapNode, text = ''): MindMapNode {
    const targetType = normalizeTargetType(edgeNode.data?.targetType)
    if (targetType) {
        return createMindMapNode({
            text,
            parentId: edgeNode.id,
            data: {
                nodeKind: 'block',
                typeId: targetType,
            },
        })
    }
    return createMindMapNode({
        text,
        parentId: edgeNode.id,
    })
}
