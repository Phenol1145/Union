# 同一操作的三个入口

`examples/manifest.json` 是样例中读取、写入和提交任务的唯一声明。每个入口按同一套操作 ID、提供者、精确接口版本和参数、结果类型请求 UniGateway。宿主从自己批准的清单生成入口，按真实会话给出 `allow` 与可选的 `supported` 操作 ID 列表。未配置 `allow` 默认全隐藏。每次请求仍由网关按当前授权核验。接口只接受业务参数和可选的跟踪、幂等键，禁止调用本机管理操作。

## 单独构建和挂载

复制 `examples` 到任意空目录，用 Node 24 执行其中任一命令。各自的 `dist/<目标>` 可单独发布。命令、节点和 MCP 样例在挂载时需要本包，构建过程只读本目录。类型声明与入口文件同时生成。

```sh
node build.mjs vscode
node build.mjs workflow
node build.mjs mcp
node build.mjs view
```

以工作流为例，以下代码在受信宿主内运行。会话来自已认证的网关，绑定工作区、用户和入口。

```js
import { mount } from './dist/workflow/index.mjs'
const adapter = mount({ session, allow: ['notes.read.v1'] })
try {
  const text = await adapter.nodes.get('notes.read.v1').run({ key: 'intro' })
} finally {
  adapter.dispose()
}
```

VS Code 加传 `commands: vscode.commands`，注册名为操作 ID。MCP 可加传 `policy: {readOnly: true}`，由 `dispatcher.handleMessage` 接受 MCP JSON-RPC 请求。实际调用和列举共同遵守 UniMCP 策略。联网与执行工具均按 execute 分类。工具错误为带 `isError` 的内容，正文只含结构化错误码与字段路径。命令和节点抛出相应的 ContractError。

如果要使用自己的声明，直接调用 `mountCommands`、`workflowNodes` 或子路径 `/mcp` 的 `createMcpEntry` 并传入 `manifests`。入口内对同一操作重复 `observe(id, listener)` 会替换旧订阅。更换入口前调用 `dispose()`，已受理的任务由后端继续执行。会话归应用管理。

## 独立视图

`dist/view` 包含脚本和摘要清单。宿主单独核准 ID、版本、摘要和 `selection.emit`。用 `@uni/operation-entries/view` 的 `createOperationViews()` 创建工作台实例，调用 `mount(target, { manifest, source, approval, entry, actions, confirm, onResult, onError })`。其中 `entry` 是 VS Code 入口，`actions` 是宿主预设的 `{id, label, params}` 列表。视图只得到标签和可选 ID，参数、会话、结果留在宿主。非只读操作须由宿主的 `confirm(op, params)` 明确返回 true。更换前等待视图句柄的 `dispose()`。无会话或没有可用操作会显示能力不可用。

## 复验

工作区构建依赖后运行 `pnpm --filter @uni/operation-entries build` 和 `pnpm --filter @uni/operation-entries test`。安装 Python Playwright 和 Chromium 后，在包目录额外运行 `python3 test/browser.py`。浏览器只加载本地构建模块，业务会话是记录调用的测试替身。Node 集成测试使用真实 UniGateway 和 UniMCP，示例业务处理器采用内存存储。
