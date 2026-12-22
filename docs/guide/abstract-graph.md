# 从资源选区复用图对象

`@uni/unidataengine/db` 导出 `graphManifest`、`createGraphPlugin` 和 `graphEditorScope`。插件复用 SQLite 中的 `TypedGraph` 对象、修订、字段位置和关系，使用 `abstract.graph` 命名空间。图对象的完整身份由工作区、对象 ID 和修订共同确定。每个引用位置都有自己的路径，同一字段可在多处出现。

## 工作流接线

将 `graphManifest` 同时列入网关和数据引擎的 `approved`。宿主负责创建 `ResourceIndex`、`KernelDatasetStore` 和用户会话。给每个需要的操作单独授予权限。下面假定当前会话已获准调用 `ingest`、`uses` 和 `followCell`，资源快照已写入 `page`，字段选择来自用户。

```js
import { createGraphPlugin } from '@uni/unidataengine/db'

const graph = createGraphPlugin({
  db: store.kernels.db, workspace,
  authorize: canReadOrWritePin,
  authorizeCell: canReadCell,
  resolveSelection: (actor, choice) => index.select(actor, choice),
  resolveCell: (_actor, choice) => store.tensors.resolve(choice),
})
await host.start([graph])
const call = (method, params) => session.call({ ns: 'abstract.graph', method, params })
const excerpt = await call('ingest', { id: page.id, revision: page.revision, fields: ['body'] })
const [{ ref }] = excerpt.fields
const uses = await call('uses', { id: ref.target.id, revision: ref.target.revision })
```

`ingest` 返回 `{ pin, fields: [{ field, value, ref }] }`。对象的字段保存有序引用，`ref` 是 v1 Medium，含固定的 `target` 和 `selection: { kind: 'object' }`。同一资源的同一字段在不同摘录中共享该修订。旧快照不能冒充新选区。授权取决于网关操作、资源选区和目标图对象三个层次。

把 `ref` 原样写入表格单元格。用 `followCell({ tensorId, elementId })` 读取当前修订，或加上整数 `revision` 读取历史修订。结果包含 `tensorId`、`elementId`、实际 `revision`、图对象的 `pin`、`contentJson` 与 `verified`。实时读取同时核对实时权限和实际修订权限，未配置 `authorizeCell` 会拒绝访问。删除后不会按旧行列坐标查找另一个单元格。

## 验证与编辑

- `read({ id, revision })` 保留 v1 值、引用和原修订，缺失字段、显式空值、空字符串和零各自独立。失效引用带错误路径。
- `instances({ typeId })` 列出有权查看的当前实例。`uses` 逐个返回可见的引用位置，`pathJson` 可解码为字段和行列路径。
- `compose({ id, revision, expectedHead, contentJson, dependencies })` 以空字符串表示首次写入。写入只保存草稿。提交过时的头修订会报冲突。
- `verifyTorsion({ id, revision, crystal })` 只检查固定的 `Torsion@1` 声明。传入脚本、未求值的引用、版本错误和类型错误都有定位信息。只有 Lean 返回有效证据，且复查权限、对象头修订和晶体头修订都通过，才按当前策略摘要登记 `verified`。普通文本和其他构造不会自动获得验证标记。
- 将 `graphEditorScope(options, actor)` 传给 `new UniditSidecarEngine(kernels, { editorScope })`，即可在 UniMap 与 UniDit 的共享窗口查找实例并直接组合字段。实例列表按当前授权重新读取。

## 复验

先构建工作区包并安装仓库指定的 Lean 工具链。在仓库根目录执行以下命令。共享编辑器的旧集成测试需要本地回环监听，浏览器测试需要 Chromium。

```sh
node node_modules/vitest/vitest.mjs run tests/sharedTypeCatalog.test.ts
python3 -I vscode-unimap/test/sharedTypeWebview.browser.py
cd packages/uniengine
node_modules/.bin/tsc -p tsconfig.json
node --test --test-concurrency=1 ../type-kernel/test/check.test.ts test/abstractGraph.test.ts test/typedGraph.test.ts test/typedSelection.test.ts test/construction.test.ts test/abstract.test.ts test/sharedTypeEditor.test.ts
```
