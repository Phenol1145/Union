# Union Workbench 身份与智能体批次指南（`#132` / `OPEN-10.h`）

> 实现单：**#132** (`OPEN-10.h`) · 独立验收：**#111** (`R1.10`) · 前置依赖：**#126**、**#127**

本文说明 Union Standalone Workbench 如何按需加载并隔离 **UniIdentity**、**UniSkills**、**UniAgents** 与 **UniMCP** 四个模块，在无 VS Code 与无管理 UI 依赖的前提下实现显式权限作用域、撤权/切工作区即时阻断与零密钥泄露。

## 1. 模块目录与复用架构

- `apps/unimap-desktop/desktop/modules/agents/security.ts`：
  - 复用 `#126` (`@/services/workbenchSession`) 的脱敏与管理凭据拦截契约（`sanitizeWorkbenchText` / `sanitizeWorkbenchData` / `assertNoAdminOrManagementToken` / `rejectManagementSigning`）及 `#127` (`../../adapters/security`) 的宿主注入防护（`assertNoForbiddenHostInjection`）。
  - 提供 `AuthorizationGrantLedger`：追踪按 `(workspaceId, identityId, generation)` 隔离的显式授权与审计日志，维护 `startupCredentialProbes === 0` 不变量。
- `apps/unimap-desktop/desktop/modules/agents/uniidentity.ts`：
  - `UniIdentityWorkbenchAdapter`：提供工作区隔离的合成身份、片段（`SYSTEM.md`、`SOUL.md`、`WORLD.md`）启停与重排、以及确定性 `compositionSha256` 提示词组合。
  - **严格边界**：浏览、选择或组合身份仅返回提示词上下文，绝不触发启动凭据探测，亦不授予任何工具、Agent 或 MCP 执行权限（`grantedToolPermissions: []`、`mcpAuthorized: false`）。
- `apps/unimap-desktop/desktop/modules/agents/uniskills.ts`：
  - `UniSkillsWorkbenchAdapter`：复用 `@uni/uniagents` 的 `SkillVault` 与 `SkillEngine`，提供零 Node 依赖的 `SKILL.md` Frontmatter 解析、工作区优先级排序（`orderSkills`）以及受显式授权保护的技能调用（`invokeSkill`）。
  - 浏览或重排技能列表绝不自动授予工具或扩展执行权限。
- `apps/unimap-desktop/desktop/modules/agents/uniagents.ts`：
  - `UniAgentsWorkbenchAdapter`：复用 `@uni/uniagents` 的 `EntityEngine`、`AgentCoordinator`、`AgentTaskManager`、`TelemetryCollector`、`CommunicationMemoryEngine` 与 `PiAgentCoreRuntime`，接入 `#126` `WorkbenchBusinessSession` 与 `#127` 选区服务。
  - 支持声明与实例化模型任务执行单元，派发后生成经脱敏的 `AgentTaskReceipt`（含 `unisess://agent_task/<id>` 指针），不依赖管理 UI 代签或代理。
- `apps/unimap-desktop/desktop/modules/agents/unimcp.ts`：
  - `UniMcpWorkbenchAdapter`：复用 `@uni/uni-mcp` 的 `UniMcpPolicy`（`readOnly`、`allowedNamespaces`、`deniedTools`）与 `McpJsonRpcDispatcher`（标准 MCP JSON-RPC 2.0 `initialize` / `tools/list` / `tools/call` / `resources/list` / `resources/read`）。
  - 每次工具调用均在显式授权校验与策略评估通过后执行，并在异步返回后再次核验授权代际，阻断并发撤权/切工作区后的迟到回执。
- `apps/unimap-desktop/desktop/modules/agents/runtime.ts`：
  - `createAgentsWorkbenchBatchRuntime()`：统一编排四模块生命周期、注册至 `#127` `FrontendHost`（`union.uniidentity`、`union.uniskills`、`union.uniagents`、`union.unimcp`）、统一 UI 快照与诊断导出。

## 2. 安全边界与失效阻断规则

| 场景 | 预期行为 | 错误码 |
| --- | --- | --- |
| 启动/列举/选择身份/排序技能 | 不探测系统钥匙串或个人凭据（`startupCredentialProbes === 0`），不授予工具权限 | `AUTHORIZATION_REQUIRED`（若直接调用执行） |
| 传入 `adminToken`、`managementSession`、`managementUrl`、`SecretStorage`、`vscode` 或调用管理 UI 代签 | 立即拒绝，禁止业务路径依赖管理 UI | `FORBIDDEN` |
| `revokeGrant` / `revokeSession` | 立即递增会话代际，在途请求与后续重放全部阻断 | `REVOKED` |
| 授权超过 `ttlMs` | 拒绝继续执行或重放旧授权 | `SESSION_EXPIRED` |
| 切换身份（`switchIdentity`） | 立即吊销旧身份授权并拒绝旧身份请求 | `IDENTITY_MISMATCH` / `REVOKED` |
| 切换工作区（`switchWorkspace`） | 立即吊销原工作区授权与会话令牌，隔离身份/技能/回执/记忆并拒绝跨区重放 | `WORKSPACE_MISMATCH` |
| `UniMcpPolicy` 违规（只读写入/越权命名空间/禁用工具） | 拒绝调用并写入脱敏审计日志 | `FORBIDDEN`（附 `READ_ONLY_VIOLATION` / `NAMESPACE_NOT_ALLOWED` / `TOOL_DENIED`） |
| 金丝雀密钥 / API Key / 个人本机路径 | UI 快照、回执、异常消息与导出日志自动脱敏为 `[REDACTED]` / `<redacted-path>` | — |

## 3. 复现与验证命令

```sh
# 1. 构建工作区包（含 @uni/uniagents、@uni/uni-mcp、@uni/subplugin-sdk）
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 校验独立桌面工作台类型检查与 Vite 生产打包
pnpm --filter @uni/unimap-desktop typecheck && pnpm --filter @uni/unimap-desktop build

# 3. 运行本批次专项测试与全量 Vitest
pnpm exec vitest run tests/workbenchBatch132.test.ts
pnpm exec vitest run --maxWorkers=3
```

## 4. 已知限制与回退方法

- **已知限制**：
  - 当前未修改 `apps/unimap-desktop/desktop/panels/registry.ts` 与 `DesktopShell.vue`（由前置/整合波次统一接线），本批次提供独立浏览器安全适配器、Runtime 与 Subplugin 模块注册契约并在 Vitest 中与 `#127` 双宿主及 `@uni/uni-mcp` 服务契约联测。
  - 独立桌面端浏览器构建不绑定 VS Code `SecretStorage` 或本机终端，外部工具与模型远端执行需经由 `#126` 业务会话路由至受控 UniGateway。
- **回退方法**：
  - Git 回退：`git revert <commit-sha>`（仅涉及 `apps/unimap-desktop/desktop/modules/agents/`、`tests/workbenchBatch132.test.ts` 与 `docs/guide/workbench-agents.md`，不影响其他模块与现有构建）。
