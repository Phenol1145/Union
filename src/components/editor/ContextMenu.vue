<template>
  <Teleport to="body">
    <div
      v-if="isOpen"
      class="context-menu"
      :style="{ left: x + 'px', top: y + 'px' }"
      tabindex="-1"
      @click.stop
      @keydown="handleMenuKeydown"
    >
      <template v-if="nodeId">
        <button class="menu-item" @click="handleEdit">
          <Edit3 :size="14" />
          <span>编辑</span>
          <span class="shortcut">F2</span>
        </button>
        <button class="menu-item" @click="handleAddChild">
          <Plus :size="14" />
          <span>添加子节点</span>
          <span class="shortcut">Tab</span>
        </button>
        <button class="menu-item" @click="handleAddSibling">
          <CornerDownRight :size="14" />
          <span>添加同级节点</span>
          <span class="shortcut">Enter</span>
        </button>
        <div class="menu-divider"></div>
        <button class="menu-item" @click="handleAssignType">
          <Tag :size="14" />
          <span>赋予类型…</span>
        </button>
        <button v-if="canChooseDisplay(targetNode)" class="menu-item" @click="handleDisplay">
          <Layers :size="14" />
          <span>显示方式…</span>
        </button>
        <button v-if="isTypedOrEdge" class="menu-item" @click="handleUntype">
          <Unlink :size="14" />
          <span>去类型化</span>
        </button>
        <div class="menu-divider"></div>
        <button v-if="vscodeVol.active && isVaultScoped()" class="menu-item shared-instances" @click="handleSharedInstances">
          <Layers :size="14" />
          <span>共享实例…</span>
          <span v-if="targetNode?.data?.shared" class="shortcut">{{ targetNode.data.shared.mode === 'pinned' ? '已固定' : '跟随' }}</span>
        </button>
        <button class="menu-item insert-query" @click="handleAddQuery">
          <Database :size="14" />
          <span>插入查询节点…</span>
        </button>
        <button class="menu-item" @click="handleAddTableView">
          <Table :size="14" />
          <span>插入表格视图</span>
          <span class="shortcut">t ⏎</span>
        </button>
        <button class="menu-item" @click="handleAddCode">
          <Code2 :size="14" />
          <span>插入代码块节点</span>
          <span class="shortcut">c ⏎</span>
        </button>
        <button class="menu-item" @click="handleAddMath">
          <Sigma :size="14" />
          <span>插入公式节点</span>
        </button>
        <button v-if="!isTypedOrEdge && canConvertToMath" class="menu-item" @click="handleToggleMath">
          <Sigma :size="14" />
          <span>转为公式节点</span>
        </button>
        <button v-else-if="!isTypedOrEdge && isMath" class="menu-item" @click="handleToggleMath">
          <FileText :size="14" />
          <span>转为 Markdown 节点</span>
        </button>
        <template v-if="isViewNode">
          <div class="menu-divider"></div>
          <button class="menu-item" @click="handleEditView">
            <Grid3x3 :size="14" />
            <span>编辑视图选取…</span>
          </button>
          <button class="menu-item" @click="handleOpenDatasets">
            <Database :size="14" />
            <span>打开数据库</span>
          </button>
        </template>
        <div class="menu-divider"></div>
        <button class="menu-item" @click="handleSplitToFolder">
          <FolderTree :size="14" />
          <span>以该节点拆分为文件夹与子导图</span>
        </button>
        <button class="menu-item" @click="handleBindPointer">
          <Link2 :size="14" />
          <span>{{ hasPointerRef ? 'Edit Pointer Ref...' : 'Bind Pointer Ref...' }}</span>
        </button>
        <button class="menu-item" @click="handleYankShallow">
          <Link :size="14" />
          <span>浅绑定节点</span>
          <span class="shortcut">y</span>
        </button>
        <button v-if="isTypedBlock" class="menu-item" @click="handleYankDeepTyped">
          <Layers :size="14" />
          <span>深度绑定（含全部后续依赖）</span>
          <span class="shortcut">Shift+Y</span>
        </button>
        <button class="menu-item" @click="handleCopyRef">
          <Link :size="14" />
          <span>复制节点绑定</span>
        </button>
        <button class="menu-item" @click="handlePasteRef" :disabled="!canPasteRef">
          <Link2 :size="14" />
          <span>粘贴为绑定节点</span>
          <span class="shortcut" v-if="lastCopiedRefName">{{ lastCopiedRefName }}</span>
        </button>
        <div class="menu-divider"></div>
        <button class="menu-item" @click="handleCopy">
          <Copy :size="14" />
          <span>复制</span>
          <span class="shortcut">Ctrl+C</span>
        </button>
        <button class="menu-item" @click="handleCut">
          <Scissors :size="14" />
          <span>剪切</span>
          <span class="shortcut">Ctrl+X</span>
        </button>
        <button class="menu-item" @click="handlePaste">
          <Clipboard :size="14" />
          <span>粘贴</span>
          <span class="shortcut">Ctrl+V</span>
        </button>
        <div class="menu-divider"></div>
        <button class="menu-item" @click="handleToggleExpand" v-if="hasChildren">
          <ChevronRight :size="14" :class="{ rotated: isExpanded }" />
          <span>{{ isExpanded ? '收起' : '展开' }}</span>
        </button>
        <button class="menu-item" @click="handleAddSummary" v-if="hasChildren && !hasSummary">
          <Braces :size="14" />
          <span>添加概要</span>
        </button>
        <button class="menu-item" @click="handleRemoveSummary" v-if="hasSummary">
          <Braces :size="14" />
          <span>删除概要</span>
        </button>
        <div class="menu-divider" v-if="!isRoot"></div>
        <button class="menu-item danger" @click="handleDelete" v-if="!isRoot">
          <Trash2 :size="14" />
          <span>删除</span>
          <span class="shortcut">Del</span>
        </button>
      </template>
      <template v-else>
        <button class="menu-item" @click="handlePaste">
          <Clipboard :size="14" />
          <span>粘贴</span>
          <span class="shortcut">Ctrl+V</span>
        </button>
      </template>
    </div>
    <div v-if="isOpen" class="context-overlay" @click="close"></div>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, onUnmounted } from 'vue'
