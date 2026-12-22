# Union 2.0.0 升级对照与可逆迁移样本（`#134`）

本文档定义 Union `v2.0.0`（基线提交 `eb591d9d827809bdcde2fe52616fee65a1194c87`，旧工作区内核基线 `6e747ee29338a608371e8521404b27ef6719c003`）向 Union 2.1 升级的可重复合成状态样本、**继承 / 需确认 / 不可恢复**对照表、核验标准与可逆回退流程。

- 机器可读规则与场景定义位于 [`scripts/platform/upgrade-rehearsal/matrix.mjs`](../../scripts/platform/upgrade-rehearsal/matrix.mjs)
- 合成固件构建、摘要/回执校验与可逆回退工具位于 [`scripts/platform/upgrade-rehearsal/`](../../scripts/platform/upgrade-rehearsal/index.mjs)
- 原一体包安装方法与发行基线对照保持不变，参见 [`scripts/platform/START-HERE.md`](../../scripts/platform/START-HERE.md)、[`scripts/platform/package-release.mjs`](../../scripts/platform/package-release.mjs) 与 [`docs/guide/union-2.md`](./union-2.md)。

> **重要说明**：`v2.0.0` 一体包附带的两个受限业务视图（`unistorage.cell-picker` 与 `unimap.node-editor`）**不能**代表完整的 UniGateway 管理 UI 或独立 Union 工作台；2.1 分包安装与迁移必须在显式确认后独立开展。

---

## 1. 合成 `v2.0.0` 覆盖场景（7 个独立样本）

所有样本均在独立隔离临时目录生成，使用确定性合成 Ed25519 发布者密钥、合成 SHA-256 清单与合成任务回执，不读取真实用户 `~/.union`、个人 Vault 或系统钥匙串：

| 场景 ID | 覆盖状态 | 包含组件与关键状态 |
| --- | --- | --- |
| `blank-machine` | 空机环境 | 无已装引擎、无 `release/`、无快捷入口、无过期授权、无工作区数据 |
| `single-engine-data` | 单端已装（DataEngine） | `unidataengine@2.0.0`、`unistorage.cell-picker@2.0.0`、`data.sqlite`（含 `storage_resource_receipts`）、`release/` + Ed25519 `offline.json` + `SHA256SUMS` |
| `single-engine-flow` | 单端已装（FlowEngine） | `uniflowengine@2.0.0`、`jobs.sqlite`（含 `committed` 与中断态 `unknown` 任务回执）、`release/` + `SHA256SUMS` |
| `dual-engine` | 双端已装 | `unidataengine@2.0.0`（含 `1.99.0` `previous` 回退槽）、`uniflowengine@2.0.0`、两项 2.0.0 业务视图、跨库关联回执与 `trace/recent.json` |
| `legacy-shortcuts` | 旧快捷入口共存 | `@uni/uni-cli` 保留命令（`uni`、`ue`、`unidataengine`、`uniengine`）、`uni-state/{active-server.json,instances/<pid>.json}` 与 `unigateway-console` / `unigateway` / `UniGateway.command` |
| `expired-temp-grants` | 临时授权与会话过期 | 过期临时 `grant`、过期 `session-*.json`、过期 120s `/#<nonce>` 启动链接、陈旧 `console.json` 及死亡 PID 发现文件 |
| `existing-workspace-data` | 工作区已有数据 | 以上全部状态叠加 `.unimap/kernels.db`（`r1` 图修订、张量修订 `1`）、`document.um`、`source.md`（保留 CRLF 字节）、`products/old.um`、`local-draft.json` 与 `vaults.json` |

---

## 2. 继承 / 需确认 / 不可恢复对照表

下表与 `scripts/platform/upgrade-rehearsal/matrix.mjs` 中的 `MIGRATION_MATRIX` 保持 1:1 机器校验对齐：

