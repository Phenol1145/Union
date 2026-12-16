<template>
  <div class="file-manager">
    <!-- 文件列表按钮 -->
    <button 
      class="file-list-btn"
      :class="{ active: isOpen }"
      @click="togglePanel"
      title="文件名跟随根节点文本"
    >
      <FolderOpen :size="18" />
      <span class="file-name">{{ currentFileName }}</span>
      <ChevronDown :size="14" :class="{ rotated: isOpen }" />
    </button>
    
    <!-- 下拉面板 -->
    <div v-if="isOpen" class="file-panel">
      <div class="panel-header">
        <span>我的导图</span>
        <button class="new-btn" @click="handleNewDocument" title="新建导图">
          <Plus :size="16" />
        </button>
        <button class="new-btn" @click="handleNewFlowDocument" title="新建流程图">
          <GitBranch :size="16" />
        </button>
        <button class="new-btn" @click="showDiagramPicker = true" title="新建 Mermaid (.mmd) 全谱系图谱（23 种图型）">
          <Network :size="16" />
        </button>
      </div>

      <!-- 搜索：默认文件名+内容；name:/content: 前缀限定 -->
      <div class="file-search" @mousedown.stop>
        <Search :size="14" class="file-search-icon" />
        <input
          ref="searchInputRef"
          v-model="searchQuery"
          type="text"
          spellcheck="false"
          autocomplete="off"
          placeholder="搜索文件或节点…  (name: / content:)"
          @keydown="handleSearchKeydown"
        />
        <button v-if="searchQuery" class="file-search-clear" @click="searchQuery = ''" title="清空">×</button>
      </div>
      
      <div class="file-list">
        <div v-if="loading" class="loading">加载中...</div>
        <template v-else-if="searchResults">
          <div v-if="searchResults.groups.length === 0" class="empty">无匹配结果</div>
          <div v-for="group in searchResults.groups" :key="group.doc.id" class="search-group">
            <div
              class="file-item search-doc"
              :class="{ active: isMindMapDocument(group.doc) && group.doc.id === currentDocId }"
              tabindex="0"
              @click="handleSelectDocument(group.doc)"
              @keydown.enter="handleSelectDocument(group.doc)"
            >
              <div class="file-info">
                <span class="file-title">{{ group.doc.name }}</span>
                <span class="file-kind" :class="docKindClass(group.doc)">
                  {{ docKindLabel(group.doc) }}
                </span>
                <span class="file-date">{{ formatDate(group.doc.updatedAt) }}</span>
              </div>
            </div>
            <div
              v-for="hit in group.hits"
              :key="`${group.doc.id}:${hit.nodeId}`"
              class="search-hit"
              tabindex="0"
              @click="openNodeHit(group.doc, hit)"
              @keydown.enter="openNodeHit(group.doc, hit)"
            >
              <span class="search-hit-text">{{ hit.preview }}</span>
            </div>
          </div>
        </template>
        <div v-else-if="documents.length === 0" class="empty">
          暂无保存的导图
        </div>
        <div
          v-else
          v-for="doc in documents"
          :key="doc.id"
          class="file-item"
          :class="{ active: isMindMapDocument(doc) && doc.id === currentDocId }"
          tabindex="0"
          @click="handleSelectDocument(doc)"
          @keydown.enter="handleSelectDocument(doc)"
          @contextmenu.prevent="handleItemContextMenu($event, doc)"
        >
          <div class="file-info">
            <span class="file-title">{{ doc.name }}</span>
            <span class="file-kind" :class="docKindClass(doc)">
              {{ docKindLabel(doc) }}
            </span>
            <span class="file-date">{{ formatDate(doc.updatedAt) }}</span>
          </div>
          <div class="file-actions">
            <button 
              v-if="isFlowDocument(doc)"
              class="action-btn"
              @click.stop="startRename(doc)"
              title="重命名流程图"
            >
              <Edit3 :size="14" />
            </button>
            <button 
              class="action-btn danger"
              @click.stop="handleDeleteDocument(doc.id)"
              title="删除"
            >
              <Trash2 :size="14" />
            </button>
          </div>
        </div>
      </div>
      
      <!-- 导图名称由根节点决定，不再提供独立改名入口 -->
      <div class="name-hint">导图名称跟随根节点文本；编辑根节点即可改名</div>
      
      <div class="panel-footer">
        <button class="save-btn" @click="handleSave">
          <Save :size="16" />
          <span>保存 (Ctrl+S)</span>
        </button>
      </div>
    </div>
    
    <!-- 右键菜单 -->
    <div 
      v-if="showContextMenu" 
      class="context-menu"
      :style="{ left: contextMenuX + 'px', top: contextMenuY + 'px' }"
    >
      <button
        v-if="contextMenuDoc && isFlowDocument(contextMenuDoc)"
        @click="startRenameFromContext"
      >
        <Edit3 :size="14" />
        <span>重命名</span>
      </button>
      <button @click="handleDuplicateDocument">
        <Copy :size="14" />
        <span>复制</span>
      </button>
      <button v-if="contextMenuDoc && isMindMapDocument(contextMenuDoc)" @click="handleExportUmFromContext">
        <Download :size="14" />
        <span>导出为 .um 文件</span>
      </button>
      <div class="menu-divider"></div>
      <button class="danger" @click="handleDeleteFromContext">
        <Trash2 :size="14" />
        <span>删除</span>
      </button>
    </div>
    <div v-if="showContextMenu" class="context-overlay" @click="closeContextMenu"></div>
    
    <!-- 重命名对话框 -->
    <Teleport to="body">
      <div v-if="showRenameDialog" class="rename-overlay" @click.self="cancelRename">
        <div class="rename-dialog">
          <h4>重命名流程图</h4>
          <input 
            ref="renameInputRef"
            v-model="renameValue"
            type="text"
            @keydown.enter="confirmRename"
            @keydown.escape="cancelRename"
          />
          <div class="rename-actions">
            <button class="cancel-btn" @click="cancelRename">取消</button>
            <button class="confirm-btn" @click="confirmRename">确定</button>
          </div>
        </div>
      </div>
      
      <!-- 删除确认对话框 -->
      <div v-if="showDeleteDialog" class="delete-overlay" @click.self="cancelDelete">
        <div class="delete-dialog">
          <div class="delete-icon">
            <Trash2 :size="32" />
          </div>
          <h4>删除导图</h4>
          <p class="delete-message">确定要删除 "<strong>{{ deleteDocName }}</strong>" 吗？此操作无法撤销。</p>
          <div class="delete-actions">
            <button class="dialog-cancel-btn" @click="cancelDelete">取消</button>
            <button
              class="dialog-delete-btn"
              @click="confirmDelete"
              style="padding: 10px 24px; border: none; background: #ef4444; border-radius: 8px; font-size: 14px; font-weight: 500; color: white; cursor: pointer;"
            >删除</button>
          </div>
        </div>
      </div>

      <!-- 新建 Mermaid (.mmd) 全谱系图谱：4 家族 × 23 种图类型分组选择器 -->
      <div v-if="showDiagramPicker" class="diagram-picker-overlay" @click.self="showDiagramPicker = false">
        <div class="diagram-picker-dialog">
          <div class="diagram-picker-header">
            <h4>新建 Mermaid (.mmd)</h4>
            <button class="diagram-picker-close" @click="showDiagramPicker = false">×</button>
          </div>
          <div class="diagram-picker-body">
            <div v-for="group in diagramGroups" :key="group.family.id" class="diagram-picker-family">
              <div class="diagram-picker-family-label">{{ group.family.label }}</div>
              <div class="diagram-picker-family-desc">{{ group.family.description }}</div>
              <div class="diagram-picker-grid">
                <button
                  v-for="spec in group.specs"
                  :key="spec.kind"
                  class="diagram-picker-item"
                  @click="handleCreateDiagram(spec.kind)"
                >
                  <span class="diagram-picker-item-name">{{ spec.displayName }}</span>
                  <span class="diagram-picker-item-kind">{{ spec.kind }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import { FolderOpen, ChevronDown, Plus, Trash2, Save, Edit3, Copy, GitBranch, Search, Download, Network } from 'lucide-vue-next'
import { useMapStore } from '@/stores/mapStore'
import { exportService } from '@/services/export'
import { documentService } from '@/services/db'
import type { AnyDocument, MindMapDocument } from '@/types'
import { isFlowDocument, isMindMapDocument, isMermaidDiagramDocument } from '@/types'
import { createFlowDocument } from '@/stores/flowStore'
import { deriveMindMapName } from '@/utils/documentName'
import { createMermaidDiagramDocument, groupMermaidSpecsByFamily, getMermaidStudioSpec } from '@/types'

const mapStore = useMapStore()

const isOpen = ref(false)

// 全键盘：命令面板切换本面板
function onTogglePanel(e: Event) {
  if ((e as CustomEvent).detail === 'files') {
    isOpen.value = !isOpen.value
    if (isOpen.value) loadDocuments()
  }
}
window.addEventListener('onelook:toggle-panel', onTogglePanel as EventListener)
const loading = ref(false)
const documents = ref<AnyDocument[]>([])
const searchQuery = ref('')
const searchInputRef = ref<HTMLInputElement | null>(null)

interface NodeHit {
  nodeId: string
  preview: string
}

interface SearchGroup {
  doc: AnyDocument
  hits: NodeHit[]
}

// 解析搜索语法：name:xxx / content:xxx；默认两者都搜
const parsedSearch = computed(() => {
  const q = searchQuery.value.trim()
  if (!q) return null
  const nameMatch = /^name:\s*(.*)$/i.exec(q)
  if (nameMatch) return { scope: 'name' as const, term: nameMatch[1].trim() }
  const contentMatch = /^content:\s*(.*)$/i.exec(q)
  if (contentMatch) return { scope: 'content' as const, term: contentMatch[1].trim() }
  return { scope: 'all' as const, term: q }
})

function nodeMatches(doc: AnyDocument, term: string, scope: 'name' | 'content' | 'all'): NodeHit[] {
  if (!term || !isMindMapDocument(doc)) return []
  const hits: NodeHit[] = []
  const walk = (node: { id: string; text: string; children: unknown[] }, isRoot: boolean) => {
    const text = (node.text || '').toLowerCase()
    const termLower = term.toLowerCase()
    const isNameHit = scope !== 'content' && isRoot && doc.name.toLowerCase().includes(termLower)
    const isContentHit = scope !== 'name' && !isRoot && text.includes(termLower)
    if (isNameHit || isContentHit) {
      const preview = (node.text || '').split('\n')[0].slice(0, 60)
      hits.push({ nodeId: node.id, preview })
    }
    for (const child of node.children as Array<{ id: string; text: string; children: unknown[] }>) {
      walk(child, false)
    }
  }
  walk(doc.root, true)
  return hits.slice(0, 5)
}

const searchResults = computed(() => {
  const parsed = parsedSearch.value
  if (!parsed || !parsed.term) return null
  const groups: SearchGroup[] = []
  for (const doc of documents.value) {
    const hits = nodeMatches(doc, parsed.term, parsed.scope)
    if (hits.length > 0) groups.push({ doc, hits })
  }
  return { groups }
})

function handleSearchKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    searchQuery.value = ''
    searchInputRef.value?.blur()
  }
  event.stopPropagation()
}

