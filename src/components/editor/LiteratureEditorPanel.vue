<template>
  <div class="lep">
    <div class="lep-head">
      <input
        class="lep-name"
        :value="excerpt?.name ?? ''"
        placeholder="摘录名称"
        spellcheck="false"
        @change="store.rename(excerptId, ($event.target as HTMLInputElement).value)"
      />
      <button class="lep-delete" @click="remove">删除</button>
    </div>

    <template v-if="excerpt">
      <div class="lep-grid">
        <label class="lep-field">
          <span>文献标题</span>
          <input
            :value="excerpt.source.title"
            placeholder="文献标题"
            @change="updateSource('title', ($event.target as HTMLInputElement).value)"
          />
        </label>
        <label class="lep-field">
          <span>作者</span>
          <input
            :value="excerpt.source.author ?? ''"
            placeholder="作者"
            @change="updateSource('author', ($event.target as HTMLInputElement).value)"
          />
        </label>
        <label class="lep-field">
          <span>年份</span>
          <input
            :value="excerpt.source.year ?? ''"
            placeholder="2026"
            @change="updateSource('year', ($event.target as HTMLInputElement).value)"
          />
        </label>
        <label class="lep-field">
          <span>定位（页码 / 章节 / DOI / URL）</span>
          <input
            :value="excerpt.source.locator ?? ''"
            placeholder="p.42 / §3 / doi:…"
            @change="updateSource('locator', ($event.target as HTMLInputElement).value)"
          />
        </label>
        <label class="lep-field">
          <span>源文件路径（Vault 内，可空）</span>
          <input
            :value="excerpt.path ?? ''"
            placeholder="docs/原典.md"
            spellcheck="false"
            @change="store.update(excerptId, { path: ($event.target as HTMLInputElement).value })"
          />
        </label>
        <label class="lep-field">
          <span>锚点（标题 slug / 行号，可空）</span>
          <input
            :value="excerpt.anchor ?? ''"
            placeholder="chapter-3 / L120"
            spellcheck="false"
            @change="store.update(excerptId, { anchor: ($event.target as HTMLInputElement).value })"
          />
        </label>
      </div>

      <label class="lep-field">
        <span>原文摘录</span>
        <textarea
          class="lep-text"
          spellcheck="false"
          :value="excerpt.text"
          @change="store.update(excerptId, { text: ($event.target as HTMLTextAreaElement).value })"
        ></textarea>
      </label>
      <div class="lep-ctx-grid">
        <label class="lep-field">
          <span>上文（快速展开用）</span>
          <textarea
            class="lep-ctx"
            spellcheck="false"
            :value="excerpt.contextBefore ?? ''"
            @change="store.update(excerptId, { contextBefore: ($event.target as HTMLTextAreaElement).value })"
          ></textarea>
        </label>
        <label class="lep-field">
          <span>下文（快速展开用）</span>
          <textarea
            class="lep-ctx"
            spellcheck="false"
            :value="excerpt.contextAfter ?? ''"
            @change="store.update(excerptId, { contextAfter: ($event.target as HTMLTextAreaElement).value })"
          ></textarea>
        </label>
      </div>
    </template>
    <div v-else class="lep-missing">摘录不存在（可能已被删除）</div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useLiteratureStore } from '@/stores/literatureStore'

/** 文献摘录编辑面板（数据集中心右侧）：出处元数据 + 原文 + 上下文，失焦即写 store（防抖落盘） */
const props = defineProps<{
  excerptId: string
}>()

const emit = defineEmits<{
  deleted: []
}>()

const store = useLiteratureStore()

const excerpt = computed(() => store.byId(props.excerptId))

function updateSource(key: 'title' | 'author' | 'year' | 'locator', value: string) {
  const source = excerpt.value?.source
  if (!source) return
  store.update(props.excerptId, { source: { ...source, [key]: value } })
}

function remove() {
  const name = excerpt.value?.name ?? '该摘录'
  if (!window.confirm(`确定删除「${name}」？引用它的视图将显示占位。`)) return
  void store.remove(props.excerptId)
  emit('deleted')
}
</script>

<style scoped>
.lep {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 14px 16px;
  gap: 12px;
  overflow-y: auto;
}

.lep-head { display: flex; align-items: center; gap: 10px; }

.lep-name {
  flex: 1;
  min-width: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--color-text);
  border: 1px solid transparent;
  background: transparent;
  padding: 4px 8px;
  border-radius: 6px;
  outline: none;
}

.lep-name:hover, .lep-name:focus { border-color: var(--color-border); background: var(--color-bg); }

.lep-delete {
  flex: none;
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.lep-delete:hover { border-color: var(--color-error, #dc2626); color: var(--color-error, #dc2626); }

.lep-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }

.lep-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--color-text-secondary); }

.lep-field input,
.lep-field textarea {
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-bg);
  color: var(--color-text);
  padding: 6px 8px;
  font-size: 13px;
  outline: none;
}

.lep-field input:focus,
.lep-field textarea:focus { border-color: var(--color-primary); }

.lep-text {
  min-height: 140px;
  resize: vertical;
  font-family: 'Songti SC', 'Noto Serif CJK SC', Georgia, serif;
  font-style: italic;
  line-height: 21px;
}

.lep-ctx-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }

.lep-ctx { min-height: 72px; resize: vertical; font-size: 12px; line-height: 18px; }

.lep-missing { color: var(--color-text-secondary); font-size: 13px; padding: 20px; }
</style>
