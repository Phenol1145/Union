<template>
  <section class="research-batch" data-testid="research-workbench-panel" aria-label="文献检索与复习工作台">
    <header class="research-header">
      <div class="research-title">
        <strong>UniSearch · UniPapers · UniAnki</strong>
        <span class="ws-pill">{{ workspaceId }}</span>
      </div>
      <div class="research-stats">
        <span>索引 {{ indexCount }}</span>
        <span>文献 {{ papersList.length }}</span>
        <span>批注 {{ annotationsList.length }}</span>
        <span>卡片 {{ stats.totalCards }} (待复习 {{ stats.dueCount + stats.newCount }})</span>
      </div>
    </header>

    <div v-if="errorMessage" class="research-alert" role="alert" data-testid="research-error-banner">
      <strong>{{ errorCode || 'ERROR' }}</strong>
      <span>{{ errorMessage }}</span>
    </div>

    <!-- 1. UniSearch: 离线索引 + 受控 FlowEngine 联网检索 -->
    <section v-if="!disabledModules?.includes('unisearch')" class="card-block" data-testid="unisearch-section">
      <h3>UniSearch 检索</h3>
      <form class="row" @submit.prevent="runOfflineSearch">
        <input
          v-model="query"
          type="search"
          aria-label="检索文献关键词"
          placeholder="输入关键词，例如「叶绿素」或「ATP」"
          data-testid="unisearch-query-input"
        />
        <button type="submit" data-testid="unisearch-offline-btn">离线检索</button>
        <button type="button" data-testid="unisearch-web-btn" @click="runWebSearch">
          FlowEngine 联网检索
        </button>
      </form>
      <ul class="hit-list">
        <li
          v-for="hit in hits"
          :key="hit.id"
          class="hit-item"
          :data-testid="`unisearch-hit-${hit.docId}-${hit.page}`"
        >
          <div>
            <strong>{{ hit.title }}</strong>
            <small> · 第 {{ hit.page }} 页 · {{ hit.origin }}</small>
          </div>
          <p>{{ hit.snippet }}</p>
          <div class="row">
            <button v-if="!disabledModules?.includes('unipapers')" type="button" @click="openPaperAt(hit.docId, hit.page)">打开文献页</button>
            <button
              v-if="hit.origin === 'flowengine-web' && !disabledModules?.includes('unipapers')"
              type="button"
              @click="captureWebHit(hit)"
            >
              采集到工作区
            </button>
          </div>
        </li>
      </ul>
    </section>

    <!-- 2. UniPapers: 合成 PDF 页面阅读、选区与批注 -->
    <section v-if="!disabledModules?.includes('unipapers')" class="card-block" data-testid="unipapers-section">
      <h3>UniPapers 文献摘录与批注</h3>
      <div v-if="activePaper" class="paper-view">
        <div class="row">
          <strong>{{ activePaper.title }}</strong>
          <code>{{ activePaper.sourcePath }} · 第 {{ activePage }} 页</code>
        </div>
        <ul v-if="annotationsList.length" data-testid="annotations-list">
          <li v-for="note in annotationsList.filter(n => n.docId === activePaper?.docId && n.page === activePage)" :key="note.id">
            {{ note.selectedText }} · {{ note.note }}
          </li>
        </ul>
        <p class="page-text" data-testid="unipapers-page-text">{{ activePageText }}</p>
        <div class="row">
          <input
            v-model="selectionTextInput"
            type="text"
            aria-label="PDF 选区文本"
            placeholder="输入要选取的原文片段"
            data-testid="unipapers-selection-input"
          />
          <button type="button" data-testid="unipapers-select-btn" @click="createSelection">
            锁定选区
          </button>
        </div>
        <div v-if="activeSelection" class="provenance-box" data-testid="unipapers-provenance">
          <span>来源: {{ activeSelection.sourceUri }}</span>
          <span>摘要: {{ activeSelection.digest.slice(0, 16) }}…</span>
        </div>
        <div v-if="activeSelection" class="row">
          <input
            v-model="annotationInput"
            type="text"
            aria-label="批注内容"
            placeholder="添加页面批注..."
            data-testid="unipapers-note-input"
          />
          <button type="button" data-testid="unipapers-annotate-btn" @click="saveAnnotation">
            保存批注
          </button>
        </div>
      </div>
      <p v-else class="muted">请从 UniSearch 结果打开一篇文献。</p>
    </section>

    <!-- 3. UniAnki: 制卡（幂等）与 FSRS-5 复习队列 / 原文跳回 -->
    <section v-if="!disabledModules?.includes('unianki')" class="card-block" data-testid="unianki-section">
      <h3>UniAnki 制卡与 FSRS 复习</h3>
      <div v-if="activeSelection" class="card-form">
        <input
          v-model="cardFront"
          type="text"
          aria-label="卡片正面"
          placeholder="正面问题"
          data-testid="unianki-front-input"
        />
        <textarea
          v-model="cardBack"
          aria-label="卡片背面"
          placeholder="背面答案"
          data-testid="unianki-back-input"
        ></textarea>
        <button type="button" data-testid="unianki-generate-btn" @click="generateCard">
          生成卡片（重复触发幂等去重）
        </button>
      </div>

      <ul class="queue-list">
        <li
          v-for="item in reviewQueue"
          :key="item.card.id"
          class="queue-item"
          :data-testid="`unianki-card-${item.card.id}`"
        >
          <div class="row">
            <span>{{ item.deck.name }} · {{ item.card.state }}</span>
            <button
              v-if="item.provenance && !disabledModules?.includes('unipapers')"
              type="button"
              data-testid="unianki-jump-source-btn"
              @click="jumpToCardSource(item.card.id)"
            >
              跳回原文献 (p.{{ item.provenance.page }})
            </button>
          </div>
          <div class="card-preview" v-html="item.renderedFront"></div>
          <div class="row">
            <button type="button" @click="answerCard(item.card.id, 1)">Again ({{ item.previews[1].intervalText }})</button>
            <button type="button" @click="answerCard(item.card.id, 2)">Hard ({{ item.previews[2].intervalText }})</button>
            <button type="button" @click="answerCard(item.card.id, 3)">Good ({{ item.previews[3].intervalText }})</button>
            <button type="button" @click="answerCard(item.card.id, 4)">Easy ({{ item.previews[4].intervalText }})</button>
          </div>
        </li>
      </ul>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import { useLiteratureStore } from '@/stores/literatureStore'
