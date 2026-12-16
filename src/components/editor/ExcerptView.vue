<template>
  <div xmlns="http://www.w3.org/1999/xhtml" class="exv" :class="{ 'exv-missing': missing }">
    <div class="exv-head">
      <span class="exv-source">
        <template v-if="author">{{ author }}. </template>
        <template v-if="excerpt.source.year">{{ excerpt.source.year }}. </template>
        <span class="exv-title">{{ excerpt.source.title }}</span>
      </span>
      <span v-if="excerpt.source.locator" class="exv-locator">{{ excerpt.source.locator }}</span>
      <span v-if="excerpt.anchor" class="exv-anchor" :title="excerpt.anchor">#{{ excerpt.anchor }}</span>
    </div>
    <blockquote class="exv-quote">{{ excerpt.text }}</blockquote>
    <button
      v-if="hasContext"
      class="exv-toggle"
      @click.stop="expanded = !expanded"
    >{{ expanded ? '⌃ 收起上下文' : '⌄ 展开上下文' }}</button>
    <div v-if="expanded && hasContext" class="exv-context">
      <p v-if="excerpt.contextBefore" class="exv-ctx-line">
        <span class="exv-ctx-tag">前</span>{{ excerpt.contextBefore }}
      </p>
      <p v-if="excerpt.contextAfter" class="exv-ctx-line">
        <span class="exv-ctx-tag">后</span>{{ excerpt.contextAfter }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { NodeData } from '@/types'

/**
 * Excerpt View：文献仓摘录的只读物化投影视图。
 * 卡片盒（Zettelkasten）引用样式：出处标头（作者. 年份. 标题 · 定位 · 锚点）+
 * 竖线引用排版 + 上下文快速展开。仅渲染 node.data.excerpt 缓存，画布只读。
 */
const props = defineProps<{
    excerpt: NonNullable<NodeData['excerpt']>
}>()

const expanded = ref(false)

const missing = computed(() => props.excerpt.text.startsWith('⚠'))

const hasContext = computed(() => !!(props.excerpt.contextBefore || props.excerpt.contextAfter))

const author = computed(() => props.excerpt.source.author?.trim() || '')
</script>

<style scoped>
.exv {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    background: transparent; /* 背景交给 SVG .node-bg；本层透明避免盖色 */
    border: 1px solid var(--color-border);
    border-radius: 6px;
    overflow: hidden;
    padding: 6px 10px 8px;
    box-sizing: border-box;
}

.exv-head {
    flex: none;
    display: flex;
    align-items: baseline;
    gap: 6px;
    min-height: 30px;
    font-size: 11px;
    color: var(--color-text-secondary);
    flex-wrap: wrap;
}

.exv-source { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.exv-title { font-weight: 600; color: var(--color-text); }

.exv-missing .exv-title { color: var(--color-error, #dc2626); }

.exv-locator {
    flex: none;
    padding: 0 5px;
    border-radius: 4px;
    background: rgba(0, 0, 0, 0.05);
    font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
}

.exv-anchor {
    flex: none;
    color: var(--color-primary);
    max-width: 90px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.exv-quote {
    flex: none;
    margin: 4px 0 0;
    padding: 2px 0 2px 10px;
    border-left: 3px solid var(--color-primary);
    font-family: 'Songti SC', 'Noto Serif CJK SC', Georgia, serif;
    font-style: italic;
    font-size: 13px;
    line-height: 21px;
    color: var(--color-text);
    white-space: pre-wrap;
    overflow: hidden;
}

.exv-toggle {
    flex: none;
    align-self: flex-start;
    margin-top: 4px;
    border: none;
    background: transparent;
    color: var(--color-text-secondary);
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 4px;
    cursor: pointer;
}

.exv-toggle:hover { background: var(--color-bg-secondary); color: var(--color-primary); }

.exv-context {
    flex: none;
    margin-top: 4px;
    padding-top: 4px;
    border-top: 1px dashed var(--color-border);
    display: flex;
    flex-direction: column;
    gap: 3px;
}

.exv-ctx-line {
    margin: 0;
    font-size: 11px;
    line-height: 17px;
    color: var(--color-text-secondary);
    display: flex;
    gap: 6px;
    align-items: baseline;
}

.exv-ctx-tag {
    flex: none;
    font-size: 10px;
    padding: 0 4px;
    border-radius: 3px;
    background: rgba(0, 0, 0, 0.06);
}
</style>
