<template>
  <Teleport to="body" v-if="!embedded">
    <div class="hub-overlay" @click.self="$emit('close')">
      <div class="hub-dialog">
        <div class="hub-header">
          <h3>数据集</h3>
          <button class="close-btn" @click="$emit('close')">✕</button>
        </div>
        <DatasetHubBody
          :initial-category="initialCategory"
          :initial-id="initialId"
          @close="$emit('close')"
        />
      </div>
    </div>
  </Teleport>

  <!-- embedded：Unimap（VSCode）数据集标签页，占满宿主容器，关闭由标签页承载 -->
  <div v-else class="hub-dialog hub-embedded">
    <div class="hub-header">
      <h3>数据集</h3>
    </div>
    <DatasetHubBody
      :initial-category="initialCategory"
      :initial-id="initialId"
      :embedded="true"
      @close="$emit('close')"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * 数据集统一入口。两种呈现形态共用 DatasetHubBody：
 * - 模态对话框（默认）：设置下拉 / 命令面板打开
 * - embedded：Unimap 数据集标签页（unimap-dataset:/ 虚拟文档）
 */
import { onMounted, onUnmounted } from 'vue'
import DatasetHubBody from './DatasetHubBody.vue'
import { beginSession, endSession } from '@/services/editSession'

const props = defineProps<{
  /** 初始分类：'datasets' / 'graphs' toggle-panel 别名路由用；缺省按最近更新自动落位 */
  initialCategory?: 'table' | 'graph' | 'code' | 'literature' | null
  /** 直达某一项（Unimap 数据集标签页注入）；优先于 initialCategory 的自动落位 */
  initialId?: string | null
  /** 嵌入模式（标签页）：非模态、占满容器 */
  embedded?: boolean
}>()

const emit = defineEmits<{ close: [] }>()

let modalToken: number | null = null

onMounted(() => {
  if (!props.embedded) {
    modalToken = beginSession(
      { kind: 'modal', targetId: 'dataset-hub', source: 'DatasetHubDialog' },
      { cancel: () => emit('close') },
    )
  }
})

onUnmounted(() => {
  if (modalToken !== null) {
    endSession('modal', modalToken)
    modalToken = null
  }
})
</script>

<style scoped>
.hub-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}

.hub-dialog {
  background: var(--color-bg);
  border-radius: 12px;
  width: min(920px, 94vw);
  height: min(78vh, 720px);
  display: flex;
  flex-direction: column;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.3);
  overflow: hidden;
}

.hub-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px 10px;
}

.hub-header h3 {
  margin: 0;
  font-size: 15px;
  color: var(--color-text);
}

.close-btn {
  border: none;
  background: transparent;
  cursor: pointer;
  font-size: 13px;
  color: var(--color-text-secondary);
  padding: 4px 6px;
  border-radius: 6px;
}

.close-btn:hover {
  background: var(--color-bg-secondary);
  color: var(--color-text);
}

.hub-embedded {
  width: 100%;
  height: 100%;
  max-width: none;
  border-radius: 0;
  box-shadow: none;
}
</style>
