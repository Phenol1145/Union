<template>
  <section class="agents-workbench-panel" data-testid="agents-workbench-panel" aria-label="身份与智能体工作台">
    <header class="agents-head">
      <div class="agents-tabs" role="tablist" aria-label="身份与智能体模块">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="activeTab === tab.id"
          class="agents-tab-btn"
          :class="{ active: activeTab === tab.id }"
          :data-testid="`agents-tab-${tab.id}`"
          :disabled="disabledModules?.includes(tab.id)"
          @click="activeTab = tab.id"
        >
          {{ tab.label }}
        </button>
      </div>
      <div class="agents-meta">
        <span class="scope-pill" data-testid="agents-startup-probes">
          钥匙串探测: {{ snapshot.startupCredentialProbes }}
        </span>
        <span class="scope-pill" :class="{ granted: Boolean(activeGrantId) }" data-testid="agents-grant-badge">
          {{ activeGrantId ? `已授权 (${snapshot.activeGrants.length})` : '未授权 (只读安全态)' }}
        </span>
      </div>
    </header>

    <div class="consent-bar">
      <button
        type="button"
        class="primary-btn"
        data-testid="agents-authorize-btn"
        @click="grantExplicitConsent"
      >
        显式授予合成会话权限
      </button>
      <button
        type="button"
        class="secondary-btn"
        data-testid="agents-revoke-btn"
        :disabled="!activeGrantId"
        @click="revokeConsent"
      >
        撤销授权 (拦截重放)
      </button>
      <span class="ws-note">工作区: {{ snapshot.workspaceId }} · 代际 #{{ snapshot.generation }}</span>
    </div>

    <div v-if="errorMessage" class="agents-alert" role="alert" data-testid="agents-error-banner">
      <strong>{{ errorCode || 'ERROR' }}</strong>
      <span>{{ errorMessage }}</span>
    </div>
    <p v-if="statusMessage" class="agents-status" data-testid="agents-status-msg">{{ statusMessage }}</p>

    <!-- UniIdentity -->
    <p v-if="disabledModules?.includes(activeTab)" role="alert">模块已禁用</p>
    <div v-else-if="activeTab === 'uniidentity'" class="agents-pane" data-testid="uniidentity-pane">
      <p class="boundary-note">
        安全边界：选择或组合身份仅生成提示词上下文，绝不自动授予工具或 Agent 执行权限。
      </p>
      <div class="item-list">
        <button
          v-for="ident in snapshot.modules.uniidentity.identities"
          :key="ident.id"
          type="button"
          class="item-row"
          :class="{ selected: ident.selected }"
          :data-testid="`identity-item-${ident.id}`"
          @click="selectIdentity(ident.id)"
        >
          <div>
            <strong>{{ ident.name }}</strong>
            <small> · {{ ident.enabledFragmentCount }}/{{ ident.fragmentCount }} 片段 · v{{ ident.revision }}</small>
          </div>
          <span class="tag">{{ ident.selected ? '当前身份' : '选择' }}</span>
        </button>
      </div>
      <div v-if="snapshot.modules.uniidentity.activeComposition" class="preview-box" data-testid="identity-composition-box">
        <div>
          <strong>已组合文件：</strong>{{ snapshot.modules.uniidentity.activeComposition.includedFiles.join(', ') }}
          · <strong>授权工具数：</strong>{{ snapshot.modules.uniidentity.activeComposition.grantedToolPermissions.length }}
        </div>
        <pre class="prompt-pre">{{ snapshot.modules.uniidentity.activeComposition.prompt }}</pre>
      </div>
    </div>

    <!-- UniSkills -->
    <div v-else-if="activeTab === 'uniskills'" class="agents-pane" data-testid="uniskills-pane">
      <p class="boundary-note">
        技能声明默认仅可浏览与排序；调用技能必须校验显式授权，未经授权触发 AUTHORIZATION_REQUIRED。
      </p>
      <label>技能输入 <input v-model="skillQuery" data-testid="skill-query" /></label>
      <div class="item-list">
        <div
          v-for="skill in snapshot.modules.uniskills.skills"
          :key="skill.id"
          class="item-row static"
          :data-testid="`skill-item-${skill.name}`"
        >
          <div>
            <strong>{{ skill.displayName }}</strong>
            <small> · {{ skill.category }} · v{{ skill.version }} · authorized={{ skill.executionAuthorized }}</small>
          </div>
          <button
            type="button"
            class="mini-btn"
            :data-testid="`invoke-skill-${skill.name}`"
            @click="runSkill(skill.name)"
          >
            受控调用
          </button>
        </div>
      </div>
    </div>

    <!-- UniAgents -->
    <div v-else-if="activeTab === 'uniagents'" class="agents-pane" data-testid="uniagents-pane">
      <p class="boundary-note">
        当前使用本地合成运行时。历史回执仅供核对，重开后需重新授权。
      </p>
      <div class="dispatch-row">
        <input
          v-model="taskObjective"
          type="text"
          aria-label="Agent 任务目标"
          data-testid="agents-objective-input"
          placeholder="输入任务目标…"
        />
        <button type="button" class="primary-btn" data-testid="agents-dispatch-btn" @click="dispatchAgentTask">
          派发受控任务
        </button>
      </div>
      <div class="stats-strip">
        <span>已注册类型: {{ snapshot.modules.uniagents.agentTypes.length }}</span>
        <span>任务回执: {{ receiptList.length }}</span>
        <span>总调用 Tokens: {{ snapshot.modules.uniagents.telemetry.totalTokens }}</span>
      </div>
      <ul class="receipt-list">
        <li v-for="rec in receiptList" :key="rec.taskId" class="receipt-item">
          <code>{{ rec.taskId }}</code> · {{ rec.agentTypeName }} · <strong>{{ rec.status }}</strong> — {{ 'summary' in rec ? rec.summary : '历史回执，仅保留状态' }}
        </li>
      </ul>
    </div>

    <!-- UniMCP -->
    <div v-else class="agents-pane" data-testid="unimcp-pane">
      <p class="boundary-note">
        工具命名空间与只读/写入权限独立校验；策略拦截或撤权后拒绝执行。
      </p>
      <div class="item-list">
        <div
          v-for="tool in snapshot.modules.unimcp.visibleTools"
          :key="tool.name"
          class="item-row static"
          :data-testid="`mcp-tool-${tool.name}`"
        >
          <div>
            <strong>{{ tool.name }}</strong>
            <small> · ns:{{ tool.namespace }} · {{ tool.access }} · {{ tool.allowedByPolicy ? '策略允许' : tool.denialCode }}</small>
          </div>
          <button
            type="button"
            class="mini-btn"
            :data-testid="`call-mcp-${tool.name}`"
            @click="callMcpTool(tool.name)"
          >
            调用工具
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { AgentsBatchError } from './security'
import {
  createAgentsWorkbenchBatchRuntime,
  type AgentsBatchUiSnapshot,
  type AgentsWorkbenchBatchRuntime,
} from './runtime'

