<template>
  <!-- Unimap 数据集标签页：全屏数据集编辑器（列表 + 面板），无导图 UI -->
  <div v-if="isVscodeDataset" class="dataset-tab-root">
    <DatasetHubDialog
      embedded
      :initial-category="vscodeBootDataset?.kind"
      :initial-id="vscodeBootDataset?.id"
    />
  </div>

  <div
    v-else
    class="app-container"
    :class="{
      'zen-active': mapStore.zenMode,
      'zen-lite': isZenLite,
      'zen-deep': isZenDeep
    }"
  >
    
    <!-- 标签栏与顶栏仅在独立浏览器/桌面模式下展示；VSCode 宿主内全部收敛到侧边栏，Webview 只用于纯净编辑 -->
    <div class="tab-bar" v-if="!isVscodeHost">
      <TabBar />
    </div>
    
    <header class="toolbar" v-if="!isVscodeHost">
      <div class="toolbar-left">
        <div class="logo" v-if="!isZenLite">
          <img src="/logo.svg" alt="Logo" width="28" height="28" class="logo-img" />
          <span class="logo-text">Unimap</span>
        </div>
        <div class="divider" v-if="!isZenLite"></div>
        <FileManager v-if="!isZenLite && !isVscodeEditor" />
      </div>
      
      <div class="toolbar-center" v-if="!isVscodeHost">
        <template v-if="!isZenLite">
        <button class="tool-btn" :class="{ disabled: !mapStore.canUndo }" title="撤销 (Ctrl+Z)" @click="handleUndo" :disabled="!mapStore.canUndo">
          <Undo2 :size="18" />
        </button>
        <button class="tool-btn" :class="{ disabled: !mapStore.canRedo }" title="重做 (Ctrl+Y)" @click="handleRedo" :disabled="!mapStore.canRedo">
          <Redo2 :size="18" />
        </button>
        <div class="divider"></div>
        <button class="tool-btn" title="添加子节点 (Tab)" @click="handleAddChild">
          <Plus :size="18" />
        </button>
        <button class="tool-btn" title="添加同级节点 (Enter)" @click="handleAddSibling">
          <CornerDownRight :size="18" />
        </button>
        <button class="tool-btn" title="赋予节点类型…" @click="handleAssignNodeType">
          <Tag :size="18" />
        </button>
        <button class="tool-btn" title="删除节点 (Delete)" @click="handleDelete">
          <Trash2 :size="18" />
        </button>
        <div class="divider"></div>
        </template>
        <button class="tool-btn" title="缩小" @click="handleZoomOut">
          <ZoomOut :size="18" />
        </button>
        <span class="zoom-level">{{ mapStore.zoom }}%</span>
        <button class="tool-btn" title="放大" @click="handleZoomIn">
          <ZoomIn :size="18" />
        </button>
        <button class="tool-btn" title="重置缩放" @click="handleZoomReset">
          <Maximize2 :size="18" />
        </button>
      </div>

      <div class="toolbar-right" v-if="!isVscodeHost">
        <template v-if="!isZenLite">
        <button class="tool-btn" title="新建文档" @click="handleNewDocument">
          <FilePlus :size="18" />
        </button>
        <button class="tool-btn" title="导入" @click="handleImport">
          <Upload :size="18" />
        </button>
        <div class="export-menu">
          <button class="tool-btn" title="导出" @click="showExportMenu = !showExportMenu">
            <Download :size="18" />
          </button>
          <div v-if="showExportMenu" class="dropdown-menu">
            <div class="menu-section-title">Unimap 格式</div>
            <button @click="handleExportUm">导出 Unimap (.um)</button>
            <div class="menu-section-title">通用格式</div>
            <button @click="handleExportJSON">导出 JSON</button>
            <button @click="handleExportMarkdown">导出 Markdown</button>
            <div class="menu-section-title">图片格式</div>
            <button @click="handleExportPNG">导出 PNG</button>
            <button @click="handleExportSVG">导出 SVG</button>
            <div class="menu-section-title">第三方格式</div>
            <button @click="handleExportXMind">导出 XMind (.xmind)</button>
            <button @click="handleExportFreeMind">导出 FreeMind (.mm)</button>
            <button @click="handleExportOPML">导出 OPML (.opml)</button>
            <div class="menu-section-title">Bake to Product</div>
            <button @click="handleBakeProduct('markdown')">Bake to Product (Markdown)</button>
            <button @click="handleBakeProduct('mermaid')">Bake to Product (Mermaid)</button>
            <button @click="handleBakeProduct('html')">Bake to Product (HTML)</button>
            <button @click="handleBakeProduct('json')">Bake to Product (JSON)</button>
          </div>
        </div>
        </template>
        <div class="divider" v-if="!isZenLite"></div>
        <button class="tool-btn" title="搜索 (Ctrl+F)" @click="openSearch">
          <Search :size="18" />
        </button>
        <button class="tool-btn" title="全屏" @click="toggleFullscreen">
          <Maximize :size="18" />
        </button>
        <button
          class="tool-btn"
          :class="{ active: mapStore.zenMode }"
          title="禅模式 (Esc 退出)"
          aria-label="禅模式开关"
          @click="handleToggleZenMode"
        >
          <Eye :size="18" />
        </button>
        <button
          v-if="mapStore.zenMode"
          class="tool-btn"
          :title="`切换禅模式层级（当前：${zenLevelLabel}）`"
          aria-label="切换禅模式层级"
          @click="cycleZenLevel"
        >
          <Layers :size="18" />
        </button>
        <button
          v-if="mapStore.zenMode"
          class="tool-btn"
          :title="`切换聚焦模式（当前：${zenFocusModeLabel}）`"
          aria-label="切换聚焦模式"
          @click="cycleZenFocusMode"
        >
          <GitBranch :size="18" />
        </button>
        <button v-if="!isZenLite" class="tool-btn pitch-btn" title="演说模式" @click="showPitchMode = true">
          <Presentation :size="18" />
        </button>
        <div class="divider" v-if="!isZenLite"></div>
        <button 
          v-if="!isZenLite"
          class="tool-btn" 
          :class="{ active: showOutlinePanel }"
          title="大纲面板"
          @click="showOutlinePanel = !showOutlinePanel"
        >
          <List :size="18" />
        </button>
        <button 
          v-if="!isZenLite"
          class="tool-btn" 
          :class="{ active: showSidePanel }"
          title="属性面板"
          @click="showSidePanel = !showSidePanel"
        >
          <PanelRight :size="18" />
        </button>
        <div v-if="!isZenLite" class="settings-menu">
          <button 
            class="tool-btn" 
            :class="{ active: showSettingsMenu }"
            title="设置"
            @click="showSettingsMenu = !showSettingsMenu"
          >
            <Settings :size="18" />
          </button>
          <SettingsDropdown 
            :is-open="showSettingsMenu"
            @close="showSettingsMenu = false"
          />
        </div>
      </div>
    </header>
    
    
    <section v-if="isVscodeHost && (bootError || editorChange || saveFailed)" class="file-notice"
      data-testid="file-notice" role="alert" @keydown.stop>
      <template v-if="bootError">
        <span>未能打开原文件。为保护原件，已暂停编辑。请检查文件与连接后重新打开。</span>
      </template>
      <template v-else-if="editorChange === 'reading'">正在读取外部更改…</template>
      <template v-else-if="editorChange">
        <span>{{ changeMessage[editorChange] }}。已保留当前内容，自动保存已暂停。</span>
        <div v-if="confirmChoice" class="file-actions">
          <strong>{{ confirmChoice === 'overwrite' ? '确定用当前内容覆盖原文件？' : '确定放弃当前内容并重载？' }}</strong>
          <button @click="confirmChoice = null">取消</button>
          <button :disabled="resolving" @click="resolveVersion(confirmChoice)">确认</button>
        </div>
        <div v-else class="file-actions">
          <button class="primary" :disabled="resolving" @click="resolveVersion('copy')">另存副本并重载</button>
          <button :disabled="resolving" @click="confirmChoice = 'reload'">放弃草稿并重载</button>
          <button :disabled="resolving" @click="confirmChoice = 'overwrite'">覆盖原文件</button>
        </div>
      </template>
      <template v-else>
        <span>保存失败，当前更改仍在画布中。请检查连接或写入权限。</span>
        <button class="primary" @click="handleSaveNowEvent">重试保存</button>
      </template>
    </section>
    <div v-if="isVscodeHost && initialLoadDone && !editorChange && !saveFailed && !bootError && !flowDoc && !diagramDoc"
      class="file-status" role="status" data-testid="file-status">
      {{ saving ? '保存中…' : activeDocDirty ? '有未保存的更改' : '已保存' }}
    </div>

    <main class="editor-area" :inert="bootError || (isVscodeHost && !initialLoadDone && !panelOffline)">
      <div v-if="!isDesktopStandalone() && !editorChange && !saveFailed && !bootError" class="views-toggle" @keydown.stop>
        <button v-if="formsEnabled && !isVscodeHost" data-testid="forms-open"
          :aria-expanded="drawer === 'forms'" @click="drawer = drawer === 'forms' ? null : 'forms'">
          <ArrowLeftRight :size="15" />双向工作流
        </button>
        <button data-testid="union-views-open" :aria-expanded="drawer === 'views'"
          @click="drawer = drawer === 'views' ? null : 'views'">
          {{ drawer === 'views' ? '收起视图' : '独立视图' }}
        </button>
      </div>
      <aside v-if="drawer" :key="drawer" class="views-drawer" :class="{ wide: drawer === 'forms' }"
        @keydown.esc="drawer = null" @keydown.stop>
        <UnionViewsPanel v-if="drawer === 'views'" />
        <FormsPanel v-else-if="formsEnabled && !isVscodeHost" />
      </aside>
      <section v-if="panelOffline" class="offline-panel" role="status" data-testid="panel-offline">
        <strong>未连接到 UniEngine，导图编辑已暂停。</strong>
        <p>仍可使用「独立视图」预览示例。恢复连接后，请重新打开面板。</p>
      </section>
      <NodeShelf v-if="!isVscodeHost && !(mapStore.zenMode && mapStore.zenLevel === 'deep')" />
      
      <OutlinePanel
        v-if="!panelOffline && showOutlinePanel && !(mapStore.zenMode && mapStore.zenLevel === 'deep')"
        @close="showOutlinePanel = false"
      />
      
      <div v-if="!panelOffline" class="canvas-container">
        <MindMapCanvas @text-draft="nodeDraft = $event" />
      </div>
      
      
      <NodeProperties 
        v-if="!panelOffline && showSidePanel && !(mapStore.zenMode && mapStore.zenLevel === 'deep')"
        :node="selectedNode"
        @close="showSidePanel = false"
      />
    </main>
    
    
    <!-- VSCode 宿主下隐藏：全局序列键已由 Unikeys 承担，画布内状态提示不再需要 -->
    <footer class="status-bar" v-if="!isVscodeHost">
      <span class="status-mode" :class="`mode-${keyboardStatus.mode}`">-- {{ modeLabel }} --</span>
      <span v-if="keyboardStatus.pendingKeys.length" class="status-pending">
        <span class="status-pending-keys">{{ formatSequence(keyboardStatus.pendingKeys) }} ›</span>
        <span v-for="h in keyboardStatus.hints" :key="h.key" class="status-hint">
          <kbd>{{ h.key }}</kbd>{{ h.label }}
        </span>
      </span>
      <span
        v-else-if="keyboardStatus.mode === 'layout' && keyboardStatus.treeSelection"
        class="status-tree-selection"
      >
        树选择「{{ keyboardStatus.treeSelection.rootText }}」{{ keyboardStatus.treeSelection.count }} 节点
        · [ ] 切槽 · p 子级 · P 同级 · r 替换 · u 解绑 · x 释放 · Esc 取消
      </span>
      <span v-else-if="keyboardStatus.mode === 'observe'" class="status-static-hints">
        f 聚焦 · : 命令（新建/设置）· 方向键 平移 · +/− 缩放
      </span>
      <span v-else-if="keyboardStatus.mode === 'layout'" class="status-static-hints">
        hjkl 移动 · ⇥/⏎ 子级/同级 · t/c/g 表格/代码/图视图 · y 浅绑定 · Y 深度绑定 · d 剪切 · u 解绑 · space 编辑 · m 菜单 · Esc 观察
        <span v-if="shelf.items.length" class="status-shelf-hints">
          · 缓存 {{ shelf.activeIndex + 1 }}/{{ shelf.items.length }} · [ ] 切换 · p 子级 · P 同级 · r 替换 · x 释放 · X 清空
        </span>
      </span>
      <span v-else class="status-static-hints">
        Enter 提交 · Shift+Enter 换行 · ⌘/Ctrl+Enter / Shift+Enter 代码块保存 · ⌘/Ctrl+S 保存 · Esc 取消
      </span>
      <span v-if="keyboardStatus.message" class="status-message">{{ keyboardStatus.message }}</span>
      <span class="status-flex"></span>
      <span class="status-item">节点数: {{ mapStore.nodeCount }}</span>
      <span class="status-item">布局: {{ layoutLabel }}</span>
      <span class="status-item">
        <button class="status-btn" @click="showShortcutsHelp?.open()" title="快捷键帮助">
          <Keyboard :size="14" />
        </button>
      </span>
    </footer>
    <FlowCanvas
      v-if="flowDoc"
      :key="flowDoc.id + flowLoad"
      :document="flowDoc"
      @update:document="handleFlowDocumentUpdate"
      @close="closeFlowView"
    />
    <MermaidDiagramCanvas
      v-if="diagramDoc"
      ref="diagramCanvasRef"
      :key="diagramDoc.id"
      :document="diagramDoc"
      @update:document="handleDiagramDocumentUpdate"
      @close="closeDiagramView"
    />

    <Transition name="zen-float">
      <div v-if="mapStore.zenMode" class="zen-floating-controls">
        <span class="zen-badge">禅 · {{ zenLevelLabel }} · {{ zenFocusModeLabel }}</span>
        <button class="zen-action-btn" @click="cycleZenLevel">层级</button>
        <button class="zen-action-btn" @click="cycleZenFocusMode">聚焦</button>
        <button class="zen-action-btn" @click="openSearch">搜索</button>
        <button class="zen-action-btn" @click="handleZoomReset">归中</button>
        <button class="zen-action-btn zen-exit-btn" @click="exitZenMode">退出</button>
      </div>
    </Transition>
    
    
    <SearchDialog ref="searchDialogRef" />
    
    
    <CommandPalette ref="commandPaletteRef" @new-document="handleNewDocument" />
    
    
    <ShortcutsHelp ref="showShortcutsHelp" />
    
    
    <Transition name="toast">
      <div v-if="showToast" class="toast" :class="toastType">
        {{ toastMessage }}
      </div>
    </Transition>
    
    
    <div v-if="isExporting" class="loading-overlay">
      <div class="loading-spinner"></div>
      <span>正在导出...</span>
    </div>
    
    
    <PitchMode :is-active="showPitchMode" @exit="showPitchMode = false" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { 
  Undo2, 
  Redo2, 
  Plus, 
  CornerDownRight, 
  ZoomIn, 
  ZoomOut, 
  Maximize2,
  Maximize,
  Search,
  Settings,
  Tag,
  Trash2,
  FilePlus,
  Download,
  Upload,
  PanelRight,
  Keyboard,
  List,
  Presentation,
  Eye,
  Layers,
  GitBranch,
  ArrowLeftRight
} from 'lucide-vue-next'
import { useMapStore } from '@/stores/mapStore'
import { keyboardStatus, formatSequence } from '@/services/keymap'
import { unikeysState } from '@/services/unikeys'

