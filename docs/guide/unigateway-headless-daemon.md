# UniGateway 无界面管理守护进程与单实例生命周期

本文档说明 Union 2.1 中 `@uni/gateway-console`（**#105** / `OPEN-7.b`，验收单 **#101**）在解耦静态网页资产与浏览器会话后的无界面管理服务架构、单实例锁机制、通道隔离实现及验证方法。

---

## 1. 无头默认模式与可选 UI 挂载

`startConsole` 与 CLI `serve` / `start` 默认以 **`mode: 'headless'`、`uiAttached: false`** 启动：

- **无静态资源与浏览器依赖**：不读取、不要求 `public/` 或 `dist-ui/`，可在无浏览器、无 VS Code、未安装任何受管引擎的纯终端/容器环境中正常启动并探活。
- **默认禁用网页与会话入口**：
  - `GET /`、`GET /app.js`、`GET /style.css` 一律返回 `404`（`NOT_FOUND`）；
  - `POST /session` 一律返回 `404`（`NOT_FOUND`）；
  - 不签发 `#nonce` 启动链接（`startConsole` 返回 `url: undefined`），不拉起浏览器；
  - 管理动作 `link` / `link.issue` 返回 `403`（`UI_NOT_ATTACHED`）；
  - 未传入 `--with-ui` 时单独使用 `--open` 将直接以非零退出码拒绝（`UI_NOT_ATTACHED`）。
- **显式挂载 UI（`--with-ui` / `withUi: true`）**：
  - 启动前检查 UI 静态资产完整性，缺失时拒绝启动（`UI_ASSETS_MISSING`）；
  - 资产就绪后切换为 `mode: 'with-ui'`、`uiAttached: true`（满足 `#104` 不变量 `(mode === 'with-ui') === uiAttached`），按需开启静态路由、`#nonce` 一次性启动链接、`POST /session` 及可选 `--open`。

---

## 2. `GET /health` 探活与管理接口通道隔离

### 2.1 本机回环探活端点 (`GET /health`)

- 管理服务提供 `GET /health`，强制校验本机回环 `Host` 与 `Origin` 头（不匹配返回 `403 FORBIDDEN`）。
- 返回经 `@uni/platform-contracts` 中 `validateManagementStatusPayload` 严格校验的纯 JSON 载荷（仅包含 `status`、`instanceId`、`pid`、`stateRoot`、`apiVersion`、`supportedApiVersions`、`capabilities`、`engines`、`uiAttached`、`mode`），**绝不含任何密钥、会话令牌或启动 nonce**。
- 当未安装任何引擎时，管理守护进程本身报告 `status: 'ready'`（`engines` 中各配置引擎状态为 `not-installed`）；当受管引擎处于 `failed`/`degraded` 或离线目录校验失败时，报告 `status: 'degraded'`。

### 2.2 `#104` 通道隔离 (`validateChannelIsolation`)

管理端口与内嵌业务 RPC 端口分别监听独立回环端口，并在运行时强制执行 `@uni/platform-contracts` 的 `validateChannelIsolation`：

- **业务凭据禁止访问管理接口**：向 `POST /manage` 或 `POST /import` 传入 `business-session` 令牌时返回 `403 FORBIDDEN`；无效/伪造令牌返回 `401 UNAUTHORIZED`。
- **管理凭据与管理动作禁止进入业务 RPC**：业务 RPC 监听器拒绝管理密钥与管理动作/命名空间（如 `management.*`、`service.*`）；`management.mjs` 在策略注册阶段同时校验所有业务操作均通过 `validateChannelIsolation('business-rpc', ...)`。
- **浏览器令牌严格受限 (`LOCAL_CLI_ONLY`)**：在 `--with-ui` 模式下，浏览器会话令牌（`management-browser`）仅允许调用 `cli-and-browser` 动作，尝试调用 `local-cli-only` 动作（如 `service.start`、`service.stop`、`grants.issue`、`grants.revoke-all`、`trace.query`、`client.issue`、`link.issue`、`ui.install`、`ui.remove`、`rollback.apply-offline-dir`、`raw-path.import` 或 `POST /import`）一律返回 `403 LOCAL_CLI_ONLY`。
- **版本与实例绑定**：结构化管理请求经 `validateManagementRequest` 校验 `apiVersion`（不兼容返回 `400 UNSUPPORTED_API_VERSION` 并附带 `supportedVersions`）与 `instanceId`（错配返回 `409 INSTANCE_MISMATCH`）。

