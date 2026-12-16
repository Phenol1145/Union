<template>
  <Teleport to="body">
    <div class="cvp-overlay" @click.self="$emit('close')">
      <div class="cvp-dialog">
        <div class="cvp-header">
          <h3>{{ mode === 'insert' ? '插入代码仓视图' : '切换切片' }}</h3>
          <button class="close-btn" @click="$emit('close')">✕</button>
        </div>

        <div v-if="store.slices.length === 0" class="cvp-empty">
          <p>还没有代码切片。先在数据集中心创建：登记源文件路径、语言与行区间。</p>
          <button class="cvp-manage" @click="openHub">打开数据集中心</button>
        </div>

        <template v-else>
          <div class="cvp-list">
            <label
              v-for="slice in store.slices"
              :key="slice.id"
              class="cvp-item"
              :class="{ active: codeId === slice.id }"
            >
              <input
                type="radio"
                name="cvp-slice"
                :checked="codeId === slice.id"
                @change="codeId = slice.id"
              />
              <span class="cvp-name">{{ slice.name }}</span>
              <span class="cvp-meta">
                {{ slice.path }} · L{{ slice.startLine }}–{{ slice.endLine }} · {{ slice.lines.length }} 行
              </span>
            </label>
          </div>
          <div class="cvp-footer">
            <button class="cvp-manage" @click="openHub">数据集中心…</button>
            <span class="cvp-hint">视图是切片的只读投影；源文件经「定位」在编辑器中打开</span>
            <button class="cvp-confirm" :disabled="!codeId" @click="confirm">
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
import { useCodeStore } from '@/stores/codeStore'
import { beginSession, endSession, isImeComposing } from '@/services/editSession'

const props = defineProps<{
  mode: 'insert' | 'edit'
  initial?: { codeId: string }
}>()

const emit = defineEmits<{
  close: []
  confirm: [payload: { codeId: string }]
}>()

const store = useCodeStore()
const codeId = ref('')

function confirm() {
  if (!codeId.value) return
  emit('confirm', { codeId: codeId.value })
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
    { kind: 'modal', targetId: 'code-view-picker', source: 'CodeViewPickerDialog' },
    { cancel: () => emit('close') },
  )
  window.addEventListener('keydown', onKeydown, { capture: true })
  await store.load()
  codeId.value = props.initial?.codeId ?? store.slices[0]?.id ?? ''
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
.cvp-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}

.cvp-dialog {
  background: var(--color-bg);
  border-radius: 12px;
  width: min(460px, 90vw);
  max-height: min(60vh, 480px);
  display: flex;
  flex-direction: column;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.3);
  overflow: hidden;
}

.cvp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px 10px;
}

.cvp-header h3 { margin: 0; font-size: 15px; color: var(--color-text); }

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

.cvp-empty { padding: 24px 20px; text-align: center; color: var(--color-text-secondary); font-size: 13px; line-height: 1.8; }

.cvp-list { flex: 1; overflow-y: auto; padding: 6px 10px; }

.cvp-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
  font-size: 13px;
}

.cvp-item:hover { background: var(--color-bg-secondary); }
.cvp-item.active { background: rgba(59, 130, 246, 0.1); }
.cvp-item.active .cvp-name { color: var(--color-primary); font-weight: 600; }

.cvp-name { flex: none; color: var(--color-text); max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cvp-meta { margin-left: auto; font-size: 11px; color: var(--color-text-secondary); font-family: 'SF Mono', 'Menlo', 'Consolas', monospace; }

.cvp-footer {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px 14px;
  border-top: 1px solid var(--color-border);
}

.cvp-hint { flex: 1; font-size: 11px; color: var(--color-text-secondary); }

.cvp-manage {
  flex: none;
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
}

.cvp-manage:hover { border-color: var(--color-primary); color: var(--color-primary); }

.cvp-confirm {
  flex: none;
  font-size: 13px;
  padding: 6px 18px;
  border-radius: 6px;
  border: none;
  background: var(--color-primary);
  color: #fff;
  cursor: pointer;
}

.cvp-confirm:disabled { opacity: 0.5; cursor: not-allowed; }
</style>
