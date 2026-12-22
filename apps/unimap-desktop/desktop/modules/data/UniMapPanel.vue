<template>
  <section class="data-panel" data-testid="unimap-panel" aria-label="UniMap 导图引用与实时/固定修订">
    <header class="panel-head">
      <div class="head-title">
        <Network :size="15" />
        <strong>UniMap · {{ activeDoc.name }}</strong>
      </div>
      <button class="btn-secondary" data-testid="unimap-sync-btn" @click="syncAllViews">
        <RefreshCw :size="13" />
        <span>同步导图引用</span>
      </button>
    </header>

    <div class="pointer-check">
      <input
        v-model="state.pointerInspectInput"
        type="text"
        data-testid="unimap-pointer-input"
        placeholder="输入 unidataset://...#cell=...@rev:live 或 @rev:1 校验引用"
      />
      <button class="btn-primary" data-testid="unimap-pointer-resolve-btn" @click="controller.inspectPointer(state.pointerInspectInput)">
        解析指针
      </button>
    </div>

    <div v-if="state.pointerInspectResult" class="resolve-card" data-testid="unimap-pointer-result">
      <div>
        <strong>状态:</strong> <code>{{ state.pointerInspectResult.status }}</code> ·
        <strong>模式:</strong> <code>{{ state.pointerInspectResult.mode }}</code>
      </div>
      <div v-if="state.pointerInspectResult.value !== undefined">
        <strong>值:</strong> <code>{{ state.pointerInspectResult.value }}</code>
      </div>
      <div v-if="state.pointerInspectResult.reason" class="dim">{{ state.pointerInspectResult.reason }}</div>
    </div>

    <div class="node-list">
      <div v-for="node in activeDoc.root.children" :key="node.id" class="node-card">
        <div class="node-head">
          <strong>{{ node.id }}</strong>
          <span class="badge">
            {{ node.data?.tableView?.revision ? `固定 @rev:${node.data.tableView.revision}` : '实时 @rev:live' }}
          </span>
        </div>
        <pre v-if="node.data?.code" class="code-preview"><code>{{ node.text }}</code></pre>
        <div v-else-if="node.data?.math" class="formula-preview" v-html="renderDisplayMath(node.text)" />
        <div v-else>{{ node.text }}</div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Network, RefreshCw } from 'lucide-vue-next'
import { renderDisplayMath } from '@/utils/latex'
import { syncMapReferencesWithDatasets } from './revisionPointers'
import type { DataBatchWorkbenchController } from './state'

const props = defineProps<{
  controller: DataBatchWorkbenchController
}>()

const { state } = props.controller
const activeDoc = computed(() => props.controller.getActiveDocument())

function syncAllViews() {
  syncMapReferencesWithDatasets(activeDoc.value, props.controller.datasetAdapter.listDatasets())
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
.pointer-check {
  display: flex;
  gap: 6px;
}
.pointer-check input {
  flex: 1;
  min-width: 140px;
  padding: 5px 8px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 6px;
}
.resolve-card,
.node-card {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 6px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.node-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.badge {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
  font-size: 10.5px;
}
.code-preview {
  margin: 0;
  padding: 6px 8px;
  background: var(--color-bg-secondary, #f8fafc);
  border-radius: 4px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  white-space: pre-wrap;
}
.formula-preview {
  padding: 4px 6px;
  background: var(--color-bg-secondary, #f8fafc);
  border-radius: 4px;
}
.dim {
  color: var(--color-text-secondary, #6b7280);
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
</style>
