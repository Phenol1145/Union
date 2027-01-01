<template>
  <div xmlns="http://www.w3.org/1999/xhtml" class="query-result" :data-view="view">
    <div v-if="result.warning" class="qr-warning" role="status">{{ result.warning }}</div>
    <div v-if="!count" class="qr-empty" role="status">无匹配结果</div>
    <div v-else :key="view + page" class="qr-scroll" @wheel="scrollResult">
      <table v-if="view === 'table'" aria-label="查询结果">
        <thead><tr><th v-for="(col, i) in result.columns" :key="i" scope="col">{{ col }}</th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id" :data-row-id="row.id">
            <td v-for="(_, i) in row.cells" :key="i">
              <Cell :row="row" :index="i" />
              <SourceLinks v-if="!i" :row="row" />
              <button v-if="!i && canBranch && row.problemId" type="button" class="qr-branch"
                @mousedown.stop @dblclick.stop @click.stop="emit('branch',row.problemId)">＋分支</button>
            </td>
          </tr>
        </tbody>
      </table>
      <ol v-else-if="view === 'list'" class="qr-list" :start="start + 1" aria-label="查询结果">
        <li v-for="row in rows" :key="row.id" :data-row-id="row.id">
          <div class="qr-title" :title="result.columns[0]"><Cell :row="row" :index="0" /><SourceLinks :row="row" />
            <button v-if="canBranch && row.problemId" type="button" class="qr-branch"
              @mousedown.stop @dblclick.stop @click.stop="emit('branch',row.problemId)">＋分支</button>
          </div>
          <dl>
            <template v-for="(_, i) in row.cells" :key="i">
              <div v-if="i">
                <dt>{{ result.columns[i] }}</dt>
                <dd><Cell :row="row" :index="i" /></dd>
              </div>
            </template>
          </dl>
        </li>
      </ol>
      <svg v-else class="qr-graph" xmlns="http://www.w3.org/2000/svg"
        :viewBox="`0 0 440 ${diagram.height}`" :height="diagram.height" role="img"
        :aria-label="`关系图，共 ${result.nodes.length} 个节点，${result.edges.length} 条关系`">
        <defs>
          <marker :id="arrow" orient="auto" refX="7" refY="4" markerWidth="8" markerHeight="8" viewBox="0 0 8 8">
            <path d="M0 0 L7 4 L0 8 Z" fill="var(--color-text-secondary)" />
          </marker>
        </defs>
        <path v-for="edge in diagram.edges" :key="edge.id" :data-edge-id="edge.id" class="qr-edge"
          :d="edge.path" :marker-end="edge.directed ? `url(#${arrow})` : undefined" />
        <text v-for="edge in diagram.edges" :key="edge.id" class="qr-relation" x="220" :y="edge.y">
          <title>{{ edge.label }}</title>{{ compact(edge.label || '', 16) }}
        </text>
        <g v-for="item in diagram.nodes" :key="item.id" :data-node-id="item.id"
          :transform="`translate(${item.x} ${item.y})`" :class="{ 'qr-primary': item.left }">
          <title>{{ item.kind ? item.kind + ' · ' : '' }}{{ item.label }}</title>
          <rect x="-66" y="-16" width="132" height="32" rx="8" />
          <text>{{ compact(item.label, 17) || '—' }}</text>
        </g>
      </svg>
    </div>
    <nav v-if="count > size" aria-label="查询结果分页" @mousedown.stop @click.stop @dblclick.stop @keydown.stop>
      <button :disabled="!page" @click="page--">上一页</button>
      <span aria-live="polite">{{ start + 1 }}–{{ Math.min(start + size, count) }} / {{ count }}
        {{ view === 'graph' ? '条关系及孤立点' : '项' }}</span>
      <button :disabled="start + size >= count" @click="page++">下一页</button>
    </nav>
  </div>
</template>

<script setup lang="ts">
import { computed, h, ref, useId, watch } from 'vue'
import type { QueryResult } from '@/services/queryProjection'
import { hasCellMath, renderCellFormula, renderCellMathHtml } from '@/utils/tableCell'
import { highlightCode, highlightVersion } from '@/utils/highlight'

