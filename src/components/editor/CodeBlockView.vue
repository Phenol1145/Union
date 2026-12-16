<template>
  <div xmlns="http://www.w3.org/1999/xhtml" class="cbv" :class="{ 'cbv-missing': missing }">
    <div class="cbv-head">
      <span class="cbv-path" :title="block.path">{{ block.path }}</span>
      <span class="cbv-lang">{{ languageLabel }}</span>
      <span class="cbv-range">L{{ block.startLine }}–{{ block.startLine + block.lines.length - 1 }}</span>
      <span class="cbv-actions">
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
      <div class="cbv-gutter" aria-hidden="true">
        <div v-for="n in lineNumbers" :key="n" class="cbv-ln">{{ n }}</div>
      </div>
      <pre class="cbv-code" v-html="highlighted"></pre>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { NodeData } from '@/types'
import { highlightCode, labelOfLanguage } from '@/utils/highlight'

/**
 * CodeBlock View：代码仓切片的只读物化投影视图。
 * - Shiki 同步高亮（未装语言包时自动回落转义纯文本）；
 * - 行号槽按切片起始行编号；
 * - 「定位」交给宿主 vscode.window.showTextDocument 打开源文件并选中行区间；
 * 本组件不读写任何源文件，仅渲染 node.data.codeBlock 缓存。
 */
const props = defineProps<{
    block: NonNullable<NodeData['codeBlock']>
    /** 是否运行在 VSCode 扩展宿主内（决定是否显示「定位」） */
    inVscode?: boolean
}>()

defineEmits<{
    locate: []
    refresh: []
}>()

const missing = computed(() => props.block.lines.length === 1 && props.block.lines[0].startsWith('⚠'))

const lineNumbers = computed(() =>
    props.block.lines.map((_, i) => props.block.startLine + i),
)

const highlighted = computed(() => highlightCode(props.block.lines.join('\n'), props.block.language))

const languageLabel = computed(() => {
    const label = labelOfLanguage(props.block.language)
    return label === props.block.language ? props.block.language : label
})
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

.cbv-missing .cbv-path { color: var(--color-error, #dc2626); }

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
