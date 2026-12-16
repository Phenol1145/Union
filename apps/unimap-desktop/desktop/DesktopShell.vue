<template>
  <div class="desktop-shell">
    <!-- 顶部紧凑 Union Workbench 状态条（不遮挡下方导图画布主体） -->
    <header class="workbench-bar" @keydown.stop>
      <div class="bar-left">
        <span class="brand-badge">Union Desktop</span>

        <button
          class="status-pill"
          :class="{ online: gatewayConnected, offline: !gatewayConnected }"
          :title="statusTooltip"
          @click="openSettingsModal"
        >
          <span class="status-dot"></span>
          <span v-if="gatewayConnected">
            已连接 · {{ activeVaultLabel }}
          </span>
          <span v-else>离线模式 (IndexedDB)</span>
        </button>

        <button
          class="bar-btn"
          title="配置 Gateway URL / Token 并一键重连"
          @click="openSettingsModal"
        >
          <Settings :size="13" />
          <span>Gateway</span>
        </button>

        <button
          class="bar-btn"
          :disabled="!gatewayConnected || syncingPointers"
          title="调用 vault.syncPointers 对齐 Vault 目录树与 Pointer Kernel"
          @click="handleSyncPointers"
        >
          <RefreshCw :size="13" :class="{ spinning: syncingPointers }" />
          <span>{{ syncingPointers ? '同步中...' : '同步指针' }}</span>
        </button>

        <span v-if="syncFeedback" class="sync-toast" :class="{ error: syncFeedbackError }">
          {{ syncFeedback }}
        </span>
      </div>

      <div class="bar-right">
        <div class="module-tabs">
          <button
            v-for="tab in MODULE_TABS"
            :key="tab.id"
            class="module-tab"
            :class="{ active: drawerOpen && activeTab === tab.id }"
            @click="selectModule(tab.id)"
          >
            <component :is="tab.icon" :size="13" />
            <span>{{ tab.label }}</span>
          </button>
        </div>

        <button
          class="bar-btn icon-only"
          :title="drawerOpen ? '收起工作台抽屉' : '展开工作台抽屉'"
          @click="drawerOpen = !drawerOpen"
        >
          <PanelRightClose v-if="drawerOpen" :size="14" />
          <PanelRightOpen v-else :size="14" />
        </button>
      </div>
    </header>

    <!-- 主内容区：左侧原版 Unimap 导图画布 + 右侧可收起多模块抽屉 -->
    <div class="desktop-body">
      <main class="canvas-host">
        <App />
      </main>

      <aside v-if="drawerOpen" class="workbench-drawer" @keydown.stop>
        <div class="drawer-header">
          <div class="drawer-title">
            <component :is="activeTabMeta.icon" :size="14" />
            <span>{{ activeTabMeta.fullTitle }}</span>
          </div>
          <div class="drawer-actions">
            <button
              v-if="gatewayConnected"
              class="drawer-icon-btn"
              title="刷新当前面板"
              @click="refreshActivePanel"
            >
              <RefreshCw :size="13" />
            </button>
            <button
              class="drawer-icon-btn"
              title="收起抽屉"
              @click="drawerOpen = false"
            >
              <X :size="14" />
            </button>
          </div>
        </div>

        <div class="drawer-content">
          <!-- 离线引导：优雅展示 uni server start -->
          <div v-if="!gatewayConnected" class="offline-guide">
            <div class="offline-badge">
              <PlugZap :size="20" />
            </div>
            <h3 class="offline-title">UniEngine Gateway 未连接</h3>
            <p class="offline-desc">
              当前画布运行在离线 IndexedDB 兜底模式。启动本地或远端 UniEngine Server 后，即可解锁
              Vault 直连存储以及 Pointer / Cards / Quote / Agents 多模块工作台。
            </p>

            <div class="cmd-card">
              <div class="cmd-label">
                <Terminal :size="12" />
                <span>在终端启动 UniEngine Gateway</span>
              </div>
              <div class="cmd-row">
                <code>uni server start</code>
                <button class="copy-cmd-btn" @click="copyStartCommand">
                  <Check v-if="copiedCmd" :size="12" />
                  <Copy v-else :size="12" />
                  <span>{{ copiedCmd ? '已复制' : '复制' }}</span>
                </button>
              </div>
            </div>

            <div v-if="gatewayLastError" class="offline-err">
              {{ gatewayLastError }}
            </div>

            <div class="offline-actions">
              <button class="primary-btn" :disabled="connecting" @click="quickReconnect">
                <RefreshCw :size="13" :class="{ spinning: connecting }" />
                <span>{{ connecting ? '探测中...' : '一键重连' }}</span>
              </button>
              <button class="secondary-btn" @click="openSettingsModal">
                <Settings :size="13" />
                <span>配置地址与 Token</span>
              </button>
            </div>
          </div>

          <!-- 在线多模块面板 -->
          <template v-else>
            <PointerExplorerPanel
              v-if="activeTab === 'pointer'"
              ref="pointerPanelRef"
              :focus-pointer-id="focusedPointerId"
            />
            <CardsOverviewPanel
              v-else-if="activeTab === 'cards'"
              ref="cardsPanelRef"
            />
            <QuoteLibraryPanel
              v-else-if="activeTab === 'quote'"
              ref="quotePanelRef"
              @inspect-pointer="jumpToPointer"
            />
            <AgentsMonitorPanel
              v-else-if="activeTab === 'agents'"
              ref="agentsPanelRef"
            />
          </template>
        </div>
      </aside>
    </div>

    <!-- Gateway 连接配置弹窗 -->
    <div v-if="settingsOpen" class="modal-backdrop" @click.self="settingsOpen = false" @keydown.stop>
      <div class="modal-card">
        <div class="modal-head">
          <div class="modal-title">
            <Plug :size="15" />
            <span>UniEngine Gateway 连接配置</span>
          </div>
          <button class="drawer-icon-btn" @click="settingsOpen = false">
            <X :size="15" />
          </button>
        </div>

        <div class="modal-body">
          <label class="field-label">
            <span>Gateway URL</span>
            <input
              v-model="formUrl"
              type="text"
              class="field-input"
              placeholder="http://127.0.0.1:47290"
              @keydown.enter.prevent="submitConnect"
            />
          </label>

          <label class="field-label">
            <span>Bearer Token（可选，服务端开启鉴权时必填）</span>
            <input
              v-model="formToken"
              type="password"
              class="field-input"
              placeholder="留空表示无鉴权"
              @keydown.enter.prevent="submitConnect"
            />
          </label>

          <div v-if="gatewayConnected && gatewayHealth" class="diag-box ok">
            <div><strong>状态：</strong>在线 ({{ gatewayHealth.service ?? 'uniengine-gateway' }} v{{ gatewayHealth.version ?? '0.1.0' }})</div>
            <div v-if="gatewayHealth.vaultName"><strong>活跃 Vault：</strong>{{ gatewayHealth.vaultName }}</div>
            <div v-if="gatewayHealth.vaultRoot" class="mono"><strong>路径：</strong>{{ gatewayHealth.vaultRoot }}</div>
            <div v-if="typeof gatewayHealth.methods === 'number'"><strong>已注册 RPC 方法：</strong>{{ gatewayHealth.methods }}</div>
          </div>

          <div v-if="authWarning" class="diag-box warn">
            {{ authWarning }}
          </div>

          <div v-if="!gatewayConnected && gatewayLastError" class="diag-box err">
            {{ gatewayLastError }}
          </div>

          <div class="query-hint">
            也支持通过 URL 参数免配置直连：<code>?gateway=http://127.0.0.1:47290&amp;token=...</code>
          </div>
        </div>

        <div class="modal-footer">
          <button
            v-if="gatewayConnected"
            class="danger-btn"
            @click="handleDisconnect"
          >
            断开切换离线
          </button>
          <div class="spacer"></div>
          <button class="secondary-btn" @click="settingsOpen = false">关闭</button>
          <button class="primary-btn" :disabled="connecting" @click="submitConnect">
            <RefreshCw :size="13" :class="{ spinning: connecting }" />
            <span>{{ connecting ? '连接中...' : '连接 / 重连' }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  BookOpen,
  Bot,
  Check,
  Copy,
  Layers,
  Network,
  PanelRightClose,
  PanelRightOpen,
  Plug,
  PlugZap,
  RefreshCw,
  Settings,
  Terminal,
  X,
} from 'lucide-vue-next'
import App from '@/App.vue'
import { resetVolBackend } from '@/services/db'
import {
  DEFAULT_GATEWAY_URL,
  GatewayRpcError,
  gatewayConnected,
  gatewayHealth,
  gatewayLastError,
  gatewayToken,
  gatewayUrl,
  gatewayVol,
} from '@/services/gatewayVol'
import PointerExplorerPanel from './panels/PointerExplorerPanel.vue'
import CardsOverviewPanel from './panels/CardsOverviewPanel.vue'
import QuoteLibraryPanel from './panels/QuoteLibraryPanel.vue'
import AgentsMonitorPanel from './panels/AgentsMonitorPanel.vue'

