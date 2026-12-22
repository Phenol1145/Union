# Union Workbench 业务会话、离线迁移与并发修订指南（#126）

> 实现单：**#126** (`OPEN-10.b`) · 独立验收：**#111** (`R1.10`)

## 1. 受限业务会话与实例隔离（`src/services/workbenchSession.ts`、`src/services/gatewayVol.ts`）

- **零 Node 原生依赖**：所有会话、脱敏与迁移逻辑均基于浏览器标准 API（`fetch`、`AbortController`、`localStorage`、纯 TS 同步 SHA-256），同时兼容独立桌面工作台（`@uni/unimap-desktop`）、VS Code Webview（`build:vscode`）与 Vitest。
- **按 `(instanceKey, workspaceId)` 隔离业务令牌**：
  - 业务令牌仅存储于 `union:gateway:business-token:v2:<sha256(instanceKey, workspaceId)>`，切换端口/网关实例或切换工作区时绝不复用上一个实例或工作区的令牌。
  - 状态机显式区分 `disconnected`、`connecting`、`connected`、`degraded`、`revoked`、`logged_out`、`switched`。
- **严禁管理凭据与 URL 泄露**：
  - 拒绝 `mgmt_*`、`admin_*`、`management-*`、`local-admin` 及非 `business-session` 令牌类型（抛出 `FORBIDDEN`）。
  - 拒绝从 URL Query（`?token=` / `?gatewayToken=`）、URL userinfo（`user:pass@host`）读取或写入业务令牌；`subscribeGatewayEvents()` 使用洁净的 `ws(s)://<host>/ws` 地址，绝不在 WebSocket URL 中拼接 `?token=`。
  - 拒绝连接 `/management`、`/console`、`/admin` 路径或复用管理台端口，并显式阻断业务视图调用管理端代签（`requestManagementSigning()` 恒抛 `FORBIDDEN`）。
  - `getSessionSnapshot()`、`exportDiagnostics()`、`gatewayLastError` 与异常消息统一经 `sanitizeWorkbenchText` / `sanitizeWorkbenchData` 脱敏，绝不输出令牌或 `/Users/...`、`/home/...`、`C:\Users\...` 个人路径。
- **撤权与在途请求中止**：
  - 调用 `gatewayVol.revokeSession()`、`switchWorkspace()`、`disconnect()` 或服务端返回 `401 UNAUTHORIZED` 时，立即递增会话代际、中止全部在途 `AbortController` 请求、关闭关联 WebSocket 订阅并清除受影响作用域令牌。

## 2. `.olook` / `.um` / IndexedDB 显式离线迁移与端口切换保护（`src/services/umFile.ts`、`src/services/offlineMigration.ts`、`src/services/db.ts`）

- **显式计划与用户取消**：
  - `resolveVol()` 不再静默将本地 IndexedDB 数据写入远端卷，仅统计待确认迁移数 `pendingOfflineMigrationCount`。
  - 通过 `planExplicitOfflineMigration()` / `OfflineMigrationManager.planMigration()` 只读扫描 `.olook`、`um` 与 `OneLookDB`（`documents`、`datasets`、`graphs`、`codeSlices`、`literature`），支持执行前取消（`confirmed: false`）与批量中途取消（`AbortSignal`），取消时已保留资料原封不动。
- **双重去重与冲突保护**：
  - 按 `(kind, id)` 与规范内容摘要（`canonicalContentDigest`）识别完全相同副本并标记 `skip-duplicate`；ID 冲突但内容不同时默认采用 `keep-both` 生成去重副本，绝不静默覆盖既有文档。
- **预迁移不可变备份与 SHA-256 校验回退**：
  - 每次执行迁移前先生成 `PreMigrationBackup`（含原始 `.olook`/`.um` 原文、IndexedDB 全量快照、目标现有 ID 列表与 `integritySha256`）。
  - 中断失败后可调用 `retryMigration()` 跳过已提交项进行幂等续传；需要回退时由 `rollbackMigration()` 校验 `integritySha256` 后移除本次新增目标条目并恢复本地快照。
- **端口切换与离线可读性**：
  - `OfflineDocumentMirror` 与 `OneLookDB` 在连接期间缓存已读/已保存文档，切换 Gateway 端口或断开连接后，先前资料仍可通过 `documentService.get()` / `getAll()` 离线读取与恢复。

## 3. 跨窗口修订冲突检测、草稿保留与后台作业按 `operationId` 对账（`src/services/db.ts`、`src/workflow/desk.ts`）

- **跨窗口修订冲突与草稿保留（`CrossWindowRevisionCoordinator`）**：
  - 打开或读取文档时记录基线修订号与规范摘要；若保存前检测到共享账本修订号已推进或远端内容已外部变更，立即阻断写入并抛出 `RevisionConflictError`（`REVISION_CONFLICT`），同时将当前窗口未保存内容持久化为 `ConflictDraftRecord`。
  - 仅在显式提供匹配的 `overwriteRevision` 且写入成功后才推进修订号并清理对应草稿。
- **后台作业退出重开与按操作号对账（`DeskOperationManager`）**：
  - 提交后台任务前先持久化 `{ operation, kind, inputHash, state: 'pending-submit' }`；若同一 `operation` 携带不同输入则拒绝为 `OPERATION_CONFLICT`。
  - 调用 `dispose()` 退出工作台视图时不会取消后台任务；重开后通过 `reopenAndReconcileAll()` / `reconcileOperation(operation)` 仅调用 `status({ operation })` 查询对账，绝不重复提交执行。

## 4. 验证与回退命令

```sh
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
pnpm run build
pnpm run build:vscode
pnpm --filter @uni/unimap-desktop typecheck && pnpm --filter @uni/unimap-desktop build
pnpm exec vitest run --maxWorkers=3
```

回退方法：
- Git 回退：`git revert <commit-sha>`
- 本地状态清理（仅测试/隔离环境）：清除 `localStorage` 中 `union:gateway:business-token:v2:*`、`union:workbench:migration:*`、`union:workbench:rev:*`、`union:workbench:draft:*`、`union:workbench:desk-operations:v1` 与 `union:workbench:offline-mirror:*`。
