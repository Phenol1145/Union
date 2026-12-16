<template>
  <Teleport to="#canvas-edit-preview">
    <div
      v-if="open"
      ref="panelRef"
      class="gv-preview"
      tabindex="-1"
      @keydown="handlePanelKeydown"
    >
      <div class="gvp-tabs" @mousedown.prevent>
        <button
          class="gvp-tab"
          :class="{ active: tab === 'sim' }"
          @click="switchTab('sim')"
        >模拟</button>
        <button
          class="gvp-tab"
          :class="{ active: tab === 'def' }"
          @click="switchTab('def')"
        >定义</button>
        <span class="gvp-title">{{ graphName || '图视图' }}</span>
        <button class="gvp-close" title="关闭（Esc）" @click.stop="emit('close')">×</button>
      </div>

      <!-- [模拟]：只读跑图状态 + 暂停 + 种子重生成 -->
      <div v-if="tab === 'sim'" class="gvp-sim">
        <div class="gvp-row">
          <span class="gvp-state" :class="snap?.simState ?? 'running'">
            {{ snap?.paused ? '⏸ 已暂停' : snap?.simState === 'sleeping' ? '⏸ 休眠' : '▶ 运行中' }}
          </span>
          <span class="gvp-meta">{{ snap?.nodeCount ?? '–' }} 粒子 · 动能 {{ (snap?.energy ?? 0).toFixed(4) }}</span>
        </div>
        <div class="gvp-row">
          <button class="gvp-btn" @click.stop="api?.togglePause()">
            {{ snap?.paused ? '继续（Space）' : '暂停（Space）' }}
          </button>
          <button
            class="gvp-btn"
            title="随机种子 = 粒子初始位置的随机初始化：换种子按新种子重新散布粒子（sink 位置不受影响）"
            @click.stop="api?.rerollDefinitionSeed()"
          >🎲 重新散布粒子（种子 {{ snap?.seed ?? '—' }}）</button>
        </div>
        <div v-if="defErrorNow" class="gvp-error" :title="defErrorNow">⚠ {{ defErrorNow }}</div>
        <div v-else-if="parseOkInfo" class="gvp-ok">{{ parseOkInfo }}</div>
      </div>

      <!-- [定义]：YAML 文本域编辑（等宽 + 行号 gutter；300ms 防抖，合法才应用） -->
      <div v-else class="gvp-def">
        <div class="gvp-editor" @mousedown.stop>
          <pre ref="gutterRef" class="gvp-gutter" aria-hidden="true">{{ gutterText }}</pre>
          <textarea
            ref="textareaRef"
            v-model="draft"
            class="gvp-yaml"
            spellcheck="false"
            wrap="off"
            @focus="handleYamlFocus"
            @blur="handleYamlBlur"
            @scroll="syncGutter"
            @keydown="handleYamlKeydown"
          ></textarea>
        </div>
        <div v-if="draftError" class="gvp-error">⚠ {{ draftError }}</div>
        <div v-else class="gvp-ok">✓ 定义合法{{ appliedHint ? '，已应用' : '' }}</div>
        <div v-if="legacyHint" class="gvp-hint">{{ legacyHint }}</div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { parseGraphDefinition } from '@/services/graphDefinition'
import { beginSession, endSession, isImeComposing } from '@/services/editSession'

/** GraphViewNode defineExpose 的预览 API */
export interface GvPreviewApi {
  togglePause: () => void
  rerollDefinitionSeed: () => void
  snapshot: () => {
    paused: boolean
    simState: 'running' | 'sleeping'
    energy: number
    defError: string | null
    seed: number | null
    nodeCount: number
  }
}

const props = defineProps<{
  open: boolean
  nodeId?: string
  initialTab: 'sim' | 'def'
  graphName?: string
  /** 节点当前 definition（可能为空 = 旧式节点） */
  definition: string
  /** 旧式结构化选取提示（edgeTypeIds 无 schema 对应，仍在生效） */
  legacyEdgeTypeIds?: string[]
  api: GvPreviewApi | null
}>()

const emit = defineEmits<{
  /** 合法 YAML 防抖后写回节点数据 */
  apply: [text: string]
  close: []
  /** 页签切换同步给父级（gvPreview.tab 保持当前页签，Shift+D 才能可靠聚焦 [定义]） */
  'tab-change': [tab: 'sim' | 'def']
}>()