const props = defineProps<{ result: QueryResult; view: 'table' | 'list' | 'graph'; canBranch?:boolean }>()
const emit = defineEmits<{branch:[id:string]}>()
type Row = QueryResult['rows'][number]
type Vertex = QueryResult['nodes'][number]

function Cell({ row, index }: { row: Row; index: number }) {
  const value = row.cells[index] ?? ''
  const type = row.types?.[index]
  // Only the existing escaping math and code renderers may produce markup.
  if (type?.kind === 'code') {
    void highlightVersion.value
    const lang = type.language || 'text'
    return h('div', [h('small', lang), h('pre', { innerHTML: highlightCode(value, lang) })])
  }
  if (type?.kind === 'formula') return h('div', { innerHTML: renderCellFormula(value) })
  if (hasCellMath(value)) return h('span', { innerHTML: renderCellMathHtml(value) })
  return h('span', value || '—')
}

function SourceLinks({ row }: { row: Row }) {
  const links = row.links?.length ? row.links : row.url ? [{ label: '原题', url: row.url }] : []
  const stop = (event: Event) => event.stopPropagation()
  return links.map(link => {
    let url: URL
    try { url = new URL(link.url) } catch { return null }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    return h('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer', title: url.href,
      onMousedown: stop, onClick: stop, onDblclick: stop, onKeydown: stop }, link.label + ' ↗')
  })
}

function scrollResult(event: WheelEvent) {
  const el = event.currentTarget as HTMLElement
  if (!event.ctrlKey && (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)) event.stopPropagation()
}

const arrow = 'qr-arrow-' + useId()
const graph = computed(() => {
  const byId = new Map(props.result.nodes.map(node => [node.id, node]))
  const linked = new Set<string>()
  for (const edge of props.result.edges) {
    linked.add(edge.from)
    linked.add(edge.to)
  }
  return { byId, isolated: props.result.nodes.filter(node => !linked.has(node.id)) }
})
const page = ref(0)
const size = computed(() => props.view === 'graph' ? 16 : 30)
const count = computed(() => props.view === 'graph'
  ? props.result.edges.length + graph.value.isolated.length : props.result.rows.length)
watch([() => props.result, () => props.view, count], () => { page.value = 0 })
const start = computed(() => page.value * size.value)
const rows = computed(() => props.result.rows.slice(start.value, start.value + size.value))

// Page by relationships rather than vertices so a page always includes both endpoints.
// Give parallel edges distinct labelled lanes. An isolated vertex occupies its own item.
const diagram = computed(() => {
  const { byId, isolated } = graph.value
  const end = start.value + size.value
  const links = props.result.edges.slice(start.value, end)
  const singles = isolated.slice(Math.max(0, start.value - props.result.edges.length),
    Math.max(0, end - props.result.edges.length))
  const sides = [new Set<string>(), new Set<string>()]
  for (const edge of links) {
    if (!sides[1].has(edge.from)) sides[0].add(edge.from)
    if (!sides[0].has(edge.to)) sides[1].add(edge.to)
  }
  for (const node of singles) sides[sides[0].size > sides[1].size ? 1 : 0].add(node.id)
  const height = Math.max(links.length, sides[0].size, sides[1].size, 2) * 48
  const points = new Map<string, Vertex & { left: boolean; x: number; y: number }>()
  sides.forEach((side, index) => {
    const x = !links.length && singles.length === 1 ? 220 : index ? 362 : 78
    let i = 0
    for (const id of side) {
      const node = byId.get(id) ?? { id, label: id }
      points.set(id, { ...node, left: !index, x, y: (i++ + 0.5) * height / side.size })
    }
  })
  const edges = links.map((edge, i) => {
    const a = points.get(edge.from)!
    const b = points.get(edge.to)!
    const y = (i + 0.5) * height / links.length
    const x1 = a.left ? 144 : 296
    const x2 = b.left ? 144 : 296
    const loop = a === b ? 7 : 0
    const y1 = a.y - loop
    const y2 = b.y + loop
    const path = `M${x1} ${y1} C${a.left ? 180 : 260} ${y1} ${a.left ? 195 : 245} ${y - loop} 220 ${y} ` +
      `C${b.left ? 195 : 245} ${y + loop} ${b.left ? 180 : 260} ${y2} ${x2} ${y2}`
    return { ...edge, y, path }
  })
  return { nodes: [...points.values()], edges, height }
})

