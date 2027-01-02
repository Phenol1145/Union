# 按字段位置复用固定修订

实验分支另有[构造语法、端口与代换](graph-construction.md)和[索引与增量校验实验](graph-construction-cost.md)。两项实验均不改变现有资料库格式。

[架构方案](../superpowers/specs/2026-12-19-typed-views.md) · [G2 实施计划](../superpowers/plans/2026-12-19-typed-views.md#g2) · [验收测试](../../packages/uniengine/test/typedGraph.test.ts)

在 Node 24 宿主中从 `@uni/uniengine/kernels` 使用 `DbKernel` 和 `PointerKernel`。图内核与现有指针共用 SQLite 连接。宿主先核准工作区和对象权限，再查询图或把可见的字段位置交给界面。这里没有增加对外 RPC，也没有迁移旧文件。

## 记录与位置

`pointer.composeTyped({ pin, expectedHead, content, contains, dependencies })` 追加一份通过 Medium v1 结构校验的记录。宿主分配 `pin`，新对象传 `expectedHead: null`，编辑时传基线修订字符串。修订号仅作标识，不按数字或字典顺序推断新旧。两个对象即使内容相同也可以分别登记。旧的 `compose` 和 `whereUsed(string)` 仍按原语义读写。

`pointer.typed.read(pin)` 返回独立的 Medium 副本。`pointer.typed.head({ workspace, id })` 读取当前头修订。两者在对象缺失时均返回 `undefined`。

有些依赖仅存在于快照的 `dependencies` 中，例如测量 M1 依赖晶体 7 的第 2 版。登记时将这份列表放入第一个参数的 `dependencies`。重开后用 `pointer.typed.dependenciesOf(m1)` 读回固定依赖，保留原顺序及重复项。用 `pointer.typed.dependentsOf(crystal)` 反查依赖者，每个修订只出现一次。这些依赖与字段位置分开存储、查询。

`pointer.typed.fieldsOf(owner)` 列出该修订的位置、角色、次序和目标。字段节点的键由所属修订和完整路径组成。记录用位置 ID，表格用行列 ID 对，根引用用空路径。重复角色与复用目标都不会合并。内联字段没有目标。直接引用默认记作 `uses`，通过 `contains` 声明由记录拥有的顶层引用位置 ID。再次编辑时从 `fieldsOf` 取回这些 ID，并按用户选择保留或更改。

`pointer.usesOf(target)` 与 `pointer.whereUsed(target)` 接受完整 Pin，按位置返回两种关系，包括历史修订。仅预览当前影响时由宿主筛选所有者的头修订。以下示例假定共享样例中的 M1 两个修订及 comparison@1 已存在，且位置 b 是用户明确选择的升级位置。

```ts
const owner = { workspace: 'sample', id: 'comparison', revision: '1' }
const content = pointer.typed.read(owner)
if (content?.kind !== 'record') throw new Error('找不到原记录')
const field = content.fields.find(f => f.occurrenceId === 'b')
if (field?.input.kind !== 'ref') throw new Error('找不到目标位置')
field.input.target = { ...field.input.target, revision: '2' }
const contains = pointer.typed.fieldsOf(owner)
  .filter(f => f.relation === 'contains').map(f => f.occurrenceId)
pointer.composeTyped({
  pin: { ...owner, revision: '2' }, expectedHead: owner.revision, content, contains,
  dependencies: pointer.typed.dependenciesOf(owner),
})
```

同一工作区的互引记录可以按数组一次提交，每个对象在一批内只创建一个修订。所有引用目标必须已存在或随本批提交。结构包含关系必须无环。普通引用可成环，`pointer.typed.walk(pin, depth)` 广度优先返回根及可达修订，对每个完整 Pin 只访问一次，默认深度 16，上限 64。

## 校验与提交

宿主在校验前记录所用的可变依赖。通过 `pointer.typed.resolveAlias(workspace, name)` 保存别名绑定及代次，通过 `head` 保存需保持最新的依赖头。使用 `pointer.typed.bindAlias(name, pin)` 重绑别名会增加代次，即使切回原对象，早先的检查也已过期。

校验在写事务外运行。校验完成后调用 `pointer.composeTyped(change, { dependencies, aliases })`，在同一短事务中复核这些观察值与预期头，再写入修订、字段位置和头。宿主必须显式传递检查使用的可变依赖。内容中的固定引用可继续指向旧版，不会自行升级。权限、草稿代次、校验凭据及请求配对由后续 [#28](https://github.com/Phenol1145/Union/issues/28) 处理。

遇到 `STALE_HEAD`、`STALE_DEPENDENCY` 或 `STALE_ALIAS` 时保留草稿，重新读取并校验。目标缺失、结构环、重复修订或数据库提交失败均整批回滚。回退应用时先备份完整数据库并保留新增修订，旧版会忽略新增的 `typed_*` 表。旧指针中已合并的位置无法从单条边还原。
