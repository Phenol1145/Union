import { v4 as uuidv4 } from 'uuid'
import type { MindMapNode } from '@/types'
import type { EntityView } from '@uni/presentation'

/**
 * UniMap Wave 1 增量类型化编辑（Block -> EdgeType -> Block + Sorry 边）纯函数模块
 *
 * 数据契约（持久化在 MindMapNode.data 内，.um 经 ::data(...) 无损往返）：
 * - nodeKind?: 'block' | 'edge-type'（undefined = 普通无类型块）
 * - typeId?: string（有类型块的 UnionTypeSchema.id，如 'concept'）
 * - edgeRole?: string（边类型枢纽节点的槽位 role，或 'sorry'）
 * - targetType?: string（边类型枢纽节点期望的子块 typeId，省略或 '*' 表示任意/'sorry'）
 */

export type TypedNodeKind = 'block' | 'edge-type'

export interface UnionTypeSlot {
    valueType?: NonNullable<MindMapNode['data']>['valueType']
    role: string
    label: string
    targetType?: string
    multiplicity?: string
    color?: string
    ankiField?: string
}

export interface UnionTypeSchema {
    entityViews?: EntityView[]
    id: string
    name: string
    description?: string
    badgeColor?: string
    edgeStyle?: string
    builtin?: boolean
    slots: UnionTypeSlot[]
}

export interface TypedNodeDataFields {
    nodeKind?: TypedNodeKind
    typeId?: string
    edgeRole?: string
    targetType?: string
}

export interface EdgeSlotChoice {
    role: string
    label: string
    targetType?: string
    multiplicity?: string
    existingHubId?: string
    existingChildCount: number
    isSorry: boolean
}

export const SORRY_EDGE_ROLE = 'sorry'
export const SORRY_EDGE_LABEL = 'Sorry'
export const NONE_TYPE_ID = 'none' as const
export const DEFAULT_TYPED_CONFIRM_NODE_THRESHOLD = 20

/** 离线或 Gateway 尚未提供 unidit.types.list 时的 4 套内置回退模板 */
export const BUILTIN_TYPE_SCHEMAS: readonly UnionTypeSchema[] = [
    {
        id: 'concept',
        name: '概念',
        description: '核心概念的定义、例证与关联网络',
        builtin: true,
        slots: [
            { role: 'definition', label: '定义', targetType: '*', multiplicity: 'one' },
            { role: 'example', label: '例子', targetType: '*', multiplicity: 'many' },
            { role: 'related', label: '关联概念', targetType: 'concept', multiplicity: 'many' },
            { role: 'contrast', label: '对比概念', targetType: 'concept', multiplicity: 'many' },
        ],
    },
    {
        id: 'argument',
        name: '论点',
        description: '主张、论据、反例与结论结构',
        builtin: true,
        slots: [
            { role: 'claim', label: '核心主张', targetType: '*', multiplicity: 'one' },
            { role: 'evidence', label: '论据', targetType: '*', multiplicity: 'many' },
            { role: 'counter', label: '反例', targetType: 'argument', multiplicity: 'many' },
            { role: 'conclusion', label: '结论', targetType: '*', multiplicity: 'one' },
        ],
    },
    {
        id: 'paper-note',
        name: '论文笔记',
        description: '研究问题、方法、发现与局限拆解',
        builtin: true,
        slots: [
            { role: 'problem', label: '研究问题', targetType: '*', multiplicity: 'one' },
            { role: 'method', label: '核心方法', targetType: '*', multiplicity: 'many' },
            { role: 'finding', label: '主要结论', targetType: '*', multiplicity: 'many' },
            { role: 'limitation', label: '局限性', targetType: '*', multiplicity: 'many' },
            { role: 'concept', label: '关键概念', targetType: 'concept', multiplicity: 'many' },
        ],
    },
    {
        id: 'task',
        name: '任务',
        description: '子任务拆解、阻塞项与交付物',
        builtin: true,
        slots: [
            { role: 'subtask', label: '子任务', targetType: 'task', multiplicity: 'many' },
            { role: 'blocker', label: '阻塞项', targetType: '*', multiplicity: 'many' },
            { role: 'deliverable', label: '产出物', targetType: '*', multiplicity: 'many' },
        ],
    },
]

