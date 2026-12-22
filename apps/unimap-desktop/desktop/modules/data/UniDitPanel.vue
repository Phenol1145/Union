<template>
  <section class="data-panel" data-testid="unidit-panel" aria-label="UniDit 共享类型与七类字段编辑器">
    <header class="panel-head">
      <div class="head-title">
        <Shapes :size="15" />
        <strong>UniDit · {{ state.activeTypeRecord.typeName }} (@rev:{{ state.activeTypeRecord.revision }})</strong>
      </div>
      <button class="btn-primary" data-testid="unidit-save-btn" @click="handleSave">
        <Save :size="13" />
        <span>保存类型</span>
      </button>
    </header>

    <div class="fields-list">
      <div v-for="field in state.activeTypeRecord.fields" :key="field.role" class="field-row">
        <div class="field-meta">
          <strong>{{ field.label }}</strong>
          <span class="type-pill">{{ UNIDIT_FIELD_TYPE_LABELS[field.fieldType] }}</span>
        </div>
        <div class="field-inputs">
          <select
            :value="field.fieldType"
            aria-label="字段类型"
            @change="onFieldChange(field.role, ($event.target as HTMLSelectElement).value as UniditFieldType, field.rawInput)"
          >
            <option v-for="t in UNIDIT_FIELD_TYPES" :key="t" :value="t">{{ t }}</option>
          </select>
          <input
            type="text"
            :value="field.rawInput"
            :data-testid="`unidit-field-${field.role}`"
            @change="onFieldChange(field.role, field.fieldType, ($event.target as HTMLInputElement).value)"
          />
        </div>
      </div>
    </div>

    <p v-if="fieldError" class="alert-error" role="alert" data-testid="unidit-error">{{ fieldError }}</p>
    <p v-else-if="saveStatus" class="alert-ok" role="status" data-testid="unidit-status">{{ saveStatus }}</p>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { Save, Shapes } from 'lucide-vue-next'
import type { DataBatchWorkbenchController } from './state'
import type { UniditFieldType } from './types'
import { UNIDIT_FIELD_TYPES, UNIDIT_FIELD_TYPE_LABELS } from './uniditFieldEditor'

const props = defineProps<{
  controller: DataBatchWorkbenchController
}>()

const { state } = props.controller
const fieldError = ref('')
const saveStatus = ref('')

function onFieldChange(role: string, fieldType: UniditFieldType, rawInput: string) {
  fieldError.value = ''
  saveStatus.value = ''
  try {
    props.controller.editUniditField(role, fieldType, rawInput)
  } catch (err) {
    fieldError.value = err instanceof Error ? err.message : String(err)
  }
}

async function handleSave() {
  fieldError.value = ''
  saveStatus.value = ''
  try {
    const saved = await props.controller.saveUniditRecord()
    saveStatus.value = `已保存至 @rev:${saved.revision}`
  } catch (err) {
    fieldError.value = err instanceof Error ? err.message : String(err)
  }
}
</script>

<style scoped>
.data-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 12px;
}
.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.head-title {
  display: flex;
  align-items: center;
  gap: 6px;
}
.fields-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.field-row {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 6px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.field-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.type-pill {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(16, 185, 129, 0.12);
  color: #047857;
  font-size: 10.5px;
}
.field-inputs {
  display: flex;
  gap: 6px;
}
.field-inputs input {
  flex: 1;
  min-width: 120px;
  padding: 5px 8px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 6px;
}
.btn-primary {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 10px;
  border: none;
  border-radius: 6px;
  background: #2563eb;
  color: #ffffff;
  font-size: 12px;
  cursor: pointer;
}
.alert-error {
  margin: 0;
  color: #dc2626;
}
.alert-ok {
  margin: 0;
  color: #047857;
}
</style>
