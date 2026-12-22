<template>
  <div v-if="dataset" class="ds-editor">
    <div class="ds-editor-bar">
      <input
        class="ds-name-input"
        :value="dataset.name"
        spellcheck="false"
        @input="store.rename(dataset.id, ($event.target as HTMLInputElement).value)"
      />
      <span class="ds-editor-hint">单元格支持 Markdown 与 $公式$；改动实时同步到画布上的表视图</span>
      <button class="ds-danger" @click="handleDelete">删除数据集</button>
    </div>

    <div class="ds-grid-wrap">
      <table class="ds-grid">
        <thead>
          <tr>
            <th class="ds-index-col">#</th>
            <th v-for="(column, c) in dataset.columns" :key="column.id" class="ds-col-head">
              <div class="ds-col-head-main">
                <input
                  :value="column.name"
                  spellcheck="false"
                  @input="store.renameColumn(dataset.id, column.id, ($event.target as HTMLInputElement).value)"
                />
              </div>
              <div class="ds-col-ops">
                <button title="左移" @click="store.moveColumn(dataset.id, column.id, -1)">◀</button>
                <button title="右移" @click="store.moveColumn(dataset.id, column.id, 1)">▶</button>
                <button title="删除列" class="danger" @click="store.removeColumn(dataset.id, column.id)">✕</button>
              </div>
              <span class="ds-col-no">{{ colLabel(c) }}</span>
            </th>
            <th class="ds-add-col">
              <button title="添加列" @click="store.addColumn(dataset.id)">＋列</button>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, r) in dataset.rows" :key="row.id">
            <td class="ds-index-col">
              <span>{{ r + 1 }}</span>
              <button class="ds-row-del" title="删除行" @click="store.removeRow(dataset.id, row.id)">✕</button>
            </td>
            <td v-for="(column, c) in dataset.columns" :key="column.id">
              <textarea
                :ref="(el) => setCellRef(row.id, column.id, el)"
                :rows="cellLines(row, column.id)"
                wrap="off"
                :data-kind="row.cellTypes?.[column.id]?.kind"
                :title="row.cellTypes?.[column.id] ? '多行编辑，Enter 换行，Shift+Enter 保存' : undefined"
                @dblclick="startEdit(row.id, column.id)"
                :value="isEditing(row.id, column.id) ? draft : (row.cells[column.id] ?? '')"
                :readonly="!isEditing(row.id, column.id)"
                :class="{ 'ds-cell-editing': isEditing(row.id, column.id) }"
                spellcheck="false"
                @input="draft = ($event.target as HTMLTextAreaElement).value"
                @keydown="handleCellKeydown($event, r, c, row.id, column.id)"
                @focus="focusedCell = cellKey(row.id, column.id)"
                @blur="commitEdit(row.id, column.id)"
              />
            </td>
            <td class="ds-add-col"></td>
          </tr>
        </tbody>
      </table>
      <div v-if="dataset.rows.length === 0 && dataset.columns.length === 0" class="ds-grid-empty">
        空数据集：先「＋列」建特征列，再逐行填实体。
      </div>
    </div>

    <div class="ds-editor-footer">
      <button class="ds-add-row" @click="store.addRow(dataset.id)">＋ 添加行</button>
      <span class="ds-editor-hint">布局：hjkl/方向键 移动 · Space/F2 编辑 · Enter 下插行 · Tab 右插列 ｜ 多行编辑：Enter 换行 · Shift+Enter 保存 · Esc 放弃</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, nextTick } from 'vue'
import { useDatasetStore } from '@/stores/datasetStore'
import { useMapStore } from '@/stores/mapStore'
import { countViewUsages } from '@/services/tableViews'
import type { DatasetRow } from '@/types'

const props = defineProps<{
  datasetId: string
}>()

const emit = defineEmits<{
  'request-close': []
  deleted: [id: string]
}>()

const store = useDatasetStore()
const mapStore = useMapStore()

const dataset = computed(() => store.byId(props.datasetId) ?? null)

// ---------- 表格编辑器：纯数据编辑（动力学洞察已独立，不在本面板呈现） ----------

function handleDelete() {
  const current = dataset.value
  if (!current) return
  const usage = countViewUsages(mapStore.document).get(current.id) ?? 0
  const message = usage > 0
    ? `数据集「${current.name}」正被 ${usage} 个表视图使用，删除后这些视图会保留上次缓存。确定删除？`
    : `确定删除数据集「${current.name}」？`
  if (!window.confirm(message)) return
  store.remove(current.id)
  emit('deleted', current.id)
}

