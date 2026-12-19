<template>
  <div xmlns="http://www.w3.org/1999/xhtml" class="cbv" :class="{ 'cbv-inline': !linked }">
    <div class="cbv-head">
      <span v-if="heading" class="cbv-path" :title="heading">{{ heading }}</span>
      <span v-if="notice" class="cbv-notice" role="status">{{ notice }}</span>
      <span class="cbv-lang">{{ languageLabel }}</span>
      <slot name="language" />
      <span v-if="linked && lineNumbers.length" class="cbv-range">{{ range }}</span>
      <span v-if="linked && slice" class="cbv-actions">
        <button
          v-if="inVscode"
          class="cbv-btn"
          title="在编辑器中定位到源文件"
          @click.stop="$emit('locate')"
        >↗ 定位</button>
        <button class="cbv-btn" title="从源文件只读刷新切片快照" @click.stop="$emit('refresh')">⟳ 刷新</button>
      </span>
    </div>
    <div class="cbv-body">
      <div v-if="linked" class="cbv-gutter" aria-hidden="true">
        <div v-for="n in lineNumbers" :key="n" class="cbv-ln">{{ n }}</div>
      </div>
      <pre class="cbv-code" v-html="highlighted"></pre>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { CodeSlice, MindMapNode } from '@/types'
import { previewCode, sliceContent } from '@/services/codeViews'
import { highlightCode, highlightVersion, labelOfLanguage } from '@/utils/highlight'

/**
 * 直接源码、围栏和切片共用只读预览。语言包更新只刷新高亮，不重新解析来源。
 */
const props = defineProps<{
    node: MindMapNode
    slice?: CodeSlice
    /** 是否运行在 VSCode 扩展宿主内（决定是否显示「定位」） */
    inVscode?: boolean
}>()

defineEmits<{
    locate: []
    refresh: []
}>()

const linked = computed(() => !!props.node.data?.codeView)
const preview = computed(() => previewCode(props.node, props.slice))
const heading = computed(() => {
    if (!linked.value || preview.value.status === 'missing') return preview.value.title
    return preview.value.status === 'cached' ? props.node.data?.codeBlock?.path : props.slice?.path
})
const notices = { live: '', missing: '来源不可用', cached: '断源 · 缓存', conflict: '与缓存不一致' }
const notice = computed(() => notices[preview.value.status])
const lineNumbers = computed(() => preview.value.status === 'missing' ? [] :
    sliceContent(preview.value.source).lines.map((_, i) => preview.value.firstLine + i))
const range = computed(() => `L${preview.value.firstLine}–${preview.value.firstLine + lineNumbers.value.length - 1}`)
const highlighted = computed(() => {
    void highlightVersion.value
    return highlightCode(preview.value.source, preview.value.language)
})
const languageLabel = computed(() => labelOfLanguage(preview.value.language))
</script>

<style scoped>
.cbv {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    background: transparent; /* 背景交给 SVG .node-bg；本层透明避免盖色 */
    border: 1px solid var(--color-border);
    border-radius: 6px;
    overflow: hidden;
}

.cbv-head {
    flex: none;
    min-height: 24px;
    line-height: 24px;
    padding: 0 8px;
    background: rgba(0, 0, 0, 0.05);
    border-bottom: 1px solid var(--color-border);
    font-size: 11px;
    color: var(--color-text-secondary);
    display: flex;
    align-items: center;
    gap: 6px;
}

.cbv-path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
}

.cbv-notice { color: var(--color-error, #dc2626); white-space: nowrap; }
.cbv-inline .cbv-head { min-height: 22px; line-height: 22px; }
.cbv-inline .cbv-code { font-size: 13px; overflow: auto; }
.cbv-code :deep(.sh-italic) { font-style: italic; }

.cbv-lang {
    flex: none;
    padding: 0 6px;
    border-radius: 4px;
    background: rgba(59, 130, 246, 0.12);
    color: var(--color-primary);
    font-weight: 600;
}

.cbv-range {
    flex: none;
    font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
}

.cbv-actions {
    flex: none;
    display: flex;
    gap: 4px;
}

.cbv-btn {
    border: none;
    background: transparent;
    color: var(--color-text-secondary);
    font-size: 11px;
    padding: 0 5px;
    border-radius: 4px;
    cursor: pointer;
    line-height: 18px;
}

.cbv-btn:hover {
    background: var(--color-bg);
    color: var(--color-primary);
}

.cbv-body {
    flex: 1;
    min-height: 0;
    display: flex;
    overflow: hidden;
}

.cbv-gutter {
    flex: none;
    width: 44px;
    padding: 6px 0;
    text-align: right;
    background: rgba(0, 0, 0, 0.03);
    border-right: 1px solid var(--color-border);
    user-select: none;
}

.cbv-ln {
    height: 19px;
    line-height: 19px;
    padding-right: 8px;
    font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
    font-size: 11px;
    color: var(--color-text-secondary);
    opacity: 0.8;
}

.cbv-code {
    flex: 1;
    min-width: 0;
    margin: 0;
    padding: 6px 10px;
    overflow: auto hidden;
    font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
    font-size: 12px;
    line-height: 19px;
    white-space: pre;
    color: var(--color-text);
}
</style>
