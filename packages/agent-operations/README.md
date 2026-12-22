# 版本化身份、技能和智能体操作

`@uni/agent-operations` 增加可选的三入口操作。现有 UniIdentity、UniSkills、UniAgents、UniMCP 扩展和配置保留。迁移按工作区显式导入，旧会话和文件保持原样。

## 部署

打包端可从 `@uni/agent-operations/plugins` 导入下列插件工厂和常量。该子路径只需 Node 24 和 `@uni/platform-contracts`。按各自宿主核准 `dataManifest` 与 `flowManifest`，由 UniGateway 同时配置三项。只允许指定的上级操作委托访问数据接口，务必保留 `delegatedOnly`，避免业务会话直接读取身份正文。

```js
const gateway = createGateway({ approved: [dataManifest, flowManifest], delegations, delegatedOnly, audit })
```

- **UniDataEngine** 在受信任入口调用 `createCatalog({ db: kernels.db, workspaceId, composeSessionSystemPrompt, roots })`。从 `@uni/unidataengine/agents` 注入现有组合器。三个绝对路径 `roots.materialsRoot`、`roots.workspaceRoot`、`roots.homeDir` 均由宿主配置为可信资料目录。调用 `catalog.importSession(profileId, sessionSpec)` 得到 `{profileId,revision}`。把 `createDataPlugin({ catalog, manager, search })` 加入插件列表，manager、search 是同一工作区的 ManagerSubengine 和 SearchSubengine。线上检索的 WebKernel 通过授权的 UniFlowEngine 网络传输装配，凭据留在服务端。仅在具备受控传输时授权联网操作。
- **UniFlowEngine** 将 `createFlowPlugin({ model })` 加入插件列表。受信模型适配器提供 `{ provider, modelId, network, run(input,signal) }`，在宿主中固定模型和服务端配置。只有联网操作接受 `network:true`。模型只收到模型规格、组合提示词、用户消息、事项标题和至多五项检索标题与摘要。要使用受控模型适配器并传递取消信号。启动时缺少模型配置应跳过装载该插件。
- **业务入口** 用主包的 `mountAgents({ session, allow, commands, policy })`。按会话类型分别返回 VS Code 命令、工作流节点或 UniMCP JSON-RPC 分发器。VS Code 注入 `commands`，MCP 使用原 UniMcpPolicy 的 `policy`，包括只读、命名空间和拒绝工具列表。会话主体从网关绑定，不能通过消息指定。每条上游操作及其 `delegations[id]` 指出的底层操作分别按用户、工作区和任务授予声明要求的权限。更换身份、提示词、技能不会创建授权。

| 操作 | 权限 | 输入与作用 |
| --- | --- | --- |
| agents.respond.v1 | read, execute | 固定 profileId、revision，按 issueId 读事项标题，结合 message 调用模型 |
| agents.annotate.v1 | read, execute, write | 同上，写回该事项的评论 |
| agents.research.v1 | read, execute, network | 另用 query 访问 UniSearch。只发送指定检索词 |
| agents.report.v1 | read, execute, network, write | 检索、调用模型并写回评论 |

可写操作在联网和模型处理前预检目标写权，提交时再验一次。UniGateway 在整条调用链保留已用委托的撤权检查。订阅只发送运行和完成阶段，审计只保留跟踪号、操作 ID、提供者和状态。已发出的网络请求、已提交的评论无法靠撤权撤销。这些同步操作没有持久任务号，响应丢失后先核对评论，禁止自动重投。

## 配置对照和回退

| 旧 SessionSpec | 新存储与处理 |
| --- | --- |
| model.provider, model.modelId, model.thinking | 按版本保留，调用前匹配已绑定模型 |
| env.identityId | 复用 identity.json 的启用和排序规则，按来源和内容复用片段 |
| env.skills | 复用 SKILL.md 来源顺序、去重、头部剥离和长度限制 |
| systemPrompt | 保留原值。执行时按身份、技能、基础提示词顺序拼接已导入的片段 |
| env.tools, env.mcpServers, env.plugins, kernelPolicy | 保留在原配置，不导入操作权，也不交给模型 |

受信管理端用 `catalog.describe({profileId,revision})` 对照旧配置。在工作区 SQLite 内，`agent_profiles` 按版本引用 `agent_fragments`。同一版本可重读，相同输入不重复生成版本。重新导入可捕获身份文件和技能变动。导入器沿用原有组合器对未找到或禁用片段的跳过行为。对照时核验 `catalog.resolve(ref)` 的有效片段。

回退到旧版本时指定原 revision。回退到旧入口时先核对未决写入、释放入口句柄、关闭会话、撤销新操作授权并停用这两个插件，保留旧 SessionSpec。使用原命令 `uniidentity.openStudio`、`uniskills.openBrowser`、`uniagents.openDashboard` 或 `uniconsole.open`。本包不会删除原扩展或替换其命令。

## 复验

构建依赖后运行 `pnpm --filter @uni/agent-operations test` 和 `node --test packages/unigateway/test/router.test.mjs`。测试使用两个真实 Cordis 宿主、临时 SQLite、原 promptComposer、UniManager、UniSearch 和 UniMCP。网络传输与模型使用记录输入的本地测试替身。安装到工作区的示例见 [test/support.mjs](test/support.mjs)。该用例统一授予多种权限以便逐项撤销，部署按实际需要选择授权。