function dataRecord(node: MindMapNode | null | undefined): TypedNodeDataFields | undefined {
    return node?.data as (Record<string, unknown> & TypedNodeDataFields) | undefined
}

export function getTypedNodeMeta(node: MindMapNode | null | undefined): TypedNodeDataFields {
    const d = dataRecord(node)
    if (!d) return {}
    return {
        nodeKind: d.nodeKind === 'block' || d.nodeKind === 'edge-type' ? d.nodeKind : undefined,
        typeId: typeof d.typeId === 'string' && d.typeId.trim() ? d.typeId.trim() : undefined,
        edgeRole: typeof d.edgeRole === 'string' && d.edgeRole.trim() ? d.edgeRole.trim() : undefined,
        targetType: typeof d.targetType === 'string' && d.targetType.trim() ? d.targetType.trim() : undefined,
    }
}

export function isEdgeTypeNode(node: MindMapNode | null | undefined): boolean {
    return getTypedNodeMeta(node).nodeKind === 'edge-type'
}

export function isSorryEdgeNode(node: MindMapNode | null | undefined): boolean {
    const meta = getTypedNodeMeta(node)
    return meta.nodeKind === 'edge-type' && (!meta.edgeRole || meta.edgeRole === SORRY_EDGE_ROLE)
}

export function isTypedBlockNode(node: MindMapNode | null | undefined): boolean {
    const meta = getTypedNodeMeta(node)
    return meta.nodeKind === 'block' && Boolean(meta.typeId)
}

export function isTypedOrEdgeNode(node: MindMapNode | null | undefined): boolean {
    return isTypedBlockNode(node) || isEdgeTypeNode(node)
}

/**
 * 获取节点的有效类型 ID：
 * - 已类型化块节点返回其 `data.typeId`；
 * - 未类型化节点隐式视为 `NONE_TYPE_ID` (`'none'`)，且绝不写入 `node.data.typeId`。
 */
