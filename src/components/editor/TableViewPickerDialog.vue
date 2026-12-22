<template>
  <Teleport to="body">
    <div class="tvp-overlay" @click.self="$emit('close')">
      <div class="tvp-dialog">
        <div class="tvp-header">
          <h3>{{ mode === 'insert' ? '插入表视图' : '编辑视图选取' }}</h3>
          <button class="close-btn" @click="$emit('close')">✕</button>
        </div>

        <div v-if="store.datasets.length === 0" class="tvp-empty">
          <p>还没有数据集。先建一个数据集（如「概率分布」），再来插入视图。</p>
          <button class="tvp-manage" @click="openManager">打开数据库</button>
        </div>

        <template v-else>
          <div class="tvp-body">
            <!-- 数据集 -->
            <div class="tvp-pane">
              <div class="tvp-pane-title">数据集</div>
              <div class="tvp-dataset-list">
                <label
                  v-for="dataset in store.datasets"
                  :key="dataset.id"
                  class="tvp-dataset"
                  :class="{ active: datasetId === dataset.id }"
                >
                  <input
                    type="radio"
                    name="tvp-dataset"
                    :checked="datasetId === dataset.id"
                    @change="selectDataset(dataset.id)"
                  />
                  <span class="tvp-dataset-name">{{ dataset.name }}</span>
                  <span class="tvp-dataset-meta">{{ dataset.rows.length }}×{{ dataset.columns.length }}</span>
                </label>
              </div>
            </div>

            <!-- 行选取 -->
            <div class="tvp-pane">
              <div class="tvp-pane-title">
                行（{{ rowSel.size }}/{{ current?.rows.length ?? 0 }}）
                <button class="tvp-mini" @click="toggleAllRows">{{ allRows ? '清空' : '全选' }}</button>
              </div>
              <div class="tvp-check-list">
                <label v-for="row in current?.rows ?? []" :key="row.id" class="tvp-check">
                  <input type="checkbox" :checked="rowSel.has(row.id)" @change="toggleRow(row.id)" />
                  <span>{{ rowLabel(row) }}</span>
                </label>
                <div v-if="!current?.rows.length" class="tvp-pane-empty">数据集还没有行</div>
              </div>
            </div>

            <!-- 列选取 -->
            <div class="tvp-pane">
              <div class="tvp-pane-title">
                列（{{ colSel.size }}/{{ current?.columns.length ?? 0 }}）
                <button class="tvp-mini" @click="toggleAllCols">{{ allCols ? '清空' : '全选' }}</button>
              </div>
              <div class="tvp-check-list">
                <label v-for="column in current?.columns ?? []" :key="column.id" class="tvp-check">
                  <input type="checkbox" :checked="colSel.has(column.id)" @change="toggleCol(column.id)" />
                  <span>{{ column.name }}</span>
                </label>
                <div v-if="!current?.columns.length" class="tvp-pane-empty">数据集还没有列</div>
              </div>
            </div>
          </div>

          <div class="tvp-footer">
            <button class="tvp-manage" @click="openManager">管理数据库…</button>
            <label v-if="single" class="tvp-hint">
              <input v-model="asCell" type="checkbox"> 作为单元格引用
            </label>
            <span v-else class="tvp-hint">选中一行一列即可引用单元格，也可将单元格链接粘贴到画布</span>
            <label v-if="current?.tensorBinding" class="tvp-hint">
              <input v-model="pin" type="checkbox"> 固定当前版本 v{{ current.tensorBinding.revision }}
            </label>
            <span v-if="unavailable" role="status">元素已失效，请重新选择</span>
            <button class="tvp-confirm" :disabled="!datasetId || !rowSel.size || !colSel.size" @click="confirm">
              {{ mode === 'insert' ? '插入' : '保存' }}
            </button>
          </div>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useDatasetStore } from '@/stores/datasetStore'
import { beginSession, endSession, isImeComposing } from '@/services/editSession'
import type { DatasetRow } from '@/types'
import { bindView, type TableViewDef } from '@/services/tableViews'

const props = defineProps<{
  mode: 'insert' | 'edit'
  initial?: TableViewDef
}>()

const emit = defineEmits<{
  close: []
  confirm: [payload: TableViewDef]
}>()

const store = useDatasetStore()
const datasetId = ref<string>('')
const rowSel = ref<Set<string>>(new Set())
const colSel = ref<Set<string>>(new Set())
const single = computed(() => rowSel.value.size === 1 && colSel.value.size === 1)
const pin = ref(props.initial?.revision !== undefined)
const unavailable = ref(false)
const asCell = ref(props.initial?.cell === true)

const current = computed(() => store.datasets.find(d => d.id === datasetId.value) ?? null)
const allRows = computed(() => !!current.value && rowSel.value.size === current.value.rows.length && current.value.rows.length > 0)
const allCols = computed(() => !!current.value && colSel.value.size === current.value.columns.length && current.value.columns.length > 0)

/** 行没有独立名称：取第一个非空单元格，否则「行 N」 */
function rowLabel(row: DatasetRow): string {
  const first = Object.values(row.cells).find(v => typeof v === 'string' && v.trim())
  return first ? first.trim().slice(0, 24) : '（空行）'
}

