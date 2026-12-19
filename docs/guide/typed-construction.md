# 按目标选择测量并登记证据

[T2 计划与验收条件](../superpowers/plans/2026-12-19-typed-views.md#t2) · [构造测试](../../packages/uniengine/test/construction.test.ts) · [图修订](./typed-graph.md) · [授权选区](./typed-selection.md) · [Lean 工具链](./type-kernel.md)

`@uni/uniengine/gateway` 导出 `TypedConstruction`。每个编辑会话在受信的 Node 24 宿主中创建一个实例，共用 `DbKernel` 的数据库连接。当前支持完整的 `Torsion@1` 记录，四个有序原子、角度整数和单位沿用 Lean 4.36.0 的检查规则。接口供宿主直接调用，未新增公开 RPC。

## 在临时内存库中试用

构建工作区后在仓库根目录执行。下面用共享样例的 M1 和两处引用演示。真实宿主应从会话和权限服务取得草稿、授权和写入决定。

```sh
node --input-type=module <<'JS'
import { DbKernel, TypedGraph } from './packages/uniengine/dist/kernels/index.js'
import { TypedConstruction } from './packages/uniengine/dist/gateway/index.js'
import { buildTypedViewsFixture } from './scripts/workflow/typed-views.fixture.mjs'

const { graph, snapshots: { measurement } } = buildTypedViewsFixture()
const { content, schema, origin, dependencies } = measurement
const db = new DbKernel()
try {
  const store = new TypedGraph(db)
  const document = { ...origin.target, id: 'document' }
  const pair = { ...origin.target, id: 'comparison' }
  const text = { v: 1, kind: 'value', type: 'text', value: 'synthetic' }
  store.compose([
    { pin: graph.crystal, content: text, expectedHead: null },
    { pin: document, content: text, expectedHead: null },
    { pin: origin.target, content, dependencies, expectedHead: null },
  ])
  const scope = {
    generation: 1, currentGeneration: () => 1,
    grants: [
      { operation: 'read', origin, schema, dependencies, unit: '0.01 degree',
        roleId: 'measurement', label: 'M1' },
      { operation: 'read', origin: { target: pair, selection: { kind: 'object' } },
        schema: graph.pair.schema, dependencies: [] },
    ],
  }
  const service = new TypedConstruction(db, {
    scope,
    currentDraft: () => ({
      id: 'trial', version: 1, document, path: ['measurement'], roleId: 'measurement',
      expected: { schema, crystal: graph.crystal },
    }),
    canWrite: pin => pin.workspace === 'sample' && pin.revision === '1' && ['M1', 'comparison'].includes(pin.id),
  })
  console.log(service.openGoal().goals)
  console.log(await service.candidates())
  const reply = await service.check(origin.target)
  const receipt = await service.registerChecked(reply)
  if (receipt.status !== 'committed') throw new Error(receipt.code)
  service.reuse(pair, graph.pair)
  console.log(service.impacts(receipt.pin).map(use => use.role))
  console.log((await service.replay(receipt.pin)).status)
} finally {
  db.close()
}
JS
```

应看到一个目标、M1 的匹配理由、`reference` 和 `current` 两个角色，以及复验结果 `valid`。

## 从候选到回执

1. `currentDraft()` 返回草稿 ID、单调递增的编辑代次、基线文档 Pin、角色、字段路径和期望的类型与晶体 Pin。文档基线须为图中当前头。切换文档、编辑后撤销等操作都应使旧草稿标识或代次失效。`openGoal()` 给出未填目标和可用构造方法。
2. 每项读授权指定确切的来源、类型和有序依赖。候选还需 `roleId`，可附 `label`。权限改变时必须更新 `currentGeneration()` 并重新发放授权。写授权由 `canWrite(pin)` 同步核准。宿主保管权限、数据库和校验器，客户端不能提供这些对象。
3. `await candidates()` 仅枚举读授权内同工作区、同角色、同类型和同一晶体的对象。传入完整 Pin 可限定到指定修订。网关从图中读取并冻结选区，逐个调用校验器。同名、同值对象保留各自 Pin。晶体旧版及角度越界分别返回 `TYPE_MISMATCH` 和 `OUT_OF_RANGE`，诊断路径包含草稿字段前缀。候选预览不会登记通过状态。
4. 用户选中后再 `await check(pin, options)`。若通过别名选择，传 `{ alias }`，以便核对绑定与代次。默认只给选中的固定修订登记证据。要另存时传 `{ saveAs: { pin: newPin, expectedHead } }`，新建对象使用 `null`，更新已有对象使用原头修订。网关以新 Pin 冻结待写内容并运行 Lean。写入后还需单独授予新 Pin 的读权。
5. 宿主将原始回复直接交给同一会话的 `await registerChecked(reply)`。一次性回复由宿主配对，复制、篡改、跨会话、重复提交、无效结果和撤权返回 `denied`。Lean 期间撤权会使 `reply.result` 为 `null`。只有最新请求可提交。短同步事务复核文档、草稿、源修订、依赖头、别名代次、目标基线及授权。版本冲突返回 `stale / STALE_INPUT`。保留草稿并重新选择和检查。
6. `committed` 回执带请求号、固定 Pin 和输入摘要。`typed_checks` 在同一事务中追加冻结请求及证据，保留工具链、模块和策略摘要。`await replay(pin)` 重新鉴权，核对原图数据、输入摘要和环境，再用原始输入重跑 Lean 并比较完整证据。摘要用于检测不一致，数据库写权限仍须由宿主保护。工具链或规则变动时重新检查并登记。

## 复用和升级

`reuse(owner, record)` 创建由已验证引用组成的记录，保留每个位置的角色、ID 和顺序。新记录没有自动获得校验证据。`impacts(oldPin)` 只返回当前获准读取且可完整解析的拥有者头修订中的位置。历史位置仍可由受信的图内核查询。

先展示影响列表。用户确认后调用 `upgrade(owner, 'b', newerPin, '2')`，其中 `'2'` 是新拥有者修订。仅替换指定顶层位置的完整对象引用。新旧目标须是同一对象的两个已验证修订，并具有相同的预期类型和晶体。保留其他位置、原拥有者和旧证据。重开、复用及升级均需重新核准读取权限。

## 复验与回退

```sh
node_modules/.bin/tsc -p packages/type-kernel
node_modules/.bin/tsc -p packages/uniengine
node --test packages/uniengine/test/construction.test.ts
node --test packages/uniengine/test/typedGraph.test.ts packages/uniengine/test/typedSelection.test.ts packages/type-kernel/test/check.test.ts scripts/workflow/typed-views.contracts.test.mjs
```

证据写入失败时，新增修订、头和证据会一起回滚。需要回退应用时停用构造入口，备份完整数据库并保留新增修订和 `typed_checks`。旧接口仍可按原语义使用。校验器不可用时保留草稿，恢复后重新检查。