// 点击命中节点：打开文档并定位到节点
async function openNodeHit(doc: AnyDocument, hit: NodeHit) {
  if (isFlowDocument(doc)) {
    isOpen.value = false
    window.dispatchEvent(new CustomEvent('onelook:open-flow', { detail: JSON.parse(JSON.stringify(doc)) }))
    return
  }
  if (doc.id !== currentDocId.value) {
    await handleSave()
    mapStore.loadDocument(doc as MindMapDocument)
  }
  isOpen.value = false
  window.dispatchEvent(new CustomEvent('onelook:locate-node', { detail: hit.nodeId }))
}

watch(isOpen, (open) => {
  if (open) nextTick(() => searchInputRef.value?.focus())
  else searchQuery.value = ''
})

// 右键菜单状态
const showContextMenu = ref(false)
const contextMenuX = ref(0)
const contextMenuY = ref(0)
const contextMenuDoc = ref<AnyDocument | null>(null)

// 重命名对话框
const showRenameDialog = ref(false)
const renameValue = ref('')
const renameDocId = ref<string | null>(null)
const renameInputRef = ref<HTMLInputElement | null>(null)

// 删除对话框
const showDeleteDialog = ref(false)
const deleteDocId = ref<string | null>(null)
const deleteDocName = ref('')

