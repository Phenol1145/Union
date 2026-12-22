<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="wb-palette-overlay"
      data-testid="workbench-command-palette"
      role="dialog"
      aria-modal="true"
      aria-label="Union 工作台命令面板"
      @click.self="close"
    >
      <div class="wb-palette-card" @keydown.stop>
        <div class="wb-palette-head">
          <Search :size="16" class="wb-palette-icon" />
          <input
            ref="inputRef"
            v-model="query"
            type="text"
            class="wb-palette-input"
            data-testid="workbench-command-input"
            placeholder="输入命令、模块名 (如 unichem / 表格 / 样本) 或快捷键..."
            aria-label="搜索工作台命令或模块"
            @keydown="handleInputKeydown"
          />
          <button class="wb-palette-esc" title="关闭 (Esc)" @click="close">Esc</button>
        </div>

        <div class="wb-palette-list" role="listbox" aria-label="命令列表">
          <div v-if="filtered.length === 0" class="wb-palette-empty">
            未找到匹配「{{ query }}」的命令或模块
          </div>
          <button
            v-for="(item, idx) in filtered"
            :key="item.id"
            class="wb-palette-item"
            :class="{ active: idx === selectedIndex }"
            role="option"
            :aria-selected="idx === selectedIndex"
            :data-testid="`cmd-item-${item.id}`"
            @mouseenter="selectedIndex = idx"
            @click="runItem(item)"
          >
            <div class="wb-cmd-main">
              <span class="wb-cmd-cat">{{ item.category }}</span>
              <span class="wb-cmd-title">{{ item.label }}</span>
              <span v-if="item.description" class="wb-cmd-desc">{{ item.description }}</span>
            </div>
            <kbd v-if="item.shortcut" class="wb-cmd-kbd">{{ item.shortcut }}</kbd>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Search } from 'lucide-vue-next'

export interface WorkbenchCommandItem {
  id: string
  category: string
  label: string
  description?: string
  shortcut?: string
  keywords?: string
  run: () => void
}

const props = defineProps<{
  open: boolean
  items: WorkbenchCommandItem[]
}>()

const emit = defineEmits<{
  close: []
}>()

const query = ref('')
const selectedIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return props.items
  return props.items.filter((item) => {
    const hay = `${item.category} ${item.label} ${item.description ?? ''} ${item.keywords ?? ''}`.toLowerCase()
    return hay.includes(q)
  })
})

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      query.value = ''
      selectedIndex.value = 0
      await nextTick()
      inputRef.value?.focus()
    }
  },
)

watch(filtered, (list) => {
  if (selectedIndex.value >= list.length) {
    selectedIndex.value = Math.max(0, list.length - 1)
  }
})

function close() {
  emit('close')
}

function runItem(item: WorkbenchCommandItem) {
  close()
  item.run()
}

function handleInputKeydown(event: KeyboardEvent) {
  if (event.isComposing) return
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (filtered.value.length > 0) {
      selectedIndex.value = (selectedIndex.value + 1) % filtered.value.length
    }
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (filtered.value.length > 0) {
      selectedIndex.value = (selectedIndex.value - 1 + filtered.value.length) % filtered.value.length
    }
    return
  }
  if (event.key === 'Home') {
    event.preventDefault()
    selectedIndex.value = 0
    return
  }
  if (event.key === 'End') {
    event.preventDefault()
    selectedIndex.value = Math.max(0, filtered.value.length - 1)
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    const target = filtered.value[selectedIndex.value]
    if (target) runItem(target)
  }
}
</script>

<style scoped>
.wb-palette-overlay {
  position: fixed;
  inset: 0;
  z-index: 2500;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 10vh;
}

.wb-palette-card {
  width: min(620px, 92vw);
  max-height: 70vh;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #111827);
  box-shadow: 0 22px 50px rgba(0, 0, 0, 0.25);
  overflow: hidden;
}

.wb-palette-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
}

.wb-palette-icon {
  color: var(--color-text-secondary, #6b7280);
  flex-shrink: 0;
}

.wb-palette-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--color-text, #111827);
  font-size: 13.5px;
}

.wb-palette-esc {
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg-secondary, #f3f4f6);
  color: var(--color-text-secondary, #4b5563);
  border-radius: 5px;
  padding: 2px 7px;
  font-size: 11px;
  cursor: pointer;
}

.wb-palette-list {
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.wb-palette-empty {
  padding: 22px 12px;
  text-align: center;
  font-size: 12.5px;
  color: var(--color-text-secondary, #6b7280);
}

.wb-palette-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--color-text, #1f2937);
  text-align: left;
  cursor: pointer;
}

.wb-palette-item.active,
.wb-palette-item:hover {
  background: rgba(37, 99, 235, 0.1);
}

.wb-cmd-main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.wb-cmd-cat {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--color-bg-secondary, #f3f4f6);
  color: var(--color-text-secondary, #4b5563);
  flex-shrink: 0;
}

.wb-cmd-title {
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
}

.wb-cmd-desc {
  font-size: 11.5px;
  color: var(--color-text-secondary, #6b7280);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wb-cmd-kbd {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10.5px;
  padding: 2px 6px;
  border-radius: 4px;
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg-secondary, #f9fafb);
  color: var(--color-text-secondary, #4b5563);
  flex-shrink: 0;
}
</style>
