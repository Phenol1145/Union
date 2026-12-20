<template>
  <div class="diagram-shell">
    <header class="diagram-header">
      <button v-if="vscodeHostMode !== 'editor'" class="diagram-back" @click="handleClose">← 返回导图</button>
      <span class="diagram-title">{{ doc.name }}</span>
      <span class="diagram-type">{{ kindLabel }}</span>
      <select
        class="diagram-select"
        :value="doc.diagramKind"
        title="套用模板（23 种 Mermaid 图型）"
        @change="onKindChange($event)"
      >
        <optgroup v-for="group in kindGroups" :key="group.family.id" :label="group.family.label">
          <option v-for="s in group.specs" :key="s.kind" :value="s.kind">{{ s.displayName }} · {{ s.kind }}</option>
        </optgroup>
      </select>
      <select class="diagram-select" v-model="mermaidTheme" title="Mermaid 渲染主题">
        <option value="default">主题 default</option>
        <option value="dark">主题 dark</option>
        <option value="forest">主题 forest</option>
        <option value="neutral">主题 neutral</option>
      </select>
      <button class="diagram-tool" title="缩小" @click="zoomBy(-0.1)">−</button>
      <span class="diagram-zoom-pct">{{ Math.round(scale * 100) }}%</span>
      <button class="diagram-tool" title="放大" @click="zoomBy(0.1)">+</button>
      <button class="diagram-tool" title="适应预览区" @click="fitView">适应</button>
      <button class="diagram-tool" title="重置缩放与平移" @click="resetView">重置</button>
      <span class="diagram-hint">拖拽平移 · 滚轮缩放</span>
      <button class="diagram-tool" title="复制全部源码" @click="copySource">复制源码</button>
      <button class="diagram-tool" title="导出 .mmd 图源" @click="exportMmd">导出 .mmd</button>
      <button class="diagram-tool" title="导出 SVG 矢量图" :disabled="!svgHtml" @click="exportSvg">导出 SVG</button>
      <span class="diagram-save">{{ saveLabel }}</span>
    </header>

    <div class="diagram-body">
      <!-- 源码栏：双层 Overlay 语法高亮 + 行号同步 -->
      <div class="diagram-source-pane">
        <div ref="gutterRef" class="diagram-gutter">{{ gutterText }}</div>
        <div class="diagram-editor-wrap">
          <pre v-show="!isComposing" ref="highlightingRef" class="diagram-highlighting" aria-hidden="true"><code class="diagram-highlighting-code" v-html="highlightedDsl"></code></pre>
          <textarea
            ref="sourceRef"
            class="diagram-source"
            :class="{ 'is-composing': isComposing }"
            :value="dsl"
            spellcheck="false"
            wrap="off"
            placeholder="输入 Mermaid 源码，右侧实时预览..."
            @focus="handleSourceFocus"
            @blur="handleSourceBlur"
            @compositionstart="handleCompositionStart"
            @compositionend="handleCompositionEnd"
            @input="onSourceInput($event)"
            @scroll="syncSourceScroll"
            @keydown="handleSourceKeydown"
          ></textarea>
        </div>
        <div class="diagram-syntax" :class="renderError ? 'err' : 'ok'">
          {{ renderError ? '语法错误（预览保留上次有效渲染）' : '语法 OK' }}
        </div>
      </div>

      <!-- 动态实时预览：拖拽平移 + 滚轮缩放 -->
      <div
        ref="stageRef"
        class="diagram-stage"
        @mousedown="handleStageMouseDown"
        @mousemove="handleStageMouseMove"
        @mouseup="handleStageMouseUp"
        @wheel.prevent="handleWheel"
      >
        <div
          class="mermaid-svg-host"
          :style="{ transform: `translate(${panX}px, ${panY}px) scale(${scale})` }"
          v-html="svgHtml"
        ></div>
        <div v-if="renderError" class="diagram-error-pill" @mousedown.stop>
          <pre class="diagram-error-detail">{{ renderError }}</pre>
        </div>
        <div v-if="rendering" class="diagram-rendering">渲染中…</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import mermaid from 'mermaid'
import type { MermaidDiagramDocument } from '@/types'
import { documentService } from '@/services/db'
import { documentKey } from '@/services/dirtyTracker'
import { vscodeHostMode } from '@/services/vscodeVol'
import { getMermaidStudioSpec, groupMermaidSpecsByFamily } from '@/types'
import { beginSession, endSession, isImeComposing } from '@/services/editSession'
import { highlightMermaid } from './mermaidHighlight'

