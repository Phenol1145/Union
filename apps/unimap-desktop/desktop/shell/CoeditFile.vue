<template>
  <section class="local-map" aria-label="本机导图协同">
    <div class="actions">
      <strong>与 VS Code 编辑同一份导图</strong>
      <button v-if="supported" class="secondary-btn" type="button" data-testid="coedit-file-open"
              :disabled="busy" @click="pick">选择本机 .um</button>
      <span v-else data-testid="coedit-file-unavailable">当前环境不支持本机文件读写。请用支持文件访问的浏览器在本机打开工作台。</span>
      <span v-if="base">{{ base.handle.name }}{{ dirty ? ' · 未保存' : '' }}</span>
    </div>
    <template v-if="base">
      <label>根节点文字
        <textarea v-model="text" rows="2" data-testid="coedit-file-text" :disabled="busy"/>
      </label>
      <div class="actions">
        <button type="button" class="primary-btn" data-testid="coedit-file-save"
                :disabled="busy || conflict || !dirty" @click="save">保存到原文件</button>
        <button type="button" class="secondary-btn" data-testid="coedit-file-export"
                :disabled="busy" @click="download">导出草稿副本</button>
        <button type="button" class="secondary-btn" data-testid="coedit-file-reload"
                :disabled="busy" @click="reload">重新载入</button>
      </div>
      <span v-if="dirty">草稿暂存于当前页面，离开前请保存或导出。请避免在两端同时保存。</span>
    </template>
    <strong v-if="conflict" role="alert" data-testid="coedit-file-conflict">检测到外部修订，已暂停写入。草稿仍可导出。</strong>
    <span role="status" data-testid="coedit-file-status">{{ status }}</span>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { MapConflict, openMap, renderDraft, saveMap, type MapBaseline } from './coeditFile'

interface PickerWindow extends Window {
  showOpenFilePicker?: (options: { multiple: false; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle[]>
}
const picker = window as PickerWindow
const supported = typeof picker.showOpenFilePicker === 'function'
const base = shallowRef<MapBaseline>()
const busy = ref(false)
const text = ref('')
const conflict = ref(false)
const status = ref('')
const dirty = computed(() => Boolean(base.value && text.value !== base.value.text))

function beforeUnload(event: BeforeUnloadEvent) {
  if (dirty.value || busy.value) event.preventDefault()
}
window.addEventListener('beforeunload', beforeUnload)
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))

async function change(operation: () => Promise<MapBaseline>, message: string) {
  if (busy.value) return
  busy.value = true
  try {
    const next = await operation()
    base.value = next
    text.value = next.text
    conflict.value = false
    status.value = message
  } catch (error) {
    if (error instanceof MapConflict) conflict.value = true
    status.value = error instanceof DOMException && error.name === 'AbortError'
      ? '已取消操作' : error instanceof Error ? error.message : '文件访问失败'
  } finally {
    busy.value = false
  }
}

function discardConfirmed() {
  return !dirty.value || window.confirm('放弃当前草稿并载入文件？需要保留时请先导出草稿副本。')
}
function pick() {
  if (!supported || !discardConfirmed()) return
  void change(async () => {
    const [file] = await picker.showOpenFilePicker!({
      multiple: false, types: [{ description: 'UniMap 导图', accept: { 'application/json': ['.um'] } }],
    })
    return openMap(file)
  }, '已载入')
}
function save() {
  const initial = base.value
  if (initial && dirty.value && !conflict.value) void change(() => saveMap(initial, text.value), '已保存')
}
function reload() {
  const initial = base.value
  if (initial && discardConfirmed()) void change(() => openMap(initial.handle), '已重新载入')
}
function download() {
  if (!base.value) return
  const blob = new Blob([renderDraft(base.value, text.value)], { type: 'application/json' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = base.value.handle.name.replace(/\.um$/i, '-draft.um')
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
</script>

<style scoped>
.local-map, label { display: grid; gap: 6px; min-width: 0; overflow-wrap: anywhere; }
.local-map { padding-bottom: 8px; border-bottom: 1px solid var(--color-border, #d1d5db); }
.actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
textarea { resize: vertical; padding: 6px; color: inherit; background: var(--color-bg, white); }
</style>