const modeLabel = computed(() => {
  const mode = keyboardStatus.mode
  if (mode === 'editing') return '编辑'
  if (mode === 'layout') return '布局'
  if (mode === 'observe') return '观察'
  // 自定义 unikeys 模式：显示 label（缺省用 id）
  const def = unikeysState.modes.find(m => m.id === mode)
  return def?.label ?? def?.id ?? '观察'
})
import { exportService, importService } from '@/services/export'
import { bakeDocumentToProduct } from '@/services/polymorphicViews'
import type { ProductBakeFormat } from '@/services/gatewayVol'
import MindMapCanvas from '@/components/editor/MindMapCanvas.vue'
import UnionViewsPanel from '@/components/UnionViewsPanel.vue'
import FormsPanel from '@/components/FormsPanel.vue'
import NodeProperties from '@/components/editor/NodeProperties.vue'
import SearchDialog from '@/components/editor/SearchDialog.vue'
import SettingsDropdown from '@/components/editor/SettingsDropdown.vue'
import FileManager from '@/components/editor/FileManager.vue'
import NodeShelf from '@/components/editor/NodeShelf.vue'
import FlowCanvas from '@/components/flow/FlowCanvas.vue'
import MermaidDiagramCanvas from '@/components/diagram/MermaidDiagramCanvas.vue'
import { createFlowDocument, useFlowStore } from '@/stores/flowStore'
import { dirtyTracker, documentService, editorSaves } from '@/services/db'
import { documentKey } from '@/services/dirtyTracker'
import {
  editSession,
  beginSession,
  endSession,
  isImeComposing,
  isDomTextInput,
  isExternalActionAllowedDuringTextEdit,
} from '@/services/editSession'
import {
  vscodeVol,
  vscodeBootDocument,
  vscodeHostMode,
  vscodeBootDataset,
  pushUiState,
  reloadEditorDocument,
  notifyEditorRenamed,
  acknowledgeFlush,
  publishCanvasDraft,
  replyToImport,
  editorChange,
  editorRevision,
  writeConflictCopy,
  isDesktopStandalone,
  isVsCodeEnv,
  initialLoadDone,
} from '@/services/vscodeVol'
import { useDatasetStore } from '@/stores/datasetStore'
import { vscodeHostSettings, vscodeThemeOverride, applyThemeAttribute } from '@/services/vscodeSettings'
import type { AnyDocument, FlowDocument, MermaidDiagramDocument, ThemeType, LayoutType, ConnectionStyle } from '@/types'
import { isMindMapDocument, isMermaidDiagramDocument } from '@/types'
import {
  toggleShelf,
  setActive as setShelfActive,
  shelf,
  pinnedShelfState,
  refreshPinnedShelfItems,
  hydrateCurrentShelfFromServer,
  pinShelfItemToUnidit,
  unpinFromUniditShelf,
  activateExternalShelfItem,
} from '@/services/shelf'
import { gatewayConnected, subscribeGatewayEvents } from '@/services/gatewayVol'
import { isUniditRpcAvailable } from '@/services/uniditBindings'
import CommandPalette from '@/components/editor/CommandPalette.vue'
import ShortcutsHelp from '@/components/editor/ShortcutsHelp.vue'
import OutlinePanel from '@/components/editor/OutlinePanel.vue'
import TabBar from '@/components/editor/TabBar.vue'
import PitchMode from '@/components/editor/PitchMode.vue'
import DatasetHubDialog from '@/components/editor/DatasetHubDialog.vue'