// Keep the complete labels in SVG titles, with a short single-line caption on the canvas.
function compact(label: string, width: number) {
  let text = ''
  for (const ch of label) {
    width -= ch.charCodeAt(0) < 128 ? 1 : 2
    if (width < 0) return text + '…'
    text += ch
  }
  return text
}
</script>

<style scoped>
.query-result {
  width: 100%; height: 100%; min-height: 0; display: flex; flex-direction: column;
  background: var(--color-bg); color: var(--color-text); text-align: left; font-size: 13px; line-height: 1.5;
}
.qr-scroll { overflow: auto; flex: 1; min-height: 0; overscroll-behavior: contain; }
.qr-empty { margin: auto; color: var(--color-text-secondary); }
.qr-warning { padding: 4px 10px; color: var(--vscode-editorWarning-foreground, #b45309); font-size: 12px; }
table { width: 100%; border-collapse: separate; border-spacing: 0; }
th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid var(--color-border); vertical-align: top; }
th { position: sticky; top: 0; z-index: 1; background: var(--color-bg-secondary); white-space: nowrap; font-weight: 600; }
td { min-width: 72px; max-width: 320px; white-space: pre-wrap; overflow-wrap: anywhere; }
td:first-child, .qr-title { font-weight: 600; }
.qr-list { list-style: decimal; padding: 0 14px 0 36px; }
.qr-list li { padding: 10px 0; overflow-wrap: anywhere; }
.qr-branch { margin-left:8px; cursor:pointer; color:var(--color-primary); background:transparent;
  border:1px solid currentColor; border-radius:5px; padding:2px 5px; font-size:12px; white-space:nowrap; }
.qr-list li + li { border-top: 1px solid var(--color-border); }
.qr-list li::marker, dt { color: var(--color-text-secondary); font-size: 12px; }
.qr-title, dl { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: center; white-space: pre-wrap; }
dl { margin-top: 5px; }
dl > div { display: flex; align-items: baseline; gap: 6px; max-width: 100%; }
dd { margin: 0; min-width: 0; }
.qr-scroll :deep(a) { display: inline-block; margin-right: 6px; font-weight: 500; color: var(--color-primary-hover); font-size: 12px; }
.qr-scroll td :deep(a) { display: block; }
.qr-scroll :deep(a:hover) { text-decoration: underline; }
.qr-scroll :deep(pre) { font: 12px/1.6 'SF Mono', Menlo, Consolas, monospace; white-space: pre; tab-size: 4; overflow: auto; }
.qr-scroll :deep(small) { color: var(--color-primary); }
.qr-scroll :deep(.katex-display) { overflow: auto; margin: 3px 0; }
[data-view="graph"] .qr-scroll { display: flex; }
.qr-graph { margin: auto; flex: none; width: 100%; min-width: 400px; }
.qr-graph rect { fill: var(--color-bg-secondary); stroke: var(--color-border); }
.qr-primary rect { fill: color-mix(in srgb, var(--color-primary) 10%, var(--color-bg)); stroke: var(--color-primary); }
.qr-graph text { text-anchor: middle; dominant-baseline: central; font-size: 12px; fill: var(--color-text); }
.qr-edge { fill: none; stroke: var(--color-text-secondary); stroke-width: 1.2; }
.qr-graph .qr-relation { font-size: 11px; paint-order: stroke; stroke: var(--color-bg); stroke-width: 5px; }
nav { display: flex; justify-content: space-between; align-items: center; gap: 4px; padding: 4px 8px; font-size: 12px; border-top: 1px solid var(--color-border); }
nav button { padding: 3px 6px; color: var(--color-primary-hover); }
nav button:disabled { opacity: .45; }
</style>
