# 两个引擎与 Activepieces 的双向交接

本次隔离演练使用 [Activepieces 社区版配置](compose.yaml)固定的 0.95.0 和 Node 24.14.1 镜像，沿用 [Webhook 0.3.1 和 HTTP 0.13.8](flow.json)。[模板生成器](flow-api.mjs) 的 `formsTemplate('ingest')` 和 `formsTemplate('produce')` 分别将一次性票据发往内部适配器的 `/v1/forms/ingest` 和 `/v1/forms/produce`。票据仅在 90 秒内对原方向的一次请求有效。编排器拿到状态，正文、选区、网关凭据和写入目标均留在 Union。

## 复验

先按[社区版说明](README.md)准备锁定镜像并构建工作区，包含两个引擎、契约、Cordis 宿主和网关。使用 Node 24、pnpm 11、Docker Compose 和可用的本机回环地址。首次启动须等待社区版同步官方组件。测试使用新项目、新卷和合成数据，只清理本次创建的项目。请与占用同一测试子网的其他演练错开运行。

```sh
node --test packages/uniengine/test/transferForms.test.ts deploy/activepieces/flow-tickets.test.mjs
node deploy/activepieces/flow-engine.mjs --transfer
```

下面的回归还包括旧版数据、三种形态、故障、升级和回退。手工配置的 Lean 工具链需要保留其原 `ELAN_HOME`。

```sh
ELAN_HOME="$HOME/.elan" HOME="$(mktemp -d)" node --test --test-concurrency=1 packages/uniengine/test/transferForms.test.ts packages/uniengine/test/resourceIndex.test.ts packages/uniengine/test/graphTensor.test.ts scripts/workflow/three-forms*.test.mjs scripts/workflow/forms-*.test.mjs scripts/workflow/recovery.test.mjs scripts/workflow/typed-rollback.test.mjs scripts/workflow/typed-faults.test.mjs scripts/workflow/typed-roundtrip.test.mjs deploy/activepieces/flow-tickets.test.mjs
```

本次通过 109 项。去掉 `--transfer` 可单独运行 [原任务服务联调](flow-engine.md)。两组演练使用各自的适配器。另用独立发行包复验了视图卸载和重挂，见下节。该脚本不从编辑器领取工作。

## 部署接线

UniDataEngine 入口 [transfer/index.ts](../../packages/uniengine/src/abstract/transfer/index.ts) 导出 `transferManifest`、`transferFlows`、`transferDelegations`、`createTransferPlugin` 和 `listTransferNodes`。编译后路径为 `packages/uniengine/dist/abstract/transfer/index.js`。两个后端分别创建自己的 Cordis 宿主。以下代码在部署层持有已建立的资源索引、数据存储及权限策略。索引和存储必须使用同一工作区和数据库连接。

```js
const approved = [storageManifest, transferManifest, flowManifest]
const gateway = createGateway({ approved, delegations: transferDelegations,
  delegatedOnly: Object.values(transferDelegations).flat() })
const data = createEngineHost({ id: 'unidataengine', approved, gateway })
const flow = createEngineHost({ id: 'uniflowengine', approved, gateway })
await data.start([
  createStoragePlugin(index),
  createTransferPlugin({ store, index, workspace, authorize }),
])
await flow.start([createFlowPlugin({ dbPath, flows: transferFlows })])
```

管理端只给已批准的身份、工作区和任务授予所需操作。插件 `authorize` 收到 `userId`、`workspaceId`、`taskId`、`operationId`、`action` 及目标标识。操作包括各方法名和 `graph.read`、`graph.write`、`cell.read`。原资源和笔记另由资源索引授权。审批者可以用 `vscode` 或 `mcp` 会话预览并确认。执行者需要同一任务的 `workflow` 会话。声明的委托仅允许 `flow.run.v1` 执行摄入和生产，`flow.reconcile.v1` 查询回执。工作区、身份或任务不匹配会被拒绝。

[客户端](transfer-client.mjs)可用受信任部署层发出的 `console.connect(caller)` 会话，也可传入 `gateway.open(caller)`。以下为合成演练。正式界面应展示预览和目标，取得确认后才调用 `submit`。