import {
  Edit3, Plus, CornerDownRight, Copy, Clipboard,
  ChevronRight, Trash2, Braces, Table, Code2, Link, Link2, Layers, Scissors,
  Grid3x3, Database, FolderTree, Tag, Unlink, Sigma, FileText,
} from 'lucide-vue-next'
import { useMapStore } from '@/stores/mapStore'
import {
  defaultCodeData,
  defaultCodeText,
  isMathNode,
  isTableNode,
  isCodeNode,
  isGraphViewNode,
  isCodeViewNode,
  isExcerptViewNode,
} from '@/utils/specialNodes'
import { isTypedBlockNode, isTypedOrEdgeNode } from '@/utils/typedNodes'
import { canChooseDisplay } from '@/utils/entityViews'
import { copyNodeRef, createRefNode, pasteNodeRef, isVaultScoped } from '@/services/vault'
import { addToShelf, shelf } from '@/services/shelf'
import { getCurrentEditorFilePath, splitNodeToFolderRpc, vscodeVol } from '@/services/vscodeVol'
import { beginSession, endSession, isImeComposing } from '@/services/editSession'

const mapStore = useMapStore()

const isOpen = ref(false)
const x = ref(0)
const y = ref(0)
const nodeId = ref<string | null>(null)
let modalToken: number | null = null

const targetNode = computed(() => {
  if (!nodeId.value) return null
  return mapStore.findNode(nodeId.value)
})

const isRoot = computed(() => !targetNode.value?.parentId)
const hasChildren = computed(() => (targetNode.value?.children.length || 0) > 0)
const isExpanded = computed(() => targetNode.value?.isExpanded ?? true)
const hasSummary = computed(() => !!targetNode.value?.summary)
const isViewNode = computed(() => !!targetNode.value?.data?.tableView)
const hasPointerRef = computed(() => !!targetNode.value?.data?.pointerRef?.pointerId)
const isTypedOrEdge = computed(() => isTypedOrEdgeNode(targetNode.value))
const isTypedBlock = computed(() => isTypedBlockNode(targetNode.value))
const isMath = computed(() => Boolean(targetNode.value && isMathNode(targetNode.value)))
const canConvertToMath = computed(() => {
  const n = targetNode.value
  if (!n) return false
  return (
    !n.data?.query &&
    !isMathNode(n) &&
    !isTableNode(n) &&
    !isCodeNode(n) &&
    !isGraphViewNode(n) &&
    !isCodeViewNode(n) &&
    !isExcerptViewNode(n) &&
    !n.data?.pointerRef
  )
})

const emit = defineEmits<{
  edit: [nodeId: string]
  'add-child': [nodeId: string]
  'add-sibling': [nodeId: string]
  'assign-type': [nodeId: string]
  'choose-display': [nodeId: string]
  untype: [nodeId: string]
  'insert-view': []
  'insert-query': [id:string]
  'shared-instances': [id:string]
  'insert-math': [nodeId: string]
  'toggle-math': [nodeId: string]
  'edit-view': [nodeId: string]
  'open-datasets': []
  'bind-pointer': [nodeId: string]
  'yank-shallow': [nodeId: string]
  'yank-deep-typed': [nodeId: string]
}>()

