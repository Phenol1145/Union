<template>
  <div class="panel-root">
    <!-- 模式切换与预设查询 -->
    <div class="section-header">
      <div class="mode-switch">
        <button
          class="mode-btn"
          :class="{ active: queryMode === 'cypher' }"
          @click="switchMode('cypher')"
        >
          Cypher 图查询
        </button>
        <button
          class="mode-btn"
          :class="{ active: queryMode === 'sql' }"
          @click="switchMode('sql')"
        >
          SQL 关系查询
        </button>
      </div>
      <button class="run-btn" :disabled="running" @click="runQuery">
        <Play :size="13" />
        <span>{{ running ? '执行中...' : '运行' }}</span>
      </button>
    </div>

    <div class="preset-bar">
      <button
        v-for="preset in activePresets"
        :key="preset.label"
        class="preset-chip"
        :title="preset.query"
        @click="applyPreset(preset.query)"
      >
        {{ preset.label }}
      </button>
    </div>

    <textarea
      v-model="queryText"
      class="query-input"
      rows="4"
      spellcheck="false"
      :placeholder="queryMode === 'cypher'
        ? '输入 openCypher，例如: MATCH (n) RETURN n LIMIT 30'
        : '输入 SQL，例如: SELECT id, kind, label FROM nodes LIMIT 30'"
      @keydown.meta.enter.prevent="runQuery"
      @keydown.ctrl.enter.prevent="runQuery"
    ></textarea>

    <!-- 直接按 Pointer ID / 别名查阅 -->
    <div class="direct-inspect">
      <input
        v-model="manualPointerId"
        type="text"
        class="inline-input"
        placeholder="直接输入 Pointer ID (ptr:...) 或别名执行 decompose / whereUsed"
        @keydown.enter.prevent="inspectPointer(manualPointerId)"
      />
      <button
        class="mini-btn"
        :disabled="!manualPointerId.trim() || inspecting"
        @click="inspectPointer(manualPointerId)"
      >
        <Search :size="13" />
        <span>检视</span>
      </button>
    </div>

    <div v-if="queryError" class="error-box">
      <AlertCircle :size="14" />
      <span>{{ queryError }}</span>
    </div>

    <!-- Pointer 检视器（decompose + whereUsed） -->
    <div v-if="inspectedId" class="inspector-card">
      <div class="inspector-head">
        <div class="inspector-title">
          <Network :size="14" />
          <span class="mono">{{ inspectedId }}</span>
        </div>
        <button class="icon-btn" title="关闭检视" @click="clearInspector">
          <X :size="13" />
        </button>
      </div>

      <div v-if="history.length > 1" class="breadcrumb-row">
        <button
          v-for="item in history"
          :key="item"
          class="crumb-chip"
          :class="{ current: item === inspectedId }"
          @click="inspectPointer(item, false)"
        >
          {{ shortId(item) }}
        </button>
      </div>

      <div v-if="inspecting" class="muted-note">正在调用 pointer.decompose / pointer.whereUsed ...</div>
      <div v-else-if="inspectError" class="error-box compact">
        <AlertCircle :size="13" />
        <span>{{ inspectError }}</span>
      </div>
      <template v-else-if="decomposed">
        <div class="meta-line">
          <span class="kind-badge">{{ decomposed.root.kind }}</span>
          <span class="root-label">{{ decomposed.root.label || '(无标签)' }}</span>
        </div>

        <!-- 子图成员（decompose） -->
        <div class="sub-block">
          <div class="sub-title">
            <span>子图成员 · decompose ({{ decomposed.members.length }})</span>
          </div>
          <div v-if="decomposed.members.length === 0" class="muted-note">
            原子节点（无下级成员）
          </div>
          <div v-else class="item-list">
            <button
              v-for="m in decomposed.members"
              :key="m.edgeId"
              class="pointer-row"
              @click="inspectPointer(m.node.id)"
            >
              <span class="kind-badge small">{{ m.node.kind }}</span>
              <span class="row-label">{{ m.node.label || '(无标签)' }}</span>
              <span class="mono dim">{{ shortId(m.node.id) }}</span>
              <ChevronRight :size="13" class="dim" />
            </button>
          </div>
        </div>

        <!-- 内部边 -->
        <div v-if="decomposed.internalEdges.length > 0" class="sub-block">
          <div class="sub-title">
            <span>内部关系边 ({{ decomposed.internalEdges.length }})</span>
          </div>
          <div class="edge-list">
            <div v-for="edge in decomposed.internalEdges" :key="edge.id" class="edge-row">
              <button class="ptr-link" @click="inspectPointer(edge.srcId)">{{ shortId(edge.srcId) }}</button>
              <span class="rel-pill">{{ edge.relType }}</span>
              <button class="ptr-link" @click="inspectPointer(edge.dstId)">{{ shortId(edge.dstId) }}</button>
            </div>
          </div>
        </div>

        <!-- 跨结构复用（whereUsed） -->
        <div class="sub-block">
          <div class="sub-title">
            <span>跨结构复用 · whereUsed ({{ whereUsedList.length }})</span>
          </div>
          <div v-if="whereUsedList.length === 0" class="muted-note">
            暂未被其他上层复合节点复用
          </div>
          <div v-else class="item-list">
            <button
              v-for="parent in whereUsedList"
              :key="parent.id"
              class="pointer-row"
              @click="inspectPointer(parent.id)"
            >
              <span class="kind-badge small accent">{{ parent.kind }}</span>
              <span class="row-label">{{ parent.label || '(无标签)' }}</span>
              <span class="mono dim">{{ shortId(parent.id) }}</span>
              <ChevronRight :size="13" class="dim" />
            </button>
          </div>
        </div>
      </template>
    </div>

    <!-- 查询结果列表 -->
    <div class="results-section">
      <div class="sub-title">
        <span>查询结果 ({{ rows.length }})</span>
        <span v-if="lastDurationMs !== null" class="dim">{{ lastDurationMs }} ms</span>
      </div>

      <div v-if="rows.length === 0 && !running && !queryError" class="empty-hint">
        暂无结果。可点击顶部「同步指针」将 Vault 索引写入 Pointer Kernel，再执行查询。
      </div>

      <div v-else class="result-cards">
        <div v-for="(row, idx) in rows" :key="idx" class="result-card">
          <div class="result-head">
            <span class="row-index">#{{ idx + 1 }}</span>
            <div class="ptr-chips">
              <button
                v-for="pid in extractPointerIds(row)"
                :key="pid"
                class="ptr-link"
                title="点击调用 pointer.decompose 与 pointer.whereUsed"
                @click="inspectPointer(pid)"
              >
                {{ shortId(pid) }}
              </button>
            </div>
          </div>
          <pre class="json-pre">{{ formatRow(row) }}</pre>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { AlertCircle, ChevronRight, Network, Play, Search, X } from 'lucide-vue-next'
