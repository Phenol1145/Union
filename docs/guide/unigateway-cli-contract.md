# UniGateway CLI 命令归属与共享管理接口契约

本文档固定 Union 2 中 **UniGateway CLI 的命令归属、环境变量、默认目录/端口与兼容边界**，以及供 **纯 CLI 与可选本机管理 UI 共同消费的版本化管理接口契约**。所有机器可校验常量、类型与校验器均冻结在 [`packages/platform-contracts/src/gatewayManagement.ts`](../../packages/platform-contracts/src/gatewayManagement.ts) 并通过 `@uni/platform-contracts` 导出。

---

## 1. CLI 命令归属、入口与兼容表

当前仓库存在 4 组与网关/数据引擎相关的可执行入口。下表对照真实代码（`packages/unigateway/package.json`、`packages/gateway-console/package.json`、`packages/uni-cli/package.json` 与 `scripts/platform/package-release.mjs`）冻结其职责、参数、状态目录与兼容策略。

| 注册 ID | 归属 | 包名 / 生成脚本 | 命令名 | 实际入口 | 主要参数与子命令 | 环境变量 | 默认状态目录与发现文件 | 默认绑定与端口 | 兼容方案 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `unigateway-standalone-rpc` | UniGateway | `@uni/unigateway` (`packages/unigateway/package.json`) | `unigateway`（工作区 npm bin） | `packages/unigateway/bin/unigateway.mjs` | 仅标志：`--port`、`--state-dir`（无管理子命令） | `UNI_STATE_DIR` | `~/.union`；写 `instances/<pid>.json`（不改写 `active-server.json`） | `127.0.0.1:47290`（仅业务 `/health`、`/rpc`、`/ws`） | 保留独立业务 RPC 路由启动脚本兼容；严禁承接管理命令或管理凭据；后续统一 CLI 通过显式子命令与独立 RPC 入口隔离，避免误连实例。 |
| `unigateway-console-cli` | UniGateway | `@uni/gateway-console` (`packages/gateway-console/package.json`) | `unigateway-console` | `packages/gateway-console/bin/console.mjs` | 子命令：`serve`、`status`、`link`、`client`、`import`、`refresh`、`plan`、`apply`、`start`、`restart`、`stop`、`probe`、`connect`、`disconnect`、`grant`、`revoke`、`logs`、`trace`；标志：`--open`、`--config`、`--state-dir`、`--port`、`--rpc-port`、`--output`、`--help` | `UNI_CONSOLE_STATE_DIR`、`UNI_GATEWAY_CONFIG` | `~/.union/console`；写 `console.json`（0600 私有管理发现与密钥）及隔离的 `instances/<pid>.json` | 管理口 `127.0.0.1:0`（临时回环端口）；内嵌业务 RPC `127.0.0.1:0`（独立回环端口） | Union 2.x 全期保留为本机管理 CLI 稳定兼容别名，与发行包 `./unigateway` 共享状态目录与版本化管理接口契约。 |
| `unigateway-release-wrapper` | UniGateway | `scripts/platform/package-release.mjs`（L17–L22、L79–L83） | `./unigateway`、`./UniGateway.command` | 发行根目录 `./unigateway` 包装 `$ROOT/runtime/node "$ROOT/bin/console.mjs" "$@"`（`UniGateway.command` 固定传入 `serve --open`；同目录打包 `bin/worker.mjs` 与 `bin/recover.mjs`） | 同 `unigateway-console`；默认注入 `UNI_GATEWAY_CONFIG="${UNI_GATEWAY_CONFIG:-$ROOT/config.json}"` | 运行期：`UNI_CONSOLE_STATE_DIR`、`UNI_GATEWAY_CONFIG`；构建期：`UNION_NODE_LICENSE`、`UNION_PUBLISHER_FILE` | `~/.union/console`；`console.json`、`packages/`、`data/<engineId>/`、`trace/recent.json` | 管理口与业务 RPC 分处独立 `127.0.0.1` 临时回环端口 | 固定为终端用户便携发行主命令（`unigateway`）。注意当前发行脚本将包装脚本置于发行根目录 `./unigateway`（而非 `bin/unigateway`）并调用打包后的 `bin/console.mjs`；状态与 `~/.union/active-server.json` 完全隔离。 |
| `unidataengine-control-cli` | UniDataEngine | `@uni/uni-cli` (`packages/uni-cli/package.json`) | **`unidataengine`**、**`ue`**、**`uniengine`**、**`uni`** | `packages/uni-cli/bin/uni.mjs` -> `dist/cli.js` | 生命周期：`start`/`stop`/`restart`/`switch`/`ls`/`list`/`status`/`use`/`logs`（兼容 `server <subcmd>`）与运行态探查 `health`/`sync`/`cypher`/`sql`/`rpc` 等；标志：`-d`/`--daemon`、`--port`、`--host`、`--workspace`/`--vault`、`--materials`、`--product`、`--name`、`--token`、`--url`、`--json`、`-n`/`--lines`、`-f`/`--follow` | `UNI_STATE_DIR`、`UNI_SERVER_URL`、`UNI_VAULTS_REGISTRY`、`UNI_MATERIALS_ROOT`、`UNI_CLI_DAEMON_CHILD`、`UNI_CLI_LOG_FILE` | `~/.union`；读写 `active-server.json`、`instances/<pid>.json`、`logs/server-port-<port>.log` | `127.0.0.1:47290`（冲突自动递增最多 10 次） | **硬性保留给 UniDataEngine 控制面 CLI**，Union 2.x 全期不变。UniGateway 不得抢占、覆盖或挂载这 4 个命令名。 |

