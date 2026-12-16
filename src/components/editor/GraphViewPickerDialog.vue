<template>
  <Teleport to="body">
    <div class="gvp-overlay" @click.self="$emit('close')">
      <div class="gvp-dialog">
        <div class="gvp-header">
          <h3>{{ mode === 'insert' ? '插入图视图' : '切换图谱' }}</h3>
          <button class="close-btn" @click="$emit('close')">✕</button>
        </div>

        <div v-if="store.graphs.length === 0" class="gvp-empty">
          <p>还没有图谱。先建一个：定义节点类型和边类型（力学定律）。</p>
          <button class="gvp-manage" @click="openManager">打开图谱管理器</button>
        </div>

        <template v-else>
          <div class="gvp-list">
            <label
              v-for="graph in store.graphs"
              :key="graph.id"
              class="gvp-item"
              :class="{ active: graphId === graph.id }"
            >
              <input
                type="radio"
                name="gvp-graph"
                :checked="graphId === graph.id"
                @change="graphId = graph.id"
              />
              <span class="gvp-name">{{ graph.name }}</span>
              <span class="gvp-meta">
                {{ graph.nodeTypes.length }} 类 · {{ graph.nodes.length }} 节点 · {{ graph.edges.length }} 边
              </span>
            </label>
          </div>
          <div class="gvp-footer">
            <button class="gvp-manage" @click="openManager">管理图谱…</button>
            <span class="gvp-hint">v1 选取整图；节点/边类型筛选后续加入</span>
            <button class="gvp-confirm" :disabled="!graphId" @click="confirm">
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
import { useGraphStore } from '@/stores/graphStore'
import { beginSession, endSession, isImeComposing } from '@/services/editSession'

const props = defineProps<{
  mode: 'insert' | 'edit'
  initial?: { graphId: string }
}>()

const emit = defineEmits<{
  close: []
  confirm: [payload: { graphId: string }]
}>()

const store = useGraphStore()
const graphId = ref('')

function confirm() {
  if (!graphId.value) return
  emit('confirm', { graphId: graphId.value })
}

function openManager() {
  window.dispatchEvent(new CustomEvent('onelook:toggle-panel', { detail: 'graphs' }))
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
    { kind: 'modal', targetId: 'graph-view-picker', source: 'GraphViewPickerDialog' },
    { cancel: () => emit('close') },
  )
  window.addEventListener('keydown', onKeydown, { capture: true })
  await store.load()
  graphId.value = props.initial?.graphId ?? store.graphs[0]?.id ?? ''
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
.gvp-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}

.gvp-dialog {
  background: var(--color-bg);
  border-radius: 12px;
  width: min(440px, 90vw);
  max-height: min(60vh, 480px);
  display: flex;
  flex-direction: column;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.3);
  overflow: hidden;
}

.gvp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px 10px;
}

.gvp-header h3 { margin: 0; font-size: 15px; color: var(--color-text); }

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

.gvp-empty { padding: 24px 20px; text-align: center; color: var(--color-text-secondary); font-size: 13px; line-height: 1.8; }

.gvp-list { flex: 1; overflow-y: auto; padding: 6px 10px; }

.gvp-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
  font-size: 13px;
}

.gvp-item:hover { background: var(--color-bg-secondary); }
.gvp-item.active { background: rgba(59, 130, 246, 0.1); }
.gvp-item.active .gvp-name { color: var(--color-primary); font-weight: 600; }

.gvp-name { flex: none; color: var(--color-text); }
.gvp-meta { margin-left: auto; font-size: 11px; color: var(--color-text-secondary); }

.gvp-footer {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px 14px;
  border-top: 1px solid var(--color-border);
}

.gvp-hint { flex: 1; font-size: 11px; color: var(--color-text-secondary); }

.gvp-manage {
  flex: none;
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
}

.gvp-manage:hover { border-color: var(--color-primary); color: var(--color-primary); }

.gvp-confirm {
  flex: none;
  font-size: 13px;
  padding: 6px 18px;
  border-radius: 6px;
  border: none;
  background: var(--color-primary);
  color: #fff;
  cursor: pointer;
}

.gvp-confirm:disabled { opacity: 0.5; cursor: not-allowed; }
</style>
