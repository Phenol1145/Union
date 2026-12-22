<template>
  <div class="desktop-shell" :data-theme="session.theme">
    <div v-for="draft in workbenchDrafts" :key="draft.key" role="alert" class="draft-banner" data-testid="native-save-error">
      <span>{{ draft.message }}</span>
      <button @click="downloadDraft(draft.data)">下载草稿</button>
      <button @click="discardDraft(draft.key)">丢弃草稿</button>
    </div>
    <!-- 顶部 Union Workbench 命令与状态栏 -->
    <header class="workbench-bar" @keydown.stop>
      <div class="bar-left">
        <button
          class="bar-btn icon-only"
          data-testid="toggle-nav-btn"
          :title="session.navCollapsed ? '展开模块导航 (Ctrl/Cmd+B)' : '收起模块导航 (Ctrl/Cmd+B)'"
          @click="toggleNavCollapsed"
        >
          <PanelLeftOpen v-if="session.navCollapsed" :size="14" />
          <PanelLeftClose v-else :size="14" />
        </button>

        <span class="brand-badge">Union Workbench</span>

        <!-- 工作区切换器 -->
        <button
          class="bar-btn workspace-btn"
          data-testid="workspace-switcher-btn"
          title="切换或管理工作区"
          @click="workspaceModalOpen = true"
        >
          <FolderGit2 :size="13" />
          <span class="ws-name">{{ activeWorkspace?.name ?? '本地默认工作区' }}</span>
          <ChevronDown :size="12" />
        </button>

        <!-- 命令栏入口 -->
        <button
          class="command-trigger"
          data-testid="command-bar-btn"
          title="打开工作台命令面板 (Ctrl/Cmd+K)"
          @click="commandPaletteOpen = true"
        >
          <Search :size="12" />
          <span>搜索命令、模块或样本…</span>
          <kbd>⌘K</kbd>
        </button>
      </div>

      <div class="bar-right">
        <button
          class="status-pill"
          data-testid="gateway-status-pill"
          :class="{ online: gatewayConnected, offline: !gatewayConnected }"
          :title="statusTooltip"
          @click="openSettingsModal"
        >
          <span class="status-dot"></span>
          <span v-if="gatewayConnected">已连接 · {{ activeVaultLabel }}</span>
          <span v-else>离线模式 (IndexedDB)</span>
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

        <button
          class="bar-btn"
          data-testid="module-catalog-btn"
          title="模块状态与缺失检查"
          @click="moduleManagerOpen = true"
        >
          <Blocks :size="13" />
          <span>模块 ({{ readyModuleCount }}/{{ UNION_MODULES_CATALOG.length }})</span>
        </button>

        <button
          class="bar-btn icon-only"
          data-testid="about-notices-btn"
          title="OneLook 开源署名与许可"
          @click="noticesOpen = true"
        >
          <Scale :size="13" />
        </button>

        <button
          class="bar-btn icon-only"
          data-testid="toggle-right-drawer-btn"
          :title="session.rightDrawerOpen ? '收起右侧辅助面板' : '展开右侧辅助面板'"
          @click="session.rightDrawerOpen = !session.rightDrawerOpen"
        >
          <PanelRightClose v-if="session.rightDrawerOpen" :size="14" />
          <PanelRightOpen v-else :size="14" />
        </button>

        <span v-if="syncFeedback" class="sync-toast" :class="{ error: syncFeedbackError }">
          {{ syncFeedback }}
        </span>
      </div>
    </header>

    <!-- 多类型文档标签栏 -->
    <div class="workbench-tabs-bar" data-testid="workbench-tab-bar">
      <button
        class="home-tab-btn"
        :class="{ active: activeWorkspaceState.activeNavId === 'home' && !activeTab && !activeMissingPrompt }"
        data-testid="tab-home-btn"
        title="工作台首页 (Alt+H)"
        @click="goHome"
      >
        <Home :size="13" />
        <span>入口</span>
      </button>

      <div class="tabs-scroll" role="tablist" aria-label="已打开文档标签">
        <div
          v-for="(tab, idx) in activeWorkspaceState.openTabs"
          :key="tab.id"
          class="doc-tab"
          :class="{ active: activeTab?.id === tab.id && isDocumentStage }"
          role="tab"
          :aria-selected="activeTab?.id === tab.id && isDocumentStage"
          :tabindex="activeTab?.id === tab.id ? 0 : -1"
          :data-testid="`doc-tab-${tab.kind}-${tab.docId}`"
          @click="selectDocumentTab(tab.id)"
          @keydown="handleTabKeydown($event, idx, tab.id)"
        >
          <Network v-if="tab.kind === 'mindmap'" :size="12" class="tab-icon mind" />
          <Table2 v-else-if="tab.kind === 'table'" :size="12" class="tab-icon table" />
          <BookOpen v-else :size="12" class="tab-icon lit" />
          <span class="doc-tab-title">{{ tab.title }}</span>
          <span class="doc-tab-kind">{{ tabKindLabel(tab.kind) }}</span>
          <button
            class="doc-tab-close"
            :aria-label="`关闭 ${tab.title}`"
            :data-testid="`close-tab-${tab.kind}-${tab.docId}`"
            @click.stop="handleCloseTab(tab.id)"
          >
            <X :size="11" />
          </button>
        </div>
      </div>

      <div class="new-tab-wrap">
        <button
          class="bar-btn"
          data-testid="new-tab-menu-btn"
          title="新建或打开样本"
          @click="newTabMenuOpen = !newTabMenuOpen"
        >
          <Plus :size="13" />
          <span>新建 / 样本</span>
        </button>
        <div v-if="newTabMenuOpen" class="quick-menu" data-testid="new-tab-menu">
          <button @click="newTabMenuOpen = false; createNewMindMap()">新建导图</button>
          <button @click="newTabMenuOpen = false; createNewTable()">新建表格 (不建导图)</button>
          <button @click="newTabMenuOpen = false; createNewLiterature()">新建文献摘录 (不建导图)</button>
          <div class="menu-sep"></div>
          <button @click="newTabMenuOpen = false; openSampleDocument('mindmap')">打开导图样本</button>
          <button @click="newTabMenuOpen = false; openSampleDocument('table')">打开表格样本</button>
          <button @click="newTabMenuOpen = false; openSampleDocument('literature')">打开文献样本</button>
          <div class="menu-sep"></div>
          <button @click="newTabMenuOpen = false; triggerFileImport()">打开本地文件…</button>
        </div>
      </div>
    </div>

    <!-- 主工作区：左侧模块级导航 + 中央主舞台 + 右侧辅助面板 -->
    <div class="desktop-body">
      <nav
        v-if="!session.navCollapsed"
        class="module-nav-rail"
        data-testid="module-nav-rail"
        aria-label="Union 模块级导航"
      >
        <div class="nav-section-label">核心模块入口</div>
        <button
          v-for="(item, idx) in WORKBENCH_PRIMARY_NAV"
          :key="item.id"
          :ref="(el) => setNavRef(idx, el)"
          class="nav-item"
          :class="{
            active: isPrimaryNavActive(item),
            disabled: item.moduleId ? session.disabledModules.includes(item.moduleId) : false,
          }"
          :data-testid="`nav-item-${item.id}`"
          @click="handlePrimaryNavClick(item)"
          @keydown="handleNavKeydown($event, idx)"
        >
          <span class="nav-item-label">{{ item.label }}</span>
          <span class="nav-item-badge">
            {{ item.moduleId && session.disabledModules.includes(item.moduleId) ? '已禁用' : item.badge }}
          </span>
        </button>

        <div class="nav-divider"></div>
        <button
          class="nav-catalog-toggle"
          data-testid="toggle-all-modules-btn"
          @click="allModulesExpanded = !allModulesExpanded"
        >
          <span>全部 18 模块目录</span>
          <ChevronDown :size="13" :class="{ rotated: allModulesExpanded }" />
        </button>

        <div v-if="allModulesExpanded" class="nav-catalog-list" data-testid="all-modules-list">
          <button
            v-for="mod in UNION_MODULES_CATALOG"
            :key="mod.id"
            class="catalog-item"
            :class="{
              active: selectedInspectModuleId === mod.id || activeWorkbenchModuleId === mod.id,
              pending: mod.availability === 'adapter-pending',
              disabled: session.disabledModules.includes(mod.id),
            }"
            :data-testid="`catalog-module-${mod.id}`"
            @click="openModuleEntry(mod.id)"
          >
            <span class="catalog-name">{{ mod.shortLabel }} · {{ mod.id }}</span>
            <span class="catalog-state">{{ moduleStateLabel(mod) }}</span>
          </button>
        </div>
      </nav>

      <!-- 中央主舞台 -->
      <main class="main-stage" data-testid="workbench-main-stage">
        <!-- 1. 模块缺失 / 禁用提示 -->
        <MissingModulePrompt
          v-if="activeMissingPrompt"
          :prompt="activeMissingPrompt"
          @reenable-module="reenableModule"
          @navigate="navigateByNavId"
        />

        <!-- 2. 18 模块独立工作台综合视图 (#128–#132 / #133) -->
        <AllModulesWorkbench
          v-else-if="activeWorkbenchModuleId"
          :module-id="activeWorkbenchModuleId"
          :disabled-modules="session.disabledModules"
          :workspace-id="session.activeWorkspaceId"
          :runtime-stats="activeModuleStats"
          @select-module="(id) => openModuleEntry(id, { preferWorkflowStage: true })"
          @open-document-stage="(kind) => openNativeDocumentStage(kind)"
          @open-drawer-panel="(panelId) => selectModulePanel(panelId)"
          @task-event="(title, status, detail) => pushTask(title, status, detail)"
        />

        <!-- 3. 独立表格工作区 -->
        <TableDocWorkspace
          v-else-if="isTableStage"
          :active-id="activeTab?.kind === 'table' ? activeTab.docId : null"
          @select-doc="openTableById"
          @open-sample="openSampleDocument('table')"
          @close-missing="closeActiveTab"
        />

        <!-- 3. 独立文献工作区 -->
        <LiteratureDocWorkspace
          v-else-if="isLiteratureStage"
          :active-id="activeTab?.kind === 'literature' ? activeTab.docId : null"
          @select-doc="openLiteratureById"
          @open-sample="openSampleDocument('literature')"
          @close-missing="closeActiveTab"
        />

        <!-- 4. 思维导图工作区（仅在打开导图标签时挂载 App.vue，不强制创建导图） -->
        <div v-else-if="isMindMapStage" class="canvas-host" data-testid="mindmap-stage">
          <div v-if="mindMapMissingId" class="mindmap-missing" data-testid="mindmap-missing-doc">
            <AlertCircle :size="20" />
            <h3>导图文档不存在或已被移除</h3>
            <p>文档 ID（<code>{{ mindMapMissingId }}</code>）当前不可用。</p>
            <div class="missing-doc-actions">
              <button class="primary-btn" @click="openSampleDocument('mindmap')">打开导图样本</button>
              <button class="secondary-btn" @click="closeActiveTab">关闭当前标签</button>
            </div>
          </div>
          <App v-else />
        </div>

        <!-- 5. 首页 / 首次启动交接 / 空状态 / 最近工作区与文档 -->
        <WorkbenchLauncher
          v-else
          :first-launch-done="session.firstLaunchDone"
          :active-workspace="activeWorkspace"
          :workspaces="session.workspaces"
          :recent-docs="activeWorkspaceState.recentDocs"
          :open-tabs-count="activeWorkspaceState.openTabs.length"
          :gateway-connected="gatewayConnected"
          :vault-label="activeVaultLabel"
          @complete-first-launch="completeFirstLaunch"
          @open-gateway-settings="openSettingsModal"
          @new-mindmap="createNewMindMap"
          @new-table="createNewTable"
          @new-literature="createNewLiterature"
          @import-file="triggerFileImport"
          @open-sample="openSampleDocument"
          @open-palette="commandPaletteOpen = true"
          @open-workspace-modal="workspaceModalOpen = true"
          @switch-workspace="handleSwitchWorkspace"
          @open-recent-doc="openRecentDoc"
          @open-notices="noticesOpen = true"
        />
      </main>

      <!-- 右侧可收起多模块辅助抽屉（保留 registry.ts 既有 5 面板） -->
      <aside v-if="session.rightDrawerOpen" class="workbench-drawer" data-testid="workbench-right-drawer" @keydown.stop>
        <div class="drawer-header">
          <div class="drawer-title">
            <component :is="activeTabMeta.icon" :size="14" />
            <span>{{ activeTabMeta.fullTitle }}</span>
          </div>
          <div class="drawer-actions">
            <button
              v-if="gatewayConnected && session.activePanelId !== 'views'"
              class="drawer-icon-btn"
              title="刷新当前面板"
              @click="refreshActivePanel"
            >
              <RefreshCw :size="13" />
            </button>
            <button
              class="drawer-icon-btn"
              title="收起抽屉"
              @click="session.rightDrawerOpen = false"
            >
              <X :size="14" />
            </button>
          </div>
        </div>

        <div class="drawer-panel-tabs">
          <button
            v-for="tab in MODULE_TABS"
            :key="tab.id"
            :data-testid="tab.id === 'views' ? 'union-views-open' : `panel-tab-${tab.id}`"
            class="module-tab"
            :class="{ active: session.activePanelId === tab.id }"
            @click="selectModulePanel(tab.id)"
          >
            <component :is="tab.icon" :size="12" />
            <span>{{ tab.label }}</span>
          </button>
        </div>

        <div class="drawer-content">
          <div v-if="!gatewayConnected && session.activePanelId !== 'views'" class="offline-guide">
            <div class="offline-badge">
              <PlugZap :size="20" />
            </div>
            <h3 class="offline-title">UniGateway 未连接</h3>
            <p class="offline-desc">
              当前处于离线 IndexedDB 模式。本地导图、表格、文献与「独立视图」均可离线运行；连接本地或远端 UniGateway 后，可解锁 Pointer / Cards / Quote / Agents 模块。
            </p>

            <div class="cmd-card">
              <div class="cmd-label">
                <Terminal :size="12" />
                <span>在终端启动 UniGateway</span>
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

          <component
            v-else
            :is="activeTabMeta.component"
            :key="session.activePanelId"
            ref="panelRef"
            v-bind="panelBindings"
          />
        </div>
      </aside>
    </div>

    <!-- 可展开任务与选区活动抽屉 -->
    <section
      v-if="session.taskDrawerOpen"
      class="task-drawer"
      data-testid="task-drawer"
      aria-label="选区与任务详情"
    >
      <div class="task-drawer-head">
        <strong>选区与任务区</strong>
        <div class="task-drawer-actions">
          <button class="mini-btn" @click="clearCompletedTasks">清空已完成</button>
          <button class="drawer-icon-btn" title="关闭 (Ctrl/Cmd+J)" @click="session.taskDrawerOpen = false">
            <X :size="13" />
          </button>
        </div>
      </div>
      <div class="task-drawer-body">
        <div class="selection-detail-box">
          <div class="sub-cap">当前工作台选区</div>
          <div><strong>模块：</strong>{{ selectionInfo.moduleLabel }}</div>
          <div><strong>对象：</strong>{{ selectionInfo.title }}</div>
          <div><strong>详情：</strong>{{ selectionInfo.detail }}</div>
        </div>
        <div class="task-list-box">
          <div class="sub-cap">最近活动任务 ({{ tasks.length }})</div>
          <div v-if="tasks.length === 0" class="task-empty">暂无任务记录。</div>
          <div v-for="task in tasks" :key="task.id" class="task-row">
            <span class="task-badge" :class="task.status">{{ taskStatusLabel(task.status) }}</span>
            <span class="task-title">{{ task.title }}</span>
            <span v-if="task.detail" class="task-detail">{{ task.detail }}</span>
          </div>
        </div>
      </div>
    </section>

    <!-- 底部选区与任务状态条 -->
    <footer class="selection-task-bar" data-testid="selection-task-bar">
      <div class="stb-left">
        <span class="stb-pill" data-testid="selection-summary">
          <strong>选区:</strong>
          <span>{{ selectionInfo.moduleLabel }} · {{ selectionInfo.title }}</span>
          <span class="stb-dim">({{ selectionInfo.detail }})</span>
        </span>
      </div>

      <div class="stb-right">
        <button
          class="stb-btn"
          data-testid="task-drawer-toggle"
          title="展开/收起任务区 (Ctrl/Cmd+J)"
          @click="session.taskDrawerOpen = !session.taskDrawerOpen"
        >
          <Activity :size="12" />
          <span>任务: {{ activeTaskSummary }}</span>
        </button>

        <button
          class="stb-btn"
          data-testid="theme-cycle-btn"
          title="切换外观主题"
          @click="cycleTheme"
        >
          <span>主题: {{ themeLabel }}</span>
        </button>

        <button
          class="stb-btn"
          data-testid="shortcuts-help-btn"
          title="工作台快捷键指南"
          @click="shortcutsOpen = true"
        >
          <Keyboard :size="12" />
          <span>快捷键</span>
        </button>

        <button
          class="stb-btn attr-pill"
          title="基于 OneLook (MIT) 衍生，点击查看许可详情"
          @click="noticesOpen = true"
        >
          <span>OneLook · MIT</span>
        </button>
      </div>
    </footer>

    <!-- 统一命令面板 -->
    <WorkbenchCommandPalette
      :open="commandPaletteOpen"
      :items="commandItems"
      @close="commandPaletteOpen = false"
    />

    <!-- 工作区管理与切换弹窗 -->
    <div v-if="workspaceModalOpen" class="modal-backdrop" data-testid="workspace-modal" @click.self="workspaceModalOpen = false" @keydown.stop>
      <div class="modal-card">
        <div class="modal-head">
          <div class="modal-title">
            <FolderGit2 :size="15" />
            <span>工作区管理与切换</span>
          </div>
          <button class="drawer-icon-btn" @click="workspaceModalOpen = false"><X :size="15" /></button>
        </div>
        <div class="modal-body module-list-scroll">
          <div class="ws-list">
            <div
              v-for="ws in session.workspaces"
              :key="ws.id"
              class="ws-row"
              :class="{ active: ws.id === session.activeWorkspaceId }"
            >
              <button class="ws-select-btn" @click="handleSwitchWorkspace(ws.id)">
                <strong>{{ ws.name }}</strong>
                <span>{{ ws.kind === 'gateway' ? 'UniGateway Vault' : '本地离线工作区' }}</span>
              </button>
              <button
                v-if="session.workspaces.length > 1"
                class="danger-mini-btn"
                title="移除工作区记录"
                @click="handleRemoveWorkspace(ws.id)"
              >
                移除
              </button>
            </div>
          </div>

          <div class="ws-create-box">
            <input
              v-model="newWorkspaceName"
              type="text"
              class="field-input"
              data-testid="new-workspace-name-input"
              placeholder="输入新本地工作区名称，例如：研究项目 A"
              @keydown.enter.prevent="handleCreateWorkspace"
            />
            <button
              class="primary-btn"
              data-testid="create-workspace-submit-btn"
              :disabled="!newWorkspaceName.trim()"
              @click="handleCreateWorkspace"
            >
              新建并切换
            </button>
          </div>

          <section v-if="activeWorkspace?.kind === 'local'" class="ws-transfer">
            <strong>换端口或重装前备份</strong>
            <p>在原地址导出当前工作区，在新地址选择备份文件。仅含已保存的导图、表格、文献、图数据、代码切片和类型，不含连接、授权、草稿或其他模块缓存。文件为明文，请妥善保管。</p>
            <div class="ws-create-box">
              <button class="secondary-btn" data-testid="workspace-export-btn" :disabled="transferBusy" @click="downloadWorkspace">导出当前工作区</button>
              <button class="secondary-btn" :disabled="transferBusy" @click="backupInput?.click()">选择备份文件</button>
              <input ref="backupInput" hidden type="file" accept=".json" data-testid="workspace-import-file" @change="previewWorkspace" />
            </div>
            <p v-if="transferError" role="alert" data-testid="workspace-backup-error">{{ transferError }}</p>
            <div v-if="backupPreview" data-testid="workspace-import-preview">
              <p>「{{ backupPreview.name }}」有 {{ backupPreview.records.documents.length }} 份文档、{{ backupPreview.records.literature.length }} 段摘录、{{ backupPreview.records.datasets.length + Number(!!backupPreview.table) }} 张表。仅导入可信文件，确认后创建并打开副本，原工作区保留。</p>
              <div class="ws-create-box">
                <button class="primary-btn" data-testid="workspace-import-confirm" :disabled="transferBusy" @click="confirmWorkspace">导入到新工作区</button>
                <button class="secondary-btn" data-testid="workspace-import-cancel" :disabled="transferBusy" @click="backupPreview = null">取消</button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>

    <!-- 模块目录与禁用模拟管理弹窗 -->
    <div v-if="moduleManagerOpen" class="modal-backdrop" data-testid="module-manager-modal" @click.self="moduleManagerOpen = false" @keydown.stop>
      <div class="modal-card wide">
        <div class="modal-head">
          <div class="modal-title">
            <Blocks :size="15" />
            <span>Union 18 模块状态与适配器目录</span>
          </div>
          <button class="drawer-icon-btn" @click="moduleManagerOpen = false"><X :size="15" /></button>
        </div>
        <div class="modal-body module-list-scroll">
          <div v-for="mod in UNION_MODULES_CATALOG" :key="mod.id" class="mod-row">
            <div class="mod-row-info">
              <div class="mod-row-head">
                <strong>{{ mod.label }}</strong>
                <code>{{ mod.extensionId }}</code>
                <span class="mod-badge" :class="moduleBadgeClass(mod)">{{ moduleStateLabel(mod) }}</span>
              </div>
              <p class="mod-row-desc">{{ mod.summary }}</p>
            </div>
            <div class="mod-row-ops">
              <button class="secondary-btn" @click="moduleManagerOpen = false; openModuleEntry(mod.id)">
                打开
              </button>
              <button
                v-if="mod.availability !== 'adapter-pending'"
                class="secondary-btn"
                :data-testid="`toggle-disable-${mod.id}`"
                @click="toggleDisableModule(mod.id)"
              >
                {{ session.disabledModules.includes(mod.id) ? '启用' : '停用' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 快捷键指南弹窗 -->
    <div v-if="shortcutsOpen" class="modal-backdrop" data-testid="shortcuts-modal" @click.self="shortcutsOpen = false" @keydown.stop>
      <div class="modal-card">
        <div class="modal-head">
          <div class="modal-title">
            <Keyboard :size="15" />
            <span>Union Workbench 快捷键</span>
          </div>
          <button class="drawer-icon-btn" @click="shortcutsOpen = false"><X :size="15" /></button>
        </div>
        <div class="modal-body shortcut-list">
          <div class="shortcut-row"><span>打开命令面板</span><kbd>Ctrl/Cmd + K</kbd> / <kbd>F1</kbd></div>
          <div class="shortcut-row"><span>展开 / 收起模块导航</span><kbd>Ctrl/Cmd + B</kbd></div>
          <div class="shortcut-row"><span>展开 / 收起选区与任务区</span><kbd>Ctrl/Cmd + J</kbd></div>
          <div class="shortcut-row"><span>返回工作台首页</span><kbd>Alt + H</kbd></div>
          <div class="shortcut-row"><span>切换到第 1–9 个标签</span><kbd>Alt + 1..9</kbd></div>
          <div class="shortcut-row"><span>切换上 / 下一个标签</span><kbd>Ctrl + Alt + ← / →</kbd></div>
          <div class="shortcut-row"><span>关闭当前文档标签</span><kbd>Alt + W</kbd></div>
          <div class="shortcut-row"><span>导航栏 / 标签栏焦点移动</span><kbd>↑ / ↓ / ← / →</kbd></div>
          <div class="shortcut-row"><span>关闭弹窗 / 抽屉</span><kbd>Esc</kbd></div>
        </div>
      </div>
    </div>

    <!-- OneLook 许可与第三方署名弹窗 -->
    <div v-if="noticesOpen" class="modal-backdrop" data-testid="notices-modal" @click.self="noticesOpen = false" @keydown.stop>
      <div class="modal-card">
        <div class="modal-head">
          <div class="modal-title">
            <Scale :size="15" />
            <span>许可与开源署名 (OneLook Attribution)</span>
          </div>
          <button class="drawer-icon-btn" @click="noticesOpen = false"><X :size="15" /></button>
        </div>
        <div class="modal-body">
          <p class="notice-p">
            <strong>Union Workbench</strong> 延续并扩展了 <strong>OneLook</strong>（<code>https://github.com/QingJ01/onelook</code>，开发基线 commit <code>5d633b1f10ad8b3bee1b6fc35a4e7602fcffa34a</code>）的独立桌面应用入口、Web 编辑器与离线导入导出服务。
          </p>
          <p class="notice-p">
            <strong>版权与许可：</strong> QingJ 与 Unimap Contributors · <strong>MIT License</strong>（见仓库根目录 <code>LICENSE</code> 与 <code>THIRD_PARTY_NOTICES.md</code>）。
          </p>
          <p class="notice-p">
            <strong>其他随附前端依赖声明：</strong> Vue 3 (MIT)、Pinia (MIT)、Dexie (Apache-2.0)、KaTeX (MIT)、Mermaid (MIT)、Shiki (MIT)、Lucide Icons (ISC)、KityMinder 布局改写 (BSD-3-Clause)。
          </p>
        </div>
        <div class="modal-footer">
          <div class="spacer"></div>
          <button class="primary-btn" @click="noticesOpen = false">关闭</button>
        </div>
      </div>
    </div>

    <!-- Gateway 连接配置弹窗 -->
    <div v-if="settingsOpen" class="modal-backdrop" data-testid="gateway-settings-modal" @click.self="settingsOpen = false" @keydown.stop>
      <div class="modal-card">
        <div class="modal-head">
          <div class="modal-title">
            <Plug :size="15" />
            <span>UniGateway 连接配置</span>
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
            <div><strong>状态：</strong>在线 ({{ gatewayHealth.displayName ?? 'UniGateway' }} v{{ gatewayHealth.version ?? '0.1.0' }})</div>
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
            请在上方输入框填写 Gateway URL 与 Bearer Token；也支持仅通过 URL 参数预设网关地址（安全策略禁止 URL 携带 token）：<code>?gateway=http://127.0.0.1:47290</code>
          </div>
        </div>

        <div class="modal-footer">
          <button v-if="gatewayConnected" class="danger-btn" @click="handleDisconnect">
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
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue'
import {
  Activity,
  AlertCircle,
  Blocks,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  FolderGit2,
  Home,
  Keyboard,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plug,
  PlugZap,
  Plus,
  RefreshCw,
  Scale,
  Search,
  Settings,
  Table2,
  Terminal,
  X,
} from 'lucide-vue-next'
import { dismissWorkbenchDraft, waitForWorkbenchWrites, workbenchDrafts } from '@/services/workbenchWrites'
import { backupLimit, exportWorkspace, importWorkspace, parseBackup } from './shell/workspaceBackup'
import { bindLocalWorkspace, documentService, resetVolBackend } from '@/services/db'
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
import { importService } from '@/services/export'
import { applyThemeAttribute } from '@/services/vscodeSettings'
import { initialLoadDone } from '@/services/vscodeVol'
import { isMindMapDocument } from '@/types'
import { useMapStore } from '@/stores/mapStore'
import { useDatasetStore } from '@/stores/datasetStore'
import { useLiteratureStore } from '@/stores/literatureStore'
import { createWorkbenchPanelRegistry, panels as MODULE_TABS, type PanelId as ModuleTabId } from './panels/registry'
import type { SubpluginLoadStats } from './adapters/types'
import {
  WORKBENCH_PRIMARY_NAV,
  UNION_MODULES_CATALOG,
  findModuleDescriptor,
  resolveMissingModulePrompt,
  type WorkbenchModuleDescriptor,
  type WorkbenchPrimaryNavItem,
} from './shell/modules'
import {
  activateDocumentTab,
  closeDocumentTab,
  createWorkspaceEntry,
  cycleDocumentTab,
  getActiveTab,
  getActiveWorkspaceState,
  loadWorkbenchSession,
  navIdForTabKind,
  openDocumentTab,
  removeWorkspaceEntry,
  saveWorkbenchSession,
  switchWorkspaceEntry,
  toggleModuleDisabledState,
  type DocumentTabKind,
  type RecentDocEntry,
  type WorkbenchTaskItem,
  type WorkbenchTheme,
} from './shell/session'
import {
  ensureSampleLiteratureExcerpt,
  ensureSampleMindMap,
  ensureSampleTableDataset,
} from './shell/samples'
import WorkbenchLauncher from './shell/WorkbenchLauncher.vue'
import WorkbenchCommandPalette, { type WorkbenchCommandItem } from './shell/WorkbenchCommandPalette.vue'
import MissingModulePrompt from './shell/MissingModulePrompt.vue'
import TableDocWorkspace from './shell/TableDocWorkspace.vue'
import LiteratureDocWorkspace from './shell/LiteratureDocWorkspace.vue'

// 仅在打开导图标签或模块视图时异步加载对应组件，避免打开表格/文献时强制挂载无关重模块
const App = defineAsyncComponent(() => import('@/App.vue'))
const AllModulesWorkbench = defineAsyncComponent(() => import('./shell/AllModulesWorkbench.vue'))

const session = reactive(loadWorkbenchSession())
const switchKey = 'union:workbench:pending-switch'
const requestedWorkspace = sessionStorage.getItem(switchKey)
if (requestedWorkspace) {
  switchWorkspaceEntry(session, requestedWorkspace)
  sessionStorage.removeItem(switchKey)
}
if (session.workspaces.find(w => w.id === session.activeWorkspaceId)?.kind === 'local') {
  bindLocalWorkspace(session.activeWorkspaceId)
}
const dsStore = useDatasetStore()
const litStore = useLiteratureStore()
const panelRegistry = createWorkbenchPanelRegistry({
  workspaceId: session.activeWorkspaceId,
  initialDisabledModules: session.disabledModules,
})

const activeWorkspace = computed(
  () => session.workspaces.find(w => w.id === session.activeWorkspaceId) ?? session.workspaces[0] ?? null,
)
const activeWorkspaceState = computed(() => getActiveWorkspaceState(session))
const activeTab = computed(() => getActiveTab(session))

const selectedInspectModuleId = ref<string | null>(null)
const activeWorkbenchModuleId = ref<string | null>(null)
const activeModuleStats = ref<SubpluginLoadStats | null>(null)
const allModulesExpanded = ref(sessionStorage.getItem('union:workbench:expanded') === '1')
const newTabMenuOpen = ref(false)

const commandPaletteOpen = ref(false)
const workspaceModalOpen = ref(false)
const moduleManagerOpen = ref(false)
const shortcutsOpen = ref(false)
const noticesOpen = ref(false)
const newWorkspaceName = ref('')

const mindMapMissingId = ref<string | null>(null)

const activeMissingPrompt = computed(() => {
  if (selectedInspectModuleId.value) {
    return resolveMissingModulePrompt(selectedInspectModuleId.value, session.disabledModules)
  }
  const nav = WORKBENCH_PRIMARY_NAV.find(n => n.id === activeWorkspaceState.value.activeNavId)
  if (nav?.moduleId && session.disabledModules.includes(nav.moduleId)) {
    return resolveMissingModulePrompt(nav.moduleId, session.disabledModules)
  }
  return null
})

const isDocumentStage = computed(() => {
  if (activeMissingPrompt.value || activeWorkbenchModuleId.value) return false
  const nav = activeWorkspaceState.value.activeNavId
  if (nav === 'home') return false
  return activeTab.value !== null || nav === 'unidata' || nav === 'unipapers'
})

const isTableStage = computed(() => {
  if (activeMissingPrompt.value || activeWorkbenchModuleId.value) return false
  if (activeWorkspaceState.value.activeNavId === 'home') return false
  if (activeTab.value?.kind === 'table') return true
  return !activeTab.value && activeWorkspaceState.value.activeNavId === 'unidata'
})

const isLiteratureStage = computed(() => {
  if (activeMissingPrompt.value || activeWorkbenchModuleId.value) return false
  if (activeWorkspaceState.value.activeNavId === 'home') return false
  if (activeTab.value?.kind === 'literature') return true
  return !activeTab.value && activeWorkspaceState.value.activeNavId === 'unipapers'
})

const isMindMapStage = computed(() => {
  if (activeMissingPrompt.value || activeWorkbenchModuleId.value) return false
  if (activeWorkspaceState.value.activeNavId === 'home') return false
  return activeTab.value?.kind === 'mindmap'
})

// 仅当导图舞台激活时读取 mapStore，防止打开表格/文献时触发不必要初始化
const selectionInfo = computed(() => {
  if (activeMissingPrompt.value) {
    return {
      moduleLabel: activeMissingPrompt.value.extensionId,
      title: activeMissingPrompt.value.reasonTitle,
      detail: '模块不可用或未安装',
    }
  }
  if (activeWorkbenchModuleId.value) {
    const mod = findModuleDescriptor(activeWorkbenchModuleId.value)
    return {
      moduleLabel: mod?.label ?? activeWorkbenchModuleId.value,
      title: mod?.extensionId ?? `union.${activeWorkbenchModuleId.value}`,
      detail: activeModuleStats.value ? `适配器 ${activeModuleStats.value.state}` : '独立工作台模块视图',
    }
  }
  if (isTableStage.value) {
    const ds = activeTab.value?.kind === 'table' ? dsStore.byId(activeTab.value.docId) : null
    return {
      moduleLabel: 'UniData 表格',
      title: ds?.name ?? activeTab.value?.title ?? '未选择表格',
      detail: ds ? `${ds.rows?.length ?? 0} 行 × ${ds.columns?.length ?? 0} 列` : '独立表格工作区',
    }
  }
  if (isLiteratureStage.value) {
    const ex = activeTab.value?.kind === 'literature' ? litStore.byId(activeTab.value.docId) : null
    return {
      moduleLabel: 'UniPapers 文献',
      title: ex?.name ?? activeTab.value?.title ?? '未选择摘录',
      detail: ex ? (ex.source?.title || '文献摘录') : '独立文献工作区',
    }
  }
  if (isMindMapStage.value && activeTab.value) {
    const mapStore = useMapStore()
    const focused = mapStore.focusedId ? mapStore.findNode(mapStore.focusedId) : null
    return {
      moduleLabel: 'UniMap 导图',
      title: mapStore.document.name || activeTab.value.title,
      detail: focused
        ? `节点「${focused.text}」· 共 ${mapStore.nodeCount} 节点`
        : `共 ${mapStore.nodeCount} 节点`,
    }
  }
  return {
    moduleLabel: '工作台首页',
    title: activeWorkspace.value?.name ?? '本地默认工作区',
    detail: activeWorkspaceState.value.openTabs.length === 0 ? '空状态 · 未打开文档' : `${activeWorkspaceState.value.openTabs.length} 个打开标签`,
  }
})

// 任务区追踪真实用户与网关操作
const tasks = ref<WorkbenchTaskItem[]>([])
let taskCounter = 0

function pushTask(title: string, status: WorkbenchTaskItem['status'], detail?: string): string {
  const id = `task-${++taskCounter}`
  const now = Date.now()
  tasks.value.unshift({
    id,
    title,
    detail,
    status,
    createdAt: now,
    finishedAt: status === 'completed' || status === 'failed' ? now : undefined,
  })
  if (tasks.value.length > 30) {
    tasks.value = tasks.value.slice(0, 30)
  }
  return id
}

function finishTask(id: string, status: 'completed' | 'failed', detail?: string) {
  const target = tasks.value.find(t => t.id === id)
  if (!target) return
  target.status = status
  target.finishedAt = Date.now()
  if (detail !== undefined) target.detail = detail
}

function clearCompletedTasks() {
  tasks.value = tasks.value.filter(t => t.status === 'running' || t.status === 'queued')
}

const activeTaskSummary = computed(() => {
  const running = tasks.value.filter(t => t.status === 'running' || t.status === 'queued').length
  if (running > 0) return `进行中 ${running}`
  if (tasks.value.length === 0) return '就绪'
  return `最近 ${tasks.value.length} 项`
})

function taskStatusLabel(status: WorkbenchTaskItem['status']): string {
  if (status === 'running') return '进行中'
  if (status === 'queued') return '排队'
  if (status === 'completed') return '已完成'
  return '失败'
}

// 右侧辅助抽屉 & Gateway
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
const panelRef = ref<{ refresh?: () => void } | null>(null)

const panelBindings = computed(() => {
  if (session.activePanelId === 'pointer') return { focusPointerId: focusedPointerId.value }
  if (session.activePanelId === 'quote') return { onInspectPointer: jumpToPointer }
  return {}
})

const activeTabMeta = computed(
  () => MODULE_TABS.find(t => t.id === session.activePanelId) ?? MODULE_TABS[0],
)

const readyModuleCount = computed(
  () => UNION_MODULES_CATALOG.filter(m => m.availability !== 'adapter-pending' && !session.disabledModules.includes(m.id)).length,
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
    return `UniGateway 在线 (${gatewayUrl.value})${root}`
  }
  return `UniGateway 未连接 (${gatewayUrl.value})，点击配置`
})

const themeLabel = computed(() => {
  if (session.theme === 'dark') return '暗色'
  if (session.theme === 'fresh') return '清新'
  return '亮色'
})

function cycleTheme() {
  const order: WorkbenchTheme[] = ['light', 'dark', 'fresh']
  const idx = order.indexOf(session.theme)
  session.theme = order[(idx + 1) % order.length]
  applyThemeAttribute(session.theme)
}

function tabKindLabel(kind: DocumentTabKind): string {
  if (kind === 'mindmap') return '导图'
  if (kind === 'table') return '表格'
  return '文献'
}

function moduleStateLabel(mod: WorkbenchModuleDescriptor): string {
  if (session.disabledModules.includes(mod.id)) return '已禁用'
  if (mod.availability === 'ready') return '就绪'
  if (mod.availability === 'gateway') return gatewayConnected.value ? '在线' : '需网关'
  return '待适配'
}

function moduleBadgeClass(mod: WorkbenchModuleDescriptor): string {
  if (session.disabledModules.includes(mod.id)) return 'disabled'
  if (mod.availability === 'ready') return 'ready'
  if (mod.availability === 'gateway') return 'gateway'
  return 'pending'
}

function isPrimaryNavActive(item: WorkbenchPrimaryNavItem): boolean {
  if (selectedInspectModuleId.value && item.moduleId === selectedInspectModuleId.value) return true
  if (selectedInspectModuleId.value) return false
  if (item.kind === 'panel' && item.registryPanelId) {
    return session.rightDrawerOpen && session.activePanelId === item.registryPanelId
  }
  return activeWorkspaceState.value.activeNavId === item.id
}

function goHome() {
  selectedInspectModuleId.value = null
  activeWorkbenchModuleId.value = null
  activeWorkspaceState.value.activeNavId = 'home'
}

function toggleNavCollapsed() {
  session.navCollapsed = !session.navCollapsed
}

function completeFirstLaunch() {
  session.firstLaunchDone = true
  pushTask('完成首次启动引导交接', 'completed', activeWorkspace.value?.name)
}

function selectModulePanel(panelId: ModuleTabId) {
  session.activePanelId = panelId
  session.rightDrawerOpen = true
}

function jumpToPointer(pointerId: string) {
  focusedPointerId.value = pointerId
  session.activePanelId = 'pointer'
  session.rightDrawerOpen = true
}

async function handlePrimaryNavClick(item: WorkbenchPrimaryNavItem) {
  if (item.moduleId && session.disabledModules.includes(item.moduleId)) {
    selectedInspectModuleId.value = item.moduleId
    activeWorkbenchModuleId.value = null
    activeWorkspaceState.value.activeNavId = item.id
    return
  }

  selectedInspectModuleId.value = null

  if (item.kind === 'home') {
    goHome()
    return
  }

  if (item.kind === 'panel' && item.registryPanelId) {
    session.activePanelId = item.registryPanelId
    session.rightDrawerOpen = true
    return
  }

  activeWorkbenchModuleId.value = null

  if (item.id === 'unidata') {
    await dsStore.load()
    const existingTableTab = activeWorkspaceState.value.openTabs.find(t => t.kind === 'table')
    if (existingTableTab) {
      activateDocumentTab(session, existingTableTab.id)
    } else if (dsStore.datasets[0]) {
      openDocumentTab(session, { kind: 'table', docId: dsStore.datasets[0].id, title: dsStore.datasets[0].name })
    } else {
      activeWorkspaceState.value.activeNavId = 'unidata'
      activeWorkspaceState.value.activeTabId = null
    }
    return
  }

  if (item.id === 'unipapers') {
    await litStore.load()
    const existingLitTab = activeWorkspaceState.value.openTabs.find(t => t.kind === 'literature')
    if (existingLitTab) {
      activateDocumentTab(session, existingLitTab.id)
    } else if (litStore.excerpts[0]) {
      openDocumentTab(session, { kind: 'literature', docId: litStore.excerpts[0].id, title: litStore.excerpts[0].name })
    } else {
      activeWorkspaceState.value.activeNavId = 'unipapers'
      activeWorkspaceState.value.activeTabId = null
    }
    return
  }

  if (item.id === 'unimap') {
    const existingMapTab = activeWorkspaceState.value.openTabs.find(t => t.kind === 'mindmap')
    if (existingMapTab) {
      await selectDocumentTab(existingMapTab.id)
    } else {
      await createNewMindMap()
    }
  }
}

async function openNativeDocumentStage(kind: 'mindmap' | 'table' | 'literature') {
  activeWorkbenchModuleId.value = null
  const navId = kind === 'mindmap' ? 'unimap' : kind === 'table' ? 'unidata' : 'unipapers'
  const nav = WORKBENCH_PRIMARY_NAV.find(n => n.id === navId)
  if (nav) {
    await handlePrimaryNavClick(nav)
  }
}

async function activateRegistryModuleSafely(moduleId: string) {
  try {
    await panelRegistry.runtime.activateModule(moduleId)
    activeModuleStats.value = panelRegistry.runtime.getModuleStats(moduleId)
  } catch {
    activeModuleStats.value = null
  }
}

async function openModuleEntry(moduleId: string, options: { preferWorkflowStage?: boolean } = {}) {
  const mod = findModuleDescriptor(moduleId)
  if (!mod || session.disabledModules.includes(mod.id) || mod.availability === 'adapter-pending') {
    selectedInspectModuleId.value = moduleId
    activeWorkbenchModuleId.value = null
    return
  }
  selectedInspectModuleId.value = null
  await activateRegistryModuleSafely(mod.id)
  if (mod.batch === 'research' && !session.disabledModules.includes('unipapers')) await litStore.load()
  if (mod.batch === 'data' && !session.disabledModules.includes('unidata')) await dsStore.load()
  if (session.disabledModules.includes(mod.id)) return

  if (!options.preferWorkflowStage && mod.documentKind) {
    activeWorkbenchModuleId.value = null
    if (mod.documentKind === 'mindmap') {
      const nav = WORKBENCH_PRIMARY_NAV.find(n => n.id === 'unimap')!
      await handlePrimaryNavClick(nav)
      return
    }
    if (mod.documentKind === 'table') {
      const nav = WORKBENCH_PRIMARY_NAV.find(n => n.id === 'unidata')!
      await handlePrimaryNavClick(nav)
      return
    }
    if (mod.documentKind === 'literature') {
      const nav = WORKBENCH_PRIMARY_NAV.find(n => n.id === 'unipapers')!
      await handlePrimaryNavClick(nav)
      return
    }
  }

  activeWorkbenchModuleId.value = mod.id
  activeWorkspaceState.value.activeNavId = mod.id
  pushTask(`打开模块 ${mod.label}`, 'completed', mod.extensionId)
}

function toggleDisableModule(moduleId: string) {
  const nowDisabled = toggleModuleDisabledState(session, moduleId)
  if (nowDisabled) {
    void panelRegistry.runtime.disableModule(moduleId, { cascade: true }).catch(() => {})
    if (activeWorkbenchModuleId.value === moduleId) {
      activeWorkbenchModuleId.value = null
      selectedInspectModuleId.value = moduleId
    }
  } else {
    void panelRegistry.runtime.enableModule(moduleId).catch(() => {})
  }
  pushTask(
    nowDisabled ? `停用模块 ${moduleId}` : `启用模块 ${moduleId}`,
    'completed',
  )
  if (nowDisabled && selectedInspectModuleId.value === moduleId) {
    selectedInspectModuleId.value = moduleId
  }
}

function reenableModule(moduleId: string) {
  if (session.disabledModules.includes(moduleId)) {
    toggleModuleDisabledState(session, moduleId)
    void panelRegistry.runtime.enableModule(moduleId).catch(() => {})
    pushTask(`重新启用模块 ${moduleId}`, 'completed')
  }
  selectedInspectModuleId.value = null
  void openModuleEntry(moduleId)
}

async function navigateByNavId(navId: string) {
  selectedInspectModuleId.value = null
  activeWorkbenchModuleId.value = null
  if (navId === 'home') {
    goHome()
    return
  }
  const nav = WORKBENCH_PRIMARY_NAV.find(n => n.id === navId)
  if (nav) {
    await handlePrimaryNavClick(nav)
  } else if (findModuleDescriptor(navId)) {
    await openModuleEntry(navId)
  } else {
    goHome()
  }
}

// ---------- 文档打开 / 新建 / 样本 / 恢复 ----------

async function loadMindMapIntoStore(docId: string): Promise<boolean> {
  mindMapMissingId.value = null
  const doc = await documentService.get(docId)
  if (!doc || !isMindMapDocument(doc)) {
    mindMapMissingId.value = docId
    return false
  }
  const mapStore = useMapStore()
  mapStore.loadDocument(doc)
  return true
}

async function selectDocumentTab(tabId: string) {
  selectedInspectModuleId.value = null
  activeWorkbenchModuleId.value = null
  const tab = activateDocumentTab(session, tabId)
  if (!tab) return
  if (tab.kind === 'mindmap') {
    await loadMindMapIntoStore(tab.docId)
  } else if (tab.kind === 'table') {
    await dsStore.load()
  } else if (tab.kind === 'literature') {
    await litStore.load()
  }
}

async function handleCloseTab(tabId: string) {
  const next = closeDocumentTab(session, tabId)
  mindMapMissingId.value = null
  if (next?.kind === 'mindmap') {
    await loadMindMapIntoStore(next.docId)
  }
}

async function closeActiveTab() {
  if (!activeTab.value) return
  await handleCloseTab(activeTab.value.id)
}

function disabledDocument(kind: DocumentTabKind) {
  const id = navIdForTabKind(kind)
  if (!session.disabledModules.includes(id)) return false
  selectedInspectModuleId.value = id
  return true
}

async function createNewMindMap() {
  if (disabledDocument('mindmap')) return
  selectedInspectModuleId.value = null
  activeWorkbenchModuleId.value = null
  const taskId = pushTask('新建思维导图', 'running')
  try {
    const mapStore = useMapStore()
    const all = await documentService.getAll()
    const name = mapStore.getNextAvailableName(all.map(d => d.name))
    mapStore.newDocument(name)
    const snapshot = JSON.parse(JSON.stringify(mapStore.document))
    await documentService.save(snapshot)
    openDocumentTab(session, { kind: 'mindmap', docId: snapshot.id, title: snapshot.name })
    mindMapMissingId.value = null
    finishTask(taskId, 'completed', snapshot.name)
  } catch (err) {
    finishTask(taskId, 'failed', err instanceof Error ? err.message : String(err))
  }
}

async function createNewTable() {
  if (disabledDocument('table')) return
  selectedInspectModuleId.value = null
  activeWorkbenchModuleId.value = null
  const taskId = pushTask('新建表格数据集', 'running')
  try {
    await dsStore.load()
    const created = dsStore.create()
    await waitForWorkbenchWrites()
    openDocumentTab(session, { kind: 'table', docId: created.id, title: created.name })
    finishTask(taskId, 'completed', created.name)
  } catch (err) {
    finishTask(taskId, 'failed', err instanceof Error ? err.message : String(err))
  }
}

async function createNewLiterature() {
  if (disabledDocument('literature')) return
  selectedInspectModuleId.value = null
  activeWorkbenchModuleId.value = null
  const taskId = pushTask('新建文献摘录', 'running')
  try {
    await litStore.load()
    const created = litStore.create({
      name: `文献摘录 ${litStore.excerpts.length + 1}`,
      source: { title: '未命名文献' },
      text: '',
    })
    await waitForWorkbenchWrites()
    openDocumentTab(session, { kind: 'literature', docId: created.id, title: created.name })
    finishTask(taskId, 'completed', created.name)
  } catch (err) {
    finishTask(taskId, 'failed', err instanceof Error ? err.message : String(err))
  }
}

function openTableById(id: string, name: string) {
  selectedInspectModuleId.value = null
  activeWorkbenchModuleId.value = null
  openDocumentTab(session, { kind: 'table', docId: id, title: name })
}

function openLiteratureById(id: string, name: string) {
  selectedInspectModuleId.value = null
  activeWorkbenchModuleId.value = null
  openDocumentTab(session, { kind: 'literature', docId: id, title: name })
}

async function openSampleDocument(kind: DocumentTabKind) {
  if (disabledDocument(kind)) return
  selectedInspectModuleId.value = null
  activeWorkbenchModuleId.value = null
  const taskId = pushTask(`打开本地${tabKindLabel(kind)}样本`, 'running')
  try {
    if (kind === 'mindmap') {
      const doc = await ensureSampleMindMap()
      openDocumentTab(session, { kind: 'mindmap', docId: doc.id, title: doc.name, isSample: true })
      await loadMindMapIntoStore(doc.id)
      finishTask(taskId, 'completed', doc.name)
      return
    }
    if (kind === 'table') {
      const ds = await ensureSampleTableDataset()
      openDocumentTab(session, { kind: 'table', docId: ds.id, title: ds.name, isSample: true })
      finishTask(taskId, 'completed', ds.name)
      return
    }
    const ex = await ensureSampleLiteratureExcerpt()
    openDocumentTab(session, { kind: 'literature', docId: ex.id, title: ex.name, isSample: true })
    finishTask(taskId, 'completed', ex.name)
  } catch (err) {
    finishTask(taskId, 'failed', err instanceof Error ? err.message : String(err))
  }
}

async function openRecentDoc(entry: RecentDocEntry) {
  selectedInspectModuleId.value = null
  activeWorkbenchModuleId.value = null
  openDocumentTab(session, {
    kind: entry.kind,
    docId: entry.docId,
    title: entry.title,
    isSample: entry.isSample,
  })
  if (entry.kind === 'mindmap') {
    await loadMindMapIntoStore(entry.docId)
  } else if (entry.kind === 'table') {
    await dsStore.load()
  } else {
    await litStore.load()
  }
}

function triggerFileImport() {
  if (disabledDocument('mindmap')) return
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.um,.olook,.json,.md,.xmind,.mm,.opml'
  input.onchange = async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0]
    if (!file) return
    const taskId = pushTask(`导入文件 ${file.name}`, 'running')
    try {
      const doc = await importService.importAuto(file)
      await documentService.save(doc)
      openDocumentTab(session, { kind: 'mindmap', docId: doc.id, title: doc.name })
      await loadMindMapIntoStore(doc.id)
      finishTask(taskId, 'completed', doc.name)
    } catch (err) {
      finishTask(taskId, 'failed', err instanceof Error ? err.message : String(err))
      showSyncToast(`导入失败：${err instanceof Error ? err.message : String(err)}`, true)
    }
  }
  input.click()
}