> 其他同仓命令（无命名冲突）：`@uni/unidataengine` 声明 `unidataengine-server` / `uniengine-server`，`@uni/uni-mcp` 声明 `uni-mcp`。

### 1.1 硬性保留命令与冲突校验

`@uni/platform-contracts` 冻结如下保留列表与校验函数：

- `RESERVED_DATA_ENGINE_COMMANDS = ['uni', 'ue', 'unidataengine', 'uniengine']`
- `assertNoCliNameConflict(binNames, path = 'bin')`：接受命令名数组或 `package.json` 的 `bin` 映射对象，按**大小写不敏感**规则拦截与保留命令的冲突（兼容 macOS APFS / Windows 大小写不敏感文件系统）及重复声明，冲突时抛出 `ContractError('CONFLICT', ...)`；格式非法时抛出 `ContractError('INVALID_PARAMS', ...)` 且不回显原始输入。

### 1.2 环境变量边界

| 变量名 | 归属 | 适用入口 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `UNI_STATE_DIR` | 共享发现链 | `@uni/unigateway`、`@uni/uni-cli`、`@uni/gateway-client` | `~/.union` | 业务网关与 UniDataEngine 实例注册根目录 |
| `UNI_CONSOLE_STATE_DIR` | UniGateway 管理端 | `@uni/gateway-console`、`./unigateway` | `~/.union/console` | 管理守护进程隔离状态目录（不得与业务目录混用） |
| `UNI_GATEWAY_CONFIG` | UniGateway 管理端 | `@uni/gateway-console`、`./unigateway` | 发行包装默认 `$ROOT/config.json` | 受信部署配置路径 |
| `UNI_SERVER_URL` | 共享发现链 | `@uni/gateway-client`、`@uni/uni-cli` | 无 | 显式覆盖业务 RPC 地址（严禁指向管理端口） |
| `UNI_VAULTS_REGISTRY` | UniDataEngine | `@uni/uni-cli` | `~/.config/unimap/vaults.json` | 默认 Vault 注册表路径 |
| `UNI_MATERIALS_ROOT` | UniDataEngine | `@uni/uni-cli` | `<workspaceRoot>-materials` | 原料库根目录覆盖 |
| `UNI_CLI_DAEMON_CHILD` / `UNI_CLI_LOG_FILE` | UniDataEngine | `@uni/uni-cli`（内部） | 无 | 后台派生守卫与日志路径透传 |
| `UNION_NODE_LICENSE` / `UNION_PUBLISHER_FILE` | 发行构建 | `scripts/platform/package-release.mjs` | 无 | 便携发行打包许可与私有 Ed25519 签名密钥路径（敏感） |

---

## 2. 版本化共享管理接口契约

纯 CLI 与可选本机管理 UI 必须通过同一套版本化管理接口契约通信，不得各自维护隐式协议。

### 2.1 版本协商