/** A/B/C… 列标，和表格习惯一致 */
function colLabel(index: number): string {
  let n = index
  let s = ''
  do {
    s = String.fromCharCode(65 + (n % 26)) + s
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return s
}

// ---------- 单元格双模式状态机（与思维导图同构：布局态移动/结构操作，编辑态改内容） ----------

function cellLines(row: DatasetRow, columnId: string) {
  const text = isEditing(row.id, columnId) ? draft.value : row.cells[columnId]
  return Math.min(7, String(text ?? '').split(/\r\n?|\n/).length)
}

const cellKey = (rowId: string, colId: string) => JSON.stringify([rowId, colId])
const cellRefs = new Map<string, HTMLTextAreaElement>()

function setCellRef(rowId: string, colId: string, el: unknown) {
  const key = cellKey(rowId, colId)
  if (el) cellRefs.set(key, el as HTMLTextAreaElement)
  else cellRefs.delete(key)
}

/** 正在编辑的单元格（cellKey）；null = 布局态 */
const editingCell = ref<string | null>(null)
/** 布局态的焦点格（cellKey）：hjkl/方向键移动的基准 */
const focusedCell = ref<string | null>(null)
/** 编辑草稿：仅编辑态生效，保存时才落库，Esc 直接丢弃 */
const draft = ref('')

function isEditing(rowId: string, colId: string): boolean {
  return editingCell.value === cellKey(rowId, colId)
}

function cellValue(rowId: string, colId: string): string {
  const row = dataset.value?.rows.find(r => r.id === rowId)
  return row?.cells[colId] ?? ''
}

function startEdit(rowId: string, colId: string) {
  if (isEditing(rowId, colId)) return
  draft.value = cellValue(rowId, colId)
  editingCell.value = cellKey(rowId, colId)
  nextTick(() => {
    const el = cellRefs.get(cellKey(rowId, colId))
    if (el) { el.focus(); el.select() }
  })
}

function commitEdit(rowId: string, colId: string) {
  if (editingCell.value !== cellKey(rowId, colId)) return
  const previous = cellValue(rowId, colId)
  if (dataset.value && draft.value !== previous) {
    // Textareas normalize newlines to LF. Preserve the source's CRLF convention when editing.
    const value = previous.includes('\r\n') ? draft.value.replace(/\r?\n/g, '\r\n') : draft.value
    store.setCell(dataset.value.id, rowId, colId, value)
  }
  editingCell.value = null
}

function cancelEdit(refocus = true) {
  const key = editingCell.value
  editingCell.value = null
  if (refocus && key) cellRefs.get(key)?.focus()
}

/** 布局态焦点移动（hjkl 与方向键同义，和画布一致） */
function moveFocus(deltaRow: number, deltaCol: number) {
  const ds = dataset.value
  if (!ds || !ds.rows.length || !ds.columns.length) return
  const [rowId, colId] = JSON.parse(editingCell.value ?? focusedCell.value ?? '[]')
  const r = ds.rows.findIndex(x => x.id === rowId)
  const c = ds.columns.findIndex(x => x.id === colId)
  if (r < 0 || c < 0) return
  const nr = Math.max(0, Math.min(ds.rows.length - 1, r + deltaRow))
  const nc = Math.max(0, Math.min(ds.columns.length - 1, c + deltaCol))
  const el = cellRefs.get(cellKey(ds.rows[nr].id, ds.columns[nc].id))
  if (el) { el.focus(); el.select() }
}

function handleCellKeydown(event: KeyboardEvent, rowIndex: number, colIndex: number, rowId: string, colId: string) {
  if (event.isComposing || event.keyCode === 229) return
  const ds = dataset.value
  if (!ds) return

  // 代码、公式及已有多行内容可继续换行，Shift+Enter 提交。
  if (isEditing(rowId, colId)) {
    if (event.key === 'Enter') {
      const row = ds.rows[rowIndex]
      if (!event.shiftKey && (row?.cellTypes?.[colId] || /[\r\n]/.test(draft.value))) return
      event.preventDefault()
      event.stopPropagation()
      commitEdit(rowId, colId)
      const inp = cellRefs.get(cellKey(rowId, colId))
      if (inp) {
        inp.focus()
        inp.setSelectionRange(0, 0)
      }
      window.getSelection()?.removeAllRanges()
    }
    return
  }

  // —— 布局态 ——
  const moveKeys: Record<string, [number, number]> = {
    h: [0, -1], ArrowLeft: [0, -1],
    j: [1, 0], ArrowDown: [1, 0],
    k: [-1, 0], ArrowUp: [-1, 0],
    l: [0, 1], ArrowRight: [0, 1],
  }
  const move = moveKeys[event.key]
  if (move && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault()
    moveFocus(move[0], move[1])
    return
  }
  if ((event.key === ' ' && !event.ctrlKey && !event.metaKey) || event.key === 'F2') {
    event.preventDefault()
    startEdit(rowId, colId)
    return
  }
  if (event.key === 'Enter') {
    // 相对当前行向下新建行（思维导图 Enter=新建同级的同构）
    event.preventDefault()
    const created = store.addRow(ds.id, undefined, rowIndex + 1)
    if (created) {
      nextTick(() => cellRefs.get(cellKey(created.id, colId))?.focus())
    }
    return
  }
  if (event.key === 'Tab' && !event.shiftKey) {
    // 相对当前列向右插入列（思维导图 Tab=新建子级的同构）
    event.preventDefault()
    const created = store.addColumn(ds.id, undefined, colIndex + 1)
    if (created) {
      nextTick(() => cellRefs.get(cellKey(rowId, created.id))?.focus())
    }
  }
}

/**
 * Esc 捕获层入口（由 DatasetHubDialog 的 window capture 监听委派）。
 * 返回 true = 已消费（hub 不再处理）；false = 未消费（hub 关对话框）。
 */
function handleEsc(event: KeyboardEvent): boolean {
  if (event.key !== 'Escape') return false
  // 编辑态 Esc：放弃草稿回布局态
  if (editingCell.value) {
    event.preventDefault()
    event.stopPropagation()
    cancelEdit()
    return true
  }
  return false
}

defineExpose({ handleEsc })
</script>

<style scoped>
.ds-editor {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.ds-editor-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 12px 10px;
  border-bottom: 1px solid var(--color-border);
}

.ds-name-input {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text);
  border: 1px solid transparent;
  background: transparent;
  padding: 4px 8px;
  border-radius: 6px;
  width: 200px;
  outline: none;
}

