<template>
  <section class="data-panel" data-testid="unidata-panel" aria-label="UniData 表格编辑与写回确认">
    <header class="panel-head">
      <div class="head-title">
        <Table2 :size="15" />
        <strong>UniData · {{ activeDataset.name }} (@rev:{{ activeDataset.tensorBinding?.revision ?? 1 }})</strong>
      </div>
      <button class="btn-secondary" data-testid="unidata-reorder-btn" @click="reorderRowsAndCols">
        <ArrowUpDown :size="13" />
        <span>行列重排</span>
      </button>
    </header>

    <div class="table-wrap">
      <table class="data-grid">
        <thead>
          <tr>
            <th>行</th>
            <th v-for="col in activeDataset.columns" :key="col.id">{{ col.name }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in activeDataset.rows" :key="row.id">
            <td class="row-id">{{ row.id }}</td>
            <td v-for="col in activeDataset.columns" :key="col.id">
              <textarea
                :rows="Math.min(5, String(row.cells[col.id] ?? '').split('\n').length)"
                :value="row.cells[col.id] ?? ''"
                spellcheck="false"
                @change="onCellChange(row.id, col.id, ($event.target as HTMLTextAreaElement).value)"
              />
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="writeback-box" data-testid="writeback-section">
      <h4>Unique 制品写回预览与冲突检测</h4>
      <div class="wb-controls">
        <input
          v-model="writebackDraftText"
          type="text"
          data-testid="writeback-draft-input"
          placeholder="输入从 Unique 制品编辑后的目标值..."
        />
        <button
          class="btn-secondary"
          data-testid="writeback-preview-btn"
          :disabled="!state.lastArtifact"
          @click="handlePreviewWriteback"
        >
          预览写回
        </button>
      </div>

      <div v-if="state.writebackPreview" class="wb-preview-card" data-testid="writeback-preview-card">
        <div>
          <strong>操作号:</strong> <code>{{ state.writebackPreview.operationId }}</code> ·
          <strong>基线版本:</strong> <code>@rev:{{ state.writebackPreview.baseRevision }}</code>
        </div>
        <div><strong>拟写入值:</strong> <code>{{ state.writebackPreview.proposedValue }}</code></div>
        <div class="wb-actions">
          <button class="btn-secondary" data-testid="writeback-cancel-btn" @click="handleCancelWriteback">
            取消 (保留草稿)
          </button>
          <button class="btn-primary" data-testid="writeback-confirm-btn" @click="handleConfirmWriteback()">
            确认写回
          </button>
        </div>
      </div>

      <p v-if="wbError" class="alert-error" role="alert" data-testid="writeback-error">{{ wbError }}</p>
      <p v-if="state.lastPreservedDraft" class="alert-warn" data-testid="writeback-preserved-draft">
        已保留草稿 ({{ state.lastPreservedDraft.draftId }}): {{ state.lastPreservedDraft.reason }}
      </p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowUpDown, Table2 } from 'lucide-vue-next'
import type { DataBatchWorkbenchController } from './state'

const props = defineProps<{
  controller: DataBatchWorkbenchController
}>()

const { state } = props.controller
const activeDataset = computed(() => props.controller.getActiveDataset())
const writebackDraftText = ref('0.99')
const wbError = ref('')

function onCellChange(rowId: string, colId: string, value: string) {
  try {
    props.controller.updateCellValue(activeDataset.value.id, rowId, colId, value)
    wbError.value = ''
  } catch (err) {
    wbError.value = err instanceof Error ? err.message : String(err)
  }
}

function reorderRowsAndCols() {
  try {
    props.controller.reorderDatasetRowsAndColumns(activeDataset.value.id, true, true)
    wbError.value = ''
  } catch (err) {
    wbError.value = err instanceof Error ? err.message : String(err)
  }
}

function handlePreviewWriteback() {
  wbError.value = ''
  try {
    const ds = activeDataset.value
    props.controller.startWritebackPreview({
      nodeId: 'c0',
      editedText: writebackDraftText.value,
      datasetId: ds.id,
      rowId: ds.rows[0].id,
      columnId: ds.columns[ds.columns.length - 1].id,
    })
  } catch (err) {
    wbError.value = err instanceof Error ? err.message : String(err)
  }
}

function handleCancelWriteback() {
  wbError.value = ''
  props.controller.cancelCurrentWriteback()
}

async function handleConfirmWriteback() {
  wbError.value = ''
  try {
    await props.controller.confirmCurrentWriteback()
  } catch (err) {
    wbError.value = err instanceof Error ? err.message : String(err)
  }
}
</script>

<style scoped>
.data-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 12px;
}
.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.head-title {
  display: flex;
  align-items: center;
  gap: 6px;
}
.table-wrap {
  overflow-x: auto;
}
.data-grid {
  width: 100%;
  border-collapse: collapse;
}
.data-grid th,
.data-grid td {
  border: 1px solid var(--color-border, #e5e7eb);
  padding: 4px 6px;
  vertical-align: top;
}
.data-grid textarea {
  width: 100%;
  min-width: 120px;
  border: none;
  background: transparent;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  resize: vertical;
}
.writeback-box {
  border-top: 1px solid var(--color-border, #e5e7eb);
  padding-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.writeback-box h4 {
  margin: 0;
  font-size: 12px;
}
.wb-controls,
.wb-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.wb-controls input {
  flex: 1;
  min-width: 140px;
  padding: 5px 8px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 6px;
}
.wb-preview-card {
  border: 1px solid rgba(37, 99, 235, 0.35);
  border-radius: 6px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 10px;
  border-radius: 6px;
  font-size: 12px;
  cursor: pointer;
}
.btn-primary {
  border: none;
  background: #2563eb;
  color: #ffffff;
}
.btn-secondary {
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #1f2937);
}
.alert-error {
  margin: 0;
  color: #dc2626;
}
.alert-warn {
  margin: 0;
  color: #b45309;
}
</style>