// ---------- 工作区切换与管理 ----------

function downloadDraft(data: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }))
  link.download = 'union-draft.json'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

function discardDraft(key: string) {
  if (window.confirm('确认丢弃这份未提交的草稿？')) dismissWorkbenchDraft(key)
}

function syncGatewayWorkspaceScope(ws: { id: string; gatewayUrl?: string }) {
  gatewayVol.switchWorkspace({
    workspaceId: ws.id,
    ...(ws.gatewayUrl ? { url: ws.gatewayUrl } : {}),
    persist: false,
  })
  resetVolBackend()
}

async function switchToSession(next: typeof session) {
  await waitForWorkbenchWrites()
  if (!saveWorkbenchSession(next)) {
    showSyncToast('无法保存工作区状态，切换已取消。', true)
    return
  }
  reloadWorkspace(next.activeWorkspaceId)
}

function reloadWorkspace(id: string) {
  // Reload instead of rebinding live stores. In-flight events, credentials
  // and any pending writes belong to the page that created them.
  sessionStorage.setItem(switchKey, id)
  sessionStorage.setItem('union:workbench:expanded', allModulesExpanded.value ? '1' : '0')
  const url = new URL(location.href)
  url.searchParams.delete('module')
  url.searchParams.delete('sample')
  history.replaceState(null, '', url)
  location.reload()
}

