<template>
  <div class="csep">
    <div class="csep-head">
      <input
        class="csep-name"
        :value="slice?.name ?? ''"
        placeholder="切片名称"
        spellcheck="false"
        @change="store.rename(sliceId, ($event.target as HTMLInputElement).value)"
      />
      <button class="csep-delete" @click="remove">删除</button>
    </div>

    <template v-if="slice">
      <div class="csep-grid">
        <label class="csep-field csep-wide">
          <span>源文件（Vault 内相对路径）</span>
          <input
            :value="slice.path"
            placeholder="src/example.ts"
            spellcheck="false"
            @change="store.updateMeta(sliceId, { path: ($event.target as HTMLInputElement).value })"
          />
        </label>
        <label class="csep-field">
          <span>语言</span>
          <input
            :value="slice.language"
            placeholder="typescript"
            spellcheck="false"
            @change="store.updateMeta(sliceId, { language: ($event.target as HTMLInputElement).value })"
          />
        </label>
        <label class="csep-field">
          <span>起始行（1-based）</span>
          <input
            type="number"
            min="1"
            :value="slice.startLine"
            @change="store.updateMeta(sliceId, { startLine: Number(($event.target as HTMLInputElement).value) })"
          />
        </label>
        <label class="csep-field">
          <span>结束行（含）</span>
          <input
            type="number"
            min="1"
            :value="slice.endLine"
            @change="store.updateMeta(sliceId, { endLine: Number(($event.target as HTMLInputElement).value) })"
          />
        </label>
      </div>

      <div class="csep-toolbar">
        <span class="csep-hint">切片内容快照（每行一条）；「刷新」经宿主只读重读源文件</span>
        <button class="csep-refresh" :disabled="refreshing" @click="refresh">
          {{ refreshing ? '刷新中…' : '⟳ 从源文件刷新' }}
        </button>
      </div>
      <textarea
        class="csep-lines"
        spellcheck="false"
        :value="slice.source ?? slice.lines.join('\n')"
        @change="store.setLines(sliceId, ($event.target as HTMLTextAreaElement).value)"
      ></textarea>
    </template>
    <div v-else class="csep-missing">切片不存在（可能已被删除）</div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useCodeStore } from '@/stores/codeStore'

/**
 * 代码切片编辑面板（数据集中心右侧）。
 * 表单失焦即写 store（防抖落盘 .unimap/datasets/code/）；
 * 「从源文件刷新」走宿主只读 RPC（codeSliceRead），绝不写源文件。
 */
const props = defineProps<{
  sliceId: string
}>()

const emit = defineEmits<{
  deleted: []
}>()

const store = useCodeStore()
const refreshing = ref(false)

const slice = computed(() => store.byId(props.sliceId))

async function refresh() {
  if (!slice.value || refreshing.value) return
  refreshing.value = true
  try {
    const ok = await store.refreshFromSource(props.sliceId)
    if (!ok) window.alert('刷新失败：需要运行在 VSCode 宿主内，且源文件存在于 Vault 中')
  } finally {
    refreshing.value = false
  }
}

function remove() {
  const name = slice.value?.name ?? '该切片'
  if (!window.confirm(`确定删除「${name}」？引用它的视图会保留上次缓存。`)) return
  void store.remove(props.sliceId)
  emit('deleted')
}
</script>

<style scoped>
.csep {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 14px 16px;
  gap: 12px;
  overflow-y: auto;
}

.csep-head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.csep-name {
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

.csep-name:hover, .csep-name:focus { border-color: var(--color-border); background: var(--color-bg); }

.csep-delete {
  flex: none;
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.csep-delete:hover { border-color: var(--color-error, #dc2626); color: var(--color-error, #dc2626); }

.csep-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.csep-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--color-text-secondary); }
.csep-wide { grid-column: span 2; }

.csep-field input {
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-bg);
  color: var(--color-text);
  padding: 6px 8px;
  font-size: 13px;
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  outline: none;
}

.csep-field input:focus { border-color: var(--color-primary); }

.csep-toolbar { display: flex; align-items: center; gap: 10px; }

.csep-hint { flex: 1; font-size: 11px; color: var(--color-text-secondary); }

.csep-refresh {
  flex: none;
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
}

.csep-refresh:hover:not(:disabled) { border-color: var(--color-primary); color: var(--color-primary); }
.csep-refresh:disabled { opacity: 0.6; cursor: wait; }

.csep-lines {
  flex: 1;
  min-height: 200px;
  resize: none;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-bg);
  color: var(--color-text);
  padding: 8px 10px;
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  font-size: 12px;
  line-height: 19px;
  outline: none;
}

.csep-lines:focus { border-color: var(--color-primary); }

.csep-missing { color: var(--color-text-secondary); font-size: 13px; padding: 20px; }
</style>
