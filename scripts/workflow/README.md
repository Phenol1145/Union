# 工作流与 UniEngine 之间的受限接口

[#9](https://github.com/Phenol1145/Union/issues/9) 的[适配器](adapter.mjs)可作为 Node `http.createServer` 的处理器。[#11](https://github.com/Phenol1145/Union/issues/11) 将工作流写入、项目版本和操作回执放在同一套 UniManager 数据库中。调用方以独立的 Bearer 令牌访问，权限由服务端配置。

| POST 路径 | 权限 | JSON 输入 | 成功结果 |
| --- | --- | --- | --- |
| `/v1/issues/read` | `read` | `{"identifier":"FLOW-1"}` | HTTP 200，返回当前任务的编号和标题 |
| `/v1/issues/target` | `create` | `{}` | HTTP 200，返回 `targetVersion` |
| `/v1/issues/create` | `create` | `operationId`、`title`、`inputVersion`、`targetVersion` | 首次 HTTP 201，重复 HTTP 200。两者均返回原编号和原提交的标题 |
| `/v1/issues/status` | `create` | `{"operationId":"…"}` | HTTP 200，返回对账状态。成功的回执含任务编号和输入、目标版本，不含正文 |

## 插件工作台

运行 `pnpm workflow:desk` 启动[本机工作台](../../docs/guide/workflow-plugins.md)。[研究工作流](../../docs/guide/research-workflow.md)按当前摘录与版本校验写入，[专业工具](../../docs/guide/professional-workflow.md)按操作号对账。该宿主使用独立的回环服务和合成数据库。它的 `/api/` 接口只供本机试用，不能直接暴露到外部网络。

## 单元格与导图

[双向试点](../../docs/guide/workflow-pilot.md)使用独立的受限接口、临时集合与两个可替换的插件。下文的任务编号、项目权限和重试协议只适用于 UniManager。

## 创建与重试

1. 宿主把一个专用网关的 `projectId` 和 `projectKey` 绑定到适配器。每个有 `create` 权限的授权项还必须指定稳定的 `flowId`，可用 1 至 64 位英文字母、数字、下划线和连字符。不要把密钥或用户内容用作标识。工作流不能指定其他项目、流程、上游地址或方法。
2. 预览时获取项目版本。它覆盖项目元数据和任务编号分配。项目修改、传统入口新建任务、并发流程创建任务都会使原预览失效。它不用于保护已有任务的更新。
3. 用户确认或命中已授权的后台策略后，为此次**逻辑操作**生成小写 UUID，存下原始请求。`inputVersion` 取所选输入版本的 SHA-256 小写十六进制摘要。管理器会另外核对标题摘要，避免沿用错误的输入版本。标题须为 1 至 200 个字符，无前后空白、换行或空字符。
4. 发送创建请求。重复投递必须原样复用请求体，即使目标版本已经变化。先前的同一操作优先返回原回执。发送相同内容但生成新 ID 表示另一项意图，需重新预览和确认。
5. 连接中断、收到 HTTP 503 或结果无法确认时，用同一 ID 查询 `status`。不要因超时而改用新 ID。需要再次提交时只允许发送原请求。

| 状态或错误 | 处理方式 |
| --- | --- |
| `committed` | 原写入已确认。用返回的编号定位任务。后续编辑保留，不会重写标题。 |
| `not_found` | 当前库暂未找到回执。核实原实例和流程，等待对账或重投原请求。 |
| `stale` / 409 `STALE_TARGET` | 该预览已过期。原操作保留为拒绝记录，重新选择目标、确认并用新 ID 提交。 |
| 409 `OPERATION_CONFLICT` | 同一 ID 的标题、输入版本、目标、预览版本或流程不符。停止并核对原始请求。 |
| `unknown` / 409 `OUTCOME_UNKNOWN` | 存在回执但原记录无法定位，例如任务已被删除。保留现场，人工核对后再决定是否创建。 |
| 503 `OUTCOME_UNKNOWN` | 传输或上游异常，暂时无法确定写入结果。按上一步查询。 |

## 部署与审计

`gatewayUrl` 必须显式指定 HTTPS 源或回环 HTTP 源，禁止重定向和自动发现。`gatewayToken` 和每条 `permissions` 中的 `token` 应是不同的高熵随机值，长度 24 至 256 个可见 ASCII 字符。`actions` 只接受 `read` 和 `create`。部署在受控网络中，由服务端管理密钥，禁止转发请求头、正文和上游错误原文。请求体只接受 JSON，最大 16 KiB。未认证返回 401，权限不足或读取范围不符返回 403。读取不存在的任务返回 404。

**兼容性**　旧的仅传标题的工作流请求会被拒绝。请一起升级适配器和网关。新的 RPC 是 `manager.workflowTarget`、`manager.workflowIssueCreate` 和 `manager.workflowStatus`，不会回退到无回执的普通 `manager.issueCreate`。手工新建任务仍走原入口。

[写入实现](../../packages/uniengine/src/manager/workflow.ts) 在 SQLite 写事务内完成操作比对、版本检查、任务与指针创建、回执和审计记录。`manager_workflow_operations` 保存操作 ID、流程、目标、版本、摘要、结果 ID 与编号。`manager_workflow_audit` 按操作 ID 记录尝试时间和结果。两表均不写标题、请求体或凭据。正常任务仍在业务表中保存标题。派生的项目档案与创建事件在事务提交后更新。若进程恰在提交后退出，重放不会补发事件，应以回执和业务记录为准。

去重范围是同一管理器数据库。不要在重试期间切换 Vault、清空回执或把同一个流程指向不同存储副本。投产前备份数据库，回退时先暂停工作流，保留操作表与审计表供核对，勿用旧客户端重放未决写入。该事务不覆盖外部服务、文件镜像和消息送达。

[恢复测试](recovery.test.mjs) 用独立进程、真实认证网关、断开响应的代理和失败注入覆盖以上路径。[适配器测试](adapter.test.mjs) 包含完整授权配置。

## 类型化选区与回执

[#37 的双向演练](../../docs/guide/typed-roundtrip.md)将获准的文本单元格交付为独立 `.um`，也能从无摄入历史的导图开始。宿主为选中节点生成一次性预览，编排器只拿到任务号。回写使用 #11 的版本检查、操作回执和写后查询。上面的 #9 普通创建接口保持原样，无法代替带回执的提交。

```sh
node --test scripts/workflow/typed-roundtrip.test.mjs
```

测试在临时 SQLite 上挂载正式 UniManager 回执服务，通过本机 HTTP 网关验证。宿主须显式绑定网关，配置和试验边界见指南。

## 能力矩阵与回退演练

[#38 的回退脚本](typed-rollback.mjs)在新建的临时目录中模拟升级，保存升级后的内容，关闭类型与视图的功能开关，再按 I0 清单还原并从旧入口重开。双向流程需要显式启用，未绑定 #11 网关时保持关闭。能力表、切换条件与故障注入结果见[指南](../../docs/guide/typed-views.md)。

```sh
node --test scripts/workflow/{typed-rollback,typed-rehearsal,typed-faults}.test.mjs
node scripts/workflow/typed-rollback.mjs capabilities
# 在新目录自建合成库并核对降级、旧版重开、修订、草稿与独立制品
node scripts/workflow/typed-rehearsal.mjs --out ./trial
```

## 复验

在根目录执行，使用 Node 24、pnpm 11 和本地回环端口。网关样例均使用临时数据。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter './packages/*' -r run build
node --test scripts/workflow/*.test.mjs scripts/dsh-plugin-matrix.test.mjs \
  packages/dsh-plugin-*/tests/*.test.mjs packages/gateway-client/test/*.test.mjs \
  packages/uniengine/test/gateway.test.ts packages/uniengine/test/gatewayServer.test.ts \
  packages/uniengine/test/unimanager.test.ts packages/view-sdk/test/*.test.mjs
node --test packages/uniengine/test/markdownReplay.test.ts packages/uniengine/test/uniditSidecar.test.ts
```

[DSH 集成测试](dsh-gateway.test.mjs) 逐包检查真实网关认证、方法注册和失败语义，并实际写入、读取 `.um` 与查询指针。[协议矩阵](../dsh-plugin-matrix.test.mjs) 覆盖其他请求格式和异常响应。外部搜索、Office 转换和 Python 单元执行仅验证协议。重复物化与过期草稿的处理见 [Markdown 与回写](../../docs/guide/markdown-replay.md)。完整 Webhook 验证见 [Activepieces 开发环境](../../deploy/activepieces/README.md)。独立制品的双向数据约定见[三种 Form](../../docs/superpowers/specs/2026-12-16-three-forms.md)。