const mapStore = useMapStore()
const flowStore = useFlowStore()

const searchDialogRef = ref<InstanceType<typeof SearchDialog> | null>(null)
const commandPaletteRef = ref<InstanceType<typeof CommandPalette> | null>(null)
const showShortcutsHelp = ref<InstanceType<typeof ShortcutsHelp> | null>(null)
const diagramCanvasRef = ref<InstanceType<typeof MermaidDiagramCanvas> | null>(null)

const showExportMenu = ref(false)
const showSidePanel = ref(false)

// 流程图 / Mermaid 多图是独立视图（独立文档类型），不进入导图标签页
const flowLoad = ref(0)
const flowDoc = ref<FlowDocument | null>(null)
const diagramDoc = ref<MermaidDiagramDocument | null>(null)

function handleFlowDocumentUpdate(updated: FlowDocument) {
  if (flowDoc.value && updated.id === flowDoc.value.id) {
    flowDoc.value = updated
  }
}

function handleDiagramDocumentUpdate(updated: MermaidDiagramDocument) {
  if (diagramDoc.value && updated.id === diagramDoc.value.id) {
    diagramDoc.value = updated
  }
}

function openFlowView(doc: FlowDocument) {
  flowLoad.value++
  flowDoc.value = doc
  diagramDoc.value = null
}

function openDiagramView(doc: MermaidDiagramDocument) {
  diagramDoc.value = doc
  flowDoc.value = null
}

/** 按文档类型路由装载（mindmap → mapStore；flowchart → FlowCanvas；diagram → MermaidDiagramCanvas） */
function loadAnyDocument(doc: AnyDocument): void {
  if (editSession.isAnyEditing) editSession.cancelSession()
  if (isMindMapDocument(doc)) {
    mapStore.loadDocument(doc)
    flowDoc.value = null
    diagramDoc.value = null
  } else if (isMermaidDiagramDocument(doc)) {
    openDiagramView(doc)
  } else {
    openFlowView(doc as FlowDocument)
  }
}

function closeFlowView() {
  flowDoc.value = null
}

function closeDiagramView() {
  diagramDoc.value = null
}

async function createAndOpenFlow() {
  const all = await documentService.getAll()
  const used = new Set<number>()
  for (const d of all) {
    const m = d.name.match(/^未命名流程图 (\d+)$/)
    if (m) used.add(parseInt(m[1], 10))
  }
  let n = 1
  while (used.has(n)) n += 1
  const doc = createFlowDocument(`未命名流程图 ${n}`)
  await documentService.save(doc)
  openFlowView(doc)
}
const showSettingsMenu = ref(false)
const showOutlinePanel = ref(false)
const showPitchMode = ref(false)

let exportMenuModalToken: number | null = null
let settingsMenuModalToken: number | null = null
let pitchModeModalToken: number | null = null

watch(showExportMenu, (open) => {
  if (open) {
    exportMenuModalToken = beginSession(
      { kind: 'modal', targetId: 'export-menu', source: 'App' },
      { cancel: () => { showExportMenu.value = false } },
    )
  } else if (exportMenuModalToken !== null) {
    const token = exportMenuModalToken
    exportMenuModalToken = null
    endSession('modal', token)
  }
})

watch(showSettingsMenu, (open) => {
  if (open) {
    settingsMenuModalToken = beginSession(
      { kind: 'modal', targetId: 'settings-menu', source: 'App' },
      { cancel: () => { showSettingsMenu.value = false } },
    )
  } else if (settingsMenuModalToken !== null) {
    const token = settingsMenuModalToken
    settingsMenuModalToken = null
    endSession('modal', token)
  }
})

watch(showPitchMode, (open) => {
  if (open) {
    pitchModeModalToken = beginSession(
      { kind: 'modal', targetId: 'pitch-mode', source: 'App' },
      { cancel: () => { showPitchMode.value = false } },
    )
  } else if (pitchModeModalToken !== null) {
    const token = pitchModeModalToken
    pitchModeModalToken = null
    endSession('modal', token)
  }
})

const toastMessage = ref('')
const toastType = ref<'success' | 'error' | 'info'>('info')
const showToast = ref(false)
const isExporting = ref(false)
let toastTimer: ReturnType<typeof setTimeout> | null = null

function showNotification(message: string, type: 'success' | 'error' | 'info' = 'info') {
  if (toastTimer) clearTimeout(toastTimer)
  toastMessage.value = message
  toastType.value = type
  showToast.value = true
  toastTimer = setTimeout(() => showToast.value = false, 3000)
}

const layoutLabels: Record<string, string> = {
  mind: '思维导图',
  tree: '树形',
  fishbone: '鱼骨图',
  org: '组织架构'
}
const layoutLabel = computed(() => layoutLabels[mapStore.document.layout] || 'Mind Map')

const selectedNode = computed(() => {
  if (mapStore.focusedId) {
    return mapStore.findNode(mapStore.focusedId)
  }
  return null
})

const isZenLite = computed(() => mapStore.zenMode && mapStore.zenLevel === 'lite')
const isZenDeep = computed(() => mapStore.zenMode && mapStore.zenLevel === 'deep')

// VSCode 自定义编辑器模式：单文档，隐藏文件管理器/标签栏，保存写回被打开的文件
const isVscodeEditor = computed(() => vscodeHostMode.value === 'editor')

// Unimap 数据集标签页模式：全屏数据集编辑器（unimap-dataset:/ 虚拟文档）
const isVscodeDataset = computed(() => vscodeHostMode.value === 'dataset')

// VSCode（Unimap）宿主里品牌名显示 Unimap
const isVscodeHost = computed(() => isVsCodeEnv() || vscodeHostMode.value !== 'standalone')
const bootError = ref(false)
const panelOffline = ref(false)
const drawer = ref<'forms' | 'views' | null>(null)
const formsEnabled = !!document.querySelector('meta[name="union-workflow"][content="pilot"]')

// 响应式文档载入管道：确保哪怕宿主异步返回极慢，一旦拿到文档立刻准确渲染并释放自动保存门锁
watch(
  vscodeBootDocument,
  (newDoc) => {
    if (!newDoc) return
    loadAnyDocument(newDoc)
    if (!editorChange.value) dirtyTracker.markSaved(newDoc)
    initialLoadDone.value = true
  },
  { immediate: true }
)

async function bootstrapVscodeHost() {
  try {
    if (!await vscodeVol.probe()) {
      // Only a confirmed panel can preview samples offline. Keep the document save gate closed.
      panelOffline.value = vscodeHostMode.value === 'panel'
      bootError.value = isVsCodeEnv() && !panelOffline.value
      return
    }
    const settings = vscodeHostSettings.value
    // VSCode 颜色主题跟随（auto）：立即应用一次；后续变化经 vscodeThemeOverride watch 生效
    if (vscodeThemeOverride.value) applyThemeAttribute(mapStore.theme)
    // panel 模式：启动文档即新建默认文档，应用 VSCode 配置默认值；
    // editor/dataset 模式不覆盖（editor 有 boot doc，dataset 无导图文档）
    if (settings && vscodeHostMode.value === 'panel') {
      if (settings.defaultLayout) mapStore.setLayout(settings.defaultLayout)
      if (settings.connectionStyle) mapStore.document.connectionStyle = settings.connectionStyle
      mapStore.document.rainbowBranch = settings.rainbowBranch ?? false
      if (settings.theme !== 'auto') mapStore.setTheme(settings.theme)
    }
    if (vscodeHostMode.value === 'panel') initialLoadDone.value = true
    void refreshPinnedShelfItems()
    void hydrateCurrentShelfFromServer()
    // 初始状态快照给侧边栏（宿主激活该 webview 时也会 request-state）
    if (isVscodeHost.value) pushUiState(snapshotUiState())
  } catch {
    bootError.value = isVsCodeEnv()
  }
}