const tab = ref<'sim' | 'def'>(props.initialTab)
const panelRef = ref<HTMLDivElement | null>(null)
const textareaRef = ref<HTMLTextAreaElement | null>(null)
const draft = ref(props.definition)
const appliedHint = ref(false)
let yamlSessionToken: number | null = null

function releaseYamlSession() {
  if (yamlSessionToken !== null) {
    const token = yamlSessionToken
    yamlSessionToken = null
    endSession('graph-yaml', token)
  }
}

const legacyHint = computed(() =>
  !props.definition.trim() && props.legacyEdgeTypeIds?.length
    ? `旧式选取仍生效：edgeTypeIds = [${props.legacyEdgeTypeIds.join(', ')}]`
    : '',
)

// ---------- 页签切换 / 聚焦 ----------

/** 用户点页签：内部切换 + 上报父级（gvPreview.tab 跟随，后续 Shift+D 才是可靠的状态变更） */
function switchTab(t: 'sim' | 'def') {
  if (tab.value === 'def' && t !== 'def') {
    commitYamlSession()
  }
  tab.value = t
  emit('tab-change', t)
  if (t === 'def') nextTick(() => textareaRef.value?.focus())
}

function focusDefTab() {
  switchTab('def')
}

watch(() => props.initialTab, (t) => {
  if (t === tab.value) return
  if (t === 'def') focusDefTab()
  else switchTab('sim')
})

watch(() => props.open, (o) => {
  if (o) {
    tab.value = props.initialTab
    draft.value = props.definition
    appliedHint.value = false
    // 不自动聚焦：预览是被动观察面，抢焦点会破坏「双击进编辑态」的 canvas 键盘流（Space 暂停等）
  }
})

onMounted(() => {
  // 同理：挂载不抢焦点；用户点 [定义] 页签或文本域时自然聚焦
})

// 外部写回（种子重生成等）同步草稿；编辑焦点在文本域时不打断
watch(() => props.definition, (text) => {
  if (document.activeElement !== textareaRef.value) draft.value = text
})

// ---------- 解析与防抖应用 ----------

const parsedDraft = computed(() => parseGraphDefinition(draft.value))
const draftError = computed(() => (parsedDraft.value.ok ? null : parsedDraft.value.error))
const defErrorNow = computed(() => props.api?.snapshot().defError ?? null)

const parseOkInfo = computed(() => {
  if (tab.value !== 'sim') return ''
  const r = parseGraphDefinition(props.definition)
  if (!r.ok) return ''
  const parts: string[] = []
  if (r.def.domain) parts.push('domain 过滤')
  if (r.def.forces?.preset) parts.push(`预设 ${r.def.forces.preset}`)
  if (r.def.forces?.edges) parts.push(`${Object.keys(r.def.forces.edges).length} 边型覆盖`)
  if (r.def.sinks?.length) parts.push(`${r.def.sinks.length} sinks`)
  if (r.def.seed !== undefined) parts.push(`seed ${r.def.seed}`)
  return parts.length ? `定义：${parts.join(' · ')}` : '定义：（空 = 缺省）'
})

let applyTimer: number | undefined

function applyDraftNow(): boolean {
  if (applyTimer !== undefined) {
    clearTimeout(applyTimer)
    applyTimer = undefined
  }
  if (!parsedDraft.value.ok) return false
  if (draft.value !== props.definition) {
    emit('apply', draft.value)
  }
  appliedHint.value = true
  return true
}

function handleYamlFocus() {
  yamlSessionToken = beginSession(
    { kind: 'graph-yaml', targetId: props.nodeId ?? 'graph-yaml', source: 'GraphViewPreview' },
    { commit: commitYamlSession, cancel: cancelYamlSession },
  )
}

function handleYamlBlur() {
  commitYamlSession()
}

function commitYamlSession() {
  applyDraftNow()
  releaseYamlSession()
}

function cancelYamlSession() {
  if (applyTimer !== undefined) {
    clearTimeout(applyTimer)
    applyTimer = undefined
  }
  draft.value = props.definition
  releaseYamlSession()
}

function handleYamlKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    event.stopPropagation()
    applyDraftNow()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    exitEditFocus()
  }
}