| 规则 ID | 处置类别 | 状态与路径 | 是否可逆 | 升级前需备份 | 规则说明 |
| --- | --- | --- | --- | --- | --- |
| `INHERIT_PACKAGE_REGISTRY` | `inherit` | `state/packages/installed.sqlite`、`state/packages/objects/<slot>/` | 是 | 是 | 已验证的 `v2.0.0` 引擎与视图槽位（含 `previous` 回退槽和 `pinned` 标记）可作为升级基线继承 |
| `INHERIT_ENGINE_DATA_ROOTS` | `inherit` | `state/data/unidataengine/{data.sqlite,resources/}`、`state/data/uniflowengine/jobs.sqlite` | 是 | 是 | 资源快照/索引/收据（`storage_resource_receipts`）与任务历史/回执（`flow_jobs`、`flow_audit`）完整继承，禁止覆盖 |
| `INHERIT_WORKSPACE_DOCS_AND_KERNELS` | `inherit` | `workspace/.unimap/kernels.db`、`workspace/*.{um,md}`、`workspace/products/*.um`、`workspace/profile/local-draft.json`、`config-home/unimap/vaults.json` | 是 | 是 | 工作区文档、图/张量修订、局部草稿、Vault 注册表与制品按原字节与 SHA-256 继承 |
| `INHERIT_TRUST_AND_ENGINE_CONFIG` | `inherit` | `release/config.json`（`keys`、`engines`、`profiles`、`delegations`） | 是 | 是 | 受信任发布者 Ed25519 公钥、引擎配置、Profile 与委托白名单校验后继承 |
| `INHERIT_LEGACY_CLI_SHORTCUTS` | `inherit` | `shortcuts/bin/{uni,ue,unidataengine,uniengine,unigateway-console}`、`uni-state/{active-server.json,instances/<live-pid>.json}` | 是 | 否 | `uni`/`ue`/`unidataengine`/`uniengine` 独占归属 `@uni/uni-cli` 保持不变，`unigateway` 严禁抢占；`unigateway-console` 作为管理别名继承 |
| `INHERIT_TRACE_AUDIT_RING` | `inherit` | `state/trace/recent.json` | 是 | 否 | 加盐脱敏近期调用链诊断记录（最多 256 条）保留 `0700`/`0600` 权限继承 |
| `CONFIRM_RUNTIME_OR_SPLIT_UPGRADE` | `confirm-required` | `state/packages/installed.sqlite`、`release/offline.json` | 是 | 是 | 将 `2.0.0` 一体包或引擎升至 `2.1.0`，或加装可选管理 UI / Union 独立工作台，必须预览变更计划并确认 `planDigest` 与签名 |
| `CONFIRM_V2_BUSINESS_VIEWS_REPLACEMENT` | `confirm-required` | `state/packages/objects/<slot>/{view.js,manifest.json}` | 是 | 是 | `unistorage.cell-picker` 与 `unimap.node-editor` 为受限业务视图（非完整管理 UI/工作台）；替换、迁移或停用须用户确认 |
| `CONFIRM_REMOTE_AND_NEW_GRANTS` | `confirm-required` | `release/config.json#remote`、`state/grants` | 是 | 是 | 远端连接与 2.1 新界面所需业务授权须显式确认授予，升级过程绝不自动提权或扩大授权范围 |
| `CONFIRM_SQLITE_SCHEMA_MIGRATION` | `confirm-required` | `workspace/.unimap/kernels.db`、`state/data/unidataengine/data.sqlite` | 是 | 是 | 涉及 SQLite `PRAGMA user_version` 变更的迁移须先停写并备份 `before.sqlite`，且需传入独立 `confirmMigration` |
| `CONFIRM_ROLLBACK_TO_V2_BASELINE` | `confirm-required` | `baseline/`、`retained/`、`restored/` | 是 | 是 | 回退至 `v2.0.0` 基线须先停写、把升级后新增数据归档到 `retained/`，再还原到全新 `restored/` 目录 |
| `NON_RECOVERABLE_EXPIRED_TEMP_GRANTS` | `non-recoverable` | `state/sessions/temp-grants.json` | 否 | 否 | `v2.0.0` 进程内临时授权与已过期授权不可恢复、禁止迁移继承，升级后须按需重新签发 |
| `NON_RECOVERABLE_EXPIRED_SESSIONS_AND_LINKS` | `non-recoverable` | `state/sessions/*.json`、`state/sessions/launch-links.json`、`state/console.json` | 否 | 否 | 已过期的客户端令牌、120s 一次性 UI 启动链接及旧守护进程密钥不可恢复，升级/重启后失效清理 |
| `NON_RECOVERABLE_STALE_PIDS_AND_SOCKETS` | `non-recoverable` | `uni-state/instances/<dead-pid>.json`、`state/console.json#stale` | 否 | 否 | 已退出进程的 PID 文件与陈旧回环端口指针不可恢复，发现或启动时直接清理 |
| `NON_RECOVERABLE_SIDECARS_OR_CORRUPT_SLOTS` | `non-recoverable` | `**/*.sqlite-{wal,shm,journal}`、`state/packages/objects/<tampered-slot>/` | 否 | 否 | 未收尾 SQLite 旁文件或 SHA-256 / Ed25519 校验失败的槽位不可恢复继承，必须拦截切换并走离线修复 |