const currentFileName = computed(() => mapStore.fileName)
const currentDocId = computed(() => mapStore.document.id)

// 加载文档列表
async function loadDocuments() {
  loading.value = true
  try {
    documents.value = await documentService.getAll()
  } finally {
    loading.value = false
  }
}

// 切换面板
function togglePanel() {
  isOpen.value = !isOpen.value
  if (isOpen.value) {
    loadDocuments()
  }
}

// 格式化日期
function formatDate(timestamp: number) {
  const date = new Date(timestamp)
  const now = new Date()
  const diff = now.getTime() - date.getTime()
  
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
  if (diff < 604800000) return `${Math.floor(diff / 86400000)} 天前`
  
  return date.toLocaleDateString('zh-CN')
}

// 新建文档
async function handleNewDocument() {
  // 保存当前文档
  await handleSave()
  // 获取所有文档名称，找到最小可用序号
  const allDocs = await documentService.getAll()
  const existingNames = allDocs.map(d => d.name)
  const newName = mapStore.getNextAvailableName(existingNames)
  // 新建文档
  mapStore.newDocument(newName)
  // 立即保存新文档到数据库
  const newDoc = JSON.parse(JSON.stringify(mapStore.document))
  await documentService.save(newDoc)
  // 刷新列表
  await loadDocuments()
  isOpen.value = false
}

