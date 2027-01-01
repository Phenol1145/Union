<template>
  <div xmlns="http://www.w3.org/1999/xhtml" class="query-panel" :data-source="query?.source">
    <header v-if="query">
      <strong :title="title">{{ title }}</strong>
      <span v-if="result?.revision" class="revision">v{{result.revision}}</span>
      <QuerySwitcher :view="query.view" @change="emit('change',$event)"/>
      <button v-if="query.source === 'algorithms'" type="button" class="query-refresh"
        @mousedown.stop @dblclick.stop @click.stop="refresh" :disabled="status === 'pending'">刷新</button>
      <button v-if="canOutline && query.source==='algorithms' && query.filter.site &&
          Object.keys(query.filter).length===1 && result?.problems.length" type="button" class="query-outline"
        @mousedown.stop @dblclick.stop @click.stop="outline">生成分类</button>
      <button v-if="query.source !== 'inline' && !(query.source==='algorithms' && query.filter.problemId)" type="button" class="query-edit"
        @mousedown.stop @dblclick.stop @click.stop="emit('edit')">编辑查询</button>
    </header>
    <div v-if="!query" class="query-message" role="status">查询定义无效或版本不兼容</div>
    <div v-else-if="projection.message" class="query-message" role="status">{{ projection.message }}</div>
    <div v-else-if="projection.data" class="query-body">
      <QueryResultView :result="projection.data" :view="query.view"
        :can-branch="query.source==='algorithms' && !query.filter.problemId" @branch="addBranch"/>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { nodeQuery, type MindMapNode, type QueryView } from '@uni/unimap-engine'
import { problemBranch, problemOutline, problemClassLabels, problemGroupLabels } from '@uni/unimap-engine'
import { useGraphStore } from '@/stores/graphStore'
import { useDatasetStore } from '@/stores/datasetStore'
import { materializeViewTable } from '@/services/tableViews'
import { projectAlgorithms, projectGraph, projectTable, type QueryResult } from '@/services/queryProjection'
import { useProblemQuery } from '@/services/problemQuery'
import { queryAlgorithmProblems } from '@/services/algorithmQuery'
import QueryResultView from './QueryResultView.vue'
import QuerySwitcher from './QuerySwitcher.vue'

const props = defineProps<{node:MindMapNode; canOutline?:boolean}>()
const emit = defineEmits<{ change:[view:QueryView]; edit:[]; branch:[node:MindMapNode]; outline:[nodes:MindMapNode[]] }>()
const tables = useDatasetStore()
const graphs = useGraphStore()
const query = computed(() => nodeQuery(props.node))
const {result,refresh,status} = useProblemQuery(() => query.value,queryAlgorithmProblems)
function addBranch(id:string) {
  const q = query.value
  const problem = result.value?.problems.find(item=>item.id===id)
  if (q?.source==='algorithms' && problem && !q.filter.problemId) emit('branch',problemBranch(problem,q.filter.site))
}
function outline() {
  if (props.canOutline && result.value?.problems.length) emit('outline',problemOutline(props.node,result.value.problems))
}
const title = computed(() => {
  const q = query.value
  if (q?.source === 'algorithms') {
    const site = q.filter.site
    return [site ? {codeforces:'Codeforces',luogu:'洛谷',leetcode:'LeetCode'}[site] : '全部题目',
      q.filter.category && problemClassLabels[q.filter.category],q.filter.group && problemGroupLabels[q.filter.group],
      q.filter.problemId && (result.value?.problems[0]?.title || q.filter.problemId),
      q.filter.topicId,q.filter.difficulty,q.filter.contest].filter(v=>v !== undefined).join(' · ')
  }
  const data = props.node.data
  if (data?.graphView) return graphs.byId(data.graphView.graphId)?.name ?? props.node.text
  if (data?.tableView) return tables.byId(data.tableView.datasetId)?.name ?? props.node.text
  return props.node.text || '节点表格'
})
const projection = computed<{data?:QueryResult;message?:string}>(() => {
  const q = query.value
  const data = props.node.data
  if (!q || !data) return {}
  try {
    if (q.source === 'algorithms') {
      if (status.value === 'failed') return {message:'无法读取题库，请检查资料库服务后刷新'}
      if (!result.value) return {message:'正在读取题库…'}
      if (!result.value.revision) return {message:'当前资料库还没有算法题。入库后点击刷新。'}
      return {data:projectAlgorithms(result.value)}
    }
    const graph = data.graphView
    if (q.source === 'graph' && graph) {
      const dataset = graphs.byId(graph.graphId)
      return dataset ? {data:projectGraph(dataset,graph)} : {message:'图谱来源不可用，请检查查询选取'}
    }
    const selection = data.tableView
    const live = selection && materializeViewTable(tables.byId(selection.datasetId),selection)
    const table = live || data.table
    if (!table) return {message:'表格来源不可用，请检查查询选取'}
    const output = projectTable(table,selection)
    if (selection?.revision !== undefined) output.warning = '固定修订 v' + selection.revision
    else if (selection && !live) output.warning = '来源不可用，正在显示上次保存的表格'
    return {data:output}
  } catch {
    return {message:'查询数据格式不兼容，请检查来源'}
  }
})
</script>

<style scoped>
.query-panel { display:flex; height:100%; flex-direction:column; box-sizing:border-box; overflow:hidden;
  border-radius:9px; border:1px solid var(--color-border); background:var(--color-bg); color:var(--color-text); }
header { display:flex; align-items:center; padding:7px 10px; gap:7px; font-size:13px;
  border-bottom:1px solid var(--color-border); }
strong { flex:1; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.revision { font-size:11px; color:var(--color-text-secondary); }
header > button { color:var(--color-text); background:var(--color-bg); cursor:pointer; padding:4px 7px;
  border-radius:6px; border:1px solid var(--color-border); font-size:12px; }
header > button:hover { color:var(--color-primary); border-color:currentColor; }
.query-body { flex:1; min-height:0; }
.query-message { margin:auto; font-size:13px; padding:12px; color:var(--color-text-secondary); }
</style>