const backupInput = ref<HTMLInputElement>()
const backupPreview = shallowRef<ReturnType<typeof parseBackup> | null>(null)
const transferError = ref('')
const transferBusy = ref(false)
watch(workspaceModalOpen, () => {
  backupPreview.value = null
  transferError.value = ''
})

async function downloadWorkspace() {
  if (!activeWorkspace.value || transferBusy.value) return
  transferBusy.value = true
  transferError.value = ''
  try {
    const blob = await exportWorkspace(activeWorkspace.value)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'union-workspace-' + Date.now() + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10000)
  } catch {
    transferError.value = '未能导出。请检查本地资料、引用和备份大小（上限 32 MiB）。'
  } finally {
    transferBusy.value = false
  }
}

async function previewWorkspace() {
  const file = backupInput.value?.files?.[0]
  if (!file || transferBusy.value) return
  backupInput.value!.value = ''
  transferBusy.value = true
  backupPreview.value = null
  transferError.value = ''
  try {
    if (file.size > backupLimit) throw new Error('oversize')
    backupPreview.value = parseBackup(await file.text())
  } catch {
    transferError.value = '文件过大、格式或校验有误，未导入。请选择有效的工作区备份。'
  } finally {
    transferBusy.value = false
  }
}

async function confirmWorkspace() {
  if (!backupPreview.value || transferBusy.value) return
  transferBusy.value = true
  transferError.value = ''
  try {
    const restored = await importWorkspace(backupPreview.value, session)
    reloadWorkspace(restored.id)
  } catch {
    transferError.value = '导入失败。请检查存储空间并重新加载，原工作区未被替换。'
    transferBusy.value = false
  }
}

