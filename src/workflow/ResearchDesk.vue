<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Search, Download, ArrowRight, CheckCircle2 } from 'lucide-vue-next'
import PortableView from './PortableView.vue'
import { call, entries, modes, navigation, saveFile, type Key } from './desk'

interface Hit { id:string; version:string; title:string; text:string; source:string; page:number }
interface Selection extends Hit {
  selection:string; slots:{role:string;label:string;valueType:string;multiplicity:string}[]
}
interface Receipt extends Hit { kind:string; quote:string; losses:string[] }
interface Csv { raw:string; filename:string; mime:string; sha256:string }

const props = defineProps<{page:Key}>()
const querying = computed(() => ['unidata','unisearch'].includes(props.page))
const editing = computed(() => ['unipapers','unianki'].includes(props.page))
const card = computed(() => props.page === 'unianki')
const query = ref('')
const mode = ref('arrows')
const proposed = ref(mode.value)
const cursor = ref(0)
const hits = ref<Hit[]>([])
const selected = ref<Selection>()
const note = ref('')
const front = ref('')
const back = ref('')
const role = ref('quote')
const lookup = ref('')
const receipts = ref<Receipt[]>([])
const preview = ref<Receipt>()
const saved = ref<Receipt>()
const busy = ref(false)
const error = ref('')
const generation = ref(0)

const items = computed(() => {
  if (querying.value) return hits.value.map(h => ({id:h.id,label:h.title + ' · 第 ' + h.page + ' 页'}))
  if (props.page === 'unikeys') return modes.map(({id,label}) => ({id,label}))
  if (props.page === 'unioffice') return receipts.value.map(r => ({id:r.id,label:r.text.slice(0,120)}))
  if (props.page === 'unidit') return (selected.value?.slots ?? []).map(s => ({id:s.role,label:s.label}))
  return selected.value ? [{id:selected.value.id,label:selected.value.text}] : []
})
const drafts = new Map<string,{note:string;front:string;back:string}>()
function clearSelection() {
  if (selected.value) drafts.set(selected.value.version,{note:note.value,front:front.value,back:back.value})
  selected.value = saved.value = undefined
  note.value = front.value = back.value = ''
  role.value = 'quote'
}
async function run(fn:()=>Promise<void>) {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try { await fn() }
  catch (e) { error.value = e instanceof Error ? e.message : '操作未完成' }
  finally { busy.value = false }
}
async function search() {
  clearSelection()
  hits.value = []
  cursor.value = 0
  generation.value++
  hits.value = await call<Hit[]>('search',{query:query.value})
}
async function pick(hit:Hit) {
  clearSelection()
  cursor.value = hits.value.indexOf(hit)
  selected.value = await call<Selection>('select',{id:hit.id,version:hit.version})
  const draft = drafts.get(selected.value.version)
  note.value = draft?.note ?? ''
  front.value = draft?.front ?? ''
  back.value = draft?.back ?? selected.value.text
}
function move(event:KeyboardEvent) {
  const action = navigation(mode.value,event)
  if (!action || busy.value || !hits.value.length) return
  event.preventDefault()
  if (action === 'select') return run(() => pick(hits.value[cursor.value]))
  cursor.value = Math.max(0, Math.min(hits.value.length-1, cursor.value + (action==='next'?1:-1)))
  document.getElementById('hit-'+cursor.value)?.scrollIntoView({block:'nearest'})
}
function choose(id:string) {
  if (busy.value) return
  if (querying.value) {
    const hit = hits.value.find(h => h.id === id)
    if (hit) void run(() => pick(hit))
  } else if (props.page === 'unikeys') proposed.value = id
  else if (props.page === 'unidit') role.value = id
  else if (props.page === 'unioffice') preview.value = receipts.value.find(r => r.id === id)
}
function draft(text:string) {
  if (busy.value || !selected.value) return
  saved.value = undefined
  if (card.value) front.value = text
  else note.value = text
}
async function refresh() {
  preview.value = undefined
  receipts.value = []
  generation.value++
  receipts.value = await call<Receipt[]>('lookup',{query:lookup.value})
}
async function commit() {
  if (!selected.value) return
  const {selection} = selected.value
  const item = card.value
    ? await call<Receipt>('makeCard',{selection,front:front.value,back:back.value})
    : await call<Receipt>('annotate',{selection,text:note.value})
  saved.value = item
  lookup.value = ''
  await refresh()
  preview.value = item
}
async function download(item:Receipt) {
  const file = await call<Csv>('export',{id:item.id,version:item.version})
  await saveFile(file.raw,file.sha256,file.filename,file.mime)
}
watch(() => props.page, () => { error.value = ''; proposed.value = mode.value })
void run(async () => { await search(); await refresh() })
</script>