watch(draft, () => {
  appliedHint.value = false
  if (applyTimer !== undefined) clearTimeout(applyTimer)
  applyTimer = window.setTimeout(() => {
    applyTimer = undefined
    if (parsedDraft.value.ok) {
      if (draft.value !== props.definition) {
        emit('apply', draft.value)
        appliedHint.value = true
      }
    }
  }, 300)
})
onUnmounted(() => {
  if (applyTimer !== undefined) clearTimeout(applyTimer)
  commitYamlSession()
})

// ---------- 行号 gutter ----------

const gutterText = computed(() => {
  const n = draft.value.split('\n').length
  return Array.from({ length: Math.max(n, 1) }, (_, i) => i + 1).join('\n')
})

const gutterRef = ref<HTMLPreElement | null>(null)
function syncGutter() {
  const ta = textareaRef.value
  const g = gutterRef.value
  if (ta && g) g.scrollTop = ta.scrollTop
}

// ---------- Esc 分层：编辑中 → 退出编辑态（blur + 聚焦面板）；再按 → 关面板 ----------

function exitEditFocus() {
  commitYamlSession()
  textareaRef.value?.blur()
  panelRef.value?.focus()
}

function handlePanelKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}

// ---------- [模拟] 快照轮询 ----------

const snap = ref<ReturnType<GvPreviewApi['snapshot']> | null>(null)
let pollTimer: number | undefined
onMounted(() => {
  pollTimer = window.setInterval(() => {
    if (tab.value === 'sim' && props.open) snap.value = props.api?.snapshot() ?? null
  }, 500)
})
onUnmounted(() => { if (pollTimer !== undefined) clearInterval(pollTimer) })
</script>

<style scoped>
.gv-preview {
  pointer-events: auto;
  width: 100%;
  max-height: min(70vh, 560px);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14);
  color: var(--color-text);
  font-size: 12px;
  overflow: hidden;
  outline: none;
}

.gvp-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-bg-secondary);
  flex: none;
}

.gvp-tab {
  border: 1px solid transparent;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 11px;
  padding: 2px 10px;
  border-radius: 6px;
  cursor: pointer;
}

.gvp-tab.active {
  background: var(--color-bg);
  border-color: var(--color-border);
  color: var(--color-text);
  font-weight: 600;
}

.gvp-title {
  margin-left: 8px;
  font-size: 10px;
  color: var(--color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gvp-close {
  margin-left: auto;
  border: none;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 14px;
  cursor: pointer;
  padding: 0 4px;
  border-radius: 4px;
}

.gvp-close:hover { color: var(--color-primary); }

.gvp-sim {
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
}

.gvp-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.gvp-state.sleeping { color: var(--color-text-secondary); }

.gvp-meta {
  font-size: 10px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.gvp-btn {
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  color: var(--color-text);
  border-radius: 6px;
  padding: 3px 10px;
  font-size: 11px;
  cursor: pointer;
}

.gvp-btn:hover { border-color: var(--color-primary); color: var(--color-primary); }

.gvp-def {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.gvp-editor {
  display: flex;
  min-height: 180px;
  max-height: 46vh;
  border-bottom: 1px solid var(--color-border);
}

.gvp-gutter {
  margin: 0;
  padding: 8px 6px 8px 10px;
  border-right: 1px solid var(--color-border);
  background: var(--color-bg-secondary);
  color: var(--color-text-secondary);
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  font-size: 11px;
  line-height: 16px;
  text-align: right;
  user-select: none;
  overflow: hidden;
  min-width: 34px;
}

.gvp-yaml {
  flex: 1;
  min-width: 0;
  margin: 0;
  padding: 8px 10px;
  border: none;
  outline: none;
  resize: vertical;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  font-size: 11px;
  line-height: 16px;
  white-space: pre;
  overflow: auto;
  tab-size: 2;
}

.gvp-error {
  padding: 6px 12px;
  color: #ea580c;
  font-size: 11px;
  line-height: 1.5;
  border-bottom: 1px solid var(--color-border);
  word-break: break-all;
}

.gvp-ok {
  padding: 6px 12px;
  color: #16a34a;
  font-size: 11px;
  border-bottom: 1px solid var(--color-border);
}

.gvp-hint {
  padding: 6px 12px;
  color: var(--color-text-secondary);
  font-size: 10px;
}
</style>