type ModuleTabId = 'pointer' | 'cards' | 'quote' | 'agents'

const MODULE_TABS: Array<{ id: ModuleTabId; label: string; fullTitle: string; icon: unknown }> = [
  { id: 'pointer', label: 'Pointer', fullTitle: 'Pointer Explorer (Cypher / SQL)', icon: Network },
  { id: 'cards', label: 'Cards', fullTitle: 'Unicards 复习概览', icon: Layers },
  { id: 'quote', label: 'Quote', fullTitle: 'Quote 文献与引用', icon: BookOpen },
  { id: 'agents', label: 'Agents', fullTitle: 'Agents 遥测与记忆', icon: Bot },
]

const drawerOpen = ref(false)
const activeTab = ref<ModuleTabId>('pointer')
const focusedPointerId = ref<string | null>(null)

const settingsOpen = ref(false)
const formUrl = ref(gatewayUrl.value || DEFAULT_GATEWAY_URL)
const formToken = ref(gatewayToken.value || '')
const connecting = ref(false)
const authWarning = ref<string | null>(null)

const syncingPointers = ref(false)
const syncFeedback = ref<string | null>(null)
const syncFeedbackError = ref(false)
const copiedCmd = ref(false)

const pointerPanelRef = ref<InstanceType<typeof PointerExplorerPanel> | null>(null)
const cardsPanelRef = ref<InstanceType<typeof CardsOverviewPanel> | null>(null)
const quotePanelRef = ref<InstanceType<typeof QuoteLibraryPanel> | null>(null)
const agentsPanelRef = ref<InstanceType<typeof AgentsMonitorPanel> | null>(null)