import { gatewayVol } from '@/services/gatewayVol'

interface PointerNode {
  id: string
  kind: string
  label: string
  props: Record<string, unknown>
  contentHash?: string | null
  createdAt?: number
  updatedAt?: number
}

interface PointerEdge {
  id: string
  srcId: string
  dstId: string
  relType: string
  orderIndex?: number | null
}

interface DecomposeResult {
  root: PointerNode
  members: Array<{ node: PointerNode; orderIndex: number; edgeId: string; props: Record<string, unknown> }>
  internalEdges: PointerEdge[]
}

const props = defineProps<{
  focusPointerId?: string | null
}>()

const CYPHER_PRESETS = [
  { label: '全部节点', query: 'MATCH (n) RETURN n LIMIT 30' },
  { label: '包含关系', query: 'MATCH (a)-[r:CONTAINS]->(b) RETURN a, r, b LIMIT 30' },
  { label: 'Vault 文件', query: "MATCH (n) WHERE n.kind = 'vault.file' RETURN n LIMIT 30" },
]

const SQL_PRESETS = [
  { label: '最新节点', query: 'SELECT id, kind, label, updated_at FROM nodes ORDER BY updated_at DESC LIMIT 30' },
  { label: '类型统计', query: 'SELECT kind, COUNT(*) AS cnt FROM nodes GROUP BY kind ORDER BY cnt DESC' },
  { label: '关系分布', query: 'SELECT rel_type, COUNT(*) AS cnt FROM edges GROUP BY rel_type ORDER BY cnt DESC' },
]

