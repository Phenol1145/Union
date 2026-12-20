<script setup lang="ts">
import { computed, ref, onBeforeUnmount } from 'vue'
import { Download, History, RefreshCw } from 'lucide-vue-next'
import PortableView from './PortableView.vue'
import { call, entries, saveFile, verifyFile, type Key, type Kind } from './desk'

type Status = 'running'|'succeeded'|'cancelled'|'failed'
type Request = {operation:string;kind:Kind} & Record<string,unknown>
type Job = { operation:string;kind:Kind;status:Status;progress:number;error:string|null;
  input:Record<string,unknown>;createdAt:number;result:Record<string,unknown>|null }
type Board = { title:string;width:number;height:number }
type Svg = { svg:string;sha256:string }
const props = defineProps<{page:Key}>()
const kind = entries[props.page].task!
const action = {design:'保存画板',chem:'测量距离',lab:'计算统计量',time:'开始计时',manager:'创建任务'}[kind]
const status = {running:'进行中',succeeded:'已完成',cancelled:'已取消',failed:'失败'}
const samples = [
  {id:'nacl',label:'NaCl',a:0,b:4}, {id:'si',label:'Si',a:0,b:4},
  {id:'graphene',label:'石墨烯',a:0,b:1}, {id:'srtio3',label:'SrTiO₃',a:1,b:2},
]
const title = ref(kind === 'design' ? '光合作用' : kind === 'time' ? '阅读文献' : '整理研究摘录')
const width = ref(720)
const height = ref(360)
const sample = ref('nacl')
const a = ref(0)
const b = ref(4)
const values = ref('2, 4, 6, 8')
const resamples = ref(10000)
const seconds = ref(30)
const items = computed(() => kind === 'chem' ? samples.map(({id,label}) => ({id,label})) :
  kind === 'lab' ? [{id:'values',label:values.value}] : [{id:'title',label:title.value}])
const jobs = ref<Job[]>([])
const observed = ref('')
const latest = computed(() => jobs.value.find(job => job.operation === observed.value))
const state = computed(() => latest.value?.status === 'succeeded' ? 'completed' : latest.value?.status ?? 'queued')
const board = ref<{operation:string;src:string;title:string}>()
const error = ref('')
const busy = ref(false)
const key = 'union.pending.' + kind
const pending = ref<Request>()
const pendingJson = sessionStorage.getItem(key)
if (pendingJson) pending.value = JSON.parse(pendingJson)
function clearPending(operation:string) {
  if (alive && pending.value?.operation === operation) {
    pending.value = undefined
    const stored = sessionStorage.getItem(key)
    if (stored && JSON.parse(stored).operation === operation) sessionStorage.removeItem(key)
  }
}
function choose(id:string) {
  if (busy.value || kind !== 'chem') return
  const chosen = samples.find(s => s.id === id)
  if (!chosen) return
  sample.value = chosen.id
  a.value = chosen.a
  b.value = chosen.b
}
function draft(text:string) {
  if (busy.value) return
  if (kind === 'lab') values.value = text
  else title.value = text
}
function input() {
  const label = {title:title.value.trim()}
  switch (kind) {
    case 'design': return {...label,width:width.value,height:height.value}
    case 'chem': return {sample:sample.value,a:a.value,b:b.value}
    case 'lab': {
      const numbers = values.value.trim().split(/[，,\s]+/).map(v => v ? Number(v) : NaN)
      if (!numbers.every(Number.isFinite)) throw Error('请用逗号或空格分隔数值。')
      return {values:numbers,resamples:resamples.value}
    }
    case 'time': return {...label,seconds:seconds.value}
    case 'manager': return label
  }
}
function create() {
  return run(() => submit({operation:crypto.randomUUID(),kind,...input()}))
}
function summary(job:Job) {
  const r = job.result
  if (!r) return job.error || job.progress + '%'
  switch (job.kind) {
    case 'design': return r.title + ' · ' + r.width + ' × ' + r.height + ' px'
    case 'chem': return String(r.labels) + ' · ' + Number(r.distance).toFixed(4) + ' Å'
    case 'lab': return '平均值 ' + r.mean + ' · 总体标准差 ' + Number(r.stddev).toFixed(4) +
      ' · 范围 ' + r.min + '–' + r.max + ' · ' + r.count + ' 项' + (r.ci95 ? ' · 95% 区间 [' + r.ci95 + ']' : '')
    case 'time': return r.title + ' · ' + r.seconds + ' 秒 · ' + r.entryId
    case 'manager': return r.identifier + ' · ' + r.title
  }
}