export type AgentsModuleTabId = 'uniidentity' | 'uniskills' | 'uniagents' | 'unimcp'

const props = withDefaults(
  defineProps<{
    initialModule?: AgentsModuleTabId
    workspaceId?: string
    readonly disabledModules?: string[]
    runtime?: AgentsWorkbenchBatchRuntime
  }>(),
  {
    initialModule: 'uniidentity',
    workspaceId: 'ws-local-default',
  },
)

const tabs: ReadonlyArray<{ id: AgentsModuleTabId; label: string }> = [
  { id: 'uniidentity', label: 'UniIdentity 身份' },
  { id: 'uniskills', label: 'UniSkills 技能' },
  { id: 'uniagents', label: 'UniAgents 智能体' },
  { id: 'unimcp', label: 'UniMCP 工具策略' },
]

const ownsRuntime = !props.runtime
const batch = props.runtime ?? createAgentsWorkbenchBatchRuntime({ workspaceId: props.workspaceId })

const activeTab = ref<AgentsModuleTabId>(props.initialModule)
const snapshot = ref<AgentsBatchUiSnapshot>(batch.getUiSnapshot())
const activeGrantId = ref<string | null>(null)
const skillQuery = ref('UnionWorkbench')
// Persist audit metadata only. Historical receipts never restore a grant,
// user objective, output pointer or a credential-bearing runtime object.
type ReceiptInfo = { taskId: string; agentTypeName: string; status: string }
const receiptKey = `union:workbench:receipts:v1:${encodeURIComponent(props.workspaceId)}`
const previous = ref<ReceiptInfo[]>([])
try {
  const stored = JSON.parse(localStorage.getItem(receiptKey) ?? '[]')
  if (Array.isArray(stored)) previous.value = stored.filter(r => r && typeof r.taskId === 'string')
} catch { /* Unavailable site storage. */ }
const receiptList = computed(() => {
  const current = snapshot.value.modules.uniagents.receipts
  return [...current, ...previous.value.filter(row => !current.some(r => r.taskId === row.taskId))]
})
const taskObjective = ref('验证工作台 18 模块合成推理路径')
const statusMessage = ref('')
const errorCode = ref('')
const errorMessage = ref('')