function open(clientX: number, clientY: number, targetNodeId?: string) {
  modalToken = beginSession(
    { kind: 'modal', targetId: 'context-menu', source: 'ContextMenu' },
    { cancel: close },
  )
  refreshRefClipboardState()
  x.value = clientX
  y.value = clientY
  nodeId.value = targetNodeId || null
  isOpen.value = true
  // 键盘可达：打开后聚焦菜单容器与第一个可用项（m 键入口）
  nextTick(() => {
    const el = document.querySelector('.context-menu') as HTMLElement | null
    if (!el) return
    x.value = Math.max(8, Math.min(x.value, window.innerWidth - el.offsetWidth - 8))
    y.value = Math.max(8, Math.min(y.value, window.innerHeight - el.offsetHeight - 8))
    el.focus()
    focusMenuItem(0)
  })
}

function focusMenuItem(index: number) {
  const items = Array.from(
    document.querySelectorAll('.context-menu .menu-item:not([disabled])')
  ) as HTMLElement[]
  if (items.length === 0) return
  const clamped = ((index % items.length) + items.length) % items.length
  items[clamped].focus()
}

function handleMenuKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    const items = Array.from(
      document.querySelectorAll('.context-menu .menu-item:not([disabled])')
    ) as HTMLElement[]
    const current = items.indexOf(document.activeElement as HTMLElement)
    focusMenuItem(current + (event.key === 'ArrowDown' ? 1 : -1))
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    close()
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    // 放行当前菜单按钮原生触发，同时阻止事件冒泡到画布
    event.stopPropagation()
    return
  }
  if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1) {
    event.preventDefault()
    event.stopPropagation()
  }
}

function close() {
  if (!isOpen.value && modalToken === null) return
  const activeEl = document.activeElement
  const wasInsideMenu = activeEl instanceof HTMLElement && Boolean(activeEl.closest('.context-menu'))
  isOpen.value = false
  nodeId.value = null
  const token = modalToken
  modalToken = null
  if (token !== null) endSession('modal', token)
  if (wasInsideMenu) {
    void nextTick(() => {
      const canvas = document.querySelector('.mindmap-canvas') as HTMLElement | null
      canvas?.focus?.({ preventScroll: true })
    })
  }
}

onUnmounted(() => close())

function handleEdit() {
  const id = nodeId.value
  close()
  if (id) {
    emit('edit', id)
  }
}

function handleAddChild() {
  const id = nodeId.value
  close()
  if (id) {
    emit('add-child', id)
  }
}

function handleAddSibling() {
  const id = nodeId.value
  close()
  if (id) {
    emit('add-sibling', id)
  }
}

function handleAssignType() {
  const id = nodeId.value
  close()
  if (id) {
    emit('assign-type', id)
  }
}

function handleDisplay() {
  const id = nodeId.value
  close()
  if (id) emit('choose-display', id)
}

function handleUntype() {
  const id = nodeId.value
  close()
  if (id) {
    emit('untype', id)
  }
}

function handleAddCode() {
  if (nodeId.value) {
    const child = mapStore.addChild(nodeId.value, defaultCodeText())
    if (child) {
      // 继承本文档最近使用的代码语言（惰性切换）
      child.data = { ...(child.data || {}), code: defaultCodeData(mapStore.document.lastCodeLanguage) }
    }
  }
  close()
}

function handleAddQuery() {
  const id = nodeId.value
  close()
  if (id) emit('insert-query',id)
}

function handleSharedInstances() {
  const id = nodeId.value
  close()
  if (id) emit('shared-instances',id)
}

function handleAddTableView() {
  close()
  emit('insert-view')
}

function handleAddMath() {
  const id = nodeId.value
  close()
  if (id) emit('insert-math', id)
}

function handleToggleMath() {
  const id = nodeId.value
  close()
  if (id) emit('toggle-math', id)
}

function handleEditView() {
  const id = nodeId.value
  close()
  if (id) emit('edit-view', id)
}

function handleOpenDatasets() {
  close()
  emit('open-datasets')
}

function handleBindPointer() {
  const id = nodeId.value
  close()
  if (id) emit('bind-pointer', id)
}

function handleYankShallow() {
  const id = nodeId.value
  close()
  if (id) emit('yank-shallow', id)
}

function handleYankDeepTyped() {
  const id = nodeId.value
  close()
  if (id) emit('yank-deep-typed', id)
}

