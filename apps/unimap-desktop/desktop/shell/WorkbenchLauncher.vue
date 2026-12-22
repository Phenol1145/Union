<template>
  <section class="launcher-root" data-testid="workbench-launcher" aria-label="Union 工作台入口">
    <!-- 首次启动引导交接横幅 -->
    <div
      v-if="!firstLaunchDone"
      class="handoff-banner"
      data-testid="first-launch-handoff"
      role="region"
      aria-label="首次启动引导交接"
    >
      <div class="handoff-main">
        <div class="handoff-badge">
          <Sparkles :size="18" />
        </div>
        <div class="handoff-copy">
          <h2>欢迎使用 Union 独立工作台</h2>
          <p>
            本工作台延续 OneLook 独立桌面定位，无需 VS Code、开发服务器或 UniGateway 管理界面即可直接运行。
            您可以立即在本地离线工作区打开导图、表格或文献，或按需连接 UniGateway 解锁 Vault 与多模块协同。
          </p>
          <div class="handoff-meta">
            <span>当前工作区：<strong>{{ activeWorkspace?.name ?? '本地默认工作区' }}</strong></span>
            <span>·</span>
            <span>{{ gatewayConnected ? `UniGateway 在线 (${vaultLabel})` : '离线 IndexedDB 模式' }}</span>
          </div>
        </div>
      </div>
      <div class="handoff-actions">
        <button
          class="primary-btn"
          data-testid="handoff-complete-btn"
          @click="$emit('complete-first-launch')"
        >
          <Check :size="14" />
          <span>开始使用</span>
        </button>
        <button
          class="secondary-btn"
          data-testid="handoff-gateway-btn"
          @click="$emit('open-gateway-settings')"
        >
          <Plug :size="14" />
          <span>{{ gatewayConnected ? '查看 Gateway 状态' : '连接 UniGateway (可选)' }}</span>
        </button>
      </div>
    </div>

    <!-- 空状态 / 快速入口 -->
    <div class="launcher-hero">
      <div class="hero-header">
        <div>
          <h1>{{ activeWorkspace?.name ?? 'Union Workbench' }}</h1>
          <p class="hero-sub">
            {{ openTabsCount === 0
              ? '当前没有打开的文档（空状态）。您可以从下方直接新建、导入文件或打开本地样本，无需强制创建导图。'
              : `当前已有 ${openTabsCount} 个打开的文档标签；可随时从工作台首页新建或切换最近项目。` }}
          </p>
        </div>
        <div class="hero-status-chip" :data-empty-state="openTabsCount === 0 ? 'true' : 'false'">
          <span>{{ openTabsCount === 0 ? '空状态 · 就绪' : `已打开 ${openTabsCount} 项` }}</span>
        </div>
      </div>

      <div class="action-grid">
        <div class="action-group">
          <div class="group-title">直接新建或打开文件</div>
          <div class="btn-grid">
            <button class="entry-card" data-testid="new-mindmap-btn" @click="$emit('new-mindmap')">
              <Network :size="18" class="entry-icon mind" />
              <div class="entry-text">
                <strong>新建导图</strong>
                <span>思维导图 / 树形 / 鱼骨图</span>
              </div>
            </button>
            <button class="entry-card" data-testid="new-table-btn" @click="$emit('new-table')">
              <Table2 :size="18" class="entry-icon table" />
              <div class="entry-text">
                <strong>新建表格</strong>
                <span>结构化数据集（不建导图）</span>
              </div>
            </button>
            <button class="entry-card" data-testid="new-literature-btn" @click="$emit('new-literature')">
              <BookOpen :size="18" class="entry-icon lit" />
              <div class="entry-text">
                <strong>新建文献摘录</strong>
                <span>出处元数据与原文（不建导图）</span>
              </div>
            </button>
            <button class="entry-card" data-testid="import-file-btn" @click="$emit('import-file')">
              <FolderOpen :size="18" class="entry-icon file" />
              <div class="entry-text">
                <strong>打开本地文件</strong>
                <span>.um / .olook / .json / .md / .xmind</span>
              </div>
            </button>
          </div>
        </div>

        <div class="action-group">
          <div class="group-title">本地离线样本（直达体验）</div>
          <div class="btn-grid">
            <button class="entry-card sample" data-testid="sample-mindmap-btn" @click="$emit('open-sample', 'mindmap')">
              <Sparkles :size="18" class="entry-icon mind" />
              <div class="entry-text">
                <strong>打开导图样本</strong>
                <span>Union 独立工作台架构示例</span>
              </div>
            </button>
            <button class="entry-card sample" data-testid="sample-table-btn" @click="$emit('open-sample', 'table')">
              <Table2 :size="18" class="entry-icon table" />
              <div class="entry-text">
                <strong>打开表格样本</strong>
                <span>实验基准与指标对照表（直接进入表格）</span>
              </div>
            </button>
            <button class="entry-card sample" data-testid="sample-literature-btn" @click="$emit('open-sample', 'literature')">
              <BookOpen :size="18" class="entry-icon lit" />
              <div class="entry-text">
                <strong>打开文献样本</strong>
                <span>Attention Is All You Need 摘录（直接进入文献）</span>
              </div>
            </button>
            <button class="entry-card sample" data-testid="open-palette-from-home-btn" @click="$emit('open-palette')">
              <Command :size="18" class="entry-icon file" />
              <div class="entry-text">
                <strong>命令面板 (Ctrl/Cmd+K)</strong>
                <span>跳转模块、切换工作区与执行命令</span>
              </div>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 最近工作区与最近文档 -->
    <div class="recent-columns">
      <section class="panel-card" aria-label="最近工作区">
        <div class="panel-head">
          <h2>最近工作区 ({{ workspaces.length }})</h2>
          <button class="mini-link-btn" data-testid="launcher-new-workspace-btn" @click="$emit('open-workspace-modal')">
            <Plus :size="13" />
            <span>管理 / 新建</span>
          </button>
        </div>
        <div class="recent-list">
          <button
            v-for="ws in workspaces"
            :key="ws.id"
            class="recent-row"
            :class="{ active: ws.id === activeWorkspace?.id }"
            :data-testid="`workspace-item-${ws.id}`"
            @click="$emit('switch-workspace', ws.id)"
          >
            <FolderGit2 :size="15" />
            <div class="recent-info">
              <span class="recent-title">{{ ws.name }}</span>
              <span class="recent-meta">
                {{ ws.kind === 'gateway' ? 'UniGateway Vault' : '本地离线工作区' }}
                · {{ formatTime(ws.lastOpenedAt) }}
              </span>
            </div>
            <span v-if="ws.id === activeWorkspace?.id" class="active-tag">当前</span>
          </button>
        </div>
      </section>

      <section class="panel-card" aria-label="最近文档">
        <div class="panel-head">
          <h2>最近文档 ({{ recentDocs.length }})</h2>
          <span class="head-hint">跨导图 / 表格 / 文献</span>
        </div>
        <div v-if="recentDocs.length === 0" class="empty-recent" data-testid="recent-docs-empty">
          当前工作区暂无最近文档记录。点击上方「新建」或「打开样本」即可开始。
        </div>
        <div v-else class="recent-list" data-testid="recent-docs-list">
          <button
            v-for="doc in recentDocs"
            :key="doc.id"
            class="recent-row"
            :data-testid="`recent-doc-${doc.kind}-${doc.docId}`"
            @click="$emit('open-recent-doc', doc)"
          >
            <Network v-if="doc.kind === 'mindmap'" :size="15" class="entry-icon mind" />
            <Table2 v-else-if="doc.kind === 'table'" :size="15" class="entry-icon table" />
            <BookOpen v-else :size="15" class="entry-icon lit" />
            <div class="recent-info">
              <span class="recent-title">{{ doc.title }}</span>
              <span class="recent-meta">
                {{ kindLabel(doc.kind) }}
                <template v-if="doc.isSample"> · 本地样本</template>
                · {{ formatTime(doc.openedAt) }}
              </span>
            </div>
            <span class="kind-pill">{{ kindLabel(doc.kind) }}</span>
          </button>
        </div>
      </section>
    </div>

    <!-- OneLook 许可与署名说明 -->
    <footer class="attribution-card" data-testid="onelook-attribution-footer">
      <div class="attr-text">
        <strong>开源署名与许可：</strong>
        <span>Union Workbench 独立桌面入口延续并扩展自</span>
        <code>QingJ01/onelook</code>
        <span>(MIT License · QingJ 与 Unimap Contributors)，完整组件署名见</span>
        <code>THIRD_PARTY_NOTICES.md</code><span>。</span>
      </div>
      <button class="mini-link-btn" data-testid="open-notices-btn" @click="$emit('open-notices')">
        查看许可与署名详情
      </button>
    </footer>
  </section>
