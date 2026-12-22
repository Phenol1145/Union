# UniGateway 终端引导向导与可恢复无人值守安装（`#139`）

本文档说明 Union 2.1（`#112`、`#139`、`#115`）在终端与无头环境中执行的首次引导实现 [`packages/gateway-console/src/onboardingWizard.mjs`](../../packages/gateway-console/src/onboardingWizard.mjs)。

该实现直接消费：
- `#138` [`@uni/platform-contracts` `onboarding`](../../packages/platform-contracts/src/onboarding.ts) 冻结的计划模型、SHA-256 `planDigest` 防重放确认、13 态状态机（`S01–S13`）与 5 步检查点契约；
- `#105` [`daemon.mjs`](../../packages/gateway-console/src/daemon.mjs) 的单实例锁、后台守护进程生命周期与 `/health` 探活；
- `#106` [`console.mjs`](../../packages/gateway-console/bin/console.mjs) 的管理协议与退出码语义；
- `#108` [`uiInstall.mjs`](../../packages/gateway-packages/src/uiInstall.mjs) 与 [`uiLoader.mjs`](../../packages/gateway-console/src/uiLoader.mjs) 的可选管理 UI 安装与校验。

---

## 1. 两种运行形态与安全边界

### 1.1 终端交互向导（`runInteractiveWizard`）
- 支持可注入的 `stdin` / `stdout` / `stderr` 流与 TTY 检测，逐屏展示 `S01–S13` 信息与纯文本标签（`[OK]`、`[WARN]`、`[MISSING]`、`[可跳过]`、`[已安装]`、`[安全可写]`、`[1/5]..[5/5]`）。
- **键盘无障碍控制**：
  - `Enter`：确认当前项或接受默认选项
  - `b` / `back`：返回上一步（保留已选用途、组件与路径）
  - `c` / `cancel` / `q` / `Esc`（或确认屏输入 `n`）：安全取消
- **确认前零写入保证**：在 `confirm-apply` 之前任何屏幕取消或返回，**绝不创建状态目录、不写入任何配置文件、不拉起守护进程、不发起下载**。

### 1.2 无交互脚本模式（`runNonInteractiveOnboarding` / `runOnboardingWizard`）
- 适用于 CI、容器、SSH 自动化脚本：传入 `--non-interactive --yes --profile <cli-only|cli-plus-ui|cli-plus-workbench|cli-plus-ui-workbench|knowledge|research|automation|custom>`。
- **永不挂起等待输入**：缺少 `--yes`（且非 `--dry-run` / `--no` / `--cancel`）时立即以 `OnboardingContractError('MISSING_CONFIRMATION')` 失败退出且零写入。
- **零明文秘密**：口令、客户端业务令牌、`console.json` secret、一次性启动链接绝不写入 `stdout`、`stderr`、`onboarding-checkpoint.json`、`onboarding-resume-context.json` 或 `onboarding-state.json`。

---

## 2. 覆盖的用户旅程

| 旅程 | 触发方式 | 关键行为 |
| --- | --- | --- |
| 本地单引擎（1-engine） | `--profile knowledge` 或交互选择 `2` | 仅安装 `unidataengine`，未选组件保持未安装，验证 `/health` 与可逆样本 |
| 本地双引擎（2-engine） | `--profile research` / `--engines unidataengine,uniflowengine` | 同时安装 `unidataengine` + `uniflowengine`，可选组合 `cli-only` 保证不装 UI/工作台 |
| 接入已有实例（`attach-existing`） | `--attach-existing --yes` 或交互选择 `4` | 探测运行中 `console.json` 与已有工作区，强制要求确认已有状态，复用同一 `instanceId` 且不覆写 `0600` 凭据 |
| 增装组件（`add-component`） | 在已安装环境重进 | 已安装组件标为 `reuse`，仅安装新增项（如补装 `unigateway.management-ui`） |
| 远端连接（`remote-attach`） | `--remote-id <id> --remote-url <url>` 或交互选择 `5` | 校验 URL（非回环强制 HTTPS）、TLS 与 `/health`，不强制安装本地引擎 |
| 中断检查点续装（`resume-recovery`） | `--resume --yes` 或交互 `S03` | 读取 `0600` 检查点，跳过已校验完成的步骤，从首个未完成步骤续装 |

---

## 3. 五步原子检查点与断点恢复

确认执行后，在受管状态目录（`0700`）内以原子写入持久化：
- `onboarding-checkpoint.json`（`0600`，严格对齐 `OnboardingCheckpoint` 结构）
- `onboarding-resume-context.json`（`0600`，不含任何密钥/令牌）
- `onboarding-state.json`（`0600`，记录已完成状态与组件清单，完成后清理活跃检查点）

执行顺序（`ONBOARDING_APPLY_STEPS`）：
1. `verify-source`：校验离线包 Ed25519 签名与 SHA-256（或远端 `/health` / 可选 UI 包校验），失败即阻断，不污染正式槽位。
2. `prepare-dirs`：校验安全路径（拦截相对路径、`..`、NUL、系统目录、符号链接、`.vscode/extensions`、个人 Vault）、可用磁盘空间与安全缓冲，创建 `0700` 目录并落盘初始检查点。
3. `install-packages`：按需启动无头守护进程、导入离线包、安装所选引擎与可选 UI / 工作台标记。
4. `configure-services`：启动已安装引擎或绑定远端目标，写入未完成态 `onboarding-state.json`。
5. `probe-health`：调用实时 `GET /health` 与 `probe`，区分网关在线、引擎就绪与可选能力缺失（如缺少 `lean` 记为非致命降级）。

任意步骤中断后重新运行 `--resume --yes`（或交互选择从检查点续装）：
- 调用 `validateOnboardingCheckpoint` 与 `resolveOnboardingResume` 校验 `planId`、`planDigest`、`installPath` 与文件 `0600` 权限；
- 跳过 `completedSteps` 中已校验通过的步骤（写入 `skippedCompletedSteps`），仅执行剩余未完成步骤。

---

## 4. 实时探活与可逆示例验证（`verifyFirstResult`）

安装完成后自动进入 `verifying-first-result`：
1. 探测本地守护进程或远端网关的实时 `GET /health`，确认 `serviceOnline`、`enginesReady` 及 `optionalCapabilitiesMissing`（如 `lean`、`management-ui`）。
2. 使用隔离的合成调用者（`userId: 'onboarding-probe'`，绝不接入个人资料），签发临时受限授权与会话，通过业务 RPC 执行可逆示例（优先使用 `storage.resources.storeText` + `search` + `delete`；或在测试夹具路由上执行安全只读/示例调用），并在 `finally` 中立即撤销临时授权。
3. 验证通过后更新 `onboarding-state.json`（`completed: true, firstResultVerified: true`）并移除活跃检查点，下次重进不会重复首次建库引导。

---

## 5. 可复现验证命令与回退

```sh
# 1. 构建工作区包（导出 @uni/platform-contracts onboarding 契约）
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 运行终端引导向导单元测试（正例 + 全部负例）
node --test packages/gateway-console/test/onboardingWizard.test.mjs

# 3. 运行 @uni/gateway-console 全量测试套件
npm --prefix packages/gateway-console test
```

若需回退本变更，可执行：

```sh
git revert <commit-sha>
```
