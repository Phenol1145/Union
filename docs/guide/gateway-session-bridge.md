# UniGateway 业务会话桥接器与双引擎兼容路由

本文说明 `@uni/gateway-client` 中的受限业务会话桥接器（`GatewaySessionBridge` / `ScopedGatewaySession`，跟踪议题 [#82](https://github.com/Phenol1145/Union/issues/82)，父议题 #66，验收议题 #72）。

## 核心架构与边界

1. **按用户、工作区、任务与模块隔离的业务会话**：
   - `createGatewaySessionBridge` 通过 `validateSessionScope` 强制绑定 `(userId, workspaceId, taskId?, moduleId)` 与业务入口类型 `entry`（仅允许 `'vscode' | 'workflow' | 'mcp' | 'workbench'`）。
   - 构造阶段即拒绝任何管理或特权参数（`adminToken`、`managementToken`、`managementSession`、`local: true`、`entry: 'local-admin'`、`channel: 'management-api'`、`cordisContext`、`backendEngine`、`engineHost`、`secrets`、`mgmt_*`/`admin_*` 令牌前缀），并阻止 `gatewayUrl`/`serverUrl` 复用管理端端口、路径或携带 URL 查询凭据。
2. **可见入口 ≠ 写回权限**：
   - `evaluateOperationRoute` 与 `toWebviewSnapshot().capabilities` 显式区分 `visible`（界面可见）、`granted`（当前会话获批）、`writable`（具备写/执行权限）与 `executable`（后端引擎当前在线且已授权）。
   - 缺少对应 `write`/`execute` 授权的调用在本地即以 `FORBIDDEN` 拦截，不依赖“隐藏按钮”作为唯一防线。
3. **双引擎独立接入与旧 `serverUrl` 兼容映射**：
   - 同步接入 UniGateway 业务 RPC（`gatewayUrl`）与双引擎状态（`UniDataEngine` + `UniFlowEngine`），同时保留旧 VS Code / 单引擎 `serverUrl` 兼容连接。
   - `toWebviewSnapshot().capabilities` 与 `routeSummary` 如实记录每项能力的迁移状态：`migrated`（走 `business-rpc`）、`legacy-compat`（走旧 `legacy-server-url`）或 `unavailable`（附带明确原因）。
   - 当仅配置旧 `serverUrl`（`/health` 无 `unigateway` 服务清单）时，自动识别为 `legacy-compat` 模式，允许已兼容的 DataEngine 能力运行，而 FlowEngine 能力明确报告 `ENGINE_UNAVAILABLE`，绝不在前端静默代跑网络、模型或用户代码。

## 会话与订阅失效机制

- **撤权（`revoke` / HTTP 401 / WS 1008）**：立即中止在途请求的 `AbortController`、关闭并清理全部 WebSocket 订阅、抹除内存令牌引用，并使旧会话进入 `revoked` 状态；迟到服务端响应会被代际栅栏丢弃，重放旧句柄均抛出 `SESSION_REVOKED`。
- **局部撤权（`revokeGrant(operationId)`）**：即时撤销指定操作权限并退订对应事件通道，不影响同一会话中其余已授权能力。
- **退出登录（`logout`）**：立即清理内存凭据与活跃会话（`logged_out`），后续重放抛出 `SESSION_LOGGED_OUT`。
- **工作区切换（`switchWorkspace` 或服务端 `vault-switched` 不匹配）**：立即作废旧工作区会话（`switched`）与订阅并递增 `generation`；即使后续切回同名工作区（`A -> B -> A`），旧代际的慢响应也绝不会落入新工作区会话。

## 零泄露与日志/导出脱敏

- `sanitizeSessionText`、`sanitizeSessionData` 与 `sanitizeEndpointForDisplay` 自动擦除注册令牌、`Bearer`/`JWT`/`sk-` 凭据片段、敏感字段（`token`、`auth`、`secretBody`、`stdout`、`stderr`、`vaultRoot`、`workspaceRoot` 等）以及个人本地路径（`/Users/...`、`/home/...`、`C:\Users\...`、`file:///...`）。
- `toWebviewSnapshot()`、`getSanitizedLogs()`、`exportDiagnostics()` 与 `SessionBridgeError.toJSON()` 均只输出脱敏结果，确保 Webview、日志与诊断导出物零敏感凭据与个人路径泄露。

## 双引擎降级、重连与 `unknown` 写入对账

- **独立故障降级**：`refreshHealth()` 按 `/health.services` 独立跟踪 `unidataengine` 与 `uniflowengine`：
  - `UniFlowEngine` 中断时进入 `data-only` 模式，DataEngine 读写正常；Flow 请求立即返回 `ENGINE_UNAVAILABLE`，绝不本地静默代跑。
  - `UniDataEngine` 中断时进入 `flow-only` 模式（若配置了声明 `legacyCompatAllowed` 的兼容 `serverUrl`，则仅对应兼容读取降级走 `legacy-server-url`，未授权兼容的写操作仍拒绝）。
- **`unknown` 写入对账**：
  - 写入操作收到 `{ status: 'unknown' }` 或在传输阶段中断（`NETWORK_ERROR` / `TIMEOUT` / `INTERNAL`）时，写入台账会将其记为 `unknown` 并拒绝同 `idempotencyKey` 的盲目重放（`CONFLICT`）。
  - 通过 `reconcileWrite(id)` 或 `reconnect({ reconcile: true })` 调用只读对账接口，按回执或显式未提交证明收敛为 `committed` 或 `rejected`，并严格限制在原 `(userId, workspaceId, taskId, moduleId)` 作用域内。

## 复验命令

```sh
pnpm --filter @uni/gateway-client build
pnpm --filter @uni/gateway-client test
```

## 已知限制与回退方法

- **已知限制**：`sessionBridge.ts` 负责前端/宿主侧的会话作用域隔离、双引擎健康与路由感知、脱敏及内存态 `unknown` 写入台账；持久化跨进程重连对账仍依赖网关/工作流后端（如 `flow.reconcile`）与上层存储持久化 `operationId`。
- **回退方法**：停止引用 `sessionBridge` 导出或回退对应提交即可恢复既有 `GatewayRemoteClient` 行为，不改动底层线协议类型或已有持久数据。
