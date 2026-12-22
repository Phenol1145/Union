<template>
  <section class="all-modules-stage" :data-module-id="moduleId" data-testid="all-modules-workbench">
    <header class="module-stage-header">
      <div class="module-stage-meta">
        <div class="module-stage-title-row">
          <strong data-testid="active-module-title">{{ activeDescriptor?.label ?? moduleId }}</strong>
          <code data-testid="active-module-ext">{{ activeDescriptor?.extensionId ?? `union.${moduleId}` }}</code>
          <span class="state-pill ready" data-testid="active-module-state">
            {{ runtimeStats ? `适配器 ${runtimeStats.state}` : '适配器就绪' }}
          </span>
        </div>
        <p class="module-stage-desc">{{ activeDescriptor?.summary }}</p>
      </div>

      <div class="module-stage-actions">
        <button
          v-if="activeDescriptor?.documentKind"
          type="button"
          class="secondary-btn"
          :data-testid="`open-native-doc-${activeDescriptor.documentKind}`"
          @click="$emit('open-document-stage', activeDescriptor.documentKind)"
        >
          打开原生文档编辑器
        </button>
        <button
          v-if="activeDescriptor?.registryPanelId"
          type="button"
          class="secondary-btn"
          :data-testid="`open-drawer-panel-${activeDescriptor.registryPanelId}`"
          @click="$emit('open-drawer-panel', activeDescriptor.registryPanelId)"
        >
          打开辅助面板 ({{ activeDescriptor.registryPanelId }})
        </button>
        <button
          type="button"
          class="secondary-btn"
          data-testid="toggle-coedit-guard-btn"
          @click="coeditGuardOpen = !coeditGuardOpen"
        >
          协同冲突防护 {{ coeditConflict ? '(!)' : '' }}
        </button>
      </div>
    </header>

    <!-- VS Code 协同编辑修订冲突检测与草稿恢复栏 -->
    <section v-show="coeditGuardOpen" class="coedit-guard-card" data-testid="coedit-conflict-guard">
      <CoeditFile :key="workspaceId" />
      <div class="coedit-head">
        <div>
          <strong>冲突演示（仅使用示例数据）</strong>
          <span class="coedit-meta">
            当前基线 v{{ localLoadedRevision }} · 共享修订 v{{ sharedRevision }} · 文档 {{ coeditDocId }}
          </span>
        </div>
        <div class="coedit-actions">
          <button
            type="button"
            class="mini-btn"
            data-testid="coedit-simulate-vscode-btn"
            @click="simulateVscodeExternalEdit"
          >
            模拟 VS Code 写入新修订
          </button>
          <button
            type="button"
            class="primary-btn"
            data-testid="coedit-save-workbench-btn"
            @click="() => attemptWorkbenchSave()"
          >
            模拟工作台保存
          </button>
        </div>
      </div>

      <p v-if="coeditStatus" class="coedit-status" data-testid="coedit-status-msg">{{ coeditStatus }}</p>

      <div v-if="coeditConflict" class="coedit-conflict-box" role="alert" data-testid="coedit-conflict-alert">
        <div class="conflict-copy">
          <strong>REVISION_CONFLICT · 已阻止静默覆盖并保留草稿 ({{ coeditConflict.draftId }})</strong>
          <p>
            工作台基线修订 v{{ coeditConflict.baseRevision }}，VS Code 已提交修订 v{{ coeditConflict.currentRevision }}。
            草稿内容「{{ coeditConflictDraftText }}」已安全保留，远端版本内容「{{ sharedDocContent }}」未被覆盖。
          </p>
        </div>
        <div class="coedit-actions">
          <button
            type="button"
            class="secondary-btn"
            data-testid="coedit-reload-latest-btn"
            @click="resolveByReloadLatest"
          >
            载入最新修订并丢弃草稿
          </button>
          <button
            type="button"
            class="primary-btn"
            data-testid="coedit-overwrite-btn"
            @click="resolveByExplicitOverwrite"
          >
            示例覆盖至 v{{ coeditConflict.currentRevision + 1 }}
          </button>
        </div>
      </div>
    </section>

    <!-- 18 模块快速切换条 -->
    <div class="batch-module-bar" role="navigation" aria-label="工作台 18 模块直达">
      <button
        v-for="mod in UNION_MODULES_CATALOG"
        :key="mod.id"
        type="button"
        class="chip-btn"
        :class="{ active: mod.id === moduleId }"
        :disabled="disabledModules.includes(mod.id)"
        :data-testid="`workbench-chip-${mod.id}`"
        @click="$emit('select-module', mod.id)"
      >
        {{ mod.shortLabel }} · {{ mod.id }}
      </button>
    </div>

    <!-- 动态懒加载 5 批 Wave 3 模块面板 -->
    <div class="module-stage-body" :data-testid="`module-workspace-${moduleId}`">
      <DataWorkflowPanel
        v-if="activeBatch === 'data'"
        :key="`data-${moduleId}`"
        :controller="ensureDataController()"
        :initial-module="asDataModule(moduleId)"
      />
      <UniKeysPanel v-else-if="moduleId === 'unikeys'" :service="ensureKeysService()" />
      <UniOfficePanel v-else-if="moduleId === 'unioffice'" :service="ensureOfficeService()" />
      <UniDesignPanel v-else-if="moduleId === 'unidesign'" :service="ensureDesignService()" />
      <UniChemPanel v-else-if="moduleId === 'unichem'" :service="ensureChemService()" />
      <ResearchWorkbenchPanel
        v-else-if="activeBatch === 'research'"
        :batch="ensureResearchBatch()"
        :disabled-modules="disabledModules"
      />
      <ComputeWorkbenchPanel
        v-else-if="activeBatch === 'compute'"
        :key="`compute-${workspaceId}-${gatewayUrl}-${gatewaySessionState}-${moduleId}`"
        :initial-module="asComputeModule(moduleId)"
        :disabled-modules="disabledModules"
        :workspace-id="workspaceId"
      />
      <AgentsWorkbenchPanel
        v-else
        :initial-module="asAgentsModule(moduleId)"
        :disabled-modules="disabledModules"
        :workspace-id="workspaceId"
        :runtime="ensureAgentsBatch()"
      />
    </div>
  </section>