</template>

<script setup lang="ts">
import {
  BookOpen,
  Check,
  Command,
  FolderGit2,
  FolderOpen,
  Network,
  Plug,
  Plus,
  Sparkles,
  Table2,
} from 'lucide-vue-next'
import type { DocumentTabKind, RecentDocEntry, WorkspaceEntry } from './session'

defineProps<{
  firstLaunchDone: boolean
  activeWorkspace: WorkspaceEntry | null
  workspaces: WorkspaceEntry[]
  recentDocs: RecentDocEntry[]
  openTabsCount: number
  gatewayConnected: boolean
  vaultLabel: string
}>()

defineEmits<{
  'complete-first-launch': []
  'open-gateway-settings': []
  'new-mindmap': []
  'new-table': []
  'new-literature': []
  'import-file': []
  'open-sample': [kind: DocumentTabKind]
  'open-palette': []
  'open-workspace-modal': []
  'switch-workspace': [id: string]
  'open-recent-doc': [entry: RecentDocEntry]
  'open-notices': []
}>()

function kindLabel(kind: DocumentTabKind): string {
  if (kind === 'mindmap') return '导图'
  if (kind === 'table') return '表格'
  return '文献'
}

function formatTime(ts: number): string {
  if (!ts) return '刚刚'
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return new Date(ts).toLocaleDateString('zh-CN')
}
</script>

