# Union 2 的服务身份与旧版兼容

升级后先用 `unidataengine list` 查看现有实例，再用 `unidataengine health` 核对当前连接。已配置 `ue`、`uni` 或 `uniengine` 的脚本可继续使用。**只需启动一次**。每次显式执行 `start` 仍表示请求一个新实例，端口冲突时会尝试下一端口。

## 先区分服务、实例与数据

| 基线名称或用途 | Union 2 显示名 | 稳定服务 ID | 如何识别 |
| --- | --- | --- | --- |
| UniEngine 的数据、类型、修订与制品能力 | UniDataEngine | `unidataengine` | 挂载数据内核后出现在服务列表 |
| UniEngine Gateway、UniEngine Server 的网络入口 | UniGateway | `unigateway` | HTTP、RPC 与 WebSocket 入口，可单独运行 |
| UniFlow 设计名称 | UniFlowEngine | `uniflowengine` | 仅在实际挂载工作流提供者后列出 |

以 [6e747ee](https://github.com/Phenol1145/Union/commit/6e747ee29338a608371e8521404b27ef6719c003) 为旧版基线，`git grep -iE 'uniflow|uni-flow' 6e747ee -- .` 在跟踪文件中无匹配。原有工作流使用 [适配器](../../scripts/workflow/adapter.mjs) 和 `manager.workflow*` 方法，无同名旧包、旧服务、旧扩展或配置目录需要迁移。不要用新增占位进程或重复注册扩展来补齐列表。

`GET /health`、`server.info` 和 `system.protocolInfo` 都返回[同一组身份字段](../../packages/uniengine/src/gateway/identity.ts)。新客户端用 `serviceId` 识别网关，用 `services[].id` 查找已挂载的服务，仅用 `displayName` 展示名称。默认数据服务的响应包含以下字段。

```json
{
  "service": "uniengine-gateway",
  "serviceId": "unigateway",
  "displayName": "UniGateway",
  "services": [
    { "id": "unigateway", "displayName": "UniGateway" },
    { "id": "unidataengine", "displayName": "UniDataEngine" }
  ]
}
```

CLI 在同一条实例记录中保存启动时的服务列表。`list --json` 每行的 `id` 仍是实例 ID，默认为 `inst_<port>_<pid>` 或用户指定的 `--name`。旧实例记录可以没有新字段，CLI 表格以 `-` 表示没有记录。查看当前挂载情况请用 `health`。

## 旧入口清单

| 旧入口 | 新代码和构建使用 | 兼容行为 |
| --- | --- | --- |
| `@uni/uniengine` 及其公开子路径 | `@uni/unidataengine` 和相同子路径 | [兼容包](../../packages/uniengine-compat/build.mjs) 按[导出表](../../packages/uniengine/package.json)转发 JS 和类型。根包、`/gateway`、`/gateway/server`、`/kernels/pointer` 等共享同一组对象和单例 |
| `packages/uniengine`、Vite 源码别名、相对导入 | 源目录保持原位，按包名构建时使用 `pnpm --filter '@uni/unidataengine...' -r run build` | 现有工作流脚本仍能打开同一目录下的 `dist`。需要兼容包时按仓库 README 构建全部工作区包 |
| `startUniEngineServer` | `startUniDataEngineServer` | [同一函数](../../packages/uniengine/src/gateway/server.ts) 的两个导出名。原有 `startGatewayServer` 仍可启动独立网关 |
| `ue`、`uniengine`、`uni` 和 `uni server <命令>` | `unidataengine <命令>` | [CLI](../../packages/uni-cli/package.json) 的四个命令指向同一入口，短命令与 `server` 前缀共用注册表 |
| `uniengine-server` | `unidataengine-server` | 两个独立服务命令共用 `bin/uniengine-server.mjs`。直接运行此入口不写 CLI 注册表，可显式指定服务 URL。历史 `.js` 文件为不同的 JSON-RPC 2.0 入口 |
| `DEFAULT_UNIENGINE_SERVER_URL` | `DEFAULT_UNIGATEWAY_SERVER_URL` | [客户端 SDK](../../packages/gateway-client/src/urlUtil.ts) 仍回落到 `http://127.0.0.1:47290` |
| `service` 与 MCP 的 `proxiedTo` 值 `uniengine-gateway` | 以 `serviceId` 为准，界面显示 UniGateway | 旧协议字段保持原值。CLI 对旧服务的健康信息可直接显示 UniGateway，JSON 保留原始字段 |
| `[uniengine-server]` 日志前缀 | `.mjs` 新日志使用 `[unidataengine-server]` | 历史日志和旧 JSON-RPC 入口前缀保留。日志采集需兼容两种前缀，CLI 的 `logs/server-port-<port>.log`、`logs/server-<name>.log` 沿用原路径 |

基线的 18 份 `vscode-*/package.json` 含旧名，涉及描述、关键词、命令标题和配置说明。另有 9 份 DSH 插件清单及 `@uni/uni-mcp` 描述指向旧网关。调整显示文字时保留扩展发布者、扩展名、命令 ID 和配置键。[UniData 清单](../../vscode-unidataset/package.json) 的身份始终是 `union.unidata`，保留 `unidataset.*`，工作台的 [unidata 目录项](../../examples/workflow-views/catalog.json) 仍对应 `unidataset`。

## 保留的协议与状态

- [实例发现](../../packages/gateway-client/src/discovery.ts) 仍依次查询显式地址、`UNI_SERVER_URL`、`~/.union/active-server.json`、`~/.union/instances/<pid>.json` 和默认地址。`UNI_STATE_DIR` 可覆盖状态根目录，`session-restore.json` 仍放在同一目录。保留 `unimap.serverUrl`、`unidataset.serverUrl` 和其他原扩展的连接设置。
- [CLI](../../packages/uni-cli/src/serverManager.ts) 继续查询 `~/.config/unimap/vaults.json` 或 `UNI_VAULTS_REGISTRY`。保留原工作区、原料库、产物目录、默认 `~/.unimap`、工作区下的 `.unimap/kernels.db` 及扩展存储中的 `recovery-v1` 和 `type-drafts-v1`。升级无需新建引擎同名目录，也无需复制数据库、改写 `.um` 或重编指针。
- `/rpc`、`/ws`、`vault.*`、`pointer.*`、`agents.*`、`system.*` 等调用保持原协议。保留 `uni://` 指针、MCP 输出的 `uniengine://agents/…` 和本地模型的 `local://uniengine`。后两项是既有 URI，不能拿来发现服务。
- [Activepieces 工作流](../../deploy/activepieces/flow.json) 与视图示例清单没有绑定旧引擎名。保留 `flowId`、`operationId`、`manager.workflowTarget`、`manager.workflowIssueCreate`、`manager.workflowStatus` 和 `manager_workflow_operations` 中的回执。结果不明时沿用原操作号查回，生成新操作号可能重复创建任务。

## 兼容期限与移除条件

Union 2.x 全期保留旧包、启动函数、默认地址常量、旧命令与旧协议字段。最早在下一主版本评估移除，届时仍须满足以下条件。

1. 对包、导出和命令，先发布弃用说明并提供替换命令，确认受支持的扩展、模板、部署脚本及示例都已迁移。
2. 对旧协议字段，先完成协议版本协商并结束对依赖旧字段的客户端的支持。切换前后都要验证服务发现、既有会话恢复和跨版本回退。
3. 数据键、扩展 ID、URI 和原文件位置不随别名到期。若以后确需改变，须单独验证备份、迁移、旧数据可读性和回退。保留历史提交、许可和原始验收记录。

## 隔离复验与回退

按 [README](../../README.md) 在当前源码目录构建工作区包。在单独的临时目录展开同一仓库的旧提交，用 Node.js 24 和 pnpm 11 单独安装与构建旧版。以下命令只在子 shell 中改动环境变量，测试在回环地址使用合成工作区和独立注册表。

```sh
(
  set -e
  sandbox=$(mktemp -d)
  mkdir "$sandbox/previous" "$sandbox/home"
  git archive 6e747ee | tar -x -C "$sandbox/previous"
  pnpm -C "$sandbox/previous" install --frozen-lockfile
  pnpm -C "$sandbox/previous" --filter './packages/*' -r run build
  export HOME="$sandbox/home" TMPDIR="$sandbox" UNI_STATE_DIR="$sandbox/state"
  export UNI_VAULTS_REGISTRY="$sandbox/vaults.json"
  unset UNI_SERVER_URL UNI_MATERIALS_ROOT UNI_PRODUCT_ROOT
  node --test scripts/platform/engine-package.test.mjs \
    packages/uniengine/test/gatewayServer.test.ts packages/gateway-client/test/*.test.mjs \
    packages/uni-cli/tests/ueCommands.test.ts packages/uni-cli/tests/cli.test.ts
  node scripts/platform/engine-roundtrip.mjs "$sandbox/previous"
)
```

[命令测试](../../packages/uni-cli/tests/ueCommands.test.ts) 只在临时目录创建软链，核对四个入口返回同一 PID 和地址，且注册表只有一个实例文件。[跨版测试](../../scripts/platform/engine-roundtrip.mjs) 依次运行旧客户端连接旧服务、旧客户端连接新服务、新客户端连接旧服务。每一步先关闭上一服务，再复用相同的测试工作区和 SQLite 文件。检查原导图字节、节点 ID、指针、任务与操作回执、恢复草稿，确保重试只得到原任务。

实际回退时先结束新实例并等待落盘，使用原先的构建、注册表、工作区、原料库和产物路径启动旧版，再确认 `health` 与工作流回执。不要并行打开同一个可写数据库。这里的验证覆盖改名前的既有格式，其他新功能写入的新格式须按各自的回退说明处理。