<template>
  <div class="stack">
    <p v-if="error" role="alert">{{ error }}</p>
    <section v-if="querying">
      <form class="row search" @submit.prevent="run(search)">
        <input type="search" v-model="query" aria-label="检索原文" maxlength="256" placeholder="检索题名或摘录，试试「光合作用」" />
        <button class="primary" :disabled="busy"><Search :size="16"/>检索</button>
      </form>
      <div class="row caption">
        <span>合成文献库 · {{ hits.length }} 条摘录</span>
        <a href="#unikeys">{{ modes.find(m => m.id === mode)?.label }}{{ mode === 'off' ? '' : ' · 回车选择' }}</a>
      </div>
      <div class="results" tabindex="0" role="listbox" aria-label="检索结果"
           :aria-activedescendant="hits.length ? 'hit-'+cursor : undefined" @keydown="move">
        <div v-for="(h,i) in hits" :key="h.id" :id="'hit-'+i" role="option"
             :class="{cursor:i===cursor}" :aria-selected="selected?.id === h.id" @click="run(() => pick(h))">
          <div class="row"><b>{{ h.title }}</b><small>第 {{ h.page }} 页</small>
            <CheckCircle2 v-if="selected?.id === h.id" :size="16" /></div>
          <p>{{ h.text }}</p>
        </div>
        <p v-if="!busy && !hits.length">没有匹配摘录。清空关键词可查看全部。</p>
      </div>
    </section>
    <section v-if="page === 'unikeys'">
      <h2>结果列表导航</h2>
      <p>仅在本页签的 UniSearch 和 UniData 结果列表获得焦点时生效。输入框和独立视图使用自己的按键。</p>
      <div class="row">
        <label v-for="m in modes" :key="m.id"><input type="radio" v-model="proposed" :value="m.id" /> {{ m.label }}</label>
      </div>
      <div class="row">
        <button class="primary" @click="mode = proposed">应用绑定</button>
        <span role="status">当前 · {{ modes.find(m => m.id === mode)?.label }}</span>
        <a href="#unisearch">返回检索</a>
      </div>
    </section>
    <section v-if="querying || editing || page === 'unidit'">
      <div class="row"><h2>当前摘录</h2><a v-if="!querying" href="#unisearch">重新选择</a></div>
      <template v-if="selected">
        <blockquote>{{ selected.text }}</blockquote>
        <code>{{ selected.source }} · 第 {{ selected.page }} 页</code>
        <div class="row steps">
          <a v-if="page !== 'unidit'" href="#unidit">查看类型</a>
          <a v-if="page !== 'unipapers'" href="#unipapers">添加批注</a>
          <a v-if="page !== 'unianki'" href="#unianki">制作卡片</a>
          <a href="#unioffice">查找成果 <ArrowRight :size="15" /></a>
        </div>
        <template v-if="page === 'unidit'">
          <button v-for="s in selected.slots" :key="s.role" :aria-pressed="role === s.role" @click="role = s.role">{{ s.label }}</button>
          <div v-for="s in selected.slots.filter(s => s.role === role)" :key="s.role" class="review">
            <b>{{ s.role }} · {{ s.valueType }} · 数量 {{ s.multiplicity }}</b>
            <p>{{ s.role === 'page' ? selected.page : s.role === 'title' ? selected.title : selected.text }}</p>
          </div>
        </template>
        <form v-if="editing" class="stack" @submit.prevent="run(commit)" @input="saved = undefined">
          <template v-if="card">
            <label>正面<input v-model="front" required maxlength="8192" :disabled="busy" /></label>
            <label>背面<textarea v-model="back" required maxlength="8192" :disabled="busy"></textarea></label>
          </template>
          <label v-else>旁注<textarea v-model="note" required maxlength="8192" :disabled="busy"></textarea></label>
          <div class="row">
            <button class="primary" :disabled="busy">{{ card ? '确认制卡' : '保存批注' }}</button>
            <a v-if="saved && saved.kind === (card ? 'card' : 'annotation')" href="#unioffice">已保存，查看交付预览</a>
          </div>
        </form>
      </template>
      <p v-else>{{ querying ? '选择一条摘录后，可检查字段、添加批注或制作卡片。' : '请先从文献检索中选择一条摘录。' }}</p>
    </section>
    <section v-if="page === 'unioffice'">
      <form class="row search" @submit.prevent="run(refresh)">
        <input type="search" v-model="lookup" maxlength="256" aria-label="成果关键词" placeholder="题名、原文、批注或卡片内容" />
        <button class="primary" :disabled="busy">重查成果</button>
      </form>
      <p v-if="!receipts.length && !busy">还没有匹配的成果。<a href="#unisearch">检索原文</a></p>
      <div class="results">
        <button v-for="r in receipts" :key="r.id" :aria-pressed="preview?.id === r.id" @click="preview = r">
          {{ r.kind === 'card' ? '卡片' : '批注' }} · {{ r.text }}
        </button>
      </div>
      <div v-if="preview" class="review">
        <b>{{ preview.title }} · 第 {{ preview.page }} 页</b>
        <blockquote>{{ preview.quote }}</blockquote>
        <p class="text">{{ preview.text }}</p>
        <code>原件位置　{{ preview.source }}</code>
        <p>转换损失及处理 · {{ preview.losses.join('、') }}</p>
        <button class="primary" :disabled="busy" @click="run(() => download(preview!))"><Download :size="16" />下载 CSV</button>
      </div>
    </section>
    <PortableView v-if="!entries[page].task" :key="page + generation" :page="page" :items="items" @select="choose" @draft="draft" />
  </div>
</template>
