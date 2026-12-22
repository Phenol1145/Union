# UniGateway 首次引导与端到端用户路径设计（`#138`）

本文档定义 Union 2.1（`#112`、`#138`、`#115`）从**唯一首发下载物（UniGateway）到首个可核对成功结果**的统一引导路径、共享计划与确认模型、五类用户旅程状态机及逐屏交互清单。

所有机器可校验常量、类型、状态机与校验器均冻结在 [`packages/platform-contracts/src/onboarding.ts`](../../packages/platform-contracts/src/onboarding.ts)，由 **终端交互向导（`cli-wizard`，#139）**、**图形首开入口（`gui-first-launch`，#140）** 与 **无人值守脚本（`unattended-script`，#139）** 共同消费。

> **集成说明**：为避免与并行 Wave 1 分支产生公共入口冲突，`packages/platform-contracts/src/index.ts` 与 `test/public-types.ts` 的重导出在波次合并后的串行集成提交中统一注册。

---

## 1. 设计原则与硬性边界

1. **唯一起点**：用户初始仅持有平台匹配的 UniGateway 下载包（`./unigateway` 或图形首开入口，内置 Node 24 运行时）；完整管理 UI、Union 独立工作台与 VS Code 均可能未安装。
2. **禁止鸡生蛋循环**：图形首开入口必须能从 UniGateway 自身启动并复用终端计划模型，绝不要求先打开尚未安装的管理 UI；纯命令行与无头环境（`linux-x64:headless` 或无浏览器）全程不依赖图形显示。
3. **三端共模、确认前零写入**：`cli-wizard`、`gui-first-launch` 与 `unattended-script` 共享同一套 `buildOnboardingPlan`、`validateOnboardingPlanConfirmation`（SHA-256 `planDigest` + `expiresAt` + `usedPlanIds` 防重放）与 `transitionOnboardingState` 状态机。用户**返回**或**取消**时，**零业务写入、零额外下载、不消费 `planId`、不改动已有工作区或 VS Code 配置**。
4. **按用途介绍、可自选或跳过**：
   - **数据与知识引擎（`unidataengine`）**：整理资料、本地图谱、表格与张量检索、`.um` 与文档快照；可选依赖 `lean`（缺失仅显示“部分能力不可用”，不阻断安装与日常使用）。
   - **工作流与计算引擎（`uniflowengine`）**：受控计算格（QuickJS）与自动化工作流执行；可选外部容器 `docker-activepieces`。
   - **管理界面（`unigateway.management-ui`）**：可选本机 Web 管理台，卸载或跳过时 CLI 完整可用。
   - **独立工作台（`union.workbench`）**：脱离 VS Code 的 18 模块独立桌面应用，支持直接打开导图、表格或文献，可新建、保存并重开文档。
   - **可选视图（`unistorage.cell-picker` / `unimap.node-editor`）**：保存到受管目录供兼容宿主挂载，不修改 VS Code 扩展目录。
5. **四种安装组合与跳过**：严格校验并支持 `cli-only`、`cli-plus-ui`、`cli-plus-workbench`、`cli-plus-ui-workbench` 以及 `skip-for-now`；未选组件显式记入 `unselectedComponents` 并保持未安装。

---

## 2. 五类用户旅程与首个成功结果交接

| 旅程 ID | 场景 | 关键判断与守护规则 | 首个成功结果（可逆、不用个人资料） |
| --- | --- | --- | --- |
| `fresh-install` | 空白机器首次安装 | 仅靠 UniGateway 离线包或受控源安装所选组合；自动生成独立 `instanceId`，不写 `~/.union/active-server.json` | CLI 执行 `./unigateway status` / `probe`；选管理 UI 则查看真实健康页；选工作台则在隔离工作区创建、保存并重开样本 |
| `add-component` | 已有安装增量加装 | 已有组件标为 `reuse`，仅新增未装组件（如补装管理 UI 或工作台），不重建已有工作区 | 验证新增组件就绪，原有工作区与运行状态保持完整 |
| `attach-existing` | 接入已有本地服务 | 探测运行中 `console.json` / 已有安装；强制要求 `acknowledgedExistingState: true`，绝不静默新建第二个状态根 | 复用同一 `instanceId` 查询状态与健康，不覆盖 `0600` 凭据 |
| `remote-attach` | 连接远端服务 | 校验 HTTP/HTTPS URL、HTTPS TLS 证书、API `v1` 兼容与连通性；无需强装本地引擎 | `./unigateway probe <remoteId>` 通过，管理台/工作台可查看远端路由 |
| `resume-recovery` | 中断续装与恢复 | 读取 `OnboardingCheckpoint` 与 `recovery/<planId>/`，跳过已完成步骤从首个未完成步骤续装，或安全回退上一版 | 恢复完成并验证实例健康，保留既有工作区数据 |

