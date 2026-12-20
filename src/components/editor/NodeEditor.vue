<template>
  <div
    v-if="isEditing"
    class="node-editor"
    :class="{ 'node-editor-code': mode === 'code', 'node-editor-math': mode === 'math' }"
    :style="editorStyle"
  >
    <!-- 公式节点顶部标题与快捷键提示 -->
    <div v-if="mode === 'math'" class="math-editor-header" @mousedown.stop>
      <span class="math-editor-title">公式节点 (LaTeX)</span>
      <span class="math-editor-hint">Enter 换行 · ⌘/Ctrl+Enter 保存 · Esc 取消</span>
      <button
        class="code-lang-save"
        type="button"
        title="保存（⌘/Ctrl+Enter）"
        @mousedown.prevent
        @click="saveAndClose"
      >↵</button>
    </div>

    <!-- 代码块行首语言标记：输入搜索 + 回车确认 -->
    <div v-if="mode === 'code'" class="code-lang-line" @mousedown.stop>
      <span class="code-lang-tag">lang</span>
      <div class="code-lang-control">
        <input
          ref="langInputRef"
          v-model="langQuery"
          class="code-lang-input"
          type="text"
          spellcheck="false"
          autocomplete="off"
          placeholder="输入搜索语言"
          role="combobox"
          aria-controls="code-lang-menu"
          :aria-expanded="langMenuOpen"
          :aria-activedescendant="langMenuOpen && filteredLanguages.length ? `code-lang-option-${langActiveIndex}` : undefined"
          @focus="openLangMenu"
          @input="handleLangInput"
          @keydown="handleLangKeydown"
          @blur="handleLangBlur"
        />
        <div
          v-if="langMenuOpen"
          id="code-lang-menu"
          class="code-lang-menu"
          role="listbox"
          @mousedown.prevent
        >
          <button
            v-for="(lang, index) in filteredLanguages"
            :id="`code-lang-option-${index}`"
            :key="lang.value"
            class="code-lang-option"
            :class="{ active: index === langActiveIndex }"
            role="option"
            :aria-selected="index === langActiveIndex"
            @mousedown.prevent
            @click="chooseLanguage(lang)"
          >
            <span class="code-lang-option-label">{{ lang.label }}</span>
            <span class="code-lang-option-value">{{ lang.value }}</span>
          </button>
          <div v-if="filteredLanguages.length === 0" class="code-lang-empty">
            无匹配语言，回车保持当前
          </div>
        </div>
      </div>
      <button
        class="code-lang-save"
        type="button"
        title="保存（⌘/Ctrl+Enter 或 Shift+Enter）"
        @mousedown.prevent
        @click="saveAndClose"
      >↵</button>
    </div>

    <!-- 编辑区 -->
    <div class="editor-body" :class="{ 'editor-body-code': mode === 'code' }">
      <!-- 代码实时高亮层：textarea 文字透明叠在上面，两层度量严格一致 -->
      <pre
        v-if="mode === 'code' && !isComposing"
        ref="hlLayerRef"
        class="code-hl-layer"
        aria-hidden="true"
        :style="hlLayerStyle"
        v-html="codeHighlightHtml"
      ></pre>
      <textarea
        ref="textareaRef"
        v-model="editText"
        @input="handleTextareaInput"
        @blur="handleBlur"
        @keydown="handleKeyDown"
        @scroll="syncCodeScroll"
        @compositionstart="isComposing = true"
        @compositionend="isComposing = false"
        :wrap="mode === 'code' ? 'off' : 'soft'"
        :class="{ 'textarea-ime-visible': mode === 'code' && isComposing }"
        :style="textareaStyle"
        :placeholder="mode === 'code' ? '输入代码…' : mode === 'math' ? '输入 LaTeX 公式（无需 $$，支持多行 aligned / cases / matrix）…' : '支持 Markdown 和 $LaTeX$'"
      ></textarea>
    </div>

    <!-- 公式节点实时 KaTeX 预览框 -->
    <div v-if="mode === 'math'" class="math-live-preview" @mousedown.stop>
      <div class="math-live-preview-label">实时预览</div>
      <div class="math-live-preview-body" v-html="mathPreviewHtml"></div>
    </div>
    
    <!-- 实时预览：挂到画布右上角，避免挤占编辑窗口 -->
    <Teleport to="#canvas-edit-preview">
      <div
        v-if="mode !== 'math' && editText && hasSpecialFormat"
        class="edit-preview-panel"
        tabindex="-1"
        @keydown.esc.stop.prevent="cancelAndClose"
      >
        <div class="edit-preview-title">预览</div>
        <div class="edit-preview-content" v-html="previewHtml"></div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { renderMarkdown } from '@/utils/markdown'
