<template>
  <div class="panel-root">
    <!-- 内部受控 Agent 遥测概览 -->
    <div class="top-actions">
      <span class="section-label">内部受控 Agent 状态与遥测</span>
      <button class="ghost-btn" :disabled="loadingTelemetry" @click="loadTelemetry">
        <RefreshCw :size="12" :class="{ spinning: loadingTelemetry }" />
        <span>刷新</span>
      </button>
    </div>

    <div v-if="telemetryError" class="error-box">
      <AlertCircle :size="14" />
      <span>{{ telemetryError }}</span>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-val">{{ globalStats?.activeSessionCount ?? 0 }}</div>
        <div class="kpi-label">活跃 Agent 会话</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-val">{{ globalStats?.totalSessionCount ?? sessions.length }}</div>
        <div class="kpi-label">总会话数</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-val">{{ formatNumber(globalStats?.totalTokens ?? 0) }}</div>
        <div class="kpi-label">累计 Tokens</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-val">{{ formatBytes(globalStats?.totalMemoryBytes ?? 0) }}</div>
        <div class="kpi-label">内存估算</div>
      </div>
    </div>

    <!-- 会话清单 -->
    <div class="sub-block">
      <div class="sub-title">受控会话列表 ({{ sessions.length }})</div>
      <div v-if="!loadingTelemetry && sessions.length === 0" class="muted-note">
        当前无活跃或已登记的内部 Agent 会话。
      </div>
      <div v-else class="session-list">
        <button
          v-for="s in sessions"
          :key="s.agentId"
          class="session-card"
          :class="{ selected: selectedAgentId === s.agentId }"
          @click="inspectAgent(s.agentId)"
        >
          <div class="session-top">
            <span class="session-name">{{ s.displayName || s.agentTypeName }}</span>
            <span class="status-pill" :class="statusClass(s.status)">{{ s.status }}</span>
          </div>
          <div v-if="s.currentObjective" class="session-obj">{{ s.currentObjective }}</div>
          <div class="session-meta">
            <span class="mono">{{ s.agentId }}</span>
            <span>Tokens {{ formatNumber(s.totalTokens?.total ?? 0) }}</span>
          </div>
        </button>
      </div>
    </div>

    <!-- 单会话实时状态（agents.getStatus） -->
    <div v-if="agentStatus" class="status-detail">
      <div class="sub-title">实时状态快照 · agents.getStatus</div>
      <div class="detail-grid">
        <div><strong>ID:</strong> <span class="mono">{{ agentStatus.agentId }}</span></div>
        <div><strong>状态:</strong> {{ agentStatus.status || (agentStatus.exists ? 'UNKNOWN' : 'NOT_FOUND') }}</div>
        <div v-if="agentStatus.taskId"><strong>Task:</strong> <span class="mono">{{ agentStatus.taskId }}</span></div>
        <div v-if="agentStatus.currentObjective"><strong>目标:</strong> {{ agentStatus.currentObjective }}</div>
      </div>
    </div>

    <!-- 历史记忆检索（db.queryMemory） -->
    <div class="sub-block memory-block">
      <div class="sub-title">历史记忆检索 · db.queryMemory ({{ memories.length }})</div>
      <div class="search-row">
        <input
          v-model="memorySearch"
          type="text"
          class="inline-input"
          placeholder="输入关键词检索通信与记忆记录..."
          @keydown.enter.prevent="queryMemories"
        />
        <button class="primary-btn" :disabled="loadingMemory" @click="queryMemories">
          <Search :size="12" />
          <span>检索</span>
        </button>
      </div>

      <div v-if="memoryError" class="error-box compact">
        <AlertCircle :size="13" />
        <span>{{ memoryError }}</span>
      </div>

      <div v-if="!loadingMemory && memories.length === 0 && !memoryError" class="muted-note">
        暂无匹配的记忆记录。
      </div>

      <div v-else class="memory-list">
        <div v-for="(mem, idx) in memories.slice(0, 20)" :key="String(mem.id ?? idx)" class="memory-card">
          <div class="memory-head">
            <span class="mem-topic">{{ String(mem.topic || mem.senderId || '记忆条目') }}</span>
            <span v-if="mem.senderId" class="mem-sender">{{ String(mem.senderId) }}</span>
          </div>
          <div class="memory-body">{{ formatMemoryContent(mem) }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { AlertCircle, RefreshCw, Search } from 'lucide-vue-next'
import { gatewayVol } from '@/services/gatewayVol'

interface AgentSessionView {
  agentId: string
  agentTypeName: string
  displayName: string
  status: string
  currentObjective?: string
  totalTokens?: { input: number; output: number; total: number }
}

interface GlobalStats {
  activeSessionCount: number
  totalSessionCount: number
  totalTokens: number
  totalMemoryBytes?: number
}

interface AgentStatusResult {
  agentId: string
  exists: boolean
  status?: string
  currentObjective?: string
  taskId?: string
}

const sessions = ref<AgentSessionView[]>([])
const globalStats = ref<GlobalStats | null>(null)
const loadingTelemetry = ref(false)
const telemetryError = ref<string | null>(null)

const selectedAgentId = ref<string | null>(null)
const agentStatus = ref<AgentStatusResult | null>(null)

const memorySearch = ref('')
const memories = ref<Record<string, unknown>[]>([])
const loadingMemory = ref(false)
const memoryError = ref<string | null>(null)

function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

function statusClass(status: string): string {
  const s = status.toUpperCase()
  if (s === 'BUSY' || s === 'RUNNING') return 'busy'
  if (s === 'IDLE' || s === 'READY') return 'idle'
  if (s === 'ERROR' || s === 'FAILED') return 'err'
  return 'neutral'
}

function formatMemoryContent(mem: Record<string, unknown>): string {
  if (typeof mem.content === 'string') return mem.content
  if (typeof mem.summary === 'string') return mem.summary
  return JSON.stringify(mem)
}

async function loadTelemetry() {
  loadingTelemetry.value = true
  telemetryError.value = null
  try {
    const res = await gatewayVol.rpc<{ sessions?: AgentSessionView[]; global?: GlobalStats }>(
      'agents',
      'getTelemetry',
      {},
    )
    sessions.value = Array.isArray(res?.sessions) ? res.sessions : []
    globalStats.value = res?.global ?? null
  } catch (err) {
    telemetryError.value = err instanceof Error ? err.message : String(err)
  } finally {
    loadingTelemetry.value = false
  }
}

async function inspectAgent(agentId: string) {
  selectedAgentId.value = agentId
  try {
    agentStatus.value = await gatewayVol.rpc<AgentStatusResult>('agents', 'getStatus', { agentId })
  } catch (err) {
    telemetryError.value = err instanceof Error ? err.message : String(err)
  }
}

async function queryMemories() {
  loadingMemory.value = true
  memoryError.value = null
  try {
    const params: Record<string, unknown> = {}
    if (memorySearch.value.trim()) {
      params.textSearch = memorySearch.value.trim()
    }
    const res = await gatewayVol.rpc<Record<string, unknown>[]>('db', 'queryMemory', params)
    memories.value = Array.isArray(res) ? res : []
  } catch (err) {
    memoryError.value = err instanceof Error ? err.message : String(err)
  } finally {
    loadingMemory.value = false
  }
}

async function refreshAll() {
  await Promise.all([loadTelemetry(), queryMemories()])
}

onMounted(() => {
  void refreshAll()
})

defineExpose({ refresh: refreshAll })
</script>

<style scoped>
.panel-root {
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: 12px;
  color: var(--color-text, #1f2937);
}

.top-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.section-label {
  font-weight: 600;
  font-size: 13px;
}

.ghost-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 6px;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #374151);
  font-size: 11px;
  cursor: pointer;
}

.primary-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 10px;
  border: none;
  border-radius: 6px;
  background: #2563eb;
  color: #ffffff;
  font-size: 12px;
  cursor: pointer;
}