const activeTabMeta = computed(
  () => MODULE_TABS.find(t => t.id === activeTab.value) ?? MODULE_TABS[0],
)

const activeVaultLabel = computed(() => {
  const name = gatewayHealth.value?.vaultName
  if (name && name.trim()) return name.trim()
  const root = gatewayHealth.value?.vaultRoot
  if (root) {
    const seg = root.replace(/\\/g, '/').split('/').filter(Boolean).pop()
    if (seg) return seg
  }
  return 'Vault'
})

const statusTooltip = computed(() => {
  if (gatewayConnected.value) {
    const root = gatewayHealth.value?.vaultRoot ? `\nVault: ${gatewayHealth.value.vaultRoot}` : ''
    return `UniEngine Gateway 在线 (${gatewayUrl.value})${root}`
  }
  return `UniEngine Gateway 未连接 (${gatewayUrl.value})，点击配置`
})

function selectModule(tab: ModuleTabId) {
  if (drawerOpen.value && activeTab.value === tab) {
    drawerOpen.value = false
    return
  }
  activeTab.value = tab
  drawerOpen.value = true
}

function jumpToPointer(pointerId: string) {
  focusedPointerId.value = pointerId
  activeTab.value = 'pointer'
  drawerOpen.value = true
}

function openSettingsModal() {
  formUrl.value = gatewayUrl.value || DEFAULT_GATEWAY_URL
  formToken.value = gatewayToken.value || ''
  authWarning.value = null
  settingsOpen.value = true
}

