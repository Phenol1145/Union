<template>
  <slot name="before" :active="!!active" />
  <div v-show="active" ref="slot" :inert="locked" class="guest" :class="context"></div>
  <slot name="after" :active="!!active" />

  <div v-if="active" class="installed">
    <strong>{{ active.id }}</strong>
    <button :data-testid="prefix + '-unload'" @click="unload" :disabled="busy">卸载并恢复内置视图</button>
  </div>
  <div v-else-if="input" class="install" :class="context">
    <label v-if="context === 'sample'">
      <strong>加载本地视图</strong>
      同时选择 manifest.json 与清单指定的 JS 文件
      <input type="file" multiple accept=".json,.js" data-testid="union-views-files"
        :disabled="busy" @change="inspect" />
    </label>
    <label v-else class="picker">
      <Blocks :size="14" />
      <span>加载{{ context === 'cell' ? '选择器' : '编辑器' }}插件</span>
      <small>manifest.json + JS</small>
      <input type="file" multiple accept=".json,.js" data-testid="forms-view-files"
        :disabled="busy" @change="inspect" />
    </label>
    <p v-if="busy" role="status">正在处理视图…</p>
    <div v-if="pending" class="review">
      <strong>{{ pending.manifest.id }} · {{ pending.manifest.version }}</strong>
      <code>{{ pending.manifest.entry }} · SHA-256<br />{{ pending.manifest.sha256 }}</code>
      <p v-if="context === 'sample'">仅向此视图提供两条示例的标题和编号。</p>
      <p v-else>
        允许读取本次 {{ input.items.length }} 个{{ context === 'cell' ? '单元格' : '节点（含草稿）' }}的编号与正文。
        插件无法读取原文件或写入集合。
      </p>
      <ul>
        <li v-for="cap in pending.manifest.capabilities" :key="cap">{{ permission[cap] }}</li>
      </ul>
      <p>请对照可信来源核实代码摘要。授权仅在本次挂载期间有效。</p>
      <div class="actions">
        <button class="primary" :data-testid="prefix + '-approve'" @click="approve" :disabled="busy">允许并加载</button>
        <button @click="pending = null" :disabled="busy">取消</button>
      </div>
    </div>
  </div>
  <small v-else>内容超出插件限制，已保留完整的内置视图。</small>
  <p v-if="error" role="alert" :data-testid="prefix + '-error'">{{ error }}</p>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { Blocks } from 'lucide-vue-next'
import type { Capability, MountedView, MountOptions, ViewInput } from '../../packages/view-sdk/src/index'
import { inspectViewFiles, prepareViewInput, viewHost, viewSupports, type ViewContext } from '@/services/viewCatalog'

const props = defineProps<{
  context: ViewContext
  locked?: boolean
  items: ViewInput['items']
  observeTask?: MountOptions['observeTask']
}>()
const emit = defineEmits<{
  select: [id: string, label: string]
  edit: [id: string, text: string]
}>()
const prefix = computed(() => props.context === 'sample' ? 'union-views' : 'forms-view')
const input = computed(() => prepareViewInput(props.context, props.items))
const permission: Record<Capability, string> = {
  'selection.emit': '向工作台返回所选编号',
  'edit.emit': '提交当前节点的编辑草稿，写入前需在工作台确认',
  'task.observe': '接收正文摘要计算的进度状态',
}
const slot = ref<HTMLElement>()
const pending = shallowRef<Awaited<ReturnType<typeof inspectViewFiles>> | null>(null)
const active = shallowRef<MountedView | null>(null)
const busy = ref(false)
const error = ref('')
let closing = false
let mounting = ''

async function inspect(event: Event) {
  const picker = event.target as HTMLInputElement
  const files = Array.from(picker.files ?? [])
  picker.value = ''
  if (!files.length) return
  pending.value = null
  error.value = ''
  busy.value = true
  try {
    const bundle = await inspectViewFiles(files)
    if (!viewSupports(props.context, bundle.manifest)) {
      error.value = '插件的输出类型或权限与此步骤不匹配。'
      return
    }
    pending.value = bundle
  } catch (failure) {
    error.value = failure instanceof Error && failure.message === 'INTEGRITY_MISMATCH'
      ? '脚本摘要与清单不符，已拒绝加载。'
      : '无法验证视图。请检查两个文件、版本和所需权限，并使用 HTTPS 或 localhost。'
  } finally { busy.value = false }
}

function fallback() {
  if (closing) return
  active.value = null
  error.value = '视图加载失败或请求越权，已恢复内置视图。'
}

async function approve() {
  const snapshot = input.value
  if (busy.value || !pending.value || !slot.value || !snapshot) return
  const { manifest, source } = pending.value
  const { id, version, sha256, capabilities } = manifest
  pending.value = null
  busy.value = true
  mounting = id
  try {
    const handle = await viewHost.mount(slot.value, {
      manifest, source,
      approval: { id, version, sha256, allow: [...capabilities] },
      input: snapshot,
      onSelection: ({ id }) => {
        const item = snapshot.items.find(item => item.id === id)
        if (item && !closing) emit('select', id, item.label)
      },
      onEdit: props.context === 'node' ? ({ id, text }) => {
        if (!closing) emit('edit', id, text)
      } : undefined,
      observeTask: props.observeTask,
      onError: fallback,
    })
    if (closing) await handle.dispose()
    else active.value = handle
  } catch { fallback() }
  finally {
    busy.value = false
    mounting = ''
  }
}

async function unload() {
  busy.value = true
  try { await active.value?.dispose() }
  finally {
    active.value = null
    busy.value = false
  }
}

onBeforeUnmount(() => {
  closing = true
  if (mounting) void viewHost.unmount(mounting)
  else void active.value?.dispose()
})
</script>

<style scoped>
.install, .review { min-width: 0; display: grid; gap: 10px; }
.install.sample { border-top: 1px solid var(--color-border); padding-top: 16px; }
label, code, small { color: var(--color-text-secondary); font-size: 12px; }
.sample label strong { display: block; color: var(--color-text); font-size: 13px; margin-bottom: 8px; }
input { display: block; width: 100%; margin-top: 4px; }
button, input::file-selector-button {
  color: inherit; background: var(--color-bg); border: 1px solid var(--color-border);
  border-radius: 6px; padding: 6px 10px; cursor: pointer;
}
button:hover, input::file-selector-button:hover { border-color: var(--color-primary); }
button.primary { background: #1d4ed8; color: white; }
.installed, .picker, .actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.installed { justify-content: space-between; font-size: 12px; }
.picker { position: relative; color: var(--color-primary-hover); cursor: pointer; width: fit-content; }
.picker:focus-within { outline: 2px solid var(--color-primary); outline-offset: 3px; }
.picker input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
.review { padding: 12px; border-radius: 8px; background: var(--color-bg-secondary); overflow-wrap: anywhere; }
code { font-size: 11px; }
ul { padding-left: 16px; list-style: disc; }
.guest :deep(iframe) { width: 100%; height: 180px; border: 1px solid var(--color-border); border-radius: 8px; background: white; }
.guest.node :deep(iframe) { height: 256px; }
[role=alert] { color: #b45309; }
</style>