import { renderDisplayMath } from '@/utils/latex'
import { enabledLanguages, labelOfLanguage, scoreLanguage, highlightCode, highlightVersion } from '@/utils/highlight'
import {
  beginSession,
  endSession,
  isImeComposing,
  resolveNodeEditorKeyAction,
  type ActiveEditSessionKind,
} from '@/services/editSession'

const props = defineProps<{
  isEditing: boolean
  text: string
  x: number
  y: number
  width: number
  height: number
  scale: number
  panX: number
  panY: number
  mode?: 'text' | 'code' | 'math'
  language?: string
  /** 可选指定会话类型（如 FlowCanvas 传入 'flow-node'；缺省按 mode 自动映射） */
  sessionKind?: 'node-text' | 'node-code' | 'node-math' | 'flow-node'
  /** 编辑目标节点 id，用于 EditSession 区分同一类型下不同节点切换 */
  targetId?: string
}>()

const emit = defineEmits<{
  save: [text: string]
  draft: [input: { id: string; text: string } | null]
  cancel: []
  'update:language': [language: string]
}>()

const textareaRef = ref<HTMLTextAreaElement | null>(null)
const hlLayerRef = ref<HTMLPreElement | null>(null)
const langInputRef = ref<HTMLInputElement | null>(null)
const editText = ref('')
const isLocalDirty = ref(false)
// IME 合成期间隐藏高亮层、恢复 textarea 可见文字：合成中的拼音没有 token，
// 透明文字会让用户看不到正在输入的内容
const isComposing = ref(false)

const resolvedSessionKind = computed<ActiveEditSessionKind>(
  () => props.sessionKind ?? (props.mode === 'code' ? 'node-code' : props.mode === 'math' ? 'node-math' : 'node-text'),
)
let sessionToken: number | null = null
let sessionKindRegistered: ActiveEditSessionKind | null = null
let closing = false

function releaseSession() {
  if (sessionToken !== null) {
    const token = sessionToken
    const kind = sessionKindRegistered
    sessionToken = null
    sessionKindRegistered = null
    endSession(kind ?? undefined, token)
  }
}

function handleTextareaInput() {
  isLocalDirty.value = true
}

// 行首语言标记的搜索状态：query 是显示值，filter 是实际搜索词。
// 这样点开时能看到全部语言，同时输入框仍显示当前语言标签。
const langQuery = ref('')
const langFilter = ref('')
const langMenuOpen = ref(false)
const langActiveIndex = ref(0)

function labelForLanguage(value: string | undefined): string {
  return labelOfLanguage(value || 'text')
}

const currentLanguageLabel = computed(() => labelForLanguage(props.language))

const filteredLanguages = computed(() => {
  return enabledLanguages.value
    .map(lang => ({
      ...lang,
      score: scoreLanguage(lang, langFilter.value),
    }))
    .filter(lang => Number.isFinite(lang.score))
    .sort((a, b) => a.score - b.score)
})

// ---------- 编辑窗口自适应：宽度按最长行增长（上限 600px），高度按内容自然撑开 ----------

const MIN_EDITOR_WIDTH = 220
const MAX_EDITOR_WIDTH = 600
const editorWidth = ref(MIN_EDITOR_WIDTH)
const editorHeight = ref(0)
// 高度测量瞬间置 true：textarea 临时 height:auto 让浏览器按当前宽度重排
const measuring = ref(false)

let measureCtx: CanvasRenderingContext2D | null = null
function measureTextWidth(text: string, font: string): number {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')
  if (!measureCtx) return 0
  measureCtx.font = font
  return measureCtx.measureText(text).width
}

