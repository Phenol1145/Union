<template>
  <Teleport to="body">
    <div class="pbd-overlay" @click.self="$emit('close')">
      <div class="pbd-dialog" role="dialog" aria-modal="true" aria-label="Bind Pointer Ref">
        <div class="pbd-header">
          <h3>Bind Pointer Ref</h3>
          <button class="pbd-close" type="button" @click="$emit('close')">
            <X :size="15" />
          </button>
        </div>

        <form class="pbd-body" @submit.prevent="handleSubmit">
          <label class="pbd-label" for="pbd-pointer-input">Pointer ID or Alias</label>
          <input
            id="pbd-pointer-input"
            ref="inputRef"
            v-model="pointerInput"
            class="pbd-input"
            type="text"
            placeholder="ptr:... or vault://..."
            autocomplete="off"
            spellcheck="false"
            @keydown.stop="handleInputKeydown"
          />

          <label class="pbd-label" for="pbd-projection-select">Initial Projection</label>
          <select id="pbd-projection-select" v-model="projection" class="pbd-select" @keydown.stop>
            <option v-for="proj in projections" :key="proj" :value="proj">{{ proj }}</option>
          </select>

          <div class="pbd-hint">
            Transition State only stores pointerId and projection in .um; rendered payloads stay ephemeral.
          </div>

          <div class="pbd-footer">
            <button class="pbd-btn" type="button" @click="$emit('close')">Cancel</button>
            <button class="pbd-btn pbd-btn-primary" type="submit" :disabled="!pointerInput.trim()">
              Bind Pointer
            </button>
          </div>
        </form>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from 'vue'
import { X } from 'lucide-vue-next'
import { POLYMORPHIC_PROJECTIONS, type PolymorphicProjection } from '@/types'
import { beginSession, endSession, isImeComposing } from '@/services/editSession'

const props = defineProps<{
  initialPointerId?: string
  initialProjection?: PolymorphicProjection
}>()

const emit = defineEmits<{
  close: []
  confirm: [payload: { pointerId: string; projection: PolymorphicProjection }]
}>()

const projections = POLYMORPHIC_PROJECTIONS
const pointerInput = ref(props.initialPointerId ?? '')
const projection = ref<PolymorphicProjection>(props.initialProjection ?? 'card')
const inputRef = ref<HTMLInputElement | null>(null)
let modalToken: number | null = null

function handleInputKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  }
}

function handleWindowKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}

function handleSubmit() {
  const clean = pointerInput.value.trim()
  if (!clean) return
  emit('confirm', { pointerId: clean, projection: projection.value })
}

onMounted(() => {
  modalToken = beginSession(
    { kind: 'modal', targetId: 'pointer-bind-dialog', source: 'PointerBindDialog' },
    { cancel: () => emit('close') },
  )
  window.addEventListener('keydown', handleWindowKeydown, { capture: true })
  void nextTick(() => inputRef.value?.focus())
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleWindowKeydown, { capture: true } as EventListenerOptions)
  if (modalToken !== null) {
    endSession('modal', modalToken)
    modalToken = null
  }
})
</script>

<style scoped>
.pbd-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}

.pbd-dialog {
  width: min(440px, 92vw);
  background: var(--color-bg);
  color: var(--color-text);
  border: 1px solid var(--color-border);
  border-radius: 10px;
  box-shadow: 0 20px 56px rgba(0, 0, 0, 0.28);
  overflow: hidden;
}

.pbd-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--color-border);
}

.pbd-header h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.pbd-close {
  border: none;
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
  padding: 4px;
  border-radius: 4px;
}

.pbd-close:hover {
  background: var(--color-bg-secondary);
  color: var(--color-text);
}

.pbd-body {
  padding: 14px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.pbd-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text-secondary);
}

.pbd-input,
.pbd-select {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-bg);
  color: var(--color-text);
  font-size: 13px;
  outline: none;
}

.pbd-input:focus,
.pbd-select:focus {
  border-color: var(--color-primary);
}

.pbd-hint {
  font-size: 11px;
  line-height: 1.45;
  color: var(--color-text-secondary);
}

.pbd-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 6px;
}

.pbd-btn {
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text);
  border-radius: 6px;
  padding: 6px 14px;
  font-size: 12px;
  cursor: pointer;
}

.pbd-btn-primary {
  border: none;
  background: var(--color-primary);
  color: #fff;
}

.pbd-btn-primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
