<template>
  <div
    xmlns="http://www.w3.org/1999/xhtml"
    class="pmv"
    :class="[
      `pmv-${spec.projection}`,
      {
        'pmv-loading': isLoading && !result,
        'pmv-error': isError && !result,
      },
    ]"
  >
    <!-- Loading without prior result -->
    <template v-if="isLoading && !result">
      <div class="pmv-head">
        <span class="pmv-kind">pointer</span>
        <span class="pmv-proj">{{ spec.projection }}</span>
        <span class="pmv-id" :title="spec.pointerId">{{ shortId }}</span>
      </div>
      <div class="pmv-status">
        <Loader2 :size="13" class="pmv-spin" />
        <span>Resolving pointer projection...</span>
      </div>
    </template>

    <!-- Error / Offline fallback without prior result -->
    <template v-else-if="isError && !result">
      <div class="pmv-head">
        <span class="pmv-kind pmv-kind-err">offline</span>
        <span class="pmv-proj">{{ spec.projection }}</span>
        <span class="pmv-id" :title="spec.pointerId">{{ shortId }}</span>
      </div>
      <div class="pmv-fallback">
        <div class="pmv-fallback-title">{{ spec.alias || fallbackText || spec.pointerId }}</div>
        <div class="pmv-fallback-msg" :title="state?.error">{{ state?.error || 'Gateway unavailable' }}</div>
        <button class="pmv-retry" type="button" @mousedown.stop @click.stop="$emit('retry')">
          <RefreshCw :size="11" />
          <span>Retry</span>
        </button>
      </div>
    </template>

    <!-- Badge projection (compact single-row pill) -->
    <template v-else-if="spec.projection === 'badge'">
      <div class="pmv-badge-row">
        <span class="pmv-kind">{{ result?.kind || 'pointer' }}</span>
        <span class="pmv-badge-label" :title="displayTitle">{{ displayTitle }}</span>
        <span class="pmv-id" :title="spec.pointerId">{{ shortId }}</span>
      </div>
    </template>

    <!-- Card projection -->
    <template v-else-if="spec.projection === 'card'">
      <div class="pmv-head">
        <span class="pmv-kind">{{ result?.kind || 'pointer' }}</span>
        <span class="pmv-title" :title="displayTitle">{{ displayTitle }}</span>
        <span v-if="isError" class="pmv-stale">stale</span>
        <span class="pmv-id" :title="spec.pointerId">{{ shortId }}</span>
      </div>
      <div class="pmv-body pmv-card-body">
        <div v-if="result?.summaryText" class="pmv-summary">{{ result.summaryText }}</div>
        <div class="pmv-meta-row">
          <span v-if="cardMeta.members !== null">members: {{ cardMeta.members }}</span>
          <span v-if="cardMeta.edges !== null">edges: {{ cardMeta.edges }}</span>
          <span v-if="cardMeta.hash" class="pmv-mono">{{ cardMeta.hash }}</span>
        </div>
        <div v-if="cardProps.length > 0" class="pmv-kv-list">
          <div v-for="[k, v] in cardProps" :key="k" class="pmv-kv">
            <span class="pmv-kv-k">{{ k }}</span>
            <span class="pmv-kv-v">{{ v }}</span>
          </div>
        </div>
      </div>
    </template>

    <!-- Tree projection -->
    <template v-else-if="spec.projection === 'tree'">
      <div class="pmv-head">
        <span class="pmv-kind">{{ result?.kind || 'tree' }}</span>
        <span class="pmv-title" :title="displayTitle">{{ displayTitle }}</span>
        <span class="pmv-badge-count">{{ treeRows.length }} nodes</span>
      </div>
      <div class="pmv-body pmv-tree-body">
        <div
          v-for="item in treeRows"
          :key="item.id + ':' + item.depth"
          class="pmv-tree-row"
          :style="{ paddingLeft: `${item.depth * 14 + 4}px` }"
        >
          <span class="pmv-tree-branch">{{ item.depth > 0 ? '|-' : '*' }}</span>
          <span class="pmv-tree-label" :title="item.label">{{ item.label }}</span>
          <span class="pmv-tree-kind">{{ item.kind }}</span>
        </div>
      </div>
    </template>

    <!-- Table projection -->
    <template v-else-if="spec.projection === 'table'">
      <div class="pmv-head">
        <span class="pmv-kind">{{ result?.kind || 'table' }}</span>
        <span class="pmv-title" :title="displayTitle">{{ displayTitle }}</span>
        <span class="pmv-badge-count">{{ tableData.rows.length }} rows</span>
      </div>
      <div class="pmv-body pmv-table-wrap">
        <table class="pmv-table">
          <thead>
            <tr>
              <th v-for="(col, idx) in tableData.columns" :key="idx">{{ col }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, rIdx) in tableData.rows" :key="rIdx">
              <td v-for="(_, cIdx) in tableData.columns" :key="cIdx">{{ formatCell(row[cIdx]) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- Code projection -->
    <template v-else-if="spec.projection === 'code'">
      <div class="pmv-head">
        <span class="pmv-kind">{{ codeData.language }}</span>
        <span class="pmv-title pmv-mono" :title="codeData.relPath || displayTitle">{{ codeData.relPath || displayTitle }}</span>
        <span class="pmv-badge-count">{{ codeData.lineCount }} lines</span>
      </div>
      <pre class="pmv-body pmv-code" v-html="highlightedCodeHtml"></pre>
    </template>

    <!-- Citation projection -->
    <template v-else-if="spec.projection === 'citation'">
      <div class="pmv-head">
        <span class="pmv-kind">{{ citationData.citeKey || result?.kind || 'citation' }}</span>
        <span class="pmv-title" :title="citationData.title">{{ citationData.title }}</span>
        <span v-if="citationData.year" class="pmv-badge-count">{{ citationData.year }}</span>
      </div>
      <div class="pmv-body pmv-citation-body">
        <blockquote v-if="citationData.quoteText" class="pmv-quote">{{ citationData.quoteText }}</blockquote>
        <div class="pmv-cite-line">{{ citationData.formatted }}</div>
        <div v-if="citationData.doi || citationData.page" class="pmv-meta-row">
          <span v-if="citationData.page">p. {{ citationData.page }}</span>
          <span v-if="citationData.doi" class="pmv-mono">doi:{{ citationData.doi }}</span>
        </div>
      </div>
    </template>

    <!-- Graph projection -->
    <template v-else-if="spec.projection === 'graph'">
      <div class="pmv-head">
        <span class="pmv-kind">{{ result?.kind || 'graph' }}</span>
        <span class="pmv-title" :title="displayTitle">{{ displayTitle }}</span>
        <span class="pmv-badge-count">{{ graphData.nodes.length }}N / {{ graphData.edges.length }}E</span>
      </div>
      <div class="pmv-body pmv-graph-body">
        <svg v-if="graphPreview.nodes.length > 0" class="pmv-graph-svg" viewBox="0 0 280 112">
          <line
            v-for="(edge, idx) in graphPreview.edges"
            :key="'e-' + idx"
            :x1="edge.x1"
            :y1="edge.y1"
            :x2="edge.x2"
            :y2="edge.y2"
            class="pmv-graph-edge"
          />
          <g v-for="gn in graphPreview.nodes" :key="gn.id" :transform="`translate(${gn.x}, ${gn.y})`">
            <circle r="7" class="pmv-graph-node" />
            <text y="15" text-anchor="middle" class="pmv-graph-label">{{ gn.shortLabel }}</text>
          </g>
        </svg>
        <div v-else class="pmv-summary">Empty graph</div>
      </div>
    </template>

    <!-- Cards projection -->
    <template v-else-if="spec.projection === 'cards'">
      <div class="pmv-head">
        <span class="pmv-kind">{{ result?.kind || 'cards' }}</span>
        <span class="pmv-title" :title="displayTitle">{{ displayTitle }}</span>
        <span class="pmv-badge-count">{{ cardsList.length }} cards</span>
      </div>
      <div class="pmv-body pmv-cards-list">
        <div v-for="card in cardsList" :key="card.id" class="pmv-flashcard">
          <div class="pmv-fc-front">{{ card.front }}</div>
          <div v-if="card.back" class="pmv-fc-back">{{ card.back }}</div>
        </div>
      </div>
    </template>

    <!-- Markdown projection -->
    <template v-else>
      <div class="pmv-head">
        <span class="pmv-kind">{{ result?.kind || 'markdown' }}</span>
        <span class="pmv-title" :title="displayTitle">{{ displayTitle }}</span>
        <span class="pmv-id" :title="spec.pointerId">{{ shortId }}</span>
      </div>
      <div class="pmv-body pmv-markdown markdown-body" v-html="renderedMarkdownHtml"></div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Loader2, RefreshCw } from 'lucide-vue-next'
import type { PointerRefSpec } from '@/types'
import type { PointerProjectionState } from '@/services/polymorphicViews'
import { highlightCode } from '@/utils/highlight'
import { renderMarkdown } from '@/utils/markdown'

const props = defineProps<{
  spec: PointerRefSpec
  state?: PointerProjectionState
  fallbackText?: string
}>()

defineEmits<{
  retry: []
}>()

const result = computed(() => props.state?.result)
const isLoading = computed(() => !props.state || props.state.status === 'loading')
const isError = computed(() => props.state?.status === 'error')

const shortId = computed(() => {
  const raw = (result.value?.pointerId || props.spec.pointerId || '').trim()
  if (raw.length <= 16) return raw
  return `${raw.slice(0, 8)}..${raw.slice(-5)}`
})

const displayTitle = computed(() => {
  return result.value?.label || props.spec.alias || props.fallbackText || props.spec.pointerId
})

const payload = computed<Record<string, unknown>>(() => result.value?.payload ?? {})

function formatCell(val: unknown): string {
  if (val === null || val === undefined) return ''
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val)
  return JSON.stringify(val)
}

