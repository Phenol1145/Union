<template>
  <section class="data-workflow-root" data-testid="data-workflow-panel" aria-label="数据与创作工作台 (UniStorage / UniData / UniMap / UniDit)">
    <nav class="tab-strip" aria-label="数据与创作模块切换">
      <button
        v-for="tab in tabs"
        :key="tab.id"
        class="tab-btn"
        :class="{ active: activeTab === tab.id }"
        :disabled="controller.isDisabled(tab.id)"
        :data-testid="`data-tab-${tab.id}`"
        @click="!controller.isDisabled(tab.id) && (activeTab = tab.id)"
      >
        {{ tab.label }}
      </button>
    </nav>

    <p v-if="controller.isDisabled(activeTab)" role="alert">模块已禁用</p>
    <div v-else class="tab-body">
      <UniStoragePanel v-if="activeTab === 'unistorage'" :controller="controller" />
      <UniDataPanel v-else-if="activeTab === 'unidata'" :controller="controller" />
      <UniMapPanel v-else-if="activeTab === 'unimap'" :controller="controller" />
      <UniDitPanel v-else :controller="controller" />
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { createDataBatchWorkbenchState, type DataBatchWorkbenchController } from './state'
import type { DataBatchModuleId } from './types'
import UniDataPanel from './UniDataPanel.vue'
import UniDitPanel from './UniDitPanel.vue'
import UniMapPanel from './UniMapPanel.vue'
import UniStoragePanel from './UniStoragePanel.vue'

const props = defineProps<{
  controller?: DataBatchWorkbenchController
  initialModule?: DataBatchModuleId
}>()

const controller = props.controller ?? createDataBatchWorkbenchState()
const activeTab = ref<DataBatchModuleId>(props.initialModule ?? 'unistorage')

const tabs: ReadonlyArray<{ id: DataBatchModuleId; label: string }> = [
  { id: 'unistorage', label: 'UniStorage · Unique' },
  { id: 'unidata', label: 'UniData · 写回' },
  { id: 'unimap', label: 'UniMap · 引用' },
  { id: 'unidit', label: 'UniDit · 类型' },
]
</script>

<style scoped>
.data-workflow-root {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.tab-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  padding: 4px;
  border-radius: 8px;
  background: var(--color-bg-secondary, #f3f4f6);
}
.tab-btn {
  border: none;
  background: transparent;
  padding: 5px 6px;
  border-radius: 6px;
  font-size: 11.5px;
  color: var(--color-text-secondary, #4b5563);
  cursor: pointer;
}
.tab-btn.active {
  background: var(--color-bg, #ffffff);
  color: #1d4ed8;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}
</style>
