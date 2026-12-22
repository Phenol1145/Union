<template>
  <section class="data-panel" data-testid="unistorage-panel" aria-label="UniStorage 存储检索与 Unique 制品">
    <header class="panel-head">
      <div class="head-title">
        <Database :size="15" />
        <strong>UniStorage · 存储检索与 Unique 制品</strong>
      </div>
      <span class="status-badge" :class="{ online: ['connected', 'degraded'].includes(state.sessionSnapshot.status) }">
        {{ ['connected', 'degraded'].includes(state.sessionSnapshot.status) ? '网关在线 / 本地张量' : '离线 / 本地张量' }}
      </span>
    </header>

    <div class="search-row">
      <input
        v-model="state.searchQuery"
        type="search"
        data-testid="storage-search-input"
        placeholder="检索单元格、代码语言或 KaTeX 公式..."
        @input="controller.refreshSearch()"
      />
      <button class="btn-secondary" data-testid="storage-refresh-btn" @click="controller.refreshSearch()">
        <Search :size="13" />
        <span>检索 ({{ state.searchResults.length }})</span>
      </button>
    </div>

    <div class="cell-list" data-testid="storage-cell-list">
      <div
        v-for="cell in state.searchResults"
        :key="cell.cellKey"
        class="cell-card"
        :class="{ selected: state.selectedCellKeys.includes(cell.cellKey) }"
      >
        <div class="cell-top">
          <label class="cell-check">
            <input
              type="checkbox"
              :checked="state.selectedCellKeys.includes(cell.cellKey)"
              @change="controller.toggleCellSelection(cell.cellKey, modeFor(cell.cellKey))"
            />
            <span class="cell-col">{{ cell.columnName }}</span>
            <span class="cell-badge">{{ cell.cellType?.kind ?? cell.valueType }}</span>
          </label>
          <select
            :value="modeFor(cell.cellKey)"
            aria-label="修订引用模式"
            @change="controller.setCellSelectionMode(cell.cellKey, ($event.target as HTMLSelectElement).value as 'live' | 'frozen')"
          >
            <option value="live">@rev:live</option>
            <option value="frozen">@rev:{{ cell.revision }}</option>
          </select>
        </div>

        <pre v-if="cell.cellType?.kind === 'code'" class="code-preview"><code>{{ cell.rawText }}</code></pre>
        <div
          v-else-if="cell.cellType?.kind === 'formula'"
          class="formula-preview"
          v-html="renderDisplayMath(cell.rawText)"
        />
        <div v-else class="scalar-preview">{{ cell.rawText }}</div>

        <div class="cell-meta">
          <code class="mono">{{ modeFor(cell.cellKey) === 'frozen' ? cell.frozenPointer : cell.livePointer }}</code>
        </div>
      </div>
    </div>

    <div class="compile-bar">
      <select v-model="targetFormat" aria-label="制品输出格式" data-testid="unique-target-select">
        <option value="um">Unique .um (无损公式与代码)</option>
        <option value="html">静态 HTML</option>
        <option value="svg">静态 SVG</option>
      </select>
      <label class="loss-check">
        <input v-model="acceptFormulaLoss" type="checkbox" />
        <span>确认公式源码降级 (formula.source)</span>
      </label>
      <button
        class="btn-primary"
        data-testid="compile-unique-btn"
        :disabled="state.selectedCellKeys.length === 0"
        @click="handleCompile"
      >
        <Sparkles :size="13" />
        <span>Storage → Abstract → Unique</span>
      </button>
    </div>

    <div class="offline-bar">
      <button v-if="state.lastArtifact" class="btn-secondary" data-testid="download-unique-btn" @click="downloadUnique">下载制品</button>
      <button class="btn-secondary" data-testid="disconnect-gateway-btn" @click="controller.disconnectGatewayAndClearLiveSources()">
        <WifiOff :size="13" />
        <span>断开网关</span>
      </button>
      <button class="btn-secondary" data-testid="reopen-unique-offline-btn" @click="handleOfflineReopen">
        <FolderOpen :size="13" />
        <span>断源离线重开 Unique</span>
      </button>
    </div>

    <p v-if="localError" class="alert-error" role="alert" data-testid="unistorage-error">{{ localError }}</p>
    <p v-else-if="state.lastNotice" class="alert-ok" role="status">{{ state.lastNotice }}</p>

    <article v-if="state.reopenedArtifact" class="reopen-card" data-testid="reopened-unique-card">
      <header>
        <strong>离线已核验制品: {{ state.reopenedArtifact.artifactId }}</strong>
        <span class="cell-badge">{{ state.reopenedArtifact.target.toUpperCase() }}</span>
      </header>
      <ul class="reopen-nodes">
        <li v-for="node in state.reopenedArtifact.nodes" :key="node.id">
          <span class="cell-badge">{{ node.kind }}{{ node.language ? `:${node.language}` : '' }}</span>
          <pre v-if="node.kind === 'code'" class="code-preview"><code>{{ node.text }}</code></pre>
          <div v-else-if="node.kind === 'formula'" class="formula-preview" v-html="renderDisplayMath(node.text)" />
          <span v-else>{{ node.text }}</span>
        </li>
      </ul>
    </article>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { downloadArtifact } from '../editors/shared'
