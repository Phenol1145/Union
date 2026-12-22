# UniGateway 独立管理界面（UniGateway Management UI）

本文档说明从 `packages/gateway-console/public` 拆出的独立构建 UniGateway 管理界面源码、构建产物清单、管理接口兼容范围、6 种显式运行/异常状态模型及可复现验证方式。

---

## 1. 架构与边界

- **独立源码目录**：[`packages/gateway-console/ui-src/`](../../packages/gateway-console/ui-src/)
- **独立构建产物**：[`packages/gateway-console/dist-ui/`](../../packages/gateway-console/dist-ui/)
- **运行时零依赖边界**：
  - 不依赖源码树（`packages/`、`src/`）、Vite/Webpack 开发服务器、VS Code（无 `acquireVsCodeApi`）或任何在线 CDN 资源。
  - 构建产物仅包含纯静态前端资源（`index.html`、`app.js`、`style.css`）、清单文件（`manifest.json`）与许可声明（`LICENSE`、`THIRD_PARTY_NOTICES.md`）。
  - 与 `UniMap`、`UniStorage` 等业务视图彻底解耦，仅通过本机回环管理接口（`/session`、`/manage`、`/import`）与受管守护进程通信，不内嵌第二套包管理逻辑、管理密钥或个人路径。

> 注：本阶段（`#107`）完成独立 UI 源码拆分、构建清单与状态交互验证，保持 `packages/gateway-console/src/`、`bin/`、`public/` 与 `package.json` 不变；无头默认切换与按需后装挂载分别由 `#105` 与 `#108` 接入。

---

## 2. 独立构建与清单契约

执行零外部依赖的确定性构建与校验脚本：

```sh
node packages/gateway-console/ui-src/build.mjs
node --check packages/gateway-console/dist-ui/app.js
node packages/gateway-console/ui-src/build.mjs --check
```

支持可选参数 `--out-dir <DIR>` 输出到隔离目录，以及 `--json` 输出结构化清单摘要。

### `manifest.json` 结构

- `id`: `"unigateway.management-ui"`
- `version`: `"2.1.0"`
- `entrypoint`: `"index.html"`
- `managementApiCompat`:
  - `protocol`: `"unigateway-management-api"`
  - `minVersion`: `1`、`maxVersion`: `1`、`supportedVersions`: `[1]`、`range`: `">=1 <2"`
  - 对应契约：[`packages/platform-contracts/src/gatewayManagement.ts`](../../packages/platform-contracts/src/gatewayManagement.ts)
- `thirdPartyNotices`:
  - `file`: `"THIRD_PARTY_NOTICES.md"`
  - `licenseFile`: `"LICENSE"`（MIT）
  - `bundledExternalPackages`: `[]`（零外部 npm 运行时依赖）
- `assets`: 全部静态文件的相对路径、`size`、64 位小写 `sha256` 与 `contentType`
- `bundleDigest`: 对排序后的全部 `assets` 记录计算的整体 SHA-256 摘要

`build.mjs` 自动执行产物体检：校验每项文件字节数与 SHA-256 摘要，并拒绝任何个人主目录路径（`/Users/`、`/home/`、`C:\Users\`）、管理凭据文件标识（`console.json`、`active-server.json`、`management-admin`）、`http(s)://` 外链、VS Code API、Node 内置模块或第二套包管理逻辑。

---

## 3. 6 种显式状态与下一步引导

`packages/gateway-console/ui-src/src/stateModel.js` 根据连接结果、接口版本协商、会话权限、安装状态与能力健康报告严格派生以下 6 种状态（通过 `[data-ui-state]` 呈现，绝不把连接异常或权限错误显示成空数据表格）：

