<template>
  <Teleport to="body">
    <div v-if="open" class="tp-overlay" @click="emit('close')"></div>
    <div
      v-if="open"
      ref="panelRef"
      class="tp-popover"
      :style="popoverStyle"
      tabindex="-1"
      @click.stop
      @keydown="handleKeydown"
    >
      <div class="tp-header">
        <span class="tp-title">{{ title }}</span>
        <span v-if="subtitle" class="tp-sub">{{ subtitle }}</span>
      </div>

      <input
        v-if="mode === 'assign-type'"
        ref="inputRef"
        v-model="query"
        class="tp-search"
        type="text"
        placeholder="筛选类型…"
        autocomplete="off"
        spellcheck="false"
      />

      <div class="tp-list" role="listbox">
        <template v-if="mode === 'assign-type'">
          <button
            v-for="(schema, idx) in filteredSchemas"
            :key="schema.id"
            type="button"
            class="tp-item"
            :class="{ active: idx === activeIndex, current: schema.id === currentTypeId }"
            role="option"
            :aria-selected="idx === activeIndex"
            @mouseenter="activeIndex = idx"
            @click="selectSchema(schema)"
          >
            <span class="tp-item-main">
              <span class="tp-item-label">{{ schema.name }}</span>
              <span v-if="schema.description" class="tp-item-desc">{{ schema.description }}</span>
            </span>
            <span class="tp-item-meta">{{ schema.slots.length }} 边</span>
          </button>
          <div v-if="filteredSchemas.length === 0" class="tp-empty">无匹配类型</div>
        </template>

        <template v-else>
          <button
            v-for="(choice, idx) in edgeChoices"
            :key="choice.role"
            type="button"
            class="tp-item"
            :class="{
              active: idx === activeIndex,
              sorry: choice.isSorry,
              reused: Boolean(choice.existingHubId),
            }"
            role="option"
            :aria-selected="idx === activeIndex"
            @mouseenter="activeIndex = idx"
            @click="selectEdgeSlot(choice)"
          >
            <span class="tp-item-main">
              <span class="tp-item-label">{{ choice.label }}</span>
              <span v-if="choice.isSorry" class="tp-item-desc">通用未类型化连接</span>
              <span v-else-if="targetTypeName(choice.targetType)" class="tp-item-desc">
                → {{ targetTypeName(choice.targetType) }}
              </span>
            </span>
            <span v-if="choice.existingHubId" class="tp-pill">
              复用 · {{ choice.existingChildCount }}
            </span>
          </button>
        </template>
      </div>

      <div class="tp-footer">
        <button
          type="button"
          class="tp-footer-btn"
          @click="emit('manage-types')"
        >
          管理 / 编辑类型…
        </button>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { beginSession, endSession, isImeComposing } from '@/services/editSession'
import type { EdgeSlotChoice, UnionTypeSchema } from '@/utils/typedNodes'

const props = defineProps<{
  open: boolean
  mode: 'assign-type' | 'pick-edge-slot'
  x: number
  y: number
  schemas: readonly UnionTypeSchema[]
  edgeChoices?: readonly EdgeSlotChoice[]
  currentTypeId?: string
  nodeLabel?: string
}>()

const emit = defineEmits<{
  close: []
  'select-type': [schema: UnionTypeSchema]
  'select-edge': [choice: EdgeSlotChoice]
  'manage-types': []
}>()

const panelRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)
const query = ref('')
const activeIndex = ref(0)
let modalToken: number | null = null

const title = computed(() =>
  props.mode === 'assign-type' ? '赋予节点类型' : '选择边类型',
)

const subtitle = computed(() => {
  const raw = (props.nodeLabel || '').trim()
  if (!raw) return ''
  return raw.length > 18 ? `${raw.slice(0, 18)}…` : raw
})

const filteredSchemas = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return props.schemas
  return props.schemas.filter(
    s =>
      s.name.toLowerCase().includes(q)
      || s.id.toLowerCase().includes(q)
      || (s.description || '').toLowerCase().includes(q),
  )
})

const edgeChoices = computed(() => props.edgeChoices ?? [])

const itemCount = computed(() =>
  props.mode === 'assign-type' ? filteredSchemas.value.length : edgeChoices.value.length,
)

const popoverStyle = computed(() => {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768
  const width = 264
  const estHeight = 280
  const left = Math.max(8, Math.min(props.x, vw - width - 8))
  const top = Math.max(8, Math.min(props.y, vh - estHeight - 8))
  return {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
  }
})

function targetTypeName(targetType?: string): string {
  if (!targetType || targetType === '*') return ''
  const found = props.schemas.find(s => s.id === targetType)
  return found?.name || targetType
}

