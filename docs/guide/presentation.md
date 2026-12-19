# 让同一份测量生成问答卡和报告

[架构方案](../superpowers/specs/2026-12-19-typed-views.md) · [V1 实施计划](../superpowers/plans/2026-12-19-typed-views.md#v1) · [完整样例与验收测试](../../packages/presentation/test/renderer.test.ts)

`@uni/presentation` 在 Node 或浏览器中用 Vue 3 自定义渲染器组装文档树。宿主先确认访问范围和类型校验结果，再传入已选定的 Medium 快照。渲染器核对输入类型的工作区、ID 和修订，只向组件提供投影后的数据。快照的来源、依赖和工作区保留在宿主侧。

在仓库根目录构建并运行下面的示例。

```sh
pnpm --filter @uni/presentation... run build
node --test packages/presentation/test/renderer.test.ts
node --input-type=module <<'JS'
import { buildTypedViewsFixture } from './scripts/workflow/typed-views.fixture.mjs'
import { renderDoc, printTemplate, parseTemplate } from './packages/presentation/dist/index.js'

const { measurement } = buildTypedViewsFixture().snapshots
const field = roleId => ({ path: [{ roleId }] })
const angle = {
  key: 'angle', component: 'Angle',
  props: { hundredths: field('hundredths'), unit: field('unit') }
}
const quiz = {
  v: 1, id: 'torsion.quiz', revision: '1', input: measurement.schema,
  root: {
    component: 'Quiz', key: 'quiz', event: 'select',
    slots: {
      question: [
        { component: 'Sequence', key: 'atoms', props: { items: field('atom'), separator: '–' } },
        { component: 'Text', key: 'prompt', props: { value: ' 的有向二面角是多少？' } }
      ],
      answer: [angle]
    }
  }
}
const template = parseTemplate(printTemplate(quiz))
console.log(renderDoc(template, measurement).children[1].children[0].alt) // −45.00°
JS
```

## 组件和字段

`components` 声明首版内置组件的输入、具名插槽、输出、事件、能力和静态替代规则。每个模板内的组件键唯一，插槽键由父键和插槽名组成。键不会因文本位置改变而重排。

| 组件 | 内容和约束 |
| --- | --- |
| Quiz | 问题与答案都必填，文档中始终按 question、answer 的顺序保留两面 |
| Report | title 接收文字或角度，body 还可嵌套问答卡、图、表格和代码 |
| Text、Sequence | 显示纯文本，或按字段 order 排好同一角色的多个文本后拼接 |
| Angle | 绑定整数 hundredths 和单位字段，首版支持 0.01 degree，保留整数与有向角文本 |
| Figure | 只接收局部资源键，须有替代文本和有内容的 fallback 插槽 |
| Table、Code | 用空路径绑定快照根或按字段路径绑定内容块，保留表格行列 ID、标量类型及源码换行，不执行代码 |

字段路径逐层按 `roleId` 解析。遇到重复角色，单项绑定还须指明 `occurrenceId`。只有 Sequence 的末级可取多项。每次读取都基于传入的快照，渲染期间没有查库和刷新步骤。

## 编辑、预览和导出边界

首版 `.uview` 采用严格 JSON。可视化编辑器用 `structuredClone` 复制解析后的只读对象，改动字段绑定后调用 `printTemplate`。文本编辑器通过 `parseTemplate` 读回同一种结构。错误提供 `code` 和 `path`，从文本定位时还可读取 `range.offset`、`range.length`，按 UTF-16 计数。模板不接受脚本、原始 HTML、动态导入、事件函数或资源 URL。源码块与输入文本始终作为数据，下游输出到 HTML 时仍须按目标上下文转义。

`applyTheme(doc, theme)` 将带修订的颜色和间距配置与同一棵只读文档树配对。交互预览使用 `createPreview(view, snapshot, onProposal)`。调用 `trigger(key)` 时，Vue 只发出对应组件预先声明的提议。宿主负责核对会话、能力、授权和预期修订。撤权或卸载时调用 `dispose()` 使旧回调失效。

`renderDoc` 生成可序列化的只读文档树并释放预览。此阶段产物仍为 Medium。[#31](https://github.com/Phenol1145/Union/issues/31) 负责插件注册和独立挂载，[#32](https://github.com/Phenol1145/Union/issues/32) 负责资源打包与可离线重开的网页和矢量图。回退时停用新渲染入口，保留模板和原快照。旧编辑器、数据库和制品文件均未改写。

## 依赖与许可

复用仓库内的 `@uni/unidataset/medium`。外部运行依赖由 pnpm 锁定为 [Vue 3.5.26](https://github.com/vuejs/core/tree/v3.5.26) 和 [jsonc-parser 3.3.1](https://github.com/microsoft/node-jsonc-parser/tree/v3.3.1)，两者均按 MIT 许可分发。前者提供组件和自定义渲染器，后者提供 JSON 源位置。分发包含这些依赖的构建产物时保留相应版权和许可声明。
