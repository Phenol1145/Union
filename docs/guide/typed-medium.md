# 读取类型化 Medium 与冻结快照

对应 [G1 · #24](https://github.com/Phenol1145/Union/issues/24) 和[架构方案](../superpowers/specs/2026-12-19-typed-views.md)。读入一份 JSON 时先检查结构，明确区分具体值、引用与草稿。此入口不会打开原库、运行代码或推断领域规则。

## 从一个值开始

使用 Node.js 24 和 pnpm 11。在仓库根目录安装锁定依赖并构建 `@uni/unidataset` 后运行。

```sh
pnpm --filter @uni/unidataset run build
node --input-type=module <<'JS'
import { readMedium, readSnapshot } from './packages/unidataset/dist/medium/index.js'
import { buildTypedViewsFixture } from './scripts/workflow/typed-views.fixture.mjs'

const text = readMedium({ v: 1, kind: 'value', type: 'text', value: '007' })
if (text.kind === 'value') console.log(text.value)
const { snapshots } = buildTypedViewsFixture()
const table = readSnapshot(snapshots.table).content
if (table.kind === 'block' && table.block.kind === 'table') {
  console.log(table.block.rows[0].cells)
}
JS
```

输出先是 `007`，再是整数 0 和文本 `"007"` 两个单元格。两个表头同名，顺序按所选列 ID `k2`、`k1` 确定。浏览器组件应在自己的包中声明依赖，使用 `@uni/unidataset/medium`。Node 也可以从包根导入，包根还导出文件系统功能。

## 契约

完整声明见 [types.ts](../../packages/unidataset/src/medium/types.ts)。`readMedium(input)` 接受普通 JSON 数据，返回校验后的独立对象。每个值使用 `v: 1`，每个分支只接受该分支的字段。旧的 UniPointer 构造、解析与归一化入口保留，URI 或历史缓存不自动升级为固定版本。

| `kind` | 必要信息 | 应保留的区别 |
| --- | --- | --- |
| `value` | `type` 和 `value` | `text` 不转数字。`integer` 为安全整数，`number` 为有限数。`boolean` 不用 0/1 代替。`date` 为 0001 至 9999 年真实公历日。`null` 必须显式给出 null |
| `ref` | `target` 和 `selection` | 工作区、对象 ID、修订三者缺一不可。整个对象、非空有序行列 ID 和从 1 开始的闭区间各用独立分支 |
| `hole` | 期望类型的固定修订和字段路径 | 待填目标可以保存。未提供某字段、显式空值和待填目标分别表示 |
| `record` | 类型修订与字段数组 | 同一记录内位置 ID 和非负顺序号分别唯一。角色和目标可以重复，原数组顺序保留 |
| `block` | `code` 或 `table` | 代码保留语言、原始文本和可选起始行。表格按行、列 ID 对齐，不合并重名标题，逐格解码 |

`readSnapshot(input)` 只接受已物化内容。`origin` 使用 `target` 或外来制品的 `artifactDigest`，二者都带选择范围。`dependencies` 为其他依赖的固定版本。快照读取拒绝未填目标、未解析引用、顶层记录修订冲突，以及显式单元格选择与表格实际行列 ID 或顺序不一致。输入保持可编辑，返回值递归冻结。宿主仅将获准的展示内容发给组件，内部来源与依赖清单留在宿主。

错误抛出 `MediumError`，`code` 和 `path` 可用于字段反馈，例如 `INVALID_VALUE` 与 `["fields",0,"input","value"]`。路径只含固定键和数组下标。嵌套内容最多深入 64 层，超过时返回 `TOO_DEEP`。跨进程先在发送端校验数值，避免非有限数在 JSON 序列化时被改写。来源授权、范围是否真实存在与对象修订校验见 [G3](https://github.com/Phenol1145/Union/issues/26)，领域证明和目标交互见 [T1](https://github.com/Phenol1145/Union/issues/27)。

## 共享向量和复验

[原始合成输入](../superpowers/specs/typed-views/measurement.json)含未选数据与人工指定的预期结果。运行[样例生成器](../../scripts/workflow/typed-views.fixture.mjs)得到单份可跨进程读取的 JSON。`graph` 包含合成候选、同值异对象、别名与重复引用。`draft` 是待填字段。`snapshots` 是供宿主校验的测量、表格与代码。生成器只负责准备样例，选择 M1 不代表已经完成 Lean 验证。

```sh
node scripts/workflow/typed-views.fixture.mjs
node --test packages/unidataset/test/typedMedium.test.ts scripts/workflow/typed-views.fixture.test.mjs
pnpm --filter @uni/unidataset test
node --test scripts/workflow/three-forms.test.mjs
```

本次没有切换既有读写入口或执行数据迁移。若下游暂不支持 v1，保留其输入并继续使用旧入口处理旧数据。不得将校验失败的值自动降为普通字符串，也不要按未知选区读取完整集合。
