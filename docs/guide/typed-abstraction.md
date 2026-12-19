# 从两条观测提取构造方法

[实施计划 #29](../superpowers/plans/2026-12-19-typed-views.md#t3) · [宿主与授权](./typed-construction.md) · [图修订](./typed-graph.md) · [Lean 工具链](./type-kernel.md) · [自动测试](../../packages/uniengine/test/abstract.test.ts)

样例 M1 和 M2 分别使用晶体 7 的第 2 版和第 1 版，角度均为 −45°。预览建议把晶体的完整 Pin、四个有序原子与角度作为参数。单位由 `Torsion@1` 规定为 `0.01 degree`。保留这个单位的依据是已声明的类型规则。两个角度相同只是一项样本观察。

## 查看和调整建议

`@uni/uniengine/gateway` 导出的 `proposeType(snapshots, choices?)` 仅比较传入的快照。需要保存时，受信宿主通过 `TypedConstruction.proposeType(pins, choices?)` 从授权范围重新读取样本。两者都支持一条或多条同工作区、不同 Pin 的观测，当前使用 [T1 支持的完整测量记录](./type-kernel.md)。

- `roles` 按稳定的 `roleId` 对齐。每个角色的 `samples` 按样本次序列出所有出现的值，重复角色按 `order` 排列。缺失对应空数组，显式空值对应包含 `type: 'null'` 值的数组。只在部分样本出现时 `optional` 为真。
- `fixed`、`parameters` 和 `differences` 分别列出保留值、可变参数和样本有差异的角色。`dependencies` 表示 `measurement : Torsion crystal`。固定或引用晶体时，`bound` 给出具体 Pin。`counterexamples` 展示越界角度 18001，即 180.01°。
- 用新的 `choices` 再次预览即可调整角色。每次预览或检查都会使上一次待确认请求失效。拒绝或取消调用 `discardType(preview)`。直接修改预览、传入快照代替 Pin、复制或跨会话传递预览均不能提交。

| 选择 | 语义 |
| --- | --- |
| `keep` | 将样本一致的值固定到新定义中。调用方不能覆盖。 |
| `abstract` | 每次构造时提供这个参数。晶体使用完整 Pin，角度使用百分之一度的整数。 |
| `reference` | 引用首条样本的该角色。其他样本必须一致。图可按来源 Pin 反查这个引用位置。 |
| `ignore` | 明确排除附加字段，原样本保留该字段。晶体、原子、角度和单位为内核必需项，无法忽略。 |

## 在临时内存库复验

使用 Node 24，按 [Lean 指南](./type-kernel.md) 准备工具链并构建工作区后，在仓库根目录运行。这里只对合成数据发放读写权限。

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { DbKernel, TypedGraph } from './packages/uniengine/dist/kernels/index.js'
import { TypedConstruction } from './packages/uniengine/dist/gateway/index.js'
import { buildTypedViewsFixture } from './scripts/workflow/typed-views.fixture.mjs'

const { graph, snapshots: { measurement } } = buildTypedViewsFixture()
const [m1, m2] = graph.candidates
const pin = id => ({ workspace: 'sample', id, revision: '1' })
const document = pin('document')
const definition = pin('observation')
const method = pin('observe')
const third = pin('third')
const db = new DbKernel()
try {
  const store = new TypedGraph(db)
  const text = { v: 1, kind: 'value', type: 'text', value: 'synthetic' }
  for (const p of [m2.crystal, m1.crystal, document, measurement.schema]) {
    store.compose({ pin: p, content: text, expectedHead: store.head(p)?.revision ?? null })
  }
  const scope = { generation: 1, currentGeneration: () => scope.generation, grants: [] }
  function grant(target, schema, dependencies, details = {}) {
    const origin = { target, selection: { kind: 'object' } }
    scope.grants.push({ operation: 'read', origin, schema, dependencies, ...details })
    scope.generation++
  }
  const details = { roleId: 'measurement', unit: '0.01 degree' }
  for (const { target, crystal } of [m1, m2]) {
    store.compose({ pin: target, expectedHead: null, content: measurement.content, dependencies: [crystal] })
    grant(target, measurement.schema, [crystal], details)
  }
  const service = new TypedConstruction(db, {
    scope,
    currentDraft: () => ({
      id: 'trial', version: 1, document, path: ['measurement'], roleId: 'measurement',
      expected: { schema: measurement.schema, crystal: m1.crystal },
    }),
    canWrite: p => p.workspace === 'sample' && p.revision === '1' &&
      [definition.id, method.id, third.id].includes(p.id),
  })
  const preview = service.proposeType([m1.target, m2.target], { atom: 'reference' })
  console.log(preview.parameters, preview.differences, preview.counterexamples)
  const saved = await service.confirmType(preview, { definition, method })
  assert.equal(saved.status, 'committed')
  assert.deepEqual(saved.examples.map(r => r.status), ['valid', 'valid'])
  assert.equal(saved.counterexamples[0].diagnostics[0].code, 'OUT_OF_RANGE')
  grant(definition, pin('TypeDefinition'), [m1.target, m2.target])
  grant(method, pin('Constructor'), [definition])
  const reply = await service.construct(method, { crystal: m1.crystal, hundredths: 1250 }, third)
  assert.equal((await service.registerChecked(reply)).status, 'committed')
  grant(third, measurement.schema, [m1.crystal], details)
  assert.equal((await service.replay(third)).status, 'valid')
  console.log(store.read(third).fields.map(f => f.input.value))
} finally {
  db.close()
}
JS
```

应看到参数 `crystal`、`hundredths` 和差异 `crystal`。第三条观测保留 A、B、C、D，角度为 1250，即 12.50°。使用默认原子参数时还需提供 `atom: ['A', 'B', 'C', 'D']`。

## 保存、权限和回退

1. 预览与丢弃只影响当前会话。用户确认后，宿主在事务外用实际 Lean 进程分别检查每条样本和越界反例。每条正例按自身晶体修订检查，之后构造的新实例按当前草稿期望的修订检查。内核只支持已批准的 `Torsion@1` 规则。额外注解须明确忽略才能通过检查。
2. `confirmType` 接受两个全新对象的 Pin，并在短事务内复核请求、草稿、文档、依赖、图头、权限代次及两个写入目标。成功后将定义、方法和 `typed_constructors` 中的检查依据一并登记。未经授权返回 `denied`，并发冲突返回 `stale`。无效、未完成或校验器不可用时返回相应状态和诊断。失败时保留原样本和视图，重新预览后再确认。
3. 重开后需重新授权方法、定义及所有原样本的精确修订。宿主核对绑定、样本摘要、工具链及规则版本。`construct` 只产生待登记的检查回复，调用原有 `registerChecked` 后才新增实例与其独立证据。拒绝覆盖已有对象。任一环节都不会写出旧格式的 `.ud` 文件。
4. 回退应用时停用新增宿主入口，保留数据库中的图修订、`typed_constructors` 和 `typed_checks`。原有候选、检查和重放入口可继续使用。

```sh
node_modules/.bin/tsc -p packages/uniengine
node --test packages/uniengine/test/abstract.test.ts packages/uniengine/test/construction.test.ts
```