const cardMeta = computed(() => {
  const p = payload.value
  const members = typeof p.memberCount === 'number' ? p.memberCount : null
  const edges = typeof p.edgeCount === 'number' ? p.edgeCount : null
  const hash = typeof p.canonicalHash === 'string' && p.canonicalHash ? p.canonicalHash.slice(0, 10) : ''
  return { members, edges, hash }
})

const cardProps = computed<Array<[string, string]>>(() => {
  const rawProps = payload.value.props
  if (!rawProps || typeof rawProps !== 'object' || Array.isArray(rawProps)) return []
  return Object.entries(rawProps as Record<string, unknown>)
    .slice(0, 4)
    .map(([k, v]) => [k, formatCell(v)])
})

interface TreeItem {
  id: string
  label: string
  kind: string
  depth: number
}

const treeRows = computed<TreeItem[]>(() => {
  const root = payload.value.root as { id?: string; label?: string; kind?: string; children?: unknown[] } | undefined
  if (!root || typeof root !== 'object') return []
  const out: TreeItem[] = []
  const walk = (node: { id?: string; label?: string; kind?: string; children?: unknown[] }, depth: number) => {
    if (out.length >= 24) return
    out.push({
      id: String(node.id ?? `n-${out.length}`),
      label: String(node.label ?? 'node'),
      kind: String(node.kind ?? ''),
      depth,
    })
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (child && typeof child === 'object') {
          walk(child as { id?: string; label?: string; kind?: string; children?: unknown[] }, depth + 1)
        }
      }
    }
  }
  walk(root, 0)
  return out
})