// 选择文档：导图进标签页；流程图/Mermaid 图打开独立视图
async function handleSelectDocument(doc: AnyDocument) {
  if (isFlowDocument(doc)) {
    isOpen.value = false
    window.dispatchEvent(new CustomEvent('onelook:open-flow', { detail: JSON.parse(JSON.stringify(doc)) }))
    return
  }
  if (isMermaidDiagramDocument(doc)) {
    isOpen.value = false
    window.dispatchEvent(new CustomEvent('onelook:open-diagram', { detail: JSON.parse(JSON.stringify(doc)) }))
    return
  }
  if (doc.id === currentDocId.value) {
    isOpen.value = false
    return
  }

  await handleSave()
  mapStore.loadDocument(doc as MindMapDocument)
  isOpen.value = false
}

/** 列表类型徽标：流程图 / Mermaid 图类型名 / 导图 */
function docKindLabel(doc: AnyDocument): string {
  if (isFlowDocument(doc)) return '流程图'
  if (isMermaidDiagramDocument(doc)) return getMermaidStudioSpec(doc.diagramKind)?.displayName ?? '图谱'
  return '导图'
}

function docKindClass(doc: AnyDocument): string {
  if (isFlowDocument(doc)) return 'kind-flow'
  if (isMermaidDiagramDocument(doc)) return 'kind-diagram'
  return 'kind-mind'
}

