# Union 浏览器视图 SDK

这里实现 [#12](https://github.com/Phenol1145/Union/issues/12) 的清单、授权和挂载契约。[#13](https://github.com/Phenol1145/Union/issues/13) 将同一块[筛选与预览面板](../../src/components/UnionViewsPanel.vue)接入浏览器工作台与 VS Code Webview。

## 在现有工作台试用

1. 将 [hello-view](../../examples/hello-view) 复制到任意空目录，使用 Node.js 24 在副本里运行 `node build.mjs`。修改示例后只需重新构建示例，工作台可以保持打开。
2. 在 Union Desktop 顶部点「视图」。普通浏览器版或 VS Code 的 `unimap.open` 导图面板则点「独立视图」。默认显示内置筛选器。未连接 UniEngine 时，VS Code 的空面板仍可预览示例，导图编辑和保存保持关闭。浏览器需使用 localhost 或 HTTPS。
3. 同时选中副本的 `dist/manifest.json` 与 `dist/view.js`。[加载器](../../src/services/viewCatalog.ts)检查 UTF-8、清单、文件名及 SHA-256。清单上限为 16 KiB，脚本上限为 2,000,000 字节。
4. 核对可信来源提供的 ID、版本、脚本摘要和权限，点击「允许并加载」。摘要只能验证文件一致性。加载前可以取消，每次重新加载都需授权。
5. 搜索「研究」，点击「研究笔记」查看正文。示例只接收两条合成候选项的编号与标题，预览正文由宿主根据编号展示。这里没有关联源文件，面板会说明编辑器定位不可用。此演示不读取真实 Vault，也不创建 Medium 或写入数据。
6. 点击「计算正文摘要」可观察宿主任务。卸载视图或关闭抽屉会撤销授权、释放订阅，计算仍可完成。再次打开默认使用内置视图。文件损坏、挂载失败或越权都会保留或恢复内置视图。

## 独立替换工作流视图

工作流使用同一 SDK 挂载两个功能视图。分别复制相应的示例目录，在副本中使用 Node.js 24 运行 `node build.mjs`。每个副本能单独输出 `dist/manifest.json` 与 `dist/view.js`，无需安装工作区依赖。更改视图后，卸载旧实例，选择新的一对文件并重新授权即可。工作台需要支持相应输出契约。

| 视图 | 允许看到的目录 | 上报内容 |
| --- | --- | --- |
| [UniStorage 单元格选择器](../../examples/unistorage-cell-picker/README.md) | 宿主检索后提供的候选编号和标签 | 筛选只更新本地列表。点击后发送 `{ id }` |
| [UniMap 节点编辑器](../../examples/unimap-node-editor/README.md) | 宿主从独立导图提供的候选编号和可编辑正文 | 点击发送 `{ id }`，编辑发送 `{ id, text }` 草稿 |

挂载前请核对插件来源、摘要、权限及本次可见的候选范围。只有在这些候选都可以交付给插件时才授权。宿主自行解析编号对应的记录、字段或节点。插件无法通过 SDK 调用网关、确认预览或请求写入。

## 构建和复验

在已安装工作区依赖的仓库根目录执行以下命令。

```sh
pnpm --filter @uni/view-sdk^... -r run build
pnpm --filter @uni/view-sdk test
node examples/hello-view/build.mjs
node examples/unistorage-cell-picker/build.mjs
node examples/unimap-node-editor/build.mjs
```

真实浏览器测试额外需要 Python Playwright 和配套的 Chromium。测试将三个 v1 示例和 v2 代码预览示例分别复制到临时目录单独构建，使用全新浏览器上下文和拦截的本地请求。测试覆盖筛选、点击、节点编辑、任务更新、来源隔离、拒绝越权、重复 ID、挂载失败、跨文档会话撤销、卸载与重新挂载。

```sh
pnpm --filter @uni/view-sdk test:browser
```

从源码验证整条链路时，先安装工作区依赖。开发时可在根目录执行 `npm --prefix apps/unimap-desktop run dev`。以下测试会在临时目录独立构建示例。浏览器和桌面测试在 Chromium 中拦截请求，VS Code 测试启动临时用户配置和离线网关配置，可通过 `VSCODE_EXECUTABLE` 指向本机的 VS Code 可执行文件。只有显式运行 `viewHost.py` 才会打开独立开发宿主。该脚本为临时实例启用内存凭据存储，macOS 下另加 Chromium 模拟钥匙串参数，不修改常用 VS Code 配置。测试无需输入钥匙串密码，出现认证提示可取消。

```sh
pnpm exec vitest run tests/viewCatalog.test.ts tests/vscodeEditorLoadGuard.test.ts
pnpm run build
python3 packages/view-sdk/test/workbench.py --web
npm --prefix apps/unimap-desktop run build
python3 packages/view-sdk/test/workbench.py
npm run build:vscode
npm --prefix vscode-unimap run compile
python3 vscode-unimap/test/viewHost.py
```

## 宿主接入

每个工作台共享一个 `ViewHost`。[注册表](../../apps/unimap-desktop/desktop/panels/registry.ts)只接受可信的 Vue 面板。示例面板从用户明确选择的两个文件读取清单和入口文本，调用 `validateManifest` 与 `verifySource`，再向用户请求本次授权。若另行开发安装目录加载器，应将读取范围限定在该目录，拒绝越界链接。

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

`approval` 来自宿主确认过的授权，包含经核准的 `id`、`version`、`sha256` 和权限列表 `allow`。示例仅在本次挂载期间授权。若宿主支持持久化批准记录，需保存在视图不可写的位置。不能照抄未知插件清单作为批准记录。更新代码、版本或新增权限需要重新核准。撤销时先从批准记录移除，再调用 `await host.unmount(id)`。

| 清单字段 | v1 的约束 |
| --- | --- |
| `id` / `version` | 小写分段 ID 如 `org.union.hello-view`，版本为三段数字。同一宿主同时只接受该 ID 的一份实例。 |
| `apiVersion` / `entry` / `sha256` | 数字 1、单个普通 JS 文件名、内容的 SHA-256 小写十六进制摘要。 |
| `input` | `catalog.v1`，仅允许标题和最多 200 个具有唯一 ID 的标签。标题和 ID 最长 256 个 UTF-16 码元，标签最长 2048 个。 |
| `output` | `selection.v1` 可返回输入中已有的 `{ id }`。`edit.v1` 还可返回当前所选项的 `{ id, text }`。成功挂载后才接受选择与编辑。 |
| `capabilities` | `selection.emit` 允许上报候选 ID。`edit.emit` 允许上报草稿，仅适用于 `edit.v1`，该契约要求同时声明这两项权限。`task.observe` 允许观察宿主选定的单一任务状态。权限需同时声明、获批且有宿主处理器。 |

编辑器先调用 `api.select(id)`，再用 `api.edit(id, text)` 上报正文。宿主分别在 `onSelection({ id })` 和 `onEdit({ id, text })` 接收。草稿允许空字符串，最长 2048 个 UTF-16 码元。未选择、编号与最近选择不符、正文超长及附加字段都会触发卸载。

选择和草稿均为不可信输入。宿主应在选择或正文发生变化时作废旧预览，核实目标、正文与版本，在可信界面展示实际待写内容，确认后再提交。需要在重新挂载时保留草稿的宿主可把正文作为新目录的标签，重新取得授权。

## 运行边界

- [工作台](../../apps/unimap-desktop/desktop/DesktopShell.vue)的演示任务由宿主在本地执行。接入后台服务时，宿主应将[网关事件](../../src/services/gatewayVol.ts)或 [VS Code 消息](../../src/services/vscodeVol.ts)过滤到指定任务，转换为五种状态之一。宿主回调只取消订阅，后台任务仍由服务端管理。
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