---

## 3. 核验标准与反例拦截

每次样本演练与测试执行以下核验：

1. **原始文件与字节确定性**：同一场景与固定时间戳重复构建产出字节一致的 `fixture-manifest.json`（`payloadSha256`）与递归目录清单。
2. **版本、签名与 SHA-256 摘要**：逐文件核对 `release/SHA256SUMS`、`release/offline.json` Ed25519 签名、以及 `installed.sqlite` 中每个 `2.0.0` 槽位与 `previous` 槽位的全部文件字节大小与 SHA-256。
3. **任务回执与数据库完整性**：对 `data.sqlite`、`jobs.sqlite` 与 `kernels.db` 执行 `PRAGMA quick_check` 与 `PRAGMA foreign_key_check`，逐项核对 `storage_resource_receipts` 与 `flow_jobs` / `flow_audit` 回执关联。
4. **反例测试（必须稳定拒绝）**：
   - 篡改槽位文件、`SHA256SUMS`、`fixture-manifest.json` 或 Ed25519 签名 -> 拒绝（`DIGEST_MISMATCH` / `BAD_SIGNATURE`）。
   - 删除或篡改 `storage_resource_receipts` 或 `flow_jobs` 回执 -> 拒绝（`MISSING_TASK_RECEIPT` / `RECEIPT_MISMATCH`）。
   - 缺失/错配升级确认摘要或缺失 `confirmMigration` -> 拒绝（`CONFIRMATION_REQUIRED` / `PLAN_CONFLICT` / `MIGRATION_CONFIRMATION_REQUIRED`）。
   - 尝试继承过期临时授权 -> 拒绝（`EXPIRED_GRANT_MUST_NOT_INHERIT`）。
   - 尝试直接覆盖正在运行的候选目录或已有目标目录 -> 拒绝（`NON_REVERSIBLE_OVERWRITE_REJECTED`），保留原有文件零破坏。
   - 存在未收尾 `.sqlite-wal` 旁文件或符号链接 -> 拒绝（`DATABASE_SIDECAR` / `UNSAFE_ENTRY`）。
   - 网关试图声明保留命令 `uni`/`ue`/`unidataengine`/`uniengine` -> 拒绝（`CLI_SHORTCUT_CONFLICT`）。

---

## 4. 可复现命令、已知限制与回退步骤

### 4.1 复现与测试命令

在仓库根目录执行（仅需 Node 24，不修改任何工作区或个人环境）：

```sh
node --test scripts/platform/upgrade-rehearsal/upgrade-rehearsal.test.mjs
node scripts/platform/upgrade-rehearsal/index.mjs --json
```

### 4.2 已知限制

- 当前样本使用合成 `v2.0.0` 文件系统布局、合成 Ed25519 密钥与内置 `node:sqlite` 验证，用于为 `#135` / `#136` / `#137` 提供对照基线与反例回归；真实下载压缩包与真实 `unigateway` 守护进程跨版本联调将在 `#136` 与 `#137` 中用统一候选构建补齐。
- POSIX 权限位（`0700`/`0600`）约束在 macOS/Linux 上生效；Windows NTFS ACL 专项校验归属 `#143`。

### 4.3 可逆回退步骤

1. **停止写入**：停止所有使用 `candidate` 的业务客户端、引擎与守护进程，确保不存在未收尾的 `-wal`/`-shm`/`-journal` 文件。
2. **先保全升级后新增数据**：调用 `preserveAndRollback`（或先执行 `createBaselineBackup(candidateDir, retainedBackupDir)`），将 2.1 升级后的状态与新增文档（如 `post-upgrade-2.1-note.json`）独立归档至 `retained/`。
3. **核验后还原 `v2.0.0` 基线到新目录**：通过 `verifyAndRestoreBackup(baselineBackupDir, restoredDir, expectedBaselineInventory)` 在全新空目录 `restored/` 还原 `v2.0.0` 快照并逐文件核对 SHA-256 与任务回执，**绝不**直接覆盖 `candidate/` 或已有目录。
4. **代码回退**：如需撤销本项实现本身，执行 `git revert <commit-sha>`，该目录与文档独立于运行时包与 CI 组配置，不影响现有模块运行。