/** 新建流程图：独立类型文档，不与导图共享节点/绑定 */
async function handleNewFlowDocument() {
  await handleSave()
  const allDocs = await documentService.getAll()
  const used = new Set<number>()
  for (const d of allDocs) {
    const m = d.name.match(/^未命名流程图 (\d+)$/)
    if (m) used.add(parseInt(m[1], 10))
  }
  let n = 1
  while (used.has(n)) n += 1
  const doc = createFlowDocument(`未命名流程图 ${n}`)
  await documentService.save(doc)
  await loadDocuments()
  isOpen.value = false
  window.dispatchEvent(new CustomEvent('onelook:open-flow', { detail: JSON.parse(JSON.stringify(doc)) }))
}

// ---------- 新建 Mermaid (.mmd) 全谱系图谱（23 种图类型 × 4 家族） ----------

const showDiagramPicker = ref(false)
const diagramGroups = groupMermaidSpecsByFamily()

/** 下载纯 Mermaid 图源为 <名称>.mmd（Web/桌面端均以 .mmd 文件形式留存图源） */
function downloadMmdFile(name: string, dsl: string): void {
  const safeName = (name || 'diagram').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'diagram'
  const url = URL.createObjectURL(new Blob([dsl], { type: 'text/plain;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${safeName}.mmd`
  a.click()
  URL.revokeObjectURL(url)
}

/** 创建并立即打开指定类型的 Mermaid 图（名称自动去重：饼图 2、饼图 3…），同时下载 .mmd 图源 */
async function handleCreateDiagram(kind: string): Promise<void> {
  const spec = getMermaidStudioSpec(kind)
  if (!spec) return
  showDiagramPicker.value = false
  await handleSave()
  const allDocs = await documentService.getAll()
  const used = new Set<number>()
  for (const d of allDocs) {
    const m = d.name.match(new RegExp(`^${spec.displayName} (\\d+)$`))
    if (m) used.add(parseInt(m[1], 10))
  }
  let n = 2
  while (used.has(n)) n += 1
  const name = `${spec.displayName} ${n}`
  const doc = createMermaidDiagramDocument(kind, name)
  await documentService.save(JSON.parse(JSON.stringify(doc)))
  downloadMmdFile(name, doc.dsl ?? spec.starterDsl)
  await loadDocuments()
  isOpen.value = false
  window.dispatchEvent(new CustomEvent('onelook:open-diagram', { detail: JSON.parse(JSON.stringify(doc)) }))
}

// 删除文档 - 显示确认对话框
function handleDeleteDocument(docId: string, docName?: string) {
  deleteDocId.value = docId
  deleteDocName.value = docName || documents.value.find(d => d.id === docId)?.name || '未命名导图'
  showDeleteDialog.value = true
}

// 确认删除
async function confirmDelete() {
  if (!deleteDocId.value) return
  
  try {
    const deletingCurrentDoc = deleteDocId.value === currentDocId.value
    const deletingId = deleteDocId.value

    await documentService.delete(deletingId)
    window.dispatchEvent(new CustomEvent('onelook:flow-deleted', { detail: deletingId }))
    await loadDocuments()

    // 如果删除的是当前导图，需要切换
    if (deletingCurrentDoc) {
      const nextMindMap = documents.value.find(d => isMindMapDocument(d)) as MindMapDocument | undefined
      if (nextMindMap) {
        mapStore.loadDocument(JSON.parse(JSON.stringify(nextMindMap)))
      } else {
        // 所有导图都删完了，新建一个
        const newName = mapStore.getNextAvailableName([])
        mapStore.newDocument(newName)
        // 保存新文档
        const newDoc = JSON.parse(JSON.stringify(mapStore.document))
        await documentService.save(newDoc)
        await loadDocuments()
      }
    }
  } finally {
    cancelDelete()
  }
}

// 取消删除
function cancelDelete() {
  showDeleteDialog.value = false
  deleteDocId.value = null
  deleteDocName.value = ''
}

// 手动保存
async function handleSave() {
  const docToSave = JSON.parse(JSON.stringify(mapStore.document))
  await documentService.save(docToSave)
  await loadDocuments()
}

// 右键菜单
function handleItemContextMenu(event: MouseEvent, doc: AnyDocument) {
  showContextMenu.value = true
  contextMenuX.value = event.clientX
  contextMenuY.value = event.clientY
  contextMenuDoc.value = doc
}

function closeContextMenu() {
  showContextMenu.value = false
  contextMenuDoc.value = null
}

// 重命名相关（仅流程图；导图名称由根节点决定）
function startRename(doc: AnyDocument) {
  if (!isFlowDocument(doc)) return
  renameDocId.value = doc.id
  renameValue.value = doc.name
  showRenameDialog.value = true
  closeContextMenu()
  nextTick(() => {
    renameInputRef.value?.focus()
    renameInputRef.value?.select()
  })
}

function startRenameFromContext() {
  if (contextMenuDoc.value) {
    startRename(contextMenuDoc.value)
  }
}

async function confirmRename() {
  if (!renameDocId.value || !renameValue.value.trim()) return

  const doc = (await documentService.get(renameDocId.value)) ?? documents.value.find(d => d.id === renameDocId.value)
  if (doc && isFlowDocument(doc)) {
    // 流程图没有根节点，保留独立命名
    doc.name = renameValue.value.trim()
    doc.updatedAt = Date.now()
    await documentService.save(doc)
    await loadDocuments()
    window.dispatchEvent(new CustomEvent('onelook:flow-renamed', { detail: { id: doc.id, name: doc.name } }))
  }

  cancelRename()
}

function cancelRename() {
  showRenameDialog.value = false
  renameDocId.value = null
  renameValue.value = ''
}

// 复制文档
async function handleDuplicateDocument() {
  if (!contextMenuDoc.value) return
  
  const doc = JSON.parse(JSON.stringify(contextMenuDoc.value))
  doc.id = crypto.randomUUID()
  if (isMindMapDocument(doc)) {
    // 名称由根节点决定：把「副本」写进根节点第一行，保留其余内容
    const lines = doc.root.text.split('\n')
    const titleIndex = lines.findIndex(line => line.trim().length > 0)
    if (titleIndex >= 0) {
      lines[titleIndex] = `${lines[titleIndex].trim()} (副本)`
    } else {
      lines.push('未命名导图 (副本)')
    }
    doc.root.text = lines.join('\n')
    doc.name = deriveMindMapName(doc.root.text)
  } else {
    doc.name = doc.name + ' (副本)'
  }
  doc.createdAt = Date.now()
  doc.updatedAt = Date.now()
  
  await documentService.save(doc)
  await loadDocuments()
  closeContextMenu()
}

function handleExportUmFromContext() {
  if (!contextMenuDoc.value || !isMindMapDocument(contextMenuDoc.value)) return
  exportService.exportUm(contextMenuDoc.value as MindMapDocument)
  closeContextMenu()
}

function handleDeleteFromContext() {
  if (contextMenuDoc.value) {
    handleDeleteDocument(contextMenuDoc.value.id)
  }
  closeContextMenu()
}

// 全局快捷键 Ctrl+S
function handleKeyDown(event: KeyboardEvent) {
  if (event.ctrlKey && event.key === 's') {
    event.preventDefault()
    handleSave()
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeyDown)
})
</script>

<style scoped>
.file-manager {
  position: relative;
}

.file-list-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.15s ease;
  color: var(--color-text);
  font-size: 14px;
}

.file-list-btn:hover {
  border-color: var(--color-primary);
}

.file-list-btn.active {
  border-color: var(--color-primary);
  background: rgba(59, 130, 246, 0.05);
}

.file-list-btn .file-name {
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-list-btn svg.rotated {
  transform: rotate(180deg);
}

.file-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--color-border);
}