const activeDocumentRef = computed<AnyDocument>(() => {
  if (flowDoc.value) return (flowStore.document as AnyDocument | null) ?? flowDoc.value
  if (diagramDoc.value) return diagramDoc.value
  return mapStore.document
})

/** 获取各视图当前真源文档（流程图取 flowStore.document；Mermaid 多图取画布实时快照；导图取 mapStore.document） */
function getLatestActiveDocument(): AnyDocument {
  if (flowDoc.value) {
    return (flowStore.document as AnyDocument | null) ?? flowDoc.value
  }
  if (diagramDoc.value) {
    return diagramCanvasRef.value?.getLatestDocument() ?? diagramDoc.value
  }
  return mapStore.document
}

const saving = computed(() => editorSaves.get(activeDocumentRef.value.id) === 'saving')
const saveFailed = computed(() => editorSaves.get(activeDocumentRef.value.id) === 'error')
const activeDocDirty = computed(() => initialLoadDone.value && (
  editSession.isTextEditing || dirtyTracker.isDirty(activeDocumentRef.value)
))
// Capture the in-progress text as well as committed edits. An input preview
// must never change the live tree, undo history, or the original on disk.
const nodeDraft = ref<{ id: string; text: string } | null>(null)
let draftSent = false
watch(() => {
  if (!isVscodeEditor.value || !initialLoadDone.value || bootError.value) return
  const doc = getLatestActiveDocument()
  const input = nodeDraft.value
  if (!input && !dirtyTracker.isDirty(doc) && !(saving.value && draftSent) &&
      editorChange.value !== 'recovered' && editorChange.value !== 'unsaved') return null
  const snapshot = JSON.parse(JSON.stringify(doc)) as AnyDocument
  if (input && isMindMapDocument(snapshot)) {
    const todo = [snapshot.root]
    while (todo.length) {
      const node = todo.pop()!
      if (node.id === input.id) {
        node.text = input.text
        if (node === snapshot.root) snapshot.name = input.text
        break
      }
      for (const child of node.children) todo.push(child)
    }
  }
  return snapshot
}, doc => {
  if (doc === undefined || (!doc && !draftSent)) return
  publishCanvasDraft(doc)
  draftSent = doc !== null
})

const changeMessage = {
  recovered: '已恢复本机草稿，原文件尚未改动',
  unavailable: '无法读取原文件',
  unsaved: '原文本未能保存',
  unconfirmed: '保存超时，写入结果未知，请先核对原文件',
  conflict: '原文件已在其他位置更改',
}
const confirmChoice = ref<'overwrite' | 'reload' | null>(null)
const resolving = ref(false)
watch(editorRevision, () => { confirmChoice.value = null })

/** Commit editing first. A later keystroke must never be covered by an older receipt. */
async function saveActiveDocumentNow(opts?: { notify?: boolean; overwriteRevision?: number }): Promise<void> {
  if (isVscodeHost.value && !initialLoadDone.value) throw new Error('文档尚未就绪')
  if (editSession.isTextEditing) editSession.commitSession()
  await nextTick()
  const doc = JSON.parse(JSON.stringify(getLatestActiveDocument())) as AnyDocument
  await documentService.save(doc, opts?.overwriteRevision)
  if (isVscodeHost.value) {
    pushUiState(snapshotUiState())
    if (getLatestActiveDocument().id !== doc.id || activeDocDirty.value || editorChange.value || saving.value) {
      throw new Error('仍有更新的编辑，请再次保存')
    }
  } else {
    window.dispatchEvent(new CustomEvent('onelook:doc-saved', { detail: { id: doc.id, doc } }))
  }
  if (opts?.notify) showNotification('已保存', 'success')
}

async function flushForHost(requestId?: string): Promise<void> {
  let ok = false
  try {
    await saveActiveDocumentNow({ notify: !requestId })
    ok = true
  } catch (error) {
    if (!requestId && !editorChange.value && !saveFailed.value) {
      showNotification(error instanceof Error ? error.message : '保存失败，请重试', 'error')
    }
  } finally {
    if (requestId) acknowledgeFlush(requestId, ok)
  }
}

async function reloadEditorDocFromDisk(targetFile?: string, allowedDraft?: string): Promise<boolean> {
  try {
    const pendingDecision = editorChange.value && editorChange.value !== 'reading'
    const doc = await reloadEditorDocument(targetFile, () => {
      if (editSession.isTextEditing || saving.value) return false
      return allowedDraft !== undefined
        ? documentKey(getLatestActiveDocument()) === allowedDraft
        : !pendingDecision && !activeDocDirty.value && !saveFailed.value
    })
    if (!doc) return false
    loadAnyDocument(doc)
    dirtyTracker.markSaved(doc)
    editorSaves.delete(doc.id)
    await nextTick()
    pushUiState(snapshotUiState())
    return true
  } catch {
    showNotification('无法读取原文件，已保留画布中的内容', 'error')
    return false
  }
}

async function resolveVersion(choice: 'overwrite' | 'reload' | 'copy') {
  if (resolving.value || !editorChange.value) return
  resolving.value = true
  confirmChoice.value = null
  const revision = editorRevision.value
  try {
    if (choice === 'overwrite') {
      await saveActiveDocumentNow({ overwriteRevision: revision })
      showNotification('当前内容已写入原文件', 'success')
      return
    }
    if (editSession.isTextEditing) editSession.commitSession()
    await nextTick()
    const draft = JSON.parse(JSON.stringify(getLatestActiveDocument())) as AnyDocument
    const version = documentKey(draft)
    const copy = choice === 'copy' ? await writeConflictCopy(draft) : null
    if (revision !== editorRevision.value) return
    const loaded = await reloadEditorDocFromDisk(undefined, version)
    if (copy) {
      const name = copy.split(/[\\/]/).pop()
      showNotification(loaded ? `已保存副本「${name}」并重载原文件` : `副本「${name}」已保存，画布仍保留当前更改`, 'info')
    } else if (loaded) showNotification('已重载原文件', 'success')
  } catch (error) {
    showNotification(error instanceof Error ? error.message : '未能处理文件变更', 'error')
  } finally {
    resolving.value = false
  }
}

// Only rebind here. The next external-reload must reconcile the draft before
// changing its title or marking any of its content clean.
function handleRenameFile(payload: { oldPath?: string; newPath?: string }): void {
  if (payload.oldPath && payload.newPath) notifyEditorRenamed(payload.oldPath, payload.newPath)
}

/** 宿主 datasets-changed：数据集视图静默热重载 */
async function handleDatasetsChanged(): Promise<void> {
  if (!isVscodeHost.value) return
  await useDatasetStore().reloadFromVault()
}

// VSCode 颜色主题变化（unimap.theme=auto）→ 立即重应用主题
watch(vscodeThemeOverride, () => {
  applyThemeAttribute(mapStore.theme)
})

// 画布中编辑 root 节点时：自动同步将 document.name 设置为根节点文本
watch(() => mapStore.document?.root?.text, (newText) => {
  if (typeof newText === 'string' && mapStore.document && mapStore.document.name !== newText) {
    mapStore.document.name = newText
  }
})

// ---------- Unimap 侧边栏：宿主命令路由 + UI 状态推送 ----------