const tableData = computed(() => {
  const p = payload.value
  const columns = Array.isArray(p.columns) ? p.columns.map(c => String(c)) : []
  const rows = Array.isArray(p.rows)
    ? p.rows.slice(0, 10).map(r => (Array.isArray(r) ? r : [r]))
    : []
  return { columns, rows }
})

const codeData = computed(() => {
  const p = payload.value
  const code = typeof p.code === 'string' ? p.code : ''
  const language = typeof p.language === 'string' && p.language ? p.language : 'text'
  const relPath = typeof p.relPath === 'string' ? p.relPath : ''
  const lineCount = typeof p.lineCount === 'number' ? p.lineCount : (code ? code.split(/\r?\n/).length : 0)
  return { code, language, relPath, lineCount }
})

const highlightedCodeHtml = computed(() => highlightCode(codeData.value.code, codeData.value.language))

const citationData = computed(() => {
  const p = payload.value
  return {
    title: typeof p.title === 'string' ? p.title : displayTitle.value,
    citeKey: typeof p.citeKey === 'string' ? p.citeKey : '',
    year: p.year !== null && p.year !== undefined ? String(p.year) : '',
    quoteText: typeof p.quoteText === 'string' ? p.quoteText : '',
    formatted: typeof p.formatted === 'string' ? p.formatted : result.value?.summaryText ?? '',
    doi: typeof p.doi === 'string' ? p.doi : '',
    page: typeof p.page === 'string' ? p.page : '',
  }
})