```js
import { transferClient } from './transfer-client.mjs'

const open = entry => transferClient({
  rpcUrl: control.rpcUrl,
  session: control.connect({ userId, workspaceId, taskId, entry }),
})
const view = open('vscode')
const hit = await view.call('storage.resources', 'ingestWeb', {
  url: 'https://example.invalid/page', html: '<title>隐藏备注</title><p>光合作用</p>',
})
const plan = await view.prepareIngest({ id: hit.id, revision: hit.revision, fields: ['body'] })
const job = await view.submit(plan)
view.close()

const worker = open('workflow')
await worker.run(job.operationId)
const fresh = open('vscode')
const { raw } = await fresh.result(job.operationId)
const node = listTransferNodes(raw)[1]
const note = await fresh.preview({
  raw, nodeId: node.id, key: 'notes', title: '摘录', expectedRevision: '',
})
await fresh.cancel(note)
fresh.close()
worker.close()
```

生产也可以换成已编辑的文件或没有来源的独立文件。用最新文件重新选取节点。没有 ID 的 DSL 节点使用文件摘要和树序确定身份。解析程序拒绝重复 ID、失效类型和依赖外部数据的视图。内联代码只按原文交接。通过 Abstract 的基本值与快照检查后，目标是笔记正文。首次创建使用空 `expectedRevision`，更新时提供当前笔记修订。确认之前预览仅在内存保留两分钟，取消后不会写入数据库。确认后只保存选中内容、来源摘要、选择和目标约束。

摄入从资源索引选取 `title`、`description`、`body` 的有序子集，构成图实例和张量，再冻结为独立导图。已提交任务的 `receiptId` 是导图摘要，`resultRef` 是张量 ID。取文件前再次校验原选区、图对象和单元格权限。过期时重新选择，不会替换已经交付的文件。生产的 `receiptId` 是资源 ID，`resultRef` 是资源修订。

## 回执与恢复

真实社区版完成五次 Webhook 调用，逐条查回执行历史，均为 `SUCCEEDED` 且未见样例私有标记。下表用任务号前八位标识一次复验。流程成功表示返回了明确的业务状态，冲突与待对账状态仍需分别处理。

| 任务 | 结果 |
| --- | --- |
| `3a3bd7ac` | 摄入获准正文，关闭网关和两个宿主，移走源库与工作目录后读取 .um，未含邻项 |
| `03d92b31` | 生产修改后的正文，两个宿主重启后再次投递，任务与回执相同，仅写入一份 |
| `1de73f78` | 旧版本生产返回 `rejected`，查询结果为 `CONFLICT` |
| `0446f00d` | 无来源的 OneLook 旧文件生产后丢失提交响应，任务为 `unknown`。重启后对账得到 `committed`，索引可检索 |

预览取消核对 SQLite 的总变更数不变。两个已落库的生产任务合计只有两笔资源回执。重开后请按原操作号查 `status`，对 `unknown` 调用 `reconcile`，对 `queued` 由受信任工作会话按原号投递。遇到版本冲突时重新读取、预览并确认。回退前停写并分别保全源库、任务库、已交付文件和草稿。参见[隔离还原演练](../../scripts/platform/rehearsal/README.md)。


## 视图与发行包复验

使用匹配 Node 24 的许可原文和 Python Playwright。在仓库根目录构建各依赖后执行以下检查。

```sh
UNION_REAL_VIEWS=1 UNION_NODE_LICENSE=/path/to/node/LICENSE node --test scripts/platform/package-release.test.mjs
```

这组检查从发行目录启动 UniGateway。分别在仓库外构建 UniStorage 选区面板与 UniMap 节点编辑器，在沙箱内挂载真实视图。每次提交后先卸载，再让后台领取，重新挂载并核对选区、编辑事件和结果。视图只能接收选定标识和正文，浏览器拿不到管理令牌。真实 CE 检查与此项分别运行，前者检验 webhook、任务和数据，后者检验独立安装后的 HTTP 会话、进程间委托和视图生命周期。
