<template>
  <div class="panel-root">
    <!-- 快速 DOI / 引用格式化查询 -->
    <div class="tool-card">
      <div class="sub-title">DOI / arXiv 解析与引用格式化</div>
      <div class="tool-row">
        <input
          v-model="identifierInput"
          type="text"
          class="inline-input"
          placeholder="输入 DOI (10.xxxx/...) 或 arXiv ID (1706.03762)"
          @keydown.enter.prevent="resolveAndFormat"
        />
        <select v-model="citationStyle" class="style-select">
          <option value="bibtex">BibTeX</option>
          <option value="apa">APA</option>
          <option value="ieee">IEEE</option>
          <option value="mla">MLA</option>
          <option value="chicago">Chicago</option>
          <option value="gbt7714">GB/T 7714</option>
        </select>
        <button class="primary-btn" :disabled="resolving || !identifierInput.trim()" @click="resolveAndFormat">
          {{ resolving ? '解析中' : '解析' }}
        </button>
      </div>

      <div v-if="resolveError" class="error-box compact">
        <AlertCircle :size="13" />
        <span>{{ resolveError }}</span>
      </div>

      <div v-if="formattedCitation" class="citation-result">
        <div class="citation-head">
          <span class="cite-key">{{ formattedCitation.citeKey }} ({{ formattedCitation.style }})</span>
          <button class="copy-btn" @click="copyCitation">
            <Check v-if="copied" :size="12" />
            <Copy v-else :size="12" />
            <span>{{ copied ? '已复制' : '复制' }}</span>
          </button>
        </div>
        <pre class="citation-pre">{{ formattedCitation.text }}</pre>
      </div>
    </div>

    <!-- 已索引文献摘录列表 -->
    <div class="list-header">
      <div class="sub-title">
        已索引摘录 ({{ excerpts.length }}<span v-if="health"> · 论文 {{ health.paperCount }}</span>)
      </div>
      <button class="ghost-btn" :disabled="loading" @click="loadExcerpts">
        <RefreshCw :size="12" :class="{ spinning: loading }" />
        <span>刷新</span>
      </button>
    </div>

    <div class="search-row">
      <input
        v-model="searchQuery"
        type="text"
        class="inline-input"
        placeholder="按关键词检索文献摘录..."
        @keydown.enter.prevent="loadExcerpts"
      />
      <button class="ghost-btn" @click="loadExcerpts">
        <Search :size="12" />
        <span>过滤</span>
      </button>
    </div>

    <div v-if="listError" class="error-box">
      <AlertCircle :size="14" />
      <span>{{ listError }}</span>
    </div>

    <div v-if="!loading && excerpts.length === 0 && !listError" class="muted-note">
      暂无已索引文献摘录。可通过 Unipapers 或 `quote.createExcerpt` 写入后在此检索。
    </div>

    <div v-else class="excerpt-list">
      <div v-for="ex in excerpts" :key="ex.id" class="excerpt-card">
        <div class="excerpt-top">
          <span class="paper-title">{{ ex.paperTitle || ex.label }}</span>
          <span v-if="ex.page" class="page-pill">p.{{ ex.page }}</span>
        </div>
        <blockquote class="quote-text">{{ ex.quoteText }}</blockquote>
        <div v-if="ex.note" class="excerpt-note">{{ ex.note }}</div>
        <div class="excerpt-footer">
          <div class="footer-links">
            <button
              class="ptr-link"
              title="在 Pointer Explorer 中展开摘录与跨结构复用"
              @click="emit('inspect-pointer', ex.id)"
            >
              摘录 Pointer
            </button>
            <button
              v-if="ex.paperId"
              class="ptr-link"
              title="格式化该论文引用"
              @click="formatByPaperId(ex.paperId)"
            >
              格式化引用
            </button>
          </div>
          <span v-if="ex.citeKey" class="cite-tag">{{ ex.citeKey }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { AlertCircle, Check, Copy, RefreshCw, Search } from 'lucide-vue-next'
import { gatewayVol } from '@/services/gatewayVol'

type CitationStyle = 'bibtex' | 'apa' | 'ieee' | 'mla' | 'chicago' | 'gbt7714'

interface QuoteExcerptRecord {
  id: string
  label: string
  paperId: string
  paperTitle: string
  citeKey?: string
  quoteText: string
  note?: string
  page?: string
  tags?: string[]
}

interface QuoteHealthResult {
  ok: boolean
  paperCount: number
  excerptCount: number
}

interface FormatCitationResult {
  style: CitationStyle
  citeKey: string
  text: string
}

const emit = defineEmits<{
  'inspect-pointer': [pointerId: string]
}>()

const excerpts = ref<QuoteExcerptRecord[]>([])
const health = ref<QuoteHealthResult | null>(null)
const searchQuery = ref('')
const loading = ref(false)
const listError = ref<string | null>(null)

const identifierInput = ref('')
const citationStyle = ref<CitationStyle>('bibtex')
const resolving = ref(false)
const resolveError = ref<string | null>(null)
const formattedCitation = ref<FormatCitationResult | null>(null)
const copied = ref(false)

async function loadExcerpts() {
  loading.value = true
  listError.value = null
  try {
    const [items, healthRes] = await Promise.all([
      gatewayVol.rpc<QuoteExcerptRecord[]>('quote', 'listExcerpts', {
        query: searchQuery.value.trim() || undefined,
        limit: 30,
      }),
      gatewayVol.rpc<QuoteHealthResult>('quote', 'health', {}),
    ])
    excerpts.value = Array.isArray(items) ? items : []
    health.value = healthRes ?? null
  } catch (err) {
    listError.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

async function resolveAndFormat() {
  const raw = identifierInput.value.trim()
  if (!raw) return
  resolving.value = true
  resolveError.value = null
  formattedCitation.value = null
  try {
    const looksLikeArxiv = /^(arxiv:|\d{4}\.\d{4,5}|https?:\/\/arxiv\.org\/)/i.test(raw)
    const paper = looksLikeArxiv
      ? await gatewayVol.rpc<Record<string, unknown>>('quote', 'resolveArxiv', { arxivId: raw })
      : await gatewayVol.rpc<Record<string, unknown>>('quote', 'resolveDoi', { doi: raw })
    const formatted = await gatewayVol.rpc<FormatCitationResult>('quote', 'formatCitation', {
      paper,
      style: citationStyle.value,
    })
    formattedCitation.value = formatted
  } catch (err) {
    resolveError.value = err instanceof Error ? err.message : String(err)
  } finally {
    resolving.value = false
  }
}

async function formatByPaperId(paperId: string) {
  resolving.value = true
  resolveError.value = null
  try {
    formattedCitation.value = await gatewayVol.rpc<FormatCitationResult>('quote', 'formatCitation', {
      paperIdOrAlias: paperId,
      style: citationStyle.value,
    })
  } catch (err) {
    resolveError.value = err instanceof Error ? err.message : String(err)
  } finally {
    resolving.value = false
  }
}

async function copyCitation() {
  if (!formattedCitation.value?.text) return
  try {
    await navigator.clipboard.writeText(formattedCitation.value.text)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1800)
  } catch {
    // 剪贴板不可用时静默忽略
  }
}

onMounted(() => {
  void loadExcerpts()
})

defineExpose({ refresh: loadExcerpts })
</script>

<style scoped>
.panel-root {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 12px;
  color: var(--color-text, #1f2937);
}

.tool-card {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 8px;
  padding: 10px;
  background: var(--color-bg-secondary, #f9fafb);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tool-row,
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

.style-select {
  padding: 5px 6px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 6px;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #111827);
  font-size: 12px;
}

.primary-btn {
  padding: 5px 10px;
  border: none;
  border-radius: 6px;
  background: #2563eb;
  color: #ffffff;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.primary-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ghost-btn,
.copy-btn {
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

.ghost-btn:hover,
.copy-btn:hover {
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

.citation-result {
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 6px;
  background: var(--color-bg, #ffffff);
  padding: 8px;
}

.citation-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}

.cite-key {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  font-weight: 600;
  color: #2563eb;
}

.citation-pre {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.list-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.sub-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-secondary, #6b7280);
  text-transform: uppercase;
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

.excerpt-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.excerpt-card {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 6px;
  padding: 8px 10px;
  background: var(--color-bg, #ffffff);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.excerpt-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.paper-title {
  font-weight: 600;
  color: var(--color-text, #111827);
}

.page-pill {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--color-bg-secondary, #f3f4f6);
  color: var(--color-text-secondary, #4b5563);
  flex-shrink: 0;
}

.quote-text {
  margin: 0;
  padding-left: 8px;
  border-left: 2px solid #2563eb;
  color: var(--color-text, #374151);
  line-height: 1.45;
}

.excerpt-note {
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.excerpt-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.footer-links {
  display: flex;
  gap: 6px;
}

.ptr-link {
  border: 1px solid rgba(37, 99, 235, 0.35);
  background: rgba(37, 99, 235, 0.08);
  color: #2563eb;
  border-radius: 4px;
  padding: 1px 6px;
  font-size: 11px;
  cursor: pointer;
}

.ptr-link:hover {
  background: rgba(37, 99, 235, 0.18);
}

.cite-tag {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.muted-note {
  color: var(--color-text-secondary, #6b7280);
}
</style>