watch(
  () => props.initialModule,
  next => {
    activeTab.value = next
  },
)

watch(
  () => props.workspaceId,
  nextWs => {
    if (nextWs && nextWs !== snapshot.value.workspaceId) {
      batch.switchWorkspace(nextWs)
      activeGrantId.value = null
      refreshSnapshot()
    }
  },
)

const selectedIdentityId = computed(
  () => snapshot.value.modules.uniidentity.selectedIdentityId ?? snapshot.value.modules.uniidentity.identities[0]?.id ?? 'synth-architect',
)

function refreshSnapshot() {
  snapshot.value = batch.getUiSnapshot()
}

function clearError() {
  errorCode.value = ''
  errorMessage.value = ''
}

function captureError(err: unknown) {
  if (err instanceof AgentsBatchError) {
    errorCode.value = err.code
    errorMessage.value = err.message
    return
  }
  errorCode.value = 'ERROR'
  errorMessage.value = err instanceof Error ? err.message : String(err)
}

function selectIdentity(identityId: string) {
  clearError()
  const sel = batch.uniidentity.selectIdentity(identityId)
  statusMessage.value = `已切换身份 ${sel.identity.name}（工具权限仍为 ${sel.grantedToolPermissions.length}）`
  refreshSnapshot()
}

function grantExplicitConsent() {
  clearError()
  try {
    const grant = batch.authorize({
      identityId: selectedIdentityId.value,
      explicitUserConsent: true,
      permissions: ['skill.invoke', 'agent.dispatch', 'mcp.read', 'mcp.execute'],
      allowedSkills: snapshot.value.modules.uniskills.skills.map(s => s.name),
      allowedNamespaces: ['vault', 'pointer', 'agents', 'dataset', 'search'],
      reason: '用户在独立工作台显式确认合成测试授权',
    })
    activeGrantId.value = grant.grantId
    statusMessage.value = `已授予会话权限 (${grant.grantId.slice(0, 12)}…)`
    refreshSnapshot()
  } catch (err) {
    captureError(err)
  }
}

function revokeConsent() {
  clearError()
  const revokedCount = batch.revokeSession('用户在独立工作台手动撤权')
  activeGrantId.value = null
  statusMessage.value = `已撤销 ${revokedCount} 项活跃授权，重放请求将被拒绝`
  refreshSnapshot()
}

async function runSkill(skillName: string) {
  clearError()
  try {
    const agent = batch.uniagents.instantiateScopedAgent({
      typeName: 'UnionAgent',
      overrides: { allowedSkills: [skillName] },
    })
    const receipt = await batch.uniskills.invokeSkill({
      skillIdOrName: skillName,
      args: { domain: skillQuery.value, query: skillQuery.value },
      agent,
      grantId: activeGrantId.value,
    })
    statusMessage.value = `本地合成技能 ${receipt.skillName} 执行完成。未发起外部请求。`
    refreshSnapshot()
  } catch (err) {
    captureError(err)
  }
}