import type { ReviewRating } from '../../../../../packages/unicards/dist/src/index.js'
import { createResearchWorkbenchBatch, type ResearchWorkbenchBatch } from './runtime'
import {
  ResearchWorkbenchError,
  type UniSearchHit,
} from './types'

const props = defineProps<{
  readonly disabledModules?: string[]
  batch?: ResearchWorkbenchBatch
}>()

const ownsBatch = !props.batch
const runtime = props.batch ?? createResearchWorkbenchBatch({ seedSynthetic: true })

const tick = ref(0)
const unsub = runtime.store.subscribe(() => {
  tick.value += 1
})
onUnmounted(() => {
  unsub()
  if (ownsBatch) runtime.dispose()
})

const literature = useLiteratureStore()
if (literature.loaded) runtime.store.indexLocalExcerpts(props.disabledModules?.includes('unipapers') ? [] : literature.excerpts)
const query = ref('')
const hits = ref<readonly UniSearchHit[]>(runtime.search.searchOffline(''))
const activePage = ref(runtime.store.read().activePage)
const restoredPaper = runtime.papers.getPaper(runtime.store.read().activePaperId ?? '')
const activePageText = ref(restoredPaper?.pages.find(p => p.page === activePage.value)?.text ?? '')
const selectionTextInput = ref('')
const annotationInput = ref('')
const cardFront = ref('')
const cardBack = ref('')
const errorCode = ref('')
const errorMessage = ref('')

