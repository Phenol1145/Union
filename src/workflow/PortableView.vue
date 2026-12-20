<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { PanelsTopLeft, Upload } from 'lucide-vue-next'
import { inspectViewFiles, viewHost } from '../services/viewCatalog'
import { validateManifest, verifySource, type TaskState, type ViewInput } from '../../packages/view-sdk/src/index'
import { entries, type Key } from './desk'

const props = defineProps<{ page:Key; items:ViewInput['items']; state?:TaskState }>()
const emit = defineEmits<{ select:[id:string]; draft:[text:string] }>()
const entry = computed(() => entries[props.page])
const id = 'union.' + props.page + '.workflow'
const picker = ref<HTMLInputElement>()
const panel = ref<HTMLElement>()
const loadError = ref('')
const bundle = shallowRef<Awaited<ReturnType<typeof inspectViewFiles>>>()
const active = ref(false)
const busy = ref(false)
const labels = { 'selection.emit':'选择条目', 'edit.emit':'提议草稿', 'task.observe':'观察任务状态' }
let generation = 0
function unload() {
  generation++
  active.value = busy.value = false
  bundle.value = undefined
  void viewHost.unmount(id)
}
onBeforeUnmount(unload)

async function review(input?: HTMLInputElement) {
  const current = ++generation
  busy.value = true
  loadError.value = ''
  try {
    const { manifest:raw, source } = input
      ? await inspectViewFiles(Array.from(input.files ?? []))
      : await (await fetch('/views/' + props.page)).json()
    const manifest = validateManifest(raw)
    const has = manifest.capabilities
    if (manifest.id !== id || !has.includes('selection.emit') ||
        has.includes('edit.emit') !== !!entry.value.edit || has.includes('task.observe') !== !!entry.value.task) throw Error()
    await verifySource(source, manifest.sha256)
    if (generation === current) bundle.value = {manifest,source}
  } catch {
    if (generation === current) loadError.value = '视图与入口、权限或摘要不符，请检查两个文件。'
  } finally {
    if (input) input.value = ''
    if (generation === current) busy.value = false
  }
}
async function attach() {
  if (!bundle.value || !panel.value || busy.value) return
  const current = generation
  const {manifest,source} = bundle.value
  const live = () => current === generation
  function fail() {
    if (live()) {
      unload()
      loadError.value = '视图已停用，仍可使用内置操作。'
    }
  }
  busy.value = true
  try {
    const handle = await viewHost.mount(panel.value, {
      manifest,source, approval:{id,version:manifest.version,sha256:manifest.sha256,allow:manifest.capabilities},
      input:{ title:entry.value.name, items:props.items },
      onSelection:({id}) => { if (live()) emit('select',id) },
      onEdit:({text}) => { if (live()) emit('draft',text) },
      observeTask:listener => watch(() => props.state ?? 'queued', listener, {immediate:true}),
      onError:fail,
    })
    if (!live()) await handle.dispose()
    else active.value = true
  } catch { fail() }
  finally { if (live()) busy.value = false }
}
</script>

<template>
  <section class="plugin">
    <div class="row">
      <h2><PanelsTopLeft :size="18" /> 独立视图</h2>
      <button v-if="bundle" :disabled="busy" @click="unload">{{ active ? '卸载视图' : '取消加载' }}</button>
      <template v-else>
        <button :disabled="busy" @click="review()">加载随附视图</button>
        <button :disabled="busy" @click="picker?.click()"><Upload :size="14" />本地文件</button>
      </template>
      <input hidden type="file" multiple ref="picker" aria-label="选择 manifest.json 和 view.js"
             @change="review($event.target as HTMLInputElement)" />
    </div>
    <p v-if="loadError" role="alert">{{ loadError }}</p>
    <div v-if="bundle && !active" class="review">
      <b>{{ id }} · {{ bundle.manifest.version }}</b>
      <code>SHA-256 {{ bundle.manifest.sha256 }}</code>
      <p>共享当前条目快照。允许{{ bundle.manifest.capabilities.map(c => labels[c]).join('、') }}。切换页面后自动卸载。</p>
      <button class="primary" :disabled="busy" @click="attach">确认挂载</button>
    </div>
    <div ref="panel" class="slot"></div>
  </section>
</template>