/**
 * Mermaid 实时编辑画布（仿官方 mermaid.live）：
 * 左侧源码栏 + 右侧动态实时预览（~150ms 防抖渲染，语法错误保留上次有效 SVG）
 */

const props = defineProps<{ document: MermaidDiagramDocument }>()
const emit = defineEmits<{
  close: []
  'update:document': [document: MermaidDiagramDocument]
}>()

// ---------- 文档与 DSL 状态 ----------

const doc = ref<MermaidDiagramDocument>(JSON.parse(JSON.stringify(props.document)))
const dsl = ref(props.document.dsl ?? '')
const isComposing = ref(false)
let sourceSessionToken: number | null = null

function releaseSourceSession() {
  if (sourceSessionToken !== null) {
    const token = sourceSessionToken
    sourceSessionToken = null
    endSession('diagram-source', token)
  }
}

function getLatestDocument(): MermaidDiagramDocument {
  doc.value.dsl = dsl.value
  return JSON.parse(JSON.stringify(doc.value))
}

function emitDocumentSnapshot(): void {
  doc.value.dsl = dsl.value
  emit('update:document', JSON.parse(JSON.stringify(doc.value)))
}

watch(
  () => props.document,
  (next) => {
    if (!next) return
    if (
      next.id === doc.value.id &&
      next.dsl === dsl.value &&
      next.diagramKind === doc.value.diagramKind &&
      next.name === doc.value.name
    ) {
      return
    }
    doc.value = JSON.parse(JSON.stringify(next))
    dsl.value = next.dsl ?? ''
  },
)

watch(
  () => props.document.name,
  (name) => {
    if (name && doc.value.name !== name) doc.value.name = name
  },
)

// ---------- 图类型 / 模板 ----------

const spec = computed(() => getMermaidStudioSpec(doc.value.diagramKind))
const kindLabel = computed(() => spec.value?.displayName ?? doc.value.diagramKind)
const kindGroups = computed(() => groupMermaidSpecsByFamily())

function onKindChange(event: Event): void {
  const select = event.target as HTMLSelectElement
  const kind = select.value
  if (kind === doc.value.diagramKind) return
  const nextSpec = getMermaidStudioSpec(kind)
  if (!nextSpec) return
  const pristine = dsl.value.trim() === spec.value?.starterDsl.trim()
  if (!pristine && !window.confirm(`切换为「${nextSpec.displayName}」将套用模板并覆盖当前图源，确定继续？`)) {
    select.value = doc.value.diagramKind
    return
  }
  doc.value.diagramKind = kind
  dsl.value = nextSpec.starterDsl
  doc.value.updatedAt = Date.now()
  emitDocumentSnapshot()
  scheduleSave()
}

// ---------- Mermaid 渲染（主题可选，语法错误保留上次有效 SVG） ----------

const MERMAID_RENDER_THEMES = ['default', 'dark', 'forest', 'neutral'] as const
const mermaidTheme = ref<(typeof MERMAID_RENDER_THEMES)[number]>('default')

const svgHtml = ref('')
const renderError = ref('')
const rendering = ref(false)

let renderSeq = 0
let renderTimer: number | null = null

async function renderDsl(): Promise<void> {
  const source = dsl.value.trim()
  if (!source) {
    renderError.value = ''
    svgHtml.value = ''
    return
  }
  const seq = ++renderSeq
  rendering.value = true
  try {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'loose',
      theme: mermaidTheme.value,
    })
    // 先做语法校验（抑制错误渲染），非法时保留上次有效 SVG 并展示错误提示
    const check = await mermaid.parse(source, { suppressErrors: true })
    if (check === undefined) throw new Error('Mermaid 语法无法解析')
    const { svg } = await mermaid.render(`mermaid-diagram-${seq}`, source)
    if (seq !== renderSeq) return
    svgHtml.value = svg
    renderError.value = ''
  } catch (err) {
    if (seq !== renderSeq) return
    renderError.value = err instanceof Error ? err.message : String(err)
  } finally {
    if (seq === renderSeq) rendering.value = false
  }
}

function scheduleRender(): void {
  if (renderTimer) clearTimeout(renderTimer)
  renderTimer = window.setTimeout(() => {
    renderTimer = null
    void renderDsl()
  }, 150)
}

watch(dsl, () => {
  doc.value.dsl = dsl.value
  doc.value.updatedAt = Date.now()
  emitDocumentSnapshot()
  scheduleRender()
  scheduleSave()
})

watch(mermaidTheme, () => {
  void renderDsl()
})