- 当前协议主版本：`MANAGEMENT_API_VERSION = 1`
- 支持版本集合：`SUPPORTED_MANAGEMENT_API_VERSIONS = [1]`
- `negotiateManagementApiVersion(requested)`：支持单个正整数或客户端支持版本数组，成功返回冻结的 `{ negotiatedVersion, supportedVersions }`；不兼容或非法输入一律抛出 `ManagementContractError`（继承自 `ContractError`），错误码固定为 `UNSUPPORTED_API_VERSION`，并在 `details.supportedVersions` 返回服务端支持列表（绝不回显非法输入值）。

### 2.2 状态与能力载荷（`validateManagementStatusPayload`）

管理端返回的标准状态快照固定包含以下字段（纯对象、禁止原型链与未声明字段）：

- `status`: `'ready' | 'degraded' | 'starting' | 'stopping' | 'stopped' | 'error'`
- `instanceId`: 当前管理实例唯一稳定标识（所有写操作与计划确认必须精确匹配）
- `pid`: 正整数进程号
- `stateRoot`: 当前管理状态目录路径
- `apiVersion`: 协商后的管理接口版本（`1`）
- `supportedApiVersions`: 包含 `apiVersion` 的去重版本列表
- `capabilities`: `Record<string, { available: boolean; reason?: string; recovery?: string }>`
- `engines`: 受管引擎摘要列表（`id`、`status`、`alive`、`ready`、`version?`、`pending?`、`restarts?`、`autoStart?`、`lastError?`、`capabilities?`）
- `uiAttached`: 布尔值，表示可选管理 UI 是否已挂载
- `mode`: `'headless' | 'with-ui'`（强一致不变量：`(mode === 'with-ui') === uiAttached`）

### 2.3 稳定机器错误码（`MANAGEMENT_ERROR_CODES`）

所有管理契约校验错误均抛出 `ManagementContractError extends ContractError<ManagementErrorCode>`，仅包含 `code`、`message` 和脱敏 `details`（固定字段 `path` 与白名单静态元数据，绝不拷贝令牌、密钥、路径或请求正文）：

| 错误码 | 语义 |
| --- | --- |
| `UNSUPPORTED_API_VERSION` | 请求的 `apiVersion` 不在服务端支持范围内 |
| `INSTANCE_MISMATCH` | 请求的 `instanceId` 与当前运行中的管理实例不一致 |
| `UNAUTHORIZED` | 缺少或无法识别认证凭据类型 |
| `FORBIDDEN` | 凭据类型与通道/调用来源不符（如业务令牌访问管理口、浏览器伪装 CLI 令牌） |
| `LOCAL_CLI_ONLY` | 浏览器管理 UI 尝试调用仅限本机 CLI 的高危操作 |
| `BUSINESS_RPC_FORBIDDEN` | 业务 RPC 通道携带管理操作或管理/管理员凭据 |
| `SCOPE_VIOLATION` | 请求作用域未声明、超出已授予范围或缺少操作所需作用域 |
| `PLAN_EXPIRED` | 变更计划已到达或超过 `expiresAt` 截止时间 |
| `PLAN_INVALID` | 计划或确认载荷缺失、结构非法或 `planDigest` 非 64 位小写 SHA-256 |
| `PLAN_CONFLICT` | `planId`、`instanceId`、`action`、`planDigest` 不匹配，或该 `planId` 已被消费（重放拦截） |
| `INVALID_REQUEST` | 请求不是纯对象、含原型污染/getter/未声明字段或基础类型不合法 |
| `NOT_FOUND` | 请求了未在 `MANAGEMENT_ACTIONS` 注册的管理操作 |
| `TIMEOUT` | 管理操作超时 |
| `INTERNAL` | 内部状态异常 |

### 2.4 动作目录与浏览器 / 本机 CLI 权限边界（`MANAGEMENT_ACTIONS`）

所有管理操作均绑定 `transport: 'management-api'`、`scope`、`surface` 与 `requiresPlanConfirmation`：

