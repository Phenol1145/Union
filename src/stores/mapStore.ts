import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import type { MindMapNode, MindMapDocument, LayoutType, ThemeType, NodeData, NodeStyle } from '@/types'
import { v4 as uuidv4 } from 'uuid'
import { useHistory } from '@/composables/useHistory'
import { deriveMindMapName, syncMindMapName } from '@/utils/documentName'
import { adjustSameParentInsertIndex } from '@/utils/dragReparent'
import { vscodeHostSettings } from '@/services/vscodeSettings'
import {
    addBlockViaEdgeSlot as applyAddBlockViaEdgeSlot,
    appendBlockToEdgeHub as applyAppendBlockToEdgeHub,
    assignNodeType as applyAssignNodeType,
    insertSiblingUnderEdgeHub as applyInsertSiblingUnderEdgeHub,
    isHiddenEmptyEdgeTypeNode,
    untypeNode as applyUntypeNode,
    type UnionTypeSchema,
} from '@/utils/typedNodes'

function createNode(text: string, parentId?: string): MindMapNode {
    return {
        id: uuidv4(),
        text,
        parentId,
        children: [],
        isExpanded: true,
    }
}

function createDefaultDocument(customName?: string): MindMapDocument {
    const name = customName || `未命名导图 ${docCounter++}`
    const root = createNode(name)
    root.children = [
        createNode('分支主题 1', root.id),
        createNode('分支主题 2', root.id),
        createNode('分支主题 3', root.id),
    ]

    return {
        id: uuidv4(),
        name,
        root,
        layout: 'mind',
        theme: 'light',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        version: '0.1.0',
    }
}

let docCounter = 1

function findNextAvailableName(existingNames: string[]): string {
    const usedNumbers = new Set<number>()
    const pattern = /^未命名导图 (\d+)$/

    for (const name of existingNames) {
        const match = name.match(pattern)
        if (match) {
            usedNumbers.add(parseInt(match[1], 10))
        }
    }

    let num = 1
    while (usedNumbers.has(num)) {
        num++
    }

    return `未命名导图 ${num}`
}

type ZenLevel = 'lite' | 'deep'
type ZenFocusMode = 'branch' | 'path' | 'highlight'

