# 工作流与 UniEngine 之间的受限接口

[#9](https://github.com/Phenol1145/Union/issues/9) 的 [适配器](adapter.mjs) 是可以传给 Node `http.createServer` 的请求处理器。它只开放两个操作，分别需要 `read`、`create` 授权。调用方使用独立的 Bearer 令牌。生产接入前应在受控网络中部署并由服务端管理密钥。

| 请求 | JSON 输入 | 成功结果 |
| --- | --- | --- |
| `POST /v1/issues/read` | `{"identifier":"FLOW-1"}` | HTTP 200，仅返回 `identifier` 和 `title` |
| `POST /v1/issues/create` | `{"title":"Example"}` | HTTP 201，仅返回新建任务的 `identifier` 和 `title` |

配置由宿主提供，见[可执行测试](adapter.test.mjs)。`gatewayUrl` 必须显式指定 HTTPS 源或回环 HTTP 源，禁用自动发现和重定向。`gatewayToken` 和每条 `permissions` 中的 `token` 应使用不同的高熵随机值，长度 24 到 256 个可见 ASCII 字符。`permissions` 的每一项只授予其 `actions` 列出的操作。

将 `projectId` 和 `projectKey` 绑定到专用网关中的一个项目。创建请求携带内部 ID 和 `expectedProjectKey`，在管理器分配编号前核验两者。应同时部署当前版本的管理器和适配器，旧网关会忽略新字段。读写返回前再次核对 ID、键和结果。不要向此网关开放切换 Vault 的入口。工作流不能传项目、方法、上游地址或额外字段。

请求体只接受 JSON，上限为 16 KiB。未认证返回 401，权限或目标不符返回 403，找不到记录返回 404。上游失败、错误响应或无法确认结果时返回 502，不转发错误原文。写入超时后实际结果可能未知，请先对账。[#11](https://github.com/Phenol1145/Union/issues/11) 处理重复投递和恢复。本例禁用自动重试。

## 类型化选区与回执

[#37 的双向演练](../../docs/guide/typed-roundtrip.md)将获准的文本单元格交付为独立 `.um`，也能从无摄入历史的导图开始。宿主为选中节点生成一次性预览，编排器只拿到任务号。回写使用 #11 的版本检查、操作回执和写后查询。上面的 #9 普通创建接口保持原样，无法代替带回执的提交。

```sh
node --test scripts/workflow/typed-roundtrip.test.mjs
```

测试使用临时 SQLite、独立回环网关和合成的 #11 接口。真实网关可由宿主显式绑定，配置和试验边界见指南。

## 能力矩阵与回退演练

[#38 的回退脚本](typed-rollback.mjs)在新建的临时目录中模拟升级，保存升级后的内容，关闭类型与视图的功能开关，再按 I0 清单还原并从旧入口重开。双向流程在真实网关提供 #11 方法前保持关闭。能力表、切换条件与故障注入结果见[指南](../../docs/guide/typed-views.md)。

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
```

[DSH 集成测试](dsh-gateway.test.mjs) 逐包检查真实网关认证、方法注册和失败语义，并实际写入、读取 `.um` 与查询指针。[协议矩阵](../dsh-plugin-matrix.test.mjs) 覆盖其他请求格式和异常响应。外部搜索、Office 转换和 Python 单元执行仅验证协议。完整 Webhook 验证见 [Activepieces 开发环境](../../deploy/activepieces/README.md)。独立制品的双向数据约定见[三种 Form](../../docs/superpowers/specs/2026-12-16-three-forms.md)。
