# 用基本值构成 Medium

在[双向工作台](./workflow-pilot.md)选择「计数」列，留空检索，选中第一行的 `0`，生成 `.um`。在生产页选中这个节点，试着把它改为 `1.25`。整数校验会提示错误，并停止预览与下载副本。改成 `7`，输入目标 `notes`，预览、确认并查回，结果仍是整数。

## 一次选择，一份表示

工作台和旧回执使用 `readSelectionMedium` 读取带来源的选区。内核用 `readMedium` 读取[类型化值与块](typed-medium.md)。两者共用基本值校验器。摄入和生产时，[选区转换](../../scripts/workflow/forms-core.mjs)将选中值转为单行单列的不可变表格快照。表格来源保留行列和修订，独立文件使用文件摘要和节点 ID，文件里的历史指针不授予读写权限。

[Medium 模块](../../packages/unidataset/src/medium/index.ts)从 `@uni/unidataset/medium` 导出。它只检查数据，不读文件、不访问原库。选中的一个计数可以写成下面的 JSON。

```json
{
  "version": 1,
  "value": { "type": "integer", "value": 0 },
  "source": {
    "uri": "unidataset://tables/terms#cell=r1:count",
    "version": "example-revision"
  }
}
```

最外层的 `version` 是表示格式的版本。`source` 可省略，存在时同时记录来源指针和读取时的版本。试点使用摘要作为来源版本。值也可以带独立的 `typeId` 描述领域含义。

如果手里只有指针，使用独立的引用表示。

```json
{"version":1,"ref":"unidataset://tables/terms#cell=r1:count"}
```

`readSelectionMedium` 检查两种表示。引用要定位到一个明确的节点、子树、单元格、表内选择、摘录、行段或文档块。整张表的地址和含多个定位参数的地址都会被拒绝。引用不附带快照或权限。需要实际内容的步骤调用 `requireValue`，遇到引用会报告 `UNRESOLVED_REFERENCE`。调用方应在有权限的适配器里另行读取并校验内容。

## 六种基本值

| 含义 | `type` | 示例载荷 | 校验规则 |
| --- | --- | --- | --- |
| 文本 | `text` | `"007"` | 原样保留，包括前导零。允许空字符串，拒绝不成对的 UTF-16 代理码元 |
| 整数 | `integer` | `0` | JavaScript 安全整数，绝对值不超过 9007199254740991 |
| 实数 | `number` | `0.125` | 有限的 IEEE 754 双精度数，不保证十进制任意精度 |
| 布尔 | `boolean` | `false` | 只接受布尔值，数字 0 和文本 `"false"` 都不通过 |
| 日期 | `date` | `"2024-02-29"` | 公历日期 `YYYY-MM-DD`，年份 0001 至 9999，不含时间或时区 |
| 显式空值 | `null` | `null` | 必须实际提供 `value` 字段。缺项、空字符串和文本 `"null"` 各有不同含义 |

程序传值使用 `basic(type, value)` 或 `readBasic({type, value})`，不会猜测类型或自动转型。只有编辑器或文件这样的文本边界使用 `parseBasic(type, text)`，展示用 `formatBasic(value)`。实数 `1.0` 和整数 `1` 都可能显示为 `1`，类型标识仍然不同。数值负零按零保存。

## 从值到观察记录

[观察记录示例](../../scripts/workflow/medium-observation.mjs)从合成的 UniStorage 表分别选择六个单元格，交给 [UniDit 注册表](../../packages/uniengine/src/unidit/typeRegistry.ts)的 `validateInstance`。角色决定一个值填到哪里，`valueType` 限定基本类型，`targetType` 可另行限定子块的领域类型。每一项都要提供通过校验的基本值。

| 角色 | 观察对象 | 计数 | 比率 | 已核对 | 观察日期 | 无补充说明 |
| --- | --- | --- | --- | --- | --- | --- |
| 字段 | `label` | `count` | `ratio` | `verified` | `observed` | `missing` |
| 基本类型 | text | integer | number | boolean | date | null |
| 示例值 | 光合作用 | 0 | 0.125 | false | 2024-02-29 | null |

此处六项都要求恰好出现一次。删掉最后一项会使记录不完整，填入显式空值才能通过。模板用 `1`、`?`、`+`、`*` 分别表示恰好一次、至多一次、至少一次和任意次。校验范围是当前层的所有槽位，子块的领域标记不代表子树已经通过校验。旧模板可继续省略 `valueType`。基本类型约束可随 `.ud`、`.umt`、`.uat` 保存和读回。

从已构建的仓库根目录运行以下命令。请用尚不存在的文件名接收输出。

```sh
node scripts/workflow/medium-observation.mjs > observation.um
node --test packages/unidataset/test/medium.test.ts packages/uniengine/test/uniditMedium.test.ts scripts/workflow/medium-observation.test.mjs
```

临时库和注册表会在脚本退出前清理。普通 UniMap 可直接导入 `observation.um`。在工作流生产页单独选择「已核对」下面的 `false`，预览只会包含这个布尔值和它在文件中的来源。另见[使用标题和尺寸生成独立 SVG](./design-medium.md)。

## 文件与兼容性

- `.um` 用节点正文保存可编辑内容，`data.valueType` 指明如何读取。正文改变后按声明重新校验。试点要求节点正文非空白，无法把空文本当成空值写入。
- `data.typeId` 只描述领域类型。旧文件缺少 `valueType` 时按文本读取，即使 `typeId` 为 `integer`，正文 `007` 也会原样保留。
- 生产时以独立文件及节点为新来源，保留基本值、来源和版本。查回时核对操作回执，发现类型被改动会报告冲突。旧文本回执继续按原方式校验。
- 当前约束用于试点、UniDit 的实例校验和明确接入的转换器。没有批量改写旧库，也没有把所有历史数据集或所有插件的录入改成强制校验。