</template>

<script setup lang="ts">
import CoeditFile from './CoeditFile.vue'
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import { gatewayConnected, gatewayBusinessSession, gatewayUrl, gatewaySessionState, gatewayVol } from '@/services/gatewayVol'
import { CrossWindowRevisionCoordinator, RevisionConflictError } from '@/services/offlineMigration'
import type { MindMapDocument } from '@/types'
import type { SubpluginLoadStats } from '../adapters/types'
import type { PanelId } from '../panels/registry'
import type { DataBatchModuleId } from '../modules/data/types'
import { createDataBatchWorkbenchState, type DataBatchWorkbenchController } from '../modules/data/state'
import { UniChemWorkbenchService } from '../modules/editors/unichem'
import { UniDesignWorkbenchService } from '../modules/editors/unidesign'
import { UniKeysWorkbenchService } from '../modules/editors/unikeys'
import { UniOfficeWorkbenchService } from '../modules/editors/unioffice'
import { createResearchWorkbenchBatch, type ResearchWorkbenchBatch } from '../modules/research/runtime'
import type { ComputeModuleId } from '../modules/compute/types'
import { createAgentsWorkbenchBatchRuntime, type AgentsWorkbenchBatchRuntime } from '../modules/agents/runtime'
import type { AgentsModuleTabId } from '../modules/agents/AgentsWorkbenchPanel.vue'
import { UNION_MODULES_CATALOG, findModuleDescriptor } from './modules'