.file-search-icon {
  flex: none;
  color: var(--color-text-secondary);
}

.file-search input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--color-text);
  font-size: 13px;
  outline: none;
  padding: 2px 0;
}

.file-search input::placeholder {
  color: var(--color-text-secondary);
  font-size: 12px;
}

.file-search-clear {
  flex: none;
  border: none;
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
}

.file-search-clear:hover {
  color: var(--color-text);
}

.search-group {
  border-bottom: 1px solid var(--color-border);
}

.search-group:last-child {
  border-bottom: none;
}

.search-doc {
  border-bottom: none;
}

.search-hit {
  padding: 4px 16px 6px 32px;
  font-size: 12px;
  color: var(--color-text-secondary);
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.search-hit:hover {
  background: var(--color-bg-secondary);
  color: var(--color-text);
}

.search-hit-text {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
}

.file-panel {
  position: absolute;
  top: 100%;
  left: 0;
  margin-top: 4px;
  width: 280px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  box-shadow: var(--shadow-soft);
  z-index: 100;
  overflow: hidden;
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--color-border);
  font-weight: 500;
  font-size: 14px;
}

.new-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  background: var(--color-primary);
  border-radius: 6px;
  color: white;
  cursor: pointer;
  transition: all 0.15s ease;
}

.new-btn:hover {
  background: var(--color-primary-hover);
}

