<template>
  <Teleport to="body">
    <div class="si-overlay" @click.self="close">
      <section ref="dialog" role="dialog" aria-modal="true" aria-labelledby="si-title"
        class="si-dialog" tabindex="-1" @keydown.stop @keyup.stop>
        <header>
          <h3 id="si-title">共享实例</h3>
          <button aria-label="关闭" @click="close">✕</button>
        </header>
        <strong class="summary">{{ title(target) }}</strong>
        <template v-if="link">
          <p :title="link.id">{{ link.mode === 'pinned' ? '已固定 · ' + link.revision?.slice(0, 10) : '双向跟随' }}
            · {{ link.shareStyle ? '同步样式' : '本地样式' }} · {{ link.id.slice(0, 8) }}</p>
          <p v-if="!loading && !error && !current">暂未找到公共实例。请在保存后刷新，或解绑保留当前内容。</p>
          <template v-if="link.mode === 'pinned'">
            <p>固定版本只读。跟随最新将用公共版本替换本节点内容，解绑后可独立编辑。</p>
            <p class="summary" v-if="current">最新版本 {{ current.revision.slice(0, 10) }} · {{ title(current.node) }}</p>
            <p v-if="!canRejoin(store)">请先保存导图并处理冲突，再跟随最新版本。</p>
          </template>
          <p v-else>编辑会在保存后同步到其他跟随节点。子节点、位置和显示方式各自保留。</p>
          <div class="actions">
            <button v-if="link.mode === 'follow'" class="si-pin" :disabled="!current || loading"
              @click="current && apply({kind:'pin',item:current})">固定当前版本</button>
            <button v-else class="si-rejoin" :disabled="!current || loading || !canRejoin(store)"
              @click="current && apply({kind:'rejoin',item:current})">取消固定并跟随最新</button>
            <button class="si-detach" :disabled="loading" @click="apply({kind:'detach'})">解绑并保留内容</button>
          </div>
        </template>
        <template v-else-if="target">
          <p v-if="issue">{{ issue }}</p>
          <template v-else>
            <p>保存在当前资料库，其他导图可引用和编辑。子节点、位置、样式和显示方式各自保留。</p>
            <button class="si-publish" :disabled="loading || !ready" @click="apply({kind:'publish'})">将本节点发布为公共实例</button>
          </template>
        </template>
        <p v-if="error" role="alert">{{ error }}</p>
        <header class="library">
          <strong>从当前库插入子节点</strong>
          <button :disabled="loading" @click="refresh">{{ loading ? '读取中…' : '刷新' }}</button>
        </header>
        <template v-if="items.length">
          <input v-model.trim="search" type="search" aria-label="筛选公共实例" placeholder="按内容、类型或 ID 筛选">
          <div class="list">
            <button v-for="item in filtered" :key="item.id" class="si-item" :data-id="item.id" :aria-pressed="item.id === chosen"
              :title="item.id" @click="chosen = item.id">
              <span class="summary">{{ title(item.node) }}</span>
              <small>{{ item.node.data?.typeId || item.node.data?.valueType }} · {{ item.id.slice(0, 8) }}</small>
            </button>
            <p v-if="!filtered.length">没有匹配的实例</p>
          </div>
          <div class="actions">
            <button class="si-follow" :disabled="!selected || loading" @click="insert('follow')">共享跟随</button>
            <button class="si-insert-pinned" :disabled="!selected || loading" @click="insert('pinned')">固定快照</button>
            <button class="si-copy" :disabled="!selected || loading" @click="insert('copy')">独立副本</button>
          </div>
        </template>
        <p v-else-if="ready && !loading">目前没有公共实例。发布节点并保存导图后会在这里显示。</p>
      </section>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { useMapStore } from '@/stores/mapStore'
import { beginSession, endSession, isImeComposing } from '@/services/editSession'
import { listSharedInstances, vscodeVol } from '@/services/vscodeVol'
import { isVaultScoped } from '@/services/vault'
import { applySharedAction, canRejoin, publishIssue, type SharedItem, type SharedAction } from '@/services/sharedInstances'
import type { MindMapNode } from '@/types'