async function dispatchAgentTask() {
  clearError()
  try {
    const receipt = await batch.uniagents.dispatchTask({
      worker: 'union',
      objective: taskObjective.value,
      grantId: activeGrantId.value,
    })
    refreshSnapshot()
    statusMessage.value = `已生成本地合成任务回执 ${receipt.taskId} (${receipt.status})`
    try {
      localStorage.setItem(receiptKey, JSON.stringify(receiptList.value.slice(0, 100).map(({ taskId, agentTypeName, status }) =>
        ({ taskId, agentTypeName, status }))))
    } catch {
      errorMessage.value = '任务已执行，但本地历史写入失败。请保留操作号。'
    }
  } catch (err) {
    captureError(err)
  }
}

async function callMcpTool(toolName: string) {
  clearError()
  try {
    const receipt = await batch.unimcp.authorizeAndCallTool({
      toolName,
      args: {},
      grantId: activeGrantId.value,
    })
    statusMessage.value = `MCP 工具 ${receipt.toolName} 调用成功 (${receipt.namespace})`
    refreshSnapshot()
  } catch (err) {
    captureError(err)
  }
}

onBeforeUnmount(() => {
  if (ownsRuntime) {
    void batch.dispose()
  }
})
</script>

<style scoped>
.agents-workbench-panel { display: flex; flex-direction: column; gap: 10px; padding: 12px; font-size: 12.5px; }
.agents-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.agents-tabs { display: flex; gap: 4px; flex-wrap: wrap; padding: 4px; border-radius: 8px; background: var(--color-bg-secondary, #f3f4f6); }
.agents-tab-btn { border: none; background: transparent; padding: 5px 9px; border-radius: 6px; font-size: 12px; cursor: pointer; color: var(--color-text-secondary, #4b5563); }
.agents-tab-btn.active { background: var(--color-bg, #ffffff); color: #2563eb; font-weight: 600; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08); }
.agents-meta { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.scope-pill { padding: 2px 8px; border-radius: 999px; font-size: 11px; background: #f3f4f6; color: #4b5563; }
.scope-pill.granted { background: #dcfce7; color: #166534; }
.consent-bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.ws-note { font-size: 11px; color: var(--color-text-secondary, #6b7280); }
.boundary-note { margin: 0; font-size: 11.5px; color: var(--color-text-secondary, #4b5563); }
.agents-alert { display: flex; gap: 8px; padding: 7px 10px; border-radius: 6px; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; }
.agents-status { margin: 0; font-size: 12px; color: #047857; }
.agents-pane { display: flex; flex-direction: column; gap: 8px; }
.item-list { display: flex; flex-direction: column; gap: 6px; }
.item-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 8px; border: 1px solid var(--color-border, #e5e7eb); border-radius: 6px; background: var(--color-bg, #ffffff); color: inherit; text-align: left; }
.item-row:not(.static) { cursor: pointer; }
.item-row.selected { border-color: #2563eb; background: rgba(37, 99, 235, 0.06); }
.tag { font-size: 11px; color: #2563eb; font-weight: 600; }
.preview-box { padding: 8px; border: 1px solid var(--color-border, #e5e7eb); border-radius: 6px; background: var(--color-bg-secondary, #f8fafc); display: flex; flex-direction: column; gap: 6px; }
.prompt-pre { margin: 0; white-space: pre-wrap; font-size: 11px; max-height: 140px; overflow-y: auto; }
.dispatch-row { display: flex; gap: 8px; }
.dispatch-row input { flex: 1; padding: 6px 8px; border: 1px solid var(--color-border, #d1d5db); border-radius: 6px; }
.stats-strip { display: flex; gap: 12px; font-size: 11.5px; color: var(--color-text-secondary, #4b5563); }
.receipt-list { margin: 0; padding-left: 16px; display: flex; flex-direction: column; gap: 4px; }
.primary-btn, .secondary-btn, .mini-btn { padding: 5px 10px; border-radius: 6px; font-size: 12px; cursor: pointer; }
.primary-btn { border: none; background: #2563eb; color: #ffffff; }
.secondary-btn { border: 1px solid var(--color-border, #d1d5db); background: var(--color-bg, #ffffff); color: var(--color-text, #1f2937); }
.secondary-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.mini-btn { border: 1px solid var(--color-border, #d1d5db); background: var(--color-bg-secondary, #f9fafb); color: inherit; }
</style>