export const useMapStore = defineStore('map', () => {
    const document = ref<MindMapDocument>(createDefaultDocument())
    const history = useHistory()

    // 根节点文本是导图名称的唯一来源；撤销/重做等整体替换也保持绑定
    watch(() => document.value.root?.text, (text) => {
        if (typeof text !== 'string') return
        const name = text || deriveMindMapName(text)
        if (document.value.name !== name) {
            document.value.name = name
        }
    })

    const selectedIds = ref<string[]>([])

    const focusedId = ref<string | undefined>(undefined)

    const zoom = ref(100)
    const panX = ref(0)
    const panY = ref(0)

    const clipboard = ref<MindMapNode | null>(null)
    const zenMode = ref(false)
    const zenLevel = ref<ZenLevel>('lite')
    const zenFocusMode = ref<ZenFocusMode>('branch')
    const hideEmptyEdgeTypes = ref(false)

    let isApplyingHistory = false

    const fileName = computed(() => document.value.name)
    const layout = computed(() => document.value.layout)
    const theme = computed(() => document.value.theme)

    const nodeCount = computed(() => {
        let count = 0
        const traverse = (node: MindMapNode) => {
            count++
            node.children.forEach(traverse)
        }
        traverse(document.value.root)
        return count
    })

    const canUndo = computed(() => history.canUndo())
    const canRedo = computed(() => history.canRedo())

    function findNode(id: string, node: MindMapNode = document.value.root): MindMapNode | null {
        if (node.id === id) return node
        for (const child of node.children) {
            const found = findNode(id, child)
            if (found) return found
        }
        return null
    }

    function findNodeWithParent(id: string, node: MindMapNode = document.value.root, parent: MindMapNode | null = null): { node: MindMapNode; parent: MindMapNode | null } | null {
        if (node.id === id) return { node, parent }
        for (const child of node.children) {
            const found = findNodeWithParent(id, child, node)
            if (found) return found
        }
        return null
    }

    function selectNode(id: string, append = false) {
        if (append) {
            const index = selectedIds.value.indexOf(id)
            if (index === -1) {
                selectedIds.value.push(id)
            } else {
                selectedIds.value.splice(index, 1)
            }
        } else {
            selectedIds.value = [id]
        }
        focusedId.value = id
    }

    function clearSelection() {
        selectedIds.value = []
        focusedId.value = undefined
    }

    function recordHistory() {
        if (!isApplyingHistory) {
            history.record(document.value)
        }
    }

    function addChild(parentId: string, text = '新节点') {
        const parent = findNode(parentId)
        if (parent) {
            recordHistory()
            const newNode = createNode(text, parentId)
            parent.children.push(newNode)
            parent.isExpanded = true
            document.value.updatedAt = Date.now()
            selectNode(newNode.id)
            return newNode
        }
        return null
    }

    function addSibling(nodeId: string, text = '新节点') {
        const node = findNode(nodeId)
        if (!node) return null

        if (!node.parentId) {
            return addChild(nodeId, text)
        }

        const parent = findNode(node.parentId)
        if (parent) {
            recordHistory()
            const index = parent.children.findIndex(c => c.id === nodeId)
            const newNode = createNode(text, node.parentId)
            parent.children.splice(index + 1, 0, newNode)
            document.value.updatedAt = Date.now()
            selectNode(newNode.id)
            return newNode
        }
        return null
    }

    /** Wave 1 增量类型化：为节点赋予类型（已有普通子节点自动包入 Sorry 边枢纽） */
    function assignNodeType(nodeId: string, schema: UnionTypeSchema) {
        const node = findNode(nodeId)
        if (!node || node.data?.shared) return null
        recordHistory()
        const result = applyAssignNodeType(node, schema)
        document.value.updatedAt = Date.now()
        selectNode(node.id)
        return result
    }

    /** Wave 1 增量类型化：去类型化（100% 无损拍平直接子级 edge-type 枢纽） */
    function untypeNode(nodeId: string) {
        const node = findNode(nodeId)
        if (!node || node.data?.shared) return null
        recordHistory()
        const result = applyUntypeNode(node)
        document.value.updatedAt = Date.now()
        selectNode(node.id)
        return result
    }

    /** Wave 1 增量类型化：在有类型块下通过边槽位添加子块（复用已有同槽位 edge-type 枢纽） */
    function addChildViaEdgeSlot(
        parentBlockId: string,
        choice: { role: string; label: string; targetType?: string },
        catalog: readonly UnionTypeSchema[],
        blockText = '新节点',
    ) {
        const parentBlock = findNode(parentBlockId)
        if (!parentBlock) return null
        recordHistory()
        const result = applyAddBlockViaEdgeSlot(parentBlock, choice, catalog, { blockText })
        document.value.updatedAt = Date.now()
        selectNode(result.newBlock.id)
        return result
    }

    /** Wave 1 增量类型化：在 edge-type 枢纽下按 Tab 追加子块（按 targetType 预赋予类型） */
    function addBlockUnderEdgeHub(
        edgeHubId: string,
        catalog: readonly UnionTypeSchema[],
        blockText = '新节点',
    ) {
        const edgeHub = findNode(edgeHubId)
        if (!edgeHub) return null
        recordHistory()
        const newBlock = applyAppendBlockToEdgeHub(edgeHub, catalog, { text: blockText })
        document.value.updatedAt = Date.now()
        selectNode(newBlock.id)
        return newBlock
    }

    /** Wave 1 增量类型化：在 edge-type 枢纽下的子块按 Enter 创建同级块（继承 targetType） */
    function addSiblingUnderEdgeHub(
        nodeId: string,
        catalog: readonly UnionTypeSchema[],
        blockText = '新节点',
    ) {
        const node = findNode(nodeId)
        if (!node || !node.parentId) return null
        const edgeHub = findNode(node.parentId)
        if (!edgeHub) return null
        recordHistory()
        const newBlock = applyInsertSiblingUnderEdgeHub(edgeHub, nodeId, catalog, { text: blockText })
        document.value.updatedAt = Date.now()
        selectNode(newBlock.id)
        return newBlock
    }

    function deleteNode(nodeId: string) {
        const node = findNode(nodeId)
        if (node && node.parentId) {
            const parent = findNode(node.parentId)
            if (parent) {
                recordHistory()
                const index = parent.children.findIndex(c => c.id === nodeId)
                if (index !== -1) {
                    parent.children.splice(index, 1)
                    document.value.updatedAt = Date.now()
                    if (parent.children.length > 0) {
                        const nextIndex = Math.min(index, parent.children.length - 1)
                        selectNode(parent.children[nextIndex].id)
                    } else {
                        selectNode(parent.id)
                    }
                }
            }
        }
    }

    function deleteSelectedNodes() {
        if (selectedIds.value.length === 0) return

        recordHistory()

        const nodesToDelete = selectedIds.value
            .filter(id => {
                const node = findNode(id)
                return node && node.parentId
            })
            .sort((a, b) => {
                const depthA = getNodeDepth(a)
                const depthB = getNodeDepth(b)
                return depthB - depthA
            })

        for (const nodeId of nodesToDelete) {
            const node = findNode(nodeId)
            if (node && node.parentId) {
                const parent = findNode(node.parentId)
                if (parent) {
                    const index = parent.children.findIndex(c => c.id === nodeId)
                    if (index !== -1) {
                        parent.children.splice(index, 1)
                    }
                }
            }
        }

        document.value.updatedAt = Date.now()
        clearSelection()
        selectNode(document.value.root.id)
    }

    function getNodeDepth(nodeId: string): number {
        let depth = 0
        let node = findNode(nodeId)
        while (node && node.parentId) {
            depth++
            node = findNode(node.parentId)
        }
        return depth
    }

    function updateNodeText(nodeId: string, text: string) {
        const node = findNode(nodeId)
        if (node && node.data?.shared?.mode !== 'pinned' && node.text !== text) {
            recordHistory()
            node.text = text
            // 根节点即导图标题：编辑根节点等同于重命名文件
            if (node.id === document.value.root.id) {
                document.value.name = text
            }
            document.value.updatedAt = Date.now()
        }
    }

    /** 解除选中节点的引用绑定（保留当前内容快照和子节点） */
    function unbindNodes(nodeIds: string[]): number {
        const seen = new Set<string>()
        const bound: MindMapNode[] = []
        for (const id of nodeIds) {
            if (seen.has(id)) continue
            seen.add(id)
            const node = findNode(id)
            if (node?.data?.ref) bound.push(node)
        }
        if (bound.length === 0) return 0

        recordHistory()
        for (const node of bound) {
            if (!node.data) continue
            delete node.data.ref
            if (Object.keys(node.data).length === 0) delete node.data
        }
        document.value.updatedAt = Date.now()
        return bound.length
    }

    function updateNodeData(nodeId: string, data: Partial<NodeData>) {
        const node = findNode(nodeId)
        if (node) {
            if (node.data?.shared?.mode === 'pinned' &&
                Object.keys(data).some(key => !['entityView','cellAnchor','classes'].includes(key))) return
            recordHistory()
            if (!node.data) {
                node.data = {}
            }
            Object.assign(node.data, data)
            Object.keys(node.data).forEach(key => {
                if ((node.data as any)[key] === undefined) {
                    delete (node.data as any)[key]
                }
            })
            document.value.updatedAt = Date.now()
        }
    }

    /** 记录本文档最近使用的代码块语言：新建代码块默认继承（惰性切换） */
    function rememberCodeLanguage(language: string) {
        if (!language || document.value.lastCodeLanguage === language) return
        document.value.lastCodeLanguage = language
        document.value.updatedAt = Date.now()
    }

    function updateNodeStyle(nodeId: string, style: Partial<NodeStyle>) {
        const node = findNode(nodeId)
        if (node) {
            if (node.data?.shared?.mode === 'pinned' && node.data.shared.shareStyle) return
            recordHistory()
            if (!node.style) {
                node.style = {}
            }
            Object.assign(node.style, style)
            Object.keys(node.style).forEach(key => {
                if ((node.style as any)[key] === undefined) {
                    delete (node.style as any)[key]
                }
            })
            document.value.updatedAt = Date.now()
        }
    }

    function updateNodePosition(nodeId: string, x: number, y: number) {
        const node = findNode(nodeId)
        if (node) {
            recordHistory()
            node.position = { x, y }
            document.value.updatedAt = Date.now()
        }
    }

    function setSummary(nodeId: string, text: string, startIndex: number, endIndex: number) {
        const node = findNode(nodeId)
        if (node && node.children.length > 0) {
            recordHistory()
            node.summary = {
                text,
                startIndex: Math.max(0, startIndex),
                endIndex: Math.min(node.children.length - 1, endIndex)
            }
            document.value.updatedAt = Date.now()
        }
    }

    function removeSummary(nodeId: string) {
        const node = findNode(nodeId)
        if (node && node.summary) {
            recordHistory()
            delete node.summary
            document.value.updatedAt = Date.now()
        }
    }

    function moveNode(nodeId: string, newParentId: string, insertIndex?: number) {
        const node = findNode(nodeId)
        if (!node || !node.parentId) return false

        let checkNode: MindMapNode | null = findNode(newParentId)
        while (checkNode) {
            if (checkNode.id === nodeId) return false
            checkNode = checkNode.parentId ? findNode(checkNode.parentId) : null
        }

        const oldParent = findNode(node.parentId)
        const newParent = findNode(newParentId)
        if (!oldParent || !newParent) return false

        recordHistory()
        if (node.position) {
            delete node.position
        }

        const oldIndex = oldParent.children.findIndex(c => c.id === nodeId)
        if (oldIndex !== -1) {
            oldParent.children.splice(oldIndex, 1)
        }

        node.parentId = newParentId
        if (insertIndex !== undefined && insertIndex >= 0) {
            const adjustedIndex = adjustSameParentInsertIndex(oldParent.id, newParentId, oldIndex, insertIndex)
            newParent.children.splice(adjustedIndex, 0, node)
        } else {
            newParent.children.push(node)
        }

        newParent.isExpanded = true
        document.value.updatedAt = Date.now()
        return true
    }

    function reorderNode(nodeId: string, newIndex: number) {
        const node = findNode(nodeId)
        if (!node || !node.parentId) return false

        const parent = findNode(node.parentId)
        if (!parent) return false

        const currentIndex = parent.children.findIndex(c => c.id === nodeId)
        if (currentIndex === -1 || currentIndex === newIndex) return false

        recordHistory()
        if (node.position) {
            delete node.position
        }

        parent.children.splice(currentIndex, 1)
        parent.children.splice(newIndex, 0, node)

        document.value.updatedAt = Date.now()
        return true
    }

    function toggleExpand(nodeId: string) {
        const node = findNode(nodeId)
        if (node && node.children.length > 0) {
            recordHistory()
            node.isExpanded = !node.isExpanded
            document.value.updatedAt = Date.now()
        }
    }

    function undo() {
        const prev = history.undo(document.value)
        if (prev) {
            isApplyingHistory = true
            document.value = prev
            clearSelection()
            isApplyingHistory = false
        }
    }

    function redo() {
        const next = history.redo(document.value)
        if (next) {
            isApplyingHistory = true
            document.value = next
            clearSelection()
            isApplyingHistory = false
        }
    }

    function copyNode(nodeId: string) {
        const node = findNode(nodeId)
        if (node) {
            clipboard.value = JSON.parse(JSON.stringify(node))
        }
    }

    function cloneWithNewIds(node: MindMapNode, newParentId: string): MindMapNode {
        const newNode: MindMapNode = JSON.parse(JSON.stringify(node))
        newNode.id = uuidv4()
        newNode.parentId = newParentId
        newNode.children = []
        // 副本由自动布局接管：自由坐标与运行时字段不得随克隆继承
        // （继承 position 会让粘贴出的节点永久脱离布局，拖动也只是改自由坐标）
        delete newNode.position
        delete newNode._x
        delete newNode._y
        delete newNode._width
        delete newNode._height
        // 普通粘贴仅复制内容。跟随或固定公共实例须由用户明确选择。
        if (newNode.data) delete newNode.data.shared
        const sourceChildren = Array.isArray(node.children) ? node.children : []
        newNode.children = sourceChildren.map(child => cloneWithNewIds(child, newNode.id))
        return newNode
    }

    function pasteNodesData(parentId: string, sourceNodes: MindMapNode[]): MindMapNode[] {
        if (!sourceNodes || sourceNodes.length === 0) return []

        const parent = findNode(parentId)
        if (!parent) return []

        recordHistory()

        const pasted: MindMapNode[] = []
        for (const sourceNode of sourceNodes) {
            const newNode = cloneWithNewIds(sourceNode, parentId)
            parent.children.push(newNode)
            pasted.push(newNode)
        }

        parent.isExpanded = true
        document.value.updatedAt = Date.now()
        if (pasted.length > 0) {
            selectNode(pasted[pasted.length - 1].id)
        }

        return pasted
    }

    function pasteNodeData(parentId: string, sourceNode: MindMapNode): MindMapNode | null {
        const pasted = pasteNodesData(parentId, [sourceNode])
        return pasted[0] ?? null
    }

    function pasteNode(parentId: string) {
        if (!clipboard.value) return null
        return pasteNodeData(parentId, clipboard.value)
    }

    function setHideEmptyEdgeTypes(value: boolean) {
        hideEmptyEdgeTypes.value = value
        if (value && focusedId.value) {
            const current = findNode(focusedId.value)
            if (current && isHiddenEmptyEdgeTypeNode(current, true)) {
                if (current.parentId) {
                    selectNode(current.parentId)
                } else {
                    clearSelection()
                }
            }
        }
    }

    function toggleHideEmptyEdgeTypes(): boolean {
        const next = !hideEmptyEdgeTypes.value
        setHideEmptyEdgeTypes(next)
        return next
    }

    function visibleChildrenOf(node: MindMapNode): MindMapNode[] {
        if (!hideEmptyEdgeTypes.value) return node.children
        return node.children.filter(c => !isHiddenEmptyEdgeTypeNode(c, true))
    }

    function navigateToParent() {
        if (!focusedId.value) return
        const node = findNode(focusedId.value)
        if (node?.parentId) {
            selectNode(node.parentId)
        }
    }

    function navigateToChild() {
        if (!focusedId.value) return
        const node = findNode(focusedId.value)
        if (node && node.isExpanded) {
            const visible = visibleChildrenOf(node)
            if (visible.length > 0) {
                selectNode(visible[0].id)
            }
        }
    }

    function navigateToPrevSibling() {
        if (!focusedId.value) return
        const result = findNodeWithParent(focusedId.value)
        if (result?.parent) {
            const visible = visibleChildrenOf(result.parent)
            const index = visible.findIndex(c => c.id === focusedId.value)
            if (index > 0) {
                selectNode(visible[index - 1].id)
            }
        }
    }

    function navigateToNextSibling() {
        if (!focusedId.value) return
        const result = findNodeWithParent(focusedId.value)
        if (result?.parent) {
            const visible = visibleChildrenOf(result.parent)
            const index = visible.findIndex(c => c.id === focusedId.value)
            if (index >= 0 && index < visible.length - 1) {
                selectNode(visible[index + 1].id)
            }
        }
    }

    function setZoom(value: number) {
        zoom.value = Math.max(25, Math.min(400, value))
    }

    function setLayout(value: LayoutType) {
        document.value.layout = value
        document.value.updatedAt = Date.now()
    }

    function setTheme(value: ThemeType) {
        document.value.theme = value
        document.value.updatedAt = Date.now()
    }

    function setZenMode(value: boolean) {
        zenMode.value = value
    }

    function toggleZenMode() {
        setZenMode(!zenMode.value)
    }

    function setZenLevel(value: ZenLevel) {
        zenLevel.value = value
    }

    function cycleZenLevel() {
        zenLevel.value = zenLevel.value === 'lite' ? 'deep' : 'lite'
    }

    function setZenFocusMode(value: ZenFocusMode) {
        zenFocusMode.value = value
    }

    function cycleZenFocusMode() {
        const modes: ZenFocusMode[] = ['branch', 'path', 'highlight']
        const currentIndex = modes.indexOf(zenFocusMode.value)
        zenFocusMode.value = modes[(currentIndex + 1) % modes.length]
    }

    function newDocument(customName?: string) {
        document.value = createDefaultDocument(customName)
        // Unimap（VSCode 扩展）宿主注入的默认值：布局/连线/彩虹分支/主题
        const hostDefaults = vscodeHostSettings.value
        if (hostDefaults) {
            if (hostDefaults.defaultLayout) document.value.layout = hostDefaults.defaultLayout
            if (hostDefaults.connectionStyle) document.value.connectionStyle = hostDefaults.connectionStyle
            document.value.rainbowBranch = hostDefaults.rainbowBranch ?? false
            if (hostDefaults.theme !== 'auto') document.value.theme = hostDefaults.theme
        }
        clearSelection()
        history.clear()
        zoom.value = 100
        panX.value = 0
        panY.value = 0
    }

    function getNextAvailableName(existingNames: string[]): string {
        return findNextAvailableName(existingNames)
    }

    function loadDocument(doc: MindMapDocument) {
        // 载入时统一文件名与根节点（旧占位根节点用原文件名回填）
        syncMindMapName(doc)
        document.value = doc
        clearSelection()
        history.clear()
    }

    return {
        document,
        selectedIds,
        focusedId,
        zoom,
        panX,
        panY,
        clipboard,
        zenMode,
        zenLevel,
        zenFocusMode,
        hideEmptyEdgeTypes,

        fileName,
        layout,
        theme,
        nodeCount,
        canUndo,
        canRedo,

        findNode,
        findNodeWithParent,
        selectNode,
        clearSelection,
        recordHistory,
        addChild,
        addSibling,
        assignNodeType,
        untypeNode,
        addChildViaEdgeSlot,
        addBlockUnderEdgeHub,
        addSiblingUnderEdgeHub,
        deleteNode,
        deleteSelectedNodes,
        updateNodeText,
        unbindNodes,
        updateNodeData,
        rememberCodeLanguage,
        updateNodeStyle,
        updateNodePosition,
        setSummary,
        removeSummary,
        moveNode,
        reorderNode,
        toggleExpand,
        undo,
        redo,
        copyNode,
        pasteNode,
        pasteNodeData,
        pasteNodesData,
        navigateToParent,
        navigateToChild,
        navigateToPrevSibling,
        navigateToNextSibling,
        setZoom,
        setLayout,
        setTheme,
        setZenMode,
        toggleZenMode,
        setZenLevel,
        cycleZenLevel,
        setZenFocusMode,
        cycleZenFocusMode,
        setHideEmptyEdgeTypes,
        toggleHideEmptyEdgeTypes,
        newDocument,
        loadDocument,
        getNextAvailableName,
    }
})