.file-list {
  max-height: 240px;
  overflow-y: auto;
}

.loading,
.empty {
  padding: 24px;
  text-align: center;
  color: var(--color-text-secondary);
  font-size: 13px;
}

.file-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  cursor: pointer;
  transition: background 0.1s ease;
}

.file-item:hover {
  background: var(--color-bg-secondary);
}

.file-item.active {
  background: rgba(59, 130, 246, 0.1);
}

.file-info {
  flex: 1;
  min-width: 0;
}

.file-title {
  display: block;
  font-size: 14px;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-date {
  display: block;
  font-size: 11px;
  color: var(--color-text-secondary);
  margin-top: 2px;
}

.delete-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: none;
  background: transparent;
  border-radius: 4px;
  color: var(--color-text-secondary);
  cursor: pointer;
  opacity: 0;
  transition: all 0.15s ease;
}

.file-item:hover .delete-btn {
  opacity: 1;
}

.delete-btn:hover {
  background: #fee2e2;
  color: #ef4444;
}

.panel-footer {
  padding: 12px 16px;
  border-top: 1px solid var(--color-border);
}

.save-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  padding: 10px;
  border: none;
  background: var(--color-primary);
  border-radius: 8px;
  color: white;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.15s ease;
}

.save-btn:hover {
  background: var(--color-primary-hover);
}

/* 文件操作按钮 */
.file-actions {
  display: flex;
  gap: 4px;
  opacity: 0;
  transition: opacity 0.15s ease;
}

.file-item:hover .file-actions {
  opacity: 1;
}

.action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: none;
  background: transparent;
  border-radius: 4px;
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: all 0.15s ease;
}

.action-btn:hover {
  background: var(--color-bg-secondary);
  color: var(--color-text);
}

.action-btn.danger:hover {
  background: #fee2e2;
  color: #ef4444;
}

/* 名称说明：导图名称由根节点决定 */
.name-hint {
  padding: 10px 16px;
  border-top: 1px solid var(--color-border);
  font-size: 11px;
  line-height: 1.6;
  color: var(--color-text-secondary);
}

/* 右键菜单 */
.context-overlay {
  position: fixed;
  inset: 0;
  z-index: 199;
}

.context-menu {
  position: fixed;
  z-index: 200;
  min-width: 140px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
  padding: 4px;
}

.context-menu button {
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
}

.context-menu button:hover {
  background: var(--color-bg-secondary);
}

.context-menu button.danger {
  color: #ef4444;
}

.context-menu button.danger:hover {
  background: #fef2f2;
}

.menu-divider {
  height: 1px;
  background: var(--color-border);
  margin: 4px 8px;
}

/* 重命名对话框 */
.rename-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.rename-dialog {
  width: 320px;
  background: var(--color-bg);
  border-radius: 12px;
  padding: 20px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.3);
}