const workspaceId = computed(() => {
  void tick.value
  return runtime.store.getWorkspaceId()
})
const indexCount = computed(() => {
  void tick.value
  return runtime.search.listIndex().length
})
const papersList = computed(() => {
  void tick.value
  return runtime.papers.listPapers()
})
const annotationsList = computed(() => {
  void tick.value
  return runtime.papers.listAnnotations()
})
const activePaper = computed(() => {
  void tick.value
  const activeId = runtime.store.read().activePaperId
  return activeId ? runtime.papers.getPaper(activeId) : null
})
const activeSelection = computed(() => {
  void tick.value
  return runtime.papers.getActiveSelection()
})
const stats = computed(() => {
  void tick.value
  return runtime.anki.getStats()
})
const reviewQueue = computed(() => {
  void tick.value
  return runtime.anki.getReviewQueue()
})

function clearError() {
  errorCode.value = ''
  errorMessage.value = ''
}

function captureError(err: unknown) {
  if (err instanceof ResearchWorkbenchError) {
    errorCode.value = err.code
    errorMessage.value = err.message
    return
  }
  errorCode.value = 'ERROR'
  errorMessage.value = err instanceof Error ? err.message : String(err)
}

function runOfflineSearch() {
  clearError()
  try {
    hits.value = runtime.search.searchOffline(query.value)
  } catch (err) {
    captureError(err)
  }
}

async function runWebSearch() {
  clearError()
  try {
    const res = await runtime.search.searchWebControlled({ query: query.value })
    hits.value = res.hits
  } catch (err) {
    captureError(err)
  }
}

function captureWebHit(hit: UniSearchHit) {
  clearError()
  try {
    const res = runtime.search.captureHitToWorkspace(hit)
    openPaperAt(res.paper.docId, 1)
  } catch (err) {
    captureError(err)
  }
}

function openPaperAt(docId: string, page?: number) {
  clearError()
  try {
    const res = runtime.papers.openPaper(docId, page)
    activePage.value = res.page
    activePageText.value = res.pageText
    selectionTextInput.value = res.pageText
  } catch (err) {
    captureError(err)
  }
}

function createSelection() {
  clearError()
  if (!activePaper.value) return
  try {
    const sel = runtime.papers.selectPassage({
      docId: activePaper.value.docId,
      page: activePage.value,
      selectedText: selectionTextInput.value || activePageText.value,
    })
    cardFront.value = `【${sel.title} · p.${sel.page}】核心内容是什么？`
    cardBack.value = sel.selectedText
  } catch (err) {
    captureError(err)
  }
}

function saveAnnotation() {
  clearError()
  if (!activeSelection.value) return
  try {
    runtime.papers.annotateSelection({
      selection: activeSelection.value,
      note: annotationInput.value,
    })
  } catch (err) {
    captureError(err)
  }
}

async function generateCard() {
  clearError()
  if (!activeSelection.value) return
  try {
    await runtime.anki.generateCardFromSelection({
      selection: activeSelection.value,
      front: cardFront.value,
      back: cardBack.value,
    })
  } catch (err) {
    captureError(err)
  }
}

function answerCard(cardId: string, rating: ReviewRating) {
  clearError()
  try {
    runtime.anki.reviewCard({ cardId, rating })
  } catch (err) {
    captureError(err)
  }
}

function jumpToCardSource(cardId: string) {
  clearError()
  try {
    const res = runtime.anki.jumpBackToPaper(cardId)
    activePage.value = res.page
    activePageText.value = res.pageText
  } catch (err) {
    captureError(err)
  }
}
</script>

<style scoped>
.research-batch { display: flex; flex-direction: column; gap: 12px; padding: 12px; font-size: 13px; }
.research-header { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.research-title { display: flex; align-items: center; gap: 8px; }
.ws-pill { padding: 2px 8px; border-radius: 999px; background: #eef2ff; color: #3730a3; font-size: 11px; }
.research-stats { display: flex; gap: 10px; font-size: 12px; color: #4b5563; }
.research-alert { display: flex; gap: 8px; padding: 8px 10px; border-radius: 6px; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; }
.card-block { border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.hit-list, .queue-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.hit-item, .queue-item { border: 1px solid #e5e7eb; border-radius: 6px; padding: 8px; }
.provenance-box { display: flex; gap: 12px; font-size: 11px; color: #4b5563; }
.muted { color: #6b7280; }
</style>
