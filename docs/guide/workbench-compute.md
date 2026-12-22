# Union 独立工作台计算与任务模块指南（`#131` / `OPEN-10.g`）

> 实现单：**#131** (`[OPEN-10.g]`) · 独立验收：**#111** (`[R1.10]`) · 依赖基线：**#126**、**#127**

本文说明 Union Standalone Workbench 中 **UniLab**、**UniTime** 与 **UniManager** 三个计算与任务模块的适配器、运行时隔离、受控执行与离线对账实现。

## 1. 模块边界与文件清单

- `apps/unimap-desktop/desktop/modules/compute/types.ts`：
  - 工作区隔离存储 `createWorkspaceScopedStorage`（按 `(instanceKey, workspaceId, moduleId)` 分区并拒绝密钥/凭据键名）、业务会话授权守卫 `assertComputeSessionAuthorized`、特权宿主注入拦截 `assertSafeComputeInput` 与 `#126` `OfflineDocumentMirror` 读写封装。
- `apps/unimap-desktop/desktop/modules/compute/unilab.ts`：
  - `UniLabRuntime` 与 `createUniLabSubpluginModule`（`union.unilab`）。
- `apps/unimap-desktop/desktop/modules/compute/unitime.ts`：
  - `UniTimeRuntime` 与 `createUniTimeSubpluginModule`（`union.unitime`）。
- `apps/unimap-desktop/desktop/modules/compute/unimanager.ts`：
  - `UniManagerRuntime` 与 `createUniManagerSubpluginModule`（`union.unimanager`）。
- `apps/unimap-desktop/desktop/modules/compute/ComputeWorkbenchPanel.vue`：
  - 可移植 Vue 3 面板组件，承接计算单元、计时单次结算与任务/里程碑离线历史只读视图。
- `apps/unimap-desktop/desktop/modules/compute/index.ts`：
  - 统一导出与 `registerComputeBatchModules(runtime, options)`（复用 `#127` `WorkbenchAdapterRuntime` 与 `@uni/subplugin-sdk`）。
- `tests/workbenchBatch131.test.ts`：
  - 覆盖 `#127` 双宿主按需加载、真实 `UniFlowEngine`（QuickJS）执行对账、多窗口 `UniTime` 单次结算与 `UniManager` 离线可读/陈旧编辑冲突拦截。

## 2. 核心行为与安全保证

### 2.1 UniLab（固定修订代码格与零本机终端旁路）

- **固定修订约束**：仅允许 `formatKind === 'code'` 且 `revision` 为正整数的单元格提交；`revision: 'live'`、`0`、负数或非代码格在提交前即被拦截（`PINNED_REVISION_REQUIRED` / `INVALID_INPUT`）。
- **预览不触发执行**：`previewCell()` 仅保存本地预览草稿，绝不向 `UniFlowEngine` 发起提交或执行。
- **零本机 shell / MatrixRunner 旁路**：`UniFlowEngine` 离线、未授权或能力被宿主策略回收时立即拒绝执行（`FLOW_ENGINE_UNAVAILABLE`），`executeLocalShellBypass()` 与 `unilab.localTerminal` 命令恒抛 `FORBIDDEN`。
- **退出重开按 `operationId` 对账**：基于 `#126` `DeskOperationManager`，`dispose()` 仅释放视图且不取消后端任务；重开后调用 `reopenAndReconcileAll()` / `reconcileOperation(operationId)` 通过 `flow.status` / `flow.reconcile` / `lab.findResult` 找回结果，不重复提交执行；重复复用同 `operationId` 携带不同输入拦截为 `OPERATION_CONFLICT`。
- **离线历史可读**：执行回执与脱敏输出同步镜像至 `#126` `OfflineDocumentMirror`，在执行端离线后仍可按工作区只读查阅。

### 2.2 UniTime（跨窗口单次结算与工作区隔离）

- **跨多窗口/标签单次结算**：对同一 `(instanceKey, workspaceId, sessionId, slotIndex, segmentId)` 生成确定性 `settlementId`。并发或先后在多窗口调用 `autoAdvanceIfComplete()` / `settleSegment()` / `stopAndSettle()` 时，通过进程内并发门控、工作区共享存储租约锁（`settlement-ledger:v1`）、`DeskOperationManager` 去重及网关 `idempotencyKey` 四重防线保证 `settlementCount === 1`，绝不双倍记账。
- **工作区隔离与离线可读**：不同 `workspaceId` 拥有完全独立的计时状态、活动树、时间表与结算账本；网关断开时通过 `OfflineDocumentMirror` 保留全部历史记录与统计读数。

### 2.3 UniManager（任务/里程碑状态同步、离线历史与陈旧编辑冲突检测）

- **状态同步与离线可读**：`syncState()` 同步项目任务、里程碑与历史轨迹并写入 `OfflineDocumentMirror`；网关断开后自动回退只读离线镜像（`connected: false, offlineReadOnly: true`），历史任务、里程碑与变更轨迹仍可完整阅读，同时阻断离线写回（`OFFLINE_READ_ONLY`）并保留草稿。
- **陈旧编辑冲突检测**：接入 `#126` `CrossWindowRevisionCoordinator` 与远端版本/摘要校验；当其他窗口或外部客户端（如 VS Code）推进版本后，旧基线窗口发起 `updateTaskState()` / `updateMilestone()` 将被拦截为 `STALE_EDIT_CONFLICT`，拒绝静默覆盖并保留本地未提交草稿，直至显式传入最新 `overwriteVersion` 解决冲突后才推进版本并清理草稿。
- **幂等建单与重开对账**：`createTaskIdempotent()` 基于 `DeskOperationManager` 与 `operationId` 持久化建单请求，退出重开后通过 `reconcileOperation()` 对账确认结果，杜绝重复建单。

## 3. 复现与验证命令

```sh
# 1. 构建工作区包
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 类型检查与生产构建独立工作台
pnpm --filter @uni/unimap-desktop typecheck && pnpm --filter @uni/unimap-desktop build

# 3. 运行 #131 专项测试与全量 Vitest
pnpm exec vitest run tests/workbenchBatch131.test.ts
pnpm exec vitest run --maxWorkers=3
```

## 4. 已知限制与回退方法

- **已知限制**：本批交付聚焦 `compute/`（`unilab`、`unitime`、`unimanager`）独立运行时、SDK 适配模块与可移植 Vue 面板；主外壳导航与面板注册表总装联调由 `#133` 在 Wave 4 统一接入（本次严守文件边界，未改动 `DesktopShell.vue`、`panels/registry.ts` 与 `scripts/ci/groups.json`）。
- **回退方法**：执行 `git revert <commit-sha>` 即可完整回退 `apps/unimap-desktop/desktop/modules/compute/`、`tests/workbenchBatch131.test.ts` 与 `docs/guide/workbench-compute.md`。
