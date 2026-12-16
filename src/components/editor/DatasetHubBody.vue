<template>
  <div class="hub-body">
    <!-- 左侧：按分类分组的数据集列表（表 / 图 / 文档） -->
    <aside class="hub-side">
      <!-- 表 -->
      <div class="hub-group">
        <div class="hub-group-head">
          <span class="hub-group-title">表</span>
          <button class="hub-group-new ds-new" @click="createTable">＋ 新建数据集</button>
        </div>
        <div class="hub-items">
          <div
            v-for="dataset in dsStore.datasets"
            :key="dataset.id"
            class="ds-item"
            :class="{ active: isSelected('table', dataset.id) }"
            @click="select('table', dataset.id)"
          >
            <span class="ds-item-name">{{ dataset.name }}</span>
            <span class="ds-item-meta">{{ dataset.rows.length }} 行 × {{ dataset.columns.length }} 列</span>
            <button
              v-if="inVscodeHost"
              class="item-tab-btn"
              title="在标签页中打开"
              @click.stop="openInTab('table', dataset.id, dataset.name)"
            >
              ⇱ 标签页
            </button>
          </div>
          <div v-if="dsStore.datasets.length === 0" class="ds-empty">
            还没有数据集。<br />新建一个，例如「概率分布」：行是分布，列是峰度、偏度等特征。
          </div>
        </div>
      </div>

      <!-- 图 -->
      <div class="hub-group">
        <div class="hub-group-head">
          <span class="hub-group-title">图</span>
          <button class="hub-group-new gm-new" @click="createGraph">＋ 新建图谱</button>
          <button class="gm-import" :disabled="importing" @click="fileInputRef?.click()">
            {{ importing ? '导入中…' : '⇪ 导入' }}
          </button>
          <input
            ref="fileInputRef"
            type="file"
            accept=".json,application/json"
            style="display: none"
            @change="handleImportFile"
          />
        </div>
        <div class="hub-items">
          <div
            v-for="graph in graphStore.graphs"
            :key="graph.id"
            class="gm-item"
            :class="{ active: isSelected('graph', graph.id) }"
            @click="select('graph', graph.id)"
          >
            <span class="gm-item-name">{{ graph.name }}</span>
            <span class="gm-item-meta">{{ graph.nodes.length }} 节点 · {{ graph.edges.length }} 边</span>
            <button
              v-if="inVscodeHost"
              class="item-tab-btn"
              title="在标签页中打开"
              @click.stop="openInTab('graph', graph.id, graph.name)"
            >
              ⇱ 标签页
            </button>
          </div>
          <div v-if="graphStore.graphs.length === 0" class="gm-empty">
            还没有图谱。新建一个：定义节点类型（粒子种类），<br />边类型（力学定律），再在视图里跑起来。
          </div>
        </div>
      </div>

      <!-- 代码仓 -->
      <div class="hub-group">
        <div class="hub-group-head">
          <span class="hub-group-title">代码仓</span>
          <button class="hub-group-new cv-new" @click="createCodeSlice">＋ 新建切片</button>
        </div>
        <div class="hub-items">
          <div
            v-for="slice in codeStore.slices"
            :key="slice.id"
            class="cv-item"
            :class="{ active: isSelected('code', slice.id) }"
            @click="select('code', slice.id)"
          >
            <span class="cv-item-name">{{ slice.name }}</span>
            <span class="cv-item-meta">{{ slice.path }} · L{{ slice.startLine }}–{{ slice.endLine }}</span>
            <button
              v-if="inVscodeHost"
              class="item-tab-btn"
              title="在标签页中打开"
              @click.stop="openInTab('code', slice.id, slice.name)"
            >
              ⇱ 标签页
            </button>
          </div>
          <div v-if="codeStore.slices.length === 0" class="cv-empty">
            还没有代码切片。登记源文件路径、语言与行区间，<br />导图里即可插入只读的 CodeBlock View。
          </div>
        </div>
      </div>

      <!-- 文献仓 -->
      <div class="hub-group">
        <div class="hub-group-head">
          <span class="hub-group-title">文献仓</span>
          <button class="hub-group-new lt-new" @click="createExcerpt">＋ 新建摘录</button>
        </div>
        <div class="hub-items">
          <div
            v-for="excerpt in literatureStore.excerpts"
            :key="excerpt.id"
            class="lt-item"
            :class="{ active: isSelected('literature', excerpt.id) }"
            @click="select('literature', excerpt.id)"
          >
            <span class="lt-item-name">{{ excerpt.name }}</span>
            <span class="lt-item-meta">{{ excerpt.source.title }}{{ excerpt.source.year ? ` · ${excerpt.source.year}` : '' }}</span>
            <button
              v-if="inVscodeHost"
              class="item-tab-btn"
              title="在标签页中打开"
              @click.stop="openInTab('literature', excerpt.id, excerpt.name)"
            >
              ⇱ 标签页
            </button>
          </div>
          <div v-if="literatureStore.excerpts.length === 0" class="lt-empty">
            还没有文献摘录。录入出处与原文，<br />导图里即可插入 Zettelkasten 引用卡片。
          </div>
        </div>
      </div>
    </aside>

    <!-- 右侧：选中项的编辑器面板（沿用各类现有编辑器组件） -->
    <div class="hub-editor">
      <DatasetEditorPanel
        v-if="selectedTable"
        ref="tablePanelRef"
        :dataset-id="selectedTable.id"
        @request-close="$emit('close')"
        @deleted="onTableDeleted"
      />
      <GraphEditorPanel
        v-else-if="selectedGraph"
        ref="graphPanelRef"
        :graph-id="selectedGraph.id"
        @deleted="onGraphDeleted"
      />
      <CodeSliceEditorPanel
        v-else-if="selectedCode"
        :slice-id="selectedCode.id"
        @deleted="onCodeDeleted"
      />
      <LiteratureEditorPanel
        v-else-if="selectedLiterature"
        :excerpt-id="selectedLiterature.id"
        @deleted="onLiteratureDeleted"
      />
      <div v-else class="hub-none">
        <p>在左侧选择或新建一个数据集</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useDatasetStore } from '@/stores/datasetStore'