function handleSwitchWorkspace(id: string) {
  const next = JSON.parse(JSON.stringify(session)) as typeof session
  if (switchWorkspaceEntry(next, id)) void switchToSession(next)
}

function handleCreateWorkspace() {
  const name = newWorkspaceName.value.trim()
  if (!name) return
  const next = JSON.parse(JSON.stringify(session)) as typeof session
  createWorkspaceEntry(next, { name, kind: 'local' })
  void switchToSession(next)
}

function handleRemoveWorkspace(id: string) {
  if (session.activeWorkspaceId === id) {
    const next = JSON.parse(JSON.stringify(session)) as typeof session
    if (removeWorkspaceEntry(next, id)) void switchToSession(next)
  } else if (removeWorkspaceEntry(session, id)) {
    pushTask('移除工作区', 'completed', id)
  }
}

// ---------- 键盘导航与快捷键 ----------

const navButtonRefs = new Map<number, HTMLElement>()
function setNavRef(idx: number, el: unknown) {
  if (el instanceof HTMLElement) navButtonRefs.set(idx, el)
  else navButtonRefs.delete(idx)
}

function handleNavKeydown(event: KeyboardEvent, idx: number) {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    const next = (idx + 1) % WORKBENCH_PRIMARY_NAV.length
    navButtonRefs.get(next)?.focus()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    const prev = (idx - 1 + WORKBENCH_PRIMARY_NAV.length) % WORKBENCH_PRIMARY_NAV.length
    navButtonRefs.get(prev)?.focus()
  }
}