const queryMode = ref<'cypher' | 'sql'>('cypher')
const queryText = ref(CYPHER_PRESETS[0].query)
const rows = ref<Record<string, unknown>[]>([])
const running = ref(false)
const queryError = ref<string | null>(null)
const lastDurationMs = ref<number | null>(null)

const manualPointerId = ref('')
const inspectedId = ref<string | null>(null)
const inspecting = ref(false)
const inspectError = ref<string | null>(null)
const decomposed = ref<DecomposeResult | null>(null)
const whereUsedList = ref<PointerNode[]>([])
const history = ref<string[]>([])

const activePresets = computed(() => (queryMode.value === 'cypher' ? CYPHER_PRESETS : SQL_PRESETS))

function switchMode(mode: 'cypher' | 'sql') {
  if (queryMode.value === mode) return
  queryMode.value = mode
  queryText.value = mode === 'cypher' ? CYPHER_PRESETS[0].query : SQL_PRESETS[0].query
}

function applyPreset(query: string) {
  queryText.value = query
  void runQuery()
}

function shortId(id: string): string {
  return id.length > 22 ? `${id.slice(0, 14)}…${id.slice(-5)}` : id
}

function extractPointerIds(value: unknown): string[] {
  const found = new Set<string>()
  const walk = (v: unknown, depth: number) => {
    if (depth > 5 || v === null || v === undefined) return
    if (typeof v === 'string') {
      const matches = v.match(/ptr:[A-Za-z0-9_-]+/g)
      if (matches) {
        for (const m of matches) found.add(m)
      }
      return
    }
    if (Array.isArray(v)) {
      for (const item of v) walk(item, depth + 1)
      return
    }
    if (typeof v === 'object') {
      for (const item of Object.values(v as Record<string, unknown>)) {
        walk(item, depth + 1)
      }
    }
  }
  walk(value, 0)
  return Array.from(found)
}

function formatRow(row: Record<string, unknown>): string {
  try {
    const text = JSON.stringify(row, null, 2)
    return text.length > 900 ? `${text.slice(0, 900)}\n...` : text
  } catch {
    return String(row)
  }
}

async function runQuery() {
  const text = queryText.value.trim()
  if (!text) return
  running.value = true
  queryError.value = null
  const start = performance.now()
  try {
    const result =
      queryMode.value === 'cypher'
        ? await gatewayVol.rpc<Record<string, unknown>[]>('pointer', 'cypher', { query: text })
        : await gatewayVol.rpc<Record<string, unknown>[]>('pointer', 'sql', { sql: text })
    rows.value = Array.isArray(result) ? result : []
    lastDurationMs.value = Math.round(performance.now() - start)
  } catch (err) {
    queryError.value = err instanceof Error ? err.message : String(err)
    rows.value = []
    lastDurationMs.value = null
  } finally {
    running.value = false
  }
}

async function inspectPointer(rawId: string, pushHistory = true) {
  const id = rawId.trim()
  if (!id) return
  inspectedId.value = id
  manualPointerId.value = id
  inspecting.value = true
  inspectError.value = null
  if (pushHistory) {
    const existing = history.value.indexOf(id)
    if (existing >= 0) {
      history.value = history.value.slice(0, existing + 1)
    } else {
      history.value = [...history.value.slice(-5), id]
    }
  }
  try {
    const [dec, used] = await Promise.all([
      gatewayVol.rpc<DecomposeResult>('pointer', 'decompose', { idOrAlias: id, depth: 1 }),
      gatewayVol.rpc<PointerNode[]>('pointer', 'whereUsed', { idOrAlias: id }),
    ])
    decomposed.value = dec
    whereUsedList.value = Array.isArray(used) ? used : []
  } catch (err) {
    decomposed.value = null
    whereUsedList.value = []
    inspectError.value = err instanceof Error ? err.message : String(err)
  } finally {
    inspecting.value = false
  }
}

function clearInspector() {
  inspectedId.value = null
  decomposed.value = null
  whereUsedList.value = []
  inspectError.value = null
  history.value = []
}

watch(
  () => props.focusPointerId,
  (nextId) => {
    if (nextId && nextId.trim()) {
      void inspectPointer(nextId)
    }
  },
  { immediate: true },
)

onMounted(() => {
  void runQuery()
})

