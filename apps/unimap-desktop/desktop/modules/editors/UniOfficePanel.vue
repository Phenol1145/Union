<script setup lang="ts">
import { downloadArtifact } from './shared'
import { ref } from 'vue'
import { FileText, Download, AlertTriangle, RotateCcw } from 'lucide-vue-next'
import {
  UniOfficeWorkbenchService,
  buildSampleDocxBytes,
  buildSamplePdfBytes,
  type UniOfficeDocumentState,
  type UniOfficeExportFormat,
  type UniOfficeLossyAssessment,
} from './unioffice'

const props = defineProps<{
  service?: UniOfficeWorkbenchService
}>()

const ownService = props.service ?? new UniOfficeWorkbenchService()
const activeDoc = ref<UniOfficeDocumentState | null>(ownService.getActiveDocument())
const draftText = ref(activeDoc.value?.rawText ?? '')
const pendingLossy = ref<UniOfficeLossyAssessment | null>(null)
const pendingTargetFormat = ref<UniOfficeExportFormat>('md')
const statusMessage = ref('')
const errorMessage = ref('')

async function openLocalFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  errorMessage.value = ''
  pendingLossy.value = null
  try {
    activeDoc.value = await ownService.openFile({
      docId: crypto.randomUUID(), fileName: file.name, content: await file.arrayBuffer(),
    })
    draftText.value = activeDoc.value.rawText
    statusMessage.value = `已导入 ${file.name}`
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
  }
}

async function openSample(kind: 'docx' | 'md' | 'pdf') {
  errorMessage.value = ''
  pendingLossy.value = null
  try {
    const existing = ownService.listDocuments().find(d => d.docId === 'office:' + ({ docx: 'sample-report.docx', md: 'notes.md', pdf: 'sample-paper.pdf' })[kind])
    if (existing) {
      activeDoc.value = ownService.reopenOffline(existing.docId)
    } else if (kind === 'docx') {
      const bytes = await buildSampleDocxBytes({ includeTable: true, includeComments: true })
      activeDoc.value = await ownService.openFile({ fileName: 'sample-report.docx', content: bytes, format: 'docx' })
    } else if (kind === 'pdf') {
      const bytes = buildSamplePdfBytes('Union Standalone PDF', ['PDF Preview Page 1', 'Fixed layout sample.'])
      activeDoc.value = await ownService.openFile({ fileName: 'sample-paper.pdf', content: bytes, format: 'pdf' })
    } else {
      activeDoc.value = await ownService.openFile({
        fileName: 'notes.md',
        content: '# 研究笔记\n\n支持离线保存与重开。',
        format: 'md',
      })
    }
    draftText.value = activeDoc.value.rawText
    statusMessage.value = `已载入 ${activeDoc.value.fileName} (修订 v${activeDoc.value.revision})`
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  }
}

function saveChanges() {
  if (!activeDoc.value) return
  errorMessage.value = ''
  try {
    activeDoc.value = ownService.updateContent(activeDoc.value.docId, {
      rawText: draftText.value,
      expectedRevision: activeDoc.value.revision,
    })
    statusMessage.value = `已保存离线副本 · 修订 v${activeDoc.value.revision}`
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  }
}

function reopenFromOffline() {
  if (!activeDoc.value) return
  errorMessage.value = ''
  try {
    activeDoc.value = ownService.reopenOffline(activeDoc.value.docId)
    draftText.value = activeDoc.value.rawText
    statusMessage.value = `已从离线缓存重开 ${activeDoc.value.fileName} (v${activeDoc.value.revision})`
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  }
}

function requestExport(targetFormat: UniOfficeExportFormat, confirmed = false) {
  if (!activeDoc.value) return
  errorMessage.value = ''
  pendingTargetFormat.value = targetFormat
  const result = ownService.exportDocument(activeDoc.value.docId, targetFormat, { confirmed })
  if (!result.exported) {
    pendingLossy.value = result.assessment
    statusMessage.value = '等待用户确认有损导出提示'
    return
  }
  downloadArtifact(result.artifact)
  pendingLossy.value = null
  statusMessage.value = `已请求下载 ${result.artifact.fileName} (SHA-256: ${result.artifact.sha256.slice(0, 12)}…)`
}
</script>

