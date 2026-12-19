# Union 浏览器视图 SDK

这里实现 [#12](https://github.com/Phenol1145/Union/issues/12) 的清单、授权和挂载契约。独立视图接收获准展示的候选项，可以上报选择意图和观察一个后台任务。工作台与 VS Code 的实际接线在 [#13](https://github.com/Phenol1145/Union/issues/13) 实施。

## 构建和复验

在已安装工作区依赖的仓库根目录执行以下命令。

```sh
pnpm --filter @uni/view-sdk test
node examples/hello-view/build.mjs
```

真实浏览器测试额外需要 Python Playwright 和配套的 Chromium。测试将[示例](../../examples/hello-view)复制到临时目录单独构建，使用全新浏览器上下文和拦截的本地请求。测试覆盖筛选、点击、任务更新、来源隔离、拒绝越权、重复 ID、挂载失败、卸载与重新挂载。

```sh
pnpm --filter @uni/view-sdk test:browser
```

## 宿主接入

每个工作台共享一个 `ViewHost`。宿主从已选安装目录获取 JSON 清单，先调用 `validateManifest`，再用已校验的入口文件名读取 UTF-8 文本。加载器应将读取范围限定在该目录，拒绝越界链接。运行需要可使用 Web Crypto 的安全上下文，例如 localhost 或 HTTPS。

```ts
import { ViewHost, validateManifest, type Approval, type TaskState } from '@uni/view-sdk'

const host = new ViewHost()

async function show(
  target: HTMLElement,
  json: unknown,
  readEntry: (filename: string) => Promise<string>,
  approval: Approval,
  observeTask: (notify: (status: TaskState) => void) => () => void,
) {
  const manifest = validateManifest(json)
  const source = await readEntry(manifest.entry)
  const view = await host.mount(target, {
    manifest, source, approval, observeTask,
    input: { title: '候选项', items: [{ id: 'row-1', label: '蓝色' }] },
    onSelection: ({ id }) => console.log('已选候选项', id),
    onError: error => console.warn(error.message),
  })
  return () => view.dispose()
}
```

`approval` 来自宿主可信安装记录，包含经核准的 `id`、`version`、`sha256` 和权限列表 `allow`。安装时由用户或管理员核对来源、代码摘要与权限，保存在视图不可写的位置。不能照抄未知插件清单作为批准记录。更新代码、版本或新增权限需要重新核准。撤销时先从批准记录移除，再调用 `await host.unmount(id)`。切换视图或移走容器之前，应等待卸载完成。

| 清单字段 | v1 的约束 |
| --- | --- |
| `id` / `version` | 小写分段 ID 如 `org.union.hello-view`，版本为三段数字。同一宿主同时只接受该 ID 的一份实例。 |
| `apiVersion` / `entry` / `sha256` | 数字 1、单个普通 JS 文件名、内容的 SHA-256 小写十六进制摘要。 |
| `input` | `catalog.v1`，仅允许标题和最多 200 个具有唯一 ID 的标签。搜索结果仍是候选项。 |
| `output` | `selection.v1`，成功挂载后才允许返回输入中已有的 `{ id }`。宿主需再次校验目标及用户意图后才可构造 Medium 或提交写入。 |
| `capabilities` | `selection.emit` 允许上报候选 ID。`task.observe` 允许观察宿主选定的单一任务状态。权限需同时声明、获批且有宿主处理器。 |

## 运行边界

- [工作台](../../apps/unimap-desktop/desktop/DesktopShell.vue)的面板可通过 `mount` 和 `dispose` 管理。由宿主将[网关事件](../../src/services/gatewayVol.ts)或 [VS Code 消息](../../src/services/vscodeVol.ts)过滤到指定任务，转换为五种状态之一。宿主回调负责取消订阅，后台任务的所有权保留在服务端。
- 代码仅在 `sandbox="allow-scripts"` 的独立 iframe 执行。宿主通过每次挂载新建的 MessageChannel 接收受限事件，校验声明、权限和候选 ID。未知消息触发卸载。插件得不到网关凭据、任意 RPC 接口或 VS Code 句柄。宿主的其他窗口消息监听器也必须校验来源。
- 卸载立即停止授权和订阅。访客释放函数收到清理通知，超时后宿主移除 iframe。宿主自身的 CSP 必须允许这个隔离引导页。加载超时或失败时应恢复内置视图。
- 沙盒限制访问宿主 DOM、同源存储与常规资源加载。它不提供完整的网络隔离或 CPU、内存配额。只传入可以交付给该视图的数据。处理机密内容时需要额外部署隔离措施。

## v2 内容块预览

在 [#31](https://github.com/Phenol1145/Union/issues/31) 中，`ViewHost.mountBlock` 专门处理 `code.v2` 和 `table.v2`，输出为 `proposal.v2`。原有 `mount` 只接受 v1。版本、输入、输出或授权不匹配时直接拒绝，不自动降级。v2 宿主通过工作区依赖加载 [Vue 渲染器](../../docs/guide/presentation.md)，可使用 Vite 或 esbuild 打包。独立插件只需要一个 JS 入口和清单。

在仓库根目录构建[代码预览示例](../../examples/block-view)并运行测试。示例只使用 Node 内置模块，可单独复制到空目录构建。

```sh
pnpm --filter @uni/view-sdk... -r run build
node examples/block-view/build.mjs
node --test packages/view-sdk/test/*.test.mjs
python3 packages/view-sdk/test/browser.py
```

### 宿主如何选择插件

先用 `validateBlockManifest` 读取清单，再用宿主保存的 `BlockApproval` 核对版本、内容类型、入口摘要与能力。下例的 `snapshot` 来自[授权选区](../../docs/guide/typed-selection.md)。`current` 从编辑器读取最新的文档 ID、修订和授权代次。切换文档、修订或授权状态时必须立即调用 `abort()`，在挂载新视图前等待原实例释放。重新打开同一文档时使用新的授权代次。

```ts
import { BlockRegistry } from '@uni/presentation'
import { ViewHost, type BlockMountOptions } from '@uni/view-sdk'

const host = new ViewHost()
const registry = new BlockRegistry([
  { id: 'org.union.block-view', version: '1.0.0', kind: 'code', targets: ['preview'] },
])

async function preview(target: HTMLElement, config: Omit<BlockMountOptions, 'registry' | 'signal'>) {
  const controller = new AbortController()
  const mounted = host.mountBlock(target, { ...config, registry, signal: controller.signal })
  return {
    mounted,
    async revoke() {
      controller.abort()
      const view = await mounted.catch(() => null)
      await view?.dispose()
    },
  }
}
```

出现多个候选时，用 `registry.select(block, 'preview')` 提供选择，并将用户选定的 `{ id, version }` 传入 `choice`。版本必须与清单和批准记录完全一致。未知围栏由宿主按原文呈现。编译、缓存冲突及原始换行见[内容块指南](../../docs/guide/typed-blocks.md)。

### 访客能看见什么

访客入口 `window.mountUnionView(root, input, api)` 返回一个清理函数。代码块输入含 `kind`、`language`、`source` 和可选的 `firstLine`。表格输入含行列 ID、显示名和有类型的单元格。没有私有路径、来源指针、依赖、文档 ID 或授权令牌。源码应通过 `textContent` 显示。仅在明确授权的独立插件中运行安装包代码，切勿把数据当成脚本。

| 能力 | 函数 | 宿主接收的事件 |
| --- | --- | --- |
| `selection.emit` | `api.select(key)` | `select` |
| `edit.propose` | `api.proposeEdit(key)` | `proposeEdit` |
| `action.request` | `api.requestAction(key)` | `requestAction` |

`key` 限于代码块的 `block` 或表格选区中实际存在的行 ID。宿主重新核对会话后才把事件与当前文档、修订、代次配对。事件不能携带任意写入内容，具体操作由宿主再次确认和授权。回退时撤销 v2 会话并恢复内置预览，保留源数据与独立插件的版本选择。v1 的沙盒限制同样适用于 v2。