defineExpose({ refresh: runQuery, inspectPointer })
</script>

<style scoped>
.panel-root {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 12px;
  color: var(--color-text, #1f2937);
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mode-switch {
  display: inline-flex;
  background: var(--color-bg-secondary, #f3f4f6);
  border-radius: 6px;
  padding: 2px;
  gap: 2px;
}

.mode-btn {
  border: none;
  background: transparent;
  padding: 4px 10px;
  border-radius: 4px;
  font-size: 12px;
  color: var(--color-text-secondary, #6b7280);
  cursor: pointer;
}

.mode-btn.active {
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #111827);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.run-btn,
.mini-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border: none;
  border-radius: 6px;
  background: #2563eb;
  color: #ffffff;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.run-btn:disabled,
.mini-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.preset-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.preset-chip {
  border: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f9fafb);
  color: var(--color-text-secondary, #4b5563);
  border-radius: 999px;
  padding: 2px 8px;
  font-size: 11px;
  cursor: pointer;
}

.preset-chip:hover {
  border-color: #2563eb;
  color: #2563eb;
}

.query-input {
  width: 100%;
  resize: vertical;
  padding: 8px 10px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 6px;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #111827);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 1.45;
  box-sizing: border-box;
}

.direct-inspect {
  display: flex;
  gap: 6px;
}

.inline-input {
  flex: 1;
  min-width: 0;
  padding: 5px 8px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 6px;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #111827);
  font-size: 12px;
}

.error-box {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 6px;
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.28);
  color: #dc2626;
  font-size: 12px;
  word-break: break-word;
}

.error-box.compact {
  padding: 6px 8px;
}

.inspector-card {
  border: 1px solid rgba(37, 99, 235, 0.35);
  border-radius: 8px;
  background: var(--color-bg-secondary, #f8fafc);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.inspector-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.inspector-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
  color: #2563eb;
  overflow: hidden;
}

.icon-btn {
  border: none;
  background: transparent;
  color: var(--color-text-secondary, #6b7280);
  cursor: pointer;
  padding: 2px;
  border-radius: 4px;
}

.icon-btn:hover {
  background: var(--color-border, #e5e7eb);
}

.breadcrumb-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.crumb-chip {
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg, #ffffff);
  color: var(--color-text-secondary, #4b5563);
  border-radius: 4px;
  padding: 1px 6px;
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  cursor: pointer;
}

.crumb-chip.current {
  border-color: #2563eb;
  color: #2563eb;
  font-weight: 600;
}

.meta-line {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.kind-badge {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(37, 99, 235, 0.12);
  color: #2563eb;
  font-size: 11px;
  font-weight: 600;
}

.kind-badge.small {
  font-size: 10px;
  padding: 1px 5px;
}

.kind-badge.accent {
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
}

.root-label {
  font-weight: 600;
}

.sub-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sub-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-secondary, #6b7280);
  text-transform: uppercase;
  letter-spacing: 0.02em;
}

.item-list,
.edge-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pointer-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 5px 8px;
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 6px;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #111827);
  text-align: left;
  cursor: pointer;
  font-size: 12px;
}

.pointer-row:hover {
  border-color: #2563eb;
}

.row-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.edge-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11px;
}

.rel-pill {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--color-border, #e5e7eb);
  color: var(--color-text, #374151);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
}

.results-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.result-cards {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.result-card {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 6px;
  background: var(--color-bg, #ffffff);
  padding: 8px;
}

.result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 4px;
}

.row-index {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-secondary, #6b7280);
}

.ptr-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.ptr-link {
  border: 1px solid rgba(37, 99, 235, 0.35);
  background: rgba(37, 99, 235, 0.08);
  color: #2563eb;
  border-radius: 4px;
  padding: 1px 6px;
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  cursor: pointer;
}

.ptr-link:hover {
  background: rgba(37, 99, 235, 0.18);
}

.json-pre {
  margin: 0;
  font-size: 11px;
  line-height: 1.4;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--color-text, #1f2937);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.dim {
  color: var(--color-text-secondary, #6b7280);
  font-size: 11px;
}

.muted-note,
.empty-hint {
  font-size: 12px;
  color: var(--color-text-secondary, #6b7280);
  padding: 4px 0;
}
</style>