import { useGraphStore } from '@/stores/graphStore'
import { useCodeStore } from '@/stores/codeStore'
import { useLiteratureStore } from '@/stores/literatureStore'
import DatasetEditorPanel from './DatasetEditorPanel.vue'
import GraphEditorPanel from './GraphEditorPanel.vue'
import CodeSliceEditorPanel from './CodeSliceEditorPanel.vue'
import LiteratureEditorPanel from './LiteratureEditorPanel.vue'
import { vscodeVol, openDatasetInTab } from '@/services/vscodeVol'

type HubCategory = 'table' | 'graph' | 'code' | 'literature'

const props = defineProps<{
  /** 初始分类：'datasets' / 'graphs' toggle-panel 别名路由用；缺省按最近更新自动落位 */
  initialCategory?: HubCategory | null
  /** 直达某一项（Unimap 数据集标签页注入）；优先于 initialCategory 的自动落位 */
  initialId?: string | null
  /** 嵌入模式（标签页）：Esc 只交还编辑面板，不关闭容器 */
  embedded?: boolean
}>()

const emit = defineEmits<{ close: [] }>()

const dsStore = useDatasetStore()
const graphStore = useGraphStore()
const codeStore = useCodeStore()
const literatureStore = useLiteratureStore()

/** VSCode（Unimap）宿主里才提供「在标签页打开」入口 */
const inVscodeHost = computed(() => vscodeVol.active)

function openInTab(kind: HubCategory, id: string, name: string) {
  openDatasetInTab(kind, id, name)
}

/** 当前选中项：kind + id；null = 右侧显示引导空态 */
const selection = ref<{ kind: HubCategory; id: string } | null>(null)

const selectedTable = computed(() =>
  selection.value?.kind === 'table'
    ? dsStore.datasets.find(d => d.id === selection.value!.id) ?? null
    : null,
)
const selectedGraph = computed(() =>
  selection.value?.kind === 'graph'
    ? graphStore.graphs.find(g => g.id === selection.value!.id) ?? null
    : null,
)
const selectedCode = computed(() =>
  selection.value?.kind === 'code'
    ? codeStore.slices.find(s => s.id === selection.value!.id) ?? null
    : null,
)
const selectedLiterature = computed(() =>
  selection.value?.kind === 'literature'
    ? literatureStore.excerpts.find(e => e.id === selection.value!.id) ?? null
    : null,
)