// ---------- 源码栏：行号同步 / 语法高亮 / IME 显隐 / Tab 缩进 ----------

const sourceRef = ref<HTMLTextAreaElement | null>(null)
const gutterRef = ref<HTMLDivElement | null>(null)
const highlightingRef = ref<HTMLElement | null>(null)

const gutterText = computed(() => {
  const total = Math.max(dsl.value.split(/\r\n?|\n/).length, 1)
  return Array.from({ length: total }, (_, i) => i + 1).join('\n')
})

/** 底层高亮层 HTML（尾部零宽空格对齐末行换行） */
const highlightedDsl = computed(() => highlightMermaid(dsl.value) + '\u200b')

function handleSourceFocus(): void {
  sourceSessionToken = beginSession(
    { kind: 'diagram-source', targetId: doc.value.id, source: 'MermaidDiagramCanvas' },
    {
      commit: () => {
        emitDocumentSnapshot()
        releaseSourceSession()
      },
      cancel: () => {
        releaseSourceSession()
        sourceRef.value?.blur()
      },
    },
  )
}

function handleSourceBlur(): void {
  isComposing.value = false
  emitDocumentSnapshot()
  releaseSourceSession()
}

function handleCompositionStart(): void {
  isComposing.value = true
}

function handleCompositionEnd(event: Event): void {
  isComposing.value = false
  const target = event.target as HTMLTextAreaElement | null
  if (target && target.value !== dsl.value) {
    dsl.value = target.value
  }
  void nextTick(syncSourceScroll)
}

function onSourceInput(event: Event): void {
  dsl.value = (event.target as HTMLTextAreaElement).value
}

/** 顶层 textarea 滚动 → 底层高亮层与行号槽同步 */
function syncSourceScroll(): void {
  if (gutterRef.value && sourceRef.value) gutterRef.value.scrollTop = sourceRef.value.scrollTop
  if (highlightingRef.value && sourceRef.value) {
    highlightingRef.value.scrollTop = sourceRef.value.scrollTop
    highlightingRef.value.scrollLeft = sourceRef.value.scrollLeft
  }
}

function handleSourceKeydown(event: KeyboardEvent): void {
  if (isImeComposing(event)) return
  if (event.key !== 'Tab') return
  event.preventDefault()
  const el = sourceRef.value
  if (!el) return
  const start = el.selectionStart
  const end = el.selectionEnd
  el.value = `${el.value.slice(0, start)}  ${el.value.slice(end)}`
  el.selectionStart = el.selectionEnd = start + 2
  dsl.value = el.value
}

// ---------- 平移 / 缩放 ----------

const stageRef = ref<HTMLDivElement | null>(null)
const panX = ref(0)
const panY = ref(0)
const scale = ref(1)

let panning = false
let panStart = { x: 0, y: 0, panX: 0, panY: 0 }

function zoomBy(delta: number): void {
  scale.value = Math.min(3, Math.max(0.2, +(scale.value + delta).toFixed(2)))
}

function handleStageMouseDown(event: MouseEvent) {
  if (event.button !== 0) return
  if ((event.target as Element).closest('.diagram-error-pill')) return
  panning = true
  panStart = { x: event.clientX, y: event.clientY, panX: panX.value, panY: panY.value }
}

function handleStageMouseMove(event: MouseEvent) {
  if (!panning) return
  panX.value = panStart.panX + (event.clientX - panStart.x)
  panY.value = panStart.panY + (event.clientY - panStart.y)
}

function handleStageMouseUp() {
  panning = false
}

function handleWheel(event: WheelEvent) {
  const delta = event.deltaY > 0 ? -0.1 : 0.1
  const next = Math.min(3, Math.max(0.2, +(scale.value + delta).toFixed(2)))
  // 围绕光标缩放：先平移补偿，保持鼠标下的内容点不动
  const rect = stageRef.value?.getBoundingClientRect()
  if (rect) {
    const cx = event.clientX - rect.left
    const cy = event.clientY - rect.top
    const ratio = next / scale.value
    panX.value = cx - (cx - panX.value) * ratio
    panY.value = cy - (cy - panY.value) * ratio
  }
  scale.value = next
}

function resetView() {
  scale.value = 1
  panX.value = 0
  panY.value = 0
}

