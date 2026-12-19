# 用 Lean 校验冻结的测量

[实施计划 T1](../superpowers/plans/2026-12-19-typed-views.md#t1) · [校验模块](../../packages/type-kernel/Union/Check.lean) · [验收测试](../../packages/type-kernel/test/check.test.ts)

`@uni/type-kernel` 由 Node 宿主调用。首版支持 `Torsion@1`，检查测量与晶体修订的关系、字段类型、单位以及有向角的范围。坐标计算和实际测量由领域工具完成。只有宿主能决定用户可见的输入和允许保存的对象。

## 从样例开始

准备 Node 24、pnpm 11 和 [Lean 4.36.0](https://github.com/leanprover/lean4/tree/v4.36.0)（Apache-2.0）。使用 elan 时可先运行 `elan toolchain install leanprover/lean4:v4.36.0`。发行包只含校验模块，不含 Lean 工具链。下列命令在仓库根目录运行。

```sh
pnpm install --frozen-lockfile
pnpm --filter @uni/type-kernel... -r run build
node --test packages/type-kernel/test/check.test.ts
node --input-type=module <<'JS'
import { check, kernel } from './packages/type-kernel/dist/check.js'
import { buildTypedViewsFixture } from './scripts/workflow/typed-views.fixture.mjs'
const { graph, snapshots, draft } = buildTypedViewsFixture()
const expected = { schema: draft.expected, crystal: graph.crystal }
const request = { requestId: 'demo', kernel, expected, snapshot: snapshots.measurement }
console.log((await check(request)).status)
console.log((await check({ ...request, requestId: 'draft', snapshot: draft })).goals)
JS
```

第一项输出 `valid`。第二项返回 `measurement` 的待填目标，包含类型和晶体的完整 Pin。实际使用时从[授权选择](typed-selection.md)获取快照。用 `node --test scripts/workflow/typed-views.contracts.test.mjs` 复验[图修订](typed-graph.md)、选择、校验和 [Vue 绑定](presentation.md)之间的传递，先构建全部工作区包。

## 请求和结果

快照须选中完整记录，四个 `atom` 是有顺序的非空文本，`unit` 为 `0.01 degree`，`hundredths` 为整数。晶体是唯一依赖。图中的测量与晶体必须在同一工作区，外来制品可携带 `artifactDigest`。宿主传入期望的类型和晶体修订，分别与实际记录和依赖比较。

| 状态 | 示例 | 宿主处理 |
| --- | --- | --- |
| `valid` | 晶体 7 第 2 版与 −4500 | 保留证据和原始请求用于复验 |
| `incomplete` | 空目标、缺少单位或多个字段 | 按 `goals` 的路径和期望类型补全，可保存草稿 |
| `invalid` | 旧晶体修订、181°、错型、未声明的导入 | 按 `diagnostics` 的稳定错误码和路径修正数据 |
| `unavailable` | 服务忙、取消、超时、工具链不符、进程异常 | 保留草稿，恢复后重新校验 |

`check(request, { signal, timeoutMs })` 接受宿主的取消信号和更短的超时。每个模块实例最多同时运行两个进程，每次至多 15 秒。每个进程限一个 Lean 线程，设置 2048 MB 内存参数和任务分配上限。标准输入上限 8192 字节，仅发送期望与实际晶体、角度整数和输入摘要。旧 UniDit 的 `sorry` 收纳内容保留在原处，校验器不修改输入或解释用户文本。

## 信任和复验

校验依赖宿主安装的可信 Lean 可执行文件及标准库。启动前核对 `lean-toolchain` 和固定模块的 SHA-256（换行统一为 LF）。只执行随包发布的固定模块。Lean 将角度和范围证明构造成 `Torsion actual`，用修订相等的证明得到 `Torsion expected`。编译时对构造函数执行 `collectAxioms`，其传递公理清单必须为空。未完成目标、`sorryAx`、计划外公理和警告都会使校验失败。

成功结果带有工具链版本及提交、导入清单、模块与策略摘要、输入摘要、目标、来源与依赖。输入摘要覆盖规范化的目标和完整快照，包含字段顺序、对象身份与修订。复验时保留原请求，用相同依赖和工具链重新运行，比较证据。证据仅描述一次校验，不授予写权限。服务端登记及事务前复核属于 [#28](https://github.com/Phenol1145/Union/issues/28)。

回退时停用新校验入口，保留原草稿、快照和依赖。更换工具链或规则后重新校验。不可将旧证据直接用于新的输入或版本。