function isSelected(kind: HubCategory, id: string): boolean {
  return selection.value?.kind === kind && selection.value.id === id
}

function select(kind: HubCategory, id: string) {
  selection.value = { kind, id }
}

// ---------- 新建按分类分流（沿用各类 store.create 语义） ----------

function createTable() {
  const created = dsStore.create()
  selection.value = { kind: 'table', id: created.id }
}

function createGraph() {
  const created = graphStore.create()
  selection.value = { kind: 'graph', id: created.id }
}

function createCodeSlice() {
  const created = codeStore.create({ name: '新切片', path: 'src/example.ts', language: 'text', lines: [] })
  selection.value = { kind: 'code', id: created.id }
}

function createExcerpt() {
  const created = literatureStore.create({ name: '新摘录', source: { title: '未命名文献' }, text: '' })
  selection.value = { kind: 'literature', id: created.id }
}

// ---------- 删除后选位：沿用旧管理器「回选同类最近一项」语义 ----------

function onTableDeleted() {
  selection.value = dsStore.datasets[0]
    ? { kind: 'table', id: dsStore.datasets[0].id }
    : null
}

function onGraphDeleted() {
  selection.value = graphStore.graphs[0]
    ? { kind: 'graph', id: graphStore.graphs[0].id }
    : null
}

function onCodeDeleted() {
  selection.value = codeStore.slices[0]
    ? { kind: 'code', id: codeStore.slices[0].id }
    : null
}

function onLiteratureDeleted() {
  selection.value = literatureStore.excerpts[0]
    ? { kind: 'literature', id: literatureStore.excerpts[0].id }
    : null
}

// ---------- 图 JSON 导入（原 GraphManagerDialog 侧栏能力） ----------

const importing = ref(false)
const fileInputRef = ref<HTMLInputElement | null>(null)

async function handleImportFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0] ?? null
  input.value = ''
  if (!file || importing.value) return
  importing.value = true
  try {
    const text = await file.text()
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      window.alert('导入失败：不是合法的 JSON 文件')
      return
    }
    const graph = graphStore.importDataset(raw)
    if (!graph) {
      window.alert('导入失败：格式不符合 GraphDataset（需要 name / nodeTypes / edgeTypes / nodes / edges）')
      return
    }
    selection.value = { kind: 'graph', id: graph.id }
  } finally {
    importing.value = false
  }
}

// ---------- Esc 捕获层：先委派给活动编辑器面板，未消费则关对话框 ----------

const tablePanelRef = ref<InstanceType<typeof DatasetEditorPanel> | null>(null)
const graphPanelRef = ref<InstanceType<typeof GraphEditorPanel> | null>(null)

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  const panel = selection.value?.kind === 'graph' ? graphPanelRef.value : tablePanelRef.value
  if (panel?.handleEsc(event)) return
  event.preventDefault()
  event.stopPropagation()
  // embedded（标签页）模式下 Esc 不关闭容器，由 VSCode 标签页本身承载关闭语义
  if (props.embedded) return
  emit('close')
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown, { capture: true })
  // 四个仓库都加载后自动落位：
  // - 有 initialId（标签页注入）→ 直达该项；
  // - 有 initialCategory（toggle-panel 别名路由）→ 取该类最近更新的一项；
  // - 否则全局最近更新优先（各 store 均按 updatedAt 降序，[0] 即最近）。
  void Promise.all([dsStore.load(), graphStore.load(), codeStore.load(), literatureStore.load()]).then(() => {
    if (selection.value) return
    if (props.initialId) {
      const kind = detectKindById(props.initialId)
      if (kind) {
        selection.value = { kind, id: props.initialId }
        return
      }
    }
    const firstTable = dsStore.datasets[0]
    const firstGraph = graphStore.graphs[0]
    const firstCode = codeStore.slices[0]
    const firstLiterature = literatureStore.excerpts[0]
    if (props.initialCategory === 'graph') {
      if (firstGraph) selection.value = { kind: 'graph', id: firstGraph.id }
    } else if (props.initialCategory === 'table') {
      if (firstTable) selection.value = { kind: 'table', id: firstTable.id }
    } else if (props.initialCategory === 'code') {
      if (firstCode) selection.value = { kind: 'code', id: firstCode.id }
    } else if (props.initialCategory === 'literature') {
      if (firstLiterature) selection.value = { kind: 'literature', id: firstLiterature.id }
    } else {
      const candidates = [firstTable, firstGraph, firstCode, firstLiterature].filter(Boolean) as Array<{ id: string; updatedAt: number }>
      const recent = candidates.sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (recent) {
        selection.value = { kind: detectKindById(recent.id)!, id: recent.id }
      }
    }
  })
})