const graphData = computed(() => {
  const p = payload.value
  const nodes = Array.isArray(p.nodes)
    ? p.nodes.filter((n): n is { id: string; kind: string; label: string } => Boolean(n && typeof n === 'object'))
    : []
  const edges = Array.isArray(p.edges)
    ? p.edges.filter((e): e is { src: string; dst: string; relType: string } => Boolean(e && typeof e === 'object'))
    : []
  return { nodes, edges }
})

const graphPreview = computed(() => {
  const sampleNodes = graphData.value.nodes.slice(0, 10)
  const count = sampleNodes.length
  if (count === 0) return { nodes: [], edges: [] }

  const cx = 140
  const cy = 54
  const rx = count === 1 ? 0 : 104
  const ry = count === 1 ? 0 : 34
  const posMap = new Map<string, { x: number; y: number }>()

  const nodes = sampleNodes.map((n, idx) => {
    const angle = (Math.PI * 2 * idx) / Math.max(1, count) - Math.PI / 2
    const x = cx + Math.cos(angle) * rx
    const y = cy + Math.sin(angle) * ry
    posMap.set(n.id, { x, y })
    const rawLabel = String(n.label || n.id)
    const shortLabel = rawLabel.length > 10 ? `${rawLabel.slice(0, 9)}..` : rawLabel
    return { id: n.id, x, y, shortLabel }
  })

  const edges = graphData.value.edges
    .map(e => {
      const a = posMap.get(e.src)
      const b = posMap.get(e.dst)
      if (!a || !b) return null
      return { x1: a.x, y1: a.y, x2: b.x, y2: b.y }
    })
    .filter((e): e is { x1: number; y1: number; x2: number; y2: number } => e !== null)

  return { nodes, edges }
})

const cardsList = computed(() => {
  const raw = payload.value.cards
  if (!Array.isArray(raw)) return []
  return raw
    .slice(0, 6)
    .filter((c): c is { id: string; front: string; back: string } => Boolean(c && typeof c === 'object'))
})

const renderedMarkdownHtml = computed(() => {
  const md = result.value?.markdown || result.value?.summaryText || ''
  return renderMarkdown(md)
})
</script>

<style scoped>
.pmv {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: transparent;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  overflow: hidden;
  box-sizing: border-box;
  color: var(--color-text);
  font-size: 12px;
}

.pmv-badge {
  justify-content: center;
  padding: 0 10px;
}