function releaseModal() {
  if (modalToken !== null) {
    const token = modalToken
    modalToken = null
    endSession('modal', token)
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      query.value = ''
      activeIndex.value = 0
      modalToken = beginSession(
        { kind: 'modal', targetId: 'type-picker', source: 'TypePickerPopover' },
        { cancel: () => emit('close') },
      )
      void nextTick(() => {
        if (props.mode === 'assign-type' && inputRef.value) {
          inputRef.value.focus()
        } else {
          panelRef.value?.focus()
        }
      })
    } else {
      releaseModal()
      void nextTick(() => {
        const canvas = document.querySelector('.mindmap-canvas') as HTMLElement | null
        canvas?.focus?.({ preventScroll: true })
      })
    }
  },
  { immediate: true },
)

watch(filteredSchemas, () => {
  if (activeIndex.value >= itemCount.value) {
    activeIndex.value = Math.max(0, itemCount.value - 1)
  }
})

onUnmounted(() => {
  releaseModal()
})

function selectSchema(schema: UnionTypeSchema) {
  emit('select-type', schema)
}

function selectEdgeSlot(choice: EdgeSlotChoice) {
  emit('select-edge', choice)
}

function handleKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    if (itemCount.value > 0) {
      activeIndex.value = (activeIndex.value + 1) % itemCount.value
    }
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    if (itemCount.value > 0) {
      activeIndex.value = (activeIndex.value - 1 + itemCount.value) % itemCount.value
    }
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    if (props.mode === 'assign-type') {
      const target = filteredSchemas.value[activeIndex.value]
      if (target) selectSchema(target)
    } else {
      const target = edgeChoices.value[activeIndex.value]
      if (target) selectEdgeSlot(target)
    }
    return
  }
  if (props.mode === 'pick-edge-slot') {
    // 防止单键冒泡到画布快捷键
    event.stopPropagation()
  }
}
</script>

<style scoped>
.tp-overlay {
  position: fixed;
  inset: 0;
  z-index: 1090;
}

.tp-popover {
  position: fixed;
  z-index: 1100;
  background: var(--vscode-editorWidget-background, var(--color-bg));
  border: 1px solid var(--vscode-widget-border, var(--color-border));
  border-radius: 6px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  padding: 6px;
  color: var(--vscode-foreground, var(--color-text));
  outline: none;
}

.tp-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 6px 6px;
}

.tp-title {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--vscode-descriptionForeground, var(--color-text-secondary));
}

.tp-sub {
  font-size: 11px;
  color: var(--vscode-descriptionForeground, var(--color-text-secondary));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tp-search {
  width: 100%;
  box-sizing: border-box;
  margin-bottom: 6px;
  padding: 5px 8px;
  font-size: 12px;
  color: var(--vscode-input-foreground, var(--color-text));
  background: var(--vscode-input-background, var(--color-bg-secondary));
  border: 1px solid var(--vscode-input-border, var(--color-border));
  border-radius: 4px;
  outline: none;
}

.tp-search:focus {
  border-color: var(--vscode-focusBorder, var(--color-primary));
}

.tp-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 240px;
  overflow-y: auto;
}

.tp-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--vscode-foreground, var(--color-text));
  text-align: left;
  cursor: pointer;
  font-size: 13px;
}

.tp-item.active,
.tp-item:hover {
  background: var(--vscode-list-hoverBackground, var(--color-bg-secondary));
}

.tp-item.active {
  border-color: var(--vscode-focusBorder, var(--color-primary));
}

.tp-item.current .tp-item-label {
  color: var(--vscode-focusBorder, var(--color-primary));
}

.tp-item.sorry {
  margin-top: 2px;
  border-top: 1px dashed var(--vscode-widget-border, var(--color-border));
  border-radius: 0 0 4px 4px;
  color: var(--vscode-descriptionForeground, var(--color-text-secondary));
}

.tp-item-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}

.tp-item-label {
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tp-item-desc {
  font-size: 11px;
  color: var(--vscode-descriptionForeground, var(--color-text-secondary));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tp-item-meta {
  flex: none;
  font-size: 11px;
  color: var(--vscode-descriptionForeground, var(--color-text-secondary));
}

.tp-pill {
  flex: none;
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 8px;
  background: var(--vscode-badge-background, var(--color-bg-secondary));
  color: var(--vscode-badge-foreground, var(--color-text-secondary));
}

.tp-empty {
  padding: 10px 8px;
  font-size: 12px;
  color: var(--vscode-descriptionForeground, var(--color-text-secondary));
  text-align: center;
}

.tp-footer {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--vscode-widget-border, var(--color-border));
}

.tp-footer-btn {
  width: 100%;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--vscode-textLink-foreground, var(--color-primary));
  font-size: 12px;
  text-align: center;
  cursor: pointer;
}

.tp-footer-btn:hover {
  background: var(--vscode-list-hoverBackground, var(--color-bg-secondary));
}
</style>
