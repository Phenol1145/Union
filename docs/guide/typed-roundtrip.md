# 把选区交付为导图，从导图生成任务

对应 [I3 · #37](https://github.com/Phenol1145/Union/issues/37)。摄入和生产可以分别运行。摄入只导出选中的文本单元格，生产从一份独立的 `.um` 文件开始，向指定的 UniManager 项目新增一项任务。

## 在临时库复验

使用 Node 24 和 pnpm 11，在仓库根目录执行。测试需要本机回环端口，使用随机令牌和临时目录，无需启动 VS Code。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter './packages/*' -r run build
node --test scripts/workflow/{typed-roundtrip,recovery}.test.mjs packages/uniengine/test/markdownReplay.test.ts
```

[测试](../../scripts/workflow/typed-roundtrip.test.mjs)中可以分别看到以下结果。

- 在真实 `KernelDatasetStore` 中检索 `007`，按稳定 ID 选择 `r1/k1`。关闭原库后重开导图，仍能读到带前导零的文本，邻行和同名列没有被选中。
- 另用外来导图选中 `chosen` 节点。预览显示将新增的标题、映射、损失、项目、目标版本、操作号与输入摘要。取消后任务表和回执表都为空。
- 同一确认连续投递两次，新增一项，回执相同。关闭网关和数据库后，新的 Node 进程凭操作号取回回执，再用任务编号重新检索，核对内部 ID、项目和标题。
- 两份预览争用同一目标版本时，只有一项成功。相同操作号更换内容、撤权、伪造任务确认、HTTP 200 且业务失败、回执或读回记录不匹配均不能报告完成。
- 同一次确认通过 HTTP 并发投递三次，只生成一条任务。删除该任务后按原操作号对账会得到 `unknown`。重投返回 `OUTCOME_UNKNOWN`，不会重新创建任务。

[隔离网关](../../scripts/workflow/typed-roundtrip.fixture.mjs)使用合成数据，挂载与常规 UniGateway 相同的 [UniManager 方法](../../packages/uniengine/src/gateway/designManagerNamespaces.ts)。[#11 写入逻辑](../../packages/uniengine/src/manager/workflow.ts)在同一个 SQLite 事务内保存任务、回执和审计记录。上述命令无需启动 Activepieces 或安装工作台插件。

[恢复测试](../../scripts/workflow/recovery.test.mjs)还在同一数据库上并发投递三次、连续重放三次，再启动三个新进程各重放一次。九次投递只提交一次，项目序号只增加一次。若写入后 HTTP 响应中断，新进程可凭原操作号找回任务。[Markdown 测试](../../packages/uniengine/test/markdownReplay.test.ts)检查重复物化和替换后的节点、边与哈希索引，并验证直接回写源文件后，过期草稿无法覆盖新内容。

### 与工作台互换文件

[双向试点](workflow-pilot.md)导出的文本单元格在原库关闭后仍可选择为任务标题。整数等类型会被任务入口拒绝，不能仅凭显示文字丢弃原类型。反向将这里导出的 `.um` 交给工作台，可手动选择目标 `notes`，文本 `007` 保留前导零。两条路径各自确认写入，不共享会话或写入授权。

## 在宿主中接入

[流程入口](../../scripts/workflow/typed-roundtrip.mjs)支持独立的摄入和生产。组件只接收获准内容。网关令牌、目标选择、数据库句柄和确认动作保留在受信宿主中。

1. 摄入时调用 `ingest(source, scope, dispatch)`。在[授权选区](./typed-selection.md)的读取权限之外，宿主用 `authorizeExport(origin)` 单独核准交付。输出的 `raw` 是导图内容，内部 `snapshot` 留在宿主。导出只保留单元格文字和文本类型。
2. 生产前由宿主核准文件和节点，再把 `nodeGrant(raw, nodeId)` 加入当前授权。文件摘要和节点 ID 共同固定这次新选择。节点表以节点 ID 为行、`text` 为列。忽略文件内的历史指针，不能根据相同文字猜测原对象、写入目标或授权。
3. 只支持显式声明 `format: 'um'` 的 Unimap 1.0.0 导图、可重读的唯一节点 ID 和文本正文。文件上限 1 MiB，最多 2048 个节点。任务标题限 1 至 200 个字符，拒绝首尾空白、换行和空字符。布局、主题、其他节点、批注和原有链接不写入标题。PDF、DOCX、HTML、SVG 未声明生产解析能力。
4. 通过 `createRoundtrip(host)` 绑定单一项目、流程和有权限的网关。下例中的 `host` 和 `choice` 来自受信宿主。只有用户确认或已授权策略通过后，才允许执行提交分支。

```js
import { createRoundtrip, deliverTwice } from './scripts/workflow/typed-roundtrip.mjs'

const flow = createRoundtrip(host)
const plan = await flow.preview(choice) // { format, raw, nodeId, operationId }
if (await review(plan)) {
  const operation = flow.confirm(plan)
  const report = await deliverTwice(operation) // 演练重复投递。单次调用可用 operation.deliver()
  await showResult(report)
} else {
  flow.cancel(plan)
}
```

`host` 必须提供 `projectId`、`projectKey`、`flowId`、`gatewayToken`、`scope` 和 `authorize(action, target, method)`。宿主在 `authorize` 中核对获准的项目 ID、项目键、流程 ID 和操作权限。使用显式 HTTPS 源或本机回环 HTTP 源作为 `gatewayUrl`，也可以改传已认证的进程内 `gateway` 实例。禁止自动发现和跟随重定向。每次权限变化都应提升授权代次。两种接入方式都要求同一套方法。

| manager 方法 | 授权 | 用途 |
| --- | --- | --- |
| `workflowTarget` | create | 读取项目版本，生成预览 |
| `workflowIssueCreate` | create | 按操作号、输入摘要、目标版本与标题提交 |
| `workflowStatus` | create | 按流程和操作号查询结果 |
| `issueGet` | read | 重新检索并核对项目、内部 ID、编号和正文 |

`operationId` 为一次逻辑操作的 UUID。输入摘要覆盖映射版本和新的冻结快照。预览绑定在当前宿主会话内，不能复制或改写后提交。可选的 `dispatch(body, run)` 在宿主侧桥接编排器。跨网络只发送 `{ job }`，受限回调在本机执行 `run({ job })`，返回 `{ job, done: true }`。一次投递结束后该任务号失效。缺省时使用进程内调度。

## 对账与回退

结果不确定时，先用原项目、流程和操作号调用 `flow.reconcile(operationId)`。只有 `committed` 且读回内容与原意一致时才算完成。`not_found` 或 `unknown` 需要继续核对原实例和回执。仍持有原确认时可原样重投，不能自动换操作号。`stale` 或 `STALE_TARGET` 表示目标已变，重新预览后另行确认。`OPERATION_CONFLICT` 要求核对原始请求。进程重启后可以查询已落库的回执，未提交的内存预览需要重新确认。

回退时停用新流程入口，保留原始制品、已提交的记录与回执。继续使用旧客户端前先对账，禁止用缺少回执的普通创建接口重放未决操作。遇到缺少 #11 方法的网关时，适配器直接停止。