function handleTabKeydown(event: KeyboardEvent, idx: number, tabId: string) {
  const tabs = activeWorkspaceState.value.openTabs
  if (event.key === 'ArrowRight') {
    event.preventDefault()
    if (tabs.length > 0) {
      void selectDocumentTab(tabs[(idx + 1) % tabs.length].id)
    }
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    if (tabs.length > 0) {
      void selectDocumentTab(tabs[(idx - 1 + tabs.length) % tabs.length].id)
    }
  } else if (event.key === 'Delete') {
    event.preventDefault()
    void handleCloseTab(tabId)
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function letterFromKeyEvent(event: KeyboardEvent): string {
  const m = /^Key([A-Z])$/.exec(event.code)
  if (m) return m[1].toLowerCase()
  return event.key.toLowerCase()
}

function digitFromKeyEvent(event: KeyboardEvent): number | null {
  if (/^[1-9]$/.test(event.key)) return Number(event.key)
  const m = /^Digit([1-9])$/.exec(event.code)
  return m ? Number(m[1]) : null
}

function handleWorkbenchKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return

  const key = letterFromKeyEvent(event)
  const mod = event.ctrlKey || event.metaKey

  // Ctrl/Cmd + K or F1: 唯一命令面板入口
  if ((mod && !event.altKey && key === 'k') || event.key === 'F1') {
    event.preventDefault()
    event.stopImmediatePropagation()
    commandPaletteOpen.value = !commandPaletteOpen.value
    return
  }

  // Escape 按优先级逐层收敛弹窗与抽屉
  if (event.key === 'Escape') {
    if (commandPaletteOpen.value) {
      event.preventDefault()
      event.stopImmediatePropagation()
      commandPaletteOpen.value = false
      return
    }
    if (workspaceModalOpen.value) {
      event.preventDefault()
      event.stopImmediatePropagation()
      workspaceModalOpen.value = false
      return
    }
    if (moduleManagerOpen.value) {
      event.preventDefault()
      event.stopImmediatePropagation()
      moduleManagerOpen.value = false
      return
    }
    if (shortcutsOpen.value) {
      event.preventDefault()
      event.stopImmediatePropagation()
      shortcutsOpen.value = false
      return
    }
    if (noticesOpen.value) {
      event.preventDefault()
      event.stopImmediatePropagation()
      noticesOpen.value = false
      return
    }
    if (settingsOpen.value) {
      event.preventDefault()
      event.stopImmediatePropagation()
      settingsOpen.value = false
      return
    }
    if (newTabMenuOpen.value) {
      event.preventDefault()
      event.stopImmediatePropagation()
      newTabMenuOpen.value = false
      return
    }
    if (session.taskDrawerOpen) {
      event.preventDefault()
      event.stopImmediatePropagation()
      session.taskDrawerOpen = false
      return
    }
    if (session.rightDrawerOpen) {
      event.preventDefault()
      event.stopImmediatePropagation()
      session.rightDrawerOpen = false
      return
    }
    return
  }

  if (mod && !event.altKey && key === 'b') {
    event.preventDefault()
    event.stopImmediatePropagation()
    toggleNavCollapsed()
    return
  }

  if (mod && !event.altKey && key === 'j') {
    event.preventDefault()
    event.stopImmediatePropagation()
    session.taskDrawerOpen = !session.taskDrawerOpen
    return
  }

  if (event.altKey && !mod && key === 'h') {
    event.preventDefault()
    event.stopImmediatePropagation()
    goHome()
    return
  }

  if (event.altKey && !mod && key === 'w') {
    event.preventDefault()
    event.stopImmediatePropagation()
    void closeActiveTab()
    return
  }

  if (isEditableTarget(event.target)) return

  if (event.ctrlKey && event.altKey && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
    event.preventDefault()
    event.stopImmediatePropagation()
    const cycled = cycleDocumentTab(session, event.key === 'ArrowRight' ? 1 : -1)
    if (cycled?.kind === 'mindmap') void loadMindMapIntoStore(cycled.docId)
    return
  }

  const tabDigit = event.altKey && !mod ? digitFromKeyEvent(event) : null
  if (tabDigit !== null) {
    const idx = tabDigit - 1
    const target = activeWorkspaceState.value.openTabs[idx]
    if (target) {
      event.preventDefault()
      event.stopImmediatePropagation()
      void selectDocumentTab(target.id)
    }
  }
}

// ---------- 命令面板条目 ----------

const commandItems = computed<WorkbenchCommandItem[]>(() => {
  const items: WorkbenchCommandItem[] = [
    {
      id: 'go-home',
      category: '导航',
      label: '打开工作台首页 / 最近文档',
      shortcut: 'Alt+H',
      keywords: 'home launcher recent empty',
      run: () => goHome(),
    },
    {
      id: 'new-mindmap',
      category: '新建',
      label: '新建思维导图 (UniMap)',
      keywords: 'mindmap unimap new',
      run: () => void createNewMindMap(),
    },
    {
      id: 'new-table',
      category: '新建',
      label: '新建表格数据集 (UniData · 不建导图)',
      keywords: 'table dataset unidata new',
      run: () => void createNewTable(),
    },
    {
      id: 'new-literature',
      category: '新建',
      label: '新建文献摘录 (UniPapers · 不建导图)',
      keywords: 'literature paper excerpt unipapers new',
      run: () => void createNewLiterature(),
    },
    {
      id: 'sample-mindmap',
      category: '样本',
      label: '打开导图样本',
      keywords: 'sample mindmap example',
      run: () => void openSampleDocument('mindmap'),
    },
    {
      id: 'sample-table',
      category: '样本',
      label: '打开表格样本 (不强制创建导图)',
      keywords: 'sample table dataset example',
      run: () => void openSampleDocument('table'),
    },
    {
      id: 'sample-literature',
      category: '样本',
      label: '打开文献样本 (不强制创建导图)',
      keywords: 'sample literature paper example',
      run: () => void openSampleDocument('literature'),
    },
    {
      id: 'import-file',
      category: '文件',
      label: '导入本地文件 (.um / .olook / .json / .md / .xmind)',
      keywords: 'import open file',
      run: () => triggerFileImport(),
    },
    {
      id: 'workspace-switch',
      category: '工作区',
      label: '切换或新建工作区',
      keywords: 'workspace switch create',
      run: () => { workspaceModalOpen.value = true },
    },
    {
      id: 'gateway-settings',
      category: '网关',
      label: '配置 UniGateway 连接与 Token',
      keywords: 'gateway url token connect',
      run: () => openSettingsModal(),
    },
    {
      id: 'toggle-nav',
      category: '视图',
      label: session.navCollapsed ? '展开左侧模块导航' : '收起左侧模块导航',
      shortcut: 'Ctrl/Cmd+B',
      run: () => toggleNavCollapsed(),
    },
    {
      id: 'toggle-tasks',
      category: '视图',
      label: session.taskDrawerOpen ? '收起选区与任务区' : '展开选区与任务区',
      shortcut: 'Ctrl/Cmd+J',
      run: () => { session.taskDrawerOpen = !session.taskDrawerOpen },
    },
    {
      id: 'close-tab',
      category: '标签',
      label: '关闭当前文档标签',
      shortcut: 'Alt+W',
      run: () => void closeActiveTab(),
    },
    {
      id: 'cycle-theme',
      category: '外观',
      label: `切换外观主题 (当前: ${themeLabel.value})`,
      keywords: 'theme light dark fresh',
      run: () => cycleTheme(),
    },
    {
      id: 'open-shortcuts',
      category: '帮助',
      label: '查看工作台快捷键指南',
      run: () => { shortcutsOpen.value = true },
    },
    {
      id: 'open-notices',
      category: '关于',
      label: '查看 OneLook 署名与开源许可',
      keywords: 'onelook license attribution mit',
      run: () => { noticesOpen.value = true },
    },
  ]

  for (const mod of UNION_MODULES_CATALOG) {
    items.push({
      id: `mod-${mod.id}`,
      category: '模块',
      label: `打开模块: ${mod.label}`,
      description: `${mod.extensionId} · ${moduleStateLabel(mod)}`,
      keywords: `${mod.id} ${mod.extensionId} ${mod.categoryLabel}`,
      run: () => void openModuleEntry(mod.id),
    })
  }

  items.push(
    {
      id: 'workflow-data',
      category: '跨模块工作流',
      label: '打开数据与创作联合工作台 (UniStorage / UniData / UniMap / UniDit)',
      keywords: 'workflow data unique unistorage unidata unimap unidit',
      run: () => void openModuleEntry('unistorage', { preferWorkflowStage: true }),
    },
    {
      id: 'workflow-research',
      category: '跨模块工作流',
      label: '打开文献检索与复习工作台 (UniSearch / UniPapers / UniAnki)',
      keywords: 'workflow research unisearch unipapers unianki',
      run: () => void openModuleEntry('unisearch', { preferWorkflowStage: true }),
    },
  )

  return items
})

// ---------- Gateway 控制逻辑（保留既有兼容） ----------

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
  const taskId = pushTask('连接 UniGateway', 'running', formUrl.value.trim() || DEFAULT_GATEWAY_URL)
  try {
    const ok = await gatewayVol.connect({
      url: formUrl.value.trim() || DEFAULT_GATEWAY_URL,
      token: formToken.value.trim(),
      workspaceId: session.activeWorkspaceId,
      persist: true,
    })
    resetVolBackend()
    if (ok) {
      await verifyRpcAuth()
      refreshActivePanel()
      finishTask(taskId, 'completed', activeVaultLabel.value)
    } else {
      finishTask(taskId, 'failed', gatewayLastError.value ?? '连接失败')
    }
  } finally {
    connecting.value = false
  }
}