const DataWorkflowPanel = defineAsyncComponent(() => import('../modules/data/DataWorkflowPanel.vue'))
const UniKeysPanel = defineAsyncComponent(() => import('../modules/editors/UniKeysPanel.vue'))
const UniOfficePanel = defineAsyncComponent(() => import('../modules/editors/UniOfficePanel.vue'))
const UniDesignPanel = defineAsyncComponent(() => import('../modules/editors/UniDesignPanel.vue'))
const UniChemPanel = defineAsyncComponent(() => import('../modules/editors/UniChemPanel.vue'))
const ResearchWorkbenchPanel = defineAsyncComponent(() => import('../modules/research/ResearchWorkbenchPanel.vue'))
const ComputeWorkbenchPanel = defineAsyncComponent(() => import('../modules/compute/ComputeWorkbenchPanel.vue'))
const AgentsWorkbenchPanel = defineAsyncComponent(() => import('../modules/agents/AgentsWorkbenchPanel.vue'))

const props = defineProps<{
  moduleId: string
  workspaceId: string
  disabledModules: string[]
  runtimeStats?: SubpluginLoadStats | null
}>()

const emit = defineEmits<{
  'select-module': [moduleId: string]
  'open-document-stage': [kind: 'mindmap' | 'table' | 'literature']
  'open-drawer-panel': [panelId: PanelId]
  'task-event': [title: string, status: 'completed' | 'failed', detail?: string]
}>()

const activeDescriptor = computed(() => findModuleDescriptor(props.moduleId))
const activeBatch = computed(() => activeDescriptor.value?.batch ?? 'data')

// Lazy per-batch singletons (instantiated only when user visits that batch)
let dataController: DataBatchWorkbenchController | null = null
let keysService: UniKeysWorkbenchService | null = null
let officeService: UniOfficeWorkbenchService | null = null
let designService: UniDesignWorkbenchService | null = null
let chemService: UniChemWorkbenchService | null = null
let researchBatch: ResearchWorkbenchBatch | null = null
let agentsBatch: AgentsWorkbenchBatchRuntime | null = null

function ensureDataController(): DataBatchWorkbenchController {
  if (!dataController) dataController = createDataBatchWorkbenchState({
    workspaceId: props.workspaceId,
    connection: gatewayBusinessSession,
    disconnect: () => gatewayVol.disconnect(),
    isDisabled: id => props.disabledModules.includes(id),
  })
  return dataController
}
watch([gatewayConnected, gatewaySessionState, gatewayUrl], () => dataController?.refreshSessionSnapshot())
function ensureKeysService(): UniKeysWorkbenchService {
  if (!keysService) keysService = new UniKeysWorkbenchService()
  return keysService
}
function ensureOfficeService(): UniOfficeWorkbenchService {
  if (!officeService) officeService = new UniOfficeWorkbenchService({ workspaceId: props.workspaceId })
  return officeService
}
function ensureDesignService(): UniDesignWorkbenchService {
  if (!designService) designService = new UniDesignWorkbenchService({ workspaceId: props.workspaceId })
  return designService
}
function ensureChemService(): UniChemWorkbenchService {
  if (!chemService) chemService = new UniChemWorkbenchService()
  return chemService
}
function ensureResearchBatch(): ResearchWorkbenchBatch {
  if (!researchBatch) researchBatch = createResearchWorkbenchBatch({
    workspaceId: props.workspaceId,
    seedSynthetic: true,
    businessSession: gatewayBusinessSession,
    flowTransport: async request => {
      if (request.signal.aborted || request.workspaceId !== gatewayBusinessSession.getScope().workspaceId) {
        throw new Error('检索已取消或工作区已切换')
      }
      const result = await gatewayVol.rpc<{
        provider: string
        results: { title: string; url: string; snippet: string }[]
      }>('search', 'query', { q: request.query, limit: request.limit })
      if (!Array.isArray(result?.results)) throw new Error('检索服务未返回有效结果')
      return { provider: result.provider, hits: result.results }
    },
  })
  return researchBatch
}
function ensureAgentsBatch(): AgentsWorkbenchBatchRuntime {
  if (!agentsBatch) agentsBatch = createAgentsWorkbenchBatchRuntime({ workspaceId: props.workspaceId })
  return agentsBatch
}