// 编辑器位置样式：宽度跟随内容，窗口保持居中于节点上方
const editorStyle = computed(() => {
  const screenX = props.x * props.scale + props.panX - editorWidth.value / 2
  const screenY = props.y * props.scale + props.panY - (props.height * props.scale) / 2 - 4

  return {
    left: `${screenX}px`,
    top: `${screenY}px`,
    width: `${editorWidth.value}px`,
  }
})

// 文本框样式
const textareaStyle = computed(() => ({
  fontSize: `${14 * props.scale}px`,
  minHeight: `${Math.max(props.height * props.scale, 40)}px`,
  height: measuring.value
    ? 'auto'
    : editorHeight.value > 0
      ? `${editorHeight.value}px`
      : undefined,
}))

/** 依据内容重算编辑窗口尺寸：先定宽（最长行 + 内边距），再按重排后的 scrollHeight 定高 */
async function autoResize(): Promise<void> {
  if (!props.isEditing) return

  const fontSize = 14 * props.scale
  const fontFamily = props.mode === 'code' || props.mode === 'math'
    ? `'SF Mono', 'Menlo', 'Consolas', monospace`
    : `'Inter', system-ui, sans-serif`
  const longest = editText.value
    .split('\n')
    .reduce((widest, line) => Math.max(widest, measureTextWidth(line, `${fontSize}px ${fontFamily}`)), 0)
  const minW = props.mode === 'math' ? Math.max(MIN_EDITOR_WIDTH, 320) : MIN_EDITOR_WIDTH
  const nodeWidth = Math.max(props.width * props.scale, minW)
  editorWidth.value = Math.round(Math.min(Math.max(nodeWidth, longest + 28), MAX_EDITOR_WIDTH))

  measuring.value = true
  await nextTick()
  const textarea = textareaRef.value
  if (textarea) {
    const min = Math.max(props.height * props.scale, 40)
    editorHeight.value = Math.max(textarea.scrollHeight + 2, min)
  }
  measuring.value = false
}

watch(editText, () => { void autoResize() })
watch([editText, isLocalDirty], ([text, dirty]) => {
  if (dirty && props.isEditing && props.targetId && !closing) {
    emit('draft', text === props.text ? null : { id: props.targetId, text })
  }
})
watch(() => props.scale, () => { if (props.isEditing) void autoResize() })

// 代码高亮层：与 textarea 同字号/行高（inline 优先级覆盖 .node-editor-code 的 13px）
const hlLayerStyle = computed(() => ({
  fontSize: `${14 * props.scale}px`,
  lineHeight: '1.45',
}))

// 尾部补一个换行，保证最后一行光标与高亮行对齐
const codeHighlightHtml = computed(() => {
  // 引用版本号：shiki 异步就绪后重算，纯文本回落切换为着色
  void highlightVersion.value
  return highlightCode(editText.value ? `${editText.value}\n` : '', props.language || 'text')
})

/** textarea 滚动时同步高亮层（pre overflow:hidden 也可编程滚动） */
function syncCodeScroll() {
  const textarea = textareaRef.value
  const layer = hlLayerRef.value
  if (!textarea || !layer) return
  layer.scrollTop = textarea.scrollTop
  layer.scrollLeft = textarea.scrollLeft
}

watch(editText, () => nextTick(syncCodeScroll))
// IME 结束后高亮层重新挂载，需要立刻追平 textarea 的滚动位置
watch(isComposing, (composing) => {
  if (!composing) nextTick(syncCodeScroll)
})

// 语言标记：聚焦时展开全部语言并全选当前标签，直接输入即可替换
function openLangMenu() {
  langMenuOpen.value = true
  langQuery.value = currentLanguageLabel.value
  langFilter.value = ''
  const index = filteredLanguages.value.findIndex(item => item.value === (props.language || 'text'))
  langActiveIndex.value = Math.max(0, index)
  nextTick(() => langInputRef.value?.select())
}

function closeLangMenu(restore = true) {
  langMenuOpen.value = false
  langFilter.value = ''
  if (restore) langQuery.value = currentLanguageLabel.value
}

function handleLangInput() {
  langMenuOpen.value = true
  langFilter.value = langQuery.value
  langActiveIndex.value = 0
}

function moveLangActive(delta: number) {
  const total = filteredLanguages.value.length
  if (total === 0) return
  langActiveIndex.value = (langActiveIndex.value + delta + total) % total
}