function fitView() {
  const stage = stageRef.value
  const svg = stage?.querySelector('.mermaid-svg-host svg') as SVGSVGElement | null
  if (!stage || !svg) return
  const vb = svg.viewBox.baseVal
  const w = vb && vb.width ? vb.width : svg.clientWidth || 800
  const h = vb && vb.height ? vb.height : svg.clientHeight || 600
  const fit = Math.min((stage.clientWidth - 48) / w, (stage.clientHeight - 48) / h, 2)
  scale.value = +Math.max(0.2, fit).toFixed(2)
  panX.value = 0
  panY.value = 0
}

// ---------- 复制 / 导出 ----------

function safeFileName(name: string): string {
  return (name || 'diagram').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'diagram'
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function exportSvg(): void {
  if (!svgHtml.value) return
  downloadBlob(new Blob([svgHtml.value], { type: 'image/svg+xml;charset=utf-8' }), `${safeFileName(doc.value.name)}.svg`)
}

function exportMmd(): void {
  downloadBlob(new Blob([dsl.value], { type: 'text/plain;charset=utf-8' }), `${safeFileName(doc.value.name)}.mmd`)
}

function copySource(): void {
  void navigator.clipboard?.writeText(dsl.value)
}

// ---------- 保存 ----------

const saveLabel = ref('已保存')
let saveTimer: number | null = null

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer)
  saveLabel.value = '未保存'
  saveTimer = window.setTimeout(async () => {
    saveTimer = null
    saveLabel.value = '保存中…'
    const snapshot = getLatestDocument()
    try {
      await documentService.save(snapshot)
      if (documentKey(snapshot) === documentKey(doc.value)) saveLabel.value = '已保存'
    } catch { saveLabel.value = '保存失败' }
  }, 800)
}

async function handleClose() {
  if (saveTimer) clearTimeout(saveTimer)
  doc.value.dsl = dsl.value
  doc.value.updatedAt = Date.now()
  emitDocumentSnapshot()
  const snapshot = getLatestDocument()
  try {
    await documentService.save(snapshot)
    if (documentKey(snapshot) !== documentKey(doc.value)) return
  } catch {
    saveLabel.value = '保存失败'
    return
  }
  releaseSourceSession()
  emit('close')
}

function handleDocSaved(event: Event): void {
  const detail = (event as CustomEvent<{ doc?: MermaidDiagramDocument }>).detail
  if (detail?.doc && documentKey(detail.doc) === documentKey(doc.value)) {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    saveLabel.value = '已保存'
  }
}

defineExpose({ getLatestDocument })

onMounted(() => {
  document.body.dataset.surface = 'diagram'
  window.addEventListener('onelook:doc-saved', handleDocSaved as EventListener)
  void renderDsl()
})

onUnmounted(() => {
  delete document.body.dataset.surface
  window.removeEventListener('onelook:doc-saved', handleDocSaved as EventListener)
  releaseSourceSession()
  if (saveTimer) clearTimeout(saveTimer)
  if (renderTimer) clearTimeout(renderTimer)
})
</script>

<style scoped>
.diagram-shell {
  position: fixed;
  inset: 0;
  z-index: 2200;
  display: flex;
  flex-direction: column;
  background: var(--color-bg);
}

.diagram-header {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 46px;
  padding: 0 14px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-bg);
  overflow-x: auto;
}

.diagram-back {
  border: 1px solid var(--color-border);
  background: var(--color-bg-secondary);
  color: var(--color-text);
  border-radius: 6px;
  font-size: 12px;
  padding: 4px 10px;
  cursor: pointer;
  white-space: nowrap;
}

.diagram-back:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.diagram-title {
  font-weight: 600;
  font-size: 14px;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.diagram-type {
  font-size: 11px;
  padding: 1px 8px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--color-primary) 14%, transparent);
  color: var(--color-primary);
  white-space: nowrap;
}

.diagram-select {
  border: 1px solid var(--color-border);
  background: var(--color-bg-secondary);
  color: var(--color-text);
  border-radius: 6px;
  font-size: 12px;
  padding: 3px 6px;
  cursor: pointer;
  white-space: nowrap;
}

.diagram-select:hover {
  border-color: var(--color-primary);
}

.diagram-zoom-pct {
  min-width: 44px;
  text-align: center;
  font-size: 11px;
  color: var(--color-text-secondary);
}