function asDataModule(id: string): DataBatchModuleId {
  if (id === 'unidata' || id === 'unimap' || id === 'unidit') return id
  return 'unistorage'
}
function asComputeModule(id: string): ComputeModuleId {
  if (id === 'unitime' || id === 'unimanager') return id
  return 'unilab'
}
function asAgentsModule(id: string): AgentsModuleTabId {
  if (id === 'uniskills' || id === 'uniagents' || id === 'unimcp') return id
  return 'uniidentity'
}

// ---------- VS Code Co-Editing Conflict Guard ----------
const coeditGuardOpen = ref(false)
const coeditDocId = 'shared-coedit-doc-1'
const coeditScope = computed(() => ({ instanceKey: 'local-offline', workspaceId: props.workspaceId }))

function makeSharedDoc(text: string, updatedAt = Date.now()): MindMapDocument {
  return {
    id: coeditDocId,
    name: '协同共享文档',
    type: 'mindmap',
    root: {
      id: 'root-shared',
      text,
      isExpanded: true,
      children: [],
    },
    layout: 'mind',
    theme: 'light',
    version: '1.0.0',
    createdAt: 1000,
    updatedAt,
  }
}

const workbenchCoord = new CrossWindowRevisionCoordinator({ windowId: 'standalone-workbench' })
const vscodeCoord = new CrossWindowRevisionCoordinator({ windowId: 'vscode-union-host' })
const sharedStoreDoc = ref<MindMapDocument>(makeSharedDoc('初始基线 v1', 1000))
const localLoadedRevision = ref(1)
const sharedRevision = ref(1)
const coeditStatus = ref('')
const coeditConflict = ref<{
  draftId: string
  baseRevision: number
  currentRevision: number
} | null>(null)
const coeditConflictDraftText = ref('')
const sharedDocContent = computed(() => sharedStoreDoc.value.root.text)

function syncCoeditBaseline() {
  const entry = workbenchCoord.recordLoad(sharedStoreDoc.value, coeditScope.value)
  vscodeCoord.recordLoad(sharedStoreDoc.value, coeditScope.value)
  localLoadedRevision.value = entry.revision
  sharedRevision.value = entry.revision
}
syncCoeditBaseline()

watch(
  () => props.workspaceId,
  nextWorkspaceId => {
    researchBatch?.switchWorkspace(nextWorkspaceId)
    dataController?.refreshSessionSnapshot()
    coeditConflict.value = null
    coeditStatus.value = ''
    syncCoeditBaseline()
  },
)

async function simulateVscodeExternalEdit() {
  const nextDoc = makeSharedDoc(`VS Code 外部编辑 v${sharedRevision.value + 1}`)
  const saved = await vscodeCoord.saveWithConflictCheck(
    nextDoc,
    async d => {
      sharedStoreDoc.value = d as MindMapDocument
      return d
    },
    { scope: coeditScope.value, readRemoteDoc: async () => sharedStoreDoc.value },
  )
  sharedRevision.value = saved.revision
  coeditStatus.value = `VS Code 宿主已提交共享修订 v${saved.revision}`
}

