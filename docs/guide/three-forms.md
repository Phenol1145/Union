# 从资源索引到独立导图，再写入另一集合

[三种 Form 规范](../superpowers/specs/2026-12-16-three-forms.md) · [A2 #8](https://github.com/Phenol1145/Union/issues/8) · [原样例](../../scripts/workflow/three-forms.test.mjs) · [资源样例](../../scripts/workflow/three-forms-resources.test.mjs)

## 在空目录复验

使用 Node 24.14.1、pnpm 11.23.0。在干净的仓库副本根目录安装锁定依赖并构建。已完成构建时从两条测试命令开始。每个测试自行创建并清理独立临时目录，不需要配置 Vault、账号或后台服务。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter './packages/*' -r run build
node --test scripts/workflow/three-forms.test.mjs
node --test scripts/workflow/three-forms-resources.test.mjs
```

要在另一空目录重新验证资源样例，可以临时指定主目录和临时目录。

```sh
fresh=$(mktemp -d)
HOME="$fresh" TMPDIR="$fresh" node --test scripts/workflow/three-forms-resources.test.mjs
rmdir "$fresh"
```

## 怎样核对两个方向

**摄入**　Storage → Abstract → Unique

1. [资源夹具](../../scripts/workflow/three-forms-resources.fixture.mjs)接收本地文本文件的内容和预先取得的合成网页快照。查询“观测”得到两条可读记录，另有一条未授权记录不可见。网页地址使用 `.invalid`，全程不发起网络请求。
2. 选取网页 `web-7` 第 3 版，先取正文，再取标题。图记录的字段与二维表格的单元格引用同一批固定修订。读取这些值后生成不可变快照，保留来源和选区。另一次只选本地文件正文，连标题也不交付。
3. 发布时复核读取与导出权限、源版本。独立 `report.um` 的子节点依次为“夜间晴朗”和“观测简报”。文件不含内部备注、相邻记录、源库路径和网页地址。源端保留引用，制品舍弃原网页布局、交互和内部修订清单。

**生产**　Unique → Abstract → Storage

1. 关闭源库后，测试把[编解码器](../../packages/unimap-engine/src/codec/um.ts)打包成浏览器脚本。在没有文件系统、进程和网络接口的独立 JavaScript 上下文中重开导图，把正文改成“离线修订后多云”，再写回临时文件。
2. 只选择 `body` 节点，校验非空文本，记录本次文件摘要与节点 URI。类型不符、正文缺失、节点不明或操作号为空均停止。外来导图可以没有原库指针。标题、子节点和布局不会随正文写入。
3. 在另一临时 SQLite 集合中预览目标 `note`。初次新增传 `expectedRevision: null`，更新传上次读到的版本。取消或撤权均不写入。确认后资源、重建的索引和回执在同一事务中读回核对，检索“多云”只得到 `note` 的第 1 版。
4. 重开目标库，再提交相同文件、节点、目标、预期版本与操作号，仍只保留一条资源和一条回执。同号换内容、目标或预期版本都会冲突。两个操作竞争更新时，过期操作无法覆盖新版。索引写入报错或静默跳过时，资源、索引与回执一起回滚。

## 回归对照

本轮从 [6e747ee](https://github.com/Phenol1145/Union/commit/6e747ee29338a608371e8521404b27ef6719c003) 开始。原样例与原编解码器保持不变。下表将本轮比较与[准备分支的历史记录](../superpowers/plans/2026-12-16-union-workflow.md)分开。

| 测试 | 加入资源样例前 | 本轮复验 |
| --- | --- | --- |
| 旧单元格与外来导图样例 | 4/4 | 4/4 |
| 新资源、图与有序单元格样例 | 尚无 | 9/9，另换空目录复验 9/9 |
| UniMap 引擎 | 263/263 | 263/263 |
| 类型化值、修订图和选区 | 未单独计数 | 41/41 |
| 根目录 Vitest | 314/314 | 314/314 |

准备分支当时通过 261 项 UniMap 引擎测试，根目录另有 13 项失败，涉及 bottomPanelConsole 1 项、datasetsView 4 项、mmdEditorExperience 5 项、unimapGrammarAndCommands 2 项和 unimapSingleEditor 1 项。这些失败在本轮起点已不再出现。Node 提示 SQLite 属于实验功能，未造成测试失败。

根目录 Vitest 另需允许本机回环监听和文件监听。本轮受限环境中有 6 个套件因 `listen EPERM` 与 `watch EMFILE` 无法完成，249 项通过、65 项跳过。开放上述本机能力后用独立临时主目录重跑，31 个套件全部通过。两组 Form 样例本身不依赖这两项能力。

```sh
node --test packages/unimap-engine/test/*.test.ts
node --test packages/unidataset/test/typedMedium.test.ts \
  packages/uniengine/test/typedGraph.test.ts packages/uniengine/test/typedSelection.test.ts
HOME="$(mktemp -d)" node node_modules/vitest/vitest.mjs run --maxWorkers=4
```

## 覆盖范围

样例使用真实 DbKernel、PointerKernel、v1 快照校验和 UniMap 编解码器。资源表、索引重建、读写授权和确认操作只在夹具中实现。表格仅演示二维顺序，校验限于协议与文本类型。关闭并重开的是 SQLite 连接。该复验不涉及 Lean 构造证明、外部文件事务、操作系统断网、跨进程并发、编辑器挂载或服务重启。真实 UniGateway 和 Activepieces 社区版的双向流程由 [#62](https://github.com/Phenol1145/Union/issues/62) 验收。停用样例只需停止运行测试，原入口和用户数据保持不变。
