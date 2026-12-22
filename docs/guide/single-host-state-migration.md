# 单宿主迁移状态保护、草稿隔离与凭据边界指南

对应 [OPEN-6.b · #95](https://github.com/Phenol1145/Union/issues/95)（父议题 [#70](https://github.com/Phenol1145/Union/issues/70)，评审 [#76](https://github.com/Phenol1145/Union/issues/76)），基于冻结基线 `#77`（`scripts/platform/single-host/v2-inventory.json`）与前端子插件 SDK `#78`（`@uni/subplugin-sdk`）。

- 迁移与隔离工具：[`scripts/platform/single-host/state-migration.mjs`](../../scripts/platform/single-host/state-migration.mjs)
- 正反例自动化测试：[`scripts/platform/single-host/state-migration.test.mjs`](../../scripts/platform/single-host/state-migration.test.mjs)

## 1. 四类状态分级矩阵（18 模块 · 61 配置键 · 51 项运行时状态触点）

主包 `union.union` **不能假定可直接读取另一扩展的 `workspaceState`、`globalState` 或 `SecretStorage`**。所有旧版状态按来源与安全边界划分为以下四类：

| 分类 (`disposition`) | 涵盖状态与基线定位 | 单宿主处理策略与缺失回退路径 |
| --- | --- | --- |
| **`inheritable`（可继承）** | 1. 18 个模块中 **60 项非敏感 `settings.json` 配置键**（保留历史前缀 `unidataset.*`、`unidoc.*`、`unimaterials.*`、`unistorage.*`、`uniconsole.*`、`unimcp.*`）；<br>2. `User/keybindings.json` 与 `User/keybindings.json.unikeys-bak`（保留非 `_unikeys` 用户自定义键位）；<br>3. 工作区 `.unimap/shortcuts.json`、`.unimap/unikeys.json`、`.unimap/type-editor-backups/**` 与全局 `$XDG_CONFIG_HOME/unimap/unikeys.json`；<br>4. 可读旧版 `globalStorage/union.unimap/{recovery-v1,type-drafts-v1}` 草稿 | 通过预检（`--preview`）与原子写入迁入新宿主隔离目录；保留旧副本直至确认写回；若旧 `userDataDir` 不在默认位置，提示用户手动指定旧配置目录或显式导入包 |
| **`explicit-export-import`（需显式导出导入）** | 旧扩展 ID 绑定的 VS Code Memento：`uniagents.connectedSlotIds`（`workspaceState`）、`unimap.activeWorkingDir`（`workspaceState`）、`uniidentity.localMounts` / `uniskills.localMounts` / `unitime.timeZone` / `unipapers.annotationRectsCache.v1`（`globalState`），以及缺失直接文件访问权限时的旧版 `globalStorage/<legacyExtId>` | 在旧版仍可运行时先导出无密钥 JSON 迁移包（`exportMigrationBundle`），再由单宿主导入到对应的 `(userId, workspaceId, moduleId)` 隔离槽位；旧扩展已缺失且无导出包时，降级提示用户重新选择本地挂载、时区或工作目录 |
| **`re-auth-required`（需重新授权）** | `union.uniagents` 的 `SecretStorage` 键（`11` 处触点：`uniagents.apiKey.${profileId}`、`uniagents.dshKey.${providerId}`）、配置中敏感旧键 `unimap.serverToken`（`61` 键中唯一敏感键），以及 UniGateway 作用域业务会话令牌 | **启动零探测、导出零明文、跨身份零复用、拒绝不阻塞**：导出包自动剔除并替换为 `[REDACTED_REAUTH_REQUIRED]`；仅在用户显式触发时请求重新授权，用户拒绝后仅该凭证槽保持未授权（`blocked: false`），不阻塞其他模块或非敏感配置 |
| **`non-auto-recoverable`（无法自动恢复）** | Webview 临时界面状态 `vscode.getState`/`setState`（`uniagents` 4 处、`unipapers` 2 处，共 `6` 处）、内存态模型缓存（`slotModelCache`）、未落盘到 `recovery-v1` 的旧扩展内存脏缓冲区 | 迁移时明确标注不可自动恢复，在单宿主重开面板后使用默认界面布局重建 |

## 2. 严格 `(user, workspace, module)` 存储隔离与同名文件消歧

1. **三元组哈希分槽**：`SubpluginIsolatedStorage` 将所有子插件持久化数据严格写入：
   `<stateRoot>/subplugins/<sha256(JSON.stringify([userId, workspaceId, moduleId]))>/<namespace>/<sha256(JSON.stringify([namespace, entryKey]))>.json`
   目录权限固定 `0o700`、文件权限固定 `0o600`，拒绝路径穿越（`..`、`/`、`\`、空字节）与符号链接（`lstatSync` 检查）。
2. **SDK 句柄锁定**：`bindModuleAccessor(boundScope, grantedCapabilities)` 校验 `storage.state` 能力并锁定调用方三元组，任何跨用户、跨工作区或跨模块的读写尝试均抛出 `ISOLATION_VIOLATION`。
3. **不同目录同名文件防撞**：兼容 `vscode-unimap/src/localDraft.ts`（`sha256([kind, scope, filePath])`）与 `typeDrafts.ts`（`sha256([endpoint, workspace])/sha256(typeId)`），显式导入草稿也按完整 `documentPath` 做 `sha256` 键控，确保 `/ws/dir-a/notes.um` 与 `/ws/dir-b/notes.um` 各自独立保存、互不覆盖。

## 3. 中断恢复、幂等重试、确认清理与回退

1. **写前日志与原子写入**：`executeStateMigration` 先清理残留 `.tmp-*` 文件、建立 `migrations/<planId>/journal.json` 并备份既有目标文件快照，再通过 `tmp -> fsync -> SHA-256 readback -> rename` 逐项落盘。
2. **幂等重试**：中途中断或写入失败后，**旧版源文件与草稿副本保持完整不动**；重试同一 `planId` 时校验已落盘目标 SHA-256，跳过已核验条目并续写未完成条目，无重复键位或重复记录。
3. **确认落盘后才清理草稿**：`confirmPersistAndCleanupDraft` 强制校验 `persistedConfirmed === true`、目标文档文件存在、目标内容 SHA-256 一致且草稿 `version` 未被并发改写，任一条件不满足则抛出 `UNVERIFIED_PERSIST` 或 `CONFLICT` 并保留草稿。
4. **可撤销回退**：`rollbackStateMigration` 依据 `journal.json` 与 `snapshots/` 原子恢复修改前的 `User/keybindings.json`、`keybindings.json.unikeys-bak`、`settings.json` 与隔离槽位状态，同时始终保留旧版源目录。

## 4. 凭据隔离边界（MockCredentialService）

- **零启动探测**：宿主的初始化、清单分类、迁移预览与执行全程不调用 `probeSystemKeychain`（`startupProbeCount === 0`）。
- **零明文导出**：`exportMigrationBundle` 与 `SubpluginIsolatedStorage.writeEntry` 均执行敏感模式扫描（`sk-*`、`Bearer *`、`token=`、`JWT`），禁止明文写入或导出。
- **跨身份零复用**：不同 `userId`、`workspaceId` 或 `moduleId` 互相读取凭据一律返回 `IDENTITY_MISMATCH`。
- **非阻塞拒签**：`requestReauth` 必须设置 `userInitiated: true`；用户拒绝授权返回 `{ status: 'reauth-declined', blocked: false }`，兄弟模块与非敏感配置完全不受影响。

## 5. 可复现 CLI 与测试命令

零外部依赖（Node 24 原生 ESM，全部在隔离临时目录运行，不读取真实用户配置或系统钥匙串）：

```sh
# 1. 输出 18 模块 / 61 配置键 / 51 状态触点分类清单
node scripts/platform/single-host/state-migration.mjs --classify --json

# 2. 干跑预览（不写入磁盘）
node scripts/platform/single-host/state-migration.mjs --preview \
  --user alice --workspace-id ws-1 \
  --legacy-user-data /tmp/isolated-legacy-userdata \
  --workspace /tmp/isolated-ws \
  --target-state /tmp/isolated-target-state --json

# 3. 执行隔离迁移并回退
node scripts/platform/single-host/state-migration.mjs --migrate \
  --user alice --workspace-id ws-1 \
  --legacy-user-data /tmp/isolated-legacy-userdata \
  --target-user-data /tmp/isolated-target-userdata \
  --target-state /tmp/isolated-target-state --plan-id plan-demo --json
node scripts/platform/single-host/state-migration.mjs --rollback \
  --target-state /tmp/isolated-target-state --plan-id plan-demo --json

# 4. 运行正反例自动化测试套件
node --test scripts/platform/single-host/state-migration.test.mjs
```

## 6. 已知限制与回退方式

1. **离线静态/文件级迁移边界**：在旧版扩展未被激活导出时，本工具无法跨进程调用旧扩展宿主内存中的 `ExtensionContext.workspaceState` / `globalState` API；对于该类 Memento 仅可通过显式导出 JSON 包导入，或在缺失时采用非阻塞的手动重配回退路径。
2. **模拟凭据服务**：按测试隔离规范，自动化测试使用 `MockCredentialService` 验证零启动探测、无明文导出与跨身份隔离，未读取 macOS Keychain、Windows Credential Manager 或 Linux Secret Service 真实密钥库。
3. **回退方式**：直接 `git revert` 本提交或删除 `scripts/platform/single-host/state-migration.mjs`、`scripts/platform/single-host/state-migration.test.mjs` 与 `docs/guide/single-host-state-migration.md`；运行时已执行迁移的目录可通过 `--rollback --target-state <dir> --plan-id <id>` 恢复至迁移前快照。
