# UniFlowEngine 任务服务

在 Node 24 中由 UniGateway 注册 `flowManifest`，用 `createFlowPlugin(options)` 挂载到 UniFlowEngine 宿主。受管子进程可用本包的 `src/index.mjs` 作为入口，传同一组可序列化的参数。SQLite 文件所在目录须预先由部署者创建，仅该服务可访问。

```js
const options = {
  dbPath: '/srv/union/flow/jobs.sqlite',
  timeoutMs: 30_000,
  flows: {
    publish: {
      projectId: 'notes',
      execute: {ns:'notes', method:'save', contractVersion:'1.0.0', permissions:['write']},
      reconcile: {ns:'notes', method:'find', contractVersion:'1.0.0', permissions:['read']},
    },
  },
}
```

注册时另外批准数据提供者的清单、操作委托边和每位调用者的授权。示例中的 `notes` 是部署者提供的接口。委托仅从 `flow.run.v1` 到指定写入操作，从 `flow.reconcile.v1` 到查回操作。授权按用户、工作区、任务分别核验。每次委托使用原身份和追踪号。执行者仅在网关本地创建受限工作会话，界面和第三方流程没有该会话。

| 网关操作 | 请求 | 用途 |
| --- | --- | --- |
| `flow.submit` | `{operationId,flowId,projectId,revision,inputRef}` | 先持久化，再返回任务号。同一操作号重复提交相同参数取得原任务，参数变化报冲突 |
| `flow.run` | `{operationId}` | 独立的 workflow 入口领取 queued 任务，先落盘 running 再调用提供者 |
| `flow.status` | `{operationId}` | 重挂界面后查进度、结果引用、回执和必要的原因码 |
| `flow.cancel` | `{operationId}` | 未领取的任务可确认取消。已发出的操作中止等待并传播取消信号，效果先标为 unknown |
| `flow.reconcile` | `{operationId}` | 仅对 unknown 查询最终回执，不调用执行操作 |

调用者生成一次业务操作号，建议使用 UUID。其余标识均为不含隐私的短标识，`inputRef` 应指向数据端已批准且限时的输入。数据端执行接口接收 `{operationId,projectId,revision,inputRef}`，自行验证项目、输入绑定、修订和提交条件，再原子保存数据与回执。查询接口仅接收 `{operationId,projectId}`。两者可返回 `{status:'committed',receiptId,resultRef?}`、`{status:'rejected'}` 或 `{status:'unknown'}`。只有确认没有效果时才返回 rejected。撤权、未找到、无有效回执、超时和中断都不足以证明没有效果。

每个文件由单一进程独占。突然退出后 running 转为 unknown，queued 仍等待投递。调度者在界面之外维护待投递的操作号，重发 run 不会重复发起已领取的操作。更换目标或权限后禁止把旧任务转交给新的提供者。任务进度 0、50、100 分别表示排队、已发出但尚未确认、已得最终结论。工作进程返回后无法继续使用本次授权。审计表 `flow_audit` 通过用户、工作区、任务、流程、任务号、操作号、追踪号及回执串联各步，排除输入引用、业务内容和原始错误。

运行 `node --test packages/uniflowengine/test/*.test.mjs`。测试包含真实的受管子进程崩溃和 SQLite 提交后对账。另见 [Activepieces 集成检查](../../deploy/activepieces/flow-engine.md)。