.ds-name-input:hover,
.ds-name-input:focus {
  border-color: var(--color-border);
  background: var(--color-bg-secondary);
}

.ds-editor-hint {
  flex: 1;
  font-size: 11px;
  color: var(--color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-danger {
  flex: none;
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.ds-danger:hover {
  border-color: #cf222e;
  color: #cf222e;
}

.ds-grid-wrap {
  flex: 1;
  overflow: auto;
  padding: 10px 12px;
}

.ds-grid {
  border-collapse: collapse;
  font-size: 13px;
  min-width: 100%;
}

.ds-grid th,
.ds-grid td {
  border: 1px solid var(--color-border);
  padding: 0;
  position: relative;
  min-width: 120px;
  max-width: 280px;
}

.ds-grid textarea {
  display: block;
  resize: vertical;
  line-height: 19px;
  font-family: inherit;
  tab-size: 4;
}

.ds-grid textarea[data-kind] {
  font-family: monospace;
  min-width: 220px;
}

.ds-grid :is(input, textarea) {
  width: 100%;
  border: none;
  background: transparent;
  padding: 7px 10px;
  font-size: 13px;
  color: var(--color-text);
  outline: none;
  box-sizing: border-box;
}

.ds-grid :is(input, textarea):focus {
  background: rgba(59, 130, 246, 0.06);
  box-shadow: inset 0 0 0 2px var(--color-primary);
}

/* 布局态只读格子的聚焦提示（不进入编辑，仅表示焦点位置） */
.ds-grid textarea[readonly]:focus {
  box-shadow: inset 0 0 0 2px var(--color-border);
  background: var(--color-bg-secondary);
}

/* 编辑态高亮 */
.ds-grid textarea.ds-cell-editing {
  background: rgba(59, 130, 246, 0.1);
  box-shadow: inset 0 0 0 2px var(--color-primary);
}

.ds-index-col {
  min-width: 44px !important;
  width: 44px;
  background: var(--color-bg-secondary);
  text-align: center;
  color: var(--color-text-secondary);
  font-size: 11px;
  padding: 7px 4px !important;
}

.ds-col-head {
  background: var(--color-bg-secondary);
}

.ds-col-head-main input {
  font-weight: 600;
  text-align: center;
}

.ds-col-no {
  position: absolute;
  top: 2px;
  right: 4px;
  font-size: 9px;
  color: var(--color-text-secondary);
  opacity: 0.7;
  pointer-events: none;
}

.ds-col-ops {
  display: none;
  position: absolute;
  top: 2px;
  left: 2px;
  gap: 2px;
}

.ds-col-head:hover .ds-col-ops {
  display: flex;
}

.ds-col-ops button {
  border: none;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 3px;
  font-size: 9px;
  line-height: 1;
  padding: 2px 3px;
  cursor: pointer;
  color: var(--color-text-secondary);
}

.ds-col-ops button:hover {
  color: var(--color-primary);
}

.ds-col-ops button.danger:hover {
  color: #cf222e;
}

.ds-add-col {
  border: none !important;
  background: transparent;
  min-width: 48px !important;
  width: 48px;
}

.ds-add-col button {
  border: none;
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
  font-size: 12px;
  padding: 6px 8px;
  white-space: nowrap;
}

.ds-add-col button:hover {
  color: var(--color-primary);
}

.ds-row-del {
  display: none;
  position: absolute;
  top: 2px;
  right: 2px;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  border-radius: 3px;
  font-size: 9px;
  line-height: 1;
  padding: 2px 3px;
  cursor: pointer;
  color: var(--color-text-secondary);
}

.ds-index-col:hover .ds-row-del {
  display: block;
}

.ds-row-del:hover {
  color: #cf222e;
}

.ds-grid-empty {
  padding: 24px;
  text-align: center;
  color: var(--color-text-secondary);
  font-size: 13px;
}

.ds-editor-footer {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px 12px;
  border-top: 1px solid var(--color-border);
}

.ds-add-row {
  border: 1px dashed var(--color-border);
  background: transparent;
  color: var(--color-text);
  padding: 6px 14px;
  border-radius: 8px;
  cursor: pointer;
  font-size: 13px;
}

.ds-add-row:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}
</style>