---

## 3. 状态转换图与五步原子执行检查点

### 3.1 完整状态集合（`ONBOARDING_STATES`）

```
entry ──start──▶ detecting
  ▲                 ├── detected-interrupted ──▶ recovery-prompt ──choose-resume/rollback──▶ plan-review
  │                 ├── detected-clean / existing ──▶ purpose-selection ◀──back── component-selection ◀──back── target-and-path
  │                 │                                                                                                  │
  │                 └── preview-plan (unattended) ────────────────────────────────────────────────────────────────▶ plan-review
  │                                                                                                                    │
  └── fallback-cli ◀── failed ◀──(fail / detected-error)──[target-and-path / plan-review / confirming / applying / verify]
                                                                                                                       ▼
                       cancelled ◀──cancel (仅写入前允许)── [entry .. confirming] ◀──back── confirming ──confirm-apply──▶ applying
                                                                                                                             │
                                                                                                                       apply-succeeded
                                                                                                                             ▼
                                                                                  completed ◀──verify-succeeded── verifying-first-result
```

### 3.2 执行阶段检查点（`ONBOARDING_APPLY_STEPS`）

进入 `applying` 后按顺序持久化检查点：
1. `verify-source`（校验离线包/下载件 SHA-256 与 Ed25519 签名）
2. `prepare-dirs`（创建受管目录并应用 POSIX `0700`/`0600` 或 Windows 用户独占 ACL）
3. `install-packages`（写入内容寻址槽位与 `installed.sqlite` 事务记录）
4. `configure-services`（生成或复用配置与本地服务实例元数据，不触碰私人资料）
5. `probe-health`（启动/探测服务并核验 `GET /health`）

---

## 4. 逐屏清单（`ONBOARDING_SCREENS`：S01–S13）

