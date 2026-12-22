<template>
  <section class="doc-workspace" data-testid="table-doc-workspace" aria-label="独立表格工作区">
    <aside class="doc-side">
      <div class="doc-side-head">
        <span>表格数据集 ({{ dsStore.datasets.length }})</span>
        <div class="doc-side-actions">
          <button class="side-btn" data-testid="table-ws-new-btn" title="新建表格数据集" @click="createNew">
            <Plus :size="13" />
            <span>新建</span>
          </button>
          <button class="side-btn" data-testid="table-ws-sample-btn" title="打开表格样本" @click="$emit('open-sample')">
            <Sparkles :size="13" />
            <span>样本</span>
          </button>
        </div>
      </div>

      <div class="doc-side-list">
        <div v-if="dsStore.datasets.length === 0" class="doc-side-empty">
          暂无表格数据集。可点击「新建」或「样本」，无需创建导图。
        </div>
        <button
          v-for="item in dsStore.datasets"
          :key="item.id"
          class="doc-side-item"
          :class="{ active: item.id === activeId }"
          :data-testid="`table-item-${item.id}`"
          @click="$emit('select-doc', item.id, item.name)"
        >
          <span class="item-name">{{ item.name }}</span>
          <span class="item-meta">{{ item.rows?.length ?? 0 }} 行 × {{ item.columns?.length ?? 0 }} 列</span>
        </button>
      </div>
    </aside>

    <div class="doc-main">
      <div v-if="activeDataset" class="doc-main-inner">
        <header class="doc-main-bar">
          <div class="doc-main-title">
            <Table2 :size="15" />
            <strong>{{ activeDataset.name }}</strong>
            <span class="doc-kind-tag">UniData 独立表格</span>
          </div>
          <span class="doc-hint">支持独立打开与关闭重开，不依赖思维导图画布</span>
        </header>
        <div class="doc-editor-wrap">
          <DatasetEditorPanel
            :key="activeDataset.id"
            :dataset-id="activeDataset.id"
            @deleted="onDeleted"
          />
        </div>
      </div>

      <div v-else-if="missingDocId" class="doc-missing" data-testid="table-missing-doc">
        <AlertCircle :size="20" />
        <h3>表格数据集不存在或已被移除</h3>
        <p>标签引用的 ID（<code>{{ missingDocId }}</code>）当前不可用，您可以关闭该标签或直接打开表格样本。</p>
        <div class="doc-missing-actions">
          <button class="primary-btn" @click="$emit('open-sample')">打开表格样本</button>
          <button class="secondary-btn" @click="createNew">新建空白表格</button>
          <button class="secondary-btn" @click="$emit('close-missing')">关闭当前标签</button>
        </div>
      </div>

      <div v-else class="doc-empty">
        <p>从左侧选择一个表格，或点击「新建」/「打开样本」直接编辑。</p>
        <div class="doc-missing-actions">
          <button class="primary-btn" @click="$emit('open-sample')">打开表格样本</button>
          <button class="secondary-btn" @click="createNew">新建表格</button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { AlertCircle, Plus, Sparkles, Table2 } from 'lucide-vue-next'
import DatasetEditorPanel from '@/components/editor/DatasetEditorPanel.vue'
import { useDatasetStore } from '@/stores/datasetStore'
import { activeDatasetVol, db } from '@/services/db'

const props = defineProps<{
  activeId: string | null
}>()

const emit = defineEmits<{
  'select-doc': [id: string, name: string]
  'open-sample': []
  'close-missing': []
}>()

const dsStore = useDatasetStore()

const activeDataset = computed(() =>
  props.activeId ? dsStore.byId(props.activeId) ?? null : null,
)

const missingDocId = computed(() =>
  props.activeId && dsStore.loaded && !activeDataset.value ? props.activeId : null,
)

async function createNew() {
  await dsStore.load()
  const created = dsStore.create()
  const snapshot = JSON.parse(JSON.stringify(created))
  const vol = activeDatasetVol()
  if (vol) {
    await vol.saveDataset('tables', created.id, snapshot).catch(() => {})
  }
  if (typeof indexedDB !== 'undefined') {
    await db.datasets.put(snapshot).catch(() => {})
  }
  emit('select-doc', created.id, created.name)
}

function onDeleted() {
  const next = dsStore.datasets[0]
  if (next) {
    emit('select-doc', next.id, next.name)
  } else {
    emit('close-missing')
  }
}

onMounted(async () => {
  await dsStore.load()
})
</script>

<style scoped>
.doc-workspace {
  height: 100%;
  display: flex;
  min-width: 0;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #1f2937);
}

.doc-side {
  width: 240px;
  flex-shrink: 0;
  border-right: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f9fafb);
  display: flex;
  flex-direction: column;
}

.doc-side-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  font-size: 12px;
  font-weight: 600;
}

.doc-side-actions {
  display: flex;
  gap: 4px;
}

.side-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 7px;
  border-radius: 5px;
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #374151);
  font-size: 11px;
  cursor: pointer;
}

.side-btn:hover {
  border-color: var(--color-primary, #2563eb);
  color: var(--color-primary, #2563eb);
}

.doc-side-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.doc-side-empty {
  padding: 12px;
  font-size: 12px;
  color: var(--color-text-secondary, #6b7280);
  line-height: 1.5;
}

.doc-side-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--color-text, #1f2937);
  text-align: left;
  cursor: pointer;
}

.doc-side-item:hover {
  background: var(--color-bg, #ffffff);
}

.doc-side-item.active {
  background: rgba(37, 99, 235, 0.1);
  border-color: rgba(37, 99, 235, 0.35);
}

.item-name {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-meta {
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.doc-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.doc-main-inner {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.doc-main-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f9fafb);
}

.doc-main-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
}

.doc-kind-tag {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  background: rgba(16, 185, 129, 0.12);
  color: #047857;
}

.doc-hint {
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.doc-editor-wrap {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: auto;
}

.doc-missing,
.doc-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px;
  text-align: center;
  color: var(--color-text-secondary, #4b5563);
}

.doc-missing h3 {
  margin: 0;
  font-size: 15px;
  color: var(--color-text, #1f2937);
}

.doc-missing p {
  margin: 0;
  font-size: 12.5px;
}

.doc-missing-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.primary-btn,
.secondary-btn {
  padding: 6px 12px;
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
</style>