function handleVscodeCommand(action: string, payload?: unknown): void {
  switch (action) {
    case 'request-state':
      if (isVscodeHost.value) pushUiState(snapshotUiState())
      return
    // 宿主导图重命名：同步内存中的文档路径与 root 节点名称
    case 'rename-file': {
      const p = payload as { oldPath?: string; newPath?: string; name?: string } | undefined
      if (p) handleRenameFile(p)
      return
    }
    // Every custom editor owns a fixed URI. A new document opens in its own panel.
    case 'external-reload': {
      const file = (payload as { file?: string } | undefined)?.file
      if (vscodeHostMode.value === 'editor') void reloadEditorDocFromDisk(file)
      return
    }
    // 宿主数据集目录侦听：数据集视图静默热重载
    case 'datasets-changed':
      void handleDatasetsChanged()
      return
    case 'undo':
    case 'unimap.undo':
      if (editSession.isTextEditing) return
      return handleUndo()
    case 'redo':
    case 'unimap.redo':
      if (editSession.isTextEditing) return
      return handleRedo()
    case 'add-child':
    case 'unimap.addChildNode':
      if (editSession.isTextEditing) return
      if (typeof payload === 'string') {
        mapStore.addChild(mapStore.focusedId || mapStore.document.root.id, payload)
        return
      }
      return handleAddChild()
    case 'add-sibling':
    case 'unimap.addSiblingNode':
      if (editSession.isTextEditing) return
      if (typeof payload === 'string') {
        mapStore.addSibling(mapStore.focusedId || mapStore.document.root.id, payload)
        return
      }
      return handleAddSibling()
    case 'delete-node':
    case 'unimap.deleteNode':
      if (editSession.isTextEditing) return
      return handleDelete()
    case 'zoom-in':
    case 'unimap.zoomIn': return handleZoomIn()
    case 'zoom-out':
    case 'unimap.zoomOut': return handleZoomOut()
    case 'zoom-reset':
    case 'unimap.zoomReset': return handleZoomReset()
    case 'fullscreen': return toggleFullscreen()
    case 'search': return openSearch()
    case 'zen': return handleToggleZenMode()
    case 'pitch': showPitchMode.value = true; return
    case 'outline': showOutlinePanel.value = !showOutlinePanel.value; return
    case 'properties': showSidePanel.value = !showSidePanel.value; return
    case 'palette': commandPaletteRef.value?.open(); return
    // 侧边栏「文本格式」按钮：转发给正在编辑的 NodeEditor（选区包裹 Markdown 标记）
    case 'format-bold':
    case 'format-italic':
    case 'format-strike':
    case 'format-math':
      window.dispatchEvent(new CustomEvent('onelook:format-text', {
        detail: { kind: action.slice('format-'.length) },
      }))
      return
    case 'new-doc':
      if (editSession.isTextEditing) return
      return handleNewDocument()
    case 'save':
    case 'flush-save': {
      const id = (payload as { requestId?: unknown } | undefined)?.requestId
      void flushForHost(typeof id === 'string' ? id : undefined)
      return
    }
    case 'convert-import': {
      const input = payload as { requestId: string; name: string; bytes: Uint8Array }
      const file = new File([new Uint8Array(input.bytes)], input.name)
      void importService.importAuto(file).then(
        doc => replyToImport(input.requestId, doc),
        error => replyToImport(input.requestId, undefined, error instanceof Error ? error.message : '导入失败'),
      )
      return
    }
    case 'export-png': return void handleExportPNG()
    case 'export-svg': handleExportSVG(); return
    case 'export-md': handleExportMarkdown(); return
    case 'export-json': handleExportJSON(); return
    case 'export-um':
    case 'export-olook': handleExportUm(); return
    case 'export-xmind': return void handleExportXMind()
    case 'export-freemind': return void handleExportFreeMind()
    case 'export-opml': return void handleExportOPML()
    case 'bake-product': {
      const fmt = (payload as { format?: ProductBakeFormat } | undefined)?.format ?? 'markdown'
      return void handleBakeProduct(fmt)
    }
    case 'theme': {
      const theme = payload as ThemeType
      mapStore.setTheme(theme)
      applyThemeAttribute(theme)
      return
    }
    case 'layout': mapStore.setLayout(payload as LayoutType); return
    case 'connection-style':
      mapStore.document.connectionStyle = payload as ConnectionStyle
      mapStore.document.updatedAt = Date.now()
      return
    case 'rainbow':
      mapStore.document.rainbowBranch = !mapStore.document.rainbowBranch
      mapStore.document.updatedAt = Date.now()
      return
    case 'shelf-select': setShelfActive(payload as number); return
    case 'shelf-pin': {
      const idx = typeof payload === 'number' && Number.isFinite(payload) ? payload : shelf.activeIndex
      void pinShelfItemToUnidit(idx).then((pinned) => {
        if (pinned) {
          showNotification(`已固定到 Unidit 长期缓存: ${pinned.label}`, 'success')
          if (isVscodeHost.value) pushUiState(snapshotUiState())
        } else {
          showNotification('未能固定：Unidit Sidecar 不可用或槽位无效', 'error')
        }
      }).catch((err) => {
        showNotification(`固定失败: ${err instanceof Error ? err.message : String(err)}`, 'error')
      })
      return
    }
    case 'shelf-unpin': {
      const id = typeof payload === 'string'
        ? payload
        : typeof (payload as { id?: unknown } | undefined)?.id === 'string'
          ? String((payload as { id: string }).id)
          : ''
      if (!id) return
      void unpinFromUniditShelf(id).then(() => {
        showNotification('已从 Unidit 长期缓存取消固定', 'info')
        if (isVscodeHost.value) pushUiState(snapshotUiState())
      }).catch((err) => {
        showNotification(`取消固定失败: ${err instanceof Error ? err.message : String(err)}`, 'error')
      })
      return
    }
    case 'shelf-activate-pinned': {
      const res = activateExternalShelfItem(payload)
      if (res) {
        showNotification(`已载入当前缓存槽位: ${res.item.text}（按 p / P / r 绑定）`, 'info')
        if (isVscodeHost.value) pushUiState(snapshotUiState())
      }
      return
    }
    case 'shelf-stage-external': {
      const res = activateExternalShelfItem(payload)
      if (res) {
        showNotification(`已从 Unidit 暂存到当前槽位: ${res.item.text}（按 p / P / r 绑定）`, 'info')
        if (isVscodeHost.value) pushUiState(snapshotUiState())
      } else {
        showNotification('未收到可暂存的 Unidit 缓存条目', 'info')
      }
      return
    }
    // keymap 动作（p/P/r/x/X 等）复用 MindMapCanvas 的分发器；文本编辑态下仅放行白名单
    default:
      if (editSession.isTextEditing && !isExternalActionAllowedDuringTextEdit(action)) return
      window.dispatchEvent(new CustomEvent('onelook:action', { detail: { action, payload } }))
  }
}

let uiStateTimer: ReturnType<typeof setTimeout> | null = null

function snapshotUiState(): Record<string, unknown> {
  return {
    docName: activeDocumentRef.value.name,
    docId: activeDocumentRef.value.id,
    dirty: activeDocDirty.value || saving.value || saveFailed.value || !!editorChange.value,
    nodeCount: mapStore.nodeCount,
    zoom: mapStore.zoom,
    canUndo: mapStore.canUndo,
    canRedo: mapStore.canRedo,
    layout: mapStore.layout,
    theme: mapStore.theme,
    connectionStyle: mapStore.document.connectionStyle ?? 'curve',
    rainbowBranch: mapStore.document.rainbowBranch ?? false,
    zenMode: mapStore.zenMode,
    hideEmptyEdgeTypes: mapStore.hideEmptyEdgeTypes,
    shelf: {
      items: shelf.items.map(i => ({
        id: i.id, text: i.text, docName: i.docName,
        scope: i.scope ?? 'node', nodeCount: i.nodeCount,
        // 通用指针（UniPointer 契约）：携带快照/锚点，底部面板按类别渲染徽标
        pointer: i.pointer,
      })),
      activeIndex: shelf.activeIndex,
      pinnedItems: pinnedShelfState.items.map(p => ({ ...p })),
    },
    // Unikeys 键盘流控制台契约（@uni/unidataset/shelf）：模式 / 待决键 / 提示 / 树选择 / 回显
    keyboard: {
      mode: keyboardStatus.mode,
      pendingKeys: [...keyboardStatus.pendingKeys],
      hints: keyboardStatus.hints.map(h => ({ key: h.key, label: h.label })),
      treeSelection: keyboardStatus.treeSelection ? {
        rootText: keyboardStatus.treeSelection.rootText,
        count: keyboardStatus.treeSelection.count,
      } : null,
      message: keyboardStatus.message,
    },
  }
}

function pushUiStateThrottled(): void {
  if (!isVscodeHost.value) return
  if (uiStateTimer) return
  uiStateTimer = setTimeout(() => {
    uiStateTimer = null
    if (isVscodeHost.value) pushUiState(snapshotUiState())
  }, 150)
}

// 缓存栏槽位或内容变动：0ms 立即推送，保障切槽高亮与长期固定列表无延迟
watch(
  () => [
    shelf.activeIndex,
    shelf.items.length,
    pinnedShelfState.items.length,
    pinnedShelfState.items.map(i => `${i.id}:${i.updatedAt}:${i.label}`).join('|'),
  ],
  () => {
    if (isVscodeHost.value) pushUiState(snapshotUiState())
  },
  { flush: 'sync' }
)

// Unikeys 键盘流（模式 / 待决键 / 提示 / 树选择 / 回显）：实时推送，
// 令按键序列即刻反映到底部面板（unimap.bottomShelf）的按键指引控制台
watch(
  () => [
    keyboardStatus.mode,
    keyboardStatus.pendingKeys.length,
    keyboardStatus.pendingKeys.join('\0'),
    keyboardStatus.hints,
    keyboardStatus.treeSelection,
    keyboardStatus.message,
  ],
  () => {
    if (isVscodeHost.value) pushUiState(snapshotUiState())
  },
  { flush: 'sync' }
)