let timer:number|undefined
let alive = true
onBeforeUnmount(() => { alive = false; window.clearTimeout(timer) })
let revision = 0
async function refresh(token:number) {
  const result = await call<{jobs:Job[]}>('list')
  if (!alive || token !== revision) return
  jobs.value = result.jobs.filter(j => j.kind === kind)
  if (!latest.value) observed.value = (jobs.value.find(j => j.status === 'running') ?? jobs.value[0])?.operation
  if (alive && pending.value && jobs.value.some(j => j.operation === pending.value?.operation)) clearPending(pending.value.operation)
}
async function run(work?:()=>Promise<void>, poll=false) {
  if (busy.value || !alive) return
  const token = ++revision
  if (!poll) {
    busy.value = true
    error.value = ''
  }
  window.clearTimeout(timer)
  try {
    await work?.()
    if (alive) await refresh(token)
  } catch (e) {
    if (alive && token === revision) error.value = e instanceof Error ? e.message : '无法核实任务状态，请刷新记录。'
  } finally {
    if (alive && token === revision) {
      busy.value = false
      if (jobs.value.some(j => j.status === 'running')) timer = window.setTimeout(() => run(undefined,true),600)
    }
  }
}
async function submit(request:Request) {
  // Save the exact request before sending. A lost response must not generate a second ID.
  sessionStorage.setItem(key, JSON.stringify(request))
  pending.value = request
  try {
    const job = await call<Job>('submit',request)
    if (!alive) return
    if (latest.value?.status !== 'running') observed.value = job.operation
    if (board.value?.operation !== job.operation) board.value = undefined
    jobs.value = [job, ...jobs.value.filter(j => j.operation !== job.operation)]
  }
  catch (error) {
    if ((error as {code?:string}).code === 'INVALID_INPUT') clearPending(request.operation)
    throw error
  }
  clearPending(request.operation)
}
async function reopen(operation:string) {
  const data = await call<Board>('reopen',{operation})
  const {svg,sha256} = await call<Svg>('exportSvg',{operation})
  await verifyFile(svg,sha256)
  width.value = data.width
  height.value = data.height
  title.value = data.title
  board.value = {operation,title:data.title,src:'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)}
}
async function download(operation:string) {
  const {svg,sha256} = await call<Svg>('exportSvg',{operation})
  await saveFile(svg,sha256,'board-' + operation + '.svg','image/svg+xml')
}
void run()
</script>

<template>
  <div class="stack">
    <p v-if="error" role="alert">{{ error }}</p>
    <section>
      <form class="stack" @submit.prevent="create">
        <label v-if="kind !== 'chem' && kind !== 'lab'">标题
          <input v-model="title" maxlength="120" required :disabled="busy" />
        </label>
        <div v-if="kind === 'design'" class="row">
          <label>宽度 (px)<input v-model.number="width" type="number" min="1" max="16384" required /></label>
          <label>高度 (px)<input v-model.number="height" type="number" min="1" max="16384" required /></label>
        </div>
        <template v-if="kind === 'chem'">
          <label>晶体样本<select :value="sample" @change="choose(($event.target as HTMLSelectElement).value)">
            <option v-for="s in samples" :key="s.id" :value="s.id">{{ s.label }}</option>
          </select></label>
          <div class="row">
            <label>原子 A<input v-model.number="a" type="number" min="0" max="65535" required /></label>
            <label>原子 B<input v-model.number="b" type="number" min="0" max="65535" required /></label>
          </div>
          <small>按原始晶胞位点从 0 编号，计算周期边界下的最短距离。</small>
        </template>
        <template v-if="kind === 'lab'">
          <label>数列<textarea v-model="values" required maxlength="65536"></textarea></label>
          <label>均值区间重采样次数<input v-model.number="resamples" type="number" min="1" max="100000" required /></label>
        </template>
        <label v-if="kind === 'time'">时长（秒）<input v-model.number="seconds" type="number" min="1" max="86400" required /></label>
        <div class="row">
          <button class="primary" :disabled="busy || !!pending">{{ action }}</button>
          <button v-if="pending" type="button" :disabled="busy" @click="run(() => submit(pending!))">重试未确认的提交</button>
          <small>{{ kind === 'manager' ? '仅写入本地项目 PRO' : '切换视图后，后台任务仍会继续。' }}</small>
        </div>
      </form>
    </section>
    <section>
      <div class="row">
        <h2><History :size="18" />任务记录</h2>
        <button :disabled="busy" @click="run()"><RefreshCw :size="14" />刷新记录</button>
      </div>
      <div v-if="board" class="review">
        <img :src="board.src" :alt="board.title" />
        <code>画板原件 · studio / cards / {{ board.operation }}</code>
        <p>SVG 保留静态图形和文字，省略编辑历史和数据库关联。标题过长时字号会缩小。</p>
        <button class="primary" :disabled="busy" @click="run(() => download(board!.operation))"><Download :size="16" />导出 SVG</button>
      </div>
      <p v-if="!jobs.length && !busy">暂无任务记录。</p>
      <article v-for="job in jobs" :key="job.operation" :data-status="job.status" :data-operation="job.operation">
        <div class="row">
          <b>{{ status[job.status] }}</b>
          <small>{{ new Date(job.createdAt).toLocaleString() }}</small>
          <small v-if="observed === job.operation">当前观察</small>
          <button v-else @click="observed = job.operation">观察此项</button>
          <button v-if="job.status==='running'" :disabled="busy" @click="run(() => call('cancel',{operation:job.operation}))">取消任务</button>
          <button v-if="job.status==='succeeded' && kind==='design'" :disabled="busy" @click="run(() => reopen(job.operation))">重开画板</button>
          <button :disabled="busy || !!pending" @click="run(() => submit({operation:job.operation,kind,...job.input}))">原号重试</button>
        </div>
        <progress v-if="job.status==='running'" max="100" :value="job.progress"></progress>
        <p>{{ summary(job) }}</p>
        <details><summary>操作号与输入</summary><code>{{ job.operation }} · {{ job.input }}</code></details>
      </article>
    </section>
    <p v-if="kind === 'lab' && values.length > 2048">数列超过独立视图的 2048 字符上限，仍可用内置表单计算。</p>
    <PortableView v-else :page="page" :items="items" :state="state" @select="choose" @draft="draft" />
  </div>
</template>