import { Database, FolderOpen, Search, Sparkles, WifiOff } from 'lucide-vue-next'
import { renderDisplayMath } from '@/utils/latex'
import type { DataBatchWorkbenchController } from './state'
import type { RevisionMode, UniqueArtifactTarget, UniqueLossCode } from './types'

const props = defineProps<{
  controller: DataBatchWorkbenchController
}>()

const { state } = props.controller
const targetFormat = ref<UniqueArtifactTarget>('um')
const acceptFormulaLoss = ref(false)
const localError = ref('')

function modeFor(cellKey: string): RevisionMode {
  return state.selectionModes[cellKey] ?? 'live'
}

function handleCompile() {
  localError.value = ''
  try {
    const acceptedLosses: UniqueLossCode[] = acceptFormulaLoss.value
      ? ['formula.source', 'code.layout']
      : []
    props.controller.compileSelectedToUnique({
      target: targetFormat.value,
      acceptedLosses,
      includeSource: true,
    })
  } catch (err) {
    localError.value = err instanceof Error ? err.message : String(err)
  }
}

function downloadUnique() {
  const artifact = state.lastArtifact
  if (!artifact) return
  downloadArtifact({
    fileName: `${artifact.artifactId}.${artifact.target}`,
    content: artifact.content,
    mimeType: 'application/octet-stream',
  })
}

function handleOfflineReopen() {
  localError.value = ''
  try {
    props.controller.reopenOfflineUnique()
  } catch (err) {
    localError.value = err instanceof Error ? err.message : String(err)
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
.status-badge {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  background: rgba(107, 114, 128, 0.14);
  color: #4b5563;
}
.status-badge.online {
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}
.search-row,
.compile-bar,
.offline-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.search-row input {
  flex: 1;
  min-width: 140px;
  padding: 5px 8px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 6px;
}
.cell-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 260px;
  overflow-y: auto;
}
.cell-card {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 6px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.cell-card.selected {
  border-color: #2563eb;
  background: rgba(37, 99, 235, 0.05);
}
.cell-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
}
.cell-check {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
}
.cell-badge {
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
  overflow-x: auto;
}
.cell-meta code {
  font-size: 10.5px;
  color: var(--color-text-secondary, #6b7280);
  word-break: break-all;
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
.alert-ok {
  margin: 0;
  color: #047857;
}
.reopen-card {
  border: 1px solid rgba(16, 185, 129, 0.35);
  border-radius: 6px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.reopen-nodes {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
</style>
