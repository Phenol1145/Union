<template>
  <div class="panel-root">
    <div class="top-actions">
      <span class="section-label">Unicards 复习概览</span>
      <div class="btn-group">
        <button v-if="decks.length === 0 && !loading" class="ghost-btn" :disabled="seeding" @click="seedDemo">
          <Sparkles :size="13" />
          <span>{{ seeding ? '生成中...' : '示例牌组' }}</span>
        </button>
        <button class="ghost-btn" :disabled="loading" @click="load">
          <RefreshCw :size="13" :class="{ spinning: loading }" />
          <span>刷新</span>
        </button>
      </div>
    </div>

    <div v-if="error" class="error-box">
      <AlertCircle :size="14" />
      <span>{{ error }}</span>
    </div>

    <!-- 今日学习统计 KPI -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-val">{{ stats?.todayReviewed ?? 0 }}</div>
        <div class="kpi-label">今日已复习</div>
      </div>
      <div class="kpi-card highlight">
        <div class="kpi-val">{{ queue.length }}</div>
        <div class="kpi-label">当前待复习</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-val">{{ retentionPercent }}</div>
        <div class="kpi-label">记忆保留率</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-val">{{ stats?.breakdown?.total ?? 0 }}</div>
        <div class="kpi-label">总卡片数</div>
      </div>
    </div>

    <!-- 牌组列表 -->
    <div class="sub-block">
      <div class="sub-title">牌组列表 ({{ decks.length }})</div>
      <div v-if="loading && decks.length === 0" class="muted-note">正在加载牌组...</div>
      <div v-else-if="decks.length === 0" class="muted-note">
        当前 Vault 尚未创建记忆卡牌组，可点击上方「示例牌组」快速体验。
      </div>
      <div v-else class="deck-list">
        <div v-for="deck in decks" :key="deck.id" class="deck-card">
          <div class="deck-name">{{ deck.name }}</div>
          <div class="deck-counts">
            <span class="pill new">新 {{ deck.newCount }}</span>
            <span class="pill learning">学 {{ deck.learningCount }}</span>
            <span class="pill due">待 {{ deck.dueCount }}</span>
            <span class="pill total">共 {{ deck.totalCount }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- 今日待复习预览 -->
    <div class="sub-block">
      <div class="sub-title">待复习队列预览 ({{ queue.length }})</div>
      <div v-if="queue.length === 0" class="muted-note">今日待复习队列已清空。</div>
      <div v-else class="queue-list">
        <div v-for="item in queue.slice(0, 10)" :key="item.card.id" class="queue-card">
          <div class="queue-meta">
            <span class="deck-tag">{{ item.deck.name }}</span>
            <span class="state-tag">{{ item.card.state }}</span>
          </div>
          <div class="queue-front">{{ stripHtml(item.renderedFront) }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { AlertCircle, RefreshCw, Sparkles } from 'lucide-vue-next'
import { gatewayVol } from '@/services/gatewayVol'

interface CardsDeckSummary {
  id: string
  name: string
  newCount: number
  learningCount: number
  dueCount: number
  totalCount: number
}

interface CardsQueueItem {
  card: { id: string; state: string }
  deck: { id: string; name: string }
  renderedFront: string
}

interface CardsStats {
  todayReviewed: number
  retention: number
  breakdown: {
    new: number
    learning: number
    review: number
    suspended: number
    buried: number
    total: number
  }
}

const decks = ref<CardsDeckSummary[]>([])
const queue = ref<CardsQueueItem[]>([])
const stats = ref<CardsStats | null>(null)
const loading = ref(false)
const seeding = ref(false)
const error = ref<string | null>(null)

const retentionPercent = computed(() => {
  const val = stats.value?.retention
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—'
  return `${Math.round(val * 100)}%`
})

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || '(空白卡片)'
}

async function load() {
  loading.value = true
  error.value = null
  try {
    const [deckList, queueItems, cardStats] = await Promise.all([
      gatewayVol.rpc<CardsDeckSummary[]>('cards', 'listDecks', {}),
      gatewayVol.rpc<CardsQueueItem[]>('cards', 'getQueue', { limit: 25 }),
      gatewayVol.rpc<CardsStats>('cards', 'stats', { days: 7 }),
    ])
    decks.value = Array.isArray(deckList) ? deckList : []
    queue.value = Array.isArray(queueItems) ? queueItems : []
    stats.value = cardStats ?? null
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

async function seedDemo() {
  seeding.value = true
  error.value = null
  try {
    await gatewayVol.rpc('cards', 'seedDemo', {})
    await load()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    seeding.value = false
  }
}

onMounted(() => {
  void load()
})

defineExpose({ refresh: load })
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
  gap: 8px;
}

.section-label {
  font-weight: 600;
  font-size: 13px;
}

.btn-group {
  display: flex;
  gap: 6px;
}

.ghost-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 6px;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #374151);
  font-size: 12px;
  cursor: pointer;
}

.ghost-btn:hover {
  border-color: #2563eb;
  color: #2563eb;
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

.kpi-card.highlight {
  border-color: rgba(37, 99, 235, 0.35);
  background: rgba(37, 99, 235, 0.06);
}

.kpi-val {
  font-size: 18px;
  font-weight: 700;
  line-height: 1.2;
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

.deck-list,
.queue-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.deck-card,
.queue-card {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 6px;
  padding: 8px 10px;
  background: var(--color-bg, #ffffff);
}

.deck-name {
  font-weight: 600;
  margin-bottom: 5px;
}

.deck-counts {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.pill {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
}

.pill.new {
  background: rgba(59, 130, 246, 0.14);
  color: #2563eb;
}

.pill.learning {
  background: rgba(245, 158, 11, 0.16);
  color: #b45309;
}

.pill.due {
  background: rgba(16, 185, 129, 0.15);
  color: #047857;
}

.pill.total {
  background: var(--color-bg-secondary, #f3f4f6);
  color: var(--color-text-secondary, #4b5563);
}

.queue-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 4px;
  font-size: 11px;
}

.deck-tag {
  color: #2563eb;
  font-weight: 500;
}

.state-tag {
  color: var(--color-text-secondary, #6b7280);
}

.queue-front {
  font-size: 12px;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.muted-note {
  color: var(--color-text-secondary, #6b7280);
}
</style>
