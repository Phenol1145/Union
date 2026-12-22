<template>
  <section class="views" aria-label="独立视图" :data-host-kind="resolvedBridge.hostKind" @keydown.stop>
    <ApprovedView context="sample" :items="samples" :observe-task="observeIndex" @select="id => selected = id">
      <template #before="{ active }">
        <header>
          <strong>示例目录</strong>
          <span class="badge" data-testid="union-views-state" :data-subscribers="observers">
            {{ active ? '独立视图' : '内置视图' }}
          </span>
        </header>
        <p class="muted">筛选两条示例，选择后在本机预览。此面板不会读取工作区。</p>
        <div v-if="!active" data-testid="union-views-builtin" class="builtin">
          <input type="search" v-model="query" aria-label="筛选示例" placeholder="筛选标题" />
          <button v-for="item in filtered" :key="item.id" @click="selected = item.id">
            {{ item.label }}
          </button>
          <span v-if="!filtered.length" class="muted">没有匹配项</span>
        </div>
      </template>
      <template #after>
        <article v-if="preview" data-testid="union-views-preview" aria-live="polite">
          <strong>{{ preview.label }}</strong>
          <p>{{ preview.text }}</p>
          <code v-if="sampleHashes[preview.id]">SHA-256 · {{ sampleHashes[preview.id] }}</code>
        </article>
        <p data-testid="union-views-host" class="muted">
          {{ resolvedBridge.hostMessage }}
        </p>
        <p v-if="resolvedBridge.fallbackHint" data-testid="union-views-fallback" class="muted">
          {{ resolvedBridge.fallbackHint }}
        </p>
        <div class="actions">
          <button @click="buildSampleIndex" :disabled="sampleStatus === 'running'">计算正文摘要</button>
          <span role="status" class="muted">{{ statusLabels[sampleStatus] }}</span>
        </div>
      </template>
    </ApprovedView>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { TaskState } from '../../packages/view-sdk/src/index'
import ApprovedView from './ApprovedView.vue'
import { isVsCodeEnv } from '@/services/vscodeVol'
import { buildSampleIndex, observeIndex, observers, samples, sampleHashes, sampleStatus } from '@/services/viewCatalog'

export interface UnionViewsHostBridge {
  readonly hostKind: 'vscode-webview' | 'standalone-workbench' | 'browser'
  readonly capabilities?: readonly string[]
  readonly unavailableFeatures?: readonly string[]
  readonly hostMessage?: string
  readonly fallbackHint?: string
}

const props = defineProps<{
  hostBridge?: UnionViewsHostBridge
}>()

const resolvedBridge = computed(() => {
  if (props.hostBridge) {
    return {
      hostKind: props.hostBridge.hostKind,
      hostMessage:
        props.hostBridge.hostMessage ??
        (props.hostBridge.hostKind === 'vscode-webview'
          ? '示例没有关联源文件，无法在编辑器定位。'
          : '独立工作台 / 浏览器中无 VS Code 编辑器组，无法在编辑器定位源文件。'),
      fallbackHint: props.hostBridge.fallbackHint ?? '',
    }
  }
  if (isVsCodeEnv()) {
    return {
      hostKind: 'vscode-webview' as const,
      hostMessage: '示例没有关联源文件，无法在编辑器定位。',
      fallbackHint: '',
    }
  }
  return {
    hostKind: 'standalone-workbench' as const,
    hostMessage: '浏览器中无法在 VS Code 定位源文件。',
    fallbackHint: '当前通过工作台适配器在本地预览，不依赖 VS Code API 或系统钥匙串。',
  }
})

const statusLabels: Record<TaskState, string> = {
  queued: '尚未计算', running: '计算中', completed: '已完成', failed: '计算失败', cancelled: '已取消',
}
const selected = ref('')
const query = ref('')
const filtered = computed(() => samples.filter(item => item.label.includes(query.value)))
const preview = computed(() => samples.find(item => item.id === selected.value))
</script>

<style scoped>
.views { display: grid; gap: 12px; }
.views { padding: 16px; font-size: 13px; line-height: 1.55; color: var(--color-text); overflow-wrap: anywhere; }
header, .actions, .builtin { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
header { justify-content: space-between; font-size: 15px; }
.badge { font-size: 11px; border-radius: 4px; padding: 2px 7px; background: var(--color-bg-secondary); }
.muted, label, code { color: var(--color-text-secondary); font-size: 12px; }
input { display: block; width: 100%; margin-top: 4px; }
button, input[type=search], input::file-selector-button {
  color: inherit; background: var(--color-bg); border: 1px solid var(--color-border);
  border-radius: 6px; padding: 6px 10px;
}
button, input::file-selector-button { cursor: pointer; }
button:hover, input::file-selector-button:hover { border-color: var(--color-primary); }
article { padding: 12px; border-radius: 8px; background: var(--color-bg-secondary); }
article p { margin-top: 6px; }
code { display: block; font-size: 11px; margin-top: 6px; overflow-wrap: anywhere; }
</style>