function toggleRow(id: string) {
  const next = new Set(rowSel.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  rowSel.value = next
}

function toggleCol(id: string) {
  const next = new Set(colSel.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  colSel.value = next
}

function toggleAllRows() {
  rowSel.value = allRows.value ? new Set() : new Set(current.value?.rows.map(r => r.id) ?? [])
}

function toggleAllCols() {
  colSel.value = allCols.value ? new Set() : new Set(current.value?.columns.map(c => c.id) ?? [])
}

/** 切换数据集：默认全选行列（最常见的起点是「全部展示」再裁剪） */
function selectDataset(id: string) {
  datasetId.value = id
  const dataset = store.byId(id)
  rowSel.value = new Set(dataset?.rows.map(r => r.id) ?? [])
  colSel.value = new Set(dataset?.columns.map(c => c.id) ?? [])
}

function confirm() {
  if (!datasetId.value || !current.value) return
  // 展示顺序跟随数据集顺序，不跟随勾选顺序
  const selected = {
    datasetId: datasetId.value,
    ...(single.value && asCell.value ? { cell: true as const } : {}),
    rowIds: current.value.rows.filter(r => rowSel.value.has(r.id)).map(r => r.id),
    columnIds: current.value.columns.filter(c => colSel.value.has(c.id)).map(c => c.id),
  }
  const old = props.initial
  const sameSelection = old?.datasetId === selected.datasetId &&
    old.rowIds.length === selected.rowIds.length && old.rowIds.every(id => rowSel.value.has(id)) &&
    old.columnIds.length === selected.columnIds.length && old.columnIds.every(id => colSel.value.has(id))
  if (sameSelection && old?.elements && !bindView(current.value,old,pin.value)) {
    unavailable.value = true
    return
  }
  const bound = bindView(current.value,selected,pin.value)
  if (!bound) { unavailable.value = true; return }
  emit('confirm',bound)
}

function openManager() {
  window.dispatchEvent(new CustomEvent('onelook:toggle-panel', { detail: 'datasets' }))
  emit('close')
}

let modalToken: number | null = null

function onKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}

onMounted(async () => {
  modalToken = beginSession(
    { kind: 'modal', targetId: 'table-view-picker', source: 'TableViewPickerDialog' },
    { cancel: () => emit('close') },
  )
  window.addEventListener('keydown', onKeydown, { capture: true })
  await store.load()
  if (props.mode === 'edit' && props.initial) {
    selectDataset(props.initial.datasetId)
    rowSel.value = new Set(props.initial.rowIds)
    colSel.value = new Set(props.initial.columnIds)
  } else if (store.datasets.length) {
    selectDataset(store.datasets[0].id)
  }
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown, { capture: true } as EventListenerOptions)
  if (modalToken !== null) {
    endSession('modal', modalToken)
    modalToken = null
  }
})
</script>

<style scoped>
.tvp-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}

.tvp-dialog {
  background: var(--color-bg);
  border-radius: 12px;
  width: min(680px, 92vw);
  max-height: min(72vh, 620px);
  display: flex;
  flex-direction: column;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.3);
  overflow: hidden;
}

.tvp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px 10px;
}

.tvp-header h3 {
  margin: 0;
  font-size: 15px;
  color: var(--color-text);
}

.close-btn {
  border: none;
  background: transparent;
  cursor: pointer;
  font-size: 13px;
  color: var(--color-text-secondary);
  padding: 4px 6px;
  border-radius: 6px;
}

.close-btn:hover {
  background: var(--color-bg-secondary);
  color: var(--color-text);
}

.tvp-empty {
  padding: 28px 20px;
  text-align: center;
  color: var(--color-text-secondary);
  font-size: 13px;
  line-height: 1.8;
}

.tvp-body {
  flex: 1;
  display: flex;
  min-height: 260px;
  border-top: 1px solid var(--color-border);
}

.tvp-pane {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--color-border);
}

.tvp-pane:last-child {
  border-right: none;
}

.tvp-pane-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--color-text-secondary);
  border-bottom: 1px solid var(--color-border);
}

.tvp-mini {
  border: 1px solid var(--color-border);
  background: transparent;
  border-radius: 4px;
  font-size: 11px;
  padding: 2px 8px;
  cursor: pointer;
  color: var(--color-text-secondary);
}

.tvp-mini:hover {
  color: var(--color-primary);
  border-color: var(--color-primary);
}

.tvp-dataset-list,
.tvp-check-list {
  flex: 1;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.tvp-dataset,
.tvp-check {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
  color: var(--color-text);
}

.tvp-dataset:hover,
.tvp-check:hover {
  background: var(--color-bg-secondary);
}

.tvp-dataset.active {
  background: rgba(59, 130, 246, 0.1);
}

.tvp-dataset.active .tvp-dataset-name {
  color: var(--color-primary);
  font-weight: 600;
}

.tvp-dataset-name,
.tvp-check span {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tvp-dataset-meta {
  font-size: 11px;
  color: var(--color-text-secondary);
}

.tvp-pane-empty {
  padding: 14px;
  font-size: 12px;
  color: var(--color-text-secondary);
  text-align: center;
}

.tvp-footer {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px 14px;
  border-top: 1px solid var(--color-border);
}

.tvp-hint {
  flex: 1;
  font-size: 11px;
  color: var(--color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tvp-manage {
  flex: none;
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
}

.tvp-manage:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.tvp-confirm {
  flex: none;
  font-size: 13px;
  padding: 6px 18px;
  border-radius: 6px;
  border: none;
  background: var(--color-primary);
  color: #fff;
  cursor: pointer;
}

.tvp-confirm:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