async function quickReconnect() {
  connecting.value = true
  const taskId = pushTask('重连 UniGateway', 'running')
  try {
    const ok = await gatewayVol.connect({
      url: gatewayUrl.value || DEFAULT_GATEWAY_URL,
      token: gatewayToken.value,
      workspaceId: session.activeWorkspaceId,
      persist: false,
    })
    resetVolBackend()
    if (ok) {
      await verifyRpcAuth()
      refreshActivePanel()
      finishTask(taskId, 'completed', activeVaultLabel.value)
    } else {
      finishTask(taskId, 'failed', gatewayLastError.value ?? '未连接')
    }
  } finally {
    connecting.value = false
  }
}

function handleDisconnect() {
  gatewayVol.disconnect()
  resetVolBackend()
  authWarning.value = null
  pushTask('断开 UniGateway，切换离线模式', 'completed')
}

async function handleSyncPointers() {
  if (!gatewayConnected.value || syncingPointers.value) return
  syncingPointers.value = true
  const taskId = pushTask('同步 Vault Pointer Kernel', 'running')
  try {
    const res = await gatewayVol.syncPointers()
    const summary = `目录 ${res.dirsSynced} · 文件 ${res.filesSynced} · 新增 ${res.created}`
    showSyncToast(`指针已同步：${summary}`)
    finishTask(taskId, 'completed', summary)
    if (session.rightDrawerOpen && session.activePanelId === 'pointer') {
      refreshActivePanel()
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    showSyncToast(`同步失败：${msg}`, true)
    finishTask(taskId, 'failed', msg)
  } finally {
    syncingPointers.value = false
  }
}

function refreshActivePanel() {
  if (!session.rightDrawerOpen || !gatewayConnected.value) return
  panelRef.value?.refresh?.()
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

// ---------- 会话持久化与跨组件同步 ----------

watch(
  session,
  () => {
    saveWorkbenchSession(session)
  },
  { deep: true },
)

// 当 MindMapCanvas 完成初次挂载 loadSavedDocument 时，确保不被覆盖回非当前标签文档
watch(initialLoadDone, (done) => {
  if (!done) return
  const tab = activeTab.value
  if (tab?.kind === 'mindmap') {
    const mapStore = useMapStore()
    if (mapStore.document.id !== tab.docId) {
      void loadMindMapIntoStore(tab.docId)
    }
  }
})

// 同步数据集 / 文献改名到已打开标签标题
watch(
  () => dsStore.datasets.map(d => `${d.id}:${d.name}`).join('|'),
  () => {
    for (const tab of activeWorkspaceState.value.openTabs) {
      if (tab.kind !== 'table') continue
      const ds = dsStore.byId(tab.docId)
      if (ds && ds.name !== tab.title) tab.title = ds.name
    }
  },
)

watch(
  () => litStore.excerpts.map(e => `${e.id}:${e.name}`).join('|'),
  () => {
    for (const tab of activeWorkspaceState.value.openTabs) {
      if (tab.kind !== 'literature') continue
      const ex = litStore.byId(tab.docId)
      if (ex && ex.name !== tab.title) tab.title = ex.name
    }
  },
)

function handleDocSavedEvent(e: Event) {
  const detail = (e as CustomEvent<{ id?: string; doc?: { name?: string } }>).detail
  if (!detail?.id) return
  const tab = activeWorkspaceState.value.openTabs.find(t => t.kind === 'mindmap' && t.docId === detail.id)
  if (tab && detail.doc?.name) {
    tab.title = detail.doc.name
  }
  pushTask('保存文档', 'completed', detail.doc?.name ?? detail.id)
}

function handleGlobalClickCloseMenu(e: MouseEvent) {
  const target = e.target as HTMLElement | null
  if (newTabMenuOpen.value && !target?.closest('.new-tab-wrap')) {
    newTabMenuOpen.value = false
  }
}

onMounted(async () => {
  window.addEventListener('keydown', handleWorkbenchKeydown, { capture: true })
  window.addEventListener('onelook:doc-saved', handleDocSavedEvent)
  document.addEventListener('click', handleGlobalClickCloseMenu)

  // 同步当前会话工作区到 gatewayBusinessSession 并探测 Gateway（不阻塞离线启动）
  if (activeWorkspace.value && activeWorkspace.value.id !== 'ws-local-default') {
    syncGatewayWorkspaceScope(activeWorkspace.value)
  }
  void gatewayVol.probe()

  // URL 查询直达（可选 ?sample=table|literature|mindmap 或 ?module=unichem）
  const params = new URLSearchParams(window.location.search)
  const qSample = params.get('sample')
  const qModule = params.get('module')
  if (qModule) {
    await openModuleEntry(qModule)
    return
  }
  if (qSample === 'mindmap' || qSample === 'table' || qSample === 'literature') {
    await openSampleDocument(qSample)
    return
  }

  // 会话恢复（仅按当前已恢复的标签按需加载对应存储，不强制创建导图）
  const restored = activeTab.value
  if (restored) {
    pushTask('恢复上次工作台会话', 'completed', `${tabKindLabel(restored.kind)} · ${restored.title}`)
    if (restored.kind === 'mindmap') {
      await loadMindMapIntoStore(restored.docId)
    } else if (restored.kind === 'table') {
      await dsStore.load()
    } else if (restored.kind === 'literature') {
      await litStore.load()
    }
    await nextTick()
  } else if (activeWorkspaceState.value.activeNavId === 'unidata') {
    await dsStore.load()
  } else if (activeWorkspaceState.value.activeNavId === 'unipapers') {
    await litStore.load()
  } else if (activeWorkspaceState.value.activeNavId !== 'home') {
    const navMod = findModuleDescriptor(activeWorkspaceState.value.activeNavId)
    if (navMod) {
      await openModuleEntry(navMod.id)
    }
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleWorkbenchKeydown, { capture: true } as EventListenerOptions)
  window.removeEventListener('onelook:doc-saved', handleDocSavedEvent)
  document.removeEventListener('click', handleGlobalClickCloseMenu)
  void panelRegistry.dispose()
})
</script>

<style scoped>
.draft-banner {
  background: #fff3d6;
  color: #7c2d12;
  padding: 8px 12px;
  display: flex;
  gap: 12px;
  align-items: center;
  font-size: 13px;
}
.draft-banner button { text-decoration: underline; }
.desktop-shell {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #1f2937);
}

.workbench-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 40px;
  padding: 0 10px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f8fafc);
  font-size: 12px;
  z-index: 45;
}