function showSyncToast(msg: string, isError = false) {
  syncFeedback.value = msg
  syncFeedbackError.value = isError
  window.setTimeout(() => {
    if (syncFeedback.value === msg) {
      syncFeedback.value = null
    }
  }, 5000)
}

async function verifyRpcAuth(): Promise<void> {
  authWarning.value = null
  try {
    await gatewayVol.vaultInfo()
  } catch (err) {
    if (err instanceof GatewayRpcError && err.code === 'UNAUTHORIZED') {
      authWarning.value = '健康探测通过，但 RPC 鉴权失败（401 UNAUTHORIZED），请检查 Bearer Token。'
    }
  }
}

async function submitConnect() {
  connecting.value = true
  authWarning.value = null
  try {
    const ok = await gatewayVol.connect({
      url: formUrl.value.trim() || DEFAULT_GATEWAY_URL,
      token: formToken.value.trim(),
      persist: true,
    })
    resetVolBackend()
    if (ok) {
      await verifyRpcAuth()
      refreshActivePanel()
    }
  } finally {
    connecting.value = false
  }
}

async function quickReconnect() {
  connecting.value = true
  try {
    const ok = await gatewayVol.connect({
      url: gatewayUrl.value || DEFAULT_GATEWAY_URL,
      token: gatewayToken.value,
      persist: false,
    })
    resetVolBackend()
    if (ok) {
      await verifyRpcAuth()
      refreshActivePanel()
    }
  } finally {
    connecting.value = false
  }
}

function handleDisconnect() {
  gatewayVol.disconnect()
  resetVolBackend()
  authWarning.value = null
}

async function handleSyncPointers() {
  if (!gatewayConnected.value || syncingPointers.value) return
  syncingPointers.value = true
  try {
    const res = await gatewayVol.syncPointers()
    showSyncToast(`指针已同步：目录 ${res.dirsSynced} · 文件 ${res.filesSynced} · 新增 ${res.created}`)
    if (drawerOpen.value && activeTab.value === 'pointer') {
      pointerPanelRef.value?.refresh()
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    showSyncToast(`同步失败：${msg}`, true)
  } finally {
    syncingPointers.value = false
  }
}

function refreshActivePanel() {
  if (!drawerOpen.value || !gatewayConnected.value) return
  if (activeTab.value === 'pointer') pointerPanelRef.value?.refresh()
  else if (activeTab.value === 'cards') cardsPanelRef.value?.refresh()
  else if (activeTab.value === 'quote') quotePanelRef.value?.refresh()
  else if (activeTab.value === 'agents') agentsPanelRef.value?.refresh()
}

async function copyStartCommand() {
  try {
    await navigator.clipboard.writeText('uni server start')
    copiedCmd.value = true
    setTimeout(() => { copiedCmd.value = false }, 1800)
  } catch {
    // 剪贴板不可用时静默忽略
  }
}

onMounted(async () => {
  await gatewayVol.probe()
})
</script>

<style scoped>
.desktop-shell {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: var(--color-bg, #ffffff);
}

.workbench-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  height: 36px;
  padding: 0 12px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f8fafc);
  color: var(--color-text, #1f2937);
  font-size: 12px;
  z-index: 40;
}

.bar-left,
.bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.brand-badge {
  font-weight: 700;
  font-size: 12px;
  letter-spacing: 0.01em;
  color: #2563eb;
  white-space: nowrap;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #374151);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.status-pill.online {
  border-color: rgba(16, 185, 129, 0.45);
  background: rgba(16, 185, 129, 0.08);
  color: #047857;
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #9ca3af;
}

.status-pill.online .status-dot {
  background: #10b981;
  box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.25);
}