function chooseLanguage(lang: { value: string; label: string }) {
  langQuery.value = lang.label
  langMenuOpen.value = false
  langFilter.value = ''
  emit('update:language', lang.value)
  nextTick(() => textareaRef.value?.focus())
}

function handleLangKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return

  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
    event.preventDefault()
    event.stopPropagation()
    saveAndClose()
    window.dispatchEvent(new CustomEvent('onelook:save-now'))
    return
  }

  if (event.key === 'Enter' && (event.shiftKey || event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    event.stopPropagation()
    saveAndClose()
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    if (!langMenuOpen.value) openLangMenu()
    moveLangActive(event.key === 'ArrowDown' ? 1 : -1)
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    const lang = filteredLanguages.value[langActiveIndex.value]
    if (lang) chooseLanguage(lang)
    return
  }
  if (event.key === 'Tab') {
    event.preventDefault()
    event.stopPropagation()
    const lang = filteredLanguages.value[langActiveIndex.value]
    if (langMenuOpen.value && lang) chooseLanguage(lang)
    else {
      closeLangMenu()
      nextTick(() => textareaRef.value?.focus())
    }
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (langMenuOpen.value) closeLangMenu()
    else cancelAndClose()
  }
}

function handleLangBlur(event: FocusEvent) {
  const related = event.relatedTarget as HTMLElement | null
  if (related?.closest('.node-editor') || related?.closest('#canvas-edit-preview')) {
    closeLangMenu()
    return
  }
  closeLangMenu()
  saveAndClose()
}

watch(() => props.language, (value) => {
  if (!langMenuOpen.value) langQuery.value = labelForLanguage(value)
})