// A second panel may still be saving. Do not delay a new edit behind the toolbar timer.
watch([activeDocDirty, saving, saveFailed, editorChange], () => {
  if (isVscodeHost.value) pushUiState(snapshotUiState())
})

// 其他大对象与编辑状态变化 → 节流推送
watch(() => [
  mapStore.zoom, mapStore.canUndo, mapStore.canRedo, mapStore.nodeCount,
  mapStore.zenMode, mapStore.hideEmptyEdgeTypes, mapStore.layout, mapStore.theme,
  mapStore.document.name, mapStore.document.connectionStyle,
  mapStore.document.rainbowBranch,
  shelf.items.map(i => `${i.id}:${i.scope ?? 'node'}:${i.text}`).join('|'),
] as const, pushUiStateThrottled, { deep: false })

const zenLevelLabels: Record<string, string> = {
  lite: '轻量',
  deep: '深度',
}
const zenFocusModeLabels: Record<string, string> = {
  branch: '分支',
  path: '路径',
  highlight: '高亮',
}

const zenLevelLabel = computed(() => zenLevelLabels[mapStore.zenLevel] || 'Lite')
const zenFocusModeLabel = computed(() => zenFocusModeLabels[mapStore.zenFocusMode] || 'Branch')

function handleUndo() {
  mapStore.undo()
}

function handleRedo() {
  mapStore.redo()
}

function handleAddChild() {
  if (!mapStore.focusedId) {
    mapStore.selectNode(mapStore.document.root.id)
  }
  window.dispatchEvent(new CustomEvent('onelook:action', { detail: { action: 'layout:add-child' } }))
}

function handleAddSibling() {
  if (mapStore.focusedId) {
    window.dispatchEvent(new CustomEvent('onelook:action', { detail: { action: 'layout:add-sibling' } }))
  }
}

function handleAssignNodeType() {
  if (!mapStore.focusedId) {
    mapStore.selectNode(mapStore.document.root.id)
  }
  window.dispatchEvent(new CustomEvent('onelook:action', { detail: { action: 'assign-node-type' } }))
}

function handleDelete() {
  if (mapStore.selectedIds.length > 1) {
    mapStore.deleteSelectedNodes()
  } else if (mapStore.focusedId) {
    mapStore.deleteNode(mapStore.focusedId)
  }
}

function handleZoomIn() {
  mapStore.setZoom(mapStore.zoom + 10)
}

function handleZoomOut() {
  mapStore.setZoom(mapStore.zoom - 10)
}

function handleZoomReset() {
  mapStore.setZoom(100)
}

function handleToggleZenMode() {
  const nextMode = !mapStore.zenMode
  mapStore.setZenMode(nextMode)
  if (nextMode) {
    showNotification(`禅模式已开启 (${zenLevelLabel.value})，按 Esc 退出`, 'info')
  }
}

function exitZenMode() {
  if (!mapStore.zenMode) return
  mapStore.setZenMode(false)
  showNotification('禅模式已关闭', 'info')
}

function cycleZenLevel() {
  mapStore.cycleZenLevel()
  showNotification(`禅模式层级：${zenLevelLabel.value}`, 'info')
}

function cycleZenFocusMode() {
  mapStore.cycleZenFocusMode()
  showNotification(`聚焦模式：${zenFocusModeLabel.value}`, 'info')
}

function handleNewDocument() {
  if (isVscodeEditor.value) {
    showNotification('请从 VS Code 导图列表新建文档，当前文件将保持打开', 'info')
    return
  }
  if (confirm('创建新文档？未保存的更改将丢失。')) {
    mapStore.newDocument()
  }
}

function handleExportJSON() {
  exportService.exportJSON(activeDocumentRef.value)
  showExportMenu.value = false
}

function handleExportMarkdown() {
  exportService.exportMarkdown(mapStore.document)
  showExportMenu.value = false
}

/** 活动画布 SVG：按当前文档类型依次查找（Mermaid 多图 / 流程图 / 导图） */
function activeSvg(): SVGSVGElement | null {
  return (document.querySelector('.mermaid-svg-host svg') ??
    document.querySelector('.flow-svg') ??
    document.querySelector('.mindmap-canvas')) as SVGSVGElement | null
}

async function handleExportPNG() {
  const svg = activeSvg()
  if (!svg) return

  showExportMenu.value = false
  isExporting.value = true
  try {
    await exportService.exportPNG(svg, activeDocumentRef.value.name)
    showNotification('PNG 导出成功', 'success')
  } catch (err) {
    const msg = err instanceof Error ? err.message : '导出失败'
    showNotification(msg, 'error')
  } finally {
    isExporting.value = false
  }
}

function handleExportSVG() {
  const svg = activeSvg()
  if (svg) {
    exportService.exportSVG(svg, activeDocumentRef.value.name)
  }
  showExportMenu.value = false
}

function handleExportUm() {
  exportService.exportUm(activeDocumentRef.value)
  showExportMenu.value = false
}

async function handleExportXMind() {
  try {
    await exportService.exportXMind(mapStore.document)
    showNotification('已导出为 XMind 格式', 'success')
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : '未知错误'
    showNotification(`导出失败：${errorMessage}`, 'error')
  }
  showExportMenu.value = false
}

async function handleExportFreeMind() {
  try {
    await exportService.exportFreeMind(mapStore.document)
    showNotification('已导出为 FreeMind 格式', 'success')
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : '未知错误'
    showNotification(`Export failed: ${errorMessage}`, 'error')
  }
  showExportMenu.value = false
}

async function handleExportOPML() {
  try {
    await exportService.exportOPML(mapStore.document)
    showNotification('已导出为 OPML 格式', 'success')
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : '未知错误'
    showNotification(`Export failed: ${errorMessage}`, 'error')
  }
  showExportMenu.value = false
}

async function handleBakeProduct(format: ProductBakeFormat = 'markdown') {
  showExportMenu.value = false
  isExporting.value = true
  try {
    const res = await bakeDocumentToProduct(mapStore.document, {
      format,
      writeManifest: true,
    })
    const artifact = res.absPath || res.outRelPath
    showNotification(`Baked to productRoot: ${res.outRelPath} (${artifact})`, 'success')
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Unknown error'
    showNotification(`Bake to Product failed: ${errorMessage}`, 'error')
  } finally {
    isExporting.value = false
  }
}

function handleImport() {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.um,.olook,.json,.md,.xmind,.mm,.opml'
  input.onchange = async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0]
    if (!file) return

    try {
      const doc = await importService.importAuto(file)
      mapStore.loadDocument(doc)
      showNotification(`成功导入: ${doc.name}`, 'success')
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : '未知错误'
      showNotification(`导入失败：${errorMessage}`, 'error')
      console.error('导入错误:', err)
    }
  }
  input.click()
}

function openSearch() {
  searchDialogRef.value?.open()
}

function toggleFullscreen() {
  if (document.fullscreenElement) {
    document.exitFullscreen()
  } else {
    document.documentElement.requestFullscreen()
  }
}

function handleGlobalKeydown(event: KeyboardEvent) {
  // 顶层统一 Cmd/Ctrl+S 立即保存（提交活跃编辑会话后直接无防抖落盘）
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
    if (isImeComposing(event)) return
    event.preventDefault()
    event.stopPropagation()
    void saveActiveDocumentNow({ notify: true }).catch((err) => {
      showNotification(`保存失败: ${err instanceof Error ? err.message : String(err)}`, 'error')
    })
    return
  }

  // 命令面板：唯一 Ctrl/Cmd+K 监听入口（跨导图 / 流程图 / Mermaid 多图视图）
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
    if (isImeComposing(event)) return
    event.preventDefault()
    event.stopPropagation()
    commandPaletteRef.value?.open()
    return
  }

  // 流程图 / Mermaid 多图视图有自己的局部按键处理
  if (document.body.dataset.surface) return

  if (event.key !== 'Escape' || isImeComposing(event) || event.defaultPrevented) return

  // 统一 Escape 优先级：Modal/下拉菜单 → 活跃 DOM 文本输入自处理 → 残留 EditSession → 禅模式 → 清空选中
  if (editSession.isModalOpen) {
    event.preventDefault()
    editSession.cancelSession('modal')
    return
  }

  if (showExportMenu.value) {
    event.preventDefault()
    showExportMenu.value = false
    return
  }

  if (showSettingsMenu.value) {
    event.preventDefault()
    showSettingsMenu.value = false
    return
  }

  if (showPitchMode.value) {
    event.preventDefault()
    showPitchMode.value = false
    return
  }

  if (isDomTextInput(event.target) || isDomTextInput(document.activeElement)) return

  if (editSession.isAnyEditing) {
    event.preventDefault()
    editSession.cancelSession()
    return
  }

  if (mapStore.zenMode) {
    event.preventDefault()
    mapStore.clearSelection()
    exitZenMode()
    return
  }

  if (mapStore.selectedIds.length > 0 || mapStore.focusedId) {
    event.preventDefault()
    mapStore.clearSelection()
  }
}