.spinning {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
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
}

.error-box.compact {
  padding: 6px 8px;
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.kpi-card {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 8px;
  padding: 8px 10px;
  background: var(--color-bg-secondary, #f9fafb);
}

.kpi-val {
  font-size: 16px;
  font-weight: 700;
}

.kpi-label {
  margin-top: 2px;
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.sub-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sub-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-secondary, #6b7280);
  text-transform: uppercase;
}

.session-list,
.memory-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.session-card {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 6px;
  padding: 8px 10px;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #111827);
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.session-card.selected,
.session-card:hover {
  border-color: #2563eb;
}

.session-top,
.memory-head,
.session-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.session-name,
.mem-topic {
  font-weight: 600;
}

.session-obj {
  font-size: 11px;
  color: var(--color-text-secondary, #4b5563);
}

.session-meta,
.mem-sender {
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.status-pill {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
}

.status-pill.busy {
  background: rgba(37, 99, 235, 0.14);
  color: #2563eb;
}

.status-pill.idle {
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
}

.status-pill.err {
  background: rgba(239, 68, 68, 0.14);
  color: #dc2626;
}

.status-pill.neutral {
  background: var(--color-bg-secondary, #f3f4f6);
  color: var(--color-text-secondary, #4b5563);
}

.status-detail {
  border: 1px solid rgba(37, 99, 235, 0.3);
  border-radius: 6px;
  padding: 8px 10px;
  background: rgba(37, 99, 235, 0.05);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.detail-grid {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11px;
}

.memory-block {
  border-top: 1px solid var(--color-border, #e5e7eb);
  padding-top: 10px;
}

.search-row {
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

.memory-card {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 6px;
  padding: 8px 10px;
  background: var(--color-bg, #ffffff);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.memory-body {
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.muted-note {
  color: var(--color-text-secondary, #6b7280);
}
</style>
