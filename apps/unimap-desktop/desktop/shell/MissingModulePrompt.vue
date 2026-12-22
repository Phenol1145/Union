<template>
  <section class="missing-root" data-testid="missing-module-prompt" role="alert">
    <div class="missing-card">
      <div class="missing-head">
        <div class="missing-badge" :class="prompt.reasonCode">
          <AlertTriangle :size="20" />
        </div>
        <div>
          <div class="missing-eyebrow">
            模块缺失 / 不可用提示 · <code>{{ prompt.extensionId }}</code>
          </div>
          <h2>{{ prompt.title }}</h2>
        </div>
      </div>

      <div class="missing-status-row">
        <span class="status-tag" :class="prompt.reasonCode">{{ prompt.reasonTitle }}</span>
        <span class="module-id-pill">moduleId: {{ prompt.moduleId }}</span>
      </div>

      <p class="missing-detail">{{ prompt.detail }}</p>

      <div class="missing-actions">
        <button
          v-if="prompt.canReenable"
          class="primary-btn"
          data-testid="reenable-module-btn"
          @click="$emit('reenable-module', prompt.moduleId)"
        >
          <RotateCcw :size="14" />
          <span>重新启用模块</span>
        </button>

        <button
          class="secondary-btn"
          data-testid="missing-fallback-btn"
          @click="$emit('navigate', prompt.fallbackAction.targetNavId)"
        >
          <ArrowRight :size="14" />
          <span>{{ prompt.fallbackAction.label }}</span>
        </button>

        <button
          class="secondary-btn"
          data-testid="missing-home-btn"
          @click="$emit('navigate', 'home')"
        >
          <Home :size="14" />
          <span>返回工作台首页</span>
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { AlertTriangle, ArrowRight, Home, RotateCcw } from 'lucide-vue-next'
import type { MissingModulePromptInfo } from './modules'

defineProps<{
  prompt: MissingModulePromptInfo
}>()

defineEmits<{
  'reenable-module': [moduleId: string]
  navigate: [navId: string]
}>()
</script>

<style scoped>
.missing-root {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #1f2937);
}

.missing-card {
  width: min(560px, 100%);
  border: 1px solid rgba(245, 158, 11, 0.45);
  border-radius: 12px;
  padding: 22px;
  background: var(--color-bg-secondary, #f9fafb);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.missing-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.missing-badge {
  width: 40px;
  height: 40px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(245, 158, 11, 0.16);
  color: #d97706;
  flex-shrink: 0;
}

.missing-badge.unknown {
  background: rgba(239, 68, 68, 0.14);
  color: #dc2626;
}

.missing-eyebrow {
  font-size: 11.5px;
  color: var(--color-text-secondary, #6b7280);
  margin-bottom: 3px;
}

.missing-head h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
}

.missing-status-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.status-tag {
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: rgba(245, 158, 11, 0.15);
  color: #b45309;
}

.status-tag.unknown {
  background: rgba(239, 68, 68, 0.12);
  color: #b91c1c;
}

.module-id-pill {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.missing-detail {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--color-text-secondary, #4b5563);
}

.missing-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.primary-btn,
.secondary-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 13px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.primary-btn {
  border: none;
  background: #2563eb;
  color: #ffffff;
}

.secondary-btn {
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #1f2937);
}

.secondary-btn:hover {
  border-color: var(--color-primary, #2563eb);
  color: var(--color-primary, #2563eb);
}
</style>