.rename-dialog h4 {
  margin: 0 0 16px 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--color-text);
}

.rename-dialog input {
  width: 100%;
  padding: 10px 14px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  font-size: 14px;
  color: var(--color-text);
  background: var(--color-bg);
}

.rename-dialog input:focus {
  outline: none;
  border-color: var(--color-primary);
}

.rename-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}

.cancel-btn,
.confirm-btn {
  padding: 8px 16px;
  border-radius: 6px;
  font-size: 14px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.cancel-btn {
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  color: var(--color-text);
}

.cancel-btn:hover {
  background: var(--color-bg-secondary);
}

.confirm-btn {
  border: none;
  background: var(--color-primary);
  color: white;
}

.confirm-btn:hover {
  background: var(--color-primary-hover);
}

/* 删除确认对话框 */
.delete-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  animation: fadeIn 0.15s ease;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.delete-dialog {
  width: 360px;
  background: var(--color-bg);
  border-radius: 16px;
  padding: 28px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.3);
  text-align: center;
  animation: scaleIn 0.2s ease;
}

@keyframes scaleIn {
  from { transform: scale(0.9); opacity: 0; }
  to { transform: scale(1); opacity: 1; }
}

.delete-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  margin: 0 auto 16px;
  background: #fef2f2;
  border-radius: 50%;
  color: #ef4444;
}

.delete-dialog h4 {
  margin: 0 0 12px 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--color-text);
}

.delete-message {
  margin: 0 0 24px 0;
  font-size: 14px;
  color: var(--color-text-secondary);
  line-height: 1.5;
}

.delete-message strong {
  color: var(--color-text);
}

.delete-actions {
  display: flex;
  justify-content: center;
  gap: 12px;
}

.delete-actions .cancel-btn,
.dialog-cancel-btn {
  padding: 10px 24px;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  border-radius: 8px;
  font-size: 14px;
  font-weight: 500;
  color: var(--color-text);
  cursor: pointer;
}

.dialog-delete-btn:hover {
  background: #dc2626 !important;
}

.file-kind {
  flex: none;
  font-size: 10px;
  padding: 0 6px;
  border-radius: 8px;
  line-height: 16px;
}

.file-kind.kind-mind {
  background: color-mix(in srgb, var(--color-primary) 12%, transparent);
  color: var(--color-primary);
}

.file-kind.kind-flow {
  background: color-mix(in srgb, #d97706 14%, transparent);
  color: #b45309;
}

.file-kind.kind-diagram {
  background: color-mix(in srgb, #8b5cf6 14%, transparent);
  color: #7c3aed;
}

/* ---------- 新建全谱系图谱选择器 ---------- */

.diagram-picker-overlay {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.42);
}

.diagram-picker-dialog {
  width: min(640px, calc(100vw - 48px));
  max-height: min(72vh, 640px);
  display: flex;
  flex-direction: column;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.25);
  overflow: hidden;
}

.diagram-picker-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--color-border);
}

.diagram-picker-header h4 {
  margin: 0;
  font-size: 14px;
  color: var(--color-text);
}

.diagram-picker-close {
  border: none;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  padding: 2px 6px;
}

.diagram-picker-close:hover {
  color: var(--color-text);
}

.diagram-picker-body {
  flex: 1;
  overflow-y: auto;
  padding: 12px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.diagram-picker-family-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text);
}

.diagram-picker-family-desc {
  font-size: 10px;
  color: var(--color-text-secondary);
  margin: 2px 0 8px;
}

.diagram-picker-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 8px;
}

.diagram-picker-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg-secondary);
  cursor: pointer;
  text-align: left;
}

.diagram-picker-item:hover {
  border-color: var(--color-primary);
}

.diagram-picker-item-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text);
}

.diagram-picker-item-kind {
  font-size: 10px;
  color: var(--color-text-secondary);
  font-family: 'SF Mono', Menlo, monospace;
}
</style>
