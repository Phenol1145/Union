# UniGateway CLI 与可选管理 UI 双端联测与一致计划契约

本文档记录 Union 2.1（**#109**，验收 **#102**，与 **#106** / **#107** / **#108** 对齐）中 **真实无头浏览器（Playwright Chromium + `dist-ui/`）与真实 CLI（`packages/gateway-console/bin/console.mjs`）针对同一运行中管理守护进程** 的跨端一致性实现、权限边界及可复现端到端测试。

---

## 1. 单守护进程共享事实来源

CLI 与可选管理 UI（`unigateway.management-ui@2.1.0`）严禁各自维护第二套状态或包管理事实来源，必须共享同一受管守护进程（`packages/gateway-console/src/{management.mjs,server.mjs}`）：

1. **待确认计划可见性（`pendingPlan`）**：
   - 守护进程在 `status` 快照与 `plan.pending` 接口中公开脱敏 `pendingPlan`（包含 `id`/`planId`、`mode`、`changes`、`permissions`、`affected`、`bytes`、`planDigest`、`createdAt`、`expiresAt`、`createdBy`）。
   - **CLI -> UI**：CLI 通过 `plan <mode> ...` 生成计划后，UI 在刷新后自动渲染 `#pending-plan-panel`（`待确认计划`、`CLI 发起`），用户可点击 **检查并确认计划**（调用 `plan.pending` 与 `apply [planId]`）在不替换 `planId` 的前提下直接核对影响并确认同一 `planId`。
   - **UI -> CLI**：UI 通过预览弹窗生成的计划在弹窗内展示 `#dialog-plan-id` 与 `#dialog-plan-digest`（`浏览器发起`），CLI 可通过 `plan pending` 或 `status` 核对同一 `planId` 与变更详情，再执行 `apply <PLAN_ID> --plan-digest <SHA256>` 确认。
2. **计划冲突、过期、取消与单次消费**：
   - `management.mjs` 追踪最近 512 个已消费、已替换或已取消的 `planId`（`used` / `replaced` / `cancelled`）与 `expiresAt`：
     - 重复提交、已被新预览替换或已被另一端消费/取消的 `planId` 稳定返回 **`409 PLAN_CONFLICT`**（CLI 退出码 `7`）；
     - 超过 `ttlMs` 的计划返回 **`400 PLAN_EXPIRED`**（CLI 退出码 `7`）；
     - 从未存在或不匹配的未知确认 ID 保持返回 **`400 CONFIRMATION_REQUIRED`**（CLI 退出码 `6`）。
   - **旧浏览器页面收敛**：当旧浏览器弹窗提交已被 CLI 消费或替换的 `planId` 遇到 `PLAN_CONFLICT` / `PLAN_EXPIRED` 时，UI 关闭旧弹窗、在 `#notice` 明确提示冲突阻止，并立即刷新 `status` 使本地页面状态收敛到守护进程最新真相。
   - **防重复提交与长任务反馈**：UI 在提交确认期间禁用 `#accept` 并结合 `busyDepth` 拦截双击重复提交；异步请求期间显示 `#busy-bar[data-busy="true"]` 实时耗时指示器；网络超时/中断切换至 `disconnected`（绝不渲染空表格伪装成无数据），恢复后点击 **重新连接** 即可重新拉取。

---

## 2. 只读、仅 CLI 与不可用能力边界

遵循 `#104` `validateChannelIsolation` 与 `MANAGEMENT_ACTIONS` 契约：

| 能力 / 页面区域 | 浏览器 UI 权限 | CLI 权限 | 界面标注与边界行为 |
| --- | --- | --- | --- |
| 概览 / `/health` / 引擎状态 / 诊断 | `status.read` / `health.read` / `probe` | 全部 | **只读诊断**；缺失能力（如 `Lean 类型核`）明确标注 **不可用** 与修复建议 |
| 安装 / 升级 / 修复 / 回退 / 卸载计划 | `plan.preview` / `plan.pending` / `plan.cancel` / `plan.confirm` | 全部 | 双端共享同一 `pendingPlan` 与 `planDigest`，支持交叉确认与取消 |
| 引擎启停（`start`/`stop`/`restart`） | **禁止**（`403 LOCAL_CLI_ONLY`） | 允许 | UI 标注 **启停仅限本机 CLI** 与命令提示 |
| 业务路由（`routes`） | 只读查看 | 只读查看 | UI 标注 **只读视图** |
| 业务授权（`grant`/`revoke`） | 查看列表（签发/撤销返回 `403 LOCAL_CLI_ONLY`） | 允许 | UI 标注 **签发/撤销仅限本机 CLI** 与 **只读视图** |
| 审计日志（`logs`） | 脱敏查看与导出 JSON | 查看与 `--output`（`0600`） | 仅导出白名单字段，不含会话令牌、管理密钥、用户标识或本机路径 |
| 远端连接（`connect`/`disconnect`） | 查看与 `probe`（接入/断开返回 `403 LOCAL_CLI_ONLY`） | 允许 | UI 标注 **接入/断开仅限本机 CLI** 与 **只读与探测** |
| 会话撤销 / 离线重连（`ui revoke` / `stop`） | 会话失效后进入 `restricted`；守护进程离线进入 `disconnected` | 允许 | 绝不把未授权或离线显示为空表格；不重置业务 RPC 或引擎进程 |

---

## 3. 可复现验证命令

在仓库根目录执行（纯隔离临时状态目录、合成 Ed25519 签名包与本机回环服务，不触及个人配置或钥匙串）：

```sh
# 1. 构建工作区包与独立管理 UI 并校验清单/卫生
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
node packages/gateway-console/ui-src/build.mjs --check

# 2. 运行真实 Playwright Chromium + 真实 CLI 双端联测
node --test packages/gateway-console/test/cross-client-e2e.mjs
# 或直接运行 Python Playwright 联测脚本：
python3 -I -B packages/gateway-console/test/cross-client-e2e.py

# 3. 运行网关控制台与 UI 回归测试
node --test packages/gateway-console/ui-src/test/ui-state.test.mjs
python3 -I -B packages/gateway-console/ui-src/test/browser.py
npm --prefix packages/gateway-console test
node scripts/ci/run-group.mjs --group basic/core --out /tmp/core-109
```

---

## 4. 已知限制与回退方式

- **已知限制**：
  - 本机验证环境为 `macOS arm64`（Node `v24.14.1`、Python `3.14.3` + Playwright Chromium）；`cross-client-e2e.mjs` 依赖宿主机已安装 Python `playwright` 及 Chromium 浏览器，未纳入默认 `npm --prefix packages/gateway-console test`（`test/*.test.mjs`）以避免在无浏览器环境中阻塞。
  - 所有包、远端服务与凭据均为临时隔离合成夹具，不连接真实生产环境或外部网络。
- **回退方式**：
  - 执行 `git revert <commit-sha>` 即可完整回退本次变更，随后重新运行 `node packages/gateway-console/ui-src/build.mjs --check` 与 `npm --prefix packages/gateway-console test` 恢复基线。
