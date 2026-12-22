# UniGateway 可选管理界面后装、挂载、独立入口与会话生命周期

本文档说明 Union 2.1 中可选 UniGateway Management UI（**#108** / `OPEN-8.b`，验收单 **#102**）的后装、启用/停用、卸载/回退、清单摘要校验、独立图形入口复用与会话撤销机制。

---

## 1. 模块边界与产物定位

- **安装包与状态管理**：[`packages/gateway-packages/src/uiInstall.mjs`](../../packages/gateway-packages/src/uiInstall.mjs)
  - 在隔离状态根 `<stateDir>/ui/` 下维护 `state.json`（`0600`）与内容校验槽位 `slots/<uuid>/`（保留 `previous` 槽位以支持回退）。
  - 支持从本地验证目录（如 `packages/gateway-console/dist-ui/`）或 Ed25519 签名发行信封安装、替换、停用、启用、回退与卸载可选 UI。
- **清单校验与独立图形入口**：[`packages/gateway-console/src/uiLoader.mjs`](../../packages/gateway-console/src/uiLoader.mjs)
  - `loadUiBundle` 与 `resolveAttachedUi` 校验 `dist-ui/manifest.json`（`id === "unigateway.management-ui"`、`kind === "management-ui"`、`managementApiCompat` 支持管理接口 `v1`、全部静态资产大小与 SHA-256 摘要、`bundleDigest` 及内容卫生规则），并在每次静态读取时二次复核文件 SHA-256（`readVerifiedUiAsset`）。
  - `launchUi` 提供独立图形入口辅助函数：优先探测并复用同一 `stateDir` 中正在运行的守护进程（不拉起第二个实例、不创建第二个状态根）；当守护进程未运行时需经用户明确选择/提示（`startIfStopped` / `onPrompt`）才可拉起后台守护进程，否则仅返回可恢复引导信息（`DAEMON_NOT_RUNNING` / `UI_NOT_INSTALLED` / `UI_DISABLED`）。
- **管理服务按需挂载与会话隔离**：[`packages/gateway-console/src/server.mjs`](../../packages/gateway-console/src/server.mjs)
  - 无头守护进程默认以 `mode: "headless"`、`uiAttached: false` 启动（若该 `stateDir` 已显式后装并启用可选 UI，重启后会自动核验并重新挂载）。
  - 支持在**不重启守护进程、不中断受管引擎与任务、不重置业务 RPC 会话**的前提下，通过本机 CLI 管理动作热挂载、热停用、替换、回退与卸载可选 UI。

---

## 2. 校验与安全边界

1. **禁止向任意前端包开放管理能力**：
   - 仅接受 `id === "unigateway.management-ui"` 且 `kind === "management-ui"` 的包，拒绝未声明文件（`UNEXPECTED_CONTENT`）、符号链接/硬链接（`UNSAFE_PATH`）、摘要篡改（`DIGEST_MISMATCH`）、管理接口版本不兼容（`UNSUPPORTED_API_VERSION`）、个人路径或 `acquireVsCodeApi` 等卫生违规（`UNTRUSTED_UI_PACKAGE`），以及未知发布者或伪造 Ed25519 签名（`UNKNOWN_PUBLISHER` / `BAD_SIGNATURE`）。
2. **计划预览与确认防重放**：
   - `ui.install` 与 `ui.remove` 属于 `#104` 契约中的 `local-cli-only` 高危动作且要求确认（`plan.preview` 生成 `planId` / `planDigest` / 过期时间，消费即失效，被替换或重放均返回 `PLAN_CONFLICT`，未确认返回 `CONFIRMATION_REQUIRED`）。
   - 浏览器令牌调用 `ui.install`、`ui.remove`、`ui.disable`、`ui.enable`、`ui.rollback`、`ui.revoke`、`credentials.rotate`、`link.issue`、`client.issue`、`trace.query` 一律返回 `403 LOCAL_CLI_ONLY`。