| 操作 ID | 所需 Scope | 允许界面 (`surface`) | 需计划确认 | 说明 |
| --- | --- | --- | --- | --- |
| `status.read` | `management:read` | `cli-and-browser` | 否 | 读取状态、模式（`headless`/`with-ui`）与引擎摘要 |
| `capabilities.read` | `management:read` | `cli-and-browser` | 否 | 读取协议版本与能力报告 |
| `health.read` | `management:read` | `cli-and-browser` | 否 | 读取管理进程与引擎探活状态 |
| `logs.read` | `management:read` | `cli-and-browser` | 否 | 读取脱敏白名单事件日志（`redactedOutput: true`） |
| `engines.status` | `management:read` | `cli-and-browser` | 否 | 读取受管引擎与远端连接状态 |
| `packages.list` | `management:read` | `cli-and-browser` | 否 | 列出已安装组件与签名目录 |
| `grants.list` | `management:read` | `cli-and-browser` | 否 | 列出当前授权摘要（不含明文令牌） |
| `plan.preview` | `management:plan` | `cli-and-browser` | 否 | 生成变更计划预览及 SHA-256 摘要 |
| `plan.confirm` | `management:plan` | `cli-and-browser` | **是** | 核验实例/摘要/有效期/单次消费后执行受限计划 |
| `service.bootstrap` | `management:service` | **`local-cli-only`** | 否 | 初始化状态目录、私有凭据与无头配置 |
| `service.start` | `management:service` | **`local-cli-only`** | 否 | 启动本机管理守护进程或受管引擎 |
| `service.stop` | `management:service` | **`local-cli-only`** | 否 | 安全停止本机管理守护进程或受管引擎 |
| `service.repair` | `management:service` | **`local-cli-only`** | **是** | 修复受管运行目录与服务状态 |
| `credentials.rotate` | `management:credentials` | **`local-cli-only`** | 否 | 轮换本机管理密钥并失效旧会话 |
| `client.issue` | `management:credentials` | **`local-cli-only`** | 否 | 签发受限业务会话凭据到 0600 私有文件 |
| `link.issue` | `management:credentials` | **`local-cli-only`** | 否 | 签发一次性短期管理 UI 启动链接 |
| `grants.issue` | `management:grants` | **`local-cli-only`** | 否 | 按作用域签发业务操作授权 |
| `grants.revoke-all` | `management:grants` | **`local-cli-only`** | **是** | 紧急撤销全部活跃授权与会话 |
| `ui.install` | `management:ui` | **`local-cli-only`** | **是** | 安装并挂载可选本机管理 UI |
| `ui.remove` | `management:ui` | **`local-cli-only`** | **是** | 卸载可选管理 UI 并回到无头模式 |
| `rollback.apply-offline-dir` | `management:recovery` | **`local-cli-only`** | **是** | 从离线目录执行受管组件回退 |
| `raw-path.import` | `management:recovery` | **`local-cli-only`** | 否 | 从本机文件系统原始路径导入离线包 |
| `trace.query` | `management:recovery` | **`local-cli-only`** | 否 | 按完整身份与任务核查近期调用链摘要 |

### 2.5 业务 RPC 与管理 API 通道隔离（`validateChannelIsolation`）

- **`business-rpc` 通道**：
  - 仅接受 `business-session` 令牌；携带 `management-cli`、`management-browser` 或 `management-admin` 令牌一律拒绝（`BUSINESS_RPC_FORBIDDEN`）。
  - 严禁调用任何已注册管理操作及管理命名空间（`management.*`、`console.*`、`packages.*`、`credentials.*`、`grants.*`、`service.*`、`supervisor.*`、`rollback.*`、`raw-path.*`、`plan.*`、`ui.*`、`admin.*`、`local-admin.*` 或 HTTP 管理路径），一律拒绝（`BUSINESS_RPC_FORBIDDEN`）。
- **`management-api` 通道**：
  - 拒绝 `business-session` 令牌（`FORBIDDEN`）。
  - 拒绝未知管理操作（`NOT_FOUND`）。
  - 拒绝 `management-browser` 令牌（或 `callerSurface: 'browser-ui'`）调用任何 `local-cli-only` 操作（`LOCAL_CLI_ONLY`）。

### 2.6 请求校验与变更计划确认（`validateManagementRequest` / `validatePlanConfirmation`）

