<template>
  <Teleport to="body">
    <div class="evp-overlay" @click.self="$emit('close')">
      <div class="evp-dialog">
        <div class="evp-header">
          <h3>{{ mode === 'insert' ? '插入文摘视图' : '切换摘录' }}</h3>
          <button class="close-btn" @click="$emit('close')">✕</button>
        </div>

        <div v-if="store.excerpts.length === 0" class="evp-empty">
          <p>还没有文献摘录。先在数据集中心录入：出处元数据 + 原文 + 上下文。</p>
          <button class="evp-manage" @click="openHub">打开数据集中心</button>
        </div>

        <template v-else>
          <div class="evp-list">
            <label
              v-for="excerpt in store.excerpts"
              :key="excerpt.id"
              class="evp-item"
              :class="{ active: excerptId === excerpt.id }"
            >
              <input
                type="radio"
                name="evp-excerpt"
                :checked="excerptId === excerpt.id"
                @change="excerptId = excerpt.id"
              />
              <span class="evp-main">
                <span class="evp-name">{{ excerpt.name }}</span>
                <span class="evp-source">
                  {{ excerpt.source.author ? excerpt.source.author + '. ' : '' }}{{ excerpt.source.year ? excerpt.source.year + '. ' : '' }}{{ excerpt.source.title }}
                </span>
                <span class="evp-text">{{ excerpt.text }}</span>
              </span>
            </label>
          </div>
          <div class="evp-footer">
            <button class="evp-manage" @click="openHub">数据集中心…</button>
            <span class="evp-hint">视图是摘录的只读投影（Zettelkasten 引用卡片）</span>
            <button class="evp-confirm" :disabled="!excerptId" @click="confirm">
              {{ mode === 'insert' ? '插入' : '保存' }}
            </button>
          </div>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { useLiteratureStore } from '@/stores/literatureStore'
import { beginSession, endSession, isImeComposing } from '@/services/editSession'

const props = defineProps<{
  mode: 'insert' | 'edit'
  initial?: { excerptId: string }
}>()

const emit = defineEmits<{
  close: []
  confirm: [payload: { excerptId: string }]
}>()

const store = useLiteratureStore()
const excerptId = ref('')

function confirm() {
  if (!excerptId.value) return
  emit('confirm', { excerptId: excerptId.value })
}

function openHub() {
  window.dispatchEvent(new CustomEvent('onelook:toggle-panel', { detail: 'datasets' }))
  emit('close')
}

let modalToken: number | null = null

function onKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}

onMounted(async () => {
  modalToken = beginSession(
    { kind: 'modal', targetId: 'excerpt-view-picker', source: 'ExcerptViewPickerDialog' },
    { cancel: () => emit('close') },
  )
  window.addEventListener('keydown', onKeydown, { capture: true })
  await store.load()
  excerptId.value = props.initial?.excerptId ?? store.excerpts[0]?.id ?? ''
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown, { capture: true } as EventListenerOptions)
  if (modalToken !== null) {
    endSession('modal', modalToken)
    modalToken = null
  }
})
</script>

<style scoped>
.evp-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}

.evp-dialog {
  background: var(--color-bg);
  border-radius: 12px;
  width: min(480px, 90vw);
  max-height: min(60vh, 480px);
  display: flex;
  flex-direction: column;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.3);
  overflow: hidden;
}

.evp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px 10px;
}

.evp-header h3 { margin: 0; font-size: 15px; color: var(--color-text); }

.close-btn {
  border: none;
  background: transparent;
  cursor: pointer;
  font-size: 13px;
  color: var(--color-text-secondary);
  padding: 4px 6px;
  border-radius: 6px;
}

.close-btn:hover { background: var(--color-bg-secondary); color: var(--color-text); }

.evp-empty { padding: 24px 20px; text-align: center; color: var(--color-text-secondary); font-size: 13px; line-height: 1.8; }

.evp-list { flex: 1; overflow-y: auto; padding: 6px 10px; }

.evp-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
  font-size: 13px;
}

.evp-item:hover { background: var(--color-bg-secondary); }
.evp-item.active { background: rgba(59, 130, 246, 0.1); }
.evp-item.active .evp-name { color: var(--color-primary); font-weight: 600; }

.evp-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }

.evp-name { color: var(--color-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.evp-source { font-size: 11px; color: var(--color-text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.evp-text {
  font-size: 12px;
  color: var(--color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-style: italic;
}

.evp-footer {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px 14px;
  border-top: 1px solid var(--color-border);
}

.evp-hint { flex: 1; font-size: 11px; color: var(--color-text-secondary); }

.evp-manage {
  flex: none;
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
}

.evp-manage:hover { border-color: var(--color-primary); color: var(--color-primary); }

.evp-confirm {
  flex: none;
  font-size: 13px;
  padding: 6px 18px;
  border-radius: 6px;
  border: none;
  background: var(--color-primary);
  color: #fff;
  cursor: pointer;
}

.evp-confirm:disabled { opacity: 0.5; cursor: not-allowed; }
</style>