const props = defineProps<{ targetId:string }>()
const emit = defineEmits<{close:[]; changed:[]}>()
const store = useMapStore()
const opened = store.document
const target = store.findNode(props.targetId)
const issue = computed(() => target && publishIssue(target))
const link = computed(() => target?.data?.shared)
const dialog = ref<HTMLElement>()
const items = shallowRef<SharedItem[]>([])
const ready = ref(false)
const loading = ref(false)
const error = ref('')
const search = ref('')
const chosen = ref('')
const current = computed(() => items.value.find(item => item.id === link.value?.id))
const filtered = computed(() => items.value.filter(({id,node}) =>
    [id, node.text, node.data?.typeId, node.data?.valueType].some(v => v?.toLowerCase().includes(search.value.toLowerCase()))))
const selected = computed(() => filtered.value.find(item => item.id === chosen.value))
const title = (node: MindMapNode | null) => node?.text.trim() || node?.data?.typeId || '无标题节点'
let token:number
let closed = false

async function refresh() {
  loading.value = true
  ready.value = false
  error.value = ''
  try {
    items.value = await listSharedInstances()
    ready.value = true
  } catch (e) {
    items.value = []
    error.value = e instanceof Error ? e.message : '读取公共实例失败'
  } finally {
    loading.value = false
  }
}
function insert(mode:'follow'|'pinned'|'copy') {
  if (selected.value) void apply({kind:'insert', mode, item:selected.value})
}
async function apply(action: SharedAction) {
  if (loading.value || closed || !target) return
  if ('item' in action) {
    await refresh()
    if (closed || !ready.value) return
    const item = items.value.find(entry => entry.id === action.item.id)
    if (!item || item.revision !== action.item.revision) {
      error.value = '公共版本已变更，列表已刷新，请核对后再操作。'
      return
    }
    action.item = item
  }
  if (!vscodeVol.active || !isVaultScoped() || store.document !== opened || store.findNode(props.targetId) !== target) {
    error.value = '导图已变更，请重新打开共享实例。'
    return
  }
  try {
    applySharedAction(store, props.targetId, action)
    emit('changed')
    close()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '未能应用共享实例'
  }
}
function close() {
  closed = true
  emit('close')
}
function keyboard(event:KeyboardEvent) {
  if (event.key !== 'Escape' || isImeComposing(event)) return
  event.preventDefault()
  event.stopPropagation()
  close()
}
onMounted(() => {
  token = beginSession({kind:'modal',targetId:props.targetId,source:'SharedInstances'}, {cancel:close})
  window.addEventListener('keydown',keyboard,true)
  dialog.value?.focus()
  void refresh()
})
onUnmounted(() => {
  closed = true
  window.removeEventListener('keydown',keyboard,true)
  endSession('modal',token)
})
</script>

<style scoped>
.si-overlay { position:fixed; inset:0; z-index:1600; display:grid; place-items:center; background:#0b13214d; }
.si-dialog { display:grid; gap:10px; grid-template-columns:minmax(0,1fr); width:min(460px,92vw); max-height:92vh;
  overflow:auto; padding:18px; box-sizing:border-box; color:var(--color-text); background:var(--color-bg);
  border:1px solid var(--color-border); box-shadow:0 14px 50px #0003; font-size:13px; border-radius:12px; outline:0; }
header,.actions,.si-item { display:flex; align-items:center; gap:8px; }
header,.si-item { justify-content:space-between; }
.actions { flex-wrap:wrap; }
.library { padding-top:12px; margin-top:6px; border-top:1px solid var(--color-border); }
h3,p { margin:0; }
p,small { font-size:12px; line-height:1.6; color:var(--color-text-secondary); overflow-wrap:anywhere; }
p[role=alert] { color:var(--vscode-errorForeground,#c84435); }
input,button { min-width:0; color:inherit; background:var(--color-bg); padding:7px 10px;
  border:1px solid var(--color-border); border-radius:7px; font:inherit; }
button { cursor:pointer; }
button:disabled { opacity:.5; cursor:default; }
header button { border:0; }
.list { max-height:26vh; overflow:auto; display:flex; flex-direction:column; gap:4px; }
.si-item { flex-shrink:0; border-color:transparent; }
.si-item[aria-pressed=true] { border-color:var(--color-primary); }
button:hover:enabled,.si-item[aria-pressed=true] { background:var(--color-bg-secondary); }
.summary,small { white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
small { max-width:45%; flex-shrink:0; }
.si-follow,.si-publish { justify-self:start; background:var(--color-primary); color:white; border-color:transparent; }
.si-follow:hover:enabled,.si-publish:hover:enabled { background:var(--color-primary); filter:brightness(.93); }
</style>