---

## 3. 前台 / 后台生命周期与单实例锁

### 3.1 CLI 生命周期命令

- **前台运行**：`unigateway-console [--state-dir DIR] serve [--config FILE] [--port N] [--rpc-port N] [--with-ui [--open]]`（或 `start --foreground`）。
- **后台守护进程**：
  - `unigateway-console start [--config FILE] [--port N] [--rpc-port N] [--with-ui]`（无 `<engineId>` 参数）或 `serve --daemon` / `-d`；
  - 后台子进程以 `detached: true`、`UNI_CONSOLE_DAEMON_CHILD=1` 派生，stdout/stderr 重定向至 `<stateDir>/logs/console.log`（`0600` 权限，绝不写入 `console.json` 密钥或 `#nonce`），在父进程退出与终端关闭后保持运行；
  - `unigateway-console stop`（无 `<engineId>`）：通过受保护的管理控制通道优雅停服并等待进程退出（超时兜底 `SIGTERM`/`SIGKILL`），未运行时以非零退出码返回 `NOT_RUNNING`；
  - `unigateway-console restart`（无 `<engineId>`）：停服旧实例并继承既有配置（或使用新传入参数）重启新后台实例；
  - `unigateway-console status` / `health`：返回运行状态，未运行或清理过期状态后报告 `status: 'stopped'`、`running: false`。
- **受管引擎兼容**：传入 `<engineId>` 时（`start <id>` / `stop <id>` / `restart <id>` / `probe <id>`），保持既有受管引擎启停、自启动（`autoStart`）与能力探活逻辑不变。

### 3.2 每状态根单实例锁与异常自愈

每个隔离状态目录 `<stateDir>` 独立维护以下私有状态文件（目录 `0700`，文件 `0600`，拒绝符号链接与越权权限 `UNSAFE_STATE`）：

- `console.lock`：通过临时文件 + 原子 `linkSync` 创建的单实例排他锁，记录 `{ pid, instanceId, stateDir, startedAt }`；同状态根并发或重复启动时直接拒绝 `ALREADY_RUNNING`，绝不中断已运行实例。
- `console.pid`：原子写入的实例运行元数据（不含敏感密钥）。
- `console.json`：CLI 私有管理发现与认证凭据（仅含 `{ pid, instanceId, origin, secret }`）。

**异常退出、端口冲突与过期发现记录自愈**：

- 当 `cleanupStaleState` 检测到锁/发现文件中的 PID 已退出（`ESRCH`），或 `console.json` 指向已不可达回环端口（`ECONNREFUSED`）时，仅清理该状态根自身对应的 `console.lock`、`console.pid`、`console.json` 及匹配的过期 `instances/<deadPid>.json`。
- 启动遭遇 `EADDRINUSE` 端口冲突或配置错误时，仅回滚本次尝试持有的锁与文件，**绝不误删 `<stateDir>/data/`、`packages/`、`trace/` 任务数据，也绝不干扰其他隔离 `<stateDir>` 的实例**。

---

## 4. 验证命令与已知边界

```sh
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
npm --prefix packages/gateway-console run build
npm --prefix packages/gateway-console test
(cd packages/platform-contracts && npm run test)
node --test scripts/platform/package-release.test.mjs scripts/platform/standalone-gateway.test.mjs
node scripts/ci/run-group.mjs --group basic/core --out /tmp/core-105
```

- **已知边界**：
  - `scripts/platform/package-release.test.mjs` 中的便携压缩包端到端用例在未设置 `UNION_NODE_LICENSE` 时自动跳过（与既有基线一致）；
  - 可选管理 UI 后装/卸载动作（`ui.install` / `ui.remove`）与完整终端首装向导分别在下游 **#108**、**#106** 接入；
  - Windows x64 / Linux x64 跨平台 CI 复验将在 **#143** / **#144** 执行覆盖。
- **回退方式**：如需回退本任务改动，可执行 `git revert <commit-sha>`，并重新运行 `npm --prefix packages/gateway-console test`；变更严格隔离在 `@uni/gateway-console` 及其测试/文档中，不改写用户数据或 `~/.union/active-server.json`。