| 状态 (`data-ui-state`) | 触发条件 | 界面呈现与数据约束 | 提供的下一步引导 |
| --- | --- | --- | --- |
| `disconnected` | 网络异常、请求超时、`HTTP >= 500`、响应无法解析、守护进程状态为 `stopped`/`error` 或无初始会话与状态快照 | 禁用空表格渲染，明确提示连接失败与原因码 | `unigateway start`、`unigateway link`、点击 **重新连接** |
| `version-incompatible` | 服务端返回 `UNSUPPORTED_API_VERSION` / `HTTP 426`，或 `apiVersion` / `supportedApiVersions` 与 `[1]` 无交集 | 禁用变更操作与数据表格，展示 UI 与服务端支持版本对照 | `unigateway ui update`、`unigateway status`、点击 **重试检测** |
| `restricted` | 返回 `UNAUTHORIZED`、`FORBIDDEN`、`LOCAL_CLI_ONLY`、`SCOPE_VIOLATION`、`INSTANCE_MISMATCH` 或 `restricted: true` | 未认证/实例错配时锁定数据区；仅单次 `LOCAL_CLI_ONLY` 越权拒绝时保留只读视图并高亮警告 | `unigateway link`、`unigateway status`、**重试连接** 或 **返回当前视图** |
| `engine-not-installed` | 已连接且版本/权限有效，但 `installed` 为空或所有引擎为 `not-installed` | 展示首次用途引导卡片（知识管理/科研计算/自动化）与可选前端 | 选择用途后点击 **查看安装计划**、**导入离线包** 或 **同步发行源** |
| `degraded` | 存在已安装引擎且整体 `status === 'degraded'`、引擎 `degraded`/`failed`/`stopped`、任意能力 `available: false` 或存在 `catalogError` | 列出每项不可用能力、错误码（如 `DIGEST_MISMATCH`、`INVALID_RELEASE`）与修复建议 | 前往 **服务与健康** / **更新**、执行 **启动** / **导入离线包** / **刷新状态** |
| `connected` | 已连接、接口版本兼容、会话有效且已安装引擎运行就绪、无降级项 | 展示运行指标、引擎列表、业务路由、授权、日志与远端连接 | 正常执行管理计划预览、启停探测、授权与脱敏日志导出 |

---

## 4. 交互无障碍与验证命令

- **长任务反馈**：异步请求期间显示 `#busy-bar`（`role="status"`、`aria-live="polite"`、`data-busy="true"`）与实时耗时计数，并禁用重复提交触发按钮。
- **键盘导航**：支持跳过链接（`跳到主内容`）、左侧/顶部导航 `role="tablist"` 方向键（`ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight`/`Home`/`End`）、`Escape` 关闭弹窗并恢复焦点。
- **窄屏适配**：在 `375px` 宽度下全部 8 个功能页签与 6 种状态横幅无横向溢出（`scrollWidth <= innerWidth`）。

可复现验证命令（在仓库根目录运行，纯本地合成响应，不接触真实配置或凭据）：

```sh
# 1. 构建并校验独立产物与清单摘要
node packages/gateway-console/ui-src/build.mjs
node --check packages/gateway-console/dist-ui/app.js
node packages/gateway-console/ui-src/build.mjs --check

# 2. 运行 Node 单元测试（构建确定性、SHA-256 篡改与卫生反例、6 种状态派生、接口分类）
node --test packages/gateway-console/ui-src/test/ui-state.test.mjs

# 3. 运行 Playwright 浏览器验收（隔离副本、零外网请求、6 状态切换、长任务、失败重试、键盘与 375px 窄屏）
python3 -I -B packages/gateway-console/ui-src/test/browser.py
```

---

## 5. 已知限制与回退方式

- **已知限制**：`packages/gateway-console/src/server.mjs` 默认仍从 `public/` 提供旧页面，直到 `#105`（无头模式）与 `#108`（可选 UI 后装与挂载）合入后统一切换到 `dist-ui/`；当前浏览器测试使用 `packages/gateway-console/ui-src/test/browser.py` 中的本地合成控制服务器覆盖全部 6 种协议状态。
- **回退方式**：本交付物完全独立于 `packages/gateway-console/ui-src/`、`packages/gateway-console/dist-ui/` 与 `docs/guide/unigateway-ui.md`，未修改任何现有源码、脚本或锁文件。如需回退，执行 `git revert <commit-sha>` 即可完整恢复，不影响现有 `gateway-console` 运行。