<template>
  <section class="editors-panel" data-testid="unioffice-panel" aria-label="UniOffice 文档预览与导出">
    <header class="panel-head">
      <div class="title-wrap">
        <FileText :size="15" />
        <h3>UniOffice 文档预览与离线重开</h3>
      </div>
      <div class="actions">
        <input type="file" aria-label="打开本地文档" accept=".docx,.xlsx,.pptx,.pdf,.md,.csv,.udoc" @change="openLocalFile" />
        <button type="button" class="mini-btn" data-testid="unioffice-sample-docx" @click="openSample('docx')">DOCX 样本</button>
        <button type="button" class="mini-btn" data-testid="unioffice-sample-pdf" @click="openSample('pdf')">PDF 样本</button>
        <button type="button" class="mini-btn" data-testid="unioffice-sample-md" @click="openSample('md')">MD 样本</button>
      </div>
    </header>

    <p v-if="errorMessage" class="err-box" role="alert">{{ errorMessage }}</p>
    <p v-if="statusMessage" class="status-box" data-testid="unioffice-status">{{ statusMessage }}</p>

    <div v-if="activeDoc" class="doc-body">
      <div class="meta-line">
        <select aria-label="已保存的文档" :value="activeDoc.docId" @change="activeDoc = ownService.reopenOffline(($event.target as HTMLSelectElement).value); draftText = activeDoc.rawText; pendingLossy = null">
          <option v-for="item in ownService.listDocuments()" :key="item.docId" :value="item.docId">{{ item.fileName }}</option>
        </select>
        <strong>{{ activeDoc.title }}</strong>
        <code>{{ activeDoc.format.toUpperCase() }} · v{{ activeDoc.revision }} · {{ activeDoc.offlineCached ? '离线可重开' : '在线' }}</code>
      </div>

      <textarea
        v-model="draftText"
        rows="5"
        class="doc-editor"
        data-testid="unioffice-editor"
        aria-label="文档正文内容"
      />

      <div class="actions">
        <button type="button" class="primary-btn" data-testid="unioffice-save" @click="saveChanges">保存本地修订</button>
        <button type="button" class="mini-btn" data-testid="unioffice-reopen" @click="reopenFromOffline">
          <RotateCcw :size="12" /> 离线重开
        </button>
        <button type="button" class="mini-btn" data-testid="unioffice-export-md" @click="requestExport('md', false)">
          <Download :size="12" /> 导出 Markdown
        </button>
        <button type="button" class="mini-btn" data-testid="unioffice-export-txt" @click="requestExport('txt', false)">
          <Download :size="12" /> 导出 TXT
        </button>
      </div>

      <div v-if="pendingLossy" class="lossy-prompt" role="dialog" aria-label="有损转换确认" data-testid="unioffice-lossy-prompt">
        <div class="lossy-title">
          <AlertTriangle :size="14" />
          <strong>有损格式转换提醒 ({{ pendingLossy.sourceFormat }} → {{ pendingTargetFormat }})</strong>
        </div>
        <p>{{ pendingLossy.promptMessage }}</p>
        <ul>
          <li v-for="feat in pendingLossy.lostFeatures" :key="feat">{{ feat }}</li>
        </ul>
        <div class="actions">
          <button type="button" class="primary-btn" data-testid="unioffice-confirm-lossy" @click="requestExport(pendingTargetFormat, true)">
            确认继续导出
          </button>
          <button type="button" class="mini-btn" @click="pendingLossy = null">取消</button>
        </div>
      </div>
    </div>
    <p v-else class="empty-hint">请选择 DOCX / XLSX / PPTX / PDF / MD 文档或打开内置样本。</p>
  </section>
</template>

<style scoped>
.editors-panel { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid #334155; border-radius: 8px; background: #0f172a; color: #e2e8f0; }
.panel-head { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
.title-wrap { display: flex; align-items: center; gap: 6px; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.doc-body { display: flex; flex-direction: column; gap: 8px; }
.meta-line { display: flex; justify-content: space-between; align-items: center; font-size: 12px; }
.doc-editor { width: 100%; padding: 8px; border-radius: 6px; border: 1px solid #475569; background: #1e293b; color: #f8fafc; font-family: inherit; }
.primary-btn { padding: 5px 10px; border-radius: 4px; border: 1px solid #0284c7; background: #0369a1; color: #fff; cursor: pointer; }
.mini-btn { display: inline-flex; align-items: center; gap: 4px; padding: 4px 8px; border-radius: 4px; border: 1px solid #475569; background: #1e293b; color: #e2e8f0; cursor: pointer; }
.lossy-prompt { padding: 10px; border-radius: 6px; border: 1px solid #f59e0b; background: rgba(245, 158, 11, 0.12); font-size: 12px; }
.lossy-title { display: flex; align-items: center; gap: 6px; color: #fbbf24; }
.err-box { margin: 0; padding: 6px 8px; border-radius: 4px; background: rgba(239, 68, 68, 0.15); color: #fca5a5; font-size: 12px; }
.status-box { margin: 0; font-size: 12px; color: #93c5fd; }
.empty-hint { margin: 0; font-size: 12px; color: #94a3b8; }
</style>