.diagram-hint {
  flex: 1;
  text-align: right;
  font-size: 11px;
  color: var(--color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 80px;
}

.diagram-tool {
  border: 1px solid var(--color-border);
  background: var(--color-bg-secondary);
  color: var(--color-text);
  border-radius: 6px;
  font-size: 12px;
  padding: 4px 10px;
  cursor: pointer;
  white-space: nowrap;
}

.diagram-tool:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.diagram-tool:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.diagram-save {
  font-size: 11px;
  color: #16a34a;
  white-space: nowrap;
}

.diagram-body {
  flex: 1;
  display: flex;
  min-height: 0;
}

/* ---------- 源码栏 ---------- */

.diagram-source-pane {
  flex: none;
  width: 40%;
  min-width: 200px;
  display: flex;
  position: relative;
  border-right: 1px solid var(--color-border);
}

.diagram-gutter {
  flex: none;
  width: 44px;
  padding: 10px 6px 34px 0;
  text-align: right;
  color: var(--color-text-secondary);
  opacity: 0.75;
  font-family: 'SF Mono', Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre;
  overflow: hidden;
  user-select: none;
  border-right: 1px solid var(--color-border);
  background: color-mix(in srgb, var(--color-bg) 94%, #888);
}

.diagram-editor-wrap {
  flex: 1;
  position: relative;
  min-width: 0;
}

/* 双层 Overlay：底层高亮层与顶层透明文字 textarea 字体/字号/行高/内边距完全一致 */
.diagram-highlighting,
.diagram-source {
  font-family: 'SF Mono', Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
  padding: 10px 10px 34px 10px;
  white-space: pre;
  tab-size: 2;
  box-sizing: border-box;
}

.diagram-highlighting {
  position: absolute;
  inset: 0;
  margin: 0;
  border: none;
  overflow: hidden;
  color: var(--color-text);
  background: transparent;
  pointer-events: none;
}

.diagram-highlighting code {
  display: block;
  font: inherit;
}

.diagram-source {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  resize: none;
  border: none;
  outline: none;
  background: transparent;
  color: transparent;
  caret-color: var(--color-text);
  overflow: auto;
}

/* IME 组合态恢复可见文字（高亮层已隐藏），保证中文拼音清晰可见 */
.diagram-source.is-composing {
  color: var(--color-text);
}

.diagram-source::selection {
  background: rgba(55, 148, 255, 0.3);
  color: transparent;
}

/* Mermaid 语法着色（与 vscode-unimap webview 同一套 tok-* 规则） */
.diagram-highlighting :deep(.tok-comment) {
  color: #6a9955;
}

.diagram-highlighting :deep(.tok-keyword) {
  color: #c586c0;
  font-weight: bold;
}

.diagram-highlighting :deep(.tok-control) {
  color: #569cd6;
}

.diagram-highlighting :deep(.tok-arrow) {
  color: #dcdcaa;
}

.diagram-highlighting :deep(.tok-string) {
  color: #ce9178;
}

.diagram-highlighting :deep(.tok-number) {
  color: #b5cea8;
}

.diagram-highlighting :deep(.tok-bracket) {
  color: #ffd700;
}

.diagram-highlighting :deep(.tok-color) {
  color: var(--color-text);
}

.diagram-syntax {
  position: absolute;
  left: 10px;
  bottom: 8px;
  font-size: 11px;
  border-radius: 8px;
  padding: 2px 10px;
  pointer-events: none;
}

.diagram-syntax.ok {
  color: #16a34a;
}

.diagram-syntax.err {
  color: #dc2626;
  background: rgba(252, 165, 165, 0.16);
}

/* ---------- 实时预览 ---------- */

.diagram-stage {
  position: relative;
  flex: 1;
  overflow: hidden;
  cursor: grab;
  background-image:
    linear-gradient(color-mix(in srgb, var(--color-border) 45%, transparent) 1px, transparent 1px),
    linear-gradient(90deg, color-mix(in srgb, var(--color-border) 45%, transparent) 1px, transparent 1px);
  background-size: 24px 24px;
}

.diagram-stage:active {
  cursor: grabbing;
}

.mermaid-svg-host {
  position: absolute;
  top: 50%;
  left: 50%;
  transform-origin: 0 0;
  display: inline-block;
}

.mermaid-svg-host :deep(svg) {
  max-width: none;
  display: block;
}

.diagram-error-pill {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  max-width: calc(100% - 28px);
  max-height: 170px;
  overflow: auto;
  padding: 8px 14px;
  border-radius: 8px;
  background: rgba(254, 242, 242, 0.95);
  border: 1px solid #fca5a5;
  color: #b91c1c;
  font-size: 12px;
}

.diagram-error-detail {
  margin: 0;
  white-space: pre-wrap;
  font-family: 'SF Mono', Menlo, monospace;
  font-size: 11px;
}

.diagram-rendering {
  position: absolute;
  top: 10px;
  right: 12px;
  font-size: 11px;
  color: var(--color-text-secondary);
}
</style>
