# 从 TableDB 到有序张量

[议题 #52](https://github.com/Phenol1145/Union/issues/52) · [图对象](abstract-graph.md) · [资源索引](resource-index.md) · [算法题库与多维索引](algorithm-problems.md)

## 坐标与身份

从 `@uni/unidataset` 导入 `createTensor`、`readTensor` 和 `tableTensor`。轴和轴项都有 ID，显示标签允许重复。索引从 0 开始。`tensor.at(0, 1)` 按位置查找，`tensor.cell(['r1','c1'])` 按轴项查找。有效的空位返回 undefined，显式空值是类型为 null 的值，越界抛出错误。切片保留原张量顺序。元素 ID 在创建后保持不变，移动行列和改写内容不会改变它。删除后重用坐标会得到新 ID。

```ts
const before = store.tensors.read('notes')
const item = before.at(0, 1)
const live = before.ref(item.id, 'live')
const fixed = before.ref(item.id, 'pinned')
const cells = before.slice({rows: ['r1', 'r2'], columns: ['c1']})
const current = store.tensors.resolve(live)
const original = store.tensors.resolve(fixed)
```

`store` 是当前工作区的 KernelDatasetStore。普通标量依次按文本、整数、实数、布尔、日期或显式空值校验，引用使用独立的 v1 ref。公式和代码仅作为文本的呈现属性。修改独立张量用 `edit(expectedRevision, change)`，返回新版本。导入表使用列 ID，强类型表对照列 key 读值，列 ID 保持稳定。

## 兼容和恢复

- 从旧 SQLite 首次读取或第一次覆盖前保存原表，在同一事务追加表载荷和张量修订。表删除追加失效记录。恢复时用 `store.restoreTable('notes', originalRevision, expectedCurrentRevision)` 核对当前版本，重写表和文件镜像。旧版导入有重复 ID、无效类型或悬空格式时，原表仍可读，`store.tensors.diagnostic(id)` 解释失败，禁止沿用上次成功快照冒充当前值。
- 历史完整保留在当前工作区数据库中。单独复制 .ustd 文件可以恢复表内容，不能还原数据库中每一版元素身份。请一起备份数据库。SQLite 是权威记录，文件镜像在事务完成后更新。
- `abstract.tensor.resolve` 请求 `{tensorId,elementId,revision}`，revision 为正整数。`abstract.tensor.live` 省略 revision。网关校验操作授权，宿主再校验工作区、用户、任务、元素和实际修订。只返回一个元素和它的实际版本。`valueJson` 按 v1 读取。单元格指向图实例时可用 `abstract.graph.followCell`。
- 浏览态的方向键移动焦点。Tab 向右插列，Shift+Tab 向左插列，Enter 向下插行，Shift+Enter 向上插行。Shift 加左右键交换整列，加上下键交换整行。列头和行头支持对应交换，编辑态保留选字。

## 复验

构建工作区后执行以下命令。最后一项使用临时工作区、独立 VS Code 和模拟钥匙串。

```sh
node --test packages/unidataset/test/tensor.test.ts packages/uniengine/test/{tensorStore,graphTensor,tableCellPointers}.test.ts
npm --prefix vscode-unimaterials test
python3 -I scripts/workflow/native-host/run.py unistorage
```