function handleSaveNowEvent() {
  void saveActiveDocumentNow({ notify: true }).catch((err) => {
    showNotification(`保存失败: ${err instanceof Error ? err.message : String(err)}`, 'error')
  })
}

function handleGlobalClick(event: MouseEvent) {
  const target = event.target as HTMLElement
  if (showExportMenu.value && !target.closest('.export-menu')) {
    showExportMenu.value = false
  }
  if (showSettingsMenu.value && !target.closest('.settings-menu')) {
    showSettingsMenu.value = false
  }
}

function handlePanelToggle(event: Event) {
  const panel = (event as CustomEvent<'properties' | 'outline' | 'settings' | 'shelf'>).detail
  if (panel === 'properties') showSidePanel.value = !showSidePanel.value
  else if (panel === 'outline') showOutlinePanel.value = !showOutlinePanel.value
  else if (panel === 'settings') showSettingsMenu.value = !showSettingsMenu.value
  else if (panel === 'shelf') toggleShelf()
}

function handleCommandEvent(e: Event) {
  const { action, payload } = (e as CustomEvent<{ action: string; payload?: unknown }>).detail
  handleVscodeCommand(action, payload)
}

function handleOpenPaletteEvent() {
  commandPaletteRef.value?.open()
}

function handleOpenFlowEvent(e: Event) {
  openFlowView((e as CustomEvent<FlowDocument>).detail)
}

function handleOpenDiagramEvent(e: Event) {
  openDiagramView((e as CustomEvent<MermaidDiagramDocument>).detail)
}

function handleNewFlowEvent() {
  void createAndOpenFlow()
}

function handleFlowDeletedEvent(e: Event) {
  const id = (e as CustomEvent<string>).detail
  if (flowDoc.value?.id === id) flowDoc.value = null
  if (diagramDoc.value?.id === id) diagramDoc.value = null
}

function handleFlowRenamedEvent(e: Event) {
  const detail = (e as CustomEvent<{ id: string; name: string }>).detail
  if (flowDoc.value?.id === detail.id) flowDoc.value.name = detail.name
  if (flowStore.document?.id === detail.id) flowStore.document.name = detail.name
  if (diagramDoc.value?.id === detail.id) diagramDoc.value.name = detail.name
}

function handleNotifyEvent(e: Event) {
  const detail = (e as CustomEvent<{
    message?: string
    type?: 'success' | 'error' | 'info'
    tone?: 'success' | 'error' | 'info'
  }>).detail
  if (detail?.message) {
    showNotification(detail.message, detail.type ?? detail.tone ?? 'info')
  }
}

function handleUniditShelfUpdatedEvent() {
  void refreshPinnedShelfItems()
}

let disposeGatewayWs: (() => void) | null = null

watch(
  gatewayConnected,
  (connected) => {
    if (disposeGatewayWs) {
      disposeGatewayWs()
      disposeGatewayWs = null
    }
    if (!connected || isVscodeHost.value) return
    void refreshPinnedShelfItems()
    void hydrateCurrentShelfFromServer()
    disposeGatewayWs = subscribeGatewayEvents((ev) => {
      if (ev.type === 'unidit.shelf.updated') {
        void refreshPinnedShelfItems()
      }
    })
  },
  { immediate: true },
)

onMounted(() => {
  document.addEventListener('click', handleGlobalClick)
  window.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('onelook:save-now', handleSaveNowEvent)
  window.addEventListener('onelook:command', handleCommandEvent)
  window.addEventListener('onelook:notify', handleNotifyEvent)
  window.addEventListener('onelook:unidit-shelf-updated', handleUniditShelfUpdatedEvent)
  window.addEventListener('onelook:open-palette', handleOpenPaletteEvent)
  window.addEventListener('onelook:open-flow', handleOpenFlowEvent)
  window.addEventListener('onelook:open-diagram', handleOpenDiagramEvent)
  window.addEventListener('onelook:new-flow', handleNewFlowEvent)
  window.addEventListener('onelook:flow-deleted', handleFlowDeletedEvent)
  window.addEventListener('onelook:flow-renamed', handleFlowRenamedEvent)
  window.addEventListener('onelook:toggle-panel', handlePanelToggle as EventListener)
  if (isUniditRpcAvailable()) {
    void refreshPinnedShelfItems()
    void hydrateCurrentShelfFromServer()
  }
  void bootstrapVscodeHost()
})

onUnmounted(() => {
  if (disposeGatewayWs) {
    disposeGatewayWs()
    disposeGatewayWs = null
  }
  document.removeEventListener('click', handleGlobalClick)
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('onelook:save-now', handleSaveNowEvent)
  window.removeEventListener('onelook:command', handleCommandEvent)
  window.removeEventListener('onelook:notify', handleNotifyEvent)
  window.removeEventListener('onelook:unidit-shelf-updated', handleUniditShelfUpdatedEvent)
  window.removeEventListener('onelook:open-palette', handleOpenPaletteEvent)
  window.removeEventListener('onelook:open-flow', handleOpenFlowEvent)
  window.removeEventListener('onelook:open-diagram', handleOpenDiagramEvent)
  window.removeEventListener('onelook:new-flow', handleNewFlowEvent)
  window.removeEventListener('onelook:flow-deleted', handleFlowDeletedEvent)
  window.removeEventListener('onelook:flow-renamed', handleFlowRenamedEvent)
  window.removeEventListener('onelook:toggle-panel', handlePanelToggle as EventListener)
  if (exportMenuModalToken !== null) {
    endSession('modal', exportMenuModalToken)
    exportMenuModalToken = null
  }
  if (settingsMenuModalToken !== null) {
    endSession('modal', settingsMenuModalToken)
    settingsMenuModalToken = null
  }
  if (pitchModeModalToken !== null) {
    endSession('modal', pitchModeModalToken)
    pitchModeModalToken = null
  }
})
</script>

