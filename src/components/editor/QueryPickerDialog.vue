<template>
  <Teleport to="body">
    <div class="qp-overlay" @click.self="emit('close')">
      <form role="dialog" aria-modal="true" aria-labelledby="qp-title" class="qp-dialog" @submit.prevent="confirm"
        @keydown.stop @keyup.stop>
        <header>
          <h3 id="qp-title">{{ initial ? '编辑题库查询' : '插入查询节点' }}</h3>
          <button type="button" aria-label="关闭" @click="emit('close')">✕</button>
        </header>
        <label v-if="!initial">数据源
          <select v-model="source" class="qp-source" @change="view = source === 'graph' ? 'graph' : 'table'">
            <option value="algorithms">算法题库</option>
            <option value="table">TableDB · 表格选区</option>
            <option value="graph">GraphDB · 图谱</option>
          </select>
        </label>
        <template v-if="source === 'algorithms'">
          <label>站点
            <select v-model="site" class="qp-site" @change="contest=''; difficulty=''">
              <option value="">全部站点</option>
              <option value="codeforces">Codeforces</option>
              <option value="leetcode">LeetCode</option>
              <option value="luogu">洛谷</option>
            </select>
          </label>
          <label>问题分类
            <select v-model="category" class="qp-category" @change="group=''">
              <option value="">全部分类</option>
              <option v-for="(name,id) in problemClassLabels" :key="id" :value="id">{{ name }}</option>
            </select>
          </label>
          <label v-if="category">分组
            <select v-model="group" class="qp-group">
              <option value="">全部分组</option>
              <option v-for="id in problemGroupsByClass[category]" :key="id" :value="id">{{ problemGroupLabels[id] }}</option>
            </select>
          </label>
          <label>主题 ID<input v-model.trim="topic" class="qp-topic" placeholder="不限，例如 math"></label>
          <label v-if="site">赛事 ID<input v-model.trim="contest" placeholder="不限"></label>
          <label v-if="site">站内难度
            <div class="qp-difficulty">
              <select v-model="numeric" aria-label="难度类型">
                <option :value="false">标签</option><option :value="true">数值</option>
              </select>
              <input v-model.trim="difficulty" :placeholder="numeric ? '例如 800' : '例如 Easy'">
            </div>
          </label>
        </template>
        <div class="qp-mode">显示方式 <QuerySwitcher :view="view" @change="view=$event"/></div>
        <p v-if="source === 'algorithms'">按明确标签合并同类算法。识别到一种归为基础，两种及以上归为高阶。其余按语法标签或待分类收录。</p>
        <p v-else>{{ source === 'table' ? '下一步选择数据集和行列范围。' : '下一步选择图谱，关系图保留动力学编辑功能。' }}</p>
        <p v-if="!valid" role="alert">请检查条件，数值难度必须是非负安全整数。</p>
        <footer>
          <button type="button" @click="emit('close')">取消</button>
          <button class="qp-confirm" :disabled="!valid" type="submit">{{initial?'保存':source === 'algorithms'?'插入':'下一步'}}</button>
        </footer>
      </form>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { isAlgorithmQueryFilter, type AlgorithmQueryFilter, type NodeQuery, type QueryView } from '@uni/unimap-engine'
import { problemClassLabels, problemGroupsByClass, problemGroupLabels, type ProblemClass } from '@uni/unimap-engine'
import { beginSession, endSession, isImeComposing } from '@/services/editSession'
import QuerySwitcher from './QuerySwitcher.vue'

const props = defineProps<{initial?:Extract<NodeQuery,{source:'algorithms'}>}>()
const emit = defineEmits<{close:[]; confirm:[query:NodeQuery]}>()
const source = ref<'algorithms'|'table'|'graph'>('algorithms')
const view = ref<QueryView>(props.initial?.view ?? 'table')
const initialFilter = props.initial?.filter
const category = ref<ProblemClass|''>(initialFilter?.category ?? '')
const group = ref(initialFilter?.group ?? '')
const site = ref<AlgorithmQueryFilter['site']|''>(initialFilter?.site ?? '')
const topic = ref(initialFilter?.topicId ?? '')
const contest = ref(initialFilter?.contest ?? '')
const numeric = ref(typeof initialFilter?.difficulty === 'number')
const difficulty = ref(String(initialFilter?.difficulty ?? ''))
const filter = computed(() => ({
  ...(initialFilter?.problemId && {problemId:initialFilter.problemId}),
  ...(category.value && {category:category.value}),
  ...(category.value && group.value && {group:group.value}),
  ...(site.value && {site:site.value}),
  ...(topic.value && {topicId:topic.value}),
  ...(site.value && contest.value && {contest:contest.value}),
  ...(site.value && difficulty.value && {difficulty:numeric.value ? Number(difficulty.value) : difficulty.value}),
}))
const valid = computed(() => source.value !== 'algorithms' || (isAlgorithmQueryFilter(filter.value) &&
  (!site.value || !numeric.value || !difficulty.value || /^\d+$/.test(difficulty.value))))
function confirm() {
  if (!valid.value) return
  emit('confirm',source.value === 'algorithms'
    ? {version:1,source:'algorithms',filter:filter.value,view:view.value}
    : {version:1,source:source.value,view:view.value})
}
let token:number
function keyboard(event:KeyboardEvent) {
  if (event.key !== 'Escape' || isImeComposing(event)) return
  event.preventDefault()
  event.stopPropagation()
  emit('close')
}
onMounted(() => {
  token = beginSession({kind:'modal',targetId:'query-picker',source:'QueryPicker'}, {cancel:()=>emit('close')})
  window.addEventListener('keydown',keyboard,true)
  document.querySelector<HTMLSelectElement>('.qp-dialog select')?.focus()
})
onUnmounted(() => {
  window.removeEventListener('keydown',keyboard,true)
  endSession('modal',token)
})
</script>

<style scoped>
.qp-overlay { position:fixed; inset:0; z-index:1600; display:grid; place-items:center; background:#0b13214d; }
.qp-dialog { display:grid; gap:14px; width:min(420px,92vw); max-height:92vh; overflow:auto; padding:20px;
  box-sizing:border-box; color:var(--color-text); background:var(--color-bg); border:1px solid var(--color-border);
  box-shadow:0 14px 50px #0003; font-size:13px; border-radius:13px; }
header,footer,.qp-difficulty { display:flex; align-items:center; gap:8px; }
header,footer { justify-content:space-between; }
label,.qp-mode { display:grid; grid-template-columns:82px 1fr; align-items:center; }
.qp-mode { justify-items:start; }
h3,p { margin:0; }
p { font-size:12px; line-height:1.6; color:var(--color-text-secondary); }
p[role=alert] { color:var(--color-danger,#d55036); }
select,input,button { min-width:0; color:inherit; background:var(--color-bg); padding:7px 10px;
  border:1px solid var(--color-border); border-radius:7px; font:inherit; }
button,select { cursor:pointer; }
header button { border:0; }
.qp-difficulty input { flex:1; }
footer { justify-content:flex-end; }
.qp-confirm { background:var(--color-primary); border-color:transparent; color:white; }
button:disabled { opacity:.5; }
</style>
