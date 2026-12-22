<script setup lang="ts">
import { downloadArtifact } from './shared'
import { computed, ref } from 'vue'
import { PenTool, AlertTriangle, Download, RotateCcw } from 'lucide-vue-next'
import {
  UniDesignWorkbenchService,
  buildSampleDiagramSvg,
  type UniDesignBoardState,
  type UniDesignExportFormat,
  type UniDesignLossyAssessment,
} from './unidesign'

const props = defineProps<{
  service?: UniDesignWorkbenchService
}>()

const ownService = props.service ?? new UniDesignWorkbenchService()
const board = ref<UniDesignBoardState | null>(ownService.getActiveBoard())
const pendingLossy = ref<UniDesignLossyAssessment | null>(null)
const pendingFormat = ref<UniDesignExportFormat>('svg')
const statusMsg = ref('')
const errorMsg = ref('')

const previewSrc = computed(() =>
  board.value ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(board.value.previewSvg)}` : '',
)

async function openLocalSvg(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  errorMsg.value = ''
  pendingLossy.value = null
  try {
    board.value = ownService.importSvg({ boardId: crypto.randomUUID(), name: file.name, svgText: await file.text() }).board
    statusMsg.value = `已载入 ${file.name}`
  } catch (error) {
    errorMsg.value = error instanceof Error ? error.message : String(error)
  }
}

function openSampleBoard() {
  errorMsg.value = ''
  pendingLossy.value = null
  const existing = ownService.listBoards().find(b => b.provenance.origin === 'sample')
  if (existing) {
    board.value = ownService.reopenOffline(existing.boardId)
    return
  }
  const res = ownService.importSvg({
    name: '系统架构图',
    svgText: buildSampleDiagramSvg(),
    origin: 'sample',
    sourcePath: 'samples/architecture.svg',
  })
  board.value = res.board
  statusMsg.value = `已载入画板 ${board.value.name} (${board.value.nodes.length} 图元)`
}

function nudgeSelectedNode() {
  if (!board.value || !board.value.selectedNodeId) return
  const node = board.value.nodes.find(n => n.id === board.value!.selectedNodeId)
  if (!node) return
  errorMsg.value = ''
  try {
    board.value = ownService.editNodeConstrained(board.value.boardId, node.id, {
      x: (node.x ?? 0) + 16,
      expectedRevision: board.value.provenance.revision,
    })
    statusMsg.value = `受限编辑已对齐网格 · v${board.value.provenance.revision}`
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err)
  }
}

function reopenBoard() {
  if (!board.value) return
  errorMsg.value = ''
  board.value = ownService.reopenOffline(board.value.boardId)
  statusMsg.value = `已离线重开画板 · 来源摘要 ${board.value.provenance.sourceSha256.slice(0, 10)}…`
}

function requestExport(format: UniDesignExportFormat, confirmed = false) {
  if (!board.value) return
  pendingFormat.value = format
  const res = ownService.exportBoard(board.value.boardId, format, { confirmed })
  if (!res.exported) {
    pendingLossy.value = res.assessment
    statusMsg.value = '等待用户确认 SVG 有损导出'
    return
  }
  downloadArtifact(res.artifact)
  pendingLossy.value = null
  statusMsg.value = `已请求下载 ${res.artifact.fileName} (SHA-256: ${res.artifact.sha256.slice(0, 12)}…)`
}
</script>

<template>
  <section class="editors-panel" data-testid="unidesign-panel" aria-label="UniDesign 矢量画板">
    <header class="panel-head">
      <div class="title-wrap">
        <PenTool :size="15" />
        <h3>UniDesign SVG 预览与来源溯源</h3>
      </div>
      <input type="file" aria-label="导入 SVG" accept=".svg" @change="openLocalSvg" />
      <button type="button" class="mini-btn" data-testid="unidesign-open-sample" @click="openSampleBoard">
        打开架构图样本
      </button>
    </header>

    <p v-if="errorMsg" class="err-box" role="alert">{{ errorMsg }}</p>
    <p v-if="statusMsg" class="status-box" data-testid="unidesign-status">{{ statusMsg }}</p>

    <div v-if="board" class="board-body">
      <select aria-label="已保存的画板" :value="board.boardId" @change="board = ownService.reopenOffline(($event.target as HTMLSelectElement).value); pendingLossy = null">
        <option v-for="item in ownService.listBoards()" :key="item.boardId" :value="item.boardId">{{ item.name }}</option>
      </select>
      <img v-if="previewSrc" :src="previewSrc" :alt="board.name" class="svg-preview" data-testid="unidesign-preview" />
      <div class="provenance-card" data-testid="unidesign-provenance">
        <div><strong>来源：</strong>{{ board.provenance.origin }} · {{ board.provenance.pointerRef }}</div>
        <div><strong>原件摘要：</strong><code>{{ board.provenance.sourceSha256.slice(0, 16) }}</code> · 修订 v{{ board.provenance.revision }}</div>
        <div><strong>已修改字段：</strong>{{ board.provenance.editedFields.join(', ') || '未修改' }}</div>
      </div>

      <div class="actions">
        <button type="button" class="primary-btn" data-testid="unidesign-nudge" @click="nudgeSelectedNode">
          网格右移选中图元 (+16px)
        </button>
        <button type="button" class="mini-btn" data-testid="unidesign-reopen" @click="reopenBoard">
          <RotateCcw :size="12" /> 离线重开
        </button>
        <button type="button" class="mini-btn" data-testid="unidesign-export-svg" @click="requestExport('svg', false)">
          <Download :size="12" /> 导出 SVG
        </button>
        <button type="button" class="mini-btn" data-testid="unidesign-export-json" @click="requestExport('unidesign-json', false)">
          <Download :size="12" /> 导出工程 JSON
        </button>
      </div>

      <div v-if="pendingLossy" class="lossy-prompt" role="dialog" data-testid="unidesign-lossy-prompt">
        <div class="lossy-title">
          <AlertTriangle :size="14" />
          <strong>有损导出确认 ({{ pendingFormat }})</strong>
        </div>
        <p>{{ pendingLossy.promptMessage }}</p>
        <div class="actions">
          <button type="button" class="primary-btn" data-testid="unidesign-confirm-lossy" @click="requestExport(pendingFormat, true)">
            确认导出静态文件
          </button>
          <button type="button" class="mini-btn" @click="pendingLossy = null">取消</button>
        </div>
      </div>
    </div>
    <p v-else class="empty-hint">点击上方打开内置架构图样本或导入 SVG。</p>
  </section>
</template>

<style scoped>
.editors-panel { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid #334155; border-radius: 8px; background: #0f172a; color: #e2e8f0; }
.panel-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.title-wrap { display: flex; align-items: center; gap: 6px; }
.board-body { display: flex; flex-direction: column; gap: 8px; }
.svg-preview { max-width: 100%; border-radius: 6px; border: 1px solid #334155; background: #020617; }
.provenance-card { padding: 8px; border-radius: 6px; background: #1e293b; font-size: 12px; display: flex; flex-direction: column; gap: 3px; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; }
.primary-btn { padding: 5px 10px; border-radius: 4px; border: 1px solid #0284c7; background: #0369a1; color: #fff; cursor: pointer; }
.mini-btn { display: inline-flex; align-items: center; gap: 4px; padding: 4px 8px; border-radius: 4px; border: 1px solid #475569; background: #1e293b; color: #e2e8f0; cursor: pointer; }
.lossy-prompt { padding: 10px; border-radius: 6px; border: 1px solid #f59e0b; background: rgba(245, 158, 11, 0.12); font-size: 12px; }
.lossy-title { display: flex; align-items: center; gap: 6px; color: #fbbf24; }
.err-box { margin: 0; padding: 6px 8px; border-radius: 4px; background: rgba(239, 68, 68, 0.15); color: #fca5a5; font-size: 12px; }
.status-box { margin: 0; font-size: 12px; color: #93c5fd; }
.empty-hint { margin: 0; font-size: 12px; color: #94a3b8; }
</style>
