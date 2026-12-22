# UniLab 受限代码单元格

执行端只运行格式为 `code`、语言为 `js` 或 `javascript` 的固定版本文本。每个操作独立创建 QuickJS WebAssembly 上下文，同一操作号不会重新执行。不同操作之间不共享变量。支持同步、多行 JavaScript 和 `console.log`、`console.error`、`print`。不提供 Node.js 模块、文件、网络、进程和异步事件循环。Python、Bash 及其他语言会得到 `unsupported-language`。

## 服务装配

数据端挂载 `createTensorPlugin` 和 `createLabResultsPlugin({store,workspace,authorize})`。后者通过 `labResultsManifest` 注册 `lab.saveResult.v1` 和 `lab.findResult.v1`。按用户、工作区、任务、项目、表、单元格和修订检查授权。读源码、写结果、查结果分别授权。网关只配置以下必要委托。

```js
const delegations = {
  'flow.runCell.v1':['tensor.resolve.v1','lab.saveResult.v1'],
  'flow.reconcile.v1':['lab.findResult.v1'],
}
const flows = {
  'cell.book':javascriptFlow({projectId:'p',tensorId:'book',timeoutMs:1000}),
}
const plugin = createFlowPlugin({dbPath,flows})
// 执行端挂载完毕后，由受信任的宿主打开专用工作会话。
const worker = startLabWorker(gateway.open({...scope,entry:'workflow'}))
```

工作会话需要 `flow.submit.v1` 的订阅权限，以及 `flow.runCell.v1` 的 read、write、execute 权限和相应的数据端授权。它在界面之外存活。执行服务重启后重建订阅，调用 `worker.resume(operationId)` 可重新领取尚未开始的任务。已领取的任务状态为 unknown 时只能查回回执。退出服务前调用 `worker.close()`。

```js
const tasks = createLabTasks(view)
const job = await tasks.submit({projectId:'p',tensorId:'book',elementId,revision:1,operationId})
const progress = await tasks.status(job.operationId)
const result = await tasks.result({projectId:'p',operationId})
```

查看、取消、对账分别调用 `status`、`cancel`、`reconcile`。仅用原操作号和项目即可在执行端停机时查回已提交的结果。UniLab 工作台可读取笔记本代码格的 `metadata.unionCell`，其中包含 `projectId`、`tensorId`、`elementId` 和正整数 `revision`。Run 会核对保存的文本与固定版本是否一致。Result 按操作号重连，Cancel 请求取消。编辑、保存、预览与导出均不触发运行。未绑定的普通笔记本仍可编辑，须绑定获准的源格后才能执行。

## 资源、结果和审计

每个执行进程最多同时运行四格。单格源代码和总输出各限 64 KiB，QuickJS 堆上限 8 MiB，栈上限 256 KiB。默认执行时限一秒，部署者可配置 1 至 10000 毫秒。宿主另设线程启动与终止时限。取消和中断在外层留下可查询的状态。写入前数据端在同一个 SQLite 事务中重新检查最新修订和授权，已改变的源格返回 `source-changed`。成功结果写入独立的 `lab_results` 表，保留原修订、操作号和回执，绝不回填源代码。输出只通过已授权的数据服务查询，任务日志和网关审计不记录源码或输出。

## 旧入口与验证

旧版 notebook 的 `executeCell` 和 `lab.ptc.exec` 不再默认调用本机 MatrixRunner；它们只接受可信宿主显式注入的兼容执行器。旧网关 `ptc.execute`、代理 `ptc_execute` 和依赖这些命令的 MCP 路径不能直接启动终端、Node 或 Python。保留旧 PTC 库供既有嵌入调用方独立使用，健康检查、会话清单、历史轨迹和编辑功能与执行授权分开。CLI 服务启动、DSH 的外部程序管理、Office 转换以及独立的 Anki 服务不是代码格的执行器，禁止借这些入口代跑用户代码。

运行 `node --test packages/uniflowengine/test/lab.test.mjs` 验证真实宿主、网关、SQLite 结果、固定张量源格和 QuickJS。发行时把 `src/lab-worker.mjs` 单独打包，放在执行端主模块同一目录。固定版本的 QuickJS 包内嵌 WASM，无需运行时下载。
