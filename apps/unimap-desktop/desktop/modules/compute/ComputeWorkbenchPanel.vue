<template>
  <section class="compute-workbench-panel" data-testid="compute-workbench-panel">
    <header class="compute-header">
      <div class="compute-tabs" role="tablist" aria-label="计算与任务模块">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="activeTab === tab.id"
          :class="['compute-tab-btn', { active: activeTab === tab.id }]"
          :data-testid="`compute-tab-${tab.id}`"
          @click="activeTab = tab.id"
        >
          {{ tab.label }}
        </button>
      </div>
      <span class="compute-scope-badge">{{ workspaceId }}</span>
    </header>

    <p v-if="errorMessage" class="compute-alert" role="alert">{{ errorMessage }}</p>

    <!-- UniLab 固定修订代码格 -->
    <div v-if="activeTab === 'unilab'" class="compute-section" data-testid="unilab-pane">
      <div class="compute-status-row">
        <span>UniFlowEngine: {{ flowAvailable ? '已连接（受控执行）' : '未连接（只读预览，禁止本机终端旁路）' }}</span>
        <button type="button" @click="refreshLabHistory">按操作号对账</button>
      </div>
      <div class="compute-form-grid">
        <label>Project ID <input v-model="labCell.projectId" /></label>
        <label>Tensor ID <input v-model="labCell.tensorId" /></label>
        <label>Element ID <input v-model="labCell.elementId" /></label>
        <label>Pinned Revision <input v-model.number="labCell.revision" type="number" min="1" /></label>
      </div>
      <div class="compute-actions">
        <button type="button" @click="previewLabCell">仅预览（不执行）</button>
        <button type="button" :disabled="!flowAvailable" @click="submitLabCell">按固定修订提交 FlowEngine</button>
      </div>
      <ul class="compute-list">
        <li v-for="item in labHistory" :key="item.operationId">
          <code>{{ item.operationId }}</code> · rev {{ item.revision }} · <strong>{{ item.status }}</strong>
          <span v-if="item.receiptId"> · 回执 {{ item.receiptId }}</span>
          <span v-if="item.stdout"> · {{ item.stdout }}</span>
        </li>
      </ul>
    </div>

    <!-- UniTime 跨窗口单次结算计时器 -->
    <div v-if="activeTab === 'unitime'" class="compute-section" data-testid="unitime-pane">
      <div class="compute-status-row">
        <span>{{ timeSnapshot.connected ? '网关已同步' : '离线模式（保留本地历史）' }}</span>
        <span>今日累计: {{ formatDuration(timeSnapshot.stats.todayTotalSec) }}</span>
      </div>
      <div class="compute-actions">
        <button type="button" @click="startPomodoro">启动番茄钟</button>
        <button type="button" :disabled="!timeSnapshot.active" @click="settleCurrentSegment">单次结算当前时段</button>
        <button type="button" :disabled="!timeSnapshot.active" @click="stopCurrentTimer">停止并结算</button>
      </div>
      <ul class="compute-list">
        <li v-for="entry in timeSnapshot.entries" :key="entry.id">
          {{ entry.activityName ?? entry.activityId }} · {{ formatDuration(entry.durationSec) }} · 结算号 {{ entry.settlementId }}
        </li>
      </ul>
    </div>

    <!-- UniManager 任务与里程碑状态同步 -->
    <div v-if="activeTab === 'unimanager'" class="compute-section" data-testid="unimanager-pane">
      <div class="compute-status-row">
        <span>{{ managerSnapshot.connected ? '网关在线' : '网关离线（只读历史可查）' }}</span>
        <button type="button" @click="syncManager">同步状态</button>
      </div>
      <div class="compute-columns">
        <div>
          <h4>任务 ({{ managerSnapshot.tasks.length }})</h4>
          <ul class="compute-list">
            <li v-for="task in managerSnapshot.tasks" :key="task.id">
              <code>{{ task.identifier }}</code> {{ task.title }} [{{ task.stateName }} · v{{ task.version }}]
            </li>
          </ul>
        </div>
        <div>
          <h4>里程碑 ({{ managerSnapshot.milestones.length }})</h4>
          <ul class="compute-list">
            <li v-for="ms in managerSnapshot.milestones" :key="ms.id">
              {{ ms.name }} [{{ ms.status }} · v{{ ms.version }}]
            </li>
          </ul>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import type { ComputeModuleId } from './types'
