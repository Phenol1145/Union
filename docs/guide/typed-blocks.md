# 从导图、表格与源码编译内容块

[#31](https://github.com/Phenol1145/Union/issues/31) 提供 `@uni/presentation` 的两个入口。宿主用 `inspectBlock(input)` 同时查看正文、标题、原始围栏和缓存差异。只需要正文时，`compileBlock(input)` 返回冻结的 [Medium](./typed-medium.md) 表格或代码块。两者都只读内存，均不执行源码或加载插件。

## 试读一份选区

在仓库根目录构建工作区包后运行。合成表格按 `k2, k1` 排列，两个表头均为“编号”，第一行依次是整数 0 和文本 `"007"`。

```sh
node --input-type=module <<'JS'
import { compileBlock, inspectBlock, BlockRegistry } from '@uni/presentation'
import { buildTypedViewsFixture } from './scripts/workflow/typed-views.fixture.mjs'

const { snapshots } = buildTypedViewsFixture()
const table = compileBlock({ kind: 'snapshot', snapshot: snapshots.table })
console.log(table.columns.map(c => [c.id, c.label]), table.rows[0].cells)

const preview = inspectBlock({
  kind: 'fence', title: '示例', source: '~~~text\r\n  A\r\n\r\nB\r\n~~~'
})
console.log(preview.title, JSON.stringify(preview.block.source))
const registry = new BlockRegistry([
  { id: 'org.union.block-view', version: '1.0.0', kind: 'code', languages: ['text'], targets: ['preview'] }
])
console.log(registry.select(preview.block, 'preview'))
JS
```

真实交付前，宿主按[授权选区指南](./typed-selection.md)固定版本、范围和权限。将获准的快照交给 [Vue 文档树](./presentation.md)或 [SDK v2](../../packages/view-sdk/README.md)。不要将整个导图、数据集或检查结果交给插件。编译不会授予读取、写入、执行或导出权限。

## 输入与保真范围

| 来源 | 输入与行为 |
| --- | --- |
| 直接源码 | `{ kind: 'code', language, source, firstLine?, title? }` 保留源码和可选起始行。导图直接代码节点从 `node.text` 取正文。 |
| 围栏 | `{ kind: 'fence', source, title? }` 接收单个反引号或波浪号围栏。首个标记为语言，原文含围栏保存在 `rawFence`。未闭合时保留剩余正文并报告 `UNCLOSED_FENCE`。 |
| UniMap 围栏节点 | `{ kind: 'unimap', node }` 从 `data.codeFence` 读取原文，仅移除与开头标记相同的导图缩进前缀。标题取自 `node.text`，`::code` 声明优先。旧版 `<inline>` 缓存可单独读取。 |
| 代码切片 | `{ kind: 'unimap', node, slice }` 要求 `data.codeView.codeId` 命中实际切片，行区间从 1 开始且包含首尾行。优先读取 `slice.source`，末行换行不增加行数。 |
| 自由表 | `{ kind: 'unimap', node }` 保留 `data.table.header` 和 `rows` 的逐格文本。旧自由表没有独立 ID，按当前位置生成 `c1`、`r1` 等局部标识，增删行列后应重新确认位置。 |
| 关联表 | `{ kind: 'unimap', node, dataset }` 按 `data.tableView` 的数据集 ID、行 ID 和列 ID 取值，依选择顺序排列。旧列默认为文本，明确声明类型的列按声明校验，重复显示名彼此独立。缺失、重复或空选区中止编译。 |
| 已授权快照 | `{ kind: 'snapshot', snapshot }` 只接收已解析的表格或代码块。保留已有列类型修订和行列 ID，无需再次访问来源。 |

新版切片读取接口同时提供逐行内容和带原换行的 `source`。新导图保存时通过原有 `::data` 保留 `codeFence`，重新打开仍可检查完整围栏。历史记录若只剩行数组，编译时以 LF 连接并报告 `LEGACY_LINES`，无法反推此前已经丢失的缩进、换行格式和尾换行。浏览器文本框手动编辑时使用浏览器提供的换行。

## 缓存、选择与回退

- `CACHE_CONFLICT` 表示正文与缓存不同。`block` 保存当前来源，`cache` 保留差异版本。导图重新打开时保留已有代码缓存，明确刷新后再更新。刷新期间更改文件或区间会使旧回复失效。
- 缺少关联数据集或切片时，编译会抛出 `SOURCE_UNAVAILABLE`。旧导图可以在本地查看已有缓存，代码预览会注明断源。没有缓存时显示状态，不生成警告正文。导出需另行核准，不能把本地缓存用作已授权来源。
- 注册项按块类型、可选语言列表和目标匹配，目标包括 `preview`、`html`、`svg`、`pdf`、`docx`。同一 ID 与版本重复注册会失败。`choice` 要求宿主展示候选并保存用户选定的 `{ id, version }`。下次调用 `registry.select(block, target, pin)` 复核，找不到固定版本时返回 `PIN_UNAVAILABLE` 错误。匹配不代表已授权或已实现该输出格式。
- 无匹配时 `fallback` 允许内置预览安全显示原文。未知围栏保持原语言和正文，宿主仍能读取完整原始标记。停用独立视图时先撤权并等待卸载，保留来源、缓存和固定版本。v1 目录继续使用原入口。

## 复验

在临时工作区运行，网关测试仅监听本机随机端口。编辑器测试使用 Vue 服务端渲染和内存中的合成导图。

```sh
node_modules/.bin/tsc -p packages/presentation
node --test packages/presentation/test/*.test.ts packages/unimap-engine/test/mermaidCodec.test.ts
node --test --test-name-pattern=readSourceSlice packages/uniengine/test/gatewayServer.test.ts
node_modules/.bin/vitest run tests/viewMaterialization.test.ts tests/typedBlockEditor.test.ts
node_modules/.bin/vue-tsc --noEmit
```