.bar-left,
.bar-right {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.brand-badge {
  font-weight: 700;
  font-size: 12.5px;
  letter-spacing: 0.01em;
  color: var(--color-primary, #2563eb);
  white-space: nowrap;
}

.workspace-btn {
  max-width: 180px;
}

.ws-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.command-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg, #ffffff);
  color: var(--color-text-secondary, #6b7280);
  font-size: 11.5px;
  cursor: pointer;
  min-width: 210px;
}

.command-trigger:hover {
  border-color: var(--color-primary, #2563eb);
  color: var(--color-text, #1f2937);
}

.command-trigger kbd {
  margin-left: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg-secondary, #f3f4f6);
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
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #374151);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}

.bar-btn:hover:not(:disabled) {
  border-color: var(--color-primary, #2563eb);
  color: var(--color-primary, #2563eb);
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
  max-width: 220px;
}

.sync-toast.error {
  color: #dc2626;
}

/* 标签栏 */
.workbench-tabs-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 10px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg, #ffffff);
  z-index: 42;
}

.home-tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--color-text-secondary, #4b5563);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  flex-shrink: 0;
}

.home-tab-btn:hover {
  background: var(--color-bg-secondary, #f3f4f6);
  color: var(--color-text, #111827);
}

.home-tab-btn.active {
  background: rgba(37, 99, 235, 0.1);
  border-color: rgba(37, 99, 235, 0.35);
  color: var(--color-primary, #2563eb);
}

.tabs-scroll {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
}

.tabs-scroll::-webkit-scrollbar {
  display: none;
}

.doc-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: var(--color-bg-secondary, #f9fafb);
  color: var(--color-text-secondary, #4b5563);
  font-size: 11.5px;
  cursor: pointer;
  max-width: 220px;
  flex-shrink: 0;
}

.doc-tab.active {
  background: var(--color-bg, #ffffff);
  border-color: var(--color-primary, #2563eb);
  color: var(--color-text, #111827);
  font-weight: 600;
}

.tab-icon.mind { color: #2563eb; }
.tab-icon.table { color: #059669; }
.tab-icon.lit { color: #d97706; }

.doc-tab-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-tab-kind {
  font-size: 10px;
  padding: 0 4px;
  border-radius: 4px;
  background: rgba(107, 114, 128, 0.12);
  color: var(--color-text-secondary, #6b7280);
}

.doc-tab-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text-secondary, #6b7280);
  cursor: pointer;
}

.doc-tab-close:hover {
  background: rgba(239, 68, 68, 0.15);
  color: #dc2626;
}

.new-tab-wrap {
  position: relative;
  flex-shrink: 0;
}

.quick-menu {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 4px;
  min-width: 205px;
  padding: 5px;
  border-radius: 8px;
  border: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg, #ffffff);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.16);
  z-index: 200;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.quick-menu button {
  border: none;
  background: transparent;
  color: var(--color-text, #1f2937);
  padding: 6px 9px;
  border-radius: 5px;
  text-align: left;
  font-size: 12px;
  cursor: pointer;
}

.quick-menu button:hover {
  background: var(--color-bg-secondary, #f3f4f6);
}

.menu-sep {
  height: 1px;
  background: var(--color-border, #e5e7eb);
  margin: 3px 0;
}

/* 主体布局 */
.desktop-body {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.module-nav-rail {
  width: 204px;
  flex-shrink: 0;
  border-right: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f8fafc);
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  overflow-y: auto;
}

.nav-section-label {
  font-size: 10.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--color-text-secondary, #6b7280);
  padding: 2px 6px 4px;
}

.nav-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--color-text, #1f2937);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.nav-item:hover,
.nav-item:focus-visible {
  background: var(--color-bg, #ffffff);
  outline: none;
}

.nav-item.active {
  background: rgba(37, 99, 235, 0.1);
  border-color: rgba(37, 99, 235, 0.3);
  color: var(--color-primary, #2563eb);
  font-weight: 600;
}

.nav-item.disabled {
  opacity: 0.65;
}

.nav-item-badge {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--color-bg, #ffffff);
  border: 1px solid var(--color-border, #e5e7eb);
  color: var(--color-text-secondary, #6b7280);
}

.nav-divider {
  height: 1px;
  background: var(--color-border, #e5e7eb);
  margin: 6px 0;
}

.nav-catalog-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 6px;
  border: none;
  background: transparent;
  color: var(--color-text-secondary, #4b5563);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.nav-catalog-toggle .rotated {
  transform: rotate(180deg);
}

.nav-catalog-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-top: 2px;
}

.catalog-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 4px 7px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--color-text-secondary, #4b5563);
  font-size: 11px;
  cursor: pointer;
  text-align: left;
}

.catalog-item:hover {
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #1f2937);
}

.catalog-item.active {
  background: rgba(37, 99, 235, 0.1);
  color: var(--color-primary, #2563eb);
}

.catalog-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.catalog-state {
  font-size: 10px;
  opacity: 0.85;
  flex-shrink: 0;
}

.main-stage {
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow: hidden;
  position: relative;
}

.canvas-host {
  width: 100%;
  height: 100%;
  overflow: hidden;
}

/* 当通过 DesktopShell 打开导图时，隐藏 App.vue 自带的重复顶部 TabBar */
.canvas-host :deep(.app-container > .tab-bar) {
  display: none;
}

.mindmap-missing {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px;
  color: var(--color-text-secondary, #4b5563);
}

.missing-doc-actions {
  display: flex;
  gap: 8px;
}

/* 右侧辅助抽屉 */
.workbench-drawer {
  width: 400px;
  max-width: 44vw;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg, #ffffff);
  z-index: 35;
}

.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 12px;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f9fafb);
}

.drawer-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
}

.drawer-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.drawer-panel-tabs {
  display: flex;
  gap: 3px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f9fafb);
  overflow-x: auto;
}

.module-tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--color-text-secondary, #4b5563);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.module-tab.active {
  background: #2563eb;
  color: #ffffff;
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

/* 任务与选区抽屉 */
.task-drawer {
  border-top: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f8fafc);
  padding: 10px 14px;
  max-height: 190px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.task-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
}

.task-drawer-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.task-drawer-body {
  display: grid;
  grid-template-columns: 280px 1fr;
  gap: 12px;
  min-height: 0;
  overflow: hidden;
}

.selection-detail-box,
.task-list-box {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 8px;
  background: var(--color-bg, #ffffff);
  padding: 8px 10px;
  font-size: 11.5px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sub-cap {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--color-text-secondary, #6b7280);
  text-transform: uppercase;
}

.task-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.task-badge {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}

.task-badge.failed {
  background: rgba(239, 68, 68, 0.14);
  color: #b91c1c;
}

.task-badge.running {
  background: rgba(37, 99, 235, 0.14);
  color: #2563eb;
}

.task-detail,
.task-empty {
  color: var(--color-text-secondary, #6b7280);
}

/* 底部选区与任务条 */
.selection-task-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  height: 28px;
  padding: 0 12px;
  flex-shrink: 0;
  border-top: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg-secondary, #f8fafc);
  font-size: 11px;
}

.stb-left,
.stb-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.stb-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stb-dim {
  color: var(--color-text-secondary, #6b7280);
}

.stb-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text-secondary, #4b5563);
  font-size: 11px;
  cursor: pointer;
}

.stb-btn:hover {
  background: var(--color-bg, #ffffff);
  border-color: var(--color-border, #d1d5db);
  color: var(--color-text, #1f2937);
}

.attr-pill {
  font-weight: 500;
}

/* Modals */
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2200;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}

.modal-card {
  width: 100%;
  max-width: 480px;
  border-radius: 10px;
  border: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #111827);
  box-shadow: 0 18px 40px rgba(0, 0, 0, 0.22);
  overflow: hidden;
}

.modal-card.wide {
  max-width: 680px;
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

.module-list-scroll {
  max-height: 64vh;
  overflow-y: auto;
}

.mod-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 10px;
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 8px;
  background: var(--color-bg-secondary, #f9fafb);
}

.mod-row-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12.5px;
}

.mod-row-head code {
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.mod-row-desc {
  margin: 4px 0 0;
  font-size: 11.5px;
  color: var(--color-text-secondary, #4b5563);
}

.mod-row-ops {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}

.mod-badge {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
}

.mod-badge.ready { background: rgba(16, 185, 129, 0.14); color: #047857; }
.mod-badge.gateway { background: rgba(37, 99, 235, 0.12); color: #2563eb; }
.mod-badge.pending { background: rgba(245, 158, 11, 0.15); color: #b45309; }
.mod-badge.disabled { background: rgba(239, 68, 68, 0.14); color: #b91c1c; }

.ws-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ws-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--color-border, #e5e7eb);
}

.ws-row.active {
  border-color: var(--color-primary, #2563eb);
  background: rgba(37, 99, 235, 0.06);
}

.ws-select-btn {
  flex: 1;
  border: none;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.5px;
}

.ws-select-btn span {
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.ws-transfer {
  border-top: 1px solid var(--color-border, #e5e7eb);
  padding-top: 12px;
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.ws-transfer p { margin: 6px 0 10px; }
.ws-transfer [role=alert] { color: var(--color-danger, #c2410c); }
.ws-create-box {
  display: flex;
  gap: 8px;
}

.ws-create-box .field-input {
  flex: 1;
}

.shortcut-list {
  gap: 8px;
}

.shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
}

.shortcut-row kbd {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 4px;
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg-secondary, #f3f4f6);
}

.notice-p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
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
.danger-btn,
.mini-btn,
.danger-mini-btn {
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

.secondary-btn,
.mini-btn {
  border: 1px solid var(--color-border, #d1d5db);
  background: var(--color-bg, #ffffff);
  color: var(--color-text, #374151);
}

.mini-btn {
  padding: 3px 8px;
  font-size: 11px;
}

.danger-btn,
.danger-mini-btn {
  border: 1px solid rgba(239, 68, 68, 0.35);
  background: rgba(239, 68, 68, 0.08);
  color: #dc2626;
}

.danger-mini-btn {
  padding: 3px 8px;
  font-size: 11px;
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