| 屏号 / 状态 | 检测结果展示 | 将下载内容与来源 | 版本与空间 | 安装位置与权限 | 可选依赖与恢复入口 | 返回 / 取消 / 重进进度 | 辅助功能（A11y）与错误文案 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **S01** `entry` | 自带 UniGateway 2.1.0、入口形态（CLI/GUI/脚本）、无图形时提示切换 CLI | 0 下载 | 2.1.0（已附带）；0 写入 | 默认 `~/.union/console`（Win `%USERPROFILE%\.union\console`）；说明不碰个人库与 VS Code | 声明管理 UI、工作台、Lean 均可按需跳过；提供恢复已有/中断入口 | 无返回；取消直接退出且零写入；重开进入 S02 | `role="main"`；焦点在标题与开始按钮；Esc 取消；文本标明 `[可跳过]/[已内置]`；错误 `GUI_DISPLAY_UNAVAILABLE` |
| **S02** `detecting` | OS/Arch、Node 24 运行时、网络/代理/离线包、已有 `console.json`、检查点 | 仅探测离线清单与源可用性，不发起下载 | 当前版本 vs 目标范围；实时可用磁盘字节 | 检查目标目录 0700/ACL 与单实例锁；绝不探测系统钥匙串 | 探测 Lean 4.36.0、浏览器；发现检查点自动跳 S03 | 可中断返回 S01；取消零更改；重进实时重扫 | `role="status"`、`aria-live="polite"`；文本 `[OK]/[WARN]/[MISSING]`；错误 `MISSING_TOOLCHAIN`、`NETWORK_UNAVAILABLE`、`PROXY_ERROR` |
| **S03** `recovery-prompt` | 中断 `sessionId`/`planId`、已完成步骤、失败码、保留工作区数 | 仅补齐未完成/失效文件，不重下已验槽位 | 中断前版本 vs 目标版本；回退缓冲空间 | 锁定原检查点路径，或选新隔离 `UNI_CONSOLE_STATE_DIR` | 保持原可选勾选；主入口：1. 检查点续装 2. 回退上一版 3. 隔离目录重装 | 返回 S02；取消保留检查点不动；未完成前重进仍回 S03 | `role="alertdialog"`；默认聚焦“从检查点恢复”；文本标明 `[不会删除工作区]`；错误 `INSTALL_INTERRUPTED`、`RESUME_CONFLICT` |
| **S04** `purpose-selection` | 已有实例时高亮“接入已有/增装”；支持“连接远端” | 按用途预览预估组件（未下载） | 2.1.0；典型空间区间（约 42–290 MB） | 展示状态目录，声明不改写 `active-server.json` | 介绍数据/工作流/管理 UI/工作台；可选导入离线包 | 返回 S01（保留检测快照）；取消零写入；已装环境重进默认提示增装或打开日常工作区 | `role="radiogroup"`；方向键/Space/Enter/B/Esc；文本标明 `(已安装)/(需安装)`；错误 `EXISTING_STATE_CONFLICT`、`REMOTE_UNREACHABLE` |
| **S05** `component-selection` | 逐项显示状态（未装/已装/有更新） | 逐项列明体积（`cli-only` 保证 0 MB 管理 UI） | 目标版本与发布者 `union`；实时总空间 vs 可用空间 | 安装于 `<stateRoot>/packages/`，绝不改 VS Code | 逐项自选或跳过两引擎、管理 UI、工作台、两视图；提示后续可 `--add` 补装 | 返回 S04（保留已选项）；取消零写入；重进时已装项标 `reuse` | `role="group"`；Space 勾选，Tab 切组合预设；播报体积变化；文本 `[必选]/[已选]/[已跳过]`；错误 `DISK_SPACE_INSUFFICIENT` |
| **S06** `target-and-path` | 路径现有内容、空格/非 ASCII 支持、POSIX/ACL 模型 | 离线源/远端校验状态 | 保持已选版本；校验 `所需 + 16 MB <= 可用` | 支持默认或隔离目录；拦截相对路径、`..`、NUL、系统根、保留设备名、符号链接、VS Code/个人库 | 提醒工作台数据目录独立；冲突时一键切换隔离目录 | 返回 S05；取消不建目录；记住上次校验通过路径 | `role="form"`、`aria-live="assertive"` 播报路径校验；文本 `[安全可写]`；错误 `UNSAFE_INSTALL_PATH`、`PERMISSION_DENIED` |
| **S07** `plan-review` | `instanceId`、已有工作区数、“保留工作区”保证 | 逐项动作、来源、发布者、64 位 SHA-256 | `from -> to`；下载总量/磁盘占用/缓冲/可用对比 | 最终状态根目录与保持未安装的 `unselectedComponents` | 汇总权限与“不默认授权业务调用”；列出 Lean 缺失降级影响与过期/回退预览 | 返回 S05/S06（零写入）；取消零写入；过期重进需刷新生成新 `planId` | `role="region"`；可滚动计划表；Enter/B/Esc；纯文本动作动词；错误 `UNVERIFIED_ARTIFACT`、`VERSION_INCOMPATIBLE` |
| **S08** `confirming` | 已有状态时强校验 `acknowledgedExistingState: true` | 再次锚定 `planId` 与 `planDigest` | 锁定版本不可静默修改 | 强校验 `acceptedInstallPath` 一致 | 强校验 `acceptedPermissions` 覆盖全集；无人值守需显式 `nonInteractiveFlag` | 返回 S07（不消费 `planId`）；取消不消费 `planId`、零写入 | `role="dialog"`；聚焦确认框；缺失关键确认即拦截；错误 `MISSING_CONFIRMATION`、`PLAN_EXPIRED`、`PLAN_CONFLICT`、`PLAN_DIGEST_MISMATCH` |
| **S09** `applying` | 5 步检查点实时进度 | 下载/读取后先验 SHA-256 与 Ed25519 再落盘 | 槽位版本与 `generation` | 写入已确认 `<stateRoot>`，应用 0700/0600 或 ACL；备份至 `recovery/` | 跳过未选组件；每步落盘检查点以便中断恢复 | 禁止直接退回；中断时安全写检查点转 S13，不伪装完成 | `role="progressbar"`；每阶段 `aria-live` 播报 `[1/5]..[5/5]`；错误 `UNVERIFIED_ARTIFACT`、`INSTALL_INTERRUPTED` |
| **S10** `verifying-first-result` | 核验 `GET /health`、引擎就绪与首个示例 | 0 下载 | 核对运行版本与计划一致 | 仅用隔离合成数据，不碰私人资料 | Lean 缺失时在能力表展示 `degraded` 与安装建议 | 不可回退未安装；可跳过示例仅验健康；完成后标记首开完成不重复引导 | `role="region"`；文本 `[验证通过]/[部分能力不可用]`；错误 `INSTANCE_NOT_FOUND`、`REMOTE_UNREACHABLE` |
| **S11** `completed` | 已启服务、已装清单、保持未安装清单 | 已校验归档 | 运行版本与 `instanceId` | 展示状态目录、CLI 命令及可选 UI/工作台入口；提示 `console.json` 保密 | 给出后续增装 UI/工作台/Lean 单条命令与 `plan rollback/repair` 参考 | 终态；关闭向导不停止后台；下次打开直接进日常概览/工作台 | `role="main"`；聚焦后续入口按钮；分栏列出“已启用/未安装” |
| **S12** `cancelled` | 确认 0 写入、0 下载 | 0 B | 本机版本原状 | 未修改目录或既有工作区；未生成新凭据 | 提示 `./unigateway quickstart` 可随时重启 | 终态；下次从 S01/S02 开始 | `role="status"`；明确“未做任何更改” |
| **S13** `failed` | 错误码、原因、是否已写盘与检查点状态 | 立即中止后续下载，不污染正式槽位 | 若回退显示还原版本 | 脱敏展示检查点与日志路径；提示空间/权限修复 | 区分必选阻塞 vs 可选降级；提供**重试 / 检查点续装 / 回退 / 切 CLI**四出口 | 未写盘可退回 S05；已写盘走 S03；取消保留恢复点 | `role="alert"`、`aria-live="assertive"`；前缀 `[错误:<CODE>]` + 可执行 CLI 命令 |