3. **一次性启动链接、TTL 过期、回环同源与会话撤销**：
   - `link.issue` 签发的 `#nonce` 绑定当前 UI 代次（`generation`）与 `bundleDigest`，仅允许单次兑换 `POST /session`（默认 TTL `120s`，可配 `launchTtlMs`）。
   - 浏览器会话令牌同样绑定 `generation`、`bundleDigest` 与过期时间（默认 `3600s`，可配 `sessionTtlMs`），支持 `POST /session/revoke` 主动注销与本机 CLI `ui.revoke` / `credentials.rotate` 强制撤销。
   - 强制校验回环 `Host` 与 `Origin`（拒绝跨源、空 `Origin` 与 `"null"`，返回 `403 FORBIDDEN`）。
4. **生命周期隔离与故障恢复**：
   - **关闭浏览器页面**：仅结束前端页面或主动注销浏览器会话，守护进程、受管引擎、`data/` 与业务 RPC 会话继续正常运行。
   - **替换 / 停用 / 卸载 / 回退 UI**：立即清空并失效所有旧浏览器会话与未消费的 `#nonce` 登录链接；静态路由（`/`、`/app.js`、`/style.css`）与 `/session` 随包状态实时恢复 `404`（停用/卸载后 `GET /health` 报告 `mode: "headless"`、`uiAttached: false`），**引擎进程、运行中任务与业务会话均不被重置**。
   - **磁盘篡改防护**：若已挂载的 UI 资产在磁盘上被修改，`readVerifiedUiAsset` 会在响应前拦截并返回 `403 DIGEST_MISMATCH`，自动卸载受损 UI 并清空会话；无头守护进程重启时如检测到已装 UI 损坏，将保持 `headless` 安全启动并在 `capabilities.ui` 中报告 `DIGEST_MISMATCH` 以便本机修复。

---

## 3. 可复现验证命令

```sh
# 1. 构建前置契约与包依赖
pnpm --filter @uni/gateway-console^... run build

# 2. 运行 @uni/gateway-console 全量测试（含 console / headless / management / trace / ui-lifecycle）
npm --prefix packages/gateway-console test

# 3. 运行 @uni/gateway-packages 全量测试
npm --prefix packages/gateway-packages test
```

- **实测覆盖**：
  - `packages/gateway-console`：**21/21** 通过（其中 `test/ui-lifecycle.test.mjs` **5/5** 覆盖清单/API v1/SHA-256 校验与签名/篡改/越权反例、无头热装不中断引擎与业务会话、一次性 nonce/TTL/Origin/撤销/关页连续性、替换/停用/重启用/回退/卸载/磁盘篡改恢复、`launchUi` 单实例复用与未启动/未安装引导）。
  - `packages/gateway-packages`：**24/24** 通过。
  - Playwright Chromium 端到端核验：使用独立 `dist-ui` 在无头守护进程热装后完成真实 Chromium 建连、`engine-not-installed` → `connected` 安装引擎、关闭浏览器后守护进程与引擎保持运行、停用 UI 后切回 `headless` 且引擎持续 `ready`。

---

## 4. 已知限制与后续序列化集成项

- **CLI 子命令接线（待 `#106` 合入后序列化补齐）**：为避免与并行分支 `#106` 冲突，本交付物未改动 `packages/gateway-console/bin/console.mjs`、`packages/gateway-console/src/index.mjs`、`packages/gateway-packages/package.json` 及 `scripts/ci/groups.json`。后续只需极小的序列化补丁即可在 `bin/console.mjs` 中开放 `unigateway ui install|enable|disable|remove|rollback|revoke|open` 子命令转发至 `requestConsole` 与 `launchUi`，并在 `packages/gateway-packages/package.json` 导出 `./ui` 与 `packages/gateway-console/package.json` 的 `files` 中补充 `dist-ui`。
- **回退方式**：如需回退本任务改动，可执行 `git revert <commit-sha>`，并重新运行 `npm --prefix packages/gateway-console test && npm --prefix packages/gateway-packages test`；若状态目录中存在测试期写入的 `<stateDir>/ui/`，直接删除 `<stateDir>/ui/` 即可恢复纯无头状态，不影响 `<stateDir>/data/` 或业务数据。