<style scoped>
.offline-panel {
  margin: auto;
  padding: 24px;
  text-align: center;
  line-height: 1.7;
}
.offline-panel p { color: var(--color-text-secondary); }
.views-toggle, .views-drawer {
  position: absolute;
  right: 12px;
  top: 12px;
  /* Keep the drawer above the canvas radar (950), below dialogs. */
  z-index: 960;
  color: var(--color-text);
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  box-shadow: var(--shadow-soft);
}
.file-notice, .file-status {
  position: absolute;
  z-index: 1600;
  background: var(--vscode-editorWidget-background, var(--color-bg));
  color: var(--vscode-editorWidget-foreground, var(--color-text));
  border: 1px solid var(--vscode-widget-border, var(--color-border));
  box-shadow: 0 2px 10px #0001;
  font-size: 12px;
  border-radius: 6px;
}
.file-status {
  top: 12px;
  left: 12px;
  padding: 6px 10px;
  pointer-events: none;
}
.file-notice {
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  width: max-content;
  max-width: calc(100% - 24px);
  border-left: 3px solid var(--vscode-editorWarning-foreground, #c98d29);
  padding: 10px 14px;
  line-height: 1.6;
}
.file-notice, .file-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.file-notice button {
  padding: 4px 9px;
  border-radius: 3px;
  background: var(--vscode-button-secondaryBackground, var(--color-bg-secondary));
  color: var(--vscode-button-secondaryForeground, inherit);
}
.file-notice button.primary {
  background: var(--vscode-button-background, #2456b3);
  color: var(--vscode-button-foreground, white);
}
.file-notice button:hover { filter: brightness(1.12); }
.file-notice button:focus-visible { outline: 2px solid var(--vscode-focusBorder, #2456b3); }
.views-toggle { display: flex; align-items: center; overflow: hidden; }
.views-toggle button {
  display: flex; align-items: center; gap: 6px; padding: 7px 12px;
  font-size: 12px; cursor: pointer;
}
.views-toggle button + button { border-left: 1px solid var(--color-border); }
.views-toggle button:hover { background: var(--color-bg-secondary); }
.views-toggle button[aria-expanded="true"] { background: #1d4ed8; color: white; }
.views-toggle button:focus-visible { outline-offset: -2px; }
.views-drawer.wide { width: min(432px, calc(100% - 24px)); overscroll-behavior: contain; }
.views-drawer {
  top: 52px;
  max-height: calc(100% - 64px);
  width: min(380px, calc(100% - 24px));
  overflow: auto;
}
.dataset-tab-root {
  height: 100vh;
  width: 100%;
  overflow: hidden;
}

.app-container {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--color-bg);
}

.tab-bar {
  flex-shrink: 0;
  overflow: hidden;
  max-height: 56px;
  transition: max-height 0.3s ease, opacity 0.25s ease, transform 0.25s ease;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 52px;
  padding: 0 16px;
  background: var(--color-bg);
  border-bottom: 1px solid var(--color-border);
  flex-shrink: 0;
  position: relative;
  z-index: 30;
  overflow: visible;
  max-height: 52px;
  transition: max-height 0.3s ease, opacity 0.25s ease, transform 0.25s ease, border-width 0.25s ease;
}

.toolbar-left,
.toolbar-center,
.toolbar-right {
  display: flex;
  align-items: center;
  gap: 4px;
}

.logo {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--color-primary);
}

.logo-text {
  font-size: 18px;
  font-weight: 600;
  color: var(--color-text);
}

.divider {
  width: 1px;
  height: 24px;
  background: var(--color-border);
  margin: 0 8px;
}

.file-name {
  font-size: 14px;
  color: var(--color-text-secondary);
}

.tool-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  background: transparent;
  border-radius: 6px;
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: all 0.15s ease;
}

.tool-btn:hover {
  background: var(--color-bg-secondary);
  color: var(--color-text);
}

.tool-btn:active {
  background: var(--color-border);
}

.tool-btn.active {
  background: rgba(59, 130, 246, 0.1);
  color: var(--color-primary);
}

.tool-btn.disabled,
.tool-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.tool-btn.disabled:hover,
.tool-btn:disabled:hover {
  background: transparent;
  color: var(--color-text-secondary);
}

.zoom-level {
  font-size: 12px;
  color: var(--color-text-secondary);
  min-width: 40px;
  text-align: center;
}

.editor-area {
  position: relative;
  flex: 1;
  display: flex;
  overflow: hidden;
  transition: height 0.3s ease;
}

.canvas-container {
  flex: 1;
  position: relative;
  background: 
    radial-gradient(circle at center, transparent 0%, var(--color-bg-secondary) 100%),
    linear-gradient(90deg, var(--color-border) 1px, transparent 1px) 0 0 / 20px 20px,
    linear-gradient(var(--color-border) 1px, transparent 1px) 0 0 / 20px 20px;
  overflow: hidden;
}

.side-panel {
  width: 280px;
  background: var(--color-bg);
  border-left: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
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

.close-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  background: transparent;
  border-radius: 4px;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.close-btn:hover {
  background: var(--color-bg-secondary);
}

.panel-content {
  flex: 1;
  padding: 16px;
  overflow-y: auto;
}

.property-group {
  margin-bottom: 16px;
}

.property-group label {
  display: block;
  font-size: 12px;
  color: var(--color-text-secondary);
  margin-bottom: 6px;
}

.property-group input,
.property-group textarea {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  font-size: 14px;
  background: var(--color-bg);
  color: var(--color-text);
  outline: none;
  transition: border-color 0.15s ease;
  font-family: inherit;
}

.property-group input:focus,
.property-group textarea:focus {
  border-color: var(--color-primary);
}

.property-group textarea {
  min-height: 80px;
  resize: vertical;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 40px 20px;
  color: var(--color-text-secondary);
  text-align: center;
  font-size: 13px;
}

.status-bar {
  display: flex;
  align-items: center;
  gap: 16px;
  height: 28px;
  padding: 0 16px;
  background: var(--color-bg-secondary);
  border-top: 1px solid var(--color-border);
  font-size: 12px;
  color: var(--color-text-secondary);
  flex-shrink: 0;
  overflow: hidden;
  max-height: 28px;
  transition: max-height 0.3s ease, opacity 0.25s ease, transform 0.25s ease, border-width 0.25s ease;
}

.status-mode {
  flex: none;
  font-weight: 700;
  font-size: 11px;
  letter-spacing: 0.5px;
  padding: 1px 8px;
  border-radius: 4px;
  color: #fff;
  background: var(--color-text-tertiary, #9ca3af);
}

.status-mode.mode-observe { background: #6b7280; }
.status-mode.mode-layout { background: var(--color-primary); }
.status-mode.mode-editing { background: #16a34a; }
/* 自定义 unikeys 模式（任意 id）：紫色区分 */
.status-mode:not(.mode-observe):not(.mode-layout):not(.mode-editing) { background: #8b5cf6; }

.status-pending {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.status-pending-keys {
  font-family: 'SF Mono', Menlo, monospace;
  color: var(--color-primary);
  font-weight: 600;
}

.status-hint {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--color-text-secondary);
}

.status-hint kbd {
  display: inline-block;
  min-width: 18px;
  padding: 0 4px;
  border: 1px solid var(--color-border);
  border-bottom-width: 2px;
  border-radius: 3px;
  background: var(--color-bg);
  font-family: inherit;
  font-size: 10px;
  text-align: center;
  color: var(--color-text);
}

.status-static-hints {
  flex: 0 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--color-text-secondary);
  opacity: 0.85;
}

.status-shelf-hints {
  color: var(--color-primary);
  opacity: 0.95;
}

.status-tree-selection {
  flex: 0 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: #7c3aed;
  font-weight: 500;
}

.status-message {
  flex: none;
  color: #16a34a;
  font-weight: 500;
}

.status-flex {
  flex: 1;
}

.zen-active .tab-bar,
.zen-active .status-bar {
  opacity: 0;
  pointer-events: none;
  max-height: 0;
  transform: translateY(-8px);
  border-width: 0;
}

.zen-active.zen-deep .toolbar {
  opacity: 0;
  pointer-events: none;
  max-height: 0;
  overflow: hidden;
  transform: translateY(-8px);
  border-width: 0;
}

.zen-active.zen-deep .editor-area {
  height: 100vh;
}

.zen-active.zen-lite .toolbar {
  height: 46px;
  max-height: 46px;
  padding: 0 10px;
}

.zen-active.zen-lite .toolbar-left,
.zen-active.zen-lite .toolbar-center,
.zen-active.zen-lite .toolbar-right {
  gap: 2px;
}

.zen-floating-controls {
  position: fixed;
  right: 16px;
  top: 16px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 12px;
  background: rgba(17, 24, 39, 0.78);
  color: #e5e7eb;
  backdrop-filter: blur(8px);
  z-index: 1001;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24);
}

.zen-badge {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.2px;
  color: #cbd5e1;
}

.zen-action-btn {
  border: 1px solid rgba(148, 163, 184, 0.4);
  background: rgba(30, 41, 59, 0.6);
  color: #e2e8f0;
  font-size: 12px;
  line-height: 1;
  padding: 6px 10px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.2s ease, border-color 0.2s ease;
}

.zen-action-btn:hover {
  background: rgba(51, 65, 85, 0.9);
  border-color: rgba(148, 163, 184, 0.7);
}

.zen-exit-btn {
  border-color: rgba(248, 113, 113, 0.55);
  color: #fecaca;
}

.zen-float-enter-active,
.zen-float-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}

.zen-float-enter-from,
.zen-float-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}

@media (max-width: 900px) {
  .zen-floating-controls {
    left: 12px;
    right: 12px;
    top: 10px;
    justify-content: space-between;
    flex-wrap: wrap;
  }
}

@media (prefers-reduced-motion: reduce) {
  .toolbar,
  .tab-bar,
  .status-bar,
  .editor-area,
  .tool-btn,
  .zen-action-btn,
  .zen-float-enter-active,
  .zen-float-leave-active {
    transition: none !important;
  }
}

.status-item {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
  white-space: nowrap;
}

.status-saved {
  color: #10b981;
}

.export-menu {
  position: relative;
}

.dropdown-menu {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 4px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12);
  padding: 4px;
  min-width: 140px;
  z-index: 2000;
}

.dropdown-menu button {
  display: block;
  width: 100%;
  padding: 8px 12px;
  border: none;
  background: transparent;
  text-align: left;
  font-size: 13px;
  color: var(--color-text);
  border-radius: 4px;
  cursor: pointer;
}

.dropdown-menu button:hover {
  background: var(--color-bg-secondary);
}

.menu-section-title {
  padding: 6px 12px 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.menu-section-title:not(:first-child) {
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--color-border);
}

.settings-menu {
  position: relative;
}

.status-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: none;
  background: transparent;
  border-radius: 4px;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.status-btn:hover {
  background: var(--color-bg-secondary);
  color: var(--color-text);
}

.toast {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100vw - 32px);
  padding: 12px 24px;
  border-radius: 8px;
  font-size: 14px;
  font-weight: 500;
  z-index: 9999;
  pointer-events: none;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
}

.toast.success {
  background: #10b981;
  color: white;
}

.toast.error {
  background: #ef4444;
  color: white;
}

.toast.info {
  background: #3b82f6;
  color: white;
}

.toast-enter-active,
.toast-leave-active {
  transition: all 0.3s ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(20px);
}

.loading-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  z-index: 9998;
  color: white;
  font-size: 14px;
}

.loading-spinner {
  width: 40px;
  height: 40px;
  border: 3px solid rgba(255, 255, 255, 0.3);
  border-top-color: white;
  border-radius: 50%;
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}
</style>