---

## 5. 错误码与 CLI 回退对照（`ONBOARDING_ERROR_CATALOG`）

所有错误均抛出脱敏的 `OnboardingContractError`（绝不回显原始敏感路径或令牌），至少覆盖以下典型场景：
- 无网络（`NETWORK_UNAVAILABLE`）→ 提示 `./unigateway import <offline-bundle-path>`
- 代理异常（`PROXY_ERROR`）→ 提示排查代理或改用离线导入
- 磁盘不足（`DISK_SPACE_INSUFFICIENT`）→ 提示精简组件或更换 `UNI_CONSOLE_STATE_DIR`
- 缺少运行时（`MISSING_TOOLCHAIN`）→ 提示使用内置 Node 24 的完整 `./unigateway` 发行目录
- 图形/浏览器不可用（`GUI_DISPLAY_UNAVAILABLE`）→ 提示 `./unigateway quickstart --cli`
- 已有状态冲突（`EXISTING_STATE_CONFLICT`）→ 引导“接入已有服务”或新隔离目录
- 版本不兼容（`VERSION_INCOMPATIBLE`）→ 提示匹配包或 `./unigateway plan rollback <id>`
- 安装中断/检查点冲突（`INSTALL_INTERRUPTED` / `RESUME_CONFLICT`）→ 提示 `--resume` 或 `repair`
- 签名/摘要失败（`UNVERIFIED_ARTIFACT`）→ 阻断安装并提示核对 `SHA256SUMS` 与 `plan repair`
- 路径/权限安全拦截（`UNSAFE_INSTALL_PATH` / `PERMISSION_DENIED`）→ 拒绝相对路径、`..`、NUL、保留设备名、系统目录、符号链接与个人资料库路径
- 确认/计划安全拦截（`MISSING_CONFIRMATION` / `PLAN_EXPIRED` / `PLAN_CONFLICT` / `PLAN_DIGEST_MISMATCH`）→ 拒绝静默写入或重放执行

---

## 6. 可复现验证命令与回退指引

```sh
# 1. 编译 @uni/platform-contracts
pnpm --filter @uni/platform-contracts build

# 2. 运行引导路径正/负例单元测试（覆盖三端共模、5 旅程、4 组合、状态机、检查点恢复与全部负例）
node --test packages/platform-contracts/test/onboarding.test.mjs

# 3. 运行 @uni/platform-contracts 全量构建、类型检查与测试套件
npm --prefix packages/platform-contracts test
```

若集成后需回退本设计契约与文档，可执行：

```sh
git revert <commit-sha>
```
