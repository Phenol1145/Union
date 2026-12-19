# 从授权选区生成快照

对应 [G3 · #26](https://github.com/Phenol1145/Union/issues/26)。宿主从 Vault 或 DB 的检索结果中固定版本、选择范围和授权，再调用 `@uni/uniengine/gateway` 的 `freezeSelection(origin, scope)`。它返回一份与数据源分离、递归冻结的 [Medium 快照](./typed-medium.md)。这里没有新增开放给外部客户端的 RPC 方法。

为保持数据库和 Lean 之间的身份一致，标识符拒绝 NUL 和孤立的 UTF-16 代理码元。普通文本值继续保留原文。

## 试读一次测量

在仓库根目录构建工作区后运行。合成数据用固定代次模拟宿主权限服务。

```sh
node --input-type=module <<'JS'
import { freezeSelection } from './packages/uniengine/dist/gateway/index.js'
import { buildTypedViewsFixture } from './scripts/workflow/typed-views.fixture.mjs'

const { snapshots } = buildTypedViewsFixture()
const { origin, schema, dependencies } = snapshots.measurement
const scope = {
  generation: 1,
  currentGeneration: () => 1,
  grants: [{ operation: 'read', origin, schema, dependencies, unit: '0.01 degree' }],
  read: () => snapshots.measurement
}
const result = freezeSelection(origin, scope)
console.log(result.content.fields.find(field => field.roleId === 'hundredths').input.value)
JS
```

结果为 `-4500`。只有获准的内容应交给组件。来源、依赖和授权信息留在宿主。

## 接入来源

- `Scope` 由受信宿主构建。每项授权指定操作、完整来源、类型修订和直接依赖。宿主在读取前、读取后和交付前复核授权代次。真实权限收窄时必须使旧代次失效，无法复核时拒绝交付。
- `operation: 'read'` 需要工作区、对象 ID、修订和确切选区。显式 `{ kind: 'object' }` 表示授权读取整个对象。若只允许部分记录位置，设置 `fields` 并在适配器中按该位置 ID 列表投影。返回位置或顺序不符时停止。含 `unit` 角色的记录必须与授权中指定的文本单位一致。
- `operation: 'produce'` 使用 `{ artifactDigest, selection }`。宿主应按实际制品内容核对摘要，可从没有摄入历史的外来文件开始生产。
- `read` 是同步适配器，接收已核准的具体选择，返回实际读到的来源、类型修订、依赖与内容，断源时返回 `null`。来源可以是已打开的内存数据集或数据库记录。旧表和代码数据集使用 `@uni/unidataset` 的 `resolveStrictSlice(item, workspace, selection, schema, columnSchemas)`。工作区取自受信数据源，版本取自实际记录。列类型以列 ID 为键提供 `Map<string, Pin>`，选定列的类型修订依次列入授权依赖。不要将请求中的版本或选区复制成未经核对的读取结果。
- 从 UniPointer 定位时，先用 `strictPointerSource(pointer, pin, columns)` 将单元格的列键映射成稳定 ID，或解析代码行锚点。多行多列显式给出有序 `rows` 和 `columns` ID 数组。行号从 1 开始，闭区间包含所选行原有的换行符。末尾换行不额外生成一行。
- 根对象的直接依赖保留顺序和重复次数。嵌套引用逐一复核授权，新发现的间接依赖按首次出现顺序追加。一次冻结最多读取 256 次来源，展开深度上限为 64。活引用不会自动追随新版本。要刷新，请重新选择修订并取得对应授权。已经交付的副本保持原值，导出或再次交付应重新核准。

## 拒绝与复验

错误只返回固定诊断码。`UNSUPPORTED_RANGE` 表示未知片段，`OUT_OF_RANGE` 表示越界、重复或缺失的坐标，`SOURCE_UNAVAILABLE` 表示断源，`ACCESS_DENIED` 和 `ACCESS_REVOKED` 分别表示未获授权和授权已失效。修订、实际选区或单位不符分别返回 `REVISION_MISMATCH`、`SOURCE_MISMATCH`、`UNIT_MISMATCH`。遇到未填项、循环或展开超限时停止，不交付部分结果。

```sh
node --test packages/uniengine/test/typedSelection.test.ts
node --test packages/unidataset/test/*.test.ts scripts/workflow/three-forms.test.mjs scripts/workflow/typed-views.fixture.test.mjs
```

旧预览继续使用原入口。遇到新路径失败，可撤销该调用并保留原选择待处理，不能自动回退到旧预览的整表数据、近似行区间或离线缓存。本次没有迁移个人数据。