// 只有出现完整的 Markdown/公式结构时才显示预览；单独的 * 不触发
function hasCompleteMarkdown(text: string): boolean {
  if (!text) return false
  return (
    /\$[^$\n]+\$|\$\$[\s\S]+?\$\$/.test(text) ||
    /```[\s\S]+?```|`[^`\n]+`/.test(text) ||
    /\*\*[^*\n]+\*\*|__[^_\n]+__/.test(text) ||
    /\*[^*\n]+\*|_[^_\n]+_/.test(text) ||
    /~~[^~\n]+~~/.test(text) ||
    /\[[^\]\n]+\]\([^)]+\)/.test(text) ||
    /^\s*#{1,6}\s+\S/m.test(text) ||
    /^\s*[-*+]\s+\S/m.test(text) ||
    /^\s*\d+\.\s+\S/m.test(text) ||
    /^\s*>\s+\S/m.test(text)
  )
}

// 检查是否包含特殊格式
const hasSpecialFormat = computed(() => hasCompleteMarkdown(editText.value))

// 预览 HTML
const previewHtml = computed(() => {
  return renderMarkdown(editText.value)
})

// 公式节点实时 KaTeX 预览 HTML
const mathPreviewHtml = computed(() => {
  return renderDisplayMath(editText.value, { output: 'html' })
})

// 监听编辑状态与目标节点：进入编辑注册 EditSession，退出自动释放
watch(
  [() => props.isEditing, () => props.targetId, () => props.mode],
  async ([isEditing]) => {
    if (isEditing) {
      closing = false
      editText.value = props.text
      isLocalDirty.value = false
      isComposing.value = false
      langMenuOpen.value = false
      langQuery.value = currentLanguageLabel.value
      const kind = resolvedSessionKind.value
      sessionKindRegistered = kind
      sessionToken = beginSession(
        { kind, targetId: props.targetId ?? kind, source: 'NodeEditor' },
        { commit: saveAndClose, cancel: cancelAndClose },
      )
      await nextTick()
      void autoResize()
      if (textareaRef.value) {
        textareaRef.value.focus()
        textareaRef.value.select()
      }
    } else {
      isLocalDirty.value = false
      releaseSession()
    }
  },
  { immediate: true },
)

// 外部同步 props.text：仅在非本地脏编辑态同步，避免覆盖用户输入
watch(() => props.text, (nextText) => {
  if (props.isEditing && !isLocalDirty.value && editText.value !== nextText) {
    editText.value = nextText
  }
})

// 插入格式
function insertFormat(prefix: string, suffix: string, placeholder?: string) {
  const textarea = textareaRef.value
  if (!textarea) return
  
  const start = textarea.selectionStart
  const end = textarea.selectionEnd
  const text = editText.value
  const selected = text.substring(start, end) || placeholder || ''
  
  editText.value = text.substring(0, start) + prefix + selected + suffix + text.substring(end)
  isLocalDirty.value = true
  
  nextTick(() => {
    textarea.focus()
    // 如果没有选中文本且有占位符，选中占位符
    if (start === end && placeholder) {
      textarea.setSelectionRange(start + prefix.length, start + prefix.length + placeholder.length)
    } else {
      textarea.setSelectionRange(start + prefix.length + selected.length + suffix.length, start + prefix.length + selected.length + suffix.length)
    }
  })
}

// 侧边栏「文本格式」工具栏：App.vue 路由 format-* 命令后经窗口事件送达，
// 仅在编辑态生效，对当前选区（或光标处占位符）包裹对应标记
const FORMAT_MARKS: Record<string, [string, string, string]> = {
  bold: ['**', '**', '加粗文本'],
  italic: ['*', '*', '斜体文本'],
  strike: ['~~', '~~', '删除线文本'],
  math: ['$', '$', '公式'],
}

function handleExternalFormat(e: Event) {
  if (!props.isEditing) return
  const kind = (e as CustomEvent<{ kind?: string }>).detail?.kind
  const marks = kind ? FORMAT_MARKS[kind] : undefined
  if (!marks) return
  insertFormat(marks[0], marks[1], marks[2])
}

onMounted(() => window.addEventListener('onelook:format-text', handleExternalFormat as EventListener))
onUnmounted(() => {
  window.removeEventListener('onelook:format-text', handleExternalFormat as EventListener)
  releaseSession()
})

function handleBlur(event: FocusEvent) {
  // 点击工具栏或画布右上角的预览浮层时不触发保存
  const related = event.relatedTarget as HTMLElement
  if (related?.closest('.node-editor') || related?.closest('#canvas-edit-preview')) return
  saveAndClose()
}

function handleKeyDown(event: KeyboardEvent) {
  const action = resolveNodeEditorKeyAction(
    props.mode === 'code' ? 'code' : props.mode === 'math' ? 'math' : 'text',
    event,
  )
  switch (action) {
    case 'ignore-ime':
      return
    case 'indent':
      event.preventDefault()
      event.stopPropagation()
      indentOrInsertTab()
      return
    case 'outdent':
      event.preventDefault()
      event.stopPropagation()
      outdentLines()
      return
    case 'submit':
      event.preventDefault()
      event.stopPropagation()
      saveAndClose()
      return
    case 'cancel':
      event.preventDefault()
      event.stopPropagation()
      cancelAndClose()
      return
    case 'format-bold':
      event.preventDefault()
      event.stopPropagation()
      insertFormat('**', '**')
      return
    case 'format-italic':
      event.preventDefault()
      event.stopPropagation()
      insertFormat('*', '*')
      return
    case 'save-doc':
      event.preventDefault()
      event.stopPropagation()
      saveAndClose()
      window.dispatchEvent(new CustomEvent('onelook:save-now'))
      return
    case 'newline':
    case 'passthrough':
      return
  }
}

function applyEditText(next: string, selectionStart: number, selectionEnd = selectionStart) {
  editText.value = next
  isLocalDirty.value = true
  nextTick(() => {
    const textarea = textareaRef.value
    if (!textarea) return
    textarea.focus()
    textarea.setSelectionRange(selectionStart, selectionEnd)
  })
}

/** 选区覆盖的整行范围（选区结束在行首时不包含下一行） */
function selectedLineBlock(text: string, start: number, end: number) {
  const blockStart = text.lastIndexOf('\n', start - 1) + 1
  const probe = end > start && text[end - 1] === '\n' ? end - 1 : end
  const newline = text.indexOf('\n', probe)
  const blockEnd = newline === -1 ? text.length : newline
  return { blockStart, blockEnd, lines: text.slice(blockStart, blockEnd).split('\n') }
}

function indentOrInsertTab() {
  const textarea = textareaRef.value
  if (!textarea) return
  const text = editText.value
  const start = textarea.selectionStart
  const end = textarea.selectionEnd

  // 光标态：在光标处输入一个真正的 tab
  if (start === end) {
    applyEditText(text.slice(0, start) + '\t' + text.slice(end), start + 1)
    return
  }

  // 有选区：给覆盖的每一行加一层缩进
  const { blockStart, blockEnd, lines } = selectedLineBlock(text, start, end)
  const nextBlock = lines.map(line => '\t' + line).join('\n')
  const next = text.slice(0, blockStart) + nextBlock + text.slice(blockEnd)
  applyEditText(next, blockStart, blockEnd + lines.length)
}

function outdentLines() {
  const textarea = textareaRef.value
  if (!textarea) return
  const text = editText.value
  const start = textarea.selectionStart
  const end = textarea.selectionEnd
  const collapsed = start === end
  const { blockStart, blockEnd, lines } = selectedLineBlock(text, start, end)

  let removed = 0
  const nextBlock = lines.map(line => {
    const match = line.match(/^\t|^ {1,4}/)
    if (!match) return line
    removed += match[0].length
    return line.slice(match[0].length)
  }).join('\n')
  if (removed === 0) return

  const next = text.slice(0, blockStart) + nextBlock + text.slice(blockEnd)
  if (collapsed) {
    applyEditText(next, Math.max(blockStart, start - removed))
  } else {
    applyEditText(next, blockStart, Math.max(blockStart, blockEnd - removed))
  }
}

function saveAndClose() {
  if (!props.isEditing || closing) return
  closing = true
  emit('draft', null)
  isLocalDirty.value = false
  releaseSession()
  // 保留首行缩进（Tab/空格），只去掉末尾空白；代码块与公式节点连开头空行也保留
  const value = props.mode === 'code' || props.mode === 'math'
    ? editText.value.trimEnd()
    : editText.value.replace(/^\n+/, '').trimEnd()
  if (value.trim()) {
    emit('save', value)
  } else {
    emit('cancel')
  }
}

function cancelAndClose() {
  if (!props.isEditing || closing) return
  closing = true
  emit('draft', null)
  isLocalDirty.value = false
  releaseSession()
  emit('cancel')
}
</script>

<style scoped>
.node-editor {
  position: absolute;
  z-index: 1000;
  display: flex;
  flex-direction: column;
  background: var(--color-bg);
  border: 2px solid var(--color-primary);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(59, 130, 246, 0.25);
  overflow: visible;
}

.node-editor textarea {
  width: 100%;
  padding: 10px 12px;
  border: none;
  background: transparent;
  color: var(--color-text);
  font-family: 'Inter', system-ui, sans-serif;
  resize: none;
  outline: none;
  tab-size: 4;
}

/* 编辑区容器：代码模式下 textarea 与高亮层在这里叠放 */
.editor-body {
  position: relative;
  display: flex;
  flex-direction: column;
}

.editor-body textarea {
  position: relative;
  z-index: 1;
}

.node-editor-code textarea {
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  font-size: 13px;
  line-height: 1.45;
  tab-size: 4;
  white-space: pre;
  overflow-x: auto;
}

/* 代码编辑：文字透明，只留光标和选区，内容由下方高亮层呈现 */
.node-editor-code .editor-body textarea {
  color: transparent;
  caret-color: var(--color-text);
  background: transparent;
}

.node-editor-code .editor-body textarea::selection {
  background: rgba(59, 130, 246, 0.25);
}

/* IME 合成中恢复可见文字（高亮层已隐藏，避免重影） */
.node-editor-code .editor-body textarea.textarea-ime-visible {
  color: var(--color-text);
}

/* 高亮层：与 textarea 的 padding/字体/行高/tab 完全一致才能逐字对齐 */
.code-hl-layer {
  position: absolute;
  inset: 0;
  z-index: 0;
  margin: 0;
  padding: 10px 12px;
  border: none;
  box-sizing: border-box;
  width: 100%;
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  line-height: 1.45;
  tab-size: 4;
  white-space: pre;
  overflow: hidden;
  color: var(--color-text);
  pointer-events: none;
  user-select: none;
}

/* Shiki（github-light）输出 span 级行内颜色；斜体（注释等）走类名 */
.code-hl-layer :deep(.sh-italic) { font-style: italic; }

/* 代码块行首语言标记 */
.code-lang-line {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  background: var(--color-bg-secondary);
  border-bottom: 1px solid var(--color-border);
  border-radius: 6px 6px 0 0;
  position: relative;
  z-index: 2;
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  font-size: 12px;
}

.code-lang-tag {
  flex: none;
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.5px;
  text-transform: uppercase;
  color: var(--color-text-secondary);
  user-select: none;
}

.code-lang-control {
  position: relative;
  flex: 1;
  min-width: 0;
}

.code-lang-input {
  width: 100%;
  border: none;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  padding: 2px 3px;
  border-radius: 3px;
  outline: none;
}

.code-lang-input:focus {
  background: var(--color-bg);
  box-shadow: inset 0 0 0 1px var(--color-primary);
}

.code-lang-input::placeholder {
  color: var(--color-text-secondary);
}

.code-lang-save {
  flex: none;
  border: none;
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
  padding: 2px 3px;
  border-radius: 3px;
}

.code-lang-save:hover {
  color: var(--color-primary);
  background: var(--color-bg);
}

.code-lang-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: auto;
  z-index: 30;
  min-width: 250px;
  max-width: min(360px, 80vw);
  max-height: 220px;
  overflow-y: auto;
  padding: 3px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
}

.code-lang-option {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  border: none;
  background: transparent;
  color: var(--color-text);
  text-align: left;
  padding: 5px 7px;
  border-radius: 4px;
  cursor: pointer;
  font: inherit;
}

.code-lang-option:hover,
.code-lang-option.active {
  background: var(--color-primary);
  color: white;
}

.code-lang-option-value {
  color: var(--color-text-secondary);
  font-size: 10px;
}

.code-lang-option:hover .code-lang-option-value,
.code-lang-option.active .code-lang-option-value {
  color: rgba(255, 255, 255, 0.75);
}

.code-lang-empty {
  padding: 6px 7px;
  font-size: 11px;
  color: var(--color-text-secondary);
}

.edit-preview-panel {
  pointer-events: auto;
  width: 100%;
  max-height: min(60vh, 520px);
  overflow: auto;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14);
  color: var(--color-text);
  font-size: 12px;
  line-height: 1.6;
}

.edit-preview-title {
  margin-bottom: 6px;
  color: var(--color-text-secondary);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.5px;
  text-transform: uppercase;
}

.edit-preview-content :deep(p) {
  margin: 0 0 6px;
}

.edit-preview-content :deep(p:last-child) {
  margin-bottom: 0;
}

.edit-preview-content :deep(.katex-display) {
  margin: 4px 0;
  text-align: center;
}

.edit-preview-content :deep(pre) {
  overflow-x: auto;
}

.edit-preview-content :deep(img) {
  max-width: 100%;
}

/* 公式节点编辑器样式与底部实时预览 */
.math-editor-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  background: var(--color-bg-secondary);
  border-bottom: 1px solid var(--color-border);
  border-radius: 6px 6px 0 0;
  font-size: 11px;
  user-select: none;
}

.math-editor-title {
  flex: none;
  font-weight: 600;
  color: var(--color-primary);
}

.math-editor-hint {
  flex: 1;
  min-width: 0;
  font-size: 10px;
  color: var(--color-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.node-editor-math textarea {
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  font-size: 13px;
  line-height: 1.5;
  tab-size: 2;
}

.math-live-preview {
  border-top: 1px solid var(--color-border);
  padding: 8px 12px 10px;
  background: var(--color-bg-secondary);
  border-radius: 0 0 6px 6px;
  max-height: 240px;
  overflow: auto;
}

.math-live-preview-label {
  font-size: 10px;
  font-weight: 600;
  color: var(--color-text-secondary);
  margin-bottom: 4px;
  user-select: none;
}

.math-live-preview-body {
  text-align: center;
  color: var(--color-text);
  font-size: 14px;
}

.math-live-preview-body :deep(.katex-display) {
  margin: 2px 0;
  text-align: center;
}

.math-live-preview-body :deep(.math-node-empty) {
  color: var(--color-text-secondary);
  font-size: 12px;
  font-style: italic;
}
</style>
