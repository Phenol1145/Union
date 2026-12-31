# 用 UniManager 和 UniMCP 协作编辑 TableDB、GraphDB

## 议题关系与身份

沿用 [Union 的协作约定](../../COLLABORATION.md) 和 [实现单 #132](https://github.com/Phenol1145/Union/issues/132) 与 [验收单 #111](https://github.com/Phenol1145/Union/issues/111) 的分工。这里使用本机 UniManager 的任务 ID。不会访问 GitHub 或替用户开单、评论、关闭议题。

UniManager 已在同一事务里维护父议题字段与指针图的 `CONTAINS` 边，并限制跨项目父级和循环。`manager.agents.graph` 从指定任务沿现有边展开子议题，附带范围内的阻塞关系、实例、类型及关联的数据集，返回可供 GraphDB 使用的 `nodes` 和 `edges`。重新查询即可看到移交后的层次。单独保存为 `.usgd` 会得到一个快照，系统不自动创建或同步这份副本。

```mermaid
flowchart LR
  P[父议题] -->|CONTAINS| I[子议题]
  I -->|ASSIGNED_TO| A[Agent 实例]
  A -->|INSTANCE_OF| T[Agent 类型]
  I -->|DERIVED_FROM| D[数据集指针]
```

- **类型**由 `model`、`hardwareOwner` 和 `softwareOwner` 共同确定。登记相同组合会得到相同的 `typeId`。这些字段由管理者声明，不能证明远端实际使用了何种硬件或模型。
- **实例**有独立 ID、创建时间、状态和任务角色。同一类型可以登记多个实例。暂停后拒绝访问，恢复到 active 可继续工作。retired 为终态，实例 ID 不复用。
- **角色**按任务分配，可选 implementer、maintainer、reviewer、coordinator、observer。同一实例在同一议题只能有一个角色。不同议题上的角色相互独立，父任务不自动向下授权。独立验收仍需维护者核实不同账号或实例的实际独立性。
- **授权**由当前库的授权文件决定。登记实例、配置 UniIdentity 提示词、成为任务负责人都不自动授予数据访问权。Agent 不能通过 MCP 修改注册记录。操作归属按服务端验证的令牌确定，忽略自报的客户端名称。

## 启用与注册

受管模式需更新单宿主和后端。使用独立的本机回环服务。给服务进程配置 `UNION_GATEWAY_TOKEN` 和 `UNION_AGENT_GRANTS_FILE`，后者为授权文件的绝对路径。管理凭据应与各实例凭据分别生成和保管。授权文件放在工作区、同步盘、源码和 Agent 可写目录之外，POSIX 文件权限设为 0600，文件归启动服务的账号所有。Windows 下应使用专有 ACL。未配置授权文件时，普通本机库保持原有启动方式。

在服务所有者的环境使用 `uni rpc`。以下命令使用合成名称。将尖括号内的值替换为前一步返回的 ID。Agent 无需持有管理员的环境、主目录或服务登记文件。

```sh
uni rpc manager.agents.registerType '{"model":"example-v1","hardwareOwner":"lab","softwareOwner":"team"}'
uni rpc manager.agents.registerInstance '{"id":"writer-01","typeId":"<typeId>"}'
uni rpc manager.agents.assign '{"id":"writer-01","issueId":"<issueId>","role":"implementer"}'
uni rpc manager.agents.list
uni rpc manager.agents.get '{"id":"writer-01"}'
uni rpc manager.agents.graph '{"issueId":"<issueId>"}'
```

使用 `uni rpc manager.agents.setStatus '{"id":"writer-01","status":"paused"}'` 暂停。对每个实例使用独立的随机令牌，例如 32 随机字节编码为 64 位小写十六进制文本。授权文件保存**令牌文本的 SHA-256 小写十六进制摘要**，不含换行符。摘要不得用作客户端令牌。首次创建文件可先将 `agents` 设为空数组。下面的占位符不是可用凭据。

```json
{
  "version": 1,
  "vaultRoot": "/absolute/path/to/Workspace",
  "agents": [{
    "id": "writer-01",
    "sha256": "<digest>",
    "grants": [{
      "category": "tables", "id": "observations",
      "allow": ["read", "setCell"],
      "taskIds": ["<issueId>"]
    }, {
      "category": "graphs", "id": "experiments",
      "allow": ["read", "addNode", "addEdge"]
    }]
  }]
}
```

每个数据集按类别和精确 ID 指定一次。必需 read，按需增加 create、replace、audit、setCell、addNode、updateNode、deleteNode、addEdge、updateEdge、deleteEdge。允许 replace 就能替换整份内容。仅需增量操作时不要给 replace。授权以整个数据集为读取单位，未做行列级脱敏。换库、授权文件缺失或异常均拒绝 Agent 请求。用同权限临时文件原子替换授权文件，删除相应条目或更换摘要即可撤权。每次操作和轮询都会重新核对。

## 客户端

在 VS Code 命令面板运行 `UniMCP: 复制 VS Code MCP 配置`，合并到自己的 MCP 配置中。单宿主内置入口使用标准输入输出，无需打开 IDE 控制台。也可直接使用 Node.js 运行仓库中的 `packages/uni-mcp/bin/uni-mcp.mjs`。使用当前项目的 Node.js 24 环境复测。

- 在 Agent 进程中单独注入 `UNION_GATEWAY_URL=http://127.0.0.1:<port>` 与该实例专属的 `UNION_AGENT_TOKEN`。不要把凭据提交到仓库、打印到日志或传给模型。用 `UNI_MCP_READ_ONLY=1` 可进一步收紧本次会话。
- 无 Agent 令牌的单宿主入口仅提供旧式数据集只读工具。受管服务要求鉴权。未受管时列表可能返回整个类别的内容，不提供细粒度隔离。不要向外部 Agent 共享所有者的系统账号、文件访问权或管理令牌。
- 受管接口使用本机 HTTP 的专用请求头，拒绝重定向。写入请求最大 8 MiB。不提供跨主机直连。旧版客户端若依赖无版本的 MCP 保存，需要改为以下流程。

| 工具 | 用法 |
| --- | --- |
| `union_agent_whoami` | 查询自己的类型、实例、状态和角色 |
| `union_dataset_list` | 按 tables 或 graphs 列出获授权的数据集摘要 |
| `union_dataset_read` | 用 category 和 id 读出 data、revision、pointerId |
| `union_dataset_save` | 新建时 expectedRevision 为 0，完整替换时填写读到的当前版本 |
| `union_dataset_patch` | 使用 expectedRevision 和 1 至 100 个 operations，一批成功或全部撤回 |
| `union_dataset_changes` | 按数据集订阅成功变更，使用 after 续读 |
| `union_dataset_audit` | 需要 audit 权限，可查读取、成功修改、冲突与拒绝记录，不含正文 |

```json
{
  "category": "tables", "id": "observations", "expectedRevision": 3,
  "operations": [{"op": "setCell", "rowId": "r", "columnId": "c", "value": "x^2", "cellType": {"kind": "formula"}}],
  "taskId": "<issueId>"
}
```

单元格使用稳定行列 ID。省略 cellType 保留原格式，传 null 清除格式。代码格式可传 `{"kind":"code","language":"python"}`。图操作可在一批中先新增节点再连接边。删除节点前需解除边和分组引用。

save 或 patch 携带 taskId 时，必须同时具备该任务的 implementer 或 maintainer 角色以及该授权条目中的任务许可。成功后给指定议题关联稳定指针，追加署名、版本和操作摘要。省略 taskId 时只修改授权数据集。不会自动改变议题状态。

## 版本、冲突与订阅

同一数据集的指针 ID 跨保存保持稳定。协作 revision 独立于张量版本、文件名及修改时间。首次受管调用会为已有数据建立版本基线；后续本机写入、恢复、删除与重建也会推动版本。遇到 CONFLICT 时先重读，核对差异后再决定如何合并。勿用新版本号直接重放旧快照。旧的受信任本机接口仍可独立写入，应使用具备摘要校验的 VFS 编辑器。

changes 和 audit 各自保留返回的 cursor，下次传给 after。limit 为 1 至 100，默认 50。waitMs 最长 15000 毫秒，每连接至多四个并发等待。采用有界长轮询，重新连接后可从游标恢复。审计记录保存在当前库的 SQLite 中，并非外部不可篡改日志。

SQLite 事务覆盖业务数据、版本、指针和任务回执。对磁盘镜像还会检查原内容和文件身份，数据库提交失败时尝试有条件恢复。断电或进程强退仍可能发生在文件替换与 SQLite 提交之间。检测到镜像不一致会阻止下一次 Agent 保存，需先核对两份数据。

## 隔离联调

构建 gateway-client、unidataset、uniengine、uni-mcp 和单宿主后运行。测试使用临时库、随机回环端口及合成凭据。最后一项可用解压后的 VSIX 入口替代独立 CLI。

```sh
node --test packages/uniengine/test/agentDataset.test.ts packages/uniengine/test/agentPatch.test.ts
node --test packages/uni-mcp/test/agentDataset.test.ts packages/uni-mcp/test/agentCollaboration.test.ts
node --test vscode-union/test/uniMcpStdio.test.mjs
UNION_TEST_MCP_ENTRY=/path/to/extension/modules/unimcp/bin/unimcp-mcp-server.js node --test packages/uni-mcp/test/agentCollaboration.test.ts
```