.status-pill.offline .status-dot {
  background: #f59e0b;
}

.bar-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 5px;
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #374151);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.bar-btn:hover:not(:disabled) {
  border-color: #2563eb;
  color: #2563eb;
}

.bar-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.bar-btn.icon-only {
  padding: 4px 6px;
}

.sync-toast {
  font-size: 11px;
  color: #059669;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 280px;
}

.sync-toast.error {
  color: #dc2626;
}

.module-tabs {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  background: var(--color-bg, #ffffff);
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 6px;
  padding: 2px;
}

.module-tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text-secondary, #4b5563);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.module-tab:hover {
  color: var(--color-text, #111827);
  background: var(--color-bg-secondary, #f3f4f6);
}

.module-tab.active {
  background: #2563eb;
  color: #ffffff;
}

.desktop-body {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.canvas-host {
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow: hidden;
}

.workbench-drawer {
  width: 440px;
  max-width: 46vw;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #1f2937);
  z-index: 35;
}

.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f9fafb);
}

.drawer-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
}

.drawer-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.drawer-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--color-text-secondary, #6b7280);
  padding: 4px;
  border-radius: 4px;
  cursor: pointer;
}

.drawer-icon-btn:hover {
  background: var(--color-border, #e5e7eb);
  color: var(--color-text, #111827);
}

.drawer-content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
}

.offline-guide {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  padding: 12px;
  border-radius: 8px;
  border: 1px dashed var(--color-border, #d1d5db);
  background: var(--color-bg-secondary, #f9fafb);
}

.offline-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  background: rgba(245, 158, 11, 0.14);
  color: #d97706;
}

.offline-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.offline-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--color-text-secondary, #4b5563);
}

.cmd-card {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 6px;
  background: var(--color-bg, #ffffff);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cmd-label {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.cmd-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cmd-row code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  font-weight: 600;
  color: #2563eb;
}

.copy-cmd-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 4px;
  background: var(--color-bg-secondary, #f9fafb);
  color: var(--color-text, #374151);
  font-size: 11px;
  cursor: pointer;
}

.offline-err {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border-radius: 6px;
  background: rgba(239, 68, 68, 0.08);
  color: #dc2626;
  font-size: 11px;
  word-break: break-word;
}

.offline-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

/* Modal */
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}

.modal-card {
  width: 100%;
  max-width: 460px;
  border-radius: 10px;
  border: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #111827);
  box-shadow: 0 18px 40px rgba(0, 0, 0, 0.22);
  overflow: hidden;
}

.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
}

.modal-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  font-size: 14px;
}

.modal-body {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.field-label {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
}

.field-input {
  padding: 7px 10px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 6px;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #111827);
  font-size: 13px;
}

.diag-box {
  padding: 8px 10px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.5;
  display: flex;
  flex-direction: column;
  gap: 2px;
  word-break: break-word;
}

.diag-box.ok {
  background: rgba(16, 185, 129, 0.1);
  border: 1px solid rgba(16, 185, 129, 0.3);
  color: #065f46;
}

.diag-box.warn {
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.35);
  color: #92400e;
}

.diag-box.err {
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.3);
  color: #b91c1c;
}

.query-hint {
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.query-hint code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.modal-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  border-top: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f9fafb);
}

.spacer {
  flex: 1;
}

.primary-btn,
.secondary-btn,
.danger-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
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

.primary-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.secondary-btn {
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #374151);
}

.danger-btn {
  border: 1px solid rgba(239, 68, 68, 0.35);
  background: rgba(239, 68, 68, 0.08);
  color: #dc2626;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.spinning {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
