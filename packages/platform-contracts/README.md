# @uni/platform-contracts

#45 的包清单、业务操作与运行期授权契约。纯 ESM，无运行时依赖。宿主、网关和三个业务入口都可导入公开包。旧视图的摘要、挂载批准与隔离仍由 `@uni/view-sdk` 处理。

## 从同一份 JSON 声明读取操作

[可运行夹具](test/fixtures.mjs) 覆盖运行时、插件、内核、前端和资源五类包，以及查询、工作流写入和异步任务。在本包目录构建后可用 Node ESM 运行这段示例。

```js
import { validatePackages, operationsFor, GrantStore, validateResult } from '@uni/platform-contracts'
import { packages } from './test/fixtures.mjs'

const plan = validatePackages(packages, { platform: 'linux-x64' })
const operations = plan.flatMap(pkg => pkg.operations)
const store = new GrantStore()
store.grant({
  id: 'grant-1', operationId: 'search.local.v1',
  userId: 'alice', workspaceId: 'lab', permissions: ['read'],
})

for (const entry of ['vscode', 'workflow', 'mcp']) {
  const catalog = operationsFor(operations, entry)
  const request = { id: 'rpc-1', ns: 'search', method: 'local', params: { q: 'crystal' } }
  const caller = { entry, userId: 'alice', workspaceId: 'lab' }
  const { operation, params } = store.prepare(catalog, request, caller)
  const result = validateResult(operation, [{ text: params.q, score: 1 }])
  console.log(entry, operation.provider, result)
}
store.revoke('grant-1')
```

`operationsFor` 只筛选入口可见性。认证后的宿主从受信会话构造 `caller`，从已验收的包目录选择操作，保留本地策略的额外限制。前端和插件不可控制授权表、调用者、转发目标或注册操作。每次执行前调用 `prepare`，等价于依次选择版本、检查授权、验证参数并提取标识。提供者返回后调用 `validateResult`。不要把上次通过的结果当作下次调用的凭据。

## 清单和版本

- `validateManifest(json)` 验证单包。新清单使用 `schemaVersion: 1`、稳定的 `id`、三段数字 `version`，`kind` 可取 `runtime`、`plugin`、`kernel`、`frontend`、`resource`。宿主 `host` 使用 `unidataengine`、`uniflowengine` 或 `unigateway`。旧名在兼容入口解析，不生成第二份注册。
- 挂载前用 `validatePackages(all, { platform })` 校验整个候选目录，返回依赖在前的顺序。平台按 `platforms` 字面匹配或接受 `*`，省略选项时只检查声明格式。依赖表使用精确版本或 `^1.2.3` 一类范围，兼容升级保留首个非零位及其左侧数字，`^0.0.0` 仅接受原值。冲突表为包 ID 数组。缺项、重复、互斥、环及版本不兼容均阻止生效。
- 每项 `operations` 声明唯一的 `id`、`ns`、`method`、`contractVersion` 与本包 `provider`。同一命名空间、方法和版本只允许一个提供者。同时保留多个版本时需不同定义 ID 和独立授权。`resolveOperation` 按请求版本精确选择，旧请求省略版本时只接受唯一的 1.x，拒绝歧义。同步模式 `sync` 的 `output` 描述结果，任务模式 `task` 描述提交回执。
- `input` 必须是对象，`output` 可为任一受支持类型。两者使用受限的 JSON Schema 语法，支持 `string`、安全 `integer`、有限 `number`、`boolean`、`null`、带 `items` 的 `array`、带 `properties` 和可选 `required` 的 `object`。拒绝未声明字段，`additionalProperties` 只可显式设为 `false`，类型最多嵌套 32 层。清单、参数、结果均按普通 JSON 数据读取，独立复制并冻结。对 TypeScript 字面量用 `as const satisfies OperationDefinition` 可从同一声明推导输入与输出，见[编译测试](test/public-types.ts)。业务约束和 Medium 协议仍由各自的校验器负责。

## 授权与撤回

`permissions` 区分 `read`、`write`、`network`、`execute` 和 `local-admin`。同一用户、同一操作的有效授权累加，必须包含全部必需权限。只填 `userId` 适用于该用户的所有工作区，加入 `workspaceId` 限定工作区，额外加入 `taskId` 限定其中的任务。每条授权有唯一 ID，撤销后下次检查立即失效。宿主变更可信提供者时应撤销旧授权。

委托保留原用户与范围，每跳由宿主传入累积收窄的 `delegatedPermissions`，不得超出原授权。管理操作需同时声明 `local-admin` 入口和同名权限，且仅接受经过认证、有明确授权的本机管理端直接调用。远端、委托、工作流、UniMCP 或普通 VS Code 入口均不能执行管理操作。

## 线协议与标识

| 字段 | 含义 |
| --- | --- |
| `operation.id`、授权的 `operationId` | 可注册和授权的操作定义 |
| `request.id` → `requestId` | 本次 RPC 的请求与应答关联 |
| `idempotencyKey` | 一次业务提交，重试可复用 |
| `params.operationId` | 既有 `manager.workflowIssueCreate` 等的提交幂等标识，按旧协议原样保留 |
| `caller.taskId` | 已授权的任务范围，独立于新任务产生的回执 |
| `traceId` | 一条调用链的跟踪标识 |

旧 `ns`、`method`、`params` 映射保持不变，省略 `params` 等同空对象。错误为 `ContractError`，序列化保留 `code`、`message`、`details.path`。无身份报 `UNAUTHORIZED`，越权报 `FORBIDDEN`，未知方法报 `METHOD_NOT_FOUND`，参数不合报 `INVALID_PARAMS`，版本冲突报 `CONFLICT`，提供者结果不符报 `INTERNAL`。沿用网关的 `ok: false` 和原请求标识，HTTP 200 也可能表示业务失败。

本包只保存进程内授权，不签发凭据、不运行插件、不持久化任务或执行去重。仓库根目录运行 `pnpm --filter @uni/platform-contracts test` 复验。回退时保留原有请求与业务数据，停用新目录和授权入口。