export function getEffectiveNodeType(node: MindMapNode | null | undefined): string {
    const meta = getTypedNodeMeta(node)
    if (meta.nodeKind === 'block' && meta.typeId) {
        return meta.typeId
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

/** 判断节点是否为无连接子块的空边类型枢纽节点 */
export function isEmptyEdgeTypeNode(node: MindMapNode | null | undefined): boolean {
    return isEdgeTypeNode(node) && (!node?.children || node.children.length === 0)
}

/** 判断节点在给定隐藏开关下是否应被隐藏（仅影响布局与画布渲染，不改动文档树） */
export function isHiddenEmptyEdgeTypeNode(
    node: MindMapNode | null | undefined,
    hideEmpty: boolean,
): boolean {
    return hideEmpty && isEmptyEdgeTypeNode(node)
}

/**
 * 为布局与渲染生成只读投影树（过滤无连接空边类型节点），绝不修改底层 MindMapDocument。
 * 当 hideEmpty === false 时直接返回原 root 引用。
 */
export function filterVisibleTreeForLayout(
    root: MindMapNode,
    hideEmpty: boolean,
): MindMapNode {
    if (!hideEmpty) return root
    const project = (node: MindMapNode): MindMapNode => {
        const visibleChildren = node.children
            .filter(child => !isHiddenEmptyEdgeTypeNode(child, true))
            .map(project)
        if (
            visibleChildren.length === node.children.length &&
            visibleChildren.every((c, i) => c === node.children[i])
        ) {
            return node
        }
        return {
            ...node,
            children: visibleChildren,
        }
    }
    return project(root)
}

/** 判断子树内是否存在任意边类型枢纽节点 */
export function hasAnyEdgeTypeNode(node: MindMapNode | null | undefined): boolean {
    if (!node) return false
    if (isEdgeTypeNode(node)) return true
    for (const child of node.children ?? []) {
        if (hasAnyEdgeTypeNode(child)) return true
    }
    return false
}

/**
 * 统计以 `node` 为根的子树总节点数（含 `node` 自身及所有后代节点）。
 * 用于评估类型化 / 去类型化操作的影响范围。
 */
export function countAffectedSubtreeNodes(node: MindMapNode | null | undefined): number {
    if (!node) return 0
    let count = 1
    for (const child of node.children ?? []) {
        count += countAffectedSubtreeNodes(child)
    }
    return count
}

/**
 * 判断节点是否允许执行类型化深度绑定（Y / Shift+Y）：
 * 仅对已赋予类型（nodeKind === 'block' 且含非空 typeId）的节点返回 true。
 */
export function canDeepBindTypedNode(node: MindMapNode | null | undefined): boolean {
    return isTypedBlockNode(node)
}

/**
 * 统计类型化节点深度绑定的完整子树规模：
 * - totalNodes：根节点本身 + 所有后代节点（含全部边类型枢纽与嵌套类型化依赖节点）
 * - dependencyNodes：不含根节点自身的全部后续依赖节点数
 */
export function countTypedDependencySubtree(
    root: MindMapNode | null | undefined,
): { totalNodes: number; dependencyNodes: number } {
    if (!root) return { totalNodes: 0, dependencyNodes: 0 }
    const totalNodes = countAffectedSubtreeNodes(root)
    return {
        totalNodes,
        dependencyNodes: Math.max(0, totalNodes - 1),
    }
}

/**
 * 判断对 `node` 执行类型化 / 去类型化操作前是否需要用户确认：
 * 当受影响子树总节点数严格大于阈值（默认 20）时返回 true。
 */
export function needsTypedOperationConfirm(
    node: MindMapNode | null | undefined,
    threshold: number = DEFAULT_TYPED_CONFIRM_NODE_THRESHOLD,
): boolean {
    const normalizedThreshold =
        typeof threshold === 'number' && Number.isFinite(threshold) && threshold >= 1
            ? Math.floor(threshold)
            : DEFAULT_TYPED_CONFIRM_NODE_THRESHOLD
    return countAffectedSubtreeNodes(node) > normalizedThreshold
}

function normalizeTargetType(targetType: string | undefined): string | undefined {
    if (typeof targetType !== 'string') return undefined
    const trimmed = targetType.trim()
    if (!trimmed || trimmed === '*') return undefined
    return trimmed
}

export function getTypeSchema(
    typeId: string | undefined,
    catalog: readonly UnionTypeSchema[] = BUILTIN_TYPE_SCHEMAS,
): UnionTypeSchema | undefined {
    if (!typeId) return undefined
    return catalog.find(item => item.id === typeId)
}

export function getTypeBadgeLabel(
    node: MindMapNode | null | undefined,
    catalog: readonly UnionTypeSchema[] = BUILTIN_TYPE_SCHEMAS,
): string | null {
    const meta = getTypedNodeMeta(node)
    if (meta.nodeKind !== 'block' || !meta.typeId) return null
    const schema = getTypeSchema(meta.typeId, catalog)
    return schema?.name || meta.typeId
}

export function getTypeBadgeColor(
    node: MindMapNode | null | undefined,
    catalog: readonly UnionTypeSchema[] = BUILTIN_TYPE_SCHEMAS,
): string | undefined {
    const meta = getTypedNodeMeta(node)
    if (meta.nodeKind !== 'block' || !meta.typeId) return undefined
    const schema = getTypeSchema(meta.typeId, catalog)
    const color = typeof schema?.badgeColor === 'string' ? schema.badgeColor.trim() : ''
    return color || undefined
}

/**
 * 为节点赋予（或切换）类型（增量类型化）：
 * - 设置 node.data.nodeKind = 'block' 与 node.data.typeId = schema.id（清理残留 edgeRole/targetType）
 * - 保留 edgeRole 属于 schema.slots 或 'sorry' 的已有直接边类型枢纽（并同步 targetType）
 * - 按 schema.slots 声明顺序预创建所有缺失的边类型枢纽节点
 * - 将普通（非 edge-type）子节点及失效旧边枢纽下的孤儿子节点无损包入单个 'sorry' 边类型枢纽下；
 *   若无孤儿且原本无 'sorry' 枢纽，则不创建空 'sorry'
 */
export function assignNodeType(
    node: MindMapNode,
    schema: UnionTypeSchema,
    options?: { createId?: () => string },
): { sorryHub?: MindMapNode; wrappedCount: number; createdEdgeCount: number } {
    const typeId = schema.id.trim()
    if (!typeId) {
        throw new Error('assignNodeType: schema.id 不能为空')
    }
    const createId = options?.createId ?? (() => uuidv4())
    const nextData: Record<string, unknown> = { ...(node.data || {}) }
    if (nextData.typeId !== typeId) delete nextData.entityView
    nextData.nodeKind = 'block'
    nextData.typeId = typeId
    delete nextData.edgeRole
    delete nextData.targetType
    node.data = nextData as MindMapNode['data']

    const declaredSlots: UnionTypeSlot[] = []
    const slotByRole = new Map<string, UnionTypeSlot>()
    for (const slot of schema.slots) {
        const role = typeof slot.role === 'string' ? slot.role.trim() : ''
        if (role && role !== SORRY_EDGE_ROLE && !slotByRole.has(role)) {
            const normalizedSlot: UnionTypeSlot = { ...slot, role }
            slotByRole.set(role, normalizedSlot)
            declaredSlots.push(normalizedSlot)
        }
    }

    const existingSlotHubs = new Map<string, MindMapNode>()
    let sorryHub: MindMapNode | undefined
    const orphans: MindMapNode[] = []

    for (const child of node.children ?? []) {
        if (isEdgeTypeNode(child)) {
            const meta = getTypedNodeMeta(child)
            const role = meta.edgeRole ?? ''
            if (!role || role === SORRY_EDGE_ROLE) {
                if (!sorryHub) {
                    sorryHub = child
                    sorryHub.parentId = node.id
                    sorryHub.data = {
                        ...(sorryHub.data || {}),
                        nodeKind: 'edge-type',
                        edgeRole: SORRY_EDGE_ROLE,
                    } as MindMapNode['data']
                } else {
                    for (const grand of child.children ?? []) {
                        orphans.push(grand)
                    }
                }
            } else if (slotByRole.has(role)) {
                const matchedSlot = slotByRole.get(role)!
                if (!existingSlotHubs.has(role)) {
                    const normalizedTarget = normalizeTargetType(matchedSlot.targetType)
                    const edgeData: Record<string, unknown> = {
                        ...(child.data || {}),
                        nodeKind: 'edge-type',
                        edgeRole: role,
                    }
                    if (normalizedTarget) {
                        edgeData.targetType = normalizedTarget
                    } else {
                        delete edgeData.targetType
                    }
                    child.data = edgeData as MindMapNode['data']
                    child.parentId = node.id
                    existingSlotHubs.set(role, child)
                } else {
                    const primary = existingSlotHubs.get(role)!
                    for (const grand of child.children ?? []) {
                        grand.parentId = primary.id
                        primary.children.push(grand)
                    }
                }
            } else {
                for (const grand of child.children ?? []) {
                    orphans.push(grand)
                }
            }
        } else {
            orphans.push(child)
        }
    }

    let createdEdgeCount = 0
    const nextChildren: MindMapNode[] = []
    for (const slot of declaredSlots) {
        const existing = existingSlotHubs.get(slot.role)
        if (existing) {
            nextChildren.push(existing)
        } else {
            const normalizedTarget = normalizeTargetType(slot.targetType)
            const hubData: TypedNodeDataFields = {
                nodeKind: 'edge-type',
                edgeRole: slot.role,
            }
            if (normalizedTarget) {
                hubData.targetType = normalizedTarget
            }
            const hub: MindMapNode = {
                id: createId(),
                text: slot.label || slot.role,
                parentId: node.id,
                children: [],
                isExpanded: true,
                data: hubData as MindMapNode['data'],
            }
            nextChildren.push(hub)
            createdEdgeCount += 1
        }
    }

    if (orphans.length > 0) {
        if (!sorryHub) {
            sorryHub = {
                id: createId(),
                text: SORRY_EDGE_LABEL,
                parentId: node.id,
                children: [],
                isExpanded: true,
                data: {
                    nodeKind: 'edge-type',
                    edgeRole: SORRY_EDGE_ROLE,
                } as MindMapNode['data'],
            }
        }
        for (const orphan of orphans) {
            orphan.parentId = sorryHub.id
            sorryHub.children.push(orphan)
        }
        sorryHub.isExpanded = true
    }

    if (sorryHub) {
        nextChildren.push(sorryHub)
    }

    node.children = nextChildren
    node.isExpanded = true

    return {
        sorryHub,
        wrappedCount: orphans.length,
        createdEdgeCount,
    }
}

/**
 * 节点去类型化（100% 无损拍平）：
 * - 移除 node.data 中的 nodeKind / typeId / edgeRole / targetType
 * - 将所有直接子级中的 edge-type 枢纽节点（含 sorry）拍平，把它们的子节点直接提升到当前节点下
 */
export function untypeNode(node: MindMapNode): { flattenedCount: number; liftedCount: number } {
    if (node.data) {
        const d = node.data as Record<string, unknown>
        delete d.nodeKind
        delete d.typeId
        delete d.entityView
        delete d.edgeRole
        delete d.targetType
        if (Object.keys(d).length === 0) {
            delete node.data
        }
    }

    let flattenedCount = 0
    let liftedCount = 0
    const nextChildren: MindMapNode[] = []

    for (const child of node.children) {
        if (isEdgeTypeNode(child)) {
            flattenedCount += 1
            for (const grandChild of child.children) {
                grandChild.parentId = node.id
                nextChildren.push(grandChild)
                liftedCount += 1
            }
        } else {
            nextChildren.push(child)
        }
    }

    node.children = nextChildren
    return { flattenedCount, liftedCount }
}

/**
 * 获取有类型块允许的边槽位选项（含末尾的 Sorry 兜底边），并标注是否已有对应边类型枢纽节点。
 */
export function getEdgeSlotChoices(
    node: MindMapNode,
    catalog: readonly UnionTypeSchema[] = BUILTIN_TYPE_SCHEMAS,
): EdgeSlotChoice[] {
    const meta = getTypedNodeMeta(node)
    const schema = meta.nodeKind === 'block' ? getTypeSchema(meta.typeId, catalog) : undefined
    const existingByRole = new Map<string, MindMapNode>()
    for (const child of node.children) {
        const childMeta = getTypedNodeMeta(child)
        if (childMeta.nodeKind === 'edge-type') {
            const roleKey = childMeta.edgeRole || SORRY_EDGE_ROLE
            if (!existingByRole.has(roleKey)) {
                existingByRole.set(roleKey, child)
            }
        }
    }

    const choices: EdgeSlotChoice[] = []
    if (schema) {
        for (const slot of schema.slots) {
            const existing = existingByRole.get(slot.role)
            choices.push({
                role: slot.role,
                label: slot.label || slot.role,
                targetType: slot.targetType,
                multiplicity: slot.multiplicity,
                existingHubId: existing?.id,
                existingChildCount: existing?.children.length ?? 0,
                isSorry: false,
            })
        }
    }

    const existingSorry = existingByRole.get(SORRY_EDGE_ROLE)
    choices.push({
        role: SORRY_EDGE_ROLE,
        label: SORRY_EDGE_LABEL,
        targetType: undefined,
        existingHubId: existingSorry?.id,
        existingChildCount: existingSorry?.children.length ?? 0,
        isSorry: true,
    })

    return choices
}

/**
 * 根据边类型枢纽节点的 targetType 创建新子块：
 * - 若 targetType 为目录中的具体类型（非空且非 '*'），预赋予该类型
 * - 否则创建普通无类型块
 */
export function createBlockForEdgeHub(
    edgeHub: MindMapNode,
    catalog: readonly UnionTypeSchema[] = BUILTIN_TYPE_SCHEMAS,
    options?: { createId?: () => string; text?: string },
): MindMapNode {
    const createId = options?.createId ?? (() => uuidv4())
    const meta = getTypedNodeMeta(edgeHub)
    const concreteTarget =
        meta.targetType && meta.targetType !== '*' && Boolean(getTypeSchema(meta.targetType, catalog))
            ? meta.targetType
            : undefined

    const newNode: MindMapNode = {
        id: createId(),
        text: options?.text ?? '新节点',
        parentId: edgeHub.id,
        children: [],
        isExpanded: true,
    }
    if (concreteTarget) {
        newNode.data = {
            nodeKind: 'block',
            typeId: concreteTarget,
        } as MindMapNode['data']
    }
    return newNode
}

/**
 * 在有类型块下通过边槽位添加子块：
 * - 若该边槽位对应的 edge-type 枢纽已存在，复用该枢纽（同类型块连接同一个边类型节点）
 * - 否则新建 edge-type 枢纽并挂在 parentBlock 下
 * - 随后立即在该枢纽下创建新子块（按 targetType 自动预赋予类型）
 */
export function addBlockViaEdgeSlot(
    parentBlock: MindMapNode,
    choice: { role: string; label: string; targetType?: string },
    catalog: readonly UnionTypeSchema[] = BUILTIN_TYPE_SCHEMAS,
    options?: { createId?: () => string; blockText?: string },
): { edgeHub: MindMapNode; reusedEdge: boolean; newBlock: MindMapNode } {
    const createId = options?.createId ?? (() => uuidv4())
    const role = choice.role || SORRY_EDGE_ROLE

    let edgeHub = parentBlock.children.find(child => {
        const meta = getTypedNodeMeta(child)
        return meta.nodeKind === 'edge-type' && (meta.edgeRole || SORRY_EDGE_ROLE) === role
    })
    let reusedEdge = true

    if (!edgeHub) {
        reusedEdge = false
        const hubData: TypedNodeDataFields = {
            nodeKind: 'edge-type',
            edgeRole: role,
        }
        if (choice.targetType && choice.targetType !== '*') {
            hubData.targetType = choice.targetType
        }
        edgeHub = {
            id: createId(),
            text: choice.label || (role === SORRY_EDGE_ROLE ? SORRY_EDGE_LABEL : role),
            parentId: parentBlock.id,
            children: [],
            isExpanded: true,
            data: hubData as MindMapNode['data'],
        }
        parentBlock.children.push(edgeHub)
        parentBlock.isExpanded = true
    }

    const newBlock = createBlockForEdgeHub(edgeHub, catalog, {
        createId,
        text: options?.blockText,
    })
    edgeHub.children.push(newBlock)
    edgeHub.isExpanded = true

    return { edgeHub, reusedEdge, newBlock }
}

/**
 * 在边类型枢纽节点下直接追加子块（edge-type 按 Tab）
 */
export function appendBlockToEdgeHub(
    edgeHub: MindMapNode,
    catalog: readonly UnionTypeSchema[] = BUILTIN_TYPE_SCHEMAS,
    options?: { createId?: () => string; text?: string },
): MindMapNode {
    const newBlock = createBlockForEdgeHub(edgeHub, catalog, options)
    edgeHub.children.push(newBlock)
    edgeHub.isExpanded = true
    return newBlock
}

/**
 * 在边类型枢纽节点下、某子块之后插入同级块（子块按 Enter，继承 parentEdge.data.targetType）
 */
export function insertSiblingUnderEdgeHub(
    edgeHub: MindMapNode,
    afterNodeId: string,
    catalog: readonly UnionTypeSchema[] = BUILTIN_TYPE_SCHEMAS,
    options?: { createId?: () => string; text?: string },
): MindMapNode {
    const newBlock = createBlockForEdgeHub(edgeHub, catalog, options)
    const idx = edgeHub.children.findIndex(c => c.id === afterNodeId)
    if (idx >= 0) {
        edgeHub.children.splice(idx + 1, 0, newBlock)
    } else {
        edgeHub.children.push(newBlock)
    }
    edgeHub.isExpanded = true
    return newBlock
}

export type TabBehavior = 'pick-edge-slot' | 'add-block-under-edge' | 'default'
export type EnterBehavior = 'pick-edge-slot-on-parent' | 'add-sibling-under-edge' | 'default'

/** 判定按下 Tab 时的增量类型化行为（普通无类型节点保持 100% 原有行为） */
export function resolveTabBehavior(node: MindMapNode | null | undefined): TabBehavior {
    if (!node) return 'default'
    if (isTypedBlockNode(node)) return 'pick-edge-slot'
    if (isEdgeTypeNode(node)) return 'add-block-under-edge'
    return 'default'
}

/** 判定按下 Enter 时的增量类型化行为（普通无类型节点保持 100% 原有行为） */
export function resolveEnterBehavior(
    node: MindMapNode | null | undefined,
    parent: MindMapNode | null | undefined,
): EnterBehavior {
    if (!node || !parent) return 'default'
    if (isEdgeTypeNode(node) && isTypedBlockNode(parent)) {
        return 'pick-edge-slot-on-parent'
    }
    if (!isEdgeTypeNode(node) && isEdgeTypeNode(parent)) {
        return 'add-sibling-under-edge'
    }
    return 'default'
}