async function attemptWorkbenchSave(overwriteRevision?: number) {
  const explicitRev = typeof overwriteRevision === 'number' ? overwriteRevision : undefined
  const draftDoc = makeSharedDoc('工作台本地未提交修改')
  try {
    const res = await workbenchCoord.saveWithConflictCheck(
      draftDoc,
      async d => {
        sharedStoreDoc.value = d as MindMapDocument
        return d
      },
      {
        scope: coeditScope.value,
        overwriteRevision: explicitRev,
        readRemoteDoc: async () => sharedStoreDoc.value,
      },
    )
    localLoadedRevision.value = res.revision
    sharedRevision.value = res.revision
    coeditConflict.value = null
    coeditConflictDraftText.value = ''
    coeditStatus.value = `保存成功，当前修订 v${res.revision}（草稿已清理）`
    emit('task-event', '协同文档保存', 'completed', `v${res.revision}`)
  } catch (err) {
    if (err instanceof RevisionConflictError) {
      coeditConflict.value = {
        draftId: err.draftId,
        baseRevision: err.baseRevision,
        currentRevision: err.currentRevision,
      }
      const preserved = err.preservedDraft.draftDocument as MindMapDocument
      coeditConflictDraftText.value = preserved.root.text
      coeditStatus.value = `检测到协同修订冲突 (${err.code})，草稿已保留`
      emit('task-event', '协同修订冲突拦截', 'failed', err.code)
      return
    }
    coeditStatus.value = err instanceof Error ? err.message : String(err)
  }
}

function resolveByReloadLatest() {
  const entry = workbenchCoord.recordLoad(sharedStoreDoc.value, coeditScope.value)
  workbenchCoord.discardDraft(coeditDocId, coeditScope.value)
  localLoadedRevision.value = entry.revision
  sharedRevision.value = entry.revision
  coeditConflict.value = null
  coeditConflictDraftText.value = ''
  coeditStatus.value = `已载入 VS Code 最新修订 v${entry.revision}（${sharedStoreDoc.value.root.text}）并清理草稿`
  emit('task-event', '协同冲突：载入最新修订', 'completed', `v${entry.revision}`)
}

async function resolveByExplicitOverwrite() {
  if (!coeditConflict.value) return
  await attemptWorkbenchSave(coeditConflict.value.currentRevision)
}

onBeforeUnmount(() => {
  workbenchCoord.dispose()
  vscodeCoord.dispose()
  keysService?.dispose()
  researchBatch?.dispose()
  if (agentsBatch) void agentsBatch.dispose()
})
</script>

<style scoped>
.all-modules-stage {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #1f2937);
}
.module-stage-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f8fafc);
  flex-wrap: wrap;
}
.module-stage-meta { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.module-stage-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.module-stage-desc { margin: 0; font-size: 11.5px; color: var(--color-text-secondary, #6b7280); }
.state-pill.ready { padding: 2px 8px; border-radius: 999px; font-size: 11px; background: rgba(16, 185, 129, 0.14); color: #047857; font-weight: 600; }
.module-stage-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.coedit-guard-card {
  max-height: 58%;
  overflow: auto;
  margin: 8px 14px 0;
  padding: 10px 12px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 8px;
  background: var(--color-bg-secondary, #f8fafc);
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
}
.coedit-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.coedit-meta { margin-left: 8px; font-size: 11px; color: var(--color-text-secondary, #6b7280); }
.coedit-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.coedit-status { margin: 0; font-size: 11.5px; color: #1d4ed8; }
.coedit-conflict-box {
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid #f59e0b;
  background: rgba(245, 158, 11, 0.12);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.conflict-copy p { margin: 4px 0 0; font-size: 11.5px; }
.batch-module-bar {
  display: flex;
  gap: 5px;
  padding: 6px 14px;
  overflow-x: auto;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  flex-shrink: 0;
}
.chip-btn {
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg, #ffffff);
  color: var(--color-text-secondary, #4b5563);
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
}
.chip-btn.active {
  border-color: #2563eb;
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
  font-weight: 600;
}
.module-stage-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px;
}
.primary-btn, .secondary-btn, .mini-btn {
  padding: 5px 10px;
  border-radius: 6px;
  font-size: 12px;
  cursor: pointer;
}
.primary-btn { border: none; background: #2563eb; color: #ffffff; }
.secondary-btn { border: 1px solid var(--color-border, #d1d5db); background: var(--color-bg, #ffffff); color: var(--color-text, #1f2937); }
.mini-btn { border: 1px solid var(--color-border, #d1d5db); background: var(--color-bg, #ffffff); color: inherit; }
</style>
