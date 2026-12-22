# UniGateway 图形化首开引导与管理台/工作台实际交接（`#140`）

本文档说明 Union 2.1（`#112`、`#140`、`#115`）随 UniGateway 核心内置的轻量图形化首次引导入口及其与真实管理台、Union 独立工作台的交接机制。

---

## 1. 设计与无循环（No Chicken-and-Egg）边界

1. **内置静态引导包**：[`packages/gateway-console/ui-onboarding/`](../../packages/gateway-console/ui-onboarding/build.mjs) 经确定性构建输出到 [`packages/gateway-console/dist-onboarding/`](../../packages/gateway-console/dist-onboarding/manifest.json)（零外部 npm 运行时依赖、零 CDN 请求、SHA-256 资产清单校验）。
2. **不依赖可选管理 UI (`dist-ui`)**：[`packages/gateway-console/src/guiOnboarding.mjs`](../../packages/gateway-console/src/guiOnboarding.mjs) 直接由 UniGateway 启动回环引导服务，即使本机尚未安装 `dist-ui` 或选择 `cli-only` / `cli-plus-workbench`，图形引导仍可正常启动与完成。
3. **三端共模与 `planDigest` 一致性**：图形引导服务端通过 [`@uni/platform-contracts` `onboarding`](../../packages/platform-contracts/src/onboarding.ts) 生成 `surface: 'gui-first-launch'` 的安装计划，并与 [`onboardingWizard.mjs`](../../packages/gateway-console/src/onboardingWizard.mjs) 共享同一套 SHA-256 `planDigest`、13 态状态机（`S01–S13`）、5 步 `0600` 原子检查点及防重放确认契约。

---

## 2. 支持组合、离线导入与真实交接

- **五种安装组合**：`cli-only`、`cli-plus-ui`、`cli-plus-workbench`、`cli-plus-ui-workbench`、`skip-for-now`。
- **离线包导入与受控下载**：支持在 GUI 通过文件上传或本机路径导入签名离线发行包（确认前仅在内存中验签 `Ed25519` + `SHA-256`，不在状态目录写盘），以及配置受控 HTTPS/回环发行源。
- **确认前零写入**：在 `S07/S08` 显式勾选确认前，任意屏幕点击“返回”或“取消”（含 `Esc`）均不创建状态目录、不下载包体、不消费 `planId`。
- **真实交接**：
  - 安装 `unigateway.management-ui` 后，通过运行中的守护进程签发一次性 `#nonce` 链接，打开真实管理台查看引擎健康与降级状态（如 Lean 缺失提示）。
  - 安装 `union.workbench` 后，启动本地回环静态服务打开真实构建的 Union 独立工作台（`apps/unimap-desktop/dist/`），支持切换/新建工作区、创建表格/文档、保存并在刷新重载后恢复。
  - 接入已有实例（`attach-existing`）时强制要求确认既有状态，复用 `instanceId` 并保留 `0600` `console.json` 与已有工作区。

---

## 3. 安全边界与无头回退（`GUI_DISPLAY_UNAVAILABLE`）

- **令牌与日志脱敏**：一次性 `#nonce` 在首开加载后立即经 `history.replaceState` 从 URL 清除，并兑换为仅保存在内存闭包的会话令牌；不将令牌、秘钥或未脱敏路径写入 URL、DOM、检查点或日志。
- **回环与策略隔离**：引导服务与工作台静态服务仅绑定 `127.0.0.1`，校验 `Host` / `Origin`，设置 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`、`X-Content-Type-Options: nosniff` 与严格 CSP。
- **无头 / 无浏览器自动回退**：当检测到 `DISPLAY=""`、Linux 无 `DISPLAY`/`WAYLAND_DISPLAY`、或本机浏览器不可用时，[`launchGuiOnboarding`](../../packages/gateway-console/src/guiOnboarding.mjs) 返回 `GUI_DISPLAY_UNAVAILABLE` 并提供明确的 CLI 回退命令（`./unigateway quickstart --cli`），在启用 `autoFallbackCli` 时自动切换终端引导向导。

---

## 4. 可复现验证命令与回退

```sh
# 1. 构建工作区包与 Union Workbench 产物
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
pnpm --filter @uni/unimap-desktop build

# 2. 验证内置图形引导静态产物完整性与卫生检查
node packages/gateway-console/ui-onboarding/build.mjs --check

# 3. 运行 GUI 首次引导与 Playwright Chromium 真实端到端测试（含无头回退反例）
node --test packages/gateway-console/test/guiOnboarding.test.mjs

# 4. 运行 @uni/gateway-console 全量回归测试
npm --prefix packages/gateway-console test
```

若需回退本变更，可执行：

```sh
git revert <commit-sha>
```