- `validateManagementRequest(raw, context)` 严格执行纯对象校验（拒绝继承链、getter、`__proto__` 与未声明字段），按确定顺序校验 `apiVersion` -> `instanceId`（不匹配报 `INSTANCE_MISMATCH`）-> `callerSurface` 与 `tokenKind`（防伪装/跨通道）-> `action` 与界面隔离 -> `scopes`（不可超出 `context.grantedScopes` 且必须包含 `actionSpec.scope`）-> `params` 深度冻结 -> 需要确认时的 `confirmation`。
- `validatePlanConfirmation(plan, confirmation, nowMs, usedPlanIds)` 严格校验：
  - `planId`、`instanceId`、`action` 一致性（不一致报 `PLAN_CONFLICT`）；
  - `planDigest` 必须为 64 位小写 SHA-256 十六进制字符串并采用常时间比对（格式错报 `PLAN_INVALID`，摘要不符报 `PLAN_CONFLICT`）；
  - `nowMs >= expiresAt` 拦截过期计划（`PLAN_EXPIRED`）；
  - `usedPlanIds` 拦截已消费计划的重放提交（`PLAN_CONFLICT`）；
  - 浏览器端尝试确认 `local-cli-only` 计划直接拒绝（`LOCAL_CLI_ONLY`）。

---

## 3. 可复现验证命令与负面测试摘要

在仓库根目录执行（纯本地运行，无需联网或外部依赖）：

```sh
cd packages/platform-contracts && npm run test
cd packages/unigateway && npm run test
cd packages/gateway-console && npm run test
```

复用的 CLI/UI 双端测试固件位于 [`packages/platform-contracts/test/gatewayManagement.fixtures.mjs`](../../packages/platform-contracts/test/gatewayManagement.fixtures.mjs)，测试套件位于 [`packages/platform-contracts/test/gatewayManagement.test.mjs`](../../packages/platform-contracts/test/gatewayManagement.test.mjs)，公开 TypeScript 类型检查位于 [`packages/platform-contracts/test/public-types.ts`](../../packages/platform-contracts/test/public-types.ts)。

已覆盖的负面测试类别：

1. **保留命令冲突**：`uni`、`ue`、`unidataengine`、`uniengine`、大小写变体 `UNI`、`package.json` 映射冲突与重复命令名均稳定返回 `ContractError('CONFLICT')`；实时读取仓库 `packages/{unigateway,gateway-console,uni-cli}/package.json` 与 `scripts/platform/package-release.mjs` 核对无漂移、无抢占。
2. **版本协商失败**：`0`、`-1`、`2`、`99`、`1.5`、`NaN`、字符串 `'1'`、空数组均稳定返回 `UNSUPPORTED_API_VERSION` 并附带 `supportedVersions: [1]`。
3. **实例错配与认证越权**：跨实例 `instanceId` 返回 `INSTANCE_MISMATCH`；缺少凭据返回 `UNAUTHORIZED`；业务令牌进管理口、浏览器伪装 CLI 令牌、CLI 使用浏览器令牌均返回 `FORBIDDEN`；权限不足或越权申请作用域返回 `SCOPE_VIOLATION`。
4. **浏览器隔离与业务 RPC 隔离**：浏览器调用任意 `local-cli-only` 动作返回 `LOCAL_CLI_ONLY`；业务 RPC 携带任何管理动作/命名空间或管理凭据均返回 `BUSINESS_RPC_FORBIDDEN`。
5. **计划确认安全**：过期与临界过期返回 `PLAN_EXPIRED`；摘要/实例/计划 ID 不匹配与重复消费返回 `PLAN_CONFLICT`；非 SHA-256、大写摘要、倒置时间戳、缺失字段与 getter 陷阱返回 `PLAN_INVALID`。
6. **零凭据泄漏与防原型污染**：所有负例携带合成秘密标记 `tok_secret_never_leak_*`，断言错误消息与序列化 JSON 均不包含秘密值；getter / 原型继承 / `__proto__` 注入均在未触发 getter 的前提下拒绝。

---

## 4. 已知边界与回退方式

- **已知边界（#104 范围）**：本阶段仅冻结 CLI 命令归属表、版本化共享管理接口契约、双端测试固件与仓库一致性校验；无头守护进程实现（`mode: 'headless'`）、可选 UI 安装/卸载与完整 CLI 执行流将在后续子任务 **#105** / **#106** 接入本契约。当前 `packages/gateway-console/src/server.mjs` 仍保留既有 `/manage` 运行逻辑以确保零回归。
- **回退方式**：本次变更仅新增 `packages/platform-contracts/src/gatewayManagement.ts`、对应导出/测试固件及本文档，未修改运行时守护进程、发行脚本或用户数据目录。回退只需 `git revert` 本提交并重新运行 `cd packages/platform-contracts && npm run build`，不影响任何既有实例、配置或业务扩展。