<style scoped>
.launcher-root {
  height: 100%;
  overflow-y: auto;
  padding: 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #1f2937);
}

.handoff-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  padding: 16px 18px;
  border-radius: 12px;
  border: 1px solid rgba(37, 99, 235, 0.28);
  background: linear-gradient(135deg, rgba(37, 99, 235, 0.08), rgba(16, 185, 129, 0.06));
}

.handoff-main {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  flex: 1;
  min-width: 260px;
}

.handoff-badge {
  width: 36px;
  height: 36px;
  border-radius: 9px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #2563eb;
  color: #ffffff;
  flex-shrink: 0;
}

.handoff-copy h2 {
  margin: 0 0 4px;
  font-size: 15px;
  font-weight: 600;
}

.handoff-copy p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--color-text-secondary, #4b5563);
}

.handoff-meta {
  margin-top: 6px;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--color-text-secondary, #4b5563);
}

.handoff-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.launcher-hero {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 12px;
  padding: 18px;
  background: var(--color-bg-secondary, #f9fafb);
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.hero-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.hero-header h1 {
  margin: 0 0 4px;
  font-size: 18px;
  font-weight: 700;
}

.hero-sub {
  margin: 0;
  font-size: 12.5px;
  color: var(--color-text-secondary, #6b7280);
}

.hero-status-chip {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg, #ffffff);
  font-size: 11px;
  font-weight: 500;
  color: var(--color-text-secondary, #4b5563);
}

.action-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 14px;
}

.action-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.group-title {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--color-text-secondary, #6b7280);
}

.btn-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 8px;
}

.entry-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #1f2937);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.1s ease;
}

.entry-card:hover,
.entry-card:focus-visible {
  border-color: var(--color-primary, #2563eb);
  outline: none;
}

.entry-card.sample {
  border-style: dashed;
}

.entry-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
}

.entry-text strong {
  font-size: 13px;
  font-weight: 600;
}

.entry-text span {
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.entry-icon {
  flex-shrink: 0;
}

.entry-icon.mind { color: #2563eb; }
.entry-icon.table { color: #059669; }
.entry-icon.lit { color: #d97706; }
.entry-icon.file { color: #7c3aed; }

.recent-columns {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: 14px;
}

.panel-card {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 10px;
  padding: 14px;
  background: var(--color-bg, #ffffff);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.panel-head h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.head-hint {
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.recent-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.recent-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f9fafb);
  color: var(--color-text, #1f2937);
  text-align: left;
  cursor: pointer;
}

.recent-row:hover,
.recent-row:focus-visible {
  border-color: var(--color-primary, #2563eb);
  outline: none;
}

.recent-row.active {
  border-color: rgba(37, 99, 235, 0.45);
  background: rgba(37, 99, 235, 0.06);
}

.recent-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.recent-title {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-meta {
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.active-tag,
.kind-pill {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 500;
  background: rgba(37, 99, 235, 0.12);
  color: #2563eb;
  flex-shrink: 0;
}

.empty-recent {
  padding: 16px 12px;
  border: 1px dashed var(--color-border, #d1d5db);
  border-radius: 8px;
  font-size: 12px;
  color: var(--color-text-secondary, #6b7280);
  text-align: center;
}

.attribution-card {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f9fafb);
  font-size: 11.5px;
  color: var(--color-text-secondary, #4b5563);
}

.attr-text code {
  margin: 0 3px;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--color-bg, #ffffff);
  border: 1px solid var(--color-border, #e5e7eb);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.primary-btn,
.secondary-btn,
.mini-link-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.primary-btn {
  border: none;
  padding: 7px 13px;
  background: #2563eb;
  color: #ffffff;
}

.secondary-btn {
  border: 1px solid var(--color-border, #d1d5db);
  padding: 7px 13px;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #1f2937);
}

.mini-link-btn {
  border: 1px solid var(--color-border, #d1d5db);
  padding: 4px 9px;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #374151);
  font-size: 11px;
}

.mini-link-btn:hover {
  border-color: var(--color-primary, #2563eb);
  color: var(--color-primary, #2563eb);
}
</style>