import { createUniLabRuntime, type UniLabCellDescriptor, type UniLabHistoryRecord } from './unilab'
import { createUniTimeRuntime, formatDuration, type UniTimeOfflineSnapshot } from './unitime'
import { createUniManagerRuntime, type UniManagerOfflineSnapshot } from './unimanager'

const props = withDefaults(
  defineProps<{
    readonly initialModule?: ComputeModuleId
    readonly workspaceId?: string
  }>(),
  {
    initialModule: 'unilab',
    workspaceId: 'ws-local-default',
  },
)

const tabs: ReadonlyArray<{ readonly id: ComputeModuleId; readonly label: string }> = [
  { id: 'unilab', label: 'UniLab 计算单元' },
  { id: 'unitime', label: 'UniTime 计时结算' },
  { id: 'unimanager', label: 'UniManager 项目任务' },
]

const activeTab = ref<ComputeModuleId>(props.initialModule)
const errorMessage = ref('')

const labRuntime = createUniLabRuntime({ scope: { workspaceId: props.workspaceId } })
const timeRuntime = createUniTimeRuntime({ scope: { workspaceId: props.workspaceId } })
const managerRuntime = createUniManagerRuntime({ scope: { workspaceId: props.workspaceId } })

const labCell = reactive<UniLabCellDescriptor>({
  projectId: 'default-project',
  tensorId: 'book',
  elementId: 'cell-1',
  revision: 1,
  formatKind: 'code',
  language: 'javascript',
  sourcePreview: 'console.log("hello union")',
})

const labHistory = ref<readonly UniLabHistoryRecord[]>(labRuntime.listHistory())
const timeSnapshot = ref<UniTimeOfflineSnapshot>(timeRuntime.getSnapshot())
const managerSnapshot = ref<UniManagerOfflineSnapshot>(managerRuntime.getSnapshot())

const flowAvailable = computed(() => labRuntime.isFlowEngineAvailable())

function previewLabCell(): void {
  errorMessage.value = ''
  try {
    labRuntime.previewCell(labCell)
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  }
}

async function submitLabCell(): Promise<void> {
  errorMessage.value = ''
  try {
    await labRuntime.submitCell({ cell: labCell })
    labHistory.value = labRuntime.listHistory()
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  }
}

async function refreshLabHistory(): Promise<void> {
  errorMessage.value = ''
  try {
    await labRuntime.reopenAndReconcileAll()
    labHistory.value = labRuntime.listHistory()
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  }
}

async function startPomodoro(): Promise<void> {
  errorMessage.value = ''
  try {
    await timeRuntime.startTimer({ mode: 'plan', activityId: 'act-research', timetableId: 'classic-pomodoro' })
    timeSnapshot.value = timeRuntime.getSnapshot()
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  }
}

async function settleCurrentSegment(): Promise<void> {
  errorMessage.value = ''
  try {
    await timeRuntime.settleSegment({ action: 'nextSegment' })
    timeSnapshot.value = timeRuntime.getSnapshot()
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  }
}

async function stopCurrentTimer(): Promise<void> {
  errorMessage.value = ''
  try {
    await timeRuntime.stopAndSettle()
    timeSnapshot.value = timeRuntime.getSnapshot()
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  }
}

async function syncManager(): Promise<void> {
  errorMessage.value = ''
  try {
    managerSnapshot.value = await managerRuntime.syncState()
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  }
}

onBeforeUnmount(() => {
  labRuntime.dispose()
  timeRuntime.dispose()
  managerRuntime.dispose()
})
</script>