/** 按 id 反查所属仓库的 kind；找不到返回 null */
function detectKindById(id: string): HubCategory | null {
  if (dsStore.datasets.some(d => d.id === id)) return 'table'
  if (graphStore.graphs.some(g => g.id === id)) return 'graph'
  if (codeStore.slices.some(s => s.id === id)) return 'code'
  if (literatureStore.excerpts.some(e => e.id === id)) return 'literature'
  return null
}

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown, { capture: true } as EventListenerOptions)
})
</script>

<style scoped>
.hub-body {
  flex: 1;
  display: flex;
  min-height: 0;
}

/* ---------- 左侧：分类分组列表 ---------- */
.hub-side {
  width: 230px;
  flex: none;
  border-right: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  padding: 8px;
  gap: 10px;
  overflow-y: auto;
}

.hub-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.hub-group-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 2px 2px;
}

.hub-group-title {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--color-text-secondary);
}

.hub-group-new {
  border: 1px dashed var(--color-border);
  background: transparent;
  color: var(--color-text-secondary);
  padding: 2px 8px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 11px;
}

.hub-group-new:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.gm-import {
  margin-left: auto;
  border: 1px dashed var(--color-border);
  background: transparent;
  color: var(--color-text-secondary);
  padding: 2px 8px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 11px;
}

.gm-import:hover:not(:disabled) { border-color: var(--color-primary); color: var(--color-primary); }
.gm-import:disabled { opacity: 0.6; cursor: wait; }

.hub-items {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/* 列表项外观沿用旧管理器（ds-item / gm-item），保持测试与交互语义稳定 */
.ds-item {
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  position: relative;
}

.ds-item:hover { background: var(--color-bg-secondary); }
.ds-item.active { background: rgba(59, 130, 246, 0.1); }

.ds-item-name {
  font-size: 13px;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-item.active .ds-item-name { color: var(--color-primary); font-weight: 600; }

.ds-item-meta { font-size: 11px; color: var(--color-text-secondary); }

.ds-empty {
  padding: 10px 12px;
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.7;
}

.gm-item {
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  position: relative;
}

.gm-item:hover { background: var(--color-bg-secondary); }
.gm-item.active { background: rgba(59, 130, 246, 0.1); }

.gm-item-name {
  font-size: 13px;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gm-item.active .gm-item-name { color: var(--color-primary); font-weight: 600; }

.gm-item-meta { font-size: 11px; color: var(--color-text-secondary); }

.gm-empty {
  padding: 10px 12px;
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.7;
}

.hub-doc-empty {
  padding: 10px 12px;
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.7;
  border: 1px dashed var(--color-border);
  border-radius: 8px;
}

/* ---------- 代码仓 / 文献仓分组（沿用 ds-item/gm-item 交互语义） ---------- */

.cv-item,
.lt-item {
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  position: relative;
}

.cv-item:hover, .lt-item:hover { background: var(--color-bg-secondary); }
.cv-item.active, .lt-item.active { background: rgba(59, 130, 246, 0.1); }

.cv-item-name,
.lt-item-name {
  font-size: 13px;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cv-item.active .cv-item-name,
.lt-item.active .lt-item-name { color: var(--color-primary); font-weight: 600; }

.cv-item-meta {
  font-size: 11px;
  color: var(--color-text-secondary);
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lt-item-meta {
  font-size: 11px;
  color: var(--color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cv-empty,
.lt-empty {
  padding: 10px 12px;
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.7;
}

/* VSCode 宿主：hover 显示「标签页打开」入口 */
.item-tab-btn {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  color: var(--color-text-secondary);
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 5px;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.12s ease;
}

.ds-item:hover .item-tab-btn,
.gm-item:hover .item-tab-btn { opacity: 1; }

.item-tab-btn:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

/* ---------- 右侧：编辑器面板 ---------- */
.hub-editor {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.hub-none {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-secondary);
  font-size: 13px;
}
</style>