// ---------- vault 绑定 ----------

const canPasteRef = ref(false)
const lastCopiedRefName = ref('')

function refreshRefClipboardState() {
  const ref = pasteNodeRef()
  canPasteRef.value = ref !== null
  lastCopiedRefName.value = ref?.docName || ''
}

async function handleSplitToFolder() {
  if (nodeId.value) {
    const node = mapStore.findNode(nodeId.value)
    if (node) {
      close()
      try {
        await splitNodeToFolderRpc(node)
      } catch (err) {
        console.error('splitNodeToFolderRpc 失败:', err)
      }
      return
    }
  }
  close()
}

function handleCopyRef() {
  if (nodeId.value) {
    const node = mapStore.findNode(nodeId.value)
    if (node) {
      copyNodeRef(mapStore.document, node)
      const result = addToShelf(mapStore.document.id, node.id, mapStore.document.name, node.text, {
        relPath: getCurrentEditorFilePath(mapStore.document.id),
        pointerId: node.data?.pointerRef?.pointerId,
      })
      const msg = result.created
        ? `已复制节点绑定并放入缓存栏（第 ${shelf.items.length} 项）`
        : result.reused === 'cluster'
          ? `已复制节点绑定；同一 cluster 已在缓存栏（第 ${shelf.activeIndex + 1} 项）`
          : `已复制节点绑定；该节点已在缓存栏（第 ${shelf.activeIndex + 1} 项）`
      window.dispatchEvent(new CustomEvent('onelook:notify', { detail: { message: msg, tone: 'info', type: 'info' } }))
    }
  }
  close()
}

async function handlePasteRef() {
  const targetId = nodeId.value
  close()
  const ref = pasteNodeRef()
  if (!targetId || !ref) return
  const created = await createRefNode(ref, targetId)
  if (!created) return
  const parent = mapStore.findNode(targetId)
  if (!parent) return
  parent.children.push(created.node)
  parent.isExpanded = true
  mapStore.document.updatedAt = Date.now()
}

function handleCopy() {
  if (nodeId.value) {
    mapStore.copyNode(nodeId.value)
  }
  close()
}

function handleCut() {
  if (nodeId.value) {
    const node = mapStore.findNode(nodeId.value)
    if (node && node.parentId) {
      mapStore.copyNode(nodeId.value)
      mapStore.deleteNode(nodeId.value)
    }
  }
  close()
}

function handlePaste() {
  const targetId = nodeId.value || mapStore.document.root.id
  mapStore.pasteNode(targetId)
  close()
}

function handleToggleExpand() {
  if (nodeId.value) {
    mapStore.toggleExpand(nodeId.value)
  }
  close()
}

function handleDelete() {
  if (nodeId.value) {
    mapStore.deleteNode(nodeId.value)
  }
  close()
}

function handleAddSummary() {
  if (nodeId.value && targetNode.value) {
    const childCount = targetNode.value.children.length
    if (childCount > 0) {
      mapStore.setSummary(nodeId.value, '概要', 0, childCount - 1)
    }
  }
  close()
}

function handleRemoveSummary() {
  if (nodeId.value) {
    mapStore.removeSummary(nodeId.value)
  }
  close()
}

defineExpose({ open, close })
</script>

<style scoped>
.context-overlay {
  position: fixed;
  inset: 0;
  z-index: 999;
}

.context-menu {
  position: fixed;
  box-sizing: border-box;
  max-height: calc(100vh - 16px);
  overflow: auto;
  z-index: 1000;
  min-width: 180px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
  padding: 4px;
  animation: slideIn 0.1s ease-out;
}

@keyframes slideIn {
  from {
    opacity: 0;
    transform: scale(0.95);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

.menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 12px;
  border: none;
  background: transparent;
  border-radius: 4px;
  cursor: pointer;
  font-size: 13px;
  color: var(--color-text);
  text-align: left;
  transition: background 0.1s ease;
}

.menu-item:hover {
  background: var(--color-bg-secondary);
}

.menu-item.danger {
  color: #ef4444;
}

.menu-item.danger:hover {
  background: #fef2f2;
}

.menu-item .shortcut {
  margin-left: auto;
  font-size: 11px;
  color: var(--color-text-secondary);
}

.menu-divider {
  height: 1px;
  background: var(--color-border);
  margin: 4px 8px;
}

.menu-item svg.rotated {
  transform: rotate(90deg);
}

.context-menu:focus,
.context-menu:focus-visible {
  outline: none;
}

.context-menu .menu-item:focus-visible {
  background: var(--color-bg-secondary);
}
</style>