.pmv-badge-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.pmv-badge-label {
  flex: 1;
  min-width: 0;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pmv-head {
  flex: none;
  min-height: 24px;
  padding: 2px 8px;
  display: flex;
  align-items: center;
  gap: 6px;
  background: rgba(59, 130, 246, 0.06);
  border-bottom: 1px solid var(--color-border);
  font-size: 11px;
}

.pmv-kind {
  flex: none;
  padding: 0 5px;
  border-radius: 4px;
  background: rgba(59, 130, 246, 0.14);
  color: var(--color-primary);
  font-weight: 600;
  font-size: 10px;
  line-height: 16px;
  max-width: 90px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pmv-kind-err {
  background: rgba(239, 68, 68, 0.14);
  color: #dc2626;
}

.pmv-proj,
.pmv-badge-count {
  flex: none;
  font-size: 10px;
  color: var(--color-text-secondary);
}

.pmv-stale {
  flex: none;
  font-size: 10px;
  color: #d97706;
}

.pmv-title {
  flex: 1;
  min-width: 0;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pmv-id {
  flex: none;
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  font-size: 10px;
  color: var(--color-text-secondary);
}

.pmv-mono {
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
}

.pmv-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 6px 8px;
}

.pmv-status {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--color-text-secondary);
  font-size: 11px;
  padding: 6px 8px;
}

.pmv-spin {
  animation: pmv-rotate 1s linear infinite;
}

@keyframes pmv-rotate {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.pmv-fallback {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  padding: 6px 10px;
}

.pmv-fallback-title {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pmv-fallback-msg {
  font-size: 11px;
  color: var(--color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pmv-retry {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  color: var(--color-text);
  border-radius: 4px;
  padding: 2px 7px;
  font-size: 11px;
  cursor: pointer;
}

.pmv-retry:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.pmv-summary {
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--color-text);
  margin-bottom: 4px;
}

.pmv-meta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 10px;
  color: var(--color-text-secondary);
}

.pmv-kv-list {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pmv-kv {
  display: flex;
  gap: 6px;
  font-size: 11px;
}

.pmv-kv-k {
  flex: none;
  color: var(--color-text-secondary);
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
}

.pmv-kv-v {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pmv-tree-row {
  display: flex;
  align-items: center;
  gap: 5px;
  line-height: 18px;
  font-size: 11px;
}

.pmv-tree-branch {
  flex: none;
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  color: var(--color-text-secondary);
}

.pmv-tree-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pmv-tree-kind {
  flex: none;
  font-size: 10px;
  color: var(--color-text-secondary);
}

.pmv-table-wrap {
  padding: 0;
}

.pmv-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
}

.pmv-table th,
.pmv-table td {
  padding: 3px 6px;
  border-bottom: 1px solid var(--color-border);
  border-right: 1px solid var(--color-border);
  text-align: left;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pmv-table th {
  font-weight: 600;
  background: rgba(0, 0, 0, 0.03);
}

.pmv-code {
  margin: 0;
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  font-size: 11.5px;
  line-height: 1.45;
  white-space: pre;
}

.pmv-quote {
  margin: 0 0 4px;
  padding: 2px 0 2px 8px;
  border-left: 3px solid var(--color-primary);
  font-style: italic;
  font-size: 11.5px;
  line-height: 1.4;
}

.pmv-cite-line {
  font-size: 11px;
  line-height: 1.4;
  color: var(--color-text);
}

.pmv-graph-body {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px;
}

.pmv-graph-svg {
  width: 100%;
  height: 100%;
}

.pmv-graph-edge {
  stroke: var(--color-border);
  stroke-width: 1.2;
}

.pmv-graph-node {
  fill: var(--color-primary);
  opacity: 0.85;
}

.pmv-graph-label {
  fill: var(--color-text);
  font-size: 8px;
}

.pmv-cards-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pmv-flashcard {
  border: 1px solid var(--color-border);
  border-radius: 4px;
  padding: 4px 6px;
  background: rgba(0, 0, 0, 0.02);
}

.pmv-fc-front {
  font-weight: 600;
  font-size: 11px;
}

.pmv-fc-back {
  margin-top: 2px;
  font-size: 11px;
  color: var(--color-text-secondary);
}

.pmv-markdown {
  font-size: 11.5px;
  line-height: 1.45;
}

.pmv-markdown :deep(h1),
.pmv-markdown :deep(h2),
.pmv-markdown :deep(h3) {
  font-size: 12px;
  margin: 0 0 4px;
}

.pmv-markdown :deep(p),
.pmv-markdown :deep(ul) {
  margin: 0 0 4px;
}
</style>
